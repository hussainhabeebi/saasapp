// 🛡️ Answer quality & safety (bot_config.bq_*) — bot-quality.js + worker wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BQ_TOGGLES, bqConfig, bqPromptBlock, bqExtractFacts, bqMergeFacts, bqFactsLine, bqDropRepeatAsk, bqOpenMemory, bqMemoryJson,
  bqReturningLine, bqExtractTags, bqHandoverTrigger, bqHandoverReply, bqStaffNote, bqIsDeadEnd, bqFailedTwice, bqIsDeadEndReply,
  bqNextStepButtons, bqCorrectionPair, bqPickCorrections, bqCorrectionsBlock, bqLimitsConfig, bqLimitHit, bqLimitNote,
  bqScoreChats, bqScoreSummary, bqWeakestChats, bqMaskPhone} from './bot-quality.js';
import {engineBotQualityPromptBlock} from './worker.js';

const ALL=Object.fromEntries(BQ_TOGGLES.map(k=>[k, true]));

test('every switch is off unless the account turns it on', ()=>{
  assert.equal(BQ_TOGGLES.length, 8);
  const off=bqConfig({});
  assert.equal(off.any, false);
  for(const k of BQ_TOGGLES) assert.equal(off[k.slice(3)], false, k);
  assert.equal(bqPromptBlock(off, {facts:{dates:'12 Dec'}}), '');
  assert.equal(engineBotQualityPromptBlock({bot_config:'{}'}, {}), '');
  assert.equal(bqConfig({bot_config:JSON.stringify({bq_facts_only:true})}).facts_only, true);
  assert.equal(bqConfig({bq_facts_only:'yes'}).facts_only, false);
});

test('prompt: each switched-on rule, the known facts, the welcome back and the corrections', ()=>{
  const block=bqPromptBlock(bqConfig(ALL), {facts:{dates:'12 Dec', travellers:'2 adults', from:'Kochi', to:'Dubai'},
    returningLine:'RETURNING CUSTOMER: x', corrections:[{customer_text:'visa price?', bot_text:'AED 300', staff_text:'Visa is AED 350 now'}]});
  for(const re of [/FACTS ONLY/, /CHECK:/, /HANDOVER:/, /NEVER ASK TWICE/, /NEXT STEP/, /OPTIONS:/, /ALREADY KNOWN .*12 Dec.*2 adults.*Kochi → Dubai/, /RETURNING CUSTOMER: x/, /TEAM CORRECTIONS/, /Visa is AED 350 now/])
    assert.match(block, re);
  const only=bqPromptBlock(bqConfig({bq_facts_only:true}), {facts:{dates:'12 Dec'}});
  assert.match(only, /FACTS ONLY/);
  assert.doesNotMatch(only, /HANDOVER:|ALREADY KNOWN|NEXT STEP/);
});

test('never ask twice: facts read from the customer\'s own words', ()=>{
  assert.deepEqual(bqExtractFacts('Need flight from Kochi to Dubai on 12 Dec for 2 adults and 1 child'),
    {dates:'12 Dec', travellers:'2 adults, 1 child', from:'Kochi', to:'Dubai'});
  assert.deepEqual(bqExtractFacts('kochi to dubai'), {from:'Kochi', to:'Dubai'});
  assert.deepEqual(bqExtractFacts('budget is AED 3000'), {budget:'AED 3000'});
  assert.deepEqual(bqExtractFacts('Trip to Munnar in March, family of 4'), {dates:'March', travellers:'family of 4', to:'Munnar'});
  assert.equal(bqExtractFacts('I want to go to Malaysia next month').to, 'Malaysia');
  assert.equal(bqExtractFacts('my name is ravi').name, 'Ravi');
  assert.equal(bqExtractFacts('me and my wife, honeymoon').travellers, '2 people');
  for(const t of ['how much is the ticket', 'ok thanks', 'I want to know the price', 'BABY_VIEW_CATALOG']) assert.deepEqual(bqExtractFacts(t), {}, t);
  const merged=bqMergeFacts({dates:'12 Dec'}, ['2 adults', 'actually 3 adults']);
  assert.deepEqual(merged, {dates:'12 Dec', travellers:'3 adults'});
  assert.equal(bqFactsLine({from:'Kochi', to:'Dubai', dates:'12 Dec'}), 'travel / visit dates: 12 Dec; route: Kochi → Dubai');
});

