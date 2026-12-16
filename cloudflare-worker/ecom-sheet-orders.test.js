import test from 'node:test';
import assert from 'node:assert/strict';
import {esoParseCsv,esoHeaders,esoMapRows,esoPlanUpsert,esoNotifyKind,esoTemplateConfig,esoTemplateVars,esoPhone,esoTemplatesFromGraph} from './ecom-sheet-orders.js';

test('CSV: quotes, commas, newlines and BOM', ()=>{
  const rows=esoParseCsv('﻿Order #,Name,Items\r\n1001,"Doe, Jane","2x Tee\nred"\n\n1002,Sam,Cap\n');
  assert.deepEqual(rows, [['Order #','Name','Items'],['1001','Doe, Jane','2x Tee\nred'],['1002','Sam','Cap']]);
  assert.deepEqual(esoHeaders(rows), ['Order #','Name','Items']);
});

test('mapping uses the saved column map, skips rows without an id, normalises status and total', ()=>{
  const rows=[['Order #','Phone','Status','Amount'],['A1','9876543210','Out for delivery','₹1,250.50'],['','x','shipped','1'],['A2','','Delivered','n/a']];
  const r=esoMapRows(rows, {order_id:'Order #', customer_phone:'Phone', status:'Status', total:'Amount', notes:'Missing col'});
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.orders, [
    {order_id:'A1', customer_phone:'9876543210', status:'out_for_delivery', total:1250.5},
    {order_id:'A2', status:'delivered'},
  ]);
  assert.match(esoMapRows(rows, {status:'Status'}).error, /Order ID/);
});

test('upsert plan: new rows created, changed fields patched, unchanged rows left alone', ()=>{
  const existing=[{Id:1, order_id:'A1', status:'received', total:10}, {Id:2, order_id:'A2', status:'shipped'}];
  const plan=esoPlanUpsert(existing, [{order_id:'A1', status:'shipped', total:10}, {order_id:'A2', status:'shipped'}, {order_id:'A3', status:'received'}]);
  assert.deepEqual(plan.create, [{order_id:'A3', status:'received'}]);
  assert.equal(plan.update.length, 1);
  assert.deepEqual(plan.update[0].fields, {status:'shipped'});
  assert.equal(plan.update[0].Id, 1);
});

test('status → template kind only when the kind changes', ()=>{
  assert.equal(esoNotifyKind('pending', 'received'), 'received');
  assert.equal(esoNotifyKind('received', 'processing'), '');
  assert.equal(esoNotifyKind('processing', 'Out for delivery'), 'shipped');
  assert.equal(esoNotifyKind('shipped', 'completed'), 'delivered');
  assert.equal(esoNotifyKind('shipped', 'cancelled'), '');
  assert.equal(esoNotifyKind('', 'draft'), '');
});

test('template config, vars and phone', ()=>{
  assert.deepEqual(esoTemplateConfig('{"config":{"shipped":{"name":"t","lang":"en","params":["order_id"]}},"templates":[]}'), {shipped:{name:'t', lang:'en', params:['order_id']}});
  assert.deepEqual(esoTemplateConfig('nope'), {});
  const v=esoTemplateVars({order_id:'A1', items:[{sku:'X'}]}, {client_name:'Shop', review_link:'https://g'});
  assert.equal(v.customer_name, 'Customer');
  assert.equal(v.items, '[{"sku":"X"}]');
  assert.equal(v.store_name, 'Shop');
  assert.equal(esoPhone('98765 43210', {}), '919876543210');
  assert.equal(esoPhone('098765 43210', {}), '919876543210');
  assert.equal(esoPhone('050 123 4567', {wa_display_phone:'+971 50 000 0000'}), '971501234567');
  assert.equal(esoPhone('+971 50 123 4567', {}), '971501234567');
  assert.equal(esoPhone('+44 7700 900123', {}), '447700900123');
  assert.equal(esoPhone('12', {}), '');
});

test('Meta template list → approved templates with variable count', ()=>{
  const out=esoTemplatesFromGraph({data:[
    {name:'shipped', language:'en', status:'APPROVED', components:[{type:'HEADER', text:'{{1}}'},{type:'BODY', text:'Hi {{1}}, order {{2}} shipped'}]},
    {name:'draft', language:'en', status:'PENDING', components:[]},
    {name:'plain', language:'ml', status:'APPROVED', components:[{type:'BODY', text:'Thanks!'}]},
  ]});
  assert.deepEqual(out.map(t=>[t.name, t.var_count]), [['shipped',2],['plain',0]]);
});
