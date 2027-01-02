import {isolateOnce} from './isolate-once.js';
// ── ⚡ Fast Ecom (D1 primary for ecommerce orders/products) ──────────────────────────────────────
// For a client with Fast Ecom on, D1 is the primary store of their ecommerce rows and NocoDB is the
// backup: every read is answered from D1 and every write goes to D1 first, then is copied to NocoDB
// (outbox, in order per row, retried). Orders and products keep working while NocoDB is slow or down.
//
// Clients without it are untouched: ecServe returns null ("not mine") and the request goes to
// NocoDB exactly as before. On for new signups (signup_flow v2); existing clients switch it on in
// Ecom → Settings. It cannot be switched off from the app (rows created in D1 have D1 ids; NocoDB's
// copies have their own ids, recorded in nocodb_id / the fast_ecom_id column).
//
// Wiring (worker.js; this file imports nothing from it):
//   ecServe(env, deps, path, method, body) — from ncFetch, before NocoDB. Returns a NocoDB-shaped
//       Response for an "on" client's rows, or null.
//   ecAfter(env, deps, path, method, body, res) — after a request that went to NocoDB: while a
//       client is being copied ("backfilling"), its writes are mirrored into D1 so nothing is missed.
//   ecEnable(env, deps, clientId, kind, tableId, by) — starts the copy for an existing client.
//   ecRunCron(env, deps) — copy steps, switch-over, outbox → NocoDB.
// deps = { rawFetch(env, path, {method, body, timeoutMs}) → Response (straight to NocoDB),
//          ensureColumn(env, tableId, name) → bool (optional), onFailed(env, outboxRow, res) (optional) }
//
// Supported NocoDB request shapes (everything the Worker sends for these tables — see the audit in
// SETUP.md "Fast Ecom"): GET list with where (eq, neq, like, gt, gte, lt, lte, in; ~and / ~or and
// parenthesised groups), sort, fields, limit, offset; GET one by id; POST/PATCH (object or array);
// DELETE (array of {Id}). A list query without a top-level (client_id,eq,X) is not answered here.

// 📦 Catalogue (Travel Agency module — travel-agency.html) uses the same store for its ta_* tables:
// D1 primary for every account that has the module, switched on automatically (worker.js
// catalogueD1Sweep / POST /catalogue/fast-store). For these kinds a request this file can't
// answer for an "on" account is refused rather than sent to the NocoDB backup, so the two never
// split (see strict below).
export const EC_CATALOGUE_KINDS={packages:'ta_packages', bookings:'ta_bookings', cases:'ta_cases', itineraries:'ta_itineraries',
  umrah_groups:'ta_umrah_groups', cars:'ta_cars', car_bookings:'ta_car_bookings', visas:'ta_visas', group_fares:'ta_group_fares', special_fares:'ta_special_fares'};
const CATALOGUE=new Set(Object.values(EC_CATALOGUE_KINDS));
// ✉️ Email Marketing's shared tables (rows scoped by client_id, like orders).
export const EC_EMAIL_KINDS={campaigns:'email_campaigns', sends:'email_sends'};
export const EC_KINDS=['orders','products', ...CATALOGUE, ...Object.values(EC_EMAIL_KINDS)];
// Dedicated tables: a NocoDB table that belongs to ONE account (📅 Appointments' own tables, or an
// account's own ecom/email table set in *_table_ids). Kind "dt:<tableId>" — one kind per table, so
// row ids never collide across tables — and the account is the table's owner (the one
// ecom_d1_clients row of that kind), so a request needs no (client_id,eq,…) filter. Always strict,
// like Catalogue: an "on" table never falls through to the NocoDB backup.
export const ecDedicatedKind=tableId=>`dt:${tableId}`;
export const ecIsDedicated=kind=>/^dt:[A-Za-z0-9_]+$/.test(String(kind||''));
const MAX_ROW_JSON=1_900_000;                      // D1 rows top out at 2 MB
export const EC_FIRST_ID=1_000_000_000;            // ids of rows created in D1 start here (NocoDB's never get near)
const DEFAULT_LIMIT=25, MAX_LIMIT=1000, MAX_TRIES=12;
const COPY_PAGE=200, COPY_PAGES_PER_RUN=25, SWITCH_AFTER_MS=2*60*1000, CACHE_MS=60*1000;
const SYS=new Set(['Id','CreatedAt','UpdatedAt']);

