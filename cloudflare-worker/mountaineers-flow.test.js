// Mountaineers chat style (Travel Settings → 🧭 Chat Style): a friendly person in Malayalam — one
// WhatsApp message per reply (exactly what the CRM shows), the prompt's own greeting, one question at a
// time, itinerary at the end. Pure helpers, then the worker handler end to end on an in-memory D1 with
// the AI, NocoDB packages and Chatwoot stubbed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineHandleMountaineers, ltTravelSettingsNormalize } from './worker.js';
import { mtnLooksLikeItinerary, mtnItinAlreadySent, mtnChildFares, mtnKidsAgeAsk, mtnKidFares, mtnIsStyle, mtnStart, mtnMissing, mtnCleanReply, mtnMatchPackage, mtnMediaItems, mtnReadPlain, mtnApply, mtnQualAnswers,
  mtnBuildAiPrompt, mtnParseAiReply, mtnFallbackGreeting, mtnDoneText, mtnAskNext, mtnWantsMedia, mtnWantsHuman, mtnIsRestart, mtnPackageKnowledge, MTN_HANDOVER_TEXT,
  mtnNormalizeItineraries, mtnItineraryFor, mtnIsMalayalam, mtnTranslatePrompt, MTN_ITIN_MAX,
  mtnNightsSaid, mtnClearPackage, mtnMergePackages, mtnFindPackage, mtnHandoverParts, mtnPackageRate, mtnTeamName, MTN_WA_MAX, MTN_UPGRADES, mtnSummaryNotes,
  mtnNormalizeKmc, mtnKmcPackage, mtnKmcEditable, MTN_HANDOVER_TEXT_DEFAULTS,
  mtnWantsItinerary, mtnCleanAnswer, mtnTurnMessages, mtnSplitWa, MTN_ANSWER_MAX,
  mtnRecordAsk, mtnSkipUnanswered, mtnAskedEnough, mtnReturning, mtnReturningLine, MTN_RETURN_DAYS,
  mtnDetectLang, mtnLangRequest, mtnChatLang, mtnHandoverExpired, MTN_HANDOVER_TEXT_EN, mtnDocItems, mtnWantsDoc } from './mountaineers-flow.js';
import { MTN_KMC_PACKAGES, MTN_KMC_RULES } from './mountaineers-kb.js';

