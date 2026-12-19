/* ═══════════════════════════════════════════════════════════════════════════
   💼 UMRAH FINANCE — Phase 2 add-on of 🕌 Umrah & Visa Ops (pure rules; routes in
   umrah-finance-routes.js). Its own switch: Travel Agency → 🧩 Modules → Umrah Finance
   (CLIENTS.umrah_finance_enabled = 'Yes'), offered only while Umrah & Visa Ops is on.

   • B2B agents: account code, agreed rates per product, payment terms, credit limit, opening
     balance. Bookings / visas under an agent get the agreed rate and a credit-limit check.
   • Invoices: individual or consolidated for a period, from the agent's not-yet-invoiced bookings
     and visas; an item can sit on one live invoice only. Cancelled invoices free their items.
   • Credit notes, agent receipts allocated across invoices, statement of account with running
     balance and amount in words, receivables ageing.
   • Suppliers: bills, payments, credit notes and balances. A bill can be tagged to a departure and
     a cost category — those bills ARE the trip's actual costs, so nothing is counted twice:
     for each cost group the actual bills replace the estimate from the departure setup.
   • Hamla settlement per trip / period, trip profitability, monthly P&L, sales performance.
   ═══════════════════════════════════════════════════════════════════════════ */
import {uoMoney,uoDay,uoAvailable,uoOn} from './umrah-ops.js';

const yes=v=>String(v||'').trim().toLowerCase()==='yes';
const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const pos=v=>Math.max(0,uoMoney(v));
const int=(v,min=0,max=100000)=>{ const n=Math.floor(Number(v)); return Number.isFinite(n)?Math.min(max,Math.max(min,n)):min; };

export function ufOn(c){ return uoOn(c) && yes(c?.umrah_finance_enabled); }
export function ufAvailable(c){ return uoAvailable(c) && uoOn(c); }

// Who may do what (on top of the Umrah Ops roles).
export const UF_CAN={
  agents_view:['manager','accounts','sales','operations'],   // pick an agent on a booking
  agents_edit:['manager','accounts'],
  invoices:['manager','accounts'],
  agent_receipts:['manager','accounts'],
  credit_notes:['manager','accounts'],
  credit_override:['manager'],
  suppliers:['manager','accounts'],
  supplier_txns:['manager','accounts'],
  reports:['manager','accounts'],
};
export const ufCan=(role,cap)=>!!UF_CAN[cap]?.includes(role);
export const ufCanMap=role=>Object.fromEntries(Object.keys(UF_CAN).map(k=>[k,ufCan(role,k)]));

/* ── agents ── */
export function ufCleanAgent(b,prev={}){
  const o={...prev};
  for(const [k,n] of Object.entries({name:120,code:20,contact:80,phone:30,email:120,address:300,cr:40,account_manager:120,notes:1000})) if(k in b) o[k]=clip(b[k],n);
  if('code' in b) o.code=String(o.code||'').toUpperCase().replace(/[^A-Z0-9\-]/g,'');
  if('payment_terms_days' in b) o.payment_terms_days=int(b.payment_terms_days,0,365);
  if('credit_limit' in b) o.credit_limit=pos(b.credit_limit);
  if('opening_balance' in b) o.opening_balance=uoMoney(b.opening_balance);
  if('opening_date' in b) o.opening_date=uoDay(b.opening_date);
  if('allow_credit' in b) o.allow_credit=b.allow_credit===true||b.allow_credit==='true'||yes(b.allow_credit);
  if('active' in b) o.active=b.active!==false&&b.active!=='false';
  if('rates' in b){
    const r={}; if(b.rates&&typeof b.rates==='object') for(const [k,v] of Object.entries(b.rates)){ const key=clip(k,60); const n=Number(v); if(key&&v!==''&&v!=null&&Number.isFinite(n)&&n>=0) r[key]=uoMoney(n); }
    o.rates=r;
  }
  o.payment_terms_days=o.payment_terms_days??30; o.credit_limit=o.credit_limit??0; o.opening_balance=o.opening_balance??0;
  o.active=o.active??true; o.allow_credit=o.allow_credit??true; o.rates=o.rates||{};
  if(!o.name) return {error:'Agent / company name is required.'};
  return {agent:o};
}
// Agreed rate for a product, else null (the normal price applies).
export function ufAgentRate(agent,product){
  if(!agent||!product) return null;
  const r=agent.rates||{};
  const key=Object.keys(r).find(k=>k.trim().toLowerCase()===String(product).trim().toLowerCase());
  return key!=null?uoMoney(r[key]):null;
}
// Over the credit limit? limit 0 = no limit set.
export function ufCreditCheck(agent,exposure,adding){
  const limit=uoMoney(agent?.credit_limit);
  if(!(limit>0)) return {ok:true};
  const after=uoMoney(exposure+adding);
  return after>limit?{ok:false, limit, exposure:uoMoney(exposure), after, over:uoMoney(after-limit)}:{ok:true, limit, after};
}

