// Admin → Recover WhatsApp: lists every WhatsApp account customers shared with Onshope (marking which
// client each number belongs to) and connects an orphaned number to a client with Onshope's System
// User token — for signups Meta finished but this app never got the one-time code for.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminWaSharedAccounts, handleAdminWaRecover, handleAdminWaFixDelivery, waE164 } from './worker.js';

const env={SESSION_SIGNING_KEY:'test-key', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', META_SYSTEM_USER_TOKEN:'SYS', META_BUSINESS_ID:'B1'};
async function adminToken(role='admin'){
  const body=btoa(JSON.stringify({role, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SIGNING_KEY), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
const list=async(tok)=>{ const r=await handleAdminWaSharedAccounts(new Request('https://w.test/admin/whatsapp/shared-accounts', {headers:{Authorization:'Bearer '+(tok||await adminToken())}}), env); return {status:r.status, data:await r.json()}; };
const fix=async(b)=>{ const r=await handleAdminWaFixDelivery(new Request('https://w.test/admin/whatsapp/fix-delivery', {method:'POST', headers:{Authorization:'Bearer '+await adminToken()}, body:JSON.stringify(b)}), env); return {status:r.status, data:await r.json()}; };
const recover=async(b)=>{ const r=await handleAdminWaRecover(new Request('https://w.test/admin/whatsapp/recover', {method:'POST', headers:{Authorization:'Bearer '+await adminToken()}, body:JSON.stringify(b)}), env); return {status:r.status, data:await r.json()}; };

const realFetch=globalThis.fetch;
let clients, graphCalls, inboxCreates, numbers, cwInboxes, cwPatches, verifyToken;
beforeEach(()=>{
  graphCalls=[]; inboxCreates=[]; cwPatches=[]; verifyToken='VT93';
  cwInboxes=[{id:77, name:'WhatsApp - +966 53 765 8988', channel_type:'Channel::Whatsapp', phone_number:'+966 53 765 8988'}];
  numbers={W1:[{id:'P1', display_phone_number:'+966 50 000 0001', platform_type:'NOT_APPLICABLE', is_on_biz_app:false}],
           W2:[{id:'P2', display_phone_number:'+971 50 000 0002', platform_type:'CLOUD_API'}]};
  clients={
    7:{Id:7, client_name:'Sky Safari', chatwoot_base:'https://cw.test', chatwoot_account_id:'93', chatwoot_token:'tok'},
    8:{Id:8, client_name:'Other Co', wa_phone_id:'P2', waba_id:'W2'},
  };
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const body=init.body&&typeof init.body==='string'?JSON.parse(init.body):null;
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    const m=url.match(/^https:\/\/nc\.test\/.*\/records\/(\d+)$/);
    if(m && method==='GET') return clients[m[1]]?ok(clients[m[1]]):ok({}, 404);
    if(m && method==='PATCH'){ Object.assign(clients[m[1]], Array.isArray(body)?body[0]:body); return ok({}); }
    if(url.startsWith('https://nc.test') && url.includes('/records?limit=200')) return ok({list:Object.values(clients), pageInfo:{isLastPage:true}});
    if(url.startsWith('https://nc.test') && url.includes('/meta/')) return ok({columns:[{title:'meta_channel_credentials'}]});
    if(url.startsWith('https://nc.test') && url.includes('/records?')) return ok({list:[]});
    if(url.startsWith('https://nc.test') && method==='PATCH'){ const b=Array.isArray(body)?body[0]:body; Object.assign(clients[b.Id], b); return ok({}); }
    if(url.includes('graph.facebook.com')){
      graphCalls.push({url, method, body, auth:init.headers?.Authorization});
      if(url.includes('/B1/client_whatsapp_business_accounts')) return ok({data:[{id:'W1', name:'SKY SAFARI TRAVEL SOLUTIONS KSA', owner_business_info:{name:'SKY SAFARI TRAVEL SOLUTIONS'}},{id:'W2', name:'Other'}]});
      const pn=url.match(/\/(W\d)\/phone_numbers/); if(pn) return ok({data:numbers[pn[1]]||[]});
      if(url.includes('/me?')) return ok({id:'SU1'});
      if(url.includes('/assigned_users')) return ok({success:true});
      if(url.includes('/register')||url.includes('/subscribed_apps')) return ok({success:true});
      if(url.includes('display_phone_number')) return ok({display_phone_number:'+966 53 765 8988', is_on_biz_app:false});
    }
    if(url==='https://cw.test/api/v1/accounts/93/inboxes' && method==='POST'){ inboxCreates.push(body); return ok({id:500+inboxCreates.length}); }
    if(url==='https://cw.test/api/v1/accounts/93/inboxes') return ok({payload:cwInboxes});
    const ib=url.match(/^https:\/\/cw\.test\/api\/v1\/accounts\/93\/inboxes\/(\d+)$/);
    if(ib && method==='PATCH'){ cwPatches.push({id:ib[1], body}); return ok({id:Number(ib[1])}); }
    if(ib) return ok({id:Number(ib[1]), phone_number:'+966 53 765 8988', provider_config:{business_account_id:'W1', phone_number_id:'P1', api_key:'TOK', webhook_verify_token:verifyToken}});
    if(url.startsWith('https://cw.test')) return ok({payload:[]});
    throw new Error('unexpected fetch '+method+' '+url);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

test('lists shared accounts and marks orphaned vs connected numbers', async()=>{
  const {status, data}=await list();
  assert.equal(status, 200);
  const w1=data.accounts.find(a=>a.waba_id==='W1'), w2=data.accounts.find(a=>a.waba_id==='W2');
  assert.equal(w1.owner_business, 'SKY SAFARI TRAVEL SOLUTIONS');
  assert.equal(w1.numbers[0].connected_to, null, 'orphan');
  assert.deepEqual(w2.numbers[0].connected_to, {client_id:8, client_name:'Other Co'});
  assert.ok(graphCalls.every(c=>c.auth==='Bearer SYS'));
});

test('admin only, and needs the System User secrets', async()=>{
  assert.equal((await list('nope.nope')).status, 401);
  assert.equal((await list(await adminToken('client'))).status, 401);
  const saved=env.META_SYSTEM_USER_TOKEN; delete env.META_SYSTEM_USER_TOKEN;
  try{ const {status, data}=await list(); assert.equal(status, 400); assert.match(data.error, /META_SYSTEM_USER_TOKEN/); }
  finally{ env.META_SYSTEM_USER_TOKEN=saved; }
});

test('recovers an orphaned number into the client: registered, subscribed, inbox created, credentials saved', async()=>{
  const {status, data}=await recover({client_id:7, waba_id:'W1', phone_number_id:'P1'});
  assert.equal(status, 200);
  assert.equal(data.chatwoot_inbox_id, '501');
  assert.equal(data.registered, true);
  assert.equal(data.system_user_assigned, true);
  assert.equal(inboxCreates[0].channel.provider_config.phone_number_id, 'P1');
  assert.equal(inboxCreates[0].channel.provider_config.api_key, 'SYS');
  assert.ok(graphCalls.some(c=>c.url.includes('/P1/register')));
  assert.ok(graphCalls.some(c=>c.url.includes('/W1/subscribed_apps')));
  assert.equal(clients[7].wa_phone_id, 'P1');
  assert.equal(clients[7].chatwoot_inbox_id, '501');
});

test('a number already on Cloud API is not re-registered; one on the WhatsApp Business app is treated as coexistence', async()=>{
  numbers.W1=[{id:'P1', display_phone_number:'+966', platform_type:'CLOUD_API'}];
  await recover({client_id:7, waba_id:'W1', phone_number_id:'P1'});
  assert.ok(!graphCalls.some(c=>c.url.includes('/register')));
  graphCalls=[]; inboxCreates=[]; delete clients[7].wa_phone_id; delete clients[7].meta_channel_credentials; delete clients[7].chatwoot_inbox_id;
  numbers.W1=[{id:'P1', display_phone_number:'+966', platform_type:'NOT_APPLICABLE', is_on_biz_app:true}];
  const {data}=await recover({client_id:7, waba_id:'W1', phone_number_id:'P1'});
  assert.equal(data.coexistence, true);
  assert.ok(!graphCalls.some(c=>c.url.includes('/register')));
  assert.deepEqual(graphCalls.find(c=>c.url.includes('/subscribed_apps')).body.subscribed_fields, ['messages','smb_message_echoes']);
});

test('refuses a number connected to another client, one not on the account, or a client without Chatwoot', async()=>{
  let r=await recover({client_id:7, waba_id:'W2', phone_number_id:'P2'});
  assert.equal(r.status, 409); assert.match(r.data.error, /Other Co/);
  r=await recover({client_id:7, waba_id:'W1', phone_number_id:'P9'});
  assert.equal(r.status, 400);
  clients[9]={Id:9, client_name:'No CW'};
  r=await recover({client_id:9, waba_id:'W1', phone_number_id:'P1'});
  assert.equal(r.status, 400); assert.match(r.data.error, /Chatwoot/);
  assert.equal(inboxCreates.length, 0);
});

test('recovery points the account\'s webhook at the new Chatwoot inbox with a plain E.164 number', async()=>{
  await recover({client_id:7, waba_id:'W1', phone_number_id:'P1'});
  assert.equal(inboxCreates[0].channel.phone_number, '+966537658988');
  const sub=graphCalls.find(c=>c.url.includes('/W1/subscribed_apps'));
  assert.deepEqual(sub.body, {override_callback_uri:'https://cw.test/webhooks/whatsapp/+966537658988', verify_token:'VT93'});
});

test('Fix incoming messages: E.164 phone in Chatwoot and the webhook pointed at the inbox', async()=>{
  const {status, data}=await fix({client_id:7});
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.deepEqual(cwPatches, [{id:'77', body:{channel:{phone_number:'+966537658988'}}}]);
  const sub=graphCalls.find(c=>c.url.includes('/W1/subscribed_apps'));
  assert.equal(sub.auth, 'Bearer TOK', 'uses the inbox\'s own token');
  assert.deepEqual(sub.body, {override_callback_uri:'https://cw.test/webhooks/whatsapp/+966537658988', verify_token:'VT93'});
  assert.equal(data.results[0].webhook, 'https://cw.test/webhooks/whatsapp/+966537658988');
});

test('Fix incoming messages reports, rather than hides, a missing verify token', async()=>{
  verifyToken='';
  const {data}=await fix({client_id:7});
  assert.equal(data.ok, false);
  assert.match(data.results[0].webhook_note, /verify token/);
  assert.ok(graphCalls.some(c=>c.url.includes('/W1/subscribed_apps')), 'still subscribes the app');
});

test('waE164 strips formatting', ()=>{
  assert.equal(waE164('+966 53 765 8988'), '+966537658988');
  assert.equal(waE164('00971-50-000-0002'), '+971500000002');
  assert.equal(waE164(''), '');
});
