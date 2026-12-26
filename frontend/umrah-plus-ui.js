/* ── 🕌 Umrah & Visa Ops — policies, documents, rooms, trip day, customer link, insights, cash-up ─────
   Loaded by umrah-ops.html; uses its helpers (api, esc, money, openModal, S…). Server: umrah-plus-routes.js. */
const PL={vsel:new Set(), rb:null, td:null, cash:''};
const plusCfg=()=>S.cfg.plus||{doc_types:[],cancel_policy:[],checkin_points:[]};
const plusTrip=()=>S.plusTrip&&S.plusTrip.departure_id===S.depId?S.plusTrip:null;
async function plusLoadTrip(depId){ try{ S.plusTrip={...(await api('GET','/umrah-ops/plus/trip?departure_id='+depId)),departure_id:depId}; }catch(e){ S.plusTrip=null; } }

/* ── payment rules ── */
function plusRulePill(bk){
  const r=plusTrip()?.rules?.[bk.id]; if(!r||bk.status==='cancelled') return '';
  if(r.status==='deposit_overdue') return `<div><span class="pill r">Deposit ${esc(money(r.deposit))} overdue</span></div>`;
  if(r.status==='deposit_due') return `<div class="muted">Deposit ${esc(money(r.deposit))} by ${esc(fdt(r.deposit_due_at))}</div>`;
  if(r.status==='full_overdue') return `<div><span class="pill r">Full payment overdue</span></div>`;
  if(r.status==='full_due') return `<div class="muted">Pay in full by ${esc(fdate(r.full_due))}</div>`;
  return '';
}
function plusReleaseBtn(list){
  const t=plusTrip(); if(!t||!S.can.price_override) return '';
  const n=list.filter(b=>b.status==='confirmed'&&t.rules[b.id]?.status==='deposit_overdue').length;
  return n?`<button class="btn sm d" onclick="plusRelease()">Release ${n} seat${n>1?'s':''} without deposit</button>`:'';
}
async function plusRelease(){
  if(!confirm('Move confirmed bookings whose deposit is overdue to the waiting list? Their seats become free.')) return;
  try{ const r=await api('POST','/umrah-ops/plus/release',{departure_id:S.depId}); toast(r.released.length?`Released: ${r.released.join(', ')}`:'Nothing to release'); render(); }catch(e){ toast(e.message,5000); }
}

/* ── cancellation policy → refund form ── */
function plusCancelCalc(daysBefore,received,visa){
  const tiers=[...plusCfg().cancel_policy].sort((a,b)=>b.days-a.days), d=Math.max(0,daysBefore);
  const t=tiers.find(x=>d>=x.days)||tiers[tiers.length-1]||{days:0,pct:100,visa:true};
  const v=t.visa?Math.min(received,visa):0, ded=Math.round(Math.min(received,v+(received-v)*t.pct/100)*100)/100;
  return {deduction:ded, label:`Cancellation policy: ${d} days before departure → ${t.pct}%${v?` + visa fee`:''}`};
}
function plusRefund(bkId,net,visaAmount,departDate){
  const days=Math.round((new Date(departDate+'T00:00:00Z')-new Date(today()+'T00:00:00Z'))/864e5);
  const c=plusCancelCalc(days,net,visaAmount||0);
  refundForm('booking',bkId,net,c.deduction,'Cancelled');
  setTimeout(()=>{ const r=document.querySelector('#rfF [name=deduction_reason]'); if(r) r.value=c.label; },0);
}

/* ── documents and guardian checks ── */
function plusDocChips(p,bkId,live){
  const types=plusCfg().doc_types||[]; if(!types.length) return '';
  const d=p.docs||{};
  return `<div class="row" style="gap:4px;margin-top:4px">${types.map(t=>`<button class="pill ${d[t]?'g':'m'}" style="border:0;cursor:${live?'pointer':'default'}" title="${d[t]?'Received '+esc(fdt(d[t].at))+' · '+esc(d[t].by):'Not received'}"${live?` onclick="plusDoc(${p.id},'${esc(t)}',${!d[t]},${bkId})"`:''}>${d[t]?'✓':'○'} ${esc(t)}</button>`).join('')}</div>`;
}
async function plusDoc(pid,doc,on,bkId){ try{ await api('POST','/umrah-ops/plus/docs',{passenger_id:pid,doc,on}); await plusLoadTrip(S.depId); openBooking(bkId); }catch(e){ toast(e.message); } }
function plusGuardian(pid){ const g=plusTrip()?.guardian?.[pid]; return g?`<div class="issues">⚠️ ${esc(g)}</div>`:''; }
function plusSummaryBoxes(box){
  const t=plusTrip(); if(!t) return '';
  const g=Object.keys(t.guardian||{}).length, done=t.docs_total-t.docs_missing;
  return box('Documents',`${done} / ${t.docs_total}`,`${t.docs_missing} missing${g?`<br><span style="color:var(--red)">⚠️ ${g} minor${g>1?'s':''} without an adult</span>`:''}`)
    +(t.feedback?.count?box('Feedback',`★ ${t.feedback.avg.overall??'—'}`,`${t.feedback.count} response${t.feedback.count>1?'s':''}`):'');
}

/* ── customer link, travel pack, WhatsApp requests ── */
async function plusLink(bkId){ const r=await api('POST','/umrah-ops/plus/share',{booking_id:bkId}); return r.url||new URL('umrah-trip.html?t='+r.token,location.href).href; }
async function plusShare(bkId,how){
  try{ const url=await plusLink(bkId), bk=S.dep.bookings.find(b=>b.id===bkId)||{}, d=S.dep.departure;
    if(how==='copy'){ await navigator.clipboard?.writeText(url).catch(()=>{}); prompt('Customer link (copied):',url); return; }
    const ph=waNum(bk.main_phone); if(!ph) return toast('This booking has no valid mobile number.');
    const msg=how==='feedback'?`Assalamu alaikum ${bk.main_name||''}, we hope your ${d.package} Umrah was blessed. Please take a minute to rate your trip — it helps us serve you better: ${url}`
      :how==='docs'?`Assalamu alaikum ${bk.main_name||''}, for your ${d.package} trip on ${fdate(d.depart_date)} we still need: ${plusMissingText(bkId)}. Please send them on WhatsApp. You can check your booking here: ${url}`
      :`Assalamu alaikum ${bk.main_name||''}, here are your ${d.package} trip details for ${fdate(d.depart_date)} — itinerary, payment and visa status, and your travel checklist: ${url}`;
    window.open(`https://wa.me/${ph}?text=${encodeURIComponent(msg)}`,'_blank');
  }catch(e){ toast(e.message); }
}
function plusMissingText(bkId){
  const bk=S.dep.bookings.find(b=>b.id===bkId), m=plusTrip()?.docs||{};
  return (bk?.passengers||[]).filter(p=>m[p.id]).map(p=>`${p.full_name}: ${m[p.id].join(', ')}`).join('; ')||'—';
}
async function plusPack(bkId){
  const r=await api('GET','/umrah-ops/booking?id='+bkId), bk=r.booking, d=S.dep?.departure||r.departure, ps=r.passengers.filter(p=>p.status!=='cancelled');
  let url=''; try{ url=await plusLink(bkId); }catch(e){}
  const row=(l,v)=>v?`<tr><th style="text-align:left;width:34%">${esc(l)}</th><td>${v}</td></tr>`:'';
  printDoc(`Travel pack ${bk.ref}`,`<h2 style="margin:0">Your ${esc(d.package)} Umrah</h2><p>${esc(bk.main_name||'')} · Booking ${esc(bk.ref)}</p>
    <table>${row('Departure',`${esc(fdate(d.depart_date))}${d.depart_time?' at '+esc(d.depart_time):''}`)}${row('Report at',`${esc(d.report_time||'')} ${esc(d.pickup||'')}`)}${row('Return',esc(fdate(d.return_date)))}
    ${row('Makkah hotel',`${esc(d.makkah_hotel||'')}${d.makkah_nights?` · ${d.makkah_nights} nights`:''}`)}${row('Madinah hotel',`${esc(d.madinah_hotel||'')}${d.madinah_nights?` · ${d.madinah_nights} nights`:''}`)}
    ${row('Bus',esc(r.bus?.label||''))}${row('Ameer',`${esc(d.ameer_name||'')} ${esc(d.ameer_phone||'')}`)}${row('Guide',`${esc(d.guide_name||'')} ${esc(d.guide_phone||'')}`)}
    ${row('Payment',`Total ${esc(money(r.pay.total))} · paid ${esc(money(r.pay.net))} · balance ${esc(money(r.pay.balance))}`)}</table>
    <h3>Travellers</h3><table><thead><tr><th>Name</th><th>Seat</th><th>Room</th><th>Visa</th></tr></thead><tbody>${ps.map(p=>{ const v=r.visas.find(x=>x.passenger_id===p.id&&!['cancelled'].includes(x.visa_status)); return `<tr><td>${esc(p.full_name)}</td><td>${esc(p.seat_no||'')}</td><td>${esc(p.room||'')}</td><td>${p.visa_need==='required'?esc(cap(v?.visa_status||'pending'))+(v?.visa_number?' · '+esc(v.visa_number):''):esc(cap(p.visa_need))}</td></tr>`; }).join('')}</tbody></table>
    <h3>Before you travel</h3><ul>${String(plusCfg().pack_notes||'').split('\n').filter(Boolean).map(l=>`<li>${esc(l)}</li>`).join('')}</ul>${url?`<p>Your booking online: ${esc(url)}</p>`:''}`);
}
function plusPopupButtons(bk,live){
  if(!plusTrip()) return '';
  const started=today()>=(S.dep?.departure?.depart_date||'9999');
  return `<button class="btn" onclick="plusShare(${bk.id},'send')" title="Send the customer their private trip page">🔗 Send customer link</button><button class="btn" onclick="plusShare(${bk.id},'copy')">Copy link</button>
    <button class="btn" onclick="plusPack(${bk.id})">🧳 Travel pack</button>
    ${live&&(bk.passengers||S.dep.bookings.find(b=>b.id===bk.id)?.passengers||[]).some(p=>plusTrip().docs[p.id])?`<button class="btn" onclick="plusShare(${bk.id},'docs')">📄 Request documents</button>`:''}
    ${started?`<button class="btn" onclick="plusShare(${bk.id},'feedback')">⭐ Ask for feedback</button>`:''}`;
}
function plusFeedbackCard(){
  const f=plusTrip()?.feedback; if(!f?.count) return '';
  const st=v=>v?'★'.repeat(Math.round(v))+'☆'.repeat(5-Math.round(v)):'—';
  return `<div class="card" id="tripFeedback"><h3 style="margin-top:0">⭐ Customer feedback <span class="muted" style="font-weight:500">${f.count} response${f.count>1?'s':''}</span></h3>
    <div class="row" style="gap:18px;margin-bottom:8px">${['overall','hotel','bus','ameer'].map(k=>`<div><span class="muted">${cap(k)}</span><br><b>${f.avg[k]??'—'}</b> ${st(f.avg[k])}</div>`).join('')}</div>
    ${f.items.filter(i=>i.comment).slice(0,20).map(i=>`<div style="border-top:1px solid var(--line);padding:6px 0"><b>${esc(i.name||'')}</b> ${lnk(i.ref,`openBooking(${i.booking_id})`)} · ${st(i.ratings?.overall)}<div>${esc(i.comment)}</div></div>`).join('')}</div>`;
}

