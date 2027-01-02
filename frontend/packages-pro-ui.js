/* ══════════════════════════════════════════════════════════════════════════════════════════════
   📦 TRAVEL PACKAGES PRO — the "Travel Packages Pro" tab of travel-agency.html (worker routes:
   /packages-pro/*, packages-pro-routes.js). The tab and everything in it stay hidden until the
   add-on is activated in 🧩 Modules (owner or CRM admin only). It reads the existing 📦 Packages
   catalogue but never edits it; a Pro booking can also be copied into 🎫 Bookings.

   Uses travel-agency.html's own helpers: $id, esc, escAttr, fmtMoney, ncAuthHeaders, CONFIG,
   clientRecord, _taPackages, taCreate, taLoad.
   ══════════════════════════════════════════════════════════════════════════════════════════════ */
const _tpp={st:null, ov:null, sub:'overview', busy:false, cache:{}};
const TPP_SUBS=[
  {key:'overview', label:'📊 Overview', needs:[]},
  {key:'pricing',  label:'💹 Pricing & Quotes', needs:['live_price']},
  {key:'departures',label:'💺 Departures & Bookings', needs:['allotment']},
  {key:'ops',      label:'🧾 Ops Tasks', needs:['booking_ops']},
  {key:'leads',    label:'🎯 Leads & Demand', needs:['interest']},
  {key:'money',    label:'📊 P&L & Instalments', needs:['pnl']},
  {key:'trip',     label:'🧭 Trip & Messages', needs:['trip_messages']},
  {key:'agents',   label:'🤝 Sub-agents', needs:['subagents']},
  {key:'settings', label:'⚙️ Settings', needs:[]},
];
// On by default for travel accounts (blank = on); an explicit "No" turns it off — worker tppSwitchOn.
function tppOnLocal(){ const v=String(clientRecord?.pkg_pro_enabled||'').trim().toLowerCase(); return v==='yes'||(v===''&&clientRecord?.industry==='travel'); }
function tppRefreshTab(){ const t=$id('taTppTab'); if(t) t.style.display=tppOnLocal()?'':'none'; }
async function tppApi(path,opts={}){
  const r=await fetch(`${CONFIG.WORKER_BASE}${path}`,{...opts,headers:ncAuthHeaders({'Content-Type':'application/json'})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(d.error||('HTTP '+r.status)),{data:d,status:r.status});
  return d;
}
const tppF=k=>!!_tpp.st?.features?.[k];
const tppMgr=()=>_tpp.st?.role==='manager';
const tppCur=()=>_tpp.ov?.currency||'';
const tppMoney=v=>`${tppCur()?tppCur()+' ':''}${fmtMoney(v)}`;
function tppMsg(id,text,err){ const m=$id(id); if(!m) return; m.textContent=text; m.className='save-msg'+(err?' err':''); }
function tppPkgOptions(sel=''){
  return (_tpp.ov?.packages||[]).map(p=>`<option value="${escAttr(p.package_id)}" ${String(sel)===String(p.package_id)?'selected':''}>${esc(p.name)}</option>`).join('');
}

/* ── 🧩 Modules card ── */
function renderTppModuleCard(){
  return `<div class="card" style="max-width:760px;margin-top:16px"><div id="taTppCard"><div style="color:var(--muted);font-size:13px">Loading…</div></div></div>`;
}
async function tppLoadModuleCard(){
  const box=$id('taTppCard'); if(!box) return;
  let st;
  try{ st=await tppApi('/packages-pro/settings'); }
  catch(e){ box.innerHTML=`<div style="color:var(--red);font-size:13px">Couldn't load Travel Packages Pro: ${esc(e.message)}</div>`; return; }
  _tpp.st=st; clientRecord.pkg_pro_enabled=st.enabled?'Yes':'No'; tppRefreshTab();
  const n=Object.values(st.features||{}).filter(Boolean).length;
  box.innerHTML=`<div style="display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap">
    <div style="font-size:30px">📦</div>
    <div style="flex:1;min-width:240px"><div style="font-family:var(--disp);font-weight:700;font-size:15px">Travel Packages Pro ${st.enabled?`<span class="chip" style="background:#D1FAE5;color:#047857">Active · ${n}/16 features</span>`:'<span class="chip">Off</span>'}</div>
      <div style="font-size:13px;color:var(--muted);margin-top:6px;line-height:1.5">16 connected package tools in one switch: live-priced packages and a package builder in chat, seat &amp; room allotments with release alerts, package interest scored into your leads and sent to Meta per package, bookings that create the ops tasks and visa pack, package P&amp;L with instalment plans, day-by-day trip messages and group broadcasts, post-trip reviews shown as a rating, repeat-traveller offers, demand analytics and sub-agent commissions. Your existing Packages stay exactly as they are.</div></div>
    <div style="display:flex;flex-direction:column;gap:8px;align-items:flex-end">
      ${st.enabled?`<button class="btn btn-primary" onclick="renderAgencySubPage('pkgpro')">Open Packages Pro →</button>`:''}
      ${!st.available?'<div style="font-size:12px;color:var(--muted);max-width:200px;text-align:right">Turn on the Travel Agency module first.</div>'
        :st.can_activate?`<button class="btn ${st.enabled?'':'btn-primary'}" id="taTppToggleBtn" onclick="tppToggle(${!st.enabled})">${st.enabled?'Deactivate':'Activate Packages Pro'}</button>`
        :`<div style="font-size:12px;color:var(--muted);max-width:200px;text-align:right">Only the account owner or an admin can ${st.enabled?'deactivate':'activate'} this module.</div>`}
    </div></div>
    ${st.enabled?'<div style="font-size:12px;color:var(--muted);margin-top:10px">Deactivating hides it again; departures, bookings, prices and reviews are kept.</div>':''}
    <div id="taTppMsg" style="font-size:12.5px;margin-top:8px"></div>`;
}
async function tppToggle(on){
  if(_tpp.busy) return;
  if(!on && !confirm('Deactivate Travel Packages Pro? Its automated WhatsApp messages stop; everything entered is kept.')) return;
  _tpp.busy=true; let err='';
  try{
    const d=await tppApi('/packages-pro/settings',{method:'PUT',body:JSON.stringify({enabled:on})});
    _tpp.st=d; clientRecord.pkg_pro_enabled=d.enabled?'Yes':'No'; tppRefreshTab();
    if(typeof isEmbedded!=='undefined'&&isEmbedded) window.parent.postMessage({type:'tpp:settings', enabled:!!d.enabled}, location.origin);
  }catch(e){ err=e.message; }
  finally{ _tpp.busy=false; }
  await tppLoadModuleCard();
  if(err){ const m=$id('taTppMsg'); if(m){ m.style.color='var(--red)'; m.textContent=err; } }
}

/* ── the tab ── */
function renderTppPage(){
  setTimeout(tppLoad,0);
  return `<div id="tppRoot"><div class="card"><div style="color:var(--muted);font-size:13px">Loading Travel Packages Pro…</div></div></div>`;
}
async function tppLoad(sub){
  const root=$id('tppRoot'); if(!root) return;
  if(sub) _tpp.sub=sub;
  try{
    const [st,ov]=await Promise.all([tppApi('/packages-pro/settings'),tppApi('/packages-pro/overview').catch(e=>{ if(e.status===403) return null; throw e; })]);
    _tpp.st=st; _tpp.ov=ov; clientRecord.pkg_pro_enabled=st.enabled?'Yes':'No'; tppRefreshTab();
    if(!st.enabled){ root.innerHTML=`<div class="card"><div class="empty-state" style="padding:30px">📦 Travel Packages Pro is off. ${st.can_activate?'Turn it on in <b>🧩 Modules</b>.':'Ask the account owner or an admin to turn it on in 🧩 Modules.'}</div></div>`; return; }
  }catch(e){ root.innerHTML=`<div class="card" style="color:var(--red)">Couldn't load Travel Packages Pro: ${esc(e.message)}</div>`; return; }
  const subs=TPP_SUBS.filter(s=>s.needs.every(tppF)&&(s.key!=='settings'||tppMgr()));
  if(!subs.some(s=>s.key===_tpp.sub)) _tpp.sub='overview';
  root.innerHTML=`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px">${subs.map(s=>`<button class="btn btn-sm ${s.key===_tpp.sub?'btn-primary':'btn-secondary'}" onclick="tppLoad('${s.key}')">${s.label}</button>`).join('')}</div><div id="tppBody"></div>`;
  const body=$id('tppBody');
  try{ body.innerHTML=await ({overview:tppOverview,pricing:tppPricing,departures:tppDepartures,ops:tppOps,leads:tppLeads,money:tppMoneyPage,trip:tppTrip,agents:tppAgents,settings:tppSettings}[_tpp.sub])(); }
  catch(e){ body.innerHTML=`<div class="card" style="color:var(--red)">${esc(e.message)}</div>`; }
  if(typeof tdkApplyPendingBook==='function') tdkApplyPendingBook();
}

/* 📊 Overview — the chain and where each package stands */
function tppOverview(){
  const ov=_tpp.ov, s=ov.stats, F=_tpp.st.features, cat=_tpp.st.catalog||[];
  const chain=['interest','capi','live_price','chat_builder','allotment','booking_ops','visa_attach','instalments','trip_messages','reviews','repeat']
    .map(k=>cat.find(f=>f.key===k)).filter(Boolean)
    .map(f=>`<span class="badge ${F[f.key]?'green':'gray'}" title="${escAttr(f.links)}">${f.icon} ${esc(f.label)}</span>`).join('<span style="color:var(--muted)"> → </span>');
  const rows=ov.packages.map(p=>`<tr>
    <td><b>${esc(p.name)}</b><div style="font-size:11.5px;color:var(--muted)">${esc(p.destination)}${p.nights?` · ${p.nights}N`:''}</div></td>
    <td>${p.price?.total?esc(tppMoney(p.price.per_adult||p.price.total)):'—'}${p.price?.fare_used?' <span class="badge blue">live fare</span>':''}${tppMgr()&&p.price?.margin_pct?`<div style="font-size:11px;color:var(--muted)">margin ${p.price.margin_pct}%</div>`:''}</td>
    <td>${p.next_departure?`${esc(p.next_departure.depart_date)} <span class="badge ${p.next_departure.scarcity?'red':'green'}">${p.next_departure.seats_left} left</span>${p.next_departure.release_warn?' <span class="badge yellow">release soon</span>':''}`:'<span style="color:var(--muted)">—</span>'}</td>
    <td>${p.rating?.count?`${p.rating.avg}⭐ <span style="color:var(--muted);font-size:11px">(${p.rating.count})</span>`:'—'}</td>
    <td class="row-actions">${tppF('live_price')?`<button class="btn-ghost" onclick="tppQuoteFor('${escAttr(p.package_id)}')">Quote</button>`:''}${tppF('allotment')&&tppMgr()?`<button class="btn-ghost" onclick="tppNewDeparture('${escAttr(p.package_id)}')">+ Departure</button>`:''}</td></tr>`).join('');
  return `<div class="stats" style="margin-bottom:14px">
      <div class="stat accent"><div class="stat-lbl">Packages</div><div class="stat-val">${s.packages}</div><div class="stat-sub">from 📦 Packages</div></div>
      <div class="stat"><div class="stat-lbl">Open departures</div><div class="stat-val">${s.open_departures}</div><div class="stat-sub">${s.seats_left} seats left</div></div>
      <div class="stat"><div class="stat-lbl">Bookings</div><div class="stat-val">${s.bookings}</div><div class="stat-sub">${s.pax} travellers</div></div>
      <div class="stat"><div class="stat-lbl">Hot leads</div><div class="stat-val">${s.hot_leads}</div><div class="stat-sub">package interest</div></div>
      <div class="stat"><div class="stat-lbl">Release warnings</div><div class="stat-val" style="${s.release_warnings?'color:var(--red)':''}">${s.release_warnings}</div><div class="stat-sub">seats to sell soon</div></div>
    </div>
    <div class="card" style="margin-bottom:14px"><div class="card-title">How your packages flow</div><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;line-height:2">${chain}</div>
      <div class="s-note" style="margin:10px 0 0">Ad → the bot matches the package → live-priced quote → lead score → booking blocks seats → ops tasks &amp; visa → instalments → day-by-day trip messages → review → package rating → repeat offer.${tppMgr()?' Switch any step off in ⚙️ Settings.':''}</div></div>
    <div class="card"><div class="card-title">Packages</div>${ov.packages.length?`<div class="tbl-wrap"><table><thead><tr><th>Package</th><th>Price / adult</th><th>Next departure</th><th>Rating</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`:'<div class="empty-state" style="padding:20px">Add packages in 📦 Packages first — Pro uses the same catalogue.</div>'}</div>`;
}

/* 💹 Pricing & quotes */
async function tppPricing(){
  const pk=_tpp.ov.packages;
  const first=_tpp.cache.pricePkg||pk[0]?.package_id||'';
  setTimeout(()=>first&&tppPricingLoad(first),0);
  return `<div class="card" style="margin-bottom:14px"><div class="card-title-row"><div class="card-title">💹 Package pricing</div>
      <select class="s-input" style="max-width:320px" id="tppPricePkg" onchange="tppPricingLoad(this.value)">${tppPkgOptions(first)}</select></div>
      <div id="tppPriceForm"><div class="s-note">Pick a package.</div></div></div>
    ${tppF('chat_builder')?`<div class="card"><div class="card-title">💬 Package builder (same as the WhatsApp bot)</div>
      <div class="s-note">Type what a customer would send — "5 days Malaysia, 2 adults 1 kid, budget 1.2L" — to see the options the bot will offer.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><input class="s-input" id="tppBuildText" style="flex:1;min-width:240px" placeholder="5 days Malaysia, 2 adults 1 kid"><button class="save-btn" onclick="tppBuild()">Build options</button></div>
      <div id="tppBuildOut" style="margin-top:12px"></div></div>`:''}`;
}
async function tppPricingLoad(pid){
  _tpp.cache.pricePkg=pid;
  const box=$id('tppPriceForm'); if(!box) return;
  box.innerHTML='<div class="s-note">Loading…</div>';
  let d; try{ d=await tppApi('/packages-pro/pricing?package_id='+encodeURIComponent(pid)); }catch(e){ box.innerHTML=`<div style="color:var(--red)">${esc(e.message)}</div>`; return; }
  const p=d.pricing||{}, m=tppMgr(), v=k=>p[k]??'';
  const fld=(k,l,ph='')=>`<div><label class="s-lbl">${l}</label><input class="s-input" id="tppP_${k}" value="${escAttr(v(k))}" placeholder="${escAttr(ph)}" ${m?'':'disabled'}></div>`;
  box.innerHTML=`${m?`<div class="modal-grid">
      ${fld('land_adult','Land cost / adult','hotel, transfers, tours')}${fld('land_child','Land cost / child')}${fld('land_infant','Land cost / infant')}
      <div><label class="s-lbl">Flights</label><select class="s-input" id="tppP_flight_mode"><option value="none" ${p.flight_mode==='none'||!p.flight_mode?'selected':''}>Not included</option><option value="fixed" ${p.flight_mode==='fixed'?'selected':''}>Fixed cost</option><option value="live" ${p.flight_mode==='live'?'selected':''}>Live fare (from your live suppliers)</option></select></div>
      ${fld('flight_adult','Fixed flight / adult')}${fld('flight_child','Fixed flight / child')}
      ${fld('origin','From airport','COK')}${fld('destination','To airport','KUL')}
      ${fld('visa_adult','Visa / adult')}${fld('visa_child','Visa / child')}
      <div><label class="s-lbl">Margin</label><select class="s-input" id="tppP_margin_type"><option value="" ${!p.margin_type?'selected':''}>Account default</option><option value="pct" ${p.margin_type==='pct'?'selected':''}>% of cost</option><option value="fixed" ${p.margin_type==='fixed'?'selected':''}>Fixed per traveller</option></select></div>
      ${fld('margin_value','Margin value','e.g. 15')}
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button class="save-btn" onclick="tppPricingSave('${escAttr(pid)}')">Save pricing</button>
      ${p.flight_mode==='live'?`<button class="save-btn sec" onclick="tppFareRefresh('${escAttr(pid)}')">↻ Refresh live fare</button>`:''}<span class="save-msg" id="tppPriceMsg"></span></div>`
    :'<div class="s-note">Prices and costs are set by the account owner or an admin. You can still build quotes below.</div>'}
    ${d.fare?`<div class="s-note" style="margin-top:10px">Last live fare: <b>${esc(d.fare.currency||'')} ${fmtMoney(d.fare.adult)}</b> / adult${d.fare.airline?` (${esc(d.fare.airline)})`:''} for ${esc(d.fare.date||'')} · checked ${esc(String(d.fare_at||'').slice(0,16).replace('T',' '))}</div>`:''}
    <div class="sec-hd">Quote</div>
    <div class="modal-grid">
      <div><label class="s-lbl">Adults</label><input class="s-input" id="tppQ_adults" type="number" min="0" value="2"></div>
      <div><label class="s-lbl">Children</label><input class="s-input" id="tppQ_children" type="number" min="0" value="0"></div>
      <div><label class="s-lbl">Infants</label><input class="s-input" id="tppQ_infants" type="number" min="0" value="0"></div>
      <div><label class="s-lbl">Travel date</label><input class="s-input" id="tppQ_date" type="date"></div>
      <div><label class="s-lbl">Customer phone (optional)</label><input class="s-input" id="tppQ_phone" placeholder="+971…"></div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button class="save-btn" onclick="tppQuote('${escAttr(pid)}')">Price it</button><span class="save-msg" id="tppQuoteMsg"></span></div>
    <div id="tppQuoteOut" style="margin-top:12px"></div>`;
}
async function tppPricingSave(pid){
  const g=k=>$id('tppP_'+k)?.value??'';
  const body={package_id:pid}; for(const k of ['land_adult','land_child','land_infant','flight_mode','flight_adult','flight_child','origin','destination','visa_adult','visa_child','margin_type','margin_value']) body[k]=g(k);
  try{ await tppApi('/packages-pro/pricing',{method:'PUT',body:JSON.stringify(body)}); tppMsg('tppPriceMsg','✓ Saved'); _tpp.ov=await tppApi('/packages-pro/overview'); tppPricingLoad(pid); }
  catch(e){ tppMsg('tppPriceMsg',e.message,true); }
}
async function tppFareRefresh(pid){
  tppMsg('tppPriceMsg','Searching live fares…');
  try{ await tppApi('/packages-pro/fare/refresh',{method:'POST',body:JSON.stringify({package_id:pid,date:$id('tppQ_date')?.value||''})}); tppPricingLoad(pid); }
  catch(e){ tppMsg('tppPriceMsg',e.message,true); }
}
async function tppQuote(pid){
  const v=k=>$id('tppQ_'+k)?.value||'';
  tppMsg('tppQuoteMsg','Pricing…');
  try{
    const d=await tppApi('/packages-pro/quote',{method:'POST',body:JSON.stringify({package_id:pid,adults:v('adults'),children:v('children'),infants:v('infants'),depart_date:v('date'),phone:v('phone'),live:true})});
    tppMsg('tppQuoteMsg',d.live_error?`Live fare unavailable (${d.live_error}) — last saved fare used.`:'',!!d.live_error);
    const pr=d.price;
    $id('tppQuoteOut').innerHTML=`<div class="card" style="background:var(--bg)">
      ${pr.lines.map(l=>`<div style="display:flex;justify-content:space-between;font-size:13px"><span>${esc(l.label)}</span><span>${esc(tppMoney(l.amount))}</span></div>`).join('')}
      ${pr.margin!=null?`<div style="display:flex;justify-content:space-between;font-size:13px;color:var(--muted)"><span>Margin (${pr.margin_pct}%)</span><span>${esc(tppMoney(pr.margin))}</span></div>`:''}
      <div style="display:flex;justify-content:space-between;font-weight:700;margin-top:6px;font-family:var(--disp)"><span>Total</span><span>${esc(tppMoney(pr.total))}</span></div>
      <textarea class="s-input" id="tppQuoteText" style="margin-top:10px;min-height:120px">${esc(d.text)}</textarea>
      <button class="save-btn sec sm" style="margin-top:8px" onclick="navigator.clipboard?.writeText($id('tppQuoteText').value);this.textContent='✓ Copied'">📋 Copy for WhatsApp</button></div>`;
  }catch(e){ tppMsg('tppQuoteMsg',e.message,true); }
}
function tppQuoteFor(pid){ _tpp.cache.pricePkg=pid; tppLoad('pricing'); }
async function tppBuild(){
  const out=$id('tppBuildOut'); out.innerHTML='<div class="s-note">Building…</div>';
  try{
    const d=await tppApi('/packages-pro/build',{method:'POST',body:JSON.stringify({text:$id('tppBuildText').value})});
    out.innerHTML=d.options.length?`<pre style="white-space:pre-wrap;font-family:var(--body);font-size:13px;background:var(--bg);padding:12px;border-radius:10px">${esc(d.text)}</pre>`
      :'<div class="s-note">No package matches that request — check the destination words in each package\'s name, destination or keywords.</div>';
  }catch(e){ out.innerHTML=`<div style="color:var(--red)">${esc(e.message)}</div>`; }
}

/* 💺 Departures & bookings */
async function tppDepartures(){
  const d=await tppApi('/packages-pro/allotments');
  _tpp.cache.allots=d.allotments;
  const rows=d.allotments.map(a=>`<tr>
    <td><b style="font-family:monospace">${esc(a.trip_code||'')}</b></td>
    <td><b>${esc(a.package_name)}</b>${a.airline||a.hotel?`<div style="font-size:11.5px;color:var(--muted)">${esc([a.airline,a.hotel].filter(Boolean).join(' · '))}</div>`:''}</td>
    <td>${esc(a.depart_date)}${a.return_date?` → ${esc(a.return_date)}`:''}</td>
    <td><b>${a.seats_left}</b> / ${a.seats_total}${a.rooms_total?`<div style="font-size:11.5px;color:var(--muted)">rooms ${a.rooms_left}/${a.rooms_total}</div>`:''}<div style="height:5px;background:var(--line);border-radius:3px;margin-top:4px;width:90px"><div style="height:5px;border-radius:3px;background:var(--accent);width:${Math.min(100,a.fill_pct)}%"></div></div></td>
    <td>${a.release_date?`${esc(a.release_date)}${a.release_warn?' <span class="badge red">release soon</span>':''}`:'—'}</td>
    <td><span class="badge ${a.status==='open'?'green':'gray'}">${esc(a.status)}</span></td>
    <td>${a.price_adult?esc(tppMoney(a.price_adult)):'<span style="color:var(--muted)">package</span>'}</td>
    <td class="row-actions"><button class="btn-ghost" onclick="tppDepartureView(${a.id})">🧭 Manage</button>${a.status==='open'?`<button class="btn-ghost" onclick="tppBookForm(${a.id})">+ Book</button>`:''}${tppMgr()?`<button class="btn-ghost" onclick="tppEditDeparture(${a.id})">Edit</button>`:''}</td></tr>`).join('');
  return `<div class="card"><div class="card-title-row"><div class="card-title">💺 Departures (seat &amp; room allotments)</div>${tppMgr()?'<button class="save-btn" onclick="tppNewDeparture()">+ New departure</button>':''}</div>
    <div id="tppDepForm"></div>
    ${d.allotments.length?`<div class="tbl-wrap"><table><thead><tr><th>Trip ID</th><th>Package</th><th>Dates</th><th>Seats left</th><th>Release</th><th>Status</th><th>Price / adult</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
      :'<div class="empty-state" style="padding:20px">No departures yet. Add one with the seats (and rooms) you hold for a package — each gets its own Trip ID, and bookings then take from it and can never overbook.</div>'}</div>
    <div id="tppBkPanel" style="margin-top:14px"></div>`;
}
function tppNewDeparture(pid){ if(_tpp.sub!=='departures'){ _tpp.cache.newDepPkg=pid; tppLoad('departures').then(()=>tppDepForm({package_id:pid})); return; } tppDepForm({package_id:pid}); }
function tppEditDeparture(id){ tppDepForm((_tpp.cache.allots||[]).find(a=>a.id===id)||{}); }
function tppDepForm(a={}){
  const box=$id('tppDepForm'); if(!box) return;
  const f=(k,l,type='text')=>`<div><label class="s-lbl">${l}</label><input class="s-input" id="tppD_${k}" type="${type}" value="${escAttr(a[k]??'')}"></div>`;
  box.innerHTML=`<div class="card" style="background:var(--bg);margin-bottom:14px"><div class="modal-grid">
    <div><label class="s-lbl">Package</label><select class="s-input" id="tppD_package_id">${tppPkgOptions(a.package_id)}</select></div>
    ${f('depart_date','Departure','date')}${f('return_date','Return','date')}${f('release_date','Release unsold seats on','date')}
    ${f('seats_total','Seats held','number')}${f('rooms_total','Rooms held (0 = not tracked)','number')}
    ${f('price_adult','Price per adult (blank = package price)','number')}${f('price_child','Price per child','number')}${f('price_infant','Price per infant','number')}
    ${f('boarding_point','Boarding point')}
    ${f('airline','Airline / PNR')}${f('hotel','Hotel')}${f('guide_name','Guide / tour leader')}${f('guide_phone','Guide phone')}
    ${a.id?`<div><label class="s-lbl">Status</label><select class="s-input" id="tppD_status">${['open','closed','departed'].map(s=>`<option ${a.status===s?'selected':''}>${s}</option>`).join('')}</select></div>`:''}
  </div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="save-btn" onclick="tppDepSave(${a.id||0})">${a.id?'Save departure':'Add departure'}</button><button class="save-btn sec" onclick="$id('tppDepForm').innerHTML=''">Cancel</button>${a.id?`<button class="icon-btn danger" onclick="tppDepDelete(${a.id})">Delete</button>`:''}<span class="save-msg" id="tppDepMsg"></span></div></div>`;
}
async function tppDepSave(id){
  const g=k=>$id('tppD_'+k)?.value??'';
  const pid=g('package_id'), p=(_tpp.ov.packages||[]).find(x=>String(x.package_id)===String(pid));
  const body={package_id:pid, package_name:p?.name||'', depart_date:g('depart_date'), return_date:g('return_date'), release_date:g('release_date'), seats_total:g('seats_total'), rooms_total:g('rooms_total')||0, airline:g('airline'), hotel:g('hotel'), guide_name:g('guide_name'), guide_phone:g('guide_phone'),
    price_adult:g('price_adult'), price_child:g('price_child'), price_infant:g('price_infant'), boarding_point:g('boarding_point')};
  if(id){ body.id=id; body.status=g('status')||'open'; }
  try{ await tppApi('/packages-pro/allotments',{method:id?'PATCH':'POST',body:JSON.stringify(body)}); tppLoad('departures'); }
  catch(e){ tppMsg('tppDepMsg',e.message,true); }
}
async function tppDepDelete(id){
  if(!confirm('Delete this departure?')) return;
  try{ await tppApi('/packages-pro/allotments',{method:'DELETE',body:JSON.stringify({id})}); tppLoad('departures'); }catch(e){ tppMsg('tppDepMsg',e.message,true); }
}
function tppBookForm(aid){
  const a=(_tpp.cache.allots||[]).find(x=>x.id===aid); if(!a) return;
  const box=$id('tppBkPanel');
  box.innerHTML=`<div class="card"><div class="card-title">New booking — ${esc(a.package_name)} · ${esc(a.depart_date)} <span class="badge green">${a.seats_left} seats left</span></div>
    <div class="modal-grid">
      <div><label class="s-lbl">Customer name</label><input class="s-input" id="tppB_name"></div>
      <div><label class="s-lbl">WhatsApp number</label><input class="s-input" id="tppB_phone" placeholder="+971…"></div>
      <div><label class="s-lbl">Adults</label><input class="s-input" id="tppB_adults" type="number" min="0" value="2"></div>
      <div><label class="s-lbl">Children</label><input class="s-input" id="tppB_children" type="number" min="0" value="0"></div>
      <div><label class="s-lbl">Infants</label><input class="s-input" id="tppB_infants" type="number" min="0" value="0"></div>
      ${a.rooms_total?'<div><label class="s-lbl">Rooms</label><input class="s-input" id="tppB_rooms" type="number" min="0" value="1"></div>':''}
      ${tppMgr()?'<div><label class="s-lbl">Total (blank = priced for you)</label><input class="s-input" id="tppB_total"></div>':''}
      ${tppF('instalments')?'<div><label class="s-lbl">Deposit (blank = account default)</label><input class="s-input" id="tppB_deposit"></div><div><label class="s-lbl">Monthly instalments</label><input class="s-input" id="tppB_months" type="number" min="1" max="24" placeholder="default"></div>':''}
      ${tppF('subagents')?'<div><label class="s-lbl">Sub-agent code</label><input class="s-input" id="tppB_sub" placeholder="optional"></div>':''}
    </div>
    ${typeof tdkBookExtras==='function'?tdkBookExtras(a):''}
    <label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:4px 0"><input type="checkbox" id="tppB_consent"> Customer agreed to booking &amp; trip updates on WhatsApp</label>
    ${tppF('instalments')?'<label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:4px 0"><input type="checkbox" id="tppB_inst" checked> Create an instalment plan</label>':''}
    <label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:4px 0"><input type="checkbox" id="tppB_copy" checked> Also add it to 🎫 Bookings</label>
    <div style="display:flex;gap:8px;align-items:center;margin-top:10px"><button class="save-btn" id="tppBkBtn" onclick="tppBookSave(${aid})">Confirm booking</button><span class="save-msg" id="tppBkMsg"></span></div>
    <div id="tppBkResult"></div></div>`;
  box.scrollIntoView({behavior:'smooth',block:'start'});
}
async function tppBookSave(aid){
  const g=k=>$id('tppB_'+k)?.value??'', btn=$id('tppBkBtn');
  const a=(_tpp.cache.allots||[]).find(x=>x.id===aid)||{};
  const body={allotment_id:aid, name:g('name'), phone:g('phone'), adults:g('adults'), children:g('children'), infants:g('infants'), rooms:g('rooms')||0,
    wa_consent:!!$id('tppB_consent')?.checked, subagent_code:g('sub')};
  if(tppMgr()&&g('total')) body.total=g('total');
  if(tppF('instalments')){ body.instalments=!!$id('tppB_inst')?.checked; if(g('deposit')) body.deposit=g('deposit'); if(g('months')) body.months=g('months'); }
  // 🧭 Departure desk: named passengers (more names than seats → more adults) and the advance.
  if(typeof tdkBookPassengers==='function'){
    const px=tdkBookPassengers(), heads=['adults','children','infants'].reduce((s,k)=>s+(Math.floor(Number(body[k]))||0),0);
    if(px.length){ body.passengers=px; if(px.length>heads) body.adults=(Math.floor(Number(body.adults))||0)+px.length-heads; }
    if(Number(g('advance'))>0){ body.advance=g('advance'); body.advance_method=g('advance_method'); body.advance_ref=g('advance_ref'); }
  }
  if(_tpp.cache.bookFromTrip){ body.trip_id=_tpp.cache.bookFromTrip.trip_id; if(_tpp.cache.bookFromTrip.lead_id) body.lead_id=_tpp.cache.bookFromTrip.lead_id; }
  btn.disabled=true; tppMsg('tppBkMsg','Booking…');
  try{
    const d=await tppApi('/packages-pro/bookings',{method:'POST',body:JSON.stringify(body)});
    const b=d.booking;
    // 🎫 Bookings: the same trip in the existing Bookings list, so nothing else has to change.
    let copied='';
    const from=_tpp.cache.bookFromTrip; _tpp.cache.bookFromTrip=null;
    if(from?.trip && typeof taApplyTripStatus==='function'){
      // ✅ Converted quotation: the same trip is confirmed with the Booking ID (no second copy).
      try{
        await taApplyTripStatus(from.trip,'confirmed',{deposit:b.collected||0, sell_price:b.total, pax:b.pax, departure_date:b.depart_date, package_name:b.package_name,
          notes:[from.trip.notes||'',`Booked ${b.ref} on ${a.trip_code||''} (${b.depart_date})`].filter(Boolean).join('\n')});
        copied=' · quotation confirmed in 🎫 Trips';
        if(typeof taLoad==='function'){ _taLoaded=false; taLoad(['bookings']).catch(()=>{}); }
      }catch(e){ copied=` · couldn't update the quotation (${e.message})`; }
    }
    else if($id('tppB_copy')?.checked && typeof taCreate==='function'){
      try{
        await taCreate('bookings',{client_name:b.name, client_phone:b.phone, package_name:b.package_name, departure_date:b.depart_date, pax:b.pax, currency:d.currency||'', sell_price:b.total, ...(b.cost!=null?{cost_price:b.cost}:{}), deposit:b.collected||0, status:'confirmed', notes:`Travel Packages Pro ${b.ref}`});
        copied=' · added to 🎫 Bookings';
        if(typeof taLoad==='function') taLoad(['bookings']).catch(()=>{});
      }catch(e){ copied=` · couldn't add to 🎫 Bookings (${e.message})`; }
    }
    tppMsg('tppBkMsg',`✓ ${b.ref} confirmed${copied}${d.payment?` · advance ${d.payment.receipt_no}`:''}${d.advance_error?` · advance not saved: ${d.advance_error}`:''}`);
    $id('tppBkResult').innerHTML=`<div class="card" style="background:var(--bg);margin-top:12px">
      <div><b>${esc(b.ref)}</b> · ${esc(b.name)} · ${b.pax} traveller(s) · <b>${esc(tppMoney(b.total))}</b></div>
      ${d.visa?`<div style="margin-top:6px">🛂 Visa pack attached: ${esc(d.visa.country)} ${esc(d.visa.type)}${d.visa.processing_time?` (${esc(d.visa.processing_time)})`:''}</div>`:''}
      ${d.instalments?`<div style="margin-top:6px">🗓️ ${d.instalments.map(r=>`${esc(r.label)} ${esc(tppMoney(r.amount))} — ${esc(r.due_on)}`).join(' · ')}</div>`:''}
      ${d.tasks?`<div style="margin-top:6px">🧾 ${d.tasks.length} ops tasks created</div>`:''}
      ${d.whatsapp?`<div style="margin-top:6px">💬 WhatsApp confirmation: ${d.whatsapp.sent?'sent':esc(d.whatsapp.error||d.whatsapp.skipped||'')}</div>`:''}</div>`;
    btn.disabled=false;
    _tpp.cache.allots=(await tppApi('/packages-pro/allotments')).allotments;
    if(typeof _tdk!=='undefined'&&_tdk.aid===aid&&$id('tppBkResult')){ const keep=$id('tppBkResult').innerHTML; await tppDepartureView(aid); $id('tppBkPanel')?.insertAdjacentHTML('afterbegin',`<div class="card" style="margin-bottom:10px">✓ ${esc(b.ref)} booked${esc(copied)}${keep}</div>`); }
  }catch(e){ btn.disabled=false; tppMsg('tppBkMsg',e.message,true); }
}
async function tppShowBookings(aid){
  const box=$id('tppBkPanel'); box.innerHTML='<div class="card"><div class="s-note">Loading…</div></div>';
  const a=(_tpp.cache.allots||[]).find(x=>x.id===aid)||{};
  try{
    const d=await tppApi('/packages-pro/bookings?allotment_id='+aid);
    box.innerHTML=`<div class="card"><div class="card-title-row"><div class="card-title">Travellers — ${esc(a.package_name||'')} · ${esc(a.depart_date||'')}</div>
      ${tppF('broadcast')?`<button class="save-btn sec" onclick="tppBroadcastForm(${aid})">📣 Message the group</button>`:''}</div>
      <div id="tppBcForm"></div>
      ${d.bookings.length?`<div class="tbl-wrap"><table><thead><tr><th>Ref</th><th>Customer</th><th>Pax</th><th>Total</th><th>Paid</th><th>Status</th><th></th></tr></thead><tbody>${d.bookings.map(b=>`<tr>
        <td>${esc(b.ref)}</td><td>${esc(b.name)}<div style="font-size:11.5px;color:var(--muted)">${esc(b.phone||'')}${b.wa_consent?' · 💬':''}</div></td><td>${b.pax}</td>
        <td>${esc(tppMoney(b.total))}${b.commission?`<div style="font-size:11px;color:var(--muted)">commission ${esc(tppMoney(b.commission))}</div>`:''}</td><td>${esc(tppMoney(b.collected))}</td>
        <td><span class="badge ${b.status==='confirmed'?'green':b.status==='cancelled'?'red':'gray'}">${esc(b.status)}</span></td>
        <td class="row-actions">${b.status!=='cancelled'&&b.collected<b.total?`<button class="btn-ghost" onclick="tppPay(${b.id},${aid})">+ Payment</button>`:''}${tppF('booking_ops')?`<button class="btn-ghost" onclick="tppTasksFor(${b.id})">Tasks</button>`:''}${tppF('reviews')&&b.status==='completed'?`<button class="btn-ghost" onclick="tppReview(${b.id})">Review</button>`:''}${tppMgr()&&b.status==='confirmed'?`<button class="icon-btn danger" onclick="tppCancel(${b.id},${aid})">Cancel</button>`:''}</td></tr>`).join('')}</tbody></table></div>`
      :'<div class="empty-state" style="padding:20px">No bookings on this departure yet.</div>'}
      <div id="tppTaskBox"></div></div>`;
  }catch(e){ box.innerHTML=`<div class="card" style="color:var(--red)">${esc(e.message)}</div>`; }
}
async function tppPay(id,aid){
  const amt=prompt('Amount received:'); if(!amt) return;
  try{ await tppApi('/packages-pro/bookings/pay',{method:'POST',body:JSON.stringify({id,amount:amt})}); tppShowBookings(aid); }catch(e){ alert(e.message); }
}
async function tppCancel(id,aid){
  if(!confirm('Cancel this booking? Its seats go back to the departure.')) return;
  try{ await tppApi('/packages-pro/bookings/action',{method:'POST',body:JSON.stringify({id,action:'cancel'})}); _tpp.cache.allots=(await tppApi('/packages-pro/allotments')).allotments; tppShowBookings(aid); }catch(e){ alert(e.message); }
}
async function tppReview(bid){
  const r=prompt('Rating 1–5:'); if(!r) return;
  const comment=prompt('Comment (optional):')||'';
  try{ await tppApi('/packages-pro/reviews',{method:'POST',body:JSON.stringify({booking_id:bid,rating:r,comment})}); alert('✓ Review saved — it now counts in the package rating.'); }catch(e){ alert(e.message); }
}
function tppBroadcastForm(aid){
  $id('tppBcForm').innerHTML=`<div class="card" style="background:var(--bg);margin-bottom:12px"><textarea class="s-input" id="tppBcText" style="min-height:90px" placeholder="Bus leaves the hotel at 6:00am tomorrow — please be in the lobby by 5:45."></textarea>
    <div style="display:flex;gap:8px;align-items:center;margin-top:8px"><button class="save-btn" onclick="tppBroadcast(${aid})">Send to everyone on this departure</button><span class="save-msg" id="tppBcMsg"></span></div>
    <div class="s-note" style="margin:6px 0 0">Goes only to customers who agreed to WhatsApp updates.</div></div>`;
}
async function tppBroadcast(aid){
  tppMsg('tppBcMsg','Sending…');
  try{ const d=await tppApi('/packages-pro/broadcast',{method:'POST',body:JSON.stringify({allotment_id:aid,text:$id('tppBcText').value})}); tppMsg('tppBcMsg',`✓ Sent ${d.sent} · skipped ${d.skipped}${d.failed?` · failed ${d.failed}`:''}`,!!d.failed); }
  catch(e){ tppMsg('tppBcMsg',e.message,true); }
}

