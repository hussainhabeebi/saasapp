// 🤖 Bot Health Card — bot-health.js (pure rules).
import test from 'node:test';
import assert from 'node:assert/strict';
import {BH_TOGGLES, bhConfig, bhPromptBlock, bhSimilarity, bhRoboticFlags, bhHumanize, bhDropRepeated, bhAnalyzeRows, bhCountKinds,
  bhExamples, bhHours, bhScore, bhGrade, bhCost, bhUsageFromResponse, bhUsageSummary, bhWritingScore, bhStaffQuality, bhStaffHours,
  bhHoursSaved, bhEvalTestCase, BH_MIN_TEST_HOURS} from './bot-health.js';

const NOW=Date.parse('2026-12-04T12:00:00Z');
const at=hAgo=>new Date(NOW-hAgo*3600000).toISOString();
const row=(hAgo, o={})=>({conv_id:'c1', phone:'+971500000001', user_text:'hello', reply:'Hi! How can I help with your trip?', ok:1, route:'faq', steps_json:'[]', created_at:at(hAgo), ...o});

test('switches are off unless the account turns them on', ()=>{
  assert.deepEqual(BH_TOGGLES, ['bh_humanize', 'bh_repeat_guard']);
  const off=bhConfig({});
  assert.equal(off.any, false);
  assert.equal(bhPromptBlock(off, {recentReplies:['x']}), '');
  const on=bhConfig({bot_config:JSON.stringify({bh_humanize:true, bh_repeat_guard:true})});
  assert.equal(on.humanize, true); assert.equal(on.repeat_guard, true);
  const block=bhPromptBlock(on, {recentReplies:['Our Dubai package is AED 2,500 for 4 nights.']});
  assert.match(block, /SOUND HUMAN/); assert.match(block, /NO REPEATS/); assert.match(block, /AED 2,500/);
  assert.equal(bhConfig({bh_humanize:'yes'}).humanize, false);
});

test('similarity: same text 1, reworded high, different low', ()=>{
  assert.equal(bhSimilarity('Hello there friend', 'hello, there friend!'), 1);
  assert.ok(bhSimilarity('Our Dubai package costs AED 2500 for 4 nights with hotel', 'Our Dubai package costs AED 2500 for 4 nights with the hotel')>=0.8);
  assert.ok(bhSimilarity('Our Dubai package costs AED 2500', 'Visa takes five working days')<0.2);
});

test('robotic replies are flagged and humanized', ()=>{
  assert.deepEqual(bhRoboticFlags('Sure, the price is AED 300.'), []);
  assert.ok(bhRoboticFlags('As an AI language model, I cannot book.').includes('says it is an AI'));
  assert.ok(bhRoboticFlags('Price is 300 😀😀😀😀').includes('too many emojis'));
  const out=bhHumanize('Thank you for reaching out! The visa costs AED 350 and takes 5 days 😊🙏🎉. Feel free to reach out if you have any questions.');
  assert.equal(out, 'The visa costs AED 350 and takes 5 days 😊.');
  assert.equal(bhHumanize('Certainly! The visa costs AED 350.'), 'The visa costs AED 350.');
  // Never empties a reply.
  assert.equal(bhHumanize('Thank you for reaching out!'), 'Thank you for reaching out!');
  assert.equal(bhHumanize('OPTIONS: Yes | No'), 'OPTIONS: Yes | No');
});

test('repeated sentences are dropped, the reply is never emptied', ()=>{
  const prev=['Our Dubai package is AED 2500 for 4 nights with breakfast. Would you like to book?'];
  assert.equal(bhDropRepeated('Our Dubai package is AED 2500 for 4 nights with breakfast. It also includes airport transfers both ways.', prev),
    'It also includes airport transfers both ways.');
  assert.equal(bhDropRepeated('Our Dubai package is AED 2500 for 4 nights with breakfast.', prev), 'Our Dubai package is AED 2500 for 4 nights with breakfast.');
  assert.equal(bhDropRepeated('Totally new answer here for you.', prev), 'Totally new answer here for you.');
});

