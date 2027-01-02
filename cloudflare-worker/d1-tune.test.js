// D1 tuning (Admin → Tools → D1 load): the leads account index is built only in the night window,
// dropped at once when switched off; the Chats counters switch reaches chats-v2.js. Lead reads by
// Id use the primary key.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

class St { constructor(db, sql, args=[]){ this.db=db; this.sql=sql; this.args=args; }
  bind(...a){ return new St(this.db, this.sql, a.map(v=>v===undefined?null:v)); }
  async run(){ const x=this.db.prepare(this.sql).run(...this.args); return {meta:{changes:Number(x.changes)}}; }
  async first(){ return this.db.prepare(this.sql).get(...this.args)||null; }
  async all(){ return {results:this.db.prepare(this.sql).all(...this.args)}; } }
class D1 { constructor(){ this.db=new DatabaseSync(':memory:'); } prepare(s){ return new St(this.db, s); } async batch(s){ const o=[]; for(const x of s) o.push(await x.all()); return o; } }
const kv=()=>{ const m=new Map(); return {m, async get(k){ return m.has(k)?m.get(k):null; }, async put(k, v){ m.set(k, String(v)); }, async delete(k){ m.delete(k); }, async list(){ return {keys:[], list_complete:true}; }}; };
const UAE=(h)=>Date.UTC(2026, 11, 27, h-4, 10);   // h o'clock UAE
let env, mod;
beforeEach(async()=>{
  mod=await import('./worker.js'); mod._resetD1Tune();
  env={DB:new D1(), MATRI_CACHE:kv()};
  env.DB.db.exec(`CREATE TABLE leads_d1 (id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, data_json TEXT)`);
});
const built=()=>!!env.DB.db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_leads_d1_client'`).get();

test('the leads account index is built only between 01:00 and 05:00 UAE, once', async()=>{
  assert.equal((await mod._d1TuneNightly(env, UAE(14))).skipped, 'outside the night window');
  assert.equal(built(), false);
  assert.equal((await mod._d1TuneNightly(env, UAE(2))).built, true);
  assert.equal(built(), true);
  assert.equal((await mod._d1TuneNightly(env, UAE(3))).skipped, 'exists');
});

test('switched off: not built (Admin → D1 load drops an existing one at once)', async()=>{
  await mod._d1TuneNightly(env, UAE(2)); assert.equal(built(), true);
  await env.MATRI_CACHE.put('d1tune', JSON.stringify({leads_client_idx:false, chats_fast:true}));
  mod._resetD1Tune();
  assert.equal((await mod._d1TuneNightly(env, UAE(2))).skipped, 'off');
});
