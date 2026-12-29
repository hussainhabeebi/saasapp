// Admin → Edit client → "Custom dashboard" is stored in D1 (client_dashboards), not a NocoDB
// column, and handed to dashboard.html on the client record so it opens flight-crm.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';
import { cmAll, cmByEmail, cmGet, cmPut, _resetClientsMirror } from './clients-d1.js';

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
// records: NocoDB client rows by id (the legacy column). Every NocoDB write is counted — the toggle
// must not depend on NocoDB any more.
async function run(records, fn){
  const db=new DatabaseSync(':memory:');
  const env={SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)};
  const nc={writes:0};
  const realFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=String(url);
    if(opts.method && opts.method!=='GET'){ nc.writes++; return Response.json({}); }
    const m=u.match(new RegExp(`/tables/${CLIENTS}/records/(\\d+)`));
    if(m) return records[m[1]]?Response.json(records[m[1]]):new Response('{}', {status:404});
    return Response.json({list:[]});
  };
  const call=async (path, {method='GET', token, body}={})=>{
    const r=await worker.fetch(new Request('https://worker.test'+path, {method, headers:{...(token?{Authorization:`Bearer ${token}`}:{}), 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})}), env, {waitUntil(){}});
    return {status:r.status, data:await r.json()};
  };
  try{ return await fn({env, db, nc, call, admin:await sign(env.SESSION_SIGNING_KEY, {role:'admin'}), client:cid=>sign(env.SESSION_SIGNING_KEY, {cid})}); }
  finally{ globalThis.fetch=realFetch; }
}


test('admin sets the custom dashboard in D1 with no NocoDB write; list and validation', async ()=>{
  await run({201:{Id:201, client_name:'Zamra Travels'}}, async ({db, nc, call, admin, client})=>{
    const set=await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:201, custom_dashboard:'flight-crm'}});
    assert.equal(set.status, 200);
    assert.equal(set.data.custom_dashboard, 'flight-crm');
    assert.equal(nc.writes, 0);
    assert.equal(db.prepare(`SELECT custom_dashboard FROM client_dashboards WHERE client_id=201`).get().custom_dashboard, 'flight-crm');
    assert.deepEqual((await call('/admin/custom-dashboard', {token:admin})).data.dashboards, [{client_id:201, custom_dashboard:'flight-crm'}]);
    assert.equal((await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:201, custom_dashboard:'nope'}})).status, 400);
    assert.equal((await call('/admin/custom-dashboard', {method:'POST', token:await client(201), body:{client_id:201, custom_dashboard:''}})).status, 401);
    await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:201, custom_dashboard:''}});
    assert.equal(db.prepare(`SELECT custom_dashboard FROM client_dashboards WHERE client_id=201`).get().custom_dashboard, '');
  });
});

test('the signed-in client record carries the D1 choice over the NocoDB value', async ()=>{
  await run({202:{Id:202, client_name:'Zamra Travels', authentik_email:'boss@x.com'}}, async ({env, call, admin})=>{
    await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:202, custom_dashboard:'flight-crm'}});
    const tok=await sign(env.SESSION_SIGNING_KEY, {cid:202, email:'boss@x.com'});
    const me=await call('/session/me', {token:tok});
    assert.equal(me.status, 200, JSON.stringify(me.data));
    assert.equal(me.data.client.custom_dashboard, 'flight-crm');
  });
});

test('an older Admin page sending custom_dashboard in the NocoDB PATCH still lands in D1', async ()=>{
  await run({203:{Id:203, client_name:'Zamra Travels'}}, async ({db, call, admin})=>{
    await call(`/admin/nocodb/api/v2/tables/${CLIENTS}/records`, {method:'PATCH', token:admin, body:{Id:203, custom_dashboard:'flight-crm', client_name:'Zamra Travels'}});
    assert.equal(db.prepare(`SELECT custom_dashboard FROM client_dashboards WHERE client_id=203`).get()?.custom_dashboard, 'flight-crm');
  });
});

test('a choice saved only in D1\'s copy of the client (before client_dashboards) still opens the custom dashboard', async ()=>{
  await run({204:{Id:204, client_name:'Zamra Travels', authentik_email:'boss@x.com'}}, async ({env, call})=>{
    _resetClientsMirror();
    await cmPut(env, {Id:204, client_name:'Zamra Travels', authentik_email:'boss@x.com', custom_dashboard:'flight-crm'});
    const me=await call('/session/me', {token:await sign(env.SESSION_SIGNING_KEY, {cid:204, email:'boss@x.com'})});
    assert.equal(me.status, 200, JSON.stringify(me.data));
    assert.equal(me.data.client.custom_dashboard, 'flight-crm');
  });
});

