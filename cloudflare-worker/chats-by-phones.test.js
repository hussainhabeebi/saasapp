// Commerce Inbox: chats looked up by the phone numbers of a set of orders, with the list's access rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chatsV2ByPhones } from './chats-v2.js';
import { ecomOrderIndexRow } from './worker.js';

function env(){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversations (lead_id INTEGER, client_id INTEGER, phone TEXT, assignee_email TEXT DEFAULT '', shared_with TEXT DEFAULT '', inbox_id TEXT DEFAULT '', service_category TEXT DEFAULT '', last_message_at TEXT)`);
  const add=db.prepare('INSERT INTO conversations (lead_id, client_id, phone, assignee_email, last_message_at) VALUES (?,?,?,?,?)');
  add.run(1, 7, '919800000001', 'shahana@x.test', '2026-12-01'); add.run(2, 7, '+91 98000-00002', 'reshma@x.test', '2026-12-02');
  add.run(3, 7, '919800000003', '', '2026-12-03'); add.run(4, 8, '919800000001', '', '2026-12-04');
  return {DB:{prepare:sql=>({bind:(...v)=>({all:async()=>({results:db.prepare(sql).all(...v)})})})}};
}
const ids=rows=>rows.map(r=>Number(r.lead_id));
const phones=['9800000001', '+91 9800000002', '9800000003', '12', null];

test('owner: matches on the last 10 digits, only this client\'s chats', async ()=>{
  assert.deepEqual(ids(await chatsV2ByPhones(env(), 7, {me:'o@x.test', staff:false}, phones)), [3, 2, 1]);
});
test('staff never get a chat that belongs to someone else', async ()=>{
  assert.deepEqual(ids(await chatsV2ByPhones(env(), 7, {me:'reshma@x.test', staff:true, locked:false}, phones)), [3, 2]);
  assert.deepEqual(ids(await chatsV2ByPhones(env(), 7, {me:'reshma@x.test', staff:true, locked:true}, phones)), [2]);
});
test('no usable numbers: no query, no rows', async ()=>{
  assert.deepEqual(await chatsV2ByPhones({}, 7, {}, ['12', '']), []);
  assert.deepEqual(await chatsV2ByPhones({}, 7, {}, 'x'), []);
});
test('order index rows carry only what the inbox needs', ()=>{
  assert.deepEqual(ecomOrderIndexRow({Id:5, total:0, taken_by:'reshma@x.test', delivery_address:'secret', notes:'x', status:null}), {Id:5, total:0, taken_by:'reshma@x.test'});
});
