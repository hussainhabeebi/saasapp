import {onceForKey, schemaMarked} from './isolate-once.js';
// ── Inbox Pro ────────────────────────────────────────────────────────────────────────────────────
// Per-client add-on that makes Leadvyne the main WhatsApp inbox. Off by default; nothing here runs
// for an account until Settings → Inbox Pro is switched on, and switching it off restores the old
// path (Meta → Chatwoot → Leadvyne).
//
// 1. Direct WhatsApp. Meta's webhook for the client's number is pointed at Leadvyne
//    (POST /inbox-pro/wa/webhook/<key>, a per-number override, so other clients are untouched).
//    Each inbound message gets a Leadvyne conversation id in a reserved range (IP_CONV_BASE+n,
//    far above any Chatwoot id) and is handed to the existing bot engine in the same shape a
//    Chatwoot webhook has, so the bot, CRM, follow-ups and Chats work unchanged. Replies go to Meta
//    directly: every Chatwoot API call the worker makes for a conversation in the reserved range is
//    answered here instead (ipInstallFetch), sending through the WhatsApp Cloud API and keeping the
//    thread in D1. Calls for any other conversation (Instagram and every non-Pro client) pass
//    through to Chatwoot untouched.
// 2. Pro inbox features, all wired to the Chats v2 model (conversations / lead_messages):
//    agent availability, teams, auto-assignment, business hours + away reply, automation rules,
//    CSAT, push notifications to closed browsers / the Android app, audit log and reports.
//
// Imports nothing from worker.js; worker.js passes helpers in as `deps` (IP_DEPS).

import { D1_BUSY_MESSAGE, d1IsOverloaded } from './d1-guard.js';
import {waExplain,waStatusErrorText} from './wa-errors.js';
import {wagHoldDelivery,wagFinishDelivery,wagHoldMedia,wagStatus,wagLastEcho} from './wa-message-guard.js';

export const IP_CONV_BASE=800000000000;   // Leadvyne-direct conversation ids: IP_CONV_BASE + row id
export const IP_MSG_BASE=900000000000;    // Leadvyne-direct message ids:      IP_MSG_BASE + row id
const GRAPH='https://graph.facebook.com/v24.0';
const ONLINE_MS=3*60*1000;                // an agent whose page hasn't checked in for 3 min is offline
const CSAT_WINDOW_MS=24*60*60*1000;
const CSAT_CHOICES=[{title:'😀 Great', value:'csat:5', score:5}, {title:'🙂 Okay', value:'csat:3', score:3}, {title:'🙁 Poor', value:'csat:1', score:1}];
const DAYS=['sun','mon','tue','wed','thu','fri','sat'];

export const IP_DEFAULTS=Object.freeze({
  wa_direct:true,
  auto_assign:{on:false, when:'handover', only_online:true, team_id:0, max_open:0},
  hours:{on:false, tz:'Asia/Kolkata', days:{mon:'09:00-18:00', tue:'09:00-18:00', wed:'09:00-18:00', thu:'09:00-18:00', fri:'09:00-18:00', sat:'10:00-14:00', sun:''},
    away_on:false, away_message:'Thanks for your message! Our team is away right now and will reply as soon as we are back.', away_every_h:12},
  csat:{on:false, message:'Thanks for chatting with us! How was your experience today?', thanks:'Thank you for your feedback 🙏'},
  notify:{push:true, inbound:'assigned'},
});

const lc=v=>String(v||'').trim().toLowerCase();
const nowIso=()=>new Date().toISOString();
const digits=v=>String(v||'').replace(/\D/g,'');
const parse=(v, d)=>{ if(v&&typeof v==='object') return v; try{ const x=JSON.parse(v||''); return x??d; }catch(e){ return d; } };
const clip=(v, n)=>String(v??'').slice(0, n);
const jres=(obj, status=200)=>new Response(JSON.stringify(obj), {status, headers:{'Content-Type':'application/json'}});
const httpErr=(msg, status=400)=>Object.assign(new Error(msg), {status});

export function ipIsDirectConvId(id){ const n=Number(id); return Number.isFinite(n)&&n>=IP_CONV_BASE&&n<IP_MSG_BASE; }
export function ipIsDirectMsgId(id){ const n=Number(id); return Number.isFinite(n)&&n>=IP_MSG_BASE; }

// ── Config ───────────────────────────────────────────────────────────────────────────────────────
// Stored config merged over the defaults one level deep (each section keeps keys the client never set).
export function ipConfig(raw){
  const cfg=parse(raw, {})||{};
  const out={};
  for(const [k, def] of Object.entries(IP_DEFAULTS)){
    const v=cfg[k];
    if(def&&typeof def==='object'&&!Array.isArray(def)) out[k]={...def, ...(v&&typeof v==='object'?v:{}), ...(k==='hours'?{days:{...def.days, ...(v?.days||{})}}:{})};
    else out[k]=v===undefined?def:v;
  }
  return out;
}
// Only the keys and shapes the UI may set; everything else is dropped.
export function ipSanitizeConfig(input){
  const c=ipConfig(input);
  const t=(v, n)=>clip(String(v??'').trim(), n);
  const hhmm=/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
  const days={};
  for(const d of DAYS){
    const ranges=String(c.hours.days[d]||'').split(',').map(x=>x.replace(/\s+/g,'')).filter(x=>hhmm.test(x));
    days[d]=ranges.slice(0,3).join(',');
  }
  let tz='Asia/Kolkata';
  try{ new Intl.DateTimeFormat('en-US', {timeZone:t(c.hours.tz, 60)||'Asia/Kolkata'}); tz=t(c.hours.tz, 60)||tz; }catch(e){}
  return {
    wa_direct:!!c.wa_direct,
    auto_assign:{on:!!c.auto_assign.on, when:c.auto_assign.when==='always'?'always':'handover', only_online:c.auto_assign.only_online!==false,
      team_id:Math.max(0, Number(c.auto_assign.team_id)||0), max_open:Math.max(0, Math.min(500, Number(c.auto_assign.max_open)||0))},
    hours:{on:!!c.hours.on, tz, days, away_on:!!c.hours.away_on, away_message:t(c.hours.away_message, 900)||IP_DEFAULTS.hours.away_message,
      away_every_h:Math.max(1, Math.min(168, Number(c.hours.away_every_h)||12))},
    csat:{on:!!c.csat.on, message:t(c.csat.message, 500)||IP_DEFAULTS.csat.message, thanks:t(c.csat.thanks, 300)||IP_DEFAULTS.csat.thanks},
    notify:{push:c.notify.push!==false, inbound:['assigned','all','off'].includes(c.notify.inbound)?c.notify.inbound:'assigned'},
  };
}

