/* 🧠 Travel Intelligence in the dashboard (optional; off by default): the Sales → Travel Intelligence
   page, the "Call now" card on Today and the trip brief in an enquiry's profile. While the account
   has it off there is no menu entry, no card and no request. Switched on in Live Agency → ⚙️ Travel
   Settings → 🧠 Travel Intelligence. The brief itself: travel-intel-panel.js. */
function xiEnabled(){ const c=typeof clientRecord!=='undefined'?clientRecord:null; return !!c&&(c.industry==='travel'||c.ta_enabled==='Yes')&&String(c.travel_intel_enabled||'').trim().toLowerCase()==='yes'; }
async function xiApi(path, opts={}){
  const r=await fetch(`${CONFIG.WORKER_BASE}/travel-intel/${path}`,{...opts,headers:{'Authorization':'Bearer '+sessionToken,...(opts.body?{'Content-Type':'application/json'}:{})}});
  const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||('HTTP '+r.status)); return d;
}
let _xi={board:null,at:0,tab:'calls',open:0,cid:null,extra:{}};
const xiOpts=o=>({api:xiApi,toast:m=>showToast(m),currency:clientRecord?.deal_currency,open:xiGoRecord,...o});
// Opens a record in its own module, only where this person may go.
function xiGoRecord(x){
  if(!x||!['tvtrips','tvumrahops','tvpkgpro','tvlive','profiles'].includes(x.page)) return;
  if(!isTravelView()||!tvCanSee(x.page)){ showToast('This page is not available for you here'); return; }
  if(typeof closeModal==='function'&&$id('modalDetail')?.classList.contains('open')) closeModal('modalDetail');
  tvSearchGo({open:x});
}

/* ── Enquiry profile ── */
function xiRenderDetail(lead){
  const el=$id('detailTravelIntel'); if(!el) return;
  if(!xiEnabled()||!lead){ el.style.display='none'; el.innerHTML=''; el._xi=null; return; }
  el.style.display=''; el.style.cssText='border:1px solid var(--line);border-radius:12px;padding:12px;margin-bottom:12px';
  XI.mount(el,Number(lead.Id),xiOpts());
}

/* ── Today: the first five to call ── */
function xiHomeHtml(){ return xiEnabled()?`<div class="card" style="margin-bottom:14px" id="xiHome">${xiHomeInner()}</div>`:''; }
function xiHomeInner(){
  const b=_xi.cid===clientId?_xi.board:null; if(!b) return '<div class="card-title">🧠 Call now</div><div class="tv-empty">Loading…</div>';
  const list=(b.calls||b.rescue||[]).slice(0,5);
  return `<div class="card-title">🧠 Call now</div><div class="tv-list">${list.length?list.map(x=>`<div class="tv-row" onclick="xiGo('${b.calls?'calls':'rescue'}',${Number(x.id)})"><span class="xi-lv ${x.level||''}">${x.score}</span><div class="tv-main">${esc(x.name||x.phone||'Enquiry')}${x.label?' · '+esc(x.label):''}<div class="tv-meta">${esc(x.why?.find?.(w=>w.p>0)?.t||x.label||'')}</div></div></div>`).join(''):'<div class="tv-empty">Nobody needs a call right now.</div>'}</div>
    <div class="tv-meta" style="margin-top:8px"><a href="#" onclick="navigate('tvintel');return false">Open Travel Intelligence</a>${b.config?.features?.copilot?` · <a href="#" onclick="xiGo('copilot');return false">✨ Ask Copilot</a>`:''}</div>`;
}
async function xiFillHome(){ if(!xiEnabled()||!$id('xiHome')) return; XI.styles(); try{ await xiLoad(); }catch(e){ const el=$id('xiHome'); if(el) el.innerHTML=`<div class="card-title">🧠 Call now</div><div class="tv-empty">${esc(e.message)}</div>`; return; } const el=$id('xiHome'); if(el) el.innerHTML=xiHomeInner(); }
function xiGo(tab,id){ _xi.tab=tab; _xi.open=id||0; navigate('tvintel'); }

