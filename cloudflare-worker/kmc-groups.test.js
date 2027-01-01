// 👥 KMC group bookings (kmc-groups.js) on real SQL, with the client's own figures: 10 passengers × ₹25,000,
// ₹50,000 advance, 5 passengers then 3 more, one cancelled, refund / transfer / adjustment.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
import {kmcSplit} from './kmc-groups.js';
import {kmcQuoteFields} from './kmc-docs.js';
import {kmcReceiptPdf} from './kmc-crm.js';

const BOSS='boss@kmc.org', ACC='acc@kmc.org', COORD='coord@kmc.org', day=new Date().toISOString().slice(0,10); let n=0;
async function setup(capacity=12){
  const env={DB:sqliteD1()}, deps={requireSession:async r=>({cid:'9',email:r.headers.get('Authorization').slice(7)}), getClient:async()=>({Id:9,authentik_email:BOSS,team_emails:`${ACC},${COORD}`}), json:(d,s=200)=>new Response(JSON.stringify(d),{status:s})};
  const call=async(path,body,who=BOSS)=>{ const r=await handleKmc(new Request('https://w.test/kmc'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+who},...(body?{body:JSON.stringify(body)}:{})}),env,deps); return {s:r.status,b:await r.json()}; };
  const ok=async(...a)=>{ const r=await call(...a); assert.equal(r.s,200,a[0]+' '+JSON.stringify(r.b)); return r.b; };
  await ok('/settings',{settings:{roles:{[ACC]:'accounts'}}});
  const trip=(await ok('/trips',{name:'Kashmir Tulip Bloom'})).id, dep=(await ok('/departures',{trip_id:trip,code:'KTB-01',depart_date:'2027-04-01',capacity,coordinator:COORD})).id;
  const data=async()=>{ const d=await ok('/data'); return {...d, g:d.groups[0]?.money, seats:d.totals.departures[dep].passengers, pax:d.passengers, by:name=>d.passengers.find(p=>p.name===name)}; };
  const pay=(to,amount,x={})=>ok('/payments',{...to,instalment:'advance',amount,paid_on:day,method:'UPI',reference:'UTR'+(++n),verify:true,...x});
  const group=(pax,x={})=>ok('/groups',{departure_id:dep,name:'Anu',phone:'9847000001',pax,rate:25000,...x});
  return {env,call,ok,dep,trip,data,pay,group};
}
const only=(d,k)=>[...new Set(d.pax.filter(p=>p.status==='active').map(p=>p.money[k]))];

