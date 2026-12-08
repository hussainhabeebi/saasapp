import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opsClientIdOf, opsFingerprint, opsTemplateParam, opsAlertText, opsHealthResult, opsDigestText, OPS_HEALTH_FAIL, OPS_WA_TEMPLATE, CLIENT_HEALTH_WA_TEMPLATE, opsReportDueDay, clientHealthParams, clientHealthText } from './ops-events.js';

test('client id comes from whichever key the caller used', ()=>{
  assert.equal(opsClientIdOf({clientId:12}), 12);
  assert.equal(opsClientIdOf({cid:'7'}), 7);
  assert.equal(opsClientIdOf({client_id:3, kind:'x'}), 3);
  assert.equal(opsClientIdOf({email:'a@b.c'}), 0);
  assert.equal(opsClientIdOf(null), 0);
  assert.equal(opsClientIdOf({clientId:'abc'}), 0);
});

test('fingerprint ignores ids, numbers, phones and quoted values', ()=>{
  const a=opsFingerprint('shopifySyncEcomOrders', 'HTTP 503 for order 123456 phone +91 98765 43210 "Priya"');
  const b=opsFingerprint('shopifySyncEcomOrders', 'HTTP 504 for order 99 phone +971501234567 "Rahul"');
  assert.equal(a, b);
  assert.notEqual(a, opsFingerprint('other area', 'HTTP 503 for order 1'));
  // Only the first line of the error counts (stack traces differ between instances).
  assert.equal(opsFingerprint('x', 'boom\n at a.js:1'), opsFingerprint('x', 'boom\n at b.js:9'));
});

test('template parameter has no new lines or long space runs', ()=>{
  const p=opsTemplateParam('line one\nline two\t\tthree     four');
  assert.ok(!/[\n\t]/.test(p));
  assert.ok(!/ {2,}/.test(p));
  assert.equal(opsTemplateParam(''), '-');
  assert.equal(opsTemplateParam('x'.repeat(2000)).length, 900);
  // Meta rejects a body that starts or ends on a variable.
  assert.ok(!/^\{\{|\}\}\.?$/.test(OPS_WA_TEMPLATE.body.trim().replace(/\.$/, '')));
});

