// nc-copy.js — Phase 6A: changes for the NocoDB backup are sent only in a copy window (nightly /
// weekly / fortnightly at a UAE time, or "Copy now"); outside it nothing is sent.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ncCopySettings, ncCopySaveSettings, ncCopyOpen, ncCopyDue, ncCopyStart, ncCopyTick, ncCopySummaryLine, _ncCopyReset, NC_COPY_WINDOW_MS } from './nc-copy.js';
import { ldDrain, ldEnable, ldBackfillStep, ldServe, ldResetCaches, ldTakeDirty } from './leads-d1.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a.map(v=>v===undefined?null:v));}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){const o=[];for(const x of s)o.push(await x.all());return o;} }
const at=(uae)=>Date.parse(uae+'+04:00');   // a UAE wall-clock time → ms
let env;
beforeEach(()=>{ _ncCopyReset(); ldResetCaches(); ldTakeDirty(); env={DB:new D1(), NC_COPY_MODE:'scheduled'}; });

test('mode: Admin choice, else wrangler NC_COPY_MODE, else live (as before)', async()=>{
  assert.equal((await ncCopySettings({DB:new D1()})).mode, 'live');
  assert.equal((await ncCopySettings(env)).mode, 'scheduled');
  assert.equal((await ncCopySaveSettings(env, {mode:'off'})).mode, 'off');
  await assert.rejects(ncCopySaveSettings(env, {schedule:'hourly'}), /nightly, weekly or fortnightly/);
  const s=await ncCopySaveSettings(env, {mode:'scheduled', schedule:'weekly', time:'02:15'});
  assert.equal(s.schedule, 'weekly'); assert.equal(s.time, '02:15');
});

test('due: past the time (UAE), once per nightly / weekly / fortnightly period', ()=>{
  const s={mode:'scheduled', schedule:'nightly', time:'01:30', window_until:0, last_day:''};
  assert.equal(ncCopyDue(s, at('2026-12-24T01:00:00')), false, 'before 01:30');
  assert.equal(ncCopyDue(s, at('2026-12-24T01:31:00')), true);
  assert.equal(ncCopyDue({...s, last_day:'2026-12-24'}, at('2026-12-24T23:00:00')), false, 'already today');
  assert.equal(ncCopyDue({...s, last_day:'2026-12-23'}, at('2026-12-24T01:31:00')), true);
  assert.equal(ncCopyDue({...s, schedule:'weekly', last_day:'2026-12-20'}, at('2026-12-24T02:00:00')), false);
  assert.equal(ncCopyDue({...s, schedule:'weekly', last_day:'2026-12-17'}, at('2026-12-24T02:00:00')), true);
  assert.equal(ncCopyDue({...s, schedule:'fortnightly', last_day:'2026-12-17'}, at('2026-12-24T02:00:00')), false);
  assert.equal(ncCopyDue({...s, mode:'live'}, at('2026-12-24T02:00:00')), false);
});

test('the window: opens when due, sends each minute, closes when every queue is empty, records the run', async()=>{
  let sent=0, left=3;
  const deps={drainAll:async()=>{ sent++; left=Math.max(0, left-2); }, pending:async()=>({leads:left, modules:0, clients:0, accounts:0})};
  const t0=at('2026-12-24T01:31:00');
  assert.equal(await ncCopyOpen(env, t0), false, 'closed before');
  assert.equal(await ncCopyTick(env, deps, {now:t0}), 'opened');
  assert.equal(await ncCopyOpen(env, t0+1000), true);
  assert.equal(await ncCopyTick(env, deps, {now:t0+60000}), 'closed');
  assert.equal(sent, 2);
  const s=await ncCopySettings(env);
  assert.equal(s.window_until, 0); assert.equal(s.last_stats.total_left, 0); assert.equal(s.last_stats.by, 'schedule');
  _ncCopyReset();
  assert.equal(await ncCopyOpen(env, t0+120000), false, 'closed after');
  assert.equal(await ncCopyTick(env, deps, {now:t0+180000}), null, 'not twice the same night');
  assert.match(ncCopySummaryLine(s, {leads:0}, t0+3600e3), /NocoDB copy \(nightly\): last finished under an hour ago · 0 change/);
});

test('a NocoDB that never empties the queue: the window ends after 4 h and says what was left', async()=>{
  const deps={drainAll:async()=>{}, pending:async()=>({leads:120, modules:0, clients:1, accounts:0})};
  const t0=at('2026-12-24T01:31:00');
  await ncCopyTick(env, deps, {now:t0});
  assert.equal(await ncCopyTick(env, deps, {now:t0+NC_COPY_WINDOW_MS-30000}), 'closed');
  const s=await ncCopySettings(env);
  assert.equal(s.last_stats.expired, true); assert.equal(s.last_stats.total_left, 121);
  assert.match(ncCopySummaryLine(s, {leads:120, clients:1}), /stopped with 121 left · 121 change\(s\) waiting/);
});

test('Copy now opens a window in scheduled or off mode; live needs none', async()=>{
  assert.deepEqual(await ncCopyStart(env), {started:true});
  assert.equal(await ncCopyOpen(env), true);
  assert.deepEqual(await ncCopyStart(env), {already:'running'});
  assert.deepEqual(await ncCopyStart({DB:new D1()}), {already:'live'});
});

test('outside the window a lead edit stays queued (NocoDB not called); in the window it is sent', async()=>{
  const calls=[];
  const rows=[{Id:1, ClientId:7, Name:'A', Phone:'971500000001', Stage:'new', CreatedAt:'2026-11-10', UpdatedAt:'2026-11-10'}];
  const ok=(d, st=200)=>new Response(JSON.stringify(d), {status:st});
  const deps={leadsTable:'leads', copyOpen:(e)=>ncCopyOpen(e), rawFetch:async(e, path, {method='GET', body}={})=>{
    calls.push(method);
    if(path.includes('/meta/')) return ok({columns:[{title:'Id', uidt:'ID'}, {title:'ClientId', uidt:'Number'}, {title:'Name', uidt:'SingleLineText'}, {title:'Phone', uidt:'PhoneNumber'}, {title:'Stage', uidt:'SingleLineText'}, {title:'CreatedAt', uidt:'CreatedTime', system:true}, {title:'UpdatedAt', uidt:'LastModifiedTime', system:true}]});
    if(method==='PATCH'){ for(const x of [].concat(body)) Object.assign(rows.find(r=>r.Id===x.Id), x); return ok([{Id:1}]); }
    return ok({list:rows, pageInfo:{isLastPage:true}});
  }};
  await ldEnable(env, 7, 'x'); await ldBackfillStep(env, deps, 7);
  await ldServe(env, deps, 'api/v2/tables/leads/records', 'PATCH', JSON.stringify({Id:1, Stage:'won'}));
  calls.length=0;
  const r=await ldDrain(env, deps);
  assert.equal(r.skipped, 'scheduled');
  assert.equal(calls.filter(m=>m==='PATCH').length, 0, 'NocoDB not called outside the window');
  assert.equal(rows[0].Stage, 'new');
  await ncCopyStart(env); _ncCopyReset();
  env.DB.db.prepare(`UPDATE leads_d1_outbox SET next_at='2000-01-01T00:00:00.000Z'`).run();
  await ldDrain(env, deps);
  assert.equal(rows[0].Stage, 'won', 'sent in the window');
});
