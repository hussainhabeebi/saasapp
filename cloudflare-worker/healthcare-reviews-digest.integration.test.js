// Review routing and the owner's weekly digest end to end on an in-memory D1.
// Rating requests after a visit, the tracked Google link, and the Monday WhatsApp summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineSaharaTurn, runSaharaRatingsForAllClients, runHcOwnerDigestsForAllClients, saharaEnsureSchema } from './worker.js';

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
  const env={SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', WORKER_BASE_URL:'https://worker.test', DB:d1(db)};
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
  const raw=async (path)=>worker.fetch(new Request('https://worker.test'+path, {redirect:'manual'}), env, {waitUntil(){}});
  try{ return await fn({call, raw, db, env, client, cid, say, sent, templates, others, state, appt}); }
  finally{ globalThis.fetch=realFetch; }
}
const NOW='2026-01-01T00:00:00.000Z';
function seed(db, cid){
  db.prepare(`INSERT INTO healthcare_doctors (id, client_id, department_id, name, consultation_fee, created_at) VALUES (1,?,0,'Dr Asha',150,?)`).run(cid, NOW);
  db.prepare(`INSERT INTO healthcare_services (id, client_id, department_id, name, price, currency, created_at) VALUES (10,?,0,'Dental check-up',200,'AED',?)`).run(cid, NOW);
}
const OPEN={office_open:'00:00', office_close:'23:59', office_days:'0,1,2,3,4,5,6', reply_minutes:10};
const today=()=>new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Dubai', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
const log=(db, cid, kind)=>db.prepare(`SELECT action, ref_id FROM healthcare_journey_log WHERE client_id=? AND kind=? ORDER BY id`).all(cid, kind).map(r=>({...r}));

test('rating request waits, asks in the patient\'s chat, 4–5 stars get a tracked Google link opened once', ()=>run(async ({call, raw, db, env, cid, say, sent, appt, state})=>{
  seed(db, cid);
  await call('/healthcare/sahara-settings', {method:'PATCH', body:{...OPEN, review_link:'https://g.page/r/sahara/review', rating_delay_minutes:120, rating_cooldown_days:60}});
  const st=(await call('/healthcare/sahara-settings')).data;
  assert.equal(st.rating_delay_minutes, 120); assert.equal(st.rating_cooldown_days, 60);
  const a=appt({date:today(), status:'confirmed'});
  assert.equal((await call('/healthcare/appointments', {method:'PATCH', body:{id:a.id, status:'completed'}})).status, 200);
  // Queued, not sent yet.
  let req=db.prepare('SELECT * FROM healthcare_rating_requests WHERE client_id=?').get(cid);
  assert.equal(req.status, 'scheduled');
  assert.equal(sent.filter(m=>/rate us/i.test(m.body?.content||'')).length, 0);
  await runSaharaRatingsForAllClients(env, Date.now()+30*60000);   // too early
  assert.equal(db.prepare('SELECT status FROM healthcare_rating_requests WHERE id=?').get(req.id).status, 'scheduled');
  await runSaharaRatingsForAllClients(env, Date.now()+3*3600000);
  req=db.prepare('SELECT * FROM healthcare_rating_requests WHERE id=?').get(req.id);
  assert.equal(req.status, 'sent'); assert.equal(req.via, 'chat');
  const ask=sent.find(m=>/rate us from 1 to 5/i.test(m.body?.content||''));
  assert.ok(ask, 'rating question sent');
  assert.deepEqual(JSON.parse(ask.body.content_attributes).items.map(x=>x.value), ['SAHARA_RATE:1','SAHARA_RATE:2','SAHARA_RATE:3','SAHARA_RATE:4','SAHARA_RATE:5']);
  assert.deepEqual(log(db, cid, 'rating_ask'), [{action:'sent', ref_id:a.id}]);
  // 5 stars → the tracked link.
  const r=await say('SAHARA_RATE:5');
  const m=/https:\/\/worker\.test\/hc\/review\?[^\s]+/.exec(r.turn.text);
  assert.ok(m, r.turn.text);
  assert.deepEqual(log(db, cid, 'review'), [{action:'link', ref_id:a.id}]);
  // A tampered link is refused; the real one redirects and counts once.
  assert.equal((await raw(m[0].replace('https://worker.test','').replace(/t=[0-9a-f]+/, 't=deadbeef'))).status, 400);
  const go=await raw(m[0].replace('https://worker.test',''));
  assert.equal(go.status, 302); assert.equal(go.headers.get('location'), 'https://g.page/r/sahara/review');
  await raw(m[0].replace('https://worker.test',''));
  assert.equal(log(db, cid, 'review').filter(x=>x.action==='click').length, 1);
  // Dashboard counts it.
  const d=(await call('/healthcare/dashboard')).data;
  assert.deepEqual(d.reviews, {asked:1, rated:1, high:1, link_sent:1, clicks:1});
  // Next visit, within 60 days: not asked again.
  state.stage='new';
  const b=appt({date:today(), status:'confirmed', time:'12:00'});
  await call('/healthcare/appointments', {method:'PATCH', body:{id:b.id, status:'completed'}});
  await runSaharaRatingsForAllClients(env, Date.now()+3*3600000);
  const second=db.prepare('SELECT * FROM healthcare_rating_requests WHERE appointment_id=?').get(b.id);
  assert.equal(second.status, 'skipped'); assert.match(second.last_error, /within 60 days/);
}));

