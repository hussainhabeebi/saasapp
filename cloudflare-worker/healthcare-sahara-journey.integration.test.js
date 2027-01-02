// Sahara patient journey end to end on an in-memory D1: reminders with Confirm / Reschedule /
// Cancel, the no-show message, follow-up reviews on the cron, and "report ready" from a Lab card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineSaharaTurn, hcProcessQueueJob, runSaharaFollowupsForAllClients, saharaEnsureSchema } from './worker.js';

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

test('24-hour reminder → Confirm keeps the reminders running; a typed "cancel" cancels', async ()=>{
  await run(async ({env, cid, say, sent, appt, row, buttons, db})=>{
    const a=appt();
    await remind(env, cid, a);
    const msg=sent.at(-1);
    assert.match(msg.body.content, /reminder of your appointment at Sahara Medical Centre tomorrow, Sat, 10 Jan 2099 at 10:00 AM/);
    assert.deepEqual(buttons(msg), [`SAHARA_APPT:reminder:confirm:${a.id}`, `SAHARA_APPT:reminder:reschedule:${a.id}`, `SAHARA_APPT:reminder:cancel:${a.id}`]);
    const r=await say(`SAHARA_APPT:reminder:confirm:${a.id}`);
    assert.match(r.turn.text, /appointment is confirmed/);
    assert.equal(row(a.id).status, 'confirmed');
    assert.equal(row(a.id).updated_at, a.version); // the running Workflow stays current

    const b=appt({time:'12:00'});
    await remind(env, cid, b, 'reminder_2h');
    assert.match(sent.at(-1).body.content, /today at 12:00 PM/);
    const c=await say('cancel');
    assert.match(c.turn.text, /is cancelled/);
    assert.equal(row(b.id).status, 'cancelled');
    assert.match(row(b.id).notes, /Cancelled by the patient on WhatsApp/);
    assert.equal(db.prepare('SELECT workflow_status FROM healthcare_appointment_automation WHERE appointment_id=?').get(b.id).workflow_status, 'terminated');
    // The answer is used once: a later "cancel" is not read as another cancellation.
    assert.equal(row(a.id).status, 'confirmed');
    const st=JSON.parse(db.prepare('SELECT data_json FROM healthcare_sahara_state').get().data_json);
    assert.equal(st.journey, null); assert.equal(st.stage, 'p_ready');
  });
});

test('no reminder for a booking the patient requested on WhatsApp that staff have not confirmed, or a double-booked slot', async ()=>{
  await run(async ({env, cid, sent, appt, db})=>{
    const a=appt();
    db.prepare(`UPDATE healthcare_appointments SET source='whatsapp' WHERE id=?`).run(a.id);
    const before=sent.length;
    await remind(env, cid, a);
    assert.equal(sent.length, before);
    assert.match(db.prepare('SELECT last_error FROM healthcare_appointment_automation WHERE appointment_id=?').get(a.id).last_error, /not confirmed/);
    // The same slot with two doctors (the Dr. Jubila / Dr. Anwar case).
    const b=appt({status:'confirmed', time:'11:00'});
    db.prepare(`UPDATE healthcare_appointments SET doctor_id=1 WHERE id=?`).run(b.id);
    const c=appt({status:'confirmed', time:'11:00'});
    await remind(env, cid, b);
    assert.equal(sent.length, before);
    assert.match(db.prepare('SELECT last_error FROM healthcare_appointment_automation WHERE appointment_id=?').get(b.id).last_error, /two bookings/);
    assert.ok(c.id);
  });
});

test('Reschedule → a Handover card with the appointment; the slot stays booked', async ()=>{
  await run(async ({env, cid, say, appt, row, db})=>{
    const a=appt();
    await remind(env, cid, a);
    const r=await say(`SAHARA_APPT:reminder:reschedule:${a.id}`);
    assert.equal(r.turn.route, 'human');
    assert.match(r.turn.text, /find you a new time/);
    const card=db.prepare('SELECT * FROM healthcare_handovers').get();
    assert.equal(card.reason, 'reschedule');
    assert.match(card.summary, new RegExp(`Appointment #${a.id} on Sat, 10 Jan 2099 at 10:00 AM`));
    assert.equal(row(a.id).status, 'requested');
  });
});

