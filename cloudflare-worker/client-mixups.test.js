// Admin → Tools → Client mix-ups (client-mixups.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mixupShared, mixupReport, mixupSummaryLine } from './client-mixups.js';
import worker, { IP_DEPS } from './worker.js';

const cw={chatwoot_base:'https://cw.test', chatwoot_account_id:'3', active:'Yes'};
const A={Id:7, client_name:'Nanthana', ...cw, engine_webhook_secret:'sa', chatwoot_inbox_id:'11', wa_phone_id:'710', meta_channel_credentials:JSON.stringify([{inbox_id:'12', wa_phone_id:'712'}])};
const B={Id:8, client_name:'KMC', ...cw, chatwoot_base:'https://cw.test/', engine_webhook_secret:'sb', chatwoot_inbox_id:'135', wa_phone_id:'987'};
const D={Id:9, client_name:'Other', active:'Yes', chatwoot_base:'https://other.test', chatwoot_account_id:'3', chatwoot_inbox_id:'11', engine_webhook_secret:'sd', wa_phone_id:'555'};
function envWith(rows=[], channels=[]){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id INTEGER, ts TEXT, meta TEXT); CREATE TABLE ip_channels (client_id INTEGER, inbox_id TEXT, wa_phone_id TEXT, display_phone TEXT, want INTEGER, status TEXT)`);
  for(const r of rows) db.prepare(`INSERT INTO lead_messages (lead_id, client_id, ts, meta) VALUES (?,?,?,?)`).run(...r);
  for(const r of channels) db.prepare(`INSERT INTO ip_channels VALUES (?,?,?,?,?,?)`).run(...r);
  const st=(q, a=[])=>({bind:(...b)=>st(q, b), all:async()=>({results:db.prepare(q).all(...a)}), first:async()=>db.prepare(q).get(...a)||null, run:async()=>{ const r=db.prepare(q).run(...a); return {meta:{changes:Number(r.changes)}}; }});
  return {db, DB:{prepare:q=>st(q)}};
}
const kinds=(c, ch)=>mixupShared(c, ch).map(x=>[x.kind, x.level, x.client_ids.join()]);
test('one Chatwoot account shared is noted; the same ids on another server are not', ()=>{
  assert.deepEqual(kinds([A, B, D]), [['account', 'info', '7,8']]);
});
test('a shared link, number, inbox or lead-form page is reported, and never the secret itself', ()=>{
  assert.deepEqual(kinds([A, {...D, engine_webhook_secret:'sa'}]), [['secret', 'fail', '7,9']]);
  assert.ok(!JSON.stringify(mixupShared([{...A, engine_webhook_secret:'topsecret'}, {...D, engine_webhook_secret:'topsecret'}])).includes('topsecret'));
  assert.deepEqual(kinds([A, {...D, wa_phone_id:'712'}]), [['number', 'fail', '7,9']]);
  assert.deepEqual(kinds([A, D], [{client_id:9, inbox_id:'5', wa_phone_id:'710', want:1, status:'on'}]), [['number', 'fail', '7,9']]);
  assert.deepEqual(kinds([A, {...B, chatwoot_inbox_id:'11'}]).map(x=>x[0]), ['inbox', 'account']);
  assert.deepEqual(kinds([{...A, meta_leadgen_page_id:'44'}, {...D, meta_leadgen_page_id:'44'}]), [['page', 'warn', '7,9']]);
  assert.deepEqual(kinds([A, {...D, wa_phone_id:'710', active:'No'}]), []);
});
test('mixed chats are counted both ways; own second numbers and unknown inboxes are not', async()=>{
  const now=new Date().toISOString(), m=i=>JSON.stringify({inbox:String(i)});
  const env=envWith([[1, 7, now, m(11)], [1, 7, now, m(135)], [2, 7, now, m(135)], [2, 7, now, m(12)], [2, 7, now, m(99)], [2, 7, now, '{}'], [5, 8, '2026-01-01T00:00:00Z', m(11)], [6, 9, now, m(135)]]);
  const r=await mixupReport(env, [A, B, D]);
  assert.deepEqual(r.chats.map(x=>[x.client_id, x.from_client_id, x.messages, x.chats]), [[7, 8, 2, 2], [8, 7, 1, 1]]);
  assert.equal(r.checked, 3); assert.equal(r.names[8], 'KMC');
  assert.match(mixupSummaryLine(r), /1 client\(s\) got another/); assert.equal(mixupSummaryLine({shared:[], chats:[]}), '');
});
test('a check that could not run says so instead of "all clear"', async()=>{
  await assert.rejects(mixupReport(envWith(), []), /could not be read/);
  const env=envWith(); env.db.exec('DROP TABLE lead_messages'); assert.deepEqual((await mixupReport(env, [A, B])).failed, [7, 8]);
});
test('the route is for admins only', async()=>{
  assert.equal((await worker.fetch(new Request('https://w.test/admin/client-mixups'), envWith(), {waitUntil(){}})).status, 401);
});
test('a number once on another client goes to the client it is connected on now', async()=>{
  const env={...envWith([], [[7, '135', '987', '', 0, 'off'], [8, '135', '987', '', 1, 'on']]), MATRI_CACHE:{get:async k=>({'client_cfg:7':JSON.stringify(A), 'client_cfg:8':JSON.stringify(B)})[k]??null, put:async()=>{}, delete:async()=>{}}};
  const orig=globalThis.fetch; globalThis.fetch=async()=>new Response(JSON.stringify({list:[A]}), {headers:{'Content-Type':'application/json'}});
  try{ assert.equal((await IP_DEPS.clientForPhoneNumberId(env, '987')).Id, 8); }finally{ globalThis.fetch=orig; }
});
