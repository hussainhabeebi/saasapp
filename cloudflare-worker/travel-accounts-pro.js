/* ── 💼 Travel accounts — professional reports and checks (pure functions; routes in travel-accounts-routes.js) ──
   Payment plans and ageing, quoted vs actual profit, staff commission, B2B agent statements, supplier blocks,
   departure P&L, year-on-year, customer value, branch net profit, BSP reconciliation, year-end balances,
   accountant export, the owner's daily summary and customer credit (wallet). Travel-agency accounts only. */
import {J,m2,day,todayIso,addDays,daysBetween,tfTripSummary,tfSummaries,tfSupplierLedger,tfCustomerKey,tfCancelled,tfDate,tfLive,
  tfPlanStatus,tfAgentExposure,tfBlockUse,tfExceptions,TF_CREDIT,TF_EXPENSE_CATS} from './travel-accounts.js';

const inRange=(d,from,to)=>!!d&&(!from||d>=from)&&(!to||d<=to);
const sumBy=(a,f)=>m2(a.reduce((s,x)=>s+(Number(f(x))||0),0));
const summaries=(data,settings)=>tfSummaries(data,settings);
const lc=s=>String(s||'').trim().toLowerCase();
const catName=k=>(TF_EXPENSE_CATS.find(c=>c[0]===k)||[,'Other'])[1];

/* ── customer credit (wallet): refunds kept as credit, used on a later receipt ── */
export function tfWallet(key,data){
  const ids=new Set(data.trips.filter(t=>tfCustomerKey(t)===key).map(t=>Number(t.trip_id)));
  const rows=data.money.filter(m=>ids.has(Number(m.trip_id))&&m.status==='posted'&&m.method===TF_CREDIT&&(m.kind==='refund'||m.kind==='receipt'))
    .map(m=>({date:m.date, no:m.no, trip_id:m.trip_id, text:m.kind==='refund'?'Kept as credit':'Used on a trip', in:m.kind==='refund'?m2(m.amount):0, out:m.kind==='receipt'?m2(m.amount):0}))
    .sort((a,b)=>(a.date||'').localeCompare(b.date||''));
  let run=0; for(const r of rows){ run=m2(run+r.in-r.out); r.balance=run; }
  return {balance:run, rows};
}
export function tfWallets(data){
  const keyOf=new Map(data.trips.map(t=>[Number(t.trip_id),tfCustomerKey(t)])), out=new Map();
  for(const m of data.money.filter(m=>m.status==='posted'&&m.method===TF_CREDIT)){
    const k=keyOf.get(Number(m.trip_id)); if(!k) continue;
    out.set(k,m2((out.get(k)||0)+(m.kind==='refund'?m2(m.amount):m.kind==='receipt'?-m2(m.amount):0)));
  }
  return out;
}