test('never ask twice: a question about a known detail is removed, the rest stays', ()=>{
  const f={dates:'12 Dec', travellers:'2 adults', from:'Kochi', to:'Dubai'};
  assert.equal(bqDropRepeatAsk('The fare is AED 650 per person. When are you planning to travel? How many people are travelling?', f), 'The fare is AED 650 per person.');
  assert.equal(bqDropRepeatAsk('Sure! Where would you like to travel? Which date suits you?', f), 'Sure!');
  // Nothing else would be left → the reply goes out as it is.
  assert.equal(bqDropRepeatAsk('Where would you like to travel?', f), 'Where would you like to travel?');
  // Not known yet → asked normally.
  assert.equal(bqDropRepeatAsk('The fare is AED 650. What is your budget?', {dates:'12 Dec'}), 'The fare is AED 650. What is your budget?');
  // Option lines are never touched.
  assert.equal(bqDropRepeatAsk('Got it. When do you travel?\nOPTIONS: Today | Tomorrow', f), 'Got it.\nOPTIONS: Today | Tomorrow');
});

test('running record: a day later the old trip becomes "last time" and is no longer known', ()=>{
  const now=Date.parse('2026-11-29T10:00:00Z');
  const stored=bqMemoryJson({cur:{name:'Ravi', from:'Kochi', to:'Dubai', travellers:'2 adults', dates:'12 Oct'}}, now-5*86400000);
  const opened=bqOpenMemory(stored, {now, updatedAt:new Date(now-5*86400000).toISOString()});
  assert.equal(opened.returning, true);
  assert.deepEqual(opened.cur, {name:'Ravi'});
  assert.equal(opened.last.from, 'Kochi');
  assert.equal(opened.last.dates, '12 Oct');
  const same=bqOpenMemory(stored, {now:now-5*86400000+3600000, updatedAt:new Date(now-5*86400000).toISOString()});
  assert.equal(same.returning, false);
  assert.equal(same.cur.to, 'Dubai');
});

test('returning customers: "Welcome back! Same Kochi → Dubai route as last time?"', ()=>{
  const now=Date.parse('2026-11-29T10:00:00Z');
  const line=bqReturningLine({returning:true, last:{from:'Kochi', to:'Dubai', travellers:'2 adults', at:new Date(now-5*86400000).toISOString()}, name:'Ravi', now});
  assert.match(line, /RETURNING CUSTOMER: Ravi chatted with us 5 days ago/);
  assert.match(line, /Welcome back Ravi! Same Kochi → Dubai route as last time\?/);
  assert.match(line, /confirm new dates/);
  // From the lead's own fields (an earlier booking) when nothing was stored.
  assert.match(bqReturningLine({returning:true, lead:{Name:'Asha K', InterestedProduct:'Premium baby set'}, now}), /Still looking at Premium baby set\?/);
  assert.equal(bqReturningLine({returning:false, last:{from:'Kochi', to:'Dubai'}, lastCustomerMsgAt:new Date(now-3600000).toISOString(), now}), '');
  assert.equal(bqReturningLine({returning:true, last:{}, now}), '');
});