test('reply log analysis flags every kind of problem', ()=>{
  const rows=[
    row(10, {user_text:'Dubai trip for 2 adults on 12 Dec', reply:'Our Dubai package is AED 2500 for 4 nights with breakfast.'}),
    row(9, {user_text:'and price?', reply:'Our Dubai package is AED 2500 for 4 nights with breakfast.'}),
    row(8, {user_text:'ok', reply:'How many people are travelling?'}),
    row(7, {user_text:'what about visa', reply:'Sorry, I didn\'t understand that.'}),
    row(6, {user_text:'hello?', reply:'One moment 🙏', steps_json:JSON.stringify([{step:'ai_gave_up'}])}),
    row(5, {user_text:'refund', reply:'HANDOVER: refund question\nA team member will reply.'}),
    row(4, {user_text:'can you call me', reply:'As an AI, I cannot call.'}),
    row(3, {user_text:'need hotel', reply:'Okay.'}),
    row(2, {user_text:'ദുബായ് പാക്കേജ് വില?', reply:'The price is AED 2500.'}),
    row(1, {ok:0, reply:'Price list attached'}),
    row(0.5, {conv_id:'c2', user_text:'hi', reply:'Hi! Which destination?', steps_json:JSON.stringify([{step:'x', ms:45000}])}),
  ];
  const a=bhAnalyzeRows(rows);
  const k=bhCountKinds(a);
  assert.equal(k.turns, 11);
  for(const kind of ['repeat', 'asked_twice', 'fallback', 'ai_error', 'leak', 'robotic', 'dead_end', 'wrong_language', 'not_delivered', 'slow'])
    assert.ok(k[kind]>=1, kind);
  assert.equal(k.repeat, 1);
  assert.equal(bhExamples(a, 'repeat')[0].conv_id, 'c1');
});

test('hours: test hours, affected hours, per day, minimum for a grade', ()=>{
  const a=bhAnalyzeRows([row(30), row(29.9, {conv_id:'c2'}), row(20, {ok:0, conv_id:'c3'}), row(5, {conv_id:'c4'}), row(200, {conv_id:'c5'})]);
  const h=bhHours(a, {now:NOW, testRuns:[{ts:at(2), pass:false}, {ts:at(1), pass:true}]});
  assert.equal(h.window_hours, 168);
  assert.equal(h.tested_hours, 5);          // hours 30, 20, 5, 2, 1 (200h is outside 7 days)
  assert.equal(h.affected_hours, 2);        // not delivered + failed test
  assert.equal(h.healthy_hours, 3);
  assert.equal(h.healthy_pct, 60);
  assert.equal(h.enough, false);
  assert.equal(h.min_test_hours, BH_MIN_TEST_HOURS);
  assert.equal(h.per_day.length, 7);
  assert.equal(h.per_day.reduce((n, d)=>n+d.tested, 0), 5);
  assert.deepEqual(h.affected_by, {not_delivered:1, test_failed:1});
});

test('score and grade: half checks, half healthy hours; provisional below the minimum hours', ()=>{
  const hours={tested_hours:20, healthy_pct:90, enough:true};
  const s=bhScore({checks:[{status:'ok'}, {status:'warn'}, {status:'off'}, {status:'ok'}], hours});
  assert.equal(s.check_score, 87);
  assert.equal(s.score, 89);
  assert.equal(s.grade, 'B');
  assert.equal(s.provisional, false);
  assert.equal(bhScore({checks:[{status:'fail'}], hours:{tested_hours:2, healthy_pct:100, enough:false}}).provisional, true);
  assert.equal(bhScore({}).score, null);
  assert.deepEqual(['A+', 'A', 'B', 'C', 'D', 'F'], [97, 92, 85, 75, 65, 10].map(bhGrade));
});

