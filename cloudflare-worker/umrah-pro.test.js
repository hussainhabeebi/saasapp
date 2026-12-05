// 🧰 Umrah Pro tools (Phase 3): MRZ checks, seat maps, WhatsApp automation, alerts and analytics —
// pure rules (umrah-pro.js) and the routes on SQLite (umrah-pro-routes.js via handleUmrahOps).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mrzCheckDigit,mrzParse,upMergePassport,upCheckVisa,upSeatLayout,upValidateSeats,upAutoSeat,upPhone,upWaMessage,upWaConfig,upMedian} from './umrah-pro.js';
import {upRunReminders} from './umrah-pro-routes.js';
import {umrahTestEnv} from './umrah-test-env.js';

// ICAO 9303 specimen passport.
const L1='P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<';
const L2='L898902C36UTO7408122F1204159ZE184226B<<<<<10';

test('MRZ: check digits, parsing, and tampering is caught', ()=>{
  assert.equal(mrzCheckDigit('L898902C3'),6);
  assert.equal(mrzCheckDigit('740812'),2);
  const m=mrzParse(L1,L2);
  assert.equal(m.valid,true);
  assert.deepEqual([m.fields.full_name,m.fields.passport_no,m.fields.dob,m.fields.gender,m.fields.passport_expiry],['ANNA MARIA ERIKSSON','L898902C3','1974-08-12','female','2012-04-15']);
  const bad=mrzParse(L1,L2.replace('L898902C3','L898902C8'));
  assert.equal(bad.valid,false); assert.equal(bad.checks.passport_no,false);
  assert.equal(mrzParse('X'+L1.slice(1),L2),null);
});

test('passport reading: MRZ-verified fields win over the AI text, and an expired passport is flagged', ()=>{
  const r=upMergePassport({full_name:'Anna Erikson',passport_no:'L898902CB',dob:'1974-08-12',passport_expiry:'2012-04-15',mrz_line1:L1,mrz_line2:L2},'2026-11-28');
  assert.equal(r.fields.passport_no,'L898902C3'); assert.equal(r.verified.passport_no,true);
  assert.equal(r.fields.full_name,'ANNA MARIA ERIKSSON');
  assert.ok(r.warnings.some(w=>/expired/.test(w)));
  const noMrz=upMergePassport({full_name:'X Y',passport_no:'A1'});
  assert.equal(noMrz.mrz_found,false); assert.deepEqual(noMrz.verified,{});
  const v=upCheckVisa({visa_number:'6012345678',passport_no:'Z999',valid_until:'2099-01-01'},{passport_no:'Z123'});
  assert.ok(v.warnings.some(w=>/does not match/.test(w)));
});

test('seat maps: 2+2 / 2+1 layout, partner seats, validation, families seated together', ()=>{
  const L=upSeatLayout({capacity:45,allocated:40,bus_type:'standard'});
  assert.equal(L.rows.length,12); assert.equal(L.rows[0].length,4);
  assert.equal(L.rows[10].filter(s=>s.partner).length,4);       // seats 41–44
  assert.equal(upSeatLayout({capacity:25,bus_type:'vip'}).perRow,3);
  const pax=[{id:1},{id:2},{id:3}];
  assert.match(upValidateSeats({capacity:45,allocated:40},pax,[{passenger_id:1,seat_no:41}]).error,/not one of your 40/);
  assert.match(upValidateSeats({capacity:45,allocated:40},pax,[{passenger_id:1,seat_no:5},{passenger_id:2,seat_no:5}]).error,/two travellers/);
  assert.ok(upValidateSeats({capacity:45,allocated:40},pax,[{passenger_id:1,seat_no:5},{passenger_id:2,seat_no:''}]).ok);
  // Seat 2 is taken, so a family of three gets 3–5 together; a lap infant gets no seat.
  const out=upAutoSeat({capacity:45,allocated:45},[[{id:10},{id:11},{id:12},{id:13,needs_seat:false}],[{id:20}]],{99:2});
  assert.deepEqual([out[10],out[11],out[12],out[13],out[20]],[3,4,5,undefined,1]);
});

test('WhatsApp: phone numbers, template vs text messages', ()=>{
  assert.equal(upPhone('5550 1234'),'97455501234');
  assert.equal(upPhone('+974 5550 1234'),'97455501234');
  assert.equal(upPhone('00919876543210'),'919876543210');
  assert.equal(upPhone('12'),'');
  const cfg=upWaConfig({enabled:true,events:{payment_receipt:{on:true,template:'umrah_receipt',params:'{name}, {amount}'}}});
  assert.deepEqual(upWaMessage(cfg.events.payment_receipt,{name:'Ali',amount:'QAR 1,000'},'97455501234').template.components[0].parameters.map(p=>p.text),['Ali','QAR 1,000']);
  assert.equal(upWaMessage(cfg.events.visa_received,{name:'Ali',visa_type:'Saudi Umrah',visa_number:'9',agency:'Al Q'},'974').text.body.startsWith('Assalamu alaikum Ali, your Saudi Umrah visa is ready (no. 9)'),true);
  assert.equal(upMedian([5,1,3]),3); assert.equal(upMedian([]),null);
});

