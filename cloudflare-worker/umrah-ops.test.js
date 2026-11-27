// Umrah & Visa Ops: pure rules (umrah-ops.js) and the routes end to end (umrah-ops-routes.js)
// against a real SQLite database standing in for D1 — so the seat-locking SQL is what's tested.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {
  uoOn,uoRoleFor,uoCan,uoBookingPrice,uoPaymentSummary,uoRefundCalc,uoVisaTransition,uoCleanPassengers,
  uoAmountInWords,uoParseCsv,uoToCsv,uoCleanBus,uoSettingsPatch,uoPassengerIssues,
} from './umrah-ops.js';
import {handleUmrahOps} from './umrah-ops-routes.js';

/* ── pure rules ── */
test('module is off until activated, and only with Travel Agency on', ()=>{
  assert.equal(uoOn({ta_enabled:'Yes'}), false);
  assert.equal(uoOn({ta_enabled:'Yes', umrah_ops_enabled:'Yes'}), true);
  assert.equal(uoOn({ta_enabled:'No', umrah_ops_enabled:'Yes'}), false);
  assert.equal(uoSettingsPatch({enabled:true},{ta_enabled:'No'}).error, 'Turn on the Travel Agency module first.');
  assert.equal(uoSettingsPatch({enabled:true},{ta_enabled:'Yes'}).fields.umrah_ops_enabled, 'Yes');
});

test('roles: owner is manager, module role list wins, CRM admin is manager, others sales', ()=>{
  const c={authentik_email:'boss@x.com', team_permissions:JSON.stringify({'gm@x.com':{role:'general_manager'},'tc@x.com':{role:'telecaller'}}),
    umrah_ops_config:JSON.stringify({roles:{'ops@x.com':'operations','acc@x.com':'accounts'}})};
  assert.equal(uoRoleFor(c,'boss@x.com'),'manager');
  assert.equal(uoRoleFor(c,'gm@x.com'),'manager');
  assert.equal(uoRoleFor(c,'ops@x.com'),'operations');
  assert.equal(uoRoleFor(c,'tc@x.com'),'sales');
  assert.equal(uoCan('sales','view_costs'), false);
  assert.equal(uoCan('accounts','view_costs'), true);
});

test('VIP family: 3 chargeable packages, free child, 4 visas, 4 seats (the brief\'s example)', ()=>{
  const {passengers}=uoCleanPassengers([
    {full_name:'A'},{full_name:'B'},{full_name:'C'},{full_name:'D', pax_type:'child', chargeable:false},
  ]);
  const p=uoBookingPrice(passengers,{rate_adult:850, visa_rate:450});
  assert.deepEqual([p.pax,p.chargeable,p.visas,p.seats,p.package_amount,p.visa_amount,p.total],[4,3,4,4,2550,1800,4350]);
  const inf=uoBookingPrice(uoCleanPassengers([{full_name:'M'},{full_name:'Baby',pax_type:'infant'}]).passengers,{rate_adult:500,rate_infant:50,visa_rate:0});
  assert.deepEqual([inf.seats,inf.chargeable,inf.total],[1,1,500]);   // infant on a lap, free by default
});

test('payment status and refund maths', ()=>{
  const pay=(k,a,x={})=>({kind:k,amount:a,...x});
  assert.equal(uoPaymentSummary(4350,[]).status,'unpaid');
  const s=uoPaymentSummary(4350,[pay('receipt',1000),pay('receipt',2000)]);
  assert.deepEqual([s.status,s.balance],['partial',1350]);
  assert.equal(uoPaymentSummary(4350,[pay('receipt',1000),pay('receipt',2000),pay('receipt',1350)]).status,'paid');
  assert.equal(uoPaymentSummary(100,[pay('receipt',150)]).credit,50);
  assert.equal(uoPaymentSummary(100,[pay('receipt',100,{reversed_at:'x'})]).status,'unpaid');
  assert.deepEqual(uoRefundCalc(450,50),{original:450,deduction:50,refundable:400});
});

