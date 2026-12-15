// 📦 Packages Pro booking ↔ Lead, 👤 Profile and 💼 Trip Accounts (tpp-links.js), end to end on SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import {handlePackagesPro} from './packages-pro-routes.js';
import {tppSettingsPatch} from './packages-pro.js';
import {tlMethod,tlSplitName,tlTripRecord} from './tpp-links.js';
import {sqliteD1} from './umrah-test-env.js';

test('pure: payment methods, names, the Trips row', ()=>{
  assert.equal(tlMethod('UPI'),'Bank transfer'); assert.equal(tlMethod('Card'),'Card'); assert.equal(tlMethod('Other'),'Cash');
  assert.deepEqual(tlSplitName('Asha Mary Rao'),{first_name:'Asha',last_name:'Mary Rao'});
  const r=tlTripRecord({ref:'PK-00001',name:'Asha',phone:'919876543210',package_name:'Bali',depart_date:'2099-03-01',return_date:'',pax:2,total:70000,collected:20000,status:'confirmed',lead_id:'501'},{trip_code:'TRIP-0001'},'inr');
  assert.equal(r.status,'confirmed'); assert.equal(r.sell_price,70000); assert.equal(r.deposit,20000); assert.equal(r.currency,'INR');
  assert.match(r.notes,/PK-00001 · Trip ID TRIP-0001/);
  assert.equal(tlTripRecord({ref:'x',status:'cancelled'},null,'').status,'cancelled');
});

