// Worker copy of the Clients table (clients-d1.js) and its use when NocoDB doesn't answer: login
// still works for known accounts, an unknown email is never turned into a duplicate account while
// NocoDB is down, and inbound webhooks still find their client. D1 in memory, NocoDB stubbed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth, findClientBySecret } from './worker.js';
import { cmPut, cmGet, cmByEmail, cmBySecret, cmMerge, cmSyncAll, _resetClientsMirror } from './clients-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const CLIENTS='mxl33bg4wi70fqj';
let env, nocodb, posts;
const realFetch=globalThis.fetch;
beforeEach(()=>{
  _resetClientsMirror(); _resetNcHealth(); posts=0; nocodb='up';
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', AUTHENTIK_BASE:'https://auth.test'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=(d,status=200)=>new Response(JSON.stringify(d),{status});
    if(url==='https://auth.test/application/o/userinfo/') return ok({email:init.headers.Authorization.slice(7)});
    if(url.startsWith('https://nc.test')){
      if(nocodb==='down') return ok({msg:'bad gateway'},502);
      if(nocodb==='refuse') return ok({msg:'Too many requests'},429);
      if(nocodb==='hang') return new Promise((_, rej)=>init.signal?.addEventListener('abort', ()=>rej(Object.assign(new Error('aborted'), {name:'AbortError'}))));
      if(method==='POST' && url.includes(`/tables/${CLIENTS}/records`)){ posts++; return ok({Id:99, ...JSON.parse(init.body)}); }
      if(url.includes('authentik_email,eq,boss')) return ok({list:[{Id:7, client_name:'Acme', authentik_email:'boss@x.com'}]});
      return ok({list:[], columns:[]});
    }
    return ok({},404);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });
async function login(email){
  const r=await worker.fetch(new Request('https://w.test/session/exchange',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({access_token:email})}),env,{});
  return {status:r.status, data:await r.json()};
}

describe('the copy', ()=>{
  test('stores rows and finds them by id, owner email, team email and webhook secret', async()=>{
    await cmPut(env, {Id:7, authentik_email:'Boss@X.com', team_emails:'a@x.com, b@x.com', engine_webhook_secret:'s7', client_name:'Acme'});
    assert.equal((await cmGet(env, 7)).client_name, 'Acme');
    assert.equal((await cmByEmail(env, 'boss@x.com')).Id, 7);
    assert.equal((await cmByEmail(env, 'b@x.com')).Id, 7);
    assert.equal(await cmByEmail(env, 'x.com'), null, 'only exact team entries match');
    assert.equal((await cmBySecret(env, 's7')).Id, 7);
  });
  test('saves are merged in', async()=>{
    await cmPut(env, {Id:7, client_name:'Acme', language:'en'});
    await cmMerge(env, 7, {language:'ml'});
    assert.deepEqual(await cmGet(env, 7), {Id:7, client_name:'Acme', language:'ml'});
  });
  test('a complete sync removes deleted clients; an incomplete one removes nothing', async()=>{
    await cmPut(env, {Id:1}); await cmPut(env, {Id:2});
    await new Promise(r=>setTimeout(r,5));
    let res=await cmSyncAll(env, {fetchPage:async()=>null});
    assert.equal(res.ok, false);
    assert.ok(await cmGet(env, 2), 'kept after a failed sync');
    res=await cmSyncAll(env, {fetchPage:async()=>({list:[{Id:1}], isLastPage:true})});
    assert.equal(res.ok, true);
    assert.ok(await cmGet(env, 1));
    assert.equal(await cmGet(env, 2), null, 'removed: not in NocoDB any more');
  });
});

describe('login when NocoDB is down', ()=>{
  test('a known account logs in from the copy', async()=>{
    assert.equal((await login('boss@x.com')).status, 200, 'first login with NocoDB up fills the copy');
    _resetNcHealth(); nocodb='down';
    const r=await login('boss@x.com');
    assert.equal(r.status, 200);
    assert.equal(r.data.client_id, '7');
    assert.ok(r.data.session_token);
  });
  test('NocoDB hanging (no answer at all): login finishes from the copy within the time limit', async()=>{
    assert.equal((await login('boss@x.com')).status, 200);
    _resetNcHealth(); nocodb='hang';
    const t=Date.now();
    const r=await login('boss@x.com');
    assert.equal(r.status, 200);
    assert.ok(Date.now()-t<9000, `took ${Date.now()-t} ms`);
  });
  test('an unknown email gets an error, never a new duplicate account', async()=>{
    nocodb='down';
    const r=await login('someone@x.com');
    assert.equal(r.status, 504);
    assert.equal(posts, 0);
  });
  test('with NocoDB up, a new email still signs up as before', async()=>{
    const r=await login('new@x.com');
    assert.equal(r.status, 200);
    assert.equal(posts, 1);
  });
});

describe('incoming messages when NocoDB is down', ()=>{
  test('the webhook still finds its client from the copy', async()=>{
    await cmPut(env, {Id:7, client_name:'Acme', engine_webhook_secret:'sec7'});
    nocodb='down';
    const c=await findClientBySecret(env, 'sec7');
    assert.equal(c?.Id, 7);
  });
});

describe('session resume when NocoDB refuses (not only times out)', ()=>{
  for(const [mode, what] of [['refuse','a 429'], ['down','a 502']]){
    test(`${what} from NocoDB serves the copy instead of "Client not found"`, async()=>{
      const {status, data}=await login('boss@x.com');
      assert.equal(status, 200);
      nocodb=mode; _resetNcHealth();
      const r=await worker.fetch(new Request('https://w.test/session/me',{headers:{Authorization:'Bearer '+data.session_token}}),env,{});
      const d=await r.json();
      assert.equal(r.status, 200, JSON.stringify(d));
      assert.equal(String(d.client_id||d.client?.Id), '7');
    });
  }
  test('a client in neither NocoDB nor the copy is still "Client not found"', async()=>{
    const {data}=await login('boss@x.com');
    const { cmDelete }=await import('./clients-d1.js');
    await cmDelete(env, 7);
    nocodb='refuse'; _resetNcHealth();
    const r=await worker.fetch(new Request('https://w.test/session/me',{headers:{Authorization:'Bearer '+data.session_token}}),env,{});
    assert.equal(r.status, 404);
  });
});
