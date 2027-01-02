// Settings saves (dashboard → /nocodb/ passthrough → Clients row) go to the D1 copy first: a slow
// or down NocoDB no longer fails "Save Routing Rules" with HTTP 504. The save is shown on the row
// at once and reaches NocoDB when it answers. D1 in memory, NocoDB stubbed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { cmPut, cmGet, cmPending, _resetClientsMirror } from './clients-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const CLIENTS='mxl33bg4wi70fqj';
let env, nocodb, client, patches;
const realFetch=globalThis.fetch;
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SIGNING_KEY), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function nc(method, path, body){
  const r=await worker.fetch(new Request('https://w.test/nocodb/'+path, {method, headers:{Authorization:'Bearer '+await session(7, 'boss@x.com'), 'Content-Type':'application/json'}, body:body?JSON.stringify(body):undefined}), env, {});
  return {status:r.status, data:await r.json().catch(()=>null), store:r.headers.get('x-store')};
}
beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth(); nocodb='up'; patches=[];
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', AUTHENTIK_BASE:'https://auth.test'};
  client={Id:7, client_name:'Acme', authentik_email:'boss@x.com', lead_routing:'{}'};
  await cmPut(env, {...client});
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=(d,status=200)=>new Response(JSON.stringify(d),{status});
    if(url.startsWith('https://nc.test')){
      if(nocodb==='down') return ok({msg:'gateway timeout'},504);
      if(method==='PATCH' && url.includes(`/tables/${CLIENTS}/records`)){
        const b=JSON.parse(init.body); patches.push(b);
        if(nocodb==='refuse') return ok({msg:'bad field'},400);
        Object.assign(client, b); return ok([{Id:b.Id}]);
      }
      if(url.includes(`/tables/${CLIENTS}/records/7`)) return ok(client);
      return ok({list:[], pageInfo:{isLastPage:true}});
    }
    return ok({},404);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });


// The every-minute job (it sends client saves that wait for NocoDB — reads no longer do, Phase 5C).
async function minuteCron(env){ const ps=[]; await worker.scheduled({cron:'* * * * *'}, env, {waitUntil:p=>ps.push(p)}).catch(()=>{}); await Promise.allSettled(ps); }
const ROUTING=JSON.stringify({enabled:true, coldRealloc:{enabled:true, days:2, maxHops:7}});

describe('Settings save with NocoDB down', ()=>{
  test('Save Routing Rules succeeds from D1, the row shows it, and NocoDB gets it once back', async()=>{
    nocodb='down';
    const save=await nc('PATCH', `api/v2/tables/${CLIENTS}/records`, {Id:7, lead_routing:ROUTING});
    assert.equal(save.status, 200, JSON.stringify(save.data));
    assert.ok(await cmPending(env, 7), 'queued for NocoDB');
    assert.equal((await cmGet(env, 7)).lead_routing, ROUTING);

    // The dashboard's read-back check (patchClient) sees the saved value.
    const back=await nc('GET', `api/v2/tables/${CLIENTS}/records/7`);
    assert.equal(back.status, 200);
    assert.equal(back.data.lead_routing, ROUTING);

    // NocoDB back: the every-minute job sends the queued save (a read never waits on NocoDB).
    nocodb='up'; _resetNcHealth();
    const live=await nc('GET', `api/v2/tables/${CLIENTS}/records/7`);
    assert.equal(live.data.lead_routing, ROUTING);
    await minuteCron(env);
    assert.equal(client.lead_routing, ROUTING, 'NocoDB has it');
    assert.equal(await cmPending(env, 7), null, 'queue cleared');
  });

  test('NocoDB up: saved straight through, nothing queued', async()=>{
    const save=await nc('PATCH', `api/v2/tables/${CLIENTS}/records`, {Id:7, lead_routing:ROUTING});
    assert.equal(save.status, 200);
    assert.equal(client.lead_routing, ROUTING);
    assert.equal(await cmPending(env, 7), null);
  });

  test('NocoDB refusing its backup copy (4xx) does not fail the save: D1 keeps it', async()=>{
    nocodb='refuse';
    const save=await nc('PATCH', `api/v2/tables/${CLIENTS}/records`, {Id:7, lead_routing:ROUTING});
    assert.equal(save.status, 200);
    assert.equal((await cmGet(env, 7)).lead_routing, ROUTING);
    // The dashboard reads the row back from D1, and a later NocoDB read never takes the value back.
    const back=await nc('GET', `api/v2/tables/${CLIENTS}/records/7`);
    assert.equal(back.data.lead_routing, ROUTING);
    await cmPut(env, {...client});
    assert.equal((await cmGet(env, 7)).lead_routing, ROUTING);
  });

  test('another account\'s row cannot be written', async()=>{
    const save=await nc('PATCH', `api/v2/tables/${CLIENTS}/records`, {Id:8, lead_routing:ROUTING});
    assert.equal(save.status, 403);
    assert.equal(patches.length, 0);
  });
});

describe('D1 busy (overloaded even after retries)', ()=>{
  test('a settings save answers "busy" (the dashboard tries again) and never lands only in NocoDB', async()=>{
    const { _d1GuardSleep } = await import('./d1-guard.js');
    _d1GuardSleep(async()=>{});
    const realPrepare=env.DB.prepare.bind(env.DB);
    env.DB.prepare=(sql)=>{
      if(/clients_mirror|clients_pending_writes/.test(sql)) return {bind(){ return this; }, first:async()=>{ throw new Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.'); }, all:async()=>{ throw new Error('D1_ERROR: D1 DB is overloaded. x'); }, run:async()=>{ throw new Error('D1_ERROR: D1 DB is overloaded. x'); }};
      return realPrepare(sql);
    };
    const save=await nc('PATCH', `api/v2/tables/${CLIENTS}/records`, {Id:7, lead_routing:ROUTING});
    assert.equal(save.status, 503, JSON.stringify(save.data));
    assert.match(save.data.error, /busy for a moment/);
    assert.equal(patches.length, 0, 'NocoDB not written');
    env.DB.prepare=realPrepare;
  });
});
