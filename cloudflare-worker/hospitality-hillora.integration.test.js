// Hillora (hospitality-hillora.js) end to end on an in-memory D1: the intro with the stay
// questions → the details → the property buttons → photos & details → the auto handover, plus
// a property picked first and the AI follow-ups in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineHilloraTurn } from './worker.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}

async function run(fn){
  const cid=7;
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE hospitality_properties (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, active INTEGER DEFAULT 1);
    CREATE TABLE hospitality_units (id INTEGER PRIMARY KEY, client_id INTEGER, property_id INTEGER, name TEXT, active INTEGER DEFAULT 1,
      capacity_adults INTEGER, capacity_children INTEGER, unit_type TEXT, amenities TEXT, description TEXT, bedrooms INTEGER,
      image_url_1 TEXT, image_url_2 TEXT, image_url_3 TEXT, image_url_4 TEXT, image_url_5 TEXT);
    CREATE TABLE hosp_h3_state (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, location TEXT NOT NULL DEFAULT '', property TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '', updated_at TEXT, form TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, lead_id));
    CREATE TABLE hospitality_media_sent (client_id INTEGER, lead_id INTEGER, unit_id INTEGER, sent_at TEXT, UNIQUE(client_id, lead_id, unit_id));`);
  db.prepare(`INSERT INTO hospitality_units (id, client_id, name, capacity_adults, capacity_children, unit_type, amenities) VALUES (?,?,?,?,?,?,?)`).run(1, cid, 'Mist Resort Room', 2, 1, 'Resort', 'Infinity pool');
  db.prepare(`INSERT INTO hospitality_units (id, client_id, name, capacity_adults, capacity_children, unit_type, amenities) VALUES (?,?,?,?,?,?,?)`).run(2, cid, 'Pine Homestay', 4, 2, 'Homestay', 'Private pool');
  db.prepare(`INSERT INTO hospitality_units (id, client_id, name, capacity_adults, capacity_children, unit_type, amenities) VALUES (?,?,?,?,?,?,?)`).run(3, cid, 'Tea Homestay', 4, 2, 'Homestay', 'Garden');
  const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', DB:d1(db)};
  const client={Id:cid, hospitality_enabled:'Yes', hospitality_style:'hillora', industry:'hospitality', language:'en',
    chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'x', hillora_staff_phone:'+91 98765 43210'};
  const sent=[];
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
    return Response.json({list:[]});
  };
  const state={phone:'919800000001', convId:55, leadId:42, lead:{Id:42, Phone:'919800000001'}, stage:'new', history:[], qualAnswers:{}};
  // One guest message: the turn is sent and its state saved, as handleEngineWebhook does.
  const say=async (text, {isNewLead=false}={})=>{
    const from=sent.length;
    const r=await engineHilloraTurn(env, client, cid, state, text, isNewLead);
    if(r){
      if(r.turn.deliver) await r.turn.deliver();
      if(r.patch()){
        const cur=db.prepare(`SELECT * FROM hosp_h3_state WHERE client_id=? AND lead_id=?`).get(cid, 42)||{};
        const next={unit:'', form:'', property:'', ...cur, ...r.patch()};
        db.prepare(`INSERT OR REPLACE INTO hosp_h3_state (client_id, lead_id, location, property, unit, form, updated_at) VALUES (?,?,?,?,?,?,?)`)
          .run(cid, 42, '', next.property||'', next.unit||'', next.form||'', 'now');
      }
      if(r.turn.qualAnswers) state.qualAnswers=r.turn.qualAnswers;
      if(r.turn.route==='human') state.stage='human_handover';
    }
    return {r, out:sent.slice(from).filter(x=>x.body?.private!==true && x.body?.private!=='true')};
  };
  const ctx=()=>({...db.prepare(`SELECT unit, form FROM hosp_h3_state WHERE client_id=? AND lead_id=?`).get(cid, 42)});
  try{ return await fn({say, ctx, state, sent}); }
  finally{ globalThis.fetch=realFetch; }
}
const content=x=>String(x.body?.content||'');
const items=x=>{ let a=x.body?.content_attributes; if(typeof a==='string'){ try{ a=JSON.parse(a); }catch(e){ a={}; } } return (a?.items||[]).map(i=>i.title); };

test('intro → details → property buttons → property → auto handover', ()=>run(async({say, ctx, state, sent})=>{
  let {r, out}=await say('Hi', {isNewLead:true});
  assert.equal(r.turn.intent, 'FLOW_ENTRY');
  assert.match(content(out[0]), /^Greetings From \*Hillora Tales {2}Vagamon\* 🌲/);
  assert.match(content(out[0]), /Adults \( Above 12 years \) :/);
  assert.equal(ctx().form, 'sent');

  ({r, out}=await say('Name : Asha\nCheck in date : 20 Dec\nCheckout date : 22 Dec\nHow many rooms : 1\nRequirements : Homestay with pool\nAdults ( Above 12 years ) : 2\nAge 6 to 12 : 1\nBelow 6 years : 0'));
  assert.equal(r.leadPatch.Name, 'Asha');
  assert.equal(state.qualAnswers.hillora_requirement, 'Homestay');
  assert.equal(state.qualAnswers.hillora_pool, 'With Pool');
  const list=out.find(x=>items(x).length);
  assert.match(content(list), /Thank you Asha! 🙏[\s\S]*Please select a property below 👇/);
  // The homestay with a pool first, then the other homestay; nothing hidden.
  assert.deepEqual(items(list), ['Pine Homestay', 'Tea Homestay', 'Mist Resort Room']);
  assert.equal(ctx().form, 'details');

  ({r, out}=await say('Pine Homestay'));
  assert.equal(r.turn.route, 'human');
  assert.equal(r.turn.next, 'human_handover');
  assert.ok(out.some(x=>/\*Pine Homestay\*/.test(content(x))), 'property details sent');
  assert.ok(out.some(x=>/received your details for \*Pine Homestay\*/.test(content(x))), 'thanks sent');
  assert.equal(r.turn.qualAnswers.hillora_unit, 'Pine Homestay');
  assert.deepEqual(ctx(), {unit:'Pine Homestay', form:'done'});
  const note=sent.find(x=>x.body?.private===true && /stay details received/.test(content(x)));
  assert.match(content(note), /Property: Pine Homestay[\s\S]*Name: Asha/);
}));

test('missing dates / adults are asked for once, then the flow moves on', ()=>run(async({say, ctx})=>{
  await say('hello', {isNewLead:true});
  let {out}=await say('Name : Ravi\nHow many rooms : 2\nRequirements : Resort');
  assert.match(content(out[0]), /^Thank you Ravi! 🙏 Please also share:[\s\S]*Check in date :[\s\S]*Checkout date :[\s\S]*Adults/);
  assert.equal(ctx().form, 'asked');
  ({out}=await say('3 adults'));
  const list=out.find(x=>items(x).length);
  assert.ok(list, 'property buttons follow');
  assert.equal(items(list)[0], 'Mist Resort Room');
  assert.equal(ctx().form, 'details');
}));

test('a property picked first → its details, the questions, then the handover once the details are in', ()=>run(async({say, ctx})=>{
  let {r, out}=await say('Tea Homestay', {isNewLead:true});
  assert.notEqual(r.turn.route, 'human');
  assert.ok(out.some(x=>/\*Tea Homestay\*/.test(content(x))));
  assert.ok(out.some(x=>/great choice![\s\S]*Please provide us the following details/.test(content(x))));
  assert.deepEqual(ctx(), {unit:'Tea Homestay', form:'sent'});
  ({r, out}=await say('Asha, 20 Dec, 22 Dec, 1, Homestay, 2, 0, 0'));
  assert.equal(r.turn.route, 'human');
  assert.ok(out.some(x=>/received your details for \*Tea Homestay\*/.test(content(x))));
  assert.equal(ctx().form, 'done');
}));

test('AI in between: questions are left to the AI (with an aiFirst follow-up), the flow carries on', ()=>run(async({say, ctx})=>{
  await say('hi', {isNewLead:true});
  let {r}=await say('is breakfast included in the stay?');
  assert.equal(r, null);
  assert.equal(ctx().form, 'sent');
  ({r}=await say('20 Dec to 22 Dec, 2 adults, resort'));
  assert.equal(ctx().form, 'details');
  ({r}=await say('how far is it from the meadows?'));
  assert.equal(r, null);
  ({r}=await say('↩ Other properties'));
  assert.ok(r);
  assert.equal(ctx().form, 'details');
}));
