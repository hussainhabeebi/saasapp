// Hospitality Skin (hospitality-skin.js): the money, the payments, the stay options and the chat flow
// switch, against the real hospitality migrations on node:sqlite. No network.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleHospitalitySkin, hilloraFlowApplies } from './hospitality-skin.js';
import { HILLORA_INTRO_DEFAULT } from './hospitality-hillora.js';

const OWNER='owner@x.com', STAFF='staff@x.com', CID=7;
function d1(db){
  return {prepare(sql){ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; }};
}
let db, client, patches, asked;
beforeEach(()=>{
  db=new DatabaseSync(':memory:');
  for(const f of ['0009_hospitality.sql','0010_hospitality_media.sql','0066_resort_properties.sql','0067_hospitality_units_resort_fields.sql','0092_hospitality_property_location.sql','0109_hospitality_pro.sql','0123_hospitality_suite.sql'])
    db.exec(readFileSync(new URL(`./migrations/${f}`, import.meta.url), 'utf8'));
  db.prepare(`INSERT INTO hospitality_units (id, client_id, name, capacity_adults, base_rate, currency, active, created_at) VALUES (1,?,'Mist Villa',4,5000,'INR',1,'x'),(2,99,'Other account',4,5000,'INR',1,'x')`).run(CID);
  db.prepare(`INSERT INTO hospitality_bookings (id, client_id, unit_id, check_in, check_out, nights, guest_name, status, total_amount, currency, created_at, deposit_amount) VALUES (1,?,1,'2026-12-10','2026-12-12',2,'Anu','confirmed',10000,'INR','x',2000),(2,99,2,'2026-12-10','2026-12-12',2,'Not yours','confirmed',9000,'INR','x',0)`).run(CID);
  client={Id:CID, authentik_email:OWNER, hospitality_enabled:'Yes', hospitality_style:'hotel', team_permissions:'{}'}; patches=[]; asked=[];
});
async function call(path, {body, email=OWNER, method=body?'POST':'GET'}={}){
  const deps={json:(d, s=200)=>Response.json(d, {status:s}), requireSession:async()=>email?{cid:CID, email}:null, getClientById:async()=>({...client}), seesAll:(c, e)=>e===OWNER,
    ensureClientColumns:async()=>{}, patchClientFields:async(env, id, p)=>{ patches.push(p); Object.assign(client, p); }, now:()=>Date.parse('2026-12-05T20:00:00Z'),
    options:async(env, cid, f, lead)=>{ asked.push({f, lead}); return [{unit:{id:1, name:'Mist Villa', unit_type:'Pool Villa', capacity_adults:4}, quote:{priced:true, nights:2, rooms:1, total:10000, per_night:5000, currency:'INR'}}]; }};
  const url=new URL('https://w.test/hospitality/skin/'+path);
  const r=await handleHospitalitySkin(new Request(url, {method, ...(body?{body:JSON.stringify(body)}:{})}), {DB:d1(db)}, deps, url);
  return {status:r.status, d:await r.json()};
}
const money=async()=>(await call('accounts')).d.bookings[0].money;

test('accounts: only this account, day in India time, money worked out', async()=>{
  const {d}=await call('accounts');
  assert.equal(d.today, '2026-12-06');
  assert.deepEqual([d.bookings.length, d.units.length, d.bookings[0].ref], [1, 1, 'HT-00001']);
  assert.deepEqual([d.bookings[0].money.received, d.bookings[0].money.balance], [2000, 8000]);
});

test('payments add to the advance typed on the booking; repeats and overpaying ask first', async()=>{
  const pay=x=>call('payments', {body:{booking_id:1, kind:'deposit', amount:3000, method:'UPI', ref:'T1', ...x}});
  assert.equal((await pay()).status, 200);
  assert.deepEqual([(await money()).received, (await money()).balance], [5000, 5000]);
  assert.equal((await pay()).d.code, 'possible_duplicate');
  assert.equal((await pay({ref:'T2', amount:9000})).d.code, 'overpay');
  assert.equal((await pay({ref:'T2', amount:9000, confirm_overpay:true})).status, 200);
  assert.equal((await pay({amount:0})).status, 400);
  assert.equal((await pay({booking_id:2})).status, 404);               // another account's booking
});

test('refunds stop at what was received; a cancelled entry stops counting but stays listed', async()=>{
  assert.equal((await call('payments', {body:{booking_id:1, kind:'refund', amount:2500}})).status, 400);
  const {d}=await call('payments', {body:{booking_id:1, kind:'refund', amount:500}});
  assert.equal((await money()).refunded, 500);
  assert.equal((await call('payments/void', {body:{id:d.id, reason:'typo'}, email:STAFF})).status, 403);
  assert.equal((await call('payments/void', {body:{id:d.id}})).status, 400);
  assert.equal((await call('payments/void', {body:{id:d.id, reason:'typo'}})).status, 200);
  assert.equal((await money()).refunded, 0);
  const p=(await call('accounts')).d.payments[0];
  assert.equal(p.status, 'void'); assert.match(p.note, /cancelled by owner@x\.com: typo/);
});

test('options: the guest count is checked against capacity, and dates must make sense', async()=>{
  const {d}=await call('options?checkin=2026-12-20&checkout=2026-12-22&guests=3&rooms=1&type=Pool%20Villa&lead_id=5');
  assert.equal(asked[0].f.adults, asked[0].f.guests); assert.equal(asked[0].lead, 5);
  assert.match(d.options[0].text, /\{n\}/); assert.match(d.options[0].text, /Mist Villa/);
  assert.equal((await call('options?checkin=2026-12-22&checkout=2026-12-20')).status, 400);
});

test('chat flow: owner switches to Hillora and edits its texts; staff cannot', async()=>{
  assert.equal((await call('flow')).d.active, false);
  assert.equal((await call('flow', {body:{use:true}, email:STAFF})).status, 403);
  const {d}=await call('flow', {body:{use:true}});
  assert.equal(d.active, true); assert.equal(d.intro_default, HILLORA_INTRO_DEFAULT);
  assert.deepEqual(patches, [{hospitality_enabled:'Yes', hospitality_style:'hillora'}]);
  assert.equal((await call('flow', {body:{hillora_staff_phone:'12'}})).status, 400);
  assert.equal((await call('flow', {body:{hillora_terms:'No refunds', bot_reply_disabled:'Yes'}})).d.terms, 'No refunds');
  assert.deepEqual(patches[1], {hillora_terms:'No refunds'});          // nothing but the flow's own fields
});

test('hospitality off, no session, and a teammate without the module', async()=>{
  assert.equal((await call('accounts', {email:''})).status, 401);
  client.team_permissions=JSON.stringify({[STAFF]:{role:'staff', modules:['chats']}});
  assert.equal((await call('accounts', {email:STAFF})).status, 403);
  client.hospitality_enabled='No';
  assert.equal((await call('accounts')).d.code, 'hospitality_off');
});

test('picking the skin only switches the bot of accounts already in hospitality', ()=>{
  assert.equal(hilloraFlowApplies({industry:'hospitality'}), true);
  assert.equal(hilloraFlowApplies({industry:'other', hospitality_enabled:'Yes'}), true);
  assert.equal(hilloraFlowApplies({industry:'travel'}), false);
  assert.equal(hilloraFlowApplies(null), false);
});