test('quotation: total = persons × rate; 8 × 25,000 = 2,00,000 and never a division', ()=>{
  const q=kmcQuoteFields({dest:'Kashmir Tulip bloom',pax:8,rate:25000,price:25000}); assert.deepEqual([q.rate,q.price],[25000,200000]);
  assert.equal(kmcQuoteFields({dest:'K',pax:10,rate:25000}).price,250000); assert.equal(kmcQuoteFields({dest:'K',pax:3,rate:8333.33}).price,24999.99);
  assert.equal(kmcQuoteFields({dest:'K',pax:2,price:90000}).price,90000,'an older page still sends the total'); assert.throws(()=>kmcQuoteFields({dest:'K',pax:2,rate:0}),/rate per person/);
});
test('splitting: equal, to the paisa, nobody past what they owe, the rest shown on the first', ()=>{
  assert.deepEqual(kmcSplit(5000000,Array(10).fill(2500000)),Array(10).fill(500000)); assert.deepEqual(kmcSplit(100,[100,100,100]),[34,33,33]);
  assert.deepEqual(kmcSplit(900,[100,500,500]),[100,400,400]); assert.deepEqual(kmcSplit(500,[100,100]),[400,100]);
});
test('10 passengers, 50,000 advance: each 5,000 paid and 20,000 to pay; names filled in after the advance', async()=>{
  const t=await setup(), g=await t.group(10,{names:['Biju',{name:'Chitra',phone:'9847000003'}]}); assert.match(g.group_no,/^KMC-G-00001$/);
  const p=await t.pay({group_id:g.id},50000); let d=await t.data();
  assert.deepEqual([d.g.pax,d.g.unnamed,d.g.package_total,d.g.received,d.g.balance,d.g.payment_status,d.seats],[10,7,250000,50000,200000,'Part Paid',10]);
  assert.deepEqual([only(d,'total_paid'),only(d,'balance')],[[5000],[20000]]); assert.equal(d.payments.length,1,'one payment, not ten');
  assert.equal(d.totals.departures[t.dep].received,50000); assert.equal(d.by('Passenger 4').traveller_no,'');
  await t.ok('/groups/names',{id:g.id,names:['Deepa','Eby']}); d=await t.data(); assert.equal(d.g.unnamed,5); assert.equal(d.by('Deepa').money.total_paid,5000); assert.ok(d.by('Deepa').traveller_no);
  await t.pay({group_id:g.id},100000,{instalment:'i1'}); d=await t.data(); assert.deepEqual([only(d,'total_paid'),d.g.balance],[[15000],100000]); assert.deepEqual([d.by('Eby').money.by_instalment.advance,d.by('Eby').money.by_instalment.i1],[5000,10000]);
  const r=await t.ok('/receipt?id='+p.id); assert.deepEqual([r.receipt.amount,r.receipt.package_cost,r.receipt.cumulative,r.receipt.balance,r.receipt.group.pax,r.receipt.group.each],[50000,250000,50000,200000,10,5000]);
  assert.match(Buffer.from(kmcReceiptPdf(r)).toString('latin1'),/KMC-G-00001 \| 10 passengers \| Rs\. 5,000 each/);
  assert.equal((await t.call('/groups/names',{id:g.id,names:Array(6).fill('X')})).s,400);
});
test('5 booked, 3 added later: 8 seats, new total, payments untouched, shares worked out again', async()=>{
  const t=await setup(), g=await t.group(5), p=await t.pay({group_id:g.id},40000), before=(await t.data()).payments;
  assert.deepEqual(only(await t.data(),'total_paid'),[8000]); await t.ok('/groups/add',{id:g.id,count:3,names:['Fathima']},ACC);
  const d=await t.data(); assert.deepEqual([d.g.pax,d.g.package_total,d.g.received,d.g.balance,d.seats],[8,200000,40000,160000,8]); assert.deepEqual([only(d,'total_paid'),only(d,'balance')],[[5000],[20000]]); assert.deepEqual(d.payments,before);
  const r=(await t.ok('/receipt?id='+p.id)).receipt; assert.deepEqual([r.group.pax,r.package_cost,r.group.each],[5,125000,8000],'the first receipt still says what it said');
  const full=await t.call('/groups/add',{id:g.id,count:5}); assert.deepEqual([full.s,full.b.code],[409,'full']); assert.match(full.b.error,/12 seats and 4 left/); await t.ok('/groups/add',{id:g.id,count:5,confirm_full:true});
  const one=await t.call('/passengers',{departure_id:t.dep,name:'Solo',package_cost:1}); assert.equal(one.b.code,'full');
});
test('one cancels: the others keep their share, the seat is free; charge, refund, transfer, group balance, all recorded', async()=>{
  const t=await setup(), g=await t.group(10,{names:['Biju','Chitra']}), p=await t.pay({group_id:g.id},100000); let d=await t.data(); const biju=d.by('Biju').id, chitra=d.by('Chitra').id;
  assert.equal((await t.call('/passengers/cancel',{id:biju,reason:'ill',charge:10001})).s,400);
  const c=await t.ok('/passengers/cancel',{id:biju,reason:'ill',charge:2000}); assert.deepEqual([c.paid,c.charge,c.refundable],[10000,2000,8000]);
  d=await t.data(); let b=d.by('Biju').money; assert.equal(b.by_instalment.advance,10000); assert.deepEqual([b.total_paid,b.charges,b.refundable,b.balance,b.payment_status],[10000,2000,8000,0,'Cancelled']); assert.deepEqual(only(d,'total_paid'),[10000]);
  assert.deepEqual([d.seats,d.g.pax,d.g.package_total,d.g.received,d.g.balance,d.g.collected,d.g.charges,d.g.refundable],[9,9,225000,90000,135000,100000,2000,8000]); assert.equal(d.totals.overall.net,92000);
  const settle=(kind,amount,x={},who)=>t.call('/settle',{passenger_id:biju,kind,amount,...x},who);
  assert.equal((await settle('refund',9000,{method:'Cash'})).s,400); assert.equal((await settle('refund',1000,{method:'UPI'})).s,400,'needs a reference'); assert.equal((await settle('refund',1000,{method:'Cash'},ACC)).s,403);
  assert.equal((await settle('refund',3000,{method:'UPI',reference:'RF1'})).b.left,5000); assert.equal((await settle('transfer',1000,{to_passenger_id:chitra})).b.left,4000); assert.equal((await settle('group',3600)).b.left,400);
  d=await t.data(); b=d.by('Biju').money; assert.deepEqual([b.refunded,b.adjusted,b.refundable],[3000,4600,400]); assert.equal(d.by('Chitra').money.total_paid,11400); assert.equal(d.by('Anu').money.total_paid,10400);
  assert.deepEqual([d.g.received,d.g.balance,d.g.refunded],[94600,130400,3000]); assert.equal(d.g.received+d.g.charges+d.g.refunded+d.g.refundable,100000,'every rupee is somewhere');
  assert.deepEqual(d.moves.map(m=>m.kind),['share','charge','refund','transfer','group']); assert.equal(d.payments[0].amount,100000);
  assert.match((await t.call('/payments/reverse',{id:p.id,reason:'bounced'})).b.error,/already settled/);
  const no=k=>d.moves.find(m=>m.kind===k).id; for(const k of ['charge','refund','transfer','group']) await t.ok('/settle/reverse',{id:no(k),reason:'typed wrong'});
  d=await t.data(); assert.equal(d.by('Biju').money.refundable,10000); assert.equal(d.moves.length,5,'reversed, not removed');
  await t.ok('/payments/reverse',{id:p.id,reason:'bounced'}); d=await t.data(); assert.deepEqual([d.by('Biju').money.refundable,d.g.received,d.g.collected],[0,0,0]);
});
test('adjusted money is shared by a later cancellation too; everyone can cancel and nothing is lost', async()=>{
  const t=await setup(), g=await t.group(3), p=await t.pay({group_id:g.id},30000); let d=await t.data(); const [a,b,c]=d.pax.map(x=>x.id);
  await t.ok('/passengers/cancel',{id:b,reason:'x'}); const mv=await t.ok('/settle',{passenger_id:b,kind:'group',amount:10000}); await t.ok('/passengers/cancel',{id:c,reason:'x'}); d=await t.data();
  assert.equal(d.pax.find(x=>x.id===c).money.refundable,15000); assert.equal(d.g.received,15000); assert.equal((await t.call('/settle/reverse',{id:mv.id,reason:'x'})).s,409);
  await t.ok('/passengers/cancel',{id:a,reason:'x'}); d=await t.data(); assert.deepEqual([d.g.payment_status,d.g.refundable,d.g.unallocated,d.seats],['Cancelled',30000,0,0]);
  assert.match((await t.call('/payments',{group_id:g.id,instalment:'i1',amount:5,paid_on:day,method:'Cash'})).b.error,/has cancelled/); assert.ok(p.id);
});
test('a corrected group payment stays with the group, cancelled share included; two refunds at once give the money once', async()=>{
  const t=await setup(), g=await t.group(4), p=await t.pay({group_id:g.id},20000); let d=await t.data(); const last=d.pax.at(-1).id; await t.ok('/passengers/cancel',{id:last,reason:'x'});
  assert.equal((await t.call('/payments/correct',{id:p.id,amount:4000,reason:'typo'})).s,409);
  const n2=await t.ok('/payments/correct',{id:p.id,amount:35000,reason:'typo'}); d=await t.data(); assert.deepEqual([only(d,'total_paid'),d.pax.at(-1).money.refundable,d.g.collected],[[10000],5000,35000]);
  const r=(await t.ok('/receipt?id='+n2.id)).receipt; assert.deepEqual([r.amount,r.group.group_no],[35000,'KMC-G-00001']);
  const two=await Promise.all([1,2].map(()=>t.call('/settle',{passenger_id:last,kind:'refund',amount:5000,method:'Cash'}))); assert.deepEqual(two.map(x=>x.s).sort(),[200,409]); assert.equal((await t.data()).pax.at(-1).money.refundable,0);
});
test('one passenger already booked with the whole price becomes a group of 8, their advance shared; own payments stay their own', async()=>{
  const t=await setup(), a=await t.ok('/passengers',{departure_id:t.dep,name:'MGR',phone:'9567196560',package_cost:200000}); await t.pay({passenger_id:a.id},40000);
  const e=await t.ok('/passengers',{departure_id:t.dep,name:'Extra',package_cost:25000}); await t.pay({passenger_id:e.id},25000);
  const g=await t.ok('/groups',{from_passenger_id:a.id,pax:8,rate:25000,share_payments:true}); let d=await t.data(); assert.deepEqual([d.g.package_total,d.g.received,d.by('MGR').money.total_paid,d.by('MGR').package_cost,d.seats],[200000,40000,5000,25000,9]);
  await t.ok('/groups/add',{id:g.id,passenger_ids:[e.id]}); d=await t.data(); assert.deepEqual([d.g.pax,d.by('Extra').money.balance,d.by('MGR').money.total_paid,d.g.received],[9,0,5000,65000]);
  const over=await t.call('/payments',{group_id:g.id,instalment:'final',amount:160001,paid_on:day,method:'Cash'}); assert.equal(over.b.code,'overpay');
  assert.equal((await t.call('/groups',{from_passenger_id:a.id,pax:3,rate:1})).s,409);
});
test('leader, departure and rate of the group; deleting an extra seat; a single passenger settles the same way', async()=>{
  const t=await setup(), g=await t.group(4,{names:['Biju']}); let d=await t.data(); const anu=d.by('Anu').id, biju=d.by('Biju').id;
  assert.match((await t.call('/passengers/delete',{id:anu})).b.error,/group leader/); const d2=(await t.ok('/departures',{trip_id:t.trip,code:'KTB-02',depart_date:'2027-05-01'})).id;
  assert.equal((await t.call('/passengers',{id:biju,departure_id:d2,name:'Biju',package_cost:25000})).s,400); await t.ok('/groups/update',{id:g.id,leader_id:biju,departure_id:d2,rate:26000});
  await t.ok('/passengers/delete',{id:anu}); d=await t.data(); assert.deepEqual([d.g.pax,d.g.package_total,d.totals.departures[d2].passengers,d.seats,d.groups[0].leader_id],[3,78000,3,0,biju]);
  const s=await t.ok('/passengers',{departure_id:t.dep,name:'Solo',package_cost:9000}); await t.pay({passenger_id:s.id},4000); await t.ok('/passengers/cancel',{id:s.id,reason:'x',charge:500});
  await t.ok('/settle',{passenger_id:s.id,kind:'transfer',amount:3500,to_passenger_id:biju}); d=await t.data(); assert.equal(d.by('Biju').money.total_paid,3500); assert.equal((await t.call('/passengers/delete',{id:biju})).s,409);
  const c=(await t.ok('/data',null,COORD)); assert.equal(c.groups.length,0); assert.doesNotMatch(JSON.stringify(c),/25000|"rate"/);
});