test('visa transitions: instant issue, one step back, rejection needs a reason, closed stays closed', ()=>{
  assert.ok(uoVisaTransition('pending','received',{visa_number:'V1'}).ok);
  assert.match(uoVisaTransition('pending','received',{}).error,/visa number/);
  assert.ok(uoVisaTransition('awaiting','submitted').ok);
  assert.ok(uoVisaTransition('awaiting','pending').error);
  assert.match(uoVisaTransition('submitted','rejected',{}).error,/reason/);
  assert.ok(uoVisaTransition('rejected','pending').error);
});

test('misc: duplicate passport in one booking, bus allocation, words, csv, readiness', ()=>{
  assert.match(uoCleanPassengers([{full_name:'A',passport_no:'p 123'},{full_name:'B',passport_no:'P123'}]).error,/twice/);
  assert.ok(uoCleanBus({bus_type:'vip',allocated:30}).error);
  assert.equal(uoCleanBus({bus_type:'vip'}).bus.capacity,25);
  assert.equal(uoAmountInWords(3000),'Qatari Riyals Three Thousand Only');
  assert.equal(uoAmountInWords(4350.5),'Qatari Riyals Four Thousand Three Hundred Fifty and Fifty Dirhams Only');
  assert.deepEqual(uoParseCsv('a,b\n"x, y","q""z"\r\n'),[['a','b'],['x, y','q"z']]);
  assert.equal(uoToCsv(['n'],[['=1+1']]),'n\r\n"\'=1+1"');
  const issues=uoPassengerIssues({passport_no:'P1',passport_expiry:'2027-01-01',nationality:'IN',gender:'male',dob:'1990-01-01',visa_need:'required'},null,{return_date:'2026-12-10'});
  assert.deepEqual(issues,['Passport valid < 6 months after return','Visa not received']);
});