/* ── 🛏️ room allocation board ── */
const PL_ROOMS=[['quad','Quad (4)'],['triple','Triple (3)'],['double','Double (2)'],['single','Single (1)'],['family','Family (6)'],['sharing','Sharing (4)']];
const PL_CAP={quad:4,triple:3,double:2,single:1,family:6,sharing:4};
function plusRooms(){
  const pax=S.dep.bookings.filter(b=>b.status==='confirmed').flatMap(b=>b.passengers.filter(p=>p.status!=='cancelled').map(p=>({...p,ref:b.ref,family_key:b.family_key||'',family_name:b.family_name||'',booking_id:b.id})));
  const assign={}; for(const p of pax) if(p.room) assign[p.id]={room:p.room,room_type:p.room_type||''};
  PL.rb={pax,assign,sel:new Set(),extra:[]};
  openModal(`<div class="mh"><h3>🛏️ Rooms · ${esc(S.dep.departure.package)} ${esc(fdate(S.dep.departure.depart_date))}</h3><button class="btn sm" onclick="closeModal()">✕</button></div>
    <div class="mb"><div class="row" style="margin-bottom:8px"><button class="btn sm" onclick="plusRoomsAuto()">✨ Auto-allocate</button><select id="rbType" style="width:auto">${PL_ROOMS.map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select><button class="btn sm" onclick="plusRoomNew()">+ New room</button><span class="sp"></span><span class="muted" style="font-size:12px">Tick travellers, then “Put selected here” on a room. Click a name in a room to take them out.</span></div>
    <div id="rbWarn"></div><div class="row" style="align-items:flex-start;gap:12px"><div class="card" style="flex:0 0 260px;max-height:60vh;overflow:auto" id="rbFree"></div><div style="flex:1;display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px" id="rbRooms"></div></div><div class="err" id="rbErr"></div></div>
    <div class="mf"><button class="btn" onclick="exportRoomsPrint()">🖨️ Rooming list</button><span class="sp"></span><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="plusRoomsSave()">Save rooms</button></div>`);
  plusRoomsDraw();
}
function plusRoomWarnLocal(){
  const R=PL.rb, rooms=new Map();
  for(const p of R.pax){ const a=R.assign[p.id]; if(!a?.room) continue; if(!rooms.has(a.room)) rooms.set(a.room,{type:a.room_type,list:[]}); rooms.get(a.room).list.push(p); }
  const out=[]; for(const [room,{type,list}] of rooms){ const cap=PL_CAP[type]; if(cap&&list.length>cap) out.push(`${room}: ${list.length} people in a ${type} room (max ${cap})`);
    if(new Set(list.map(p=>p.family_key||'b'+p.booking_id)).size>1&&new Set(list.map(p=>p.gender).filter(Boolean)).size>1) out.push(`${room}: unrelated men and women in one room`); }
  return out;
}
function plusRoomsDraw(){
  const R=PL.rb, rooms=new Map();
  for(const r of R.extra) rooms.set(r.room,{type:r.room_type,list:[]});
  for(const p of R.pax){ const a=R.assign[p.id]; if(a?.room){ if(!rooms.has(a.room)) rooms.set(a.room,{type:a.room_type,list:[]}); rooms.get(a.room).list.push(p); } }
  const free=R.pax.filter(p=>!R.assign[p.id]?.room);
  const label=p=>`${esc(p.full_name)} <span class="muted">${p.gender==='female'?'♀':p.gender==='male'?'♂':''} ${esc(p.family_name||p.ref)}</span>`;
  $('rbFree').innerHTML=`<b>Not in a room (${free.length})</b>${free.map(p=>`<label style="display:block;margin:4px 0;font-size:13px"><input type="checkbox" ${R.sel.has(p.id)?'checked':''} onchange="this.checked?PL.rb.sel.add(${p.id}):PL.rb.sel.delete(${p.id})"> ${label(p)}</label>`).join('')||'<div class="muted">Everyone has a room ✓</div>'}`;
  $('rbRooms').innerHTML=[...rooms.entries()].sort((a,b)=>a[0].localeCompare(b[0],undefined,{numeric:true})).map(([room,{type,list}])=>`<div class="card" style="margin:0;padding:10px" data-room="${esc(room)}"><div class="row"><b style="flex:1">${esc(room)}</b><select style="width:auto;font-size:12px" onchange="plusRoomType('${esc(room)}',this.value)">${PL_ROOMS.map(([v,l])=>`<option value="${v}"${v===type?' selected':''}>${l}</option>`).join('')}</select></div>
    <div class="muted" style="font-size:12px">${list.length} / ${PL_CAP[type]||'—'}</div>${list.map(p=>`<div style="font-size:13px;cursor:pointer" title="Take out of this room" onclick="delete PL.rb.assign[${p.id}];plusRoomsDraw()">✕ ${label(p)}</div>`).join('')}
    <button class="btn sm" style="margin-top:6px" onclick="plusRoomPut('${esc(room)}','${type}')">Put selected here</button></div>`).join('')||'<div class="muted">No rooms yet — auto-allocate or add a room.</div>';
  const w=plusRoomWarnLocal(); $('rbWarn').innerHTML=w.length?`<div class="issues" style="margin-bottom:8px">⚠️ ${w.map(esc).join('<br>⚠️ ')}</div>`:'';
}
function plusRoomNew(){ const R=PL.rb, used=new Set([...Object.values(R.assign).map(a=>a.room),...R.extra.map(r=>r.room)]); let n=1; while(used.has('R'+String(n).padStart(2,'0'))) n++; R.extra.push({room:'R'+String(n).padStart(2,'0'),room_type:$('rbType').value}); plusRoomsDraw(); }
function plusRoomType(room,type){ const R=PL.rb; for(const a of Object.values(R.assign)) if(a.room===room) a.room_type=type; for(const r of R.extra) if(r.room===room) r.room_type=type; plusRoomsDraw(); }
function plusRoomPut(room,type){ const R=PL.rb; for(const id of R.sel) R.assign[id]={room,room_type:type}; R.sel.clear(); plusRoomsDraw(); }
async function plusRoomsAuto(){ try{ const r=await api('GET','/umrah-ops/plus/rooms/auto?departure_id='+S.depId); PL.rb.assign=r.assignments; PL.rb.extra=[]; plusRoomsDraw(); toast('Proposed — check it, then save'); }catch(e){ $('rbErr').textContent=e.message; } }
async function plusRoomsSave(){
  const R=PL.rb, assignments={}; for(const p of R.pax) assignments[p.id]=R.assign[p.id]||{room:'',room_type:''};
  try{ const r=await api('POST','/umrah-ops/plus/rooms',{departure_id:S.depId,assignments}); closeModal(); toast(r.warnings.length?`Saved with ${r.warnings.length} warning(s)`:'Rooms saved'); render(); }catch(e){ $('rbErr').textContent=e.message; }
}
function exportRoomsPrint(){ doExport('print','rooming'); }

