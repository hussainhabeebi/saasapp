// 🛏️ KMC: Double, Triple or Quad sharing on the quotation and on the receipts (kmc-rooms.js), on real SQL.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
import {kmcReceiptPdf} from './kmc-crm.js';
import {kmcQuoteFields,kmcQuotePdf,kmcQuoteTrip} from './kmc-docs.js';
import {kmcRoomText} from './kmc-rooms.js';

const latin=b=>new TextDecoder('latin1').decode(b), day=new Date().toISOString().slice(0,10);
async function setup(){
  const env={DB:sqliteD1()}, sent=[], leads=[{Id:1,Name:'Anu',Phone:'919847000001'},{Id:2,Name:'Biju',Phone:'919847000002'}];
  const crm={getLead:async(e,c,id)=>leads.find(l=>l.Id===Number(id))||null,leadByPhone:async()=>null,sendDocument:async(e,c,p,d)=>{ sent.push(latin(d.bytes)); return {ok:true,via:'chat'}; }};
  const call=async(path,body)=>{ const r=await handleKmc(new Request('https://w.test/kmc'+path,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})}),env,{requireSession:async()=>({cid:'9',email:'boss@kmc.org'}),getClient:async()=>({Id:9,authentik_email:'boss@kmc.org'}),json:(d,s=200)=>new Response(JSON.stringify(d),{status:s}),crm}); return {s:r.status,b:await r.json()}; };
  const ok=async(...a)=>{ const r=await call(...a); assert.equal(r.s,200,a[0]+' '+JSON.stringify(r.b)); return r.b; };
  const trip=(await ok('/trips',{name:'Kashmir'})).id, dep=(await ok('/departures',{trip_id:trip,code:'K-1',depart_date:'2027-04-01',capacity:30})).id;
  const add=async(name,x={})=>(await ok('/passengers',{departure_id:dep,name,package_cost:20000,...x})).id, rooms=async()=>Object.fromEntries((await ok('/data')).passengers.map(p=>[p.name,p.room]));
  const pay=x=>ok('/payments',{instalment:'advance',amount:1000,paid_on:day,method:'Cash',verify:true,confirm_duplicate:true,...x}), receipt=id=>ok('/receipt?id='+id);
  return {call,ok,dep,add,rooms,pay,receipt,sent};
}

test('quotation: the choice is on the PDF, the trip and the saved quotation; without one nothing changes', async()=>{
  const t=await setup(), base={dest:'Kashmir',pax:2,rate:10000,cur:'INR'};
  for(const [k,n] of [['double','Double Sharing'],['triple','Triple Sharing'],['quad','Quad Sharing \\(4 persons\\)']]) assert.ok(latin(kmcQuotePdf(kmcQuoteFields({...base,room:k}),{settings:{}})).includes(n.replace(/\\/g,'\\')),n);
  const none=kmcQuoteFields(base); assert.ok(!('room' in none)); assert.ok(!('room' in kmcQuoteFields({...base,room:''}))); assert.doesNotMatch(latin(kmcQuotePdf(none,{settings:{}})),/Room sharing/);
  assert.throws(()=>kmcQuoteFields({...base,room:'penthouse'}),/Double, Triple or Quad/);
  assert.match(kmcQuoteTrip(9,{Id:1},kmcQuoteFields({...base,room:'triple'}),'Q').core.notes,/Room sharing: Triple Sharing/);
  const a=await t.ok('/quote/send',{...base,lead_id:1,room:'double',message:'Hi'}), b=await t.ok('/quote/send',{...base,lead_id:1,room:'triple',message:'Hi'});
  assert.notEqual(a.quote_no,b.quote_no,'another room is another quotation'); assert.match(t.sent[1],/Triple Sharing/);
  assert.equal((await t.ok('/quote/list?lead_id=1')).mine[0].q.room,'triple'); assert.equal((await t.ok('/quote/list?lead_id=2')).recent[0].room,undefined,'never another customer’s');
});
test('advance receipt: chosen on the booking or with the payment; can be changed and cleared', async()=>{
  const t=await setup(), a=await t.add('Anu',{room:'double'}), b=await t.add('Biju');
  let r=await t.receipt((await t.pay({passenger_id:a})).id); assert.equal(r.receipt.room,'Double Sharing','not sent = kept'); assert.match(latin(kmcReceiptPdf(r)),/Room sharing[\s\S]*Double Sharing/);
  let id=(await t.pay({passenger_id:b})).id; r=await t.receipt(id); assert.equal(r.receipt.room,''); assert.doesNotMatch(latin(kmcReceiptPdf(r)),/Room sharing/);
  await t.pay({passenger_id:b,room:'quad'}); assert.equal((await t.receipt(id)).receipt.room,'Quad Sharing (4 persons)');
  await t.ok('/passengers',{id:b,departure_id:t.dep,name:'Biju',package_cost:20000,room:''}); assert.deepEqual(await t.rooms(),{Anu:'double',Biju:''});
  const bad=await t.call('/payments',{passenger_id:b,instalment:'i1',amount:1,paid_on:day,method:'Cash',room:'x'}); assert.equal(bad.s,400); assert.equal((await t.ok('/data')).payments.length,3);
});
test('group and joint payments: everyone who travels; a mixed group is counted', async()=>{
  const t=await setup(), g=await t.ok('/groups',{departure_id:t.dep,name:'Dev',pax:4,rate:5000,room:'double'}), of=async()=>(await t.ok('/data')).passengers.filter(p=>p.group_id===g.id);
  assert.deepEqual((await of()).map(p=>p.room),Array(4).fill('double')); await t.ok('/groups/add',{id:g.id,count:1}); assert.equal((await of())[4].room,'double');
  const id=(await t.pay({group_id:g.id})).id; assert.equal((await t.receipt(id)).receipt.room,'Double Sharing');
  const p=(await of())[1]; await t.ok('/passengers',{id:p.id,departure_id:t.dep,name:p.name,package_cost:5000,room:'triple'}); const mixed=await t.receipt(id);
  assert.equal(mixed.receipt.room,'Double Sharing x 4, Triple Sharing x 1'); assert.match(latin(kmcReceiptPdf(mixed)),/Double Sharing x 4, Triple Sharing x 1/);
  await t.pay({group_id:g.id}); assert.equal((await of())[1].room,'triple'); await t.pay({group_id:g.id,room:'quad'}); assert.ok((await of()).every(x=>x.room==='quad')); await t.ok('/groups/update',{id:g.id,room:'triple'}); assert.ok((await of()).every(x=>x.room==='triple'));
  const a=await t.add('Anu'), b=await t.add('Biju',{room:'double'}), j=await t.ok('/payments/split',{parts:[{passenger_id:a,amount:10},{passenger_id:b,amount:10}],total:20,instalment:'advance',paid_on:day,method:'Cash',verify:true,room:'triple'});
  for(const x of j.payments) assert.equal((await t.receipt(x.id)).receipt.room,'Triple Sharing');
  const h=await t.ok('/groups',{from_passenger_id:a,pax:2,rate:20000}); assert.ok((await t.ok('/data')).passengers.filter(x=>x.group_id===h.id).every(x=>x.room==='triple'));
  assert.equal(kmcRoomText([{room:'double'},{room:''}]),'Double Sharing x 1'); assert.equal(kmcRoomText([]),'');
});
