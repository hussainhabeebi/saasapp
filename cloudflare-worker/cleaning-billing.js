// 🧹 Cleaning — the billing rules. Pure functions: no database, no AI, no clock. The same visits always
// give the same bill; AI elsewhere may point at a mistake but never decides an amount.
//
// How a contract is charged (contract.billing_mode), one rate per service line:
//   monthly    the line's rate for the month, by days when it starts or ends inside the month.
//              A visit missed by the company: 'credit' takes off (fee of that month ÷ visits planned that
//              month); 'repeat' must be done again (nothing taken off); 'none' changes nothing.
//   per_visit  rate × approved visits.
//   per_hour   rate × staff hours: every cleaner's time on site added up, rounded per visit.
// Rates carry a start date ({from, rate}), so a new rate never changes a month already worked.
// Only approved visits are billed; one with an open customer problem waits. Extra work is billed only
// when the customer approved it and it is done. A repeat of a visit that was done (a complaint) is free.
// Anything approved late is picked up by the next invoice: visits and extras carry the invoice they went on.

export const r2=n=>Math.round((Number(n)||0)*100+((Number(n)||0)>=0?1e-7:-1e-7))/100;
const n0=v=>{ const n=Number(v); return Number.isFinite(n)?n:0; };
export const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&&!isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
export const isMonth=v=>/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v||''));
export const addDays=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
export const daysBetween=(a,b)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/864e5);
export const weekday=d=>new Date(d+'T00:00:00Z').getUTCDay();
export const monthStart=m=>m+'-01';
export const nextMonth=m=>{ const [y,x]=m.split('-').map(Number); return x===12?`${y+1}-01`:`${y}-${String(x+1).padStart(2,'0')}`; };
export const prevMonth=m=>{ const [y,x]=m.split('-').map(Number); return x===1?`${y-1}-12`:`${y}-${String(x-1).padStart(2,'0')}`; };
export const monthEnd=m=>addDays(monthStart(nextMonth(m)),-1);
const max=(a,b)=>!a?b:!b?a:a>b?a:b, min=(a,b)=>!a?b:!b?a:a<b?a:b;

export function rateAt(line, day){
  const l=[...(line?.rates||[])].sort((a,b)=>a.from<b.from?-1:1);
  let r=l[0]; for(const x of l) if(x.from<=day) r=x;
  return r2(r?.rate);
}
// The part of a month a line is running: [first, last] or null.
export function activeIn(contract, line, month){
  const a=max(max(monthStart(month),contract.start_date),line.from), b=min(min(monthEnd(month),contract.end_date),line.to);
  return a<=b?[a,b]:null;
}
export function plannedDates(contract, line, from, to){
  const a=max(max(from,contract.start_date),line.from), b=min(min(to,contract.end_date),line.to), out=[];
  for(let d=a; d<=b; d=addDays(d,1)) if((line.weekdays||[]).includes(weekday(d))) out.push(d);
  return out;
}
export function monthlyFee(contract, line, month){
  const a=activeIn(contract,line,month); if(!a) return {fee:0, days:0, of:0};
  const days=daysBetween(a[0],a[1])+1, of=daysBetween(monthStart(month),monthEnd(month))+1;
  return {fee:r2(rateAt(line,a[0])*days/of), days, of};
}
// Minutes to bill for a visit: what the supervisor approved, else each cleaner's time on site, added up.
export function workedMinutes(visit){
  return (visit.staff||[]).reduce((t,s)=>t+(s.in_at&&s.out_at?Math.max(0,Math.round((Date.parse(s.out_at)-Date.parse(s.in_at))/60000)):0),0);
}
export function billMinutes(visit, step=15){
  if(visit.billed_minutes!=null) return n0(visit.billed_minutes);
  const m=workedMinutes(visit), s=Math.max(1,n0(step)||1); return Math.round(m/s)*s;
}
const openProblem=v=>v.confirm_state==='problem'&&!v.problem_fixed_at;
// Is an approved visit charged at all? A repeat of work that was done is putting it right: free.
const freeRepeat=(v,byId)=>v.kind==='repeat'&&!!v.repeat_of&&byId.get(v.repeat_of)?.status!=='missed';

export function visitAmount(contract, visit, cfg={}, byId=new Map()){
  if(contract.billing_mode==='monthly'||freeRepeat(visit,byId)) return 0;
  const line=(contract.lines||[]).find(l=>l.id===visit.line_id); if(!line) return 0;
  const rate=rateAt(line,visit.date);
  return contract.billing_mode==='per_hour'?r2(rate*billMinutes(visit,cfg.round_minutes)/60):rate;
}

