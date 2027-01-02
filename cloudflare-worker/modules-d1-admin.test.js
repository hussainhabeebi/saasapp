// Admin → Tools → Module tables & client settings: the overview lists each account's module tables
// on D1 and those not started; "step" switches the next ones on and copies them; "sync-clients"
// copies every client's settings now. In-memory D1, fake NocoDB over fetch.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { adminModulesD1Overview, handleAdminModulesD1Action } from './worker.js';
import { _resetFastEcom } from './ecom-d1.js';
import { _resetClientsMirror } from './clients-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a.map(v=>v===undefined?null:v));}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){const o=[]; for(const x of s) o.push(await x.run()); return o;} }

const realFetch=globalThis.fetch;
let env, clients, appt;
const act=async(b)=>{ const r=await handleAdminModulesD1Action(new Request('https://w.test/admin/modules-d1-action', {method:'POST', body:JSON.stringify(b)}), env); return {status:r.status, data:await r.json()}; };
beforeEach(()=>{
  _resetFastEcom(); _resetClientsMirror();
  env={DB:new D1(), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  clients=[{Id:9, client_name:'Clinic', appt_table_ids:JSON.stringify({bookings:'mbook9'})}, {Id:10, client_name:'Plain'}];
  appt=[{Id:1, client_id:'9', status:'requested'}, {Id:2, client_id:'9', status:'confirmed'}];
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=d=>new Response(JSON.stringify(d), {status:200, headers:{'Content-Type':'application/json'}});
    if(!url.startsWith('https://nc.test')) throw new Error('unexpected '+url);
    if(url.includes('/meta/')) return ok({columns:[]});
    if(url.includes('/tables/mxl33bg4wi70fqj/records')) return ok({list:clients, pageInfo:{isLastPage:true}});
    if(url.includes('/tables/mbook9/records') && method==='GET'){ const u=new URL(url); const off=Number(u.searchParams.get('offset')||0), lim=Number(u.searchParams.get('limit')||25); return ok({list:appt.slice(off, off+lim), pageInfo:{isLastPage:off+lim>=appt.length}}); }
    if(url.includes('/records')) return ok({list:[], pageInfo:{isLastPage:true}});
    return ok({});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

test('client settings copy now, then module tables: not started → step switches it on and copies it', async()=>{
  const s=await act({action:'sync-clients'});
  assert.equal(s.status, 200);
  assert.equal(s.data.rows, 2);
  let o=await adminModulesD1Overview(env);
  assert.equal(o.clients.copied, 2);
  assert.equal(o.not_started, 1);
  assert.equal(o.waiting[0].client_id, 9);
  const st=await act({action:'step'});
  assert.equal(st.status, 200);
  assert.equal(st.data.started, 1);
  o=await adminModulesD1Overview(env);
  assert.equal(o.not_started, 0);
  assert.equal(o.tables.length, 1);
  assert.equal(o.tables[0].client_id, 9);
  assert.notEqual(o.tables[0].state, 'on', 'first copy done; the final check comes later');
  const again=await act({action:'step'});
  assert.equal(again.data.more, false, 'nothing left to do now: the loop stops');
});

test('unknown action is refused', async()=>{
  assert.equal((await act({action:'nope'})).status, 400);
});
