import {isolateOnce} from './isolate-once.js';
// Bot replies that Chatwoot couldn't take right now (no answer in time, network error, 5xx, 429)
// are kept in D1 (chatwoot_outbox) and sent again as soon as Chatwoot answers, instead of being
// lost. Sent again from: the next incoming message for that client (proof Chatwoot is back), and
// the 15/20-minute crons. A reply older than 2 hours is dropped as stale (logged) — answering a
// customer hours late out of context does more harm than good. A permanent refusal (4xx other than
// 408/429, e.g. the conversation was deleted) is not retried.

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS chatwoot_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, conv_id TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, claimed_until INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_chatwoot_outbox_due ON chatwoot_outbox(status, next_at)`,
  `CREATE INDEX IF NOT EXISTS idx_chatwoot_outbox_client ON chatwoot_outbox(client_id, status)`,
];
export const CWO_MAX_AGE_MS=2*60*60*1000;
const CLAIM_MS=2*60*1000;
const _ready=isolateOnce(async env=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); return true; });
export function _resetChatwootOutbox(){ _ready.reset(); }
export function cwoEnsure(env){
  if(!env?.DB) return Promise.resolve(false);
  return _ready(env).catch(e=>{ console.error('[chatwoot-outbox] schema', e?.message||e); return false; });
}
// Worth trying again later: no answer / network error (status 0), timeout, rate limit, server error.
export function cwoIsTransient(status){ const s=Number(status)||0; return s===0||s===408||s===429||s>=500; }
export function cwoBackoffMs(tries){ return Math.min(15*60*1000, 60*1000*2**Math.max(0, tries-1)); }

export async function cwoEnqueue(env, {clientId, convId, content, error='', now=Date.now()}){
  if(!clientId || !convId || !content || !await cwoEnsure(env)) return false;
  try{
    await env.DB.prepare(`INSERT INTO chatwoot_outbox (client_id, conv_id, content, next_at, last_error, created_at) VALUES (?,?,?,?,?,?)`)
      .bind(Number(clientId), String(convId), String(content), now+60*1000, String(error).slice(0,300), now).run();
    return true;
  }catch(e){ console.error('[chatwoot-outbox] enqueue', e?.message||e); return false; }
}

// Sends due rows (all clients, or one). send(client, convId, content) → {ok, status, error}.
// Each row is claimed first so two runs at once never send the same reply twice.
export async function cwoDrain(env, {clientId=null, send, getClient, limit=25, now=Date.now(), onDropped=null}={}){
  const out={sent:0, retry:0, failed:0, dropped:0};
  if(!await cwoEnsure(env)) return out;
  const where=clientId?`AND client_id=?`:'';
  const args=clientId?[now, now, Number(clientId), limit]:[now, now, limit];
  const {results}=await env.DB.prepare(`SELECT * FROM chatwoot_outbox WHERE ((status='pending' AND next_at<=?) OR (status='sending' AND claimed_until<?)) ${where} ORDER BY id LIMIT ?`).bind(...args).all();
  for(const row of results||[]){
    const claim=await env.DB.prepare(`UPDATE chatwoot_outbox SET status='sending', claimed_until=? WHERE id=? AND (status='pending' OR (status='sending' AND claimed_until<?))`).bind(now+CLAIM_MS, row.id, now).run();
    if(!claim?.meta?.changes) continue;
    if(now-Number(row.created_at)>CWO_MAX_AGE_MS){
      await env.DB.prepare(`UPDATE chatwoot_outbox SET status='dropped' WHERE id=?`).bind(row.id).run();
      out.dropped++; if(onDropped) await onDropped(row);
      continue;
    }
    let res;
    try{
      const c=await getClient(row.client_id);
      res=c?await send(c, row.conv_id, row.content):{ok:false, status:404, error:'client not found'};
    }catch(e){ res={ok:false, status:0, error:e?.message||String(e)}; }
    if(res?.ok){
      await env.DB.prepare(`UPDATE chatwoot_outbox SET status='sent', tries=tries+1 WHERE id=?`).bind(row.id).run();
      out.sent++;
    }else if(cwoIsTransient(res?.status)){
      const tries=Number(row.tries)+1;
      await env.DB.prepare(`UPDATE chatwoot_outbox SET status='pending', tries=?, next_at=?, last_error=? WHERE id=?`).bind(tries, now+cwoBackoffMs(tries), String(res?.error||res?.status||'').slice(0,300), row.id).run();
      out.retry++;
    }else{
      await env.DB.prepare(`UPDATE chatwoot_outbox SET status='failed', tries=tries+1, last_error=? WHERE id=?`).bind(String(res?.error||res?.status||'').slice(0,300), row.id).run();
      out.failed++;
    }
  }
  return out;
}

// True when this client has replies waiting (cheap check before draining on the hot path).
export async function cwoHasPending(env, clientId){
  if(!await cwoEnsure(env)) return false;
  const r=await env.DB.prepare(`SELECT 1 AS x FROM chatwoot_outbox WHERE client_id=? AND status IN ('pending','sending') LIMIT 1`).bind(Number(clientId)).first().catch(()=>null);
  return !!r;
}
