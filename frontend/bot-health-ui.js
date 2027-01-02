/* Settings → Integrations → 🤖 Bot Health Card (below 🩺 Health Check).
   Reads GET /health/bot-card and shows, for a chatbot account (laid out as a client-ready report):
     • grade ring with the two halves of the score, and "Path to grade B" — what has to move
     • "Fix these first": each problem with Why / Example / Fix, a one-click fix and Test in chat tester
     • ⏱ Reply speed: a gauge for the typical reply time and the last 10 replies, each split into
       getting ready / AI / sending, with the reason it took that long and how to make it faster
     • Bot switches and Setup checks (to fix, optional, passing)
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

  // ── Look: one stylesheet, injected once (works in light and dark: surfaces use the dashboard vars) ──
  const CSS=`
  #botHealthCard{--bh-teal:#0f766e;--bh-teal-soft:#e6f4f1;--bh-red:#b42318;--bh-red-soft:#fdece9;--bh-amber:#b45309;--bh-amber-soft:#fef3e2;--bh-green:#15803d;--bh-ink:#0f1f1d}
  #botHealthCard .bh-card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-bottom:14px}
  #botHealthCard .bh-h{font-size:15px;font-weight:800;margin:0 0 10px;display:flex;align-items:center;gap:8px}
  #botHealthCard .bh-h small{margin-left:auto;font-weight:400;font-size:12px;color:var(--muted)}
  #botHealthCard .bh-top{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px}
  @media(max-width:860px){#botHealthCard .bh-top,#botHealthCard .bh-two{grid-template-columns:1fr}}
  #botHealthCard .bh-ring{width:96px;height:96px;flex:none;border-radius:50%;border:6px solid currentColor;display:flex;flex-direction:column;align-items:center;justify-content:center}
  #botHealthCard .bh-ring b{font-size:34px;line-height:1;font-weight:900}
  #botHealthCard .bh-ring span{font-size:12px;color:var(--muted);margin-top:2px}
  #botHealthCard .bh-bar{height:6px;border-radius:6px;background:var(--line);overflow:hidden;margin:4px 0 10px}
  #botHealthCard .bh-bar i{display:block;height:100%;border-radius:6px}
  #botHealthCard .bh-row{display:flex;justify-content:space-between;font-size:12px;color:var(--muted)}
  #botHealthCard .bh-row b{color:inherit}
  #botHealthCard .bh-path{background:var(--bh-ink);color:#e7f1ef;border-radius:14px;padding:18px 20px}
  #botHealthCard .bh-path .bh-k{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8fd3c7;font-weight:700}
  #botHealthCard .bh-path h3{font-size:16px;line-height:1.35;margin:8px 0 12px;color:#fff}
  #botHealthCard .bh-path ol{list-style:none;margin:0;padding:0;display:grid;gap:8px;font-size:13px}
  #botHealthCard .bh-path li{display:flex;gap:10px;align-items:flex-start}
  #botHealthCard .bh-path li i{font-style:normal;flex:none;width:20px;height:20px;border-radius:50%;background:#24403c;font-size:11px;display:flex;align-items:center;justify-content:center}
  #botHealthCard .bh-sec{display:flex;align-items:baseline;gap:8px;margin:4px 2px 10px}
  #botHealthCard .bh-sec h2{font-size:17px;font-weight:800;margin:0}
  #botHealthCard .bh-sec small{margin-left:auto;color:var(--muted);font-size:12px}
  #botHealthCard .bh-prob{display:grid;grid-template-columns:34px 1fr 190px;gap:14px;align-items:start}
  @media(max-width:720px){#botHealthCard .bh-prob{grid-template-columns:34px 1fr}#botHealthCard .bh-prob .bh-acts{grid-column:2}}
  #botHealthCard .bh-num{width:30px;height:30px;border-radius:50%;background:var(--bh-red-soft);color:var(--bh-red);font-weight:800;display:flex;align-items:center;justify-content:center}
  #botHealthCard .bh-chip{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;background:var(--bh-red-soft);color:var(--bh-red);font-weight:600;white-space:nowrap}
  #botHealthCard .bh-chip.ok{background:var(--bh-teal-soft);color:var(--bh-teal)}
  #botHealthCard .bh-chip.amber{background:var(--bh-amber-soft);color:var(--bh-amber)}
  #botHealthCard .bh-chip.gray{background:var(--line);color:var(--muted)}
  #botHealthCard .bh-kv{display:grid;grid-template-columns:84px 1fr;gap:4px 12px;font-size:13px;margin-top:8px}
  #botHealthCard .bh-kv dt{color:var(--muted)}#botHealthCard .bh-kv dd{margin:0}
  #botHealthCard .bh-acts{display:grid;gap:8px}
  #botHealthCard .bh-btn{display:block;width:100%;text-align:center;padding:9px 12px;border-radius:9px;font-size:13px;font-weight:600;cursor:pointer;border:1px solid var(--line);background:var(--card);color:inherit;text-decoration:none}
  #botHealthCard .bh-btn.pri{background:var(--bh-teal);border-color:var(--bh-teal);color:#fff}
  #botHealthCard .bh-btn.sm{display:inline-block;width:auto;padding:5px 12px;font-size:12px}
  #botHealthCard .bh-btn:disabled{opacity:.55;cursor:default}
  #botHealthCard .bh-link{border:0;background:none;color:var(--muted);font-size:12px;cursor:pointer;padding:0;text-decoration:underline}
  #botHealthCard .bh-two{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.4fr);gap:14px}
  #botHealthCard .bh-sw{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--line)}
  #botHealthCard .bh-sw:first-of-type{border-top:0}
  #botHealthCard .bh-sw div{flex:1;font-size:13px;font-weight:600}#botHealthCard .bh-sw div small{display:block;font-weight:400;font-size:11px;color:var(--muted)}
  #botHealthCard .bh-tg{position:relative;width:40px;height:22px;flex:none}
  #botHealthCard .bh-tg input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;z-index:1}
  #botHealthCard .bh-tg span{position:absolute;inset:0;border-radius:22px;background:var(--line);transition:.15s}
  #botHealthCard .bh-tg span:after{content:"";position:absolute;width:16px;height:16px;border-radius:50%;background:#fff;top:3px;left:3px;transition:.15s;box-shadow:0 1px 2px rgba(0,0,0,.25)}
  #botHealthCard .bh-tg input:checked+span{background:var(--bh-teal)}#botHealthCard .bh-tg input:checked+span:after{left:21px}
  #botHealthCard .bh-tg input:disabled{cursor:default}
  #botHealthCard .bh-chk{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--line);font-size:13px}
  #botHealthCard .bh-chk:first-of-type{border-top:0}
  #botHealthCard .bh-chk div{flex:1;min-width:0}#botHealthCard .bh-chk div small{display:block;color:var(--muted);font-size:11px}
  #botHealthCard .bh-pass{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  #botHealthCard .bh-strip{display:flex;gap:4px;align-items:flex-end;margin-top:12px}
  #botHealthCard .bh-meter-top{display:grid;grid-template-columns:200px 1fr;gap:18px;align-items:center;margin-bottom:6px}
  @media(max-width:640px){#botHealthCard .bh-meter-top{grid-template-columns:1fr}}
  #botHealthCard .bh-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
  #botHealthCard .bh-stat{border:1px solid var(--line);border-radius:10px;padding:8px 10px}
  #botHealthCard .bh-stat small{display:block;font-size:11px;color:var(--muted)}#botHealthCard .bh-stat b{font-size:18px}
  #botHealthCard .bh-msg{display:grid;grid-template-columns:22px 1fr 64px;gap:10px;padding:12px 0;border-top:1px solid var(--line);align-items:start}
  #botHealthCard .bh-dot{width:10px;height:10px;border-radius:50%;margin-top:5px}
  #botHealthCard .bh-q{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #botHealthCard .bh-q small{font-weight:400;color:var(--muted)}
  #botHealthCard .bh-tbar{position:relative;display:flex;height:10px;border-radius:5px;background:var(--line);margin:7px 0 6px;overflow:visible}
  #botHealthCard .bh-tbar i{display:block;height:100%}#botHealthCard .bh-tbar i:first-child{border-radius:5px 0 0 5px}
  #botHealthCard .bh-tbar em{position:absolute;top:-3px;bottom:-3px;border-left:2px dashed var(--bh-red);opacity:.6}
  #botHealthCard .bh-sec-t{font-size:16px;font-weight:800;text-align:right}
  #botHealthCard .bh-why{font-size:12px;display:grid;grid-template-columns:36px 1fr;gap:2px 8px}
  #botHealthCard .bh-why dt{color:var(--muted)}#botHealthCard .bh-why dd{margin:0}
  #botHealthCard .bh-legend{display:flex;gap:14px;font-size:11px;color:var(--muted);flex-wrap:wrap}
  #botHealthCard .bh-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
  #botHealthCard table{width:100%;font-size:12px;border-collapse:collapse}#botHealthCard th{font-weight:600}
  #botHealthCard .bh-tiles{display:flex;gap:8px;flex-wrap:wrap}
  #botHealthCard .bh-tile{flex:1;min-width:120px;border:1px solid var(--line);border-radius:10px;padding:8px 10px}
  #botHealthCard .bh-tile small{display:block;font-size:11px;color:var(--muted)}#botHealthCard .bh-tile b{font-size:20px;font-weight:800}`;
  function ensureCss(){
    if(document.getElementById('bhCss')) return;
    const st=document.createElement('style'); st.id='bhCss'; st.textContent=CSS; document.head.appendChild(st);
  }

  const box=(title, body, extra='')=>`<div class="bh-card"><div class="bh-h">${title}${extra?`<small>${extra}</small>`:''}</div>${body}</div>`;
  const tile=(label, value, sub='', color='')=>`<div class="bh-tile"><small>${label}</small><b ${color?`style="color:${color}"`:''}>${value}</b>${sub?`<small>${sub}</small>`:''}</div>`;
  const btn=(attr, label, muted=false)=>`<button type="button" class="bh-btn sm ${muted?'':'pri'}" ${attr}>${label}</button>`;
  const sec=ms=>ms==null?'—':ms<10000?`${(ms/1000).toFixed(1)} s`:`${Math.round(ms/1000)} s`;
  const ago=t=>{ const m=Math.round((Date.now()-Date.parse(t))/60000); return !Number.isFinite(m)?'':m<1?'just now':m<60?`${m} min ago`:m<1440?`${Math.round(m/60)} h ago`:`${Math.round(m/1440)} d ago`; };

  // What each problem means, why it happens and what fixes it, in the client's words.
  const ADVICE={
    repeat:{why:'The same answer, welcome line or catalogue prompt goes out more than once in a chat.', fix:'Switch on "Stop repeating answers". Send the catalogue only when the customer asks to see products.'},
    robotic:{why:'Replies use stock phrases ("Thank you for reaching out", "As an AI…") or too many emojis.', fix:'Switch on "Make replies sound human" — one emoji at most, no stock phrases.'},
    asked_twice:{why:'The bot asks for details the customer already gave (dates, people, destination).', fix:'Switch on "Never ask twice".'},
    fallback:{why:'The bot said it didn\'t understand, usually because the answer is not in the Knowledge Base.', fix:'Add the missing answers to the Knowledge Base and switch on "Hand over after a second miss".'},
    dead_end:{why:'Replies like "Ok" or "Noted" leave the customer with nothing to do next.', fix:'Switch on "Always give a next step".'},
    leak:{why:'Internal notes or instructions were sent to the customer.', fix:'Remove internal notes from the business prompt, then test in the chat tester.'},
    ai_error:{why:'The AI gave no answer, so a holding message went out instead.', fix:'Check the AI key in Persona & Tone and switch on "Safe answer when the AI fails".'},
    wrong_language:{why:'The customer wrote in one script (for example Malayalam in English letters) and the bot answered in another.', fix:'Switch on "Reply in the customer\'s language" and give fixed welcome messages a version in each language.'},
    not_delivered:{why:'WhatsApp refused or failed to deliver the reply.', fix:'Check the WhatsApp number and connection in Settings → Integrations, then press Retry in the inbox.'},
    slow:{why:'Replies took longer than 30 seconds.', fix:'See "Reply speed" below for the reason on each message. Filling the Knowledge Base is the usual fix.'},
  };
  const GRADE_AT={D:60, C:70, B:80, A:90, 'A+':95};
  const NEXT={F:'B', D:'B', C:'B', B:'A', A:'A+'};

  function headerHtml(c){
    const s=c.score||{}, h=c.hours||{};
    const color=GRADE_COLOR[s.grade]||GRADE_COLOR['—'];
    const barColor=v=>v==null?'var(--muted)':v>=80?'var(--bh-teal)':v>=60?'#ca8a04':'var(--bh-red)';
    const need=Math.max(0, (h.min_test_hours||10)-(h.tested_hours||0));
    const max=Math.max(1, ...(h.per_day||[]).map(d=>d.tested));
    const strip=(h.per_day||[]).map(d=>{
      const hh=Math.round(34*d.tested/max), bad=d.tested?Math.round(hh*d.affected/d.tested):0;
      return `<div title="${esc(d.day)}: ${d.tested} test hour(s), ${d.affected} affected" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px">
        <div style="height:34px;width:100%;max-width:22px;display:flex;flex-direction:column;justify-content:flex-end">
          <div style="height:${hh-bad}px;background:var(--bh-teal);border-radius:3px 3px 0 0"></div><div style="height:${bad}px;background:var(--bh-red);${hh-bad?'':'border-radius:3px 3px 0 0'}"></div></div>
        <div style="font-size:10px;color:var(--muted)">${esc(String(d.day).slice(5))}</div></div>`;
    }).join('');
    const headline=h.tested_hours?`${esc(s.grade_label||'Not graded')} — ${num(h.affected_hours)} of ${num(h.tested_hours)} hours had a problem`:`${esc(s.grade_label||'Not graded')} — no bot activity yet`;
    const left=`<div class="bh-card" style="margin:0">
      <div style="display:flex;gap:18px;align-items:center">
        <div class="bh-ring" style="color:${color}"><b>${esc(s.grade||'—')}</b><span>${s.score==null?'no data':`${s.score} / 100`}</span></div>
        <div style="flex:1;min-width:0">
          <div style="font-size:16px;font-weight:800;margin-bottom:8px">${headline}${s.provisional?' <span class="bh-chip amber">Provisional</span>':''}</div>
          <div class="bh-row"><span>Healthy hours (half the grade)</span><b style="color:${barColor(s.hour_score)}">${s.hour_score==null?'—':s.hour_score+'%'}</b></div>
          <div class="bh-bar"><i style="width:${s.hour_score||0}%;background:${barColor(s.hour_score)}"></i></div>
          <div class="bh-row"><span>Setup checks (half the grade)</span><b style="color:${barColor(s.check_score)}">${s.check_score==null?'—':s.check_score+' / 100'}</b></div>
          <div class="bh-bar" style="margin-bottom:0"><i style="width:${s.check_score||0}%;background:${barColor(s.check_score)}"></i></div>
        </div></div>
      <div class="bh-strip">${strip}</div>
      <div class="bh-row" style="margin-top:8px"><span>🧪 Test hours ${num(h.tested_hours)} (min ${h.min_test_hours||10}) · 💬 ${num(c.kinds?.turns)} replies</span><span>■ <span style="color:var(--bh-teal)">healthy</span> ■ <span style="color:var(--bh-red)">had a problem</span></span></div>
      ${s.provisional?`<div class="s-note" style="color:var(--bh-amber);margin-top:6px">Needs ${need} more test hour(s) for a full grade. Save test questions in the chat tester so the bot is tested every day.</div>`:''}
      ${c.bot_on?'':'<div class="s-note" style="color:var(--bh-red);margin-top:6px">Bot replies are turned off for this account.</div>'}
    </div>`;
    return `<div class="bh-top">${left}${pathHtml(c)}</div>`;
  }

  // "Path to grade B": what has to move, in plain words.
  function pathHtml(c){
    const s=c.score||{}, h=c.hours||{}, n=(c.problems||[]).length;
    if(s.grade==='A+') return `<div class="bh-path"><div class="bh-k">Top grade</div><h3>Excellent — keep it here.</h3>
      <ol><li><i>1</i>Keep your saved test questions running every day.</li><li><i>2</i>Re-check after you change the prompt or the Knowledge Base.</li></ol></div>`;
    const target=NEXT[s.grade]||'B', goal=GRADE_AT[target];
    let line;
    if(s.score==null) line='Let the bot answer customers (or save test questions) so it can be graded.';
    else if(s.check_score==null||s.hour_score==null) line=`Get the score from ${s.score} to ${goal}.`;
    else{
      let hourNeed=Math.ceil(2*goal-s.check_score), checkNeed=null;
      if(hourNeed>100){ checkNeed=2*goal-100; hourNeed=100; }
      const hoursPart=hourNeed>s.hour_score?`Healthy hours must rise from ${s.hour_score}% to about ${hourNeed}%.`:'Healthy hours are already high enough.';
      const checkPart=checkNeed!=null&&checkNeed>s.check_score?` Setup checks must rise from ${s.check_score} to ${checkNeed}.`:s.check_score>=80?' Setup checks are already fine.':'';
      line=hoursPart+checkPart;
    }
    const steps=[n?`Fix the ${n===1?'problem':`${n} problems`} below — ${n===1?'it causes':'they cause'} almost every bad hour.`:'Fix the setup checks marked “To fix”.',
      'Test each fix in the chat tester and save it as a test.',
      `Wait — old bad hours drop out over ${h.days||7} days and the grade climbs.`];
    return `<div class="bh-path"><div class="bh-k">Path to grade ${esc(target)}</div><h3>${esc(line)}</h3>
      <ol>${steps.map((t, i)=>`<li><i>${i+1}</i><span>${esc(t)}</span></li>`).join('')}</ol></div>`;
  }

  function problemsHtml(c){
    const probs=c.problems||[];
    const checks=new Map((c.checks||[]).map(x=>[x.key, x]));
    const kbEmpty=(c.setup||[]).some(x=>x.key==='bot_kb'&&(x.status==='fail'||x.status==='warn'));
    const bulk=`${S.canEdit&&probs.some(p=>KIND[p.kind]?.fix&&!S.fixes?.[KIND[p.kind].fix]?.on)?btn('data-bh-fixall','🛠 Fix all bot issues'):''}
      ${btn('data-bh-retestall','↻ Re-test bot checks', true)}
      ${S.canEdit&&probs.length?btn('data-bh-clearall','✓ Clear all', true):''}`;
    const head=`<div class="bh-sec"><h2>Fix these first</h2><small>Ranked by bad hours caused, last ${c.hours?.days||7} days</small></div>`;
    if(!probs.length) return head+box('✅ No problems in the bot\'s replies this week', `<div style="display:flex;gap:6px;flex-wrap:wrap">${bulk}</div>`);
    const cards=probs.map((p, i)=>{
      const k=KIND[p.kind]||{}, chk=checks.get(k.check), adv=ADVICE[p.kind]||{why:'', fix:''};
      const fx=k.fix&&S.fixes?.[k.fix];
      const ex=(p.examples||[])[0];
      const why=p.kind==='slow'&&kbEmpty?`${adv.why} The Knowledge Base is empty, so the full product list is sent with every reply.`:adv.why;
      const more=(p.examples||[]).slice(1).map(x=>`<div style="font-size:12px;color:var(--muted);margin-top:2px">${esc(x.who)}${x.n>1?` · ${x.n}×`:''} — “${esc(x.reply)}”${safeUrl(x.url)?` <a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">Open chat</a>`:''}</div>`).join('');
      const primary=fx
        ?(fx.on?`<button type="button" class="bh-btn" disabled>✓ ${esc(fx.label)} is on</button>`
          :S.canEdit?`<button type="button" class="bh-btn pri" data-bh-fixon="${esc(k.fix)}">${esc(fx.label)}</button>`:'')
        :'';
      return `<div class="bh-card"><div class="bh-prob">
        <div class="bh-num">${i+1}</div>
        <div style="min-width:0">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-size:15px;text-transform:capitalize">${esc(p.label)}</b>
            <span class="bh-chip">${num(p.count)} repl${p.count===1?'y':'ies'} · ${num(p.hours)} hour${p.hours===1?'':'s'}</span>
            ${chk?.cleared?'<span class="bh-chip gray">Cleared</span>':''}</div>
          <dl class="bh-kv"><dt>Why</dt><dd>${esc(why)}</dd>
            ${ex?`<dt>Example</dt><dd>${ex.customer?`Customer: “${esc(ex.customer)}” → `:''}Bot: “${esc(ex.reply)}”${ex.n>1?` · sent ${ex.n}× in one chat`:''}${safeUrl(ex.url)?` <a href="${esc(safeUrl(ex.url))}" target="_blank" rel="noopener">Open chat</a>`:''}${more}</dd>`:''}
            <dt>Fix</dt><dd>${esc(adv.fix)}</dd></dl>
          <div style="display:flex;gap:14px;margin-top:8px">
            ${k.check?`<button type="button" class="bh-link" data-bh-retest="${esc(k.check)}">↻ Re-test</button>`:''}
            ${S.canEdit&&k.check?(chk?.cleared?`<button type="button" class="bh-link" data-bh-unclear="${esc(k.check)}">↩ Undo clear</button>`:`<button type="button" class="bh-link" data-bh-clear="${esc(k.check)}">✓ Clear 7 days</button>`):''}
          </div>
        </div>
        <div class="bh-acts">${primary}<button type="button" class="bh-btn" data-bh-try="${esc(ex?.customer||'')}">Test in chat tester</button></div>
      </div></div>`;
    }).join('');
    return head+cards+`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:-4px 0 14px">${bulk}</div>`;
  }

  // ⏱ Reply speed: a gauge for the typical reply, then the last 10 replies with why and fix.
  function gauge(ms){
    const cap=60000, v=Math.min(cap, ms||0), a=Math.PI*(1-v/cap);
    const pt=(r, ang)=>[100+r*Math.cos(ang), 100-r*Math.sin(ang)];
    const arc=(from, to, col)=>{ const [x1, y1]=pt(80, Math.PI*(1-from/cap)), [x2, y2]=pt(80, Math.PI*(1-to/cap)); return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A80 80 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" stroke="${col}" stroke-width="14" fill="none"/>`; };
    const [nx, ny]=pt(66, a);
    const col=ms==null?'var(--muted)':ms<=10000?'#15803d':ms<=30000?'#ca8a04':'#dc2626';
    return `<svg viewBox="0 0 200 118" width="200" role="img" aria-label="Typical reply time ${sec(ms)}">
      ${arc(0, 10000, '#16a34a')}${arc(10000, 30000, '#eab308')}${arc(30000, 60000, '#ef4444')}
      ${ms==null?'':`<line x1="100" y1="100" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><circle cx="100" cy="100" r="6" fill="currentColor"/>`}
      <text x="18" y="116" font-size="10" fill="#94a3b8">0 s</text><text x="160" y="116" font-size="10" fill="#94a3b8">60 s+</text>
      <text x="100" y="82" text-anchor="middle" font-size="20" font-weight="800" fill="${col}">${sec(ms)}</text></svg>`;
  }
  function speedHtml(c){
    const r=c.recent;
    if(!r) return '';
    const items=r.items||[], sm=r.summary||{};
    if(!items.length) return box('⏱ Reply speed — last 10 replies', '<div class="s-note">No customer messages answered by the bot yet.</div>');
    const scale=Math.max(sm.slow_ms||30000, sm.slowest_ms||0)*1.05;
    const pct=ms=>`${Math.max(0, 100*ms/scale).toFixed(1)}%`;
    const COL={fast:'#16a34a', ok:'#ca8a04', slow:'#dc2626', unknown:'#94a3b8'};
    const rows=items.map(x=>{
      const t=x.total_ms;
      const bar=t==null?'<div class="bh-tbar"></div>':`<div class="bh-tbar" title="Getting ready ${sec(x.before_ms)} · AI ${sec(x.ai_ms)} · Sending ${sec(x.after_ms)}">
        <i style="width:${pct(x.before_ms)};background:#94a3b8"></i><i style="width:${pct(x.ai_ms)};background:var(--bh-teal)"></i><i style="width:${pct(x.after_ms)};background:#f59e0b;border-radius:0 5px 5px 0"></i>
        <em style="left:${pct(sm.slow_ms||30000)}" title="30 s limit"></em></div>`;
      const reasons=(x.reasons||[]).slice(0, 3).map(y=>`<dt>Why</dt><dd>${esc(y.why)}</dd><dt>Fix</dt><dd style="color:${y.kind==='ok'?'var(--muted)':'var(--bh-teal)'};font-weight:${y.kind==='ok'?400:600}">${esc(y.fix)}</dd>`).join('');
      return `<div class="bh-msg">
        <div class="bh-dot" style="background:${COL[x.speed]||COL.unknown}"></div>
        <div style="min-width:0">
          <div class="bh-q">“${esc(x.customer)}” <small>· ${esc(x.who||'')} · ${esc(ago(x.at))}${safeUrl(x.url)?` · <a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">Open chat</a>`:''}</small></div>
          ${bar}
          <dl class="bh-why">${reasons}</dl>
        </div>
        <div class="bh-sec-t" style="color:${COL[x.speed]||COL.unknown}">${sec(t)}${x.attempts?.length>1?`<div style="font-size:10px;font-weight:400;color:var(--muted)">${x.attempts.length} AI tries</div>`:''}</div>
      </div>`;
    }).join('');
    return `<div class="bh-card" data-bh-speed>
      <div class="bh-h">⏱ Reply speed — last ${items.length} replies<small>under 10 s is fast · over 30 s counts as a problem</small></div>
      <div class="bh-meter-top">
        <div style="text-align:center">${gauge(sm.median_ms)}<div style="font-size:12px;color:var(--muted)">Typical reply time</div></div>
        <div>
          <div class="bh-stats">
            <div class="bh-stat"><small>Typical</small><b>${sec(sm.median_ms)}</b></div>
            <div class="bh-stat"><small>Slowest</small><b>${sec(sm.slowest_ms)}</b></div>
            <div class="bh-stat"><small>Fast (≤ 10 s)</small><b style="color:#15803d">${num(sm.fast)}</b></div>
            <div class="bh-stat"><small>Slow (&gt; 30 s)</small><b style="color:${sm.slow?'#dc2626':'inherit'}">${num(sm.slow)}</b></div>
          </div>
          <div class="bh-legend" style="margin-top:10px"><span><i style="background:#94a3b8"></i>Getting ready</span><span><i style="background:var(--bh-teal)"></i>AI writing</span><span><i style="background:#f59e0b"></i>Checks &amp; sending</span><span><i style="border-left:2px dashed var(--bh-red);width:0;height:10px"></i>30 s limit</span></div>
        </div>
      </div>
      ${rows}</div>`;
  }

  // Bot switches (the fixes that change how the bot writes) and the setup checks from the last run.
  const SWITCH_DESC={bot_language_rule:'Manglish in, Manglish out', bot_no_repeat:'No same sentence twice in a chat', bot_facts_only:'Prices and policies from Knowledge Base',
    bot_fallback_handover:'A person takes over after 2 “didn\'t understand”', bot_humanize:'One emoji max, no stock phrases', bot_no_repeat_ask:'Never asks for details already given',
    bot_next_step:'Every reply ends with what to do next', bot_ai_error_path:'A safe answer when the AI fails'};
  function switchesHtml(){
    const ids=Object.keys(S.fixes||{}).filter(id=>/^bot_/.test(id));
    if(!ids.length) return box('Bot switches', '<div class="s-note">No switches for this account.</div>');
    const rows=ids.map(id=>{ const f=S.fixes[id];
      return `<label class="bh-sw"><div>${esc(f.label)}<small>${esc(SWITCH_DESC[id]||f.desc||'')}</small></div>
        <span class="bh-tg"><input type="checkbox" data-bh-fix="${esc(id)}" ${f.on?'checked':''} ${S.canEdit?'':'disabled'} aria-label="${esc(f.label)}"><span></span></span></label>`; }).join('');
    return box('Bot switches', rows, S.canEdit?'':'owner or admin can change');
  }
  function setupHtml(c){
    const all=(c.setup&&c.setup.length?c.setup:c.checks)||[];
    const fixByCheck=new Map(Object.entries(S.fixes||{}).filter(([, f])=>f.check).map(([id, f])=>[f.check, {id, ...f}]));
    const toFix=all.filter(x=>x.status==='fail'||x.status==='warn');
    const passed=all.filter(x=>x.status==='ok'), optional=all.filter(x=>x.status!=='ok'&&x.status!=='fail'&&x.status!=='warn');
    const rows=toFix.map(x=>{
      const f=fixByCheck.get(x.key);
      const act=f&&!f.on&&S.canEdit?`<button type="button" class="bh-btn sm" data-bh-fixon="${esc(f.id)}">${esc(f.label)}</button>`
        :`<button type="button" class="bh-btn sm" data-bh-chkretest="${esc(x.key)}">↻ Re-test</button>`;
      return `<div class="bh-chk"><span class="bh-chip ${x.status==='warn'?'amber':''}">To fix</span><div><b>${esc(x.label)}</b><small>${esc(String(x.detail||'').slice(0, 140))}</small></div>${act}</div>`;
    }).join('')||'<div class="s-note">Every setup check passed. 🎉</div>';
    const chips=passed.map(x=>`<span class="bh-chip ok">${esc(x.label)}</span>`).join('');
    return box('Setup checks', rows, `${passed.length} passed · ${toFix.length} to fix · ${optional.length} optional`)
      +(chips?`<div class="bh-card bh-pass"><b style="font-size:13px;margin-right:6px">Passing</b>${chips}</div>`:'');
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
    ensureCss();
    el.innerHTML=headerHtml(c)+problemsHtml(c)+speedHtml(c)+`<div class="bh-two"><div>${switchesHtml()}</div><div>${setupHtml(c)}</div></div>`+testerHtml(c)+usageHtml(c)+staffHtml(c);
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
    el.querySelectorAll('[data-bh-fixon]').forEach(b=>b.addEventListener('click',()=>act(async()=>{
      const d=await api('/health/fixes',{method:'POST', body:JSON.stringify({fix:b.dataset.bhFixon, on:true})});
      S.fixes=d.fixes||S.fixes; showToast?.(`${S.fixes[b.dataset.bhFixon]?.label||'Fix'} switched on. Test it in the chat tester.`); render(); window.renderHealthResults?.();
    }, b)));
    el.querySelectorAll('[data-bh-chkretest]').forEach(b=>b.addEventListener('click',()=>act(async()=>{ await api('/health/run',{method:'POST', body:JSON.stringify({keys:[b.dataset.bhChkretest]})}); showToast?.('Re-tested.'); await refreshAll(); }, b)));
    el.querySelectorAll('[data-bh-try]').forEach(b=>b.addEventListener('click',()=>{
      const inp=$id('bhChatIn'); if(!inp) return;
      if(b.dataset.bhTry) inp.value=b.dataset.bhTry;
      inp.scrollIntoView({behavior:'smooth', block:'center'}); inp.focus();
    }));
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
