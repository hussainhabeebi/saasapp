// Human-like chat toggles (bot-persona.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {bpConfig, BP_TOGGLES, bpPromptBlock, bpCustomerStyle, bpReturningLine, bpStripBotPhrases, bpCalmPunctuation, bpOneQuestion, bpPolishReply,
  bpSplitReply, bpTypingDelayMs, bpInHumanHours, bpFollowupHold, bpBackOffHold, bpParseImageTag, bpUnrelatedMediaReply} from './bot-persona.js';

const ALL_ON=Object.fromEntries(BP_TOGGLES.map(k=>[k, true]));

test('every switch is off unless turned on', () => {
  const cfg=bpConfig({bot_config:'{}'});
  assert.equal(cfg.any, false);
  for(const k of BP_TOGGLES) assert.equal(cfg[k.slice(3)], false);
  assert.equal(bpPromptBlock(cfg, {userMsgs:['hi']}), '');
  assert.equal(bpPolishReply(cfg, 'Great question! Sure!! 😊😊'), 'Great question! Sure!! 😊😊');
  const on=bpConfig({bot_config:JSON.stringify({bp_one_question:true})});
  assert.equal(on.one_question, true); assert.equal(on.any, true); assert.equal(on.ban_phrases, false);
  assert.equal(bpConfig({bp_empathy:true}).empathy, true); // a bot_config object works too
  assert.equal(bpConfig({bp_empathy:'true'}).empathy, false); // only a real true counts
});

test('prompt block has only the switched-on rules', () => {
  const block=bpPromptBlock(bpConfig({bp_answer_first:true, bp_empathy:true}));
  assert.match(block, /ANSWER FIRST/);
  assert.match(block, /EMPATHY/);
  assert.doesNotMatch(block, /ONE QUESTION|MIRROR|NO BOT PHRASES/);
});

test('mirror: describes how the customer writes', () => {
  assert.match(bpCustomerStyle(['rate?', 'pls send pic bro']), /very short messages, all lowercase, casual words, no emoji/);
  assert.match(bpCustomerStyle(['Dear Sir, kindly share the price list and delivery details for Kerala. Regards']), /formal and polite/);
  assert.equal(bpCustomerStyle([]), '');
  assert.match(bpPromptBlock(bpConfig({bp_mirror_customer:true}), {userMsgs:['rate?']}), /The customer writes: very short/);
});

test('refer back: a returning customer gets a welcome-back line', () => {
  const now=Date.parse('2026-11-24T10:00:00Z');
  const line=bpReturningLine({lead:{Name:'Anu Thomas', InterestedProduct:'Premium baby set'}, lastCustomerMsgAt:'2026-11-19T10:00:00Z', now});
  assert.match(line, /Anu last wrote 5 days ago and was looking at Premium baby set/);
  assert.equal(bpReturningLine({lead:{}, lastCustomerMsgAt:'2026-11-24T08:00:00Z', now}), ''); // same day → nothing
  assert.equal(bpReturningLine({lead:{}, lastCustomerMsgAt:null, now}), '');
});

test('media note only for a casual sticker', () => {
  const cfg=bpConfig({bp_media_guard:true});
  assert.match(bpPromptBlock(cfg, {mediaTag:'casual'}), /sticker/);
  assert.equal(bpPromptBlock(cfg, {mediaTag:'product'}), '');
});

test('ban bot phrases', () => {
  assert.equal(bpStripBotPhrases('Great question! The Premium set is ₹899. I\'d be happy to help. Is there anything else I can help you with?'), 'The Premium set is ₹899.');
  assert.equal(bpStripBotPhrases('Dear customer, delivery takes 3-6 days. Feel free to reach out anytime!'), 'Delivery takes 3-6 days.');
  assert.equal(bpStripBotPhrases('Certainly! Here is the link https://shop.example/p?id=1 for you.'), 'Here is the link https://shop.example/p?id=1 for you.');
  assert.equal(bpStripBotPhrases('As an AI, I can share that the price is ₹500.'), 'I can share that the price is ₹500.');
  // A reply that is nothing but filler is left alone rather than sent empty.
  assert.equal(bpStripBotPhrases('I\'d be happy to help!'), 'I\'d be happy to help!');
  // The OPTIONS line is never touched.
  assert.equal(bpStripBotPhrases('Thank you for reaching out! Which one?\nOPTIONS: 📸 Photos | 💰 Prices'), 'Which one?\nOPTIONS: 📸 Photos | 💰 Prices');
});

