// Phase 5C — sign-in and signup from D1 only. Once the D1 copy of the clients has had a complete
// sync (every 20 minutes), its answer is final: an existing user signs in and a first-time user gets
// a new account with NocoDB down or slow — NocoDB is never asked during sign-in. Before that first
// complete sync (a fresh database), NocoDB is still asked, as before.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { cmPut, cmGet, cmByEmail, cmSyncAll, cmTrusted, cmPendingCreates, _resetClientsMirror } from './clients-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

let env, ncCalls, ncDown;
const realFetch=globalThis.fetch;
const CLIENTS=[{Id:7, client_name:'Acme', authentik_email:'boss@x.com'}, {Id:8, client_name:'Beta', authentik_email:'b@x.com', team_emails:'anu@x.com'}];
beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth(); ncCalls=0; ncDown=true;
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', AUTHENTIK_BASE:'https://auth.test'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url);
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    if(url==='https://auth.test/application/o/userinfo/') return ok({email:init.headers.Authorization.slice(7)});
    if(url.startsWith('https://nc.test')){ ncCalls++; return ncDown?ok({msg:'gateway timeout'}, 504):ok({list:CLIENTS, pageInfo:{isLastPage:true}}); }
    return ok({}, 404);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });
const signIn=async email=>{
  const r=await worker.fetch(new Request('https://w.test/session/exchange', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({access_token:email})}), env, {});
  return {status:r.status, data:await r.json()};
};
// The 20-minute sync's complete pass (NocoDB answering).
const fullSync=()=>cmSyncAll(env, {fetchPage:async()=>({list:CLIENTS, isLastPage:true})});

test('after a complete sync: owners and teammates sign in from D1 with NocoDB down — NocoDB not asked', async()=>{
  await fullSync();
  assert.equal(await cmTrusted(env), true);
  const a=await signIn('boss@x.com');
  assert.equal(a.status, 200, JSON.stringify(a.data)); assert.equal(a.data.client_id, '7');
  const b=await signIn('anu@x.com');
  assert.equal(b.status, 200, JSON.stringify(b.data)); assert.equal(b.data.client_id, '8');
  assert.equal(ncCalls, 0);
});

test('after a complete sync: a first-time user gets a new account in D1 with NocoDB down (the reported error)', async()=>{
  await fullSync();
  const r=await signIn('new@x.com');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.isNewSignup, true);
  assert.equal(r.data.client_id, '9', 'the next number after every client D1 knows');
  assert.equal((await cmByEmail(env, 'new@x.com')).Id, 9);
  assert.equal((await cmPendingCreates(env, {all:true})).length, 1, 'copied to NocoDB by the queue');
  assert.equal(ncCalls, 0, 'sign-in never asked NocoDB');
  // Signing in again: the same account, never a second one.
  assert.equal((await signIn('new@x.com')).data.client_id, '9');
});

test('a fresh database (no complete sync yet): NocoDB is still asked, and its failure still stops a new account', async()=>{
  await cmPut(env, {...CLIENTS[0]});
  assert.equal(await cmTrusted(env), false, 'one saved client is not a complete copy');
  assert.equal((await signIn('boss@x.com')).status, 200, 'known in D1: signs in');
  const r=await signIn('someone@x.com');
  assert.notEqual(r.status, 200);
  assert.ok(ncCalls>0);
  assert.equal(await cmByEmail(env, 'someone@x.com'), null, 'no account made while unsure');
});

test('after a complete sync: the home-page signup works with NocoDB down and never asks it', async()=>{
  await fullSync();
  env.AUTHENTIK_API_TOKEN='ak';
  const inner=globalThis.fetch;
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    if(url.startsWith('https://auth.test/api/v3/core/users/?email=')) return ok({results:[]});
    if(url==='https://auth.test/api/v3/core/users/' && method==='POST') return ok({pk:501}, 201);
    if(url.includes('/set_password/')) return ok({});
    if(url.includes('/recovery/')) return ok({link:'https://auth.test/r'});
    return inner(url, init);
  };
  const r=await worker.fetch(new Request('https://w.test/signup', {method:'POST', headers:{'Content-Type':'application/json', 'CF-Connecting-IP':'1.2.3.4'}, body:JSON.stringify({email:'shop@x.com'})}), env, {waitUntil(){}});
  const d=await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal((await cmByEmail(env, 'shop@x.com'))?.Id, 9);
  assert.equal(ncCalls, 0, 'signup never asked NocoDB');
  // The same email again: refused from D1.
  assert.equal((await worker.fetch(new Request('https://w.test/signup', {method:'POST', headers:{'Content-Type':'application/json', 'CF-Connecting-IP':'1.2.3.5'}, body:JSON.stringify({email:'shop@x.com'})}), env, {waitUntil(){}})).status, 409);
});

test('NocoDB down for days (no recent complete sync): sign-in still works from D1 — the reported error', async()=>{
  // A complete sync ran once, 5 days ago; NocoDB has timed out ever since.
  await fullSync();
  env.DB.db.prepare(`UPDATE clients_meta SET v=? WHERE k='full_sync_at'`).run(Math.floor(Date.now()/1000)-5*86400);
  _resetClientsMirror();
  assert.equal(await cmTrusted(env), true, 'an old complete sync still counts');
  assert.equal((await signIn('boss@x.com')).data.client_id, '7');
  assert.equal((await signIn('brand-new@x.com')).data.isNewSignup, true);
  assert.equal(ncCalls, 0);
});

test('a live copy from before the marker existed (20+ clients, no complete-sync record) is trusted', async()=>{
  for(let i=1; i<=25; i++) await cmPut(env, {Id:100+i, client_name:'C'+i, authentik_email:`c${i}@x.com`});
  assert.equal(await cmTrusted(env), true);
  assert.equal((await signIn('c3@x.com')).data.client_id, '103');
  assert.equal(ncCalls, 0);
  _resetClientsMirror();
  assert.equal(await cmTrusted({...env, CLIENTS_D1_ONLY:'0'}), false, 'CLIENTS_D1_ONLY=0 turns it off');
});