let _xiBusy=null;
function xiLoad(force){
  if(!force&&_xi.cid===clientId&&_xi.board&&Date.now()-_xi.at<3*60e3) return Promise.resolve(_xi.board);
  return _xiBusy||(_xiBusy=(async()=>{ const cid=clientId; try{ const b=await xiApi('board'); if(_xi.cid!==cid) _xi={..._xi,extra:{}}; _xi.board=b; _xi.at=Date.now(); _xi.cid=cid; return b; }finally{ _xiBusy=null; } })());
}

/* ── The page ── */
function xiTabs(b){
  const f=b.config.features, n=a=>a?.length||0, t=[];
  if(f.copilot&&window.XC) t.push(['copilot','✨ Copilot']);
  if(f.calls) t.push(['calls','📞 Call now',n(b.calls)]);
  if(f.rescue) t.push(['rescue','🛟 Deal rescue',n(b.rescue)]);
  if(b.care) t.push(['care','💙 Customer care',n(b.care)]);
  if(f.links) t.push(['chosen','🔗 Customer choices',n(b.chosen)]);
  if(f.guardian) t.push(['guardian','🛂 Trip guardian',n(b.guardian)]);
  if(f.winback) t.push(['winback','🔁 Next trips',n(b.winback)]);
  if(f.fares) t.push(['watches','🔔 Price watch',n(b.watches)],['fares','💰 Fare memory']);
  if(b.admin&&f.radar) t.push(['radar','📡 Demand']);
  if(b.admin&&f.learning) t.push(['results','📈 Results']);
  return t;
}
async function renderTravelIntel(force){
  const el=$id('xiBody'); if(!el) return; XI.styles();
  if(!xiEnabled()){ el.innerHTML='<div class="card">Travel Intelligence is off. Turn it on in Live Flights → ⚙️ Travel Settings → 🧠 Travel Intelligence.</div>'; return; }
  if(!_xi.board||_xi.cid!==clientId) el.innerHTML='<div class="card">🧠 Reading your enquiries. The first time can take a minute…</div>';
  try{ await xiLoad(force); }catch(e){ el.innerHTML=`<div class="card">${esc(e.message)} <button class="btn btn-secondary btn-sm" onclick="renderTravelIntel(true)">Try again</button></div>`; return; }
  const b=_xi.board, tabs=xiTabs(b); if(!tabs.some(t=>t[0]===_xi.tab)) _xi.tab=tabs[0]?.[0]||'';
  el.innerHTML=`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px"><h2 style="margin:0;font-size:20px">🧠 Travel Intelligence</h2><span class="tv-meta" style="flex:1">${b.refreshed_at?'Updated '+XI.ago(b.refreshed_at):''}</span><button class="btn btn-secondary btn-sm" id="xiRefresh" onclick="xiRefreshNow(this)">↻ Refresh</button></div>
    ${b.refresh_note?`<div class="card" style="margin-bottom:12px">⚠️ Could not read: ${esc(b.refresh_note)}. Showing what was read before.</div>`:''}
    <div role="tablist" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${tabs.map(([k,l,n])=>`<button role="tab" aria-selected="${k===_xi.tab}" class="btn btn-sm ${k===_xi.tab?'btn-primary':'btn-secondary'}" onclick="xiTab('${k}')">${l}${n?` <b>${n}</b>`:''}</button>`).join('')}</div><div id="xiList"></div>`;
  xiDrawTab();
}
function xiTab(k){ _xi.tab=k; _xi.open=0; renderTravelIntel(); }
async function xiRefreshNow(btn){ btn.disabled=true; btn.textContent='Refreshing…'; try{ const r=await xiApi('refresh',{method:'POST',body:'{}'}); if(r.skipped) showToast('Already up to date'); _xi.extra={}; }catch(e){ showToast(e.message); } renderTravelIntel(true); }
const XI_HELP={care:'Booked customers who need something now: from Trips, Umrah & Visa, Packages Pro and Live Flights. Reminders a module already sends by itself are not listed.',calls:'Highest score first. Every point has a reason; open a row to see them all.',rescue:'Quoted customers who went quiet, and why. A message is ready for you to check and send.',chosen:'What customers picked or asked on their option page.',
  guardian:'Trips in the next 60 days with a passport, payment or booking problem.',winback:'Past customers whose usual travel time is coming up.',watches:'You are told when one of your own fares or packages reaches the customer’s price.'};