/* ── payment plans ── */
export function tfPlanFor(data,tripId,S=null,today=todayIso()){
  const p=(data.plans||[]).find(x=>x.trip_id===Number(tripId)); if(!p||!p.items.length) return null;
  const s=S?S.get(Number(tripId)):tfTripSummary(data.trips.find(t=>Number(t.trip_id)===Number(tripId))||{trip_id:tripId},data.lines,data.money);
  const items=tfPlanStatus(p.items,s?.received||0,today);
  return {items, total:sumBy(items,i=>i.amount), open:sumBy(items,i=>i.open), next:items.find(i=>i.open>0.004)||null, overdue:sumBy(items.filter(i=>i.overdue_days>0),i=>i.open), differs:s&&s.sales>0?m2(sumBy(items,i=>i.amount)-s.sales):0};
}
// Who owes us, by how late. With a plan, each instalment is due on its date; without one, the balance is due on the travel date.
export function tfAgeing(data,settings,today=todayIso()){
  const S=summaries(data,settings), rows=[], B={current:0,d30:0,d60:0,d90:0,d90p:0};
  const bucket=d=>d<=0?'current':d<=30?'d30':d<=60?'d60':d<=90?'d90':'d90p';
  for(const t of data.trips){
    const s=S.get(Number(t.trip_id)); if(s.cancelled||!s.recorded||s.balance<=0.004) continue;
    const plan=tfPlanFor(data,t.trip_id,S,today), r={trip_id:t.trip_id, name:t.name, phone:t.phone, package:t.package, depart_date:t.depart_date, agent:t.agent, balance:s.balance, current:0,d30:0,d60:0,d90:0,d90p:0, plan:!!plan};
    if(plan){ for(const i of plan.items.filter(i=>i.open>0.004)) r[bucket(i.overdue_days)]=m2(r[bucket(i.overdue_days)]+i.open);
      const rest=m2(s.balance-plan.open); if(rest>0.004){ const D=tfDate(t); r[bucket(D&&D<today?daysBetween(D,today):0)]=m2(r[bucket(D&&D<today?daysBetween(D,today):0)]+rest); } }
    else{ const D=tfDate(t); r[bucket(D&&D<today?daysBetween(D,today):0)]=s.balance; }
    r.days_late=Math.max(0,...(plan?plan.items.map(i=>i.overdue_days):[]),tfDate(t)&&tfDate(t)<today?daysBetween(tfDate(t),today):0);
    for(const k of Object.keys(B)) B[k]=m2(B[k]+r[k]);
    rows.push(r);
  }
  return {rows:rows.sort((a,b)=>b.days_late-a.days_late||b.balance-a.balance), totals:{...B, total:m2(Object.values(B).reduce((a,x)=>a+x,0))}};
}
// Instalments to remind about today: due in `before` days, due today, or overdue (once a week).
export function tfPlanReminders(data,settings,today=todayIso()){
  const S=summaries(data,settings), out=[], before=Number(settings.plan_reminders?.before)||0;
  for(const p of (data.plans||[])){
    const t=data.trips.find(x=>Number(x.trip_id)===p.trip_id); if(!t||tfCancelled(t)) continue;
    const plan=tfPlanFor(data,p.trip_id,S,today); if(!plan) continue;
    for(const i of plan.items.filter(i=>i.open>0.004&&i.due)){
      const left=daysBetween(today,i.due);
      const stage=left===before&&before>0?`i${i.n}-${i.due}-pre`:left===0?`i${i.n}-${i.due}-due`:left<0&&(-left)%7===0?`i${i.n}-${i.due}-late${-left}`:'';
      if(stage) out.push({trip_id:t.trip_id, name:t.name, phone:t.phone, package:t.package, n:i.n, due:i.due, amount:i.open, days_left:left, stage});
    }
  }
  return out;
}

/* ── quoted vs actual profit ── */
export function tfQuoteVsActual(data,settings,p={}){
  const S=summaries(data,settings), from=day(p.from), to=day(p.to);
  const rows=data.trips.filter(t=>(m2(t.quote_sell)||m2(t.quote_cost))&&!tfCancelled(t)).filter(t=>!from&&!to||inRange(tfDate(t),from,to)).map(t=>{ const s=S.get(Number(t.trip_id));
    const qp=m2(m2(t.quote_sell)-m2(t.quote_cost));
    return {trip_id:t.trip_id, name:t.name, package:t.package, depart_date:t.depart_date, assigned_to:t.assigned_to, quote_sell:m2(t.quote_sell), quote_cost:m2(t.quote_cost), quote_profit:qp,
      sales:s.sales, costs:s.costs, profit:s.recorded?s.profit:null, diff:s.recorded?m2(s.profit-qp):null, recorded:s.recorded}; })
    .sort((a,b)=>(a.diff??0)-(b.diff??0));
  const rec=rows.filter(r=>r.recorded);
  return {rows, totals:{quote_profit:sumBy(rec,r=>r.quote_profit), profit:sumBy(rec,r=>r.profit), diff:sumBy(rec,r=>r.diff), leaking:rec.filter(r=>r.diff<-0.004).length}};
}

/* ── staff commission: % of profit on fully paid trips that travelled in the month ── */
export function tfCommission(data,settings,month,today=todayIso()){
  const m=/^\d{4}-\d{2}$/.test(month||'')?month:today.slice(0,7), S=summaries(data,settings), cs=settings.commission||{};
  const paid=new Map((data.comm||[]).map(c=>[Number(c.trip_id),c])), rows=[];
  for(const t of data.trips){
    const D=tfDate(t); if(!D||D.slice(0,7)!==m||D>today||!t.assigned_to) continue;
    const s=S.get(Number(t.trip_id)); if(s.cancelled||!s.recorded||s.profit<=0) continue;
    const rate=cs.rates?.[lc(t.assigned_to)]??cs.pct??0, p=paid.get(Number(t.trip_id));
    rows.push({trip_id:t.trip_id, name:t.name, package:t.package, depart_date:D, email:t.assigned_to, profit:s.profit, balance:s.balance, fully_paid:s.balance<=0.004, rate,
      amount:p?m2(p.amount):m2(s.profit*rate/100), paid:!!p, paid_month:p?.month||''});
  }
  const staff=new Map(); for(const r of rows){ const o=staff.get(r.email)||{email:r.email, trips:0, profit:0, due:0, waiting:0, paid:0}; o.trips++; o.profit=m2(o.profit+r.profit);
    if(r.paid) o.paid=m2(o.paid+r.amount); else if(r.fully_paid) o.due=m2(o.due+r.amount); else o.waiting=m2(o.waiting+r.amount); staff.set(r.email,o); }
  return {month:m, on:!!cs.on, rows:rows.sort((a,b)=>a.email.localeCompare(b.email)), staff:[...staff.values()], due:sumBy([...staff.values()],o=>o.due), paid:sumBy([...staff.values()],o=>o.paid)};
}