/* 🧾 Ops tasks */
function tppTaskRows(tasks){
  return tasks.map(t=>`<tr><td>${esc(t.ref||'')}<div style="font-size:11.5px;color:var(--muted)">${esc(t.name||'')}</div></td><td>${esc(t.package_name||'')}<div style="font-size:11.5px;color:var(--muted)">${esc(t.depart_date||'')}</div></td>
    <td>${esc(t.label)}${t.documents?`<div style="font-size:11.5px;color:var(--muted)">${esc(String(t.documents).slice(0,140))}</div>`:''}</td>
    <td><select class="s-input" style="width:auto" onchange="tppTaskSet(${t.id},this.value)">${[['open','Open'],['done','Done'],['na','Not needed']].map(([v,l])=>`<option value="${v}" ${t.status===v?'selected':''}>${l}</option>`).join('')}</select></td></tr>`).join('');
}
async function tppOps(){
  const d=await tppApi('/packages-pro/tasks');
  return `<div class="card"><div class="card-title">🧾 Open ops tasks — created by each booking</div>
    ${d.tasks.length?`<div class="tbl-wrap"><table><thead><tr><th>Booking</th><th>Departure</th><th>Task</th><th>Status</th></tr></thead><tbody>${tppTaskRows(d.tasks)}</tbody></table></div>`:'<div class="empty-state" style="padding:20px">Nothing open. Each new booking adds its passports, rooming, visa, ID cards and documents here.</div>'}</div>`;
}
async function tppTasksFor(bid){
  const box=$id('tppTaskBox'); if(!box) return;
  try{ const d=await tppApi('/packages-pro/tasks?booking_id='+bid);
    box.innerHTML=`<div class="sec-hd">Tasks</div><div class="tbl-wrap"><table><tbody>${tppTaskRows(d.tasks)}</tbody></table></div>`; }
  catch(e){ box.innerHTML=`<div style="color:var(--red)">${esc(e.message)}</div>`; }
}
async function tppTaskSet(id,status){ try{ await tppApi('/packages-pro/tasks',{method:'POST',body:JSON.stringify({id,status})}); }catch(e){ alert(e.message); } }

