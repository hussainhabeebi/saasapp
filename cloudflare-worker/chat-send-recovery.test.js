// Chats replies survive a dead Chatwoot conversation (404) and a Chatwoot outage: the contact's
// current conversation is found and saved, else the reply goes straight to WhatsApp's Cloud API.
// New signups survive a failed NocoDB create: the real reason is logged, a retry never duplicates.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chatSendWithRecovery, provisionNewClientRecord, _resetNcHealth } from './worker.js';

const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
const c={Id:7, chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok',
  chatwoot_inbox_id:'3', wa_phone_id:'PH1', wa_token:'WAT', waba_id:'WB1'};
const lead={Id:55, ClientId:7, Phone:'+919876543210', InboxId:'3', ConversationID:'100'};
const realFetch=globalThis.fetch;
let calls, cw, meta, nc;
const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
beforeEach(()=>{
  _resetNcHealth();
  calls=[]; cw={dead:new Set(['100']), down:false, convs:[{id:100, inbox_id:3, last_activity_at:5}, {id:140, inbox_id:9, last_activity_at:9}, {id:130, inbox_id:3, last_activity_at:8}]};
  meta={fail:null}; nc={createFails:[], created:null, findAfterCreate:false};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    calls.push({url, method, body:init.body});
    if(url.startsWith('https://cw.test')){
      if(cw.down) return ok({error:'bad gateway'}, 502);
      const m=url.match(/conversations\/(\d+)\/messages$/);
      if(m&&method==='POST') return cw.dead.has(m[1])?ok({error:'Resource could not be found'}, 404):ok({id:777});
      if(url.includes('/contacts/search')) return ok({payload:[{id:1, phone_number:'+919876543210'}]});
      if(url.includes('/contacts/1/conversations')) return ok({payload:cw.convs});
      return ok({});
    }
    if(url.startsWith('https://graph.facebook.com')) return meta.fail?ok({error:meta.fail}, 400):ok({messages:[{id:'wamid.X'}]});
    if(url.startsWith('https://nc.test')){
      if(url.includes('/records/55')) return ok(lead);
      if(url.includes('/meta/')) return ok({columns:[{title:'signup_flow'}]});
      if(method==='POST'&&url.includes('/records')){
        const f=nc.createFails.shift();
        if(f){ if(f.persist) nc.findAfterCreate=true; return ok({msg:f.msg}, f.status); }
        nc.created=JSON.parse(init.body); return ok({Id:9, ...nc.created});
      }
      if(method==='GET'&&url.includes('authentik_email')) return ok({list:nc.findAfterCreate?[{Id:12, authentik_email:'new@x.com'}]:[]});
      return ok({list:[]});
    }
    return ok({});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

test('a live conversation is sent to as before', async()=>{
  cw.dead.clear();
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'hi'});
  assert.equal(r.via, 'chatwoot'); assert.equal(r.conv_id, '100');
});

test('a 404 conversation: the contact\'s current one in the same inbox is used and saved on the lead', async()=>{
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'2 nights'});
  assert.equal(r.via, 'chatwoot'); assert.equal(r.conv_id, '130');
  const patch=calls.find(x=>x.url.startsWith('https://nc.test')&&x.method==='PATCH');
  assert.deepEqual(JSON.parse(patch.body), {Id:55, ConversationID:'130'});
  assert.ok(!calls.some(x=>x.url.startsWith('https://graph.facebook.com')));
});

test('no other conversation: sent straight through WhatsApp Cloud API', async()=>{
  cw.convs=[{id:100, inbox_id:3}];
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'How much'});
  assert.equal(r.via, 'whatsapp');
  const m=calls.find(x=>x.url.startsWith('https://graph.facebook.com'));
  assert.ok(m.url.includes('/PH1/messages'));
  assert.deepEqual(JSON.parse(m.body), {messaging_product:'whatsapp', to:'919876543210', type:'text', text:{body:'How much'}});
});

test('Chatwoot down: sent straight through WhatsApp Cloud API', async()=>{
  cw.down=true;
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'});
  assert.equal(r.via, 'whatsapp');
});