const XI_EMPTY={care:'Every booked customer is taken care of.',calls:'Nobody needs a call right now.',rescue:'No stopped deals. Good.',chosen:'No choices yet. Make an option page from any enquiry.',guardian:'No problems found for trips in the next 60 days.',winback:'No repeat trips expected soon.',watches:'No price watches. Add one from any enquiry.'};
function xiDrawTab(){
  const el=$id('xiList'), k=_xi.tab, b=_xi.board; if(!el||!k) return;
  if(k==='copilot') return xiCopilotTab(el);
  if(k==='care') return xiCareTab(el,b); if(k==='fares') return xiFares(); if(k==='radar') return xiRadarTab(); if(k==='results') return xiResultsTab();
  const line={ calls:x=>(x.why||[]).filter(w=>w.p>0).slice(0,3).map(w=>esc(w.t)).join(' · ')+(x.best_agent?` · best closer: ${esc(x.best_agent.email.split('@')[0])}`:''),
    chosen:x=>[x.choice&&`Chose “${esc(x.choice)}”${x.by?' · '+esc(x.by):''}`,x.question&&`Asked: “${esc(x.question)}”`].filter(Boolean).join(' · '),
    guardian:x=>x.issues.map(i=>`<span class="${i.level==='error'?'xi-err':'xi-warn'}">${esc(i.message)}</span>`).join('<br>'), winback:x=>esc(x.why),
    watches:x=>x.status==='hit'?`<span class="xi-ok">Reached: ${esc(x.hit?.title||'')} at ${XI.money(x.hit?.price,x.currency)} (target ${XI.money(x.target,x.currency)})</span>`:`Waiting for ${XI.money(x.target,x.currency)} per person` }[k];
  const rows=b[k]||[];
  el.innerHTML=`<div class="tv-meta" style="margin-bottom:8px">${XI_HELP[k]}</div>${rows.length?rows.map(x=>`<div class="card" style="margin-bottom:8px;padding:12px 14px" data-xi="${Number(x.id)}">
    <div style="display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap">${x.score!=null?`<span class="xi-lv ${x.level||''}" title="Score">${x.score}</span>`:''}<div style="flex:1;min-width:200px"><div style="font-weight:700">${esc(x.name||x.phone||'Enquiry')}${x.label&&k!=='rescue'?` <span class="tv-meta">· ${esc(x.label)}</span>`:''}${x.depart?` <span class="tv-meta">· ${XI.day(x.depart)}</span>`:''}${b.admin&&x.owner?` <span class="tv-meta">· ${esc(x.owner.split('@')[0])}</span>`:''}</div><div style="font-size:12.5px;margin-top:3px">${k==='rescue'?`${x.route?esc(x.route)+' · ':''}<b>${esc(x.label)}</b> · quiet for ${x.days} day${x.days===1?'':'s'}${x.quote?` · “${esc(x.quote)}”`:''}${x.options?` · <span class="xi-ok">${x.options} option${x.options===1?'':'s'} to offer</span>`:''}`:line(x)}</div></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn btn-primary btn-sm" onclick="xiOpen(${Number(x.id)})">${k==='rescue'||k==='winback'?'Write message':'Open brief'}</button><button class="btn btn-secondary btn-sm" onclick="openLeadChat(${Number(x.id)})">Chat</button>${['calls','rescue','winback'].includes(k)?`<button class="btn btn-secondary btn-sm" onclick="xiSnooze(${Number(x.id)})" title="Hide from these lists for 3 days">Snooze</button>`:''}</div></div>
    <div class="xi-slot"></div></div>`).join(''):`<div class="card">${XI_EMPTY[k]}</div>`}`;
  if(_xi.open){ const id=_xi.open; _xi.open=0; xiOpen(id); }
}
// ✨ Travel Copilot: the conversation stays while other tabs are opened.
let _xc=null;
function xiCopilotTab(el){
  if(!_xc||_xc.cid!==clientId||_xc.me!==myEmail){ const box=document.createElement('div'); _xc={cid:clientId,me:myEmail,box}; }
  if(!_xc.box.className) _xc.box.className='card';
  el.innerHTML=''; el.appendChild(_xc.box); if(!_xc.p) _xc.p=XC.mount(_xc.box,xiOpts({onSent:()=>{ _xi.at=0; }})); else _xc.p.redraw();
  if(_xi.board.admin){ const d=document.createElement('details'); d.style.marginTop='10px'; d.innerHTML='<summary class="tv-meta" style="cursor:pointer">What the team approved here</summary><div class="tv-meta">Loading…</div>'; el.appendChild(d);
    d.ontoggle=async()=>{ if(!d.open) return; const x=d.lastChild; try{ const r=await xiApi('copilot/log'); x.innerHTML=r.log.length?r.log.map(l=>`<div style="padding:4px 0;border-top:1px solid var(--line)">${XI.ago(l.at)} · ${esc(l.by.split('@')[0])} · ${esc(l.type.replace(/_/g,' '))}${l.name?' · '+esc(l.name):''} · ${esc(l.status)}${l.note?' · '+esc(l.note):''}</div>`).join(''):'Nothing yet.'; }catch(e){ x.textContent=e.message; } }; }
}
function xiCareTab(el,b){
  el.innerHTML=`<div class="tv-meta" style="margin-bottom:8px">${XI_HELP.care}</div>${b.care.length?b.care.map((x,i)=>`<div class="card" style="margin-bottom:8px;padding:12px 14px" data-care="${i}"><div style="display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap"><div style="flex:1;min-width:200px"><div style="font-weight:700">${esc(x.name||x.phone||'Customer')} <span class="tv-meta">· ${esc(x.label)}${x.depart?' · '+XI.day(x.depart):''}</span></div>
    <div style="font-size:12.5px">${x.issues.map(i=>`<div class="${i.level==='error'?'xi-err':i.level==='warn'?'xi-warn':''}">${esc(i.text)}</div>`).join('')}</div><div class="tv-meta">${esc(x.module)} ${esc(x.ref||'')}${x.id?'':' · no enquiry linked, so message from the module'}</div></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">${x.id?`<button class="btn btn-primary btn-sm" data-do="brief">Help this customer</button><button class="btn btn-secondary btn-sm" data-do="chat">Chat</button>`:''}<button class="btn btn-secondary btn-sm" data-do="open">Open booking</button></div></div><div class="xi-slot"></div></div>`).join(''):`<div class="card">${XI_EMPTY.care}</div>`}`;
  el.querySelectorAll('[data-care]').forEach(row=>row.querySelectorAll('[data-do]').forEach(btn=>btn.onclick=()=>{
    const x=b.care[row.dataset.care], slot=row.querySelector('.xi-slot');
    if(btn.dataset.do==='open') return xiGoRecord(x.open); if(btn.dataset.do==='chat') return openLeadChat(x.id);
    if(slot.innerHTML){ slot.innerHTML=''; slot._xi=null; return; }
    slot.style.cssText='margin-top:10px;padding-top:10px;border-top:1px solid var(--line)'; XI.mount(slot,x.id,xiOpts({onSent:()=>{ _xi.at=0; }}));
  }));
}
function xiOpen(id){
  const slot=document.querySelector(`#xiList [data-xi="${id}"] .xi-slot`); if(!slot) return;
  if(slot.innerHTML){ slot.innerHTML=''; slot._xi=null; return; }
  slot.style.cssText='margin-top:10px;padding-top:10px;border-top:1px solid var(--line)';
  if(_xi.tab==='winback') return xiWinback(slot,id);
  XI.mount(slot,id,xiOpts({kind:_xi.tab==='watches'&&_xi.board.watches.find(w=>w.id===id)?.status==='hit'?'watch':'',onSent:()=>{ _xi.at=0; }}));
}
// A past customer has no open enquiry to brief, only a message to check and send.
async function xiWinback(slot,id){
  slot.innerHTML='<div class="xi xi-m">Writing…</div>';
  try{
    const show=d=>{ slot.innerHTML=`<div class="xi"><textarea aria-label="Message">${esc(d.text)}</textarea>${d.ai_note?`<div class="xi-warn">${esc(d.ai_note)}</div>`:''}${d.window_open?'':`<div class="xi-warn">WhatsApp’s 24-hour window is closed. ${d.template?`Send will use your approved template “${esc(d.template)}”, not this text.`:'Add an approved template in Travel Settings → Travel Intelligence, or copy this text and send it from your phone.'}</div>`}
      <div class="xi-row"><button class="xi-btn pri" ${d.window_open||d.template?'':'disabled'}>${d.window_open||!d.template?'Send on WhatsApp':'Send template'}</button><button class="xi-btn">Copy</button>${_xi.board.config.features.ai?'<button class="xi-btn">✨ Write again</button>':''}</div></div>`;
      const [send,copy,ai]=slot.querySelectorAll('button'), text=()=>slot.querySelector('textarea').value;
      send.onclick=async()=>{ send.disabled=true; try{ const r=await xiApi('send',{method:'POST',body:JSON.stringify({lead_id:id,kind:'winback',reason:'winback',text:text()})}); showToast(r.note||'✓ Sent'); _xi.board.winback=_xi.board.winback.filter(x=>x.id!==id); renderTravelIntel(); }catch(e){ showToast(e.message); send.disabled=false; } };
      copy.onclick=()=>navigator.clipboard.writeText(text()).then(()=>showToast('✓ Copied'),()=>showToast('Could not copy'));
      if(ai) ai.onclick=async()=>{ ai.disabled=true; try{ show(await get(true)); }catch(e){ showToast(e.message); ai.disabled=false; } }; };
    const get=ai=>xiApi('draft',{method:'POST',body:JSON.stringify({lead_id:id,kind:'winback',ai})}); show(await get(!!_xi.board.config.features.ai));
  }catch(e){ slot.innerHTML=`<div class="xi xi-m">${esc(e.message)}</div>`; }
}
async function xiSnooze(id){ try{ await xiApi('snooze',{method:'POST',body:JSON.stringify({lead_id:id,days:3})}); for(const k of ['calls','rescue','winback']) if(_xi.board[k]) _xi.board[k]=_xi.board[k].filter(x=>x.id!==id); showToast('Hidden for 3 days'); renderTravelIntel(); }catch(e){ showToast(e.message); } }

