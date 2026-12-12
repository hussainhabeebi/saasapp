// Sahara (healthcare-sahara.js) end to end on an in-memory D1: the WhatsApp steps, the patient
// record (only after consent), the Handover card, and staff claiming / closing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineSaharaTurn, runSaharaEscalationsForAllClients } from './worker.js';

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

async function run(fn){
  const cid=900+Math.floor(Math.random()*1e5);
  const db=new DatabaseSync(':memory:');
  const env={SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)};
  const client={Id:cid, client_name:'Sahara Medical Centre', industry:'healthcare', healthcare_enabled:'Yes', healthcare_style:'sahara',
    chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'x', language:'en'};
  const sent=[], leadPatches=[];
  const realFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=String(url);
    if(u.startsWith('https://cw.test')){
      let body=opts.body;
      if(body instanceof FormData) body=Object.fromEntries(body.entries());
      else if(typeof body==='string') body=JSON.parse(body);
      sent.push({url:u, body});
      return Response.json({id:sent.length});
    }
    if(u.includes(`/tables/${CLIENTS}/records/${cid}`)) return Response.json(client);
    if(u.includes('/records/77')) return Response.json({Id:77, ClientId:String(cid), Phone:'971501234567', Handover:'Yes'});
    if(opts.method==='PATCH'){ leadPatches.push(JSON.parse(opts.body)); return Response.json({}); }
    return Response.json({list:[]});
  };
  const token=await sign(env.SESSION_SIGNING_KEY, {cid, email:'reception@sahara.test'});
  const call=async (path, {method='GET', body}={})=>{
    const r=await worker.fetch(new Request('https://worker.test'+path, {method, headers:{Authorization:`Bearer ${token}`, 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})}), env, {waitUntil(){}});
    return {status:r.status, data:await r.json()};
  };
  const state={phone:'971501234567', convId:55, leadId:77, lead:{Id:77, Phone:'971501234567'}, stage:'new', history:[]};
  const say=async (text, o={})=>{
    const r=await engineSaharaTurn(env, client, cid, state, text, o);
    if(r?.turn){ if(r.turn.deliver) await r.turn.deliver(); await r.after(77); }
    return r;
  };
  try{ return await fn({call, db, env, client, cid, say, sent, leadPatches, state}); }
  finally{ globalThis.fetch=realFetch; }
}