/* ── invoice lines ── */
// One booking → package line + visa line (+ surcharge / discount). One visa → one line.
export function ufLinesForBooking(bk,dep){
  const lines=[], date=dep?.depart_date||String(bk.created_at||'').slice(0,10);
  const name=`${bk.main_name||''}${bk.pax>1?` +${bk.pax-1}`:''}`;
  if(bk.override_total!=null){
    lines.push({item_type:'booking',item_id:bk.id,ref:bk.ref,date,name,passport:'',product:`${dep?.package||'Umrah package'} (agreed total)`,qty:1,rate:uoMoney(bk.total),discount:0,amount:uoMoney(bk.total)});
    return lines;
  }
  if(bk.chargeable) lines.push({item_type:'booking',item_id:bk.id,ref:bk.ref,date,name,passport:'',product:`Umrah ${dep?.package||'package'}`,qty:bk.chargeable,rate:uoMoney(bk.package_amount/bk.chargeable),discount:0,amount:uoMoney(bk.package_amount)});
  if(bk.visas) lines.push({item_type:'booking',item_id:bk.id,ref:bk.ref,date,name,passport:'',product:dep?.default_visa_type||'Saudi Umrah',qty:bk.visas,rate:uoMoney(bk.visa_amount/bk.visas),discount:0,amount:uoMoney(bk.visa_amount)});
  if(bk.surcharge) lines.push({item_type:'booking',item_id:bk.id,ref:bk.ref,date,name,passport:'',product:'Room surcharge',qty:1,rate:uoMoney(bk.surcharge),discount:0,amount:uoMoney(bk.surcharge)});
  if(bk.discount && lines.length){ const l=lines[0]; l.discount=uoMoney(bk.discount); l.amount=uoMoney(l.amount-bk.discount); }
  if(!lines.length) lines.push({item_type:'booking',item_id:bk.id,ref:bk.ref,date,name,passport:'',product:dep?.package||'Umrah package',qty:1,rate:uoMoney(bk.total),discount:0,amount:uoMoney(bk.total)});
  return lines;
}
export function ufLineForVisa(v){
  return {item_type:'visa',item_id:v.id,ref:v.ref,date:v.booked_on||String(v.created_at||'').slice(0,10),name:v.full_name,passport:v.passport_no||'',
    product:v.visa_type||'Visa',qty:1,rate:uoMoney(v.price),discount:uoMoney(v.discount),amount:uoMoney(v.total)};
}
// Consolidated summary: same product + rate grouped ("Saudi multiple entry visa · 5 × 440").
export function ufSummary(lines){
  const m=new Map();
  for(const l of lines){ const k=`${l.product}|${l.rate}`; const g=m.get(k)||{product:l.product,rate:l.rate,qty:0,discount:0,amount:0}; g.qty+=l.qty; g.discount=uoMoney(g.discount+l.discount); g.amount=uoMoney(g.amount+l.amount); m.set(k,g); }
  return [...m.values()];
}
export function ufDueDate(date,days){
  const d=new Date((uoDay(date)||new Date().toISOString().slice(0,10))+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+int(days,0,365)); return d.toISOString().slice(0,10);
}

