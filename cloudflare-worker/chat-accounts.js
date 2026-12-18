/* ── 💰 Accounts in the Inbox side panel (chats-travel.js) ──
   One customer's money as the finance module (Trip Accounts) has it: every trip with its package
   value, what has been paid and what is still due, and each receipt — so the agent answering the chat
   sees the same numbers as accounts. Payments taken from the panel go through the normal routes
   (/travel-acc/money, or /packages-pro/payments for a departure booking, which links to accounts itself).
   A trip with nothing in the books yet shows its quote (and the deposit typed on the trip) instead. */
import {m2,tfCancelled,tfTripSummary} from './travel-accounts.js';

export const caPhoneKey=p=>{ const d=String(p||'').replace(/\D/g,''); return d.length>=7?d.slice(-9):''; };
// Same number with or without the country code (+974 5550 1111 = 55501111): the shorter one's last digits, 7 at least.
export const caSamePhone=(a,b)=>{ const x=caPhoneKey(a), y=caPhoneKey(b), n=Math.min(x.length,y.length); return n>=7&&x.slice(-n)===y.slice(-n); };

// data = tfLoad(); ids = Trips row ids the Inbox matched to this lead; pp = Map(trip_id → {booking_id, ref}).
export function caLeadAccounts(data,settings,{ids=[],phone='',currency='',pp=new Map()}={}){
  const want=new Set(ids.map(Number).filter(n=>n>0));
  const mine=data.trips.filter(t=>want.has(Number(t.trip_id))||caSamePhone(phone,t.phone));
  const trips=mine.map(t=>{
    const s=tfTripSummary(t,data.lines,data.money,settings), cancelled=tfCancelled(t);
    const quote=!s.recorded;     // nothing in the books yet: the trip's own quote and deposit
    const value=cancelled?0:quote?m2(t.quote_sell):s.sales;
    const paid=quote?Math.max(s.received,m2(t.quote_deposit)):s.received;
    const receipts=data.money.filter(m=>Number(m.trip_id)===Number(t.trip_id)&&(m.kind==='receipt'||m.kind==='refund'))
      .map(m=>({id:m.id, no:m.no, kind:m.kind, date:m.date, amount:m2(m.amount), method:m.method, ref:m.ref||'', status:m.status}))
      .sort((a,b)=>String(b.date).localeCompare(String(a.date))||b.id-a.id);
    const link=pp.get(Number(t.trip_id))||null;
    return {trip_id:Number(t.trip_id), package:t.package, depart_date:t.depart_date, status:t.status, cancelled, closed:!!t.closed_at, recorded:s.recorded,
      currency:currency||t.currency||'', value, paid:m2(paid), balance:cancelled?0:m2(Math.max(0,value-paid)), from_quote:quote&&(value>0||paid>0),
      invoice_no:String(t.invoice_no||''), receipts, packages_pro:link};
  }).sort((a,b)=>String(b.depart_date||'').localeCompare(String(a.depart_date||'')));
  const live=trips.filter(t=>!t.cancelled), sum=f=>m2(live.reduce((a,t)=>a+f(t),0));
  return {currency, trips, totals:{value:sum(t=>t.value), paid:sum(t=>t.paid), balance:sum(t=>t.balance), trips:live.length}};
}

// Departure bookings (Packages Pro) that are linked to these trips: their payments go through Packages Pro.
export async function caPackagesProLinks(env,cid,tripIds){
  const ids=[...new Set(tripIds.map(Number).filter(n=>n>0))].slice(0,100), out=new Map();
  if(!ids.length) return out;
  try{
    const {results}=await env.DB.prepare(`SELECT id, ref, status, CAST(json_extract(data_json,'$.trip_id') AS INTEGER) trip_id FROM tpp_bookings
      WHERE client_id=? AND CAST(json_extract(data_json,'$.trip_id') AS INTEGER) IN (${ids.map(()=>'?').join(',')})`).bind(cid,...ids).all();
    for(const r of results||[]) out.set(Number(r.trip_id),{booking_id:r.id, ref:r.ref, status:r.status});
  }catch(_){}   // no Packages Pro tables on this account
  return out;
}
