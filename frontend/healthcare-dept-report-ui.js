// 🏥 Reports → Departments (healthcare accounts). Leads split by department: from the lead's booked
// appointment (its doctor's, else its service's department), otherwise from what the patient wrote
// in chat (department, service and doctor names). GET /reports/healthcare-departments.
// Uses the Reports page globals: rptLeads, allLeads, _rptOlder, rptLoadOlderLeads, _rptFilters,
// isWonLead, isLostLead, getTeamMembers, csEmailKey, esc, $id, CONFIG, ncAuthHeaders, openDetail.
(function(){
  const HD={data:null, at:0, key:'', loading:false, open:null};

  function periodRange(){
    const f=(typeof _rptFilters!=='undefined'&&_rptFilters)||{}; const now=new Date(); const ymd=d=>d.toISOString().slice(0, 10);
    if(f.period==='today') return {from:ymd(now), to:ymd(now)};
    if(f.period==='week'){ const d=new Date(now); d.setDate(now.getDate()-now.getDay()); return {from:ymd(d), to:''}; }
    if(f.period==='month') return {from:ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to:''};
    if(f.period==='year') return {from:ymd(new Date(now.getFullYear(), 0, 1)), to:''};
    if(f.period==='custom') return {from:f.from||'', to:f.to||''};
    return {from:'', to:''};
  }

  async function load(force){
    const r=periodRange(), key=`${r.from}|${r.to}`;
    if(HD.loading || (!force && HD.data && HD.key===key && Date.now()-HD.at<120000)) return;
    HD.loading=true;
    try{
      const q=new URLSearchParams(); if(r.from) q.set('from', r.from); if(r.to) q.set('to', r.to);
      const res=await fetch(`${CONFIG.WORKER_BASE}/reports/healthcare-departments?${q}`, {headers:ncAuthHeaders()});
      const d=await res.json();
      if(!res.ok || d.error) throw new Error(d.error||`HTTP ${res.status}`);
      HD.data=d; HD.key=key; HD.at=Date.now(); HD.error='';
    }catch(e){ HD.error=e.message; }
    finally{ HD.loading=false; }
    if((typeof _reportsPage!=='undefined'&&_reportsPage==='hcdept')) render();
  }

  function leadsInView(){
    const older=typeof _rptOlder!=='undefined'?_rptOlder:null;
    if(typeof rptLoadOlderLeads==='function' && older && !older.loading && Date.now()-older.at>300000)
      rptLoadOlderLeads().then(()=>{ if((typeof _reportsPage!=='undefined'&&_reportsPage==='hcdept')) render(); });
    const ids=new Set(allLeads.map(l=>l.Id));
    return rptLeads(allLeads.concat(((older||{}).list||[]).filter(l=>!ids.has(l.Id))));
  }

  function render(){
    const el=$id('reportsContent'); if(!el) return;
    const r=periodRange();
    if(!HD.data || HD.key!==`${r.from}|${r.to}`){
      if(!HD.error){ el.innerHTML='<div style="text-align:center;padding:40px;color:var(--muted)">Loading departments…</div>'; load(); return; }
    }
    if(HD.error && !HD.data){ el.innerHTML=`<div class="s-note">Could not load the department report: ${esc(HD.error)} <a href="#" onclick="hdReportReload();return false">Try again</a></div>`; return; }
    const d=HD.data;
    if(!d.departments.length){
      el.innerHTML='<div class="card"><div class="card-title">🏥 Leads by Department</div><div class="s-note">No departments yet. Add them in Healthcare → Departments (and link doctors and services to them) to see leads split by department.</div></div>';
      return;
    }
    const names=Object.fromEntries(d.departments.map(x=>[String(x.id), x.name]));
    const UN='Not identified';
    const deptOf=l=>{ const a=d.leads[l.Id]||d.leads[String(l.Id)]; return a&&names[a.d]?{name:names[a.d], id:String(a.d), via:a.via}:{name:UN, id:'0', via:''}; };
    const leads=leadsInView();
    const dealCcy=clientRecord?.deal_currency||allLeads.find(l=>l.DealCurrency)?.DealCurrency||'';
    const money=n=>n?(dealCcy?dealCcy+' ':'')+Math.round(n).toLocaleString():'—';
    const rows={};
    for(const x of d.departments) rows[String(x.id)]={id:String(x.id), name:x.name, total:0, open:0, won:0, lost:0, value:0, appt:0, chat:0, leads:[]};
    rows['0']={id:'0', name:UN, total:0, open:0, won:0, lost:0, value:0, appt:0, chat:0, leads:[]};
    for(const l of leads){
      const dep=deptOf(l), row=rows[dep.id];
      row.total++; row.leads.push({l, via:dep.via});
      if(dep.via==='appointment') row.appt++; else if(dep.via==='chat') row.chat++;
      if(isWonLead(l)){ row.won++; row.value+=Number(l.DealValue)||0; }
      else if(isLostLead(l)) row.lost++;
      else row.open++;
    }
    const list=Object.values(rows).filter(x=>x.total||x.id!=='0'&&(d.appointments[x.id]?.booked)).sort((a, b)=>(a.id==='0')-(b.id==='0')||b.total-a.total||a.name.localeCompare(b.name));
    const tot=list.reduce((t, x)=>({total:t.total+x.total, open:t.open+x.open, won:t.won+x.won, lost:t.lost+x.lost, value:t.value+x.value}), {total:0, open:0, won:0, lost:0, value:0});
    const pct=x=>x.total?Math.round(x.won/x.total*100)+'%':'—';
    const ap=id=>d.appointments[id]||{booked:0, completed:0, cancelled:0, no_show:0};
    const identified=tot.total-(rows['0'].total||0);
    const top=list.filter(x=>x.id!=='0')[0];
    const max=Math.max(1, ...list.map(x=>x.total));
    // Department × team member (owner) and × lead source.
    const cols=list.map(x=>x.name);
    const cross=key=>{
      const m={};
      for(const x of list) for(const {l} of x.leads){ const k=key(l); (m[k]=m[k]||{})[x.name]=(m[k][x.name]||0)+1; }
      return Object.entries(m).map(([k, c])=>({k, c, n:Object.values(c).reduce((a, b)=>a+b, 0)})).sort((a, b)=>b.n-a.n);
    };
    const staffNames=Object.fromEntries(getTeamMembers().map(m=>[csEmailKey(m.email), m.name||m.email]));
    const byOwner=cross(l=>{ const k=csEmailKey(l.Owner)||''; return k?(staffNames[k]||k):'Unassigned'; });
    const bySource=cross(l=>String(l.Source||'').trim()||'Unknown');
    const crossTable=(title, id, label, rowsX)=>`<div class="card" style="margin-bottom:14px"><div class="card-title">${title}</div>
      <div style="overflow-x:auto"><table class="leads-tbl" id="${id}" style="width:100%;min-width:${Math.max(480, 160+cols.length*110)}px">
        <thead><tr><th>${label}</th>${cols.map(c=>`<th>${esc(c)}</th>`).join('')}<th>Total</th></tr></thead>
        <tbody>${rowsX.map(o=>`<tr><td>${esc(o.k)}</td>${cols.map(c=>`<td>${o.c[c]||0}</td>`).join('')}<td><b>${o.n}</b></td></tr>`).join('')}</tbody>
      </table></div></div>`;
    const drill=HD.open&&rows[HD.open]?rows[HD.open]:null;
    el.innerHTML=`
      <div class="s-note" style="margin-bottom:12px">Each lead's department comes from its <b>booked appointment</b> (the doctor's, else the service's department). Without one, from what the patient <b>wrote in chat</b> — department, service or doctor names. Period and member filters apply; leads are counted by the date they came in.</div>
      <div style="display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-bottom:14px">
        <div class="stat"><div class="stat-lbl">Leads</div><div class="stat-val">${tot.total}</div></div>
        <div class="stat"><div class="stat-lbl">Department identified</div><div class="stat-val">${identified}${tot.total?` <span style="font-size:12px;color:var(--muted)">(${Math.round(identified/tot.total*100)}%)</span>`:''}</div></div>
        <div class="stat"><div class="stat-lbl">Top department</div><div class="stat-val" style="font-size:16px">${top&&top.total?esc(top.name):'—'}</div></div>
        <div class="stat"><div class="stat-lbl">Conversion</div><div class="stat-val">${pct(tot)}</div></div>
      </div>
      <div class="card" style="margin-bottom:14px">
        <div class="card-title" style="display:flex;align-items:center;gap:8px">🏥 Leads by Department <span style="flex:1"></span><button class="btn btn-secondary btn-sm" onclick="hdReportReload()">↻ Refresh</button></div>
        <div style="overflow-x:auto"><table class="leads-tbl" id="rptHcDeptTbl" style="width:100%;min-width:820px">
          <thead><tr><th>Department</th><th>Leads</th><th style="min-width:110px">Share</th><th>Open</th><th>Won</th><th>Lost</th><th>Conversion</th><th>Won Value</th><th title="Appointments in the period">Appointments</th><th title="Completed / cancelled / no-show">Done · Cancel · No-show</th><th title="How the department was found">From booking · chat</th></tr></thead>
          <tbody>${list.map(x=>{ const a=ap(x.id); return `<tr style="cursor:pointer${HD.open===x.id?';background:var(--bg)':''}" onclick="hdReportOpen('${x.id}')">
            <td>${x.id==='0'?'❔':'🏥'} ${esc(x.name)}</td><td><b>${x.total}</b></td>
            <td><div style="background:var(--line);border-radius:4px;height:8px"><div style="background:#2563EB;border-radius:4px;height:8px;width:${Math.round(x.total/max*100)}%"></div></div><span style="font-size:11px;color:var(--muted)">${tot.total?Math.round(x.total/tot.total*100):0}%</span></td>
            <td>${x.open}</td><td style="color:#047857">${x.won}</td><td style="color:#B91C1C">${x.lost}</td><td>${pct(x)}</td><td>${money(x.value)}</td>
            <td>${x.id==='0'?'—':a.booked}</td><td>${x.id==='0'?'—':`${a.completed} · ${a.cancelled} · ${a.no_show}`}</td><td>${x.id==='0'?'—':`${x.appt} · ${x.chat}`}</td></tr>`; }).join('')}</tbody>
          <tfoot><tr style="font-weight:700"><td>Total</td><td>${tot.total}</td><td></td><td>${tot.open}</td><td>${tot.won}</td><td>${tot.lost}</td><td>${pct(tot)}</td><td>${money(tot.value)}</td><td>${Object.entries(d.appointments).reduce((n, [, a])=>n+a.booked, 0)}</td><td></td><td></td></tr></tfoot>
        </table></div>
        <div class="s-note" style="margin-top:6px">Click a department to see its leads.</div>
      </div>
      ${drill?`<div class="card" style="margin-bottom:14px"><div class="card-title" style="display:flex;gap:8px;align-items:center">${esc(drill.name)} — ${drill.total} lead${drill.total===1?'':'s'}<span style="flex:1"></span><button class="btn btn-secondary btn-sm" onclick="hdReportOpen('')">Close</button></div>
        ${drill.total?`<div style="overflow-x:auto"><table class="leads-tbl" id="rptHcDeptLeads" style="width:100%;min-width:560px"><thead><tr><th>Lead</th><th>Phone</th><th>Stage</th><th>Source</th><th>Came in</th><th>Found from</th></tr></thead>
        <tbody>${drill.leads.slice(0, 300).map(({l, via})=>`<tr style="cursor:pointer" onclick="openDetail(${Number(l.Id)})"><td>${esc(l.Name||'—')}</td><td>${esc(l.Phone||'')}</td><td>${esc(typeof stageLabel==='function'?stageLabel(l.Stage):(l.Stage||''))}</td><td>${esc(l.Source||'')}</td><td>${esc(String(l.Date||'').slice(0, 10))}</td><td>${via==='appointment'?'📅 Booking':via==='chat'?'💬 Chat':'—'}</td></tr>`).join('')}</tbody></table></div>${drill.total>300?'<div class="s-note">Showing the first 300.</div>':''}`:'<div class="s-note">No leads in this period.</div>'}</div>`:''}
      ${tot.total?crossTable('👤 Department by Team Member', 'rptHcDeptOwnerTbl', 'Team Member', byOwner)+crossTable('🎯 Department by Lead Source', 'rptHcDeptSourceTbl', 'Source', bySource):''}`;
  }

  window.renderReportsHcDept=render;
  window.hdReportOpen=id=>{ HD.open=id&&HD.open!==id?id:null; render(); };
  window.hdReportReload=()=>{ HD.error=''; HD.data=null; load(true); render(); };
})();