test('new patient: language → who → consent → details saved → payment → AI takes over', async ()=>{
  await run(async ({say, db, sent})=>{
    let r=await say('hi');
    assert.match(r.turn.text, /Sahara's AI assistant/);
    assert.equal(JSON.parse(sent.at(-1).body.content_attributes).items.length, 4);
    r=await say('SAHARA_LANG:en'); assert.equal(r.turn.text, 'How can we help you today?');
    r=await say('SAHARA_WHO:patient'); assert.match(r.turn.text, /new patient/);
    r=await say('SAHARA_PT:new'); assert.match(r.turn.text, /Do you agree/);
    // Nothing is stored before consent.
    assert.equal(db.prepare('SELECT COUNT(*) n FROM healthcare_patients').get().n, 0);
    await say('SAHARA_CONSENT:yes');
    await say('Rahul Nair');
    await say('14/03/1990');
    r=await say('784-1990-1234567-1'); assert.match(r.turn.text, /registered/);
    const p=db.prepare('SELECT * FROM healthcare_patients').get();
    assert.equal(p.name, 'Rahul Nair'); assert.equal(p.emirates_id, '784-1990-1234567-1'); assert.ok(p.consent_at);
    r=await say('SAHARA_PAY:cash'); assert.match(r.turn.text, /department or doctor/);
    // From here the regular Healthcare flow / AI answers.
    assert.equal(await say('which doctor speaks Malayalam?'), null);
  });
});

test('lab enquiry → priority Handover card; staff claim and close it; the bot resumes', async ()=>{
  await run(async ({say, call, db, sent, leadPatches})=>{
    // The first message already says what it is about: no language buttons, straight to the lab path
    // (a language tap that still arrives is a duplicate and gets no reply).
    let r0=await say('what does my cholesterol result mean?');
    assert.match(r0.turn.text, /lab team will help you/);
    assert.deepEqual(await say('SAHARA_LANG:en'), {silent:true, reason:'same_language'});
    await say('Mohammed Ali');
    // The request type is already known from the first message, so it isn't asked again.
    const r=await say('SAHARA_THIS_NUMBER');
    assert.equal(r.turn.route, 'human');
    assert.match(r.turn.text, /our lab team will assist you shortly/);
    const labels=sent.find(x=>x.url.endsWith('/labels'));
    assert.deepEqual(labels.body.labels, ['human-requested','sahara-lab','priority']);
    assert.ok(sent.some(x=>x.body?.private===true && /Lab request: Question about a result/.test(x.body.content)));
    const list=(await call('/healthcare/handovers')).data;
    assert.equal(list.list.length, 1); assert.equal(list.list[0].priority, 1); assert.equal(list.list[0].category, 'lab');
    assert.equal(list.stats.lab, 1);
    const id=list.list[0].id;
    assert.equal((await call('/healthcare/handovers', {method:'PATCH', body:{id, action:'claim'}})).data.card.claimed_by, 'reception@sahara.test');
    const closed=(await call('/healthcare/handovers', {method:'PATCH', body:{id, action:'close'}})).data.card;
    assert.equal(closed.status, 'closed');
    assert.ok(leadPatches.some(p=>p.Handover==='No'));
    const st=JSON.parse(db.prepare('SELECT data_json FROM healthcare_sahara_state').get().data_json);
    assert.equal(st.stage, 'closed');
  });
});

test('red flag → emergency message with 998 and an urgent card; CV → non-patient card', async ()=>{
  await run(async ({say, db})=>{
    const r=await say('my father has chest pain');
    assert.match(r.turn.text, /998/); assert.equal(r.turn.route, 'human');
    const card=db.prepare('SELECT * FROM healthcare_handovers').get();
    assert.equal(card.reason, 'emergency'); assert.equal(card.priority, 1);
  });
  await run(async ({say, db})=>{
    await say('I want to send my CV for nurse job');
    const r=await say('Priya Menon');
    assert.match(r.turn.text, /Passed to our team/);
    assert.equal(db.prepare('SELECT category FROM healthcare_handovers').get().category, 'job');
  });
});

test('settings save, and an unclaimed card is escalated once', async ()=>{
  await run(async ({call, say, db, sent, env})=>{
    assert.equal((await call('/healthcare/sahara-settings', {method:'PATCH', body:{office_open:'00:00', office_close:'23:59', office_days:'0,1,2,3,4,5,6', reply_minutes:5, review_link:'https://g.page/r/x'}})).data.ok, true);
    assert.equal((await call('/healthcare/sahara-settings')).data.review_link, 'https://g.page/r/x');
    await say('chest pain');
    db.prepare(`UPDATE healthcare_handovers SET created_at=?`).run(new Date(Date.now()-20*60000).toISOString());
    const before=sent.length;
    await runSaharaEscalationsForAllClients(env);
    const card=db.prepare("SELECT escalated_at FROM healthcare_handovers").get();
    assert.ok(card.escalated_at);
    assert.ok(sent.slice(before).some(x=>/Escalated/.test(x.body?.content||"")));
    await runSaharaEscalationsForAllClients(env);
    assert.equal(sent.slice(before).filter(x=>/Escalated/.test(x.body?.content||"")).length, 1);
  });
});

test('staff talking in the chat: the bot stays quiet but saves the details; an unanswered question goes to the team', async ()=>{
  await run(async ({say, db, state})=>{
    for(const t of ['hi', 'SAHARA_LANG:en', 'SAHARA_WHO:patient', 'SAHARA_PT:new', 'SAHARA_CONSENT:yes']) await say(t);
    // Reception asks the time in the chat; the patient answers them → no bot reply, the time is saved.
    state.history=[{role:'assistant', content:'Thank you. What is the patient\'s full name?'},
      {role:'assistant', by:'agent', agent:'Reception', content:'what time do you need', ts:new Date().toISOString()}];
    let r=await say('Around 3pm between 4pm or after 9 any time');
    assert.deepEqual(r, {silent:true, reason:'staff_active'});
    const ctx=()=>JSON.parse(db.prepare('SELECT data_json FROM healthcare_sahara_state').get().data_json);
    assert.match(ctx().pref_time, /3pm/);
    // The patient's name is saved, but the bot sends no date-of-birth prompt over the staff member.
    r=await say('Ali Imran'); assert.deepEqual(r, {silent:true, reason:'staff_active'});
    assert.equal(ctx().name, 'Ali Imran'); assert.equal(ctx().stage, 'p_dob');
    // Staff no longer active: the date of birth is asked once; a non-answer → the team, not the same question again.
    state.history=[{role:'assistant', content:'Thank you. What is the patient\'s full name?'}];
    r=await say('not sure'); assert.match(r.turn.text, /date/);
    state.history=[{role:'assistant', content:r.turn.text}];
    r=await say('not sure'); assert.equal(r.turn.route, 'human'); assert.match(r.turn.text, /continue with you here/);
    assert.equal(ctx().stage, 'handed_over');
    const card=db.prepare('SELECT reason, summary FROM healthcare_handovers').get();
    assert.equal(card.reason, 'no_answer'); assert.match(card.summary, /Preferred time: Around 3pm/);
  });
});

test('staff replies kept only in the Chats thread are read too', async ()=>{
  await run(async ({say, db, state})=>{
    for(const t of ['hi', 'SAHARA_LANG:en', 'SAHARA_WHO:patient', 'SAHARA_PT:new', 'SAHARA_CONSENT:yes']) await say(t);
    state.history=[];
    db.exec(`CREATE TABLE IF NOT EXISTS lead_messages (id INTEGER PRIMARY KEY, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT, sender_type TEXT, sender_name TEXT)`);
    db.prepare(`INSERT INTO lead_messages (lead_id, role, content, ts, sender_type, sender_name) VALUES (77,'assistant','what time do you need',?, 'agent','Reception')`).run(new Date().toISOString());
    assert.deepEqual(await say('after 9 any time'), {silent:true, reason:'staff_active'});
  });
});

test('staff / partner numbers and doctors get no bot; two first messages get one welcome; taps show as titles', async ()=>{
  await run(async ({call, say, state, env, client, cid, db})=>{
    await call('/healthcare/sahara-settings', {method:'PATCH', body:{staff_phones:'0501234567', jobs_email:'info@saharamedicalcentre.ae'}});
    const st=(await call('/healthcare/sahara-settings')).data;
    assert.equal(st.staff_phones, '0501234567'); assert.equal(st.jobs_email, 'info@saharamedicalcentre.ae');
    assert.deepEqual(await say('hi'), {silent:true, reason:'staff_contact'});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM healthcare_sahara_state').get().n, 0);
    await call('/healthcare/sahara-settings', {method:'PATCH', body:{staff_phones:''}});
    state.name='Dr. Jubila';
    assert.deepEqual(await say('please check the slot for my patient'), {silent:true, reason:'staff_contact'});
    state.name='Rimsha';
    // "Hi" and "Hello" at once: one welcome, the other stays quiet.
    const [a, b]=await Promise.all([engineSaharaTurn(env, client, cid, state, 'hi'), engineSaharaTurn(env, client, cid, state, 'hello')]);
    assert.equal([a, b].filter(x=>x?.turn).length, 1);
    assert.equal([a, b].filter(x=>x?.silent && x.reason==='duplicate_greeting').length, 1);
    const r=await say('SAHARA_LANG:en');
    assert.equal(r.turn.historyUserText, 'English');
  });
});
