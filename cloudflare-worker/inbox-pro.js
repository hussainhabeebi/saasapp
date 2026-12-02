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
  `CREATE TABLE IF NOT EXISTS ip_convs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, phone TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    last_in_wamid TEXT NOT NULL DEFAULT '', last_in_at INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(client_id, phone))`,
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
];
const ready=new WeakMap();
export function ipEnsure(env){
  if(!env?.DB) return Promise.resolve(false);
  let p=ready.get(env.DB);
  if(!p){
    p=(async()=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); return true; })().catch(e=>{ ready.delete(env.DB); console.error('[inbox-pro] schema', e?.message||e); return false; });
    ready.set(env.DB, p);
  }
  return p;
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
  if(await ipEnsure(env)){
    const r=await env.DB.prepare('SELECT * FROM ip_settings WHERE client_id=?').bind(cid).first().catch(()=>null);
    if(r) v={...r, enabled:!!r.enabled, config:ipConfig(r.config)};
  }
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
const credCache=new Map();
export function ipCredsForget(cid){ credCache.delete(Number(cid)); }
async function creds(env, deps, c){
  const k=Number(c?.Id);
  const hit=credCache.get(k);
  if(hit&&Date.now()-hit.at<5*60*1000) return hit.v;
  const v=await deps.creds(env, c).catch(()=>null);
  if(v?.wa_phone_id&&v?.wa_token) credCache.set(k, {at:Date.now(), v});
  return v;
}
// Meta said the token is expired / revoked (code 190): re-read it from the account's WhatsApp
// channel (a reconnect in Chatwoot or Settings → Channels rotates it) instead of failing.
async function credsRefresh(env, deps, c){
  credCache.delete(Number(c?.Id));
  const v=await (deps.refreshCreds||deps.creds)(env, c).catch(()=>null);
  if(v?.wa_phone_id&&v?.wa_token) credCache.set(Number(c?.Id), {at:Date.now(), v});
  return v;
}
// A Graph call with one retry on a fresh token when Meta rejects the current one.
async function graphAuthed(env, deps, c, cr, path, opts){
  let res=await graphJson(typeof path==='function'?path(cr):path, cr.wa_token, opts);
  if(!res.ok&&res.code===190){
    const fresh=await credsRefresh(env, deps, c);
    if(fresh?.wa_token&&fresh.wa_token!==cr.wa_token){ cr=fresh; res=await graphJson(typeof path==='function'?path(cr):path, cr.wa_token, opts); }
  }
  return {res, cr};
}
const graphHeaders=t=>({Authorization:`Bearer ${t}`, 'Content-Type':'application/json'});
async function graphJson(path, token, {method='GET', body}={}){
  const r=await rawFetch()(`${GRAPH}/${path}`, {method, headers:graphHeaders(token), ...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const d=await r.json().catch(()=>({}));
  return {ok:r.ok&&!d?.error, status:r.status, data:d, error:d?.error?.error_user_msg||d?.error?.message||(r.ok?'':`HTTP ${r.status}`), code:d?.error?.code||0};
}

// ── Direct conversations and messages (the Leadvyne-side WhatsApp thread) ────────────────────────
export async function ipConvFor(env, cid, phone, name=''){
  phone=digits(phone);
  if(!phone) return null;
  await env.DB.prepare('INSERT OR IGNORE INTO ip_convs (client_id, phone, name, created_at) VALUES (?,?,?,?)').bind(Number(cid), phone, clip(name, 120), nowIso()).run();
  const r=await env.DB.prepare('SELECT * FROM ip_convs WHERE client_id=? AND phone=?').bind(Number(cid), phone).first();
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
export async function ipMediaUrl(env, base, cid, mediaId){
  const id=String(mediaId||'').replace(/[^A-Za-z0-9_-]/g,'');
  if(!id) return '';
  return `${String(base||'').replace(/\/+$/,'')}/inbox-pro/media/${Number(cid)}.${id}.${await hmac(env, `${Number(cid)}.${id}`)}`;
}
async function ipServeMedia(env, deps, token, {internal=false}={}){
  const [cid, id, sig]=String(token||'').split('.');
  if(!cid||!id||!sig||sig!==await hmac(env, `${Number(cid)}.${id}`)) return new Response('Not found', {status:404});
  const key=`inbox-pro/${Number(cid)}/${id}`;
  const bucket=mediaBucket(env);
  const headers=ct=>({'Content-Type':ct||'application/octet-stream', 'Cache-Control':'private, max-age=86400', ...(internal?{}:{'Access-Control-Allow-Origin':'*'})});
  if(bucket){
    const obj=await bucket.get(key).catch(()=>null);
    if(obj) return new Response(obj.body, {headers:headers(obj.httpMetadata?.contentType)});
  }
  const c=await deps.getClientById(env, Number(cid)).catch(()=>null);
  const cr=c?await creds(env, deps, c):null;
  if(!cr?.wa_token) return new Response('Not found', {status:404});
  const info=await graphJson(id, cr.wa_token);
  if(!info.ok||!info.data?.url) return new Response('Media expired', {status:410});
  const r=await rawFetch()(info.data.url, {headers:{Authorization:`Bearer ${cr.wa_token}`}});
  if(!r.ok) return new Response('Media unavailable', {status:502});
  const buf=await r.arrayBuffer();
  const ct=info.data.mime_type||r.headers.get('content-type')||'application/octet-stream';
  if(bucket) await bucket.put(key, buf, {httpMetadata:{contentType:ct}}).catch(()=>{});
  return new Response(buf, {headers:headers(ct)});
}
async function uploadMedia(cr, blob, filename, mime){
  const fd=new FormData();
  fd.append('messaging_product', 'whatsapp');
  fd.append('type', mime||blob.type||'application/octet-stream');
  fd.append('file', blob, filename||'file');
  const r=await rawFetch()(`${GRAPH}/${cr.wa_phone_id}/media`, {method:'POST', headers:{Authorization:`Bearer ${cr.wa_token}`}, body:fd});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d?.id) throw httpErr(d?.error?.message||`Media upload failed (HTTP ${r.status})`, r.status>=500?502:422);
  return String(d.id);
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
    inbox:{id:Number(c.chatwoot_inbox_id)||0},
    sender,
    conversation:{id:conv.conv_id, inbox_id:Number(c.chatwoot_inbox_id)||0, account_id:Number(c.chatwoot_account_id)||0, channel:'Channel::Whatsapp', status:'open',
      meta:{sender}, contact_inbox:{source_id:phone}, additional_attributes:ref?{referral:ref}:{}},
    attachments,
    leadvyne_direct:true,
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
    id:IP_MSG_BASE+Number(row.id), content:row.content||'', conversation_id:conv.conv_id, inbox_id:0,
    message_type:row.private?2:(row.dir==='in'?0:1), private:!!row.private, content_type:row.content_type||'text', content_attributes:attrs,
    status:row.status||'sent', source_id:row.wamid||null, created_at:Number(row.created_at)||0,
    sender:row.dir==='in'?{id:0, type:'contact', name:conv.name||'', phone_number:'+'+conv.phone}:{id:0, type:'user', name:'Leadvyne'},
    attachments:media&&(mediaUrl||media.url)?[{id:IP_MSG_BASE+Number(row.id), message_id:IP_MSG_BASE+Number(row.id), file_type:FILE_TYPE[media.type]||'file', data_url:mediaUrl||media.url, thumb_url:mediaUrl||media.url}]:[],
  };
}
async function rowMediaUrl(env, cid, row){
  const media=parse(row.media, null);
  if(!media?.id) return media?.url||'';
  return media.url||await ipMediaUrl(env, IP_ENV?.INBOX_PRO_PUBLIC_URL||IP_ENV?.PUBLIC_WORKER_URL||'https://leadvyne-api-proxy.leadvyne.workers.dev', cid, media.id);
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
    return jres({id:conv.conv_id, account_id:Number(c.chatwoot_account_id)||0, inbox_id:Number(c.chatwoot_inbox_id)||0, status:'open', channel:'Channel::Whatsapp',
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
    for(const r of rows) payload.push(cwMessageOut(r, conv, await rowMediaUrl(env, conv.client_id, r)));
    return jres({meta:{labels:[], contact:{id:0, name:conv.name, phone_number:'+'+conv.phone}}, payload});
  }
  if(sub==='/messages'&&method==='POST'){
    const body=await readCreateBody(init, req);
    return await ipSendFromChatwootBody(env, deps, c, conv, body);
  }
  if(sub==='/toggle_typing_status'&&method==='POST'){
    const body=await readCreateBody(init, req);
    if(String(body?.typing_status||'on')==='on'&&conv.last_in_wamid&&Date.now()-Number(conv.last_in_at)<5*60*1000){
      const cr=await creds(env, deps, c);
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
async function ipSendFromChatwootBody(env, deps, c, conv, body){
  const cid=Number(c.Id);
  if(body?.private){
    const id=await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'out', kind:'note', content:body.content||'', private:true, status:'sent'});
    if(deps.addNote) await deps.addNote(env, c, conv.conv_id, String(body.content||'')).catch(()=>{});
    return jres({id, content:body.content||'', private:true, message_type:1, created_at:Math.floor(Date.now()/1000), conversation_id:conv.conv_id});
  }
  let cr=await creds(env, deps, c);
  if(!cr?.wa_phone_id||!cr?.wa_token) return jres({error:'WhatsApp credentials are not set for this account (Settings → Channels).'}, 422);
  let replyTo='';
  const irt=body?.content_attributes?.in_reply_to;
  if(irt&&ipIsDirectMsgId(irt)){
    const r=await env.DB.prepare('SELECT wamid FROM ip_msgs WHERE id=? AND conv_id=?').bind(Number(irt)-IP_MSG_BASE, conv.conv_id).first().catch(()=>null);
    replyTo=r?.wamid||'';
  }
  const sends=[];
  const files=(body?.files||[]).filter(f=>f&&typeof f==='object'&&'arrayBuffer' in f);
  for(const [i, f] of files.entries()){
    const mime=f.type||'application/octet-stream';
    const mediaId=await uploadMedia(cr, f, f.name||'file', mime);
    const t=GRAPH_MEDIA_TYPE(mime);
    const caption=i===0&&t!=='audio'?String(body.content||'').trim():'';
    sends.push({payload:{type:t, [t]:{id:mediaId, ...(caption?{caption:clip(caption, 1024)}:{}), ...(t==='document'?{filename:clip(f.name||'file', 200)}:{})}},
      kind:t==='audio'?'audio':t, content:caption, media:{id:mediaId, type:t, mime, filename:f.name||''}});
  }
  if(!files.length||(files.length&&GRAPH_MEDIA_TYPE(files[0].type||'')==='audio'&&String(body.content||'').trim())){
    const p=ipChatwootToGraph(body, {replyToWamid:replyTo});
    if(p) sends.push({payload:p, kind:p.type==='template'?'template':p.type==='interactive'?'interactive':'text', content:String(body.content||body.template_params?.name||'')});
  }
  if(!sends.length) return jres({error:'Nothing to send'}, 422);
  let last=null;
  for(const s of sends){
    const sent=await graphAuthed(env, deps, c, cr, x=>`${x.wa_phone_id}/messages`, {method:'POST', body:{messaging_product:'whatsapp', recipient_type:'individual', to:conv.phone, ...s.payload}});
    const res=sent.res; cr=sent.cr;
    if(!res.ok){
      const outside=res.code===131047||/24 hour|re-engagement/i.test(res.error);
      const msg=outside?'The 24-hour reply window has closed — send an approved template instead.':`WhatsApp refused the message: ${res.error}`;
      await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'out', kind:s.kind, content:s.content, media:s.media, status:'failed', error:res.error, content_type:body.content_type, attrs:body.content_attributes});
      return jres({error:msg, message:msg}, res.status>=500?502:422);
    }
    const wamid=String(res.data?.messages?.[0]?.id||'');
    const id=await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'out', wamid, kind:s.kind, content:s.content, media:s.media, status:'sent',
      content_type:body.content_type||'text', attrs:body.content_attributes||null});
    if(id){
      await env.DB.prepare('INSERT OR IGNORE INTO ip_echo_queue (msg_id, client_id, due_at) VALUES (?,?,?)').bind(id, cid, Date.now()+10*1000).run().catch(()=>{});
      last={id, wamid, content:s.content, media:s.media};
    }
  }
  const mediaUrl=last?.media?.id?await ipMediaUrl(env, IP_ENV?.INBOX_PRO_PUBLIC_URL||IP_ENV?.PUBLIC_WORKER_URL||'https://leadvyne-api-proxy.leadvyne.workers.dev', cid, last.media.id):'';
  return jres({id:last?.id||0, content:last?.content||'', message_type:1, private:false, status:'sent', source_id:last?.wamid||'', conversation_id:conv.conv_id,
    created_at:Math.floor(Date.now()/1000), content_type:body.content_type||'text', content_attributes:body.content_attributes||{},
    attachments:mediaUrl?[{file_type:FILE_TYPE[last.media.type]||'file', data_url:mediaUrl}]:[]});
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
      const mediaUrl=await rowMediaUrl(env, row.client_id, row);
      const out=cwMessageOut(row, conv, mediaUrl);
      const sender={id:0, name:conv.name||'', phone_number:'+'+conv.phone, identifier:conv.phone};
      await deps.deliverEcho(env, c, {...out, event:'message_created', message_type:'outgoing', private:false,
        account:{id:Number(c.chatwoot_account_id)||0}, sender:{id:0, type:'user', name:'Leadvyne'},
        conversation:{id:conv.conv_id, inbox_id:Number(c.chatwoot_inbox_id)||0, account_id:Number(c.chatwoot_account_id)||0, meta:{sender}, contact_inbox:{source_id:conv.phone}},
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
async function clientForPhoneId(env, deps, pid){
  const r=await env.DB.prepare('SELECT client_id FROM ip_settings WHERE wa_phone_id=? LIMIT 1').bind(String(pid)).first().catch(()=>null);
  if(r?.client_id) return deps.getClientById(env, r.client_id);
  return deps.clientForPhoneNumberId?await deps.clientForPhoneNumberId(env, String(pid)).catch(()=>null):null;
}
async function ipWebhook(request, env, deps, url, ctx, key){
  await ipEnsure(env);
  if(request.method==='GET'){
    const token=url.searchParams.get('hub.verify_token')||'';
    const row=key?await env.DB.prepare('SELECT verify_token FROM ip_settings WHERE hook_key=?').bind(key).first().catch(()=>null):null;
    const ok=url.searchParams.get('hub.mode')==='subscribe'&&token&&((row?.verify_token&&token===row.verify_token)||(env.INBOX_PRO_VERIFY_TOKEN&&token===env.INBOX_PRO_VERIFY_TOKEN));
    return ok?new Response(url.searchParams.get('hub.challenge')||''):jres({error:'Forbidden'}, 403);
  }
  if(request.method!=='POST') return jres({error:'Method not allowed'}, 405);
  const raw=await request.text();
  const sigHeader=request.headers.get('x-hub-signature-256')||'';
  let signed=false;
  for(const secret of ipAppSecrets(env)) if(await deps.verifySig(secret, raw, sigHeader)){ signed=true; break; }
  let body; try{ body=JSON.parse(raw); }catch(e){ return jres({error:signed?'Invalid JSON':'Invalid signature'}, signed?400:403); }
  if(!signed){
    // Meta signs with the secret of the app that owns the WhatsApp token — often the app Chatwoot
    // was connected with, not Leadvyne's. The private key in this account's callback URL then
    // proves the delivery, and only for that account's own number.
    const row=key&&key.length>=16?await env.DB.prepare('SELECT client_id, wa_phone_id FROM ip_settings WHERE hook_key=?').bind(key).first().catch(()=>null):null;
    const pids=ipPayloadPhoneIds(body);
    if(!row?.wa_phone_id||!pids.length||pids.some(p=>p!==String(row.wa_phone_id))) return jres({error:'Invalid signature'}, 403);
  }
  body.__ip_signed=signed;
  const origin=env.INBOX_PRO_PUBLIC_URL||env.PUBLIC_WORKER_URL||url.origin;
  const work=ipProcessWebhook(env, deps, body, raw, request.headers.get('x-hub-signature-256')||'', origin, ctx)
    .catch(e=>console.error('[inbox-pro] webhook', e?.message||e));
  // Meta retries anything that doesn't answer 200 quickly — acknowledge first, work in background.
  if(ctx?.waitUntil){ ctx.waitUntil(work); return jres({ok:true}); }
  await work; return jres({ok:true});
}
export async function ipProcessWebhook(env, deps, body, raw, sig, origin, ctx){
  if(body?.object!=='whatsapp_business_account') return;
  for(const entry of body.entry||[]){
    for(const change of entry.changes||[]){
      const v=change.value||{};
      const pid=String(v.metadata?.phone_number_id||'');
      if(!pid) continue;
      const c=await clientForPhoneId(env, deps, pid);
      if(change.field==='smb_message_echoes'){ if(deps.echoes) await deps.echoes(env, {object:body.object, entry:[{...entry, changes:[change]}]}).catch(()=>{}); continue; }
      if(change.field!=='messages') continue;
      const st=c?await ipState(env, c.Id):null;
      // Not (or no longer) a Leadvyne-direct number — e.g. reverted while Meta still points here:
      // hand the delivery to the client's Chatwoot WhatsApp inbox unchanged so nothing is lost.
      if(!c||!st?.enabled||!st.config.wa_direct||st.direct_status==='off'){
        if(c?.chatwoot_base) await forwardToChatwoot(c, v, raw, sig).catch(e=>console.error('[inbox-pro] forward', e?.message||e));
        continue;
      }
      await kvSet(env, `hook:${c.Id}`, JSON.stringify({at:Date.now(), signed:body.__ip_signed!==false})).catch(()=>{});
      // Meta is delivering here, so a number set up by hand (or still "pending") is connected.
      if(st.direct_status!=='on'){ await saveSettings(env, c.Id, {direct_status:'on', direct_error:'', updated_at:nowIso()}); await audit(env, c.Id, 'meta', 'direct.on', null, 'First delivery received'); }
      if(v.statuses?.length){
        await ipStatuses(env, deps, c, v.statuses);
        if(deps.followupStatus) await deps.followupStatus(env, {object:body.object, entry:[{...entry, changes:[change]}]}).catch(()=>{});
      }
      for(const m of v.messages||[]) await ipInbound(env, deps, c, m, v.contacts||[], origin, ctx).catch(e=>console.error('[inbox-pro] inbound', e?.message||e));
    }
  }
  // A reply sent by the bot during this turn shows up for the engine's agent-reply tracking.
  if(ctx?.waitUntil) ctx.waitUntil(new Promise(r=>setTimeout(r, 15000)).then(()=>ipDrainEchoes(env, deps, {ctx})).catch(()=>{}));
}
async function forwardToChatwoot(c, value, raw, sig){
  const display=digits(value?.metadata?.display_phone_number);
  if(!display) return;
  await rawFetch()(`${String(c.chatwoot_base).replace(/\/+$/,'')}/webhooks/whatsapp/+${display}`, {method:'POST',
    headers:{'Content-Type':'application/json', ...(sig?{'X-Hub-Signature-256':sig}:{})}, body:raw});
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
    const row=await env.DB.prepare('SELECT id, conv_id, content, status FROM ip_msgs WHERE wamid=?').bind(wamid).first().catch(()=>null);
    if(!row) continue;
    const next=ipNextStatus(row.status, status);
    if(!next) continue;
    const err=status==='failed'?clip(s.errors?.[0]?.error_data?.details||s.errors?.[0]?.title||'', 300):'';
    await env.DB.prepare(`UPDATE ip_msgs SET status=?, error=CASE WHEN ?<>'' THEN ? ELSE error END WHERE id=?`).bind(next, err, err, row.id).run().catch(()=>{});
    if(deps.status) await deps.status(env, c.Id, {cwId:IP_MSG_BASE+Number(row.id), convId:row.conv_id, content:row.content, status}).catch(()=>{});
  }
}
async function ipInbound(env, deps, c, m, contacts, origin, ctx){
  const cid=Number(c.Id);
  const phone=digits(m.from);
  if(!phone||!m.id) return;
  if(m.type==='reaction'||m.type==='unsupported'||m.type==='system'||m.type==='request_welcome') return;
  const contactName=String((contacts||[]).find(x=>digits(x.wa_id)===phone)?.profile?.name||'');
  const conv=await ipConvFor(env, cid, phone, contactName);
  if(!conv) return;
  const mediaObj=m[m.type]&&m[m.type].id?m[m.type]:null;
  const media=mediaObj?{id:String(mediaObj.id), type:m.type==='sticker'?'image':m.type, mime:mediaObj.mime_type||'', filename:mediaObj.filename||''}:null;
  const text=ipMetaMessageText(m);
  const at=(Number(m.timestamp)||Math.floor(Date.now()/1000))*1000;
  const msgId=await msgInsert(env, {client_id:cid, conv_id:conv.conv_id, dir:'in', wamid:m.id, kind:media?media.type:m.type, content:text, media, status:'', at});
  if(!msgId) return; // Meta redelivered a message we already have
  await env.DB.prepare('UPDATE ip_convs SET last_in_wamid=?, last_in_at=? WHERE id=?').bind(m.id, Date.now(), conv.id).run().catch(()=>{});
  const mediaUrl=media?await ipMediaUrl(env, origin, cid, media.id):'';
  const body=ipMetaToChatwootBody({c, conv, msg:m, msgId, contactName, mediaUrl, mediaMime:media?.mime||''});
  if(!body.content&&!body.attachments.length) return;
  await deps.deliverInbound(env, c, body, ctx);
}

// ── Switching Direct WhatsApp on / off for a number ──────────────────────────────────────────────
function randomToken(n=24){ const a=new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
async function saveSettings(env, cid, fields){
  const cols=Object.keys(fields);
  await env.DB.prepare(`INSERT INTO ip_settings (client_id, ${cols.join(', ')}) VALUES (?, ${cols.map(()=>'?').join(', ')})
    ON CONFLICT(client_id) DO UPDATE SET ${cols.map(k=>`${k}=excluded.${k}`).join(', ')}`).bind(Number(cid), ...cols.map(k=>fields[k])).run();
  ipStateForget(cid);
}
export async function ipDirectConnect(env, deps, c, origin, actor=''){
  const cid=Number(c.Id);
  const st=await ipState(env, cid);
  // Everything the direct route depends on, fetched / created now so the first message works.
  const block=await ipDirectPrereqs(env, deps, c);
  if(block){
    await saveSettings(env, cid, {direct_status:'error', direct_error:block, updated_at:nowIso()});
    await audit(env, cid, actor, 'direct.connect_failed', null, block);
    return {status:'error', error:block};
  }
  credCache.delete(cid);
  let cr=await creds(env, deps, c);
  if(!cr?.wa_phone_id||!cr?.wa_token){
    await saveSettings(env, cid, {direct_status:'error', direct_error:'WhatsApp phone number id / token not found for this account. Connect WhatsApp in Settings → Channels first.', updated_at:nowIso()});
    return {status:'error'};
  }
  const hookKey=st.hook_key||randomToken(18), verify=st.verify_token||randomToken(24);
  const hookUrl=`${String(origin).replace(/\/+$/,'')}/inbox-pro/wa/webhook/${hookKey}`;
  // Saved before calling Meta: Meta checks the URL (GET + verify token) while we wait.
  await saveSettings(env, cid, {hook_key:hookKey, verify_token:verify, wa_phone_id:String(cr.wa_phone_id), display_phone:String(cr.display_phone||''), direct_status:'pending', direct_error:'', updated_at:nowIso()});
  await kvSet(env, `hookbase:${cid}`, String(origin).replace(/\/+$/,'')).catch(()=>{});
  const probe=await graphAuthed(env, deps, c, cr, x=>`${x.wa_phone_id}?fields=display_phone_number,webhook_configuration`);
  const info=probe.res; cr=probe.cr;
  if(!info.ok){
    const why=info.code===190?'The WhatsApp access token has expired or was revoked. Reconnect WhatsApp (Settings → Channels or Chatwoot), then press Reconnect.':`Meta refused access to the number: ${info.error}`;
    await saveSettings(env, cid, {direct_status:'error', direct_error:why, updated_at:nowIso()});
    await audit(env, cid, actor, 'direct.connect_failed', null, why);
    return {status:'error', error:why};
  }
  const prevRaw=String(info.data?.webhook_configuration?.phone_number||'');
  const prev=prevRaw.includes('/inbox-pro/wa/webhook/')?st.prev_override||'':prevRaw;
  if(cr.waba_id) await graphJson(`${cr.waba_id}/subscribed_apps`, cr.wa_token, {method:'POST', body:{}}).catch(()=>{});
  const set=await graphJson(cr.wa_phone_id, cr.wa_token, {method:'POST', body:{webhook_configuration:{override_callback_uri:hookUrl, verify_token:verify}}});
  if(!set.ok){
    await saveSettings(env, cid, {direct_status:'manual', direct_error:`Meta did not accept the webhook change automatically: ${set.error}. Set it by hand (see below) or try again.`,
      display_phone:String(info.data?.display_phone_number||cr.display_phone||''), updated_at:nowIso()});
    await audit(env, cid, actor, 'direct.connect_failed', null, set.error);
    return {status:'manual', hook_url:hookUrl, verify_token:verify, error:set.error};
  }
  await saveSettings(env, cid, {direct_status:'on', direct_error:'', prev_override:prev, display_phone:String(info.data?.display_phone_number||cr.display_phone||''), updated_at:nowIso()});
  await audit(env, cid, actor, 'direct.on', null, `WhatsApp ${info.data?.display_phone_number||cr.wa_phone_id} now delivers straight to Leadvyne`);
  return {status:'on', hook_url:hookUrl};
}
export async function ipDirectDisconnect(env, deps, c, actor=''){
  const cid=Number(c.Id);
  const st=await ipState(env, cid);
  const cr=await deps.creds(env, c).catch(()=>null);
  let error='';
  if(cr?.wa_phone_id&&cr?.wa_token&&st.direct_status!=='off'){
    const {res}=await graphAuthed(env, deps, c, cr, x=>x.wa_phone_id, {method:'POST', body:{webhook_configuration:{override_callback_uri:st.prev_override||''}}});
    if(!res.ok) error=res.error;
  }
  // Even when Meta keeps calling Leadvyne, the webhook forwards every delivery to Chatwoot once
  // direct mode is off, so the old path works either way.
  await saveSettings(env, cid, {direct_status:'off', direct_error:error?`Meta still points at Leadvyne (${error}); messages are being forwarded to Chatwoot.`:'', updated_at:nowIso()});
  await audit(env, cid, actor, 'direct.off', null, error||'Restored the previous WhatsApp webhook (Chatwoot)');
  return {status:'off', error};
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
function ipDefaultBase(env){ return String(env?.INBOX_PRO_PUBLIC_URL||env?.PUBLIC_WORKER_URL||'https://leadvyne-api-proxy.leadvyne.workers.dev').replace(/\/+$/,''); }
const ago=ms=>{ const s=Math.round((Date.now()-ms)/1000); return s<90?'just now':s<5400?`${Math.round(s/60)} min ago`:s<172800?`${Math.round(s/3600)} h ago`:`${Math.round(s/86400)} days ago`; };
// Checks (and with repair:true fixes) every piece in turn. Levels: ok / warn / error.
export async function ipReadiness(env, deps, c, origin, {repair=false}={}){
  await ipEnsure(env);
  const cid=Number(c.Id);
  const st=await ipState(env, cid);
  const wantDirect=!!(st.enabled&&st.config.wa_direct);
  const checks=[];
  const add=(key, label, level, detail, fix='')=>checks.push({key, label, level, detail, fix});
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

  // WhatsApp number, token, app, webhook
  credCache.delete(cid);
  let cr=await creds(env, deps, c);
  let info=null;
  if(!cr?.wa_phone_id||!cr?.wa_token){
    const fresh=await credsRefresh(env, deps, c);
    if(fresh?.wa_phone_id&&fresh?.wa_token) cr=fresh;
  }
  if(!cr?.wa_phone_id||!cr?.wa_token){
    add('wa_creds', 'WhatsApp number and token', 'error', 'Not found for this account — Leadvyne reads them from your WhatsApp channel', 'Connect WhatsApp in Settings → Channels (or in Chatwoot), then press Re-check.');
  }else{
    const probe=await graphAuthed(env, deps, c, cr, x=>`${x.wa_phone_id}?fields=display_phone_number,verified_name,quality_rating,webhook_configuration`);
    info=probe.res; cr=probe.cr;
    if(!info.ok){
      add('wa_creds', 'WhatsApp number and token', 'error', info.code===190?'The access token has expired or was revoked':`Meta refused access: ${info.error}`, 'Reconnect WhatsApp in Settings → Channels (or update the token in Chatwoot), then press Re-check.');
    }else{
      const d=info.data||{};
      add('wa_creds', 'WhatsApp number and token', 'ok', [d.display_phone_number, d.verified_name, d.quality_rating&&`quality ${String(d.quality_rating).toLowerCase()}`].filter(Boolean).join(' · ')||'Valid');
      if(!st.display_phone&&d.display_phone_number&&st.hook_key) await saveSettings(env, cid, {display_phone:String(d.display_phone_number)}).catch(()=>{});
      // Which Meta app the token belongs to and when it expires.
      if(env.META_APP_ID&&secrets.length){
        const dbg=await graphJson(`debug_token?input_token=${encodeURIComponent(cr.wa_token)}`, `${env.META_APP_ID}|${env.META_APP_SECRET||secrets[0]}`);
        const t=dbg.data?.data;
        if(t){
          const exp=Number(t.expires_at||0)*1000;
          const days=exp?Math.floor((exp-Date.now())/864e5):null;
          add('token_life', 'Token lifetime', days==null?'ok':days<7?(days<1?'error':'warn'):'ok', days==null?'Does not expire (system user token)':`Expires in ${days} day${days===1?'':'s'}`, days!=null&&days<7?'Replace it with a permanent system-user token in Settings → Channels.':'');
          if(String(t.app_id||'')&&String(t.app_id)!==String(env.META_APP_ID)) add('token_app', 'Meta app', 'ok', 'The number is connected through another Meta app (e.g. the one Chatwoot uses); deliveries are verified with this account\'s private webhook link');
        }
      }
      // The WhatsApp Business Account must have the app subscribed, or Meta delivers nothing.
      if(cr.waba_id){
        const subs=await graphJson(`${cr.waba_id}/subscribed_apps`, cr.wa_token);
        let n=subs.ok?(subs.data?.data||[]).length:-1;
        if(n===0&&repair){ const r=await graphJson(`${cr.waba_id}/subscribed_apps`, cr.wa_token, {method:'POST', body:{}}); if(r.ok) n=1; }
        add('waba', 'Business account subscription', n>0?'ok':n===0?(wantDirect?'error':'warn'):'warn', n>0?'Meta sends this business account\'s events to the app':n===0?'No app is subscribed to the business account':`Could not check: ${subs.error}`, n===0?'Press Re-check & repair.':'');
      }else add('waba', 'Business account subscription', 'warn', 'Business account id not found, so the subscription could not be checked');

      // Where Meta sends this number's messages right now.
      const now=String(d.webhook_configuration?.phone_number||'');
      const ours=!!st.hook_key&&now.endsWith(HOOK_PATH+st.hook_key);
      if(wantDirect&&st.direct_status!=='off'){
        if(ours) add('webhook', 'Webhook', 'ok', 'Meta sends this number\'s messages straight to Leadvyne');
        else{
          let fixed=false;
          if(repair&&st.hook_key&&st.verify_token){
            const r=await graphJson(cr.wa_phone_id, cr.wa_token, {method:'POST', body:{webhook_configuration:{override_callback_uri:`${base}${HOOK_PATH}${st.hook_key}`, verify_token:st.verify_token}}});
            fixed=r.ok;
            if(fixed){
              if(now&&!now.includes(HOOK_PATH)) await saveSettings(env, cid, {prev_override:now});
              if(st.direct_status!=='on'&&st.direct_status!=='manual') await saveSettings(env, cid, {direct_status:'pending', direct_error:'', updated_at:nowIso()});
              await audit(env, cid, 'health', 'direct.repaired', null, `Webhook pointed back to Leadvyne (was ${now||'the app default'})`);
            }
          }
          add('webhook', 'Webhook', fixed?'ok':(st.direct_status==='manual'?'warn':'error'), fixed?'Was pointing elsewhere — pointed back to Leadvyne':`Meta sends this number's messages to ${now?new URL(now).host:'the app\'s default webhook'}`, fixed?'':'Press Re-check & repair, or set the callback URL by hand (Overview).');
        }
      }else add('webhook', 'Webhook', 'ok', ours?'Still pointing at Leadvyne — every delivery is passed on to Chatwoot':`Through Chatwoot (classic route)`);
    }
  }

  // Deliveries actually arriving
  if(wantDirect){
    const last=parse((await kvGet(env, `hook:${cid}`))?.v, null);
    add('deliveries', 'Messages arriving', last?.at?'ok':'warn', last?.at?`Last delivery from Meta ${ago(last.at)}${last.signed===false?' (verified by private link)':''}`:'No message received through Leadvyne yet', last?.at?'':'Send a WhatsApp message to the number to test.');
  }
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
  const {results}=await env.DB.prepare(`SELECT s.client_id, k.v hv, k.at hat FROM ip_settings s LEFT JOIN ip_kv k ON k.k='health:'||s.client_id
    WHERE s.enabled=1 AND s.direct_status<>'off' ORDER BY COALESCE(k.at,0) LIMIT 3`).all().catch(()=>({results:[]}));
  for(const r of results||[]){
    if(r.hat&&Date.now()-Number(r.hat)<60*60*1000) continue;
    const c=await deps.getClientById(env, r.client_id).catch(()=>null);
    if(!c) continue;
    const prev=parse(r.hv, null);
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

// ── Hooks called by worker.js / chats-v2.js ──────────────────────────────────────────────────────
// After every message write (chatsV2AfterInsert). Fast no-op unless Inbox Pro is on.
export async function ipAfterMessage(env, deps, cid, leadId, msg, {seed=false}={}){
  if(seed||msg?.role!=='user') return;
  const st=await ipState(env, cid);
  if(!st.enabled) return;
  const work=(async()=>{
    const row=await env.DB.prepare('SELECT * FROM conversations WHERE lead_id=?').bind(Number(leadId)).first();
    if(!row) return;
    const c=await deps.getClientById(env, cid);
    if(!c) return;
    const n=await env.DB.prepare(`SELECT COUNT(*) n FROM lead_messages WHERE lead_id=? AND role='user'`).bind(Number(leadId)).first().catch(()=>({n:2}));
    const isNew=Number(n?.n)<=1;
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
      return deps.json({enabled:st.enabled, config:st.config, direct:{status:st.direct_status||'off', error:st.direct_error||'', phone:st.display_phone||'',
        hook_url:st.hook_key?`${origin}/inbox-pro/wa/webhook/${st.hook_key}`:'', verify_token:isAdmin?(st.verify_token||''):'', updated_at:st.updated_at||''}, is_admin:isAdmin});
    }
    if(path==='/inbox-pro/settings'&&method==='PUT'){
      adminOnly();
      const st=await ipState(env, cid);
      const enabled=body.enabled===undefined?st.enabled:!!body.enabled;
      const config=ipSanitizeConfig(body.config===undefined?st.config:{...st.config, ...body.config});
      await saveSettings(env, cid, {enabled:enabled?1:0, config:JSON.stringify(config), updated_at:nowIso(), updated_by:me});
      await audit(env, cid, me, enabled!==st.enabled?(enabled?'inbox_pro.on':'inbox_pro.off'):'settings.save', null, '');
      let direct={status:(await ipState(env, cid)).direct_status};
      const wantDirect=enabled&&config.wa_direct;
      const hasDirect=['on','pending','manual'].includes(st.direct_status);
      if(wantDirect&&(!hasDirect||body.reconnect)) direct=await ipDirectConnect(env, deps, c, origin, me);
      else if(!wantDirect&&st.direct_status&&st.direct_status!=='off') direct=await ipDirectDisconnect(env, deps, c, me);
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'}).catch(()=>{});
      // Switching on (or reconnecting) checks every piece right away and repairs what it can.
      const health=enabled&&(enabled!==st.enabled||body.reconnect||config.wa_direct!==st.config.wa_direct)?await ipReadiness(env, deps, c, origin, {repair:true}).catch(()=>null):null;
      const now=await ipState(env, cid);
      return deps.json({ok:true, enabled:now.enabled, config:now.config, direct:{...direct, status:now.direct_status, error:now.direct_error, phone:now.display_phone}, health});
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
    if(path==='/inbox-pro/direct/confirm'&&method==='POST'){
      // After setting the webhook by hand in Meta: mark the number as delivering to Leadvyne.
      adminOnly();
      await saveSettings(env, cid, {direct_status:'on', direct_error:'', updated_at:nowIso()});
      await audit(env, cid, me, 'direct.on', null, 'Confirmed manually');
      return deps.json({ok:true});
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
