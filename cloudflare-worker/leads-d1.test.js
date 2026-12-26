// ⚡ Fast Leads (leads-d1.js): an opt-in D1 working copy of a client's leads in front of NocoDB.
// Clients who never switch it on must see no change at all; for those who do, reads and edits are
// answered from D1 with NocoDB's meaning, edits reach NocoDB through the outbox, NocoDB-side edits
// come back (webhook / reconcile) without overwriting a newer local edit, and the switch is one-way.
// D1 = node:sqlite; NocoDB = an in-memory fake.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { ldServe, ldAfter, ldDrain, ldRunCron, ldHandleHook, ldStatus, ldEnable, ldBackfillStep, ldIngest, ldParseWhere, ldResetCaches, ldTakeDirty } from './leads-d1.js';

function d1(db){
  const prep=sql=>{
    let args=[];
    const st={
      bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
      async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
      async all(){ return {results:db.prepare(sql).all(...args)}; },
      async first(){ return db.prepare(sql).get(...args)||null; },
    };
    return st;
  };
  return {prepare:prep, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.all()); return out; }};
}

const T='leads';
const COLS=[
  {title:'Id', uidt:'ID'}, {title:'ClientId', uidt:'Number'}, {title:'Name', uidt:'SingleLineText'}, {title:'Phone', uidt:'PhoneNumber'},
  {title:'ConversationID', uidt:'SingleLineText'}, {title:'Stage', uidt:'SingleLineText'}, {title:'Owner', uidt:'Email'},
  {title:'Notes', uidt:'LongText'}, {title:'Score', uidt:'Number'}, {title:'Hot', uidt:'Checkbox'},
  {title:'CreatedAt', uidt:'CreatedTime', system:true}, {title:'UpdatedAt', uidt:'LastModifiedTime', system:true},
  {title:'Total', uidt:'Formula'},
];

// Fake NocoDB: enough of v2 records for the sync paths (where ClientId/Id, sort Id / -UpdatedAt).
function fakeNoco(){
  const nc={rows:[], calls:[], patchStatus:200, nextId:1000};
  const ok=(d, s=200)=>new Response(JSON.stringify(d), {status:s});
  nc.fetch=async(env, path, {method='GET', body}={})=>{
    nc.calls.push({method, path, body});
    const u=new URL('https://nc.test/'+path);
    if(u.pathname.includes('/meta/tables/')) return ok({columns:COLS});
    const one=/\/records\/(\d+)$/.exec(u.pathname);
    if(one){
      const r=nc.rows.find(x=>x.Id===Number(one[1]));
      if(method==='DELETE'){ nc.rows=nc.rows.filter(x=>x!==r); return ok({Id:Number(one[1])}); }
      return r?ok({...r}):ok({msg:'not found'}, 404);
    }
    if(method==='PATCH'){
      if(nc.patchStatus!==200) return ok({msg:'nope'}, nc.patchStatus);
      const list=[].concat(body);
      if(list.some(x=>!nc.rows.find(r=>r.Id===x.Id))) return ok({msg:'missing'}, 404);
      for(const x of list) Object.assign(nc.rows.find(r=>r.Id===x.Id), x, {UpdatedAt:new Date().toISOString()});
      return ok(list.map(x=>({Id:x.Id})));
    }
    if(method==='POST'){
      const list=[].concat(body).map(x=>({...x, Id:nc.nextId++, Stage:x.Stage??'new', CreatedAt:'2026-11-23 10:00:00+00:00', UpdatedAt:'2026-11-23 10:00:00+00:00'}));
      nc.rows.push(...list);
      return ok(Array.isArray(body)?list.map(x=>({Id:x.Id})):{Id:list[0].Id});
    }
    const where=decodeURIComponent(u.searchParams.get('where')||'');
    let list=[...nc.rows];
    const cid=/\(ClientId,eq,(\d+)\)/.exec(where); if(cid) list=list.filter(x=>String(x.ClientId)===cid[1]);
    const gt=/\(Id,gt,(\d+)\)/.exec(where); if(gt) list=list.filter(x=>x.Id>Number(gt[1]));
    const sort=u.searchParams.get('sort');
    if(sort==='Id') list.sort((a, b)=>a.Id-b.Id);
    if(sort==='-UpdatedAt') list.sort((a, b)=>Date.parse(b.UpdatedAt)-Date.parse(a.UpdatedAt));
    const off=Number(u.searchParams.get('offset')||0), lim=Number(u.searchParams.get('limit')||25);
    return ok({list:list.slice(off, off+lim), pageInfo:{isLastPage:off+lim>=list.length}});
  };
  return nc;
}

