// 📦 Catalogue in D1 (ecom-d1.js EC_CATALOGUE_KINDS, worker.js /catalogue/fast-store + passthrough):
// once an account is switched over, Catalogue reads and saves are D1's — they keep working while
// NocoDB answers 503 — and every change reaches the NocoDB backup afterwards, in order.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { ecCopyStep, ecDrain, _resetFastEcom, EC_FIRST_ID } from './ecom-d1.js';
import { nccResetCaches } from './nc-read-copy.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const CLIENTS='mxl33bg4wi70fqj';
const IDS={packages:'tp', visas:'tv'};
let env, nc, down, nextId;
const realFetch=globalThis.fetch;
async function session(cid, email='boss@x.com'){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
const client=id=>({Id:id, client_name:'Agency '+id, authentik_email:'boss@x.com', ta_enabled:'Yes', ta_table_ids:JSON.stringify(IDS)});

// A small in-memory NocoDB: shared ta tables, rows filtered by (client_id,eq,X).
function fakeNocodb(url, init){
  const u=new URL(url); const method=init.method||'GET';
  const m=u.pathname.match(/^\/api\/v2\/tables\/(\w+)\/records(?:\/(\d+))?$/);
  if(u.pathname.includes(`/tables/${CLIENTS}/records/`)) return Response.json(client(Number(u.pathname.split('/').pop())));
  if(u.pathname.startsWith('/api/v2/meta/')) return Response.json({columns:[{title:'client_id'}, {title:'fast_ecom_id'}]});
  if(!m) return Response.json({list:[]});
  const rows=nc[m[1]]||(nc[m[1]]=[]);
  const body=init.body?JSON.parse(init.body):null;
  if(method==='GET' && m[2]){ const r=rows.find(x=>x.Id===Number(m[2])); return r?Response.json(r):Response.json({msg:'not found'},{status:404}); }
  if(method==='GET'){
    const cid=(u.searchParams.get('where')||'').match(/\(client_id,eq,([^)]+)\)/)?.[1];
    const all=rows.filter(r=>!cid||String(r.client_id)===cid).sort((a,b)=>a.Id-b.Id);
    const off=Number(u.searchParams.get('offset')||0), lim=Number(u.searchParams.get('limit')||25);
    const list=all.slice(off, off+lim);
    return Response.json({list, pageInfo:{totalRows:all.length, isLastPage:off+lim>=all.length}});
  }
  if(method==='POST'){ const out=[].concat(body).map(b=>{ const r={...b, Id:nextId++, CreatedAt:'2026-11-01 10:00:00+00:00'}; rows.push(r); return {Id:r.Id}; }); return Response.json(Array.isArray(body)?out:out[0]); }
  if(method==='PATCH'){ for(const b of [].concat(body)){ const r=rows.find(x=>x.Id===Number(b.Id)); if(!r) return Response.json({msg:'not found'},{status:404}); Object.assign(r, b); } return Response.json({Id:[].concat(body)[0].Id}); }
  if(method==='DELETE'){ for(const b of [].concat(body)){ const i=rows.findIndex(x=>x.Id===Number(b.Id)); if(i>=0) rows.splice(i,1); } return Response.json({}); }
  return Response.json({});
}
beforeEach(()=>{
  _resetFastEcom(); _resetNcHealth(); nccResetCaches(); down=false; nextId=100;
  nc={tp:[{Id:1, client_id:'7', name:'Dubai 4N', CreatedAt:'2026-10-01 09:00:00+00:00'}, {Id:2, client_id:'8', name:'Other agency pkg'}], tv:[{Id:5, client_id:'7', visa_country:'UAE'}]};
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url);
    if(!url.startsWith('https://nc.test')) return Response.json({}, {status:404});
    if(down) return new Response('<html>Service Unavailable</html>', {status:503});
    return fakeNocodb(url, init);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

const deps={rawFetch:(env, path, {method='GET', body}={})=>globalThis.fetch(`${env.NOCODB_BASE}/${path}`, {method, body:body?JSON.stringify(body):undefined})};
async function call(path, {method='GET', body, cid=7}={}){
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{'Content-Type':'application/json', Authorization:'Bearer '+await session(cid)}, body:body?JSON.stringify(body):undefined}), env, {});
  return {status:r.status, store:r.headers.get('x-store'), data:await r.json().catch(()=>null)};
}
const list=(t, cid=7)=>call(`/nocodb/api/v2/tables/${t}/records?where=(client_id,eq,${cid})&limit=500&sort=-CreatedAt&offset=0`, {cid});
// Switch account 7 on and run the copy to the end (the 2-minute wait between passes skipped).
async function switchOn(cid=7){
  const r=await call('/catalogue/fast-store', {method:'POST', cid});
  assert.equal(r.status, 200);
  const later=Date.now()+10*60*1000;
  for(const kind of ['ta_packages','ta_visas']) for(let i=0; i<4; i++) await ecCopyStep(env, deps, String(cid), kind, {now:later});
  _resetFastEcom();
  const st=await call('/catalogue/fast-store', {cid});
  assert.equal(st.data.status.packages.state, 'on');
  assert.equal(st.data.status.visas.state, 'on');
}