function env({trips=true, existingLead=null, tripFail=false}={}){
  const client={Id:7, industry:'travel', ta_enabled:'Yes', authentik_email:'boss@x.com', team_emails:'boss@x.com', client_name:'Sky Travels'};
  Object.assign(client,tppSettingsPatch({enabled:true},client).fields);
  const e={DB:sqliteD1()};
  const leads=[], leadPatches=[], tripCalls=[];
  const links={
    findLead:async(_e,cid,{lead_id,phone})=>existingLead&&(String(lead_id)===String(existingLead.Id)||String(phone).replace(/\D/g,'').endsWith(existingLead.Phone.slice(-9)))?existingLead:null,
    createLead:async(_e,body)=>{ leads.push(body); return 500+leads.length; },
    patchLead:async(_e,cid,id,patch)=>{ leadPatches.push({id,...patch}); },
    tripWrite:async(_e,_c,cid,method,body)=>{ if(tripFail) throw new Error('Trips HTTP 500'); if(!trips) return null; tripCalls.push({method,body}); return method==='POST'?{Id:77}:{Id:body.Id}; },
    ppEnsure:async db=>{ await db.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone_key TEXT NOT NULL DEFAULT '', lead_id INTEGER, date_of_birth TEXT NOT NULL DEFAULT '', anniversary TEXT NOT NULL DEFAULT '', family_group TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)`).run(); },
  };
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClientById:async()=>client, ensureClientColumns:async()=>{}, patchClientFields:async(_e,_id,f)=>Object.assign(client,f),
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    readTa:async(_e,_c,_id,kind)=>({packages:[{Id:12, name:'Bali Escape', destination:'Bali', nights:5, sell_price:55000, currency:'INR'}]}[kind]||[]),
    waSend:async()=>'wamid.1', links,
  };
  const call=async(method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer boss@x.com','Content-Type':'application/json'}};
    if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handlePackagesPro(new Request('https://w.test'+path,init),e,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  const q=async(sql,...a)=>((await e.DB.prepare(sql).bind(...a).all()).results)||[];
  return {client,env:e,call,q,leads,leadPatches,tripCalls};
}

test('a booking links its lead, each passenger\'s profile, and Trip Accounts (sale + receipts)', async()=>{
  const t=env();
  const d=(await t.call('POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:'2099-03-01',seats_total:6,price_adult:40000})).body.allotment;
  const bk=await t.call('POST','/packages-pro/bookings',{allotment_id:d.id,name:'Asha Rao',phone:'+91 98765 43210',adults:2,instalments:false,
    passengers:[{name:'Asha Rao',phone:'+919876543210',age:34,gender:'female',boarding_point:'Kochi',room_sharing:'twin'},{name:'Ravi Rao',age:36,gender:'male',room_sharing:'twin'}],
    advance:20000,advance_method:'UPI'});
  assert.equal(bk.status,200,JSON.stringify(bk.body));
  const id=bk.body.booking.id;
  // Lead: a new customer → a new lead, won, saved on the booking.
  assert.equal(t.leads.length,1);
  assert.deepEqual([t.leads[0].Phone,t.leads[0].Name,t.leads[0].Stage,t.leads[0].TravelStatus],['919876543210','Asha Rao','won','booking_closed']);
  assert.equal(bk.body.links.lead_id,'501');
  // Profiles: one per passenger, on the lead, grouped by the booking.
  const prof=await t.q(`SELECT * FROM pp_profiles ORDER BY id`);
  assert.deepEqual(prof.map(p=>[p.name,p.lead_id,p.family_group]),[['Asha Rao',501,'PK-00001'],['Ravi Rao',501,'PK-00001']]);
  assert.equal(prof[0].phone_key,'876543210');
  assert.equal(JSON.parse(prof[0].data_json).gender,'female');
  const px=await t.q(`SELECT name, profile_id FROM tpp_passengers ORDER BY id`);
  assert.deepEqual(px.map(p=>p.profile_id),[prof[0].id,prof[1].id]);
  // Accounts: a Trips row, its snapshot, the sale line and the advance as a receipt.
  assert.equal(t.tripCalls[0].method,'POST');
  assert.deepEqual([t.tripCalls[0].body.sell_price,t.tripCalls[0].body.deposit,t.tripCalls[0].body.status,t.tripCalls[0].body.lead_id],[80000,20000,'confirmed','501']);
  const trip=(await t.q(`SELECT * FROM tf_trips WHERE client_id=7`))[0];
  assert.equal(trip.trip_id,77); assert.equal(trip.quote_sell,80000);
  const lines=await t.q(`SELECT kind, amount, status FROM tf_lines WHERE trip_id=77`);
  assert.deepEqual(lines,[{kind:'sale',amount:80000,status:'active'}]);
  let money=await t.q(`SELECT no, kind, amount, method, ref, status FROM tf_money WHERE trip_id=77 ORDER BY id`);
  assert.deepEqual(money,[{no:'TR-00001',kind:'receipt',amount:20000,method:'Bank transfer',ref:'RC-00001',status:'posted'}]);

  // A second payment → a second receipt; voiding it cancels that receipt. No duplicates on repeat syncs.
  const p2=(await t.call('POST','/packages-pro/payments',{booking_id:id,amount:30000,method:'Cash'})).body.payment;
  money=await t.q(`SELECT amount, status FROM tf_money WHERE trip_id=77 ORDER BY id`);
  assert.deepEqual(money.map(m=>m.amount),[20000,30000]);
  assert.equal((await t.call('DELETE','/packages-pro/payments',{id:p2.id,reason:'typo'})).status,200);
  money=await t.q(`SELECT amount, status FROM tf_money WHERE trip_id=77 ORDER BY id`);
  assert.deepEqual(money.map(m=>m.status),['posted','cancelled']);
  assert.equal(t.tripCalls.filter(c=>c.method==='POST').length,1,'one Trips row only');
  assert.equal(t.tripCalls.at(-1).body.deposit,20000);

  // A passenger added later gets a profile; a returning traveller (same mobile + name) reuses theirs.
  const add=(await t.call('POST','/packages-pro/passengers',{booking_id:id,name:'Asha Rao',phone:'9876543210',age:34,gender:'female'})).body.passenger;
  assert.equal(add.profile_id,prof[0].id,'the same traveller → the same profile');
  assert.equal((await t.q(`SELECT COUNT(*) n FROM pp_profiles`))[0].n,2);
  // The departure desk shows the links.
  const det=(await t.call('GET',`/packages-pro/departure?id=${d.id}`)).body;
  assert.equal(det.bookings[0].lead_id,'501'); assert.equal(det.bookings[0].trip_id,77);
  assert.ok(det.passengers.every(p=>p.profile_id>0));
  // Cancelling the booking: the trip follows and its sale line is cancelled.
  assert.equal((await t.call('POST','/packages-pro/bookings/action',{id,action:'cancel'})).status,200);
  assert.equal(t.tripCalls.at(-1).body.status,'cancelled');
  assert.equal((await t.q(`SELECT status FROM tf_lines WHERE trip_id=77`))[0].status,'cancelled');
});

test('an existing lead is reused and marked won; no Trips table → no accounts link, booking still made', async()=>{
  const t=env({trips:false, existingLead:{Id:42, ClientId:7, Phone:'919811112222', Stage:'quoted'}});
  const d=(await t.call('POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:'2099-03-01',seats_total:6,price_adult:40000})).body.allotment;
  const bk=await t.call('POST','/packages-pro/bookings',{allotment_id:d.id,name:'Joy',phone:'9811112222',adults:1,instalments:false,passengers:[{name:'Joy'}]});
  assert.equal(bk.status,200);
  assert.equal(t.leads.length,0);
  assert.deepEqual(t.leadPatches.map(p=>[p.id,p.Stage]),[[42,'won']]);
  assert.equal(bk.body.links.lead_id,'42');
  assert.equal(bk.body.links.accounts,null);
  assert.equal((await t.q(`SELECT lead_id FROM tpp_bookings`))[0].lead_id,'42');
});

test('a link that fails is kept on the booking and never blocks it; a walk-in with no phone makes no lead', async()=>{
  const t=env({tripFail:true});
  const d=(await t.call('POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:'2099-03-01',seats_total:6,price_adult:40000})).body.allotment;
  const r=await t.call('POST','/packages-pro/bookings',{allotment_id:d.id,name:'Walk-in',adults:1,instalments:false,passengers:[{name:'Walk-in'}]});
  assert.equal(r.status,200);
  assert.equal(r.body.links.lead_id,'');
  assert.equal(t.leads.length,0);
  const det=(await t.call('GET',`/packages-pro/departure?id=${d.id}`)).body;
  assert.match(det.bookings[0].link_errors.accounts,/Trips HTTP 500/);
  assert.equal(det.passengers[0].profile_id>0,true,'the profile link still works');
});