/* 🎯 Leads & demand */
async function tppLeads(){
  const [l,a,r]=await Promise.all([tppApi('/packages-pro/leads'),tppF('analytics')?tppApi('/packages-pro/analytics'):null,tppF('repeat')?tppApi('/packages-pro/repeat'):null]);
  const stageBadge=s=>`<span class="badge ${s==='hot'?'red':s==='warm'?'yellow':s==='booked'?'green':'gray'}">${esc(s)}</span>`;
  _tpp.cache.repeat=r?.candidates||[];
  return `<div class="card" style="margin-bottom:14px"><div class="card-title">🎯 Package interest by lead</div>
      <div class="s-note">Scored from what each lead did with your packages on WhatsApp — asked, opened the itinerary or PDF, got a quote, tapped Book — fading over two weeks.</div>
      ${l.leads.length?`<div class="tbl-wrap"><table><thead><tr><th>Lead</th><th>Score</th><th>Top package</th><th>Last activity</th></tr></thead><tbody>${l.leads.slice(0,100).map(x=>`<tr>
        <td>+${esc(x.phone)}${x.lead_id?` <button class="btn-ghost" onclick="openLeadInParent('${escAttr(x.lead_id)}')">Open</button>`:''}</td><td><b>${x.score}</b> ${stageBadge(x.stage)}</td>
        <td>${esc(x.packages[0]?.name||'')}${x.packages.length>1?` <span style="color:var(--muted);font-size:11px">+${x.packages.length-1} more</span>`:''}</td><td>${esc(String(x.last_at||'').slice(0,16).replace('T',' '))}</td></tr>`).join('')}</tbody></table></div>`
      :'<div class="empty-state" style="padding:20px">No package interest yet — it fills in as leads ask the bot about your packages.</div>'}</div>
    ${a?`<div class="card" style="margin-bottom:14px"><div class="card-title">🔍 Demand by package (last 90 days)</div>
      ${a.funnel.length?`<div class="tbl-wrap"><table><thead><tr><th>Package</th><th>Leads</th><th>Viewed</th><th>Quoted</th><th>Tapped Book</th><th>Booked</th><th>Conversion</th></tr></thead><tbody>${a.funnel.map(f=>`<tr>
        <td><b>${esc(f.name)}</b>${f.flag==='interest_no_bookings'?' <span class="badge yellow">interest, no bookings — check price</span>':f.flag==='quoted_not_booked'?' <span class="badge yellow">quoted, not booked</span>':''}</td>
        <td>${f.leads}</td><td>${f.viewed}</td><td>${f.quoted}</td><td>${f.enquired}</td><td>${f.booked}</td><td>${f.conversion_pct}%</td></tr>`).join('')}</tbody></table></div>`:'<div class="s-note">No activity yet.</div>'}</div>`:''}
    ${r?`<div class="card"><div class="card-title">🔁 Repeat-traveller offers</div>
      <div class="s-note">Past travellers whose last trip ended a while ago, with the open departure that fits them best.</div>
      ${r.candidates.length?`<div class="tbl-wrap"><table><thead><tr><th>Traveller</th><th>Last trip</th><th>Offer</th><th></th></tr></thead><tbody>${r.candidates.map((x,i)=>`<tr>
        <td>${esc(x.name||'')}<div style="font-size:11.5px;color:var(--muted)">${esc(x.phone)}</div></td><td>${esc(x.last_package)}<div style="font-size:11.5px;color:var(--muted)">${esc(x.last_trip)} · ${x.days_since} days ago</div></td>
        <td>${esc(x.offer.package_name)} · ${esc(x.offer.depart_date)} <span class="badge green">${x.offer.seats_left} left</span></td>
        <td>${x.offered_at?`<span class="badge gray">offered ${esc(String(x.offered_at).slice(0,10))}</span>`:`<button class="btn-ghost" onclick="tppRepeatSend(${i},this)">Send offer</button>`}</td></tr>`).join('')}</tbody></table></div>`:'<div class="s-note">No one to offer yet.</div>'}</div>`:''}`;
}
async function tppRepeatSend(i,btn){
  const x=_tpp.cache.repeat[i]; if(!x) return;
  btn.disabled=true;
  try{ await tppApi('/packages-pro/repeat/send',{method:'POST',body:JSON.stringify({phone:x.phone,name:x.name,allotment_id:x.offer.allotment_id})}); btn.textContent='✓ Sent'; }
  catch(e){ btn.disabled=false; alert(e.message); }
}