test('fewer exclamation marks and emojis', () => {
  assert.equal(bpCalmPunctuation('Yes available!! 😊🎉 Free delivery! 👍'), 'Yes available! 😊 Free delivery.');
  assert.equal(bpCalmPunctuation('👨‍👩‍👧 family pack 🇮🇳'), '👨‍👩‍👧 family pack');
  assert.equal(bpCalmPunctuation('No emoji here.'), 'No emoji here.');
  assert.equal(bpCalmPunctuation('Hi! 😊\nOPTIONS: 📸 Photos | 💰 Prices'), 'Hi! 😊\nOPTIONS: 📸 Photos | 💰 Prices');
});

test('one question per message: keeps the last one', () => {
  assert.equal(bpOneQuestion('It is ₹899. Would you like photos? Or shall I share sizes?'), 'It is ₹899. Shall I share sizes?');
  assert.equal(bpOneQuestion('ഡെലിവറി 3-6 ദിവസം. ഫോട്ടോ വേണോ? സൈസ് പറയാമോ?'), 'ഡെലിവറി 3-6 ദിവസം. സൈസ് പറയാമോ?');
  assert.equal(bpOneQuestion('Only one? Fine.'), 'Only one? Fine.');
  assert.equal(bpOneQuestion('See https://x.example/a?b=1 here. Want it?'), 'See https://x.example/a?b=1 here. Want it?');
});

test('split: paragraphs become messages, lists stay together', () => {
  assert.deepEqual(bpSplitReply('Yes available 👍\n\nPrice is ₹899 with free delivery anywhere in India.\n\nWant photos?'),
    ['Yes available 👍', 'Price is ₹899 with free delivery anywhere in India.', 'Want photos?']);
  const long='Yes, the Premium baby set is available in white. It is ₹899 with free delivery across India. Name printing is available on this set and takes 3-4 days to make. Delivery after that is 3-6 days in Kerala. Want me to send photos?';
  const parts=bpSplitReply(long);
  assert.ok(parts.length>=2 && parts.length<=3, String(parts.length));
  assert.equal(parts.join(' '), long);
  const summary='Order summary:\n- Set x1 ₹899\n- Delivery free\nTotal ₹899. Please confirm the address and pay the advance to start the order today.';
  assert.deepEqual(bpSplitReply(summary), [summary]);
  assert.deepEqual(bpSplitReply('Short reply.'), ['Short reply.']);
  assert.equal(bpSplitReply('a\n\nb\n\nc\n\nd\n\ne is a longer paragraph so the whole reply passes the minimum length').length<=3, true);
});

test('typing delay: longer text, longer pause, within limits', () => {
  assert.equal(bpTypingDelayMs('ok', 0.5), 1200);
  assert.ok(bpTypingDelayMs('x'.repeat(500), 1)<=4600);
  assert.ok(bpTypingDelayMs('x'.repeat(80), 0.5)>bpTypingDelayMs('x', 0.5));
});

test('human hours: 9 AM to 8 PM local time, Sunday off', () => {
  // 2026-11-30 is a Monday. India is UTC+5:30.
  assert.equal(bpInHumanHours(Date.parse('2026-11-30T05:00:00Z'), 'Asia/Kolkata'), true);  // 10:30 AM Mon
  assert.equal(bpInHumanHours(Date.parse('2026-11-30T02:00:00Z'), 'Asia/Kolkata'), false); // 7:30 AM
  assert.equal(bpInHumanHours(Date.parse('2026-11-30T15:00:00Z'), 'Asia/Kolkata'), false); // 8:30 PM
  assert.equal(bpInHumanHours(Date.parse('2026-11-29T05:00:00Z'), 'Asia/Kolkata'), false); // Sunday
  assert.equal(bpInHumanHours(Date.parse('2026-11-29T05:00:00Z'), 'Asia/Dubai'), false);   // Sunday in Dubai too
  const c={bot_config:JSON.stringify({bp_human_hours:true, timezone:'Asia/Kolkata'})};
  assert.equal(bpFollowupHold(c, Date.parse('2026-11-29T05:00:00Z')), true);
  assert.equal(bpFollowupHold(c, Date.parse('2026-11-30T05:00:00Z')), false);
  assert.equal(bpFollowupHold({bot_config:'{}'}, Date.parse('2026-11-29T05:00:00Z')), false); // switch off
});

