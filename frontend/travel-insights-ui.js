/* ── 🧾 TRAVEL INSIGHTS (travel agency accounts) ──────────────────────────────────────────────────
   Everything here is read from the Worker's D1 store (cloudflare-worker/travel-insights*.js,
   /travel-insights/*) — no NocoDB reads:
     • lead → 🧾 Customer card (tiRenderDetail): photo (upload) or initials, customer code
       (LV-AE-00012), phone with country flag, "Not Saved" / "Saved" contact, route with destination
       country, travel date (a range shows its first day), lowest fare shared (editable), when the
       customer last wrote on WhatsApp and when the team last replied (+ first reply time), and
       ⏰ Follow-ups with a date & time (reminders are pushed / emailed by the Worker when due).
     • Today page → 🌍 Enquiries by country (tiRenderCountries): by the customer's phone country or the
       destination country, date range, per-day bars, click a country for its full enquiry list,
       click a day for that day, CSV export. Owner / admins only.
     • 'travel_followup_due' realtime events → toast + browser notification (tiOnFollowupDue).
   Uses dashboard.html globals: $id, esc, CONFIG, sessionToken, clientRecord, showToast, allLeads,
   openDetail, seesAllLeads, teamMemberName, TODAY. Bump ?v= on its <script> tag when changing. */

function tiIsTravel(){ return typeof clientRecord!=='undefined'&&!!clientRecord&&(clientRecord.industry==='travel'||clientRecord.ta_enabled==='Yes'); }
async function tiApi(path, opts={}){
  const headers={'Authorization':'Bearer '+sessionToken, ...(opts.body&&!(opts.body instanceof FormData)?{'Content-Type':'application/json'}:{})};
  const r=await fetch(`${CONFIG.WORKER_BASE}/travel-insights/${path}`, {...opts, headers:{...headers, ...(opts.headers||{})}});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
  return d;
}
const tiColors=['#2563EB','#7C3AED','#DB2777','#EA580C','#059669','#0891B2','#4F46E5','#B45309'];
function tiInitials(name, phone){
  const n=String(name||'').trim();
  if(n&&!/^\+?\d[\d\s]*$/.test(n)) return n.split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase();
  return String(phone||'').replace(/\D/g,'').slice(-2)||'?';
}
function tiColor(seed){ let h=0; for(const ch of String(seed||'')) h=(h*31+ch.charCodeAt(0))>>>0; return tiColors[h%tiColors.length]; }
function tiAvatar(p, size=56){
  const ini=esc(tiInitials(p.name, p.phone));
  if(p.photo_url) return `<img class="ti-av" style="width:${size}px;height:${size}px" src="${esc(p.photo_url)}" alt="" data-ini="${ini}" data-bg="${tiColor(p.phone)}" onerror="tiImgFail(this)">`;
  return `<span class="ti-av" style="width:${size}px;height:${size}px;font-size:${Math.round(size*.36)}px;background:${tiColor(p.phone)}">${ini}</span>`;
}
function tiImgFail(img){ const s=document.createElement('span'); s.className='ti-av'; s.style.cssText=img.style.cssText+';background:'+img.dataset.bg; s.textContent=img.dataset.ini; img.replaceWith(s); }
function tiWhen(iso){
  if(!iso) return '—';
  const d=new Date(iso); if(isNaN(d)) return '—';
  const s=d.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  const mins=Math.round((Date.now()-d.getTime())/60000);
  const ago=mins<1?'just now':mins<60?`${mins} min ago`:mins<1440?`${Math.round(mins/60)} h ago`:`${Math.round(mins/1440)} d ago`;
  return `${esc(s)} <span class="ti-mut">(${ago})</span>`;
}
function tiDur(secs){ if(secs==null||secs==='') return '—'; const s=Number(secs); return s<60?`${s}s`:s<3600?`${Math.round(s/60)} min`:`${(s/3600).toFixed(1)} h`; }
function tiDateLong(d){ if(!d) return ''; return new Date(d+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}); }
function tiDaysTo(d){ if(!d) return ''; const n=Math.round((Date.parse(d+'T00:00:00Z')-Date.parse(TODAY+'T00:00:00Z'))/864e5); return n===0?'today':n>0?`in ${n} day${n===1?'':'s'}`:`${-n} day${n===-1?'':'s'} ago`; }