// ── Env / deps binding and the Chatwoot-API interceptor ──────────────────────────────────────────
let IP_ENV=null, IP_DEPS=null, IP_ORIG=null;
export function ipBind(env, deps){ if(env) IP_ENV=env; if(deps) IP_DEPS=deps; }
function rawFetch(){ return IP_ORIG||globalThis.fetch; }
const CONV_PATH=/\/api\/v1\/accounts\/(\d+)\/conversations\/(\d{12,})(\/[^?#]*)?(?:\?([^#]*))?$/;
const MEDIA_PATH=/\/inbox-pro\/media\/([A-Za-z0-9_.-]+)/;
export function ipInterceptTarget(url){
  const u=String(url||'');
  if(u.includes('/inbox-pro/media/')){ const m=u.match(MEDIA_PATH); if(m) return {kind:'media', token:m[1]}; }
  if(!u.includes('/conversations/')) return null;
  const m=u.split('#')[0].match(CONV_PATH);
  if(!m||!ipIsDirectConvId(m[2])) return null;
  return {kind:'conv', account:m[1], convId:Number(m[2]), sub:(m[3]||'').replace(/\/+$/,''), query:new URLSearchParams(m[4]||'')};
}
// Wraps global fetch once. Only two URL shapes are taken over — a Chatwoot conversation in the
// reserved Leadvyne range, and Leadvyne's own media links (a Worker can't fetch its own hostname) —
// everything else goes to the network exactly as before.
export function ipInstallFetch(){
  if(typeof globalThis.fetch!=='function'||globalThis.fetch.__ipWrapped) return;
  IP_ORIG=globalThis.fetch;
  const orig=IP_ORIG;
  const wrapped=async function(input, init){
    let target=null;
    try{ target=ipInterceptTarget(typeof input==='string'?input:(input?.url||String(input||''))); }catch(e){ target=null; }
    // The same limit for the WhatsApp sends that go straight to Meta (lists, templates…) without one.
    if(!target&&typeof input==='string'&&input.startsWith('https://graph.facebook.com/')&&/\/messages$/.test(input)&&!init?.signal)
      return orig.call(globalThis, input, {...init, signal:AbortSignal.timeout(GRAPH_TIMEOUT_MS)});
    if(!target||!IP_ENV||!IP_DEPS) return orig.call(globalThis, input, init);
    try{
      if(target.kind==='media') return await ipServeMedia(IP_ENV, IP_DEPS, target.token, {internal:true});
      const req=input instanceof Request?input:null;
      const method=String(init?.method||req?.method||'GET').toUpperCase();
      return await ipEmulate(IP_ENV, IP_DEPS, target, method, init, req);
    }catch(e){
      console.error('[inbox-pro] intercept', e?.message||e);
      return jres({error:String(e?.message||e)}, e?.status||500);
    }
  };
  wrapped.__ipWrapped=true;
  globalThis.fetch=wrapped;
}

// ── Schema ───────────────────────────────────────────────────────────────────────────────────────
const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS ip_settings (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, config TEXT NOT NULL DEFAULT '{}',
    direct_status TEXT NOT NULL DEFAULT 'off', direct_error TEXT NOT NULL DEFAULT '', wa_phone_id TEXT NOT NULL DEFAULT '', display_phone TEXT NOT NULL DEFAULT '',
    hook_key TEXT NOT NULL DEFAULT '', verify_token TEXT NOT NULL DEFAULT '', prev_override TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS ix_ip_settings_phone ON ip_settings(wa_phone_id)`,
  `CREATE TABLE IF NOT EXISTS ip_convs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, inbox_id TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    last_in_wamid TEXT NOT NULL DEFAULT '', last_in_at INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(client_id, inbox_id, phone))`,
  // One row per WhatsApp number (Chatwoot inbox): whether Leadvyne takes it over, and its own
  // webhook link, verify token and the webhook to restore on revert.
  `CREATE TABLE IF NOT EXISTS ip_channels (client_id INTEGER NOT NULL, inbox_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', wa_phone_id TEXT NOT NULL DEFAULT '',
    display_phone TEXT NOT NULL DEFAULT '', want INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'off', error TEXT NOT NULL DEFAULT '',
    hook_key TEXT NOT NULL DEFAULT '', verify_token TEXT NOT NULL DEFAULT '', prev_override TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(client_id, inbox_id))`,
  `CREATE INDEX IF NOT EXISTS ix_ip_channels_phone ON ip_channels(wa_phone_id)`,
  `CREATE INDEX IF NOT EXISTS ix_ip_channels_hook ON ip_channels(hook_key)`,
  `CREATE TABLE IF NOT EXISTS ip_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, conv_id INTEGER NOT NULL, dir TEXT NOT NULL,
    wamid TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'text', content TEXT NOT NULL DEFAULT '', media TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
    private INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL DEFAULT 'text', attrs TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ix_ip_msgs_conv ON ip_msgs(conv_id, id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_ip_msgs_wamid ON ip_msgs(wamid) WHERE wamid<>''`,
  `CREATE TABLE IF NOT EXISTS ip_echo_queue (msg_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, due_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS ip_agents (client_id INTEGER NOT NULL, email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'offline', seen_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(client_id, email))`,
  `CREATE TABLE IF NOT EXISTS ip_teams (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, members TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ip_rules (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    event TEXT NOT NULL DEFAULT 'message', match TEXT NOT NULL DEFAULT 'all', conditions TEXT NOT NULL DEFAULT '[]', actions TEXT NOT NULL DEFAULT '[]',
    sort INTEGER NOT NULL DEFAULT 0, runs INTEGER NOT NULL DEFAULT 0, last_run_at TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ip_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, actor TEXT NOT NULL DEFAULT '', action TEXT NOT NULL,
    lead_id INTEGER, detail TEXT NOT NULL DEFAULT '', at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ix_ip_audit ON ip_audit(client_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS ip_csat (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, phone TEXT NOT NULL DEFAULT '',
    agent_email TEXT NOT NULL DEFAULT '', score INTEGER, asked_at TEXT NOT NULL, answered_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS ix_ip_csat ON ip_csat(client_id, phone, asked_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ip_push_subs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, email TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL, last_ok_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS ip_push_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, sub_id INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    lead_id INTEGER, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ix_ip_push_queue ON ip_push_queue(sub_id, id)`,
  `CREATE TABLE IF NOT EXISTS ip_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS ip_mirror_queue (msg_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, due_at INTEGER NOT NULL)`,
  // When Leadvyne got a customer's message from Meta, and when it handed it to the bot.
  `CREATE TABLE IF NOT EXISTS ip_shown (msg_id INTEGER PRIMARY KEY, shown_ms INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ip_timing (msg_id INTEGER PRIMARY KEY, received_ms INTEGER NOT NULL DEFAULT 0, handed_ms INTEGER NOT NULL DEFAULT 0)`,
];
const ready=new WeakMap();
const isBusy=e=>!!e?.d1Overloaded||d1IsOverloaded(e);
let schemaBusy=false; // why the last schema check failed: the database was overloaded
export function ipEnsure(env){
  if(!env?.DB) return Promise.resolve(false);
  const p=onceForKey(ready, env.DB, ()=>schemaMarked(env.DB, 'inbox-pro', SCHEMA, async()=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); await migrateConvs(env); return true; }).catch(e=>{ ready.delete(env.DB); schemaBusy=isBusy(e); console.error('[inbox-pro] schema', e?.message||e); return false; }));
  return p;
}
// First release kept one direct conversation per customer phone; conversations are now per
// WhatsApp number. Rebuild the table once (ids kept, so existing conversation links still work;
// inbox '' = the account's main number).
async function migrateConvs(env){
  const {results}=await env.DB.prepare(`PRAGMA table_info(ip_convs)`).all().catch(()=>({results:[]}));
  if(!(results||[]).length||(results||[]).some(c=>c.name==='inbox_id')) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS ip_convs_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, inbox_id TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
      last_in_wamid TEXT NOT NULL DEFAULT '', last_in_at INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(client_id, inbox_id, phone))`),
    env.DB.prepare(`INSERT OR IGNORE INTO ip_convs_v2 (id, client_id, inbox_id, phone, name, last_in_wamid, last_in_at, created_at) SELECT id, client_id, '', phone, name, last_in_wamid, last_in_at, created_at FROM ip_convs`),
    env.DB.prepare(`DROP TABLE ip_convs`),
    env.DB.prepare(`ALTER TABLE ip_convs_v2 RENAME TO ip_convs`),
  ]);
}
async function kvGet(env, k){ const r=await env.DB.prepare('SELECT v, at FROM ip_kv WHERE k=?').bind(k).first().catch(()=>null); return r||null; }
async function kvSet(env, k, v){ await env.DB.prepare('INSERT INTO ip_kv (k, v, at) VALUES (?1,?2,?3) ON CONFLICT(k) DO UPDATE SET v=?2, at=?3').bind(k, String(v), Date.now()).run(); }

// ── Per-client state (cached per isolate for 30 s; the hot path only ever reads this) ────────────
const stateCache=new Map();
const STATE_TTL=30*1000;
export async function ipState(env, cid){
  cid=Number(cid);
  if(!cid||!env?.DB) return {enabled:false, config:ipConfig({})};
  const hit=stateCache.get(cid);
  if(hit&&Date.now()-hit.at<STATE_TTL) return hit.v;
  let v={enabled:false, config:ipConfig({}), direct_status:'off'};
  let failed=!await ipEnsure(env), busy=failed&&schemaBusy;
  if(!failed){
    const r=await env.DB.prepare('SELECT * FROM ip_settings WHERE client_id=?').bind(cid).first().catch(e=>{ failed=true; busy=isBusy(e); return null; });
    if(r) v={...r, enabled:!!r.enabled, config:ipConfig(r.config)};
  }
  // The database did not answer (overloaded): that is not "off". Keep what was last known, else say
  // it is unknown, and ask again in 3 seconds rather than 30.
  if(failed){ v=hit?hit.v:{...v, unknown:busy}; stateCache.set(cid, {at:Date.now()-STATE_TTL+3000, v}); return v; }
  stateCache.set(cid, {at:Date.now(), v});
  return v;
}
export function ipStateForget(cid){ stateCache.delete(Number(cid)); }
export function ipDirectOn(st){ return !!(st?.enabled&&st.config?.wa_direct&&st.direct_status==='on'); }

async function audit(env, cid, actor, action, leadId=null, detail=''){
  try{ await env.DB.prepare('INSERT INTO ip_audit (client_id, actor, action, lead_id, detail, at) VALUES (?,?,?,?,?,?)')
    .bind(Number(cid), clip(actor, 140), clip(action, 60), leadId?Number(leadId):null, clip(typeof detail==='string'?detail:JSON.stringify(detail), 600), nowIso()).run(); }catch(e){}
}

// ── Credentials ──────────────────────────────────────────────────────────────────────────────────
// Per WhatsApp number (Chatwoot inbox id; '' = the account's main number).
const credCache=new Map();
export function ipCredsForget(cid){ for(const k of [...credCache.keys()]) if(k.startsWith(`${Number(cid)}:`)) credCache.delete(k); }
const mainInbox=c=>String(c?.chatwoot_inbox_id||'');
const inboxOf=(c, inbox)=>String(inbox||'')||mainInbox(c);
async function creds(env, deps, c, inbox=''){
  inbox=inboxOf(c, inbox);
  const k=`${Number(c?.Id)}:${inbox}`;
  const hit=credCache.get(k);
  if(hit&&Date.now()-hit.at<5*60*1000) return hit.v;
  const got=await deps.creds(env, c, inbox).catch(()=>null);
  const v=got?{...got, inbox_id:String(got.inbox_id||inbox)}:null;
  if(v?.wa_phone_id&&v?.wa_token) credCache.set(k, {at:Date.now(), v});
  return v;
}
// Meta refused this number's stored access in a way a reconnect fixes: token expired / revoked (190),
// permission removed (10, 200-299), or the phone number id no longer exists for this token (100/33 —
// the number was re-onboarded in Meta, or moved to another app).
export function ipCredsStale(res){ const k=Number(res?.code)||0; return k===190||k===10||(k>=200&&k<300)||(k===100&&(Number(res?.subcode)===33||/does not exist|missing permissions/i.test(String(res?.error||'')))); }
// Meta said the token is expired / revoked (code 190): re-read it from the number's WhatsApp
// channel (a reconnect in Chatwoot or Settings → Channels rotates it) instead of failing.
async function credsRefresh(env, deps, c, inbox=''){
  inbox=inboxOf(c, inbox);
  credCache.delete(`${Number(c?.Id)}:${inbox}`);
  const got=await (deps.refreshCreds||deps.creds)(env, c, inbox).catch(()=>null);
  const v=got?{...got, inbox_id:String(got.inbox_id||inbox)}:null;
  if(v?.wa_phone_id&&v?.wa_token) credCache.set(`${Number(c?.Id)}:${inbox}`, {at:Date.now(), v});
  return v;
}
// A Graph call with one retry on a fresh token when Meta rejects the current one.
async function graphAuthed(env, deps, c, cr, path, opts){
  let res=await graphJson(typeof path==='function'?path(cr):path, cr.wa_token, opts);
  if(!res.ok&&ipCredsStale(res)){
    const fresh=await credsRefresh(env, deps, c, cr.inbox_id);
    if(fresh?.wa_token&&(fresh.wa_token!==cr.wa_token||String(fresh.wa_phone_id)!==String(cr.wa_phone_id))){ cr=fresh; res=await graphJson(typeof path==='function'?path(cr):path, cr.wa_token, opts); }
  }
  return {res, cr};
}
const graphHeaders=t=>({Authorization:`Bearer ${t}`, 'Content-Type':'application/json'});
// Every WhatsApp call has a time limit: one that Meta never answered used to hold the bot's reply,
// and every later message of that customer, for good.
export const GRAPH_TIMEOUT_MS=20000, GRAPH_MEDIA_TIMEOUT_MS=60000;
const timedOut=e=>e?.name==='TimeoutError'||e?.name==='AbortError';
async function graphJson(path, token, {method='GET', body}={}){
  let r, d;
  try{
    r=await rawFetch()(`${GRAPH}/${path}`, {method, headers:graphHeaders(token), signal:AbortSignal.timeout(GRAPH_TIMEOUT_MS), ...(body!==undefined?{body:JSON.stringify(body)}:{})});
    d=await r.json().catch(e=>{ if(timedOut(e)) throw e; return {}; });
  }catch(e){
    if(!timedOut(e)) throw e;
    return {ok:false, status:504, data:{}, error:'WhatsApp did not answer in time', code:0, subcode:0};
  }
  return {ok:r.ok&&!d?.error, status:r.status, data:d, error:d?.error?.error_user_msg||d?.error?.message||(r.ok?'':`HTTP ${r.status}`), code:d?.error?.code||0, subcode:d?.error?.error_subcode||0};
}

// ── Direct conversations and messages (the Leadvyne-side WhatsApp thread) ────────────────────────
export async function ipConvFor(env, cid, phone, name='', inbox='', {adoptMain=false}={}){
  phone=digits(phone); inbox=String(inbox||'');
  if(!phone) return null;
  const find=()=>env.DB.prepare('SELECT * FROM ip_convs WHERE client_id=? AND inbox_id=? AND phone=?').bind(Number(cid), inbox, phone).first();
  // Nearly always there already: one read, no writes, before the message can show.
  let r=await find();
  if(!r){
    // Conversations stored before under the main number's '' key move onto it when the customer writes again.
    if(adoptMain&&inbox) await env.DB.prepare(`UPDATE ip_convs SET inbox_id=? WHERE client_id=? AND inbox_id='' AND phone=?`).bind(inbox, Number(cid), phone).run().catch(()=>{});
    await env.DB.prepare('INSERT OR IGNORE INTO ip_convs (client_id, inbox_id, phone, name, created_at) VALUES (?,?,?,?,?)').bind(Number(cid), inbox, phone, clip(name, 120), nowIso()).run();
    r=await find();
  }
  if(r&&name&&r.name!==name) await env.DB.prepare('UPDATE ip_convs SET name=? WHERE id=?').bind(clip(name, 120), r.id).run().catch(()=>{});
  return r?{...r, conv_id:IP_CONV_BASE+Number(r.id)}:null;
}
async function convById(env, convId){
  if(!ipIsDirectConvId(convId)) return null;
  const r=await env.DB.prepare('SELECT * FROM ip_convs WHERE id=?').bind(Number(convId)-IP_CONV_BASE).first().catch(()=>null);
  return r?{...r, conv_id:Number(convId)}:null;
}
async function msgInsert(env, m){
  const r=await env.DB.prepare(`INSERT OR IGNORE INTO ip_msgs (client_id, conv_id, dir, wamid, kind, content, media, status, private, content_type, attrs, error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(Number(m.client_id), Number(m.conv_id), m.dir, m.wamid||'', m.kind||'text', clip(m.content, 8000), m.media?JSON.stringify(m.media):'', m.status||'',
      m.private?1:0, m.content_type||'text', m.attrs?JSON.stringify(m.attrs):'', clip(m.error, 400), Math.floor((m.at||Date.now())/1000)).run();
  if(!r?.meta?.changes) return null;
  return IP_MSG_BASE+Number(r.meta.last_row_id);
}

// ── Media: Meta media ids served back through Leadvyne (cached in R2 when a bucket is bound) ─────
function mediaBucket(env){ return env?.INBOX_PRO_MEDIA||env?.ECOM_CATEGORY_MEDIA||null; }
async function hmac(env, data){
  const secret=String(env?.SESSION_SIGNING_KEY||env?.META_APP_SECRET||'inbox-pro');
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('ip-media:'+secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
  return b64url(sig).slice(0, 22);
}
export async function ipMediaUrl(env, base, cid, mediaId, inbox=''){
  const id=String(mediaId||'').replace(/[^A-Za-z0-9_-]/g,'');
  if(!id) return '';
  const who=`${Number(cid)}${String(inbox||'').replace(/\D/g,'')?`-${String(inbox).replace(/\D/g,'')}`:''}`;
  return `${String(base||'').replace(/\/+$/,'')}/inbox-pro/media/${who}.${id}.${await hmac(env, `${who}.${id}`)}`;
}
async function ipServeMedia(env, deps, token, {internal=false}={}){
  const [who, id, sig]=String(token||'').split('.');
  if(!who||!id||!sig||sig!==await hmac(env, `${who}.${id}`)) return new Response('Not found', {status:404});
  const [cid, inbox='']=who.split('-');
  const key=`inbox-pro/${Number(cid)}/${id}`;
  const bucket=mediaBucket(env);
  const headers=ct=>({'Content-Type':ct||'application/octet-stream', 'Cache-Control':'private, max-age=86400', ...(internal?{}:{'Access-Control-Allow-Origin':'*'})});
  if(bucket){
    const obj=await bucket.get(key).catch(()=>null);
    if(obj) return new Response(obj.body, {headers:headers(obj.httpMetadata?.contentType)});
  }
  const c=await deps.getClientById(env, Number(cid)).catch(()=>null);
  const cr=c?await creds(env, deps, c, inbox):null;
  if(!cr?.wa_token) return new Response('Not found', {status:404});
  const info=await graphJson(id, cr.wa_token);
  if(!info.ok||!info.data?.url) return new Response('Media expired', {status:410});
  const r=await rawFetch()(info.data.url, {headers:{Authorization:`Bearer ${cr.wa_token}`}, signal:AbortSignal.timeout(GRAPH_MEDIA_TIMEOUT_MS)});
  if(!r.ok) return new Response('Media unavailable', {status:502});
  const buf=await r.arrayBuffer();
  const ct=info.data.mime_type||r.headers.get('content-type')||'application/octet-stream';
  if(bucket) await bucket.put(key, buf, {httpMetadata:{contentType:ct}}).catch(()=>{});
  return new Response(buf, {headers:headers(ct)});
}
// Copies one file (by its /inbox-pro/media link) into storage. true = kept (or no storage bound).
export async function ipKeepMedia(env, deps, url){
  if(!mediaBucket(env)) return true;
  const r=await ipServeMedia(env, deps, String(url||'').split('/inbox-pro/media/')[1]||'', {internal:true}).catch(()=>null);
  await r?.body?.cancel?.().catch?.(()=>{});
  return !!r?.ok;
}
async function uploadMedia(cr, blob, filename, mime){
  const fd=new FormData();
  fd.append('messaging_product', 'whatsapp');
  fd.append('type', mime||blob.type||'application/octet-stream');
  fd.append('file', blob, filename||'file');
  const r=await rawFetch()(`${GRAPH}/${cr.wa_phone_id}/media`, {method:'POST', headers:{Authorization:`Bearer ${cr.wa_token}`}, body:fd, signal:AbortSignal.timeout(GRAPH_MEDIA_TIMEOUT_MS)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d?.id) throw Object.assign(httpErr(d?.error?.message||`Media upload failed (HTTP ${r.status})`, r.status>=500?502:422),
    {code:d?.error?.code||0, subcode:d?.error?.error_subcode||0, detail:waExplain(d?.error?d:`Media upload failed (HTTP ${r.status})`, {httpStatus:r.status})});
  return String(d.id);
}
// Upload with one retry on freshly read credentials when Meta refuses the stored ones.
async function uploadMediaAuthed(env, deps, c, cr, f, filename, mime){
  try{ return {id:await uploadMedia(cr, f, filename, mime), cr}; }
  catch(e){
    if(!ipCredsStale({code:e.code, subcode:e.subcode, error:e.message})) throw e;
    const fresh=await credsRefresh(env, deps, c, cr.inbox_id);
    if(!fresh?.wa_token||(fresh.wa_token===cr.wa_token&&String(fresh.wa_phone_id)===String(cr.wa_phone_id))) throw e;
    return {id:await uploadMedia(fresh, f, filename, mime), cr:fresh};
  }
}

// ── Meta → Chatwoot-shaped webhook body (what the bot engine already understands) ────────────────
const FILE_TYPE={image:'image', sticker:'image', video:'video', audio:'audio', voice:'audio', document:'file'};
export function ipMetaMessageText(m){
  switch(m?.type){
    case 'text': return String(m.text?.body||'');
    case 'interactive': return String(m.interactive?.button_reply?.title||m.interactive?.list_reply?.title||m.interactive?.nfm_reply?.body||'');
    case 'button': return String(m.button?.text||m.button?.payload||'');
    case 'location': { const l=m.location||{}; return [`📍 ${[l.name, l.address].filter(Boolean).join(', ')||'Location'}`, (l.latitude!=null&&l.longitude!=null)?`https://maps.google.com/?q=${l.latitude},${l.longitude}`:''].filter(Boolean).join('\n'); }
    case 'contacts': return (m.contacts||[]).map(x=>`👤 ${x?.name?.formatted_name||''} ${(x?.phones||[]).map(p=>p.phone||p.wa_id).filter(Boolean).join(', ')}`.trim()).join('\n');
    case 'order': { const o=m.order||{}; const items=o.product_items||[]; return `🛒 Order: ${items.map(i=>`${i.quantity}× ${i.product_retailer_id}`).join(', ')}${o.text?`\n${o.text}`:''}`; }
    default: { const media=m?.[m?.type]; return String(media?.caption||''); }
  }
}
// A tapped button / list row: a complete answer, never the start of a longer message.
const ipIsTap=m=>m?.type==='button'||(m?.type==='interactive'&&!!(m.interactive?.button_reply||m.interactive?.list_reply));
export function ipMetaToChatwootBody({c, conv, msg, msgId, contactName='', mediaUrl='', mediaMime=''}){
  const phone=digits(msg.from);
  const text=ipMetaMessageText(msg).trim();
  const ft=FILE_TYPE[msg.type];
  const attachments=ft&&mediaUrl?[{id:msgId, message_id:msgId, file_type:ft, data_url:mediaUrl, thumb_url:mediaUrl,
    extension:(msg[msg.type]?.filename||'').split('.').pop()||'', ...(mediaMime?{content_type:mediaMime}:{})}]:[];
  const ref=msg.referral?{source_url:msg.referral.source_url||'', source_id:msg.referral.source_id||'', source_type:msg.referral.source_type||'',
    headline:msg.referral.headline||'', body:msg.referral.body||'', ctwa_clid:msg.referral.ctwa_clid||'', media_type:msg.referral.media_type||''}:null;
  const sender={id:0, name:contactName||conv.name||'', phone_number:'+'+phone, identifier:phone, type:'contact'};
  return {
    event:'message_created', id:msgId, message_type:'incoming', private:false, content:text, content_type:'text',
    content_attributes:{...(ref?{referral:ref}:{}), ...(msg.context?.id?{in_reply_to_external_id:msg.context.id}:{})},
    source_id:msg.id, created_at:Number(msg.timestamp)||Math.floor(Date.now()/1000),
    account:{id:Number(c.chatwoot_account_id)||c.chatwoot_account_id||0},
    inbox:{id:Number(inboxOf(c, conv.inbox_id))||0},
    sender,
    conversation:{id:conv.conv_id, inbox_id:Number(inboxOf(c, conv.inbox_id))||0, account_id:Number(c.chatwoot_account_id)||0, channel:'Channel::Whatsapp', status:'open',
      meta:{sender}, contact_inbox:{source_id:phone}, additional_attributes:ref?{referral:ref}:{}},
    attachments,
    leadvyne_direct:true,
    ...(ipIsTap(msg)?{leadvyne_tap:true}:{}),
  };
}

// ── Chatwoot message API → WhatsApp Cloud API payload ────────────────────────────────────────────
// `m`: {content, content_type, content_attributes, template_params}. Pure; returns the Graph
// message body without messaging_product/to, or null when there is nothing to send.
export function ipChatwootToGraph(m, {replyToWamid=''}={}){
  const ctx=replyToWamid?{context:{message_id:replyToWamid}}:{};
  const text=String(m?.content||'').trim();
  const tp=m?.template_params&&typeof m.template_params==='object'?m.template_params:null;
  if(tp?.name){
    const pp=tp.processed_params||{};
    const bodyVals=pp.body&&typeof pp.body==='object'?pp.body:pp;
    const keys=Object.keys(bodyVals).filter(k=>/^\d+$/.test(k)).sort((a,b)=>Number(a)-Number(b));
    const components=[];
    if(pp.header&&typeof pp.header==='object'&&(pp.header.media_url||pp.header.link)){
      const t=String(pp.header.media_type||'image').toLowerCase();
      components.push({type:'header', parameters:[{type:t, [t]:{link:pp.header.media_url||pp.header.link}}]});
    }
    if(keys.length) components.push({type:'body', parameters:keys.map(k=>({type:'text', text:String(bodyVals[k]??'')}))});
    return {type:'template', template:{name:tp.name, language:{code:tp.language||'en'}, ...(components.length?{components}:{})}};
  }
  const items=(m?.content_type==='input_select'&&Array.isArray(m?.content_attributes?.items))?m.content_attributes.items.filter(i=>i&&(i.title||i.value)):[];
  if(items.length&&text){
    if(items.length<=3) return {...ctx, type:'interactive', interactive:{type:'button', body:{text:clip(text, 1024)},
      action:{buttons:items.slice(0,3).map((i, n)=>({type:'reply', reply:{id:clip(i.value||i.title||`b${n}`, 256), title:clip(i.title||i.value, 20)}}))}}};
    return {...ctx, type:'interactive', interactive:{type:'list', body:{text:clip(text, 4096)},
      action:{button:'Choose an option', sections:[{title:'Options', rows:items.slice(0,10).map((i, n)=>({id:clip(i.value||i.title||`r${n}`, 200), title:clip(i.title||i.value, 24), ...(i.description?{description:clip(i.description, 72)}:{})}))}]}}};
  }
  if(!text) return null;
  return {...ctx, type:'text', text:{body:clip(text, 4096), preview_url:/https?:\/\//.test(text)}};
}
const GRAPH_MEDIA_TYPE=mime=>/^image\/(jpeg|png|webp)/.test(mime)?'image':/^video\//.test(mime)?'video':/^audio\//.test(mime)?'audio':'document';

// Reads a Chatwoot "create message" request body (JSON or multipart).
async function readCreateBody(init, req){
  const ct=String(init?.headers?.['Content-Type']||init?.headers?.['content-type']||(init?.headers instanceof Headers?init.headers.get('content-type'):'')||req?.headers?.get('content-type')||'');
  let body=init?.body??null;
  if(req&&body==null){
    if(/json/i.test(req.headers.get('content-type')||'')) return await req.json().catch(()=>({}));
    body=await req.formData().catch(()=>null);
  }
  if(body==null) return {};
  if(typeof body==='string'){ try{ return JSON.parse(body); }catch(e){ return {content:body}; } }
  if(typeof FormData!=='undefined'&&body instanceof FormData){
    const out={files:[]};
    for(const [k, v] of body.entries()){
      if(k==='attachments[]'||k==='attachments') out.files.push(v);
      else out[k]=v;
    }
    for(const k of ['content_attributes', 'template_params']) if(typeof out[k]==='string') out[k]=parse(out[k], {});
    out.private=out.private===true||out.private==='true';
    return out;
  }
  if(/json/i.test(ct)&&body&&typeof body==='object'&&!(body instanceof ArrayBuffer)) return body;
  try{ return JSON.parse(new TextDecoder().decode(body)); }catch(e){ return {}; }
}

function cwMessageOut(row, conv, mediaUrl=''){
  const media=parse(row.media, null);
  const attrs=parse(row.attrs, {})||{};
  return {
    id:IP_MSG_BASE+Number(row.id), content:row.content||'', conversation_id:conv.conv_id, inbox_id:Number(conv.inbox_id)||0,
    message_type:row.private?2:(row.dir==='in'?0:1), private:!!row.private, content_type:row.content_type||'text', content_attributes:attrs,
    status:row.status||'sent', source_id:row.wamid||null, created_at:Number(row.created_at)||0,
    sender:row.dir==='in'?{id:0, type:'contact', name:conv.name||'', phone_number:'+'+conv.phone}:{id:0, type:'user', name:'Leadvyne'},
    attachments:media&&(mediaUrl||media.url)?[{id:IP_MSG_BASE+Number(row.id), message_id:IP_MSG_BASE+Number(row.id), file_type:FILE_TYPE[media.type]||'file', data_url:mediaUrl||media.url, thumb_url:mediaUrl||media.url}]:[],
  };
}
async function rowMediaUrl(env, cid, row, inbox=''){
  const media=parse(row.media, null);
  if(!media?.id) return media?.url||'';
  return media.url||await ipMediaUrl(env, IP_ENV?.INBOX_PRO_PUBLIC_URL||IP_ENV?.PUBLIC_WORKER_URL||'https://leadvyne-api-proxy.leadvyne.workers.dev', cid, media.id, inbox);
}

// ── Chatwoot API emulation for a Leadvyne-direct conversation ────────────────────────────────────
async function ipEmulate(env, deps, t, method, init, req){
  await ipEnsure(env);
  const conv=await convById(env, t.convId);
  if(!conv) return jres({error:'Conversation not found'}, 404);
  const c=await deps.getClientById(env, conv.client_id);
  if(!c) return jres({error:'Client not found'}, 404);
  const sub=t.sub;
  if(sub===''&&method==='GET'){
    const sender={id:0, name:conv.name||'', phone_number:'+'+conv.phone, identifier:conv.phone};
    return jres({id:conv.conv_id, account_id:Number(c.chatwoot_account_id)||0, inbox_id:Number(inboxOf(c, conv.inbox_id))||0, status:'open', channel:'Channel::Whatsapp',
      meta:{sender}, contact_inbox:{source_id:conv.phone}, additional_attributes:{}, labels:[]});
  }
  if(sub==='/messages'&&method==='GET'){
    const before=Number(t.query.get('before'))||0, after=Number(t.query.get('after'))||0;
    const where=['conv_id=?'], vals=[conv.conv_id];
    if(before&&ipIsDirectMsgId(before)){ where.push('id<?'); vals.push(before-IP_MSG_BASE); }
    if(after&&ipIsDirectMsgId(after)){ where.push('id>?'); vals.push(after-IP_MSG_BASE); }
    const {results}=await env.DB.prepare(`SELECT * FROM ip_msgs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 20`).bind(...vals).all();
    const rows=(results||[]).reverse();
    const payload=[];
    for(const r of rows) payload.push(cwMessageOut(r, conv, await rowMediaUrl(env, conv.client_id, r, conv.inbox_id)));
    return jres({meta:{labels:[], contact:{id:0, name:conv.name, phone_number:'+'+conv.phone}}, payload});
  }
  if(sub==='/messages'&&method==='POST'){
    const body=await readCreateBody(init, req);
    return await ipSendFromChatwootBody(env, deps, c, conv, body);
  }
  if(sub==='/toggle_typing_status'&&method==='POST'){
    const body=await readCreateBody(init, req);
    if(String(body?.typing_status||'on')==='on'&&conv.last_in_wamid&&Date.now()-Number(conv.last_in_at)<5*60*1000){
      const cr=await creds(env, deps, c, conv.inbox_id);
      if(cr) await graphJson(`${cr.wa_phone_id}/messages`, cr.wa_token, {method:'POST', body:{messaging_product:'whatsapp', status:'read', message_id:conv.last_in_wamid, typing_indicator:{type:'text'}}}).catch(()=>{});
    }
    return jres({});
  }
  if(sub==='/labels') return jres({payload:[]});
  // assignments, toggle_status, custom_attributes, update_last_seen…: Leadvyne's own inbox owns
  // these (Chats v2 + Inbox Pro); acknowledge so callers carry on.
  return jres({});
}

// Sends one Chatwoot-shaped outgoing message straight to WhatsApp and records it.
// When Meta refuses this number's connection (stale phone number id, expired token, Meta down) and
// the account still has Chatwoot, the same message goes out through the customer's Chatwoot
// conversation instead (Chatwoot may hold a working connection) — never for a customer-side refusal
// such as a closed 24-hour window, which fails the same way everywhere. The answer says which road
// was used (`via`), and every failure carries `detail` (wa-errors.js) for the Chats page.
async function ipSendFromChatwootBody(env, deps, c, conv, body){
  const cid=Number(c.Id);
  if(body?.private){
    const id=await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'out', kind:'note', content:body.content||'', private:true, status:'sent'});
    if(deps.addNote) await deps.addNote(env, c, conv.conv_id, String(body.content||'')).catch(()=>{});
    return jres({id, content:body.content||'', private:true, message_type:1, created_at:Math.floor(Date.now()/1000), conversation_id:conv.conv_id});
  }
  const files=(body?.files||[]).filter(f=>f&&typeof f==='object'&&'arrayBuffer' in f);
  const firstKind=files.length?GRAPH_MEDIA_TYPE(files[0].type||''):'';
  const failKind=files.length?(firstKind==='audio'?'audio':firstKind):(body?.template_params?'template':'text');
  const failMedia=files.length?{type:firstKind, mime:files[0].type||'', filename:files[0].name||''}:null;
  // A refusal: try Chatwoot when the problem is this number's connection, else record and report it.
  const fail=async(detail, status=422)=>{
    await ipNoteSendHealth(env, cid, conv.inbox_id, detail);
    if(detail.fallback&&deps.chatwootFallback){
      const fb=await deps.chatwootFallback(env, c, {phone:conv.phone, inbox:inboxOf(c, conv.inbox_id), body, files}).catch(e=>({ok:false, error:String(e?.message||e)}));
      if(fb?.ok){
        const id=await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'out', kind:failKind, content:String(body.content||''), media:failMedia, status:'sent',
          content_type:body.content_type||'text', attrs:{...(body.content_attributes||{}), via:'chatwoot_fallback', chatwoot_conv:String(fb.conv_id||'')}});
        if(id) await mirrorLater(env, cid, id);
        await audit(env, cid, 'send', 'send.fallback_chatwoot', null, `${conv.phone}: ${detail.title} — sent through Chatwoot conversation ${fb.conv_id||''}`);
        const att=fb.data?.attachments?.[0];
        return jres({id:id||0, content:String(body.content||''), message_type:1, private:false, status:'sent', source_id:'', conversation_id:conv.conv_id,
          created_at:Math.floor(Date.now()/1000), content_type:body.content_type||'text', content_attributes:body.content_attributes||{},
          attachments:att?[{file_type:att.file_type||FILE_TYPE[firstKind]||'file', data_url:att.data_url||''}]:[],
          via:'chatwoot_fallback', fallback_reason:detail, chatwoot_conv_id:String(fb.conv_id||'')});
      }
      if(fb?.error) detail={...detail, fallback_error:String(fb.error).slice(0, 300)};
    }
    await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'out', kind:failKind, content:String(body.content||''), media:failMedia, status:'failed', error:detail.raw, content_type:body.content_type, attrs:body.content_attributes});
    const msg=detail.kind==='customer'&&detail.action==='template'?'The 24-hour reply window has closed — send an approved template instead.':`WhatsApp refused the message: ${detail.raw}`;
    return jres({error:msg, message:msg, detail}, status);
  };
  let cr=await creds(env, deps, c, conv.inbox_id);
  if(!cr?.wa_phone_id||!cr?.wa_token) cr=await credsRefresh(env, deps, c, conv.inbox_id);
  if(!cr?.wa_phone_id||!cr?.wa_token) return fail(waExplain('WhatsApp credentials are not set for this number (Settings → Channels).'));
  let replyTo='';
  const irt=body?.content_attributes?.in_reply_to;
  if(irt&&ipIsDirectMsgId(irt)){
    const r=await env.DB.prepare('SELECT wamid FROM ip_msgs WHERE id=? AND conv_id=?').bind(Number(irt)-IP_MSG_BASE, conv.conv_id).first().catch(()=>null);
    replyTo=r?.wamid||'';
  }
  const sends=[];
  for(const [i, f] of files.entries()){
    const mime=f.type||'application/octet-stream';
    let mediaId;
    try{ const up=await uploadMediaAuthed(env, deps, c, cr, f, f.name||'file', mime); mediaId=up.id; cr=up.cr; }
    catch(e){ return fail(e?.detail||waExplain(e), e?.status>=500?502:422); }
    const bucket=mediaBucket(env);
    if(bucket&&mediaId) await bucket.put(`inbox-pro/${cid}/${String(mediaId).replace(/[^A-Za-z0-9_-]/g,'')}`, await f.arrayBuffer(), {httpMetadata:{contentType:mime}}).catch(()=>{});
    const t=GRAPH_MEDIA_TYPE(mime);
    const caption=i===0&&t!=='audio'?String(body.content||'').trim():'';
    // voice_note: set by worker.js when the account sends voice notes as WhatsApp ones (vx_wa_voice_note).
    const voice=String(body.voice_note||'')==='true'&&/^audio\/ogg/.test(mime);
    sends.push({payload:{type:t, [t]:{id:mediaId, ...(voice?{voice:true}:{}), ...(caption?{caption:clip(caption, 1024)}:{}), ...(t==='document'?{filename:clip(f.name||'file', 200)}:{})}},
      kind:t==='audio'?'audio':t, content:caption, media:{id:mediaId, type:t, mime, filename:f.name||''}});
  }
  if(!files.length||(files.length&&GRAPH_MEDIA_TYPE(files[0].type||'')==='audio'&&String(body.content||'').trim())){
    const p=ipChatwootToGraph(body, {replyToWamid:replyTo});
    if(p) sends.push({payload:p, kind:p.type==='template'?'template':p.type==='interactive'?'interactive':'text', content:String(body.content||body.template_params?.name||'')});
  }
  if(!sends.length) return jres({error:'Nothing to send'}, 422);
  let last=null;
  for(const [n, s] of sends.entries()){
    const sent=await graphAuthed(env, deps, c, cr, x=>`${x.wa_phone_id}/messages`, {method:'POST', body:{messaging_product:'whatsapp', recipient_type:'individual', to:conv.phone, ...s.payload}});
    const res=sent.res; cr=sent.cr;
    if(!res.ok){
      const detail=waExplain(res.data?.error?res.data:res.error, {httpStatus:res.status});
      // Part of this message already went out directly: don't send the whole of it again elsewhere.
      if(n>0){ await ipNoteSendHealth(env, cid, conv.inbox_id, detail); return fail({...detail, fallback:false}, res.status>=500?502:422); }
      return fail(detail, res.status>=500?502:422);
    }
    const wamid=String(res.data?.messages?.[0]?.id||'');
    const id=await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'out', wamid, kind:s.kind, content:s.content, media:s.media, status:'sent',
      content_type:body.content_type||'text', attrs:body.content_attributes||null});
    if(id){
      await env.DB.prepare('INSERT OR IGNORE INTO ip_echo_queue (msg_id, client_id, due_at) VALUES (?,?,?)').bind(id, cid, Date.now()+10*1000).run().catch(()=>{});
      await mirrorLater(env, cid, id);
      last={id, wamid, content:s.content, media:s.media};
    }
  }
  await ipNoteSendHealth(env, cid, conv.inbox_id, null);
  const mediaUrl=last?.media?.id?await ipMediaUrl(env, IP_ENV?.INBOX_PRO_PUBLIC_URL||IP_ENV?.PUBLIC_WORKER_URL||'https://leadvyne-api-proxy.leadvyne.workers.dev', cid, last.media.id, conv.inbox_id):'';
  return jres({id:last?.id||0, content:last?.content||'', message_type:1, private:false, status:'sent', source_id:last?.wamid||'', conversation_id:conv.conv_id,
    created_at:Math.floor(Date.now()/1000), content_type:body.content_type||'text', content_attributes:body.content_attributes||{}, via:'whatsapp',
    attachments:mediaUrl?[{file_type:FILE_TYPE[last.media.type]||'file', data_url:mediaUrl}]:[]});
}

