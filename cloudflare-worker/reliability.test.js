import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relReplyTimeResult, relAnsweredResult, relRetryQueueResult, relCronProblems, relCronResult, relExternalResult, relProviderOf, REL_CRONS } from './reliability.js';

const NOW=Date.parse('2026-12-08T10:00:00Z');
const ago=min=>new Date(NOW-min*60000).toISOString();
const row=(ms, {min=10, ok=1, text='hi'}={})=>({created_at:ago(min), steps_json:JSON.stringify([{step:'a', ms:1}, {step:'sent', ms}]), ok, user_text:text});

test('reply-time target: ok at 99%+, warn below, fail under 95%, 7-day window when 24 h is thin', ()=>{
  const fast=Array.from({length:100}, ()=>row(2000));
  assert.equal(relReplyTimeResult(fast, {now:NOW}).status, 'ok');
  assert.match(relReplyTimeResult(fast, {now:NOW}).detail, /^100% of 100 repl\(ies\) within 30 s in the last 24 h · target 99%/);
  assert.equal(relReplyTimeResult([...fast.slice(2), row(40000), row(45000)], {now:NOW}).status, 'warn');
  assert.equal(relReplyTimeResult([...fast.slice(10), ...Array.from({length:10}, ()=>row(60000))], {now:NOW}).status, 'fail');
  const old=Array.from({length:6}, ()=>row(1000, {min:3*24*60}));
  assert.match(relReplyTimeResult([row(1000), ...old], {now:NOW}).detail, /last 7 days/);
  assert.equal(relReplyTimeResult([], {now:NOW}).status, 'off');
});

