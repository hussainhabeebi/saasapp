// Persona & Tone → 🧠 Smarter WhatsApp agent: reactions, quote replies, "let me check", learn our voice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bpSmartConfig, bpAckReaction, bpPickQuoteTarget, bpLooksLikeQuestion, bpExtractCheck, bpCheckReply,
  bpVoiceSampleOk, bpPickVoiceSamples, bpVoicePromptBlock, BP_CHECK_RULE, bpConfig,
} from './bot-persona.js';
import { engineBotPersonaPromptBlock, engineBpRememberQuote, engineBpTakeQuote, engineJoinBurstTexts } from './worker.js';

test('all four switches are off unless set; they are separate from the twelve human-like switches', () => {
  const off = bpSmartConfig({ bot_config: '{}' });
  assert.deepEqual(off, { wa_reactions: false, wa_quote: false, let_me_check: false, learn_voice: false, voice_notes: '', any: false });
  const on = bpSmartConfig({ bot_config: JSON.stringify({ bp_wa_quote: true, bp_voice_notes: '  Short  ' }) });
  assert.equal(on.wa_quote, true); assert.equal(on.any, true); assert.equal(on.voice_notes, 'Short');
  assert.equal(bpConfig({ bot_config: JSON.stringify({ bp_wa_quote: true }) }).any, false);
  assert.equal(bpSmartConfig(null).any, false);
  assert.equal(bpSmartConfig({ bot_config: JSON.stringify({ bp_let_me_check: 'yes' }) }).let_me_check, false);
});

test('reactions: plain ok / thanks / 👍 after a statement', () => {
  const last = 'Your order is confirmed, it ships tomorrow.';
  assert.equal(bpAckReaction('ok', last), '👍');
  assert.equal(bpAckReaction('Okay da', last), '👍');
  assert.equal(bpAckReaction('k', last), '👍');
  assert.equal(bpAckReaction('sheri', last), '👍');
  assert.equal(bpAckReaction('ok noted.', last), '👍');
  assert.equal(bpAckReaction('Thanks!', last), '❤️');
  assert.equal(bpAckReaction('ok thank you so much', last), '❤️');
  assert.equal(bpAckReaction('thank u bro 🙏', last), '❤️');
  assert.equal(bpAckReaction('👍', last), '👍');
  assert.equal(bpAckReaction('👍🏽', last), '👍');
  assert.equal(bpAckReaction('🙏', last), '❤️');
});

test('reactions: anything that needs a reply gets one', () => {
  const last = 'Your order is confirmed.';
  assert.equal(bpAckReaction('ok', 'Shall I book it for Friday?'), '');       // the bot asked → "ok" is an answer
  assert.equal(bpAckReaction('ok', 'Pick one\nOPTIONS: Red | Blue'), '');
  assert.equal(bpAckReaction('ok', ''), '');                                   // no bot message yet
  assert.equal(bpAckReaction('ok but what about the blue one', last), '');
  assert.equal(bpAckReaction('thanks, when will it arrive', last), '');
  assert.equal(bpAckReaction('😡', last), '');
  assert.equal(bpAckReaction('not ok', last), '');
  assert.equal(bpAckReaction('', last), '');
});

test('quote target: the earlier question in a burst, never the last message', () => {
  assert.equal(bpPickQuoteTarget([{ messageId: '11', text: 'price of the red one?' }, { messageId: '12', text: 'need it by friday' }]), '11');
  assert.equal(bpPickQuoteTarget([{ messageId: '11', text: 'hi' }, { messageId: '12', text: 'price?' }]), '');
  assert.equal(bpPickQuoteTarget([{ messageId: '11', text: 'Is size 6 available' }, { messageId: '12', text: 'for my baby' }, { messageId: '13', text: '6 months' }]), '11');
  assert.equal(bpPickQuoteTarget([{ messageId: '11', text: 'hello' }, { messageId: '12', text: 'good morning' }]), '');
  assert.equal(bpPickQuoteTarget([{ messageId: '11', text: 'price?' }]), '');
  assert.equal(bpPickQuoteTarget([{ messageId: '', text: 'price?' }, { messageId: '12', text: 'x' }]), '');
  assert.equal(bpLooksLikeQuestion('ethra aanu rate'), true);
  assert.equal(bpLooksLikeQuestion('send pics'), false);
});