// ── Send health: is this account's WhatsApp connection refusing sends right now? ─────────────────
// Every direct send (here and in worker.js) reports how it went. A connection-kind refusal is kept
// per account (`sendfail:<cid>`) until a send on that number works again or the re-check finds the
// number reachable; the Chats page shows it as a banner. Customer-side refusals (24-hour window…)
// say nothing about the connection and are not kept.
export async function ipNoteSendHealth(env, cid, inbox, detail){
  if(!env?.DB||!Number(cid)) return;
  try{
    await ipEnsure(env);
    const k=`sendfail:${Number(cid)}`;
    const cur=parse((await kvGet(env, k))?.v, null);
    if(!detail){
      if(cur&&(!cur.inbox||!inbox||String(cur.inbox)===String(inbox))) await env.DB.prepare('DELETE FROM ip_kv WHERE k=?').bind(k).run();
      return;
    }
    if(detail.kind!=='connection') return;
    const since=cur?.since||Date.now();
    await kvSet(env, k, JSON.stringify({since, at:Date.now(), inbox:String(inbox||''), title:detail.title, fix:detail.fix, action:detail.action,
      code:detail.code||0, subcode:detail.subcode||0, raw:clip(detail.raw, 600), count:(Number(cur?.count)||0)+1, checked_at:Number(cur?.checked_at)||0}));
  }catch(e){ console.error('[inbox-pro] send health', e?.message||e); }
}
export async function ipSendAlert(env, cid){
  if(!env?.DB) return null;
  await ipEnsure(env);
  return parse((await kvGet(env, `sendfail:${Number(cid)}`))?.v, null);
}
// Every few minutes, re-check accounts whose sends are failing: `probe(c, inbox)` (worker.js) reads
// the number again (re-detecting the credentials) and returns {ok, detail}. When it answers, the
// alert clears and the Chats page retries what failed.
export const IP_SENDFAIL_RECHECK_MS=5*60*1000;
export async function ipSendFailSweep(env, deps, probe, {now=Date.now(), limit=5}={}){
  if(!probe||!await ipEnsure(env)) return [];
  const {results}=await env.DB.prepare(`SELECT k, v FROM ip_kv WHERE k LIKE 'sendfail:%' ORDER BY at LIMIT 50`).all().catch(()=>({results:[]}));
  const done=[];
  for(const r of results||[]){
    if(done.length>=limit) break;
    const cur=parse(r.v, null), cid=Number(String(r.k).split(':')[1]);
    if(!cur||!cid||now-Number(cur.checked_at||0)<IP_SENDFAIL_RECHECK_MS) continue;
    const c=await deps.getClientById(env, cid).catch(()=>null);
    if(!c){ await env.DB.prepare('DELETE FROM ip_kv WHERE k=?').bind(r.k).run().catch(()=>{}); continue; }
    credCache.delete(`${cid}:${inboxOf(c, cur.inbox)}`);
    const res=await probe(c, cur.inbox).catch(e=>({ok:false, detail:waExplain(e)}));
    if(res?.ok){
      await env.DB.prepare('DELETE FROM ip_kv WHERE k=?').bind(r.k).run().catch(()=>{});
      await audit(env, cid, 'health', 'send.recovered', null, `${cur.title}: number reachable again`);
      done.push({cid, ok:true});
    }else{
      const d=res?.detail;
      const next={...cur, checked_at:now, ...(d?.kind==='connection'?{title:d.title, fix:d.fix, action:d.action, code:d.code||0, subcode:d.subcode||0, raw:clip(d.raw, 600)}:{})};
      // Alert the owner once per outage (the hourly health sweep also alerts on its own checks).
      if(!cur.alerted&&now-Number(cur.since||now)>=10*60*1000&&c.authentik_email){
        await notifyPeople(env, deps, c, [lc(c.authentik_email)], {title:'WhatsApp sends are failing', body:`${next.title} — open Settings → Channels`}).catch(()=>{});
        next.alerted=true;
      }
      await kvSet(env, r.k, JSON.stringify(next)).catch(()=>{});
      done.push({cid, ok:false});
    }
  }
  return done;
}

// ── Chats thread for direct conversations ───────────────────────────────────────────────────────
// Through Chatwoot, a message the bot didn't write to the Chats thread itself (flight picks,
// checkout steps, …) was filled in later from Chatwoot's copy of the conversation. A direct
// conversation has no Chatwoot copy, so every direct message is checked once the bot's turn is
// done and added to the lead's thread if it isn't there yet (deps.mirrorMessage dedupes).
export const IP_MIRROR_DELAY_MS=75*1000;
export const IP_MIRROR_GIVE_UP_MS=24*60*60*1000;
async function mirrorLater(env, cid, msgId){
  if(!msgId) return;
  await env.DB.prepare('INSERT OR IGNORE INTO ip_mirror_queue (msg_id, client_id, due_at) VALUES (?,?,?)').bind(msgId, cid, Date.now()+IP_MIRROR_DELAY_MS).run().catch(()=>{});
}
export async function ipDrainMirror(env, deps, {limit=50, now=Date.now()}={}){
  if(!deps.mirrorMessage||!await ipEnsure(env)) return 0;
  const {results}=await env.DB.prepare('SELECT q.msg_id, m.* FROM ip_mirror_queue q JOIN ip_msgs m ON m.id=q.msg_id-? WHERE q.due_at<=? ORDER BY q.msg_id LIMIT ?')
    .bind(IP_MSG_BASE, now, limit).all().catch(()=>({results:[]}));
  let n=0;
  const clients=new Map(), leads=new Map();
  for(const row of results||[]){
    const claimed=await env.DB.prepare('DELETE FROM ip_mirror_queue WHERE msg_id=?').bind(row.msg_id).run().catch(()=>null);
    if(!claimed?.meta?.changes) continue;
    // Not in the chat yet (no lead so far, NocoDB or D1 busy): checked again, at growing gaps, for a day.
    const again=async()=>{
      const age=now-Number(row.created_at)*1000;
      if(age<IP_MIRROR_GIVE_UP_MS) await env.DB.prepare('INSERT OR IGNORE INTO ip_mirror_queue (msg_id, client_id, due_at) VALUES (?,?,?)').bind(row.msg_id, row.client_id, now+Math.max(IP_MIRROR_DELAY_MS, Math.round(age/2))).run().catch(()=>{});
    };
    try{
      if(!clients.has(row.client_id)) clients.set(row.client_id, await deps.getClientById(env, row.client_id).catch(()=>null));
      const c=clients.get(row.client_id);
      if(!c){ await again(); continue; }
      const out=await mirrorRow(env, deps, c, row, {leads});
      if(out?.error){ await again(); continue; }
      if(out?.added) n++;
      if(row.dir==='in'&&out?.conv) await logReplyTime(env, deps, c, out.conv, row);
    }catch(e){ console.error('[inbox-pro] mirror', e?.message||e); await again(); }
  }
  return n;
}
// One direct message → the lead's Chats thread (dry: only report whether it is there).
async function mirrorRow(env, deps, c, row, {leads=new Map(), dry=false}={}){
  if(row.private||row.status==='failed') return null;
  const conv=await convById(env, row.conv_id);
  if(!conv) return null;
  const attrs=parse(row.attrs, {})||{};
  const options=(Array.isArray(attrs.items)?attrs.items:[]).map(i=>String(i?.title||i?.value||'')).filter(Boolean);
  const media=parse(row.media, null);
  const mediaUrl=media?await rowMediaUrl(env, row.client_id, row, conv.inbox_id):'';
  const r=await deps.mirrorMessage(env, c, {dir:row.dir, phone:conv.phone, name:conv.name||'', content:row.content||'', kind:row.kind||'text',
    media:media?{type:media.type, mime:media.mime||'', filename:media.filename||'', url:mediaUrl}:null, at:Number(row.created_at)*1000, msg_id:IP_MSG_BASE+Number(row.id), options,
    inbox_id:inboxOf(c, conv.inbox_id),
    lead_id:leads.get(conv.phone)||null}, {dry});
  if(r?.lead_id) leads.set(conv.phone, r.lead_id);
  return {...(r||{}), conv};
}
// Times for one customer message: Meta → Leadvyne, Leadvyne → bot, bot → first reply (seconds).
async function replyTiming(env, row){
  const inAt=Number(row.created_at)*1000;
  const t=await env.DB.prepare('SELECT received_ms, handed_ms FROM ip_timing WHERE msg_id=?').bind(IP_MSG_BASE+Number(row.id)).first().catch(()=>null);
  const shown=await env.DB.prepare('SELECT shown_ms FROM ip_shown WHERE msg_id=?').bind(IP_MSG_BASE+Number(row.id)).first().catch(()=>null);
  const out=await env.DB.prepare(`SELECT id, created_at FROM ip_msgs WHERE conv_id=? AND dir='out' AND private=0 AND id>? ORDER BY id LIMIT 1`).bind(row.conv_id, row.id).first().catch(()=>null);
  const later=await env.DB.prepare(`SELECT id FROM ip_msgs WHERE conv_id=? AND dir='in' AND id>?${out?' AND id<?':''} LIMIT 1`).bind(row.conv_id, row.id, ...(out?[out.id]:[])).first().catch(()=>null);
  const sec=ms=>Math.max(0, Math.round(ms/1000));
  const outAt=out?Number(out.created_at)*1000:null;
  return {superseded:!!later, shown:shown?.shown_ms?sec(shown.shown_ms-inAt):null, total:outAt!=null?sec(outAt-inAt):null,
    to_leadvyne:t?.received_ms?sec(t.received_ms-inAt):null,
    to_bot:t?.received_ms&&t?.handed_ms?sec(t.handed_ms-t.received_ms):null,
    bot:outAt!=null&&(t?.handed_ms||t?.received_ms)?sec(outAt-(t.handed_ms||t.received_ms)):null};
}
function timingText(tm, wait){
  const text=replyText(tm, wait);
  return tm.shown!=null?`In Chats ${tm.shown} s after the customer's message · ${text}`:text;
}
function replyText(tm, wait){
  if(tm.total==null) return 'No reply sent within 75 s of the customer\'s message';
  const parts=[tm.to_leadvyne!=null?`WhatsApp → Leadvyne ${tm.to_leadvyne} s`:'', tm.to_bot!=null?`Leadvyne → bot ${tm.to_bot} s`:'',
    tm.bot!=null?`bot ${tm.bot} s${wait?` (incl. up to ${wait} s waiting for the customer to finish typing)`:''}`:''].filter(Boolean);
  return `First reply ${tm.total} s after the customer's message${parts.length?' — '+parts.join(' · '):''}`;
}
// Settings → Conversation Logs: how long the customer waited for the first reply on a direct number.
async function logReplyTime(env, deps, c, conv, row){
  if(!deps.logRoute) return;
  const tm=await replyTiming(env, row);
  if(tm.superseded) return; // the customer kept typing — logged once, for their last message
  const wait=deps.burstWaitMs?Math.round(Number(await deps.burstWaitMs(c).catch(()=>0))/1000):0;
  await deps.logRoute(env, Number(c.Id), conv.phone, conv.conv_id, 'inbox-pro-reply-time', timingText(tm, wait)).catch(()=>{});
}
// Settings → Inbox Pro → Recent direct messages: each one, whether it is in Chats, and its timing.
export const IP_SYNC_SCAN=300;
export const IP_SYNC_PHONE_SCAN=3000;
export async function ipDirectRecent(env, deps, c, {limit=20, sync=false, phone=''}={}){
  const cid=Number(c.Id);
  const leads=new Map(), rows=[], addedIds=new Set();
  const wait=deps.burstWaitMs?Math.round(Number(await deps.burstWaitMs(c).catch(()=>0))/1000):0;
  let added=0;
  const stats={checked:0, added:0, already:0, no_lead:0, failed:0};
  phone=digits(phone);
  // One customer's chats (every direct conversation with that number, on any of the numbers).
  const convIds=phone.length>=6?((await env.DB.prepare(`SELECT id FROM ip_convs WHERE client_id=? AND phone LIKE ?`).bind(cid, '%'+phone.slice(-9)).all().catch(()=>({results:[]}))).results||[]).map(r=>IP_CONV_BASE+Number(r.id)):null;
  if(convIds&&!convIds.length) return {messages:[], added:0, burst_wait_s:wait, stats, phone, phone_found:false};
  const scope=convIds?` AND m.conv_id IN (${convIds.map(()=>'?').join(',')})`:'';
  if(sync){
    // "Add missing to Chats": the last few hundred direct messages — or every message of one
    // customer — oldest first, photos and files included, not only what the list below shows.
    const {results:all}=await env.DB.prepare(`SELECT m.* FROM ip_msgs m WHERE m.client_id=? AND m.private=0 AND m.created_at<=?${scope} ORDER BY m.id DESC LIMIT ?`)
      .bind(cid, Math.floor(Date.now()/1000)-30, ...(convIds||[]), convIds?IP_SYNC_PHONE_SCAN:IP_SYNC_SCAN).all().catch(()=>({results:[]}));
    for(const row of (all||[]).reverse()){
      if(row.status==='failed') continue;
      stats.checked++;
      try{
        const r=await mirrorRow(env, deps, c, row, {leads});
        if(r?.added){ added++; addedIds.add(row.id); await env.DB.prepare('DELETE FROM ip_mirror_queue WHERE msg_id=?').bind(IP_MSG_BASE+Number(row.id)).run().catch(()=>{}); }
        else if(r?.seen) stats.already++;
        else if(r&&!r.lead_id) stats.no_lead++;
        else if(r?.error) stats.failed++;
        else stats.already++;
      }catch(e){ stats.failed++; console.error('[inbox-pro] sync', e?.message||e); }
    }
    stats.added=added;
  }
  const {results}=await env.DB.prepare(`SELECT m.* FROM ip_msgs m WHERE m.client_id=? AND m.private=0${scope} ORDER BY m.id DESC LIMIT ?`).bind(cid, ...(convIds||[]), convIds?50:limit).all().catch(()=>({results:[]}));
  for(const row of (results||[]).reverse()){
    let r=null, err='';
    try{
      r=await mirrorRow(env, deps, c, row, {leads, dry:true});
      if(addedIds.has(row.id)) r={...(r||{}), added:true};
    }catch(e){ err=e?.message||String(e); }
    const tm=row.dir==='in'?await replyTiming(env, row):null;
    rows.push({id:IP_MSG_BASE+Number(row.id), dir:row.dir, at:new Date(Number(row.created_at)*1000).toISOString(), phone:r?.conv?.phone||'', name:r?.conv?.name||'',
      content:clip(row.content||(row.kind!=='text'?`[${row.kind}]`:''), 140), status:row.status||'', error:row.error||'',
      lead_id:r?.lead_id||null, in_chats:!!(r?.seen||r?.added), added:!!r?.added, check_error:err||r?.error||'',
      timing:tm&&!tm.superseded?timingText(tm, wait):''});
  }
  return {messages:rows.reverse(), added, burst_wait_s:wait, ...(sync?{stats}:{}), ...(phone?{phone, phone_found:true}:{})};
}