/* ── balances ── */
// Invoice balance = total − allocated receipts − credit notes against it.
export function ufInvoiceBalance(inv,allocs,credits){
  if(inv.status==='cancelled') return {paid:0,credited:0,balance:0,status:'cancelled'};
  const paid=uoMoney(allocs.filter(a=>Number(a.invoice_id)===Number(inv.id)).reduce((s,a)=>s+uoMoney(a.amount),0));
  const credited=uoMoney(credits.filter(c=>Number(c.invoice_id)===Number(inv.id)&&c.status!=='cancelled').reduce((s,c)=>s+uoMoney(c.amount),0));
  const balance=uoMoney(inv.total-paid-credited);
  return {paid,credited,balance:Math.max(0,balance),status:balance<=0?'paid':paid+credited>0?'partial':'unpaid'};
}
export const UF_AGE_BUCKETS=[['current','Not yet due'],['d30','1–30 days'],['d60','31–60 days'],['d90','61–90 days'],['d90p','Over 90 days']];
export function ufAgeBucket(due,today){
  if(!due||due>=today) return 'current';
  const days=Math.round((Date.parse(today+'T00:00:00Z')-Date.parse(due+'T00:00:00Z'))/86400000);
  return days<=30?'d30':days<=60?'d60':days<=90?'d90':'d90p';
}
// Statement of account. txns: [{date, type, ref, detail, debit, credit}] (any order).
export function ufStatement(agent,txns,from,to){
  const within=t=>(!from||t.date>=from)&&(!to||t.date<=to);
  const before=txns.filter(t=>from&&t.date<from);
  let opening=uoMoney(agent.opening_balance||0);
  for(const t of before) opening=uoMoney(opening+uoMoney(t.debit)-uoMoney(t.credit));
  const rows=txns.filter(within).sort((a,b)=>a.date.localeCompare(b.date)||(a.seq||0)-(b.seq||0));
  let bal=opening; const out=[];
  for(const t of rows){ bal=uoMoney(bal+uoMoney(t.debit)-uoMoney(t.credit)); out.push({...t, balance:bal}); }
  const debit=uoMoney(rows.reduce((s,t)=>s+uoMoney(t.debit),0)), credit=uoMoney(rows.reduce((s,t)=>s+uoMoney(t.credit),0));
  return {opening, rows:out, debit, credit, closing:bal};
}

