// A new lead NocoDB couldn't create (timeout / 5xx / down) is kept in D1 with its messages and
// created by the every-minute drain once NocoDB answers — never lost, never doubled.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { plPark, plParkMessage, plDrain, plPendingCount, plBackoffMs, _resetPendingLeads, PL_FIRST_RETRY_MS, PL_MAX_AGE_MS, PL_MAX_BACKOFF_MS } from './pending-leads.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

let env, nocodb, leads, messages, claims, reports, nextId;
function deps(){
  return {
    async findLead(_e, cid, phone){ if(nocodb!=='up') throw new Error('lookup HTTP 504'); return leads.find(l=>l.ClientId===String(cid)&&l.Phone===phone)?.Id||null; },
    async createLead(_e, body){ if(nocodb!=='up') throw new Error('create HTTP 504'); const l={...body, Id:nextId++}; leads.push(l); return l.Id; },
    async insertMessage(_e, leadId, cid, m){ messages.push({leadId, cid, ...m}); },
    async setClaim(_e, cid, phone, leadId){ claims.push({cid, phone, leadId}); },
    async report(_e, title){ reports.push(title); },
  };
}
beforeEach(()=>{ _resetPendingLeads(); env={DB:new D1()}; nocodb='down'; leads=[]; messages=[]; claims=[]; reports=[]; nextId=500; });
afterEach(()=>{});

describe('pending leads', ()=>{
  test('NocoDB down: lead + messages parked, created with its messages once NocoDB is back', async()=>{
    const t0=Date.now();
    assert.equal(await plPark(env, {ClientId:'9', Phone:'+919567117101', Stage:'new', CreatedVia:'chatwoot'}, {now:t0}), true);
    await plParkMessage(env, 9, '+919567117101', {role:'user', content:'Hi'}, {now:t0});
    await plParkMessage(env, 9, '+919567117101', {role:'assistant', content:'Welcome to Cloudnine!'}, {now:t0});
    assert.equal(await plPendingCount(env, 9), 1);

    // Not due yet.
    let r=await plDrain(env, deps(), {now:t0+1000});
    assert.equal(r.created+r.failed, 0);

    // Due, NocoDB still down → backs off, nothing lost.
    r=await plDrain(env, deps(), {now:t0+PL_FIRST_RETRY_MS});
    assert.equal(r.failed, 1);
    assert.equal(await plPendingCount(env, 9), 1);

    nocodb='up';
    r=await plDrain(env, deps(), {now:t0+60*60*1000});
    assert.equal(r.created, 1);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].Phone, '+919567117101');
    assert.deepEqual(messages.map(m=>[m.leadId, m.role, m.content]), [[500,'user','Hi'],[500,'assistant','Welcome to Cloudnine!']]);
    assert.deepEqual(claims, [{cid:9, phone:'+919567117101', leadId:500}]);
    assert.equal(await plPendingCount(env, 9), 0);
  });

  test('a later attempt for the same customer merges into one row (newer fields win)', async()=>{
    const t0=Date.now();
    await plPark(env, {ClientId:'9', Phone:'+911', Stage:'new'}, {now:t0});
    await plPark(env, {ClientId:'9', Phone:'+911', Name:'Anu', Stage:'qualified', Id:3}, {now:t0});
    assert.equal(await plPendingCount(env, 9), 1);
    nocodb='up';
    await plDrain(env, deps(), {now:t0+PL_FIRST_RETRY_MS});
    assert.equal(leads.length, 1);
    assert.equal(leads[0].Name, 'Anu');
    assert.equal(leads[0].Stage, 'qualified');
    assert.equal(leads[0].Id, 500, 'a parked Id is never sent back');
  });

  test('lead already in NocoDB (late POST landed / next message created it): reused, not doubled', async()=>{
    const t0=Date.now();
    await plPark(env, {ClientId:'9', Phone:'+912'}, {now:t0});
    await plParkMessage(env, 9, '+912', {role:'user', content:'Price?'}, {now:t0});
    leads.push({Id:42, ClientId:'9', Phone:'+912'});
    nocodb='up';
    const r=await plDrain(env, deps(), {now:t0+PL_FIRST_RETRY_MS});
    assert.equal(r.reused, 1);
    assert.equal(leads.length, 1);
    assert.equal(messages[0].leadId, 42);
  });

  test('a message with no parked lead creates the row itself', async()=>{
    const t0=Date.now();
    assert.equal(await plParkMessage(env, 9, '+913', {role:'user', content:'Hello'}, {now:t0}), true);
    nocodb='up';
    await plDrain(env, deps(), {now:t0+PL_FIRST_RETRY_MS});
    assert.equal(leads[0].Phone, '+913');
    assert.equal(leads[0].Stage, 'new');
    assert.equal(messages.length, 1);
  });

  test('stops at the first NocoDB failure, reports once, gives up after 7 days', async()=>{
    const t0=Date.now();
    await plPark(env, {ClientId:'9', Phone:'+91a'}, {now:t0});
    await plPark(env, {ClientId:'9', Phone:'+91b'}, {now:t0});
    let r=await plDrain(env, deps(), {now:t0+PL_FIRST_RETRY_MS});
    assert.equal(r.failed, 1, 'second row not tried while NocoDB is down');
    let t=t0+PL_FIRST_RETRY_MS;
    for(let i=0;i<6;i++){ t+=PL_MAX_BACKOFF_MS; await plDrain(env, deps(), {now:t}); }
    assert.equal(reports.filter(x=>/waiting/.test(x)).length >= 1, true);
    r=await plDrain(env, deps(), {now:t0+PL_MAX_AGE_MS+PL_MAX_BACKOFF_MS});
    assert.equal(r.gaveUp, 1);
  });

  test('backoff doubles and caps at 30 minutes', ()=>{
    assert.equal(plBackoffMs(1), 60000);
    assert.equal(plBackoffMs(2), 120000);
    assert.equal(plBackoffMs(20), PL_MAX_BACKOFF_MS);
  });

  test('without D1 or phone nothing is parked (and nothing throws)', async()=>{
    assert.equal(await plPark({}, {ClientId:'9', Phone:'+91'}), false);
    assert.equal(await plPark(env, {ClientId:'9'}), false);
    assert.equal(await plParkMessage(env, 9, '', {role:'user'}), false);
  });
});

