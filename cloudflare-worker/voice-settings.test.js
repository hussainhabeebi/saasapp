// Settings → Voice → 🎛️ Voice options — the pure rules (voice-settings.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vxConfig, vxVoiceFor, vxParsePronounce, vxApplyPronounce, vxSpeakPrices, vxIsMostlyLatin, vxDetectScriptLang,
  vxSplitChunks, vxIsClosingMessage, vxSpokenStyle, vxStats, VX_TOGGLES } from './voice-settings.js';

test('every switch is off by default, and reads off a client row or a bot_config string', ()=>{
  const off=vxConfig({});
  assert.equal(off.any, false);
  for(const k of VX_TOGGLES) assert.equal(off[k.slice(3)], false, k);
  assert.equal(off.pace, 1);
  const on=vxConfig({bot_config:JSON.stringify({vx_intro_voice:true, vx_pace:9, vx_speaker:'Karun!', vx_speakers:{ml:'vidya', xx:'arya'}})});
  assert.equal(on.intro_voice, true);
  assert.equal(on.any, true);
  assert.equal(on.pace, 1.5, 'speed is clamped');
  assert.equal(on.speaker, 'karun');
  assert.deepEqual(on.speakers, {ml:'vidya'}, 'unknown languages dropped');
  assert.equal(vxConfig('not json').any, false);
  assert.equal(vxConfig({bot_config:{vx_typing:'yes'}}).typing, false, 'only true counts');
});

test('voice choice: per-language voice wins, and nothing changes while the switch is off', ()=>{
  const bc={vx_speaker:'karun', vx_speakers:{ml:'vidya'}, vx_pace:1.25};
  assert.deepEqual(vxVoiceFor(vxConfig(bc), 'ml'), {speaker:'', pace:1});
  const cfg=vxConfig({...bc, vx_voice_choice:true});
  assert.deepEqual(vxVoiceFor(cfg, 'ml'), {speaker:'vidya', pace:1.25});
  assert.deepEqual(vxVoiceFor(cfg, 'hi'), {speaker:'karun', pace:1.25});
});

test('pronunciation list: whole words, any case, longer names first', ()=>{
  const list=vxParsePronounce('LeadVyne = Lead Vine\nLeadVyne Pro -> Lead Vine Pro plus\nbad line\nUmrah: Oom-rah\nsame = SAME');
  assert.equal(list.length, 3);
  assert.equal(vxApplyPronounce('Try leadvyne pro or LeadVyne. LeadVyneX stays.', list), 'Try Lead Vine Pro plus or Lead Vine. LeadVyneX stays.');
  assert.equal(vxApplyPronounce('Your Umrah visa', list), 'Your Oom-rah visa');
});

test('prices are said as number + currency word in the reply language', ()=>{
  assert.equal(vxSpeakPrices('The package is AED 1,200 per person', 'en'), 'The package is 1200 dirhams per person');
  assert.equal(vxSpeakPrices('വില ₹4,500.00 ആണ്', 'ml'), 'വില 4500 രൂപ ആണ്');
  assert.equal(vxSpeakPrices('Only 999 AED today', 'hi'), 'Only 999 दिरहम today');
  assert.equal(vxSpeakPrices('Rs. 250/- only', 'ta'), '250 ரூபாய் only');
  assert.equal(vxSpeakPrices('$20 or €15', 'xx'), '20 dollars or 15 euros', 'unknown language → English words');
});

test('mixed language and script detection', ()=>{
  assert.equal(vxIsMostlyLatin('Ningalkku booking venamo?'), true);
  assert.equal(vxIsMostlyLatin('നിങ്ങൾക്ക് booking വേണോ?'), false);
  assert.equal(vxIsMostlyLatin('ok'), false, 'too short to judge');
  assert.equal(vxDetectScriptLang('നമസ്കാരം, എങ്ങനെ സഹായിക്കാം?'), 'ml');
  assert.equal(vxDetectScriptLang('नमस्ते, कैसे मदद करूँ?'), 'hi');
  assert.equal(vxDetectScriptLang('வணக்கம்'), 'ta');
  assert.equal(vxDetectScriptLang('Hello there'), '');
});

test('long spoken answers split into 2-3 parts at sentence ends; short ones stay whole', ()=>{
  assert.deepEqual(vxSplitChunks('Short answer.'), ['Short answer.']);
  const long='Our clinic opens at nine in the morning every day. Doctor Asha sees patients until one. In the evening Doctor Ravi is available from four to eight. Please come ten minutes early with your old reports. Parking is free for patients.';
  const parts=vxSplitChunks(long);
  assert.ok(parts.length>=2 && parts.length<=3, `got ${parts.length}`);
  assert.equal(parts.join(' '), long, 'nothing lost or reordered');
  for(const p of parts) assert.match(p, /[.!?]$/, 'each part ends at a sentence end');
  assert.deepEqual(vxSplitChunks(long, 1), [long]);
});

test('goodbye / thank-you messages are recognised; questions and longer messages are not', ()=>{
  for(const t of ['Thanks', 'ok thank you so much', 'Thank you sir 🙏', 'bye', 'Ok bye', 'nanni', 'നന്ദി', 'shukriya ji', 'धन्यवाद', 'done, booked', 'Great thanks!', 'thx bro'])
    assert.equal(vxIsClosingMessage(t), true, t);
  for(const t of ['thanks, what is the price?', 'Thank you. Can you also send the brochure for the Dubai package please', 'hi', 'I want to book', ''])
    assert.equal(vxIsClosingMessage(t), false, t);
});

test('match the customer: short question → short spoken answer; upset → calm tone', ()=>{
  const cfg=vxConfig({vx_match_length:true});
  assert.equal(vxSpokenStyle(vxConfig({}), 'price?').maxChars, 0, 'switch off → no change');
  assert.equal(vxSpokenStyle(cfg, 'price?').maxChars, 160);
  assert.equal(vxSpokenStyle(cfg, 'I wanted to know about the umrah package for my parents in March, two people, what is included').maxChars, 300);
  const upset=vxSpokenStyle(cfg, 'my order is delayed again, worst service');
  assert.equal(upset.upset, true);
  assert.match(upset.note, /sorry/i);
});

test('voice numbers: rate, timings, providers and top text reasons', ()=>{
  const rows=[
    {event:'received'},{event:'received'},{event:'received'},{event:'received'},
    {event:'voice_reply', provider:'sarvam', ms:2000},{event:'voice_reply', provider:'cache', ms:100},{event:'voice_reply', provider:'sarvam', ms:4000},
    {event:'text_reply', detail:'Voice not ready within 10 seconds — sent as text'},
    {event:'intro_voice', provider:'sarvam'},{event:'staff_voice', provider:'brand'},
  ];
  const st=vxStats(rows);
  assert.equal(st.received, 4);
  assert.equal(st.voice_replies, 3);
  assert.equal(st.voice_rate, 75);
  assert.equal(st.median_ms, 2000);
  assert.equal(st.cached, 1);
  assert.deepEqual(st.extra, {intro:1, outro:0, staff:1, summary:0});
  assert.equal(st.providers.sarvam, 3);
  assert.equal(st.top_text_reasons[0].count, 1);
  assert.equal(vxStats([]).voice_rate, null);
});
