// ── Fast Leads (D1) ──────────────────────────────────────────────────────────────────────────────
// An opt-in, per-client fast store for the Leads table. NocoDB stays the system of record (admin
// UI, reports, backend/nba.js, backend/recovery.js); D1 holds a full working copy that the app
// reads and writes first, so a lead lookup on every incoming message, the Leads tab and the inbox
// actions run at D1 speed instead of a NocoDB round trip.
//
// Switched on per client from Settings → Integrations → ⚡ Fast Leads. Once on it cannot be
// switched off (there is no disable route; the flag lives in D1 `leads_d1_clients`, which no
// dashboard / admin passthrough can write). Clients that never switch it on are untouched: every
// call below returns null / does nothing for them and the request goes to NocoDB exactly as before.
//
// How it hangs together (worker.js wires it in; this file imports nothing from worker.js):
//   ldServe(env, deps, path, method, body)   — called by ncFetch and the dashboard passthrough
//       before going to NocoDB. Answers lead reads (one record, filtered lists, count) from D1, and
//       takes lead PATCHes into D1 + an outbox row, for enabled clients whose backfill is done.
//       Returns a NocoDB-shaped Response, or null = "not mine, go to NocoDB as usual" (anything it
//       can't answer with the same meaning NocoDB would: unknown/computed/date fields, ~not, mixed
//       ~and/~or, page=, writes to leads it doesn't hold…).
//   ldAfter(env, deps, path, method, body, res) — after a request that did go to NocoDB: mirrors a
//       new lead (POST), a passthrough PATCH/DELETE, or a fetched record into D1.
//   ldDrain(env, deps)                       — pushes the outbox to NocoDB (in order per lead,
//       merged, retried with backoff; a write NocoDB refuses is marked failed and the lead is
//       re-read from NocoDB so D1 never keeps a value NocoDB doesn't have).
//   ldRunCron(env, deps)                     — backfill (100 leads a page), reconcile (leads
//       changed in NocoDB since the last pass, by UpdatedAt) and drain.
//   ldHandleHook(request, env, deps, ctx)    — NocoDB webhook (after insert/update/delete) so
//       edits made in NocoDB itself reach D1 in seconds; the reconcile pass is the safety net.
// Conflicts: a NocoDB copy of a lead never overwrites a field that still has an unsent local edit
// in the outbox (the local edit is newer); every other field takes NocoDB's value.
//
// deps = { leadsTable, rawFetch(env, path, {method, body})→Response  (straight to NocoDB) }

const BIG=2000;                // values longer than this (as JSON) live in leads_d1_big, not data_json
const PAGE=100;
const MAX_LIMIT=1000;
const MAX_TRIES=12;
const HOT={Id:'id', ClientId:'client_id', Phone:'phone', ConversationID:'conv_id', Stage:'stage', Owner:'owner', CreatedAt:'created_at', UpdatedAt:'updated_at', Date:'lead_date'};
// Date got its own indexed column (lead_date) on 2026-12-25: the dashboard lists leads sorted by
// Date, and sorting by json_extract(data_json) made D1 read + sort every lead of the account for
// each page ("Leads are taking too long to load", "D1 DB is overloaded"). Lists use the column only
// once the one-time fill of existing leads has finished (_dateReady), so results are never wrong.
let _dateReady=false;
// List totals (pageInfo.totalRows) for a few seconds: the dashboard pages through an account's leads
// (100, then 1,000 at a time) and every page used to recount them all. Cleared on any write here.
const _counts=new Map(); const COUNT_MS=15000;
function countCached(key){ const e=_counts.get(key); return e && Date.now()-e.at<COUNT_MS ? e.n : null; }
function countPut(key, n){ if(_counts.size>500) _counts.clear(); _counts.set(key, {n, at:Date.now()}); }
const COMPUTED=new Set(['Formula','Rollup','Lookup','Links','LinkToAnotherRecord','QrCode','Barcode','Count','Button','ForeignKey']);
const DATES=new Set(['Date','DateTime','CreatedTime','LastModifiedTime','Time']);
const NUMS=new Set(['Number','Decimal','Currency','Percent','Rating','Duration','AutoNumber','ID']);