/* 📊 P&L & instalments */
async function tppMoneyPage(){
  const [p,i]=await Promise.all([tppMgr()?tppApi('/packages-pro/pnl'):null,tppF('instalments')?tppApi('/packages-pro/instalments'):null]);
  const stB=s=>`<span class="badge ${s==='overdue'?'red':s==='due_soon'?'yellow':s==='paid'?'green':'gray'}">${esc(s.replace('_',' '))}</span>`;
  return `${p?`<div class="card" style="margin-bottom:14px"><div class="card-title">📊 Package P&amp;L by departure</div>
      <div class="stats" style="margin-bottom:12px">
        <div class="stat"><div class="stat-lbl">Sold</div><div class="stat-val">${esc(fmtMoney(p.totals.sold))}</div></div>
        <div class="stat"><div class="stat-lbl">Cost</div><div class="stat-val">${esc(fmtMoney(p.totals.cost))}</div></div>
        <div class="stat"><div class="stat-lbl">Commission</div><div class="stat-val">${esc(fmtMoney(p.totals.commission))}</div></div>
        <div class="stat accent"><div class="stat-lbl">Profit</div><div class="stat-val">${esc(fmtMoney(p.totals.profit))}</div></div>
        <div class="stat"><div class="stat-lbl">Still to collect</div><div class="stat-val">${esc(fmtMoney(p.totals.due))}</div></div></div>
      ${p.rows.length?`<div class="tbl-wrap"><table><thead><tr><th>Package</th><th>Departure</th><th>Pax</th><th>Sold</th><th>Cost</th><th>Profit</th><th>Margin</th><th>Due</th></tr></thead><tbody>${p.rows.map(r=>`<tr>
        <td>${esc(r.package_name)}</td><td>${esc(r.depart_date||'')}</td><td>${r.pax}</td><td>${esc(fmtMoney(r.sold))}</td><td>${esc(fmtMoney(r.cost))}</td><td><b>${esc(fmtMoney(r.profit))}</b></td><td>${r.margin_pct}%</td><td>${esc(fmtMoney(r.due))}</td></tr>`).join('')}</tbody></table></div>`:'<div class="s-note">No bookings yet.</div>'}
      <div class="s-note" style="margin:10px 0 0">Cost comes from each package's pricing (land + flights at the fare used + visa) when it was booked.</div></div>`:''}
    ${i?`<div class="card"><div class="card-title">🗓️ Instalments still to collect</div>
      ${i.instalments.length?`<div class="tbl-wrap"><table><thead><tr><th>Booking</th><th>Instalment</th><th>Due</th><th>Outstanding</th><th>State</th></tr></thead><tbody>${i.instalments.map(r=>`<tr>
        <td>${esc(r.ref)}<div style="font-size:11.5px;color:var(--muted)">${esc(r.name||'')} · ${esc(r.package_name||'')}</div></td><td>${esc(r.label)}</td><td>${esc(r.due_on)}</td><td>${esc(tppMoney(r.outstanding))}</td><td>${stB(r.state)}</td></tr>`).join('')}</tbody></table></div>`
      :'<div class="s-note">Nothing outstanding.</div>'}<div class="s-note" style="margin:10px 0 0">Customers who agreed to WhatsApp updates get a reminder 3 days before each due date, and again if it's overdue.</div></div>`:''}`;
}

/* 🧭 Trip & messages */
async function tppTrip(){
  const [a,m,rv]=await Promise.all([tppApi('/packages-pro/allotments'),tppApi('/packages-pro/messages'),tppF('reviews')?tppApi('/packages-pro/reviews'):null]);
  _tpp.cache.allots=a.allotments;
  const first=a.allotments.find(x=>x.depart_date>=new Date().toISOString().slice(0,10))||a.allotments[0];
  if(first) setTimeout(()=>tppTripLoad(first.id),0);
  const evLabel={release_alert:'⏰ Release alert',instalment_due:'🗓️ Instalment',trip_day:'🧭 Trip day',review_request:'⭐ Review request',repeat_offer:'🔁 Repeat offer',broadcast:'📣 Broadcast',booking_confirmed:'✅ Booking confirmed'};
  return `<div class="card" style="margin-bottom:14px"><div class="card-title-row"><div class="card-title">🧭 Day-by-day trip messages</div>
      ${a.allotments.length?`<select class="s-input" style="max-width:340px" onchange="tppTripLoad(this.value)">${a.allotments.map(x=>`<option value="${x.id}" ${first&&x.id===first.id?'selected':''}>${esc(x.package_name)} · ${esc(x.depart_date)}</option>`).join('')}</select>`:''}</div>
      <div class="s-note">Each morning of the trip, every traveller who agreed to WhatsApp updates gets that day's plan — taken from the package's itinerary (🗺️ Itineraries, same title) or the "Day 1 – …" lines in its notes.</div>
      <div id="tppTripBox">${a.allotments.length?'':'<div class="s-note">Add a departure first.</div>'}</div></div>
    ${rv?`<div class="card" style="margin-bottom:14px"><div class="card-title">⭐ Reviews</div>
      ${rv.reviews.length?`<div class="tbl-wrap"><table><thead><tr><th>When</th><th>Traveller</th><th>Rating</th><th>Comment</th></tr></thead><tbody>${rv.reviews.map(r=>`<tr><td>${esc(String(r.at).slice(0,10))}</td><td>${esc(r.name||r.phone||'')}</td><td>${'⭐'.repeat(r.rating)}</td><td>${esc(r.comment||'')}</td></tr>`).join('')}</tbody></table></div>`
      :'<div class="s-note">Two days after a trip ends the customer is asked to rate it 1–5; their reply is saved here and shown as the package rating.</div>'}</div>`:''}
    <div class="card"><div class="card-title-row"><div class="card-title">💬 Automated messages</div>${tppMgr()?'<button class="save-btn sec" onclick="tppRunNow(this)">Run today\'s automations now</button>':''}</div>
      <span class="save-msg" id="tppRunMsg"></span>
      ${m.messages.length?`<div class="tbl-wrap"><table><thead><tr><th>When</th><th>Message</th><th>To</th><th>Status</th></tr></thead><tbody>${m.messages.map(x=>`<tr><td>${esc(String(x.at).slice(0,16).replace('T',' '))}</td><td>${esc(evLabel[x.event]||x.event)}</td><td>+${esc(x.phone)}</td><td><span class="badge ${x.status==='sent'?'green':x.status==='failed'?'red':'gray'}" title="${escAttr(x.error||'')}">${esc(x.status)}</span></td></tr>`).join('')}</tbody></table></div>`:'<div class="s-note">Nothing sent yet. Automations run every night at 2am.</div>'}</div>`;
}
async function tppTripLoad(aid){
  const box=$id('tppTripBox'); if(!box) return;
  try{
    const d=await tppApi('/packages-pro/trip?allotment_id='+aid);
    const sentDays=new Set(d.sent.map(s=>String(s.target_key).split(':')[1]));
    box.innerHTML=d.has_days?d.schedule.map(s=>`<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted)"><span>${esc(s.date)}</span>${sentDays.has(String(s.day_no))?'<span class="badge green">sent</span>':''}</div><pre style="white-space:pre-wrap;font-family:var(--body);font-size:13px;margin-top:4px">${esc(s.text)}</pre></div>`).join('')
      :'<div class="s-note" style="color:var(--warn)">This package has no day plan yet. Add an itinerary with the package\'s name in 🗺️ Itineraries, or "Day 1 – …" lines in the package notes.</div>';
  }catch(e){ box.innerHTML=`<div style="color:var(--red)">${esc(e.message)}</div>`; }
}
async function tppRunNow(btn){
  btn.disabled=true; tppMsg('tppRunMsg','Running…');
  try{ const d=await tppApi('/packages-pro/run',{method:'POST',body:'{}'});
    tppMsg('tppRunMsg',`✓ Release alerts ${d.release_alerts} · instalment reminders ${d.instalment_reminders} · trip messages ${d.trip_messages} · review requests ${d.review_requests} · fares ${d.fares}${d.errors.length?` · ${d.errors.length} problem(s): ${d.errors[0]}`:''}`,!!d.errors.length); }
  catch(e){ tppMsg('tppRunMsg',e.message,true); }
  btn.disabled=false;
}

