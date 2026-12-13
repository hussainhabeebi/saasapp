// Hillora (hospitality-hillora.js) end to end on an in-memory D1 with the real Hospitality and
// Hospitality Pro tables: intro → details form → auto handover; and a guest already mid-payment
// from the earlier flow → "paid" → confirmed (hpConfirmHold) → confirmation + voucher.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { engineHilloraTurn, hospHilloraBookingConfirmed } from './worker.js';
import { hpConfirmHold } from './hospitality-pro.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}
const MIGRATIONS=['0009_hospitality.sql', '0010_hospitality_media.sql', '0109_hospitality_pro.sql'];

async function run(fn, {settings=null}={}){
  const cid=7;
  const db=new DatabaseSync(':memory:');
  for(const m of MIGRATIONS) db.exec(readFileSync(new URL(`./migrations/${m}`, import.meta.url), 'utf8'));
  db.exec(`CREATE TABLE hospitality_properties (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, active INTEGER DEFAULT 1);
    ALTER TABLE hospitality_units ADD COLUMN property_id INTEGER; ALTER TABLE hospitality_units ADD COLUMN bedrooms INTEGER;
    CREATE TABLE hosp_h3_state (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, location TEXT NOT NULL DEFAULT '', property TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '', updated_at TEXT, form TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, lead_id));`);
  const unit=db.prepare(`INSERT INTO hospitality_units (id, client_id, name, unit_type, capacity_adults, capacity_children, amenities, base_rate, weekend_rate, description, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  unit.run(1, cid, 'Mist Resort Room', 'Resort', 2, 1, 'Infinity pool\nRestaurant', 8000, null, '', 'now');
  unit.run(2, cid, 'Pine Homestay', 'Homestay', 4, 2, 'Private pool\nBonfire', 6000, 7000, 'No pets.', 'now');
  unit.run(3, cid, 'Tea Homestay', 'Homestay', 4, 2, 'Garden', 4000, null, '', 'now');
  unit.run(4, cid, 'Hill Cottage', 'Homestay', 2, 0, 'Valley view', 0, null, '', 'now'); // no rate set
  // Tea Homestay is booked over the 20th; Pine has a festival rate on the 21st.
  db.prepare(`INSERT INTO hospitality_bookings (client_id, unit_id, check_in, check_out, status, created_at) VALUES (?,?,?,?,?,?)`).run(cid, 3, '2026-12-19', '2026-12-21', 'confirmed', 'now');
  db.prepare(`INSERT INTO hospitality_rate_overrides (client_id, unit_id, date, rate, created_at) VALUES (?,?,?,?,?)`).run(cid, 2, '2026-12-21', 9000, 'now');
  if(settings) db.prepare(`INSERT INTO hosp_pro_settings (client_id, config_json, updated_at) VALUES (?,?,?)`).run(cid, JSON.stringify(settings), 'now');
  const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)};
  const client={Id:cid, client_name:'Hillora Tales Vagamon', hospitality_enabled:'Yes', hospitality_style:'hillora', industry:'hospitality', language:'en',
    chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'x', hillora_staff_phone:'+91 98765 43210', support_phone:'+91 98765 43210'};
  const state={phone:'919800000001', convId:55, leadId:42, lead:{Id:42, Phone:'919800000001'}, stage:'new', history:[], qualAnswers:{}};
  const sent=[];
  const realFetch=globalThis.fetch;
  globalThis.fetch=async (url, opts={})=>{
    const u=String(url);
    if(u.startsWith('https://cw.test')){
      let body=opts.body;
      if(body instanceof FormData){ const o={}; for(const [k, v] of body.entries()) o[k]=v; body=o; }
      else if(typeof body==='string') body=JSON.parse(body);
      sent.push({url:u, body});
      return Response.json({id:sent.length});
    }
    if(u.includes('/records/42')) return Response.json({Id:42, Phone:state.phone, Name:'Asha', QualAnswers:JSON.stringify(state.qualAnswers)});
    return Response.json({list:[]});
  };
  // One guest message: the turn is sent and its state saved, as handleEngineWebhook does.
  const say=async (text, {isNewLead=false, mediaType='text', mediaUrl=''}={})=>{
    const from=sent.length;
    const r=await engineHilloraTurn(env, client, cid, state, text, isNewLead, {mediaType, mediaUrl});
    if(r){
      if(r.turn.deliver) await r.turn.deliver();
      if(r.patch()){
        const cur=db.prepare(`SELECT * FROM hosp_h3_state WHERE client_id=? AND lead_id=?`).get(cid, 42)||{};
        const next={unit:'', form:'', property:'', ...cur, ...r.patch()};
        db.prepare(`INSERT OR REPLACE INTO hosp_h3_state (client_id, lead_id, location, property, unit, form, updated_at) VALUES (?,?,?,?,?,?,?)`)
          .run(cid, 42, '', next.property||'', next.unit||'', next.form||'', 'now');
      }
      if(r.turn.qualAnswers) state.qualAnswers=r.turn.qualAnswers;
    }
    return {r, out:sent.slice(from).filter(x=>String(x.body?.private)!=='true')};
  };
  const ctx=()=>({...db.prepare(`SELECT unit, form FROM hosp_h3_state WHERE client_id=? AND lead_id=?`).get(cid, 42)});
  const deps={getClientById:async()=>client, reportOpsError:async()=>{}, sendText:async()=>true, sendButtons:async()=>null,
    customConfirm:(env, c, hold, bookingId, o)=>hospHilloraBookingConfirmed(env, c, hold, bookingId, o)};
  try{ return await fn({say, ctx, state, sent, db, env, deps, cid}); }
  finally{ globalThis.fetch=realFetch; }
}
const content=x=>String(x.body?.content||'');
const items=x=>{ let a=x.body?.content_attributes; if(typeof a==='string'){ try{ a=JSON.parse(a); }catch(e){ a={}; } } return (a?.items||[]).map(i=>i.title); };
const DETAILS='Name: Asha\nCheck-in Date: 20 Dec 2026\nCheck-out Date: 22 Dec 2026\nHow many rooms: 1\nRequirement: Homestay\nPool Preference: With Pool\nAdults (Above 12 years): 2\nAge 6–12 years: 1\nBelow 6 years: 0';

const setCtx=(db, cid, form, unit='')=>db.prepare(`INSERT OR REPLACE INTO hosp_h3_state (client_id, lead_id, location, property, unit, form, updated_at) VALUES (?,?,?,?,?,?,?)`).run(cid, 42, '', '', unit, form, 'now');

test('intro → details form → auto handover to the team (no options, no payment)', ()=>run(async({say, ctx, state, sent, db, cid})=>{
  let {r, out}=await say('Hi', {isNewLead:true});
  assert.match(content(out[0]), /^Greetings From \*Hillora Tales Vagamon\* 🌲😊/);
  assert.equal(ctx().form, 'sent');

  // A question in between is the AI's; the form is not repeated.
  ({r}=await say('is breakfast included with the homestay?'));
  assert.equal(r, null);

  const from=sent.length;
  ({r, out}=await say(DETAILS));
  assert.equal(r.turn.route, 'human');
  assert.equal(r.turn.next, 'human_handover');
  assert.equal(r.turn.leadFields.Handover, 'Yes');
  assert.equal(r.leadPatch.Name, 'Asha');
  assert.equal(ctx().form, 'done');
  assert.equal(state.qualAnswers.hillora_name, 'Asha');
  assert.equal(state.qualAnswers.hillora_checkin, '2026-12-20');
  assert.equal(state.qualAnswers.hillora_adults, '2');
  const all=sent.slice(from);
  assert.ok(!all.some(x=>/Available Stay Options|Booking Details|Option \d –/.test(content(x))));
  assert.ok(all.some(x=>/Hillora — stay details received/.test(content(x)) && /Check-in Date: 2026-12-20/.test(content(x))));
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM hosp_pro_holds`).get().n, 0);
}));