function tiInjectStyle(){
  if($id('tiStyle')) return;
  const st=document.createElement('style'); st.id='tiStyle';
  st.textContent=`.ti-card{border:1px solid var(--border,#E5E7EB);border-radius:12px;padding:14px;margin:12px 0;background:var(--card,#fff)}
.ti-head{display:flex;gap:12px;align-items:center}.ti-av{border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-weight:700;object-fit:cover;flex:none}
.ti-code{font-family:ui-monospace,monospace;font-size:12px;background:#EEF2FF;color:#3730A3;padding:2px 8px;border-radius:6px;font-weight:700}
.ti-pill{display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px}.ti-ns{background:#FEF3C7;color:#92400E}.ti-ok{background:#DCFCE7;color:#166534}.ti-wait{background:#FEE2E2;color:#991B1B}
.ti-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-top:12px}.ti-box{background:var(--bg2,#F9FAFB);border-radius:10px;padding:10px}
.ti-lbl{font-size:11px;color:#6B7280;font-weight:600;text-transform:uppercase;letter-spacing:.03em}.ti-val{font-size:14px;font-weight:600;margin-top:3px}.ti-mut{color:#6B7280;font-weight:400;font-size:12px}
.ti-fu{display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px dashed var(--border,#E5E7EB)}.ti-fu.over b{color:#B91C1C}
.ti-bar{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;cursor:pointer}.ti-bar:hover,.ti-bar.sel{background:#EEF2FF}
.ti-bar .ti-fill{height:8px;border-radius:4px;background:#6366F1}.ti-days{display:flex;align-items:flex-end;gap:2px;height:70px;margin:8px 0}
.ti-days span{flex:1;background:#A5B4FC;border-radius:2px 2px 0 0;min-height:2px;cursor:pointer}.ti-days span:hover,.ti-days span.sel{background:#4F46E5}
.ti-tbl{width:100%;border-collapse:collapse;font-size:12px}.ti-tbl th,.ti-tbl td{padding:6px;border-bottom:1px solid var(--border,#E5E7EB);text-align:left;white-space:nowrap}.ti-tbl tr{cursor:pointer}.ti-tbl tbody tr:hover{background:#F9FAFB}@media(max-width:760px){.ti-cgrid{grid-template-columns:1fr!important}}`;
  document.head.appendChild(st);
}

