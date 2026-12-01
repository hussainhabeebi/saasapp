// Umrah & Visa Ops — policies, documents, rooms, trip day, customer link, insights, cash-up.
// Pure rules (umrah-plus.js) and the routes end to end on SQLite (umrah-plus-routes.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {plusConfig,plusPayRule,plusCancel,plusAge,plusGuardianIssues,plusAutoRooms,plusRoomWarnings,plusSeason} from './umrah-plus.js';
import {umrahTestEnv} from './umrah-test-env.js';

/* ── pure rules ── */
test('config: defaults, cleaning, and a 0-day tier is always present', ()=>{
  const d=plusConfig();
  assert.equal(d.deposit_per_pax,0); assert.equal(d.full_pay_days,14); assert.equal(d.cancel_policy.at(-1).days,0);
  const c=plusConfig({deposit_per_pax:'300', cancel_policy:[{days:10,pct:40},{days:10,pct:50},{days:60,pct:0,visa:false}], doc_types:['Photo','Photo','']});
  assert.deepEqual(c.cancel_policy.map(t=>t.days),[60,10,0]);
  assert.equal(c.cancel_policy[1].pct,50);
  assert.deepEqual(c.doc_types,['Photo']);
});

test('payment rule: deposit due → overdue, full payment due → overdue, paid', ()=>{
  const pc=plusConfig({deposit_per_pax:300, deposit_hours:48, full_pay_days:14});
  const bk={pax:2,total:2000,created_at:'2026-11-01T10:00:00Z'}, dep={depart_date:'2026-12-01'};
  assert.equal(plusPayRule(bk,{total:2000,net:0,balance:2000},dep,pc,'2026-11-02T10:00:00Z').status,'deposit_due');
  assert.equal(plusPayRule(bk,{total:2000,net:0,balance:2000},dep,pc,'2026-11-03T10:00:01Z').status,'deposit_overdue');
  const r=plusPayRule(bk,{total:2000,net:600,balance:1400},dep,pc,'2026-11-10T00:00:00Z');
  assert.equal(r.deposit,600); assert.equal(r.full_due,'2026-11-17'); assert.equal(r.status,'full_due');
  assert.equal(plusPayRule(bk,{total:2000,net:600,balance:1400},dep,pc,'2026-11-18T00:00:00Z').status,'full_overdue');
  assert.equal(plusPayRule(bk,{total:2000,net:2000,balance:0},dep,pc,'2026-11-18T00:00:00Z').status,'paid');
});

test('cancellation: tier by days before departure, visa fee kept', ()=>{
  const pol=plusConfig().cancel_policy; // 30:0%, 15:25%, 7:50%, 0:100% — all keep the visa fee
  assert.deepEqual([plusCancel(pol,45,1100,450).deduction, plusCancel(pol,20,1100,450).deduction, plusCancel(pol,10,1100,450).deduction, plusCancel(pol,2,1100,450).deduction],[450,612.5,775,1100]);
  assert.equal(plusCancel(pol,45,300,450).deduction,300); // never more than received
  assert.match(plusCancel(pol,20,1100,450).label,/20 days before departure → 25% deduction/);
});

test('guardian: a minor needs an adult in the booking or the linked family', ()=>{
  assert.equal(plusAge('2010-12-20','2026-12-19'),15);
  const pax=[{id:1,booking_id:1,dob:'2012-01-01'},{id:2,booking_id:2,dob:'2011-05-05',family_key:'F1'},{id:3,booking_id:3,dob:'1980-01-01',family_key:'F1'},{id:4,booking_id:4,pax_type:'child'}];
  const g=plusGuardianIssues(pax,18,'2026-12-19');
  assert.deepEqual([...g.keys()].sort(),[1,4]);
});

test('rooms: families stay together, bachelors share by gender, warnings for mixing and overfilling', ()=>{
  const pax=[1,2,3,4,5].map(i=>({id:i,booking_id:1,gender:i%2?'male':'female',seq:i}))
    .concat([{id:6,booking_id:2,gender:'male',group_type:'bachelor'},{id:7,booking_id:3,gender:'male',group_type:'bachelor'},{id:8,booking_id:4,gender:'female',group_type:'bachelor'}]);
  const a=plusAutoRooms(pax);
  assert.equal(a[1].room,a[4].room); assert.equal(a[5].room_type,'single'); // family of 5 → quad + single
  assert.equal(a[6].room,a[7].room); assert.notEqual(a[6].room,a[8].room);
  assert.deepEqual(plusRoomWarnings(pax,a),[]);
  const w=plusRoomWarnings(pax,{...a,8:{room:a[6].room,room_type:'double'},6:{room:a[6].room,room_type:'double'},7:{room:a[6].room,room_type:'double'}});
  assert.ok(w.some(x=>/max 2/.test(x))); assert.ok(w.some(x=>/unrelated men and women/.test(x)));
});