test('messages answered: counts customer turns whose reply went out', ()=>{
  const ok=Array.from({length:99}, ()=>row(1000));
  assert.equal(relAnsweredResult([...ok, row(1000, {ok:0})], {now:NOW}).status, 'ok');
  const r=relAnsweredResult([...ok.slice(0, 90), ...Array.from({length:10}, ()=>row(1000, {ok:0}))], {now:NOW});
  assert.equal(r.status, 'fail');
  assert.match(r.detail, /90% answered \(90 of 100.*10 not answered/);
  // Bot-initiated rows (no customer text) don't count.
  assert.equal(relAnsweredResult([row(1000, {text:null})], {now:NOW}).status, 'off');
});

test('retry queue: delivered later is fine, lost or stuck replies are flagged', ()=>{
  assert.equal(relRetryQueueResult([], {now:NOW}).status, 'ok');
  assert.equal(relRetryQueueResult([{status:'sent', created_at:NOW-60000}], {now:NOW}).status, 'ok');
  const lost=relRetryQueueResult([{status:'failed', created_at:NOW, last_error:'HTTP 404'}, {status:'sent', created_at:NOW}], {now:NOW});
  assert.equal(lost.status, 'warn'); assert.match(lost.hint, /HTTP 404/);
  assert.equal(relRetryQueueResult([1, 2, 3].map(()=>({status:'dropped', created_at:NOW})), {now:NOW}).status, 'fail');
  const stuck=relRetryQueueResult([{status:'pending', created_at:NOW-45*60000}], {now:NOW});
  assert.equal(stuck.status, 'warn'); assert.match(stuck.detail, /waiting over 30 min/);
});

test('scheduled jobs: late, never run and failing schedules', ()=>{
  const fresh=Object.fromEntries(Object.keys(REL_CRONS).map(k=>[k, {started_at:ago(1), failed:0}]));
  assert.deepEqual(relCronProblems(fresh, {}, {now:NOW}), []);
  assert.equal(relCronResult(fresh, {}, {now:NOW}).status, 'ok');
  const late={...fresh, '* * * * *':{started_at:ago(30), failed:0}};
  const p=relCronProblems(late, {}, {now:NOW});
  assert.equal(p.length, 1); assert.match(p[0].problem, /late — last ran 30 min ago/);
  assert.equal(relCronResult(late, {}, {now:NOW}).status, 'fail');
  const failed={...fresh, '*/15 * * * *':{started_at:ago(1), failed:2, error:'boom'}};
  const f=relCronResult(failed, {}, {now:NOW});
  assert.equal(f.status, 'warn'); assert.match(f.items[0].detail, /2 failed task\(s\): boom/);
  // A schedule never seen only counts once its grace period has passed since tracking started.
  const {['0 9 * * 1']:_, ...noWeekly}=fresh;
  assert.equal(relCronProblems(noWeekly, {}, {now:NOW, deployedAt:NOW-86400000}).length, 0);
  assert.equal(relCronProblems(noWeekly, {}, {now:NOW, deployedAt:NOW-15*86400000}).length, 1);
  assert.equal(relCronResult({}, {}, {now:NOW}).status, 'off');
});

test('external services: grouped by provider, own vs platform-wide, NocoDB down', ()=>{
  assert.equal(relProviderOf('Chatwoot outbox drain'), 'Chatwoot');
  assert.equal(relProviderOf('sendFollowupLadderStep — voice send failed'), 'Voice / transcription');
  assert.equal(relProviderOf('NocoDB not answering — circuit OPEN'), 'Backup copy (NocoDB)');
  assert.equal(relExternalResult([]).status, 'ok');
  const r=relExternalResult([
    {client_id:5, context:'Chatwoot send', message:'HTTP 502', created_at:ago(5)},
    {client_id:0, context:'NocoDB not answering — circuit OPEN', message:'3 failures', created_at:ago(9)},
    {client_id:5, context:'Signup', message:'weird', created_at:ago(1)},
  ]);
  assert.equal(r.status, 'warn');
  assert.deepEqual(r.items.map(i=>i.label), ['Chatwoot · 1 error(s)', 'Backup copy (NocoDB) · 1 error(s)']);
  assert.equal(r.items[1].detail, 'platform-wide');
  const down=relExternalResult([], {ncDown:true});
  // Phase 5A: NocoDB is only the background copy now — listed, never a fail/warn for the customer.
  assert.equal(down.status, 'ok'); assert.match(down.items[0].detail, /your data is saved/);
  assert.equal(relExternalResult([{client_id:0, context:'NocoDB not answering — circuit OPEN', message:'x', created_at:ago(1)}]).status, 'ok');
});

test('Health Check registers the Reliability checks', async()=>{
  const {HEALTH_CHECKS}=await import('./worker.js');
  const rel=HEALTH_CHECKS.filter(c=>c.category==='reliability').map(c=>c.key);
  assert.deepEqual(rel, ['slo_reply_time', 'slo_answered', 'reply_retry_queue', 'lead_backups', 'scheduled_jobs', 'external_services', 'platform_errors']);
});

test('cron runs are recorded once their tasks settle, with failures counted', async()=>{
  const {_cronForTest}=await import('./worker.js');
  const sql=[];
  const DB={prepare:q=>({bind:(...b)=>({run:async()=>{ sql.push([q, b]); return {meta:{last_row_id:7}}; }, all:async()=>({results:[]})}), run:async()=>{ sql.push([q, []]); return {}; }})};
  const real=[]; const ctx={waitUntil:p=>real.push(p)};
  const t=_cronForTest.cronTrackCtx(ctx);
  t.ctx.waitUntil(Promise.resolve('ok'));
  t.ctx.waitUntil(Promise.reject(new Error('sweep broke')));
  assert.equal(real.length, 2);
  real[1].catch(()=>{});
  await _cronForTest.cronRecordRun({DB}, '*/15 * * * *', Date.now()-1000, t.tasks);
  const ins=sql.find(([q])=>/INSERT INTO cron_runs/.test(q));
  assert.equal(ins[1][0], '*/15 * * * *');
  const upd=sql.find(([q])=>/UPDATE cron_runs/.test(q));
  assert.equal(upd[1][2], 2);              // tasks
  assert.equal(upd[1][3], 1);              // failed
  assert.equal(upd[1][4], 'sweep broke');
  assert.equal(upd[1][5], 7);              // row id
});
