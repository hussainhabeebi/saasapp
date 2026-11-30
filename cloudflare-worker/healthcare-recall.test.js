// Healthcare post-visit follow-ups and patient campaigns (healthcare-recall.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hrAddDays, hrDaysBetween, hrRecallDays, hrPlanRecall, hrFill, hrNormalizeSettings, hrInSendWindow, hrLocalParts,
  hrTemplateValues, hrAudience, hrNormalizeFilters, hrHandleRoute, hrOnAppointmentChange, hrOnAppointmentDelete, hrRunForAllClients,
  HR_DEFAULTS } from './healthcare-recall.js';
import { sqliteD1 } from './umrah-test-env.js';

test('dates: add days across months and years, days between', ()=>{
  assert.equal(hrAddDays('2026-11-30', 30), '2026-12-30');
  assert.equal(hrAddDays('2026-12-15', 40), '2027-01-24');
  assert.equal(hrAddDays('bad', 30), '');
  assert.equal(hrDaysBetween('2026-11-30', '2027-01-09'), 40);
});

test('interval: service override wins, -1 switches it off, 0 uses the account default', ()=>{
  const s={default_days:30};
  assert.equal(hrRecallDays({recall_days:0}, s), 30);
  assert.equal(hrRecallDays({recall_days:40}, s), 40);
  assert.equal(hrRecallDays({recall_days:-1}, s), 0);
  assert.equal(hrRecallDays(null, s), 30);
});

test('plan: only completed visits with a phone, only when switched on, never earlier than the interval', ()=>{
  const on={enabled:1, default_days:30};
  const appt={status:'completed', patient_phone:'+91 98470 00000', appointment_date:'2026-11-30'};
  assert.deepEqual(hrPlanRecall(appt, {recall_days:40}, on), {days:40, due_date:'2027-01-09'});
  assert.deepEqual(hrPlanRecall(appt, null, on), {days:30, due_date:'2026-12-30'});
  assert.equal(hrPlanRecall({...appt, status:'confirmed'}, null, on), null);
  assert.equal(hrPlanRecall(appt, null, {...on, enabled:0}), null);
  assert.equal(hrPlanRecall({...appt, patient_phone:''}, null, on), null);
  assert.equal(hrPlanRecall(appt, {recall_days:-1}, on), null);
});

test('settings are clamped and defaulted', ()=>{
  const s=hrNormalizeSettings({enabled:true, default_days:9999, send_start:20, send_end:5, template_vars:9});
  assert.equal(s.enabled, 1); assert.equal(s.default_days, 365); assert.equal(s.send_start, 20); assert.equal(s.send_end, 21);
  assert.equal(s.template_vars, 4); assert.equal(s.message, HR_DEFAULTS.message);
  assert.equal(hrNormalizeSettings({}).default_days, 30);
});

test('message placeholders fill, and a missing name reads "there"', ()=>{
  assert.equal(hrFill('Hi {name}, {days} days since {service}.', {name:'Anu', days:40, service:'Panchakarma'}), 'Hi Anu, 40 days since Panchakarma.');
  assert.equal(hrFill('Hi {name}, see {doctor} .', {}), 'Hi there, see.');
});

test('send window uses the clinic time zone', ()=>{
  const t=Date.parse('2026-11-30T04:00:00Z'); // 09:30 in Kolkata, 08:00 in Dubai
  assert.equal(hrLocalParts(t, 'Asia/Kolkata').hour, 9);
  assert.equal(hrInSendWindow(t, 'Asia/Kolkata', 9, 20), true);
  assert.equal(hrInSendWindow(t, 'Asia/Dubai', 9, 20), false);
});

test('template values follow the documented order and count', ()=>{
  const r={patient_name:'Anu', service_name:'Panchakarma', doctor_name:'Dr. Nair', visit_date:'2026-11-30'};
  assert.deepEqual(hrTemplateValues(r, 2), ['Anu','Panchakarma']);
  assert.deepEqual(hrTemplateValues(r, 4), ['Anu','Panchakarma','Dr. Nair','2026-11-30']);
  assert.deepEqual(hrTemplateValues({}, 1), ['Patient']);
});