// The same message_created event Chatwoot would send for an outgoing message, so the engine's
// agent-reply tracking, staff-reply recording and outgoing-media capture run unchanged.
async function ipDrainEchoes(env, deps, {limit=25, ctx=null}={}){
  if(!await ipEnsure(env)) return 0;
  const {results}=await env.DB.prepare('SELECT q.msg_id, q.client_id, q.tries, m.* FROM ip_echo_queue q JOIN ip_msgs m ON m.id=q.msg_id-? WHERE q.due_at<=? ORDER BY q.msg_id LIMIT ?')
    .bind(IP_MSG_BASE, Date.now(), limit).all().catch(()=>({results:[]}));
  let n=0;
  for(const row of results||[]){
    const claimed=await env.DB.prepare('DELETE FROM ip_echo_queue WHERE msg_id=?').bind(row.msg_id).run().catch(()=>null);
    if(!claimed?.meta?.changes) continue;
    try{
      const c=await deps.getClientById(env, row.client_id);
      const conv=await convById(env, row.conv_id);
      if(!c||!conv) continue;
      const mediaUrl=await rowMediaUrl(env, row.client_id, row, conv.inbox_id);
      const out=cwMessageOut(row, conv, mediaUrl);
      const sender={id:0, name:conv.name||'', phone_number:'+'+conv.phone, identifier:conv.phone};
      await deps.deliverEcho(env, c, {...out, event:'message_created', message_type:'outgoing', private:false,
        account:{id:Number(c.chatwoot_account_id)||0}, sender:{id:0, type:'user', name:'Leadvyne'},
        inbox:{id:Number(inboxOf(c, conv.inbox_id))||0},
        conversation:{id:conv.conv_id, inbox_id:Number(inboxOf(c, conv.inbox_id))||0, account_id:Number(c.chatwoot_account_id)||0, meta:{sender}, contact_inbox:{source_id:conv.phone}},
        leadvyne_direct:true}, ctx);
      n++;
    }catch(e){ console.error('[inbox-pro] echo', e?.message||e); }
  }
  return n;
}

// ── Meta webhook (inbound messages + delivery statuses) ──────────────────────────────────────────
export function ipAppSecrets(env){
  return [...new Set([env?.META_APP_SECRET, ...String(env?.INBOX_PRO_APP_SECRETS||'').split(',')].map(x=>String(x||'').trim()).filter(Boolean))];
}
export function ipPayloadPhoneIds(body){
  const out=new Set();
  for(const e of body?.entry||[]) for(const ch of e?.changes||[]){ const p=String(ch?.value?.metadata?.phone_number_id||''); if(p) out.add(p); }
  return [...out];
}
// Which account and which of its WhatsApp numbers a Meta phone_number_id belongs to. A number moved from
// one client to another leaves the old client's row behind: the one it is connected on now comes first.
async function channelForPhoneId(env, deps, pid){
  pid=String(pid);
  const r=await env.DB.prepare('SELECT client_id, inbox_id FROM ip_channels WHERE wa_phone_id=? ORDER BY (want=1 AND status=\'on\') DESC, status=\'off\' LIMIT 1').bind(pid).first().catch(()=>null);
  if(r?.client_id){ const c=await deps.getClientById(env, r.client_id).catch(()=>null); return c?{c, inbox:String(r.inbox_id)}:null; }
  // Connected before numbers were handled one by one: move that setup onto its channel row.
  const old=await env.DB.prepare('SELECT client_id FROM ip_settings WHERE wa_phone_id=? LIMIT 1').bind(pid).first().catch(()=>null);
  if(old?.client_id){
    const c=await deps.getClientById(env, old.client_id).catch(()=>null);
    if(c){ await ipChannels(env, deps, c).catch(()=>[]); const again=await env.DB.prepare('SELECT inbox_id FROM ip_channels WHERE client_id=? AND wa_phone_id=?').bind(Number(c.Id), pid).first().catch(()=>null); return {c, inbox:again?String(again.inbox_id):mainInbox(c)}; }
  }
  const c=deps.clientForPhoneNumberId?await deps.clientForPhoneNumberId(env, pid).catch(()=>null):null;
  return c?{c, inbox:null}:null;
}
async function channelByHookKey(env, key){
  if(!key||key.length<16) return null;
  return await env.DB.prepare('SELECT client_id, inbox_id, wa_phone_id, verify_token FROM ip_channels WHERE hook_key=? LIMIT 1').bind(key).first().catch(()=>null)
    ||await env.DB.prepare('SELECT client_id, wa_phone_id, verify_token FROM ip_settings WHERE hook_key=? LIMIT 1').bind(key).first().catch(()=>null);
}
async function ipWebhook(request, env, deps, url, ctx, key){
  if(request.method==='GET'){
    // Meta's URL check gives us 6 s while the connect call waits on it, so answer straight from
    // the channel row — the schema set-up only runs if the tables are not there yet.
    const token=url.searchParams.get('hub.verify_token')||'';
    let row=await channelByHookKey(env, key);
    if(!row&&!ready.has(env.DB)){ await ipEnsure(env); row=await channelByHookKey(env, key); }
    const ok=url.searchParams.get('hub.mode')==='subscribe'&&token&&((row?.verify_token&&token===row.verify_token)||(env.INBOX_PRO_VERIFY_TOKEN&&token===env.INBOX_PRO_VERIFY_TOKEN));
    return ok?new Response(url.searchParams.get('hub.challenge')||'', {headers:{'Content-Type':'text/plain'}}):jres({error:'Forbidden'}, 403);
  }
  if(request.method!=='POST') return jres({error:'Method not allowed'}, 405);
  const receivedAt=Date.now();
  await ipEnsure(env);
  const raw=await request.text();
  const sigHeader=request.headers.get('x-hub-signature-256')||'';
  let signed=false;
  for(const secret of ipAppSecrets(env)) if(await deps.verifySig(secret, raw, sigHeader)){ signed=true; break; }
  let body; try{ body=JSON.parse(raw); }catch(e){ return jres({error:signed?'Invalid JSON':'Invalid signature'}, signed?400:403); }
  if(!signed){
    // Meta signs with the secret of the app that owns the WhatsApp token — often the app Chatwoot
    // was connected with, not Leadvyne's. The private key in this account's callback URL then
    // proves the delivery, and only for that account's own number.
    const row=await channelByHookKey(env, key);
    const pids=ipPayloadPhoneIds(body);
    if(!row?.wa_phone_id||!pids.length||pids.some(p=>p!==String(row.wa_phone_id))) return jres({error:'Invalid signature'}, 403);
  }
  body.__ip_signed=signed;
  body.__ip_received=receivedAt;
  const origin=env.INBOX_PRO_PUBLIC_URL||env.PUBLIC_WORKER_URL||url.origin;
  // Written down before Meta is told "OK" (wa-message-guard.js): after that Meta never sends it
  // again. If even that fails, say so — Meta then delivers it again itself.
  let held='';
  try{ held=await wagHoldDelivery(env, body, {raw, sig:sigHeader, origin, signed, received:receivedAt}); }
  catch(e){ console.error('[inbox-pro] hold', e?.message||e); return jres({error:'Try again'}, 503); }
  const work=ipProcessWebhook(env, deps, body, raw, sigHeader, origin, ctx)
    .catch(e=>{ console.error('[inbox-pro] webhook', e?.message||e); return {failed:e?.message||'error'}; })
    .then(r=>wagFinishDelivery(env, held, r?.failed||''));
  // Meta retries anything that doesn't answer 200 quickly — acknowledge first, work in background.
  if(ctx?.waitUntil){ ctx.waitUntil(work); return jres({ok:true}); }
  await work; return jres({ok:true});
}
// A held delivery that didn't get through, again. Messages already stored are skipped by their id.
export async function ipReplayDelivery(env, deps, p, ctx){
  if(!await ipEnsure(env)) return {reason:'no database'};
  const body=JSON.parse(p.raw);
  body.__ip_signed=p.signed; body.__ip_received=p.received;
  const r=await ipProcessWebhook(env, deps, body, p.raw, p.sig, p.origin, ctx);
  return r?.failed?{reason:r.failed}:{ok:true};
}
// Returns {failed:''} or {failed:<why>} when a message in it was not stored or passed on.
export async function ipProcessWebhook(env, deps, body, raw, sig, origin, ctx){
  let failed='';
  if(body?.object!=='whatsapp_business_account') return {failed};
  for(const entry of body.entry||[]){
    for(const change of entry.changes||[]){
      const v=change.value||{};
      const pid=String(v.metadata?.phone_number_id||'');
      if(!pid) continue;
      const found=await channelForPhoneId(env, deps, pid);
      const c=found?.c||null, inbox=found?.inbox||null;
      if(change.field==='smb_message_echoes'){ if(deps.echoes) await deps.echoes(env, {object:body.object, entry:[{...entry, changes:[change]}]}).catch(e=>{ failed='echo: '+(e?.message||e); }); continue; }
      if(change.field!=='messages') continue;
      const st=c?await ipState(env, c.Id):null;
      const ch=c&&inbox!=null?await channelRow(env, c.Id, inbox):null;
      // Not (or no longer) a Leadvyne-direct number — e.g. reverted while Meta still points here:
      // hand the delivery to the client's Chatwoot WhatsApp inbox unchanged so nothing is lost.
      if(!c||!st?.enabled||!st.config.wa_direct||!ch||!ch.want||ch.status==='off'){
        if(c?.chatwoot_base) await forwardToChatwoot(c, v, raw, sig).catch(e=>{ failed='chatwoot: '+(e?.message||e); console.error('[inbox-pro] forward', e?.message||e); });
        else if(!c&&v.messages?.length) failed='no_account';
        continue;
      }
      const seen=JSON.stringify({at:Date.now(), signed:body.__ip_signed!==false});
      // Bookkeeping: runs beside the message, never in front of it.
      const noted=Promise.all([kvSet(env, `hook:${c.Id}`, seen), kvSet(env, `hook:${c.Id}:${inbox}`, seen)]).catch(()=>{});
      if(ctx?.waitUntil) ctx.waitUntil(noted); else await noted;
      // Meta is delivering here, so a number set up by hand (or still "pending") is connected.
      if(ch.status!=='on'){
        await saveChannel(env, c.Id, inbox, {status:'on', error:'', updated_at:nowIso()});
        await refreshSummary(env, c.Id);
        await audit(env, c.Id, 'meta', 'direct.on', null, `${ch.name||ch.display_phone||inbox}: first delivery received`);
      }
      if(v.statuses?.length){
        await ipStatuses(env, deps, c, v.statuses);
        if(deps.followupStatus) await deps.followupStatus(env, {object:body.object, entry:[{...entry, changes:[change]}]}).catch(()=>{});
      }
      for(const m of v.messages||[]) await ipInbound(env, deps, c, {...m, __received:Number(body.__ip_received)||Date.now()}, v.contacts||[], origin, ctx, inbox).catch(e=>{ failed='inbound: '+(e?.message||e); console.error('[inbox-pro] inbound', e?.message||e); });
      // WhatsApp Shop: carts and payment statuses (Chatwoot numbers get these through the shop relay).
      const shop=(v.messages||[]).some(m=>m?.type==='order')||(v.statuses||[]).some(x=>x?.type==='payment');
      if(shop&&deps.waShop) await deps.waShop(env, c, {object:body.object, entry:[{...entry, changes:[change]}]}).catch(e=>console.error('[inbox-pro] shop', e?.message||e));
    }
  }
  // A reply sent by the bot during this turn shows up for the engine's agent-reply tracking.
  if(ctx?.waitUntil) ctx.waitUntil(new Promise(r=>setTimeout(r, 15000)).then(()=>ipDrainEchoes(env, deps, {ctx})).catch(()=>{}));
  return {failed};
}
async function forwardToChatwoot(c, value, raw, sig){
  const display=digits(value?.metadata?.display_phone_number);
  if(!display) return;
  const r=await rawFetch()(`${String(c.chatwoot_base).replace(/\/+$/,'')}/webhooks/whatsapp/+${display}`, {method:'POST',
    headers:{'Content-Type':'application/json', ...(sig?{'X-Hub-Signature-256':sig}:{})}, body:raw});
  if(r?.status>=500||r?.status===429) throw new Error(`HTTP ${r.status}`); // down for a moment: tried again
}
// Status only moves forward (sent → delivered → read); failed never overwrites delivered/read.
const STATUS_RANK={'':0, sent:1, delivered:2, read:3};
export function ipNextStatus(cur, next){
  cur=String(cur||''); next=String(next||'');
  if(next==='failed') return (STATUS_RANK[cur]||0)<2&&cur!=='failed'?'failed':null;
  if(!(next in STATUS_RANK)||!next) return null;
  if(cur==='failed') return next;
  return STATUS_RANK[next]>(STATUS_RANK[cur]||0)?next:null;
}
async function ipStatuses(env, deps, c, statuses){
  for(const s of statuses){
    const wamid=String(s.id||''), status=String(s.status||'');
    if(!wamid||!['sent','delivered','read','failed'].includes(status)) continue;
    // "AND wamid<>''" lets SQLite use the partial unique index ux_ip_msgs_wamid; without it every
    // lookup scanned the whole table (224M rows a day, 2026-12-24).
    const row=await env.DB.prepare('SELECT id, conv_id, content, status FROM ip_msgs WHERE wamid=? AND wamid<>\'\'').bind(wamid).first().catch(()=>null);
    if(!row) continue;
    const next=ipNextStatus(row.status, status);
    if(!next) continue;
    // Kept with its code ("… (#131047)") so the Chats bubble can explain it (wa-errors.js).
    const err=status==='failed'?clip(waStatusErrorText(s.errors?.[0])||'', 300):'';
    await env.DB.prepare(`UPDATE ip_msgs SET status=?, error=CASE WHEN ?<>'' THEN ? ELSE error END WHERE id=?`).bind(next, err, err, row.id).run().catch(()=>{});
    if(deps.status) await deps.status(env, c.Id, {cwId:IP_MSG_BASE+Number(row.id), convId:row.conv_id, content:row.content, status, error:err}).catch(()=>{});
  }
}
export const IP_UNSUPPORTED_TEXT='⚠️ The customer sent something WhatsApp does not share with Leadvyne (for example a poll or a view-once photo). Open WhatsApp on the phone to see it.';
async function ipInbound(env, deps, c, m, contacts, origin, ctx, inbox=''){
  const cid=Number(c.Id);
  const phone=digits(m.from);
  if(!phone||!m.id) return;
  if(m.type==='reaction'||m.type==='system'||m.type==='request_welcome') return;
  const contactName=String((contacts||[]).find(x=>digits(x.wa_id)===phone)?.profile?.name||'');
  // Every conversation is kept under the number the customer wrote to, so replies go out from that
  // number even after the account's main number changes. Conversations stored before under the
  // main number's '' key are moved onto it when that number hears from the customer again.
  inbox=String(inbox||'');
  const conv=await ipConvFor(env, cid, phone, contactName, inbox, {adoptMain:inbox===mainInbox(c)});
  if(!conv) throw new Error('conversation not stored');
  const mediaObj=m[m.type]&&m[m.type].id?m[m.type]:null;
  const media=mediaObj?{id:String(mediaObj.id), type:m.type==='sticker'?'image':m.type, mime:mediaObj.mime_type||'', filename:mediaObj.filename||''}:null;
  // Meta sends no content for some types (polls, view-once photos…). The team still sees that
  // something came in; the bot is not asked to answer it.
  const unsupported=m.type==='unsupported';
  const text=unsupported?IP_UNSUPPORTED_TEXT:ipMetaMessageText(m);
  const at=(Number(m.timestamp)||Math.floor(Date.now()/1000))*1000;
  const msgId=await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'in', wamid:m.id, kind:media?media.type:m.type, content:text, media, status:'', at});
  if(!msgId) return; // Meta redelivered a message we already have
  // Queued first: whatever stops the steps below, the message is still checked into the Chats thread.
  const queued=mirrorLater(env, cid, msgId);
  const mediaUrl=media?await ipMediaUrl(env, origin, cid, media.id, conv.inbox_id):'';
  const body=ipMetaToChatwootBody({c, conv, msg:m, msgId, contactName, mediaUrl, mediaMime:media?.mime||''});
  const isFile=body.attachments.length>0;
  const isTap=ipIsTap(m);
  // A text, button tap, photo, voice note or file shows in the CRM chat now: nothing slow (client
  // lookups, the bot's turn) runs before it.
  if((isFile||((m.type==='text'||isTap)&&text))&&deps.earlyInbound){
    const early=Promise.resolve().then(()=>deps.earlyInbound(env, c, {convId:conv.conv_id, phone, text, inboxId:conv.inbox_id||'', name:contactName, ...(isFile?{body}:{})}))
      .then(ok=>ok?env.DB.prepare('INSERT OR IGNORE INTO ip_shown (msg_id, shown_ms) VALUES (?,?)').bind(msgId, Date.now()).run():null)
      .catch(e=>console.error('[inbox-pro] early', e?.message||e));
    if(ctx?.waitUntil) ctx.waitUntil(early); else await early;
  }
  // Side by side: the bot starts right after these.
  await Promise.all([queued,
    env.DB.prepare('UPDATE ip_convs SET last_in_wamid=?, last_in_at=? WHERE id=?').bind(m.id, Date.now(), conv.id).run().catch(()=>{}),
    unsupported?null:env.DB.prepare('INSERT OR IGNORE INTO ip_timing (msg_id, received_ms) VALUES (?,?)').bind(msgId, Number(m.__received)||Date.now()).run().catch(()=>{})]);
  if(unsupported) return;
  // Meta keeps a customer's photo / file only for a while: copy it to storage now, so it opens in
  // the CRM later too (not only if someone happened to open it in time).
  if(media&&mediaBucket(env)){
    const keep=ipKeepMedia(env, deps, mediaUrl).then(ok=>ok?null:wagHoldMedia(env, {id:m.id, url:mediaUrl, client_id:cid})).catch(()=>null);
    if(ctx?.waitUntil) ctx.waitUntil(keep); else await keep;
  }
  if(!body.content&&!body.attachments.length) return;
  await deps.deliverInbound(env, c, body, ctx);
  await env.DB.prepare('UPDATE ip_timing SET handed_ms=? WHERE msg_id=?').bind(Date.now(), msgId).run().catch(()=>{});
}

