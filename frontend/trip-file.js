/* ── 🧳 TRIP FILE (Travel Agency → Trips → a trip → 🧳 Trip file). Server: cloudflare-worker/trip-file.js ──
   One window per trip, three parts:
     • Services — flight, hotel, houseboat, transfer, excursion, package, visa… on one timeline with supplier,
       confirmation no., status, price and cost (each in its own currency), agent / principal and its tax
     • Money — what the customer was charged, paid and still owes (and by when), payments and refunds,
       customer credit, credit notes, the invoice, the B2B sub-agent and their credit
     • the books follow on their own: every service is the trip's sale and cost lines in Trip Accounts
   Plus vouchers (PDF), a guest link, 📎 fill services from a ticket, and 🧳 This week from the Trips header.
   Loaded by travel-agency.html after its own script — uses its helpers ($id, esc, escAttr, ncAuthHeaders,
   WORKER_BASE, openModal / closeModal, loadJsPdf, clientRecord, _taBookings, TK). Never touches the Inbox. */
(function(){
const TP_TYPES=[['flight','✈️','Flight'],['hotel','🏨','Hotel'],['houseboat','🛶','Houseboat'],['transfer','🚐','Transfer'],['excursion','🎟️','Excursion'],['package','🧳','Package'],['visa','🛂','Visa'],['insurance','🛡️','Insurance'],['car','🚗','Car rental'],['other','📌','Other']];
const TP_CONFIRM=[['to_book','To book','#FEF3C7','#92400E'],['requested','Requested','#E0F2FE','#075985'],['confirmed','Confirmed','#DCFCE7','#166534'],['cancelled','Cancelled','#FEE2E2','#991B1B']];
const OTHER=TP_TYPES.length-1;
const tIcon=t=>(TP_TYPES.find(x=>x[0]===t)||TP_TYPES[OTHER])[1];
const tLabel=t=>(TP_TYPES.find(x=>x[0]===t)||TP_TYPES[OTHER])[2];
const cDef=s=>TP_CONFIRM.find(x=>x[0]===s)||TP_CONFIRM[0];
let F=null;            // the open trip file (server answer)
let _tripId=null, _edit=null, _view='list', _read=[], _tab='services', _pay=null, _cx=null;

/* ── styles (scoped to .tpf) ── */
const css=document.createElement('style');
css.textContent=`
.tpf-sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin-bottom:12px}
.tpf-sum>div{background:var(--bg,#F1F5F9);border-radius:10px;padding:8px 10px}
.tpf-sum>div.due{background:#FEF3C7}.tpf-sum>div.late{background:#FEE2E2}.tpf-sum>div.ok{background:#DCFCE7}
.tpf-sum span{display:block;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.tpf-sum small{display:block;font-size:11px;color:var(--muted);margin-top:1px}
.tpf-sum b{font-family:var(--disp);font-size:15px}
.tpf-tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin-bottom:12px}
.tpf-tabs button{background:none;border:0;border-bottom:2px solid transparent;padding:8px 12px;font-weight:600;font-size:13px;color:var(--muted);cursor:pointer}
.tpf-tabs button.on{color:var(--accent-ink,#0369A1);border-bottom-color:var(--accent,#0369A1)}
.tpf-acts{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
.tpf-day{font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin:12px 0 6px}
.tpf-svc{display:flex;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;margin-bottom:8px;background:var(--card,#fff)}
.tpf-svc.cx{opacity:.6}
.tpf-ic{width:34px;height:34px;border-radius:10px;background:var(--accent-soft);display:flex;align-items:center;justify-content:center;font-size:17px;flex-shrink:0}
.tpf-t{font-weight:600;font-size:13.5px}
.tpf-m{font-size:11.5px;color:var(--muted);margin-top:2px}
.tpf-pills{display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;align-items:center}
.tpf-pill{font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:10px;border:0;cursor:default}
select.tpf-pill{cursor:pointer;appearance:none;-webkit-appearance:none;padding-right:8px}
.tpf-money{text-align:right;flex-shrink:0;font-size:12px}
.tpf-money b{font-family:var(--disp);font-size:13.5px;display:block}
.tpf-row{display:flex;gap:5px;flex-wrap:wrap;margin-top:7px}
.tpf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.tpf-note{font-size:12px;color:var(--muted);background:var(--bg,#F1F5F9);border-radius:10px;padding:8px 10px;margin:8px 0}
.tpf-note.warn{background:#FEF3C7;color:#92400E}.tpf-note.bad{background:#FEE2E2;color:#991B1B}.tpf-note.good{background:#DCFCE7;color:#166534}
.tpf-note .ta-ta{margin-left:6px}
.tpf-link{display:flex;gap:6px;align-items:center;flex-wrap:wrap;background:var(--accent-soft);border-radius:10px;padding:10px;margin-bottom:12px;font-size:12.5px}
.tpf-link input{flex:1;min-width:200px}
.tpf-read{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;font-size:12.5px}
.tpf-box{border:1px solid var(--line);border-radius:12px;padding:12px;margin-bottom:12px}
.tpf-box h4{font-family:var(--disp);font-size:13.5px;margin:0 0 8px;display:flex;justify-content:space-between;align-items:center;gap:8px}
.tpf-li{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--line);font-size:12.5px}
.tpf-li:last-child{border-bottom:0}
.tpf-fx{display:flex;gap:6px}.tpf-fx select{width:84px;flex-shrink:0}
.tpf-bd h4{font-family:var(--disp);font-size:13.5px;margin:14px 0 6px}
.tpf-bd .r{display:flex;justify-content:space-between;gap:8px;padding:7px 0;border-bottom:1px solid var(--line);font-size:12.5px;cursor:pointer}
`;
document.head.appendChild(css);

/* ── modals (created once) ── */
function ensureModals(){
  if($id('modalTripFile')) return;
  const wrap=document.createElement('div');
  wrap.innerHTML=`
  <div class="modal tpf" id="modalTripFile" style="width:780px">
    <span class="modal-drag"></span>
    <div class="modal-hd"><div style="flex:1;min-width:0"><div class="modal-title" id="tpfTitle">🧳 Trip file</div><div class="tpf-m" id="tpfSub"></div></div><button class="icon-btn" onclick="closeModal('modalTripFile')">✕</button></div>
    <div class="modal-body" id="tpfBody" style="overflow-y:auto"></div>
  </div>
  <div class="modal tpf" id="modalTripBoard" style="width:620px">
    <span class="modal-drag"></span>
    <div class="modal-hd"><div class="modal-title">🧳 This week</div><button class="icon-btn" onclick="closeModal('modalTripBoard')">✕</button></div>
    <div class="modal-body tpf-bd" id="tpbBody" style="overflow-y:auto"></div>
  </div>`;
  while(wrap.firstElementChild) document.body.appendChild(wrap.firstElementChild);
}

async function api(path,opt={}){
  const r=await fetch(WORKER_BASE+path,{...opt,headers:{...ncAuthHeaders(),'Content-Type':'application/json',...(opt.headers||{})}});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(d.error||('HTTP '+r.status)),{status:r.status,code:d.code});
  return d;
}
const post=(path,body)=>api(path,{method:'POST',body:JSON.stringify(body)});
const num=n=>Number(n||0).toLocaleString(undefined,{maximumFractionDigits:2});
const money=(n,cur)=>`${esc(cur||F?.currency||'')} ${num(n)}`.trim();
const fdate=d=>{ if(!d) return ''; try{ return new Date(String(d).slice(0,10)+'T00:00:00Z').toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'}); }catch(e){ return d; } };
const tripRow=id=>(typeof _taBookings!=='undefined'?_taBookings:[]).find(x=>String(x.Id)===String(id));
const CURS=['','USD','EUR','GBP','AED','SAR','QAR','OMR','KWD','BHD','INR','PKR','THB','MYR','SGD','TRY','EGP','LKR','MVR','IDR'];

// What a save did to the books, in one line (or nothing when the books simply followed).
function booksNote(b){
  if(!b) return '';
  const out=[];
  if(b.mode==='manual') out.push('Trip Accounts has money entered by hand for this trip, so the books were not changed.');
  if(b.mode==='closed') out.push('The trip is closed in Trip Accounts, so the books were not changed.');
  if(b.pending) out.push(`${b.pending} change${b.pending>1?'s':''} sent to accounts for approval.`);
  for(const x of b.blocked||[]) out.push(`${x.agent} would go over the credit limit (${num(x.after)} of ${num(x.limit)}) — "${x.title}" is not in the books. A manager can pass it.`);
  return out.concat(b.notes||[]).join(' ');
}

/* ── open ── */
window.tpOpen=async function(id,tab){
  if(!id) return;
  ensureModals(); _tripId=Number(id); _edit=null; _view='list'; _tab=tab==='money'?'money':'services'; _pay=null; F=null;
  const b=tripRow(id);
  $id('tpfTitle').textContent=`🧳 Trip file${b?.client_name?' · '+b.client_name:''}`;
  $id('tpfSub').textContent='';
  $id('tpfBody').innerHTML=TK.skeleton('list');
  if(typeof closeModal==='function'&&$id('modalBooking')?.classList.contains('open')) closeModal('modalBooking');
  openModal('modalTripFile');
  // Keep Trip Accounts' copy of the trip current (status, dates, pax) before reading the file.
  if(b){ try{ await post('/travel-acc/trips/sync',{trips:[b]}); }catch(e){} }
  await tpLoad();
};
async function tpLoad(){
  try{ F=await api(`/trip-file/trip?id=${_tripId}`); draw(); }
  catch(e){ $id('tpfBody').innerHTML=TK.state({...TK.errorText(e),action:{label:'Try again',fn:tpLoad}}); }
}
window.tpTab=function(t){ _tab=t; _pay=null; draw(); };

/* ── draw ── */
function draw(){
  const t=F.trip;
  $id('tpfSub').textContent=[t.package,t.depart_date?fdate(t.depart_date)+(t.return_date?' → '+fdate(t.return_date):''):'',`${t.pax||1} pax`,`Trip T${t.trip_id}`,F.accounts.invoice_no?'Invoice '+F.accounts.invoice_no:''].filter(Boolean).join(' · ');
  if(_view==='form') return drawForm();
  if(_view==='read') return drawRead();
  if(_view==='cancel'){ $id('tpfBody').innerHTML=drawCancel(); return; }
  const T=F.totals, A=F.accounts, D=F.due;
  const late=D&&D.overdue, owe=A.balance>0.004, back=A.balance<-0.004;
  const dueBox=back?`<div class="due"><span>We owe the guest</span><b>${money(-A.balance)}</b><small>refund or keep as credit</small></div>`
    :owe?`<div class="${late?'late':'due'}"><span>Balance due</span><b>${money(A.balance)}</b><small>${D?.date?(late?'overdue since ':'by ')+esc(fdate(D.date)):'no date'}</small></div>`
    :A.recorded&&A.sales>0?`<div class="ok"><span>Balance</span><b>Paid</b></div>`:`<div><span>Balance</span><b>—</b></div>`;
  $id('tpfBody').innerHTML=`
  <div class="tpf-sum">
    <div><span>Client total</span><b>${money(A.recorded?A.sales:T.sell)}</b>${A.fc_currency?`<small>billed in ${esc(A.fc_currency)}</small>`:''}</div>
    <div><span>Cost</span><b>${money(A.recorded?A.costs:T.cost)}</b></div>
    <div><span>Profit</span><b style="color:${(A.recorded?A.profit:T.margin)<0?'var(--red,#DC2626)':'inherit'}">${money(A.recorded?A.profit:T.margin)}</b><small>${A.recorded?A.margin_pct:T.margin_pct}%${A.vat?` · after ${esc(F.tax?.name||'tax')} ${num(A.vat)}`:''}</small></div>
    <div><span>Received</span><b>${money(A.received)}</b></div>
    ${dueBox}
  </div>
  ${syncNote()}
  <div class="tpf-tabs" role="tablist">
    <button class="${_tab==='services'?'on':''}" onclick="tpTab('services')">🧳 Services <span class="tpf-m">${T.count}</span></button>
    <button class="${_tab==='money'?'on':''}" onclick="tpTab('money')">💰 Money${owe&&late?' <span style="color:var(--red,#DC2626)">●</span>':''}</button>
  </div>
  ${_tab==='money'?drawMoney():drawServices()}`;
}
// How the books stand for this trip — said only when something needs a person.
function syncNote(){
  const S=F.sync, can=F.can;
  if(S.mode==='closed') return `<div class="tpf-note">🔒 This trip is closed in Trip Accounts — a manager can reopen it to change money.</div>`;
  if(S.mode==='manual') return `<div class="tpf-note warn">💼 This trip's money was entered by hand in Trip Accounts (${S.hand_made} line${S.hand_made>1?'s':''}), so the services below don't change the books yet.
    ${can.costs&&can.cancel?`<button class="ta-ta" onclick="tpAdopt()">Use these services for the accounts</button>`:'Ask accounts to switch it over.'}</div>`;
  const bits=[];
  if(S.pending) bits.push(`${S.pending} change${S.pending>1?'s':''} waiting for approval in Trip Accounts`);
  if(F.agent?.over) bits.push(`${esc(F.agent.name)} is over the credit limit (${money(F.agent.owed)} of ${money(F.agent.limit)})`);
  if(F.tax?.on&&!F.tax.confirmed&&can.reports) bits.push(`the tax rules are not confirmed by your CA yet (Trip Accounts → Settings)`);
  return bits.length?`<div class="tpf-note warn">⚠️ ${bits.join(' · ')}</div>`:'';
}
function drawServices(){
  const svc=F.services;
  let lastDay=null;
  const items=svc.map(s=>{ const d=s.start_date||''; const hd=d!==lastDay?`<div class="tpf-day">${d?esc(fdate(d)):'No date yet'}</div>`:''; lastDay=d; return hd+svcCard(s); }).join('');
  return `
  ${F.share?linkBox():''}
  <div class="tpf-acts">
    <button class="btn btn-primary btn-sm" onclick="tpNew()">+ Add service</button>
    <label class="btn btn-secondary btn-sm" style="cursor:pointer">📎 Fill from file<input type="file" accept="image/*,application/pdf" style="display:none" onchange="tpReadFile(this.files[0]);this.value=''"></label>
    <button class="btn btn-secondary btn-sm" onclick="tpVouchers()" ${svc.some(s=>s.confirm_status==='confirmed')?'':'disabled title="Confirm a service first"'}>🎫 Vouchers</button>
    ${F.share?'':`<button class="btn btn-secondary btn-sm" onclick="tpShare()">🔗 Guest link</button>`}
  </div>
  ${svc.length?items:TK.state({icon:'🧳',title:'No services yet',text:'Add the flights, hotel, houseboat, transfers and excursions of this trip — or drop in a ticket or hotel confirmation and they fill in. Prices and costs go to the accounts on their own.',action:{label:'+ Add service',fn:()=>tpNew()}})}`;
}
function payPill(p){
  const m={none:null, not_posted:p.due?[`Pay supplier by ${fdate(p.due)}`,p.overdue?'#FEE2E2':'#F1F5F9',p.overdue?'#991B1B':'#475569']:null,
    awaiting_approval:['Cost waiting for approval','#FEF3C7','#92400E'],
    paid:['Supplier paid','#DCFCE7','#166534'], part_paid:[`Part paid · ${money(p.open)} left${p.due?' · due '+fdate(p.due):''}`,p.overdue?'#FEE2E2':'#FEF3C7',p.overdue?'#991B1B':'#92400E'],
    unpaid:[`Supplier unpaid${p.due?' · due '+fdate(p.due):''}`,p.overdue?'#FEE2E2':'#FEF3C7',p.overdue?'#991B1B':'#92400E']}[p.state];
  return m?`<span class="tpf-pill" style="background:${m[1]};color:${m[2]}">💳 ${esc(m[0])}</span>`:'';
}
function taxPill(s){
  const x=s.tax; if(!x||!x.rate||x.on==='none'||s.confirm_status==='cancelled') return '';
  const name=esc(F.tax?.name||'Tax');
  return `<span class="tpf-pill" style="background:#F1F5F9;color:#475569" title="${s.mode==='agent'?'On commission: tax only on our fee (price − cost)':'Our own sale: tax on the full price'}">${name} ${x.rate}% ${x.on==='margin'?'on fee':'on full'} · ${num(x.amount)}</span>`;
}
function svcCard(s){
  const c=cDef(s.confirm_status), id=Number(s.id), cx=s.confirm_status==='cancelled';
  const when=[s.start_time,s.end_date&&s.end_date!==s.start_date?'→ '+fdate(s.end_date)+(s.end_time?' '+s.end_time:''):(s.end_time?'→ '+s.end_time:'')].filter(Boolean).join(' ');
  const meta=[when,s.location,s.supplier_name?'🏢 '+s.supplier_name:'',s.ref?'# '+s.ref:''].filter(Boolean).map(esc).join(' · ');
  const amt=(k)=>{ const v=Number(s[k]); if(!v) return ''; const cur=s[k+'_currency']; return cur?`${money(v,cur)} <span class="tpf-m">≈ ${money(s[k+'_base'])}</span>`:money(v); };
  const X=s.cancel;
  return `
  <div class="tpf-svc${cx?' cx':''}">
    <div class="tpf-ic">${tIcon(s.type)}</div>
    <div style="flex:1;min-width:0">
      <div class="tpf-t">${esc(s.title)}</div>
      ${meta?`<div class="tpf-m">${meta}</div>`:''}
      ${cx&&X?`<div class="tpf-m">❌ Cancelled — ${esc(X.reason||'')}. Charge ${money(X.charge)} · supplier penalty ${money(X.penalty)}${X.credit_note?` · credit note ${esc(X.credit_note)} ${money(X.credit)}`:''}</div>`:''}
      <div class="tpf-pills">
        ${cx?`<span class="tpf-pill" style="background:${c[2]};color:${c[3]}">Cancelled</span>`
          :`<select class="tpf-pill" style="background:${c[2]};color:${c[3]}" onchange="tpSetConfirm(${id},this.value)" aria-label="Confirmation status">${TP_CONFIRM.map(([k,l])=>`<option value="${k}"${k===s.confirm_status?' selected':''}>${k==='cancelled'?'Cancel…':l}</option>`).join('')}</select>`}
        ${payPill(s.pay)}
        ${s.mode==='agent'&&!cx?'<span class="tpf-pill" style="background:#F3E8FF;color:#6B21A8">Commission</span>':''}
        ${taxPill(s)}
        ${s.guest_visible?'':'<span class="tpf-pill" style="background:#F1F5F9;color:#475569">Hidden from guest</span>'}
      </div>
      <div class="tpf-row">
        ${cx?'':`<button class="ta-ta" onclick="tpEditSvc(${id})">✏️ Edit</button>`}
        ${s.confirm_status==='confirmed'?`<button class="ta-ta" onclick="tpVouchers(${id})">🎫 Voucher</button>`:''}
        ${cx?'':`<button class="ta-ta" onclick="tpCancelSvc(${id})" title="Cancellation charge, supplier penalty, credit note">❌ Cancel</button>`}
        <button class="ta-ta" onclick="tpDel(${id})" title="Remove (a mistake — not a cancellation)">🗑️</button>
      </div>
    </div>
    <div class="tpf-money">${Number(s.sell)?`<b>${amt('sell')}</b>`:''}${Number(s.cost)?`<span style="color:var(--muted)">cost ${amt('cost')}</span>`:''}</div>
  </div>`;
}

/* ── 💰 Money: balance and when it is due, payments, refunds, credit, invoice, sub-agent ── */
function drawMoney(){
  const A=F.accounts, D=F.due, can=F.can, cur=F.currency;
  if(_pay) return drawPay();
  const plan=F.plan;
  const rows=F.money.map(m=>`<div class="tpf-li"><span>${m.kind==='refund'?(m.method===F.credit_method?'💳 Kept as credit':'↩️ Refund'):(m.method===F.credit_method?'💳 Paid from credit':'✅ Payment')} <span class="tpf-m">${esc(m.no)} · ${esc(fdate(m.date))} · ${esc(m.method)}${m.status==='pending'?' · waiting for approval':''}${m.status==='cancelled'?' · cancelled':''}</span></span>
    <b>${m.kind==='refund'?'−':''}${m.fc_currency?money(m.fc_amount,m.fc_currency)+' <span class="tpf-m">≈ '+money(m.amount)+'</span>':money(m.amount)}</b></div>`).join('');
  const owe=A.balance>0.004, back=A.balance<-0.004;
  return `
  <div class="tpf-acts">
    ${can.receipts&&!A.closed?`<button class="btn btn-primary btn-sm" onclick="tpPay('receipt')">+ Record payment</button>`:''}
    ${can.refunds&&!A.closed&&A.received>0?`<button class="btn btn-secondary btn-sm" onclick="tpPay('refund')">↩️ Refund / keep as credit</button>`:''}
    ${can.supplier_payments?`<button class="btn btn-secondary btn-sm" onclick="tpPay('supplier_refund')">🏢 Supplier refund received</button>`:''}
    ${window.parent!==window?`<button class="btn btn-secondary btn-sm" onclick="tpToAccounts()">💼 Open in Trip Accounts</button>`:''}
  </div>
  ${back?`<div class="tpf-note warn">The guest has paid ${money(-A.balance)} more than they now owe${F.credit_notes.length?' (after the credit note)':''}. ${can.refunds?`<button class="ta-ta" onclick="tpPay('refund',${-A.balance},true)">Keep as credit</button><button class="ta-ta" onclick="tpPay('refund',${-A.balance})">Refund</button>`:'Ask accounts to refund or keep it as credit.'}</div>`:''}
  ${A.fc_currency?`<div class="tpf-note">💱 Billed in ${esc(A.fc_currency)}: ${A.fc_balance>0.004?`${money(A.fc_balance,A.fc_currency)} still to pay`:'paid in full'}${Math.abs(A.fx_diff)>0.004?` · exchange ${A.fx_diff>0?'loss':'gain'} ${money(Math.abs(A.fx_diff))} (in the books)`:''}</div>`:''}
  <div class="tpf-box">
    <h4>When it is due ${owe&&D?`<span class="tpf-pill" style="background:${D.overdue?'#FEE2E2':'#FEF3C7'};color:${D.overdue?'#991B1B':'#92400E'}">${esc(D.label)} ${money(D.amount)} · ${D.overdue?'overdue':'by'} ${esc(fdate(D.date))}</span>`:''}</h4>
    ${plan?plan.items.map(i=>`<div class="tpf-li"><span>${esc(i.label||'Instalment')} <span class="tpf-m">${esc(fdate(i.due))}${i.overdue_days>0?` · ${i.overdue_days} days late`:''}</span></span><span>${i.open>0.004?`<b>${money(i.open)}</b> <span class="tpf-m">of ${money(i.amount)}</span>`:'<span style="color:#166534">✓ paid</span>'}</span></div>`).join('')
      :`<div class="tpf-m">${owe?`The whole balance is due before travel${F.trip.depart_date?' ('+esc(fdate(F.trip.depart_date))+')':''}. Set instalments in Trip Accounts → the trip → Payment plan.`:'Nothing due.'}</div>`}
  </div>
  <div class="tpf-box"><h4>Payments and refunds <span class="tpf-m">${F.wallet>0.004?`💳 Customer credit ${money(F.wallet)}`:''}</span></h4>${rows||'<div class="tpf-m">No payments yet.</div>'}</div>
  ${F.credit_notes.length?`<div class="tpf-box"><h4>Credit notes</h4>${F.credit_notes.map(n=>`<div class="tpf-li"><span>${esc(n.no)} <span class="tpf-m">${esc(fdate(n.date))} · ${esc(n.reason)}</span></span><b>${money(n.amount)}</b></div>`).join('')}</div>`:''}
  ${F.supplier_money.length?`<div class="tpf-box"><h4>Supplier money on this trip</h4>${F.supplier_money.map(m=>`<div class="tpf-li"><span>${m.kind==='supplier_refund'?'↩️ Refund from':'💸 Paid to'} ${esc(m.supplier)} <span class="tpf-m">${esc(m.no)} · ${esc(fdate(m.date))}</span></span><b>${money(m.amount)}</b></div>`).join('')}</div>`:''}
  <div class="tpf-box">
    <h4>Invoice and sub-agent</h4>
    <div class="tpf-li"><span>Invoice</span><span>${A.invoice_no?`<b>${esc(A.invoice_no)}</b>`:'<span class="tpf-m">Issued when the trip is confirmed</span>'}</span></div>
    <div class="tpf-li"><span>B2B sub-agent <span class="tpf-m">${F.agent?.limit?`credit limit ${money(F.agent.limit)}${F.agent.hard?' · bookings stop over it':''}`:''}</span></span>
      <span>${can.receipts&&!A.closed?`<select class="form-input" style="padding:4px 8px;height:auto" onchange="tpAgent(this.value)" aria-label="Sub-agent"><option value="">— direct customer —</option>${F.agents.map(a=>`<option${a===F.trip.agent?' selected':''}>${esc(a)}</option>`).join('')}</select>`:esc(F.trip.agent||'—')}</span></div>
  </div>`;
}
window.tpPay=function(kind,amount,credit){ _pay={kind,amount:amount?Math.round(amount*100)/100:'',credit:!!credit}; draw(); };
function drawPay(){
  const P=_pay, sup=P.kind==='supplier_refund';
  const title={receipt:'Record a payment from the guest',refund:'Refund the guest, or keep it as credit',supplier_refund:'Money back from a supplier'}[P.kind];
  const methods=F.methods.filter(m=>m!==F.credit_method);
  const credit=P.kind==='receipt'&&F.wallet>0.004||P.kind==='refund';
  const supOpts=[...new Set(F.services.filter(s=>s.supplier_id).map(s=>s.supplier_id))].map(id=>F.suppliers.find(x=>x.id===id)).filter(Boolean);
  const field=(label,html,full)=>`<div class="form-group"${full?' style="grid-column:1/-1"':''}><label class="form-label">${label}</label>${html}</div>`;
  const today=F.today;
  return `
  <div style="font-family:var(--disp);font-weight:700;margin-bottom:10px">${title}</div>
  <div class="tpf-grid">
    ${sup?field('Supplier',`<select class="form-input" id="tpmSup">${(supOpts.length?supOpts:F.suppliers).map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>`):''}
    ${field(`Amount (${esc(F.currency)})`,`<input class="form-input" type="number" min="0" step="0.01" id="tpmAmt" value="${escAttr(P.amount)}">`)}
    ${field('How',`<select class="form-input" id="tpmMethod">${credit?`<option value="${escAttr(F.credit_method)}"${P.credit?' selected':''}>💳 ${P.kind==='refund'?'Keep as customer credit':`From customer credit (${num(F.wallet)})`}</option>`:''}${methods.map(m=>`<option${!P.credit&&m==='Bank transfer'?' selected':''}>${esc(m)}</option>`).join('')}</select>`)}
    ${field('Date',`<input class="form-input" type="date" id="tpmDate" value="${escAttr(today)}" max="${escAttr(today)}">`)}
    ${P.kind==='receipt'?field('Paid in another currency? (optional)',`<div class="tpf-fx"><select class="form-input" id="tpmFc" onchange="tpFxPick('tpm')">${CURS.filter(c=>c!==F.currency).map(c=>`<option value="${c}"${c===(F.accounts.fc_currency||'')?' selected':''}>${c||'—'}</option>`).join('')}</select><input class="form-input" type="number" step="0.01" min="0" id="tpmFcAmt" placeholder="amount"><input class="form-input" type="number" step="0.000001" min="0" id="tpmRate" placeholder="rate to ${escAttr(F.currency)}"></div><div class="tpf-m" id="tpmRateMsg">The amount in ${esc(F.currency)} is the rate × amount; any difference against the invoice is the exchange gain or loss.</div>`,true):''}
    ${field(P.kind==='refund'?'Reason':'Note / reference',`<input class="form-input" id="tpmNote" placeholder="${P.kind==='refund'?'e.g. Houseboat cancelled — kept for the next trip':'Receipt no., bank ref.'}">`,true)}
  </div>
  <div style="display:flex;gap:8px;align-items:center;margin-top:12px">
    <button class="btn btn-primary" id="tpmSave" onclick="tpPaySave()">Save</button>
    <button class="btn btn-secondary" onclick="tpPay0()">Back</button><span class="save-msg" id="tpmMsg"></span>
  </div>`;
}
window.tpPay0=()=>{ _pay=null; draw(); };
window.tpToAccounts=function(){ closeModal('modalTripFile'); window.parent.postMessage({type:'ta:navigate', page:'tvaccounts', trip:Number(_tripId)}, TK.target()); };
window.tpFxPick=async function(pre){
  const c=$id(pre+'Fc')?.value, r=$id(pre+'Rate'); if(!c||!r) return;
  try{ const d=await api('/trip-file/rate?from='+encodeURIComponent(c)); if(d.rate&&!r.value) r.value=d.rate; const m=$id(pre+'RateMsg'); if(m&&d.rate) m.textContent=`Today's rate: 1 ${c} = ${d.rate} ${d.to} — change it to the rate actually used.`; }catch(e){}
};
window.tpPaySave=async function(){
  const P=_pay, btn=$id('tpmSave'), msg=$id('tpmMsg'); btn.disabled=true; msg.textContent=''; msg.className='save-msg';
  const g=id=>$id(id)?.value??'';
  const body={kind:P.kind, trip_id:_tripId, amount:g('tpmAmt'), method:g('tpmMethod'), date:g('tpmDate'), note:g('tpmNote').trim(), ref:P.kind==='receipt'?g('tpmNote').trim().slice(0,60):''};
  if(P.kind==='supplier_refund') body.supplier_id=g('tpmSup');
  const fc=g('tpmFc'), fa=Number(g('tpmFcAmt')), rate=Number(g('tpmRate'));
  if(fc&&fa>0){ if(!(rate>0)){ msg.textContent='Give the rate.'; msg.className='save-msg err'; btn.disabled=false; return; } Object.assign(body,{fc_currency:fc, fc_amount:fa, fx_rate:rate}); if(!(Number(body.amount)>0)) body.amount=''; }
  try{ const r=await post('/travel-acc/money',body); _pay=null; await tpLoad(); TK.toast(r.message||`Saved ${r.no||''}`.trim()); }
  catch(e){ msg.textContent=e.message; msg.className='save-msg err'; btn.disabled=false; }
};
window.tpAgent=async function(name){
  try{ await post('/travel-acc/trip/meta',{id:_tripId, agent:name}); await post('/trip-file/sync',{trip_id:_tripId}).then(r=>{ const n=booksNote(r.books); if(n) alert(n); }).catch(()=>{}); await tpLoad(); TK.toast(name?`Sub-agent: ${name}`:'Direct customer'); }
  catch(e){ TK.toast('Could not change: '+e.message); }
};
window.tpAdopt=async function(){
  if(!confirm('Replace the money entered by hand in Trip Accounts with the services of this trip file? The hand-made lines are cancelled (kept in the history), and from now on the services keep the books current.')) return;
  try{ const r=await post('/trip-file/adopt',{trip_id:_tripId}); await tpLoad(); const n=booksNote(r.books); TK.toast(`Done — ${r.replaced} line${r.replaced===1?'':'s'} replaced.`); if(n) alert(n); }
  catch(e){ alert(e.message); }
};

/* ── ❌ cancel one service ── */
window.tpCancelSvc=function(id){ const s=F.services.find(x=>Number(x.id)===Number(id)); if(!s) return; _cx={s, result:null}; _view='cancel'; draw(); };
function drawCancel(){
  const s=_cx.s, R=_cx.result;
  if(R){
    return `<div style="font-family:var(--disp);font-weight:700;margin-bottom:10px">❌ ${esc(s.title)} — cancelled</div>
    ${R.credit_note?`<div class="tpf-note good">Credit note <b>${esc(R.credit_note.no)}</b> for ${money(R.credit_note.amount)} — the guest no longer owes this.</div>`:''}
    ${R.customer_owed?`<div class="tpf-note warn">The guest has paid ${money(R.customer_owed)} more than they now owe. ${F.can.refunds?`<button class="ta-ta" onclick="tpCxDone('refund',${R.customer_owed},true)">💳 Keep as credit for a future trip</button><button class="ta-ta" onclick="tpCxDone('refund',${R.customer_owed})">↩️ Refund</button>`:'Accounts can refund it or keep it as credit.'}</div>`:''}
    ${R.supplier_owes?`<div class="tpf-note">🏢 The supplier holds ${money(R.supplier_owes.amount)} more than the penalty. ${F.can.supplier_payments?`<button class="ta-ta" onclick="tpCxDone('supplier_refund',${R.supplier_owes.amount})">Record their refund when it comes</button>`:''}</div>`:''}
    ${booksNote(R.books)?`<div class="tpf-note warn">${esc(booksNote(R.books))}</div>`:''}
    <button class="btn btn-secondary" onclick="tpCxDone()">Back to the trip</button>`;
  }
  const sell=Number(s.sell_base??s.sell)||0, cost=Number(s.cost_base??s.cost)||0;
  return `
  <div style="font-family:var(--disp);font-weight:700;margin-bottom:4px">❌ Cancel ${esc(s.title)}</div>
  <div class="tpf-m" style="margin-bottom:12px">Price ${money(sell)} · cost ${money(cost)}${s.supplier_name?' · '+esc(s.supplier_name):''}. The books follow: the price becomes the cancellation charge, the cost becomes the supplier's penalty, and the difference gets a credit note.</div>
  <div class="tpf-grid">
    <div class="form-group"><label class="form-label">Cancellation charge to the guest</label><input class="form-input" type="number" min="0" max="${sell}" step="0.01" id="tpcCharge" value="0"></div>
    <div class="form-group"><label class="form-label">Penalty the supplier keeps</label><input class="form-input" type="number" min="0" step="0.01" id="tpcPen" value="0"><div class="tpf-m">Airline refund? The penalty is the fare minus what the airline gives back.</div></div>
    <div class="form-group" style="grid-column:1/-1"><label class="form-label">Reason</label><input class="form-input" id="tpcWhy" placeholder="Guest asked · flight changed · visa refused"></div>
  </div>
  <div style="display:flex;gap:8px;align-items:center;margin-top:12px">
    <button class="btn btn-primary" id="tpcSave" style="background:#DC2626;border-color:#DC2626" onclick="tpCxSave()">Cancel the service</button>
    <button class="btn btn-secondary" onclick="tpBack()">Back</button><span class="save-msg" id="tpcMsg"></span>
  </div>`;
}
window.tpCxSave=async function(){
  const btn=$id('tpcSave'), msg=$id('tpcMsg'); btn.disabled=true; msg.textContent=''; msg.className='save-msg';
  try{ const r=await post('/trip-file/service/cancel',{id:_cx.s.id, customer_charge:$id('tpcCharge').value, supplier_penalty:$id('tpcPen').value, reason:$id('tpcWhy').value.trim()}); _cx.result=r; F=await api(`/trip-file/trip?id=${_tripId}`); draw(); }
  catch(e){ msg.textContent=e.message; msg.className='save-msg err'; btn.disabled=false; }
};
window.tpCxDone=function(kind,amount,credit){ _cx=null; _view='list'; if(kind){ _tab='money'; _pay={kind,amount:Math.round(amount*100)/100,credit:!!credit}; } draw(); };
function guestUrl(){ return new URL('trip.html?t='+F.share, location.href).href; }
function linkBox(){
  const phone=String(F.trip.phone||'').replace(/\D/g,'');
  const txt=encodeURIComponent(`Hi ${F.trip.name||''}, here is your trip — itinerary, confirmations and vouchers: ${guestUrl()}`);
  return `<div class="tpf-link">🔗 <b>Guest link</b><input class="form-input" readonly value="${escAttr(guestUrl())}" onclick="this.select()">
    <button class="ta-ta" onclick="navigator.clipboard?.writeText('${escAttr(guestUrl())}').then(()=>TK.toast('Link copied'))">Copy</button>
    <a class="ta-ta" style="text-decoration:none" target="_blank" rel="noopener" href="${escAttr(guestUrl())}">Open</a>
    ${phone?`<a class="ta-ta" style="text-decoration:none" target="_blank" rel="noopener" href="https://wa.me/${phone}?text=${txt}">WhatsApp</a>`:''}
    <button class="ta-ta" onclick="tpUnshare()" title="The old link stops working">Turn off</button></div>`;
}

/* ── service form ── */
window.tpNew=function(prefill){ _edit={type:'flight',confirm_status:'to_book',mode:'principal',guest_visible:true,start_date:F.trip.depart_date||'',...(prefill||{})}; _view='form'; draw(); };
window.tpEditSvc=function(id){ const s=F.services.find(x=>Number(x.id)===Number(id)); if(!s) return; _edit={...s}; _view='form'; draw(); };
function fxField(k,s){
  const cur=s[k+'_currency']||'', rate=cur?s[k+'_rate']:'';
  return `<div class="tpf-fx"><select class="form-input" id="tpf${k}Cur" onchange="tpFxForm('${k}')" aria-label="Currency">${CURS.map(c=>`<option value="${c}"${c===cur?' selected':''}>${c||esc(F.currency)}</option>`).join('')}</select>
    <input class="form-input" type="number" min="0" step="0.01" id="tpf${k}" value="${escAttr(s[k]??'')}" oninput="tpFxShow('${k}')"></div>
    <div class="tpf-fx" id="tpf${k}RateRow" style="margin-top:4px;${cur?'':'display:none'}"><input class="form-input" type="number" min="0" step="0.000001" id="tpf${k}Rate" value="${escAttr(rate)}" placeholder="rate" oninput="tpFxShow('${k}')"><span class="tpf-m" id="tpf${k}Base" style="align-self:center"></span></div>`;
}
window.tpFxForm=async function(k){
  const c=$id(`tpf${k}Cur`).value, row=$id(`tpf${k}RateRow`), r=$id(`tpf${k}Rate`);
  row.style.display=c?'':'none';
  if(c){ r.value=''; try{ const d=await api('/trip-file/rate?from='+encodeURIComponent(c)); if(d.rate) r.value=d.rate; }catch(e){} }
  tpFxShow(k);
};
window.tpFxShow=function(k){
  const c=$id(`tpf${k}Cur`)?.value, b=$id(`tpf${k}Base`); if(!b) return;
  const v=Number($id(`tpf${k}`).value)||0, r=Number($id(`tpf${k}Rate`).value)||0;
  b.textContent=c?(r>0?`1 ${c} = ${r} ${F.currency} → ${F.currency} ${num(v*r)}`:`Rate to ${F.currency}?`):'';
};
function drawForm(){
  const s=_edit;
  const v=k=>escAttr(s[k]??'');
  const field=(label,html,full)=>`<div class="form-group"${full?' style="grid-column:1/-1"':''}><label class="form-label">${label}</label>${html}</div>`;
  $id('tpfBody').innerHTML=`
  <div style="font-family:var(--disp);font-weight:700;margin-bottom:10px">${s.id?'Edit service':'Add service'}</div>
  <div class="tpf-grid">
    ${field('Type',`<select class="form-input" id="tpfType">${TP_TYPES.map(([k,i,l])=>`<option value="${k}"${k===s.type?' selected':''}>${i} ${l}</option>`).join('')}</select>`)}
    ${field('Status',`<select class="form-input" id="tpfConfirm">${TP_CONFIRM.filter(x=>x[0]!=='cancelled').map(([k,l])=>`<option value="${k}"${k===s.confirm_status?' selected':''}>${l}</option>`).join('')}</select>`)}
    ${field('Title',`<input class="form-input" id="tpfTitleIn" value="${v('title')}" placeholder="EK 501 DXB → COK · Alleppey houseboat · Airport → hotel">`,true)}
    ${field('Start date',`<input class="form-input" type="date" id="tpfSd" value="${v('start_date')}">`)}
    ${field('Start time',`<input class="form-input" type="time" id="tpfSt" value="${v('start_time')}">`)}
    ${field('End date',`<input class="form-input" type="date" id="tpfEd" value="${v('end_date')}">`)}
    ${field('End time',`<input class="form-input" type="time" id="tpfEt" value="${v('end_time')}">`)}
    ${field('Location / route',`<input class="form-input" id="tpfLoc" value="${v('location')}" placeholder="Dubai Airport T3 · Alleppey jetty">`,true)}
    ${field('Supplier',`<input class="form-input" id="tpfSup" list="tpfSupList" value="${escAttr(s.supplier_name||'')}" placeholder="Airline, hotel or company"><datalist id="tpfSupList">${F.suppliers.map(x=>`<option value="${escAttr(x.name)}">`).join('')}</datalist>`)}
    ${field('Confirmation no.',`<input class="form-input" id="tpfRef" value="${v('ref')}" placeholder="PNR / booking no.">`)}
    ${field('Client price',fxField('sell',s))}
    ${field('Supplier cost',fxField('cost',s))}
    ${field('Sold as',`<select class="form-input" id="tpfMode"><option value="principal"${s.mode!=='agent'?' selected':''}>Our own sale (principal) — tax on the full price</option><option value="agent"${s.mode==='agent'?' selected':''}>On commission (agent) — tax only on our fee</option></select>`)}
    ${field('Pay supplier by',`<input class="form-input" type="date" id="tpfDue" value="${v('supplier_due')}">`)}
    ${field('Details (staff)',`<textarea class="form-input" id="tpfDet" rows="2" placeholder="Class, room type, meal plan, baggage, pickup point">${esc(s.details||'')}</textarea>`,true)}
    ${field('Note for the guest',`<textarea class="form-input" id="tpfGn" rows="2" placeholder="Shown on the guest link and voucher">${esc(s.guest_note||'')}</textarea>`,true)}
  </div>
  <div class="tpf-note">💼 The price and cost go to Trip Accounts on their own when you save${F.can.costs?'':' (a supplier cost waits for accounts to approve)'}.</div>
  <label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:6px 0 12px"><input type="checkbox" id="tpfGv"${s.guest_visible!==false&&s.guest_visible!==0?' checked':''}> Show on the guest link</label>
  <div style="display:flex;gap:8px;align-items:center">
    <button class="btn btn-primary" id="tpfSave" onclick="tpSaveSvc()">Save</button>
    <button class="btn btn-secondary" onclick="tpBack()">Cancel</button>
    <span class="save-msg" id="tpfMsg"></span>
  </div>`;
  tpFxShow('sell'); tpFxShow('cost');
}
window.tpBack=function(){ _view='list'; _edit=null; _cx=null; draw(); };
function formBody(){
  const g=id=>$id(id)?.value??'';
  return {id:_edit.id||undefined, trip_id:_tripId, trip_row:tripRow(_tripId), type:g('tpfType'), confirm_status:g('tpfConfirm'), title:g('tpfTitleIn').trim(),
    start_date:g('tpfSd'), start_time:g('tpfSt'), end_date:g('tpfEd'), end_time:g('tpfEt'), location:g('tpfLoc').trim(), supplier_name:g('tpfSup').trim(),
    ref:g('tpfRef').trim(), sell:g('tpfsell'), sell_currency:g('tpfsellCur'), sell_rate:g('tpfsellRate'), cost:g('tpfcost'), cost_currency:g('tpfcostCur'), cost_rate:g('tpfcostRate'),
    mode:g('tpfMode'), supplier_due:g('tpfDue'), details:g('tpfDet'), guest_note:g('tpfGn'), guest_visible:$id('tpfGv').checked};
}
const svcBody=s=>({...s, guest_visible:!!s.guest_visible, sell:s.sell, cost:s.cost});
window.tpSaveSvc=async function(){
  const btn=$id('tpfSave'), msg=$id('tpfMsg'); btn.disabled=true; msg.textContent=''; msg.className='save-msg';
  try{ const r=await post('/trip-file/service',formBody()); _view='list'; _edit=null; await tpLoad(); const n=booksNote(r.books); if(n) alert(n); else TK.toast('Saved'); }
  catch(e){ msg.textContent=e.message; msg.className='save-msg err'; btn.disabled=false; }
};
window.tpSetConfirm=async function(id,status){
  const s=F.services.find(x=>Number(x.id)===Number(id)); if(!s) return;
  if(status==='cancelled'){ draw(); return tpCancelSvc(id); }
  try{ const r=await post('/trip-file/service',{...svcBody(s), confirm_status:status}); await tpLoad(); const n=booksNote(r.books); if(n) TK.toast(n); }
  catch(e){ TK.toast('Could not update: '+e.message); await tpLoad(); }
};
window.tpDel=async function(id){
  const s=F.services.find(x=>Number(x.id)===Number(id)); if(!s) return;
  if(!confirm(`Remove "${s.title}" from this trip? Use this for a mistake — its price and cost leave the books. For a real cancellation (charges, penalties, refunds) use ❌ Cancel.`)) return;
  try{ const r=await post('/trip-file/service/delete',{id}); await tpLoad(); const n=booksNote(r.books); if(n) alert(n); else TK.toast('Removed'); }
  catch(e){ TK.toast('Could not remove: '+e.message); }
};

/* ── 🔗 guest link ── */
window.tpShare=async function(){
  try{ const r=await post('/trip-file/share',{trip_id:_tripId, trip_row:tripRow(_tripId)}); F.share=r.token; draw(); }
  catch(e){ TK.toast('Could not make the link: '+e.message); }
};
window.tpUnshare=async function(){
  if(!confirm('Turn off the guest link? Anyone with the old link will no longer see the trip. You can make a new link later.')) return;
  try{ await post('/trip-file/share/revoke',{trip_id:_tripId}); F.share=''; draw(); }
  catch(e){ TK.toast('Could not turn it off: '+e.message); }
};

/* ── 📎 fill from a ticket / confirmation ── */
window.tpReadFile=async function(file){
  if(!file) return;
  if(file.size>4*1024*1024){ alert('The file is over 4 MB — send a smaller photo or PDF.'); return; }
  const mime=file.type==='image/jpg'?'image/jpeg':file.type;
  _view='read'; _read=null; draw();
  try{
    const data=await new Promise((res,rej)=>{ const fr=new FileReader(); fr.onload=()=>res(String(fr.result)); fr.onerror=()=>rej(new Error('Could not read the file.')); fr.readAsDataURL(file); });
    const r=await post('/trip-file/read',{mime, data});
    _read=(r.services||[]).map(x=>({...x, _on:true}));
    if(!_read.length){ _view='list'; draw(); TK.toast(r.message||'Nothing to fill in was found in this file.'); return; }
    draw();
  }catch(e){ _view='list'; draw(); alert('Could not read the file: '+e.message); }
};
function drawRead(){
  if(!_read){ $id('tpfBody').innerHTML=`<div class="tpf-note">📎 Reading the file…</div>${TK.skeleton('list')}`; return; }
  $id('tpfBody').innerHTML=`
  <div style="font-family:var(--disp);font-weight:700;margin-bottom:4px">Found in the file</div>
  <div class="tpf-m" style="margin-bottom:10px">Check each one — untick what you don't want, then add. You can edit any service afterwards.</div>
  ${_read.map((x,i)=>`<label class="tpf-read"><input type="checkbox"${x._on?' checked':''} onchange="tpReadToggle(${i},this.checked)">
    <div><div class="tpf-t">${tIcon(x.type)} ${esc(x.title)}</div><div class="tpf-m">${[x.start_date?fdate(x.start_date)+(x.start_time?' '+x.start_time:''):'No date',x.location,x.supplier_name?'🏢 '+x.supplier_name:'',x.ref?'# '+x.ref:'',x.cost?'cost '+(x.cost_currency||F.currency)+' '+num(x.cost):''].filter(Boolean).map(esc).join(' · ')}</div>
    ${x.details?`<div class="tpf-m">${esc(x.details)}</div>`:''}</div></label>`).join('')}
  <div style="display:flex;gap:8px;align-items:center;margin-top:10px">
    <button class="btn btn-primary" id="tpfReadAdd" onclick="tpReadAdd()">Add selected</button>
    <button class="btn btn-secondary" onclick="tpBack()">Cancel</button><span class="save-msg" id="tpfReadMsg"></span>
  </div>`;
}
window.tpReadToggle=(i,on)=>{ if(_read[i]) _read[i]._on=on; };
window.tpReadAdd=async function(){
  const pick=_read.filter(x=>x._on); if(!pick.length) return tpBack();
  const btn=$id('tpfReadAdd'), msg=$id('tpfReadMsg'); btn.disabled=true;
  let done=0; const notes=[]; const rates={};
  try{ for(const x of pick){
    const {_on,...s}=x;
    // A price read in another currency needs today's rate; without one the cost is left for you to fill in.
    if(s.cost_currency&&s.cost_currency!==F.currency){
      if(!(s.cost_currency in rates)){ try{ rates[s.cost_currency]=(await api('/trip-file/rate?from='+encodeURIComponent(s.cost_currency))).rate||null; }catch(e){ rates[s.cost_currency]=null; } }
      if(rates[s.cost_currency]) s.cost_rate=rates[s.cost_currency]; else { delete s.cost; delete s.cost_currency; }
    } else if(s.cost_currency===F.currency) delete s.cost_currency;
    const r=await post('/trip-file/service',{...s, trip_id:_tripId, trip_row:tripRow(_tripId), guest_visible:true}); done++; msg.textContent=`${done} / ${pick.length}`;
    const n=booksNote(r.books); if(n&&!notes.includes(n)) notes.push(n);
  } }
  catch(e){ alert(`Added ${done} of ${pick.length}. ${e.message}`); }
  _view='list'; _read=[]; await tpLoad(); if(done) TK.toast(`${done} service${done>1?'s':''} added — check the prices`); if(notes.length) alert(notes.join(' '));
};

/* ── 🎫 vouchers (PDF, one page per confirmed service) ── */
window.tpVouchers=async function(onlyId){
  const list=F.services.filter(s=>s.confirm_status==='confirmed'&&(!onlyId||Number(s.id)===Number(onlyId)));
  if(!list.length){ TK.toast('Confirm a service first.'); return; }
  try{ await loadJsPdf(); }catch(e){ alert(e.message); return; }
  const {jsPDF}=window.jspdf; const doc=new jsPDF({unit:'pt',format:'a4'});
  const W=doc.internal.pageSize.getWidth(), M=40, t=F.trip;
  const acc=/^#[0-9a-f]{6}$/i.test(clientRecord?.quote_accent_color||'')?clientRecord.quote_accent_color:'#0369A1';
  const rgb=[1,3,5].map(i=>parseInt(acc.slice(i,i+2),16));
  const agency=(clientRecord?.client_name||clientRecord?.business_name||'').trim();
  list.forEach((s,i)=>{
    if(i) doc.addPage();
    doc.setFillColor(...rgb); doc.rect(0,0,W,70,'F');
    let lx=M;
    const logo=clientRecord?.quote_logo_url;
    if(logo&&/^data:image\/(png|jpe?g)/.test(logo)){ try{ doc.addImage(logo,/png/.test(logo)?'PNG':'JPEG',M,12,46,46,undefined,'FAST'); lx=M+56; }catch(e){} }
    doc.setTextColor(255); doc.setFont('helvetica','bold'); doc.setFontSize(16); doc.text(agency||'Travel voucher',lx,36);
    doc.setFontSize(10); doc.setFont('helvetica','normal'); doc.text('SERVICE VOUCHER',lx,53);
    doc.setFontSize(10); doc.text(`Voucher V-T${t.trip_id}-${s.id}`,W-M,36,{align:'right'}); doc.text(new Date().toLocaleDateString(),W-M,53,{align:'right'});
    doc.setTextColor(20);
    let y=104;
    doc.setFont('helvetica','bold'); doc.setFontSize(18); doc.text(`${tLabel(s.type)}: ${s.title}`.slice(0,70),M,y); y+=26;
    const rows=[['Guest',t.name||''],['Travellers',`${t.pax||1}`],['Phone',t.phone||''],['Trip',[t.package,`T${t.trip_id}`].filter(Boolean).join(' · ')],
      ['From',[s.start_date?fdate(s.start_date):'',s.start_time].filter(Boolean).join(' ')],['To',[s.end_date?fdate(s.end_date):'',s.end_time].filter(Boolean).join(' ')],
      ['Location',s.location],['Supplier',s.supplier_name],['Supplier phone',s.supplier_phone],['Confirmation no.',s.ref]].filter(r=>String(r[1]||'').trim());
    doc.autoTable({startY:y,body:rows,theme:'plain',margin:{left:M,right:M},styles:{fontSize:11,cellPadding:6},columnStyles:{0:{fontStyle:'bold',cellWidth:130,textColor:[90,110,130]}}});
    y=doc.lastAutoTable.finalY+14;
    if(s.guest_note){ doc.setFont('helvetica','bold'); doc.setFontSize(11); doc.text('Notes',M,y); y+=14; doc.setFont('helvetica','normal'); doc.setFontSize(10.5); const ln=doc.splitTextToSize(s.guest_note,W-2*M); doc.text(ln,M,y); y+=ln.length*13+8; }
    doc.setDrawColor(...rgb); doc.setLineWidth(1); doc.line(M,770,W-M,770);
    doc.setFontSize(9); doc.setTextColor(110);
    const foot=String(clientRecord?.quote_footer_address||'').trim();
    doc.text(doc.splitTextToSize(`Please show this voucher to the supplier.${foot?'  '+foot.replace(/\s*\n\s*/g,' · '):''}`,W-2*M),M,786);
  });
  doc.save(`voucher-T${t.trip_id}${onlyId?'-'+onlyId:''}.pdf`);
};

/* ── 🧳 This week: across all trips ── */
window.tpBoard=async function(){
  ensureModals(); openModal('modalTripBoard'); $id('tpbBody').innerHTML=TK.skeleton('list');
  let d; try{ d=await api('/trip-file/board?days=7'); }catch(e){ $id('tpbBody').innerHTML=TK.state({...TK.errorText(e),action:{label:'Try again',fn:tpBoard}}); return; }
  const row=(x,right)=>`<div class="r" onclick="closeModal('modalTripBoard');tpOpen(${Number(x.trip_id)})"><span>${tIcon(x.type)} <b>${esc(x.title)}</b> <span class="tpf-m">· ${esc(x.guest||'')}${x.package?' · '+esc(x.package):''}</span></span><span class="tpf-m" style="white-space:nowrap">${right}</span></div>`;
  const sec=(title,list,fn,empty)=>`<h4>${title} <span class="tpf-m">${list.length}</span></h4>${list.length?list.slice(0,40).map(fn).join(''):`<div class="tpf-m">${empty}</div>`}`;
  $id('tpbBody').innerHTML=
    sec('⏳ To confirm',d.to_confirm,x=>row(x,esc(cDef(x.confirm_status)[1])+(x.start_date?' · '+esc(fdate(x.start_date)):'')),'Every service is confirmed.')+
    sec('🗓️ Starting in the next 7 days',d.starting,x=>row(x,esc(fdate(x.start_date))+(x.start_time?' '+esc(x.start_time):'')),'Nothing starts this week.')+
    sec('💳 Supplier payments due',d.payments,x=>row(x,`${Number(x.amount||0).toLocaleString()} · ${x.pay.overdue?'<b style="color:var(--red,#DC2626)">overdue '+esc(fdate(x.pay.due))+'</b>':'due '+esc(fdate(x.pay.due))}`),'No supplier payments due this week.');
};
// The Trips list may have been drawn before this file loaded: draw it once more so its 🧳 buttons show.
try{ if(typeof _taPage!=='undefined'&&_taPage==='bookings'&&typeof _taReady!=='undefined'&&_taReady&&typeof renderAgencySubPage==='function') renderAgencySubPage('bookings'); }catch(e){}
})();
