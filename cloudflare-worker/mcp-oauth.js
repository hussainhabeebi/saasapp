// ── Connect Claude: sign-in for the MCP server (mcp-server.js) ───────────────────────────────────
// OAuth 2.1 as MCP asks for it: discovery documents, client registration, PKCE (S256), refresh
// tokens. Passwords are never typed here: /oauth/authorize sends the browser to the app's own
// connect-claude.html, where the person's normal Leadvyne session approves (or refuses) the access.
//
//   GET  /.well-known/oauth-protected-resource[/mcp]   GET /.well-known/oauth-authorization-server
//   POST /oauth/register    an app introduces itself; nothing is stored, its details are signed into
//                           the client_id it gets back
//   GET  /oauth/authorize   → connect-claude.html?req=<id>
//   GET  /oauth/request     (session) what the page shows          POST /oauth/decision (session)
//   POST /oauth/token       code → tokens, refresh → tokens        POST /oauth/revoke
//   GET  /mcp/connections   (session) connected apps               POST /mcp/connections/revoke
//
// Only Claude's own callback addresses, and localhost (Claude Code, MCP Inspector), may receive a
// code. That list is what stops someone mailing a customer a real Leadvyne consent link that would
// hand the access to a stranger's site.
//
// Tokens are signed, not stored: lvmcp_a.<grant>.<expiry>.<sig> and lvmcp_r.<grant>.<gen>.<sig>.
// Each use reads the grant row, so Disconnect, leaving the team and a password reset all work at once.

export const MCP_SCOPES=['leadvyne.read','leadvyne.write'];
const ACCESS_TTL=3600, GRANT_TTL=90*86400, REQUEST_TTL=900, CODE_TTL=120;
const REFRESH_GRACE=60;   // two refreshes at the same moment both get the current token
const CLAUDE_REDIRECTS=new Set(['https://claude.ai/api/mcp/auth_callback','https://claude.com/api/mcp/auth_callback']);
const LOOPBACK=new Set(['localhost','127.0.0.1','[::1]']);

const now=()=>Math.floor(Date.now()/1000);
const lc=v=>String(v||'').trim().toLowerCase();
const randomId=(n=24)=>[...crypto.getRandomValues(new Uint8Array(n))].map(b=>b.toString(16).padStart(2,'0')).join('');
const b64u=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const sha256=async t=>b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))));
const encJson=o=>b64u(new TextEncoder().encode(JSON.stringify(o)));
function decJson(s){ try{ return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0)))); }catch(e){ return null; } }
function same(a, b){ a=String(a); b=String(b); let d=a.length^b.length; for(let i=0;i<a.length;i++) d|=a.charCodeAt(i)^(b.charCodeAt(i)||0); return d===0; }

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS mcp_auth (id TEXT PRIMARY KEY, app_name TEXT NOT NULL DEFAULT '', issuer TEXT NOT NULL, oauth_client TEXT NOT NULL, redirect_uri TEXT NOT NULL, state TEXT NOT NULL DEFAULT '', challenge TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', expires_at INTEGER NOT NULL, client_id INTEGER, email TEXT, code_hash TEXT, grant_id TEXT)`,
  `CREATE INDEX IF NOT EXISTS ix_mcp_auth_code ON mcp_auth(code_hash)`,
  `CREATE TABLE IF NOT EXISTS mcp_grants (id TEXT PRIMARY KEY, client_id INTEGER NOT NULL, email TEXT NOT NULL, app_name TEXT NOT NULL DEFAULT '', oauth_client TEXT NOT NULL, scope TEXT NOT NULL, gen INTEGER NOT NULL DEFAULT 1, gen_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL, revoked_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS ix_mcp_grants_client ON mcp_grants(client_id, email)`,
];
const _ready=new WeakSet();
async function ensure(env){
  if(!env.DB) throw new Error('D1 is not available');
  if(_ready.has(env.DB)) return;
  for(const s of SCHEMA) await env.DB.prepare(s).run();
  _ready.add(env.DB);
}

