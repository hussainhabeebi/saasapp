// Module tables D1 first: 📅 Appointments' own tables (one NocoDB table per account → dedicated
// kind "dt:<tableId>") are answered from D1 once copied, work while NocoDB is down, and are copied
// back to NocoDB afterwards; another account can't touch them. Plus which tables the 15-minute
// sweep (moduleD1Sweep) picks. In-memory D1, fake NocoDB table.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ecServe, ecEnable, ecCopyStep, ecDrain, ecDedicatedKind, _resetFastEcom } from './ecom-d1.js';
import { moduleD1Candidates } from './worker.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const T='mbookings123';           // account 9's own Appointments bookings table
const K=ecDedicatedKind(T);
let env, nc, ncDown, deps;
beforeEach(()=>{
  _resetFastEcom(); env={DB:new D1()}; ncDown=false;
  nc=[{Id:1, client_id:'9', customer_phone:'9198', status:'requested', created_at:'2026-11-01'},
      {Id:2, client_id:'9', customer_phone:'9199', status:'confirmed', created_at:'2026-11-03'}];
  deps={rawFetch:async(e, path, {method='GET', body}={})=>{
    if(ncDown) return new Response('{"msg":"down"}', {status:504});
    const p=new URL('http://x/'+path);
    if(method==='GET'){ const off=Number(p.searchParams.get('offset')||0), lim=Number(p.searchParams.get('limit')||25); const rows=[...nc].sort((a,b)=>a.Id-b.Id); return Response.json({list:rows.slice(off, off+lim), pageInfo:{isLastPage:off+lim>=rows.length}}); }
    if(method==='POST'){ const id=Math.max(0,...nc.map(r=>r.Id))+1; nc.push({...body, Id:id}); return Response.json({Id:id}); }
    if(method==='PATCH'){ const r=nc.find(x=>x.Id===body.Id); Object.assign(r, body); return Response.json({Id:r.Id}); }
    if(method==='DELETE'){ for(const it of body) nc=nc.filter(x=>x.Id!==it.Id); return Response.json(body); }
  }};
});
const serve=(path, method='GET', body, clientId='9')=>ecServe(env, deps, path, method, body===undefined?undefined:JSON.stringify(body), {clientId});
async function switchOn(){
  assert.equal((await ecEnable(env, deps, '9', K, T, {by:'test'})).ok, true);
  await ecCopyStep(env, deps, '9', K, {now:Date.now()+10*60*1000});   // pass 2
  const r=await ecCopyStep(env, deps, '9', K, {now:Date.now()+20*60*1000});
  assert.equal(r.state, 'on');
}

describe('Appointments table, D1 first', ()=>{
  test('the dashboard list (no client filter) is answered from D1 after the copy', async()=>{
    await switchOn();
    ncDown=true;
    const d=await (await serve(`api/v2/tables/${T}/records?limit=500&sort=-created_at`)).json();
    assert.deepEqual(d.list.map(x=>x.Id), [2,1]);
  });

  test('create, edit and delete while NocoDB is down; NocoDB gets them once back', async()=>{
    await switchOn();
    ncDown=true;
    const created=await (await serve(`api/v2/tables/${T}/records`, 'POST', {customer_phone:'9200', status:'requested', client_id:'9'})).json();
    assert.ok(created.Id);
    assert.equal((await serve(`api/v2/tables/${T}/records`, 'PATCH', {Id:1, status:'cancelled'})).status, 200);
    assert.equal((await serve(`api/v2/tables/${T}/records`, 'DELETE', {Id:2})).status, 200);
    const d=await (await serve(`api/v2/tables/${T}/records?where=${encodeURIComponent('(client_id,eq,9)~and(status,eq,requested)')}`)).json();
    assert.deepEqual(d.list.map(x=>x.customer_phone), ['9200']);
    assert.equal(nc.find(x=>x.Id===1).status, 'requested', 'NocoDB not changed yet');

    ncDown=false;
    await ecDrain(env, deps, {now:Date.now()+60*60*1000});
    assert.equal(nc.find(x=>x.Id===1).status, 'cancelled');
    assert.equal(nc.some(x=>x.Id===2), false);
    assert.ok(nc.some(x=>x.customer_phone==='9200'));
  });

  test('another account cannot read or write it', async()=>{
    await switchOn();
    assert.equal((await serve(`api/v2/tables/${T}/records?limit=5`, 'GET', undefined, '8')).status, 404);
    assert.equal((await serve(`api/v2/tables/${T}/records`, 'PATCH', {Id:1, status:'x'}, '8')).status, 404);
  });

  test('a dedicated table has one owner', async()=>{
    await switchOn();
    assert.equal((await ecEnable(env, deps, '8', K, T)).ok, false);
  });
});

describe('which module tables the sweep picks', ()=>{
  test('shared ecom/email tables by kind, own tables as dedicated, tables shared by two accounts left alone', ()=>{
    const c=moduleD1Candidates([
      {Id:1, industry:'ecommerce'},
      {Id:2, ecom_enabled:'Yes', ecom_table_ids:JSON.stringify({products:'mOWN2'})},
      {Id:3, appt_table_ids:JSON.stringify({services:'mS3', bookings:'mB3'})},
      {Id:4, appt_table_ids:JSON.stringify({bookings:'mSHARED'})},
      {Id:5, appt_table_ids:JSON.stringify({bookings:'mSHARED'})},
      {Id:6, industry:'ecommerce', signup_status:'archived'},
      {Id:7},
    ], new Set(['7']));
    const got=c.map(x=>`${x.clientId}:${x.kind}`);
    assert.deepEqual(got.filter(x=>x.startsWith('3:')).sort(), ['3:dt:mB3','3:dt:mS3']);
    assert.ok(got.includes('1:orders') && got.includes('1:products'));
    assert.ok(got.includes('2:orders') && got.includes('2:dt:mOWN2'));
    assert.ok(got.includes('7:email_campaigns') && got.includes('7:email_sends'));
    assert.ok(!got.some(x=>x.includes('mSHARED')), 'a table used by two accounts stays on NocoDB');
    assert.ok(!got.some(x=>x.startsWith('6:')), 'archived accounts skipped');
    assert.ok(got.indexOf('3:dt:mB3')<got.indexOf('1:orders'), 'appointments first');
  });
});
