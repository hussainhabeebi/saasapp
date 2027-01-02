// The FMCG order flow's decisions (ecom-fmcg.js) — no I/O.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './ecom-fmcg.js';

const P=[['Biriyani Masala 100g',150,20],['Biriyani Masala 200g',300,5],['Biriyani Masala 1kg',1350,3],['Mandi/Kabsa Masala 100g',150,9],['Mandi/Kabsa Masala 200g',300,0]]
  .map(([name,price,stock],i)=>({Id:i+1,name,price,stock,status:'active',currency:'INR'}));
const g=F.fmGroups(P), cfg=F.fmConfig({enabled:true,shipping_fee:50,upi_id:'shop@okicici'});
function chat(extra={}){ let st=extra.st||{}; return t=>{ const r=F.fmDecide({text:t,st,groups:g,cfg,brand:'Our Store',...extra,st}); st={...r.st,at:new Date().toISOString()}; r.values=r.say.flatMap(s=>(s.options||[]).map(o=>o.value)); r.text=r.say.map(s=>s.text).join('\n'); return r; }; }

test('catalogue: one product per name, sizes as variants, cheapest first', ()=>{
  assert.deepEqual(g.map(x=>[x.name,x.rows.map(r=>r.label)]),[['Biriyani Masala',['100g','200g','1kg']],['Mandi/Kabsa Masala',['100g','200g']]]);
  const wear=F.fmGroups([{Id:1,name:'Kurti',size:'M',color:'Red',price:500},{Id:2,name:'Kurti',size:'L',color:'Red',price:500}]);
  assert.deepEqual(wear[0].rows.map(r=>r.label),['M / Red','L / Red']);
});

test('the whole flow by taps, total worked out in code, buttons fit WhatsApp', ()=>{
  const say=chat(); let r=say('hi');
  assert.deepEqual(r.values,['FMP:1','FMP:4','FMH:team']);
  assert.deepEqual(say('FMP:1').values,['FMV:1','FMV:2','FMV:3']);
  assert.deepEqual(say('FMV:2').values,['FMQ:1','FMQ:2','FMQ:more']);
  r=say('FMQ:2'); assert.deepEqual(r.values,['FMA:4','FMA:no']);                 // 200g of the other is out of stock → its 100g
  assert.match(r.text,/Shipping ₹50/);
  say('FMA:4'); r=say('Asha, Rose villa, Kollam'); assert.match(r.text,/pincode/); assert.doesNotMatch(r.text,/പേര്/);
  r=say('691001'); assert.match(r.text,/₹800/); assert.match(r.text,/Rose villa, Kollam\n691001/);
  assert.equal(say('FMC:confirm').act,'create');
  for(const lang of ['ml','en']) for(const k of ['b_team','b_more','b_add','b_noadd','b_confirm','b_change','b_cancel','b_items','b_addr','b_again','b_other','b_yes','b_no','b_cod']) assert.ok(F.fmText({lang},k).length<=20,`${lang} ${k}`);
});

test('typed messages fill several steps at once', ()=>{
  const p=t=>F.fmParseOrder(t,g).map(l=>[l.row,l.qty]);
  assert.deepEqual(p('2 biriyani 200g venam'),[[2,2]]);
  assert.deepEqual(p('biryani masala 200 gm x 3 and mandi 100g 1 packet'),[[2,3],[4,1]]);
  assert.deepEqual(p('രണ്ട് ബിരിയാണി മസാല 1 കിലോ വേണം'),[[3,2]]);
  assert.deepEqual(p('1. Biriyani Masala 200g x 2 = ₹600\n2. Mandi/Kabsa Masala 100g x 1 = ₹150'),[[2,2],[4,1]]);
  assert.deepEqual(p('hello there'),[]);
  assert.deepEqual(chat()('2 biriyani 200g venam').values,['FMA:4','FMA:no']);
  const say=chat(); say('biriyani'); assert.deepEqual(say('100g').values,['FMQ:1','FMQ:2','FMQ:more']); assert.match(say('4').text,/ചേർക്കട്ടെ/);
});

test('stock: never more than the shelf has', ()=>{
  const say=chat(); say('FMV:3'); const r=say('9'); assert.match(r.text,/3 pack/); assert.deepEqual(r.values,['FMQ:1','FMQ:2']);
  assert.match(chat()('FMV:5').text,/stock ഇല്ല/);
});

