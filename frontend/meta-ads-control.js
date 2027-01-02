/* ── Insights → 🎯 Meta Ads ─────────────────────────────────────────────────────────────────────
   Run Meta ads from LeadVyne. Five tabs over the Worker's /meta/ads-control/* routes
   (cloudflare-worker/meta-ads-control.js):
     Controls   live campaign → ad set → ad tree; on/off switches, daily budget editor with the
                safety limit, "Scale a winner" (copy an ad set with a new budget), bulk changes,
                change history with Undo. CRM numbers (leads, sales, cost per sale, ROAS) come from
                the Ads ROI matching in ads-report.js (adsFetch / adsCompute) for the chosen period.
     Rules      sales-based rules (the Ads ROI rules) as sentences; "apply automatically" with a daily
                limit, cooldown and review-and-undo; what would trigger right now.
     Schedule   7 × 24 grid (drag to paint) in the ad account's timezone + holidays; which campaigns.
     Budget     monthly limit, pacing ring and line, warning, pause at the limit, pacing cuts.
     Audiences  stock CRM audiences, custom segments with a live count, include / exclude any
                audience on ad sets, always-exclude-customers.
   Only the account owner can change anything (the Worker enforces it too).
   Uses dashboard.html globals: $id, esc, showToast, ncAuthHeaders, CONFIG, allLeads, pipelineBoardStages,
   and ads-report.js: adsFetch, adsCompute, adsLocalDay, adsAddDays, adsRuleProposals, ADS_RULE_METRICS,
   ADS_RULE_ACTIONS, ADS_RULE_PRESETS.
   Bump the ?v= on its <script> tag in dashboard.html when changing this file (sw.js caches scripts). ── */

const MAC_TABS=[['controls','Controls','M4 6h16M4 12h10M4 18h6'],['rules','Rules','M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1'],
  ['schedule','Schedule','M12 7v5l3 2M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z'],['budget','Budget','M3 12a9 9 0 1 0 9-9v9z'],['audiences','Audiences','M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 11a3 3 0 1 0 0-6M22 21a5 5 0 0 0-5-5']];
const MAC_DAYS=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const MAC_ACTOR={'auto-rule':'Auto rule','auto-undo':'Auto undo','schedule':'Schedule','budget-cap':'Monthly limit','budget-pacing':'Pacing','auto-exclude':'Auto exclude'};
let _mac={tab:'controls', state:null, tree:null, treeErr:'', period:7, stats:null, expanded:new Set(), selected:new Map(), q:'', show:'all', loading:false,
  grid:null, paint:null, segDraft:null, accountAud:null, attach:{audience:'', mode:'exclude', sets:new Set()}, histFilter:'all'};

/* ── Helpers ── */
function macApi(path, opts={}){
  return fetch(`${CONFIG.WORKER_BASE}/meta/ads-control/${path}`, {...opts, headers:ncAuthHeaders(opts.body?{'Content-Type':'application/json'}:{})})
    .then(async r=>{ const d=await r.json().catch(()=>({})); if(!r.ok) throw Object.assign(new Error(d.error||'HTTP '+r.status), {status:r.status, data:d}); return d; });
}
const macPost=(path, body)=>macApi(path, {method:'POST', body:JSON.stringify(body||{})});
function macMoney(n){
  if(n==null || !Number.isFinite(n)) return '—';
  const c=String(_mac.state?.currency||'').toUpperCase();
  return (c==='INR'?'₹':c==='USD'?'$':c==='EUR'?'€':c==='GBP'?'£':c==='AED'?'AED ':c?c+' ':'')+Math.round(n).toLocaleString();
}
const macCan=()=>!!_mac.state?.can_edit;
const macDis=()=>macCan()?'':' disabled';
function macIcon(d, size=16){ return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`; }
function macTz(){ const m=Number(_mac.state?.tz_offset_min)||0; const s=m<0?'−':'+'; const a=Math.abs(m); return `UTC${s}${Math.floor(a/60)}${a%60?':'+String(a%60).padStart(2,'0'):''}`; }
function macAccountTime(iso){ // ISO → "Mon 19:00" in the ad account's timezone
  if(!iso) return ''; const d=new Date(Date.parse(iso)+(Number(_mac.state?.tz_offset_min)||0)*60000);
  return `${MAC_DAYS[d.getUTCDay()]} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
}
function macAgo(iso){ if(!iso) return 'never'; const m=Math.round((Date.now()-Date.parse(iso))/60000); return m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' d ago'; }
function macSwitch(id, on, onchange, dis){ return `<label class="mac-switch"><input type="checkbox" id="${id}"${on?' checked':''}${dis||''} onchange="${onchange}"><span></span></label>`; }
function macStatus(eff, status){
  const e=String(eff||status||'').toUpperCase();
  const map={ACTIVE:['on','Active'], PAUSED:['off','Paused'], CAMPAIGN_PAUSED:['off','Campaign off'], ADSET_PAUSED:['off','Ad set off'], PENDING_REVIEW:['wait','In review'],
    IN_PROCESS:['wait','Processing'], DISAPPROVED:['bad','Rejected'], WITH_ISSUES:['bad','Issues'], PENDING_BILLING_INFO:['bad','Billing'], PREAPPROVED:['wait','Pre-approved']};
  const [cls, label]=map[e]||['off', e?e.charAt(0)+e.slice(1).toLowerCase().replace(/_/g,' '):'—'];
  return `<span class="mac-dot mac-${cls}">${esc(label)}</span>`;
}
// The undo bar: one at a time, 8 seconds.
let _macSnackT=0;
function macSnack(text, undoId){
  let el=$id('macSnack');
  if(!el){ el=document.createElement('div'); el.id='macSnack'; el.className='mac-snack'; document.body.appendChild(el); }
  el.innerHTML=`<span>${esc(text)}</span>${undoId&&macCan()?`<button onclick="macUndo(${Number(undoId)}, true)">Undo</button>`:''}<button class="mac-x" onclick="this.parentElement.classList.remove('show')" aria-label="Close">×</button>`;
  el.classList.add('show'); clearTimeout(_macSnackT); _macSnackT=setTimeout(()=>el.classList.remove('show'), 8000);
}
function macErr(e){ showToast(e.message||String(e), 'err'); }

/* ── Styles (once) ── */
function macStyles(){
  if($id('macStyles')) return;
  const st=document.createElement('style'); st.id='macStyles';
  st.textContent=`
#macRoot{max-width:1280px;margin:0 auto;padding:18px 18px 90px;font-family:var(--body)}
.mac-hero{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
.mac-hero h1{font-family:var(--disp);font-size:24px;margin:0;letter-spacing:-.02em;color:var(--ink)}
.mac-hero .sub{color:var(--muted);font-size:13px;margin-top:2px}
.mac-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:99px;font-size:12px;font-weight:600;background:var(--accent-soft);color:var(--accent);white-space:nowrap}
.mac-pill.bad{background:#FEE2E2;color:var(--red)} .mac-pill.warn{background:var(--warn-soft);color:var(--warn)} .mac-pill.mute{background:var(--bg);color:var(--muted)}
.mac-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
.mac-kpi{background:var(--card);border:1px solid var(--line);border-radius:var(--r-sm);padding:12px 14px;box-shadow:var(--shadow)}
.mac-kpi .l{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600}
.mac-kpi .v{font-family:var(--disp);font-size:22px;font-weight:700;color:var(--ink);margin-top:4px;font-variant-numeric:tabular-nums}
.mac-kpi .h{font-size:12px;color:var(--muted);margin-top:2px}
.mac-tabs{position:sticky;top:0;z-index:20;display:flex;gap:4px;padding:5px;background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);margin-bottom:16px;overflow-x:auto}
.mac-tabs button{flex:1;min-width:max-content;display:flex;align-items:center;justify-content:center;gap:7px;border:0;background:transparent;color:var(--muted);font-weight:600;font-size:14px;padding:9px 14px;border-radius:10px;cursor:pointer;transition:background .15s,color .15s}
.mac-tabs button:hover{color:var(--ink);background:var(--bg)}
.mac-tabs button.on{background:var(--accent);color:#fff;box-shadow:0 2px 8px rgba(13,156,147,.3)}
.mac-card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:16px 18px;box-shadow:var(--shadow);margin-bottom:14px}
.mac-card h3{font-family:var(--disp);font-size:16px;margin:0 0 4px;color:var(--ink);display:flex;align-items:center;gap:8px}
.mac-note{font-size:13px;color:var(--muted);line-height:1.5}
.mac-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.mac-grow{flex:1;min-width:0}
.mac-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-weight:600;font-size:13px;padding:7px 12px;border-radius:10px;cursor:pointer;white-space:nowrap;transition:border-color .15s,background .15s}
.mac-btn:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}
.mac-btn.pri{background:var(--accent);border-color:var(--accent);color:#fff} .mac-btn.pri:hover:not(:disabled){filter:brightness(1.07);color:#fff}
.mac-btn.danger{color:var(--red)} .mac-btn.sm{padding:4px 9px;font-size:12px;border-radius:8px}
.mac-btn:disabled{opacity:.5;cursor:not-allowed}
.mac-seg{display:inline-flex;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:3px;gap:2px}
.mac-seg button{border:0;background:transparent;padding:5px 11px;border-radius:7px;font-size:12.5px;font-weight:600;color:var(--muted);cursor:pointer}
.mac-seg button.on{background:var(--card);color:var(--ink);box-shadow:var(--shadow)}
.mac-in{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:9px;padding:7px 10px;font-size:13px;min-width:0}
.mac-in:focus{outline:2px solid var(--accent-soft);border-color:var(--accent)}
.mac-switch{position:relative;display:inline-block;width:38px;height:22px;flex-shrink:0}
.mac-switch input{opacity:0;width:0;height:0}
.mac-switch span{position:absolute;inset:0;background:var(--ls);border-radius:99px;transition:.18s;cursor:pointer}
.mac-switch span:before{content:"";position:absolute;width:16px;height:16px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.18s;box-shadow:0 1px 3px rgba(0,0,0,.25)}
.mac-switch input:checked+span{background:var(--accent)} .mac-switch input:checked+span:before{transform:translateX(16px)}
.mac-switch input:disabled+span{opacity:.5;cursor:not-allowed}
.mac-dot{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--muted);white-space:nowrap}
.mac-dot:before{content:"";width:8px;height:8px;border-radius:50%;background:var(--ls)}
.mac-dot.mac-on{color:var(--accent)} .mac-dot.mac-on:before{background:#10B981;box-shadow:0 0 0 3px rgba(16,185,129,.18)}
.mac-dot.mac-wait:before{background:var(--yellow)} .mac-dot.mac-bad{color:var(--red)} .mac-dot.mac-bad:before{background:var(--red)}
.mac-tag{display:inline-block;font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:6px;background:var(--bg);color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.mac-tag.chat{background:#DCFCE7;color:#15803D} .mac-tag.form{background:var(--adlead-soft);color:var(--adlead)}
.mac-tbl{width:100%;border-collapse:separate;border-spacing:0;font-size:13px}
.mac-tbl th{position:sticky;top:0;background:var(--card);text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:700;padding:9px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
.mac-tbl td{padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:middle;font-variant-numeric:tabular-nums}
.mac-tbl tr.lvl-campaign td{background:var(--card)} .mac-tbl tr.lvl-adset td{background:color-mix(in srgb,var(--bg) 45%,var(--card))} .mac-tbl tr.lvl-ad td{background:color-mix(in srgb,var(--bg) 80%,var(--card));font-size:12.5px}
.mac-tbl tr:hover td{background:var(--accent-soft)}
.mac-tbl .num{text-align:right}
.mac-name{display:flex;align-items:center;gap:8px;min-width:240px}
.mac-name .t{font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:340px}
.mac-chev{border:0;background:transparent;color:var(--muted);cursor:pointer;width:22px;height:22px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;transition:transform .15s}
.mac-chev.open{transform:rotate(90deg)} .mac-chev:hover{background:var(--bg);color:var(--ink)}
.mac-budget{display:inline-flex;align-items:center;gap:6px;border:1px dashed transparent;border-radius:8px;padding:3px 7px;cursor:pointer;font-weight:600;color:var(--ink)}
.mac-budget:hover{border-color:var(--accent);color:var(--accent)}
.mac-budget.none{color:var(--muted);font-weight:500;cursor:default} .mac-budget.none:hover{border-color:transparent;color:var(--muted)}
.mac-good{color:#059669;font-weight:700} .mac-bad-t{color:var(--red);font-weight:700}
.mac-bulk{position:sticky;bottom:12px;z-index:25;display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:var(--ink);color:var(--card);padding:10px 14px;border-radius:14px;box-shadow:var(--shadow-md);margin-top:12px}
.mac-bulk .mac-btn{background:transparent;color:var(--card);border-color:rgba(255,255,255,.25)} .mac-bulk .mac-btn:hover{color:#fff;border-color:#fff}
.mac-pop{position:fixed;inset:0;z-index:1000;background:rgba(12,30,22,.45);display:flex;align-items:center;justify-content:center;padding:16px;animation:macFade .15s}
.mac-pop .box{background:var(--card);border-radius:var(--r);box-shadow:0 20px 60px rgba(0,0,0,.3);width:min(480px,100%);max-height:90vh;overflow:auto;padding:20px}
.mac-pop h3{font-family:var(--disp);margin:0 0 4px;font-size:18px;color:var(--ink)}
.mac-chips{display:flex;gap:6px;flex-wrap:wrap}
.mac-chip{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:99px;padding:5px 11px;font-size:12.5px;font-weight:600;cursor:pointer}
.mac-chip.on{background:var(--accent);border-color:var(--accent);color:#fff}
.mac-chip:disabled{opacity:.5;cursor:not-allowed}
.mac-warnbox{background:var(--warn-soft);color:var(--warn);border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.45}
.mac-okbox{background:var(--accent-soft);color:var(--accent-ink);border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.45}
.mac-snack{position:fixed;left:50%;bottom:24px;transform:translate(-50%,140%);z-index:2000;display:flex;align-items:center;gap:12px;background:var(--ink);color:var(--card);padding:11px 14px 11px 18px;border-radius:12px;box-shadow:var(--shadow-md);font-size:14px;transition:transform .22s;max-width:calc(100% - 32px)}
.mac-snack.show{transform:translate(-50%,0)}
.mac-snack button{border:0;background:transparent;color:#5EEAD4;font-weight:700;cursor:pointer;font-size:14px}
.mac-snack .mac-x{color:var(--card);opacity:.6;font-size:18px}
.mac-rule{display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid var(--line);border-radius:12px;margin-bottom:8px;background:var(--card)}
.mac-rule.off{opacity:.55}
.mac-rule .sent{flex:1;display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:13.5px;line-height:2;color:var(--ink)}
.mac-rule select,.mac-rule input{border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:8px;padding:4px 8px;font-size:13px;font-weight:600}
.mac-rule input{width:90px}
.mac-grid{display:grid;grid-template-columns:46px repeat(24,minmax(18px,1fr));gap:3px;user-select:none;touch-action:none;min-width:620px}
.mac-grid .hd{font-size:10px;color:var(--muted);text-align:center;font-family:var(--mono)}
.mac-grid .dy{font-size:12px;font-weight:600;color:var(--ink);display:flex;align-items:center;cursor:pointer}
.mac-grid .c{height:26px;border-radius:5px;background:var(--line);cursor:pointer;transition:background .08s}
.mac-grid .c.on{background:var(--accent)} .mac-grid .c.now{outline:2px solid var(--ink);outline-offset:1px}
.mac-grid.ro .c{cursor:default}
.mac-legend{display:flex;gap:14px;font-size:12px;color:var(--muted);align-items:center}
.mac-legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:5px;vertical-align:-2px}
.mac-ring{position:relative;width:150px;height:150px;flex-shrink:0}
.mac-ring .ct{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.mac-ring .ct b{font-family:var(--disp);font-size:26px;color:var(--ink)} .mac-ring .ct span{font-size:12px;color:var(--muted)}
.mac-stat{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--line);font-size:13.5px} .mac-stat:last-child{border-bottom:0}
.mac-stat b{font-variant-numeric:tabular-nums}
.mac-aud{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
.mac-aud .a{border:1px solid var(--line);border-radius:12px;padding:12px;background:var(--card)}
.mac-aud .a .n{font-weight:700;font-size:13.5px;color:var(--ink)} .mac-aud .a .s{font-family:var(--disp);font-size:20px;font-weight:700;color:var(--ink);margin-top:6px}
.mac-hist{display:flex;gap:10px;align-items:center;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px}
.mac-hist .w{font-size:11px;font-weight:700;padding:2px 7px;border-radius:6px;background:var(--bg);color:var(--muted);white-space:nowrap}
.mac-hist.undone .what{text-decoration:line-through;color:var(--muted)}
.mac-skel{height:14px;border-radius:6px;background:linear-gradient(90deg,var(--line),var(--bg),var(--line));background-size:200% 100%;animation:macSh 1.2s infinite}
.mac-empty{text-align:center;padding:40px 20px;color:var(--muted)} .mac-empty .big{font-size:40px;margin-bottom:8px}
.mac-2col{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:14px}
.mac-field{display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;color:var(--muted)}
.mac-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:12px 0}
@keyframes macFade{from{opacity:0}to{opacity:1}} @keyframes macSh{to{background-position:-200% 0}}
@media(max-width:860px){.mac-2col{grid-template-columns:1fr} #macRoot{padding:12px 10px 90px} .mac-hide-sm{display:none} .mac-search{max-width:none!important;flex-basis:100%} .mac-kpis{grid-template-columns:1fr 1fr} .mac-tabs button{flex:0 0 auto}}
`;
  document.head.appendChild(st);
}