const PKGS=[
  {Id:1,name:'Manali Snow Trip',destination:'Manali',nights:4,price:14999,currency:'INR',image_url:'https://img.test/m1.jpg',image_url_2:'https://img.test/m2.jpg',video_url:'https://img.test/m.mp4',
    itinerary:'Day 1: Arrive Manali\nDay 2: Solang valley'},
  {Id:2,name:'Spiti Valley Expedition',destination:'Spiti',nights:7,price:24999,currency:'INR',pdf_url:'https://img.test/spiti.pdf'},
  {Id:3,name:'Kedarkantha Winter Trek',destination:'Uttarakhand',nights:5,image_url:'https://img.test/k.jpg'},
];
const ML=/[\u0D00-\u0D7F]/;
// The agency's own "Kashmir" package (📦 Packages), the same trip as the built-in Kashmir Group Tour.
const KASHMIR_DUP=[{Id:41,name:'Kashmir',destination:'Kashmir',nights:10,price:25499,image_url:'https://img.test/kas.jpg',video_url:'https://img.test/kas.mp4'},
  {Id:42,name:'Kerala Backwaters',destination:'Alleppey',nights:2}];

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
    assert.match(p.system, /LANGUAGE — Malayalam \(the default[\s\S]*Short, simple everyday Malayalam[\s\S]*Never write long Malayalam paragraphs[\s\S]*Use this ONE language in every message/);
    assert.match(p.system, /THIS IS THE FIRST REPLY — a new enquiry: start with the greeting written in the agency instructions/);
    assert.match(p.system, /usually ONE relevant, natural question/);
    assert.match(p.system, /BE A TRAVEL CONSULTANT, NOT A QUESTIONNAIRE[\s\S]*never hold an answer back to collect details first[\s\S]*There is no fixed sequence[\s\S]*Never ask for anything the customer already told you[\s\S]*do not repeat it or push/);
    assert.match(p.system, /Never write out a day-wise plan yourself/);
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
  test('no-AI lines: short, one message, one question', ()=>{
    const g=mtnFallbackGreeting('Kerala Mountaineering Club',{name:'Akshay K'});
    assert.equal(g, 'Welcome to Kerala Mountaineering Club, Akshay! 😊\nWhich destination or travel package are you looking for?');
    assert.equal((g.match(/\?/g)||[]).length, 1);
    assert.ok(ML.test(mtnAskNext(mtnStart())));
    const d=mtnDoneText({destination:'Manali',date:'Jan',adults:2,kids:1,name:'Anu'},{withItinerary:true});
    assert.match(d, /Manali · Jan · 2 adults, 1 kid/);
    assert.match(d, /ഐറ്റിനററി താഴെ/);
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
  const sent=[],prompts=[],translations=[];let ai=null,translation=null;
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com')&&String(opts.body||'').includes('Translate this travel itinerary into Malayalam')){translations.push(String(opts.body||''));return Response.json({candidates:[{content:{parts:[{text:translation||''}]}}]});}
    if(u.includes('generativelanguage.googleapis.com')){prompts.push(String(opts.body||''));return Response.json({candidates:[{content:{parts:[{text:typeof ai==='string'?ai:JSON.stringify(ai)}]}}]});}
    if(u.startsWith('https://nc.test/'))return Response.json({list:u.includes('tblItin')?[]:u.includes('tblPkgK')?KASHMIR_DUP:PKGS});
    if(u.startsWith('https://img.test/')&&u.endsWith('.pdf'))return new Response(new Blob([new TextEncoder().encode('%PDF-1.4\n'+'x'.repeat(2000))],{type:'application/pdf'}));
    if(u.startsWith('https://img.test/'))return new Response(new Blob([new Uint8Array(2048)],{type:u.endsWith('.mp4')?'video/mp4':'image/jpeg'}));
    if(u.startsWith('https://cw.test/')){
      const b=opts.body;
      if(b?.get){const f=b.get('attachments[]');sent.push(f?{media:f.type||f.name}:{text:b.get('content')});}
      else if(typeof b==='string'){const j=JSON.parse(b);sent.push(j.labels?{labels:j.labels}:{text:j.content});}
      return new Response('{"id":1}');
    }
    return new Response('{}',{status:404});
  };
  return {sent,prompts,translations,setAi:v=>{ai=v;},setTranslation:v=>{translation=v;},restore:()=>{globalThis.fetch=realFetch;}};
}
const client=(o={})=>({Id:9,industry:'travel',client_name:'Kerala Mountaineering Club',language:'en',lt_chat_style:'mountaineers',
  main_prompt:'Greeting: നമസ്കാരം! കേരള മൗണ്ടനീയറിംഗ് ക്ലബ്ബിലേക്ക് സ്വാഗതം 🏔️',
  ta_table_ids:JSON.stringify({packages:'tblPkg',itineraries:'tblItin'}),chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',...o});

test('worker: prompt greeting, one WhatsApp message per reply (= CRM text), photos only on ask, client itinerary in Malayalam at the end', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({lt_mtn_itineraries:[{name:'Manali Snow Trip',text:'*Day 1 – Arrive Manali*\nDay 2 – Solang valley'}]}),phone='+919800000101',state={convId:'77',stage:'new',lead:{Name:'Akshay'}};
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

    // Last detail in: one wrap-up message, then the client's itinerary (typed in English → sent in
    // Malayalam), then the team. NocoDB's own itinerary for the package is never used.
    h.sent.length=0;
    h.setAi({reply:'4 പേർ, സൂപ്പർ!',adults:4});
    h.setTranslation('*ദിവസം 1 – മണാലിയിൽ എത്തുന്നു*\nദിവസം 2 – സോളാങ് വാലി');
    r=await engineHandleMountaineers(env,c,9,state,phone,'4 per','text');
    assert.equal(r.turn.route, 'human');
    assert.equal(r.turn.intent, 'BOOKING');
    assert.match(r.turn.tripRequest.notes, /Destination: Manali\nTravel date: January\nTravellers: 4 adults\nName: Akshay\nInterest: high/);
    await r.turn.deliver();
    const texts=h.sent.filter(x=>x.text).map(x=>x.text);
    assert.deepEqual(texts, [r.turn.text], 'the final handover is one message, as in the CRM');
    assert.equal(texts[0], [
      'ശരി! നിങ്ങളുടെ എല്ലാ വിവരങ്ങളും ഞങ്ങൾ രേഖപ്പെടുത്തിയിട്ടുണ്ട്.','',
      '🌴 Manali Snow Trip','',
      '📅 Travel Date: January','👥 Adults: 4','',
      '💰 Package Rate: ₹14,999 / ഒരാൾക്ക്','',
      '📋 യാത്രയുടെ വിശദമായ Full Itinerary താഴെ നൽകുന്നു.','',
      '*ദിവസം 1 – മണാലിയിൽ എത്തുന്നു*','ദിവസം 2 – സോളാങ് വാലി','',
      'ഇനിയുള്ള കാര്യങ്ങൾക്കായി KMC ടീം നിങ്ങളെ ബന്ധപ്പെടും.','','നിങ്ങളുടെ താൽപര്യത്തിന് നന്ദി!','','Team KMC'].join('\n'),
      'details, rate, the itinerary in Malayalam inside the same message, sign-off — no advance for an agency package');
    assert.equal(h.translations.length, 1, 'the English itinerary was translated');
    assert.match(h.translations[0], /Day 2 – Solang valley/);
    assert.doesNotMatch(texts.join('\n'), /Arrive Manali|Solang valley/);
    assert.ok(h.sent.at(-1).labels, 'handover label last');

    // With the team now: silent, until the customer says hi again (prompt greeting again).
    const after={...state,stage:'human_handover'};
    assert.equal(await engineHandleMountaineers(env,c,9,after,phone,'ok thanks','text'), null);
    h.setAi({reply:'നമസ്കാരം വീണ്ടും! 😊 ഇത്തവണ എങ്ങോട്ടാണ് പ്ലാൻ?'});
    r=await engineHandleMountaineers(env,c,9,after,phone,'hello','text');
    assert.equal(r.turn.text, 'നമസ്കാരം വീണ്ടും! 😊 ഇത്തവണ എങ്ങോട്ടാണ് പ്ലാൻ?');
    assert.match(h.prompts.at(-1), /RETURNING CUSTOMER: earlier today they chatted with us about Manali Snow Trip \(id 1\)[\s\S]*We had a conversation recently/, 'a package settled today: same package or another?');

    r=await engineHandleMountaineers(env,c,9,state,phone,'can I talk to someone','text');
    assert.equal(r.turn.route, 'human');
    assert.equal(r.turn.intent, 'WANTS_HUMAN');
  }finally{ h.restore(); }
});

test('worker: without the AI a short Malayalam line asks for the next detail, one message each', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test'};
  try{
    const c=client({lt_flyindo_ai:false}),phone='+919800000102',state={convId:'78',stage:'new',lead:{Name:'Anu Mathew'}};
    let r=await engineHandleMountaineers(env,c,9,state,phone,'hey','text');
    assert.match(r.turn.text, /^നമസ്കാരം Anu 😊 Kerala Mountaineering Club-ലേക്ക് സ്വാഗതം!\nഏത് destination \/ package ആണ് നോക്കുന്നത്\?$/, 'language not clear yet ("hey"): Malayalam');
    await r.turn.deliver();
    assert.equal(h.sent.length, 1);
    r=await engineHandleMountaineers(env,c,9,state,phone,'spiti','text');
    assert.match(r.turn.text, /^Travel date ഏതാണ്\?/);
    r=await engineHandleMountaineers(env,c,9,state,phone,'15 june','text');
    assert.equal(r.turn.text, 'എത്ര പേരുണ്ട് trip-ൽ?');
    r=await engineHandleMountaineers(env,c,9,state,phone,'2 adults 1 kid','text');
    assert.equal(r.turn.text, 'കുട്ടിയുടെ പ്രായം എത്രയാണ്? (5 വയസ്സിൽ താഴെ / 5–10 വയസ്സ് / 10 വയസ്സിന് മുകളിൽ)', 'the age groups as options');
    r=await engineHandleMountaineers(env,c,9,state,phone,'6 vayas','text');
    assert.equal(r.turn.route, 'human', 'name already known → straight to the team');
    assert.match(r.turn.text, /🌴 Spiti Valley Expedition\n\n📅 Travel Date: 15 june\n👥 Adults: 2\n🧒 Children: 1 \(6 വയസ്സ്\)\n\n💰 Package Rate: ₹24,999/);
    assert.match(r.turn.tripRequest.notes, /Children's ages: 6/);
    assert.equal(h.prompts.length, 0);
  }finally{ h.restore(); }
});

describe('KMC package knowledge', ()=>{
  const KMC=MTN_KMC_PACKAGES;
  test('both packages carry the knowledge-base facts', ()=>{
    const [k,kad]=KMC;
    for(const f of ['Double ₹26,499','Triple ₹25,499','Quad ₹25,499','March: 12, 14, 18, 23, 28','May: 07, 16, 25','Double ₹22,099','Triple / Quad ₹17,099',
      '₹800','₹19,600','Triple ₹23,999','Double ₹24,999','advance ₹2,000','14 included','₹1,050','Real Good Homestay','non-refundable'])
      assert.ok(k.mtn_kb.includes(f), `Kashmir: ${f}`);
    for(const f of ['₹29,999','11 March · 29 March · 02 April','17 included','1–5 years: free','₹27,999','Malayalam-speaking Tour Coordinator','Do NOT invent different Double / Triple prices'])
      assert.ok(kad.mtn_kb.includes(f), `Kashmir – Agra – Delhi: ${f}`);
    for(const p of KMC){
      assert.equal(p.mtn_itinerary, undefined, `${p.Id}: no built-in itinerary`);
      assert.doesNotMatch(p.mtn_kb, /ITINERARY \(summary\)/);
    }
    assert.match(MTN_KMC_RULES, /Never assume an enquiry is for the Kashmir Group Tour/);
    assert.match(MTN_KMC_RULES, /one-way train fare included in the package is deducted/);
    assert.match(MTN_KMC_RULES, /NEVER quote a revised package price, a flight fare or a train-fare deduction amount/);
    for(const p of KMC) assert.doesNotMatch(p.mtn_kb, /One-way flight requests → hand over/);
  });
  test('the prompt gets the chosen package only, both before one is chosen; Malayalam rule wins', ()=>{
    const both=mtnPackageKnowledge(mtnStart(),KMC,{rules:MTN_KMC_RULES});
    assert.match(both, /PACKAGE kmc_kashmir/); assert.match(both, /PACKAGE kmc_kad/);
    const st=mtnApply(mtnStart(),{pkgId:'kmc_kad'},{packages:KMC}).state;
    const one=mtnPackageKnowledge(st,KMC,{rules:MTN_KMC_RULES});
    assert.doesNotMatch(one, /PACKAGE kmc_kashmir/); assert.match(one, /PACKAGE kmc_kad/);
    const own=mtnPackageKnowledge(mtnStart(),PKGS);
    assert.match(own, /^PACKAGE CATALOGUE/); assert.doesNotMatch(own, /PACKAGE kmc_/, 'agency packages: their own entries only');
    const p=mtnBuildAiPrompt(st,{text:'price?',packages:KMC,packageKnowledge:one});
    assert.match(p.system, /PACKAGE KNOWLEDGE/);
    assert.match(p.system, /This rule overrides any language rule written there/);
    assert.match(p.system, /Room-sharing options for this package: Double, Triple/);
    assert.match(p.system, /Leave it \(and destination\) empty only when it is really open/);
  });
  test('matching tells the two Kashmir packages apart', ()=>{
    assert.equal(mtnMatchPackage(KMC,'kashmir agra delhi')?.Id, 'kmc_kad');
    assert.equal(mtnMatchPackage(KMC,'kashmir agra')?.Id, 'kmc_kad');
    assert.equal(mtnMatchPackage(KMC,'kashmir')?.Id, 'kmc_kashmir');
  });
  test('details: children\'s ages, boarding (Kerala route only), room sharing', ()=>{
    let s=mtnApply(mtnStart(),{pkgId:'kmc_kashmir',date:'18 March',adults:2,kids:1},{packages:KMC}).state;
    assert.deepEqual(mtnMissing(s,{knownName:'Akshay'}), ['kids_ages','boarding','sharing']);
    assert.equal(mtnAskNext({...s,kidsAges:'7'},{knownName:'Akshay'}), 'Kerala-യിൽ ഏത് railway station-ൽ നിന്നാണ് കയറുന്നത്?');
    assert.equal(mtnAskNext({...s,kidsAges:'7',boarding:'Thrissur'},{knownName:'Akshay'}), 'Room sharing ഏതാണ് വേണ്ടത് — Double / Triple / Quad?');
    s=mtnApply(s,{route:'delhi',kidsAges:'7',sharing:'Triple'},{packages:KMC}).state;
    assert.deepEqual(mtnMissing(s,{knownName:'Akshay'}), [], 'no Kerala boarding station on a Delhi-to-Delhi trip');
    const q=mtnQualAnswers(s);
    assert.equal(q.route, 'Delhi-to-Delhi'); assert.equal(q.children_ages, '7'); assert.equal(q.room_sharing, 'Triple');
    assert.deepEqual(mtnMissing(mtnApply(mtnStart(),{destination:'Manali',date:'Jan',adults:2},{packages:PKGS}).state,{knownName:'A'}), [], 'agency packages: no boarding / sharing questions');
    const a=mtnParseAiReply('{"reply":"ok","kids_ages":"4, 8","route":"Srinagar","boarding_station":"Shoranur","room_sharing":"Quad","handover":true}');
    assert.deepEqual([a.kidsAges,a.route,a.boarding,a.sharing,a.handover], ['4, 8','srinagar','Shoranur','Quad',true]);
  });
});

const KMC_ITIN_ML='*ദിവസം 1 – കേരളത്തിൽ നിന്ന് യാത്ര*\nട്രെയിനിൽ ഡൽഹിയിലേക്ക്.\n*ദിവസം 7 – ഗുൽമർഗ്*\nഗൊണ്ടോള റൈഡ്.';
test('worker: KMC knowledge in the prompt, details through the chat, the client\'s Malayalam itinerary at the end', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}',lt_mtn_itineraries:[{key:'kmc_kashmir',title:'കാശ്മീർ ഗ്രൂപ്പ് ടൂർ',text:KMC_ITIN_ML}]}),phone='+919800000201',state={convId:'90',stage:'new',lead:{Name:'Akshay'}};
    h.setAi({reply:'നമസ്കാരം Akshay! 🏔️ ഏത് പാക്കേജിനെക്കുറിച്ചാണ് അറിയേണ്ടത്?'});
    await engineHandleMountaineers(env,c,9,state,phone,'hi','text');
    assert.match(h.prompts[0], /PACKAGE kmc_kashmir/);
    assert.match(h.prompts[0], /PACKAGE kmc_kad/);

    // "Kashmir" alone: the AI asks which package — the plain reading must not pick one.
    h.setAi({reply:'കാശ്മീരിന് രണ്ട് പാക്കേജ് ഉണ്ട്. ഏതാണ് നോക്കുന്നത്?'});
    let r=await engineHandleMountaineers(env,c,9,state,phone,'kashmir trip details ariyanam','text');
    assert.equal(r.turn.qualAnswers.destination, undefined);

    h.setAi({reply:'മാർച്ചിൽ 12, 14, 18, 23, 28 തീയതികളുണ്ട്. ഏത് ഡേറ്റാണ് സൗകര്യം?',package_id:'kmc_kashmir',destination:'Kashmir'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'adyathe package, march','text');
    assert.equal(r.turn.qualAnswers.destination, 'Kashmir');
    h.setAi({reply:'ഓക്കെ, എത്ര പേരാണ്?',date:'18 March'});
    await engineHandleMountaineers(env,c,9,state,phone,'18','text');
    assert.doesNotMatch(h.prompts.at(-1), /PACKAGE kmc_kad/, 'only the chosen package now');
    assert.match(h.prompts.at(-1), /CLIENT ITINERARY[\s\S]*ദിവസം 7 – ഗുൽമർഗ്/, 'the AI answers day-wise questions from the client itinerary');
    h.setAi({reply:'കുട്ടിയുടെ പ്രായം എത്രയാണ്?',adults:2,kids:1});
    await engineHandleMountaineers(env,c,9,state,phone,'2 per, oru kutti','text');
    h.setAi({reply:'കേരളത്തിലെ ഏത് സ്റ്റേഷനിൽ നിന്നാണ് കയറുന്നത്?',kids_ages:'7'});
    await engineHandleMountaineers(env,c,9,state,phone,'7 vayas','text');
    h.setAi({reply:'റൂം ഷെയറിംഗ് ഏതാണ് വേണ്ടത്?',boarding_station:'Thrissur'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'thrissur','text');
    assert.notEqual(r.turn.route, 'human');
    h.sent.length=0;
    // The itinerary asked with the last detail: inside the final message, not sent twice.
    h.setAi({reply:'Triple sharing ok 👍',room_sharing:'Triple',itinerary:true});
    r=await engineHandleMountaineers(env,c,9,state,phone,'triple, itinerary koode ayakkamo','text');
    assert.equal(r.turn.route, 'human');
    assert.match(r.turn.tripRequest.notes, /Children's ages: 7\nBoarding station: Thrissur\nRoom sharing: Triple/);
    await r.turn.deliver();
    const texts=h.sent.filter(x=>x.text).map(x=>x.text);
    assert.equal(texts.length, 1);
    assert.equal(texts[0], [
      'ശരി! നിങ്ങളുടെ എല്ലാ വിവരങ്ങളും ഞങ്ങൾ രേഖപ്പെടുത്തിയിട്ടുണ്ട്.','',
      '🌴 Kashmir Group Tour 2027','',
      '📍 Departure: Thrissur','📅 Travel Date: 18 March','👥 Adults: 2','🧒 Children: 1 (7 വയസ്സ്)','🎫 Child fare: 7 വയസ്സ് – ₹19,600 – ₹24,999','🛏️ Room Preference: Triple Sharing','',
      '💰 Package Rate: ₹25,499 / ഒരാൾക്ക്','','💳 Booking Advance: ₹2,000','',
      '📋 യാത്രയുടെ വിശദമായ Full Itinerary താഴെ നൽകുന്നു.','',
      `*കാശ്മീർ ഗ്രൂപ്പ് ടൂർ*\n\n${KMC_ITIN_ML}`,'',
      'ഇനിയുള്ള കാര്യങ്ങൾക്കായി KMC ടീം നിങ്ങളെ ബന്ധപ്പെടും.','','നിങ്ങളുടെ താൽപര്യത്തിന് നന്ദി!','','Team KMC'].join('\n'),
      'KMC\'s format: the client\'s title and itinerary exactly as typed (already Malayalam), inside the message');
    assert.equal(h.translations.length, 0, 'nothing to translate');
    assert.ok(h.sent.at(-1).labels);
  }finally{ h.restore(); }
});

test('worker: no client itinerary → none is sent (no built-in or NocoDB one); no Malayalam translation → none either', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  const finish=async(c,phone)=>{
    const state={convId:'95',stage:'new',lead:{Name:'Akshay'}};
    h.setAi({reply:'സൂപ്പർ!',package_id:'1',destination:'Manali',date:'January',adults:2});
    const r=await engineHandleMountaineers(env,c,9,state,phone,'manali jan 2 per','text');
    assert.equal(r.turn.route, 'human');
    h.sent.length=0; await r.turn.deliver();
    return {r,texts:h.sent.filter(x=>x.text).map(x=>x.text)};
  };
  try{
    let {r,texts}=await finish(client(),'+919800000301');
    assert.equal(texts.length, 1, 'only the handover — Manali\'s NocoDB itinerary is not used');
    assert.doesNotMatch(r.turn.text, /Itinerary|Day 1/, 'and it does not promise one');
    assert.match(r.turn.text, /Team KMC$/);
    assert.ok(h.sent.at(-1).labels);

    // An English itinerary the AI could not turn into Malayalam is not sent in English.
    h.setTranslation('Day 1 – Arrive Manali');
    ({r,texts}=await finish(client({lt_mtn_itineraries:[{name:'manali snow trip',text:'Day 1 – Arrive Manali (v2)'}]}),'+919800000302'));
    assert.equal(h.translations.length, 1);
    assert.equal(texts.length, 1);
    assert.doesNotMatch(texts.join('\n'), /Arrive Manali/);

    // Saved in Travel Settings (no value on the client row) → read from there.
    const {ltTravelSettingsSave}=await import('./worker.js');
    await ltTravelSettingsSave(env,9,{lt_mtn_itineraries:[{name:'Manali Snow Trip',text:'ദിവസം 1 – മണാലി'}]});
    ({texts}=await finish(client(),'+919800000303'));
    assert.equal(texts.length, 1);
    assert.match(texts[0], /Full Itinerary താഴെ നൽകുന്നു\.\n\nദിവസം 1 – മണാലി\n\nഇനിയുള്ള/);
  }finally{ h.restore(); }
});

