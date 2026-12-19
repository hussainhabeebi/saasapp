// 🏥 Reports → Departments (healthcare-dept-report.js + GET /reports/healthcare-departments).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { hdKeywords, hdScoreText, hdAssignLeads, hdAppointmentsByDept } from './healthcare-dept-report.js';

const departments=[{id:1, name:'Dental Department'}, {id:2, name:'Pediatrics'}, {id:3, name:'General Medicine'}];
const services=[{id:10, department_id:1, name:'Teeth Cleaning', short_label:'Cleaning', aliases:'scaling, braces'}, {id:11, department_id:2, name:'Child Vaccination', aliases:''}];
const doctors=[{id:20, department_id:3, name:'Dr Anvar', specialization:'Family physician'}, {id:21, department_id:2, name:'Dr Jubila', specialization:'Paediatrician'}];

test('keywords: department names (also without "Department"), services, aliases, doctors; generic words ignored', ()=>{
  const k=hdKeywords({departments, services, doctors});
  const ph=k.map(x=>x.phrase);
  for(const p of ['dental department', 'dental', 'pediatrics', 'teeth cleaning', 'scaling', 'braces', 'anvar', 'jubila', 'paediatrician']) assert.ok(ph.includes(p), p);
  assert.ok(!ph.includes('general'));
  assert.deepEqual(hdScoreText('I need braces for my son, maybe the dental team?', k), {1:3});
  assert.deepEqual(hdScoreText('', k), {});
});

test('a booked appointment decides; otherwise the most mentioned department in the chat', ()=>{
  const out=hdAssignLeads({departments, services, doctors,
    appointments:[{lead_id:1, doctor_id:21, service_id:10, created_at:'2026-12-01'}, {lead_id:1, service_id:10, created_at:'2026-11-01'}, {lead_id:4, service_id:99}],
    messages:[{lead_id:1, content:'braces'}, {lead_id:2, content:'Is Dr Anvar available?'}, {lead_id:2, content:'and teeth cleaning price'}, {lead_id:2, content:'Anvar please'},
      {lead_id:3, content:'hi'}, {lead_id:4, content:'vaccination for my baby'}]});
  assert.deepEqual(out[1], {d:2, via:'appointment'});   // newest appointment: the doctor's department
  assert.deepEqual(out[2], {d:3, via:'chat'});          // Anvar twice beats one cleaning mention
  assert.equal(out[3], undefined);
  assert.deepEqual(out[4], {d:2, via:'chat'});          // appointment with an unknown service → the chat
  const ap=hdAppointmentsByDept({departments, services, doctors, appointments:[{doctor_id:20, status:'completed'}, {service_id:10, status:'cancelled'}, {service_id:10, status:'confirmed'}, {service_id:5}]});
  assert.deepEqual(ap, {3:{booked:1, completed:1, cancelled:0, no_show:0}, 1:{booked:2, completed:0, cancelled:1, no_show:0}, 0:{booked:1, completed:0, cancelled:0, no_show:0}});
});
const CLIENTS='mxl33bg4wi70fqj';
function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}
async function sign(secret, payload){
  const body=btoa(JSON.stringify({...payload, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}

test('GET /reports/healthcare-departments', async ()=>{
  const db=new DatabaseSync(':memory:');
  const env={SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)};
  const realFetch=globalThis.fetch;
  globalThis.fetch=async ()=>Response.json({list:[]});
  try{
    const call=async (path, cid=5)=>{
      const token=await sign('s', {cid, email:'admin@clinic.test'});
      const r=await worker.fetch(new Request('https://worker.test'+path, {headers:{Authorization:`Bearer ${token}`}}), env, {waitUntil(){}});
      return {status:r.status, data:await r.json()};
    };
    assert.equal((await call('/reports/healthcare-departments')).data.departments.length, 0);   // creates the tables
    db.exec(`INSERT INTO healthcare_departments (client_id, name, created_at) VALUES (5,'Dental','x'),(5,'Pediatrics','x'),(6,'Other clinic','x')`);
    db.exec(`INSERT INTO healthcare_services (client_id, department_id, name, created_at) VALUES (5,2,'Child Vaccination','x')`);
    db.exec(`INSERT INTO healthcare_appointments (client_id, patient_name, patient_phone, lead_id, service_id, appointment_date, start_time, end_time, status, created_at) VALUES
      (5,'A','1',11,1,'2026-12-02','10:00','10:30','completed','x'), (5,'B','2',0,1,'2026-10-02','10:00','10:30','confirmed','x')`);
    db.exec(`CREATE TABLE IF NOT EXISTS lead_messages (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT)`);
    const now=new Date().toISOString();
    db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (12,5,'user','need a dental check',?), (13,6,'user','dental',?), (14,5,'assistant','Pediatrics',?)`).run(now, now, now);
    const r=await call('/reports/healthcare-departments?from=2026-12-01&to=2026-12-31');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.departments.map(d=>d.name), ['Dental', 'Pediatrics']);
    assert.deepEqual(r.data.leads, {11:{d:2, via:'appointment'}, 12:{d:1, via:'chat'}});
    assert.deepEqual(r.data.appointments, {2:{booked:1, completed:1, cancelled:0, no_show:0}});
    globalThis.fetch=realFetch;
    assert.equal((await worker.fetch(new Request('https://worker.test/reports/healthcare-departments'), env, {waitUntil(){}})).status, 401);
  }finally{ globalThis.fetch=realFetch; }
});
