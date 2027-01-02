// Hospitality bot context (hospitality-bot-context.js): today / year / weekday rules, the guest's
// details already given, and the conversation rules — plus its wiring into engineBuildFaqSystemPrompt
// for every hospitality style (hospitality audit, Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hospBotPromptBlock, hospCtxExtractDetails, hospCtxParseRooms, hospCtxSaysNoChildren, hospCtxFmtDay,
  hospCtxIsWeekend, HOSP_CTX_MAX_AGE_MS } from './hospitality-bot-context.js';
import { engineBuildFaqSystemPrompt, hospRatesStyle } from './worker.js';

// 16 Dec 2026, 10:00 IST.
const NOW=Date.parse('2026-12-16T04:30:00Z');
const at=daysAgo=>new Date(NOW-daysAgo*86400000).toISOString();
const U=(content, daysAgo=0)=>({role:'user', content, ts:at(daysAgo)});
const A=(content, daysAgo=0)=>({role:'assistant', content, ts:at(daysAgo)});

test('weekday and weekend are computed, not guessed', ()=>{
  assert.equal(hospCtxFmtDay('2027-02-06'), 'Saturday, 6 Feb 2027');
  assert.equal(hospCtxIsWeekend('2027-02-06'), true);
  assert.equal(hospCtxIsWeekend('2027-02-07'), true);
  assert.equal(hospCtxIsWeekend('2027-02-08'), false);
});

test('Arunkumar: "6 Feb" asked in December is Saturday 6 Feb 2027, a weekend night', ()=>{
  const block=hospBotPromptBlock({nowMs:NOW, history:[U('Need a room for 6th Feb, 1 night, 2 adults')]});
  assert.match(block, /Today is Wednesday, 16 Dec 2026\./);
  assert.match(block, /check-in Saturday, 6 Feb 2027, check-out Sunday, 7 Feb 2027 \(1 night\)/);
  assert.match(block, /Night of Saturday, 6 Feb 2027 — WEEKEND night/);
  assert.match(block, /dates in a month already gone this year are 2027/);
});

test('today is the IST date, not the UTC one', ()=>{
  // 1 Jan 2027, 02:00 IST is still 31 Dec 2026 in UTC.
  const block=hospBotPromptBlock({nowMs:Date.parse('2026-12-31T20:30:00Z'), history:[]});
  assert.match(block, /Today is Friday, 1 Jan 2027\./);
});

test('details given over several turns are remembered, newest wins', ()=>{
  const d=hospCtxExtractDetails([
    U('Hi, rates for 20 to 22 Dec?'), A('Sure! How many guests?'),
    U('we are 4 adults and 2 kids'), A('How many rooms?'),
    U('2 rooms'), A('Any special requests?'),
    U('no'),
  ], '2026-12-16', NOW);
  assert.deepEqual(d, {check_in:'2026-12-20', check_out:'2026-12-22', nights:2, adults:4, children:2, rooms:2});
});

test('"no kids" is 0 children; rooms in words', ()=>{
  assert.equal(hospCtxSaysNoChildren('2 adults, no kids'), true);
  assert.equal(hospCtxSaysNoChildren('only adults'), true);
  assert.equal(hospCtxSaysNoChildren('2 adults 1 kid'), false);
  assert.equal(hospCtxParseRooms('need two rooms'), 2);
  assert.equal(hospCtxParseRooms('one cottage please'), 1);
  assert.equal(hospCtxParseRooms('room service?'), null);
  const d=hospCtxExtractDetails([U('2 adults, no kids')], '2026-12-16', NOW);
  assert.equal(d.adults, 2); assert.equal(d.children, 0);
});

test('an old enquiry is not carried into this one', ()=>{
  const d=hospCtxExtractDetails([U('10 to 12 Jan, 3 adults', HOSP_CTX_MAX_AGE_MS/86400000+5), U('hi again')], '2026-12-16', NOW);
  assert.equal(d.check_in, null); assert.equal(d.adults, null);
});

test('the block lists known details and tells the bot never to re-ask them', ()=>{
  const block=hospBotPromptBlock({nowMs:NOW, history:[U('6 Feb to 8 Feb, 2 adults 1 kid, 1 room')],
    lead:{HospSelectedProperty:'Lake View Villa'}, qualAnswers:{pool:'With Pool'}});
  for(const re of [/- Check-in: Saturday, 6 Feb 2027/, /- Check-out: Monday, 8 Feb 2027/, /- Adults: 2/, /- Children: 1/,
    /- Rooms: 1/, /- Property chosen: Lake View Villa/, /- pool: With Pool/, /Never ask again/, /"No" to "any children\?" means 0 children/,
    /Never treat "no" as the guest declining/]) assert.match(block, re);
});

test('cost rule: quote listed weekday/weekend rates, except where the team gives the price', ()=>{
  assert.match(hospBotPromptBlock({nowMs:NOW}), /answer with the actual price from the verified rates/);
  const np=hospBotPromptBlock({nowMs:NOW, noPrices:true});
  assert.match(np, /do not give a figure/);
  assert.doesNotMatch(np, /actual price/);
});

// ── engineBuildFaqSystemPrompt wiring ───────────────────────────────────────────────────────────
const RESORT_CTX='\n\n## VERIFIED RESORT DATA\n### Lake View\nRooms:\n  - **Deluxe** | Rate: INR 4000/night (weekend: INR 5500/night)';
const build=(c, history=[], ctx=null)=>engineBuildFaqSystemPrompt({main_prompt:'Resort bot.', ...c},
  {activeHistory:history, lead:{}, qualAnswers:{}}, ctx, 'hospitality', 'en', false, 'QUESTION');

test('every hospitality style gets the calendar + memory block; others do not', ()=>{
  for(const style of ['hotel', 'resort', 'houseboat', 'h3', 'hillora', '']){
    assert.match(build({hospitality_enabled:'Yes', hospitality_style:style}), /TODAY AND CALENDAR/, style);
  }
  assert.doesNotMatch(build({hospitality_enabled:'No', hospitality_style:'resort'}), /TODAY AND CALENDAR/);
});

test('the old "ask the dates afresh" rule is gone', ()=>{
  assert.doesNotMatch(build({hospitality_enabled:'Yes', hospitality_style:'resort'}, [], RESORT_CTX), /confirm their check-in and check-out dates afresh/);
});

test('H3 keeps its no-price rule; resort quotes rates', ()=>{
  assert.match(build({hospitality_enabled:'Yes', hospitality_style:'h3'}, [], RESORT_CTX), /do not give a figure/);
  assert.match(build({hospitality_enabled:'Yes', hospitality_style:'resort'}, [], RESORT_CTX), /actual price from the verified rates/);
});

test('hotel / houseboat with verified rooms get the rate lock', ()=>{
  assert.equal(hospRatesStyle({hospitality_enabled:'Yes', hospitality_style:'hotel'}), true);
  assert.equal(hospRatesStyle({hospitality_enabled:'Yes', hospitality_style:'houseboat'}), true);
  assert.equal(hospRatesStyle({hospitality_enabled:'Yes', hospitality_style:'h3'}), false);
  assert.equal(hospRatesStyle({hospitality_enabled:'No', hospitality_style:'hotel'}), false);
  assert.match(build({hospitality_enabled:'Yes', hospitality_style:'hotel'}, [], RESORT_CTX), /Quote rates exactly as listed/);
  // No rooms configured: a hotel keeps its old prompt (no fallback lock forced on it).
  assert.doesNotMatch(build({hospitality_enabled:'Yes', hospitality_style:'hotel'}), /HOSPITALITY PROMPT FALLBACK/);
});
