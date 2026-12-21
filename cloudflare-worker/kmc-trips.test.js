// 🏔️ KMC Trip Accounts: routes on real SQL (node:sqlite) — the acceptance checklist of KMC's
// "CRM Vendor – Implementation Requirements" (section 10).
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc, kmcPaxSummary, kmcSummaries, kmcReceiptFigures, kmcSettings, kmcRoleFor, kmcRef} from './kmc-trips.js';

const today=new Date().toISOString().slice(0,10);
function env0(){
  const client={Id:9, authentik_email:'boss@kmc.org', team_emails:'acc@kmc.org,coord@kmc.org,other@kmc.org',
    team_permissions:JSON.stringify({'gm@kmc.org':{role:'general_manager'}})};
  const env={DB:sqliteD1()};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'9', email:t}:null; },
    getClient:async()=>client,
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
  };
  const call=async(who,method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'}}; if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handleKmc(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {client,env,call};
}
async function seed(t){
  await t.call('boss@kmc.org','POST','/kmc/settings',{settings:{roles:{'acc@kmc.org':'accounts'}}});
  const trip=(await t.call('boss@kmc.org','POST','/kmc/trips',{name:'Hampta Pass Trek'})).body.id;
  const d1=(await t.call('boss@kmc.org','POST','/kmc/departures',{trip_id:trip, code:'hmp-may-01', depart_date:'2027-05-10', return_date:'2027-05-16', coordinator:'coord@kmc.org', status:'Open for booking'})).body.id;
  const d2=(await t.call('boss@kmc.org','POST','/kmc/departures',{trip_id:trip, code:'HMP-JUN-01', depart_date:'2027-06-07', coordinator:'other@kmc.org'})).body.id;
  const pax=async(dep,name,cost)=>(await t.call('acc@kmc.org','POST','/kmc/passengers',{departure_id:dep, name, phone:'98470 00000', plan:'Standard', package_cost:cost})).body;
  return {trip,d1,d2,a:await pax(d1,'Anu',20000),b:await pax(d1,'Biju',20000),c:await pax(d2,'Chitra',18000)};
}
const pay=(t,who,pid,ins,amount,extra={})=>t.call(who,'POST','/kmc/payments',{passenger_id:pid, instalment:ins, amount, paid_on:today, method:'UPI', reference:'UTR'+Math.random().toString(36).slice(2,10), verify:true, ...extra});

test('status rules: Not Paid / Part Paid / Paid, balance never negative', ()=>{
  const p={id:1, package_cost:1000};
  assert.equal(kmcPaxSummary(p,[]).payment_status,'Not Paid');
  const s=kmcPaxSummary(p,[{passenger_id:1,status:'verified',amount:400,instalment:'advance'},{passenger_id:1,status:'pending',amount:600,instalment:'i1'},{passenger_id:1,status:'reversed',amount:900,instalment:'i2'}]);
  assert.equal(s.payment_status,'Part Paid'); assert.equal(s.total_paid,400); assert.equal(s.balance,600); assert.equal(s.pending,600); assert.equal(s.by_instalment.advance,400);
  const o=kmcPaxSummary(p,[{passenger_id:1,status:'verified',amount:1200,instalment:'advance'}]);
  assert.equal(o.payment_status,'Paid'); assert.equal(o.balance,0); assert.equal(o.overpaid,200);
});

test('one trip, two batches, passengers per batch, batch-wise totals', async()=>{
  const t=env0(); const s=await seed(t);
  assert.match(s.a.booking_no,/^KMC-B-0000\d$/);
  await pay(t,'acc@kmc.org',s.a.id,'advance',5000);
  await pay(t,'acc@kmc.org',s.c.id,'advance',3000);
  await t.call('acc@kmc.org','POST','/kmc/expenses',{departure_id:s.d1, spent_on:today, category:'Transport', amount:4000, vendor:'Tempo traveller'});
  await t.call('acc@kmc.org','POST','/kmc/expenses',{departure_id:s.d2, spent_on:today, category:'Food', amount:1000});
  const d=(await t.call('boss@kmc.org','GET','/kmc/data')).body;
  assert.equal(d.departures.length,2); assert.equal(d.departures[0].code,'HMP-MAY-01');
  const b1=d.totals.departures[s.d1], b2=d.totals.departures[s.d2];
  assert.deepEqual([b1.passengers,b1.revenue,b1.received,b1.balance,b1.expenses,b1.net],[2,40000,5000,35000,4000,1000]);
  assert.deepEqual([b2.passengers,b2.revenue,b2.received,b2.balance,b2.expenses,b2.net],[1,18000,3000,15000,1000,2000]);
  const o=d.totals.overall;
  assert.deepEqual([o.passengers,o.revenue,o.received,o.balance,o.expenses,o.net],[3,58000,8000,50000,5000,3000]);
});