/* ── B2B agents ── */
export function tfAgentStatement(agent,data,settings){
  const S=summaries(data,settings), k=lc(agent.name);
  const trips=data.trips.filter(t=>lc(t.agent)===k).map(t=>{ const s=S.get(Number(t.trip_id)); return {trip_id:t.trip_id, name:t.name, package:t.package, depart_date:t.depart_date, status:t.status,
    sales:s.cancelled?s.kept:s.sales, received:s.received, balance:s.balance, profit:s.profit, commission:s.cancelled?0:m2(s.sales*(Number(agent.commission_pct)||0)/100)}; })
    .sort((a,b)=>(a.depart_date||'').localeCompare(b.depart_date||''));
  const balance=sumBy(trips,t=>t.balance), limit=m2(agent.credit_limit);
  return {agent, trips, totals:{sales:sumBy(trips,t=>t.sales), received:sumBy(trips,t=>t.received), balance, profit:sumBy(trips,t=>t.profit), commission:sumBy(trips,t=>t.commission)},
    credit_limit:limit, available:limit>0?m2(limit-balance):null, over_limit:limit>0&&balance>limit};
}
export function tfAgentsSummary(data,settings){
  return (data.agents||[]).map(a=>{ const st=tfAgentStatement(a,data,settings); return {...a, trips:st.trips.length, sales:st.totals.sales, balance:st.totals.balance, profit:st.totals.profit, commission:st.totals.commission, available:st.available, over_limit:st.over_limit}; })
    .sort((a,b)=>a.name.localeCompare(b.name));
}
// Would this sale push the trip's B2B agent over their credit limit?
export function tfAgentCreditCheck(trip,amount,data,settings){
  const a=(data.agents||[]).find(x=>lc(x.name)===lc(trip.agent)&&Number(x.active)!==0); if(!a||!(m2(a.credit_limit)>0)) return null;
  const owed=tfAgentExposure(a.name,data,summaries(data,settings)), after=m2(owed+m2(amount));
  return after>m2(a.credit_limit)?{agent:a.name, limit:m2(a.credit_limit), owed, after}:null;
}

/* ── supplier blocks / advances ── */
export function tfBlocksSummary(data,today=todayIso()){
  const sup=new Map(data.suppliers.map(s=>[Number(s.id),s.name]));
  return (data.blocks||[]).map(b=>{ const u=tfBlockUse(b,data); const D=day(b.release_date);
    return {...b, supplier:sup.get(Number(b.supplier_id))||'', ...u, unsold_value:m2(u.units_left*m2(b.unit_cost)), days_to_release:D?daysBetween(today,D):null,
      warn:b.status==='open'&&u.units_left>0&&!!D&&D>=today&&D<=addDays(today,7), expired:b.status==='open'&&!!D&&D<today&&u.advance_left>0.004}; })
    .sort((a,b)=>(a.release_date||'9999').localeCompare(b.release_date||'9999'));
}

