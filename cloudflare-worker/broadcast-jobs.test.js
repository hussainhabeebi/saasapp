import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { bcMobileNumber, bcjCreate, bcjRunDue, bcjSetStatus, bcjGet, bcjProblems, bcjVars, bcjFill, _resetBroadcastJobs } from './broadcast-jobs.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

describe('valid mobile numbers', ()=>{
  test('local numbers get the default country code and must be a mobile', ()=>{
    assert.equal(bcMobileNumber('98765 43210','91'), '919876543210');
    assert.equal(bcMobileNumber('098765 43210','91'), '919876543210');
    assert.equal(bcMobileNumber('0484 2345678','91'), '');           // landline
    assert.equal(bcMobileNumber('3909 6202','973'), '97339096202');   // Bahrain mobile
    assert.equal(bcMobileNumber('1723 4567','973'), '');              // Bahrain landline
  });
  test('international numbers are checked against their country', ()=>{
    assert.equal(bcMobileNumber('+971 50 123 4567','91'), '971501234567');
    assert.equal(bcMobileNumber('+971 4 123 4567','91'), '');          // Dubai landline
    assert.equal(bcMobileNumber('919876543210','91'), '919876543210');
    assert.equal(bcMobileNumber('91987654321','91'), '');              // one digit short
    assert.equal(bcMobileNumber('0091 9876543210','91'), '919876543210');
    assert.equal(bcMobileNumber('+44 7700 900123','91'), '447700900123');
    assert.equal(bcMobileNumber('+49 151 23456789','91'), '4915123456789'); // country with no rule: length only
  });
  test('junk is rejected', ()=>{
    for(const p of ['', 'abc', '12345', 'ig:123456789012', '9999999999', '+91 0000000000', '1234567890123456']) assert.equal(bcMobileNumber(p,'91'), '', p);
  });
});

test('personalised variables and body text', ()=>{
  const v=bcjVars(['{{name}}','Gold {{product}}'], true, {name:'Asha', product:'Dubai'});
  assert.deepEqual(v, ['Asha','Gold Dubai']);
  assert.deepEqual(bcjVars(['{{name}}'], false, {name:'Asha'}), ['{{name}}']);
  assert.equal(bcjFill('Hi {{1}}, {{2}} is here. Bye {{1}}', v), 'Hi Asha, Gold Dubai is here. Bye Asha');
});

describe('batched sending', ()=>{
  let env, sentTo, now;
  const deps=(over={})=>({getClient:async()=>({Id:7}), makeSender:async()=>async(it)=>{ sentTo.push(it.phone); return {ok:true}; }, sleep:null, ...over});
  const leads=n=>Array.from({length:n},(_,i)=>({lead_id:i+1, name:'L'+i, phone:'9'+String(800000000+i), conv_id:''}));
  beforeEach(()=>{ _resetBroadcastJobs(); env={DB:new D1()}; sentTo=[]; now=Date.now(); });

  test('invalid and duplicate numbers are skipped when the job is created', async()=>{
    const r=await bcjCreate(env, {clientId:7, input:{template:{name:'t'}, recipients:[
      {lead_id:1, phone:'9876543210'}, {lead_id:2, phone:'+91 98765 43210'}, {lead_id:3, phone:'12345'}, {lead_id:4, phone:''}, {lead_id:5, phone:'9123456789'}]}});
    assert.equal(r.job.total, 2); assert.equal(r.job.skipped, 3);
    const probs=await bcjProblems(env, 7, r.job.id);
    assert.deepEqual(probs.map(p=>p.error).sort(), ['Duplicate number','Not a valid mobile number','Not a valid mobile number']);
  });
  test('no valid number at all is refused', async()=>{
    const r=await bcjCreate(env, {clientId:7, input:{template:{name:'t'}, recipients:[{lead_id:1, phone:'123'}]}});
    assert.match(r.error, /valid mobile/);
  });

  test('600 leads go out as 250 + 250 + 100 with a 5-minute break between batches', async()=>{
    const {job}=await bcjCreate(env, {clientId:7, input:{template:{name:'t'}, recipients:leads(600)}, now});
    assert.equal(job.batches_total, 3);
    await bcjRunDue(env, deps(), {now});
    assert.equal(sentTo.length, 250);
    let j=await bcjGet(env, 7, job.id);
    assert.equal(j.status, 'running'); assert.equal(j.sent, 250); assert.equal(j.batches_done, 1);
    assert.ok(j.next_at>=Date.now()+4.9*60000, 'next batch is about 5 minutes away');
    // A cron tick before the break is over sends nothing.
    await bcjRunDue(env, deps(), {now:Date.now()+60000});
    assert.equal(sentTo.length, 250);
    await bcjRunDue(env, deps(), {now:Date.now()+5*60000+1000});
    assert.equal(sentTo.length, 500);
    await bcjRunDue(env, deps(), {now:Date.now()+10*60000+2000});
    assert.equal(sentTo.length, 600);
    j=await bcjGet(env, 7, job.id);
    assert.equal(j.status, 'done'); assert.equal(j.sent, 600); assert.equal(j.pending, 0);
    assert.equal(new Set(sentTo).size, 600, 'nobody gets it twice');
  });

  test('a running batch is not picked up twice', async()=>{
    const {job}=await bcjCreate(env, {clientId:7, input:{template:{name:'t'}, recipients:leads(30)}, now});
    let release; const gate=new Promise(r=>release=r);
    const slow=deps({makeSender:async()=>async(it)=>{ await gate; sentTo.push(it.phone); return {ok:true}; }});
    const first=bcjRunDue(env, slow, {now});
    await new Promise(r=>setTimeout(r,20));
    const second=await bcjRunDue(env, slow, {now:now+1000});
    assert.equal(second.jobs, 0);
    release(); await first;
    assert.equal(sentTo.length, 30);
    assert.equal((await bcjGet(env, 7, job.id)).status, 'done');
  });

  test('failed sends are counted and listed; a missing-credentials error pauses the job', async()=>{
    const {job}=await bcjCreate(env, {clientId:7, input:{template:{name:'t'}, recipients:leads(10)}, now});
    let n=0;
    const flaky=deps({makeSender:async()=>async(it)=>{ n++; if(n===2) return {ok:false, error:'Meta: invalid number'}; if(n===4) return {ok:false, fatal:true, error:'WhatsApp API not connected'}; sentTo.push(it.phone); return {ok:true}; }});
    await bcjRunDue(env, flaky, {now});
    const j=await bcjGet(env, 7, job.id);
    assert.equal(j.status, 'paused'); assert.equal(j.sent, 2); assert.equal(j.failed, 1); assert.equal(j.pending, 7);
    assert.match(j.last_error, /not connected/);
    assert.equal((await bcjProblems(env, 7, job.id))[0].error, 'Meta: invalid number');
    // Resume after fixing it: the rest go out, the one that hit the error included.
    await bcjSetStatus(env, 7, job.id, 'resume');
    await bcjRunDue(env, deps(), {now:Date.now()+1000});
    const k=await bcjGet(env, 7, job.id);
    assert.equal(k.status, 'done'); assert.equal(k.sent, 9); assert.equal(k.failed, 1);
  });

  test('pause and cancel stop further batches; another client cannot touch the job', async()=>{
    const {job}=await bcjCreate(env, {clientId:7, input:{template:{name:'t'}, recipients:leads(300)}, now});
    assert.equal((await bcjSetStatus(env, 8, job.id, 'pause')).status, 404);
    await bcjSetStatus(env, 7, job.id, 'pause');
    await bcjRunDue(env, deps(), {now:Date.now()+1000});
    assert.equal(sentTo.length, 0);
    await bcjSetStatus(env, 7, job.id, 'cancel');
    await bcjRunDue(env, deps(), {now:Date.now()+1000});
    assert.equal(sentTo.length, 0);
    assert.equal((await bcjGet(env, 7, job.id)).status, 'cancelled');
    assert.match((await bcjSetStatus(env, 7, job.id, 'resume')).error, /cancelled/);
  });
});

