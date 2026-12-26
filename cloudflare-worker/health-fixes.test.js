// Health Check → one-click fixes (health-fixes.js). Every fix is off until switched on, and an
// account that never switches one on sees no change; each fix does only what its switch says.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineSendChatwootReply } from './worker.js';
import { hfReuseDuplicateLead, hfReplyClaim, hfReplyRelease, hfTidyTasks, hfRunDaily, hfList, hfSet, hfPhoneKey, hfIsOn, hfResetCaches, HF_FIXES } from './health-fixes.js';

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

let db, env, leads, patches, deps;
const C={Id:7, authentik_email:'boss@acme.com'};
beforeEach(()=>{
  hfResetCaches();
  db=new DatabaseSync(':memory:');
  env={DB:d1(db)};
  leads=[
    {Id:1, ClientId:7, Name:'Asha', Phone:'+91 92074 44435', Email:null, Stage:'new', LastProcessedMessageId:'m1', Notes:''},
    {Id:2, ClientId:8, Name:'Other client', Phone:'919999988888', Email:null, Stage:'new'},
  ];
  patches=[];
  deps={leadsTable:'leads', ncFetch:async(e, path, {method='GET', body}={})=>{
    if(method==='PATCH'){ patches.push(body); return new Response('{}'); }
    const w=new URL('https://x/'+path).searchParams.get('where')||'';
    const cid=/ClientId,eq,(\d+)/.exec(w)?.[1], like=/Phone,like,%(\d+)/.exec(w)?.[1];
    // NocoDB LIKE on the stored text — no digit cleanup
    return new Response(JSON.stringify({list:leads.filter(l=>String(l.ClientId)===cid && String(l.Phone).endsWith(like))}));
  }};
});
const on=fix=>hfSet(env, deps, C, fix, true, 'boss@acme.com');