/* ── group / departure P&L (same package, same date), unsold block seats included ── */
export function tfDeparturePL(data,settings,p={}){
  const S=summaries(data,settings), from=day(p.from), to=day(p.to), g=new Map();
  const key=(pkg,d)=>`${lc(pkg)}|${d}`;
  for(const t of data.trips){ const D=tfDate(t); if(!D||(from||to)&&!inRange(D,from,to)) continue; const s=S.get(Number(t.trip_id)); if(!s.recorded&&!(s.cancelled&&s.kept)) continue;
    const k=key(t.package,D), o=g.get(k)||{package:t.package||'—', depart_date:D, trips:0, pax:0, sales:0, costs:0, profit:0, cancelled:0, unsold_units:0, unsold_value:0, written_off:0};
    if(s.cancelled) o.cancelled++; else { o.trips++; o.pax+=Number(t.pax)||1; }
    o.sales=m2(o.sales+(s.cancelled?s.kept:s.sales)); o.costs=m2(o.costs+(s.cancelled?s.cost_principal:s.costs)); o.profit=m2(o.profit+s.profit); g.set(k,o); }
  for(const b of tfBlocksSummary(data)){ const D=day(b.depart_date); if(!D||(from||to)&&!inRange(D,from,to)) continue;
    const k=key(b.package||b.name,D), o=g.get(k)||{package:b.package||b.name, depart_date:D, trips:0, pax:0, sales:0, costs:0, profit:0, cancelled:0, unsold_units:0, unsold_value:0, written_off:0};
    o.unsold_units+=b.units_left; o.unsold_value=m2(o.unsold_value+b.unsold_value); o.written_off=m2(o.written_off+m2(b.writeoff)); o.profit=m2(o.profit-m2(b.writeoff)); g.set(k,o); }
  const rows=[...g.values()].map(o=>({...o, margin_pct:o.sales>0?m2(o.profit/o.sales*100):0, per_pax:o.pax?m2(o.profit/o.pax):0})).sort((a,b)=>b.depart_date.localeCompare(a.depart_date));
  return {rows, totals:{sales:sumBy(rows,r=>r.sales), costs:sumBy(rows,r=>r.costs), profit:sumBy(rows,r=>r.profit), unsold_value:sumBy(rows,r=>r.unsold_value)}};
}

/* ── year on year, month by month (by travel date) ── */
export function tfYoY(data,settings,p={},today=todayIso()){
  const y=/^\d{4}$/.test(String(p.year||''))?Number(p.year):Number(today.slice(0,4)), S=summaries(data,settings);
  const rows=Array.from({length:12},(_,i)=>({month:String(i+1).padStart(2,'0'), trips:0, pax:0, sales:0, profit:0, ly_trips:0, ly_pax:0, ly_sales:0, ly_profit:0}));
  for(const t of data.trips){ const D=tfDate(t); if(!D) continue; const yr=Number(D.slice(0,4)); if(yr!==y&&yr!==y-1) continue; const s=S.get(Number(t.trip_id)); if(!s.recorded&&!(s.cancelled&&s.kept)) continue;
    const r=rows[Number(D.slice(5,7))-1], pre=yr===y?'':'ly_'; if(!s.cancelled){ r[pre+'trips']++; r[pre+'pax']+=Number(t.pax)||1; }
    r[pre+'sales']=m2(r[pre+'sales']+(s.cancelled?s.kept:s.sales)); r[pre+'profit']=m2(r[pre+'profit']+s.profit); }
  const pct=(a,b)=>b?m2((a-b)/Math.abs(b)*100):null;
  for(const r of rows){ r.sales_change_pct=pct(r.sales,r.ly_sales); r.profit_change_pct=pct(r.profit,r.ly_profit); }
  const tot=k=>sumBy(rows,r=>r[k]);
  return {year:y, last_year:y-1, rows, totals:{trips:tot('trips'), pax:tot('pax'), sales:tot('sales'), profit:tot('profit'), ly_trips:tot('ly_trips'), ly_pax:tot('ly_pax'), ly_sales:tot('ly_sales'), ly_profit:tot('ly_profit'),
    sales_change_pct:pct(tot('sales'),tot('ly_sales')), profit_change_pct:pct(tot('profit'),tot('ly_profit'))}};
}

/* ── customer value: top by profit, repeat travellers, late payers ── */
export function tfCustomers(data,settings,today=todayIso()){
  const S=summaries(data,settings), wal=tfWallets(data), g=new Map();
  for(const t of data.trips){ const s=S.get(Number(t.trip_id)); if(!s.recorded&&!s.received) continue;
    const k=tfCustomerKey(t), o=g.get(k)||{key:k, name:t.name, phone:t.phone, trips:0, cancelled:0, sales:0, profit:0, balance:0, late_trips:0, max_days_late:0, last_trip:'', first_trip:''};
    if(s.cancelled) o.cancelled++; else o.trips++;
    o.sales=m2(o.sales+(s.cancelled?s.kept:s.sales)); o.profit=m2(o.profit+s.profit); o.balance=m2(o.balance+s.balance);
    const D=tfDate(t); if(D){ if(D>o.last_trip) o.last_trip=D; if(!o.first_trip||D<o.first_trip) o.first_trip=D; }
    // Late: travelled with money still owed, or an instalment past its date.
    let late=!s.cancelled&&tfLive(t)&&D&&D<today&&s.balance>0.004?daysBetween(D,today):0;
    const plan=tfPlanFor(data,t.trip_id,S,today); if(plan) late=Math.max(late,...plan.items.map(i=>i.overdue_days));
    if(late>0){ o.late_trips++; o.max_days_late=Math.max(o.max_days_late,late); }
    g.set(k,o); }
  const rows=[...g.values()].map(o=>({...o, repeat:o.trips>=2, credit:wal.get(o.key)||0})).sort((a,b)=>b.profit-a.profit);
  return {rows, repeat:rows.filter(r=>r.repeat).length, late_payers:rows.filter(r=>r.late_trips>0).length, total:rows.length};
}