test('quote memory is per conversation, used once, and expires', () => {
  engineBpRememberQuote('c1', '55', 1000);
  assert.equal(engineBpTakeQuote('c2', 2000), '');
  assert.equal(engineBpTakeQuote('c1', 2000), '55');
  assert.equal(engineBpTakeQuote('c1', 3000), '');
  engineBpRememberQuote('c3', '56', 0);
  assert.equal(engineBpTakeQuote('c3', 4 * 60 * 1000), '');
});

test('the burst join is unchanged', () => {
  assert.equal(engineJoinBurstTexts(['a', 'a', ' b ']), 'a\nb');
});

test('let me check: the CHECK line is removed and returned', () => {
  assert.deepEqual(bpExtractCheck('CHECK: stock of size 6 blue\nLet me check with the team and get back to you.'),
    { text: 'Let me check with the team and get back to you.', check: 'stock of size 6 blue' });
  assert.deepEqual(bpExtractCheck('**CHECK:** bulk discount for 50 pcs\n\nI\'ll confirm shortly 🙏\nOPTIONS: Yes | No'),
    { text: 'I\'ll confirm shortly 🙏\nOPTIONS: Yes | No', check: 'bulk discount for 50 pcs' });
  assert.deepEqual(bpExtractCheck('[CHECK: Friday slot]'), { text: '', check: 'Friday slot' });
  assert.deepEqual(bpExtractCheck('The price is ₹899.'), { text: 'The price is ₹899.', check: '' });
  assert.deepEqual(bpExtractCheck('Please check the link: x.com'), { text: 'Please check the link: x.com', check: '' });
  assert.match(bpCheckReply('en'), /check/i);
  assert.match(bpCheckReply('ml'), /ടീ/);
});

test('voice samples: what is worth learning', () => {
  assert.equal(bpVoiceSampleOk('Hi dear, ₹899 aanu, free delivery 😊'), true);
  assert.equal(bpVoiceSampleOk('k'), false);
  assert.equal(bpVoiceSampleOk('https://shop.example.com/p/1'), false);
  assert.equal(bpVoiceSampleOk('Pick one\nOPTIONS: A | B'), false);
  assert.equal(bpVoiceSampleOk('x'.repeat(700)), false);
});

test('voice samples: yours first, then the closest to the question, switched-off ones skipped', () => {
  const samples = [
    { id: 1, text: 'Good morning dear', source: 'agent', enabled: 1, created_at: '2026-11-01' },
    { id: 2, text: 'Size 6 undo dear, ₹899', customer_text: 'size 6 available?', source: 'agent', enabled: 1, created_at: '2026-10-01' },
    { id: 3, text: 'Sheri, sending now', source: 'manual', enabled: 1, created_at: '2026-09-01' },
    { id: 4, text: 'Old style we stopped using', source: 'manual', enabled: 0, created_at: '2026-11-10' },
    { id: 5, text: 'Good morning dear', source: 'agent', enabled: 1, created_at: '2026-08-01' },
  ];
  const picked = bpPickVoiceSamples(samples, 'is size 6 available', 8).map(s => s.id);
  assert.deepEqual(picked, [3, 2, 1]);
  assert.equal(bpPickVoiceSamples(samples, '', 1).length, 1);
});

test('voice prompt: notes win, facts are not copied, empty when nothing is set', () => {
  assert.equal(bpVoicePromptBlock({}), '');
  const block = bpVoicePromptBlock({ notes: 'Start with Hi dear', samples: [{ text: 'Sheri dear', customer_text: 'rate?', source: 'agent', enabled: 1 }] });
  assert.match(block, /YOUR VOICE/);
  assert.match(block, /Never copy prices/);
  assert.match(block, /Tone notes from the business .*Start with Hi dear/);
  assert.match(block, /Customer: "rate\?" → Team: "Sheri dear"/);
});

test('the persona prompt block adds the check rule and the voice only when switched on', () => {
  const state = { activeHistory: [{ role: 'user', content: 'hi' }], rqUserText: 'rate?', bpVoiceSamples: [{ text: 'Sheri dear', source: 'agent', enabled: 1 }] };
  assert.equal(engineBotPersonaPromptBlock({ bot_config: '{}' }, state), '');
  const both = engineBotPersonaPromptBlock({ bot_config: JSON.stringify({ bp_let_me_check: true, bp_learn_voice: true }) }, state);
  assert.ok(both.includes(BP_CHECK_RULE));
  assert.match(both, /Team: "Sheri dear"/);
  const checkOnly = engineBotPersonaPromptBlock({ bot_config: JSON.stringify({ bp_let_me_check: true }) }, state);
  assert.ok(checkOnly.includes('CHECK:')); assert.doesNotMatch(checkOnly, /YOUR VOICE/);
});