test('a tap on an old or someone else\'s appointment changes nothing', async ()=>{
  await run(async ({say, appt, row, db})=>{
    const a=appt({status:'cancelled'});
    const r=await say(`SAHARA_APPT:reminder:confirm:${a.id}`);
    assert.match(r.turn.text, /already been changed or closed/);
    assert.equal(row(a.id).status, 'cancelled');
    const other=db.prepare(`INSERT INTO healthcare_appointments (client_id,patient_name,patient_phone,appointment_date,start_time,end_time,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(row(a.id).client_id, 'Someone', '+971559999999', '2099-01-10', '11:00', '11:30', 'requested', 'x', 'x');
    await say(`SAHARA_APPT:reminder:cancel:${other.lastInsertRowid}`);
    assert.equal(row(Number(other.lastInsertRowid)).status, 'requested');
  });
});

test('no-show → "we missed you" with Book now; Book hands over to booking', async ()=>{
  await run(async ({call, say, sent, appt, buttons, db})=>{
    const a=appt({date:'2026-12-05'});
    const r=await call('/healthcare/appointments', {method:'PATCH', body:{id:a.id, status:'no_show'}});
    assert.equal(r.status, 200);
    const msg=sent.find(m=>/we missed you/.test(m.body?.content||''));
    assert.ok(msg);
    assert.deepEqual(buttons(msg), [`SAHARA_APPT:noshow:book:${a.id}`, `SAHARA_APPT:noshow:no:${a.id}`]);
    // Saving the appointment again does not send it twice.
    await call('/healthcare/appointments', {method:'PATCH', body:{id:a.id, status:'no_show', notes:'called'}});
    assert.equal(sent.filter(m=>/we missed you/.test(m.body?.content||'')).length, 1);
    const b=await say('yes');
    assert.match(b.turn.text, /Which day and time suit you/);
    assert.equal(JSON.parse(db.prepare('SELECT data_json FROM healthcare_sahara_state').get().data_json).stage, 'p_ready');
  });
});

test('follow-up review: scheduled by staff, sent by the cron on the due date, answered', async ()=>{
  await run(async ({call, env, say, sent, appt, buttons, db})=>{
    await call('/healthcare/sahara-settings', {method:'PATCH', body:{office_open:'00:00', office_close:'23:59', office_days:'0,1,2,3,4,5,6', reply_minutes:10}});
    const a=appt({date:'2026-11-20', status:'completed'});
    assert.equal((await call('/healthcare/sahara-followups', {method:'POST', body:{appointment_id:a.id, due_date:'2020-01-01'}})).status, 400);
    const later=(await call('/healthcare/sahara-followups', {method:'POST', body:{appointment_id:a.id, days:14, note:'Please bring your sugar readings.'}})).data.followup;
    assert.equal(later.status, 'scheduled');
    const today=new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Dubai', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
    const due=(await call('/healthcare/sahara-followups', {method:'POST', body:{appointment_id:a.id, due_date:today}})).data.followup;
    await runSaharaFollowupsForAllClients(env);
    const msg=sent.find(m=>/follow-up review/.test(m.body?.content||''));
    assert.ok(msg);
    assert.deepEqual(buttons(msg), [`SAHARA_APPT:followup:book:${due.id}`, `SAHARA_APPT:followup:no:${due.id}`]);
    assert.equal(db.prepare('SELECT status FROM healthcare_followups WHERE id=?').get(due.id).status, 'sent');
    assert.equal(db.prepare('SELECT status FROM healthcare_followups WHERE id=?').get(later.id).status, 'scheduled');
    await runSaharaFollowupsForAllClients(env);
    assert.equal(sent.filter(m=>/follow-up review/.test(m.body?.content||'')).length, 1);
    const r=await say('not now');
    assert.match(r.turn.text, /Whenever you are ready/);
    const list=(await call('/healthcare/sahara-followups')).data;
    assert.equal(list.list.find(f=>f.id===due.id).status, 'declined');
    assert.equal((await call('/healthcare/sahara-followups', {method:'PATCH', body:{id:later.id, action:'cancel'}})).data.followup.status, 'cancelled');
  });
});

test('Lab card → "report ready" to the patient (never the result); other cards refuse', async ()=>{
  await run(async ({call, say, sent, db})=>{
    await say('is my blood test report ready?');
    await say('Mohammed Ali');
    await say('SAHARA_THIS_NUMBER');
    const card=db.prepare('SELECT * FROM healthcare_handovers').get();
    assert.equal(card.category, 'lab');
    const r=await call('/healthcare/sahara-lab-ready', {method:'POST', body:{id:card.id}});
    assert.equal(r.status, 200); assert.equal(r.data.via, 'chat');
    assert.ok(sent.some(m=>/Mohammed Ali, your lab report is ready ✅ You can collect it from reception\./.test(m.body?.content||'')));
    assert.ok(db.prepare('SELECT report_notified_at FROM healthcare_handovers').get().report_notified_at);
    db.prepare(`UPDATE healthcare_handovers SET category='job'`).run();
    assert.equal((await call('/healthcare/sahara-lab-ready', {method:'POST', body:{id:card.id}})).status, 400);
  });
});

test('with an approved template, no-show and follow-ups go out as the template', async ()=>{
  await run(async ({call, templates, appt})=>{
    await call('/healthcare/sahara-settings', {method:'PATCH', body:{office_open:'08:00', office_close:'22:00', notify_template:'sahara_patient_update', report_pickup:'From the lab desk.'}});
    assert.equal((await call('/healthcare/sahara-settings')).data.notify_template, 'sahara_patient_update');
    const a=appt({date:'2026-12-05'});
    await call('/healthcare/appointments', {method:'PATCH', body:{id:a.id, status:'no_show'}});
    assert.equal(templates.length, 1);
    assert.equal(templates[0].template.name, 'sahara_patient_update');
    const param=templates[0].template.components[0].parameters[0].text;
    assert.match(param, /we missed you/); assert.doesNotMatch(param, /\n/);
    assert.equal(templates[0].to, PHONE);
  }, {wa_phone_id:'111', wa_token:'tok'});
});

test('Malayalam patient: written consent, emergency and reminder copy — no translation call', async ()=>{
  await run(async ({env, cid, say, sent, others, appt, buttons, db})=>{
    let r=await say('hi');
    r=await say('SAHARA_LANG:ml');
    assert.equal(r.turn.text, 'ഇന്ന് ഞങ്ങൾ എങ്ങനെ സഹായിക്കണം?');
    assert.equal(JSON.parse(sent.at(-1).body.content_attributes).items[0].title, 'രോഗി / അപ്പോയിന്റ്മെന്റ്');
    await say('SAHARA_WHO:patient');
    r=await say('SAHARA_PT:new');
    assert.match(r.turn.text, /^നിങ്ങളുടെ വിവരങ്ങൾ സേവ് ചെയ്യുന്നതിന് മുമ്പ്/);
    const a=appt();
    await remind(env, cid, a);
    assert.match(sent.at(-1).body.content, /^നമസ്കാരം, Rahul Nair 👋 നാളെ, .*ജനു.* 10:00 AM-ന് സഹാറ/);
    assert.deepEqual(buttons(sent.at(-1)), [`SAHARA_APPT:reminder:confirm:${a.id}`, `SAHARA_APPT:reminder:reschedule:${a.id}`, `SAHARA_APPT:reminder:cancel:${a.id}`]);
    r=await say('chest pain');
    assert.match(r.turn.text, /^⚠️ ഇതിന് അടിയന്തര ചികിത്സ.*998/s);
    assert.deepEqual(others, []);
  });
});
