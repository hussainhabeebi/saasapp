import {isolateOnce} from './isolate-once.js';
// Worker copy of the NocoDB Clients table, kept in D1 (clients_mirror).
//
// D1 IS THE STORE FOR EVERY SAVE (Dec 2026): a field saved through this Worker (dashboard Settings,
// bot settings, server-side saves) is recorded in clients_d1_owned and always wins over NocoDB's
// value — on every NocoDB read, the 20-minute sync and NocoDB refusing the backup copy alike.
// Reads of a client row (bot, login, dashboard, settings) are served from this copy first; NocoDB
// is only asked for a client this copy doesn't hold yet. NocoDB still receives every save as a
// backup copy; when it refuses one (e.g. HTTP 400), the save still stands in D1.
//
// History (before D1 was the store):
// Why: every login, every dashboard load and every inbound WhatsApp message needs the client's row,
// and NocoDB is a single server — when it was too slow to answer, nobody could log in. This copy is
// a fallback only: reads still go to NocoDB first, and the copy is used when NocoDB fails or doesn't
// answer in time. It is kept current three ways:
//   - every successful NocoDB read of a client row is written into it (cmPut),
//   - every client save made through this Worker is merged into it (cmMerge),
//   - a full sync every 20 minutes (cmSyncAll) adds new clients and drops deleted ones.
// It lives in the same Cloudflare account as the Worker and is never sent to a browser as a whole;
// callers get one row, exactly as they would from NocoDB.

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS clients_mirror (id INTEGER PRIMARY KEY, authentik_email TEXT NOT NULL DEFAULT '', team_emails TEXT NOT NULL DEFAULT '', webhook_secret TEXT NOT NULL DEFAULT '', row_json TEXT NOT NULL, synced_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_clients_mirror_email ON clients_mirror(authentik_email)`,
  `CREATE INDEX IF NOT EXISTS idx_clients_mirror_secret ON clients_mirror(webhook_secret)`,
  // Saves written to the copy FIRST (team members — cmQueueWrite) that NocoDB hasn't confirmed yet.
  // One row per client, fields merged; cleared once NocoDB has them (cmClearPending).
  `CREATE TABLE IF NOT EXISTS clients_pending_writes (id INTEGER PRIMARY KEY, fields_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT)`,
  // Clients CREATED in D1 (signup, Phase 4A) that NocoDB doesn't have yet. The row lives in
  // clients_mirror and works everywhere; this queue copies it to NocoDB with the same Id.
  `CREATE TABLE IF NOT EXISTS clients_pending_creates (id INTEGER PRIMARY KEY, email TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_at TEXT)`,
  // Small settings for client numbers: 'max_id' = the highest client Id ever seen or given out
  // (deleted clients included, so a number is never reused — their leads still carry it).
  `CREATE TABLE IF NOT EXISTS clients_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL DEFAULT 0, note TEXT)`,
  // Every field saved through this Worker, per client, merged. D1 owns these values: they are laid
  // over any row read from NocoDB (cmPut), so NocoDB never takes a saved setting back.
  `CREATE TABLE IF NOT EXISTS clients_d1_owned (id INTEGER PRIMARY KEY, fields_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  // The account's "Custom dashboard" (worker.js CLIENT_DASHBOARDS_DDL, migrations/0152) — see COLS.
  `CREATE TABLE IF NOT EXISTS client_dashboards (client_id INTEGER PRIMARY KEY, custom_dashboard TEXT NOT NULL DEFAULT '', updated_at TEXT, updated_by TEXT)`,
];
// The dashboard choice is saved in client_dashboards, not on the client's row. Every read here lays it
// over the row: the KMC features ask the client record (chatsV2IsKmc), and without it the KMC pages
// opened while the server treated the account as any other.
const COLS=`row_json, (SELECT d.custom_dashboard FROM client_dashboards d WHERE d.client_id=clients_mirror.id) AS dash`;
const rowOf=r=>{ const row=JSON.parse(r.row_json); if(r.dash!=null) row.custom_dashboard=String(r.dash); return row; };
// The dashboard table missing must never lose the client itself: read again without it.
async function read(env, sql, ...args){
  const go=q=>{ const st=env.DB.prepare(q); return (args.length?st.bind(...args):st).all(); };
  try{ return (await go(sql)).results||[]; }
  catch(e){ if(!/client_dashboards/.test(String(e?.message||''))) throw e; return (await go(sql.replace(COLS, 'row_json'))).results||[]; }
}
const _ready=isolateOnce(async env=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); return true; });
export function _resetClientsMirror(){ _ready.reset(); _maxSeen=0; _trust=null; _trustAt=0; }
export function cmEnsure(env){
  if(!env?.DB) return Promise.resolve(false);
  return _ready(env).catch(e=>{ console.error('[clients-mirror] schema', e?.message||e); return false; });
}
const lc=v=>String(v||'').trim().toLowerCase();

