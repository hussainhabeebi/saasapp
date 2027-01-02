// 💰 Accounts in the Inbox side panel: /travel-acc/lead on real SQL (node:sqlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleTravelAccounts} from './travel-accounts-routes.js';
import {caPhoneKey,caSamePhone} from './chat-accounts.js';

const day=n=>{ const t=new Date(); t.setUTCDate(t.getUTCDate()+n); return t.toISOString().slice(0,10); };
function env0(){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', client_name:'Al Test Tours', deal_currency:'QAR', ta_table_ids:JSON.stringify({bookings:'tb1'})};
  const trips=[
    {Id:101, client_name:'Ahmed Ali', client_phone:'+974 5550 1111', package_name:'Turkey 6 nights', departure_date:day(20), status:'confirmed', pax:2, sell_price:5000, cost_price:3800},
    {Id:104, client_name:'Ahmed Ali', client_phone:'55501111', package_name:'Baku', departure_date:day(60), status:'quoted', pax:2, sell_price:3000, deposit:500},
    {Id:105, client_name:'Ahmed', client_phone:'', package_name:'Visa only', departure_date:day(5), status:'confirmed', pax:1, sell_price:400},
    {Id:102, client_name:'Sara Khan', client_phone:'55502222', package_name:'Dubai flights', departure_date:day(-10), status:'completed', pax:1, sell_price:900},
  ];
  const env={DB:sqliteD1()};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClient:async()=>client, json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    nccLatest:async(e,cid,prefix)=>prefix.includes('tb1')?{text:JSON.stringify({list:trips}),savedAt:''}:null,
  };
  const call=async(method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer boss@x.com','Content-Type':'application/json'}}; if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handleTravelAccounts(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {env,call};
}

test('phone match: with or without the country code, never on short numbers', ()=>{
  assert.equal(caPhoneKey('+974 5550 1111'),'455501111'); assert.equal(caPhoneKey('123'),'');
  assert.ok(caSamePhone('+974 5550 1111','55501111')); assert.ok(!caSamePhone('55501111','55502222')); assert.ok(!caSamePhone('','55501111'));
});

test('the chat customer\'s trips: value, paid, balance and receipts from Trip Accounts', async()=>{
  const {env,call}=env0();
  // Matched by phone (two formats of the same number) and by the trip ids the Inbox passes; not Sara.
  let r=(await call('GET','/travel-acc/lead?phone=97455501111&trips=105')).body;
  assert.deepEqual(r.trips.map(t=>t.trip_id).sort(),[101,104,105]);
  assert.equal(r.currency,'QAR'); assert.ok(r.can.receipts); assert.ok(r.methods.includes('Cash'));
  // Nothing in the books yet: the quote and the deposit typed on the trip.
  const baku=r.trips.find(t=>t.trip_id===104);
  assert.deepEqual([baku.value,baku.paid,baku.balance,baku.from_quote],[3000,500,2500,true]);
  assert.deepEqual(r.totals,{value:8400, paid:500, balance:7900, trips:3});

  // The panel's + Payment: the quote becomes the sale, then a receipt.
  assert.equal((await call('POST','/travel-acc/trip/from-quote',{id:101})).status,200);
  const rc=(await call('POST','/travel-acc/money',{kind:'receipt', trip_id:101, amount:2000, method:'Bank transfer', date:day(0), ref:'UTR77'})).body;
  assert.match(rc.no,/^TR-/);
  r=(await call('GET','/travel-acc/lead?phone=55501111')).body;
  const tk=r.trips.find(t=>t.trip_id===101);
  assert.deepEqual([tk.value,tk.paid,tk.balance,tk.from_quote],[5000,2000,3000,false]);
  assert.deepEqual(tk.receipts.map(x=>[x.no,x.amount,x.method,x.ref,x.status]),[[rc.no,2000,'Bank transfer','UTR77','posted']]);
  assert.equal(tk.packages_pro,null);

  // A trip that is a Packages Pro departure booking says so (its payments go through Packages Pro).
  await env.DB.prepare(`CREATE TABLE tpp_bookings (id INTEGER PRIMARY KEY, client_id INTEGER, ref TEXT, status TEXT, data_json TEXT)`).run();
  await env.DB.prepare(`INSERT INTO tpp_bookings VALUES (9,7,'PK-0009','confirmed','{"trip_id":101}')`).run();
  r=(await call('GET','/travel-acc/lead?phone=55501111')).body;
  assert.deepEqual(r.trips.find(t=>t.trip_id===101).packages_pro,{booking_id:9, ref:'PK-0009', status:'confirmed'});
  assert.equal(r.trips.find(t=>t.trip_id===104).packages_pro,null);
});
