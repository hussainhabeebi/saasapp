// When NocoDB refuses to add the SharedWith column, the check doesn't retry on every request:
// it waits 10 minutes, so NocoDB's schema API isn't called on almost every leads request.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { leadsSharedWithReady, _resetLeadsSharedReady } from './worker.js';

const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
const realFetch=globalThis.fetch;
const realNow=Date.now;
let calls, now;
beforeEach(()=>{
  _resetLeadsSharedReady(); calls=0; now=1_000_000; Date.now=()=>now;
  globalThis.fetch=async(url)=>{ calls++; return new Response(JSON.stringify({msg:'refused'}), {status:422}); };
});
afterEach(()=>{ globalThis.fetch=realFetch; Date.now=realNow; _resetLeadsSharedReady(); });

test('after a refusal, requests in the next 10 minutes make no NocoDB calls', async()=>{
  assert.equal(await leadsSharedWithReady(env), false);
  const first=calls; assert.ok(first>0);
  now+=5*60*1000;
  assert.equal(await leadsSharedWithReady(env), false);
  assert.equal(calls, first);
});

test('after 10 minutes it tries again', async()=>{
  await leadsSharedWithReady(env);
  const first=calls;
  now+=11*60*1000;
  await leadsSharedWithReady(env);
  assert.ok(calls>first);
});
