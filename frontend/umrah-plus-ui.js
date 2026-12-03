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
  el.innerHTML=`<b>${n} selected</b><button class="btn sm p" onclick="plusVisaBatch()">📦 Submit as batch…</button><select id="vBulkSt" style="width:auto"><option value="">Set status…</option><option value="submitted">Submitted</option><option value="awaiting">Awaiting result</option></select><button class="btn sm" onclick="plusVisaBulkStatus()">Apply</button><button class="btn sm" onclick="PL.vsel.clear();render()">Clear</button>`;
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
