/* Inbox Pro — Settings → Inbox Pro (dashboard.html). Worker: /inbox-pro/* (cloudflare-worker/inbox-pro.js).
   One page, seven tabs: Overview (on/off, direct WhatsApp, alerts), Assignment & Teams, Business Hours,
   Automation, Satisfaction, Reports, Activity. Everything is off until the account switches Inbox Pro
   on; switching it off puts WhatsApp back through Chatwoot. Staff see Reports (their own row) and the
   rest read-only. */
(function(){
  'use strict';
  const TABS=[['overview','Overview'],['assign','Assignment & Teams'],['hours','Business Hours'],['rules','Automation'],['csat','Satisfaction'],['reports','Reports'],['audit','Activity']];
  const FIELD_LABEL={text:'Message text',channel:'Channel',label:'Label',assignee:'Assignee',hours:'Business hours',priority:'Priority',handover:'Handled by',phone:'Phone number'};
  const OP_LABEL={contains:'contains',not_contains:'does not contain',is:'is',is_not:'is not',starts_with:'starts with',empty:'is empty',not_empty:'is not empty'};
  const ACTION_LABEL={label:'Add label',assign:'Assign to teammate',team:'Assign to team',priority:'Set priority',reply:'Send reply',note:'Add internal note',resolve:'Resolve',pending:'Mark pending',human:'Hand to a person (stop bot)'};
  const PRIORITY=['None','Low','Medium','High','Urgent'];
  const DAYS=[['mon','Monday'],['tue','Tuesday'],['wed','Wednesday'],['thu','Thursday'],['fri','Friday'],['sat','Saturday'],['sun','Sunday']];
  const TZS=['Asia/Kolkata','Asia/Dubai','Asia/Riyadh','Asia/Qatar','Asia/Kuwait','Asia/Muscat','Asia/Bahrain','Asia/Singapore','Asia/Kuala_Lumpur','Europe/London','America/New_York','UTC'];
  const S={el:null, worker:'', token:'', toast:null, tab:'overview', settings:null, agents:[], teams:[], rules:[], reportDays:7, audit:[], auditMore:true};
  const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const toast=(m, t)=>{ try{ (S.toast||window.showToast||alert)(m, t); }catch(_){ } };
  async function api(path, opts={}){
    const r=await fetch(S.worker+path, {...opts, headers:{'Authorization':'Bearer '+S.token, 'Content-Type':'application/json', ...(opts.headers||{})}});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
    return d;
  }
  const admin=()=>!!S.settings?.is_admin;
  const dis=()=>admin()?'':' disabled';
  const dur=s=>s==null?'—':s<60?`${Math.round(s)}s`:s<3600?`${Math.round(s/60)}m`:s<86400?`${(s/3600).toFixed(1)}h`:`${(s/86400).toFixed(1)}d`;

  function css(){
    if(document.getElementById('ipxCss')) return;
    const st=document.createElement('style'); st.id='ipxCss';
    st.textContent=`
.ipx-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 14px}
.ipx-tab{border:1.5px solid var(--ls,#ccc);background:var(--card,#fff);color:var(--ink,#111);border-radius:999px;padding:7px 14px;font-size:13px;cursor:pointer;font-weight:600}
.ipx-tab.on{background:var(--accent,#0D9C93);border-color:var(--accent,#0D9C93);color:#fff}
.ipx-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0}
.ipx-row>label{font-size:13px;color:var(--ink,#111)}
.ipx-chip{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;background:var(--line,#eee);color:var(--ink,#111)}
.ipx-chip.ok{background:var(--auto-soft,#D1FAE5);color:var(--auto,#047857)}
.ipx-chip.warn{background:var(--warn-soft,#FEF0DA);color:var(--warn,#9A5B12)}
.ipx-chip.bad{background:#FEE2E2;color:#B91C1C}
.ipx-switch{position:relative;display:inline-block;width:42px;height:24px;flex:none}
.ipx-switch input{opacity:0;width:0;height:0}
.ipx-switch span{position:absolute;inset:0;background:var(--ls,#ccc);border-radius:999px;transition:.2s;cursor:pointer}
.ipx-switch span:before{content:'';position:absolute;width:18px;height:18px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.2s}
.ipx-switch input:checked+span{background:var(--accent,#0D9C93)}
.ipx-switch input:checked+span:before{transform:translateX(18px)}
.ipx-switch input:disabled+span{opacity:.5;cursor:not-allowed}
.ipx-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:10px 0}
.ipx-kpi{background:var(--bg,#f5f5f5);border-radius:12px;padding:12px}
.ipx-kpi b{display:block;font-size:20px;font-family:var(--disp,inherit)}
.ipx-kpi span{font-size:12px;color:var(--muted,#666)}
.ipx-table{width:100%;border-collapse:collapse;font-size:13px}
.ipx-table th,.ipx-table td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line,#eee);vertical-align:top}
.ipx-table th{font-size:12px;color:var(--muted,#666);font-weight:600}
.ipx-scroll{overflow-x:auto}
.ipx-mono{font-family:var(--mono,monospace);font-size:12px;word-break:break-all;background:var(--bg,#f5f5f5);padding:8px 10px;border-radius:8px;flex:1;min-width:0}
.ipx-btn{border:1.5px solid var(--ls,#ccc);background:var(--card,#fff);color:var(--ink,#111);border-radius:10px;padding:7px 12px;font-size:13px;cursor:pointer}
.ipx-btn.danger{color:#B91C1C;border-color:#FCA5A5}
.ipx-rule{border:1.5px solid var(--line,#eee);border-radius:12px;padding:12px;margin:10px 0}
.ipx-heat{display:grid;grid-template-columns:40px repeat(24,1fr);gap:2px;font-size:10px;color:var(--muted,#666);min-width:520px}
.ipx-heat div{height:18px;border-radius:3px;display:flex;align-items:center;justify-content:center}
.ipx-dot{width:9px;height:9px;border-radius:50%;display:inline-block}
.ipx-dot.online{background:#10B981}.ipx-dot.busy{background:#F59E0B}.ipx-dot.offline{background:#9CA3AF}
.ipx-note{font-size:12.5px;color:var(--muted,#666);line-height:1.6}
.ipx-muted{opacity:.55;pointer-events:none}
.ipx select.form-input,.ipx input.form-input{width:auto;min-width:120px}
@media (max-width:600px){.ipx select.form-input,.ipx input.form-input{width:100%}}`;
    document.head.appendChild(st);
  }

  async function mount(el, opts={}){
    S.el=el; S.worker=opts.worker||''; S.token=opts.token||''; S.toast=opts.toast||null;
    css();
    el.classList.add('ipx');
    el.innerHTML='<div class="s-note">Loading Inbox Pro…</div>';
    try{
      S.settings=await api('/inbox-pro/settings');
      const ag=await api('/inbox-pro/agents').catch(()=>({agents:[], teams:[]}));
      S.agents=ag.agents||[]; S.teams=ag.teams||[];
    }catch(err){ el.innerHTML=`<div class="card"><div class="s-note">Inbox Pro couldn't load: ${e(err.message)}</div></div>`; return; }
    render();
  }
  function render(){
    const st=S.settings;
    const chip=st.enabled?'<span class="ipx-chip ok">● On</span>':'<span class="ipx-chip">Off</span>';
    S.el.innerHTML=`<div class="ipx-tabs" role="tablist">${TABS.map(([k, l])=>`<button class="ipx-tab${S.tab===k?' on':''}" role="tab" aria-selected="${S.tab===k}" data-tab="${k}">${e(l)}</button>`).join('')}</div>
      <div id="ipxBody"></div>`;
    S.el.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{ S.tab=b.dataset.tab; render(); });
    const body=S.el.querySelector('#ipxBody');
    ({overview:renderOverview, assign:renderAssign, hours:renderHours, rules:renderRules, csat:renderCsat, reports:renderReports, audit:renderAudit})[S.tab](body, chip);
  }
  async function saveConfig(section, value, msg='Saved'){
    const d=await api('/inbox-pro/settings', {method:'PUT', body:JSON.stringify({config:{[section]:value}})});
    S.settings={...S.settings, config:d.config, enabled:d.enabled, direct:{...S.settings.direct, ...d.direct}};
    toast(msg);
    return d;
  }
  const card=(title, inner)=>`<div class="card" style="margin-bottom:14px"><div class="settings-section" style="margin-bottom:0"><div class="s-head">${title}</div>${inner}</div></div>`;
  const sw=(id, on, extra='')=>`<label class="ipx-switch"><input type="checkbox" id="${id}" ${on?'checked':''}${dis()} ${extra}><span></span></label>`;

  // ── Overview ──
  function directChip(d){
    const s=d?.status||'off';
    return s==='on'?'<span class="ipx-chip ok">● Connected — WhatsApp comes straight to Leadvyne</span>'
      :s==='pending'?'<span class="ipx-chip warn">Connecting…</span>'
      :s==='manual'?'<span class="ipx-chip warn">Needs one manual step</span>'
      :s==='error'?'<span class="ipx-chip bad">Not connected</span>':'<span class="ipx-chip">Through Chatwoot (classic)</span>';
  }
  function renderOverview(body, chip){
    const st=S.settings, d=st.direct||{}, c=st.config;
    const chans=st.channels||[];
    // One row per WhatsApp number: its own switch, status and (when Meta needs it) manual step.
    const chanRow=(ch, i)=>{
      const live=st.enabled&&c.wa_direct;
      const status=!live||!ch.want?'<span class="ipx-chip">Through Chatwoot</span>':directChip({status:ch.status});
      // Meta refused because the token's app is not subscribed to the business account: the fix is
      // in Meta Business Settings, not a URL, so show those steps instead of the callback URL box.
      const notSub=/not subscribed to its WhatsApp Business Account/i.test(ch.error||'');
      const manual=live&&ch.want&&ch.status==='manual'&&admin()&&notSub?`<div class="s-note" style="margin-top:8px"><b>Nothing to change in the Meta app's Callback URL.</b> The access token this number uses (the one in its Chatwoot inbox) is not allowed to manage this WhatsApp Business Account. To fix it:
        <ol style="margin:6px 0 0 18px;padding:0">
          <li>Open <b>business.facebook.com → Settings → Users → System users</b> and pick the system user whose token this number uses.</li>
          <li><b>Assign assets → WhatsApp accounts</b> → choose this number's account → turn on <b>Full control</b> (Manage WhatsApp account) → Save.</li>
          <li>Under <b>Apps</b> on the same page, check the Meta app is added to that system user.</li>
          <li>If you generate a new token, give it <code>whatsapp_business_management</code> and <code>whatsapp_business_messaging</code>, then paste it into the Chatwoot inbox (or Settings → Channels → Re-detect credentials).</li>
          <li>Press <b>↻ Connect</b>.</li>
        </ol>Until then every message keeps going to Chatwoot as before.</div>`
        :live&&ch.want&&ch.status==='manual'&&admin()?`<div class="s-note" style="margin-top:8px"><b>Press “↻ Connect” to try again</b> — Meta checks the Leadvyne link before switching ${e(ch.display_phone||ch.name)}, and a slow first check is the usual cause; Leadvyne also retries by itself every hour. <b>Don't change the Callback URL in Meta for Developers → WhatsApp → Configuration</b>: that is app-wide and would move every number (and Chatwoot) to this link. This number's link is set for it alone through Meta's API (<code>webhook_configuration.override_callback_uri</code> on the phone number id); if you set it that way yourself, press “I've set it”. Leadvyne also marks it connected when the first message arrives.</div>
        <div class="ipx-row"><span style="width:110px;font-size:12px">Callback URL</span><span class="ipx-mono" id="ipxHook${i}">${e(ch.hook_url)}</span><button class="ipx-btn" data-copy="ipxHook${i}">Copy</button></div>
        <div class="ipx-row"><span style="width:110px;font-size:12px">Verify token</span><span class="ipx-mono" id="ipxVt${i}">${e(ch.verify_token)}</span><button class="ipx-btn" data-copy="ipxVt${i}">Copy</button></div>
        <div class="ipx-row"><button class="save-btn" data-confirm="${e(ch.inbox_id)}">I've set it</button></div>`:'';
      return `<div class="ipx-rule"><div class="ipx-row" style="justify-content:space-between">
          <div><b>${e(ch.name||'WhatsApp')}</b> <span class="ipx-chip">${e(ch.display_phone||'')}</span>${ch.listed===false?' <span class="ipx-note">(removed from Chatwoot)</span>':''}</div>
          <label class="ipx-switch" title="Handle this number directly in Leadvyne"><input type="checkbox" data-chan="${e(ch.inbox_id)}" ${ch.want?'checked':''}${dis()}${!live?' disabled':''}><span></span></label></div>
        <div class="ipx-row">${status}${live&&ch.want&&admin()&&ch.status!=='on'?`<button class="ipx-btn" data-reconnect="${e(ch.inbox_id)}">↻ Connect</button>`:''}${live&&ch.want&&admin()&&ch.status==='on'?`<button class="ipx-btn" data-reconnect="${e(ch.inbox_id)}">↻ Reconnect</button>`:''}</div>
        ${live&&ch.want&&ch.error?`<div class="ipx-note" style="color:var(--warn,#9A5B12)">${e(ch.error)}</div>`:''}${manual}</div>`;
    };
    body.innerHTML=card(`📥 Inbox Pro ${chip}`, `
      <div class="s-note">Makes Leadvyne your main inbox: WhatsApp messages arrive here directly and replies go straight to WhatsApp — no Chatwoot in between, so replies are faster and keep working if Chatwoot is slow. Chatwoot stays connected for Instagram and other channels. Adds auto-assignment, teams, availability, business hours, automation rules, satisfaction surveys, push alerts, an activity log and reports.</div>
      <div class="ipx-row">${sw('ipxOn', st.enabled)}<label for="ipxOn"><b>${st.enabled?'Inbox Pro is on':'Turn on Inbox Pro'}</b></label></div>
      <div class="ipx-note">Turning it off goes back to exactly how it works today — WhatsApp is pointed back at Chatwoot. Your teams, rules and reports are kept for next time.</div>
      ${admin()?'':'<div class="s-note" style="margin-top:8px">Only the account owner or an admin can change these settings.</div>'}`)+
      card('💬 Direct WhatsApp', `
      <div class="ipx-row">${sw('ipxDirect', c.wa_direct)}<label for="ipxDirect">Send and receive WhatsApp directly through Leadvyne</label></div>
      <div class="ipx-note">Choose the numbers below. A number switched off stays on Chatwoot exactly as today. Off here = Inbox Pro features on top of the classic Chatwoot route for every number.</div>
      ${chans.map(chanRow).join('')||'<div class="s-note">No WhatsApp number found — connect one in Settings → Channels.</div>'}
      ${st.enabled&&c.wa_direct&&admin()&&chans.length>1?'<div class="ipx-row"><button class="ipx-btn" id="ipxReconnect">↻ Reconnect all</button></div>':''}`)+
      (st.enabled&&admin()?'<div id="ipxHealth"></div><div id="ipxRecent"></div>':'')+
      card('🔔 Alerts', `
      <div class="s-note">Push alerts reach this phone or computer even when Leadvyne is closed (Android app and Chrome, Edge, Firefox, Safari 16.4+).</div>
      <div class="ipx-row"><button class="save-btn" id="ipxPush">Enable alerts on this device</button><button class="ipx-btn" id="ipxPushTest">Send a test</button></div>
      <div class="ipx-row"><label for="ipxInbound">Alert for new customer messages</label>
        <select class="form-input" id="ipxInbound"${dis()}>${[['assigned','Chats assigned to me, once a person is handling them'],['all','Every customer message'],['off','Off (assignments and mentions only)']].map(([v, l])=>`<option value="${v}"${c.notify.inbound===v?' selected':''}>${e(l)}</option>`).join('')}</select></div>`);
    const on=body.querySelector('#ipxOn');
    if(on) on.onchange=async()=>{
      const want=on.checked;
      if(!want&&!confirm('Turn off Inbox Pro?\n\nWhatsApp goes back through Chatwoot, as before. Settings are kept.')){ on.checked=true; return; }
      on.disabled=true;
      try{
        const r=await api('/inbox-pro/settings', {method:'PUT', body:JSON.stringify({enabled:want})});
        S.settings={...S.settings, enabled:r.enabled, config:r.config, direct:{...S.settings.direct, ...r.direct}};
        S.settings=await api('/inbox-pro/settings');
        S.health=r.health||null;
        const n=(S.settings.channels||[]).filter(x=>x.want&&x.status==='on').length;
        toast(want?(n?`Inbox Pro is on — ${n} WhatsApp number${n===1?'':'s'} now come${n===1?'s':''} straight to Leadvyne`:'Inbox Pro is on'):'Inbox Pro is off — every number is back on Chatwoot');
      }catch(err){ toast(err.message, 'error'); }
      render();
    };
    const dir=body.querySelector('#ipxDirect');
    if(dir) dir.onchange=async()=>{
      dir.disabled=true;
      try{ await saveConfig('wa_direct', dir.checked, dir.checked?'Direct WhatsApp on':'Direct WhatsApp off — back through Chatwoot'); S.settings=await api('/inbox-pro/settings'); }catch(err){ toast(err.message, 'error'); }
      render();
    };
    const rc=body.querySelector('#ipxReconnect');
    if(rc) rc.onclick=async()=>{ rc.disabled=true; try{ await api('/inbox-pro/settings', {method:'PUT', body:JSON.stringify({reconnect:true})}); S.settings=await api('/inbox-pro/settings'); toast('Checked'); }catch(err){ toast(err.message, 'error'); } render(); };
    body.querySelectorAll('[data-confirm]').forEach(b=>b.onclick=async()=>{ try{ await api('/inbox-pro/direct/confirm', {method:'POST', body:JSON.stringify({inbox_id:b.dataset.confirm})}); S.settings=await api('/inbox-pro/settings'); toast('Marked as connected'); }catch(err){ toast(err.message, 'error'); } render(); });
    body.querySelectorAll('[data-reconnect]').forEach(b=>b.onclick=async()=>{
      b.disabled=true; b.textContent='Connecting…';
      try{ const r=await api('/inbox-pro/settings', {method:'PUT', body:JSON.stringify({reconnect_inbox:b.dataset.reconnect})}); S.health=r.health||null; S.settings=await api('/inbox-pro/settings');
        const ch=(S.settings.channels||[]).find(x=>x.inbox_id===b.dataset.reconnect); toast(ch?.status==='on'?`${ch.display_phone||ch.name} now comes straight to Leadvyne`:'Checked — see the number for details'); }
      catch(err){ toast(err.message, 'error'); }
      render();
    });
    body.querySelectorAll('[data-chan]').forEach(i=>i.onchange=async()=>{
      const on=i.checked, ch=(S.settings.channels||[]).find(x=>x.inbox_id===i.dataset.chan);
      if(!on&&!confirm(`Give ${ch?.display_phone||ch?.name||'this number'} back to Chatwoot?\n\nIts messages go through Chatwoot again, as before.`)){ i.checked=true; return; }
      i.disabled=true;
      try{ const r=await api('/inbox-pro/settings', {method:'PUT', body:JSON.stringify({channels:{[i.dataset.chan]:on}})}); S.health=r.health||null; S.settings=await api('/inbox-pro/settings');
        const now=(S.settings.channels||[]).find(x=>x.inbox_id===i.dataset.chan);
        toast(on?(now?.status==='on'?`${now.display_phone||now.name} now comes straight to Leadvyne`:'Switched on — see the number for details'):`${ch?.display_phone||ch?.name} is back on Chatwoot`); }
      catch(err){ toast(err.message, 'error'); }
      render();
    });
    body.querySelectorAll('[data-copy]').forEach(b=>b.onclick=()=>{ const t=document.getElementById(b.dataset.copy)?.textContent||''; navigator.clipboard?.writeText(t).then(()=>toast('Copied')); });
    const hb=body.querySelector('#ipxHealth');
    if(hb) renderHealth(hb);
    const rb=body.querySelector('#ipxRecent');
    if(rb&&(S.settings.channels||[]).some(x=>x.want&&x.status!=='off')) renderRecent(rb);
    const inb=body.querySelector('#ipxInbound');
    if(inb) inb.onchange=()=>saveConfig('notify', {...S.settings.config.notify, inbound:inb.value}).catch(err=>toast(err.message, 'error'));
    body.querySelector('#ipxPush').onclick=()=>InboxProPush.enable(S.worker, S.token).then(ok=>toast(ok?'Alerts are on for this device':'Alerts were not allowed in this browser', ok?'ok':'error'));
    body.querySelector('#ipxPushTest').onclick=()=>api('/inbox-pro/push/test', {method:'POST', body:'{}'}).then(d=>toast(d.sent?'Test sent':'No device of yours has alerts on yet — press “Enable alerts” first')).catch(err=>toast(err.message, 'error'));
  }

  // Readiness: every secret, credential and webhook the direct route needs, checked live by the
  // worker (and repaired where it can: webhook pointed back, app subscribed, token re-read).
  async function renderHealth(box, {repair=false}={}){
    const icon={ok:'✅', warn:'⚠️', error:'❌'};
    const paint=h=>{
      const head=h.level==='ok'?'<span class="ipx-chip ok">All set</span>':h.level==='warn'?'<span class="ipx-chip warn">Working — a few things to improve</span>':'<span class="ipx-chip bad">Needs attention</span>';
      box.innerHTML=card(`🩺 Readiness ${head}`, `<div class="s-note">Checked ${e(new Date(h.at).toLocaleString())}. Leadvyne re-checks every hour and fixes what it can by itself; the account owner gets an alert if something needs a person.</div>
        <div class="ipx-scroll"><table class="ipx-table">${h.checks.map(x=>`<tr><td style="width:26px">${icon[x.level]||''}</td><td><b>${e(x.label)}</b><div class="ipx-note">${e(x.detail)}</div>${x.fix&&x.level!=='ok'?`<div class="ipx-note" style="color:var(--warn,#9A5B12)">${e(x.fix)}</div>`:''}</td></tr>`).join('')}</table></div>
        <div class="ipx-row"><button class="ipx-btn" id="ipxHealthRun">↻ Re-check &amp; repair</button></div>`);
      box.querySelector('#ipxHealthRun').onclick=()=>renderHealth(box, {repair:true});
    };
    if(S.health&&!repair){ paint(S.health); S.health=null; return; }
    box.innerHTML=card('🩺 Readiness', `<div class="s-note">${repair?'Checking and repairing':'Checking'} WhatsApp token, webhook, app subscription and server secrets…</div>`);
    try{ paint(await api('/inbox-pro/health', repair?{method:'POST', body:JSON.stringify({repair:true})}:{})); if(repair){ S.settings=await api('/inbox-pro/settings'); } }
    catch(err){ box.innerHTML=card('🩺 Readiness', `<div class="s-note">Could not check: ${e(err.message)}</div>`); }
  }

  // Recent direct WhatsApp messages: is each one in the Chats thread, and where did the reply time go.
  async function renderRecent(box, {sync=false, phone=''}={}){
    const paint=d=>{
      const msgs=d.messages||[];
      const missing=msgs.filter(m=>!m.in_chats).length;
      const head=!msgs.length?'':missing?`<span class="ipx-chip warn">${missing} not in Chats</span>`:'<span class="ipx-chip ok">All in Chats</span>';
      const st=d.stats;
      const done=st?`<div class="s-note" style="margin-top:6px"><b>Checked ${st.checked} message${st.checked===1?'':'s'}${phone?` with ${e(phone)}`:''}: ${st.added} added to Chats, ${st.already} already there${st.no_lead?`, ${st.no_lead} with no lead for that number`:''}${st.failed?`, ${st.failed} could not be written`:''}.</b></div>`:'';
      const notFound=phone&&d.phone_found===false?`<div class="s-note" style="margin-top:6px"><b>No direct WhatsApp chat with ${e(phone)}.</b> Check the number (with country code), or the chat may have come through Chatwoot.</div>`:'';
      box.innerHTML=card(`🧾 Recent direct messages ${head}`, `<div class="s-note">The last messages on your Leadvyne-direct numbers${phone?` with <b>${e(phone)}</b>`:''}. ✅ = in that lead's Chats thread. Each customer message shows how long the first reply took and where the time went.${d.burst_wait_s?` The bot waits up to ${d.burst_wait_s} s for the customer to finish typing before it answers.`:''}</div>${done}${notFound}
        ${msgs.length?`<div class="ipx-scroll"><table class="ipx-table">${msgs.map(m=>`<tr>
          <td style="width:26px">${m.in_chats?'✅':m.check_error?'❌':'⚠️'}</td>
          <td style="white-space:nowrap">${e(new Date(m.at).toLocaleString([], {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}))}<div class="ipx-note">${m.dir==='in'?'👤 '+e(m.name||m.phone):'🤖 Reply'}</div></td>
          <td>${e(m.content)}${m.timing?`<div class="ipx-note">⏱ ${e(m.timing)}</div>`:''}${m.check_error?`<div class="ipx-note" style="color:var(--warn,#9A5B12)">${e(m.check_error)}</div>`:''}${m.error?`<div class="ipx-note" style="color:var(--warn,#9A5B12)">WhatsApp: ${e(m.error)}</div>`:''}${m.lead_id?`<div class="ipx-note">Lead #${e(m.lead_id)}</div>`:''}</td></tr>`).join('')}</table></div>`:(notFound?'':'<div class="s-note">No direct messages yet.</div>')}
        <div class="ipx-row"><button class="ipx-btn" id="ipxRecentRun">↻ Refresh</button><button class="save-btn" id="ipxRecentSync" title="Checks the last 300 direct messages (or every message with the number below) and adds any missing text, photo or file to Chats">Add missing to Chats</button></div>
        <div class="ipx-row"><label for="ipxRecentPhone">Restore one customer's chat</label><input class="form-input" id="ipxRecentPhone" inputmode="tel" placeholder="Customer's WhatsApp number, e.g. 971501234567" value="${e(phone)}" style="max-width:260px"><button class="ipx-btn" id="ipxRecentPhoneGo">Show &amp; restore</button></div>`);
      box.querySelector('#ipxRecentRun').onclick=()=>renderRecent(box, {phone:''});
      box.querySelector('#ipxRecentSync').onclick=()=>renderRecent(box, {sync:true, phone:box.querySelector('#ipxRecentPhone').value.replace(/\D/g,'')});
      const go=()=>{ const p=box.querySelector('#ipxRecentPhone').value.replace(/\D/g,''); if(p.length<6) return toast('Enter the customer\'s WhatsApp number with country code', 'error'); renderRecent(box, {sync:true, phone:p}); };
      box.querySelector('#ipxRecentPhoneGo').onclick=go;
      box.querySelector('#ipxRecentPhone').onkeydown=ev=>{ if(ev.key==='Enter') go(); };
    };
    box.innerHTML=card('🧾 Recent direct messages', `<div class="s-note">${sync?`Checking ${phone?`every message with ${e(phone)}`:'the last 300 direct messages'} and adding what's missing to Chats…`:'Loading…'}</div>`);
    try{ paint(await api('/inbox-pro/direct/recent'+(sync?'':(phone?`?phone=${encodeURIComponent(phone)}`:'')), sync?{method:'POST', body:JSON.stringify({phone})}:{})); }
    catch(err){ box.innerHTML=card('🧾 Recent direct messages', `<div class="s-note">Could not load: ${e(err.message)}</div>`); }
  }

  // ── Assignment & Teams ──
  function renderAssign(body){
    const a=S.settings.config.auto_assign;
    const statusDot=s=>`<span class="ipx-dot ${e(s)}"></span>`;
    body.innerHTML=card('⚡ Auto-assignment', `
      <div class="s-note">New chats go to the least busy teammate who is online, taking turns when it's a tie. Chats already given to someone by Team &amp; Routing are left as they are.</div>
      <div class="ipx-row">${sw('ipxAa', a.on)}<label for="ipxAa">Assign chats automatically</label></div>
      <div class="ipx-row"><label>When</label><select class="form-input" id="ipxAaWhen"${dis()}>
        <option value="handover"${a.when==='handover'?' selected':''}>Only when a person is needed (bot handed over, or the bot is off)</option>
        <option value="always"${a.when==='always'?' selected':''}>Every new chat, even while the bot answers</option></select></div>
      <div class="ipx-row"><label>Team</label><select class="form-input" id="ipxAaTeam"${dis()}><option value="0">Everyone</option>${S.teams.map(t=>`<option value="${t.id}"${a.team_id===t.id?' selected':''}>${e(t.name)}</option>`).join('')}</select>
        <label>Max open chats each</label><input class="form-input" id="ipxAaMax" type="number" min="0" max="500" value="${a.max_open||0}" style="width:90px"${dis()}><span class="ipx-note">0 = no limit</span></div>
      <div class="ipx-row">${sw('ipxAaOnline', a.only_online)}<label for="ipxAaOnline">Only teammates who are online (otherwise anyone not marked Busy)</label></div>
      ${admin()?'<div class="ipx-row"><button class="save-btn" id="ipxAaSave">Save</button></div>':''}`)+
      card('🟢 Team availability', `<div class="s-note">Each teammate sets Online / Busy / Offline at the top of Chats. Online means the Chats page is open; after 3 minutes away they show as offline.</div>
      <div class="ipx-scroll"><table class="ipx-table"><tr><th>Teammate</th><th>Status</th><th>Open chats</th></tr>
      ${S.agents.map(x=>`<tr><td>${e(x.name)}<div class="ipx-note">${e(x.email)}</div></td><td>${statusDot(x.status)} ${e(x.status)}</td><td>${x.open||0}</td></tr>`).join('')||'<tr><td colspan="3">No teammates yet — add them in Team &amp; Routing.</td></tr>'}</table></div>`)+
      card('👥 Teams', `<div class="s-note">Group teammates (Sales, Visa desk, Support…). Auto-assignment and automation rules can send chats to a team.</div>
      <div id="ipxTeams">${S.teams.map(t=>teamRow(t)).join('')||'<div class="ipx-note">No teams yet.</div>'}</div>
      ${admin()?`<div class="ipx-rule"><div class="ipx-row"><input class="form-input" id="ipxTeamName" placeholder="New team name" maxlength="60"></div>
        <div class="ipx-row">${S.agents.map(x=>`<label><input type="checkbox" class="ipxTeamNew" value="${e(x.email)}"> ${e(x.name)}</label>`).join('')}</div>
        <button class="save-btn" id="ipxTeamAdd">Add team</button></div>`:''}`);
    const save=body.querySelector('#ipxAaSave');
    if(save) save.onclick=()=>saveConfig('auto_assign', {on:body.querySelector('#ipxAa').checked, when:body.querySelector('#ipxAaWhen').value, team_id:Number(body.querySelector('#ipxAaTeam').value)||0,
      max_open:Number(body.querySelector('#ipxAaMax').value)||0, only_online:body.querySelector('#ipxAaOnline').checked}).catch(err=>toast(err.message, 'error'));
    const add=body.querySelector('#ipxTeamAdd');
    if(add) add.onclick=async()=>{
      const name=body.querySelector('#ipxTeamName').value.trim();
      if(!name) return toast('Give the team a name', 'error');
      try{ const d=await api('/inbox-pro/teams', {method:'POST', body:JSON.stringify({name, members:[...body.querySelectorAll('.ipxTeamNew:checked')].map(x=>x.value)})}); S.teams=d.teams; toast('Team added'); render(); }catch(err){ toast(err.message, 'error'); }
    };
    body.querySelectorAll('[data-team-save]').forEach(b=>b.onclick=async()=>{
      const id=Number(b.dataset.teamSave), box=body.querySelector(`[data-team="${id}"]`);
      try{ const d=await api('/inbox-pro/teams', {method:'POST', body:JSON.stringify({id, name:box.querySelector('.ipxTName').value, members:[...box.querySelectorAll('.ipxTm:checked')].map(x=>x.value)})}); S.teams=d.teams; toast('Team saved'); render(); }catch(err){ toast(err.message, 'error'); }
    });
    body.querySelectorAll('[data-team-del]').forEach(b=>b.onclick=async()=>{
      if(!confirm('Delete this team?')) return;
      try{ const d=await api('/inbox-pro/teams/delete', {method:'POST', body:JSON.stringify({id:Number(b.dataset.teamDel)})}); S.teams=d.teams; render(); }catch(err){ toast(err.message, 'error'); }
    });
  }
  function teamRow(t){
    return `<div class="ipx-rule" data-team="${t.id}"><div class="ipx-row"><input class="form-input ipxTName" value="${e(t.name)}"${dis()}>
      <span class="ipx-note">${t.members.length} member${t.members.length===1?'':'s'}</span></div>
      <div class="ipx-row">${S.agents.map(x=>`<label><input type="checkbox" class="ipxTm" value="${e(x.email)}"${t.members.includes(x.email)?' checked':''}${dis()}> ${e(x.name)}</label>`).join('')}</div>
      ${admin()?`<div class="ipx-row"><button class="ipx-btn" data-team-save="${t.id}">Save</button><button class="ipx-btn danger" data-team-del="${t.id}">Delete</button></div>`:''}</div>`;
  }

  // ── Business hours ──
  function renderHours(body){
    const h=S.settings.config.hours;
    const tzList=TZS.includes(h.tz)?TZS:[h.tz, ...TZS];
    body.innerHTML=card('🕘 Business hours', `
      <div class="s-note">Used by the away reply, automation rules (“Business hours is open / closed”) and reports. Write each day as <code>09:00-18:00</code>; add a second range with a comma (<code>09:00-13:00,14:00-18:00</code>); leave empty for closed.</div>
      <div class="ipx-row">${sw('ipxHOn', h.on)}<label for="ipxHOn">Use business hours</label>
        <label>Time zone</label><select class="form-input" id="ipxTz"${dis()}>${tzList.map(z=>`<option${z===h.tz?' selected':''}>${e(z)}</option>`).join('')}</select></div>
      ${DAYS.map(([k, l])=>`<div class="ipx-row"><span style="width:100px;font-size:13px">${l}</span><input class="form-input ipxDay" data-day="${k}" value="${e(h.days[k]||'')}" placeholder="Closed" style="max-width:240px"${dis()}></div>`).join('')}`)+
      card('🌙 Away reply', `
      <div class="s-note">Sent outside business hours — only when no bot is answering the chat (the bot is off, or a person has taken over), at most once per chat in the window you choose.</div>
      <div class="ipx-row">${sw('ipxAway', h.away_on)}<label for="ipxAway">Send an away reply</label>
        <label>At most once every</label><input class="form-input" id="ipxAwayH" type="number" min="1" max="168" value="${h.away_every_h}" style="width:80px"${dis()}><span class="ipx-note">hours per chat</span></div>
      <textarea class="form-input" id="ipxAwayMsg" maxlength="900"${dis()}>${e(h.away_message)}</textarea>
      ${admin()?'<div class="ipx-row"><button class="save-btn" id="ipxHSave">Save</button></div>':''}`);
    const save=body.querySelector('#ipxHSave');
    if(save) save.onclick=()=>{
      const days={}; body.querySelectorAll('.ipxDay').forEach(i=>{ days[i.dataset.day]=i.value.trim(); });
      saveConfig('hours', {on:body.querySelector('#ipxHOn').checked, tz:body.querySelector('#ipxTz').value, days, away_on:body.querySelector('#ipxAway').checked,
        away_message:body.querySelector('#ipxAwayMsg').value, away_every_h:Number(body.querySelector('#ipxAwayH').value)||12}).then(()=>render()).catch(err=>toast(err.message, 'error'));
    };
  }

  // ── Automation ──
  async function renderRules(body){
    body.innerHTML='<div class="s-note">Loading rules…</div>';
    try{ S.rules=(await api('/inbox-pro/rules')).rules||[]; }catch(err){ body.innerHTML=`<div class="s-note">${e(err.message)}</div>`; return; }
    body.innerHTML=card('⚙️ Automation rules', `
      <div class="s-note">Run on every customer message (or only a brand-new chat), top to bottom. Each rule's actions use the same Chats actions your team uses, so labels, assignment and priority show up everywhere — the Leads tab, the chat timeline and reports.</div>
      <div id="ipxRules">${S.rules.map(r=>ruleCard(r)).join('')||'<div class="ipx-note">No rules yet.</div>'}</div>
      ${admin()?'<button class="save-btn" id="ipxRuleNew">+ New rule</button>':''}`);
    const nw=body.querySelector('#ipxRuleNew');
    if(nw) nw.onclick=()=>{ const box=body.querySelector('#ipxRules'); if(box.querySelector('.ipx-note')) box.innerHTML=''; box.insertAdjacentHTML('beforeend', ruleEditor({name:'', event:'message', match:'all', enabled:true, conditions:[{field:'text', op:'contains', value:''}], actions:[{type:'label', value:''}]})); wireEditors(body); };
    body.querySelectorAll('[data-rule-edit]').forEach(b=>b.onclick=()=>{ const r=S.rules.find(x=>x.id===Number(b.dataset.ruleEdit)); b.closest('.ipx-rule').outerHTML=ruleEditor(r); wireEditors(body); });
    body.querySelectorAll('[data-rule-del]').forEach(b=>b.onclick=async()=>{ if(!confirm('Delete this rule?')) return; try{ await api('/inbox-pro/rules/delete', {method:'POST', body:JSON.stringify({id:Number(b.dataset.ruleDel)})}); renderRules(body); }catch(err){ toast(err.message, 'error'); } });
    body.querySelectorAll('[data-rule-toggle]').forEach(i=>i.onchange=async()=>{ const r=S.rules.find(x=>x.id===Number(i.dataset.ruleToggle)); try{ await api('/inbox-pro/rules', {method:'POST', body:JSON.stringify({...r, enabled:i.checked})}); toast(i.checked?'Rule on':'Rule off'); }catch(err){ toast(err.message, 'error'); i.checked=!i.checked; } });
  }
  function describeAction(a){
    const v=a.type==='assign'?(S.agents.find(x=>x.email===a.value)?.name||a.value):a.type==='team'?(S.teams.find(t=>String(t.id)===String(a.value))?.name||'team'):a.type==='priority'?PRIORITY[Number(a.value)||0]:a.value;
    return `${ACTION_LABEL[a.type]||a.type}${v&&!['resolve','pending','human'].includes(a.type)?`: “${e(String(v).slice(0,60))}”`:''}`;
  }
  function ruleCard(r){
    const when=r.event==='new_conversation'?'a new chat starts':'a customer sends a message';
    const conds=(r.conditions||[]).map(c=>`${FIELD_LABEL[c.field]||c.field} ${OP_LABEL[c.op]||c.op}${['empty','not_empty'].includes(c.op)?'':` “${e(c.value)}”`}`).join(r.match==='any'?' <b>or</b> ':' <b>and</b> ');
    return `<div class="ipx-rule"><div class="ipx-row" style="justify-content:space-between"><b>${e(r.name)}</b><span>${sw('', r.enabled, `data-rule-toggle="${r.id}"`)}</span></div>
      <div class="ipx-note">When ${when}${conds?` and ${conds}`:''} → ${(r.actions||[]).map(describeAction).join(', ')}</div>
      <div class="ipx-note">Ran ${r.runs||0} time${r.runs===1?'':'s'}${r.last_run_at?` · last ${new Date(r.last_run_at).toLocaleString()}`:''}</div>
      ${admin()?`<div class="ipx-row"><button class="ipx-btn" data-rule-edit="${r.id}">Edit</button><button class="ipx-btn danger" data-rule-del="${r.id}">Delete</button></div>`:''}</div>`;
  }
  function condRow(c){
    return `<div class="ipx-row ipxCond"><select class="form-input ipxCf">${Object.entries(FIELD_LABEL).map(([k, l])=>`<option value="${k}"${c.field===k?' selected':''}>${l}</option>`).join('')}</select>
      <select class="form-input ipxCo">${Object.entries(OP_LABEL).map(([k, l])=>`<option value="${k}"${c.op===k?' selected':''}>${l}</option>`).join('')}</select>
      <input class="form-input ipxCv" value="${e(c.value)}" placeholder="${c.field==='hours'?'open or closed':c.field==='handover'?'bot or human':'comma-separated values'}" style="flex:1"><button class="ipx-btn ipxDel" type="button">✕</button></div>`;
  }
  function actionValue(a){
    if(a.type==='assign') return `<select class="form-input ipxAv">${S.agents.map(x=>`<option value="${e(x.email)}"${a.value===x.email?' selected':''}>${e(x.name)}</option>`).join('')}</select>`;
    if(a.type==='team') return `<select class="form-input ipxAv">${S.teams.map(t=>`<option value="${t.id}"${String(a.value)===String(t.id)?' selected':''}>${e(t.name)}</option>`).join('')||'<option value="">Create a team first</option>'}</select>`;
    if(a.type==='priority') return `<select class="form-input ipxAv">${PRIORITY.map((p, i)=>`<option value="${i}"${Number(a.value)===i?' selected':''}>${p}</option>`).join('')}</select>`;
    if(['resolve','pending','human'].includes(a.type)) return '<input type="hidden" class="ipxAv" value="">';
    return `<input class="form-input ipxAv" value="${e(a.value)}" placeholder="${a.type==='label'?'Label name(s)':a.type==='reply'?'Message to send':'Note text'}" style="flex:1">`;
  }
  function actRow(a){ return `<div class="ipx-row ipxAct"><select class="form-input ipxAt">${Object.entries(ACTION_LABEL).map(([k, l])=>`<option value="${k}"${a.type===k?' selected':''}>${l}</option>`).join('')}</select>${actionValue(a)}<button class="ipx-btn ipxDel" type="button">✕</button></div>`; }
  function ruleEditor(r){
    return `<div class="ipx-rule ipxEditor" data-id="${r.id||''}">
      <div class="ipx-row"><input class="form-input ipxRn" value="${e(r.name)}" placeholder="Rule name, e.g. Refund requests" maxlength="80" style="flex:1"></div>
      <div class="ipx-row"><label>When</label><select class="form-input ipxRe"><option value="message"${r.event!=='new_conversation'?' selected':''}>A customer sends a message</option><option value="new_conversation"${r.event==='new_conversation'?' selected':''}>A brand-new chat starts</option></select>
        <label>and</label><select class="form-input ipxRm"><option value="all"${r.match!=='any'?' selected':''}>all conditions match</option><option value="any"${r.match==='any'?' selected':''}>any condition matches</option></select></div>
      <div class="ipxConds">${(r.conditions||[]).map(condRow).join('')}</div><button class="ipx-btn ipxAddCond" type="button">+ Condition</button>
      <div class="s-head" style="margin-top:12px;font-size:13px">Then</div>
      <div class="ipxActs">${(r.actions||[]).map(actRow).join('')}</div><button class="ipx-btn ipxAddAct" type="button">+ Action</button>
      <div class="ipx-row" style="margin-top:12px"><button class="save-btn ipxRuleSave" type="button">Save rule</button><button class="ipx-btn ipxRuleCancel" type="button">Cancel</button></div></div>`;
  }
  function wireEditors(body){
    body.querySelectorAll('.ipxEditor').forEach(ed=>{
      if(ed.dataset.wired) return; ed.dataset.wired='1';
      ed.addEventListener('click', ev=>{
        const t=ev.target;
        if(t.classList.contains('ipxDel')) t.closest('.ipx-row').remove();
        else if(t.classList.contains('ipxAddCond')) ed.querySelector('.ipxConds').insertAdjacentHTML('beforeend', condRow({field:'text', op:'contains', value:''}));
        else if(t.classList.contains('ipxAddAct')) ed.querySelector('.ipxActs').insertAdjacentHTML('beforeend', actRow({type:'label', value:''}));
        else if(t.classList.contains('ipxRuleCancel')) renderRules(body);
        else if(t.classList.contains('ipxRuleSave')) saveRule(ed, body);
      });
      ed.addEventListener('change', ev=>{ if(ev.target.classList.contains('ipxAt')){ const row=ev.target.closest('.ipxAct'); row.outerHTML=actRow({type:ev.target.value, value:''}); } });
    });
  }
  async function saveRule(ed, body){
    const rule={id:Number(ed.dataset.id)||undefined, name:ed.querySelector('.ipxRn').value.trim()||'Rule', event:ed.querySelector('.ipxRe').value, match:ed.querySelector('.ipxRm').value, enabled:true,
      conditions:[...ed.querySelectorAll('.ipxCond')].map(r=>({field:r.querySelector('.ipxCf').value, op:r.querySelector('.ipxCo').value, value:r.querySelector('.ipxCv').value})),
      actions:[...ed.querySelectorAll('.ipxAct')].map(r=>({type:r.querySelector('.ipxAt').value, value:r.querySelector('.ipxAv')?.value||''}))};
    const old=S.rules.find(x=>x.id===rule.id); if(old) rule.enabled=old.enabled;
    try{ await api('/inbox-pro/rules', {method:'POST', body:JSON.stringify(rule)}); toast('Rule saved'); renderRules(body); }catch(err){ toast(err.message, 'error'); }
  }

  // ── Satisfaction ──
  async function renderCsat(body){
    const c=S.settings.config.csat;
    body.innerHTML=card('⭐ Customer satisfaction (CSAT)', `
      <div class="s-note">When a teammate resolves a WhatsApp chat (within the 24-hour window), the customer gets three buttons — 😀 Great · 🙂 Okay · 🙁 Poor. Their tap is recorded against the teammate who handled the chat; the bot doesn't reply to it. Asked at most once a day per chat; resolves made by automation don't ask.</div>
      <div class="ipx-row">${sw('ipxCsOn', c.on)}<label for="ipxCsOn">Ask for a rating when a chat is resolved</label></div>
      <label class="ipx-note">Question</label><textarea class="form-input" id="ipxCsMsg" maxlength="500"${dis()}>${e(c.message)}</textarea>
      <label class="ipx-note">Thank-you reply</label><input class="form-input" id="ipxCsThanks" maxlength="300" value="${e(c.thanks)}"${dis()}>
      ${admin()?'<div class="ipx-row"><button class="save-btn" id="ipxCsSave">Save</button></div>':''}
      <div id="ipxCsStats" class="ipx-note" style="margin-top:10px"></div>`);
    const save=body.querySelector('#ipxCsSave');
    if(save) save.onclick=()=>saveConfig('csat', {on:body.querySelector('#ipxCsOn').checked, message:body.querySelector('#ipxCsMsg').value, thanks:body.querySelector('#ipxCsThanks').value}).catch(err=>toast(err.message, 'error'));
    try{
      const r=await api('/inbox-pro/reports?days=30');
      const box=body.querySelector('#ipxCsStats');
      if(box) box.innerHTML=r.totals.csat_count?`Last 30 days: <b>${r.totals.csat_avg} / 5</b> from ${r.totals.csat_count} rating${r.totals.csat_count===1?'':'s'} (${r.totals.csat_asked} asked).`:'No ratings in the last 30 days yet.';
    }catch(_){ }
  }

  // ── Reports ──
  async function renderReports(body){
    body.innerHTML=`<div class="ipx-row">${[[1,'Today'],[7,'7 days'],[30,'30 days'],[90,'90 days']].map(([d, l])=>`<button class="ipx-tab${S.reportDays===d?' on':''}" data-days="${d}">${l}</button>`).join('')}</div><div id="ipxRep" class="s-note">Loading…</div>`;
    body.querySelectorAll('[data-days]').forEach(b=>b.onclick=()=>{ S.reportDays=Number(b.dataset.days); renderReports(body); });
    let r;
    try{ r=await api(`/inbox-pro/reports?days=${S.reportDays}`); }catch(err){ body.querySelector('#ipxRep').textContent=err.message; return; }
    const t=r.totals;
    const kpi=(v, l)=>`<div class="ipx-kpi"><b>${v}</b><span>${l}</span></div>`;
    const max=Math.max(1, ...r.heatmap.flat());
    const dayN=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    body.querySelector('#ipxRep').outerHTML=card('📊 Inbox overview', `<div class="ipx-grid">
        ${kpi(t.new_chats, 'New chats')}${kpi(t.inbound, 'Customer messages')}${kpi(t.agent_replies, 'Team replies')}${kpi(t.bot_replies, 'Bot replies')}
        ${kpi(dur(t.first_response_avg_s), `Avg first response (median ${dur(t.first_response_median_s)})`)}${kpi(t.resolved, 'Resolved')}${kpi(dur(t.resolution_avg_s), 'Avg time to resolve')}
        ${kpi(t.csat_avg==null?'—':`${t.csat_avg}/5`, `CSAT (${t.csat_count} rating${t.csat_count===1?'':'s'})`)}${kpi(t.open_now, 'Open now')}${kpi(t.unassigned_now, 'Open & unassigned')}</div>
        <div class="ipx-note">First response counts a teammate's reply, not the bot's. Resolve times count from the customer's first message.</div>`)+
      card('🧑‍💼 Teammates', `<div class="ipx-scroll"><table class="ipx-table"><tr><th>Teammate</th><th>Replies</th><th>Chats</th><th>Avg first response</th><th>Resolved</th><th>CSAT</th><th>Open now</th></tr>
        ${r.agents.map(a=>`<tr><td>${e(a.name)}</td><td>${a.replies}</td><td>${a.chats}</td><td>${dur(a.first_response_avg_s)}</td><td>${a.resolved}</td><td>${a.csat_avg==null?'—':`${a.csat_avg} (${a.csat_count})`}</td><td>${a.open_now}</td></tr>`).join('')||'<tr><td colspan="7">No team replies in this period.</td></tr>'}</table></div>`)+
      card('🏷️ Labels on active chats', r.labels.length?`<div class="ipx-row">${r.labels.map(l=>`<span class="ipx-chip">${e(l.label)} · ${l.count}</span>`).join('')}</div>`:'<div class="ipx-note">No labels used.</div>')+
      card('🔥 When customers message', `<div class="ipx-scroll"><div class="ipx-heat"><div></div>${Array.from({length:24}, (_, h)=>`<div>${h%3?'':h}</div>`).join('')}
        ${r.heatmap.map((row, d)=>`<div>${dayN[d]}</div>${row.map(n=>`<div title="${n} message${n===1?'':'s'}" style="background:rgba(13,156,147,${n?0.12+0.88*n/max:0.04})"></div>`).join('')}`).join('')}</div></div>
        <div class="ipx-note">Business-hours time zone. Darker = more customer messages — useful for shift planning.</div>`);
  }

  // ── Activity ──
  async function renderAudit(body, _chip, more=false){
    if(!admin()){ body.innerHTML=card('🧾 Activity', '<div class="s-note">Only the account owner or an admin can see the activity log.</div>'); return; }
    if(!more){ S.audit=[]; S.auditMore=true; }
    try{
      const before=S.audit.length?S.audit[S.audit.length-1].id:0;
      const d=await api(`/inbox-pro/audit${before?`?before=${before}`:''}`);
      S.audit.push(...(d.items||[])); S.auditMore=(d.items||[]).length===100;
    }catch(err){ body.innerHTML=card('🧾 Activity', `<div class="s-note">${e(err.message)}</div>`); return; }
    body.innerHTML=card('🧾 Activity log', `<div class="s-note">Who changed what — settings, assignments, resolves, rules that ran, availability. Kept for every Inbox Pro account.</div>
      <div class="ipx-scroll"><table class="ipx-table"><tr><th>When</th><th>Who</th><th>What</th><th>Chat</th><th>Details</th></tr>
      ${S.audit.map(a=>`<tr><td>${e(new Date(a.at).toLocaleString())}</td><td>${e(a.actor||'—')}</td><td>${e(a.action)}</td><td>${a.lead_id?`#${a.lead_id}`:''}</td><td class="ipx-note">${e(a.detail||'')}</td></tr>`).join('')||'<tr><td colspan="5">Nothing yet.</td></tr>'}</table></div>
      ${S.auditMore?'<div class="ipx-row"><button class="ipx-btn" id="ipxAuditMore">Load more</button></div>':''}`);
    const m=body.querySelector('#ipxAuditMore'); if(m) m.onclick=()=>renderAudit(body, null, true);
  }

  window.InboxProUI={mount};
})();

/* Push alerts on this device (shared by Settings → Inbox Pro and Chats). The service worker (sw.js)
   shows the notification; the worker only sends an empty push, so no message text passes through
   the push service. */
(function(){
  const b64ToBytes=s=>{ const p='='.repeat((4-s.length%4)%4); const raw=atob((s+p).replace(/-/g,'+').replace(/_/g,'/')); return Uint8Array.from(raw, c=>c.charCodeAt(0)); };
  async function call(worker, token, path, body){
    const r=await fetch(worker+path, {method:body?'POST':'GET', headers:{'Authorization':'Bearer '+token, 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})});
    const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||'HTTP '+r.status); return d;
  }
  async function enable(worker, token){
    if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)) return false;
    const me=await call(worker, token, '/inbox-pro/me');
    if(!me.enabled||!me.vapid_key) return false;
    const perm=Notification.permission==='granted'?'granted':await Notification.requestPermission();
    if(perm!=='granted') return false;
    const reg=await navigator.serviceWorker.register('sw.js').catch(()=>null)||await navigator.serviceWorker.ready;
    let sub=await reg.pushManager.getSubscription();
    if(sub){
      const k=sub.options?.applicationServerKey;
      const same=k&&btoa(String.fromCharCode(...new Uint8Array(k))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')===me.vapid_key;
      if(!same){ await sub.unsubscribe().catch(()=>{}); sub=null; }
    }
    if(!sub) sub=await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:b64ToBytes(me.vapid_key)});
    await call(worker, token, '/inbox-pro/push/subscribe', {endpoint:sub.endpoint});
    try{ localStorage.setItem('lv_ip_push', '1'); }catch(_){ }
    return true;
  }
  // Re-registers quietly on later visits (subscriptions can rotate) once the agent has opted in.
  async function refresh(worker, token){
    try{ if(localStorage.getItem('lv_ip_push')==='1'&&Notification.permission==='granted') await enable(worker, token); }catch(_){ }
  }
  window.InboxProPush={enable, refresh};
})();