const lead=(Id, o={})=>({Id, ClientId:7, Name:'Lead '+Id, Phone:'9198765'+String(Id).padStart(5, '0'), ConversationID:String(500+Id), Stage:'new', Owner:'anu@acme.com', Notes:'', Score:Id, Hot:false, CreatedAt:`2026-11-${String(10+(Id%10)).padStart(2, '0')} 09:00:00+00:00`, UpdatedAt:'2026-11-20 09:00:00+00:00', Total:1, ...o});

let db, env, nc, deps;
const json=async r=>JSON.parse(await r.text());
const get=p=>ldServe(env, deps, `api/v2/tables/${T}/records${p}`, 'GET');
async function enableReady(cid=7){ await ldEnable(env, cid, 'boss@acme.com'); const r=await ldBackfillStep(env, deps, cid); assert.equal(r.done, true); }

beforeEach(()=>{
  ldResetCaches(); ldTakeDirty();
  db=new DatabaseSync(':memory:');
  env={DB:d1(db), LEADS_D1_ONLY:'0'};   // the D1-first mode; D1-only is tested in leads-d1-only.test.js
  nc=fakeNoco();
  deps={leadsTable:T, rawFetch:nc.fetch};
});

describe('clients without Fast Leads — no change', ()=>{
  test('nothing is answered, mirrored or created; NocoDB gets every call as before', async()=>{
    nc.rows.push(lead(1));
    assert.equal(await get('?where=(ClientId,eq,7)'), null);
    assert.equal(await ldServe(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:1, Stage:'won'})), null);
    await ldAfter(env, deps, `api/v2/tables/${T}/records`, 'POST', JSON.stringify({ClientId:7, Name:'x'}), new Response(JSON.stringify({Id:9})));
    assert.deepEqual(await ldDrain(env, deps), {pushed:0});
    await ldRunCron(env, deps);
    assert.equal(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'leads_d1%'`).all().length, 0, 'no tables made');
    assert.equal(nc.calls.length, 0);
  });
  test('another client switching it on changes nothing for this one', async()=>{
    nc.rows.push(lead(1), lead(2, {ClientId:8}));
    await enableReady(8);
    assert.equal(await get('?where=(ClientId,eq,7)'), null);
    assert.equal(await ldServe(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:1, Stage:'won'})), null);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1 WHERE client_id=7`).get().n, 0);
  });
  test('without a D1 binding, or with the LEADS_D1_OFF kill switch, everything goes to NocoDB', async()=>{
    nc.rows.push(lead(1)); await enableReady();
    assert.equal(await ldServe({}, deps, `api/v2/tables/${T}/records?where=(ClientId,eq,7)`, 'GET'), null);
    assert.equal(await ldServe({...env, LEADS_D1_OFF:'1'}, deps, `api/v2/tables/${T}/records?where=(ClientId,eq,7)`, 'GET'), null);
  });
});

describe('switching on', ()=>{
  test('copied 100 at a time; reads stay on NocoDB until the copy is done; one-way and idempotent', async()=>{
    for(let i=1;i<=230;i++) nc.rows.push(lead(i));
    await ldEnable(env, 7, 'boss@acme.com');
    let st=await ldStatus(env, 7);
    assert.equal(st.enabled, true); assert.equal(st.ready, false); assert.equal(st.locked, true);
    await ldBackfillStep(env, deps, 7, {pages:1});
    assert.equal(await get('?where=(ClientId,eq,7)'), null, 'half copied → NocoDB');
    await ldBackfillStep(env, deps, 7);
    st=await ldStatus(env, 7);
    assert.equal(st.ready, true); assert.equal(st.leads, 230);
    await ldEnable(env, 7, 'someone@else.com');
    assert.equal((await ldStatus(env, 7)).enabled_by, 'boss@acme.com', 'enabling again changes nothing');
    const r=await get('?where=(ClientId,eq,7)&limit=5');
    assert.equal(r.headers.get('x-leads-store'), 'd1');
  });
});

