/* ── 📦 Packages Pro bookings ↔ Lead, 👤 Profile and 💼 Trip Accounts ─────────────────────────────
   A departure booking is one customer in three other places, kept in step from here (every call is
   safe to repeat, and a link that fails never stops the booking, passenger or payment itself —
   the reason is kept on the booking as link_errors and shown on the departure desk):
     • Lead    the customer's lead, found by phone (last 9 digits) or created, saved on the booking
               (tpp_bookings.lead_id) and marked won / Booking closed;
     • Profile each passenger's 👤 traveller profile (pp_profiles), found by mobile + name, else by
               name on the same lead, or created — saved as tpp_passengers.profile_id, so passport and
               visa details are typed once and follow the traveller to the next trip;
     • Accounts the booking is a trip in Trip Accounts: its Trips row (the quote it came from, or a
               new one), the sale line for the package value, and one receipt per payment, cancelled
               when the payment is voided (tpp_payments.acc_money_id). Only with Trip Accounts
               (Travel Agency on) and a Trips table.
   deps (from worker.js):
     findLead(env, cid, {lead_id, phone}) → lead | null
     createLead(env, body) → Id | null
     patchLead(env, cid, leadId, patch)
     tripWrite(env, c, cid, method, body) → row (POST / PATCH on the account's Trips table) | null when
         there is no Trips table
     ppEnsure(env)                                                                              ── */
import {ppPhoneKey, ppCleanProfile, ppFullName} from './passenger-profiles.js';
import {tfOn, tfEnsureSchema, tfSnapFromTrip, tfUpsertSnaps, TF_METHODS} from './travel-accounts.js';
import {nextNo as tfNextNo} from './travel-accounts-routes.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const nowIso=()=>new Date().toISOString();
const m2=n=>Math.round((Number(n)||0)*100)/100;
const digits=s=>String(s||'').replace(/\D/g,'');
const clip=(v,n)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);

export const tlMethod=m=>{
  const s=String(m||'').trim();
  if(TF_METHODS.includes(s)) return s;
  if(/upi|neft|imps|rtgs|bank|transfer/i.test(s)) return 'Bank transfer';
  if(/card/i.test(s)) return 'Card';
  if(/cheque|check/i.test(s)) return 'Cheque';
  if(/link|online/i.test(s)) return 'Online link';
  return 'Cash';
};
// "Asha Rao" → {first_name:'Asha', last_name:'Rao'}; one word is a first name.
export function tlSplitName(name){
  const w=String(name||'').trim().split(/\s+/).filter(Boolean);
  return {first_name:w[0]||'', last_name:w.slice(1).join(' ')};
}
// The Trips row a booking becomes (Travel Agency → Trips, and from there Trip Accounts).
export function tlTripRecord(b, depart, currency){
  const status=b.status==='cancelled'?'cancelled':b.status==='completed'?'completed':'confirmed';
  return {client_name:clip(b.name,120)||clip(b.phone,30), client_phone:clip(b.phone,30), package_name:clip(b.package_name,140), destination:clip(b.package_name,140),
    departure_date:b.depart_date||null, return_date:b.return_date||null, pax:Math.max(1,Number(b.pax)||1), currency:clip(currency,6).toUpperCase(),
    sell_price:m2(b.total), deposit:m2(b.collected), status, status_changed_at:nowIso(), lead_id:b.lead_id?String(b.lead_id):'', source:'packages_pro',
    notes:`Packages Pro booking ${b.ref}${depart?.trip_code?` · Trip ID ${depart.trip_code}`:''}`};
}

async function saveData(env, cid, id, patch){
  const r=await env.DB.prepare(`SELECT data_json FROM tpp_bookings WHERE id=? AND client_id=?`).bind(id,cid).first();
  const data={...J(r?.data_json,{}), ...patch};
  await env.DB.prepare(`UPDATE tpp_bookings SET data_json=? WHERE id=? AND client_id=?`).bind(JSON.stringify(data),id,cid).run();
  return data;
}
async function noteError(env, cid, id, where, e){
  const r=await env.DB.prepare(`SELECT data_json FROM tpp_bookings WHERE id=? AND client_id=?`).bind(id,cid).first();
  const data=J(r?.data_json,{}), errs={...(data.link_errors||{})};
  if(e) errs[where]=String(e?.message||e).slice(0,200); else delete errs[where];
  data.link_errors=errs; if(!Object.keys(errs).length) delete data.link_errors;
  await env.DB.prepare(`UPDATE tpp_bookings SET data_json=? WHERE id=? AND client_id=?`).bind(JSON.stringify(data),id,cid).run();
}

