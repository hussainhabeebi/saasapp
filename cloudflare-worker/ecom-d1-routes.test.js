// ⚡ Fast Ecom through the real Worker routes: the Orders page lists and creates orders from D1 while
// NocoDB's orders table is down, and the switch requires the logged-in account owner.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { ecEnable, _resetFastEcom } from './ecom-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const ORDERS='mjqaeatoe88gay6', CLIENTS='mxl33bg4wi70fqj';
let env, ordersDown;
const realFetch=globalThis.fetch;
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
beforeEach(()=>{
  _resetFastEcom(); ordersDown=false;
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url);
    if(url.includes(`/tables/${CLIENTS}/records/20`)) return Response.json({Id:20, client_name:'Shop', authentik_email:'owner@x.com', industry:'ecommerce'});
    if(url.includes(`/tables/${ORDERS}/`) && ordersDown) return new Response('{"msg":"down"}', {status:502});
    if(url.includes('/meta/')) return Response.json({columns:[]});
    return Response.json({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });
const call=async(path, {method='GET', body, as}={})=>{
  const headers={'Content-Type':'application/json'};
  if(as) headers.Authorization='Bearer '+await session(20, as);
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers, body:body?JSON.stringify(body):undefined}), env, {waitUntil(){}});
  return {status:r.status, data:await r.json().catch(()=>null)};
};

describe('Orders page with Fast Ecom on', ()=>{
  test('creates and lists orders while NocoDB\'s orders table is down', async()=>{
    await ecEnable(env, {rawFetch:async()=>new Response('{}',{status:502})}, '20', 'orders', ORDERS, {newClient:true});
    ordersDown=true;
    const created=await call('/ecom/orders', {method:'POST', body:{client_id:'20', customer_phone:'919811111111', status:'pending', total:450}, as:'owner@x.com'});
    assert.equal(created.status, 200);
    assert.ok(created.data.Id>=1_000_000_000);
    const listed=await call('/ecom/orders?client_id=20&limit=50', {as:'owner@x.com'});
    assert.equal(listed.status, 200);
    assert.equal(listed.data.list.length, 1);
    assert.equal(listed.data.list[0].total, 450);
  });
});

describe('the Fast Ecom switch', ()=>{
  test('needs a login for this account', async()=>{
    assert.equal((await call('/ecom/fast-ecom?client_id=20')).status, 401);
    assert.equal((await call('/ecom/fast-ecom', {method:'POST', body:{client_id:'20'}})).status, 401);
  });
  test('only the owner can switch it on; the owner can', async()=>{
    assert.equal((await call('/ecom/fast-ecom', {method:'POST', body:{client_id:'20'}, as:'staff@x.com'})).status, 403);
    const r=await call('/ecom/fast-ecom', {method:'POST', body:{client_id:'20'}, as:'owner@x.com'});
    assert.equal(r.status, 200);
    assert.equal(r.data.status.orders.state, 'backfilling', 'copying first; switches over on a later cron run, after the 2-minute wait');
  });
});
