// Phase 4A — signup makes the client in D1 first: D1 gives the next client number (continuing
// NocoDB's, never reusing a deleted client's), the account works at once, and the row is copied to
// NocoDB with the same number — straight away, or from the queue once NocoDB is back.
// D1 in memory (node:sqlite), NocoDB and Authentik stubbed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth, provisionNewClientRecord } from './worker.js';
import { cmPut, cmGet, cmPendingCreates, cmNextId, cmMetaGet, cmSyncAll, cmQueueWrite, cmPending, _resetClientsMirror } from './clients-d1.js';

class St { constructor(db, sql, args=[]){ this.db=db; this.sql=sql; this.args=args; }
  bind(...a){ return new St(this.db, this.sql, a); }
  async run(){ const r=this.db.prepare(this.sql).run(...this.args); return {success:true, meta:{last_row_id:Number(r.lastInsertRowid), changes:r.changes}}; }
  async first(){ return this.db.prepare(this.sql).get(...this.args)||null; }
  async all(){ return {results:this.db.prepare(this.sql).all(...this.args)}; } }
class D1 { constructor(){ this.db=new DatabaseSync(':memory:'); } prepare(s){ return new St(this.db, s); } async batch(s){ return Promise.all(s.map(x=>x.run())); } }

const CLIENTS='mxl33bg4wi70fqj';
const realFetch=globalThis.fetch;
let env, nc, calls;
const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});

beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth(); calls=[];
  // nc.mode: 'up' | 'down' | 'own-id' (NocoDB ignores the chosen Id and gives its own)
  nc={mode:'up', rows:new Map([[40, {Id:40, client_name:'Old', authentik_email:'old@x.com'}]]), next:41};
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', AUTHENTIK_BASE:'https://auth.test', AUTHENTIK_API_TOKEN:'ak'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    calls.push({url, method, body:init.body});
    if(url.startsWith('https://auth.test')){
      if(url.includes('/core/users/?email=')) return ok({results:[]});
      if(method==='POST' && url.endsWith('/core/users/')) return ok({pk:501});
      if(url.includes('/recovery/')) return ok({link:'https://auth.test/r'});
      return ok({});
    }
    if(url.startsWith('https://nc.test')){
      if(nc.mode==='down') return ok({msg:'gateway timeout'}, 504);
      if(url.includes('/meta/')) return ok({columns:[{title:'signup_status'}, {title:'signup_flow'}], base_id:'b'});
      const one=url.match(new RegExp(`/tables/${CLIENTS}/records/(\\d+)`));
      if(one && method==='GET'){ const r=nc.rows.get(Number(one[1])); return r?ok(r):ok({msg:'Record not found'}, 404); }
      if(url.includes(`/tables/${CLIENTS}/records`)){
        if(method==='POST'){
          const b=JSON.parse(init.body);
          const id=nc.mode==='own-id'||!b.Id?nc.next++:Number(b.Id);
          nc.rows.set(id, {...b, Id:id}); return ok({Id:id});
        }
        if(method==='PATCH'){ const b=JSON.parse(init.body); const cur=nc.rows.get(Number(b.Id)); if(!cur) return ok({msg:'Record not found'}, 404); Object.assign(cur, b); return ok([{Id:b.Id}]); }
        if(method==='DELETE'){ for(const x of JSON.parse(init.body)) nc.rows.delete(Number(x.Id)); return ok([]); }
        const u=new URL(url), where=u.searchParams.get('where')||'';
        const m=where.match(/\(authentik_email,eq,([^)]*)\)/);
        let list=[...nc.rows.values()].sort((a, b)=>a.Id-b.Id);
        if(m) list=list.filter(r=>r.authentik_email===decodeURIComponent(m[1]));
        else if(where) list=[];
        if(u.searchParams.get('sort')==='-Id') list=list.reverse();
        return ok({list:list.slice(0, Number(u.searchParams.get('limit'))||25), pageInfo:{isLastPage:true}});
      }
      return ok({list:[], pageInfo:{isLastPage:true}});
    }
    return ok({}, 404);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

const signup=async(email)=>{
  const r=await worker.fetch(new Request('https://w.test/signup', {method:'POST', headers:{'Content-Type':'application/json', 'CF-Connecting-IP':'1.2.3.'+Math.floor(Math.random()*250)}, body:JSON.stringify({email})}), env, {waitUntil(){}});
  return {status:r.status, data:await r.json().catch(()=>null)};
};

test('NocoDB up: the new client gets the next number and is in NocoDB with that same number', async()=>{
  const r=await signup('new@x.com');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const row=await cmGet(env, 41);
  assert.equal(row.authentik_email, 'new@x.com');
  assert.equal(row.signup_status, 'pending');
  assert.equal(nc.rows.get(41)?.authentik_email, 'new@x.com', 'copied with the same number');
  assert.equal(nc.rows.get(41).bot_reply_disabled, 'Yes');
  assert.equal((await cmPendingCreates(env, {all:true})).length, 0, 'nothing left to copy');
  assert.equal((await cmMetaGet(env, 'nc_takes_id')).v, 1);
});