test('back off: a follow-up seen but not answered holds the next one for 48 h', () => {
  const now=Date.parse('2026-11-24T10:00:00Z');
  const seen=[{sent_at:'2026-11-23T09:00:00Z', read_at:'2026-11-23T09:05:00Z', replied_at:null}];
  assert.equal(bpBackOffHold(seen, now), true);
  assert.equal(bpBackOffHold(seen, Date.parse('2026-11-25T09:06:00Z')), false); // 48 h passed
  assert.equal(bpBackOffHold([{...seen[0], replied_at:'2026-11-23T10:00:00Z'}], now), false);
  assert.equal(bpBackOffHold([{sent_at:'2026-11-23T09:00:00Z', read_at:null}], now), false); // not seen
  assert.equal(bpBackOffHold([], now), false);
  // Only the latest send counts.
  assert.equal(bpBackOffHold([...seen, {sent_at:'2026-11-24T09:00:00Z', read_at:null}], now), false);
});

test('image tag parsing', () => {
  assert.deepEqual(bpParseImageTag('A pink baby romper with a name print.\nTAG: product'), {description:'A pink baby romper with a name print.', tag:'product'});
  assert.deepEqual(bpParseImageTag('A good morning flower card\n**TAG:** casual'), {description:'A good morning flower card', tag:'casual'});
  assert.equal(bpParseImageTag('Explicit photo\nTAG: abusive').tag, 'abusive');
  assert.equal(bpParseImageTag('A forwarded political poster\nTAG: Unrelated').tag, 'unrelated');
  assert.deepEqual(bpParseImageTag('No tag line at all'), {description:'No tag line at all', tag:'product'}); // unsure → product
  assert.equal(bpParseImageTag('x\nTAG: weird').tag, 'product');
  assert.match(bpUnrelatedMediaReply('ml'), /ടീം/);
  assert.match(bpUnrelatedMediaReply('fr'), /Our team/);
});

test('all switches on: a typical bot reply comes out human', () => {
  const cfg=bpConfig(ALL_ON);
  const out=bpPolishReply(cfg, 'Great question!! The Premium set is ₹899 😊🎉 Would you like photos? Shall I share sizes? Is there anything else I can help you with?');
  assert.equal(out, 'The Premium set is ₹899 😊 Shall I share sizes?');
});

// ── Wiring (worker.js / followup-v3.js) ──────────────────────────────────────────────────────────
import {engineBpMarkReadTyping, engineBotPersonaPromptBlock} from './worker.js';
import {fv3ProcessClient} from './followup-v3.js';

test('read receipt + typing goes to the chat\'s own WhatsApp number', async () => {
  const calls=[];
  const orig=globalThis.fetch;
  globalThis.fetch=async (url, init)=>{ calls.push({url:String(url), init}); return new Response('{}', {status:200}); };
  try{
    assert.equal(await engineBpMarkReadTyping({wa_phone_id:'111', wa_token:'acct'}, 'wamid.ABC', {wa_phone_id:'222', wa_token:'inbox'}), true);
    assert.equal(await engineBpMarkReadTyping({wa_phone_id:'111', wa_token:'acct'}, 'not-a-wamid'), false);
    assert.equal(await engineBpMarkReadTyping({}, 'wamid.ABC'), false);
  }finally{ globalThis.fetch=orig; }
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /graph\.facebook\.com\/v\d+\.\d+\/222\/messages$/);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer inbox');
  assert.deepEqual(JSON.parse(calls[0].init.body), {messaging_product:'whatsapp', status:'read', message_id:'wamid.ABC', typing_indicator:{type:'text'}});
});

test('reply prompt gets the human-like block only when a switch is on', () => {
  assert.equal(engineBotPersonaPromptBlock({bot_config:'{}'}, {}), '');
  const block=engineBotPersonaPromptBlock({bot_config:JSON.stringify({bp_mirror_customer:true, bp_refer_back:true})},
    {activeHistory:[{role:'user', content:'rate?'}], rqUserText:'pls send pic', lead:{Name:'Anu', InterestedProduct:'Romper'}, lastCustomerMsgAt:new Date(Date.now()-3*86400000).toISOString()});
  assert.match(block, /MIRROR THE CUSTOMER/);
  assert.match(block, /very short messages/);
  assert.match(block, /RETURNING CUSTOMER: Anu last wrote 3 days ago and was looking at Romper/);
});

test('Follow-up V3 sends nothing on a Sunday with human hours on', async () => {
  const sunday=Date.parse('2026-11-29T06:00:00Z');
  const c={Id:7, bot_config:JSON.stringify({bp_human_hours:true, timezone:'Asia/Kolkata'})};
  const settings={cfg:{paused:false, weekly_digest:false}, row:{maint_at:new Date(sunday).toISOString()}};
  const deps={humanHoursHold:(cl, now)=>now===sunday && JSON.parse(cl.bot_config).bp_human_hours===true};
  const out=await fv3ProcessClient({DB:null}, deps, c, settings, {now:sunday});
  assert.deepEqual(out, {sent:0, checked:0, held:'human_hours'});
});
