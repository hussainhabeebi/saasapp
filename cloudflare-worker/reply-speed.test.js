// The bot's reply is not held up: a tapped button never waits, set-up statements run once per database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1Wrap } from './d1-guard.js';
import { ClientUpdatesHub } from './worker.js';
import { ipMetaToChatwootBody } from './inbox-pro.js';

const tick=()=>new Promise(r=>setTimeout(r, 5));
// Each isolate() is a fresh Worker's view of the same database.
function database(){
  const db=new DatabaseSync(':memory:'), sql=[];
  return {db, sql, isolate(){
    const prep=(q, a=[])=>({bind:(...x)=>prep(q, x), run:async()=>{ sql.push(q); const r=db.prepare(q).run(...a); return {meta:{changes:Number(r.changes)}}; },
      all:async()=>{ sql.push(q); return {results:db.prepare(q).all(...a)}; }, first:async()=>{ sql.push(q); return db.prepare(q).get(...a)||null; }});
    return d1Wrap({prepare:q=>prep(q), batch:async l=>{ for(const s of l) await s.run(); return []; }});
  }};
}
const T='CREATE TABLE IF NOT EXISTS a (id INTEGER)', T2='CREATE TABLE IF NOT EXISTS b (id INTEGER)', COL='ALTER TABLE a ADD COLUMN x TEXT';
const setUp=async DB=>{ await DB.prepare(T).run(); await DB.prepare(T2).run(); await DB.prepare(COL).run().catch(()=>{}); await tick(); };

test('set-up statements: once per isolate, and one read in a fresh isolate', async()=>{
  const d=database(), one=d.isolate();
  await setUp(one); d.sql.length=0; await setUp(one);
  assert.deepEqual(d.sql, []);
  const two=d.isolate(); await setUp(two);
  assert.equal(d.sql.length, 1); assert.match(d.sql[0], /^SELECT k FROM schema_marks/);
});

test('a dropped table is set up again; the other one is not touched', async()=>{
  const d=database(), one=d.isolate();
  await setUp(one);
  await one.prepare('DROP TABLE a').run(); await tick();
  d.sql.length=0; await setUp(one);
  assert.deepEqual(d.sql.filter(q=>/ (a|b) /.test(q)), [T, COL]);
  // Dropped behind the Worker's back: the first error brings it back for the next try.
  d.db.exec('DROP TABLE a');
  await assert.rejects(one.prepare('SELECT * FROM a').all()); await tick();
  await setUp(one);
  assert.deepEqual((await one.prepare('SELECT * FROM a').all()).results, []);
  await setUp(d.isolate());
});

test('a failed set-up statement is not remembered', async()=>{
  const d=database(), DB=d.isolate();
  await assert.rejects(DB.prepare('ALTER TABLE zz ADD COLUMN x TEXT').run()); await tick();
  d.db.exec('CREATE TABLE zz (id INTEGER)');
  await DB.prepare('ALTER TABLE zz ADD COLUMN x TEXT').run();
  assert.equal(d.db.prepare('PRAGMA table_info(zz)').all().length, 2);
});

test('a button tap is marked and goes to the bot at once, with anything still waiting; typed text groups briefly', async()=>{
  const conv={conv_id:800000000001, inbox_id:'1'}, base={from:'919800000001', id:'w', timestamp:'1'};
  const body=msg=>ipMetaToChatwootBody({c:{}, conv, msg:{...base, ...msg}, msgId:900000000001});
  assert.equal(body({type:'interactive', interactive:{list_reply:{id:'x', title:'Leads'}}}).leadvyne_tap, true);
  assert.equal(body({type:'text', text:{body:'Leads'}}).leadvyne_tap, undefined);
  const m=new Map(), alarms=[];
  const hub=new ClientUpdatesHub({storage:{get:async k=>m.get(k), put:async(k, v)=>{ typeof k==='object'?Object.entries(k).forEach(([a, b])=>m.set(a, b)):m.set(k, v); }, setAlarm:async t=>alarms.push(t)}, getWebSockets:()=>[]}, {});
  const send=(id, extra)=>hub.fetch(new Request('https://internal/aggregate', {method:'POST', body:JSON.stringify({secret:'s', body:{id}, conversationId:'c', receivedAt:1000000, ...extra})}));
  await send(1, {}); assert.equal(alarms.at(-1), 1001500);
  await send(2, {now:true, aggregationMs:20000});
  assert.equal(alarms.at(-1), 1000000);
  assert.equal(m.get('messageBuffers').c.items.length, 2);
});

