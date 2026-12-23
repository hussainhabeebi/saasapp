// 🏔️ KMC: correcting a payment, and ledger payments reaching Trip Accounts once and only where they belong.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
import {handleTravelAccounts} from './travel-accounts-routes.js';

const BOSS='boss@kmc.org', ACC='acc@kmc.org', DAY=new Date().toISOString().slice(0,10), DEP='2027-05-10';
function setup(extra={}){
  const env={DB:sqliteD1()}, trips=[{Id:11,client_name:'Anu',client_phone:'+91 98470 00001',package_name:'Hampta Pass',departure_date:DEP,status:'confirmed',pax:2,sell_price:40000}];
  const C={Id:9,industry:'travel',ta_enabled:'Yes',deal_currency:'INR',custom_dashboard:'kmc',authentik_email:BOSS,team_emails:ACC,ta_table_ids:JSON.stringify({bookings:'tb'}),...extra};
  const deps={requireSession:async q=>({cid:'9',email:q.headers.get('Authorization').slice(7)}),getClient:async()=>C,json:(d,s=200)=>new Response(JSON.stringify(d),{status:s}),
    nccLatest:async(e,cid,prefix)=>prefix.includes('/tb/')?{text:JSON.stringify({list:trips})}:null};
  const call=async(who,path,body)=>{ const r=await (path.startsWith('/kmc')?handleKmc:handleTravelAccounts)(new Request('https://w.test'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+who},...(body?{body:JSON.stringify(body)}:{})}),env,deps); return {status:r.status,body:await r.json()}; };
  const acc=async(id=11)=>{ const b=(await call(BOSS,'/travel-acc/trip?id='+id)).body; return {received:b.summary.received,balance:b.summary.balance,money:b.money}; };
  return {env,trips,call,acc};
}
async function booked(t){
  await t.call(BOSS,'/kmc/settings',{settings:{roles:{[ACC]:'accounts'}}});
  const trip=(await t.call(BOSS,'/kmc/trips',{name:'Hampta Pass'})).body.id, dep=(await t.call(BOSS,'/kmc/departures',{trip_id:trip,code:'H-1',depart_date:DEP})).body.id;
  const add=async(name,phone)=>(await t.call(BOSS,'/kmc/passengers',{departure_id:dep,name,phone,package_cost:20000})).body.id;
  const pay=(id,amount,extra={})=>t.call(BOSS,'/kmc/payments',{passenger_id:id,instalment:'advance',amount,paid_on:DAY,method:'UPI',reference:'UTR'+id+'-'+amount,verify:true,...extra});
  const data=async()=>(await t.call(BOSS,'/kmc/data')).body;
  return {dep,a:await add('Anu','9847000001'),b:await add('Biju','9847000009'),add,pay,data};
}

