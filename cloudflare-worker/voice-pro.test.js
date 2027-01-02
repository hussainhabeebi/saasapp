// Settings → Voice → 🎛️ Voice options, wired through worker.js: what goes to Sarvam / ElevenLabs /
// the free voices, and what the customer receives (voice notes vs text). Network is mocked.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { engineDeliverReply, engineLiveVoiceAudio, engineVxTextVoiceKind, engineSarvamTtsRetryBody, botTraceStart } from './worker.js';

const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
const realFetch=globalThis.fetch;
const OGG=()=>{ const b=Buffer.alloc(600, 7); b.write('OggS', 0, 'latin1'); return b; };
let sends, sarvam, eleven, translit, piper, elevenOk;
let n=0; const uniq=s=>`${s} ${++n}.`;   // the per-isolate voice cache must not hide calls between tests

beforeEach(()=>{
  sends=[]; sarvam=[]; eleven=[]; translit=[]; piper=[]; elevenOk=true;
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    if(url==='https://api.sarvam.ai/text-to-speech'){ sarvam.push(JSON.parse(init.body)); return ok({audios:[OGG().toString('base64')]}); }
    if(url==='https://api.sarvam.ai/transliterate'){ const b=JSON.parse(init.body); translit.push(b); return ok({transliterated_text:'നിങ്ങൾക്ക് ബുക്കിംഗ് വേണോ'}); }
    if(url.startsWith('https://api.elevenlabs.io/')){ eleven.push({url, body:JSON.parse(init.body), key:init.headers['xi-api-key']}); return elevenOk?new Response(OGG(), {status:200}):new Response(Buffer.alloc(600, 1), {status:200}); }
    if(url.startsWith('https://render.test/synthesize-piper-tts')){ piper.push(JSON.parse(init.body)); return new Response(OGG(), {status:200}); }
    if(url.startsWith('https://cw.test') && /\/messages$/.test(url) && method==='POST'){
      const fd=init.body instanceof FormData?init.body:null;
      if(fd && [...fd.keys()].some(k=>/^attachments/.test(k))) sends.push({kind:'voice', caption:fd.get('content'), wa:fd.get('voice_note')});
      else if(fd && fd.get('content_type')==='input_select') sends.push({kind:'text', body:{content:fd.get('content')}});
      else if(fd) sends.push({kind:'text', body:{content:fd.get('content')}});
      else sends.push({kind:'text', body:JSON.parse(init.body)});
      return ok({id:sends.length});
    }
    return ok({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

const base={Id:3, bot_reply_disabled:'No', main_prompt:'p', language:'ml', sarvam_api_key:'sk_test_123456',
  chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok'};
const client=(vx={}, extra={})=>({...base, ...extra, bot_config:JSON.stringify(vx)});

test('switches off: the Sarvam request is exactly as before (default voice, no speed, no number reading)', async()=>{
  await engineLiveVoiceAudio({}, client(), 3, uniq('Our clinic opens at nine'), 'en');
  assert.equal(sarvam.length, 1);
  assert.equal(sarvam[0].speaker, 'anushka');
  assert.ok(!('pace' in sarvam[0]) && !('enable_preprocessing' in sarvam[0]));
});

test('voice choice: chosen voice per language and speed reach Sarvam', async()=>{
  const c=client({vx_voice_choice:true, vx_speaker:'karun', vx_speakers:{hi:'vidya'}, vx_pace:1.25});
  await engineLiveVoiceAudio({}, c, 3, uniq('Hello from the clinic'), 'en');
  await engineLiveVoiceAudio({}, c, 3, uniq('नमस्ते'), 'hi');
  assert.equal(sarvam[0].speaker, 'karun');
  assert.equal(sarvam[0].pace, 1.25);
  assert.equal(sarvam[1].speaker, 'vidya');
});

test('prices said out loud and names fixed, only with their switches on', async()=>{
  await engineLiveVoiceAudio({}, client(), 3, uniq('The LeadVyne plan is ₹4,500 a month'), 'en');
  assert.ok(!/4500|4,500|rupees/.test(sarvam[0].text), 'off → price left out');
  const c=client({vx_speak_prices:true, vx_pronounce:true, vx_pronounce_list:'LeadVyne = Lead Vine'});
  await engineLiveVoiceAudio({}, c, 3, uniq('The LeadVyne plan is ₹4,500 a month'), 'en');
  assert.match(sarvam[1].text, /The Lead Vine plan is 4500 rupees a month/);
  assert.equal(sarvam[1].enable_preprocessing, true);
});

test('Manglish in English letters is turned into Malayalam script before Sarvam reads it', async()=>{
  await engineLiveVoiceAudio({}, client({vx_mixed_lang:true}), 3, uniq('Ningalkku booking venamo'), 'ml');
  assert.equal(translit.length, 1);
  assert.equal(translit[0].target_language_code, 'ml-IN');
  assert.match(sarvam[0].text, /നിങ്ങൾക്ക്/);
});

test('faster long answers: 2-3 voice notes made at once and sent in order', async()=>{
  const long=uniq('Our clinic opens at nine in the morning every day. Doctor Asha sees patients until one. In the evening Doctor Ravi is available from four to eight. Please come ten minutes early with your reports');
  await engineDeliverReply(env, client({vx_fast_chunks:true}), '3', 55, long, {mediaType:'voice', langCode:'en'});
  const voices=sends.filter(s=>s.kind==='voice');
  assert.ok(voices.length>=2 && voices.length<=3, `voice notes: ${voices.length}`);
  assert.equal(sarvam.length, voices.length);
  assert.deepEqual(sends.map(s=>s.kind), voices.map(()=>'voice'), 'no text after a fully voiced answer');
});

test('brand voice: ElevenLabs with the client key and voice id; non-Ogg audio falls back to Sarvam', async()=>{
  const vx={vx_brand_voice:true, vx_brand_voice_id:'abc123', vx_brand_model:'eleven_v3'};
  const r=await engineLiveVoiceAudio({}, client(vx, {elevenlabs_api_key:'el_key_0123456789abcdef'}), 3, uniq('Welcome to our shop'), 'ml');
  assert.equal(r.provider, 'brand');
  assert.equal(eleven.length, 1);
  assert.match(eleven[0].url, /text-to-speech\/abc123\?output_format=opus_48000_64/);
  assert.equal(eleven[0].key, 'el_key_0123456789abcdef');
  assert.equal(eleven[0].body.language_code, 'ml');
  assert.equal(sarvam.length, 0);
  elevenOk=false;
  const r2=await engineLiveVoiceAudio({}, client(vx, {elevenlabs_api_key:'el_key_0123456789abcdef'}), 3, uniq('Welcome again'), 'ml');
  assert.equal(r2.provider, 'sarvam');
});

test('free backup voices: work without a Sarvam key; off → still text only', async()=>{
  const renderEnv={MARKETING_RENDER_WEBHOOK_URL:'https://render.test/hook', MARKETING_RENDER_WEBHOOK_SECRET:'s'};
  assert.equal(await engineLiveVoiceAudio(renderEnv, client({}, {sarvam_api_key:''}), 3, uniq('No key here'), 'ml'), null);
  const r=await engineLiveVoiceAudio(renderEnv, client({vx_free_backup:true}, {sarvam_api_key:''}), 3, uniq('No key here either'), 'ml');
  assert.equal(r.provider, 'piper');
  assert.equal(piper.length, 1);
  assert.equal(sarvam.length, 0);
});

test('text chat: welcome voice note for a new customer, then the same text', async()=>{
  const c=client({vx_intro_voice:true});
  botTraceStart(c, {user_text:'hi', media:'text', new_lead:true});
  assert.equal(engineVxTextVoiceKind(c), 'intro');
  await engineDeliverReply(env, c, '3', 55, uniq('നമസ്കാരം! എങ്ങനെ സഹായിക്കാം'), {mediaType:'text', langCode:'ml'});
  assert.deepEqual(sends.map(s=>s.kind), ['voice','text']);
  // second reply in the same turn stays text
  await engineDeliverReply(env, c, '3', 55, uniq('ഞങ്ങളുടെ പാക്കേജുകൾ'), {mediaType:'text', langCode:'ml'});
  assert.deepEqual(sends.map(s=>s.kind), ['voice','text','text']);
});

test('text chat: goodbye voice note, voice-only option, and nothing when the switches are off', async()=>{
  const off=client();
  botTraceStart(off, {user_text:'thanks', media:'text', new_lead:true});
  await engineDeliverReply(env, off, '3', 55, uniq('You are welcome'), {mediaType:'text', langCode:'en'});
  assert.deepEqual(sends.map(s=>s.kind), ['text']);
  assert.equal(sarvam.length, 0);

  sends=[];
  const c=client({vx_outro_voice:true, vx_text_voice_only:true});
  botTraceStart(c, {user_text:'ok thank you so much', media:'text', new_lead:false});
  await engineDeliverReply(env, c, '3', 55, uniq('You are welcome, see you soon'), {mediaType:'text', langCode:'en'});
  assert.deepEqual(sends.map(s=>s.kind), ['voice'], 'voice only');

  sends=[];
  const q=client({vx_outro_voice:true});
  botTraceStart(q, {user_text:'thanks, and the price?', media:'text', new_lead:false});
  await engineDeliverReply(env, q, '3', 55, uniq('It is 500'), {mediaType:'text', langCode:'en'});
  assert.deepEqual(sends.map(s=>s.kind), ['text'], 'a question is not a goodbye');
});

test('a model that refuses the new options still speaks: speed / number reading are dropped first', ()=>{
  const body={text:'x', speaker:'karun', pace:1.2, enable_preprocessing:true, speech_sample_rate:16000, model:'bulbul:v3'};
  const r1=engineSarvamTtsRetryBody(body, 400, 'enable_preprocessing is not supported');
  assert.ok(!('enable_preprocessing' in r1) && r1.pace===1.2 && r1.speaker==='karun');
  const r2=engineSarvamTtsRetryBody(r1, 422, 'invalid request');
  assert.ok(!('pace' in r2) && r2.speaker==='karun');
  const r3=engineSarvamTtsRetryBody(r2, 400, 'speaker not found');
  assert.ok(!('speaker' in r3));
});

test('bot voice replies are marked as WhatsApp voice notes only with the switch on', async()=>{
  await engineDeliverReply(env, client(), '3', 55, uniq('We are open today'), {mediaType:'voice', langCode:'en'});
  await engineDeliverReply(env, client({vx_wa_voice_note:true}), '3', 55, uniq('We are open today'), {mediaType:'voice', langCode:'en'});
  assert.deepEqual(sends.filter(s=>s.kind==='voice').map(s=>s.wa), [null, 'true']);
});