/* ── routes against SQLite ── */
function d1(){
  const db=new DatabaseSync(':memory:');
  const norm=a=>a.map(v=>v===undefined?null:typeof v==='boolean'?(v?1:0):v);
  const exec=(sql,args,mode)=>{
    const st=db.prepare(sql);
    if(mode==='first'){ const r=st.get(...norm(args)); return r?{...r}:null; }
    if(mode==='all'||/\bRETURNING\b/i.test(sql)&&mode==='batch'){ return {results:st.all(...norm(args)).map(r=>({...r})), meta:{changes:0}}; }
    const r=st.run(...norm(args)); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}};
  };
  const stmt=(sql,args=[])=>({sql,args,
    bind:(...a)=>stmt(sql,a),
    first:async()=>exec(sql,args,'first'),
    all:async()=>exec(sql,args,'all'),
    run:async()=>exec(sql,args,'run'),
  });
  return {raw:db, prepare:sql=>stmt(sql), batch:async list=>{
    db.exec('BEGIN');
    try{ const out=list.map(s=>exec(s.sql,s.args,'batch')); db.exec('COMMIT'); return out; }
    catch(e){ db.exec('ROLLBACK'); throw e; }
  }};
}
function setup(clientExtra={}){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', team_emails:'boss@x.com,sales@x.com,ops@x.com',
    umrah_ops_config:JSON.stringify({roles:{'ops@x.com':'operations','acc@x.com':'accounts'}}), ...clientExtra};
  const files=new Map();
  const env={DB:d1(), UMRAH_DOCS:{put:async(k,b,o)=>files.set(k,{b,o}), get:async k=>files.has(k)?{body:files.get(k).b,httpMetadata:files.get(k).o.httpMetadata}:null, delete:async k=>files.delete(k)}};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClientById:async()=>client,
    ensureClientColumns:async()=>{},
    patchClientFields:async(e,id,f)=>Object.assign(client,f),
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
  };
  const call=async(who,method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'}};
    if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handleUmrahOps(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {client,env,deps,call};
}
const fam=(n,extra={})=>Array.from({length:n},(_,i)=>({full_name:`Pax ${i+1}`, passport_no:`P${Math.random().toString(36).slice(2,9)}`, ...extra}));

test('routes: refused until activated; only the owner/admin can activate', async ()=>{
  const {call}=setup();
  assert.equal((await call('boss@x.com','GET','/umrah-ops/overview')).status,403);
  assert.equal((await call('sales@x.com','PUT','/umrah-ops/settings',{enabled:true})).status,403);
  const r=await call('boss@x.com','PUT','/umrah-ops/settings',{enabled:true});
  assert.equal(r.status,200); assert.equal(r.body.enabled,true);
  assert.equal((await call('sales@x.com','GET','/umrah-ops/overview')).status,200);
  const s=await call('sales@x.com','GET','/umrah-ops/settings');
  assert.equal(s.body.role,'sales'); assert.deepEqual(s.body.config.roles,{});
});

async function withTrip(over={}){
  const t=setup({umrah_ops_enabled:'Yes'});
  const d=await t.call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days VIP',depart_date:'2026-12-19',return_date:'2026-12-25',rate_adult:850,visa_rate:450,cost_per_pax:500,buses:[{bus_type:'vip',allocated:5,...over}]});
  assert.equal(d.status,200,JSON.stringify(d.body));
  const dep=(await t.call('ops@x.com','GET',`/umrah-ops/departure?id=${d.body.departure.id}`)).body;
  return {...t, dep:d.body.departure, bus:dep.buses[0]};
}

test('routes: the last seat — two staff at once, exactly one wins, the other goes to the waiting list', async ()=>{
  const {call,dep,bus}=await withTrip();
  const first=await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(4)});
  assert.equal(first.status,200);
  const [a,b]=await Promise.all([
    call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(1)}),
    call('boss@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(1)}),
  ]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  const lost=a.status===409?a:b;
  assert.equal(lost.body.full,true);
  const w=await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(1),mode:'waitlist'});
  assert.equal(w.body.booking.status,'waitlist');
  const v=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${dep.id}`)).body;
  assert.deepEqual([v.buses[0].stats.confirmed,v.buses[0].stats.available,v.buses[0].stats.waitlist],[5,0,1]);
  // Cancel the 4-seat family → seats come back, the waitlisted one can be confirmed.
  const cancel=await call('sales@x.com','POST','/umrah-ops/bookings/action',{id:first.body.booking.id,action:'cancel',reason:'Customer cancelled'});
  assert.equal(cancel.status,200);
  assert.equal((await call('sales@x.com','POST','/umrah-ops/bookings/action',{id:w.body.booking.id,action:'confirm'})).status,200);
  // Sales doesn't see costs.
  assert.equal(v.departure.cost_per_pax,undefined);
  assert.equal((await call('boss@x.com','GET',`/umrah-ops/departure?id=${dep.id}`)).body.departure.cost_per_pax,500);
});

test('routes: same passport twice on one departure is refused; a free child counts but costs nothing', async ()=>{
  const {call,dep,bus}=await withTrip();
  const r=await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,group_type:'family',passengers:[
    {full_name:'Father',passport_no:'A1'},{full_name:'Mother',passport_no:'A2'},{full_name:'Son',passport_no:'A3'},{full_name:'Kid',passport_no:'A4',pax_type:'child',chargeable:false}]});
  assert.equal(r.status,200);
  assert.deepEqual([r.body.booking.pax,r.body.booking.seats,r.body.booking.total],[4,4,4350]);
  const dup=await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:[{full_name:'Father again',passport_no:'a-1'}]});
  assert.equal(dup.status,409); assert.match(dup.body.error,/already booked/);
  // Four linked visas, priced inside the booking (no second sale).
  const vs=(await call('ops@x.com','GET','/umrah-ops/visas')).body.visas;
  assert.equal(vs.length,4); assert.ok(vs.every(v=>v.booking_ref===r.body.booking.ref && v.total===0));
  const pv=await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'visa',target_id:vs[0].id,amount:450,method:'Cash'});
  assert.match(pv.body.error,/part of booking/);
});

test('routes: partial payments, reversal, refund approval and payout', async ()=>{
  const {call,dep,bus}=await withTrip();
  const bk=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(1)})).body.booking;
  assert.equal(bk.total,1300);
  const p1=await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:bk.id,amount:1000,method:'Fawran'});
  assert.equal(p1.body.payment.receipt_no,'RC-000001'); assert.equal(p1.body.pay.status,'partial');
  const p2=await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:bk.id,amount:300,method:'Cash'});
  assert.equal(p2.body.pay.status,'paid');
  assert.equal((await call('sales@x.com','POST','/umrah-ops/payments/reverse',{id:p2.body.payment.id,reason:'typo'})).status,403);
  assert.equal((await call('boss@x.com','POST','/umrah-ops/payments/reverse',{id:p2.body.payment.id,reason:'typo'})).status,200);
  assert.equal((await call('boss@x.com','POST','/umrah-ops/payments/reverse',{id:p2.body.payment.id,reason:'again'})).status,400);
  let det=(await call('boss@x.com','GET',`/umrah-ops/booking?id=${bk.id}`)).body;
  assert.deepEqual([det.pay.status,det.pay.balance,det.payments.length],['partial',300,3]);
  const rf=await call('sales@x.com','POST','/umrah-ops/refunds',{target_type:'booking',target_id:bk.id,deduction:50,reason:'Cancelled'});
  assert.equal(rf.body.refund.amount,950);
  assert.equal((await call('sales@x.com','POST','/umrah-ops/refunds/action',{id:rf.body.refund.id,action:'approve'})).status,403);
  assert.equal((await call('boss@x.com','POST','/umrah-ops/refunds/action',{id:rf.body.refund.id,action:'approve'})).status,200);
  const paid=await call('acc@x.com','POST','/umrah-ops/refunds/action',{id:rf.body.refund.id,action:'pay',method:'Bank transfer'});
  assert.equal(paid.body.receipt_no,'RF-000001');
  det=(await call('boss@x.com','GET',`/umrah-ops/booking?id=${bk.id}`)).body;
  assert.equal(det.pay.net,50);
});

test('routes: visa queue — instant visa, unpaid release needs a manager, rejection + resubmit', async ()=>{
  const {call,env,deps}=await withTrip();
  const v=(await call('sales@x.com','POST','/umrah-ops/visas',{full_name:'Walk-in',visa_type:'Saudi multiple entry',price:440})).body.visas[0];
  assert.equal(v.visa_status,'pending');
  assert.equal((await call('sales@x.com','POST','/umrah-ops/visas/status',{id:v.id,status:'received',visa_number:'X1'})).status,403);
  const got=await call('ops@x.com','POST','/umrah-ops/visas/status',{id:v.id,status:'received',visa_number:'X1'});
  assert.equal(got.body.visa.visa_status,'received');
  const send=await call('ops@x.com','POST','/umrah-ops/visas/delivery',{id:v.id,delivery_status:'sent',channel:'whatsapp'});
  assert.equal(send.status,403); assert.match(send.body.error,/manager must approve/);
  await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'visa',target_id:v.id,amount:440,method:'Card'});
  assert.equal((await call('ops@x.com','POST','/umrah-ops/visas/delivery',{id:v.id,delivery_status:'sent'})).body.visa.delivery_status,'sent');
  // Family batch: individual statuses.
  const batch=(await call('sales@x.com','POST','/umrah-ops/visas',{visa_type:'Saudi Umrah',price:450,applicants:[{full_name:'K1'},{full_name:'K2'}]})).body.visas;
  assert.equal(batch.length,2);
  await call('ops@x.com','POST','/umrah-ops/visas/status',{id:batch[0].id,status:'rejected',rejection_reason:'Photo'});
  const closed=(await call('ops@x.com','GET','/umrah-ops/visas?queue=closed')).body.visas;
  assert.deepEqual(closed.map(x=>x.full_name),['K1']);
  const again=await call('ops@x.com','POST','/umrah-ops/visas/resubmit',{id:batch[0].id});
  assert.equal(again.body.visa.attempt_of,batch[0].id);
  // Upload the visa PDF, then read it back.
  const put=(who,type)=>handleUmrahOps(new Request(`https://w.test/umrah-ops/visas/file?id=${v.id}&name=v.pdf`,{method:'PUT',headers:{Authorization:'Bearer '+who,'Content-Type':type},body:new Uint8Array([37,80,68,70])}),env,deps);
  assert.equal((await put('sales@x.com','application/pdf')).status,403);
  assert.equal((await put('ops@x.com','text/html')).status,400);
  assert.equal((await put('ops@x.com','application/pdf')).status,200);
  const got2=await handleUmrahOps(new Request(`https://w.test/umrah-ops/visas/file?id=${v.id}`,{headers:{Authorization:'Bearer sales@x.com'}}),env,deps);
  assert.equal(got2.headers.get('Content-Type'),'application/pdf');
  assert.equal((await got2.arrayBuffer()).byteLength,4);
});

