// 🛍️ Ecom CRM skin (ecom-crm.js): order money, COD, returns, costs, customers and posting to the books.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { ecrmItems, ecrmMatchProduct, ecrmOrderMoney, ecrmAccEntries, ECRM_SCHEMA, ECRM_DEFAULTS } from './ecom-crm.js';
import { newEntry, dr, cr } from './accounting-core.js';

const LEADS='mvg6rcw0ia5qqrx', CLIENTS='mxl33bg4wi70fqj', ORDERS='tOrders', PRODUCTS='tProducts';
function d1(db){
  const mk=(sql)=>{ let args=[]; const st={ bind(...a){ args=a; return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; }, async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare:mk, async batch(list){ const out=[]; for(const st of list) out.push(await st.run()); return out; }};
}
async function token(secret, cid, email){
  const body=btoa(JSON.stringify({cid:String(cid), email, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
let db, env, origFetch, meta, wa, templates, leads, orders, client, metaOk, products, kv;
const day=n=>new Date(Date.now()-n*864e5).toISOString();
beforeEach(()=>{
  db=new DatabaseSync(':memory:');
  for(const f of ['0001_reviews_referrals.sql','0003_meta_capi_log.sql','0118_meta_ads_report.sql','0028_accounting_expenses.sql','0159_ecom_crm.sql']) db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  env={DB:d1(db), SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', ALLOWED_ORIGINS:'https://app.leadvyne.com', WORKER_BASE_URL:'https://worker.test'};
  meta=[]; wa=[]; templates=[]; metaOk=true;
  client={Id:7, client_name:'Shop', industry:'ecommerce', authentik_email:'boss@biz.com', team_emails:'riya@biz.com', deal_currency:'INR', ecom_table_ids:JSON.stringify({orders:ORDERS, products:PRODUCTS}),
    meta_pixel_id:'744598038086701', meta_capi_token:'EAAGood', review_link:'https://g.page/r/shop/review', chatwoot_base:'https://cw.test', chatwoot_account_id:1, chatwoot_token:'cw'};
  leads={
    41:{Id:41, ClientId:'7', Name:'Asha', Phone:'919876543210', Stage:'interested', Score:'Hot', ConversationID:'55', CtwaClid:'clid-1', LastMsgAt:day(0)},
    42:{Id:42, ClientId:'7', Name:'Binu', Phone:'919800000002', Stage:'chat_order', OrderCollect:'{"chatOrder":true}', ConversationID:'56', Owner:'someone@biz.com', LastMsgAt:day(1)},
    43:{Id:43, ClientId:'99', Name:'Other', Phone:'919800000003', Stage:'new'},
  };
  client.accounting_enabled='Yes';
  products={ 1:{Id:1, client_id:'7', name:'Princess Baby Set', sku:'PB1', price:1200, age_group:'0-3 months'}, 2:{Id:2, client_id:'7', name:'Baby Set', price:800} };
  orders={
    11:{Id:11, client_id:'7', order_id:'A-11', customer_name:'Asha', customer_phone:'919876543210', items:'2x Princess Baby Set (Pink) | name: Aira', total:2400, currency:'INR', status:'delivered', payment_method:'COD', order_date:'2026-12-01', UpdatedAt:'2026-12-04 10:00:00+00:00'},
    12:{Id:12, client_id:'7', order_id:'A-12', customer_name:'Binu', customer_phone:'919800000002', items:'1x Baby Set', total:800, currency:'INR', status:'received', payment_method:'UPI', order_date:'2026-12-05', assigned_to:'other@biz.com'},
    13:{Id:13, client_id:'7', order_id:'A-13', customer_name:'Draft', customer_phone:'919800000009', items:'1x Baby Set', total:800, status:'draft', order_date:'2026-12-05'},
  };
  kv={'baby_profile:7:919876543210':JSON.stringify({profile:{ageMonths:4, babyName:'Aira', gender:'girl'}, ageAt:Date.parse('2026-12-01T00:00:00Z')})};
  env.KV={get:async k=>kv[k]??null, put:async()=>{ throw new Error('must not write KV'); }, list:async({prefix})=>({keys:Object.keys(kv).filter(k=>k.startsWith(prefix)).map(name=>({name})), list_complete:true})};
  origFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=decodeURIComponent(String(url)), method=opts.method||'GET';
    if(u.includes('graph.facebook.com') && u.includes('/events')){ meta.push(JSON.parse(opts.body).data[0]); return metaOk?Response.json({events_received:1}):Response.json({error:{message:'Bad token', code:190}}, {status:400}); }
    if(u.includes('graph.facebook.com') && u.includes('/messages')){ templates.push(JSON.parse(opts.body)); return Response.json({messages:[{id:'w1'}]}); }
    if(u.startsWith('https://cw.test')){ if(method==='POST') wa.push({url:u, body:JSON.parse(opts.body)}); return Response.json({id:1}); }
    if(u.includes(`/tables/${CLIENTS}/records/7`)) return Response.json(client);
    for(const [table, rows, cidKey] of [[LEADS, leads, 'ClientId'], [ORDERS, orders, 'client_id'], [PRODUCTS, products, 'client_id']]){
      const one=u.match(new RegExp(`/tables/${table}/records/(\\d+)$`));
      if(one) return rows[one[1]]?Response.json(rows[one[1]]):Response.json({}, {status:404});
      if(!u.includes(`/tables/${table}/records`)) continue;
      if(method==='PATCH'){ for(const p of [].concat(JSON.parse(opts.body))) Object.assign(rows[p.Id], p); return Response.json({Id:1}); }
      if(method==='POST'){ const Id=Math.max(100, ...Object.keys(rows).map(Number))+1; rows[Id]={Id, CreatedAt:new Date().toISOString(), ...JSON.parse(opts.body)}; return Response.json({Id}); }
      const idEq=u.match(/\(Id,eq,(\d+)\)/)?.[1]; if(idEq) return Response.json({list:rows[idEq]?[rows[idEq]]:[]});
      const phone=u.match(/(?:Phone|customer_phone),like,%(\d+)/)?.[1], name=u.match(/Name,like,%([^%]+)%/)?.[1];
      return Response.json({list:Object.values(rows).filter(r=>String(r[cidKey])==='7' && (!phone||String(r.Phone||r.customer_phone).includes(phone)) && (!name||r.Name.toLowerCase().includes(name.toLowerCase()))).sort((a,b)=>b.Id-a.Id)});
    }
    return Response.json({list:[]});
  };
});
afterEach(()=>{ globalThis.fetch=origFetch; db.close(); });

async function call(path, body, email='boss@biz.com'){
  const r=await worker.fetch(new Request('https://worker.test'+path, {method:body?'POST':'GET',
    headers:{...(email?{Authorization:`Bearer ${await token('s', 7, email)}`}:{}), 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})}), env, {});
  return {status:r.status, data:await r.json()};
}

const data=async(email)=>(await call('/ecom-crm/data', null, email)).data;
const ord=(d,id)=>d.orders.find(o=>o.Id===id);

test('order lines match products by SKU, then name, then the longest name inside the line', ()=>{
  assert.deepEqual(ecrmItems({items:'2x Princess Baby Set (Pink) | name: Aira, 1x Cap'}), [{name:'Princess Baby Set (Pink)', sku:'', qty:2}, {name:'Cap', sku:'', qty:1}]);
  assert.deepEqual(ecrmItems({items:'2x Set A, 1x Cap'}).map(i=>i.qty), [2,1]);
  const P=Object.values(products);
  assert.equal(ecrmMatchProduct({name:'Princess Baby Set (Pink)'}, P).Id, 1);
  assert.equal(ecrmMatchProduct({name:'x', sku:'pb1'}, P).Id, 1);
  assert.equal(ecrmMatchProduct({name:'Blanket'}, P), null);
});

test('profit, COD state, returns and missing costs', ()=>{
  const P=Object.values(products), x={products:P, costs:{1:500}, cfg:{...ECRM_DEFAULTS, ship_cost:80, pack_cost:20, cod_fee:40, gateway_pct:2}};
  let m=ecrmOrderMoney(orders[11], {}, x);
  assert.equal(m.state, 'cod_due'); assert.equal(m.cost, 1140); assert.equal(m.profit, 1260);
  assert.equal(ecrmOrderMoney(orders[11], {pay_state:'paid'}, x).state, 'paid');
  m=ecrmOrderMoney(orders[11], {return_kind:'refused', restocked:1}, x);
  assert.equal(m.net, 0); assert.equal(m.profit, -140);
  m=ecrmOrderMoney(orders[11], {return_kind:'returned', refund:400, ship_cost:0}, x);
  assert.equal(m.net, 2000); assert.equal(m.profit, 940);
  m=ecrmOrderMoney(orders[12], {}, x);
  assert.equal(m.state, 'unpaid'); assert.deepEqual(m.cost_missing, ['Baby Set']); assert.equal(m.fee, 16);
  assert.equal(ecrmOrderMoney({...orders[12], status:'cancelled'}, {}, x).net, 0);
  assert.equal(ecrmOrderMoney(orders[13], {}, x).profit, 0);
});

test('needs a session, and only for a store', async ()=>{
  assert.equal((await call('/ecom-crm/data', null, '')).status, 401);
  client.industry='travel'; client.ecom_enabled='No'; client.ecom_table_ids='';
  assert.equal((await call('/ecom-crm/data')).status, 403);
});

test('owner sees everything; staff see their own orders without costs, and cannot change money settings', async ()=>{
  let r=await call('/ecom-crm/cost', {product_id:1, name:'Princess Baby Set', cost:500}); assert.equal(r.status, 200);
  const d=await data(); assert.equal(d.orders.length, 3); assert.equal(ord(d,11).money.product_cost, 1000); assert.equal(d.products.find(p=>p.Id===1).cost, 500);
  leads[41].Owner='riya@biz.com';
  const s=await data('riya@biz.com');
  assert.deepEqual(s.orders.map(o=>o.Id), [11]); assert.equal(s.orders[0].money.profit, undefined); assert.equal(s.products.find(p=>p.Id===1).cost, undefined); assert.deepEqual(s.expenses, []);
  assert.equal((await call('/ecom-crm/cost', {product_id:1, cost:1}, 'riya@biz.com')).status, 403);
  assert.equal((await call('/ecom-crm/order', {id:12, pay_state:'paid'}, 'riya@biz.com')).status, 403);
  assert.equal((await call('/ecom-crm/order', {id:11, fee:5}, 'riya@biz.com')).status, 403);
  assert.equal((await call('/ecom-crm/order', {id:11, pay_state:'paid'}, 'riya@biz.com')).status, 200);
  assert.equal((await call('/ecom-crm/customer', {phone:'919800000002', note:'x'}, 'riya@biz.com')).status, 403);
});

test('courier settlement marks only cash-on-delivery orders that are still open', async ()=>{
  const r=await call('/ecom-crm/cod/settle', {ids:[11,12,99], date:'2026-12-10', ref:'BATCH1'});
  assert.equal(r.data.settled, 1); assert.deepEqual(r.data.skipped, [12,99]); assert.equal(r.data.total, 2400);
  const o=ord(await data(),11); assert.equal(o.money.state, 'paid'); assert.equal(o.money.paid_at, '2026-12-10');
  assert.equal(o.status, 'delivered');                       // the order itself is untouched
});

test('customer notes and baby details; the chat memory is only read', async ()=>{
  await call('/ecom-crm/customer', {phone:'+91 98765 43210', tags:['Cotton','Cotton',''], note:'Likes pink', baby:{name:'Aira', born:'2026-08-01', gender:'Girl'}});
  const c=(await data()).customers[0];
  assert.deepEqual(c.tags, ['Cotton']); assert.equal(c.baby.born, '2026-08-01'); assert.equal(c.phone_key, '9876543210');
  const b=(await call('/ecom-crm/babies')).data.babies[0];
  assert.equal(b.babyName, 'Aira'); assert.equal(b.age_at, '2026-12-01'); assert.equal(b.phone_key, '9876543210');
});

test('expense goes to the Accounting list', async ()=>{
  assert.equal((await call('/ecom-crm/expense', {date:'2026-12-02', category:'Packing', amount:0})).status, 400);
  assert.equal((await call('/ecom-crm/expense', {date:'2026-12-02', category:'Packing', amount:250, vendor:'Boxes'})).status, 200);
  const d=await data(); assert.equal(d.expenses[0].amount, 250); assert.equal(d.expenses[0].currency, 'INR');
});

test('nothing is kept for the books until it is switched on; then delivered orders only', async ()=>{
  await data(); assert.equal(db.prepare('SELECT COUNT(*) n FROM ecrm_book_orders').get().n, 0);
  assert.equal((await call('/ecom-crm/config', {books_on:true})).status, 400);
  assert.equal((await call('/ecom-crm/config', {books_on:true, books_from:'2026-12-01'})).status, 200);
  await data();
  let rows=db.prepare('SELECT * FROM ecrm_book_orders').all();
  assert.equal(rows.length, 1); assert.equal(rows[0].sale_date, '2026-12-04'); assert.equal(rows[0].paid_at, null);
  orders[11].UpdatedAt='2026-12-20 10:00:00+00:00';          // a later edit doesn't move the sale
  await call('/ecom-crm/order', {id:11, pay_state:'paid', paid_at:'2026-12-09'}); await data();
  rows=db.prepare('SELECT * FROM ecrm_book_orders').all(); assert.equal(rows[0].sale_date, '2026-12-04'); assert.equal(rows[0].paid_at, '2026-12-09');
  orders[11].status='cancelled'; await data();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ecrm_book_orders').get().n, 0);
  orders[11].status='delivered'; await data(); delete orders[11]; await data();   // deleted order
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ecrm_book_orders').get().n, 0);
});

test('ledger entries balance: sale with tax, payment, return and refund', ()=>{
  const ctx={byKey:new Proxy({}, {get:(_,k)=>String(k)})};
  const S={cfg:{...ECRM_DEFAULTS, tax_rate:5}, orders:[{order_row_id:11, order_no:'A-11', customer:'Asha', currency:'INR', total:2100, sale_date:'2026-12-04', paid_at:'2026-12-01', returned_at:'2026-12-08', refund:1050}]};
  const out=ecrmAccEntries(S, ctx, {party:(t,n)=>({party_type:t, party:n}), fx:()=>1, newEntry, dr, cr});
  assert.deepEqual(out.map(e=>e.source_type), ['ecom_sale','ecom_receipt','ecom_return','ecom_refund']);
  assert.equal(out[1].entry_date, '2026-12-04');
  const bal={};
  for(const e of out){ let d=0; for(const l of e.lines){ d+=(l.debit||0)-(l.credit||0); bal[l.account_id]=(bal[l.account_id]||0)+(l.debit||0)-(l.credit||0); } assert.ok(Math.abs(d)<0.01, e.source_type); }
  assert.ok(Math.abs(bal.AR)<0.01); assert.equal(bal.UNDEPOSITED, 1050); assert.equal(bal.SALES, -2000); assert.equal(bal.TAX_OUT, -50);
});

test('the migration is the schema the Worker creates', ()=>{
  const sql=readFileSync(new URL('./migrations/0159_ecom_crm.sql', import.meta.url), 'utf8');
  for(const s of ECRM_SCHEMA) assert.ok(sql.includes(s+';'));
});