/* ── Customer card ───────────────────────────────────────────────────────────────────────────── */
let _tiLead=null, _tiFareEdit=false;
async function tiRenderDetail(lead){
  const el=$id('detailTravelInsights'); if(!el) return;
  if(!lead||!tiIsTravel()){ el.style.display='none'; el.innerHTML=''; return; }
  tiInjectStyle();
  _tiLead=Number(lead.Id); _tiFareEdit=false;
  el.style.display='';
  el.innerHTML=`<div class="ti-card"><div class="ti-mut">Loading customer details…</div></div>`;
  try{
    const qs=new URLSearchParams({lead_id:lead.Id, phone:lead.Phone||'', created_at:lead.CreatedAt||lead.Date||''});
    const d=await tiApi('profile?'+qs);
    if(_tiLead!==Number(lead.Id)) return;            // another lead was opened meanwhile
    tiPaint(d.profile, d.followups||[]);
  }catch(e){ el.innerHTML=`<div class="ti-card"><div class="ti-mut">Customer details unavailable: ${esc(e.message)}</div></div>`; }
}
function tiPaint(p, fus){
  const el=$id('detailTravelInsights'); if(!el||!p) return;
  const id=Number(p.lead_id);
  const fare=p.lowest_fare!=null?`${esc(p.fare_currency||'')} ${Number(p.lowest_fare).toLocaleString('en-GB',{maximumFractionDigits:2})}`:'';
  const route=p.origin&&p.destination?`${esc(p.origin)} ✈ ${esc(p.destination)}`:esc(p.route||'');
  const open=fus.filter(f=>f.status==='scheduled'), now=new Date().toISOString();
  const defDue=new Date(Date.now()+864e5); defDue.setHours(10,0,0,0);
  const local=d=>new Date(d.getTime()-d.getTimezoneOffset()*6e4).toISOString().slice(0,16);
  el.innerHTML=`<div class="ti-card">
    <div class="ti-head">
      <label style="cursor:pointer;position:relative" title="Upload a profile photo">${tiAvatar(p,56)}
        <input type="file" accept="image/jpeg,image/png,image/webp" style="display:none" onchange="tiUploadPhoto(${id},this.files[0])"></label>
      <div style="min-width:0;flex:1">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><b style="font-size:15px">${esc(p.name||'Unknown customer')}</b>
          <span class="ti-code" title="Customer ID">${esc(p.customer_code)}</span>
          ${p.awaiting_reply?'<span class="ti-pill ti-wait">Waiting for reply</span>':''}</div>
        <div style="margin-top:4px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span>${esc(p.phone_flag)} ${esc(p.phone_display||'No number')}</span><span class="ti-mut">${esc(p.phone_country)}</span>
          ${p.saved?`<span class="ti-pill ti-ok">✓ Saved</span>`:`<span class="ti-pill ti-ns">Not Saved</span><button class="btn btn-secondary btn-sm" onclick="tiSaveContact(${id})">Save contact</button>`}
        </div>
      </div>
    </div>
    <div class="ti-grid">
      <div class="ti-box"><div class="ti-lbl">Route</div><div class="ti-val">${route||'<span class="ti-mut">Not known yet</span>'}</div>
        ${p.dest_country?`<div class="ti-mut">${esc(p.dest_flag)} Destination: ${esc(p.dest_country)}</div>`:''}</div>
      <div class="ti-box"><div class="ti-lbl">Travel date</div><div class="ti-val">${p.travel_date?esc(tiDateLong(p.travel_date)):'<span class="ti-mut">Not known yet</span>'}</div>
        ${p.travel_date?`<div class="ti-mut">${esc(tiDaysTo(p.travel_date))}${p.return_date?' · back '+esc(tiDateLong(p.return_date)):''}</div>`:''}</div>
      <div class="ti-box"><div class="ti-lbl">Lowest fare shared</div>
        ${_tiFareEdit?`<div style="display:flex;gap:4px;margin-top:4px"><select id="tiFareCur" class="form-input" style="width:76px">${['AED','SAR','INR','QAR','OMR','KWD','BHD','USD'].map(c=>`<option${c===(p.fare_currency||'AED')?' selected':''}>${c}</option>`).join('')}</select>
          <input id="tiFareAmt" class="form-input" type="number" min="0" step="any" value="${p.lowest_fare??''}" style="width:100px"></div>
          <input id="tiFareNote" class="form-input" placeholder="Airline / note" value="${esc(p.fare_note||'')}" style="margin-top:4px">
          <div style="margin-top:4px"><button class="btn btn-primary btn-sm" onclick="tiSaveFare(${id})">Save</button> <button class="btn btn-secondary btn-sm" onclick="_tiFareEdit=false;tiPaint(_tiLastP,_tiLastF)">Cancel</button></div>`
        :`<div class="ti-val">${fare||'<span class="ti-mut">None yet</span>'} <button class="tc-ic" title="Edit" aria-label="Edit lowest fare" onclick="_tiFareEdit=true;tiPaint(_tiLastP,_tiLastF)">✏️</button></div>
          ${p.fare_note?`<div class="ti-mut">${esc(p.fare_note)}</div>`:''}${p.fare_at?`<div class="ti-mut">${tiWhen(p.fare_at)}</div>`:''}`}</div>
      <div class="ti-box"><div class="ti-lbl">WhatsApp</div>
        <div style="font-size:12px;margin-top:3px">💬 Customer wrote: ${tiWhen(p.last_in_at)}</div>
        <div style="font-size:12px;margin-top:2px">↩️ Team replied: ${tiWhen(p.last_out_at)}</div>
        ${p.last_agent_at?`<div style="font-size:12px;margin-top:2px">👤 ${esc(p.last_agent_name||'Agent')}: ${tiWhen(p.last_agent_at)}</div>`:''}
        <div class="ti-mut" style="margin-top:2px">First reply: ${tiDur(p.first_reply_secs)} · ${Number(p.msgs_in)||0} in / ${Number(p.msgs_out)||0} out</div></div>
    </div>
    <div style="margin-top:12px"><div class="ti-lbl">⏰ Follow-ups</div>
      ${open.length?open.map(f=>`<div class="ti-fu${f.due_at<now?' over':''}"><b>${esc(new Date(f.due_at).toLocaleString('en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}</b>
        <span style="flex:1">${esc(f.note||'')}${f.assignee?` <span class="ti-mut">· ${esc(typeof teamMemberName==='function'?teamMemberName(f.assignee):f.assignee)}</span>`:''}</span>
        <button class="btn btn-secondary btn-sm" onclick="tiFollowupSet(${id},${f.id},'done')">✓ Done</button>
        <button class="tc-ic" title="Cancel" aria-label="Cancel follow-up" onclick="tiFollowupSet(${id},${f.id},'cancelled')">✖</button></div>`).join(''):'<div class="ti-mut" style="margin:4px 0">No follow-up scheduled.</div>'}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
        <input id="tiFuDue" type="datetime-local" class="form-input" style="width:auto" value="${local(defDue)}">
        <input id="tiFuNote" class="form-input" placeholder="What to follow up (optional)" style="flex:1;min-width:160px">
        <button class="btn btn-primary btn-sm" onclick="tiAddFollowup(${id})">+ Schedule</button></div>
      <div class="ti-mut" style="margin-top:4px">You get a notification (and an email) when it is due.</div>
    </div>
  </div>`;
  _tiLastP=p; _tiLastF=fus;
}
let _tiLastP=null, _tiLastF=[];
async function tiPatch(body){ const d=await tiApi('profile',{method:'PATCH', body:JSON.stringify(body)}); _tiLastP=d.profile; _tiFareEdit=false; tiPaint(d.profile,_tiLastF); }
async function tiSaveContact(id){ try{ await tiPatch({lead_id:id, saved:true}); showToast('Contact marked as saved'); }catch(e){ showToast(e.message,'err'); } }
async function tiSaveFare(id){
  const amt=$id('tiFareAmt')?.value;
  try{ await tiPatch({lead_id:id, lowest_fare:amt===''?'':Number(amt), fare_currency:$id('tiFareCur')?.value, fare_note:$id('tiFareNote')?.value||''}); showToast('Lowest fare saved'); }catch(e){ showToast(e.message,'err'); }
}
async function tiUploadPhoto(id, file){
  if(!file) return;
  const fd=new FormData(); fd.append('lead_id',id); fd.append('file',file);
  try{ const d=await tiApi('photo',{method:'POST', body:fd}); _tiLastP=d.profile; tiPaint(d.profile,_tiLastF); showToast('Photo updated'); }catch(e){ showToast(e.message,'err'); }
}
async function tiAddFollowup(id){
  const v=$id('tiFuDue')?.value; if(!v){ showToast('Pick a date and time','err'); return; }
  try{
    await tiApi('followups',{method:'POST', body:JSON.stringify({lead_id:id, due_at:new Date(v).toISOString(), note:$id('tiFuNote')?.value||''})});
    showToast('Follow-up scheduled'); tiRefreshFollowups(id);
  }catch(e){ showToast(e.message,'err'); }
}
async function tiFollowupSet(id, fid, status){
  try{ await tiApi('followups/'+fid,{method:'PATCH', body:JSON.stringify({status})}); tiRefreshFollowups(id); }catch(e){ showToast(e.message,'err'); }
}
async function tiRefreshFollowups(id){
  const d=await tiApi('followups?lead_id='+id).catch(()=>({followups:[]}));
  _tiLastF=d.followups||[]; if(_tiLastP&&Number(_tiLastP.lead_id)===Number(id)) tiPaint(_tiLastP,_tiLastF);
}
// Realtime: a follow-up fell due (worker runTravelFollowupReminders).
function tiOnFollowupDue(msg){
  if(msg.assignee&&typeof myEmail!=='undefined'&&myEmail&&String(msg.assignee).toLowerCase()!==String(myEmail).toLowerCase()&&!(typeof seesAllLeads==='function'&&seesAllLeads())) return;
  showToast(`${msg.title||'⏰ Follow-up due'}${msg.body?' — '+msg.body:''}`);
  try{ if('Notification' in window&&Notification.permission==='granted'){ const n=new Notification(msg.title||'⏰ Follow-up due',{body:msg.body||'',tag:'tifu'+msg.followup_id}); n.onclick=()=>{ window.focus(); if(msg.lead_id&&typeof openDetail==='function') openDetail(Number(msg.lead_id)); }; } }catch(e){}
}

/* ── 🌍 Enquiries by country (Today page) ────────────────────────────────────────────────────── */
let _tiC=(()=>{ try{ return {by:'phone',days:'30',from:'',to:'',country:null,day:'',...JSON.parse(localStorage.getItem('lv_ti_country')||'{}'),country:null,day:''}; }catch(e){ return {by:'phone',days:'30',from:'',to:'',country:null,day:''}; } })();
function tiCSave(){ try{ localStorage.setItem('lv_ti_country',JSON.stringify({by:_tiC.by,days:_tiC.days,from:_tiC.from,to:_tiC.to})); }catch(e){} }
function tiCRange(){
  if(_tiC.days==='custom'&&_tiC.from&&_tiC.to) return {from:_tiC.from,to:_tiC.to};
  const n=Number(_tiC.days)||30; const to=TODAY; const from=new Date(Date.parse(to+'T00:00:00Z')-(n-1)*864e5).toISOString().slice(0,10);
  return {from,to};
}
// The Today page is rebuilt on every leads refresh: it puts the last card back at once
// (tiCountriesCached) and the numbers are fetched again at most once a minute unless a filter changed.
let _tiCHtml='', _tiCAt=0, _tiCData=null;
function tiCountriesCached(){ return _tiCHtml; }
async function tiRenderCountries({auto=false}={}){
  const el=$id('tvCountryInsights'); if(!el) return;
  if(!tiIsTravel()||(typeof seesAllLeads==='function'&&!seesAllLeads())){ el.style.display='none'; return; }
  tiInjectStyle(); el.style.display='';
  const r=tiCRange();
  const qs=new URLSearchParams({by:_tiC.by, from:r.from, to:r.to, ...(_tiC.country!=null?{country:_tiC.country}:{})});
  if(auto&&_tiCHtml&&Date.now()-_tiCAt<60000) return;
  if(!_tiCHtml) el.innerHTML='<div class="ti-mut">🌍 Loading enquiries by country…</div>';
  let s;
  try{ s=await tiApi('countries?'+qs); _tiCAt=Date.now(); }catch(e){ el.innerHTML=`<div class="ti-mut">🌍 Enquiries by country unavailable: ${esc(e.message)}</div>`; return; }
  _tiCData=s;
  const max=Math.max(1,...s.countries.map(c=>c.enquiries)), dmax=Math.max(1,...s.daily.map(d=>d.enquiries));
  const sel=_tiC.country, selC=sel!=null?s.countries.find(c=>c.iso===sel):null;
  // Every day in the range, zero days included, so the bars line up with the calendar.
  const days=[]; for(let d=r.from; d<=r.to; d=new Date(Date.parse(d+'T00:00:00Z')+864e5).toISOString().slice(0,10)) days.push(d);
  const byDay=Object.fromEntries(s.daily.map(d=>[d.day,d.enquiries]));
  el.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <div><b>🌍 Enquiries by country</b> <span class="ti-mut">${esc(tiDateLong(r.from))} – ${esc(tiDateLong(r.to))}</span></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <select class="form-input" style="width:auto" onchange="_tiC.by=this.value;_tiC.country=null;_tiC.day='';tiCSave();tiRenderCountries()">
          <option value="phone"${_tiC.by==='phone'?' selected':''}>Customer country (phone code)</option>
          <option value="destination"${_tiC.by==='destination'?' selected':''}>Destination country</option></select>
        <select class="form-input" style="width:auto" onchange="_tiC.days=this.value;_tiC.day='';tiCSave();tiRenderCountries()">
          ${[['1','Today'],['7','Last 7 days'],['30','Last 30 days'],['90','Last 90 days'],['365','Last 12 months'],['custom','Custom…']].map(([v,l])=>`<option value="${v}"${_tiC.days===v?' selected':''}>${l}</option>`).join('')}</select>
        ${_tiC.days==='custom'?`<input type="date" class="form-input" style="width:auto" value="${esc(_tiC.from||r.from)}" onchange="_tiC.from=this.value;tiCSave();tiRenderCountries()">
          <input type="date" class="form-input" style="width:auto" value="${esc(_tiC.to||r.to)}" onchange="_tiC.to=this.value;tiCSave();tiRenderCountries()">`:''}
      </div></div>
    <div style="display:grid;grid-template-columns:minmax(220px,1fr) 2fr;gap:16px;margin-top:10px" class="ti-cgrid">
      <div>
        <div class="ti-bar${sel==null?' sel':''}" onclick="_tiC.country=null;_tiC.day='';tiRenderCountries()"><b style="flex:1">🌐 All countries</b><b>${s.total}</b></div>
        ${s.countries.length?s.countries.map(c=>`<div class="ti-bar${sel===c.iso?' sel':''}" onclick="_tiC.country='${esc(c.iso)}';_tiC.day='';tiRenderCountries()" title="${c.quoted} quoted · ${c.saved} saved · avg first reply ${tiDur(c.avg_reply_secs)}">
          <span style="width:130px;overflow:hidden;text-overflow:ellipsis">${esc(c.iso?c.flag:'🏳️')} ${esc(c.iso?c.name:'Unknown')}</span>
          <span style="flex:1"><span class="ti-fill" style="display:block;width:${Math.max(3,Math.round(c.enquiries/max*100))}%"></span></span><b>${c.enquiries}</b></div>`).join(''):'<div class="ti-mut" style="padding:8px">No enquiries in this period.</div>'}
      </div>
      <div>
        <div class="ti-mut">${selC?`${esc(selC.flag)} ${esc(selC.name)}: ${selC.enquiries} enquiries · ${selC.quoted} quoted · ${selC.saved} saved · first reply ${tiDur(selC.avg_reply_secs)}`:sel!=null?'Unknown country':`All countries: ${s.total} enquiries`} — per day${_tiC.day?` · <b>${esc(tiDateLong(_tiC.day))}</b> <a href="#" onclick="_tiC.day='';tiRenderCountries();return false">clear day</a>`:' (click a day)'}</div>
        <div class="ti-days">${days.slice(-120).map(d=>`<span class="${_tiC.day===d?'sel':''}" style="height:${Math.round((byDay[d]||0)/dmax*100)}%" title="${esc(tiDateLong(d))}: ${byDay[d]||0}" onclick="_tiC.day='${d}';tiRenderCountries()"></span>`).join('')}</div>
        <div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:13px">Enquiries</b>
          <button class="btn btn-secondary btn-sm" onclick="tiCountryCsv()">📥 Export CSV</button></div>
        <div id="tiCList" style="max-height:340px;overflow:auto;margin-top:6px"><div class="ti-mut">Loading…</div></div>
      </div></div>`;
  _tiCHtml=el.innerHTML;
  tiLoadCountryList();
}
function tiListQs(){
  const r=tiCRange();
  return new URLSearchParams({by:_tiC.by, from:r.from, to:r.to, ...(_tiC.day?{day:_tiC.day}:{}), ...(_tiC.country!=null?{country:_tiC.country||'UNKNOWN'}:{})});
}
async function tiLoadCountryList(){
  const box=$id('tiCList'); if(!box) return;
  try{
    const d=await tiApi('list?'+tiListQs());
    box.innerHTML=d.rows.length?`<table class="ti-tbl"><thead><tr><th>Customer</th><th>Phone</th><th>Route</th><th>Travel</th><th>Lowest fare</th><th>Last message</th><th>Date</th></tr></thead><tbody>
      ${d.rows.map(x=>`<tr onclick="tiOpenLead(${x.lead_id})"><td><span class="ti-code">${esc(x.customer_code)}</span> ${esc(x.name||'')}</td>
        <td>${esc(x.phone_flag)} ${esc(x.phone_display)} ${x.saved?'':'<span class="ti-pill ti-ns">Not Saved</span>'}</td>
        <td>${esc(x.route||'')}${x.dest_country?` <span class="ti-mut">${esc(x.dest_flag)} ${esc(x.dest_country)}</span>`:''}</td>
        <td>${esc(x.travel_date?tiDateLong(x.travel_date):'')}</td><td>${x.lowest_fare!=null?esc(x.fare_currency+' '+x.lowest_fare):''}</td>
        <td>${x.awaiting_reply?'<span class="ti-pill ti-wait">Waiting</span> ':''}${x.last_in_at?esc(new Date(x.last_in_at).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})):''}</td>
        <td>${esc(tiDateLong(x.created_day))}</td></tr>`).join('')}</tbody></table>`:'<div class="ti-mut">No enquiries.</div>';
    const card=$id('tvCountryInsights'); if(card) _tiCHtml=card.innerHTML;
  }catch(e){ box.innerHTML=`<div class="ti-mut">${esc(e.message)}</div>`; }
}
function tiOpenLead(id){
  if(typeof allLeads!=='undefined'&&allLeads.some(l=>Number(l.Id)===Number(id))) openDetail(Number(id));
  else showToast('This enquiry is not in the loaded leads list — search for it in Leads.','err');
}
async function tiCountryCsv(){
  try{
    const r=await fetch(`${CONFIG.WORKER_BASE}/travel-insights/list?${tiListQs()}&format=csv&limit=2000`,{headers:{'Authorization':'Bearer '+sessionToken}});
    if(!r.ok) throw new Error('HTTP '+r.status);
    const blob=await r.blob(), a=document.createElement('a');
    a.href=URL.createObjectURL(blob); a.download=`enquiries-${_tiC.country||'all'}-${tiCRange().from}.csv`; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }catch(e){ showToast('Export failed: '+e.message,'err'); }
}
