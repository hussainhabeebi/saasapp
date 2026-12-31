// Fazil Desk (fazil.js, fazil-routes.js): private to the account Admin gave it to; money by role.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { _resetClientsMirror } from './clients-d1.js';
import { fdMoney, fdToConfirm, fdConfirmedOn } from './fazil.js';
import { FD_SCHEMA } from './fazil-routes.js';
import { readFileSync } from 'node:fs';

const CLIENTS='mxl33bg4wi70fqj', TODAY=new Date().toISOString().slice(0,10);
function d1(db){
  const prepare=sql=>{ let args=[]; const st={ bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; }, async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(l){ const o=[]; for(const s of l) o.push(/^\s*SELECT/i.test(s.sql||'')?await s.all():await s.all().catch(()=>s.run())); return o; }};
}
async function sign(payload){
  const body=btoa(JSON.stringify({...payload, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('s'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function run(records, fn){
  _resetClientsMirror();
  const db=new DatabaseSync(':memory:'), env={SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)}, real=globalThis.fetch;
  let writes=0;
  globalThis.fetch=async(url, o={})=>{ if(o.method&&o.method!=='GET'){ writes++; return Response.json({}); } const m=String(url).match(new RegExp(`/tables/${CLIENTS}/records/(\\d+)`)); return m&&records[m[1]]?Response.json(records[m[1]]):m?new Response('{}',{status:404}):Response.json({list:[]}); };
  const call=async(path, {method='GET', token, body}={})=>{ const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{...(token?{Authorization:'Bearer '+token}:{}), 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})}), env, {waitUntil(){}}); return {status:r.status, data:await r.json()}; };
  try{ await fn({db, call, writes:()=>writes, admin:await sign({role:'admin'})}); } finally{ globalThis.fetch=real; }
}
const rec=(Id, x={})=>({Id, client_name:'Agency '+Id, industry:'travel', ta_enabled:'Yes', deal_currency:'AED', authentik_email:'boss@x.com', team_emails:'staff@x.com,books@x.com', team_permissions:'{"staff@x.com":{"role":"agent"}}', ...x});

