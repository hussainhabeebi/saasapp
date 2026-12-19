// Leads → 🛟 Recover missed leads (worker.js handleLeadsRecoverMissed): chats that reached Chatwoot
// but never became a lead (NocoDB down when they arrived) are added from Chatwoot, with their
// messages; existing leads are reused, old/phone-less chats skipped, and a NocoDB failure never
// makes a duplicate.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { recoverPhoneOf } from './worker.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const LEADS='mvg6rcw0ia5qqrx', CLIENTS='mxl33bg4wi70fqj';
async function token(secret, cid=7, email='owner@cloudnine.in'){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
const now=Math.floor(Date.now()/1000);
const client={Id:7, client_name:'Cloudnine', authentik_email:'owner@cloudnine.in', active:'Yes', chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'tok'};
const convs=[
  {id:101, last_activity_at:now-600, meta:{sender:{id:1, name:'Asha', phone_number:'+919567117101'}}},   // missed
  {id:102, last_activity_at:now-1200, meta:{sender:{id:2, name:'Ravi', phone_number:'+919800000001'}}},  // already a lead
  {id:103, last_activity_at:now-1800, meta:{sender:{id:3, name:'ig_user'}}},                             // no phone
  {id:104, last_activity_at:now-3*86400, meta:{sender:{id:4, name:'Old', phone_number:'+919811111111'}}}, // older than 24 h
];
let env, leads, posts, nocodb, realFetch;
beforeEach(()=>{
  env={LEADS_D1_CREATE:'0', SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', ALLOWED_ORIGINS:'https://app.leadvyne.com', DB:new D1()};
  env.DB.db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, attachment TEXT, reply_to TEXT, ts TEXT, UNIQUE(lead_id, role, ts))`);
  leads=[{Id:55, ClientId:'7', Phone:'919800000001', ConversationID:'102'}]; posts=[]; nocodb='up';
  realFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=decodeURIComponent(String(url)), m=String(opts.method||'GET').toUpperCase();
    if(u.startsWith('https://cw.test')){
      if(/\/conversations\?/.test(u)) return Response.json({data:{payload:convs}});
      const mm=u.match(/\/conversations\/(\d+)\/messages/);
      if(mm) return Response.json({payload:u.includes('before=')?[]:[
        {id:Number(mm[1])*10+1, content:'Hi', message_type:0, created_at:now-700, sender:{type:'contact'}},
        {id:Number(mm[1])*10+2, content:'Welcome to Cloudnine!', message_type:1, created_at:now-650, sender:{type:'user'}}]});
      if(/\/conversations\/\d+$/.test(u)) return Response.json({meta:{sender:{id:1}}});
      return Response.json({payload:[]});
    }
    if(!u.startsWith('https://nc.test')) return Response.json({});
    if(u.includes(`/tables/${CLIENTS}/records/7`)) return Response.json(client);
    if(nocodb!=='up') return Response.json({msg:'timeout'}, {status:504});
    if(u.includes(`/tables/${LEADS}/records`) && m==='POST'){ const b=JSON.parse(opts.body); const l={...b, Id:900+posts.length}; posts.push(b); leads.push(l); return Response.json({Id:l.Id}); }
    if(u.includes(`/tables/${LEADS}/records`)){
      const conv=u.match(/ConversationID,eq,(\d+)/)?.[1], ph=u.match(/Phone,like,%(\d+)/)?.[1];
      const list=leads.filter(l=>(conv&&String(l.ConversationID)===conv)||(ph&&String(l.Phone).endsWith(ph)));
      return Response.json({list, pageInfo:{isLastPage:true}});
    }
    return Response.json({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });
async function recover(email){
  const session=await token(env.SESSION_SIGNING_KEY, 7, email);
  const r=await worker.fetch(new Request('https://worker.test/leads/recover-missed', {method:'POST', headers:{Authorization:`Bearer ${session}`, 'Content-Type':'application/json', Origin:'https://app.leadvyne.com'}, body:'{}'}), env, {});
  return {status:r.status, body:await r.json()};
}

test('a chat that never became a lead is added, with its messages; existing / old / phone-less are not', async()=>{
  const {status, body}=await recover();
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.created, 1);
  assert.equal(body.existing, 1);
  assert.equal(body.no_phone, 1);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].Phone, '919567117101');
  assert.equal(posts[0].Name, 'Asha');
  assert.equal(posts[0].ConversationID, '101');
  const msgs=env.DB.db.prepare('SELECT lead_id, content FROM lead_messages ORDER BY id').all();
  assert.ok(msgs.some(x=>x.lead_id===900 && x.content==='Hi'), JSON.stringify(msgs));
  // In the Chats list with name and number (the bot answered last here, so not waiting).
  const row=env.DB.db.prepare('SELECT * FROM conversations WHERE lead_id=900').get();
  assert.ok(row, 'chat row exists');
  assert.equal(row.name, 'Asha');
  assert.equal(row.phone, '919567117101');
  assert.equal(row.conv_id, '101');
  assert.equal(body.chats >= 1, true);
  // Pressing again doesn't create it twice.
  const again=await recover();
  assert.equal(again.body.created, 0);
  assert.equal(posts.length, 1);
});

test('NocoDB down: nothing created on a failed lookup, says so', async()=>{
  nocodb='down';
  const {body}=await recover();
  assert.equal(body.created, 0);
  assert.equal(body.nocodb_down, true);
  assert.equal(posts.length, 0);
});

test('only the owner / an admin can run it', async()=>{
  const {status}=await recover('someone@else.in');
  assert.equal(status, 403);
});

test('phone from the Chatwoot contact', ()=>{
  assert.equal(recoverPhoneOf({meta:{sender:{phone_number:'+91 95671 17101'}}}), '919567117101');
  assert.equal(recoverPhoneOf({meta:{sender:{}}}), '');
});

test('an unanswered recovered chat is open and unread in Chats', async()=>{
  const realF=globalThis.fetch;
  const inner=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=decodeURIComponent(String(url));
    const mm=u.match(/cw\.test.*\/conversations\/(\d+)\/messages/);
    if(mm) return Response.json({payload:u.includes('before=')?[]:[
      {id:Number(mm[1])*10+1, content:'Price of queen mattress?', message_type:0, created_at:now-700, sender:{type:'contact'}}]});
    return inner(url, opts);
  };
  try{
    const {body}=await recover();
    assert.equal(body.created, 1);
    assert.equal(body.unanswered, 2, 'the new lead and the existing one whose missing message was pulled in');
    const row=env.DB.db.prepare('SELECT * FROM conversations WHERE lead_id=900').get();
    assert.equal(row.unread_count, 1);
    assert.equal(row.last_read_at, null);
    assert.ok(row.waiting_since);
  }finally{ globalThis.fetch=realF; }
});

test('NocoDB down: missed chats are still recovered — found in D1, else created in D1 (no NocoDB needed)', async()=>{
  delete env.LEADS_D1_CREATE;
  nocodb='down';
  // Ravi (conv 102) already has a chat row in D1 under lead 55: reused, not doubled.
  env.DB.db.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER, phone TEXT DEFAULT '', conv_id TEXT DEFAULT '', last_message_at TEXT)`);
  env.DB.db.prepare(`INSERT INTO conversations (lead_id, client_id, phone, conv_id, last_message_at) VALUES (55, 7, '919800000001', '102', '2026-12-08')`).run();
  const {status, body}=await recover();
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.nocodb_down, false);
  assert.equal(body.existing, 1);
  assert.equal(body.created, 1, 'Asha created in D1');
  assert.equal(posts.length, 0, 'nothing posted to NocoDB');
  const d1=env.DB.db.prepare(`SELECT id, phone FROM leads_d1 WHERE client_id=7 AND origin='d1'`).all();
  assert.equal(d1.length, 1); assert.ok(d1[0].id>=10000000);
});