/* The invoice for one contract and one month.
   visits: every visit of the contract; extras: every extra of the contract. Rows already on another
   invoice are ignored. Returns {lines, visit_ids, extra_ids, warnings}. */
export function buildDraft({contract, period, visits=[], extras=[], cfg={}, siteName=()=>''}){
  const end=monthEnd(period), lines=[], warnings=[], visitIds=[], extraIds=[], byId=new Map(visits.map(v=>[v.id,v]));
  const mode=contract.billing_mode, name=l=>[l.service||'Cleaning',siteName(l.site_id)].filter(Boolean).join(' — ');
  const open=visits.filter(v=>!v.invoice_id&&v.date<=end), all=new Map((contract.lines||[]).map(l=>[l.id,l]));
  const warn=(kind,list,text)=>{ if(list.length) warnings.push({kind, count:list.length, text, ids:list.map(v=>v.id)}); };
  if(mode==='monthly') for(const l of contract.lines||[]){
    const f=monthlyFee(contract,l,period);
    if(f.fee) lines.push({kind:'fee', label:`${name(l)}, ${period}${f.days<f.of?` (${f.days} of ${f.of} days)`:''}`, qty:1, unit:'month', price:f.fee, amount:f.fee});
  }
  const ok=open.filter(v=>v.status==='approved'&&!openProblem(v)), groups=new Map();
  for(const v of ok){
    visitIds.push(v.id);
    if(mode==='monthly') continue;
    const l=all.get(v.line_id); if(!l||freeRepeat(v,byId)) continue;
    const rate=rateAt(l,v.date), key=l.id+'|'+rate, g=groups.get(key)||{l,rate,visits:0,minutes:0,ids:[]};
    g.visits++; g.minutes+=billMinutes(v,cfg.round_minutes); g.ids.push(v.id); groups.set(key,g);
  }
  for(const g of groups.values()){
    if(mode==='per_visit') lines.push({kind:'visits', label:`${name(g.l)}, visits`, qty:g.visits, unit:'visit', price:g.rate, amount:r2(g.visits*g.rate), visit_ids:g.ids});
    else lines.push({kind:'hours', label:`${name(g.l)}, staff hours (${g.visits} visit${g.visits===1?'':'s'})`, qty:r2(g.minutes/60), unit:'hour', price:g.rate, amount:r2(g.minutes*g.rate/60), visit_ids:g.ids});
  }
  // Missed visits
  const missed=open.filter(v=>v.status==='missed'&&v.missed_by!=='customer'), credit=new Map(), owed=[];
  for(const v of open.filter(v=>v.status==='missed'&&v.missed_by==='customer')) visitIds.push(v.id);
  for(const v of missed){
    if(mode!=='monthly'){ visitIds.push(v.id); continue; }        // never charged, nothing to give back
    if(contract.missed_policy==='repeat'){
      if(visits.some(x=>x.repeat_of===v.id&&x.status==='approved')) visitIds.push(v.id); else owed.push(v);
      continue;
    }
    visitIds.push(v.id);
    if(contract.missed_policy!=='credit'||v.kind==='repeat') continue;
    const l=all.get(v.line_id), m=(v.plan_date||v.date).slice(0,7); if(!l) continue;
    const planned=Math.max(1, plannedDates(contract,l,monthStart(m),monthEnd(m)).length, visits.filter(x=>x.line_id===l.id&&x.kind==='regular'&&(x.plan_date||x.date).startsWith(m)).length);
    const each=r2(monthlyFee(contract,l,m).fee/planned), key=l.id+'|'+m, g=credit.get(key)||{l,m,each,n:0,ids:[]};
    g.n++; g.ids.push(v.id); credit.set(key,g);
  }
  for(const g of credit.values()) if(g.each) lines.push({kind:'credit', label:`Credit: ${g.n} missed visit${g.n===1?'':'s'}, ${name(g.l)}, ${g.m}`, qty:g.n, unit:'visit', price:-g.each, amount:-r2(g.n*g.each), visit_ids:g.ids});
  // Extra work
  for(const x of extras) if(!x.invoice_id&&x.status==='approved'&&x.done_on&&x.done_on<=end){
    extraIds.push(x.id); lines.push({kind:'extra', label:`Extra work: ${x.description} (${x.done_on})`, qty:n0(x.qty)||1, unit:'', price:r2(x.unit_price), amount:r2((n0(x.qty)||1)*n0(x.unit_price)), extra_id:x.id});
  }
  warn('unapproved', open.filter(v=>v.status==='done'), 'done but not approved: not on this bill');
  warn('unfinished', open.filter(v=>v.status==='in_progress'), 'started but never checked out: not on this bill');
  warn('problem', open.filter(v=>openProblem(v)&&['done','approved'].includes(v.status)), 'with a customer problem still open: not on this bill');
  warn('repeat', owed, 'missed and still to be repeated');
  warn('extra', extras.filter(x=>!x.invoice_id&&['reported','sent'].includes(x.status)), 'extra work without the customer’s approval: not on this bill');
  warn('extra_open', extras.filter(x=>!x.invoice_id&&x.status==='approved'&&!x.done_on), 'extra work approved but not marked done: not on this bill');
  if(mode==='monthly') warn('addon', ok.filter(v=>v.kind==='addon'&&!extras.some(x=>x.visit_id===v.id&&x.status==='approved')), 'additional visit with no approved price: the monthly fee does not cover it');
  if(mode!=='monthly') warn('zero', ok.filter(v=>!freeRepeat(v,byId)&&!visitAmount(contract,v,cfg,byId)), mode==='per_hour'?'approved with no hours recorded':'approved with no rate');
  return {lines, visit_ids:visitIds, extra_ids:extraIds, warnings};
}
export function totals(lines, adjustments, taxPct){
  const subtotal=r2([...lines,...(adjustments||[])].reduce((t,l)=>t+n0(l.amount),0)), tax=r2(subtotal*n0(taxPct)/100);
  return {subtotal, tax, total:r2(subtotal+tax)};
}

