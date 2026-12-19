// The client Sarvam key lives in D1 (client_voice_keys), not NocoDB — NocoDB refused the column,
// so the key half-saved and voice notes never got voice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { voiceKeyGet, voiceKeySet, voiceKeyAttach } from './worker.js';

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database { constructor(){this.db=new DatabaseSync(':memory:');} prepare(sql){return new D1Statement(this.db,sql);} }
// One database for the file, like production's one D1 (the table is created once per isolate).
const env={DB:new D1Database()};

test('no D1 row → the old client value is left as it is', async()=>{
  assert.equal(await voiceKeyGet(env, 9101), null);
  const c=await voiceKeyAttach(env, {Id:9101, sarvam_api_key:'legacy-key-123'});
  assert.equal(c.sarvam_api_key, 'legacy-key-123');
});

test('a saved key is put on the client row', async()=>{
  await voiceKeySet(env, 9102, '  sk_live_abcdef123456  ');
  assert.equal(await voiceKeyGet(env, 9102), 'sk_live_abcdef123456');
  const c=await voiceKeyAttach(env, {Id:9102});
  assert.equal(c.sarvam_api_key, 'sk_live_abcdef123456');
});

test('a removed key wins over an old NocoDB value', async()=>{
  await voiceKeySet(env, 9103, 'sk_live_abcdef123456');
  await voiceKeySet(env, 9103, '');
  const c=await voiceKeyAttach(env, {Id:9103, sarvam_api_key:'old-nocodb-key'});
  assert.equal(c.sarvam_api_key, '');
});