export const LD_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS leads_d1 (id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, phone TEXT, conv_id TEXT, stage TEXT, owner TEXT, created_at TEXT, updated_at TEXT, data_json TEXT NOT NULL DEFAULT '{}', has_big INTEGER NOT NULL DEFAULT 0, nc_synced_at TEXT, pushed_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_phone ON leads_d1(client_id, phone)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_conv ON leads_d1(client_id, conv_id)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_created ON leads_d1(client_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_updated ON leads_d1(client_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_stage ON leads_d1(client_id, stage)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_owner ON leads_d1(client_id, owner)`,
  `CREATE TABLE IF NOT EXISTS leads_d1_big (lead_id INTEGER PRIMARY KEY, data_json TEXT NOT NULL DEFAULT '{}')`,
  `CREATE TABLE IF NOT EXISTS leads_d1_bigfields (name TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS leads_d1_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, client_id INTEGER NOT NULL, op TEXT NOT NULL, fields_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, claim TEXT, claimed_until TEXT, last_error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_outbox_due ON leads_d1_outbox(status, next_at)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_d1_outbox_lead ON leads_d1_outbox(lead_id, status)`,
  `CREATE TABLE IF NOT EXISTS leads_d1_seq (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS leads_d1_misses (reason TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, sample TEXT NOT NULL DEFAULT '', last_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS leads_d1_clients (client_id INTEGER PRIMARY KEY, enabled_at TEXT NOT NULL, enabled_by TEXT NOT NULL DEFAULT '', backfill_after INTEGER NOT NULL DEFAULT 0, backfill_done_at TEXT, reconcile_cursor TEXT, reconcile_at TEXT, last_error TEXT NOT NULL DEFAULT '')`,
];

class Pass extends Error {}                     // "answer from NocoDB instead" — never logged
const pass=why=>{ throw new Pass(why); };
const iso=(ms=Date.now())=>new Date(ms).toISOString();
const msOf=v=>{ const t=Date.parse(String(v||'')); return Number.isFinite(t)?t:0; };
const jpath=f=>`$."${f}"`;
const okName=f=>typeof f==='string' && f.length>0 && f.length<=120 && !/["\\\u0000-\u001f]/.test(f);
const res=(obj, status=200)=>new Response(JSON.stringify(obj), {status, headers:{'Content-Type':'application/json', 'x-leads-store':'d1'}});
const chunk=(a, n)=>{ const out=[]; for(let i=0;i<a.length;i+=n) out.push(a.slice(i, i+n)); return out; };

// ── caches (per isolate) ─────────────────────────────────────────────────────────────────────────
let _ready=new WeakMap();
let _clients=null, _clientsAt=0;
let _cols=null, _colsAt=0, _colsLive=false, _colsRetryAt=0;
let _big=null, _bigAt=0;
let _dirty=false, _hasLocal=false;
let _mode=null, _modeAt=0;

// ── D1-only mode (Phase 4C) ──────────────────────────────────────────────────────────────────────
// 'on' (default): D1 is where leads live. Every edit, delete and new lead of an account on Fast
// Leads is saved in D1 and copied to NocoDB in the background — NocoDB is never asked first, so its
// refusals (HTTP 400, ERR_DATABASE_OP_FAILED, a column it lacks) can't fail a save any more. A read
// D1 can't answer yet still goes to NocoDB (listed in Admin → Fast Leads).
// 'strict': also those reads are refused (env LEADS_D1_ONLY=1). 'off': the earlier D1-first mode.
// Admin → Tools → Fast Leads switches on/off (leads_d1_seq 'd1_only'); env LEADS_D1_ONLY wins.
export async function ldMode(env){
  const e=String(env?.LEADS_D1_ONLY??'');
  if(e==='1') return 'strict';
  if(e==='0') return 'off';
  if(!env?.DB) return 'off';
  if(_mode && Date.now()-_modeAt<30000) return _mode;
  let v=null;
  try{ v=await env.DB.prepare(`SELECT v FROM leads_d1_seq WHERE k='d1_only'`).first(); }catch(x){}   // no table yet → default
  _mode=v && Number(v.v)===0?'off':'on'; _modeAt=Date.now();
  return _mode;
}
export async function ldSetMode(env, on){
  await ldEnsure(env);
  await env.DB.prepare(`INSERT INTO leads_d1_seq (k, v) VALUES ('d1_only', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(on?1:0).run();
  _mode=null;
  return ldMode(env);
}
export function ldResetCaches(){ _pendingCols=new Map(); _pendingAt=0; _dateReady=false; _counts.clear(); _mode=null; _modeAt=0; _revivedAt=Date.now(); _colsRetryAt=0; _colsLive=false; _ready=new WeakMap(); _clients=null; _clientsAt=0; _cols=null; _colsAt=0; _big=null; _bigAt=0; _dirty=false; _hasLocal=false; }
export function ldTakeDirty(){ const d=_dirty; _dirty=false; return d; }

// Columns added after the first release (ALTER fails harmlessly once the column exists).
// nc_id: NocoDB's own Id of a lead created in D1. NocoDB doesn't always keep the Id we send (it
// gave its own, 2026-12-08), so the two are linked here; edits and NocoDB's copy go through it.
// changed_at: D1's own time of the last write to the lead (one format, one clock), the cursor the
// dashboard's "changed since" refresh reads (ldChanges); leads_d1_removed lists deleted ids for it.
const LD_ALTERS=[`ALTER TABLE leads_d1 ADD COLUMN origin TEXT`, `ALTER TABLE leads_d1 ADD COLUMN nc_id INTEGER`, `ALTER TABLE leads_d1 ADD COLUMN lead_date TEXT`, `ALTER TABLE leads_d1 ADD COLUMN changed_at TEXT`];
export async function ldEnsure(env){
  // Done once per D1 binding; only the finished result is kept (isolate-once.js — a pending promise
  // shared with a later request fails it with HTTP 500).
  if(_ready.get(env.DB)) return;
  for(const sql of LD_SCHEMA) await env.DB.prepare(sql).run();
  for(const sql of LD_ALTERS) await env.DB.prepare(sql).run().catch(()=>{});
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_leads_d1_origin ON leads_d1(client_id, phone, origin)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_leads_d1_ncid ON leads_d1(nc_id)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_leads_d1_date ON leads_d1(client_id, lead_date)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_leads_d1_changed ON leads_d1(client_id, changed_at)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS leads_d1_removed (id INTEGER NOT NULL, client_id INTEGER NOT NULL, removed_at TEXT NOT NULL)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_leads_d1_removed ON leads_d1_removed(client_id, removed_at)`).run();
  // One-time: every existing lead's Date into lead_date (then the flag; later writes keep it).
  const done=await env.DB.prepare(`SELECT v FROM leads_d1_seq WHERE k='lead_date_v1'`).first().catch(()=>null);
  if(!done){
    await env.DB.prepare(`UPDATE leads_d1 SET lead_date=json_extract(data_json, '$.Date') WHERE lead_date IS NULL AND json_extract(data_json, '$.Date') IS NOT NULL`).run();
    await env.DB.prepare(`INSERT INTO leads_d1_seq (k, v) VALUES ('lead_date_v1', 1) ON CONFLICT(k) DO UPDATE SET v=1`).run();
  }
  _dateReady=true;
  _ready.set(env.DB, true);
}

// client_id → {ready} for every client that switched Fast Leads on. Empty (and cached) when the
// table doesn't exist yet, so clients who never enabled it cost one tiny query a minute per isolate.
async function clients(env){
  if(_clients && Date.now()-_clientsAt<30000) return _clients;
  const m=new Map();
  try{
    const rs=await env.DB.prepare(`SELECT client_id, backfill_done_at FROM leads_d1_clients`).all();
    for(const r of rs.results||[]) m.set(Number(r.client_id), {ready:!!r.backfill_done_at});
  }catch(e){}
  _clients=m; _clientsAt=Date.now();
  return m;
}

// The Leads table's columns (title → {uidt, computed, system}) — what NocoDB would accept or refuse.
// NocoDB not answering: the last layout it gave (kept in D1), so leads are still served. With no
// saved layout either, `{optional:true}` callers get null (D1-created leads are then served as
// stored); everyone else falls back to NocoDB as before.
const COLS_WAIT_MS=1200;
// The names in the layout last saved in D1 ([] when none).
export async function ldSavedColumns(env){
  try{ return JSON.parse((await env.DB.prepare(`SELECT json FROM leads_d1_cols WHERE k='leads'`).first())?.json||'[]').map(c=>c?.title).filter(Boolean); }
  catch(e){ return []; }
}
let _pendingCols=new Map(), _pendingAt=0;
async function loadPendingCols(env, deps){
  if(Date.now()-_pendingAt<60000) return;
  _pendingAt=Date.now();
  const {results}=await env.DB.prepare(`SELECT title, body_json FROM nc_pending_columns WHERE table_id=? AND sent_at IS NULL`).bind(deps.leadsTable).all().catch(()=>({results:[]}));
  const next=new Map();
  for(const r of results||[]){ let b={}; try{ b=JSON.parse(r.body_json); }catch(e){} next.set(r.title, String(b.uidt||'LongText')); }
  const changed=[...next.keys()].some(k=>!_pendingCols.has(k));
  _pendingCols=next;
  if(changed && _cols) for(const [t, u] of next) if(!_cols.has(t)) _cols.set(t, {uidt:u, computed:false, system:false});
}
async function columns(env, deps, {optional=false}={}){
  await loadPendingCols(env, deps).catch(()=>{});
  if(_cols && Date.now()-_colsAt<300000) return _cols;
  const live=(async()=>{
    try{
      const r=await deps.rawFetch(env, `api/v2/meta/tables/${deps.leadsTable}`);
      const info=r?.ok?await r.json().catch(()=>null):null;
      if(!Array.isArray(info?.columns) || !info.columns.length) return null;
      env.DB.prepare(`INSERT INTO leads_d1_seq (k, v) VALUES ('cols_at', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(Date.now()).run().catch(()=>{});
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS leads_d1_cols (k TEXT PRIMARY KEY, json TEXT NOT NULL)`).run()
        .then(()=>env.DB.prepare(`INSERT INTO leads_d1_cols (k, json) VALUES ('leads', ?) ON CONFLICT(k) DO UPDATE SET json=excluded.json`).bind(JSON.stringify(info.columns.map(c=>({title:c.title, uidt:c.uidt, system:!!c.system})))).run()).catch(()=>{});
      return keepColumns(info.columns, true);
    }catch(e){ return null; }
  })();
  // A slow NocoDB never holds a customer's message here (it did, up to 25 s, every 5 minutes): after
  // COLS_WAIT_MS the layout saved in D1 is used, and NocoDB's answer replaces it whenever it comes.
  // With none saved, NocoDB is waited for as before.
  let timer; const late=Symbol();
  const first=await Promise.race([live, new Promise(r=>{ timer=setTimeout(()=>r(late), COLS_WAIT_MS); })]);
  clearTimeout(timer);
  if(first && first!==late) return first;
  const saved=await env.DB.prepare(`SELECT json FROM leads_d1_cols WHERE k='leads'`).first().catch(()=>null);
  let list=[]; try{ list=JSON.parse(saved?.json||'[]'); }catch(e){}
  const m=(list.length?keepColumns(list, false):null) || (first===late?await live:null);
  if(!m){ if(optional) return null; pass('no columns'); }
  return m;
}
function keepColumns(list, live){
  const m=new Map();
  for(const c of list||[]) if(c?.title) m.set(c.title, {uidt:String(c.uidt||''), computed:COMPUTED.has(String(c.uidt||'')), system:!!c.system});
  // Columns added while NocoDB couldn't take them (worker.js nc_pending_columns, Phase 6B): D1
  // already keeps the field, so saves and reads use it before NocoDB has it.
  for(const [t, u] of _pendingCols) if(!m.has(t)) m.set(t, {uidt:u, computed:false, system:false});
  if(!m.size) return null;
  _cols=m; _colsAt=Date.now(); _colsLive=live;
  return m;
}

async function bigFields(env){
  if(_big && Date.now()-_bigAt<60000) return _big;
  const s=new Set();
  try{ for(const r of (await env.DB.prepare(`SELECT name FROM leads_d1_bigfields`).all()).results||[]) s.add(r.name); }catch(e){}
  _big=s; _bigAt=Date.now();
  return s;
}

// ── path / query parsing ─────────────────────────────────────────────────────────────────────────
export function ldParsePath(path, table){
  const s=String(path||'');
  const q=s.indexOf('?');
  const p=q<0?s:s.slice(0, q);
  const qs=new URLSearchParams(q<0?'':s.slice(q+1));
  const base=`api/v2/tables/${table}/records`;
  if(p===base) return {kind:'records', qs};
  if(p.startsWith(base+'/')){
    const rest=p.slice(base.length+1);
    if(/^\d+$/.test(rest)) return {kind:'one', id:Number(rest), qs};
    if(rest==='count') return {kind:'count', qs};
    return {kind:'other', qs};
  }
  return null;
}

// NocoDB where → AST. {t:'and'|'or', items} | {t:'leaf', f, op, v}. Anything unusual → Pass.
export function ldParseWhere(s){
  s=String(s||'').trim();
  if(!s) return null;
  let i=0;
  const expr=()=>{
    const items=[]; let joiner=null;
    for(;;){
      if(s[i]!=='(') pass('expected (');
      i++;
      if(s[i]==='(' || s[i]==='~'){
        if(s[i]==='~') pass('~not');
        items.push(expr());
        if(s[i]!==')') pass('expected )');
        i++;
      }else{
        const end=s.indexOf(')', i);
        if(end<0) pass('unclosed');
        const body=s.slice(i, end);
        if(body.includes('(')) pass('paren in value');
        const a=body.indexOf(',');
        if(a<0) pass('bad leaf');
        const b=body.indexOf(',', a+1);
        const f=body.slice(0, a).trim();
        const op=(b<0?body.slice(a+1):body.slice(a+1, b)).trim();
        const v=b<0?undefined:body.slice(b+1);
        items.push({t:'leaf', f, op, v});
        i=end+1;
      }
      if(i>=s.length || s[i]===')') break;
      const m=/^~(and|or)/.exec(s.slice(i));
      if(!m) pass('bad joiner');
      if(joiner && joiner!==m[1]) pass('mixed and/or');
      joiner=m[1]; i+=m[0].length;
    }
    return items.length===1?items[0]:{t:joiner||'and', items};
  };
  const node=expr();
  if(i!==s.length) pass('trailing');
  return node;
}

function fieldSql(f, cols, big){
  if(!okName(f)) pass('field name');
  const c=cols.get(f);
  if(!c) pass('unknown field '+f);               // NocoDB would refuse it — let it
  if(c.computed) pass('computed field '+f);       // NocoDB computes it — D1 can't
  if(big.has(f)) pass('big field '+f);
  if(HOT[f] && (f!=='Date' || _dateReady)) return {sql:`l.${HOT[f]}`, text:(f==='Id'||f==='ClientId')?`CAST(l.${HOT[f]} AS TEXT)`:`l.${HOT[f]}`, c};
  const raw=`json_extract(l.data_json, '${jpath(f)}')`;
  return {sql:raw, text:`CAST(${raw} AS TEXT)`, c};
}

const NUM=/^-?\d+(\.\d+)?$/;
const LD_DATE_RE=/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/;
function leafSql(n, cols, big, params){
  const {f, op}=n; const v=n.v;
  const x=fieldSql(f, cols, big);
  const isDate=DATES.has(x.c.uidt), isNum=NUMS.has(x.c.uidt);
  if(x.c.uidt==='Checkbox') pass('checkbox');
  switch(op){
    case 'blank': return `(${x.sql} IS NULL OR ${x.text}='')`;
    case 'notblank': return `(${x.sql} IS NOT NULL AND ${x.text}!='')`;
    case 'is': if(String(v).toLowerCase()==='null') return `${x.sql} IS NULL`; pass('is');
    case 'isnot': if(String(v).toLowerCase()==='null') return `${x.sql} IS NOT NULL`; pass('isnot');
  }
  if(v===undefined || v==='') pass('empty value');
  if(op==='in'){
    // (Id,in,1,2,3) — one of a list. Text compare, or numbers for a number field.
    const vals=String(v).split(',').map(x=>x.trim()).filter(Boolean);
    if(!vals.length || vals.length>500) pass('in list');
    if(isDate) pass('date in');
    // Id is the table's primary key: compared plainly (no CAST) so D1 looks each lead up directly
    // instead of checking every lead of the account — the dashboard's light refresh asks by Id.
    if(x.sql==='l.id'){ if(!vals.every(x=>/^\d+$/.test(x))) pass('id in'); params.push(...vals.map(Number)); return `l.id IN (${vals.map(()=>'?').join(',')})`; }
    if(isNum){ if(!vals.every(x=>NUM.test(x))) pass('num'); params.push(...vals.map(Number)); return `CAST(${x.sql} AS REAL) IN (${vals.map(()=>'?').join(',')})`; }
    params.push(...vals); return `${x.text} IN (${vals.map(()=>'?').join(',')})`;
  }
  if(isDate){
    // Before / after a moment: (Date,gte,2026-12-08 20:17:51). Both sides read as instants by
    // SQLite's datetime(), so NocoDB's "2026-12-08 20:17:51+00:00", ISO "…T…Z" and a plain date all
    // compare right (no offset = UTC). NocoDB's sub-ops (exactDate,…), eq and the rest: NocoDB.
    const sym={gt:'>', lt:'<', gte:'>=', ge:'>=', lte:'<=', le:'<='}[op];
    if(!sym || !LD_DATE_RE.test(String(v).trim())) pass('date filter');
    params.push(String(v).trim());
    return `(${x.sql} IS NOT NULL AND ${x.text}!='' AND datetime(${x.sql}) IS NOT NULL AND datetime(${x.sql})${sym}datetime(?))`;
  }
  switch(op){
    case 'eq':
      if(x.sql==='l.id' && /^\d+$/.test(String(v))){ params.push(Number(v)); return `l.id=?`; }
      if(isNum){ if(!NUM.test(v)) pass('num'); params.push(Number(v)); return `CAST(${x.sql} AS REAL)=?`; }
      params.push(v); return `${x.text}=?`;
    case 'neq':
      if(isNum){ if(!NUM.test(v)) pass('num'); params.push(Number(v)); return `(${x.sql} IS NULL OR CAST(${x.sql} AS REAL)!=?)`; }
      params.push(v); return `(${x.sql} IS NULL OR ${x.text}!=?)`;
    case 'like': case 'nlike': {
      const pat=(v.startsWith('%')||v.endsWith('%'))?v:`%${v}%`;
      params.push(pat);
      return op==='like'?`${x.text} LIKE ?`:`(${x.sql} IS NULL OR ${x.text} NOT LIKE ?)`;
    }
    case 'gt': case 'lt': case 'gte': case 'lte': case 'ge': case 'le': {
      if(!NUM.test(v)) pass('non-numeric compare');
      const sym={gt:'>', lt:'<', gte:'>=', ge:'>=', lte:'<=', le:'<='}[op];
      params.push(Number(v));
      return `(${x.sql} IS NOT NULL AND ${x.text}!='' AND CAST(${x.sql} AS REAL)${sym}?)`;
    }
  }
  pass('op '+op);
}
function nodeSql(n, cols, big, params){
  if(n.t==='leaf') return leafSql(n, cols, big, params);
  return '('+n.items.map(x=>nodeSql(x, cols, big, params)).join(n.t==='and'?' AND ':' OR ')+')';
}
// The client the query is scoped to: a top-level (ClientId,eq,N) ANDed with the rest. No scope → Pass.
function scopeOf(ast){
  const leaves=!ast?[]:ast.t==='leaf'?[ast]:ast.t==='and'?ast.items.filter(x=>x.t==='leaf'):[];
  const c=leaves.find(x=>x.f==='ClientId' && x.op==='eq' && /^\d+$/.test(String(x.v||'')));
  return c?Number(c.v):0;
}

const INDEXED_SORT=new Set(['Id', 'CreatedAt', 'UpdatedAt', 'Date']);
function orderSql(sort, cols, big){
  const parts=[]; let lastDesc=false;
  for(const raw of String(sort||'').split(',').map(x=>x.trim()).filter(Boolean)){
    const desc=raw.startsWith('-');
    const f=desc||raw.startsWith('+')?raw.slice(1):raw;
    const x=fieldSql(f, cols, big);
    // Id / CreatedAt / UpdatedAt / Date have their own indexed columns: sorted plainly so D1 walks the
    // index and stops after the page (with LIMIT) instead of reading and sorting every lead of the
    // account. (Id, CreatedAt, UpdatedAt are never empty; leads without a Date come last.)
    if(INDEXED_SORT.has(f) && x.sql===`l.${HOT[f]}`){ parts.push(`${x.sql} ${desc?'DESC':'ASC'}`); lastDesc=desc; continue; }
    // NULLS LAST ascending / NULLS FIRST descending, like NocoDB on Postgres.
    parts.push(`(${x.sql} IS NULL) ${desc?'DESC':'ASC'}`, `${x.sql} ${desc?'DESC':'ASC'}`);
    lastDesc=false;
  }
  parts.push(`l.id ${lastDesc?'DESC':'ASC'}`);
  return parts.join(', ');
}

function fieldList(qs, cols){
  const raw=qs.get('fields');
  if(raw===null) return null;
  const list=raw.split(',').map(x=>x.trim()).filter(Boolean);
  for(const f of list) if(!okName(f)) pass('bad field '+f);
  // A field the leads table doesn't have is left out of the answer (as if blank) instead of handing
  // the whole read to NocoDB: with NocoDB down that failed the read — Catalogue asks for both
  // ConversationID and ConversationId, and travel fields some accounts never got ("Leads couldn't
  // be loaded", 2026-12-26).
  const known=cols.size?list.filter(f=>cols.has(f)):list;
  return list.length?(known.length?known:['Id']):null;
}

// ── rows in / out ────────────────────────────────────────────────────────────────────────────────
async function loadRows(env, rows){
  const big=new Map();
  const ids=rows.filter(r=>r.has_big).map(r=>Number(r.id));
  for(const part of chunk(ids, 90)){
    const rs=await env.DB.prepare(`SELECT lead_id, data_json FROM leads_d1_big WHERE lead_id IN (${part.map(()=>'?').join(',')})`).bind(...part).all();
    for(const b of rs.results||[]) big.set(Number(b.lead_id), b.data_json);
  }
  return rows.map(r=>{
    let o={}; try{ o=JSON.parse(r.data_json||'{}'); }catch(e){}
    const b=big.get(Number(r.id));
    if(b){ try{ Object.assign(o, JSON.parse(b)); }catch(e){} }
    return o;
  });
}
function shape(o, fields, cols){
  if(fields){ const out={}; for(const f of fields) out[f]=o[f]===undefined?null:o[f]; return out; }
  const out={...o};
  for(const [t, c] of cols) if(!c.computed && !c.system && out[t]===undefined) out[t]=null;
  return out;
}
const hotVal=(f, v)=>(f==='Id'||f==='ClientId')?(Number(v)||0):(v===null||v===undefined||v===''?null:(typeof v==='object'?JSON.stringify(v):String(v)));
const isBig=v=>v!==null && v!==undefined && JSON.stringify(v).length>BIG;

async function noteBigFields(env, names){
  if(!names.length) return [];
  const known=await bigFields(env);
  const fresh=names.filter(n=>!known.has(n));
  if(!fresh.length) return [];
  fresh.forEach(n=>known.add(n));
  return fresh.map(n=>env.DB.prepare(`INSERT OR IGNORE INTO leads_d1_bigfields(name) VALUES (?)`).bind(n));
}

// Statements writing a whole NocoDB row (as NocoDB returned it) into D1.
async function rowStatements(env, o, syncedAt){
  const small={}, bigPart={};
  for(const [k, v] of Object.entries(o)){ if(isBig(v)) bigPart[k]=v; else small[k]=v; }
  const id=Number(o.Id);
  const st=await noteBigFields(env, Object.keys(bigPart));
  const hb=Object.keys(bigPart).length?1:0;
  st.push(env.DB.prepare(`INSERT INTO leads_d1 (id, client_id, phone, conv_id, stage, owner, created_at, updated_at, lead_date, data_json, has_big, nc_synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET client_id=excluded.client_id, phone=excluded.phone, conv_id=excluded.conv_id, stage=excluded.stage, owner=excluded.owner, created_at=excluded.created_at, updated_at=excluded.updated_at, lead_date=excluded.lead_date, data_json=excluded.data_json, has_big=excluded.has_big, nc_synced_at=COALESCE(excluded.nc_synced_at, leads_d1.nc_synced_at)`)
    .bind(id, hotVal('ClientId', o.ClientId), hotVal('Phone', o.Phone), hotVal('ConversationID', o.ConversationID), hotVal('Stage', o.Stage), hotVal('Owner', o.Owner), hotVal('CreatedAt', o.CreatedAt), hotVal('UpdatedAt', o.UpdatedAt), isBig(o.Date)?null:hotVal('Date', o.Date), JSON.stringify(small), hb, syncedAt||null));
  st.push(hb
    ? env.DB.prepare(`INSERT INTO leads_d1_big (lead_id, data_json) VALUES (?,?) ON CONFLICT(lead_id) DO UPDATE SET data_json=excluded.data_json`).bind(id, JSON.stringify(bigPart))
    : env.DB.prepare(`DELETE FROM leads_d1_big WHERE lead_id=?`).bind(id));
  st.push(env.DB.prepare(`UPDATE leads_d1 SET changed_at=? WHERE id=?`).bind(iso(), id));
  return st;
}

// Statements applying a partial update {field:value} to a lead already in D1.
async function patchStatements(env, id, fields){
  const st=[];
  const small=[], bigE=[];
  for(const [k, v] of Object.entries(fields)){ if(k==='Id') continue; (isBig(v)?bigE:small).push([k, v]); }
  st.push(...await noteBigFields(env, bigE.map(([k])=>k)));
  const hotSets=[], hotVals=[];
  for(const [k, v] of small) if(HOT[k] && k!=='Id'){ hotSets.push(`${HOT[k]}=?`); hotVals.push(hotVal(k, v)); }
  for(const [k] of bigE) if(HOT[k] && k!=='Id'){ hotSets.push(`${HOT[k]}=NULL`); }
  // ≤ 40 fields per statement keeps every statement under D1's 100 bound parameters.
  const smallParts=chunk(small, 40);
  if(!smallParts.length) smallParts.push([]);
  smallParts.forEach((part, i)=>{
    const removes=i===0?bigE.map(([k])=>`'${jpath(k)}'`):[];
    let expr='data_json';
    if(removes.length) expr=`json_remove(${expr}, ${removes.join(', ')})`;
    if(part.length) expr=`json_set(${expr}, ${part.map(([k])=>`'${jpath(k)}', json(?)`).join(', ')})`;
    const sets=[`data_json=${expr}`];
    const vals=part.map(([, v])=>JSON.stringify(v===undefined?null:v));
    if(i===0){ sets.push(...hotSets, 'changed_at=?'); vals.push(...hotVals, iso()); }
    st.push(env.DB.prepare(`UPDATE leads_d1 SET ${sets.join(', ')} WHERE id=?`).bind(...vals, id));
  });
  if(bigE.length){
    st.push(env.DB.prepare(`INSERT INTO leads_d1_big (lead_id, data_json) VALUES (?, '{}') ON CONFLICT(lead_id) DO NOTHING`).bind(id));
    for(const part of chunk(bigE, 40)) st.push(env.DB.prepare(`UPDATE leads_d1_big SET data_json=json_set(data_json, ${part.map(([k])=>`'${jpath(k)}', json(?)`).join(', ')}) WHERE lead_id=?`).bind(...part.map(([, v])=>JSON.stringify(v)), id));
    st.push(env.DB.prepare(`UPDATE leads_d1 SET has_big=1 WHERE id=?`).bind(id));
  }
  if(small.length) for(const part of chunk(small, 90)) st.push(env.DB.prepare(`UPDATE leads_d1_big SET data_json=json_remove(data_json, ${part.map(([k])=>`'${jpath(k)}'`).join(', ')}) WHERE lead_id=?`).bind(id));
  return st;
}

// Fields with an unsent local edit, per lead — a NocoDB copy must not overwrite them.
async function pendingFields(env, ids){
  const m=new Map();
  for(const part of chunk(ids.map(Number).filter(Boolean), 90)){
    const rs=await env.DB.prepare(`SELECT lead_id, fields_json FROM leads_d1_outbox WHERE op='patch' AND status='pending' AND lead_id IN (${part.map(()=>'?').join(',')})`).bind(...part).all();
    for(const r of rs.results||[]){
      let f={}; try{ f=JSON.parse(r.fields_json||'{}'); }catch(e){}
      const s=m.get(Number(r.lead_id))||new Set();
      Object.keys(f).forEach(k=>s.add(k));
      m.set(Number(r.lead_id), s);
    }
  }
  return m;
}

// Write NocoDB rows into D1 (backfill, reconcile, webhook refresh, a passthrough read). Rows of
// clients that don't have Fast Leads on are skipped (and dropped, if a lead moved client).
// NocoDB Id → D1 Id, for NocoDB copies of leads created in D1 that NocoDB filed under its own Id.
async function ldTwinsOf(env, ncIds){
  const out=new Map();
  for(const part of chunk([...new Set(ncIds.filter(Boolean))], 90)){
    // Not when D1 holds that NocoDB lead as a lead of its own (an older lead of the customer, or a
    // copy read before the link): that one keeps its updates; the two are merged by a person.
    const rs=await env.DB.prepare(`SELECT id, nc_id FROM leads_d1 l WHERE nc_id IN (${part.map(()=>'?').join(',')}) AND nc_id<>id AND NOT EXISTS (SELECT 1 FROM leads_d1 x WHERE x.id=l.nc_id)`).bind(...part).all().catch(()=>({results:[]}));
    for(const r of rs.results||[]) out.set(Number(r.nc_id), Number(r.id));
  }
  return out;
}
// D1 Id → NocoDB Id (only where they differ).
async function ldNcIdsOf(env, ids){
  const out=new Map();
  for(const part of chunk([...new Set(ids.filter(Boolean))], 90)){
    const rs=await env.DB.prepare(`SELECT id, nc_id FROM leads_d1 WHERE id IN (${part.map(()=>'?').join(',')}) AND nc_id IS NOT NULL AND nc_id<>id`).bind(...part).all().catch(()=>({results:[]}));
    for(const r of rs.results||[]) out.set(Number(r.id), Number(r.nc_id));
  }
  return out;
}

export async function ldIngest(env, rows, {syncedAt=iso()}={}){
  const cl=await clients(env);
  rows=(rows||[]).filter(r=>r && Number(r.Id));
  if(!rows.length) return 0;
  // NocoDB's copy of a lead created in D1 under another Id: it updates that lead, never becomes a
  // second lead of the same customer.
  const twin=await ldTwinsOf(env, rows.map(r=>Number(r.Id)));
  if(twin.size) rows=rows.map(r=>twin.has(Number(r.Id))?{...r, Id:twin.get(Number(r.Id))}:r);
  const pend=await pendingFields(env, rows.map(r=>r.Id));
  const st=[];
  let n=0;
  for(const r of rows){
    const id=Number(r.Id);
    if(!cl.has(Number(r.ClientId))){ st.push(tombstone(env, id), env.DB.prepare(`DELETE FROM leads_d1 WHERE id=?`).bind(id), env.DB.prepare(`DELETE FROM leads_d1_big WHERE lead_id=?`).bind(id)); continue; }
    let o=r;
    const keep=pend.get(id);
    if(keep?.size){
      const cur=await env.DB.prepare(`SELECT id, data_json, has_big FROM leads_d1 WHERE id=?`).bind(id).first();
      if(cur){ const [mine]=await loadRows(env, [cur]); o={...r}; for(const k of keep) if(k in mine) o[k]=mine[k]; }
    }
    st.push(...await rowStatements(env, o, syncedAt));
    n++;
  }
  for(const part of chunk(st, 50)) await env.DB.batch(part);
  return n;
}

// A deleted (or moved / merged) lead is noted for the dashboard's "changed since" refresh (ldChanges).
const tombstone=(env, id)=>env.DB.prepare(`INSERT INTO leads_d1_removed (id, client_id, removed_at) SELECT id, client_id, ? FROM leads_d1 WHERE id=?`).bind(iso(), id);
// What changed in an account's leads since `since` (a cursor this returned before): ids written
// and ids removed — the dashboard then reads just those leads (through the normal lead list, so
// every visibility rule still applies). {full:true} → too much or too old: read the whole list.
// No `since` → only a cursor, taken before the dashboard's full read.
export const LD_CHANGES_MAX=1500, LD_REMOVED_KEEP_MS=7*864e5;
export async function ldChanges(env, cid, since){
  await ldEnsure(env);
  const cursor=iso(Date.now()-1000);   // 1 s back: a write landing in this same moment is read next time too
  if(!since) return {cursor};
  const t=msOf(since);
  if(!t || Date.now()-t>LD_REMOVED_KEEP_MS-36e5) return {full:true, cursor};
  const s=iso(t);
  const ch=await env.DB.prepare(`SELECT id FROM leads_d1 WHERE client_id=? AND changed_at>=? ORDER BY changed_at LIMIT ?`).bind(Number(cid), s, LD_CHANGES_MAX+1).all();
  const changed=(ch.results||[]).map(r=>Number(r.id));
  if(changed.length>LD_CHANGES_MAX) return {full:true, cursor};
  const rm=await env.DB.prepare(`SELECT DISTINCT id FROM leads_d1_removed WHERE client_id=? AND removed_at>=? LIMIT ?`).bind(Number(cid), s, LD_CHANGES_MAX+1).all();
  const keep=new Set(changed);
  const removed=(rm.results||[]).map(r=>Number(r.id)).filter(id=>!keep.has(id));
  if(removed.length>LD_CHANGES_MAX) return {full:true, cursor};
  // Old removal notes go now and then (a cursor older than a week asks for the full list anyway).
  if(Math.random()<0.02) await env.DB.prepare(`DELETE FROM leads_d1_removed WHERE removed_at<?`).bind(iso(Date.now()-LD_REMOVED_KEEP_MS)).run().catch(()=>{});
  return {cursor, changed, removed};
}

async function deleteLocal(env, ids){
  const st=[];
  for(const id of ids.map(Number).filter(Boolean)) st.push(
    tombstone(env, id),
    env.DB.prepare(`DELETE FROM leads_d1 WHERE id=?`).bind(id),
    env.DB.prepare(`DELETE FROM leads_d1_big WHERE lead_id=?`).bind(id),
    env.DB.prepare(`DELETE FROM leads_d1_outbox WHERE lead_id=?`).bind(id));
  for(const part of chunk(st, 60)) await env.DB.batch(part);
}

function enqueue(env, leadId, clientId, op, fields={}){
  _dirty=true; _counts.clear();
  const now=iso();
  return env.DB.prepare(`INSERT INTO leads_d1_outbox (lead_id, client_id, op, fields_json, next_at, created_at) VALUES (?,?,?,?,?,?)`).bind(Number(leadId), Number(clientId), op, JSON.stringify(fields), now, now);
}

// ── serve ────────────────────────────────────────────────────────────────────────────────────────
async function serveList(env, deps, pp, cl, countOnly){
  const qs=pp.qs;
  for(const k of qs.keys()) if(!['where', 'limit', 'offset', 'sort', 'fields'].includes(k)) pass('param '+k);
  const ast=ldParseWhere(qs.get('where'));
  const cid=scopeOf(ast);
  if(!cid || !cl.get(cid)?.ready) pass('not scoped to an enabled client');
  pp.readyClient=cid;
  const cols=await columns(env, deps);
  const big=await bigFields(env);
  const params=[];
  const where=nodeSql(ast, cols, big, params);
  const ckey=`${cid}|${where}|${JSON.stringify(params)}`;
  if(countOnly){
    let n=countCached(ckey);
    if(n===null){ const r=await env.DB.prepare(`SELECT COUNT(*) AS n FROM leads_d1 l WHERE l.client_id=? AND ${where}`).bind(cid, ...params).first(); n=Number(r?.n||0); countPut(ckey, n); }
    return res({count:n});
  }
  const fields=fieldList(qs, cols);
  const order=orderSql(qs.get('sort'), cols, big);
  const limit=Math.min(Math.max(parseInt(qs.get('limit')||'25', 10)||25, 1), MAX_LIMIT);
  const offset=Math.max(parseInt(qs.get('offset')||'0', 10)||0, 0);
  if(params.length+3>100) pass('too many params');
  const listSt=env.DB.prepare(`SELECT l.id, l.data_json, l.has_big FROM leads_d1 l WHERE l.client_id=? AND ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(cid, ...params, limit, offset);
  let total=countCached(ckey), rows, fresh=false;
  if(total===null){ fresh=true;
    const [list, count]=await env.DB.batch([listSt, env.DB.prepare(`SELECT COUNT(*) AS n FROM leads_d1 l WHERE l.client_id=? AND ${where}`).bind(cid, ...params)]);
    rows=list.results||[]; total=Number(count.results?.[0]?.n||0); countPut(ckey, total);
  }else rows=(await listSt.all()).results||[];
  const objs=await loadRows(env, rows);
  // Last page: a short page, or (with a total counted just now) the total reached. A total from the
  // cache may be a few seconds old, so then only a short page ends the list.
  const last=rows.length<limit || (fresh && offset+rows.length>=total);
  return res({list:objs.map(o=>shape(o, fields, cols)), pageInfo:{totalRows:Math.max(total, offset+rows.length), page:Math.floor(offset/limit)+1, pageSize:limit, isFirstPage:offset===0, isLastPage:last}});
}

async function serveOne(env, deps, pp, cl){
  for(const k of pp.qs.keys()) if(k!=='fields') pass('param '+k);
  const row=await env.DB.prepare(`SELECT id, client_id, data_json, has_big, origin FROM leads_d1 WHERE id=?`).bind(pp.id).first();
  if(!row || !(cl.get(Number(row.client_id))?.ready || row.origin==='d1')) pass('not held');
  const cols=await columns(env, deps, {optional:row.origin==='d1'})||new Map();
  const fields=fieldList(pp.qs, cols);
  const [o]=await loadRows(env, [row]);
  return res(shape(o, fields, cols));
}

async function servePatch(env, deps, bodyStr, cl, mode='off'){
  let parsed; try{ parsed=JSON.parse(bodyStr||'null'); }catch(e){ pass('body'); }
  const many=Array.isArray(parsed);
  const rows=many?parsed:[parsed];
  if(!rows.length || rows.length>100) pass('size');
  for(const r of rows) if(!r || typeof r!=='object' || !Number(r.Id)) pass('no Id');
  const ids=[...new Set(rows.map(r=>Number(r.Id)))];
  const held=new Map(), local=new Set();
  for(const part of chunk(ids, 90)){
    const rs=await env.DB.prepare(`SELECT id, client_id, origin FROM leads_d1 WHERE id IN (${part.map(()=>'?').join(',')})`).bind(...part).all();
    for(const r of rs.results||[]){ held.set(Number(r.id), Number(r.client_id)); if(r.origin==='d1') local.add(Number(r.id)); }
  }
  if(ids.some(id=>!held.has(id) || !(cl.get(held.get(id))?.ready || local.has(id)))) pass('not held');
  // Every lead here created in D1: served even when NocoDB can't give its column list.
  const cols=await columns(env, deps, {optional:mode!=='off' || ids.every(id=>local.has(id))});
  // NocoDB not answering (deps.ncDown): a field its table doesn't have is left out rather than
  // sending the whole edit to a NocoDB that can only fail it — NocoDB itself ignores such a field.
  const down=!!deps.ncDown?.();
  for(const r of rows){
    for(const k of Object.keys(r)){
      if(k==='Id') continue;
      // The dashboard's Edit Lead form always sends the lead's own ClientId: same account → no
      // change, nothing to judge. Moving a lead to another account is still NocoDB's call.
      if(HOT[k]==='client_id'){
        if(String(r[k])===String(held.get(Number(r.Id)))){ delete r[k]; continue; }
        pass('field '+k);
      }
      if(!okName(k)) pass('field '+k);
      if(!cols) continue;
      const c=cols.get(k);
      if(!c && down){ delete r[k]; continue; }
      // A lead created in D1: D1 holds the real copy (NocoDB may not even have it yet), so an edit
      // is never handed to NocoDB — that ended in NocoDB's ERR_DATABASE_OP_FAILED on Edit Lead
      // (2026-12-09). A field NocoDB's table lacks is kept here (NocoDB ignores it when the lead is
      // sent); one NocoDB computes itself is dropped.
      // D1-only: every lead here is D1's — same rule, so no edit is handed to NocoDB to refuse.
      if(local.has(Number(r.Id)) || mode!=='off'){ if(c && (c.computed || c.system)) delete r[k]; continue; }
      if(!c || c.computed || c.system) pass('field '+k);   // NocoDB decides
    }
  }
  const now=iso();
  const st=[];
  for(const r of rows){
    const {Id, ...f}=r;
    const id=Number(Id);
    st.push(...await patchStatements(env, id, {...f, UpdatedAt:now}));
    st.push(enqueue(env, id, held.get(id), 'patch', f));
  }
  for(const part of chunk(st, 80)) await env.DB.batch(part);
  return res(many?rows.map(r=>({Id:Number(r.Id)})):{Id:Number(rows[0].Id)});
}

// NocoDB refused a lead edit sent from the CRM with a server or database error (5xx, 429, no
// answer, or its ERR_DATABASE_OP_FAILED — reads still worked, writes failed, 2026-12-09): the edit is
// kept instead of lost. Leads D1 holds get it in D1 at once; every lead gets it in the outbox, which
// ldDrain sends to NocoDB with backoff, and ldOverlay lays over NocoDB's reads until then. Only rows
// of `clientId` (checked against D1, else read from NocoDB). Returns NocoDB's success shape, or
// null when it can't take the edit (then NocoDB's own error goes back to the page).
export function ldIsRefusal(status, text=''){
  const st=Number(status)||0;
  return st===0 || st===429 || st>=500 || /ERR_DATABASE_OP_FAILED/.test(String(text||''));
}
export async function ldQueueRefused(env, deps, path, bodyStr, clientId){
  if(!env?.DB) return null;
  const pp=ldParsePath(path, deps.leadsTable);
  if(!pp || pp.kind!=='records') return null;
  let parsed; try{ parsed=JSON.parse(bodyStr||'null'); }catch(e){ return null; }
  const many=Array.isArray(parsed), rows=(many?parsed:[parsed]).filter(Boolean);
  const cid=Number(clientId)||0;
  if(!cid || !rows.length || rows.length>100 || rows.some(r=>typeof r!=='object' || !Number(r.Id))) return null;
  if(rows.some(r=>r.ClientId!==undefined && String(r.ClientId)!==String(cid))) return null;   // moving a lead: NocoDB's call
  await ldEnsure(env);
  const ids=[...new Set(rows.map(r=>Number(r.Id)))];
  const held=new Map();
  for(const part of chunk(ids, 90)){
    const rs=await env.DB.prepare(`SELECT id, client_id FROM leads_d1 WHERE id IN (${part.map(()=>'?').join(',')})`).bind(...part).all();
    for(const r of rs.results||[]) held.set(Number(r.id), Number(r.client_id));
  }
  for(const id of ids){
    if(held.has(id)){ if(held.get(id)!==cid) return null; continue; }
    // Not in D1: the lead must be this account's (NocoDB still answers reads when writes fail).
    let o=null; try{ const g=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records/${id}?fields=Id,ClientId`); o=g?.ok?await g.json().catch(()=>null):null; }catch(e){}
    if(!o?.Id || String(o.ClientId)!==String(cid)) return null;
  }
  const now=iso(), st=[];
  for(const r of rows){
    const {Id, ClientId, ...f}=r;
    if(!Object.keys(f).length) continue;
    if(held.has(Number(Id))) st.push(...await patchStatements(env, Number(Id), {...f, UpdatedAt:now}));
    st.push(enqueue(env, Number(Id), cid, 'patch', f));
  }
  for(const part of chunk(st, 80)) await env.DB.batch(part);
  const out=rows.map(r=>({Id:Number(r.Id)}));
  const resp=res(many?out:out[0]);
  resp.headers.set('x-leads-store', 'queued');
  return resp;
}

// One lead request that still had to go to NocoDB (counted per reason; Admin → Fast Leads lists them).
async function ldRecordMiss(env, reason, path){
  await ldEnsure(env);
  await env.DB.prepare(`INSERT INTO leads_d1_misses (reason, n, sample, last_at) VALUES (?,1,?,?) ON CONFLICT(reason) DO UPDATE SET n=n+1, sample=excluded.sample, last_at=excluded.last_at`)
    .bind(String(reason).slice(0, 200), String(path||'').slice(0, 400), iso()).run();
}
// Admin → Fast Leads → "Clear the list": start counting afresh (e.g. after a fix).
export async function ldClearMisses(env){
  await ldEnsure(env);
  const r=await env.DB.prepare(`DELETE FROM leads_d1_misses`).run();
  return Number(r?.meta?.changes||0);
}

export async function ldServe(env, deps, path, method, bodyStr){
  if(!env?.DB || String(env.LEADS_D1_OFF||'')==='1') return null;
  const pp=ldParsePath(path, deps.leadsTable);
  if(!pp || pp.kind==='other') return null;
  const m=String(method||'GET').toUpperCase();
  const mode=await ldMode(env);
  if(mode!=='off' && (m==='POST' || m==='DELETE') && (pp.kind==='records' || pp.kind==='one')){
    const r=await (m==='POST'?serveCreate(env, bodyStr, await clients(env)):serveDelete(env, deps, pp, bodyStr, await clients(env))).catch(e=>{ console.error('[leads-d1] D1-only', m, e?.message||e); return null; });
    if(r) return r;
  }
  if(!(m==='GET' || (m==='PATCH' && pp.kind==='records'))){
    // Not handled in D1 at all (a delete, an add through the passthrough, …): listed with the misses
    // too, so Admin → Fast Leads shows everything that still needs NocoDB. Still goes to NocoDB.
    if(m==='DELETE' || m==='POST' || m==='PATCH') await ldRecordMiss(env, `${m} ${pp.kind}: not handled in D1 yet`, path).catch(()=>{});
    return null;
  }
  const cl=await clients(env);
  // Leads created in D1 (ldCreateLocal) are served for every client; lists only for Fast Leads ones.
  if(!cl.size){
    if(!(pp.kind==='one' || m==='PATCH')) return null;
    if(!_hasLocal) _hasLocal=!!(await env.DB.prepare(`SELECT 1 AS x FROM leads_d1 WHERE origin='d1' LIMIT 1`).first().catch(()=>null));
    if(!_hasLocal) return null;
  }
  const serve=async()=>{
    if(m==='PATCH') return await servePatch(env, deps, bodyStr, cl, mode);
    if(pp.kind==='one') return await serveOne(env, deps, pp, cl);
    return await serveList(env, deps, pp, cl, pp.kind==='count');
  };
  try{
    await ldEnsure(env);
    const unknown=e=>e instanceof Pass && /^unknown field /.test(e.message);
    const said=e=>new Pass(`${e.message} (${_colsLive?'not in NocoDB\'s column list':'column list from the saved copy — NocoDB didn\'t answer'})`);
    try{ return await serve(); }
    catch(e){
      if(!unknown(e)) throw e;
      // A column the app created after D1 last read NocoDB's column list (they are added on demand):
      // read the list again — at most once a minute — and try once more.
      if(Date.now()-_colsRetryAt<60000) throw said(e);
      _colsRetryAt=Date.now(); _cols=null;
      try{ return await serve(); }
      catch(e2){ throw unknown(e2)?said(e2):e2; }
    }
  }catch(e){
    if(!(e instanceof Pass)){ console.error('[leads-d1] serve failed, using NocoDB:', e?.message||e); return null; }
    // A read of a copied (ready) client that D1 can't answer yet: counted in leads_d1_misses — the
    // list of what still needs NocoDB. With LEADS_D1_ONLY=1 it is refused instead of going there.
    const m2=/\(ClientId,eq,(\d+)\)/.exec(decodeURIComponent(String(path||'')));
    const cid=pp.readyClient||(m2&&cl.get(Number(m2[1]))?.ready?Number(m2[1]):0);
    if(!cid) return null;
    const why=String(e.message||'').replace(/\d+/g, '#').slice(0, 120);
    await ldRecordMiss(env, `${m} ${pp.kind}: ${why}`, path).catch(()=>{});
    if(mode==='strict') return res({msg:`Leads are served from D1 only; this request isn't supported there yet (${why})`}, 501);
    return null;
  }
}

// D1-only: a new lead (or several) of an account on Fast Leads, made in D1 and queued for NocoDB.
// Answered as NocoDB would ({Id} / [{Id}]). null → not for D1 (account not copied yet, odd body).
async function serveCreate(env, bodyStr, cl){
  let parsed; try{ parsed=JSON.parse(bodyStr||'null'); }catch(e){ return null; }
  const many=Array.isArray(parsed), rows=(many?parsed:[parsed]).filter(Boolean);
  if(!rows.length || rows.length>100) return null;
  if(rows.some(r=>typeof r!=='object' || r.Id || !cl.get(Number(r.ClientId))?.ready)) return null;
  await ldEnsure(env);
  const out=[];
  for(const r of rows) out.push({Id:(await ldCreateLocal(env, r)).Id});
  const resp=res(many?out:out[0]);
  resp.headers.set('x-leads-store', 'd1');
  return resp;
}
// D1-only: deleting leads of an account on Fast Leads — gone from D1 at once, NocoDB's copy is
// deleted in the background (outbox 'delete'). null → not all of them are D1's to delete.
async function serveDelete(env, deps, pp, bodyStr, cl){
  let ids;
  if(pp.kind==='one') ids=[Number(pp.id)];
  else{ let parsed; try{ parsed=JSON.parse(bodyStr||'null'); }catch(e){ return null; } ids=[].concat(parsed||[]).map(x=>Number(x?.Id)).filter(Boolean); }
  if(!ids.length || ids.length>100) return null;
  await ldEnsure(env);
  const rows=[];
  for(const part of chunk(ids, 90)) rows.push(...((await env.DB.prepare(`SELECT id, client_id, origin, pushed_at, nc_id FROM leads_d1 WHERE id IN (${part.map(()=>'?').join(',')})`).bind(...part).all()).results||[]));
  if(rows.length!==new Set(ids).size || rows.some(r=>!(cl.get(Number(r.client_id))?.ready || r.origin==='d1'))) return null;
  await ldDeleteQueued(env, rows);
  const out=ids.map(Id=>({Id}));
  const resp=res(pp.kind==='one'?out[0]:out);
  resp.headers.set('x-leads-store', 'd1');
  return resp;
}
// Removes leads from D1 and queues NocoDB's copy for deletion (only where NocoDB has one).
async function ldDeleteQueued(env, rows){
  const st=[];
  await deleteLocal(env, rows.map(r=>Number(r.id)));
  for(const r of rows){
    const ncId=r.origin!=='d1'?Number(r.id):Number(r.nc_id)||(r.pushed_at?Number(r.id):0);
    if(ncId) st.push(enqueue(env, Number(r.id), Number(r.client_id), 'delete', {nc_id:ncId}));
  }
  for(const part of chunk(st, 80)) await env.DB.batch(part);
}

// ── mirror what went to NocoDB ───────────────────────────────────────────────────────────────────
export async function ldAfter(env, deps, path, method, bodyStr, response){
  try{
    if(!env?.DB || !response?.ok) return;
    const pp=ldParsePath(path, deps.leadsTable);
    if(!pp || pp.kind==='other' || pp.kind==='count') return;
    const cl=await clients(env);
    if(!cl.size) return;
    const m=String(method||'GET').toUpperCase();
    let body=null; try{ body=bodyStr?JSON.parse(bodyStr):null; }catch(e){}
    if(m==='GET' && pp.kind==='one' && pp.qs.get('fields')===null){
      const o=await response.clone().json().catch(()=>null);
      if(o?.Id && cl.has(Number(o.ClientId))) await ldIngest(env, [o]);
    }
    else if(m==='POST' && pp.kind==='records' && body){
      const sent=[].concat(body);
      const out=[].concat(await response.clone().json().catch(()=>null));
      const now=iso();
      const rows=sent.map((x, i)=>({...x, Id:Number(out[i]?.Id||out[i]?.id||0)})).filter(x=>x.Id && cl.has(Number(x.ClientId)));
      if(!rows.length) return;
      await ldIngest(env, rows.map(x=>({CreatedAt:now, UpdatedAt:now, ...x})), {syncedAt:null});
      await env.DB.batch(rows.map(x=>enqueue(env, x.Id, x.ClientId, 'refresh')));   // pick up NocoDB's defaults / formats
    }
    else if(m==='PATCH' && pp.kind==='records' && body){
      const rows=[].concat(body).filter(x=>x && Number(x.Id));
      const ids=rows.map(x=>Number(x.Id));
      const held=new Set();
      for(const part of chunk(ids, 90)){
        const rs=await env.DB.prepare(`SELECT id FROM leads_d1 WHERE id IN (${part.map(()=>'?').join(',')})`).bind(...part).all();
        for(const r of rs.results||[]) held.add(Number(r.id));
      }
      const st=[];
      for(const r of rows) if(held.has(Number(r.Id))){ const {Id, ...f}=r; st.push(...await patchStatements(env, Number(Id), f)); }
      for(const part of chunk(st, 80)) await env.DB.batch(part);
      _cols=null;   // a new column may have just been created for this write
    }
    else if(m==='DELETE'){
      const ids=pp.kind==='one'?[pp.id]:[].concat(body||[]).map(x=>Number(x?.Id)).filter(Boolean);
      if(ids.length) await deleteLocal(env, ids);
    }
  }catch(e){ console.error('[leads-d1] mirror failed:', e?.message||e); }
}

// ── NocoDB answers, corrected with edits it hasn't got yet ───────────────────────────────────────
// A lead read D1 can't answer itself (a Checkbox / date filter, an unknown param, a client whose
// copy is still being made…) goes to NocoDB. Edits made since then are in D1 and the outbox but not
// in NocoDB yet — while NocoDB is slow or down that can be hours. Without this, a sweep reading
// "(Owner,blank)" from NocoDB saw leads it had just assigned as unassigned again and handed them
// to someone else. So: every pending edit is laid over the rows NocoDB returned, and a row whose
// corrected values no longer match the query's filter is dropped (same meaning as NocoDB's filter).
function leafMatch(row, n){
  const v=row[n.f]; const s=v===null||v===undefined?'':(typeof v==='object'?JSON.stringify(v):String(v));
  const want=n.v===undefined?'':String(n.v);
  switch(n.op){
    case 'blank': return s==='';
    case 'notblank': return s!=='';
    case 'is': return String(want).toLowerCase()==='null' ? (v===null||v===undefined) : undefined;
    case 'isnot': return String(want).toLowerCase()==='null' ? !(v===null||v===undefined) : undefined;
    case 'eq': return s!=='' && (NUM.test(s)&&NUM.test(want) ? Number(s)===Number(want) : s===want);
    case 'neq': return s==='' || (NUM.test(s)&&NUM.test(want) ? Number(s)!==Number(want) : s!==want);
    case 'like': case 'nlike': { const p=want.replace(/^%|%$/g, '').toLowerCase(); const hit=s.toLowerCase().includes(p); return n.op==='like'?hit:(s===''||!hit); }
    case 'gt': case 'lt': case 'gte': case 'lte': case 'ge': case 'le': {
      if(s===''||!NUM.test(s)||!NUM.test(want)) return undefined;
      const a=Number(s), b=Number(want);
      return {gt:a>b, lt:a<b, gte:a>=b, ge:a>=b, lte:a<=b, le:a<=b}[n.op];
    }
  }
  return undefined;                               // an operator we don't evaluate: keep NocoDB's verdict
}
// true / false, or undefined when it can't tell (then NocoDB's answer stands).
function rowMatch(row, n, touched){
  if(n.t==='leaf') return touched.has(n.f) ? leafMatch(row, n) : true;
  const parts=n.items.map(x=>rowMatch(row, x, touched));
  if(parts.includes(undefined)) return undefined;
  return n.t==='and' ? parts.every(Boolean) : parts.some(Boolean);
}
// Pending edits per lead, merged oldest → newest: id → {field:value}.
async function pendingValues(env, ids){
  const m=new Map();
  for(const part of chunk([...new Set(ids.map(Number).filter(Boolean))], 90)){
    const rs=await env.DB.prepare(`SELECT lead_id, fields_json FROM leads_d1_outbox WHERE op='patch' AND status='pending' AND lead_id IN (${part.map(()=>'?').join(',')}) ORDER BY id`).bind(...part).all();
    for(const r of rs.results||[]){
      let f={}; try{ f=JSON.parse(r.fields_json||'{}'); }catch(e){}
      m.set(Number(r.lead_id), {...(m.get(Number(r.lead_id))||{}), ...f});
    }
  }
  return m;
}
export async function ldOverlay(env, deps, path, method, response){
  try{
    if(!env?.DB || !response?.ok || String(method||'GET').toUpperCase()!=='GET') return response;
    const pp=ldParsePath(path, deps.leadsTable);
    if(!pp || (pp.kind!=='records' && pp.kind!=='one')) return response;
    if(!(await clients(env)).size) return response;
    const data=await response.clone().json().catch(()=>null);
    if(!data || typeof data!=='object') return response;
    const rows=pp.kind==='one' ? [data] : (Array.isArray(data.list)?data.list:null);
    if(!rows?.length) return response;
    const pend=await pendingValues(env, rows.map(r=>r?.Id));
    if(!pend.size) return response;
    const fields=pp.qs.get('fields');
    const asked=fields===null?null:new Set(fields.split(',').map(x=>x.trim()).filter(Boolean));
    let ast=null; try{ ast=ldParseWhere(pp.qs.get('where')); }catch(e){ ast=null; }
    const out=[];
    for(const r of rows){
      const p=pend.get(Number(r?.Id));
      if(!p){ out.push(r); continue; }
      const full={...r, ...p};
      if(ast && pp.kind==='records' && rowMatch(full, ast, new Set(Object.keys(p)))===false) continue;
      const shown={...r};
      for(const [k, v] of Object.entries(p)) if(k in r || asked?.has(k) || asked===null) shown[k]=v;
      out.push(shown);
    }
    const body=pp.kind==='one' ? out[0] : {...data, list:out};
    const headers=new Headers(response.headers); headers.set('x-leads-store', 'nocodb+d1');
    return new Response(JSON.stringify(body), {status:response.status, headers});
  }catch(e){
    console.error('[leads-d1] overlay failed:', e?.message||e);
    return response;
  }
}

// ── outbox → NocoDB ──────────────────────────────────────────────────────────────────────────────
async function refreshFromNoco(env, deps, id){
  const ncId=(await ldNcIdsOf(env, [Number(id)])).get(Number(id))||id;
  const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records/${ncId}`);
  if(r.status===404){
    // A lead created in D1 is D1's own (NocoDB may not have it, or have it under another Id): a
    // NocoDB 404 never deletes it.
    const mine=await env.DB.prepare(`SELECT 1 AS x FROM leads_d1 WHERE id=? AND origin='d1'`).bind(id).first().catch(()=>null);
    if(!mine) await deleteLocal(env, [id]);
    return true;
  }
  if(!r.ok) return false;
  const o=await r.json().catch(()=>null);
  if(o?.Id) await ldIngest(env, [o]);
  return true;
}

// Outbox rows that gave up because NocoDB was down or its database failed (not because NocoDB
// judged the lead wrong) go back in the queue, so they reach NocoDB once it works again. Before
// this, the leads created while NocoDB refused writes (2026-12-09) never reached it.
const LD_REVIVE_MS=30*60000;
let _revivedAt=0;
export function ldResetRevive(){ _revivedAt=0; }
export async function ldReviveFailed(env){
  if(!env?.DB) return 0;
  await ldEnsure(env);
  const r=await env.DB.prepare(`UPDATE leads_d1_outbox SET status='pending', tries=0, next_at=?, claim=NULL, claimed_until=NULL
      WHERE status='failed' AND (last_error LIKE '%ERR_DATABASE_OP_FAILED%' OR last_error LIKE 'NocoDB 5%' OR last_error LIKE 'NocoDB 429%'
        OR last_error IN ('network', 'refresh failed', 'retry limit', 'waiting for the lead to reach NocoDB')
        OR last_error LIKE 'NocoDB gave the lead Id%' OR last_error LIKE 'NocoDB already has lead%'
        -- Refused for a column NocoDB lacks: the copy now sends only NocoDB's columns (Phase 4C/5B).
        OR (last_error LIKE 'NocoDB 4%' AND last_error LIKE '%not found%' AND last_error NOT LIKE '%Record%'))`).bind(iso()).run().catch(()=>null);
  const n=Number(r?.meta?.changes||0);
  if(n) console.log('[leads-d1] put', n, 'failed outbox rows back in the queue');
  return n;
}

// The next queued changes to send (up to 50 rows), cheaply: the due, unclaimed rows come from the
// (status, next_at) index (at most 200), then — per lead — only the rows before that lead's first
// row that isn't due / is claimed are kept, so a lead's changes still reach NocoDB in order.
// (The single UPDATE … NOT EXISTS it replaces read the whole queue on every run: 2.2M rows per run,
// 4.5B a day — 68% of all D1 time, the cause of "D1 DB is overloaded", 2026-12-24.)
export async function ldPickDue(env, now, limit=50){
  const cand=(await env.DB.prepare(`SELECT id, lead_id FROM leads_d1_outbox WHERE status='pending' AND next_at<=? AND (claimed_until IS NULL OR claimed_until<?) ORDER BY next_at, id LIMIT 200`).bind(now, now).all()).results||[];
  if(!cand.length) return [];
  const free=new Set(cand.map(r=>Number(r.id)));
  const leads=[...new Set(cand.map(r=>Number(r.lead_id)))];
  const byLead=new Map();
  for(const part of chunk(leads, 90)){
    const rs=(await env.DB.prepare(`SELECT id, lead_id FROM leads_d1_outbox WHERE status='pending' AND lead_id IN (${part.map(()=>'?').join(',')})`).bind(...part).all()).results||[];
    for(const r of rs){ const l=Number(r.lead_id); (byLead.get(l)||byLead.set(l, []).get(l)).push(Number(r.id)); }
  }
  const out=[];
  for(const l of leads){
    for(const id of (byLead.get(l)||[]).sort((a, b)=>a-b)){ if(!free.has(id)) break; out.push(id); }
    if(out.length>=limit) break;
  }
  return out.sort((a, b)=>a-b).slice(0, Math.max(limit, 1));
}
export async function ldDrain(env, deps, {batches=6}={}){
  if(!env?.DB) return {pushed:0};
  if(Date.now()-_revivedAt>=LD_REVIVE_MS){ _revivedAt=Date.now(); await ldReviveFailed(env).catch(()=>{}); }
  // Nothing queued (nobody has Fast Leads on and no lead was created in D1): nothing to do.
  const any=await env.DB.prepare(`SELECT 1 AS x FROM leads_d1_outbox WHERE status='pending' LIMIT 1`).first().catch(()=>null);
  if(!any) return {pushed:0};
  let pushed=0, failed=0;
  // NocoDB marked down: nothing can be sent — don't touch the queue (it only grows reads).
  if(deps.ncDown?.()) return {pushed:0, skipped:'nocodb down'};
  // Scheduled NocoDB copy (nc-copy.js): outside a copy window the queue waits.
  if(deps.copyOpen && !(await deps.copyOpen(env))) return {pushed:0, skipped:'scheduled'};
  for(let b=0;b<batches;b++){
    const nowMs=Date.now(), now=iso(nowMs);
    const claim=Math.random().toString(36).slice(2)+nowMs.toString(36);
    const ids=await ldPickDue(env, now);
    if(!ids.length) break;
    // Claimed only if still free (another drain may have taken some meanwhile).
    for(const part of chunk(ids, 90))
      await env.DB.prepare(`UPDATE leads_d1_outbox SET claim=?, claimed_until=? WHERE id IN (${part.map(()=>'?').join(',')}) AND status='pending' AND (claimed_until IS NULL OR claimed_until<?)`)
        .bind(claim, iso(nowMs+90000), ...part, now).run();
    const rows=(await env.DB.prepare(`SELECT * FROM leads_d1_outbox WHERE claim=? ORDER BY id`).bind(claim).all()).results||[];
    if(!rows.length) break;
    // One merged PATCH per lead, in order; a refresh after it.
    const byLead=new Map();
    for(const r of rows){
      const e=byLead.get(r.lead_id)||{id:Number(r.lead_id), cid:Number(r.client_id), ids:[], fields:{}, refresh:false, create:false, tries:0};
      e.ids.push(r.id); e.tries=Math.max(e.tries, Number(r.tries)||0);
      if(r.op==='delete'){ let f={}; try{ f=JSON.parse(r.fields_json||'{}'); }catch(x){} e.del=Number(f.nc_id)||Number(r.lead_id); }
      else if(r.op==='patch' || r.op==='create'){
        let f={}; try{ f=JSON.parse(r.fields_json||'{}'); }catch(x){}
        Object.assign(e.fields, f);
        if(r.op==='patch'){ e.pfields=e.pfields||{}; Object.assign(e.pfields, f); }
        if(r.op==='create') e.create=true;
      }
      else e.refresh=true;
      byLead.set(r.lead_id, e);
    }
    const leads=[...byLead.values()];
    const done=[], retry=[], bad=[];
    const mode=await ldMode(env);
    // Only fields NocoDB's table has (and doesn't compute) are sent: the rest live in D1 only.
    // Needs NocoDB's live column list; without it the fields go as they are.
    const cols=await columns(env, deps, {optional:true}).catch(()=>null);
    if(cols && _colsLive) for(const e of leads){
      for(const k of Object.keys(e.fields)){ const c=cols.get(k); if(k!=='Id' && k!=='ClientId' && (!c || c.computed || c.system)) delete e.fields[k]; }
      if(e.pfields) for(const k of Object.keys(e.pfields)){ const c=cols.get(k); if(!c || c.computed || c.system) delete e.pfields[k]; }
    }
    // A blank date is sent as empty (null): NocoDB on Postgres refuses '' in a date column
    // (HandoverAt cleared on "back to bot" was sent as '', 2026-12-30). SQLite took it.
    if(cols) for(const e of leads) for(const f of [e.fields, e.pfields]) if(f) for(const k of Object.keys(f)){
      if(f[k]==='' && DATES.has(cols.get(k)?.uidt)) f[k]=null;
    }
    // Deletes (D1-only): NocoDB's copy goes; already gone (404) is fine. Nothing else for that lead.
    for(const e of leads.filter(x=>x.del)){
      const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'DELETE', body:[{Id:e.del}]}).catch(()=>null);
      if(r?.ok || r?.status===404) e.deleted=true;
      else { e.err=r?`NocoDB ${r.status}`:'network'; retry.push(e); }
    }
    for(const e of leads) if(e.del){ e.create=false; e.fields={}; e.refresh=false; }
    // Leads created in D1: NocoDB gets the same lead, same Id (its backup copy), with every edit
    // made since folded in. Never a second lead for a customer NocoDB already has.
    for(const e of leads.filter(x=>x.create && !x.del)){
      const r=await ldPushCreate(env, deps, e).catch(x=>({err:String(x?.message||x)}));
      if(r.ok){ e.pushed=true; e.ncId=r.ncId||e.id; }
      else if(r.retry){ e.err=r.err; retry.push(e); }
      else { e.err=r.err; bad.push(e); await deps.report?.(env, 'Lead created in D1 could not be copied to NocoDB', new Error(r.err), {leadId:e.id, clientId:e.cid}); }
    }
    // Edits of a D1-created lead whose create hasn't reached NocoDB (it failed, or is waiting):
    // they wait too — sent as a PATCH, NocoDB's 404 would read as "lead deleted".
    const unsent=new Set();
    for(const part of chunk(leads.filter(e=>!e.create && !e.del).map(e=>e.id), 90)){
      const rs=await env.DB.prepare(`SELECT id FROM leads_d1 WHERE id IN (${part.map(()=>'?').join(',')}) AND origin='d1' AND pushed_at IS NULL`).bind(...part).all();
      for(const r of rs.results||[]) unsent.add(Number(r.id));
    }
    for(const e of leads) if(!e.create && !e.del && unsent.has(e.id)){ e.err='waiting for the lead to reach NocoDB'; retry.push(e); }
    const patches=leads.filter(e=>!e.create && !unsent.has(e.id) && Object.keys(e.fields).length);
    // A lead created in D1 that NocoDB filed under its own Id: the edit goes to that Id.
    const ncOf=await ldNcIdsOf(env, patches.map(e=>e.id));
    const nid=e=>ncOf.get(e.id)||e.id;
    for(const part of chunk(patches, 50)){
      let r=null;
      try{ r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:part.map(e=>({...e.fields, Id:nid(e)}))}); }catch(x){}
      if(r?.ok){ part.forEach(e=>e.pushed=true); continue; }
      if(!r || r.status>=500 || r.status===429){ part.forEach(e=>{ e.err=r?`NocoDB ${r.status}`:'network'; retry.push(e); }); continue; }
      // 4xx on the batch: find the lead(s) NocoDB refuses, one at a time.
      for(const e of part){
        let one=null;
        try{ one=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:[{...e.fields, Id:nid(e)}]}); }catch(x){}
        if(one?.ok) e.pushed=true;
        else if(!one || one.status>=500 || one.status===429){ e.err=one?`NocoDB ${one.status}`:'network'; retry.push(e); }
        else if(one.status===404){ e.gone=true; }
        else {
          const t=(await one.text().catch(()=>'')).slice(0, 300);
          e.err=`NocoDB ${one.status}: ${t}`;
          // NocoDB's own database failing the write is not a verdict on the edit: try again later.
          if(ldIsRefusal(one.status, t)) retry.push(e); else bad.push(e);
        }
      }
    }
    for(const e of leads){
      if(retry.includes(e) || bad.includes(e)) continue;
      if(e.del){ done.push(e); continue; }
      if(e.gone){
        // A lead created in D1 is D1's own: NocoDB not having it (any more) never deletes it here.
        const own=await env.DB.prepare(`SELECT 1 AS x FROM leads_d1 WHERE id=? AND origin='d1'`).bind(e.id).first().catch(()=>null);
        if(own){ e.err='NocoDB has no copy of this lead (404)'; bad.push(e); continue; }
        await deleteLocal(env, [e.id]); continue;
      }
      if(e.refresh && !(await refreshFromNoco(env, deps, e.id).catch(()=>false))){ e.err='refresh failed'; retry.push(e); continue; }
      done.push(e);
    }
    const st=[];
    for(const e of done){
      st.push(env.DB.prepare(`DELETE FROM leads_d1_outbox WHERE id IN (${e.ids.map(()=>'?').join(',')})`).bind(...e.ids));
      if(e.pushed) st.push(e.ncId
        ? env.DB.prepare(`UPDATE leads_d1 SET nc_synced_at=?, pushed_at=?, nc_id=? WHERE id=?`).bind(iso(), iso(), e.ncId, e.id)
        : env.DB.prepare(`UPDATE leads_d1 SET nc_synced_at=?, pushed_at=? WHERE id=?`).bind(iso(), iso(), e.id));
      pushed++;
    }
    // A bad 'create' must not block later edits of that lead behind it, nor be sent as a PATCH:
    // they fail with it (kept in the outbox, status failed, for a person to look at).
    for(const e of bad) if(e.create) e.ids=[...new Set([...e.ids, ...((await env.DB.prepare(`SELECT id FROM leads_d1_outbox WHERE lead_id=? AND status='pending'`).bind(e.id).all()).results||[]).map(x=>x.id)])];
    for(const e of retry){
      const tries=e.tries+1;
      const status=tries>=MAX_TRIES?'failed':'pending';
      st.push(env.DB.prepare(`UPDATE leads_d1_outbox SET tries=?, status=?, next_at=?, claim=NULL, claimed_until=NULL, last_error=? WHERE id IN (${e.ids.map(()=>'?').join(',')})`)
        .bind(tries, status, iso(Date.now()+Math.min(60, 2**tries)*60000), String(e.err||'').slice(0, 500), ...e.ids));
      if(status==='failed') failed++;
    }
    for(const e of bad){
      st.push(env.DB.prepare(`UPDATE leads_d1_outbox SET status='failed', claim=NULL, claimed_until=NULL, last_error=? WHERE id IN (${e.ids.map(()=>'?').join(',')})`).bind(String(e.err||'').slice(0, 500), ...e.ids));
      failed++;
    }
    for(const part of chunk(st, 80)) await env.DB.batch(part);
    // NocoDB refused these edits for good: put D1 back to what NocoDB really holds.
    // (Not for a lead created in D1: NocoDB has no copy of it, and D1's is the only one.)
    for(const e of bad){
      console.error('[leads-d1] NocoDB refused lead', e.id, e.err);
      if(!e.create){
        await deps.report?.(env, 'NocoDB refused a lead edit — it was not saved there', new Error(e.err||'refused'), {leadId:e.id, clientId:e.cid}).catch?.(()=>{});
        // D1-only: D1 holds the real lead — it keeps the edit; only NocoDB's copy lags.
        if(mode==='off') await refreshFromNoco(env, deps, e.id).catch(()=>{});
      }
    }
    // Gave up after MAX_TRIES (NocoDB's database kept failing): tell the team, D1 keeps the edit.
    for(const e of retry) if(e.tries+1>=MAX_TRIES) await deps.report?.(env, 'A lead edit could not reach NocoDB after many tries', new Error(e.err||'retry limit'), {leadId:e.id, clientId:e.cid})?.catch?.(()=>{});
    if(rows.length<50) break;
  }
  return {pushed, failed};
}

// ── leads created in D1 ──────────────────────────────────────────────────────────────────────────
// New leads are born in D1 for every client: the bot and the CRM never wait on NocoDB for a new
// customer. Ids come from leads_d1_seq, starting far above anything NocoDB has handed out, so a
// D1 Id and a NocoDB Id can never collide; NocoDB gets the same lead with the same Id as its backup
// copy (outbox op 'create', ldDrain).
export const LD_ID_BASE=10000000;
export async function ldNextId(env){
  await ldEnsure(env);
  const r=await env.DB.prepare(`INSERT INTO leads_d1_seq (k, v) VALUES ('leads', ?) ON CONFLICT(k) DO UPDATE SET v=v+1 RETURNING v`).bind(LD_ID_BASE).first();
  const id=Number(r?.v)||0;
  if(!id) throw new Error('no lead id');
  return id;
}
// Saves a new lead in D1 (+ its 'create' for NocoDB) and returns it as NocoDB would ({Id, …}).
export async function ldCreateLocal(env, body){
  if(!body || typeof body!=='object' || Array.isArray(body)) throw new Error('one lead object');
  const cid=Number(body.ClientId)||0;
  if(!cid) throw new Error('ClientId required');
  const id=await ldNextId(env);
  const now=iso();
  const clean={...body}; delete clean.Id;
  for(const k of Object.keys(clean)) if(clean[k]===undefined || !okName(k)) delete clean[k];
  const o={CreatedAt:now, UpdatedAt:now, ...clean, Id:id};
  const st=await rowStatements(env, o, null);
  st.push(env.DB.prepare(`UPDATE leads_d1 SET origin='d1' WHERE id=?`).bind(id));
  st.push(enqueue(env, id, cid, 'create', clean));
  for(const part of chunk(st, 80)) await env.DB.batch(part);
  _dirty=true; _hasLocal=true;
  return o;
}
// The newest lead created in D1 for this client + phone (any Fast Leads state), or null.
export async function ldFindLocal(env, clientId, phone){
  if(!env?.DB || !phone) return null;
  try{
    await ldEnsure(env);
    const row=await env.DB.prepare(`SELECT id, data_json, has_big FROM leads_d1 WHERE client_id=? AND phone=? AND origin='d1' ORDER BY id DESC LIMIT 1`).bind(Number(clientId)||0, String(phone)).first();
    if(!row) return null;
    const [o]=await loadRows(env, [row]);
    return o||null;
  }catch(e){ return null; }
}
// Any lead of this account in D1 whose phone ends with the same 10 digits, whatever its format
// ("+91 97442 50000", "919744250000", "09744250000") — the bot's lookup was exact, so a different
// format looked like a new customer and a second lead was made (2026-12-10). The older NocoDB lead
// wins over a D1-created one. null when D1 has none.
export async function ldFindByPhoneTail(env, clientId, phone){
  const tail=String(phone||'').replace(/\D/g,'').slice(-10);
  if(!env?.DB || tail.length<8 || /^ig:/i.test(String(phone||''))) return null;
  try{
    await ldEnsure(env);
    const norm=`replace(replace(replace(replace(replace(replace(COALESCE(phone,''),' ',''),'-',''),'+',''),'(',''),')',''),'.','')`;
    const row=await env.DB.prepare(`SELECT id, data_json, has_big FROM leads_d1 WHERE client_id=? AND ${norm} LIKE ? ORDER BY (id>=${LD_ID_BASE}), id LIMIT 1`)
      .bind(Number(clientId)||0, '%'+tail).first();
    if(!row) return null;
    const [o]=await loadRows(env, [row]);
    return o||null;
  }catch(e){ return null; }
}
// Removes a lead merged into another (lead-merge.js): its D1 copy and outbox, and NocoDB's copy —
// unless that NocoDB record is one of `keep` (a D1 lead linked to the kept lead's NocoDB record
// must not take it with it).
export async function ldRemoveLead(env, deps, id, keep=[]){
  await ldEnsure(env);
  const row=await env.DB.prepare(`SELECT id, client_id, origin, pushed_at, nc_id FROM leads_d1 WHERE id=?`).bind(Number(id)).first().catch(()=>null);
  const ncId=!row ? Number(id) : row.origin!=='d1' ? Number(id) : Number(row.nc_id)||(row.pushed_at?Number(id):0);
  const keepSet=new Set(keep.map(Number).filter(Boolean));
  // D1-only: gone from D1 now; NocoDB's copy (unless kept) is deleted in the background.
  if(row && await ldMode(env)!=='off'){
    await deleteLocal(env, [Number(id)]);
    if(ncId && !keepSet.has(ncId)) await env.DB.batch([enqueue(env, Number(id), Number(row.client_id), 'delete', {nc_id:ncId})]);
    return;
  }
  if(ncId && !keepSet.has(ncId)){
    const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'DELETE', body:[{Id:ncId}]}).catch(()=>null);
    if(!r || (!r.ok && r.status!==404)) throw new Error(`NocoDB didn't remove lead ${ncId} (${r?r.status:'no answer'}) — tried again next run`);
  }
  await deleteLocal(env, [Number(id)]);
}

// One D1-created lead → NocoDB. {ok} | {retry, err} | {err} (for good).
async function ldPushCreate(env, deps, e){
  const cid=String(e.fields.ClientId||e.cid);
  const body={...e.fields, Id:e.id, ClientId:cid};
  // NocoDB's own database failing the write (ERR_DATABASE_OP_FAILED, 2026-12-09) is not a verdict on
  // the lead: try again later, like an edit. Marking it failed left the lead out of NocoDB for good.
  const answer=async r=>{
    if(r?.ok) return null;
    const t=r?(await r.text().catch(()=>'')).slice(0,300):'';
    if(!r || ldIsRefusal(r.status, t)) return {retry:true, err:r?`NocoDB ${r.status}: ${t}`.trim():'network'};
    return {err:`NocoDB ${r.status}: ${t}`};
  };
  // Send only the edits made since (e.pfields) to a NocoDB lead this one is linked to: that lead may
  // be the customer's older lead, whose own values a new lead's first fields must not overwrite.
  const editLinked=async ncId=>{
    const f={...(e.pfields||{})}; delete f.Id; delete f.ClientId;
    if(!Object.keys(f).length) return {ok:true, ncId};
    const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:[{...f, Id:ncId}]}).catch(()=>null);
    return (await answer(r))||{ok:true, ncId};
  };
  // Already linked to its NocoDB copy (an earlier try).
  const row=await env.DB.prepare(`SELECT nc_id FROM leads_d1 WHERE id=?`).bind(e.id).first().catch(()=>null);
  if(Number(row?.nc_id) && Number(row.nc_id)!==e.id) return await editLinked(Number(row.nc_id));
  // Already there under our Id (an earlier try landed): send the fields as an edit instead.
  const have=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records/${e.id}?fields=Id`).catch(()=>null);
  if(!have || have.status>=500 || have.status===429) return {retry:true, err:have?`NocoDB ${have.status}`:'network'};
  if(have.ok){
    const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:[body]}).catch(()=>null);
    return (await answer(r))||{ok:true, ncId:e.id};
  }
  // NocoDB already has this customer (its copy of this lead from an earlier try that NocoDB filed
  // under its own Id, or an older lead): link to it — never a second lead in NocoDB.
  if(body.Phone){
    const where=encodeURIComponent(`(ClientId,eq,${cid})~and(Phone,eq,${body.Phone})`);
    const f=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${where}&sort=-Id&limit=1&fields=Id`).catch(()=>null);
    if(!f || f.status>=500 || f.status===429) return {retry:true, err:f?`NocoDB ${f.status}`:'network'};
    const old=f.ok?(await f.json().catch(()=>null))?.list?.[0]:null;
    if(old?.Id && Number(old.Id)!==e.id){
      const held=await env.DB.prepare(`SELECT 1 AS x FROM leads_d1 WHERE id=?`).bind(Number(old.Id)).first().catch(()=>null);
      if(held) await deps.report?.(env, 'Two leads for one customer — merge them', new Error(`NocoDB already has lead ${old.Id} for this phone; D1 lead ${e.id} is linked to it`), {leadId:e.id, clientId:e.cid})?.catch?.(()=>{});
      return await editLinked(Number(old.Id));
    }
  }
  const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'POST', body}).catch(()=>null);
  if(r?.ok){
    // NocoDB may file it under its own Id instead of ours (2026-12-08): linked, not a failure.
    const got=Number((await r.clone().json().catch(()=>null))?.Id)||0;
    return {ok:true, ncId:got||e.id};
  }
  return await answer(r);
}

// Where every account stands (Admin → Fast Leads status): copied, still copying, not started, plus
// the lead requests D1 can't answer yet (leads_d1_misses).
export async function ldOverview(env, clientIds=[]){
  await ldEnsure(env);
  const rows=(await env.DB.prepare(`SELECT c.client_id, c.backfill_done_at, c.last_error, (SELECT COUNT(*) FROM leads_d1 l WHERE l.client_id=c.client_id) AS leads FROM leads_d1_clients c`).all()).results||[];
  const by=new Map(rows.map(r=>[Number(r.client_id), r]));
  const accounts=[...new Set((clientIds||[]).map(Number).filter(Boolean))].map(id=>{
    const r=by.get(id);
    return {client_id:id, state:!r?'not started':r.backfill_done_at?'copied':'copying', leads:Number(r?.leads||0), last_error:r?.last_error||''};
  });
  const misses=(await env.DB.prepare(`SELECT reason, n, sample, last_at FROM leads_d1_misses ORDER BY n DESC LIMIT 50`).all()).results||[];
  const outbox=(await env.DB.prepare(`SELECT status, op, COUNT(*) AS n, MIN(created_at) AS oldest FROM leads_d1_outbox GROUP BY status, op`).all()).results||[];
  const failed=(await env.DB.prepare(`SELECT lead_id, client_id, op, last_error, created_at FROM leads_d1_outbox WHERE status='failed' ORDER BY id DESC LIMIT 20`).all()).results||[];
  // Why copies are waiting or failed, grouped (numbers taken out so one cause is one line).
  const reasons=(await env.DB.prepare(`SELECT status, op, last_error, COUNT(*) AS n, MIN(created_at) AS oldest FROM leads_d1_outbox WHERE status IN ('pending','failed') GROUP BY status, op, last_error ORDER BY n DESC LIMIT 400`).all()).results||[];
  const byWhy=new Map();
  for(const r of reasons){
    const why=String(r.last_error||'').replace(/\d{3,}/g, '#').slice(0, 160) || (r.status==='pending'?'not tried yet':'(no error text)');
    const k=`${r.status}|${r.op}|${why}`;
    const cur=byWhy.get(k)||{status:r.status, op:r.op, why, n:0, oldest:r.oldest};
    cur.n+=Number(r.n||0); if(String(r.oldest)<String(cur.oldest)) cur.oldest=r.oldest;
    byWhy.set(k, cur);
  }
  const why=[...byWhy.values()].sort((a,b)=>b.n-a.n).slice(0, 25);
  const count=k=>accounts.filter(a=>a.state===k).length;
  const mode=await ldMode(env);
  return {copied:count('copied'), copying:count('copying'), not_started:count('not started'), accounts, misses, outbox, failed, why, d1_only:mode!=='off', d1_mode:mode, d1_mode_env:String(env.LEADS_D1_ONLY??'')!==''};
}

// Leads D1 holds, by Id (any client state, any origin) — for screens that only need the lead's own
// fields (Chats rows' name / phone / owner), so they don't wait on NocoDB.
export async function ldGetMany(env, clientId, ids){
  const want=[...new Set((ids||[]).map(Number).filter(Boolean))];
  if(!env?.DB || !want.length) return [];
  try{
    await ldEnsure(env);
    const out=[];
    for(const part of chunk(want, 90)){
      const rs=await env.DB.prepare(`SELECT id, data_json, has_big FROM leads_d1 WHERE client_id=? AND id IN (${part.map(()=>'?').join(',')})`).bind(Number(clientId)||0, ...part).all();
      out.push(...await loadRows(env, rs.results||[]));
    }
    return out;
  }catch(e){ return []; }
}

// Leads created in D1 that NocoDB hasn't received yet, matching a Leads-list request of an account
// whose list still comes from NocoDB — so a new lead shows in Leads at once, not after the copy.
// First page only; a row the filter can't be checked on is left out (never shown to someone a
// filter was meant to hide it from).
export async function ldUnsentFor(env, clientId, path, table){
  try{
    if(!env?.DB) return [];
    const pp=ldParsePath(path, table);
    if(!pp || pp.kind!=='records') return [];
    if(Number(pp.qs.get('offset')||0)>0 || Number(pp.qs.get('page')||1)>1) return [];
    let ast=null;
    try{ ast=ldParseWhere(pp.qs.get('where')); }catch(e){ return []; }
    await ldEnsure(env);
    const rs=await env.DB.prepare(`SELECT id, data_json, has_big FROM leads_d1 WHERE client_id=? AND origin='d1' AND pushed_at IS NULL ORDER BY id DESC LIMIT 100`).bind(Number(clientId)||0).all();
    const rows=await loadRows(env, rs.results||[]);
    const leaves=[]; const walk=n=>{ if(!n) return; if(n.t==='leaf') leaves.push(n.f); else n.items.forEach(walk); }; walk(ast);
    const touched=new Set(leaves);
    const hit=rows.filter(o=>!ast || rowMatch(o, ast, touched)===true);
    const raw=pp.qs.get('fields');
    const fields=raw?raw.split(',').map(x=>x.trim()).filter(Boolean):null;
    return hit.map(o=>{ if(!fields) return o; const out={}; for(const f of fields) out[f]=o[f]===undefined?null:o[f]; return out; });
  }catch(e){ return []; }
}

// The Leads list when NocoDB can't answer it: every lead D1 holds for this client (its Fast Leads
// copy, even one still being made, and leads created in D1), plus `extra` rows the caller rebuilt
// elsewhere (the Chats copy) for customers D1 doesn't hold yet — never the newest few alone.
// The request's filter, sort, page and fields are applied here; a row the filter can't be checked
// on is left out (a staff member's own-leads filter never shows someone else's lead).
// Returns {list, pageInfo} or null when D1 has nothing for this client.
export async function ldFallbackList(env, clientId, path, table, extra=[]){
  try{
    if(!env?.DB) return null;
    const pp=ldParsePath(path, table);
    if(!pp || pp.kind!=='records') return null;
    let ast=null;
    try{ ast=ldParseWhere(pp.qs.get('where')); }catch(e){ return null; }
    await ldEnsure(env);
    const rs=await env.DB.prepare(`SELECT id, data_json, has_big FROM leads_d1 WHERE client_id=? ORDER BY id DESC LIMIT 5000`).bind(Number(clientId)||0).all();
    const rows=await loadRows(env, rs.results||[]);
    const have=new Set(rows.map(o=>Number(o?.Id)));
    for(const o of extra||[]) if(o && Number(o.Id) && String(o.ClientId)===String(clientId) && !have.has(Number(o.Id))){ rows.push(o); have.add(Number(o.Id)); }
    if(!rows.length) return null;
    const leaves=[]; const walk=n=>{ if(!n) return; if(n.t==='leaf') leaves.push(n.f); else n.items.forEach(walk); }; walk(ast);
    const touched=new Set(leaves);
    const hit=rows.filter(o=>String(o.ClientId??clientId)===String(clientId) && (!ast || rowMatch(o, ast, touched)===true));
    const keys=String(pp.qs.get('sort')||'-Id').split(',').map(x=>x.trim()).filter(Boolean)
      .map(k=>k.startsWith('-')?{f:k.slice(1), dir:-1}:{f:k.replace(/^\+/, ''), dir:1});
    const val=(o, f)=>{
      const v=o[f]; if(v===null||v===undefined||v==='') return null;
      if(typeof v==='number') return v;
      const s=String(v);
      if(NUM.test(s)) return Number(s);
      const t=Date.parse(s); return Number.isFinite(t) && /\d{4}-\d\d-\d\d/.test(s) ? t : s.toLowerCase();
    };
    hit.sort((a, b)=>{
      for(const {f, dir} of keys){
        const x=val(a, f), y=val(b, f);
        if(x===y) continue;
        if(x===null) return 1;                    // blanks last either way, like NocoDB
        if(y===null) return -1;
        return (x<y?-1:1)*dir;
      }
      return Number(b.Id)-Number(a.Id);
    });
    const limit=Math.min(Math.max(parseInt(pp.qs.get('limit')||'25', 10)||25, 1), 5000);
    const offset=Math.max(parseInt(pp.qs.get('offset')||'0', 10)||0, 0);
    const page=hit.slice(offset, offset+limit);
    const raw=pp.qs.get('fields');
    const fields=raw?raw.split(',').map(x=>x.trim()).filter(Boolean):null;
    const list=page.map(o=>{ if(!fields) return o; const out={}; for(const f of fields) out[f]=o[f]===undefined?null:o[f]; return out; });
    return {list, pageInfo:{totalRows:hit.length, page:Math.floor(offset/limit)+1, pageSize:limit, isFirstPage:offset===0, isLastPage:offset+page.length>=hit.length}};
  }catch(e){ console.error('[leads-d1] fallback list failed:', e?.message||e); return null; }
}

// ── backfill + reconcile ─────────────────────────────────────────────────────────────────────────
export async function ldBackfillStep(env, deps, cid, {pages=20}={}){
  await ldEnsure(env);
  const row=await env.DB.prepare(`SELECT * FROM leads_d1_clients WHERE client_id=?`).bind(cid).first();
  if(!row || row.backfill_done_at) return {done:!!row?.backfill_done_at};
  let after=Number(row.backfill_after)||0, done=false, n=0;
  for(let p=0;p<pages;p++){
    const where=encodeURIComponent(`(ClientId,eq,${cid})~and(Id,gt,${after})`);
    const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${where}&sort=Id&limit=${PAGE}`);
    if(!r.ok){ await env.DB.prepare(`UPDATE leads_d1_clients SET last_error=? WHERE client_id=?`).bind(`backfill: NocoDB ${r.status}`, cid).run(); break; }
    const list=(await r.json().catch(()=>({})))?.list||[];
    if(list.length) n+=await ldIngest(env, list);
    after=Math.max(after, ...list.map(x=>Number(x.Id)||0));
    if(list.length<PAGE){ done=true; break; }
  }
  const now=iso();
  await env.DB.prepare(`UPDATE leads_d1_clients SET backfill_after=?, backfill_done_at=?, reconcile_cursor=COALESCE(reconcile_cursor, ?), last_error=CASE WHEN ? THEN '' ELSE last_error END WHERE client_id=?`)
    .bind(after, done?now:null, iso(msOf(row.enabled_at)-10*60000), done?1:0, cid).run();
  if(done){ _clients=null; }
  return {done, rows:n};
}

// Leads changed in NocoDB since the last pass (newest UpdatedAt first), so edits made outside this
// Worker (NocoDB UI, backend jobs) reach D1 even if the webhook isn't set up or missed one.
export async function ldReconcileStep(env, deps, cid, {pages=5}={}){
  const row=await env.DB.prepare(`SELECT * FROM leads_d1_clients WHERE client_id=?`).bind(cid).first();
  if(!row?.backfill_done_at) return {skipped:true};
  const cols=await columns(env, deps).catch(()=>null);
  if(!cols?.has('UpdatedAt')) return {skipped:true};
  const since=msOf(row.reconcile_cursor)-2*60000;
  let newest=msOf(row.reconcile_cursor), n=0;
  for(let p=0;p<pages;p++){
    const r=await deps.rawFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(`(ClientId,eq,${cid})`)}&sort=-UpdatedAt&limit=${PAGE}&offset=${p*PAGE}`);
    if(!r.ok) break;
    const list=(await r.json().catch(()=>({})))?.list||[];
    const fresh=list.filter(x=>msOf(x.UpdatedAt||x.CreatedAt)>=since);
    if(fresh.length) n+=await ldIngest(env, fresh);
    for(const x of fresh) newest=Math.max(newest, msOf(x.UpdatedAt||x.CreatedAt));
    if(fresh.length<list.length || list.length<PAGE) break;
  }
  await env.DB.prepare(`UPDATE leads_d1_clients SET reconcile_cursor=?, reconcile_at=? WHERE client_id=?`).bind(iso(newest||Date.now()), iso(), cid).run();
  return {rows:n};
}

export async function ldRunCron(env, deps){
  if(!env?.DB) return;
  let list=[];
  try{ list=(await env.DB.prepare(`SELECT client_id, backfill_done_at FROM leads_d1_clients`).all()).results||[]; }catch(e){ return; }
  if(!list.length) return;
  await ldEnsure(env);
  for(const c of list){
    try{
      if(!c.backfill_done_at) await ldBackfillStep(env, deps, Number(c.client_id));
      else await ldReconcileStep(env, deps, Number(c.client_id));
    }catch(e){ if(!(e instanceof Pass)) console.error('[leads-d1] cron client', c.client_id, e?.message||e); }
  }
  await ldDrain(env, deps, {batches:20});
}

// ── NocoDB webhook ───────────────────────────────────────────────────────────────────────────────
export async function ldHandleHook(request, env, deps, ctx){
  const secret=String(env.LEADS_D1_HOOK_SECRET||'');
  if(!secret) return res({error:'Not configured'}, 503);
  const url=new URL(request.url);
  const given=request.headers.get('x-leads-d1-secret')||url.searchParams.get('secret')||'';
  if(given.length!==secret.length || given!==secret) return res({error:'Forbidden'}, 403);
  const p=await request.json().catch(()=>null);
  if(!p) return res({error:'Bad payload'}, 400);
  if(!env.DB) return res({ok:true, ignored:'no db'});
  await ldEnsure(env);
  const data=p.data||{};
  if(data.table_id && data.table_id!==deps.leadsTable) return res({ok:true, ignored:'other table'});
  const rows=[].concat(data.rows||data.records||[], data.previous_rows||[]).filter(r=>r && typeof r==='object');
  const ids=[...new Set(rows.map(r=>Number(r.Id??r.id)).filter(Boolean))].slice(0, 500);
  if(!ids.length) return res({ok:true, queued:0});
  if(/delete/i.test(String(p.type||''))){ await deleteLocal(env, ids); return res({ok:true, deleted:ids.length}); }
  const cl=await clients(env);
  const held=new Map();
  for(const part of chunk(ids, 90)){
    const rs=await env.DB.prepare(`SELECT id, client_id, pushed_at FROM leads_d1 WHERE id IN (${part.map(()=>'?').join(',')})`).bind(...part).all();
    for(const r of rs.results||[]) held.set(Number(r.id), r);
  }
  const st=[], seen=new Set();
  for(const r of rows){
    const id=Number(r.Id??r.id);
    if(!id || seen.has(id)) continue;
    seen.add(id);
    const h=held.get(id);
    const cid=Number(h?.client_id||r.ClientId)||0;
    if(!cl.has(cid)) continue;
    if(h && msOf(h.pushed_at)>Date.now()-15000) continue;   // the echo of our own push
    st.push(enqueue(env, id, cid, 'refresh'));
  }
  for(const part of chunk(st, 80)) await env.DB.batch(part);
  if(st.length){ const job=ldDrain(env, deps).catch(e=>console.error('[leads-d1] hook drain:', e?.message||e)); if(ctx?.waitUntil) ctx.waitUntil(job); else await job; }
  return res({ok:true, queued:st.length});
}

// ── settings (Integrations → ⚡ Fast Leads) ──────────────────────────────────────────────────────
export async function ldStatus(env, cid){
  if(!env?.DB) return {available:false, enabled:false};
  await ldEnsure(env);
  const row=await env.DB.prepare(`SELECT * FROM leads_d1_clients WHERE client_id=?`).bind(cid).first();
  if(!row) return {available:true, enabled:false};
  const [n, ob]=await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM leads_d1 WHERE client_id=?`).bind(cid),
    env.DB.prepare(`SELECT SUM(status='pending') AS pending, SUM(status='failed') AS failed FROM leads_d1_outbox WHERE client_id=?`).bind(cid),
  ]);
  return {
    available:true, enabled:true, locked:true,
    enabled_at:row.enabled_at, enabled_by:row.enabled_by,
    ready:!!row.backfill_done_at, ready_at:row.backfill_done_at||null,
    leads:Number(n.results?.[0]?.n||0),
    sync:{pending:Number(ob.results?.[0]?.pending||0), failed:Number(ob.results?.[0]?.failed||0), last_check:row.reconcile_at||null, live:!!env.LEADS_D1_HOOK_SECRET},
    last_error:row.last_error||'',
  };
}

export async function ldEnable(env, cid, by){
  await ldEnsure(env);
  await env.DB.prepare(`INSERT OR IGNORE INTO leads_d1_clients (client_id, enabled_at, enabled_by) VALUES (?,?,?)`).bind(Number(cid), iso(), String(by||'').slice(0, 200)).run();
  _clients=null;
}

// ── Fast Leads for every account (staged) ─────────────────────────────────────────────────────────
// Switches Fast Leads on for accounts that haven't got it, a few at a time: never more than
// `maxCopying` accounts in their first copy at once, so NocoDB isn't hit by every account's
// backfill together. Run from the 15-minute cron with the ids of every account (the D1 Clients
// copy); new accounts are picked up the same way. LEADS_D1_AUTO=0 stops it (LEADS_D1_OFF=1 still
// switches all of Fast Leads off).
export async function ldAutoEnableStep(env, clientIds, {maxCopying=Number(env?.LEADS_D1_MAX_COPYING)||20}={}){
  if(!env?.DB || String(env.LEADS_D1_OFF||'')==='1' || String(env.LEADS_D1_AUTO||'')==='0') return {enabled:[]};
  await ldEnsure(env);
  const rows=(await env.DB.prepare(`SELECT client_id, backfill_done_at FROM leads_d1_clients`).all()).results||[];
  const on=new Set(rows.map(r=>Number(r.client_id)));
  const copying=rows.filter(r=>!r.backfill_done_at).length;
  const room=Math.max(0, maxCopying-copying);
  const next=[...new Set((clientIds||[]).map(Number).filter(n=>n>0 && !on.has(n)))].sort((a,b)=>a-b).slice(0, room);
  for(const cid of next) await ldEnable(env, cid, 'auto-rollout');
  return {enabled:next, waiting:Math.max(0, new Set((clientIds||[]).map(Number)).size-on.size-next.length)};
}

// ── Health checks (Phase 5A): an account's leads straight from D1 ───────────────────────────────
// Is this account's lead copy complete (Fast Leads ready)? Then D1 holds its real leads.
export async function ldClientReady(env, clientId){
  if(!env?.DB) return false;
  try{ return !!(await env.DB.prepare(`SELECT backfill_done_at FROM leads_d1_clients WHERE client_id=?`).bind(Number(clientId)||0).first())?.backfill_done_at; }catch(e){ return false; }
}
// The newest `limit` leads of a ready account (newest Id first), or null when D1 doesn't hold them.
export async function ldRecent(env, clientId, limit=200){
  if(!await ldClientReady(env, clientId)) return null;
  try{
    const rs=await env.DB.prepare(`SELECT id, data_json, has_big FROM leads_d1 WHERE client_id=? ORDER BY id DESC LIMIT ?`).bind(Number(clientId), Number(limit)||200).all();
    return await loadRows(env, rs.results||[]);
  }catch(e){ return null; }
}
// Phones (last 10 digits) on more than one lead of a ready account: {leads, dupPhones, dupLeads}, or null.
export async function ldDuplicatePhones(env, clientId){
  if(!await ldClientReady(env, clientId)) return null;
  try{
    const norm=`substr(replace(replace(replace(replace(replace(replace(COALESCE(phone,''),' ',''),'-',''),'+',''),'(',''),')',''),'.',''), -10)`;
    const tot=await env.DB.prepare(`SELECT COUNT(*) AS n FROM leads_d1 WHERE client_id=?`).bind(Number(clientId)).first();
    const d=await env.DB.prepare(`SELECT COUNT(*) AS phones, COALESCE(SUM(n),0) AS leads FROM (SELECT ${norm} AS k, COUNT(*) AS n FROM leads_d1 WHERE client_id=? AND length(${norm})>=7 GROUP BY k HAVING COUNT(*)>1)`).bind(Number(clientId)).first();
    return {leads:Number(tot?.n)||0, dupPhones:Number(d?.phones)||0, dupLeads:Number(d?.leads)||0};
  }catch(e){ return null; }
}
// What of this account still waits to reach NocoDB (its background copy).
export async function ldCopyQueue(env, clientId){
  if(!env?.DB) return null;
  try{
    const r=await env.DB.prepare(`SELECT SUM(status='pending') AS pending, SUM(status='failed') AS failed, MIN(CASE WHEN status='pending' THEN created_at END) AS oldest FROM leads_d1_outbox WHERE client_id=?`).bind(Number(clientId)).first();
    return {pending:Number(r?.pending)||0, failed:Number(r?.failed)||0, oldest:r?.oldest||null};
  }catch(e){ return null; }
}