describe('reads from D1, with NocoDB\'s meaning', ()=>{
  beforeEach(async()=>{
    nc.rows.push(lead(1), lead(2, {Stage:'won', Owner:'rahul@acme.com'}), lead(3, {Phone:'919999900000', Name:'Asha K'}), lead(4, {Owner:null, Score:40}), lead(5, {ClientId:8}));
    await enableReady(); await ldEnable(env, 8); await ldBackfillStep(env, deps, 8);
  });
  test('lead lookup by phone / conversation id (the incoming-message path)', async()=>{
    const r=await json(await get(`?where=(ClientId,eq,7)~and(Phone,eq,${encodeURIComponent('919999900000')})&limit=1`));
    assert.deepEqual(r.list.map(x=>x.Id), [3]);
    assert.equal(r.list[0].Name, 'Asha K');
    const c=await json(await get(`?where=${encodeURIComponent('(ClientId,eq,7)~and(ConversationID,eq,502)')}&limit=1&fields=Id,Name`));
    assert.deepEqual(c.list, [{Id:2, Name:'Lead 2'}]);
  });
  test('neq includes blanks, like wraps in %, blank, numeric compare, ~or groups, sort, paging', async()=>{
    const ids=async w=>(await json(await get(`?where=${encodeURIComponent(w)}&sort=Id&limit=50`))).list.map(x=>x.Id);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(Stage,neq,won)'), [1, 3, 4]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(Owner,neq,anu@acme.com)'), [2, 4], 'NULL owner counts as not-equal');
    assert.deepEqual(await ids('(ClientId,eq,7)~and(Owner,like,rahul)'), [2]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(Owner,blank)'), [4]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(Score,gte,3)'), [3, 4]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and((Stage,eq,won)~or(Owner,blank))'), [2, 4]);
    const p=await json(await get(`?where=(ClientId,eq,7)&sort=-Score&limit=2&offset=1`));
    assert.deepEqual(p.list.map(x=>x.Id), [3, 2]);
    assert.deepEqual(p.pageInfo, {totalRows:4, page:1, pageSize:2, isFirstPage:false, isLastPage:false});
    assert.deepEqual(await json(await ldServe(env, deps, `api/v2/tables/${T}/records/count?where=(ClientId,eq,7)~and(Stage,eq,new)`, 'GET')), {count:3});
  });
  test('one record by id, and only for a client that has it on', async()=>{
    assert.equal((await json(await get('/3'))).Name, 'Asha K');
    assert.deepEqual(await json(await get('/3?fields=Id,Stage')), {Id:3, Stage:'new'});
    assert.equal(await get('/999'), null, 'not held → NocoDB');
  });
  test('anything D1 can\'t answer exactly is left to NocoDB', async()=>{
    for(const q of [
      '?where=(Stage,eq,new)',                                   // not scoped to one client
      '?where=(ClientId,eq,9)',                                  // a client without Fast Leads
      '?where=(ClientId,eq,7)~and(Nope,eq,1)',                   // unknown field — NocoDB errors
      '?where=(ClientId,eq,7)~and(Total,eq,1)',                  // computed by NocoDB
      '?where=(ClientId,eq,7)~and(CreatedAt,gte,exactDate,2026-11-01)', // date filters
      '?where=(ClientId,eq,7)~and(Hot,eq,true)',                 // checkbox
      '?where=(ClientId,eq,7)~and(Stage,eq,new)~or(Stage,eq,won)', // mixed and/or
      '?where=(ClientId,eq,7)~and~not(Stage,eq,won)',
      '?where=(ClientId,eq,7)~and(Stage,eq,)',
      '?where=(ClientId,eq,7)&page=2',
      '?where=(ClientId,eq,7)&sort=Total',
    ]) assert.equal(await get(q), null, q);
    // A field list naming a column the table lacks is answered without it (not left to NocoDB).
    assert.deepEqual(Object.keys((await json(await get('?where=(ClientId,eq,7)&fields=Id,Nope&limit=1'))).list[0]), ['Id']);
  });
  test('date compares (NocoDB and ISO formats) and in-lists are answered from D1', async()=>{
    const ids=async w=>{ const r=await get(`?where=${encodeURIComponent(w)}&sort=Id&limit=50`); assert.ok(r, w); return (await json(r)).list.map(x=>x.Id); };
    assert.deepEqual(await ids('(ClientId,eq,7)~and(CreatedAt,gte,2026-11-13 00:00:00)'), [3, 4]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(CreatedAt,gt,2026-11-12T12:00:00Z)'), [3, 4]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(CreatedAt,lt,2026-11-12)'), [1]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(CreatedAt,lte,2026-11-12 09:00:00+00:00)'), [1, 2]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(Id,in,2,4,99)'), [2, 4]);
    assert.deepEqual(await ids('(ClientId,eq,7)~and(Stage,in,won)'), [2]);
    assert.equal(await get(`?where=${encodeURIComponent('(ClientId,eq,7)~and(CreatedAt,eq,2026-11-12)')}`), null, 'date eq → NocoDB');
    assert.equal(await get(`?where=${encodeURIComponent('(ClientId,eq,7)~and(CreatedAt,gt,yesterday)')}`), null, 'not a date → NocoDB');
  });
  test('a field NocoDB added later is found by re-reading the column list', async()=>{
    assert.ok(await get('?where=(ClientId,eq,7)&limit=1'), 'columns loaded');
    COLS.push({title:'OptOut', uidt:'SingleLineText'});
    try{
      const r=await get(`?where=${encodeURIComponent('(ClientId,eq,7)~and(OptOut,blank)')}&limit=50`);
      assert.ok(r, 'answered from D1 after the re-read');
      assert.equal((await json(r)).list.length, 4);
    } finally { COLS.pop(); }
  });
  test('where parser', ()=>{
    assert.deepEqual(ldParseWhere('(A,eq,1)~and((B,like,x,y)~or(C,blank))'), {t:'and', items:[{t:'leaf', f:'A', op:'eq', v:'1'}, {t:'or', items:[{t:'leaf', f:'B', op:'like', v:'x,y'}, {t:'leaf', f:'C', op:'blank', v:undefined}]}]});
  });
});

