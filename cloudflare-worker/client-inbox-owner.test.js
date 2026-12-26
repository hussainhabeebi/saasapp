// Two clients in one Chatwoot account (Kerala Mountaineering / Nanthana, Dec 2026): every webhook on the
// account gets every message, so each message goes to the client whose number it came in on.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { IP_DEPS, chatsImportChatwootHistory, engineSyncChatwootWebhook, otherClientOfInbox, _resetInboxOwners, _resetNcHealth } from './worker.js';
import { cmPut, _resetClientsMirror } from './clients-d1.js';

const PHONE='923000000000';
function d1(db){
  const prep=(sql, args=[])=>({
    bind:(...a)=>prep(sql, a.map(v=>v===undefined?null:typeof v==='boolean'?Number(v):v)),
    run:async()=>{ const r=db.prepare(sql).run(...args); return {success:true, meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    all:async()=>({results:db.prepare(sql).all(...args)}),
    first:async()=>db.prepare(sql).get(...args)||null,
  });
  return {prepare:q=>prep(q), batch:async l=>{ const o=[]; for(const s of l) o.push(await s.run()); return o; }};
}
const base={active:'Yes', bot_reply_disabled:'Yes', chatwoot_base:'https://cw.test', chatwoot_account_id:'3', chatwoot_token:'t'};
const NAN={Id:7, client_name:'Nanthana', engine_webhook_secret:'nan', chatwoot_inbox_id:'11', ...base, wa_token:'nt', wa_phone_id:'710', waba_id:'w1',
  meta_channel_credentials:JSON.stringify([{inbox_id:'12', wa_phone_id:'712', wa_token:'nt', waba_id:'w1'}])};
const KMC={Id:8, client_name:'KMC', engine_webhook_secret:'kmc', chatwoot_inbox_id:'135', ...base, wa_token:'kt', wa_phone_id:'9877', waba_id:'w2'};
beforeEach(()=>{ _resetInboxOwners(); _resetClientsMirror(); });
async function setup(){
  const db=new DatabaseSync(':memory:');
  for(const f of ['0076_lead_messages.sql', '0101_lead_create_claims.sql']) db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  db.exec(`CREATE TABLE fp_config (client_id INTEGER, admin_phone_numbers TEXT);
    CREATE TABLE ip_channels (client_id INTEGER, inbox_id TEXT, want INTEGER, status TEXT);
    CREATE TABLE engine_processed_messages (client_id INTEGER, message_id TEXT, at TEXT, PRIMARY KEY(client_id, message_id));
    CREATE TABLE engine_event_log (client_id INTEGER, phone TEXT, conv_id TEXT, reason TEXT, detail TEXT, created_at TEXT);`);
  const kv=new Map();
  const env={DB:d1(db), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', WORKER_BASE_URL:'https://w.test',
    MATRI_CACHE:{get:async k=>kv.get(k)??null, put:async(k, v)=>{ kv.set(k, v); }, delete:async()=>{}}};
  for(const c of [NAN, KMC]){ await cmPut(env, c); kv.set(`client_cfg:${c.Id}`, JSON.stringify(c)); }
  const rows=cid=>db.prepare(`SELECT content FROM lead_messages WHERE client_id=? ORDER BY id`).all(cid).map(r=>r.content);
  const post=async(secret, id, inbox, content)=>{
    const waits=[], sender={name:'Esha', phone_number:'+'+PHONE};
    const body={event:'message_created', id, message_type:'incoming', content, account:{id:3}, inbox:{id:inbox}, sender, conversation:{id:500+inbox, inbox_id:inbox, channel:'Channel::Whatsapp', meta:{sender}}};
    const r=await worker.fetch(new Request('https://w.test/engine/webhook/'+secret, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)}), env, {waitUntil:p=>waits.push(p)});
    const out=await r.json(); await Promise.allSettled(waits); return out;
  };
  return {db, env, rows, post};
}
async function withFetch(chatwoot, fn){
  const orig=globalThis.fetch, calls=[];
  globalThis.fetch=async(u, o={})=>{
    u=String(u); calls.push(`${o.method||'GET'} ${u}`);
    const d=u.startsWith('https://cw.test')?chatwoot(u, o):null;
    return new Response(JSON.stringify(d||{list:[], Id:1, columns:[]}), {status:200, headers:{'Content-Type':'application/json'}});
  };
  try{ return await fn(calls); }finally{ globalThis.fetch=orig; _resetNcHealth(); }
}
test('a message on another client\'s link is filed with the client whose number it came in on', ()=>withFetch(()=>null, async()=>{
  const x=await setup();
  await x.post('nan', 1, 135, 'Kashmir package');
  assert.deepEqual([x.rows(7), x.rows(8)], [[], ['Kashmir package']]);
  await x.post('kmc', 2, 11, 'Singapore to Trichy');
  assert.deepEqual([x.rows(7), x.rows(8)], [['Singapore to Trichy'], ['Kashmir package']]);
}));
test('both links deliver the same message: it is handled once', ()=>withFetch(()=>null, async()=>{
  const x=await setup();
  await x.post('kmc', 1, 135, 'Hi');
  assert.equal((await x.post('nan', 1, 135, 'Hi')).skipped, 'duplicate-delivery-fast');
  assert.deepEqual([x.rows(7), x.rows(8)], [[], ['Hi']]);
}));
test('a client\'s own second number, and an inbox nobody is known to have, stay with that client', ()=>withFetch(()=>null, async()=>{
  const x=await setup();
  await x.post('nan', 1, 12, 'second number'); await x.post('nan', 2, 99, 'new inbox');
  assert.deepEqual([x.rows(7), x.rows(8)], [['second number', 'new inbox'], []]);
}));
test('another client\'s direct number counts as theirs; a switched-off client or another server does not', async()=>{
  const x=await setup(), who=async inbox=>{ _resetInboxOwners(); return (await otherClientOfInbox(x.env, NAN, inbox))?.Id||null; };
  assert.equal(await who('136'), null);
  x.db.exec(`INSERT INTO ip_channels VALUES (8,'136',1,'on')`); assert.equal(await who('136'), 8);
  await cmPut(x.env, {...KMC, chatwoot_base:'https://other.test'}); assert.equal(await who('135'), null);
  await cmPut(x.env, {...KMC, active:'No'}); assert.equal(await who('135'), null);
});
test('registering one client\'s link leaves the other client\'s link, and still removes its own old one', ()=>{
  const hook=(id, s)=>({id, url:'https://w.test/engine/webhook/'+s, subscriptions:['message_created', 'message_updated']});
  return withFetch(u=>u.endsWith('/webhooks')?{payload:[hook(1, 'nan'), hook(2, 'kmc'), hook(3, 'old')]}:{}, async calls=>{
    const x=await setup(); await engineSyncChatwootWebhook(x.env, NAN);
    assert.deepEqual(calls.filter(c=>c.startsWith('DELETE')), ['DELETE https://cw.test/api/v1/accounts/3/webhooks/3']);
  });
});
test('a chat that still names the other client\'s inbox is answered from the client\'s own number', ()=>withFetch(()=>null, async()=>{
  const x=await setup();
  assert.equal((await IP_DEPS.creds(x.env, NAN, '135'))?.wa_phone_id, '710');
  assert.equal((await IP_DEPS.creds(x.env, NAN, '12'))?.wa_phone_id, '712');
}));
test('older history: conversations on the other client\'s number are not brought in', ()=>withFetch(u=>{
  const m=(id, content)=>({payload:[{id, content, message_type:0, created_at:1766700000+id}]});
  if(u.includes('/contacts/search')) return {payload:[{id:5, phone_number:'+'+PHONE}]};
  if(u.includes('/contacts/5/conversations')) return {payload:[{id:635, inbox_id:135}, {id:511, inbox_id:11}]};
  if(u.includes('/conversations/635/messages')) return m(1, 'Kashmir package');
  if(u.includes('/conversations/511/messages')) return m(2, 'Singapore to Trichy');
  if(u.endsWith('/conversations/635')) return {inbox_id:135, meta:{sender:{id:5}}};
  return {};
}, async()=>{
  const x=await setup(); await chatsImportChatwootHistory(x.env, NAN, 7, {Id:70, Phone:PHONE, ConversationID:'635'});
  assert.deepEqual(x.rows(7), ['Singapore to Trichy']);
}));
