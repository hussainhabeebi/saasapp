// Sarvam retired bulbul:v2 — every voice reply went out as text with
// "Model 'bulbul:v2' has been deprecated. Please use 'bulbul:v3' instead.". A refused request now
// moves to the model Sarvam names, then drops the speaker, then the sample rate (never the codec).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineSarvamTtsRetryBody } from './worker.js';

const base={text:'hi', target_language_code:'ml-IN', speaker:'anushka', model:'bulbul:v2', speech_sample_rate:16000, output_audio_codec:'opus'};

test('the model Sarvam names as the replacement is used', ()=>{
  const err='{"error":{"message":"Model \'bulbul:v2\' has been deprecated. Please use \'bulbul:v3\' instead.","code":"invalid_request_error"}}';
  assert.deepEqual(engineSarvamTtsRetryBody(base, 400, err), {...base, model:'bulbul:v3'});
});

test('any other refusal → no speaker, then no sample rate, then give up; codec always kept', ()=>{
  const v3={...base, model:'bulbul:v3'};
  const noSpeaker=engineSarvamTtsRetryBody(v3, 400, 'speaker anushka is not valid for bulbul:v3');
  assert.equal('speaker' in noSpeaker, false);
  assert.equal(noSpeaker.model, 'bulbul:v3');
  const noRate=engineSarvamTtsRetryBody(noSpeaker, 422, 'bad sample rate');
  assert.equal('speech_sample_rate' in noRate, false);
  assert.equal(noRate.output_audio_codec, 'opus');
  assert.equal(engineSarvamTtsRetryBody(noRate, 400, 'still bad'), null);
});

test('auth / quota / server errors are not retried with a different body', ()=>{
  for(const status of [401, 403, 429, 500]) assert.equal(engineSarvamTtsRetryBody(base, status, 'use \'bulbul:v3\' instead'), null);
});
