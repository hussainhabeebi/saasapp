// Channels → Connect WhatsApp (Meta Embedded Signup → POST /channels/whatsapp/connect): the WhatsApp
// inbox is created in the client's own Chatwoot account and its id is saved as chatwoot_inbox_id —
// also on the first try right after signup, when the KV-cached row doesn't have the Chatwoot account yet.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleChannelsWhatsappConnect } from './worker.js';

const env={SESSION_SIGNING_KEY:'test-key', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', META_APP_ID:'app', META_APP_SECRET:'sec'};
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SIGNING_KEY), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function connect(){
  const req=new Request('https://w.test/channels/whatsapp/connect', {method:'POST', headers:{Authorization:'Bearer '+await session(7,'cit@x.com')}, body:JSON.stringify({code:'c0de', waba_id:'W1', phone_number_id:'P1'})});
  const r=await handleChannelsWhatsappConnect(req, env);
  return {status:r.status, data:await r.json()};
}

const realFetch=globalThis.fetch;
let client, inboxCreates;
beforeEach(()=>{
  inboxCreates=[];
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
    if(url.includes('graph.facebook.com') && url.includes('/oauth/access_token')) return ok({access_token:'META_TOKEN'});
    if(url.includes('graph.facebook.com') && url.includes('/subscribed_apps')) return ok({success:true});
    if(url.includes('graph.facebook.com') && url.includes('display_phone_number')) return ok({display_phone_number:'+91 90000 00000'});
    if(url==='https://cw.test/api/v1/accounts/95/inboxes' && method==='POST'){ inboxCreates.push(body); return ok({id:4321, name:body.name}); }
    if(url==='https://cw.test/api/v1/accounts/95/inboxes') return ok({payload:[]});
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
