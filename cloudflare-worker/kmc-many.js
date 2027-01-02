/* ── ☑️ KMC: several passengers in one go (kmc-trips.js has the rest of the ledger) ──
   One person often pays for several people who were booked one by one. The money came in once, but each
   passenger gets a kmc_payments row of their own, for the amount staff gave them, so balances, receipts,
   reversals and reports work exactly as for a passenger paying alone. kmc_payment_splits only remembers that
   the rows came from one payment (KMC-J-…): they share its reference number and are verified together.
   A group payment (kmc-groups.js) is the other way: one row, shared equally while the group changes.

     POST /kmc/payments/split {parts:[{passenger_id, amount}], total, paid_by, instalment, paid_on, method, reference,
                               received_by, notes, verify, confirm_duplicate?, confirm_overpay?}     admin/accounts
     POST /kmc/payments/verify {split_no}      every payment of it still waiting                      (kmc-trips.js)
     POST /kmc/passengers/bulk {ids, departure_id?, plan?, package_cost?, confirm_full?}              admin/accounts
   All or nothing: when one passenger can't take it, nothing is saved for anyone. ── */
import {kmcRoom, kmcRoomSet} from './kmc-rooms.js';
import {kmcMoney, kmcSeats, kmcTake} from './kmc-groups.js';
const err=(status,message,code)=>Object.assign(new Error(message),{status,code});
const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const m2=n=>Math.round((Number(n)||0)*100)/100;
const nowIso=()=>new Date().toISOString();
const inr=n=>m2(n).toLocaleString('en-IN');
export const KMC_MANY_MAX=40;

export const KMC_MANY_DDL=[
  `CREATE TABLE IF NOT EXISTS kmc_payment_splits (payment_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, split_no TEXT NOT NULL, pax INTEGER NOT NULL, paid_by TEXT)`,
  `CREATE INDEX IF NOT EXISTS kmc_payment_splits_no ON kmc_payment_splits (client_id, split_no)`,
];
// A corrected payment is a new row: it stays part of the same payment.
export const kmcSplitMove=(env,cid,from,receipt_no)=>env.DB.prepare(`INSERT INTO kmc_payment_splits (payment_id, client_id, split_no, pax, paid_by)
  SELECT y.id, s.client_id, s.split_no, s.pax, s.paid_by FROM kmc_payment_splits s, kmc_payments y WHERE s.client_id=?1 AND s.payment_id=?2 AND y.client_id=?1 AND y.receipt_no=?3`).bind(cid,from,receipt_no);

const uniq=v=>[...new Set((Array.isArray(v)?v:[]).map(Number).filter(Boolean))];
// The ticked passengers, all of them active bookings of this account.
function chosen(all,ids){
  if(ids.length<2) throw err(400,'Choose at least 2 passengers.');
  if(ids.length>KMC_MANY_MAX) throw err(400,`Up to ${KMC_MANY_MAX} passengers can be handled together.`);
  return ids.map(id=>{ const p=all.passengers.find(x=>x.id===id); if(!p) throw err(404,'One of the passengers was not found. Refresh and choose again.'); if(p.status!=='active') throw err(400,`${p.name}'s booking is cancelled. Take them out of the selection.`); return p; });
}