/* ── Addresses ── */
export function mcpRedirectAllowed(uri){
  if(CLAUDE_REDIRECTS.has(uri)) return true;
  try{ const u=new URL(uri); return u.protocol==='http:'&&LOOPBACK.has(u.hostname)&&!u.username&&!u.password&&!u.hash; }catch(e){ return false; }
}
// A registered localhost address matches on any port (RFC 8252): the app picks a free one each time.
function redirectRegistered(list, uri){
  if(list.includes(uri)) return true;
  try{
    const u=new URL(uri); if(!LOOPBACK.has(u.hostname)) return false;
    return list.some(x=>{ const r=new URL(x); return r.protocol===u.protocol&&r.hostname===u.hostname&&r.pathname===u.pathname&&r.search===u.search; });
  }catch(e){ return false; }
}
const resourceOf=url=>url.origin+'/mcp';
function resourceOk(url, v){ if(!v) return true; const r=String(v).replace(/\/+$/,''); return r.toLowerCase()===resourceOf(url).toLowerCase()||r.toLowerCase()===url.origin.toLowerCase(); }
export function mcpChallenge(url, error=''){
  return `Bearer ${error?`error="${error}", `:''}resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp", scope="${MCP_SCOPES.join(' ')}"`;
}

/* ── Replies ── */
// Read by Claude's servers and, for the MCP Inspector, by a browser page. No cookies are involved,
// so any origin may read these; the page routes (request, decision, connections) use the app's CORS.
const OPEN_CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name'};
const open=(data, status=200, extra={})=>new Response(JSON.stringify(data), {status, headers:{'Content-Type':'application/json','Cache-Control':'no-store',...OPEN_CORS,...extra}});
const oauthError=(error, error_description, status=400)=>open({error, error_description}, status);
const plain=(text, status=400)=>new Response(text, {status, headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});

/* ── Tokens ── */
const accessToken=async (deps, env, id, exp)=>`lvmcp_a.${id}.${exp}.${await deps.sign(env, `mcp-access:${id}:${exp}`)}`;
const refreshToken=async (deps, env, id, gen)=>`lvmcp_r.${id}.${gen}.${await deps.sign(env, `mcp-refresh:${id}:${gen}`)}`;
async function readToken(deps, env, token, kind){
  const p=String(token||'').split('.');
  if(p.length!==4||p[0]!==(kind==='access'?'lvmcp_a':'lvmcp_r')||!/^[0-9a-f]{48}$/.test(p[1])||!/^\d{1,12}$/.test(p[2])) return null;
  return same(p[3], await deps.sign(env, `mcp-${kind}:${p[1]}:${p[2]}`))?{id:p[1], n:Number(p[2])}:null;
}
const grantRow=(env, id)=>env.DB.prepare(`SELECT * FROM mcp_grants WHERE id=? AND revoked_at IS NULL AND expires_at>?`).bind(id, now()).first();
const revokeGrant=(env, id)=>env.DB.prepare(`UPDATE mcp_grants SET revoked_at=? WHERE id=? AND revoked_at IS NULL`).bind(now(), id).run();
// Ends every connection of one login, and any approval not yet picked up (a new password was set for it).
export async function mcpRevokeLogin(env, email){
  await ensure(env);
  await env.DB.prepare(`DELETE FROM mcp_auth WHERE email=? AND grant_id IS NULL`).bind(lc(email)).run();
  await env.DB.prepare(`UPDATE mcp_grants SET revoked_at=? WHERE email=? AND revoked_at IS NULL`).bind(now(), lc(email)).run();
}
async function tokenReply(deps, env, g){
  return open({access_token:await accessToken(deps, env, g.id, now()+ACCESS_TTL), token_type:'Bearer', expires_in:ACCESS_TTL, refresh_token:await refreshToken(deps, env, g.id, g.gen), scope:g.scope});
}
// Is the person behind this connection still on the account, with the password they had?
async function stillAllowed(deps, env, g){
  const c=await deps.getClientById(env, g.client_id);
  if(!c?.Id||lc(c.signup_status)==='archived'||!deps.teamEmails(c).has(lc(g.email))) return null;
  if(await deps.sessionBeforeReset(env, lc(g.email), Number(g.created_at))) return null;
  return c;
}
// Authorization header → {grant, client} or null. Used by every /mcp call.
export async function mcpAuthenticate(request, env, deps){
  const h=request.headers.get('Authorization')||'';
  const t=/^Bearer\s/i.test(h)?await readToken(deps, env, h.slice(7).trim(), 'access'):null;
  if(!t||t.n<=now()) return null;
  await ensure(env);
  const grant=await grantRow(env, t.id);
  const client=grant?await stillAllowed(deps, env, grant):null;
  if(!client) return null;
  if(now()-Number(grant.last_used_at)>300) await env.DB.prepare(`UPDATE mcp_grants SET last_used_at=? WHERE id=?`).bind(now(), grant.id).run().catch(()=>{});
  return {grant, client};
}

