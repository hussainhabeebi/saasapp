// Sarvam speech-to-text is tried first for a voice note (client key); anything going wrong
// returns null so Gemini transcribes as before. The language Sarvam heard is kept for the reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineSarvamTranscribeVoice } from './worker.js';

const audio=Buffer.from('x'.repeat(400)).toString('base64');

test('Malayalam voice note → Malayalam transcript and language', async()=>{
  const calls=[];
  const fetchFn=async(url, opts)=>{
    calls.push({url, key:opts.headers['api-subscription-key'], model:opts.body.get('model'), lang:opts.body.get('language_code'), file:opts.body.get('file')});
    return Response.json({transcript:'ഇൻഡക്സ് കോസ്റ്റ് എന്താണ്?', language_code:'ml-IN'});
  };
  const r=await engineSarvamTranscribeVoice({}, 'sk_test_123456', 'audio/ogg; codecs=opus', audio, {fetchFn});
  assert.deepEqual(r, {text:'ഇൻഡക്സ് കോസ്റ്റ് എന്താണ്?', lang:'ml'});
  assert.equal(calls[0].url, 'https://api.sarvam.ai/speech-to-text');
  assert.equal(calls[0].key, 'sk_test_123456');
  assert.equal(calls[0].lang, 'unknown', 'Sarvam detects the language');
  assert.equal(calls[0].file.type, 'audio/ogg');
});

test('a rejected model name → once more with Sarvam\'s default model', async()=>{
  const models=[];
  const fetchFn=async(url, opts)=>{
    models.push(opts.body.get('model'));
    return models.length===1?new Response('{"error":"invalid model"}', {status:400}):Response.json({transcript:'hello', language_code:'en-IN'});
  };
  const r=await engineSarvamTranscribeVoice({}, 'k', 'audio/ogg', audio, {fetchFn});
  assert.deepEqual(r, {text:'hello', lang:'en'});
  assert.deepEqual(models, ['saarika:v2.5', null]);
});

test('no key, a failing API or an empty transcript → null (Gemini takes over)', async()=>{
  assert.equal(await engineSarvamTranscribeVoice({}, '', 'audio/ogg', audio), null);
  assert.equal(await engineSarvamTranscribeVoice({}, 'k', 'audio/ogg', audio, {fetchFn:async()=>new Response('nope', {status:401})}), null);
  assert.equal(await engineSarvamTranscribeVoice({}, 'k', 'audio/ogg', audio, {fetchFn:async()=>{ throw new Error('network'); }}), null);
  assert.equal(await engineSarvamTranscribeVoice({}, 'k', 'audio/ogg', audio, {fetchFn:async()=>Response.json({transcript:''})}), null);
});
