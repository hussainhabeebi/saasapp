import {onceForKey} from './isolate-once.js';
// ── NocoDB read copies (D1) ─────────────────────────────────────────────────────────────────────
// The dashboard's generic /nocodb/* passthrough answers every page that reads NocoDB straight from
// the browser (Catalogue / travel-agency.html, Leads, Settings…). When the NocoDB host has a bad
// moment — a restart, a full connection pool, its proxy answering 502/503/504, or no answer at all —
// those pages used to fail outright ("Failed to load: HTTP 503").
//
// This keeps the last good answer of each read in D1, per client and per exact request (path +
// query, after the passthrough has applied that user's own access filters), and hands it back
// when NocoDB can't answer. NocoDB stays the system of record: only reads are copied, writes still
// go to NocoDB and fail as before while it is down, and a copy is replaced the next time the same
// read succeeds. A copy is marked with the `x-nc-copy` response header (when it was saved) so the
// page can say it is showing saved data.
//
// Stored gzip-compressed; an answer too big for one D1 row even compressed is simply not copied.

export const NCC_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS nc_read_copies (client_id TEXT NOT NULL, req_key TEXT NOT NULL, body BLOB NOT NULL, hash TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (client_id, req_key))`,
  `CREATE INDEX IF NOT EXISTS idx_nc_read_copies_saved ON nc_read_copies(saved_at)`,
];
export const NCC_MAX_BYTES=1800000;          // D1 rows top out at 2 MB
export const NCC_KEEP_DAYS=30;
const MAX_KEY=1500;
const SAVE_GAP_MS=30000;                       // same answer re-checked at most every 30 s per isolate

let _ready=new WeakMap();
const _lastSave=new Map();
export function nccResetCaches(){ _ready=new WeakMap(); _lastSave.clear(); }

async function ensure(env){
  if(!env?.DB) return false;
  const p=onceForKey(_ready, env.DB, ()=>(async()=>{ for(const sql of NCC_SCHEMA) await env.DB.prepare(sql).run(); })().catch(e=>{ _ready.delete(env.DB); throw e; }));
  await p;
  return true;
}

// Reads worth keeping: record lists, one record, and a table's column list.
export function nccEligible(method, upstreamPath){
  if(String(method||'GET').toUpperCase()!=='GET') return false;
  return /^api\/v2\/(tables\/[A-Za-z0-9_]+\/records(\/\d+)?|meta\/tables\/[A-Za-z0-9_]+)$/.test(String(upstreamPath||''));
}
// NocoDB (or its proxy / Cloudflare in front of it) not answering — not a real answer like 4xx.
export function nccShouldServe(status){
  return status===502 || status===503 || status===504 || (status>=520 && status<=530);
}

async function sha256(text){
  const d=await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function gzip(text){
  const s=new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function gunzip(bytes){
  const s=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(s).text();
}

// Save a successful answer. Never throws; unchanged answers don't rewrite the row.
export async function nccSave(env, clientId, reqKey, text){
  try{
    if(!clientId || !reqKey || reqKey.length>MAX_KEY || typeof text!=='string' || !text) return false;
    const mk=`${clientId}|${reqKey}`;
    const hash=await sha256(text);
    const prev=_lastSave.get(mk);
    if(prev && prev.hash===hash && Date.now()-prev.at<SAVE_GAP_MS) return false;
    if(!await ensure(env)) return false;
    const body=await gzip(text);
    if(body.byteLength>NCC_MAX_BYTES) return false;
    const now=new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO nc_read_copies (client_id, req_key, body, hash, saved_at) VALUES (?,?,?,?,?)
       ON CONFLICT(client_id, req_key) DO UPDATE SET body=excluded.body, hash=excluded.hash, saved_at=excluded.saved_at
       WHERE nc_read_copies.hash<>excluded.hash OR nc_read_copies.saved_at<?`
    ).bind(String(clientId), reqKey, body, hash, now, new Date(Date.now()-86400000).toISOString()).run();
    _lastSave.set(mk, {hash, at:Date.now()});
    if(_lastSave.size>2000) _lastSave.delete(_lastSave.keys().next().value);
    return true;
  }catch(e){ console.error('[nc-copy] save failed:', e.message); return false; }
}

// The saved answer for this client + request, or null.
export async function nccLoad(env, clientId, reqKey){
  try{
    if(!clientId || !reqKey || reqKey.length>MAX_KEY || !await ensure(env)) return null;
    const row=await env.DB.prepare(`SELECT body, saved_at FROM nc_read_copies WHERE client_id=? AND req_key=?`).bind(String(clientId), reqKey).first();
    if(!row?.body) return null;
    const bytes=row.body instanceof Uint8Array?row.body:new Uint8Array(row.body);
    return {text:await gunzip(bytes), savedAt:String(row.saved_at||'')};
  }catch(e){ console.error('[nc-copy] load failed:', e.message); return null; }
}

// The newest saved read whose key starts with `prefix` (e.g. one table's record lists) — used by the
// travel search to look through a table without asking NocoDB.
export async function nccLatest(env, clientId, prefix){
  try{
    if(!clientId || !prefix || !await ensure(env)) return null;
    const row=await env.DB.prepare(`SELECT body, saved_at FROM nc_read_copies WHERE client_id=? AND req_key LIKE ? ORDER BY saved_at DESC LIMIT 1`).bind(String(clientId), prefix.replace(/[%_]/g,'')+'%').first();
    if(!row?.body) return null;
    const bytes=row.body instanceof Uint8Array?row.body:new Uint8Array(row.body);
    return {text:await gunzip(bytes), savedAt:String(row.saved_at||'')};
  }catch(e){ return null; }
}

// Response for a copy, shaped like the NocoDB answer it stands in for.
export function nccResponse(copy){
  return new Response(copy.text, {status:200, headers:{'Content-Type':'application/json', 'x-nc-copy':copy.savedAt}});
}

// Daily: drop copies nobody has refreshed in NCC_KEEP_DAYS (deleted tables, old filters…).
export async function nccPrune(env){
  try{
    if(!await ensure(env)) return 0;
    const r=await env.DB.prepare(`DELETE FROM nc_read_copies WHERE saved_at<?`).bind(new Date(Date.now()-NCC_KEEP_DAYS*86400000).toISOString()).run();
    return Number(r?.meta?.changes||0);
  }catch(e){ console.error('[nc-copy] prune failed:', e.message); return 0; }
}
