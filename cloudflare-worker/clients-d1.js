// Worker copy of the NocoDB Clients table, kept in D1 (clients_mirror).
//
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
];
let _ready=null;
export function _resetClientsMirror(){ _ready=null; }
export function cmEnsure(env){
  if(!env?.DB) return Promise.resolve(false);
  if(!_ready) _ready=(async()=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); return true; })().catch(e=>{ _ready=null; console.error('[clients-mirror] schema', e?.message||e); return false; });
  return _ready;
}
const lc=v=>String(v||'').trim().toLowerCase();

export async function cmPut(env, row){
  try{
    if(!row?.Id || !await cmEnsure(env)) return;
    // A row read from NocoDB must not wipe a save NocoDB hasn't received yet.
    const pend=await cmPending(env, row.Id);
    if(pend) row={...row, ...pend, Id:row.Id};
    await env.DB.prepare(`INSERT INTO clients_mirror (id, authentik_email, team_emails, webhook_secret, row_json, synced_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET authentik_email=excluded.authentik_email, team_emails=excluded.team_emails, webhook_secret=excluded.webhook_secret, row_json=excluded.row_json, synced_at=excluded.synced_at`)
      .bind(Number(row.Id), lc(row.authentik_email), lc(row.team_emails), String(row.engine_webhook_secret||''), JSON.stringify(row), new Date().toISOString()).run();
  }catch(e){ console.error('[clients-mirror] put', e?.message||e); }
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
    const r=await env.DB.prepare(`SELECT row_json FROM clients_mirror WHERE id=?`).bind(Number(id)).first();
    return r?JSON.parse(r.row_json):null;
  }catch(e){ return null; }
}

// Same matching as getClientByAuthentikEmail: owner email first, then an exact entry of team_emails.
export async function cmByEmail(env, email){
  try{
    const e=lc(email);
    if(!e || !await cmEnsure(env)) return null;
    const own=await env.DB.prepare(`SELECT row_json FROM clients_mirror WHERE authentik_email=? LIMIT 1`).bind(e).first();
    if(own) return JSON.parse(own.row_json);
    const {results}=await env.DB.prepare(`SELECT row_json, team_emails FROM clients_mirror WHERE team_emails LIKE ? LIMIT 25`).bind(`%${e}%`).all();
    const hit=(results||[]).find(r=>String(r.team_emails||'').split(',').map(x=>x.trim()).includes(e));
    return hit?JSON.parse(hit.row_json):null;
  }catch(e){ return null; }
}

export async function cmBySecret(env, secret){
  try{
    if(!secret || !await cmEnsure(env)) return null;
    const r=await env.DB.prepare(`SELECT row_json FROM clients_mirror WHERE webhook_secret=? LIMIT 1`).bind(String(secret)).first();
    return r?JSON.parse(r.row_json):null;
  }catch(e){ return null; }
}

// Rows whose saved JSON mentions this text anywhere (e.g. a WhatsApp phone number id, which sits in
// wa_phone_id or inside the Meta channel credentials). The caller checks which row really has it.
export async function cmRowsMentioning(env, text, limit=20){
  try{
    const t=String(text||'').trim();
    if(t.length<6 || !await cmEnsure(env)) return [];
    const {results}=await env.DB.prepare(`SELECT row_json FROM clients_mirror WHERE row_json LIKE ? LIMIT ?`).bind(`%${t}%`, limit).all();
    return (results||[]).map(r=>{ try{ return JSON.parse(r.row_json); }catch(e){ return null; } }).filter(Boolean);
  }catch(e){ return []; }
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
      await env.DB.prepare(`DELETE FROM clients_mirror WHERE synced_at<?`).bind(started).run();
      return {ok:true, seen};
    }
    offset+=pageSize;
  }
  return {ok:false, reason:'too-many-pages', seen};
}

export async function cmDelete(env, id){
  try{ if(id && await cmEnsure(env)) await env.DB.prepare(`DELETE FROM clients_mirror WHERE id=?`).bind(Number(id)).run(); }catch(e){}
}

// Every client row in the copy (Admin → Clients overview). [] when D1 isn't there.
export async function cmAll(env){
  try{
    if(!await cmEnsure(env)) return [];
    const {results}=await env.DB.prepare(`SELECT row_json FROM clients_mirror ORDER BY id`).all();
    return (results||[]).map(r=>{ try{ return JSON.parse(r.row_json); }catch(e){ return null; } }).filter(Boolean);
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