/* ── net profit per branch: trip profit − office expenses ── */
export function tfBranchNet(data,settings,p={}){
  const S=summaries(data,settings), from=day(p.from), to=day(p.to), g=new Map();
  const get=b=>{ const k=b||'—'; const o=g.get(k)||{branch:k, trips:0, trip_profit:0, expenses:0, by_category:{}}; g.set(k,o); return o; };
  for(const t of data.trips){ const s=S.get(Number(t.trip_id)); if(!s.recorded&&!(s.cancelled&&s.kept)) continue; if((from||to)&&!inRange(tfDate(t),from,to)) continue;
    const o=get(t.branch); o.trips++; o.trip_profit=m2(o.trip_profit+s.profit); }
  for(const x of (data.expenses||[]).filter(x=>x.status==='posted'&&(!from&&!to||inRange(x.date,from,to)))){ const o=get(x.branch); o.expenses=m2(o.expenses+m2(x.amount)); const c=catName(x.category); o.by_category[c]=m2((o.by_category[c]||0)+m2(x.amount)); }
  const rows=[...g.values()].map(o=>({...o, net:m2(o.trip_profit-o.expenses)})).sort((a,b)=>b.net-a.net);
  return {rows, totals:{trip_profit:sumBy(rows,r=>r.trip_profit), expenses:sumBy(rows,r=>r.expenses), net:sumBy(rows,r=>r.net)}};
}
export function tfExpenseReport(data,p={}){
  const from=day(p.from), to=day(p.to);
  const rows=(data.expenses||[]).filter(x=>!from&&!to||inRange(x.date,from,to)).map(x=>({...x, category_name:catName(x.category)})).sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id);
  const by={}; for(const x of rows.filter(x=>x.status==='posted')) by[x.category_name]=m2((by[x.category_name]||0)+m2(x.amount));
  return {rows, by_category:by, total:sumBy(rows.filter(x=>x.status==='posted'),x=>x.amount)};
}

