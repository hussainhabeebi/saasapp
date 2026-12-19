import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { tiPhoneCountry, tiFormatPhone, tiAirportCountry, tiCustomerCode, tiTravelDate, tiParseDayRange, tiApplyMessage, tiAwaitingReply,
  tiUpsert, tiRecordMessage, tiRecordFare, tiCountrySummary, tiCountryList, tiAddFollowup, tiRunDueFollowups, tiListFollowups, tiUpdateFollowup, tiSyncClient, tiFieldsFromLead, tiGet } from './travel-insights.js';

class St{ constructor(db,sql,a=[]){this.db=db;this.sql=sql;this.a=a;} bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.a);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.a)||null;} async all(){return {results:this.db.prepare(this.sql).all(...this.a)};} }
const mkEnv=()=>{ const db=new DatabaseSync(':memory:'); return {DB:{prepare:s=>new St(db,s)}}; };

test('phone country from the dialling code',()=>{
  assert.equal(tiPhoneCountry('+971 50 123 4567').iso,'AE');
  assert.equal(tiPhoneCountry('966512345678').name,'Saudi Arabia');
  assert.equal(tiPhoneCountry('919876543210').iso,'IN');
  assert.equal(tiPhoneCountry('0097455512345').iso,'QA');
  assert.equal(tiPhoneCountry('12').iso,'');
  assert.equal(tiFormatPhone('971501234567'),'+971 50 123 4567');
  assert.equal(tiFormatPhone('919876543210'),'+91 98765 43210');
});

test('destination country from the airport',()=>{
  assert.equal(tiAirportCountry('JED').name,'Saudi Arabia');
  assert.equal(tiAirportCountry('dxb').iso,'AE');
  assert.equal(tiAirportCountry('CCJ').iso,'IN');
  assert.equal(tiAirportCountry('ZZZ').iso,'');
});

test('customer code',()=>{
  assert.equal(tiCustomerCode(12,'AE'),'LV-AE-00012');
  assert.equal(tiCustomerCode(3,'','trv'),'TRV-XX-00003');
});

test('travel date: a range is shown as its start date',()=>{
  assert.deepEqual(tiTravelDate({depart:'2027-01-05',ret:'2027-01-10'}),{travel_date:'2027-01-05',return_date:'2027-01-10'});
  assert.deepEqual(tiTravelDate({depart:'2027-01-05'}),{travel_date:'2027-01-05',return_date:''});
  const now=new Date('2026-12-09T08:00:00Z');
  assert.deepEqual(tiParseDayRange('need ticket 5th to 10th',now),{from:'2027-01-05',to:'2027-01-10'});
  assert.deepEqual(tiParseDayRange('15 to 20',now),{from:'2026-12-15',to:'2026-12-20'});
  assert.deepEqual(tiParseDayRange('5-10 Jan',now),{from:'2027-01-05',to:'2027-01-10'});
  assert.deepEqual(tiParseDayRange('28th dec to 3rd jan',now),{from:'2026-12-28',to:'2027-01-03'});
  assert.equal(tiParseDayRange('call me at 9876543210',now),null);
});

test('message times and first reply',()=>{
  let r={};
  r=tiApplyMessage(r,'in','2026-12-09T10:00:00Z');
  assert.equal(tiAwaitingReply(r),true);
  r=tiApplyMessage(r,'out','2026-12-09T10:15:00Z');
  assert.equal(r.first_reply_secs,900);
  assert.equal(tiAwaitingReply(r),false);
  r=tiApplyMessage(r,'out','2026-12-09T11:00:00Z');
  assert.equal(r.first_reply_at,'2026-12-09T10:15:00Z');
  assert.equal(r.msgs_out,2);
});