test('all instalments: totals, status and history kept; later payment never overwrites', async()=>{
  const t=env0(); const s=await seed(t);
  for(const [k,a] of [['advance',4000],['i1',4000],['i2',4000],['i3',4000]]) assert.equal((await pay(t,'acc@kmc.org',s.a.id,k,a)).status,200);
  let p=(await t.call('acc@kmc.org','GET','/kmc/data')).body.passengers.find(x=>x.id===s.a.id);
  assert.equal(p.money.payment_status,'Part Paid'); assert.equal(p.money.balance,4000);
  await pay(t,'acc@kmc.org',s.a.id,'final',4000);
  const d=(await t.call('acc@kmc.org','GET','/kmc/data')).body;
  p=d.passengers.find(x=>x.id===s.a.id);
  assert.equal(p.money.payment_status,'Paid'); assert.equal(p.money.balance,0); assert.equal(p.money.total_paid,20000);
  assert.deepEqual(p.money.by_instalment,{advance:4000,i1:4000,i2:4000,i3:4000,final:4000});
  const mine=d.payments.filter(x=>x.passenger_id===s.a.id);
  assert.equal(mine.length,5); assert.equal(new Set(mine.map(x=>x.receipt_no)).size,5);
});

test('only verified payments count; verify issues the receipt number', async()=>{
  const t=env0(); const s=await seed(t);
  const r=await pay(t,'acc@kmc.org',s.a.id,'advance',5000,{verify:false});
  assert.equal(r.body.status,'pending'); assert.equal(r.body.receipt_no,null);
  let p=(await t.call('acc@kmc.org','GET','/kmc/data')).body.passengers.find(x=>x.id===s.a.id);
  assert.equal(p.money.total_paid,0); assert.equal(p.money.pending,5000); assert.equal(p.money.payment_status,'Not Paid');
  assert.equal((await t.call('acc@kmc.org','GET','/kmc/receipt?id='+r.body.id)).status,400);
  const v=await t.call('acc@kmc.org','POST','/kmc/payments/verify',{id:r.body.id});
  assert.match(v.body.receipt_no,/^KMC-R-00001$/);
  p=(await t.call('acc@kmc.org','GET','/kmc/data')).body.passengers.find(x=>x.id===s.a.id);
  assert.equal(p.money.total_paid,5000);
});

test('receipt: this payment, cumulative paid, package cost and balance', async()=>{
  const t=env0(); const s=await seed(t);
  const r1=(await pay(t,'acc@kmc.org',s.b.id,'advance',5000)).body;
  const r2=(await pay(t,'acc@kmc.org',s.b.id,'i1',7000)).body;
  const rc=(await t.call('acc@kmc.org','GET','/kmc/receipt?id='+r2.id)).body.receipt;
  assert.equal(rc.amount,7000); assert.equal(rc.cumulative,12000); assert.equal(rc.package_cost,20000); assert.equal(rc.balance,8000);
  assert.equal(rc.instalment_label,'1st Instalment'); assert.equal(rc.trip.name,'Hampta Pass Trek'); assert.equal(rc.departure.code,'HMP-MAY-01'); assert.equal(rc.passenger.name,'Biju');
  const first=(await t.call('acc@kmc.org','GET','/kmc/receipt?id='+r1.id)).body.receipt;
  assert.equal(first.cumulative,5000); assert.equal(first.balance,15000);
});