/* ── BSP / airline settlement reconciliation ── */
const tkt=s=>String(s||'').replace(/\D/g,'').replace(/^0+/,'');
// Settlement CSV (BSPlink / airline statement): finds the ticket, amount, date, passenger, airline and type columns by their headings.
export function tfBspParse(text){
  const lines=String(text||'').replace(/^﻿/,'').split(/\r?\n/).filter(l=>l.trim()); if(!lines.length) return {rows:[], error:'The file is empty.'};
  const sep=(lines[0].match(/;/g)||[]).length>(lines[0].match(/,/g)||[]).length?';':lines[0].includes('\t')?'\t':',';
  const split=l=>{ const out=[]; let cur='', q=false; for(const ch of l){ if(ch==='"'){ q=!q; continue; } if(ch===sep&&!q){ out.push(cur.trim()); cur=''; } else cur+=ch; } out.push(cur.trim()); return out; };
  const head=split(lines[0]).map(h=>h.toLowerCase());
  const col=re=>head.findIndex(h=>re.test(h));
  const ci={ticket:col(/ticket|document|doc ?no|tkt/), amount:col(/net|total|amount|fare|remit/), date:col(/date|issue/), pax:col(/pax|passenger|name/), airline:col(/airline|carrier|al$/), type:col(/type|trans|kind/)};
  if(ci.ticket<0||ci.amount<0) return {rows:[], error:'Could not find the ticket number and amount columns — the first row should have headings like "Ticket" and "Amount".'};
  const num=s=>{ const n=Number(String(s||'').replace(/[^\d.\-]/g,'')); return Number.isFinite(n)?n:0; };
  const toDate=s=>{ const v=String(s||'').trim(); if(day(v)) return day(v); const m=v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/); if(m){ const y=m[3].length===2?'20'+m[3]:m[3]; return `${y}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`; } return ''; };
  const rows=[];
  for(const l of lines.slice(1)){ const c=split(l); const t=tkt(c[ci.ticket]); if(t.length<6) continue; const amt=num(c[ci.amount]);
    const ty=ci.type>=0?String(c[ci.type]||'').toLowerCase():''; const refund=/rfnd|refund|rf\b|^r$/.test(ty)||amt<0;
    rows.push({ticket:t, kind:refund?'refund':'sale', amount:m2(Math.abs(amt)), date:ci.date>=0?toDate(c[ci.date]):'', pax:ci.pax>=0?String(c[ci.pax]||'').slice(0,80):'', airline:ci.airline>=0?String(c[ci.airline]||'').slice(0,40):''}); }
  return {rows};
}
// Our tickets = flight cost lines whose ref holds the ticket number.
export function tfBspRecon(data,bsp,p={}){
  const from=day(p.from), to=day(p.to), tol=0.5;
  const ours=new Map(); for(const l of data.lines.filter(l=>l.kind==='cost'&&l.product==='flight'&&l.status==='active')){ for(const part of String(l.ref||'').split(/[,\s\/]+/)){ const t=tkt(part); if(t.length>=6) ours.set(t,l); } }
  const trips=new Map(data.trips.map(t=>[Number(t.trip_id),t]));
  const rows=[], seen=new Set();
  for(const b of bsp.filter(b=>!from&&!to||inRange(b.date,from,to))){
    const l=ours.get(b.ticket), t=l?trips.get(Number(l.trip_id)):null; seen.add(b.ticket);
    const base={ticket:b.ticket, kind:b.kind, date:b.date, pax:b.pax, airline:b.airline, bsp_amount:m2(b.amount), our_amount:l?m2(l.amount):null, trip_id:l?.trip_id||null, name:t?.name||'', package:t?.package||''};
    if(b.kind==='refund'){
      // The airline refunded us: has the customer been refunded (or the money kept as credit) on that trip?
      const ref=t?sumBy(data.money.filter(m=>Number(m.trip_id)===Number(t.trip_id)&&m.kind==='refund'&&m.status==='posted'),m=>m.amount):0;
      rows.push({...base, status:!l?'not_recorded':ref>0.004||tfCancelled(t||{})&&ref>0?'ok':'refund_not_passed', text:!l?'Refund for a ticket we have no record of':ref>0.004?'Refund passed to the customer':'Airline refunded us — no refund or credit recorded for the customer'});
      continue;
    }
    if(!l) rows.push({...base, status:'not_recorded', text:'Ticket in the settlement but not in our trips'});
    else if(Math.abs(m2(l.amount)-m2(b.amount))>tol) rows.push({...base, status:'wrong_fare', diff:m2(b.amount-l.amount), text:`We recorded ${m2(l.amount)}, the airline charged ${m2(b.amount)}`});
    else rows.push({...base, status:'ok', text:'Matches'});
  }
  for(const [t,l] of ours){ if(seen.has(t)) continue; const d=day(l.line_date); if((from||to)&&!inRange(d,from,to)) continue; const tr=trips.get(Number(l.trip_id));
    rows.push({ticket:t, kind:'sale', date:d, bsp_amount:null, our_amount:m2(l.amount), trip_id:l.trip_id, name:tr?.name||'', package:tr?.package||'', status:'not_in_bsp', text:'Recorded by us but not in the settlement'}); }
  // A sale line on a trip with a flight cost but no matching sale = unbilled.
  for(const r of rows.filter(r=>r.trip_id&&r.status!=='not_in_bsp')){ const has=data.lines.some(l=>Number(l.trip_id)===Number(r.trip_id)&&l.kind==='sale'&&l.status==='active'); if(!has&&r.status==='ok'){ r.status='unbilled'; r.text='Ticket cost recorded but the customer was never billed'; } }
  const rank={not_recorded:0,wrong_fare:1,refund_not_passed:2,unbilled:3,not_in_bsp:4,ok:5};
  rows.sort((a,b)=>rank[a.status]-rank[b.status]);
  const count=s=>rows.filter(r=>r.status===s).length;
  return {rows, counts:{ok:count('ok'), not_recorded:count('not_recorded'), wrong_fare:count('wrong_fare'), refund_not_passed:count('refund_not_passed'), unbilled:count('unbilled'), not_in_bsp:count('not_in_bsp')}, imported:bsp.length};
}

