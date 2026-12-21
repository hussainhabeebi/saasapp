// B2B Leads chat style (Travel Settings → 🧭 Chat Style): welcome → name → phone → city → the
// agency's tap questions → thank-you and the sales team. Pure helpers, then the worker handler end
// to end on an in-memory D1 with the AI and Chatwoot stubbed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineHandleB2bLeads, ltTravelSettingsNormalize } from './worker.js';
import { b2bIsStyle, b2bNormalizeConfig, b2bConfigForSave, b2bStart, b2bPrompt, b2bAdvance, b2bDone, b2bMatchOption, b2bOptionTitle,
  b2bCleanPhone, b2bPriority, b2bLeadFields, b2bQualAnswers, b2bSummaryNote, b2bWantsHuman, b2bIsRestart, b2bParseAiReply,
  b2bBuildAiPrompt, B2B_DEFAULTS, B2B_STYLE } from './b2b-leads-flow.js';
import { CHAT_STYLES } from './flyindo-flow.js';

const WA='919876543210';
const run=(cfg,inputs,st=b2bStart())=>{for(const t of inputs)st=b2bAdvance(st,t,cfg,{waPhone:WA}).state;return st;};

describe('pure', ()=>{
  test('style switch and registration', ()=>{
    assert.equal(b2bIsStyle({lt_chat_style:'b2b_leads'}), true);
    assert.equal(b2bIsStyle({lt_chat_style:'mountaineers'}), false);
    assert.ok(CHAT_STYLES.includes(B2B_STYLE));
  });

  test('defaults are the seven handover-plan questions with their exact options', ()=>{
    const c=b2bNormalizeConfig({});
    assert.equal(c.questions.length, 7);
    assert.deepEqual(c.questions[0].options.map(o=>o.text), ['International Travel Leads','Domestic & International Travel Leads']);
    assert.deepEqual(c.questions[6].options.map(o=>[o.text,o.priority]), [['Immediately','high'],['Within 15 Days','high'],['Within 1 Month','medium'],['Just Exploring','nurture']]);
    assert.equal(c.ai, true);
  });

  test('settings: blanks keep the defaults; only changes are saved; bad questions dropped', ()=>{
    const c=b2bNormalizeConfig({welcome:'  Hi from {agency}  ',done:'',questions:[{q:'Budget?',options:['Low','High','High']},{q:'Only one',options:['x']},{q:'',options:['a','b']}]});
    assert.equal(c.welcome, 'Hi from {agency}');
    assert.equal(c.done, B2B_DEFAULTS.done);
    assert.deepEqual(c.questions, [{q:'Budget?',options:[{text:'Low',priority:''},{text:'High',priority:''}]}]);
    assert.deepEqual(b2bConfigForSave({}), {});
    assert.deepEqual(b2bConfigForSave({welcome:'Hey',ai:false}), {welcome:'Hey',ai:false});
    assert.deepEqual(b2bConfigForSave(JSON.stringify({questions:[{q:'Budget?',options:['Low','High']}]})).questions.length, 1);
    assert.deepEqual(ltTravelSettingsNormalize({}).lt_b2b, {});
    assert.deepEqual(ltTravelSettingsNormalize({lt_chat_style:'b2b_leads',lt_b2b:{city_q:'Your city?'}}).lt_b2b, {city_q:'Your city?'});
    assert.equal(ltTravelSettingsNormalize({lt_chat_style:'b2b_leads'}).lt_chat_style, 'b2b_leads');
  });

  test('a full run: name, WhatsApp number confirmed, city, seven taps → lead columns and priority', ()=>{
    const cfg=b2bNormalizeConfig({});
    const st=run(cfg,['my name is rahul nair','B2B:PHONE:yes','I am from Kochi','Domestic & International Travel Leads','2','B2B:A:2:1','Freelance Travel Consultant','asia','B2B:A:5:4','Within 15 Days']);
    assert.ok(b2bDone(st));
    const f=b2bLeadFields(st,cfg);
    assert.equal(f.Name, 'Rahul Nair');
    assert.equal(f.B2BContactPhone, '+919876543210');
    assert.equal(f.B2BCity, 'Kochi');
    assert.deepEqual([1,2,3,4,5,6,7].map(i=>f[`B2BQ${i}`]), ['Domestic & International Travel Leads','1–3 years','100 leads','Freelance Travel Consultant','Asia','Complete B2B Travel Solutions','Within 15 Days']);
    assert.equal(f.B2BPriority, 'High');
    assert.equal(f.B2BStatus, 'New');
    assert.match(b2bQualAnswers(st,cfg,{agency:'Tripeeto'}).q6, /from Tripeeto\? → Complete B2B Travel Solutions$/);
    assert.match(b2bSummaryNote(st,cfg,{agency:'Tripeeto'}), /Follow-up priority: \*High\*/);
  });

  test('priority: medium and nurture, none without tags', ()=>{
    const cfg=b2bNormalizeConfig({});
    assert.equal(b2bPriority({answers:[,,,,,,'Within 1 Month']},cfg), 'medium');
    assert.equal(b2bPriority({answers:[,,,,,,'Just Exploring']},cfg), 'nurture');
    assert.equal(b2bPriority({answers:['Asia']},b2bNormalizeConfig({questions:[{q:'Where?',options:['Asia','Europe']}]})), '');
  });

  test('phone: another number, invalid number asked again, typed number at the confirm step', ()=>{
    const cfg=b2bNormalizeConfig({});
    let r=b2bAdvance({...b2bStart(),step:'phone'},'B2B:PHONE:other',cfg,{waPhone:WA});
    assert.equal(r.state.step, 'phone_type');
    r=b2bAdvance(r.state,'12ab',cfg,{waPhone:WA});
    assert.equal(r.state.step, 'phone_type');
    assert.equal(r.note, cfg.phone_invalid);
    r=b2bAdvance(r.state,'+971 50 123 4567',cfg,{waPhone:WA});
    assert.equal(r.state.step, 'city');
    assert.equal(r.state.phone, '+971501234567');
    r=b2bAdvance({...b2bStart(),step:'phone'},'98470 12345',cfg,{waPhone:WA});
    assert.equal(r.state.phone, '+9847012345');
    // No WhatsApp number known: the number is asked for straight away.
    assert.equal(b2bAdvance(b2bStart(),'Anu',cfg,{waPhone:''}).state.step, 'phone_type');
    assert.equal(b2bCleanPhone('Kochi'), '');
    assert.equal(b2bCleanPhone('123'), '');
  });

  test('unclear answers: the reminder for taps, a question goes to the AI, greetings are not names', ()=>{
    const cfg=b2bNormalizeConfig({});
    let r=b2bAdvance({...b2bStart(),step:'q2'},'not sure',cfg);
    assert.equal(r.state.step, 'q2');
    assert.equal(r.note, 'Please choose one of the options above 👆');
    assert.equal(r.state.retries, 1);
    r=b2bAdvance({...b2bStart(),step:'q0'},'what is the commission?',cfg);
    assert.equal(r.ai, true);
    assert.equal(b2bAdvance(b2bStart(),'hi',cfg).state.step, 'name');
    assert.equal(b2bAdvance(b2bStart(),'how does this work?',cfg).ai, true);
    // A stale tap from another question is not taken.
    assert.equal(b2bAdvance({...b2bStart(),step:'q1'},'B2B:A:0:1',cfg).state.step, 'q1');
  });

  test('option matching: tap, exact text, shortened title, number, a reply naming one option', ()=>{
    const opts=b2bNormalizeConfig({}).questions[0].options;
    assert.equal(b2bMatchOption(opts,'B2B:A:0:1',0), 1);
    assert.equal(b2bMatchOption(opts,'international travel leads'), 0);
    assert.equal(b2bMatchOption(opts,b2bOptionTitle('Domestic & International Travel Leads')), 1);
    assert.equal(b2bMatchOption(opts,'1'), 0);
    assert.equal(b2bMatchOption(opts,'we need domestic & international travel leads'), 1);
    assert.equal(b2bMatchOption(opts,'domestic'), 1);
    assert.equal(b2bMatchOption(opts,'maybe'), -1);
  });

  test('prompts: short options as buttons, long or many as a list with the full text as description', ()=>{
    const cfg=b2bNormalizeConfig({});
    const q3=b2bPrompt({step:'q2'},cfg);
    assert.equal(q3.text, '*3/7.* How many travel leads do you need per month?');
    assert.equal(q3.list, false);
    assert.deepEqual(q3.rows.map(r=>r.title), ['50 leads','100 leads']);
    const q4=b2bPrompt({step:'q3'},cfg);
    assert.equal(q4.list, true, '"Freelance Travel Consultant" is longer than a button title');
    const q5=b2bPrompt({step:'q4'},cfg);
    assert.equal(q5.text, '*5/7.* Which international destinations does your business currently offer?');
    assert.equal(q5.list, true, 'five options go as a WhatsApp list');
    assert.deepEqual(q5.rows.slice(0,4).map(r=>r.title), ['Asia','Middle East','Europe','Domestic']);
    assert.ok(q5.rows[4].title.length<=24);
    assert.deepEqual(cfg.questions[4].options.map(o=>o.text), ['Asia','Middle East','Europe','Domestic','All International Destinations']);
    assert.equal(b2bMatchOption(cfg.questions[4].options,'middle east'), 1);
    assert.equal(b2bMatchOption(cfg.questions[4].options,'Europe'), 2);
    assert.equal(b2bMatchOption(cfg.questions[4].options,'domestic'), 3);
    assert.equal(b2bMatchOption(cfg.questions[4].options,'all international destinations'), 4);
    const q6=b2bPrompt({step:'q5'},cfg,{agency:'Tripeeto International'});
    assert.match(q6.text, /from Tripeeto International\?$/);
    assert.ok(q6.rows.every(r=>r.title.length<=24));
    assert.equal(q6.rows[1].description, 'International Hotel & Flight Rates');
    const ph=b2bPrompt({step:'phone'},cfg,{waPhone:WA});
    assert.equal(ph.text, 'Can we contact you on this WhatsApp number +919876543210?');
    assert.deepEqual(ph.rows.map(r=>r.value), ['B2B:PHONE:yes','B2B:PHONE:other']);
    assert.match(b2bPrompt({step:'q0'},cfg,{note:'Please choose one of the options above 👆'}).text, /^Please choose one of the options above 👆\n\n\*1\/7\.\*/);
  });

  test('words: talk to a person, start again, AI reply parsing and prompt', ()=>{
    assert.ok(b2bWantsHuman('talk to agent')); assert.ok(b2bWantsHuman('Can I speak with your sales team?'.replace('?',''))); assert.ok(b2bWantsHuman('call me back'));
    assert.ok(!b2bWantsHuman('talk soon')); assert.ok(!b2bWantsHuman('Travel Agency'));
    assert.ok(b2bIsRestart('start again')); assert.ok(!b2bIsRestart('hi'));
    assert.deepEqual(b2bParseAiReply('```json\n{"answer":"We work with agencies across India.","handover":false}\n```'), {answer:'We work with agencies across India.',handover:false});
    assert.equal(b2bParseAiReply('nonsense'), null);
    const p=b2bBuildAiPrompt({step:'q2'},b2bNormalizeConfig({}),{text:'price?',agency:'Tripeeto',kb:'Leads cost ₹50 each.'});
    assert.match(p.system, /Leads cost ₹50 each\./);
    assert.match(p.user, /Current question: How many travel leads do you need per month\?/);
  });
});

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database { constructor(){this.db=new DatabaseSync(':memory:');} prepare(sql){return new D1Statement(this.db,sql);} }

