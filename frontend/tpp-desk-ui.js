/* ══════════════════════════════════════════════════════════════════════════════════════════════
   🧭 DEPARTURE DESK — one departure (Trip ID) managed on its own, inside Travel Packages Pro →
   💺 Departures & Bookings (packages-pro-ui.js). Worker: /packages-pro/departure,
   /packages-pro/passengers, /packages-pro/payments, /packages-pro/invoice, /packages-pro/receipt/send,
   /packages-pro/departure/export (packages-pro-routes.js + tpp-desk.js).
   - totals for the departure: package value, advance collected, total paid, pending balance;
   - every booking (Booking ID) with its passengers (add / edit / remove), payment history,
     + payment (receipt link, sent on WhatsApp with consent), invoice (share link / WhatsApp);
   - Excel: passenger list and passenger-wise payment report (umrah-ops-xlsx.js writer).
   Uses packages-pro-ui.js's tppApi, tppMoney, tppMgr, tppF, _tpp and travel-agency.html's $id, esc, escAttr.
   ══════════════════════════════════════════════════════════════════════════════════════════════ */
const _tdk={aid:0, d:null, open:{}, cur:''};
// Money in the departure's own currency (its bookings'), else the account's.
const tdkM=v=>`${_tdk.cur?_tdk.cur+' ':''}${fmtMoney(v)}`;
const TDK_GENDERS=[['','—'],['male','Male'],['female','Female'],['other','Other']];
const TDK_ROOMS=['','single','twin','double','triple','quad','family','sharing'];
const tdkToday=()=>{ const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
const tdkWa=(phone,text)=>`https://wa.me/${String(phone||'').replace(/\D/g,'')}?text=${encodeURIComponent(text||'')}`;

async function tppDepartureView(aid,keepOpen){
  const box=$id('tppBkPanel'); if(!box) return;
  if(!keepOpen) _tdk.open={};
  _tdk.aid=aid;
  if(!_tdk.d||_tdk.d.departure?.id!==aid) box.innerHTML='<div class="card"><div class="s-note">Loading departure…</div></div>';
  let d;
  try{ d=await tppApi('/packages-pro/departure?id='+aid); }
  catch(e){ box.innerHTML=`<div class="card" style="color:var(--red)">${esc(e.message)}</div>`; return; }
  _tdk.d=d;
  _tdk.cur=d.bookings.find(b=>b.currency)?.currency||d.currency||(typeof tppCur==='function'?tppCur():'');
  const a=d.departure, t=d.totals;
  const tile=(l,v,col='')=>`<div style="flex:1;min-width:130px;background:var(--bg);border-radius:10px;padding:10px 12px"><div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em">${l}</div><div style="font-size:18px;font-weight:700;${col?'color:'+col:''}">${v}</div></div>`;
  const rows=d.bookings.map(b=>{
    const m=b.money, open=_tdk.open[b.id]||'';
    const st=b.status==='confirmed'?'green':b.status==='cancelled'?'red':'gray';
    return `<tr id="tdkRow_${b.id}">
      <td><b>${esc(b.ref)}</b>${b.invoice_no?`<div style="font-size:11px;color:var(--muted)">${esc(b.invoice_no)}</div>`:''}</td>
      <td>${esc(b.name)}<div style="font-size:11.5px;color:var(--muted)">${esc(b.phone||'')}${b.wa_consent?' · 💬':''}</div>${tdkLinks(b)}</td>
      <td>${b.pax}<div style="font-size:11px;color:var(--muted)">${b.passengers.length} named</div></td>
      <td>${esc(tdkM(m.total))}</td><td>${esc(tdkM(m.paid))}${m.advance?`<div style="font-size:11px;color:var(--muted)">adv ${esc(tdkM(m.advance))}</div>`:''}</td>
      <td><b style="color:${m.balance>0?'#B45309':'#047857'}">${esc(tdkM(m.balance))}</b></td>
      <td>${m.next?`${esc(tdkM(m.next.amount))}${m.next.due_on?`<div style="font-size:11px;color:${m.next.overdue?'var(--red)':'var(--muted)'}">${m.next.overdue?'overdue · ':''}${esc(m.next.due_on)}</div>`:''}`:'<span class="badge green">paid</span>'}</td>
      <td><span class="badge ${st}">${esc(b.status)}</span></td>
      <td class="row-actions">
        <button class="btn-ghost" onclick="tdkToggle(${b.id},'pax')">👥 Passengers</button>
        ${b.status!=='cancelled'&&m.balance>0?`<button class="btn-ghost" onclick="tdkToggle(${b.id},'pay')">+ Payment</button>`:''}
        <button class="btn-ghost" onclick="tdkToggle(${b.id},'hist')">History</button>
        <button class="btn-ghost" onclick="tdkToggle(${b.id},'inv')">Invoice</button>
        ${tppMgr()&&b.status==='confirmed'?`<button class="icon-btn danger" onclick="tppCancel(${b.id},${aid})">Cancel</button>`:''}
      </td></tr>${open?`<tr><td colspan="9" style="background:var(--bg)"><div id="tdkPanel_${b.id}">${tdkPanel(b,open)}</div></td></tr>`:''}`;
  }).join('');
  box.innerHTML=`<div class="card">
    <div class="card-title-row"><div class="card-title">🧭 <span style="font-family:monospace">${esc(a.trip_code||'')}</span> · ${esc(a.package_name)} · ${esc(a.depart_date)}${a.return_date?` → ${esc(a.return_date)}`:''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${a.status==='open'?`<button class="save-btn" onclick="tppBookForm(${aid})">+ Booking</button>`:''}
        <button class="save-btn sec" onclick="tdkExport(${aid},'passengers')">⬇ Passenger list (Excel)</button>
        <button class="save-btn sec" onclick="tdkExport(${aid},'payments')">⬇ Payment report (Excel)</button>
        ${tppF('broadcast')?`<button class="save-btn sec" onclick="tppBroadcastForm(${aid})">📣 Message the group</button>`:''}
      </div></div>
    <div class="s-note">Seats <b>${a.seats_left}</b> left of ${a.seats_total}${a.price_adult?` · price ${esc(tdkM(a.price_adult))} / adult`:''}${a.boarding_point?` · boarding ${esc(a.boarding_point)}`:''}${a.hotel?` · ${esc(a.hotel)}`:''}${a.airline?` · ${esc(a.airline)}`:''}</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin:10px 0 14px">
      ${tile('Package value',esc(tdkM(t.package_value)))}${tile('Advance collected',esc(tdkM(t.advance_collected)))}
      ${tile('Total paid',esc(tdkM(t.total_paid)),'#047857')}${tile('Pending balance',esc(tdkM(t.pending)),t.pending>0?'#B45309':'')}
      ${tile('Bookings · pax',`${t.bookings} · ${t.pax}`)}
    </div>
    <div id="tppBcForm"></div>
    ${d.bookings.length?`<div class="tbl-wrap"><table><thead><tr><th>Booking ID</th><th>Customer</th><th>Pax</th><th>Total</th><th>Paid</th><th>Balance</th><th>Next due</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
      :'<div class="empty-state" style="padding:20px">No bookings on this departure yet — add one with “+ Booking”.</div>'}
    <div id="tppTaskBox"></div></div>`;
  for(const [bid,what] of Object.entries(_tdk.open)) if(what==='inv') tdkInvoice(Number(bid));
}
function tdkToggle(bid,what){ _tdk.open[bid]=_tdk.open[bid]===what?'':what; tppDepartureView(_tdk.aid,true); }
function tdkPanel(b,what){
  if(what==='pax') return tdkPaxPanel(b);
  if(what==='pay') return tdkPayPanel(b);
  if(what==='hist') return tdkHistPanel(b);
  if(what==='inv') return `<div id="tdkInv_${b.id}" class="s-note">Preparing the invoice…</div>`;
  return '';
}

/* 👥 passengers */
function tdkPaxFields(p={},pre){
  const f=(k,l,type='text',extra='')=>`<div><label class="s-lbl">${l}</label><input class="s-input" id="${pre}${k}" type="${type}" value="${escAttr(p[k]??'')}" ${extra}></div>`;
  return `<div class="modal-grid">${f('name','Name')}${f('phone','Mobile')}${f('age','Age','number','min="0" max="120"')}
    <div><label class="s-lbl">Gender</label><select class="s-input" id="${pre}gender">${TDK_GENDERS.map(([v,l])=>`<option value="${v}" ${p.gender===v?'selected':''}>${l}</option>`).join('')}</select></div>
    ${f('travel_from','Travel from','date')}${f('travel_to','Travel to','date')}${f('boarding_point','Boarding point')}
    <div><label class="s-lbl">Room sharing</label><input class="s-input" id="${pre}room_sharing" list="tdkRooms" value="${escAttr(p.room_sharing||'')}" placeholder="twin / triple / with …"></div>
    ${f('notes','Notes')}</div><datalist id="tdkRooms">${TDK_ROOMS.filter(Boolean).map(r=>`<option value="${r}">`).join('')}</datalist>`;
}
const tdkPaxRead=pre=>Object.fromEntries(['name','phone','age','gender','travel_from','travel_to','boarding_point','room_sharing','notes'].map(k=>[k,$id(pre+k)?.value??'']));
/* Links a booking keeps to the rest of the CRM: its lead, its Trip Accounts trip, and (per passenger) the traveller profile. */
function tdkOpen(type,extra){ try{ window.parent.postMessage({type,...extra},location.origin); }catch(e){} }
function tdkLinks(b){
  const out=[];
  if(Number(b.lead_id)>0) out.push(`<a href="#" onclick="tdkOpen('ta:openLead',{leadId:${Number(b.lead_id)}});return false">💬 Lead</a>`);
  if(Number(b.trip_id)>0) out.push(`<a href="#" onclick="tdkOpen('ta:navigate',{page:'tvaccounts',trip:${Number(b.trip_id)}});return false">💼 Accounts</a>`);
  const le=b.link_errors||{}, errs=Object.entries(le).filter(([,v])=>v).map(([k,v])=>`${k}: ${v}`);
  if(errs.length) out.push(`<span title="${esc(errs.join('\n'))}" style="color:#B45309">⚠ not linked: ${esc(Object.keys(le).filter(k=>le[k]).join(', '))}</span>`);
  return out.length?`<div class="tdk-links" style="font-size:11.5px;display:flex;gap:8px;flex-wrap:wrap;margin-top:2px">${out.join('')}</div>`:'';
}
function tdkPaxPanel(b){
  const a=_tdk.d.departure;
  const list=b.passengers.map((p,i)=>`<tr><td>${i+1}</td><td><b>${esc(p.name)}</b></td><td>${esc(p.phone||'')}</td><td>${p.age??''}</td><td>${esc(p.gender||'')}</td>
    <td>${esc(p.travel_from||a.depart_date||'')}${(p.travel_to||a.return_date)?` → ${esc(p.travel_to||a.return_date)}`:''}</td><td>${esc(p.boarding_point||a.boarding_point||'')}</td><td>${esc(p.room_sharing||'')}</td>
    <td class="row-actions">${p.profile_id?`<button class="btn-ghost" title="Open traveller profile" onclick="tdkOpen('ta:openProfile',{profileId:${Number(p.profile_id)}})">👤 Profile</button>`:''}<button class="btn-ghost" onclick="tdkPaxEdit(${b.id},${p.id})">Edit</button><button class="icon-btn danger" onclick="tdkPaxRemove(${p.id})">Remove</button></td></tr>`).join('');
  return `<div style="padding:6px 2px">
    ${b.passengers.length?`<div class="tbl-wrap"><table><thead><tr><th>#</th><th>Name</th><th>Mobile</th><th>Age</th><th>Gender</th><th>Travel dates</th><th>Boarding</th><th>Room</th><th></th></tr></thead><tbody>${list}</tbody></table></div>`:'<div class="s-note">No passengers named on this booking yet.</div>'}
    <div id="tdkPaxForm_${b.id}">${b.status!=='cancelled'?`<button class="save-btn sec" style="margin-top:8px" onclick="tdkPaxEdit(${b.id},0)">+ Add passenger</button>`:''}</div></div>`;
}
function tdkPaxEdit(bid,pid){
  const b=_tdk.d.bookings.find(x=>x.id===bid); const p=pid?b.passengers.find(x=>x.id===pid):{boarding_point:_tdk.d.departure.boarding_point||''};
  $id('tdkPaxForm_'+bid).innerHTML=`<div class="card" style="margin-top:10px">${pid?'':`<div class="s-note">${b.passengers.length>=b.pax?'This booking has no free seat — adding a passenger takes one more seat from the departure.':`${b.pax-b.passengers.length} seat(s) on this booking still unnamed.`}</div>`}
    ${tdkPaxFields(p||{},'tdkP_')}<div style="display:flex;gap:8px;align-items:center"><button class="save-btn" onclick="tdkPaxSave(${bid},${pid||0})">${pid?'Save passenger':'Add passenger'}</button><button class="save-btn sec" onclick="tppDepartureView(${_tdk.aid},true)">Cancel</button><span class="save-msg" id="tdkPaxMsg"></span></div></div>`;
}
async function tdkPaxSave(bid,pid){
  const body=tdkPaxRead('tdkP_');
  try{
    if(pid) await tppApi('/packages-pro/passengers',{method:'PATCH',body:JSON.stringify({id:pid,...body})});
    else await tppApi('/packages-pro/passengers',{method:'POST',body:JSON.stringify({booking_id:bid,...body})});
    tppDepartureView(_tdk.aid,true);
  }catch(e){ tppMsg('tdkPaxMsg',e.message,true); }
}
async function tdkPaxRemove(pid){
  if(!confirm('Remove this passenger from the trip?')) return;
  const release=confirm('Give their seat back to the departure?\n\nOK = free the seat · Cancel = keep the seat on this booking');
  try{ await tppApi('/packages-pro/passengers',{method:'DELETE',body:JSON.stringify({id:pid,release_seat:release})}); tppDepartureView(_tdk.aid,true); }
  catch(e){ alert(e.message); }
}

/* 💰 payments */
function tdkPayPanel(b){
  const m=b.money, methods=_tdk.d.methods||['Cash','Bank transfer','UPI','Card'];
  return `<div class="card" style="margin:6px 0"><div class="s-note">Balance <b>${esc(tdkM(m.balance))}</b>${m.next?` · next: ${esc(m.next.label)} ${esc(tdkM(m.next.amount))}${m.next.due_on?' by '+esc(m.next.due_on):''}`:''}</div>
    <div class="modal-grid">
      <div><label class="s-lbl">Amount received</label><input class="s-input" id="tdkPay_amount" type="number" min="0" step="0.01" value="${escAttr(m.next?m.next.amount:m.balance)}"></div>
      <div><label class="s-lbl">Method</label><select class="s-input" id="tdkPay_method">${methods.map(x=>`<option>${esc(x)}</option>`).join('')}</select></div>
      <div><label class="s-lbl">Payment date</label><input class="s-input" id="tdkPay_paid_on" type="date" value="${tdkToday()}"></div>
      <div><label class="s-lbl">Reference (txn / cheque no.)</label><input class="s-input" id="tdkPay_ref"></div>
      <div><label class="s-lbl">Note</label><input class="s-input" id="tdkPay_note"></div>
    </div>
    <label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:4px 0"><input type="checkbox" id="tdkPay_send" ${b.wa_consent?'checked':''}> Send the receipt to ${esc(b.phone||'the customer')} on WhatsApp</label>
    <div style="display:flex;gap:8px;align-items:center"><button class="save-btn" id="tdkPayBtn" onclick="tdkPaySave(${b.id})">Save payment</button><span class="save-msg" id="tdkPayMsg"></span></div>
    <div id="tdkPayOut"></div></div>`;
}
async function tdkPaySave(bid){
  const g=k=>$id('tdkPay_'+k)?.value??'', btn=$id('tdkPayBtn'); btn.disabled=true;
  const b=_tdk.d.bookings.find(x=>x.id===bid);
  const send=!!$id('tdkPay_send')?.checked;
  try{
    const r=await tppApi('/packages-pro/payments',{method:'POST',body:JSON.stringify({booking_id:bid,amount:g('amount'),method:g('method'),paid_on:g('paid_on'),ref:g('ref'),note:g('note'),send,consent:send})});
    _tdk.open[bid]='hist';
    await tppDepartureView(_tdk.aid,true);
    const w=r.whatsapp, note=!send?'':w?.sent?' · receipt sent on WhatsApp':` · WhatsApp: ${esc(w?.error||w?.skipped||'not sent')}`;
    const host=$id('tdkPanel_'+bid);
    if(host) host.insertAdjacentHTML('afterbegin',`<div class="s-note" style="color:#047857">✓ ${esc(r.payment.receipt_no)} saved (${esc(r.payment.kind)})${note} · <a href="${escAttr(r.receipt_url)}" target="_blank" rel="noopener">Open receipt</a>${!w?.sent&&b?.phone?` · <a href="#" onclick="tdkShareReceipt(${r.payment.id});return false">Share on WhatsApp</a>`:''}</div>`);
  }catch(e){ btn.disabled=false; tppMsg('tdkPayMsg',e.message,true); }
}
function tdkHistPanel(b){
  const pays=(_tdk.d.payments||[]).filter(p=>p.booking_id===b.id);
  const KIND={advance:'Advance',instalment:'Instalment',final:'Final',full:'Full'};
  return pays.length?`<div class="tbl-wrap"><table><thead><tr><th>Receipt</th><th>Date</th><th>Type</th><th>Method</th><th>Amount</th><th></th></tr></thead><tbody>${pays.map(p=>`<tr style="${p.status==='void'?'opacity:.55;text-decoration:line-through':''}">
      <td>${esc(p.receipt_no)}</td><td>${esc(p.paid_on)}</td><td>${esc(KIND[p.kind]||p.kind||'')}</td><td>${esc(p.method||'')}${p.ref?`<div style="font-size:11px;color:var(--muted)">${esc(p.ref)}</div>`:''}</td><td>${esc(tdkM(p.amount))}</td>
      <td class="row-actions">${p.status==='void'?'<span class="badge gray">cancelled</span>':`<button class="btn-ghost" onclick="tdkShareReceipt(${p.id},true)">Receipt</button><button class="btn-ghost" onclick="tdkShareReceipt(${p.id})">Share</button>${tppMgr()?`<button class="icon-btn danger" onclick="tdkVoid(${p.id})">Cancel</button>`:''}`}</td></tr>`).join('')}</tbody></table></div>
    <div class="s-note">Total paid <b>${esc(tdkM(b.money.paid))}</b> of ${esc(tdkM(b.money.total))} · balance <b>${esc(tdkM(b.money.balance))}</b></div>`
    :`<div class="s-note">No payments recorded yet${b.money.paid?` (${esc(tdkM(b.money.paid))} was recorded before the payment ledger)`:''}.</div>`;
}
async function tdkShareReceipt(pid,openOnly){
  try{
    const r=await tppApi('/packages-pro/receipt/send',{method:'POST',body:JSON.stringify({payment_id:pid})});
    if(openOnly){ window.open(r.receipt_url,'_blank','noopener'); return; }
    if(confirm('Send this receipt from the business WhatsApp number?\n\nOK = send now · Cancel = open WhatsApp on this device')){
      const s=await tppApi('/packages-pro/receipt/send',{method:'POST',body:JSON.stringify({payment_id:pid,send:true})});
      if(s.whatsapp?.sent) alert('Receipt sent ✓'); else window.open(tdkWa(r.phone,r.text),'_blank','noopener');
    }else window.open(tdkWa(r.phone,r.text),'_blank','noopener');
  }catch(e){ alert(e.message); }
}
async function tdkVoid(pid){
  const reason=prompt('Cancel this payment? It stays on the ledger as cancelled and the balance goes back up.\n\nReason:'); if(reason===null) return;
  try{ await tppApi('/packages-pro/payments',{method:'DELETE',body:JSON.stringify({id:pid,reason})}); tppDepartureView(_tdk.aid,true); }catch(e){ alert(e.message); }
}

/* 📄 invoice */
async function tdkInvoice(bid){
  const host=$id('tdkInv_'+bid); if(!host) return;
  try{
    const r=await tppApi('/packages-pro/invoice',{method:'POST',body:JSON.stringify({booking_id:bid})});
    host.outerHTML=`<div class="card" style="margin:6px 0"><div><b>${esc(r.invoice_no)}</b> · always shows the latest payments and balance.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <a class="save-btn sec" href="${escAttr(r.invoice_url)}" target="_blank" rel="noopener">Open / print</a>
        <button class="save-btn sec" onclick="navigator.clipboard.writeText('${escAttr(r.invoice_url)}').then(()=>tppMsg('tdkInvMsg_${bid}','✓ Link copied'))">Copy link</button>
        <button class="save-btn" onclick="tdkInvoiceSend(${bid})">Send on WhatsApp</button>
        <a class="save-btn sec" href="${escAttr(tdkWa(r.phone,r.text))}" target="_blank" rel="noopener">Share from this device</a>
        <span class="save-msg" id="tdkInvMsg_${bid}"></span></div></div>`;
  }catch(e){ host.textContent=e.message; host.style.color='var(--red)'; }
}
async function tdkInvoiceSend(bid){
  try{ const r=await tppApi('/packages-pro/invoice',{method:'POST',body:JSON.stringify({booking_id:bid,send:true})});
    tppMsg('tdkInvMsg_'+bid,r.whatsapp?.sent?'✓ Sent on WhatsApp':`Not sent: ${r.whatsapp?.error||r.whatsapp?.skipped||'unknown'} — use “Share from this device”`,!r.whatsapp?.sent); }
  catch(e){ tppMsg('tdkInvMsg_'+bid,e.message,true); }
}

/* ⬇ Excel */
async function tdkExport(aid,kind){
  try{
    const r=await tppApi(`/packages-pro/departure/export?id=${aid}&kind=${kind}`);
    if(!r.rows.length) return alert('Nothing to export yet.');
    if(typeof uoXlsx==='undefined') return alert('The Excel writer did not load — refresh the page and try again.');
    const cols=r.columns.map(c=>c.label), rows=r.rows.map(x=>r.columns.map(c=>x[c.key]??''));
    const blob=new Blob([uoXlsx.build(r.sheet,r.title,cols,rows)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=`${r.title.replace(/[\\/:*?"<>|]+/g,' ').trim()}.xlsx`;
    document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },1000);
  }catch(e){ alert(e.message); }
}