// ── Switching Direct WhatsApp on / off for a number ──────────────────────────────────────────────
function randomToken(n=24){ const a=new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
async function saveSettings(env, cid, fields){
  const cols=Object.keys(fields);
  await env.DB.prepare(`INSERT INTO ip_settings (client_id, ${cols.join(', ')}) VALUES (?, ${cols.map(()=>'?').join(', ')})
    ON CONFLICT(client_id) DO UPDATE SET ${cols.map(k=>`${k}=excluded.${k}`).join(', ')}`).bind(Number(cid), ...cols.map(k=>fields[k])).run();
  ipStateForget(cid);
}
// ── WhatsApp numbers (channels): list, take over, give back ─────────────────────────────────────
async function channelRow(env, cid, inbox){
  const r=await env.DB.prepare('SELECT * FROM ip_channels WHERE client_id=? AND inbox_id=?').bind(Number(cid), String(inbox)).first().catch(()=>null);
  return r?{...r, want:!!r.want}:null;
}
async function saveChannel(env, cid, inbox, fields){
  const f={...fields}; if('want' in f) f.want=f.want?1:0;
  const cols=Object.keys(f);
  await env.DB.prepare(`INSERT INTO ip_channels (client_id, inbox_id, ${cols.join(', ')}) VALUES (?, ?, ${cols.map(()=>'?').join(', ')})
    ON CONFLICT(client_id, inbox_id) DO UPDATE SET ${cols.map(k=>`${k}=excluded.${k}`).join(', ')}`).bind(Number(cid), String(inbox), ...cols.map(k=>f[k])).run();
}
// Every WhatsApp number on the account (from its Chatwoot inboxes), with its Inbox Pro state.
// A number without a row yet is taken over by default once Inbox Pro is on.
export async function ipChannels(env, deps, c){
  const cid=Number(c.Id);
  let listed=[];
  try{ listed=(await deps.channels?.(env, c))||[]; }catch(e){ listed=[]; }
  listed=listed.map(x=>({inbox_id:String(x.inbox_id), name:String(x.name||''), display_phone:String(x.display_phone||'')})).filter(x=>x.inbox_id);
  if(!listed.length&&mainInbox(c)) listed=[{inbox_id:mainInbox(c), name:'', display_phone:String(c.wa_display_phone||'')}];
  const {results}=await env.DB.prepare('SELECT * FROM ip_channels WHERE client_id=?').bind(cid).all().catch(()=>({results:[]}));
  const rows=new Map((results||[]).map(r=>[String(r.inbox_id), {...r, want:!!r.want}]));
  // Set up before numbers were handled one by one: that setup was the main number's.
  const st=await ipState(env, cid);
  const main=mainInbox(c);
  // Only once: after a change of main number the new one must not inherit the old number's setup.
  if(main&&!rows.has(main)&&st.hook_key&&![...rows.values()].some(r=>r.hook_key===st.hook_key)){
    const legacy={want:1, status:st.direct_status||'off', error:st.direct_error||'', hook_key:st.hook_key, verify_token:st.verify_token||'',
      prev_override:st.prev_override||'', wa_phone_id:st.wa_phone_id||'', display_phone:st.display_phone||'', updated_at:nowIso()};
    await saveChannel(env, cid, main, legacy);
    rows.set(main, {...legacy, want:true, client_id:cid, inbox_id:main});
  }
  const out=listed.map(x=>{
    const r=rows.get(x.inbox_id);
    return {inbox_id:x.inbox_id, name:x.name||r?.name||'', display_phone:x.display_phone||r?.display_phone||'', wa_phone_id:r?.wa_phone_id||'',
      want:r?r.want:true, status:r?.status||'off', error:r?.error||'', hook_key:r?.hook_key||'', verify_token:r?.verify_token||'', prev_override:r?.prev_override||'', listed:true};
  });
  // A number removed from Chatwoot but still pointed at Leadvyne stays listed so it can be given back.
  // Not when the same number is now on a current inbox: that inbox is the number, the old one is gone.
  const digits=s=>String(s||'').replace(/\D/g, '');
  const sameNumber=(a, b)=>(a.wa_phone_id&&a.wa_phone_id===b.wa_phone_id)||(digits(a.display_phone)&&digits(a.display_phone)===digits(b.display_phone));
  // Nor when it never got as far as Meta (no phone number id saved: a failed connect), since there is
  // nothing to give back; such rows are switched off so they stop counting as errors.
  let stale=false;
  for(const [inbox, r] of rows){
    if(out.some(x=>x.inbox_id===inbox)||r.status==='off') continue;
    if(r.wa_phone_id&&!out.some(x=>sameNumber(x, r))){ out.push({...r, inbox_id:inbox, listed:false}); continue; }
    await saveChannel(env, cid, inbox, {status:'off', error:'', updated_at:nowIso()}).catch(()=>{});
    stale=true;
  }
  if(stale) await refreshSummary(env, cid).catch(()=>{});
  return out;
}
// The account's main (primary) number is about to change: settle everything still keyed to "the
// main number" onto the old one by id, so its chats keep replying from it.
export async function ipPrimaryChanging(env, deps, c){
  const old=mainInbox(c), cid=Number(c.Id);
  if(!old) return;
  await ipChannels(env, deps, c).catch(()=>[]);
  await env.DB.prepare(`UPDATE ip_convs SET inbox_id=? WHERE client_id=? AND inbox_id='' AND NOT EXISTS
    (SELECT 1 FROM ip_convs x WHERE x.client_id=ip_convs.client_id AND x.inbox_id=? AND x.phone=ip_convs.phone)`).bind(old, cid, old).run().catch(()=>{});
}
// A customer's direct conversation on one of the account's numbers, when that number comes straight
// to Leadvyne (Inbox Pro): its conversation id, created if the customer never wrote to it. null when
// the number goes through Chatwoot. Throws when the database can't say which it is.
export async function ipDirectConvFor(env, c, phone, inbox){
  const cid=Number(c.Id); inbox=String(inbox||'');
  if(!inbox||!digits(phone)) return null;
  const st=await ipState(env, cid);
  if(st.unknown) throw Object.assign(new Error(D1_BUSY_MESSAGE), {status:503, d1Overloaded:true});
  if(!st.enabled) return null;
  const ch=await env.DB.prepare('SELECT status FROM ip_channels WHERE client_id=? AND inbox_id=?').bind(cid, inbox).first();
  if(ch?.status!=='on') return null;
  if(inbox===mainInbox(c)){
    const old=await env.DB.prepare(`SELECT id FROM ip_convs WHERE client_id=? AND inbox_id='' AND phone=?`).bind(cid, digits(phone)).first().catch(()=>null);
    if(old) return IP_CONV_BASE+Number(old.id);
  }
  const conv=await ipConvFor(env, cid, phone, '', inbox);
  return conv?.conv_id||null;
}
// ip_settings keeps a one-line summary of the numbers for the rest of the app (/me, Chats).
const STATUS_ORDER=['on', 'pending', 'manual', 'error'];
async function refreshSummary(env, cid){
  const {results}=await env.DB.prepare('SELECT * FROM ip_channels WHERE client_id=? AND want=1').bind(Number(cid)).all().catch(()=>({results:[]}));
  const live=(results||[]).filter(r=>r.status&&r.status!=='off');
  const status=STATUS_ORDER.find(s=>live.some(r=>r.status===s))||'off';
  const err=live.filter(r=>r.status==='error'||r.status==='manual').map(r=>`${r.name||r.display_phone||r.inbox_id}: ${r.error}`).join(' · ');
  const phones=live.map(r=>r.display_phone).filter(Boolean).join(', ');
  await saveSettings(env, cid, {direct_status:status, direct_error:clip(err, 600), display_phone:clip(phones, 200), updated_at:nowIso()});
}
const chLabel=ch=>ch?.name||ch?.display_phone||`inbox ${ch?.inbox_id}`;
// Points one number's webhook at Leadvyne. Everything it needs is fetched or created on the way.
export async function ipChannelConnect(env, deps, c, inbox, origin, actor=''){
  const cid=Number(c.Id);
  inbox=String(inbox);
  const ch=await channelRow(env, cid, inbox)||{};
  const label=ch.name||ch.display_phone||`inbox ${inbox}`;
  const fail=async (status, error, extra={})=>{
    await saveChannel(env, cid, inbox, {status, error, updated_at:nowIso(), ...extra});
    await audit(env, cid, actor, 'direct.connect_failed', null, `${label}: ${error}`);
    return {inbox_id:inbox, status, error};
  };
  const block=await ipDirectPrereqs(env, deps, c);
  if(block) return fail('error', block);
  credCache.delete(`${cid}:${inbox}`);
  let cr=await creds(env, deps, c, inbox);
  if(!cr?.wa_phone_id||!cr?.wa_token){ const fresh=await credsRefresh(env, deps, c, inbox); if(fresh?.wa_phone_id&&fresh?.wa_token) cr=fresh; }
  if(!cr?.wa_phone_id||!cr?.wa_token) return fail('error', 'WhatsApp phone number id / token not found for this number. Use “Re-detect credentials” in Settings → Channels.');
  const taken=await env.DB.prepare('SELECT client_id FROM ip_channels WHERE wa_phone_id=? AND NOT (client_id=? AND inbox_id=?) AND want=1 AND status<>? LIMIT 1').bind(String(cr.wa_phone_id), cid, inbox, 'off').first().catch(()=>null);
  if(taken) return fail('error', 'This WhatsApp number is already handled directly by another channel or account.');
  const hookKey=ch.hook_key||randomToken(18), verify=ch.verify_token||randomToken(24);
  const base=String(origin).replace(/\/+$/,'');
  const hookUrl=`${base}${HOOK_PATH}${hookKey}`;
  // Saved before calling Meta: Meta checks the URL (GET + verify token) while we wait.
  await saveChannel(env, cid, inbox, {hook_key:hookKey, verify_token:verify, wa_phone_id:String(cr.wa_phone_id), display_phone:String(ch.display_phone||cr.display_phone||''), status:'pending', error:'', updated_at:nowIso()});
  await kvSet(env, `hookbase:${cid}`, base).catch(()=>{});
  const probe=await graphAuthed(env, deps, c, cr, x=>`${x.wa_phone_id}?fields=display_phone_number,webhook_configuration`);
  const info=probe.res; cr=probe.cr;
  if(!info.ok) return fail('error', info.code===190?'The WhatsApp access token has expired or was revoked. Reconnect the number (Settings → Channels or Chatwoot), then press Reconnect.':`Meta refused access to the number: ${info.error}`);
  const prevRaw=String(info.data?.webhook_configuration?.phone_number||'');
  const prev=prevRaw.includes(HOOK_PATH)?ch.prev_override||'':prevRaw;
  const display=String(info.data?.display_phone_number||ch.display_phone||cr.display_phone||'');
  // Meta only takes a per-number link once the token's app is subscribed to the number's WhatsApp
  // Business Account (#100 otherwise). Chatwoot's inbox often lacks the account id: look it up.
  if(!cr.waba_id){ const fresh=await credsRefresh(env, deps, c, inbox).catch(()=>null); if(fresh?.waba_id&&String(fresh.wa_phone_id)===String(cr.wa_phone_id)) cr={...cr, waba_id:fresh.waba_id, wa_token:fresh.wa_token||cr.wa_token}; }
  const set=await ipSetOverride(cr, hookUrl, verify);
  if(!set.ok){
    const why=ipNotSubscribed(set)
      ?(cr.waba_id
        ?`Meta says the app behind this number's access token is not subscribed to its WhatsApp Business Account (${cr.waba_id})${set.subscribe_error?` and refused to subscribe it: ${set.subscribe_error}`:''}. Give the token's system user full control of that account in Meta Business Settings, then press Connect.`
        :'Meta says the app behind this number\'s access token is not subscribed to its WhatsApp Business Account, and Leadvyne could not find that account\'s id. Use “Re-detect credentials” in Settings → Channels, then press Connect.')
      :`Meta did not accept the webhook change automatically: ${set.error}. Set it by hand (see below) or try again.`;
    const r=await fail('manual', why, {display_phone:display});
    return {...r, hook_url:hookUrl, verify_token:verify};
  }
  await saveChannel(env, cid, inbox, {status:'on', error:'', prev_override:prev, display_phone:display, updated_at:nowIso()});
  await audit(env, cid, actor, 'direct.on', null, `${label} (${display||cr.wa_phone_id}) now delivers straight to Leadvyne`);
  return {inbox_id:inbox, status:'on', hook_url:hookUrl};
}
// Points one number's webhook at Leadvyne. Meta checks the URL (GET + verify token, 6 s limit)
// before it accepts; the first check can land on a cold worker and time out, so a failed URL
// check (#2200) is tried again — by then the worker is warm.
const sleep=ms=>new Promise(r=>setTimeout(r, ms));
export const IP_OVERRIDE_RETRY={tries:3, waitMs:2000};
// #100 "your app must be subscribed to receive messages for WhatsApp Business Account".
export const ipNotSubscribed=r=>!r?.ok&&/must be subscribed|subscribed_apps/i.test(r?.error||'');
async function ipSetOverride(cr, hookUrl, verify){
  let r, subscribed=false;
  for(let i=0; i<IP_OVERRIDE_RETRY.tries; i++){
    if(i) await sleep(IP_OVERRIDE_RETRY.waitMs);
    r=await graphJson(cr.wa_phone_id, cr.wa_token, {method:'POST', body:{webhook_configuration:{override_callback_uri:hookUrl, verify_token:verify}}});
    if(r.ok) break;
    // Subscribe the token's app to the business account once (only when Meta says it is missing,
    // so an account-level link another tool set is left alone), then try again.
    if(ipNotSubscribed(r)&&!subscribed&&cr.waba_id){
      subscribed=true;
      const s=await graphJson(`${cr.waba_id}/subscribed_apps`, cr.wa_token, {method:'POST', body:{}});
      if(!s.ok){ r={...r, subscribe_error:s.error}; break; }
      continue;
    }
    if(!(r.code===2200||/callback verification/i.test(r.error||''))) break;
  }
  return r;
}
// Gives one number back to Chatwoot (restores the webhook it had before).
export async function ipChannelDisconnect(env, deps, c, inbox, actor=''){
  const cid=Number(c.Id);
  inbox=String(inbox);
  const ch=await channelRow(env, cid, inbox);
  if(!ch||ch.status==='off') return {inbox_id:inbox, status:'off'};
  const cr=await creds(env, deps, c, inbox);
  let error='';
  if(cr?.wa_phone_id&&cr?.wa_token){
    const {res}=await graphAuthed(env, deps, c, cr, x=>x.wa_phone_id, {method:'POST', body:{webhook_configuration:{override_callback_uri:ch.prev_override||''}}});
    if(!res.ok) error=res.error;
  }
  // Even when Meta keeps calling Leadvyne, the webhook forwards every delivery to Chatwoot once
  // the number is off, so the old path works either way.
  await saveChannel(env, cid, inbox, {status:'off', error:error?`Meta still points at Leadvyne (${error}); messages are being forwarded to Chatwoot.`:'', updated_at:nowIso()});
  await audit(env, cid, actor, 'direct.off', null, `${chLabel(ch)}: ${error||'restored the previous WhatsApp webhook (Chatwoot)'}`);
  return {inbox_id:inbox, status:'off', error};
}
// Brings every number in line with the settings: Inbox Pro on + Direct WhatsApp on + the number
// switched on → taken over; anything else → given back to Chatwoot.
export async function ipSyncChannels(env, deps, c, origin, actor='', {reconnect=false, only=null}={}){
  const cid=Number(c.Id);
  const st=await ipState(env, cid);
  const results=[];
  for(const ch of await ipChannels(env, deps, c)){
    if(only&&ch.inbox_id!==String(only)) continue;
    const want=!!(st.enabled&&st.config.wa_direct&&ch.want&&ch.listed);
    const has=['on', 'pending', 'manual'].includes(ch.status);
    if(want&&(!has||reconnect)) results.push(await ipChannelConnect(env, deps, c, ch.inbox_id, origin, actor));
    else if(!want&&ch.status!=='off') results.push(await ipChannelDisconnect(env, deps, c, ch.inbox_id, actor));
  }
  await refreshSummary(env, cid);
  return results;
}
function channelOut(ch, base, isAdmin){
  return {inbox_id:ch.inbox_id, name:ch.name, display_phone:ch.display_phone, want:!!ch.want, status:ch.status||'off', error:ch.error||'', listed:ch.listed!==false,
    hook_url:ch.hook_key?`${base}${HOOK_PATH}${ch.hook_key}`:'', verify_token:isAdmin?(ch.verify_token||''):''};
}
// Account-wide wrappers (kept for callers that think in one switch).
export async function ipDirectConnect(env, deps, c, origin, actor=''){ await ipSyncChannels(env, deps, c, origin, actor, {reconnect:true}); const st=await ipState(env, c.Id); return {status:st.direct_status, error:st.direct_error}; }
export async function ipDirectDisconnect(env, deps, c, actor=''){
  for(const ch of await ipChannels(env, deps, c)) if(ch.status!=='off') await ipChannelDisconnect(env, deps, c, ch.inbox_id, actor);
  await refreshSummary(env, c.Id);
  return {status:'off'};
}

// ── Readiness: everything the direct route needs, fetched, checked and repaired ─────────────────
// What must be true before Leadvyne can take over a number. Returns a reason to stop, or ''.
async function ipDirectPrereqs(env, deps, c){
  if(!(c.chatwoot_base&&c.chatwoot_account_id&&c.chatwoot_token))
    return 'Chatwoot is not connected for this account. Inbox Pro keeps Chatwoot for Instagram and other channels and for switching back, so connect it in Settings → Channels first.';
  const engine=deps.ensureEngine?await deps.ensureEngine(env, c).catch(()=>false):!!c.engine_webhook_secret;
  if(!engine) return 'This account\'s bot still runs on the older automation flow (n8n). Direct WhatsApp needs the Leadvyne bot engine — reconnect Chatwoot in Settings → Channels to move to it.';
  return '';
}
const HOOK_PATH='/inbox-pro/wa/webhook/';
const safeHost=u=>{ try{ return new URL(u).host; }catch(e){ return String(u).slice(0, 60); } };
function ipDefaultBase(env){ return String(env?.INBOX_PRO_PUBLIC_URL||env?.PUBLIC_WORKER_URL||'https://leadvyne-api-proxy.leadvyne.workers.dev').replace(/\/+$/,''); }
const ago=ms=>{ const s=Math.round((Date.now()-ms)/1000); return s<90?'just now':s<5400?`${Math.round(s/60)} min ago`:s<172800?`${Math.round(s/3600)} h ago`:`${Math.round(s/86400)} days ago`; };
// Checks (and with repair:true fixes) every piece in turn. Levels: ok / warn / error.
export async function ipReadiness(env, deps, c, origin, {repair=false}={}){
  await ipEnsure(env);
  const cid=Number(c.Id);
  const st=await ipState(env, cid);
  const wantDirect=!!(st.enabled&&st.config.wa_direct);
  const checks=[];
  const add=(key, label, level, detail, fix='', inbox_id=null)=>checks.push({key, label, level, detail, fix, ...(inbox_id?{inbox_id}:{})});
  const base=String((await kvGet(env, `hookbase:${cid}`))?.v||origin||ipDefaultBase(env)).replace(/\/+$/,'');

  // Platform
  const secrets=ipAppSecrets(env);
  add('app_secret', 'Message signature check', secrets.length?'ok':'warn',
    secrets.length?'Meta deliveries are signature-checked; anything else must come through this account\'s private webhook link':'No Meta app secret on the server — deliveries are accepted only through this account\'s private webhook link',
    secrets.length?'':'Add META_APP_SECRET to the worker secrets.');
  add('signing_key', 'Secure media links', env.SESSION_SIGNING_KEY?'ok':'warn', env.SESSION_SIGNING_KEY?'Photos, voice notes and documents get signed private links':'Using a fallback key for media links', env.SESSION_SIGNING_KEY?'':'Set SESSION_SIGNING_KEY in the worker secrets.');
  add('public_url', 'Webhook address', /^https:\/\//.test(base)?'ok':'error', base+HOOK_PATH+'…', /^https:\/\//.test(base)?'':'Set INBOX_PRO_PUBLIC_URL to the worker\'s https address.');

  // Account plumbing
  const cw=!!(c.chatwoot_base&&c.chatwoot_account_id&&c.chatwoot_token);
  add('chatwoot', 'Chatwoot (Instagram, other channels, switching back)', cw?'ok':(wantDirect?'error':'warn'), cw?'Connected':'Not connected', cw?'':'Connect Chatwoot in Settings → Channels.');
  const engine=deps.ensureEngine?await deps.ensureEngine(env, c).catch(()=>false):!!c.engine_webhook_secret;
  add('engine', 'Bot and Chats delivery', engine?'ok':(wantDirect?'error':'warn'), engine?'Incoming WhatsApp messages reach your bot, Chats and automations':'This account still uses the older automation flow (n8n)', engine?'':'Reconnect Chatwoot in Settings → Channels to move to the Leadvyne bot engine.');

  // Each WhatsApp number: token, Meta app, business-account subscription, webhook, route.
  const channels=await ipChannels(env, deps, c);
  const active=channels.filter(ch=>(wantDirect&&ch.want&&ch.listed)||ch.status!=='off');
  if(!channels.length) add('wa_creds', 'WhatsApp numbers', 'error', 'No WhatsApp number found on this account', 'Connect WhatsApp in Settings → Channels, then press Re-check.');
  for(const ch of channels.filter(x=>!active.includes(x))) add('channel', chLabel(ch), 'ok', 'Stays on Chatwoot (switched off for Inbox Pro)', '', ch.inbox_id);
  const checkedTokens=new Set(), checkedWabas=new Set();
  for(const ch of active){
    const L=chLabel(ch), inbox=ch.inbox_id;
    const addc=(key, label, level, detail, fix='')=>checks.push({key, label:`${L} · ${label}`, level, detail, fix, inbox_id:inbox});
    const chWant=!!(wantDirect&&ch.want&&ch.listed);
    credCache.delete(`${cid}:${inbox}`);
    let cr=await creds(env, deps, c, inbox);
    if(!cr?.wa_phone_id||!cr?.wa_token){ const fresh=await credsRefresh(env, deps, c, inbox); if(fresh?.wa_phone_id&&fresh?.wa_token) cr=fresh; }
    if(!cr?.wa_phone_id||!cr?.wa_token){ addc('wa_creds', 'Number and token', chWant?'error':'warn', 'Not found — Leadvyne reads them from this WhatsApp channel', 'Use “Re-detect credentials” in Settings → Channels, then press Re-check.'); continue; }
    const probe=await graphAuthed(env, deps, c, cr, x=>`${x.wa_phone_id}?fields=display_phone_number,verified_name,quality_rating,webhook_configuration`);
    const info=probe.res; cr=probe.cr;
    if(!info.ok){ addc('wa_creds', 'Number and token', chWant?'error':'warn', info.code===190?'The access token has expired or was revoked':`Meta refused access: ${info.error}`, 'Reconnect this number in Settings → Channels (or update the token in Chatwoot), then press Re-check.'); continue; }
    const d=info.data||{};
    addc('wa_creds', 'Number and token', 'ok', [d.display_phone_number, d.verified_name, d.quality_rating&&`quality ${String(d.quality_rating).toLowerCase()}`].filter(Boolean).join(' · ')||'Valid');
    if(d.display_phone_number&&d.display_phone_number!==ch.display_phone&&ch.hook_key) await saveChannel(env, cid, inbox, {display_phone:String(d.display_phone_number)}).catch(()=>{});
    // Which Meta app the token belongs to and when it expires (once per token).
    if(env.META_APP_ID&&secrets.length&&!checkedTokens.has(cr.wa_token)){
      checkedTokens.add(cr.wa_token);
      const dbg=await graphJson(`debug_token?input_token=${encodeURIComponent(cr.wa_token)}`, `${env.META_APP_ID}|${env.META_APP_SECRET||secrets[0]}`);
      const t=dbg.data?.data;
      if(t){
        const exp=Number(t.expires_at||0)*1000;
        const days=exp?Math.floor((exp-Date.now())/864e5):null;
        addc('token_life', 'Token lifetime', days==null?'ok':days<7?(days<1?'error':'warn'):'ok', days==null?'Does not expire (system user token)':`Expires in ${days} day${days===1?'':'s'}`, days!=null&&days<7?'Replace it with a permanent system-user token in Settings → Channels.':'');
        if(String(t.app_id||'')&&String(t.app_id)!==String(env.META_APP_ID)) addc('token_app', 'Meta app', 'ok', 'Connected through another Meta app (e.g. the one Chatwoot uses); deliveries are verified with this number\'s private webhook link');
      }
    }
    // The WhatsApp Business Account must have the app subscribed, or Meta delivers nothing.
    if(cr.waba_id&&!checkedWabas.has(cr.waba_id)){
      checkedWabas.add(cr.waba_id);
      const subs=await graphJson(`${cr.waba_id}/subscribed_apps`, cr.wa_token);
      let n=subs.ok?(subs.data?.data||[]).length:-1;
      const appNames=subs.ok?(subs.data?.data||[]).map(x=>x?.whatsapp_business_api_data?.name||x?.name||x?.id||'').filter(Boolean):[];
      if(n===0&&repair){ const r=await graphJson(`${cr.waba_id}/subscribed_apps`, cr.wa_token, {method:'POST', body:{}}); if(r.ok) n=1; }
      addc('waba', 'Business account subscription', n>0?'ok':n===0?(chWant?'error':'warn'):'warn', n>0?'Meta sends this business account\'s events to the app':n===0?'No app is subscribed to the business account':`Could not check: ${subs.error}`, n===0?'Press Re-check & repair.':'');
      if(appNames.length>1) addc('apps', 'Other Meta apps', 'ok', `${appNames.length} apps receive this business account's messages (${appNames.join(', ')}). Copies that also reach Chatwoot are recognised and answered once.`);
    }else if(!cr.waba_id) addc('waba', 'Business account subscription', 'warn', 'Business account id not found, so the subscription could not be checked');

    // Where Meta sends this number's messages right now.
    const now=String(d.webhook_configuration?.phone_number||'');
    const ours=!!ch.hook_key&&now.endsWith(HOOK_PATH+ch.hook_key);
    if(chWant&&ch.status!=='off'){
      if(ours) addc('webhook', 'Webhook', 'ok', 'Meta sends this number\'s messages straight to Leadvyne');
      else{
        let fixed=false;
        if(repair&&ch.hook_key&&ch.verify_token){
          const r=await ipSetOverride(cr, `${base}${HOOK_PATH}${ch.hook_key}`, ch.verify_token);
          fixed=r.ok;
          if(fixed){
            const upd={updated_at:nowIso()};
            if(now&&!now.includes(HOOK_PATH)) upd.prev_override=now;
            if(ch.status!=='on'){ upd.status='pending'; upd.error=''; }
            await saveChannel(env, cid, inbox, upd);
            await audit(env, cid, 'health', 'direct.repaired', null, `${L}: webhook pointed back to Leadvyne (was ${now||'the app default'})`);
          }
        }
        addc('webhook', 'Webhook', fixed?'ok':(ch.status==='manual'?'warn':'error'), fixed?'Was pointing elsewhere — pointed back to Leadvyne':`Meta sends this number's messages to ${now?safeHost(now):'the app\'s default webhook'}`, fixed?'':'Press Re-check & repair, or set the callback URL by hand (Overview).');
      }
    }else if(chWant&&ch.status==='off') addc('webhook', 'Webhook', 'warn', 'Not switched over yet', 'Press Reconnect on this number.');
    else addc('webhook', 'Webhook', 'ok', ours?'Still pointing at Leadvyne — every delivery is passed on to Chatwoot':'Through Chatwoot (classic route)');

    // A number that also runs on the WhatsApp Business app: are messages sent from the phone coming in?
    // Asked on its own, so a token without this field never breaks the checks above.
    const app=await graphJson(`${cr.wa_phone_id}?fields=is_on_biz_app`, cr.wa_token).catch(()=>null);
    if(app?.ok&&app.data?.is_on_biz_app===true){
      const at=await wagLastEcho(env, cr.wa_phone_id).catch(()=>0);
      addc('phone_app', 'Messages sent from the phone', at?'ok':'warn', at?`Coming in — last one ${ago(at)}`:'None received in the last 8 days',
        at?'':'If the team does reply from the WhatsApp Business app, open the Meta app → WhatsApp → Configuration → Webhook fields and subscribe “smb_message_echoes”, then send a test message from the phone.');
    }

    // Deliveries actually arriving, and by which road.
    if(chWant){
      const last=parse((await kvGet(env, `hook:${cid}:${inbox}`))?.v, null);
      const viaCw=parse((await kvGet(env, `cw_in:${cid}:${inbox}`))?.v, null);
      if(viaCw?.at&&(!last?.at||viaCw.at>last.at+DUAL_WINDOW_MS)) addc('route', 'Message route', 'error', `WhatsApp messages are still arriving through Chatwoot (last ${ago(viaCw.at)}${last?.at?`; last direct ${ago(last.at)}`:'; none direct yet'})`, 'Press Re-check & repair. If it stays red, set the callback URL by hand in Meta (Overview) — the number may be connected through another Meta app.');
      else if(last?.at) addc('route', 'Message route', 'ok', `Straight to Leadvyne — last message ${ago(last.at)}${last.signed===false?' (verified by private link)':''}`);
      else addc('deliveries', 'Messages arriving', 'warn', 'No message received through Leadvyne yet', 'Send a WhatsApp message to this number to test.');
    }
  }
  if(repair) await refreshSummary(env, cid).catch(()=>{});

  const g=await wagStatus(env, cid).catch(()=>null);
  if(g) add('message_guard', 'Messages not in Chats yet', g.lost||g.retrying?'warn':'ok',
    [g.retrying?`${g.retrying} being tried again`:'', g.lost?`${g.lost} could not be saved in the last 30 days`:'', g.no_lead?`${g.no_lead} sent from the phone to numbers that are not leads (added if they become one within 7 days)`:''].filter(Boolean).join(' · ')||'None — every WhatsApp message received is in Chats',
    g.lost?'Open the chat and use restore, or check WhatsApp on the phone.':'');

  add('media', 'Media storage', mediaBucket(env)?'ok':'warn', mediaBucket(env)?'Photos and files are kept in Leadvyne storage':'Media is fetched from Meta each time (Meta keeps it for 30 days)', mediaBucket(env)?'':'Bind an R2 bucket as INBOX_PRO_MEDIA.');
  try{ await vapidKeys(env); add('push', 'Push alerts', 'ok', 'Ready'); }catch(e){ add('push', 'Push alerts', 'warn', 'Could not create push keys'); }

  const level=checks.some(x=>x.level==='error')?'error':checks.some(x=>x.level==='warn')?'warn':'ok';
  const out={level, checks, at:nowIso(), repaired:repair};
  await kvSet(env, `health:${cid}`, JSON.stringify(out)).catch(()=>{});
  return out;
}
// Hourly per account (a few per tick): re-check, repair what can be repaired, alert the owner once
// when something needs a person.
async function ipHealthSweep(env, deps){
  const {results}=await env.DB.prepare(`SELECT s.client_id, s.config, k.v hv, k.at hat FROM ip_settings s LEFT JOIN ip_kv k ON k.k='health:'||s.client_id
    WHERE s.enabled=1 ORDER BY COALESCE(k.at,0) LIMIT 3`).all().catch(()=>({results:[]}));
  for(const r of results||[]){
    if(r.hat&&Date.now()-Number(r.hat)<60*60*1000) continue;
    const c=await deps.getClientById(env, r.client_id).catch(()=>null);
    if(!c) continue;
    if(!ipConfig(r.config).wa_direct){ await kvSet(env, `health:${r.client_id}`, JSON.stringify({level:'ok', checks:[], at:nowIso()})).catch(()=>{}); continue; }
    const prev=parse(r.hv, null);
    // A number switched on but not connected yet (added later, or a failed attempt): connect it.
    await ipSyncChannels(env, deps, c, ipDefaultBase(env), 'auto').catch(e=>console.error('[inbox-pro] sync', e?.message||e));
    const h=await ipReadiness(env, deps, c, ipDefaultBase(env), {repair:true}).catch(e=>{ console.error('[inbox-pro] health', e?.message||e); return null; });
    if(!h) continue;
    if(h.level==='error'&&prev?.level!=='error'){
      const bad=h.checks.filter(x=>x.level==='error').map(x=>x.label).join(', ');
      await audit(env, r.client_id, 'health', 'health.alert', null, bad);
      if(c.authentik_email) await notifyPeople(env, deps, c, [lc(c.authentik_email)], {title:'Inbox Pro needs attention', body:`${bad} — open Settings → Inbox Pro`}).catch(()=>{});
    }
  }
}

// ── Agents, teams, availability ──────────────────────────────────────────────────────────────────
export function ipIsOnline(a, now=Date.now()){ return a?.status==='online'&&now-Number(a.seen_at||0)<ONLINE_MS; }
async function agentStates(env, cid){
  const {results}=await env.DB.prepare('SELECT email, status, seen_at FROM ip_agents WHERE client_id=?').bind(Number(cid)).all().catch(()=>({results:[]}));
  return new Map((results||[]).map(r=>[lc(r.email), r]));
}
async function teamsOf(env, cid){
  const {results}=await env.DB.prepare('SELECT * FROM ip_teams WHERE client_id=? ORDER BY name').bind(Number(cid)).all().catch(()=>({results:[]}));
  return (results||[]).map(t=>({id:Number(t.id), name:t.name, members:(parse(t.members, [])||[]).map(lc)}));
}
// Least-busy online agent; ties go to whoever comes after the last one picked (round robin).
export function ipPickAgent(candidates, {states=new Map(), loads=new Map(), onlyOnline=true, maxOpen=0, last='', now=Date.now()}={}){
  let pool=[...new Set((candidates||[]).map(lc).filter(Boolean))];
  if(onlyOnline) pool=pool.filter(e=>ipIsOnline(states.get(e), now));
  else pool=pool.filter(e=>states.get(e)?.status!=='busy');
  if(maxOpen>0) pool=pool.filter(e=>(loads.get(e)||0)<maxOpen);
  if(!pool.length) return '';
  pool.sort();
  const min=Math.min(...pool.map(e=>loads.get(e)||0));
  const tied=pool.filter(e=>(loads.get(e)||0)===min);
  const after=tied.find(e=>e>lc(last));
  return after||tied[0];
}
async function autoAssign(env, deps, c, row, cfg, {reason='auto'}={}){
  const cid=Number(c.Id);
  if(!row||row.assignee_email||['resolved','snoozed'].includes(row.status)) return '';
  const aa=cfg.auto_assign;
  if(!aa.on) return '';
  if(aa.when==='handover'&&row.handover!=='Yes'&&c.bot_reply_disabled!=='Yes') return '';
  const agents=deps.agents(c).map(a=>a.email);
  let candidates=agents;
  if(aa.team_id){ const t=(await teamsOf(env, cid)).find(x=>x.id===aa.team_id); if(t) candidates=t.members.filter(e=>agents.includes(e)); }
  const states=await agentStates(env, cid);
  const {results}=await env.DB.prepare(`SELECT assignee_email e, COUNT(*) n FROM conversations WHERE client_id=? AND assignee_email<>'' AND status IN ('open','pending') GROUP BY assignee_email`).bind(cid).all().catch(()=>({results:[]}));
  const loads=new Map((results||[]).map(r=>[lc(r.e), Number(r.n)]));
  const lastRow=await kvGet(env, `rr:${cid}`);
  const pick=ipPickAgent(candidates, {states, loads, onlyOnline:aa.only_online, maxOpen:aa.max_open, last:lastRow?.v||''});
  if(!pick) return '';
  await kvSet(env, `rr:${cid}`, pick);
  await deps.act(env, c, [row.lead_id], 'assign', {email:pick}, '⚡ Auto-assign');
  await audit(env, cid, 'auto-assign', 'assign', row.lead_id, `${pick} (${reason})`);
  await notifyPeople(env, deps, c, [pick], {title:'New chat assigned to you', body:row.name||row.phone||'', lead_id:row.lead_id});
  return pick;
}

// ── Business hours ───────────────────────────────────────────────────────────────────────────────
export function ipInHours(hours, at=new Date()){
  if(!hours?.on) return true;
  let parts;
  try{ parts=Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone:hours.tz||'Asia/Kolkata', weekday:'short', hour:'2-digit', minute:'2-digit', hourCycle:'h23'}).formatToParts(at).map(p=>[p.type, p.value])); }
  catch(e){ return true; }
  const day=String(parts.weekday||'').slice(0,3).toLowerCase();
  const mins=Number(parts.hour)*60+Number(parts.minute);
  return String(hours.days?.[day]||'').split(',').filter(Boolean).some(r=>{
    const [a, b]=r.split('-'); const s=Number(a.slice(0,2))*60+Number(a.slice(3)), e=Number(b.slice(0,2))*60+Number(b.slice(3));
    return e>s?mins>=s&&mins<e:(mins>=s||mins<e);
  });
}
// Away reply: outside hours, only when no bot answers this chat (bot off for the account, or the
// chat is with a person), at most once per away_every_h for a chat.
async function maybeAway(env, deps, c, row, cfg){
  const h=cfg.hours;
  if(!h.on||!h.away_on||ipInHours(h)) return false;
  if(row.handover!=='Yes'&&c.bot_reply_disabled!=='Yes') return false;
  const k=`away:${c.Id}:${row.lead_id}`;
  const last=await kvGet(env, k);
  if(last&&Date.now()-Number(last.at)<h.away_every_h*3600*1000) return false;
  await kvSet(env, k, '1');
  const ok=await deps.sendText(c, row.conv_id, h.away_message).catch(()=>null);
  await audit(env, c.Id, 'business-hours', 'away_reply', row.lead_id, ok?.ok?'sent':'failed');
  return !!ok?.ok;
}

