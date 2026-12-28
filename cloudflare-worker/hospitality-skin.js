// 🌿 Hospitality Skin — the server half of the hill-stay dashboard skin (frontend/hospitality-skin.html,
// custom_dashboard 'hospitality'), which works on the Hillora chat flow.
//
//   GET  /hospitality/skin/accounts       bookings with their money worked out, the payments ledger, the stays
//   POST /hospitality/skin/payments       record an advance / balance / refund on a booking
//   POST /hospitality/skin/payments/void  owner / admin: cancel a wrong entry (it stays listed, never deleted)
//   GET  /hospitality/skin/options        the stays free for a guest's dates, priced and worded exactly as the
//                                         Hillora chat flow words them (?checkin&checkout&guests&rooms&type&pool&lead_id)
//   GET  /hospitality/skin/flow           the chat flow: is it on, its two messages, booking terms, voucher notes
//   POST /hospitality/skin/flow           owner / admin: {use:true} switches the account to it; or saves its texts
//
// No tables of its own: bookings are hospitality_bookings and payments hosp_suite_payments
// (migrations/0009, 0123), so the front desk and Hospitality Pro show the same figures.
// Imports nothing from worker.js; helpers arrive as `deps`, so it is tested on its own.

import {hsMoneyOf} from './hospitality-suite.js';
import {hpLocalToday} from './hospitality-pro.js';
import {HILLORA_STYLE, HILLORA_INTRO_DEFAULT, HILLORA_CONFIRM_TEXT, HILLORA_OPTIONS_HEADER, HILLORA_VOUCHER_NOTES_DEFAULT,
  hilloraIsStyle, hilloraCleanDetails, hilloraOptionText, hilloraNoOptionsText, hilloraBookingRef} from './hospitality-hillora.js';

export const HOSPITALITY_SKIN='hospitality';
// What the flow settings can write: the CLIENTS column and its longest length.
const FLOW_FIELDS={hillora_intro:2000, hillora_staff_phone:30, hillora_terms:500, hillora_voucher_notes:1500};
const METHODS=['UPI','Cash','Bank transfer','Card','Razorpay','Other'];

const str=(v, n)=>String(v??'').replace(/\r/g, '').trim().slice(0, n);
const lc=v=>String(v||'').trim().toLowerCase();

// Only an account that already works in Hospitality is switched by picking the skin: trying the
// skin on, say, a travel account must never replace that account's bot.
export function hilloraFlowApplies(c){
  return !!c && (lc(c.industry)==='hospitality' || lc(c.hospitality_enabled)==='yes');
}
export async function hilloraUseFlow(env, deps, c, cid){
  if(hilloraIsStyle(c)) return true;
  await deps.ensureClientColumns(env, ['hospitality_enabled','hospitality_style']);
  await deps.patchClientFields(env, Number(cid), {hospitality_enabled:'Yes', hospitality_style:HILLORA_STYLE});
  return true;
}

function memberCan(c, email){
  const e=lc(email);
  if(!e || e===lc(c.authentik_email)) return true;
  let p={}; try{ p=JSON.parse(c.team_permissions||'{}')||{}; }catch(x){}
  const k=Object.keys(p).find(x=>lc(x)===e), mods=k?p[k]?.modules:null;
  return !Array.isArray(mods) || mods.includes('hospitality');
}
async function rows(env, sql, ...b){ return (await env.DB.prepare(sql).bind(...b).all()).results||[]; }