test('NocoDB down: signup still works, the account is usable, and NocoDB gets it once back', async()=>{
  // D1 already knows client 40 (the copy), so the next number is 41 even with NocoDB down.
  await cmPut(env, {Id:40, client_name:'Old', authentik_email:'old@x.com'});
  nc.mode='down';
  const r=await signup('down@x.com');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ok, true);
  assert.equal((await cmGet(env, 41)).authentik_email, 'down@x.com');
  assert.equal((await cmPendingCreates(env, {all:true})).length, 1, 'waiting for NocoDB');

  // A second signup with the same email is refused (it already exists, in D1).
  assert.equal((await signup('down@x.com')).status, 409);

  // A settings save while it's D1-only waits for the create (never PATCHes a missing row).
  await cmQueueWrite(env, 41, {business_name:'Down Ltd'});

  // The 20-minute sync (NocoDB doesn't list it yet) must not drop it.
  nc.mode='up'; _resetNcHealth();
  await cmSyncAll(env, {fetchPage:async()=>({list:[...nc.rows.values()].filter(r=>r.Id!==41), isLastPage:true})});
  assert.ok(await cmGet(env, 41), 'kept by the sync');
  // NocoDB up but not copied yet: the email is still taken (found in D1, not "no account").
  assert.equal((await signup('down@x.com')).status, 409);

  // The minute cron copies it with the same number (its retry wait — 1 minute after the failed
  // try at signup — has passed), then the queued save follows.
  env.DB.db.exec(`UPDATE clients_pending_creates SET next_at=NULL`);
  await worker.scheduled({cron:'* * * * *'}, env, {waitUntil(p){ this.p=(this.p||[]).concat(p); }, p:[]}).catch(()=>{});
  for(let i=0; i<30 && nc.rows.get(41)?.business_name!=='Down Ltd'; i++) await new Promise(r=>setTimeout(r, 20));
  assert.equal(nc.rows.get(41)?.authentik_email, 'down@x.com');
  assert.equal(nc.rows.get(41)?.business_name, 'Down Ltd', 'queued save sent after the create');
  assert.equal(await cmPending(env, 41), null);
  assert.equal((await cmPendingCreates(env, {all:true})).length, 0);
});

test('a deleted client\'s number is never given again (its leads still carry it)', async()=>{
  await cmPut(env, {Id:40, client_name:'Old', authentik_email:'old@x.com'});
  env.DB.db.exec(`CREATE TABLE leads_d1 (id INTEGER PRIMARY KEY, client_id INTEGER, phone TEXT)`);
  env.DB.db.exec(`INSERT INTO leads_d1 (id, client_id, phone) VALUES (1, 77, '9')`);   // client 77 was deleted
  assert.equal(await cmNextId(env), 78);
  assert.equal(await cmNextId(env, 100), 101, 'NocoDB\'s own highest number counts too');
  assert.equal(await cmNextId(env), 102, 'numbers only go up');
});

test('NocoDB that ignores the chosen number: stray row removed, alert, and signups go back to NocoDB numbers', async()=>{
  nc.mode='own-id'; nc.next=900;
  const r=await signup('a@x.com');
  assert.equal(r.status, 200);
  assert.ok(await cmGet(env, 41), 'the account works from D1');
  assert.equal(nc.rows.has(900), false, 'stray NocoDB row removed');
  assert.equal((await cmMetaGet(env, 'nc_takes_id')).v, -1);
  // Next signup while NocoDB answers: NocoDB gives the number, D1 gets the copy.
  nc.next=950;
  const r2=await signup('b@x.com');
  assert.equal(r2.status, 200);
  assert.equal((await cmGet(env, 950))?.authentik_email, 'b@x.com');
});

test('first-login provisioning makes the account in D1 too, once per email', async()=>{
  nc.mode='down';
  const a=await provisionNewClientRecord(env, 'first@x.com');
  assert.ok(a.rec?.Id, JSON.stringify(a));
  const b=await provisionNewClientRecord(env, 'first@x.com');
  assert.equal(b.rec.Id, a.rec.Id, 'a second call never makes a second account');
});

test('a new signup can log in to its own account only: own settings, empty leads, own products (tenant-guard.js)', async()=>{
  await signup('new@x.com');
  const body=btoa(JSON.stringify({cid:'41', email:'new@x.com', exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const call=async(path, init={})=>{ const r=await worker.fetch(new Request('https://w.test'+path, {...init, headers:{Authorization:`Bearer ${body}.${sig}`, 'Content-Type':'application/json'}}), env, {waitUntil(){}}); return {status:r.status, data:await r.json().catch(()=>null)}; };
  const row=`/nocodb/api/v2/tables/${CLIENTS}/records`;
  const own=await call(row+'/41');
  assert.equal(own.status, 200); assert.equal(own.data.authentik_email, 'new@x.com');
  assert.equal((await call(row, {method:'PATCH', body:JSON.stringify({Id:41, client_name:'New Shop'})})).status, 200, 'first settings save');
  assert.equal((await cmGet(env, 41)).client_name, 'New Shop');
  assert.equal((await call('/nocodb/api/v2/tables/mvg6rcw0ia5qqrx/records?where=(ClientId,eq,41)')).status, 200);
  assert.equal((await call('/ecom/products?client_id=41')).status, 200);
  assert.equal((await call(row+'/40')).status, 403);
  assert.equal((await call(row)).status, 403);
  assert.equal((await call('/ecom/products?client_id=40')).status, 403);
});
