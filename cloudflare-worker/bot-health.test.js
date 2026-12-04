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
