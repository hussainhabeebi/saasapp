// 🧠 Travel intelligence (Airindia chat style): every enquiry is understood and answered — from our
// information, or with the nearest things we can help with as options, once. No pick → silence.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { airFullKb, engineHandleAirIndia, engineResolveUserText } from './worker.js';
import { airDecide } from './airindia-flow.js';
import { airPickText, airClosestItems, airIntentOf, airIsAfterSale, airIntelParse, airIntelRows, airOptionPick, airOptionsText, airOptionsWaiting, AIR_OPTIONS_MAX, AIR_OPTIONS_WAIT_MS } from './airindia-intel.js';

describe('rules', ()=>{
  test('the enquiry is named, in the ways customers write it', ()=>{
    const want={
      complaint:['very bad service from your side','no one is replying','പരാതി ഉണ്ട്'],
      refund:['when will I get my refund','refund kittiyilla','റീഫണ്ട് എപ്പോൾ കിട്ടും','रिफंड कब मिलेगा'],
      visa_status:['my visa status please','is my visa approved?','status of my visa','visa still not received'],
      cancel:['I want to cancel my ticket','how much for cancellation'],
      change:['change my ticket date','name correction in ticket','reschedule please'],
      invoice:['please send invoice','need a receipt'],
      status:['PNR ABC123','flight status','send me my ticket','where is my booking'],
      payment:['can I pay by credit card','do you accept tabby?','bank details please','EMI available?'],
      baggage:['how many kg allowed','is 30kg ok','extra luggage price','ലഗേജ് എത്ര'],
      special:['need wheelchair for my mother','pregnant can travel?'],
      seat_meal:['window seat possible?','is meal included'],
      insurance:['travel insurance price'],
      attestation:['degree certificate attestation'],
      umrah:['umrah in ramadan','ഉംറ'],
      visa:['dubai visa 30 days','visa change by bus','visa cancel charges','വിസ വേണം'],
      transfer:['airport pickup available?','rent a car'],
      stay:['hotel in dubai marina','camping'],
      activity:['desert safari timing','dhow cruise'],
      package:['honeymoon in bali','tour packages'],
      documents:['what documents needed','passport expiry rule','web check in'],
      office:['where is your office','are you open today','contact number'],
      job:['any vacancy there'],
      offer:['any discount'],
      flight:['tickets available?','ടിക്കറ്റ് ഉണ്ടോ'],
    };
    for(const [id,list] of Object.entries(want)) for(const t of list) assert.equal(airIntentOf(t)?.id,id,t);
    for(const t of ['ok','hello','asdf','']) assert.equal(airIntentOf(t),null,t);
  });
  test('a booking they already have is not a new flight search; a whole trip still is', ()=>{
    for(const t of ['refund for my dubai ticket','cancel my flight to kochi','my visa status']) assert.ok(airIsAfterSale(t),t);
    for(const t of ['I need a ticket to dubai','dubai visa price','visa status change','I want to make a booking']) assert.ok(!airIsAfterSale(t),t);
    const o={isPlace:v=>/^(dubai|kochi)$/i.test(v),isPlaceExact:v=>/^(dubai|kochi)$/i.test(v),today:new Date('2027-01-02T00:00:00Z')};
    for(const st of [null,{step:'menu'},{step:'form'},{step:'flights',details:{origin:'COK',destination:'DXB',date:'2027-02-01',adults:1},offers:[{}]}])
      assert.equal(airDecide(st,'refund for my ticket to dubai',o).type,'ai');
    assert.equal(airDecide(null,'kochi to dubai, 5 Feb 2027, I cancelled the old ticket',o).type,'details');
    assert.equal(airDecide(null,'refund',o).type,'ai','one word, first message');
    assert.equal(airDecide(null,'I need a ticket to dubai',o).type,'slots');
  });
  test('the AI reply: bad options are dropped', ()=>{
    const r=airIntelParse('x {"question":"Is there a lounge?","clear":true,"topic":"*Lounge*.","intent":"nope","options":[{"title":"Child baggage","question":"What is the child baggage?"},{"title":"child baggage","question":"again"},{"title":"Only ₹500","question":"q"},{"title":"Call 971501234567","question":"q"},{"title":"No question"}]}');
    assert.deepEqual(r,{question:'Is there a lounge?',clear:true,topic:'Lounge',kind:'business',intent:'',options:[{title:'Child baggage',question:'What is the child baggage?'}]});
    assert.equal(airIntelParse('sorry'),null);assert.equal(airIntelParse(null),null);
  });
  test('the options: the AI\'s, then what fits the enquiry, staff and menu last', ()=>{
    const v=o=>airIntelRows(o).map(r=>r.value);
    assert.deepEqual(v({intent:'refund'}),['AIR:mine','AIR:topic:manage','AIR:agent','AIR:menu']);
    assert.deepEqual(v({intent:'package',sources:[]}),['AIR:agent','AIR:menu'],'an empty catalogue is not offered');
    assert.deepEqual(v({sources:['visas'],human:false}),['AIR:book','AIR:cat:visas','AIR:menu']);
    assert.equal(v({intent:'baggage',inBooking:true})[0],'AIR:continue');
    const many=airIntelRows({intent:'offer',inBooking:true,sources:['special_fares','group_fares','packages'],options:[1,2,3,4].map(i=>({title:`Thing ${'abcd'[i-1]}`,question:'q'}))});
    assert.equal(many.length,AIR_OPTIONS_MAX);assert.equal(many.at(-1).value,'AIR:menu');
    assert.deepEqual(airIntelRows({intent:'x',options:[{title:'Kalba farm',question:'q'}],itemOf:n=>({title:n,value:'TPORTAL:packages:3'})})[0],{title:'Kalba farm',value:'TPORTAL:packages:3'});
    assert.equal(airOptionsText(''),'Which of these can we help you with? 👇');
  });
  test('what counts as a pick', ()=>{
    const rows=[{title:'🎫 My bookings',value:'AIR:mine'},{title:'Child baggage on Emirates',value:'AIR:opt:0',q:'Q'}],opts={rows,at:Date.now()};
    for(const [t,v] of [['AIR:opt:0','AIR:opt:0'],['my bookings','AIR:mine'],['2','AIR:opt:0'],['option 1','AIR:mine'],['Child baggage on','AIR:opt:0'],['AIR:opt:9','AIR:menu']]) assert.equal(airOptionPick(opts,t)?.value,v,t);
    for(const t of ['5','ok','what about hotels','']) assert.equal(airOptionPick(opts,t),null,t);
    assert.equal(airOptionPick({...opts,done:true},'2'),null,'a number only while we wait');
    assert.equal(airOptionPick({...opts,done:true},'AIR:opt:0').q,'Q','an old list can still be tapped');
    assert.equal(airOptionPick(null,'2'),null);
    assert.ok(airOptionsWaiting(opts));assert.ok(!airOptionsWaiting({...opts,done:true}));assert.ok(!airOptionsWaiting({...opts,at:Date.now()-AIR_OPTIONS_WAIT_MS}));
  });
});

