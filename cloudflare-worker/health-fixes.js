// ── Health Check → one-click fixes (Settings → Integrations → 🩺 Health Check) ────────────────────
// A switch next to the health checks that have a safe automatic fix. Every fix is OFF until the
// account owner / an admin switches it on, and each one fails open: if its own lookup errors, the
// app carries on exactly as it would without the fix. Nothing here changes behaviour for an account
// that hasn't switched a fix on.
//
//   check            fix                 what it does when on
//   db_duplicates    dup_leads           a new lead (incoming chat, lead form, website, calendar)
//                                        whose phone (last 10 digits) is already on a lead of this
//                                        account reuses that lead; only its empty fields are filled.
//   bot_duplicates   reply_guard         the bot never sends the same text to the same chat twice
//                                        within 2 minutes (two webhooks answering one message).
//   crm_tasks        tasks_tidy          once a day (and right away), open tasks 30+ days past due
//                                        are marked cancelled.
//   crm_lead_assignment assign_unassigned  the existing Lead Routing "assign unassigned leads"
//                                        switch (lead_routing.assignUnassigned.enabled).
//   recovery_engine  recovery_off        turns the Follow-up Recovery Engine off for this account
//                                        (recovery_enabled='No'); it can't run on the shared Leads
//                                        table, so the check stops warning about it.
// The first three are stored here in D1 (health_fixes); the last two are the client's own settings.
//
// deps = { ncFetch, leadsTable, getClientByIdFresh, patchClientFields, ensureClientColumns }

export const HF_FIXES={
  dup_leads:{check:'db_duplicates', label:'Stop new duplicate leads',
    desc:'A new lead whose phone number is already on another lead reuses that lead instead of making a copy. Only empty fields on the existing lead are filled in. Applies to chats, lead forms, the website and calendar — leads you add or import by hand are not changed.'},
  reply_guard:{check:'bot_duplicates', label:'Block repeated bot replies',
    desc:'The bot won\'t send the exact same reply to the same chat twice within 2 minutes.'},
  tasks_tidy:{check:'crm_tasks', label:'Auto-close very old overdue tasks',
    desc:'Once a day, open tasks more than 30 days past their due date are marked Cancelled.'},
  assign_unassigned:{check:'crm_lead_assignment', label:'Auto-assign unassigned leads',
    desc:'Leads with no owner go to your team in turn — the same switch as Lead Routing → Assign unassigned leads.'},
  recovery_off:{check:'recovery_engine', label:'Turn off the Recovery Engine for this account',
    desc:'This account\'s leads live in the shared Leads table, which the Recovery Engine can\'t use safely, so it never runs here. Switching this on stops the warning. Your follow-ups are not affected.'},
};
const STORED=new Set(['dup_leads', 'reply_guard', 'tasks_tidy']);
export const HF_TASK_DAYS=30;
const REPLY_WINDOW_MS=120000;

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS health_fixes (client_id INTEGER NOT NULL, fix TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT '', applied INTEGER NOT NULL DEFAULT 0, last_applied_at TEXT, PRIMARY KEY (client_id, fix))`,
  `CREATE TABLE IF NOT EXISTS health_reply_guard (k TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
];
let _ready=new WeakMap();
let _on=new Map();   // `${cid}` → {at, set:Set(fix)}
export function hfResetCaches(){ _ready=new WeakMap(); _on=new Map(); }

export async function hfEnsure(env){
  let p=_ready.get(env.DB);
  if(!p){ p=(async()=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); })().catch(e=>{ _ready.delete(env.DB); throw e; }); _ready.set(env.DB, p); }
  return p;
}

// Is a stored fix on for this client? Cached a minute per isolate; any error → off.
export async function hfIsOn(env, cid, fix){
  cid=Number(cid);
  if(!env?.DB || !cid) return false;
  const hit=_on.get(cid);
  if(hit && Date.now()-hit.at<60000) return hit.set.has(fix);
  const set=new Set();
  try{ for(const r of (await env.DB.prepare(`SELECT fix FROM health_fixes WHERE client_id=? AND enabled=1`).bind(cid).all()).results||[]) set.add(r.fix); }catch(e){}
  _on.set(cid, {at:Date.now(), set});
  return set.has(fix);
}

