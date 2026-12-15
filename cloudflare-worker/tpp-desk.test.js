// 🧭 Departure desk — pure rules (tpp-desk.js) and the Packages Pro routes that use them, on SQLite:
// Trip ID per departure, departure price, passengers, payment ledger, receipts / invoices, the
// balance reminder after the advance, and the Excel sheets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {tdTripCode,tdDeparturePrice,tdCleanPassenger,tdCleanPassengers,tdPaymentKind,tdBookingMoney,tdDepartureTotals,tdBalanceReminderDue,
  tdReceiptHtml,tdInvoiceHtml,tdReceiptText,tdExportSheet,TD_DEFAULT_REFUND_POLICY} from './tpp-desk.js';
import {handlePackagesPro,tppRunDaily} from './packages-pro-routes.js';
import {tppSettingsPatch} from './packages-pro.js';
import {sqliteD1} from './umrah-test-env.js';

test('ids and departure price', ()=>{
  assert.equal(tdTripCode(7),'TRIP-0007');
  assert.equal(tdDeparturePrice({},{adults:2}),null);
  const p=tdDeparturePrice({price_adult:1000,price_child:600,price_infant:100},{adults:2,children:1,infants:1});
  assert.equal(p.total,2700); assert.equal(p.lines.length,3);
  assert.equal(tdDeparturePrice({price_adult:1000,price_child:''},{adults:1,children:1}).total,2000, 'child falls back to adult');
});

test('passengers: required name, age, gender, dates', ()=>{
  assert.match(tdCleanPassenger({}).error,/name/);
  assert.match(tdCleanPassenger({name:'A',age:'abc'}).error,/Age/);
  assert.match(tdCleanPassenger({name:'A',travel_from:'2027-01-10',travel_to:'2027-01-01'}).error,/before/);
  const p=tdCleanPassenger({name:' Asha ',phone:'+91 98 7654 3210',age:'34',gender:'F',boarding_point:'Kochi',room_sharing:'twin'}).passenger;
  assert.deepEqual([p.name,p.phone,p.age,p.gender,p.boarding_point,p.room_sharing],['Asha','+919876543210',34,'female','Kochi','twin']);
  const list=tdCleanPassengers([{name:'A'},{name:'',age:''},{name:'B'}]);
  assert.equal(list.passengers.length,2,'blank rows are skipped');
  assert.match(tdCleanPassengers([{name:'A'},{age:'5'}]).error,/Passenger 2/);
});

test('payments: advance → instalment → final, money from the ledger', ()=>{
  assert.equal(tdPaymentKind(0,300,1000),'advance');
  assert.equal(tdPaymentKind(0,1000,1000),'full');
  assert.equal(tdPaymentKind(300,300,1000),'instalment');
  assert.equal(tdPaymentKind(600,400,1000),'final');
  const pays=[{amount:300,kind:'advance',paid_on:'2026-12-01'},{amount:200,kind:'instalment',paid_on:'2026-12-10'},{amount:999,kind:'instalment',status:'void',paid_on:'2026-12-11'}];
  const inst=[{seq:0,label:'Deposit',due_on:'2026-12-01',amount:300,paid_amount:300},{seq:1,label:'Instalment 1',due_on:'2027-01-01',amount:350,paid_amount:200},{seq:2,label:'Instalment 2',due_on:'2027-02-01',amount:350,paid_amount:0}];
  const m=tdBookingMoney({total:1000,collected:500},pays,inst,'2026-12-15');
  assert.deepEqual([m.paid,m.advance,m.balance,m.state,m.last_paid_on],[500,300,500,'partial','2026-12-10']);
  assert.deepEqual(m.next,{label:'Instalment 1',amount:150,due_on:'2027-01-01',overdue:false});
  const noPlan=tdBookingMoney({total:1000,collected:300,balance_due:'2027-01-20'},[pays[0]],[],'2026-12-15');
  assert.deepEqual(noPlan.next,{label:'Balance',amount:700,due_on:'2027-01-20',overdue:false});
  assert.equal(tdBookingMoney({total:100,collected:100},[],[]).state,'paid','older bookings paid through collected only');
  const t=tdDepartureTotals([{id:1,pax:2,status:'confirmed',money:m},{id:2,pax:1,status:'cancelled',money:m},{id:3,pax:3,status:'confirmed',money:tdBookingMoney({total:900,collected:900},[{amount:900,kind:'full'}])}]);
  assert.deepEqual(t,{bookings:2,pax:5,package_value:1900,advance_collected:1200,total_paid:1400,pending:500,fully_paid:1});
});

