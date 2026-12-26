// A customer's message must not wait behind schema set-up in a fresh Worker isolate: once the
// database is set up, a new isolate finds that out with one read (isolate-once.js schemaMarked).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { schemaMarked } from './isolate-once.js';
import { ipEnsure } from './inbox-pro.js';
import { chatsV2Ready } from './chats-v2.js';

// Each binding() is a new isolate's view of the same database.
function database(){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT)`);
  return {db, binding(){
    const sql=[];
    const prep=(q, a=[])=>({bind:(...x)=>prep(q, x),
      run:async()=>{ sql.push(q); const r=db.prepare(q).run(...a); return {meta:{changes:Number(r.changes)}}; },
      all:async()=>{ sql.push(q); return {results:db.prepare(q).all(...a)}; },
      first:async()=>{ sql.push(q); return db.prepare(q).get(...a)||null; }});
    return {sql, env:{DB:{prepare:q=>prep(q)}}};
  }};
}

test('a fresh isolate on a set-up database needs one read per schema', async()=>{
  const d=database(), first=d.binding(), second=d.binding();
  assert.equal(await ipEnsure(first.env), true);
  assert.equal(await chatsV2Ready(first.env), true);
  assert.ok(first.sql.length>40);
  assert.equal(await ipEnsure(second.env), true);
  assert.equal(await chatsV2Ready(second.env), true);
  assert.equal(second.sql.length, 2, second.sql.join('\n'));
});

test('changed statements run again; a failed set-up is not marked done', async()=>{
  const {env}=database().binding();
  let runs=0; const run=async()=>{ runs++; return true; };
  await schemaMarked(env.DB, 'x', ['A'], run);
  await schemaMarked(env.DB, 'x', ['A'], run);
  assert.equal(runs, 1);
  await schemaMarked(env.DB, 'x', ['A', 'B'], run);
  assert.equal(runs, 2);
  await assert.rejects(schemaMarked(env.DB, 'y', ['A'], async()=>{ throw new Error('no'); }));
  await schemaMarked(env.DB, 'y', ['A'], async()=>false);
  await schemaMarked(env.DB, 'y', ['A'], run);
  assert.equal(runs, 3);
});

test('a direct text goes to Chats before the bookkeeping writes', ()=>{
  const src=readFileSync(new URL('./inbox-pro.js', import.meta.url), 'utf8');
  const fn=src.slice(src.indexOf('async function ipInbound('));
  assert.ok(fn.indexOf('deps.earlyInbound(')<fn.indexOf('SET last_in_wamid'));
  assert.ok(fn.indexOf('SET last_in_wamid')<fn.indexOf('await deps.deliverInbound('));
});
