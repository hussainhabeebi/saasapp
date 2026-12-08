// NocoDB slow or down (2026-12-08): the lead lookup timed out, was read as "no lead", and every
// message of an existing chat was answered with the welcome intro again. engineGetLeadState now
// asks scoped to the client first (D1 Fast Leads can answer), falls back to a lead parked in D1,
// and otherwise reports lookupFailed instead of "new lead".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineGetLeadState } from './worker.js';
import { plPark, _resetPendingLeads } from './pending-leads.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}
async function withFetch(handler, fn){
  const real=globalThis.fetch, urls=[];
  globalThis.fetch=async (url, opts)=>{ urls.push(decodeURIComponent(String(url))); return handler(String(url), opts); };
  try{ return await fn(urls); } finally{ globalThis.fetch=real; }
}
const HIST=JSON.stringify([{role:'user', content:'Hi'}, {role:'assistant', content:'Welcome to Aiingo! How can I help you today?'}]);
const down=()=>new Response(JSON.stringify({msg:'NocoDB did not answer'}), {status:504, headers:{'Content-Type':'application/json'}});

test('existing lead is found with a client-scoped lookup, history intact', async ()=>{
  await withFetch(url=>Response.json({list:[{Id:9, ClientId:'5', Phone:'919800000001', Stage:'engaged', ConvHistory:HIST}]}), async urls=>{
    const s=await engineGetLeadState({NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'}, 5, '919800000001');
    assert.equal(s.leadId, 9);
    assert.equal(s.history.length, 2);
    assert.equal(s.lookupFailed, false);
    assert.ok(urls[0].includes('(ClientId,eq,5)~and(Phone,eq,919800000001)'));
    assert.equal(urls.length, 1, 'no unscoped second lookup when the lead is found');
  });
});

test('NocoDB down: lookupFailed, never "new lead with no history"', async ()=>{
  await withFetch(()=>down(), async ()=>{
    const s=await engineGetLeadState({NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'}, 5, '919800000001');
    assert.equal(s.lookupFailed, true);
    assert.equal(s.leadId, null);
  });
});

test('truly new customer: not found anywhere, not a failure', async ()=>{
  await withFetch(()=>Response.json({list:[]}), async urls=>{
    const s=await engineGetLeadState({NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'}, 5, '919800000001');
    assert.equal(s.lookupFailed, false);
    assert.equal(s.leadId, null);
    assert.equal(urls.length, 2, 'unscoped lookup still runs for the duplicate check');
  });
});

test('another account has the number: still flagged duplicate on a new lead', async ()=>{
  await withFetch(url=>decodeURIComponent(url).includes('ClientId,eq')?Response.json({list:[]}):Response.json({list:[{Id:3, ClientId:'8', Phone:'919800000001'}]}), async ()=>{
    const s=await engineGetLeadState({NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'}, 5, '919800000001');
    assert.equal(s.isDuplicate, true);
    assert.equal(s.leadId, null);
  });
});

test('NocoDB down but the lead was parked in D1: its chat is used, and it is not new', async ()=>{
  _resetPendingLeads();
  const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(new DatabaseSync(':memory:'))};
  assert.ok(await plPark(env, {ClientId:'5', Phone:'919800000001', Stage:'engaged', ConvHistory:HIST}));
  await withFetch(()=>down(), async ()=>{
    const s=await engineGetLeadState(env, 5, '919800000001');
    assert.equal(s.lookupFailed, false);
    assert.equal(s.parked, true);
    assert.equal(s.leadId, null);
    assert.equal(s.history.length, 2);
    assert.equal(s.stage, 'engaged');
  });
  _resetPendingLeads();
});

test('circuit breaker: after repeated NocoDB timeouts, the next calls fail at once instead of waiting again', async ()=>{
  const { _resetNcHealth, ncIsUnhealthy }=await import('./worker.js');
  _resetNcHealth();
  let calls=0;
  await withFetch(()=>{ calls++; const e=new Error('aborted'); e.name='AbortError'; throw e; }, async ()=>{
    const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
    let a;
    for(let i=0;i<3;i++) a=await engineGetLeadState(env, 5, '919800000001');
    assert.equal(a.lookupFailed, true);
    assert.ok(ncIsUnhealthy());
    const before=calls;
    const t0=Date.now();
    const b=await engineGetLeadState(env, 5, '919800000002');
    assert.equal(b.lookupFailed, true);
    assert.equal(calls, before, 'no request reached NocoDB while the breaker is open');
    assert.ok(Date.now()-t0<200);
  });
  _resetNcHealth();
});

test('NocoDB down, not parked: the customer is recognised from the D1 chats copy, with their chat', async ()=>{
  const { _resetNcHealth }=await import('./worker.js');
  _resetNcHealth(); _resetPendingLeads();
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, phone TEXT, conv_id TEXT, handover TEXT DEFAULT 'No', last_message_at TEXT);
    CREATE TABLE lead_messages (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT);
    CREATE TABLE lead_create_claims (client_id INTEGER, phone TEXT, lead_id INTEGER, at INTEGER, PRIMARY KEY (client_id, phone));`);
  db.prepare(`INSERT INTO conversations VALUES (77, 5, 'Asha', '919800000001', '55', 'No', '2026-12-08T08:00:00Z')`).run();
  db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (77,5,'user','Hi','2026-12-08T08:00:00Z'),(77,5,'assistant','Welcome! Which destination?','2026-12-08T08:00:05Z')`).run();
  const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)};
  await withFetch(()=>down(), async ()=>{
    const s=await engineGetLeadState(env, 5, '919800000001');
    assert.equal(s.lookupFailed, false);
    assert.equal(s.leadId, 77, 'existing lead, so no welcome intro');
    assert.equal(s.history.length, 2);
    assert.equal(s.lead.Name, 'Asha');
    const fresh=await engineGetLeadState(env, 5, '919811111111');
    assert.equal(fresh.lookupFailed, false);
    assert.equal(fresh.leadId, null, 'no chat in D1 → a new customer, answered as one');
  });
  _resetNcHealth(); _resetPendingLeads();
});

test('circuit breaker: one slow request does not open it for everyone; repeated failures do; any answer resets', async ()=>{
  const { _resetNcHealth, ncIsUnhealthy, _ncHttpForTest }=await import('./worker.js');
  _resetNcHealth();
  const abort=()=>{ const e=new Error('aborted'); e.name='AbortError'; throw e; };
  const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
  await withFetch(abort, async ()=>{ const r=await _ncHttpForTest('https://nc.test/x', {}, 50, env); assert.equal(r.status, 504); });
  assert.equal(ncIsUnhealthy(), false, 'a single timeout keeps the breaker closed');
  await withFetch(()=>new Response('[]', {status:200}), async ()=>{ await _ncHttpForTest('https://nc.test/x', {}, 50, env); });
  await withFetch(abort, async ()=>{
    await _ncHttpForTest('https://nc.test/x', {}, 50, env);
    await _ncHttpForTest('https://nc.test/x', {}, 50, env);
    assert.equal(ncIsUnhealthy(), false, 'the success in between reset the count');
    await _ncHttpForTest('https://nc.test/x', {}, 50, env);
    assert.equal(ncIsUnhealthy(), true, 'three failures in a row open it');
    const r=await _ncHttpForTest('https://nc.test/x', {}, 50, env);
    assert.equal(r.status, 503);
  });
  _resetNcHealth();
});
