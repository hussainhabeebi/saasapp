// New leads are created in D1 for every client; NocoDB gets the same lead (same Id) as its backup.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ldCreateLocal, ldServe, ldDrain, ldResetCaches, LD_ID_BASE } from './leads-d1.js';
import { engineCreateLeadOnce, engineGetLeadState, _resetNcHealth } from './worker.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}
const T='mLeads';
let db, env, nc, reports;
// A NocoDB stand-in for ldDrain: rows by Id; `down` makes every call a 503.
function fakeNoco(){
  const st={rows:new Map(), calls:[], down:false};
  st.rawFetch=async (_env, path, {method='GET', body}={})=>{
    st.calls.push({method, path, body});
    if(st.down) return new Response('{}', {status:503});
    const one=path.match(/records\/(\d+)/);
    if(method==='GET' && one) return st.rows.has(+one[1])?Response.json(st.rows.get(+one[1])):new Response('{}', {status:404});
    if(method==='GET'){
      const w=decodeURIComponent(path).match(/\(ClientId,eq,(\d+)\)~and\(Phone,eq,([^)]+)\)/);
      return Response.json({list:[...st.rows.values()].filter(r=>w&&String(r.ClientId)===w[1]&&String(r.Phone)===w[2])});
    }
    if(method==='POST'){ st.rows.set(+body.Id, {...body}); return Response.json({Id:body.Id}); }
    if(method==='PATCH'){ for(const r of [].concat(body)){ if(!st.rows.has(+r.Id)) return new Response('{}', {status:404}); Object.assign(st.rows.get(+r.Id), r); } return Response.json([]); }
    return new Response('{}', {status:400});
  };
  return st;
}
const deps=()=>({leadsTable:T, rawFetch:nc.rawFetch, report:async (e, title, err)=>reports.push(String(err?.message||title))});
beforeEach(()=>{ ldResetCaches(); _resetNcHealth(); db=new DatabaseSync(':memory:'); env={DB:d1(db), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'}; nc=fakeNoco(); reports=[]; });

test('ids start far above NocoDB and go up one by one; the lead and its create are in D1', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Asha', Stage:'new'});
  const b=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000002'});
  assert.equal(a.Id, LD_ID_BASE); assert.equal(b.Id, LD_ID_BASE+1);
  assert.equal(db.prepare(`SELECT origin FROM leads_d1 WHERE id=?`).get(a.Id).origin, 'd1');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1_outbox WHERE op='create'`).get().n, 2);
});

test('a D1 lead is read and edited from D1 even for a client without Fast Leads', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Asha'});
  const r=await ldServe(env, deps(), `api/v2/tables/${T}/records/${a.Id}`, 'GET');
  assert.equal((await r.json()).Name, 'Asha');
  const p=await ldServe(env, deps(), `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:a.Id, Stage:'engaged'}));
  assert.ok(p?.ok);
  assert.equal((await (await ldServe(env, deps(), `api/v2/tables/${T}/records/${a.Id}`, 'GET')).json()).Stage, 'engaged');
  assert.equal(nc.calls.filter(c=>c.path.includes('/records')).length, 0, 'no lead read or write sent to NocoDB');
});

test('NocoDB gets the same lead with the same Id, edits folded in; later edits follow as PATCH', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Asha', Stage:'new'});
  await ldServe(env, deps(), `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:a.Id, Stage:'engaged'}));
  await ldDrain(env, deps());
  assert.equal(nc.rows.get(a.Id).Stage, 'engaged');
  assert.equal(nc.calls.filter(c=>c.method==='POST').length, 1);
  assert.ok(db.prepare(`SELECT pushed_at FROM leads_d1 WHERE id=?`).get(a.Id).pushed_at);
  await ldServe(env, deps(), `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:a.Id, Stage:'won'}));
  await ldDrain(env, deps());
  assert.equal(nc.rows.get(a.Id).Stage, 'won');
});

test('NocoDB down: the create waits and retries; the lead and its edits stay in D1', async ()=>{
  nc.down=true;
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001'});
  await ldDrain(env, deps());
  assert.equal(db.prepare(`SELECT status FROM leads_d1_outbox WHERE lead_id=?`).get(a.Id).status, 'pending');
  assert.ok(db.prepare(`SELECT id FROM leads_d1 WHERE id=?`).get(a.Id));
  db.prepare(`UPDATE leads_d1_outbox SET next_at='2000-01-01T00:00:00Z'`).run();
  nc.down=false;
  await ldDrain(env, deps());
  assert.ok(nc.rows.has(a.Id));
});

test('NocoDB already has a lead for that phone: no second lead there, an alert to merge', async ()=>{
  nc.rows.set(42, {Id:42, ClientId:'5', Phone:'919800000001'});
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001'});
  await ldDrain(env, deps());
  assert.equal(nc.calls.filter(c=>c.method==='POST').length, 0);
  assert.equal(db.prepare(`SELECT status FROM leads_d1_outbox WHERE lead_id=?`).get(a.Id).status, 'failed');
  assert.match(reports.join(' '), /already has lead 42/);
});

test('bot path with NocoDB down: one D1 lead per customer, and the next message finds it (no intro)', async ()=>{
  const down=()=>{ const e=new Error('aborted'); e.name='AbortError'; throw e; };
  const real=globalThis.fetch; globalThis.fetch=async ()=>down();
  try{
    const id=await engineCreateLeadOnce(env, 5, '919800000001', {ClientId:'5', Phone:'919800000001', Stage:'new', ConvHistory:'[{"role":"user","content":"Hi"}]'});
    assert.ok(id>=LD_ID_BASE);
    const again=await engineCreateLeadOnce(env, 5, '919800000001', {ClientId:'5', Phone:'919800000001'});
    assert.equal(again, id, 'no second lead');
    const s=await engineGetLeadState(env, 5, '919800000001');
    assert.equal(s.leadId, id);
    assert.equal(s.history.length, 1);
    assert.equal(s.lookupFailed, false);
  }finally{ globalThis.fetch=real; _resetNcHealth(); }
});

test('LEADS_D1_CREATE=0 goes back to creating leads in NocoDB', async ()=>{
  const real=globalThis.fetch; let posted=0;
  globalThis.fetch=async (u, o={})=>{ if(String(o.method||'GET')==='POST' && String(u).includes('/records')){ posted++; return Response.json({Id:7}); } return Response.json({list:[]}); };
  try{
    const id=await engineCreateLeadOnce({...env, LEADS_D1_CREATE:'0'}, 5, '919800000009', {ClientId:'5', Phone:'919800000009'});
    assert.equal(id, 7); assert.equal(posted, 1);
  }finally{ globalThis.fetch=real; }
});
