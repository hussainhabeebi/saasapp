// Healthcare growth end to end on an in-memory D1: patient memory in the Sahara flow, the
// Patients pages, recall campaigns and the clinic dashboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineSaharaTurn, hcProcessQueueJob, runSaharaRecallsForAllClients, saharaEnsureSchema } from './worker.js';

const CLIENTS='mxl33bg4wi70fqj';
const PHONE='971501234567';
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
async function run(fn, clientExtra={}){
  const cid=900+Math.floor(Math.random()*1e5);
  const db=new DatabaseSync(':memory:');
  const env={SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)};
  const client={Id:cid, client_name:'Sahara Medical Centre', industry:'healthcare', healthcare_enabled:'Yes', healthcare_style:'sahara',
    chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'x', language:'en', ...clientExtra};
  const sent=[], templates=[], others=[];
  const realFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=String(url);
    if(u.startsWith('https://graph.facebook.com')){ templates.push(JSON.parse(opts.body)); return Response.json({messages:[{id:'wamid'}]}); }
    if(u.startsWith('https://cw.test') && u.includes('/contacts/search')) return Response.json({payload:[{id:5}]});
    if(u.startsWith('https://cw.test') && /\/contacts\/5\/conversations/.test(u)) return Response.json({payload:[{id:55}]});
    if(u.startsWith('https://cw.test')){
      let body=opts.body;
      if(body instanceof FormData) body=Object.fromEntries(body.entries());
      else if(typeof body==='string') body=JSON.parse(body);
      sent.push({url:u, body});
      return Response.json({id:sent.length});
    }
    if(u.includes(`/tables/${CLIENTS}/records/${cid}`)) return Response.json(client);
    if(opts.method==='PATCH') return Response.json({});
    if(!u.startsWith('https://nc.test')) others.push(u);
    return Response.json({list:[]});
  };
  await saharaEnsureSchema(env);
  const token=await sign(env.SESSION_SIGNING_KEY, {cid, email:'reception@sahara.test'});
  const call=async (path, {method='GET', body}={})=>{
    const r=await worker.fetch(new Request('https://worker.test'+path, {method, headers:{Authorization:`Bearer ${token}`, 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})}), env, {waitUntil(){}});
    return {status:r.status, data:await r.json()};
  };
  const state={phone:PHONE, convId:55, leadId:77, lead:{Id:77, Phone:PHONE}, stage:'new', history:[]};
  const say=async (text)=>{
    const r=await engineSaharaTurn(env, client, cid, state, text);
    if(r){ if(r.turn.deliver) await r.turn.deliver(); await r.after(77); }
    return r;
  };
  const appt=(o={})=>{
    const v='2026-12-05T06:00:00.000Z';
    const r=db.prepare(`INSERT INTO healthcare_appointments (client_id,patient_name,patient_phone,appointment_date,start_time,end_time,status,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(cid, 'Rahul Nair', '+'+PHONE, o.date||'2099-01-10', o.time||'10:00', '10:30', o.status||'requested', 'dashboard', v, v);
    return {id:Number(r.lastInsertRowid), version:v};
  };
  const row=(id)=>db.prepare('SELECT * FROM healthcare_appointments WHERE id=?').get(id);
  const buttons=(m)=>JSON.parse(m.body.content_attributes).items.map(x=>x.value);
  try{ return await fn({call, db, env, client, cid, say, sent, templates, others, state, appt, row, buttons}); }
  finally{ globalThis.fetch=realFetch; }
}
const remind=(env, cid, a, kind='reminder_24h')=>hcProcessQueueJob(env, {type:'appointment_message', kind, client_id:cid, appointment_id:a.id, appointment_version:a.version});
const NOW='2026-01-01T00:00:00.000Z';
function seed(db, cid){
  db.prepare(`INSERT INTO healthcare_doctors (id, client_id, department_id, name, consultation_fee, created_at) VALUES (1,?,0,'Dr Asha',150,?)`).run(cid, NOW);
  db.prepare(`INSERT INTO healthcare_doctors (id, client_id, department_id, name, consultation_fee, created_at) VALUES (2,?,0,'Dr Omar',100,?)`).run(cid, NOW);
  db.prepare(`INSERT INTO healthcare_services (id, client_id, department_id, name, price, currency, created_at) VALUES (10,?,0,'Dental check-up',200,'AED',?)`).run(cid, NOW);
}
const today=()=>new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Dubai', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
const shift=(d, days)=>new Date(Date.parse(d+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
function addAppt(db, cid, o={}){
  const r=db.prepare(`INSERT INTO healthcare_appointments (client_id,patient_name,patient_phone,doctor_id,service_id,appointment_date,start_time,end_time,status,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(cid, o.name||'Rahul Nair', o.phone||'+'+PHONE, o.doctor_id??1, o.service_id??10, o.date, o.time||'10:00', '10:30', o.status||'completed', o.source||'dashboard', o.created_at||NOW, o.updated_at||NOW);
  return Number(r.lastInsertRowid);
}

test('patient memory: a returning patient is welcomed back with their doctor; the AI gets their history', async ()=>{
  await run(async ({db, cid, client, say})=>{
    seed(db, cid);
    addAppt(db, cid, {date:'2026-03-01', doctor_id:2});
    addAppt(db, cid, {date:'2026-06-01'});
    addAppt(db, cid, {date:'2026-09-01'});
    addAppt(db, cid, {date:'2099-02-01', status:'confirmed'});
    await say('hi'); await say('SAHARA_LANG:en');
    let r=await say('SAHARA_WHO:patient');
    assert.equal(r.turn.text, 'Welcome back, Rahul Nair 😊 Last time you saw Dr Asha. Will you pay by cash or insurance?');
    r=await say('SAHARA_PAY:cash');
    assert.match(r.turn.text, /Would you like to see Dr Asha again, or someone else\?/);
    assert.equal(await say('when is my appointment?'), null);
    assert.match(client._saharaMemory, /Completed visits: 3 \(first 2026-03-01\)/);
    assert.match(client._saharaMemory, /Usual doctor: Dr Asha\./);
    assert.match(client._saharaMemory, /Upcoming appointment: 2099-02-01 at 10:00 with Dr Asha/);
  });
});

test('Patients: list, profile with timeline, staff notes and recall opt-out', async ()=>{
  await run(async ({db, cid, call})=>{
    seed(db, cid);
    addAppt(db, cid, {date:'2026-06-01'});
    addAppt(db, cid, {date:'2026-07-01', status:'no_show'});
    addAppt(db, cid, {date:'2026-05-01', name:'Fatima', phone:'0559999999'});
    const l=(await call('/healthcare/patients')).data;
    assert.equal(l.total, 2);
    const rahul=l.list.find(p=>p.name==='Rahul Nair');
    assert.equal(rahul.visits, 1); assert.equal(rahul.no_shows, 1); assert.equal(rahul.usual_doctor, 'Dr Asha'); assert.equal(rahul.value, 200);
    assert.equal((await call('/healthcare/patients?q=fati')).data.list.length, 1);
    assert.equal((await call('/healthcare/patients?q=0559999999')).data.list[0].name, 'Fatima');
    assert.equal((await call('/healthcare/patient', {method:'PATCH', body:{phone:'+971 50 123 4567', notes:'Prefers mornings', recall_optout:true}})).data.ok, true);
    const p=(await call('/healthcare/patient?phone=0501234567')).data;
    assert.equal(p.profile.visits, 1); assert.equal(p.appointments.length, 2); assert.equal(p.appointments[1].value, 200);
    assert.equal(p.notes.notes, 'Prefers mornings'); assert.equal(p.notes.recall_optout, 1); assert.equal(p.notes.updated_by, 'reception@sahara.test');
    assert.equal((await call('/healthcare/patient?phone=0500000000')).status, 404);
  });
});

test('recall campaign: paused until switched on, sends once a day with buttons; "stop" opts the patient out', async ()=>{
  await run(async ({db, cid, call, env, sent, say, buttons})=>{
    seed(db, cid);
    await call('/healthcare/sahara-settings', {method:'PATCH', body:{office_open:'00:00', office_close:'23:59', office_days:'0,1,2,3,4,5,6', reply_minutes:10}});
    const t=today();
    addAppt(db, cid, {date:shift(t, -230)});                                     // due
    addAppt(db, cid, {date:shift(t, -220), name:'Fatima', phone:'971559999999'}); // due
    addAppt(db, cid, {date:shift(t, -20), name:'Recent', phone:'971551111111'});  // not yet
    assert.equal((await call('/healthcare/recalls', {method:'POST', body:{}})).status, 400);
    const cp=(await call('/healthcare/recalls', {method:'POST', body:{name:'Dental 6-month check', months:6, service_id:10, message:'Cleaning is due.', daily_cap:1}})).data.campaign;
    assert.equal(cp.status, 'paused');
    let l=(await call('/healthcare/recalls')).data.list[0];
    assert.equal(l.due_now, 2); assert.equal(l.sample[0].name, 'Rahul Nair');
    // Paused campaigns are not sent by the cron.
    await runSaharaRecallsForAllClients(env);
    assert.equal(sent.filter(m=>/been a while/.test(m.body?.content||'')).length, 0);
    await call('/healthcare/recalls', {method:'PATCH', body:{id:cp.id, action:'activate'}});
    await runSaharaRecallsForAllClients(env);
    await runSaharaRecallsForAllClients(env);   // once a day
    const msgs=sent.filter(m=>/been a while/.test(m.body?.content||''));
    assert.equal(msgs.length, 1);              // daily cap 1, oldest visit first
    assert.match(msgs[0].body.content, /Hi, Rahul Nair 👋 It's been a while since your last visit to Sahara Medical Centre with Dr Asha \(Dental check-up\)\. Cleaning is due\. Would you like to book a check-up\?/);
    const sendId=db.prepare('SELECT id FROM healthcare_recall_sends').get().id;
    assert.deepEqual(buttons(msgs[0]), [`SAHARA_APPT:recall:book:${sendId}`, `SAHARA_APPT:recall:no:${sendId}`, `SAHARA_APPT:recall:stop:${sendId}`]);
    const r=await say('stop');
    assert.match(r.turn.text, /won't send you these reminders/);
    l=(await call('/healthcare/recalls')).data;
    assert.equal(l.optouts, 1);
    assert.equal(l.list[0].due_now, 1);        // only Fatima now
    assert.equal(l.list[0].stats.stopped, 1);
    // Run now sends to the next patient.
    const run1=(await call('/healthcare/recalls/run', {method:'POST', body:{id:cp.id}})).data;
    assert.equal(run1.sent, 1);
  });
});

test('dashboard: bookings, revenue, kept by reminders, recall bookings, ratings', async ()=>{
  await run(async ({db, cid, call, env, say, appt})=>{
    seed(db, cid);
    const t=today(), month=t.slice(0,7);
    // A WhatsApp booking, completed.
    addAppt(db, cid, {date:`${month}-01`, source:'whatsapp', name:'Wa', phone:'971552222222'});
    // A no-show.
    addAppt(db, cid, {date:`${month}-01`, status:'no_show', name:'Ns', phone:'971553333333'});
    // Reminder → Confirm → completed.
    const a=appt({date:'2099-01-10'});
    await hcProcessQueueJob(env, {type:'appointment_message', kind:'reminder_24h', client_id:cid, appointment_id:a.id, appointment_version:a.version});
    await say(`SAHARA_APPT:reminder:confirm:${a.id}`);
    db.prepare(`UPDATE healthcare_appointments SET status='completed', appointment_date=?, doctor_id=1, service_id=10 WHERE id=?`).run(`${month}-01`, a.id);
    // Rating after the visit.
    db.prepare(`UPDATE healthcare_sahara_state SET data_json=json_set(data_json, '$.stage', 'rating', '$.rated_appt', ?)`).run(a.id);
    await say('5');
    const d=(await call('/healthcare/dashboard')).data;
    assert.equal(d.period.from, `${month}-01`);
    assert.equal(d.bookings.total, 3); assert.equal(d.bookings.completed, 2); assert.equal(d.bookings.no_show, 1);
    assert.equal(d.revenue.completed, 400); assert.equal(d.revenue.whatsapp, 200);
    assert.equal(d.bot.reminders_sent, 1); assert.equal(d.bot.confirmed, 1); assert.equal(d.bot.kept, 1); assert.equal(d.bot.kept_value, 200);
    assert.deepEqual(d.ratings, {count:1, average:5, low:0});
    assert.equal(d.currency, 'AED');
    assert.equal(d.top_doctors[0].name, 'Dr Asha');
    assert.equal((await call('/healthcare/dashboard?from=2026-12-10&to=2026-12-01')).data.period.from, `${month}-01`);
    assert.equal((await call('/healthcare/dashboard?from=2020-01-01&to=2026-12-01')).status, 400);
  });
});
