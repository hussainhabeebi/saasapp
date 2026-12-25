/* ── Analytical Home (Phase 1) ─────────────────────────────────────────────────────────────────────
   Home no longer downloads every lead. It shows one small summary from the Worker (GET /home/summary:
   today's tiles, the last 6 months, sources, outcomes, pipeline, team, short lists), kept on this
   device (localStorage) and drawn from there at once. It is fetched once per session, when the
   system is up — not live, not on a timer; "Refresh" asks for a newer one (the Worker rebuilds at
   most every 10 minutes). If the account's leads aren't on the main database yet the Worker says
   {ready:false} and the old Home (which loads leads) comes back.
   Globals used from dashboard.html: $id, esc, CONFIG, ncAuthHeaders, clientId, myEmail, lvLib,
   LEAD_ORIGINS, stageLabel, getTeamMembers, navigate, homeWantLeads, openDetail. */
(function(){
  const COLORS=['#0EA5E9', '#10B981', '#F59E0B', '#8B5CF6', '#EF4444', '#14B8A6', '#EC4899', '#64748B', '#84CC16'];
  let fetchedThisSession=false, inflight=null, charts=[], retryOnline=false;
  const KEY=()=>`lv_home_snap_${typeof clientId!=='undefined'?clientId:''}_${String(typeof myEmail!=='undefined'?myEmail:'').toLowerCase()}`;
  const readCache=()=>{ try{ return JSON.parse(localStorage.getItem(KEY())||'null'); }catch(e){ return null; } };
  const writeCache=(s)=>{ try{ localStorage.setItem(KEY(), JSON.stringify({...s, _savedAt:Date.now()})); }catch(e){} };
  const n=(v)=>Number(v||0).toLocaleString();
  const ago=(iso)=>{ const s=Math.max(0, (Date.now()-Date.parse(iso))/1000); return s<90?'just now':s<3600?`${Math.round(s/60)} min ago`:s<86400?`${Math.round(s/3600)} h ago`:`${Math.round(s/86400)} days ago`; };
  const monthName=(ym)=>new Date(ym+'-01T00:00:00Z').toLocaleString('en-GB', {month:'short', timeZone:'UTC'});
  // LEAD_ORIGINS is a top-level const in dashboard.html (shared scope, not a window property).
  const originLabel=(k)=>{ let o=null; try{ o=(typeof LEAD_ORIGINS!=='undefined'?LEAD_ORIGINS:{})[k]; }catch(e){} return o?`${o.icon} ${o.label}`:(k==='unknown'?'❔ Older lead':k); };
  const stageName=(s)=>{ try{ return typeof stageLabel==='function'?stageLabel(s):s; }catch(e){ return s; } };
  const ownerName=(e)=>{ if(e==='(unassigned)') return 'Unassigned'; try{ return (getTeamMembers().find(m=>String(m.email||'').toLowerCase()===e)||{}).name||e; }catch(x){ return e; } };
  const delta=(now, before, label)=>{
    if(!before && !now) return `<span class="hi-d">${label}: 0</span>`;
    if(!before) return `<span class="hi-d up">new vs ${label}</span>`;
    const p=Math.round((now-before)/before*100);
    return `<span class="hi-d ${p>0?'up':p<0?'down':''}">${p>0?'▲':p<0?'▼':'='} ${Math.abs(p)}% vs ${label}</span>`;
  };

  // Is there an overview saved on this device? Then Home never needs the lead list (dashboard.html
  // _leadsNeeded). Without one — the first open after the update — leads load as before while the
  // overview is fetched; from the next open on, Home is the overview alone.
  window.homeInsightsCached=()=>!!readCache()?.ready && !window.homeInsightsOff;
  function enable(on){
    document.body.classList.toggle('lv-home-snap', on);
    const box=$id('homeInsights'); if(box) box.style.display=on?'':'none';
  }
  async function fetchSummary(force){
    if(inflight) return inflight;
    if(fetchedThisSession && !force) return null;
    if(navigator.onLine===false) return null;
    inflight=(async()=>{
      try{
        const r=await fetch(`${CONFIG.WORKER_BASE}/home/summary${force?'?refresh=1':''}`, {headers:ncAuthHeaders()});
        if(!r.ok) throw new Error('HTTP '+r.status);
        const d=await r.json(); fetchedThisSession=true; return d;
      }finally{ inflight=null; }
    })();
    return inflight;
  }

  // Draw Home from the device copy now; ask the Worker once (per session) when it's up.
  window.homeInsightsShow=async function({force=false}={}){
    const box=$id('homeInsights'); if(!box) return;
    const cached=readCache();
    if(cached?.ready){ enable(true); render(box, cached, {fromCache:!fetchedThisSession}); }
    // No saved overview yet: a placeholder above the old Home (which stays, with leads) until it arrives.
    else if(!fetchedThisSession){ box.style.display=''; box.innerHTML=`<div class="section-card hi-card"><div class="hi-head"><b>📊 Business overview</b><span class="hi-meta">Preparing your overview…</span></div><div class="hi-tiles">${'<div class="hi-tile sk"></div>'.repeat(6)}</div></div>`; }
    let d=null;
    try{ d=await fetchSummary(force); }
    catch(e){
      // No saved overview on this device yet: the old Home for now (it shows the device's saved leads).
      if(!cached?.ready){ enable(false); try{ if(!allLeads.length) homeWantLeads(); }catch(x){} }
      else $id('hiStatus') && ($id('hiStatus').textContent=`Saved copy from ${ago(cached.built_at)} · couldn't update (${e.message})`);
      if(!retryOnline){ retryOnline=true; addEventListener('online', ()=>{ retryOnline=false; window.homeInsightsShow(); }, {once:true}); }
      return;
    }
    if(!d) return;
    if(d.ready!==true){
      // Leads not on the main database yet (or an unexpected answer): the old Home, which loads leads itself.
      window.homeInsightsOff=true; enable(false);
      try{ if(!allLeads.length) homeWantLeads(); }catch(e){}
      return;
    }
    writeCache(d); enable(true); render(box, d, {fromCache:false});
  };
  window.homeInsightsRefresh=()=>window.homeInsightsShow({force:true});
  // Open a lead from Home's lists: the lead list is loaded on first use.
  window.homeOpenLead=async function(id){
    try{ await homeWantLeads(); }catch(e){}
    openDetail(Number(id));
  };

  function render(box, s, {fromCache}){
    charts.forEach(c=>{ try{ c.destroy(); }catch(e){} }); charts=[];
    const t=s.tiles||{}, m=s.months||[];
    const tile=(label, value, sub, cls='')=>`<div class="hi-tile ${cls}"><div class="hi-tl">${label}</div><div class="hi-tv">${value}</div><div class="hi-ts">${sub||''}</div></div>`;
    const waitTxt=t.chats_waiting==null?'—':n(t.chats_waiting);
    const sources=Object.keys(s.sources||{});
    const list=(rows, empty, line)=>rows?.length?rows.map(line).join(''):`<div class="hi-empty">${empty}</div>`;
    box.innerHTML=`
      <div class="section-card hi-card">
        <div class="hi-head"><b>📊 Business overview${s.scope==='mine'?' — my leads':''}</b>
          <span class="hi-meta" id="hiStatus">${fromCache?`Saved copy · ${esc(ago(s.built_at))}`:`Updated ${esc(ago(s.built_at))}`}</span>
          <button class="btn-ghost hi-refresh" onclick="homeInsightsRefresh()" title="Get a newer overview">↻ Refresh</button></div>
        <div class="hi-tiles">
          ${tile('New today', n(t.today), delta(t.today, t.same_day_last_week, 'same day last week'), 'accent')}
          ${tile('This month', n(t.month), delta(t.month, t.last_month, 'last month'))}
          ${tile('Won this month', n(t.won_month), delta(t.won_month, t.won_last_month, 'last month'))}
          ${tile('Open pipeline', n(t.open), `${n(t.hot)} hot · ${n(t.total)} all time`)}
          ${tile('Follow-ups', n((t.followups_due||0)+(t.followups_overdue||0)), `${n(t.followups_overdue)} overdue · ${n(t.followups_due)} today`, t.followups_overdue?'warn':'')}
          ${tile('Chats waiting', waitTxt, t.oldest_wait?`oldest ${esc(ago(t.oldest_wait))}`:'', t.chats_waiting?'warn':'')}
          ${tile('Conversion (6 months)', `${t.conversion_6m||0}%`, `${n(s.outcomes_6m?.won)} won of ${n((s.outcomes_6m?.won||0)+(s.outcomes_6m?.lost||0)+(s.outcomes_6m?.open||0))}`)}
        </div>
        <div class="hi-grid">
          <div class="hi-panel hi-wide"><div class="hi-pt">Last 6 months — leads, won and lost</div><div class="hi-chart"><canvas id="hiMonthly"></canvas></div></div>
          <div class="hi-panel"><div class="hi-pt">Outcome (6 months)</div><div class="hi-chart hi-pie"><canvas id="hiOutcome"></canvas></div></div>
          <div class="hi-panel"><div class="hi-pt">Pipeline now</div><div class="hi-chart hi-pie"><canvas id="hiStages"></canvas></div></div>
        </div>
        <div class="hi-panel"><div class="hi-pt">Lead sources — month by month</div>
          <div class="hi-pies">${m.map((ym, i)=>`<div class="hi-mpie"><canvas id="hiSrc${i}"></canvas><div class="hi-mlab">${esc(monthName(ym))} · ${n(s.monthly?.leads?.[i])}</div></div>`).join('')}</div>
          <div class="hi-legend">${sources.map((k, i)=>`<span><i style="background:${COLORS[i%COLORS.length]}"></i>${esc(originLabel(k))}</span>`).join('')}</div>
        </div>
        <div class="hi-grid">
          <div class="hi-panel"><div class="hi-pt">🔥 Hot leads</div>${list(s.lists?.hot, 'No hot leads right now', r=>`<button class="hi-row" onclick="homeOpenLead(${Number(r.id)})"><b>${esc(r.name||'Lead')}</b><span>${esc(stageName(r.stage))}${r.text?' · '+esc(r.text):''}</span></button>`)}</div>
          <div class="hi-panel"><div class="hi-pt">⏰ Follow-ups due</div>${list(s.lists?.followups, 'No follow-ups due 🎉', r=>`<button class="hi-row" onclick="homeOpenLead(${Number(r.id)})"><b>${esc(r.name||'Lead')}</b><span class="${r.overdue?'hi-od':''}">${r.overdue?'Overdue':'Today'} · ${esc(r.due)}</span></button>`)}</div>
          <div class="hi-panel"><div class="hi-pt">🆕 Newest leads</div>${list(s.lists?.recent, 'No leads yet', r=>`<button class="hi-row" onclick="homeOpenLead(${Number(r.id)})"><b>${esc(r.name||'Lead')}</b><span>${esc(originLabel(r.origin))} · ${esc(String(r.at||'').slice(0, 10))}</span></button>`)}</div>
        </div>
        ${s.team?.length?`<div class="hi-panel"><div class="hi-pt">👥 Team (6 months)</div><div style="overflow:auto"><table class="hi-team"><thead><tr><th>Person</th><th>Leads</th><th>Won</th><th>Lost</th><th>Open</th><th>This month</th><th>Conversion</th></tr></thead>
          <tbody>${s.team.map(r=>`<tr><td>${esc(ownerName(r.owner))}</td><td>${n(r.leads)}</td><td>${n(r.won)}</td><td>${n(r.lost)}</td><td>${n(r.open)}</td><td>${n(r.month)}</td><td>${n(r.rate)}%</td></tr>`).join('')}</tbody></table></div></div>`:''}
      </div>`;
    drawCharts(s);
  }

  function drawCharts(s){
    const go=()=>{
      if(!window.Chart) return;
      const m=s.months||[], labels=m.map(monthName);
      const mk=(id, cfg)=>{ const el=$id(id); if(el) charts.push(new Chart(el, cfg)); };
      const pieOpts={responsive:true, maintainAspectRatio:false, plugins:{legend:{position:'bottom', labels:{boxWidth:10, font:{size:11}}}}};
      mk('hiMonthly', {type:'bar', data:{labels, datasets:[
        {label:'Leads', data:s.monthly?.leads||[], backgroundColor:'#0EA5E9'},
        {label:'Won', data:s.monthly?.won||[], backgroundColor:'#10B981'},
        {label:'Lost', data:s.monthly?.lost||[], backgroundColor:'#EF4444'}]},
        options:{responsive:true, maintainAspectRatio:false, plugins:{legend:{position:'bottom', labels:{boxWidth:10, font:{size:11}}}}, scales:{y:{beginAtZero:true, ticks:{precision:0}}}}});
      const o=s.outcomes_6m||{};
      mk('hiOutcome', {type:'pie', data:{labels:['Won', 'Lost', 'Open'], datasets:[{data:[o.won||0, o.lost||0, o.open||0], backgroundColor:['#10B981', '#EF4444', '#CBD5E1']}]}, options:pieOpts});
      const st=Object.entries(s.stages||{});
      mk('hiStages', {type:'doughnut', data:{labels:st.map(([k])=>stageName(k)), datasets:[{data:st.map(([, v])=>v), backgroundColor:st.map((_, i)=>COLORS[i%COLORS.length])}]}, options:pieOpts});
      const src=Object.entries(s.sources||{});
      m.forEach((ym, i)=>{
        const vals=src.map(([, arr])=>arr[i]||0);
        mk('hiSrc'+i, {type:'pie', data:{labels:src.map(([k])=>originLabel(k)), datasets:[{data:vals.some(Boolean)?vals:[1], backgroundColor:vals.some(Boolean)?src.map((_, j)=>COLORS[j%COLORS.length]):['#E2E8F0']}]},
          options:{responsive:true, maintainAspectRatio:false, plugins:{legend:{display:false}, tooltip:{enabled:vals.some(Boolean)}}}});
      });
    };
    if(window.Chart) go(); else if(typeof lvLib==='function') lvLib('chart').then(go, ()=>{});
  }
})();
