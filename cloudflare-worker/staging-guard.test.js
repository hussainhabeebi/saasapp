// Staging safety guard (staging-guard.js, worker-staging-entry.js): production NocoDB ids are
// swapped for the staging copy's, WhatsApp / Chatwoot / email are refused, and nothing runs
// until the staging settings are valid.
import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {stagingConfig, stagingRewriteNocodbUrl, stagingDecide, stagingWrapFetch} from './staging-guard.js';

const MAP={mxl33bg4wi70fqj:'mstagingclient1', mvg6rcw0ia5qqrx:'mstagingleads01', pprodbase000001:'pstagingbase001'};
const ENV={STAGING:'true', NOCODB_BASE:'https://whizz.aiingo.com', CHATWOOT_INSTANCE_BASE:'https://app.aiingo.com', STAGING_NOCODB_TABLE_MAP:JSON.stringify(MAP)};

describe('settings', ()=>{
  test('valid settings', ()=>{
    const c=stagingConfig(ENV);
    assert.equal(c.ok, true, c.error);
    assert.equal(c.nocodbOrigin, 'https://whizz.aiingo.com');
    assert.ok(c.block.has('graph.facebook.com') && c.block.has('app.aiingo.com'));
  });
  test('fails closed: not staging, no map, bad map, self-map, a staging id that is a production id', ()=>{
    assert.equal(stagingConfig({...ENV, STAGING:''}).ok, false);
    assert.equal(stagingConfig({...ENV, STAGING_NOCODB_TABLE_MAP:''}).ok, false);
    assert.equal(stagingConfig({...ENV, STAGING_NOCODB_TABLE_MAP:'{}'}).ok, false);
    assert.equal(stagingConfig({...ENV, STAGING_NOCODB_TABLE_MAP:'[1]'}).ok, false);
    assert.equal(stagingConfig({...ENV, STAGING_NOCODB_TABLE_MAP:'{"mxl33bg4wi70fqj":"mxl33bg4wi70fqj"}'}).ok, false);
    assert.equal(stagingConfig({...ENV, STAGING_NOCODB_TABLE_MAP:'{"mxl33bg4wi70fqj":"mvg6rcw0ia5qqrx","mvg6rcw0ia5qqrx":"mstagingleads01"}'}).ok, false);
    assert.equal(stagingConfig({...ENV, STAGING_NOCODB_TABLE_MAP:'{"a b":"x"}'}).ok, false);
  });
  test('allow / block lists', ()=>{
    const c=stagingConfig({...ENV, STAGING_BLOCK_HOSTS:'api.example.com', STAGING_ALLOW_HOSTS:'graph.facebook.com'});
    assert.ok(c.block.has('api.example.com'));
    assert.ok(!c.block.has('graph.facebook.com') && c.allow.has('graph.facebook.com'));
  });
});

describe('NocoDB ids', ()=>{
  test('path segments and query values are swapped, whole ids only', ()=>{
    assert.equal(stagingRewriteNocodbUrl('https://whizz.aiingo.com/api/v2/tables/mvg6rcw0ia5qqrx/records?where=(ClientId,eq,9)&limit=5', MAP),
      'https://whizz.aiingo.com/api/v2/tables/mstagingleads01/records?where=%28ClientId%2Ceq%2C9%29&limit=5');
    assert.equal(stagingRewriteNocodbUrl('https://whizz.aiingo.com/api/v2/meta/bases/pprodbase000001/tables', MAP),
      'https://whizz.aiingo.com/api/v2/meta/bases/pstagingbase001/tables');
    assert.match(stagingRewriteNocodbUrl('https://whizz.aiingo.com/api/v2/x?fk=mxl33bg4wi70fqj', MAP), /fk=mstagingclient1/);
    assert.match(stagingRewriteNocodbUrl('https://whizz.aiingo.com/api/v2/x?q=amxl33bg4wi70fqjz', MAP), /q=amxl33bg4wi70fqjz/);
  });
  test('decisions', ()=>{
    const c=stagingConfig(ENV);
    assert.equal(stagingDecide('https://whizz.aiingo.com/api/v2/tables/mxl33bg4wi70fqj/records', c).url, 'https://whizz.aiingo.com/api/v2/tables/mstagingclient1/records');
    assert.equal(stagingDecide('https://whizz.aiingo.com/api/v2/tables/mstagingleads01/records', c).action, 'pass');
    assert.equal(stagingDecide('https://graph.facebook.com/v26.0/123/messages', c).action, 'block');
    assert.equal(stagingDecide('https://app.aiingo.com/api/v1/accounts/1/conversations/5/messages', c).action, 'block');
    assert.equal(stagingDecide('https://api.resend.com/emails', c).action, 'block');
    assert.equal(stagingDecide('https://api.anthropic.com/v1/messages', c).action, 'pass');
    // Shared Authentik: sign-in works, the admin API (create / delete logins) does not.
    const a=stagingConfig({...ENV, AUTHENTIK_BASE:'https://secure.leadvyne.com'});
    assert.equal(stagingDecide('https://secure.leadvyne.com/application/o/token/', a).action, 'pass');
    assert.equal(stagingDecide('https://secure.leadvyne.com/application/o/userinfo/', a).action, 'pass');
    assert.equal(stagingDecide('https://secure.leadvyne.com/api/v3/core/users/12/', a).action, 'block');
    // Not configured: NocoDB is refused.
    const off=stagingConfig({...ENV, STAGING_NOCODB_TABLE_MAP:''});
    assert.equal(stagingDecide('https://whizz.aiingo.com/api/v2/tables/mxl33bg4wi70fqj/records', off).action, 'block');
  });
});

