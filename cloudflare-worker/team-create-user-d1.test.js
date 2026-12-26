// User Management → Create login while NocoDB is down: the teammate is written to the D1 copy
// first (clients-d1.js pending-write queue), login finds them from the copy, and the queued save
// reaches NocoDB once it answers again. D1 in memory, NocoDB and Authentik stubbed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth, handleTeamCreateUser, handleTeamCheckUser } from './worker.js';
import { cmPut, cmGet, cmByEmail, cmPending, _resetClientsMirror } from './clients-d1.js';

// The every-minute job (it sends client saves that wait for NocoDB — reads no longer do, Phase 5C).
async function minuteCron(env){ const ps=[]; await worker.scheduled({cron:'* * * * *'}, env, {waitUntil:p=>ps.push(p)}).catch(()=>{}); await Promise.allSettled(ps); }

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

let env, nocodb, client, patches, users;
const realFetch=globalThis.fetch;
async function session(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SIGNING_KEY), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function call(handler, path, payload){
  const req=new Request('https://w.test'+path, {method:'POST', headers:{Authorization:'Bearer '+await session(7, 'boss@x.com')}, body:JSON.stringify(payload)});
  const r=await handler(req, env);
  return {status:r.status, data:await r.json()};
}
beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth(); nocodb='up'; patches=[]; users=[];
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', AUTHENTIK_BASE:'https://auth.test', AUTHENTIK_API_TOKEN:'ak'};
  client={Id:7, client_name:'Acme', authentik_email:'boss@x.com', team_emails:'', team_names:'{}'};
  await cmPut(env, {...client});
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const body=init.body?JSON.parse(init.body):null;
    const ok=(d,status=200)=>new Response(JSON.stringify(d),{status});
    if(url==='https://auth.test/application/o/userinfo/') return ok({email:init.headers.Authorization.slice(7)});
    if(url.startsWith('https://nc.test')){
      if(nocodb==='down') return ok({msg:'bad gateway'},502);
      if(method==='PATCH'){ patches.push(body); Object.assign(client, body); return ok({}); }
      if(url.endsWith('/records/7')) return ok(client);
      if(url.includes('authentik_email,eq,boss')) return ok({list:[client]});
      if(url.includes('team_emails') && client.team_emails.includes('anjali')) return ok({list:[client]});
      return ok({list:[], columns:[]});
    }
    let m;
    if((m=url.match(/\/core\/users\/\?email=(.*)$/))) return ok({results:users.filter(u=>u.email===decodeURIComponent(m[1]))});
    if((m=url.match(/\/core\/users\/\?username=(.*)$/))) return ok({results:users.filter(u=>u.username===decodeURIComponent(m[1]))});
    if(url==='https://auth.test/api/v3/core/users/' && method==='POST'){ const u={pk:99, ...body}; users.push(u); return ok(u, 201); }
    if(url.endsWith('/set_password/')) return ok({});
    return ok({}, 404);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

describe('create login while NocoDB is down', ()=>{
  test('the email check answers from the D1 copy instead of "Account lookup unavailable"', async()=>{
    nocodb='down';
    const {status, data}=await call(handleTeamCheckUser, '/team/check-user', {email:'anjali@x.com'});
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.email.status, 'new');
  });

  test('the user is written to D1 first, signs in from it, and reaches NocoDB once it is back', async()=>{
    nocodb='down';
    const {status, data}=await call(handleTeamCreateUser, '/team/create-user', {name:'Anjali', email:'anjali@x.com', password:'longenough1'});
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal((await cmGet(env, 7)).team_emails, 'anjali@x.com');
    assert.equal((await cmByEmail(env, 'anjali@x.com'))?.Id, 7);
    assert.ok((await cmPending(env, 7))?.team_emails, 'queued for NocoDB');
    assert.equal(client.team_emails, '', 'NocoDB not changed yet');

    // NocoDB back: the new teammate signs in to the right account (no duplicate), and the queue is sent.
    nocodb='up'; _resetNcHealth();
    const r=await worker.fetch(new Request('https://w.test/session/exchange',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({access_token:'anjali@x.com'})}),env,{});
    const d=await r.json();
    assert.equal(r.status, 200, JSON.stringify(d));
    assert.equal(d.client_id, '7');
    await minuteCron(env);   // sends the queued save (sign-in no longer waits on NocoDB)
    assert.equal(client.team_emails, 'anjali@x.com');
    assert.equal(await cmPending(env, 7), null, 'queue cleared');
  });

  test('NocoDB up: saved straight through, nothing left queued', async()=>{
    const {status}=await call(handleTeamCreateUser, '/team/create-user', {name:'Anjali', email:'anjali@x.com', password:'longenough1'});
    assert.equal(status, 200);
    assert.equal(client.team_emails, 'anjali@x.com');
    assert.equal(await cmPending(env, 7), null);
  });
});