test('worker: the package PDF only when the customer asks for it — and for an itinerary when there is no itinerary text', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client(),phone='+919800000701',state={convId:'110',stage:'new',lead:{Name:'Akshay'}};
    assert.deepEqual(mtnDocItems(PKGS[1]), [{kind:'pdf',url:'https://img.test/spiti.pdf',filename:'Spiti Valley Expedition.pdf'}]);
    assert.deepEqual(mtnDocItems(PKGS[0]), []);
    for(const t of ['pdf ayakkamo','brochure undo','send the document','ബ്രോഷർ']) assert.ok(mtnWantsDoc(t), t);
    for(const t of ['spiti','price ethra','2 per']) assert.ok(!mtnWantsDoc(t), t);
    h.setAi({reply:'നമസ്കാരം!'});
    await engineHandleMountaineers(env,c,9,state,phone,'hi','text');
    h.sent.length=0;
    h.setAi({answer:'Spiti 7N/8D ₹24,999 മുതൽ.',reply:'Travel date ഏതാണ്?',package_id:'2',destination:'Spiti'});
    let r=await engineHandleMountaineers(env,c,9,state,phone,'spiti trip price','text');
    await r.turn.deliver();
    assert.ok(!h.sent.some(x=>x.media), 'not asked: no PDF');
    h.sent.length=0;
    h.setAi({answer:'ഇതാ PDF 👇',reply:'Travel date ഏതാണ്?'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'pdf ayakkamo','text');
    await r.turn.deliver();
    assert.deepEqual(h.sent.map(x=>x.text||x.media), ['ഇതാ PDF 👇','application/pdf','Travel date ഏതാണ്?'], 'answer, the PDF, then the question');
    h.sent.length=0;
    h.setAi({answer:'Day-wise plan team share ചെയ്യും.',reply:'Travel date ഏതാണ്?',itinerary:true});
    r=await engineHandleMountaineers(env,c,9,state,phone,'itinerary venam','text');
    await r.turn.deliver();
    assert.deepEqual(h.sent.map(x=>x.text||x.media), ['application/pdf','Travel date ഏതാണ്?'], 'no itinerary text: the PDF is the answer');
  }finally{ h.restore(); }
});

describe('client itineraries', ()=>{
  test('normalize: built-in keys, agency packages by name; empty, duplicate and junk rows dropped; capped', ()=>{
    assert.deepEqual(mtnNormalizeItineraries(null), []);
    assert.deepEqual(mtnNormalizeItineraries([
      {key:'kmc_kashmir',name:'x',text:'  ദിവസം 1  '},{key:'kmc_kashmir',text:'again'},{name:'Ladakh',text:''},{text:'no package'},'junk',
      {name:' Ladakh Bike ',text:'Day 1'},{name:'ladakh bike',text:'dup'},
    ]).map(x=>[x.key,x.name,x.text]), [['kmc_kashmir','x','ദിവസം 1'],['','Ladakh Bike','Day 1']]);
    assert.equal(mtnNormalizeItineraries([{key:'kmc_kad',title:'  കാശ്മീർ –  ആഗ്ര ',text:'t'}])[0].title, 'കാശ്മീർ – ആഗ്ര');
    const many=Array.from({length:MTN_ITIN_MAX+5},(_,i)=>({name:`P${i}`,text:'t'}));
    assert.equal(mtnNormalizeItineraries(many).length, MTN_ITIN_MAX);
    assert.deepEqual(ltTravelSettingsNormalize({}).lt_mtn_itineraries, []);
  });
  test('the right package gets its itinerary', ()=>{
    const its=mtnNormalizeItineraries([{key:'kmc_kad',text:'KAD'},{name:'Manali Snow Trip',text:'MANALI'}]);
    assert.equal(mtnItineraryFor(MTN_KMC_PACKAGES[1],its), 'KAD');
    assert.equal(mtnItineraryFor(MTN_KMC_PACKAGES[0],its), '');
    assert.equal(mtnItineraryFor(PKGS[0],its), 'MANALI');
    assert.equal(mtnItineraryFor({Id:7,name:'manali  snow trip'},its), 'MANALI');
    assert.equal(mtnItineraryFor(PKGS[1],its), '');
  });
  test('the title (changed in the CRM) goes in bold on top; none when empty or already the first line', ()=>{
    const its=mtnNormalizeItineraries([{key:'kmc_kashmir',title:'കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027',text:'ദിവസം 1 – യാത്ര'},
      {key:'kmc_kad',title:'',text:'ദിവസം 1'},{name:'Manali Snow Trip',title:'Manali Snow Trip',text:'*Manali Snow Trip*\nDay 1'}]);
    assert.equal(mtnItineraryFor(MTN_KMC_PACKAGES[0],its), '*കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027*\n\nദിവസം 1 – യാത്ര');
    assert.equal(mtnItineraryFor(MTN_KMC_PACKAGES[1],its), 'ദിവസം 1');
    assert.equal(mtnItineraryFor(PKGS[0],its), '*Manali Snow Trip*\nDay 1');
  });
  test('Malayalam check and the translation prompt', ()=>{
    assert.equal(mtnIsMalayalam('ദിവസം 1 – Srinagar, Gulmarg ഗൊണ്ടോള'), true);
    assert.equal(mtnIsMalayalam('Day 1 – Arrive Manali'), false);
    assert.equal(mtnIsMalayalam(''), false);
    const p=mtnTranslatePrompt('Day 1 – ₹25,499');
    assert.match(p.system, /Malayalam/); assert.match(p.system, /Keep every fact exactly/);
    assert.equal(p.user, 'Day 1 – ₹25,499');
  });
});