/* ── 📱 trip day: check-in by bus, headcount, missing, emergency info ── */
function plusTripDay(){
  const pts=plusCfg().checkin_points||['Departure'];
  PL.td={point:PL.td?.point&&pts.includes(PL.td.point)?PL.td.point:pts[0], bus:S.busFilter||'', missing:false};
  openModal(`<div class="mh"><h3>📱 Trip day · ${esc(S.dep.departure.package)} ${esc(fdate(S.dep.departure.depart_date))}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="tdBody"></div>
    <div class="mf"><button class="btn" onclick="closeModal();render()">Done</button></div>`);
  plusTripDayDraw();
}
function plusTripDayDraw(){
  const T=PL.td, pts=plusCfg().checkin_points||['Departure'];
  const pax=S.dep.bookings.filter(b=>b.status==='confirmed'&&(!T.bus||String(b.bus_id)===String(T.bus))).flatMap(b=>b.passengers.filter(p=>p.status!=='cancelled').map(p=>({...p,b})));
  const on=p=>!!p.checkins?.[T.point], n=pax.filter(on).length;
  const list=T.missing?pax.filter(p=>!on(p)):pax;
  $('tdBody').innerHTML=`<div class="row" style="margin-bottom:8px"><select id="tdPoint" style="width:auto" onchange="PL.td.point=this.value;plusTripDayDraw()">${pts.map(x=>`<option${x===T.point?' selected':''}>${esc(x)}</option>`).join('')}</select>
    ${S.dep.buses.length>1?`<select style="width:auto" onchange="PL.td.bus=this.value;plusTripDayDraw()"><option value="">All buses</option>${S.dep.buses.map(b=>`<option value="${b.id}"${String(T.bus)===String(b.id)?' selected':''}>${esc(b.label)}</option>`).join('')}</select>`:''}
    <label class="f chk"><input type="checkbox" ${T.missing?'checked':''} onchange="PL.td.missing=this.checked;plusTripDayDraw()"> Missing only</label><span class="sp"></span>
    <b id="tdCount" style="font-size:18px;color:${n===pax.length?'var(--green)':'var(--red)'}">${n} / ${pax.length} checked in</b></div>
    <div class="tw"><table><thead><tr><th></th><th>Traveller</th><th>Seat</th><th>Phone</th><th>Emergency</th></tr></thead><tbody>
    ${list.map(p=>{ const ph=p.phone||p.b.main_phone||''; return `<tr${on(p)?'':' style="background:#FEF2F2"'}><td><input type="checkbox" data-td="${p.id}" style="width:22px;height:22px" ${on(p)?'checked':''} onchange="plusCheck(${p.id},this.checked)"></td>
      <td><b>${esc(p.full_name)}</b><div class="muted">${lnk(p.b.ref,`openBooking(${p.b.id})`,'Open booking')} ${esc(p.b.family_name||'')}</div></td><td>${esc(p.seat_no||'')}</td><td>${ph?`<a href="tel:${esc(ph)}">${esc(ph)}</a>`:''}</td>
      <td style="font-size:12px">${p.blood_group?`🩸 ${esc(p.blood_group)} `:''}${p.emergency_contact?`☎️ ${esc(p.emergency_contact)} `:''}${p.medical_notes?`<div class="issues">${esc(p.medical_notes)}</div>`:''}</td></tr>`; }).join('')||'<tr><td colspan="5" class="muted">Everyone is checked in ✓</td></tr>'}</tbody></table></div>`;
}
async function plusCheck(pid,on){
  try{ await api('POST','/umrah-ops/plus/checkin',{passenger_id:pid,point:PL.td.point,on});
    for(const b of S.dep.bookings) for(const p of b.passengers) if(p.id===pid){ p.checkins={...(p.checkins||{})}; if(on) p.checkins[PL.td.point]={at:new Date().toISOString()}; else delete p.checkins[PL.td.point]; }
    plusTripDayDraw(); }catch(e){ toast(e.message); }
}

/* ── 🛂 visa batches ── */
function plusVisaCheck(v){ return S.can.visas_process?`<td onclick="event.stopPropagation()"><input type="checkbox" data-vsel="${v.id}"${PL.vsel.has(v.id)?' checked':''} onchange="this.checked?PL.vsel.add(${v.id}):PL.vsel.delete(${v.id});plusVisaBar()"></td>`:''; }
function plusVisaHead(){ return S.can.visas_process?'<th></th>':''; }
function plusVisaBar(){
  const el=$('vBulk'); if(!el) return;
  const n=PL.vsel.size;
  el.style.display=n?'flex':'none';
  el.innerHTML=`<b>${n} selected</b><button class="btn sm p" onclick="plusVisaBatch()">📦 Submit as batch…</button><select id="vBulkSt" style="width:auto"><option value="">Set status…</option><option value="submitted">Submitted</option><option value="awaiting">Awaiting result</option></select><button class="btn sm" onclick="plusVisaBulkStatus()">Apply</button><button class="btn sm" onclick="plusVisaOut('message')">💬 Message</button><button class="btn sm" onclick="plusVisaOut('export')">⬇️ Export</button><button class="btn sm" onclick="plusVisaOut('print')">🖨️ Print</button><button class="btn sm" onclick="PL.vsel.clear();render()">Clear</button>`;
}
async function plusVisaBatch(){
  const ref=prompt('Batch reference:',`B-${today().replace(/-/g,'')}`); if(!ref) return;
  const sup=prompt('Supplier for this batch (optional):','');
  const ids=[...PL.vsel], cost=(S.visas||[]).filter(v=>ids.includes(v.id)).reduce((s,v)=>s+(Number(v.cost)||0),0);
  try{ const r=await api('POST','/umrah-ops/plus/visas/bulk',{ids,status:'submitted',batch_ref:ref,supplier:sup||''}); PL.vsel.clear(); toast(`${r.done} submitted in ${ref}${r.failed?` · ${r.failed} skipped (${r.results.filter(x=>x.error).map(x=>x.ref+': '+x.error).join('; ')})`:''}`,6000);
    await plusBatchBill(ref,sup,cost,r.results.filter(x=>x.ok).map(x=>x.ref));
    S.vqs=ref; S.vq='all'; render(); }catch(e){ toast(e.message,5000); }
}
// 💼 Finance on: post the batch's visa cost as a bill to the supplier, so payables and trip profit include it.
async function plusBatchBill(ref,sup,cost,refs){
  if(!sup||!(cost>0)||typeof ufOnUi!=='function'||!ufOnUi()||!(typeof ufCanUi==='function'&&ufCanUi('supplier_txns'))) return;
  let sups=[]; try{ sups=(await api('GET','/umrah-ops/fin/suppliers')).suppliers; }catch(e){ return; }
  const s=sups.find(x=>x.name.trim().toLowerCase()===sup.trim().toLowerCase()); if(!s) return;
  if(!confirm(`Post a supplier bill of ${money(cost)} to ${s.name} for batch ${ref}?`)) return;
  try{ await api('POST','/umrah-ops/fin/supplier-txns',{supplier_id:s.id,kind:'bill',amount:cost,category:'visa',reference:ref,note:`Visa batch ${ref}: ${refs.join(', ')}`}); toast(`Bill posted to ${s.name}`); }catch(e){ toast(e.message,5000); }
}
async function plusVisaBulkStatus(){
  const st=$('vBulkSt').value; if(!st) return;
  try{ const r=await api('POST','/umrah-ops/plus/visas/bulk',{ids:[...PL.vsel],status:st}); PL.vsel.clear(); toast(`${r.done} updated${r.failed?` · ${r.failed} skipped`:''}`,5000); render(); }catch(e){ toast(e.message,5000); }
}

/* ── 🧾 daily cash-up ── */
async function plusCashupCard(){
  if(!S.can.receipts&&!S.can.reverse) return '';
  const date=PL.cash||today();
  let r; try{ r=await api('GET','/umrah-ops/plus/cashup?date='+date); }catch(e){ return ''; }
  const methods=[...new Set([...Object.keys(r.expected),...(S.cfg.payment_methods||[])])];
  const staff=[...new Set(r.rows.map(x=>x.staff))];
  const cell=(s,m)=>{ const x=r.rows.find(y=>y.staff===s&&y.method===m); return x?money(x.amount):''; };
  const so=r.signoff;
  return `<div class="card" id="cashup"><div class="row" style="margin-bottom:8px"><h3 style="margin:0;flex:1">🧾 Daily cash-up</h3><label class="f">Day<input type="date" value="${date}" onchange="PL.cash=this.value;render()"></label></div>
    ${r.rows.length?`<div class="tw"><table><thead><tr><th>Staff</th>${methods.filter(m=>r.expected[m]!=null).map(m=>`<th>${esc(m)}</th>`).join('')}</tr></thead><tbody>
      ${staff.map(s=>`<tr><td>${esc(s)}</td>${methods.filter(m=>r.expected[m]!=null).map(m=>`<td>${esc(cell(s,m))}</td>`).join('')}</tr>`).join('')}
      ${Object.keys(r.payouts||{}).length?`<tr><td>Paid to suppliers ${typeof UF!=='undefined'?lnk('(Finance)',"go('suppliers')"):''}</td>${methods.filter(m=>r.expected[m]!=null).map(m=>`<td>${r.payouts[m]?'− '+esc(money(r.payouts[m])):''}</td>`).join('')}</tr>`:''}
      <tr style="font-weight:700"><td>Expected in hand</td>${methods.filter(m=>r.expected[m]!=null).map(m=>`<td>${esc(money(r.expected[m]))}</td>`).join('')}</tr></tbody></table></div>`:'<div class="muted">No receipts recorded on this day.</div>'}
    ${so?`<div class="${Object.values(so.variance||{}).some(v=>v)?'issues':'muted'}" style="margin-top:8px">✅ Signed off by ${esc(so.signed_by)} at ${esc(fdt(so.signed_at))}. ${Object.entries(so.variance||{}).filter(([,v])=>v).map(([k,v])=>`${esc(k)} ${v>0?'over':'short'} ${esc(money(Math.abs(v)))}`).join(' · ')||'Balanced.'}${so.note?' — '+esc(so.note):''}</div>`:''}
    ${r.can_sign?`<div class="fg" id="cuF" style="margin-top:10px">${methods.filter(m=>r.expected[m]!=null||so?.counted?.[m]!=null).map(m=>`<label class="f">Counted ${esc(m)}<input type="number" step="0.01" data-cu="${esc(m)}" value="${so?.counted?.[m]??r.expected[m]??''}"></label>`).join('')}<label class="f wide">Note<input id="cuNote" value="${esc(so?.note||'')}"></label></div>
      <div class="row" style="margin-top:8px"><button class="btn p sm" onclick="plusCashupSign('${date}')">${so?'Update sign-off':'Sign off the day'}</button></div>`:''}</div>`;
}
async function plusCashupSign(date){
  const counted={}; document.querySelectorAll('[data-cu]').forEach(i=>{ if(i.value!=='') counted[i.dataset.cu]=Number(i.value); });
  try{ const r=await api('POST','/umrah-ops/plus/cashup',{date,counted,note:$('cuNote').value}); const off=Object.values(r.variance).some(v=>v); toast(off?'Signed off with a variance':'Signed off — balanced',4000); render(); }catch(e){ toast(e.message,5000); }
}