/* 🤝 Sub-agents */
async function tppAgents(){
  const d=await tppApi('/packages-pro/subagents');
  return `<div class="card"><div class="card-title">🤝 Sub-agents</div>
    <div class="s-note">Sub-agents sell your packages and departures. Enter their code on a booking — the commission is worked out on the total and comes off the package profit in P&amp;L.</div>
    ${tppMgr()?`<div class="modal-grid"><div><label class="s-lbl">Name</label><input class="s-input" id="tppS_name"></div><div><label class="s-lbl">Code</label><input class="s-input" id="tppS_code" placeholder="RAVI"></div>
      <div><label class="s-lbl">Phone</label><input class="s-input" id="tppS_phone"></div><div><label class="s-lbl">Commission %</label><input class="s-input" id="tppS_pct" type="number" min="0" max="100" value="5"></div></div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:14px"><button class="save-btn" onclick="tppAgentAdd()">Add sub-agent</button><span class="save-msg" id="tppSMsg"></span></div>`:''}
    ${d.subagents.length?`<div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Name</th>${tppMgr()?'<th>Commission</th><th>Bookings</th><th>Sales</th><th>Earned</th><th></th>':''}</tr></thead><tbody>${d.subagents.map(s=>`<tr>
      <td><b>${esc(s.code)}</b></td><td>${esc(s.name)}${s.active?'':' <span class="badge gray">inactive</span>'}</td>
      ${tppMgr()?`<td>${s.commission_pct}%</td><td>${s.bookings}</td><td>${esc(tppMoney(s.sales))}</td><td>${esc(tppMoney(s.commission))}</td><td><button class="btn-ghost" onclick="tppAgentToggle(${s.id},${s.active?0:1},'${escAttr(s.name)}')">${s.active?'Deactivate':'Activate'}</button></td>`:''}</tr>`).join('')}</tbody></table></div>`:'<div class="s-note">No sub-agents yet.</div>'}</div>`;
}
async function tppAgentAdd(){
  const g=k=>$id('tppS_'+k)?.value||'';
  try{ await tppApi('/packages-pro/subagents',{method:'POST',body:JSON.stringify({name:g('name'),code:g('code'),phone:g('phone'),commission_pct:g('pct')})}); tppLoad('agents'); }
  catch(e){ tppMsg('tppSMsg',e.message,true); }
}
async function tppAgentToggle(id,active,name){ try{ await tppApi('/packages-pro/subagents',{method:'PATCH',body:JSON.stringify({id,active,name})}); tppLoad('agents'); }catch(e){ alert(e.message); } }

/* ⚙️ Settings — the 16 switches and their links */
function tppSettings(){
  const st=_tpp.st, F=st.features, c=st.config||{};
  const needsTxt=f=>f.needs.length?`needs ${f.needs.map(k=>st.catalog.find(x=>x.key===k)?.label||k).join(' + ')}`:'';
  const rows=st.catalog.map(f=>`<label style="display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-bottom:1px solid var(--line);cursor:pointer">
      <input type="checkbox" ${F[f.key]?'checked':''} onchange="tppFeature('${f.key}',this.checked)" style="margin-top:3px">
      <div style="flex:1"><div style="font-weight:600">${f.n}. ${f.icon} ${esc(f.label)}</div><div style="font-size:12px;color:var(--muted)">${esc(f.links)}${needsTxt(f)?` · <i>${esc(needsTxt(f))}</i>`:''}</div></div></label>`).join('');
  const inp=(k,l,type='number')=>`<div><label class="s-lbl">${l}</label><input class="s-input" id="tppC_${k}" type="${type}" value="${escAttr(c[k]??'')}"></div>`;
  return `<div class="card" style="margin-bottom:14px"><div class="card-title">Features</div>
      <div class="s-note">They work as one chain: switching a feature on also switches on what it needs; switching one off also switches off what depends on it.</div>${rows}
      <span class="save-msg" id="tppFeatMsg"></span></div>
    <div class="card"><div class="card-title">Defaults</div><div class="modal-grid">
      ${inp('currency','Currency (blank = package currency)','text')}
      <div><label class="s-lbl">Default margin</label><select class="s-input" id="tppC_margin_type"><option value="pct" ${c.margin_type==='pct'?'selected':''}>% of cost</option><option value="fixed" ${c.margin_type==='fixed'?'selected':''}>Fixed per traveller</option></select></div>
      ${inp('margin_value','Margin value')}${inp('release_warn_days','Warn this many days before release')}
      ${inp('deposit_pct','Deposit %')}${inp('instalment_months','Monthly instalments')}${inp('last_due_days_before','Last payment due (days before departure)')}
      ${inp('review_delay_days','Ask for a review (days after return)')}${inp('repeat_after_days','Repeat offer after (days since last trip)')}
      ${inp('hot_score','Hot lead score')}${inp('warm_score','Warm lead score')}${inp('country_code','Phone country code for local numbers','text')}
      ${inp('balance_reminder_days','Balance reminder every N days after the advance (0 = off)')}
    </div>
    <div><label class="s-lbl">Refund policy (printed on every receipt and invoice — blank = standard policy)</label><textarea class="s-input" id="tppC_refund_policy" rows="3">${esc(c.refund_policy||'')}</textarea></div>
    <div class="sec-hd">WhatsApp templates (optional — for messages outside the 24-hour window)</div>
    <div class="modal-grid">${['release_alert','instalment_due','trip_day','review_request','repeat_offer','broadcast','booking_confirmed','payment_receipt','balance_reminder','invoice'].map(ev=>`<div><label class="s-lbl">${esc(ev.replace(/_/g,' '))}</label><input class="s-input" id="tppT_${ev}" placeholder="approved template name" value="${escAttr(c.templates?.[ev]?.name||'')}"></div>`).join('')}</div>
    <div class="s-note">The template gets the message text as its one body variable ({{1}}). Without one, a message is sent as plain text, which WhatsApp only delivers within 24 hours of the customer's last message.</div>
    <div style="display:flex;gap:8px;align-items:center"><button class="save-btn" onclick="tppConfigSave()">Save defaults</button><span class="save-msg" id="tppCfgMsg"></span></div></div>`;
}
async function tppFeature(key,on){
  try{ const d=await tppApi('/packages-pro/settings',{method:'PUT',body:JSON.stringify({features:{[key]:on}})}); _tpp.st=d; tppLoad('settings'); }
  catch(e){ tppMsg('tppFeatMsg',e.message,true); }
}
async function tppConfigSave(){
  const g=k=>$id('tppC_'+k)?.value??'';
  const config={}; for(const k of ['currency','margin_type','margin_value','release_warn_days','deposit_pct','instalment_months','last_due_days_before','review_delay_days','repeat_after_days','hot_score','warm_score','country_code','balance_reminder_days','refund_policy']) config[k]=g(k);
  config.templates={}; for(const ev of ['release_alert','instalment_due','trip_day','review_request','repeat_offer','broadcast','booking_confirmed','payment_receipt','balance_reminder','invoice']){ const n=$id('tppT_'+ev)?.value.trim(); if(n) config.templates[ev]={name:n,lang:'en'}; }
  try{ const d=await tppApi('/packages-pro/settings',{method:'PUT',body:JSON.stringify({config})}); _tpp.st=d; tppMsg('tppCfgMsg','✓ Saved'); }
  catch(e){ tppMsg('tppCfgMsg',e.message,true); }
}
