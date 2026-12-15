// Phase 5B — module tables D1 only (the default). For an account whose orders / products / email
// table is on D1, a request D1 can't answer is refused instead of reading or writing the NocoDB
// backup (a save there would look lost); a copy NocoDB refuses for a column it lacks is sent again
// with only its columns, and D1 keeps every field. In-memory D1, fake NocoDB.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ecServe, ecEnable, ecDrain, ecMode, ecSetMode, _resetEcMode, _resetFastEcom } from './ecom-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const T='orders_tbl';
const COLS=new Set(['Id', 'client_id', 'customer_phone', 'status', 'total', 'fast_ecom_id']);
let env, nc, calls, deps;
beforeEach(async()=>{
  _resetFastEcom(); _resetEcMode(); env={DB:new D1()}; nc=[]; calls=[];
  deps={
    columns:async()=>COLS,
    rawFetch:async(e, path, {method='GET', body}={})=>{
      calls.push({method, path, body});
      if(method==='GET') return Response.json({list:[], pageInfo:{isLastPage:true}});
      const unknown=Object.keys([].concat(body)[0]||{}).find(k=>!COLS.has(k));
      if(unknown) return new Response(JSON.stringify({msg:`Field '${unknown}' not found`}), {status:400});
      if(method==='POST'){ const id=nc.length+1; nc.push({...body, Id:id}); return Response.json({Id:id}); }
      if(method==='PATCH'){ const r=nc.find(x=>x.Id===body.Id); Object.assign(r, body); return Response.json({Id:r.Id}); }
      return Response.json([]);
    },
  };
  await ecEnable(env, deps, '20', 'orders', T, {newClient:true});
});
const serve=(path, method='GET', body, opts={})=>ecServe(env, deps, path, method, body===undefined?undefined:JSON.stringify(body), opts);

test('on by default; switch off and on; wrangler.toml wins', async()=>{
  assert.equal(await ecMode(env), 'on');
  assert.equal(await ecSetMode(env, false), 'off');
  assert.equal(await ecSetMode(env, true), 'on');
  assert.equal(await ecMode({...env, MODULES_D1_ONLY:'0'}), 'off');
});

test('a request D1 can\'t answer for an account on D1 is refused, not sent to the backup', async()=>{
  const r=await serve(`api/v2/tables/${T}/records?where=${encodeURIComponent('(customer_phone,eq,1)')}`, 'GET', undefined, {clientId:'20'});
  assert.ok(r, 'answered here');
  assert.equal(r.status, 400);
  assert.equal(calls.length, 0, 'NocoDB not asked');
  await ecSetMode(env, false);
  assert.equal(await serve(`api/v2/tables/${T}/records?where=${encodeURIComponent('(customer_phone,eq,1)')}`, 'GET', undefined, {clientId:'20'}), null, 'off: falls back to NocoDB as before');
});

test('a field NocoDB has no column for: D1 keeps it, NocoDB gets the copy without it', async()=>{
  const made=await (await serve(`api/v2/tables/${T}/records`, 'POST', {client_id:'20', customer_phone:'971', status:'pending', gift_note:'Happy birthday'})).json();
  await ecDrain(env, deps);
  assert.equal(nc.length, 1, 'copied');
  assert.equal(nc[0].gift_note, undefined);
  assert.equal(nc[0].customer_phone, '971');
  const got=await (await serve(`api/v2/tables/${T}/records/${made.Id}`)).json();
  assert.equal(got.gift_note, 'Happy birthday', 'D1 keeps every field');
  // An edit with an unknown field too.
  await serve(`api/v2/tables/${T}/records`, 'PATCH', [{Id:made.Id, status:'paid', courier_ref:'X1'}]);
  await ecDrain(env, deps);
  assert.equal(nc[0].status, 'paid');
  assert.equal(env.DB.db.prepare(`SELECT COUNT(*) n FROM ecom_d1_outbox WHERE status='failed'`).get().n, 0);
});
