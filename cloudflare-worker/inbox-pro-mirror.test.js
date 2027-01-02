// Inbox Pro safety net → Chats thread, against the real lead_messages table (its UNIQUE(lead_id, ts, role)):
// photos sent in the same second must each be saved, not dropped as duplicates.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqliteD1} from './umrah-test-env.js';
import {IP_DEPS} from './worker.js';

async function setup(){
  const env={DB:sqliteD1()};
  await env.DB.raw.exec(readFileSync(new URL('./migrations/0076_lead_messages.sql', import.meta.url), 'utf8'));
  return env;
}
const rows=async (env, leadId)=>(await env.DB.prepare('SELECT role, content, attachment, ts, cw_id FROM lead_messages WHERE lead_id=? ORDER BY ts, id').bind(leadId).all()).results;

test('three photos sent in the same second each land in the thread, once', async ()=>{
  const env=await setup();
  const c={Id:7};
  const at=Date.now()-60*60*1000; // an hour ago (restored quietly)
  const base={dir:'in', phone:'971500000000', content:'', kind:'image', at, lead_id:42, inbox_id:'11'};
  for(const [i, id] of [900000000101, 900000000102, 900000000103].entries()){
    const r=await IP_DEPS.mirrorMessage(env, c, {...base, msg_id:id, media:{type:i===2?'document':'image', url:`https://w.test/inbox-pro/media/7.M${i}.sig`, filename:i===2?'ticket.pdf':''}});
    assert.equal(r.added, true, `photo ${i+1}`);
  }
  // A caption-only text in that same second too.
  assert.equal((await IP_DEPS.mirrorMessage(env, c, {...base, msg_id:900000000104, kind:'text', content:'Passport and visa', media:null})).added, true);
  let got=await rows(env, 42);
  assert.equal(got.length, 4);
  assert.deepEqual(got.slice(0, 3).map(r=>JSON.parse(r.attachment).kind), ['image', 'image', 'document']);
  assert.equal(JSON.parse(got[2].attachment).name, 'ticket.pdf');
  // Running again (cron + the button) adds nothing.
  for(const id of [900000000101, 900000000102, 900000000103]){
    const r=await IP_DEPS.mirrorMessage(env, c, {...base, msg_id:id, media:{type:'image', url:'x'}});
    assert.equal(r.seen, true); assert.equal(r.added, false);
  }
  assert.equal((await rows(env, 42)).length, 4);
});

test('a photo whose time clashes with a row already there is still saved', async ()=>{
  const env=await setup();
  const at=Date.now()-60*60*1000;
  const msgId=900000000555;
  const clash=new Date(at+(msgId%1000)).toISOString();
  await env.DB.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (42, 7, 'user', 'Hello', ?)`).bind(clash).run();
  const r=await IP_DEPS.mirrorMessage(env, {Id:7}, {dir:'in', phone:'971500000000', content:'', kind:'image', at, lead_id:42, msg_id:msgId, media:{type:'image', url:'https://w.test/p.jpg'}});
  assert.equal(r.added, true);
  assert.equal((await rows(env, 42)).length, 2);
});

test('the "(sent a photo)" line left by an old burst goes once its photo is restored', async ()=>{
  const env=await setup();
  const at=Date.now()-60*60*1000;
  await env.DB.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (42, 7, 'user', '(sent a photo)', ?)`).bind(new Date(at+25000).toISOString()).run();
  await env.DB.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (42, 7, 'user', '(sent a photo) please check', ?)`).bind(new Date(at+26000).toISOString()).run();
  const r=await IP_DEPS.mirrorMessage(env, {Id:7}, {dir:'in', phone:'971500000000', content:'', kind:'image', at, lead_id:42, msg_id:900000000777, media:{type:'image', url:'https://w.test/p.jpg'}});
  assert.equal(r.added, true);
  const left=(await rows(env, 42)).map(r=>r.content);
  assert.deepEqual(left, ['', '(sent a photo) please check']); // the typed words stay
});

test('"(sent a file)" stays while only a photo is near it, and goes once the file is back', async ()=>{
  const {chatsDropMediaPlaceholders}=await import('./worker.js');
  const env=await setup();
  const c={Id:7};
  const at=Date.now()-3*60*60*1000;
  const ins=(ts, content, attachment)=>env.DB.prepare('INSERT INTO lead_messages (lead_id, client_id, role, content, ts, attachment) VALUES (?,?,?,?,?,?)').bind(43, 7, 'user', content, new Date(ts).toISOString(), attachment).run();
  await ins(at+20000, '(sent a file)', '{}');
  await ins(at+5000, '', JSON.stringify({kind:'image', url:'https://x/p.jpg'}));
  assert.equal(await chatsDropMediaPlaceholders(env, 43), 0);
  const r=await IP_DEPS.mirrorMessage(env, c, {dir:'in', phone:'971500000000', content:'', kind:'document', at, lead_id:43, msg_id:900000000201,
    media:{type:'document', url:'https://w.test/inbox-pro/media/7.D1.sig', filename:'visa.pdf'}});
  assert.equal(r.added, true);
  const got=await rows(env, 43);
  assert.deepEqual(got.map(x=>x.content), ['', '']);
  assert.deepEqual(got.map(x=>JSON.parse(x.attachment).kind).sort(), ['document', 'image']);
});
