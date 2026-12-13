/* ── 🧳 TRIP FILE (Travel Agency → Trips → a trip → 🧳 Trip file). Server: cloudflare-worker/trip-file.js ──
   One window per trip: every service (flight, hotel, transfer, excursion, visa…) on one timeline with its
   supplier, confirmation number and status; client total, cost, margin and commission; supplier payment
   state read from Trip Accounts; vouchers (PDF); a guest link; 📎 fill services from a ticket or confirmation.
   Plus 🧳 This week (services to confirm, starting soon, supplier payments due) from the Trips header.
   Loaded by travel-agency.html after its own script — uses its helpers ($id, esc, escAttr, ncAuthHeaders,
   WORKER_BASE, openModal / closeModal, loadJsPdf, clientRecord, _taBookings, TK). Never touches the Inbox. */
(function(){
const TP_TYPES=[['flight','✈️','Flight'],['hotel','🏨','Hotel'],['transfer','🚐','Transfer'],['excursion','🎟️','Excursion'],['visa','🛂','Visa'],['insurance','🛡️','Insurance'],['car','🚗','Car rental'],['other','📌','Other']];
const TP_CONFIRM=[['to_book','To book','#FEF3C7','#92400E'],['requested','Requested','#E0F2FE','#075985'],['confirmed','Confirmed','#DCFCE7','#166534'],['cancelled','Cancelled','#FEE2E2','#991B1B']];
const TP_PRODUCT={flight:'flight',hotel:'hotel',transfer:'transport',excursion:'package',visa:'visa',insurance:'insurance',car:'car',other:'other'};
const tIcon=t=>(TP_TYPES.find(x=>x[0]===t)||TP_TYPES[7])[1];
const tLabel=t=>(TP_TYPES.find(x=>x[0]===t)||TP_TYPES[7])[2];
const cDef=s=>TP_CONFIRM.find(x=>x[0]===s)||TP_CONFIRM[0];
let F=null;            // the open trip file (server answer)
let _tripId=null, _edit=null, _view='list', _read=[];

/* ── styles (scoped to .tpf) ── */
const css=document.createElement('style');
css.textContent=`
.tpf-sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin-bottom:12px}
.tpf-sum>div{background:var(--bg,#F1F5F9);border-radius:10px;padding:8px 10px}
.tpf-sum span{display:block;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.tpf-sum b{font-family:var(--disp);font-size:15px}
.tpf-acts{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
.tpf-day{font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin:12px 0 6px}
.tpf-svc{display:flex;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;margin-bottom:8px;background:var(--card,#fff)}
.tpf-svc.cx{opacity:.55}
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
.tpf-link{display:flex;gap:6px;align-items:center;flex-wrap:wrap;background:var(--accent-soft);border-radius:10px;padding:10px;margin-bottom:12px;font-size:12.5px}
.tpf-link input{flex:1;min-width:200px}
.tpf-read{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px;font-size:12.5px}
.tpf-bd h4{font-family:var(--disp);font-size:13.5px;margin:14px 0 6px}
.tpf-bd .r{display:flex;justify-content:space-between;gap:8px;padding:7px 0;border-bottom:1px solid var(--line);font-size:12.5px;cursor:pointer}
`;
document.head.appendChild(css);

/* ── modals (created once) ── */
function ensureModals(){
  if($id('modalTripFile')) return;
  const wrap=document.createElement('div');
  wrap.innerHTML=`
  <div class="modal tpf" id="modalTripFile" style="width:760px">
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
  if(!r.ok) throw Object.assign(new Error(d.error||('HTTP '+r.status)),{status:r.status});
  return d;
}
const post=(path,body)=>api(path,{method:'POST',body:JSON.stringify(body)});
const money=n=>`${esc(F?.currency||'')} ${Number(n||0).toLocaleString(undefined,{maximumFractionDigits:2})}`.trim();
const fdate=d=>{ if(!d) return ''; try{ return new Date(String(d).slice(0,10)+'T00:00:00Z').toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'}); }catch(e){ return d; } };
const tripRow=id=>(typeof _taBookings!=='undefined'?_taBookings:[]).find(x=>String(x.Id)===String(id));

/* ── open ── */
window.tpOpen=async function(id){
  if(!id) return;
  ensureModals(); _tripId=Number(id); _edit=null; _view='list'; F=null;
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

/* ── draw ── */
function draw(){
  const t=F.trip;
  $id('tpfSub').textContent=[t.package,t.depart_date?fdate(t.depart_date)+(t.return_date?' → '+fdate(t.return_date):''):'',`${t.pax||1} pax`,`Trip T${t.trip_id}`].filter(Boolean).join(' · ');
  if(_view==='form') return drawForm();
  if(_view==='read') return drawRead();
  const T=F.totals, A=F.accounts;
  const svc=F.services;
  let lastDay=null;
  const items=svc.map(s=>{ const d=s.start_date||''; const hd=d!==lastDay?`<div class="tpf-day">${d?esc(fdate(d)):'No date yet'}</div>`:''; lastDay=d; return hd+svcCard(s); }).join('');
  $id('tpfBody').innerHTML=`
  <div class="tpf-sum">
    <div><span>Client total</span><b>${money(T.sell)}</b></div>
    <div><span>Cost</span><b>${money(T.cost)}</b></div>
    <div><span>Margin</span><b style="color:${T.margin<0?'var(--red,#DC2626)':'inherit'}">${money(T.margin)}</b><span style="text-transform:none;letter-spacing:0">${T.margin_pct}%</span></div>
    <div><span>Commission</span><b>${money(T.commission)}</b></div>
    <div><span>Confirmed</span><b>${T.confirmed} / ${T.count}</b></div>
  </div>
  ${A.recorded?`<div class="tpf-note">💼 Trip Accounts: sales ${money(A.sales)} · profit ${money(A.profit)} (${A.margin_pct}%) · received ${money(A.received)} · <b>balance ${money(A.balance)}</b></div>`:''}
  ${F.share?linkBox():''}
  <div class="tpf-acts">
    <button class="btn btn-primary btn-sm" onclick="tpNew()">+ Add service</button>
    <label class="btn btn-secondary btn-sm" style="cursor:pointer">📎 Fill from file<input type="file" accept="image/*,application/pdf" style="display:none" onchange="tpReadFile(this.files[0]);this.value=''"></label>
    <button class="btn btn-secondary btn-sm" onclick="tpVouchers()" ${svc.some(s=>s.confirm_status==='confirmed')?'':'disabled title="Confirm a service first"'}>🎫 Vouchers</button>
    ${F.share?'':`<button class="btn btn-secondary btn-sm" onclick="tpShare()">🔗 Guest link</button>`}
  </div>
  ${svc.length?items:TK.state({icon:'🧳',title:'No services yet',text:'Add the flights, hotel, transfers and excursions of this trip — or drop in a ticket or hotel confirmation and they fill in.',action:{label:'+ Add service',fn:()=>tpNew()}})}`;
}
function payPill(p){
  const m={none:null, not_posted:p.due?[`Pay supplier by ${fdate(p.due)}`,p.overdue?'#FEE2E2':'#F1F5F9',p.overdue?'#991B1B':'#475569']:null,
    awaiting_approval:['Cost waiting for approval','#FEF3C7','#92400E'], line_cancelled:['Cost cancelled in accounts','#F1F5F9','#475569'],
    paid:['Supplier paid','#DCFCE7','#166534'], part_paid:[`Part paid · ${money(p.open)} left${p.due?' · due '+fdate(p.due):''}`,p.overdue?'#FEE2E2':'#FEF3C7',p.overdue?'#991B1B':'#92400E'],
    unpaid:[`Supplier unpaid${p.due?' · due '+fdate(p.due):''}`,p.overdue?'#FEE2E2':'#FEF3C7',p.overdue?'#991B1B':'#92400E']}[p.state];
  return m?`<span class="tpf-pill" style="background:${m[1]};color:${m[2]}">💳 ${esc(m[0])}</span>`:'';
}
function svcCard(s){
  const c=cDef(s.confirm_status), id=Number(s.id);
  const when=[s.start_time,s.end_date&&s.end_date!==s.start_date?'→ '+fdate(s.end_date)+(s.end_time?' '+s.end_time:''):(s.end_time?'→ '+s.end_time:'')].filter(Boolean).join(' ');
  const meta=[when,s.location,s.supplier_name?'🏢 '+s.supplier_name:'',s.ref?'# '+s.ref:''].filter(Boolean).map(esc).join(' · ');
  const posted=s.cost_line_id||s.sale_line_id;
  const canPost=(!s.cost_line_id&&Number(s.cost)>0&&F.can.post_cost)||(!s.sale_line_id&&Number(s.sell)>0&&F.can.post_sale);
  return `
  <div class="tpf-svc${s.confirm_status==='cancelled'?' cx':''}">
    <div class="tpf-ic">${tIcon(s.type)}</div>
    <div style="flex:1;min-width:0">
      <div class="tpf-t">${esc(s.title)}</div>
      ${meta?`<div class="tpf-m">${meta}</div>`:''}
      <div class="tpf-pills">
        <select class="tpf-pill" style="background:${c[2]};color:${c[3]}" onchange="tpSetConfirm(${id},this.value)" aria-label="Confirmation status">${TP_CONFIRM.map(([k,l])=>`<option value="${k}"${k===s.confirm_status?' selected':''}>${l}</option>`).join('')}</select>
        ${payPill(s.pay)}
        ${s.mode==='agent'?'<span class="tpf-pill" style="background:#F3E8FF;color:#6B21A8">Commission</span>':''}
        ${posted?'<span class="tpf-pill" style="background:var(--accent-soft);color:var(--accent-ink)">💼 In accounts</span>':''}
        ${s.guest_visible?'':'<span class="tpf-pill" style="background:#F1F5F9;color:#475569">Hidden from guest</span>'}
      </div>
      <div class="tpf-row">
        <button class="ta-ta" onclick="tpEditSvc(${id})">✏️ Edit</button>
        ${s.confirm_status==='confirmed'?`<button class="ta-ta" onclick="tpVouchers(${id})">🎫 Voucher</button>`:''}
        ${canPost?`<button class="ta-ta" onclick="tpPost(${id})" title="Add this price and cost to Trip Accounts">💼 ${s.cost_line_id?'Add price to accounts':s.sale_line_id?'Add cost to accounts':'Add to accounts'}</button>`:''}
        <button class="ta-ta" onclick="tpDel(${id})">🗑️</button>
      </div>
    </div>
    <div class="tpf-money">${Number(s.sell)?`<b>${money(s.sell)}</b>`:''}${Number(s.cost)?`<span style="color:var(--muted)">cost ${money(s.cost)}</span>`:''}</div>
  </div>`;
}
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
function drawForm(){
  const s=_edit, lockC=!!s.cost_line_id, lockS=!!s.sale_line_id;
  const v=k=>escAttr(s[k]??'');
  const field=(label,html,full)=>`<div class="form-group"${full?' style="grid-column:1/-1"':''}><label class="form-label">${label}</label>${html}</div>`;
  $id('tpfBody').innerHTML=`
  <div style="font-family:var(--disp);font-weight:700;margin-bottom:10px">${s.id?'Edit service':'Add service'}</div>
  <div class="tpf-grid">
    ${field('Type',`<select class="form-input" id="tpfType">${TP_TYPES.map(([k,i,l])=>`<option value="${k}"${k===s.type?' selected':''}>${i} ${l}</option>`).join('')}</select>`)}
    ${field('Status',`<select class="form-input" id="tpfConfirm">${TP_CONFIRM.map(([k,l])=>`<option value="${k}"${k===s.confirm_status?' selected':''}>${l}</option>`).join('')}</select>`)}
    ${field('Title',`<input class="form-input" id="tpfTitleIn" value="${v('title')}" placeholder="EK 501 DXB → COK · Rove Downtown · Airport → hotel">`,true)}
    ${field('Start date',`<input class="form-input" type="date" id="tpfSd" value="${v('start_date')}">`)}
    ${field('Start time',`<input class="form-input" type="time" id="tpfSt" value="${v('start_time')}">`)}
    ${field('End date',`<input class="form-input" type="date" id="tpfEd" value="${v('end_date')}">`)}
    ${field('End time',`<input class="form-input" type="time" id="tpfEt" value="${v('end_time')}">`)}
    ${field('Location / route',`<input class="form-input" id="tpfLoc" value="${v('location')}" placeholder="Dubai Airport T3 · Hotel lobby">`,true)}
    ${field('Supplier',`<input class="form-input" id="tpfSup" list="tpfSupList" value="${escAttr(s.supplier_name||'')}" placeholder="Airline, hotel or company"${lockC?' disabled':''}><datalist id="tpfSupList">${F.suppliers.map(x=>`<option value="${escAttr(x.name)}">`).join('')}</datalist>`)}
    ${field('Confirmation no.',`<input class="form-input" id="tpfRef" value="${v('ref')}" placeholder="PNR / booking no.">`)}
    ${field('Client price',`<input class="form-input" type="number" min="0" step="0.01" id="tpfSell" value="${v('sell')}"${lockS?' disabled':''}>`)}
    ${field('Cost',`<input class="form-input" type="number" min="0" step="0.01" id="tpfCost" value="${v('cost')}"${lockC?' disabled':''}>`)}
    ${field('Sold as',`<select class="form-input" id="tpfMode"${lockC||lockS?' disabled':''}><option value="principal"${s.mode!=='agent'?' selected':''}>Our own sale</option><option value="agent"${s.mode==='agent'?' selected':''}>On commission (we arrange it)</option></select>`)}
    ${field('Pay supplier by',`<input class="form-input" type="date" id="tpfDue" value="${v('supplier_due')}"${lockC?' disabled':''}>`)}
    ${field('Details (staff)',`<textarea class="form-input" id="tpfDet" rows="2" placeholder="Class, room type, meal plan, baggage, pickup point">${esc(s.details||'')}</textarea>`,true)}
    ${field('Note for the guest',`<textarea class="form-input" id="tpfGn" rows="2" placeholder="Shown on the guest link and voucher">${esc(s.guest_note||'')}</textarea>`,true)}
  </div>
  ${lockC||lockS?'<div class="tpf-note">💼 The money of this service is in Trip Accounts — change the price or cost there.</div>':''}
  <label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:6px 0 12px"><input type="checkbox" id="tpfGv"${s.guest_visible!==false&&s.guest_visible!==0?' checked':''}> Show on the guest link</label>
  <div style="display:flex;gap:8px;align-items:center">
    <button class="btn btn-primary" id="tpfSave" onclick="tpSaveSvc()">Save</button>
    <button class="btn btn-secondary" onclick="tpBack()">Cancel</button>
    <span class="save-msg" id="tpfMsg"></span>
  </div>`;
}
window.tpBack=function(){ _view='list'; _edit=null; draw(); };
function formBody(){
  const g=id=>$id(id)?.value??'';
  return {id:_edit.id||undefined, trip_id:_tripId, trip_row:tripRow(_tripId), type:g('tpfType'), confirm_status:g('tpfConfirm'), title:g('tpfTitleIn').trim(),
    start_date:g('tpfSd'), start_time:g('tpfSt'), end_date:g('tpfEd'), end_time:g('tpfEt'), location:g('tpfLoc').trim(), supplier_name:g('tpfSup').trim(),
    ref:g('tpfRef').trim(), sell:g('tpfSell'), cost:g('tpfCost'), mode:g('tpfMode'), supplier_due:g('tpfDue'), details:g('tpfDet'), guest_note:g('tpfGn'), guest_visible:$id('tpfGv').checked};
}
window.tpSaveSvc=async function(){
  const btn=$id('tpfSave'), msg=$id('tpfMsg'); btn.disabled=true; msg.textContent=''; msg.className='save-msg';
  try{ await post('/trip-file/service',formBody()); _view='list'; _edit=null; await tpLoad(); TK.toast('Saved'); }
  catch(e){ msg.textContent=e.message; msg.className='save-msg err'; btn.disabled=false; }
};
window.tpSetConfirm=async function(id,status){
  const s=F.services.find(x=>Number(x.id)===Number(id)); if(!s) return;
  try{ await post('/trip-file/service',{...s, confirm_status:status, guest_visible:!!s.guest_visible}); await tpLoad(); }
  catch(e){ TK.toast('Could not update: '+e.message); await tpLoad(); }
};
window.tpDel=async function(id){
  const s=F.services.find(x=>Number(x.id)===Number(id)); if(!s) return;
  if(!confirm(`Remove "${s.title}" from this trip?`)) return;
  try{ const r=await post('/trip-file/service/delete',{id}); if(r.message) alert(r.message); await tpLoad(); }
  catch(e){ TK.toast('Could not remove: '+e.message); }
};

/* ── 💼 add to Trip Accounts (its own route: roles, approvals and locks apply), then link here ── */
window.tpPost=async function(id){
  const s=F.services.find(x=>Number(x.id)===Number(id)); if(!s) return;
  const doCost=!s.cost_line_id&&Number(s.cost)>0&&F.can.post_cost, doSale=!s.sale_line_id&&Number(s.sell)>0&&F.can.post_sale;
  const parts=[doSale?`sale ${money(s.sell)}`:'',doCost?`cost ${money(s.cost)}${s.supplier_name?' to '+s.supplier_name:''}`:''].filter(Boolean).join(' and ');
  if(!parts||!confirm(`Add ${parts} to Trip Accounts for "${s.title}"?`)) return;
  if(doCost&&!s.supplier_id&&!s.supplier_name){ alert('Add the supplier on this service first.'); return; }
  const base={trip_id:_tripId, product:TP_PRODUCT[s.type]||'other', mode:s.mode==='agent'?'agent':'principal', description:`${tLabel(s.type)}: ${s.title}`.slice(0,200), ref:s.ref||''};
  const notes=[];
  try{
    if(doSale){ const r=await post('/travel-acc/lines',{...base, kind:'sale', amount:Number(s.sell)}); await post('/trip-file/service/link',{id, kind:'sale', line_id:r.id}); if(r.message) notes.push(r.message); }
    if(doCost){ const r=await post('/travel-acc/lines',{...base, kind:'cost', amount:Number(s.cost), supplier_id:s.supplier_id||undefined, supplier_name:s.supplier_id?undefined:s.supplier_name, due_date:s.supplier_due||''}); await post('/trip-file/service/link',{id, kind:'cost', line_id:r.id}); if(r.message) notes.push(r.message); }
    TK.toast(notes.length?notes.join(' '):'Added to Trip Accounts');
  }catch(e){ alert('Trip Accounts: '+e.message); }
  await tpLoad();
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
    <div><div class="tpf-t">${tIcon(x.type)} ${esc(x.title)}</div><div class="tpf-m">${[x.start_date?fdate(x.start_date)+(x.start_time?' '+x.start_time:''):'No date',x.location,x.supplier_name?'🏢 '+x.supplier_name:'',x.ref?'# '+x.ref:''].filter(Boolean).map(esc).join(' · ')}</div>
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
  let done=0;
  try{ for(const x of pick){ const {_on,...s}=x; await post('/trip-file/service',{...s, trip_id:_tripId, trip_row:tripRow(_tripId), guest_visible:true}); done++; msg.textContent=`${done} / ${pick.length}`; } }
  catch(e){ alert(`Added ${done} of ${pick.length}. ${e.message}`); }
  _view='list'; _read=[]; await tpLoad(); if(done) TK.toast(`${done} service${done>1?'s':''} added`);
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