/* ── Registration: the client_id is the app's own details, signed ── */
async function register(request, env, deps){
  const b=await request.json().catch(()=>null);
  const uris=Array.isArray(b?.redirect_uris)?b.redirect_uris.map(String):[];
  if(!uris.length||uris.length>5||uris.some(u=>u.length>300)) return oauthError('invalid_redirect_uri', 'Send 1 to 5 redirect_uris.');
  if(!uris.every(mcpRedirectAllowed)) return oauthError('invalid_redirect_uri', 'Only Claude and localhost addresses can connect to Leadvyne.');
  const name=String(b.client_name||'').replace(/[^\p{L}\p{N} ._()\-]/gu,'').trim().slice(0,60)||'Claude';
  const body=encJson({n:name, r:uris, t:now()});
  const client_id=`lvc.${body}.${await deps.sign(env, 'mcp-client:'+body)}`;
  return open({client_id, client_id_issued_at:now(), client_name:name, redirect_uris:uris, token_endpoint_auth_method:'none', grant_types:['authorization_code','refresh_token'], response_types:['code']}, 201);
}
async function readClient(deps, env, id){
  const p=String(id||'').split('.');
  if(p.length!==3||p[0]!=='lvc'||!same(p[2], await deps.sign(env, 'mcp-client:'+p[1]))) return null;
  return decJson(p[1]);
}

