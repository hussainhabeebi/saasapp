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

/* ── connected to the other modules ── */
test('connected: readiness, exports, Finance (close check, actual costs, cash-up payouts) and alerts', async ()=>{
  const t=umrahTestEnv({umrah_ops_enabled:'Yes', umrah_finance_enabled:'Yes'});
  const {call,env}=t;
  await call('boss@x.com','PUT','/umrah-ops/settings',{config:{plus:{doc_types:['Photo'],docs_block_ready:true}}});
  const d=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:'2026-01-10',return_date:'2026-01-15',rate_adult:1000,visa_rate:0,cost_per_pax:400,buses:[{allocated:20}]})).body.departure;
  const bus=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.id}`)).body.buses[0];
  const bk=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:d.id,bus_id:bus.id,main_phone:'55501111',passengers:[{full_name:'Kid Alone',dob:'2015-01-01',visa_need:'none',passport_no:'K1',passport_expiry:'2030-01-01',nationality:'IN',gender:'male'}]})).body.booking;
  // Readiness: guardian and the document both block "ready to travel".
  const rd=(await call('ops@x.com','GET',`/umrah-ops/booking?id=${bk.id}`)).body.readiness;
  assert.ok(rd.issues.some(i=>/Under 18 with no adult/.test(i)), rd.issues.join('|'));
  assert.ok(rd.issues.some(i=>/Photo not received/.test(i)));
  // Exports: emergency list and documents checklist.
  const pid=(await call('ops@x.com','GET',`/umrah-ops/booking?id=${bk.id}`)).body.passengers[0].id;
  await call('sales@x.com','POST','/umrah-ops/plus/docs',{passenger_id:pid,doc:'Photo',on:true});
  const ex=(await call('ops@x.com','GET',`/umrah-ops/export?departure_id=${d.id}&kind=documents`)).body;
  assert.deepEqual(ex.columns.slice(-2),['Photo','Missing']); assert.equal(ex.rows[0].at(-2),'✓');
  assert.ok((await call('ops@x.com','GET',`/umrah-ops/export?departure_id=${d.id}&kind=emergency`)).body.columns.includes('Blood group'));
  // Finance: a supplier bill for the trip → actual cost in Insights, owed in the close check; a cash payout in the cash-up.
  const sup=(await call('boss@x.com','POST','/umrah-ops/fin/suppliers',{name:'Hotel Co',type:'hotel'})).body.supplier;
  assert.ok(sup, 'supplier created');
  assert.equal((await call('boss@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:sup.id,kind:'bill',amount:700,category:'hotel',departure_id:d.id})).status,200);
  await call('acc@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:bk.id,amount:1000,method:'Cash'});
  await call('boss@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:sup.id,kind:'payment',amount:300,method:'Cash',departure_id:d.id});
  const s=(await call('acc@x.com','GET','/umrah-ops/plus/season?from=2026-01-01&to=2026-12-31')).body;
  assert.equal(s.trips[0].cost,700); assert.equal(s.trips[0].profit,300);
  const cu=(await call('acc@x.com','GET','/umrah-ops/plus/cashup')).body;
  assert.deepEqual([cu.expected.Cash,cu.payouts.Cash],[700,300]);
  const chk=(await call('boss@x.com','POST','/umrah-ops/departures/close',{id:d.id,action:'check'})).body;
  assert.ok(chk.checks.some(c=>/400 still owed to suppliers/.test(c)), chk.checks.join('|'));
  // Alerts: the minor without an adult (trip already departed → not listed); a future trip with an overdue deposit is.
  await call('boss@x.com','PUT','/umrah-ops/settings',{config:{plus:{doc_types:['Photo'],deposit_per_pax:100,deposit_hours:1}}});
  const soon=new Date(Date.now()+5*864e5).toISOString().slice(0,10);
  const d2=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'5 days',depart_date:soon,rate_adult:500,buses:[{allocated:10}]})).body.departure;
  const b2=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d2.id}`)).body.buses[0];
  await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:d2.id,bus_id:b2.id,main_phone:'55502222',passengers:[{full_name:'Child Only',pax_type:'child'}]});
  env.DB.raw.exec(`UPDATE uo_bookings SET created_at='2025-01-01T00:00:00Z' WHERE departure_id=${d2.id}`);
  const al=(await call('boss@x.com','GET','/umrah-ops/plus/alerts')).body.alerts.map(a=>a.text);
  assert.ok(al.some(a=>/deposit overdue/.test(a)), al.join('|'));
  assert.ok(al.some(a=>/minor\(s\) with no adult/.test(a)));
  assert.ok(al.some(a=>/documents missing/.test(a)));
  assert.ok(al.some(a=>/without a room/.test(a)));
});