test('adults, children and infants: each at their own rate, infants take no seat, payments stop at what each one costs', async()=>{
  const t=await setup(6), mixed={adults:3,children:2,infants:1,pax:'',rate:27500,child_rate:15000,infant_rate:0};
  const g=await t.group(undefined,{...mixed,names:[{name:'Biju',type:'adult'},{name:'Minnu',type:'child'},{name:'Kunju',type:'infant'}]}); let d=await t.data();
  assert.deepEqual([d.g.pax,d.g.adults,d.g.children,d.g.infants,d.g.package_total,d.g.unnamed],[6,3,2,1,112500,2]);
  assert.deepEqual(d.pax.map(p=>[p.name,p.pax_type,p.package_cost]),[['Anu','adult',27500],['Biju','adult',27500],['Passenger 3','adult',27500],['Minnu','child',15000],['Child 2','child',15000],['Kunju','infant',0]]);
  assert.deepEqual([d.seats,d.totals.departures[t.dep].seats,d.totals.departures[t.dep].children,d.totals.departures[t.dep].infants],[6,5,2,1]); assert.deepEqual([d.groups[0].child_rate,d.groups[0].infant_rate],[15000,0]);
  assert.equal(d.by('Kunju').money.payment_status,'Paid','nothing to pay');
  const p=await t.pay({group_id:g.id},100000); d=await t.data();
  assert.deepEqual(d.pax.map(x=>x.money.total_paid),[23333.34,23333.33,23333.33,15000,15000,0]); assert.deepEqual([d.g.received,d.g.balance],[100000,12500]);
  const r=await t.ok('/receipt?id='+p.id); assert.equal(r.receipt.group.mix,'3 adults, 2 children, 1 infant'); assert.match(Buffer.from(kmcReceiptPdf(r)).toString('latin1'),/3 adults, 2 children, 1 infant/);
  // One seat left: an infant fits beside it, two more people don't.
  await t.ok('/groups/add',{id:g.id,adults:0,infants:1}); assert.equal((await t.call('/groups/add',{id:g.id,adults:1,children:1})).b.code,'full'); await t.ok('/groups/add',{id:g.id,children:1});
  d=await t.data(); assert.deepEqual(d.pax.slice(-2).map(x=>[x.name,x.package_cost]),[['Infant 2',0],['Child 3',15000]]);
  await t.ok('/groups/names',{id:g.id,names:[{name:'Ponnu',type:'child'},{name:'Dev'}]}); d=await t.data(); assert.deepEqual([d.by('Ponnu').pax_type,d.by('Dev').pax_type],['child','adult']);
  assert.match((await t.call('/groups/names',{id:g.id,names:[{name:'A',type:'adult'}]})).b.error,/more adult names/);
});
test('each rate changes only its own travellers; a type can be corrected; a coordinator sees counts and no rates', async()=>{
  const t=await setup(4), g=await t.group(3); let d=await t.data(); const last=d.pax[2];
  await t.ok('/passengers',{id:last.id,departure_id:t.dep,name:'Minnu',package_cost:25000,pax_type:'child'}); await t.ok('/groups/update',{id:g.id,child_rate:12000}); d=await t.data();
  assert.deepEqual(d.pax.map(p=>p.package_cost),[25000,25000,12000]); await t.ok('/groups/update',{id:g.id,rate:26000,child_rate:12000}); await t.ok('/groups/update',{id:g.id,rate:26000,child_rate:'',infant_rate:''}); d=await t.data();
  assert.deepEqual([d.pax.map(p=>p.package_cost),d.g.children,d.groups[0].child_rate],[[26000,26000,12000],1,12000]);
  await t.ok('/passengers',{id:last.id,departure_id:t.dep,name:'Minnu K',package_cost:12000}); assert.equal((await t.data()).by('Minnu K').pax_type,'child','an older page that does not send the type keeps it');
  const baby=await t.ok('/passengers',{departure_id:t.dep,name:'Kunju',package_cost:0,pax_type:'infant'}); await t.ok('/passengers',{departure_id:t.dep,name:'Solo',package_cost:9}); d=await t.data();
  assert.deepEqual([d.by('Kunju').pax_type,d.totals.departures[t.dep].seats,d.by('Kunju').money.payment_status],['infant',4,'Paid']);
  assert.equal((await t.call('/passengers',{id:baby.id,departure_id:t.dep,name:'Kunju',package_cost:5000,pax_type:'child'})).b.code,'full');
  const c=await t.ok('/data',null,COORD); assert.deepEqual([c.groups[0].rate,c.groups[0].child_rate,c.groups[0].infant_rate],[undefined,undefined,undefined]); assert.deepEqual([c.groups[0].money.adults,c.groups[0].money.children],[2,1]);
});
test('a mixed group is checked: an adult leads, a child rate is given, names fit', async()=>{
  const t=await setup(), say=async x=>(await t.call('/groups',{departure_id:t.dep,name:'Anu',rate:25000,...x})).b.error;
  assert.match(await say({adults:0,children:2,child_rate:1}),/at least 1 adult/); assert.match(await say({adults:1,children:1}),/rate for a child/); assert.match(await say({adults:1,children:1,child_rate:-5}),/rate for a child/);
  assert.match(await say({adults:1}),/at least 2/); assert.match(await say({adults:2,children:1,child_rate:1,names:[{name:'A',type:'child'},{name:'B',type:'child'}]}),/more child names/);
  assert.equal((await t.data()).passengers.length,0);
  const g=await t.ok('/groups',{departure_id:t.dep,name:'Anu',rate:25000,adults:1,children:1,child_rate:0,infants:1}); assert.equal((await t.data()).g.package_total,25000); assert.ok(g.id);
});