async function bump(env, cid, fix, n){
  if(!n) return;
  try{ await env.DB.prepare(`UPDATE health_fixes SET applied=applied+?, last_applied_at=? WHERE client_id=? AND fix=?`).bind(n, new Date().toISOString(), Number(cid), fix).run(); }catch(e){}
}

// ── reply_guard ──────────────────────────────────────────────────────────────────────────────────
const hash=s=>{ let h=2166136261; for(let i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h, 16777619); } return (h>>>0).toString(36)+':'+s.length; };
const guardKey=(cid, convId, text)=>`${Number(cid)}:${String(convId)}:${hash(String(text).trim())}`;
// true = go ahead and send; false = the same text went to this chat < 2 min ago (skip it).
// force: another setting (🧠 Understand previous answers) wants the guard on for this account.
export async function hfReplyClaim(env, cid, convId, text, {force=false}={}){
  try{
    if(!convId || !text) return true;
    if(force) await hfEnsure(env);
    else if(!await hfIsOn(env, cid, 'reply_guard')) return true;
    const now=Date.now();
    const r=await env.DB.prepare(`INSERT INTO health_reply_guard (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at=excluded.at WHERE health_reply_guard.at < ?`)
      .bind(guardKey(cid, convId, text), now, now-REPLY_WINDOW_MS).run();
    if(Number(r?.meta?.changes)>0) return true;
    await bump(env, cid, 'reply_guard', 1);
    return false;
  }catch(e){ return true; }
}
// A send that then failed must not block its own retry.
export async function hfReplyRelease(env, cid, convId, text, {force=false}={}){
  try{ if(convId && text && (force || await hfIsOn(env, cid, 'reply_guard'))) await env.DB.prepare(`DELETE FROM health_reply_guard WHERE k=?`).bind(guardKey(cid, convId, text)).run(); }catch(e){}
}

// ── dup_leads ────────────────────────────────────────────────────────────────────────────────────
export function hfPhoneKey(phone){
  const s=String(phone||'').trim();
  if(!/^\+?[\d\s\-().]{7,}$/.test(s)) return '';     // not a phone number (e.g. an Instagram key)
  const d=s.replace(/\D/g, '');
  return d.length>=8?d.slice(-10):'';
}
const blank=v=>v===null || v===undefined || (typeof v==='string' && !v.trim());
const NEVER_FILL=new Set(['Id', 'ClientId', 'CreatedVia', 'CreatedBy', 'Phone']);
const ALWAYS_SET=new Set(['LastProcessedMessageId']);   // the engine's per-message bookkeeping