/* ── Lead ── */
export async function tlLinkLead(env, c, cid, b, deps){
  if(!deps?.findLead) return b.lead_id||'';
  // Already linked (by this, or chosen when the booking was made from a chat / quote and marked won
  // then): nothing to look up on every payment.
  if(b.lead_linked&&b.lead_id) return String(b.lead_id);
  let lead=await deps.findLead(env, cid, {lead_id:b.lead_id, phone:b.phone});
  let id=lead?.Id?Number(lead.Id):0;
  if(!id){
    const phone=digits(b.phone);
    if(phone.length<7) return '';
    id=Number(await deps.createLead(env, {ClientId:cid, Name:clip(b.name,120)||phone, Phone:phone, Stage:'won', TravelStatus:'booking_closed', TravelStatusAt:nowIso(), TravelStatusBy:'packages_pro', Source:'Packages Pro'}))||0;
    if(!id) throw new Error('The lead could not be created.');
  }else if(!['won','converted'].includes(String(lead.Stage||''))){
    await deps.patchLead(env, cid, id, {Stage:'won', TravelStatus:'booking_closed', TravelStatusAt:nowIso(), TravelStatusBy:'packages_pro'});
  }
  if(String(b.lead_id||'')!==String(id)) await env.DB.prepare(`UPDATE tpp_bookings SET lead_id=? WHERE id=? AND client_id=?`).bind(String(id),b.id,cid).run();
  await saveData(env, cid, b.id, {lead_linked:true});
  b.lead_id=String(id); b.lead_linked=true;
  return String(id);
}

