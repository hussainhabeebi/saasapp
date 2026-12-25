// Staging safety guard (used only by worker-staging-entry.js → wrangler.staging.toml).
// Production never loads this file.
//
// The staging Worker runs the same code as production. The guard sits on every outgoing request:
//   1. Test data stays in the staging D1. NOCODB_BASE on staging is a made-up address
//      (https://nocodb.staging.invalid): every request to it is answered from the staging D1
//      (staging-nocodb-d1.js). A NocoDB-shaped request to any other server is refused, and so is
//      the real NocoDB server itself, so staging can never read or write production records.
//   2. The shared Authentik is not changed: its admin API (/api/…, which creates and deletes
//      real people's logins for team management) is refused. Signing in works: /application/o/…,
//      and the flow API + "who am I" that our own sign-in page uses (direct-login.js).
//   3. No messages to real people: WhatsApp / Meta, the shared Chatwoot, and email senders are
//      refused (STAGING_BLOCK_HOSTS adds more; STAGING_ALLOW_HOSTS lets one through on purpose,
//      e.g. a test WhatsApp number's API).
//
// Fails closed: until the staging settings check out (STAGING === 'true', the D1 binding, and
// NOCODB_BASE = the made-up address), the Worker answers 503 and refuses NocoDB and those hosts.
import {STAGING_NOCODB_ORIGIN} from './staging-nocodb-d1.js';

export const STAGING_DEFAULT_BLOCK_HOSTS=[
  'whizz.aiingo.com',            // the real NocoDB server
  'graph.facebook.com',          // WhatsApp Cloud API, Instagram, Messenger, lead forms
  'graph.instagram.com',
  'api.resend.com',              // email
  'api.twilio.com',
  'app.aiingo.com',              // the shared Chatwoot (CHATWOOT_INSTANCE_BASE)
];
// The two Authentik API paths signing in uses; they change nobody's login.
const AUTHENTIK_SIGN_IN_PATH=/^\/api\/v3\/(?:flows\/executor\/default-authentication-flow|core\/users\/me)\/$/;
// NocoDB's own API paths (data and meta), whatever server they are sent to.
const NOCODB_PATH=/^\/api\/v[12]\/(?:tables|meta|db)\//;

// The settings from the staging Worker's env: {ok, error, authOrigin, block:Set, allow:Set}.
export function stagingConfig(env){
  const out={ok:false, error:'', authOrigin:'', block:new Set(STAGING_DEFAULT_BLOCK_HOSTS), allow:new Set()};
  try{ out.authOrigin=new URL(env?.AUTHENTIK_BASE||'').origin; }catch(e){}
  const list=v=>String(v||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
  list(env?.STAGING_BLOCK_HOSTS).forEach(h=>out.block.add(h));
  // The real NocoDB server can't be let through, whatever STAGING_ALLOW_HOSTS says.
  list(env?.STAGING_ALLOW_HOSTS).filter(h=>h!=='whizz.aiingo.com').forEach(h=>{ out.allow.add(h); out.block.delete(h); });
  // The Chatwoot this deployment is set to (if it isn't the default above) is blocked too.
  try{ const h=new URL(env?.CHATWOOT_INSTANCE_BASE||'').hostname.toLowerCase(); if(h&&!out.allow.has(h)) out.block.add(h); }catch(e){}
  if(String(env?.STAGING||'')!=='true'){ out.error='STAGING is not "true" for this Worker'; return out; }
  if(!env?.DB||typeof env.DB.prepare!=='function'){ out.error='the staging D1 database (DB) is not bound'; return out; }
  let origin='';
  try{ origin=new URL(env?.NOCODB_BASE||'').origin; }catch(e){}
  if(origin!==STAGING_NOCODB_ORIGIN){ out.error=`NOCODB_BASE must be ${STAGING_NOCODB_ORIGIN} on staging (test data lives in the staging D1)`; return out; }
  out.ok=true;
  return out;
}

// What to do with one outgoing request: {action:'pass'|'emulate'|'block', reason}.
export function stagingDecide(url, cfg){
  let u; try{ u=new URL(url); }catch(e){ return {action:'pass'}; }
  const host=u.hostname.toLowerCase();
  if(u.origin===STAGING_NOCODB_ORIGIN) return cfg?.ok?{action:'emulate'}:{action:'block', reason:'staging is not configured: '+(cfg?.error||'no env yet')};
  // The shared Authentik's admin API: never from staging (sign-in lives under /application/o/).
  if(cfg?.authOrigin&&u.origin===cfg.authOrigin&&/^\/api\//.test(u.pathname)&&!AUTHENTIK_SIGN_IN_PATH.test(u.pathname)) return {action:'block', reason:'the shared Authentik admin API is blocked on staging'};
  if(cfg?.allow?.has(host)) return {action:'pass'};
  if([...(cfg?.block||STAGING_DEFAULT_BLOCK_HOSTS)].some(h=>host===h||host.endsWith('.'+h))) return {action:'block', reason:`${host} is blocked on staging`};
  // NocoDB on any other server: refused (staging's data is in its own D1).
  if(NOCODB_PATH.test(u.pathname)) return {action:'block', reason:'NocoDB requests to other servers are blocked on staging'};
  return {action:'pass'};
}

// Wraps a fetch function. getCfg() → the current config (null until a request carried the env);
// emulate(request) answers a request to the made-up NocoDB address from the staging D1.
// internal(url) → true for an address the wrapped fetch answers itself without the network
// (Inbox Pro's own conversations and media, inbox-pro.js ipInterceptTarget): those go straight
// through.
export function stagingWrapFetch(realFetch, getCfg, {internal=null, emulate=null}={}){
  return async function stagingFetch(input, init){
    const req=input instanceof Request?input:null;
    const url=req?req.url:String(input?.url||input);
    if(internal){ let own=false; try{ own=!!internal(url); }catch(e){} if(own) return realFetch(input, init); }
    const d=stagingDecide(url, getCfg()||{ok:false, error:'no env yet', block:new Set(STAGING_DEFAULT_BLOCK_HOSTS)});
    if(d.action==='emulate'&&emulate) return emulate(new Request(input, init));
    if(d.action!=='pass'){
      const reason=d.reason||'staging guard';
      console.warn('[staging-guard] blocked', url.split('?')[0], '—', reason);
      return new Response(JSON.stringify({error:'Blocked on staging', reason, msg:reason}), {status:403, headers:{'Content-Type':'application/json', 'X-Staging-Blocked':'1'}});
    }
    return realFetch(input, init);
  };
}