test('worker: one-way flight → KMC\'s policy explained, details still collected, no revised price quoted; a refund dispute and "talk to someone" hand over; knowledge can be switched off', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}'}),phone='+919800000202',state={convId:'91',stage:'new',lead:{Name:'Akshay'}};
    const POLICY='ഒരു വശത്തേക്ക് ഫ്ലൈറ്റിൽ യാത്ര ചെയ്യാൻ KMC ടിക്കറ്റ് അറേഞ്ച് ചെയ്യും; ആ വശത്തെ ട്രെയിൻ ചാർജ് കുറച്ച്, അധികമുള്ള ഫ്ലൈറ്റ് ചാർജ് മാത്രം നൽകിയാൽ മതി. ഫൈനൽ തുക KMC അറിയിക്കും.\nഏത് ഡേറ്റാണ് നോക്കുന്നത്?';
    h.setAi({reply:POLICY,package_id:'kmc_kashmir',one_way_flight:'Srinagar → Kerala'});
    let r=await engineHandleMountaineers(env,c,9,state,phone,'kashmir trip, srinagar ninnu kerala flight il varan pattumo','text');
    assert.notEqual(r.turn.route, 'human', 'a one-way flight is no longer a handover');
    assert.equal(r.turn.text, POLICY);
    assert.equal(r.turn.qualAnswers.one_way_flight, 'Srinagar → Kerala');
    assert.match(h.prompts.at(-1), /ONE-WAY FLIGHT \(KMC policy, both packages\)/);
    assert.match(h.prompts.at(-1), /NEVER quote a revised package price/);
    assert.doesNotMatch(h.prompts.at(-1), /handover\) for: a one-way flight/);
    for(const [ai,msg] of [[{reply:'എത്ര പേരാണ്?',date:'18 March'},'18 march'],[{reply:'ഏത് സ്റ്റേഷനിൽ നിന്നാണ്?',adults:2},'2 per'],
      [{reply:'റൂം ഷെയറിംഗ്?',boarding_station:'Kozhikode'},'kozhikode']]){h.setAi(ai);await engineHandleMountaineers(env,c,9,state,phone,msg,'text');}
    h.sent.length=0;
    h.setAi({reply:'ok 👍',room_sharing:'Double'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'double','text');
    assert.equal(r.turn.route, 'human');
    assert.match(r.turn.tripRequest.notes, /One-way flight: Srinagar → Kerala \(KMC to check the flight fare and train-fare deduction/);
    assert.match(r.turn.text, /🛏️ Room Preference: Double Sharing\n✈️ One-way Flight: Srinagar → Kerala\n\n💰 Package Rate: ഫ്ലൈറ്റ് നിരക്കും ട്രെയിൻ ചാർജ് കുറവും പരിശോധിച്ച ശേഷം ഫൈനൽ തുക അറിയിക്കും\n\n💳 Booking Advance: ₹2,000/);
    assert.doesNotMatch(r.turn.text, /₹26,499/, 'no package price quoted before the flight fare is checked');
    await r.turn.deliver();
    assert.ok(h.sent.at(-1).labels);

    h.setAi({reply:'റീഫണ്ടിനെക്കുറിച്ച് KMC മാനേജ്മെന്റ് നിങ്ങളെ ബന്ധപ്പെടും.',handover:true});
    r=await engineHandleMountaineers(env,c,9,{convId:'92',stage:'new',lead:{Name:'Anu'}},'+919800000205','advance thirichu venam','text');
    assert.equal(r.turn.route, 'human');

    r=await engineHandleMountaineers(env,c,9,{...state},'+919800000203','can I talk to someone','text');
    assert.equal(r.turn.route, 'human'); assert.equal(r.turn.text, 'Sure 👍 Our team will contact you shortly 🙏', 'asked in English: answered in English');
    r=await engineHandleMountaineers(env,c,9,{...state},'+919800000206','onnu vilikkamo','text');
    assert.equal(r.turn.text, MTN_HANDOVER_TEXT, 'asked in Manglish: Malayalam');

    h.setAi({reply:'നമസ്കാരം!'});
    await engineHandleMountaineers(env,{...c,lt_mtn_builtin_kb:false},9,state,'+919800000204','hi','text');
    assert.doesNotMatch(h.prompts.at(-1), /kmc_kashmir/);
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

// ── Package Catalogue: read live on every reply; the last copy only when the read fails or is slow ──
import {mtnPackagesFast,mtnClearPackageCache} from './worker.js';
test('packages: an edit is in the very next reply; the last copy only when NocoDB fails or is slow', async()=>{
  mtnClearPackageCache();
  const c={lt_packages_table:'tbl'};let price=100;
  const read=async(e,cl,id,kind)=>kind==='packages'?[{Id:1,name:'Kashmir',sell_price:price}]:[];
  assert.equal((await mtnPackagesFast({},c,9,{read}))[0].sell_price, 100);
  price=120;
  assert.equal((await mtnPackagesFast({},c,9,{read}))[0].sell_price, 120, 'no stale copy');
  assert.equal((await mtnPackagesFast({},c,9,{read:async()=>{throw new Error('down');}}))[0].sell_price, 120);
  const t=Date.now();
  assert.equal((await mtnPackagesFast({},c,9,{read:()=>new Promise(r=>setTimeout(()=>r([]),6000))}))[0].sell_price, 120);
  assert.ok(Date.now()-t<5000,'does not wait for the slow read');
  assert.deepEqual(await mtnPackagesFast({},c,9,{read:async()=>[]}), [], 'every package deleted: none offered');
  mtnClearPackageCache();
});

import {mtnCatalogueCard,mtnCatalogueItinerary,mtnCatalogueChildRates,mtnWithItineraries,mtnWantsDetails,mtnPackageKnowledge as mtnKnow} from './mountaineers-flow.js';
describe('Package Catalogue answers', ()=>{
  const P={Id:7,name:'Manali Snow Trek',destination:'Manali',nights:5,pax_min:2,pax_max:14,currency:'INR',base_price:15000,sell_price:18999.5,child_price:14250,child_age:'5-11',child_nobed_price:9999,infant_price:0,
    inclusions:'["Tent stay","Guide, permits & meals"]',exclusions:'["Flights"]',notes:'Carry an ID proof.'};
  test('the card gives every field that is filled in, exactly', ()=>{
    const t=mtnCatalogueCard(P,'en');
    for(const x of ['*Manali Snow Trek*','Manali','5 Nights / 6 Days','2–14','INR 18,999.5 per person','Child (with bed) (5-11 years): INR 14,250','Child (no bed) (5-11 years): INR 9,999','• Tent stay','• Guide, permits & meals','• Flights','Carry an ID proof.']) assert.ok(t.includes(x), x);
    assert.doesNotMatch(t, /Infant|15,000|Booking|Type/, 'empty fields and the cost price are left out');
    assert.match(mtnCatalogueCard(P,'ml'), /INR 14,250/);
    assert.doesNotMatch(mtnCatalogueCard({Id:8,name:'Goa',pax_min:1,pax_max:99}), /rate|Group|Duration/i);
  });
  test('the AI gets the whole entry, for the built-in trip it was merged into as well', ()=>{
    const merged=mtnMergePackages(MTN_KMC_PACKAGES,[{...P,Id:41,name:'Kashmir',destination:'Kashmir',nights:10}]);
    const k=mtnKnow({pkgId:'kmc_kashmir'},merged);
    assert.match(k, /PACKAGE CATALOGUE[\s\S]*INR 18,999\.5 per person[\s\S]*INR 14,250[\s\S]*Tent stay/);
    assert.match(mtnBuildAiPrompt(mtnStart(),{text:'hi',packages:[P]}).system, /from INR 18999\.5/);
    assert.match(mtnKidsAgeAsk({lang:'en',kids:1},merged[0]), /Child \(with bed\) \(5-11 years\) – INR 14,250/);
    assert.equal(mtnCatalogueChildRates(P).length, 2);
  });
  test('the day-wise plan: from the itinerary built for the package, or typed in its notes', ()=>{
    const [p]=mtnWithItineraries([P],[{title:'Manali Snow Trek',days:JSON.stringify([{day_no:1,title:'Arrival',description:'Reach by 6 AM',items:[{type:'activity',description:'Solang Valley'}]}])}]);
    assert.match(mtnCatalogueItinerary(p), /\*Day 1 – Arrival\*\nReach by 6 AM\n• Solang Valley/);
    assert.equal(mtnCatalogueItinerary(P), '');
    assert.match(mtnCatalogueItinerary({...P,notes:'Day 1: Reach Manali\nDay 2: Trek'}), /Day 2: Trek/);
  });
  test('asking for details as a whole', ()=>{
    for(const x of ['package details please','full details','details venam','what is included?','inclusions']) assert.ok(mtnWantsDetails(x), x);
    for(const x of ['hi','kashmir 11 days','how much for 2']) assert.ok(!mtnWantsDetails(x), x);
  });
});

// ── Understanding like a person: the same trip offered once, "11 days", short answers ──
describe('reading the customer like a person', ()=>{
  test('trip length said', ()=>{
    assert.equal(mtnNightsSaid('kashmir tour package 11 days'), 10);
    assert.equal(mtnNightsSaid('10 nights'), 10);
    assert.equal(mtnNightsSaid('10N/11D'), 10);
    assert.equal(mtnNightsSaid('12 ദിവസം'), 11);
    assert.equal(mtnNightsSaid('kashmir'), 0);
  });
  test('the clear package: trip length or extra places settle it; a bare "kashmir" stays open', ()=>{
    const K=MTN_KMC_PACKAGES;
    assert.equal(mtnClearPackage(K,'kashmir tour package 11 days')?.Id, 'kmc_kashmir');
    assert.equal(mtnClearPackage(K,'kashmir 12 days')?.Id, 'kmc_kad');
    assert.equal(mtnClearPackage(K,'kashmir agra delhi')?.Id, 'kmc_kad');
    assert.equal(mtnClearPackage(K,'kashmir'), null);
    assert.equal(mtnClearPackage(K,'hello'), null);
    assert.equal(mtnClearPackage(PKGS,'manali'), PKGS[0]);
  });
  test('an agency package that repeats a built-in trip is merged into it (its photos too); others stay', ()=>{
    const all=mtnMergePackages(MTN_KMC_PACKAGES,KASHMIR_DUP);
    assert.deepEqual(all.map(p=>p.Id), ['kmc_kashmir','kmc_kad',42]);
    assert.equal(all[0].image_url, 'https://img.test/kas.jpg');
    assert.equal(all[0].video_url, 'https://img.test/kas.mp4');
    assert.equal(MTN_KMC_PACKAGES[0].image_url, undefined, 'the built-in list itself is untouched');
    assert.equal(mtnFindPackage(all,'41')?.Id, 'kmc_kashmir', 'a chat already on the agency package finds it');
    assert.deepEqual(mtnMergePackages(MTN_KMC_PACKAGES,[{Id:43,name:'Kashmir Honeymoon',destination:'Kashmir',nights:5}]).map(p=>p.Id),
      ['kmc_kashmir','kmc_kad',43], 'a different Kashmir trip stays its own package');
    assert.deepEqual(mtnMergePackages(MTN_KMC_PACKAGES,[{Id:44,name:'Kashmir',destination:'Kashmir'}]).map(p=>p.Id),
      ['kmc_kashmir','kmc_kad'], 'no length given: the plain Kashmir trip');
  });
  test('the prompt tells the AI to read like a person and not to ask twice', ()=>{
    const p=mtnBuildAiPrompt({...mtnStart(),pkgAsks:1},{text:'kashmir',packages:MTN_KMC_PACKAGES});
    assert.match(p.system, /UNDERSTAND LIKE A PERSON/);
    assert.match(p.system, /Never ask the same question twice/);
    assert.match(p.system, /already asked which package once — do not ask again/);
    assert.doesNotMatch(mtnBuildAiPrompt(mtnStart(),{text:'hi'}).system, /already asked which package/);
    assert.match(MTN_KMC_RULES, /Ask this once only/);
  });
});

test('worker: the chat from the screenshot — one Kashmir trip offered, "11 days" and a repeated "kashmir" are understood', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:JSON.stringify({packages:'tblPkgK'})});
    // "kashmir tour package 11 days": the AI still asks which one — the message settles it.
    let state={convId:'96',stage:'new',lead:{Name:'Akshay'}};
    h.setAi({reply:'നമസ്കാരം Akshay! ഏത് പാക്കേജാണ് വേണ്ടത്?'});
    await engineHandleMountaineers(env,c,9,state,'+919800000401','hi','text');
    assert.doesNotMatch(h.prompts[0], /- id 41:/, 'the agency "Kashmir" is not offered as a second trip');
    assert.match(h.prompts[0], /- id kmc_kashmir: Kashmir Group Tour 2027 \(Kashmir\), 10N\/11D, from INR 25499, has photos\/video/);
    assert.match(h.prompts[0], /- id 42: Kerala Backwaters/);
    h.setAi({reply:'11 ദിവസത്തെ കാശ്മീർ പാക്കേജുകൾ രണ്ടെണ്ണമുണ്ട്. ഇതിൽ ഏതാണ് വേണ്ടത്?'});
    let r=await engineHandleMountaineers(env,c,9,state,'+919800000401','kashmir tour package 11 days','text');
    assert.equal(r.turn.qualAnswers.destination, 'Kashmir');
    assert.equal(r.turn.text, `ശരി, Kashmir Group Tour 2027 👍\n${mtnAskNext({...mtnStart(),pkgId:'kmc_kashmir',destination:'Kashmir'},{knownName:'Akshay'})}`, 'travel words alone do not set the language');
    assert.doesNotMatch(r.turn.text, /ഏതാണ് വേണ്ടത്/);
    // Photos asked now come from the merged agency package.
    h.sent.length=0;
    h.setAi({reply:'ഇതാ ഫോട്ടോസ് 📸 ഏത് മാസമാണ് പ്ലാൻ?',send_media:true});
    r=await engineHandleMountaineers(env,c,9,state,'+919800000401','photos undo','text');
    await r.turn.deliver();
    assert.deepEqual(h.sent.filter(x=>x.media).map(x=>x.media), ['image/jpeg','video/mp4']);

    // "kashmir" → asked once; "kashmir" again → taken, no third question.
    state={convId:'97',stage:'new',lead:{Name:'Anu'}};
    h.setAi({reply:'നമസ്കാരം!'});
    await engineHandleMountaineers(env,c,9,state,'+919800000402','hi','text');
    h.setAi({reply:'കാശ്മീരിന് രണ്ട് പാക്കേജ് ഉണ്ട്: Kashmir Group Tour 2027, Kashmir – Agra – Delhi. ഏതാണ് നോക്കുന്നത്?'});
    r=await engineHandleMountaineers(env,c,9,state,'+919800000402','kashmir','text');
    assert.equal(r.turn.qualAnswers.destination, undefined, 'a first bare "kashmir" is asked about');
    h.setAi({reply:'ക്ഷമിക്കണം, കാശ്മീർ ഗ്രൂപ്പ് ടൂർ ആണോ അതോ കാശ്മീർ–ആഗ്ര–ഡൽഹി ആണോ?'});
    r=await engineHandleMountaineers(env,c,9,state,'+919800000402','kashmir','text');
    assert.match(h.prompts.at(-1), /already asked which package once — do not ask again/);
    assert.equal(r.turn.qualAnswers.destination, 'Kashmir');
    assert.match(r.turn.text, /^ശരി, Kashmir Group Tour 2027 👍\n/);
    assert.doesNotMatch(r.turn.text, /ക്ഷമിക്കണം|ആണോ അതോ/);
  }finally{ h.restore(); }
});