// ── Automation rules ─────────────────────────────────────────────────────────────────────────────
export const IP_RULE_FIELDS=['text','channel','label','assignee','hours','priority','handover','phone'];
export const IP_RULE_ACTIONS=['label','assign','team','priority','reply','note','resolve','pending','human'];
export function ipRuleMatches(rule, ctx){
  const conds=Array.isArray(rule?.conditions)?rule.conditions:[];
  if(!conds.length) return true;
  const test=cd=>{
    const op=cd?.op||'contains', val=lc(cd?.value);
    const list=val.split(',').map(x=>x.trim()).filter(Boolean);
    let have;
    switch(cd?.field){
      case 'text': have=lc(ctx.text); break;
      case 'channel': have=lc(ctx.channel||'whatsapp'); break;
      case 'label': { const labels=String(ctx.labels||'').split(',').map(lc).filter(Boolean);
        if(op==='empty') return !labels.length; if(op==='not_empty') return !!labels.length;
        const hit=list.some(v=>labels.includes(v)); return op==='is_not'||op==='not_contains'?!hit:hit; }
      case 'assignee': have=lc(ctx.assignee); break;
      case 'hours': return (op==='is'?val:'open')==='open'?ctx.inHours:!ctx.inHours;
      case 'priority': have=String(Number(ctx.priority)||0); break;
      case 'handover': have=ctx.handover==='Yes'?'human':'bot'; break;
      case 'phone': have=digits(ctx.phone); break;
      default: return false;
    }
    switch(op){
      case 'empty': return !have;
      case 'not_empty': return !!have;
      case 'is': return list.some(v=>have===v);
      case 'is_not': return !list.some(v=>have===v);
      case 'not_contains': return !list.some(v=>have.includes(v));
      case 'starts_with': return list.some(v=>have.startsWith(v));
      default: return list.some(v=>have.includes(v));
    }
  };
  return rule.match==='any'?conds.some(test):conds.every(test);
}
async function runRules(env, deps, c, row, msg, cfg, isNew){
  const cid=Number(c.Id);
  const {results}=await env.DB.prepare('SELECT * FROM ip_rules WHERE client_id=? AND enabled=1 ORDER BY sort, id').bind(cid).all().catch(()=>({results:[]}));
  const rules=(results||[]).map(r=>({...r, conditions:parse(r.conditions, []), actions:parse(r.actions, [])}));
  if(!rules.length) return 0;
  const ctx={text:msg?.content||'', channel:row.channel, labels:row.labels, assignee:row.assignee_email, inHours:ipInHours(cfg.hours), priority:row.priority, handover:row.handover, phone:row.phone};
  let ran=0;
  for(const rule of rules){
    if(rule.event==='new_conversation'&&!isNew) continue;
    if(!ipRuleMatches(rule, ctx)) continue;
    for(const a of rule.actions||[]){
      const v=String(a?.value||'').trim();
      try{
        switch(a?.type){
          case 'label': if(v) await deps.act(env, c, [row.lead_id], 'label_add', {labels:v.split(',').map(x=>x.trim()).filter(Boolean)}, `⚙️ ${rule.name}`); break;
          case 'assign': if(v){ await deps.act(env, c, [row.lead_id], 'assign', {email:lc(v)}, `⚙️ ${rule.name}`); ctx.assignee=lc(v); await notifyPeople(env, deps, c, [lc(v)], {title:'New chat assigned to you', body:row.name||row.phone||'', lead_id:row.lead_id}); } break;
          case 'team': {
            const t=(await teamsOf(env, cid)).find(x=>x.id===Number(v));
            if(t&&!ctx.assignee){
              const states=await agentStates(env, cid);
              const pick=ipPickAgent(t.members, {states, onlyOnline:cfg.auto_assign.only_online, last:(await kvGet(env, `rr:${cid}:t${t.id}`))?.v||''})||ipPickAgent(t.members, {states, onlyOnline:false});
              if(pick){ await kvSet(env, `rr:${cid}:t${t.id}`, pick); await deps.act(env, c, [row.lead_id], 'assign', {email:pick}, `⚙️ ${rule.name}`); ctx.assignee=pick;
                await notifyPeople(env, deps, c, [pick], {title:`New ${t.name} chat`, body:row.name||row.phone||'', lead_id:row.lead_id}); }
            }
            break;
          }
          case 'priority': await deps.act(env, c, [row.lead_id], 'priority', {value:Number(v)||0}, `⚙️ ${rule.name}`); break;
          case 'reply': if(v&&row.conv_id) await deps.sendText(c, row.conv_id, v); break;
          case 'note': if(v&&deps.addNoteForLead) await deps.addNoteForLead(env, c, row.lead_id, `⚙️ ${rule.name}: ${v}`); break;
          case 'resolve': await deps.act(env, c, [row.lead_id], 'resolve', {}, `⚙️ ${rule.name}`); break;
          case 'pending': await deps.act(env, c, [row.lead_id], 'pending', {}, `⚙️ ${rule.name}`); break;
          case 'human': await deps.act(env, c, [row.lead_id], 'handler', {mode:'human'}, `⚙️ ${rule.name}`); break;
        }
      }catch(e){ await audit(env, cid, `rule:${rule.name}`, 'rule.error', row.lead_id, `${a?.type}: ${e?.message||e}`); }
    }
    ran++;
    await env.DB.prepare('UPDATE ip_rules SET runs=runs+1, last_run_at=? WHERE id=?').bind(nowIso(), rule.id).run().catch(()=>{});
    await audit(env, cid, `rule:${rule.name}`, 'rule.run', row.lead_id, (rule.actions||[]).map(a=>a.type).join(', '));
  }
  return ran;
}

