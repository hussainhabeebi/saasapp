/* ── RELIABILITY — Phase 2 monitoring: service targets (SLOs) and the checks behind them, shown on
   every client's Health Check under "Reliability".

     Reply time        — 99% of bot replies within 30 s (bot_reply_log, last 24 h)
     Messages answered — 99% of customer messages get a bot reply that went out (bot_reply_log ok)
     Reply retry queue — replies Chatwoot couldn't take are retried, none lost (chatwoot_outbox)
     Scheduled jobs    — every cron schedule ran on time and finished without errors (cron_runs)
     External services — errors per provider (WhatsApp, Chatwoot, AI, voice, NocoDB, …) (ops_events)

   Everything here is pure (no I/O); worker.js reads the tables and records the cron runs. ── */

export const REL_REPLY_MS=30000;
export const REL_REPLY_TARGET=99;     // % of replies within REL_REPLY_MS
export const REL_ANSWER_TARGET=99;    // % of customer messages answered
export const REL_MIN_SAMPLE=5;        // fewer turns than this in 24 h: judge on 7 days instead

const pct=(n, d)=>d?Math.round(1000*n/d)/10:100;

// The reply time of one bot_reply_log row: the last step's elapsed ms.
export function relReplyMs(row){
  try{ const s=JSON.parse(row?.steps_json||'[]'); const ms=s.length?Number(s[s.length-1].ms):NaN; return Number.isFinite(ms)?ms:NaN; }
  catch(e){ return NaN; }
}

// rows: bot_reply_log rows of the last 7 days ({created_at, steps_json, ok, user_text}).
function windowRows(rows, now){
  const day=new Date(now-86400000).toISOString();
  const d1=(rows||[]).filter(r=>String(r.created_at)>=day);
  return d1.length>=REL_MIN_SAMPLE ? {rows:d1, label:'24 h'} : {rows:rows||[], label:'7 days'};
}

export function relReplyTimeResult(rows, {now=Date.now()}={}){
  const w=windowRows(rows, now);
  const times=w.rows.map(relReplyMs).filter(Number.isFinite);
  if(!times.length) return {status:'off', detail:'Not measured — no timed bot replies in the last 7 days'};
  const fast=times.filter(ms=>ms<=REL_REPLY_MS).length;
  const p=pct(fast, times.length);
  const detail=`${p}% of ${times.length} repl(ies) within ${REL_REPLY_MS/1000} s in the last ${w.label} · target ${REL_REPLY_TARGET}%`;
  if(p>=REL_REPLY_TARGET) return {status:'ok', detail};
  return {status:p<95?'fail':'warn', detail,
    hint:'Replies are slower than the target. Usual causes: a slow or overloaded AI provider, a very long Knowledge Base, or a slow CRM database. Check AI settings; the Leadvyne team is alerted when the platform is the cause.'};
}

export function relAnsweredResult(rows, {now=Date.now()}={}){
  const w=windowRows((rows||[]).filter(r=>r.user_text), now);
  if(!w.rows.length) return {status:'off', detail:'Not measured — no customer messages reached the bot in the last 7 days'};
  const ok=w.rows.filter(r=>r.ok===1||r.ok===true||r.ok==='1').length;
  const p=pct(ok, w.rows.length);
  const missed=w.rows.length-ok;
  const detail=`${p}% answered (${ok} of ${w.rows.length} message(s)) in the last ${w.label} · target ${REL_ANSWER_TARGET}%`;
  if(p>=REL_ANSWER_TARGET) return {status:'ok', detail};
  return {status:p<95?'fail':'warn', detail:`${detail} · ${missed} not answered`,
    hint:'Some customer messages got no reply that went out. Open Settings → Logs to see why for each chat (WhatsApp send refused, AI error, Chatwoot not answering).'};
}

// outbox: chatwoot_outbox rows of the last 24 h ({status, created_at(ms), last_error}).
export function relRetryQueueResult(outbox, {now=Date.now()}={}){
  const list=outbox||[];
  if(!list.length) return {status:'ok', detail:'No replies needed a retry in the last 24 h'};
  const c=s=>list.filter(r=>r.status===s).length;
  const sent=c('sent'), waiting=c('pending')+c('sending'), lost=c('failed')+c('dropped');
  const stuck=list.filter(r=>(r.status==='pending'||r.status==='sending')&&now-Number(r.created_at)>30*60000).length;
  const detail=`${list.length} repl(ies) retried in 24 h: ${sent} delivered later, ${waiting} waiting, ${lost} lost`;
  const lastErr=list.find(r=>r.last_error)?.last_error;
  if(lost) return {status:lost>=3?'fail':'warn', detail, hint:`${lost} repl(ies) could not be delivered${lastErr?` (last error: ${String(lastErr).slice(0, 120)})`:''}. Check Chatwoot in Settings → Channels.`};
  if(stuck) return {status:'warn', detail:`${detail} · ${stuck} waiting over 30 min`, hint:'Chatwoot has not accepted replies for a while — check that Chatwoot is up and the API token is valid.'};
  return {status:'ok', detail};
}

