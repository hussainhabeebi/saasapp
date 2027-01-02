// Phase 4B — client rows are D1-first everywhere: Admin reads the Clients list and one client from
// the D1 copy, Admin saves and every server-side client PATCH (even ones that call NocoDB directly)
// land in the copy first and reach NocoDB now, or later when it's down. D1 in memory, NocoDB stubbed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { cmPut, cmGet, cmPending, cmCreateLocal, _resetClientsMirror } from './clients-d1.js';

class St { constructor(db, sql, args=[]){ this.db=db; this.sql=sql; this.args=args; }
  bind(...a){ return new St(this.db, this.sql, a); }
  async run(){ const r=this.db.prepare(this.sql).run(...this.args); return {success:true, meta:{last_row_id:Number(r.lastInsertRowid), changes:r.changes}}; }
  async first(){ return this.db.prepare(this.sql).get(...this.args)||null; }
  async all(){ return {results:this.db.prepare(this.sql).all(...this.args)}; } }
class D1 { constructor(){ this.db=new DatabaseSync(':memory:'); } prepare(s){ return new St(this.db, s); } async batch(s){ return Promise.all(s.map(x=>x.run())); } }

const CLIENTS='mxl33bg4wi70fqj';
const realFetch=globalThis.fetch;
let env, nc, gets;
const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
const call=async(path, {method='GET', body, token}={})=>{
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{'Content-Type':'application/json', ...(token?{Authorization:'Bearer '+token}:{})}, body:body?JSON.stringify(body):undefined}), env, {waitUntil(){}});
  return {status:r.status, data:await r.json().catch(()=>null)};
};
// A signed-in session for an account (the routes that take a client_id need one).
async function session(cid){
  const body=btoa(JSON.stringify({cid:String(cid), email:'boss@x.com', exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
let admin;

beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth(); gets=0;
  nc={down:false, rows:new Map([[7, {Id:7, client_name:'Acme', authentik_email:'a@x.com', plan_tier:'basic'}], [8, {Id:8, client_name:'Beta', authentik_email:'b@x.com'}]])};
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', ADMIN_PASSCODE:'master-pass-1', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    if(url.startsWith('https://nc.test')){
      if(nc.down) return ok({msg:'gateway timeout'}, 504);
      if(url.includes('/meta/')) return ok({columns:[{title:'plan_tier'}, {title:'manual_tasks'}]});
      if(url.includes(`/tables/${CLIENTS}/records`)){
        if(method==='PATCH'){
          const b=JSON.parse(init.body);
          for(const x of [].concat(b)){ const cur=nc.rows.get(Number(x.Id)); if(!cur) return ok({msg:'Record not found'}, 404); Object.assign(cur, x); }
          return ok(Array.isArray(b)?b.map(x=>({Id:x.Id})):{Id:b.Id});
        }
        gets++;
        const one=url.match(/records\/(\d+)/);
        if(one){ const r=nc.rows.get(Number(one[1])); return r?ok(r):ok({msg:'Record not found'}, 404); }
        return ok({list:[...nc.rows.values()], pageInfo:{isLastPage:true}});
      }
      return ok({list:[], pageInfo:{isLastPage:true}});
    }
    return ok({}, 404);
  };
  for(const r of nc.rows.values()) await cmPut(env, {...r});
  admin=(await call('/admin/login', {method:'POST', body:{passcode:'master-pass-1'}})).data.session_token;
  assert.ok(admin, 'admin signed in');
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

test('Admin → Clients list and one client come from D1, without asking NocoDB', async()=>{
  nc.down=true;
  const list=await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records?limit=200&offset=0`, {token:admin});
  assert.equal(list.status, 200);
  assert.equal(list.data.store, 'd1');
  assert.deepEqual(list.data.list.map(r=>r.Id), [7, 8]);
  const one=await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records/7`, {token:admin});
  assert.equal(one.data.client_name, 'Acme');
  assert.equal(gets, 0, 'NocoDB not asked');
});

test('Admin edit with NocoDB down is saved in D1, shown at once, and reaches NocoDB later', async()=>{
  nc.down=true;
  const save=await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records`, {method:'PATCH', token:admin, body:{Id:7, plan_tier:'pro'}});
  assert.equal(save.status, 200, JSON.stringify(save.data));
  assert.equal((await cmGet(env, 7)).plan_tier, 'pro');
  assert.ok(await cmPending(env, 7));
  const back=await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records/7`, {token:admin});
  assert.equal(back.data.plan_tier, 'pro', 'admin sees the saved value');
  assert.equal(nc.rows.get(7).plan_tier, 'basic', 'NocoDB not reached yet');
  // NocoDB back: the next save sends the queue too.
  nc.down=false; _resetNcHealth();
  await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records`, {method:'PATCH', token:admin, body:[{Id:7, notes:'x'}, {Id:8, notes:'y'}]});
  assert.equal(nc.rows.get(7).plan_tier, 'pro');
  assert.equal(nc.rows.get(7).notes, 'x');
  assert.equal(nc.rows.get(8).notes, 'y');
  assert.equal(await cmPending(env, 7), null);
});

test('Admin edit of a brand-new client not yet in NocoDB waits for the copy instead of failing', async()=>{
  nc.down=true;
  const row=await cmCreateLocal(env, {client_name:'New', authentik_email:'n@x.com'});
  nc.down=false; _resetNcHealth();
  const save=await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records`, {method:'PATCH', token:admin, body:{Id:row.Id, plan_tier:'pro'}});
  assert.equal(save.status, 200, JSON.stringify(save.data));
  assert.equal((await cmGet(env, row.Id)).plan_tier, 'pro');
  assert.ok(await cmPending(env, row.Id), 'queued until the create is copied');
});

test('a client D1 doesn\'t hold still goes to NocoDB, which answers as before', async()=>{
  const save=await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records`, {method:'PATCH', token:admin, body:{Id:99, plan_tier:'pro'}});
  assert.equal(save.status, 404, 'unknown client → NocoDB answers as before');
});

test('a server-side save that calls NocoDB directly (Ecom settings) is D1-first too', async()=>{
  nc.down=true;
  const r=await call('/ecom/client', {method:'PATCH', token:await session(7), body:{client_id:'7', review_link:'https://g.page/acme'}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await cmGet(env, 7)).review_link, 'https://g.page/acme');
  assert.ok(await cmPending(env, 7), 'waiting for NocoDB');
});
