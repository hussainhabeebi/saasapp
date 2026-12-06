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
