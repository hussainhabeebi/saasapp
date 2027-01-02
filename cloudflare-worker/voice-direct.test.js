// Voice notes at travel agencies are answered directly — never forced into the welcome /
// qualification sequence (voice-direct.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vdIsHeardVoice, vdPromptBlock, vdMayStartCollector, VOICE_DIRECT_RULE } from './voice-direct.js';
import { engineBotPersonaPromptBlock, engineBuildFaqSystemPrompt } from './worker.js';

const FAILED='(SYSTEM NOTE — NOT THE CUSTOMER\'S WORDS: the customer sent a voice note but transcription failed due to a technical issue. Ask them to please resend the voice note or type their question instead.)';

test('a heard voice note is told apart from a typed message and from a failed transcription', ()=>{
  assert.equal(vdIsHeardVoice('voice', 'What is the price of the Kashmir package?'), true);
  assert.equal(vdIsHeardVoice('text', 'What is the price of the Kashmir package?'), false);
  assert.equal(vdIsHeardVoice('voice', FAILED), false);
  assert.equal(vdIsHeardVoice('voice', '   '), false);
});

test('a voice price question never starts the fare collector; typed asks still do', ()=>{
  assert.equal(vdMayStartCollector('voice', 'Kashmir package price for December?'), false);
  assert.equal(vdMayStartCollector('text', 'Kashmir package price for December?'), true);
  // An unclear voice note reaches the AI with its "please resend or type" note.
  assert.equal(vdMayStartCollector('voice', FAILED), true);
});

test('the rule says answer first, no qualification questions, nothing asked twice, resend if unclear', ()=>{
  assert.match(VOICE_DIRECT_RULE, /Answer exactly what the customer asked/);
  assert.match(VOICE_DIRECT_RULE, /Price → give the price\. Dates → give the available dates\. Inclusions → list the inclusions/);
  assert.match(VOICE_DIRECT_RULE, /which package, which month, how many people, where they are starting from/);
  assert.match(VOICE_DIRECT_RULE, /already said/);
  assert.match(VOICE_DIRECT_RULE, /at most ONE short next question/);
  assert.match(VOICE_DIRECT_RULE, /send the voice message again or type their question/);
});

test('the block applies to travel agencies on a voice turn only, and stands aside for the receptionist', ()=>{
  assert.equal(vdPromptBlock({voiceDirect:true}, {travel:true}), '\n\n'+VOICE_DIRECT_RULE);
  assert.equal(vdPromptBlock({voiceDirect:false}, {travel:true}), '');
  assert.equal(vdPromptBlock({voiceDirect:true}, {travel:false}), '');
  assert.equal(vdPromptBlock({voiceDirect:true}, {travel:true, receptionist:true}), '');
  assert.equal(vdPromptBlock(null, {travel:true}), '');
});

test('the AI prompt of a travel agency carries the voice rule for a voice turn', ()=>{
  const travel={industry:'travel', bot_config:'{}', main_prompt:'You are the assistant of Sky Tours.'};
  assert.match(engineBotPersonaPromptBlock(travel, {voiceDirect:true}), /VOICE MESSAGE/);
  assert.doesNotMatch(engineBotPersonaPromptBlock(travel, {voiceDirect:false}), /VOICE MESSAGE/);
  assert.doesNotMatch(engineBotPersonaPromptBlock({...travel, industry:'healthcare'}, {voiceDirect:true}), /VOICE MESSAGE/);
  const sys=engineBuildFaqSystemPrompt(travel, {voiceDirect:true, activeHistory:[]}, '', 'travel', 'en', true, 'INQUIRY');
  assert.match(sys, /VOICE MESSAGE[\s\S]*Do NOT start with the welcome or qualification questions/);
});