test('usage: tokens from each provider format and costs per model', ()=>{
  assert.deepEqual(bhUsageFromResponse('anthropic', {usage:{input_tokens:100, output_tokens:20, cache_read_input_tokens:50}}), {in:150, out:20});
  assert.deepEqual(bhUsageFromResponse('gemini', {usageMetadata:{promptTokenCount:80, candidatesTokenCount:10, thoughtsTokenCount:5}}), {in:80, out:15});
  assert.deepEqual(bhUsageFromResponse('openai', {usage:{prompt_tokens:7, completion_tokens:3}}), {in:7, out:3});
  assert.equal(bhCost('claude-haiku-5-5', 1e6, 1e6), 0.6);
  assert.equal(bhCost('unknown-model', 10, 10), null);
  const sum=bhUsageSummary([
    {day:'2026-12-04', model:'claude-haiku-5-5', caller:'reply', calls:10, in_tokens:1e6, out_tokens:0},
    {day:'2026-12-01', model:'gemini-2.5-flash', caller:'classify', calls:5, in_tokens:0, out_tokens:1e6},
    {day:'2026-11-10', model:'mystery', caller:'reply', calls:2, in_tokens:10, out_tokens:10},
  ], {now:NOW});
  assert.equal(sum.today.calls, 10);
  assert.equal(sum.today.cost_usd, 0.1);
  assert.equal(sum.d7.cost_usd, 2.6);
  assert.equal(sum.d30.unpriced_calls, 2);
  assert.equal(sum.by_model[0].model, 'claude-haiku-5-5');
});

test('team writing quality from the inbox', ()=>{
  assert.equal(bhWritingScore('Hello Priya, the visa is AED 350 and takes 5 days. Shall I start it?', {firstInChat:true}).score, 100);
  const bad=bhWritingScore('OK', {prevCustomer:'Is the visa ready?'});
  assert.ok(bad.issues.includes('one-word reply to a question'));
  assert.ok(bhWritingScore('PLS SEND UR PASSPORT COPY NOW').issues.includes('all capitals'));
  assert.ok(bhWritingScore('i will recieve it tommorow').issues.includes('spelling'));
  const rows=[
    {lead_id:1, role:'user', content:'Is the visa ready?', ts:'2026-12-04T10:00:00Z'},
    {lead_id:1, role:'assistant', sender_type:'agent', sender_email:'a@x.com', sender_name:'Asha', content:'ok', ts:'2026-12-04T10:10:00Z'},
    {lead_id:2, role:'user', content:'price?', ts:'2026-12-04T11:00:00Z'},
    {lead_id:2, role:'assistant', sender_type:'agent', sender_email:'a@x.com', sender_name:'Asha', content:'Hello! It is AED 350. Thank you.', ts:'2026-12-04T11:02:00Z'},
    {lead_id:2, role:'assistant', sender_type:'bot', content:'bot text', ts:'2026-12-04T11:03:00Z'},
  ];
  const q=bhStaffQuality(rows);
  assert.equal(q.length, 1);
  assert.equal(q[0].messages, 2);
  assert.equal(q[0].median_response_min, 10);
  assert.equal(q[0].weakest[0].text, 'ok');
  assert.deepEqual(bhStaffHours(rows), [{agent:'a@x.com', active_hours:2}]);
  assert.equal(bhHoursSaved(40), 2);
});

test('saved test questions: expected and forbidden phrases', ()=>{
  const tc={question:'visa price?', expect:'AED 350\n5 days', forbid:'AED 300'};
  assert.equal(bhEvalTestCase(tc, 'The visa is AED 350 and takes 5 days.').pass, true);
  const bad=bhEvalTestCase(tc, 'The visa is AED 300.');
  assert.equal(bad.pass, false);
  assert.deepEqual(bad.reasons, ['missing "AED 350"', 'missing "5 days"', 'contains "AED 300"']);
  assert.equal(bhEvalTestCase(tc, '').pass, false);
});

