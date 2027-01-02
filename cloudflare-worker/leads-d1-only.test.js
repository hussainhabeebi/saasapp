// Phase 4C — leads D1 only (the default). Every save of a lead of an account on Fast Leads stays in
// D1 and NocoDB gets a copy in the background, so NocoDB can't fail a save any more: an edit with a
// field NocoDB lacks (the Chats handover's HandoverAt / SlaAlerted → "Could not update handover:
// HTTP 400"), an edit NocoDB refuses, a delete, a new lead through the passthrough.
// D1 = node:sqlite; NocoDB = an in-memory fake.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ldServe, ldDrain, ldEnable, ldBackfillStep, ldResetCaches, ldTakeDirty, ldMode, ldSetMode, ldRemoveLead, ldOverview } from './leads-d1.js';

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

test('D1 only is on by default, can be switched off and on, and wrangler.toml wins', async()=>{
  assert.equal(await ldMode(env), 'on');
  assert.equal(await ldSetMode(env, false), 'off');
  assert.equal(await ldSetMode(env, true), 'on');
  assert.equal(await ldMode({...env, LEADS_D1_ONLY:'1'}), 'strict');
  assert.equal(await ldMode({...env, LEADS_D1_ONLY:'0'}), 'off');
  const o=await ldOverview(env, [7]);
  assert.equal(o.d1_only, true); assert.equal(o.d1_mode, 'on');
});

test('the Chats handover: fields NocoDB lacks are saved in D1, NocoDB gets only what it has', async()=>{
  const r=await send('PATCH', '', {Id:1, Handover:'Yes', HandoverBy:'safana@x.com', HandoverAt:'2026-12-14T08:35:00Z', SlaAlerted:'Yes'});
  assert.ok(r, 'answered by D1, not handed to NocoDB');
  assert.deepEqual(await body(r), {Id:1});
  const got=await body(await send('GET', '/1'));
  assert.equal(got.Handover, 'Yes'); assert.equal(got.HandoverAt, '2026-12-14T08:35:00Z'); assert.equal(got.SlaAlerted, 'Yes');
  assert.equal(nc.calls.filter(c=>c.method==='PATCH').length, 0, 'NocoDB not asked first');
  await drainNow();
  const push=nc.calls.find(c=>c.method==='PATCH');
  assert.deepEqual(push.body, [{Handover:'Yes', HandoverBy:'safana@x.com', Id:1}], 'only NocoDB\'s own columns');
  assert.equal(nc.rows[0].Handover, 'Yes');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1_outbox`).get().n, 0);
});

test('NocoDB refusing the copy never undoes the edit in D1', async()=>{
  await send('PATCH', '', {Id:2, Stage:'won'});
  nc.patchStatus=422;
  await drainNow();
  assert.equal((await body(await send('GET', '/2'))).Stage, 'won', 'D1 keeps the edit');
  assert.equal(db.prepare(`SELECT status FROM leads_d1_outbox`).get().status, 'failed', 'listed as a failed copy');
});

test('a delete: gone from D1 at once, NocoDB\'s copy deleted in the background', async()=>{
  const r=await send('DELETE', '/3');
  assert.deepEqual(await body(r), {Id:3});
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1 WHERE id=3`).get().n, 0);
  assert.ok(nc.rows.some(x=>x.Id===3), 'NocoDB not asked first');
  await drainNow();
  assert.equal(nc.rows.some(x=>x.Id===3), false);
  // Merging duplicates (lead-merge.js) removes the same way.
  await ldRemoveLead(env, deps, 2);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1 WHERE id=2`).get().n, 0);
  await drainNow();
  assert.equal(nc.rows.some(x=>x.Id===2), false);
});

test('a new lead through the passthrough is made in D1 and copied to NocoDB with the same Id', async()=>{
  const r=await send('POST', '', {ClientId:7, Name:'New one', Phone:'971500000001'});
  const {Id}=await body(r);
  assert.ok(Id>=10000000, 'a D1 Id');
  assert.equal((await body(await send('GET', '/'+Id))).Name, 'New one');
  await drainNow();
  assert.ok(nc.rows.some(x=>x.Id===Id && x.Name==='New one'));
});

test('an account not on Fast Leads yet, and D1 only switched off: as before (NocoDB decides)', async()=>{
  assert.equal(await send('POST', '', {ClientId:99, Name:'x'}), null);
  assert.equal(await send('PATCH', '', {Id:77, Stage:'won'}), null);
  await ldSetMode(env, false);
  assert.equal(await send('PATCH', '', {Id:1, HandoverAt:'x'}), null, 'off: a field NocoDB lacks is NocoDB\'s call again');
  assert.equal(await send('DELETE', '/1'), null);
});

test('a copy refused earlier for a column NocoDB lacks is sent again, without that field', async()=>{
  const {ldReviveFailed}=await import('./leads-d1.js');
  const now=new Date().toISOString();
  db.prepare(`INSERT INTO leads_d1_outbox (lead_id, client_id, op, fields_json, status, next_at, created_at, last_error) VALUES (1, 7, 'patch', ?, 'failed', ?, ?, ?)`)
    .run(JSON.stringify({Stage:'won', HandoverAt:'x'}), now, now, "NocoDB 400: {\"msg\":\"Field 'HandoverAt' not found\"}");
  assert.equal(await ldReviveFailed(env), 1);
  await drainNow();
  assert.equal(nc.rows[0].Stage, 'won');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1_outbox`).get().n, 0);
});

