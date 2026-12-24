// d1-guard.js — a D1 query refused for load ("D1 DB is overloaded…") is tried again after a short
// wait; after 3 retries the error says so in plain words; every other error passes through as is.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1Guard, d1Wrap, d1IsOverloaded, d1GuardStats, d1GuardReset, _d1GuardSleep, D1_BUSY_MESSAGE } from './d1-guard.js';

const OVER='D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.';
// node:sqlite D1 stand-in that refuses the next `fail` calls with D1's overload error.
function db(){
  const sqlite=new DatabaseSync(':memory:');
  const d={fail:0, calls:0, batches:0};
  const guard=()=>{ d.calls++; if(d.fail>0){ d.fail--; throw new Error(OVER); } };
  const st=(sql, args=[])=>({ _real:true,
    bind:(...a)=>st(sql, a),
    first:async()=>{ guard(); return sqlite.prepare(sql).get(...args)||null; },
    all:async()=>{ guard(); return {results:sqlite.prepare(sql).all(...args)}; },
    run:async()=>{ guard(); const r=sqlite.prepare(sql).run(...args); return {meta:{changes:Number(r.changes)}}; },
    raw:async()=>{ guard(); return sqlite.prepare(sql).all(...args).map(Object.values); } });
  d.prepare=sql=>st(sql);
  d.batch=async stmts=>{ guard(); d.batches++; if(stmts.some(s=>!s._real)) throw new Error('not a D1 statement'); const out=[]; for(const s of stmts) out.push(await s.run()); return out; };
  d.exec=async sql=>{ guard(); sqlite.exec(sql); return {count:1}; };
  return d;
}
let slept;
beforeEach(()=>{ d1GuardReset(); slept=[]; _d1GuardSleep(async ms=>{ slept.push(ms); }); });

