// NocoDB read copies (nc-read-copy.js): a read through the dashboard's /nocodb/* passthrough that
// NocoDB can't answer (503 / 504 / unreachable) gets the last good copy from D1 instead of failing
// the page; real answers (4xx) and writes are never replaced; copies stay per client.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { nccResetCaches, nccPrune, nccEligible, nccShouldServe } from './nc-read-copy.js';

function d1(db){
  const mk=(sql)=>{ let args=[]; const st={ bind(...a){ args=a; return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; }, async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare:mk, async batch(list){ const out=[]; for(const st of list) out.push(await st.run()); return out; }};
}
async function token(secret, cid=7, email='boss@biz.com'){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}

const PKG='mpkgtable01';
let db, env, origFetch, nocodb, packages;
beforeEach(()=>{
  nccResetCaches(); _resetNcHealth();
  db=new DatabaseSync(':memory:');
  env={DB:d1(db), SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', ALLOWED_ORIGINS:'https://app.test'};
  nocodb='up';
  packages=[{Id:1, client_id:'7', name:'Dubai 4N'}];
  origFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=String(url);
    if(!u.startsWith('https://nc.test')) return Response.json({}, {status:404});
    if(nocodb==='503') return new Response('<html>Service Unavailable</html>', {status:503});
    if(nocodb==='504') return Response.json({msg:'gateway timeout'}, {status:504});
    if(nocodb==='refused') throw new TypeError('fetch failed');
    if(nocodb==='422') return Response.json({msg:'bad where'}, {status:422});
    if(u.includes(`/tables/${PKG}/records`) && (opts.method||'GET')==='GET') return Response.json({list:packages, pageInfo:{totalRows:packages.length}});
    if(u.includes(`/tables/${PKG}/records`)) return Response.json({Id:2});
    return Response.json({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=origFetch; db.close(); _resetNcHealth(); });

async function call(path, {method='GET', cid=7, body}={}){
  const r=await worker.fetch(new Request(`https://worker.test/nocodb/${path}`, {method,
    headers:{Authorization:`Bearer ${await token(env.SESSION_SIGNING_KEY, cid)}`, 'Content-Type':'application/json', Origin:'https://app.test'},
    body:body?JSON.stringify(body):undefined}), env, {});
  return {status:r.status, copy:r.headers.get('x-nc-copy'), expose:r.headers.get('Access-Control-Expose-Headers'), data:await r.json().catch(()=>null)};
}
const listPath=`api/v2/tables/${PKG}/records?where=(client_id,eq,7)&limit=500&sort=-CreatedAt&offset=0`;

test('a list read that NocoDB answers with 503 gets the last good copy from D1', async ()=>{
  const first=await call(listPath);
  assert.equal(first.status, 200);
  assert.equal(first.copy, null);
  nocodb='503';
  const second=await call(listPath);
  assert.equal(second.status, 200);
  assert.deepEqual(second.data.list, [{Id:1, client_id:'7', name:'Dubai 4N'}]);
  assert.ok(second.copy && !Number.isNaN(Date.parse(second.copy)), 'copy is marked with when it was saved');
  assert.match(second.expose, /x-nc-copy/);
});

test('timeouts and refused connections are covered too', async ()=>{
  await call(listPath);
  nocodb='504'; assert.equal((await call(listPath)).status, 200);
  nocodb='refused'; const r=await call(listPath);
  assert.equal(r.status, 200); assert.equal(r.data.list.length, 1);
});

test('the copy follows NocoDB: a newer successful read replaces it', async ()=>{
  await call(listPath);
  packages=[...packages, {Id:2, client_id:'7', name:'Baku 5N'}];
  _resetNcHealth(); nccResetCaches();
  await call(listPath);
  nocodb='503';
  assert.deepEqual((await call(listPath)).data.list.map(p=>p.name), ['Dubai 4N', 'Baku 5N']);
});

test('no copy yet → the 503 is passed on as before', async ()=>{
  nocodb='503';
  const r=await call(listPath);
  assert.equal(r.status, 503);
});

test('real NocoDB answers (4xx) are never replaced by a copy', async ()=>{
  await call(listPath);
  nocodb='422';
  assert.equal((await call(listPath)).status, 422);
});

test('copies are per client and per exact request', async ()=>{
  await call(listPath);
  nocodb='503';
  assert.equal((await call(listPath.replace('limit=500', 'limit=10'))).status, 503, 'a different query has no copy');
  const other=await call(`api/v2/tables/${PKG}/records?where=(client_id,eq,8)&limit=500&sort=-CreatedAt&offset=0`, {cid:8});
  assert.equal(other.status, 503, "another client never gets client 7's copy");
});

test('writes are not served from a copy', async ()=>{
  await call(listPath);
  nocodb='503';
  const r=await call(`api/v2/tables/${PKG}/records`, {method:'POST', body:{name:'X', client_id:'7'}});
  assert.equal(r.status, 503);
  assert.equal(r.copy, null);
});

test('only record and column reads are copied; prune drops copies older than 30 days', async ()=>{
  assert.ok(nccEligible('GET', `api/v2/tables/${PKG}/records`));
  assert.ok(nccEligible('GET', `api/v2/tables/${PKG}/records/12`));
  assert.ok(nccEligible('GET', `api/v2/meta/tables/${PKG}`));
  assert.ok(!nccEligible('PATCH', `api/v2/tables/${PKG}/records`));
  assert.ok(!nccEligible('GET', `api/v2/meta/bases/b1/tables`));
  assert.ok(nccShouldServe(503) && nccShouldServe(522) && !nccShouldServe(500) && !nccShouldServe(404));
  await call(listPath);
  db.prepare(`UPDATE nc_read_copies SET saved_at=?`).run(new Date(Date.now()-31*86400000).toISOString());
  assert.equal(await nccPrune(env), 1);
});