test('connected: Pro WhatsApp — deposit reminder and feedback request carry the customer link', async ()=>{
  const sent=[];
  const t=umrahTestEnv({umrah_ops_enabled:'Yes', umrah_pro_enabled:'Yes', client_name:'Al Test Tours'},{waSend:async(e,c,cid,body)=>{ sent.push(body); return 'wamid.'+sent.length; }});
  const {call,env,client,deps}=t;
  const {upRunReminders}=await import('./umrah-pro-routes.js');
  await call('boss@x.com','PUT','/umrah-ops/settings',{config:{plus:{deposit_per_pax:200,deposit_hours:1,trip_url:'https://app.example.com/umrah-trip.html'}}});
  await call('boss@x.com','PUT','/umrah-ops/pro/wa',{config:{enabled:true,events:{deposit_reminder:{on:true},feedback_request:{on:true,days:1}}}});
  const today=new Date().toISOString().slice(0,10), yday=new Date(Date.now()-864e5).toISOString().slice(0,10), later=new Date(Date.now()+20*864e5).toISOString().slice(0,10);
  const mk=async(depart,ret,phone)=>{ const d=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:depart,return_date:ret,rate_adult:800,buses:[{allocated:10}]})).body.departure;
    const bus=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.id}`)).body.buses[0];
    return (await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:d.id,bus_id:bus.id,main_name:'Cust',main_phone:phone,wa_consent:true,passengers:[{full_name:'Cust'}]})).body.booking; };
  await mk(later,'','55501111');                                   // future trip, deposit unpaid
  await mk(new Date(Date.now()-6*864e5).toISOString().slice(0,10),yday,'55502222'); // returned yesterday
  env.DB.raw.exec(`UPDATE uo_bookings SET created_at='2025-01-01T00:00:00Z'`);
  const r=await upRunReminders(env,client,7,deps.waSend,'QAR',today);
  assert.equal(r.sent,2,JSON.stringify(sent));
  const txt=sent.map(b=>JSON.stringify(b)).join(' ');
  assert.match(txt,/deposit of QAR 200/);
  assert.match(txt,/https:\/\/app\.example\.com\/umrah-trip\.html\?t=[0-9a-f]{32}/);
  assert.match(txt,/please rate your trip/i);
  assert.equal((await upRunReminders(env,client,7,deps.waSend,'QAR',today)).sent,0, 'each is sent once');
});

test('letterheads: managers save companies with a logo; bad logos are refused', async ()=>{
  const {call}=umrahTestEnv({umrah_ops_enabled:'Yes'});
  assert.deepEqual((await call('sales@x.com','GET','/umrah-ops/plus/letterheads')).body,{list:[],default_id:''});
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const list=[{id:'qswaa',name:'Al Qswaa Global Tours',address:'Doha',logo:png},{id:'manaseek',name:'Al Manaseek',color:'#0F6E56'}];
  assert.equal((await call('sales@x.com','POST','/umrah-ops/plus/letterheads',{list})).status,403);
  const r=await call('boss@x.com','POST','/umrah-ops/plus/letterheads',{list,default_id:'manaseek'});
  assert.equal(r.status,200); assert.equal(r.body.default_id,'manaseek'); assert.equal(r.body.list[0].logo,png); assert.equal(r.body.list[0].color,'#0369A1');
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/letterheads')).body.list.length,2);
  const bad=await call('boss@x.com','POST','/umrah-ops/plus/letterheads',{list:[{name:'X',logo:'data:text/html;base64,PHNjcmlwdD4='}]});
  assert.equal(bad.status,400); assert.match(bad.body.error,/PNG, JPG or WebP/);
});

test('accounting link: Umrah money flows into the double-entry ledger, balanced, revenue on the travel date', async ()=>{
  const {call,env}=umrahTestEnv({umrah_ops_enabled:'Yes', umrah_finance_enabled:'Yes'});
  const day=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10);
  const mkTrip=async(date)=>{ const d=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:date,rate_adult:800,visa_rate:200,buses:[{allocated:20}]})).body.departure;
    return {d, bus:(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.id}`)).body.buses[0]}; };
  const book=async(t,name,pp)=>(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:t.d.id,bus_id:t.bus.id,main_name:name,passengers:[{full_name:name,passport_no:pp}]})).body.booking;
  const pay=(type,id,amount,method,paid_on)=>call('acc@x.com','POST','/umrah-ops/payments',{target_type:type,target_id:id,amount,method,paid_on});
  const A=await mkTrip('2026-01-10'), B=await mkTrip(day(30));
  const a1=await book(A,'Departed Customer','P1'), a2=await book(A,'Cancelled Customer','P2'), b1=await book(B,'Future Customer','P3');
  assert.equal(a1.total,1000);
  await pay('booking',a1.id,600,'Cash','2026-01-01'); await pay('booking',a1.id,400,'Card','2026-01-20');
  await pay('booking',b1.id,200,'Cash',day(0));
  await pay('booking',a2.id,300,'Cash','2026-01-02');
  assert.equal((await call('boss@x.com','POST','/umrah-ops/bookings/action',{id:a2.id,action:'cancel',reason:'changed plans'})).status,200);
  const rf=(await call('sales@x.com','POST','/umrah-ops/refunds',{target_type:'booking',target_id:a2.id,deduction:100,reason:'cancelled'})).body.refund;
  await call('boss@x.com','POST','/umrah-ops/refunds/action',{id:rf.id,action:'approve'});
  await call('acc@x.com','POST','/umrah-ops/refunds/action',{id:rf.id,action:'pay',method:'Cash'});
  const v=(await call('sales@x.com','POST','/umrah-ops/visas',{visa_type:'Saudi Umrah',price:450,applicants:[{full_name:'Visa Only',passport_no:'V1'}]})).body.visas[0];
  await pay('visa',v.id,450,'Cash',day(0));
  const sup=(await call('boss@x.com','POST','/umrah-ops/fin/suppliers',{name:'Hotel Co',type:'hotel'})).body.supplier;
  await call('boss@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:sup.id,kind:'bill',amount:300,category:'hotel',departure_id:B.d.id,date:day(0)});
  await call('boss@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:sup.id,kind:'bill',amount:500,category:'hotel',departure_id:A.d.id,date:'2026-01-05'});
  await call('boss@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:sup.id,kind:'payment',amount:200,method:'Cash',date:day(0)});
  const cu=(await call('acc@x.com','GET','/umrah-ops/plus/cashup')).body;
  await call('acc@x.com','POST','/umrah-ops/plus/cashup',{counted:{...cu.expected,Cash:cu.expected.Cash-10}});
  // Off until switched on; sales can't see it; only a manager switches it on.
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/accounting')).status,403);
  assert.equal((await call('acc@x.com','GET','/umrah-ops/plus/accounting')).body.link.enabled,false);
  assert.equal((await call('acc@x.com','POST','/umrah-ops/plus/accounting',{enabled:true})).status,403);
  const on=(await call('boss@x.com','POST','/umrah-ops/plus/accounting',{enabled:true})).body;
  assert.equal(on.accounts_added,8, JSON.stringify(on)); assert.ok(on.sync.posted>0); assert.deepEqual(on.sync.warnings,[]);
  const g=(await call('acc@x.com','GET','/umrah-ops/plus/accounting')).body;
  assert.equal(g.currency.books,'QAR');
  const bal=Object.fromEntries(g.balances.map(b=>[b.key,b.balance]));
  assert.deepEqual({TOUR_REV:bal.TOUR_REV, VISA_REV:bal.VISA_REV, CANCEL_INCOME:bal.CANCEL_INCOME, TRAVEL_DEPOSITS:bal.TRAVEL_DEPOSITS, TRAVEL_PREPAID:bal.TRAVEL_PREPAID, TOUR_COST:bal.TOUR_COST, AP:bal.AP, CASH_SHORT:bal.CASH_SHORT, AR:bal.AR||0},
    {TOUR_REV:800, VISA_REV:650, CANCEL_INCOME:100, TRAVEL_DEPOSITS:200, TRAVEL_PREPAID:300, TOUR_COST:500, AP:600, CASH_SHORT:10, AR:0});
  // Every Umrah entry balances.
  const tb=env.DB.raw.prepare(`SELECT ROUND(SUM(l.debit),2) d, ROUND(SUM(l.credit),2) c FROM acc_journal_lines l JOIN acc_journals j ON j.id=l.journal_id WHERE j.status='posted' AND j.source_type LIKE 'umrah_%'`).get();
  assert.equal(tb.d,tb.c);
  // Derived: reversing a receipt voids its effect on the next sync.
  const rc=(await call('acc@x.com','GET',`/umrah-ops/payments?target_type=booking&target_id=${b1.id}`)).body.payments[0];
  await call('acc@x.com','POST','/umrah-ops/payments/reverse',{id:rc.id,reason:'bounced'});
  await call('acc@x.com','POST','/umrah-ops/plus/accounting/sync',{});
  const g2=(await call('acc@x.com','GET','/umrah-ops/plus/accounting')).body;
  assert.equal(g2.balances.find(b=>b.key==='TRAVEL_DEPOSITS').balance,0);
  // "Post from" date: earlier Umrah transactions are left out.
  await call('boss@x.com','POST','/umrah-ops/plus/accounting',{enabled:true,since:'2026-06-01'});
  const g3=(await call('acc@x.com','GET','/umrah-ops/plus/accounting')).body;
  assert.equal(g3.balances.find(b=>b.key==='TOUR_REV')?.balance||0,0);
});

test('single currency: the CRM deal currency is used everywhere; changing it in Umrah changes the CRM; books align only while empty', async ()=>{
  const {call,client,env}=umrahTestEnv({umrah_ops_enabled:'Yes', deal_currency:'SAR', umrah_ops_config:JSON.stringify({currency:'QAR',roles:{'ops@x.com':'operations','acc@x.com':'accounts','mgr@x.com':'manager'}})});
  const s=(await call('boss@x.com','GET','/umrah-ops/settings')).body;
  assert.equal(s.config.currency,'SAR'); assert.equal(s.config.currency_source,'crm');
  // Receipts are written and worded in the CRM currency.
  const d=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:'2027-03-01',rate_adult:1000,buses:[{allocated:10}]})).body.departure;
  const bus=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.id}`)).body.buses[0];
  const bk=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:d.id,bus_id:bus.id,passengers:[{full_name:'A'}]})).body.booking;
  const p=(await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:bk.id,amount:1000,method:'Cash'})).body.payment;
  assert.match(p.in_words,/Saudi Riyals/);
  // Customer page shows the same currency.
  const tok=(await call('sales@x.com','POST','/umrah-ops/plus/share',{booking_id:bk.id})).body.token;
  assert.equal((await call('','GET',`/umrah-ops/public/trip?t=${tok}`)).body.agency.currency,'SAR');
  // A manager who isn't the owner / admin can't change the account currency; the owner can, and the CRM follows.
  assert.equal((await call('mgr@x.com','PUT','/umrah-ops/settings',{config:{currency:'AED'}})).status,403);
  const put=await call('boss@x.com','PUT','/umrah-ops/settings',{config:{currency:'aed'}});
  assert.equal(put.status,200,JSON.stringify(put.body)); assert.equal(client.deal_currency,'AED'); assert.equal(put.body.config.currency,'AED');
  // Books created elsewhere in INR: aligned to the CRM currency while nothing is posted, refused after.
  const {accLedgerEnsureSchema}=await import('./accounting-core.js'); await accLedgerEnsureSchema(env);
  env.DB.raw.exec(`INSERT INTO acc_settings (client_id, base_currency, updated_at) VALUES (7,'INR','x')`);
  const g=(await call('boss@x.com','GET','/umrah-ops/plus/accounting')).body;
  assert.deepEqual([g.currency.books,g.currency.umrah,g.currency.books_empty],['INR','AED',true]);
  assert.equal((await call('boss@x.com','POST','/umrah-ops/plus/accounting/currency',{})).body.currency,'AED');
  assert.equal((await call('boss@x.com','GET','/umrah-ops/plus/accounting')).body.currency.books,'AED');
  await call('boss@x.com','POST','/umrah-ops/plus/accounting',{enabled:true});
  assert.equal((await call('boss@x.com','POST','/umrah-ops/plus/accounting/currency',{})).status,409);
});

test('single currency: without a CRM currency the module keeps its own (legacy) value', async ()=>{
  const {call}=umrahTestEnv({umrah_ops_enabled:'Yes'});
  const s=(await call('boss@x.com','GET','/umrah-ops/settings')).body;
  assert.equal(s.config.currency,'QAR'); assert.equal(s.config.currency_source,'umrah');
});

test('trip P&L from the ledger: revenue, costs, profit per trip; deposits and prepaid for upcoming trips; manual journal tagged by trip code', async ()=>{
  const {call,env}=umrahTestEnv({umrah_ops_enabled:'Yes', umrah_finance_enabled:'Yes'});
  const day=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10);
  const mkTrip=async(date)=>{ const d=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:date,rate_adult:800,visa_rate:200,buses:[{allocated:20}]})).body.departure;
    return {d, bus:(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.id}`)).body.buses[0]}; };
  const book=async(t,name,pp)=>(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:t.d.id,bus_id:t.bus.id,main_name:name,passengers:[{full_name:name,passport_no:pp}]})).body.booking;
  const pay=(type,id,amount,paid_on)=>call('acc@x.com','POST','/umrah-ops/payments',{target_type:type,target_id:id,amount,method:'Cash',paid_on});
  assert.equal((await call('acc@x.com','GET','/umrah-ops/plus/trip-pl')).body.link_off,true);
  const A=await mkTrip('2026-01-10'), B=await mkTrip(day(30));
  const a1=await book(A,'One','P1'), a2=await book(A,'Two','P2'), b1=await book(B,'Three','P3');
  await pay('booking',a1.id,600,'2026-01-01'); await pay('booking',a1.id,400,'2026-01-20'); await pay('booking',b1.id,200,day(0)); await pay('booking',a2.id,300,'2026-01-02');
  await call('boss@x.com','POST','/umrah-ops/bookings/action',{id:a2.id,action:'cancel',reason:'x'});
  const rf=(await call('sales@x.com','POST','/umrah-ops/refunds',{target_type:'booking',target_id:a2.id,deduction:100,reason:'x'})).body.refund;
  await call('boss@x.com','POST','/umrah-ops/refunds/action',{id:rf.id,action:'approve'}); await call('acc@x.com','POST','/umrah-ops/refunds/action',{id:rf.id,action:'pay',method:'Cash'});
  const v=(await call('sales@x.com','POST','/umrah-ops/visas',{visa_type:'Saudi Umrah',price:450,applicants:[{full_name:'Visa Only',passport_no:'V1'}]})).body.visas[0];
  const sup=(await call('boss@x.com','POST','/umrah-ops/fin/suppliers',{name:'Hotel Co',type:'hotel'})).body.supplier;
  await call('boss@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:sup.id,kind:'bill',amount:500,category:'hotel',departure_id:A.d.id,date:'2026-01-05'});
  await call('boss@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:sup.id,kind:'bill',amount:300,category:'hotel',departure_id:B.d.id,date:day(0)});
  await call('boss@x.com','POST','/umrah-ops/plus/accounting',{enabled:true});
  // An accountant books a guide tip to trip A in Accounting: manual journal with Branch = trip code.
  const core=await import('./accounting-core.js'); const settings=await core.getSettings(env,7), ctx=await core.loadAccountContext(env,7,settings);
  await core.insertJournal(env,7,settings,ctx,{date:'2026-01-12',memo:'Guide tip',branch:A.d.code,actor:'acc@x.com',lines:[{account_id:ctx.byKey.TOUR_COST,debit:50},{account_id:ctx.byKey.CASH,credit:50}]});
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/trip-pl')).status,403);
  const r=(await call('acc@x.com','GET','/umrah-ops/plus/trip-pl?from=2026-01-01&to=2027-12-31')).body;
  const a=r.trips.find(t=>t.departure_id===A.d.id), b=r.trips.find(t=>t.departure_id===B.d.id);
  const by=list=>Object.fromEntries(list.map(x=>[x.code,x.amount]));
  assert.deepEqual(by(a.revenue),{'4300':800,'4310':200,'4320':100});
  assert.deepEqual(by(a.costs),{'5300':550});
  assert.deepEqual([a.revenue_total,a.cost_total,a.profit,a.margin,a.pax,a.profit_per_pax,a.deposits_held,a.prepaid],[1100,550,550,50,1,550,0,0]);
  assert.deepEqual([b.revenue_total,b.cost_total,b.deposits_held,b.prepaid,b.departed],[0,0,200,300,false]);
  assert.deepEqual(r.other.visa,{revenue:450,costs:0});
  assert.equal(r.totals.profit,550);
  // Drill-down: the journals behind trip A, including the manual one.
  const one=(await call('acc@x.com','GET',`/umrah-ops/plus/trip-pl?departure_id=${A.d.id}`)).body.trips[0];
  assert.ok(one.journals.some(j=>j.memo==='Guide tip'&&j.amount===-50&&j.source==='Manual journal'));
  assert.ok(one.journals.some(j=>j.source==='Umrah trip sale'&&j.amount===1000));
});