describe('edits: D1 first, NocoDB through the outbox', ()=>{
  beforeEach(async()=>{ nc.rows.push(lead(1), lead(2)); await enableReady(); nc.calls.length=0; });
  const patch=b=>ldServe(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify(b));
  test('answered at once in NocoDB\'s shape, visible to the next read, then pushed merged and in order', async()=>{
    assert.deepEqual(await json(await patch({Id:1, Stage:'contacted'})), {Id:1});
    assert.deepEqual(await json(await patch([{Id:1, Stage:'won', Owner:'rahul@acme.com'}, {Id:2, Name:'Asha'}])), [{Id:1}, {Id:2}]);
    assert.equal(nc.calls.filter(c=>!c.path.includes('/meta/')).length, 0, 'no NocoDB lead call on the user path');
    assert.equal(ldTakeDirty(), true);
    assert.deepEqual((await json(await get('?where=(ClientId,eq,7)~and(Stage,eq,won)'))).list.map(x=>x.Owner), ['rahul@acme.com']);
    const r=await ldDrain(env, deps);
    assert.equal(r.pushed, 2);
    const pushes=nc.calls.filter(c=>c.method==='PATCH');
    assert.equal(pushes.length, 1);
    assert.deepEqual(pushes[0].body, [{Id:1, Stage:'won', Owner:'rahul@acme.com'}, {Id:2, Name:'Asha'}]);
    assert.equal(nc.rows[0].Stage, 'won');
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1_outbox`).get().n, 0);
  });
  test('NocoDB down → kept and retried later; later edits of that lead wait behind it', async()=>{
    await patch({Id:1, Stage:'contacted'});
    nc.patchStatus=503;
    await ldDrain(env, deps);
    const row=db.prepare(`SELECT status, tries, last_error FROM leads_d1_outbox`).get();
    assert.deepEqual({...row}, {status:'pending', tries:1, last_error:'NocoDB 503'});
    await patch({Id:1, Stage:'won'});
    nc.patchStatus=200;
    await ldDrain(env, deps);
    assert.equal(nc.rows[0].Stage, 'new', 'the newer edit did not jump the queue');
    db.prepare(`UPDATE leads_d1_outbox SET next_at='2000-01-01T00:00:00.000Z'`).run();
    await ldDrain(env, deps);
    assert.equal(nc.rows[0].Stage, 'won');
  });
  test('an edit NocoDB refuses for good is marked failed and the lead goes back to NocoDB\'s value', async()=>{
    await patch({Id:1, Stage:'bogus'});
    nc.patchStatus=422;
    const r=await ldDrain(env, deps);
    assert.equal(r.failed, 1);
    assert.equal(db.prepare(`SELECT status FROM leads_d1_outbox`).get().status, 'failed');
    assert.equal((await json(await get('/1'))).Stage, 'new');
    assert.equal((await ldStatus(env, 7)).sync.failed, 1);
  });
  test('a lead deleted in NocoDB meanwhile is dropped from D1', async()=>{
    await patch({Id:2, Stage:'won'});
    nc.rows=nc.rows.filter(x=>x.Id!==2);
    await ldDrain(env, deps);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1 WHERE id=2`).get().n, 0);
  });
  test('the Edit Lead form\'s own ClientId is accepted (not sent on); another account\'s is NocoDB\'s call', async()=>{
    assert.deepEqual(await json(await patch({Id:1, ClientId:'7', Stage:'won', Name:'Asha'})), {Id:1});
    assert.equal((await json(await get('/1'))).Stage, 'won');
    await ldDrain(env, deps);
    const push=nc.calls.find(c=>c.method==='PATCH');
    assert.deepEqual(push.body, [{Id:1, Stage:'won', Name:'Asha'}]);
    assert.equal(await patch({Id:1, ClientId:'8', Stage:'won'}), null);
  });
  test('NocoDB down: a field its table lacks is left out and the rest saves (up: still NocoDB\'s call)', async()=>{
    assert.equal(await patch({Id:1, Stage:'won', CompanyDomain:'acme.com'}), null);
    const down={...deps, ncDown:()=>true};
    const r=await ldServe(env, down, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:1, ClientId:7, Stage:'won', CompanyDomain:'acme.com'}));
    assert.deepEqual(await json(r), {Id:1});
    const got=await json(await get('/1'));
    assert.equal(got.Stage, 'won');
    assert.equal('CompanyDomain' in got, false);
    // Computed fields are never written in D1, down or not.
    assert.equal(await ldServe(env, down, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:1, Total:3})), null);
  });
  test('writes NocoDB must judge (unknown / computed / system fields, leads not held) go to NocoDB', async()=>{
    assert.equal(await patch({Id:1, Brand:'x'}), null);
    assert.equal(await patch({Id:1, Total:3}), null);
    assert.equal(await patch({Id:1, UpdatedAt:'x'}), null);
    assert.equal(await patch({Id:1, ClientId:8}), null);
    assert.equal(await patch({Id:77, Stage:'won'}), null);
    assert.equal(await patch([{Id:1, Stage:'won'}, {Id:77, Stage:'won'}]), null);
  });
  test('passthrough PATCH / DELETE are mirrored into D1', async()=>{
    const ok=new Response('{}');
    await ldAfter(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify([{Id:1, Name:'Renamed'}]), ok);
    assert.equal((await json(await get('/1'))).Name, 'Renamed');
    await ldAfter(env, deps, `api/v2/tables/${T}/records`, 'DELETE', JSON.stringify([{Id:2}]), ok);
    assert.equal(await get('/2'), null);
  });
});

