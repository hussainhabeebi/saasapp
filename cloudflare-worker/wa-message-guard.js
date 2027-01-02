/* ── WhatsApp message guard ───────────────────────────────────────────────────────────────────────
   Meta gets a quick "200 OK" and the message is saved in the background. Meta never sends it again
   after that, so anything that went wrong in between (NocoDB or D1 busy, the Worker stopped, no lead
   with that number yet, a file that couldn't be copied) used to lose the message without a trace.

   Now each message is written here BEFORE Meta is answered, and only leaves "wait" once it is really
   in the chat. What didn't get through is tried again by the every-minute cron.
     kind 'echo'     — one message sent from the WhatsApp Business app on the phone (key: its wamid,
                       so a redelivery is never saved twice)
     kind 'delivery' — one Meta delivery with customer messages, for a Leadvyne-direct number
     kind 'media'    — a photo / voice note / file still to be copied from Meta to our storage
   If the row can't be written, the webhook answers 503 and Meta itself delivers again.
   Message text is wiped from here as soon as it is in the chat, or when it is given up.
   No imports from worker.js: the actual saving is passed in as `handlers`. ── */
import {onceForKey, schemaMarked} from './isolate-once.js';

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS wa_message_guard (k TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'wait', client_id INTEGER NOT NULL DEFAULT 0,
    phone_id TEXT NOT NULL DEFAULT '', phone10 TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
    tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, got_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ix_wa_guard_due ON wa_message_guard(state, next_at)`,
  `CREATE INDEX IF NOT EXISTS ix_wa_guard_phone ON wa_message_guard(phone10, state)`,
  `CREATE INDEX IF NOT EXISTS ix_wa_guard_client ON wa_message_guard(client_id, state)`,
  `CREATE INDEX IF NOT EXISTS ix_wa_guard_number ON wa_message_guard(phone_id, got_at)`,
];
const MIN=60*1000, HOUR=60*MIN, DAY=24*HOUR;
const LEASE_MS=3*MIN;          // one attempt at a time; a stopped Worker's attempt is picked up after this
const KEEP_DONE_MS=8*DAY;      // Meta redelivers for up to 7 days
const KEEP_LOST_MS=30*DAY;
// How long each kind of trouble is retried.
export function wagExpiryMs(kind, reason){
  if(kind==='media') return 6*DAY;        // Meta drops the file after about a week
  if(reason==='no_lead') return 7*DAY;
  return DAY;
}
export function wagDelayMs(tries){ return Math.min(6*HOUR, MIN*2**Math.max(0, Math.min(tries, 12)-1)); }

const ready=new WeakMap();
async function ensure(env){
  if(!env?.DB) throw new Error('no database');
  await onceForKey(ready, env.DB, ()=>schemaMarked(env.DB, 'wa-message-guard', SCHEMA, async()=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); return true; }));
}
const last10=p=>String(p||'').replace(/\D/g,'').slice(-10);
async function hold(env, rows, now=Date.now()){
  if(!rows.length) return [];
  await ensure(env);
  const stmt=r=>env.DB.prepare(`INSERT OR IGNORE INTO wa_message_guard (k, kind, client_id, phone_id, phone10, payload, reason, next_at, got_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(r.k, r.kind, Number(r.client_id)||0, String(r.phone_id||''), last10(r.phone), JSON.stringify(r.payload), r.reason||'', now+(r.delay||0), now);
  for(let i=0;i<rows.length;i+=50) await env.DB.batch(rows.slice(i, i+50).map(stmt));
  return rows.map(r=>r.k);
}

// Messages sent from the phone app (travelCrmParseEchoes rows). Throws when they can't be written.
export function wagHoldEchoes(env, echoes){
  return hold(env, (echoes||[]).map(e=>({k:`echo:${e.id||`${e.phone_number_id}:${e.to}:${e.ts}:${e.text||e.media?.media_id||''}`}`, kind:'echo', phone_id:e.phone_number_id, phone:e.to, payload:e})));
}
// A whole Meta delivery that carries messages ('' when it carries none, e.g. only delivery ticks).
export async function wagHoldDelivery(env, body, payload){
  const ids=[];
  for(const en of body?.entry||[]) for(const ch of en?.changes||[]) for(const m of [...(ch?.value?.messages||[]), ...(ch?.value?.message_echoes||[])]) ids.push(String(m?.id||''));
  if(!ids.length) return '';
  const h=new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload.raw)));
  const k='delivery:'+[...h].slice(0, 16).map(b=>b.toString(16).padStart(2, '0')).join('');
  // Its first attempt runs right away in the webhook, so the cron leaves it alone for the lease.
  await hold(env, [{k, kind:'delivery', payload, delay:LEASE_MS}]);
  return k;
}
// A file that could not be copied to storage yet.
export async function wagHoldMedia(env, {id, url, client_id}){
  if(!id||!url) return;
  await hold(env, [{k:`media:${id}`, kind:'media', client_id, payload:{url}, reason:'media', delay:MIN}]).catch(e=>console.error('[wa-guard] media', e?.message||e));
}
// The delivery's own first attempt: everything handled → gone; otherwise it stays for the cron.
export async function wagFinishDelivery(env, k, failed=''){
  if(!k) return;
  if(!failed) await env.DB.prepare('DELETE FROM wa_message_guard WHERE k=?').bind(k).run().catch(()=>{});
  else await env.DB.prepare('UPDATE wa_message_guard SET reason=?, tries=1, next_at=? WHERE k=?').bind(String(failed).slice(0, 200), Date.now()+MIN, k).run().catch(()=>{});
}
// A lead for this number now exists: what the phone app sent them before goes into the chat now.
export async function wagWake(env, phone){
  const p=last10(phone);
  if(!env?.DB||p.length<8) return;
  await env.DB.prepare(`UPDATE wa_message_guard SET next_at=? WHERE phone10=? AND state='wait' AND reason='no_lead'`).bind(Date.now(), p).run().catch(()=>{});
}

