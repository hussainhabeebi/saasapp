// 🧾 KMC: a quotation from the Inbox, the whole way through the Worker with WhatsApp's own API answering.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqliteD1} from './umrah-test-env.js';
import {chatsV2Ready} from './chats-v2.js';
import worker from './worker.js';
const LEADS='mvg6rcw0ia5qqrx', ME='a@kmc.test';
async function token(cid){
  const body=btoa(JSON.stringify({cid:String(cid),email:ME,exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode('s'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function run(t,cid,hoursSinceReply,{template='APPROVED'}={}){
  const real=globalThis.fetch; t.after(()=>{ globalThis.fetch=real; });
  const lead={Id:41,ClientId:cid,Name:'Anu',Phone:'919847000001',Stage:'new',TravelStatus:'c_qualified'}, wa=[], trips=[], store=new Map();
  const client={Id:cid,industry:'tourism',custom_dashboard:'kmc',authentik_email:ME,wa_token:'tok',wa_phone_id:'555',waba_id:'777',ta_table_ids:JSON.stringify({bookings:'tb',packages:'tp'})};
  globalThis.fetch=async(url,o={})=>{
    const u=String(url?.url||url);
    if(u.includes('graph.facebook.com')){
      if(u.includes('/media')) return Response.json({id:'m1'});
      if(u.includes('/messages')){ wa.push(JSON.parse(o.body)); return Response.json({messages:[{id:'wamid.1'}]}); }
      if(u.includes('message_templates')) return Response.json({data:[{name:'leadvyne_quotation_link',language:'en',status:template},{name:'leadvyne_itinerary_link',language:'en',status:template}]});
      return Response.json({});
    }
    if(u.includes('/meta/tables/')) return Response.json({columns:['Stage','LastMsgAt','TravelStatus','TravelStatusAt','TravelStatusBy','TravelStatusLog','TravelFollowUpAt','ReminderDate'].map(title=>({title}))});
    if(u.includes('/tables/tb/')){ if(o.method==='POST') trips.push(JSON.parse(o.body)); return Response.json({Id:1,list:[]}); }
    if(u.includes('/tables/tp/')) return Response.json({list:[{Id:3,name:'Hampta Pass',sell_price:9000}]});
    if(u.includes(`/tables/${LEADS}/records`)){
      if(o.method==='PATCH'){ [].concat(JSON.parse(o.body)).forEach(p=>Object.assign(lead,p)); return Response.json({Id:41}); }
      return Response.json(/records\/41/.test(u)?lead:{list:[lead],pageInfo:{isLastPage:true}});
    }
    return Response.json(new RegExp(`/records/${cid}\\b`).test(u)?client:{list:[client]});
  };
  const env={SESSION_SIGNING_KEY:'s',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'t',ALLOWED_ORIGINS:'https://app.leadvyne.com',DB:sqliteD1(),
    ECOM_CATEGORY_MEDIA:{put:async(k,b)=>{ store.set(k,b); },get:async k=>store.has(k)?{body:store.get(k),customMetadata:{name:'Quotation.pdf'}}:null},
    CLIENT_UPDATES:{idFromName:n=>n,get:()=>({fetch:async()=>new Response('ok')})}};
  for(const q of readFileSync(new URL('./migrations/0076_lead_messages.sql',import.meta.url),'utf8').replace(/--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean)) await env.DB.prepare(q).run();
  assert.equal(await chatsV2Ready(env),true);
  const at=new Date(Date.now()-hoursSinceReply*36e5).toISOString();
  await env.DB.prepare(`INSERT INTO conversations (lead_id,client_id,name,phone,stage,travel_status,synced,updated_at,last_message_at) VALUES (41,?2,'Anu','919847000001','new','c_qualified',1,?1,?1)`).bind(at,cid).run();
  await env.DB.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts) VALUES (41,?,'user','price?',?)`).bind(cid,at).run();
  const h={Authorization:'Bearer '+await token(cid),'Content-Type':'application/json'}, ctx={waitUntil:p=>{ Promise.resolve(p).catch(()=>{}); }};
  const call=(p,body)=>worker.fetch(new Request('https://w.test'+p,{method:body?'POST':'GET',headers:h,...(body?{body:JSON.stringify(body)}:{})}),env,ctx);
  const r=await call('/kmc/quote/send',{lead_id:41,dest:'Everest Base Camp',pax:2,price:90000,cur:'INR',message:'Hi Anu, നമസ്കാരം',record:1});
  const rows=(await env.DB.prepare(`SELECT role,content,attachment,kind,sender_type FROM lead_messages WHERE role<>'user' ORDER BY id`).all()).results;
  const conv=await env.DB.prepare('SELECT travel_status FROM conversations WHERE lead_id=41').first();
  return {status:r.status,body:await r.json(),wa,trips,rows,lead,conv,call,env,h,ctx};
}
test('customer wrote in the last 24 hours: one WhatsApp message with the PDF, and everything recorded', async t=>{
  const x=await run(t,91,1); assert.equal(x.status,200,JSON.stringify(x.body)); assert.equal(x.body.warn,undefined);
  assert.equal(x.wa.length,1); assert.equal(x.wa[0].type,'document'); assert.equal(x.wa[0].document.caption,'Hi Anu, നമസ്കാരം'); assert.equal(x.wa[0].document.filename,'Quotation-Everest-Base-Camp.pdf');
  assert.equal(x.rows.length,2); const a=JSON.parse(x.rows[0].attachment); assert.equal(a.kind,'document'); assert.equal(a.url,x.body.url); assert.equal(x.rows[1].kind,'event'); assert.match(x.rows[1].content,/KMC-Q-00001 sent/);
  const pdf=await x.call(new URL(a.url).pathname); assert.equal(pdf.headers.get('Content-Type'),'application/pdf'); assert.match(await pdf.text(),/^%PDF[\s\S]*KMC-Q-00001/);
  assert.equal(x.lead.TravelStatus,'quote_sent'); assert.equal(x.conv.travel_status,'quote_sent');
  assert.equal(x.trips.length,1); assert.equal(x.trips[0].status,'quoted'); assert.equal(x.trips[0].sell_price,90000);
  const l=await (await x.call('/kmc/quote/list?lead_id=41')).json(); assert.equal(l.mine.length,1); assert.deepEqual(l.packages,[{name:'Hampta Pass',price:9000,cur:'INR'}]);
});
test('after 24 hours: the approved template with a link to the PDF', async t=>{
  const x=await run(t,92,30); assert.equal(x.status,200,JSON.stringify(x.body)); assert.equal(x.body.via,'template');
  assert.equal(x.wa.length,1); assert.equal(x.wa[0].template.name,'leadvyne_quotation_link'); assert.equal(x.wa[0].template.components[0].parameters.at(-1).text,x.body.url); assert.equal(x.lead.TravelStatus,'quote_sent');
});
test('after 24 hours with the template not approved: nothing is sent or recorded, and the reason is given', async t=>{
  const x=await run(t,93,30,{template:'PENDING'}); assert.equal(x.status,502); assert.match(x.body.error,/24-hour window is closed/); t.diagnostic(x.body.error);
  assert.equal(x.wa.length,0); assert.equal(x.trips.length,0); assert.equal(x.lead.TravelStatus,'c_qualified'); assert.equal(x.rows.length,0);
});
test('a Lost enquiry a person moves to an open stage leaves Lost, even when the phone did not send Stage; opening the chat keeps the stage tag', async t=>{
  const x=await run(t,94,1), save=async b=>{ const r=await worker.fetch(new Request(`https://w.test/nocodb/api/v2/tables/${LEADS}/records`,{method:'PATCH',headers:x.h,body:JSON.stringify({Id:41,...b})}),x.env,x.ctx); assert.equal(r.status,200,await r.clone().text()); };
  const seen=async()=>[(await (await x.call('/chats/v2/list?view=all')).json()).rows[0],(await (await x.call('/chats/v2/thread?lead_id=41')).json()).conversation].map(r=>r.board_stage_label);
  await save({Stage:'lost',TravelStatus:'lost'}); assert.deepEqual(await seen(),['Lost','Lost']);
  await save({TravelStatus:'first_call',CallLog:JSON.stringify([{outcome:'Interested',at:new Date().toISOString()}])});
  assert.equal(x.lead.Stage,'new'); assert.equal(x.lead.TravelStatus,'first_call'); assert.deepEqual(await seen(),['First call done','First call done']);
  await save({Stage:'lost'}); assert.deepEqual(await seen(),['Lost','Lost']); // marked Lost later: stays Lost
  await save({Notes:'x'}); assert.equal(x.lead.Stage,'lost');
});
const PDF='data:application/pdf;filename=generated.pdf;base64,'+btoa('%PDF-1.4 test');
test('an itinerary: message and PDF in one WhatsApp message, asked before a repeat, kept in the chat and the history', async t=>{
  const x=await run(t,95,1), n=x.wa.length, b={lead_id:41,itin_id:7,title:'Kashmir by Train',message:'Hi Anu, നിങ്ങളുടെ യാത്ര',pdf:PDF}, send=async o=>{ const r=await x.call('/kmc/itinerary/send',{...b,...o}); return {s:r.status,b:await r.json()}; };
  const a=await send(); assert.equal(a.s,200,JSON.stringify(a.b)); assert.equal(x.wa.length,n+1);
  assert.equal(x.wa.at(-1).document.caption,b.message); assert.equal(x.wa.at(-1).document.filename,'Itinerary-Kashmir-by-Train.pdf');
  const row=await x.env.DB.prepare(`SELECT content,attachment FROM lead_messages ORDER BY id DESC LIMIT 1`).first(); assert.equal(row.content,b.message); assert.equal(JSON.parse(row.attachment).url,a.b.url);
  assert.match(await (await x.call(new URL(a.b.url).pathname)).text(),/^%PDF/);
  const again=await send(); assert.equal(again.s,409); assert.equal(again.b.code,'already_sent'); assert.equal(x.wa.length,n+1);
  assert.equal((await send({resend:again.b.last.attempt})).s,200); assert.equal(x.wa.length,n+2);
  assert.equal((await send({itin_id:8,pdf:'data:,'+btoa('hello')})).s,400); assert.equal((await send({lead_id:0,phone:'12345',itin_id:9})).s,400); assert.equal(x.wa.length,n+2);
  assert.equal((await x.env.DB.prepare(`SELECT COUNT(*) n FROM kmc_audit WHERE entity='itinerary' AND action='sent'`).first()).n,2);
});
test('an itinerary to a customer silent for a day, or a number with no enquiry: the approved template with the link', async t=>{
  const x=await run(t,96,30), n=x.wa.length;
  for(const to of [{lead_id:41},{lead_id:0,phone:'+91 98470 00009',name:'Biju'}]){
    const r=await x.call('/kmc/itinerary/send',{...to,itin_id:7,title:'Kashmir by Train',message:'Hi',pdf:PDF}), b=await r.json(); assert.equal(r.status,200,JSON.stringify(b)); assert.equal(b.via,'template');
    const m=x.wa.at(-1); assert.equal(m.template.name,'leadvyne_itinerary_link'); assert.deepEqual(m.template.components[0].parameters.map(p=>p.text),[to.name||'Anu','Kashmir by Train',b.url]);
  }
  assert.equal(x.wa.length,n+2); assert.equal(x.wa.at(-1).to,'919847000009');
});