/* ── routes ── */
async function setup(){
  const sent=[];
  const t=umrahTestEnv({umrah_ops_enabled:'Yes',client_name:'Al Test'},{
    waSend:async(env,c,cid,body)=>{ sent.push(body); if(body.to==='97400000000') throw new Error('Recipient not on WhatsApp'); return 'wamid.'+sent.length; },
    gemini:async(env,mime,b64,prompt)=>/passport data page/.test(prompt)?JSON.stringify({full_name:'Anna Erikson',passport_no:'L898902CB',mrz_line1:L1,mrz_line2:L2}):'{"visa_number":"6012345678","passport_no":"L898902C3","valid_until":"2099-01-01"}',
  });
  assert.equal((await t.call('boss@x.com','PUT','/umrah-ops/settings',{pro_enabled:true})).body.pro_enabled,true);
  const {body:d}=await t.call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:new Date(Date.now()+2*86400000).toISOString().slice(0,10),rate_adult:500,visa_rate:0,buses:[{allocated:40}],ameer_name:'Ameer Ali',ameer_phone:'+97433330000',depart_time:'08:00'});
  const dep=(await t.call('ops@x.com','GET',`/umrah-ops/departure?id=${d.departure.id}`)).body;
  return {...t, sent, dep:dep.departure, bus:dep.buses[0]};
}

test('pro switch: separate, needs Umrah Ops, off with Ops', async ()=>{
  const t=umrahTestEnv({umrah_ops_enabled:'Yes'});
  assert.equal((await t.call('boss@x.com','GET','/umrah-ops/pro/alerts')).status,403);
  assert.equal((await t.call('acc@x.com','PUT','/umrah-ops/settings',{pro_enabled:true})).status,403);
  assert.equal((await t.call('boss@x.com','PUT','/umrah-ops/settings',{pro_enabled:true})).status,200);
  await t.call('boss@x.com','PUT','/umrah-ops/settings',{enabled:false});
  assert.equal(t.client.umrah_pro_enabled,'No');
});

test('seat map: auto-seat a family together, save, and refuse a partner seat', async ()=>{
  const {call,bus,dep}=await setup();
  await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,passengers:[{full_name:'A',passport_no:'A1'},{full_name:'B',passport_no:'A2'},{full_name:'Baby',passport_no:'A3',pax_type:'infant'}]});
  const auto=(await call('sales@x.com','POST','/umrah-ops/pro/seats/auto',{bus_id:bus.id})).body.assignments;
  const vals=Object.values(auto).sort(); assert.deepEqual(vals,[1,2]);
  const save=await call('sales@x.com','POST','/umrah-ops/pro/seats',{bus_id:bus.id,assignments:Object.entries(auto).map(([id,s])=>({passenger_id:Number(id),seat_no:s}))});
  assert.equal(save.body.changed,2);
  const m=(await call('ops@x.com','GET',`/umrah-ops/pro/seats?bus_id=${bus.id}`)).body;
  assert.equal(m.layout.allocated,40); assert.deepEqual(m.passengers.map(p=>p.seat_no),['1','2','']);
  assert.equal((await call('sales@x.com','POST','/umrah-ops/pro/seats',{bus_id:bus.id,assignments:[{passenger_id:m.passengers[0].id,seat_no:42}]})).status,400);
  // The seat shows on the manifest's seat list.
  const seats=(await call('ops@x.com','GET',`/umrah-ops/export?departure_id=${dep.id}&kind=seats`)).body;
  assert.equal(seats.rows[0][1],'1');
});

test('scan: passport read with MRZ check; visa read against the application', async ()=>{
  const {call,env,deps}=await setup();
  const {handleUmrahOps}=await import('./umrah-ops-routes.js');
  const res=await handleUmrahOps(new Request('https://w.test/umrah-ops/pro/scan?kind=passport',{method:'POST',headers:{Authorization:'Bearer sales@x.com','Content-Type':'image/jpeg'},body:new Uint8Array([1,2,3])}),env,deps);
  const r=await res.json();
  assert.equal(r.fields.passport_no,'L898902C3'); assert.equal(r.verified.passport_no,true); assert.equal(r.mrz_valid,true);
  const v=(await call('sales@x.com','POST','/umrah-ops/visas',{visa_type:'Saudi Umrah',price:450,full_name:'Anna',passport_no:'L898902C3'})).body.visas[0];
  await handleUmrahOps(new Request(`https://w.test/umrah-ops/visas/file?id=${v.id}`,{method:'PUT',headers:{Authorization:'Bearer ops@x.com','Content-Type':'application/pdf'},body:new Uint8Array([37,80,68,70])}),env,deps);
  const vr=await call('ops@x.com','POST',`/umrah-ops/pro/scan?kind=visa&visa_id=${v.id}`,{});
  assert.equal(vr.body.fields.visa_number,'6012345678'); assert.equal(vr.body.passport_match,true);
});