// ── CSAT ─────────────────────────────────────────────────────────────────────────────────────────
async function askCsat(env, deps, c, row, cfg, agentEmail){
  if(!cfg.csat.on||!row?.conv_id||row.channel==='instagram') return false;
  if(!row.last_customer_at||Date.now()-Date.parse(row.last_customer_at)>CSAT_WINDOW_MS-60*60*1000) return false;
  const phone=digits(row.phone);
  const recent=await env.DB.prepare('SELECT asked_at FROM ip_csat WHERE client_id=? AND lead_id=? ORDER BY id DESC LIMIT 1').bind(Number(c.Id), Number(row.lead_id)).first().catch(()=>null);
  if(recent&&Date.now()-Date.parse(recent.asked_at)<CSAT_WINDOW_MS) return false;
  const sent=await deps.sendQuick(env, c, row.conv_id, cfg.csat.message, CSAT_CHOICES.map(x=>({title:x.title, value:x.title}))).catch(()=>false);
  if(sent===false) return false;
  await env.DB.prepare('INSERT INTO ip_csat (client_id, lead_id, phone, agent_email, asked_at) VALUES (?,?,?,?,?)').bind(Number(c.Id), Number(row.lead_id), phone, lc(agentEmail), nowIso()).run();
  await audit(env, c.Id, agentEmail||'', 'csat.asked', row.lead_id, '');
  return true;
}
export function ipCsatScore(text){
  const t=String(text||'').trim();
  const hit=CSAT_CHOICES.find(x=>t===x.title||t===x.value||lc(t)===lc(x.title.replace(/^\S+\s/,'')));
  if(hit) return hit.score;
  const n=t.match(/^([1-5])(?:\s*\/\s*5)?$/);
  return n?Number(n[1]):0;
}
// Called by the engine before it answers: a reply to a pending CSAT question is recorded and the
// bot stays quiet for it.
// ── Which road a WhatsApp message took (Leadvyne direct or Chatwoot) ────────────────────────────
export function ipRouteReason(st){
  switch(st?.status??st?.direct_status){
    case 'on': return 'Inbox Pro is on, but this WhatsApp message came through Chatwoot — Meta is still sending to Chatwoot. Re-checking the webhook and pointing it back to Leadvyne.';
    case 'manual': return 'Inbox Pro is on, but the WhatsApp webhook still has to be set in Meta by hand (Settings → Inbox Pro → Overview).';
    case 'pending': return 'Inbox Pro is connecting — Meta has not moved this number to Leadvyne yet.';
    case 'error': return `Inbox Pro could not take over this number: ${st.error||st.direct_error||'see Settings → Inbox Pro → Readiness'}`;
    default: return 'This number is not switched over to Leadvyne yet — connecting it now (Settings → Inbox Pro shows the result).';
  }
}
const DUAL_WINDOW_MS=30*60*1000, ROUTE_LOG_EVERY_MS=10*60*1000;
// A Chatwoot delivery for an Inbox Pro WhatsApp number. Returns 'duplicate' when the same
// WhatsApp message already reached the bot directly (Meta sends to every app subscribed to the
// business account, so Chatwoot's app may get a copy) — the bot then answers once, not twice.
// Otherwise the message is answered through Chatwoot as before, the route is written to the logs,
// and a repair of the webhook is started.
export async function ipNoteChatwootDelivery(env, deps, c, body, parsed, ctx, {waitMs=8000, pollMs=500}={}){
  if(!c?.Id||!parsed||ipIsDirectConvId(parsed.convId)) return null;
  const st=await ipState(env, c.Id);
  if(!st.enabled||!st.config.wa_direct) return null;
  const chType=String(body?.conversation?.channel||body?.channel||'');
  const inboxId=String(body?.inbox?.id||body?.conversation?.inbox_id||'');
  if(chType&&chType!=='Channel::Whatsapp') return null;
  const cid=Number(c.Id);
  // Only numbers switched to Leadvyne direct: a number left on Chatwoot is meant to be there.
  const chRow=await channelRow(env, cid, inboxId||mainInbox(c));
  const listed=chRow?null:(await ipChannels(env, deps, c).catch(()=>[])).find(x=>x.inbox_id===(inboxId||mainInbox(c)));
  const ch=chRow||listed;
  if(!ch||!ch.want||(!chRow&&!chType)) return null;
  const inbox=String(ch.inbox_id);
  const wamid=String(body?.source_id||body?.message?.source_id||'');
  const lastDirect=parse((await kvGet(env, `hook:${cid}:${inbox}`))?.v, null)||parse((await kvGet(env, `hook:${cid}`))?.v, null);
  if(wamid&&lastDirect?.at&&Date.now()-lastDirect.at<DUAL_WINDOW_MS){
    // Direct deliveries are flowing: wait briefly for the direct copy of this same message.
    const until=Date.now()+waitMs;
    for(;;){
      const hit=await env.DB.prepare('SELECT id FROM ip_msgs WHERE wamid=? AND wamid<>\'\'').bind(wamid).first().catch(()=>null);
      if(hit){
        if(deps.logRoute) await deps.logRoute(env, cid, parsed.phone, parsed.convId, 'inbox-pro-duplicate', 'Same WhatsApp message already answered through Leadvyne direct — Chatwoot copy ignored').catch(()=>{});
        return 'duplicate';
      }
      if(Date.now()>=until) break;
      await new Promise(r=>setTimeout(r, pollMs));
    }
  }
  const prev=parse((await kvGet(env, `cw_in:${cid}:${inbox}`))?.v, null);
  await kvSet(env, `cw_in:${cid}:${inbox}`, JSON.stringify({at:Date.now(), conv:parsed.convId, phone:parsed.phone})).catch(()=>{});
  const why=`${chLabel(ch)}: ${ipRouteReason(ch)}`;
  if(!prev?.at||Date.now()-prev.at>ROUTE_LOG_EVERY_MS){
    await audit(env, cid, 'meta', 'route.chatwoot', null, why);
    // Not connected yet → connect it; connected but Meta still sends to Chatwoot → repair.
    const fix=(ch.status==='off'||ch.status==='error'?ipSyncChannels(env, deps, c, ipDefaultBase(env), 'auto', {only:inbox, reconnect:ch.status==='error'}):ipReadiness(env, deps, c, ipDefaultBase(env), {repair:true})).catch(()=>null);
    if(ctx?.waitUntil) ctx.waitUntil(fix);
  }
  if(deps.logRoute) await deps.logRoute(env, cid, parsed.phone, parsed.convId, 'inbox-pro-via-chatwoot', why).catch(()=>{});
  return 'chatwoot';
}

export async function ipBeforeEngine(env, deps, c, parsed){
  if(!parsed?.phone||!c?.Id) return null;
  const st=await ipState(env, c.Id);
  if(!st.enabled||!st.config.csat.on) return null;
  const score=ipCsatScore(parsed.text);
  if(!score) return null;
  const row=await env.DB.prepare('SELECT id FROM ip_csat WHERE client_id=? AND phone=? AND score IS NULL AND asked_at>=? ORDER BY id DESC LIMIT 1')
    .bind(Number(c.Id), digits(parsed.phone), new Date(Date.now()-CSAT_WINDOW_MS).toISOString()).first().catch(()=>null);
  if(!row) return null;
  await env.DB.prepare('UPDATE ip_csat SET score=?, answered_at=? WHERE id=?').bind(score, nowIso(), row.id).run();
  if(parsed.convId&&st.config.csat.thanks) await deps.sendText(c, parsed.convId, st.config.csat.thanks).catch(()=>{});
  return 'csat';
}