/* What was paid on each issued invoice. Money given for an invoice goes there first; anything over, and
   money given without naming one, pays the customer's oldest open invoice. Reversed payments don't count. */
export function allocate(invoices, payments){
  const inv=invoices.filter(i=>i.status==='issued').sort((a,b)=>a.issue_date<b.issue_date?-1:a.issue_date>b.issue_date?1:a.id-b.id);
  const paid=new Map(inv.map(i=>[i.id,0])), pool=new Map(), by=new Map(inv.map(i=>[i.id,i]));
  const give=(i,amt)=>{ const take=Math.min(amt,r2(i.total-paid.get(i.id))); if(take>0) paid.set(i.id,r2(paid.get(i.id)+take)); return r2(amt-Math.max(0,take)); };
  for(const p of payments){ if(p.reversed_at) continue; let left=r2(p.amount); const i=by.get(p.invoice_id); if(i) left=give(i,left); if(left>0) pool.set(p.customer_id,r2((pool.get(p.customer_id)||0)+left)); }
  for(const i of inv){ const left=pool.get(i.customer_id)||0; if(left>0) pool.set(i.customer_id,give(i,left)); }
  return {paid, credit:pool};
}
export const payState=(i,paid,today)=>i.status!=='issued'?i.status:r2(i.total-paid)<=0?'paid':i.due_date&&i.due_date<today?'overdue':paid>0?'part':'unpaid';

/* Work done and not on an invoice, up to a day. Monthly contracts: the month's fee, when that month is
   over and has no invoice. */
export function unbilled({contracts, visits, extras, invoices, cfg={}, today}){
  const out=[], byId=new Map(visits.map(v=>[v.id,v])), per=new Map(contracts.map(c=>[c.id,c]));
  for(const v of visits) if(!v.invoice_id&&['done','approved'].includes(v.status)&&v.date<=today){
    const c=per.get(v.contract_id); if(!c||c.billing_mode==='monthly'||freeRepeat(v,byId)) continue;
    out.push({type:'visit', id:v.id, contract_id:c.id, customer_id:v.customer_id, date:v.date, approved:v.status==='approved', problem:openProblem(v), amount:visitAmount(c,v,cfg,byId)});
  }
  for(const x of extras) if(!x.invoice_id&&x.status==='approved') out.push({type:'extra', id:x.id, contract_id:x.contract_id, customer_id:x.customer_id, date:x.done_on||'', approved:!!x.done_on, problem:false, amount:r2((n0(x.qty)||1)*n0(x.unit_price)), text:x.description});
  const cur=today.slice(0,7);
  for(const c of contracts) if(c.billing_mode==='monthly'){
    for(let m=max(c.start_date.slice(0,7),addDays(today,-365).slice(0,7)); m<cur; m=nextMonth(m)){
      if(invoices.some(i=>i.contract_id===c.id&&i.period===m&&i.status==='issued')) continue;
      const fee=r2((c.lines||[]).reduce((t,l)=>t+monthlyFee(c,l,m).fee,0));
      if(fee&&!(c.bill_from&&m<c.bill_from)) out.push({type:'month', id:c.id+':'+m, contract_id:c.id, customer_id:c.customer_id, date:monthEnd(m), approved:true, problem:false, amount:fee, text:m});
    }
  }
  return out.sort((a,b)=>a.date<b.date?-1:1);
}
// Planned / done / billed, one contract and month: "12 visits done but 10 billed".
export function reconcile(contract, visits, month, invoices=[]){
  const v=visits.filter(x=>x.contract_id===contract.id&&x.date.startsWith(month)), done=v.filter(x=>['done','approved'].includes(x.status));
  const live=new Set(invoices.filter(i=>i.status==='issued').map(i=>i.id));
  return {planned:v.filter(x=>x.kind==='regular'&&x.status!=='cancelled').length, done:done.length, approved:done.filter(x=>x.status==='approved').length,
    billed:done.filter(x=>live.has(x.invoice_id)).length, missed:v.filter(x=>x.status==='missed').length};
}