describe('off by default — no change', ()=>{
  test('no fix does anything until switched on, and no tables are made', async()=>{
    assert.equal(await hfReuseDuplicateLead(env, deps, {ClientId:'7', Phone:'9207444435', Name:'x'}), null);
    assert.equal(await hfReplyClaim(env, 7, '55', 'Hello'), true);
    assert.equal(await hfReplyClaim(env, 7, '55', 'Hello'), true);
    await hfRunDaily(env);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'health_%'`).get().n, 0);
    assert.equal(patches.length, 0);
  });
  test('no D1 → every fix is off and fails open', async()=>{
    assert.equal(await hfIsOn({}, 7, 'reply_guard'), false);
    assert.equal(await hfReplyClaim({}, 7, '1', 'x'), true);
    assert.equal(await hfReuseDuplicateLead({}, deps, {ClientId:7, Phone:'9207444435'}), null);
  });
  test('one account switching a fix on leaves another untouched', async()=>{
    await on('dup_leads');
    assert.equal(await hfReuseDuplicateLead(env, deps, {ClientId:'8', Phone:'919999988888'}), null);
  });
});

describe('Stop new duplicate leads', ()=>{
  test('phone key: last 10 digits; not a phone → none', ()=>{
    assert.equal(hfPhoneKey('+91 92074-44435'), '9207444435');
    assert.equal(hfPhoneKey('09207444435'), '9207444435');
    assert.equal(hfPhoneKey('ig:17841400000000'), '');
    assert.equal(hfPhoneKey('12345'), '');
  });
  test('reuses the existing lead whatever the phone format; fills only empty fields', async()=>{
    await on('dup_leads');
    const r=await hfReuseDuplicateLead(env, deps, {ClientId:'7', Phone:'919207444435', Name:'Someone else', Email:'a@b.c', Stage:'new', LastProcessedMessageId:'m2', CreatedVia:'lead_ad', Brand:'x'});
    assert.deepEqual(await r.json(), {Id:1});
    assert.deepEqual(patches, [{Id:1, Email:'a@b.c', LastProcessedMessageId:'m2'}], 'name/stage kept, unknown column skipped');
    assert.equal((await hfList(env, C)).dup_leads.applied, 1);
  });
  test('no match, another client\'s lead, a non-phone, or a failed update → created as usual', async()=>{
    await on('dup_leads');
    assert.equal(await hfReuseDuplicateLead(env, deps, {ClientId:'7', Phone:'911111111111'}), null);
    assert.equal(await hfReuseDuplicateLead(env, deps, {ClientId:'7', Phone:'919999988888'}), null);
    assert.equal(await hfReuseDuplicateLead(env, deps, {ClientId:'7', Phone:'ig:1784'}), null);
    const failing={...deps, ncFetch:async(e, p, o={})=>o.method==='PATCH'?new Response('{}', {status:500}):deps.ncFetch(e, p, o)};
    assert.equal(await hfReuseDuplicateLead(env, failing, {ClientId:'7', Phone:'9207444435', Email:'a@b.c'}), null);
  });
});

describe('Block repeated bot replies', ()=>{
  test('same text to the same chat within 2 minutes is skipped; anything else goes out', async()=>{
    await on('reply_guard');
    assert.equal(await hfReplyClaim(env, 7, '55', 'Hello there'), true);
    assert.equal(await hfReplyClaim(env, 7, '55', ' Hello there '), false);
    assert.equal(await hfReplyClaim(env, 7, '55', 'Something else'), true);
    assert.equal(await hfReplyClaim(env, 7, '56', 'Hello there'), true);
    db.prepare(`UPDATE health_reply_guard SET at=at-121000`).run();
    assert.equal(await hfReplyClaim(env, 7, '55', 'Hello there'), true, 'after the window');
  });
  test('a send that failed doesn\'t block its own retry', async()=>{
    await on('reply_guard');
    assert.equal(await hfReplyClaim(env, 7, '55', 'Hi'), true);
    await hfReplyRelease(env, 7, '55', 'Hi');
    assert.equal(await hfReplyClaim(env, 7, '55', 'Hi'), true);
  });
  test('in the real send path: the second identical reply never reaches Chatwoot', async()=>{
    await on('reply_guard');
    const real=globalThis.fetch; let posts=0;
    globalThis.fetch=async(url)=>{ if(String(url).includes('/messages')) posts++; return new Response('{}'); };
    try{
      const c={Id:7, chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'t'};
      assert.equal(await engineSendChatwootReply(env, c, 7, '55', 'Your booking is confirmed.'), true);
      assert.equal(await engineSendChatwootReply(env, c, 7, '55', 'Your booking is confirmed.'), true);
      assert.equal(posts, 1);
    }finally{ globalThis.fetch=real; }
  });
});

describe('Auto-close very old overdue tasks', ()=>{
  test('only open tasks 30+ days past due are cancelled', async()=>{
    db.exec(`CREATE TABLE pm_tasks (id INTEGER PRIMARY KEY, client_id INTEGER, status TEXT, due_date TEXT, updated_at TEXT)`);
    const day=n=>new Date(Date.now()-n*86400000).toISOString().slice(0, 10);
    const ins=db.prepare(`INSERT INTO pm_tasks (id, client_id, status, due_date, updated_at) VALUES (?,?,?,?, '')`);
    ins.run(1, 7, 'todo', day(40)); ins.run(2, 7, 'todo', day(10)); ins.run(3, 7, 'done', day(90)); ins.run(4, 7, 'todo', null); ins.run(5, 8, 'todo', day(90)); ins.run(6, 7, 'in_progress', day(31)+'T10:00:00Z');
    await on('tasks_tidy');   // runs once straight away
    const st=Object.fromEntries(db.prepare(`SELECT id, status FROM pm_tasks`).all().map(r=>[r.id, r.status]));
    assert.deepEqual(st, {1:'cancelled', 2:'todo', 3:'done', 4:'todo', 5:'todo', 6:'cancelled'});
    assert.equal(await hfTidyTasks(env, 7), 0);
  });
});

describe('settings-backed fixes', ()=>{
  test('assign unassigned = the Lead Routing switch; recovery off = recovery_enabled', async()=>{
    let row={...C, lead_routing:JSON.stringify({rules:{x:1}})};
    const sdeps={...deps, getClientByIdFresh:async()=>row, patchClientFields:async(e, id, f)=>{ row={...row, ...f}; }, ensureClientColumns:async()=>{}};
    let list=await hfSet(env, sdeps, row, 'assign_unassigned', true, 'boss@acme.com');
    assert.deepEqual(JSON.parse(row.lead_routing), {rules:{x:1}, assignUnassigned:{enabled:true}});
    assert.equal(list.assign_unassigned.on, true);
    list=await hfSet(env, sdeps, row, 'recovery_off', true, 'boss@acme.com');
    assert.equal(row.recovery_enabled, 'No'); assert.equal(list.recovery_off.on, true);
    list=await hfSet(env, sdeps, row, 'recovery_off', false, 'boss@acme.com');
    assert.equal(row.recovery_enabled, ''); assert.equal(list.recovery_off.on, false);
    await assert.rejects(hfSet(env, sdeps, row, 'nope', true), /Unknown fix/);
  });
  test('every fix points at a real health check', async()=>{
    const {HEALTH_CHECKS}=await import('./worker.js');
    const keys=new Set(HEALTH_CHECKS.map(c=>c.key));
    for(const [id, f] of Object.entries(HF_FIXES)) assert.ok(keys.has(f.check), `${id} → ${f.check}`);
  });
  test('bot fixes switch the bot_config keys of the check they fix', async()=>{
    let row={...C, bot_config:JSON.stringify({rq_dedupe:true, other:1})};
    const sdeps={...deps, getClientByIdFresh:async()=>row, patchClientFields:async(e, id, f)=>{ row={...row, ...f}; }, ensureClientColumns:async()=>{}};
    let list=await hfSet(env, sdeps, row, 'bot_no_repeat', true, 'boss@acme.com');
    assert.deepEqual(JSON.parse(row.bot_config), {rq_dedupe:true, other:1, bh_repeat_guard:true, rq_opener_gate:true});
    assert.equal(list.bot_no_repeat.on, true);
    assert.equal(list.bot_no_repeat.keys, undefined);
    assert.equal(list.bot_humanize.on, false);
    list=await hfSet(env, sdeps, row, 'bot_no_repeat', false, 'boss@acme.com');
    assert.equal(JSON.parse(row.bot_config).rq_dedupe, false);
    assert.equal(list.bot_no_repeat.on, false);
  });
});

// ── through worker.fetch ─────────────────────────────────────────────────────────────────────────
const SECRET='hf-secret';
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}
describe('/health/fixes', ()=>{
  const real=globalThis.fetch;
  beforeEach(()=>{ globalThis.fetch=async()=>new Response(JSON.stringify({Id:7, authentik_email:'boss@acme.com', team_permissions:JSON.stringify({'tele@acme.com':{role:'telecaller'}})})); });
  afterEach(()=>{ globalThis.fetch=real; });
  const call=async(method, as, body)=>{
    const r=await worker.fetch(new Request('https://w.test/health/fixes', {method, headers:{Authorization:'Bearer '+await session(7, as), 'Content-Type':'application/json'}, body:body?JSON.stringify(body):undefined}), {SESSION_SIGNING_KEY:SECRET, NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', DB:env.DB}, {waitUntil(){}});
    return {status:r.status, data:await r.json()};
  };
  test('everyone can see them (all off); only owner/admin can switch', async()=>{
    const g=await call('GET', 'tele@acme.com');
    assert.equal(g.status, 200); assert.equal(g.data.can_edit, false);
    assert.equal(g.data.fixes.reply_guard.on, false); assert.equal(g.data.fixes.dup_leads.on, false);
    assert.equal((await call('POST', 'tele@acme.com', {fix:'reply_guard', on:true})).status, 403);
    const p=await call('POST', 'boss@acme.com', {fix:'reply_guard', on:true});
    assert.equal(p.status, 200); assert.equal(p.data.fixes.reply_guard.on, true);
    assert.equal((await call('POST', 'boss@acme.com', {fix:'bogus', on:true})).status, 400);
  });
});
