// Mountaineers chat style (Travel Settings → 🧭 Chat Style): a friendly person in Malayalam — one
// WhatsApp message per reply (exactly what the CRM shows), the prompt's own greeting, one question at a
// time, itinerary at the end. Pure helpers, then the worker handler end to end on an in-memory D1 with
// the AI, NocoDB packages and Chatwoot stubbed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineHandleMountaineers, ltTravelSettingsNormalize } from './worker.js';
import { mtnIsStyle, mtnStart, mtnMissing, mtnCleanReply, mtnMatchPackage, mtnMediaItems, mtnReadPlain, mtnApply, mtnQualAnswers,
  mtnBuildAiPrompt, mtnParseAiReply, mtnFallbackGreeting, mtnDoneText, mtnAskNext, mtnWantsMedia, mtnWantsHuman, mtnIsRestart } from './mountaineers-flow.js';

const PKGS=[
  {Id:1,name:'Manali Snow Trip',destination:'Manali',nights:4,price:14999,currency:'INR',image_url:'https://img.test/m1.jpg',image_url_2:'https://img.test/m2.jpg',video_url:'https://img.test/m.mp4',
    itinerary:'Day 1: Arrive Manali\nDay 2: Solang valley'},
  {Id:2,name:'Spiti Valley Expedition',destination:'Spiti',nights:7,price:24999,currency:'INR'},
  {Id:3,name:'Kedarkantha Winter Trek',destination:'Uttarakhand',nights:5,image_url:'https://img.test/k.jpg'},
];
const ML=/[\u0D00-\u0D7F]/;