test('the copy queue picks due changes cheaply and keeps each lead\'s changes in order', async()=>{
  const { ldPickDue }=await import('./leads-d1.js');
  db.prepare(`DELETE FROM leads_d1_outbox`).run();
  const past='2000-01-01T00:00:00.000Z', future='2999-01-01T00:00:00.000Z', now=new Date().toISOString();
  const add=(lead, next, claimed=null)=>db.prepare(`INSERT INTO leads_d1_outbox (lead_id, client_id, op, fields_json, next_at, created_at, claimed_until) VALUES (?,7,'patch','{}',?,?,?)`).run(lead, next, now, claimed).lastInsertRowid;
  const a1=add(1, past), a2=add(1, past);                   // lead 1: both due
  const b1=add(2, future), b2=add(2, past);                  // lead 2: first waits (retry later) → second must wait too
  const c1=add(3, past, future), c2=add(3, past);            // lead 3: first is being sent elsewhere → second waits
  for(let i=0;i<300;i++) add(1000+i, future);                // a big backlog that isn't due yet
  const ids=await ldPickDue(env, now);
  assert.deepEqual(ids, [Number(a1), Number(a2)]);
  assert.ok(!ids.includes(Number(b2)) && !ids.includes(Number(c2)));
});

test('NocoDB marked down: the drain doesn\'t read the queue at all', async()=>{
  let reads=0;
  const spy={...env, DB:{prepare:(sql)=>{ if(/leads_d1_outbox/.test(sql)) reads++; return env.DB.prepare(sql); }, batch:(s)=>env.DB.batch(s)}};
  await send('PATCH', '', {Id:1, Stage:'won'});
  const before=reads;
  const r=await ldDrain(spy, {...deps, ncDown:()=>true});
  assert.equal(r.skipped, 'nocodb down');
  assert.ok(reads-before<=1, 'at most the cheap "anything queued?" check');
});