/* ── People ── */
export function distance(aLat,aLng,bLat,bLng){
  if([aLat,aLng,bLat,bLng].some(x=>x==null||x===''||!Number.isFinite(Number(x)))) return null;
  const R=6371000, k=Math.PI/180, dLa=(bLat-aLat)*k, dLo=(bLng-aLng)*k, h=Math.sin(dLa/2)**2+Math.cos(aLat*k)*Math.cos(bLat*k)*Math.sin(dLo/2)**2;
  return Math.round(2*R*Math.asin(Math.min(1,Math.sqrt(h))));
}
const mins=t=>{ const [h,m]=String(t||'0:0').split(':').map(Number); return (h||0)*60+(m||0); };
const clash=(a,b)=>mins(a.start_time)<mins(b.start_time)+n0(b.minutes)&&mins(b.start_time)<mins(a.start_time)+n0(a.minutes);
export const onLeave=(leave,staffId,day)=>leave.some(l=>l.staff_id===staffId&&l.status==='approved'&&l.from_date<=day&&l.to_date>=day);
// Who can take a visit, best first: free at that time, not on leave, nearest (from where they work that
// day, else their home area), then the least work that day.
export function suggest(visit, {staff, visits, leave=[], sites=new Map(), exclude=[]}){
  const site=sites.get(visit.site_id)||{}, day=visits.filter(v=>v.date===visit.date&&v.id!==visit.id&&!['missed','cancelled'].includes(v.status));
  return staff.filter(s=>s.active&&!exclude.includes(s.id)&&!(visit.staff||[]).some(x=>x.staff_id===s.id)&&!onLeave(leave,s.id,visit.date)).map(s=>{
    const mine=day.filter(v=>(v.staff||[]).some(x=>x.staff_id===s.id));
    if(mine.some(v=>clash(v,visit))) return null;
    const ds=[...mine.map(v=>sites.get(v.site_id)),s].map(p=>p?distance(p.lat,p.lng,site.lat,site.lng):null).filter(d=>d!=null);
    return {staff_id:s.id, name:s.name, distance:ds.length?Math.min(...ds):null, load:mine.reduce((t,v)=>t+n0(v.minutes),0), knows:visits.some(v=>v.site_id===visit.site_id&&v.date<visit.date&&(v.staff||[]).some(x=>x.staff_id===s.id&&x.in_at))};
  }).filter(Boolean).sort((a,b)=>(a.distance??1e9)-(b.distance??1e9)||Number(b.knows)-Number(a.knows)||a.load-b.load||a.staff_id-b.staff_id);
}
// Hours, overtime and leave of one person in a month, by day. `dayOf` gives the account's local day.
export function timesheet(staffId, month, {visits, leave=[], dayHours=8, dayOf=t=>String(t).slice(0,10)}){
  const days={}; let late=0, absent=0, jobs=0, problems=0;
  for(const v of visits) for(const s of v.staff||[]) if(s.staff_id===staffId){
    if(s.in_at&&s.out_at){ const d=dayOf(s.in_at); if(d.startsWith(month)){ days[d]=(days[d]||0)+Math.max(0,Math.round((Date.parse(s.out_at)-Date.parse(s.in_at))/60000)); } }
    if(!v.date.startsWith(month)) continue;
    if(s.in_at) jobs++; else if(['done','approved','missed'].includes(v.status)&&v.missed_by!=='customer') absent++;
    if(s.late) late++; if(s.in_at&&v.confirm_state==='problem') problems++;
  }
  const lim=n0(dayHours)*60, all=Object.values(days), minutes=all.reduce((a,b)=>a+b,0), overtime=lim?all.reduce((t,m)=>t+Math.max(0,m-lim),0):0;
  let leaveDays=0; for(let d=monthStart(month); d<=monthEnd(month); d=addDays(d,1)) if(onLeave(leave,staffId,d)) leaveDays++;
  return {minutes, overtime, days:all.length, jobs, late, absent, problems, leave:leaveDays};
}