/* ── 📈 insights: trips compared, staff, agents, invite again ── */
const PLI={from:'',to:''};
async function plusInsights(){
  const from=PLI.from||addDays(today(),-365), to=PLI.to||addDays(today(),180);
  const [s,rb]=await Promise.all([api('GET',`/umrah-ops/plus/season?from=${from}&to=${to}`).catch(e=>({err:e.message})), api('GET','/umrah-ops/plus/rebook').catch(()=>({customers:[]}))]);
  const tbl=(cols,rows)=>rows.length?`<div class="tw"><table><thead><tr>${cols.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<div class="muted">Nothing in this period.</div>';
  const pct=v=>`${v}%`, cost=!s.err&&s.trips.some(t=>t.profit!=null);
  return `<div class="row" style="margin-bottom:12px"><div><h2>Insights</h2><div class="sub" style="margin:0">Trips departing between the dates below. Confirmed bookings only.</div></div><span class="sp"></span>
    <label class="f">From<input type="date" value="${from}" onchange="PLI.from=this.value;render()"></label><label class="f">To<input type="date" value="${to}" onchange="PLI.to=this.value;render()"></label></div>
  ${s.err?`<div class="card muted">${esc(s.err)}</div>`:`
  <div class="card" id="insTrips"><h3>📈 Trips compared</h3>${tbl(['Trip','Date','Occupancy','Pax','Revenue','Avg discount','Collected',...(cost?['Profit','Profit / pax']:[]),'Cancelled','Visa rejected'],
    s.trips.map(t=>[lnk(`${t.code} ${t.package}`,`gotoTrip(${t.departure_id})`),esc(fdate(t.depart_date)),`${t.occupancy}% <span class="muted">(${t.pax}/${t.allocated})</span>`,t.pax,esc(money(t.revenue)),esc(money(t.avg_discount)),pct(t.collection_rate),...(cost?[esc(money(t.profit)),esc(money(t.profit_per_pax))]:[]),pct(t.cancel_rate),pct(t.visa_rejection_rate)]))}</div>
  <div class="card" id="insStaff"><h3>👤 Staff performance</h3>${tbl(['Staff','Bookings','Pax','Revenue','Discounts given','Collected','Outstanding','Overdue','Cancelled'],
    s.staff.map(x=>[esc(x.key),x.bookings,x.pax,esc(money(x.revenue)),`${esc(money(x.discount))} <span class="muted">(${x.discount_rate}%)</span>`,pct(x.collection_rate),esc(money(x.balance)),x.overdue,pct(x.cancel_rate)]))}</div>
  <div class="card" id="insAgents"><h3>🏢 Agent scorecard</h3>${tbl(['Agent','Bookings','Pax','Revenue','Discounts','Collected','Outstanding','Overdue','Cancelled'],
    s.agents.map(x=>[x.agent_id&&typeof agentLnk==='function'?agentLnk(x.agent_id,x.key):esc(x.key),x.bookings,x.pax,esc(money(x.revenue)),esc(money(x.discount)),pct(x.collection_rate),esc(money(x.balance)),x.overdue,pct(x.cancel_rate)]))}</div>`}
  ${await plusTripPlSection(from,to)}
  <div class="card" id="insRebook"><h3>💌 Invite again <span class="muted" style="font-weight:500">customers who rated their trip 4★ or more</span></h3>${tbl(['Customer','Last trip','Rating','Comment',''],
    rb.customers.map(c=>[`<b>${esc(c.name)}</b><div class="muted">${esc(c.phone)}</div>`,`${esc(c.package)} ${esc(fdate(c.depart_date))} ${lnk(c.ref,`gotoBooking(${c.booking_id})`)}`,'★'.repeat(c.rating),esc(c.comment),c.phone?`<button class="btn sm" onclick="plusInvite('${esc(c.phone)}','${esc(c.name).replace(/'/g,'')}')">💬 Invite</button>`:'']))}</div>`;
}
function plusInvite(phone,name){
  const ph=waNum(phone); if(!ph) return toast('No valid mobile number.');
  window.open(`https://wa.me/${ph}?text=${encodeURIComponent(`Assalamu alaikum ${name}, thank you for travelling with us. Our next Umrah trips are open for booking — reply here and we'll share the dates and packages.`)}`,'_blank');
}

/* ── ⚙️ settings: operating policies ── */
function plusSettingsHtml(){
  const p=plusCfg();
  return `<div class="card" id="plusF"><h3>Policies</h3><div class="sub">Payment rules, cancellation deductions, documents and trip-day settings.</div>
    <div class="fg">${fld('p_deposit','Deposit per traveller (0 = none)',p.deposit_per_pax,'number','min="0" step="0.01"')}${fld('p_deposit_hours','Deposit due within (hours)',p.deposit_hours,'number','min="1"')}${fld('p_full_days','Full payment due (days before departure, 0 = off)',p.full_pay_days,'number','min="0"')}${fld('p_guardian','Guardian check: minors under age',p.guardian_age,'number','min="0" max="25"')}</div>
    <div class="fg" style="margin-top:10px"><label class="f wide">Cancellation policy — one line per tier: days before departure = % deducted (add "+visa" to keep the visa fee)<textarea id="p_cancel" rows="4">${esc((p.cancel_policy||[]).map(t=>`${t.days} = ${t.pct}%${t.visa?' +visa':''}`).join('\n'))}</textarea></label>
      <label class="f wide">Documents to collect (comma separated)<input id="p_docs" value="${esc((p.doc_types||[]).join(', '))}"></label>
      <label class="f wide">Trip-day check-in points (comma separated)<input id="p_points" value="${esc((p.checkin_points||[]).join(', '))}"></label>
      <label class="f wide">Travel pack checklist (one item per line)<textarea id="p_pack" rows="4">${esc(p.pack_notes||'')}</textarea></label>
      <label class="f chk wide"><input type="checkbox" id="p_docs_ready"${p.docs_block_ready?' checked':''}> Missing documents stop “Confirm ready to travel”</label>
      <label class="f wide">Customer page address (used in automatic WhatsApp messages as {link})<input id="p_trip_url" value="${esc(p.trip_url||(/^https?:/.test(location.href)?new URL('umrah-trip.html',location.href).href:''))}" placeholder="https://your-site/umrah-trip.html"></label></div>
    <div class="row" style="margin-top:12px"><button class="btn p" onclick="saveSettings()">Save policies</button></div></div>`;
}
function plusSettingsRead(){
  if(!$('plusF')) return undefined;
  const list=s=>String(s||'').split(',').map(x=>x.trim()).filter(Boolean);
  const cancel=String($('p_cancel').value).split('\n').map(l=>l.match(/^\s*(\d+)\s*[=:]\s*(\d+)\s*%?\s*(\+\s*visa)?/i)).filter(Boolean).map(m=>({days:+m[1],pct:+m[2],visa:!!m[3]}));
  const v=n=>document.querySelector(`#plusF [name=${n}]`).value;
  return {deposit_per_pax:v('p_deposit'),deposit_hours:v('p_deposit_hours'),full_pay_days:v('p_full_days'),guardian_age:v('p_guardian'),cancel_policy:cancel,doc_types:list($('p_docs').value),checkin_points:list($('p_points').value),pack_notes:$('p_pack').value,docs_block_ready:$('p_docs_ready').checked,trip_url:$('p_trip_url').value.trim()};
}

/* ── ⚠️ needs attention (dashboard) ── */
async function plusAlertsCard(){
  let r; try{ r=await api('GET','/umrah-ops/plus/alerts'); }catch(e){ return ''; }
  if(!r.alerts.length) return '';
  const ic={bad:'🔴',warn:'🟠',info:'🔵'};
  return `<div class="card" id="plusAlerts"><h3 style="margin-top:0">⚠️ Needs attention</h3>${r.alerts.slice(0,25).map((a,i)=>`<div style="padding:4px 0;border-top:${i?'1px solid var(--line)':'0'}">${ic[a.level]||''} ${lnk(a.text,`plusGo(${js(a.go||{}).replace(/"/g,"'")})`)}</div>`).join('')}</div>`;
}
function plusGo(g){ if(g.cash) PL.cash=g.cash; if(g.depId) return gotoTrip(g.depId); if(g.tab) go(g.tab); }

/* ── 🛂 new visa application: read the passport (Pro + AI reading) ── */
function vScanBtn(){
  if(typeof upOnUi==='function'&&upOnUi()&&S.settings.ai_reading) return `<div class="f wide" style="display:flex;gap:8px;align-items:center"><label class="btn sm">📷 Read passport<input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style="display:none" onchange="vReadPassport(this)"></label><span class="muted vscan" style="font-size:12px">Photo or scan of the data page — fills the fields below.</span></div>`;
  return `<div class="f wide muted" style="font-size:12px">📷 Passport reading: turn on Pro tools (Travel Agency → Modules) to fill these fields from a passport photo.</div>`;
}
async function vReadPassport(input){
  const file=input.files[0], box=input.closest('.vapp'); if(!file||!box) return;
  if(file.size>8*1024*1024) return toast('File is larger than 8 MB.');
  const note=box.querySelector('.vscan'); if(note) note.textContent='Reading passport…';
  try{
    const r=await api('POST','/umrah-ops/pro/scan?kind=passport',file,file.type||'image/jpeg');
    for(const k of ['full_name','passport_no','passport_expiry','nationality','dob','gender']){ const el=box.querySelector(`[name=${k}]`), v=r.fields?.[k]; if(el&&v) el.value=v; }
    if(r.scan_key){ const k=box.querySelector('[name=passport_scan_key]'); if(k) k.value=r.scan_key; }
    const ok=Object.keys(r.verified||{}).filter(k=>r.verified[k]);
    if(note){ note.style.color=r.warnings?.length?'var(--amber)':'var(--green)'; note.textContent=(r.mrz_valid?'✓ Read and verified from the machine-readable zone. ':'Read — check every field against the passport. ')+(r.warnings||[]).join(' '); }
  }catch(e){ if(note){ note.style.color='var(--red)'; note.textContent=e.message; } else toast(e.message,6000); }
  input.value='';
}