test('switching on copies the existing rows; reads then come from D1 and keep working while NocoDB is down', async ()=>{
  await switchOn();
  down=true;
  const r=await list('tp');
  assert.equal(r.status, 200);
  assert.equal(r.store, 'd1');
  assert.deepEqual(r.data.list.map(p=>p.name), ['Dubai 4N'], "only this account's rows");
  assert.equal((await list('tv')).data.list[0].visa_country, 'UAE');
  const one=await call('/nocodb/api/v2/tables/tp/records/1');
  assert.equal(one.status, 200); assert.equal(one.data.name, 'Dubai 4N');
});

test('saves while NocoDB is down go to D1 and reach the NocoDB backup, in order, once it is back', async ()=>{
  await switchOn();
  down=true;
  const created=await call('/nocodb/api/v2/tables/tp/records', {method:'POST', body:{name:'Baku 5N', client_id:'7', sell_price:55000}});
  assert.equal(created.status, 200);
  const id=created.data.Id;
  assert.ok(id>=EC_FIRST_ID);
  assert.equal((await call('/nocodb/api/v2/tables/tp/records', {method:'PATCH', body:{Id:id, sell_price:52000}})).status, 200);
  assert.equal((await call('/nocodb/api/v2/tables/tp/records', {method:'PATCH', body:{Id:1, name:'Dubai 5N'}})).status, 200);
  const names=(await list('tp')).data.list.map(p=>`${p.name}:${p.sell_price??''}`).sort();
  assert.deepEqual(names, ['Baku 5N:52000', 'Dubai 5N:']);
  assert.equal(nc.tp.length, 2, 'nothing reached NocoDB yet');

  down=false;
  await ecDrain(env, deps, {now:Date.now()+60*60*1000});
  const backup=nc.tp.find(r=>r.fast_ecom_id===id);
  assert.ok(backup, 'the new package is in the backup, tagged with its D1 id');
  assert.equal(backup.sell_price, 52000, 'its later edit was applied after the insert');
  assert.equal(nc.tp.find(r=>r.Id===1).name, 'Dubai 5N');

  assert.equal((await call('/nocodb/api/v2/tables/tp/records', {method:'DELETE', body:{Id:id}})).status, 200);
  assert.deepEqual((await list('tp')).data.list.map(p=>p.name), ['Dubai 5N']);
  await ecDrain(env, deps, {now:Date.now()+2*60*60*1000});
  assert.ok(!nc.tp.some(r=>r.fast_ecom_id===id), 'delete reached the backup');
});

test("one account can never read or change another account's rows", async ()=>{
  await switchOn();
  const peek=await list('tp', 7).then(()=>call(`/nocodb/api/v2/tables/tp/records?where=(client_id,eq,7)&limit=500`, {cid:8}));
  assert.equal(peek.status, 403);
  assert.equal((await call('/nocodb/api/v2/tables/tp/records/1', {cid:8})).status, 404);
  assert.equal((await call('/nocodb/api/v2/tables/tp/records', {method:'PATCH', cid:8, body:{Id:1, name:'hijack'}})).status, 404);
  assert.equal((await call('/nocodb/api/v2/tables/tp/records', {method:'POST', cid:7, body:{name:'x', client_id:'8'}})).status, 403);
  assert.equal((await list('tp')).data.list[0].name, 'Dubai 4N');
});