const xiBandHtml=(t,b)=>b?`<div style="flex:1;min-width:210px"><div class="tv-meta">${t}</div>${b.n>=8?`<div style="font-size:18px;font-weight:700">${XI.money(b.low,b.currency)} – ${XI.money(b.high,b.currency)}</div><div class="tv-meta">usual, per person · lowest ${XI.money(b.min,b.currency)} · ${b.n} prices${b.won?`<br>booked ones: ${XI.money(b.won.low,b.currency)} – ${XI.money(b.won.high,b.currency)}`:''}</div>`:`<div>${b.n} price${b.n===1?'':'s'} so far</div><div class="tv-meta">The usual range shows from 8 prices.</div>`}</div>`:'';
async function xiFares(dest){
  const el=$id('xiList'), d=dest??_xi.extra.dest??''; el.innerHTML='<div class="card">Loading…</div>';
  try{
    const r=await xiApi('fares?dest='+encodeURIComponent(d)); if(_xi.tab!=='fares') return; _xi.extra.dest=d;
    const src={trip:'Trip',quote:'Live quote',manual:'Recorded',offer:'Your fare'};
    el.innerHTML=`<div class="tv-meta" style="margin-bottom:8px">Every price your team quoted, booked or put on sale in the last year. It shows what was usual, not what fares will do next.</div>
      <form class="card" style="margin-bottom:10px;display:flex;gap:8px;flex-wrap:wrap" onsubmit="xiFares($id('xiDest').value);return false"><input id="xiDest" list="xiPlaces" value="${esc(d)}" placeholder="Destination, for example Dubai" style="flex:1;min-width:180px"><datalist id="xiPlaces">${r.places.map(p=>`<option value="${esc(p.label||p.key)}">`).join('')}</datalist><button class="btn btn-primary btn-sm">Show</button></form>
      ${d?`<div class="card" style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:10px">${xiBandHtml('Tickets',r.fare)+xiBandHtml('Packages',r.package)||'No prices for this destination yet.'}</div>`:''}
      ${r.rows.length?`<div class="card" style="overflow:auto"><table class="table" style="width:100%;font-size:12.5px"><thead><tr><th align="left">When</th><th align="left">From</th><th align="left">Travel date</th><th align="right">Total</th><th align="right">Per person</th><th align="left"></th></tr></thead><tbody>${r.rows.map(x=>`<tr><td>${XI.day(x.at)}</td><td>${src[x.src]||''}</td><td>${XI.day(x.travel_date)}</td><td align="right">${XI.money(x.amount,x.currency)}</td><td align="right">${x.per_person?XI.money(x.per_person,x.currency):'—'}</td><td>${x.won?'✅ booked':''}</td></tr>`).join('')}</tbody></table></div>`:''}`;
  }catch(e){ el.innerHTML=`<div class="card">${esc(e.message)}</div>`; }
}
async function xiRadarTab(){
  const el=$id('xiList'); el.innerHTML='<div class="card">Loading…</div>';
  try{
    const r=await xiApi('radar'); if(_xi.tab!=='radar') return; const max=Math.max(1,...r.destinations.map(d=>d.now));
    el.innerHTML=`<div class="card" style="margin-bottom:10px"><div class="card-title">📡 What people ask for (last 30 days)</div>${r.destinations.length?r.destinations.map(d=>`<div style="display:flex;gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--line);flex-wrap:wrap"><div style="width:130px;font-weight:600">${esc(d.label)}</div><div style="flex:1;min-width:110px;height:8px;border-radius:9px;background:var(--line)"><div style="height:8px;border-radius:9px;background:var(--accent);width:${Math.round(d.now*100/max)}%"></div></div><div style="font-size:12.5px;min-width:200px">${d.now} enquir${d.now===1?'y':'ies'}${d.trend!=null?` · ${d.trend>0?'▲':d.trend<0?'▼':''} ${Math.abs(d.trend)}%`:''}${d.rate!=null?` · ${d.rate}% booked`:''}${d.note?`<div class="xi-warn">${esc(d.note)}</div>`:''}</div></div>`).join(''):'<div class="tv-empty">No enquiries with a destination in the last 30 days.</div>'}</div>
      <div class="card"><div class="card-title">👥 Could travel together</div>${r.groups.length?r.groups.map(g=>`<div style="padding:9px 0;border-top:1px solid var(--line)"><b>${esc(g.label)}</b> · ${XI.day(g.from)}${g.to!==g.from?' – '+XI.day(g.to):''} · ${g.pax} travellers<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${g.leads.map(l=>`<button class="btn btn-secondary btn-sm" onclick="openDetail(${Number(l.id)})">${esc(l.name||'Enquiry')}${l.pax?` (${l.pax})`:''}</button>`).join('')}</div></div>`).join(''):'<div class="tv-empty">No group found: this needs different customers going to the same place within 7 days.</div>'}<div class="tv-meta" style="margin-top:8px">Ask for a group rate first. Customers are never told about each other.</div></div>`;
  }catch(e){ el.innerHTML=`<div class="card">${esc(e.message)}</div>`; }
}
async function xiResultsTab(days){
  const el=$id('xiList'); if(days) _xi.extra.days=days; el.innerHTML='<div class="card">Loading…</div>';
  try{
    const r=await xiApi('results?days='+(_xi.extra.days||90)); if(_xi.tab!=='results') return;
    const list=(t,rows,f,empty)=>`<div class="card"><div class="card-title">${t}</div>${rows.length?rows.map(x=>`<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-top:1px solid var(--line);font-size:13px">${f(x)}</div>`).join(''):`<div class="tv-empty">${empty}</div>`}</div>`;
    el.innerHTML=`<div style="display:flex;gap:6px;margin-bottom:10px">${[30,90,180,365].map(d=>`<button class="btn btn-sm ${d===r.days?'btn-primary':'btn-secondary'}" onclick="xiResultsTab(${d})">${d} days</button>`).join('')}</div>
      <div class="tv-kpis">${[['Enquiries',r.total],['Booked',r.won],['Lost',r.lost],['Messages sent here',r.results.sent],['Replied',r.results.replied],['Booked after a message',r.results.won]].map(([l,n])=>`<div class="stat"><div class="stat-lbl">${l}</div><div class="stat-val">${n}</div></div>`).join('')}</div>
      <div class="tv-grid">${list('Why enquiries were lost',r.reasons,x=>`<span>${esc(x.label)}</span><b>${x.n}</b>`,'No lost enquiries in this period.')}${list('Which messages work',r.results.by,x=>`<span>${esc(x.label)}</span><span>${x.sent} sent · ${x.replied} replied · <b>${x.won} booked</b></span>`,'No messages sent from here yet.')}</div>
      <div class="tv-grid">${list('Booked rate by destination',r.destinations,x=>`<span>${esc(x.key)}</span><span><b>${x.rate}%</b> of ${x.closed}</span>`,'Shows after 5 finished enquiries for a destination.')}${list('Booked rate by agent',r.agents,x=>`<span>${esc(x.key.split('@')[0])}</span><span><b>${x.rate}%</b> of ${x.closed}</span>`,'Shows after 5 finished enquiries for an agent.')}</div>
      <div class="tv-meta">“Booked after a message” means the booking came within 30 days of it. It does not prove the message was the reason.</div>`;
  }catch(e){ el.innerHTML=`<div class="card">${esc(e.message)}</div>`; }
}

// Saved in Live Agency → ⚙️ Travel Settings (inside a frame): the menu follows straight away.
window.addEventListener('message',ev=>{
  const d=ev.data; if(d?.type==='xi:open'&&(ev.origin===location.origin||(location.protocol==='file:'&&ev.origin==='null'))) return xiEnabled()&&xiGoRecord(d.open);
  if(!d||d.type!=='xi:settings'||typeof clientRecord==='undefined'||!clientRecord) return;
  if(ev.origin!==location.origin&&!(location.protocol==='file:'&&ev.origin==='null')) return;
  clientRecord.travel_intel_enabled=d.enabled?'Yes':'No'; _xi={..._xi,board:null,at:0};
  if(typeof tvApply==='function') tvApply();
});
