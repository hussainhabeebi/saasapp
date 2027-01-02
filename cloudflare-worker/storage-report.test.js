import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowBytes, biggestFields, tableEstimate, storageReport, monthsToLimit, fmtBytes } from './storage-report.js';

test('row size, biggest fields and table estimate', ()=>{
  assert.equal(rowBytes({a:'é'}), JSON.stringify({a:'é'}).length+1);   // UTF-8: é is 2 bytes
  const sample=[{Id:1, ConvHistory:'x'.repeat(1000), Name:'A'}, {Id:2, ConvHistory:'x'.repeat(3000), Name:'B'}];
  assert.equal(biggestFields(sample)[0].field, 'ConvHistory');
  assert.equal(biggestFields(sample)[0].avgBytes, 2002);
  const t=tableEstimate({id:'m1', title:'Leads', rows:10000, sample, added30:500});
  assert.equal(t.avgRowBytes, Math.round((rowBytes(sample[0])+rowBytes(sample[1]))/2));
  assert.equal(t.estBytes, t.avgRowBytes*10000);
  assert.equal(t.growthBytes30, t.avgRowBytes*500);
  assert.equal(tableEstimate({id:'m2', title:'Empty', rows:0}).estBytes, 0);
  assert.equal(tableEstimate({id:'m3', title:'NoDate', rows:5, sample, added30:null}).growthBytes30, null);
});

test('report: totals, months to 10 GB and verdicts', ()=>{
  const big='x'.repeat(5000);
  const r=storageReport({tables:[
    {id:'a', title:'Leads', rows:100000, sample:[{c:big}], added30:10000},
    {id:'b', title:'Clients', rows:50, sample:[{c:'x'}], added30:2},
  ], d1Bytes:200e6});
  assert.equal(r.tables[0].title, 'Leads');
  assert.equal(r.totalRows, 100050);
  assert.ok(r.totalBytes>500e6 && r.totalBytes<520e6);
  assert.ok(r.monthsTo10GB>150);
  assert.match(r.verdict, /comfortably/);
  assert.equal(monthsToLimit(5e9, 1e9), 5);
  assert.equal(monthsToLimit(5e9, 0), null);
  assert.match(storageReport({tables:[{id:'a', title:'Chats', rows:1e6, sample:[{c:'x'.repeat(6000)}], added30:0}]}).verdict, /give it its own D1 database|split/);
  assert.match(storageReport({tables:[{id:'a', title:'Leads', rows:1e5, sample:[{c:big}], added30:2e5}]}).verdict, /reaches 10 GB in about/);
  assert.equal(fmtBytes(1500), '2 KB'); assert.equal(fmtBytes(2.5e9), '2.50 GB');
});

test('admin storage report route is wired', async()=>{
  const src=(await import('node:fs')).readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  assert.match(src, /url\.pathname==='\/admin\/storage-report'/);
});
