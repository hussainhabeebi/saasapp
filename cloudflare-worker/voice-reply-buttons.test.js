// A voice note whose answer has buttons ("Ask another question / Talk to our team") gets the
// voice note first, then the same answer as text with its buttons — not text only.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { engineDeliverReply } from './worker.js';

const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
const realFetch=globalThis.fetch;
let sends, tts;
beforeEach(()=>{
  sends=[]; tts=0;
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
    if(url==='https://api.sarvam.ai/text-to-speech'){ tts++; return ok({audios:[Buffer.alloc(600, 7).toString('base64')]}); }
    if(url.startsWith('https://cw.test') && /\/messages$/.test(url) && method==='POST'){
      const fd=init.body instanceof FormData?init.body:null;
      if(fd && fd.get('content_type')==='input_select') sends.push({kind:'text', body:{content:fd.get('content'), items:fd.get('content_attributes')}});
      else if(fd && [...fd.keys()].some(k=>/^attachments/.test(k))) sends.push({kind:'voice'});
      else if(fd) sends.push({kind:'text', body:{content:fd.get('content')}});
      else sends.push({kind:'text', body:JSON.parse(init.body)});
      return ok({id:sends.length});
    }
    return ok({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

const c={Id:3, bot_reply_disabled:'No', main_prompt:'p', language:'ml', sarvam_api_key:'sk_test_123456',
  chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok'};

test('voice note + buttons → voice first, then the text with its buttons', async()=>{
  const text='ഇംപ്ലിമെന്റേഷൻ ചാർജുകൾ ടീമിനോട് ചോദിച്ച് അറിയിക്കാം.';
  await engineDeliverReply(env, {...c}, '3', 55, text, {mediaType:'voice', langCode:'ml',
    quickReplies:[{title:'Ask another question', value:'Ask another question'},{title:'Talk to our team', value:'Talk to our team'}]});
  assert.equal(tts, 1, 'Sarvam made the voice');
  assert.equal(sends[0]?.kind, 'voice', 'voice note first');
  const textSend=sends.find(s=>s.kind==='text');
  assert.ok(textSend, 'the text follows');
  assert.match(JSON.stringify(textSend.body), /Talk to our team/, 'with its buttons');
});

test('voice note, plain answer → voice note only', async()=>{
  await engineDeliverReply(env, {...c}, '3', 55, 'ശരി, ഞങ്ങൾ സഹായിക്കാം.', {mediaType:'voice', langCode:'ml'});
  assert.deepEqual(sends.map(s=>s.kind), ['voice']);
});

test('a flow answering a voice note (Air India sends as text): the first reply is voice, the rest text', async()=>{
  const cv={...c, _voiceOnce:{used:false, phone:'971500000000'}};
  await engineDeliverReply(env, cv, '3', 55, 'ദുബായിൽ നിന്ന് കോഴിക്കോട്ടേക്ക് എപ്പോഴാണ് യാത്ര?', {mediaType:'text', langCode:'ml'});
  await engineDeliverReply(env, cv, '3', 55, 'Please choose a date.', {mediaType:'text', langCode:'ml'});
  assert.equal(cv._voiceOnce.used, true);
  assert.deepEqual(sends.map(s=>s.kind), ['voice','text']);
});

test('no voice note this turn → the flow\'s replies stay text', async()=>{
  await engineDeliverReply(env, {...c}, '3', 55, 'Please choose a date.', {mediaType:'text', langCode:'ml'});
  assert.deepEqual(sends.map(s=>s.kind), ['text']);
  assert.equal(tts, 0);
});
