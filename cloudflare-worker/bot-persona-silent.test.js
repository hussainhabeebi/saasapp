// 🧑 Human-like chat → 🤫 Silent for unknown questions (bp_silent_unknown).
import test from 'node:test';
import assert from 'node:assert/strict';
import {BP_TOGGLES, BP_RULES, bpConfig, bpPromptBlock, bpPolishReply, bpIsSilentReply} from './bot-persona.js';

test('bp_silent_unknown is a Human-like chat switch, off by default', ()=>{
  assert.ok(BP_TOGGLES.includes('bp_silent_unknown'));
  assert.equal(bpConfig({}).silent_unknown, false);
  assert.equal(bpConfig({bot_config:JSON.stringify({bp_silent_unknown:true})}).silent_unknown, true);
});

test('the prompt rule is added only when the switch is on', ()=>{
  assert.ok(!bpPromptBlock(bpConfig({bp_empathy:true})).includes('STAY SILENT'));
  const block=bpPromptBlock(bpConfig({bp_silent_unknown:true}));
  assert.ok(block.includes(BP_RULES.silent_unknown));
  assert.match(block, /single word SILENT/);
});

test('SILENT replies are recognised; normal replies are not', ()=>{
  for(const t of ['SILENT', ' silent ', '[SILENT]', '**SILENT**', 'SILENT.', '(SILENT)', 'Hmm\nSILENT']) assert.equal(bpIsSilentReply(t), true, t);
  for(const t of ['', 'The silent auction is on Friday', 'We stay silent on Sundays.', 'Price is 200 AED']) assert.equal(bpIsSilentReply(t), false, t);
});

test('polish leaves a SILENT reply untouched', ()=>{
  const cfg=bpConfig({bp_silent_unknown:true, bp_ban_phrases:true, bp_calm_punctuation:true, bp_one_question:true, bp_strict_relevance:true});
  assert.equal(bpPolishReply(cfg, 'SILENT', {botSpoke:true}), 'SILENT');
});