describe('answer first, then the next question', ()=>{
  test('itinerary asks are recognised (English, Manglish, Malayalam, typos)', ()=>{
    for(const t of ['Itinerary','itinerary venam','itinary ayakkamo','itenary','Iteneray pls','day wise plan','full plan undo','ഇറ്റിനററി','ദിവസവാര പ്ലാൻ'])
      assert.ok(mtnWantsItinerary(t), t);
    for(const t of ['kozhikode','price ethra','18 march','ok']) assert.ok(!mtnWantsItinerary(t), t);
  });
  test('the answer has no question; the turn is the answer (or the itinerary) then the question', ()=>{
    assert.equal(mtnCleanAnswer('## Fares\n**₹25,499** per person. Which date suits you?'), 'Fares\n₹25,499 per person.');
    assert.ok(mtnCleanAnswer('x '.repeat(2000)).length<=MTN_ANSWER_MAX+1);
    assert.deepEqual(mtnTurnMessages({answer:'A',reply:'Q?'}), ['A','Q?']);
    assert.deepEqual(mtnTurnMessages({itinerary:'IT',answer:'A',reply:'Q?'}), ['IT','Q?'], 'the client itinerary wins over the AI\'s words');
    assert.deepEqual(mtnTurnMessages({reply:'Q?'}), ['Q?']);
    const long=Array.from({length:120},(_,i)=>`ദിവസം ${i} – ${'ക'.repeat(60)}`).join('\n');
    const msgs=mtnTurnMessages({itinerary:long,reply:'Q?'});
    assert.ok(msgs.length>2 && msgs.every(m=>m.length<=MTN_WA_MAX));
    assert.equal(msgs.slice(0,-1).join('\n'), long);
    assert.deepEqual(mtnSplitWa('a\nb',3), ['a\nb']);
  });
  test('the AI\'s answer and reply are read apart; an answer repeated as the reply is kept once', ()=>{
    const a=mtnParseAiReply('{"answer":"മാർച്ചിൽ 12, 14, 18 തീയതികൾ ഉണ്ട്.","reply":"ഏത് തീയതിയാണ് സൗകര്യം?","itinerary":true}');
    assert.equal(a.answer, 'മാർച്ചിൽ 12, 14, 18 തീയതികൾ ഉണ്ട്.');
    assert.equal(a.reply, 'ഏത് തീയതിയാണ് സൗകര്യം?');
    assert.equal(a.itinerary, true);
    assert.equal(mtnParseAiReply('{"answer":"ok 👍","reply":"ok 👍"}').answer, '');
    assert.equal(mtnParseAiReply('{"answer":"Only an answer."}').answer, 'Only an answer.');
    const p=mtnBuildAiPrompt(mtnStart(),{text:'itinerary'}).system;
    assert.match(p, /answer first, then ask, as two WhatsApp messages/);
    assert.match(p, /"answer":"","reply":"one question","asking":"","itinerary":false/);
    assert.doesNotMatch(p, /client\\?'s full itinerary is sent at the end/);
  });
});

test('worker: the chat from the screenshot — "Itinerary" gets the client\'s itinerary, then the next question as a second message', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}',lt_mtn_itineraries:[{key:'kmc_kashmir',title:'കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027',text:KMC_ITIN_ML}]});
    const phone='+919800000501',state={convId:'98',stage:'new',lead:{Name:'Emmachi'}};
    h.setAi({reply:'നമസ്കാരം! ഏത് പാക്കേജാണ് വേണ്ടത്?'});
    await engineHandleMountaineers(env,c,9,state,phone,'hi','text');
    h.setAi({reply:'കേരളത്തിലെ ഏത് സ്റ്റേഷനിൽ നിന്നാണ്?',package_id:'kmc_kashmir',destination:'Kashmir'});
    await engineHandleMountaineers(env,c,9,state,phone,'kashmir group tour','text');
    h.setAi({reply:'കോഴിക്കോട് രേഖപ്പെടുത്തി. മാർച്ചിൽ ഏത് തീയതിയാണ് യാത്ര തുടങ്ങാൻ സൗകര്യം?',boarding_station:'Kozhikode'});
    await engineHandleMountaineers(env,c,9,state,phone,'Kozhikkod 👍','text');
    // "Itinerary": the itinerary itself, then the question — not a promise to send it later.
    h.sent.length=0;
    h.setAi({answer:'Kashmir Group Tour-ന്റെ ദിവസവാര് പ്ലാൻ യാത്ര ഉറപ്പായ ശേഷം അയച്ചുതരും.',reply:'മാർച്ചിൽ ഏത് തീയതിയാണ് യാത്ര തുടങ്ങാൻ സൗകര്യം?',itinerary:true});
    let r=await engineHandleMountaineers(env,c,9,state,phone,'Itinerary','text');
    await r.turn.deliver();
    const texts=h.sent.filter(x=>x.text).map(x=>x.text);
    assert.equal(texts.length, 2, 'two messages');
    assert.match(texts[0], /^\*കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027\*\n\n/);
    assert.ok(texts[0].includes(KMC_ITIN_ML.split('\n')[0]) && /ദിവസം 7 – ഗുൽമർഗ്/.test(texts[0]), 'the client\'s itinerary, word for word');
    assert.doesNotMatch(texts[0], /അയച്ചുതരും/, 'not the AI\'s "will send later"');
    assert.equal(texts[1], 'മാർച്ചിൽ ഏത് തീയതിയാണ് യാത്ര തുടങ്ങാൻ സൗകര്യം?');
    assert.equal(r.turn.text, texts.join('\n\n'), 'the CRM shows both');
    assert.notEqual(r.turn.route, 'human');
    // Anything else asked: the AI's answer, then the question.
    h.sent.length=0;
    h.setAi({answer:'Double sharing-ന് ₹26,499 ആണ് ഒരാൾക്ക്.',reply:'മാർച്ചിൽ ഏത് തീയതിയാണ് സൗകര്യം?'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'rate ethra','text');
    await r.turn.deliver();
    assert.deepEqual(h.sent.filter(x=>x.text).map(x=>x.text), ['Double sharing-ന് ₹26,499 ആണ് ഒരാൾക്ക്.','മാർച്ചിൽ ഏത് തീയതിയാണ് സൗകര്യം?']);
    // A package with no client itinerary: the AI's answer (the team will share it), then the question.
    const state2={convId:'99',stage:'new',lead:{Name:'Anu'}};
    h.setAi({reply:'നമസ്കാരം!'});
    await engineHandleMountaineers(env,c,9,state2,'+919800000502','hi','text');
    h.setAi({reply:'ഏത് മാസമാണ്?',package_id:'kmc_kad',destination:'Kashmir – Agra – Delhi'});
    await engineHandleMountaineers(env,c,9,state2,'+919800000502','agra delhi trip','text');
    h.sent.length=0;
    h.setAi({answer:'ദിവസവാര പ്ലാൻ ടീം ഷെയർ ചെയ്യും.',reply:'ഏത് മാസമാണ് യാത്ര?',itinerary:true});
    r=await engineHandleMountaineers(env,c,9,state2,'+919800000502','itinerary venam','text');
    await r.turn.deliver();
    assert.deepEqual(h.sent.filter(x=>x.text).map(x=>x.text), ['ദിവസവാര പ്ലാൻ ടീം ഷെയർ ചെയ്യും.','ഏത് മാസമാണ് യാത്ര?']);
    // A plain answer to our question: one message, as before.
    h.sent.length=0;
    h.setAi({reply:'എത്ര പേരാണ്?',date:'April'});
    r=await engineHandleMountaineers(env,c,9,state2,'+919800000502','april','text');
    await r.turn.deliver();
    assert.deepEqual(h.sent.filter(x=>x.text).map(x=>x.text), ['എത്ര പേരാണ്?']);
  }finally{ h.restore(); }
});

describe('not a questionnaire: no insisting, no repeats, returning customers', ()=>{
  test('a detail asked twice and still not given is let go; the package never is', ()=>{
    let s=mtnApply(mtnStart(),{pkgId:'kmc_kashmir'},{packages:MTN_KMC_PACKAGES}).state;
    s=mtnRecordAsk(s,'date');
    assert.deepEqual(mtnSkipUnanswered(s), s, 'asked once: still asked');
    s=mtnRecordAsk(s,'date');
    assert.deepEqual(mtnAskedEnough(s), ['date']);
    assert.match(mtnBuildAiPrompt(s,{text:'price?'}).system, /Already asked twice — do NOT ask for these again[^\n]*: date\./);
    const skipped=mtnSkipUnanswered(s);
    assert.deepEqual(skipped.skipped, ['date']);
    assert.ok(!mtnMissing(skipped).includes('date'));
    assert.match(mtnBuildAiPrompt(skipped,{text:'ok'}).system, /passed over these — never ask for them again: date\./);
    assert.deepEqual(mtnSkipUnanswered({...mtnRecordAsk(s,'date'),date:'May'}).skipped, undefined, 'given on the 3rd turn: nothing skipped');
    let d=mtnRecordAsk(mtnRecordAsk(mtnStart(),'destination'),'destination');
    assert.deepEqual(mtnSkipUnanswered(d), d, 'the package is never let go');
    assert.equal(mtnRecordAsk(s,'').lastAsk, '');
    assert.equal(mtnParseAiReply('{"reply":"എത്ര പേരുണ്ട്?","asking":"Travellers"}').asking, 'travellers');
    assert.equal(mtnParseAiReply('{"reply":"ok","asking":"passport"}').asking, '');
  });
  test('returning customer: only within 15 days of a chat that settled a package', ()=>{
    const now=Date.parse('2026-12-17T10:00:00Z'),day=86400000;
    const last=d=>({pkgId:'kmc_kashmir',name:'Kashmir Group Tour 2027',at:new Date(now-d*day).toISOString()});
    assert.equal(MTN_RETURN_DAYS, 15);
    assert.deepEqual(mtnReturning(last(4),{now}), {pkgId:'kmc_kashmir',name:'Kashmir Group Tour 2027',days:4});
    assert.equal(mtnReturning(last(15),{now}).days, 15);
    assert.equal(mtnReturning(last(16),{now}), null, 'over 15 days: a new enquiry');
    assert.equal(mtnReturning({...last(2),name:''},{now}), null, 'no clear package: a new enquiry');
    assert.equal(mtnReturning(null,{now}), null);
    assert.equal(mtnReturningLine({name:'Kashmir Group Tour 2027'}), 'Hello! 😊 We had a conversation a few days ago regarding one of our travel packages — Kashmir Group Tour 2027. Are you still interested in the same package, or would you like to explore another destination?');
    const p=mtnBuildAiPrompt(mtnStart(),{text:'hi',first:true,previous:mtnReturning(last(4),{now})}).system;
    assert.match(p, /RETURNING CUSTOMER: 4 days ago they chatted with us about Kashmir Group Tour 2027 \(id kmc_kashmir\)[\s\S]*Are you still interested in the same package, or would you like to explore another destination\?[\s\S]*set package_id to that id[\s\S]*Do not assume or reuse any other earlier detail/);
    assert.doesNotMatch(p, /THIS IS THE FIRST REPLY/);
    const n=mtnBuildAiPrompt(mtnStart(),{text:'hi',first:true,agency:'Kerala Mountaineering Club'}).system;
    assert.match(n, /THIS IS THE FIRST REPLY — a new enquiry[\s\S]*നമസ്കാരം! Kerala Mountaineering Club-ലേക്ക് സ്വാഗതം 😊 ഏത് package ആണ് നോക്കുന്നത്\?[\s\S]*do not assume anything from any earlier chat/);
  });
});