test('facts only / not sure: the hidden lines never reach the customer', ()=>{
  assert.deepEqual(bqExtractTags('CHECK: visa fee for Oman\nLet me check this and get back to you shortly.'),
    {text:'Let me check this and get back to you shortly.', handover:'', check:'visa fee for Oman'});
  assert.deepEqual(bqExtractTags('**HANDOVER:** needs manager approval\nA team member will reply here shortly.'),
    {text:'A team member will reply here shortly.', handover:'needs manager approval', check:''});
  assert.deepEqual(bqExtractTags('The fare is AED 650.'), {text:'The fare is AED 650.', handover:'', check:''});
});

test('smart handover: payment problems, anger and asks for a person', ()=>{
  for(const t of ['Money deducted but booking not confirmed', 'I was charged twice', 'when will I get my refund', 'paid but still no ticket', 'പണം പോയി ടിക്കറ്റ് കിട്ടിയില്ല'])
    assert.deepEqual(bqHandoverTrigger(t), {reason:'payment_dispute'}, t);
  for(const t of ['This is the worst service', 'WHERE IS MY ORDER WHY NO REPLY!!', 'you people are cheating', 'I will file a complaint'])
    assert.deepEqual(bqHandoverTrigger(t), {reason:'angry'}, t);
  for(const t of ['I want to talk to a human', 'can someone call me', 'connect me with your manager', 'not a bot please'])
    assert.deepEqual(bqHandoverTrigger(t), {reason:'asked_human'}, t);
  for(const t of ['how much is Dubai visa', 'ok thanks', 'Kochi to Dubai 12 Dec', 'Is the AED price fixed? PNR ETA OK??', 'refundable ticket?'.replace('refundable', 'flexible')])
    assert.equal(bqHandoverTrigger(t), null, t);
  assert.match(bqHandoverReply('payment_dispute', 'en'), /payment/);
  assert.match(bqHandoverReply('asked_human', 'ml'), /ടീമുമായി/);
  assert.match(bqHandoverReply('failed_twice', 'en'), /team member/);
  const note=bqStaffNote({reason:'payment_dispute', userText:'Money deducted', facts:{from:'Kochi', to:'Dubai'}});
  assert.match(note, /payment \/ refund problem/);
  assert.match(note, /Customer said: "Money deducted"/);
  assert.match(note, /Known so far: route: Kochi → Dubai/);
});

test('failed twice in a row: two dead ends (staff messages don\'t count)', ()=>{
  const stuck=[{role:'user', content:'x'}, {role:'assistant', content:"Sorry, I didn't understand that."}];
  assert.equal(bqIsDeadEnd("I didn't quite understand"), true);
  assert.equal(bqIsDeadEnd('Let me check this with the team and get back to you shortly 🙏'), true);
  assert.equal(bqIsDeadEnd('The fare is AED 650 for 12 Dec.'), false);
  assert.equal(bqFailedTwice(stuck, 'Could you please share more details?'), true);
  assert.equal(bqFailedTwice(stuck, 'The fare is AED 650.'), false);
  assert.equal(bqFailedTwice([{role:'assistant', content:'The fare is AED 650.'}], "I didn't understand"), false);
  assert.equal(bqFailedTwice([...stuck, {role:'assistant', by:'agent', content:'Hi, Ravi here'}], "I didn't understand"), true);
  assert.equal(bqFailedTwice(stuck, 'anything', {thisTurnStuck:true}), true);
});

test('next step: a reply with no question and no buttons is a dead end, unless the customer is closing', ()=>{
  assert.equal(bqIsDeadEndReply('Noted.', {userText:'I need 2 tickets'}), true);
  assert.equal(bqIsDeadEndReply('Shall I check fares for 12 Dec?', {userText:'x'}), false);
  assert.equal(bqIsDeadEndReply('Here are the options', {userText:'x', hasButtons:true}), false);
  assert.equal(bqIsDeadEndReply('Pick one\nOPTIONS: A | B', {userText:'x'}), false);
  assert.equal(bqIsDeadEndReply('You are welcome 😊', {userText:'thanks 🙏'}), false);
  assert.deepEqual(bqNextStepButtons({handover:true}).map(b=>b.value), ['I have another question', 'Talk to a human']);
  assert.deepEqual(bqNextStepButtons({handover:false}).map(b=>b.value), ['I have another question']);
});

