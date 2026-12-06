// AI Reply access per client: plan limits, the free AI period, and the Leadvyne admin switch.
//
// Who is affected: only clients with a row in ai_reply_access whose policy is 'v1'. Signup adds that
// row for every new account (aiReplyEnrollNew). Clients created before this shipped have no row, so
// they keep exactly what they had: AI Reply on every channel, no free-period end. The one control
// that also works for them is the admin On/Off switch (a row with policy '' that only stores it).
//
// Rules for a 'v1' client, checked on every incoming message before any AI call:
//   1. Admin switched AI Reply off                       → no AI reply.
//   2. Admin "Allow manually" (until a date, or no end)  → AI Reply on, plan channel limit if a plan is set.
//   3. Active plan (Stripe / Razorpay active or trialing, or a manual plan whose end date has not
//      passed): Basic (₹699 + GST) → no AI Reply; ₹1999 → 3 AI channels; Business Intelligence (₹5,999) → 8; ₹6999 → 10.
//   4. No active plan → AI Reply only until free_until: 15 days from signup (the trial), or 15 days
//      from when a paid AI plan stopped being active (grace). The admin can extend it.
// Whatever the result, the message is still saved to the CRM — only the AI reply is skipped.
//
// Channel limit: an AI channel is a Chatwoot inbox that has used AI Reply. A channel takes a slot
// the first time AI answers on it, while slots are free; turning AI Reply off for a channel
// (Channels → AI Reply toggle) gives its slot back.

export const AI_FREE_DAYS=15;
// Channels allowed during the free period, when there is no paid plan to take the limit from.
export const AI_TRIAL_CHANNELS=3;
// AI channels per plan tier (PLAN_TIERS keys in worker.js). 0 = the plan has no AI Reply.
export const AI_PLAN_CHANNELS={basic:0, standard:3, business_intelligence:8, marketing_pro:10};
const ACTIVE_STATUSES=['active','trialing'];
const DAY_MS=86400000;

export const AI_ACCESS_DDL=[
  `CREATE TABLE IF NOT EXISTS ai_reply_access (client_id INTEGER PRIMARY KEY, policy TEXT NOT NULL DEFAULT '', admin_enabled INTEGER NOT NULL DEFAULT 1, free_until TEXT, admin_allow INTEGER NOT NULL DEFAULT 0, admin_allow_until TEXT, was_active INTEGER NOT NULL DEFAULT 0, last_limit INTEGER, grace_started_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS ai_reply_channels (client_id INTEGER NOT NULL, inbox_id INTEGER NOT NULL, claimed_at TEXT NOT NULL, PRIMARY KEY (client_id, inbox_id))`,
  `CREATE TABLE IF NOT EXISTS ai_reply_access_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT, reason TEXT, at TEXT NOT NULL)`,
];
const _ready=new WeakMap();
export function aiAccessEnsure(env){
  let p=_ready.get(env.DB);
  if(!p){ p=(async()=>{ for(const s of AI_ACCESS_DDL) await env.DB.prepare(s).run(); })().catch(e=>{ _ready.delete(env.DB); throw e; }); _ready.set(env.DB, p); }
  return p;
}

const iso=(ms)=>new Date(ms).toISOString();
const ts=(v)=>{ const t=v?Date.parse(v):NaN; return Number.isFinite(t)?t:null; };

// Is the client's plan paid up right now? Stripe/Razorpay sync write plan_status; Admin → Billing
// "manual" plans also carry an end date (plan_renews_at) that must not have passed.
export function aiPlanActive(c, now=Date.now()){
  const status=String(c?.plan_status||'').trim();
  if(!ACTIVE_STATUSES.includes(status)) return false;
  if(String(c?.billing_provider||'')==='manual'){
    const end=ts(c?.plan_renews_at);
    if(end!==null && end<now) return false;
  }
  return true;
}
// AI channels for the client's plan tier; null = tier not set/unknown (no channel cap).
export function aiPlanChannelLimit(c){
  const tier=String(c?.plan_tier||'').trim();
  return Object.prototype.hasOwnProperty.call(AI_PLAN_CHANNELS, tier)?AI_PLAN_CHANNELS[tier]:null;
}
function adminAllowed(row, now){
  if(!Number(row?.admin_allow)) return false;
  const until=ts(row.admin_allow_until);
  return until===null || until>=now;
}

