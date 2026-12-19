// 🤖 Bot health card — worker routes (/health/bot-card, /health/bot-chat, /health/bot-tests,
// /health/clear, /health/fix-all, /health/run {keys}) and the reply post-processing hook.
import {test, describe, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker, {engineBhPostProcess, healthApplyDismissed, aiUsageRecord, engineBotPersonaPromptBlock} from './worker.js';
import {hfResetCaches} from './health-fixes.js';

function d1(db){
  const prep=sql=>{
    let args=[];
    const st={
      bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
      async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
      async all(){ return {results:db.prepare(sql).all(...args)}; },
      async first(){ return db.prepare(sql).get(...args)||null; },
    };
    return st;
  };
  return {prepare:prep, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.all()); return out; }};
}
const SECRET='bh-secret';
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}
const ago=h=>new Date(Date.now()-h*3600000).toISOString();
// Minute m of the clock hour n hours back (keeps rows in exactly the hour meant).
const hr=(n, m=10)=>new Date((Math.floor(Date.now()/3600000)-n)*3600000+m*60000).toISOString();

let db, env, client, aiCalls;
const real=globalThis.fetch;
beforeEach(()=>{
  hfResetCaches();
  db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE bot_reply_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, phone TEXT, conv_id TEXT, user_text TEXT, route TEXT, reply TEXT, kind TEXT, ok INTEGER, steps_json TEXT, created_at TEXT NOT NULL)`);
  db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, client_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', ts TEXT NOT NULL, sender_type TEXT, sender_name TEXT, sender_email TEXT)`);
  env={DB:d1(db), SESSION_SIGNING_KEY:SECRET, NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', GEMINI_API_KEY:'g'};
  client={Id:7, client_name:'Acme Travel', authentik_email:'boss@acme.com', main_prompt:'You sell Dubai trips.', kb_summary:'Visa AED 350.',
    bot_config:JSON.stringify({bh_humanize:true}), team_permissions:JSON.stringify({'tele@acme.com':{role:'telecaller'}})};
  aiCalls=0;
  globalThis.fetch=async(url, init={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com')){
      aiCalls++;
      return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'Thank you for reaching out! The visa is AED 350 and takes 5 days 😊🙏🎉.'}]}}], usageMetadata:{promptTokenCount:1000, candidatesTokenCount:50}}));
    }
    if(init.method==='PATCH'){ const b=JSON.parse(init.body||'{}'); Object.assign(client, Array.isArray(b)?b[0]:b); return new Response('{}'); }
    return new Response(JSON.stringify(u.includes('/records/')||u.includes('where=')?client:client));
  };
});
afterEach(()=>{ globalThis.fetch=real; });

const call=async(method, path, as='boss@acme.com', body)=>{
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{Authorization:'Bearer '+await session(7, as), 'Content-Type':'application/json'}, body:body?JSON.stringify(body):undefined}), env, {waitUntil(){}});
  return {status:r.status, data:await r.json().catch(()=>({}))};
};
const seedReplies=()=>{
  const ins=db.prepare(`INSERT INTO bot_reply_log (client_id, phone, conv_id, user_text, route, reply, ok, steps_json, created_at) VALUES (7,?,?,?,?,?,?,?,?)`);
  for(let h=1; h<=12; h++) ins.run('+971500000001', 'c'+h, 'hello '+h, 'faq', `Hi there, happy to help with option ${h}.`, 1, '[]', hr(h*3));
  ins.run('+971500000002', 'r1', 'Dubai price for 2 adults', 'faq', 'Our Dubai package is AED 2500 for 4 nights with breakfast.', 1, '[]', hr(1, 10));
  ins.run('+971500000002', 'r1', 'and?', 'faq', 'Our Dubai package is AED 2500 for 4 nights with breakfast.', 1, '[]', hr(1, 20));
  ins.run('+971500000003', 'r2', 'call me', 'faq', 'As an AI, I cannot call you.', 1, '[]', hr(2));
};

