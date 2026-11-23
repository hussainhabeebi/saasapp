// Hillora (hospitality-hillora.js) end to end on an in-memory D1 with the real Hospitality and
// Hospitality Pro tables: greeting → details → live availability + rates → stay options → option
// → Booking Details + hold + payment → "paid" → confirmed (hpConfirmHold) → confirmation + voucher.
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

test('greeting → details → available options with rates → option → booking details → paid → confirmed + voucher', ()=>run(async({say, ctx, state, sent, db, env, deps, cid})=>{
  let {r, out}=await say('Hi', {isNewLead:true});
  assert.match(content(out[0]), /^Greetings From \*Hillora Tales Vagamon\* 🌲😊/);
  assert.equal(ctx().form, 'sent');

  ({r, out}=await say(DETAILS));
  assert.equal(r.leadPatch.Name, 'Asha');
  assert.equal(ctx().form, 'options');
  assert.equal(content(out[0]), '*Available Stay Options 🌲*');
  const cards=out.filter(x=>/^\*Option \d – /.test(content(x)));
  // Tea Homestay is booked; the homestay with a pool first, the rest by price; the unpriced one last.
  // Tea Homestay is booked; Hill Cottage (2 adults, no children) doesn't fit 2 adults + 1 child.
  assert.deepEqual(cards.map(x=>content(x).match(/^\*Option \d – ([^*]+)\*/)[1]), ['Pine Homestay', 'Mist Resort Room']);
  const pine=content(cards[0]);
  assert.match(pine, /💰 Total: \*₹16,000\* \(₹8,000\/night\)/); // 7,000 weekend (Sun) + 9,000 festival (Mon)
  assert.match(pine, /🏊 Pool: With Pool/);
  const list=out.find(x=>items(x).length);
  assert.equal(content(list), 'Please select your preferred stay option to proceed with the booking enquiry. 😊');
  assert.deepEqual(items(list), ['Pine Homestay', 'Mist Resort Room']);

  // AI in between: a question at the options step is the AI's.
  ({r}=await say('is breakfast included with the homestay?'));
  assert.equal(r, null);

  ({r, out}=await say('Pine Homestay'));
  assert.equal(ctx().form, 'confirm');
  const booking=content(out[0]);
  for(const re of [/^\*Booking Details 🌲\*/, /Stay: \*Pine Homestay\*/, /Rooms: 1/, /Guests: 2 Adults, 1 Child \(6–12\)/, /Total Amount: \*₹16,000\*/,
    /Advance to confirm: \*₹4,000\*/, /\*Please proceed with the payment to confirm your booking\.\*/, /reply \*PAID\*/]) assert.match(booking, re);
  const hold=db.prepare(`SELECT * FROM hosp_pro_holds WHERE client_id=?`).get(cid);
  assert.equal(hold.status, 'active');
  assert.equal(hold.total_amount, 16000);
  assert.equal(hold.deposit_amount, 4000);
  assert.equal(hold.check_in, '2026-12-20');

  // The held stay is not offered to another guest.
  ({r, out}=await say('payment done'));
  assert.equal(ctx().form, 'claimed');
  assert.match(content(out[0]), /noted your payment/);
  assert.equal(db.prepare(`SELECT status FROM hosp_pro_holds WHERE id=?`).get(hold.id).status, 'payment_claimed');
  assert.ok(sent.some(x=>String(x.body?.private)==='true' && /Hillora — guest says the payment for hold/.test(content(x))));

  // Staff confirm (or the Razorpay webhook): Hillora's confirmation and the voucher PDF.
  const from=sent.length;
  const conf=await hpConfirmHold(env, deps, cid, hold.id, {paymentRef:'UPI 12345'});
  assert.equal(conf.ok, true);
  const b=db.prepare(`SELECT * FROM hospitality_bookings WHERE id=?`).get(conf.booking_id);
  assert.equal(b.status, 'confirmed');
  assert.equal(b.total_amount, 16000);
  const after=sent.slice(from);
  const confirmed=after.find(x=>/Booking Confirmed!/.test(content(x)));
  assert.ok(confirmed);
  assert.match(content(confirmed), /Thank you for choosing \*Hillora Tales Vagamon\*/);
  assert.match(content(confirmed), new RegExp(`Booking ID: HT-${String(conf.booking_id).padStart(5, '0')}`));
  assert.match(content(confirmed), /Paid: ₹4,000 · Balance: ₹12,000/);
  const pdf=after.find(x=>x.body?.['attachments[]']);
  assert.ok(pdf, 'voucher PDF sent');
  assert.equal(pdf.body['attachments[]'].type, 'application/pdf');
  assert.match(pdf.body['attachments[]'].name, /^Booking-Voucher-HT-\d{5}\.pdf$/);
  const pdfText=new TextDecoder('latin1').decode(new Uint8Array(await pdf.body['attachments[]'].arrayBuffer()));
  for(const s of ['BOOKING VOUCHER', 'Asha', 'Pine Homestay', 'INR 16,000', 'UPI 12345']) assert.ok(pdfText.includes(s), s);
  // Pro's own generic message is not sent for Hillora.
  assert.ok(!after.some(x=>/We can't wait to host you/.test(content(x))));
  assert.equal(ctx().form, 'booked');
  // After the booking, chat is the AI's.
  ({r}=await say('thank you so much'));
  assert.equal(r, null);
}));

test('a payment screenshot counts as paid; elsewhere a photo is the AI\'s', ()=>run(async({say, ctx, db, cid})=>{
  let {r}=await say('https://x/photo.jpg', {mediaType:'image', mediaUrl:'https://x/photo.jpg'});
  assert.equal(r, null);
  await say('hello', {isNewLead:true});
  await say(DETAILS);
  await say('Mist Resort Room');
  assert.equal(ctx().form, 'confirm');
  ({r}=await say('', {mediaType:'image', mediaUrl:'https://x/receipt.jpg'}));
  assert.ok(r);
  assert.equal(ctx().form, 'claimed');
  assert.equal(db.prepare(`SELECT payment_ref FROM hosp_pro_holds WHERE client_id=?`).get(cid).payment_ref, 'https://x/receipt.jpg');
}, {settings:{deposit_pct:100}}));

test('full payment when the advance is 100%, with the Pro UPI / bank text', ()=>run(async({say})=>{
  await say('hi', {isNewLead:true});
  await say(DETAILS);
  const {out}=await say('Pine Homestay');
  assert.doesNotMatch(content(out[0]), /Advance to confirm/);
  assert.match(content(out[0]), /UPI: hillora@okhdfc/);
}, {settings:{deposit_pct:100, payment_instructions:'UPI: hillora@okhdfc'}}));

test('dates are the minimum: asked once, then never again; nothing free → other dates; no rate → the team', ()=>run(async({say, ctx, state})=>{
  await say('hello', {isNewLead:true});
  let {r, out}=await say('Name: Ravi\nHow many rooms: 1\nRequirement: Homestay');
  assert.match(content(out[0]), /please also share:\n\n\*Check-in Date:\*\n\*Check-out Date:\*$/);
  assert.doesNotMatch(content(out[0]), /Adults/);
  assert.equal(ctx().form, 'asked');
  // Still no dates: not asked again — the AI carries the chat.
  ({r}=await say('Name: Ravi\nAdults: 2'));
  assert.equal(r, null);
  assert.equal(ctx().form, 'asked');
  // 9 adults in one room fits nowhere.
  ({out}=await say('20 Dec to 22 Dec, 9 adults'));
  assert.match(content(out[0]), /couldn't find a stay that's free/);
  assert.equal(ctx().form, 'options');
  // New dates, 2 adults → Hill Cottage (no rate) offered "on request".
  ({out}=await say('25 Dec to 27 Dec, 2 adults'));
  const card=out.find(x=>/Hill Cottage/.test(content(x)) && /Option/.test(content(x)));
  assert.match(content(card), /Rate: shared by our team on request/);
  ({r}=await say('Hill Cottage'));
  assert.equal(r.turn.route, 'human');
  assert.equal(ctx().form, 'done');
  assert.equal(state.qualAnswers.hillora_name, 'Ravi');
}));

test('Rahul\'s reply: name + dates + pool, no guest count → straight to the options, nothing asked', ()=>run(async({say, ctx})=>{
  await say('Hi', {isNewLead:true});
  const {out}=await say('Rahul kumar R\nDec 31\nJan 1\n10to 12\nAvailable\nWith pool');
  assert.ok(!out.some(x=>/please also share/.test(content(x))));
  assert.equal(content(out[0]), '*Available Stay Options 🌲*');
  const cards=out.filter(x=>/^\*Option \d – /.test(content(x)));
  assert.ok(cards.length>=2);
  assert.match(content(cards[0]), /Guests: To be confirmed/);
  // The pool stays first.
  assert.match(content(cards[0]), /🏊 Pool: With Pool/);
  assert.equal(ctx().form, 'options');
}));

test('a stay picked before the details: its photos and the questions, then the options with it first', ()=>run(async({say, ctx})=>{
  let {out}=await say('Mist Resort Room', {isNewLead:true});
  assert.ok(out.some(x=>/great choice![\s\S]*Please provide the following details/.test(content(x))));
  assert.deepEqual(ctx(), {unit:'Mist Resort Room', form:'sent'});
  ({out}=await say(DETAILS));
  const list=out.find(x=>items(x).length);
  assert.equal(items(list)[0], 'Mist Resort Room');
}));