test('a full order form goes straight to the order; missing details are the only thing asked', ()=>{
  const full='Name: Asha\nPhone: 9876543210\nAddress: Rose villa, Kollam\nPincode: 691001\nProduct: Biriyani Masala 200g\nQty: 2';
  let r=chat()(full); assert.equal(r.act,'create'); assert.deepEqual(r.say,[]); assert.deepEqual(r.st.lines.map(l=>[l.row,l.qty]),[[2,2]]); assert.equal(r.st.details.address,'Rose villa, Kollam');
  r=chat()('I want 2 biriyani masala 200g\nAsha\nRose villa\nKollam 691001'); assert.equal(r.act,'create');
  const say=chat(); r=say(full.replace('\nPincode: 691001','')); assert.match(r.text,/pincode/); assert.equal(r.say.length,1); assert.equal(say('691001').act,'create');
  assert.equal(chat()(full.replace('Biriyani Masala 200g','Fish masala 1kg')).act,'unmatched');
});

test('website order message: every item or a person, and the same total', ()=>{
  const msg=(second,total)=>`Name: Asha N\nPhone: 9876543210\nAddress: FLAT NO 1, ROSE VILLA, KOLLAM, KERALA, 691001\n\n*Order Details:*\n1 x Biriyani Masala (100g) - ₹150\n1 x ${second} (100g) - ₹150\n------------------------\nSubtotal: ₹300\nShipping: ₹50\n*GRAND TOTAL: ₹${total}*\n------------------------\nPlease send payment QR code.`;
  let r=chat()(msg('Mandi Masala',350)); assert.equal(r.act,'create'); assert.deepEqual(r.st.lines.map(l=>[l.row,l.qty]),[[1,1],[4,1]]); assert.equal(r.st.details.pincode,'691001');
  r=chat()(msg('Arabic Masala',350)); assert.equal(r.act,'unmatched'); assert.match(r.why,/Arabic Masala/); assert.deepEqual(r.say,[]);
  r=chat()(msg('Mandi Masala',330)); assert.equal(r.act,'unmatched'); assert.match(r.why,/₹330.*₹350/);
});

test('questions go to the AI, complaints and trade enquiries to a person, thanks to nobody', ()=>{
  for(const t of ['biriyani masala price ethra?','delivery ethra divasam?','Is it spicy?','evide ninnanu shop?']) assert.equal(chat()(t).act,'ai',t);
  for(const t of ['dealership venam','order kittiyilla','കിട്ടിയില്ല','I want a refund','ingredients?','bulk order rate','Can I talk to the team']) assert.equal(chat()(t).act,'human',t);
  for(const t of ['ok','thanks','👍','നന്ദി','Ok 👍']) assert.equal(chat()(t).act,'silent',t);
  const say=chat(); say('biriyani'); say('FMV:1'); assert.equal(say('cooking engane?').act,'ai'); assert.equal(say('30').act,'human');
});

test('old buttons and a change of mind are handled', ()=>{
  const order={stage:'order_placed',pay:'',total:350}; assert.equal(chat({order,st:{step:'pay'}})('FMC:confirm').act,'pay');
  const say=chat(); say('FMV:1'); say('FMQ:1'); say('FMA:no'); say('Asha, Rose villa, Kollam 691001');
  assert.deepEqual(say('FMC:change').values,['FMC:items','FMC:address']); assert.deepEqual(say('FMC:items').values,['FMP:1','FMP:4','FMH:team']);
  const s2=chat(); s2('FMV:1'); const r=s2('FMV:2'); assert.deepEqual(r.st.lines,[{g:r.st.lines[0].g,row:2,qty:0}]);
  assert.equal(s2('cancel').st.lines.length,0);
});

test('a returning customer is offered the same order', ()=>{
  const last={lines:[{row:1,qty:2}],details:{name:'Asha',address:'Rose villa, Kollam',pincode:'691001'}};
  const say=chat({last}); assert.deepEqual(say('hi').values,['FMR:again','FMR:new','FMH:team']);
  const r=say('FMR:again'); assert.match(r.text,/₹350/); assert.deepEqual(r.values,['FMC:confirm','FMC:change','FMC:cancel']);
});

test('free shipping above the set amount', ()=>{
  const c=F.fmConfig({shipping_fee:50,free_above:500}); const t=q=>F.fmTotals([{row:1,qty:q}],g,c);
  assert.deepEqual([t(1).total,t(3).total,t(4).total],[200,500,600]);
});

