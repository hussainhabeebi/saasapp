// ☑️ KMC: several existing passengers in one go (kmc-many.js) on real SQL. One payment, a record, receipt and
// balance for each; all or nothing; one change for many; making a group of passengers booked one by one.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
import {handleTravelAccounts} from './travel-accounts-routes.js';
import {kmcReceiptPdf} from './kmc-crm.js';

const BOSS='boss@kmc.org', ACC='acc@kmc.org', COORD='coord@kmc.org', day=new Date().toISOString().slice(0,10);
async function setup({trips=null,capacity=20}={}){
  const env={DB:sqliteD1()}, C={Id:9,authentik_email:BOSS,team_emails:`${ACC},${COORD}`,...(trips?{industry:'travel',ta_enabled:'Yes',deal_currency:'INR',ta_table_ids:JSON.stringify({bookings:'tb'})}:{})}; let syncs=0;
  const deps={requireSession:async r=>({cid:'9',email:r.headers.get('Authorization').slice(7)}),getClient:async()=>C,json:(d,s=200)=>new Response(JSON.stringify(d),{status:s}),
    nccLatest:async(e,cid,prefix)=>{ if(prefix.includes('/tb/')&&trips){ syncs++; return {text:JSON.stringify({list:trips})}; } return null; }};
  const call=async(path,body,who=BOSS)=>{ const r=await (path.startsWith('/travel-acc')?handleTravelAccounts:handleKmc)(new Request('https://w.test'+(path.startsWith('/travel-acc')?'':'/kmc')+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+who},...(body?{body:JSON.stringify(body)}:{})}),env,deps); return {s:r.status,b:await r.json()}; };
  const ok=async(...a)=>{ const r=await call(...a); assert.equal(r.s,200,a[0]+' '+JSON.stringify(r.b)); return r.b; };
  await ok('/settings',{settings:{roles:{[ACC]:'accounts'}}});
  const trip=(await ok('/trips',{name:'Kashmir'})).id, mk=async(code,cap=capacity)=>(await ok('/departures',{trip_id:trip,code,depart_date:'2027-04-01',capacity:cap,coordinator:COORD})).id, dep=await mk('KASH-1');
  const add=async(name,cost=50000,x={})=>(await ok('/passengers',{departure_id:dep,name,phone:'9847000001',package_cost:cost,...x})).id;
  const ids=[await add('Dhana'),await add('Biju',40000),await add('Chitra')];
  const data=()=>ok('/data'), of=async id=>(await data()).passengers.find(p=>p.id===id).money;
  const split=(amounts,x={})=>({parts:amounts.map((amount,i)=>({passenger_id:ids[i],amount})),total:amounts.reduce((a,b)=>a+b,0),paid_by:'Dhana',instalment:'advance',paid_on:day,method:'UPI',reference:'UTR-77',verify:true,...x});
  return {env,call,ok,dep,mk,add,ids,data,of,split,syncs:()=>syncs};
}