test('worker: never insists — a detail asked twice is let go, a known one is not asked again; back within 15 days → same package?, later → a new enquiry', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}'});
    const phone='+919800000601',state={convId:'101',stage:'new',lead:{Name:'Rahul'}};
    h.setAi({reply:'നമസ്കാരം! ഏത് package ആണ് നോക്കുന്നത്?',asking:'destination'});
    await engineHandleMountaineers(env,c,9,state,phone,'hi','text');
    h.setAi({reply:'Travel date ഏതാണ്?',asking:'date',package_id:'kmc_kashmir',destination:'Kashmir'});
    await engineHandleMountaineers(env,c,9,state,phone,'kashmir group tour','text');
    // The customer asks about the price instead of the date — answered, the date asked once more.
    h.setAi({answer:'Double sharing ₹26,499 per person.',reply:'Travel date ഏതാണ്?',asking:'date'});
    await engineHandleMountaineers(env,c,9,state,phone,'rate ethra','text');
    // Passed over again: the date is let go — not in the prompt's missing list any more.
    h.setAi({answer:'Food included ആണ്.',reply:'എത്ര പേരുണ്ട് trip-ൽ?',asking:'travellers'});
    let r=await engineHandleMountaineers(env,c,9,state,phone,'food undo','text');
    assert.match(h.prompts.at(-1), /Already asked twice — do NOT ask for these again[^\n]*date/);
    h.setAi({reply:'Kids-ന്റെ age എത്രയാണ്?',asking:'kids_ages',adults:2,kids:1});
    await engineHandleMountaineers(env,c,9,state,phone,'2 per, oru kutti','text');
    assert.match(h.prompts.at(-1), /Still missing: travellers, boarding, sharing\.|passed over these — never ask for them again: date/);
    assert.doesNotMatch(h.prompts.at(-1), /Still missing: date/);
    // The AI asks again for something already given → the next detail is asked instead.
    h.setAi({reply:'എത്ര പേരുണ്ട് trip-ൽ?',asking:'travellers'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'ok','text');
    assert.match(r.turn.text, /^കുട്ടികളുടെ നിരക്ക്:\n• 5 വയസ്സിൽ താഴെ – ₹800 \(Cable Car ticket മാത്രം\)\n• 5–10 വയസ്സ് – ₹19,600 – ₹24,999\n• 10 വയസ്സിന് മുകളിൽ – ഫുൾ fare\nകുട്ടി(?:യുടെ|കളുടെ) പ്രായം എത്രയാണ്\?$/, 'the age groups with KMC\'s child fares');

    // Back a few days later (the 24 h chat state has gone): asked about the same package; the old
    // chat history is not given to the AI.
    const days=d=>env.DB.db.prepare(`UPDATE lt_mountaineers_last SET at=? WHERE phone=?`).run(new Date(Date.now()-d*86400000).toISOString(),phone);
    const gone=()=>env.DB.db.prepare(`DELETE FROM lt_mountaineers_state WHERE phone=?`).run(phone);
    const back={...state,history:[{role:'user',content:'kashmir group tour, 2 per'},{role:'assistant',content:'Travel date ഏതാണ്?'}]};
    gone(); days(6);
    h.setAi({reply:'Hello! 😊 Kashmir Group Tour 2027-നെ കുറിച്ച് കുറച്ച് ദിവസം മുമ്പ് സംസാരിച്ചിരുന്നു. Same package ആണോ, അതോ another destination നോക്കുന്നുണ്ടോ?'});
    await engineHandleMountaineers(env,c,9,back,phone,'hi','text');
    assert.match(h.prompts.at(-1), /RETURNING CUSTOMER: 6 days ago they chatted with us about Kashmir Group Tour 2027 \(id kmc_kashmir\)/);
    assert.doesNotMatch(h.prompts.at(-1), /Recent chat:|kashmir group tour, 2 per/, 'old chat history is not carried in');
    // "Same one": the package is taken, nothing else from before.
    h.setAi({reply:'Travel date ഏതാണ്?',asking:'date',package_id:'kmc_kashmir',destination:'Kashmir'});
    r=await engineHandleMountaineers(env,c,9,back,phone,'same package','text');
    assert.equal(r.turn.qualAnswers.destination, 'Kashmir');
    assert.match(h.prompts.at(-1), /Still missing: destination, date, travellers\./, 'nothing reused from the old chat');
    assert.match(h.prompts.at(-1), /Recent chat:\\nCustomer: hi\\nYou: Hello! 😊 Kashmir Group Tour 2027/, 'only this chat\'s messages');
    assert.doesNotMatch(h.prompts.at(-1), /kashmir group tour, 2 per/, 'the old chat stays out on later turns too');
    // Over 15 days later: a new enquiry.
    gone(); days(16);
    h.setAi({reply:'Welcome to Kerala Mountaineering Club! 😊 Which destination or travel package are you looking for?'});
    await engineHandleMountaineers(env,c,9,back,phone,'hi','text');
    assert.doesNotMatch(h.prompts.at(-1), /RETURNING CUSTOMER/);
    assert.match(h.prompts.at(-1), /THIS IS THE FIRST REPLY — a new enquiry/);
    // Never settled a package: a new enquiry. Without the AI: KMC's own lines.
    h.setAi({reply:'നമസ്കാരം!'});
    await engineHandleMountaineers(env,c,9,{convId:'103',stage:'new',lead:{Name:'Nisha'}},'+919800000603','hi','text');
    assert.doesNotMatch(h.prompts.at(-1), /RETURNING CUSTOMER/);
    gone(); days(3);
    r=await engineHandleMountaineers(env,{...c,lt_flyindo_ai:false},9,back,phone,'hi there, any update?','text');
    assert.match(r.turn.text, /^Hello! 😊 We had a conversation a few days ago regarding one of our travel packages — Kashmir Group Tour 2027\. Are you still interested/);
    gone();
    r=await engineHandleMountaineers(env,{...c,lt_flyindo_ai:false},9,back,phone,'hi','text');
    assert.match(r.turn.text, /^Hello! 😊 കുറച്ച് ദിവസം മുമ്പ് Kashmir Group Tour 2027-നെ കുറിച്ച്/, 'language not clear yet: Malayalam');
  }finally{ h.restore(); }
});

describe('one language per chat', ()=>{
  test('the language a message is written in; travel words alone do not decide it', ()=>{
    for(const t of ['Give travel packages','What is the price?','Can you send the itinerary','I want to book','Please share details']) assert.equal(mtnDetectLang(t), 'en', t);
    for(const t of ['kashmir trip ethra aakum','itinerary ayakkamo','2 per undu','date ariyanam','ഫോട്ടോ ഉണ്ടോ','കാശ്മീർ']) assert.equal(mtnDetectLang(t), 'ml', t);
    for(const t of ['Hi','ok','Kashmir','january','march: 12','2 adults 1 kid','kashmir tour package 11 days','👍','Thank you','Kashmir package details please','ok thanks','send details']) assert.equal(mtnDetectLang(t), '', t);
  });
  test('set by the first clear message, kept until the customer asks for the other language', ()=>{
    assert.equal(mtnChatLang({},'Hi'), '');
    assert.equal(mtnChatLang({},'Give travel packages'), 'en');
    assert.equal(mtnChatLang({lang:'en'},'kashmir ethra aakum'), 'ml', 'Malayalam first: back to Malayalam when the customer writes Manglish');
    assert.equal(mtnChatLang({lang:'en'},'കാശ്മീർ ട്രിപ്പ് എത്രയാണ്?'), 'ml');
    assert.equal(mtnChatLang({lang:'en'},'ok'), 'en');
    assert.equal(mtnChatLang({lang:'ml'},'What is the price?'), 'ml', 'not switched by an English message');
    assert.equal(mtnChatLang({lang:'en'},'malayalathil parayamo'), 'ml');
    assert.equal(mtnChatLang({lang:'ml'},'reply in English please'), 'en');
    assert.equal(mtnLangRequest('english please'), 'en');
    assert.equal(mtnLangRequest('മലയാളത്തിൽ പറയാമോ'), 'ml');
    assert.equal(mtnLangRequest('kashmir price'), '');
  });
  test('the prompt holds the AI to the chat\'s language; English chats get English fixed lines and final message', ()=>{
    const en=mtnBuildAiPrompt({...mtnStart(),lang:'en'},{text:'Kashmir'}).system;
    assert.match(en, /LANGUAGE — English[\s\S]*No Malayalam words or Malayalam script at all[\s\S]*Never switch, not even for one message, unless the customer asks/);
    assert.doesNotMatch(en, /Malayalam \(Malayalam script\) mixed/);
    const ml=mtnBuildAiPrompt({...mtnStart(),lang:'ml'},{text:'kashmir'}).system;
    assert.match(ml, /LANGUAGE — Malayalam[\s\S]*never send a whole message in English[\s\S]*Never switch/);
    assert.equal(mtnAskNext({...mtnStart(),lang:'en',destination:'Kashmir'},{knownName:'A'}), 'When would you like to travel? The month is fine.');
    const [m]=mtnHandoverParts({destination:'Kashmir',date:'March 12',adults:2,sharing:'Triple',lang:'en'},{pkg:MTN_KMC_PACKAGES[0],agency:'Kerala Mountaineering Club'});
    assert.match(m, /^Great! We have noted all your details\./);
    assert.match(m, /💰 Package Rate: ₹25,499 \/ person/);
    assert.match(m, /The KMC team will contact you for the next steps\.\n\nThank you for your interest!\n\nTeam KMC$/);
    assert.doesNotMatch(m.replace(/Kashmir/g,''), /[\u0D00-\u0D7F]/, 'no Malayalam in an English chat\'s final message');
    const [c]=mtnHandoverParts({destination:'Kashmir',adults:2,lang:'en'},{pkg:MTN_KMC_PACKAGES[0],agency:'KMC',text:{opening:'Custom opening'}});
    assert.match(c, /^Custom opening/, 'a line changed in the CRM is used as written');
    assert.equal(MTN_HANDOVER_TEXT_EN.closing.includes('{team}'), true);
  });
});

test('worker: the chat from the screenshot — English from "Give travel packages" on, every message, until Malayalam is asked for', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}'}),phone='+919800000801',state={convId:'120',stage:'new',lead:{Name:'Arun'}};
    h.setAi({reply:'Welcome to Kerala Mountaineering Club! 😊 Which destination or travel package are you looking for?'});
    await engineHandleMountaineers(env,c,9,state,phone,'Hi','text');
    assert.match(h.prompts.at(-1), /LANGUAGE — Malayalam \(the default/, 'Malayalam first');
    assert.match(h.prompts.at(-1), /greet like \\*"നമസ്കാരം!/);
    h.setAi({answer:'Kashmir, Kashmir – Agra – Delhi, Rajasthan Royal Tour',reply:'Which package would you like to know about?'});
    let r=await engineHandleMountaineers(env,c,9,state,phone,'Give travel packages','text');
    assert.match(h.prompts.at(-1), /LANGUAGE — English/);
    assert.equal(r.turn.lang, 'en');
    h.setAi({reply:'When would you like to travel?',package_id:'kmc_kashmir',destination:'Kashmir'});
    await engineHandleMountaineers(env,c,9,state,phone,'Kashmir','text');
    assert.match(h.prompts.at(-1), /LANGUAGE — English/, '"Kashmir" keeps the chat in English');
    h.setAi({reply:'How many people are travelling?',date:'January'});
    await engineHandleMountaineers(env,c,9,state,phone,'january','text');
    assert.match(h.prompts.at(-1), /LANGUAGE — English/);
    // The AI asks again for a detail already given → the next one, in English too.
    h.setAi({reply:'When would you like to travel?',asking:'date'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'ok','text');
    assert.equal(r.turn.text, 'How many people are travelling?');
    // Asked for Malayalam: from now on Malayalam.
    h.setAi({reply:'എത്ര പേരുണ്ട് trip-ൽ?'});
    await engineHandleMountaineers(env,c,9,state,phone,'malayalathil parayamo','text');
    assert.match(h.prompts.at(-1), /LANGUAGE — Malayalam/);
    h.setAi({reply:'Kids-ന്റെ age എത്രയാണ്?',adults:2,kids:1});
    r=await engineHandleMountaineers(env,c,9,state,phone,'2 adults, 1 kid','text');
    assert.match(h.prompts.at(-1), /LANGUAGE — Malayalam/);
    assert.equal(r.turn.lang, 'ml');
  }finally{ h.restore(); }
});

