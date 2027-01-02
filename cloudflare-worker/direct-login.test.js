// Sign in and "Forgot password" on our own page (direct-login.js + the /session/password and
// /password/* routes). Authentik's flow API is stubbed with the answers a real 2025.10 server gives:
// cookies carry the flow, a solved step answers with a redirect, a refused one repeats with
// response_errors. D1 in memory.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { cmPut, _resetClientsMirror } from './clients-d1.js';
import { newResetCode } from './direct-login.js';
import { stagingDecide } from './staging-guard.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');this.db.exec('CREATE TABLE rate_limit_counters (rl_key TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL)');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const FLOW='https://auth.test/api/v3/flows/executor/default-authentication-flow/';
let env, users, mails, state, mfa, down, combined, setPw;
const realFetch=globalThis.fetch;
beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth();
  users=[{pk:1,email:'boss@x.com',username:'boss',pw:'old-password'},{pk:2,email:'root@x.com',username:'root',pw:'root-password',is_superuser:true}];
  mails=[]; state={}; mfa=false; down=false; combined=false; setPw=()=>null;
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', AUTHENTIK_BASE:'https://auth.test', AUTHENTIK_API_TOKEN:'ak', RESEND_API_KEY:'re'};
  await cmPut(env, {Id:7, client_name:'Acme', authentik_email:'boss@x.com'});
  const ok=(d,status=200,h={})=>new Response(JSON.stringify(d),{status,headers:h});
  globalThis.fetch=async(url,init={})=>{
    url=String(url); const u=new URL(url), body=init.body&&typeof init.body==='string'&&init.body[0]==='{'?JSON.parse(init.body):null;
    if(u.hostname==='api.resend.com'){ mails.push(body); return ok({id:'m'}); }
    if(url.startsWith(FLOW)){
      if(down) return new Response('bad gateway',{status:502});
      const find=()=>users.find(x=>x.email===state.uid||x.username===state.uid);
      const next=()=>new Response(null,{status:302,headers:{Location:u.pathname+u.search}});
      if(!body&&!state.step){ state={step:'id'}; return ok({component:'ak-stage-identification',password_fields:combined},200,{'Set-Cookie':'authentik_session=s1; Path=/; HttpOnly'}); }
      assert.equal(init.headers.Cookie,'authentik_session=s1','the flow is carried by its cookie');
      if(body?.component==='ak-stage-identification'){
        state.uid=body.uid_field;
        if(!find()||(combined&&find().pw!==body.password)) return ok({component:'ak-stage-identification',response_errors:{non_field_errors:[{string:'Failed to authenticate.'}]}});
        state.step=combined?'done':'pw'; return next();
      }
      if(body?.component==='ak-stage-password'){
        if(find().pw!==body.password) return ok({component:'ak-stage-password',response_errors:{password:[{string:'Invalid password'}]}});
        state.step=mfa?'mfa':'done'; return next();
      }
      if(state.step==='pw') return ok({component:'ak-stage-password'});
      if(state.step==='mfa') return ok({component:'ak-stage-authenticator-validate'});
      return ok({component:'xak-flow-redirect',to:'/'});
    }
    if(u.pathname==='/api/v3/core/users/me/'){ assert.equal(state.step,'done'); return ok({user:{email:users.find(x=>x.email===state.uid||x.username===state.uid).email}}); }
    if(u.pathname==='/api/v3/core/users/'&&init.method==='POST'){ const n={...body,pk:90+users.length}; users.push(n); return ok(n,201); }
    if(init.method==='DELETE'&&/users\/\d+\/$/.test(u.pathname)){ users=users.filter(x=>x.pk!==Number(u.pathname.split('/').at(-2))); return new Response(null,{status:204}); }
    if(u.searchParams.has('username')) return ok({results:users.filter(x=>x.username===u.searchParams.get('username'))});
    if(u.pathname==='/api/v3/core/users/'){ const e=u.searchParams.get('email'), q=u.searchParams.get('search'); return ok({results:users.filter(x=>e!==null?x.email===e:x.email.toLowerCase().includes(q)).map(({pw,...x})=>x)}); }
    const m=u.pathname.match(/users\/(\d+)\/set_password/);
    if(m){ const bad=setPw(); if(bad) return bad; users.find(x=>x.pk===Number(m[1])).pw=body.password; return new Response(null,{status:204}); }
    return ok({},404);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

const post=async(path,body)=>{ state={}; const r=await worker.fetch(new Request('https://w.test'+path,{method:'POST',headers:{'Content-Type':'application/json','CF-Connecting-IP':'1.1.1.1'},body:JSON.stringify(body)}),env,{waitUntil(){}}); return {status:r.status,data:await r.json()}; };
const me=async t=>(await worker.fetch(new Request('https://w.test/session/me',{headers:{Authorization:'Bearer '+t}}),env,{waitUntil(){}})).status;
const code=()=>mails.at(-1).subject.slice(0,6);
const signIn=(login,password)=>post('/session/password',{login,password});

test('the right password signs in, by email or username, in both Authentik page layouts', async()=>{
  for(const c of [false,true]) for(const l of ['boss@x.com','boss']){
    combined=c;
    const r=await signIn(l,'old-password');
    assert.equal(r.status,200,JSON.stringify(r.data)); assert.equal(r.data.client_id,'7'); assert.equal(r.data.email,'boss@x.com');
    assert.equal(await me(r.data.session_token),200);
  }
});
test('a wrong password and an unknown email get the same answer', async()=>{
  const a=await signIn('boss@x.com','nope'), b=await signIn('who@x.com','nope');
  assert.equal(a.status,401); assert.deepEqual(a,b);
});
test('2FA, Authentik failing and DIRECT_LOGIN=off all carry on at Authentik, with no session given', async()=>{
  mfa=true; assert.deepEqual((await signIn('boss@x.com','old-password')).data,{hosted:true});
  mfa=false; down=true; assert.deepEqual((await signIn('boss@x.com','old-password')).data,{hosted:true});
  down=false; env.DIRECT_LOGIN='off'; assert.deepEqual((await signIn('boss@x.com','old-password')).data,{hosted:true});
});
test('guesses at one person are limited', async()=>{
  for(let i=0;i<20;i++) await signIn('boss@x.com','nope'+i);
  assert.equal((await signIn('boss@x.com','old-password')).status,429);
});
test('forgot password: the code sets the new password, signs in, and works once', async()=>{
  assert.deepEqual((await post('/password/forgot',{email:' Boss@X.com '})).data,{ok:true});
  const c=code(); assert.match(c,/^\d{6}$/); assert.deepEqual(mails[0].to,['boss@x.com']);
  assert.ok(!JSON.stringify(env.DB.db.prepare('SELECT * FROM login_reset_codes').all()).includes(c),'the code itself is not stored');
  const r=await post('/password/reset',{email:'boss@x.com',code:c.slice(0,3)+' '+c.slice(3),password:'brand-new-1'});
  assert.equal(r.status,200,JSON.stringify(r.data)); assert.equal(await me(r.data.session_token),200);
  assert.equal(users[0].pw,'brand-new-1');
  assert.equal((await post('/password/reset',{email:'boss@x.com',code:c,password:'again-again'})).data.code,'BAD_CODE');
  assert.equal(users[0].pw,'brand-new-1');
});
test('a reset ends sessions from before it', async()=>{
  const t=(await signIn('boss@x.com','old-password')).data.session_token;
  await post('/password/forgot',{email:'boss@x.com'});
  const n=(await post('/password/reset',{email:'boss@x.com',code:code(),password:'brand-new-1'})).data.session_token;
  env.DB.db.exec('UPDATE login_reset_codes SET reset_at=reset_at+1'); // the old one was signed in the same second
  assert.equal(await me(t),401);
  env.DB.db.exec('UPDATE login_reset_codes SET reset_at=reset_at-1');
  assert.equal(await me(n),200);
});
test('five wrong guesses or running out of time end a code', async()=>{
  await post('/password/forgot',{email:'boss@x.com'});
  const c=code(), wrong=c==='000000'?'111111':'000000';
  for(let i=0;i<5;i++) assert.equal((await post('/password/reset',{email:'boss@x.com',code:wrong,password:'brand-new-1'})).status,400);
  assert.equal((await post('/password/reset',{email:'boss@x.com',code:c,password:'brand-new-1'})).data.code,'BAD_CODE');
  await post('/password/forgot',{email:'boss@x.com'});
  env.DB.db.exec("UPDATE login_reset_codes SET code_hash=substr(code_hash,1,instr(code_hash,'@'))||'1'");
  assert.equal((await post('/password/reset',{email:'boss@x.com',code:code(),password:'brand-new-1'})).data.code,'BAD_CODE');
  assert.equal(users[0].pw,'old-password');
});
test('a late email: an earlier code still works after asking for another, and using one ends them all', async()=>{
  for(let i=0;i<4;i++) await post('/password/forgot',{email:'boss@x.com'});
  const [c1,c2,,c4]=mails.map(m=>m.subject.slice(0,6)), go=c=>post('/password/reset',{email:'boss@x.com',code:c,password:'brand-new-1'});
  assert.equal((await go(c1)).data.code,'BAD_CODE','only the last three are kept');
  assert.equal((await go(c2)).status,200);
  assert.equal((await go(c4)).data.code,'BAD_CODE');
});
test('a password Authentik refuses does not waste the code', async()=>{
  await post('/password/forgot',{email:'boss@x.com'});
  setPw=()=>new Response(JSON.stringify({password:['Too common.']}),{status:400});
  assert.equal((await post('/password/reset',{email:'boss@x.com',code:code(),password:'password1'})).data.error,'Too common.');
  setPw=()=>null;
  assert.equal((await post('/password/reset',{email:'boss@x.com',code:code(),password:'brand-new-1'})).status,200);
});
test('unknown or switched-off email: told so, nothing sent. Administrator: told by email, no code', async()=>{
  assert.equal((await post('/password/forgot',{email:'who@x.com'})).data.code,'NO_ACCOUNT');
  users[0].is_active=false; assert.equal((await post('/password/forgot',{email:'boss@x.com'})).data.code,'LOGIN_OFF'); assert.equal(mails.length,0);
  assert.deepEqual((await post('/password/forgot',{email:'root@x.com'})).data,{ok:true});
  assert.doesNotMatch(mails[0].subject+mails[0].html,/\b\d{6}\b(?!;)/); assert.match(mails[0].html,/administrator/);
});
test('an email typed with capitals at sign-up is still found; everyone sharing it is updated', async()=>{
  users=[{pk:1,email:'Boss@X.com',username:'a',pw:'1'},{pk:3,email:'BOSS@x.com',username:'b',pw:'2'}];
  await post('/password/forgot',{email:'boss@x.com'});
  await post('/password/reset',{email:'boss@x.com',code:code(),password:'brand-new-1'});
  assert.deepEqual(users.map(u=>u.pw),['brand-new-1','brand-new-1']);
});
test('create account: nothing exists until the code is right, then they are signed in to a new account', async()=>{
  for(let i=1;i<=25;i++) await cmPut(env,{Id:100+i,client_name:'C'+i,authentik_email:`c${i}@x.com`}); // a full client copy
  assert.deepEqual((await post('/signup/start',{email:'Boss@shop.com'})).data,{ok:true});
  assert.equal(users.length,2);
  const c=code(), wrong=c==='000000'?'111111':'000000';
  assert.equal((await post('/signup/finish',{email:'boss@shop.com',code:wrong,password:'brand-new-1'})).data.code,'BAD_CODE');
  assert.equal(users.length,2);
  const r=await post('/signup/finish',{email:'boss@shop.com',code:c,password:'brand-new-1'});
  assert.equal(r.status,200,JSON.stringify(r.data)); assert.equal(r.data.isNewSignup,true); assert.equal(r.data.email,'boss@shop.com'); assert.equal(await me(r.data.session_token),200);
  assert.notEqual(users[2].username,'boss','a taken username is not reused');
  assert.equal((await post('/signup/start',{email:'boss@shop.com'})).data.code,'HAS_ACCOUNT');
});
test('create account: a refused password leaves no login behind, and the code still works', async()=>{
  await post('/signup/start',{email:'new@shop.com'}); const c=code();
  setPw=()=>new Response(JSON.stringify({password:['Too common.']}),{status:400});
  assert.equal((await post('/signup/finish',{email:'new@shop.com',code:c,password:'password1'})).data.error,'Too common.');
  setPw=()=>new Response('{}',{status:500});
  assert.equal((await post('/signup/finish',{email:'new@shop.com',code:c,password:'password1'})).status,502);
  assert.equal(users.length,2);
  setPw=()=>null; await post('/signup/finish',{email:'new@shop.com',code:c,password:'brand-new-1'});
  assert.equal(users.length,3);
});
test('codes are six digits', ()=>{ for(let i=0;i<500;i++) assert.match(newResetCode(),/^\d{6}$/); });
test('staging may sign in through Authentik but still not change anyone', ()=>{
  const cfg={ok:true,authOrigin:'https://auth.test',block:new Set(),allow:new Set()}, d=p=>stagingDecide('https://auth.test'+p,cfg).action;
  assert.equal(d('/api/v3/flows/executor/default-authentication-flow/?query='),'pass'); assert.equal(d('/api/v3/core/users/me/'),'pass');
  for(const p of ['/api/v3/core/users/','/api/v3/core/users/1/set_password/','/api/v3/core/users/me/x','/api/v3/flows/executor/default-recovery-flow/']) assert.equal(d(p),'block');
});
test('the login given at sign-in opens that account and no other (tenant-guard.js)', async()=>{
  await cmPut(env, {Id:8, client_name:'Rival', authentik_email:'rival@x.com'});
  const r=await signIn('boss@x.com','old-password');
  const t=r.data?.session_token||r.session_token;
  assert.ok(t, JSON.stringify(r));
  const get=async p=>(await worker.fetch(new Request('https://w.test'+p,{headers:{Authorization:'Bearer '+t}}),env,{waitUntil(){}})).status;
  assert.equal(await get('/nocodb/api/v2/tables/mxl33bg4wi70fqj/records/7'),200);
  assert.equal(await get('/nocodb/api/v2/tables/mxl33bg4wi70fqj/records/8'),403);
  assert.equal(await get('/nocodb/api/v2/tables/mxl33bg4wi70fqj/records'),403);
  assert.equal(await get('/ecom/client?client_id=8'),403);
});
