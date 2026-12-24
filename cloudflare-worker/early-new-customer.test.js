// A brand-new customer's first text shows in Chats as soon as it arrives (engineEarlyCreateLead),
// and the bot's turn still treats them as a new customer (engineUndoEarlyNew).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { IP_DEPS, d1InsertLeadMessage, engineGetLeadState, engineUndoEarlyNew, engineCreateLeadOnce } from './worker.js';

const PHONE='919811111111', CONV=800000000009;
function d1(db){
  const prep=(sql, args=[])=>({
    bind:(...a)=>prep(sql, a.map(v=>v===undefined?null:typeof v==='boolean'?Number(v):v)),
    run:async()=>{ const r=db.prepare(sql).run(...args); return {success:true, meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    all:async()=>({results:db.prepare(sql).all(...args)}),
    first:async()=>db.prepare(sql).get(...args)||null,
  });
  return {prepare:q=>prep(q), batch:async l=>{ const o=[]; for(const s of l) o.push(await s.run()); return o; }};
}
function setup(extra={}){
  const db=new DatabaseSync(':memory:');
  for(const f of ['0076_lead_messages.sql', '0101_lead_create_claims.sql']) db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  db.exec(`CREATE TABLE fp_config (client_id INTEGER, admin_phone_numbers TEXT);
    CREATE TABLE engine_processed_messages (client_id INTEGER, message_id TEXT, at TEXT, PRIMARY KEY(client_id, message_id));
    CREATE TABLE engine_event_log (client_id INTEGER, phone TEXT, conv_id TEXT, reason TEXT, detail TEXT, created_at TEXT);`);
  const c={Id:7, client_name:'Acme', active:'Yes', engine_webhook_secret:'sec', chatwoot_account_id:'3', ...extra};
  const kv=new Map([['client_secret_id:sec', '7'], ['client_cfg:7', JSON.stringify(c)]]);
  const env={DB:d1(db), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', WORKER_BASE_URL:'https://w.test',
    MATRI_CACHE:{get:async k=>kv.get(k)??null, put:async(k, v)=>{ kv.set(k, v); }, delete:async()=>{}}};
  const rows=q=>db.prepare(q).all();
  return {db, env, c, rows, users:()=>rows(`SELECT content FROM lead_messages WHERE role='user' ORDER BY id`).map(r=>r.content),
    leads:()=>rows(`SELECT id, data_json FROM leads_d1`).map(r=>({Id:r.id, ...JSON.parse(r.data_json)}))};
}
// NocoDB up, and it has no such lead.
async function withNoco(fn){
  const orig=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify({list:[], Id:1, columns:[]}), {status:200, headers:{'Content-Type':'application/json'}});
  try{ return await fn(); }finally{ globalThis.fetch=orig; }
}
const early=(h, text='Hi', phone=PHONE)=>IP_DEPS.earlyInbound(h.env, h.c, {convId:CONV, phone, text, inboxId:'11', name:'Asha'});

test('new customer: lead, chat and message exist before the turn; the turn still sees a new customer', ()=>withNoco(async()=>{
  const h=setup();
  const fresh=await engineGetLeadState(h.env, '7', PHONE);
  assert.equal(await early(h, 'Hi'), true);
  assert.equal(await early(h, 'Bali price?'), true);
  assert.deepEqual(h.users(), ['Hi', 'Bali price?']);
  assert.equal(h.leads().length, 1);
  const [conv]=h.rows(`SELECT * FROM conversations`);
  assert.deepEqual([conv.name, conv.phone, conv.conv_id, conv.unread_count], ['Asha', PHONE, String(CONV), 2]);
  // The turn: exactly the state it had before, plus the lead to claim.
  const state=await engineGetLeadState(h.env, '7', PHONE);
  assert.equal(await engineUndoEarlyNew(h.env, '7', PHONE, state), true);
  const {earlyLeadId, ...rest}=state;
  assert.equal(earlyLeadId, h.leads()[0].Id);
  assert.deepEqual(rest, fresh);
  // Its own copy is not written twice, and claiming finds the same lead.
  await d1InsertLeadMessage(h.env, earlyLeadId, 7, {role:'user', content:'Hi\nBali price?', ts:new Date().toISOString()});
  assert.equal(h.users().length, 2);
  assert.equal(await engineCreateLeadOnce(h.env, '7', PHONE, {ClientId:'7', Phone:PHONE}), earlyLeadId);
}));

test('a chat the team already took over is not reset to new', ()=>withNoco(async()=>{
  const h=setup(); await early(h);
  const state=await engineGetLeadState(h.env, '7', PHONE);
  state.lead.Handover='Yes';
  assert.equal(await engineUndoEarlyNew(h.env, '7', PHONE, state), false);
  assert.ok(state.leadId);
}));

test('no lead for the owner\'s bookkeeping number, test mode or a switched-off account', ()=>withNoco(async()=>{
  for(const extra of [{active:'No'}, {engine_disabled:'Yes'}, {test_mode:'Yes', test_phone:'+91 9000000000'}]){
    const h=setup(extra); assert.equal(await early(h), false); assert.deepEqual(h.users(), []);
  }
  const h=setup(); h.db.prepare(`INSERT INTO fp_config VALUES (7, ?)`).run(JSON.stringify([PHONE]));
  assert.equal(await early(h), false);
}));

test('leads database down: decided from the chats copy, as the bot does, and still new to its turn', async()=>{
  const { _resetNcHealth }=await import('./worker.js');
  const orig=globalThis.fetch; globalThis.fetch=async()=>new Response('{}', {status:502});
  try{
    const h=setup();
    assert.equal(await early(h), true);
    assert.deepEqual(h.users(), ['Hi']);
    const state=await engineGetLeadState(h.env, '7', PHONE);
    assert.equal(await engineUndoEarlyNew(h.env, '7', PHONE, state), true);
    assert.deepEqual([state.leadId, state.lookupFailed, state.history.length], [null, false, 0]);
  }finally{ globalThis.fetch=orig; _resetNcHealth(); }
});

test('through the real webhook: one lead, one message, first-contact fields set, then an ordinary lead', ()=>withNoco(async()=>{
  const h=setup({bot_reply_disabled:'Yes'});
  const post=async(id, text)=>{
    const waits=[];
    const body={event:'message_created', id, message_type:'incoming', content:text, account:{id:3}, inbox:{id:11}, sender:{name:'Asha', phone_number:'+'+PHONE},
      conversation:{id:CONV, inbox_id:11, channel:'Channel::Whatsapp', meta:{sender:{name:'Asha', phone_number:'+'+PHONE}}}};
    const r=await worker.fetch(new Request('https://w.test/engine/webhook/sec', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)}), h.env, {waitUntil:p=>waits.push(p)});
    const out=await r.json(); await Promise.allSettled(waits); return out;
  };
  await early(h, 'Hello');
  assert.equal((await post(900000000001, 'Hello')).lead_collected, true);
  assert.deepEqual(h.users(), ['Hello']);
  assert.equal(h.leads().length, 1);
  const [lead]=h.leads();
  assert.equal(String(lead.LastProcessedMessageId), '900000000001');
  assert.ok(lead.Date, 'Date is only set on a first message');
  assert.equal(h.rows(`SELECT used FROM engine_early_new`)[0].used, 1);
  await early(h, 'Second');
  await post(900000000002, 'Second');
  assert.deepEqual(h.users(), ['Hello', 'Second']);
  const state=await engineGetLeadState(h.env, '7', PHONE);
  assert.equal(await engineUndoEarlyNew(h.env, '7', PHONE, state), false);
  assert.equal(h.leads().length, 1);
}));

test('leads database hanging: the early save gives up instead of waiting for it', async()=>{
  const { _resetNcHealth }=await import('./worker.js');
  const orig=globalThis.fetch; globalThis.fetch=(u, o={})=>new Promise((_, rej)=>o.signal?.addEventListener('abort', ()=>rej(Object.assign(new Error('aborted'), {name:'AbortError'}))));
  try{ const h=setup(), t=Date.now(); await early(h); assert.ok(Date.now()-t<10000, `${Date.now()-t} ms`); }
  finally{ globalThis.fetch=orig; _resetNcHealth(); }
});