describe('new leads', ()=>{
  test('created in NocoDB (it owns the Id), in D1 at once, then refreshed with NocoDB\'s defaults', async()=>{
    await enableReady();
    const body=JSON.stringify({ClientId:7, Name:'New one', Phone:'911111111111'});
    const r=await nc.fetch(env, `api/v2/tables/${T}/records`, {method:'POST', body:JSON.parse(body)});
    await ldAfter(env, deps, `api/v2/tables/${T}/records`, 'POST', body, r);
    const found=await json(await get(`?where=(ClientId,eq,7)~and(Phone,eq,911111111111)`));
    assert.equal(found.list[0].Id, 1000);
    assert.equal(db.prepare(`SELECT op FROM leads_d1_outbox`).get().op, 'refresh');
    await ldDrain(env, deps);
    assert.equal((await json(await get('/1000'))).CreatedAt, '2026-11-23 10:00:00+00:00');
  });
});

describe('NocoDB → D1', ()=>{
  beforeEach(async()=>{ nc.rows.push(lead(1), lead(2)); await enableReady(); });
  test('a NocoDB copy never overwrites a field with an unsent local edit; other fields update', async()=>{
    await ldServe(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:1, Stage:'won'}));
    await ldIngest(env, [{...lead(1), Stage:'lost', Name:'From NocoDB'}]);
    const o=await json(await get('/1'));
    assert.equal(o.Stage, 'won'); assert.equal(o.Name, 'From NocoDB');
  });
  test('reconcile picks up leads changed in NocoDB since the last pass', async()=>{
    db.prepare(`UPDATE leads_d1_clients SET reconcile_cursor='2026-11-21T00:00:00.000Z'`).run();
    Object.assign(nc.rows[1], {Stage:'won', UpdatedAt:'2026-11-22 08:00:00+00:00'});
    await ldRunCron(env, deps);
    assert.equal((await json(await get('/2'))).Stage, 'won');
    assert.equal(db.prepare(`SELECT reconcile_cursor FROM leads_d1_clients`).get().reconcile_cursor, '2026-11-22T08:00:00.000Z');
  });
  test('webhook: secret required; update → refreshed from NocoDB; delete → removed', async()=>{
    const hook=(body, secret)=>ldHandleHook(new Request('https://w.test/leads-d1/nocodb-hook', {method:'POST', headers:secret?{'x-leads-d1-secret':secret}:{}, body:JSON.stringify(body)}), env, deps, null);
    assert.equal((await hook({})).status, 503, 'off until the secret is set');
    env.LEADS_D1_HOOK_SECRET='s3cret';
    assert.equal((await hook({}, 'nope')).status, 403);
    nc.rows[0].Name='Edited in NocoDB';
    const r=await json(await hook({type:'records.after.update', data:{table_id:T, rows:[{Id:1, ClientId:7}]}}, 's3cret'));
    assert.equal(r.queued, 1);
    assert.equal((await json(await get('/1'))).Name, 'Edited in NocoDB');
    await ldServe(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:1, Stage:'won'}));
    await ldDrain(env, deps);
    assert.equal((await json(await hook({type:'records.after.update', data:{table_id:T, rows:[{Id:1}]}}, 's3cret'))).queued, 0, 'the echo of our own push is skipped');
    assert.equal((await json(await hook({type:'records.after.update', data:{table_id:'other', rows:[{Id:1}]}}, 's3cret'))).ignored, 'other table');
    await hook({type:'records.after.delete', data:{table_id:T, rows:[{Id:2}]}}, 's3cret');
    assert.equal(await get('/2'), null);
  });
});

