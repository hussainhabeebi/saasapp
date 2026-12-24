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
