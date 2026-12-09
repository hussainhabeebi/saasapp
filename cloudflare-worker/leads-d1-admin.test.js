// Admin → ⚡ Fast Leads: "Copy now" switches one account on and copies its leads from NocoDB at once;
// "Retry failed copies" puts copies that gave up while NocoDB was down back in the queue and sends them.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleAdminLeadsD1Action } from './worker.js';
import { ldCreateLocal, ldResetCaches, ldOverview } from './leads-d1.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}
const realFetch=globalThis.fetch;
let db, env, ncLeads, posted;
const act=async(b)=>{ const r=await handleAdminLeadsD1Action(new Request('https://w.test/admin/leads-d1-action', {method:'POST', body:JSON.stringify(b)}), env); return {status:r.status, data:await r.json()}; };
beforeEach(()=>{
  ldResetCaches(); db=new DatabaseSync(':memory:');
  env={DB:d1(db), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  ncLeads=[{Id:1, ClientId:9, Name:'A', Phone:'911'}, {Id:2, ClientId:9, Name:'B', Phone:'912'}]; posted=[];
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    const ok=d=>new Response(JSON.stringify(d), {status:200, headers:{'Content-Type':'application/json'}});
    if(url.includes('/meta/tables/')) return ok({columns:[{title:'Id', uidt:'ID'}, {title:'ClientId', uidt:'Number'}, {title:'Name', uidt:'SingleLineText'}, {title:'Phone', uidt:'PhoneNumber'}]});
    if(method==='POST'){ const b=JSON.parse(init.body); posted.push(b); return ok({Id:b.Id}); }
    if(/records\/\d+/.test(url)) return new Response('{}', {status:404});
    if(url.includes('/records')){ const w=decodeURIComponent(url); return ok({list:w.includes('(ClientId,eq,9)')&&w.includes('(Id,gt,0)')?ncLeads:[], pageInfo:{isLastPage:true}}); }
    return ok({});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

test('Copy now: switches the account on and copies its leads from NocoDB straight away', async()=>{
  const {status, data}=await act({action:'copy', client_id:9});
  assert.equal(status, 200);
  assert.equal(data.done, true);
  assert.equal(data.leads, 2);
  const o=await ldOverview(env, [9, 10]);
  assert.equal(o.accounts.find(a=>a.client_id===9).state, 'copied');
  assert.equal(o.accounts.find(a=>a.client_id===10).state, 'not started', 'only the account clicked');
});

test('Retry failed copies: a lead that gave up while NocoDB was down is sent again; overview lists failures', async()=>{
  const a=await ldCreateLocal(env, {ClientId:'9', Phone:'919800000001', Name:'Stuck'});
  db.prepare(`UPDATE leads_d1_outbox SET status='failed', tries=12, last_error='NocoDB 400: {"error":"ERR_DATABASE_OP_FAILED"}'`).run();
  const before=await ldOverview(env, [9]);
  assert.equal(before.failed[0].lead_id, a.Id);
  const {data}=await act({action:'retry'});
  assert.equal(data.requeued, 1);
  assert.equal(data.pushed, 1);
  assert.equal(posted[0].Id, a.Id);
  assert.equal((await ldOverview(env, [9])).failed.length, 0);
});

test('bad requests are refused', async()=>{
  assert.equal((await act({action:'copy'})).status, 400);
  assert.equal((await act({action:'nope'})).status, 400);
});

test('a lead delete still going to NocoDB is listed with the misses (and still goes there); Clear empties the list', async()=>{
  const { ldServe, ldOverview } = await import('./leads-d1.js');
  const deps={leadsTable:'mvg6rcw0ia5qqrx', rawFetch:async()=>new Response('{}')};
  const r=await ldServe(env, deps, 'api/v2/tables/mvg6rcw0ia5qqrx/records', 'DELETE', JSON.stringify([{Id:5}]));
  assert.equal(r, null, 'not answered here: goes to NocoDB as before');
  let o=await ldOverview(env, []);
  assert.equal(o.misses.length, 1);
  assert.match(o.misses[0].reason, /^DELETE records/);
  const c=await act({action:'clear-misses'});
  assert.equal(c.data.cleared, 1);
  o=await ldOverview(env, []);
  assert.equal(o.misses.length, 0);
});

test('overview groups why copies wait or failed, numbers taken out so one cause is one line', async()=>{
  const { ldCreateLocal, ldOverview } = await import('./leads-d1.js');
  const a=await ldCreateLocal(env, {ClientId:'9', Phone:'91980001', Name:'A'});
  const b=await ldCreateLocal(env, {ClientId:'9', Phone:'91980002', Name:'B'});
  await ldCreateLocal(env, {ClientId:'9', Phone:'91980003', Name:'C'});
  db.prepare(`UPDATE leads_d1_outbox SET status='failed', last_error='NocoDB already has lead 4521 for this phone — merge D1 lead '||lead_id||' into it' WHERE lead_id IN (?,?)`).run(a.Id, b.Id);
  const o=await ldOverview(env, [9]);
  const failed=o.why.find(w=>w.status==='failed');
  assert.equal(failed.n, 2);
  assert.equal(failed.op, 'create');
  assert.match(failed.why, /NocoDB already has lead # for this phone/);
  assert.equal(o.why.find(w=>w.status==='pending').why, 'not tried yet');
});