/* ── 🚌 visa customer → an upcoming trip ── */
async function visaToTrip(id){
  const v=(S.visas||[]).find(x=>x.id===id); if(!v) return;
  let ov; try{ ov=await api('GET','/umrah-ops/overview?from='+today()); }catch(e){ return toast(e.message); }
  const deps=(ov.departures||[]).filter(d=>d.status==='open'&&d.buses.length);
  if(!deps.length) return toast('No open upcoming trips — create a departure first.',5000);
  const ph=String(v.phone||'').replace(/\D/g,'');
  const rel=(S.visas||[]).filter(x=>x.id!==v.id&&!x.booking_id&&!x.trip_booking_id&&!['rejected','cancelled'].includes(x.visa_status)&&ph&&String(x.phone||'').replace(/\D/g,'')===ph);
  PL.tt={v,deps,rel};
  openModal(`<div class="mh"><h3>🚌 Add ${esc(v.full_name)} to a trip</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="ttF">
    <div class="sub">Creates a booking on the trip. The visa stays a separate application (already priced and paid on its own), so the booking doesn't charge for it again. Both are linked.</div>
    <div class="fg"><label class="f wide">Trip<select name="departure_id" onchange="visaToTripBus();visaToTripPrice()">${deps.map(d=>`<option value="${d.id}">${esc(fdate(d.depart_date))} · ${esc(d.package)} · ${d.totals.available} seats free</option>`).join('')}</select></label>
      <label class="f">Bus<select name="bus_id" id="ttBus"></select></label>${sel('mode','Save as','confirm',[['confirm','Confirmed'],['hold',`Hold for ${S.cfg.hold_minutes} min`],['waitlist','Waiting list']])}
      ${fld('main_phone','Contact mobile',v.phone||'')}</div>
    ${rel.length?`<h3 style="margin-top:12px">Travelling with (same mobile)</h3>${rel.map(x=>`<label class="f chk"><input type="checkbox" data-rel="${x.id}" checked onchange="visaToTripPrice()"> ${esc(x.full_name)} <span class="muted">${esc(x.ref)} · ${esc(x.passport_no||'')}</span></label>`).join('')}`:''}
    <h3 style="margin-top:12px">Price</h3><div class="fg">${fld('discount','Discount','','number','min="0" step="0.01" oninput="visaToTripPrice()"')}
      ${S.can.price_override?`${fld('override_total','Package total (manager override)','','number','min="0" step="0.01" oninput="visaToTripPrice()"')}${fld('override_reason','Override reason','')}`:''}</div>
    <div class="sum" id="ttSum" style="margin-top:10px"></div><div class="err" id="ttErr"></div></div>
    <div class="mf"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="ttGo" onclick="visaToTripSave()">Create booking</button></div>`);
  visaToTripBus(); visaToTripPrice();
}
const ttDep=()=>PL.tt.deps.find(d=>String(d.id)===document.querySelector('#ttF [name=departure_id]').value);
function visaToTripBus(){ const d=ttDep(); $('ttBus').innerHTML=d.buses.map(b=>`<option value="${b.id}">${esc(b.label)} — ${b.stats.available} free</option>`).join(''); }
function ttPeople(){ return [PL.tt.v,...PL.tt.rel.filter(x=>document.querySelector(`[data-rel="${x.id}"]`)?.checked)]; }
function visaToTripPrice(){
  const d=ttDep(), f=formData($('ttF')), n=ttPeople().length, pk=n*(+d.rate_adult||0), tot=Math.max(0,pk-(+f.discount||0));
  const final=f.override_total!==''&&f.override_total!=null?+f.override_total:tot;
  $('ttSum').innerHTML=`<span>Package (${n} × ${esc(money(d.rate_adult))})</span><b>${esc(money(pk))}</b><span>Visa</span><b class="muted">separate</b>${+f.discount?`<span>Discount</span><b>− ${esc(money(f.discount))}</b>`:''}<span style="font-weight:700">Booking total</span><b>${esc(money(final))}${final!==tot?' <span class="pill a">override</span>':''}</b>`;
}
async function visaToTripSave(){
  const f=formData($('ttF')), people=ttPeople(), v=PL.tt.v;
  const passengers=people.map((x,i)=>({full_name:x.full_name, passport_no:x.passport_no||'', passport_expiry:x.passport_expiry||'', nationality:x.nationality||'', gender:x.gender||'', dob:x.dob||'', qid:x.qid||'', phone:x.phone||'',
    relationship:i===0?'main':'', visa_need:'existing', visa_number:x.visa_number||'', visa_type:x.visa_type||''}));
  const body={departure_id:+f.departure_id, bus_id:+f.bus_id, mode:f.mode, main_name:v.full_name, main_phone:f.main_phone, group_type:people.length>1?'family':'bachelor', source:'Visa customer',
    staff:S.settings.me, discount:f.discount, passengers, ...(v.agent_id?{agent_id:v.agent_id}:{b2b_account:v.b2b_account||''}),
    ...(S.can.price_override&&f.override_total!==''?{override_total:f.override_total,override_reason:f.override_reason}:{})};
  $('ttGo').disabled=true;
  try{ const r=await api('POST','/umrah-ops/bookings',body);
    await api('POST','/umrah-ops/plus/visas/link',{booking_id:r.booking.id,visa_ids:people.map(x=>x.id)});
    toast(`Booking ${r.booking.ref} created (${r.booking.status})`); closeModal(); gotoBooking(r.booking.id);
  }catch(e){ $('ttErr').innerHTML=esc(e.message)+(e.data?.full?` <button class="btn sm" onclick="document.querySelector('#ttF [name=mode]').value='waitlist';visaToTripSave()">Put on waiting list</button>`:''); $('ttGo').disabled=false; }
}

