// 🎯 Reply only when needed (bot_config.bp_strict_relevance) — bot-persona.js + worker wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BP_TOGGLES, bpConfig, bpStrictConfig, bpStrictMediaReply, bpIsUnclear, bpStripRepeatGreeting, bpStripResendAsk, bpPolishReply, bpPromptBlock} from './bot-persona.js';
import {engineCombineBufferedChatwootBodies} from './worker.js';

const ON=bpConfig({bp_strict_relevance:true});

test('the switch is off unless the account turns it on', ()=>{
  assert.ok(BP_TOGGLES.includes('bp_strict_relevance'));
  assert.equal(bpConfig({}).strict_relevance, false);
  assert.deepEqual(bpStrictConfig({}), {on:false, waitMs:0, mediaReply:'ack'});
  assert.equal(bpPromptBlock(bpConfig({}), {userText:'Emirates ID'}), '');
});

test('options: wait 10 / 20 / 30 s or none, photo reply "received" or silent', ()=>{
  assert.deepEqual(bpStrictConfig({bp_strict_relevance:true}), {on:true, waitMs:20000, mediaReply:'ack'});
  assert.deepEqual(bpStrictConfig({bot_config:JSON.stringify({bp_strict_relevance:true, bp_strict_wait_s:30, bp_strict_media_reply:'silent'})}), {on:true, waitMs:30000, mediaReply:'silent'});
  assert.equal(bpStrictConfig({bp_strict_relevance:true, bp_strict_wait_s:0}).waitMs, 0);
  assert.equal(bpStrictConfig({bp_strict_relevance:true, bp_strict_wait_s:999}).waitMs, 20000);
  assert.match(bpStrictMediaReply('en'), /Received/);
  assert.match(bpStrictMediaReply('ml'), /കിട്ടി/);
});

test('a few-word message is unclear; greetings, commands, button taps and full questions are not', ()=>{
  for(const t of ['Emirates ID', 'visa', 'price']) assert.equal(bpIsUnclear(t), true, t);
  for(const t of ['hi', 'Hi 👋', 'ok', 'thanks', 'book option 1', 'menu', '(sent a voice note)', 'Dubai to Kochi on 12 Dec, how much?']) assert.equal(bpIsUnclear(t), false, t);
  assert.equal(bpIsUnclear('Visa services', [{title:'Visa services', value:'visa'}]), false);
});

test('prompt: the rules, an unclear-message note and an attachment note', ()=>{
  const block=bpPromptBlock(ON, {userText:'Emirates ID', burstMedia:['document']});
  assert.match(block, /REPLY ONLY WHEN NEEDED/);
  assert.match(block, /Never ask the customer to send or resend/);
  assert.match(block, /do not greet or welcome again/);
  assert.match(block, /UNCLEAR MESSAGE: "Emirates ID"/);
  assert.match(block, /ATTACHMENT:/);
  assert.doesNotMatch(bpPromptBlock(ON, {userText:'Dubai to Kochi on 12 Dec, how much?'}), /UNCLEAR|ATTACHMENT/);
});

test('a second welcome is removed once our side has spoken; a greeting-only reply stays', ()=>{
  const draft='Hi 👋 Welcome to Tripcod Travels! How can I help you find your flight today?\nWe also do visa renewals.';
  assert.equal(bpStripRepeatGreeting(draft), 'We also do visa renewals.');
  assert.equal(bpPolishReply(ON, draft, {botSpoke:true}), 'We also do visa renewals.');
  assert.equal(bpPolishReply(ON, draft, {botSpoke:false}), draft);
  assert.equal(bpStripRepeatGreeting('Hi 👋 Welcome to Tripcod Travels!'), 'Hi 👋 Welcome to Tripcod Travels!');
  assert.equal(bpStripRepeatGreeting('Hi Sibeesh, the fare is AED 650.'), 'Hi Sibeesh, the fare is AED 650.');
});

test('"I couldn\'t see the image" and "send your ID again" are removed (English and Malayalam)', ()=>{
  assert.equal(bpStripResendAsk('Sorry, I could not see the image you sent. Please send your Emirates ID again. Is this for a visa?'), 'Is this for a visa?');
  const ml='അയച്ച എമിറേറ്റ്സ് ഐഡിയുടെ ചിത്രം എനിക്ക് ഇവിടെ കാണാൻ കഴിഞ്ഞിട്ടില്ല. ദയവായി ഒന്നുകൂടി അയക്കാമോ? ഇത് ഏത് സേവനത്തിനാണ്?';
  assert.equal(bpStripResendAsk(ml), 'ഇത് ഏത് സേവനത്തിനാണ്?');
  assert.equal(bpStripResendAsk('I will send the link again shortly.'), 'I will send the link again shortly.');
});

test('burst: a photo / file in the batch is listed for the team, the text is kept', ()=>{
  const mk=(id, content, att)=>({receivedAt:id, body:{id, message_type:'incoming', content, conversation:{id:5, meta:{sender:{phone_number:'+971500000000'}}}, ...(att?{attachments:[att]}:{})}});
  const b=engineCombineBufferedChatwootBodies([mk(1, 'Hi'), mk(2, '', {file_type:'file', data_url:'https://x/a.jpg'}), mk(3, 'Emirates ID')]);
  assert.equal(b.content, 'Hi\nEmirates ID');
  assert.deepEqual(b.bp_burst_media, ['document']);
  assert.equal(engineCombineBufferedChatwootBodies([mk(1, 'Hi'), mk(2, 'visa')]).bp_burst_media, undefined);
});

test('burst: every photo / file is kept for the Chats thread, not only the latest message', ()=>{
  const mk=(id, content, att)=>({receivedAt:id, body:{id, message_type:'incoming', content, conversation:{id:5, meta:{sender:{phone_number:'+971500000000'}}}, ...(att?{attachments:[att]}:{})}});
  const b=engineCombineBufferedChatwootBodies([mk(1, '', {file_type:'image', data_url:'https://x/passport.jpg'}), mk(2, 'visa copy', {file_type:'image', data_url:'https://x/visa.jpg'}), mk(3, '', {file_type:'file', data_url:'https://x/ticket.pdf'}), mk(4, 'Please check')]);
  assert.deepEqual(b.bp_burst_items.map(x=>[x.type, x.url, x.caption]), [['image', 'https://x/passport.jpg', ''], ['image', 'https://x/visa.jpg', 'visa copy'], ['document', 'https://x/ticket.pdf', '']]);
  assert.equal(engineCombineBufferedChatwootBodies([mk(1, 'Hi'), mk(2, 'visa')]).bp_burst_items, undefined);
});

test('worker wiring', ()=>{
  const src=readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  assert.match(src, /if\(_bpStrict\.on && \(mediaType==='image'\|\|mediaType==='document'\|\|_bpBurstMedia\.length\)\)/);
  assert.match(src, /async function engineBpStrictMediaTurn/);
  assert.match(src, /aggregationMs:engineAggregationMs\(c\)/);
  assert.match(src, /return strict\.waitMs>0\?strict\.waitMs:/);
  assert.match(src, /const configuredGreetingTurn=!_rqOpenerBlocked&&!_bpIntroBlocked/);
  assert.match(src, /bpPolishReply\(bp, reply, \{botSpoke:!!lastBotMsg\}\)/);
});
