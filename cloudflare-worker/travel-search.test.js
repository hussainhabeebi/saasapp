// 🔎 Travel workspace search (travel-search.js) on a real SQLite D1 stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {travelSearch} from './travel-search.js';
import {nccSave,nccLatest} from './nc-read-copy.js';
import {umrahTestEnv} from './umrah-test-env.js';

test('search: trips (saved copy), Umrah bookings / travellers / visas and Travellers profiles; only this account', async ()=>{
  const {call,env,client}=umrahTestEnv({umrah_ops_enabled:'Yes', ta_enabled:'Yes', ta_table_ids:JSON.stringify({bookings:'mTrips'})});
  const d=(await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:'2027-02-01',rate_adult:800,buses:[{allocated:20}]})).body.departure;
  const bus=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.id}`)).body.buses[0];
  const bk=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:d.id,bus_id:bus.id,main_name:'Fathima Sooppy',main_phone:'+974 5531 3411',passengers:[{full_name:'FATHIMA SOOPPY',passport_no:'AH329428',relationship:'main'},{full_name:'RASHID KOOTTAKKAL',passport_no:'BD886666'}]})).body.booking;
  const v=(await call('sales@x.com','POST','/umrah-ops/visas',{visa_type:'Saudi Umrah',price:450,applicants:[{full_name:'Zuhara Usman',passport_no:'AN708990'}]})).body.visas[0];
  // The Trips list someone opened earlier, saved by the passthrough.
  await nccSave(env,7,'api/v2/tables/mTrips/records?where=(client_id,eq,7)&limit=500',JSON.stringify({list:[{Id:41,client_name:'Jafar Sathik',client_phone:'+974 7151 0643',destination:'Baku',status:'quoted'}]}));
  await nccSave(env,8,'api/v2/tables/mTrips/records?where=(client_id,eq,8)&limit=500',JSON.stringify({list:[{Id:99,client_name:'Other Account Jafar',status:'quoted'}]}));
  const s=q=>travelSearch(env,7,client,q,{nccLatest});
  const g=(r,k)=>r.groups.find(x=>x.key===k)?.items||[];
  // Trip by name and by phone digits.
  assert.deepEqual(g(await s('jafar'),'trips').map(i=>i.open),[{page:'tvtrips',kind:'trip',id:41}]);
  assert.equal(g(await s('7151 0643'),'trips').length,1);
  // Umrah: booking ref, main contact phone, a traveller's passport.
  assert.deepEqual(g(await s(bk.ref),'umrah').map(i=>i.open.id),[bk.id]);
  assert.deepEqual(g(await s('55313411'),'umrah').map(i=>i.open.id),[bk.id]);
  const byPp=await s('bd886666');
  assert.equal(g(byPp,'umrah')[0].title,'RASHID KOOTTAKKAL');
  // Visa by ref and by passport; the Travellers profile (auto-created) by passport — number masked.
  assert.deepEqual(g(await s(v.ref),'visas')[0].open,{page:'tvumrahops',kind:'visa',id:v.id,ref:v.ref});
  assert.equal(g(await s('AN708990'),'visas').length,1);
  const tr=g(byPp,'travellers');
  assert.equal(tr[0].title,'RASHID KOOTTAKKAL'); assert.equal(tr[0].open.page,'profiles'); assert.ok(!JSON.stringify(tr).includes('BD886666'));
  // Short queries return nothing; another account's rows never show.
  assert.deepEqual((await s('a')).groups,[]);
  assert.deepEqual((await s('Other Account')).groups,[]);
});