/* ── year-end: opening and closing balances, the year's result ── */
// Everything as it stood at the end of `d` (lines, money, expenses dated on/before it).
export function tfDataAt(data,d){
  const ok=x=>!!x&&x<=d;
  return {...data, lines:data.lines.filter(l=>ok(day(l.line_date)||day(l.created_at))), money:data.money.filter(m=>ok(m.date)), expenses:(data.expenses||[]).filter(x=>ok(x.date)),
    blocks:(data.blocks||[]).map(b=>ok(day(b.writeoff_date))?b:{...b, writeoff:0}), suppliers:data.suppliers.map(s=>ok(day(s.opening_date))||!day(s.opening_date)?s:{...s, opening_balance:0})};
}
function balancesAt(data,settings,d){
  const D=tfDataAt(data,d), S=summaries(D,settings), wal=tfWallets(D);
  let owed=0, held=0; for(const t of D.trips){ const s=S.get(Number(t.trip_id)); if(s.cancelled) continue; const T=tfDate(t);
    if(T&&T<=d) owed+=s.balance; else held+=s.received; }
  return {customers_owe:m2(owed), deposits_held:m2(held), suppliers_owed:sumBy(D.suppliers,s=>tfSupplierLedger(s,D).balance), customer_credit:sumBy([...wal.values()],x=>x)};
}
export function tfYearEnd(data,settings,p={},today=todayIso()){
  const y=/^\d{4}$/.test(String(p.year||''))?Number(p.year):Number(today.slice(0,4))-(today.slice(5)<'02-01'?1:0);
  const start=`${y}-01-01`, end=`${y}-12-31`, open=balancesAt(data,settings,`${y-1}-12-31`), close=balancesAt(data,settings,end>today?today:end);
  const S=summaries(data,settings), trips=data.trips.filter(t=>inRange(tfDate(t),start,end));
  const sales=sumBy(trips,t=>{ const s=S.get(Number(t.trip_id)); return s.cancelled?s.kept:s.recorded?s.sales:0; }), profit=sumBy(trips,t=>{ const s=S.get(Number(t.trip_id)); return s.recorded||s.cancelled?s.profit:0; });
  const exp=sumBy((data.expenses||[]).filter(x=>x.status==='posted'&&inRange(x.date,start,end)),x=>x.amount);
  const wo=sumBy((data.blocks||[]).filter(b=>inRange(day(b.writeoff_date),start,end)),b=>b.writeoff);
  const comm=sumBy((data.comm||[]).filter(c=>String(c.month).startsWith(String(y))),c=>c.amount);
  const open_trips=data.trips.filter(t=>{ const s=S.get(Number(t.trip_id)); return !s.cancelled&&tfDate(t)&&tfDate(t)<=end&&(s.balance>0.004||!t.closed_at)&&s.recorded; }).length;
  return {year:y, opening:open, closing:close, result:{sales, trip_profit:profit, expenses:exp, written_off:wo, commission:comm, net:m2(profit-exp-wo-comm)}, open_trips,
    note:'Opening balances for next year = the closing column. Trips still open at year end stay open and carry over.'};
}

/* ── export for the accountant ── */
export function tfExport(kind,data,settings,p={}){
  const from=day(p.from), to=day(p.to), inR=d=>!from&&!to||inRange(d,from,to);
  const trips=new Map(data.trips.map(t=>[Number(t.trip_id),t])), sup=new Map(data.suppliers.map(s=>[Number(s.id),s.name]));
  if(kind==='money') return data.money.filter(m=>inR(m.date)).map(m=>({no:m.no, date:m.date, type:m.kind, status:m.status, amount:m2(m.amount), method:m.method, currency_paid:m.fc_currency||'', foreign_amount:m.fc_currency?m2(m.fc_amount):'', rate:m.fc_currency?m.fx_rate:'',
    trip_id:m.trip_id||'', customer:trips.get(Number(m.trip_id))?.name||'', supplier:sup.get(Number(m.supplier_id))||'', branch:m.branch, ref:m.ref, note:m.note, by:m.created_by, cancel_reason:m.status==='cancelled'?m.reason:''}));
  if(kind==='lines') return data.lines.filter(l=>inR(day(l.line_date))).map(l=>({id:l.id, date:day(l.line_date), trip_id:l.trip_id, customer:trips.get(Number(l.trip_id))?.name||'', type:l.kind, product:l.product, mode:l.mode, description:l.description,
    supplier:sup.get(Number(l.supplier_id))||'', amount:m2(l.amount), list_price:m2(l.list_amount), expected:m2(l.expected), bill_no:l.bill_no||'', foreign:l.fc_currency?`${l.fc_currency} ${m2(l.fc_amount)} @ ${l.fx_rate}`:'', due:day(l.due_date), ref:l.ref, status:l.status, by:l.created_by}));
  if(kind==='trips'){ const S=summaries(data,settings); return data.trips.filter(t=>inR(tfDate(t))).map(t=>{ const s=S.get(Number(t.trip_id)); return {trip_id:t.trip_id, invoice:t.invoice_no, customer:t.name, phone:t.phone, package:t.package, depart:t.depart_date, return:t.return_date, status:t.status, salesperson:t.assigned_to, agent:t.agent, branch:t.branch, pax:t.pax,
    sales:s.sales, costs:s.costs, vat:s.vat, profit:s.profit, received:s.received, balance:s.balance, closed:t.closed_at?'yes':''}; }); }
  if(kind==='suppliers') return data.suppliers.map(s=>{ const L=tfSupplierLedger(s,data); return {id:s.id, name:s.name, type:s.type, currency:s.currency||'', phone:s.phone, billed:L.billed, paid:L.paid, exchange_diff:L.fx_diff, balance:L.balance}; });
  if(kind==='expenses') return tfExpenseReport(data,p).rows.map(x=>({no:x.no, date:x.date, branch:x.branch, category:x.category_name, amount:m2(x.amount), method:x.method, payee:x.payee, note:x.note, status:x.status, by:x.created_by}));
  return null;
}