test('season: per trip, per staff and per agent', ()=>{
  const s=plusSeason([{dep:{id:1,depart_date:'2026-12-01'}, allocated:10, cost:1000, visas:[{visa_status:'received'},{visa_status:'rejected'}], bookings:[
    {status:'confirmed',pax:2,discount:100,staff:'a',b2b_account:'Gulf',pay:{total:2000,net:1500,balance:500}},
    {status:'confirmed',pax:1,discount:0,staff:'b',pay:{total:1000,net:1000,balance:0}},
    {status:'cancelled',pax:1,staff:'a'}]}]);
  assert.deepEqual([s.trips[0].pax,s.trips[0].occupancy,s.trips[0].revenue,s.trips[0].profit,s.trips[0].cancel_rate,s.trips[0].visa_rejection_rate],[3,30,3000,2000,33,50]);
  assert.deepEqual(s.staff.map(x=>[x.key,x.bookings,x.cancelled,x.collection_rate]),[['a',1,1,75],['b',1,0,100]]);
  assert.deepEqual(s.agents.map(x=>[x.key,x.balance]),[['Gulf',500]]);
});

/* ── routes ── */
async function trip(){
  const t=umrahTestEnv({umrah_ops_enabled:'Yes', client_name:'Al Test Tours'});
  const put=await t.call('boss@x.com','PUT','/umrah-ops/settings',{config:{plus:{deposit_per_pax:300,deposit_hours:1}}});
  assert.equal(put.status,200,JSON.stringify(put.body)); assert.equal(put.body.config.plus.deposit_per_pax,300);
  const d=await t.call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:'2026-01-10',return_date:'2026-01-15',rate_adult:850,visa_rate:450,buses:[{allocated:20}]});
  const dep=(await t.call('ops@x.com','GET',`/umrah-ops/departure?id=${d.body.departure.id}`)).body;
  const book=async(ps)=>(await t.call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.departure.id,bus_id:dep.buses[0].id,main_phone:'55501111',main_name:ps[0].full_name,passengers:ps})).body.booking;
  return {...t, dep:dep.departure, book};
}

test('routes: documents, release of seats without deposit, customer link and feedback', async ()=>{
  const {call,dep,book,env}=await trip();
  const a=await book([{full_name:'Father',passport_no:'P1',gender:'male',dob:'1980-01-01'},{full_name:'Kid',passport_no:'P2',dob:'2015-01-01'}]);
  const b=await book([{full_name:'Alone Kid',passport_no:'P3',dob:'2014-01-01'}]);
  // Both bookings were created "now" — backdate them past the 1-hour deposit window.
  env.DB.raw.exec(`UPDATE uo_bookings SET created_at='2025-01-01T00:00:00Z'`);
  const t1=(await call('sales@x.com','GET',`/umrah-ops/plus/trip?departure_id=${dep.id}`)).body;
  assert.equal(t1.rules[a.id].status,'deposit_overdue');
  assert.equal(Object.values(t1.guardian).length,1);
  assert.equal(t1.docs_missing,12); // 3 travellers × 4 default documents
  // Mark a document; the booking edit form doesn't wipe it.
  const px=(await call('sales@x.com','GET',`/umrah-ops/booking?id=${a.id}`)).body;
  const pid=px.passengers[0].id;
  assert.equal((await call('sales@x.com','POST','/umrah-ops/plus/docs',{passenger_id:pid,doc:'Photo',on:true})).body.missing.length,3);
  await call('sales@x.com','PATCH','/umrah-ops/bookings',{id:a.id,rev:(await call('sales@x.com','GET',`/umrah-ops/booking?id=${a.id}`)).body.booking.rev,passengers:px.passengers.map(p=>({...p,docs:undefined}))});
  assert.ok((await call('sales@x.com','GET',`/umrah-ops/booking?id=${a.id}`)).body.passengers[0].docs.Photo);
  // Pay a's deposit; only b is released. Sales can't release.
  await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:a.id,amount:600,method:'Cash'});
  assert.equal((await call('sales@x.com','POST','/umrah-ops/plus/release',{departure_id:dep.id})).status,403);
  assert.deepEqual((await call('boss@x.com','POST','/umrah-ops/plus/release',{departure_id:dep.id})).body.released,[b.ref]);
  // Customer link: same token twice, public view without login, feedback after departure.
  const tok=(await call('sales@x.com','POST','/umrah-ops/plus/share',{booking_id:a.id})).body.token;
  assert.equal((await call('sales@x.com','POST','/umrah-ops/plus/share',{booking_id:a.id})).body.token,tok);
  const pub=await call('','GET',`/umrah-ops/public/trip?t=${tok}`);
  assert.equal(pub.status,200,JSON.stringify(pub.body));
  assert.equal(pub.body.booking.ref,a.ref); assert.equal(pub.body.pay.paid,600); assert.equal(pub.body.agency.name,'Al Test Tours');
  assert.ok(!JSON.stringify(pub.body).includes('P1'), 'passport numbers are not shown');
  assert.equal((await call('','GET',`/umrah-ops/public/trip?t=${'0'.repeat(32)}`)).status,404);
  assert.equal((await call('','POST','/umrah-ops/public/feedback',{t:tok,ratings:{overall:5,hotel:4},comment:'Great'})).status,200);
  const t2=(await call('sales@x.com','GET',`/umrah-ops/plus/trip?departure_id=${dep.id}`)).body;
  assert.equal(t2.feedback.avg.overall,5);
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/rebook')).body.customers[0].ref,a.ref);
});

