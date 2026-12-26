// Sarvam speech-to-text is tried first for a voice note (client key); anything going wrong
// returns null so Gemini transcribes as before. The language Sarvam heard is kept for the reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineSarvamTranscribeVoice, engineTranscribeVoiceNote, engineExpectedVoiceLang } from './worker.js';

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
  assert.deepEqual(models, ['saaras:v3', null]);
});

test('no key, a failing API or an empty transcript → null (Gemini takes over)', async()=>{
  assert.equal(await engineSarvamTranscribeVoice({}, '', 'audio/ogg', audio), null);
  assert.equal(await engineSarvamTranscribeVoice({}, 'k', 'audio/ogg', audio, {fetchFn:async()=>new Response('nope', {status:401})}), null);
  assert.equal(await engineSarvamTranscribeVoice({}, 'k', 'audio/ogg', audio, {fetchFn:async()=>{ throw new Error('network'); }}), null);
  assert.equal(await engineSarvamTranscribeVoice({}, 'k', 'audio/ogg', audio, {fetchFn:async()=>Response.json({transcript:''})}), null);
});

// ── Every client: own key, else the shared key within a daily limit, else Gemini ──
class Stmt {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new Stmt(this.db,this.sql,a);}
  async run(){return this.db.prepare(this.sql).run(...this.args);}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
}
const mkEnv=(extra={})=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE voice_sarvam_daily_usage (client_id TEXT, usage_date TEXT, usage_count INTEGER DEFAULT 0, updated_at TEXT, PRIMARY KEY(client_id,usage_date))');
  return {SARVAM_API_KEY:'shared', DB:{prepare:sql=>new Stmt(db,sql)}, raw:db, ...extra};
};
const note={mimeType:'audio/ogg', base64:audio};
const run=async(env,c,answers,{history=[],gemini='gemini text'}={})=>{
  const calls=[], hints=[];
  const r=await engineTranscribeVoiceNote(env, c, 7, note, {history,
    sarvamFn:async(_e,key,_m,_b,o={})=>{ calls.push({key, code:o.languageCode||'unknown'}); return answers.shift()??null; },
    geminiFn:async(_e,_m,_b,hint)=>{ hints.push(hint); return gemini; }});
  return {r, calls, hints};
};

test('the usage table is created when the migration was never applied', async()=>{
  const db=new DatabaseSync(':memory:');
  const {r}=await run({SARVAM_API_KEY:'shared', DB:{prepare:sql=>new Stmt(db,sql)}}, {}, [{text:'a', lang:'hi'}]);
  assert.equal(r.by, 'Sarvam, shared key');
});

test('no client key → the shared key listens, counted apart from other shared use', async()=>{
  const env=mkEnv();
  const {r,calls,hints}=await run(env, {language:'ml'}, [{text:'നമസ്കാരം', lang:'ml', confidence:0.95}]);
  assert.deepEqual(r, {text:'നമസ്കാരം', lang:'ml', by:'Sarvam, shared key'});
  assert.deepEqual(calls, [{key:'shared', code:'unknown'}]);
  assert.equal(hints.length, 0);
  assert.deepEqual(env.raw.prepare('SELECT client_id,usage_count FROM voice_sarvam_daily_usage').all().map(x=>({...x})), [{client_id:'stt:7', usage_count:1}]);
});

test('a client key is used first and never counted', async()=>{
  const env=mkEnv();
  const {calls}=await run(env, {sarvam_api_key:'own'}, [{text:'hi', lang:'en'}]);
  assert.equal(calls[0].key, 'own');
  assert.equal(env.raw.prepare('SELECT count(*) n FROM voice_sarvam_daily_usage').get().n, 0);
});

test('daily limit reached, limit 0, no shared key or no D1 → Gemini', async()=>{
  const env=mkEnv({SARVAM_STT_DAILY_LIMIT:'1'});
  assert.equal((await run(env, {}, [{text:'a', lang:'hi'}])).r.text, 'a');
  assert.deepEqual((await run(env, {}, [{text:'b', lang:'hi'}])).r, {text:'gemini text', lang:'', by:'Gemini'});
  for(const e of [mkEnv({SARVAM_STT_DAILY_LIMIT:'0'}), mkEnv({SARVAM_API_KEY:''}), {SARVAM_API_KEY:'shared'}]){
    const {r,calls}=await run(e, {}, [{text:'b', lang:'hi'}]);
    assert.equal(r.by, 'Gemini'); assert.equal(calls.length, 0);
  }
});

test('unsure Hindi in a Malayalam chat → heard again as Malayalam', async()=>{
  const {r,calls}=await run(mkEnv(), {language:'en'}, [{text:'गलत', lang:'hi', confidence:0.4},{text:'ശരി', lang:'ml'}], {history:[{role:'user', content:'വില എത്ര?'}]});
  assert.equal(r.text, 'ശരി'); assert.equal(r.lang, 'ml');
  assert.deepEqual(calls.map(x=>x.code), ['unknown','ml-IN']);
});

test('confident Hindi in a Malayalam chat stands', async()=>{
  const {r,calls}=await run(mkEnv(), {language:'ml'}, [{text:'टिकट', lang:'hi', confidence:0.9}]);
  assert.equal(r.lang, 'hi'); assert.equal(calls.length, 1);
});

test('unsure with only English expected → Gemini; Sarvam text if Gemini fails', async()=>{
  const heard={text:'कुछ', lang:'hi', confidence:0.3};
  assert.equal((await run(mkEnv(), {language:'en'}, [{...heard}])).r.by, 'Gemini');
  assert.equal((await run(mkEnv(), {language:'en'}, [{...heard}], {gemini:null})).r.text, 'कुछ');
});

test('Arabic expected → Gemini only, with the Arabic hint', async()=>{
  const {calls,hints}=await run(mkEnv(), {language:'en'}, [{text:'x', lang:'ur'}], {history:[{role:'user', content:'مرحبا'}]});
  assert.equal(calls.length, 0); assert.deepEqual(hints, ['ar']);
});

test('expected language: latest customer script, not ours, else the client language', ()=>{
  assert.equal(engineExpectedVoiceLang([{role:'user',content:'வணக்கம்'},{role:'user',content:'ok'},{role:'assistant',content:'नमस्ते'}],'ml'), 'ta');
  assert.equal(engineExpectedVoiceLang([], 'ml'), 'ml');
});
