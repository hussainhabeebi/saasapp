// The bot never goes silent on a customer's answer it didn't understand, and reads follow-up
// answers (typed or voice) against the last few messages, staff replies included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineRqGuardOutgoing, engineHandleAirIndia } from './worker.js';
import { rqIsRepeatQuestion, rqSorryText, rqNormText } from './reply-quality.js';
import { trRecentChat, trExtractPrompt, trSlotButtons, trParseExtraction } from './travel-bot.js';
import { airBuildAiPrompt } from './airindia-flow.js';

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database { constructor(){this.db=new DatabaseSync(':memory:');} prepare(sql){return new D1Statement(this.db,sql);} }

test('a repeated question after the customer answered is asked again with an apology, not dropped', async()=>{
  assert.equal(rqIsRepeatQuestion('തിരിച്ചു വരവും വേണോ?', Date.now()-20000), true);
  assert.equal(rqIsRepeatQuestion('തിരിച്ചു വരവും വേണോ?', Date.now()-2000), false, 'two turns racing');
  assert.equal(rqIsRepeatQuestion('Here is our price list.', Date.now()-20000), false, 'not a question');
  assert.equal(rqSorryText('ml'), 'ക്ഷമിക്കണം, മനസ്സിലായില്ല 🙂');

  const env={DB:new D1Database()},c={bot_config:JSON.stringify({rq_dedupe:true})};
  const q='ശരി, ബാംഗ്ലൂർ-ദുബായ് ഫ്ലൈറ്റുകൾ നോക്കാം. തിരിച്ചു വരവും വേണോ?';
  let g=await engineRqGuardOutgoing(env,c,7,'55',q,{langCode:'ml'});
  assert.equal(g.drop, undefined, 'first send goes out');
  // Same question 20 seconds later (the customer answered in between).
  env.DB.db.prepare('UPDATE rq_sent_log SET at=at-20000').run();
  g=await engineRqGuardOutgoing(env,c,7,'55',q,{langCode:'ml'});
  assert.notEqual(g.drop, true);
  assert.equal(g.text, `ക്ഷമിക്കണം, മനസ്സിലായില്ല 🙂\n${q}`);
  // A real double send seconds apart is still dropped.
  g=await engineRqGuardOutgoing(env,c,7,'56','Shall I check?',{langCode:'en'});
  g=await engineRqGuardOutgoing(env,c,7,'56','Shall I check?',{langCode:'en'});
  assert.equal(g.drop, true);
});

test('the fare collector reads the last messages (staff included) and knows "no return" = one-way', ()=>{
  const chat=trRecentChat([
    {role:'user',content:'Bangalore Dubai, or else Kozhikode or Kochi, whichever is cheaper'},
    {role:'assistant',content:'Sure, I will check. Do you need a return too?'},
    {role:'assistant',by:'agent',content:'Hi, this is Asha — which date are you flying?'},
    {role:'user',content:'5 December'},
  ]);
  assert.equal(chat, 'Customer: Bangalore Dubai, or else Kozhikode or Kochi, whichever is cheaper\nBot: Sure, I will check. Do you need a return too?\nStaff: Hi, this is Asha — which date are you flying?\nCustomer: 5 December');
  const p=trExtractPrompt('flight');
  assert.match(p, /trip_type is "one_way"/);
  assert.match(p, /several departure cities/);
  assert.match(p, /voice note arrives as its transcript/);
  assert.deepEqual(trSlotButtons('flight','trip_type').map(b=>b.title), ['One-way','Return']);
  assert.deepEqual(trParseExtraction('{"from":"Bangalore / Kozhikode / Kochi","trip_type":"one_way"}','flight'), {from:'Bangalore / Kozhikode / Kochi',trip_type:'one-way'});
});

test('Airindia: the AI sees 6 recent messages with staff marked; voice notes go through the flow', async()=>{
  const p=airBuildAiPrompt({text:'no need',history:[
    {role:'user',content:'a'},{role:'user',content:'b'},
    {role:'user',content:'Bangalore Dubai flights'},{role:'assistant',content:'Do you need a return?'},
    {role:'assistant',by:'agent',content:'Asha here — return or one way?'},{role:'user',content:'one sec'},{role:'user',content:'c'}]});
  assert.match(p.user, /Staff: Asha here/);
  assert.match(p.user, /Bot: Do you need a return\?/);
  assert.doesNotMatch(p.user, /Customer: a\n/, 'only the last 6');
  assert.match(p.system, /voice-note transcript/);

  const env={DB:new D1Database()},realFetch=globalThis.fetch;
  globalThis.fetch=async(url)=>String(url).startsWith('https://cw.test/')?new Response('{"id":1}'):new Response('{}',{status:404});
  try{
    const c={Id:9,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw'};
    const r=await engineHandleAirIndia(env,c,9,{convId:'1',stage:'new'},'+911','','menu','voice');
    assert.match(r.turn.text, /^Hi 👋 Welcome to \*Tripcod\*/, 'a voice "menu" gets the welcome');
    assert.deepEqual(await engineHandleAirIndia(env,{...c,lt_airindia_smart_options:false},9,{convId:'1',stage:'new'},'+911','','(SYSTEM NOTE — NOT THE CUSTOMER\'S WORDS: transcription failed)','voice'), {silent:true,reason:'unreadable'}, 'options off: an unreadable voice note gets no reply, never the normal bot');
  }finally{ globalThis.fetch=realFetch; }
});
