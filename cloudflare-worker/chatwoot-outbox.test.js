// Bot replies Chatwoot couldn't take (no answer, 5xx, 429) are queued in D1 and sent once Chatwoot
// answers again; permanent refusals aren't retried; stale replies are dropped; no reply is sent twice.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineSendChatwootReply } from './worker.js';
import { cwoDrain, cwoHasPending, cwoIsTransient, _resetChatwootOutbox, CWO_MAX_AGE_MS } from './chatwoot-outbox.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const c={Id:7, chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'tok'};
const realFetch=globalThis.fetch;
let env, chatwoot, delivered;
beforeEach(()=>{
  _resetChatwootOutbox(); env={DB:new D1()}; delivered=[]; chatwoot=200;
  globalThis.fetch=async(url, init={})=>{
    if(String(url).startsWith('https://cw.test')){
      if(chatwoot==='throw') throw new Error('network unreachable');
      if(chatwoot===200){ delivered.push(init.body.get('content')); return new Response('{}',{status:200}); }
      return new Response('nope',{status:chatwoot});
    }
    return new Response('{}',{status:200});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });
const drain=(o={})=>cwoDrain(env, {send:(cl,conv,content)=>import('./worker.js').then(m=>m.cwSendText(cl,conv,content)), getClient:async()=>c, ...o});

describe('Chatwoot reply queue', ()=>{
  test('Chatwoot down: the reply is queued (not reported as delivered), then sent when it is back', async()=>{
    chatwoot=502;
    assert.equal(await engineSendChatwootReply(env, c, '7', 'conv1', 'Hello!'), false);
    assert.equal(await cwoHasPending(env, 7), true);
    chatwoot=200;
    const r=await drain({now:Date.now()+2*60*1000});
    assert.equal(r.sent, 1);
    assert.deepEqual(delivered, ['Hello!']);
    assert.equal(await cwoHasPending(env, 7), false);
  });

  test('a network error is queued too', async()=>{
    chatwoot='throw';
    await engineSendChatwootReply(env, c, '7', 'conv1', 'Hi');
    assert.equal(await cwoHasPending(env, 7), true);
  });

  test('a permanent refusal (e.g. 404 conversation gone) is not queued', async()=>{
    chatwoot=404;
    assert.equal(await engineSendChatwootReply(env, c, '7', 'conv1', 'Hi'), false);
    assert.equal(await cwoHasPending(env, 7), false);
  });

  test('still down on retry: kept for later with a longer wait', async()=>{
    chatwoot=503;
    await engineSendChatwootReply(env, c, '7', 'conv1', 'Hi');
    const r=await drain({now:Date.now()+2*60*1000});
    assert.equal(r.retry, 1);
    assert.equal(await cwoHasPending(env, 7), true);
  });

  test('a reply older than 2 hours is dropped, not sent late', async()=>{
    chatwoot=503;
    await engineSendChatwootReply(env, c, '7', 'conv1', 'Hi');
    chatwoot=200;
    let droppedRows=0;
    const r=await drain({now:Date.now()+CWO_MAX_AGE_MS+60*1000, onDropped:async()=>{ droppedRows++; }});
    assert.equal(r.dropped, 1); assert.equal(droppedRows, 1);
    assert.deepEqual(delivered, []);
  });

  test('two drains at once never send the same reply twice', async()=>{
    chatwoot=503;
    await engineSendChatwootReply(env, c, '7', 'conv1', 'Hi');
    chatwoot=200;
    const now=Date.now()+2*60*1000;
    await Promise.all([drain({now}), drain({now})]);
    assert.deepEqual(delivered, ['Hi']);
  });

  test('transient statuses', ()=>{
    for(const s of [0,408,429,500,502,503,504]) assert.equal(cwoIsTransient(s), true, String(s));
    for(const s of [400,401,403,404,422]) assert.equal(cwoIsTransient(s), false, String(s));
  });
});