function harness(){
  const sent=[],prompts=[];let ai=null;
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com')){prompts.push(String(opts.body||''));return Response.json({candidates:[{content:{parts:[{text:typeof ai==='string'?ai:JSON.stringify(ai)}]}}]});}
    if(u.startsWith('https://cw.test/')){
      const b=opts.body;
      if(b?.get){const a=b.get('content_attributes');sent.push({text:b.get('content'),...(a?{items:JSON.parse(a).items.map(i=>i.title)}:{})});}
      else if(typeof b==='string'){const j=JSON.parse(b);if(!j.labels&&j.content==null)return new Response('{"id":1}');sent.push(j.labels?{labels:j.labels}:j.private?{note:j.content}:{text:j.content,...(j.content_attributes?.items?{items:j.content_attributes.items.map(i=>i.title)}:{})});}
      return new Response('{"id":1}');
    }
    return new Response('{}',{status:404});
  };
  return {sent,prompts,setAi:v=>{ai=v;},restore:()=>{globalThis.fetch=realFetch;}};
}
const client=(o={})=>({Id:9,industry:'travel',client_name:'Tripeeto International',language:'en',lt_chat_style:'b2b_leads',lt_b2b:{},
  main_prompt:'We are Tripeeto International, a B2B travel company.',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',...o});

test('worker: welcome + name, phone confirm, city, seven taps, then thank-you, lead columns, team note and handover', async()=>{
  const h=harness();
  const env={DB:new D1Database(),GEMINI_API_KEY:'k'};
  try{
    const c=client(),phone='+'+WA,state={convId:'77',stage:'new',lead:{}};
    assert.equal(await engineHandleB2bLeads(env,{...c,lt_chat_style:''},9,state,phone,'','hi','text'), null, 'off by default');
    assert.equal(await engineHandleB2bLeads(env,c,9,state,phone,'','stop','text'), null, 'opt-out keeps its own path');
    assert.equal(await engineHandleB2bLeads(env,c,9,state,phone,'','hi','image'), null, 'media goes to Chats as usual');

    let r=await engineHandleB2bLeads(env,c,9,state,phone,'','hi','text');
    assert.equal(r.turn.intent, 'FLOW_ENTRY');
    await r.turn.deliver();
    assert.match(h.sent[0].text, /^Hello! Welcome to Tripeeto International's B2B Travel Partnership Program\./);
    assert.equal(h.sent[1].text, 'May we know your full name?', 'one question per message');

    h.sent.length=0;
    r=await engineHandleB2bLeads(env,c,9,state,phone,'','Rahul Nair','text');
    await r.turn.deliver();
    assert.equal(h.sent[0].text, 'Can we contact you on this WhatsApp number +919876543210?');
    assert.deepEqual(h.sent[0].items, ['✅ Yes, use this','📞 Another number']);

    // A question in the middle: answered by the AI from the prompt / KB, then the same step again.
    h.sent.length=0;h.setAi({answer:'We support travel agencies across India 😊',handover:false});
    r=await engineHandleB2bLeads(env,c,9,state,phone,'','✅ Yes, use this','text');
    r=await engineHandleB2bLeads(env,c,9,state,phone,'','which cities do you work with?','text');
    await r.turn.deliver();
    assert.equal(h.prompts.length, 1);
    assert.match(h.prompts[0], /We are Tripeeto International, a B2B travel company\./);
    assert.equal(h.sent[0].text, 'We support travel agencies across India 😊\n\nWhich city are you based in?');

    h.sent.length=0;
    r=await engineHandleB2bLeads(env,c,9,state,phone,'','Kochi','text');
    await r.turn.deliver();
    assert.equal(h.sent[0].text, '*1/7.* What type of travel leads are you looking for?\n\n1. International Travel Leads\n2. Domestic & International Travel Leads', 'long options in full when the buttons shorten them');

    // An unrelated reply on a tap question with the AI off: the reminder and the options again.
    const off=client({lt_b2b:{ai:false}});
    h.sent.length=0;
    r=await engineHandleB2bLeads(env,off,9,state,phone,'','hmm ok','text');
    await r.turn.deliver();
    assert.match(h.sent[0].text, /^Please choose one of the options above 👆\n\n\*1\/7\.\*/);
    assert.equal(h.prompts.length, 1, 'no AI call with the AI off');

    for(const t of ['International Travel Leads','Above 3 years','50 leads','Travel Agency','Asia','Visa Assistance'])
      r=await engineHandleB2bLeads(env,c,9,state,phone,'',t,'text');
    h.sent.length=0;
    r=await engineHandleB2bLeads(env,c,9,state,phone,'','Immediately','text');
    assert.equal(r.turn.next, 'human_handover');
    assert.equal(r.turn.leadFields.B2BQ7, 'Immediately');
    assert.equal(r.turn.leadFields.B2BQ1, 'International Travel Leads');
    assert.equal(r.turn.leadFields.B2BCity, 'Kochi');
    assert.equal(r.turn.leadFields.B2BPriority, 'High');
    assert.equal(r.turn.qualAnswers.full_name, 'Rahul Nair');
    await r.turn.deliver();
    assert.match(h.sent[0].text, /^Thank you for sharing your business details with Tripeeto International\./);
    assert.match(h.sent[1].note, /📋 \*B2B lead\*[\s\S]*Rahul Nair[\s\S]*Immediately/);
    assert.ok(h.sent.some(x=>x.labels));

    // With the team now: silent, unless the customer asks to start again.
    const after={...state,stage:'human_handover',lead:{Handover:'Yes'}};
    assert.equal(await engineHandleB2bLeads(env,c,9,after,phone,'','hello?','text'), null);
    r=await engineHandleB2bLeads(env,c,9,after,phone,'','start again','text');
    assert.equal(r.turn.intent, 'FLOW_ENTRY');
  }finally{h.restore();}
});

test('worker: "talk to agent" mid-way hands over with the edited handover text and the answers so far', async()=>{
  const h=harness();
  const env={DB:new D1Database()};
  try{
    const c=client({lt_b2b:{handover:'Our {agency} team will call you 📞'}}),phone='+919800000202',state={convId:'78',stage:'new',lead:{}};
    await engineHandleB2bLeads(env,c,9,state,phone,'','hi','text');
    await engineHandleB2bLeads(env,c,9,state,phone,'','Anu Mathew','text');
    const r=await engineHandleB2bLeads(env,c,9,state,phone,'','talk to agent','text');
    assert.equal(r.turn.intent, 'WANTS_HUMAN');
    assert.equal(r.turn.text, 'Our Tripeeto International team will call you 📞');
    assert.equal(r.turn.leadFields.Name, 'Anu Mathew');
  }finally{h.restore();}
});

test('worker: edited questions and texts are what the customer gets', async()=>{
  const h=harness();
  const env={DB:new D1Database()};
  try{
    const c=client({lt_b2b:{welcome:'Hi from {agency} 👋',name_q:'Your name?',questions:[{q:'Monthly volume?',options:[{text:'Small'},{text:'Large',priority:'high'}]}],done:'Done, thanks!'}});
    const phone='+919800000303',state={convId:'79',stage:'new',lead:{}};
    let r=await engineHandleB2bLeads(env,c,9,state,phone,'','hi','text');
    assert.equal(r.turn.text, 'Hi from Tripeeto International 👋\n\nYour name?');
    for(const t of ['Sam','yes','Delhi'])r=await engineHandleB2bLeads(env,c,9,state,phone,'',t,'text');
    assert.equal(r.turn.text, '*1/1.* Monthly volume?');
    r=await engineHandleB2bLeads(env,c,9,state,phone,'','Large','text');
    assert.equal(r.turn.text, 'Done, thanks!');
    assert.equal(r.turn.leadFields.B2BPriority, 'High');
  }finally{h.restore();}
});