test('letterhead design: an uploaded page image per letterhead, with print margins; removed with its letterhead', async ()=>{
  const {call}=umrahTestEnv({umrah_ops_enabled:'Yes'});
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await call('boss@x.com','POST','/umrah-ops/plus/letterheads',{list:[{id:'qswaa',name:'Al Qswaa',mt:55,mb:25,ms:12},{id:'manaseek',name:'Al Manaseek'}]});
  assert.equal((await call('sales@x.com','POST','/umrah-ops/plus/letterheads/page',{id:'qswaa',data:png})).status,403);
  assert.equal((await call('boss@x.com','POST','/umrah-ops/plus/letterheads/page',{id:'qswaa',data:'data:application/pdf;base64,JVBERi0='})).status,400);
  assert.equal((await call('boss@x.com','POST','/umrah-ops/plus/letterheads/page',{id:'qswaa',data:png})).status,200);
  const g=(await call('sales@x.com','GET','/umrah-ops/plus/letterheads')).body;
  assert.deepEqual(g.list.map(x=>[x.id,x.has_page,x.mt,x.mb,x.ms]),[['qswaa',true,55,25,12],['manaseek',false,45,30,15]]);
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/letterheads/page?id=qswaa')).body.data,png);
  // Removing the letterhead removes its design.
  await call('boss@x.com','POST','/umrah-ops/plus/letterheads',{list:[{id:'manaseek',name:'Al Manaseek'}]});
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/letterheads/page?id=qswaa')).body.data,'');
});

