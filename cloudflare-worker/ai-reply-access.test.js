// 🤖 AI Reply plan rules (ai-reply-access.js): only new clients (row with policy 'v1') are limited;
// existing clients keep AI Reply everywhere. The Leadvyne admin On/Off switch works for everyone.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { aiReplyDecide, aiReplyGate, aiReplyEnrollNew, aiAdminAction, aiReleaseChannel, aiCanTurnOnChannel, aiReplyStatus, aiReplyOverview, AI_PLAN_CHANNELS } from './ai-reply-access.js';

const DAY=86400000;
const NOW=Date.parse('2026-12-01T10:00:00Z');
const iso=ms=>new Date(ms).toISOString();
function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}
const freshEnv=()=>{ const db=new DatabaseSync(':memory:'); return {db, env:{DB:d1(db)}}; };
const v1=(over={})=>({policy:'v1', admin_enabled:1, free_until:iso(NOW+15*DAY), admin_allow:0, admin_allow_until:null, was_active:0, last_limit:null, grace_started_at:null, ...over});

describe('aiReplyDecide', ()=>{
  test('existing clients (no row) keep AI Reply with no channel limit', ()=>{
    const d=aiReplyDecide(null, {plan_tier:'basic', plan_status:'canceled'}, NOW);
    assert.equal(d.allowed, true); assert.equal(d.reason, 'legacy'); assert.equal(d.limit, null);
  });
  test('admin switch off silences any client, old or new', ()=>{
    assert.equal(aiReplyDecide({policy:'', admin_enabled:0}, {}, NOW).reason, 'admin-off');
    assert.equal(aiReplyDecide(v1({admin_enabled:0}), {plan_tier:'marketing_pro', plan_status:'active'}, NOW).allowed, false);
  });
  test('trial: 15 days of AI Reply with 3 channels, then off', ()=>{
    const row=v1({free_until:iso(NOW+2*DAY)});
    const d=aiReplyDecide(row, {}, NOW);
    assert.equal(d.allowed, true); assert.equal(d.reason, 'trial'); assert.equal(d.limit, 3);
    const later=aiReplyDecide(row, {}, NOW+3*DAY);
    assert.equal(later.allowed, false); assert.equal(later.reason, 'trial-ended');
  });
  test('plan limits: Broadcast none, AI Starter 3, AI Pro 5, Enterprise 10', ()=>{
    assert.deepEqual(AI_PLAN_CHANNELS, {basic:0, standard:3, business_intelligence:5, marketing_pro:10});
    const basic=aiReplyDecide(v1(), {plan_tier:'basic', plan_status:'active'}, NOW);
    assert.equal(basic.allowed, false); assert.equal(basic.reason, 'plan-no-ai');
    for(const [tier, n] of [['standard',3],['business_intelligence',5],['marketing_pro',10]]){
      const d=aiReplyDecide(v1(), {plan_tier:tier, plan_status:'active'}, NOW);
      assert.equal(d.allowed, true); assert.equal(d.limit, n);
    }
    // Razorpay / Stripe "trialing" (mandate approved, first charge later) counts as an active plan.
    assert.equal(aiReplyDecide(v1(), {plan_tier:'standard', plan_status:'trialing'}, NOW).reason, 'plan-active');
  });
  test('manual plan stops being active once its end date passes', ()=>{
    const c={plan_tier:'standard', plan_status:'active', billing_provider:'manual', plan_renews_at:iso(NOW-DAY)};
    assert.notEqual(aiReplyDecide(v1({free_until:iso(NOW-20*DAY)}), c, NOW).reason, 'plan-active');
    assert.equal(aiReplyDecide(v1(), {...c, plan_renews_at:iso(NOW+DAY)}, NOW).reason, 'plan-active');
  });
  test('a paid AI plan that lapses gets 15 days of grace, once, then AI stops', ()=>{
    const row=v1({free_until:iso(NOW-30*DAY), was_active:1, last_limit:5});
    const lapsed={plan_tier:'business_intelligence', plan_status:'past_due'};
    const d=aiReplyDecide(row, lapsed, NOW);
    assert.equal(d.allowed, true); assert.equal(d.reason, 'grace'); assert.equal(d.limit, 5);
    assert.equal(d.patch.grace_started_at, iso(NOW)); assert.equal(d.patch.free_until, iso(NOW+15*DAY));
    const saved={...row, ...d.patch};
    assert.equal(aiReplyDecide(saved, lapsed, NOW+10*DAY).patch, null, 'grace is not restarted');
    assert.equal(aiReplyDecide(saved, lapsed, NOW+16*DAY).reason, 'grace-ended');
    // Paying again clears the grace marker so a later lapse gets a fresh 15 days.
    assert.equal(aiReplyDecide(saved, {...lapsed, plan_status:'active'}, NOW+20*DAY).patch.grace_started_at, null);
  });
  test('a lapsed ₹899 plan gets no AI grace (it never had AI Reply)', ()=>{
    const d=aiReplyDecide(v1({free_until:iso(NOW-30*DAY), was_active:1, last_limit:0}), {plan_tier:'basic', plan_status:'canceled'}, NOW);
    assert.equal(d.allowed, false); assert.equal(d.patch, null);
  });
  test('admin manual allow keeps AI on with no active plan, until its date', ()=>{
    const row=v1({free_until:iso(NOW-30*DAY), admin_allow:1, admin_allow_until:iso(NOW+DAY)});
    assert.equal(aiReplyDecide(row, {plan_status:'canceled'}, NOW).reason, 'admin-allowed');
    assert.equal(aiReplyDecide(row, {plan_status:'canceled'}, NOW+2*DAY).allowed, false);
    assert.equal(aiReplyDecide({...row, admin_allow_until:null}, {}, NOW+400*DAY).allowed, true, 'no end date');
  });
});