test('staff corrections: a team reply right after the bot becomes a pair', ()=>{
  const now=Date.parse('2026-11-29T10:00:00Z');
  const h=[{role:'user', content:'Oman visa price?', ts:new Date(now-600000).toISOString()}, {role:'assistant', content:'Oman visa is AED 300.', ts:new Date(now-300000).toISOString()}];
  assert.deepEqual(bqCorrectionPair(h, 'Sorry, Oman visa is AED 350 now, 3 working days', {now}),
    {customer_text:'Oman visa price?', bot_text:'Oman visa is AED 300.', staff_text:'Sorry, Oman visa is AED 350 now, 3 working days'});
  // The team's message already appended to the history.
  assert.ok(bqCorrectionPair([...h, {role:'assistant', by:'agent', content:'AED 350 now'}], 'AED 350 now', {now}));
  assert.equal(bqCorrectionPair(h, 'ok', {now}), null);
  assert.equal(bqCorrectionPair(h, 'Oman visa is AED 300.', {now}), null);
  assert.equal(bqCorrectionPair(h, 'AED 350 now', {now:now+3600000}), null);
  assert.equal(bqCorrectionPair([...h, {role:'user', content:'thanks'}], 'AED 350 now', {now}), null);
  const rows=[{id:1, customer_text:'Oman visa price?', bot_text:'AED 300', staff_text:'AED 350', created_at:'2026-11-20'},
    {id:2, customer_text:'baby set colours', bot_text:'blue', staff_text:'blue and pink', created_at:'2026-11-21'},
    {id:3, customer_text:'Oman visa time', bot_text:'2 days', staff_text:'3 days', enabled:0, created_at:'2026-11-22'}];
  assert.deepEqual(bqPickCorrections(rows, 'how much is the oman visa').map(r=>r.id), [1]);
  assert.deepEqual(bqPickCorrections(rows, 'hi'), []);
  assert.match(bqCorrectionsBlock([rows[0]]), /Customer: "Oman visa price\?" → Bot said: "AED 300" → Team replied: "AED 350"/);
  assert.equal(bqCorrectionsBlock([]), '');
});

test('daily limits: per chat, per account and AI calls', ()=>{
  assert.deepEqual(bqLimitsConfig({}), {on:false, chat:30, day:500, ai:1500});
  const cfg=bqLimitsConfig({bot_config:JSON.stringify({bq_limits:true, bq_limit_chat:10, bq_limit_day:999, bq_limit_ai:200})});
  assert.deepEqual(cfg, {on:true, chat:10, day:500, ai:200});
  assert.equal(bqLimitHit({chat:9, day:10, ai:10}, cfg), '');
  assert.equal(bqLimitHit({chat:10, day:10, ai:10}, cfg), 'chat');
  assert.equal(bqLimitHit({chat:0, day:500, ai:0}, cfg), 'day');
  assert.equal(bqLimitHit({chat:0, day:0, ai:200}, cfg), 'ai');
  assert.equal(bqLimitHit({chat:99, day:9999, ai:9999}, bqLimitsConfig({})), '');
  assert.match(bqLimitNote('chat', cfg), /10 replies/);
  assert.match(bqLimitNote('ai', cfg), /200 AI calls/);
});

