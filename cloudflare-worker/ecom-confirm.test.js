// ✅ Confirmed orders: order + lead + Meta Purchase + review request, and predicted orders.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { ECOM_DRAFT_ORDER_NOTE, ECOM_INTENT_ORDER_NOTE } from './worker.js';

const LEADS='mvg6rcw0ia5qqrx', CLIENTS='mxl33bg4wi70fqj', ORDERS='tOrders';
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
let db, env, origFetch, meta, wa, templates, leads, orders, client, metaOk;
const day=n=>new Date(Date.now()-n*864e5).toISOString();
beforeEach(()=>{
  db=new DatabaseSync(':memory:');
  for(const f of ['0001_reviews_referrals.sql','0003_meta_capi_log.sql','0118_meta_ads_report.sql','0155_ecom_order_confirms.sql']) db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  env={DB:d1(db), SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', ALLOWED_ORIGINS:'https://app.leadvyne.com', WORKER_BASE_URL:'https://worker.test'};
  meta=[]; wa=[]; templates=[]; metaOk=true;
  client={Id:7, client_name:'Shop', industry:'ecommerce', authentik_email:'boss@biz.com', team_emails:'riya@biz.com', deal_currency:'INR', ecom_table_ids:JSON.stringify({orders:ORDERS}),
    meta_pixel_id:'744598038086701', meta_capi_token:'EAAGood', review_link:'https://g.page/r/shop/review', chatwoot_base:'https://cw.test', chatwoot_account_id:1, chatwoot_token:'cw'};
  leads={
    41:{Id:41, ClientId:'7', Name:'Asha', Phone:'919876543210', Stage:'interested', Score:'Hot', ConversationID:'55', CtwaClid:'clid-1', LastMsgAt:day(0)},
    42:{Id:42, ClientId:'7', Name:'Binu', Phone:'919800000002', Stage:'chat_order', OrderCollect:'{"chatOrder":true}', ConversationID:'56', Owner:'someone@biz.com', LastMsgAt:day(1)},
    43:{Id:43, ClientId:'99', Name:'Other', Phone:'919800000003', Stage:'new'},
  };
  orders={};
  origFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=decodeURIComponent(String(url)), method=opts.method||'GET';
    if(u.includes('graph.facebook.com') && u.includes('/events')){ meta.push(JSON.parse(opts.body).data[0]); return metaOk?Response.json({events_received:1}):Response.json({error:{message:'Bad token', code:190}}, {status:400}); }
    if(u.includes('graph.facebook.com') && u.includes('/messages')){ templates.push(JSON.parse(opts.body)); return Response.json({messages:[{id:'w1'}]}); }
    if(u.startsWith('https://cw.test')){ if(method==='POST') wa.push({url:u, body:JSON.parse(opts.body)}); return Response.json({id:1}); }
    if(u.includes(`/tables/${CLIENTS}/records/7`)) return Response.json(client);
    for(const [table, rows, cidKey] of [[LEADS, leads, 'ClientId'], [ORDERS, orders, 'client_id']]){
      const one=u.match(new RegExp(`/tables/${table}/records/(\\d+)$`));
      if(one) return rows[one[1]]?Response.json(rows[one[1]]):Response.json({}, {status:404});
      if(!u.includes(`/tables/${table}/records`)) continue;
      if(method==='PATCH'){ for(const p of [].concat(JSON.parse(opts.body))) Object.assign(rows[p.Id], p); return Response.json({Id:1}); }
      if(method==='POST'){ const Id=Math.max(100, ...Object.keys(rows).map(Number))+1; rows[Id]={Id, CreatedAt:new Date().toISOString(), ...JSON.parse(opts.body)}; return Response.json({Id}); }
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
const base={customer_name:'Asha', customer_phone:'+91 98765 43210', items:'Romper × 1', total:1499, currency:'INR', report_meta:true};

test('confirming an order for a lead saves it, updates the lead, reports a Purchase and asks for a review', async ()=>{
  const {status, data}=await call('/ecom/orders/confirm', {...base, lead_id:41, review:{send:true, delay_hours:0}});
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.lead_id, 41);
  const o=orders[data.Id];
  assert.equal(o.status, 'received'); assert.equal(o.total, 1499); assert.equal(o.client_id, '7');
  assert.equal(leads[41].DealValue, 1499); assert.ok(leads[41].ClosedAt); assert.equal(leads[41].Stage, 'interested', 'the stage only moves when asked');
  assert.equal(data.meta.status, 'sent');
  assert.equal(meta.length, 1);
  assert.equal(meta[0].event_name, 'Purchase');
  assert.deepEqual([meta[0].custom_data.value, meta[0].custom_data.currency, meta[0].user_data.ctwa_clid, meta[0].event_id], [1499, 'INR', 'clid-1', `order_7_${data.Id}`]);
  assert.equal(data.review.status, 'sent');
  assert.equal(wa.length, 1);
  assert.match(wa[0].url, /conversations\/55\//);
  assert.match(wa[0].body.content, /Hi Asha.*reviews\/click\?lead_id=41/s);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM review_requests WHERE lead_id=41').get().n, 1);
});

test('without a lead id the lead is found by phone; an unknown phone still saves and reports', async ()=>{
  const a=await call('/ecom/orders/confirm', {...base, customer_phone:'9876543210'});
  assert.equal(a.data.lead_id, 41);
  const b=await call('/ecom/orders/confirm', {...base, customer_phone:'9000000009', review:{send:true, delay_hours:0}});
  assert.equal(b.data.lead_id, null);
  assert.equal(b.data.meta.status, 'sent');
  assert.equal(b.data.review.status, 'failed');
  assert.match(b.data.review.detail, /No WhatsApp chat/);
});

test('a predicted order becomes the confirmed one, and the bot stops taking that order', async ()=>{
  orders[5]={Id:5, client_id:'7', order_id:'ORD-5', customer_phone:'919800000002', customer_name:'Binu', items:'Jhabla', status:'draft', notes:ECOM_DRAFT_ORDER_NOTE+'\nGift wrap', order_date:day(0), CreatedAt:day(0)};
  const {data}=await call('/ecom/orders/confirm', {customer_phone:'919800000002', total:500, report_meta:true});
  assert.equal(data.Id, 5); assert.equal(data.from_predicted, true);
  assert.equal(Object.keys(orders).length, 1);
  assert.deepEqual([orders[5].status, orders[5].items, orders[5].notes, orders[5].order_id], ['received', 'Jhabla', 'Gift wrap', 'ORD-5']);
  assert.deepEqual([leads[42].Stage, leads[42].OrderCollect], ['new', '']);
});

test('confirming the same order again neither reports nor asks twice; a refused event can be retried', async ()=>{
  metaOk=false;
  const first=await call('/ecom/orders/confirm', {...base, lead_id:41, review:{send:true, delay_hours:0}});
  assert.equal(first.status, 200); assert.equal(first.data.meta.status, 'failed'); assert.match(first.data.meta.detail, /Bad token/);
  metaOk=true;
  const again={...base, Id:first.data.Id, lead_id:41, review:{send:true, delay_hours:0}};
  assert.equal((await call('/ecom/orders/confirm', again)).data.meta.status, 'sent');
  await call('/ecom/orders/confirm', again);
  assert.equal(meta.length, 2); assert.equal(wa.length, 1);
});

test('a sale already reported from the lead is not counted twice; the next order is', async ()=>{
  db.prepare(`INSERT INTO meta_capi_events (client_id, event, lead_id, sent_at) VALUES (7,'purchase',41,?)`).run(day(1));
  assert.equal((await call('/ecom/orders/confirm', {...base, lead_id:41})).data.meta.status, 'already_sent');
  db.prepare(`UPDATE meta_capi_events SET sent_at=?`).run(day(30));
  assert.equal((await call('/ecom/orders/confirm', {...base, lead_id:41, allow_duplicate:true})).data.meta.status, 'sent');
  assert.equal((await call('/ecom/orders/confirm', {...base, lead_id:41, allow_duplicate:true})).data.meta.status, 'sent', 'repeat order the same week');
  assert.equal(meta.length, 2);
});

test('a second open order for the phone is refused until allowed', async ()=>{
  await call('/ecom/orders/confirm', base);
  const dup=await call('/ecom/orders/confirm', base);
  assert.equal(dup.status, 409); assert.equal(Object.keys(orders).length, 1);
  assert.equal((await call('/ecom/orders/confirm', {...base, allow_duplicate:true})).status, 200);
});

test('a delayed review is sent by the cron, and not for a cancelled order', async ()=>{
  const a=(await call('/ecom/orders/confirm', {...base, lead_id:41, review:{send:true, delay_hours:72}})).data;
  assert.equal(a.review.status, 'pending'); assert.equal(wa.length, 0);
  const {ocSweepReviews}=await import('./ecom-confirm.js');
  const row=()=>db.prepare('SELECT * FROM ecom_order_confirms WHERE order_row_id=?').get(a.Id);
  const deps={getClient:async()=>client, getOrder:async()=>({order:orders[a.Id]}), ncFetch:(e, p)=>fetch(`https://nc.test/${p}`), leadsTable:LEADS,
    reviewLink:async()=>'https://l', convId:l=>l.ConversationID, windowOpen:async()=>({open:false, last_in_at:day(3)}), reviewTemplate:()=>({name:'review_me'}),
    sendText:async()=>{ throw new Error('window closed'); }, sendTemplate:async(e, c, t, o, link)=>{ templates.push({t, o, link}); return {status:'sent'}; }};
  assert.equal(await ocSweepReviews(env, deps), 0, 'not due yet');
  db.prepare('UPDATE ecom_order_confirms SET review_due_at=?').run(day(1));
  assert.equal(await ocSweepReviews(env, deps), 1);
  assert.equal(await ocSweepReviews(env, deps), 0, 'once');
  assert.deepEqual([row().review_status, templates.length, templates[0].link], ['sent', 1, 'https://l']);
  db.exec(`DELETE FROM review_requests; UPDATE ecom_order_confirms SET review_status='pending'`);
  orders[a.Id].status='cancelled';
  await ocSweepReviews(env, deps);
  assert.deepEqual([row().review_status, templates.length], ['skipped', 1]);
});

test('"also move to Won" moves the lead; Meta off or not connected is said, not hidden', async ()=>{
  delete client.meta_pixel_id;
  const {data}=await call('/ecom/orders/confirm', {...base, lead_id:41, mark_won:true});
  assert.equal(leads[41].Stage, 'won'); assert.equal(data.meta.status, 'not_connected'); assert.equal(meta.length, 0);
});

test('needs a session, a real status, a phone, and this client\'s own lead and order', async ()=>{
  assert.equal((await call('/ecom/orders/confirm', base, null)).status, 401);
  assert.equal((await call('/ecom/orders/confirm', {...base, status:'draft'})).status, 400);
  assert.equal((await call('/ecom/orders/confirm', {...base, customer_phone:''})).status, 400);
  assert.equal((await call('/ecom/orders/confirm', {...base, lead_id:43})).status, 404);
  orders[9]={Id:9, client_id:'99', status:'draft'};
  assert.equal((await call('/ecom/orders/confirm', {...base, Id:9})).status, 404);
  assert.equal(meta.length, 0);
});

test('predicted orders: drafts and sent links first, then likely leads; placed customers drop out', async ()=>{
  orders[1]={Id:1, client_id:'7', customer_phone:'919800000002', status:'draft', items:'Jhabla', CreatedAt:day(1)};
  orders[2]={Id:2, client_id:'7', customer_phone:'919811111111', status:'pending', notes:ECOM_INTENT_ORDER_NOTE, items:'Mug', CreatedAt:day(2)};
  orders[3]={Id:3, client_id:'7', customer_phone:'919822222222', status:'pending', notes:ECOM_INTENT_ORDER_NOTE, items:'Cap', CreatedAt:day(4)};
  orders[4]={Id:4, client_id:'7', customer_phone:'919822222222', status:'shipped', items:'Cap', CreatedAt:day(3)};
  const {data}=await call('/ecom/orders/predicted');
  assert.deepEqual(data.orders.map(o=>[o.order_row_id, o.reason, o.lead_id]), [[1, 'Started ordering in chat', 42], [2, 'Order link sent', null]]);
  assert.deepEqual(data.leads.map(l=>[l.lead_id, l.reason]), [[41, 'Hot lead']]);
  assert.deepEqual(data.setup, {meta:true, review_link:true, review_template:false, review_delay_hours:72});
});

test('lead search: by name or phone, staff only see their own and unassigned leads', async ()=>{
  assert.deepEqual((await call('/ecom/orders/lead-search?q=ash')).data.leads.map(l=>l.lead_id), [41]);
  assert.deepEqual((await call('/ecom/orders/lead-search?q=9800000002')).data.leads.map(l=>l.lead_id), [42]);
  assert.deepEqual((await call('/ecom/orders/lead-search?q=9800000002', null, 'riya@biz.com')).data.leads, []);
});
