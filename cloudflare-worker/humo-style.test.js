import test from 'node:test';
import assert from 'node:assert/strict';
import {humoIsStyle, humoRules, humoPrice, humoProductCaption, humoCleanReply, humoSplitReply, humoTypingDelayMs,
  humoExtractProducts, humoResolveProducts, humoProductLayout, HUMO_MAX_MESSAGES} from './humo-style.js';
import {engineBuildFaqSystemPrompt} from './worker.js';

const client=(cfg, extra={})=>({Id:1, client_name:'Swakriti', main_prompt:'You are the shop assistant.', language:'en', bot_config:JSON.stringify(cfg), ...extra});

test('Humo is on only when Chat Style is humo', ()=>{
  assert.equal(humoIsStyle(client({chat_style:'humo'})), true);
  assert.equal(humoIsStyle({chat_style:'Humo'}), true);
  assert.equal(humoIsStyle(client({chat_style:'humanized'})), false);
  assert.equal(humoIsStyle(client({})), false);
  assert.equal(humoIsStyle({bot_config:'not json'}), false);
  assert.equal(humoIsStyle(null), false);
});

test('FAQ prompt carries the Humo rules only when Humo is on', ()=>{
  const on=engineBuildFaqSystemPrompt(client({chat_style:'humo'}), {activeHistory:[]}, '', 'ecommerce', 'en', false, 'QUESTION');
  assert.match(on, /HUMO CHAT STYLE/);
  assert.match(on, /PRODUCTS: exact catalogue name/);
  const other=engineBuildFaqSystemPrompt(client({chat_style:'humo'}), {activeHistory:[]}, '', 'education', 'en', false, 'QUESTION');
  assert.match(other, /HUMO CHAT STYLE/);
  assert.doesNotMatch(other, /PRODUCTS: exact catalogue name/);
  const off=engineBuildFaqSystemPrompt(client({}), {activeHistory:[]}, '', 'ecommerce', 'en', false, 'QUESTION');
  assert.doesNotMatch(off, /HUMO CHAT STYLE/);
});

test('rules cover tone, splitting, questions and products', ()=>{
  const r=humoRules({ecommerce:true});
  for(const re of [/Manglish/, /4–5 words/, /at most 2 short lines/, /At most 5 messages/, /ONE question/, /Navy Blue or Maroon/, /₹2,349/, /Dear customer/, /at most 4 products/]) assert.match(r, re);
});

test('prices read ₹2,349 on one line', ()=>{
  assert.equal(humoPrice(2349), '₹2,349');
  assert.equal(humoPrice('2349.00'), '₹2,349');
  assert.equal(humoPrice(125000), '₹1,25,000');
  assert.equal(humoPrice(''), '');
  assert.equal(humoProductCaption({name:'Maroon Silk Saree', price:2349}), '*Maroon Silk Saree*\n₹2,349');
});

test('cleaning drops lists, headings, bot phrases and extra emojis', ()=>{
  const out=humoCleanReply('## Options\n- Maroon saree 😊\n2. Navy saree 🙌\nDear customer, kindly check 👍');
  assert.equal(out, 'Options\nMaroon saree 😊\nNavy saree\nCheck');
});

test('split: blank lines are messages, max 2 lines each, max 5, question last', ()=>{
  assert.deepEqual(humoSplitReply('Ayyoda, black saree ippo\nstock illa ketto.\n\nMaroon or Navy Blue\nnokkamo?'),
    ['Ayyoda, black saree ippo\nstock illa ketto.', 'Maroon or Navy Blue\nnokkamo?']);
  assert.deepEqual(humoSplitReply('one\ntwo\nthree'), ['one\ntwo', 'three']);
  const many=humoSplitReply(['a','b','c','d','e','f','g'].join('\n\n'));
  assert.equal(many.length, HUMO_MAX_MESSAGES);
  assert.equal(many[4], 'e\nf\ng', 'overflow is kept, not dropped');
  assert.deepEqual(humoSplitReply('Hi!\n\nWhich one?\nOPTIONS: Maroon | Navy'), ['Hi!', 'Which one?\nOPTIONS: Maroon | Navy']);
});

test('split never cuts a price, link or phone, and keeps a summary whole', ()=>{
  const parts=humoSplitReply('Price ₹2,349 aanu\n\nhttps://shop.example.com/p/maroon-saree\n\nCall 98470 12345');
  assert.ok(parts.includes('Price ₹2,349 aanu'));
  assert.ok(parts.includes('https://shop.example.com/p/maroon-saree'));
  assert.ok(parts.includes('Call 98470 12345'));
  const summary='Name: Anu\nPhone: 9847012345\nAddress: Kochi\nTotal: ₹2,349';
  assert.deepEqual(humoSplitReply(summary), [summary]);
});

test('typing pause is 0.7–2.5 s and grows with length', ()=>{
  assert.equal(humoTypingDelayMs('Ok', 0), 700);
  assert.equal(humoTypingDelayMs('x'.repeat(400), 1), 2500);
  const short=humoTypingDelayMs('Maroon or Navy?', 0.5), long=humoTypingDelayMs('Maroon-il 2 options undu\nketto, nokkamo?', 0.5);
  assert.ok(short>=700 && long<=2500 && long>short);
});

test('PRODUCTS line → catalogue rows, stripped from the text, max 4, no made-up products', ()=>{
  const ex=humoExtractProducts('Maroon-il 2 options undu ketto.\n\nIshtapetto? 😊\nPRODUCTS: Maroon Silk Saree | Maroon Cotton Saree | Unknown Thing\nOPTIONS: Buy | More');
  assert.deepEqual(ex.names, ['Maroon Silk Saree', 'Maroon Cotton Saree', 'Unknown Thing']);
  assert.equal(ex.text, 'Maroon-il 2 options undu ketto.\n\nIshtapetto? 😊\nOPTIONS: Buy | More');
  const catalog=[{name:'Maroon Silk Saree', price:2349}, {name:'Maroon Cotton Saree', price:1499}, {name:'Navy Saree', price:1999}];
  assert.deepEqual(humoResolveProducts(ex.names, catalog).map(p=>p.name), ['Maroon Silk Saree', 'Maroon Cotton Saree']);
  const five=['A1','A2','A3','A4','A5'].map(n=>({name:n+' Kurti'}));
  assert.equal(humoResolveProducts(five.map(p=>p.name), five).length, 4);
  assert.deepEqual(humoExtractProducts('No products here').names, []);
});

test('product layout: intro before photos, the rest after', ()=>{
  assert.deepEqual(humoProductLayout('Maroon-il 2 options undu ketto.\n\nIshtapetto? 😊 Website-il vaangam'),
    {intro:'Maroon-il 2 options undu ketto.', after:'Ishtapetto? 😊 Website-il vaangam'});
  assert.equal(humoProductLayout('Maroon-il 2 options undu ketto.', 'en').after, 'Like it? 😊');
});
