// The dashboard's light refresh (ldChanges): only leads written / removed since its last check.
// Harness copied from leads-d1-only.test.js — Phase 4C — leads D1 only (the default). Every save of a lead of an account on Fast Leads stays in
// D1 and NocoDB gets a copy in the background, so NocoDB can't fail a save any more: an edit with a
// field NocoDB lacks (the Chats handover's HandoverAt / SlaAlerted → "Could not update handover:
// HTTP 400"), an edit NocoDB refuses, a delete, a new lead through the passthrough.
// D1 = node:sqlite; NocoDB = an in-memory fake.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ldServe, ldDrain, ldEnable, ldBackfillStep, ldResetCaches, ldTakeDirty, ldMode, ldSetMode, ldRemoveLead, ldOverview, ldChanges } from './leads-d1.js';

function d1(db){
  const prep=sql=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare:prep, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.all()); return out; }};
}
const T='leads';
const COLS=[{title:'Id', uidt:'ID'}, {title:'ClientId', uidt:'Number'}, {title:'Name', uidt:'SingleLineText'}, {title:'Phone', uidt:'PhoneNumber'},
  {title:'Stage', uidt:'SingleLineText'}, {title:'Handover', uidt:'SingleLineText'}, {title:'HandoverBy', uidt:'SingleLineText'}, {title:'Date', uidt:'Date'},
  {title:'CreatedAt', uidt:'CreatedTime', system:true}, {title:'UpdatedAt', uidt:'LastModifiedTime', system:true}, {title:'Total', uidt:'Formula'}];
function fakeNoco(){
  const nc={rows:[], calls:[], patchStatus:200};
  const ok=(d, s=200)=>new Response(JSON.stringify(d), {status:s});
  nc.fetch=async(env, path, {method='GET', body}={})=>{
    nc.calls.push({method, path, body});
    const u=new URL('https://nc.test/'+path);
    if(u.pathname.includes('/meta/tables/')) return ok({columns:COLS});
    const one=/\/records\/(\d+)$/.exec(u.pathname);
    if(one){ const r=nc.rows.find(x=>x.Id===Number(one[1])); return r?ok({...r}):ok({msg:'not found'}, 404); }
    if(method==='PATCH'){
      if(nc.patchStatus!==200) return ok({msg:'invalid value'}, nc.patchStatus);
      const list=[].concat(body);
      for(const x of list){ const unknown=Object.keys(x).find(k=>!COLS.some(c=>c.title===k)); if(unknown) return ok({msg:`Field '${unknown}' not found`}, 400); }
      for(const x of list){ const r=nc.rows.find(y=>y.Id===x.Id); if(!r) return ok({msg:'missing'}, 404); Object.assign(r, x); }
      return ok(list.map(x=>({Id:x.Id})));
    }
    if(method==='DELETE'){ const ids=[].concat(body).map(x=>Number(x.Id)); nc.rows=nc.rows.filter(r=>!ids.includes(r.Id)); return ok(ids.map(Id=>({Id}))); }
    if(method==='POST'){ const list=[].concat(body); for(const x of list) nc.rows.push({...x}); return ok(Array.isArray(body)?list.map(x=>({Id:x.Id})):{Id:list[0].Id}); }
    const where=decodeURIComponent(u.searchParams.get('where')||'');
    let list=[...nc.rows];
    const cid=/\(ClientId,eq,(\d+)\)/.exec(where); if(cid) list=list.filter(x=>String(x.ClientId)===cid[1]);
    const gt=/\(Id,gt,(\d+)\)/.exec(where); if(gt) list=list.filter(x=>x.Id>Number(gt[1]));
    const ph=/\(Phone,eq,([^)]*)\)/.exec(where); if(ph) list=list.filter(x=>x.Phone===ph[1]);
    list.sort((a, b)=>a.Id-b.Id);
    const off=Number(u.searchParams.get('offset')||0), lim=Number(u.searchParams.get('limit')||25);
    return ok({list:list.slice(off, off+lim), pageInfo:{isLastPage:off+lim>=list.length}});
  };
  return nc;
}
const lead=(Id, o={})=>({Id, ClientId:7, Name:'Lead '+Id, Phone:'91987650000'+Id, Stage:'new', Handover:'No', CreatedAt:'2026-11-10 09:00:00+00:00', UpdatedAt:'2026-11-20 09:00:00+00:00', ...o});
let db, env, nc, deps;
const body=async r=>JSON.parse(await r.text());
const send=(method, p, b)=>ldServe(env, deps, `api/v2/tables/${T}/records${p||''}`, method, b===undefined?undefined:JSON.stringify(b));
const drainNow=async()=>{ db.prepare(`UPDATE leads_d1_outbox SET next_at='2000-01-01T00:00:00.000Z' WHERE status='pending'`).run(); return ldDrain(env, deps); };

