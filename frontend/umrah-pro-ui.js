/* ── 🧰 Umrah Pro tools screens (Phase 3) — loaded by umrah-ops.html, shown only while Travel Agency →
   🧩 Modules → Umrah Pro tools is on (S.settings.pro_enabled). Uses umrah-ops.html's helpers (S, api,
   esc, js, money, fdate, fdt, cap, toast, openModal, closeModal, fld, sel, formData, printDoc,
   render, go, today, addDays, WORKER_BASE, token). Server: /umrah-ops/pro/* (umrah-pro-routes.js).
   Bump ?v= on its <script> tag in umrah-ops.html when changing this file. ── */
const UP={afrom:'', ato:''};
const upOnUi=()=>!!S.settings?.pro_enabled;
const UP_TABS=()=>upOnUi()?[...((S.can.view_costs||S.can.departures)?[['analytics','📈 Analytics']]:[]),['pro','🧰 Pro tools']]:[];
async function upView(tab){ return tab==='analytics'?upAnalyticsPage():upProPage(); }

/* ── alerts (dashboard card + Pro tab) ── */
async function upAlertsCard(compact){
  if(!upOnUi()) return '';
  const r=await api('GET','/umrah-ops/pro/alerts').catch(()=>null); if(!r) return '';
  if(!r.alerts.length) return compact?'':'<div class="card"><h3>🔔 Alerts</h3><div class="muted">Nothing needs attention right now.</div></div>';
  const ic={bad:'🔴',warn:'🟠',info:'🔵'};
  const list=compact?r.alerts.slice(0,8):r.alerts;
  return `<div class="card" style="border-color:${r.alerts.some(a=>a.level==='bad')?'#FCA5A5':'#FCD34D'}"><h3>🔔 Needs attention (${r.alerts.length})</h3>
    ${list.map(a=>`<div style="padding:5px 0;border-bottom:1px solid var(--line);font-size:13px;cursor:pointer" onclick='upGo(${js(a.go||{})})'>${ic[a.level]||'•'} ${esc(a.text)}</div>`).join('')}
    ${compact&&r.alerts.length>8?`<div style="margin-top:6px"><a href="#" onclick="go('pro');return false">See all ${r.alerts.length}</a></div>`:''}</div>`;
}
function upGo(g){ if(g.depId){ openDep(g.depId); return; } if(g.tab) go(g.tab); }