test('details without dates still hand over — nothing is asked again', ()=>run(async({say, ctx, state})=>{
  await say('hello', {isNewLead:true});
  const {r, out}=await say('Name: Ravi\nHow many rooms: 1\nRequirement: Homestay');
  assert.equal(r.turn.route, 'human');
  assert.ok(!out.some(x=>/please also share/.test(content(x))));
  assert.equal(ctx().form, 'done');
  assert.equal(state.qualAnswers.hillora_name, 'Ravi');
}));

test('Rahul\'s free-text reply → handover', ()=>run(async({say, ctx})=>{
  await say('Hi', {isNewLead:true});
  const {r}=await say('Rahul kumar R\nDec 31\nJan 1\n10to 12\nAvailable\nWith pool');
  assert.equal(r.turn.route, 'human');
  assert.equal(ctx().form, 'done');
}));

test('a stay named before the intro: the form naming it, then the handover carries it', ()=>run(async({say, ctx, state})=>{
  let {out}=await say('Mist Resort Room', {isNewLead:true});
  assert.ok(out.some(x=>/great choice![\s\S]*Please provide the following details/.test(content(x))));
  assert.deepEqual(ctx(), {unit:'Mist Resort Room', form:'sent'});
  // Once the form is out a stay name is the AI's — no photos, no options.
  let r;
  ({r}=await say('Pine Homestay'));
  assert.equal(r, null);
  ({r}=await say(DETAILS));
  assert.equal(r.turn.route, 'human');
  assert.equal(state.qualAnswers.hillora_unit, 'Mist Resort Room');
}));