/* 📝 booking form: passengers + advance (called by packages-pro-ui.js tppBookForm) */
function tdkBookExtras(a){
  return `<div class="sec-hd">Passengers <span style="font-weight:400;color:var(--muted)">(optional — more names than the head-count above adds adults)</span></div>
    <div id="tdkBkPax"></div><button class="save-btn sec" type="button" onclick="tdkBkAddPax()">+ Passenger</button>
    <div class="sec-hd" style="margin-top:12px">Advance received now</div>
    <div class="modal-grid">
      <div><label class="s-lbl">Advance amount</label><input class="s-input" id="tppB_advance" type="number" min="0" step="0.01" placeholder="0"></div>
      <div><label class="s-lbl">Method</label><select class="s-input" id="tppB_advance_method">${['Cash','Bank transfer','UPI','Card','Cheque','Online link','Other'].map(x=>`<option>${x}</option>`).join('')}</select></div>
      <div><label class="s-lbl">Reference</label><input class="s-input" id="tppB_advance_ref"></div>
    </div>`;
}
let _tdkBkN=0;
function tdkBkAddPax(){
  const host=$id('tdkBkPax'); if(!host) return;
  const n=++_tdkBkN, a=_tdk.d?.departure||{};
  host.insertAdjacentHTML('beforeend',`<div class="card" id="tdkBkP_${n}" style="background:var(--bg);margin-bottom:8px;padding:10px">${tdkPaxFields({boarding_point:a.boarding_point||''},`tdkB${n}_`)}<button class="icon-btn danger" type="button" onclick="$id('tdkBkP_${n}').remove()">Remove</button></div>`);
}
function tdkBookPassengers(){
  return [...document.querySelectorAll('#tdkBkPax > [id^="tdkBkP_"]')].map(el=>tdkPaxRead(`tdkB${el.id.slice(7)}_`)).filter(p=>p.name.trim());
}

/* ✅ Converted quotation (travel-agency.html taConvertToDeparture): once 💺 Departures is on screen,
   open the booking form for the chosen departure, filled from the trip. */
function tdkApplyPendingBook(){
  const p=_tpp.cache.pendingBook; if(!p||_tpp.sub!=='departures'||!$id('tppBkPanel')) return;
  _tpp.cache.pendingBook=null;
  tppBookForm(p.aid);
  const b=p.trip||{}, set=(k,v)=>{ const el=$id('tppB_'+k); if(el&&v!==undefined&&v!==null&&v!=='') el.value=v; };
  set('name',b.client_name); set('phone',b.client_phone);
  const ad=parseInt(b.adults), ch=parseInt(b.children);
  if(ad||ch){ set('adults',ad||0); set('children',ch||0); } else set('adults',parseInt(b.pax)||1);
  if(parseFloat(b.sell_price)>0) set('total',b.sell_price);
  if(parseFloat(b.deposit)>0) set('advance',b.deposit);
  const t=document.querySelector('#tppBkPanel .card-title'); if(t) t.insertAdjacentHTML('beforeend',` <span class="badge yellow">from quotation #${esc(String(b.Id||''))}</span>`);
}