/* ── 🏢 company letterheads ── */
async function plusLhLoad(){
  try{ S.lh=await api('GET','/umrah-ops/plus/letterheads'); }catch(e){ S.lh={list:[],default_id:''}; }
  // Uploaded designs are fetched once, so printing can open its window straight away.
  S.lhPages=S.lhPages||{};
  await Promise.all(S.lh.list.filter(x=>x.has_page&&!S.lhPages[x.id]).map(async x=>{ try{ S.lhPages[x.id]=(await api('GET','/umrah-ops/plus/letterheads/page?id='+encodeURIComponent(x.id))).data; }catch(e){} }));
  return S.lh;
}
// Chooser for which company a printed document is from. Its own overlay, so it never replaces an open popup.
function plusLhPick(title,body){
  const L=S.lh.list, def=PL.lhLast||S.lh.default_id;
  const ordered=[...L.filter(x=>x.id===def),...L.filter(x=>x.id!==def)];
  document.getElementById('lhPick')?.remove();
  const el=document.createElement('div'); el.id='lhPick';
  el.style.cssText='position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:9999';
  el.innerHTML=`<div class="card" style="max-width:420px;width:calc(100% - 32px);margin:0"><h3 style="margin-top:0">Print “${esc(title)}” as</h3>
    ${ordered.map(x=>`<button class="btn" data-lh="${esc(x.id)}" style="display:flex;gap:10px;align-items:center;width:100%;margin:6px 0;text-align:left;border-left:4px solid ${esc(x.color||'#0369A1')}">${x.logo?`<img src="${x.logo}" alt="" style="height:28px;max-width:70px;object-fit:contain">`:''}<span><b>${esc(x.name)}</b>${x.id===S.lh.default_id?' <span class="pill">default</span>':''}<br><span class="muted" style="font-size:12px">${esc((x.address||'').split('\n')[0])}</span></span></button>`).join('')}
    <div class="row" style="margin-top:6px"><span class="sp"></span><button class="btn sm" data-cancel>Cancel</button></div></div>`;
  el.onclick=e=>{ const b=e.target.closest('[data-lh]'); if(b){ PL.lhLast=b.dataset.lh; el.remove(); printDocRaw(title,body,L.find(x=>x.id===b.dataset.lh)); } else if(e.target===el||e.target.closest('[data-cancel]')) el.remove(); };
  document.body.appendChild(el);
}
async function plusLhMount(){
  const card=$('lhCard'); if(!card) return;
  await plusLhLoad(); PL.lhEdit=JSON.parse(JSON.stringify(S.lh)); plusLhDraw();
}
function plusLhDraw(){
  const card=$('lhCard'); if(!card) return; const E=PL.lhEdit, can=S.can.settings;
  card.innerHTML=`<h3>🏢 Company letterheads</h3><div class="sub">The company, logo and address printed on receipts, booking confirmations, invoices, statements and travel packs. With two or more, staff choose one each time they print.</div>
    ${E.list.map((x,i)=>`<div class="card" style="margin:8px 0;border-left:4px solid ${esc(x.color||'#0369A1')}" data-lhi="${i}"><div class="row"><b style="flex:1">${esc(x.name||'New company')}</b>
      <label class="f chk"><input type="radio" name="lhDefault" ${E.default_id===x.id?'checked':''} onchange="PL.lhEdit.default_id='${esc(x.id)}'"> Default</label>${can?`<button class="btn sm d" onclick="PL.lhEdit.list.splice(${i},1);plusLhDraw()">Remove</button>`:''}</div>
      <div class="fg">${[['name','Company name'],['phone','Phone'],['email','Email'],['website','Website'],['reg','CR / licence / VAT no.']].map(([k,l])=>`<label class="f">${l}<input data-k="${k}" value="${esc(x[k]||'')}"></label>`).join('')}
        <label class="f">Colour<input type="color" data-k="color" value="${esc(x.color||'#0369A1')}"></label>
        <label class="f wide">Address<textarea data-k="address" rows="2">${esc(x.address||'')}</textarea></label><label class="f wide">Footer line (optional)<input data-k="footer" value="${esc(x.footer||'')}"></label>
        <div class="f wide" style="display:flex;gap:10px;align-items:center">${x.logo?`<img src="${x.logo}" alt="logo" style="height:48px;max-width:160px;object-fit:contain;border:1px solid var(--line);border-radius:6px;padding:4px;background:#fff">`:'<span class="muted">No logo</span>'}
          <label class="btn sm">⬆️ ${x.logo?'Change':'Upload'} logo<input type="file" accept="image/png,image/jpeg,image/webp" style="display:none" onchange="plusLhLogo(${i},this.files[0])"></label>${x.logo?`<button class="btn sm" onclick="plusLhRead();PL.lhEdit.list[${i}].logo='';plusLhDraw()">Remove logo</button>`:''}</div>
        <div class="f wide" style="border-top:1px solid var(--line);padding-top:8px"><b>📄 Letterhead design</b> <span class="muted" style="font-size:12px">— upload your printed letterhead as PDF, Word (.docx) or an image. Documents then print on it (the name / logo header above is not printed); set how much space to keep free at the top, bottom and sides.</span>
          <div class="row" style="gap:10px;margin-top:6px;align-items:flex-start">${S.lhPages?.[x.id]?`<img src="${S.lhPages[x.id]}" alt="letterhead design" style="width:110px;border:1px solid var(--line);box-shadow:0 1px 4px rgba(0,0,0,.15)">`:''}
            <div><div class="row" style="gap:6px">${can?`<label class="btn sm">⬆️ ${S.lhPages?.[x.id]?'Replace':'Upload'} design<input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg" style="display:none" onchange="plusLhDesign(${i},this.files[0])"></label>`:''}
              ${S.lhPages?.[x.id]?`<button class="btn sm" onclick="plusLhPreview(${i})">👁️ Preview</button>${can?`<button class="btn sm" onclick="plusLhDesignRemove(${i})">Remove design</button>`:''}`:''}<span class="muted lhmsg" style="font-size:12px"></span></div>
              <div class="fg" style="margin-top:6px">${[['mt','Space at top (mm)',45],['mb','Space at bottom (mm)',30],['ms','Side margins (mm)',15]].map(([k,l,d])=>`<label class="f">${l}<input type="number" min="0" max="150" data-k="${k}" value="${esc(x[k]??d)}"></label>`).join('')}</div></div></div></div></div></div>`).join('')||'<div class="muted" style="margin:8px 0">No letterheads yet — documents print with the account name.</div>'}
    ${can?`<div class="row" style="margin-top:8px"><button class="btn sm" onclick="plusLhRead();PL.lhEdit.list.push({id:'lh'+Date.now().toString(36),name:'',color:'#0369A1'});plusLhDraw()">+ Add company</button><span class="sp"></span><button class="btn p" onclick="plusLhSave()">Save letterheads</button></div><div class="err" id="lhErr"></div>`:''}`;
}
function plusLhRead(){ document.querySelectorAll('#lhCard [data-lhi]').forEach(c=>{ const x=PL.lhEdit.list[+c.dataset.lhi]; c.querySelectorAll('[data-k]').forEach(i=>x[i.dataset.k]=i.value); }); }
// Logos are shrunk in the browser (max 480 × 200) so they print instantly and stay small.
async function plusLhLogo(i,file){
  if(!file) return; plusLhRead();
  try{
    const url=await new Promise((res,rej)=>{ const fr=new FileReader(); fr.onload=()=>res(fr.result); fr.onerror=rej; fr.readAsDataURL(file); });
    const img=await new Promise((res,rej)=>{ const im=new Image(); im.onload=()=>res(im); im.onerror=()=>rej(new Error('That file is not an image.')); im.src=url; });
    const k=Math.min(1,480/img.width,200/img.height), cv=document.createElement('canvas'); cv.width=Math.max(1,Math.round(img.width*k)); cv.height=Math.max(1,Math.round(img.height*k));
    cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);
    let out=cv.toDataURL('image/png'); if(out.length>300000) out=cv.toDataURL('image/jpeg',.85);
    PL.lhEdit.list[i].logo=out; plusLhDraw();
  }catch(e){ toast(e.message||'Could not read the logo.'); }
}
async function plusLhSave(){
  plusLhRead();
  try{ S.lh=await api('POST','/umrah-ops/plus/letterheads',PL.lhEdit); PL.lhEdit=JSON.parse(JSON.stringify(S.lh)); toast('Letterheads saved'); plusLhDraw(); }catch(e){ $('lhErr').textContent=e.message; }
}

/* ── 📒 accounting link: Umrah money → the Accounting module's double-entry ledger ── */
async function plusAccCard(){
  if(!S.can.export_financial&&!S.can.settings) return '';
  let r; try{ r=await api('GET','/umrah-ops/plus/accounting'); }catch(e){ return ''; }
  PL.acc=r; const L=r.link, edit=S.can.settings;
  const methods=[...new Set([...(S.cfg.payment_methods||[]),...Object.keys(L.methods||{})])];
  const bal=Object.fromEntries((r.balances||[]).map(b=>[b.key,b]));
  const show=[['TRAVEL_DEPOSITS','Customer deposits (trips not yet travelled)'],['AR','Receivable'],['TOUR_REV','Tour package revenue'],['VISA_REV','Visa revenue'],['CANCEL_INCOME','Cancellation charges kept'],['TRAVEL_PREPAID','Prepaid trip costs'],['TOUR_COST','Tour costs'],['VISA_COST','Visa costs'],['AP','Payable'],['CASH_SHORT','Cash over / short']];
  return `<div class="card" id="accLink"><div class="row" style="margin-bottom:6px"><h3 style="margin:0;flex:1">📒 Accounting link ${L.enabled?'<span class="pill g">On</span>':'<span class="pill m">Off</span>'}</h3>${L.enabled?`<button class="btn sm" onclick="plusAccSync()">🔄 Sync now</button>`:''}</div>
    <div class="sub">Posts Umrah & Visa Ops money into the Accounting module's books automatically: receipts and refunds, trip sales on the departure date (deposits held until then), visa sales, cancellation charges, B2B agent receipts, supplier bills and payments (prepaid until the trip departs) and cash-up differences. Entries update themselves when a record changes, and locked periods are respected.</div>
    ${r.currency.books!==r.currency.umrah?`<div class="issues" id="accCur" style="margin:6px 0">⚠️ The books are in ${esc(r.currency.books)} but the account's currency (CRM) is ${esc(r.currency.umrah)}. Amounts would be posted as they are.
      ${r.currency.books_empty&&S.can.settings?` <button class="btn sm" onclick="plusAccCurrency()">Use ${esc(r.currency.umrah)} in the books</button>`:' Ask your accountant to change it in Accounting → Settings before switching the link on.'}</div>`:''}
    <div class="fg" id="accF" style="margin-top:8px"><label class="f chk"><input type="checkbox" id="accOn" ${L.enabled?'checked':''} ${edit?'':'disabled'}> Post to the books</label>
      <label class="f">Post from (optional)<input type="date" id="accSince" value="${esc(L.since||'')}" ${edit?'':'disabled'} title="Earlier transactions are left to the books as they are"></label>
      ${methods.map(m=>`<label class="f">${esc(m)} goes to<select data-accm="${esc(m)}" ${edit?'':'disabled'}><option value="">${/^cash$/i.test(m)?'Cash in Hand (default)':'Undeposited Funds (default)'}</option>${r.pay_accounts.map(a=>`<option value="${a.id}"${String(L.methods?.[m])===String(a.id)?' selected':''}>${esc(a.code)} · ${esc(a.name)}</option>`).join('')}</select></label>`).join('')}</div>
    ${edit?`<div class="row" style="margin-top:8px"><button class="btn p sm" onclick="plusAccSave()">Save</button><span class="muted" style="font-size:12px">Saving adds the travel accounts (deposits, tour / visa revenue and costs, prepaid trip costs, cancellation charges, cash over / short) to the chart of accounts.</span></div>`:''}
    <div id="accMsg" class="muted" style="margin-top:6px"></div>
    ${L.enabled&&(r.entries||[]).length?`<div class="row" style="align-items:flex-start;gap:16px;margin-top:10px"><div style="flex:1;min-width:260px"><b>In the books</b><table><tbody>${show.filter(([k])=>bal[k]).map(([k,l])=>`<tr><td>${esc(l)} <span class="muted">${esc(bal[k].code)}</span></td><td style="text-align:right">${esc(money(bal[k].balance))}</td></tr>`).join('')}</tbody></table></div>
      <div style="flex:1;min-width:240px"><b>Entries posted</b><table><tbody>${r.entries.map(x=>`<tr><td>${esc(x.label)}</td><td style="text-align:right">${x.count}</td><td style="text-align:right">${esc(money(x.total))}</td></tr>`).join('')}</tbody></table>${r.lock_date?`<div class="muted" style="font-size:12px">Books locked up to ${esc(fdate(r.lock_date))}.</div>`:''}</div></div>`:''}</div>`;
}
async function plusAccSave(){
  const methods={}; document.querySelectorAll('[data-accm]').forEach(s=>{ if(s.value) methods[s.dataset.accm]=+s.value; });
  try{ const r=await api('POST','/umrah-ops/plus/accounting',{enabled:$('accOn').checked,since:$('accSince').value,methods});
    toast(r.link.enabled?`Linked — ${r.sync.posted} posted, ${r.sync.reposted} updated${r.accounts_added?`, ${r.accounts_added} accounts added`:''}`:'Accounting link off',5000);
    await render(); if(r.sync?.warnings?.length&&$('accMsg')) $('accMsg').innerHTML=`<span class="issues">${r.sync.warnings.map(esc).join('<br>')}</span>`;
  }catch(e){ $('accMsg').textContent=e.message; }
}
async function plusAccSync(){
  try{ const r=await api('POST','/umrah-ops/plus/accounting/sync',{}); toast(`Books updated — ${r.posted} posted, ${r.reposted} updated, ${r.voided} voided`,5000); await render();
    if(r.warnings?.length&&$('accMsg')) $('accMsg').innerHTML=`<span class="issues">${r.warnings.map(esc).join('<br>')}</span>`; }catch(e){ toast(e.message,5000); }
}