// Called before a lead is created. Returns a NocoDB-shaped Response ({Id} of the existing lead)
// when the fix is on and a lead with the same phone exists, else null (create as usual).
export async function hfReuseDuplicateLead(env, deps, body){
  try{
    if(!body || Array.isArray(body)) return null;
    const cid=Number(body.ClientId);
    const key=hfPhoneKey(body.Phone);
    if(!cid || !key || !await hfIsOn(env, cid, 'dup_leads')) return null;
    // NocoDB can't strip spaces/dashes, so match the last 4 digits (stored "+91 92074 44435" still
    // ends in them) and compare the whole number here.
    const where=encodeURIComponent(`(ClientId,eq,${cid})~and(Phone,like,%${key.slice(-4)})`);
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${where}&sort=Id&limit=200`);
    if(!r.ok) return null;
    const found=((await r.json().catch(()=>({})))?.list||[]).find(x=>hfPhoneKey(x.Phone)===key);
    if(!found?.Id) return null;
    const patch={};
    for(const [k, v] of Object.entries(body)){
      if(NEVER_FILL.has(k) || blank(v)) continue;
      if(k in found && (ALWAYS_SET.has(k) || blank(found[k]))) patch[k]=v;   // only columns the row has
    }
    if(Object.keys(patch).length){
      const p=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:{Id:Number(found.Id), ...patch}});
      if(!p.ok) return null;   // couldn't update it — create the lead as usual rather than lose data
    }
    await bump(env, cid, 'dup_leads', 1);
    return new Response(JSON.stringify({Id:Number(found.Id)}), {status:200, headers:{'Content-Type':'application/json', 'x-health-fix':'dup_leads'}});
  }catch(e){ return null; }
}

// ── tasks_tidy ───────────────────────────────────────────────────────────────────────────────────
export async function hfTidyTasks(env, cid, now=Date.now()){
  const cutoff=new Date(now-HF_TASK_DAYS*86400000).toISOString().slice(0, 10);
  const r=await env.DB.prepare(`UPDATE pm_tasks SET status='cancelled', updated_at=? WHERE client_id=? AND status NOT IN ('done','completed','cancelled') AND due_date IS NOT NULL AND due_date!='' AND substr(due_date,1,10)<?`)
    .bind(new Date(now).toISOString(), Number(cid), cutoff).run();
  const n=Number(r?.meta?.changes||0);
  await bump(env, cid, 'tasks_tidy', n);
  return n;
}

export async function hfRunDaily(env){
  if(!env?.DB) return;
  let rows=[];
  try{ rows=(await env.DB.prepare(`SELECT client_id, fix FROM health_fixes WHERE enabled=1`).all()).results||[]; }catch(e){ return; }
  for(const r of rows) if(r.fix==='tasks_tidy') await hfTidyTasks(env, r.client_id).catch(e=>console.error('[health-fixes] tasks', r.client_id, e?.message||e));
  try{ await env.DB.prepare(`DELETE FROM health_reply_guard WHERE at<?`).bind(Date.now()-86400000).run(); }catch(e){}
}

// ── settings ─────────────────────────────────────────────────────────────────────────────────────
function routingOf(c){ try{ return JSON.parse(c?.lead_routing||'{}')||{}; }catch(e){ return {}; } }

export async function hfList(env, c){
  const cid=Number(c.Id);
  const stored=new Map();
  if(env?.DB){
    await hfEnsure(env);
    for(const r of (await env.DB.prepare(`SELECT * FROM health_fixes WHERE client_id=?`).bind(cid).all()).results||[]) stored.set(r.fix, r);
  }
  const out={};
  for(const [fix, f] of Object.entries(HF_FIXES)){
    let on, applied=0, last=null;
    if(STORED.has(fix)){ const s=stored.get(fix); on=!!s?.enabled; applied=Number(s?.applied||0); last=s?.last_applied_at||null; if(!env?.DB) continue; }
    else if(fix==='assign_unassigned') on=routingOf(c).assignUnassigned?.enabled===true;
    else if(fix==='recovery_off') on=c.recovery_enabled==='No';
    out[fix]={...f, on, applied, last_applied_at:last};
  }
  return out;
}

export async function hfSet(env, deps, c, fix, on, by){
  if(!HF_FIXES[fix]) throw Object.assign(new Error('Unknown fix'), {status:400});
  const cid=Number(c.Id);
  on=!!on;
  if(STORED.has(fix)){
    if(!env?.DB) throw Object.assign(new Error('Not available on this server'), {status:503});
    await hfEnsure(env);
    await env.DB.prepare(`INSERT INTO health_fixes (client_id, fix, enabled, updated_at, updated_by) VALUES (?,?,?,?,?)
      ON CONFLICT(client_id, fix) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
      .bind(cid, fix, on?1:0, new Date().toISOString(), String(by||'').slice(0, 200)).run();
    _on.delete(cid);
    if(on && fix==='tasks_tidy') await hfTidyTasks(env, cid);
  }
  else if(fix==='assign_unassigned'){
    const fresh=await deps.getClientByIdFresh(env, cid);
    const routing=routingOf(fresh);
    routing.assignUnassigned={...(routing.assignUnassigned||{}), enabled:on};
    await deps.patchClientFields(env, cid, {lead_routing:JSON.stringify(routing)});
  }
  else if(fix==='recovery_off'){
    await deps.ensureClientColumns(env, ['recovery_enabled']).catch(()=>{});
    await deps.patchClientFields(env, cid, {recovery_enabled:on?'No':''});
  }
  const fresh=fix==='assign_unassigned'||fix==='recovery_off'?await deps.getClientByIdFresh(env, cid):c;
  return hfList(env, fresh||c);
}