describe('worker sender (bcjMakeSender)', ()=>{
  const realFetch=globalThis.fetch;
  let calls;
  beforeEach(()=>{ calls=[]; globalThis.fetch=async(url, init={})=>{ calls.push({url:String(url), body:init.body?JSON.parse(init.body):null}); return new Response('{"messages":[{"id":"m1"}]}',{status:200}); }; });
  const withFetch=async fn=>{ try{ await fn(); } finally{ globalThis.fetch=realFetch; } };
  const c={Id:7, wa_token:'tok', wa_phone_id:'111', waba_id:'222', chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'cwtok'};
  const p={template:{name:'offer', language:'en', category:'MARKETING'}, body_text:'Hi {{1}}', vars:['{{name}}'], personalize:true};
  const env={DB:new D1()};

  test('a lead with a conversation goes through Chatwoot, personalised', ()=>withFetch(async()=>{
    const { bcjMakeSender }=await import('./worker.js');
    const send=await bcjMakeSender(env, c, p);
    assert.deepEqual(await send({lead_id:0, name:'Asha', phone:'919876543210', conv_id:'55'}), {ok:true});
    const cw=calls.find(x=>x.url.startsWith('https://cw.test'));
    assert.match(cw.url, /conversations\/55\/messages/);
    assert.equal(cw.body.content, 'Hi Asha');
    assert.deepEqual(cw.body.template_params.processed_params, {1:'Asha'});
  }));
  test('a lead with no conversation goes straight to Meta by number', ()=>withFetch(async()=>{
    const { bcjMakeSender }=await import('./worker.js');
    const send=await bcjMakeSender(env, c, p);
    assert.deepEqual(await send({lead_id:0, name:'Ravi', phone:'919876543210', conv_id:''}), {ok:true});
    const m=calls.find(x=>x.url.includes('graph.facebook.com'));
    assert.match(m.url, /\/111\/messages$/);
    assert.equal(m.body.to, '919876543210');
    assert.deepEqual(m.body.template.components, [{type:'body', parameters:[{type:'text', text:'Ravi'}]}]);
  }));
  test('no WhatsApp credentials: fatal, so the job pauses', ()=>withFetch(async()=>{
    const { bcjMakeSender }=await import('./worker.js');
    const send=await bcjMakeSender(env, {Id:7}, p);
    const r=await send({lead_id:0, name:'Ravi', phone:'919876543210', conv_id:''});
    assert.equal(r.fatal, true);
    assert.match(r.error, /Settings → Channels/);
  }));
});
