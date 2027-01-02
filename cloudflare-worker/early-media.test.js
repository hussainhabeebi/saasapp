// Photos, voice notes and files on a Leadvyne-direct number show in Chats on arrival; the bot's turn
// adds its reading to the same message instead of writing a second one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { IP_DEPS, d1InsertLeadMessage, engineInboundMediaFields } from './worker.js';
import { ipMetaToChatwootBody, IP_MSG_BASE } from './inbox-pro.js';

const PHONE='919822222222', CONV=800000000003;
function setup(){
  const db=new DatabaseSync(':memory:');
  for(const f of ['0076_lead_messages.sql', '0101_lead_create_claims.sql']) db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  db.exec(`CREATE TABLE fp_config (client_id INTEGER, admin_phone_numbers TEXT)`);
  const prep=(q, a=[])=>({bind:(...x)=>prep(q, x.map(v=>v===undefined?null:typeof v==='boolean'?Number(v):v)),
    run:async()=>{ const r=db.prepare(q).run(...a); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    all:async()=>({results:db.prepare(q).all(...a)}), first:async()=>db.prepare(q).get(...a)||null});
  const env={DB:{prepare:q=>prep(q), batch:async l=>{ const o=[]; for(const s of l) o.push(await s.run()); return o; }}, NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
  const c={Id:7, active:'Yes'};
  const send=(n, type, extra={})=>{
    const msg={from:PHONE, id:'wamid.'+n, type, timestamp:String(Math.floor(Date.now()/1000)), [type]:{id:'m'+n, ...extra}};
    const body=ipMetaToChatwootBody({c, conv:{conv_id:CONV, inbox_id:'11'}, msg, msgId:IP_MSG_BASE+n, contactName:'Asha', mediaUrl:`https://w.test/inbox-pro/media/7.m${n}.sig`, mediaMime:extra.mime_type||''});
    return IP_DEPS.earlyInbound(env, c, {convId:CONV, phone:PHONE, text:extra.caption||'', inboxId:'11', name:'Asha', body});
  };
  const turn=(n, type, content, caption='')=>{
    const f=engineInboundMediaFields(type, `https://w.test/inbox-pro/media/7.m${n}.sig`, caption, IP_MSG_BASE+n);
    const lead=db.prepare('SELECT lead_id FROM lead_messages LIMIT 1').get().lead_id;
    return d1InsertLeadMessage(env, lead, 7, {role:'user', content, ts:new Date().toISOString(), ...(f.userMedia?{media:f.userMedia}:{}), ...(f.userAttachment?{attachment:f.userAttachment}:{})});
  };
  const rows=()=>db.prepare('SELECT * FROM lead_messages ORDER BY id').all().map(r=>({...r, attachment:JSON.parse(r.attachment)}));
  return {db, env, c, send, turn, rows};
}
async function withNoco(fn){
  const orig=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify({list:[], Id:1, columns:[]}), {status:200});
  try{ return await fn(); }finally{ globalThis.fetch=orig; }
}

test('voice note from a new customer: shown at once, then the transcript joins the same message', ()=>withNoco(async()=>{
  const h=setup();
  assert.equal(await h.send(1, 'audio', {mime_type:'audio/ogg'}), true);
  let [r]=h.rows();
  assert.deepEqual([r.content, r.kind, r.attachment.kind, r.cw_id], ['', 'audio', 'voice', IP_MSG_BASE+1]);
  assert.match(h.db.prepare('SELECT last_message_preview p FROM conversations').get().p, /Voice note/);
  await h.turn(1, 'voice', 'I want a Bali package');
  assert.equal(h.rows().length, 1);
  [r]=h.rows();
  assert.equal(r.content, 'I want a Bali package');
  assert.equal(r.attachment.ai_text, true);
  assert.equal(h.db.prepare('SELECT hooked FROM engine_early_new').get().hooked, 1);
}));

test('photos of a burst each show once with the customer\'s own caption; a redelivery adds nothing', ()=>withNoco(async()=>{
  const h=setup();
  await h.send(1, 'image', {caption:'this one'}); await h.send(2, 'image');
  assert.equal(await h.send(2, 'image'), false);
  await IP_DEPS.earlyInbound(h.env, h.c, {convId:CONV, phone:PHONE, text:'price?', inboxId:'11'});
  await h.turn(2, 'image', '(sent a photo: a beach) price?', 'price?');
  await h.turn(1, 'image', '(sent a photo: a villa)', 'this one');
  const rows=h.rows();
  assert.deepEqual(rows.map(r=>[r.content, r.attachment.caption]), [['(sent a photo: a villa)', 'this one'], ['(sent a photo: a beach) price?', ''], ['price?', undefined]]);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM lead_msg_early WHERE consumed=0').get().n, 0);
  // A later photo that was not shown early is written normally.
  await h.turn(3, 'image', '(sent a photo: a car)');
  assert.equal(h.rows().length, 4);
}));

test('a text landing in the same millisecond as a photo is kept', async t=>withNoco(async()=>{
  t.mock.timers.enable({apis:['Date'], now:Date.now()});
  const h=setup();
  await h.send(1, 'image', {caption:'this one'});
  await IP_DEPS.earlyInbound(h.env, h.c, {convId:CONV, phone:PHONE, text:'price?', inboxId:'11'});
  assert.deepEqual(h.rows().map(r=>r.content), ['this one', 'price?']);
}));

test('a file no turn picked up: the later check sees it, runs its alerts once, adds no copy', ()=>withNoco(async()=>{
  const h=setup();
  await h.send(1, 'document', {filename:'passport.pdf', mime_type:'application/pdf', caption:'my passport'});
  const [r]=h.rows();
  assert.deepEqual([r.content, r.attachment.kind], ['my passport', 'document']);
  const m={dir:'in', phone:PHONE, content:'my passport', kind:'document', media:{type:'document', url:r.attachment.url}, at:Date.now(), msg_id:IP_MSG_BASE+1, lead_id:r.lead_id};
  assert.equal((await IP_DEPS.mirrorMessage(h.env, h.c, m)).seen, true);
  assert.equal(h.db.prepare('SELECT consumed FROM lead_msg_early').get().consumed, 1);
  assert.equal(h.rows().length, 1);
}));
