// Channels → Connect WhatsApp (Meta Embedded Signup → POST /channels/whatsapp/connect): the WhatsApp
// inbox is created in the client's own Chatwoot account and its id is saved as chatwoot_inbox_id —
// also on the first try right after signup, when the KV-cached row doesn't have the Chatwoot account yet.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleChannelsWhatsappConnect, handleChannelsMetaConfig, splitChannelCounts, channelLimitError } from './worker.js';

const env={SESSION_SIGNING_KEY:'test-key', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', META_APP_ID:'app', META_APP_SECRET:'sec'};
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SIGNING_KEY), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function connect(extra={phone_number_id:'P1'}, base={code:'c0de', waba_id:'W1'}){
  const req=new Request('https://w.test/channels/whatsapp/connect', {method:'POST', headers:{Authorization:'Bearer '+await session(7,'cit@x.com')}, body:JSON.stringify({...base, ...extra})});
  const r=await handleChannelsWhatsappConnect(req, env);
  return {status:r.status, data:await r.json()};
}

const realFetch=globalThis.fetch;
let client, inboxCreates, graphCalls, phoneNumbers, grantedScopes, existingInboxes;
beforeEach(()=>{
  existingInboxes=[]; inboxCreates=[]; graphCalls=[]; phoneNumbers=[{id:'P1', display_phone_number:'+971 56 984 1511'}]; grantedScopes=[{scope:'whatsapp_business_management', target_ids:['W1']},{scope:'whatsapp_business_messaging', target_ids:['W1']}]; delete env.META_GRAPH_VERSION;
  client={Id:7, client_name:'Citadel', authentik_email:'cit@x.com', signup_flow:'v2',
    chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok', chatwoot_user_id:'209'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const body=init.body&&typeof init.body==='string'?JSON.parse(init.body):null;
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    if(url.startsWith('https://nc.test') && url.endsWith('/records/7')) return ok(client);
    if(url.startsWith('https://nc.test') && url.includes('/meta/')) return ok({columns:[{title:'meta_channel_credentials'}]});
    if(url.startsWith('https://nc.test') && method==='GET') return ok({list:[]});
    if(url.startsWith('https://nc.test') && method==='PATCH'){ Object.assign(client, Array.isArray(body)?body[0]:body); return ok({}); }
    if(url.includes('graph.facebook.com')) graphCalls.push({url, method, body});
    if(url.includes('graph.facebook.com') && url.includes('/oauth/access_token')) return ok({access_token:'META_TOKEN'});
    if(url.includes('graph.facebook.com') && url.includes('/W1/phone_numbers')) return ok({data:phoneNumbers});
    if(url.includes('graph.facebook.com') && url.includes('/subscribed_apps')) return ok({success:true});
    if(url.includes('graph.facebook.com') && url.includes('/register')) return ok({success:true});
    if(url.includes('graph.facebook.com') && url.includes('/debug_token')) return ok({data:{granular_scopes:grantedScopes}});
    if(url.includes('graph.facebook.com') && url.includes('display_phone_number')) return ok({display_phone_number:'+91 90000 00000'});
    if(url==='https://cw.test/api/v1/accounts/95/inboxes' && method==='POST'){ inboxCreates.push(body); return ok({id:4320+inboxCreates.length, name:body.name}); }
    if(url==='https://cw.test/api/v1/accounts/95/inboxes') return ok({payload:existingInboxes});
    if(/^https:\/\/cw\.test\/api\/v1\/accounts\/95\/inboxes\/\d+$/.test(url)) return ok({id:Number(url.split('/').pop()), provider_config:{webhook_verify_token:'VT'}});
    throw new Error('unexpected fetch '+method+' '+url);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; delete env.MATRI_CACHE; });

test('creates the WhatsApp inbox in the client\'s own Chatwoot account and saves its Inbox ID', async()=>{
  const {status, data}=await connect();
  assert.equal(status, 200);
  assert.equal(data.chatwoot_inbox_id, '4321');
  assert.equal(inboxCreates.length, 1);
  assert.equal(inboxCreates[0].channel.provider_config.phone_number_id, 'P1');
  assert.equal(client.chatwoot_inbox_id, '4321');
  assert.equal(client.waba_id, 'W1');
  assert.equal(client.wa_phone_id, 'P1');
});

test('right after signup (stale cached row without the Chatwoot account) it still connects', async()=>{
  const stale={Id:7, authentik_email:'cit@x.com', signup_flow:'v2'};
  env.MATRI_CACHE={get:async k=>k==='client_cfg:7'?JSON.stringify(stale):null, put:async()=>{}, delete:async()=>{}};
  const {status, data}=await connect();
  assert.equal(status, 200);
  assert.equal(client.chatwoot_inbox_id, '4321');
  assert.equal(data.chatwoot_inbox_id, '4321');
});

test('existing accounts (no flag) keep the old behaviour on a stale cached row', async()=>{
  const stale={Id:7, authentik_email:'cit@x.com'};
  env.MATRI_CACHE={get:async k=>k==='client_cfg:7'?JSON.stringify(stale):null, put:async()=>{}, delete:async()=>{}};
  const {status}=await connect();
  assert.equal(status, 400);
  assert.equal(inboxCreates.length, 0);
});

test('a new signup is marked signup_flow v2; existing rows are not touched', async()=>{
  const { provisionNewClientRecord }=await import('./worker.js');
  let created=null;
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    if(url.includes('/meta/')) return new Response(JSON.stringify({columns:[{title:'signup_flow'}]}));
    if(method==='POST'){ created=JSON.parse(init.body); return new Response(JSON.stringify({Id:9, ...created})); }
    return new Response(JSON.stringify({list:[]}));
  };
  const {rec}=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(rec.signup_flow, 'v2');
  assert.equal(created.signup_flow, 'v2');
});

