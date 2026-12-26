// Replies typed in the WhatsApp Business app (smb_message_echoes) still reach the Chats thread while
// NocoDB is down: the client comes from the Worker's D1 copies (Inbox Pro channel, Clients copy) and
// the lead from D1 (lead created in D1, or the Chats copy). D1 in memory, NocoDB stubbed as down.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { _resetNcHealth, travelCrmEchoDeps } from './worker.js';
import { travelCrmProcessEchoes } from './travel-crm.js';
import { cmPut, _resetClientsMirror } from './clients-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} async exec(s){this.db.exec(s);} }

const PID='123456789012345';
let env, nocodbCalls;
const realFetch=globalThis.fetch;
beforeEach(()=>{
  _resetClientsMirror(); _resetNcHealth(); nocodbCalls=0;
  env={DB:new D1(), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  env.DB.db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, attachment TEXT, reply_to TEXT, ts TEXT, sender_type TEXT, sender_name TEXT, UNIQUE(lead_id, role, ts))`);
  globalThis.fetch=async url=>{
    if(String(url).startsWith('https://nc.test')){ nocodbCalls++; return new Response(JSON.stringify({msg:'bad gateway'}), {status:502}); }
    return new Response('{}', {status:404});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

const echo=(text, to='919292078140')=>({object:'whatsapp_business_account', entry:[{id:'w', changes:[{field:'smb_message_echoes',
  value:{metadata:{phone_number_id:PID}, message_echoes:[{from:'91800', to, id:'wamid.X', timestamp:String(Math.floor(Date.now()/1000)), type:'text', text:{body:text}}]}}]}]});

async function chatsCopy(leadId, cid, phone){
  env.DB.db.exec(`CREATE TABLE IF NOT EXISTS conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', conv_id TEXT, handover TEXT, last_message_at TEXT NOT NULL DEFAULT '')`);
  env.DB.db.prepare(`INSERT INTO conversations (lead_id, client_id, name, phone, last_message_at) VALUES (?,?,?,?,?)`).run(leadId, cid, 'Akshay', phone, new Date().toISOString());
}
const thread=leadId=>env.DB.db.prepare(`SELECT role, content, sender_name FROM lead_messages WHERE lead_id=?`).all(leadId);

test('NocoDB down: client from the Clients copy, lead from the Chats copy → reply saved', async()=>{
  await cmPut(env, {Id:42, client_name:'Yathra', wa_phone_id:PID});
  await chatsCopy(501, 42, '919292078140');
  const r=await travelCrmProcessEchoes(echo('Appo avark vere number eduthal pore'), travelCrmEchoDeps(env));
  assert.deepEqual(r, {received:1, saved:1});
  const rows=thread(501);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role, 'assistant');
  assert.equal(rows[0].content, 'Appo avark vere number eduthal pore');
});

test('NocoDB down: number found in the Meta channel credentials of the copy', async()=>{
  await cmPut(env, {Id:43, meta_channel_credentials:JSON.stringify([{inbox_id:'7', wa_phone_id:PID, wa_token:'t'}])});
  await chatsCopy(502, 43, '919292078140');
  const r=await travelCrmProcessEchoes(echo('Ok'), travelCrmEchoDeps(env));
  assert.equal(r.saved, 1);
});

test('a client whose JSON only mentions the id elsewhere is not taken', async()=>{
  await cmPut(env, {Id:44, notes:`old number ${PID}`});
  await chatsCopy(503, 44, '919292078140');
  const r=await travelCrmProcessEchoes(echo('Ok'), travelCrmEchoDeps(env));
  assert.deepEqual(r, {received:1, saved:0});
});
