// Staging safety guard (used only by worker-staging-entry.js → wrangler.staging.toml).
// Production never loads this file.
//
// The staging Worker runs the same code as production, so two things must never happen there:
//   1. Reading or writing production data. NocoDB is the same server for both, and the code
//      names production table ids directly (CLIENTS_TABLE, the leads table…). Every request to
//      NocoDB has its production ids swapped for the staging copy's ids
//      (STAGING_NOCODB_TABLE_MAP: {"<prod id>":"<staging id>", …}, built by
//      tools/staging-nocodb-map.mjs). The staging Worker's NOCODB_TOKEN should also belong to a
//      NocoDB user that can open only the staging base (docs/STAGING.md), so an id that is
//      missing from the map is refused by NocoDB itself.
//   2. Changing the shared Authentik: its admin API (/api/…, which creates and deletes real
//      people's logins for team management) is refused. Signing in (/application/o/…) works.
//   3. Messaging real people. Requests to WhatsApp / Meta, the shared Chatwoot, and email
//      senders are refused (STAGING_BLOCK_HOSTS adds more; STAGING_ALLOW_HOSTS lets one through
//      on purpose, e.g. a test WhatsApp number's API).
//
// Fails closed: until the staging settings have been read (STAGING === 'true' and a valid map),
// NocoDB and the blocked hosts are refused, and the Worker answers 503.

export const STAGING_DEFAULT_BLOCK_HOSTS=[
  'graph.facebook.com',          // WhatsApp Cloud API, Instagram, Messenger, lead forms
  'graph.instagram.com',
  'api.resend.com',              // email
  'api.twilio.com',
  'app.aiingo.com',              // the shared Chatwoot (CHATWOOT_INSTANCE_BASE)
];

const ID_RE=/^[a-z0-9]{8,40}$/i;
// NocoDB's own API paths (data and meta), whatever server it is on.
const STAGING_NOCODB_PATH=/\/api\/v[12]\/(?:tables|meta|db)\//;

