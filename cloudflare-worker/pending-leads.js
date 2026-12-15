import {isolateOnce} from './isolate-once.js';
// Pending leads — a new customer is never lost because NocoDB was slow or down.
//
// A new chat lead is born with one NocoDB POST (ncCreateLead in worker.js). Its Id is what every
// other store keys on: the Chats list (chats-v2.js), the message log (lead_messages), the Leads
// page. Before this file, a POST that timed out (NocoDB answering after 45 s, or not at all) left
// the turn with no Id: the bot could still reply, but the customer never appeared in Chats or
// Leads, and nothing tried again — the lead was simply gone.
//
// Now:
//   plPark(env, body)                    — ncCreateLead couldn't create the row: keep the lead body
//                                          in D1, merged with any later attempt for the same phone.
//   plParkMessage(env, cid, phone, msg)  — a message of that turn that had no lead to land on.
//   plDrain(env, deps)                   — every minute (cron): for each due row, reuse the lead if
//                                          NocoDB now has one for that phone (an earlier POST that
//                                          did land, or the customer's next message), else create
//                                          it; then replay the parked messages into Chats and mark
//                                          the row done. NocoDB still failing → back off and retry
//                                          (1 min, 2, 4 … up to 30 min) for up to 7 days.
//
// deps = { findLead(env, cid, phone) → Id | null (throws when NocoDB can't answer),
//          createLead(env, body) → Id | null (no parking — never re-enters plPark),
//          insertMessage(env, leadId, cid, msg), setClaim(env, cid, phone, leadId),
//          onCreated(env, cid, leadId, row)?, report(env, title, err, meta)? }
// This file imports nothing from worker.js.