test('D1: enquiry rows, same customer keeps code, lowest fare, country analytics',async()=>{
  const env=mkEnv();
  const a=await tiUpsert(env,7,101,{origin:'CCJ',destination:'JED'},{phone:'+971501234567',createdAt:'2026-12-01T09:00:00Z'});
  assert.equal(a.customer_code,'LV-AE-00001');
  assert.equal(a.dest_iso,'SA'); assert.equal(a.route,'CCJ → JED');
  const b=await tiUpsert(env,7,102,{},{phone:'971501234567',createdAt:'2026-12-02T09:00:00Z'});
  assert.equal(b.customer_code,'LV-AE-00001');
  const c=await tiUpsert(env,7,103,{destination:'DXB'},{phone:'+919876543210',createdAt:'2026-12-02T10:00:00Z'});
  assert.equal(c.customer_code,'LV-IN-00002');
  await tiRecordFare(env,7,101,1200,'AED','Air India');
  await tiRecordFare(env,7,101,1500,'AED','IndiGo');
  assert.equal((await tiRecordFare(env,7,101,1100,'aed','Flydubai')).lowest_fare,1100);
  await tiRecordMessage(env,7,101,'in','2026-12-01T09:00:00Z');
  await tiRecordMessage(env,7,101,'out','2026-12-01T09:05:00Z');
  const s=await tiCountrySummary(env,7,{from:'2026-12-01',to:'2026-12-09'});
  assert.equal(s.total,3);
  assert.deepEqual(s.countries.map(x=>[x.iso,x.enquiries]),[['AE',2],['IN',1]]);
  assert.equal(s.countries[0].avg_reply_secs,300);
  const d=await tiCountrySummary(env,7,{from:'2026-12-01',to:'2026-12-09',by:'destination'});
  assert.deepEqual(d.countries.map(x=>x.iso).sort(),['','AE','SA']);
  const l=await tiCountryList(env,7,{country:'AE',day:'2026-12-02'});
  assert.equal(l.count,1); assert.equal(l.rows[0].lead_id,102); assert.equal(l.rows[0].phone_display,'+971 50 123 4567');
  // Another client sees nothing.
  assert.equal((await tiCountrySummary(env,8,{from:'2026-12-01',to:'2026-12-09'})).total,0);
});

test('D1: follow-ups are reminded once when due',async()=>{
  const env=mkEnv();
  assert.ok((await tiAddFollowup(env,7,101,{due_at:''})).error);
  const f=await tiAddFollowup(env,7,101,{due_at:'2026-12-09T10:00:00Z',note:'Call back with fares'},'a@x.com');
  await tiAddFollowup(env,7,102,{due_at:'2026-12-10T10:00:00Z'},'a@x.com');
  const sent=[];
  const deps={notify:async r=>sent.push(r.id)};
  assert.equal((await tiRunDueFollowups(env,deps,new Date('2026-12-09T10:01:00Z'))).sent,1);
  assert.equal((await tiRunDueFollowups(env,deps,new Date('2026-12-09T10:02:00Z'))).sent,0);
  assert.deepEqual(sent,[f.id]);
  await tiUpdateFollowup(env,7,f.id,{status:'done'});
  assert.equal((await tiListFollowups(env,7,{status:'scheduled'})).length,1);
});