test('payment: references, "paid", screenshots', ()=>{
  assert.equal(F.fmPaymentRef('UTR: 412345678901'),'412345678901'); assert.equal(F.fmPaymentRef('412345678901'),'412345678901');
  assert.equal(F.fmPaymentRef('919876543210'),''); assert.equal(F.fmPaymentRef('my number 9876543210'),'');
  assert.ok(F.fmSaysPaid('payment done')); assert.ok(!F.fmSaysPaid('how is payment done?')); assert.ok(!F.fmSaysPaid('not paid yet'));
  const ok=F.fmParsePayment('```json\n{"payment":true,"status":"success","amount":"₹350.00","ref":"4123 4567 8901","to":"Our Store"}\n```');
  assert.deepEqual([ok.amount,ok.ref],[350,'412345678901']);
  assert.equal(F.fmMatchPayment(ok,350),'ok'); assert.equal(F.fmMatchPayment(ok,400),'short'); assert.equal(F.fmMatchPayment({...ok,status:'failed'},350),'failed'); assert.equal(F.fmMatchPayment({...ok,amount:0},350),'unsure');
  assert.deepEqual(F.fmParsePayment('{"payment":false}'),{payment:false}); assert.equal(F.fmParsePayment('a photo of food'),null);
});

test('shipping details are recognised only when the parcel has gone', ()=>{
  const s=F.fmDetectShipment;
  assert.deepEqual(s('Shipped via DTDC, tracking no: M12345678'),{courier:'DTDC',tracking:'M12345678',url:''});
  assert.equal(s('Speed post EK123456789IN').tracking,'EK123456789IN'); assert.ok(s('Order അയച്ചു 🚚')); assert.ok(s('https://www.delhivery.com/track/package/123'));
  for(const t of ['We will ship it tomorrow','Courier charge 50','നാളെ അയക്കാം','Call me 9876543210','Shipping is free','DTDC aano Delhivery aano venda?','Will send tracking later','Your order is being packed, tracking details will come here']) assert.equal(s(t),null,t);
  assert.ok(F.fmStaffSaysPaid('Payment received, thank you')); assert.ok(!F.fmStaffSaysPaid('Payment received?')); assert.ok(!F.fmStaffSaysPaid('Once payment received we will ship'));
});

test('an AI answer with an amount, link or number we never gave is dropped', ()=>{
  const facts=F.fmFacts({groups:g,cfg,brand:'Our Store'}), parse=o=>F.fmAiParse(JSON.stringify(o),{groups:g,facts}).answer;
  assert.ok(parse({known:true,answer:'200g ₹300 ആണ്, shipping ₹50.'})); assert.equal(parse({known:true,answer:'It is ₹280.'}),''); assert.equal(parse({known:true,answer:'See https://x.example'}),'');
  assert.equal(parse({known:true,answer:'Call +91 98765 43210'}),''); assert.equal(parse({known:false,answer:'Maybe 3 days'}),'');
  assert.deepEqual(F.fmAiParse('{"known":false,"lines":[{"id":2,"qty":2},{"id":99,"qty":1}],"kind":"order"}',{groups:g,facts}).lines.map(l=>l.row),[2]);
});

test('reminder text, templates, settings', ()=>{
  const say=chat(); say('FMV:1'); const st=say('FMQ:1').st;
  assert.match(F.fmReminder(st,{groups:g,cfg}).text,/പൂർത്തിയായിട്ടില്ല/); assert.equal(F.fmReminder({step:'product',lines:[]},{groups:g,cfg}),null);
  for(const l of ['ml','en']) for(const k of F.FM_TPL_KINDS){ const p=F.fmTemplatePreset(k,l); assert.equal(p.example.length,(p.body.match(/\{\{\d\}\}/g)||[]).length); assert.doesNotMatch(p.body,/^\{\{|\}\}$/); for(const b of p.buttons) assert.ok(b.length<=25); }
  assert.equal(F.fmTemplateTap('കിട്ടി',true),'FMD:yes'); assert.equal(F.fmTemplateTap('കിട്ടിയില്ല',true),'FMD:no'); assert.equal(F.fmTemplateTap('Yes, received',true),'FMD:yes'); assert.equal(F.fmTemplateTap('yes',false),'');
  const c=F.fmConfig({enabled:'yes',upi_id:'not a upi',review_link:'javascript:1',qr_key:'../../x',delivery_days:99}); assert.deepEqual([c.enabled,c.upi_id,c.review_link,c.qr_key,c.delivery_days],[false,'','','',30]);
  assert.equal(F.fmReorderDays([{row:3}],g),60); assert.equal(F.fmReorderDays([{row:1}],g),30);
});