/* ── the owner's daily WhatsApp summary ── */
export function tfOwnerSummary(data,settings,{currency='QAR',agency='',today=todayIso()}={}){
  const y=addDays(today,-1), money=n=>`${currency} ${Number(n||0).toLocaleString('en-US',{maximumFractionDigits:0})}`;
  const posted=data.money.filter(m=>m.status==='posted'&&m.date===y&&m.method!==TF_CREDIT);
  const got=sumBy(posted.filter(m=>m.kind==='receipt'),m=>m.amount), ref=sumBy(posted.filter(m=>m.kind==='refund'),m=>m.amount), paid=sumBy(posted.filter(m=>m.kind==='supplier_payment'),m=>m.amount)-sumBy(posted.filter(m=>m.kind==='supplier_refund'),m=>m.amount);
  const exp=sumBy((data.expenses||[]).filter(x=>x.status==='posted'&&x.date===y),x=>x.amount);
  const S=summaries(data,settings), m=today.slice(0,7);
  const month=data.trips.filter(t=>(tfDate(t)||'').slice(0,7)===m&&tfDate(t)<=today).reduce((a,t)=>{ const s=S.get(Number(t.trip_id)); return s.recorded||s.cancelled?a+s.profit:a; },0);
  const due=data.trips.reduce((a,t)=>{ const s=S.get(Number(t.trip_id)); return !s.cancelled&&s.recorded?a+s.balance:a; },0);
  let supDue=0; for(const s of data.suppliers) for(const b of tfSupplierLedger(s,data).open) if(!b.due||b.due<=addDays(today,7)) supDue+=b.open;
  const ex=tfExceptions(data,settings,S,today), high=ex.filter(e=>e.level==='high');
  const soon=data.trips.filter(t=>{ const D=tfDate(t), s=S.get(Number(t.trip_id)); return D&&D>=today&&D<=addDays(today,7)&&!s.cancelled&&s.balance>0.004; }).length;
  return [`📊 ${agency||'Trip accounts'} — ${y}`,
    `Received: ${money(got)}${ref?` · Refunds: ${money(ref)}`:''}`,
    `Paid suppliers: ${money(paid)}${exp?` · Expenses: ${money(exp)}`:''}`,
    `Profit this month (travelled): ${money(month)}`,
    `Customers owe: ${money(due)}${soon?` (${soon} travelling this week with a balance)`:''}`,
    `Suppliers due this week: ${money(supDue)}`,
    high.length?`⚠️ ${high.length} need a look: `+high.slice(0,3).map(e=>`${e.name?e.name+': ':''}${e.text}`).join('; '):'✅ Nothing urgent']
    .join('\n');
}

/* ── report dispatcher for the new kinds ── */
export const TF_PRO_REPORTS=['quote_vs_actual','commission','ageing','departure_pl','yoy','customers','branch_net','expenses','blocks','agents','year_end'];
export function tfProReport(kind,data,settings,p={},today=todayIso()){
  if(kind==='quote_vs_actual') return tfQuoteVsActual(data,settings,p);
  if(kind==='commission') return tfCommission(data,settings,p.month,today);
  if(kind==='ageing') return tfAgeing(data,settings,today);
  if(kind==='departure_pl') return tfDeparturePL(data,settings,p);
  if(kind==='yoy') return tfYoY(data,settings,p,today);
  if(kind==='customers') return tfCustomers(data,settings,today);
  if(kind==='branch_net') return tfBranchNet(data,settings,p);
  if(kind==='expenses') return tfExpenseReport(data,p);
  if(kind==='blocks') return {rows:tfBlocksSummary(data,today)};
  if(kind==='agents') return {rows:tfAgentsSummary(data,settings)};
  if(kind==='year_end') return tfYearEnd(data,settings,p,today);
  return null;
}