// Tries what is due (or just `keys`). handlers[kind](payload) → {ok:true} | {reason}, plus
// client_id when known. A handler that throws counts as a failed try.
export async function wagRun(env, handlers, {keys=null, limit=60, now=Date.now(), onLost=null, budgetMs=25000}={}){
  const out={done:0, waiting:0, lost:0};
  if(!env?.DB||(keys&&!keys.length)) return out;
  await ensure(env);
  const started=Date.now();
  let rows=[];
  if(keys) for(let i=0;i<keys.length;i+=50){
    const part=keys.slice(i, i+50);
    rows.push(...((await env.DB.prepare(`SELECT * FROM wa_message_guard WHERE k IN (${part.map(()=>'?').join(',')}) AND state='wait' AND next_at<=? ORDER BY rowid`).bind(...part, now).all())?.results||[]));
  }else rows=(await env.DB.prepare(`SELECT * FROM wa_message_guard WHERE state='wait' AND next_at<=? ORDER BY next_at, rowid LIMIT ?`).bind(now, limit).all())?.results||[];
  for(const r of rows){
    if(Date.now()-started>budgetMs) break; // the rest is still due on the next tick
    const claim=await env.DB.prepare(`UPDATE wa_message_guard SET next_at=?, tries=tries+1 WHERE k=? AND state='wait' AND next_at=?`).bind(now+LEASE_MS, r.k, r.next_at).run();
    if(!claim?.meta?.changes) continue;
    let res;
    try{ res=await handlers[r.kind](JSON.parse(r.payload)); }
    catch(e){ res={reason:'error: '+(e?.message||e)}; }
    const cid=Number(res?.client_id)||Number(r.client_id)||0;
    if(res?.ok){
      out.done++;
      if(r.kind==='echo') await env.DB.prepare(`UPDATE wa_message_guard SET state='done', reason='', payload='', client_id=?, next_at=? WHERE k=?`).bind(cid, now+KEEP_DONE_MS, r.k).run();
      else await env.DB.prepare('DELETE FROM wa_message_guard WHERE k=?').bind(r.k).run();
      continue;
    }
    const reason=String(res?.reason||'error').slice(0, 200), tries=Number(r.tries)+1;
    if(now-Number(r.got_at)>=wagExpiryMs(r.kind, reason)){
      out.lost++;
      await env.DB.prepare(`UPDATE wa_message_guard SET state='lost', reason=?, payload='', client_id=?, next_at=? WHERE k=?`).bind(reason, cid, now+KEEP_LOST_MS, r.k).run();
      // A contact who never became a lead, or a number on no account, is not a fault.
      if(onLost&&reason!=='no_lead'&&reason!=='no_account') await Promise.resolve(onLost({kind:r.kind, reason, client_id:cid})).catch(()=>{});
      continue;
    }
    out.waiting++;
    await env.DB.prepare('UPDATE wa_message_guard SET reason=?, client_id=?, next_at=? WHERE k=?').bind(reason, cid, now+wagDelayMs(tries), r.k).run();
  }
  if(!keys) await env.DB.prepare(`DELETE FROM wa_message_guard WHERE state IN ('done','lost') AND next_at<=?`).bind(now).run().catch(()=>{});
  return out;
}

// For Settings → Inbox Pro → health: what is waiting for this account, and when each of its numbers
// last delivered a message sent from the phone.
export async function wagStatus(env, clientId, now=Date.now()){
  await ensure(env);
  const {results}=await env.DB.prepare(`SELECT state, reason, got_at FROM wa_message_guard WHERE client_id=? AND state IN ('wait','lost') LIMIT 2000`).bind(Number(clientId)).all();
  const out={no_lead:0, retrying:0, lost:0};
  for(const r of results||[]){
    if(r.reason==='no_lead') out.no_lead+=r.state==='wait'?1:0;
    else if(r.state==='lost') out.lost++;
    else if(now-Number(r.got_at)>5*MIN) out.retrying++;
  }
  return out;
}
export async function wagLastEcho(env, phoneId){
  await ensure(env);
  return Number((await env.DB.prepare(`SELECT MAX(got_at) AS at FROM wa_message_guard WHERE phone_id=? AND kind='echo'`).bind(String(phoneId)).first())?.at)||0;
}