test('balance reminder after the advance: every N days, not with a plan, not when paid', ()=>{
  const m={paid:300,balance:700,last_paid_on:'2026-12-01'};
  assert.equal(tdBalanceReminderDue(m,{today:'2026-12-05',everyDays:7}),0);
  assert.equal(tdBalanceReminderDue(m,{today:'2026-12-08',everyDays:7}),1);
  assert.equal(tdBalanceReminderDue(m,{today:'2026-12-16',everyDays:7}),2);
  assert.equal(tdBalanceReminderDue(m,{today:'2026-12-08',everyDays:7,hasPlan:true}),0);
  assert.equal(tdBalanceReminderDue({...m,balance:0},{today:'2026-12-08',everyDays:7}),0);
  assert.equal(tdBalanceReminderDue(m,{today:'2026-12-08',everyDays:7,departDate:'2026-12-07'}),0,'not after departure');
});

test('receipt shows refund policy and next instalment; invoice shows totals', ()=>{
  const booking={ref:'PK-00001',name:'Asha',phone:'919876543210',package_name:'Bali Escape',depart_date:'2027-01-10',pax:2,total:1000,collected:300};
  const money=tdBookingMoney(booking,[{amount:300,kind:'advance',paid_on:'2026-12-01'}],[{seq:1,label:'Instalment 1',due_on:'2027-01-01',amount:700,paid_amount:0}],'2026-12-02');
  const payment={receipt_no:'RC-00001',amount:300,kind:'advance',method:'UPI',paid_on:'2026-12-01'};
  const ctx={agency:'Sky <Travels>',currency:'INR',trip_code:'TRIP-0001',booking,money,payment,paid_before:0,refund_policy:''};
  const r=tdReceiptHtml(ctx);
  assert.match(r,/RC-00001/); assert.match(r,/TRIP-0001/); assert.match(r,/Sky &lt;Travels&gt;/);
  assert.match(r,/Next instalment: <b>INR 700\.00<\/b> due on <b>2027-01-01/);
  assert.ok(r.includes(TD_DEFAULT_REFUND_POLICY.slice(0,40)),'default refund policy');
  assert.match(tdReceiptHtml({...ctx,refund_policy:'No refunds after ticketing.'}),/No refunds after ticketing/);
  assert.match(tdReceiptText(ctx,'https://x/doc/1'),/Balance INR 700[\s\S]*Next instalment: INR 700 by 2027-01-01[\s\S]*https:\/\/x\/doc\/1/);
  const inv=tdInvoiceHtml({...ctx,invoice_no:'INV-00001',invoice_date:'2026-12-02',payments:[{...payment,status:'ok'}],passengers:[{name:'Asha',age:34,gender:'female',room_sharing:'twin'}]});
  assert.match(inv,/INV-00001/); assert.match(inv,/Balance due<\/td><td class="n">INR 700\.00/); assert.match(inv,/Asha/);
});

test('excel sheets: passenger list and passenger-wise payments', ()=>{
  const departure={trip_code:'TRIP-0003',package_name:'Bali',depart_date:'2027-01-10',return_date:'2027-01-15',boarding_point:'Kochi'};
  const bookings=[{id:1,ref:'PK-00001',name:'Asha',phone:'91',pax:2,total:1000,collected:400,status:'confirmed'},{id:2,ref:'PK-00002',name:'Ben',phone:'92',pax:1,total:500,collected:0,status:'confirmed'},{id:3,ref:'PK-00003',name:'X',pax:1,total:9,status:'cancelled'}];
  const passengers=[{booking_id:1,name:'Asha',age:34,gender:'female',status:'active'},{booking_id:1,name:'Ravi',age:36,gender:'male',room_sharing:'twin',status:'active'}];
  const payments=[{booking_id:1,amount:400,kind:'advance',paid_on:'2026-12-01',method:'Cash'}];
  const ps=tdExportSheet('passengers',{departure,bookings,passengers,payments});
  assert.equal(ps.rows.length,3,'Ben has no named passengers → shown by lead name; cancelled left out');
  assert.equal(ps.rows[0].trip,'TRIP-0003'); assert.equal(ps.rows[2].name,'Ben'); assert.equal(ps.rows[2].boarding,'Kochi'); assert.equal(ps.rows[1].from,'2027-01-10');
  const pay=tdExportSheet('payments',{departure,bookings,passengers,payments});
  assert.equal(pay.rows[0].share,500); assert.equal(pay.rows[0].paid_share,200); assert.equal(pay.rows[0].advance,400);
  assert.match(pay.rows[0].history,/2026-12-01 · 400 · Cash/);
  assert.equal(pay.rows[2].balance,500);
});

