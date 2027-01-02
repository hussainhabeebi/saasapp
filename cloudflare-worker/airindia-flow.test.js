// Airindia chat style (Travel Settings → 🧭 Chat Style): greeting + Menu → Booking → Travel Details
// form → checkout link on the portal; AI side answers (2 lines, prompt/KB only) or silence.
import './fixed-clock.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineHandleAirIndia, airFormSubmitted, ltTravelSettingsNormalize } from './worker.js';
import { airParseTyped, airCleanDetails, airMissing, airPortalLink, airDecide, airTapValue, airParseAiReply, airTwoLines, airSameQuestion, airHandoverText,
  airFormFlowJson, airBuildAiPrompt, airWelcomeText, AIR_FORM_SCREEN } from './airindia-flow.js';

const TODAY=new Date('2026-11-30T10:00:00Z');

describe('travel details', ()=>{
  test('typed replies to the text form', ()=>{
    assert.deepEqual(airParseTyped('CCJ to DXB, 5 Dec 2026, 1 adult 1 child', TODAY), {origin:'CCJ',destination:'DXB',date:'2026-12-05',adults:1,children:1,infants:0});
    assert.deepEqual(airParseTyped('1. Ccj\n2. Dxb\n3. Dec 5 2026\n4. 2\n5. 0\n6. 1', TODAY), {origin:'CCJ',destination:'DXB',date:'2026-12-05',adults:2,children:0,infants:1});
    assert.equal(airParseTyped('Origin: Kozhikode\nDestination: Dubai\nDate: 5/12/2026\n2 adults', TODAY).adults, 2);
    assert.equal(airParseTyped('what is the baggage allowance?', TODAY), null);
    assert.equal(airParseTyped('do you fly ccj to dxb?', TODAY), null, 'a question, not details');
  });
  test('form answers: DatePicker timestamp, counts, infants never more than adults', ()=>{
    const f=airCleanDetails({origin:'ccj',destination:'dxb',date:String(Date.UTC(2026,11,5)),adults:'1',children:'0',infants:'3'}, TODAY);
    assert.deepEqual(f, {origin:'CCJ',destination:'DXB',date:'2026-12-05',adults:1,children:0,infants:1});
    assert.deepEqual(airMissing(f, TODAY), []);
    assert.deepEqual(airMissing(airCleanDetails({origin:'ccj',destination:'ccj',date:'2026-11-01'}, TODAY), TODAY), ['same','date_past']);
    assert.deepEqual(airMissing(airCleanDetails({}, TODAY), TODAY), ['origin','destination','date']);
  });
  test('portal link: placeholders or query parameters; https only', ()=>{
    const f={origin:'CCJ',destination:'DXB',date:'2026-12-05',adults:2,children:1,infants:0};
    assert.equal(airPortalLink('https://book.example.com/flights', f), 'https://book.example.com/flights?origin=CCJ&destination=DXB&date=2026-12-05&adults=2&children=1&infants=0&source=whatsapp');
    assert.equal(airPortalLink('https://x.com/s/{origin}-{destination}?d={date}&a={adults}&c={children}', f), 'https://x.com/s/CCJ-DXB?d=2026-12-05&a=2&c=1');
    assert.equal(airPortalLink('http://insecure.com', f), '');
    assert.equal(airPortalLink('', f), '');
  });
  test('the WhatsApp form has the six Travel Details fields', ()=>{
    const j=airFormFlowJson(), form=j.screens[0].layout.children[0];
    assert.equal(j.data_api_version, '3.0', 'an endpoint form must declare it or Meta will not publish it');
    assert.deepEqual(j.routing_model, {TRAVEL_DETAILS:['SUCCESS'],SUCCESS:[]});
    assert.deepEqual(form['init-values'], {adults:'1',children:'0',infants:'0'});
    assert.equal(j.screens[0].id, AIR_FORM_SCREEN);
    assert.equal(j.screens[0].title, 'Travel Details');
    assert.deepEqual(form.children.filter(x=>x.name).map(x=>x.label), ['Origin','Destination','Departure Date','Return Date (optional)','Adults (12+ yrs)','Children (2–11 yrs)','Infants (<2 yrs)']);
    assert.equal(form.children.at(-1)['on-click-action'].name, 'data_exchange');
  });
});

