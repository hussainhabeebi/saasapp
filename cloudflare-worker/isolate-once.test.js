// isolate-once.js: a setup step keeps only its finished result, never a pending promise shared
// between requests ("This promise was created by a request that has since ended" → HTTP 500).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isolateOnce, onceForKey } from './isolate-once.js';

test('isolateOnce: no shared pending promise; the finished result is reused; a failure runs again', async()=>{
  let runs=0, release;
  const gate=new Promise(r=>{release=r;});
  const step=isolateOnce(async()=>{ runs++; await gate; return true; });
  const a=step(), b=step();
  assert.notEqual(a, b, 'each caller gets its own promise while the step is running');
  release();
  assert.equal(await a, true); assert.equal(await b, true);
  assert.equal(runs, 2, 'both ran their own copy (the steps are safe to repeat)');
  assert.equal(await step(), true);
  assert.equal(runs, 2, 'finished: reused, not run again');

  let tries=0;
  const flaky=isolateOnce(async()=>{ tries++; if(tries===1) throw new Error('D1 busy'); return 'ok'; });
  await assert.rejects(flaky(), /D1 busy/);
  assert.equal(await flaky(), 'ok');
  assert.equal(await flaky(), 'ok');
  assert.equal(tries, 2);
  flaky.reset();
  assert.equal(await flaky(), 'ok');
  assert.equal(tries, 3, 'reset forgets the result');
});

test('onceForKey: per key; false (a caught failure) is not kept; nothing pending is stored', async()=>{
  const map=new WeakMap(), db={};
  let runs=0, release;
  const gate=new Promise(r=>{release=r;});
  const p=onceForKey(map, db, async()=>{ runs++; await gate; return true; });
  assert.equal(map.has(db), false, 'nothing stored while running');
  release();
  assert.equal(await p, true);
  assert.deepEqual(map.get(db), {done:true, value:true});
  assert.equal(await onceForKey(map, db, async()=>{ runs++; return true; }), true);
  assert.equal(runs, 1);

  const other={};
  assert.equal(await onceForKey(map, other, async()=>false), false);
  assert.equal(map.has(other), false, 'a step that caught its own error runs again next time');
});