test('a verified payment is in the ledger, the totals and Trip Accounts; reversing takes it out of all', async()=>{
  const t=setup(), s=await booked(t);
  const w=(await s.pay(s.a,5000,{verify:false})).body; assert.equal(w.accounts,undefined); assert.equal((await t.acc()).received,0,'not before it is verified');
  const v=(await t.call(ACC,'/kmc/payments/verify',{id:w.id})).body; assert.equal(v.accounts.ok,true); assert.equal(v.accounts.trip_id,11);
  let a=await t.acc(); assert.equal(a.received,5000); assert.equal(a.money[0].no,v.accounts.no); assert.match(a.money[0].note,new RegExp(v.receipt_no)); assert.equal(a.money[0].method,'Bank transfer');
  let d=await s.data(); assert.equal(d.totals.departures[s.dep].received,5000); assert.equal(d.totals.departures[s.dep].balance,35000);
  const r=await t.call(BOSS,'/kmc/payments/reverse',{id:w.id,reason:'bounced'}); assert.equal(r.body.accounts.ok,true); assert.equal((await t.acc()).received,0);
  d=await s.data(); assert.equal(d.totals.overall.received,0);
});
test('no single matching booking: ledger only, and it says why', async()=>{
  const t=setup(), s=await booked(t);
  let r=(await s.pay(s.b,1000)).body; assert.equal(r.status,'verified'); assert.equal(r.accounts.reason,'no_trip'); assert.match(r.accounts.message,/phone number and departure date/);
  t.trips.push({...t.trips[0],Id:12,client_name:'Family'}); r=(await s.pay(s.a,1000)).body; assert.equal(r.accounts.trip_id,11,'two on one phone: the name decides');
  t.trips.push({...t.trips[0],Id:13}); r=(await s.pay(s.a,1500)).body; assert.equal(r.accounts.reason,'no_trip');
  assert.equal((await setupOther()).reason,'off');
  async function setupOther(){ const o=setup({ta_enabled:'No',industry:''}), q=await booked(o); return (await q.pay(q.a,10)).body.accounts; }
});
test('money already typed into Trip Accounts is linked, not added twice, and not cancelled from the ledger', async()=>{
  const t=setup(), s=await booked(t); await t.call(BOSS,'/travel-acc/trip/from-quote',{id:11});
  await t.call(BOSS,'/travel-acc/money',{trip_id:11,kind:'receipt',amount:5000,method:'Cash',date:DAY,ref:'utr 1-5000'});
  const r=(await s.pay(s.a,5000)).body; assert.equal(r.accounts.linked,true); assert.equal((await t.acc()).received,5000);
  const u=(await t.call(BOSS,'/kmc/payments/reverse',{id:r.id,reason:'x'})).body; assert.equal(u.accounts.reason,'by_hand'); assert.equal((await t.acc()).received,5000);
});
test('correct: waiting = in place; verified = new receipt, old one kept as reversed, everywhere the new amount', async()=>{
  const t=setup(), s=await booked(t), fix=(who,b)=>t.call(who,'/kmc/payments/correct',b);
  const w=(await s.pay(s.a,500,{verify:false})).body; assert.equal((await fix(ACC,{id:w.id,amount:5000})).status,200);
  let x=(await s.data()).payments; assert.equal(x.length,1); assert.equal(x[0].amount,5000); assert.equal(x[0].reference,`UTR${s.a}-500`);
  const v=(await t.call(ACC,'/kmc/payments/verify',{id:w.id})).body;
  assert.equal((await fix(ACC,{id:w.id,amount:6000,reason:'typo'})).status,403,'a receipt is out: admin only');
  assert.equal((await fix(BOSS,{id:w.id,amount:6000})).status,400); assert.equal((await fix(BOSS,{id:w.id})).status,400); assert.equal((await fix(BOSS,{id:w.id,amount:0,reason:'x'})).status,400);
  const over=await fix(BOSS,{id:w.id,amount:20001,reason:'x'}); assert.equal(over.body.code,'overpay'); assert.equal((await t.acc()).received,5000,'a refused change changes nothing');
  const n=(await fix(BOSS,{id:w.id,notes:'paid by father'})).body; assert.equal(n.receipt_no,v.receipt_no,'a note keeps the receipt');
  const r=(await fix(BOSS,{id:w.id,amount:6000,reason:'typo'})).body; assert.equal(r.replaced,v.receipt_no); assert.notEqual(r.receipt_no,v.receipt_no); assert.equal(r.accounts.ok,true);
  const d=await s.data(); x=d.payments; assert.deepEqual(x.map(p=>[p.status,p.amount]),[['reversed',5000],['verified',6000]]); assert.match(x[0].reverse_reason,new RegExp(r.receipt_no)); assert.equal(x[1].notes,'paid by father');
  assert.equal(d.totals.overall.received,6000); assert.equal(d.passengers.find(p=>p.id===s.a).money.balance,14000); assert.equal((await t.acc()).received,6000);
  assert.equal((await fix(BOSS,{id:w.id,amount:1,reason:'x'})).status,400,'the old one is closed');
  const two=await Promise.all([fix(BOSS,{id:r.id,amount:7000,reason:'a'}),fix(BOSS,{id:r.id,amount:8000,reason:'b'})]);
  assert.deepEqual(two.map(q=>q.status).sort(),[200,409]); assert.equal((await s.data()).payments.filter(p=>p.status==='verified').length,1);
});
