// WhatsApp messages must not go missing: messages sent from the phone app and photos sent together
// all reach Chats, and what can't be saved right away is kept and tried again.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth, travelCrmEchoDeps, d1InsertLeadMessage, d1InsertLeadMessages, engineAppendAgentReply } from './worker.js';
import { travelCrmParseEchoes, travelCrmSaveEcho, travelCrmEchoSeen } from './travel-crm.js';
import { chatsV2Ready } from './chats-v2.js';
import { cmPut, _resetClientsMirror } from './clients-d1.js';
import { wagHoldEchoes, wagHoldDelivery, wagFinishDelivery, wagHoldMedia, wagRun, wagWake, wagStatus, wagLastEcho, wagDelayMs } from './wa-message-guard.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){const o=[];for(const x of s)o.push(await x.run());return o;} async exec(s){this.db.exec(s);} }

const PID='123456789012345', TO='919292078140', NOW=Math.floor(Date.now()/1000)-30;
let env; const realFetch=globalThis.fetch;
beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth();
  env={DB:new D1(), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', META_APP_SECRET:'shh'};
  env.DB.db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT NOT NULL DEFAULT '', attachment TEXT NOT NULL DEFAULT '{}', reply_to TEXT NOT NULL DEFAULT '{}', ts TEXT, created_at TEXT DEFAULT (datetime('now')), UNIQUE(lead_id, ts, role))`);
  assert.equal(await chatsV2Ready(env), true, 'the real Chats tables');
  globalThis.fetch=async url=>new Response('{"msg":"bad gateway"}', {status:String(url).startsWith('https://nc.test')?502:404});
  await cmPut(env, {Id:42, client_name:'Yathra', wa_phone_id:PID});
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

const text=(id, body, ts=NOW, to=TO)=>({from:'91800', to, id, timestamp:String(ts), type:'text', text:{body}});
const photo=(id, ts=NOW)=>({from:'91800', to:TO, id, timestamp:String(ts), type:'image', image:{id:'M'+id, mime_type:'image/jpeg'}});
const body=msgs=>({object:'whatsapp_business_account', entry:[{id:'w', changes:[{field:'smb_message_echoes', value:{metadata:{phone_number_id:PID}, message_echoes:msgs}}]}]});
function lead(id=501){
  env.DB.db.prepare(`INSERT INTO conversations (lead_id, client_id, name, phone, last_message_at, updated_at) VALUES (?,42,'Akshay',?,?,?)`).run(id, TO, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
}
const thread=(id=501)=>env.DB.db.prepare('SELECT * FROM lead_messages WHERE lead_id=? ORDER BY ts, id').all(id);
const guard=()=>env.DB.db.prepare('SELECT * FROM wa_message_guard ORDER BY rowid').all();
const run=async (o={})=>{ const deps=travelCrmEchoDeps(env); return wagRun(env, {echo:e=>travelCrmSaveEcho(e, deps)}, o); };
const receive=async msgs=>run({keys:await wagHoldEchoes(env, travelCrmParseEchoes(body(msgs)))});

async function post(b){
  const raw=JSON.stringify(b);
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('shh'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=[...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const waits=[];
  const r=await worker.fetch(new Request('https://api.test/wa/business-echoes', {method:'POST', headers:{'x-hub-signature-256':'sha256='+sig}, body:raw}), env, {waitUntil:p=>waits.push(p), passThroughOnException(){}});
  await Promise.all(waits);
  return r;
}

test('photos sent together in the same second are all kept', async()=>{
  lead();
  const r=await receive([photo('a'), photo('b'), photo('c'), text('d','see these')]);
  assert.equal(r.done, 4);
  assert.equal(thread().filter(x=>JSON.parse(x.attachment).kind==='image').length, 3);
  assert.equal(thread().length, 4);
});
test('the same words sent again are a new message; a redelivery is not', async()=>{
  lead();
  await receive([text('1','Ok', NOW-400), text('2','Ok', NOW-20), text('3','Ok', NOW)]);
  assert.equal(thread().length, 3);
  await receive([text('1','Ok', NOW-400), text('3','Ok', NOW)]);
  assert.equal(thread().length, 3);
  assert.ok(guard().every(g=>g.state==='done'&&g.payload===''), 'text wiped once it is in the chat');
});
test('the copy Chatwoot already filed is recognised', ()=>{
  const ts=new Date(NOW*1000).toISOString(), late=new Date(NOW*1000+3600e3).toISOString();
  assert.equal(travelCrmEchoSeen('Ok', [{content:'ok', ts, sender_type:'agent'}], ts), true);
  assert.equal(travelCrmEchoSeen('Ok', [{content:'ok', ts, sender_type:'agent'}], late), false);
  assert.equal(travelCrmEchoSeen('Ok', [{content:'ok', ts, sender_type:'bot'}], ts), false);
});
test('no lead yet: held, then added at its own time once the lead exists', async()=>{
  assert.deepEqual(await receive([text('1','Hello from the phone')]), {done:0, waiting:1, lost:0});
  assert.equal(guard()[0].reason, 'no_lead');
  assert.equal((await wagStatus(env, 42)).no_lead, 1);
  assert.equal((await run()).done, 0, 'not due yet');
  lead();
  await wagWake(env, '+'+TO);
  assert.equal((await run()).done, 1);
  assert.equal(thread()[0].ts, new Date(NOW*1000).toISOString());
});
test('one bad message does not lose the others, and is retried', async()=>{
  lead();
  const deps=travelCrmEchoDeps(env); let fail=true;
  const h={echo:e=>{ if(e.id==='2'&&fail) throw new Error('D1 busy'); return travelCrmSaveEcho(e, deps); }};
  const keys=await wagHoldEchoes(env, travelCrmParseEchoes(body([text('1','one'), text('2','two', NOW+1), text('3','three', NOW+2)])));
  assert.deepEqual(await wagRun(env, h, {keys}), {done:2, waiting:1, lost:0});
  fail=false;
  await wagRun(env, h, {now:Date.now()+wagDelayMs(1)+1000});
  assert.deepEqual(thread().map(x=>x.content), ['one','two','three']);
});
test('given up after its time, with an alert for faults only', async()=>{
  const lost=[], onLost=x=>lost.push(x.reason);
  await wagHoldEchoes(env, travelCrmParseEchoes(body([text('1','x'), text('2','y')])));
  const h={echo:e=>({reason:e.id==='1'?'no_lead':'not_written', client_id:42})};
  await wagRun(env, h, {onLost});
  assert.deepEqual(await wagRun(env, h, {onLost, now:Date.now()+2*864e5}), {done:0, waiting:1, lost:1});
  await wagRun(env, h, {onLost, now:Date.now()+9*864e5});
  assert.deepEqual(lost, ['not_written']);
  assert.ok(guard().every(g=>g.state==='lost'&&g.payload===''));
});
test('webhook: saved, and 503 (Meta sends again) when it cannot be written down', async()=>{
  lead();
  assert.equal((await post(body([text('1','Hi'), photo('2')]))).status, 200);
  assert.equal(thread().length, 2);
  assert.ok(await wagLastEcho(env, PID)>0);
  const good=env.DB; env.DB={prepare(){ throw new Error('D1 down'); }, batch(){ throw new Error('D1 down'); }};
  assert.equal((await post(body([text('3','Lost?')]))).status, 503);
  env.DB=good;
  assert.equal((await post(body([text('3','Lost?')]))).status, 200);
  assert.equal(thread().length, 3);
});
test('a held delivery is replayed until it gets through; ticks alone are not held', async()=>{
  const b={entry:[{changes:[{value:{messages:[{id:'w1'}]}}]}]};
  assert.equal(await wagHoldDelivery(env, {entry:[{changes:[{value:{statuses:[{id:'s'}]}}]}]}, {raw:'{}'}), '');
  const k=await wagHoldDelivery(env, b, {raw:JSON.stringify(b)});
  let n=0; const h={delivery:()=>++n<2?{reason:'down'}:{ok:true}};
  assert.equal((await wagRun(env, h)).done, 0); assert.equal(n, 0, 'left alone during its first attempt');
  await wagFinishDelivery(env, k, 'down');
  await wagRun(env, h, {now:Date.now()+2*60e3}); await wagRun(env, h, {now:Date.now()+10*60e3});
  assert.equal(n, 2); assert.equal(guard().length, 0);
});
test('a file that could not be copied is tried again', async()=>{
  await wagHoldMedia(env, {id:'m', url:'https://x/inbox-pro/media/1.2.3', client_id:42});
  assert.equal((await wagRun(env, {media:()=>({ok:true})}, {now:Date.now()+61e3})).done, 1);
});
test('Chatwoot photos sharing a second are all kept, a replay adds none', async()=>{
  const ts=new Date(NOW*1000).toISOString(), row=n=>({role:'assistant', content:'', ts, attachment:{kind:'image', url:'https://cw/'+n, cw_id:n}});
  for(const n of [1,2,3]) await d1InsertLeadMessages(env, 9, 42, [row(n)]);
  for(const n of [1,2,3]) await d1InsertLeadMessage(env, 9, 42, row(n));
  assert.deepEqual(thread(9).map(x=>JSON.parse(x.attachment).cw_id), [1,2,3]);
});
test('bot history: a teammate repeating "Ok" is kept, the same message is not', ()=>{
  const h=engineAppendAgentReply([], {id:1, content:'Ok'}, 'T');
  assert.equal(engineAppendAgentReply(h, {id:1, content:'Ok'}, 'T'), null);
  assert.equal(engineAppendAgentReply(h, {id:2, content:'Ok'}, 'T').length, 2);
  assert.equal(engineAppendAgentReply([{role:'assistant', content:'Ok'}], {id:3, content:'Ok'}, 'T'), null);
});