describe('wrapped fetch', ()=>{
  const calls=[];
  const real=async (input)=>{ calls.push(typeof input==='string'?input:input.url); return new Response('{}'); };
  test('rewrites, blocks, passes; before settings it refuses NocoDB-shaped requests', async ()=>{
    let cfg=null;
    const f=stagingWrapFetch(real, ()=>cfg, {internal:u=>u.includes('/inbox-pro/media/')});
    const r0=await f('https://whizz.aiingo.com/api/v2/tables/mxl33bg4wi70fqj/records');
    assert.equal(r0.status, 403);
    assert.equal((await f('https://graph.facebook.com/v26.0/1/messages',{method:'POST'})).status, 403);
    cfg=stagingConfig(ENV);
    await f(new Request('https://whizz.aiingo.com/api/v2/tables/mxl33bg4wi70fqj/records', {method:'PATCH', body:'{"Id":1}'}));
    assert.equal(calls.at(-1), 'https://whizz.aiingo.com/api/v2/tables/mstagingclient1/records');
    await f('https://api.anthropic.com/v1/messages');
    assert.equal(calls.at(-1), 'https://api.anthropic.com/v1/messages');
    await f('https://leadvyne-api-proxy-staging.x.workers.dev/inbox-pro/media/abc');
    assert.equal(calls.at(-1), 'https://leadvyne-api-proxy-staging.x.workers.dev/inbox-pro/media/abc');
    assert.equal((await f('https://app.aiingo.com/api/v1/accounts/1/conversations/5/messages')).status, 403);
    assert.equal(calls.length, 3);
  });
});

describe('staging entry (worker-staging-entry.js)', ()=>{
  test('503 until configured; then answers, and every NocoDB call goes to the staging ids', async ()=>{
    const seen=[];
    const realFetch=globalThis.fetch;
    globalThis.fetch=async (input)=>{ seen.push(typeof input==='string'?input:input.url); return new Response(JSON.stringify({list:[],pageInfo:{isLastPage:true}}), {headers:{'Content-Type':'application/json'}}); };
    try{
      const mod=await import('./worker-staging-entry.js');
      const w=mod.default;
      for(const k of ['ClientUpdatesHub','LeadFollowupAgent','FollowupV3Scheduler','HealthcareAppointmentWorkflow','ProjectTaskWorkflow']) assert.equal(typeof mod[k], 'function', k);
      const bad=await w.fetch(new Request('https://staging.test/session/me'), {STAGING:'true', NOCODB_BASE:'https://whizz.aiingo.com'}, {waitUntil(){}} );
      assert.equal(bad.status, 503);
      assert.equal(seen.length, 0, 'nothing sent before the settings are valid');
      const ok=await w.fetch(new Request('https://staging.test/x', {method:'OPTIONS', headers:{Origin:'https://staging.leadvyne.com'}}), {...ENV, ALLOWED_ORIGINS:'https://staging.leadvyne.com'}, {waitUntil(){}} );
      assert.notEqual(ok.status, 503);
      assert.equal(ok.headers.get('X-Staging'), '1');
      // The guard is now global for this isolate.
      await globalThis.fetch('https://whizz.aiingo.com/api/v2/tables/mvg6rcw0ia5qqrx/records');
      assert.equal(seen.at(-1), 'https://whizz.aiingo.com/api/v2/tables/mstagingleads01/records');
      assert.equal((await globalThis.fetch('https://graph.facebook.com/v26.0/1/messages')).status, 403);
    } finally { globalThis.fetch=realFetch; }
  });
});
