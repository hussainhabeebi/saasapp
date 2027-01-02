// Phase 6B: table layouts and column adds without NocoDB, and the "Still using NocoDB" count.
// Pages' layout reads are answered from D1's copy (refreshed in the background); a column add that
// NocoDB can't take is kept in D1, shown in the layout at once and sent by the 15-minute run.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth, _ncColumnsFlush } from './worker.js';
import { ncUsePath, ncUseNote, ncUseTake, ncUseSummary, ncUseMerge, _resetNcUse } from './nc-usage.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }
const realFetch=globalThis.fetch;
async function session(cid, email='boss@x.com'){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
let env, down, cols, calls, waits;
beforeEach(()=>{
  _resetNcHealth(); _resetNcUse(); down=false; calls=[]; waits=[];
  cols={tq:[{title:'Id', uidt:'ID'}, {title:'name', uidt:'SingleLineText'}, {title:'client_id', uidt:'SingleLineText'}]};
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const u=new URL(url); const method=init.method||'GET';
    calls.push(`${method} ${u.pathname}`);
    if(down) return new Response('<html>down</html>', {status:503});
    const m=u.pathname.match(/^\/api\/v2\/meta\/tables\/(\w+)(?:\/(columns|fields))?$/);
    if(m && !m[2]) return Response.json({id:m[1], columns:cols[m[1]]||[]});
    if(m && method==='POST'){ const b=JSON.parse(init.body); if((cols[m[1]]||[]).some(c=>c.title===b.title)) return Response.json({msg:'Column already exists'}, {status:400}); (cols[m[1]]=cols[m[1]]||[]).push({title:b.title, uidt:b.uidt}); return Response.json({id:'c'+b.title, title:b.title}); }
    return Response.json({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });
const ctx={waitUntil(p){ waits.push(p); }};
async function call(path, {method='GET', body}={}){
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{'Content-Type':'application/json', Authorization:'Bearer '+await session(7), Referer:'https://app.test/travel-agency.html'}, body:body?JSON.stringify(body):undefined}), env, ctx);
  return {status:r.status, store:r.headers.get('x-store'), data:await r.json().catch(()=>null)};
}
const layout=()=>call('/nocodb/api/v2/meta/tables/tq');

test('a table layout is kept in D1: NocoDB down → the page still gets it', async()=>{
  const first=await layout();
  assert.equal(first.status, 200); assert.deepEqual(calls.filter(c=>c.includes('/meta/tables/tq')).length, 1, 'read from NocoDB, once');
  down=true;
  const again=await layout();
  assert.equal(again.status, 200); assert.equal(again.store, 'd1-layout');
  assert.deepEqual(again.data.columns.map(c=>c.title), ['Id', 'name', 'client_id']);
});

test('a layout from D1 does not wait on NocoDB: refreshed behind the answer once it is old', async()=>{
  await layout();
  const n=calls.length;
  await layout();
  assert.equal(calls.length, n, 'fresh copy: NocoDB not asked');
  env.DB.db.prepare(`UPDATE nc_meta_copy SET saved_at=0`).run();
  cols.tq.push({title:'added_elsewhere', uidt:'SingleLineText'});
  const r=await layout();
  assert.equal(r.store, 'd1-layout');
  await Promise.all(waits);
  assert.ok((await layout()).data.columns.some(c=>c.title==='added_elsewhere'), 'background refresh picked it up');
});

test('a column add with NocoDB down is kept in D1, shows in the layout at once, and reaches NocoDB later', async()=>{
  await layout();
  down=true;
  const add=await call('/nocodb/api/v2/meta/tables/tq/columns', {method:'POST', body:{column_name:'child_age', title:'child_age', uidt:'SingleLineText'}});
  assert.equal(add.status, 200); assert.equal(add.store, 'd1-pending');
  assert.ok((await layout()).data.columns.some(c=>c.title==='child_age' && c.pending), 'the page sees it now');
  const again=await call('/nocodb/api/v2/meta/tables/tq/columns', {method:'POST', body:{title:'child_age', uidt:'SingleLineText'}});
  assert.equal(again.data.already, true, 'asked twice: once');
  down=false; _resetNcHealth();
  const f=await _ncColumnsFlush(env);
  assert.equal(f.sent, 1);
  assert.ok(cols.tq.some(c=>c.title==='child_age'), 'now in NocoDB');
  const l=(await layout()).data.columns.filter(c=>c.title==='child_age');
  assert.equal(l.length, 1); assert.ok(!l[0].pending);
  assert.equal((await _ncColumnsFlush(env)).sent, 0, 'nothing left to send');
});

test('a column add NocoDB takes goes straight through; a real refusal is shown as before', async()=>{
  const ok=await call('/nocodb/api/v2/meta/tables/tq/columns', {method:'POST', body:{column_name:'note', title:'note', uidt:'LongText'}});
  assert.equal(ok.status, 200); assert.equal(ok.store, null);
  assert.ok(cols.tq.some(c=>c.title==='note'));
  globalThis.fetch=async(url, init={})=>String(url).includes('/columns')&&init.method==='POST'?Response.json({msg:'Invalid uidt'}, {status:400}):Response.json({id:'tq', columns:cols.tq});
  const bad=await call('/nocodb/api/v2/meta/tables/tq/columns', {method:'POST', body:{title:'weird', uidt:'Nope'}});
  assert.equal(bad.status, 400);
  assert.equal(env.DB.db.prepare(`SELECT COUNT(*) AS n FROM nc_pending_columns`).get().n, 0);
});

test('every request reaching NocoDB is counted by page and kind; ids are blanked', async()=>{
  await layout(); await layout();
  down=true;
  await call('/nocodb/api/v2/tables/tz/records/55');
  const s=ncUseSummary([ncUseMerge({}, ncUseTake())]);
  const row=(src, call)=>s.rows.find(r=>r.src===src && r.call===call);
  assert.equal(row('server:layout-refresh', 'GET meta/tables/tq').n, 1, 'one layout read, by the copy');
  assert.equal(row('page:travel-agency.html', 'GET tables/tz/records/:id').failed, 1);
  assert.ok(s.total.page>=1);
  assert.equal(ncUsePath('https://nc.test/api/v2/tables/abc/records/12?where=x', {abc:'leads'}), 'tables/{leads}/records/:id');
  ncUseNote('server', 'POST', 'https://nc.test/api/v2/meta/bases/b1/tables', 'ok');
  assert.equal(ncUseTake()[0][0], 'server|POST meta/bases/b1/tables');
});
