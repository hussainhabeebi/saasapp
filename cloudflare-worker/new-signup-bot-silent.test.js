// New signups start with the bot silent: bot_reply_disabled='Yes' and no prompt, and the engine
// never sends an AI reply for a new-signup account until a prompt is written. Existing accounts
// (no chatwoot_sso_mode) are unaffected.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { engineAutoBotSilenced, engineDeliverReply, provisionNewClientRecord } from './worker.js';

const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
const realFetch=globalThis.fetch;
let sends, created;
beforeEach(()=>{
  sends=[]; created=null;
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    if(url.startsWith('https://cw.test')){ if(/\/messages$/.test(url) && method==='POST') sends.push(url); return ok({id:1}); }
    if(url.startsWith('https://nc.test') && url.includes('/meta/')) return ok({columns:[{title:'chatwoot_sso_mode'}]});
    if(url.startsWith('https://nc.test') && method==='POST'){ created=JSON.parse(init.body); return ok({Id:9, ...created}); }
    return ok({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

const cw={chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok'};

test('a new signup is created with the bot switched off and no prompt', async()=>{
  const {rec}=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(rec.bot_reply_disabled, 'Yes');
  assert.equal(rec.chatwoot_sso_mode, 'auto');
  assert.ok(!rec.main_prompt);
});

test('silenced only for new-signup accounts without a prompt', ()=>{
  assert.equal(engineAutoBotSilenced({chatwoot_sso_mode:'auto', main_prompt:''}), true);
  assert.equal(engineAutoBotSilenced({chatwoot_sso_mode:'auto', main_prompt:'   '}), true);
  assert.equal(engineAutoBotSilenced({chatwoot_sso_mode:'auto', main_prompt:'You are…'}), false);
  assert.equal(engineAutoBotSilenced({main_prompt:''}), false);
});

test('new signup, bot switched on but no prompt: nothing is sent', async()=>{
  const c={Id:9, chatwoot_sso_mode:'auto', bot_reply_disabled:'No', main_prompt:'', ...cw};
  assert.equal(await engineDeliverReply(env, c, '9', 55, 'Hello!'), false);
  assert.equal(sends.length, 0);
});

test('new signup, bot switched on and prompt written: the reply is sent', async()=>{
  const c={Id:9, chatwoot_sso_mode:'auto', bot_reply_disabled:'No', main_prompt:'You are the assistant for Acme.', ...cw};
  await engineDeliverReply(env, c, '9', 55, 'Hello!');
  assert.ok(sends.length>=1);
});

test('existing account without a prompt still replies as before', async()=>{
  const c={Id:3, bot_reply_disabled:'No', main_prompt:'', ...cw};
  await engineDeliverReply(env, c, '3', 55, 'Hello!');
  assert.ok(sends.length>=1);
});
