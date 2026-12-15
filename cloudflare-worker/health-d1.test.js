// Phase 5A — health checks match D1. An account whose leads and settings live in D1 is not told
// "data may not be saved — contact support" (and emailed a critical) when NocoDB, now only its
// background copy, doesn't answer: that goes to the Leadvyne team. Lead checks read D1.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { runHealthChecks, _resetNcHealth } from './worker.js';
import { cmPut, _resetClientsMirror } from './clients-d1.js';
import { ldEnsure, ldResetCaches } from './leads-d1.js';

class St { constructor(db, sql, args=[]){ this.db=db; this.sql=sql; this.args=args; }
  bind(...a){ return new St(this.db, this.sql, a.map(v=>v===undefined?null:v)); }
  async run(){ const r=this.db.prepare(this.sql).run(...this.args); return {success:true, meta:{last_row_id:Number(r.lastInsertRowid), changes:r.changes}}; }
  async first(){ return this.db.prepare(this.sql).get(...this.args)||null; }
  async all(){ return {results:this.db.prepare(this.sql).all(...this.args)}; } }
class D1 { constructor(){ this.db=new DatabaseSync(':memory:'); } prepare(s){ return new St(this.db, s); } async batch(s){ const o=[]; for(const x of s) o.push(await x.all()); return o; } }

const realFetch=globalThis.fetch;
let env, ncDown;
const C={Id:7, client_name:'Aiingo', authentik_email:'a@x.com'};
beforeEach(async()=>{
  _resetClientsMirror(); _resetNcHealth(); ldResetCaches(); ncDown=true;
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
  globalThis.fetch=async(url)=>{
    if(String(url).startsWith('https://nc.test')) return ncDown?new Response('{"msg":"unavailable"}', {status:503}):new Response(JSON.stringify({Id:7, list:[], pageInfo:{isLastPage:true}}));
    return new Response('{}', {status:404});
  };
  await cmPut(env, {...C});
  await ldEnsure(env);
  const now=new Date().toISOString();
  env.DB.db.prepare(`INSERT INTO leads_d1_clients (client_id, enabled_at, backfill_done_at) VALUES (7, ?, ?)`).run(now, now);
  const ins=(id, phone, owner)=>env.DB.db.prepare(`INSERT INTO leads_d1 (id, client_id, phone, created_at, updated_at, data_json, has_big) VALUES (?,?,?,?,?,?,0)`).run(id, 7, phone, now, now, JSON.stringify({Id:id, ClientId:7, Phone:phone, Owner:owner, Stage:'new', CreatedAt:now, UpdatedAt:now}));
  ins(1, '+971 50 111 2222', 'sara@x.com'); ins(2, '971501112222', ''); ins(3, '971509998888', 'sara@x.com');
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

const byKey=rs=>Object.fromEntries(rs.map(r=>[r.key, r]));

test('NocoDB down for an account on D1: Database Connectivity is OK with a note, not a critical', async()=>{
  const rs=byKey(await runHealthChecks(env, {...C}, {keys:['db_connectivity']}));
  assert.equal(rs.db_connectivity.status, 'ok');
  assert.match(rs.db_connectivity.detail, /Backup copy not answering right now \(HTTP 503\) — your data is saved/);
  assert.doesNotMatch(rs.db_connectivity.detail, /CRM database/);
});

test('an account not on D1 yet: NocoDB down is still critical for it', async()=>{
  env.DB.db.prepare(`UPDATE leads_d1_clients SET backfill_done_at=NULL`).run();
  const rs=byKey(await runHealthChecks(env, {...C}, {keys:['db_connectivity']}));
  assert.equal(rs.db_connectivity.status, 'fail');
});

test('lead checks run from D1 with NocoDB down — no more "Not tested"', async()=>{
  const rs=byKey(await runHealthChecks(env, {...C}, {keys:['crm_lead_creation', 'crm_lead_assignment', 'crm_contacts', 'crm_reports', 'db_duplicates', 'db_copy_queue']}));
  assert.notEqual(rs.crm_contacts.status, 'off', rs.crm_contacts.detail);
  assert.match(rs.crm_contacts.detail, /3 most recent contact/);
  assert.match(rs.crm_lead_assignment.detail, /2 of 3 new lead\(s\) assigned/);
  assert.match(rs.db_duplicates.detail, /1 phone number\(s\) appear on 2 leads/, 'phone formats normalised');
  assert.equal(rs.db_copy_queue.status, 'ok');
  assert.match(rs.db_copy_queue.detail, /Everything is copied/);
});

test('Backup Copy shows saves waiting as information, never a failure', async()=>{
  const now=new Date(Date.now()-3600e3).toISOString();
  env.DB.db.prepare(`INSERT INTO leads_d1_outbox (lead_id, client_id, op, fields_json, next_at, created_at) VALUES (1, 7, 'patch', '{}', ?, ?)`).run(now, now);
  env.DB.db.prepare(`INSERT INTO leads_d1_outbox (lead_id, client_id, op, fields_json, next_at, created_at, status) VALUES (2, 7, 'patch', '{}', ?, ?, 'failed')`).run(now, now);
  const rs=byKey(await runHealthChecks(env, {...C}, {keys:['db_copy_queue']}));
  assert.equal(rs.db_copy_queue.status, 'ok');
  assert.match(rs.db_copy_queue.detail, /Your data is saved · 1 save\(s\) waiting to be copied \(oldest .*\) · 1 the Leadvyne team is looking at/);
});
