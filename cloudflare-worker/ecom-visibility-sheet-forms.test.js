// Ecommerce accounts: which orders staff see, the Orders sheet that keeps itself up to date, and Forms.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { ecomOrderVisibleTo } from './worker.js';
import { esaPlanAuto } from './ecom-sheet-auto.js';
import { efCleanFields, efReadAnswers } from './ecom-forms.js';

const LEADS='mvg6rcw0ia5qqrx', CLIENTS='mxl33bg4wi70fqj', ORDERS='tOrders';
const SHEET='https://docs.google.com/spreadsheets/d/abc/edit#gid=0', RIYA='riya@biz.com', BOSS='boss@biz.com';
function d1(db){
  const mk=(sql)=>{ let args=[]; const st={ bind(...a){ args=a; return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; }, async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare:mk, async batch(list){ const out=[]; for(const st of list) out.push(await st.run()); return out; }};
}
async function token(cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('s'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
let db, env, realFetch, leads, orders, client, csv, templates, leadsDown, ordersDown, cid=4000;
beforeEach(()=>{
  cid++;                                   // the Worker memoises clients per isolate
  db=new DatabaseSync(':memory:');
  for(const f of ['0155_ecom_order_confirms.sql','0156_ecom_sheet_auto.sql','0157_ecom_forms.sql']) db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  env={DB:d1(db), SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
  leadsDown=ordersDown=false; templates=[];
  client={Id:cid, client_name:'Couplo', industry:'ecommerce', authentik_email:BOSS, team_emails:'riya@biz.com,dev@biz.com', deal_currency:'INR', ecom_table_ids:JSON.stringify({orders:ORDERS}),
    wa_phone_id:'PH', wa_token:'T', ecom_wa_templates:JSON.stringify({config:{shipped:{name:'order_shipped', lang:'en', params:['customer_name']}}}),
    ecom_orders_sheet:SHEET, ecom_orders_column_map:JSON.stringify({map:{order_id:'Order', customer_name:'Name', customer_phone:'Phone', status:'Status', delivery_address:'Address'}})};
  leads={1:{Id:1, ClientId:String(cid), Name:'Asha', Phone:'919800000001', Owner:RIYA}, 2:{Id:2, ClientId:String(cid), Name:'Binu', Phone:'919800000002', Owner:'dev@biz.com'},
    3:{Id:3, ClientId:String(cid), Name:'Cyra', Phone:'919800000003', Owner:'dev@biz.com', SharedWith:`,${RIYA},`}, 4:{Id:4, ClientId:String(cid), Name:'', Phone:'919800000004', Owner:'dev-riya@biz.com'}};
  const o=(Id, phone, x={})=>({Id, client_id:String(cid), order_id:'A'+Id, customer_name:'C'+Id, customer_phone:phone, status:'received', order_date:`2026-12-0${Id}`, ...x});
  orders={1:o(1,'9800000001'), 2:o(2,'9800000002'), 3:o(3,'9800000003'), 4:o(4,'9800000002',{assigned_to:RIYA}), 5:o(5,'9800000001',{assigned_to:'dev@biz.com'}), 6:o(6,'9811111111'), 7:o(7,'9822222222',{taken_by:RIYA})};
  csv='Order,Name,Phone,Status,Address\nA1,C1,9800000001,received,\n';
  realFetch=globalThis.fetch;
  globalThis.fetch=async(url, opts={})=>{
    const u=decodeURIComponent(String(url)), method=opts.method||'GET';
    if(u.includes('graph.facebook.com')){ templates.push(JSON.parse(opts.body)); return Response.json({messages:[{id:'w'}]}); }
    if(u.startsWith('https://docs.google.com/')) return csv===null?new Response('<html>', {headers:{'content-type':'text/html'}}):new Response(csv, {headers:{'content-type':'text/csv'}});
    if(u.includes(`/tables/${CLIENTS}/records/${cid}`)) return Response.json(client);
    for(const [table, rows, down] of [[LEADS, leads, leadsDown], [ORDERS, orders, ordersDown]]){
      if(!u.includes(`/tables/${table}/records`)) continue;
      if(down) return new Response('{}', {status:502});
      const one=u.match(/records\/(\d+)$/); if(one) return rows[one[1]]?Response.json(rows[one[1]]):Response.json({}, {status:404});
      const body=opts.body?[].concat(JSON.parse(opts.body)):[];
      if(method==='PATCH'){ for(const p of body) Object.assign(rows[p.Id], p); return Response.json(body.map(p=>({Id:p.Id}))); }
      if(method==='DELETE'){ for(const p of body) delete rows[p.Id]; return Response.json(body); }
      if(method==='POST'){ const ids=body.map(b=>{ const Id=Math.max(100, ...Object.keys(rows).map(Number))+1; rows[Id]={Id, ...b}; return {Id}; }); return Response.json(Array.isArray(JSON.parse(opts.body))?ids:ids[0]); }
      const inIds=u.match(/\(Id,in,([\d,]+)\)/)?.[1]?.split(',').map(Number), phone=u.match(/[pP]hone,(?:like,%|eq,)(\d+)/)?.[1], owner=u.match(/\(Owner,like,([^)]+)\)/)?.[1], shared=u.match(/SharedWith,like,%,([^,]+),%/)?.[1];
      return Response.json({list:Object.values(rows).filter(r=>(!inIds||inIds.includes(r.Id)) && (!phone||String(r.Phone||r.customer_phone).includes(phone)) && (!owner||String(r.Owner||'').includes(owner)) && (!shared||String(r.SharedWith||'').includes(`,${shared},`)))});
    }
    return Response.json({list:[], columns:[]});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; db.close(); });
async function call(path, {method, body, as=BOSS, session=cid}={}){
  const waits=[];
  const r=await worker.fetch(new Request('https://w.test'+path, {method:method||(body?'POST':'GET'), headers:{'Content-Type':'application/json', ...(as?{Authorization:'Bearer '+await token(session, as)}:{})},
    ...(body?{body:JSON.stringify({client_id:String(cid), ...body})}:{})}), env, {waitUntil(p){ waits.push(p); }});
  await Promise.allSettled(waits);
  return {status:r.status, data:await r.json().catch(()=>null)};
}
const list=as=>call(`/ecom/orders?client_id=${cid}&sort=-order_date&limit=200`, {as});
const ids=r=>r.data.list.map(o=>o.Id);

/* ── staff order visibility ── */
test('assigned to someone else is never mine, whoever owns the lead', ()=>{
  const mine=new Set(['9800000001']);
  assert.equal(ecomOrderVisibleTo({customer_phone:'+91 98000 00001', assigned_to:'Riya@Biz.com '}, RIYA, new Set()), true);
  assert.equal(ecomOrderVisibleTo({customer_phone:'9800000001', assigned_to:'dev@biz.com', taken_by:RIYA}, RIYA, mine), false);
  assert.equal(ecomOrderVisibleTo({customer_phone:'9800000001'}, RIYA, mine), true);
  assert.equal(ecomOrderVisibleTo({customer_phone:''}, RIYA, mine), false);
});
test('the owner sees every order; staff see theirs, newest first, cut after the filter', async()=>{
  assert.deepEqual(ids(await list(BOSS)).length, 7);
  const r=await list(RIYA);
  // assigned to me (4), my lead (1), shared lead (3), taken by me (7). Not 2, 5, 6.
  assert.deepEqual(ids(r), [7,4,3,1]); assert.equal(r.data.scope, 'assigned');
  assert.deepEqual(ids(await call(`/ecom/orders?client_id=${cid}&sort=-order_date&limit=2`, {as:RIYA})), [7,4]);
});
test('an Admin sees every order', async()=>{
  client.team_permissions=JSON.stringify({[RIYA]:{role:'admin'}});
  assert.equal(ids(await list(RIYA)).length, 7);
});
test('no login, another account’s login: nothing', async()=>{
  assert.equal((await list(null)).status, 401);
  assert.equal((await call(`/ecom/orders?client_id=${cid}`, {session:cid+1})).status, 403);
  assert.equal((await call(`/ecom/shopify/orders?client_id=${cid}`, {as:null})).status, 401);
  for(const p of ['/ecom/orders/from-chat','/ecom/orders/sync-chats','/ecom/orders/sheet-sync','/ecom/orders/sheet-auto','/ecom/forms']) assert.equal((await call(p, {as:null, body:{Id:1}})).status, 401, p);
});
test('staff cannot change or delete somebody else’s order, and what they add stays theirs', async()=>{
  assert.equal((await call('/ecom/orders', {method:'PATCH', as:RIYA, body:{Id:5, notes:'x'}})).status, 403);
  assert.equal((await call('/ecom/orders', {method:'PATCH', as:RIYA, body:{Id:4, notes:'x'}})).status, 200);
  assert.equal((await call('/ecom/orders', {method:'DELETE', as:RIYA, body:{ids:[5]}})).status, 403);
  assert.ok(orders[5]);
  const made=await call('/ecom/orders', {as:RIYA, body:{customer_phone:'9833333333', order_id:'N1', status:'received'}});
  assert.ok(ids(await list(RIYA)).includes(made.data.Id));
  assert.ok(!ids(await list('dev@biz.com')).includes(made.data.Id));
});
test('leads unreadable: staff get an error, not everyone’s orders', async()=>{
  leadsDown=true;
  assert.equal((await list(RIYA)).status, 503);
  assert.equal((await list(BOSS)).status, 200);
});
test('repeat customers in AI Analyst follow the same rule', async()=>{
  const phones=r=>r.data.customers.map(x=>x.phone);
  assert.deepEqual(phones(await call('/ai/repeat-customers')), ['9800000001','9800000002']);
  orders[8]={...orders[7], Id:8, order_id:'A8'};
  assert.deepEqual(phones(await call('/ai/repeat-customers', {as:RIYA})), ['9822222222']);
});
test('the generic table route is not a way round it', async()=>{
  const path=`/nocodb/api/v2/tables/${ORDERS}/records?where=(client_id,eq,${cid})`;
  assert.equal((await call(path, {as:RIYA})).status, 403);
  assert.notEqual((await call(path)).status, 403);
});

/* ── Orders sheet, automatic ── */
const auto=async(as=BOSS)=>{ db.exec('UPDATE ecom_sheet_sync SET checked_at=0'); return (await call('/ecom/orders/sheet-auto', {as, body:{}})).data; };
test('plan: only what changed in the sheet is applied', ()=>{
  const have=[{Id:1, order_id:'A', status:'shipped', customer_name:'X'}];
  const seen=new Map([['A',{order_id:'A', status:'received', customer_name:'X'}],['GONE',{order_id:'GONE'}]]);
  assert.deepEqual(esaPlanAuto(have, [{order_id:'A', status:'received', customer_name:'X'},{order_id:'GONE'}], seen), {create:[], update:[], differs:0}, 'a dashboard edit and a dashboard delete stand');
  assert.deepEqual(esaPlanAuto(have, [{order_id:'A', status:'received', customer_name:'Y'}], seen).update[0].fields, {customer_name:'Y'});
  assert.deepEqual(esaPlanAuto(have, [{order_id:'A', status:'received'},{order_id:'B'}], null), {create:[{order_id:'B'}], update:[], differs:1});
});
test('first look adds missing orders and changes nothing else; later sheet edits come in by themselves', async()=>{
  csv='Order,Name,Phone,Status,Address\nA1,C1,9800000001,shipped,\nS1,Sam,9844444444,received,Kochi\n';
  let s=await auto();
  assert.deepEqual([s.auto, s.created, s.updated, s.differs, s.error], [true, 1, 0, 1, '']);
  assert.equal(orders[1].status, 'received'); assert.equal(templates.length, 0, 'an old difference messages nobody');
  const made=Object.values(orders).find(o=>o.order_id==='S1'); assert.equal(made.customer_name, 'Sam');
  // Staff move the new order on, then the sheet changes its address only.
  made.status='processing';
  csv=csv.replace('Kochi','Thrissur');
  s=await auto();
  assert.deepEqual([made.delivery_address, made.status, s.updated], ['Thrissur','processing',1]);
  // The sheet marks it shipped → the order moves and the customer's template goes out, once.
  csv=csv.replace('received,Thrissur','Shipped,Thrissur');
  await auto(); await auto();
  assert.equal(made.status, 'shipped'); assert.equal(templates.length, 1);
  // Deleted in the dashboard: the row still in the sheet doesn't bring it back, even when edited.
  delete orders[made.Id]; csv=csv.replace('Thrissur','Calicut'); await auto();
  assert.ok(!Object.values(orders).some(o=>o.order_id==='S1'));
});
test('orders unreadable: nothing is created twice; an unreadable sheet says so and backs off', async()=>{
  csv+='S1,Sam,9844444444,received,\n'; ordersDown=true;
  assert.match((await auto()).error, /Could not read orders/);
  ordersDown=false; db.exec('UPDATE ecom_sheet_sync SET next_at=0');
  assert.equal((await auto()).created, 1);
  csv=null;
  assert.match((await auto()).error, /Anyone with the link/);
  assert.ok(db.prepare('SELECT next_at FROM ecom_sheet_sync').get().next_at>Date.now()+50000);
});
test('the every-minute cron syncs ecommerce accounts only', async()=>{
  csv+='S9,Zed,9855555555,received,\n';
  await list(BOSS);                                 // the client's copy lands in D1
  db.exec(`CREATE TABLE IF NOT EXISTS clients_mirror (id INTEGER PRIMARY KEY, row_json TEXT)`);
  const cols=db.prepare(`PRAGMA table_info(clients_mirror)`).all().map(x=>x.name);
  const put=c=>{ const v={id:c.Id, client_id:c.Id, row_json:JSON.stringify(c), email:'', authentik_email:'', updated_at:'x', synced_at:'x'}; const k=cols.filter(x=>x in v); db.prepare(`INSERT OR REPLACE INTO clients_mirror (${k}) VALUES (${k.map(()=>'?')})`).run(...k.map(x=>v[x])); };
  const run=async()=>{ const w=[]; await worker.scheduled({cron:'* * * * *', scheduledTime:Date.now()}, env, {waitUntil(p){ w.push(p); }}); await Promise.allSettled(w); };
  put({...client, industry:'travel'}); await run();
  assert.ok(!Object.values(orders).some(o=>o.order_id==='S9'));
  put(client); await run();
  assert.equal(Object.values(orders).filter(o=>o.order_id==='S9').length, 1);
});

/* ── Forms ── */
const FIELDS=[{label:'Your name', type:'text', map:'name', required:true},{label:'WhatsApp', type:'phone', map:'phone'},{label:'Item', type:'text', map:'items', required:true},{label:'Size', type:'select', options:['S','M'], required:true},{label:'Address', type:'long', map:'address'}];
const newForm=async(x={})=>(await call('/ecom/forms', {body:{title:'Order details', fields:FIELDS, make_order:true, ...x}})).data.form;
const pub=(form, body)=>call('/forms/public/'+form.url.split('f=')[1], {as:null, ...(body?{body}:{})});
test('a form needs a phone question and sane choices', ()=>{
  assert.match(efCleanFields([{label:'Name', type:'text'}]).error, /Phone number/);
  assert.match(efCleanFields([{label:'P', type:'phone'},{label:'Size', type:'select', options:['S']}]).error, /two choices/);
  const f=efCleanFields(FIELDS).fields;
  assert.equal(f[1].required, true);
  assert.equal(efReadAnswers(f, {q1:'A', q2:'12', q3:'x', q4:'S'}).field, 'q2');
  assert.equal(efReadAnswers(f, {q1:'A', q2:'9800000001', q3:'x', q4:'XL'}).field, 'q4');
});
test('an answer is kept, linked to its lead, and becomes a draft order — once', async()=>{
  const form=await newForm();
  const seen=await pub(form);
  assert.equal(seen.data.store, 'Couplo'); assert.equal(seen.data.fields[2].map, undefined);
  const answers={q1:'Someone Else', q2:'98000 00001', q3:'Romper', q4:'M', q5:'Kochi'};
  for(let i=0;i<2;i++) assert.deepEqual((await pub(form, {key:'k1', answers})).data, {ok:true});
  const drafts=Object.values(orders).filter(o=>o.status==='draft');
  assert.equal(drafts.length, 1);
  assert.deepEqual([drafts[0].items, drafts[0].delivery_address, drafts[0].customer_phone], ['Item: Romper','Kochi','919800000001']);
  assert.match(drafts[0].notes, /Size: M/);
  assert.equal(leads[1].Name, 'Asha', 'a public form never overwrites a lead');
  const got=(await call(`/ecom/forms/submissions?client_id=${cid}`)).data.list;
  assert.equal(got.length, 1); assert.equal(got[0].lead_id, 1); assert.equal(got[0].problem, '');
});
test('a new customer becomes a lead; staff only read their own customers’ answers and cannot edit forms', async()=>{
  const form=await newForm({make_order:false});
  await pub(form, {key:'a', answers:{q1:'New', q2:'9877777777', q3:'Cap', q4:'S'}});
  await pub(form, {key:'b', answers:{q1:'Asha', q2:'9800000001', q3:'Cap', q4:'S'}});
  // New leads are created in D1 first (and copied to NocoDB by the outbox).
  const made=JSON.parse(db.prepare(`SELECT data_json FROM leads_d1 WHERE phone='919877777777'`).get().data_json);
  assert.deepEqual([made.Name, made.CreatedVia], ['New','web']);
  assert.equal(Object.values(orders).filter(o=>o.status==='draft').length, 0);
  assert.deepEqual((await call(`/ecom/forms/submissions?client_id=${cid}`, {as:RIYA})).data.list.map(x=>x.phone), ['919800000001']);
  assert.equal((await call('/ecom/forms', {as:RIYA, body:{title:'x', fields:FIELDS}})).status, 403);
  assert.equal((await call(`/ecom/forms?client_id=${cid}`, {as:RIYA})).data.forms.length, 1);
});
test('lead table down: the answer is still kept, with the problem shown', async()=>{
  const form=await newForm({make_order:false}); leadsDown=true;
  assert.equal((await pub(form, {key:'a', answers:{q1:'N', q2:'9877777777', q3:'Cap', q4:'S'}})).status, 200);
  leadsDown=false;
  assert.match((await call(`/ecom/forms/submissions?client_id=${cid}`)).data.list[0].problem, /Lead not linked/);
});
test('closed, deleted, unknown and non-ecommerce forms do not open', async()=>{
  const form=await newForm();
  await call('/ecom/forms', {body:{id:form.id, title:'T', fields:FIELDS, active:false}});
  assert.equal((await pub(form)).status, 404);
  const two=await newForm(); await call('/ecom/forms', {method:'DELETE', body:{id:two.id}});
  assert.equal((await pub(two)).status, 404);
  assert.equal((await call('/forms/public/nosuchform', {as:null})).status, 404);
});
test('Forms are for ecommerce accounts only', async()=>{
  client.industry='travel';
  assert.equal((await call(`/ecom/forms?client_id=${cid}`)).status, 403);
});
