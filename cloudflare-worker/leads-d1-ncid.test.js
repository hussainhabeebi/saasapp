// NocoDB filing a lead created in D1 under its own Id (2026-12-08: "NocoDB gave the lead Id #, not #
// — it ignores the Id we send"). The two are linked (leads_d1.nc_id): the copy is not a failure,
// edits reach NocoDB's Id, NocoDB's copy read back updates the D1 lead instead of becoming a second
// lead of the same customer, and the copies that already "failed" this way are linked when retried.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ldCreateLocal, ldServe, ldDrain, ldIngest, ldResetCaches, ldReviveFailed } from './leads-d1.js';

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
  {title:'Stage', uidt:'SingleLineText'}, {title:'Notes', uidt:'LongText'}];
let db, env, nc, reports;
// A NocoDB that ignores the Id it is sent and hands out its own (from 500 up).
function fakeNoco(){
  const st={rows:new Map(), calls:[], next:500};
  st.rawFetch=async (_env, path, {method='GET', body}={})=>{
    st.calls.push({method, path, body});
    if(path.includes('/meta/tables/')) return Response.json({columns:COLS});
    const one=path.match(/records\/(\d+)/);
    if(method==='GET' && one) return st.rows.has(+one[1])?Response.json(st.rows.get(+one[1])):new Response('{}', {status:404});
    if(method==='GET'){
      const w=decodeURIComponent(path); const ph=/\(Phone,eq,([^)]+)\)/.exec(w)?.[1];
      const list=[...st.rows.values()].filter(r=>!ph || String(r.Phone)===ph).sort((a,b)=>b.Id-a.Id);
      return Response.json({list, pageInfo:{isLastPage:true}});
    }
    if(method==='POST'){ const id=st.next++; st.rows.set(id, {...body, Id:id}); return Response.json({Id:id}); }
    if(method==='PATCH'){ for(const r of [].concat(body)){ if(!st.rows.has(+r.Id)) return new Response('{}', {status:404}); Object.assign(st.rows.get(+r.Id), r); } return Response.json([]); }
    return new Response('{}', {status:400});
  };
  return st;
}
const deps=()=>({leadsTable:T, rawFetch:nc.rawFetch, report:async (e, title, err)=>reports.push(`${title}: ${err?.message||''}`)});
const outbox=()=>db.prepare(`SELECT lead_id, op, status, last_error FROM leads_d1_outbox ORDER BY id`).all();
const leadRow=id=>db.prepare(`SELECT id, nc_id, pushed_at FROM leads_d1 WHERE id=?`).get(id);
const due=()=>db.prepare(`UPDATE leads_d1_outbox SET next_at='2000-01-01T00:00:00.000Z'`).run();
beforeEach(()=>{ ldResetCaches(); db=new DatabaseSync(':memory:'); env={DB:d1(db)}; nc=fakeNoco(); reports=[]; });

test('NocoDB filing a new lead under its own Id is linked, not a failure, and edits go to that Id', async()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Asha', Stage:'new'});
  await ldDrain(env, deps());
  assert.deepEqual(outbox(), [], 'nothing failed or waiting');
  const ncId=leadRow(a.Id).nc_id;
  assert.equal(ncId, 500);
  assert.equal(nc.rows.get(500).Name, 'Asha');
  // An edit in the app reaches NocoDB's Id — not "waiting for the lead to reach NocoDB" for ever.
  const r=await ldServe(env, deps(), `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:a.Id, ClientId:'5', Stage:'won'}));
  assert.ok(r?.ok);
  due(); await ldDrain(env, deps());
  assert.equal(nc.rows.get(500).Stage, 'won');
  assert.deepEqual(outbox(), []);
  assert.equal(nc.rows.size, 1, 'never a second NocoDB lead');
});

test('NocoDB\'s copy read back updates the D1 lead — never a second lead of the same customer in D1', async()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000002', Name:'Ravi'});
  await ldDrain(env, deps());
  db.prepare(`INSERT OR IGNORE INTO leads_d1_clients (client_id, enabled_at, backfill_done_at) VALUES (5, '2026-01-01', '2026-01-01')`).run();
  ldResetCaches();
  await ldIngest(env, [{...nc.rows.get(500), Notes:'edited in NocoDB'}]);
  const rows=db.prepare(`SELECT id FROM leads_d1 WHERE phone='919800000002'`).all();
  assert.deepEqual(rows.map(r=>r.id), [a.Id]);
  const got=await (await ldServe(env, deps(), `api/v2/tables/${T}/records/${a.Id}`, 'GET')).json();
  assert.equal(got.Notes, 'edited in NocoDB');
  assert.equal(got.Id, a.Id);
});

test('copies that already "failed" this way are linked when retried; an older lead\'s own values are not overwritten', async()=>{
  // The earlier POST landed under NocoDB's own Id 500 and was marked failed, with an edit behind it.
  nc.rows.set(500, {Id:500, ClientId:'5', Phone:'919800000003', Name:'Old name', Stage:'qualified'});
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000003', Name:'New name', Stage:'new'});
  await ldServe(env, deps(), `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:a.Id, ClientId:'5', Notes:'called'}));
  db.prepare(`UPDATE leads_d1_outbox SET status='failed', last_error='NocoDB gave the lead Id 500, not '||lead_id||' — it ignores the Id we send'`).run();
  assert.ok(await ldReviveFailed(env) >= 2);
  await ldDrain(env, deps());
  assert.deepEqual(outbox(), []);
  assert.equal(leadRow(a.Id).nc_id, 500);
  assert.equal(nc.rows.get(500).Notes, 'called', 'the edit reached it');
  assert.equal(nc.rows.get(500).Stage, 'qualified', 'its own Stage kept');
  assert.equal(nc.rows.size, 1, 'no new NocoDB lead');
});

test('a lead created in D1 is never deleted because NocoDB answers 404', async()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000004', Name:'Keep'});
  await ldDrain(env, deps());
  nc.rows.delete(500);   // NocoDB's copy gone
  await ldServe(env, deps(), `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:a.Id, ClientId:'5', Stage:'won'}));
  due(); await ldDrain(env, deps());
  assert.ok(leadRow(a.Id), 'still in D1');
  assert.equal(outbox()[0].status, 'failed');
});