test('the dashboard\'s list sorted by Date uses the indexed lead_date column, pages through every lead once', async()=>{
  // 2,350 leads with dates (and 5 without), on top of the 3 from beforeEach.
  const { ldIngest }=await import('./leads-d1.js');
  const rows=[];
  for(let i=0;i<2355;i++) rows.push({Id:5000+i, ClientId:7, Name:'L'+i, Phone:'9715'+String(i).padStart(8, '0'), Stage:'new',
    ...(i<2350?{Date:`2026-${String(1+(i%12)).padStart(2, '0')}-${String(1+(i%28)).padStart(2, '0')}`}:{}), CreatedAt:'2026-11-10', UpdatedAt:'2026-11-10'});
  for(let i=0;i<rows.length;i+=200) await ldIngest(env, rows.slice(i, i+200));
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1 WHERE lead_date IS NOT NULL`).get().n, 2350, 'lead_date written on ingest');
  // Page like the dashboard: 100, then 1,000 at a time.
  const seen=[]; let offset=0, lim=100, pages=0;
  for(;;){
    const r=await (await send('GET', `?where=(ClientId,eq,7)&sort=-Date&limit=${lim}&offset=${offset}`)).json();
    seen.push(...r.list.map(x=>x.Id)); offset+=r.list.length; pages++; lim=1000;
    if(!r.list.length || r.pageInfo.isLastPage) break;
  }
  assert.equal(seen.length, 2358, 'every lead'); assert.equal(new Set(seen).size, 2358, 'each once');
  const dates=seen.map(id=>rows.find(r=>r.Id===id)?.Date).filter(Boolean);
  assert.deepEqual(dates, dates.slice().sort().reverse(), 'newest Date first');
  assert.ok(pages<=5);
  // A Date edit keeps the column in step.
  await send('PATCH', '', {Id:5000, Date:'2030-01-01'});
  assert.equal(db.prepare(`SELECT lead_date FROM leads_d1 WHERE id=5000`).get().lead_date, '2030-01-01');
  const top=await (await send('GET', `?where=(ClientId,eq,7)&sort=-Date&limit=1`)).json();
  assert.equal(top.list[0].Id, 5000);
});

test('leads already in D1 get lead_date filled once (then the flag is set)', async()=>{
  const { ldEnsure }=await import('./leads-d1.js');
  db.prepare(`UPDATE leads_d1 SET lead_date=NULL, data_json=json_set(data_json, '$.Date', '2026-05-05') WHERE id=1`).run();
  db.prepare(`DELETE FROM leads_d1_seq WHERE k='lead_date_v1'`).run();
  ldResetCaches();
  await ldEnsure(env);
  assert.equal(db.prepare(`SELECT lead_date FROM leads_d1 WHERE id=1`).get().lead_date, '2026-05-05');
  assert.equal(db.prepare(`SELECT v FROM leads_d1_seq WHERE k='lead_date_v1'`).get().v, 1);
});

test('a field list naming columns the leads table lacks is answered by D1 without them — never handed to NocoDB', async()=>{
  const r=await send('GET', `?where=(ClientId,eq,7)&limit=10&fields=Id,Name,ConversationId,Destination`);
  assert.ok(r, 'answered by D1');
  const d=await body(r);
  assert.equal(d.list.length, 3);
  assert.deepEqual(Object.keys(d.list[0]).sort(), ['Id', 'Name']);
  assert.equal(nc.calls.filter(c=>c.path.includes('/records')).length, 0);
});

test('a column added while NocoDB could not take it (waiting to be sent) is kept on a lead save', async()=>{
  db.exec(`CREATE TABLE IF NOT EXISTS nc_pending_columns (id INTEGER PRIMARY KEY AUTOINCREMENT, table_id TEXT NOT NULL, title TEXT NOT NULL, body_json TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT, tries INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', UNIQUE(table_id, title))`);
  db.prepare(`INSERT INTO nc_pending_columns (table_id, title, body_json, created_at) VALUES (?,?,?,?)`).run(T, 'VisaType', JSON.stringify({title:'VisaType', uidt:'SingleLineText'}), new Date().toISOString());
  ldResetCaches();
  const r=await send('PATCH', '', {Id:1, VisaType:'Tourist 30 days'});
  assert.ok(r, 'answered by D1');
  const got=await body(await send('GET', '/1'));
  assert.equal(got.VisaType, 'Tourist 30 days');
});

test('a date cleared with a blank reaches NocoDB as empty (null) — Postgres refuses a blank date', async()=>{
  await send('PATCH', '', {Id:2, Date:'', Name:'Renamed'});
  await drainNow();
  const p=nc.calls.find(c=>c.method==='PATCH');
  assert.ok(p, 'copied to NocoDB');
  const row=[].concat(p.body)[0];
  assert.equal(row.Date, null);
  assert.equal(row.Name, 'Renamed', 'other blanks/text untouched');
});