test('duplicates: same reference refused; same amount/date/instalment needs confirmation; overpay needs confirmation', async()=>{
  const t=env0(); const s=await seed(t);
  assert.equal((await pay(t,'acc@kmc.org',s.a.id,'advance',5000,{reference:'UTR 4455-66'})).status,200);
  const d=await pay(t,'acc@kmc.org',s.b.id,'advance',5000,{reference:'utr445566'});
  assert.equal(d.status,409); assert.equal(d.body.code,'duplicate_reference');
  const cash={method:'Cash', reference:''};
  assert.equal((await pay(t,'acc@kmc.org',s.b.id,'advance',2000,cash)).status,200);
  const again=await pay(t,'acc@kmc.org',s.b.id,'advance',2000,cash);
  assert.equal(again.body.code,'possible_duplicate');
  assert.equal((await pay(t,'acc@kmc.org',s.b.id,'advance',2000,{...cash,confirm_duplicate:true})).status,200);
  const over=await pay(t,'acc@kmc.org',s.b.id,'final',99999);
  assert.equal(over.body.code,'overpay');
  assert.equal((await pay(t,'acc@kmc.org',s.b.id,'final',16000,{confirm_overpay:true})).status,200);
  assert.equal((await pay(t,'acc@kmc.org',s.b.id,'final',100,{method:'UPI',reference:''})).status,400);   // non-cash needs a reference
  assert.equal((await pay(t,'acc@kmc.org',s.b.id,'final',-5)).status,400);
});

test('reversal keeps history and audit; reversed reference can be re-entered', async()=>{
  const t=env0(); const s=await seed(t);
  const r=(await pay(t,'acc@kmc.org',s.a.id,'advance',5000,{reference:'UTR1'})).body;
  assert.equal((await t.call('acc@kmc.org','POST','/kmc/payments/reverse',{id:r.id, reason:'wrong passenger'})).status,403);   // accounts can't correct
  assert.equal((await t.call('boss@kmc.org','POST','/kmc/payments/reverse',{id:r.id})).status,400);                            // reason needed
  assert.equal((await t.call('boss@kmc.org','POST','/kmc/payments/reverse',{id:r.id, reason:'wrong passenger'})).status,200);
  const d=(await t.call('boss@kmc.org','GET','/kmc/data')).body;
  const x=d.payments.find(p=>p.id===r.id);
  assert.equal(x.status,'reversed'); assert.equal(x.reverse_reason,'wrong passenger'); assert.equal(x.receipt_no,'KMC-R-00001');
  assert.equal(d.passengers.find(p=>p.id===s.a.id).money.total_paid,0);
  assert.equal((await t.call('acc@kmc.org','GET','/kmc/receipt?id='+r.id)).status,400);
  assert.equal((await pay(t,'acc@kmc.org',s.b.id,'advance',5000,{reference:'UTR1'})).status,200);
  const a=(await t.call('boss@kmc.org','GET','/kmc/audit?entity=payment&id='+r.id)).body.audit;
  assert.deepEqual(a.map(x=>x.action),['reverse','record_verify']); assert.equal(a[0].by,'boss@kmc.org');
});

test('expenses per batch; reversed ones drop out; duplicate bill asks first', async()=>{
  const t=env0(); const s=await seed(t);
  const e=(await t.call('acc@kmc.org','POST','/kmc/expenses',{departure_id:s.d1, spent_on:today, category:'Permits & Fees', amount:2500, bill_no:'B-9'})).body;
  assert.equal((await t.call('acc@kmc.org','POST','/kmc/expenses',{departure_id:s.d1, spent_on:today, amount:2500, bill_no:'B-9'})).body.code,'possible_duplicate');
  assert.equal((await t.call('acc@kmc.org','POST','/kmc/expenses',{departure_id:s.d1, spent_on:today, amount:0})).status,400);
  let d=(await t.call('boss@kmc.org','GET','/kmc/data')).body; assert.equal(d.totals.departures[s.d1].expenses,2500);
  await t.call('boss@kmc.org','POST','/kmc/expenses/reverse',{id:e.id, reason:'entered twice'});
  d=(await t.call('boss@kmc.org','GET','/kmc/data')).body; assert.equal(d.totals.departures[s.d1].expenses,0); assert.equal(d.expenses.length,1);
});

test('permissions: admin / accounts / coordinator', async()=>{
  const t=env0(); const s=await seed(t);
  assert.equal((await t.call('gm@kmc.org','GET','/kmc/me')).body.role,'admin');
  assert.equal((await t.call('acc@kmc.org','GET','/kmc/me')).body.role,'accounts');
  assert.equal((await t.call('coord@kmc.org','GET','/kmc/me')).body.role,'coordinator');
  assert.equal((await t.call('acc@kmc.org','POST','/kmc/trips',{name:'X'})).status,403);
  assert.equal((await t.call('acc@kmc.org','POST','/kmc/settings',{settings:{}})).status,403);
  assert.equal((await t.call('coord@kmc.org','POST','/kmc/passengers',{departure_id:s.d1,name:'Z',package_cost:1})).status,403);
  assert.equal((await pay(t,'coord@kmc.org',s.a.id,'advance',100)).status,403);
  await pay(t,'acc@kmc.org',s.a.id,'advance',5000);
  const c=(await t.call('coord@kmc.org','GET','/kmc/data')).body;
  assert.deepEqual(c.departures.map(d=>d.code),['HMP-MAY-01']);                          // only the batch they coordinate
  assert.equal(c.passengers.length,2); assert.equal(c.payments.length,0); assert.equal(c.expenses.length,0);
  assert.equal(c.passengers[0].package_cost,undefined); assert.equal(c.passengers.find(p=>p.id===s.a.id).money.payment_status,'Part Paid');
  assert.equal(c.totals.overall,null); assert.equal(c.settings.roles,undefined);
  assert.equal((await t.call('acc@kmc.org','GET','/kmc/export')).status,403);
  assert.equal((await t.call('coord@kmc.org','GET','/kmc/audit')).status,403);
});