const visits=[
  {patient_name:'Anu', patient_phone:'+91 90000 00001', appointment_date:'2026-09-01', status:'completed', service_id:1, doctor_id:10, service_name:'Panchakarma', service_department_id:100, doctor_department_id:100},
  {patient_name:'Anu', patient_phone:'919000000001', appointment_date:'2026-10-20', status:'completed', service_id:2, doctor_id:11, service_name:'Abhyanga', service_department_id:200, doctor_department_id:200},
  {patient_name:'Babu', patient_phone:'919000000002', appointment_date:'2026-08-10', status:'completed', service_id:1, doctor_id:10, service_name:'Panchakarma', service_department_id:100, doctor_department_id:100},
  {patient_name:'Babu', patient_phone:'919000000002', appointment_date:'2026-12-05', status:'confirmed', service_id:1, doctor_id:10, service_name:'Panchakarma', service_department_id:100, doctor_department_id:100},
  {patient_name:'Chitra', patient_phone:'919000000003', appointment_date:'2026-11-01', status:'cancelled', service_id:1, doctor_id:10, service_name:'Panchakarma', service_department_id:100, doctor_department_id:100},
  {patient_name:'', patient_phone:'12', appointment_date:'2026-11-01', status:'completed', service_id:1},
];
const today='2026-11-30';

test('audience: one row per phone, department match, upcoming patients skipped by default', ()=>{
  const a=hrAudience(visits, {department_id:100}, today);
  assert.deepEqual(a.map(x=>x.name), ['Anu']); // Babu has an upcoming visit, Chitra only cancelled, short phone dropped
  assert.equal(a[0].last_visit, '2026-10-20'); // latest visit overall, not only the matching one
  assert.equal(a[0].visits, 2);
  assert.deepEqual(hrAudience(visits, {department_id:100, exclude_upcoming:false}, today).map(x=>x.name).sort(), ['Anu','Babu']);
});

test('audience: "no visit for N days" looks at the latest visit', ()=>{
  // Babu's last past visit is 2026-08-10 (his December booking is still ahead).
  assert.deepEqual(hrAudience(visits, {no_visit_days:60, exclude_upcoming:false}, today).map(x=>x.name), ['Babu']);
  assert.deepEqual(hrAudience(visits, {no_visit_days:30, exclude_upcoming:false}, today).map(x=>x.name), ['Anu','Babu']);
  assert.deepEqual(hrAudience(visits, {no_visit_days:60}, today).map(x=>x.name), []);
  assert.deepEqual(hrAudience(visits, {service_id:2}, today).map(x=>x.name), ['Anu']);
  assert.deepEqual(hrAudience(visits, {visited_to:'2026-09-30', exclude_upcoming:false}, today).map(x=>x.name).sort(), ['Anu','Babu']);
});

test('filters normalise junk', ()=>{
  assert.deepEqual(hrNormalizeFilters({status:'x', visited_from:'yesterday', no_visit_days:'-5'}),
    {department_id:0, service_id:0, doctor_id:0, status:'completed', visited_from:'', visited_to:'', no_visit_days:0, exclude_upcoming:true});
});

