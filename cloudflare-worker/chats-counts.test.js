// Chats sidebar counters (chatsV2Counts): one pass for every breakdown, reused until a chat's
// counted fields change (conv_counts_ver, kept by triggers). Must equal the earlier
// one-query-per-breakdown answer (countsEach) for every kind of view.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chatsV2Ready, chatsV2Counts, countsEach, chatsV2CountsTune, _resetChatsCounts } from './chats-v2.js';

let raw, env, groupReads, eachReads;
function d1(db){
  const prep=sql=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes)}}; },
    async all(){ if(/GROUP BY cat, src/.test(sql)) groupReads++; if(/GROUP BY (service_category|created_via|st|inbox_id|assignee_email), channel/.test(sql)) eachReads++; return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare:prep, async batch(s){ const o=[]; for(const x of s) o.push(await x.run()); return o; }};
}
const CID=7, ME='rita@x.com', SAM='sam@x.com';
beforeEach(async()=>{
  _resetChatsCounts(); groupReads=0; eachReads=0;
  raw=new DatabaseSync(':memory:');
  raw.exec(readFileSync(new URL('./migrations/0076_lead_messages.sql', import.meta.url), 'utf8'));
  env={DB:d1(raw)};
  assert.equal(await chatsV2Ready(env), true);
  const now=new Date().toISOString();
  const ins=raw.prepare(`INSERT INTO conversations (lead_id, client_id, channel, status, handover, assignee_email, shared_with, unread_count, service_category, created_via, stage, travel_status, inbox_id, last_message_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const ch=['whatsapp', 'instagram'], st=['open', 'open', 'pending', 'resolved', 'snoozed'], who=['', ME, SAM, 'Rita@X.com'], cat=['', 'Visa', 'Air Ticket'], src=['chatwoot', 'lead_ad', ''], stage=['', 'new', 'won', 'lost'], ib=['11', '22', ''];
  for(let i=1;i<=120;i++) ins.run(i, i%9===0?8:CID, ch[i%2], st[i%5], i%4===0?'Yes':'No', who[i%4], i%7===0?`,${ME},`:'', i%3, cat[i%3], src[i%3], stage[i%4], i%6===0?'visa_done':'', ib[i%3], now, now);
});
const VIEWS=[
  {name:'owner', acc:{me:'boss@x.com'}},
  {name:'staff, open', acc:{me:ME, staff:true}},
  {name:'staff, locked', acc:{me:ME, staff:true, locked:true}},
  {name:'staff with a full inbox', acc:{me:ME, staff:true, fullInboxes:['22']}},
  {name:'categories', acc:{me:ME, categories:['Visa']}},
  {name:'no categories', acc:{me:ME, categories:[]}},
  {name:'hidden inbox', acc:{me:ME, hidden:['11']}},
  {name:'travel board', acc:{me:'boss@x.com', board:{byKey:{visa_done:1, new:1}, won:['visa_done'], lost:[], lostKey:'lost'}}},
];

test('one pass gives exactly the same numbers as one query per breakdown, for every kind of view', async()=>{
  for(const v of VIEWS){
    _resetChatsCounts();
    assert.deepEqual(await chatsV2Counts(env, CID, v.acc), await countsEach(env, CID, v.acc), v.name);
  }
});

test('reused until a counted field changes — by any write path — then counted again', async()=>{
  const acc={me:'boss@x.com'};
  const a=await chatsV2Counts(env, CID, acc);
  const reads=groupReads;
  assert.deepEqual(await chatsV2Counts(env, CID, acc), a);
  assert.equal(groupReads, reads, 'second refresh: no count query');
  raw.prepare(`UPDATE conversations SET last_message_preview='hi' WHERE lead_id=1`).run();
  await chatsV2Counts(env, CID, acc);
  assert.equal(groupReads, reads, 'a field the counters ignore changes nothing');
  raw.prepare(`UPDATE conversations SET status='resolved' WHERE lead_id=1`).run();   // straight SQL, as any path might
  const b=await chatsV2Counts(env, CID, acc);
  assert.equal(groupReads, reads+1);
  assert.deepEqual(b, await countsEach(env, CID, acc));
  raw.prepare(`UPDATE conversations SET status='open' WHERE lead_id=2 AND client_id=8`).run();
  raw.prepare(`UPDATE conversations SET unread_count=0 WHERE client_id=8`).run();
  await chatsV2Counts(env, CID, acc);
  assert.equal(groupReads, reads+1, "another account's changes don't clear this one");
  const now=new Date().toISOString();
  raw.prepare(`INSERT INTO conversations (lead_id, client_id, status, last_message_at, updated_at) VALUES (500, ?, 'open', ?, ?)`).run(CID, now, now);
  assert.equal((await chatsV2Counts(env, CID, acc)).all, (await countsEach(env, CID, acc)).all, 'a new chat is counted at once');
  raw.prepare(`DELETE FROM conversations WHERE lead_id=500`).run();
  assert.equal((await chatsV2Counts(env, CID, acc)).all, (await countsEach(env, CID, acc)).all, 'a removed chat too');
});

test('each person / view keeps its own numbers', async()=>{
  const owner=await chatsV2Counts(env, CID, {me:'boss@x.com'});
  const staff=await chatsV2Counts(env, CID, {me:ME, staff:true, locked:true});
  assert.notDeepEqual(owner, staff);
  assert.deepEqual(staff, await countsEach(env, CID, {me:ME, staff:true, locked:true}));
});

test('switched off: the earlier per-breakdown queries, nothing reused', async()=>{
  chatsV2CountsTune({fast:false});
  const acc={me:'boss@x.com'};
  await chatsV2Counts(env, CID, acc); const r=eachReads;
  await chatsV2Counts(env, CID, acc);
  assert.equal(eachReads, r+5); assert.equal(groupReads, 0);
  chatsV2CountsTune({fast:true});
});