test('WhatsApp\'s own refusal is the error shown', async()=>{
  cw.down=true; meta.fail={message:'Re-engagement message', code:131047};
  await assert.rejects(chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'}), /WhatsApp: Re-engagement message \(#131047\)/);
});

test('a token problem (401) is reported, not worked around', async()=>{
  globalThis.fetch=async()=>ok({error:'You are not authorized'}, 401);
  await assert.rejects(chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'}), /Chatwoot HTTP 401/);
});

test('a 404 conversation: one on another of the account\'s numbers is never used — the reply goes from the customer\'s own number', async()=>{
  cw.convs=[{id:100, inbox_id:3, last_activity_at:5}, {id:140, inbox_id:9, last_activity_at:9}];
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'});
  assert.equal(r.via, 'whatsapp');
  assert.ok(!calls.some(x=>x.url.includes('/conversations/140/')));
  assert.ok(calls.find(x=>x.url.startsWith('https://graph.facebook.com')).url.includes('/PH1/messages'));
});

test('several numbers and no record of which one the customer wrote to: not sent from the main number', async()=>{
  const two={...c, meta_channel_credentials:JSON.stringify([{inbox_id:'3', wa_phone_id:'PH1', wa_token:'A', waba_id:'W'}, {inbox_id:'9', wa_phone_id:'PH9', wa_token:'B', waba_id:'W'}])};
  const blank={...lead, InboxId:''};
  const prev=globalThis.fetch;
  globalThis.fetch=async(url, init)=>String(url).includes('/records/55')?ok(blank):prev(url, init);
  cw.down=true;
  await assert.rejects(chatSendWithRecovery(env, two, 7, {convId:'100', leadId:55, outText:'x'}));
  assert.ok(!calls.some(x=>x.url.startsWith('https://graph.facebook.com')));
});

test('replying from another number the customer wrote to goes through that number\'s conversation', async()=>{
  cw.dead.clear();
  const db={prepare:()=>({bind:()=>({all:async()=>({results:[{inbox:'9', at:'2026-12-05'}, {inbox:'3', at:'2026-12-04'}]}), first:async()=>null, run:async()=>({})})})};
  const r=await chatSendWithRecovery({...env, DB:db}, c, 7, {convId:'100', leadId:55, outText:'from the other number', inboxId:'9'});
  assert.equal(r.conv_id, '140'); assert.equal(r.inbox_id, '9');
  assert.ok(calls.some(x=>x.method==='POST'&&x.url.includes('/conversations/140/messages')));
  assert.ok(!calls.some(x=>x.method==='POST'&&x.url.includes('/conversations/100/messages')));
});

test('a number the customer never wrote to is refused', async()=>{
  await assert.rejects(chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x', inboxId:'9'}), /has not written to that number/);
  assert.ok(!calls.some(x=>x.method==='POST'&&/messages$/.test(x.url)));
});

test('choosing the number the customer wrote to last is the normal reply', async()=>{
  cw.dead.clear();
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x', inboxId:'3'});
  assert.equal(r.conv_id, '100'); assert.equal(r.inbox_id, '3');
});

test('signup: a refused create (unknown column) is retried with the core fields', async()=>{
  nc.createFails=[{status:400, msg:'Field bot_reply_disabled not found'}];
  const {rec, error}=await provisionNewClientRecord(env, 'new@x.com');
  assert.ok(!error); assert.equal(rec.Id, 9);
  assert.deepEqual(nc.created, {client_name:'New', authentik_email:'new@x.com'});
  assert.equal(rec.signup_flow, 'v2'); assert.equal(rec.bot_reply_disabled, 'Yes');
});

test('signup: a timed-out create that did go through is not made twice', async()=>{
  nc.createFails=[{status:504, msg:'timeout', persist:true}];
  const {rec}=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(rec.Id, 12);
  assert.equal(calls.filter(x=>x.method==='POST'&&x.url.includes('/records')&&!x.url.includes('/meta/')).length, 1);
});

test('signup: a 5xx is tried once more, then fails with the friendly message', async()=>{
  nc.createFails=[{status:502, msg:'a'}, {status:502, msg:'b'}];
  const r=await provisionNewClientRecord(env, 'new@x.com');
  assert.match(r.error, /Could not create your account/);
  nc.createFails=[{status:502, msg:'a'}];
  const r2=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(r2.rec.Id, 9);
});

test('signup and login never call the external n8n onboarding webhook', async()=>{
  const {rec}=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(rec.Id, 9);
  assert.ok(!calls.some(x=>/leadvyne-onboard|n8n/.test(x.url)));
  const src=await import('node:fs').then(fs=>fs.readFileSync(new URL('./worker.js', import.meta.url), 'utf8'));
  assert.ok(!src.includes('leadvyne-onboard'));
});