test('coexistence (number stays on the WhatsApp Business app): number looked up, echoes subscribed, inbox saved', async()=>{
  const {status, data}=await connect({is_coexistence:true});
  assert.equal(status, 200);
  assert.equal(data.wa_phone_id, 'P1');
  assert.equal(client.chatwoot_inbox_id, '4321');
  const sub=graphCalls.find(c=>c.url.includes('/subscribed_apps'));
  assert.deepEqual(sub.body.subscribed_fields, ['messages','smb_message_echoes']);
  assert.ok(!graphCalls.some(c=>c.url.includes('/register')), 'a coexistence number is never re-registered');
});

test('coexistence with several numbers on the account is refused rather than guessing', async()=>{
  phoneNumbers=[{id:'P1'},{id:'P2'}];
  const {status}=await connect({is_coexistence:true});
  assert.equal(status, 502);
  assert.equal(inboxCreates.length, 0);
});

test('a new number points its webhook at the Chatwoot inbox and is registered so it isn\'t left Pending', async()=>{
  await connect();
  const sub=graphCalls.find(c=>c.url.includes('/subscribed_apps'));
  assert.deepEqual(sub.body, {override_callback_uri:'https://cw.test/webhooks/whatsapp/+919000000000', verify_token:'VT'});
  assert.equal(inboxCreates[0].channel.phone_number, '+919000000000', 'plain E.164 — Chatwoot matches webhooks on it');
  assert.equal(inboxCreates[0].name, 'WhatsApp - +91 90000 00000', 'name keeps the readable number');
  const reg=graphCalls.find(c=>c.url.includes('/P1/register'));
  assert.equal(reg.method, 'POST');
  assert.equal(reg.body.messaging_product, 'whatsapp');
  assert.match(reg.body.pin, /^\d{6}$/);
});

test('coexistence numbers are never re-registered (they stay on the WhatsApp Business app)', async()=>{
  await connect({is_coexistence:true});
  assert.ok(!graphCalls.some(c=>c.url.includes('/register')));
});

test('only the code reached the page (FINISH_ONLY_WABA / window closed early): account and number are found from the token', async()=>{
  const {status, data}=await connect({}, {code:'c0de'});
  assert.equal(status, 200);
  assert.equal(data.waba_id, 'W1');
  assert.equal(data.wa_phone_id, 'P1');
  assert.equal(inboxCreates.length, 1);
  assert.equal(client.chatwoot_inbox_id, '4321');
});

test('a business account id without a phone number id: the single number is looked up', async()=>{
  const {status, data}=await connect({});
  assert.equal(status, 200);
  assert.equal(data.wa_phone_id, 'P1');
});

test('no number on the account yet gives a clear error instead of an orphan', async()=>{
  phoneNumbers=[];
  const {status, data}=await connect({});
  assert.equal(status, 502);
  assert.match(data.error, /No phone number/);
  assert.equal(inboxCreates.length, 0);
});

test('an ambiguous token (several business accounts granted, none sent) is refused rather than guessing', async()=>{
  grantedScopes=[{scope:'whatsapp_business_management', target_ids:['W1','W2']}];
  const {status}=await connect({}, {code:'c0de'});
  assert.equal(status, 502);
  assert.equal(inboxCreates.length, 0);
});

test('connecting a second, different number adds a second inbox and keeps the first as primary', async()=>{
  await connect();
  phoneNumbers=[{id:'P2', display_phone_number:'+971 50 000 0002'}];
  const {status, data}=await connect({phone_number_id:'P2'});
  assert.equal(status, 200);
  assert.equal(inboxCreates.length, 2);
  assert.equal(data.wa_phone_id, 'P2');
  assert.equal(client.wa_phone_id, 'P1', 'primary number unchanged');
  const creds=JSON.parse(client.meta_channel_credentials);
  assert.deepEqual(creds.map(x=>x.wa_phone_id).sort(), ['P1','P2']);
});