test('routes: rooms, check-in, batch visas, season and cash-up', async ()=>{
  const {call,dep,book}=await trip();
  const a=await book([{full_name:'Ali',passport_no:'Q1',gender:'male'},{full_name:'Sara',passport_no:'Q2',gender:'female'}]);
  const auto=(await call('ops@x.com','GET',`/umrah-ops/plus/rooms/auto?departure_id=${dep.id}`)).body;
  const ids=Object.keys(auto.assignments);
  assert.equal(auto.assignments[ids[0]].room,auto.assignments[ids[1]].room);
  const saved=(await call('ops@x.com','POST','/umrah-ops/plus/rooms',{departure_id:dep.id,assignments:auto.assignments})).body;
  assert.deepEqual(saved.warnings,[]);
  const ps=(await call('ops@x.com','GET',`/umrah-ops/booking?id=${a.id}`)).body.passengers;
  assert.equal(ps[0].room,'R01');
  assert.equal((await call('ops@x.com','POST','/umrah-ops/plus/checkin',{passenger_id:ps[0].id,point:'Departure',on:true})).status,200);
  assert.ok((await call('ops@x.com','GET',`/umrah-ops/booking?id=${a.id}`)).body.passengers[0].checkins.Departure);
  // Batch: both visas submitted under one ref, findable by it.
  const vs=(await call('ops@x.com','GET','/umrah-ops/visas?queue=all')).body.visas;
  const r=(await call('ops@x.com','POST','/umrah-ops/plus/visas/bulk',{ids:vs.map(v=>v.id),status:'submitted',supplier:'Route Map',batch_ref:'B-0001'})).body;
  assert.equal(r.done,2);
  const found=(await call('ops@x.com','GET','/umrah-ops/visas?queue=all&q=B-0001')).body.visas;
  assert.deepEqual(found.map(v=>[v.visa_status,v.batch_ref,v.supplier]),[['submitted','B-0001','Route Map'],['submitted','B-0001','Route Map']]);
  assert.equal((await call('sales@x.com','POST','/umrah-ops/plus/visas/bulk',{ids:[vs[0].id],status:'received'})).status,403);
  // Season: sales can't see it; accounts can.
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/season?from=2026-01-01&to=2026-12-31')).status,403);
  const s=(await call('acc@x.com','GET','/umrah-ops/plus/season?from=2026-01-01&to=2026-12-31')).body;
  assert.equal(s.trips[0].pax,2); assert.equal(s.staff[0].key,'sales@x.com');
  // Cash-up: receipts by staff × method; accounts signs off with a counted figure.
  await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:a.id,amount:500,method:'Cash'});
  await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:a.id,amount:200,method:'Card'});
  const cu=(await call('acc@x.com','GET','/umrah-ops/plus/cashup')).body;
  assert.deepEqual(cu.expected,{Cash:500,Card:200}); assert.equal(cu.signoff,null);
  assert.equal((await call('sales@x.com','POST','/umrah-ops/plus/cashup',{counted:{Cash:500}})).status,403);
  const so=(await call('acc@x.com','POST','/umrah-ops/plus/cashup',{counted:{Cash:480,Card:200},note:'short 20'})).body;
  assert.deepEqual(so.variance,{Cash:-20,Card:0});
  assert.equal((await call('acc@x.com','GET','/umrah-ops/plus/cashup')).body.signoff.signed_by,'acc@x.com');
});