test('requests D1 cannot answer for an account that is on are refused, never sent to the backup', async ()=>{
  await switchOn();
  const odd=await call(`/nocodb/api/v2/tables/tp/records?where=(name,eq,Dubai 4N)~and(Id,gt,0)~or(Id,gt,0)`);
  assert.equal(odd.status, 400);
  // A filter that forgets the account is no longer refused: the account's own is added to it.
  assert.deepEqual((await call(`/nocodb/api/v2/tables/tp/records?where=(name,eq,Dubai 4N)`)).data.list.map(p=>p.client_id), ['7']);
  assert.equal((await call('/nocodb/api/v2/tables/tp/records', {method:'PATCH', body:{Id:999, name:'?'}})).status, 404);
  const huge=await call('/nocodb/api/v2/tables/tp/records', {method:'POST', body:{name:'big', client_id:'7', logo_url:'x'.repeat(2_000_000)}});
  assert.equal(huge.status, 413);
});

test('while the copy runs, saves still go to NocoDB and are mirrored into D1', async ()=>{
  await call('/catalogue/fast-store', {method:'POST'});
  const st=(await call('/catalogue/fast-store')).data.status;
  assert.equal(st.packages.state, 'backfilling');
  const created=await call('/nocodb/api/v2/tables/tp/records', {method:'POST', body:{name:'Mid-copy', client_id:'7'}});
  assert.equal(created.status, 200);
  assert.ok(nc.tp.some(r=>r.name==='Mid-copy'), 'went to NocoDB while copying');
  const later=Date.now()+10*60*1000;
  for(let i=0; i<4; i++) await ecCopyStep(env, deps, '7', 'ta_packages', {now:later});
  _resetFastEcom();
  down=true;
  assert.deepEqual((await list('tp')).data.list.map(p=>p.name).sort(), ['Dubai 4N', 'Mid-copy']);
});

test('accounts without the module are left alone; the sweep switches on accounts nobody opened', async ()=>{
  globalThis.fetch=async(url, init={})=>{
    url=String(url);
    if(url.includes(`/tables/${CLIENTS}/records/9`)) return Response.json({Id:9, ta_enabled:'No', ta_table_ids:JSON.stringify(IDS)});
    return fakeNocodb(url, init);
  };
  const off=await call('/catalogue/fast-store', {method:'POST', cid:9});
  assert.deepEqual(off.data.status, {});

  // The sweep reads the Worker's copy of the Clients table.
  env.DB.db.exec(`CREATE TABLE IF NOT EXISTS clients_mirror (id INTEGER PRIMARY KEY, authentik_email TEXT NOT NULL DEFAULT '', team_emails TEXT NOT NULL DEFAULT '', webhook_secret TEXT NOT NULL DEFAULT '', row_json TEXT NOT NULL, synced_at TEXT NOT NULL)`);
  env.DB.db.prepare(`INSERT INTO clients_mirror (id, row_json, synced_at) VALUES (?,?,?)`).run(7, JSON.stringify(client(7)), 'now');
  env.DB.db.prepare(`INSERT INTO clients_mirror (id, row_json, synced_at) VALUES (?,?,?)`).run(9, JSON.stringify({Id:9, ta_enabled:'No', ta_table_ids:JSON.stringify(IDS)}), 'now');
  const waits=[];
  await worker.scheduled({cron:'*/15 * * * *'}, env, {waitUntil:p=>waits.push(p)});
  await Promise.allSettled(waits);
  const kinds=env.DB.db.prepare(`SELECT client_id, kind FROM ecom_d1_clients ORDER BY kind`).all().map(r=>`${r.client_id}:${r.kind}`);
  assert.deepEqual(kinds, ['7:ta_packages', '7:ta_visas']);
});

