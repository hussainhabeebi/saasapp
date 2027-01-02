import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fcFareFromText, fcFaresAdd, fcCategory, fcExcluded } from './flight-crm-auto.js';

test('the lowest fare in a message we sent', ()=>{
  const yes=[
    ['Fare ₹18,500 per person',18500], ['18500/-',18500], ['Rs 18500 only',18500], ['Rs.17,999',17999],
    ['1️⃣ Air India Express — *₹19,200*\n2️⃣ IndiGo — *₹17,800*\n\nReply with the option number',17800],
    ['Air India Express 19200\nIndigo 18700 (25 kg)',18700], ['Ticket fare 18.5k',18500],
    ['Calicut to Jeddah 9 Jan 2027 fare 21000',21000], ['Total ₹1,12,000 for 4 pax',112000],
    ['Fare ₹18,500, advance ₹5,000 to block',18500], ['IX 3411 08:40 fare 16500',16500],
  ];
  for(const [t,n] of yes) assert.equal(fcFareFromText(t), n, t);
  for(const t of ['Call me on 9198000 00001','Travel date 09/01/2027','January 9 2027 ticket available','Advance ₹5,000 received','Balance ₹3500 pending',
    'Baggage 30 kg, 7 kg cabin','Hi, how can I help?','Flight 6E 5321 departs 14:35','₹1500 discount for you','Our office: +91 98000 12345, ticket counter','PNR 123456 ticket confirmed','AED 1200'])
    assert.equal(fcFareFromText(t), 0, t);
  assert.equal(fcFareFromText('AED 1,200 one way','AED'), 1200);
  assert.equal(fcFareFromText('₹18500','AED'), 0);
});

test('fares are kept once each, never losing the lowest', ()=>{
  let raw=fcFaresAdd('', 18500, '2026-12-01T10:00:00Z');
  assert.equal(fcFaresAdd(raw, 18500, '2026-12-01T10:00:00Z'), null);
  for(let i=0;i<40;i++) raw=fcFaresAdd(raw, 20000+i, `2026-12-02T10:00:${String(i).padStart(2,'0')}Z`);
  const list=JSON.parse(raw);
  assert.equal(list.length, 30); assert.equal(Math.min(...list.map(f=>f.amount)), 18500);
});

test('category from what the customer writes', ()=>{
  assert.equal(fcCategory('Calicut to Jeddah, January 9',{hasRoute:true}), 'Air Ticket');
  assert.equal(fcCategory('I have visit visa, need ticket'), 'Air Ticket');
  assert.equal(fcCategory('dubai visa rate?'), 'Visa');
  assert.equal(fcCategory('umrah package for 4'), 'Umrah / Hajj');
  assert.equal(fcCategory('hello'), '');
});

test('excluded numbers: only this CRM, however they are written', ()=>{
  const c={custom_dashboard:'flight-crm', flight_crm_config:JSON.stringify({excluded:[{phone:'+91 98000 11111',name:'Driver'}]})};
  assert.equal(fcExcluded(c,'919800011111'), true);
  assert.equal(fcExcluded(c,'919800011112'), false);
  assert.equal(fcExcluded({...c,custom_dashboard:''},'919800011111'), false);
  assert.equal(fcExcluded(c,''), false);
});

test('a fare sent in the chat lands on the lead — Flight CRM accounts only, never from an offer template', async()=>{
  const { DatabaseSync } = await import('node:sqlite');
  const { d1InsertLeadMessage } = await import('./worker.js');
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, attachment TEXT, reply_to TEXT, ts TEXT, sender_type TEXT, sender_email TEXT, sender_name TEXT, kind TEXT, meta TEXT, cw_id INTEGER, status TEXT, UNIQUE(lead_id, ts, role))`);
  const st=(sql,args=[])=>({bind:(...a)=>st(sql,a), run:async()=>{ const r=db.prepare(sql).run(...args); return {meta:{changes:r.changes,last_row_id:Number(r.lastInsertRowid)}}; }, first:async()=>db.prepare(sql).get(...args)||null, all:async()=>({results:db.prepare(sql).all(...args)})});
  const clients={7:{Id:7,custom_dashboard:'flight-crm'},8:{Id:8}}, kv={get:async k=>JSON.stringify(clients[k.split(':')[1]]||null), put:async()=>{}};
  const env={DB:{prepare:q=>st(q)}, MATRI_CACHE:kv, NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'x'};
  const patches=[], lead={Id:501, FcFares:''}, real=globalThis.fetch;
  globalThis.fetch=async(url,o={})=>{
    if(o.method==='PATCH'){ const b=JSON.parse(o.body); patches.push(b); Object.assign(lead,b); return new Response('{}'); }
    return new Response(JSON.stringify(/\/records\/501/.test(String(url))?lead:{list:[],columns:[{title:'FcFares'}]}));
  };
  try{
    const send=(cid,content,i,x={})=>d1InsertLeadMessage(env, 501, cid, {role:'assistant', content, ts:`2026-12-31T10:00:0${i}.000Z`, ...x});
    await send(7,'Fare ₹19,200 per person',1);
    await send(7,'Better one: Indigo ₹18,500',2);
    await send(7,'New year offer! Jeddah ₹9,999',3,{attachment:{kind:'template',name:'offer'}});
    await send(8,'Fare ₹10,000',4);
    await send(7,'Noted, thank you',5);
  }finally{ globalThis.fetch=real; }
  assert.deepEqual(JSON.parse(lead.FcFares).map(f=>f.amount), [19200,18500]);
  assert.equal(patches.length, 2);
});