test('the Chats thread shows the option the customer tapped, not its internal code', async()=>{
  const { readFileSync }=await import('node:fs');
  const w=readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  assert.equal(w.match(/content:\(mediaType==='text'&&state\.threadText\)\|\|/g).length, 2, 'both places that save the customer\'s message');
  assert.ok(w.indexOf('state.threadText=tappedTitle')<w.indexOf('if(tapResolved) text=tapResolved'));
});

test('the next message starts once the first is answered and saved, not after its bookkeeping', async()=>{
  const hub=new ClientUpdatesHub({storage:{}, getWebSockets:()=>[]}, {}), ran=[]; let endFirst;
  hub.processGroup=async(g, ctx)=>{ ran.push(g.n); if(g.n===1){ await tick(); ran.push('saved'); ctx.turnSaved(); await new Promise(r=>{ endFirst=r; }); } };
  const p1=hub.runGroup({key:'c', n:1}), p2=hub.runGroup({key:'c', n:2});
  await p2; assert.deepEqual(ran, [1, 'saved', 2], 'in order, never before the save');
  assert.equal(hub.running.size, 1, 'the first one still keeps the object awake');
  endFirst(); await p1; assert.equal(hub.running.size, 0); assert.equal(hub.saved.size, 0);
});

test('NocoDB hanging: a Fast Leads edit is served from the column list saved in D1; a late answer is still kept', async()=>{
  const { ldServe, ldResetCaches, ldSavedColumns, LD_SCHEMA }=await import('./leads-d1.js');
  const d=database(); for(const q of LD_SCHEMA) d.db.exec(q);
  d.db.exec(`CREATE TABLE IF NOT EXISTS leads_d1_cols (k TEXT PRIMARY KEY, json TEXT NOT NULL)`);
  d.db.prepare(`INSERT INTO leads_d1_cols VALUES ('leads',?)`).run(JSON.stringify([{title:'Id'}, {title:'Name', uidt:'SingleLineText'}]));
  d.db.exec(`INSERT INTO leads_d1_clients (client_id, enabled_at, backfill_done_at) VALUES (7,'x','x'); INSERT INTO leads_d1 (id, client_id, phone) VALUES (5, 7, '91')`);
  ldResetCaches();
  let answer; const deps={leadsTable:'t', rawFetch:()=>new Promise(r=>{ answer=()=>r(new Response(JSON.stringify({columns:[{title:'Id'}, {title:'Name'}, {title:'New'}]}))); })};
  const env={DB:d.isolate()}, t0=Date.now();
  const r=await ldServe(env, deps, 'api/v2/tables/t/records', 'PATCH', JSON.stringify({Id:5, Name:'A'}));
  assert.equal(r?.status, 200); assert.ok(Date.now()-t0<2500);
  answer(); await tick(); await tick();
  assert.deepEqual(await ldSavedColumns(env), ['Id', 'Name', 'New']);
  ldResetCaches();
});

test('a slow Claude: Gemini is asked too and the first good answer is the reply', async()=>{
  const { engineCallLlm }=await import('./worker.js'), real=globalThis.fetch, asked=[];
  globalThis.fetch=async(url, o)=>{
    const claude=/anthropic/.test(String(url)); asked.push(claude?'claude':'gemini');
    if(claude) return new Promise((_, no)=>o.signal.addEventListener('abort', ()=>no(o.signal.reason)));
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'We are open till 9 pm.'}]}}]}));
  };
  try{
    const t0=Date.now();
    assert.equal(await engineCallLlm({ANTHROPIC_API_KEY:'a', GEMINI_API_KEY:'g'}, {Id:7}, 'You are a shop.', 'Timing?', 100), 'We are open till 9 pm.');
    assert.deepEqual(asked, ['claude', 'gemini']); assert.ok(Date.now()-t0<6000);
  }finally{ globalThis.fetch=real; }
});
