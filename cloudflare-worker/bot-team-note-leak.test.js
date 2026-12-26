// The AI's note to the team ("HANDOVER: …", "CHECK: …") never reaches the customer. Seen live: the note was
// taken out, then the Reply Quality step sent the original draft again.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineDeliverReply, engineSendChatwootReply } from './worker.js';

const realFetch=globalThis.fetch;
let sends, notes, env;
beforeEach(()=>{
  sends=[]; notes=[];
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rq_sent_log (client_id INTEGER, conv_id TEXT, norm TEXT, at INTEGER)');
  const prepare=sql=>{ let a=[]; const st={bind(...x){ a=x.map(v=>v===undefined?null:v); return st; }, async run(){ const r=db.prepare(sql).run(...a); return {meta:{changes:Number(r.changes)}}; },
    async all(){ return {results:db.prepare(sql).all(...a)}; }, async first(){ return db.prepare(sql).get(...a)||null; }}; return st; };
  env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', DB:{prepare, async batch(l){ const o=[]; for(const s of l) o.push(await s.run()); return o; }}};
  globalThis.fetch=async(url, init={})=>{
    if(/^https:\/\/cw\.test.*\/messages$/.test(String(url)) && init.method==='POST'){
      const b=init.body instanceof FormData?Object.fromEntries(init.body):JSON.parse(init.body);
      (String(b.private)==='true'?notes:sends).push(String(b.content));
      return Response.json({id:1});
    }
    return Response.json({list:[], payload:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

const acct=cfg=>({Id:3, main_prompt:'p', language:'ml', chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok', bot_config:JSON.stringify(cfg)});
const SAID='ഒരു ടീം അംഗം ഉടൻ ഇവിടെ നിങ്ങൾക്ക് മറുപടി നൽകും.';
const DRAFT='HANDOVER: Customer asks for Kashmir dates (April mid, January) and per-person price for 4; no verified data available.\n'+SAID;
const BTN=[{title:'Another question', value:'Another question'}];
let conv=900;

for(const [name, cfg] of [['smart handover + reply quality', {bq_smart_handover:true, rq_dedupe:true}], ['facts only + reply quality', {bq_facts_only:true, rq_dedupe:true}], ['every switch off', {}]])
  for(const quickReplies of [null, BTN])
    test(`${name}${quickReplies?', with buttons':''}: the customer never sees the note, the team does`, async()=>{
      await engineDeliverReply(env, acct(cfg), '3', ++conv, DRAFT, {mediaType:'text', langCode:'ml', quickReplies});
      assert.equal(sends.length, 1); assert.ok(sends[0].includes(SAID)); assert.doesNotMatch(sends[0], /HANDOVER|verified data/);
      assert.ok(notes.some(n=>n.includes('no verified data available')), 'private note for the team');
    });
test('a CHECK: line stays out too when Reply Quality is on', async()=>{
  await engineDeliverReply(env, acct({bq_facts_only:true, rq_dedupe:true}), '3', ++conv, 'CHECK: January price\n'+SAID, {mediaType:'text', langCode:'ml'});
  assert.equal(sends.length, 1); assert.doesNotMatch(sends[0], /CHECK|January/);
});
test('a text sent without the reply step has the note removed; ordinary text with the word is untouched', async()=>{
  await engineSendChatwootReply(env, acct({}), '3', ++conv, DRAFT);
  await engineSendChatwootReply(env, acct({}), '3', ++conv, 'Key handover: 2 PM at the hotel.');
  const flat='2 BHK, Marina\nHandover: Q4 2027\nSize: 1,100 sq ft'; await engineDeliverReply(env, acct({}), '3', ++conv, flat, {mediaType:'text', langCode:'en'});
  assert.doesNotMatch(sends[0], /HANDOVER/); assert.equal(sends[1], 'Key handover: 2 PM at the hotel.'); assert.equal(sends[2], flat);
});