/* ── Pro tools tab: alerts + WhatsApp automation ── */
async function upProPage(){
  const [alerts,wa,log]=await Promise.all([upAlertsCard(false),api('GET','/umrah-ops/pro/wa'),api('GET','/umrah-ops/pro/wa/log').catch(()=>({log:[]}))]);
  const c=wa.config, edit=S.can.settings;
  const evRow=(k,meta)=>{ const e=c.events[k]; return `<div class="px" data-ev="${k}"><div class="ph"><label class="f chk" style="font-size:13px;color:var(--ink)"><input type="checkbox" data-k="on"${e.on?' checked':''}${edit?'':' disabled'}> ${esc(meta.label)}</label>
    ${meta.days!=null?`<span class="muted" style="font-weight:500">— <input type="number" min="0" max="30" data-k="days" value="${e.days}" style="width:60px"${edit?'':' disabled'}> days before departure</span>`:''}</div>
    <div class="fg"><label class="f">Approved template name (blank = plain text)<input data-k="template" value="${esc(e.template)}"${edit?'':' disabled'}></label><label class="f">Language<input data-k="language" value="${esc(e.language)}"${edit?'':' disabled'}></label>
    <label class="f wide">Template variables, in order <span class="muted" style="font-weight:400">(e.g. {name}, {amount}, {ref})</span><input data-k="params" value="${esc(e.params)}"${edit?'':' disabled'}></label>
    <label class="f wide">Plain-text message <span class="muted" style="font-weight:400">— only delivered inside WhatsApp's 24-hour window; use a template for anything later</span><textarea data-k="text"${edit?'':' disabled'}>${esc(e.text)}</textarea></label></div>
    ${edit?`<div class="row" style="margin-top:6px"><input placeholder="Test to WhatsApp number" data-test style="max-width:220px"><button class="btn sm" onclick="upWaTest('${k}',this)">Send test</button></div>`:''}</div>`; };
  return `<h2>Pro tools</h2><div class="sub">Alerts, automated WhatsApp messages, seat maps (on each bus), passport reading (in the booking form) and pilgrim ID cards (on each departure).</div>
  ${alerts}
  <div class="card" id="waF"><div class="row" style="margin-bottom:8px"><h3 style="margin:0;flex:1">💬 Automated WhatsApp messages</h3>${wa.connected?'':'<span class="pill r">WhatsApp API not available</span>'}</div>
    <div class="sub">Sent from your connected WhatsApp Business number, <b>only to customers marked “agreed to WhatsApp updates”</b> on their booking or visa, and never twice for the same event. Variables: {name} {ref} {amount} {receipt} {balance} {total} {package} {date} {time} {report_time} {pickup} {ameer} {ameer_phone} {guide} {guide_phone} {visa_type} {visa_number} {agency}.</div>
    <div class="fg" style="margin-bottom:10px"><label class="f chk" style="font-size:13px;color:var(--ink)"><input type="checkbox" id="waOn"${c.enabled?' checked':''}${edit?'':' disabled'}> Automation on</label><label class="f">Default country code<input id="waCc" value="${esc(c.country_code)}"${edit?'':' disabled'}></label></div>
    ${Object.entries(wa.events).map(([k,m])=>evRow(k,m)).join('')}
    ${edit?`<div class="row"><button class="btn p" onclick="upWaSave()">Save</button><button class="btn" onclick="upWaRun()">Send today's reminders now</button><span class="err" id="waErr"></span></div>`:'<div class="muted">Only a manager can change these.</div>'}</div>
  <div class="card"><h3>Sent messages</h3>${log.log.length?`<div class="tw"><table><thead><tr><th>When</th><th>Message</th><th>For</th><th>To</th><th>Status</th></tr></thead><tbody>${log.log.map(l=>`<tr><td>${esc(fdt(l.at))}</td><td>${esc(cap(l.event))}</td><td class="mono">${esc(l.target_key)}</td><td>${esc(l.phone)}</td><td><span class="pill ${l.status==='sent'?'g':l.status==='failed'?'r':'m'}">${esc(l.status)}</span> <span class="muted">${esc(l.error||'')}</span></td></tr>`).join('')}</tbody></table></div>`:'<div class="muted">Nothing sent yet.</div>'}</div>`;
}
function upWaRead(){ const events={}; document.querySelectorAll('#waF [data-ev]').forEach(box=>{ const e={}; box.querySelectorAll('[data-k]').forEach(i=>e[i.dataset.k]=i.type==='checkbox'?i.checked:i.value); events[box.dataset.ev]=e; }); return {enabled:$('waOn').checked,country_code:$('waCc').value,events}; }
async function upWaSave(){ try{ await api('PUT','/umrah-ops/pro/wa',{config:upWaRead()}); toast('WhatsApp automation saved'); render(); }catch(e){ $('waErr').textContent=e.message; } }
async function upWaTest(ev,btn){ const ph=btn.previousElementSibling.value; try{ await api('PUT','/umrah-ops/pro/wa',{config:upWaRead()}); await api('POST','/umrah-ops/pro/wa/test',{event:ev,phone:ph}); toast('Test sent'); }catch(e){ toast(e.message,6000); } }
async function upWaRun(){ try{ const r=await api('POST','/umrah-ops/pro/wa/run',{}); toast(`${r.sent} reminder(s) sent${r.failed?`, ${r.failed} failed`:''}`); render(); }catch(e){ toast(e.message,6000); } }

/* ── analytics ── */
function upBars(rows,{value='value',label='key',fmt=v=>v,max}={}){
  if(!rows.length) return '<div class="muted">No data in this period.</div>';
  const m=max||Math.max(1,...rows.map(r=>Number(r[value])||0));
  return rows.map(r=>`<div style="display:grid;grid-template-columns:minmax(90px,170px) 1fr 90px;gap:8px;align-items:center;font-size:12.5px;margin:4px 0"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r[label])}">${esc(r[label])}</div>
    <div style="background:#EEF2F6;border-radius:5px;height:12px"><div style="width:${Math.min(100,(Number(r[value])||0)/m*100)}%;height:100%;background:var(--accent);border-radius:5px"></div></div><div style="text-align:right">${esc(fmt(r[value]))}</div></div>`).join('');
}
async function upAnalyticsPage(){
  const from=UP.afrom||addDays(today(),-180), to=UP.ato||addDays(today(),90);
  const a=await api('GET',`/umrah-ops/pro/analytics?from=${from}&to=${to}`), k=a.kpis;
  const card=(l,v,s='')=>`<div class="stat" style="cursor:default"><div class="l">${l}</div><div class="v" style="font-size:20px">${esc(v)}</div><div class="s">${esc(s)}</div></div>`;
  const maxM=Math.max(1,...a.monthly.map(m=>Math.max(m.sales,m.collected)));
  return `<div class="row" style="margin-bottom:12px"><div><h2>Analytics</h2><div class="sub" style="margin:0">Departures between the dates below.</div></div><span class="sp"></span>
    <label class="f">From<input type="date" value="${from}" onchange="UP.afrom=this.value;render()"></label><label class="f">To<input type="date" value="${to}" onchange="UP.ato=this.value;render()"></label></div>
  <div class="grid">${card('Departures',k.departures)}${card('Passengers',k.pax,`${k.bookings} bookings`)}${card('Sales',money(k.sales),`avg ${money(k.avg_booking)} / booking`)}${card('Collected',k.collection_rate+'%','of sales')}
    ${card('Average occupancy',k.occupancy+'%','of allocated seats')}${card('Cancellations',k.cancel_rate+'%')}${card('Visa turnaround',k.visa_median_days==null?'—':k.visa_median_days+' days','median, submitted → received')}${card('Visa rejections',k.visa_rejection_rate+'%')}${card('Booked ahead',k.lead_time_median==null?'—':k.lead_time_median+' days','median before departure')}</div>
  <div class="card"><h3>Occupancy by departure</h3>${upBars(a.occupancy,{label:'label',value:'pct',fmt:v=>v+'%',max:100})}</div>
  <div class="card"><h3>Monthly sales and collections</h3>${a.monthly.length?a.monthly.map(m=>`<div style="display:grid;grid-template-columns:70px 1fr 150px;gap:8px;align-items:center;font-size:12.5px;margin:6px 0"><div>${esc(m.month)}</div><div><div style="background:var(--accent);height:9px;border-radius:4px;width:${m.sales/maxM*100}%"></div><div style="background:#10B981;height:9px;border-radius:4px;margin-top:2px;width:${Math.max(0,m.collected)/maxM*100}%"></div></div><div style="text-align:right">${esc(money(m.sales))}<br><span style="color:var(--green)">${esc(money(m.collected))}</span></div></div>`).join('')+'<div class="muted" style="font-size:12px">Blue: sales (by booking date) · Green: money collected</div>':'<div class="muted">No data.</div>'}</div>
  <div class="row" style="align-items:stretch;gap:14px"><div class="card" style="flex:1;min-width:280px"><h3>Passengers by package</h3>${upBars(a.package_mix)}</div><div class="card" style="flex:1;min-width:280px"><h3>Bookings by source</h3>${upBars(a.source_mix)}</div></div>
  <div class="row" style="align-items:stretch;gap:14px"><div class="card" style="flex:1;min-width:280px"><h3>Sales by staff</h3>${upBars(a.staff,{fmt:money})}</div><div class="card" style="flex:1;min-width:280px"><h3>Booking size</h3>${upBars(a.group_sizes,{fmt:v=>v+(v===1?' booking':' bookings')})}</div></div>
  ${a.agents.length?`<div class="card"><h3>Top B2B agents</h3>${upBars(a.agents,{fmt:money})}</div>`:''}`;
}

/* ── seat map ── */
let SM=null;
async function upSeatMap(busId){
  const r=await api('GET','/umrah-ops/pro/seats?bus_id='+busId);
  SM={bus:r.bus, layout:r.layout, pax:r.passengers, seats:Object.fromEntries(r.passengers.filter(p=>p.seat_no).map(p=>[p.id,Number(p.seat_no)])), pick:null, edit:r.can_edit};
  upSmRender();
}
function upSmRender(){
  const L=SM.layout, byNo=new Map(Object.entries(SM.seats).map(([pid,no])=>[Number(no),SM.pax.find(p=>p.id===Number(pid))]));
  const col={male:'#DBEAFE',female:'#FCE7F3'};
  const seat=s=>{ const p=byNo.get(s.no); const picked=SM.pick&&p&&p.id===SM.pick;
    return `<button class="btn sm" style="width:92px;height:54px;padding:3px;white-space:normal;line-height:1.15;font-size:10.5px;${s.partner?'background:#F1F5F9;color:#94A3B8;cursor:not-allowed':p?`background:${col[p.gender]||'#E0F2FE'}`:''}${picked?';outline:2px solid var(--accent)':''}" ${s.partner?'disabled title="Partner seat"':`onclick="upSmSeat(${s.no})"`}><b>${s.no}</b><br>${s.partner?'partner':p?esc(p.full_name.split(' ').slice(0,2).join(' ')):''}${p?`<br><span style="color:var(--muted)">${esc(p.ref)}</span>`:''}</button>`; };
  const unseated=SM.pax.filter(p=>!SM.seats[p.id]);
  openModal(`<div class="mh"><h3>💺 Seat map — ${esc(SM.bus.label)}</h3><span class="muted" style="font-size:12px">${L.allocated} your seats · ${L.capacity-L.allocated} partner</span><button class="btn sm" onclick="closeModal()">✕</button></div>
  <div class="mb"><div class="row" style="align-items:flex-start;gap:18px">
    <div style="background:#F8FBFF;border:1px solid var(--line);border-radius:14px;padding:12px"><div class="muted" style="text-align:center;font-size:11px;margin-bottom:6px">▲ FRONT (driver)</div>
      ${L.rows.map(row=>`<div style="display:flex;gap:6px;margin-bottom:6px">${row.map((s,i)=>(i===L.aisleAfter?'<div style="width:22px"></div>':'')+seat(s)).join('')}</div>`).join('')}</div>
    <div style="flex:1;min-width:220px"><h3>Not seated (${unseated.length})</h3><div class="muted" style="font-size:12px;margin-bottom:6px">${SM.edit?'Tap a traveller, then a free seat. Tap a seated traveller\'s seat to pick them up again.':''}</div>
      ${unseated.map(p=>`<div style="padding:6px 8px;border:1px solid ${SM.pick===p.id?'var(--accent)':'var(--line)'};border-radius:8px;margin-bottom:5px;font-size:12.5px;cursor:pointer;background:${SM.pick===p.id?'var(--accent-soft)':'#fff'}" onclick="SM.pick=${p.id};upSmRender()"><b>${esc(p.full_name)}</b> <span class="muted">${esc(p.ref)} · ${esc(cap(p.pax_type||''))}${p.needs_seat?'':' · lap'}</span></div>`).join('')||'<div class="muted">Everyone has a seat.</div>'}
      <div class="muted" style="font-size:11.5px;margin-top:10px">🟦 male · 🩷 female · grey = partner seats</div></div></div><div class="err" id="smErr"></div></div>
  <div class="mf">${SM.edit?`<button class="btn" onclick="upSmAuto()">✨ Auto-seat families together</button><button class="btn" onclick="SM.seats={};upSmRender()">Clear all</button><span class="sp"></span><button class="btn p" onclick="upSmSave()">Save seats</button>`:''}<button class="btn" onclick="upSmPrint()">🖨️ Print</button></div>`);
}
function upSmSeat(no){
  if(!SM.edit) return;
  const holder=Object.entries(SM.seats).find(([,n])=>n===no)?.[0];
  if(holder){ delete SM.seats[holder]; SM.pick=Number(holder); }
  else if(SM.pick){ SM.seats[SM.pick]=no; SM.pick=null; }
  upSmRender();
}
async function upSmAuto(){ try{ const r=await api('POST','/umrah-ops/pro/seats/auto',{bus_id:SM.bus.id}); const cur={}; for(const [pid,no] of Object.entries(r.assignments)) if(!SM.seats[pid]) cur[pid]=no; Object.assign(SM.seats,cur); upSmRender(); }catch(e){ $('smErr').textContent=e.message; } }
async function upSmSave(){ try{ const r=await api('POST','/umrah-ops/pro/seats',{bus_id:SM.bus.id,assignments:SM.pax.map(p=>({passenger_id:p.id,seat_no:SM.seats[p.id]||''}))}); toast(`Seats saved (${r.changed} changed)`); closeModal(); render(); }catch(e){ $('smErr').textContent=e.message; } }
function upSmPrint(){ const rows=SM.pax.filter(p=>SM.seats[p.id]).sort((a,b)=>SM.seats[a.id]-SM.seats[b.id]); printDoc(`Seat plan — ${SM.bus.label}`,`<table><tr><th>Seat</th><th>Name</th><th>Booking</th><th>Type</th></tr>${rows.map(p=>`<tr><td>${SM.seats[p.id]}</td><td>${esc(p.full_name)}</td><td>${esc(p.ref)}</td><td>${esc(cap(p.pax_type||''))}</td></tr>`).join('')}</table>`); }

/* ── ID cards ── */
async function upIdCards(depId,busId){
  const r=await api('GET',`/umrah-ops/pro/idcards?departure_id=${depId}${busId?'&bus_id='+busId:''}`);
  UP.cards=r;
  const photos={};
  await Promise.all(r.cards.filter(c=>c.has_photo).map(async c=>{ try{ const x=await fetch(`${WORKER_BASE}/umrah-ops/pro/photo?passenger_id=${c.passenger_id}`,{headers:{Authorization:'Bearer '+token}}); if(x.ok){ const b=await x.blob(); photos[c.passenger_id]=await new Promise(res=>{ const fr=new FileReader(); fr.onload=()=>res(fr.result); fr.readAsDataURL(b); }); } }catch(e){} }));
  UP.photos=photos;
  const d=r.departure;
  openModal(`<div class="mh"><h3>🪪 Pilgrim ID cards — ${esc(d.package)} ${esc(fdate(d.depart_date))}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb">
    <div class="sub">${r.cards.length} travellers. Add photos where missing, then print (8 cards per A4 page).</div>
    <div class="tw"><table><thead><tr><th>Photo</th><th>Name</th><th>Passport</th><th>Booking</th><th>Bus / seat</th><th></th></tr></thead><tbody>
    ${r.cards.map(c=>`<tr><td>${photos[c.passenger_id]?`<img src="${photos[c.passenger_id]}" style="width:36px;height:44px;object-fit:cover;border-radius:4px">`:'<span class="muted">—</span>'}</td><td>${esc(c.full_name)}</td><td class="mono">${esc(c.passport_no||'')}</td><td class="mono">${esc(c.ref)}</td><td>${esc(c.bus)} ${esc(c.seat||'')}</td>
      <td>${S.can.bookings&&S.settings.files?`<label class="btn sm">📷 ${photos[c.passenger_id]?'Change':'Add'} photo<input type="file" accept="image/jpeg,image/png,image/webp" style="display:none" onchange="upPhoto(${c.passenger_id},this.files[0],${depId},${busId||0})"></label>`:''}</td></tr>`).join('')}</tbody></table></div>
    ${S.settings.files?'':'<div class="muted" style="margin-top:8px">Photo storage isn\'t set up on the server yet — cards print without photos.</div>'}</div>
    <div class="mf"><button class="btn" onclick="closeModal()">Close</button><button class="btn p" onclick="upPrintCards()">🖨️ Print cards</button></div>`);
}
async function upPhoto(pid,file,depId,busId){ if(!file) return; if(file.size>3*1024*1024) return toast('Photo must be under 3 MB.'); try{ await api('PUT',`/umrah-ops/pro/photo?passenger_id=${pid}`,file,file.type); toast('Photo saved'); upIdCards(depId,busId); }catch(e){ toast(e.message); } }
function upPrintCards(){
  const r=UP.cards, d=r.departure, a=r.agency;
  const w=window.open('','_blank'); if(!w) return toast('Allow pop-ups to print.');
  const card=c=>`<div class="c"><div class="h">${esc(a.name||'')}<span>${esc(d.package)} · ${esc(fdate(d.depart_date))}</span></div><div class="b">
    <div class="p">${UP.photos[c.passenger_id]?`<img src="${UP.photos[c.passenger_id]}">`:'<div class="np">PHOTO</div>'}</div>
    <div class="t"><div class="n">${esc(c.full_name)}</div><div>Passport <b>${esc(c.passport_no||'—')}</b></div><div>${esc(c.nationality||'')} ${c.gender?'· '+esc(cap(c.gender)):''}</div><div>Group <b>${esc(c.ref)}</b> · ${esc(c.bus)}${c.seat?' · seat '+esc(c.seat):''}${c.room?' · room '+esc(c.room):''}</div>${c.blood_group?`<div>Blood group <b>${esc(c.blood_group)}</b></div>`:''}
    <div class="s">Makkah: ${esc(d.makkah_hotel||'—')}<br>Madinah: ${esc(d.madinah_hotel||'—')}</div></div></div>
    <div class="f">Ameer ${esc(d.ameer||'')} ${esc(d.ameer_phone||'')} · Guide ${esc(d.guide||'')} ${esc(d.guide_phone||'')}<br>Emergency ${esc(c.emergency||'')} · Office ${esc(a.phone||'')}</div></div>`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>ID cards</title><style>@page{size:A4;margin:10mm}body{font:10px Arial,sans-serif;margin:0}.g{display:grid;grid-template-columns:1fr 1fr;gap:6mm}.c{border:1.5px solid #0369A1;border-radius:3mm;height:62mm;overflow:hidden;page-break-inside:avoid;display:flex;flex-direction:column}
    .h{background:#0369A1;color:#fff;padding:2mm 3mm;font-weight:bold;font-size:11px;display:flex;justify-content:space-between}.h span{font-weight:normal}.b{display:flex;gap:3mm;padding:3mm;flex:1}.p img,.np{width:24mm;height:30mm;object-fit:cover;border:1px solid #ccc;border-radius:2mm}.np{display:flex;align-items:center;justify-content:center;color:#aaa}
    .n{font-size:13px;font-weight:bold;margin-bottom:1.5mm}.t div{margin-bottom:.8mm}.s{color:#444;margin-top:1.5mm}.f{background:#E0F2FE;padding:1.5mm 3mm;font-size:9px}@media print{button{display:none}}</style></head><body>
    <div class="g">${r.cards.map(card).join('')}</div><p><button onclick="print()">Print</button></p></body></html>`);
  w.document.close();
}