test('the account owner / an admin picks the dashboard skin from the app; staff cannot', async ()=>{
  const rec={Id:205, client_name:'Zamra Travels', authentik_email:'boss@x.com', team_emails:'staff@x.com,mgr@x.com',
    team_permissions:JSON.stringify({'mgr@x.com':{role:'admin'}, 'staff@x.com':{role:'agent'}})};
  await run({205:rec}, async ({env, db, nc, call})=>{
    const as=email=>sign(env.SESSION_SIGNING_KEY, {cid:205, email});
    assert.equal((await call('/dashboard-skin', {method:'POST', body:{skin:'flight-crm'}})).status, 401);
    assert.equal((await call('/dashboard-skin', {method:'POST', token:await as('staff@x.com'), body:{skin:'flight-crm'}})).status, 403);
    assert.equal((await call('/dashboard-skin', {method:'POST', token:await as('boss@x.com'), body:{skin:'nope'}})).status, 400);
    const set=await call('/dashboard-skin', {method:'POST', token:await as('boss@x.com'), body:{skin:'flight-crm'}});
    assert.equal(set.status, 200, JSON.stringify(set.data));
    assert.equal(nc.writes, 0);
    assert.equal((await call('/session/me', {token:await as('staff@x.com')})).data.client.custom_dashboard, 'flight-crm');
    // Scallops (scallops.html): the enquiry & quotation skin for destination / tour operators.
    assert.equal((await call('/dashboard-skin', {method:'POST', token:await as('mgr@x.com'), body:{skin:'scallops'}})).status, 200);
    assert.equal((await call('/session/me', {token:await as('staff@x.com')})).data.client.custom_dashboard, 'scallops');
    // KMC (kmc.html): Kerala Mountaineering Club — pipeline, trip accounts, travel inbox, campaigns, drips.
    assert.equal((await call('/dashboard-skin', {method:'POST', token:await as('mgr@x.com'), body:{skin:'kmc'}})).status, 200);
    assert.equal((await call('/session/me', {token:await as('staff@x.com')})).data.client.custom_dashboard, 'kmc');
    assert.equal((await call('/dashboard-skin', {method:'POST', token:await as('mgr@x.com'), body:{skin:''}})).status, 200);
    const row=db.prepare(`SELECT custom_dashboard, updated_by FROM client_dashboards WHERE client_id=205`).get();
    assert.equal(row.custom_dashboard, ''); assert.equal(row.updated_by, 'mgr@x.com');
  });
});

test('KMC picked as the dashboard: the server knows the account is KMC, and the Inbox follows its stages', async ()=>{
  const rec={Id:206, client_name:'KMC', industry:'other', authentik_email:'boss@x.com'};
  await run({206:rec}, async ({env, db, call, admin})=>{
    _resetClientsMirror();
    db.exec(readFileSync(new URL('./migrations/0076_lead_messages.sql', import.meta.url), 'utf8'));
    await cmPut(env, rec);
    const tok=await sign(env.SESSION_SIGNING_KEY, {cid:206, email:'boss@x.com'});
    const plain=await call('/chats/v2/bootstrap', {token:tok});
    assert.equal(plain.status, 200, JSON.stringify(plain.data)); assert.equal(plain.data.board_stages, null);
    assert.equal((await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:206, custom_dashboard:'kmc'}})).status, 200);
    for(const c of [await cmGet(env, 206), (await cmAll(env)).find(x=>x.Id===206), await cmByEmail(env, 'boss@x.com')]) assert.equal(c.custom_dashboard, 'kmc');
    // NocoDB's row (no such column) arriving again does not lose the choice.
    await cmPut(env, rec);
    assert.equal((await cmGet(env, 206)).custom_dashboard, 'kmc');
    const boot=await call('/chats/v2/bootstrap', {token:tok});
    assert.equal(boot.status, 200, JSON.stringify(boot.data));
    assert.ok(boot.data.board_stages?.some(x=>x.key==='c_qualified'&&x.label==='Qualified'));
    // Marked Qualified on the KMC board while the general Stage is still "new".
    db.prepare(`INSERT INTO conversations (lead_id, client_id, name, stage, travel_status, synced, last_message_at, updated_at) VALUES (9,206,'Customer','new','c_qualified',1,?,?)`).run(new Date().toISOString(), new Date().toISOString());
    const row=(await call('/chats/v2/list', {token:tok})).data.rows.find(r=>r.lead_id===9);
    assert.equal(row.board_stage, 'c_qualified'); assert.equal(row.board_stage_label, 'Qualified');
    // The dashboard table unreadable: the client is still found, never "no clients".
    db.exec('ALTER TABLE client_dashboards RENAME TO gone');
    assert.equal((await cmGet(env, 206)).client_name, 'KMC'); assert.equal((await cmAll(env)).length, 1);
    db.exec('ALTER TABLE gone RENAME TO client_dashboards');
    // Switched back to the standard dashboard: general stages again.
    await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:206, custom_dashboard:''}});
    assert.equal((await cmGet(env, 206)).custom_dashboard, '');
    assert.equal((await call('/chats/v2/bootstrap', {token:tok})).data.board_stages, null);
  });
});