test('WhatsApp automation: only with consent, once per event, reminders, failures logged', async ()=>{
  const {call,env,client,sent,bus,dep,deps}=await setup();
  assert.equal((await call('sales@x.com','PUT','/umrah-ops/pro/wa',{config:{enabled:true}})).status,403);
  await call('boss@x.com','PUT','/umrah-ops/pro/wa',{config:{enabled:true,events:{payment_receipt:{on:true},visa_received:{on:true},departure_reminder:{on:true,days:2},balance_reminder:{on:true,days:7,template:'balance_due',params:'{name},{balance}'}}}});
  const yes=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,main_phone:'5550 1234',wa_consent:true,passengers:[{full_name:'Ali',passport_no:'P1',visa_need:'required'}]})).body.booking;
  const no=(await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,main_phone:'5550 9999',passengers:[{full_name:'Omar',passport_no:'P2'}]})).body.booking;
  await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:yes.id,amount:100,method:'Cash'});
  await call('sales@x.com','POST','/umrah-ops/payments',{target_type:'booking',target_id:no.id,amount:100,method:'Cash'});
  assert.equal(sent.length,1); assert.equal(sent[0].to,'97455501234'); assert.match(sent[0].text.body,/received QAR 100 for booking UB-000001/);
  // Visa received → one message.
  const v=(await call('ops@x.com','GET','/umrah-ops/visas')).body.visas.find(x=>x.booking_id===yes.id);
  await call('ops@x.com','POST','/umrah-ops/visas/status',{id:v.id,status:'received',visa_number:'V1'});
  assert.equal(sent.length,2); assert.match(sent[1].text.body,/visa is ready \(no\. V1\)/);
  // Daily run: departure in 2 days → reminder; balance → template; run twice, sends once.
  const r1=await upRunReminders(env,client,7,deps.waSend,'QAR');
  const r2=await upRunReminders(env,client,7,deps.waSend,'QAR');
  assert.deepEqual([r1.sent,r2.sent],[2,0]);
  assert.ok(sent.some(m=>m.type==='template'&&m.template.name==='balance_due'));
  assert.ok(sent.some(m=>m.type==='text'&&/Ameer: Ameer Ali/.test(m.text.body)));
  // A failed send is logged and shows as an alert.
  await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,main_phone:'+974 0000 0000',wa_consent:true,passengers:[{full_name:'Zed',passport_no:'P3'}]});
  await upRunReminders(env,client,7,deps.waSend,'QAR');
  const log=(await call('boss@x.com','GET','/umrah-ops/pro/wa/log')).body.log;
  assert.ok(log.some(l=>l.status==='failed'&&/not on WhatsApp/.test(l.error)));
  const alerts=(await call('ops@x.com','GET','/umrah-ops/pro/alerts')).body.alerts;
  assert.ok(alerts.some(a=>/failed this week/.test(a.text)));
  assert.ok(alerts.some(a=>/own passengers/.test(a.text)));
  assert.ok(alerts.some(a=>/with a balance/.test(a.text)));
});

test('ID cards and analytics', async ()=>{
  const {call,dep,bus}=await setup();
  await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.id,bus_id:bus.id,main_phone:'55501234',source:'Walk-in',passengers:[{full_name:'Ali',passport_no:'P1',nationality:'Indian'},{full_name:'Sara',passport_no:'P2'}]});
  const cards=(await call('ops@x.com','GET',`/umrah-ops/pro/idcards?departure_id=${dep.id}`)).body;
  assert.equal(cards.cards.length,2); assert.equal(cards.departure.ameer,'Ameer Ali'); assert.equal(cards.cards[0].emergency,'55501234');
  const a=(await call('boss@x.com','GET','/umrah-ops/pro/analytics')).body;
  assert.equal(a.kpis.pax,2); assert.equal(a.kpis.occupancy,5); assert.deepEqual(a.source_mix,[{key:'Walk-in',value:1}]);
  assert.equal((await call('sales@x.com','GET','/umrah-ops/pro/analytics')).status,403);
});