// ── Reply speed (last 10 replies) ────────────────────────────────────────────────────────────────
import {bhReplyTiming, bhRecentTimings} from './bot-health.js';
const tRow=(steps, extra={})=>({user_text:'price?', reply:'AED 300', ok:1, created_at:'2026-12-08T10:00:00Z', steps_json:JSON.stringify(steps), ...extra});

test('reply timing: a fast reply has nothing to fix', ()=>{
  const t=bhReplyTiming(tRow([{ms:300, step:'routed'}, {ms:400, step:'ai_request', prompt_chars:8000}, {ms:3400, step:'ai_shared_gemini', took_ms:3000, ok:true}, {ms:3900, step:'sent'}]));
  assert.equal(t.total_ms, 3900); assert.equal(t.ai_ms, 3000); assert.equal(t.before_ms, 400); assert.equal(t.after_ms, 500);
  assert.equal(t.speed, 'fast'); assert.equal(t.reasons[0].kind, 'ok');
});

test('reply timing: failed first provider, big prompt and a rewrite each get a reason and a fix', ()=>{
  const t=bhReplyTiming(tRow([{ms:6000, step:'ai_request', prompt_chars:76000}, {ms:18000, step:'ai_own_provider', took_ms:12000, ok:false, error:'401'},
    {ms:26000, step:'ai_shared_gemini', took_ms:8000, ok:true}, {ms:26100, step:'checks_failed', repeat:'same'}, {ms:34000, step:'ai_final'}]));
  assert.equal(t.speed, 'slow');
  const kinds=t.reasons.map(r=>r.kind);
  for(const k of ['ai_retry', 'rewrite', 'big_prompt', 'slow_prepare', 'slow_send']) assert.ok(kinds.includes(k), k);
  assert.match(t.reasons.find(r=>r.kind==='ai_retry').why, /^Your own AI key failed after 12 s/);
  assert.match(t.reasons.find(r=>r.kind==='big_prompt').why, /19,000 tokens/);
  assert.ok(t.reasons.every(r=>r.fix));
});

test('reply timing: not delivered, no AI answer, split messages, no timing', ()=>{
  assert.equal(bhReplyTiming(tRow([{ms:100, step:'ai_gave_up'}], {ok:0})).reasons.map(r=>r.kind).join(), 'not_delivered,ai_error');
  const sp=bhReplyTiming(tRow([{ms:0, step:'ai_request'}, {ms:2000, step:'ai_shared_gemini', took_ms:2000}, {ms:2100, step:'human_like_split', messages:3}, {ms:9000, step:'sent'}]));
  assert.equal(sp.reasons[0].kind, 'split'); assert.match(sp.reasons[0].why, /3 messages/);
  const none=bhReplyTiming(tRow([]));
  assert.equal(none.total_ms, null); assert.equal(none.speed, 'unknown'); assert.equal(none.reasons[0].kind, 'no_timing');
});

test('recent timings: last 10 customer turns, newest first, with a summary', ()=>{
  const rows=Array.from({length:14}, (_, i)=>tRow([{ms:0, step:'ai_request'}, {ms:(i+1)*3000, step:'ai_shared_gemini', took_ms:(i+1)*3000}], {created_at:new Date(Date.UTC(2026, 11, 8, 10, i)).toISOString(), user_text:'q'+i}));
  rows.push({...rows[0], user_text:'', created_at:'2026-12-09T00:00:00Z'}); // a bot-started message is not a reply
  const r=bhRecentTimings(rows);
  assert.equal(r.items.length, 10); assert.equal(r.items[0].customer, 'q13'); assert.equal(r.items[9].customer, 'q4');
  assert.equal(r.summary.slowest_ms, 42000); assert.equal(r.summary.slow, 4); assert.equal(r.summary.fast, 0);
});