describe('pure', ()=>{
  test('style switch', ()=>{
    assert.equal(mtnIsStyle({lt_chat_style:'mountaineers'}), true);
    assert.equal(mtnIsStyle({lt_chat_style:'flyindo'}), false);
    assert.equal(mtnIsStyle(null), false);
    assert.equal(ltTravelSettingsNormalize({lt_chat_style:'Mountaineers'}).lt_chat_style, 'mountaineers');
  });
  test('one reply = one message with at most one question; no bullets or bold', ()=>{
    assert.equal(mtnCleanReply('മണാലി സൂപ്പർ ആണ് 😍\n- **4N/5D** ₹14,999 മുതൽ.\nഎപ്പോഴാണ് പോകുന്നത്? എത്ര പേരുണ്ട്?'),
      'മണാലി സൂപ്പർ ആണ് 😍\n4N/5D ₹14,999 മുതൽ.\nഎപ്പോഴാണ് പോകുന്നത്?');
    assert.equal(mtnCleanReply(['ശരി.','പേര് പറയാമോ?','വേറെ എന്തെങ്കിലും?']), 'ശരി.\nപേര് പറയാമോ?');
    assert.equal(mtnCleanReply('Nice? ok then. When?'), 'Nice?', 'nothing after the first question');
    assert.equal(mtnCleanReply(''), '');
  });
  test('packages match by destination or name; media = photos then video', ()=>{
    assert.equal(mtnMatchPackage(PKGS,'planning manali in jan')?.Id, 1);
    assert.equal(mtnMatchPackage(PKGS,'that kedarkantha trek?')?.Id, 3);
    assert.equal(mtnMatchPackage(PKGS,'any trip?'), null, 'generic words do not match');
    assert.deepEqual(mtnMediaItems(PKGS[0]).map(i=>i.kind), ['image','image','video']);
    assert.deepEqual(mtnMediaItems(PKGS[1]), []);
  });
  test('plain reading of details', ()=>{
    assert.deepEqual(mtnReadPlain('we are 4 people, 2 kids',{}), {adults:4,kids:2});
    assert.equal(mtnReadPlain('5',{step:'travellers'}).adults, 5);
    assert.equal(mtnReadPlain('just me',{}).adults, 1);
    assert.equal(mtnReadPlain('15 jan',{step:'date'}).date, '15 jan');
    assert.equal(mtnReadPlain('march maybe',{step:'date'}).date, 'march');
    assert.equal(mtnReadPlain('Rahul',{step:'name'}).name, 'Rahul');
    assert.equal(mtnReadPlain('my name is anu',{}).name, 'Anu');
    assert.equal(mtnReadPlain('manali',{packages:PKGS,step:'destination'}).pkgId, '1');
    assert.equal(mtnReadPlain('ladakh',{packages:PKGS,step:'destination'}).destination, 'Ladakh');
    assert.equal(mtnReadPlain('how much is it?',{packages:PKGS,step:'destination'}).destination, undefined);
  });
  test('apply + missing order + interest', ()=>{
    let s=mtnStart();
    assert.deepEqual(mtnMissing(s), ['destination','date','travellers','name']);
    assert.deepEqual(mtnMissing(s,{knownName:'Anu'}), ['destination','date','travellers']);
    let r=mtnApply(s,{destination:'manali',interest:'high'},{packages:PKGS});
    assert.equal(r.state.destination, 'Manali'); assert.equal(r.state.pkgId, '1');
    assert.equal(mtnQualAnswers(r.state).interest_level, 'high');
    r=mtnApply(r.state,{date:'Jan',adults:3,interest:'unknown'},{packages:PKGS});
    assert.equal(r.state.interest, 'high', 'unknown never overwrites a read');
    assert.deepEqual(mtnMissing(r.state), ['name']);
  });
  test('AI prompt: agency prompt first, Malayalam first, prompt greeting on the first reply, one question', ()=>{
    const st=mtnApply(mtnStart(),{destination:'Manali'},{packages:PKGS}).state;
    const p=mtnBuildAiPrompt(st,{text:'hi',agency:'Kerala Mountaineering Club',packages:PKGS,kb:'Manali from 14999',
      mainPrompt:'Greeting: നമസ്കാരം! കേരള മൗണ്ടനീയറിംഗ് ക്ലബ്ബിലേക്ക് സ്വാഗതം 🏔️',first:true,
      history:[{role:'assistant',content:'എപ്പോഴാണ് പോകുന്നത്?'}]});
    assert.ok(p.system.startsWith('AGENCY INSTRUCTIONS'), 'the agency prompt leads');
    assert.match(p.system, /കേരള മൗണ്ടനീയറിംഗ് ക്ലബ്ബിലേക്ക് സ്വാഗതം/);
    assert.match(p.system, /Always reply in Malayalam, written in Malayalam script — also when the customer writes in Manglish/);
    assert.match(p.system, /THIS IS THE FIRST REPLY: start with the greeting written in the agency instructions/);
    assert.match(p.system, /exactly ONE relevant question/);
    assert.match(p.system, /ONE short WhatsApp message/);
    assert.match(p.system, /Do not send the full itinerary/);
    assert.match(p.system, /Still missing: date, travellers, name/);
    assert.match(p.system, /id 1: Manali Snow Trip \(Manali\), 4N\/5D, from INR 14999/);
    assert.match(p.user, /You: എപ്പോഴാണ് പോകുന്നത്\?/);
    assert.match(mtnBuildAiPrompt(st,{text:'ok'}).system, /Do not greet again/);
    assert.doesNotMatch(mtnBuildAiPrompt(st,{text:'ok'}).system, /AGENCY INSTRUCTIONS/);
  });
  test('AI reply parsing', ()=>{
    const a=mtnParseAiReply('```json\n{"reply":"മണാലി സൂപ്പർ ആണ് 😍\\nഎപ്പോഴാണ് പോകുന്നത്? എത്ര പേർ?","destination":"Manali","adults":"2","interest":"High","send_media":true}\n```');
    assert.equal(a.reply, 'മണാലി സൂപ്പർ ആണ് 😍\nഎപ്പോഴാണ് പോകുന്നത്?');
    assert.equal(a.adults, 2); assert.equal(a.interest, 'high'); assert.equal(a.sendMedia, true); assert.equal(a.handover, false);
    assert.equal(mtnParseAiReply('{"messages":["ok","ശരി?"]}').reply, 'ok\nശരി?', 'an older messages array becomes one reply');
    assert.equal(mtnParseAiReply('nope'), null);
    assert.equal(mtnParseAiReply('{"reply":""}'), null);
  });
  test('no-AI lines are Malayalam, one message, one question', ()=>{
    const g=mtnFallbackGreeting('Kerala Mountaineering Club',{name:'Akshay K'});
    assert.match(g, /^നമസ്കാരം Akshay 😊 Kerala Mountaineering Club-ലേക്ക് സ്വാഗതം!/);
    assert.equal((g.match(/\?/g)||[]).length, 1);
    assert.ok(ML.test(mtnAskNext(mtnStart())));
    const d=mtnDoneText({destination:'Manali',date:'Jan',adults:2,kids:1,name:'Anu'},{withItinerary:true});
    assert.match(d, /Manali · Jan · 2 adults, 1 kid/);
    assert.match(d, /itinerary താഴെ/);
    assert.doesNotMatch(d, /\?/);
    assert.ok(mtnWantsMedia('photos ayakkamo')); assert.ok(mtnWantsMedia('ഫോട്ടോ ഉണ്ടോ')); assert.ok(!mtnWantsMedia('price?'));
    assert.ok(mtnWantsHuman('can I talk to someone')); assert.ok(mtnWantsHuman('onnu vilikkamo')); assert.ok(!mtnWantsHuman('talk soon'));
    assert.ok(mtnIsRestart('Hii')); assert.ok(mtnIsRestart('hai')); assert.ok(!mtnIsRestart('hi, manali price?'));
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
    if(u.startsWith('https://nc.test/'))return Response.json({list:u.includes('tblItin')?[]:PKGS});
    if(u.startsWith('https://img.test/'))return new Response(new Blob([new Uint8Array(2048)],{type:u.endsWith('.mp4')?'video/mp4':'image/jpeg'}));
    if(u.startsWith('https://cw.test/')){
      const b=opts.body;
      if(b?.get){const f=b.get('attachments[]');sent.push(f?{media:f.type||f.name}:{text:b.get('content')});}
      else if(typeof b==='string'){const j=JSON.parse(b);sent.push(j.labels?{labels:j.labels}:{text:j.content});}
      return new Response('{"id":1}');
    }
    return new Response('{}',{status:404});
  };
  return {sent,prompts,setAi:v=>{ai=v;},restore:()=>{globalThis.fetch=realFetch;}};
}
const client=(o={})=>({Id:9,industry:'travel',client_name:'Kerala Mountaineering Club',language:'en',lt_chat_style:'mountaineers',
  main_prompt:'Greeting: നമസ്കാരം! കേരള മൗണ്ടനീയറിംഗ് ക്ലബ്ബിലേക്ക് സ്വാഗതം 🏔️',
  ta_table_ids:JSON.stringify({packages:'tblPkg',itineraries:'tblItin'}),chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',...o});

test('worker: prompt greeting, one WhatsApp message per reply (= CRM text), photos only on ask, itinerary at the end', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client(),phone='+919800000101',state={convId:'77',stage:'new',lead:{Name:'Akshay'}};
    assert.equal(await engineHandleMountaineers(env,{...c,lt_chat_style:''},9,state,phone,'hi','text'), null, 'off by default');
    assert.equal(await engineHandleMountaineers(env,c,9,state,phone,'stop','text'), null, 'opt-out keeps its own path');

    // First "hi": the AI writes it from the prompt's greeting — no built-in "Hey Akshay 👋 / This is …".
    h.setAi({reply:'നമസ്കാരം Akshay! കേരള മൗണ്ടനീയറിംഗ് ക്ലബ്ബിലേക്ക് സ്വാഗതം 🏔️\nഏത് സ്ഥലത്തേക്കാണ് യാത്ര പ്ലാൻ ചെയ്യുന്നത്?'});
    let r=await engineHandleMountaineers(env,c,9,state,phone,'hi','text');
    assert.equal(h.prompts.length, 1, 'the greeting goes through the AI');
    assert.match(h.prompts[0], /THIS IS THE FIRST REPLY/);
    assert.match(h.prompts[0], /കേരള മൗണ്ടനീയറിംഗ് ക്ലബ്ബിലേക്ക് സ്വാഗതം/);
    assert.equal(r.turn.lang, 'ml');
    await r.turn.deliver();
    assert.equal(h.sent.length, 1, 'one WhatsApp message');
    assert.equal(h.sent[0].text, r.turn.text, 'WhatsApp shows exactly what the CRM shows');
    assert.doesNotMatch(r.turn.text, /Hey Akshay|This is/);

    // Manglish in, Malayalam out; a place with photos does NOT send them unasked.
    h.sent.length=0;
    h.setAi({reply:'മണാലി കിടിലൻ ആണ് 😍 4N/5D ട്രിപ്പ് ₹14,999 മുതൽ.\nഎപ്പോഴാണ് പോകാൻ പ്ലാൻ? എത്ര പേരുണ്ട്?',destination:'Manali',package_id:'1',interest:'high'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'manali trip nu ethra aakum','text');
    await r.turn.deliver();
    assert.deepEqual(h.sent, [{text:'മണാലി കിടിലൻ ആണ് 😍 4N/5D ട്രിപ്പ് ₹14,999 മുതൽ.\nഎപ്പോഴാണ് പോകാൻ പ്ലാൻ?'}], 'one message, one question, no media');
    assert.equal(r.turn.text, h.sent[0].text);
    assert.equal(r.turn.qualAnswers.destination, 'Manali');
    assert.equal(r.turn.qualAnswers.interest_level, 'high');
    assert.doesNotMatch(h.prompts.at(-1), /THIS IS THE FIRST REPLY/);

    // Asked for photos: the one message, then the photos and video.
    h.sent.length=0;
    h.setAi({reply:'ഇതാ കുറച്ച് ഫോട്ടോസ് 📸 ജനുവരി അവസാനം നല്ല സ്നോ ഉണ്ടാകും.\nഎത്ര പേരാണ് വരുന്നത്?',date:'January',send_media:true});
    r=await engineHandleMountaineers(env,c,9,state,phone,'jan end. photos ayakkamo','text');
    await r.turn.deliver();
    assert.equal(h.sent.filter(x=>x.text).length, 1);
    assert.deepEqual(h.sent.filter(x=>x.media).map(x=>x.media), ['image/jpeg','image/jpeg','video/mp4']);

    // Last detail in: one wrap-up message, then the full itinerary, then the team.
    h.sent.length=0;
    h.setAi({reply:'4 പേർ, സൂപ്പർ!',adults:4});
    r=await engineHandleMountaineers(env,c,9,state,phone,'4 per','text');
    assert.equal(r.turn.route, 'human');
    assert.equal(r.turn.intent, 'BOOKING');
    assert.match(r.turn.tripRequest.notes, /Destination: Manali\nTravel date: January\nTravellers: 4 adults\nName: Akshay\nInterest: high/);
    await r.turn.deliver();
    const texts=h.sent.filter(x=>x.text).map(x=>x.text);
    assert.equal(texts[0], r.turn.text, 'the wrap-up is one message, as in the CRM');
    assert.match(texts[0], /^4 പേർ, സൂപ്പർ!\nസൂപ്പർ Akshay 👍 എല്ലാ വിവരങ്ങളും കിട്ടി \(Manali · January · 4 adults\)/);
    assert.match(texts[1], /Manali Snow Trip/, 'then the itinerary');
    assert.ok(h.sent.at(-1).labels, 'handover label last');

    // With the team now: silent, until the customer says hi again (prompt greeting again).
    const after={...state,stage:'human_handover'};
    assert.equal(await engineHandleMountaineers(env,c,9,after,phone,'ok thanks','text'), null);
    h.setAi({reply:'നമസ്കാരം വീണ്ടും! 😊 ഇത്തവണ എങ്ങോട്ടാണ് പ്ലാൻ?'});
    r=await engineHandleMountaineers(env,c,9,after,phone,'hello','text');
    assert.equal(r.turn.text, 'നമസ്കാരം വീണ്ടും! 😊 ഇത്തവണ എങ്ങോട്ടാണ് പ്ലാൻ?');
    assert.match(h.prompts.at(-1), /THIS IS THE FIRST REPLY/);

    r=await engineHandleMountaineers(env,c,9,state,phone,'can I talk to someone','text');
    assert.equal(r.introAction.intent, 'WANTS_HUMAN');
  }finally{ h.restore(); }
});

test('worker: without the AI a short Malayalam line asks for the next detail, one message each', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test'};
  try{
    const c=client({lt_flyindo_ai:false}),phone='+919800000102',state={convId:'78',stage:'new',lead:{Name:'Anu Mathew'}};
    let r=await engineHandleMountaineers(env,c,9,state,phone,'hey','text');
    assert.match(r.turn.text, /^നമസ്കാരം Anu 😊/);
    await r.turn.deliver();
    assert.equal(h.sent.length, 1);
    r=await engineHandleMountaineers(env,c,9,state,phone,'spiti','text');
    assert.match(r.turn.text, /^എപ്പോഴാണ് പോകാൻ/);
    r=await engineHandleMountaineers(env,c,9,state,phone,'15 june','text');
    assert.equal(r.turn.text, 'എത്ര പേരാണ് യാത്രയിൽ ഉള്ളത്?');
    r=await engineHandleMountaineers(env,c,9,state,phone,'2 adults 1 kid','text');
    assert.equal(r.turn.route, 'human', 'name already known → straight to the team');
    assert.match(r.turn.text, /Spiti · 15 june · 2 adults, 1 kid/);
    assert.equal(h.prompts.length, 0);
  }finally{ h.restore(); }
});

// ── Reply speed: Mountaineers skips the long grouping waits ──
import {engineAggregationMs,ENGINE_FAST_AGGREGATION_MS} from './worker.js';
test('Mountaineers chat style uses the short grouping wait, even with strict / burst-wait switches on', ()=>{
  const bot_config=JSON.stringify({bp_strict_relevance:true,bp_strict_wait_s:30,rq_burst_wait:true});
  assert.equal(engineAggregationMs({lt_chat_style:'mountaineers',bot_config}), ENGINE_FAST_AGGREGATION_MS);
  assert.equal(engineAggregationMs({lt_chat_style:'',bot_config}), 30000);
  assert.equal(engineAggregationMs({lt_chat_style:''}), 5000);
});