class S { constructor(db,sql,a=[]){this.db=db;this.sql=sql;this.a=a;} bind(...a){return new S(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.a);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.a)||null;} async all(){return {results:this.db.prepare(this.sql).all(...this.a)};} }
const PHONE='+919800000077';
// answer(question) → the answering AI; intel → the understanding step's JSON ('down' = no reply).
function chat({client={},answer=()=>null,intel=null,packages=[{Id:3,client_id:'7',name:'Kalba Farm Stay',destination:'Sharjah',status:'active',sell_price:250}]}={}){
  const db=new DatabaseSync(':memory:'),env={DB:{prepare:q=>new S(db,q),batch:l=>Promise.all(l.map(x=>x.run()))},GEMINI_API_KEY:'k',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',AIRINDIA_FLOW_DELAY_MS:0,AIRINDIA_EXTRA_GAP_MS:0,AIRINDIA_MEDIA_GAP_MS:0,AIRINDIA_STAFF_WAIT_MS:0};
  const h={env,answer,intel,meta:[],notes:[],calls:[],db};
  const c={Id:7,industry:'travel',client_name:'ABC Travels',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,ta_table_ids:JSON.stringify({packages:'tpk'}),
    chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'P',wa_token:'T',...client};
  const real=globalThis.fetch;
  globalThis.fetch=async(url,o={})=>{
    const u=String(url),ai=x=>Response.json({candidates:[{content:{parts:[{text:typeof x==='string'?x:JSON.stringify(x)}]}}]});
    if(u.includes('generativelanguage')){
      const all=String(o.body||'');
      if(/understanding step/.test(all)){h.calls.push('intel');return h.intel==='down'?new Response('x',{status:503}):ai(h.intel||{});}
      const q=/latest message: \\"\\"\\"(.*?)\\"\\"\\"/i.exec(all)?.[1]||'';h.calls.push(q);
      const a=h.answer(q);return a==='down'?new Response('x',{status:503}):ai(typeof a==='string'?{known:true,answer:a,kind:'business'}:{known:false,answer:'',topic:'',kind:'business',...a});
    }
    if(u.startsWith('https://nc.test/api/v2/tables/tpk/'))return Response.json({list:packages,pageInfo:{isLastPage:true}});
    if(u.startsWith('https://nc.test/'))return Response.json({list:[],pageInfo:{isLastPage:true}});
    if(u.startsWith('https://graph.facebook.com/')){h.meta.push(JSON.parse(o.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){try{const j=JSON.parse(o.body);if(j.private)h.notes.push(j.content);}catch(e){}return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  h.done=()=>{globalThis.fetch=real;};
  h.say=async (t,type='text')=>{const r=await engineHandleAirIndia(env,c,7,{convId:'88',stage:'new',qualAnswers:{}},PHONE,'',t,type);if(r?.turn?.deliver)await r.turn.deliver();return r;};
  h.st=()=>JSON.parse(db.prepare('SELECT state_json FROM lt_airindia_state').get()?.state_json||'{}');
  h.rows=()=>h.st().opts.rows.map(r=>r.value);
  return h;
}
const LOUNGE={question:'Is there an airport lounge?',clear:false,topic:'airport lounge',kind:'business',intent:'other',options:[{title:'Child baggage',question:'What is the child baggage allowance?'},{title:'KALBA FARM STAY',question:'Kalba Farm Stay'}]};

describe('chat', ()=>{
  test('unknown → options once; then silent until one is picked; a pick is answered', async()=>{
    const h=chat({answer:q=>/child baggage/i.test(q)?'Children get 23 kg.':null,intel:LOUNGE});
    try{
      await h.say('menu');
      let r=await h.say('Is lounge there for us?');
      assert.equal(r.turn.text,'About *airport lounge* — which of these do you need? 👇');
      assert.deepEqual(h.rows(),['AIR:opt:0','TPORTAL:packages:3','AIR:agent','AIR:menu']);
      const list=h.meta.at(-1).interactive;
      assert.equal(list.type,'list');assert.equal(list.action.button,'See options');assert.equal(list.action.sections[0].rows[0].title,'Child baggage');
      assert.match(h.notes.at(-1),/Not answered by the bot.*Is lounge there[\s\S]*Child baggage · Kalba Farm Stay/);
      // Not a pick, still unknown: nothing at all, however often — no second list, no staff link.
      const n=h.meta.length;
      for(const t of ['lounge for two hours near gate','tell about lounge food','ok']) assert.deepEqual(await h.say(t),{silent:true,reason:'options-waiting'},t);
      assert.equal(h.meta.length,n);
      assert.match(h.notes.at(-1),/waiting for the customer to pick/);
      // Picked by its number: answered as its question; Chats keeps the title.
      r=await h.say('1');
      assert.equal(r.turn.text,'Children get 23 kg.');assert.equal(r.turn.historyUserText,'Child baggage');
      // A second tap in the same list still works, and a new unknown question gets options again.
      assert.equal((await h.say('AIR:opt:0')).turn.text,'Children get 23 kg.');
      assert.match((await h.say('Is lounge there for us?')).turn.text,/which of these/);
    }finally{h.done();}
  });
  test('while waiting, a question the bot knows is answered, and menu words work', async()=>{
    const h=chat({answer:q=>/timing/.test(q)?'We open at 9 AM.':null,intel:LOUNGE});
    try{
      await h.say('Is lounge there for us?');
      assert.equal((await h.say('what is your office timing?')).turn.text,'We open at 9 AM.');
      await h.say('Is lounge there for us?');
      assert.match((await h.say('menu')).turn.text,/How can I help/);
    }finally{h.done();}
  });
  test('understood on the second look: the plain question is answered straight away', async()=>{
    const h=chat({answer:q=>q==='Do you arrange airport pickup in Dubai?'?'Yes, from AED 120.':null,intel:{...LOUNGE,clear:true,question:'Do you arrange airport pickup in Dubai?'}});
    try{assert.equal((await h.say('arprt ninnu edukkan aal varumo sir')).turn.text,'Yes, from AED 120.');}finally{h.done();}
  });
  test('a refund or visa status: the right options, never a product list or a flight search', async()=>{
    const h=chat({intel:{options:[]}});
    try{
      let r=await h.say('refund for my ticket to dubai not received');
      assert.equal(r.turn.text,'About *a refund* — which of these do you need? 👇');
      assert.deepEqual(h.rows(),['AIR:mine','AIR:topic:manage','AIR:agent','AIR:menu']);
      assert.match((await h.say('AIR:mine')).turn.text,/couldn't find a booking|look up your bookings/);
      r=await h.say('Talk to an agent');assert.equal(r.turn.next,'human_handover');
    }finally{h.done();}
  });
  test('the AI down: the rules still understand', async()=>{
    const h=chat({answer:()=>'down',intel:'down'});
    try{
      const r=await h.say('how many kg can I carry?');
      assert.equal(r.turn.text,'About *baggage* — which of these do you need? 👇');
      assert.equal(h.rows()[0],'AIR:topic:baggage');assert.ok(!h.calls.includes('intel'));
    }finally{h.done();}
  });
  test('an option with no answer after all goes to the team, not in circles', async()=>{
    const h=chat({intel:LOUNGE});
    try{
      await h.say('Is lounge there for us?');
      assert.equal((await h.say('AIR:opt:0')).turn.text,'Our team will connect with you about *Child baggage* shortly 🙏');
      assert.match(h.notes.at(-1),/picked "Child baggage"/);
      await h.say('AIR:topic:baggage');assert.match(h.notes.at(-1),/asked about 🧳 Baggage/);
    }finally{h.done();}
  });
  test('in the middle of a booking: Continue booking comes first and carries on', async()=>{
    const h=chat({intel:LOUNGE});
    try{
      await h.say('AIR:newtrip');
      assert.match((await h.say('is lounge access there?')).turn.text,/airport lounge/);
      assert.equal(h.rows()[0],'AIR:continue');assert.equal(h.st().step,'form');
      assert.equal((await h.say('lounge please')).silent,true);
      assert.match((await h.say('AIR:continue')).turn.text,/where from/i);
    }finally{h.done();}
  });
  test('personal messages and "ok" get no options; switched off → silent as before', async()=>{
    const h=chat({answer:()=>({kind:'personal'}),intel:LOUNGE});
    try{await h.say('menu');assert.deepEqual(await h.say('happy birthday to your son'),{silent:true,reason:'personal'});
      h.answer=()=>null;assert.equal((await h.say('ok')).silent,true);
      h.intel={kind:'personal'};assert.deepEqual(await h.say('see this funny video friends'),{silent:true,reason:'personal'});}finally{h.done();}
    const off=chat({intel:LOUNGE,client:{lt_airindia_smart_options:false}});
    try{await off.say('menu');assert.deepEqual(await off.say('Is lounge there for us?'),{silent:true,reason:'not-in-scope'});assert.ok(!off.calls.includes('intel'));}finally{off.done();}
  });
});

describe('finding the right part of what is saved', ()=>{
  const filler=(k,n)=>Array.from({length:n},(_,i)=>`${k} paragraph ${i} about our team, our values and our story in the city.`).join('\n');
  test('a long prompt: the start stays, and the part about the question is found wherever it is', ()=>{
    const long=`You are Asha from ABC Travels.\n${filler('Intro',300)}\n## Luggage rules\nEconomy fares include 30 kg checked bags.\n${filler('Outro',300)}`;
    for(const q of ['how many kg can I carry?','ലഗേജ് എത്ര കൊണ്ടുപോകാം','baggage?']){
      const t=airPickText(long,q,4000);
      assert.ok(t.length<=4000);
      assert.match(t,/^You are Asha/);
      assert.match(t,/## Luggage rules\nEconomy fares include 30 kg/,q);
    }
    assert.equal(airPickText('short','x',100),'short');
  });
  test('a question and the answer on the next line stay together', ()=>{
    const t=airPickText(`${filler('A',100)}\nQ: Do you have a lounge at Kochi?\nA: Yes, AED 90 for three hours.\n${filler('B',100)}`,'lounge in kochi?',1500);
    assert.match(t,/A: Yes, AED 90/);
  });
  test('the closest items, by name first', ()=>{
    const rows=[{title:'Dubai City Tour',detail:'Burj Khalifa'},{title:'Kalba Farm Stay',detail:'bbq'},{title:'Musandam Dhow Cruise',detail:'boat with lunch'}];
    assert.equal(airClosestItems(rows,'is lunch there in musandam trip?')[0].title,'Musandam Dhow Cruise');
    assert.deepEqual(airClosestItems(rows,'hello there'),[]);
  });
  test('everything saved as knowledge is read, not only the short summary', ()=>{
    const k=airFullKb({kb_summary:'## LINKS\n- https://a.test',kb_text:'Full text',kb_entries:'[{"question":"Lounge?","answer":"AED 90"}]'});
    assert.match(k,/a\.test[\s\S]*Q: Lounge\? A: AED 90[\s\S]*Full text/);
    assert.equal(airFullKb({kb_summary:'same',kb_text:'same',kb_entries:'bad'}),'same');
  });
});

describe('voice notes and several questions', ()=>{
  const UNREAD="(SYSTEM NOTE — NOT THE CUSTOMER'S WORDS: the customer sent a voice note but transcription failed.)";
  test('a transcript reaches the AI with the right knowledge, far down a long knowledge base', async()=>{
    let body='';
    const h=chat({client:{kb_summary:'We sell trips.',kb_text:'General line about us.\n'.repeat(1500)+'Airport lounge at Kochi: AED 90 for three hours.'},answer:()=>'The Kochi lounge is AED 90.'});
    const f=globalThis.fetch;globalThis.fetch=(u,o)=>{if(String(u).includes('generativelanguage'))body=String(o.body);return f(u,o);};
    try{
      const r=await h.say('chetta kochi airport lounge inu ethra aakum','voice');
      assert.equal(r.turn.text,'The Kochi lounge is AED 90.');
      assert.match(body,/AED 90 for three hours/);
    }finally{globalThis.fetch=f;h.done();}
  });
  test('one that cannot be heard: a reply with options and a team note, once; an option still works', async()=>{
    const h=chat();
    try{
      const r=await h.say(UNREAD,'voice');
      assert.match(r.turn.text,/Our team will listen/);
      assert.equal(h.meta.length,1);
      assert.ok(h.notes.some(n=>/could not be transcribed/.test(n)));
      assert.equal(h.calls.length,0,'no AI guess about audio nobody heard');
      assert.ok(h.rows().includes('AIR:cat:packages'),h.rows().join());
      assert.equal((await h.say(UNREAD,'voice')).silent,true,'not twice');
      assert.ok((await h.say('AIR:cat:packages')).turn);
    }finally{h.done();}
  });
  test('handed over to the team: no reply to a voice note nobody could hear', async()=>{
    const h=chat();
    try{
      const r=await engineHandleAirIndia(h.env,{Id:7,industry:'travel',client_name:'ABC',lt_chat_style:'airindia'},7,{convId:'88',stage:'human_handover',qualAnswers:{}},PHONE,'',UNREAD,'voice');
      assert.equal(r.silent,true);
    }finally{h.done();}
  });
  test('two questions, one answered: the answer, and the rest goes to the team', async()=>{
    const h=chat({answer:()=>({known:true,answer:'Visa is AED 350.\nIt takes 3 days.',missing:'lounge price'})});
    try{
      const r=await h.say('visa price, how long, and lounge price?','voice');
      assert.match(r.turn.text,/^Visa is AED 350\.\nIt takes 3 days\.\n/);
      assert.match(r.turn.text,/lounge price/);
      assert.ok(h.notes.some(n=>/please reply about \*lounge price\*/.test(n)));
    }finally{h.done();}
  });
  test('while options wait, a question understood on the second look is still answered', async()=>{
    const h=chat({answer:q=>q==='What is the child fare?'?'Kids under 2 pay 10%.':null,intel:LOUNGE});
    try{
      await h.say('is there a lounge at the airport?');
      h.intel={question:'What is the child fare?',clear:true,topic:'child fare',kind:'business',intent:'flight',options:[]};
      assert.equal((await h.say('chinna pasanga ku evlo?','voice')).turn?.text,'Kids under 2 pay 10%.');
    }finally{h.done();}
  });
  test('the AI down: the item they named is among the options', async()=>{
    const h=chat({answer:()=>'down',intel:'down'});
    try{
      const r=await h.say('is bbq allowed at the kalba place for 20 people?');
      // Opened straight away, or one tap away — never silence.
      assert.ok(r.turn,JSON.stringify(r));
      assert.match(JSON.stringify(h.meta)+JSON.stringify(h.st()),/Kalba Farm Stay/);
    }finally{h.done();}
  });
});

test('a voice note is transcribed with the listed item names as a hint', async()=>{
  const real=globalThis.fetch;let asked='';
  globalThis.fetch=async(url,o={})=>{
    const u=String(url);
    if(u==='https://cdn.test/v.ogg')return new Response(new Uint8Array(20000),{headers:{'content-type':'audio/ogg'}});
    if(u.startsWith('https://nc.test/api/v2/tables/tpk/'))return Response.json({list:[{Id:3,client_id:'7',name:'Kalba Farm Stay',status:'active'}]});
    if(u.includes('generativelanguage')){asked=String(o.body).replace(/"data":"[^"]*"/,'');return Response.json({candidates:[{content:{parts:[{text:'kalba farm stay price?'}]}}]});}
    return new Response('{}',{status:404});
  };
  try{
    const env={GEMINI_API_KEY:'k',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',DB:{prepare:()=>({bind(){return this;},all:async()=>({results:[]}),first:async()=>null,run:async()=>({meta:{}})})}};
    const c={Id:7,industry:'travel',client_name:'ABC',lt_chat_style:'airindia',ta_table_ids:JSON.stringify({packages:'tpk'})};
    assert.equal(await engineResolveUserText(env,c,'voice','https://cdn.test/v.ogg',''),'kalba farm stay price?');
    assert.match(asked,/Kalba Farm Stay/);
  }finally{globalThis.fetch=real;}
});
