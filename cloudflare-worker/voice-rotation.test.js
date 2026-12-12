import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  engineHedgeAi4BharatTts,
  engineResolveSarvamCredential,
  engineRunLiveVoiceTtsRotation,
} from './worker.js';

test('client Sarvam key wins; Worker key remains identifiable for quota enforcement',()=>{
  assert.deepEqual(
    engineResolveSarvamCredential({SARVAM_API_KEY:'worker-key'},{sarvam_api_key:'client-key'}),
    {apiKey:'client-key',source:'client'}
  );
  assert.deepEqual(
    engineResolveSarvamCredential({SARVAM_API_KEY:'worker-key'},{}),
    {apiKey:'worker-key',source:'worker'}
  );
});

test('returns Piper immediately and never starts heavier or paid providers',async()=>{
  const calls=[];
  const result=await engineRunLiveVoiceTtsRotation(
    async()=>{ calls.push('piper'); return new Uint8Array([1]).buffer; },
    async()=>{ calls.push('ai4bharat'); return null; },
    async()=>{ calls.push('sarvam'); return null; },
    20
  );
  assert.equal(result.provider,'piper');
  assert.deepEqual(calls,['piper']);
});

test('rotates Piper then AI4Bharat without spending Sarvam when local audio succeeds',async()=>{
  const calls=[];
  const result=await engineRunLiveVoiceTtsRotation(
    async()=>{ calls.push('piper'); return null; },
    async()=>{ calls.push('ai4bharat'); return new Uint8Array([1]).buffer; },
    async()=>{ calls.push('sarvam'); return new Uint8Array([2]).buffer; },
    20
  );
  assert.equal(result.provider,'ai4bharat');
  assert.deepEqual(calls,['piper','ai4bharat']);
});

test('AI4Bharat/Sarvam hedge still returns text on schedule when both stall',async()=>{
  const started=Date.now();
  const audio=await engineHedgeAi4BharatTts(
    ()=>new Promise(()=>{}),
    ()=>new Promise(()=>{}),
    2,
    15
  );
  assert.equal(audio,null);
  assert.ok(Date.now()-started<100);
});

test('voice summary transcript labels turns and keeps the most recent ones within budget',async()=>{
  const {engineBuildVoiceSummaryTranscript}=await import('./worker.js');
  const transcript=engineBuildVoiceSummaryTranscript([
    {role:'user',content:'old question'},
    {role:'system',content:'ignored'},
    {role:'assistant',content:'  old\n answer '},
    {role:'user',content:''},
    {role:'user',content:'latest question'},
  ]);
  assert.equal(transcript,'Customer: old question\nBusiness: old answer\nCustomer: latest question');
  const trimmed=engineBuildVoiceSummaryTranscript([
    {role:'user',content:'a'.repeat(50)},
    {role:'assistant',content:'b'.repeat(50)},
  ],70);
  assert.equal(trimmed,'Business: '+'b'.repeat(50));
});

test('live voice reply sends the client Sarvam key to Sarvam, then serves repeats from cache',async()=>{
  const {engineLiveVoiceAudio}=await import('./worker.js');
  const calls=[];
  const tts=async(_env,text,lang,key,timeoutMs)=>{ calls.push({text,lang,key,timeoutMs}); return new Uint8Array(300).buffer; };
  const env={SARVAM_API_KEY:'worker-key'};
  const c={sarvam_api_key:'client-key'};
  const first=await engineLiveVoiceAudio(env,c,7,'Our clinic opens at nine tomorrow.','hi',{tts});
  assert.equal(first.provider,'sarvam');
  assert.equal(first.keySource,'client');
  assert.equal(calls.length,1);
  assert.equal(calls[0].key,'client-key');
  assert.equal(calls[0].lang,'hi-IN');
  assert.ok(calls[0].timeoutMs>0 && calls[0].timeoutMs<=10000);
  const second=await engineLiveVoiceAudio(env,c,7,'Our clinic opens at nine tomorrow.','hi',{tts});
  assert.equal(second.provider,'cache');
  assert.equal(calls.length,1);
});

test('live voice reply never speaks links or prices and skips unsupported languages',async()=>{
  const {engineLiveVoiceAudio}=await import('./worker.js');
  const spoken=[];
  const tts=async(_env,text)=>{ spoken.push(text); return new Uint8Array(300).buffer; };
  const c={sarvam_api_key:'client-key'};
  await engineLiveVoiceAudio({},c,7,'The package is ₹4,500 — book at https://example.com/x today.','en',{tts});
  assert.equal(spoken.length,1);
  assert.ok(!/https?:|4,500|₹/.test(spoken[0]));
  assert.equal(await engineLiveVoiceAudio({},c,7,'مرحبا','ar',{tts}),null);
});

test('live voice reply falls back to text when no Sarvam key is usable or Sarvam is too slow',async()=>{
  const {engineLiveVoiceAudio}=await import('./worker.js');
  const neverCalled=async()=>{ throw new Error('should not call Sarvam'); };
  // Platform key is never used for voice-to-voice, even with a quota table available.
  const db={prepare:()=>{ throw new Error('quota should not be touched'); }};
  assert.equal(await engineLiveVoiceAudio({SARVAM_API_KEY:'worker-key',DB:db},{},7,'Unique reply one.','ml',{tts:neverCalled}),null);
  assert.equal(await engineLiveVoiceAudio({SARVAM_API_KEY:'worker-key'},{sarvam_api_key:'  '},7,'Unique reply four.','ml',{tts:neverCalled}),null);
  assert.equal(await engineLiveVoiceAudio({},{},7,'Unique reply two.','ml',{tts:neverCalled}),null);
  const started=Date.now();
  const slow=()=>new Promise(()=>{});
  assert.equal(await engineLiveVoiceAudio({},{sarvam_api_key:'client-key'},7,'Unique reply three.','ml',{tts:slow,budgetMs:30}),null);
  assert.ok(Date.now()-started<500);
});