async function plusAccCurrency(){ try{ const r=await api('POST','/umrah-ops/plus/accounting/currency',{}); toast(`Books now in ${r.currency}`); render(); }catch(e){ toast(e.message,6000); } }

/* ── 📒 trip P&L from the books (cost centre = trip) ── */
const plMoney=(n,c)=>`${c||cur()} ${Number(n||0).toLocaleString(undefined,{minimumFractionDigits:0,maximumFractionDigits:2})}`;
async function plusTripPlSection(from,to){
  if(!S.can.export_financial) return '';
  let r; try{ r=await api('GET',`/umrah-ops/plus/trip-pl?from=${from}&to=${to}`); }
  catch(e){ return `<div class="card" id="insTripPl"><h3>📒 Trip P&amp;L (from the books)</h3><div class="muted">${esc(e.message)}</div></div>`; }
  PL.tpl=r; const c=r.currency, T=r.totals, o=r.other;
  const row=t=>`<tr class="click" onclick="plusTripPlOpen(${t.departure_id})"><td>${esc(t.code)} ${esc(t.package)}<div class="muted">${esc(fdate(t.depart_date))} · ${t.departed?'travelled':'upcoming'}</div></td><td>${t.pax}</td>
    <td>${esc(plMoney(t.revenue_total,c))}</td><td>${esc(plMoney(t.cost_total,c))}</td><td><b style="color:${t.profit<0?'var(--red)':'inherit'}">${esc(plMoney(t.profit,c))}</b></td><td>${t.revenue_total?t.margin+'%':'—'}</td><td>${t.pax?esc(plMoney(t.profit_per_pax,c)):'—'}</td>
    <td>${t.deposits_held?esc(plMoney(t.deposits_held,c)):'—'}</td><td>${t.prepaid?esc(plMoney(t.prepaid,c)):'—'}</td></tr>`;
  return `<div class="card" id="insTripPl"><div class="row" style="margin-bottom:6px"><h3 style="margin:0;flex:1">📒 Trip P&amp;L (from the books)</h3><button class="btn sm" onclick="plusTripPlExport()">⬇️ Excel</button></div>
    <div class="sub">Posted ledger entries per trip: revenue is recognised on the departure date; deposits and prepaid costs show what is held for upcoming trips. To book an extra cost or income to a trip in Accounting, post a manual journal with <b>Branch = trip code</b>. Click a trip for its accounts and journals.</div>
    ${r.trips.length?`<div class="tw"><table><thead><tr><th>Trip</th><th>Pax</th><th>Revenue</th><th>Costs</th><th>Gross profit</th><th>Margin</th><th>Profit / pax</th><th>Deposits held</th><th>Prepaid costs</th></tr></thead><tbody>
      ${r.trips.map(row).join('')}
      <tr style="font-weight:700"><td>Total trips</td><td>${T.pax}</td><td>${esc(plMoney(T.revenue,c))}</td><td>${esc(plMoney(T.costs,c))}</td><td>${esc(plMoney(T.profit,c))}</td><td>${T.revenue?Math.round(T.profit*1000/T.revenue)/10+'%':'—'}</td><td></td><td>${esc(plMoney(T.deposits_held,c))}</td><td>${esc(plMoney(T.prepaid,c))}</td></tr>
      ${o.visa.revenue||o.visa.costs?`<tr><td>Visas without a trip</td><td></td><td>${esc(plMoney(o.visa.revenue,c))}</td><td>${esc(plMoney(o.visa.costs,c))}</td><td>${esc(plMoney(o.visa.revenue-o.visa.costs,c))}</td><td colspan="4"></td></tr>`:''}
      ${o.unlinked.revenue||o.unlinked.costs?`<tr><td>Not linked to a trip <span class="muted">(cash-up, untagged)</span></td><td></td><td>${esc(plMoney(o.unlinked.revenue,c))}</td><td>${esc(plMoney(o.unlinked.costs,c))}</td><td>${esc(plMoney(o.unlinked.revenue-o.unlinked.costs,c))}</td><td colspan="4"></td></tr>`:''}
      </tbody></table></div>`:'<div class="muted">No trips in this period.</div>'}</div>`;
}
function plusTripPlExport(){
  const r=PL.tpl; if(!r) return;
  const rows=r.trips.map(t=>[t.code,t.package,t.depart_date,t.departed?'Travelled':'Upcoming',t.pax,t.revenue_total,t.cost_total,t.profit,t.margin,t.profit_per_pax,t.deposits_held,t.prepaid]);
  rows.push(['Total','','','',r.totals.pax,r.totals.revenue,r.totals.costs,r.totals.profit,'','',r.totals.deposits_held,r.totals.prepaid]);
  if(r.other){ rows.push(['Visas without a trip','','','','',r.other.visa.revenue,r.other.visa.costs,m2c(r.other.visa.revenue-r.other.visa.costs),'','','','']);
    rows.push(['Not linked to a trip','','','','',r.other.unlinked.revenue,r.other.unlinked.costs,m2c(r.other.unlinked.revenue-r.other.unlinked.costs),'','','','']); }
  exportRows(`trip-pl-${r.from}-${r.to}`,`Trip P&L ${r.from} – ${r.to} (${r.currency})`,['Trip','Package','Departure','Status','Pax','Revenue','Costs','Gross profit','Margin %','Profit / pax','Deposits held','Prepaid costs'],rows,'xlsx');
}
const m2c=n=>Math.round((Number(n)||0)*100)/100;
async function plusTripPlOpen(depId){
  let r; try{ r=await api('GET','/umrah-ops/plus/trip-pl?departure_id='+depId); }catch(e){ return toast(e.message,5000); }
  const t=r.trips[0], c=r.currency; if(!t) return;
  const acc=(l,title)=>`<h3 style="margin-top:12px">${title}</h3>${l.length?`<table><tbody>${l.map(x=>`<tr><td>${esc(x.code)} · ${esc(x.name)}</td><td style="text-align:right">${esc(plMoney(x.amount,c))}</td></tr>`).join('')}</tbody></table>`:'<div class="muted">None posted.</div>'}`;
  openModal(`<div class="mh"><h3>📒 P&amp;L · ${esc(t.code)} ${esc(t.package)} ${esc(fdate(t.depart_date))}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="tplBody">
    <div class="sum" style="max-width:none"><span>Revenue</span><b>${esc(plMoney(t.revenue_total,c))}</b><span>Costs</span><b>− ${esc(plMoney(t.cost_total,c))}</b><span style="font-weight:700">Gross profit</span><b>${esc(plMoney(t.profit,c))}${t.revenue_total?` <span class="muted">(${t.margin}%)</span>`:''}</b>
      ${t.pax?`<span>Per traveller (${t.pax})</span><b>${esc(plMoney(t.profit_per_pax,c))}</b>`:''}${t.deposits_held?`<span>Deposits held</span><b>${esc(plMoney(t.deposits_held,c))}</b>`:''}${t.prepaid?`<span>Prepaid costs</span><b>${esc(plMoney(t.prepaid,c))}</b>`:''}</div>
    ${!t.departed?'<div class="issues" style="margin-top:8px">This trip has not departed yet — revenue and its costs are recognised on the departure date.</div>':''}
    ${acc(t.revenue,'Revenue by account')}${acc(t.costs,'Costs by account')}
    <h3 style="margin-top:12px">Journals</h3>${(t.journals||[]).length?`<div class="tw"><table><thead><tr><th>No.</th><th>Date</th><th>Source</th><th>Memo</th><th style="text-align:right">Effect on profit</th></tr></thead><tbody>${t.journals.map(j=>`<tr><td class="mono">${j.entry_no}</td><td>${esc(fdate(j.date))}</td><td>${esc(j.source)}</td><td>${esc(j.memo||'')}</td><td style="text-align:right;color:${j.amount<0?'var(--red)':'inherit'}">${esc(plMoney(j.amount,c))}</td></tr>`).join('')}</tbody></table></div>`:'<div class="muted">No profit-and-loss journals yet.</div>'}</div>
    <div class="mf"><button class="btn" onclick="gotoTrip(${t.departure_id})">Open the trip</button><button class="btn" onclick="closeModal()">Close</button></div>`);
}
async function plusTripPlCard(depId){
  if(!S.can.export_financial) return '';
  let r; try{ r=await api('GET','/umrah-ops/plus/trip-pl?departure_id='+depId); }catch(e){ return ''; }
  const t=r.trips[0], c=r.currency; if(!t) return '';
  return `<div class="card" id="tripPl"><div class="row"><h3 style="margin:0;flex:1">📒 Trip P&amp;L (from the books)</h3><button class="btn sm" onclick="plusTripPlOpen(${depId})">Accounts &amp; journals</button></div>
    <div class="row" style="gap:22px;margin-top:8px"><div><span class="muted">Revenue</span><br><b>${esc(plMoney(t.revenue_total,c))}</b></div><div><span class="muted">Costs</span><br><b>${esc(plMoney(t.cost_total,c))}</b></div>
    <div><span class="muted">Gross profit</span><br><b style="color:${t.profit<0?'var(--red)':'var(--green)'}">${esc(plMoney(t.profit,c))}</b>${t.revenue_total?` <span class="muted">${t.margin}%</span>`:''}</div>
    ${t.pax?`<div><span class="muted">Per traveller</span><br><b>${esc(plMoney(t.profit_per_pax,c))}</b></div>`:''}${t.deposits_held?`<div><span class="muted">Deposits held</span><br><b>${esc(plMoney(t.deposits_held,c))}</b></div>`:''}${t.prepaid?`<div><span class="muted">Prepaid costs</span><br><b>${esc(plMoney(t.prepaid,c))}</b></div>`:''}</div>
    ${!t.departed?'<div class="muted" style="font-size:12px;margin-top:6px">Upcoming trip — revenue and costs post on the departure date.</div>':''}</div>`;
}