// Pure decision. row: the client's ai_reply_access row (or null). Returns
//   {allowed, reason, limit (number|null = no cap), status, free_until, patch (row fields to save, or null)}
export function aiReplyDecide(row, c, now=Date.now()){
  const base={limit:null, free_until:row?.free_until||null, patch:null};
  if(row && Number(row.admin_enabled)===0) return {...base, allowed:false, reason:'admin-off', status:'off'};
  if(!row || row.policy!=='v1') return {...base, allowed:true, reason:'legacy', status:'legacy'};

  const planLimit=aiPlanChannelLimit(c);
  if(adminAllowed(row, now)) return {...base, allowed:true, reason:'admin-allowed', status:'admin_allowed', limit:planLimit};

  if(aiPlanActive(c, now)){
    const patch={};
    if(!Number(row.was_active)) patch.was_active=1;
    if((row.last_limit??null)!==planLimit) patch.last_limit=planLimit;
    if(row.grace_started_at) patch.grace_started_at=null; // paid again: the next lapse gets a fresh grace
    const out={...base, patch:Object.keys(patch).length?patch:null, limit:planLimit};
    if(planLimit===0) return {...out, allowed:false, reason:'plan-no-ai', status:'plan_no_ai'};
    return {...out, allowed:true, reason:'plan-active', status:'active'};
  }

  // No active plan. A paid plan that had AI Reply just lapsed → 15-day grace, started once per lapse.
  let freeUntil=ts(row.free_until);
  let patch=null;
  const lastLimit=row.last_limit===null||row.last_limit===undefined?null:Number(row.last_limit);
  if(Number(row.was_active) && !row.grace_started_at && lastLimit!==0){
    const graceEnd=now+AI_FREE_DAYS*DAY_MS;
    if(freeUntil===null || graceEnd>freeUntil) freeUntil=graceEnd;
    patch={grace_started_at:iso(now), free_until:iso(freeUntil)};
  }
  const limit=lastLimit===null?AI_TRIAL_CHANNELS:lastLimit;
  const inGrace=!!(row.grace_started_at||patch?.grace_started_at);
  const out={...base, patch, free_until:freeUntil===null?null:iso(freeUntil), limit};
  if(freeUntil!==null && now<=freeUntil && limit!==0) return {...out, allowed:true, reason:inGrace?'grace':'trial', status:inGrace?'grace':'trial'};
  return {...out, allowed:false, reason:inGrace?'grace-ended':'trial-ended', status:'expired'};
}

export async function aiAccessRow(env, clientId){
  await aiAccessEnsure(env);
  return await env.DB.prepare(`SELECT * FROM ai_reply_access WHERE client_id=?`).bind(Number(clientId)).first()||null;
}
async function saveRow(env, clientId, fields, by='system'){
  const now=iso(Date.now());
  const cols=Object.keys(fields);
  const sets=cols.map(k=>`${k}=excluded.${k}`).concat(['updated_at=excluded.updated_at','updated_by=excluded.updated_by']).join(', ');
  await env.DB.prepare(`INSERT INTO ai_reply_access (client_id, ${cols.join(', ')}, created_at, updated_at, updated_by) VALUES (?, ${cols.map(()=>'?').join(', ')}, ?, ?, ?)
    ON CONFLICT(client_id) DO UPDATE SET ${sets}`).bind(Number(clientId), ...cols.map(k=>fields[k]??null), now, now, by).run();
}
async function logAction(env, clientId, action, detail, reason){
  await env.DB.prepare(`INSERT INTO ai_reply_access_log (client_id, action, detail, reason, at) VALUES (?,?,?,?,?)`)
    .bind(Number(clientId), action, detail||null, reason||null, iso(Date.now())).run().catch(()=>{});
}

// Signup: puts a new account on the new rules with its 15 free days. Never overwrites an existing row.
export async function aiReplyEnrollNew(env, clientId, now=Date.now()){
  if(!env?.DB || !clientId) return;
  await aiAccessEnsure(env);
  const at=iso(now);
  await env.DB.prepare(`INSERT OR IGNORE INTO ai_reply_access (client_id, policy, admin_enabled, free_until, created_at, updated_at, updated_by) VALUES (?, 'v1', 1, ?, ?, ?, 'signup')`)
    .bind(Number(clientId), iso(now+AI_FREE_DAYS*DAY_MS), at, at).run();
}

