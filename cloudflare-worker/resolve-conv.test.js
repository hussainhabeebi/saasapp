// "No linked WhatsApp conversation" in Chats: a chat row whose conv_id was never filled in (NocoDB too
// slow for fillUnsynced). The composer now asks /chat/resolve-conv: Chats row → lead → Chatwoot by
// phone; what it finds is saved on the row. chatsV2FillIdentity writes it from the bot's own turn.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chatResolveConvId, _resetNcHealth } from './worker.js';
import { chatsV2Ready, chatsV2FillIdentity } from './chats-v2.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const c={Id:7, chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'tok'};
let env, realFetch, nocodb, lead;
beforeEach(async()=>{
  _resetNcHealth();
  env={DB:new D1(), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
  env.DB.db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, attachment TEXT, reply_to TEXT, ts TEXT, UNIQUE(lead_id, role, ts))`);
  assert.equal(await chatsV2Ready(env), true);
  env.DB.db.prepare(`INSERT INTO conversations (lead_id, client_id, phone, last_message_at, updated_at) VALUES (88, 7, '971527926927', '2026-12-08T12:00:00Z', '2026-12-08T12:00:00Z')`).run();
  nocodb='up'; lead={Id:88, ClientId:'7', Phone:'971527926927', Name:'Farhan cust'};
  realFetch=globalThis.fetch;
  globalThis.fetch=async (url)=>{
    const u=decodeURIComponent(String(url));
    if(u.startsWith('https://nc.test')){
      if(nocodb!=='up') return Response.json({msg:'timeout'},{status:504});
      return Response.json(lead);
    }
    if(u.includes('/contacts/search')) return Response.json({payload:[{id:5, phone_number:'+971527926927'}]});
    if(u.includes('/contacts/5/conversations')) return Response.json({payload:[{id:300, last_activity_at:100},{id:412, last_activity_at:900}]});
    return Response.json({});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });
const rowConv=()=>env.DB.db.prepare('SELECT conv_id FROM conversations WHERE lead_id=88').get().conv_id;

test('blank row, lead has ConversationID → that one, saved on the row', async()=>{
  lead.ConversationID='777';
  const r=await chatResolveConvId(env, c, 7, 88);
  assert.equal(r.conv_id, '777');
  assert.equal(rowConv(), '777');
});

test('blank row and lead → newest Chatwoot conversation of that phone', async()=>{
  const r=await chatResolveConvId(env, c, 7, 88);
  assert.equal(r.conv_id, '412');
  assert.equal(r.from, 'chatwoot');
  assert.equal(rowConv(), '412');
});

test('NocoDB down → still found through Chatwoot by the row phone', async()=>{
  nocodb='down';
  const r=await chatResolveConvId(env, c, 7, 88);
  assert.equal(r.conv_id, '412');
});

test('row already has it → no lookups; another account\'s chat → refused', async()=>{
  env.DB.db.prepare(`UPDATE conversations SET conv_id='55' WHERE lead_id=88`).run();
  assert.equal((await chatResolveConvId(env, c, 7, 88)).conv_id, '55');
  const other=await chatResolveConvId(env, c, 8, 88);
  assert.equal(other.conv_id, '');
  assert.equal(other.status, 404);
});

test('the bot turn fills the link (and moves it to the conversation in use)', async()=>{
  await chatsV2FillIdentity(env, 88, {convId:'500', name:'Farhan cust', latestConv:true});
  assert.equal(rowConv(), '500');
  await chatsV2FillIdentity(env, 88, {convId:'600'});
  assert.equal(rowConv(), '500', 'without latestConv an existing link is kept');
  await chatsV2FillIdentity(env, 88, {convId:'600', latestConv:true});
  assert.equal(rowConv(), '600');
});
