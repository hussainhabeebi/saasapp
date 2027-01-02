// Airindia: unknown questions. The first is silent; from the second, 60 s later (shortened here),
// unless a teammate replied in the chat, one short message with the assigned teammate's WhatsApp
// link — once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineHandleAirIndia } from './worker.js';
import { airStaffLinkText } from './airindia-flow.js';

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database { constructor(){this.db=new DatabaseSync(':memory:');this.db.exec(`CREATE TABLE lead_messages (lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT, sender_type TEXT)`);} prepare(sql){return new D1Statement(this.db,sql);} }

function harness(){
  const env={DB:new D1Database(),GEMINI_API_KEY:'k',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',AIRINDIA_STAFF_WAIT_MS:30};
  const meta=[],cw=[];
  const lead={Id:501,ClientId:'7',Phone:'+919207438717',Owner:'saheer@tripcod.com',Stage:'new'};
  const fetchStub=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com'))return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({known:false,answer:'',topic:'',book:false,agent:false})}]}}]});
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[lead],pageInfo:{isLastPage:true}});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){const b=opts.body;cw.push(typeof b==='string'?b:(b?.get?String(b.get('content')||''):''));return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  const c={Id:7,industry:'travel',client_name:'Tripcod Travels and Solutions',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,lt_airindia_smart_options:false,
    team_whatsapp:JSON.stringify({'saheer@tripcod.com':'+971 52 931 9100'}),team_names:JSON.stringify({'saheer@tripcod.com':'Saheer K'}),
    chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
  return {env,meta,cw,c,fetchStub,state:{convId:'88',stage:'new',leadId:501,lead}};
}

test('the message is short and human', ()=>{
  assert.equal(airStaffLinkText('Saheer K'), 'Sorry for the wait 🙏 Saheer from our team can help you with this — chat directly 👇');
  assert.equal(airStaffLinkText('a@b.com'), 'Sorry for the wait 🙏 Our team can help you with this — chat directly 👇');
});

test('two unknown questions, no staff reply → the assigned teammate\'s WhatsApp link, once', async()=>{
  const h=harness(),realFetch=globalThis.fetch;globalThis.fetch=h.fetchStub;
  try{
    const phone='+919207438717';
    let r=await engineHandleAirIndia(h.env,h.c,7,h.state,phone,'','Air Tomb Kalba Farm details please','text');
    assert.deepEqual(r,{silent:true,reason:'not-in-scope'});
    assert.equal(h.meta.length,0,'first unknown: silent');
    r=await engineHandleAirIndia(h.env,h.c,7,h.state,phone,'','Please send air tomb kalba farm details','text');
    assert.deepEqual(r,{silent:true,reason:'not-in-scope'});
    const cta=h.meta.find(m=>m.interactive?.type==='cta_url')?.interactive;
    assert.ok(cta,'link sent after the wait');
    assert.equal(cta.body.text,'Sorry for the wait 🙏 Saheer from our team can help you with this — chat directly 👇');
    assert.equal(cta.action.parameters.display_text,'Chat with Saheer');
    assert.match(cta.action.parameters.url,/^https:\/\/wa\.me\/971529319100\?text=/);
    assert.ok(h.cw.some(b=>/Saheer K's WhatsApp link/.test(b)),'private note for the team');
    // A third unknown question: silent, no second link.
    const n=h.meta.length;
    await engineHandleAirIndia(h.env,h.c,7,h.state,phone,'','and desert safari timings?','text');
    assert.equal(h.meta.length,n);
  }finally{globalThis.fetch=realFetch;}
});

test('a teammate replied within the minute → nothing sent', async()=>{
  const h=harness(),realFetch=globalThis.fetch;globalThis.fetch=h.fetchStub;
  try{
    const phone='+919207438718';
    await engineHandleAirIndia(h.env,h.c,7,h.state,phone,'','Air Tomb Kalba Farm details please','text');
    // The teammate's reply lands in the chat while the bot waits.
    const env={...h.env,AIRINDIA_STAFF_WAIT_MS:60};
    setTimeout(()=>h.env.DB.db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type) VALUES (501,7,'assistant','Hi, Saheer here',?, 'agent')`).run(new Date().toISOString()),10);
    await engineHandleAirIndia(env,h.c,7,h.state,phone,'','Please send air tomb kalba farm details','text');
    assert.equal(h.meta.filter(m=>m.interactive?.type==='cta_url').length,0);
  }finally{globalThis.fetch=realFetch;}
});

test('the customer carries on with the flow before the minute is up → nothing sent', async()=>{
  const h=harness(),realFetch=globalThis.fetch;globalThis.fetch=h.fetchStub;
  try{
    const phone='+919207438719';
    await engineHandleAirIndia(h.env,h.c,7,h.state,phone,'','Air Tomb Kalba Farm details please','text');
    const env={...h.env,AIRINDIA_STAFF_WAIT_MS:60};
    const p=engineHandleAirIndia(env,h.c,7,h.state,phone,'','Please send air tomb kalba farm details','text');
    setTimeout(()=>engineHandleAirIndia(h.env,h.c,7,h.state,phone,'','AIR:booking','text'),10);
    await p;
    assert.equal(h.meta.filter(m=>m.interactive?.type==='cta_url').length,0);
  }finally{globalThis.fetch=realFetch;}
});

test('the 60-second wait runs on the client\'s Durable Object alarm, beside the message buffers', async()=>{
  const { ClientUpdatesHub } = await import('./worker.js');
  const store=new Map();let alarmAt=null;
  const state={storage:{get:async k=>store.get(k),put:async(k,v)=>{if(typeof k==='object'){for(const [a,b] of Object.entries(k))store.set(a,b);}else store.set(k,v);},setAlarm:async t=>{alarmAt=t;}},getWebSockets:()=>[]};
  const hub=new ClientUpdatesHub(state,{});
  const due=Date.now()+60000;
  const r=await hub.fetch(new Request('https://internal/later',{method:'POST',body:JSON.stringify({kind:'air_staff_link',key:'air_staff:+91',dueAt:due,payload:{clientId:'7'}})}));
  assert.equal(r.status,200);
  assert.equal(alarmAt,due);
  assert.equal(Object.keys(store.get('laterJobs')).length,1);
  // A newer job for the same chat replaces the older one.
  await hub.fetch(new Request('https://internal/later',{method:'POST',body:JSON.stringify({kind:'air_staff_link',key:'air_staff:+91',dueAt:due+5000,payload:{clientId:'7'}})}));
  assert.equal(Object.keys(store.get('laterJobs')).length,1);
  assert.equal(alarmAt,due+5000);
  // Not due yet: the alarm keeps it and re-arms.
  await hub.alarm();
  assert.equal(Object.keys(store.get('laterJobs')).length,1);
  // Due: it runs (no client found here, so nothing is sent) and is removed.
  store.get('laterJobs')['air_staff:+91'].dueAt=Date.now()-1;
  await hub.alarm();
  assert.equal(Object.keys(store.get('laterJobs')).length,0);
});