test('chat scores: finished chats get an outcome and a score; the weakest are listed', ()=>{
  const now=Date.parse('2026-11-29T10:00:00Z');
  const at=h=>new Date(now-h*3600000).toISOString();
  const st=(...s)=>JSON.stringify(s.map(step=>({step})));
  const rows=[
    {conv_id:'1', phone:'+971500001111', user_text:'price?', route:'faq', reply:'AED 650', ok:1, steps_json:st('routed'), created_at:at(30)},
    {conv_id:'2', phone:'+971500002222', user_text:'x', route:'faq', reply:"Sorry, I didn't understand that.", ok:1, steps_json:st('routed'), created_at:at(30)},
    {conv_id:'2', phone:'+971500002222', user_text:'y', route:'faq', reply:'One moment', ok:1, steps_json:st('fallback_used'), created_at:at(29)},
    {conv_id:'3', phone:'+971500003333', user_text:'human', route:'human', reply:'Connecting you', ok:1, steps_json:st('bq_handover'), created_at:at(20)},
    {conv_id:'4', phone:'+971500004444', user_text:'book', route:'ecom_faq', reply:'Your order is confirmed! Order ID 55', ok:1, steps_json:st('routed'), created_at:at(10)},
    {conv_id:'5', phone:'+971500005555', user_text:'still chatting', route:'faq', reply:"I didn't understand", ok:1, steps_json:st(), created_at:at(1)},
  ];
  const scored=bqScoreChats(rows, {now});
  assert.equal(scored.length, 4, 'chat 5 is not finished yet');
  const by=Object.fromEntries(scored.map(x=>[x.conv_id, x]));
  assert.equal(by['1'].outcome, 'resolved'); assert.equal(by['1'].score, 100);
  assert.equal(by['2'].outcome, 'stuck'); assert.equal(by['2'].score, 50); assert.match(by['2'].why, /2 unanswered/);
  assert.equal(by['3'].outcome, 'handed_over'); assert.equal(by['3'].score, 90);
  assert.equal(by['4'].outcome, 'booked');
  assert.deepEqual(bqScoreSummary(scored), {total:4, booked:1, handed_over:1, stuck:1, resolved:1, average:85});
  assert.deepEqual(bqWeakestChats(scored, 5).map(x=>x.conv_id), ['2', '3']);
  assert.equal(bqMaskPhone('+971500002222'), '+97150…2222');
});