// Returns the row as stored (with D1's own fields laid over it), or undefined when D1 isn't there.
export async function cmPut(env, row){
  try{
    if(!row?.Id || !await cmEnsure(env)) return;
    // A row read from NocoDB must not wipe a save made in D1 — NocoDB refused it, or hasn't got it yet.
    const owned=await cmOwned(env, row.Id);
    const pend=await cmPending(env, row.Id);
    if(owned||pend) row={...row, ...(owned||{}), ...(pend||{}), Id:row.Id};
    await env.DB.prepare(`INSERT INTO clients_mirror (id, authentik_email, team_emails, webhook_secret, row_json, synced_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET authentik_email=excluded.authentik_email, team_emails=excluded.team_emails, webhook_secret=excluded.webhook_secret, row_json=excluded.row_json, synced_at=excluded.synced_at`)
      .bind(Number(row.Id), lc(row.authentik_email), lc(row.team_emails), String(row.engine_webhook_secret||''), JSON.stringify(row), new Date().toISOString()).run();
    await cmSeeId(env, row.Id);
    return row;
  }catch(e){ console.error('[clients-mirror] put', e?.message||e); }
}

// ── D1-owned fields ──────────────────────────────────────────────────────────────────────────────
export async function cmOwn(env, id, fields){
  if(!id || !fields || !await cmEnsure(env)) return false;
  const cur=await cmOwned(env, id)||{};
  const next={...cur, ...fields}; delete next.Id;
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO clients_d1_owned (id, fields_json, updated_at) VALUES (?,?,?)
    ON CONFLICT(id) DO UPDATE SET fields_json=excluded.fields_json, updated_at=excluded.updated_at`)
    .bind(Number(id), JSON.stringify(next), now).run();
  return true;
}
export async function cmOwned(env, id){
  try{
    if(!id || !await cmEnsure(env)) return null;
    const r=await env.DB.prepare(`SELECT fields_json FROM clients_d1_owned WHERE id=?`).bind(Number(id)).first();
    return r?JSON.parse(r.fields_json):null;
  }catch(e){ return null; }
}

// Merges saved fields into the copy (no-op if this client isn't in it yet — the next read or the
// 20-minute sync adds it).
export async function cmMerge(env, id, fields){
  try{
    if(!id || !fields || !await cmEnsure(env)) return;
    const cur=await cmGet(env, id);
    if(!cur) return;
    const next={...cur, ...fields, Id:cur.Id};
    await cmPut(env, next);
  }catch(e){ console.error('[clients-mirror] merge', e?.message||e); }
}

export async function cmGet(env, id){
  try{
    if(!id || !await cmEnsure(env)) return null;
    const [r]=await read(env, `SELECT ${COLS} FROM clients_mirror WHERE id=?`, Number(id));
    return r?rowOf(r):null;
  }catch(e){ if(e?.d1Overloaded) throw e; return null; }   // D1 busy ≠ "no such client"
}

// Same matching as getClientByAuthentikEmail: owner email first, then an exact entry of team_emails.
export async function cmByEmail(env, email){
  try{
    const e=lc(email);
    if(!e || !await cmEnsure(env)) return null;
    const [own]=await read(env, `SELECT ${COLS} FROM clients_mirror WHERE authentik_email=? LIMIT 1`, e);
    if(own) return rowOf(own);
    const results=await read(env, `SELECT ${COLS}, team_emails FROM clients_mirror WHERE team_emails LIKE ? LIMIT 25`, `%${e}%`);
    const hit=(results||[]).find(r=>String(r.team_emails||'').split(',').map(x=>x.trim()).includes(e));
    return hit?rowOf(hit):null;
  }catch(e){ return null; }
}

export async function cmBySecret(env, secret){
  try{
    if(!secret || !await cmEnsure(env)) return null;
    const [r]=await read(env, `SELECT ${COLS} FROM clients_mirror WHERE webhook_secret=? LIMIT 1`, String(secret));
    return r?rowOf(r):null;
  }catch(e){ return null; }
}

// Rows whose saved JSON mentions this text anywhere (e.g. a WhatsApp phone number id, which sits in
// wa_phone_id or inside the Meta channel credentials). The caller checks which row really has it.
export async function cmRowsMentioning(env, text, limit=20){
  try{
    const t=String(text||'').trim();
    if(t.length<6 || !await cmEnsure(env)) return [];
    const results=await read(env, `SELECT ${COLS} FROM clients_mirror WHERE row_json LIKE ? LIMIT ?`, `%${t}%`, limit);
    return (results||[]).map(r=>{ try{ return rowOf(r); }catch(e){ return null; } }).filter(Boolean);
  }catch(e){ return []; }
}

// Clients that have this Chatwoot inbox: as their main one, or among their saved WhatsApp numbers (a
// JSON text inside the row). Throws when D1 can't answer, so "nobody" is never a guess.
export async function cmRowsWithInbox(env, inbox){
  const id=String(inbox||'').trim();
  if(!/^\d+$/.test(id) || !await cmEnsure(env)) return [];
  const {results}=await env.DB.prepare(`SELECT row_json FROM clients_mirror WHERE CAST(json_extract(row_json,'$.chatwoot_inbox_id') AS TEXT)=?1
    OR COALESCE(json_extract(row_json,'$.meta_channel_credentials'),'') LIKE '%"inbox_id":"'||?1||'"%' LIMIT 20`).bind(id).all();
  return (results||[]).map(r=>JSON.parse(r.row_json));
}

// Full copy of the Clients table, page by page. Rows not seen in a complete pass are removed
// (deleted clients); an incomplete pass (NocoDB failed part-way) removes nothing.
export async function cmSyncAll(env, {fetchPage, pageSize=100, maxPages=200}={}){
  if(!await cmEnsure(env)) return {ok:false, reason:'no-db'};
  const started=new Date().toISOString();
  let offset=0, seen=0;
  for(let p=0; p<maxPages; p++){
    const page=await fetchPage(offset, pageSize);
    if(!page) return {ok:false, reason:'nocodb', seen};
    for(const row of page.list||[]){ await cmPut(env, row); seen++; }
    if(page.isLastPage || !(page.list||[]).length) {
      // A client made in D1 that NocoDB doesn't have yet is not "deleted" — keep it.
      await env.DB.prepare(`DELETE FROM clients_mirror WHERE synced_at<? AND id NOT IN (SELECT id FROM clients_pending_creates)`).bind(started).run();
      await cmMetaSet(env, 'full_sync_at', Math.floor(Date.now()/1000), `${seen} clients`).catch(()=>{});
      _trust=null;
      return {ok:true, seen};
    }
    offset+=pageSize;
  }
  return {ok:false, reason:'too-many-pages', seen};
}

export async function cmDelete(env, id){
  try{
    if(!id || !await cmEnsure(env)) return;
    await env.DB.prepare(`DELETE FROM clients_mirror WHERE id=?`).bind(Number(id)).run();
    await env.DB.prepare(`DELETE FROM clients_d1_owned WHERE id=?`).bind(Number(id)).run();
  }catch(e){}
}

// Every client row in the copy (Admin → Clients overview). [] when D1 isn't there.
export async function cmAll(env){
  try{
    if(!await cmEnsure(env)) return [];
    const results=await read(env, `SELECT ${COLS} FROM clients_mirror ORDER BY id`);
    return (results||[]).map(r=>{ try{ return rowOf(r); }catch(e){ return null; } }).filter(Boolean);
  }catch(e){ return []; }
}

// ── D1-first saves. The copy is written before NocoDB, so a save made while NocoDB is down still
// counts: login, team checks and the dashboard read it from the copy, and the fields wait here
// until NocoDB accepts them (flushed on the next read of that client and by the 20-minute sync).
export async function cmQueueWrite(env, id, fields){
  if(!id || !fields || !await cmEnsure(env)) return false;
  const now=new Date().toISOString();
  const cur=await cmPending(env, id)||{};
  const next={...cur, ...fields}; delete next.Id;
  await env.DB.prepare(`INSERT INTO clients_pending_writes (id, fields_json, created_at, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET fields_json=excluded.fields_json, updated_at=excluded.updated_at`)
    .bind(Number(id), JSON.stringify(next), now, now).run();
  return true;
}
export async function cmPending(env, id){
  try{
    if(!id || !await cmEnsure(env)) return null;
    const r=await env.DB.prepare(`SELECT fields_json FROM clients_pending_writes WHERE id=?`).bind(Number(id)).first();
    return r?JSON.parse(r.fields_json):null;
  }catch(e){ return null; }
}
export async function cmPendingRaw(env, id){
  try{
    if(!id || !await cmEnsure(env)) return null;
    return await env.DB.prepare(`SELECT id, fields_json, updated_at FROM clients_pending_writes WHERE id=?`).bind(Number(id)).first();
  }catch(e){ return null; }
}
export async function cmPendingIds(env){
  try{
    if(!await cmEnsure(env)) return [];
    const {results}=await env.DB.prepare(`SELECT id FROM clients_pending_writes ORDER BY updated_at LIMIT 200`).all();
    return (results||[]).map(r=>r.id);
  }catch(e){ return []; }
}
// Clears the queue only if nothing new was queued after `updatedAt` (the version that was sent).
export async function cmClearPending(env, id, updatedAt){
  try{ await env.DB.prepare(`DELETE FROM clients_pending_writes WHERE id=? AND updated_at=?`).bind(Number(id), String(updatedAt)).run(); }catch(e){}
}
export async function cmPendingFailed(env, id, error){
  try{ await env.DB.prepare(`UPDATE clients_pending_writes SET attempts=attempts+1, last_error=? WHERE id=?`).bind(String(error||'').slice(0,300), Number(id)).run(); }catch(e){}
}

// ── Client numbers and D1-first creates (Phase 4A: signup works with NocoDB down) ──────────────
// D1 gives out the next client number, continuing NocoDB's numbers: one above the highest Id
// ever seen — in this copy, in the leads/chats tables (a deleted client's number is never
// reused, its leads still carry it) and in NocoDB itself when it answers (`floor`).
async function metaGet(env, k){ const r=await env.DB.prepare(`SELECT v, note FROM clients_meta WHERE k=?`).bind(k).first().catch(()=>null); return r||null; }
export async function cmMetaGet(env, k){ if(!await cmEnsure(env)) return null; return metaGet(env, k); }
export async function cmMetaSet(env, k, v, note=null){
  if(!await cmEnsure(env)) return;
  await env.DB.prepare(`INSERT INTO clients_meta (k, v, note) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, note=excluded.note`).bind(k, Number(v)||0, note).run();
}
let _maxSeen=0;   // this isolate's highest number already recorded — skips the write on every read
async function cmSeeId(env, id){
  id=Number(id)||0; if(!id || id<=_maxSeen) return;
  _maxSeen=id;
  await env.DB.prepare(`INSERT INTO clients_meta (k, v) VALUES ('max_id', ?) ON CONFLICT(k) DO UPDATE SET v=MAX(v, excluded.v)`).bind(id).run().catch(()=>{});
}
async function maxOf(env, sql){ try{ const r=await env.DB.prepare(sql).first(); return Number(r?.m)||0; }catch(e){ return 0; } }
export async function cmNextId(env, floor=0){
  if(!await cmEnsure(env)) throw new Error('D1 is not available');
  const seen=Math.max(Number(floor)||0,
    await maxOf(env, `SELECT MAX(id) AS m FROM clients_mirror`),
    await maxOf(env, `SELECT MAX(client_id) AS m FROM leads_d1`),
    await maxOf(env, `SELECT MAX(client_id) AS m FROM conversations`));
  await env.DB.prepare(`INSERT INTO clients_meta (k, v) VALUES ('max_id', ?) ON CONFLICT(k) DO UPDATE SET v=MAX(v, excluded.v)`).bind(seen).run();
  // One statement: two signups at the same moment can never get the same number.
  const r=await env.DB.prepare(`UPDATE clients_meta SET v=v+1 WHERE k='max_id' RETURNING v`).first();
  const id=Number(r?.v)||0;
  if(!id) throw new Error('could not give out a client number');
  return id;
}
// Creates the client in D1 (the copy every login, bot and page already reads) and queues it for
// NocoDB. Returns the row. `fields` must not hold an Id.
export async function cmCreateLocal(env, fields, {floor=0}={}){
  const id=await cmNextId(env, floor);
  const now=new Date().toISOString();
  const row={...fields, Id:id, CreatedAt:now, UpdatedAt:now};
  await env.DB.prepare(`INSERT INTO clients_pending_creates (id, email, created_at) VALUES (?,?,?)`).bind(id, lc(fields.authentik_email), now).run();
  await cmPut(env, row);
  return row;
}
export async function cmIsPendingCreate(env, id){
  try{ if(!id || !await cmEnsure(env)) return false; return !!await env.DB.prepare(`SELECT 1 AS x FROM clients_pending_creates WHERE id=?`).bind(Number(id)).first(); }catch(e){ return false; }
}
// Due creates (retry after `next_at`), oldest first.
export async function cmPendingCreates(env, {all=false, limit=20}={}){
  try{
    if(!await cmEnsure(env)) return [];
    const now=new Date().toISOString();
    const {results}=await env.DB.prepare(`SELECT * FROM clients_pending_creates ${all?'':'WHERE next_at IS NULL OR next_at<=?'} ORDER BY id LIMIT ?`).bind(...(all?[limit]:[now, limit])).all();
    return results||[];
  }catch(e){ return []; }
}
export async function cmCreateDone(env, id){ try{ await env.DB.prepare(`DELETE FROM clients_pending_creates WHERE id=?`).bind(Number(id)).run(); }catch(e){} }
// A failed copy waits longer each time: 1, 2, 4 … up to 60 minutes.
export async function cmCreateFailed(env, id, error){
  try{
    const r=await env.DB.prepare(`SELECT attempts FROM clients_pending_creates WHERE id=?`).bind(Number(id)).first();
    const n=(Number(r?.attempts)||0)+1, wait=Math.min(60, 2**Math.min(6, n-1));
    await env.DB.prepare(`UPDATE clients_pending_creates SET attempts=?, last_error=?, next_at=? WHERE id=?`)
      .bind(n, String(error||'').slice(0, 300), new Date(Date.now()+wait*60000).toISOString(), Number(id)).run();
    return n;
  }catch(e){ return 0; }
}

// ── D1 is the clients' master (Phase 5C) ─────────────────────────────────────────────────────────
// Since signup creates clients in D1 (4A) and every client save lands in D1 first (4B), the copy is
// complete: it is trusted to answer "who is this?" on its own — sign-in, signup and every client
// lookup — without asking NocoDB. "Trusted" = it holds the client list: a complete sync from NocoDB
// has run at least once (any time — NocoDB being down since must not take sign-in down with it), or it
// holds 20+ clients (a live copy that predates the marker). A fresh / test database with a client or
// two falls back to NocoDB. CLIENTS_D1_ONLY=1 forces it on, =0 off. (Until 2026-12-24 a full sync in
// the last 24 h was required — so while NocoDB kept timing out, sign-in still asked NocoDB and failed.)
let _trust=null, _trustAt=0;
export async function cmTrusted(env){
  const flag=String(env?.CLIENTS_D1_ONLY??'');
  if(flag==='0' || !env?.DB) return false;
  if(_trust!==null && Date.now()-_trustAt<60000) return _trust;
  let ok=false;
  try{
    if(await cmEnsure(env)){
      const m=await metaGet(env, 'full_sync_at');
      const r=await env.DB.prepare(`SELECT COUNT(*) AS n FROM clients_mirror`).first();
      const n=Number(r?.n)||0;
      ok=n>0 && (flag==='1' || Number(m?.v)>0 || n>=20);
    }
  }catch(e){ if(e?.d1Overloaded) return _trust??false; ok=false; }
  _trust=ok; _trustAt=Date.now();
  return ok;
}
export function _resetCmTrust(){ _trust=null; _trustAt=0; }