/* ── Shell ── */
async function renderMetaAds(force){
  macStyles();
  const root=$id('macRoot'); if(!root) return;
  if(!_mac.state || force) root.innerHTML=macShell(true);
  _mac.loading=true;
  try{
    const [state, tree]=await Promise.all([macApi('state'), _mac.tree&&!force?Promise.resolve(null):macApi('tree').catch(e=>({error:e.message}))]);
    _mac.state=state;
    if(tree){ if(tree.error){ _mac.treeErr=tree.error; _mac.tree=_mac.tree||[]; } else { _mac.treeErr=''; _mac.tree=tree.campaigns||[]; } }
    _mac.grid=null; _mac.segDraft=null;
  }catch(e){ root.innerHTML=`<div class="mac-card mac-empty"><div class="big">⚠️</div><div>${esc(e.message)}</div><button class="mac-btn" style="margin-top:12px" onclick="renderMetaAds(true)">Try again</button></div>`; _mac.loading=false; return; }
  _mac.loading=false;
  root.innerHTML=macShell(false);
  macRenderTab();
  macLoadStats(force);
}
function macShell(loading){
  const s=_mac.state;
  const conn=s?(s.connected?`<span class="mac-pill">● Connected${s.account_name?' · '+esc(s.account_name):''}</span>`:`<span class="mac-pill bad">Not connected</span>`):'';
  return `<div class="mac-hero">
      <div class="mac-grow"><h1>🎯 Meta Ads</h1><div class="sub">Run your Meta ads from LeadVyne — every change is logged and can be undone.</div></div>
      ${conn}${s?.connected?`<span class="mac-pill mute" title="Spend data last synced">Synced ${esc(macAgo(s.last_sync_at))}</span>`:''}
      <button class="mac-btn" onclick="renderMetaAds(true)" ${loading?'disabled':''}>${macIcon('M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5')} Refresh</button>
    </div>
    <div class="mac-kpis" id="macKpis">${loading?Array(5).fill('<div class="mac-kpi"><div class="mac-skel" style="width:60%"></div><div class="mac-skel" style="height:22px;margin-top:8px"></div></div>').join(''):macKpis()}</div>
    <nav class="mac-tabs" role="tablist">${MAC_TABS.map(([k,l,ic])=>`<button role="tab" class="${_mac.tab===k?'on':''}" onclick="macSetTab('${k}')" aria-selected="${_mac.tab===k}">${macIcon(ic)} ${l}</button>`).join('')}</nav>
    <div id="macBody">${loading?'<div class="mac-card">'+Array(6).fill('<div class="mac-skel" style="margin:12px 0"></div>').join('')+'</div>':''}</div>`;
}
function macKpis(){
  const s=_mac.state||{}, tree=_mac.tree||[], st=_mac.stats;
  const running=tree.filter(c=>c.effective_status==='ACTIVE').length;
  const daily=macRunningBudgets().reduce((a,r)=>a+r.budget,0);
  const t=st?.total, p=s.runtime?.pacing, cap=s.config?.budget?.monthly_cap;
  const k=(l,v,h)=>`<div class="mac-kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="h">${h||'&nbsp;'}</div></div>`;
  return [
    k('Running campaigns', running, `${tree.length} in the account`),
    k('Daily budgets', macMoney(daily), 'campaigns + ad sets running'),
    k(`Spend · ${_mac.period===1?'today':_mac.period+' days'}`, t?macMoney(t.spend):'…', t?`${Math.round(t.leads)} CRM leads · ${Math.round(t.won)} sales`:''),
    k('Cost per sale', t?(t.won>=0.5?macMoney(t.spend/t.won):'—'):'…', t&&t.spend>0&&t.revenue>0?`ROAS ${(t.revenue/t.spend).toFixed(1)}×`:'from CRM sales'),
    cap?k('This month', p?Math.round(p.pct)+'%':'…', `${macMoney(s.runtime?.mtd?.spend)} of ${macMoney(cap)}`)
      :k('Automation', [s.config?.auto?.enabled&&'Rules', s.config?.schedule?.enabled&&'Schedule', s.config?.budget?.enabled&&'Limit'].filter(Boolean).join(' · ')||'Off', 'set up in the tabs below'),
  ].join('');
}
function macSetTab(t){ _mac.tab=t; document.querySelectorAll('.mac-tabs button').forEach((b,i)=>{ const on=MAC_TABS[i][0]===t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }); macRenderTab(); }
function macRenderTab(){
  const body=$id('macBody'); if(!body || !_mac.state) return;
  if(!_mac.state.connected){ body.innerHTML=`<div class="mac-card mac-empty"><div class="big">🔌</div><h3 style="justify-content:center">Connect your Meta ad account</h3>
      <div class="mac-note" style="max-width:460px;margin:6px auto 14px">Add your Ad Account ID and a System User token with <b>ads_management</b> in Settings → Integrations → Meta Ads. Then come back here to control your ads.</div>
      <button class="mac-btn pri" onclick="navigate('integrations')">Open Integrations</button></div>`; return; }
  const fn={controls:macControls, rules:macRules, schedule:macSchedule, budget:macBudget, audiences:macAudiences}[_mac.tab];
  body.innerHTML=(macCan()?'':`<div class="mac-warnbox" style="margin-bottom:12px">👁️ View only — only the account owner can change ads.</div>`)+fn();
  if(_mac.tab==='schedule') macGridBind();
  if(_mac.tab==='audiences') macAudLoad();
}

/* ── CRM numbers per campaign / ad set / ad (Ads ROI matching) ── */
async function macLoadStats(force){
  if(typeof adsFetch!=='function' || typeof adsCompute!=='function'){ _mac.stats={total:null, by:{}}; return; }
  try{
    const today=adsLocalDay(Date.now());
    const range={from:adsAddDays(today, -(_mac.period-1)), to:today};
    const cache=await adsFetch(range, force);
    if(!cache?.data?.ads){ _mac.stats={total:null, by:{}}; }
    else{
      const by={};
      for(const lvl of ['campaign','adset','ad']){ const r=adsCompute(cache.data, range, cache.firstMsgs||{}, lvl, true); for(const row of r.rows) if(row.key) by[lvl+':'+row.key]=row; if(lvl==='campaign') _mac.stats={total:r.total, by}; }
      _mac.stats.by=by; _mac.stats.cache=cache;
    }
  }catch(e){ _mac.stats={total:null, by:{}}; }
  const k=$id('macKpis'); if(k) k.innerHTML=macKpis();
  if(_mac.tab==='controls'||_mac.tab==='rules') macRenderTab();
}
function macSetPeriod(n){ _mac.period=n; _mac.stats=null; macRenderTab(); macLoadStats(); }