/* ── Authorize ── */
const redirectTo=(uri, params)=>{ const u=new URL(uri); for(const [k,v] of Object.entries(params)) if(v) u.searchParams.set(k, v); return u.href; };
async function authorize(env, deps, url){
  const q=url.searchParams, app=await readClient(deps, env, q.get('client_id'));
  // Until both are known to be good, the error is shown here and never sent to the address given.
  if(!app) return plain('This app is not registered with Leadvyne. Remove the connector and add it again.');
  const redirect_uri=q.get('redirect_uri')||'';
  if(!mcpRedirectAllowed(redirect_uri)||!redirectRegistered(app.r||[], redirect_uri)) return plain('This sign-in link has a return address Leadvyne does not allow.');
  const state=String(q.get('state')||'').slice(0,2000);
  const back=(error, error_description)=>Response.redirect(redirectTo(redirect_uri, {error, error_description, state, iss:url.origin}), 302);
  if(q.get('response_type')!=='code') return back('unsupported_response_type', 'Only response_type=code is supported.');
  if(q.get('code_challenge_method')!=='S256'||!/^[\w-]{43,128}$/.test(q.get('code_challenge')||'')) return back('invalid_request', 'PKCE with S256 is required.');
  if(!resourceOk(url, q.get('resource'))) return back('invalid_target', 'Unknown resource.');
  const asked=String(q.get('scope')||'').split(/\s+/).filter(s=>MCP_SCOPES.includes(s));
  await ensure(env);
  await env.DB.prepare(`DELETE FROM mcp_auth WHERE expires_at<?`).bind(now()-86400).run();
  const id=randomId();
  await env.DB.prepare(`INSERT INTO mcp_auth (id, app_name, issuer, oauth_client, redirect_uri, state, challenge, scope, expires_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(id, app.n, url.origin, await sha256(q.get('client_id')), redirect_uri, state, q.get('code_challenge'), (asked.length?asked:MCP_SCOPES).join(' '), now()+REQUEST_TTL).run();
  return Response.redirect(`${new URL(env.APP_BASE_URL).origin}/connect-claude.html?req=${id}`, 302);
}

// The signed-in person for the page routes, or {refuse}. Support staff using Admin's "Log in as
// client" must not be able to leave a lasting connection behind.
async function person(request, env, deps){
  const s=await deps.requireSession(request, env);
  if(!s||!lc(s.email)) return {refuse:deps.json({error:'Please sign in again.'}, 401)};
  if(s.imp) return {refuse:deps.json({error:'Claude can\'t be connected from a support session.'}, 403)};
  // A browser signed in before the person's password reset must not start a connection that outlives it.
  if(await deps.sessionBeforeReset(env, lc(s.email), Number(s.exp)-deps.sessionTtl)) return {refuse:deps.json({error:'Your password was changed. Please sign in again.'}, 401)};
  const c=await deps.getClientById(env, s.cid);
  if(!c?.Id||!deps.teamEmails(c).has(lc(s.email))) return {refuse:deps.json({error:'You no longer have access to this account.'}, 403)};
  await ensure(env);
  return {email:lc(s.email), cid:Number(s.cid), c};
}
const pendingRow=(env, id)=>env.DB.prepare(`SELECT * FROM mcp_auth WHERE id=? AND code_hash IS NULL AND expires_at>?`).bind(String(id||''), now()).first();
const EXPIRED='This request has run out. Go back to Claude and press Connect again.';

async function requestInfo(request, env, deps, url){
  const me=await person(request, env, deps); if(me.refuse) return me.refuse;
  const r=await pendingRow(env, url.searchParams.get('id'));
  if(!r) return deps.json({error:EXPIRED}, 404);
  return deps.json({app_name:r.app_name, return_host:new URL(r.redirect_uri).host, can_write:r.scope.includes('leadvyne.write'), account:me.c.client_name||'', email:me.email});
}
async function decision(request, env, deps){
  const me=await person(request, env, deps); if(me.refuse) return me.refuse;
  const b=await request.json().catch(()=>({}));
  const r=await pendingRow(env, b.id);
  if(!r) return deps.json({error:EXPIRED}, 404);
  if(b.allow!==true){
    await env.DB.prepare(`DELETE FROM mcp_auth WHERE id=?`).bind(r.id).run();
    return deps.json({redirect:redirectTo(r.redirect_uri, {error:'access_denied', state:r.state, iss:r.issuer})});
  }
  const scope=b.access==='write'&&r.scope.includes('leadvyne.write')?MCP_SCOPES.join(' '):'leadvyne.read';
  const code=randomId(32);
  const done=await env.DB.prepare(`UPDATE mcp_auth SET client_id=?, email=?, scope=?, code_hash=?, expires_at=? WHERE id=? AND code_hash IS NULL`)
    .bind(me.cid, me.email, scope, await sha256(code), now()+CODE_TTL, r.id).run();
  if(!done?.meta?.changes) return deps.json({error:EXPIRED}, 404);
  return deps.json({redirect:redirectTo(r.redirect_uri, {code, state:r.state, iss:r.issuer})});
}

/* ── Token ── */
async function token(request, env, deps, url){
  const f=new URLSearchParams(await request.text().catch(()=>'')), type=f.get('grant_type');
  if(!resourceOk(url, f.get('resource'))) return oauthError('invalid_target', 'Unknown resource.');
  await ensure(env);
  if(type==='authorization_code'){
    const r=await env.DB.prepare(`SELECT * FROM mcp_auth WHERE code_hash=?`).bind(await sha256(f.get('code')||'')).first();
    const bad=()=>oauthError('invalid_grant', 'This code is not valid any more.');
    if(!r||r.oauth_client!==await sha256(f.get('client_id')||'')) return bad();
    // A code used twice may have been stolen: the connection it made ends too (OAuth 2.1 §4.1.3).
    if(r.grant_id){ await revokeGrant(env, r.grant_id); return bad(); }
    if(r.expires_at<=now()||r.redirect_uri!==(f.get('redirect_uri')||'')) return bad();
    if(!same(r.challenge, await sha256(f.get('code_verifier')||''))) return bad();
    const g={id:randomId(), client_id:r.client_id, email:r.email, scope:r.scope, gen:1, created_at:now()};
    const won=await env.DB.prepare(`UPDATE mcp_auth SET grant_id=? WHERE id=? AND grant_id IS NULL`).bind(g.id, r.id).run();
    if(!won?.meta?.changes||!await stillAllowed(deps, env, g)) return bad();
    await env.DB.prepare(`INSERT INTO mcp_grants (id, client_id, email, app_name, oauth_client, scope, gen, gen_at, created_at, last_used_at, expires_at) VALUES (?,?,?,?,?,?,1,?,?,?,?)`)
      .bind(g.id, g.client_id, g.email, r.app_name, r.oauth_client, g.scope, now(), now(), now(), now()+GRANT_TTL).run();
    return tokenReply(deps, env, g);
  }
  if(type==='refresh_token'){
    const bad=()=>oauthError('invalid_grant', 'Please connect Leadvyne again.');
    const t=await readToken(deps, env, f.get('refresh_token'), 'refresh');
    let g=t?await grantRow(env, t.id):null;
    if(!g||g.oauth_client!==await sha256(f.get('client_id')||'')||!await stillAllowed(deps, env, g)) return bad();
    if(t.n===g.gen){
      const won=await env.DB.prepare(`UPDATE mcp_grants SET gen=gen+1, gen_at=?, expires_at=? WHERE id=? AND gen=? AND revoked_at IS NULL`).bind(now(), now()+GRANT_TTL, g.id, t.n).run();
      if(won?.meta?.changes) return tokenReply(deps, env, {...g, gen:g.gen+1});
      g=await grantRow(env, t.id); if(!g) return bad();
    }
    if(t.n===g.gen-1&&now()-Number(g.gen_at)<=REFRESH_GRACE) return tokenReply(deps, env, g);
    await revokeGrant(env, g.id);   // an old refresh token came back: treat the connection as leaked
    return bad();
  }
  return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
}
async function revoke(request, env, deps){
  const t=new URLSearchParams(await request.text().catch(()=>'')).get('token');
  const r=await readToken(deps, env, t, 'refresh')||await readToken(deps, env, t, 'access');
  if(r){ await ensure(env); await revokeGrant(env, r.id); }
  return open({});
}

/* ── Settings → Integrations → Claude: what is connected ── */
// Everyone sees and ends their own; the owner and admins see and end everybody's.
async function connections(request, env, deps, url){
  const me=await person(request, env, deps); if(me.refuse) return me.refuse;
  const all=deps.seesAll(me.c, me.email);
  if(request.method==='POST'){
    const {id}=await request.json().catch(()=>({}));
    const r=await env.DB.prepare(`UPDATE mcp_grants SET revoked_at=? WHERE id=? AND client_id=? AND revoked_at IS NULL${all?'':' AND email=?'}`).bind(now(), String(id||''), me.cid, ...(all?[]:[me.email])).run();
    return r?.meta?.changes?deps.json({ok:true}):deps.json({error:'Connection not found'}, 404);
  }
  const {results}=await env.DB.prepare(`SELECT id, email, app_name, scope, created_at, last_used_at FROM mcp_grants WHERE client_id=? AND revoked_at IS NULL AND expires_at>?${all?'':' AND email=?'} ORDER BY created_at DESC LIMIT 100`).bind(me.cid, now(), ...(all?[]:[me.email])).all();
  return deps.json({url:resourceOf(url), connections:(results||[]).map(g=>({id:g.id, email:g.email, app_name:g.app_name, access:g.scope.includes('leadvyne.write')?'write':'read', created_at:g.created_at*1000, last_used_at:g.last_used_at*1000}))});
}

// Every path of this file, or null. The page routes come back without CORS headers: worker.js adds the app's.
export async function mcpOauthRoute(request, env, deps, url){
  const p=url.pathname, m=request.method;
  const page={'/oauth/request':'GET','/oauth/decision':'POST','/mcp/connections':'GET','/mcp/connections/revoke':'POST'}[p];
  if(page) return m!==page?deps.json({error:'Method not allowed'}, 405):p==='/oauth/request'?requestInfo(request, env, deps, url):p==='/oauth/decision'?decision(request, env, deps):connections(request, env, deps, url);
  const isMeta=/^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server)(\/mcp)?$/.exec(p);
  if(!isMeta&&!['/oauth/register','/oauth/authorize','/oauth/token','/oauth/revoke'].includes(p)) return null;
  if(m==='OPTIONS') return new Response(null, {status:204, headers:OPEN_CORS});
  if(m!==(isMeta||p==='/oauth/authorize'?'GET':'POST')) return oauthError('invalid_request', 'Method not allowed', 405);
  if(isMeta) return open(isMeta[1]==='oauth-protected-resource'
    ?{resource:resourceOf(url), authorization_servers:[url.origin], scopes_supported:MCP_SCOPES, bearer_methods_supported:['header'], resource_name:'Leadvyne'}
    :{issuer:url.origin, authorization_endpoint:url.origin+'/oauth/authorize', token_endpoint:url.origin+'/oauth/token', registration_endpoint:url.origin+'/oauth/register', revocation_endpoint:url.origin+'/oauth/revoke',
      scopes_supported:MCP_SCOPES, response_types_supported:['code'], grant_types_supported:['authorization_code','refresh_token'], code_challenge_methods_supported:['S256'], token_endpoint_auth_methods_supported:['none'], authorization_response_iss_parameter_supported:true});
  if(p==='/oauth/register') return register(request, env, deps);
  if(p==='/oauth/authorize') return authorize(env, deps, url);
  return p==='/oauth/token'?token(request, env, deps, url):revoke(request, env, deps);
}
export {OPEN_CORS as MCP_OPEN_CORS};