test('routes: transfer, readiness and trip sheets (no group money repeated per row)', async ()=>{
  const {call,dep,bus}=await withTrip({allocated:10});
  const bus2=(await call('ops@x.com','POST','/umrah-ops/buses',{departure_id:dep.id,bus_type:'standard',label:'Bus 2'})).body.bus;
  const bk=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,main_phone:'+97455500000',passengers:[
    {full_name:'Ali',passport_no:'Q1',passport_expiry:'2030-01-01',nationality:'Indian',gender:'male',dob:'1980-01-01',visa_need:'existing',visa_number:'E1'},
    {full_name:'Sara',passport_no:'Q2',passport_expiry:'2030-01-01',nationality:'Indian',gender:'female',dob:'1985-01-01',visa_need:'existing',visa_number:'E2'}]})).body.booking;
  assert.equal((await call('sales@x.com','POST','/umrah-ops/bookings/action',{id:bk.id,action:'transfer',bus_id:bus2.id})).status,200);
  const notReady=await call('ops@x.com','POST','/umrah-ops/bookings/action',{id:bk.id,action:'readiness'});
  assert.equal(notReady.status,400); assert.match(notReady.body.error,/Balance due/);
  await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:bk.id,amount:1700,method:'Cash'});
  assert.equal((await call('ops@x.com','POST','/umrah-ops/bookings/action',{id:bk.id,action:'readiness'})).status,200);
  const man=(await call('sales@x.com','GET',`/umrah-ops/export?departure_id=${dep.id}&kind=manifest`)).body;
  assert.equal(man.rows.length,2); assert.ok(!man.columns.includes('Paid'));
  assert.equal((await call('sales@x.com','GET',`/umrah-ops/export?departure_id=${dep.id}&kind=internal`)).status,403);
  const int=(await call('acc@x.com','GET',`/umrah-ops/export?departure_id=${dep.id}&kind=internal`)).body;
  const paid=int.columns.indexOf('Paid');
  assert.deepEqual(int.rows.map(r=>r[paid]),[1700,'']);
  const fin=(await call('ops@x.com','GET',`/umrah-ops/export?departure_id=${dep.id}&kind=final`)).body;
  assert.equal(fin.rows.length,2);
  const only1=(await call('ops@x.com','GET',`/umrah-ops/export?departure_id=${dep.id}&bus_id=${bus.id}&kind=manifest`)).body;
  assert.equal(only1.rows.length,0);
  // Allocation can't drop below what's sold.
  assert.equal((await call('ops@x.com','PATCH','/umrah-ops/buses',{id:bus2.id,allocated:1})).status,409);
});

