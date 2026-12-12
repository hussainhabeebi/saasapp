// ⚡ Fast Ecom (ecom-d1.js): D1 primary for ecommerce orders, NocoDB as backup. In-memory D1, a fake
// NocoDB holding the orders table. Covers: clients without it are untouched; every query shape the
// Worker sends is answered from D1; writes are copied to NocoDB in order (also after an outage);
// switching an existing client on copies their orders (same ids) without missing writes made meanwhile.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ecServe, ecAfter, ecEnable, ecCopyStep, ecDrain, ecStatus, ecParseWhere, ecWhereClient, EC_FIRST_ID, _resetFastEcom } from './ecom-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const T='mjqaeatoe88gay6';
let env, nc, ncDown, calls, deps;
// Fake NocoDB orders table: only what the copy/backup paths use (paged list by client, POST/PATCH/DELETE).
function fakeNocodb(){
  return async(envArg, path, {method='GET', body}={})=>{
    calls.push({method, path, body});
    if(ncDown) return new Response('{"msg":"down"}', {status:502});
    const p=new URL('http://x/'+path);
    if(method==='GET'){
      const cid=(decodeURIComponent(p.searchParams.get('where')||'').match(/client_id,eq,([^)]+)/)||[])[1];
      const rows=nc.filter(r=>String(r.client_id)===String(cid)).sort((a,b)=>a.Id-b.Id);
      const off=Number(p.searchParams.get('offset')||0), lim=Number(p.searchParams.get('limit')||25);
      const page=rows.slice(off, off+lim);
      return Response.json({list:page, pageInfo:{isLastPage:off+lim>=rows.length}});
    }
    if(method==='POST'){ const id=nc.length?Math.max(...nc.map(r=>r.Id))+1:1; nc.push({...body, Id:id}); return Response.json({Id:id}); }
    if(method==='PATCH'){ const r=nc.find(x=>x.Id===body.Id); if(!r) return new Response('{"msg":"nf"}',{status:404}); Object.assign(r, body); return Response.json({Id:r.Id}); }
    if(method==='DELETE'){ for(const it of body) nc=nc.filter(x=>x.Id!==it.Id); return Response.json(body); }
  };
}
const serve=(path, method='GET', body)=>ecServe(env, deps, path, method, body===undefined?undefined:JSON.stringify(body));
const list=async(qs)=>(await (await serve(`api/v2/tables/${T}/records?${qs}`)).json());
const w=s=>'where='+encodeURIComponent(s);

beforeEach(()=>{
  _resetFastEcom(); env={DB:new D1()}; ncDown=false; calls=[];
  nc=[{Id:5, client_id:'9', customer_phone:'919800000001', status:'pending', total:500, order_date:'2026-11-01'},
      {Id:6, client_id:'9', customer_phone:'919800000002', status:'delivered', total:900, order_date:'2026-11-03'},
      {Id:7, client_id:'8', customer_phone:'919800000001', status:'pending', total:100, order_date:'2026-11-02'}];
  deps={rawFetch:fakeNocodb()};
});

describe('where parsing', ()=>{
  test('the shapes the Worker sends', ()=>{
    const t=ecParseWhere('(client_id,eq,7)~and(customer_phone,eq,9198)~and((status,eq,draft)~or(status,eq,pending))');
    assert.equal(ecWhereClient(t), '7');
    assert.equal(ecWhereClient(ecParseWhere('(customer_phone,eq,1)')), null);
    assert.throws(()=>ecParseWhere('(a,eq,1)~and(b,eq,2)~or(c,eq,3)'), /unsupported/);
  });
});

describe('clients without Fast Ecom', ()=>{
  test('are untouched: nothing is answered from D1', async()=>{
    assert.equal(await serve(`api/v2/tables/${T}/records?${w('(client_id,eq,9)')}`), null);
    assert.equal(await serve(`api/v2/tables/${T}/records`, 'POST', {client_id:'9', status:'pending'}), null);
  });
});

