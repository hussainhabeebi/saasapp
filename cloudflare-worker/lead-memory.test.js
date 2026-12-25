// 🧠 Lead memory + offers (Ecommerce and General accounts): "Show me offers" is answered with the
// offers, known details are never asked again, and Customer Facts are amended after each message.
import test from 'node:test';
import assert from 'node:assert/strict';
import {lmIsOn,lmIsOfferAsk,lmOnFile,lmPromptBlock,lmUserPrompt,lmAmend,LM_MAX_FACTS} from './lead-memory.js';
import {engineBuildFaqSystemPrompt,engineRouteFlow,engineAmendLeadMemory} from './worker.js';

const cls=intent=>({intent, intentData:{}, sentiment:'Neutral', objectionCategory:'none', customerLanguage:'en', nextStage:null, confidence:1});

test('only Ecommerce and General accounts', ()=>{
  for(const industry of ['ecommerce','general','',undefined,'Printing']) assert.equal(lmIsOn({industry}), true, String(industry));
  for(const industry of ['travel','healthcare','education','real_estate','hospitality','saas_digital_marketing']) assert.equal(lmIsOn({industry}), false, industry);
  assert.equal(lmIsOn({industry:'general', hospitality_enabled:'Yes'}), false);
  assert.equal(lmPromptBlock({industry:'travel'}, {userText:'Show me offers', facts:['x'], lead:{}}), '');
});

test('offers asks, and what only looks like one', ()=>{
  for(const t of ['Show me offers','any offer?','Do you have any discounts','what are today\'s deals','Christmas offer details','promo code?','ഓഫർ ഉണ്ടോ','ऑफर क्या है','do you offer any discounts?'])
    assert.equal(lmIsOfferAsk(t), true, t);
  for(const t of ['Stop promotions','No offers please',"don't send me any more offers",'I am not interested in offers','What services do you offer?','what does Aiingo offer','what do you have to offer','Education','','it\'s a big deal'])
    assert.equal(lmIsOfferAsk(t), false, t);
});

test('the prompt: offers first, known details not asked again, real promotions listed', ()=>{
  const state={activeHistory:[], lead:{InterestedProduct:'CRM'}, qualAnswers:{'Your business?':'Education'}, customerFacts:['Runs online courses'], rqUserText:'Show me offers',
    lmPromos:[{code:'XMAS20', description:'20% off'}]};
  const sys=engineBuildFaqSystemPrompt({main_prompt:'Ask their industry first.', industry:'general'}, state, '', 'general', 'en', false, 'QUESTION');
  assert.match(sys, /Runs online courses/);
  assert.match(sys, /Your business\? → Education/);
  assert.match(sys, /DO NOT ASK AGAIN/);
  assert.match(sys, /OFFERS REQUEST — SHOW, DON'T ASK/);
  assert.match(sys, /XMAS20: 20% off/);
  const other=engineBuildFaqSystemPrompt({main_prompt:'x', industry:'general'}, {...state, rqUserText:'Education'}, '', 'general', 'en', false, 'QUESTION');
  assert.doesNotMatch(other, /OFFERS REQUEST/);
  const travel=engineBuildFaqSystemPrompt({main_prompt:'x', industry:'travel'}, state, '', 'travel', 'en', false, 'QUESTION');
  assert.doesNotMatch(travel, /OFFERS REQUEST|DO NOT ASK AGAIN|Already On File/);
  assert.deepEqual(lmOnFile(null, {}), []);
});

test('an offers ask is answered, not met with the next qualifying question', ()=>{
  const state={stage:'new', history:[], qualAnswers:{}, botMsgs:[]};
  const c={industry:'general', qual_questions:JSON.stringify(['What kind of business are you in?','What subject?'])};
  assert.equal(engineRouteFlow(c, state, 'Show me offers', cls('AFFIRMATIVE')).route, 'faq');
  const mid=engineRouteFlow(c, {...state, stage:'qual_0'}, 'Show me offers', cls('SHORT_NEUTRAL'));
  assert.equal(mid.route, 'faq'); assert.deepEqual(mid.qualAnswers, {});
  assert.equal(engineRouteFlow(c, state, 'ok', cls('AFFIRMATIVE')).route, 'qualify');
  assert.equal(engineRouteFlow({...c, industry:'real_estate'}, state, 'Show me offers', cls('AFFIRMATIVE')).route, 'qualify');
  assert.equal(engineRouteFlow(c, state, 'offers? call me', cls('WANTS_HUMAN')).route, 'human');
});

test('amending: adds, never wipes, keeps staff lines, caps', ()=>{
  const prior=JSON.stringify(['Business: education','Staff promised: call at 5']);
  assert.deepEqual(JSON.parse(lmAmend(prior, '```json\n{"facts":["Business: education","Runs online courses","runs online courses"]}\n```')),
    ['Staff promised: call at 5','Business: education','Runs online courses']);
  for(const bad of ['{"facts":[]}','One moment 🙏','',null,'{"facts":"x"}','["a"]']) assert.equal(lmAmend(prior, bad), null, String(bad));
  assert.equal(lmAmend('["A"]', '{"facts":["A"]}'), null);
  assert.equal(JSON.parse(lmAmend('[]', JSON.stringify({facts:Array.from({length:30},(_,i)=>'f'+i)}))).length, LM_MAX_FACTS);
  const h=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user', content:'m'+i+'.'}));
  assert.match(lmUserPrompt(h, [], 'older'), /older[\s\S]*Customer: m0\./);
  assert.doesNotMatch(lmUserPrompt(h, ['A']), /m0\./);
});

test('engineAmendLeadMemory amends the lead\'s own current facts and costs nothing on a greeting', async()=>{
  const real=globalThis.fetch, calls=[]; let leadOk=true;
  globalThis.fetch=async(url, init={})=>{
    const u=String(url?.url||url), body=String(init.body||''); calls.push({u, body});
    if(u.includes('generativelanguage')) return Response.json({candidates:[{content:{parts:[{text:'{"facts":["Business: education","Runs online courses"]}'}]}}]});
    if(/records\/7/.test(u)) return leadOk?Response.json({Id:7, 'Customer Facts':'["Business: education"]'}):new Response('{}', {status:404});
    if(u.includes('/meta/tables/')) return Response.json({columns:[{title:'Id'},{title:'Customer Facts'}]});
    return Response.json({});
  };
  try{
    const env={NOCODB_BASE:'https://nc.test', NOCODB_URL:'https://nc.test', NOCODB_TOKEN:'t', GEMINI_API_KEY:'g'}, c={Id:1, industry:'general'};
    const hist=[{role:'assistant', content:'Online courses, coaching or a school?'},{role:'user', content:'Courses'}];
    assert.equal(await engineAmendLeadMemory(env, c, 7, hist, 'Hi'), null);
    assert.equal(await engineAmendLeadMemory(env, c, 7, hist, 'BABY_ORDER_NOW'), null);
    assert.equal(calls.length, 0);
    assert.deepEqual(JSON.parse(await engineAmendLeadMemory(env, c, 7, hist, 'Courses')), ['Business: education','Runs online courses']);
    const ai=calls.find(x=>x.u.includes('generativelanguage'));
    assert.match(ai.body, /Business: education/); assert.match(ai.body, /Customer: Courses/);
    leadOk=false; calls.length=0;
    assert.equal(await engineAmendLeadMemory(env, c, 7, hist, 'Courses'), null);
    assert.ok(!calls.some(x=>x.u.includes('generativelanguage')));
  }finally{ globalThis.fetch=real; }
});