test('only an account Leadvyne Admin gave it to can open Fazil Desk or call any /fazil route', async ()=>{
  await run({301:rec(301), 302:rec(302)}, async ({db, call, admin, writes})=>{
    const a=await sign({cid:301, email:'boss@x.com'}), b=await sign({cid:302, email:'boss@x.com'});
    for(const p of ['/fazil/session', '/fazil/home', '/fazil/anything']){
      assert.equal((await call(p)).status, 401);
      for(const t of [a, b]){ const r=await call(p, {token:t}); assert.equal(r.status, 403, p); assert.equal(r.data.code, 'fd_not_enabled'); }
    }
    // The owner cannot give it to themselves from the skin picker's route.
    assert.equal((await call('/dashboard-skin', {method:'POST', token:b, body:{skin:'fazil-desk'}})).status, 403);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM client_dashboards WHERE client_id=302`).get().n, 0);
    const set=await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:301, custom_dashboard:'fazil-desk'}});
    assert.equal(set.status, 200); assert.equal(set.data.chat_flow, undefined); assert.equal(writes(), 0);   // the bot's chat flow is not touched
    assert.equal((await call('/session/me', {token:a})).data.client.custom_dashboard, 'fazil-desk');
    assert.deepEqual((await call('/fazil/session', {token:a})).data, {ok:true, role:'manager', sees_money:true});
    assert.equal((await call('/fazil/session', {token:b})).status, 403);
    // The owner may look at another skin and come back; Admin choosing another one ends access.
    assert.equal((await call('/dashboard-skin', {method:'POST', token:a, body:{skin:'travel-agency'}})).status, 200);
    assert.equal((await call('/dashboard-skin', {method:'POST', token:a, body:{skin:'fazil-desk'}})).status, 200);
    await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:301, custom_dashboard:'travel-agency'}});
    assert.equal((await call('/fazil/home', {token:a})).status, 403);
  });
});

test('home: a sales login is never sent sales, margin or supplier dues', async ()=>{
  await run({303:rec(303)}, async ({db, call, admin})=>{
    await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:303, custom_dashboard:'fazil-desk'}});
    const boss=await sign({cid:303, email:'boss@x.com'}), staff=await sign({cid:303, email:'staff@x.com'}), books=await sign({cid:303, email:'books@x.com'});
    assert.equal((await call('/fazil/home', {token:boss})).status, 200);
    db.prepare(`INSERT INTO tf_trips (client_id, trip_id, status, status_at, currency, quote_sell, quote_cost) VALUES (303,1,'confirmed',?,'AED',5000,4000),(303,2,'quoted',?,'AED',9000,1)`).run(TODAY, TODAY);
    db.prepare(`INSERT INTO tp_services (client_id, trip_id, type, confirm_status) VALUES (303,1,'hotel','requested'),(303,1,'houseboat','to_book'),(303,1,'hotel','confirmed'),(303,2,'hotel','to_book')`).run();
    const h=(await call('/fazil/home', {token:boss})).data;
    assert.deepEqual(h.to_confirm, {hotel:1, houseboat:1, other:0});
    assert.deepEqual([h.money.sales, h.money.margin, h.money.trips], [{AED:5000}, {AED:1000}, 1]);
    const s=(await call('/fazil/home', {token:staff})).data;
    assert.equal(s.role, 'sales'); assert.equal('money' in s, false); assert.deepEqual(s.to_confirm, h.to_confirm);
    db.prepare(`INSERT INTO tf_settings (client_id, data_json) VALUES (303,?) ON CONFLICT(client_id) DO UPDATE SET data_json=excluded.data_json`).run('{"roles":{"books@x.com":"accounts"}}');
    assert.equal((await call('/fazil/home', {token:books})).data.money.sales.AED, 5000);
  });
});

test('money: quoted trips are not sales, currencies stay apart, a sale without a cost gives no margin', ()=>{
  const t=(trip_id, x)=>({trip_id, status:'confirmed', status_at:'2026-05-10T10:00:00Z', currency:'AED', quote_sell:0, quote_cost:0, ...x});
  const data={lines:[{trip_id:4, kind:'sale', amount:800, status:'active', mode:'principal'},{id:9, trip_id:4, kind:'cost', amount:500, status:'active', mode:'principal', supplier_id:1, due_date:'2026-05-01'}], money:[{id:1, kind:'supplier_payment', status:'posted', supplier_id:1, amount:200, date:'2026-05-02'}], suppliers:[{id:1, name:'Hotel'}], blocks:[],
    trips:[t(1,{quote_sell:1000, quote_cost:700}), t(2,{quote_sell:300, currency:'USD'}), t(3,{status:'quoted', quote_sell:9999}), t(4), t(5,{status_at:'2026-04-30', quote_sell:50, quote_cost:1}), t(6,{status:'cancelled', quote_sell:70})]};
  const m=fdMoney(data, {}, {currency:'AED', today:'2026-05-20'});
  assert.deepEqual(m, {month:'2026-05', sales:{AED:1800, USD:300}, margin:{AED:600}, supplier_due:{AED:300}, trips:3, no_cost:1, overdue_bills:1});
  assert.equal(fdConfirmedOn({invoice_date:'2026-03-02', status_at:'2026-05-01'}), '2026-03-02');
  assert.deepEqual(fdToConfirm([{trip_id:1, type:'hotel', confirm_status:'cancelled'},{trip_id:1, type:'transfer', confirm_status:'to_book'}], data.trips), {hotel:0, houseboat:0, other:1});
});

test('the migration and the table the Worker creates are the same', ()=>{
  const sql=readFileSync(new URL('./migrations/0163_fazil_desk.sql', import.meta.url), 'utf8');
  for(const s of FD_SCHEMA) assert.ok(sql.includes(s+';'));
});
