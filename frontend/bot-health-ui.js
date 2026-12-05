/* Settings → Integrations → 🤖 Bot Health Card (below 🩺 Health Check).
   Reads GET /health/bot-card and shows, for a chatbot account:
     • the bot's health score and grade (A+ … F), its test hours (minimum for a grade), affected
       hours and healthy-hours share, with a 7-day strip
     • every problem kind found in the last 7 days (repeated answers, robotic wording, asked twice,
       "didn't understand", dead ends, leaks, AI errors, wrong language, not delivered, slow) with
       examples, the fix switch, Re-test and Clear — plus Fix all / Clear all / Re-test all
     • time and money: hours the bot saved, team inbox hours, AI tokens and estimated charges
     • the chat tester (real AI, nothing sent) and saved test questions that run every day
     • the team's writing quality from the inbox
   Uses dashboard.html globals: $id, esc, CONFIG, ncAuthHeaders, showToast. */
(function(){
  const S={card:null, loading:false, loadedAt:0, fixes:null, canEdit:false, chat:[], tests:null, error:''};
  // Problem kind → the health check it belongs to and the fix that resolves it.
  const KIND={
    repeat:{check:'bot_repeats', fix:'bot_no_repeat', icon:'🔁'},
    robotic:{check:'bot_robotic', fix:'bot_humanize', icon:'🤖'},
    asked_twice:{check:'bot_asked_twice', fix:'bot_no_repeat_ask', icon:'❓'},
    fallback:{check:'bot_fallback_rate', fix:'bot_fallback_handover', icon:'🤷'},
    dead_end:{check:'bot_dead_ends', fix:'bot_next_step', icon:'⛔'},
    leak:{check:'bot_leaks', fix:'', icon:'🔓'},
    ai_error:{check:'bot_ai_errors', fix:'bot_ai_error_path', icon:'⚡'},
    wrong_language:{check:'bot_language', fix:'bot_language_rule', icon:'🌐'},
    not_delivered:{check:'bot_responses', fix:'', icon:'📭'},
    slow:{check:'bot_response_time', fix:'', icon:'🐢'},
  };
  const BOT_CHECKS=['bot_test_hours','bot_incoming','bot_responses','bot_kb','bot_language','bot_response_time','bot_duplicates','bot_chat_scores','bot_handover',
    'bot_repeats','bot_robotic','bot_asked_twice','bot_fallback_rate','bot_dead_ends','bot_leaks','bot_ai_errors','bot_regression'];
  const GRADE_COLOR={'A+':'#15803d', A:'#16a34a', B:'#65a30d', C:'#ca8a04', D:'#ea580c', F:'#dc2626', '—':'#64748b'};
  const usd=n=>n==null?'—':n<0.01&&n>0?'< $0.01':'$'+Number(n).toFixed(2);
  const num=n=>Number(n||0).toLocaleString();
  const tok=n=>{ n=Number(n||0); return n>=1e6?(n/1e6).toFixed(2)+'M':n>=1e3?(n/1e3).toFixed(1)+'k':String(n); };
  const safeUrl=u=>/^https:\/\//i.test(String(u||''))?String(u):'';

  async function api(path, opts={}){
    const r=await fetch(`${CONFIG.WORKER_BASE}${path}`, {...opts, headers:ncAuthHeaders({'Content-Type':'application/json'})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||`HTTP ${r.status}`);
    return d;
  }
  async function load(){
    if(S.loading) return;
    S.loading=true; render();
    try{
      const [card, fx]=await Promise.all([api('/health/bot-card'), api('/health/fixes').catch(()=>({fixes:{}, can_edit:false}))]);
      S.card=card; S.fixes=fx.fixes||{}; S.canEdit=!!fx.can_edit; S.tests=card.tests?.cases||[]; S.error=''; S.loadedAt=Date.now();
    }catch(e){ S.error=e.message; }
    finally{ S.loading=false; render(); }
  }

  const box=(title, body, extra='')=>`<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:10px;background:var(--card)">
    <div style="display:flex;align-items:center;gap:8px;font-weight:700;margin-bottom:6px">${title}<span style="margin-left:auto;font-weight:400">${extra}</span></div>${body}</div>`;
  const tile=(label, value, sub='', color='')=>`<div style="flex:1;min-width:120px;border:1px solid var(--line);border-radius:10px;padding:8px 10px">
    <div style="font-size:11px;color:var(--muted)">${label}</div><div style="font-size:20px;font-weight:800;${color?`color:${color}`:''}">${value}</div>${sub?`<div style="font-size:11px;color:var(--muted)">${sub}</div>`:''}</div>`;
  const btn=(attr, label, muted=false)=>`<button type="button" class="save-btn" ${attr} style="padding:4px 10px;font-size:12px;${muted?'background:var(--muted)':''}">${label}</button>`;

  function headerHtml(c){
    const s=c.score||{}, h=c.hours||{};
    const color=GRADE_COLOR[s.grade]||GRADE_COLOR['—'];
    const need=Math.max(0, (h.min_test_hours||10)-(h.tested_hours||0));
    const max=Math.max(1, ...(h.per_day||[]).map(d=>d.tested));
    const strip=(h.per_day||[]).map(d=>{
      const hh=Math.round(56*d.tested/max), bad=d.tested?Math.round(hh*d.affected/d.tested):0;
      return `<div title="${esc(d.day)}: ${d.tested} test hour(s), ${d.affected} affected" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px">
        <div style="height:56px;width:100%;max-width:26px;display:flex;flex-direction:column;justify-content:flex-end">
          <div style="height:${hh-bad}px;background:#16a34a;border-radius:3px 3px 0 0"></div><div style="height:${bad}px;background:#dc2626;${hh-bad?'':'border-radius:3px 3px 0 0'}"></div></div>
        <div style="font-size:10px;color:var(--muted)">${esc(String(d.day).slice(5))}</div></div>`;
    }).join('');
    return `<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
      <div style="width:92px;height:92px;border-radius:50%;border:6px solid ${color};display:flex;flex-direction:column;align-items:center;justify-content:center">
        <div style="font-size:28px;font-weight:900;color:${color};line-height:1">${esc(s.grade||'—')}</div>
        <div style="font-size:12px;color:var(--muted)">${s.score==null?'no data':`${s.score}/100`}</div></div>
      <div style="flex:1;min-width:220px">
        <div style="font-size:16px;font-weight:800">Bot grade: ${esc(s.grade_label||'Not graded')}${s.provisional?' <span class="badge warn" style="font-size:10px">Provisional</span>':''}</div>
        <div class="s-note" style="margin:2px 0">Score = 50% healthy hours (${s.hour_score??'—'}%) + 50% chatbot checks (${s.check_score??'—'}/100, from the last health check${c.checked_at?` ${esc(new Date(c.checked_at).toLocaleString())}`:''}).</div>
        ${s.provisional?`<div class="s-note" style="color:#b45309">Needs ${need} more test hour(s) for a full grade (minimum ${h.min_test_hours}). Add saved test questions below so the bot is tested every day.</div>`:''}
        ${c.bot_on?'':'<div class="s-note" style="color:#b91c1c">Bot replies are turned off for this account.</div>'}
      </div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        ${tile('🧪 Test hours (7 days)', `${num(h.tested_hours)}<span style="font-size:12px;color:var(--muted)"> / min ${h.min_test_hours}</span>`, 'hours the bot answered or was tested')}
        ${tile('🩹 Affected hours', num(h.affected_hours), 'hours with at least one problem', h.affected_hours?'#dc2626':'')}
        ${tile('💚 Healthy hours', h.healthy_pct==null?'—':`${h.healthy_pct}%`, `${num(h.healthy_hours)} of ${num(h.tested_hours)}`)}
        ${tile('💬 Bot replies', num(c.kinds?.turns), 'last 7 days')}
      </div>
      <div style="display:flex;gap:4px;align-items:flex-end;padding:6px 2px 0">${strip}</div>
      <div class="s-note" style="margin-top:2px">🟩 healthy test hours · 🟥 affected hours</div>`;
  }

  function fixSwitch(fixId){
    const f=fixId&&S.fixes?.[fixId];
    if(!f) return '';
    return `<label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:4px;cursor:${S.canEdit?'pointer':'default'}">
      <input type="checkbox" data-bh-fix="${esc(fixId)}" ${f.on?'checked':''} ${S.canEdit?'':'disabled'}> <b>🛠 ${esc(f.label)}</b>
      <span class="badge ${f.on?'green':'gray'}" style="font-size:10px">${f.on?'On':'Off'}</span></label>
      <div style="font-size:11px;color:var(--muted)">${esc(f.desc||'')}</div>`;
  }
  function problemsHtml(c){
    const probs=c.problems||[];
    const checks=new Map((c.checks||[]).map(x=>[x.key, x]));
    const cleared=(c.checks||[]).filter(x=>x.cleared);
    const bulk=`${S.canEdit&&probs.some(p=>KIND[p.kind]?.fix&&!S.fixes?.[KIND[p.kind].fix]?.on)?btn('data-bh-fixall','🛠 Fix all bot issues'):''}
      ${btn('data-bh-retestall','↻ Re-test bot checks', true)}
      ${S.canEdit&&probs.length?btn('data-bh-clearall','✓ Clear all', true):''}`;
    if(!probs.length) return box('🩺 Problems found (7 days)', `<div class="s-note">✅ No problems in the bot's replies this week.${cleared.length?` ${cleared.length} cleared check(s).`:''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${bulk}</div>`);
    const rows=probs.map(p=>{
      const k=KIND[p.kind]||{}, chk=checks.get(k.check);
      const ex=(p.examples||[]).map(x=>`<div style="font-size:12px;padding:2px 0 2px 8px;border-left:2px solid var(--line);margin-top:3px">
        <b>${esc(x.who)}</b>${x.n>1?` · ${x.n}×`:''} — “${esc(x.reply)}”${x.customer?` <span style="color:var(--muted)">(customer: “${esc(x.customer)}”)</span>`:''}${safeUrl(x.url)?` <a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">Open chat</a>`:''}</div>`).join('');
      const acts=[k.check?`<button type="button" data-bh-retest="${esc(k.check)}" style="padding:2px 8px;font-size:11px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:inherit;cursor:pointer">↻ Re-test</button>`:''];
      if(S.canEdit&&k.check) acts.push(chk?.cleared
        ?`<button type="button" data-bh-unclear="${esc(k.check)}" style="padding:2px 8px;font-size:11px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:inherit;cursor:pointer">↩ Undo clear</button>`
        :`<button type="button" data-bh-clear="${esc(k.check)}" style="padding:2px 8px;font-size:11px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:inherit;cursor:pointer">✓ Clear 7 days</button>`);
      return `<div style="padding:8px 0;border-top:1px solid var(--line)">
        <div style="display:flex;gap:8px;align-items:center"><span>${k.icon||'•'}</span><b style="text-transform:capitalize">${esc(p.label)}</b>
          <span class="badge ${p.hours?'red':'warn'}" style="font-size:10px">${p.count} repl(ies) · ${p.hours} hour(s)</span>
          ${chk?.cleared?'<span class="badge gray" style="font-size:10px">Cleared</span>':''}</div>
        ${ex}${fixSwitch(k.fix)}<div style="display:flex;gap:6px;margin-top:5px">${acts.join('')}</div></div>`;
    }).join('');
    return box('🩺 Problems found (7 days)', `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:4px">${bulk}</div>${rows}`);
  }

  function usageHtml(c){
    const u=c.usage, t=c.time||{};
    const staff=(t.staff_hours||[]).slice(0, 8).map(x=>`<div style="font-size:12px">${esc(x.agent)} — <b>${num(x.active_hours)} h</b></div>`).join('')||'<div class="s-note">No team replies in the inbox this week.</div>';
    const timeBox=box('⏱ Hours used & saved (7 days)', `<div style="display:flex;gap:8px;flex-wrap:wrap">
        ${tile('🤖 Hours saved by the bot', `${t.hours_saved??0} h`, `${num(t.bot_turns)} customer messages answered · ~3 min each`)}
        ${tile('👥 Team hours in the inbox', `${num(t.staff_total_hours)} h`, 'clock hours with a team reply')}
      </div><div style="margin-top:6px">${staff}</div>`);
    if(!u) return timeBox+box('💰 AI usage & charges', '<div class="s-note">Token tracking starts with the next AI reply.</div>');
    const row=(label, o)=>`<tr><td>${label}</td><td style="text-align:right">${num(o.calls)}</td><td style="text-align:right">${tok(o.in_tokens)}</td><td style="text-align:right">${tok(o.out_tokens)}</td><td style="text-align:right"><b>${usd(o.cost_usd)}</b>${o.unpriced_calls?' *':''}</td></tr>`;
    const tbl=(head, rows)=>`<table style="width:100%;font-size:12px;border-collapse:collapse;margin-top:6px"><thead><tr style="color:var(--muted);text-align:left"><th>${head}</th><th style="text-align:right">AI calls</th><th style="text-align:right">Tokens in</th><th style="text-align:right">Tokens out</th><th style="text-align:right">Charges</th></tr></thead><tbody>${rows}</tbody></table>`;
    const cap=c.ai_cap?`<div class="s-note">Daily AI limit is on: ${num(c.ai_cap.per_day)} AI calls a day.</div>`:'<div class="s-note">Tip: switch on daily limits in Persona & Tone → Answer quality to cap AI cost.</div>';
    return timeBox+box('💰 AI usage & charges', `<div style="display:flex;gap:8px;flex-wrap:wrap">
        ${tile('Today', usd(u.today.cost_usd), `${tok(u.today.tokens)} tokens · ${num(u.today.calls)} calls`)}
        ${tile('Last 7 days', usd(u.d7.cost_usd), `${tok(u.d7.tokens)} tokens · ${num(u.d7.calls)} calls`)}
        ${tile('Last 30 days', usd(u.d30.cost_usd), `${tok(u.d30.tokens)} tokens · ${num(u.d30.calls)} calls`)}
      </div>
      ${tbl('Model (30 days)', u.by_model.map(m=>row(esc(m.model), m)).join('')||'<tr><td colspan="5" class="s-note">No AI calls yet.</td></tr>')}
      ${tbl('Used for (30 days)', u.by_caller.map(m=>row(esc(m.caller), m)).join(''))}
      <div class="s-note" style="margin-top:6px">${esc(c.usage_note||'')}${u.d30.unpriced_calls?' * Some calls used a model without a list price, so they are not in the charges.':''}</div>${cap}`);
  }

  function testerHtml(c){
    const msgs=S.chat.map(m=>`<div style="display:flex;${m.role==='user'?'justify-content:flex-end':''};margin:4px 0">
      <div style="max-width:80%;padding:6px 10px;border-radius:10px;font-size:13px;white-space:pre-wrap;${m.role==='user'?'background:#dcf8c6;color:#111':'background:var(--card);border:1px solid var(--line)'}">${esc(m.content)}
      ${m.flags?.length?`<div style="font-size:11px;color:#b45309;margin-top:3px">⚠ ${esc(m.flags.join(', '))}</div>`:''}${m.ms?`<div style="font-size:10px;color:var(--muted)">${(m.ms/1000).toFixed(1)} s</div>`:''}</div></div>`).join('')
      ||'<div class="s-note" style="text-align:center;padding:20px 0">Type a message the way a customer would. The real AI answers with your prompt and Knowledge Base — nothing is sent to WhatsApp.</div>';
    const tests=(S.tests||[]).map(t=>`<div style="padding:6px 0;border-top:1px solid var(--line);font-size:12px">
      <div style="display:flex;gap:6px;align-items:center">${t.last_pass===true?'✅':t.last_pass===false?'❌':'⚪'} <b>${esc(t.question)}</b>
        ${S.canEdit?`<button type="button" data-bh-tdel="${t.id}" style="margin-left:auto;border:0;background:none;color:var(--muted);cursor:pointer" title="Remove">✕</button>`:''}</div>
      ${t.expect?`<div style="color:var(--muted)">Must say: ${esc(t.expect.split('\n').join(' · '))}</div>`:''}
      ${t.forbid?`<div style="color:var(--muted)">Must not say: ${esc(t.forbid.split('\n').join(' · '))}</div>`:''}
      ${t.last_reasons?.length?`<div style="color:#b91c1c">${esc(t.last_reasons.join(', '))}</div>`:''}
      ${t.last_reply?`<div style="color:var(--muted)">Last answer: “${esc(t.last_reply.slice(0, 200))}”${t.last_run_at?` · ${esc(new Date(t.last_run_at).toLocaleString())}`:''}</div>`:''}</div>`).join('');
    const form=S.canEdit&&(S.tests||[]).length<(c.max_test_cases||10)?`<div style="display:grid;gap:6px;margin-top:8px">
        <input id="bhTq" placeholder="Customer question, e.g. How much is the Dubai visa?" style="padding:6px 8px;border:1px solid var(--line);border-radius:8px">
        <input id="bhTe" placeholder="The answer must say… (one per line or comma-separated, optional)" style="padding:6px 8px;border:1px solid var(--line);border-radius:8px">
        <input id="bhTf" placeholder="The answer must NOT say… (optional)" style="padding:6px 8px;border:1px solid var(--line);border-radius:8px">
        <div>${btn('data-bh-tadd','➕ Save test question')}</div></div>`:'';
    return box('🧪 Chat tester', `<div id="bhChatLog" style="max-height:300px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:6px 8px;background:var(--bg,#f8fafc)">${msgs}</div>
      <div style="display:flex;gap:6px;margin-top:6px"><input id="bhChatIn" placeholder="Message the bot as a customer…" style="flex:1;padding:7px 9px;border:1px solid var(--line);border-radius:8px">
        ${btn('data-bh-send','Send')}${btn('data-bh-reset','Restart', true)}${S.canEdit&&S.chat.some(m=>m.role==='user')?btn('data-bh-save','Save as test', true):''}</div>`,
      '<span class="s-note">Real AI · nothing is sent to WhatsApp</span>')
      +box(`📋 Saved test questions <span class="badge gray" style="font-size:10px">${(S.tests||[]).length}/${c.max_test_cases||10}</span>`,
        `<div class="s-note">Asked every day by the health check. Each run counts as a test hour; a wrong answer is an affected hour.</div>${tests}${form}`,
        S.canEdit&&(S.tests||[]).length?btn('data-bh-trun','▶ Run all now', true):'');
  }

  function staffHtml(c){
    const st=c.staff;
    if(!st) return box('✍️ Team writing quality (inbox, 7 days)', '<div class="s-note">The inbox history is not available.</div>');
    if(!st.length) return box('✍️ Team writing quality (inbox, 7 days)', '<div class="s-note">No team replies in the inbox this week.</div>');
    const rows=st.map(a=>`<tr style="border-top:1px solid var(--line)">
      <td><b>${esc(a.name||a.agent)}</b><div style="font-size:11px;color:var(--muted)">${esc(a.agent)}</div></td>
      <td style="text-align:right">${num(a.messages)}</td>
      <td style="text-align:center"><b style="color:${GRADE_COLOR[a.grade]||'inherit'}">${esc(a.grade)}</b> ${a.writing_score}</td>
      <td style="text-align:right">${a.polite_pct}%</td>
      <td style="text-align:right">${a.median_response_min==null?'—':a.median_response_min<60?a.median_response_min+' min':(a.median_response_min/60).toFixed(1)+' h'}</td>
      <td>${a.top_issues.map(i=>`${esc(i.issue)} (${i.n})`).join(', ')||'—'}</td></tr>
      ${a.weakest.length?`<tr><td colspan="6" style="font-size:11px;color:var(--muted);padding:0 0 6px 10px">${a.weakest.map(w=>`“${esc(w.text)}” — ${esc(w.issues.join(', '))}`).join('<br>')}</td></tr>`:''}`).join('');
    return box('✍️ Team writing quality (inbox, 7 days)', `<table style="width:100%;font-size:12px;border-collapse:collapse">
      <thead><tr style="color:var(--muted);text-align:left"><th>Team member</th><th style="text-align:right">Replies</th><th style="text-align:center">Writing</th><th style="text-align:right">Polite</th><th style="text-align:right">Typical reply time</th><th>Most common issues</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <div class="s-note" style="margin-top:6px">Checks spelling, all caps, text-speak, one-word replies to questions, greeting, punctuation and answering in the customer's language.</div>`);
  }

  function render(){
    const el=$id('botHealthCard'); if(!el) return;
    if(S.loading&&!S.card){ el.innerHTML='<div class="s-note">Loading the bot health card…</div>'; return; }
    if(S.error&&!S.card){ el.innerHTML=`<div class="s-note">Bot health card unavailable: ${esc(S.error)} <a href="#" data-bh-reload>Try again</a></div>`; wire(el); return; }
    const c=S.card; if(!c) { el.innerHTML=''; return; }
    // A background refresh must not wipe what the user is typing.
    const keep=['bhChatIn','bhTq','bhTe','bhTf'].map(id=>[id, $id(id)?.value||'']), focused=document.activeElement?.id;
    el.innerHTML=headerHtml(c)+problemsHtml(c)+usageHtml(c)+testerHtml(c)+staffHtml(c);
    for(const [id, v] of keep){ const i=$id(id); if(i&&v&&!i.value) i.value=v; }
    wire(el);
    if(focused&&keep.some(([id])=>id===focused)) $id(focused)?.focus();
    const log=$id('bhChatLog'); if(log) log.scrollTop=log.scrollHeight;
  }

  async function act(fn, b){ if(b) b.disabled=true; try{ await fn(); }catch(e){ showToast?.(e.message,'err'); } finally{ if(b) b.disabled=false; } }
  const refreshAll=async()=>{ await load(); window.renderHealthResults?.(); };
  async function send(){
    const inp=$id('bhChatIn'); const text=String(inp?.value||'').trim(); if(!text) return;
    S.chat.push({role:'user', content:text}); inp.value=''; render(); if($id('bhChatIn')) $id('bhChatIn').value='';
    try{
      const d=await api('/health/bot-chat',{method:'POST', body:JSON.stringify({message:text, history:S.chat.slice(0,-1).map(m=>({role:m.role, content:m.content}))})});
      S.chat.push({role:'assistant', content:d.reply+(d.options?.length?`\n[${d.options.join(' | ')}]`:''), flags:d.flags, ms:d.ms});
    }catch(e){ S.chat.push({role:'assistant', content:'⚠ '+e.message}); }
    render(); $id('bhChatIn')?.focus();
  }
  function wire(el){
    el.querySelector('[data-bh-reload]')?.addEventListener('click',e=>{ e.preventDefault(); load(); });
    el.querySelectorAll('[data-bh-fix]').forEach(b=>b.addEventListener('change',()=>act(async()=>{
      const d=await api('/health/fixes',{method:'POST', body:JSON.stringify({fix:b.dataset.bhFix, on:b.checked})});
      S.fixes=d.fixes||S.fixes; showToast?.(`${S.fixes[b.dataset.bhFix]?.label||'Fix'} ${b.checked?'switched on':'switched off'}.`); render(); window.renderHealthResults?.();
    }, b).catch(()=>{ b.checked=!b.checked; })));
    el.querySelector('[data-bh-fixall]')?.addEventListener('click',e=>{ if(!confirm('Switch on the fix for every bot problem found this week?')) return; act(async()=>{
      const ids=[...new Set((S.card?.problems||[]).map(p=>KIND[p.kind]?.fix).filter(Boolean))];
      const d=await api('/health/fix-all',{method:'POST', body:JSON.stringify({fixes:ids})});
      showToast?.(d.switched_on?.length?`Switched on ${d.switched_on.length} fix(es).`:'Every fix is already on.'); await refreshAll();
    }, e.currentTarget); });
    el.querySelector('[data-bh-retestall]')?.addEventListener('click',e=>act(async()=>{ await api('/health/run',{method:'POST', body:JSON.stringify({keys:BOT_CHECKS})}); showToast?.('Bot checks re-tested.'); await refreshAll(); }, e.currentTarget));
    el.querySelector('[data-bh-clearall]')?.addEventListener('click',e=>{ if(!confirm('Mark every bot problem as resolved for 7 days?')) return; act(async()=>{
      const keys=[...new Set((S.card?.problems||[]).map(p=>KIND[p.kind]?.check).filter(Boolean))];
      await api('/health/clear',{method:'POST', body:JSON.stringify({keys, days:7})}); showToast?.('Cleared for 7 days.'); await refreshAll();
    }, e.currentTarget); });
    el.querySelectorAll('[data-bh-retest]').forEach(b=>b.addEventListener('click',()=>act(async()=>{ await api('/health/run',{method:'POST', body:JSON.stringify({keys:[b.dataset.bhRetest]})}); showToast?.('Re-tested.'); await refreshAll(); }, b)));
    el.querySelectorAll('[data-bh-clear]').forEach(b=>b.addEventListener('click',()=>act(async()=>{ await api('/health/clear',{method:'POST', body:JSON.stringify({keys:[b.dataset.bhClear], days:7})}); showToast?.('Cleared for 7 days.'); await refreshAll(); }, b)));
    el.querySelectorAll('[data-bh-unclear]').forEach(b=>b.addEventListener('click',()=>act(async()=>{ await api('/health/clear',{method:'POST', body:JSON.stringify({keys:[b.dataset.bhUnclear], days:0})}); showToast?.('Counted again.'); await refreshAll(); }, b)));
    el.querySelector('[data-bh-send]')?.addEventListener('click',send);
    $id('bhChatIn')?.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); send(); } });
    el.querySelector('[data-bh-reset]')?.addEventListener('click',()=>{ S.chat=[]; render(); });
    el.querySelector('[data-bh-save]')?.addEventListener('click',()=>{
      const last=[...S.chat].reverse().find(m=>m.role==='user');
      const q=$id('bhTq'); if(q&&last){ q.value=last.content; $id('bhTe')?.focus(); q.scrollIntoView({behavior:'smooth', block:'center'}); }
    });
    const lines=v=>String(v||'').split(/\n|,/).map(x=>x.trim()).filter(Boolean).join('\n');
    el.querySelector('[data-bh-tadd]')?.addEventListener('click',e=>act(async()=>{
      const d=await api('/health/bot-tests',{method:'POST', body:JSON.stringify({question:$id('bhTq').value, expect:lines($id('bhTe').value), forbid:lines($id('bhTf').value)})});
      S.tests=d.cases; showToast?.('Test question saved — it runs with every health check.'); render();
    }, e.currentTarget));
    el.querySelectorAll('[data-bh-tdel]').forEach(b=>b.addEventListener('click',()=>{ if(!confirm('Remove this test question?')) return; act(async()=>{
      const d=await api('/health/bot-tests?id='+encodeURIComponent(b.dataset.bhTdel),{method:'DELETE'}); S.tests=d.cases; render();
    }, b); }));
    el.querySelector('[data-bh-trun]')?.addEventListener('click',e=>act(async()=>{
      const d=await api('/health/bot-tests/run',{method:'POST', body:'{}'}); S.tests=d.cases;
      const f=d.cases.filter(x=>x.last_pass===false).length;
      showToast?.(`Asked ${d.ran} question(s): ${d.ran-f} passed, ${f} failed.`, f?'err':undefined); await load();
    }, e.currentTarget));
  }

  // force: reload even if loaded a moment ago (after a run, clear or fix).
  window.renderBotHealthCard=function(force){
    if(!$id('botHealthCard')) return;
    if(force||!S.card||Date.now()-S.loadedAt>5*60*1000) load(); else render();
  };
})();
