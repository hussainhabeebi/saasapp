// Customer messages reach the CRM thread as soon as the webhook gets them (engineEarlyInbound),
// and the bot turn's later copy of the same text is not written twice (engineConsumeEarly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineEarlyInbound, d1InsertLeadMessage } from './worker.js';

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database { constructor(){this.db=new DatabaseSync(':memory:');} prepare(sql){return new D1Statement(this.db,sql);} }

function setup(){
  const DB=new D1Database();
  DB.db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, attachment TEXT, reply_to TEXT, ts TEXT,
    sender_type TEXT, sender_email TEXT, sender_name TEXT, kind TEXT, meta TEXT, cw_id INTEGER, status TEXT, UNIQUE(lead_id, ts, role))`);
  const env={DB};
  const c={Id:7};
  const findLead=async()=>({Id:501});
  const userRows=()=>DB.db.prepare(`SELECT content FROM lead_messages WHERE role='user' ORDER BY id`).all().map(r=>r.content);
  const parsed=text=>({mediaType:'text', text, inboxId:'1', phone:'919000000000'});
  return {env, c, findLead, userRows, parsed};
}

test('the message is in the thread at once, and the turn does not write it again', async()=>{
  const h=setup();
  assert.equal(await engineEarlyInbound(h.env, h.c, {}, h.parsed('Hi'), {findLead:h.findLead}), true);
  assert.deepEqual(h.userRows(), ['Hi']);
  await d1InsertLeadMessage(h.env, 501, 7, {role:'user', content:'Hi', ts:new Date(Date.now()+30000).toISOString()});
  assert.deepEqual(h.userRows(), ['Hi'], 'no duplicate');
  await d1InsertLeadMessage(h.env, 501, 7, {role:'user', content:'Hi', ts:new Date(Date.now()+60000).toISOString()});
  assert.deepEqual(h.userRows(), ['Hi', 'Hi'], 'a later "Hi" of its own is written');
});

test('a burst answered together consumes each message once; another message is still written', async()=>{
  const h=setup();
  await engineEarlyInbound(h.env, h.c, {}, h.parsed('Kashmir'), {findLead:h.findLead});
  await engineEarlyInbound(h.env, h.c, {}, h.parsed('price?'), {findLead:h.findLead});
  await d1InsertLeadMessage(h.env, 501, 7, {role:'user', content:'Kashmir\nprice?', ts:new Date(Date.now()+20000).toISOString()});
  assert.deepEqual(h.userRows(), ['Kashmir', 'price?']);
  await d1InsertLeadMessage(h.env, 501, 7, {role:'user', content:'something else', ts:new Date(Date.now()+40000).toISOString()});
  assert.deepEqual(h.userRows(), ['Kashmir', 'price?', 'something else']);
});

test('new customers, media and redeliveries are left to the bot turn', async()=>{
  const h=setup();
  assert.equal(await engineEarlyInbound(h.env, h.c, {}, h.parsed('Hi'), {findLead:async()=>null}), false);
  assert.equal(await engineEarlyInbound(h.env, h.c, {}, {mediaType:'image', text:''}, {findLead:h.findLead}), false);
  await engineEarlyInbound(h.env, h.c, {}, h.parsed('Hello'), {findLead:h.findLead});
  assert.equal(await engineEarlyInbound(h.env, h.c, {}, h.parsed('Hello'), {findLead:h.findLead}), false, 'redelivery');
  assert.deepEqual(h.userRows(), ['Hello']);
});

test('the lead is found in the Chats list (D1) without asking NocoDB', async()=>{
  const { engineEarlyFindLead } = await import('./worker.js');
  const h=setup();
  h.env.DB.db.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER, phone TEXT, conv_id TEXT, last_message_at TEXT)`);
  h.env.DB.db.prepare(`INSERT INTO conversations VALUES (501,7,'+91 9000000000','800000000001',?)`).run(new Date().toISOString());
  assert.equal((await engineEarlyFindLead(h.env, 7, {}, {phone:'919000000000', convId:null}))?.Id, 501, 'by phone');
  assert.equal((await engineEarlyFindLead(h.env, 7, {}, {phone:'', convId:800000000001}))?.Id, 501, 'by conversation');
  assert.equal(await engineEarlyInbound(h.env, h.c, {}, h.parsed('Hi again')), true);
  assert.deepEqual(h.userRows(), ['Hi again']);
});

test('Inbox Pro direct: the text is saved from ipInbound, before the client lookup and the bot turn', async()=>{
  const { IP_DEPS } = await import('./worker.js');
  const { readFileSync } = await import('node:fs');
  const h=setup();
  h.env.DB.db.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER, phone TEXT, conv_id TEXT, last_message_at TEXT)`);
  h.env.DB.db.prepare(`INSERT INTO conversations VALUES (501,7,'919000000000','800000000005',?)`).run(new Date().toISOString());
  assert.equal(await IP_DEPS.earlyInbound(h.env, h.c, {convId:800000000005, phone:'919000000000', text:'Kashmir', inboxId:''}), true);
  assert.deepEqual(h.userRows(), ['Kashmir']);
  const ip=readFileSync(new URL('./inbox-pro.js', import.meta.url), 'utf8');
  assert.ok(ip.indexOf('deps.earlyInbound(')<ip.indexOf('await deps.deliverInbound('), 'saved before the hand-off to the bot');
  const w=readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  assert.match(w, /parsed\.mediaType==='text'&&!ipIsDirectConvId\(parsed\.convId\)/, 'not saved a second time by the webhook');
});
