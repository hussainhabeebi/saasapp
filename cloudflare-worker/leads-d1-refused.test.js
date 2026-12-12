// Edit Lead failing with NocoDB's ERR_DATABASE_OP_FAILED (2026-12-09): an edit NocoDB's database
// refuses is kept (D1 + outbox) instead of lost, a lead created in D1 is never edited through NocoDB,
// and the outbox retries a database failure instead of dropping the edit.
// D1 = node:sqlite; NocoDB = an in-memory fake that can fail writes like a sick database.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ldCreateLocal, ldServe, ldDrain, ldResetCaches, ldIsRefusal, ldQueueRefused, ldReviveFailed } from './leads-d1.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}
const T='mLeads';
const COLS=[{title:'Id', uidt:'ID'}, {title:'ClientId', uidt:'Number'}, {title:'Name', uidt:'SingleLineText'}, {title:'Phone', uidt:'PhoneNumber'},
  {title:'Stage', uidt:'SingleLineText'}, {title:'Notes', uidt:'LongText'}, {title:'UpdatedAt', uidt:'LastModifiedTime', system:true}, {title:'Total', uidt:'Formula'}];
let db, env, nc, reports;
function fakeNoco(){
  // writeError: every PATCH/POST fails with this {status, body} (a sick NocoDB database).
  const st={rows:new Map(), calls:[], writeError:null};
  st.rawFetch=async (_env, path, {method='GET', body}={})=>{
    st.calls.push({method, path, body});
    if(path.includes('/meta/tables/')) return Response.json({columns:COLS});
    if(st.writeError && method!=='GET') return new Response(JSON.stringify(st.writeError.body), {status:st.writeError.status});
    const one=path.match(/records\/(\d+)/);
    if(method==='GET' && one) return st.rows.has(+one[1])?Response.json(st.rows.get(+one[1])):new Response('{}', {status:404});
    if(method==='GET') return Response.json({list:[]});
    if(method==='POST'){ st.rows.set(+body.Id, {...body}); return Response.json({Id:body.Id}); }
    if(method==='PATCH'){ for(const r of [].concat(body)){ if(!st.rows.has(+r.Id)) return new Response('{}', {status:404}); Object.assign(st.rows.get(+r.Id), r); } return Response.json([]); }
    return new Response('{}', {status:400});
  };
  return st;
}
const deps=()=>({leadsTable:T, rawFetch:nc.rawFetch, report:async (e, title, err)=>reports.push(`${title}: ${err?.message||''}`)});
const DB_FAIL={status:400, body:{error:'ERR_DATABASE_OP_FAILED', message:'Database operation failed'}};
const outbox=()=>db.prepare(`SELECT lead_id, op, status, tries, fields_json FROM leads_d1_outbox ORDER BY id`).all();
beforeEach(()=>{ ldResetCaches(); db=new DatabaseSync(':memory:'); env={DB:d1(db)}; nc=fakeNoco(); reports=[]; });

test('which NocoDB answers count as "its database failed" (keep the edit) and which are a real refusal', ()=>{
  assert.equal(ldIsRefusal(400, '{"error":"ERR_DATABASE_OP_FAILED"}'), true);
  assert.equal(ldIsRefusal(500, ''), true);
  assert.equal(ldIsRefusal(503, ''), true);
  assert.equal(ldIsRefusal(429, ''), true);
  assert.equal(ldIsRefusal(0, ''), true);
  assert.equal(ldIsRefusal(400, '{"msg":"Invalid value for Stage"}'), false);
  assert.equal(ldIsRefusal(403, ''), false);
  assert.equal(ldIsRefusal(404, ''), false);
});