test('handover silence lifts after 15 quiet days (customer, team and bot)', async()=>{
  const now=Date.parse('2026-12-17T10:00:00Z'),day=86400000,ago=d=>new Date(now-d*day).toISOString();
  assert.equal(mtnHandoverExpired([ago(16),ago(20)],{now}), true);
  assert.equal(mtnHandoverExpired([ago(16),ago(3)],{now}), false, 'the team wrote 3 days ago: still with the team');
  assert.equal(mtnHandoverExpired([ago(15)],{now}), true);
  assert.equal(mtnHandoverExpired([null,undefined,''],{now}), false, 'nothing known: stays silent');
  const {engineHandoverSilenceTurn}=await import('./worker.js');
  const env={DB:new D1Database()};
  const c={...client(),handover_silence_enabled:'No'};
  const parsed={phone:'+919800000901',convId:'130'};
  const fresh=d=>({stage:'human_handover',lead:{Handover:'Yes',LastAgentMsgAt:new Date(Date.now()-d*day).toISOString(),LastCustomerMsgAt:new Date(Date.now()-d*day).toISOString()},lastCustomerMsgAt:new Date(Date.now()-d*day).toISOString()});
  const silent=await engineHandoverSilenceTurn(env,c,9,{},fresh(3),parsed,'I want Ladakh');
  assert.ok(silent instanceof Response, 'within 15 days: still silent');
  assert.equal((await silent.json()).skipped, 'mountaineers-handover');
  assert.equal(await engineHandoverSilenceTurn(env,c,9,{},fresh(16),parsed,'I want Ladakh'), null, 'after 15 quiet days: the bot answers');
});

test('worker: every customer gets the itinerary once — on ask (again on every ask), else at the end; not repeated at the end', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}',lt_mtn_itineraries:[{key:'kmc_kashmir',title:'കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027',text:KMC_ITIN_ML}]});
    const phone='+919800001001',state={convId:'140',stage:'new',lead:{Name:'Sana'}};
    const run=async(text,ai)=>{h.setAi(ai);h.sent.length=0;const r=await engineHandleMountaineers(env,c,9,state,phone,text,'text');await r.turn.deliver();return {r,texts:h.sent.filter(x=>x.text).map(x=>x.text)};};
    const ITIN=`*കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027*\n\n${KMC_ITIN_ML}`;
    await run('hi',{reply:'നമസ്കാരം!'});
    await run('kashmir group tour',{reply:'Travel date ഏതാണ്?',package_id:'kmc_kashmir',destination:'Kashmir'});
    let {texts}=await run('itinerary ayakkamo',{reply:'Travel date ഏതാണ്?',itinerary:true});
    assert.deepEqual(texts, [ITIN,'Travel date ഏതാണ്?'], 'asked: sent at once');
    ({texts}=await run('itinerary onnu koode ayakkamo',{reply:'എത്ര പേരുണ്ട്?',itinerary:true}));
    assert.deepEqual(texts, [ITIN,'എത്ര പേരുണ്ട്?'], 'asked again: sent again');
    await run('march 18',{reply:'എത്ര പേരുണ്ട്?',date:'18 March'});
    await run('2 per',{reply:'Kerala-യിൽ ഏത് station?',adults:2});
    await run('thrissur',{reply:'Room sharing?',boarding_station:'Thrissur'});
    let r;
    ({r,texts}=await run('triple',{reply:'👍',room_sharing:'Triple'}));
    assert.equal(r.turn.route, 'human');
    assert.equal(texts.length, 1);
    assert.match(texts[0], /💰 Package Rate: ₹25,499/, 'the quotation is in the final message');
    assert.doesNotMatch(texts[0], /Full Itinerary|ദിവസം 7 – ഗുൽമർഗ്/, 'already sent: not repeated at the end');
  }finally{ h.restore(); }
});

test('itinerary already in the chat: a day-by-day plan, its opening line, or the sent flag', ()=>{
  assert.equal(mtnLooksLikeItinerary('ദിവസം 1 – യാത്ര\nദിവസം 2 – ശ്രീനഗർ\nദിവസം 3 – ഗുൽമർഗ്'), true);
  assert.equal(mtnLooksLikeItinerary('Day 1: Kochi\nDay 2: Delhi\nDay 3: Srinagar'), true);
  assert.equal(mtnLooksLikeItinerary('Travel date ഏതാണ്? Day 1 of March?'), false);
  assert.equal(mtnItinAlreadySent({sent:true}), true);
  assert.equal(mtnItinAlreadySent({history:[{role:'user',content:'Day 1 Day 2 Day 3'}]}), false, 'the customer\'s own words don\'t count');
  assert.equal(mtnItinAlreadySent({history:[{role:'assistant',content:'[itinerary sent]\nTravel date?'}]}), true);
  assert.equal(mtnItinAlreadySent({itinerary:'Kashmir Group Tour 2027 – full plan\nDay 1…',history:[{role:'assistant',content:'Here it is: Kashmir Group Tour 2027 – full plan'}]}), true);
  assert.equal(mtnItinAlreadySent({itinerary:'Kashmir Group Tour 2027 – full plan',history:[{role:'assistant',content:'Travel date ഏതാണ്?'}]}), false);
});

test('worker: an itinerary already in the chat (sent before the chat restarted, or by the team) is not sent again at the end', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}',lt_mtn_itineraries:[{key:'kmc_kashmir',title:'കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027',text:KMC_ITIN_ML}]});
    const phone='+919800001002',state={convId:'141',stage:'new',lead:{Name:'Sana'},
      activeHistory:[{role:'user',content:'itinerary?'},{role:'assistant',content:`*കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027*\n\n${KMC_ITIN_ML}`}]};
    const run=async(text,ai)=>{h.setAi(ai);h.sent.length=0;const r=await engineHandleMountaineers(env,c,9,state,phone,text,'text');await r.turn.deliver();return {r,texts:h.sent.filter(x=>x.text).map(x=>x.text)};};
    await run('hi',{reply:'നമസ്കാരം!'});
    await run('kashmir group tour',{reply:'Travel date ഏതാണ്?',package_id:'kmc_kashmir',destination:'Kashmir'});
    await run('march 18',{reply:'എത്ര പേരുണ്ട്?',date:'18 March'});
    await run('2 per',{reply:'Kerala-യിൽ ഏത് station?',adults:2});
    await run('thrissur',{reply:'Room sharing?',boarding_station:'Thrissur'});
    const {r,texts}=await run('triple',{reply:'👍',room_sharing:'Triple'});
    assert.equal(r.turn.route, 'human');
    assert.match(texts.join('\n'), /💰 Package Rate/);
    assert.doesNotMatch(texts.join('\n'), /Full Itinerary|ദിവസം 7 – ഗുൽമർഗ്/, 'already in the chat: not repeated at the end');
  }finally{ h.restore(); }
});

describe('final handover message', ()=>{
  const K=MTN_KMC_PACKAGES;
  test('KMC\'s format; rate by route and room sharing; advance only where fixed; never invented', ()=>{
    const st={destination:'Kashmir – Agra – Delhi',date:'March 11',adults:14,boarding:'Kozhikode',sharing:'Double'};
    const [m]=mtnHandoverParts(st,{pkg:K[1],agency:'Kerala Mountaineering Club',itinerary:'ദിവസം 1 – യാത്ര'});
    assert.equal(m, ['ശരി! നിങ്ങളുടെ എല്ലാ വിവരങ്ങളും ഞങ്ങൾ രേഖപ്പെടുത്തിയിട്ടുണ്ട്.','','🌴 Kashmir – Agra – Delhi Group Tour 2027','',
      '📍 Departure: Kozhikode','📅 Travel Date: March 11','👥 Adults: 14','🛏️ Room Preference: Double Sharing','',
      '💰 Package Rate: ₹29,999 / ഒരാൾക്ക്','','📋 യാത്രയുടെ വിശദമായ Full Itinerary താഴെ നൽകുന്നു.','','ദിവസം 1 – യാത്ര','',
      'ഇനിയുള്ള കാര്യങ്ങൾക്കായി KMC ടീം നിങ്ങളെ ബന്ധപ്പെടും.','','നിങ്ങളുടെ താൽപര്യത്തിന് നന്ദി!','','Team KMC'].join('\n'),
      'Kashmir – Agra – Delhi: ₹29,999 and no advance line (the knowledge fixes none)');
    assert.equal(mtnPackageRate(K[0],{sharing:'Double'}), 26499);
    assert.equal(mtnPackageRate(K[0],{sharing:'Quad',route:'delhi'}), 21099);
    assert.equal(mtnPackageRate(K[0],{sharing:'Triple',route:'srinagar'}), 17099);
    assert.equal(mtnPackageRate(K[1],{sharing:'Quad'}), 0, 'no Quad on this package: no rate');
    assert.equal(mtnPackageRate(PKGS[2],{}), 0);
    const [d]=mtnHandoverParts({destination:'Kashmir',date:'May',adults:2,route:'delhi',sharing:'Triple'},{pkg:K[0],agency:'Kerala Mountaineering Club'});
    assert.match(d, /📍 Departure: Delhi\n/);
    assert.match(d, /💰 Package Rate: ₹21,099 \/ ഒരാൾക്ക്\n\n💳 Booking Advance: ₹2,000\n\nഇനിയുള്ള/);
    assert.doesNotMatch(d, /Itinerary/);
  });
  test('team name; a long itinerary is split at line breaks within WhatsApp\'s limit', ()=>{
    assert.equal(mtnTeamName('Kerala Mountaineering Club'), 'KMC');
    assert.equal(mtnTeamName('Mountaineers'), 'Mountaineers');
    assert.equal(mtnTeamName('Club of the Hills'), 'CH');
    const long=Array.from({length:120},(_,i)=>`ദിവസം ${i} – ${'ക'.repeat(60)}`).join('\n');
    const parts=mtnHandoverParts({destination:'Kashmir',adults:2},{pkg:K[0],agency:'KMC',itinerary:long});
    assert.ok(parts.length>2);
    assert.ok(parts.every(p=>p.length<=MTN_WA_MAX));
    assert.match(parts[0], /Full Itinerary താഴെ നൽകുന്നു\.$/);
    assert.equal(parts.slice(1).join('\n').replace(/\n\nഇനിയുള്ള[\s\S]*$/,''), long, 'nothing of the itinerary is lost');
    assert.match(parts.at(-1), /Team KMC$/);
  });
});

describe('train 2nd AC upgrade (KMC policy)', ()=>{
  test('in the rules: both options, per person, over the package price, availability confirmed by KMC', ()=>{
    assert.match(MTN_KMC_RULES, /Up to Delhi \(onward & return\): ₹2,600 additional per person/);
    assert.match(MTN_KMC_RULES, /Full journey \(complete round trip\): ₹3,400 additional per person/);
    assert.match(MTN_KMC_RULES, /never promise the upgrade/);
    const p=mtnBuildAiPrompt(mtnStart(),{text:'2nd ac kittumo',packages:MTN_KMC_PACKAGES,packageKnowledge:mtnPackageKnowledge(mtnStart(),MTN_KMC_PACKAGES,{rules:MTN_KMC_RULES})});
    assert.match(p.system, /TRAIN 2nd AC UPGRADE/);
    assert.match(p.system, /train_upgrade: "delhi"/);
  });
  test('the choice is read, kept and shown in the final handover; junk ignored', ()=>{
    assert.equal(mtnParseAiReply('{"reply":"ok","train_upgrade":"Full"}').upgrade, 'full');
    assert.equal(mtnParseAiReply('{"reply":"ok","train_upgrade":"constructor"}').upgrade, '');
    const st=mtnApply(mtnStart(),{pkgId:'kmc_kashmir',date:'18 March',adults:2,boarding:'Kozhikode',sharing:'Double',upgrade:'delhi'},{packages:MTN_KMC_PACKAGES}).state;
    assert.equal(mtnQualAnswers(st).train_upgrade, '2nd AC (Up to Delhi)');
    assert.match(mtnSummaryNotes(st), /Train upgrade: 2nd AC \(Up to Delhi\) \(\+₹2600 per person; KMC to confirm availability\)/);
    const [m]=mtnHandoverParts(st,{pkg:MTN_KMC_PACKAGES[0],agency:'Kerala Mountaineering Club'});
    assert.match(m, /🛏️ Room Preference: Double Sharing\n🚆 Train Upgrade: 2nd AC \(Up to Delhi\) — ₹2,600 അധികം \/ ഒരാൾക്ക് \(ലഭ്യത KMC ഉറപ്പാക്കും\)\n\n💰 Package Rate: ₹26,499 \/ ഒരാൾക്ക്/);
    assert.equal(MTN_UPGRADES.full.fare, 3400);
  });
});