test('one payment, three records: own receipts and balances, one reference', async()=>{
  const t=await setup(), r=await t.ok('/payments/split',t.split([2000,3000,1000.5]),ACC);
  assert.equal(r.split_no,'KMC-J-00001'); assert.equal(new Set(r.payments.map(x=>x.receipt_no)).size,3);
  assert.deepEqual([(await t.of(t.ids[0])).balance,(await t.of(t.ids[1])).balance,(await t.of(t.ids[2])).balance],[48000,37000,48999.5]);
  const d=await t.data(); assert.equal(d.totals.overall.received,6000.5); assert.deepEqual(d.payments.map(x=>[x.split_no,x.split_pax,x.paid_by,x.reference]),Array(3).fill(['KMC-J-00001',3,'Dhana','UTR-77']));
  const rc=await t.ok('/receipt?id='+r.payments[1].id); assert.equal(rc.receipt.amount,3000); assert.equal(rc.receipt.balance,37000); assert.deepEqual(rc.receipt.joint,{no:'KMC-J-00001',pax:3,paid_by:'Dhana'});
  assert.match(new TextDecoder('latin1').decode(await kmcReceiptPdf(rc)),/KMC-J-00001 \| 3 passengers \| paid by Dhana/);
  let e=await t.call('/payments/split',t.split([10,10])); assert.equal(e.b.code,'duplicate_reference'); e=await t.call('/payments',{passenger_id:t.ids[0],instalment:'i1',amount:5,paid_on:day,method:'UPI',reference:'utr 77'}); assert.equal(e.b.code,'duplicate_reference');
});
test('nothing is saved unless it fits everyone', async()=>{
  const t=await setup(), none=async()=>assert.equal((await t.data()).payments.length,0), bad=async(b,re,who)=>{ const r=await t.call('/payments/split',b,who); assert.ok(r.s>=400); assert.match(r.b.error,re); await none(); return r.b; };
  await bad(t.split([2000,3000],{total:6000}),/add up to 5,000, but 6,000/); await bad(t.split([2000]),/at least 2/); await bad(t.split([2000,0]),/Biju an amount/); await bad(t.split([2000,'x'],{total:2000}),/Biju an amount/);
  await bad({...t.split([5,5]),parts:[{passenger_id:t.ids[0],amount:5},{passenger_id:t.ids[0],amount:5}]},/only once/); await bad(t.split([5,5],{reference:''}),/reference/); await bad(t.split([5,5]),/role/,COORD);
  await bad({...t.split([5,5]),parts:[{passenger_id:t.ids[0],amount:5},{passenger_id:999,amount:5}]},/not found/);
  const o=await bad(t.split([100,40001]),/balance of Biju \(40,000\)/); assert.equal(o.code,'overpay'); await t.ok('/payments/split',t.split([100,40001],{confirm_overpay:true}));
  assert.equal((await t.call('/payments/split',t.split([100,50],{reference:'N2'}))).b.code,'possible_duplicate');
  await t.ok('/passengers/cancel',{id:t.ids[2],reason:'ill'}); assert.match((await t.call('/payments/split',t.split([1,1,1],{reference:'N3'}))).b.error,/Chitra's booking is cancelled/);
});
test('waiting for verification: verified together; one can be corrected or reversed on its own', async()=>{
  const t=await setup(), r=await t.ok('/payments/split',t.split([2000,3000,1000],{verify:false})); assert.equal(r.status,'pending'); assert.equal((await t.of(t.ids[0])).total_paid,0);
  await t.ok('/payments/correct',{id:r.payments[0].id,amount:2500});
  assert.equal((await t.call('/payments/verify',{split_no:r.split_no},COORD)).s,403); const v=await t.ok('/payments/verify',{split_no:r.split_no},ACC); assert.equal(v.payments.length,3); assert.equal((await t.call('/payments/verify',{split_no:r.split_no})).s,400);
  assert.equal((await t.of(t.ids[0])).balance,47500);
  const c=await t.ok('/payments/correct',{id:r.payments[1].id,amount:3500,reason:'typed wrongly'}); let d=await t.data(); assert.equal(d.payments.find(x=>x.id===c.id).split_no,r.split_no,'the new receipt stays in the joint payment'); assert.equal((await t.of(t.ids[1])).balance,36500);
  await t.ok('/payments/reverse',{id:r.payments[2].id,reason:'not for her'}); assert.equal((await t.of(t.ids[2])).balance,50000); assert.equal((await t.of(t.ids[0])).total_paid,2500);
});
test('Trip Accounts: each part once, trips refreshed once; a receipt typed for the whole is not doubled', async()=>{
  const trips=[{Id:11,client_name:'Dhana',client_phone:'+91 98470 00001',package_name:'Kashmir',departure_date:'2027-04-01',status:'confirmed',pax:3,sell_price:140000}];
  const t=await setup({trips}), got=async()=>(await t.ok('/travel-acc/trip?id=11')).summary.received, n=t.syncs();
  const r=await t.ok('/payments/split',t.split([2000,2000,2000])); assert.equal(t.syncs()-n,1); assert.ok(r.accounts.every(a=>a.ok&&a.no)); assert.equal(await got(),6000);
  await t.ok('/payments/reverse',{id:r.payments[0].id,reason:'x'}); assert.equal(await got(),4000);
  await t.ok('/travel-acc/money',{kind:'receipt',trip_id:11,amount:900,method:'UPI',date:day,ref:'UTR-88'}); const w=await t.ok('/payments/split',t.split([300,300,300],{reference:'UTR-88'})); assert.ok(w.accounts.every(a=>a.reason==='joint')); assert.equal(await got(),4900);
});
test('one change for several: only what is given, seats checked, group members stay with their group', async()=>{
  const t=await setup(), small=await t.mk('KASH-2',2), [a,b,c]=t.ids;
  assert.equal((await t.ok('/passengers/bulk',{ids:[a,b],plan:'Deluxe'})).changed,2); let d=await t.data(), p=id=>d.passengers.find(x=>x.id===id); assert.deepEqual([p(a).plan,p(a).package_cost,p(b).package_cost,p(c).plan||''],['Deluxe',50000,40000,'']);
  assert.equal((await t.call('/passengers/bulk',{ids:[a,b,c],departure_id:small})).b.code,'full'); assert.equal((await t.data()).passengers.filter(x=>x.departure_id===small).length,0);
  await t.ok('/passengers/bulk',{ids:[a,b],departure_id:small,package_cost:45000}); d=await t.data(); assert.deepEqual([p(a).departure_id,p(b).package_cost,p(c).departure_id],[small,45000,t.dep]);
  assert.equal((await t.call('/passengers/bulk',{ids:[a,b]})).s,400); assert.equal((await t.call('/passengers/bulk',{ids:[a,b],plan:'x'},COORD)).s,403); assert.equal((await t.call('/passengers/bulk',{ids:[a,b],departure_id:777})).s,400);
  assert.match((await t.call('/groups',{passenger_ids:[a,c]})).b.error,/same batch/);
  await t.ok('/groups',{passenger_ids:[a,b]}); assert.match((await t.call('/passengers/bulk',{ids:[a,c],departure_id:t.dep})).b.error,/group booking/);
});
test('passengers booked one by one become a group: costs and payments stay theirs, a group payment is then shared', async()=>{
  const t=await setup(), [a,b,c]=t.ids; await t.ok('/payments/split',t.split([2000,3000]));
  const g=await t.ok('/groups',{passenger_ids:[a,b,c],leader_id:b}); assert.equal(g.leader_id,b); let m=(await t.data()).groups[0].money; assert.deepEqual([m.pax,m.package_total,m.received,m.unnamed],[3,140000,5000,0]); assert.equal((await t.of(a)).total_paid,2000);
  await t.ok('/payments',{group_id:g.id,instalment:'i1',amount:3000,paid_on:day,method:'Cash',verify:true}); assert.deepEqual([(await t.of(a)).total_paid,(await t.of(b)).total_paid,(await t.of(c)).total_paid],[3000,4000,1000]);
  await t.ok('/payments/split',t.split([500,700],{reference:'M2'})); assert.equal((await t.of(b)).total_paid,4700,'chosen members of a group can be paid for too'); assert.equal((await t.call('/groups',{passenger_ids:[a,b]})).s,409);
});