export const PL_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS pending_leads (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, phone TEXT NOT NULL, body_json TEXT NOT NULL DEFAULT '{}', messages_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, lead_id INTEGER, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_pending_leads_due ON pending_leads(status, next_at)`,
  `CREATE INDEX IF NOT EXISTS idx_pending_leads_phone ON pending_leads(client_id, phone, status)`,
];
export const PL_FIRST_RETRY_MS=60*1000;
export const PL_MAX_BACKOFF_MS=30*60*1000;
export const PL_MAX_AGE_MS=7*24*60*60*1000;
export const PL_MAX_MESSAGES=60;
const PL_CLAIM_MS=5*60*1000;   // a drain that dies mid-row hands the row back after this
const PL_REPORT_AT_TRIES=3;    // tell ops once a lead has been waiting a few minutes

const _ready=isolateOnce(async env=>{ for(const s of PL_SCHEMA) await env.DB.prepare(s).run(); return true; });
export function _resetPendingLeads(){ _ready.reset(); }
async function plEnsure(env){
  if(!env?.DB) return false;
  return _ready(env);
}
const plKey=phone=>String(phone||'').trim();

async function plOpenRow(env, cid, phone){
  return env.DB.prepare(`SELECT * FROM pending_leads WHERE client_id=? AND phone=? AND status='pending' ORDER BY id DESC LIMIT 1`).bind(cid, phone).first();
}
const parse=(s, d)=>{ try{ const v=JSON.parse(s||''); return v??d; }catch(e){ return d; } };

// Keeps a lead NocoDB refused. Later attempts for the same customer merge into the same row
// (newer fields win), so the lead that is finally created carries the latest name, stage, history.
export async function plPark(env, body, {now=Date.now(), error=''}={}){
  try{
    if(!body || Array.isArray(body)) return false;
    const cid=Number(body.ClientId)||0, phone=plKey(body.Phone);
    if(!cid || !phone || !await plEnsure(env)) return false;
    const clean={...body}; delete clean.Id; delete clean._adSource;
    const row=await plOpenRow(env, cid, phone);
    if(row){
      const merged={...parse(row.body_json, {}), ...clean};
      await env.DB.prepare(`UPDATE pending_leads SET body_json=?, last_error=?, updated_at=? WHERE id=?`)
        .bind(JSON.stringify(merged), String(error||row.last_error||'').slice(0,300), now, row.id).run();
    }else{
      await env.DB.prepare(`INSERT INTO pending_leads (client_id, phone, body_json, messages_json, status, tries, next_at, last_error, created_at, updated_at) VALUES (?,?,?,'[]','pending',0,?,?,?,?)`)
        .bind(cid, phone, JSON.stringify(clean), now+PL_FIRST_RETRY_MS, String(error||'').slice(0,300), now, now).run();
    }
    return true;
  }catch(e){ console.error('[pending-leads] park', e?.message||e); return false; }
}

// A message that had no lead Id to be written under. Creates the row if the lead itself wasn't
// parked yet (e.g. a path that never called ncCreateLead).
export async function plParkMessage(env, clientId, phone, msg, {now=Date.now()}={}){
  try{
    const cid=Number(clientId)||0, key=plKey(phone);
    if(!cid || !key || !msg || !await plEnsure(env)) return false;
    let row=await plOpenRow(env, cid, key);
    if(!row){
      await plPark(env, {ClientId:String(cid), Phone:key, Stage:'new', CreatedVia:'chatwoot'}, {now});
      row=await plOpenRow(env, cid, key);
      if(!row) return false;
    }
    const msgs=parse(row.messages_json, []);
    msgs.push({...msg, ts:msg.ts||new Date(now).toISOString()});
    await env.DB.prepare(`UPDATE pending_leads SET messages_json=?, updated_at=? WHERE id=?`)
      .bind(JSON.stringify(msgs.slice(-PL_MAX_MESSAGES)), now, row.id).run();
    return true;
  }catch(e){ console.error('[pending-leads] park message', e?.message||e); return false; }
}

// The lead parked for this customer (its latest fields, ConvHistory included), or null. While
// NocoDB can't be read, this is what the bot knows of a customer it already talked to.
export async function plPeek(env, clientId, phone){
  try{
    const cid=Number(clientId)||0, key=plKey(phone);
    if(!cid || !key || !await plEnsure(env)) return null;
    const row=await plOpenRow(env, cid, key);
    return row?parse(row.body_json, null):null;
  }catch(e){ return null; }
}

export async function plPendingCount(env, clientId){
  try{
    if(!await plEnsure(env)) return 0;
    const r=clientId
      ? await env.DB.prepare(`SELECT COUNT(*) AS n FROM pending_leads WHERE status='pending' AND client_id=?`).bind(Number(clientId)).first()
      : await env.DB.prepare(`SELECT COUNT(*) AS n FROM pending_leads WHERE status='pending'`).first();
    return Number(r?.n)||0;
  }catch(e){ return 0; }
}

export function plBackoffMs(tries){ return Math.min(PL_FIRST_RETRY_MS*2**Math.max(0, tries-1), PL_MAX_BACKOFF_MS); }

// Creates the parked leads whose retry is due. Stops at the first NocoDB failure — when it is down,
// every other row would only wait out the same timeout — and leaves the rest for the next minute.
export async function plDrain(env, deps, {now=Date.now(), limit=25}={}){
  const out={created:0, reused:0, failed:0, gaveUp:0};
  if(!await plEnsure(env).catch(()=>false)) return out;
  const due=(await env.DB.prepare(`SELECT * FROM pending_leads WHERE status='pending' AND next_at<=? ORDER BY id LIMIT ?`).bind(now, limit).all())?.results||[];
  for(const row of due){
    // Take the row (another drain may be running): only one of them moves next_at forward.
    const took=await env.DB.prepare(`UPDATE pending_leads SET next_at=? WHERE id=? AND status='pending' AND next_at<=?`).bind(now+PL_CLAIM_MS, row.id, now).run();
    if(!took?.meta?.changes) continue;
    const cid=Number(row.client_id), phone=row.phone, body=parse(row.body_json, {});
    let leadId=null, reused=false, err='';
    try{
      leadId=await deps.findLead(env, cid, phone);
      if(leadId) reused=true;
      else leadId=await deps.createLead(env, {...body, ClientId:String(cid), Phone:phone});
      if(!leadId) err='NocoDB did not create the lead';
    }catch(e){ err=String(e?.message||e||'error'); }

    if(!leadId){
      const tries=Number(row.tries)+1;
      if(now-Number(row.created_at)>=PL_MAX_AGE_MS){
        await env.DB.prepare(`UPDATE pending_leads SET status='failed', tries=?, last_error=?, updated_at=? WHERE id=?`).bind(tries, err.slice(0,300), now, row.id).run();
        out.gaveUp++;
        await deps.report?.(env, 'Pending lead given up after 7 days — add it by hand', new Error(err), {clientId:cid, phone});
      }else{
        await env.DB.prepare(`UPDATE pending_leads SET tries=?, next_at=?, last_error=?, updated_at=? WHERE id=?`).bind(tries, now+plBackoffMs(tries), err.slice(0,300), now, row.id).run();
        if(tries===PL_REPORT_AT_TRIES) await deps.report?.(env, 'New leads are waiting for NocoDB (saved in D1, retrying)', new Error(err), {clientId:cid, phone});
      }
      out.failed++;
      break;
    }

    // Lead exists now: put the parked messages into Chats, then point later webhooks at it.
    for(const m of parse(row.messages_json, [])){
      try{ await deps.insertMessage(env, leadId, cid, m); }catch(e){}
    }
    try{ await deps.setClaim?.(env, cid, phone, leadId); }catch(e){}
    await env.DB.prepare(`UPDATE pending_leads SET status='done', lead_id=?, updated_at=? WHERE id=?`).bind(Number(leadId), now, row.id).run();
    // Any other open row for the same customer (parked while this one was being drained) joins it.
    await env.DB.prepare(`UPDATE pending_leads SET next_at=? WHERE client_id=? AND phone=? AND status='pending'`).bind(now, cid, phone).run();
    try{ await deps.onCreated?.(env, cid, leadId, {reused, phone}); }catch(e){}
    if(reused) out.reused++; else out.created++;
  }
  return out;
}