/* ── Scheduled jobs ── */
export const REL_CRONS={
  '* * * * *':    {label:'Every minute (broadcasts, inbox, pending leads, morning report)', everyMs:60*1000},
  '*/15 * * * *': {label:'Every 15 min (automations, follow-ups, reviews)', everyMs:15*60*1000},
  '*/20 * * * *': {label:'Every 20 min (Shopify, outbox, clients copy)', everyMs:20*60*1000},
  '0 2 * * *':    {label:'Daily 06:00 UAE (health checks, billing, pipeline)', everyMs:24*3600*1000},
  '0 9 * * 1':    {label:'Weekly Monday (owner digests)', everyMs:7*24*3600*1000},
};
// Late = no start for twice the interval plus 5 minutes of slack.
export const relCronGraceMs=everyMs=>2*everyMs+5*60*1000;

// last: {cron: {started_at, finished_at, failed, error}} (newest run per schedule);
// fails24: {cron: n} failed runs in 24 h. Returns [{cron, label, problem}].
export function relCronProblems(last={}, fails24={}, {now=Date.now(), deployedAt=0}={}){
  const out=[];
  for(const [cron, def] of Object.entries(REL_CRONS)){
    const run=last[cron];
    const since=run?Date.parse(run.started_at):0;
    // Never recorded since tracking started: only a problem once a full grace period has passed.
    const ref=since||deployedAt;
    if(ref && now-ref>relCronGraceMs(def.everyMs)) out.push({cron, label:def.label, problem:run?`late — last ran ${Math.round((now-since)/60000)} min ago`:'has not run since tracking started'});
    else if(run && Number(run.failed)>0) out.push({cron, label:def.label, problem:`last run had ${run.failed} failed task(s)${run.error?`: ${String(run.error).slice(0, 120)}`:''}`});
    else if(Number(fails24[cron])>=3) out.push({cron, label:def.label, problem:`${fails24[cron]} runs with failures in 24 h`});
  }
  return out;
}

export function relCronResult(last={}, fails24={}, opts={}){
  const known=Object.keys(REL_CRONS).filter(k=>last[k]);
  if(!known.length && !opts.deployedAt) return {status:'off', detail:'Not measured yet — scheduled job tracking starts with the next run'};
  const probs=relCronProblems(last, fails24, opts);
  const total=Object.keys(REL_CRONS).length;
  if(!probs.length) return {status:'ok', detail:`All ${total} schedules ran on time`};
  const late=probs.filter(p=>/late|has not run/.test(p.problem)).length;
  return {status:late?'fail':'warn', detail:`${probs.length} of ${total} schedule(s) need a look`,
    hint:'Follow-ups, broadcasts and reports run on these schedules. The Leadvyne team is alerted automatically; nothing to do on your side.',
    items:probs.map(p=>({label:p.label, detail:p.problem}))};
}

/* ── External services ── */
export const REL_PROVIDERS=[
  ['WhatsApp (Meta)', /whatsapp|meta|graph\.facebook|wa send|wa_|template/i],
  ['Chatwoot', /chatwoot|outbox/i],
  ['AI provider', /\bai\b|gemini|openai|anthropic|claude|llm|groq|classif|workers ai/i],
  ['Voice / transcription', /voice|tts|stt|sarvam|piper|ai4bharat|transcri/i],
  ['Backup copy (NocoDB)', /nocodb|circuit|nc /i],
  ['Email (Resend)', /resend|email/i],
  ['Shopify', /shopify/i],
  ['Google Sheets', /sheet|gsheet/i],
  ['Payments', /stripe|razorpay|billing/i],
];
export function relProviderOf(text){
  const t=String(text||'');
  for(const [name, re] of REL_PROVIDERS) if(re.test(t)) return name;
  return 'Other';
}
// events: ops_events rows of the last 24 h for this client AND platform-wide (client_id 0).
export function relExternalResult(events, {ncDown=false}={}){
  const by=new Map();
  for(const e of events||[]){
    const p=relProviderOf(`${e.context} ${e.message}`);
    if(p==='Other') continue;
    const g=by.get(p)||{n:0, mine:0, last:''};
    g.n++; if(Number(e.client_id)>0) g.mine++;
    if(String(e.created_at)>g.last) g.last=String(e.created_at);
    by.set(p, g);
  }
  const items=[...by.entries()].sort((a, b)=>b[1].n-a[1].n)
    .map(([name, g])=>({label:`${name} · ${g.n} error(s)`, detail:g.mine?`${g.mine} while serving this account`:'platform-wide'}));
  // Phase 5A: accounts' data lives in D1; NocoDB is a background copy. Its errors (and it being
  // down) are listed for the team but never make this check fail or warn for the customer.
  const BK='Backup copy (NocoDB)';
  if(ncDown) items.unshift({label:BK, detail:'not answering right now — your data is saved; the copy catches up by itself'});
  const real=[...by.entries()].filter(([name])=>name!==BK);
  const mine=real.reduce((s, [, g])=>s+g.mine, 0);
  if(!real.length) return {status:'ok', detail:`No errors from WhatsApp, Chatwoot, AI, voice, email or other services in 24 h${ncDown?' · backup copy catching up':''}`, ...(items.length?{items}:{})};
  const status=mine>=10?'fail':'warn';
  return {status, detail:`${real.length} service(s) had errors in 24 h`,
    hint:'Errors from services Leadvyne depends on. Calls are retried and fall back where possible; the Leadvyne team is alerted. If one service keeps failing for this account only, check its connection in Settings.',
    items};
}