describe('decisions', ()=>{
  test('greeting, menu taps, typed words', ()=>{
    assert.equal(airDecide(null,'anything').type, 'welcome', 'a new chat gets the greeting');
    assert.equal(airDecide(null,'AIR:book').type, 'form', '…unless it taps an earlier option');
    assert.equal(airDecide({step:'form'},'Hi').type, 'welcome');
    assert.equal(airDecide({step:'menu'},'✈️ Booking').type, 'booking');
    assert.equal(airDecide({step:'menu'},'Booking').type, 'booking');
    assert.equal(airDecide({step:'booking'},'Book a flight').type, 'form');
    assert.deepEqual(airDecide({step:'menu'},'AIR:topic:baggage'), {type:'topic',key:'baggage'});
    assert.equal(airDecide({step:'menu'},'talk to agent').type, 'agent');
    assert.equal(airDecide({step:'menu'},'talk to agent',{human:false}).type, 'ai');
    assert.equal(airDecide({step:'form'},'CCJ to DXB 5 Dec',{today:TODAY}).type, 'details');
    assert.equal(airDecide({step:'menu'},'Is there a lounge?').type, 'ai');
  });
  test('the same out-of-scope question, asked again', ()=>{
    assert.equal(airSameQuestion('is the lounge open at night?','Is the lounge open at night??'), true);
    assert.equal(airSameQuestion('lounge open at night?','is the lounge open at night'), true);
    assert.equal(airSameQuestion('do you sell travel insurance?','can I bring my cat on board'), false);
    assert.equal(airSameQuestion('',''), false);
    assert.equal(airTapValue('📋 Main menu'), 'AIR:menu');
  });
  test('AI replies: a few short lines at most, unknown when empty', ()=>{
    assert.deepEqual(airParseAiReply('{"known":true,"answer":"Line 1\\nLine 2\\nLine 3","book":false,"agent":false}'), {known:true,answer:'Line 1\nLine 2\nLine 3',topic:'',kind:'business',clarify:'',options:[],book:false,agent:false});
    const unclear=airParseAiReply('{"known":false,"answer":"","kind":"unclear","clarify":"Is this about a trip you\'re planning? 🙂","options":["Yes, a trip","Visa","Something else","Too many"]}');
    assert.equal(unclear.kind,'unclear');
    assert.deepEqual(unclear.options,['Yes, a trip','Visa','Something else']);
    assert.equal(airParseAiReply('{"known":false,"answer":"","kind":"unclear"}').kind,'business','no question to ask → treated as business');
    assert.equal(airParseAiReply('{"known":false,"answer":"","kind":"personal"}').kind,'personal');
    assert.equal(airParseAiReply('{"known":false,"answer":"","topic":"Canton Fair details.","book":false,"agent":false}').topic, 'Canton Fair details');
    assert.equal(airParseAiReply('{"known":true,"answer":""}').known, false);
    assert.equal(airParseAiReply('{"known":false,"answer":"x"}').known, false);
    assert.equal(airParseAiReply('nope'), null);
    assert.equal(airTwoLines('a\n\nb\nc'), 'a\nb');
    assert.equal(airParseAiReply('{"known":true,"answer":"1\\n2\\n3\\n4\\n5"}').answer, '1\n2\n3\n4', 'several questions: one line each, four at most');
    assert.ok(airTwoLines('Economy fares include 30 kg checked baggage and 7 kg cabin baggage on all routes. '.repeat(5)).length<=221, 'kept short');
    const p=airBuildAiPrompt({text:'baggage?',agency:'ABC',kb:'Economy: 30 kg checked baggage.',today:TODAY});
    assert.match(p.system, /Economy: 30 kg/);
    assert.match(p.system, /ONE short, casual sentence/);
    assert.match(p.system, /Never say you are a bot/);
    assert.equal(airWelcomeText('ABC Travels','Maya'), "Hi 👋 I'm Maya from *ABC Travels*. How can I help you today?\nTap *Menu* or just type your question.");
  });
  test('settings', ()=>{
    const n=ltTravelSettingsNormalize({lt_chat_style:'airindia',lt_airindia_office_hours:false,lt_airindia_smart_options:false,lt_airindia_portal_url:'https://book.example.com',lt_airindia_bot_name:'  Maya '});
    assert.equal(n.lt_chat_style, 'airindia');
    assert.equal(n.lt_airindia_portal_url, 'https://book.example.com');
    assert.equal(n.lt_airindia_bot_name, 'Maya');
    assert.equal(ltTravelSettingsNormalize({lt_airindia_portal_url:'javascript:alert(1)'}).lt_airindia_portal_url, '');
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

test('worker: greeting → Booking → form → portal; short answers; out of scope → silent', async()=>{
  const env={DB:new D1Database(),GEMINI_API_KEY:'k',AIRINDIA_FLOW_DELAY_MS:5,AIRINDIA_NUDGE_GAP_MS:0},realFetch=globalThis.fetch,meta=[],chatwoot=[],prompts=[];
  let aiReply=null;
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com')){prompts.push(String(opts.body||''));return Response.json({candidates:[{content:{parts:[{text:typeof aiReply==='string'?aiReply:JSON.stringify(aiReply)}]}}]});}
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){const b=opts.body;chatwoot.push({url:u,body:typeof b==='string'?b:(b?.get?String(b.get('content')||''):'')});return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    const c={Id:9,industry:'travel',client_name:'ABC Travels',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,lt_airindia_smart_options:false,lt_airindia_portal_url:'https://book.abc.test/flights',
      kb_summary:'Economy fares include 30 kg checked baggage.',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const phone='+919800000009',state={convId:'77',stage:'new'};
    assert.equal(await engineHandleAirIndia(env,{...c,lt_chat_style:''},9,state,phone,'','hi','text'), null, 'off by default');
    assert.equal(await engineHandleAirIndia(env,c,9,state,phone,'','stop','text'), null, 'opt-out keeps its own path');

    let r=await engineHandleAirIndia(env,c,9,state,phone,'','menu','text');
    assert.equal(r.turn.text, 'Hi 👋 Welcome to *ABC Travels*! How can I help you today?\nTap *Menu* or just type your question.');
    await r.turn.deliver();
    let list=meta.at(-1).interactive;
    assert.equal(list.type,'list');
    assert.equal(list.action.button,'Menu');
    assert.deepEqual(list.action.sections[0].rows.map(x=>x.id), ['AIR:booking','AIR:topic:baggage','AIR:topic:checkin','AIR:topic:manage','AIR:agent']);
    assert.equal(prompts.length, 0, 'greeting: no AI call');

    r=await engineHandleAirIndia(env,c,9,state,phone,'','AIR:booking','text');
    assert.equal(r.turn.text, 'Sure! What would you like to do? 👇');

    // Book a flight: no form keys on the server → the questions go as a message.
    r=await engineHandleAirIndia(env,c,9,state,phone,'','AIR:book','text');
    await r.turn.deliver();
    assert.equal(r.turn.text, 'Sure 😊 Just send me where from, where to, the date and how many are travelling.\nE.g. _CCJ to DXB, 5 Dec, 1 adult_');

    // A question in between: a short answer from the KB now, the current step (the form) again
    // 5 seconds later as the next message.
    aiReply={known:true,answer:'Economy fares include *30 kg* checked baggage.',book:false,agent:false};
    r=await engineHandleAirIndia(env,c,9,state,phone,'','how much baggage can I take?','text');
    assert.equal(r.turn.text, 'Economy fares include *30 kg* checked baggage.');
    let cw=chatwoot.length;
    await r.turn.deliver();
    const sent=chatwoot.slice(cw).map(x=>x.body).join('\n');
    assert.ok(sent.indexOf('30 kg')>=0 && sent.indexOf('30 kg')<sent.indexOf('where from'), 'answer first, then the form again');

    // In the middle of a booking (the travel details step) the flow never stops: an unknown
    // question gets a short nudge, the team a note, and the step comes again at once.
    aiReply={known:false,answer:'',topic:'night lounge',kind:'business',book:false,agent:false};
    cw=chatwoot.length;
    r=await engineHandleAirIndia(env,c,9,state,phone,'','is the lounge open at night?','text');
    assert.equal(r.turn.text, "I'll check that with our team 🙏 Let's continue with your booking 👇");
    await r.turn.deliver();
    const inFlow=chatwoot.slice(cw).map(x=>x.body).join('\n');
    assert.match(inFlow, /Asked during the booking, not answered by the bot.*lounge/);
    assert.ok(inFlow.indexOf('continue with your booking')<inFlow.indexOf('where from'), 'then the step again');
    // Personal chat during the booking: still back to the flow, no team note.
    aiReply={known:false,answer:'',kind:'personal',book:false,agent:false};
    r=await engineHandleAirIndia(env,c,9,state,phone,'','haha my brother says hi','text');
    // Waiting for the travel details: just the form again (one message, no separate nudge).
    cw=chatwoot.length;
    assert.equal(r.turn.text, '');
    await r.turn.deliver();
    assert.match(chatwoot.slice(cw).map(x=>x.body).join('\n')+JSON.stringify(meta.slice(-1)), /where from|Book now/);
    aiReply={known:true,answer:'Yes, 30 kg checked baggage.',book:false,agent:false};
    r=await engineHandleAirIndia(env,c,9,state,phone,'','and baggage?','text');
    assert.equal(r.turn.text, 'Yes, 30 kg checked baggage.');
    await r.turn.deliver();

    // Outside a booking (the menu): business but unknown → silent + note; personal → silent;
    // unclear → strict: no clarifying question, silent + note.
    const p2='+971500000099';
    await engineHandleAirIndia(env,c,9,state,p2,'','menu','text');
    aiReply={known:false,answer:'',topic:'night lounge',kind:'business',book:false,agent:false};
    cw=chatwoot.length;
    r=await engineHandleAirIndia(env,c,9,state,p2,'','is the lounge open at night?','text');
    assert.deepEqual(r, {silent:true,reason:'not-in-scope'});
    assert.match(chatwoot.slice(cw).map(x=>x.body).join('\n'), /Not answered by the bot.*lounge.*topic: night lounge/);
    aiReply={known:false,answer:'',kind:'personal',book:false,agent:false};
    cw=chatwoot.length;
    r=await engineHandleAirIndia(env,c,9,state,p2,'','good morning bro, sent you the photos from the wedding','text');
    assert.deepEqual(r, {silent:true,reason:'personal'});
    assert.match(chatwoot.slice(cw).map(x=>x.body).join('\n'), /Personal \/ unrelated message/);
    aiReply={known:false,answer:'',kind:'unclear',clarify:"Is this about a trip you're planning? 🙂",options:['Yes, a trip','Visa','Something else'],book:false,agent:false};
    r=await engineHandleAirIndia(env,c,9,state,p2,'','can you help me with something','text');
    assert.deepEqual(r, {silent:true,reason:'not-in-scope'});
    // A voice note that couldn't be transcribed, a photo or a file: no reply at all (never the
    // normal bot's "voice notes aren't coming through…"), a note for the team.
    const nPrompts=prompts.length;
    for(const [txt,type] of [["(SYSTEM NOTE — NOT THE CUSTOMER'S WORDS: the customer sent a voice note but transcription failed due to a technical issue.)",'voice'],
      ["(SYSTEM NOTE — NOT THE CUSTOMER'S WORDS: the customer's voice note was too short/silent to transcribe.)",'voice'],['a photo of a passport','image'],['ticket.pdf','document']]){
      cw=chatwoot.length;
      r=await engineHandleAirIndia(env,c,9,{...state,convId:77},p2,'',txt,type);
      assert.deepEqual(r, {silent:true,reason:'unreadable'}, type);
      assert.match(chatwoot.slice(cw).map(x=>x.body).join('\n'), /the bot did not reply/, type);
    }
    assert.equal(prompts.length, nPrompts, 'no AI call for unreadable media');
    // A greeting is always answered: the welcome + Menu on a new chat, a short hello after that.
    const g1='+971500000123',say=t=>engineHandleAirIndia(env,c,9,{...state,convId:77},g1,'',t,'text');
    r=await say('Good evening');
    assert.match(r.turn.text, /^Good evening 👋 Welcome to \*ABC Travels\*!/);
    await r.turn.deliver();
    assert.equal(meta.at(-1).interactive.action.button,'Menu');
    for(const [t,back] of [['Hi','Hi 👋'],['hello','Hello 👋'],['Hlo','Hi 👋'],['salam','Wa alaikum assalam 👋']]) assert.equal((await say(t)).turn.text, `${back} How can I help? Tap *Menu* or just ask.`, t);
    // The day after: the welcome again.
    env.DB.db.prepare(`UPDATE lt_airindia_state SET state_json=? WHERE phone=?`).run(JSON.stringify({step:'menu',at:Date.now()-13*3600000}),g1);
    assert.match((await say('Hi')).turn.text, /^Hi 👋 Welcome to/);
    // Only an unknown question is skipped.
    aiReply={known:false,answer:'',topic:'night lounge',kind:'business',book:false,agent:false};
    assert.deepEqual(await say('is the lounge open at night?'), {silent:true,reason:'not-in-scope'}, 'unknown: still silent');
    assert.match((await say('Hi')).turn.text, /^Hi 👋 How can I help/, 'answered after a skipped question too');
    aiReply={known:true,answer:'Economy fares include *30 kg* checked baggage.',book:false,agent:false};
    r=await say('how much baggage can I take?');
    assert.doesNotMatch(r.turn.text, /👋/, 'already greeted');
    // In the middle of a booking: the greeting back, then the same step again.
    await say('AIR:book');
    r=await say('Hi');
    assert.equal(r.turn.text,'Hi 👋');
    cw=chatwoot.length;
    await r.turn.deliver();
    assert.match(chatwoot.slice(cw).map(x=>x.body).join('\n'), /Hi 👋[\s\S]*where from/);
    // Once the chat is with the team, nothing from the bot.
    assert.deepEqual(await engineHandleAirIndia(env,c,9,{...state,stage:'human_handover'},phone,'','hi','text'), {silent:true});
    await engineHandleAirIndia(env,c,9,state,phone,'','AIR:book','text');

    // A new message within the 5 seconds cancels the delayed flow message.
    const slow={...env,AIRINDIA_FLOW_DELAY_MS:40};
    aiReply={known:true,answer:'Yes, 30 kg.',book:false,agent:false};
    r=await engineHandleAirIndia(slow,c,9,state,phone,'','baggage?','text');
    const pending=r.turn.deliver();
    await new Promise(res=>setTimeout(res,5));
    await engineHandleAirIndia(slow,c,9,state,phone,'','AIR:book','text');
    cw=chatwoot.length;
    await pending;
    assert.equal(chatwoot.slice(cw).length, 0, 'superseded: no extra flow message');

    // Typed details, all there → searched straight away (no "Shall I check?" card); with no live
    // flights connected → the portal with the search filled in.
    r=await engineHandleAirIndia(env,c,9,state,phone,'','Kozhikode to Dubai, 5 Feb 2027, 2 adults','text');
    assert.equal(r.turn.qualAnswers.destination, 'DXB', 'place names become airport codes');
    assert.equal(r.turn.qualAnswers.travel_date, '2027-02-05');
    assert.equal(r.turn.tripRequest.complete, true);
    await r.turn.deliver();
    assert.ok(!meta.some(m=>m.interactive?.header?.text==='✈️ Your trip'),'no confirm card');
    const cta=meta.at(-1).interactive;
    assert.equal(cta.type, 'cta_url');
    assert.equal(cta.action.parameters.display_text, 'Continue booking');
    assert.equal(cta.action.parameters.url, 'https://book.abc.test/flights?origin=CCJ&destination=DXB&date=2027-02-05&adults=2&children=0&infants=0&source=whatsapp');

    // A topic tap is answered even when the KB has nothing (it's a flow tap).
    aiReply={known:false,answer:'',book:false,agent:false};
    r=await engineHandleAirIndia(env,c,9,state,phone,'','AIR:topic:manage','text');
    assert.equal(r.turn.text, 'Our staff will share the details shortly 🙏');
    await r.turn.deliver();

    // "I want a ticket to Dubai" → straight to the form.
    aiReply={known:false,answer:'',book:true,agent:false};
    r=await engineHandleAirIndia(env,c,9,state,phone,'','I want a ticket to dubai next week','text');
    assert.match(r.turn.text, /^Calicut \(CCJ\) → Dubai, nice 👍\nWhich date are you travelling\?/);

    // Talk to an agent → "our staff will call you", handed to the team.
    r=await engineHandleAirIndia(env,c,9,state,phone,'','talk to agent','text');
    assert.equal(r.turn.text, 'Sure 👍 Our staff will call you shortly 📞');
    assert.equal(r.turn.next, 'human_handover');
    await r.turn.deliver();
    assert.ok(chatwoot.some(x=>x.url.endsWith('/labels')), 'human-requested label');
    // Malayalam customer, or the agency's own handover message.
    assert.equal(airHandoverText('ml'), 'ശരി 👍 ഞങ്ങളുടെ സ്റ്റാഫ് ഉടൻ വിളിക്കും 📞');
    r=await engineHandleAirIndia(env,{...c,lt_airindia_handover_text:'Nammude staff ippo vilikkum 📞'},9,state,phone,'','talk to agent','text');
    assert.equal(r.turn.text, 'Nammude staff ippo vilikkum 📞');

    // No portal link saved: the details go to the team.
    await engineHandleAirIndia(env,c,9,state,phone,'','AIR:book','text');
    r=await engineHandleAirIndia(env,{...c,lt_airindia_portal_url:''},9,state,phone,'','CCJ to DXB 5 Feb 2027','text');
    assert.equal(r.turn.next, 'human_handover');
    assert.equal(r.turn.text, 'Sure 👍 Our staff will call you shortly 📞');
  }finally{ globalThis.fetch=realFetch; }
});

test('worker: the Travel Details form uses the inbox\'s WhatsApp credentials and registers the key on the phone number', async()=>{
  // A real key pair: the setup checks the two keys belong together before calling Meta.
  const kp=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['encrypt','decrypt']);
  const pemOf=(label,buf)=>`-----BEGIN ${label}-----\n${btoa(String.fromCharCode(...new Uint8Array(buf))).match(/.{1,64}/g).join('\n')}\n-----END ${label}-----`;
  const pubPem=pemOf('PUBLIC KEY',await crypto.subtle.exportKey('spki',kp.publicKey));
  // Saved with its line breaks lost (one line) — the key Meta gets is still the exact PEM.
  const env={DB:new D1Database(),NATIVE_FORMS_PUBLIC_KEY_PEM:pubPem.replace(/\n/g,' '),NATIVE_FORMS_PRIVATE_KEY_PEM:pemOf('PRIVATE KEY',await crypto.subtle.exportKey('pkcs8',kp.privateKey)),META_APP_SECRET:'s',WORKER_BASE_URL:'https://w.test'};
  const realFetch=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    calls.push({u,method:opts.method||'GET',body:opts.body});
    if(u.includes('/whatsapp_business_encryption'))return Response.json({success:true});
    if(u.endsWith('/WABA9/flows'))return Response.json({id:'FLOW77'});
    if(u.endsWith('/FLOW77/assets'))return Response.json({success:true,validation_errors:[]});
    if(u.endsWith('/FLOW77/publish'))return Response.json({success:true});
    if(u.includes('/PHONE9/messages'))return Response.json({messages:[{id:'m1'}]});
    if(u.startsWith('https://cw.test/'))return new Response('{"id":1}');
    return new Response('{}',{status:404});
  };
  try{
    // No client-level wa_* fields: WhatsApp connect stored them per inbox.
    const c={Id:11,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,lt_airindia_smart_options:false,chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',
      meta_channel_credentials:JSON.stringify([{inbox_id:'5',waba_id:'WABA9',wa_phone_id:'PHONE9',wa_token:'TOK9'}])};
    const phone='+919778488122',state={convId:'99',stage:'new'};
    await engineHandleAirIndia(env,c,11,state,phone,'5','menu','text');
    const r=await engineHandleAirIndia(env,c,11,state,phone,'5','✈️ Book a flight','text');
    await r.turn.deliver();
    assert.equal(r.turn.text, 'Sure 😊 Tap *Book now* and fill in your travel details.');
    assert.ok(calls.some(x=>x.u.endsWith('/PHONE9/whatsapp_business_encryption')), 'key registered on the phone number');
    const keyCall=calls.find(x=>x.u.endsWith('/PHONE9/whatsapp_business_encryption'));
    assert.equal(new URLSearchParams(String(keyCall.body)).get('business_public_key'), pubPem, 'the exact PEM layout Meta accepts');
    assert.ok(!calls.some(x=>x.u.includes('/WABA9/whatsapp_business_encryption')), 'never on the WABA');
    const send=calls.find(x=>x.u.endsWith('/PHONE9/messages'));
    const body=JSON.parse(send.body);
    assert.equal(body.interactive.type,'flow');
    assert.equal(body.interactive.action.parameters.flow_id,'FLOW77');
    assert.equal(body.interactive.action.parameters.flow_cta,'Book now');
    // The form is remembered for this WhatsApp account: the next customer gets it without a new setup.
    const created=calls.filter(x=>x.u.endsWith('/WABA9/flows')).length;
    await engineHandleAirIndia(env,c,11,state,'+919800000077','5','menu','text');
    const r2=await engineHandleAirIndia(env,c,11,state,'+919800000077','5','AIR:book','text');
    await r2.turn.deliver();
    assert.equal(calls.filter(x=>x.u.endsWith('/WABA9/flows')).length, created);
  }finally{ globalThis.fetch=realFetch; }
});

test('catalogue matching: names, keywords, destinations, misspellings; doubtful → options', async()=>{
  const { airMatchCatalogue } = await import('./airindia-flow.js');
  const E=[
    {source:'packages',id:'1',title:'DESERT SAFARI BUDGET',terms:['DESERT SAFARI BUDGET','DUBAI','safari']},
    {source:'packages',id:'2',title:'DESERT SAFARI PREMIUM',terms:['DESERT SAFARI PREMIUM','DUBAI']},
    {source:'packages',id:'3',title:'AIR TOMB KALBA FARM',terms:['AIR TOMB KALBA FARM','KALBA']},
    {source:'packages',id:'4',title:'Baku 4N/5D',terms:['Baku 4N/5D','Baku','azerbaijan']},
    {source:'visas',id:'11',title:'DUBAI Single Entry Visa',terms:['DUBAI Single Entry Visa','DUBAI']},
    {source:'visas',id:'12',title:'SALAM AIR SHARJAH Single Entry Visa',terms:['SALAM AIR SHARJAH Single Entry Visa','SALAM AIR SHARJAH']},
  ];
  const sure=t=>airMatchCatalogue(E,t)?.sure?.id, ask=t=>airMatchCatalogue(E,t)?.options?.map(o=>o.id);
  assert.equal(sure('Air Tomb Kalba Farm details please'),'3');
  assert.equal(sure('kalba fam'),'3');
  assert.equal(sure('dezert safari budget'),'1','misspelt but clear');
  assert.equal(sure('premium safari price'),'2');
  assert.equal(sure('azerbaijan trip price?'),'4','a package keyword');
  assert.equal(sure('sharjah'),'12','a place inside the name');
  assert.deepEqual(ask('DESERT SAFARI'),['1','2']);
  assert.deepEqual(ask('safri'),['1','2']);
  assert.deepEqual(ask('Dubai'),['1','2','11']);
  assert.equal(airMatchCatalogue(E,'kalbaa').typo,true);
  for(const t of ['hello','I want to book','what is the weather','Air Arabia baggage','package details pls']) assert.equal(airMatchCatalogue(E,t),null,t);
});

test('the welcome greets back the way the customer greeted', async()=>{
  const { airWelcomeText, airIsMenuWord } = await import('./airindia-flow.js');
  const w=t=>airWelcomeText('Tripcod','',t).split(' Welcome')[0];
  assert.equal(w('Good evening'),'Good evening 👋');
  assert.equal(w('gud morning sir'),'Good morning 👋');
  assert.equal(w('Assalamu alaikum'),'Wa alaikum assalam 👋');
  assert.equal(w('Hello'),'Hello 👋');
  assert.equal(w('heyy'),'Hey 👋');
  assert.equal(w('Hi'),'Hi 👋');
  assert.equal(w(''),'Hi 👋');
  for(const t of ['good evening sir','Good evening 🙏','hi bro 👋','salam']) assert.equal(airIsMenuWord(t),true,t);
  for(const t of ['good evening, I need a Dubai visa','hi what is the price']) assert.equal(airIsMenuWord(t),false,t);
});

test('greetings in an ongoing chat: airIsGreetingOnly / airChatOngoing', async()=>{
  const { airIsGreetingOnly, airChatOngoing, AIR_ONGOING_MS } = await import('./airindia-flow.js');
  for(const t of ['hi','heyy','Hello!','salam','good morning']) assert.equal(airIsGreetingOnly(t),true,t);
  for(const t of ['menu','Main menu','start','restart','hi I need a visa']) assert.equal(airIsGreetingOnly(t),false,t);
  const now=Date.parse('2026-12-14T16:00:00Z');
  assert.equal(airChatOngoing({t:now-60000},null,now),true);
  assert.equal(airChatOngoing(null,'2026-12-14T15:00:00Z',now),true);
  assert.equal(airChatOngoing({t:now-AIR_ONGOING_MS-1},'2026-12-13T01:00:00Z',now),false);
  assert.equal(airChatOngoing(null,null,now),false);
});

test('AI prompt: the item sent last is what the conversation is about', async()=>{
  const { airBuildAiPrompt } = await import('./airindia-flow.js');
  const p=airBuildAiPrompt({text:'This shows 30 December as the date for the trip',agency:'Tripcod',lastItem:'🏝️ *YEAR END FARM TRIP*\n📅 30 December\n💰 AED 150 per person'});
  assert.match(p.system,/What we just sent this customer[\s\S]*YEAR END FARM TRIP[\s\S]*refer to it/);
  assert.doesNotMatch(airBuildAiPrompt({text:'hi'}).system,/What we just sent/);
});

test('dates and numbers never pick a catalogue item: "This shows 30 December as the date for the trip"', async()=>{
  const { airMatchCatalogue } = await import('./airindia-flow.js');
  const E=[{source:'packages',id:'a',title:'ARMAENIA IN DECEMBER',terms:['ARMAENIA IN DECEMBER','Armenia']},
    {source:'visas',id:'v',title:'DUBAI 30 DAYS VISA',terms:['DUBAI 30 DAYS VISA','DUBAI']},
    {source:'packages',id:'f',title:'YEAR END FARM TRIP',terms:['YEAR END FARM TRIP','KHORFAKKAN']}];
  for(const t of ['This shows 30 December as the date for the trip','30 days','next friday','is it on 25 dec?']) assert.equal(airMatchCatalogue(E,t),null,t);
  assert.equal(airMatchCatalogue(E,'armenia december')?.sure?.id,'a');
  assert.equal(airMatchCatalogue(E,'dubai 30 days visa')?.sure?.id,'v');
  assert.equal(airMatchCatalogue(E,'khorfakkan')?.sure?.id,'f');
});

test('chat replies never send a catalogue item: "I will call back", "Oru meeting laan", "K"', async()=>{
  const { airMatchCatalogue, airIsChatReply } = await import('./airindia-flow.js');
  // The agency typed everyday words into the package's keywords.
  const E=[
    {source:'packages',id:'1',title:'DESERT SAFARI BUDGET PACKAGE',terms:['DESERT SAFARI BUDGET PACKAGE','DUBAI','call us','meeting point','black dunes','pick up and drop back'],
      keywords:['call us','meeting point','black dunes','pick up and drop back']},
    {source:'packages',id:'2',title:'Baku 4N/5D',terms:['Baku 4N/5D','Baku','azerbaijan','bbq'],keywords:['azerbaijan','bbq']},
  ];
  for(const t of ['I will call back','Oru meeting laan','Oru meeting laan I will call back','busy now','call later','K','ok sir','thanks'])
    assert.equal(airIsChatReply(t),true,t);
  for(const t of ['I will call back','Oru meeting laan','call me back later','in a meeting, will reach you'])
    assert.equal(airMatchCatalogue(E,t)?.sure,undefined,t);
  // A short keyword word alone is doubtful — asked, never sent.
  assert.equal(airMatchCatalogue(E,'bbq')?.sure,undefined);
  // Real product questions still match.
  for(const t of ['desert safari budget','Open aan','Dubai visa?','Baku trip','call me for desert safari price']) assert.equal(airIsChatReply(t),false,t);
  assert.equal(airMatchCatalogue(E,'desert safari budget price')?.sure?.id,'1');
  assert.equal(airMatchCatalogue(E,'azerbaijan trip')?.sure?.id,'2','a 5+ letter keyword is still clear');
  assert.equal(airMatchCatalogue(E,'Baku')?.sure?.id,'2');
});

test('typed flight details: brackets, day-only dates, return dates; flight questions are never silent', async(t)=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-10T08:00:00Z')}); // "25th" below is 25 Dec
  const { airParseTyped, airPortalLink } = await import('./airindia-flow.js');
  const T=new Date('2026-12-05T10:00:00Z');
  assert.deepEqual(airParseTyped('AUH to KUT ( Georgia) 25th  and return January 2nd',T),{origin:'AUH',destination:'KUT',date:'2026-12-25',adults:1,children:0,infants:0,returnDate:'2027-01-02'});
  assert.equal(airParseTyped('Kozhikode to Dubai on 12th back on 20th',T).returnDate,'2026-12-20');
  assert.equal(airParseTyped('AUH to KUT',T).date,'','a route without a date is kept — the date is asked');
  assert.equal(airParseTyped('How much is the flight ticket?',T),null);
  assert.equal(airPortalLink('https://b.test/f',{origin:'AUH',destination:'KUT',date:'2026-12-25',returnDate:'2027-01-02',adults:1,children:0,infants:0}),
    'https://b.test/f?origin=AUH&destination=KUT&date=2026-12-25&adults=1&children=0&infants=0&return_date=2027-01-02&source=whatsapp');

  const env={DB:new D1Database(),GEMINI_API_KEY:'k'},realFetch=globalThis.fetch,meta=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com'))return Response.json({candidates:[{content:{parts:[{text:'{"known":false,"answer":"","book":false,"agent":false}'}]}}]});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/'))return new Response('{"id":1}');
    return new Response('{}',{status:404});
  };
  try{
    const c={Id:12,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,lt_airindia_smart_options:false,lt_airindia_portal_url:'https://b.test/f',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const state={convId:'91',stage:'new'},phone='+971585435377';
    await engineHandleAirIndia(env,c,12,state,phone,'','menu','text');
    await engineHandleAirIndia(env,c,12,state,phone,'','AIR:book','text');
    // The screenshot's two messages, answered together.
    let r=await engineHandleAirIndia(env,c,12,state,phone,'','AUH to KUT ( Georgia) 25th  and return January 2nd\nHow much is the flight ticket?','text');
    assert.equal(r.turn.qualAnswers.return_date,'2027-01-02');
    assert.equal(r.turn.qualAnswers.trip_type,'round_trip');
    await r.turn.deliver();
    // Everything given → no confirm card: straight to the booking link (no live fares here).
    assert.equal(r.turn.text,"Here's your booking link for AUH → KUT, 25 Dec – return 2 Jan 👇\nTap *Continue booking* to see flights and pay.");
    assert.equal(meta.at(-1).interactive.type,'cta_url');
    // A flight question on its own is answered — never the out-of-scope silence.
    const p2='+971585435378';
    await engineHandleAirIndia(env,c,12,state,p2,'','menu','text');
    r=await engineHandleAirIndia(env,c,12,state,p2,'','How much is the flight ticket?','text');
    assert.match(r.turn.text,/^Sure ✈️\nWhere from, where to, and on which date\?/);
    // …and the reply to it is read as the details.
    r=await engineHandleAirIndia(env,c,12,state,p2,'','AUH to KUT 25th','text');
    assert.equal(r.turn.qualAnswers.travel_date,'2026-12-25');
    // A route typed from the menu (not after Book a flight) is read too; a missing date is asked.
    const p3='+971585435379';
    await engineHandleAirIndia(env,c,12,state,p3,'','menu','text');
    r=await engineHandleAirIndia(env,c,12,state,p3,'','AUH to KUT please','text');
    assert.equal(r.turn.text,"Abu Dhabi (AUH) → KUT, nice 👍\nWhich date are you travelling? (and the return date if it's a round trip 🙂)");
  }finally{ globalThis.fetch=realFetch; }
});

test('Airindia: where the customer is, is not where they want to go; "uk visa" is a place', async()=>{
  const {airWithoutHome,airPackagePick,airCatalogueAsk}=await import('./airindia-flow.js');
  const {ltVisaMatchRows}=await import('./live-travel-wa-menu.js');
  assert.doesNotMatch(airWithoutHome('packages from Dubai'),/Dubai/);
  assert.doesNotMatch(airWithoutHome('we are in dubai which packages you have'),/dubai/);
  assert.match(airWithoutHome('Dubai package'),/Dubai/);
  assert.equal(airPackagePick([{id:1,price:50}],'package for 2 persons').asked,false);
  assert.equal(airCatalogueAsk('cars'),'cars');
  assert.equal(airCatalogueAsk('we will come by car'),'');
  const V=[{title:'DUBAI Single Entry Visa',description:''}];
  assert.equal(ltVisaMatchRows(V,'uk visa').matched,false);
  assert.equal(ltVisaMatchRows([...V,{title:'UK Visit Visa',description:''}],'uk visa').rows.length,1);
});