export async function hospitalitySkinAccounts(env, c, cid, nowMs=Date.now()){
  const [bookings, pays, extras, units]=await Promise.all([
    rows(env, `SELECT * FROM hospitality_bookings WHERE client_id=? ORDER BY check_in DESC LIMIT 2000`, cid),
    rows(env, `SELECT * FROM hosp_suite_payments WHERE client_id=? ORDER BY id DESC LIMIT 6000`, cid),
    rows(env, `SELECT booking_id, amount, status FROM hosp_suite_extras WHERE client_id=? AND status IN ('requested','confirmed')`, cid),
    rows(env, `SELECT * FROM hospitality_units WHERE client_id=? ORDER BY name ASC`, cid),
  ]);
  const properties=await rows(env, `SELECT id, name, location FROM hospitality_properties WHERE client_id=?`, cid).catch(()=>[]);
  const group=list=>list.reduce((m, x)=>{ (m[x.booking_id]=m[x.booking_id]||[]).push(x); return m; }, {});
  const P=group(pays), X=group(extras);
  return {
    today:hpLocalToday(nowMs, 330), methods:METHODS, units, properties, payments:pays,
    bookings:bookings.map(b=>({...b, ref:hilloraBookingRef(b.id), money:hsMoneyOf(b, P[b.id], X[b.id])})),
  };
}