beforeEach(async()=>{
  ldResetCaches(); ldTakeDirty();
  db=new DatabaseSync(':memory:'); env={DB:d1(db)}; nc=fakeNoco(); deps={leadsTable:T, rawFetch:nc.fetch};
  nc.rows.push(lead(1), lead(2), lead(3));
  await ldEnable(env, 7, 'boss'); assert.equal((await ldBackfillStep(env, deps, 7)).done, true);
  nc.calls.length=0;
});

const wait=ms=>new Promise(r=>setTimeout(r, ms));

test('no since → a cursor; then only what was written or removed after it', async()=>{
  await wait(1100);   // the cursor is 1 s back (overlap on purpose): let the backfill's writes age past it
  const {cursor}=await ldChanges(env, 7, '');
  assert.ok(cursor);
  let c=await ldChanges(env, 7, cursor);
  assert.deepEqual(c.changed, []); assert.deepEqual(c.removed, []);
  await send('PATCH', '', {Id:2, Stage:'contacted'});
  const made=await body(await send('POST', '', {ClientId:7, Name:'New', Phone:'971500000004'}));   // D1 gives the Id
  await ldRemoveLead(env, deps, 3);
  c=await ldChanges(env, 7, cursor);
  assert.deepEqual(c.changed.sort((a, b)=>a-b), [2, Number(made.Id)].sort((a, b)=>a-b));
  assert.deepEqual(c.removed, [3]);
  assert.equal((await ldChanges(env, 8, cursor)).changed.length, 0, 'other accounts see nothing of it');
  const next=await ldChanges(env, 7, c.cursor);
  assert.ok(next.cursor>=c.cursor);
});

test('too old a cursor or a bad one → the full list', async()=>{
  assert.equal((await ldChanges(env, 7, '2026-01-01T00:00:00Z')).full, true);
  assert.equal((await ldChanges(env, 7, 'nonsense')).full, true);
});

test('leads asked for by Id are looked up by the primary key (no scan of the account)', async()=>{
  const seen=[]; const prep=env.DB.prepare; env.DB.prepare=(sql)=>{ seen.push(sql); return prep(sql); };
  try{
    const d=await body(await send('GET', `?where=(ClientId,eq,7)~and(Id,in,1,3)&limit=2`));
    assert.deepEqual(d.list.map(x=>x.Id).sort(), [1, 3]);
    const one=await body(await send('GET', `?where=(ClientId,eq,7)~and(Id,eq,2)&limit=1`));
    assert.deepEqual(one.list.map(x=>x.Id), [2]);
    const sqls=seen.filter(s=>/FROM leads_d1 l WHERE/.test(s)).join('\n');
    assert.match(sqls, /l\.id IN \(\?,\?\)/); assert.match(sqls, /l\.id=\?/);
    assert.doesNotMatch(sqls, /CAST\(l\.id AS REAL\)/);
    const real=seen.find(s=>/l\.id IN \(\?,\?\)/.test(s) && /ORDER BY/.test(s));   // the statement D1 actually ran
    const plan=db.prepare('EXPLAIN QUERY PLAN '+real).all(7, '7', 1, 3, 2, 0).map(r=>r.detail).join(' ');
    assert.match(plan, /INTEGER PRIMARY KEY|USING PRIMARY KEY/);
  }finally{ env.DB.prepare=prep; }
});