test('validation, unique batch code, cancellation, instalment labels, export', async()=>{
  const t=env0(); const s=await seed(t);
  assert.equal((await t.call('boss@kmc.org','POST','/kmc/departures',{trip_id:s.trip, code:'HMP-MAY-01', depart_date:'2027-07-01'})).status,409);
  assert.equal((await t.call('boss@kmc.org','POST','/kmc/departures',{trip_id:s.trip, code:'X', depart_date:'2027-07-01', return_date:'2027-06-01'})).status,400);
  assert.equal((await t.call('acc@kmc.org','POST','/kmc/passengers',{departure_id:s.d1, name:'N', package_cost:'abc'})).status,400);
  assert.equal((await t.call('acc@kmc.org','POST','/kmc/passengers',{departure_id:s.d1, name:'N', package_cost:-1})).status,400);
  await pay(t,'acc@kmc.org',s.c.id,'advance',1000);
  // Rename is fine; removing an instalment with payments is not.
  const ins=kmcSettings('{}').instalments.map(i=>i.key==='advance'?{...i,label:'Booking amount'}:i);
  assert.equal((await t.call('boss@kmc.org','POST','/kmc/settings',{settings:{instalments:ins}})).body.settings.instalments[0].label,'Booking amount');
  assert.equal((await t.call('boss@kmc.org','POST','/kmc/settings',{settings:{instalments:ins.slice(1)}})).status,400);
  assert.equal((await t.call('boss@kmc.org','POST','/kmc/passengers/cancel',{id:s.c.id, reason:'medical'})).status,200);
  let d=(await t.call('boss@kmc.org','GET','/kmc/data')).body;
  assert.equal(d.totals.departures[s.d2].passengers,0); assert.equal(d.passengers.find(p=>p.id===s.c.id).status,'cancelled');
  assert.equal((await pay(t,'acc@kmc.org',s.c.id,'i1',100)).status,400);
  const x=(await t.call('boss@kmc.org','GET','/kmc/export')).body;
  assert.equal(x.passengers.length,3); assert.ok(x.audit.length>5); assert.equal(x.trips[0].name,'Hampta Pass Trek');
});

test('helpers', ()=>{
  assert.equal(kmcRef(' utr-12 34 '),'UTR1234');
  assert.equal(kmcRoleFor({authentik_email:'A@x.com'},'a@x.com',{roles:{}}),'admin');
  assert.equal(kmcRoleFor({},'z@x.com',{roles:{'z@x.com':'accounts'}}),'accounts');
  const s=kmcSettings({tax_rate:150, logo_url:'http://x', instalments:[{key:'Adv ance',label:'Adv'},{key:'advance',label:'dup'}]});
  assert.equal(s.tax_rate,100); assert.equal(s.logo_url,''); assert.deepEqual(s.instalments,[{key:'advance',label:'Adv'}]);
  const sum=kmcSummaries({departures:[{id:1}], passengers:[{id:1,departure_id:1,package_cost:100},{id:2,departure_id:1,package_cost:50,status:'cancelled'}], payments:[], expenses:[]});
  assert.equal(sum.overall.revenue,100); assert.equal(sum.overall.unpaid,1);
  const f=kmcReceiptFigures({id:2,amount:30,verified_at:'2'},{id:1,package_cost:100},[{id:1,passenger_id:1,amount:50,status:'verified',verified_at:'1'},{id:2,passenger_id:1,amount:30,status:'verified',verified_at:'2'},{id:3,passenger_id:1,amount:10,status:'verified',verified_at:'3'}]);
  assert.equal(f.cumulative,80); assert.equal(f.balance,20);
});