describe('gate, channel slots and admin actions (D1)', ()=>{
  test('signup enrolls a new client; channel slots fill up to the limit and free up when AI is turned off', async()=>{
    const {env}=freshEnv();
    await aiReplyEnrollNew(env, 5);
    const c={Id:5};
    for(const inbox of [1,2,3]) assert.equal((await aiReplyGate(env, c, inbox)).allowed, true);
    const fourth=await aiReplyGate(env, c, 4);
    assert.equal(fourth.allowed, false); assert.equal(fourth.reason, 'channel-limit');
    assert.equal((await aiReplyGate(env, c, 2)).allowed, true, 'a channel keeps its slot');
    assert.match(await aiCanTurnOnChannel(env, c, 4), /allows AI Reply on 3 channels/);
    await aiReleaseChannel(env, 5, 2);
    assert.equal(await aiCanTurnOnChannel(env, c, 4), null);
    assert.equal((await aiReplyGate(env, c, 4)).allowed, true);
  });
  test('an existing client is never limited', async()=>{
    const {env}=freshEnv();
    for(let inbox=1; inbox<=20; inbox++) assert.equal((await aiReplyGate(env, {Id:9, plan_tier:'basic', plan_status:'canceled'}, inbox)).allowed, true);
  });
  test('admin: extend from today once ended, switch off/on, enroll an existing client', async()=>{
    const {env, db}=freshEnv();
    await aiReplyEnrollNew(env, 6, NOW-20*DAY);
    assert.equal((await aiReplyGate(env, {Id:6}, 1, NOW)).reason, 'trial-ended');
    assert.equal((await aiAdminAction(env, {client_id:6, action:'extend', days:7, reason:'demo'}, NOW)).ok, true);
    assert.equal((await aiReplyStatus(env, {Id:6}, NOW)).days_left, 7);
    await aiAdminAction(env, {client_id:6, action:'disable'}, NOW);
    assert.equal((await aiReplyGate(env, {Id:6}, 1, NOW)).reason, 'admin-off');
    await aiAdminAction(env, {client_id:6, action:'enable'}, NOW);
    assert.equal((await aiReplyGate(env, {Id:6}, 1, NOW)).allowed, true);
    assert.equal((await aiAdminAction(env, {client_id:7, action:'extend', days:7}, NOW)).ok, false, 'old-rules client has nothing to extend');
    await aiAdminAction(env, {client_id:7, action:'enroll'}, NOW);
    assert.equal((await aiReplyStatus(env, {Id:7}, NOW)).status, 'trial');
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ai_reply_access_log`).get().n, 4, 'refused actions are not logged');
  });
});

describe('routes', ()=>{
  async function sign(secret, payload){
    const body=btoa(JSON.stringify({...payload, exp:Math.floor(Date.now()/1000)+3600}));
    const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
    const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
    return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
  }
  test('admin GET/POST /admin/ai-reply and the client status route', async()=>{
    const {env}=freshEnv();
    Object.assign(env, {SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'});
    const realFetch=globalThis.fetch;
    globalThis.fetch=async(url)=>{ const m=String(url).match(/\/records\/(\d+)/); return m?Response.json({Id:Number(m[1]), client_name:'Acme', plan_tier:'standard', plan_status:'active'}):Response.json({list:[]}); };
    try{
      const call=async(path, {method='GET', token, body}={})=>{ const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{Authorization:'Bearer '+token, 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})}), env, {waitUntil(){}}); return {status:r.status, data:await r.json()}; };
      const admin=await sign('s', {role:'admin'});
      assert.equal((await call('/admin/ai-reply?client_id=11', {token:await sign('s', {cid:'11'})})).status, 401, 'client session is not admin');
      const st=await call('/admin/ai-reply?client_id=11', {token:admin});
      assert.equal(st.status, 200, JSON.stringify(st.data)); assert.equal(st.data.status, 'legacy');
      const off=await call('/admin/ai-reply', {method:'POST', token:admin, body:{client_id:11, action:'disable', reason:'unpaid'}});
      assert.equal(off.status, 200, JSON.stringify(off.data)); assert.equal(off.data.status, 'off'); assert.equal(off.data.log[0].reason, 'unpaid');
      const mine=await call('/billing/ai-reply-status', {token:await sign('s', {cid:'11'})});
      assert.equal(mine.status, 200); assert.equal(mine.data.status, 'off');
      await call('/admin/ai-reply', {method:'POST', token:admin, body:{client_id:11, action:'enroll'}});
      await call('/admin/ai-reply', {method:'POST', token:admin, body:{client_id:11, action:'enable'}});
      const now=await call('/admin/ai-reply?client_id=11', {token:admin});
      assert.equal(now.data.status, 'active'); assert.equal(now.data.channel_limit, 3);
    }finally{ globalThis.fetch=realFetch; }
  });
});

describe('admin overview (Admin → Clients cards)', ()=>{
  test('one call gives every client with a row its status; clients without a row are left out', async ()=>{
    const {env}=freshEnv();
    await aiAdminAction(env, {client_id:1, action:'disable'}, NOW);           // admin switched off
    await aiReplyEnrollNew(env, 2, NOW-20*DAY);                               // free period over, no plan
    await aiReplyEnrollNew(env, 3, NOW);                                      // in trial
    await aiReplyEnrollNew(env, 4, NOW-20*DAY);                               // paid plan
    const clients=[{Id:1}, {Id:2}, {Id:3}, {Id:4, plan_tier:'standard', plan_status:'active'}, {Id:5}];
    const o=await aiReplyOverview(env, clients, NOW);
    assert.equal(o[1].status, 'off'); assert.equal(o[1].admin_enabled, false);
    assert.equal(o[2].status, 'expired'); assert.equal(o[2].policy, 'new');
    assert.equal(o[3].status, 'trial');
    assert.equal(o[4].status, 'active');
    assert.equal(o[5], undefined);
  });
});
