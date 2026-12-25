// Sign in and "Forgot password" on Leadvyne's own page (dashboard.html's gate), with Authentik still
// the only place a password is stored or checked. The Worker routes are in worker.js
// (handleSessionPassword, handlePasswordForgot, handlePasswordReset).
//
//   Sign in   akPasswordLogin runs Authentik's normal login flow through its flow API, the same calls
//             Authentik's own login page makes, so its policies and 2FA still apply. Anything this
//             page can't answer (2FA, passkey, captcha, a changed flow, Authentik's API failing)
//             comes back as 'hosted': the browser is then sent to Authentik's own page.
//   Reset     a 6-digit code by email, kept in D1 as an HMAC. No Authentik Recovery flow or
//             Authentik email settings are needed.
//   Sign up   the same code proves the email, then the Worker creates the login in Authentik.

export const RESET_CODE_TTL=30*60;   // seconds; mail servers can hold an email back for several minutes
export const RESET_CODE_TRIES=5;
const RESET_CODES_KEPT=3;
const MAX_STEPS=8;

/* ── Sign in through Authentik's flow API ──
   Returns {status:'ok', email} | {status:'invalid'} | {status:'denied'} | {status:'hosted', why}.
   Never logs or returns the password. */
export async function akPasswordLogin(env, uid, password, {fetchFn=fetch, timeoutMs=10000}={}){
  const base=String(env.AUTHENTIK_BASE||'').replace(/\/+$/,'');
  const slug=String(env.AUTHENTIK_LOGIN_FLOW_SLUG||'default-authentication-flow').trim();
  const flowUrl=`${base}/api/v3/flows/executor/${encodeURIComponent(slug)}/?query=`;
  const jar=new Map();
  // Authentik keeps the flow's progress in its session cookie and answers each solved step with a
  // redirect to the next one, so cookies are carried by hand and redirects followed by hand.
  const call=async(url, body)=>{
    for(let hop=0; hop<5; hop++){
      const headers={Accept:'application/json'};
      if(jar.size) headers.Cookie=[...jar].map(([k,v])=>`${k}=${v}`).join('; ');
      if(body) headers['Content-Type']='application/json';
      const ctl=new AbortController(), timer=setTimeout(()=>ctl.abort(), timeoutMs);
      let r, text='';
      try{
        r=await fetchFn(url, {method:body?'POST':'GET', headers, redirect:'manual', signal:ctl.signal, ...(body?{body:JSON.stringify(body)}:{})});
        for(const c of r.headers.getSetCookie?.()||[]){
          const pair=c.split(';')[0], i=pair.indexOf('=');
          if(i>0) jar.set(pair.slice(0,i).trim(), pair.slice(i+1).trim());
        }
        if(r.status<300||r.status>=400) text=await r.text();
      }finally{ clearTimeout(timer); }
      if(r.status>=300&&r.status<400){
        const next=new URL(r.headers.get('Location')||'', url);
        // The cookie belongs to Authentik only.
        if(next.origin!==new URL(base).origin) throw new Error('unexpected redirect');
        url=next.href; body=null; continue;
      }
      let data=null; try{ data=JSON.parse(text); }catch(e){}
      if(!data) throw new Error(`HTTP ${r.status}`);
      return data;
    }
    throw new Error('too many redirects');
  };
  try{
    let ch=await call(flowUrl), sentPassword=false;
    for(let step=0; step<MAX_STEPS; step++){
      const component=ch?.component;
      // The same step again with errors = Authentik refused what was typed.
      if(ch?.response_errors&&Object.keys(ch.response_errors).length) return {status:'invalid'};
      if(component==='ak-stage-identification'){
        if(ch.captcha_stage) return {status:'hosted', why:'captcha'};
        if(ch.password_fields) sentPassword=true;
        ch=await call(flowUrl, {component, uid_field:uid, ...(ch.password_fields?{password}:{})});
      }else if(component==='ak-stage-password'&&!sentPassword){
        sentPassword=true;
        ch=await call(flowUrl, {component, password});
      }else if(component==='ak-stage-user-login'){
        ch=await call(flowUrl, {component, remember_me:true});
      }else if(component==='ak-stage-access-denied'){
        return {status:sentPassword?'denied':'hosted', why:'access denied'};
      }else if(component==='xak-flow-redirect'){
        // The end of the flow. Who signed in is read from Authentik, never from what was typed.
        if(!sentPassword) return {status:'hosted', why:'finished without a password'};
        const me=await call(`${base}/api/v3/core/users/me/`);
        const email=String(me?.user?.email||me?.user?.username||'').trim().toLowerCase();
        return email?{status:'ok', email}:{status:'hosted', why:'no email on the login'};
      }else return {status:'hosted', why:String(component||'unknown step')};
    }
    return {status:'hosted', why:'too many steps'};
  }catch(e){ return {status:'hosted', why:e?.name==='AbortError'?'timeout':(e?.message||'error')}; }
}