describe('KMC style edited in the CRM', ()=>{
  test('normalize: defaults kept when untouched; packages cleaned (ids, sharing, fares, advance); junk dropped', ()=>{
    assert.deepEqual(mtnNormalizeKmc(null), {rules:'',packages:null,upgrades:null,handover:{}});
    assert.deepEqual(mtnNormalizeKmc({packages:[]}).packages, null, 'no packages = the built-in ones');
    const k=mtnNormalizeKmc({rules:'  R  ',packages:[{id:'kmc_kashmir',name:'Kashmir',sharing:'double, triple,double',fares:{kerala:{Double:'27,000',Triple:26000,Quad:9},delhi:{Double:-5}},advance:'2500',nights:'10',kb:'K'},
      {name:'Kashmir',sharing:['Double'],fares:{kerala:{Double:1}}},{name:''},null],upgrades:{delhi:'2700',full:0,constructor:5},handover:{signoff:' Team X ',nope:'y',opening:''}});
    assert.equal(k.rules, 'R');
    assert.deepEqual(k.packages.map(p=>p.id), ['kmc_kashmir','kmc_kashmir_2']);
    assert.deepEqual(k.packages[0].sharing, ['Double','Triple']);
    assert.deepEqual(k.packages[0].fares, {kerala:{Triple:26000}}, '"27,000" is not a number; Quad is not an option; negatives dropped');
    assert.equal(k.packages[0].advance, 2500); assert.equal(k.packages[0].nights, 10); assert.equal(k.packages[0].boarding, true);
    assert.deepEqual(k.upgrades, {delhi:2700});
    assert.deepEqual(k.handover, {signoff:'Team X'});
  });
  test('editable ⇄ package shape round-trips the built-in packages', ()=>{
    for(const p of MTN_KMC_PACKAGES){
      const back=mtnKmcPackage(mtnNormalizeKmc({packages:[mtnKmcEditable(p)]}).packages[0]);
      for(const f of ['Id','name','destination','nights','mtn_kb','mtn_boarding','mtn_sharing','mtn_fares']) assert.deepEqual(back[f], p[f], `${p.Id}.${f}`);
      assert.equal(back.mtn_advance, p.mtn_advance);
    }
  });
  test('the final message uses the edited wording, upgrade fare and {team}', ()=>{
    const st={destination:'Kashmir',date:'May',adults:2,sharing:'Double',upgrade:'delhi'};
    const [m]=mtnHandoverParts(st,{pkg:MTN_KMC_PACKAGES[0],agency:'Kerala Mountaineering Club',
      text:{opening:'നന്ദി! വിവരങ്ങൾ കിട്ടി.',rate:'💵 Rate',closing:'{team} ഉടനെ വിളിക്കും.',signoff:'— {team} 🏔️'},upgrades:{delhi:2800}});
    assert.match(m, /^നന്ദി! വിവരങ്ങൾ കിട്ടി\.\n\n🌴 Kashmir Group Tour 2027/);
    assert.match(m, /— ₹2,800 അധികം/);
    assert.match(m, /💵 Rate: ₹26,499 \/ ഒരാൾക്ക്/);
    assert.match(m, /KMC ഉടനെ വിളിക്കും\.\n\n— KMC 🏔️$/);
    assert.match(mtnSummaryNotes(st,{upgrades:{delhi:2800}}), /\+₹2800 per person/);
    assert.equal(Object.keys(MTN_HANDOVER_TEXT_DEFAULTS).length, 19);
  });
});

test('worker: the edited KMC style is what the bot uses — rules, packages, fares, advance, final message', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const lt_mtn_kmc={rules:'KMC RULES (edited): Ladakh bikes need a licence.',
      packages:[{id:'kmc_ladakh',name:'Ladakh Bike Expedition',destination:'Ladakh',nights:8,sharing:['Double','Triple'],boarding:false,
        fares:{kerala:{Double:45000,Triple:42000}},advance:5000,kb:'LADAKH FACTS: Leh, Khardung La.'}],handover:{signoff:'Team KMC 🏍️'}};
    const c=client({ta_table_ids:'{}',lt_mtn_kmc}),phone='+919800000501',state={convId:'99',stage:'new',lead:{Name:'Akshay'}};
    h.setAi({reply:'നമസ്കാരം!'});
    await engineHandleMountaineers(env,c,9,state,phone,'hi','text');
    assert.match(h.prompts[0], /KMC RULES \(edited\)/);
    assert.match(h.prompts[0], /LADAKH FACTS/);
    assert.doesNotMatch(h.prompts[0], /kmc_kashmir|kmc_kad|PACKAGE kmc_/, 'the built-in packages are replaced');
    h.setAi({reply:'ok',package_id:'kmc_ladakh',date:'June',adults:2,room_sharing:'Triple'});
    const r=await engineHandleMountaineers(env,c,9,state,phone,'ladakh june 2 per triple','text');
    assert.equal(r.turn.route, 'human', 'no boarding station for this package');
    assert.match(r.turn.text, /🌴 Ladakh Bike Expedition/);
    assert.match(r.turn.text, /💰 Package Rate: ₹42,000 \/ ഒരാൾക്ക്\n\n💳 Booking Advance: ₹5,000/);
    assert.match(r.turn.text, /Team KMC 🏍️$/);

    // Saved in Travel Settings (no value on the client row) → read from there.
    const {ltTravelSettingsSave,ltTravelSettingsNormalize:norm}=await import('./worker.js');
    await ltTravelSettingsSave(env,9,norm({lt_mtn_kmc:{rules:'SAVED RULES'}}));
    h.setAi({reply:'നമസ്കാരം!'});
    await engineHandleMountaineers(env,client({ta_table_ids:'{}'}),9,{convId:'98',stage:'new'},'+919800000502','hi','text');
    assert.match(h.prompts.at(-1), /SAVED RULES/);
    assert.match(h.prompts.at(-1), /kmc_kashmir/, 'packages not edited: the built-in ones');
  }finally{ h.restore(); }
});

test('children: the age groups and child fares come from the package\'s own CHILD FARES lines', ()=>{
  const [K,KAD]=MTN_KMC_PACKAGES;
  assert.deepEqual(mtnChildFares(K).map(g=>[g.label,g.fare.kind]), [['Below 5 years','amount'],['5–10 years','amount'],['Above 10 years','full']]);
  assert.equal(mtnKidsAgeAsk({kids:1},KAD), 'കുട്ടികളുടെ നിരക്ക്:\n• 1–5 വയസ്സ് – ഫ്രീ\n• 5–10 വയസ്സ് – Package fare-ൽ നിന്ന് ₹2,000 കുറവ്\n• 10 വയസ്സിന് മുകളിൽ – ₹29,999\nകുട്ടിയുടെ പ്രായം എത്രയാണ്?');
  assert.match(mtnKidsAgeAsk({kids:2,lang:'en'},K), /^Child fares:\n• Below 5 years – ₹800 \(Cable Car ticket\)\n• 5–10 years – ₹19,600 – ₹24,999\n• Above 10 years – Full fare\nHow old are the children\?$/);
  assert.equal(mtnKidsAgeAsk({kids:1},{name:'Manali'}), 'കുട്ടിയുടെ പ്രായം എത്രയാണ്? (5 വയസ്സിൽ താഴെ / 5–10 വയസ്സ് / 10 വയസ്സിന് മുകളിൽ)', 'no child fares known: the groups only');
  assert.equal(mtnKidFares({kidsAges:'3, 7, 12'},K), '🎫 Child fare: 3 വയസ്സ് – ₹800 (Cable Car ticket മാത്രം) · 7 വയസ്സ് – ₹19,600 – ₹24,999 · 12 വയസ്സ് – ഫുൾ fare');
  assert.equal(mtnKidFares({kidsAges:'below 5'},K), '🎫 Child fare: 4 വയസ്സ് – ₹800 (Cable Car ticket മാത്രം)');
  assert.equal(mtnKidFares({kidsAges:'5'},KAD), '🎫 Child fare: 5 വയസ്സ് – KMC confirm ചെയ്യും', 'on the boundary of two groups: KMC confirms');
  assert.equal(mtnKidFares({kidsAges:'7'},{name:'Manali'}), '');
  assert.equal(mtnReadPlain('5 vayassil thaazhe', {step:'kids_ages'}).kidsAges, 'below 5');
  assert.equal(mtnReadPlain('5 വയസ്സിൽ താഴെ', {step:'kids_ages'}).kidsAges, 'below 5');
  assert.equal(mtnReadPlain('4 and 8', {step:'kids_ages'}).kidsAges, '4, 8');
  assert.equal(mtnReadPlain('below 5', {step:'kids_ages'}).kidsAges, 'below 5');
});

test('worker: Malayalam first; the age question always shows the age groups with fares; the ages bring each child\'s fare', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k'};
  try{
    const c=client({ta_table_ids:'{}'}),phone='+919800001003',state={convId:'142',stage:'new',lead:{Name:'Sana'}};
    const run=async(text,ai)=>{h.setAi(ai);h.sent.length=0;const r=await engineHandleMountaineers(env,c,9,state,phone,text,'text');await r.turn.deliver();return {r,texts:h.sent.filter(x=>x.text).map(x=>x.text)};};
    let {r}=await run('Thank you',{reply:'നമസ്കാരം! ഏത് package ആണ് നോക്കുന്നത്?'});
    assert.equal(r.turn.lang, 'ml', '"Thank you" alone is not an English chat');
    await run('kashmir group tour details please',{reply:'Travel date ഏതാണ്?',package_id:'kmc_kashmir',destination:'Kashmir'});
    assert.match(h.prompts.at(-1), /LANGUAGE — Malayalam/);
    await run('march 18',{reply:'എത്ര പേരുണ്ട്?',date:'18 March'});
    // The AI asks the age without the options → the age groups with KMC's child fares instead.
    let texts;
    ({texts}=await run('2 adults 1 kid',{reply:'Kids-ന്റെ age എത്രയാണ്?',asking:'kids_ages',adults:2,kids:1}));
    assert.equal(texts.at(-1), 'കുട്ടികളുടെ നിരക്ക്:\n• 5 വയസ്സിൽ താഴെ – ₹800 (Cable Car ticket മാത്രം)\n• 5–10 വയസ്സ് – ₹19,600 – ₹24,999\n• 10 വയസ്സിന് മുകളിൽ – ഫുൾ fare\nകുട്ടിയുടെ പ്രായം എത്രയാണ്?');
    ({texts}=await run('7 vayas',{reply:'Kerala-യിൽ ഏത് station-ൽ നിന്നാണ് കയറുന്നത്?',asking:'boarding',kids_ages:'7'}));
    assert.equal(texts.at(-1), '🎫 Child fare: 7 വയസ്സ് – ₹19,600 – ₹24,999\nKerala-യിൽ ഏത് station-ൽ നിന്നാണ് കയറുന്നത്?');
  }finally{ h.restore(); }
});
