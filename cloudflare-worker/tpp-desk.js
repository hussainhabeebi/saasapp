/* ═══════════════════════════════════════════════════════════════════════════
   🧭 DEPARTURE DESK — pure rules for Travel Packages Pro's departures (storage and routes in
   packages-pro-routes.js). Everything is per departure (a tpp_allotments row):
     • a Trip ID (TRIP-0001…) given automatically to every departure date of a package;
     • its own price (adult / child / infant) and seats; bookings take seats from it;
     • every customer booked on it (Booking ID PK-00001…) with their passengers
       (name, mobile, age, gender, travel dates, boarding point, room sharing);
     • a payment ledger per booking (receipt RC-00001…: date, amount, method; advance →
       instalments → final), total paid and balance worked out from it;
     • an invoice per booking and a receipt per payment as private share links, the receipt
       showing the refund policy and the next instalment;
     • Excel sheets: passenger manifest and passenger-wise payment report.
   No I/O here, so all of it is unit-tested (tpp-desk.test.js).
   ═══════════════════════════════════════════════════════════════════════════ */

const clip=(v,n=200)=>String(v??'').trim().slice(0,n);
const money=v=>{ const n=Number(v); return Number.isFinite(n)?Math.round(n*100)/100:0; };
const pos=v=>Math.max(0,money(v));
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const day=v=>{ const s=String(v||'').trim().slice(0,10); return DAY.test(s)&&!Number.isNaN(Date.parse(s+'T00:00:00Z'))?s:''; };
const daysBetween=(a,b)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);
const addDays=(iso,n)=>{ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };

/* ── IDs ── */
export const tdTripCode=n=>`TRIP-${String(Math.max(1,Math.floor(Number(n)||1))).padStart(4,'0')}`;
export const tdReceiptNo=n=>`RC-${String(Math.max(1,Math.floor(Number(n)||1))).padStart(5,'0')}`;
export const tdInvoiceNo=n=>`INV-${String(Math.max(1,Math.floor(Number(n)||1))).padStart(5,'0')}`;

/* ── departure price ── */
// A departure can carry its own price per head; when it has one, a booking on it is priced from it
// (so each date of a package can sell at its own price). Returns null when the departure has none.
export function tdDeparturePrice(a,pax){
  const ad=pos(a?.price_adult); if(!(ad>0)) return null;
  const ch=a?.price_child!==undefined&&a?.price_child!==''&&a?.price_child!==null?pos(a.price_child):ad;
  const inf=pos(a?.price_infant);
  const n={adults:Math.max(0,Math.floor(Number(pax?.adults)||0)), children:Math.max(0,Math.floor(Number(pax?.children)||0)), infants:Math.max(0,Math.floor(Number(pax?.infants)||0))};
  const lines=[];
  if(n.adults) lines.push({label:`Adult × ${n.adults}`, amount:money(ad*n.adults)});
  if(n.children) lines.push({label:`Child × ${n.children}`, amount:money(ch*n.children)});
  if(n.infants&&inf) lines.push({label:`Infant × ${n.infants}`, amount:money(inf*n.infants)});
  return {total:money(lines.reduce((s,l)=>s+l.amount,0)), lines, source:'departure'};
}