test('sync: Fast Leads + WhatsApp messages + quotes → enquiry rows, incrementally',async()=>{
  const env=mkEnv(); const db=env.DB;
  const ex=s=>db.prepare(s).run();
  await ex(`CREATE TABLE leads_d1 (id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, phone TEXT, conv_id TEXT, stage TEXT, owner TEXT, created_at TEXT, updated_at TEXT, data_json TEXT NOT NULL DEFAULT '{}')`);
  await ex(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT, sender_type TEXT, sender_name TEXT, kind TEXT)`);
  await ex(`CREATE TABLE live_travel_quotes (client_id INTEGER, lead_id TEXT, total_amount REAL, currency TEXT, quote_ref TEXT, updated_at TEXT)`);
  const data=JSON.stringify({Name:'Rashid',EnquiryType:'Air Ticket',TravelRoute:'Calicut → Jeddah',TravelTrips:JSON.stringify([{id:'a',route:'Calicut → Jeddah',depart:'2099-01-05',ret:'2099-01-10'}])});
  await db.prepare(`INSERT INTO leads_d1 VALUES (501,7,'971501234567','','New','a@x.com','2026-12-08T09:00:00Z','2026-12-08T09:05:00Z',?)`).bind(data).run();
  await db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,ts,sender_type,sender_name,kind) VALUES (501,7,'user','2026-12-08T09:00:00Z','customer','','text'),(501,7,'assistant','2026-12-08T09:00:05Z','bot','','text'),(501,7,'assistant','2026-12-08T09:20:00Z','agent','Asha','text')`).run();
  await db.prepare(`INSERT INTO live_travel_quotes VALUES (7,'501',950,'AED','Q1','2026-12-08T10:00:00Z')`).run();
  const deps={routeCodes:t=>/calicut/i.test(t)&&/jeddah/i.test(t)?{origin:'CCJ',destination:'JED'}:null};
  const r=await tiSyncClient(env,7,deps);
  assert.deepEqual(r,{leads:1,messages:3,fares:1});
  const row=await tiGet(env,7,501);
  assert.equal(row.customer_code,'LV-AE-00001'); assert.equal(row.name,'Rashid');
  assert.equal(row.dest_iso,'SA'); assert.equal(row.travel_date,'2099-01-05'); assert.equal(row.return_date,'2099-01-10');
  assert.equal(row.first_reply_secs,5); assert.equal(row.last_agent_name,'Asha'); assert.equal(row.lowest_fare,950);
  // Second pass: nothing new → nothing done.
  assert.deepEqual(await tiSyncClient(env,7,deps),{leads:0,messages:0,fares:0});
  await db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,ts,sender_type,kind) VALUES (501,7,'user','2026-12-08T11:00:00Z','customer','text')`).run();
  assert.equal((await tiSyncClient(env,7,deps)).messages,1);
  assert.equal((await tiGet(env,7,501)).msgs_in,2);
});

import { tiHandleRoute } from './travel-insights-routes.js';
test('routes: travel accounts only, teammates see their own enquiries, CSV export, follow-ups',async()=>{
  const env=mkEnv();
  const json=(b,st=200)=>new Response(JSON.stringify(b),{status:st,headers:{'Content-Type':'application/json'}});
  const mk=(email,industry='travel')=>({json, requireSession:async()=>({cid:7,email}), getClientById:async()=>({Id:7,industry,authentik_email:'boss@x.com'}),
    isTravel:c=>c.industry==='travel', seesAll:(c,e)=>e==='boss@x.com', routeCodes:()=>null, bucket:()=>null});
  const call=async(deps,method,path,body)=>{ const r=await tiHandleRoute(new Request('https://w'+path,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}),env,deps); return {status:r.status, ct:r.headers.get('Content-Type'), body:await r.text()}; };
  assert.equal((await call(mk('boss@x.com','real_estate'),'GET','/travel-insights/countries')).status,403);
  await tiUpsert(env,7,1,{owner:'a@x.com'},{phone:'971501234567',createdAt:new Date().toISOString()});
  await tiUpsert(env,7,2,{owner:'b@x.com'},{phone:'919876543210',createdAt:new Date().toISOString()});
  const boss=mk('boss@x.com'), a=mk('a@x.com');
  assert.equal(JSON.parse((await call(boss,'GET','/travel-insights/countries')).body).total,2);
  assert.equal((await call(a,'GET','/travel-insights/countries')).status,403);
  assert.deepEqual(JSON.parse((await call(a,'GET','/travel-insights/list')).body).rows.map(r=>r.lead_id),[1]);
  assert.equal((await call(a,'PATCH','/travel-insights/profile',{lead_id:2,saved:true})).status,403);
  const p=JSON.parse((await call(a,'PATCH','/travel-insights/profile',{lead_id:1,saved:true,lowest_fare:'990',fare_currency:'aed'})).body).profile;
  assert.equal(p.saved,1); assert.equal(p.lowest_fare,990); assert.equal(p.fare_currency,'AED');
  const csv=await call(boss,'GET','/travel-insights/list?format=csv');
  assert.match(csv.ct,/text\/csv/); assert.match(csv.body,/LV-AE-00001/); assert.match(csv.body,/Not Saved/);
  const f=JSON.parse((await call(a,'POST','/travel-insights/followups',{lead_id:1,due_at:'2099-01-01T10:00:00Z',note:'x'})).body).followup;
  assert.ok(f.id);
  assert.equal(JSON.parse((await call(a,'PATCH',`/travel-insights/followups/${f.id}`,{status:'done'})).body).followup.status,'done');
});