test('a photo is the AI\'s', ()=>run(async({say})=>{
  const {r}=await say('', {mediaType:'image', mediaUrl:'https://x/photo.jpg'});
  assert.equal(r, null);
}));

test('a guest already mid-payment from the earlier flow: "paid" → staff confirm → confirmation + voucher', ()=>run(async({say, ctx, state, sent, db, env, deps, cid})=>{
  state.qualAnswers={hillora_name:'Asha', hillora_checkin:'2026-12-20', hillora_checkout:'2026-12-22', hillora_rooms:'1', hillora_adults:'2', hillora_kids_6_12:'1'};
  const now=new Date().toISOString(), later=new Date(Date.now()+3600e3).toISOString();
  db.prepare(`INSERT INTO hosp_pro_holds (client_id, unit_id, lead_id, conv_id, guest_name, guest_phone, check_in, check_out, nights, adults, children,
      room_total, discount_label, discount_amount, addons_json, addons_total, total_amount, deposit_amount, currency, status, expires_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,'[]',0,?,?,?,'active',?,?,?)`).run(cid, 2, 42, '55', 'Asha', state.phone, '2026-12-20', '2026-12-22', 2, 2, 1, 16000, 'Hillora · 1 room', 16000, 4000, 'INR', later, now, now);
  setCtx(db, cid, 'confirm', 'Pine Homestay');
  const {out}=await say('payment done');
  assert.equal(ctx().form, 'claimed');
  assert.match(content(out[0]), /noted your payment/);
  const hold=db.prepare(`SELECT * FROM hosp_pro_holds WHERE client_id=?`).get(cid);
  assert.equal(hold.status, 'payment_claimed');

  const from=sent.length;
  const conf=await hpConfirmHold(env, deps, cid, hold.id, {paymentRef:'UPI 12345'});
  assert.equal(conf.ok, true);
  const after=sent.slice(from);
  assert.ok(after.some(x=>/Booking Confirmed!/.test(content(x))));
  const pdf=after.find(x=>x.body?.['attachments[]']);
  assert.ok(pdf, 'voucher PDF sent');
  assert.match(pdf.body['attachments[]'].name, /^Booking-Voucher-HT-\d{5}\.pdf$/);
  assert.equal(ctx().form, 'booked');
}));