/* ── passengers ── */
export const TD_GENDERS=['male','female','other'];
export const TD_ROOMS=['single','twin','double','triple','quad','family','sharing'];
export function tdCleanPassenger(b,prev={}){
  const o={...prev};
  if('name' in b) o.name=clip(b.name,120);
  if('phone' in b) o.phone=String(b.phone||'').replace(/[^\d+]/g,'').slice(0,20);
  if('age' in b){
    const s=String(b.age??'').trim();
    if(s===''){ o.age=null; }
    else{ const n=Math.floor(Number(s)); if(!Number.isFinite(n)||n<0||n>120) return {error:'Age must be a number from 0 to 120.'}; o.age=n; }
  }
  if('gender' in b){ const g=String(b.gender||'').trim().toLowerCase(); o.gender=TD_GENDERS.includes(g)?g:(g==='m'?'male':g==='f'?'female':''); }
  if('boarding_point' in b) o.boarding_point=clip(b.boarding_point,120);
  if('room_sharing' in b) o.room_sharing=clip(b.room_sharing,60);
  for(const k of ['travel_from','travel_to']) if(k in b){ const s=String(b[k]||'').trim(); if(s&&!day(s)) return {error:'Travel dates must be YYYY-MM-DD.'}; o[k]=day(s); }
  if('notes' in b) o.notes=clip(b.notes,300);
  if(!o.name) return {error:'Passenger name is required.'};
  if(o.travel_from&&o.travel_to&&o.travel_to<o.travel_from) return {error:'Travel end date is before the start date.'};
  return {passenger:{name:o.name, phone:o.phone||'', age:o.age??null, gender:o.gender||'', boarding_point:o.boarding_point||'', room_sharing:o.room_sharing||'', travel_from:o.travel_from||'', travel_to:o.travel_to||'', notes:o.notes||''}};
}
// A booking's passenger list in, or nothing: a bad row stops the whole list (with its number).
export function tdCleanPassengers(list){
  if(!Array.isArray(list)) return {passengers:[]};
  const out=[];
  for(let i=0;i<list.length&&i<200;i++){
    const r=list[i]||{};
    if(!Object.values(r).some(v=>String(v??'').trim())) continue; // a blank row in the form
    const p=tdCleanPassenger(r);
    if(p.error) return {error:`Passenger ${i+1}: ${p.error}`};
    out.push(p.passenger);
  }
  return {passengers:out};
}

/* ── payments ── */
export const TD_METHODS=['Cash','Bank transfer','UPI','Card','Cheque','Online link','Other'];
export const TD_KINDS={advance:'Advance', instalment:'Instalment', final:'Final payment', full:'Full payment'};
export function tdCleanMethod(m){ const s=clip(m,40); const hit=TD_METHODS.find(x=>x.toLowerCase()===s.toLowerCase()); return hit||s||'Cash'; }
// What a payment is, from what had been paid before it: the first one is the advance (or the full
// payment when it clears the total), the one that clears the balance is the final payment, and
// anything between is an instalment.
export function tdPaymentKind(paidBefore,amount,total){
  const before=pos(paidBefore), after=money(before+pos(amount)), T=pos(total);
  const clears=T>0&&after>=T-0.005;
  if(before<=0.005) return clears?'full':'advance';
  return clears?'final':'instalment';
}
// Money on one booking from its ledger (void payments do not count) and its instalment plan.
export function tdBookingMoney(b,payments=[],instalments=[],today=new Date().toISOString().slice(0,10)){
  const live=(payments||[]).filter(p=>p.status!=='void');
  const total=pos(b?.total);
  const ledger=money(live.reduce((s,p)=>s+pos(p.amount),0));
  // Older bookings were paid through the "collected" counter alone (no ledger rows yet).
  const paid=Math.max(ledger,pos(b?.collected));
  const advance=money(live.filter(p=>p.kind==='advance'||p.kind==='full').reduce((s,p)=>s+pos(p.amount),0));
  const balance=Math.max(0,money(total-paid));
  const open=(instalments||[]).map(r=>({...r, outstanding:money(pos(r.amount)-pos(r.paid_amount))})).filter(r=>r.outstanding>0.005).sort((a,b)=>String(a.due_on).localeCompare(String(b.due_on))||a.seq-b.seq);
  let next=null;
  if(balance>0.005){
    if(open.length) next={label:open[0].label||'Next instalment', amount:Math.min(open[0].outstanding,balance), due_on:open[0].due_on, overdue:!!(open[0].due_on&&open[0].due_on<today)};
    else next={label:'Balance', amount:balance, due_on:b?.balance_due||'', overdue:!!(b?.balance_due&&b.balance_due<today)};
  }
  const last=live.map(p=>p.paid_on).filter(Boolean).sort().pop()||'';
  return {total, paid, advance, balance, next, last_paid_on:last, payments:live.length,
    state:paid<=0.005?'unpaid':balance<=0.005?'paid':'partial'};
}
// A departure's money: package value (all live bookings), advance collected, total paid, pending.
export function tdDepartureTotals(bookings,ledger=new Map()){
  const live=(bookings||[]).filter(b=>b.status!=='cancelled');
  const t={bookings:live.length, pax:0, package_value:0, advance_collected:0, total_paid:0, pending:0, fully_paid:0};
  for(const b of live){
    const m=b.money||tdBookingMoney(b,ledger.get(Number(b.id))||[]);
    t.pax+=Number(b.pax)||0; t.package_value+=m.total; t.advance_collected+=m.advance; t.total_paid+=m.paid; t.pending+=m.balance;
    if(m.state==='paid') t.fully_paid++;
  }
  for(const k of ['package_value','advance_collected','total_paid','pending']) t[k]=money(t[k]);
  return t;
}
// The balance reminder after the advance: every `everyDays` days since the last payment while a
// balance is left and nothing is planned (bookings with an instalment plan get the instalment
// reminders instead). Returns the reminder's number (1, 2, …) when one is due today, else 0.
export function tdBalanceReminderDue(m,{today,everyDays=7,hasPlan=false,departDate=''}={}){
  if(hasPlan||!m||m.balance<=0.005||m.paid<=0.005||!m.last_paid_on||!(everyDays>0)) return 0;
  if(departDate&&departDate<today) return 0;
  const since=daysBetween(m.last_paid_on,today);
  if(since<everyDays) return 0;
  return Math.floor(since/everyDays);
}