// Through worker.js itself: the real lead-create path parks on a NocoDB failure, and the real
// cron drain creates the lead and files the parked message under it.
describe('pending leads — worker wiring', ()=>{
  const realFetch=globalThis.fetch;
  afterEach(()=>{ globalThis.fetch=realFetch; });
  test('NocoDB 504 on a new chat lead → parked → cron creates it once NocoDB is back', async()=>{
    const w=await import('./worker.js');
    w._resetNcHealth?.();
    const wenv={LEADS_D1_CREATE:'0', DB:new D1(), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
    await wenv.DB.prepare(`CREATE TABLE IF NOT EXISTS lead_create_claims (client_id INTEGER NOT NULL, phone TEXT NOT NULL, lead_id INTEGER, at INTEGER NOT NULL, PRIMARY KEY (client_id, phone))`).run();
    await wenv.DB.prepare(`CREATE TABLE IF NOT EXISTS lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, attachment TEXT, reply_to TEXT, ts TEXT, UNIQUE(lead_id, role, ts))`).run();
    let up=false; const posted=[];
    globalThis.fetch=async(url, init={})=>{
      const u=String(url), m=String(init.method||'GET').toUpperCase();
      if(!u.startsWith('https://nc.test')) return new Response('{}',{status:200});
      if(!up) return new Response('{"msg":"gateway timeout"}',{status:504});
      if(m==='POST' && /\/records$/.test(u.split('?')[0])){ const b=JSON.parse(init.body); posted.push(b); return new Response(JSON.stringify({Id:777}),{status:200}); }
      if(m==='GET' && u.includes('/records')) return new Response(JSON.stringify({list:[], pageInfo:{isLastPage:true}}),{status:200});
      return new Response('{}',{status:200});
    };
    const id=await w.engineCreateLeadOnce(wenv, '9', '+919567117101', {ClientId:'9', Phone:'+919567117101', Stage:'new', CreatedVia:'chatwoot'});
    assert.equal(id, null);
    assert.equal(await plPendingCount(wenv, 9), 1, 'lead parked, not lost');
    await plParkMessage(wenv, 9, '+919567117101', {role:'user', content:'Hi', ts:'2026-12-08T07:19:00.000Z'});

    up=true;
    await wenv.DB.prepare(`UPDATE pending_leads SET next_at=0`).run();
    const r=await w.runPendingLeadsDrain(wenv);
    assert.equal(r.created, 1);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].Phone, '+919567117101');
    const msg=await wenv.DB.prepare(`SELECT lead_id, content FROM lead_messages`).first();
    assert.equal(msg?.lead_id, 777);
    assert.equal(msg?.content, 'Hi');
    const claim=await wenv.DB.prepare(`SELECT lead_id FROM lead_create_claims WHERE client_id=9`).first();
    assert.equal(claim?.lead_id, 777);
    assert.equal(await plPendingCount(wenv, 9), 0);
  });
});