test('a lead created in D1 is edited in D1 even with a field NocoDB\'s table lacks — never sent to NocoDB', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Asha'});
  // CompanyDomain is not a NocoDB column here (the Edit Lead form adds it from an email address);
  // Total is computed by NocoDB and is dropped.
  const r=await ldServe(env, deps(), `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:a.Id, ClientId:'5', Stage:'engaged', CompanyDomain:'acme.com', Total:9}));
  assert.ok(r?.ok, 'answered from D1');
  const got=await (await ldServe(env, deps(), `api/v2/tables/${T}/records/${a.Id}`, 'GET')).json();
  assert.equal(got.Stage, 'engaged');
  assert.equal(got.CompanyDomain, 'acme.com');
  assert.equal(got.Total, undefined);
  assert.equal(nc.calls.filter(c=>c.method==='PATCH').length, 0);
});

test('NocoDB-only lead, NocoDB\'s database failing writes: the edit is kept, queued and sent once it recovers', async ()=>{
  nc.rows.set(42, {Id:42, ClientId:7, Name:'Old', Stage:'new', Phone:'919800000042'});
  const path=`api/v2/tables/${T}/records`;
  const r=await ldQueueRefused(env, deps(), path, JSON.stringify({Id:42, ClientId:'7', Stage:'won', Notes:'called'}), 7);
  assert.ok(r?.ok);
  assert.equal(r.headers.get('x-leads-store'), 'queued');
  assert.deepEqual(await r.json(), {Id:42});
  const ob=outbox();
  assert.equal(ob.length, 1);
  assert.deepEqual(JSON.parse(ob[0].fields_json), {Stage:'won', Notes:'called'}, 'ClientId is not sent on');
  // Still sick: retried later, not dropped, nothing reverted.
  nc.writeError=DB_FAIL;
  await ldDrain(env, deps());
  assert.equal(outbox()[0].status, 'pending');
  assert.equal(outbox()[0].tries, 1);
  // Recovered (next attempt is due): the edit reaches NocoDB.
  nc.writeError=null;
  db.prepare(`UPDATE leads_d1_outbox SET next_at='2000-01-01T00:00:00.000Z'`).run();
  await ldDrain(env, deps());
  assert.equal(nc.rows.get(42).Stage, 'won');
  assert.equal(nc.rows.get(42).Notes, 'called');
  assert.equal(outbox().length, 0);
});

test('only the signed-in account\'s own leads are kept; moving a lead to another account is not', async ()=>{
  nc.rows.set(42, {Id:42, ClientId:8, Name:'Theirs', Phone:'919800000042'});
  const path=`api/v2/tables/${T}/records`;
  assert.equal(await ldQueueRefused(env, deps(), path, JSON.stringify({Id:42, Stage:'won'}), 7), null, 'another account\'s lead');
  assert.equal(await ldQueueRefused(env, deps(), path, JSON.stringify({Id:99, Stage:'won'}), 7), null, 'no such lead');
  nc.rows.set(43, {Id:43, ClientId:7, Phone:'919800000043'});
  assert.equal(await ldQueueRefused(env, deps(), path, JSON.stringify({Id:43, ClientId:'8'}), 7), null, 'moving to another account');
  assert.equal(await ldQueueRefused(env, deps(), `${path}/43`, JSON.stringify({Id:43, Stage:'won'}), 7), null, 'not the records list');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1_outbox`).get().n, 0);
});

test('a lead D1 holds gets the edit in D1 at once, so the CRM shows it before NocoDB has it', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Asha'});
  const r=await ldQueueRefused(env, deps(), `api/v2/tables/${T}/records`, JSON.stringify({Id:a.Id, Stage:'won'}), 5);
  assert.ok(r?.ok);
  const got=await (await ldServe(env, deps(), `api/v2/tables/${T}/records/${a.Id}`, 'GET')).json();
  assert.equal(got.Stage, 'won');
});

test('a real refusal (not a database failure) is reported to the team', async ()=>{
  nc.rows.set(42, {Id:42, ClientId:7, Stage:'new', Phone:'919800000042'});
  await ldQueueRefused(env, deps(), `api/v2/tables/${T}/records`, JSON.stringify({Id:42, Stage:'won'}), 7);
  nc.writeError={status:400, body:{msg:'Invalid value'}};
  await ldDrain(env, deps());
  assert.equal(outbox()[0].status, 'failed');
  assert.ok(reports.some(r=>/NocoDB refused a lead edit/.test(r)), reports.join(' | '));
});

test('a new lead NocoDB\'s database refuses (ERR_DATABASE_OP_FAILED) is retried, and reaches NocoDB once it recovers', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000077', Name:'Ravi'});
  nc.writeError=DB_FAIL;
  await ldDrain(env, deps());
  assert.equal(outbox()[0].status, 'pending', 'kept in the queue, not failed for good');
  assert.equal(nc.rows.has(a.Id), false);
  nc.writeError=null;
  db.prepare(`UPDATE leads_d1_outbox SET next_at='2000-01-01T00:00:00.000Z'`).run();
  await ldDrain(env, deps());
  assert.equal(nc.rows.get(a.Id)?.Name, 'Ravi');
  assert.equal(outbox().length, 0);
});

test('leads that already gave up while NocoDB was failing go back in the queue; a real refusal stays failed', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000078', Name:'Stuck'});
  const b=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000079', Name:'Bad'});
  db.prepare(`UPDATE leads_d1_outbox SET status='failed', tries=12, last_error='NocoDB 400: {"error":"ERR_DATABASE_OP_FAILED"}' WHERE lead_id=?`).run(a.Id);
  db.prepare(`UPDATE leads_d1_outbox SET status='failed', last_error='NocoDB 400: {"msg":"Invalid value for Stage"}' WHERE lead_id=?`).run(b.Id);
  assert.equal(await ldReviveFailed(env), 1);
  await ldDrain(env, deps());
  assert.equal(nc.rows.get(a.Id)?.Name, 'Stuck');
  assert.equal(nc.rows.has(b.Id), false);
  assert.equal(outbox().find(r=>r.lead_id===b.Id).status, 'failed');
});
