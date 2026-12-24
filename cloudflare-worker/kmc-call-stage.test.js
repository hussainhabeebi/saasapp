// 🏔️ KMC: a call saved from any app (POST/PATCH through /nocodb) moves the lead's stage and tells open Inboxes.
import {test} from 'node:test';
import assert from 'node:assert/strict';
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