/* ── refund policy ── */
export const TD_DEFAULT_REFUND_POLICY='Cancellation 30+ days before departure: full refund less a 10% service fee. 15–29 days: 50% refund. Under 15 days or no-show: no refund. Air tickets and visas are refunded as per the airline / embassy rules.';

/* ── documents (invoice per booking, receipt per payment) ── */
const esc=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const mt=(v,cur)=>`${cur?esc(cur)+' ':''}${Number(v||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
function page(title,body){
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#F1F5F9;margin:0;padding:24px;color:#0F172A}
.doc{max-width:720px;margin:0 auto;background:#fff;border-radius:14px;padding:28px 30px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0}.muted{color:#64748B;font-size:13px}.row{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
table{width:100%;border-collapse:collapse;margin-top:16px;font-size:14px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #E2E8F0}th{font-size:12px;color:#64748B;text-transform:uppercase;letter-spacing:.04em}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}.tot td{font-weight:700;border-bottom:none}
.box{background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;padding:12px 14px;margin-top:16px;font-size:13.5px;line-height:1.5}
.due{background:#FFFBEB;border-color:#FDE68A}.paid{color:#047857;font-weight:700}
.bar{margin-top:20px;text-align:center}.bar button{background:#0F766E;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:14px;cursor:pointer}
@media print{body{background:#fff;padding:0}.doc{box-shadow:none}.bar{display:none}}</style></head>
<body><div class="doc">${body}</div><div class="bar"><button onclick="print()">Print / Save as PDF</button></div></body></html>`;
}
function head(kind,no,date,ctx){
  return `<div class="row"><div><h1>${esc(ctx.agency||'Travel agency')}</h1>${ctx.agency_contact?`<div class="muted">${esc(ctx.agency_contact)}</div>`:''}</div>
  <div style="text-align:right"><div style="font-size:18px;font-weight:700">${esc(kind)}</div><div class="muted">${esc(no)}</div><div class="muted">${esc(date)}</div></div></div>
  <div class="row" style="margin-top:18px"><div><div class="muted">Billed to</div><b>${esc(ctx.booking.name||'')}</b>${ctx.booking.phone?`<div class="muted">${esc(ctx.booking.phone)}</div>`:''}</div>
  <div style="text-align:right"><div class="muted">Booking ID</div><b>${esc(ctx.booking.ref)}</b><div class="muted">Trip ID ${esc(ctx.trip_code||'—')}</div></div></div>
  <div class="box"><b>${esc(ctx.booking.package_name||'')}</b> · ${esc(ctx.booking.depart_date||'')}${ctx.booking.return_date?` → ${esc(ctx.booking.return_date)}`:''} · ${Number(ctx.booking.pax)||0} traveller${Number(ctx.booking.pax)===1?'':'s'}${ctx.boarding?` · boarding at ${esc(ctx.boarding)}`:''}</div>`;
}
// ctx = {agency, agency_contact, currency, trip_code, booking, money (tdBookingMoney), payments,
//        passengers, invoice_no, invoice_date, refund_policy}
export function tdInvoiceHtml(ctx){
  const cur=ctx.currency||'', m=ctx.money, b=ctx.booking;
  const lines=(ctx.lines&&ctx.lines.length?ctx.lines:[{label:`${b.package_name||'Package'} (${Number(b.pax)||0} pax)`, amount:m.total}]);
  const pax=(ctx.passengers||[]).length?`<table><thead><tr><th>#</th><th>Passenger</th><th>Age</th><th>Gender</th><th>Room</th></tr></thead><tbody>${ctx.passengers.map((p,i)=>`<tr><td>${i+1}</td><td>${esc(p.name)}</td><td>${p.age??''}</td><td>${esc(p.gender||'')}</td><td>${esc(p.room_sharing||'')}</td></tr>`).join('')}</tbody></table>`:'';
  const pays=(ctx.payments||[]).filter(p=>p.status!=='void');
  return page(`Invoice ${ctx.invoice_no}`,`${head('INVOICE',ctx.invoice_no,ctx.invoice_date,ctx)}
  <table><thead><tr><th>Description</th><th class="n">Amount</th></tr></thead><tbody>
  ${lines.map(l=>`<tr><td>${esc(l.label)}</td><td class="n">${mt(l.amount,cur)}</td></tr>`).join('')}
  <tr class="tot"><td>Total package value</td><td class="n">${mt(m.total,cur)}</td></tr></tbody></table>
  ${pays.length?`<table><thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th class="n">Paid</th></tr></thead><tbody>${pays.map(p=>`<tr><td>${esc(p.receipt_no)}</td><td>${esc(p.paid_on)}</td><td>${esc(p.method)}</td><td class="n">${mt(p.amount,cur)}</td></tr>`).join('')}</tbody></table>`:''}
  <table><tbody><tr><td>Total paid</td><td class="n paid">${mt(m.paid,cur)}</td></tr><tr class="tot"><td>Balance due</td><td class="n">${mt(m.balance,cur)}</td></tr></tbody></table>
  ${m.next?`<div class="box due">Next payment: <b>${esc(m.next.label)} — ${mt(m.next.amount,cur)}</b>${m.next.due_on?` due on <b>${esc(m.next.due_on)}</b>`:''}</div>`:'<div class="box"><span class="paid">✓ Fully paid</span></div>'}
  ${pax}
  ${ctx.refund_policy?`<div class="box"><b>Cancellation &amp; refund policy</b><br>${esc(ctx.refund_policy)}</div>`:''}`);
}
// ctx as above + payment (the one this receipt is for), paid_before
export function tdReceiptHtml(ctx){
  const cur=ctx.currency||'', p=ctx.payment, m=ctx.money;
  const paidAfter=money(pos(ctx.paid_before)+pos(p.amount));
  const balanceAfter=Math.max(0,money(m.total-paidAfter));
  return page(`Receipt ${p.receipt_no}`,`${head('PAYMENT RECEIPT',p.receipt_no,p.paid_on,ctx)}
  ${p.status==='void'?'<div class="box due"><b>This receipt was cancelled.</b></div>':''}
  <table><tbody>
  <tr><td>Amount received${p.kind?` (${esc(TD_KINDS[p.kind]||p.kind)})`:''}</td><td class="n paid">${mt(p.amount,cur)}</td></tr>
  <tr><td>Payment method</td><td class="n">${esc(p.method||'')}${p.ref?` · ${esc(p.ref)}`:''}</td></tr>
  <tr><td>Total package value</td><td class="n">${mt(m.total,cur)}</td></tr>
  <tr><td>Paid to date (incl. this receipt)</td><td class="n">${mt(paidAfter,cur)}</td></tr>
  <tr class="tot"><td>Balance after this payment</td><td class="n">${mt(balanceAfter,cur)}</td></tr></tbody></table>
  ${m.next&&m.balance>0.005?`<div class="box due">Next instalment: <b>${mt(m.next.amount,cur)}</b>${m.next.due_on?` due on <b>${esc(m.next.due_on)}</b>`:''}${m.balance>m.next.amount+0.005?` · total balance ${mt(m.balance,cur)}`:''}</div>`:m.balance<=0.005?'<div class="box"><span class="paid">✓ Fully paid — thank you!</span></div>':''}
  ${p.note?`<div class="box">${esc(p.note)}</div>`:''}
  <div class="box"><b>Refund policy</b><br>${esc(ctx.refund_policy||TD_DEFAULT_REFUND_POLICY)}</div>`);
}
// The WhatsApp text that goes with a receipt link.
export function tdReceiptText(ctx,link){
  const cur=ctx.currency||'', p=ctx.payment, m=ctx.money;
  const t=v=>`${cur?cur+' ':''}${Number(v||0).toLocaleString('en-US',{maximumFractionDigits:2})}`;
  const lines=[`🧾 *Payment received — ${p.receipt_no}*`,`Thank you${ctx.booking.name?` ${ctx.booking.name}`:''}! We received ${t(p.amount)} for *${ctx.booking.package_name}* (${ctx.booking.ref}, ${ctx.booking.depart_date}).`,
    `Total ${t(m.total)} · Paid ${t(m.paid)} · *Balance ${t(m.balance)}*`];
  if(m.next&&m.balance>0.005) lines.push(`Next instalment: ${t(m.next.amount)}${m.next.due_on?` by ${m.next.due_on}`:''}.`);
  if(link) lines.push('',`Receipt: ${link}`);
  if(ctx.agency) lines.push('',`— ${ctx.agency}`);
  return lines.join('\n');
}
export function tdBalanceReminderText(b,m,cur,agency,link=''){
  const t=v=>`${cur?cur+' ':''}${Number(v||0).toLocaleString('en-US',{maximumFractionDigits:2})}`;
  return [`Hi ${b.name||''}, thank you for your advance for *${b.package_name}* (${b.ref}, departing ${b.depart_date}).`,
    `A balance of *${t(m.balance)}* is pending${m.next?.due_on?` — please pay by ${m.next.due_on}`:''}. Paid so far: ${t(m.paid)} of ${t(m.total)}.`,
    ...(link?['',`Invoice: ${link}`]:[]), ...(agency?['',`— ${agency}`]:[])].join('\n');
}