// ── Against real SQL ─────────────────────────────────────────────────────────────────────────
function setup(){
  const env={DB:sqliteD1()};
  env.DB.raw.exec(`CREATE TABLE healthcare_services (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, department_id INTEGER DEFAULT 0, status TEXT DEFAULT 'active');
    CREATE TABLE healthcare_doctors (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, department_id INTEGER DEFAULT 0);
    CREATE TABLE healthcare_appointments (id INTEGER PRIMARY KEY, client_id INTEGER, patient_name TEXT, patient_phone TEXT, service_id INTEGER, doctor_id INTEGER, appointment_date TEXT, start_time TEXT DEFAULT '10:00', status TEXT);
    INSERT INTO healthcare_services (id,client_id,name,department_id) VALUES (1,7,'Panchakarma',100),(2,7,'Consultation',100);
    INSERT INTO healthcare_doctors (id,client_id,name,department_id) VALUES (10,7,'Dr. Nair',100);`);
  const client={Id:7, client_name:'Mooss Ayurveda'};
  const sent=[];
  const deps={
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    auth:async req=>req.headers.get('Authorization')?{payload:{cid:7}, c:client}:null,
    getClientById:async()=>client, clientTz:()=>'Asia/Kolkata', reportOpsError:async()=>{},
    sendTemplate:async(env,c,phone,name,lang,values)=>{ sent.push({kind:'template',phone,name,values}); },
    sendText:async(env,c,cid,phone,text)=>{ sent.push({kind:'text',phone,text}); },
  };
  const call=async(method,path,body)=>{
    const url=new URL('https://x'+path);
    const res=await hrHandleRoute(new Request(url,{method,headers:{Authorization:'Bearer t','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}), env, url, deps);
    return {status:res.status, body:await res.json()};
  };
  return {env, deps, call, sent};
}

test('completed visit → follow-up on day 40 (service override), cancelled when un-completed', async ()=>{
  const {env, call}=setup();
  await call('PATCH','/healthcare/recall-settings',{enabled:true, default_days:30});
  env.DB.raw.exec(`UPDATE healthcare_services SET recall_days=40 WHERE id=1`);
  const row={id:1, client_id:7, patient_name:'Anu', patient_phone:'+919000000001', service_id:1, doctor_id:10, appointment_date:'2026-11-30', status:'completed'};
  const r=await hrOnAppointmentChange(env, row, {...row, status:'confirmed'});
  assert.equal(r.due_date, '2027-01-09'); assert.equal(r.days, 40); assert.equal(r.status, 'scheduled');
  const again=await hrOnAppointmentChange(env, row, row); // editing notes on a completed visit keeps it
  assert.equal(again.id, r.id);
  await hrOnAppointmentChange(env, {...row, status:'confirmed'}, row);
  const list=(await call('GET','/healthcare/recalls')).body.list;
  assert.equal(list[0].status, 'cancelled');
  await hrOnAppointmentChange(env, row, {...row, status:'confirmed'}); // completed again → back on
  assert.equal((await call('GET','/healthcare/recalls')).body.list[0].status, 'scheduled');
  await hrOnAppointmentDelete(env, row);
  assert.equal((await call('GET','/healthcare/recalls')).body.list[0].status, 'cancelled');
});

test('nothing is scheduled while Follow-ups are off', async ()=>{
  const {env, call}=setup();
  await call('GET','/healthcare/recall-settings');
  const r=await hrOnAppointmentChange(env, {id:2, client_id:7, patient_phone:'919', service_id:2, appointment_date:'2026-11-30', status:'completed'}, null);
  assert.equal(r, null);
});

test('cron sends only on the due date inside the window, uses the template, skips patients who booked again', async ()=>{
  const {env, call, sent}=setup();
  await call('PATCH','/healthcare/recall-settings',{enabled:true, default_days:30, template_name:'ayur_review', template_vars:2});
  const a={id:1, client_id:7, patient_name:'Anu', patient_phone:'+91 90000 00001', service_id:2, doctor_id:10, appointment_date:'2026-10-31', status:'completed'};
  const b={id:2, client_id:7, patient_name:'Babu', patient_phone:'919000000002', service_id:2, doctor_id:10, appointment_date:'2026-10-31', status:'completed'};
  env.DB.raw.exec(`INSERT INTO healthcare_appointments (id,client_id,patient_name,patient_phone,service_id,doctor_id,appointment_date,status) VALUES
    (1,7,'Anu','+91 90000 00001',2,10,'2026-10-31','completed'),(2,7,'Babu','919000000002',2,10,'2026-10-31','completed'),
    (3,7,'Babu','+91-9000000002',2,10,'2026-12-10','confirmed')`);
  await hrOnAppointmentChange(env, a, null); await hrOnAppointmentChange(env, b, null); // due 2026-11-30
  const {deps}=setupDeps(sent);
  await hrRunForAllClients(env, deps, Date.parse('2026-11-29T06:00:00Z')); // a day early
  assert.equal(sent.length, 0);
  await hrRunForAllClients(env, deps, Date.parse('2026-11-30T01:00:00Z')); // 06:30 local, before the window
  assert.equal(sent.length, 0);
  await hrRunForAllClients(env, deps, Date.parse('2026-11-30T06:00:00Z')); // 11:30 local
  assert.deepEqual(sent, [{kind:'template', phone:'+91 90000 00001', name:'ayur_review', values:['Anu','Consultation']}]);
  const list=(await call('GET','/healthcare/recalls')).body.list;
  assert.equal(list.find(x=>x.patient_name==='Babu').status, 'skipped');
  await hrRunForAllClients(env, deps, Date.parse('2026-11-30T07:00:00Z'));
  assert.equal(sent.length, 1); // never twice
});
function setupDeps(sent){
  return {deps:{getClientById:async()=>({Id:7, client_name:'Mooss Ayurveda'}), clientTz:()=>'Asia/Kolkata', reportOpsError:async()=>{},
    sendTemplate:async(env,c,phone,name,lang,values)=>{ sent.push({kind:'template',phone,name,values}); },
    sendText:async(env,c,cid,phone,text)=>{ sent.push({kind:'text',phone,text}); }}};
}

test('staff can move the due date, edit the wording, skip, and send now (text fallback without a template)', async ()=>{
  const {env, call, sent}=setup();
  await call('PATCH','/healthcare/recall-settings',{enabled:true, default_days:30});
  const r=await hrOnAppointmentChange(env, {id:1, client_id:7, patient_name:'Anu', patient_phone:'919000000001', service_id:1, doctor_id:10, appointment_date:'2026-11-30', status:'completed'}, null);
  let res=await call('PATCH','/healthcare/recalls',{id:r.id, due_date:'2027-01-09', message:'Hi {name}, time for your {service} review after {days} days.'});
  assert.equal(res.body.due_date, '2027-01-09'); assert.equal(res.body.days, 40);
  assert.equal((await call('PATCH','/healthcare/recalls',{id:r.id, due_date:'soon'})).status, 400);
  res=await call('PATCH','/healthcare/recalls',{id:r.id, status:'skipped'});
  assert.equal(res.body.status, 'skipped');
  res=await call('POST','/healthcare/recalls/send',{id:r.id});
  assert.equal(res.status, 200); assert.equal(res.body.recall.status, 'sent');
  assert.deepEqual(sent, [{kind:'text', phone:'919000000001', text:'Hi Anu, time for your Panchakarma review after 40 days.'}]);
  assert.equal((await call('PATCH','/healthcare/recalls',{id:r.id, due_date:'2027-02-01'})).status, 409);
});

test('backfill schedules past completed visits and brings overdue ones to today', async ()=>{
  const {env, call}=setup();
  assert.equal((await call('POST','/healthcare/recalls/backfill',{})).status, 400);
  await call('PATCH','/healthcare/recall-settings',{enabled:true, default_days:30});
  const old=hrAddDays(hrLocalParts(Date.now(),'Asia/Kolkata').date, -45), recent=hrAddDays(hrLocalParts(Date.now(),'Asia/Kolkata').date, -5);
  env.DB.raw.exec(`INSERT INTO healthcare_appointments (id,client_id,patient_name,patient_phone,service_id,doctor_id,appointment_date,status) VALUES
    (1,7,'Anu','919000000001',2,10,'${old}','completed'),(2,7,'Babu','919000000002',2,10,'${recent}','completed'),(3,7,'C','919000000003',2,10,'${recent}','confirmed')`);
  const res=await call('POST','/healthcare/recalls/backfill',{days_back:60});
  assert.deepEqual(res.body, {ok:true, created:2, moved_to_today:1});
  assert.equal((await call('POST','/healthcare/recalls/backfill',{days_back:60})).body.created, 0);
});

test('campaign: preview, send freezes the list, first batch goes out, cannot resend', async ()=>{
  const {env, call, sent}=setup();
  env.DB.raw.exec(`INSERT INTO healthcare_appointments (id,client_id,patient_name,patient_phone,service_id,doctor_id,appointment_date,status) VALUES
    (1,7,'Anu','919000000001',1,10,'2026-09-01','completed'),(2,7,'Babu','919000000002',2,10,'2026-09-02','completed'),(3,7,'Anu','919000000001',1,10,'2026-10-01','completed')`);
  const pv=await call('POST','/healthcare/campaigns/preview',{filters:{service_id:1}});
  assert.equal(pv.body.count, 1); assert.equal(pv.body.sample[0].last_visit, '2026-10-01');
  assert.equal((await call('POST','/healthcare/campaigns',{name:'x'})).status, 400);
  const camp=(await call('POST','/healthcare/campaigns',{name:'Karkidaka offer', filters:{department_id:100}, message:'Hi {name}, our Karkidaka Chikitsa camp is open. Your last visit: {last_visit}.'})).body;
  assert.equal(camp.status, 'draft');
  const s=await call('POST','/healthcare/campaigns/send',{id:camp.id});
  assert.equal(s.body.audience, 2); assert.equal(s.body.sent, 2); assert.equal(s.body.left, 0);
  assert.ok(sent.some(x=>x.text==='Hi Anu, our Karkidaka Chikitsa camp is open. Your last visit: 2026-10-01.'));
  assert.equal((await call('POST','/healthcare/campaigns/send',{id:camp.id})).status, 409);
  assert.equal((await call('PATCH','/healthcare/campaigns',{id:camp.id, name:'y'})).status, 409);
  const list=(await call('GET','/healthcare/campaigns')).body.list;
  assert.equal(list[0].status, 'sent'); assert.equal(list[0].sent_count, 2);
  const rec=(await call('GET','/healthcare/campaigns/recipients?id='+camp.id)).body.list;
  assert.equal(rec.length, 2); assert.ok(rec.every(x=>x.status==='sent'));
});

test('campaign: a failed recipient is recorded, template variables use the patient name', async ()=>{
  const {env, call, deps}=setup();
  env.DB.raw.exec(`INSERT INTO healthcare_appointments (id,client_id,patient_name,patient_phone,service_id,doctor_id,appointment_date,status) VALUES
    (1,7,'Anu','919000000001',1,10,'2026-09-01','completed'),(2,7,'Babu','919000000002',1,10,'2026-09-02','completed')`);
  const calls=[];
  deps.sendTemplate=async(env,c,phone,name,lang,values)=>{ calls.push(values); if(phone.endsWith('2')) throw new Error('Template not approved'); };
  const camp=(await call('POST','/healthcare/campaigns',{name:'Recall', filters:{}, template_name:'hc_offer', template_vars:1})).body;
  const s=await call('POST','/healthcare/campaigns/send',{id:camp.id});
  assert.equal(s.body.sent, 1); assert.equal(s.body.failed, 1);
  assert.deepEqual(calls.map(v=>v[0]).sort(), ['Anu','Babu']);
  const rec=(await call('GET','/healthcare/campaigns/recipients?id='+camp.id)).body.list;
  assert.equal(rec[0].status, 'failed'); assert.equal(rec[0].error, 'Template not approved');
});

test('routes need a session', async ()=>{
  const {env, deps}=setup();
  const url=new URL('https://x/healthcare/recalls');
  const res=await hrHandleRoute(new Request(url), env, url, deps);
  assert.equal(res.status, 401);
  assert.equal(await hrHandleRoute(new Request('https://x/other'), env, new URL('https://x/other'), deps), null);
});

test('cron: a clinic with Follow-ups off and a big backlog does not hold up another clinic', async ()=>{
  const {env, call, sent}=setup();
  await call('PATCH','/healthcare/recall-settings',{enabled:true, default_days:30});
  const now=Date.parse('2026-11-30T06:00:00Z');
  const rows=[];
  for(let i=0;i<150;i++) rows.push(`(8,${1000+i},'Other','91800000${String(i).padStart(4,'0')}',0,0,'2026-10-01','2026-10-31',30,'scheduled','x','x')`);
  env.DB.raw.exec(`INSERT INTO healthcare_recalls (client_id,appointment_id,patient_name,patient_phone,service_id,doctor_id,visit_date,due_date,days,status,created_at,updated_at) VALUES ${rows.join(',')};
    INSERT INTO healthcare_recalls (client_id,appointment_id,patient_name,patient_phone,service_id,doctor_id,visit_date,due_date,days,status,created_at,updated_at) VALUES (7,1,'Anu','919000000001',0,0,'2026-10-31','2026-11-30',30,'scheduled','x','x')`);
  await hrRunForAllClients(env, setupDeps(sent).deps, now);
  assert.deepEqual(sent.map(x=>x.phone), ['919000000001']);
});