test('worker wiring', ()=>{
  const src=readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  assert.match(src, /\+engineBotQualityPromptBlock\(c, state\)/);
  assert.match(src, /const gate=await engineBqLimitGate\(env, c, clientId, convId, state, phone\)/);
  assert.match(src, /await engineBqPrepareTurn\(env, c, clientId, state, userText\)/);
  assert.match(src, /const trig=bqHandoverTrigger\(userText\);/);
  assert.match(src, /bqStaffNote\(\{reason:routing\.bqReason, userText, facts:state\.bqFacts\|\|null\}\)/);
  assert.match(src, /const tg=bqExtractTags\(reply\);/);
  assert.match(src, /bqFailedTwice\(state\.activeHistory\|\|state\.history\|\|\[\], reply/);
  assert.match(src, /const r2=bqDropRepeatAsk\(reply, state\.bqFacts\);/);
  assert.match(src, /faqQuickReplies=bqNextStepButtons\(\{handover:c\.handover_enabled!=='No'\}\);/);
  assert.match(src, /else if\(_bqHand\) await engineBqHandover\(/);
  assert.match(src, /if\(bqConfig\(c\)\.learn_corrections\) await engineBqCaptureCorrection\(/);
  assert.match(src, /key:'bot_chat_scores'/);
  assert.match(src, /await engineBqCountAi\(env, c\)/);
  assert.match(src, /url\.pathname\.startsWith\('\/bq-corrections\/'\)/);
});

test('prompt block from the worker uses what the turn loaded', ()=>{
  const c={bot_config:JSON.stringify({bq_no_repeat_ask:true, bq_returning:true})};
  const block=engineBotQualityPromptBlock(c, {bqFacts:{dates:'12 Dec'}, bqReturningLine:'RETURNING CUSTOMER: Ravi'});
  assert.match(block, /ALREADY KNOWN .*12 Dec/);
  assert.match(block, /RETURNING CUSTOMER: Ravi/);
});

// ── Against real SQL (node:sqlite D1 stand-in) ──────────────────────────────────────────────────
import {sqliteD1} from './umrah-test-env.js';
import {engineBqLimitGate, engineBqPrepareTurn, engineBqCaptureCorrection, engineBqCountAi} from './worker.js';

test('daily limits: the chat stops after its cap; AI calls count against the account cap', async ()=>{
  const env={DB:sqliteD1()};
  const c={Id:7, bot_config:JSON.stringify({bq_limits:true, bq_limit_chat:10, bq_limit_ai:200})};
  for(let i=0; i<10; i++) assert.equal((await engineBqLimitGate(env, c, 7, '55', {}, '+971500000000')).ok, true, `turn ${i+1}`);
  assert.deepEqual(await engineBqLimitGate(env, c, 7, '55', {}, '+971500000000'), {ok:false, scope:'chat'});
  assert.equal((await engineBqLimitGate(env, c, 7, '56', {}, '+971500000001')).ok, true, 'another chat still gets answers');
  for(let i=0; i<200; i++) await engineBqCountAi(env, c);
  assert.deepEqual(await engineBqLimitGate(env, c, 7, '57', {}, '+971500000002'), {ok:false, scope:'ai'});
  // Limits off: nothing is counted or blocked.
  const off={Id:8, bot_config:'{}'};
  await engineBqCountAi(env, off);
  assert.equal((await engineBqLimitGate(env, off, 8, '55', {}, '+971500000000')).ok, true);
  assert.equal(env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM bq_usage WHERE client_id=8`).get().n, 0);
});

test('never ask twice + returning: the record survives the chat and turns into "last time" a day later', async ()=>{
  const env={DB:sqliteD1()};
  const c={Id:7, bot_config:JSON.stringify({bq_no_repeat_ask:true, bq_returning:true})};
  const state={phone:'+971500000000', activeHistory:[{role:'user', content:'Need Kochi to Dubai flight'}], lead:{Name:'Ravi Kumar'}};
  await engineBqPrepareTurn(env, c, 7, state, '12 Dec, 2 adults');
  assert.deepEqual(state.bqFacts, {from:'Kochi', to:'Dubai', dates:'12 Dec', travellers:'2 adults', name:'Ravi'});
  assert.equal(state.bqReturningLine, '');
  // Five days later.
  env.DB.raw.prepare(`UPDATE bq_memory SET updated_at=?`).run(new Date(Date.now()-5*86400000).toISOString());
  const back={phone:'+971500000000', activeHistory:[], lead:{Name:'Ravi Kumar'}, lastCustomerMsgAt:new Date(Date.now()-5*86400000).toISOString()};
  await engineBqPrepareTurn(env, c, 7, back, 'hi');
  assert.deepEqual(back.bqFacts, {name:'Ravi'});
  assert.match(back.bqReturningLine, /Welcome back Ravi! Same Kochi → Dubai route as last time\?/);
});

test('staff corrections are saved once and picked for a similar question', async ()=>{
  const env={DB:sqliteD1()};
  const now=new Date().toISOString();
  const hist=JSON.stringify([{role:'user', content:'Oman visa price?', ts:now}, {role:'assistant', content:'Oman visa is AED 300.', ts:now}]);
  const body={content:'Sorry, Oman visa is AED 350 now', sender:{name:'Ravi'}};
  assert.equal(await engineBqCaptureCorrection(env, 7, '55', body, hist), true);
  assert.equal(await engineBqCaptureCorrection(env, 7, '55', body, hist), false, 'saved once');
  const c={Id:7, bot_config:JSON.stringify({bq_learn_corrections:true})};
  const state={phone:'+971500000000', activeHistory:[]};
  await engineBqPrepareTurn(env, c, 7, state, 'what is the oman visa fee');
  assert.equal(state.bqCorrections.length, 1);
  assert.equal(state.bqCorrections[0].staff_text, 'Sorry, Oman visa is AED 350 now');
});