// ── Push notifications (Web Push, VAPID, payload-less: the service worker fetches the text) ──────
export function b64url(bytes){ let s=''; const a=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes); for(let i=0;i<a.length;i++) s+=String.fromCharCode(a[i]); return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
async function vapidKeys(env){
  const got=await kvGet(env, 'vapid');
  if(got){ const v=parse(got.v, null); if(v?.publicKey&&v?.jwk) return v; }
  const pair=await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign', 'verify']);
  const v={publicKey:b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk:await crypto.subtle.exportKey('jwk', pair.privateKey)};
  await env.DB.prepare('INSERT OR IGNORE INTO ip_kv (k, v, at) VALUES (?,?,?)').bind('vapid', JSON.stringify(v), Date.now()).run();
  const stored=parse((await kvGet(env, 'vapid'))?.v, v);
  return stored;
}
export async function ipVapidJwt(jwk, aud, sub='mailto:alerts@leadvyne.com', nowSec=Math.floor(Date.now()/1000)){
  const enc=o=>b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned=`${enc({typ:'JWT', alg:'ES256'})}.${enc({aud, exp:nowSec+12*3600, sub})}`;
  const key=await crypto.subtle.importKey('jwk', jwk, {name:'ECDSA', namedCurve:'P-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign({name:'ECDSA', hash:'SHA-256'}, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(sig)}`;
}
async function pushTo(env, sub, keys){
  const jwt=await ipVapidJwt(keys.jwk, new URL(sub.endpoint).origin);
  const r=await rawFetch()(sub.endpoint, {method:'POST', headers:{TTL:'86400', Urgency:'high', Authorization:`vapid t=${jwt}, k=${keys.publicKey}`, 'Content-Length':'0'}}).catch(()=>null);
  if(r&&(r.status===404||r.status===410)){
    await env.DB.prepare('DELETE FROM ip_push_subs WHERE id=?').bind(sub.id).run().catch(()=>{});
    await env.DB.prepare('DELETE FROM ip_push_queue WHERE sub_id=?').bind(sub.id).run().catch(()=>{});
  }else if(r?.ok) await env.DB.prepare('UPDATE ip_push_subs SET last_ok_at=? WHERE id=?').bind(nowIso(), sub.id).run().catch(()=>{});
  return !!r?.ok;
}
async function notifyPeople(env, deps, c, emails, {title, body='', lead_id=null}){
  const cid=Number(c.Id);
  const st=await ipState(env, cid);
  if(!st.enabled||!st.config.notify.push) return 0;
  const list=[...new Set((emails||[]).map(lc).filter(Boolean))];
  if(!list.length) return 0;
  const {results}=await env.DB.prepare(`SELECT * FROM ip_push_subs WHERE client_id=? AND email IN (${list.map(()=>'?').join(',')})`).bind(cid, ...list).all().catch(()=>({results:[]}));
  if(!results?.length) return 0;
  const keys=await vapidKeys(env);
  let n=0;
  for(const sub of results){
    await env.DB.prepare('INSERT INTO ip_push_queue (sub_id, title, body, lead_id, created_at) VALUES (?,?,?,?,?)').bind(sub.id, clip(title, 120), clip(body, 240), lead_id?Number(lead_id):null, Date.now()).run();
    if(await pushTo(env, sub, keys)) n++;
  }
  return n;
}

// Push to these teammates' subscribed browsers whether or not Inbox Pro itself is switched on
// (travel follow-up reminders). Nothing happens for someone who never allowed notifications.
export async function ipPushToEmails(env, cid, emails, {title, body='', lead_id=null}){
  const list=[...new Set((emails||[]).map(lc).filter(Boolean))];
  if(!list.length||!env?.DB) return 0;
  const {results}=await env.DB.prepare(`SELECT * FROM ip_push_subs WHERE client_id=? AND email IN (${list.map(()=>'?').join(',')})`).bind(Number(cid), ...list).all().catch(()=>({results:[]}));
  if(!results?.length) return 0;
  const keys=await vapidKeys(env);
  let n=0;
  for(const sub of results){
    await env.DB.prepare('INSERT INTO ip_push_queue (sub_id, title, body, lead_id, created_at) VALUES (?,?,?,?,?)').bind(sub.id, clip(title, 120), clip(body, 240), lead_id?Number(lead_id):null, Date.now()).run();
    if(await pushTo(env, sub, keys)) n++;
  }
  return n;
}

// ── Hooks called by worker.js / chats-v2.js ──────────────────────────────────────────────────────
// After every message write (chatsV2AfterInsert). Fast no-op unless Inbox Pro is on.
export async function ipAfterMessage(env, deps, cid, leadId, msg, {seed=false, isNew:firstMsg=false}={}){
  if(seed||msg?.role!=='user') return;
  const st=await ipState(env, cid);
  if(!st.enabled) return;
  const work=(async()=>{
    const row=await env.DB.prepare('SELECT * FROM conversations WHERE lead_id=?').bind(Number(leadId)).first();
    if(!row) return;
    const c=await deps.getClientById(env, cid);
    if(!c) return;
    const n=await env.DB.prepare(`SELECT COUNT(*) n FROM lead_messages WHERE lead_id=? AND role='user'`).bind(Number(leadId)).first().catch(()=>({n:2}));
    const isNew=firstMsg||Number(n?.n)<=1;
    await runRules(env, deps, c, row, msg, st.config, isNew);
    const fresh=await env.DB.prepare('SELECT * FROM conversations WHERE lead_id=?').bind(Number(leadId)).first()||row;
    await autoAssign(env, deps, c, fresh, st.config, {reason:isNew?'new chat':'customer message'});
    const after=await env.DB.prepare('SELECT * FROM conversations WHERE lead_id=?').bind(Number(leadId)).first()||fresh;
    await maybeAway(env, deps, c, after, st.config);
    const mode=st.config.notify.inbound;
    if(mode!=='off'&&(after.assignee_email||mode==='all')&&(after.handover==='Yes'||c.bot_reply_disabled==='Yes'||mode==='all')){
      const to=after.assignee_email?[after.assignee_email]:deps.agents(c).map(a=>a.email);
      await notifyPeople(env, deps, c, to, {title:after.name||after.phone||'New message', body:clip(msg.content||'📎 Attachment', 200), lead_id:leadId});
    }
  })().catch(e=>console.error('[inbox-pro] after message', e?.message||e));
  // Bounded: never holds up the bot's turn by more than a few seconds.
  await Promise.race([work, new Promise(r=>setTimeout(r, 4000))]);
}
// After every Chats action (chatsV2Act): audit log, CSAT on resolve, push for assignment.
export async function ipAfterAct(env, deps, c, cid, op, args, rows, actor, {automated=false}={}){
  const st=await ipState(env, cid);
  if(!st.enabled) return;
  const ids=(rows||[]).map(r=>Number(r.lead_id));
  await audit(env, cid, automated?`auto:${actor}`:actor, `chat.${op}`, ids.length===1?ids[0]:null,
    ids.length>1?`${ids.length} chats`:JSON.stringify(args||{}).slice(0, 300));
  if(op==='resolve'&&!automated&&st.config.csat.on){
    for(const r of (rows||[]).slice(0, 20)) await askCsat(env, deps, c, r, st.config, r.assignee_email||actor).catch(()=>{});
  }
  if(op==='assign'&&!automated&&lc(args?.email)&&lc(args.email)!==lc(actor)){
    await notifyPeople(env, deps, c, [args.email], {title:ids.length>1?`${ids.length} chats assigned to you`:'A chat was assigned to you', body:rows?.[0]?.name||'', lead_id:ids[0]});
  }
}
export async function ipCron(env, deps, ctx){
  if(!await ipEnsure(env)) return;
  await ipDrainEchoes(env, deps, {ctx, limit:50});
  await ipDrainMirror(env, deps, {limit:300}).catch(e=>console.error('[inbox-pro] mirror', e?.message||e));
  // Chats the bot handed to a person after its message was written: assign them now.
  const {results}=await env.DB.prepare(`SELECT client_id, config FROM ip_settings WHERE enabled=1`).all().catch(()=>({results:[]}));
  for(const s of results||[]){
    const cfg=ipConfig(s.config);
    if(!cfg.auto_assign.on) continue;
    const c=await deps.getClientById(env, s.client_id).catch(()=>null);
    if(!c) continue;
    const {results:open}=await env.DB.prepare(`SELECT * FROM conversations WHERE client_id=? AND assignee_email='' AND status IN ('open','pending') AND waiting_since IS NOT NULL AND updated_at>=? ORDER BY waiting_since LIMIT 20`)
      .bind(Number(s.client_id), new Date(Date.now()-2*864e5).toISOString()).all().catch(()=>({results:[]}));
    for(const row of open||[]) await autoAssign(env, deps, c, row, cfg, {reason:'waiting'}).catch(()=>{});
  }
  await env.DB.prepare('DELETE FROM ip_push_queue WHERE created_at<?').bind(Date.now()-2*864e5).run().catch(()=>{});
  await ipHealthSweep(env, deps).catch(e=>console.error('[inbox-pro] health sweep', e?.message||e));
  // Accounts whose WhatsApp sends are failing (any account, Inbox Pro or not): re-check every 5 min.
  await ipSendFailSweep(env, deps, deps.probeChannel?(c, inbox)=>deps.probeChannel(env, c, inbox):null).catch(e=>console.error('[inbox-pro] send-fail sweep', e?.message||e));
}

// ── Reports ──────────────────────────────────────────────────────────────────────────────────────
// `msgs`: [{lead_id, role, sender_type, sender_email, ts}] ascending by ts within each lead.
// First response = from the first customer message after our last reply to the next agent reply
// (bot replies don't count as an agent response).
export function ipReportCompute({msgs=[], convs=[], audits=[], csat=[], agents=[], from, to, tz='UTC'}){
  let fmt=null;
  try{ fmt=new Intl.DateTimeFormat('en-US', {timeZone:tz||'UTC', weekday:'short', hour:'2-digit', hourCycle:'h23'}); }catch(e){ fmt=null; }
  const dayHour=ts=>{
    const d=new Date(ts);
    if(!fmt) return [d.getUTCDay(), d.getUTCHours()];
    const p=Object.fromEntries(fmt.formatToParts(d).map(x=>[x.type, x.value]));
    return [Math.max(0, DAYS.indexOf(String(p.weekday||'').slice(0,3).toLowerCase())), Number(p.hour)%24];
  };
  const fromMs=Date.parse(from), toMs=Date.parse(to);
  const inRange=ts=>{ const t=Date.parse(ts); return t>=fromMs&&t<toMs; };
  const per=new Map(agents.map(a=>[lc(a.email), {email:lc(a.email), name:a.name, replies:0, chats:new Set(), resp:[], resolved:0, csat:[]}]));
  const agent=e=>{ e=lc(e); if(!per.has(e)) per.set(e, {email:e, name:e, replies:0, chats:new Set(), resp:[], resolved:0, csat:[]}); return per.get(e); };
  const byLead=new Map();
  for(const m of msgs){ if(!byLead.has(m.lead_id)) byLead.set(m.lead_id, []); byLead.get(m.lead_id).push(m); }
  let inbound=0, botReplies=0, agentReplies=0;
  const firstResp=[], heat=Array.from({length:7}, ()=>Array(24).fill(0));
  const newChats=new Set();
  for(const [lead, list] of byLead){
    list.sort((a, b)=>String(a.ts).localeCompare(String(b.ts)));
    let waitStart=null;
    for(const m of list){
      const isAgent=m.role==='assistant'&&(m.sender_type==='agent'||(!!m.sender_email&&m.sender_type!=='bot'));
      if(m.role==='user'){
        if(inRange(m.ts)){ inbound++; const [dd, hh]=dayHour(m.ts); heat[dd][hh]++; }
        if(!waitStart) waitStart=m.ts;
      }else if(m.role==='assistant'){
        if(isAgent){
          if(inRange(m.ts)){ agentReplies++; const a=agent(m.sender_email); a.replies++; a.chats.add(lead);
            if(waitStart){ const s=(Date.parse(m.ts)-Date.parse(waitStart))/1000; if(s>=0){ firstResp.push(s); a.resp.push(s); } } }
          waitStart=null;
        }else if(inRange(m.ts)) botReplies++;
      }
    }
    if(list.length&&inRange(list[0].ts)) newChats.add(lead);
  }
  const resolvedTimes=[];
  for(const a of audits){
    if(a.action!=='chat.resolve'||!inRange(a.at)) continue;
    const who=String(a.actor||'');
    if(!who.startsWith('auto:')&&who) agent(who).resolved++;
    const list=byLead.get(a.lead_id)||[];
    const firstIn=list.filter(m=>m.role==='user'&&m.ts<=a.at).map(m=>m.ts).sort()[0];
    if(firstIn) resolvedTimes.push((Date.parse(a.at)-Date.parse(firstIn))/1000);
  }
  for(const s of csat){ if(s.score&&inRange(s.answered_at||s.asked_at)) agent(s.agent_email||'').csat.push(Number(s.score)); }
  const avg=a=>a.length?Math.round(a.reduce((x, y)=>x+y, 0)/a.length):null;
  const median=a=>{ if(!a.length) return null; const s=[...a].sort((x, y)=>x-y); const m=Math.floor(s.length/2); return Math.round(s.length%2?s[m]:(s[m-1]+s[m])/2); };
  const csatAll=csat.filter(s=>s.score&&inRange(s.answered_at||s.asked_at)).map(s=>Number(s.score));
  const asked=csat.filter(s=>inRange(s.asked_at)).length;
  const labels=new Map();
  for(const cv of convs) for(const l of String(cv.labels||'').split(',').map(x=>x.trim()).filter(Boolean)) labels.set(l, (labels.get(l)||0)+1);
  return {
    from, to,
    totals:{new_chats:newChats.size, inbound, agent_replies:agentReplies, bot_replies:botReplies,
      first_response_avg_s:avg(firstResp), first_response_median_s:median(firstResp), resolved:resolvedTimes.length, resolution_avg_s:avg(resolvedTimes),
      csat_avg:csatAll.length?Math.round(csatAll.reduce((x, y)=>x+y, 0)/csatAll.length*10)/10:null, csat_count:csatAll.length, csat_asked:asked,
      open_now:convs.filter(cv=>cv.status==='open').length, unassigned_now:convs.filter(cv=>cv.status==='open'&&!cv.assignee_email).length},
    agents:[...per.values()].filter(a=>a.email&&(a.replies||a.resolved||a.csat.length||agents.some(x=>lc(x.email)===a.email))).map(a=>({
      email:a.email, name:a.name, replies:a.replies, chats:a.chats.size, first_response_avg_s:avg(a.resp), resolved:a.resolved,
      csat_avg:a.csat.length?Math.round(a.csat.reduce((x, y)=>x+y, 0)/a.csat.length*10)/10:null, csat_count:a.csat.length,
      open_now:convs.filter(cv=>lc(cv.assignee_email)===a.email&&cv.status==='open').length})).sort((x, y)=>y.replies-x.replies),
    labels:[...labels.entries()].map(([label, count])=>({label, count})).sort((a, b)=>b.count-a.count).slice(0, 20),
    heatmap:heat,
  };
}
async function report(env, deps, c, fromIso, toIso){
  const cid=Number(c.Id);
  const lookback=new Date(Date.parse(fromIso)-7*864e5).toISOString();
  const {results:msgs}=await env.DB.prepare(`SELECT lead_id, role, sender_type, sender_email, ts FROM lead_messages WHERE client_id=? AND ts>=? AND ts<? AND role IN ('user','assistant') ORDER BY lead_id, ts LIMIT 40000`)
    .bind(cid, lookback, toIso).all().catch(()=>({results:[]}));
  const {results:convs}=await env.DB.prepare(`SELECT lead_id, status, assignee_email, labels FROM conversations WHERE client_id=? AND last_message_at>=?`).bind(cid, fromIso).all().catch(()=>({results:[]}));
  const {results:audits}=await env.DB.prepare(`SELECT actor, action, lead_id, at FROM ip_audit WHERE client_id=? AND at>=? AND at<? AND action='chat.resolve' LIMIT 20000`).bind(cid, fromIso, toIso).all().catch(()=>({results:[]}));
  const {results:csat}=await env.DB.prepare(`SELECT agent_email, score, asked_at, answered_at FROM ip_csat WHERE client_id=? AND asked_at>=? AND asked_at<?`).bind(cid, fromIso, toIso).all().catch(()=>({results:[]}));
  return ipReportCompute({msgs:msgs||[], convs:convs||[], audits:audits||[], csat:csat||[], agents:deps.agents(c), from:fromIso, to:toIso, tz:(await ipState(env, cid)).config.hours.tz});
}

// ── Validation for teams and rules from the settings page ────────────────────────────────────────
export function ipSanitizeRule(r){
  const conditions=(Array.isArray(r?.conditions)?r.conditions:[]).slice(0, 10).map(x=>({field:IP_RULE_FIELDS.includes(x?.field)?x.field:'text',
    op:['contains','not_contains','is','is_not','starts_with','empty','not_empty'].includes(x?.op)?x.op:'contains', value:clip(String(x?.value??'').trim(), 300)}));
  const actions=(Array.isArray(r?.actions)?r.actions:[]).slice(0, 8).map(x=>({type:IP_RULE_ACTIONS.includes(x?.type)?x.type:'label', value:clip(String(x?.value??'').trim(), 900)}))
    .filter(a=>['resolve','pending','human'].includes(a.type)||a.value);
  return {name:clip(String(r?.name||'Rule').trim(), 80)||'Rule', enabled:r?.enabled===false?0:1, event:r?.event==='new_conversation'?'new_conversation':'message',
    match:r?.match==='any'?'any':'all', conditions, actions, sort:Math.max(0, Math.min(999, Number(r?.sort)||0))};
}

// ── Routes: /inbox-pro/* ─────────────────────────────────────────────────────────────────────────
export async function ipHandleRoute(request, env, deps, url, ctx=null){
  const path=url.pathname, method=request.method;
  ipBind(env, deps);
  if(path==='/inbox-pro/wa/webhook'||path.startsWith('/inbox-pro/wa/webhook/')) return ipWebhook(request, env, deps, url, ctx, path.split('/')[4]||'');
  if(path.startsWith('/inbox-pro/media/')&&method==='GET'){ await ipEnsure(env); return ipServeMedia(env, deps, path.split('/')[3]||''); }
  if(path==='/inbox-pro/push/pending'&&method==='POST'){
    // The service worker asks what to show for a push it just got. The subscription endpoint is
    // the capability (unguessable, known only to that browser and the push service).
    await ipEnsure(env);
    const b=await request.json().catch(()=>({}));
    const sub=b?.endpoint?await env.DB.prepare('SELECT id FROM ip_push_subs WHERE endpoint=?').bind(String(b.endpoint)).first().catch(()=>null):null;
    if(!sub) return deps.json({items:[]});
    const {results}=await env.DB.prepare('SELECT * FROM ip_push_queue WHERE sub_id=? ORDER BY id LIMIT 5').bind(sub.id).all();
    if(results?.length) await env.DB.prepare(`DELETE FROM ip_push_queue WHERE id IN (${results.map(()=>'?').join(',')})`).bind(...results.map(r=>r.id)).run();
    return deps.json({items:(results||[]).map(r=>({title:r.title, body:r.body, lead_id:r.lead_id}))});
  }
  const payload=await deps.requireSession(request, env);
  if(!payload) return deps.json({error:'Invalid or expired session'}, 401);
  if(!await ipEnsure(env)) return deps.json({error:'Inbox Pro is unavailable right now'}, 503);
  const cid=Number(payload.cid);
  const c=await deps.getClientById(env, cid);
  if(!c) return deps.json({error:'Client not found'}, 404);
  const me=lc(payload.email||c.authentik_email);
  const isAdmin=!deps.access(c, me).staff;
  const body=method==='GET'?{}:await request.json().catch(()=>({}));
  const origin=env.INBOX_PRO_PUBLIC_URL||env.PUBLIC_WORKER_URL||url.origin;
  const adminOnly=()=>{ if(!isAdmin) throw httpErr('Only the account owner or an admin can change Inbox Pro settings', 403); };
  try{
    if(path==='/inbox-pro/me'&&method==='GET'){
      const st=await ipState(env, cid);
      const a=(await agentStates(env, cid)).get(me);
      const keys=st.enabled?await vapidKeys(env):null;
      return deps.json({enabled:st.enabled, is_admin:isAdmin, status:ipIsOnline(a)?'online':(a?.status==='busy'?'busy':'offline'),
        direct:st.enabled?{status:st.direct_status, phone:st.display_phone}:null, vapid_key:keys?.publicKey||'', push:st.config.notify.push});
    }
    if(path==='/inbox-pro/me/status'&&method==='POST'){
      const status=['online','busy','offline'].includes(body.status)?body.status:null;
      const cur=(await agentStates(env, cid)).get(me);
      const next=status||(cur?.status==='busy'?'busy':(cur?.status==='offline'&&body.heartbeat?'offline':'online'));
      await env.DB.prepare('INSERT INTO ip_agents (client_id, email, status, seen_at) VALUES (?1,?2,?3,?4) ON CONFLICT(client_id, email) DO UPDATE SET status=?3, seen_at=?4')
        .bind(cid, me, next, Date.now()).run();
      if(status&&status!==cur?.status) await audit(env, cid, me, 'agent.status', null, next);
      if(status&&deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'}).catch(()=>{});
      return deps.json({ok:true, status:next});
    }
    if(path==='/inbox-pro/agents'&&method==='GET'){
      const states=await agentStates(env, cid);
      const {results}=await env.DB.prepare(`SELECT assignee_email e, COUNT(*) n FROM conversations WHERE client_id=? AND assignee_email<>'' AND status='open' GROUP BY assignee_email`).bind(cid).all().catch(()=>({results:[]}));
      const loads=new Map((results||[]).map(r=>[lc(r.e), Number(r.n)]));
      return deps.json({agents:deps.agents(c).map(a=>{ const s=states.get(a.email); return {...a, status:ipIsOnline(s)?'online':(s?.status==='busy'?'busy':'offline'), seen_at:s?.seen_at||0, open:loads.get(a.email)||0}; }),
        teams:await teamsOf(env, cid)});
    }
    if(path==='/inbox-pro/push/subscribe'&&method==='POST'){
      const endpoint=String(body?.endpoint||'');
      if(!/^https:\/\//.test(endpoint)) throw httpErr('Invalid push subscription');
      await env.DB.prepare('INSERT INTO ip_push_subs (client_id, email, endpoint, created_at) VALUES (?1,?2,?3,?4) ON CONFLICT(endpoint) DO UPDATE SET client_id=?1, email=?2')
        .bind(cid, me, endpoint, nowIso()).run();
      return deps.json({ok:true});
    }
    if(path==='/inbox-pro/push/unsubscribe'&&method==='POST'){
      await env.DB.prepare('DELETE FROM ip_push_subs WHERE endpoint=? AND client_id=?').bind(String(body?.endpoint||''), cid).run();
      return deps.json({ok:true});
    }
    if(path==='/inbox-pro/mention'&&method==='POST'){
      // An @mention in an internal note (chats.html also relays it live over the socket).
      const to=lc(body?.to);
      const agents=deps.agents(c);
      if(!to||to===me||!agents.some(a=>a.email===to)) return deps.json({ok:true, sent:0});
      const name=agents.find(a=>a.email===me)?.name||me;
      const n=await notifyPeople(env, deps, c, [to], {title:`${clip(name, 40)} mentioned you`, body:'Open the chat to read the note', lead_id:Number(body.lead_id)||null});
      return deps.json({ok:true, sent:n});
    }
    if(path==='/inbox-pro/push/test'&&method==='POST'){
      const n=await notifyPeople(env, deps, c, [me], {title:'Inbox Pro alerts are on ✓', body:'You will get new chats and assignments here, even with Leadvyne closed.'});
      return deps.json({ok:true, sent:n});
    }
    if(path==='/inbox-pro/settings'&&method==='GET'){
      const st=await ipState(env, cid);
      const base=String((await kvGet(env, `hookbase:${cid}`))?.v||origin).replace(/\/+$/,'');
      const channels=(await ipChannels(env, deps, c)).map(ch=>channelOut(ch, base, isAdmin));
      const first=channels.find(x=>x.status==='manual')||channels.find(x=>x.hook_url)||{};
      return deps.json({enabled:st.enabled, config:st.config, channels,
        direct:{status:st.direct_status||'off', error:st.direct_error||'', phone:st.display_phone||'', hook_url:first.hook_url||'', verify_token:first.verify_token||'', updated_at:st.updated_at||''}, is_admin:isAdmin});
    }
    if(path==='/inbox-pro/settings'&&method==='PUT'){
      adminOnly();
      const st=await ipState(env, cid);
      const enabled=body.enabled===undefined?st.enabled:!!body.enabled;
      const config=ipSanitizeConfig(body.config===undefined?st.config:{...st.config, ...body.config});
      await saveSettings(env, cid, {enabled:enabled?1:0, config:JSON.stringify(config), updated_at:nowIso(), updated_by:me});
      await audit(env, cid, me, enabled!==st.enabled?(enabled?'inbox_pro.on':'inbox_pro.off'):'settings.save', null, '');
      // Per number: {channels:{"<inbox id>":true|false}} switches one WhatsApp number over or back.
      const known=new Map((await ipChannels(env, deps, c)).map(ch=>[ch.inbox_id, ch]));
      let changed=false;
      if(body.channels&&typeof body.channels==='object') for(const [inbox, on] of Object.entries(body.channels)){
        const ch=known.get(String(inbox));
        if(!ch||ch.want===!!on) continue;
        await saveChannel(env, cid, String(inbox), {want:!!on, name:clip(ch.name, 120), display_phone:ch.display_phone||'', updated_at:nowIso()});
        await audit(env, cid, me, on?'channel.on':'channel.off', null, chLabel(ch));
        changed=true;
      }
      const only=body.reconnect_inbox?String(body.reconnect_inbox):null;
      await ipSyncChannels(env, deps, c, origin, me, {reconnect:!!(body.reconnect||only), only});
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'}).catch(()=>{});
      // Switching on (or reconnecting) checks every piece right away and repairs what it can.
      const health=enabled&&(enabled!==st.enabled||body.reconnect||only||changed||config.wa_direct!==st.config.wa_direct)?await ipReadiness(env, deps, c, origin, {repair:true}).catch(()=>null):null;
      const now=await ipState(env, cid);
      const base=String((await kvGet(env, `hookbase:${cid}`))?.v||origin).replace(/\/+$/,'');
      const channels=(await ipChannels(env, deps, c)).map(ch=>channelOut(ch, base, true));
      const first=channels.find(x=>x.status==='manual')||channels.find(x=>x.hook_url)||{};
      return deps.json({ok:true, enabled:now.enabled, config:now.config, channels,
        direct:{status:now.direct_status, error:now.direct_error, phone:now.display_phone, hook_url:first.hook_url||'', verify_token:first.verify_token||''}, health});
    }
    if(path==='/inbox-pro/health'&&(method==='GET'||method==='POST')){
      // GET: last result (re-checked when older than 10 minutes). POST {repair}: check now.
      adminOnly();
      if(method==='GET'){
        const got=parse((await kvGet(env, `health:${cid}`))?.v, null);
        if(got&&Date.now()-Date.parse(got.at)<10*60*1000) return deps.json(got);
      }
      return deps.json(await ipReadiness(env, deps, c, origin, {repair:method==='POST'&&body?.repair!==false}));
    }
    if(path==='/inbox-pro/direct/recent'&&(method==='GET'||method==='POST')){
      // GET: the last direct messages, each marked in Chats or not. POST: also add the missing ones.
      adminOnly();
      return deps.json({ok:true, ...await ipDirectRecent(env, deps, c, {sync:method==='POST', phone:String((method==='POST'?body?.phone:url.searchParams.get('phone'))||'')})});
    }
    if(path==='/inbox-pro/direct/restore-lead'&&method==='POST'){
      // From a chat: re-add this customer's missing photos/files/messages from Leadvyne direct.
      // Any team member may run it — it only writes that customer's own messages into their lead.
      const phone=String(body?.phone||'').replace(/\D/g,'');
      if(phone.length<6) throw httpErr('This lead has no phone number', 400);
      const r=await ipDirectRecent(env, deps, c, {sync:true, phone, limit:1});
      return deps.json({ok:true, phone_found:r.phone_found!==false, stats:r.stats||null});
    }
    if(path==='/inbox-pro/direct/confirm'&&method==='POST'){
      // After setting the webhook by hand in Meta: mark the number as delivering to Leadvyne.
      adminOnly();
      const list=await ipChannels(env, deps, c);
      const targets=body?.inbox_id?list.filter(x=>x.inbox_id===String(body.inbox_id)):list.filter(x=>x.status==='manual'||x.status==='pending');
      for(const ch of targets){
        await saveChannel(env, cid, ch.inbox_id, {status:'on', error:'', updated_at:nowIso()});
        await audit(env, cid, me, 'direct.on', null, `${chLabel(ch)}: confirmed manually`);
      }
      await refreshSummary(env, cid);
      return deps.json({ok:true, confirmed:targets.length});
    }
    if(path==='/inbox-pro/teams'&&method==='GET') return deps.json({teams:await teamsOf(env, cid)});
    if(path==='/inbox-pro/teams'&&method==='POST'){
      adminOnly();
      const name=clip(String(body.name||'').trim(), 60);
      if(!name) throw httpErr('Team name is required');
      const valid=deps.agents(c).map(a=>a.email);
      const members=[...new Set((Array.isArray(body.members)?body.members:[]).map(lc))].filter(e=>valid.includes(e));
      if(Number(body.id)){
        await env.DB.prepare('UPDATE ip_teams SET name=?, members=? WHERE id=? AND client_id=?').bind(name, JSON.stringify(members), Number(body.id), cid).run();
        await audit(env, cid, me, 'team.update', null, name);
      }else{
        await env.DB.prepare('INSERT INTO ip_teams (client_id, name, members, created_at) VALUES (?,?,?,?)').bind(cid, name, JSON.stringify(members), nowIso()).run();
        await audit(env, cid, me, 'team.create', null, name);
      }
      return deps.json({ok:true, teams:await teamsOf(env, cid)});
    }
    if(path==='/inbox-pro/teams/delete'&&method==='POST'){
      adminOnly();
      await env.DB.prepare('DELETE FROM ip_teams WHERE id=? AND client_id=?').bind(Number(body.id), cid).run();
      await audit(env, cid, me, 'team.delete', null, String(body.id));
      return deps.json({ok:true, teams:await teamsOf(env, cid)});
    }
    if(path==='/inbox-pro/rules'&&method==='GET'){
      const {results}=await env.DB.prepare('SELECT * FROM ip_rules WHERE client_id=? ORDER BY sort, id').bind(cid).all();
      return deps.json({rules:(results||[]).map(r=>({...r, enabled:!!r.enabled, conditions:parse(r.conditions, []), actions:parse(r.actions, [])})), fields:IP_RULE_FIELDS, actions:IP_RULE_ACTIONS});
    }
    if(path==='/inbox-pro/rules'&&method==='POST'){
      adminOnly();
      const r=ipSanitizeRule(body);
      if(!r.actions.length) throw httpErr('Add at least one action');
      if(Number(body.id)) await env.DB.prepare('UPDATE ip_rules SET name=?, enabled=?, event=?, match=?, conditions=?, actions=?, sort=? WHERE id=? AND client_id=?')
        .bind(r.name, r.enabled, r.event, r.match, JSON.stringify(r.conditions), JSON.stringify(r.actions), r.sort, Number(body.id), cid).run();
      else await env.DB.prepare('INSERT INTO ip_rules (client_id, name, enabled, event, match, conditions, actions, sort, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(cid, r.name, r.enabled, r.event, r.match, JSON.stringify(r.conditions), JSON.stringify(r.actions), r.sort, nowIso()).run();
      await audit(env, cid, me, Number(body.id)?'rule.update':'rule.create', null, r.name);
      return deps.json({ok:true});
    }
    if(path==='/inbox-pro/rules/delete'&&method==='POST'){
      adminOnly();
      await env.DB.prepare('DELETE FROM ip_rules WHERE id=? AND client_id=?').bind(Number(body.id), cid).run();
      await audit(env, cid, me, 'rule.delete', null, String(body.id));
      return deps.json({ok:true});
    }
    if(path==='/inbox-pro/audit'&&method==='GET'){
      adminOnly();
      const before=Number(url.searchParams.get('before'))||0;
      const {results}=await env.DB.prepare(`SELECT * FROM ip_audit WHERE client_id=? ${before?'AND id<?':''} ORDER BY id DESC LIMIT 100`).bind(...(before?[cid, before]:[cid])).all();
      return deps.json({items:results||[]});
    }
    if(path==='/inbox-pro/reports'&&method==='GET'){
      const days=Math.max(1, Math.min(90, Number(url.searchParams.get('days'))||7));
      const to=url.searchParams.get('to')&&!isNaN(Date.parse(url.searchParams.get('to')))?new Date(url.searchParams.get('to')).toISOString():nowIso();
      const from=url.searchParams.get('from')&&!isNaN(Date.parse(url.searchParams.get('from')))?new Date(url.searchParams.get('from')).toISOString():new Date(Date.parse(to)-days*864e5).toISOString();
      const out=await report(env, deps, c, from, to);
      // Staff see the account totals and their own row only.
      if(!isAdmin) out.agents=out.agents.filter(a=>a.email===me);
      return deps.json(out);
    }
    return deps.json({error:'Not found'}, 404);
  }catch(e){
    return deps.json({error:e?.message||String(e)}, e?.status||500);
  }
}