// Channel slot: true when this inbox may use AI Reply under `limit`. Claims a free slot atomically.
export async function aiClaimChannel(env, clientId, inboxId, limit){
  if(limit===null || limit===undefined || !inboxId) return true;
  const cid=Number(clientId), iid=Number(inboxId);
  const have=await env.DB.prepare(`SELECT 1 AS x FROM ai_reply_channels WHERE client_id=? AND inbox_id=?`).bind(cid, iid).first();
  if(have) return true;
  const r=await env.DB.prepare(`INSERT OR IGNORE INTO ai_reply_channels (client_id, inbox_id, claimed_at)
    SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM ai_reply_channels WHERE client_id=?) < ?`).bind(cid, iid, iso(Date.now()), cid, Number(limit)).run();
  return Number(r?.meta?.changes||0)>0;
}
export async function aiReleaseChannel(env, clientId, inboxId){
  if(!env?.DB) return;
  await aiAccessEnsure(env);
  await env.DB.prepare(`DELETE FROM ai_reply_channels WHERE client_id=? AND inbox_id=?`).bind(Number(clientId), Number(inboxId)).run();
}
export async function aiChannelsUsed(env, clientId){
  const {results}=await env.DB.prepare(`SELECT inbox_id FROM ai_reply_channels WHERE client_id=? ORDER BY claimed_at`).bind(Number(clientId)).all();
  return (results||[]).map(r=>Number(r.inbox_id));
}

// The webhook gate. Returns {allowed, reason, detail}. Fails open on a database error so a D1
// hiccup never silences every client's bot.
export async function aiReplyGate(env, c, inboxId, now=Date.now()){
  if(!env?.DB || !c?.Id) return {allowed:true, reason:'no-db'};
  try{
    const row=await aiAccessRow(env, c.Id);
    const d=aiReplyDecide(row, c, now);
    if(d.patch) await saveRow(env, c.Id, d.patch).catch(()=>{});
    if(!d.allowed) return {allowed:false, reason:d.reason, detail:aiReasonText(d)};
    if(!await aiClaimChannel(env, c.Id, inboxId, d.limit)) return {allowed:false, reason:'channel-limit', detail:`AI Reply is on for ${d.limit} channel${d.limit===1?'':'s'} already (plan limit) — lead collected, no AI reply on inbox ${inboxId}`};
    return {allowed:true, reason:d.reason};
  }catch(e){ return {allowed:true, reason:'gate-error', error:e.message}; }
}
export function aiReasonText(d){
  switch(d.reason){
    case 'admin-off': return 'AI Reply switched off by Leadvyne admin — lead collected, no AI reply';
    case 'plan-no-ai': return 'Plan has no AI Reply (CRM & Broadcast only) — lead collected, no AI reply';
    case 'trial-ended': return `Free AI Reply period ended${d.free_until?' '+d.free_until.slice(0,10):''} — lead collected, no AI reply`;
    case 'grace-ended': return `Plan inactive and the 15-day AI Reply grace ended${d.free_until?' '+d.free_until.slice(0,10):''} — lead collected, no AI reply`;
    default: return d.reason;
  }
}

// Turning AI Reply ON for a channel from Channels settings: refuse when the plan's slots are full.
// Returns null when allowed, else the error text.
export async function aiCanTurnOnChannel(env, c, inboxId, now=Date.now()){
  if(!env?.DB || !c?.Id) return null;
  try{
    const row=await aiAccessRow(env, c.Id);
    const d=aiReplyDecide(row, c, now);
    if(d.limit===null) return null;
    if(d.limit===0) return 'Your plan does not include AI Reply. Upgrade to use AI Reply on your channels.';
    const used=(await aiChannelsUsed(env, c.Id)).filter(id=>id!==Number(inboxId));
    if(used.length>=d.limit) return `Your plan allows AI Reply on ${d.limit} channel${d.limit===1?'':'s'}, and ${used.length} already use it. Turn AI Reply off on another channel or upgrade your plan.`;
    return null;
  }catch(e){ return null; }
}