describe('large values', ()=>{
  test('kept out of the filtered row, returned whole, and a filter on them goes to NocoDB', async()=>{
    const notes='x'.repeat(5000);
    nc.rows.push(lead(1, {Notes:notes}));
    await enableReady();
    assert.equal(db.prepare(`SELECT has_big FROM leads_d1 WHERE id=1`).get().has_big, 1);
    assert.equal((await json(await get('/1'))).Notes, notes);
    assert.equal(await get('?where=(ClientId,eq,7)~and(Notes,like,x)'), null);
    await ldServe(env, deps, `api/v2/tables/${T}/records`, 'PATCH', JSON.stringify({Id:1, Notes:'short now'}));
    assert.equal((await json(await get('/1'))).Notes, 'short now');
  });
});

// ── Settings → Integrations, through worker.fetch ───────────────────────────────────────────────
const SECRET='ld-secret';
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}
describe('Integrations → ⚡ Fast Leads routes', ()=>{
  const realFetch=globalThis.fetch;
  let wenv, bg=[];
  beforeEach(()=>{
    wenv={SESSION_SIGNING_KEY:SECRET, NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', DB:env.DB};
    globalThis.fetch=async(url)=>{
      const u=new URL(String(url));
      if(/\/records\/7$/.test(u.pathname)) return new Response(JSON.stringify({Id:7, authentik_email:'boss@acme.com', team_permissions:JSON.stringify({'tele@acme.com':{role:'telecaller'}})}));
      return new Response(JSON.stringify({list:[], pageInfo:{isLastPage:true}}));
    };
  });
  afterEach(()=>{ globalThis.fetch=realFetch; });
  const call=async(path, method, as, body)=>{
    const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{Authorization:'Bearer '+await session(7, as), 'Content-Type':'application/json'}, body:body?JSON.stringify(body):undefined}), wenv, {waitUntil(p){ bg.push(p); }});
    return {status:r.status, data:await r.json().catch(()=>({}))};
  };
  test('off by default; only owner/admin, only with confirm; then locked on with no way back', async()=>{
    assert.deepEqual((await call('/leads-d1/status', 'GET', 'tele@acme.com')).data, {available:true, enabled:false});
    assert.equal((await call('/leads-d1/enable', 'POST', 'tele@acme.com', {confirm:true})).status, 403);
    assert.equal((await call('/leads-d1/enable', 'POST', 'boss@acme.com', {})).status, 400);
    const on=await call('/leads-d1/enable', 'POST', 'boss@acme.com', {confirm:true});
    assert.equal(on.status, 200); assert.equal(on.data.enabled, true); assert.equal(on.data.locked, true);
    for(const p of ['/leads-d1/disable', '/leads-d1/status']) assert.notEqual((await call(p, 'POST', 'boss@acme.com', {enabled:false})).status, 200, p);
    assert.equal((await call('/leads-d1/status', 'GET', 'boss@acme.com')).data.enabled, true);
  });
  test('dashboard Leads tab: read from D1 once copied; an edit saved without waiting on NocoDB', async()=>{
    const seen=[];
    const base=globalThis.fetch;
    globalThis.fetch=async(url, init={})=>{
      const u=new URL(String(url));
      if(u.pathname.includes('/tables/mvg6rcw0ia5qqrx/')) seen.push(`${init.method||'GET'} ${u.pathname}${u.search}`);
      if(u.pathname.includes('/meta/tables/')) return new Response(JSON.stringify({columns:COLS}));
      if(u.pathname.endsWith('/tables/mvg6rcw0ia5qqrx/records') && (init.method||'GET')==='GET') return new Response(JSON.stringify({list:[lead(1), lead(2)].map(x=>({...x, ClientId:7})), pageInfo:{isLastPage:true}}));
      return base(url, init);
    };
    await call('/leads-d1/enable', 'POST', 'boss@acme.com', {confirm:true});
    seen.length=0;
    const r=await call(`/nocodb/api/v2/tables/mvg6rcw0ia5qqrx/records?where=${encodeURIComponent('(ClientId,eq,7)')}&sort=-Id&limit=25`, 'GET', 'boss@acme.com');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.list.map(x=>x.Id), [2, 1]);
    assert.deepEqual(seen.filter(x=>!x.includes('/meta/')), [], 'the read never reached NocoDB');
    bg=[];
    const e=await call('/nocodb/api/v2/tables/mvg6rcw0ia5qqrx/records', 'PATCH', 'boss@acme.com', {Id:2, Name:'Renamed'});
    assert.equal(e.status, 200);
    assert.equal(bg.length, 1, 'the push to NocoDB is handed to waitUntil, after the response');
    await Promise.all(bg);
    assert.deepEqual(seen.filter(x=>x.startsWith('PATCH')), ['PATCH /api/v2/tables/mvg6rcw0ia5qqrx/records']);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1_outbox`).get().n, 0);
  });
});

describe('Fast Leads for every account (staged rollout)', ()=>{
  test('enables at most 5 copying at a time, skips accounts already on, honours LEADS_D1_AUTO=0', async()=>{
    const { ldAutoEnableStep, ldEnable }=await import('./leads-d1.js');
    const { DatabaseSync }=await import('node:sqlite');
    class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
      bind(...a){return new St(this.db,this.sql,a);}
      async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
      async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
      async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
    const db=new DatabaseSync(':memory:');
    const e={DB:{prepare:s=>new St(db,s), batch:async s=>Promise.all(s.map(x=>x.run()))}};
    await ldEnable(e, 2, 'owner');
    let r=await ldAutoEnableStep(e, [1,2,3,4,5,6,7,8], {maxCopying:5});
    assert.deepEqual(r.enabled, [1,3,4,5], 'account 2 already copying → room for 4');
    r=await ldAutoEnableStep(e, [1,2,3,4,5,6,7,8], {maxCopying:5});
    assert.deepEqual(r.enabled, [], 'full until a copy finishes');
    db.prepare(`UPDATE leads_d1_clients SET backfill_done_at='2026-12-07' WHERE client_id IN (1,2)`).run();
    r=await ldAutoEnableStep(e, [1,2,3,4,5,6,7,8], {maxCopying:5});
    assert.deepEqual(r.enabled, [6,7]);
    assert.deepEqual((await ldAutoEnableStep({...e, LEADS_D1_AUTO:'0'}, [8])).enabled, []);
  });
});