test('recognises only D1\'s overload answers', ()=>{
  assert.equal(d1IsOverloaded(new Error(OVER)), true);
  assert.equal(d1IsOverloaded(new Error('D1_ERROR: no such table: x')), false);
  assert.equal(d1IsOverloaded(new Error('D1_ERROR: Exceeded maximum DB size')), false);
  assert.equal(d1IsOverloaded(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed')), false);
});

test('an overloaded query is tried again and succeeds — first, all, run, raw, batch, exec', async()=>{
  const raw=db(), w=d1Wrap(raw);
  await w.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
  raw.fail=2;
  await w.prepare('INSERT INTO t (id, v) VALUES (?, ?)').bind(1, 'a').run();
  assert.equal(slept.length, 2, 'waited twice');
  raw.fail=1; assert.equal((await w.prepare('SELECT v FROM t WHERE id=?').bind(1).first()).v, 'a');
  raw.fail=1; assert.equal((await w.prepare('SELECT * FROM t').all()).results.length, 1);
  raw.fail=1; assert.deepEqual(await w.prepare('SELECT v FROM t').raw(), [['a']]);
  raw.fail=2;
  await w.batch([w.prepare('INSERT INTO t (id, v) VALUES (?, ?)').bind(2, 'b'), w.prepare('INSERT INTO t (id, v) VALUES (?, ?)').bind(3, 'c')]);
  assert.equal((await w.prepare('SELECT COUNT(*) AS n FROM t').first()).n, 3, 'batch ran once, with D1\'s own statements');
  const st=d1GuardStats();
  assert.equal(st.gaveUp, 0); assert.ok(st.retries>=7); assert.ok(st.recovered>=5);
});

test('still overloaded after 3 retries: a plain-words error, marked d1Overloaded', async()=>{
  const raw=db(), w=d1Wrap(raw);
  raw.fail=10;
  const e=await w.prepare('SELECT 1').first().catch(x=>x);
  assert.equal(e.message, D1_BUSY_MESSAGE);
  assert.equal(e.d1Overloaded, true);
  assert.match(String(e.cause?.message), /overloaded/);
  assert.equal(raw.calls, 4, 'first try + 3 retries');
  assert.equal(slept.length, 3);
  assert.ok(slept[0]>=300 && slept[1]>=1000 && slept[2]>=2000, 'waits grow');
  assert.equal(d1GuardStats().gaveUp, 1);
});

test('any other error is passed through at once, unchanged', async()=>{
  const w=d1Wrap(db());
  const e=await w.prepare('SELECT * FROM missing').all().catch(x=>x);
  assert.match(e.message, /no such table/);
  assert.equal(slept.length, 0);
});

test('d1Guard wraps every D1 binding on env once; the same wrapper is reused (caches keep working)', ()=>{
  const raw=db(), other=db();
  const env={DB:raw, SECOND_DB:other, NOCODB_TOKEN:'x', MATRI_CACHE:{get(){}, put(){}}};
  d1Guard(env);
  const first=env.DB;
  assert.notEqual(first, raw); assert.notEqual(env.SECOND_DB, other);
  assert.equal(env.NOCODB_TOKEN, 'x'); assert.equal(typeof env.MATRI_CACHE.get, 'function');
  d1Guard(env);
  assert.equal(env.DB, first, 'not wrapped twice');
  const env2={DB:raw};
  d1Guard(env2);
  assert.equal(env2.DB, first, 'same binding → same wrapper');
});

test('end to end: a request through the Worker carries on when D1 is overloaded for a moment', async()=>{
  const { default: worker } = await import('./worker.js');
  const raw=db();
  const env={DB:raw, SESSION_SIGNING_KEY:'k', ADMIN_PASSCODE:'master-pass-1'};
  raw.fail=2;      // the first two D1 calls of this request are refused for load
  const r=await worker.fetch(new Request('https://w.test/admin/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({passcode:'master-pass-1'})}), env, {waitUntil(){}});
  const d=await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.ok(d.session_token);
  assert.ok(d1GuardStats().retries>=2, 'the refused queries were tried again');
});

test('load per kind of query: shapes with numbers / text blanked, rows read from D1\'s meta', async()=>{
  const { d1Shape, d1LoadTake } = await import('./d1-guard.js');
  assert.equal(d1Shape("SELECT * FROM leads_d1 WHERE client_id=42 AND phone='9198' AND id IN (1, 2, 3)"), "SELECT * FROM leads_d1 WHERE client_id=? AND phone='?' AND id IN (?,…)");
  d1LoadTake();
  const raw=db(), w=d1Wrap(raw);
  await w.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)');
  let refuse=0;
  raw.prepare=(sql)=>({_real:true, bind(){ return this; }, all:async()=>({results:[], meta:{rows_read:500, rows_written:0}}), first:async()=>null,
    run:async()=>{ if(refuse>0){ refuse--; throw new Error(OVER); } return {meta:{rows_read:1, rows_written:1}}; }});
  await w.prepare('SELECT * FROM t WHERE id>5').all();
  await w.prepare('SELECT * FROM t WHERE id>9').all();
  refuse=1; await w.prepare('UPDATE t SET id=1 WHERE id=2').run();
  const got=Object.fromEntries(d1LoadTake());
  assert.equal(got['SELECT * FROM t WHERE id>?'].n, 2);
  assert.equal(got['SELECT * FROM t WHERE id>?'].rr, 1000);
  assert.equal(got['UPDATE t SET id=? WHERE id=?'].over, 1, 'the refusal is counted');
  assert.equal(got['UPDATE t SET id=? WHERE id=?'].rw, 1);
});

test('Admin → D1 load adds every server\'s counts up', async()=>{
  const { default: worker } = await import('./worker.js');
  const kv=new Map();
  const KV={get:async k=>kv.get(k)??null, put:async(k, v)=>{ kv.set(k, v); }, list:async({prefix})=>({keys:[...kv.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})), list_complete:true})};
  const hour=new Date().toISOString().slice(0, 13);
  kv.set(`d1load:${hour}:a`, JSON.stringify({'SELECT * FROM conversations WHERE client_id=?':{n:10, rr:90000, rw:0, ms:4000, over:3, max:900}}));
  kv.set(`d1load:${hour}:b`, JSON.stringify({'SELECT * FROM conversations WHERE client_id=?':{n:5, rr:10000, rw:0, ms:1000, over:0, max:300}, 'INSERT INTO x VALUES (?)':{n:2, rr:0, rw:2, ms:5, over:0, max:3}}));
  const sqlite=new DatabaseSync(':memory:');
  const st=(sql, args=[])=>({bind:(...a)=>st(sql, a), first:async()=>sqlite.prepare(sql).get(...args)||null, all:async()=>({results:sqlite.prepare(sql).all(...args)}), run:async()=>{ const r=sqlite.prepare(sql).run(...args); return {meta:{changes:Number(r.changes)}}; }});
  const env={DB:{prepare:s=>st(s), batch:async s=>Promise.all(s.map(x=>x.run()))}, SESSION_SIGNING_KEY:'k', ADMIN_PASSCODE:'master-pass-1', MATRI_CACHE:KV};
  const call=async(path, opts={})=>{ const r=await worker.fetch(new Request('https://w.test'+path, opts), env, {waitUntil(){}}); return {status:r.status, data:await r.json().catch(()=>null)}; };
  const token=(await call('/admin/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({passcode:'master-pass-1'})})).data.session_token;
  const r=await call('/admin/d1-load?hours=1', {headers:{Authorization:'Bearer '+token}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.by_rows_read[0].sql, 'SELECT * FROM conversations WHERE client_id=?');
  assert.equal(r.data.by_rows_read[0].rr, 100000);
  assert.equal(r.data.by_rows_read[0].n, 15);
  assert.equal(r.data.by_overload[0].over, 3);
  assert.equal(r.data.isolates>=2, true);
});
