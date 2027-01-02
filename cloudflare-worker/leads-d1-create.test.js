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

test('NocoDB already has a lead for that phone: no second lead there; linked to it, and an alert to merge when D1 holds both', async ()=>{
  nc.rows.set(42, {Id:42, ClientId:'5', Phone:'919800000001'});
  await ldEnsure(env);
  db.prepare(`INSERT INTO leads_d1_clients (client_id, enabled_at, backfill_done_at) VALUES (5, 'now', 'now')`).run();
  ldResetCaches();
  await ldIngest(env, [{Id:42, ClientId:5, Phone:'919800000001'}]);   // D1 holds the older lead too
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001'});
  await ldDrain(env, deps());
  assert.equal(nc.calls.filter(c=>c.method==='POST').length, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM leads_d1_outbox WHERE lead_id=?`).get(a.Id).n, 0, 'linked, not failed');
  assert.equal(db.prepare(`SELECT nc_id FROM leads_d1 WHERE id=?`).get(a.Id).nc_id, 42);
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

// ── D1 only for copied accounts; dashboard creates; what D1 can't answer yet ─────────────────────
import worker from './worker.js';
import { ldEnsure, ldIngest, ldOverview } from './leads-d1.js';
async function enableReady(cid){
  await ldEnsure(env);
  db.prepare(`INSERT INTO leads_d1_clients (client_id, enabled_at, backfill_done_at) VALUES (?,?,?)`).run(cid, 'now', 'now');
}
const cols=[{title:'Id', uidt:'ID'},{title:'ClientId', uidt:'SingleLineText'},{title:'Phone', uidt:'SingleLineText'},{title:'Name', uidt:'SingleLineText'},{title:'Stage', uidt:'SingleLineText'},{title:'Hot', uidt:'Checkbox'}];
const metaDeps=()=>({leadsTable:T, rawFetch:async (_e, path)=>path.includes('/meta/')?Response.json({columns:cols}):new Response('{}', {status:503})});

test('a read of a copied account D1 can\'t answer is recorded; with LEADS_D1_ONLY=1 it never goes to NocoDB', async ()=>{
  await enableReady(5);
  await ldIngest(env, [{Id:1, ClientId:'5', Phone:'1', Name:'A', Hot:true}]);
  const path=`api/v2/tables/${T}/records?where=(ClientId,eq,5)~and(Hot,eq,true)`;
  assert.equal(await ldServe(env, metaDeps(), path, 'GET'), null, 'NocoDB answers it, as before');
  const miss=db.prepare(`SELECT reason, n FROM leads_d1_misses`).all();
  assert.equal(miss.length, 1); assert.match(miss[0].reason, /checkbox/);
  ldResetCaches();
  const r=await ldServe({...env, LEADS_D1_ONLY:'1'}, metaDeps(), path, 'GET');
  assert.equal(r.status, 501);
  const ov=await ldOverview(env, [5, 6]);
  assert.equal(ov.copied, 1); assert.equal(ov.not_started, 1); assert.equal(ov.misses[0].n, 2);
});

test('Add lead / import from the dashboard creates the leads in D1 (own account only)', async ()=>{
  const LEADS='mvg6rcw0ia5qqrx', CLIENTS='mxl33bg4wi70fqj';
  const secret='s';
  const body=btoa(JSON.stringify({cid:'5', email:'owner@a.test', exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  const session=`${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
  const wenv={...env, SESSION_SIGNING_KEY:secret, ALLOWED_ORIGINS:'https://app.test'};
  const real=globalThis.fetch; let ncPosts=0;
  globalThis.fetch=async (u, o={})=>{ const s=String(u);
    if(s.includes(`/tables/${CLIENTS}/records/5`)) return Response.json({Id:5, client_name:'A', authentik_email:'owner@a.test', active:'Yes'});
    if(String(o.method||'GET')==='POST' && s.includes(`/tables/${LEADS}/records`)) ncPosts++;
    return Response.json({list:[]}); };
  try{
    const call=b=>worker.fetch(new Request(`https://w.test/nocodb/api/v2/tables/${LEADS}/records`, {method:'POST', headers:{Authorization:`Bearer ${session}`, 'Content-Type':'application/json', Origin:'https://app.test'}, body:JSON.stringify(b)}), wenv, {waitUntil(){}});
    const one=await call({Name:'Walk-in', Phone:'919800000077'});
    assert.equal(one.status, 200, await one.clone().text());
    assert.ok((await one.json()).Id>=LD_ID_BASE);
    const many=await call([{Name:'X', Phone:'919800000078'}, {Name:'Y', Phone:'919800000079'}]);
    const ids=await many.json();
    assert.equal(ids.length, 2); assert.ok(ids.every(x=>x.Id>=LD_ID_BASE));
    assert.equal(ncPosts, 0, 'no lead created in NocoDB');
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1 WHERE origin='d1' AND client_id=5`).get().n, 3);
    const bad=await call({Name:'Z', Phone:'919800000080', ClientId:'6'});
    assert.equal(bad.status, 403);
  }finally{ globalThis.fetch=real; }
});

// ── Chats name / Leads list / recovery with D1 leads (Cloudnine "Unknown" chat, 2026-12-08) ─────
import { ldGetMany, ldUnsentFor } from './leads-d1.js';
test('a D1 lead is found by Id for its Chats row (name, phone), and only for its own account', async ()=>{
  const a=await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Asha'});
  const got=await ldGetMany(env, 5, [a.Id, 999]);
  assert.equal(got.length, 1); assert.equal(got[0].Name, 'Asha'); assert.equal(got[0].Phone, '919800000001');
  assert.equal((await ldGetMany(env, 6, [a.Id])).length, 0);
});
test('Leads list: unsent D1 leads matching the filter, first page only, never past an uncheckable filter', async ()=>{
  await ldCreateLocal(env, {ClientId:'5', Phone:'1', Name:'New', Stage:'new'});
  await ldCreateLocal(env, {ClientId:'5', Phone:'2', Name:'Won', Stage:'won'});
  const q=w=>`api/v2/tables/${T}/records?where=${w}&limit=25&sort=-Id`;
  assert.equal((await ldUnsentFor(env, 5, q('(ClientId,eq,5)'), T)).length, 2);
  const f=await ldUnsentFor(env, 5, q('(ClientId,eq,5)~and(Stage,eq,new)'), T);
  assert.deepEqual(f.map(x=>x.Name), ['New']);
  assert.equal((await ldUnsentFor(env, 5, q('(ClientId,eq,5)')+'&offset=25', T)).length, 0);
  assert.equal((await ldUnsentFor(env, 5, q('(ClientId,eq,5)~and(Date,gt,exactDate,2026-01-01)'), T)).length, 0);
  assert.equal((await ldUnsentFor(env, 6, q('(ClientId,eq,6)'), T)).length, 0);
});

// ── Leads panel with NocoDB down: old leads too, not only the new D1 ones (2026-12-08) ───────────
import { ldFallbackList, ldIngest as ldIngest2 } from './leads-d1.js';
import { nccSave } from './nc-read-copy.js';
test('fallback list: Fast Leads copy + leads made in D1 + Chats customers; filter, sort, page, fields', async ()=>{
  await ldCreateLocal(env, {ClientId:'5', Phone:'92222', Name:'Fresh', Stage:'new', Date:'2026-12-08T05:00:00Z'});
  db.prepare(`INSERT INTO leads_d1_clients (client_id, enabled_at) VALUES (5, 'now')`).run();   // copy still being made
  ldResetCaches();
  await ldIngest2(env, [{Id:11, ClientId:'5', Phone:'91111', Name:'Old Anu', Stage:'won', Owner:'s@a.test', Date:'2026-10-01T00:00:00Z'}]);
  const extra=[{Id:11, ClientId:5, Name:'dup'}, {Id:12, ClientId:5, Name:'Chat Biju', Phone:'93333', Date:'2026-11-01T00:00:00Z'}];
  const q=(w, more='')=>`api/v2/tables/${T}/records?where=${w}&sort=-Date&limit=2000${more}`;
  const all=await ldFallbackList(env, 5, q('(ClientId,eq,5)'), T, extra);
  assert.deepEqual(all.list.map(x=>x.Name), ['Fresh', 'Chat Biju', 'Old Anu']);
  assert.equal(all.pageInfo.totalRows, 3);
  const staff=await ldFallbackList(env, 5, q('(ClientId,eq,5)~and(Owner,eq,s@a.test)'), T, extra);
  assert.deepEqual(staff.list.map(x=>x.Name), ['Old Anu'], 'a staff filter never shows rows it can\'t check');
  const slim=await ldFallbackList(env, 5, q('(ClientId,eq,5)', '&fields=Id,Name'), T, extra);
  assert.deepEqual(Object.keys(slim.list[0]), ['Id', 'Name']);
  assert.equal((await ldFallbackList(env, 5, q('(ClientId,eq,5)').replace('limit=2000', 'limit=2&offset=2'), T, extra)).list.length, 1);
  assert.equal(await ldFallbackList(env, 6, q('(ClientId,eq,6)'), T, []), null, 'nothing in D1 → null (page shows its usual error)');
  assert.equal((await ldFallbackList(env, 6, q('(ClientId,eq,6)'), T, extra)), null, 'another account\'s rows never leak');
});

test('phone Leads panel with NocoDB down: saved copy + new D1 leads; no copy → D1 + Chats, never the new ones alone', async ()=>{
  const worker=(await import('./worker.js')).default;
  const LEADS='mvg6rcw0ia5qqrx', CLIENTS='mxl33bg4wi70fqj';
  const secret='s';
  const body=btoa(JSON.stringify({cid:'5', email:'owner@a.test', exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  const session=`${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
  const wenv={...env, SESSION_SIGNING_KEY:secret, ALLOWED_ORIGINS:'https://app.test'};
  const real=globalThis.fetch; let down=true;
  globalThis.fetch=async (u)=>{ const s=String(u);
    if(s.includes(`/tables/${CLIENTS}/records/5`)) return Response.json({Id:5, client_name:'A', authentik_email:'owner@a.test', active:'Yes'});
    if(s.includes(`/tables/${LEADS}/records`) && down) return new Response('bad gateway', {status:502});
    return Response.json({list:[]}); };
  try{
    db.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', handover TEXT NOT NULL DEFAULT 'No', last_message_at TEXT NOT NULL, last_customer_at TEXT)`);
    db.prepare(`INSERT INTO conversations (lead_id, client_id, name, phone, last_message_at) VALUES (?,?,?,?,?)`).run(501, 5, 'Old Chat Customer', '919700000001', '2026-12-01T10:00:00Z');
    db.prepare(`INSERT INTO conversations (lead_id, client_id, name, phone, last_message_at) VALUES (?,?,?,?,?)`).run(502, 6, 'Other account', '919700000002', '2026-12-01T10:00:00Z');
    await ldCreateLocal(env, {ClientId:'5', Phone:'919800000001', Name:'Fresh D1', Date:'2026-12-08T05:00:00Z'});
    const path=`api/v2/tables/${LEADS}/records?where=(ClientId,eq,5)&sort=-Date&limit=2000&fields=Id,Name,Phone`;
    const get=()=>worker.fetch(new Request(`https://w.test/nocodb/${path}`, {headers:{Authorization:`Bearer ${session}`, Origin:'https://app.test'}}), wenv, {waitUntil(){}});
    let r=await get();
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(r.headers.get('x-leads-store'), 'd1-partial');
    assert.deepEqual((await r.json()).list.map(x=>x.Name), ['Fresh D1', 'Old Chat Customer']);
    // A saved copy of this exact read (an earlier good answer) wins, with the new D1 lead on top.
    _resetNcHealth();
    await nccSave(env, '5', path+',ClientId', JSON.stringify({list:[{Id:1, ClientId:'5', Name:'Old 1', Phone:'1'}, {Id:2, ClientId:'5', Name:'Old 2', Phone:'2'}], pageInfo:{totalRows:2}}));
    r=await get();
    assert.equal(r.status, 200);
    const d=await r.json();
    assert.deepEqual(d.list.map(x=>x.Name), ['Fresh D1', 'Old 1', 'Old 2']);
    assert.equal(d.pageInfo.totalRows, 3);
    // NocoDB back: its list, new D1 lead on top, as before.
    down=false; _resetNcHealth();
    r=await get();
    assert.deepEqual((await r.json()).list.map(x=>x.Name), ['Fresh D1']);
  }finally{ globalThis.fetch=real; }
});