test('a patient who already opened the Google link is only thanked; 1–3 stars open a handover card', ()=>run(async ({call, raw, db, env, cid, say, sent, appt})=>{
  seed(db, cid);
  await call('/healthcare/sahara-settings', {method:'PATCH', body:{...OPEN, review_link:'https://g.page/r/sahara/review', rating_delay_minutes:0, rating_cooldown_days:0}});
  const a=appt({date:today(), status:'confirmed'});
  await call('/healthcare/appointments', {method:'PATCH', body:{id:a.id, status:'completed'}});
  // Delay 0 in office hours: asked straight away.
  assert.equal(db.prepare('SELECT status FROM healthcare_rating_requests WHERE appointment_id=?').get(a.id).status, 'sent');
  const link=/https:\/\/worker\.test\/hc\/review\?[^\s]+/.exec((await say('4')).turn.text)[0];
  await raw(link.replace('https://worker.test',''));
  const b=appt({date:today(), status:'confirmed', time:'12:00'});
  await call('/healthcare/appointments', {method:'PATCH', body:{id:b.id, status:'completed'}});
  const again=await say('5');
  assert.doesNotMatch(again.turn.text, /hc\/review|g\.page/);
  assert.match(again.turn.text, /glad you had a good visit/);
  const c=appt({date:today(), status:'confirmed', time:'14:00'});
  await call('/healthcare/appointments', {method:'PATCH', body:{id:c.id, status:'completed'}});
  const low=await say('2');
  assert.equal(low.turn.route, 'human');
  const cards=db.prepare(`SELECT reason FROM healthcare_handovers WHERE client_id=?`).all(cid);
  assert.ok(cards.some(x=>x.reason==='rating_low'));
}));

test('a rating request whose visit was changed back is skipped', ()=>run(async ({call, db, env, cid, appt})=>{
  seed(db, cid);
  await call('/healthcare/sahara-settings', {method:'PATCH', body:{...OPEN, rating_delay_minutes:60}});
  const a=appt({date:today(), status:'confirmed'});
  await call('/healthcare/appointments', {method:'PATCH', body:{id:a.id, status:'completed'}});
  db.prepare(`UPDATE healthcare_appointments SET status='confirmed' WHERE id=?`).run(a.id);
  await runSaharaRatingsForAllClients(env, Date.now()+2*3600000);
  assert.equal(db.prepare('SELECT status FROM healthcare_rating_requests WHERE appointment_id=?').get(a.id).status, 'skipped');
}));

test('owner digest: settings, preview, test send by template, and the Monday 8am send once a week', ()=>run(async ({call, db, env, cid, templates, appt})=>{
  seed(db, cid);
  const g0=(await call('/healthcare/digest')).data;
  assert.equal(g0.enabled, false); assert.equal(g0.wa_connected, true);
  assert.equal((await call('/healthcare/digest', {method:'PATCH', body:{enabled:true, phones:''}})).status, 400);
  const saved=(await call('/healthcare/digest', {method:'PATCH', body:{enabled:true, phones:'+971 50 111 2222, 971559998888, junk', template:'Clinic_Weekly_Summary'}})).data;
  assert.equal(saved.phones, '971501112222, 971559998888'); assert.equal(saved.template, 'clinic_weekly_summary');
  // A completed visit last week shows in the preview.
  const g=(await call('/healthcare/digest')).data;
  const lastMon=g.week.from;
  db.prepare(`INSERT INTO healthcare_appointments (client_id,patient_name,patient_phone,service_id,doctor_id,appointment_date,start_time,end_time,status,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(cid, 'Rahul', '+971501234567', 10, 1, lastMon, '10:00', '10:30', 'completed', 'whatsapp', NOW, NOW);
  const p=(await call('/healthcare/digest')).data.preview;
  assert.match(p, /Sahara Medical Centre — last week/);
  assert.match(p, /Earned through WhatsApp: AED 200/);
  assert.match(p, /Completed visits: 1 · AED 200/);
  assert.match(p, /Top service: Dental check-up/);
  const t=(await call('/healthcare/digest/test', {method:'POST'})).data;
  assert.equal(t.sent, 2);
  assert.equal(templates.length, 2);
  assert.equal(templates[0].template.name, 'clinic_weekly_summary');
  const param=templates[0].template.components[0].parameters[0].text;
  assert.doesNotMatch(param, /\n/); assert.match(param, / · 💰 Earned through WhatsApp/);
  // Cron: not on a Tuesday, yes on Monday 08:00+ Dubai, and only once that week.
  templates.length=0;
  const mon=Date.parse(g.week.this_monday+'T04:30:00Z');       // 08:30 in Dubai
  await runHcOwnerDigestsForAllClients(env, mon-2*3600000);       // 06:30 → too early
  assert.equal(templates.length, 0);
  await runHcOwnerDigestsForAllClients(env, mon+86400000);        // Tuesday
  assert.equal(templates.length, 0);
  await runHcOwnerDigestsForAllClients(env, mon);
  assert.equal(templates.length, 2);
  await runHcOwnerDigestsForAllClients(env, mon+15*60000);
  assert.equal(templates.length, 2);
  const st=db.prepare('SELECT digest_last_week, digest_last_error FROM healthcare_sahara_settings WHERE client_id=?').get(cid);
  assert.equal(st.digest_last_week, lastMon); assert.equal(st.digest_last_error, '');
}, {wa_phone_id:'123', wa_token:'tok'}));

test('saving Sahara settings keeps the location link and rating timing it was not sent', ()=>run(async ({call, db, cid})=>{
  await call('/healthcare/sahara-settings');
  db.prepare(`UPDATE healthcare_sahara_settings SET location_url='https://maps.test/x', rating_delay_minutes=240 WHERE client_id=?`).run(cid);
  await call('/healthcare/sahara-settings', {method:'PATCH', body:OPEN});
  const st=(await call('/healthcare/sahara-settings')).data;
  assert.equal(st.location_url, 'https://maps.test/x'); assert.equal(st.rating_delay_minutes, 240);
}));