export const EC_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS ecom_d1_rows (kind TEXT NOT NULL, id INTEGER NOT NULL, client_id TEXT NOT NULL, table_id TEXT NOT NULL, nocodb_id INTEGER, data_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, id))`,
  `CREATE INDEX IF NOT EXISTS idx_ecom_d1_rows_client ON ecom_d1_rows(kind, client_id, deleted, id)`,
  `CREATE TABLE IF NOT EXISTS ecom_d1_clients (client_id TEXT NOT NULL, kind TEXT NOT NULL, table_id TEXT NOT NULL, state TEXT NOT NULL, enabled_at TEXT NOT NULL, enabled_by TEXT NOT NULL DEFAULT '', copy_pass INTEGER NOT NULL DEFAULT 1, copy_offset INTEGER NOT NULL DEFAULT 0, copy_done_at TEXT, switched_at TEXT, last_error TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, kind))`,
  `CREATE TABLE IF NOT EXISTS ecom_d1_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, row_id INTEGER NOT NULL, client_id TEXT NOT NULL, table_id TEXT NOT NULL, op TEXT NOT NULL, fields_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, claimed_until INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_ecom_d1_outbox_due ON ecom_d1_outbox(status, next_at)`,
  `CREATE INDEX IF NOT EXISTS idx_ecom_d1_outbox_row ON ecom_d1_outbox(kind, row_id, status)`,
  `CREATE TABLE IF NOT EXISTS ecom_d1_seq (kind TEXT PRIMARY KEY, next_id INTEGER NOT NULL)`,
];
const _ready=isolateOnce(async env=>{
  for(const s of EC_SCHEMA) await env.DB.prepare(s).run();
  // late_copy: a table switched to D1 before its copy from NocoDB could start (NocoDB not answering)
  // — the older NocoDB rows are added in the background later (ecLateCopyStep).
  await env.DB.prepare(`ALTER TABLE ecom_d1_clients ADD COLUMN late_copy INTEGER NOT NULL DEFAULT 0`).run().catch(()=>{});
  return true;
});
let _mode=null, _modeAt=0;
// ── D1 only for module tables (Phase 5B) ─────────────────────────────────────────────────────────
// 'on' (default): for an account whose table is on D1, a request D1 can't answer is refused (as
// Catalogue and Appointments always were) instead of reading/writing the NocoDB backup — a save
// there would look lost. 'off': orders / products / email fall back to NocoDB as before.
// Admin → Tools → Module tables switches it (ecom_d1_settings 'd1_only'); env MODULES_D1_ONLY wins.
export async function ecMode(env){
  const e=String(env?.MODULES_D1_ONLY??'');
  if(e==='0') return 'off';
  if(e==='1') return 'on';
  if(!env?.DB) return 'off';
  if(_mode && Date.now()-_modeAt<30000) return _mode;
  let v=null; try{ v=await env.DB.prepare(`SELECT v FROM ecom_d1_settings WHERE k='d1_only'`).first(); }catch(x){}
  _mode=v && Number(v.v)===0?'off':'on'; _modeAt=Date.now();
  return _mode;
}
export async function ecSetMode(env, on){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ecom_d1_settings (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`).run();
  await env.DB.prepare(`INSERT INTO ecom_d1_settings (k, v) VALUES ('d1_only', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(on?1:0).run();
  _mode=null;
  return ecMode(env);
}
export function _resetEcMode(){ _mode=null; _modeAt=0; }
export function ecEnsure(env){
  if(!env?.DB) return Promise.resolve(false);
  return _ready(env).catch(e=>{ console.error('[fast-ecom] schema', e?.message||e); return false; });
}
// Per-isolate cache of the clients table: table ids that matter at all (so every other NocoDB call
// costs nothing) and each client's state.
let _cache=null, _cacheAt=0;
export function _resetFastEcom(){ _ready.reset(); _cache=null; _cacheAt=0; }
async function clients(env, fresh=false){
  if(!fresh && _cache && Date.now()-_cacheAt<CACHE_MS) return _cache;
  const c={tables:new Map(), state:new Map(), owner:new Map()};
  try{
    if(await ecEnsure(env)){
      const {results}=await env.DB.prepare(`SELECT client_id, kind, table_id, state FROM ecom_d1_clients`).all();
      for(const r of results||[]){
        c.tables.set(String(r.table_id), r.kind);
        c.state.set(`${r.client_id}|${r.kind}`, {state:r.state, table_id:String(r.table_id)});
        if(ecIsDedicated(r.kind)) c.owner.set(r.kind, String(r.client_id));
      }
    }
  }catch(e){}
  _cache=c; _cacheAt=Date.now();
  return c;
}
export async function ecState(env, clientId, kind){ return (await clients(env)).state.get(`${clientId}|${kind}`)?.state||'off'; }
export async function ecIsOn(env, clientId, kind){ return (await ecState(env, clientId, kind))==='on'; }
// A table this store knows: {kind, owner}. owner = the one account a dedicated table belongs to ('' for
// shared tables, whose rows carry client_id). null = not one of ours. Used by the tenant guard.
export async function ecTableInfo(env, tableId){
  if(!env?.DB) return null;
  const c=await clients(env), kind=c.tables.get(String(tableId));
  return kind?{kind, owner:c.owner.get(kind)||''}:null;
}

// ── NocoDB request parsing ───────────────────────────────────────────────────────────────────────
export function ecParsePath(path){
  const m=String(path).match(/^api\/v2\/tables\/([A-Za-z0-9_]+)\/records(?:\/(\d+))?(?:\?(.*))?$/);
  if(!m) return null;
  return {tableId:m[1], id:m[2]?Number(m[2]):null, qs:new URLSearchParams(m[3]||'')};
}
// where grammar: expr := term (('~and'|'~or') term)* ; term := '(' field ',' op ',' value ')' | '(' expr ')'
export function ecParseWhere(s){
  s=String(s||'').trim();
  if(!s) return null;
  let i=0;
  const fail=()=>{ throw new Error('unsupported where: '+s); };
  function expr(){
    const items=[term()]; const ops=[];
    while(i<s.length){
      if(s.startsWith('~and', i)){ ops.push('and'); i+=4; }
      else if(s.startsWith('~or', i)){ ops.push('or'); i+=3; }
      else break;
      items.push(term());
    }
    if(!ops.length) return items[0];
    if(ops.every(o=>o===ops[0])) return {op:ops[0], items};
    fail();                                  // mixed ~and/~or without parentheses
  }
  function term(){
    if(s[i]!=='(') fail();
    if(s[i+1]==='('){ i++; const e=expr(); if(s[i]!==')') fail(); i++; return e; }
    // leaf: find the matching ')' — values never contain parentheses here (ecomSanitizeFilterValue)
    const end=s.indexOf(')', i);
    if(end<0) fail();
    const inner=s.slice(i+1, end); i=end+1;
    const a=inner.indexOf(','), b=inner.indexOf(',', a+1);
    if(a<0||b<0) fail();
    return {field:inner.slice(0,a).trim(), cmp:inner.slice(a+1,b).trim(), value:inner.slice(b+1)};
  }
  const tree=expr();
  if(i!==s.length) fail();
  return tree;
}
// The client a list query is about: a top-level (client_id,eq,X) leaf.
export function ecWhereClient(tree){
  if(!tree) return null;
  if(tree.field) return tree.field==='client_id'&&tree.cmp==='eq'?String(tree.value):null;
  if(tree.op==='and') for(const t of tree.items){ if(t.field==='client_id'&&t.cmp==='eq') return String(t.value); }
  return null;
}
const col=f=>f==='Id'?'id':f==='client_id'?'client_id':f==='CreatedAt'?'created_at':f==='UpdatedAt'?'updated_at':`json_extract(data_json, '$."${String(f).replace(/[^A-Za-z0-9_ ]/g,'')}"')`;
function sqlOf(tree, args){
  if(tree.items) return '('+tree.items.map(t=>sqlOf(t, args)).join(tree.op==='and'?' AND ':' OR ')+')';
  const c=col(tree.field), v=tree.value;
  switch(tree.cmp){
    case 'eq':  args.push(String(v)); return `CAST(${c} AS TEXT)=?`;
    case 'neq': args.push(String(v)); return `(${c} IS NULL OR CAST(${c} AS TEXT)<>?)`;
    case 'like':args.push(v.includes('%')?v:`%${v}%`); return `CAST(${c} AS TEXT) LIKE ?`;
    case 'gt': case 'gte': case 'lt': case 'lte': {
      const op={gt:'>', gte:'>=', lt:'<', lte:'<='}[tree.cmp];
      if(isNaN(Number(v))){ args.push(String(v)); return `CAST(${c} AS TEXT)${op}?`; }
      args.push(Number(v)); return `(${c} IS NOT NULL AND CAST(${c} AS REAL)${op}?)`;
    }
    case 'in': { const vals=String(v).split(',').map(x=>x.trim()).filter(x=>x!==''); if(!vals.length) return '0'; args.push(...vals); return `CAST(${c} AS TEXT) IN (${vals.map(()=>'?').join(',')})`; }
    default: throw new Error('unsupported comparison: '+tree.cmp);
  }
}
function orderBy(sort){
  const parts=String(sort||'').split(',').map(x=>x.trim()).filter(Boolean);
  if(!parts.length) return 'id ASC';
  return parts.map(p=>{ const desc=p.startsWith('-'); const f=desc?p.slice(1):p; return `${col(f)} ${desc?'DESC':'ASC'}`; }).join(', ')+', id ASC';
}
export function ecToRecord(r){
  let d={}; try{ d=JSON.parse(r.data_json||'{}'); }catch(e){}
  return {Id:Number(r.id), ...d, client_id:r.client_id, CreatedAt:r.created_at, UpdatedAt:r.updated_at};
}
const pick=(rec, fields)=>{ if(!fields) return rec; const o={Id:rec.Id}; for(const f of fields) if(f in rec) o[f]=rec[f]; return o; };
const strip=o=>{ const d={}; for(const [k,v] of Object.entries(o||{})) if(!SYS.has(k)) d[k]=v; return d; };
const resp=(obj, status=200)=>new Response(JSON.stringify(obj), {status, headers:{'Content-Type':'application/json'}});
const nowIso=()=>new Date().toISOString();

async function rowById(env, kind, id){
  return env.DB.prepare(`SELECT * FROM ecom_d1_rows WHERE kind=? AND id=?`).bind(kind, Number(id)).first();
}
async function nextIds(env, kind, n){
  await env.DB.prepare(`INSERT OR IGNORE INTO ecom_d1_seq (kind, next_id) VALUES (?, ?)`).bind(kind, EC_FIRST_ID).run();
  const r=await env.DB.prepare(`UPDATE ecom_d1_seq SET next_id=next_id+? WHERE kind=? RETURNING next_id`).bind(n, kind).first();
  const end=Number(r.next_id);
  return Array.from({length:n}, (_, k)=>end-n+k);
}
async function enqueue(env, kind, row, op, fields){
  await env.DB.prepare(`INSERT INTO ecom_d1_outbox (kind, row_id, client_id, table_id, op, fields_json, next_at, created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(kind, Number(row.id), String(row.client_id), String(row.table_id), op, JSON.stringify(fields||{}), Date.now(), Date.now()).run();
}

// ── Serving (D1 primary) ─────────────────────────────────────────────────────────────────────────
// opts.clientId: the signed-in account (the dashboard's /nocodb/* passthrough) — its requests may
// only read or change that account's own rows here.
const tooBig=data=>JSON.stringify(data).length>MAX_ROW_JSON;
const TOO_BIG={msg:'This record is too large to save (over 1.9 MB) — use photo/PDF links instead of pasting files into it.'};
export async function ecServe(env, deps, path, method, bodyStr, opts={}){
  let strict=false;
  try{
    if(!env?.DB) return null;
    const p=ecParsePath(path);
    if(!p) return null;
    const cl=await clients(env);
    const kind=cl.tables.get(p.tableId);
    if(!kind) return null;                                            // not a Fast Ecom table at all
    const on=cid=>cl.state.get(`${cid}|${kind}`)?.state==='on';
    const asClient=opts.clientId!=null?String(opts.clientId):null;
    const ded=ecIsDedicated(kind), owner=ded?cl.owner.get(kind)||null:null;
    // Another account's dedicated table: never served, never passed through.
    if(ded && asClient && owner && asClient!==owner && on(owner)) return resp({msg:'Record not found'}, 404);
    // Catalogue / dedicated tables: for an account that is on, never fall through to the NocoDB backup.
    strict=(CATALOGUE.has(kind)||ded||await ecMode(env)!=='off') && !!(ded?owner:asClient) && on(ded?owner:asClient);
    const refuse=(msg, status=400)=>strict?resp({msg, error:msg}, status):null;
    const m=String(method||'GET').toUpperCase();
    let body=null; try{ body=bodyStr?JSON.parse(bodyStr):null; }catch(e){ return refuse('The request body is not valid JSON.'); }

    if(m==='GET' && p.id!=null){
      const r=await rowById(env, kind, p.id);
      if(r && asClient && String(r.client_id)!==asClient && (on(r.client_id)||strict)) return resp({msg:'Record not found'}, 404);
      if(!r || !on(r.client_id)) return strict?resp({msg:'Record not found'}, 404):null;
      if(r.deleted) return resp({msg:'Record not found'}, 404);
      const f=p.qs.get('fields'); return resp(pick(ecToRecord(r), f?f.split(',').map(x=>x.trim()):null));
    }
    if(m==='GET'){
      let tree; try{ tree=ecParseWhere(p.qs.get('where')); }catch(e){ console.error('[fast-ecom]', e.message); return refuse('This filter is not supported.'); }
      const cid=ded?owner:ecWhereClient(tree);
      if(!ded && asClient && cid && cid!==asClient && (on(cid)||strict)) return resp({msg:'client_id mismatch'}, 403);
      if(!cid) return refuse('A list must be filtered by (client_id,eq,…).');
      if(!on(cid)) return null;
      const args=[kind, p.tableId];
      const cond=tree?sqlOf(tree, args):'1';
      const limit=Math.max(1, Math.min(MAX_LIMIT, parseInt(p.qs.get('limit')||DEFAULT_LIMIT, 10)||DEFAULT_LIMIT));
      const offset=Math.max(0, parseInt(p.qs.get('offset')||'0', 10)||0);
      const base=`FROM ecom_d1_rows WHERE kind=? AND table_id=? AND deleted=0 AND ${cond}`;
      const {results}=await env.DB.prepare(`SELECT * ${base} ORDER BY ${orderBy(p.qs.get('sort'))} LIMIT ? OFFSET ?`).bind(...args, limit, offset).all();
      const total=Number((await env.DB.prepare(`SELECT COUNT(*) AS n ${base}`).bind(...args).first())?.n||0);
      const f=p.qs.get('fields'); const fields=f?f.split(',').map(x=>x.trim()).filter(Boolean):null;
      return resp({list:(results||[]).map(r=>pick(ecToRecord(r), fields)),
        pageInfo:{totalRows:total, page:Math.floor(offset/limit)+1, pageSize:limit, isFirstPage:offset===0, isLastPage:offset+limit>=total}});
    }
    if(m==='POST' && p.id==null){
      const rows=[].concat(body||[]);
      if(!rows.length) return refuse('Nothing to save.');
      const cid=ded?owner:String(rows[0]?.client_id??'');
      if(!ded && asClient && rows.some(x=>String(x?.client_id??'')!==asClient) && (on(cid)||strict)) return resp({msg:'client_id mismatch'}, 403);
      if(ded){ if(!cid || !on(cid)) return null; }
      else if(!cid || !on(cid) || rows.some(x=>String(x?.client_id??'')!==cid)) return refuse('Every row must carry this account\'s client_id.');
      if(rows.some(x=>tooBig(strip(x)))) return resp(TOO_BIG, 413);
      const ids=await nextIds(env, kind, rows.length);
      const t=nowIso();
      for(let k=0; k<rows.length; k++){
        const data=strip(rows[k]);
        const row={id:ids[k], client_id:cid, table_id:p.tableId};
        await env.DB.prepare(`INSERT INTO ecom_d1_rows (kind, id, client_id, table_id, data_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`)
          .bind(kind, ids[k], cid, p.tableId, JSON.stringify(data), t, t).run();
        await enqueue(env, kind, row, 'insert', data);
      }
      await drainAfter(env, deps, kind, ids, opts);
      return resp(Array.isArray(body)?ids.map(Id=>({Id})):{Id:ids[0]});
    }
    if((m==='PATCH'||m==='DELETE') && p.id==null){
      const items=[].concat(body||[]).filter(x=>x&&x.Id!=null);
      if(!items.length) return refuse('No Id given.');
      const found=[];
      for(const it of items){ const r=await rowById(env, kind, it.Id); if(!r) return strict?resp({msg:'Record not found'}, 404):null; found.push(r); }
      if(asClient && found.some(r=>String(r.client_id)!==asClient) && (strict||found.some(r=>on(r.client_id)))) return resp({msg:'Record not found'}, 404);
      if(found.some(r=>!on(r.client_id))) return refuse('Record not found', 404);
      if(m==='PATCH'){
        if(strict && found.some(r=>r.deleted)) return resp({msg:'Record not found'}, 404);
        for(let k=0; k<items.length; k++){
          let cur={}; try{ cur=JSON.parse(found[k].data_json||'{}'); }catch(e){}
          if(tooBig({...cur, ...strip(items[k])})) return resp(TOO_BIG, 413);
        }
      }
      const t=nowIso();
      for(let k=0; k<items.length; k++){
        const r=found[k];
        if(m==='PATCH'){
          const fields=strip(items[k]);
          let cur={}; try{ cur=JSON.parse(r.data_json||'{}'); }catch(e){}
          await env.DB.prepare(`UPDATE ecom_d1_rows SET data_json=?, updated_at=? WHERE kind=? AND id=?`).bind(JSON.stringify({...cur, ...fields}), t, kind, r.id).run();
          if(!r.deleted) await enqueue(env, kind, r, 'update', fields);
        }else if(!r.deleted){
          await env.DB.prepare(`UPDATE ecom_d1_rows SET deleted=1, updated_at=? WHERE kind=? AND id=?`).bind(t, kind, r.id).run();
          await enqueue(env, kind, r, 'delete', {});
        }
      }
      await drainAfter(env, deps, kind, found.map(r=>Number(r.id)), opts);
      return resp(Array.isArray(body)?items.map(x=>({Id:Number(x.Id)})):{Id:Number(items[0].Id)});
    }
    return strict?resp({msg:'This request is not supported.'}, 400):null;
  }catch(e){
    // Never break a request over Fast Ecom itself — but for an "on" client, falling back to NocoDB
    // would read/write the backup, so this is logged loudly. Catalogue (strict) gets an error
    // instead: a write landing only in the backup would look lost.
    console.error('[fast-ecom] serve failed:', e?.message||e, method, String(path).split('?')[0]);
    return strict?resp({msg:'Saving to the database failed — please try again.'}, 503):null;
  }
}

// ── While copying an existing client: mirror their NocoDB writes into D1 ─────────────────────────
export async function ecAfter(env, deps, path, method, bodyStr, res){
  try{
    if(!env?.DB || !res?.ok) return;
    const m=String(method||'GET').toUpperCase();
    if(m==='GET') return;
    const p=ecParsePath(path); if(!p || p.id!=null) return;
    const cl=await clients(env);
    const kind=cl.tables.get(p.tableId); if(!kind) return;
    const copying=cid=>cl.state.get(`${cid}|${kind}`)?.state==='backfilling';
    const owner=ecIsDedicated(kind)?cl.owner.get(kind)||null:null;
    let body=null; try{ body=bodyStr?JSON.parse(bodyStr):null; }catch(e){ return; }
    const items=[].concat(body||[]);
    if(m==='POST'){
      const out=[].concat(await res.clone().json().catch(()=>[]));
      for(let k=0; k<items.length; k++){
        const cid=owner||String(items[k]?.client_id??''); const id=Number(out[k]?.Id);
        if(!copying(cid) || !id) continue;
        await upsertCopy(env, kind, p.tableId, {...items[k], Id:id}, true, owner);
      }
    }else if(m==='PATCH'){
      for(const it of items){
        if(it?.Id==null) continue;
        const r=await rowById(env, kind, it.Id);
        if(r && copying(r.client_id)){ let cur={}; try{ cur=JSON.parse(r.data_json||'{}'); }catch(e){} await env.DB.prepare(`UPDATE ecom_d1_rows SET data_json=?, updated_at=? WHERE kind=? AND id=?`).bind(JSON.stringify({...cur, ...strip(it)}), nowIso(), kind, r.id).run(); }
      }
    }else if(m==='DELETE'){
      for(const it of items){
        if(it?.Id==null) continue;
        const r=await rowById(env, kind, it.Id);
        if(r && copying(r.client_id)) await env.DB.prepare(`UPDATE ecom_d1_rows SET deleted=1 WHERE kind=? AND id=?`).bind(kind, r.id).run();
      }
    }
  }catch(e){ console.error('[fast-ecom] after', e?.message||e); }
}
// A row as NocoDB has it → D1 (id = NocoDB Id, so existing orders keep their numbers).
const isoOf=(v, dflt)=>{ const ms=Date.parse(String(v||'')); return Number.isFinite(ms)?new Date(ms).toISOString():dflt; };
async function upsertCopy(env, kind, tableId, rec, fromWrite=false, ownerId=null){
  const id=Number(rec.Id); if(!id) return;
  const t=nowIso();
  rec={...rec, CreatedAt:isoOf(rec.CreatedAt, t), UpdatedAt:isoOf(rec.UpdatedAt, t)};
  await env.DB.prepare(`INSERT INTO ecom_d1_rows (kind, id, client_id, table_id, nocodb_id, data_json, created_at, updated_at, deleted) VALUES (?,?,?,?,?,?,?,?,0)
    ON CONFLICT(kind, id) DO UPDATE SET client_id=excluded.client_id, table_id=excluded.table_id, nocodb_id=excluded.nocodb_id, data_json=excluded.data_json, updated_at=excluded.updated_at, deleted=0`)
    .bind(kind, id, String(ownerId??rec.client_id??''), tableId, id, JSON.stringify(strip(rec)), String(rec.CreatedAt||t), String(rec.UpdatedAt||t)).run();
}

// ── Switching on ─────────────────────────────────────────────────────────────────────────────────
// newClient: a brand-new signup with nothing in NocoDB yet → on straight away (no copy needed).
export async function ecEnable(env, deps, clientId, kind, tableId, {by='', newClient=false, skipColumn=false}={}){
  const ded=ecIsDedicated(kind);
  if(ded && kind!==ecDedicatedKind(tableId)) return {ok:false, error:'A dedicated kind must name its own table.'};
  if((!ded && !EC_KINDS.includes(kind)) || !tableId || !await ecEnsure(env)) return {ok:false, error:'Fast Ecom is not available.'};
  const cur=await env.DB.prepare(`SELECT state FROM ecom_d1_clients WHERE client_id=? AND kind=?`).bind(String(clientId), kind).first();
  if(cur) return {ok:true, state:cur.state};
  // A dedicated table has exactly one owner.
  if(ded){
    const taken=await env.DB.prepare(`SELECT client_id FROM ecom_d1_clients WHERE kind=? AND client_id<>? LIMIT 1`).bind(kind, String(clientId)).first();
    if(taken) return {ok:false, error:`Table ${tableId} already belongs to account ${taken.client_id}.`};
  }
  // Row ids are unique per kind, so every account of a kind must share one NocoDB table (they do —
  // ta_* / orders are shared tables). Another table for the same kind stays on NocoDB.
  const other=await env.DB.prepare(`SELECT table_id FROM ecom_d1_clients WHERE kind=? AND table_id<>? LIMIT 1`).bind(kind, String(tableId)).first();
  if(other) return {ok:false, error:`Another ${kind} table is already in use (${other.table_id}).`};
  const t=nowIso();
  await env.DB.prepare(`INSERT INTO ecom_d1_clients (client_id, kind, table_id, state, enabled_at, enabled_by, switched_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(String(clientId), kind, String(tableId), newClient?'on':'backfilling', t, String(by), newClient?t:null).run();
  _cache=null;
  // skipColumn (sign-in / signup, Phase 5C): no NocoDB call — the copy retries without the column.
  if(deps?.ensureColumn && !skipColumn) await deps.ensureColumn(env, tableId, 'fast_ecom_id').catch(()=>{});
  let state=newClient?'on':'backfilling';
  if(!newClient){ const r=await ecCopyStep(env, deps, String(clientId), kind, {maxPages:5}).catch(e=>{ console.error('[fast-ecom] first copy step', e?.message||e); return null; }); if(r?.state==='on') state='on'; }
  return {ok:true, state};
}
export async function ecStatus(env, clientId){
  if(!await ecEnsure(env)) return {};
  const {results}=await env.DB.prepare(`SELECT kind, state, enabled_at, copy_pass, copy_offset, copy_done_at, switched_at, last_error FROM ecom_d1_clients WHERE client_id=?`).bind(String(clientId)).all();
  const out={};
  for(const r of results||[]){
    const pending=await env.DB.prepare(`SELECT COUNT(*) AS n FROM ecom_d1_outbox WHERE kind=? AND client_id=? AND status IN ('pending','sending')`).bind(r.kind, String(clientId)).first();
    const failed=await env.DB.prepare(`SELECT COUNT(*) AS n FROM ecom_d1_outbox WHERE kind=? AND client_id=? AND status='failed'`).bind(r.kind, String(clientId)).first();
    const rows=await env.DB.prepare(`SELECT COUNT(*) AS n FROM ecom_d1_rows WHERE kind=? AND client_id=? AND deleted=0`).bind(r.kind, String(clientId)).first();
    out[r.kind]={state:r.state, enabled_at:r.enabled_at, switched_at:r.switched_at, rows:Number(rows?.n||0), backup_pending:Number(pending?.n||0), backup_failed:Number(failed?.n||0), last_error:r.last_error||''};
  }
  return out;
}

// Copy pass for a "backfilling" client: page through NocoDB (by Id) into D1. Two full passes —
// the second starts only once every Worker instance has seen the "backfilling" state (cache TTL),
// so writes during it are all mirrored by ecAfter — then the client is switched on.
export async function ecCopyStep(env, deps, clientId, kind, {maxPages=COPY_PAGES_PER_RUN, now=Date.now()}={}){
  const st=await env.DB.prepare(`SELECT * FROM ecom_d1_clients WHERE client_id=? AND kind=?`).bind(String(clientId), kind).first();
  if(!st || st.state!=='backfilling') return {state:st?.state||'off'};
  let offset=Number(st.copy_offset)||0, pass=Number(st.copy_pass)||1;
  if(pass===2 && offset===0 && now-Date.parse(st.copy_done_at||st.enabled_at)<SWITCH_AFTER_MS) return {state:'backfilling', waiting:true};
  for(let n=0; n<maxPages; n++){
    const ded=ecIsDedicated(kind);
    const where=ded?'':`where=${encodeURIComponent(`(client_id,eq,${clientId})`)}&`;
    const r=await deps.rawFetch(env, `api/v2/tables/${st.table_id}/records?${where}sort=Id&limit=${COPY_PAGE}&offset=${offset}`, {timeoutMs:20000});
    if(!r?.ok){
      const err=`NocoDB HTTP ${r?.status||0}`;
      // 📦 Catalogue whose copy hasn't been able to start (NocoDB not answering): D1 takes over now,
      // and whatever NocoDB holds is added once it answers again (ecLateCopyStep) — added only, never
      // replacing or removing anything saved in D1. Saves no longer wait on NocoDB at all.
      if(CATALOGUE.has(kind) && pass===1 && offset===0){
        await env.DB.prepare(`UPDATE ecom_d1_clients SET state='on', switched_at=?, late_copy=1, copy_offset=0, last_error=? WHERE client_id=? AND kind=?`)
          .bind(new Date(now).toISOString(), err+' — switched to D1, older rows copied when NocoDB answers', String(clientId), kind).run();
        _cache=null;
        return {state:'on', late:true, error:err};
      }
      await env.DB.prepare(`UPDATE ecom_d1_clients SET copy_offset=?, last_error=? WHERE client_id=? AND kind=?`).bind(offset, err, String(clientId), kind).run();
      return {state:'backfilling', error:err};
    }
    const d=await r.json().catch(()=>({}));
    const list=d?.list||[];
    // Nothing of this account in NocoDB at all (every new / trial account): there is nothing to copy,
    // so D1 takes over now. Waiting for two passes and the 15-minute cron left a new account's saves
    // on NocoDB for that time — "database is locked" on its first Visa / package (2026-12-28).
    if(pass===1 && offset===0 && !list.length && !d?.pageInfo?.totalRows){
      await env.DB.prepare(`UPDATE ecom_d1_clients SET state='on', switched_at=?, copy_pass=2, copy_offset=0, copy_done_at=?, last_error='' WHERE client_id=? AND kind=?`)
        .bind(new Date(now).toISOString(), new Date(now).toISOString(), String(clientId), kind).run();
      _cache=null;
      return {state:'on', empty:true};
    }
    for(const rec of list) await upsertCopy(env, kind, st.table_id, rec, false, ded?String(clientId):null);
    offset+=list.length;
    const last=!list.length || list.length<COPY_PAGE || d?.pageInfo?.isLastPage;
    if(last){
      if(pass===1){
        await env.DB.prepare(`UPDATE ecom_d1_clients SET copy_pass=2, copy_offset=0, copy_done_at=?, last_error='' WHERE client_id=? AND kind=?`).bind(new Date(now).toISOString(), String(clientId), kind).run();
        return {state:'backfilling', pass:2};
      }
      // Pass 2 complete: anything still in D1 that NocoDB no longer has was deleted meanwhile.
      const ids=await listIds(env, deps, st.table_id, ded?null:clientId);
      if(ids){
        const {results}=await env.DB.prepare(`SELECT id FROM ecom_d1_rows WHERE kind=? AND client_id=? AND deleted=0`).bind(kind, String(clientId)).all();
        for(const x of results||[]) if(!ids.has(Number(x.id))) await env.DB.prepare(`UPDATE ecom_d1_rows SET deleted=1 WHERE kind=? AND id=?`).bind(kind, x.id).run();
      }
      await env.DB.prepare(`UPDATE ecom_d1_clients SET state='on', switched_at=?, copy_offset=?, last_error='' WHERE client_id=? AND kind=?`).bind(new Date(now).toISOString(), offset, String(clientId), kind).run();
      _cache=null;
      return {state:'on'};
    }
  }
  await env.DB.prepare(`UPDATE ecom_d1_clients SET copy_offset=? WHERE client_id=? AND kind=?`).bind(offset, String(clientId), kind).run();
  return {state:'backfilling', offset};
}
// Older NocoDB rows of a table that went to D1 before its copy could run: added page by page, only
// rows D1 doesn't have (by id, or as the NocoDB copy of a row made in D1) — never overwriting or
// deleting. NocoDB still not answering → tried again on the next run.
export async function ecLateCopyStep(env, deps, clientId, kind, {maxPages=10}={}){
  const st=await env.DB.prepare(`SELECT * FROM ecom_d1_clients WHERE client_id=? AND kind=?`).bind(String(clientId), kind).first();
  if(!st || st.state!=='on' || !Number(st.late_copy)) return {done:true};
  let offset=Number(st.copy_offset)||0, added=0;
  const ded=ecIsDedicated(kind);
  for(let n=0; n<maxPages; n++){
    const where=ded?'':`where=${encodeURIComponent(`(client_id,eq,${clientId})`)}&`;
    const r=await deps.rawFetch(env, `api/v2/tables/${st.table_id}/records?${where}sort=Id&limit=${COPY_PAGE}&offset=${offset}`, {timeoutMs:20000});
    if(!r?.ok){
      await env.DB.prepare(`UPDATE ecom_d1_clients SET copy_offset=?, last_error=? WHERE client_id=? AND kind=?`).bind(offset, `late copy: NocoDB HTTP ${r?.status||0}`, String(clientId), kind).run();
      return {done:false, error:r?.status||0, added};
    }
    const d=await r.json().catch(()=>({}));
    const list=d?.list||[];
    for(const rec of list){
      const id=Number(rec.Id); if(!id || Number(rec.fast_ecom_id)) continue;   // a copy of a row made in D1
      const mine=await env.DB.prepare(`SELECT 1 FROM ecom_d1_rows WHERE kind=? AND (id=? OR nocodb_id=?) LIMIT 1`).bind(kind, id, id).first();
      if(mine) continue;
      const t=nowIso(), row={...rec, CreatedAt:isoOf(rec.CreatedAt, t), UpdatedAt:isoOf(rec.UpdatedAt, t)};
      await env.DB.prepare(`INSERT INTO ecom_d1_rows (kind, id, client_id, table_id, nocodb_id, data_json, created_at, updated_at, deleted) VALUES (?,?,?,?,?,?,?,?,0) ON CONFLICT(kind, id) DO NOTHING`)
        .bind(kind, id, String(ded?clientId:(rec.client_id??clientId)), st.table_id, id, JSON.stringify(strip(row)), String(row.CreatedAt), String(row.UpdatedAt)).run();
      added++;
    }
    offset+=list.length;
    if(!list.length || list.length<COPY_PAGE || d?.pageInfo?.isLastPage){
      await env.DB.prepare(`UPDATE ecom_d1_clients SET late_copy=0, copy_offset=?, copy_done_at=?, last_error='' WHERE client_id=? AND kind=?`).bind(offset, nowIso(), String(clientId), kind).run();
      return {done:true, added};
    }
  }
  await env.DB.prepare(`UPDATE ecom_d1_clients SET copy_offset=? WHERE client_id=? AND kind=?`).bind(offset, String(clientId), kind).run();
  return {done:false, added};
}

async function listIds(env, deps, tableId, clientId){
  const ids=new Set(); let offset=0;
  for(let n=0; n<500; n++){
    const where=clientId==null?'':`where=${encodeURIComponent(`(client_id,eq,${clientId})`)}&`;
    const r=await deps.rawFetch(env, `api/v2/tables/${tableId}/records?${where}fields=Id&sort=Id&limit=1000&offset=${offset}`, {timeoutMs:20000});
    if(!r?.ok) return null;
    const d=await r.json().catch(()=>({}));
    const list=d?.list||[];
    for(const x of list) ids.add(Number(x.Id));
    if(!list.length || list.length<1000 || d?.pageInfo?.isLastPage) return ids;
    offset+=list.length;
  }
  return null;
}

// ── Outbox: D1 → NocoDB backup ───────────────────────────────────────────────────────────────────
// Ops for one row go strictly in order; an update/delete waits for the row's insert to have its
// NocoDB id. A NocoDB 4xx (other than 408/429) is permanent: that op is marked failed and the
// row's later ops are held (failed too) so the backup never applies changes out of order.
const transient=s=>{ s=Number(s)||0; return s===0||s===408||s===429||s>=500; };
const backoff=t=>Math.min(30*60*1000, 30*1000*2**Math.max(0, t-1));
async function pushOne(env, deps, ob, row, timeoutMs){
  const res=await pushOnce(env, deps, ob, row, timeoutMs, null);
  // NocoDB refusing the copy (e.g. a field its table has no column for): once more with only the
  // columns it has. D1 keeps every field either way — it is the real row.
  if(!res.ok && !res.wait && (res.status===400 || res.status===422) && deps.columns){
    const cols=await Promise.resolve(deps.columns(env, ob.table_id)).catch(()=>null);
    if(cols?.size) return pushOnce(env, deps, ob, row, timeoutMs, cols);
  }
  return res;
}
async function pushOnce(env, deps, ob, row, timeoutMs, cols){
  let fields=JSON.parse(ob.fields_json||'{}');
  if(cols) fields=Object.fromEntries(Object.entries(fields).filter(([k])=>cols.has(k)));
  const base=`api/v2/tables/${ob.table_id}/records`;
  if(ob.op==='insert'){
    const r=await deps.rawFetch(env, base, {method:'POST', body:{...fields, client_id:ob.client_id, fast_ecom_id:Number(ob.row_id)}, timeoutMs});
    if(r?.ok){ const d=await r.json().catch(()=>({})); const nid=Number(d?.Id); if(nid) await env.DB.prepare(`UPDATE ecom_d1_rows SET nocodb_id=? WHERE kind=? AND id=?`).bind(nid, ob.kind, ob.row_id).run(); return {ok:!!nid, status:nid?200:502, error:nid?'':'no Id returned'}; }
    // NocoDB refusing only the fast_ecom_id column (couldn't be created) → retry without it.
    if(r && r.status===400){ const r2=await deps.rawFetch(env, base, {method:'POST', body:{...fields, client_id:ob.client_id}, timeoutMs}); if(r2?.ok){ const d=await r2.json().catch(()=>({})); const nid=Number(d?.Id); if(nid) await env.DB.prepare(`UPDATE ecom_d1_rows SET nocodb_id=? WHERE kind=? AND id=?`).bind(nid, ob.kind, ob.row_id).run(); return {ok:!!nid, status:200}; } return {ok:false, status:r2?.status||0, error:(await r2?.text?.().catch(()=>''))||''}; }
    return {ok:false, status:r?.status||0, error:(await r?.text?.().catch(()=>''))||''};
  }
  const nid=Number(row?.nocodb_id);
  if(!nid) return {ok:false, status:0, error:'waiting for the NocoDB copy of this row', wait:true};
  const r=await deps.rawFetch(env, base, ob.op==='update'?{method:'PATCH', body:{...fields, Id:nid}, timeoutMs}:{method:'DELETE', body:[{Id:nid}], timeoutMs});
  if(r?.ok || (ob.op==='delete' && r?.status===404)) return {ok:true, status:200};
  return {ok:false, status:r?.status||0, error:(await r?.text?.().catch(()=>''))||''};
}
async function drain(env, deps, {rowIds=null, kind=null, limit=50, timeoutMs=20000, now=Date.now()}={}){
  const out={sent:0, retry:0, failed:0};
  if(!await ecEnsure(env)) return out;
  // Scheduled NocoDB copy (nc-copy.js): outside a copy window the queue waits.
  if(deps.copyOpen && !(await deps.copyOpen(env))) return out;
  let sql=`SELECT * FROM ecom_d1_outbox WHERE status IN ('pending','sending') AND (status='pending' OR claimed_until<?)`, args=[now];
  if(rowIds){ sql+=` AND kind=? AND row_id IN (${rowIds.map(()=>'?').join(',')})`; args.push(kind, ...rowIds); }
  else{ sql+=` AND next_at<=?`; args.push(now); }
  const {results}=await env.DB.prepare(sql+` ORDER BY id LIMIT ?`).bind(...args, limit).all();
  const held=new Set();
  for(const ob of results||[]){
    const key=`${ob.kind}|${ob.row_id}`;
    if(held.has(key)) continue;
    // An earlier op of this row still open (not in this batch, or failed) → keep order, wait.
    const earlier=await env.DB.prepare(`SELECT status FROM ecom_d1_outbox WHERE kind=? AND row_id=? AND id<? AND status<>'sent' ORDER BY id LIMIT 1`).bind(ob.kind, ob.row_id, ob.id).first();
    if(earlier){ held.add(key); if(earlier.status==='failed'){ await env.DB.prepare(`UPDATE ecom_d1_outbox SET status='failed', last_error='an earlier change to this row failed' WHERE id=?`).bind(ob.id).run(); out.failed++; } continue; }
    const claim=await env.DB.prepare(`UPDATE ecom_d1_outbox SET status='sending', claimed_until=? WHERE id=? AND (status='pending' OR (status='sending' AND claimed_until<?))`).bind(now+2*60*1000, ob.id, now).run();
    if(!claim?.meta?.changes){ held.add(key); continue; }
    const row=await rowById(env, ob.kind, ob.row_id);
    let res; try{ res=await pushOne(env, deps, ob, row, timeoutMs); }catch(e){ res={ok:false, status:0, error:e?.message||String(e)}; }
    if(res.ok){ await env.DB.prepare(`UPDATE ecom_d1_outbox SET status='sent', tries=tries+1 WHERE id=?`).bind(ob.id).run(); out.sent++; continue; }
    held.add(key);
    const tries=Number(ob.tries)+1;
    if(res.wait || (transient(res.status) && tries<MAX_TRIES)){
      await env.DB.prepare(`UPDATE ecom_d1_outbox SET status='pending', tries=?, next_at=?, last_error=? WHERE id=?`).bind(tries, now+backoff(tries), String(res.error||res.status).slice(0,300), ob.id).run();
      out.retry++;
    }else{
      await env.DB.prepare(`UPDATE ecom_d1_outbox SET status='failed', tries=?, last_error=? WHERE id=?`).bind(tries, `HTTP ${res.status} ${String(res.error||'').slice(0,280)}`, ob.id).run();
      out.failed++;
      if(deps.onFailed) await Promise.resolve(deps.onFailed(env, ob, res)).catch(()=>{});
    }
  }
  return out;
}
// opts.waitUntil (the dashboard passthrough): copy to NocoDB after the response, so a slow NocoDB
// never holds up a save; otherwise right away with a short time limit.
async function drainAfter(env, deps, kind, ids, opts){
  if(opts?.waitUntil){ opts.waitUntil(ecDrainRows(env, deps, kind, ids)); return; }
  await ecDrainRows(env, deps, kind, ids);
}
// Right after a write: try to copy just those rows to NocoDB now (short time limit); anything that
// doesn't go through stays queued for the cron.
export async function ecDrainRows(env, deps, kind, rowIds){
  if(!rowIds?.length) return;
  try{ await drain(env, deps, {rowIds, kind, limit:200, timeoutMs:4000}); }catch(e){ console.error('[fast-ecom] drain', e?.message||e); }
}
export async function ecDrain(env, deps, opts={}){ return drain(env, deps, opts); }

export async function ecRunCron(env, deps){
  if(!await ecEnsure(env)) return;
  const {results}=await env.DB.prepare(`SELECT client_id, kind FROM ecom_d1_clients WHERE state='backfilling'`).all();
  for(const r of results||[]){
    try{ await ecCopyStep(env, deps, r.client_id, r.kind); }
    catch(e){ console.error('[fast-ecom] copy', r.client_id, r.kind, e?.message||e); }
  }
  const late=await env.DB.prepare(`SELECT client_id, kind FROM ecom_d1_clients WHERE state='on' AND late_copy=1 LIMIT 20`).all().catch(()=>({results:[]}));
  for(const r of late.results||[]){
    try{ await ecLateCopyStep(env, deps, r.client_id, r.kind); }
    catch(e){ console.error('[fast-ecom] late copy', r.client_id, r.kind, e?.message||e); }
  }
  await drain(env, deps, {limit:200});
}
