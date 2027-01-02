// Follow-up V3 · Leads page controls — shared by the dashboard's Leads list/table (dashboard.html)
// and the phone app (m.html). Talks to cloudflare-worker/followup-v3.js:
//   GET  /followups/v3/leads            every lead's follow-up state (Follow-up column, filters)
//   POST /followups/v3/bulk             {action, lead_ids, until?, reason?, dry_run?} → done / skipped per lead
//   GET  /followups/v3/nba?bands=1      Critical / Warm bands for "Select all Critical" (Pro add-on)
//
//   FollowupBulk.configure({workerBase, token:()=>string, onApplied:(res)=>{}, setReminder:async(ids, iso)=>{},
//                           openSettings:()=>{}, leadName:(id)=>string})
//   FollowupBulk.load({force})          → Promise<boolean enabled>
//   FollowupBulk.pillHtml(leadId)       the row's status pill (a button that opens the lead's actions)
//   FollowupBulk.matches(leadId, f)     filter values from filterOptionsHtml()
//   FollowupBulk.menuHtml()             the bulk bar's "Follow-up…" menu
//   FollowupBulk.start(action, ids)     confirm dialog: dry run → counts + preview → apply → toast with Undo
(function(){
  'use strict';
  const esc=s=>String(s??'').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const cfg={workerBase:'', token:()=>'', onApplied:null, setReminder:null, openSettings:null, leadName:id=>'Lead '+id};
  let enabled=false, loadedAt=0, loading=null, byLead=new Map(), bands=null, stopReasons=['won', 'lost', 'not_interested', 'wrong_number', 'other'], maxIds=500;

  const ACTIONS={
    enroll:{title:'Start follow-ups', verb:'Start', past:'started', note:'Leads go into the Follow-up V3 sequence. The first message goes out on the next run (within 15 minutes), at an allowed hour.', undo:true},
    pause:{title:'Pause follow-ups', verb:'Pause', past:'paused', undo:true},
    resume:{title:'Resume follow-ups', verb:'Resume', past:'resumed', note:'Leads paused or stopped by your team go back into their sequence.', undo:true},
    stop:{title:'Stop follow-ups for good', verb:'Stop', past:'stopped', danger:true, note:'No more automatic follow-ups for these leads. You can resume them later.', undo:true},
    skip_next:{title:'Skip the next follow-up', verb:'Skip next for', past:'skipped', note:'Only the next step is skipped; the rest of the sequence carries on.', undo:true},
    send_now:{title:'Send the next follow-up now', verb:'Send now to', past:'queued to send now', danger:true, note:'Skips the waiting time for the next step. Quiet hours, the gap after the last message, the 24-hour WhatsApp window and the 30-day limit still apply. This can\'t be undone once it is sent.', undo:false},
    reminder:{title:'Set a follow-up reminder', verb:'Set reminder for', past:'given a reminder', note:'Sets the lead\'s Follow-up date (the ⏰ Follow-ups tab). Nothing is sent to the customer.', local:true},
  };
  const STOP_LABEL={won:'Won', lost:'Lost', not_interested:'Not interested', wrong_number:'Wrong number', other:'Other reason'};
  const PAUSES=[['24h', '24 hours', 24], ['3d', '3 days', 72], ['7d', '7 days', 168], ['date', 'Until a date', null], ['open', 'Until I resume', null]];

  function api(path, opts={}){
    return fetch(cfg.workerBase+'/followups/v3'+path, {...opts, headers:{Authorization:'Bearer '+cfg.token(), ...(opts.body?{'Content-Type':'application/json'}:{})}})
      .then(async r=>{ const d=await r.json().catch(()=>({})); if(!r.ok){ const e=new Error(d.error||('HTTP '+r.status)); e.code=d.code; throw e; } return d; });
  }

  // ── State ──
  async function load({force=false}={}){
    css();
    if(!cfg.workerBase || !cfg.token()) return false;
    if(!force && loadedAt && Date.now()-loadedAt<60000) return enabled;
    if(loading) return loading;
    loading=api('/leads').then(d=>{
      enabled=!!d.enabled;
      byLead=new Map((d.list||[]).map(r=>[Number(r.lead_id), r]));
      if(Array.isArray(d.stop_reasons) && d.stop_reasons.length) stopReasons=d.stop_reasons;
      if(d.max) maxIds=Number(d.max)||maxIds;
      loadedAt=Date.now();
      return enabled;
    }).catch(()=>{ enabled=false; return false; }).finally(()=>{ loading=null; });
    return loading;
  }
  async function loadBands(){
    if(bands) return bands;
    const d=await api('/nba?bands=1&limit=1').catch(()=>null);
    bands=d?.enabled&&d.bands?d.bands:{};
    return bands;
  }
  const state=id=>byLead.get(Number(id))||null;
  const isActive=id=>{ const s=state(id); return !!s && ['due', 'scheduled', 'waiting_template'].includes(s.status); };

  // ── Status pill ──
  function rel(iso){
    const t=Date.parse(iso||''); if(!t) return '';
    const d=t-Date.now();
    if(d<=60000) return 'now';
    const h=d/3600000;
    if(h<1) return 'in '+Math.round(d/60000)+' min';
    if(h<20) return new Date(t).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
    return new Date(t).toLocaleDateString([], {weekday:'short', day:'numeric', month:'short'})+' '+new Date(t).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  }
  const day=iso=>{ const t=Date.parse(iso||''); return t?new Date(t).toLocaleDateString([], {day:'numeric', month:'short'}):''; };
  function stepName(r){
    const n=Number(r.next_step);
    if(n>=1 && n<=5) return `Step ${n}/5`;
    if(n===6) return 'Re-engage';
    return r.label||'Next step';
  }
  // [text, tone, longer description]
  function describe(r){
    if(!r) return ['Not checked yet', 'muted', 'Follow-up V3 hasn\'t looked at this lead yet — it does every 15 minutes.'];
    const s=r.status;
    if(s==='due') return ['Sending now', 'ok', 'The next follow-up goes out on this run.'];
    if(s==='scheduled') return [`${stepName(r)} · ${rel(r.next_due_at)}`, 'ok', `Next: ${r.label||stepName(r)}`];
    if(s==='waiting_template') return ['Waiting for template', 'warn', 'The next step\'s WhatsApp template is waiting for Meta approval.'];
    if(s==='paused') return r.manual==='paused'?[r.manual_until?`Paused · until ${day(r.manual_until)}`:'Paused', 'warn', 'Paused by your team.']:['On hold', 'warn', 'Follow-ups are on hold for this lead.'];
    if(s==='stopped') return r.reason==='opted_out'?['Opted out', 'muted', 'The customer opted out.']:r.manual==='stopped'?['Stopped', 'muted', `Stopped by your team${r.manual_reason?' — '+(STOP_LABEL[r.manual_reason]||r.manual_reason):''}.`]:['Stopped', 'muted', 'No more follow-ups for this lead.'];
    if(s==='goal_reached') return ['Finished', 'done', 'Won, booked or ordered — sequence finished.'];
    if(s==='completed') return ['All sent', 'muted', 'Every follow-up went out with no reply.'];
    if(s==='human') return ['Team handling', 'muted', 'A person from your team is handling the chat.'];
    if(s==='agent_replied') return ['Waiting for customer', 'muted', 'Your team replied last.'];
    if(s==='meeting') return ['Meeting booked', 'muted', 'On hold until the meeting\'s outcome is logged.'];
    if(s==='capped') return ['Taking a break', 'warn', 'This lead got the most follow-ups allowed in 30 days.'];
    if(s==='not_enrolled') return ['Not enrolled', 'muted', 'Not in a follow-up sequence. Use Start to add it.'];
    return [String(s||'—').replace(/_/g, ' '), 'muted', ''];
  }
  function pillHtml(id){
    if(!enabled) return '';
    const r=state(id);
    const [text, tone, long]=describe(r);
    const fail=r?.failed;
    return `<button type="button" class="fb-pill fb-${tone}${fail?' fb-fail':''}" onclick="event.stopPropagation();FollowupBulk.openPill(${Number(id)},this)"
      title="${esc(long+(fail?' The last send failed — open the lead for the fix.':''))}" aria-label="Follow-up: ${esc(text)}${fail?', last send failed':''}. Change follow-ups">${fail?'<span aria-hidden="true">⚠ </span>':''}${esc(text)}</button>`;
  }

  // ── Filters ──
  const FILTERS=[['v3_active', 'In a V3 sequence'], ['v3_paused', 'V3 paused'], ['v3_stopped', 'V3 stopped'], ['v3_waiting', 'V3 waiting for template'], ['v3_failed', 'V3 send failed'], ['v3_none', 'Not in V3']];
  function filterOptionsHtml(selected=''){
    if(!enabled) return '';
    return `<optgroup label="Follow-up V3">${FILTERS.map(([v, t])=>`<option value="${v}"${selected===v?' selected':''}>${t}</option>`).join('')}</optgroup>`;
  }
  function matches(id, f){
    const r=state(id);
    if(f==='v3_active') return isActive(id);
    if(f==='v3_paused') return r?.status==='paused';
    if(f==='v3_stopped') return r?.status==='stopped';
    if(f==='v3_waiting') return r?.status==='waiting_template';
    if(f==='v3_failed') return !!r?.failed;
    if(f==='v3_none') return !r || ['not_enrolled', 'completed'].includes(r.status);
    return true;
  }

  // ── Bulk bar menu ──
  function menuHtml(){
    const opts=enabled
      ?[['enroll', 'Start V3 sequence'], ['pause', 'Pause…'], ['resume', 'Resume'], ['skip_next', 'Skip next step'], ['send_now', 'Send next step now…'], ['stop', 'Stop for good…']]
      :[['__off', 'Turn on Follow-up V3…']];
    // 🧩 Campaign builder (campaign-builder-ui.js): put the selected leads into a hand-built campaign.
    if(enabled && window.CampaignBuilderUI) opts.push(['__campaign', 'Add to campaign…']);
    if(cfg.setReminder) opts.push(['reminder', 'Set reminder date…']);
    return `<select class="form-input fb-menu" aria-label="Follow-up actions for the selected leads" style="max-width:190px"
      onchange="const v=this.value;this.value='';if(v)FollowupBulk.fromMenu(v)"><option value="">Follow-up…</option>${opts.map(([v, t])=>`<option value="${v}">${t}</option>`).join('')}</select>`;
  }
  let menuIds=()=>[];
  function fromMenu(v){
    if(v==='__off'){ cfg.openSettings?.(); return; }
    if(v==='__campaign'){ const ids=menuIds(); if(!ids.length) return; window.CampaignBuilderUI?.enrollLeads(cfg.workerBase, cfg.token(), ids); return; }
    start(v, menuIds());
  }

  // ── Styles (both pages share --card / --ink / --muted / --line / --accent) ──
  function css(){
    if(document.getElementById('fbCss')) return;
    const st=document.createElement('style'); st.id='fbCss';
    st.textContent=`
.fb-pill{font:inherit;font-size:12px;font-weight:600;line-height:1.2;padding:3px 9px;border-radius:999px;border:1px solid transparent;cursor:pointer;white-space:nowrap;max-width:190px;overflow:hidden;text-overflow:ellipsis}
.fb-pill:focus-visible,.fb-btn:focus-visible,.fb-opt:focus-visible{outline:2px solid var(--accent,#0D9C93);outline-offset:2px}
.fb-ok{background:var(--accent-soft,#DFF6F3);color:var(--accent-ink,#1E3A6E)}
.fb-warn{background:#FEF3C7;color:#92400E}
.fb-done{background:#DCFCE7;color:#166534}
.fb-muted{background:transparent;color:var(--muted,#6b7280);border-color:var(--line,#e5e7eb)}
.fb-fail{border-color:#FCA5A5;background:#FEF2F2;color:#991B1B}
.fb-back{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px}
.fb-dlg{background:var(--card,#fff);color:var(--ink,#111);border-radius:16px;width:100%;max-width:460px;max-height:calc(100vh - 32px);overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.25);padding:20px}
.fb-dlg h3{margin:0 0 4px;font-size:17px}
.fb-dlg .fb-sub{font-size:13px;color:var(--muted,#6b7280);margin:0 0 14px}
.fb-dlg .fb-sum{font-size:14px;margin:12px 0 6px}
.fb-dlg ul{margin:6px 0 0;padding-left:18px;font-size:13px;color:var(--muted,#6b7280)}
.fb-dlg details{font-size:12.5px;margin-top:6px;color:var(--muted,#6b7280)}
.fb-prev{margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--accent-soft,#DFF6F3);font-size:13px}
.fb-err{margin-top:10px;padding:8px 10px;border-radius:8px;background:#FEF2F2;color:#991B1B;font-size:13px}
.fb-opts{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
.fb-opt{font:inherit;font-size:13px;padding:6px 12px;border-radius:999px;border:1px solid var(--line,#e5e7eb);background:var(--card,#fff);color:inherit;cursor:pointer}
.fb-opt[aria-pressed="true"]{background:var(--accent,#0D9C93);border-color:var(--accent,#0D9C93);color:#fff}
.fb-dlg label.fb-lbl{display:block;font-size:12.5px;font-weight:600;margin:12px 0 4px}
.fb-dlg input,.fb-dlg select{font:inherit;font-size:14px;padding:8px 10px;border-radius:8px;border:1px solid var(--line,#e5e7eb);background:var(--card,#fff);color:inherit;width:100%;box-sizing:border-box}
.fb-acts{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
.fb-btn{font:inherit;font-size:14px;font-weight:600;padding:9px 16px;border-radius:10px;border:1px solid var(--line,#e5e7eb);background:var(--card,#fff);color:inherit;cursor:pointer}
.fb-btn.fb-primary{background:var(--accent,#0D9C93);border-color:var(--accent,#0D9C93);color:#fff}
.fb-btn.fb-danger{background:#B91C1C;border-color:#B91C1C;color:#fff}
.fb-btn[disabled]{opacity:.5;cursor:not-allowed}
.fb-pop{position:fixed;z-index:10000;background:var(--card,#fff);color:var(--ink,#111);border:1px solid var(--line,#e5e7eb);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18);padding:6px;min-width:220px}
.fb-pop .fb-pop-h{font-size:12px;color:var(--muted,#6b7280);padding:6px 10px 4px}
.fb-pop button{display:block;width:100%;text-align:left;font:inherit;font-size:13.5px;padding:8px 10px;border:0;border-radius:8px;background:none;color:inherit;cursor:pointer}
.fb-pop button:hover,.fb-pop button:focus-visible{background:var(--accent-soft,#DFF6F3);outline:none}
.fb-toast{position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:10001;background:#0F1F1A;color:#fff;border-radius:12px;padding:10px 12px 10px 16px;font-size:13.5px;display:flex;gap:12px;align-items:center;box-shadow:0 8px 24px rgba(0,0,0,.25);max-width:calc(100vw - 32px)}
.fb-toast button{font:inherit;font-weight:700;color:#5EEAD4;background:none;border:0;cursor:pointer;padding:4px 6px}
@media (max-width:600px){.fb-back{align-items:flex-end;padding:0}.fb-dlg{max-width:none;border-radius:18px 18px 0 0;max-height:85vh;padding-bottom:calc(20px + env(safe-area-inset-bottom,0px))}}
@media (prefers-color-scheme:dark){html:not(.light) .fb-warn{background:#3A2A0A;color:#FCD34D}html:not(.light) .fb-done{background:#0F2E1C;color:#86EFAC}html:not(.light) .fb-fail{background:#3B1010;color:#FCA5A5;border-color:#7F1D1D}html:not(.light) .fb-err{background:#3B1010;color:#FCA5A5}}
html.dark .fb-warn{background:#3A2A0A;color:#FCD34D}html.dark .fb-done{background:#0F2E1C;color:#86EFAC}html.dark .fb-fail{background:#3B1010;color:#FCA5A5;border-color:#7F1D1D}html.dark .fb-err{background:#3B1010;color:#FCA5A5}`;
    document.head.appendChild(st);
  }

  // ── Toast with Undo ──
  let toastEl=null, toastTimer=0;
  function toast(msg, undo){
    css();
    toastEl?.remove(); clearTimeout(toastTimer);
    toastEl=document.createElement('div'); toastEl.className='fb-toast'; toastEl.setAttribute('role', 'status');
    toastEl.innerHTML=`<span>${esc(msg)}</span>${undo?'<button type="button">Undo</button>':''}`;
    if(undo) toastEl.querySelector('button').onclick=()=>{ toastEl?.remove(); undo(); };
    document.body.appendChild(toastEl);
    toastTimer=setTimeout(()=>toastEl?.remove(), undo?8000:3500);
  }

  // ── Per-lead popover (the row's pill) ──
  let popEl=null;
  function closePop(){ popEl?.remove(); popEl=null; document.removeEventListener('pointerdown', popOutside, true); }
  function popOutside(e){ if(popEl && !popEl.contains(e.target)) closePop(); }
  function openPill(id, anchor){
    css(); closePop();
    const r=state(id), [text, , long]=describe(r);
    const items=[];
    const paused=r?.manual==='paused'||r?.manual==='stopped';
    if(!isActive(id) && !paused) items.push(['enroll', 'Start follow-ups']);
    if(paused) items.push(['resume', 'Resume follow-ups']);
    if(isActive(id) || r?.status==='capped'){ items.push(['pause', 'Pause…']); }
    if(r?.status==='scheduled'||r?.status==='due'){ items.push(['skip_next', 'Skip next step']); if(r.status==='scheduled') items.push(['send_now', 'Send next step now…']); }
    if(r?.status!=='stopped' && r?.status!=='goal_reached') items.push(['stop', 'Stop for good…']);
    if(cfg.setReminder) items.push(['reminder', 'Set reminder date…']);
    popEl=document.createElement('div'); popEl.className='fb-pop'; popEl.setAttribute('role', 'menu');
    popEl.innerHTML=`<div class="fb-pop-h"><b>${esc(cfg.leadName(id))}</b> · ${esc(text)}${long?`<br>${esc(long)}`:''}</div>`+items.map(([a, t])=>`<button type="button" role="menuitem" data-a="${a}">${esc(t)}</button>`).join('');
    document.body.appendChild(popEl);
    const b=anchor.getBoundingClientRect(), pw=popEl.offsetWidth, ph=popEl.offsetHeight;
    popEl.style.left=Math.max(8, Math.min(window.innerWidth-pw-8, b.left))+'px';
    popEl.style.top=(b.bottom+ph+8<window.innerHeight?b.bottom+4:Math.max(8, b.top-ph-4))+'px';
    popEl.querySelectorAll('button').forEach(btn=>btn.onclick=()=>{ closePop(); start(btn.dataset.a, [id]); });
    popEl.addEventListener('keydown', e=>{
      const btns=[...popEl.querySelectorAll('button')], i=btns.indexOf(document.activeElement);
      if(e.key==='Escape'){ closePop(); anchor.focus(); }
      else if(e.key==='ArrowDown'){ e.preventDefault(); btns[(i+1)%btns.length]?.focus(); }
      else if(e.key==='ArrowUp'){ e.preventDefault(); btns[(i-1+btns.length)%btns.length]?.focus(); }
    });
    popEl.querySelector('button')?.focus();
    setTimeout(()=>document.addEventListener('pointerdown', popOutside, true), 0);
  }

  // ── Confirm dialog ──
  const plural=(n, w)=>`${n} ${w}${n===1?'':'s'}`;
  function localInput(t){ const d=new Date(t); d.setMinutes(d.getMinutes()-d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }
  function start(action, ids){
    const meta=ACTIONS[action]; if(!meta) return;
    ids=[...new Set((ids||[]).map(Number).filter(Boolean))];
    if(!ids.length) return;
    css(); closePop();
    if(ids.length>maxIds){ toast(`Pick at most ${maxIds} leads at a time.`); return; }
    const prevFocus=document.activeElement;
    const back=document.createElement('div'); back.className='fb-back';
    back.innerHTML=`<div class="fb-dlg" role="dialog" aria-modal="true" aria-labelledby="fbTitle">
      <h3 id="fbTitle">${esc(meta.title)}</h3>
      <p class="fb-sub">${esc(plural(ids.length, 'lead'))} selected${meta.note?' · '+esc(meta.note):''}</p>
      <div class="fb-extra"></div>
      <div class="fb-sum" aria-live="polite">${meta.local?'':'Checking which leads this applies to…'}</div>
      <div class="fb-detail"></div>
      <div class="fb-acts"><button type="button" class="fb-btn fb-cancel">Cancel</button><button type="button" class="fb-btn ${meta.danger?'fb-danger':'fb-primary'} fb-go" disabled>${esc(meta.verb)}…</button></div>
    </div>`;
    document.body.appendChild(back);
    const $=s=>back.querySelector(s);
    let busy=false;
    const close=()=>{ back.remove(); document.removeEventListener('keydown', onKey, true); try{ prevFocus?.focus?.(); }catch(e){} };
    const onKey=e=>{
      if(e.key==='Escape' && !busy){ e.preventDefault(); close(); }
      if(e.key==='Tab'){ const f=[...back.querySelectorAll('button:not([disabled]),input,select')]; if(!f.length) return; const first=f[0], last=f[f.length-1];
        if(e.shiftKey && document.activeElement===first){ e.preventDefault(); last.focus(); } else if(!e.shiftKey && document.activeElement===last){ e.preventDefault(); first.focus(); } }
    };
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('pointerdown', e=>{ if(e.target===back && !busy) close(); });
    $('.fb-cancel').onclick=close;

    // Options for this action.
    let pauseChoice='3d', reason='';
    const extra=$('.fb-extra');
    if(action==='pause'){
      extra.innerHTML=`<label class="fb-lbl" id="fbPauseL">Pause for</label><div class="fb-opts" role="group" aria-labelledby="fbPauseL">${PAUSES.map(([k, t])=>`<button type="button" class="fb-opt" data-k="${k}" aria-pressed="${k===pauseChoice}">${t}</button>`).join('')}</div>
        <div class="fb-date" hidden><label class="fb-lbl" for="fbUntil">Resume on</label><input type="datetime-local" id="fbUntil" min="${localInput(Date.now()+3600000)}" value="${localInput(Date.now()+7*86400000)}"></div>`;
      extra.querySelectorAll('.fb-opt').forEach(b=>b.onclick=()=>{ pauseChoice=b.dataset.k; extra.querySelectorAll('.fb-opt').forEach(x=>x.setAttribute('aria-pressed', String(x===b))); extra.querySelector('.fb-date').hidden=pauseChoice!=='date'; });
    }
    if(action==='stop'){
      extra.innerHTML=`<label class="fb-lbl" for="fbReason">Why stop?</label><select id="fbReason"><option value="">Pick a reason…</option>${stopReasons.map(r=>`<option value="${esc(r)}">${esc(STOP_LABEL[r]||r)}</option>`).join('')}</select>`;
      extra.querySelector('select').onchange=e=>{ reason=e.target.value; syncGo(); };
    }
    if(action==='reminder'){
      extra.innerHTML=`<label class="fb-lbl" for="fbRemind">Remind me on</label><input type="datetime-local" id="fbRemind" value="${localInput(Date.now()+86400000)}">`;
    }
    let plan=null;
    const go=$('.fb-go');
    function syncGo(){
      const n=meta.local?ids.length:(plan?.done?.length||0);
      go.disabled=busy || !n || (action==='stop' && !reason);
      go.textContent=n?`${meta.verb} ${plural(n, 'lead')}`:`${meta.verb}…`;
    }
    if(meta.local){ $('.fb-sum').innerHTML=`<b>${esc(plural(ids.length, 'lead'))}</b> will get this reminder date.`; syncGo(); setTimeout(()=>extra.querySelector('input')?.focus(), 0); }
    else {
      api('/bulk', {method:'POST', body:JSON.stringify({action, lead_ids:ids, dry_run:true, ...(action==='stop'?{reason:'other'}:{})})}).then(d=>{
        plan=d;
        const n=d.done.length, sk=d.skipped.length;
        $('.fb-sum').innerHTML=n?`<b>${esc(plural(n, 'lead'))} will be ${esc(meta.past)}</b>${sk?` · ${sk} skipped`:''}`:`<b>None of the selected leads can be ${esc(meta.past)}.</b>`;
        const reasons=(d.skip_reasons||[]).map(r=>`<li>${esc(r.text)} — ${r.n}</li>`).join('');
        const first=d.done.find(x=>x.next)||null;
        const showPreview=['enroll', 'resume', 'send_now', 'skip_next'].includes(action) && first;
        $('.fb-detail').innerHTML=(reasons?`<ul aria-label="Skipped">${reasons}</ul>`:'')
          +(sk?`<details><summary>Show skipped leads</summary><ul>${d.skipped.slice(0, 50).map(x=>`<li>${esc(x.name||cfg.leadName(x.lead_id))} — ${esc(x.text)}</li>`).join('')}</ul></details>`:'')
          +(showPreview?`<div class="fb-prev">First up: <b>${esc(first.name)}</b> — ${esc(first.next.label)}, ${esc(first.next.due_at && Date.parse(first.next.due_at)>Date.now()+60000?new Date(first.next.due_at).toLocaleString([], {weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}):'on the next run')}${n>1?` <span style="opacity:.75">(+${n-1} more)</span>`:''}</div>`:'');
        syncGo();
        if(!go.disabled && action!=='stop' && !meta.danger) go.focus(); else (extra.querySelector('select,.fb-opt')||$('.fb-cancel')).focus();
      }).catch(e=>{
        if(e.code==='v3_off'){ $('.fb-sum').innerHTML='Follow-up V3 is off for this account.'; go.textContent='Open Follow-up settings'; go.disabled=!cfg.openSettings; go.onclick=()=>{ close(); cfg.openSettings?.(); }; return; }
        $('.fb-sum').textContent=''; $('.fb-detail').innerHTML=`<div class="fb-err">Couldn't check these leads: ${esc(e.message)}</div>`;
      });
    }

    go.onclick=async()=>{
      if(go.disabled) return;
      let body={action, lead_ids:plan?plan.done.map(x=>x.lead_id):ids};
      if(action==='pause'){
        const hrs=PAUSES.find(p=>p[0]===pauseChoice)?.[2];
        if(pauseChoice==='date'){ const t=Date.parse(extra.querySelector('#fbUntil').value); if(!t || t<=Date.now()){ $('.fb-detail').insertAdjacentHTML('beforeend', '<div class="fb-err">Pick a date in the future.</div>'); return; } body.until=new Date(t).toISOString(); }
        else if(hrs) body.until=new Date(Date.now()+hrs*3600000).toISOString();
      }
      if(action==='stop') body.reason=reason;
      if(action==='send_now' && !confirm(`Send the next follow-up now to ${plural(body.lead_ids.length, 'lead')}? It can't be taken back once sent.`)) return;
      busy=true; syncGo(); go.textContent='Working…';
      try{
        if(meta.local){
          const t=Date.parse(extra.querySelector('#fbRemind').value);
          if(!t){ throw new Error('Pick a date.'); }
          await cfg.setReminder(ids, extra.querySelector('#fbRemind').value);
          close(); toast(`Reminder set for ${plural(ids.length, 'lead')}`);
          cfg.onApplied?.({action, done:ids.map(lead_id=>({lead_id}))});
          return;
        }
        const res=await api('/bulk', {method:'POST', body:JSON.stringify(body)});
        close();
        await load({force:true});
        cfg.onApplied?.(res);
        const n=res.done.length, sk=res.skipped.length;
        const msg=`${plural(n, 'lead')} ${meta.past}${sk?` · ${sk} skipped`:''}${action==='enroll'?' · first message within 15 min':''}`;
        toast(msg, meta.undo && res.undo?async()=>{
          try{ await api('/bulk', {method:'POST', body:JSON.stringify({action:'restore', restore:res.undo})}); await load({force:true}); cfg.onApplied?.({action:'restore'}); toast('Undone'); }
          catch(e){ toast('Couldn\'t undo: '+e.message); }
        }:null);
      }catch(e){
        busy=false; syncGo();
        $('.fb-detail').insertAdjacentHTML('beforeend', `<div class="fb-err">Not done: ${esc(e.message)}</div>`);
      }
    };
  }

  window.FollowupBulk={
    configure(o){ Object.assign(cfg, o||{}); if(o?.selectedIds) menuIds=o.selectedIds; },
    load, loadBands, state, isActive, describe, pillHtml, filterOptionsHtml, matches, menuHtml, fromMenu, start, openPill, toast,
    get enabled(){ return enabled; }, get bands(){ return bands; },
  };
})();
