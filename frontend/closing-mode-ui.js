// 🎯 Closing Mode UI (cloudflare-worker/closing-mode.js): the settings card and the closing pipeline
// (🔁 Follow-ups → 🎯 Closing, broadcast.html), the lead-card chip and the lead panel's closing block
// (dashboard.html). Self-contained: callers pass the Worker base URL and the session token.
//   ClosingModeUI.renderPane(el, workerBase, token)        settings + pipeline
//   ClosingModeUI.chipHtml(lead)                           "🎯 Negotiate" chip from the lead row mirror
//   ClosingModeUI.renderLead(el, workerBase, token, leadId, {isCurrent})  per-lead status + actions
(function(){
  'use strict';
  const esc=s=>String(s??'').replace(/[&<>"']/g, c=>({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const LABELS={quoted:'Quoted', checkin:'Check-in', blocker:'Blocker', negotiate:'Negotiate', commit:'Commit', pay:'Payment', parked:'Parked', won:'Won', lost:'Lost'};
  const OPEN=['quoted', 'checkin', 'blocker', 'negotiate', 'commit', 'pay', 'parked'];
  const COLORS={quoted:['#EEF2FF', '#3730A3'], checkin:['#EFF6FF', '#1D4ED8'], blocker:['#FEF3C7', '#92400E'], negotiate:['#FFEDD5', '#9A3412'],
    commit:['#DCFCE7', '#166534'], pay:['#D1FAE5', '#065F46'], parked:['#F3F4F6', '#374151'], won:['#DCFCE7', '#14532D'], lost:['#FEE2E2', '#991B1B']};
  const BLOCKERS={price:'Price', timing:'Timing', trust:'Trust', competitor:'Competitor', decision_maker:'Needs family / boss', unhappy:'Unhappy'};

  async function api(base, token, path, body){
    const r=await fetch(`${base}/closing${path}`, body?{method:'POST', headers:{'Authorization':'Bearer '+token, 'Content-Type':'application/json'}, body:JSON.stringify(body)}
      :{headers:{'Authorization':'Bearer '+token}});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
    return d;
  }
  const money=(n, cur)=>{ const v=Number(n||0); if(!v) return ''; return `${cur?esc(cur)+' ':''}${v.toLocaleString('en-IN', {maximumFractionDigits:0})}`; };
  const when=iso=>{
    if(!iso) return '';
    const d=new Date(iso), diff=d-Date.now(), h=Math.round(Math.abs(diff)/3600000);
    const rel=h<1?'within the hour':h<48?`${h}h`:`${Math.round(h/24)}d`;
    return diff>0?`in ${rel}`:`${rel} ago`;
  };
  const chip=stage=>{ const [bg, fg]=COLORS[stage]||COLORS.parked; return `<span class="tag" style="background:${bg};color:${fg}">🎯 ${esc(LABELS[stage]||stage)}</span>`; };

  // ── Settings + pipeline pane ─────────────────────────────────────────────────────────────────────
  async function renderPane(el, base, token){
    if(!el) return;
    el.innerHTML='<div class="card"><div style="color:var(--muted);font-size:13px">Loading Closing Mode…</div></div>';
    let s, p;
    try{ [s, p]=await Promise.all([api(base, token, '/settings'), api(base, token, '/pipeline')]); }
    catch(e){ el.innerHTML=`<div class="card"><div class="msg error">Couldn't load Closing Mode: ${esc(e.message)}</div></div>`; return; }
    const cfg=s.config||{};
    const num=(k, label, min, max, help, step=1)=>`<div class="form-field"><label>${label}</label><input type="number" min="${min}" max="${max}" step="${step}" data-cm="${k}" value="${Number(cfg[k])||0}">${help?`<div style="font-size:11px;color:var(--muted);margin-top:3px">${help}</div>`:''}</div>`;
    const chk=(k, label, help)=>`<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;cursor:pointer"><input type="checkbox" style="width:auto;margin-top:3px" data-cm="${k}" ${cfg[k]?'checked':''}><span>${label}${help?`<br><span style="font-size:11px;color:var(--muted)">${help}</span>`:''}</span></label>`;
    const txt=(k, label, val, ph, help)=>`<div class="form-field"><label>${label}</label><input data-cm="${k}" value="${esc(val)}" placeholder="${esc(ph||'')}">${help?`<div style="font-size:11px;color:var(--muted);margin-top:3px">${help}</div>`:''}</div>`;
    const h4=t=>`<div style="grid-column:1/-1"><h4 style="margin:10px 0 0;font-size:13px">${t}</h4></div>`;
    const conc=(cfg.concessions||[]).map(c=>c.label).join('\n');
    el.innerHTML=`
    <div class="card" id="cmCard">
      <div class="card-title" style="display:flex;justify-content:space-between;align-items:center;gap:10px">
        <span>🎯 Closing Mode</span>
        <label style="display:flex;gap:8px;align-items:center;font-size:13px;font-weight:600;cursor:pointer"><input type="checkbox" id="cmEnabled" style="width:auto" ${s.enabled?'checked':''}> ${s.enabled?'On':'Off'}</label>
      </div>
      <div style="font-size:13px;color:var(--muted);line-height:1.5">Once a lead has a price in front of it (a proposal is sent, the bot quotes a price, or the customer asks how to pay or for a discount), the bot switches to closing: it finds the one real blocker, trades concessions only inside your rules, never goes below your floor, and asks for one clear next step. Its own follow-ups replace the normal ones for that lead, so nobody gets two sequences.</div>
      ${s.enabled&&s.last_run_at?`<div style="font-size:12px;color:var(--muted);margin-top:6px">Last check ${esc(when(s.last_run_at))}${s.last_result?` · ${Number(s.last_result.sent)||0} sent, ${Number(s.last_result.closed)||0} closed`:''}</div>`:''}
      <details style="margin-top:10px" ${s.enabled?'':'open'}><summary style="cursor:pointer;font-weight:600;font-size:13px">Settings</summary>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin-top:10px">
        ${h4('When it starts')}
        ${chk('soft_mode', 'Soft closing for "starting from" prices', 'A single-item or "from ₹X" price: the bot collects the missing details first, then gives the full quote.')}
        ${chk('intent_trigger', 'Start on buying words', '"How do I pay?", "final price?", "any discount?" start closing even before a quote.')}
        ${num('quote_validity_days', 'Quote valid for (days)', 0, 365, '0 = no expiry. The bot only ever mentions this real date.')}
        ${h4('Follow-ups')}
        ${txt('ladder_hours', 'Follow-up schedule (hours after the quote)', (cfg.ladder_hours||[]).join(', '), '3, 24, 72, 120, 216', 'Reaction → value → blocker → validity reminder → "keep it open?"')}
        ${txt('soft_ladder_hours', 'Soft closing check-ins (hours)', (cfg.soft_ladder_hours||[]).join(', '), '6, 48')}
        ${num('max_messages', 'Max closing follow-ups per lead', 1, 12, '')}
        ${num('quiet_start', 'No sends from (hour)', 0, 23, 'Your timezone')}
        ${num('quiet_end', '…until (hour)', 0, 23, '')}
        ${txt('template_name', 'Template outside 24 hours', cfg.template_name||'', 'e.g. closing_checkin', 'An approved WhatsApp template with {{1}} = name. Without one, steps that fall outside the 24-hour window are skipped.')}
        ${chk('ai_followups', 'AI writes each follow-up', 'From the quote and the chat. Off = the fixed wording.')}
        ${h4('Negotiation (enforced in code)')}
        ${num('max_discount_pct', 'Max discount the bot may give (%)', 0, 90, '0 = never a cash discount. Any lower price in a reply is blocked and your team is alerted.', 0.5)}
        ${num('max_concessions', 'Concessions per deal', 0, 5, '')}
        <div class="form-field" style="grid-column:1/-1"><label>Concessions the bot may offer (one per line, cheapest for you first)</label><textarea data-cm="concessions" rows="4" style="width:100%">${esc(conc)}</textarea><div style="font-size:11px;color:var(--muted);margin-top:3px">Always offered in exchange for a commitment (confirm today, pay the deposit, fix the dates).</div></div>
        ${h4('Payment & alerts')}
        ${chk('payment_links', 'Send a payment link when they ask how to pay', s.razorpay_connected?'Razorpay is connected. The link is tracked: an opened-but-unpaid link gets a quick, helpful nudge.':'⚠️ Connect Razorpay first (Financial Planning → Settings), plus its webhook, so a payment marks the deal won.')}
        ${num('deposit_pct', 'Deposit (% of the quote)', 0, 100, '0 = the full amount')}
        ${num('unpaid_link_minutes', 'Nudge an opened, unpaid link after (minutes)', 10, 1440, '')}
        ${num('hot_alert_amount', 'Alert the team for quotes from', 0, 100000000, 'Uses your Hot Lead Alerts recipients. 0 = off.')}
        ${chk('hot_alert_always', 'Alert on every full closing', '')}
      </div>
      <div style="display:flex;gap:10px;align-items:center;margin-top:12px"><button class="btn btn-primary btn-sm" id="cmSave">Save</button><span id="cmSaveMsg" style="font-size:12px;color:var(--muted)"></span></div>
      </details>
    </div>
    <div class="card" id="cmPipeline"></div>`;
    el.querySelector('#cmPipeline').innerHTML=pipelineHtml(p);
    const msg=el.querySelector('#cmSaveMsg');
    el.querySelector('#cmEnabled').addEventListener('change', async e=>{
      try{ await api(base, token, '/settings', {enabled:e.target.checked}); renderPane(el, base, token); }
      catch(err){ e.target.checked=!e.target.checked; alert('Could not save: '+err.message); }
    });
    el.querySelector('#cmSave').addEventListener('click', async()=>{
      const config={};
      el.querySelectorAll('[data-cm]').forEach(i=>{
        const k=i.dataset.cm;
        if(i.type==='checkbox') config[k]=i.checked;
        else if(i.type==='number') config[k]=Number(i.value)||0;
        else if(k==='concessions') config[k]=i.value.split('\n').map(x=>x.trim()).filter(Boolean).map(label=>({kind:/discount|off\b|%/i.test(label)?'discount':'addon', label}));
        else if(k.endsWith('_hours')) config[k]=i.value.split(',').map(Number).filter(n=>n>0);
        else config[k]=i.value.trim();
      });
      msg.textContent='Saving…';
      try{ await api(base, token, '/settings', {config}); msg.textContent='Saved ✓'; }
      catch(e){ msg.textContent='Error: '+e.message; }
    });
  }

  function pipelineHtml(p){
    const sm=p.summary||{}, c=sm.counts||{};
    const kpi=(v, l)=>`<div class="ws-kpi"><b>${v}</b><span>${l}</span></div>`;
    const stages=OPEN.map(s=>`<div style="flex:1;min-width:86px;text-align:center;padding:8px 4px;border-radius:8px;background:${COLORS[s][0]};color:${COLORS[s][1]}"><div style="font-size:18px;font-weight:700">${Number(c[s])||0}</div><div style="font-size:11px">${LABELS[s]}</div></div>`).join('');
    const rows=(p.leads||[]).map(l=>`<tr>
      <td><a href="dashboard.html?lead=${Number(l.lead_id)}" target="_top" style="color:var(--accent);font-weight:600">${esc(l.name||('Lead #'+l.lead_id))}</a>${l.mode==='soft'?' <span style="font-size:11px;color:var(--muted)">(soft)</span>':''}</td>
      <td>${esc(l.quoted_item||'')}${l.quoted_amount?`<div style="font-size:12px;color:var(--muted)">${money(l.quoted_amount, l.currency)}</div>`:''}</td>
      <td>${chip(l.stage)}</td>
      <td>${esc(BLOCKERS[l.blocker]||l.blocker||'')}</td>
      <td style="font-size:12px">${l.pay_link?(l.pay_opened?'Opened, not paid':'Link sent'):''}</td>
      <td style="font-size:12px;color:var(--muted)">${l.next_due_at?esc(when(l.next_due_at)):''}${l.followups_sent?` · ${Number(l.followups_sent)} sent`:''}</td></tr>`).join('');
    return `<div class="card-title">📈 Closing pipeline</div>
      ${p.enabled?'':'<div class="msg info">Closing Mode is off — turn it on above to start filling this.</div>'}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin:8px 0">
        ${kpi(Number(sm.open)||0, 'Open deals')}${kpi(money(sm.open_value)||'—', 'Open quote value')}${kpi(Number(sm.won)||0, 'Won (30 days)')}
        ${kpi(sm.close_rate==null?'—':sm.close_rate+'%', 'Close rate (30 days)')}${kpi(sm.median_hours_to_pay==null?'—':sm.median_hours_to_pay+'h', 'Quote → paid (median)')}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">${stages}</div>
      ${(sm.top_blockers||[]).length?`<div style="font-size:12px;color:var(--muted);margin:6px 0">Top blockers: ${sm.top_blockers.map(b=>`${esc(BLOCKERS[b.blocker]||b.blocker)} (${Number(b.count)})`).join(' · ')}</div>`:''}
      ${rows?`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Lead</th><th>Quote</th><th>Stage</th><th>Blocker</th><th>Payment</th><th>Next follow-up</th></tr></thead><tbody>${rows}</tbody></table></div>`
        :'<div style="font-size:13px;color:var(--muted)">No open deals yet.</div>'}`;
  }

  // ── Lead row chip (sync, from the leads-table mirror) ────────────────────────────────────────────
  function chipHtml(lead){
    const m=String(lead?.ClosingMode||'').toLowerCase(), s=String(lead?.ClosingStage||'');
    if((m!=='full'&&m!=='soft')||!OPEN.includes(s)) return '';
    return chip(s);
  }

  // ── Lead panel block (async) ─────────────────────────────────────────────────────────────────────
  async function renderLead(el, base, token, leadId, {isCurrent}={}){
    if(!el) return;
    let d;
    try{ d=await api(base, token, `/lead/${Number(leadId)}`); }catch(e){ el.style.display='none'; return; }
    if(isCurrent&&!isCurrent()) return;
    if(!d.enabled){ el.style.display='none'; return; }
    const st=d.state, open=st&&OPEN.includes(st.stage);
    el.style.display='';
    const act=(a, label, cls='btn btn-sec btn-secondary btn-sm')=>`<button class="${cls}" data-cm-act="${a}">${label}</button>`;
    if(!open){
      el.innerHTML=`<div style="font-size:13px;font-weight:600;margin-bottom:6px">🎯 Closing Mode</div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:8px">${st?`Last closing: ${esc(LABELS[st.stage]||st.stage)}${st.closed_reason?` (${esc(String(st.closed_reason).replace(/_/g, ' '))})`:''}.`:'Not in closing. It starts by itself when a price or proposal is sent.'}</div>
        ${act('start', 'Start closing now')}`;
    }else{
      const next=d.next||{};
      const nextTxt=next.status==='human'?'On hold while your team handles the chat':next.due_at?`Next follow-up ${esc(when(next.due_at))} (${esc(String(next.purpose||'').replace(/_/g, ' '))})`:'';
      el.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px"><span style="font-size:13px;font-weight:600">🎯 Closing Mode ${st.mode==='soft'?'(soft)':''}</span>${chip(st.stage)}</div>
        <div style="font-size:12px;line-height:1.6">
          ${st.quoted_item||st.quoted_amount?`<div>Quote: <b>${esc(st.quoted_item||'')}</b> ${money(st.quoted_amount, st.currency)}${st.quote_expires_at?` · valid until ${esc(String(st.quote_expires_at).slice(0, 10))}`:''}</div>`:''}
          ${st.blocker?`<div>Blocker: <b>${esc(BLOCKERS[st.blocker]||st.blocker)}</b></div>`:''}
          ${d.floor&&Number(d.floor)<Number(st.quoted_amount)?`<div>Lowest price the bot may give: ${money(d.floor, st.currency)}</div>`:''}
          ${st.pay_link_url?`<div>Payment link: ${st.pay_paid_at?'paid ✅':st.pay_link_opened_at?'opened, not paid':'sent, not opened'}</div>`:''}
          ${nextTxt?`<div style="color:var(--muted)">${nextTxt}</div>`:''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${act('pay_link', st.pay_link_url?'Copy payment link':'Create payment link')}${act('won', 'Mark won')}${act('exit', 'Stop closing', 'btn btn-ghost btn-sm')}</div>
        <div data-cm-msg style="font-size:12px;color:var(--muted);margin-top:6px"></div>`;
    }
    el.querySelectorAll('[data-cm-act]').forEach(b=>b.addEventListener('click', async()=>{
      const a=b.dataset.cmAct, out=el.querySelector('[data-cm-msg]');
      if(a==='exit'&&!confirm('Stop closing for this lead? Its normal follow-ups resume.')) return;
      b.disabled=true;
      try{
        const r=await api(base, token, `/lead/${Number(leadId)}/action`, {action:a});
        if(a==='pay_link'&&r.url){
          try{ await navigator.clipboard.writeText(r.url); }catch(e){}
          if(out) out.textContent=`Copied: ${r.url}`;
          b.disabled=false; return;
        }
        renderLead(el, base, token, leadId, {isCurrent});
      }catch(e){ b.disabled=false; if(out) out.textContent='Error: '+e.message; else alert(e.message); }
    }));
  }

  window.ClosingModeUI={renderPane, pipelineHtml, chipHtml, renderLead, LABELS};
})();