describe('reply hook', ()=>{
  test('post-processing changes nothing unless a switch is on', ()=>{
    const hist=[{role:'assistant', content:'Our Dubai package is AED 2500 for 4 nights with breakfast.'}];
    const reply='Thank you for reaching out! Our Dubai package is AED 2500 for 4 nights with breakfast. Transfers are included both ways.';
    assert.equal(engineBhPostProcess({bot_config:'{}'}, reply, hist), reply);
    assert.equal(engineBhPostProcess({bot_config:JSON.stringify({bh_repeat_guard:true, bh_humanize:true})}, reply, hist), 'Transfers are included both ways.');
    assert.equal(engineBotPersonaPromptBlock({bot_config:'{}'}, {}), '');
    assert.match(engineBotPersonaPromptBlock({bot_config:JSON.stringify({bh_repeat_guard:true})}, {activeHistory:hist}), /NO REPEATS[\s\S]*AED 2500/);
  });
  test('cleared issues do not count against the status', ()=>{
    const out=healthApplyDismissed([{key:'a', status:'fail', detail:'x'}, {key:'b', status:'warn', detail:'y'}],
      new Map([['a', {until:'2026-12-31T00:00:00Z', by:'boss@acme.com', at:'now'}]]));
    assert.equal(out[0].status, 'off'); assert.equal(out[0].cleared.was, 'fail'); assert.match(out[0].detail, /^Cleared until 2026-12-31/);
    assert.equal(out[1].status, 'warn');
  });
  test('AI usage is summed per day, model and caller', async()=>{
    await aiUsageRecord(env, 7, 'claude-haiku-5-5', 'reply', {in:100, out:10});
    await aiUsageRecord(env, 7, 'claude-haiku-5-5', 'reply', {in:50, out:5});
    await aiUsageRecord(env, 7, 'claude-haiku-5-5', 'reply', null);
    const row=db.prepare(`SELECT * FROM ai_usage_daily`).get();
    assert.equal(row.calls, 2); assert.equal(row.in_tokens, 150); assert.equal(row.out_tokens, 15);
  });
});