/* ── reading a passport into the booking form ── */
function upScanButton(i){ return upOnUi()&&S.settings.ai_reading?`<label class="btn sm" title="Read the passport data page">📷 Read passport<input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style="display:none" onchange="upReadPassport(${i},this.files[0])"></label>`:''; }
async function upReadPassport(i,file){
  if(!file) return; if(file.size>8*1024*1024) return toast('File is larger than 8 MB.');
  toast('Reading passport…',8000);
  try{
    const r=await api('POST','/umrah-ops/pro/scan?kind=passport',file,file.type||'image/jpeg');
    pxRead(); const p=BF.px[i];
    for(const [k,v] of Object.entries(r.fields)) if(v&&['full_name','passport_no','nationality','dob','gender','passport_expiry'].includes(k)) p[k]=v;
    p._scan={verified:r.verified,warnings:r.warnings}; if(r.scan_key) p.passport_scan_key=r.scan_key;
    pxRender(); toast(r.mrz_valid?'Passport read ✓ — machine-readable zone verified. Please check the details.':'Passport read — please check every field against the passport.',6000);
  }catch(e){ toast(e.message,6000); }
}
function upScanNote(p){
  if(!p?._scan) return '';
  const v=p._scan.verified, ok=Object.keys(v).filter(k=>v[k]);
  return `<div style="font-size:12px;margin:-2px 0 8px;color:${p._scan.warnings.length?'var(--amber)':'var(--green)'}">${ok.length?'✓ Verified from the passport\'s machine-readable zone: '+ok.map(k=>k.replace('_',' ')).join(', ')+'. ':''}${esc(p._scan.warnings.join(' '))}</div>`;
}
async function upReadVisa(id){
  try{ const r=await api('POST',`/umrah-ops/pro/scan?kind=visa&visa_id=${id}`,{});
    const f=$('vsF'); if(f){ if(r.fields.visa_number) f.querySelector('[name=visa_number]').value=r.fields.visa_number; if(r.fields.valid_until) f.querySelector('[name=valid_until]').value=r.fields.valid_until; }
    $('vdErr').innerHTML=`<span style="color:${r.warnings.length?'var(--amber)':'var(--green)'}">${r.passport_match?'✓ Passport number matches the application. ':''}${esc(r.warnings.join(' '))||'Read — check and press Save status.'}</span>`;
  }catch(e){ $('vdErr').textContent=e.message; }
}