test('travellers: bookings and visas create / reuse Travellers profiles and keep passport, QID and visa there', async ()=>{
  const {call,env}=umrahTestEnv({umrah_ops_enabled:'Yes'});
  const d=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:'2027-02-01',rate_adult:800,visa_rate:200,buses:[{allocated:20}]})).body.departure;
  const bus=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.id}`)).body.buses[0];
  const bk=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:d.id,bus_id:bus.id,main_name:'Jafar Sathik',main_phone:'+974 5550 1111',passengers:[
    {full_name:'JAFAR SATHIK METHAN',passport_no:'c2443432',passport_expiry:'2031-05-01',nationality:'INDIA',gender:'male',dob:'1980-02-02',qid:'28035600001',qid_expiry:'2027-09-01',relationship:'main'},
    {full_name:'NISVAN FATHIMA',passport_no:'R8951528',passport_expiry:'2030-01-01',relationship:'spouse'},
    {full_name:'NO PASSPORT CHILD',pax_type:'child'}]})).body.booking;
  const profs=env.DB.raw.prepare(`SELECT * FROM pp_profiles WHERE client_id=7 ORDER BY id`).all();
  assert.deepEqual(profs.map(p=>p.name),['JAFAR SATHIK METHAN','NISVAN FATHIMA']);   // no passport, no mobile → no profile
  assert.equal(profs[0].date_of_birth,'1980-02-02'); assert.equal(profs[0].phone_key,'455501111'); assert.match(profs[0].family_group,/UB-000001/);
  assert.equal(JSON.parse(profs[0].data_json).relation,'self');
  const docs=env.DB.raw.prepare(`SELECT type, number, expiry_date, profile_id FROM pp_documents WHERE client_id=7 ORDER BY id`).all();
  assert.deepEqual(docs.map(x=>[x.type,x.number,x.expiry_date]),[['passport','C2443432','2031-05-01'],['residence','28035600001','2027-09-01'],['passport','R8951528','2030-01-01']]);
  // The booking keeps the link.
  const ps=(await call('sales@x.com','GET',`/umrah-ops/booking?id=${bk.id}`)).body.passengers;
  assert.equal(ps[0].pp_profile_id,profs[0].id);
  // A later visa application with the same passport reuses the profile; once received, the visa is a document.
  const v=(await call('sales@x.com','POST','/umrah-ops/visas',{visa_type:'Saudi multiple entry',price:550,applicants:[{full_name:'Jafar S Methan',passport_no:'C2443432'}]})).body.visas[0];
  assert.equal(env.DB.raw.prepare(`SELECT COUNT(*) n FROM pp_profiles WHERE client_id=7`).get().n,2);
  await call('ops@x.com','POST','/umrah-ops/visas/status',{id:v.id,status:'received',visa_number:'6178780658',valid_until:'2027-12-01'});
  const visaDoc=env.DB.raw.prepare(`SELECT * FROM pp_documents WHERE client_id=7 AND type='visa'`).get();
  assert.equal(visaDoc.profile_id,profs[0].id); assert.equal(visaDoc.number,'6178780658'); assert.equal(JSON.parse(visaDoc.data_json).visa_country,'Saudi Arabia');
  // Filled fields aren't overwritten by a later, different spelling.
  assert.equal(env.DB.raw.prepare(`SELECT name FROM pp_profiles WHERE id=?`).get(profs[0].id).name,'JAFAR SATHIK METHAN');
  // History for the Travellers profile.
  const h=(await call('sales@x.com','GET',`/umrah-ops/plus/traveller?profile_id=${profs[0].id}`)).body;
  assert.deepEqual(h.bookings.map(b=>b.ref),[bk.ref]);
  // The standalone visa and the one the booking made for him (visa required on the trip).
  assert.deepEqual(h.visas.map(x=>x.ref).sort(),[v.ref,'UV-000001'].sort());
  // Scans only by this account's key format.
  assert.equal((await call('sales@x.com','GET','/umrah-ops/plus/scan?key=scans/8/aaaaaaaaaaaaaaaaaaaaaaaa.jpg')).status,404);
});
