// 🏔️ KMC: a call saved from any app (POST/PATCH through /nocodb) moves the lead's stage and tells open Inboxes.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from './worker.js';
const LEADS='mvg6rcw0ia5qqrx', env={SESSION_SIGNING_KEY:'s',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'t',ALLOWED_ORIGINS:'https://app.leadvyne.com'};
async function token(cid){
  const body=btoa(JSON.stringify({cid:String(cid),email:'a@kmc.test',exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode('s'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function save(cid,custom,patch){
  const real=globalThis.fetch, lead={Id:41,ClientId:cid,Stage:'human_handover'}, casts=[];
  const client={Id:cid,industry:'tourism',custom_dashboard:custom,authentik_email:'a@kmc.test'};
  globalThis.fetch=async(url,o={})=>{
    const u=String(url);
    if(u.includes('/meta/tables/')) return Response.json({columns:['CallLog','Stage','TravelStatus','TravelStatusAt','TravelStatusBy','TravelStatusLog','TravelFollowUpAt','ReminderDate'].map(title=>({title}))});
    if(u.includes(`/tables/${LEADS}/records`)){
      if(o.method==='PATCH'){ [].concat(JSON.parse(o.body)).forEach(p=>Object.assign(lead,p)); return Response.json({Id:41}); }
      return Response.json(/records\/41/.test(u)?lead:{list:[lead]});
    }
    return Response.json(new RegExp(`/records/${cid}\\b`).test(u)?client:{list:[client]});
  };
  const e={...env,CLIENT_UPDATES:{idFromName:n=>n,get:()=>({fetch:async(_u,o)=>{ casts.push(JSON.parse(o.body)); return new Response('ok'); }})}};
  try{
    const r=await worker.fetch(new Request(`https://w.test/nocodb/api/v2/tables/${LEADS}/records`,{method:'PATCH',headers:{Authorization:'Bearer '+await token(cid),'Content-Type':'application/json'},body:JSON.stringify({Id:41,...patch})}),e,{});
    assert.equal(r.status,200); return {lead,casts};
  }finally{ globalThis.fetch=real; }
}
const CallLog=JSON.stringify([{outcome:'No Answer',at:new Date().toISOString(),by:'a@kmc.test'}]);
test('No Answer → Not Reachable, told live', async()=>{
  const {lead,casts}=await save(71,'kmc',{CallLog});
  assert.equal(lead.TravelStatus,'not_reachable'); assert.equal(JSON.parse(lead.TravelStatusLog)[0].rule,'Call: No Answer');
  assert.ok(casts.some(m=>m.type==='lead_updated'&&m.fields.includes('TravelStatus')&&m.lead_ids[0]===41));
});
test('a stage chosen with the call wins; other clients are untouched', async()=>{
  assert.equal((await save(72,'kmc',{CallLog,TravelStatus:'c_qualified'})).lead.TravelStatus,'c_qualified');
  assert.equal((await save(73,'',{CallLog})).lead.TravelStatus,undefined);
});
// The whole way through the Inbox: tag added → stage saved → the answer already carries the new stage.
test('a tag added in the Inbox or in Leads moves the stage at once; other clients are untouched', async()=>{
  const {sqliteD1}=await import('./umrah-test-env.js'), {chatsV2Ready}=await import('./chats-v2.js');
  for(const [cid,custom] of [[81,'kmc'],[82,'']]){
    const real=globalThis.fetch, lead={Id:41,ClientId:cid,Name:'Asha',Stage:'new'}, casts=[], client={Id:cid,industry:'travel',custom_dashboard:custom,authentik_email:'a@kmc.test'};
    globalThis.fetch=async(url,o={})=>{
      const u=String(url);
      if(u.includes('/meta/tables/')) return Response.json({columns:['CallLog','Stage','Tags','TravelStatus','TravelStatusAt','TravelStatusBy','TravelStatusLog','TravelLostReason','TravelFollowUpAt','ReminderDate'].map(title=>({title}))});
      if(u.includes(`/tables/${LEADS}/records`)){
        if(o.method==='PATCH'){ [].concat(JSON.parse(o.body)).forEach(p=>Object.assign(lead,p)); return Response.json({Id:41}); }
        return Response.json(/records\/41/.test(u)?lead:{list:[lead],pageInfo:{isLastPage:true}});
      }
      return Response.json(new RegExp(`/records/${cid}\\b`).test(u)?client:{list:[client]});
    };
    const e={...env,DB:sqliteD1(),CLIENT_UPDATES:{idFromName:n=>n,get:()=>({fetch:async(_u,o)=>{ casts.push(JSON.parse(o.body)); return new Response('ok'); }})}};
    const h={Authorization:'Bearer '+await token(cid),'Content-Type':'application/json'}, ctx={waitUntil:p=>{ Promise.resolve(p).catch(()=>{}); }};
    try{
      for(const q of readFileSync(new URL('./migrations/0076_lead_messages.sql',import.meta.url),'utf8').replace(/--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean)) await e.DB.prepare(q).run();
      assert.equal(await chatsV2Ready(e),true);
      await e.DB.prepare(`INSERT INTO conversations (lead_id,client_id,name,stage,synced,updated_at,last_message_at) VALUES (41,?2,'Asha','new',1,?1,?1)`).bind(new Date().toISOString(),cid).run();
      const act=async label=>(await worker.fetch(new Request('https://w.test/chats/v2/act',{method:'POST',headers:h,body:JSON.stringify({op:'label_add',ids:[41],args:{label}})}),e,ctx)).json();
      const r=await act('No Answer');
      assert.equal(r.rows?.[0]?.labels,'No Answer',JSON.stringify(r).slice(0,300));
      assert.equal(r.rows[0].board_stage,custom?'not_reachable':'new'); assert.equal(lead.TravelStatus,custom?'not_reachable':undefined);
      if(!custom) continue;
      assert.equal((await act('Interested')).rows[0].board_stage_label,'Qualified');
      const save=Tags=>worker.fetch(new Request(`https://w.test/nocodb/api/v2/tables/${LEADS}/records`,{method:'PATCH',headers:h,body:JSON.stringify({Id:41,Tags})}),e,ctx);
      await save('No Answer, Interested, VIP'); assert.equal(lead.TravelStatus,'c_qualified','old tags do not move it again');
      await save('No Answer, Interested, VIP, Not Interested'); assert.deepEqual([lead.TravelStatus,lead.Stage],['lost','lost']);
      assert.ok(casts.some(m=>m.type==='lead_updated'&&m.fields.includes('TravelStatus')));
    }finally{ globalThis.fetch=real; }
  }
});