test('a new account with nothing in NocoDB is on D1 the moment Catalogue opens — its first save never touches NocoDB', async ()=>{
  nc.tp=nc.tp.filter(r=>String(r.client_id)!=='7');
  await call('/catalogue/fast-store', {method:'POST'});
  assert.equal((await call('/catalogue/fast-store')).data.status.packages.state, 'on');
  down=true;   // NocoDB not answering at all
  const created=await call('/nocodb/api/v2/tables/tp/records', {method:'POST', body:{name:'First package', client_id:'7'}});
  assert.equal(created.status, 200);
  assert.deepEqual((await list('tp')).data.list.map(p=>p.name), ['First package']);
});

test('NocoDB "database is locked" is tried again before any error reaches the user', async ()=>{
  let locked=2, posts=0;
  globalThis.fetch=async(url, init={})=>{
    url=String(url);
    if(!url.startsWith('https://nc.test')) return Response.json({}, {status:404});
    if(url.includes('/tables/zz/records') && init.method==='POST'){
      posts++;
      if(locked-->0) return Response.json({msg:'The database is locked by another process or transaction.'}, {status:400});
    }
    return fakeNocodb(url, init);
  };
  const r=await call('/nocodb/api/v2/tables/zz/records', {method:'POST', body:{name:'x', client_id:'7'}});
  assert.equal(r.status, 200);
  assert.equal(posts, 3, 'two locked answers, then saved');
});

test('NocoDB completely down when Catalogue opens: D1 takes over at once; older NocoDB items are added later, never doubled', async ()=>{
  const { cmPut, _resetClientsMirror }=await import('./clients-d1.js');
  _resetClientsMirror();        // this test's fresh database
  await cmPut(env, client(7));   // the Worker's copy of the account (what it reads with NocoDB down)
  env.CLIENTS_D1_ONLY='1';       // as in production: the copy is trusted (one account here, under the usual 20)
  down=true;
  const dbg=await call('/catalogue/fast-store', {method:'POST'});   // opening Catalogue
  assert.equal(dbg.data.status.packages.state, 'on');
  assert.equal((await call('/catalogue/fast-store')).data.status.packages.state, 'on');
  const created=await call('/nocodb/api/v2/tables/tp/records', {method:'POST', body:{name:'dubai city', client_id:'7'}});
  assert.equal(created.status, 200, 'saved with NocoDB down');
  assert.deepEqual((await list('tp')).data.list.map(p=>p.name), ['dubai city']);
  // NocoDB back: its older item (Dubai 4N) joins; the D1 item's own NocoDB copy is not added twice.
  down=false;
  nc.tp.push({Id:900, client_id:'7', name:'dubai city', fast_ecom_id:Number(created.data.Id)});
  const { ecLateCopyStep }=await import('./ecom-d1.js');
  assert.equal((await ecLateCopyStep(env, deps, '7', 'ta_packages')).done, true);
  _resetFastEcom();
  assert.deepEqual((await list('tp')).data.list.map(p=>p.name).sort(), ['Dubai 4N', 'dubai city']);
  assert.equal((await ecLateCopyStep(env, deps, '7', 'ta_packages')).done, true, 'finished: nothing more to do');
});

test('an account already stuck copying switches to D1 when Catalogue opens with NocoDB down', async ()=>{
  await call('/catalogue/fast-store', {method:'POST'});                       // NocoDB up: copy started
  assert.equal((await call('/catalogue/fast-store')).data.status.packages.state, 'backfilling');
  env.DB.db.prepare(`UPDATE ecom_d1_clients SET copy_pass=1, copy_offset=0 WHERE client_id='7'`).run();   // as if it never got further
  const { cmPut, _resetClientsMirror }=await import('./clients-d1.js');
  _resetClientsMirror(); await cmPut(env, client(7)); env.CLIENTS_D1_ONLY='1';
  down=true;
  await call('/catalogue/fast-store', {method:'POST'});
  assert.equal((await call('/catalogue/fast-store')).data.status.packages.state, 'on');
  assert.equal((await call('/nocodb/api/v2/tables/tp/records', {method:'POST', body:{name:'Saved anyway', client_id:'7'}})).status, 200);
});