/* ── routes ── */
const PKGS=[{Id:12, name:'Bali Escape', destination:'Bali', nights:5, sell_price:55000, currency:'INR'}];
function env(){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', team_emails:'boss@x.com,sales@x.com', client_name:'Sky Travels'};
  Object.assign(client,tppSettingsPatch({enabled:true},client).fields);
  const sent=[];
  const e={DB:sqliteD1()};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClientById:async()=>client, ensureClientColumns:async()=>{}, patchClientFields:async(_e,_id,f)=>Object.assign(client,f),
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    readTa:async(_e,_c,_id,kind)=>({packages:PKGS}[kind]||[]),
    waSend:async(_e,_c,_id,body)=>{ sent.push(body); return 'wamid.'+sent.length; },
  };
  const call=async(who,method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'}};
    if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handlePackagesPro(new Request('https://w.test'+path,init),e,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  const page=async path=>{ const res=await handlePackagesPro(new Request('https://w.test'+path),e,deps); return {status:res.status, text:await res.text()}; };
  return {client,env:e,deps,call,page,sent};
}

test('departure → Trip ID, own price, booking with passengers and advance, ledger, receipt, invoice, exports', async()=>{
  const t=env(), B='boss@x.com', S='sales@x.com';
  const d1=(await t.call(B,'POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:'2099-03-01',return_date:'2099-03-06',seats_total:4,price_adult:40000,price_child:30000,boarding_point:'Kochi'})).body.allotment;
  const d2=(await t.call(B,'POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:'2099-04-01',seats_total:10})).body.allotment;
  assert.equal(d1.trip_code,'TRIP-0001'); assert.equal(d2.trip_code,'TRIP-0002');
  assert.equal(d1.price_adult,40000);
  // Edit keeps the Trip ID.
  const ed=(await t.call(B,'PATCH','/packages-pro/allotments',{id:d1.id,seats_total:5})).body.allotment;
  assert.equal(ed.trip_code,'TRIP-0001'); assert.equal(ed.seats_total,5);

  const bk=await t.call(S,'POST','/packages-pro/bookings',{allotment_id:d1.id,name:'Asha',phone:'+919876543210',adults:1,children:1,wa_consent:true,instalments:false,
    passengers:[{name:'Asha',age:34,gender:'female',room_sharing:'twin'},{name:'Kid',age:8,gender:'male'}],advance:20000,advance_method:'UPI'});
  assert.equal(bk.status,200,JSON.stringify(bk.body));
  const b=bk.body.booking;
  assert.equal(b.ref,'PK-00001'); assert.equal(b.total,70000,'priced from the departure'); assert.equal(b.collected,20000);
  assert.equal(bk.body.payment.receipt_no,'RC-00001'); assert.equal(bk.body.payment.kind,'advance');
  assert.ok(t.sent.some(m=>/Payment received — RC-00001/.test(m.text?.body||'')),'receipt sent on WhatsApp');
  assert.ok(t.sent.some(m=>/https:\/\/w\.test\/packages-pro\/doc\/[a-f0-9]{32}/.test(m.text?.body||'')),'with its link');

  // Too many passengers for the seats.
  assert.match((await t.call(S,'POST','/packages-pro/bookings',{allotment_id:d1.id,name:'Z',adults:1,passengers:[{name:'a'},{name:'b'}]})).body.error,/2 passengers/);

  // Passengers: add (takes a seat), edit, remove (gives it back).
  const add=await t.call(S,'POST','/packages-pro/passengers',{booking_id:b.id,name:'Ravi',age:36,gender:'male',boarding_point:'Kochi'});
  assert.equal(add.body.seat_added,true);
  const ravi=add.body.passenger;
  assert.equal((await t.call(S,'PATCH','/packages-pro/passengers',{id:ravi.id,room_sharing:'twin',age:37})).body.passenger.age,37);
  let det=(await t.call(S,'GET',`/packages-pro/departure?id=${d1.id}`)).body;
  assert.equal(det.departure.trip_code,'TRIP-0001');
  assert.equal(det.passengers.length,3); assert.equal(det.bookings[0].pax,3); assert.equal(det.departure.seats_left,2);
  assert.equal(det.bookings[0].cost,undefined,'staff never see costs');
  const rm=await t.call(S,'DELETE','/packages-pro/passengers',{id:ravi.id});
  assert.equal(rm.body.seat_released,true);

  // More payments: an instalment, a wrong one that is voided (owner only), then the final.
  const p2=await t.call(S,'POST','/packages-pro/payments',{booking_id:b.id,amount:30000,method:'Bank transfer',paid_on:'2026-12-10'});
  assert.equal(p2.body.payment.kind,'instalment'); assert.match(p2.body.receipt_url,/\/packages-pro\/doc\//);
  assert.match((await t.call(S,'POST','/packages-pro/payments',{booking_id:b.id,amount:999999})).body.error,/more than/);
  const wrong=await t.call(S,'POST','/packages-pro/payments',{booking_id:b.id,amount:5000});
  assert.equal((await t.call(S,'DELETE','/packages-pro/payments',{id:wrong.body.payment.id})).status,403);
  const v=await t.call(B,'DELETE','/packages-pro/payments',{id:wrong.body.payment.id,reason:'typo'});
  assert.equal(v.body.booking.collected,50000);
  det=(await t.call(B,'GET',`/packages-pro/departure?id=${d1.id}`)).body;
  assert.deepEqual([det.totals.package_value,det.totals.advance_collected,det.totals.total_paid,det.totals.pending],[70000,20000,50000,20000]);
  assert.equal(det.payments.filter(p=>p.status==='void').length,1);
  const fin=await t.call(S,'POST','/packages-pro/payments',{booking_id:b.id,amount:20000,method:'Cash'});
  assert.equal(fin.body.payment.kind,'final'); assert.equal(fin.body.booking.collected,70000);

  // Receipt page (public): refund policy + next instalment; invoice gets its number once.
  const receipt=await t.page(new URL(p2.body.receipt_url).pathname);
  assert.equal(receipt.status,200); assert.match(receipt.text,/RC-00002/); assert.match(receipt.text,/Refund policy/); assert.match(receipt.text,/TRIP-0001/);
  const inv=await t.call(S,'POST','/packages-pro/invoice',{booking_id:b.id});
  assert.equal(inv.body.invoice_no,'INV-00001');
  assert.equal((await t.call(S,'POST','/packages-pro/invoice',{booking_id:b.id,send:true})).body.invoice_no,'INV-00001');
  assert.ok(t.sent.some(m=>/Invoice INV-00001/.test(m.text?.body||'')));
  const ip=await t.page(new URL(inv.body.invoice_url).pathname);
  assert.match(ip.text,/INV-00001/); assert.match(ip.text,/Fully paid/);
  assert.equal((await t.page('/packages-pro/doc/'+'0'.repeat(32))).status,404);
  assert.equal((await t.page('/packages-pro/doc/bad')).status,404);

  // Exports.
  const xs=(await t.call(S,'GET',`/packages-pro/departure/export?id=${d1.id}&kind=passengers`)).body;
  assert.equal(xs.rows.length,2); assert.equal(xs.rows[0].trip,'TRIP-0001'); assert.equal(xs.rows[0].ref,'PK-00001');
  const xp=(await t.call(S,'GET',`/packages-pro/departure/export?id=${d1.id}&kind=payments`)).body;
  assert.equal(xp.rows[0].paid,70000); assert.equal(xp.rows[0].balance,0);
});

test('legacy /bookings/pay goes on the ledger; balance reminder after the advance', async()=>{
  const t=env(), B='boss@x.com';
  const d=(await t.call(B,'POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:'2099-03-01',seats_total:4})).body.allotment;
  const b=(await t.call(B,'POST','/packages-pro/bookings',{allotment_id:d.id,name:'Ben',phone:'+971501234567',adults:1,wa_consent:true,instalments:false})).body.booking;
  const r=await t.call(B,'POST','/packages-pro/bookings/pay',{id:b.id,amount:10000,paid_on:'2026-12-01'});
  assert.equal(r.body.payment.kind,'advance');
  const before=t.sent.length;
  const out=await tppRunDaily(t.env,t.client,7,t.deps,'2026-12-09');
  assert.equal(out.balance_reminders,1);
  assert.match(t.sent[t.sent.length-1].text.body,/balance of \*INR 45,000\*/);
  const again=await tppRunDaily(t.env,t.client,7,t.deps,'2026-12-10');
  assert.equal(again.balance_reminders,0,'once per period');
  assert.equal(t.sent.length,before+1);
});