/* ═════════ 1. Controls ═════════ */
function macRunningBudgets(){
  const out=[];
  for(const c of _mac.tree||[]){
    if(c.status!=='ACTIVE') continue;
    if(c.daily_budget>0){ out.push({type:'campaign', id:c.id, name:c.name, budget:c.daily_budget}); continue; }
    for(const s of c.adsets) if(s.status==='ACTIVE' && s.daily_budget>0) out.push({type:'adset', id:s.id, name:s.name, budget:s.daily_budget});
  }
  return out;
}
function macFind(type, id){
  for(const c of _mac.tree||[]){ if(type==='campaign'&&c.id===id) return c;
    for(const s of c.adsets){ if(type==='adset'&&s.id===id) return s; for(const a of s.ads) if(type==='ad'&&a.id===id) return a; } }
  return null;
}
function macMatch(o){
  const q=_mac.q.trim().toLowerCase();
  const sh=_mac.show, e=String(o.effective_status||'');
  const okS=sh==='all' || (sh==='on'&&e==='ACTIVE') || (sh==='off'&&/PAUSED/.test(e)) || (sh==='issues'&&/DISAPPROVED|WITH_ISSUES|BILLING|PENDING_REVIEW/.test(e));
  return okS && (!q || String(o.name).toLowerCase().includes(q) || String(o.id).includes(q));
}
function macControls(){
  const tree=_mac.tree||[];
  const by=_mac.stats?.by||{};
  const loadingStats=!_mac.stats;
  const cell=(lvl, id)=>{
    const r=by[lvl+':'+id];
    if(loadingStats) return `<td class="num"><div class="mac-skel" style="width:50px;margin-left:auto"></div></td>`.repeat(5);
    if(!r) return '<td class="num">—</td>'.repeat(5);
    const cps=r.won>=0.5?r.spend/r.won:null, roas=r.spend>0&&r.revenue>0?r.revenue/r.spend:null;
    return `<td class="num">${macMoney(r.spend)}</td><td class="num">${Math.round(r.leads)}</td><td class="num">${Math.round(r.won)}</td>
      <td class="num">${cps==null?(r.spend>0?'<span class="mac-bad-t" title="Spend with no sale yet">no sale</span>':'—'):macMoney(cps)}</td>
      <td class="num">${roas==null?'—':`<span class="${roas>=2?'mac-good':roas<1?'mac-bad-t':''}">${roas.toFixed(1)}×</span>`}</td>`;
  };
  const budget=(type, o)=>{
    if(type==='ad') return '<span class="mac-budget none">—</span>';
    if(o.daily_budget>0) return `<span class="mac-budget" role="button" tabindex="0" onclick="macBudgetPop('${type}','${o.id}')" title="Change daily budget">${macMoney(o.daily_budget)}<span style="opacity:.6">/day</span> ${macIcon('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z', 13)}</span>`;
    if(o.lifetime_budget>0) return `<span class="mac-budget none" title="Lifetime budget — change it in Ads Manager">${macMoney(o.lifetime_budget)} total</span>`;
    return `<span class="mac-budget none" title="${type==='adset'?'The campaign holds the budget (Advantage campaign budget)':'Budgets are on the ad sets'}">${type==='adset'?'campaign budget':'on ad sets'}</span>`;
  };
  const toggle=(type, o)=>{ const on=o.status==='ACTIVE';
    return `<label class="mac-switch" title="${on?'Turn off':'Turn on'}"><input type="checkbox"${on?' checked':''}${macDis()} onchange="macToggle('${type}','${o.id}', this)"><span></span></label>`; };
  const chk=(type, o)=>macCan()?`<input type="checkbox" ${_mac.selected.has(type+':'+o.id)?'checked':''} onchange="macSelect('${type}','${o.id}', this.checked)" aria-label="Select">`:'';
  let rows='', shown=0;
  for(const c of tree){
    const kids=c.adsets.filter(s=>macMatch(s)||s.ads.some(macMatch));
    if(!macMatch(c) && !kids.length) continue;
    shown++;
    const open=_mac.expanded.has(c.id);
    rows+=`<tr class="lvl-campaign"><td>${chk('campaign', c)}</td>
      <td><div class="mac-name"><button class="mac-chev ${open?'open':''}" onclick="macExpand('${c.id}')" aria-label="Show ad sets">${macIcon('M9 6l6 6-6 6', 14)}</button>
        <div class="mac-grow"><div class="t" title="${esc(c.name)}">${esc(c.name)}</div><div class="mac-row" style="gap:6px;margin-top:2px">${c.chat?'<span class="mac-tag chat">Chat</span>':''}${/LEAD/.test(c.objective)?'<span class="mac-tag form">Leads</span>':''}<span class="mac-note" style="font-size:11px">${c.adsets.length} ad set${c.adsets.length===1?'':'s'}</span></div></div></div></td>
      <td>${toggle('campaign', c)}</td><td>${macStatus(c.effective_status, c.status)}</td><td>${budget('campaign', c)}</td>${cell('campaign', c.id)}
      <td class="mac-hide-sm"><a class="mac-btn sm" href="https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${encodeURIComponent(String(_mac.state?.account_id||''))}&selected_campaign_ids=${c.id}" target="_blank" rel="noopener" title="Open in Ads Manager">↗</a></td></tr>`;
    if(!open) continue;
    for(const s of (macMatch(c)?c.adsets:kids)){
      const sOpen=_mac.expanded.has('s'+s.id);
      rows+=`<tr class="lvl-adset"><td>${chk('adset', s)}</td>
        <td><div class="mac-name" style="padding-left:22px"><button class="mac-chev ${sOpen?'open':''}" onclick="macExpand('s${s.id}')" aria-label="Show ads">${macIcon('M9 6l6 6-6 6', 14)}</button>
          <div class="mac-grow"><div class="t" title="${esc(s.name)}">${esc(s.name)}</div><div class="mac-note" style="font-size:11px">${esc((s.optimization_goal||'').replace(/_/g,' ').toLowerCase())}${s.ads.length?` · ${s.ads.length} ad${s.ads.length===1?'':'s'}`:''}</div></div></div></td>
        <td>${toggle('adset', s)}</td><td>${macStatus(s.effective_status, s.status)}</td><td>${budget('adset', s)}</td>${cell('adset', s.id)}
        <td class="mac-hide-sm">${macCan()?`<button class="mac-btn sm" onclick="macScalePop('${s.id}')" title="Copy this ad set with a new budget">⤴ Scale</button>`:''}</td></tr>`;
      if(!sOpen) continue;
      for(const a of s.ads) rows+=`<tr class="lvl-ad"><td>${chk('ad', a)}</td>
        <td><div class="mac-name" style="padding-left:52px"><div class="t" title="${esc(a.name)}">${esc(a.name)}</div></div></td>
        <td>${toggle('ad', a)}</td><td>${macStatus(a.effective_status, a.status)}</td><td>${budget('ad', a)}</td>${cell('ad', a.id)}<td class="mac-hide-sm"></td></tr>`;
    }
  }
  const sel=_mac.selected.size;
  return `<div class="mac-card" style="padding:12px 14px">
      <div class="mac-row">
        <input class="mac-in mac-grow mac-search" style="max-width:320px" placeholder="Search campaigns, ad sets, ads…" value="${esc(_mac.q)}" oninput="_mac.q=this.value;macRenderTabDebounced()">
        <div class="mac-seg">${[['all','All'],['on','Running'],['off','Paused'],['issues','Issues']].map(([k,l])=>`<button class="${_mac.show===k?'on':''}" onclick="_mac.show='${k}';macRenderTab()">${l}</button>`).join('')}</div>
        <div class="mac-grow"></div>
        <div class="mac-seg" title="Period for spend, leads and sales">${[[1,'Today'],[7,'7 days'],[30,'30 days']].map(([n,l])=>`<button class="${_mac.period===n?'on':''}" onclick="macSetPeriod(${n})">${l}</button>`).join('')}</div>
        <button class="mac-btn" onclick="macExpandAll()">${_mac.expanded.size?'Collapse':'Expand'} all</button>
      </div>
      ${_mac.treeErr?`<div class="mac-warnbox" style="margin-top:10px">Meta: ${esc(_mac.treeErr)}</div>`:''}
    </div>
    <div class="mac-card" style="padding:0;overflow:auto;max-height:70vh">
      <table class="mac-tbl"><thead><tr><th style="width:28px"></th><th>Name</th><th>On</th><th>Status</th><th>Daily budget</th><th class="num">Spend</th><th class="num">Leads</th><th class="num">Sales</th><th class="num">Cost / sale</th><th class="num">ROAS</th><th class="mac-hide-sm"></th></tr></thead>
      <tbody>${rows||`<tr><td colspan="11"><div class="mac-empty"><div class="big">📭</div>${tree.length?'Nothing matches that search.':'No campaigns in this ad account yet.'}</div></td></tr>`}</tbody></table>
    </div>
    <div class="mac-note" style="margin:-4px 4px 14px">Leads and sales are LeadVyne's own (matched like Reports → Ads ROI, ${_mac.period===1?'today':'last '+_mac.period+' days'}). ${shown} campaign${shown===1?'':'s'} shown. Budget changes above ${_mac.state?.report?.max_change_pct||30}% ask you to confirm — big jumps restart Meta's learning.</div>
    ${sel?`<div class="mac-bulk"><b>${sel} selected</b><div class="mac-grow"></div>
      <button class="mac-btn" onclick="macBulk('pause')">⏸ Pause</button><button class="mac-btn" onclick="macBulk('resume')">▶ Turn on</button>
      <button class="mac-btn" onclick="macBulk('budget_down',10)">− 10% budget</button><button class="mac-btn" onclick="macBulk('budget_up',10)">+ 10% budget</button>
      <button class="mac-btn" onclick="_mac.selected.clear();macRenderTab()">Clear</button></div>`:''}
    ${macHistory()}`;
}
let _macRT=0; function macRenderTabDebounced(){ clearTimeout(_macRT); _macRT=setTimeout(()=>{ macRenderTab(); const i=document.querySelector('#macBody .mac-in'); if(i){ i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 180); }
function macExpand(k){ _mac.expanded.has(k)?_mac.expanded.delete(k):_mac.expanded.add(k); macRenderTab(); }
function macExpandAll(){ if(_mac.expanded.size) _mac.expanded.clear(); else for(const c of _mac.tree||[]){ _mac.expanded.add(c.id); } macRenderTab(); }
function macSelect(type, id, on){ const k=type+':'+id; on?_mac.selected.set(k, {type, id}):_mac.selected.delete(k); macRenderTab(); }

async function macToggle(type, id, el){
  const o=macFind(type, id); if(!o) return;
  const action=el.checked?'resume':'pause';
  el.disabled=true;
  try{
    const r=await macPost('action', {target_type:type, target_id:id, action, reason:'Controls'});
    o.status=action==='pause'?'PAUSED':'ACTIVE';
    o.effective_status=action==='pause'?'PAUSED':(o.effective_status&&!/PAUSED/.test(o.effective_status)?o.effective_status:'ACTIVE');
    macSnack(`${o.name}: ${action==='pause'?'paused':'turned on'}`, r.id);
    macAfterChange();
  }catch(e){ el.checked=!el.checked; macErr(e); }
  el.disabled=!macCan();
}
async function macBulk(action, pct){
  const items=[..._mac.selected.values()].filter(x=>!(x.type==='ad' && action.startsWith('budget'))).map(x=>({target_type:x.type, target_id:x.id, action, pct, reason:'Controls (bulk)'}));
  if(!items.length) return showToast('Ads have no budget — pick ad sets or campaigns.', 'err');
  if(!confirm(`${action==='pause'?'Pause':action==='resume'?'Turn on':(action==='budget_up'?'Raise':'Cut')+' the budget of'} ${items.length} item${items.length===1?'':'s'}?`)) return;
  try{
    const r=await macPost('bulk', {items});
    const ok=r.results.filter(x=>x.ok).length, bad=r.results.filter(x=>!x.ok);
    showToast(`✓ ${ok} changed${bad.length?` · ${bad.length} not: ${bad[0].error}`:''}`, bad.length&&!ok?'err':'ok');
    _mac.selected.clear(); await macRefreshTree();
  }catch(e){ macErr(e); }
}
async function macRefreshTree(){
  try{ const t=await macApi('tree'); _mac.tree=t.campaigns||[]; _mac.treeErr=''; }catch(e){ _mac.treeErr=e.message; }
  await macAfterChange();
}
async function macAfterChange(){
  try{ _mac.state=await macApi('state'); }catch(e){}
  const k=$id('macKpis'); if(k) k.innerHTML=macKpis();
  macRenderTab();
}

// Budget editor
function macBudgetPop(type, id){
  if(!macCan()) return showToast('Only the account owner can change budgets.', 'err');
  const o=macFind(type, id); if(!o) return;
  const max=_mac.state?.report?.max_change_pct||30;
  const pop=document.createElement('div'); pop.className='mac-pop'; pop.id='macPop';
  pop.onclick=e=>{ if(e.target===pop) pop.remove(); };
  pop.innerHTML=`<div class="box" role="dialog" aria-label="Daily budget">
    <h3>Daily budget</h3><div class="mac-note" style="margin-bottom:14px">${esc(o.name)} · ${type==='adset'?'ad set':'campaign'}</div>
    <div class="mac-row" style="align-items:baseline"><span class="mac-note">Now</span><b style="font-size:18px">${macMoney(o.daily_budget)}</b><span class="mac-note">→</span>
      <input id="macBudIn" class="mac-in" type="number" min="1" step="1" value="${Math.round(o.daily_budget)}" style="width:130px;font-size:18px;font-weight:700" oninput="macBudgetHint(${o.daily_budget}, ${max})"></div>
    <div class="mac-chips" style="margin:12px 0">${[-30,-20,-10,10,20,30].map(p=>`<button class="mac-chip" onclick="$id('macBudIn').value=Math.round(${o.daily_budget}*(1+${p}/100));macBudgetHint(${o.daily_budget}, ${max})">${p>0?'+':''}${p}%</button>`).join('')}</div>
    <div id="macBudHint" style="margin-bottom:12px"></div>
    <div class="mac-row" style="justify-content:flex-end"><button class="mac-btn" onclick="$id('macPop').remove()">Cancel</button>
      <button class="mac-btn pri" id="macBudSave" onclick="macBudgetSave('${type}','${id}')">Save budget</button></div></div>`;
  document.body.appendChild(pop);
  macBudgetHint(o.daily_budget, max);
  setTimeout(()=>$id('macBudIn')?.select(), 30);
}
function macBudgetHint(cur, max){
  const v=Number($id('macBudIn')?.value)||0, el=$id('macBudHint'); if(!el) return;
  const pct=cur?Math.round((v-cur)/cur*100):0, floor=_mac.state?.report?.min_daily_budget||0;
  if(!v){ el.innerHTML=''; return; }
  if(Math.abs(pct)>max) el.innerHTML=`<div class="mac-warnbox">⚠️ ${pct>0?'+':''}${pct}% is more than your ${max}% safety limit. Big jumps restart Meta's learning phase — raising in steps of ${max}% every few days works better.
      <label style="display:flex;gap:8px;align-items:center;margin-top:8px;font-weight:600"><input type="checkbox" id="macBudConfirm"> Change it anyway</label></div>`;
  else el.innerHTML=`<div class="mac-okbox">${pct===0?'Same as now.':`${pct>0?'+':''}${pct}% · within your ${max}% limit.`}${floor&&v<floor?` It won't go below your ${macMoney(floor)} floor.`:''}</div>`;
}
async function macBudgetSave(type, id){
  const v=Number($id('macBudIn')?.value)||0, btn=$id('macBudSave');
  btn.disabled=true; btn.textContent='Saving…';
  try{
    const r=await macPost('action', {target_type:type, target_id:id, action:'set_budget', value:v, confirm:!!$id('macBudConfirm')?.checked, reason:'Controls'});
    const o=macFind(type, id); if(o) o.daily_budget=r.after.daily_budget/100;
    $id('macPop')?.remove();
    macSnack(`${r.name}: ${macMoney(r.before.daily_budget/100)} → ${macMoney(r.after.daily_budget/100)} a day`, r.id);
    macAfterChange();
  }catch(e){ btn.disabled=false; btn.textContent='Save budget'; macErr(e); }
}

// Scale a winner
function macScalePop(id){
  const s=macFind('adset', id); if(!s) return;
  const r=_mac.stats?.by?.['adset:'+id];
  const pop=document.createElement('div'); pop.className='mac-pop'; pop.id='macPop';
  pop.onclick=e=>{ if(e.target===pop) pop.remove(); };
  pop.innerHTML=`<div class="box" role="dialog" aria-label="Scale a winner">
    <h3>⤴ Scale a winner</h3>
    <div class="mac-note" style="margin-bottom:12px">Makes a copy of <b>${esc(s.name)}</b> with all its ads and gives the copy its own budget. The original keeps running untouched — so its learning isn't reset by a big budget jump.</div>
    ${r?`<div class="mac-okbox" style="margin-bottom:12px">Last ${_mac.period===1?'day':_mac.period+' days'}: ${macMoney(r.spend)} spent · ${Math.round(r.leads)} leads · ${Math.round(r.won)} sales${r.won>=0.5?` · ${macMoney(r.spend/r.won)} per sale`:''}</div>`:''}
    <div class="mac-fields" style="margin-top:0">
      <label class="mac-field">Copy's daily budget<input id="macScaleBud" class="mac-in" type="number" min="1" value="${Math.round(s.daily_budget||0)||''}" placeholder="${s.daily_budget?'':'campaign holds the budget'}"${s.daily_budget?'':' disabled'}></label>
      <label class="mac-field">Start the copy<select id="macScaleSt" class="mac-in"><option value="PAUSED">Paused — I'll check it first</option><option value="ACTIVE">Running now</option></select></label>
    </div>
    <div class="mac-row" style="justify-content:flex-end"><button class="mac-btn" onclick="$id('macPop').remove()">Cancel</button><button class="mac-btn pri" id="macScaleGo" onclick="macScale('${id}')">Make the copy</button></div></div>`;
  document.body.appendChild(pop);
}
async function macScale(id){
  const btn=$id('macScaleGo'); btn.disabled=true; btn.textContent='Copying…';
  try{
    const r=await macPost('action', {target_type:'adset', target_id:id, action:'duplicate', value:Number($id('macScaleBud')?.value)||0, status_option:$id('macScaleSt').value});
    $id('macPop')?.remove();
    macSnack(`Copied ${r.name}${r.note?' — '+r.note:''}`, r.id);
    await macRefreshTree();
  }catch(e){ btn.disabled=false; btn.textContent='Make the copy'; macErr(e); }
}

// Change history
function macHistory(limit=25){
  const acts=(_mac.state?.actions||[]).filter(a=>_mac.histFilter==='all'||(_mac.histFilter==='you'?!MAC_ACTOR[a.actor]:!!MAC_ACTOR[a.actor]));
  const desc=a=>{ let b={}, f={}; try{ b=JSON.parse(a.before_json||'{}'); f=JSON.parse(a.after_json||'{}'); }catch(e){}
    if(a.action==='pause') return 'Paused'; if(a.action==='resume') return 'Turned on'; if(a.action==='undo') return 'Undo';
    if(a.action==='duplicate') return 'Copied (scale)'+(f.daily_budget?` · ${macMoney(f.daily_budget/100)}/day`:'');
    if(a.action.startsWith('audience_')) return a.reason||'Audience change';
    return `Budget ${macMoney((b.daily_budget||0)/100)} → ${macMoney((f.daily_budget||0)/100)}`; };
  return `<div class="mac-card"><div class="mac-row" style="margin-bottom:6px"><h3 class="mac-grow">🕘 Change history</h3>
      <div class="mac-seg">${[['all','All'],['you','People'],['auto','Automatic']].map(([k,l])=>`<button class="${_mac.histFilter===k?'on':''}" onclick="_mac.histFilter='${k}';macRenderTab()">${l}</button>`).join('')}</div></div>
    ${acts.length?acts.slice(0,limit).map(a=>`<div class="mac-hist ${a.undone_at?'undone':''}">
      <span class="w">${esc(MAC_ACTOR[a.actor]||String(a.actor||'').split('@')[0]||'—')}</span>
      <div class="mac-grow"><div class="what"><b>${esc(a.target_name||a.target_id)}</b> · ${esc(desc(a))}${a.status==='error'?` <span class="mac-bad-t">failed</span>`:''}</div>
        <div class="mac-note" style="font-size:12px">${esc(String(a.at||'').slice(0,16).replace('T',' '))} UTC${a.reason?' · '+esc(a.reason):''}${a.error?' · '+esc(a.error):''}${a.undone_at?' · undone':''}</div></div>
      ${macCan()&&a.status==='ok'&&a.action!=='undo'&&!a.undone_at?`<button class="mac-btn sm" onclick="macUndo(${Number(a.id)})">↩ Undo</button>`:''}</div>`).join('')
      :'<div class="mac-note">No changes yet.</div>'}</div>`;
}
async function macUndo(id, fromSnack){
  try{ await macPost('undo', {id}); if(fromSnack) $id('macSnack')?.classList.remove('show'); showToast('✓ Undone'); await macRefreshTree(); }
  catch(e){ macErr(e); }
}

/* ═════════ 2. Rules ═════════ */
function macRules(){
  const s=_mac.state, a=s.config.auto, rep=s.report, dis=macDis();
  const rules=rep.rules||[];
  const metrics=typeof ADS_RULE_METRICS==='object'?ADS_RULE_METRICS:{cost_per_sale:'Cost per sale', cost_per_qualified:'Cost per qualified lead', cost_per_lead:'Cost per lead', roas:'ROAS (×)', junk_pct:'Junk leads (%)', no_sales_spend:'Spend with no sale'};
  const actions={pause:'pause it', budget_down:'cut its budget', budget_up:'raise its budget'};
  const opt=(o, v)=>Object.entries(o).map(([k,l])=>`<option value="${k}"${k===v?' selected':''}>${esc(l)}</option>`).join('');
  const ruleRow=(r,i)=>`<div class="mac-rule ${r.enabled?'':'off'}" data-i="${i}">
      ${macSwitch('macRuleOn'+i, r.enabled, `macRuleEdit(${i},'enabled',this.checked)`, dis)}
      <div class="sent">If <select${dis} onchange="macRuleEdit(${i},'metric',this.value)">${opt(metrics, r.metric)}</select>
        is <select${dis} onchange="macRuleEdit(${i},'op',this.value)">${opt({above:'above', below:'below'}, r.op)}</select>
        <input type="number" min="0" value="${r.value}"${dis} onchange="macRuleEdit(${i},'value',Number(this.value))">
        over the last <select${dis} onchange="macRuleEdit(${i},'days',Number(this.value))">${opt({3:'3 days',7:'7 days',14:'14 days',30:'30 days'}, String(r.days))}</select>
        for an <select${dis} onchange="macRuleEdit(${i},'level',this.value)">${opt({adset:'ad set', campaign:'campaign'}, r.level)}</select>
        that spent at least <input type="number" min="0" value="${r.min_spend}"${dis} onchange="macRuleEdit(${i},'min_spend',Number(this.value))">,
        <select${dis} onchange="macRuleEdit(${i},'action',this.value)">${opt(actions, r.action)}</select>
        ${r.action==='pause'?'':`by <input type="number" min="1" max="50" value="${r.pct}" style="width:64px"${dis} onchange="macRuleEdit(${i},'pct',Number(this.value))">%`}</div>
      ${macCan()?`<button class="mac-btn sm danger" onclick="macRuleDel(${i})" aria-label="Delete rule">✕</button>`:''}</div>`;
  const presets=typeof ADS_RULE_PRESETS==='object'?ADS_RULE_PRESETS:[];
  const presetName=p=>p.action==='budget_up'?'📈 Scale winners':p.metric==='junk_pct'?'🗑️ Pause junk sources':p.action==='pause'?'⛔ Stop no-sale spenders':'✂️ Cut expensive sales';
  // What would trigger now (same matching as the report, incl. estimates) — the auto run uses firm matches only.
  let now=[];
  try{ if(_mac.stats?.cache && typeof adsRuleProposals==='function') now=adsRuleProposals({..._mac.stats.cache, settings:{..._mac.stats.cache.settings, config:{..._mac.stats.cache.settings?.config, rules}}}); }catch(e){}
  const last=s.runtime.auto_last;
  const fmtV=(m,v)=>v===Infinity?'no sale yet':m==='roas'?v.toFixed(1)+'×':m==='junk_pct'?Math.round(v)+'%':macMoney(v);
  return `<div class="mac-2col"><div>
    <div class="mac-card">
      <div class="mac-row"><h3 class="mac-grow">🧭 Sales-based rules</h3>${macCan()?`<button class="mac-btn" onclick="macRuleAdd()">＋ Rule</button>`:''}</div>
      <div class="mac-note" style="margin-bottom:10px">Each rule watches what happened <i>after</i> the click — LeadVyne's own leads and sales — and changes the ad set or campaign behind it.</div>
      <div id="macRuleList">${rules.length?rules.map(ruleRow).join(''):'<div class="mac-empty" style="padding:20px">No rules yet — start from one of these:</div>'}</div>
      ${macCan()&&presets.length?`<div class="mac-chips" style="margin-top:8px">${presets.map((p,i)=>`<button class="mac-chip" onclick="macRuleAdd(${i})">${presetName(p)}</button>`).join('')}</div>`:''}
    </div>
    <div class="mac-card"><div class="mac-row"><h3 class="mac-grow">⚡ Would trigger right now</h3>${macCan()?`<button class="mac-btn" onclick="macRunNow('auto', this)" title="Run the automatic check now (follows the limits)">Run auto check now</button>`:''}</div>
      ${!_mac.stats?'<div class="mac-skel" style="margin:12px 0"></div>':now.length?now.map((p,i)=>`<div class="mac-hist"><span class="w">${esc(p.rule.action==='pause'?'Pause':p.rule.action==='budget_up'?'+'+p.rule.pct+'%':'−'+p.rule.pct+'%')}</span>
        <div class="mac-grow"><b>${esc(p.target.name)}</b><div class="mac-note" style="font-size:12px">${esc(metrics[p.rule.metric]||p.rule.metric)} ${esc(fmtV(p.rule.metric, p.value))} · spend ${macMoney(p.row.spend)} over ${p.rule.days} days</div></div>
        ${macCan()?`<button class="mac-btn sm pri" onclick="macApproveNow(${i})">Apply</button>`:''}</div>`).join('')
        :`<div class="mac-note">${rules.some(r=>r.enabled)?'Nothing crosses a rule right now. ✅':'Add a rule to see what it would change.'}</div>`}
      <div class="mac-note" style="font-size:12px;margin-top:8px">This list counts every matched lead, estimates included; the automatic run only counts firmly matched leads (ad id, ad code or campaign), so it may do less.</div>
    </div></div>
    <div>
    <div class="mac-card">
      <div class="mac-row"><h3 class="mac-grow">🤖 Apply automatically</h3>${macSwitch('macAutoOn', a.enabled, 'macAutoSave()', dis)}</div>
      <div class="mac-note">${a.enabled?`On — checks every day at ${String(a.run_hour).padStart(2,'0')}:00 (${macTz()}).`:'Off — rules only suggest; you apply them by hand.'}</div>
      <div class="mac-fields">
        <label class="mac-field">Max changes per day<input class="mac-in" type="number" min="1" max="20" id="macAutoMax" value="${a.max_changes_per_day}"${dis} onchange="macAutoSave()"></label>
        <label class="mac-field">Leave a changed item alone for<select class="mac-in" id="macAutoCool"${dis} onchange="macAutoSave()">${[[24,'1 day'],[48,'2 days'],[72,'3 days'],[168,'7 days']].map(([v,l])=>`<option value="${v}"${a.cooldown_hours==v?' selected':''}>${l}</option>`).join('')}</select></label>
        <label class="mac-field">Check at<select class="mac-in" id="macAutoHour"${dis} onchange="macAutoSave()">${Array.from({length:24},(_,h)=>`<option value="${h}"${a.run_hour===h?' selected':''}>${String(h).padStart(2,'0')}:00</option>`).join('')}</select></label>
        <label class="mac-field">Max change per step<select class="mac-in" id="macMaxPct"${dis} onchange="macAutoSave()">${[10,15,20,25,30,40,50].map(v=>`<option value="${v}"${rep.max_change_pct===v?' selected':''}>${v}%</option>`).join('')}</select></label>
        <label class="mac-field">Never cut a daily budget below<input class="mac-in" type="number" min="0" id="macFloor" value="${rep.min_daily_budget||0}"${dis} onchange="macAutoSave()"></label>
      </div>
      <div class="mac-row" style="padding:10px 12px;border:1px solid var(--line);border-radius:12px">
        ${macSwitch('macAutoUndo', a.auto_undo, 'macAutoSave()', dis)}
        <div class="mac-grow mac-note" style="color:var(--ink)">Undo a budget change if results get worse by more than
          <select class="mac-in" id="macAutoWorse"${dis} onchange="macAutoSave()" style="padding:3px 6px">${[10,20,30,50].map(v=>`<option${a.worse_pct===v?' selected':''}>${v}</option>`).join('')}</select>% after
          <select class="mac-in" id="macAutoRev"${dis} onchange="macAutoSave()" style="padding:3px 6px">${[2,3,5,7].map(v=>`<option${a.review_days===v?' selected':''}>${v}</option>`).join('')}</select> days</div></div>
      ${last?`<div class="mac-note" style="margin-top:10px">Last run ${esc(macAgo(last.at))}: ${last.applied} applied of ${last.proposals} triggered${(last.skipped||[]).length?` · skipped: ${esc(last.skipped.slice(0,3).map(x=>x.target+' ('+x.why+')').join(', '))}`:''}.</div>`:''}
      ${s.runtime.errors?.auto?`<div class="mac-warnbox" style="margin-top:8px">${esc(s.runtime.errors.auto.error)}</div>`:''}
    </div>
    ${macNotifyCard()}
    <div class="mac-card"><h3>🔎 Reviews of automatic changes</h3>
      ${(s.reviews||[]).length?s.reviews.map(r=>`<div class="mac-hist"><span class="w">${r.done_at?(String(r.outcome||'').startsWith('undone')?'Undone':'Kept'):'Due '+esc(String(r.review_at).slice(5,10))}</span>
        <div class="mac-grow"><b>${esc(r.target_name||'')}</b><div class="mac-note" style="font-size:12px">${esc(String(r.metric).replace(/_/g,' '))}: ${r.baseline==null?'—':esc(fmtV(r.metric, r.baseline))} at the change${r.after_value!=null?` → ${esc(fmtV(r.metric, r.after_value))} after`:''}${r.outcome?' · '+esc(r.outcome):''}</div></div></div>`).join('')
        :'<div class="mac-note">Each automatic budget change is checked again after the review period.</div>'}
    </div></div></div>`;
}
function macNotifyCard(){
  const n=_mac.state.config.notify, dis=macDis();
  const team=(typeof getTeamMembers==='function'?getTeamMembers():[]).map(m=>String(m.email||m.Email||'').toLowerCase()).filter(Boolean);
  return `<div class="mac-card"><h3>🔔 Tell people about automatic changes</h3>
    <div class="mac-note" style="margin-bottom:8px">Rules, monthly-limit pauses, pacing cuts and auto-undos send a short note. WhatsApp uses each person's number from User Management.</div>
    ${team.length?`<div class="mac-chips" style="margin-bottom:8px">${team.map(e=>`<button class="mac-chip ${n.staff.includes(e)?'on':''}"${dis} onclick="macNotifyToggle('${esc(e)}')">💬 ${esc(e.split('@')[0])}</button>`).join('')}</div>`:''}
    <input class="mac-in" style="width:100%" id="macNotifyEmails" placeholder="Email addresses, comma separated" value="${esc(n.emails.join(', '))}"${dis} onchange="macSaveConfig({notify:{..._mac.state.config.notify, emails:this.value}})"></div>`;
}
function macNotifyToggle(e){ const n=_mac.state.config.notify; const staff=n.staff.includes(e)?n.staff.filter(x=>x!==e):[...n.staff, e]; macSaveConfig({notify:{...n, staff}}); }
async function macSaveConfig(config, report, {quiet=false}={}){
  try{
    const r=await macPost('config', {config, ...(report?{report}:{})});
    _mac.state.config=r.config; if(r.report) _mac.state.report={..._mac.state.report, ...r.report};
    if(!quiet) showToast('✓ Saved');
    macRenderTab(); const k=$id('macKpis'); if(k) k.innerHTML=macKpis();
    return true;
  }catch(e){ macErr(e); macRenderTab(); return false; }
}
function macAutoSave(){
  const v=id=>$id(id);
  macSaveConfig({auto:{enabled:v('macAutoOn').checked, max_changes_per_day:Number(v('macAutoMax').value), cooldown_hours:Number(v('macAutoCool').value), run_hour:Number(v('macAutoHour').value),
    auto_undo:v('macAutoUndo').checked, worse_pct:Number(v('macAutoWorse').value), review_days:Number(v('macAutoRev').value)}},
    {max_change_pct:Number(v('macMaxPct').value), min_daily_budget:Number(v('macFloor').value)||0});
}
let _macRuleT=0;
function macRuleEdit(i, k, val){
  const rules=_mac.state.report.rules.map(r=>({...r})); rules[i][k]=val; _mac.state.report.rules=rules;
  if(k==='action'||k==='enabled') macRenderTab();
  clearTimeout(_macRuleT); _macRuleT=setTimeout(()=>macSaveConfig({}, {rules:_mac.state.report.rules}, {quiet:true}), 600);
}
function macRuleAdd(preset){
  const base=(typeof ADS_RULE_PRESETS==='object'&&preset!=null)?ADS_RULE_PRESETS[preset]:{metric:'cost_per_sale', op:'above', value:3000, days:7, min_spend:1000, level:'adset', action:'budget_down', pct:20};
  const rules=[...(_mac.state.report.rules||[]), {...base, id:'r'+Date.now().toString(36).slice(-5), enabled:true}];
  macSaveConfig({}, {rules});
}
function macRuleDel(i){ if(!confirm('Delete this rule?')) return; macSaveConfig({}, {rules:_mac.state.report.rules.filter((_,j)=>j!==i)}); }
async function macApproveNow(i){
  const cache=_mac.stats?.cache; if(!cache) return;
  const p=adsRuleProposals({...cache, settings:{...cache.settings, config:{...cache.settings?.config, rules:_mac.state.report.rules}}})[i]; if(!p) return;
  try{
    const r=await macPost('action', {target_type:p.target.type, target_id:p.target.id, action:p.rule.action, pct:p.rule.pct, reason:`Rule ${p.rule.id}: ${p.rule.metric.replace(/_/g,' ')}`});
    macSnack(`${r.name}: ${p.rule.action==='pause'?'paused':`${macMoney(r.before.daily_budget/100)} → ${macMoney(r.after.daily_budget/100)}`}`, r.id);
    if(typeof _adsCache==='object') _adsCache.at=0;
    await macRefreshTree(); macLoadStats(true);
  }catch(e){ macErr(e); }
}
async function macRunNow(what, btn, extra){
  if(btn){ btn.disabled=true; btn.dataset.t=btn.textContent; btn.textContent='Working…'; }
  try{
    const r=await macPost('run', {what, ...(extra||{})});
    const res=r.result||{};
    const msg=what==='auto'?`✓ ${res.applied?.length||0} applied, ${res.skipped?.length||0} skipped`
      :what==='schedule'?(res.changed?`✓ ${res.paused!=null?res.paused+' paused':res.resumed+' turned back on'}`:'✓ Nothing to change right now')
      :what==='budget'?'✓ Spend refreshed':what==='exclude'?(res.skipped?res.skipped:`✓ Added to ${res.added||0} ad set(s)`)
      :`✓ ${(Array.isArray(res)?res:[]).filter(x=>x.ok).length} audience(s) refreshed`;
    showToast(msg, res.skipped&&what==='exclude'?'err':'ok');
    await macRefreshTree();
  }catch(e){ macErr(e); }
  if(btn){ btn.disabled=false; btn.textContent=btn.dataset.t; }
}

/* ═════════ 3. Schedule ═════════ */
function macSchedule(){
  const s=_mac.state, sc=s.config.schedule, dis=macDis();
  if(!_mac.grid) _mac.grid=sc.grid.map(g=>g.split('').map(x=>x==='1'));
  const now=new Date(Date.now()+(Number(s.tz_offset_min)||0)*60000), nd=now.getUTCDay(), nh=now.getUTCHours();
  const hours=Array.from({length:24},(_,h)=>`<div class="hd">${h%3===0?String(h).padStart(2,'0'):''}</div>`).join('');
  const rows=[1,2,3,4,5,6,0].map(d=>`<div class="dy" onclick="macGridRow(${d})" title="Toggle the whole day">${MAC_DAYS[d]}</div>${_mac.grid[d].map((on,h)=>`<div class="c ${on?'on':''} ${d===nd&&h===nh?'now':''}" data-d="${d}" data-h="${h}" title="${MAC_DAYS[d]} ${String(h).padStart(2,'0')}:00–${String(h+1).padStart(2,'0')}:00"></div>`).join('')}`).join('');
  const onHours=_mac.grid.reduce((a,r)=>a+r.filter(Boolean).length,0);
  const camps=_mac.tree||[];
  const held=(s.holds||[]).filter(h=>h.kind==='schedule'&&!h.released_at);
  const nx=s.runtime.next_switch;
  return `<div class="mac-2col"><div>
    <div class="mac-card">
      <div class="mac-row" style="margin-bottom:6px"><h3 class="mac-grow">🕘 When ads run</h3>${macSwitch('macSchedOn', sc.enabled, 'macSchedSave()', dis)}</div>
      <div class="mac-note" style="margin-bottom:12px">Click or drag to paint hours on or off. Times are the ad account's (${macTz()}). Off hours pause the chosen campaigns; LeadVyne turns back on only what it paused.</div>
      <div style="overflow-x:auto;padding-bottom:4px"><div class="mac-grid ${macCan()?'':'ro'}" id="macGrid"><div></div>${hours}${rows}</div></div>
      <div class="mac-row" style="margin-top:12px">
        <div class="mac-legend"><span><i style="background:var(--accent)"></i>Ads on</span><span><i style="background:var(--line)"></i>Ads off</span><span><i style="outline:2px solid var(--ink);background:transparent"></i>Now</span></div>
        <div class="mac-grow"></div><span class="mac-note">${onHours} of 168 hours on</span></div>
      ${macCan()?`<div class="mac-chips" style="margin-top:12px">
        <button class="mac-chip" onclick="macGridPreset('work')">Mon–Sat 9–19</button><button class="mac-chip" onclick="macGridPreset('day')">Every day 8–22</button>
        <button class="mac-chip" onclick="macGridPreset('wk')">Weekdays 9–18</button><button class="mac-chip" onclick="macGridPreset('all')">24/7</button>
        <button class="mac-chip" onclick="macGridPreset('copy')">Copy Monday to all days</button></div>`:''}
      ${macCan()?`<div class="mac-row" style="justify-content:flex-end;margin-top:14px"><button class="mac-btn pri" onclick="macSchedSave()">Save schedule</button></div>`:''}
    </div>
    <div class="mac-card"><h3>🏖️ Holidays — ads off all day</h3>
      <div class="mac-row" style="margin:8px 0">${macCan()?`<input type="date" class="mac-in" id="macHolIn"><button class="mac-btn" onclick="macHolAdd()">Add</button>`:''}</div>
      <div class="mac-chips">${sc.holidays.length?sc.holidays.map(d=>`<span class="mac-chip on" style="cursor:default">${esc(d)}${macCan()?` <a style="cursor:pointer;margin-left:4px" onclick="macHolDel('${d}')">✕</a>`:''}</span>`).join(''):'<span class="mac-note">None.</span>'}</div>
    </div></div>
    <div>
    <div class="mac-card" style="background:${sc.enabled?(s.runtime.schedule_on?'var(--accent-soft)':'var(--warn-soft)'):'var(--card)'}">
      <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)">Right now</div>
      <div style="font-family:var(--disp);font-size:22px;font-weight:700;margin:4px 0;color:var(--ink)">${!sc.enabled?'Schedule off — ads run as set in Meta':s.runtime.schedule_on?'▶ Ads on':'⏸ Off hours — ads paused'}</div>
      ${sc.enabled&&nx?`<div class="mac-note">${nx.on?'Back on':'Pauses'} ${esc(macAccountTime(nx.at))}</div>`:''}
      ${held.length?`<div class="mac-note" style="margin-top:8px">Paused by the schedule: ${held.map(h=>esc(h.target_name||h.target_id)).join(', ')}</div>`:''}
      ${s.runtime.errors?.schedule?`<div class="mac-warnbox" style="margin-top:8px">${esc(s.runtime.errors.schedule.error)}</div>`:''}
      ${macCan()&&sc.enabled?`<button class="mac-btn" style="margin-top:10px" onclick="macRunNow('schedule', this)">Apply now</button>`:''}
    </div>
    <div class="mac-card"><h3>🎯 Which campaigns</h3>
      <div class="mac-seg" style="margin:8px 0">${[['ctwa','Click-to-WhatsApp'],['all','All campaigns'],['selected','Pick']].map(([k,l])=>`<button class="${sc.scope===k?'on':''}"${dis} onclick="macSaveConfig({schedule:{..._mac.state.config.schedule, scope:'${k}'}})">${l}</button>`).join('')}</div>
      <div class="mac-note" style="margin-bottom:8px">${sc.scope==='ctwa'?'Chat ads are the ones that need someone to reply — lead-form campaigns keep running and are followed up next morning.':sc.scope==='all'?'Every running campaign pauses in off hours.':'Only the campaigns ticked below.'}</div>
      ${camps.length?camps.map(c=>{ const inS=sc.scope==='all'||(sc.scope==='ctwa'?c.chat:sc.campaign_ids.includes(c.id));
        return `<label class="mac-row" style="padding:6px 0;border-bottom:1px solid var(--line);font-size:13px;gap:8px">${sc.scope==='selected'?`<input type="checkbox"${inS?' checked':''}${dis} onchange="macSchedPick('${c.id}', this.checked)">`:`<span style="width:13px">${inS?'✓':''}</span>`}
          <span class="mac-grow" style="${inS?'':'color:var(--muted)'}">${esc(c.name)}</span>${c.chat?'<span class="mac-tag chat">Chat</span>':''}${macStatus(c.effective_status, c.status)}</label>`; }).join('')
        :'<div class="mac-note">No campaigns found.</div>'}
      <div class="mac-note" style="font-size:12px;margin-top:10px">Tip: pausing for nights only is usually fine; very short on-windows (a few hours) can slow Meta's delivery learning.</div>
    </div></div></div>`;
}
function macGridBind(){
  const g=$id('macGrid'); if(!g || !macCan()) return;
  const cellAt=(x,y)=>{ const el=document.elementFromPoint(x,y); return el?.classList?.contains('c')&&g.contains(el)?el:null; };
  const set=el=>{ const d=+el.dataset.d, h=+el.dataset.h; if(_mac.grid[d][h]!==_mac.paint){ _mac.grid[d][h]=_mac.paint; el.classList.toggle('on', _mac.paint); } };
  g.onpointerdown=e=>{ const el=cellAt(e.clientX, e.clientY); if(!el) return; e.preventDefault(); _mac.paint=!_mac.grid[+el.dataset.d][+el.dataset.h]; set(el); };
  g.onpointermove=e=>{ if(_mac.paint==null) return; const el=cellAt(e.clientX, e.clientY); if(el) set(el); };
  const end=()=>{ if(_mac.paint!=null){ _mac.paint=null; macGridCount(); } };
  g.onpointerup=end; g.onpointerleave=end; g.onpointercancel=end;
}
function macGridCount(){ const n=_mac.grid.reduce((a,r)=>a+r.filter(Boolean).length,0); const el=document.querySelector('#macBody .mac-row .mac-note:last-child'); if(el&&/hours on/.test(el.textContent)) el.textContent=`${n} of 168 hours on`; }
function macGridRow(d){ if(!macCan()) return; const all=_mac.grid[d].every(Boolean); _mac.grid[d]=_mac.grid[d].map(()=>!all); macRenderTab(); }
function macGridPreset(k){
  const span=(a,b)=>Array.from({length:24},(_,h)=>h>=a&&h<b);
  if(k==='copy'){ const mon=[..._mac.grid[1]]; _mac.grid=_mac.grid.map(()=>[...mon]); }
  else _mac.grid=[0,1,2,3,4,5,6].map(d=>k==='all'?span(0,24):k==='day'?span(8,22):k==='work'?(d===0?span(0,0):span(9,19)):(d===0||d===6?span(0,0):span(9,18)));
  macRenderTab();
}
function macSchedSave(){
  const on=$id('macSchedOn')?.checked;
  if(on && _mac.grid.every(r=>!r.some(Boolean))) return showToast('Paint at least one hour on — otherwise ads never run.', 'err');
  macSaveConfig({schedule:{..._mac.state.config.schedule, enabled:!!on, grid:_mac.grid.map(r=>r.map(x=>x?'1':'0').join(''))}}).then(ok=>{ if(ok) _mac.grid=null; });
}
function macSchedPick(id, on){ const sc=_mac.state.config.schedule; macSaveConfig({schedule:{...sc, campaign_ids:on?[...sc.campaign_ids, id]:sc.campaign_ids.filter(x=>x!==id)}}, null, {quiet:true}); }
function macHolAdd(){ const d=$id('macHolIn')?.value; if(!d) return; const sc=_mac.state.config.schedule; macSaveConfig({schedule:{...sc, holidays:[...sc.holidays, d]}}); }
function macHolDel(d){ const sc=_mac.state.config.schedule; macSaveConfig({schedule:{...sc, holidays:sc.holidays.filter(x=>x!==d)}}); }

/* ═════════ 4. Budget ═════════ */
function macBudget(){
  const s=_mac.state, b=s.config.budget, dis=macDis(), p=s.runtime.pacing, mtd=s.runtime.mtd;
  const running=macRunningBudgets(), daily=running.reduce((a,r)=>a+r.budget,0);
  const pct=p?Math.min(100, p.pct):0;
  const col=!p?'var(--accent)':p.status==='capped'||p.status==='over'?'var(--red)':p.status==='under'?'var(--yellow)':'var(--accent)';
  const R=62, C=2*Math.PI*R;
  const statusText={none:'No limit set', on:'On track', over:'Running hot', under:'Under-spending', capped:'Limit reached'}[p?.status||'none'];
  // Line: actual so far, straight to the projection, against the limit.
  let chart='';
  if(p && b.monthly_cap>0){
    const W=520, Hh=150, maxY=Math.max(b.monthly_cap, p.projected)*1.08, x=d=>d/p.days*W, y=v=>Hh-v/maxY*Hh;
    chart=`<svg viewBox="-4 -8 ${W+8} ${Hh+28}" style="width:100%;height:auto" role="img" aria-label="Month pacing">
      <line x1="0" x2="${W}" y1="${y(b.monthly_cap)}" y2="${y(b.monthly_cap)}" stroke="var(--red)" stroke-dasharray="5 4" stroke-width="1.5"/>
      <text x="${W}" y="${y(b.monthly_cap)-5}" text-anchor="end" font-size="11" fill="var(--red)">Limit ${esc(macMoney(b.monthly_cap))}</text>
      <line x1="0" y1="${Hh}" x2="${W}" y2="${y(b.monthly_cap)}" stroke="var(--ls)" stroke-width="1.5"/>
      <line x1="${x(p.elapsed)}" y1="${y(mtd.spend)}" x2="${W}" y2="${y(p.projected)}" stroke="${col}" stroke-width="2" stroke-dasharray="3 4"/>
      <polyline points="0,${Hh} ${x(p.elapsed)},${y(mtd.spend)}" fill="none" stroke="${col}" stroke-width="3" stroke-linecap="round"/>
      <circle cx="${x(p.elapsed)}" cy="${y(mtd.spend)}" r="5" fill="${col}"/>
      <text x="${Math.min(W-60, x(p.elapsed)+8)}" y="${y(mtd.spend)+16}" font-size="11" fill="var(--ink)">Today</text>
      <line x1="0" x2="${W}" y1="${Hh}" y2="${Hh}" stroke="var(--line)"/>
      <text x="0" y="${Hh+16}" font-size="10" fill="var(--muted)">1st</text><text x="${W}" y="${Hh+16}" font-size="10" fill="var(--muted)" text-anchor="end">${p.days}th</text></svg>
      <div class="mac-legend" style="margin-top:4px"><span><i style="background:${col}"></i>Actual → projected</span><span><i style="background:var(--ls)"></i>Even pace</span></div>`;
  }
  const cut=p&&b.monthly_cap>0&&daily>0&&p.neededDaily<daily?Math.max(5, Math.min(s.report.max_change_pct||30, Math.round((1-p.neededDaily/daily)*100))):0;
  return `<div class="mac-2col"><div>
    <div class="mac-card">
      <div class="mac-row" style="gap:20px">
        <div class="mac-ring"><svg width="150" height="150" viewBox="0 0 150 150"><circle cx="75" cy="75" r="${R}" fill="none" stroke="var(--line)" stroke-width="13"/>
          <circle cx="75" cy="75" r="${R}" fill="none" stroke="${col}" stroke-width="13" stroke-linecap="round" stroke-dasharray="${C*pct/100} ${C}" transform="rotate(-90 75 75)" style="transition:stroke-dasharray .6s"/></svg>
          <div class="ct"><b>${p?Math.round(p.pct)+'%':'—'}</b><span>of the limit</span></div></div>
        <div class="mac-grow">
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:${col}">${esc(statusText)}</div>
          <div style="font-family:var(--disp);font-size:26px;font-weight:700;color:var(--ink)">${macMoney(mtd?.spend)} <span style="font-size:15px;color:var(--muted);font-weight:500">${b.monthly_cap?'of '+macMoney(b.monthly_cap):'spent this month'}</span></div>
          <div class="mac-note">Live from Meta · ${esc(macAgo(mtd?.at))} ${macCan()?`· <a style="cursor:pointer;color:var(--accent);font-weight:600" onclick="macRunNow('budget')">refresh</a>`:''}</div>
        </div></div>
      ${chart?`<div style="margin-top:14px">${chart}</div>`:''}
    </div>
    ${p&&b.monthly_cap?`<div class="mac-card"><h3>📊 Pacing</h3>
      <div class="mac-stat"><span>Expected by now (even pace)</span><b>${macMoney(p.expected)}</b></div>
      <div class="mac-stat"><span>Month ends at, on this pace</span><b style="color:${col}">${macMoney(p.projected)}</b></div>
      <div class="mac-stat"><span>Left to spend</span><b>${macMoney(Math.max(0, b.monthly_cap-(mtd?.spend||0)))}</b></div>
      <div class="mac-stat"><span>Daily spend that lands on the limit</span><b>${macMoney(p.neededDaily)}</b></div>
      <div class="mac-stat"><span>Running daily budgets now</span><b>${macMoney(daily)}</b></div>
      ${cut&&p.status==='over'?`<div class="mac-warnbox" style="margin-top:10px">Cutting every running budget by <b>${cut}%</b> brings the month back near the limit.${macCan()?` <button class="mac-btn sm pri" style="margin-left:6px" onclick="macPace(this)">Apply ${cut}% cut</button>`:''}</div>`:''}
    </div>`:''}
    <div class="mac-card"><h3>💰 Running budgets</h3>
      ${running.length?running.sort((a,b)=>b.budget-a.budget).map(r=>`<div class="mac-stat"><span style="display:flex;align-items:center;gap:8px;min-width:0"><span class="mac-tag">${r.type==='adset'?'Ad set':'Campaign'}</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span></span>
        <span style="display:flex;align-items:center;gap:10px"><span style="width:90px;height:6px;border-radius:9px;background:var(--line);overflow:hidden" class="mac-hide-sm"><span style="display:block;height:100%;width:${Math.round(r.budget/daily*100)}%;background:var(--accent)"></span></span>
        <b class="mac-budget" style="padding:0" onclick="macBudgetPop('${r.type}','${r.id}')">${macMoney(r.budget)}</b></span></div>`).join(''):'<div class="mac-note">No running daily budgets.</div>'}
    </div></div>
    <div>
    <div class="mac-card">
      <div class="mac-row"><h3 class="mac-grow">🧱 Monthly limit</h3>${macSwitch('macBudOn', b.enabled, 'macBudSave()', dis)}</div>
      <div class="mac-note">The most this ad account should spend in a calendar month (${esc(s.currency||'account currency')}).</div>
      <div class="mac-fields"><label class="mac-field">Monthly limit<input class="mac-in" type="number" min="0" id="macBudCap" value="${b.monthly_cap||''}" placeholder="e.g. 100000"${dis} onchange="macBudSave()" style="font-size:16px;font-weight:700"></label>
        <label class="mac-field">Warn me at<select class="mac-in" id="macBudWarn"${dis} onchange="macBudSave()">${[50,70,80,90,95].map(v=>`<option value="${v}"${b.warn_pct===v?' selected':''}>${v}%</option>`).join('')}</select></label></div>
      <label class="mac-row" style="padding:10px 0;border-top:1px solid var(--line)">${macSwitch('macBudPause', b.pause_at_cap, 'macBudSave()', dis)}<span class="mac-grow"><b>Pause all campaigns at the limit</b><div class="mac-note">Checked every hour against Meta's own month-to-date spend.</div></span></label>
      <label class="mac-row" style="padding:10px 0;border-top:1px solid var(--line)">${macSwitch('macBudResume', b.resume_next_month, 'macBudSave()', dis)}<span class="mac-grow"><b>Turn them back on the 1st</b><div class="mac-note">Only what LeadVyne paused for the limit.</div></span></label>
      <div style="padding:10px 0;border-top:1px solid var(--line)"><b style="font-size:14px">Pacing</b>
        <div class="mac-seg" style="margin:8px 0;display:flex">${[['off','Off'],['suggest','Suggest a cut'],['auto','Cut automatically']].map(([k,l])=>`<button style="flex:1" class="${b.pacing===k?'on':''}"${dis} onclick="macSaveConfig({budget:{..._mac.state.config.budget, pacing:'${k}'}})">${l}</button>`).join('')}</div>
        <div class="mac-note">${b.pacing==='auto'?`From the 3rd of the month, once a day: if the month is heading more than 10% over, every running budget is cut (at most ${s.report.max_change_pct}% a day).`:b.pacing==='suggest'?'Shows the cut that lands the month on the limit; you apply it.':'No pacing help.'}</div></div>
      ${s.runtime.errors?.budget?`<div class="mac-warnbox">${esc(s.runtime.errors.budget.error)}</div>`:''}
      ${s.runtime.cap_month?`<div class="mac-warnbox" style="margin-top:8px">⏸ Limit reached for ${esc(s.runtime.cap_month)} — campaigns paused${b.resume_next_month?' until the 1st':''}.</div>`:''}
    </div></div></div>`;
}
function macBudSave(){
  const v=id=>$id(id);
  const cap=Number(v('macBudCap').value)||0;
  if(v('macBudOn').checked && !cap) return showToast('Enter the monthly limit first.', 'err');
  macSaveConfig({budget:{..._mac.state.config.budget, enabled:v('macBudOn').checked, monthly_cap:cap, warn_pct:Number(v('macBudWarn').value), pause_at_cap:v('macBudPause').checked, resume_next_month:v('macBudResume').checked}})
    .then(ok=>{ if(ok && cap) macRunNow('budget'); });
}
async function macPace(btn){
  if(!confirm('Cut every running daily budget to land the month on the limit?')) return;
  btn.disabled=true; btn.textContent='Applying…';
  try{ const r=await macPost('pace', {}); const ok=(r.results||[]).filter(x=>x.ok).length; showToast(r.pct?`✓ ${ok} budget${ok===1?'':'s'} cut ${r.pct}%`:(r.message||'Nothing to cut')); await macRefreshTree(); }
  catch(e){ macErr(e); btn.disabled=false; }
}

/* ═════════ 5. Audiences ═════════ */
function macSegCount(seg){
  const leads=typeof allLeads!=='undefined'&&Array.isArray(allLeads)?allLeads:[];
  const stages=new Set((seg.stages||[]).map(s=>s.toLowerCase())), scores=new Set(seg.scores||[]), tags=(seg.tags||[]).map(t=>t.toLowerCase()), text=String(seg.text||'').toLowerCase();
  const labels=(_mac.stats?.cache?.settings?.config?.purchase_labels||['Order placed']).map(x=>x.toLowerCase());
  const now=Date.now(); let n=0;
  for(const l of leads){
    if(!String(l.Phone||'').replace(/\D/g,'') && !String(l.Email||'').includes('@')) continue;
    if(l.HandoverOutcome==='Spam' || String(l.OptOut||'')==='Yes') continue;
    const won=['won','converted','consultation_booked','visit_booked','appt_booked'].includes(String(l.Stage||''))||String(l.Tags||'').toLowerCase().split(',').map(x=>x.trim()).some(t=>labels.includes(t));
    if(seg.buyers==='only'&&!won || seg.buyers==='exclude'&&won) continue;
    if(stages.size && !stages.has(String(l.Stage||'').toLowerCase())) continue;
    if(scores.size && !scores.has(String(l.Score||''))) continue;
    if(tags.length){ const have=String(l.Tags||'').toLowerCase().split(',').map(x=>x.trim()); if(!tags.some(t=>have.includes(t))) continue; }
    if(text && ![l.Destination, l.InterestedProduct, l.ServiceCategory, l.ProductCategory, l.Notes].some(v=>String(v||'').toLowerCase().includes(text))) continue;
    if(seg.days){ const at=Date.parse(String(l.CreatedAt||l.Date||'').replace(' ','T')); if(!Number.isFinite(at) || at<now-seg.days*864e5) continue; }
    n++;
  }
  return n;
}
function macAudiences(){
  const s=_mac.state, rep=s.report, dis=macDis();
  const stock=s.audiences.filter(a=>!a.segment), segs=s.config.segments;
  const byKey=Object.fromEntries(s.audiences.map(a=>[a.key, a]));
  const card=(a, extra)=>`<div class="a"><div class="mac-row"><div class="n mac-grow">${esc(String(a.name).replace(/^LeadVyne — /,''))}</div>${extra||''}</div>
      <div class="s">${a.last_run_at?Number(a.size||0).toLocaleString():'—'}<span class="mac-note" style="font-size:12px;font-weight:500"> people</span></div>
      <div class="mac-note" style="font-size:12px">${a.desc?esc(a.desc)+'<br>':''}${a.last_run_at?'Refreshed '+esc(macAgo(a.last_run_at)):'Not created yet'}${a.lookalike_id?' · lookalike ✓':''}</div>
      ${a.last_error?`<div class="mac-note" style="font-size:12px;color:var(--red);margin-top:4px">${esc(a.last_error)}</div>`:''}</div>`;
  const d=_mac.segDraft;
  const stages=typeof pipelineBoardStages==='function'?pipelineBoardStages():[];
  const chipSet=(field, opts)=>opts.map(([v,l])=>`<button class="mac-chip ${(d[field]||[]).includes(v)?'on':''}" onclick="macSegChip('${field}','${esc(v)}')">${esc(l)}</button>`).join('');
  const form=d?`<div class="mac-card" style="border:2px solid var(--accent)"><div class="mac-row"><h3 class="mac-grow">${d._new?'New segment':'Edit segment'}</h3><span class="mac-pill" id="macSegN">${macSegCount(d).toLocaleString()} leads match</span></div>
      <div class="mac-fields"><label class="mac-field">Name<input class="mac-in" value="${esc(d.name||'')}" placeholder="e.g. Dubai — hot, not booked" oninput="_mac.segDraft.name=this.value"></label>
        <label class="mac-field">Interest contains<input class="mac-in" value="${esc(d.text||'')}" placeholder="Dubai, Umrah, iPhone…" oninput="_mac.segDraft.text=this.value;macSegRecount()"></label>
        <label class="mac-field">Arrived within<select class="mac-in" onchange="_mac.segDraft.days=Number(this.value);macSegRecount()">${[[0,'Any time'],[7,'7 days'],[30,'30 days'],[60,'60 days'],[90,'90 days'],[180,'180 days'],[365,'1 year']].map(([v,l])=>`<option value="${v}"${d.days===v?' selected':''}>${l}</option>`).join('')}</select></label>
        <label class="mac-field">Labels (any of)<input class="mac-in" value="${esc((d.tags||[]).join(', '))}" placeholder="VIP, Family" onchange="_mac.segDraft.tags=this.value.split(',').map(x=>x.trim()).filter(Boolean);macSegRecount()"></label></div>
      <div class="mac-field" style="margin-bottom:10px">Lead score<div class="mac-chips">${chipSet('scores', [['Hot','🔥 Hot'],['Warm','Warm'],['Cold','Cold']])}</div></div>
      ${stages.length?`<div class="mac-field" style="margin-bottom:10px">Pipeline stage<div class="mac-chips">${chipSet('stages', stages.map(x=>[x.id, x.label]))}</div></div>`:''}
      <div class="mac-field" style="margin-bottom:10px">Buyers<div class="mac-seg">${[['any','Everyone'],['exclude','Not bought yet'],['only','Buyers only']].map(([k,l])=>`<button class="${d.buyers===k?'on':''}" onclick="_mac.segDraft.buyers='${k}';macRenderTab()">${l}</button>`).join('')}</div></div>
      <label class="mac-row" style="margin:8px 0"><input type="checkbox" ${d.lookalike?'checked':''} onchange="_mac.segDraft.lookalike=this.checked"> Also make a ${rep.audience_ratio}% lookalike in ${esc(rep.audience_country)} (needs 100+ people)</label>
      <div class="mac-note" style="font-size:12px">Junk and opted-out leads are never included. Phones and emails are hashed before they reach Meta.</div>
      <div class="mac-row" style="justify-content:flex-end;margin-top:12px"><button class="mac-btn" onclick="_mac.segDraft=null;macRenderTab()">Cancel</button><button class="mac-btn pri" onclick="macSegSave()">Save segment</button></div></div>`:'';
  const accAud=_mac.accountAud;
  const sets=[]; for(const c of _mac.tree||[]) for(const x of c.adsets) sets.push({...x, campaign:c.name, cstatus:c.status});
  const at=_mac.attach;
  return `${form}
    <div class="mac-card">
      <div class="mac-row"><h3 class="mac-grow">👥 CRM audiences</h3>
        <span class="mac-note">Daily refresh</span>${macSwitch('macAudOn', rep.audiences_enabled, `macSaveConfig({}, {audiences_enabled:this.checked})`, dis)}
        ${macCan()?`<button class="mac-btn" onclick="macAudRefreshStock(this)">Refresh now</button>`:''}</div>
      <div class="mac-note" style="margin-bottom:12px">Built from your leads every morning. Lookalikes: <select class="mac-in" style="padding:3px 6px"${dis} onchange="macSaveConfig({}, {audience_ratio:Number(this.value)})">${[1,2,3,5,10].map(v=>`<option value="${v}"${rep.audience_ratio===v?' selected':''}>${v}%</option>`).join('')}</select>
        of <input class="mac-in" style="width:56px;padding:3px 6px;text-transform:uppercase" maxlength="2" value="${esc(rep.audience_country)}"${dis} onchange="macSaveConfig({}, {audience_country:this.value})"></div>
      <div class="mac-aud">${stock.map(a=>card(a)).join('')}</div>
    </div>
    <div class="mac-card">
      <div class="mac-row"><h3 class="mac-grow">🧩 Custom segments</h3>${macCan()&&!d?`<button class="mac-btn pri" onclick="macSegNew()">＋ New segment</button>`:''}</div>
      <div class="mac-note" style="margin-bottom:12px">Your own slices of the CRM — by interest, stage, score, labels or age — kept up to date in Meta every morning for retargeting or lookalikes.</div>
      <div class="mac-aud">${segs.length?segs.map(sg=>card({...byKey['seg:'+sg.id], name:sg.name, desc:[sg.text&&'“'+sg.text+'”', sg.scores.join('/'), sg.stages.length&&sg.stages.length+' stage(s)', sg.days&&'last '+sg.days+' d', sg.buyers!=='any'&&(sg.buyers==='only'?'buyers':'not bought')].filter(Boolean).join(' · ')},
          `${macSwitch('macSeg'+sg.id, sg.enabled, `macSegToggle('${sg.id}', this.checked)`, dis)}${macCan()?`<button class="mac-btn sm" onclick="macSegEdit('${sg.id}')">Edit</button><button class="mac-btn sm" onclick="macRunNow('segments', this, {segment:'${sg.id}'})" title="Upload now">↻</button>`:''}`)).join('')
        :'<div class="mac-note">No segments yet.</div>'}</div>
    </div>
    <div class="mac-card">
      <div class="mac-row"><h3 class="mac-grow">🛡️ Always exclude customers</h3>${macSwitch('macExclOn', s.config.auto_exclude.enabled, `macSaveConfig({auto_exclude:{enabled:this.checked}})`, dis)}</div>
      <div class="mac-note">Every morning, adds “Exclude: customers, junk, opted out” to every running prospecting ad set that doesn't have it — so you stop paying to reach people who already bought or said no. Retargeting ad sets (ones aimed at a LeadVyne retargeting audience) are skipped.</div>
      ${macCan()?`<button class="mac-btn" style="margin-top:10px" onclick="macRunNow('exclude', this)">Run now</button>`:''}
      ${s.runtime.errors?.exclude?`<div class="mac-warnbox" style="margin-top:8px">${esc(s.runtime.errors.exclude.error)}</div>`:''}
    </div>
    <div class="mac-card">
      <h3>🎛️ Put an audience on ad sets</h3>
      <div class="mac-note" style="margin-bottom:10px">Target or exclude any audience in your ad account on the ad sets you pick. The ad set's other targeting stays as it is; Undo puts it back exactly.</div>
      <div class="mac-row" style="margin-bottom:12px">
        <select class="mac-in mac-grow" id="macAttAud" onchange="_mac.attach.audience=this.value"${dis}>${accAud==null?'<option>Loading audiences…</option>':`<option value="">Choose an audience…</option>${accAud.map(a=>`<option value="${a.id}"${at.audience===a.id?' selected':''}>${esc(a.name)}${a.size_low?` (~${a.size_low.toLocaleString()}+)`:''}</option>`).join('')}`}</select>
        <div class="mac-seg">${[['include','Target'],['exclude','Exclude'],['remove','Remove']].map(([k,l])=>`<button class="${at.mode===k?'on':''}" onclick="_mac.attach.mode='${k}';macRenderTab()">${l}</button>`).join('')}</div></div>
      <div style="max-height:320px;overflow:auto;border:1px solid var(--line);border-radius:12px">
        ${sets.length?sets.map(x=>`<label class="mac-row" style="padding:8px 12px;border-bottom:1px solid var(--line);font-size:13px;gap:10px">
          <input type="checkbox" ${at.sets.has(x.id)?'checked':''}${dis} onchange="this.checked?_mac.attach.sets.add('${x.id}'):_mac.attach.sets.delete('${x.id}');macAttCount()">
          <span class="mac-grow"><b>${esc(x.name)}</b><span class="mac-note" style="font-size:12px"> · ${esc(x.campaign)}</span>
            <span style="display:block;font-size:11.5px;color:var(--muted)">${(x.custom_audiences||[]).map(a=>'＋ '+esc(a.name||a.id)).concat((x.excluded_custom_audiences||[]).map(a=>'− '+esc(a.name||a.id))).join(' · ')||(x.custom_audiences?'No custom audiences':'')}</span></span>
          ${macStatus(x.effective_status, x.status)}</label>`).join(''):'<div class="mac-note" style="padding:12px">No ad sets.</div>'}
      </div>
      ${macCan()?`<div class="mac-row" style="justify-content:flex-end;margin-top:12px"><span class="mac-note" id="macAttN">${at.sets.size} ad set${at.sets.size===1?'':'s'} selected</span><button class="mac-btn pri" onclick="macAttach(this)">Apply</button></div>`:''}
    </div>`;
}
async function macAudLoad(){
  if(_mac.accountAud==null && !_mac._audLoading){
    _mac._audLoading=true;
    try{
      const [a, t]=await Promise.all([macApi('audiences'), macApi('tree?targeting=1')]);
      _mac.accountAud=a.audiences||[]; _mac.tree=t.campaigns||_mac.tree;
    }catch(e){ _mac.accountAud=[]; macErr(e); }
    _mac._audLoading=false;
    if(_mac.tab==='audiences') macRenderTab();
  }
}
function macAttCount(){ const el=$id('macAttN'); if(el) el.textContent=`${_mac.attach.sets.size} ad set${_mac.attach.sets.size===1?'':'s'} selected`; }
async function macAttach(btn){
  const at=_mac.attach, aud=(_mac.accountAud||[]).find(a=>a.id===at.audience);
  if(!aud) return showToast('Choose an audience.', 'err');
  if(!at.sets.size) return showToast('Tick at least one ad set.', 'err');
  if(!confirm(`${at.mode==='include'?'Target':at.mode==='exclude'?'Exclude':'Remove'} “${aud.name}” on ${at.sets.size} ad set(s)?`)) return;
  btn.disabled=true;
  try{
    const r=await macPost('audiences/attach', {audience_id:aud.id, audience_name:aud.name, adset_ids:[...at.sets], mode:at.mode});
    const ok=r.results.filter(x=>x.ok&&!x.unchanged).length, same=r.results.filter(x=>x.unchanged).length, bad=r.results.filter(x=>!x.ok);
    showToast(`✓ ${ok} changed${same?`, ${same} already set`:''}${bad.length?` · ${bad.length} refused: ${bad[0].error}`:''}`, bad.length&&!ok?'err':'ok');
    at.sets.clear(); _mac.accountAud=null; await macAfterChange();
  }catch(e){ macErr(e); }
  btn.disabled=false;
}
async function macAudRefreshStock(btn){
  btn.disabled=true; btn.textContent='Refreshing…';
  try{
    const r=await fetch(`${CONFIG.WORKER_BASE}/meta/ads-report/audiences/refresh`, {method:'POST', headers:ncAuthHeaders()});
    const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||'HTTP '+r.status);
    const bad=(d.results||[]).filter(x=>!x.ok);
    showToast(bad.length?'Some failed: '+bad[0].error:'✓ Audiences refreshed', bad.length?'err':'ok');
  }catch(e){ macErr(e); }
  await macAfterChange();
}
function macSegNew(){ _mac.segDraft={_new:true, id:'s'+Date.now().toString(36).slice(-6), name:'', enabled:true, stages:[], scores:[], tags:[], text:'', days:90, buyers:'exclude', lookalike:false}; macRenderTab(); }
function macSegEdit(id){ const sg=_mac.state.config.segments.find(x=>x.id===id); if(sg){ _mac.segDraft=JSON.parse(JSON.stringify(sg)); macRenderTab(); window.scrollTo({top:0, behavior:'smooth'}); } }
function macSegChip(field, v){ const d=_mac.segDraft; d[field]=(d[field]||[]).includes(v)?d[field].filter(x=>x!==v):[...(d[field]||[]), v]; macRenderTab(); }
function macSegRecount(){ const el=$id('macSegN'); if(el&&_mac.segDraft) el.textContent=macSegCount(_mac.segDraft).toLocaleString()+' leads match'; }
function macSegToggle(id, on){ macSaveConfig({segments:_mac.state.config.segments.map(x=>x.id===id?{...x, enabled:on}:x)}); }
async function macSegSave(){
  const d=_mac.segDraft; if(!String(d.name||'').trim()) return showToast('Give the segment a name.', 'err');
  const {_new, ...seg}=d;
  const list=_mac.state.config.segments.filter(x=>x.id!==seg.id).concat([seg]);
  if(await macSaveConfig({segments:list})){ _mac.segDraft=null; macRenderTab(); macRunNow('segments', null, {segment:seg.id}); }
}