/* ── suppliers ── */
export const UF_SUPPLIER_TYPES=['visa','hamla','hotel','bus','guide','ziyarah','other'];
export const UF_COST_CATEGORIES=[['bus','Bus / transport'],['hotel','Hotels'],['guide','Guide'],['ziyarah','Ziyarah'],['visa','Visa supplier'],['hamla','Hamla share'],['commission','Commission'],['other','Other trip cost'],['overhead','Overhead (not a trip)']];
const DIRECT=['bus','hotel','guide','ziyarah','other'];
export function ufCleanSupplier(b,prev={}){
  const o={...prev};
  for(const [k,n] of Object.entries({name:120,phone:30,email:120,contact:80,notes:1000})) if(k in b) o[k]=clip(b[k],n);
  if('type' in b) o.type=UF_SUPPLIER_TYPES.includes(b.type)?b.type:'other';
  if('opening_balance' in b) o.opening_balance=uoMoney(b.opening_balance);
  if('active' in b) o.active=b.active!==false&&b.active!=='false';
  o.type=o.type||'other'; o.opening_balance=o.opening_balance??0; o.active=o.active??true;
  if(!o.name) return {error:'Supplier name is required.'};
  return {supplier:o};
}
export const UF_TXN_KINDS={bill:'Bill',payment:'Payment',advance:'Advance',credit:'Credit note / refund'};
export function ufCleanTxn(b,cats=UF_COST_CATEGORIES.map(c=>c[0])){
  const kind=Object.hasOwn(UF_TXN_KINDS,b?.kind)?b.kind:'';
  if(!kind) return {error:'Choose bill, payment, advance or credit note.'};
  const amount=uoMoney(b?.amount); if(!(amount>0)) return {error:'Amount must be more than 0.'};
  const category=kind==='bill'?(cats.includes(b?.category)?b.category:''):(cats.includes(b?.category)?b.category:'');
  if(kind==='bill' && !category) return {error:'Choose the cost category.'};
  return {txn:{kind,amount,date:uoDay(b?.date)||new Date().toISOString().slice(0,10),departure_id:Number(b?.departure_id)||null,category,
    reference:clip(b?.reference,80),method:clip(b?.method,30),note:clip(b?.note,300)}};
}
// Supplier balance we owe: opening + bills − payments − advances − credits (reversed rows ignored).
export function ufSupplierBalance(sup,txns){
  const live=txns.filter(t=>!t.reversed_at);
  const sum=k=>uoMoney(live.filter(t=>t.kind===k).reduce((s,t)=>s+uoMoney(t.amount),0));
  const bills=sum('bill'), paid=uoMoney(sum('payment')+sum('advance')), credits=sum('credit');
  return {opening:uoMoney(sup.opening_balance||0), bills, paid, credits, balance:uoMoney((sup.opening_balance||0)+bills-paid-credits)};
}

/* ── trip profitability ── */
// est: the departure's planned costs; bills: supplier bills tagged to this departure.
// A cost group uses its actual bills as soon as it has any, otherwise its estimate.
export function ufTripProfit({sales,pax,visas,dep,bills}){
  const live=bills.filter(b=>!b.reversed_at&&b.kind==='bill');
  const act=cat=>uoMoney(live.filter(b=>cat.includes(b.category)).reduce((s,b)=>s+uoMoney(b.amount),0));
  const has=cat=>live.some(b=>cat.includes(b.category));
  const perTripHamla=uoMoney(dep?.hamla_share_per_trip);
  const est={direct:uoMoney(pax*uoMoney(dep?.cost_per_pax)), visa:uoMoney(visas*uoMoney(dep?.visa_cost)),
    hamla:uoMoney(perTripHamla>0?perTripHamla:pax*uoMoney(dep?.hamla_share_per_pax)), commission:0};
  const groups=[['direct','Direct costs (bus, hotels, guide, Ziyarah…)',DIRECT],['visa','Visa supplier',['visa']],['hamla','Hamla share',['hamla']],['commission','Commission',['commission']]];
  const rows=groups.map(([k,label,cats])=>({key:k,label,estimate:est[k],actual:has(cats)?act(cats):null,used:has(cats)?act(cats):est[k],source:has(cats)?'actual':'estimate'}));
  const estTotal=uoMoney(rows.reduce((s,r)=>s+r.estimate,0)), used=uoMoney(rows.reduce((s,r)=>s+r.used,0));
  return {sales:uoMoney(sales), rows, estimated_costs:estTotal, costs:used,
    estimated_profit:uoMoney(sales-estTotal), profit:uoMoney(sales-used), all_actual:rows.every(r=>r.source==='actual'||r.estimate===0)};
}
// Hamla due for one departure: per trip amount if set, else own passengers × share per pax.
export function ufHamlaDue(dep,pax){
  const per=uoMoney(dep?.hamla_share_per_trip);
  return per>0?{basis:'per trip',rate:per,pax,due:per}:{basis:'per pax',rate:uoMoney(dep?.hamla_share_per_pax),pax,due:uoMoney(pax*uoMoney(dep?.hamla_share_per_pax))};
}