test('alert text names the area, client and error', ()=>{
  const t=opsAlertText({context:'Signup: could not create the client account', message:'HTTP 500', clientId:42, clientName:'Acme Travels', ts:'2026-12-08T10:00:00Z'});
  assert.match(t, /Leadvyne platform error/);
  assert.match(t, /Area: Signup/);
  assert.match(t, /Client: Acme Travels \(#42\)/);
  assert.match(t, /Error: HTTP 500/);
  assert.match(t, /IST/);
  assert.match(opsAlertText({context:'x', message:'y'}), /Client: All accounts \/ platform/);
});

test('health result: ok with no errors, warn with some, fail with many, grouped by kind', ()=>{
  assert.equal(opsHealthResult([]).status, 'ok');
  const rows=[
    {context:'Chat send', message:'HTTP 500 for 1', created_at:'2026-12-08T10:00:00Z'},
    {context:'Chat send', message:'HTTP 500 for 2', created_at:'2026-12-08T11:00:00Z'},
    {context:'Lead save', message:'timeout', created_at:'2026-12-08T09:00:00Z'},
  ];
  const r=opsHealthResult(rows);
  assert.equal(r.status, 'warn');
  assert.match(r.detail, /^3 platform error\(s\).*2 different kind/);
  assert.equal(r.items.length, 2);
  assert.match(r.items[0].label, /Chat send · 2×/);
  const many=Array.from({length:OPS_HEALTH_FAIL}, (_, i)=>({context:'x', message:'y', created_at:`2026-12-08T10:00:${String(i).padStart(2, '0')}Z`}));
  assert.equal(opsHealthResult(many).status, 'fail');
});

test('daily digest lists accounts needing attention, worst first', ()=>{
  const t=opsDigestText({now:new Date('2026-12-08T02:00:00Z'), platformErrors:4, clients:[
    {id:1, name:'Healthy Co', status:'ok', failed:0, warnings:0, errors:0},
    {id:2, name:'Warn Co', status:'warn', failed:0, warnings:2, errors:0},
    {id:3, name:'Broken Co', status:'fail', failed:1, warnings:0, errors:5},
  ]});
  assert.match(t, /Accounts checked: 3 · ✅ 1 healthy · ⚠️ 1 need attention · ❌ 1 critical/);
  assert.match(t, /Platform errors .*: 4/);
  assert.ok(t.indexOf('Broken Co')<t.indexOf('Warn Co'));
  assert.ok(!t.includes('Healthy Co'));
  assert.match(t, /Broken Co \(#3\) — 1 failing, 5 error\(s\) 24h/);
  assert.match(opsDigestText({clients:[{id:1, name:'A', status:'ok'}]}), /All accounts healthy/);
});

test('Health Check includes the platform errors check, reading this client\'s rows only', async()=>{
  const {HEALTH_CHECKS}=await import('./worker.js');
  const check=HEALTH_CHECKS.find(c=>c.key==='platform_errors');
  assert.ok(check, 'platform_errors check registered');
  const binds=[];
  const DB={prepare:sql=>({
    bind:(...b)=>{ binds.push([sql, b]); return {all:async()=>({results:/FROM ops_events/.test(sql)?[{context:'Chat send', message:'HTTP 500', fingerprint:'f', created_at:new Date().toISOString()}]:[]}), run:async()=>({}), first:async()=>null}; },
    run:async()=>({}),
  })};
  const r=await check.fn({DB}, {Id:77});
  assert.equal(r.status, 'warn');
  const sel=binds.find(([sql])=>/SELECT .* FROM ops_events/.test(sql));
  assert.equal(sel[1][0], 77);
  assert.equal((await check.fn({}, {Id:77})).status, 'off');
});

test('morning report is due from 08:00 to 11:00 UAE time (UTC+4) and names the UAE date', ()=>{
  assert.equal(opsReportDueDay(new Date('2026-12-08T03:59:00Z')), '');        // 07:59 UAE
  assert.equal(opsReportDueDay(new Date('2026-12-08T04:00:00Z')), '2026-12-08'); // 08:00 UAE
  assert.equal(opsReportDueDay(new Date('2026-12-08T06:59:00Z')), '2026-12-08'); // 10:59 UAE
  assert.equal(opsReportDueDay(new Date('2026-12-08T07:00:00Z')), '');        // 11:00 UAE
  assert.equal(opsReportDueDay(new Date('2026-12-07T20:30:00Z')), '');        // 00:30 UAE next day
});

test('client report: template params match the template and carry platform errors', ()=>{
  const report={status:'fail', totals:{passed:10, failed:1, warnings:2}, results:[
    {label:'WhatsApp (Meta)', status:'fail', detail:'Token expired'}, {label:'Chatwoot', status:'warn', detail:'No inboxes'}, {label:'Resend', status:'ok'}]};
  const args={clientName:'Acme Travels (#12)', report, errors:3, errorKinds:['Chat send failed']};
  const ps=clientHealthParams(args);
  assert.equal(ps.length, (CLIENT_HEALTH_WA_TEMPLATE.body.match(/\{\{\d\}\}/g)||[]).length);
  assert.equal(ps.length, CLIENT_HEALTH_WA_TEMPLATE.example.length);
  assert.equal(ps[0], 'Acme Travels (#12)');
  assert.match(ps[1], /Critical/);
  assert.equal(ps[2], '10 passed, 1 failed, 2 warning(s)');
  assert.equal(ps[3], '3 (Chat send failed)');
  assert.match(ps[4], /^WhatsApp \(Meta\): Token expired; Chatwoot: No inboxes$/);
  for(const p of ps) assert.ok(!/[\n\t]/.test(p));
  const t=clientHealthText(args);
  assert.match(t, /Daily health report — Acme Travels \(#12\)/);
  assert.match(t, /Platform errors \(24 h\): 3 \(Chat send failed\)/);
  assert.ok(t.indexOf('❌ WhatsApp')<t.indexOf('⚠️ Chatwoot'));
  const none=clientHealthParams({clientName:'New Co (#5)'});
  assert.equal(none[1], 'Not checked'); assert.equal(none[3], '0'); assert.equal(none[4], 'none');
});