export async function kmcManyRoute({env,cid,path,method,body,need,can,by,settings,audit,load,json,checkDetails,post}){
  if(method!=='POST') return null;
  if(path==='/payments/split'){
    need('record');
    const parts=Array.isArray(body.parts)?body.parts:[], ids=uniq(parts.map(x=>x?.passenger_id));
    if(ids.length!==parts.length) throw err(400,'Each passenger can be in the payment only once.');
    const all=await load(), pax=chosen(all,ids), amounts=parts.map(x=>m2(x.amount));
    pax.forEach((p,i)=>{ if(!isFinite(Number(parts[i].amount))||amounts[i]<=0) throw err(400,`Give ${p.name} an amount above 0, or take them out of this payment.`); });
    const sum=m2(amounts.reduce((n,a)=>n+a,0)), total=m2(body.total);
    if(Math.abs(sum-total)>0.004) throw err(400,`The amounts add up to ${inr(sum)}, but ${inr(total)} was received. They must be the same.`);
    const {method_,reference,ref_key}=await checkDetails(body), sharing=kmcRoom(body.room);
    const same=pax.filter((p,i)=>all.payments.some(x=>x.passenger_id===p.id&&x.instalment===body.instalment&&m2(x.amount)===amounts[i]&&x.paid_on===body.paid_on&&x.status!=='reversed'));
    if(same.length&&!body.confirm_duplicate) throw err(409,`A payment with the same amount, date and instalment is already recorded for ${same.map(p=>p.name).join(', ')}. Save again only if this is a separate payment.`,'possible_duplicate');
    const money=kmcMoney(all,settings.instalments).passengers, room=p=>m2(money[p.id].balance-money[p.id].pending);
    const over=pax.filter((p,i)=>amounts[i]>room(p)+0.004);
    if(over.length&&!body.confirm_overpay) throw err(409,`This is more than the balance of ${over.map(p=>`${p.name} (${inr(Math.max(0,room(p)))})`).join(', ')}. Save again to record it anyway.`,'overpay');

    const verify=!!body.verify&&can.verify, t=nowIso(), n=pax.length, paid_by=clip(body.paid_by,120);
    const [split_no]=await kmcTake(env,cid,'split','KMC-J',1), nos=verify?await kmcTake(env,cid,'receipt',settings.receipt_prefix,n):[];
    const r=await env.DB.batch(pax.flatMap((p,i)=>[
      env.DB.prepare(`INSERT INTO kmc_payments (client_id, passenger_id, instalment, amount, paid_on, method, reference, ref_key, received_by, notes, status, receipt_no, verified_by, verified_at, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(cid,p.id,body.instalment,amounts[i],body.paid_on,method_,reference,ref_key||null,clip(body.received_by,80)||by,String(body.notes??'').trim().slice(0,500),verify?'verified':'pending',nos[i]||null,verify?by:null,verify?t:null,t,by),
      env.DB.prepare(`INSERT INTO kmc_payment_splits (payment_id, client_id, split_no, pax, paid_by) VALUES (last_insert_rowid(),?,?,?,?)`).bind(cid,split_no,n,paid_by)]).concat(kmcRoomSet(env,cid,ids,sharing)));
    const payments=pax.map((p,i)=>({id:r[i*2].meta.last_row_id, passenger_id:p.id, amount:amounts[i], receipt_no:nos[i]||null}));
    for(const [i,x] of payments.entries()) await audit('payment',x.id,verify?'record_verify':'record',{joint:split_no, total, passengers:n, ...(paid_by?{paid_by}:{}), ...(sharing?{room:sharing}:{}), passenger:pax[i].booking_no, instalment:body.instalment, amount:x.amount, method:method_, reference, receipt_no:x.receipt_no});
    return json({ok:true, split_no, total, status:verify?'verified':'pending', payments, ...(verify?{accounts:await post(payments.map(x=>x.id))}:{})});
  }
  if(path==='/passengers/bulk'){
    need('passengers');
    const all=await load(), pax=chosen(all,uniq(body.ids)), set={}, given=k=>String(body[k]??'').trim()!=='';
    if(given('departure_id')) set.departure_id=Number(body.departure_id);
    if(given('plan')) set.plan=clip(body.plan,60);
    if(given('package_cost')){ const c=Number(body.package_cost); if(!isFinite(c)||c<0) throw err(400,'Package cost must be a number, 0 or more.'); set.package_cost=m2(c); }
    if(!Object.keys(set).length) throw err(400,'Fill in what should change.');
    const todo=pax.filter(p=>Object.keys(set).some(k=>String(p[k]??'')!==String(set[k]))), t=nowIso();
    if(set.departure_id!==undefined){
      const move=pax.filter(p=>p.departure_id!==set.departure_id), stuck=move.filter(p=>p.group_id);
      if(stuck.length) throw err(400,`${stuck.map(p=>p.name).join(', ')} ${stuck.length===1?'is':'are'} in a group booking. Move the whole group from its Edit button.`);
      await kmcSeats(env,cid,set.departure_id,move.length,body);
    }
    const keys=Object.keys(set);
    if(todo.length) await env.DB.batch(todo.map(p=>env.DB.prepare(`UPDATE kmc_passengers SET ${keys.map(k=>k+'=?').join(', ')}, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND status='active'`).bind(...keys.map(k=>set[k]),t,by,cid,p.id)));
    for(const p of todo) await audit('passenger',p.id,'update',Object.fromEntries(keys.filter(k=>String(p[k]??'')!==String(set[k])).map(k=>[k,[p[k]??'',set[k]]])));
    return json({ok:true, changed:todo.length});
  }
  return null;
}
