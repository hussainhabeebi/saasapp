// The ecom + knowledge-base jobs that used to run in n8n, through the real Worker routes with
// NocoDB, Google Sheets, Meta and the AI mocked.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.js';

const ORDERS='ordtbl1', CLIENTS='mxl33bg4wi70fqj';
const realFetch=globalThis.fetch;
let env, client, orders, sent, patches, csv, gemini;
async function session(cid){
  const body=btoa(JSON.stringify({cid:String(cid), email:'owner@x.com', exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
let nextCid=900;
beforeEach(()=>{
  const cid=nextCid++; // a fresh id per test: the Worker memoises clients/tables per isolate
  client={Id:cid, client_name:'Tee Shop', authentik_email:'owner@x.com', ecom_table_ids:JSON.stringify({orders:ORDERS}), wa_phone_id:'PH', wa_token:'T', wa_display_phone:'+91 90000 00000',
    review_link:'https://g.page/r/x', ecom_orders_sheet:'',
    ecom_wa_templates:JSON.stringify({config:{shipped:{name:'order_shipped', lang:'en', params:['customer_name','order_id']}, received:null, delivered:null}})};
  orders=[{Id:1, client_id:String(cid), order_id:'A1', status:'received', customer_name:'Jane', customer_phone:'9876543210'}];
  sent=[]; patches=[]; csv='Order #,Name,Phone,Status\nA1,Jane,9876543210,Shipped\nA2,Sam,9811111111,Received\n,Nobody,1,received\n'; gemini='## ABOUT\nTees.';
  env={SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc', GEMINI_API_KEY:'g'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=(init.method||'GET').toUpperCase();
    const body=init.body?JSON.parse(init.body):null;
    if(url.includes(`/tables/${CLIENTS}/records/${cid}`)) return Response.json(client);
    if(url.includes(`/tables/${CLIENTS}/records`) && method==='PATCH'){ patches.push(body); Object.assign(client, body); return Response.json({Id:cid}); }
    if(url.includes(`/tables/${ORDERS}/records/1`)) return Response.json(orders[0]);
    if(url.includes(`/tables/${ORDERS}/records`)){
      if(method==='GET') return Response.json({list:orders, pageInfo:{isLastPage:true}});
      if(method==='POST'){ const rows=Array.isArray(body)?body:[body]; rows.forEach((r,i)=>orders.push({Id:10+i, ...r})); return Response.json(rows.map((r,i)=>({Id:10+i}))); }
      if(method==='PATCH'){ for(const r of (Array.isArray(body)?body:[body])) Object.assign(orders.find(o=>o.Id===r.Id), r); return Response.json(Array.isArray(body)?body.map(r=>({Id:r.Id})):{Id:body.Id}); }
    }
    if(url.includes('/meta/')) return Response.json({list:[], columns:[]});
    if(url.startsWith('https://docs.google.com/')) return new Response(csv, {headers:{'content-type':'text/csv'}});
    if(url.includes('graph.facebook.com') && url.endsWith('/messages')){ sent.push(body); return Response.json({messages:[{id:'wamid.1'}]}); }
    if(url.includes('generativelanguage.googleapis.com')) return Response.json({candidates:[{content:{parts:[{text:gemini}]}}], usageMetadata:{}});
    return Response.json({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });
const call=async(path, {method='POST', body, auth}={})=>{
  const headers={'Content-Type':'application/json'};
  if(auth) headers.Authorization='Bearer '+await session(client.Id);
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers, body:body?JSON.stringify(body):undefined}), env, {waitUntil(){}});
  return {status:r.status, data:await r.json().catch(()=>null)};
};
const SHEET='https://docs.google.com/spreadsheets/d/abc123/edit#gid=0';

test('sheet headers are read from a link-shared sheet', async()=>{
  const r=await call('/ecom/orders/sheet-headers', {auth:true, body:{client_id:String(client.Id), gsheet_url:SHEET}});
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.headers, ['Order #','Name','Phone','Status']);
});

test('a sheet that is not shared gives a clear message', async()=>{
  const f=globalThis.fetch;
  globalThis.fetch=async(url, init)=>String(url).startsWith('https://docs.google.com/')?new Response('<html>login</html>', {headers:{'content-type':'text/html'}}):f(url, init);
  const r=await call('/ecom/orders/sheet-headers', {auth:true, body:{client_id:String(client.Id), gsheet_url:SHEET}});
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Anyone with the link/);
});

test('sheet sync upserts by order id and sends the Shipped template once', async()=>{
  const r=await call('/ecom/orders/sheet-sync', {auth:true, body:{client_id:String(client.Id), gsheet_url:SHEET, column_map:{order_id:'Order #', customer_name:'Name', customer_phone:'Phone', status:'Status'}}});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.created, r.data.updated, r.data.skipped, r.data.notified], [1, 1, 1, 1]);
  assert.equal(orders.length, 2);
  assert.equal(orders[0].status, 'shipped');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '919876543210');
  assert.equal(sent[0].template.name, 'order_shipped');
  assert.deepEqual(sent[0].template.components[0].parameters.map(p=>p.text), ['Jane','A1']);
  const again=await call('/ecom/orders/sheet-sync', {auth:true, body:{client_id:String(client.Id), gsheet_url:SHEET, column_map:{order_id:'Order #', customer_name:'Name', customer_phone:'Phone', status:'Status'}}});
  assert.deepEqual([again.data.created, again.data.updated, again.data.notified], [0, 0, 0], 'a re-sync changes nothing and sends nothing');
});

test('changing status on the Orders page sends the template; no template chosen sends nothing', async()=>{
  const r=await call('/ecom/orders', {auth:true, method:'PATCH', body:{client_id:String(client.Id), Id:1, status:'shipped'}});
  assert.equal(r.status, 200);
  assert.equal(r.data.whatsapp_status_template.status, 'sent');
  assert.equal(sent.length, 1);
  const d=await call('/ecom/orders', {auth:true, method:'PATCH', body:{client_id:String(client.Id), Id:1, status:'delivered'}});
  assert.equal(d.data.whatsapp_status_template, undefined);
  assert.equal(sent.length, 1);
});

test('knowledge base: short text stored as-is, long text summarised with links kept', async()=>{
  assert.equal((await call('/kb/process', {body:{kb_text:'x'}})).status, 401);
  const short=await call('/kb/process', {auth:true, body:{kb_text:'We sell tees. Order: https://shop.test/x'}});
  assert.deepEqual([short.status, short.data.via], [200, 'as_is']);
  assert.equal(client.kb_summary, 'We sell tees. Order: https://shop.test/x');
  const long='Our story. '.repeat(300)+'\n## ORDER LINK\nShare https://shop.test/x';
  const r=await call('/kb/process', {auth:true, body:{kb_text:long}});
  assert.deepEqual([r.status, r.data.via], [200, 'ai']);
  assert.equal(client.kb_summary, '## LINKS\n- https://shop.test/x\n\n## ABOUT\nTees.');
});

test('knowledge base: AI down still stores the text so the bot has it', async()=>{
  gemini='';
  const f=globalThis.fetch;
  globalThis.fetch=async(url, init)=>String(url).includes('generativelanguage')?new Response('{}', {status:500}):f(url, init);
  const long='Fact. '.repeat(500);
  const r=await call('/kb/process', {auth:true, body:{kb_text:long}});
  assert.equal(r.data.via, 'raw');
  assert.equal(client.kb_summary, long.trim());
});
