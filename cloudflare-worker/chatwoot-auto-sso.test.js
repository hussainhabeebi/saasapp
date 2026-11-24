// Passwordless Chatwoot login for new signups (chatwoot_sso_mode='auto'): compliant passwords,
// just-in-time agent creation on click, and no change for existing (unflagged) accounts.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleChannelsChatwootSso, generateChatwootPassword, isChatwootCompatiblePassword, isChatwootAutoSso } from './worker.js';

const env={SESSION_SIGNING_KEY:'test-key', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', CHATWOOT_PLATFORM_TOKEN:'pt', CHATWOOT_INSTANCE_BASE:'https://cw.test'};
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SIGNING_KEY), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function click(email, queryEmail=email){
  const req=new Request('https://w.test/channels/chatwoot-sso?email='+encodeURIComponent(queryEmail), {headers:{Authorization:'Bearer '+await session(7, email)}});
  const r=await handleChannelsChatwootSso(req, env);
  return {status:r.status, data:await r.json()};
}

const realFetch=globalThis.fetch;
let calls, client, cwUsers, failUserCreate;
beforeEach(()=>{
  calls=[]; cwUsers=[]; failUserCreate=false;
  client={Id:7, client_name:'Acme', authentik_email:'boss@x.com', team_emails:'a@x.com,b@x.com', team_names:'{"a@x.com":"Asha"}',
    chatwoot_base:'https://cw.test', chatwoot_account_id:'5', chatwoot_token:'tok', chatwoot_user_id:'11', chatwoot_sso_mode:'auto'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const body=init.body?JSON.parse(init.body):null;
    calls.push({url, method, body});
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    if(url.startsWith('https://nc.test') && url.endsWith('/records/7')) return ok(client);
    if(url.startsWith('https://nc.test') && url.includes('/meta/')) return ok({columns:[{title:'team_chatwoot_passwords'}]});
    if(url.startsWith('https://nc.test') && method==='GET') return ok({list:[client]});
    if(url.startsWith('https://nc.test') && method==='PATCH'){ Object.assign(client, Array.isArray(body)?body[0]:body); return ok({}); }
    let m;
    if(url==='https://cw.test/platform/api/v1/users' && method==='POST'){
      if(failUserCreate) return ok({message:'Email has already been taken'}, 422);
      const u={id:100+cwUsers.length, ...body}; cwUsers.push(u); return ok(u);
    }
    if(url.endsWith('/account_users')) return ok({});
    if(url.endsWith('/inboxes')) return ok({payload:[{id:3}]});
    if(url.endsWith('/inbox_members')) return ok({});
    if((m=url.match(/\/platform\/api\/v1\/users\/(\d+)\/login$/))) return ok({url:'https://cw.test/app/login?sso_auth_token=t'+m[1]});
    throw new Error('unexpected fetch '+method+' '+url);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

describe('Chatwoot-compatible passwords', ()=>{
  test('generated passwords always meet Chatwoot rules', ()=>{
    for(let i=0;i<500;i++){ const p=generateChatwootPassword(); assert.equal(p.length, 20); assert.ok(isChatwootCompatiblePassword(p), p); }
  });
  test('letters-and-numbers-only passwords are not compatible', ()=>{
    assert.equal(isChatwootCompatiblePassword('Abcdefgh1234'), false);
    assert.equal(isChatwootCompatiblePassword('Abcdef1!'), true);
  });
  test('only accounts flagged auto use the new path', ()=>{
    assert.equal(isChatwootAutoSso({chatwoot_sso_mode:'auto'}), true);
    assert.equal(isChatwootAutoSso({}), false);
  });
});

describe('GET /channels/chatwoot-sso for new-signup accounts', ()=>{
  test('owner gets a one-time login link', async()=>{
    const {status, data}=await click('boss@x.com');
    assert.equal(status, 200);
    assert.equal(data.sso, true);
    assert.match(data.url, /sso_auth_token=t11$/);
  });

  test('teammate without a Chatwoot user gets one created on the spot, then a login link', async()=>{
    const {status, data}=await click('a@x.com');
    assert.equal(status, 200);
    assert.equal(data.sso, true);
    assert.equal(cwUsers.length, 1);
    assert.equal(cwUsers[0].name, 'Asha');
    assert.ok(isChatwootCompatiblePassword(cwUsers[0].password));
    assert.equal(JSON.parse(client.team_chatwoot_users)['a@x.com'], 100);
    assert.match(data.url, /sso_auth_token=t100$/);
  });

  test('a teammate already provisioned is not created again', async()=>{
    client.team_chatwoot_users=JSON.stringify({'a@x.com':42});
    const {data}=await click('a@x.com');
    assert.equal(cwUsers.length, 0);
    assert.match(data.url, /t42$/);
  });

  test('the ?email= parameter cannot select another person', async()=>{
    client.team_chatwoot_users=JSON.stringify({'b@x.com':55});
    const {data}=await click('a@x.com', 'b@x.com');
    assert.doesNotMatch(data.url, /t55$/);
  });

  test('someone removed from the team gets no link', async()=>{
    const {status}=await click('gone@x.com');
    assert.equal(status, 403);
  });

  test('if Chatwoot refuses the agent, falls back to the plain link with a reason', async()=>{
    failUserCreate=true;
    const {status, data}=await click('b@x.com');
    assert.equal(status, 200);
    assert.equal(data.sso, false);
    assert.match(data.reason, /already been taken/);
  });
});

describe('first click right after signup (stale cached row)', ()=>{
  test('re-reads the row so the owner still gets the one-time login link', async()=>{
    const stale={...client}; delete stale.chatwoot_user_id; delete stale.chatwoot_account_id;
    env.MATRI_CACHE={get:async k=>k==='client_cfg:7'?JSON.stringify(stale):null, put:async()=>{}, delete:async()=>{}};
    try{
      const {status, data}=await click('boss@x.com');
      assert.equal(status, 200);
      assert.equal(data.sso, true);
      assert.match(data.url, /t11$/);
    }finally{ delete env.MATRI_CACHE; }
  });
});

describe('GET /channels/chatwoot-sso for existing accounts (no flag) is unchanged', ()=>{
  test('teammate without a Chatwoot user keeps the old owner fallback and nothing is created', async()=>{
    delete client.chatwoot_sso_mode;
    const {data}=await click('a@x.com');
    assert.match(data.url, /t11$/);
    assert.equal(cwUsers.length, 0);
  });
  test('manually connected account still gets the plain link', async()=>{
    delete client.chatwoot_sso_mode; delete client.chatwoot_user_id;
    const {data}=await click('boss@x.com');
    assert.equal(data.sso, false);
    assert.equal(data.reason, undefined);
  });
  test('owner still gets the SSO link', async()=>{
    delete client.chatwoot_sso_mode;
    const {data}=await click('boss@x.com');
    assert.equal(data.sso, true);
  });
});
