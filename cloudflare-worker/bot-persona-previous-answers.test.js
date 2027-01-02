// 🧠 Understand previous answers (bot_config.bp_previous_answers) — bot-persona.js + worker wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bpConfig, bpPromptBlock, bpRepeatNote, bpDedupeParts, bpSimilarity, BP_TOGGLES} from './bot-persona.js';
import {engineBotPersonaPromptBlock, engineAppendAgentReply, engineHistoryLine, engineBpRememberSent, engineBpRecentSent} from './worker.js';

const ASK='Hi, I want to see how the AI CRM connects with Travel APIs ? Malayalam Pls';
const ANSWER='AI CRM എങ്ങനെയാണ് Travel API-കളുമായി ബന്ധിപ്പിക്കുന്നതെന്ന് അറിയണമെങ്കിൽ, ഞങ്ങളുടെ ടീം നിങ്ങളെ സഹായിക്കും.';

test('the switch is off by default and read from bot_config', ()=>{
  assert.ok(BP_TOGGLES.includes('bp_previous_answers'));
  assert.equal(bpConfig({}).previous_answers, false);
  assert.equal(bpConfig({bot_config:JSON.stringify({bp_previous_answers:true})}).previous_answers, true);
  assert.equal(bpPromptBlock(bpConfig({}), {history:[{role:'user', content:ASK}], userText:ASK}), '');
});

test('the rule is in the prompt when on', ()=>{
  const block=bpPromptBlock(bpConfig({bp_previous_answers:true}), {});
  assert.match(block, /KNOW WHAT WAS ALREADY SAID/);
  assert.match(block, /each short message of a reply that was sent in parts/);
});

test('the same question asked again → the AI is told what was already answered (files too)', ()=>{
  const history=[{role:'user', content:ASK}, {role:'assistant', content:ANSWER, files:['Leadvyne-Travel-AI-CRM-Malayalam-Brochure.pdf']}];
  const note=bpRepeatNote(history, ASK);
  assert.match(note, /REPEATED QUESTION/);
  assert.match(note, /Do NOT send that reply again/);
  assert.ok(note.includes(ANSWER));
  assert.match(note, /Brochure\.pdf/);
  const block=bpPromptBlock(bpConfig({bp_previous_answers:true}), {history, userText:ASK});
  assert.match(block, /REPEATED QUESTION/);
});

test('a new question, a short "ok" or an unanswered repeat gets no repeat note', ()=>{
  const history=[{role:'user', content:ASK}, {role:'assistant', content:ANSWER}, {role:'user', content:'ok'}];
  assert.equal(bpRepeatNote(history, 'What is the price for the yearly plan?'), '');
  assert.equal(bpRepeatNote(history, 'ok'), '');
  assert.equal(bpRepeatNote([{role:'user', content:ASK}], ASK), '');
});

test('split answers: a part repeating an earlier part or a recent message is dropped, one is always kept', ()=>{
  const parts=['The yearly plan is ₹24,000 with all travel APIs included.', 'It connects to Amadeus, TBO and Riya for live fares.', 'The yearly plan is ₹24,000 with all travel APIs included!'];
  assert.deepEqual(bpDedupeParts(parts, []), parts.slice(0, 2));
  assert.deepEqual(bpDedupeParts(parts, ['It connects to Amadeus, TBO and Riya for live fares.']), [parts[0]]);
  assert.deepEqual(bpDedupeParts([parts[1]], [parts[1]]), [parts[1]]);
  assert.ok(bpSimilarity(ANSWER, ANSWER+' ') === 1);
});

test('worker: the persona block passes history so a repeat is spotted', ()=>{
  const c={bot_config:JSON.stringify({bp_previous_answers:true})};
  const block=engineBotPersonaPromptBlock(c, {activeHistory:[{role:'user', content:ASK}, {role:'assistant', content:ANSWER}], rqUserText:ASK});
  assert.match(block, /REPEATED QUESTION/);
  assert.equal(engineBotPersonaPromptBlock({bot_config:'{}'}, {activeHistory:[{role:'user', content:ASK}, {role:'assistant', content:ANSWER}], rqUserText:ASK}), '');
});

test('worker: files sent are shown to the AI in the history line', ()=>{
  assert.equal(engineHistoryLine({role:'assistant', content:'Here you go', files:['a.pdf']}), 'assistant: Here you go [also sent the file: a.pdf]');
  assert.equal(engineHistoryLine({role:'assistant', content:'Here you go'}), 'assistant: Here you go');
});

test('worker: a short split part echoing back is not recorded as a staff message', ()=>{
  const hist=[{role:'assistant', content:'Long first part of the answer.\n\nSee you at 5 pm'}];
  // default: a 14-char echo is below the 20-char substring rule → wrongly kept as staff
  assert.ok(engineAppendAgentReply(hist, {content:'See you at 5 pm'}, 'T'));
  assert.equal(engineAppendAgentReply(hist, {content:'See you at 5 pm'}, 'T', {minEchoChars:12}), null);
  engineBpRememberSent('conv-77', 'Sure, sending now');
  assert.deepEqual(engineBpRecentSent('conv-77'), ['Sure, sending now']);
  assert.equal(engineAppendAgentReply([], {content:'Sure, sending now'}, 'T', {sentTexts:engineBpRecentSent('conv-77')}), null);
});