// Admin → Clients cards: status of every client in one D1 read. clients: client rows (plan fields).
// Returns {[id]: {status, policy, free_until, admin_enabled}}. Clients with no ai_reply_access row
// are 'legacy' (AI Reply on, no plan rules) and are left out to keep the answer small.
export async function aiReplyOverview(env, clients, now=Date.now()){
  await aiAccessEnsure(env);
  const {results}=await env.DB.prepare(`SELECT * FROM ai_reply_access`).all();
  const byId=new Map((clients||[]).map(c=>[Number(c.Id), c]));
  const out={};
  for(const row of results||[]){
    const d=aiReplyDecide(row, byId.get(Number(row.client_id))||{}, now);
    out[row.client_id]={status:d.status, policy:row.policy==='v1'?'new':'legacy', free_until:d.free_until||null, admin_enabled:Number(row.admin_enabled)!==0};
  }
  return out;
}

// Status for the admin panel and the client's own dashboard.
export async function aiReplyStatus(env, c, now=Date.now()){
  const row=await aiAccessRow(env, c.Id);
  const d=aiReplyDecide(row, c, now);
  const used=await aiChannelsUsed(env, c.Id);
  const fu=ts(d.free_until);
  return {
    client_id:Number(c.Id), policy:row?.policy==='v1'?'new':'legacy', status:d.status, allowed:d.allowed, reason:d.reason,
    admin_enabled:!row || Number(row.admin_enabled)!==0,
    admin_allow:!!Number(row?.admin_allow), admin_allow_until:row?.admin_allow_until||null,
    plan_tier:String(c.plan_tier||''), plan_active:aiPlanActive(c, now),
    free_until:d.free_until, days_left:fu!==null&&fu>=now?Math.ceil((fu-now)/DAY_MS):0,
    in_grace:!!row?.grace_started_at, channel_limit:d.limit, channels_used:used.length, channel_ids:used,
  };
}

// Admin actions. body: {client_id, action, days?, until?, reason?}
//   enable | disable       — the per-client AI Reply switch (works for every client)
//   extend                 — free period +days (from today if it already ended)
//   allow                  — manual allow until `until` (or no end); revoke_allow undoes it
//   enroll                 — put an existing client on the new rules (15 days from today)
//   reset_channels         — free all channel slots (they are re-taken as AI answers)
export async function aiAdminAction(env, body, now=Date.now()){
  const cid=Number(body?.client_id);
  if(!cid) return {ok:false, status:400, error:'client_id required'};
  await aiAccessEnsure(env);
  const row=await aiAccessRow(env, cid);
  const reason=String(body.reason||'').slice(0,300);
  const action=String(body.action||'');
  let fields, detail='';
  if(action==='enable'||action==='disable'){
    fields={admin_enabled:action==='enable'?1:0};
  }else if(action==='extend'){
    const days=Math.round(Number(body.days));
    if(!(days>=1 && days<=365)) return {ok:false, status:400, error:'days must be 1–365'};
    if(row?.policy!=='v1') return {ok:false, status:400, error:'This client is on the old rules (no free-period limit) — nothing to extend.'};
    const cur=ts(row.free_until);
    const from=cur!==null&&cur>now?cur:now;
    fields={free_until:iso(from+days*DAY_MS)}; detail=`+${days} days → ${fields.free_until.slice(0,10)}`;
  }else if(action==='allow'){
    let until=null;
    if(body.until){ const t=ts(body.until); if(t===null) return {ok:false, status:400, error:'until is not a valid date'}; until=iso(t); }
    fields={admin_allow:1, admin_allow_until:until}; detail=until?`until ${until.slice(0,10)}`:'no end date';
  }else if(action==='revoke_allow'){
    fields={admin_allow:0, admin_allow_until:null};
  }else if(action==='enroll'){
    if(row?.policy==='v1') return {ok:false, status:400, error:'Already on the new rules.'};
    fields={policy:'v1', free_until:iso(now+AI_FREE_DAYS*DAY_MS)}; detail=`free until ${fields.free_until.slice(0,10)}`;
  }else if(action==='reset_channels'){
    await env.DB.prepare(`DELETE FROM ai_reply_channels WHERE client_id=?`).bind(cid).run();
    await logAction(env, cid, action, '', reason);
    return {ok:true};
  }else return {ok:false, status:400, error:'Unknown action'};
  await saveRow(env, cid, fields, 'admin');
  await logAction(env, cid, action, detail, reason);
  return {ok:true};
}
export async function aiAdminLog(env, clientId, limit=20){
  await aiAccessEnsure(env);
  const {results}=await env.DB.prepare(`SELECT action, detail, reason, at FROM ai_reply_access_log WHERE client_id=? ORDER BY id DESC LIMIT ?`).bind(Number(clientId), limit).all();
  return results||[];
}