/* ── Excel sheets ── */
export const TD_EXPORT_KINDS=['passengers','payments'];
// {title, columns:[{key,label,num?}], rows:[{}]} — what the browser's xlsx writer takes.
export function tdExportSheet(kind,{departure,bookings,passengers,payments}){
  const a=departure||{}, title=`${a.trip_code||''} ${a.package_name||''} — ${a.depart_date||''}`.trim();
  const live=(bookings||[]).filter(b=>b.status!=='cancelled');
  const byBk=new Map(live.map(b=>[Number(b.id),b]));
  const pax=(passengers||[]).filter(p=>p.status!=='removed'&&byBk.has(Number(p.booking_id)));
  const byBkPax=new Map();
  for(const p of pax){ const k=Number(p.booking_id); if(!byBkPax.has(k)) byBkPax.set(k,[]); byBkPax.get(k).push(p); }
  // A booking with fewer named passengers than seats still shows up (as its lead name).
  const rowsFor=b=>{ const list=byBkPax.get(Number(b.id))||[]; return list.length?list:[{name:b.name, phone:b.phone, _lead:true}]; };
  if(kind==='passengers'){
    const columns=[{key:'n',label:'#',num:true},{key:'trip',label:'Trip ID'},{key:'ref',label:'Booking ID'},{key:'name',label:'Passenger name'},{key:'phone',label:'Mobile'},
      {key:'age',label:'Age',num:true},{key:'gender',label:'Gender'},{key:'from',label:'Travel from'},{key:'to',label:'Travel to'},{key:'boarding',label:'Boarding point'},
      {key:'room',label:'Room sharing'},{key:'lead',label:'Booked by'},{key:'notes',label:'Notes'}];
    const rows=[]; let n=0;
    for(const b of live) for(const p of rowsFor(b)) rows.push({n:++n, trip:a.trip_code||'', ref:b.ref, name:p.name||'', phone:p.phone||'', age:p.age??'', gender:p.gender||'',
      from:p.travel_from||a.depart_date||'', to:p.travel_to||a.return_date||'', boarding:p.boarding_point||a.boarding_point||'', room:p.room_sharing||'', lead:b.name||'', notes:p.notes||''});
    return {title:`Passenger list — ${title}`, sheet:'Passengers', columns, rows};
  }
  if(kind==='payments'){
    const ledger=new Map();
    for(const p of payments||[]){ const k=Number(p.booking_id); if(!ledger.has(k)) ledger.set(k,[]); ledger.get(k).push(p); }
    const columns=[{key:'n',label:'#',num:true},{key:'trip',label:'Trip ID'},{key:'ref',label:'Booking ID'},{key:'name',label:'Passenger name'},{key:'phone',label:'Mobile'},
      {key:'share',label:'Package value (per passenger)',num:true},{key:'paid_share',label:'Paid (per passenger)',num:true},{key:'bal_share',label:'Balance (per passenger)',num:true},
      {key:'total',label:'Booking total',num:true},{key:'advance',label:'Advance',num:true},{key:'paid',label:'Booking paid',num:true},{key:'balance',label:'Booking balance',num:true},
      {key:'next',label:'Next due'},{key:'history',label:'Payment history (date · amount · method)'}];
    const rows=[]; let n=0;
    for(const b of live){
      const m=b.money||tdBookingMoney(b,ledger.get(Number(b.id))||[]);
      const list=rowsFor(b), k=list.length||1;
      const hist=(ledger.get(Number(b.id))||[]).filter(p=>p.status!=='void').sort((x,y)=>String(x.paid_on).localeCompare(String(y.paid_on))).map(p=>`${p.paid_on} · ${p.amount} · ${p.method}`).join(' | ');
      for(const p of list) rows.push({n:++n, trip:a.trip_code||'', ref:b.ref, name:p.name||'', phone:p.phone||'',
        share:money(m.total/k), paid_share:money(m.paid/k), bal_share:money(m.balance/k), total:m.total, advance:m.advance, paid:m.paid, balance:m.balance,
        next:m.next?`${m.next.label} ${m.next.amount}${m.next.due_on?' by '+m.next.due_on:''}`:'', history:hist});
    }
    return {title:`Payment report — ${title}`, sheet:'Payments', columns, rows};
  }
  return null;
}

export const tdDay=day, tdAddDays=addDays, tdDaysBetween=daysBetween;