/* ── 📄 uploaded letterhead design: PDF / Word / image → an A4 page image (made in the browser) ── */
const PL_LIB={pdf:'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js', pdfWorker:'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
  jszip:'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js', docx:'https://cdn.jsdelivr.net/npm/docx-preview@0.3.2/dist/docx-preview.min.js', h2c:'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js'};
function plusLib(src){ return new Promise((res,rej)=>{ const have=document.querySelector(`script[data-lib="${src}"]`); if(have){ if(have.dataset.ok) return res(); have.addEventListener('load',()=>res()); have.addEventListener('error',()=>rej(new Error('Could not load the converter — check the internet connection.'))); return; }
  const s=document.createElement('script'); s.src=src; s.dataset.lib=src; s.onload=()=>{ s.dataset.ok='1'; res(); }; s.onerror=()=>rej(new Error('Could not load the converter — check the internet connection.')); document.head.appendChild(s); }); }
const A4W=1240, A4H=1754; // A4 at 150 dpi
function plusA4(src){ const cv=document.createElement('canvas'); cv.width=A4W; cv.height=A4H; const g=cv.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,A4W,A4H);
  const k=A4W/src.width; g.drawImage(src,0,0,A4W,Math.min(A4H,src.height*k)); return cv; }
async function plusDesignFromFile(file){
  const name=String(file.name||'').toLowerCase();
  if(/\.pdf$/.test(name)||file.type==='application/pdf'){
    await plusLib(PL_LIB.pdf); pdfjsLib.GlobalWorkerOptions.workerSrc=PL_LIB.pdfWorker;
    const doc=await pdfjsLib.getDocument({data:new Uint8Array(await file.arrayBuffer())}).promise, page=await doc.getPage(1);
    const v1=page.getViewport({scale:1}), vp=page.getViewport({scale:A4W/v1.width});
    const cv=document.createElement('canvas'); cv.width=Math.round(vp.width); cv.height=Math.round(vp.height);
    const g=cv.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,cv.width,cv.height);
    await page.render({canvasContext:g, viewport:vp}).promise; return plusA4(cv);
  }
  if(/\.docx$/.test(name)||/wordprocessingml/.test(file.type)){
    await plusLib(PL_LIB.jszip); await plusLib(PL_LIB.docx); await plusLib(PL_LIB.h2c);
    const box=document.createElement('div'); box.style.cssText='position:fixed;left:-10000px;top:0;width:794px;background:#fff'; document.body.appendChild(box);
    try{ await docx.renderAsync(file,box,null,{inWrapper:false,breakPages:true,ignoreLastRenderedPageBreak:true,experimental:true});
      const pg=box.querySelector('section')||box; pg.style.margin='0'; pg.style.boxShadow='none';
      const cv=await html2canvas(pg,{scale:A4W/Math.max(1,pg.offsetWidth),backgroundColor:'#ffffff',useCORS:true,logging:false}); return plusA4(cv); }
    finally{ box.remove(); }
  }
  if(/^image\//.test(file.type)){
    const url=await new Promise((res,rej)=>{ const fr=new FileReader(); fr.onload=()=>res(fr.result); fr.onerror=rej; fr.readAsDataURL(file); });
    const img=await new Promise((res,rej)=>{ const im=new Image(); im.onload=()=>res(im); im.onerror=()=>rej(new Error('That file is not an image.')); im.src=url; }); return plusA4(img);
  }
  if(/\.doc$/.test(name)) throw new Error('Old .doc files can\'t be read — in Word use File → Save As → Word Document (.docx) or PDF.');
  throw new Error('Upload a PDF, a Word .docx or an image.');
}
async function plusLhDesign(i,file){
  if(!file) return; plusLhRead();
  const x=PL.lhEdit.list[i], msg=document.querySelectorAll('#lhCard .lhmsg')[i];
  if(file.size>15*1024*1024) return toast('File is larger than 15 MB.');
  if(msg) msg.textContent='Converting…';
  try{
    const cv=await plusDesignFromFile(file);
    let data=cv.toDataURL('image/jpeg',.85); if(data.length>1700000) data=cv.toDataURL('image/jpeg',.6);
    await api('POST','/umrah-ops/plus/letterheads/page',{id:x.id,data});
    S.lhPages={...(S.lhPages||{}),[x.id]:data}; x.has_page=true;
    if(!S.lh.list.some(l=>l.id===x.id)) toast('Design uploaded — press Save letterheads to keep this company.',5000); else toast('Letterhead design uploaded');
    plusLhDraw();
  }catch(e){ if(msg) msg.textContent=''; toast(e.message||'Could not read this file.',6000); }
}
async function plusLhDesignRemove(i){
  plusLhRead(); const x=PL.lhEdit.list[i]; if(!await TK.undoWait('Removing the letterhead design…')) return;
  try{ await api('POST','/umrah-ops/plus/letterheads/page',{id:x.id,data:''}); delete S.lhPages[x.id]; x.has_page=false; plusLhDraw(); }catch(e){ toast(e.message); }
}
function plusLhPreview(i){
  plusLhRead(); const x=PL.lhEdit.list[i];
  printDocRaw('Sample document',`<p><b>Customer name</b> · +974 5555 0000</p><table><tr><th>Item</th><th>Qty</th><th>Amount</th></tr>${[1,2,3,4,5].map(n=>`<tr><td>Sample line ${n}</td><td>1</td><td>${esc(money(100*n))}</td></tr>`).join('')}</table><p>This is where receipts, confirmations and invoices print. Adjust the top, bottom and side spaces until the text sits inside the blank area of your letterhead, then press Save letterheads.</p>`,{...x,mt:+x.mt,mb:+x.mb,ms:+x.ms});
}

/* ── bulk actions (travel-kit.js): Umrah bookings on a trip, and visa export / print / message ── */
function plusVisaOut(kind){
  const vs=(S.visas||[]).filter(v=>PL.vsel.has(v.id));
  const cols=['Ref','Applicant','Passport','Nationality','Visa type','Visa status','Visa no.','Valid until','Payment','Balance','Mobile','Booking'];
  const rows=vs.map(v=>[v.ref,v.full_name,v.passport_no||'',v.nationality||'',v.visa_type||'',v.visa_status,v.visa_number||'',v.valid_until||'',v.pay?.status||'',v.pay?.balance||0,v.phone||'',v.booking_ref||'']);
  if(kind==='export') return TK.exportCsv(`visas-${today()}`,cols,rows);
  if(kind==='print') return TK.print(`Visa applications (${vs.length})`,cols,rows);
  TK.message(vs.map(v=>({name:v.full_name,phone:v.phone})),'Assalamu alaikum {name}, ',{cc:CC[cur()]||'974'});
}
function uoAfterRender(){
  const tb=document.querySelector('#bkTable tbody'); if(!tb||!S.dep) return;
  const bk=id=>S.dep.bookings.find(b=>String(b.id)===String(id));
  const cols=['Ref','Main contact','Mobile','Pax','Seats','Status','Family','Total','Paid','Balance'];
  const row=b=>[b.ref,b.main_name||'',b.main_phone||'',b.pax,b.seats,b.status,b.family_name||'',b.pay?.total||0,b.pay?.net||0,b.pay?.balance||0];
  TK.bulk({root:tb, key:'uoBk'+S.depId, items:'tr:has([data-fam])', id:tr=>tr.querySelector('[data-fam]').dataset.fam, checkbox:'[data-fam]', barHost:tb.closest('.card'),
    actions:[
      {label:'👪 Link as family', min:2, run:ids=>linkFamily(ids.map(Number))},
      {label:'Change status', options:[['confirm','Confirm'],['waitlist','Move to waiting list']], run:async(ids,els,to)=>{
        let ok=0, fail=[]; for(const id of ids){ try{ await api('POST','/umrah-ops/bookings/action',{id:+id,action:to}); ok++; }catch(e){ fail.push(`${bk(id)?.ref}: ${e.message}`); } }
        toast(`${ok} updated${fail.length?` · ${fail.length} not: ${fail.slice(0,3).join('; ')}`:''}`,6000); render(); }},
      {label:'💬 Message', run:ids=>TK.message(ids.map(bk).map(b=>({name:b.main_name,phone:b.main_phone})),'Assalamu alaikum {name}, ',{cc:CC[cur()]||'974'}), clear:false},
      {label:'⬇️ Export', run:ids=>TK.exportCsv(`bookings-${S.dep.departure.code||S.depId}`,cols,ids.map(bk).map(row)), clear:false},
      {label:'🖨️ Print', run:ids=>TK.print(`Bookings — ${S.dep.departure.package} ${S.dep.departure.depart_date}`,cols,ids.map(bk).map(row)), clear:false},
    ]});
}