describe('bot health card routes', ()=>{
  test('card: score, grade, test hours, problems, usage and team quality', async()=>{
    seedReplies();
    db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts, sender_type, sender_name, sender_email) VALUES (?,?,?,?,?,?,?,?)`).run(1, 7, 'user', 'Is my visa ready?', ago(5), null, null, null);
    db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts, sender_type, sender_name, sender_email) VALUES (?,?,?,?,?,?,?,?)`).run(1, 7, 'assistant', 'ok', ago(4.9), 'agent', 'Asha', 'asha@acme.com');
    await aiUsageRecord(env, 7, 'claude-haiku-5-5', 'reply', {in:1e6, out:0});
    const r=await call('GET', '/health/bot-card');
    assert.equal(r.status, 200);
    assert.equal(r.data.hours.tested_hours, 14);           // 12 hours + the repeat hour + the robotic hour
    assert.equal(r.data.hours.affected_hours, 2);
    assert.equal(r.data.hours.enough, true);
    assert.equal(r.data.score.hour_score, 86);
    assert.equal(r.data.score.grade, 'B');
    assert.deepEqual(r.data.problems.map(p=>p.kind).sort(), ['repeat', 'robotic']);
    assert.equal(r.data.usage.today.cost_usd, 0.1);
    assert.equal(r.data.staff[0].agent, 'asha@acme.com');
    assert.ok(r.data.staff[0].weakest[0].issues.includes('one-word reply to a question'));
    assert.equal(r.data.time.staff_total_hours, 1);
    assert.equal(r.data.recent.items.length, 10);           // last 10 customer messages, newest first
    assert.equal(r.data.recent.items[0].customer, 'and?');
    assert.ok(r.data.recent.items.every(x=>x.reasons.length && x.reasons.every(y=>y.why && y.fix)));
    assert.ok(!('phone' in r.data.recent.items[0]), 'phone is masked');
    assert.ok(Array.isArray(r.data.setup));
    assert.equal(aiCalls, 0, 'opening the card never asks the AI');
  });

  test('chat tester: real AI path, reply humanized, tokens recorded, nothing sent', async()=>{
    const r=await call('POST', '/health/bot-chat', 'tele@acme.com', {message:'visa price?', history:[]});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.reply, 'The visa is AED 350 and takes 5 days 😊.');
    assert.equal(aiCalls, 1);
    const u=db.prepare(`SELECT * FROM ai_usage_daily`).get();
    assert.equal(u.in_tokens, 1000); assert.equal(u.out_tokens, 50); assert.equal(u.caller, 'reply');
    assert.equal((await call('POST', '/health/bot-chat', 'tele@acme.com', {message:''})).status, 400);
  });

  test('saved test questions: owner adds and runs them, others can only read', async()=>{
    assert.equal((await call('POST', '/health/bot-tests', 'tele@acme.com', {question:'visa?'})).status, 403);
    let r=await call('POST', '/health/bot-tests', 'boss@acme.com', {question:'visa price?', expect:'AED 350', forbid:'AED 300'});
    assert.equal(r.status, 200); assert.equal(r.data.cases.length, 1); assert.equal(r.data.cases[0].last_pass, null);
    await call('POST', '/health/bot-tests', 'boss@acme.com', {question:'refund?', expect:'14 days'});
    r=await call('POST', '/health/bot-tests/run', 'boss@acme.com');
    assert.equal(r.data.ran, 2);
    assert.deepEqual(r.data.cases.map(c=>c.last_pass), [true, false]);
    assert.deepEqual(r.data.cases[1].last_reasons, ['missing "14 days"']);
    const g=await call('GET', '/health/bot-tests', 'tele@acme.com');
    assert.equal(g.data.can_edit, false); assert.equal(g.data.cases.length, 2);
    const card=await call('GET', '/health/bot-card');
    assert.equal(card.data.tests.passed, 1); assert.equal(card.data.tests.failed, 1);
    assert.ok(card.data.hours.affected_by.test_failed>=1);
    r=await call('DELETE', '/health/bot-tests?id='+g.data.cases[1].id, 'boss@acme.com');
    assert.equal(r.data.cases.length, 1);
  });

  test('clear an issue, re-test one check, switch on every fix for open problems', async()=>{
    seedReplies();
    let r=await call('POST', '/health/run', 'boss@acme.com', {keys:['bot_repeats', 'bot_robotic']});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const by=k=>r.data.report.results.find(x=>x.key===k);
    assert.equal(by('bot_repeats').status, 'warn');
    assert.equal(by('bot_robotic').status, 'warn');
    assert.equal(r.data.report.results.length, 2);
    // Telecallers can't clear or fix.
    assert.equal((await call('POST', '/health/clear', 'tele@acme.com', {keys:['bot_repeats']})).status, 403);
    r=await call('POST', '/health/clear', 'boss@acme.com', {keys:['bot_repeats'], days:7});
    assert.deepEqual(r.data.cleared, ['bot_repeats']);
    assert.equal(r.data.report.results.find(x=>x.key==='bot_repeats').status, 'off');
    assert.equal(r.data.report.results.find(x=>x.key==='bot_repeats').cleared.was, 'warn');
    // Re-testing keeps it cleared.
    r=await call('POST', '/health/run', 'boss@acme.com', {keys:['bot_repeats']});
    assert.equal(r.data.report.results.find(x=>x.key==='bot_repeats').status, 'off');
    // Un-clear.
    r=await call('POST', '/health/clear', 'boss@acme.com', {keys:['bot_repeats'], days:0});
    assert.equal(r.data.report.results.find(x=>x.key==='bot_repeats').status, 'warn');
    // Fix all: the fixes for open problems go on (bot_no_repeat → repeats, bot_humanize → robotic).
    r=await call('POST', '/health/fix-all', 'boss@acme.com');
    assert.ok(r.data.switched_on.includes('bot_no_repeat'));
    assert.ok(!r.data.switched_on.includes('bot_humanize'), 'already on for this account');
    const bc=JSON.parse(client.bot_config);
    assert.equal(bc.bh_repeat_guard, true); assert.equal(bc.rq_dedupe, true); assert.equal(bc.rq_opener_gate, true);
  });
});
