// A bot reply that hangs or is cut off by a crash never leaves the customer in silence
// (ClientUpdatesHub.runTurn): time limit, one retry, then a holding message and a note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ClientUpdatesHub, BOT_TURN_HOLDING_TEXT } from './worker.js';
import { waExplain } from './wa-errors.js';

const PHONE='918700000001';
function world(extra={}){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE engine_event_log (client_id INTEGER, phone TEXT, conv_id TEXT, reason TEXT, detail TEXT, created_at TEXT);
    CREATE TABLE bot_reply_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, phone TEXT, conv_id TEXT, user_text TEXT, route TEXT, reply TEXT, kind TEXT, ok INTEGER, steps_json TEXT, created_at TEXT NOT NULL);
    CREATE TABLE health_reply_guard (k TEXT PRIMARY KEY, at INTEGER)`);
  const prep=(sql, a=[])=>({bind:(...x)=>prep(sql, x.map(v=>v===undefined?null:v)),
    run:async()=>{ const r=db.prepare(sql).run(...a); return {success:true, meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    all:async()=>({results:db.prepare(sql).all(...a)}), first:async()=>db.prepare(sql).get(...a)||null});
  const c={Id:7, client_name:'Acme', active:'Yes', language:'en', main_prompt:'x', chatwoot_base:'https://cw.test', chatwoot_account_id:'3', chatwoot_token:'t', ...extra};
  const env={DB:{prepare:q=>prep(q), batch:async l=>{ const o=[]; for(const s of l) o.push(await s.run()); return o; }}, NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t',
    MATRI_CACHE:{get:async k=>k==='client_cfg:7'?JSON.stringify(c):null, put:async()=>{}, delete:async()=>{}}};
  const store=new Map(); let alarm=null;
  const storage={get:async k=>structuredClone(store.get(k)), put:async(k, v)=>{ typeof k==='object'?Object.entries(k).forEach(([a, b])=>store.set(a, structuredClone(b))):store.set(k, structuredClone(v)); },
    delete:async k=>store.delete(k), list:async({prefix})=>new Map([...store].filter(([k])=>k.startsWith(prefix)).map(([k, v])=>[k, structuredClone(v)])), setAlarm:async t=>{ alarm=t; }};
  return {db, env, store, alarm:()=>alarm, hub:()=>new ClientUpdatesHub({storage, getWebSockets:()=>[]}, env),
    turns:()=>[...store].filter(([k])=>k.startsWith('turn:')).map(([, v])=>v), log:()=>db.prepare('SELECT reason, detail FROM engine_event_log').all().filter(r=>/^bot-turn/.test(r.reason)),
    replied:(text='hi')=>db.prepare(`INSERT INTO bot_reply_log (client_id, conv_id, reply, ok, created_at) VALUES (7, ?, ?, 1, ?)`).run(String(conv), text, new Date().toISOString())};
}
const conv=55; // an ordinary Chatwoot conversation, so sends can be seen at cw.test
const msg=(id, text)=>({event:'message_created', id, message_type:'incoming', content:text, account:{id:3}, inbox:{id:11}, sender:{name:'N', phone_number:'+'+PHONE},
  conversation:{id:conv, inbox_id:11, channel:'Channel::Whatsapp', meta:{sender:{name:'N', phone_number:'+'+PHONE}}}});
const add=(hub, id, text, at=Date.now()-5000)=>hub.fetch(new Request('https://i/aggregate', {method:'POST', body:JSON.stringify({secret:'s', clientId:7, conversationId:String(conv), receivedAt:at, aggregationMs:1000, body:msg(id, text)})}));
const settle=(ms=60)=>new Promise(r=>setTimeout(r, ms));
async function withNet(fn){
  const orig=globalThis.fetch, sent=[];
  globalThis.fetch=async(url, o={})=>{
    const u=String(url);
    if(u.startsWith('https://cw.test/')&&o.method==='POST'&&u.endsWith('/messages')) sent.push(o.body?.get?.('content'));
    return new Response(JSON.stringify({list:[], payload:[], Id:1, id:1, columns:[]}), {status:200, headers:{'Content-Type':'application/json'}});
  };
  try{ return await fn(sent); }finally{ globalThis.fetch=orig; }
}
const hang=()=>new Promise(()=>{});
const text=g=>g.items[0].body.content;

test('a stuck reply stops blocking the chat: the next message is answered, with no holding message on top', ()=>withNet(async sent=>{
  const w=world(), h=w.hub(), ran=[]; h.turnLimitMs=150;
  h.processGroup=async(g, ctx)=>{ ran.push(text(g)); ctx.turnStep('live flight search', true); if(text(g)==='1 Adult') await hang(); ctx.turnSaved(); };
  await add(h, 1, '1 Adult'); await h.alarm();
  await add(h, 2, 'Update'); await h.alarm(); await settle(20);
  assert.deepEqual(ran, ['1 Adult']);
  await settle(400);
  assert.deepEqual(ran, ['1 Adult', 'Update']);
  assert.deepEqual(sent, []);
  assert.match(w.log()[0].detail, /did not finish within .* stopped while live flight search/);
  assert.equal(w.turns().length, 0); assert.equal(h.running.size, 0);
}));

test('stuck with nothing else waiting: the customer is told the team will reply', ()=>withNet(async sent=>{
  const w=world(), h=w.hub(); h.turnLimitMs=50;
  h.processGroup=async(g, ctx)=>{ ctx.turnStep('working out the reply', true); await hang(); };
  await add(h, 1, '1 Adult'); await h.alarm(); await settle(500);
  assert.deepEqual(sent, [BOT_TURN_HOLDING_TEXT]);
}));

test('no holding message when the bot was not going to answer, is off, or already answered', ()=>withNet(async sent=>{
  for(const [extra, can, replied] of [[{}, false, false], [{bot_reply_disabled:'Yes'}, true, false], [{}, true, true]]){
    const w=world(extra), h=w.hub(); h.turnLimitMs=50;
    h.processGroup=async(g, ctx)=>{ ctx.turnStep('x', can); if(replied) w.replied(); await hang(); };
    await add(h, 1, 'hi'); await h.alarm(); await settle(300);
    assert.equal(w.log().length, replied?0:1);
  }
  assert.deepEqual(sent, []);
}));

test('cut off by a crash: tried once more by the next object, then the holding message — never a loop', ()=>withNet(async sent=>{
  const w=world(), tries=[];
  const crash=async(g, ctx)=>{ tries.push(!!ctx.retry); ctx.turnStep('live flight search', true); await hang(); };
  const h1=w.hub(); h1.processGroup=crash; await add(h1, 1, '1 Adult'); await h1.alarm(); await settle(20);
  assert.equal(w.turns().length, 1, 'the message is still in storage while it is being answered');
  assert.ok(w.alarm()<=Date.now()+20000, 'an alarm is set to come back to it');
  const h2=w.hub(); h2.processGroup=crash; await h2.alarm(); await settle(40);
  const h3=w.hub(); h3.processGroup=crash; await h3.alarm(); await settle(500);
  assert.deepEqual(tries, [false, true]);
  assert.equal(sent.length, 1); assert.match(sent[0], /flight search is taking longer/);
  assert.deepEqual(w.log().map(r=>r.reason), ['bot-turn-retry', 'bot-turn-stuck']);
  assert.equal(w.turns().length, 0);
}));

test('cut off after the reply went out: not run again', ()=>withNet(async sent=>{
  const w=world(), h1=w.hub(); let runs=0;
  h1.processGroup=async(g, ctx)=>{ runs++; ctx.turnStep('saving the chat', true); await settle(5); w.replied(); await hang(); };
  await add(h1, 1, '1 Adult'); await h1.alarm(); await settle(30);
  const h2=w.hub(); h2.processGroup=async()=>{ runs++; }; await h2.alarm(); await settle(50);
  assert.equal(runs, 1); assert.deepEqual(sent, []); assert.equal(w.turns().length, 0);
}));

test('after a crash the turns run one at a time, so one bad message does not use up the others\' retry', ()=>withNet(async()=>{
  const w=world(), ran=[];
  for(const [i, k] of ['a', 'b'].entries()) w.store.set('turn:'+i, {group:{key:k, clientId:7, items:[{body:msg(i+1, k), secret:'s', receivedAt:1}]}, attempts:1, at:Date.now()+i, startedAt:Date.now(), step:'x'});
  const h=w.hub(); h.processGroup=async g=>{ ran.push(g.key); if(g.key==='a') await hang(); };
  await h.alarm(); await settle(50);
  assert.deepEqual(ran, ['a']);
  assert.deepEqual(w.turns().map(t=>t.attempts), [2, 1]);
}));

test('a normal turn leaves nothing behind', ()=>withNet(async sent=>{
  const w=world(), h=w.hub(); h.processGroup=async(g, ctx)=>{ ctx.turnSaved(); };
  await add(h, 1, 'hi'); await h.alarm(); await settle(50);
  assert.deepEqual([w.turns().length, w.log().length, sent.length, h.running.size], [0, 0, 0, 0]);
}));

test('WhatsApp not answering in time is not sent again through Chatwoot', ()=>{
  const d=waExplain('WhatsApp did not answer in time', {httpStatus:504});
  assert.equal(d.kind, 'temporary'); assert.equal(d.fallback, false);
});