test('connecting the same number again is refused instead of creating a duplicate inbox', async()=>{
  await connect();
  const {status, data}=await connect();
  assert.equal(status, 409);
  assert.match(data.error, /already connected to your account/);
  assert.equal(inboxCreates.length, 1);
  // also when the number is only found by lookup
  const again=await connect({}, {code:'c0de'});
  assert.equal(again.status, 409);
  assert.equal(inboxCreates.length, 1);
});

test('the code is still required', async()=>{
  assert.equal((await connect({}, {waba_id:'W1'})).status, 400);
});

test('Meta API version comes from Cloudflare (META_GRAPH_VERSION), v18.0 when not set', async()=>{
  await connect();
  assert.ok(graphCalls.every(c=>c.url.includes('/v18.0/')));
  graphCalls=[]; inboxCreates=[]; delete client.chatwoot_inbox_id; delete client.wa_phone_id; delete client.meta_channel_credentials;
  env.META_GRAPH_VERSION='v26.0';
  await connect();
  assert.ok(graphCalls.length && graphCalls.every(c=>c.url.includes('/v26.0/')));
});

test('the settings route gives the dashboard app id, configuration id and version — never the secret', async()=>{
  const r=handleChannelsMetaConfig(new Request('https://w.test/channels/meta-config'), {META_APP_ID:'958889290317772', META_APP_SECRET:'shh', META_WHATSAPP_CONFIG_ID:'1628996898332605', META_GRAPH_VERSION:'v26.0'});
  const d=await r.json();
  assert.deepEqual(d, {app_id:'958889290317772', config_id:'1628996898332605', api_version:'v26.0'});
  assert.ok(!JSON.stringify(d).includes('shh'));
});

test('WhatsApp numbers count toward the plan\'s total channels (AI Starter: 3 in total)', async()=>{
  client.plan_tier='standard';
  existingInboxes=[{id:1, channel_type:'Channel::WebWidget'}, {id:2, channel_type:'Channel::Email'}];
  assert.equal((await connect()).status, 200, '2 other channels + 1 WhatsApp = 3 fits');
  existingInboxes=[{id:1, channel_type:'Channel::WebWidget'}, {id:2, channel_type:'Channel::Email'}, {id:3, channel_type:'Channel::Api'}];
  const {status, data}=await connect({phone_number_id:'P3'});
  assert.equal(status, 402);
  assert.match(data.error, /3 channels in total/);
});

test('the WhatsApp limit is enforced on its own', async()=>{
  client.plan_tier='basic';
  existingInboxes=[{id:1, channel_type:'Channel::Whatsapp'}];
  const {status, data}=await connect({phone_number_id:'P2'});
  assert.equal(status, 402);
  assert.match(data.error, /1 WhatsApp number\./);
  assert.equal(inboxCreates.length, 0);
  client.plan_tier='standard';
  assert.equal((await connect({phone_number_id:'P2'})).status, 200, 'AI Starter allows up to 3 numbers');
});

test('splitChannelCounts separates WhatsApp from every other channel', ()=>{
  assert.deepEqual(splitChannelCounts([{channel_type:'Channel::Whatsapp'},{channel_type:'Channel::WebWidget'},{channel_type:'Channel::Email'}]), {whatsapp:1, other:2, total:3});
  assert.deepEqual(splitChannelCounts(null), {whatsapp:0, other:0, total:0});
});

test('WhatsApp Shop cart relay on: its webhook override is left alone', async()=>{
  client.wa_shop_config=JSON.stringify({carts:true});
  await connect();
  const subs=graphCalls.filter(c=>c.url.includes('/subscribed_apps'));
  assert.ok(subs.every(c=>!c.body?.override_callback_uri));
});

test('channel limit is one total for WhatsApp and other channels together', ()=>{
  const ent={label:'Enterprise', max_channels:10, max_whatsapp:10}, pro={label:'AI Pro', max_channels:5, max_whatsapp:5};
  const starter={label:'AI Starter', max_channels:3, max_whatsapp:3}, bc={label:'Broadcast', max_channels:1, max_whatsapp:1, whatsapp_only:true};
  assert.equal(channelLimitError(ent, {whatsapp:6, other:3}, 'whatsapp'), '');
  assert.match(channelLimitError(ent, {whatsapp:6, other:4}, 'whatsapp'), /10 channels in total/);
  assert.match(channelLimitError(ent, {whatsapp:9, other:1}, 'other'), /10 channels in total/);
  assert.match(channelLimitError(pro, {whatsapp:2, other:3}, 'whatsapp'), /5 channels in total/);
  assert.equal(channelLimitError(starter, {whatsapp:1, other:1}, 'other'), '');
  assert.match(channelLimitError(bc, {whatsapp:0, other:0}, 'other'), /WhatsApp only/);
  assert.match(channelLimitError(bc, {whatsapp:1, other:0}, 'whatsapp'), /1 WhatsApp number/);
  assert.equal(channelLimitError(null, {whatsapp:50, other:50}, 'other'), '');
});