export async function handleHospitalitySkin(request, env, deps, url){
  const {json}=deps, method=request.method, path=url.pathname.slice('/hospitality/skin/'.length);
  const s=await deps.requireSession(request, env);
  if(!s) return json({error:'Invalid or expired session'}, 401);
  const cid=Number(s.cid), c=await deps.getClientById(env, cid);
  if(!c) return json({error:'Account not found'}, 404);
  const admin=deps.seesAll(c, s.email);
  const body=method==='POST'?await request.json().catch(()=>({})):{};

  if(path==='flow'){
    if(method==='POST'){
      if(!admin) return json({error:'Only the account owner or an admin can change the chat flow.'}, 403);
      const patch={};
      for(const [k, n] of Object.entries(FLOW_FIELDS)) if(body[k]!==undefined) patch[k]=str(body[k], n);
      if(patch.hillora_staff_phone){ const d=patch.hillora_staff_phone.replace(/\D/g, ''); if(d.length<8 || d.length>15) return json({error:'Enter the staff WhatsApp number with its country code.'}, 400); }
      if(body.use===true) await hilloraUseFlow(env, deps, c, cid);
      if(Object.keys(patch).length){
        await deps.ensureClientColumns(env, Object.keys(patch), {hillora_intro:'LongText', hillora_terms:'LongText', hillora_voucher_notes:'LongText'});
        await deps.patchClientFields(env, cid, patch);
      }
      Object.assign(c, patch, body.use===true?{hospitality_enabled:'Yes', hospitality_style:HILLORA_STYLE}:{});
    }else if(method!=='GET') return json({error:'Method not allowed'}, 405);
    return json({active:hilloraIsStyle(c), style:lc(c.hospitality_enabled)==='yes'?c.hospitality_style||'hotel':'', bot_off:c.bot_reply_disabled==='Yes',
      intro:c.hillora_intro||'', intro_default:HILLORA_INTRO_DEFAULT, confirm:HILLORA_CONFIRM_TEXT, staff_phone:c.hillora_staff_phone||'',
      terms:c.hillora_terms||'', voucher_notes:c.hillora_voucher_notes||'', voucher_notes_default:[].concat(HILLORA_VOUCHER_NOTES_DEFAULT).join('\n')});
  }

  // Bookings and money: Hospitality on, and the teammate allowed into it.
  if(lc(c.hospitality_enabled)!=='yes') return json({error:'Hospitality is not enabled for this account.', code:'hospitality_off'}, 403);
  if(!memberCan(c, s.email)) return json({error:'You do not have access to Hospitality.'}, 403);

  if(path==='accounts' && method==='GET') return json(await hospitalitySkinAccounts(env, c, cid, deps.now?deps.now():Date.now()));

  if(path==='options' && method==='GET'){
    const q=k=>url.searchParams.get(k)||'';
    // Checked as typed: hilloraCleanDetails reads an earlier check-out as next year's date.
    if(!/^\d{4}-\d\d-\d\d$/.test(q('checkin')) || !(q('checkout')>q('checkin'))) return json({error:'Choose a check-in and a later check-out date.'}, 400);
    const f=hilloraCleanDetails({checkin:q('checkin'), checkout:q('checkout'), guests:q('guests'), rooms:q('rooms'), requirement:q('type'), pool:q('pool')});
    // The chat flow asks for "Number of Guests" only; here they count against each stay's capacity.
    if(f.guests && !f.adults) f.adults=f.guests;
    if(!f.checkin || !f.checkout) return json({error:'Choose a check-in and a later check-out date.'}, 400);
    const list=await deps.options(env, cid, f, Number(q('lead_id'))||null)||[];
    return json({header:HILLORA_OPTIONS_HEADER, none:hilloraNoOptionsText(f), details:f,
      options:list.map(o=>({unit_id:o.unit.id, name:o.unit.name, type:o.unit.unit_type||'', property:o.property?.name||'', sleeps:Number(o.unit.capacity_adults)||0, quote:o.quote,
        // {n} is the option's number once staff have picked which ones to send.
        text:hilloraOptionText('{n}', o, f)}))});
  }

  if(path==='payments' && method==='POST'){
    const b=await env.DB.prepare(`SELECT * FROM hospitality_bookings WHERE id=? AND client_id=?`).bind(Number(body.booking_id)||0, cid).first();
    if(!b) return json({error:'Booking not found'}, 404);
    const amount=Math.round((Number(body.amount)||0)*100)/100;
    if(!(amount>0) || amount>1e9) return json({error:'Enter the amount.'}, 400);
    const kind=['deposit','balance','refund'].includes(body.kind)?body.kind:'balance';
    const [pays, extras]=await Promise.all([
      rows(env, `SELECT kind, amount, status, ref FROM hosp_suite_payments WHERE client_id=? AND booking_id=?`, cid, b.id),
      rows(env, `SELECT amount, status FROM hosp_suite_extras WHERE client_id=? AND booking_id=? AND status IN ('requested','confirmed')`, cid, b.id)]);
    const m=hsMoneyOf(b, pays, extras), ref=str(body.ref, 120);
    if(kind==='refund' && amount>m.received-m.refunded) return json({error:`Only ${m.received-m.refunded} has been received on this booking.`}, 400);
    if(ref && body.confirm_duplicate!==true && pays.some(p=>p.status!=='void' && lc(p.ref)===lc(ref))) return json({error:'This reference is already recorded on the booking.', code:'possible_duplicate'}, 409);
    if(kind!=='refund' && amount>m.balance && body.confirm_overpay!==true) return json({error:`This is more than the balance (${m.balance}).`, code:'overpay'}, 409);
    // An advance already typed on the booking itself (deposit_amount) counts until the ledger holds a
    // 'deposit' line, so a further advance is stored as 'balance' and adds to it.
    const save=kind==='deposit' && Number(b.deposit_amount)>0 && !pays.some(p=>p.kind==='deposit' && p.status!=='void')?'balance':kind;
    const note=[str(body.note, 200), s.email?`by ${lc(s.email)}`:''].filter(Boolean).join(' · ');
    const r=await env.DB.prepare(`INSERT INTO hosp_suite_payments (client_id, booking_id, kind, amount, method, ref, status, note, created_at) VALUES (?,?,?,?,?,?,'paid',?,?)`)
      .bind(cid, b.id, save, amount, METHODS.includes(body.method)?body.method:'Other', ref, note, new Date(deps.now?deps.now():Date.now()).toISOString()).run();
    return json({ok:true, id:r.meta.last_row_id});
  }
  if(path==='payments/void' && method==='POST'){
    if(!admin) return json({error:'Only the account owner or an admin can cancel a payment entry.'}, 403);
    const reason=str(body.reason, 120);
    if(!reason) return json({error:'Give the reason.'}, 400);
    const r=await env.DB.prepare(`UPDATE hosp_suite_payments SET status='void', note=note||? WHERE id=? AND client_id=? AND status<>'void'`)
      .bind(` · cancelled by ${lc(s.email)}: ${reason}`, Number(body.id)||0, cid).run();
    return r.meta.changes?json({ok:true}):json({error:'Payment not found'}, 404);
  }
  return json({error:'Not found'}, 404);
}