/* ── 👤 Profiles ── */
export async function tlLinkPassenger(env, cid, p, b, deps, by){
  if(p.profile_id) return Number(p.profile_id);
  await deps.ppEnsure(env);
  const name=String(p.name||'').trim(); if(!name) return 0;
  const key=ppPhoneKey(p.phone);
  let row=key.length>=7?await env.DB.prepare(`SELECT id FROM pp_profiles WHERE client_id=? AND phone_key=? AND LOWER(name)=LOWER(?) LIMIT 1`).bind(cid,key,name).first():null;
  if(!row&&Number(b.lead_id)>0) row=await env.DB.prepare(`SELECT id FROM pp_profiles WHERE client_id=? AND lead_id=? AND LOWER(name)=LOWER(?) LIMIT 1`).bind(cid,Number(b.lead_id),name).first();
  let id=Number(row?.id)||0;
  if(!id){
    const {data}=ppCleanProfile({...tlSplitName(name), phone:digits(p.phone).length>=7?p.phone:'', gender:p.gender==='male'||p.gender==='female'?p.gender:'', lead_id:b.lead_id,
      notes:`Added from Packages Pro booking ${b.ref}`});
    const at=nowIso();
    const r=await env.DB.prepare(`INSERT INTO pp_profiles (client_id, name, phone_key, lead_id, date_of_birth, anniversary, family_group, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(cid,ppFullName(data)||name,ppPhoneKey(data.phone),data.lead_id,'','',clip(b.ref,60),JSON.stringify(data),String(by||''),at,String(by||''),at).run();
    id=Number(r.meta?.last_row_id)||0;
  }
  if(id) await env.DB.prepare(`UPDATE tpp_passengers SET profile_id=? WHERE id=? AND client_id=?`).bind(id,p.id,cid).run();
  return id;
}
export async function tlLinkPassengers(env, cid, b, deps, by){
  const {results}=await env.DB.prepare(`SELECT * FROM tpp_passengers WHERE client_id=? AND booking_id=? AND status='active' AND (profile_id IS NULL OR profile_id=0)`).bind(cid,b.id).all();
  let n=0; for(const p of results||[]) if(await tlLinkPassenger(env, cid, p, b, deps, by)) n++;
  return n;
}

/* ── 💼 Trip Accounts ── */
async function lockDate(env,cid){ try{ const r=await env.DB.prepare(`SELECT lock_date FROM acc_settings WHERE client_id=?`).bind(cid).first(); return String(r?.lock_date||'').slice(0,10); }catch(e){ return ''; } }
export async function tlSyncAccounts(env, c, cid, b, deps, {currency='', by='packages_pro'}={}){
  if(!tfOn(c)||!deps?.tripWrite) return null;
  const depart=await env.DB.prepare(`SELECT trip_code FROM tpp_allotments WHERE id=? AND client_id=?`).bind(b.allotment_id,cid).first();
  const rec=tlTripRecord(b, depart, currency);
  let tripId=Number(b.trip_id)||0;
  let row=null;
  if(tripId){
    // The quote it came from (or the trip made earlier) follows the booking's price, payments and status.
    const {client_name,client_phone,notes,source,destination,...upd}=rec;
    row=await deps.tripWrite(env, c, cid, 'PATCH', {Id:tripId, ...upd});
    if(row) row={...row, Id:tripId, client_name:rec.client_name, client_phone:rec.client_phone, ...upd};
  }else{
    row=await deps.tripWrite(env, c, cid, 'POST', rec);
    tripId=Number(row?.Id)||0;
    if(tripId){ row={...rec, ...row}; await saveData(env, cid, b.id, {trip_id:tripId}); b.trip_id=tripId; }
  }
  if(!tripId||!row) return null;
  await tfEnsureSchema(env);
  await tfUpsertSnaps(env, cid, [tfSnapFromTrip({...rec, ...row, Id:tripId})]);
  const trip=await env.DB.prepare(`SELECT closed_at FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,tripId).first();
  if(trip?.closed_at) return {trip_id:tripId, closed:true};
  const lk=await lockDate(env,cid), ts=nowIso(), today=ts.slice(0,10);
  // Sale line: the package value, kept in step while it is ours to change.
  const data=J((await env.DB.prepare(`SELECT data_json FROM tpp_bookings WHERE id=? AND client_id=?`).bind(b.id,cid).first())?.data_json,{});
  const total=b.status==='cancelled'?0:m2(b.total);
  const line=data.acc_line_id?await env.DB.prepare(`SELECT id, amount, status FROM tf_lines WHERE client_id=? AND id=?`).bind(cid,Number(data.acc_line_id)).first():null;
  if(line&&line.status==='active'&&m2(line.amount)!==total){
    if(total>0) await env.DB.prepare(`UPDATE tf_lines SET amount=?, list_amount=? WHERE client_id=? AND id=?`).bind(total,total,cid,line.id).run();
    else await env.DB.prepare(`UPDATE tf_lines SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(`Packages Pro booking ${b.ref} cancelled`,by,ts,cid,line.id).run();
  }else if(!line&&total>0){
    // Dated the day it was booked, or today when that day is inside the locked books.
    let lineDate=String(b.created_at||ts).slice(0,10); if(lk&&lineDate<=lk) lineDate=today;
    const r=await env.DB.prepare(`INSERT INTO tf_lines (client_id, trip_id, kind, product, mode, description, amount, list_amount, line_date, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(cid,tripId,'sale','package','principal',`${b.package_name||'Package'} — ${b.ref}`,total,total,lineDate,'active',by,ts).run();
    await saveData(env, cid, b.id, {acc_line_id:Number(r.meta?.last_row_id)});
  }
  // Receipts: one per payment; a voided payment cancels its receipt.
  const {results:pays}=await env.DB.prepare(`SELECT * FROM tpp_payments WHERE client_id=? AND booking_id=? ORDER BY id`).bind(cid,b.id).all();
  let posted=0, skipped=0;
  for(const p of pays||[]){
    if(p.status==='ok'&&!p.acc_money_id){
      if(lk&&p.paid_on<=lk){ skipped++; continue; }
      const no=await tfNextNo(env,cid,'receipt');
      const r=await env.DB.prepare(`INSERT INTO tf_money (client_id, no, kind, trip_id, supplier_id, amount, method, date, branch, ref, note, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(cid,no,'receipt',tripId,null,m2(p.amount),tlMethod(p.method),p.paid_on,'',clip(p.receipt_no,60),clip(`Packages Pro ${b.ref} · ${p.receipt_no} (${p.method||'Cash'})${p.ref?' · '+p.ref:''}`,300),'posted',p.created_by||by,ts).run();
      await env.DB.prepare(`UPDATE tpp_payments SET acc_money_id=? WHERE id=?`).bind(Number(r.meta?.last_row_id),p.id).run();
      posted++;
    }else if(p.status==='void'&&p.acc_money_id){
      const m=await env.DB.prepare(`SELECT status, date FROM tf_money WHERE client_id=? AND id=?`).bind(cid,p.acc_money_id).first();
      if(m&&['posted','pending'].includes(m.status)&&!(lk&&m.date<=lk))
        await env.DB.prepare(`UPDATE tf_money SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(`Payment ${p.receipt_no} cancelled in Packages Pro`,by,ts,cid,p.acc_money_id).run();
    }
  }
  if(skipped) throw new Error(`${skipped} payment${skipped===1?' is':'s are'} dated inside the locked books — add ${skipped===1?'it':'them'} in Trip Accounts.`);
  return {trip_id:tripId, receipts:posted};
}

/* Everything for one booking. Never throws: what failed is kept on the booking (link_errors). */
export async function tlSyncBooking(env, c, cid, bookingId, deps, opts={}){
  const r=await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(bookingId),cid).first();
  if(!r) return null;
  const b={...J(r.data_json,{}), ...r};
  const out={};
  try{ out.lead_id=await tlLinkLead(env, c, cid, b, deps); await noteError(env,cid,b.id,'lead',null); }catch(e){ await noteError(env,cid,b.id,'lead',e); }
  try{ out.profiles=await tlLinkPassengers(env, cid, b, deps, opts.by); await noteError(env,cid,b.id,'profile',null); }catch(e){ await noteError(env,cid,b.id,'profile',e); }
  try{ out.accounts=await tlSyncAccounts(env, c, cid, b, deps, opts); await noteError(env,cid,b.id,'accounts',null); }catch(e){ await noteError(env,cid,b.id,'accounts',e); }
  return out;
}
