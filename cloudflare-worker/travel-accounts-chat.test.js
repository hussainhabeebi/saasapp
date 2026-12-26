// 💬 Travel accounts: money spotted in WhatsApp chats → waiting for approval; books on by default.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleTravelAccounts} from './travel-accounts-routes.js';
import {tfChatDetect,tfChatAmount,tfChatMethod,tfChatScan} from './travel-accounts-chat.js';
import {tfLoadSettings,tfRevKey,tfCostKey} from './travel-accounts.js';

const day=n=>{ const t=new Date(); t.setUTCDate(t.getUTCDate()+n); return t.toISOString().slice(0,10); };
const iso=(n,h=10)=>`${day(n)}T${String(h).padStart(2,'0')}:00:00.000Z`;
function env0(){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', client_name:'Al Test Tours', deal_currency:'QAR',
    team_permissions:JSON.stringify({'sales@x.com':{role:'staff'}}), ta_table_ids:JSON.stringify({bookings:'tb1'})};
  const trips=[
    {Id:201, client_name:'Ahmed Ali', client_phone:'+974 5550 1111', package_name:'Turkey 6 nights', departure_date:day(20), return_date:day(27), status:'confirmed', pax:2},
    {Id:202, client_name:'Omar Q', client_phone:'55503333', package_name:'Baku', departure_date:day(40), status:'cancelled', pax:1},
  ];
  const env={DB:sqliteD1()};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClient:async()=>client,
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    nccLatest:async(e,cid,prefix)=>prefix.includes('tb1')?{text:JSON.stringify({list:trips}),savedAt:''}:null,
    waSend:async()=>'wamid.1',
    aiExtract:async(env,c,text)=>/two thousand/i.test(text)?{amount:2000,currency:'QAR',method:'Bank transfer'}:null,
  };
  const call=async(who,method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'}}; if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handleTravelAccounts(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {env,call};
}
async function chats(env,msgs){
  await env.DB.raw.exec(`CREATE TABLE IF NOT EXISTS lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, client_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', attachment TEXT NOT NULL DEFAULT '{}', reply_to TEXT NOT NULL DEFAULT '{}', ts TEXT NOT NULL, sender_type TEXT NOT NULL DEFAULT '', created_at TEXT)`);
  await env.DB.raw.exec(`CREATE TABLE IF NOT EXISTS conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', last_message_at TEXT NOT NULL)`);
  for(const [lead,name,phone] of [[1,'Ahmed Ali','97455501111'],[2,'Omar Q','97455503333'],[3,'Gulf Hotels','97444001234'],[9,'Other agency','97455509999']])
    await env.DB.prepare(`INSERT OR REPLACE INTO conversations (lead_id, client_id, name, phone, last_message_at) VALUES (?,?,?,?,?)`).bind(lead,lead===9?8:7,name,phone,iso(0,23)).run();
  for(const [lead,role,content,ts,extra={}] of msgs)
    await env.DB.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, attachment, ts, sender_type) VALUES (?,?,?,?,?,?,?)`).bind(lead,lead===9?8:7,role,content,JSON.stringify(extra.att||{}),ts,extra.sender||'').run();
}

test('reading money out of a chat message (English, Arabic, staff, supplier)', ()=>{
  assert.deepEqual(tfChatAmount('I have transferred 2,500 QAR to your account'),{amount:2500,currency:'QAR'});
  assert.equal(tfChatAmount('حولت ٣٠٠٠ ريال').amount,3000);
  assert.equal(tfChatAmount('Paid 1500 for 2 pax 5 nights').amount,1500);
  assert.equal(tfChatAmount('sent 2k').amount,2000);
  assert.equal(tfChatMethod('paid by card'),'Card');
  assert.equal(tfChatMethod('bank transfer done'),'Bank transfer');
  const a=tfChatDetect('I have transferred 2,500 QAR ref TXN884422',{who:'customer'});
  assert.equal(a.kind,'receipt'); assert.equal(a.amount,2500); assert.equal(a.ref,'TXN884422'); assert.ok(a.confidence>=0.7);
  assert.equal(tfChatDetect('we have received your payment of 1,200. thanks',{who:'staff'}).kind,'receipt');
  assert.equal(tfChatDetect('Please refund my money, trip cancelled',{who:'customer'}).kind,'refund');
  assert.equal(tfChatDetect('Invoice INV-22 amount due 4800 SAR',{who:'supplier'}).kind,'supplier_bill');
  // Questions about price are not payments.
  assert.equal(tfChatDetect('How much for 3 nights in Baku for 2 adults?',{who:'customer'}),null);
  assert.equal(tfChatDetect('call me at 55501234',{who:'customer'}),null);
  // A slip right after "payment done" is a payment.
  assert.equal(tfChatDetect('',{who:'customer', hasSlip:true, prevText:'payment done'}).kind,'receipt');
});

test('travel product accounts: air / hotel / transport / insurance / visa / packages', ()=>{
  assert.equal(tfRevKey('flight'),'TRAVEL_REV_FLIGHT'); assert.equal(tfRevKey('hotel'),'TRAVEL_REV_HOTEL');
  assert.equal(tfRevKey('visa'),'VISA_REV'); assert.equal(tfRevKey('package'),'TOUR_REV');
  assert.equal(tfCostKey('flight'),'TRAVEL_COST_FLIGHT'); assert.equal(tfCostKey('insurance'),'TRAVEL_COST_INS');
});

test('books of accounts for travel are on by default, in the agency currency', async()=>{
  const {env,call}=env0();
  const b=(await call('boss@x.com','GET','/travel-acc/books')).body;
  assert.equal(b.on,true); assert.ok(b.setup); assert.equal(b.template,'travel'); assert.equal(b.base_currency,'QAR');
  assert.equal(b.travel_accounts,b.travel_total);
  // The travel chart only: no SaaS / marketing-agency accounts.
  const keys=new Set((await env.DB.prepare(`SELECT system_key, name FROM acc_accounts WHERE client_id=7`).all()).results.map(r=>r.system_key));
  assert.ok(keys.has('TRAVEL_REV_FLIGHT')&&keys.has('TRAVEL_COST_HOTEL')&&keys.has('TRAVEL_DEPOSITS'));
  assert.ok(!keys.has('USAGE_REV')&&!keys.has('HOSTING')&&!keys.has('MEDIA_COST'));
  // A manager who switches the books off stays off.
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{ledger:false}});
  await call('boss@x.com','GET','/travel-acc/me');
  assert.equal((await tfLoadSettings(env,7)).ledger,false);
  // Set up again on request; sales can't.
  assert.equal((await call('sales@x.com','POST','/travel-acc/books/setup')).status,403);
  const r=(await call('boss@x.com','POST','/travel-acc/books/setup')).body;
  assert.equal(r.ok,true); assert.equal(r.accounts_added,0); assert.equal((await tfLoadSettings(env,7)).ledger,true);
  // A hotel cost posts to the hotel cost account, a flight sale to air ticket revenue.
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:201,kind:'sale',product:'flight',amount:900,line_date:day(-1)});
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:201,kind:'cost',product:'hotel',amount:600,supplier_name:'Hotel Y',line_date:day(-1)});
  await call('boss@x.com','POST','/travel-acc/books/setup');
  const used=new Set((await env.DB.prepare(`SELECT DISTINCT a.system_key k FROM acc_journal_lines l JOIN acc_journals j ON j.id=l.journal_id JOIN acc_accounts a ON a.id=l.account_id WHERE j.client_id=7 AND j.status='posted'`).all()).results.map(r=>r.k));
  assert.ok(used.has('TRAVEL_COST_HOTEL')||used.has('TRAVEL_PREPAID'), [...used].join(','));
});

test('chats → suggestions → a person approves (receipt recorded) or rejects; nothing recorded before', async()=>{
  const {env,call}=env0();
  await call('boss@x.com','GET','/travel-acc/me');   // trips copied in
  await chats(env,[
    [1,'user','How much is the Turkey trip for 2?',iso(-1,8)],
    [1,'user','I have transferred 2,500 QAR ref TXN884422',iso(-1,9)],
    [1,'user','',iso(-1,9),{att:{kind:'image',name:'slip.jpg'}}],                 // the slip — same payment, not a second one
    [1,'assistant','we have received your payment of 2,500. thanks',iso(-1,10),{sender:'agent'}],  // same amount → same payment
    [1,'assistant','Your payment of 999 is confirmed',iso(-1,10),{sender:'bot'}],   // the bot: skipped
    [2,'user','Please refund my money, trip cancelled',iso(-1,11)],
    [3,'user','Invoice INV-22 amount due 4800 by Friday',iso(-1,12)],
    [1,'user','Sent two thousand by bank today',iso(0,9)],                          // amount only the AI can read
    [9,'user','paid 5000 QAR',iso(-1,9)],                                            // another account's chat
  ]);
  await env.DB.prepare(`INSERT INTO tf_suppliers (client_id, name, type, phone, created_at) VALUES (7,'Gulf Hotels','hotel','+974 4400 1234',?)`).bind(iso(0)).run();
  // Nothing is recorded until someone approves.
  let list=(await call('sales@x.com','GET','/travel-acc/chat-tx?scan=1')).body;
  assert.ok(list.scan.scanned>=8, JSON.stringify(list.scan));
  const rows=list.rows;
  const pay=rows.find(r=>r.kind==='receipt'&&r.amount===2500);
  assert.ok(pay, JSON.stringify(rows)); assert.equal(pay.trip_id,201); assert.equal(pay.currency,'QAR'); assert.equal(pay.ref,'TXN884422');
  assert.equal(rows.filter(r=>r.kind==='receipt'&&r.amount===2500).length,1);
  assert.ok(!rows.some(r=>r.amount===999||r.amount===5000));
  const ref=rows.find(r=>r.kind==='refund'); assert.equal(ref.trip_id,202);
  const bill=rows.find(r=>r.kind==='supplier_bill'); assert.equal(bill.amount,4800); assert.equal(bill.who,'supplier'); assert.ok(bill.supplier_id);
  // AI read is used through the "Check chats now" scan only when the rules can't find the amount.
  assert.ok(!rows.some(r=>r.amount===2000));
  const sc=(await call('sales@x.com','POST','/travel-acc/chat-tx/scan')).body; assert.equal(sc.scanned,0);   // already read
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) n FROM tf_money WHERE client_id=7`).first()).n,0);
  assert.equal((await call('boss@x.com','GET','/travel-acc/overview')).body.chat_pending,rows.length);
  // Approve: recorded as a normal receipt with its number; can't approve twice.
  const ok=(await call('sales@x.com','POST','/travel-acc/chat-tx/approve',{id:pay.id, method:'Bank transfer'})).body;
  assert.equal(ok.ok,true, JSON.stringify(ok)); assert.match(ok.no,/^TR-/);
  const m=await env.DB.prepare(`SELECT * FROM tf_money WHERE client_id=7 AND id=?`).bind(ok.id).first();
  assert.equal(m.amount,2500); assert.equal(m.trip_id,201); assert.equal(m.ref,'TXN884422'); assert.equal(m.created_by,'sales@x.com');
  assert.equal((await call('sales@x.com','POST','/travel-acc/chat-tx/approve',{id:pay.id})).status,409);
  // The usual rules still apply: sales can't record a refund.
  assert.equal((await call('sales@x.com','POST','/travel-acc/chat-tx/approve',{id:ref.id, amount:100})).status,403);
  // Reject.
  assert.equal((await call('sales@x.com','POST','/travel-acc/chat-tx/reject',{id:ref.id, reason:'Asked, not agreed'})).body.ok,true);
  assert.equal((await call('boss@x.com','GET','/travel-acc/chat-tx?status=rejected')).body.rows[0].reason,'Asked, not agreed');
  // A supplier bill becomes the trip's cost once a trip is picked.
  assert.equal((await call('boss@x.com','POST','/travel-acc/chat-tx/approve',{id:bill.id})).status,400);
  const b=(await call('boss@x.com','POST','/travel-acc/chat-tx/approve',{id:bill.id, trip_id:201, product:'hotel'})).body;
  assert.equal(b.ok,true, JSON.stringify(b));
  const l=await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=7 AND id=?`).bind(b.id).first();
  assert.equal(l.kind,'cost'); assert.equal(l.amount,4800); assert.equal(l.product,'hotel');
  // New message later; "Check chats now" uses the AI read for the amount.
  await chats(env,[[1,'user','I sent two thousand by bank transfer',iso(0,11)]]);
  const s2=(await call('boss@x.com','POST','/travel-acc/chat-tx/scan')).body; assert.equal(s2.scanned,1);
  const ai=(await call('boss@x.com','GET','/travel-acc/chat-tx')).body.rows.find(r=>r.amount===2000);
  assert.ok(ai, 'AI-read payment queued'); assert.equal(ai.source,'ai');
});

test('chat scan can be switched off', async()=>{
  const {env,call}=env0();
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{chat_scan:{on:false}}});
  await chats(env,[[1,'user','paid 700 QAR',iso(0,9)]]);
  const r=await tfChatScan(env,7,await tfLoadSettings(env,7));
  assert.equal(r.off,true);
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) n FROM tf_chat_tx`).first()).n,0);
});
