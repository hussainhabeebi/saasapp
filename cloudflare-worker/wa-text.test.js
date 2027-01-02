import test from 'node:test';
import assert from 'node:assert/strict';
import {waSplitText,WA_TEXT_MAX} from './wa-text.js';
import {pcItemCard,pcItemCardMessages} from './product-catalog.js';

test('short text stays one message', ()=>{
  assert.deepEqual(waSplitText('Hello\n\nthere'), ['Hello\n\nthere']);
  assert.deepEqual(waSplitText('   '), []);
});

test('long text splits at section, then line breaks, keeping every character', ()=>{
  const sec=n=>`*Section ${n}*\n`+Array.from({length:30},(_,i)=>`• point ${n}.${i} `+'x'.repeat(40)).join('\n');
  const text=[1,2,3,4].map(sec).join('\n\n');
  assert.ok(text.length>WA_TEXT_MAX);
  const parts=waSplitText(text);
  assert.ok(parts.length>1);
  for(const p of parts) assert.ok(p.length<=WA_TEXT_MAX);
  assert.equal(parts.join('').replace(/\s/g,''), text.replace(/\s/g,''));
  // no bullet cut mid-line
  for(const p of parts) for(const l of p.split('\n')) assert.ok(l==='' || /^(\*Section|• point)/.test(l), l);
});

test('one giant paragraph splits at sentences, then words', ()=>{
  const text=Array.from({length:200},(_,i)=>`Sentence number ${i} is here with some words.`).join(' ');
  const parts=waSplitText(text,500);
  for(const p of parts){ assert.ok(p.length<=500); assert.match(p, /\.$/); }
  const word='a'.repeat(1200);
  for(const p of waSplitText(word,500)) assert.ok(p.length<=500);
});

test('catalogue card: the full description is sent, one message per section when too long', ()=>{
  const details=Array.from({length:40},(_,i)=>`• Area ${i}: setting up or connecting software, bookkeeping, invoicing, financial reports and training`).join('\n');
  const item={name:'Travel CRM',kind:'service',price:5000,currency:'INR',short_description:'All-in-one',details,
    features:'Fast\nSimple',inclusions:'Setup\nTraining',exclusions:Array.from({length:20},(_,i)=>`Exclusion ${i} `+'y'.repeat(150)).join('\n')};
  assert.ok(pcItemCard(item).includes('Area 39'), 'details not clipped');
  const msgs=pcItemCardMessages(item);
  assert.ok(msgs.length>=4);
  for(const m of msgs) assert.ok(m.length<=WA_TEXT_MAX);
  assert.match(msgs[0], /^🛠️ \*Travel CRM\*/);
  assert.ok(msgs.some(m=>m.startsWith('✅ *Highlights*')));
  assert.ok(msgs.some(m=>m.startsWith('🚫 *Not included*')));
  assert.ok(msgs.join('\n').includes('Exclusion 19'));
  const small={name:'Heater',details:'Short.'};
  assert.deepEqual(pcItemCardMessages(small), [pcItemCard(small)]);
});