// The settings from the staging Worker's env: {ok, error, map, nocodbOrigin, block:Set, allow:Set}.
export function stagingConfig(env){
  const out={ok:false, error:'', map:{}, nocodbOrigin:'', authOrigin:'', block:new Set(STAGING_DEFAULT_BLOCK_HOSTS), allow:new Set()};
  try{ out.authOrigin=new URL(env?.AUTHENTIK_BASE||'').origin; }catch(e){}
  const list=v=>String(v||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
  list(env?.STAGING_BLOCK_HOSTS).forEach(h=>out.block.add(h));
  list(env?.STAGING_ALLOW_HOSTS).forEach(h=>{ out.allow.add(h); out.block.delete(h); });
  // The Chatwoot this deployment is set to (if it isn't the default above) is blocked too.
  try{ const h=new URL(env?.CHATWOOT_INSTANCE_BASE||'').hostname.toLowerCase(); if(h&&!out.allow.has(h)) out.block.add(h); }catch(e){}
  if(String(env?.STAGING||'')!=='true'){ out.error='STAGING is not "true" for this Worker'; return out; }
  try{ out.nocodbOrigin=new URL(env?.NOCODB_BASE||'').origin; }catch(e){ out.error='NOCODB_BASE is not set'; return out; }
  let map;
  try{ map=JSON.parse(env?.STAGING_NOCODB_TABLE_MAP||''); }catch(e){ out.error='STAGING_NOCODB_TABLE_MAP is missing or not JSON'; return out; }
  if(!map||typeof map!=='object'||Array.isArray(map)){ out.error='STAGING_NOCODB_TABLE_MAP must be a JSON object'; return out; }
  const entries=Object.entries(map);
  if(!entries.length){ out.error='STAGING_NOCODB_TABLE_MAP is empty'; return out; }
  for(const [k,v] of entries){
    if(!ID_RE.test(k)||!ID_RE.test(String(v))){ out.error=`STAGING_NOCODB_TABLE_MAP has a bad entry: ${k}`; return out; }
    if(k===v){ out.error=`STAGING_NOCODB_TABLE_MAP maps ${k} to itself (that is production)`; return out; }
  }
  // A staging id must never also be a production id (that table would be shared).
  const prod=new Set(entries.map(([k])=>k));
  const clash=entries.find(([,v])=>prod.has(v));
  if(clash){ out.error=`STAGING_NOCODB_TABLE_MAP sends ${clash[0]} to ${clash[1]}, which is itself a production id`; return out; }
  out.map=map; out.ok=true;
  return out;
}

// A NocoDB URL with every production id in its path or query swapped for the staging one.
// Ids are matched as whole path segments / query values, never inside other words.
export function stagingRewriteNocodbUrl(url, map){
  const u=new URL(url);
  u.pathname=u.pathname.split('/').map(seg=>Object.hasOwn(map,seg)?map[seg]:seg).join('/');
  // where=(…), fk ids in query values: swap whole id tokens only.
  const keys=Object.keys(map);
  if(keys.length&&u.search){
    const re=new RegExp(`(^|[^a-z0-9])(${keys.map(k=>k.replace(/[^a-z0-9]/gi,'')).join('|')})(?![a-z0-9])`,'gi');
    const params=new URLSearchParams(u.search);
    const next=new URLSearchParams();
    for(const [k,v] of params) next.append(k, v.replace(re,(m,pre,id)=>pre+(map[id]??map[id.toLowerCase()]??id)));
    u.search=next.toString();
  }
  return u.toString();
}

// What to do with one outgoing request: {action:'pass'|'rewrite'|'block', url, reason}.
export function stagingDecide(url, cfg){
  let u; try{ u=new URL(url); }catch(e){ return {action:'pass', url}; }
  const host=u.hostname.toLowerCase();
  // The shared Authentik's admin API: never from staging (sign-in lives under /application/o/).
  if(cfg?.authOrigin&&u.origin===cfg.authOrigin&&/^\/api\//.test(u.pathname)) return {action:'block', url, reason:'the shared Authentik admin API is blocked on staging'};
  if(cfg?.allow?.has(host)) return {action:'pass', url};
  const blocked=[...(cfg?.block||STAGING_DEFAULT_BLOCK_HOSTS)].some(h=>host===h||host.endsWith('.'+h));
  if(blocked) return {action:'block', url, reason:`${host} is blocked on staging (no messages to real people)`};
  if(!cfg?.ok){
    // Not configured yet: anything that could be production NocoDB is refused.
    if(cfg?.nocodbOrigin&&u.origin===cfg.nocodbOrigin) return {action:'block', url, reason:'staging is not configured: '+(cfg.error||'no table map')};
    return {action:'pass', url};
  }
  if(u.origin===cfg.nocodbOrigin){
    const next=stagingRewriteNocodbUrl(url, cfg.map);
    return next===u.toString()?{action:'pass', url}:{action:'rewrite', url:next};
  }
  return {action:'pass', url};
}

// Wraps a fetch function. getCfg() returns the current config (null until a request has carried
// the env). A NocoDB request before that is refused: fail closed. internal(url) → true for an
// address the wrapped fetch answers itself without the network (Inbox Pro's own conversations
// and media, inbox-pro.js ipInterceptTarget): those go straight through.
export function stagingWrapFetch(realFetch, getCfg, {internal=null}={}){
  return async function stagingFetch(input, init){
    const req=input instanceof Request?input:null;
    const url=req?req.url:String(input?.url||input);
    if(internal){ let own=false; try{ own=!!internal(url); }catch(e){} if(own) return realFetch(input, init); }
    const cfg=getCfg();
    let d;
    if(!cfg){
      // No env seen yet in this isolate: only refuse what could reach production or people.
      d=stagingDecide(url, {ok:false, block:new Set(STAGING_DEFAULT_BLOCK_HOSTS), nocodbOrigin:''});
      if(d.action==='pass'&&STAGING_NOCODB_PATH.test(new URL(url,'https://x').pathname)){
        d={action:'block', url, reason:'staging guard not ready (no env yet)'};
      }
    } else d=stagingDecide(url, cfg);
    if(d.action==='block'){
      console.warn('[staging-guard] blocked', url.split('?')[0], '—', d.reason);
      return new Response(JSON.stringify({error:'Blocked on staging', reason:d.reason, msg:d.reason}), {status:403, headers:{'Content-Type':'application/json','X-Staging-Blocked':'1'}});
    }
    if(d.action==='rewrite') return realFetch(req?new Request(d.url, req):d.url, req?init:init);
    return realFetch(input, init);
  };
}