describe('a new signup (on from the start)', ()=>{
  beforeEach(async()=>{ await ecEnable(env, deps, '20', 'orders', T, {newClient:true}); });

  test('new order: D1 id from 1,000,000,000, copied to NocoDB with its D1 id, NocoDB id remembered', async()=>{
    const r=await (await serve(`api/v2/tables/${T}/records`, 'POST', {client_id:'20', customer_phone:'91999', status:'pending', total:250})).json();
    assert.ok(r.Id>=EC_FIRST_ID);
    const copy=nc.find(x=>x.fast_ecom_id===r.Id);
    assert.ok(copy, 'backup row exists');
    assert.equal(copy.total, 250);
    const st=await ecStatus(env, '20');
    assert.equal(st.orders.backup_pending, 0);
  });

  test('every query shape is answered from D1, same as NocoDB would', async()=>{
    for(const o of [{customer_phone:'919811111111', status:'draft', total:100, order_date:'2026-11-01'},
                    {customer_phone:'919811111111', status:'pending', total:300, order_date:'2026-11-05'},
                    {customer_phone:'919822222222', status:'delivered', total:50, order_date:'2026-11-04'}])
      await serve(`api/v2/tables/${T}/records`, 'POST', {client_id:'20', ...o});
    // ecomFindLatestOrder
    let d=await list(`${w('(client_id,eq,20)~and(customer_phone,eq,919811111111)~and((status,eq,draft)~or(status,eq,pending))')}&sort=-Id&limit=1`);
    assert.equal(d.list.length, 1); assert.equal(d.list[0].status, 'pending');
    // ecomRecentOrdersForPhone (like with %)
    d=await list(`${w('(client_id,eq,20)~and(customer_phone,like,%11111111)')}&sort=-Id&limit=10`);
    assert.equal(d.list.length, 2);
    // engineBuildEcomContext (sort by order_date desc)
    d=await list(`${w('(client_id,eq,20)~and(customer_phone,eq,919811111111)')}&limit=5&sort=-order_date`);
    assert.deepEqual(d.list.map(x=>x.order_date), ['2026-11-05','2026-11-01']);
    // numeric comparison, neq (keeps rows without the field), in, fields, paging info
    d=await list(`${w('(client_id,eq,20)~and(total,gte,100)')}&limit=10`);
    assert.equal(d.list.length, 2);
    d=await list(`${w('(client_id,eq,20)~and(status,neq,draft)')}&limit=10`);
    assert.equal(d.list.length, 2);
    const ids=(await list(`${w('(client_id,eq,20)')}&limit=10`)).list.map(x=>x.Id);
    d=await list(`${w(`(client_id,eq,20)~and(Id,in,${ids.slice(0,2).join(',')})`)}&fields=Id&limit=1000`);
    assert.deepEqual(d.list.map(x=>x.Id), ids.slice(0,2));
    assert.deepEqual(Object.keys(d.list[0]), ['Id']);
    d=await list(`${w('(client_id,eq,20)')}&limit=2&offset=0`);
    assert.equal(d.pageInfo.totalRows, 3); assert.equal(d.pageInfo.isLastPage, false);
    d=await list(`${w('(client_id,eq,20)')}&limit=2&offset=2`);
    assert.equal(d.pageInfo.isLastPage, true);
  });

  test('another client in the same shared table is never mixed in', async()=>{
    await serve(`api/v2/tables/${T}/records`, 'POST', {client_id:'20', customer_phone:'919800000001'});
    const d=await list(`${w('(client_id,eq,20)~and(customer_phone,eq,919800000001)')}&limit=10`);
    assert.equal(d.list.length, 1);
    assert.equal(d.list[0].client_id, '20');
  });

  test('update and delete: applied in D1 and copied to the NocoDB backup', async()=>{
    const {Id}=await (await serve(`api/v2/tables/${T}/records`, 'POST', {client_id:'20', status:'pending'})).json();
    await serve(`api/v2/tables/${T}/records`, 'PATCH', [{Id, status:'confirmed'}]);
    const one=await (await serve(`api/v2/tables/${T}/records/${Id}`)).json();
    assert.equal(one.status, 'confirmed');
    assert.equal(nc.find(x=>x.fast_ecom_id===Id).status, 'confirmed');
    await serve(`api/v2/tables/${T}/records`, 'DELETE', [{Id}]);
    assert.equal((await serve(`api/v2/tables/${T}/records/${Id}`)).status, 404);
    assert.equal(nc.find(x=>x.fast_ecom_id===Id), undefined);
  });

  test('NocoDB down: orders still work; the backup catches up in order once it is back', async()=>{
    ncDown=true;
    const {Id}=await (await serve(`api/v2/tables/${T}/records`, 'POST', {client_id:'20', status:'pending', total:10})).json();
    await serve(`api/v2/tables/${T}/records`, 'PATCH', {Id, status:'packed'});
    assert.equal((await (await serve(`api/v2/tables/${T}/records/${Id}`)).json()).status, 'packed');
    assert.equal((await ecStatus(env, '20')).orders.backup_pending, 2);
    ncDown=false;
    await ecDrain(env, deps, {now:Date.now()+60*60*1000});
    const copy=nc.find(x=>x.fast_ecom_id===Id);
    assert.equal(copy.status, 'packed', 'insert first, then the update');
    assert.equal((await ecStatus(env, '20')).orders.backup_pending, 0);
  });
});

describe('an existing client switching on', ()=>{
  test('copies their orders with the same ids, keeps writes made meanwhile, then switches over', async()=>{
    const t0=Date.now();
    await ecEnable(env, deps, '9', 'orders', T);
    assert.equal((await ecStatus(env, '9')).orders.state, 'backfilling');
    // While copying, NocoDB stays primary: a new order and an edit go to NocoDB and are mirrored.
    assert.equal(await serve(`api/v2/tables/${T}/records?${w('(client_id,eq,9)')}`), null);
    nc.push({Id:8, client_id:'9', status:'pending', customer_phone:'919800000009'});
    await ecAfter(env, deps, `api/v2/tables/${T}/records`, 'POST', JSON.stringify({client_id:'9', status:'pending', customer_phone:'919800000009'}), Response.json({Id:8}));
    nc.find(x=>x.Id===5).status='shipped';
    await ecAfter(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify([{Id:5, status:'shipped'}]), Response.json([{Id:5}]));
    nc=nc.filter(x=>x.Id!==6);                                  // deleted in NocoDB meanwhile
    // Second pass waits until every Worker instance has seen "backfilling", then switches on.
    assert.equal((await ecCopyStep(env, deps, '9', 'orders', {now:t0+30*1000})).waiting, true);
    assert.equal((await ecCopyStep(env, deps, '9', 'orders', {now:t0+3*60*1000})).state, 'on');
    _resetFastEcom();
    const d=await list(`${w('(client_id,eq,9)')}&sort=Id&limit=100`);
    assert.deepEqual(d.list.map(x=>x.Id), [5, 8], 'same ids as NocoDB; deleted order gone');
    assert.equal(d.list[0].status, 'shipped');
    // Client 8 shares the table and was never switched on: still NocoDB.
    assert.equal(await serve(`api/v2/tables/${T}/records?${w('(client_id,eq,8)')}`), null);
  });

  test('switching on twice is harmless', async()=>{
    await ecEnable(env, deps, '9', 'orders', T);
    const again=await ecEnable(env, deps, '9', 'orders', T);
    assert.equal(again.ok, true);
  });
});