test('the Hospitality Skin switches a hospitality account to the Hillora chat flow, and no other account', async ()=>{
  await run({221:{Id:221, client_name:'Hill Stays', industry:'hospitality', hospitality_enabled:'Yes', hospitality_style:'hotel', authentik_email:'boss@x.com'}, 222:{Id:222, client_name:'Zamra Travels', industry:'travel', authentik_email:'boss@x.com'}}, async ({env, db, nc, call, admin})=>{
    const pick=async cid=>call('/dashboard-skin', {method:'POST', token:await sign(env.SESSION_SIGNING_KEY, {cid, email:'boss@x.com'}), body:{skin:'hospitality'}});
    const travel=await pick(222);
    assert.deepEqual([travel.status, travel.data.chat_flow, nc.writes], [200, undefined, 0]);
    const hosp=await pick(221);
    assert.equal(hosp.status, 200); assert.equal(hosp.data.chat_flow, 'hillora', JSON.stringify(hosp.data));
    assert.equal(db.prepare(`SELECT custom_dashboard FROM client_dashboards WHERE client_id=221`).get().custom_dashboard, 'hospitality');
    assert.equal((await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:221, custom_dashboard:'hospitality'}})).data.chat_flow, 'hillora');
  });
});

test('the Travel Agency dashboard starts a travel account on the Airindia flow, and keeps a style already chosen', async ()=>{
  const c=(Id, x)=>({Id, client_name:'Agency '+Id, authentik_email:'boss@x.com', ...x});
  await run({231:c(231,{industry:'travel'}), 232:c(232,{industry:'travel'}), 233:c(233,{industry:'hospitality', hospitality_enabled:'Yes', hospitality_style:'hotel'}), 234:c(234,{industry:'travel', lt_chat_style:'mountaineers'})}, async ({env, db, nc, call, admin})=>{
    const tok=cid=>sign(env.SESSION_SIGNING_KEY, {cid, email:'boss@x.com'});
    const pick=async cid=>call('/dashboard-skin', {method:'POST', token:await tok(cid), body:{skin:'travel-agency'}});
    const stored=cid=>JSON.parse(db.prepare(`SELECT travel_settings FROM live_travel_wa_menu WHERE client_id=?`).get(cid)?.travel_settings||'{}');
    // Not a travel account: the skin is saved, the bot is left alone.
    const hosp=await pick(233);
    assert.deepEqual([hosp.status, hosp.data.chat_flow, nc.writes], [200, undefined, 0]);
    // No style chosen yet (other Travel Settings saved): only the style changes.
    assert.equal((await call('/live-travel/travel-settings', {method:'PUT', token:await tok(231), body:{lt_fare_options:3, lt_airindia_bot_name:'Maya'}})).status, 200);
    assert.equal((await pick(231)).data.chat_flow, 'airindia');
    assert.deepEqual([stored(231).lt_chat_style, stored(231).lt_fare_options, stored(231).lt_airindia_bot_name], ['airindia', 3, 'Maya']);
    assert.equal(db.prepare(`SELECT custom_dashboard FROM client_dashboards WHERE client_id=231`).get().custom_dashboard, 'travel-agency');
    // Already on another style: kept, in D1 or on the client record.
    await call('/live-travel/travel-settings', {method:'PUT', token:await tok(232), body:{lt_chat_style:'flyindo'}});
    const kept=(await call('/admin/custom-dashboard', {method:'POST', token:admin, body:{client_id:232, custom_dashboard:'travel-agency'}})).data;
    assert.deepEqual([kept.chat_flow, kept.chat_flow_kept, stored(232).lt_chat_style], [undefined, 'flyindo', 'flyindo']);
    assert.equal((await pick(234)).data.chat_flow_kept, 'mountaineers');
  });
});

test('the Travel Agency dashboard is still saved when the chat flow cannot be switched on', async ()=>{
  await run({235:{Id:235, client_name:'A', industry:'travel', authentik_email:'boss@x.com'}}, async ({env, db, call})=>{
    const token=await sign(env.SESSION_SIGNING_KEY, {cid:235, email:'boss@x.com'}), body={skin:'travel-agency'};
    await call('/live-travel/travel-settings', {method:'PUT', token, body:{lt_fare_options:3}});
    db.prepare(`UPDATE live_travel_wa_menu SET travel_settings='{broken' WHERE client_id=235`).run();
    const r=await call('/dashboard-skin', {method:'POST', token, body});
    assert.equal(r.status, 200); assert.match(r.data.chat_flow_error, /Airindia/);
    assert.equal(db.prepare(`SELECT travel_settings FROM live_travel_wa_menu WHERE client_id=235`).get().travel_settings, '{broken');
    assert.equal(db.prepare(`SELECT custom_dashboard FROM client_dashboards WHERE client_id=235`).get().custom_dashboard, 'travel-agency');
  });
});
