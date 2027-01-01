// 🧒 KMC: adults, children and infants in a booking, each at their own rate (kmc-groups.js, kmc-trips.js) on real SQL.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
const BOSS='boss@kmc.org', COORD='coord@kmc.org', day=new Date().toISOString().slice(0,10);
async function setup(){
  const env={DB:sqliteD1()}, deps={requireSession:async r=>({cid:'9',email:r.headers.get('Authorization').slice(7)}), getClient:async()=>({Id:9,authentik_email:BOSS,team_emails:COORD}), json:(d,s=200)=>new Response(JSON.stringify(d),{status:s})};
  const call=async(path,body,who=BOSS)=>{ const r=await handleKmc(new Request('https://w.test/kmc'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+who},...(body?{body:JSON.stringify(body)}:{})}),env,deps); return {s:r.status,b:await r.json()}; };
  const ok=async(...a)=>{ const r=await call(...a); assert.equal(r.s,200,a[0]+' '+JSON.stringify(r.b)); return r.b; };
  const trip=(await ok('/trips',{name:'Kashmir'})).id, dep=(await ok('/departures',{trip_id:trip,code:'KASH-01',depart_date:'2027-04-01',capacity:12,coordinator:COORD})).id;
  const data=async who=>{ const d=await ok('/data',undefined,who); return {...d,g:d.groups[0],m:d.groups[0]?.money,list:d.passengers.map(p=>[p.name,p.pax_type,p.package_cost]),by:n=>d.passengers.find(p=>p.name===n)}; };
  const group=x=>call('/groups',{departure_id:dep,name:'Jijesh',phone:'+971500000001',rate:27500,...x});
  return {call,ok,dep,data,group};
}
test('2 adults, 1 child, 1 infant: each at their own rate, names on the right seats, the enquiry on the leader', async()=>{
  const t=await setup(), r=await t.group({adults:2,children:1,infants:1,child_rate:15000,infant_rate:0,lead_id:77,names:[{name:'Baby',type:'infant'},{name:'Kid',type:'child'}]}); assert.equal(r.s,200);
  const d=await t.data(); assert.deepEqual(d.list,[['Jijesh','adult',27500],['Passenger 2','adult',27500],['Kid','child',15000],['Baby','infant',0]]);
  assert.deepEqual([d.m.pax,d.m.children,d.m.infants,d.m.unnamed,d.m.package_total],[4,1,1,1,70000]); assert.deepEqual([d.g.rate,d.g.child_rate,d.g.infant_rate],[27500,15000,0]);
  assert.deepEqual(d.passengers.map(p=>p.lead_id),[77,null,null,null]); assert.equal(d.totals.departures[t.dep].passengers,4);
  await t.ok('/payments',{group_id:r.b.id,instalment:'advance',amount:9000,paid_on:day,method:'Cash',verify:true});
  const p=await t.data(); assert.deepEqual(p.passengers.map(x=>x.money.total_paid),[3000,3000,3000,0],'an infant who travels free takes no share'); assert.equal(p.m.balance,61000);
});
test('a missing child rate, a name too many, a part of a person and a group without its leader are refused', async()=>{
  const t=await setup();
  for(const [x,why] of [[{adults:1,children:1},/rate per child.*0 if children travel free/],[{adults:1,children:1,child_rate:-5},/rate per child/],[{adults:1,children:1,child_rate:1,names:[{name:'A',type:'child'},{name:'B',type:'child'}]},/2 names were given for 1 children/],
    [{adults:1.5,children:1,child_rate:1},/whole number/],[{adults:0,children:2,child_rate:1},/leader too/],[{adults:1},/at least 2/],[{adults:2,rate:0},/above 0/]]){ const r=await t.group(x); assert.equal(r.s,400,JSON.stringify(x)); assert.match(r.b.error,why); }
  assert.equal((await t.data()).passengers.length,0);
});
test('a page from before today still sends one number: everyone is an adult', async()=>{
  const t=await setup(); assert.equal((await t.group({pax:3,names:['Biju']})).s,200); const d=await t.data();
  assert.deepEqual(d.list.map(x=>x[1]),['adult','adult','adult']); assert.deepEqual([d.m.package_total,d.g.child_rate],[82500,null]);
});
test('children added later set the child rate; changing one rate leaves the others and agreed prices alone', async()=>{
  const t=await setup(), id=(await t.group({adults:2})).b.id;
  assert.match((await t.call('/groups/add',{id,adults:0,children:2,infants:0})).b.error,/rate per child/);
  await t.ok('/groups/add',{id,adults:0,children:2,infants:0,child_rate:27500,names:[{name:'Kid',type:'child'}]}); let d=await t.data(); assert.deepEqual([d.m.pax,d.m.children,d.g.child_rate],[4,2,27500]);
  await t.ok('/groups/update',{id,rate:30000}); d=await t.data(); assert.deepEqual(d.list.map(x=>x[2]),[30000,30000,27500,27500],'same old price, another type');
  const kid=d.by('Kid'); await t.ok('/passengers',{...kid,package_cost:9000}); await t.ok('/groups/update',{id,child_rate:12000}); d=await t.data(); assert.deepEqual(d.list.map(x=>x[2]),[30000,30000,9000,12000]);
  await t.ok('/groups/names',{id,names:[{name:'Second Kid',type:'child'}]}); d=await t.data(); assert.equal(d.by('Second Kid').pax_type,'child'); assert.equal(d.m.unnamed,1);
  assert.match((await t.call('/groups/names',{id,names:[{name:'X',type:'child'}]})).b.error,/more children named/);
});
test('one passenger: a type on booking, kept when an older page saves, changed on purpose; an existing passenger leads a mixed group', async()=>{
  const t=await setup(), a=await t.ok('/passengers',{departure_id:t.dep,name:'Kid',package_cost:8000,pax_type:'child'}); await t.ok('/passengers',{id:a.id,departure_id:t.dep,name:'Kid K',package_cost:8000});
  let d=await t.data(); assert.equal(d.by('Kid K').pax_type,'child'); await t.ok('/passengers',{id:a.id,departure_id:t.dep,name:'Kid K',package_cost:8000,pax_type:'adult'}); d=await t.data(); assert.equal(d.by('Kid K').pax_type,'adult');
  await t.ok('/groups',{from_passenger_id:a.id,adults:1,children:1,rate:20000,child_rate:10000}); d=await t.data(); assert.deepEqual(d.list,[['Kid K','adult',20000],['Passenger 2','child',10000]]);
});
test('a coordinator sees who is a child, never the rates', async()=>{
  const t=await setup(); await t.group({adults:1,children:1,child_rate:15000}); const d=await t.data(COORD);
  assert.equal(d.m.children,1); assert.equal(d.passengers[1].pax_type,'child'); for(const k of ['rate','child_rate','infant_rate']) assert.ok(!(k in d.g)); assert.equal(d.passengers[1].package_cost,undefined);
});