test('routes: editing a booking keeps agreed rates and checks seats; holds expire', async ()=>{
  const {call,env,dep,bus}=await withTrip();
  const bk=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(2)})).body.booking;
  await call('ops@x.com','PATCH','/umrah-ops/departures',{id:dep.id,rate_adult:999});
  const det=(await call('sales@x.com','GET',`/umrah-ops/booking?id=${bk.id}`)).body;
  const list=det.passengers.map(p=>({...p}));
  const r=await call('sales@x.com','PATCH','/umrah-ops/bookings',{id:bk.id,rev:det.booking.rev,passengers:[...list,{full_name:'New',passport_no:'NEW1'}]});
  assert.equal(r.status,200,JSON.stringify(r.body));
  const after=(await call('sales@x.com','GET',`/umrah-ops/booking?id=${bk.id}`)).body;
  assert.equal(after.booking.total,3*(850+450));          // the rate when it was booked, not 999
  const stale=await call('sales@x.com','PATCH','/umrah-ops/bookings',{id:bk.id,rev:det.booking.rev,passengers:list});
  assert.equal(stale.status,409);
  const tooMany=await call('sales@x.com','PATCH','/umrah-ops/bookings',{id:bk.id,passengers:[...after.passengers,...fam(3)]});
  assert.equal(tooMany.status,409); assert.equal(tooMany.body.full,true);
  // A hold takes seats until it expires.
  const h=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(2),mode:'hold'})).body.booking;
  assert.equal((await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(1)})).status,409);
  env.DB.raw.prepare(`UPDATE uo_bookings SET hold_expires_at='2000-01-01T00:00:00Z' WHERE id=?`).run(h.id);
  assert.equal((await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:fam(2)})).status,200);
});