/* ── Who a reset is for ──
   Authentik doesn't keep emails unique, and its login picks one match, so a reset covers every active
   person with that email. Authentik administrators are kept apart: an email code must not be enough to
   take over the login server itself. fetchApi(path) → Response from Authentik's admin API. */
export async function akResetTargets(fetchApi, email){
  const read=async q=>{
    const r=await fetchApi(`/core/users/?${q}`);
    if(!r.ok) throw new Error(`Authentik user lookup: HTTP ${r.status}`);
    return ((await r.json())?.results||[]).filter(u=>String(u.email||'').trim().toLowerCase()===email);
  };
  let found=await read(`email=${encodeURIComponent(email)}`);
  // The email filter is case-sensitive; sign-ups on Authentik's page keep the capitals people type.
  if(!found.length) found=await read(`search=${encodeURIComponent(email)}`);
  const any=found.length>0; // switched-off logins included: the email is taken
  found=found.filter(u=>u.is_active!==false&&!/service_account/.test(String(u.type||'')));
  return {any, users:found.filter(u=>!u.is_superuser), admin:found.some(u=>u.is_superuser)};
}

/* ── Reset codes (D1) ── */
const _ready=new WeakSet();
async function ensure(env){
  if(!env.DB) throw new Error('D1 is not available');
  if(_ready.has(env.DB)) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS login_reset_codes (email TEXT PRIMARY KEY, code_hash TEXT, expires_at INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, reset_at INTEGER)`).run();
  _ready.add(env.DB);
}
const now=()=>Math.floor(Date.now()/1000);
export function newResetCode(){
  const a=new Uint32Array(1), limit=4294000000; // drop the uneven tail so every code is equally likely
  do crypto.getRandomValues(a); while(a[0]>=limit);
  return String(a[0]%1000000).padStart(6,'0');
}
// hash(text) → keyed hash (worker.js hmacSignB64). Emails can arrive late or out of order, so the last
// RESET_CODES_KEPT codes all work until their own time runs out: code_hash holds "hash@expiry" for
// each, separated by spaces.
const entries=row=>String(row?.code_hash||'').split(' ').filter(Boolean).map(e=>({raw:e, hash:e.split('@')[0], exp:Number(e.split('@')[1]||row.expires_at)})).filter(e=>e.exp>now());
const readRow=(env, email)=>env.DB.prepare(`SELECT code_hash, expires_at FROM login_reset_codes WHERE email=?`).bind(email).first();
export async function saveResetCode(env, hash, email, code){
  await ensure(env);
  const exp=now()+RESET_CODE_TTL, kept=entries(await readRow(env, email)).slice(1-RESET_CODES_KEPT).map(e=>`${e.hash}@${e.exp}`);
  kept.push(`${await hash(`reset-code:${email}:${code}`)}@${exp}`);
  await env.DB.prepare(`INSERT INTO login_reset_codes (email, code_hash, expires_at, tries) VALUES (?,?,?,0)
    ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, tries=0`)
    .bind(email, kept.join(' '), exp).run();
}
// Uses up every code sent so far: true only once. Each guess is counted before it is compared.
export async function takeResetCode(env, hash, email, code){
  await ensure(env);
  const tried=await env.DB.prepare(`UPDATE login_reset_codes SET tries=tries+1 WHERE email=? AND code_hash IS NOT NULL AND expires_at>? AND tries<?`)
    .bind(email, now(), RESET_CODE_TRIES).run();
  if(!tried?.meta?.changes) return false;
  const row=await readRow(env, email), want=await hash(`reset-code:${email}:${code}`);
  if(!entries(row).some(e=>e.hash===want)) return false;
  const used=await env.DB.prepare(`UPDATE login_reset_codes SET code_hash=NULL WHERE email=? AND code_hash=?`).bind(email, row.code_hash).run();
  return !!used?.meta?.changes;
}
// Authentik refused the new password: the same code may be used again until it runs out.
export async function restoreResetCode(env, hash, email, code){
  await env.DB.prepare(`UPDATE login_reset_codes SET code_hash=? WHERE email=? AND code_hash IS NULL`)
    .bind(await hash(`reset-code:${email}:${code}`), email).run();
}
export async function markPasswordReset(env, email){
  await ensure(env);
  await env.DB.prepare(`UPDATE login_reset_codes SET reset_at=? WHERE email=?`).bind(now(), email).run();
}
// Was this session (issued at `iat`, seconds) made before that person's last reset? Unknown = no.
export async function sessionBeforeReset(env, email, iat){
  try{
    await ensure(env);
    const row=await env.DB.prepare(`SELECT reset_at FROM login_reset_codes WHERE email=?`).bind(email).first();
    return !!row?.reset_at&&iat<row.reset_at;
  }catch(e){ return false; }
}
