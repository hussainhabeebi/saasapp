// 🧳 Trip file: services timeline, Trip Accounts link, supplier payment state, guest link, AI read — on real SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleTripFile,tpClean,tpTotals,tpParseRead,tpGuestView,tpSort,tpTax} from './trip-file.js';
import {tfTaxRuleFor} from './travel-accounts.js';
import {handleTravelAccounts} from './travel-accounts-routes.js';

const day=n=>{ const t=new Date(); t.setUTCDate(t.getUTCDate()+n); return t.toISOString().slice(0,10); };
function env0(clientExtra={},depsExtra={}){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', client_name:'Al Test Tours', deal_currency:'QAR', quote_logo_url:'https://x.test/logo.png', quote_accent_color:'#0369A1',
    team_permissions:JSON.stringify({}), ta_table_ids:JSON.stringify({bookings:'tb1'}), ...clientExtra};
  const trips=[
    {Id:101, client_name:'Ahmed Ali', client_phone:'+974 5550 1111', package_name:'Dubai family', departure_date:day(5), return_date:day(10), status:'confirmed', assigned_to:'sales@x.com', pax:4, sell_price:9000, cost_price:7000},
    {Id:102, client_name:'Sara Khan', client_phone:'55502222', package_name:'Baku', departure_date:day(40), status:'cancelled', pax:1},
  ];
  const env={DB:sqliteD1()};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClient:async()=>client,
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    nccLatest:async(e,cid,prefix)=>prefix.includes('tb1')?{text:JSON.stringify({list:trips}),savedAt:''}:null,
    ...depsExtra,
  };
  const go=handler=>async(who,method,path,body)=>{
    const init={method,headers:{'Content-Type':'application/json',...(who?{Authorization:'Bearer '+who}:{})}}; if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handler(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {client,env,deps,trips,call:go(handleTripFile),acc:go(handleTravelAccounts)};
}

test('rules: clean (currencies), sort, totals, commission and tax by agent / principal', ()=>{
  const s=tpClean({type:'boat',title:'',start_date:'2027-01-05',start_time:'9:05',cost:'-3',sell:'120.456',confirm_status:'x',guest_visible:'0'},'QAR');
  assert.equal(s.type,'other'); assert.equal(s.title,'Other'); assert.equal(s.start_time,'09:05'); assert.equal(s.cost,0); assert.equal(s.sell,120.46);
  assert.equal(s.confirm_status,'to_book'); assert.equal(s.guest_visible,0); assert.equal(s.sell_base,120.46); assert.equal(s.sell_currency,'');
  assert.throws(()=>tpClean({start_date:'2027-01-05',end_date:'2027-01-01'},'QAR'),/before the start/);
  // A USD cost needs its rate; the amount in ours is kept beside it. Our own currency is not "foreign".
  assert.throws(()=>tpClean({type:'houseboat',cost:100,cost_currency:'usd'},'QAR'),/USD → QAR/);
  const hb=tpClean({type:'houseboat',cost:100,cost_currency:'usd',cost_rate:3.64,sell:500,sell_currency:'QAR'},'QAR');
  assert.deepEqual([hb.type,hb.cost_currency,hb.cost_base,hb.sell_currency,hb.sell_base],['houseboat','USD',364,'',500]);
  const list=[{id:3,start_date:''},{id:2,start_date:'2027-01-02',start_time:'10:00'},{id:1,start_date:'2027-01-02',start_time:'08:00'}].sort(tpSort);
  assert.deepEqual(list.map(x=>x.id),[1,2,3]);
  const t=tpTotals([{sell:1000,cost:800,mode:'principal',confirm_status:'confirmed'},{sell:300,cost:250,mode:'agent',confirm_status:'requested'},{sell:50,cost:40,confirm_status:'cancelled'}]);
  assert.deepEqual([t.sell,t.cost,t.margin,t.commission,t.to_confirm,t.confirmed],[1350,1090,260,50,1,1]);
  // Tax: agent → on our fee, principal → on the full price; the mode-specific rule wins.
  const S={vat_rate:0, vat_on:'none', tax_rules:{hotel:{rate:18,on:'margin'},'hotel:principal':{rate:12,on:'full'}}};
  assert.deepEqual(tpTax({type:'houseboat',mode:'agent',sell:1000,cost:800},S),{rate:18,on:'margin',amount:30.51});
  assert.equal(tpTax({type:'houseboat',mode:'principal',sell:1120,cost:800},S).amount,120);
  assert.equal(tfTaxRuleFor(S,'flight','agent').rate,0);
});

test('only travel agencies; needs a session', async()=>{
  assert.equal((await env0({ta_enabled:'No'}).call('boss@x.com','GET','/trip-file/trip?id=101')).status,403);
  assert.equal((await env0().call('','GET','/trip-file/trip?id=101')).status,401);
  assert.equal((await env0().call('boss@x.com','GET','/trip-file/trip?id=999')).status,404);
});

test('services post to Trip Accounts on their own; supplier payment state follows', async()=>{
  const {call,acc}=env0();
  const tr=(await call('sales@x.com','GET','/trip-file/trip?id=101')).body;
  assert.equal(tr.trip.name,'Ahmed Ali'); assert.equal(tr.services.length,0); assert.equal(tr.share,''); assert.equal(tr.sync.mode,'auto');
  // Sales adds a hotel: the sale goes straight in, the supplier cost waits for accounts.
  const hotel=(await call('sales@x.com','POST','/trip-file/service',{trip_id:101,type:'hotel',title:'Rove Downtown',start_date:day(6),end_date:day(10),supplier_name:'Rove Hotels',cost:2000,sell:2600,supplier_due:day(3)})).body;
  assert.ok(hotel.ok); assert.equal(hotel.service.supplier_name,'Rove Hotels'); assert.deepEqual([hotel.books.added,hotel.books.pending],[1,1]);
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'flight',title:'EK 501',start_date:day(5),start_time:'08:30',ref:'ABC123',confirm_status:'confirmed',mode:'agent',cost:3000,sell:3300});
  await call('sales@x.com','POST','/trip-file/service',{trip_id:101,type:'excursion',title:'Desert safari',guest_visible:false});
  let t=(await call('sales@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual(t.services.map(s=>s.type),['flight','hotel','excursion']);
  assert.deepEqual([t.totals.sell,t.totals.cost,t.totals.margin,t.totals.commission,t.totals.to_confirm],[5900,5000,900,300,2]);
  const h=t.services.find(s=>s.type==='hotel');
  assert.equal(h.pay.state,'awaiting_approval'); assert.equal(t.sync.cost_pending,1);
  assert.deepEqual([t.accounts.sales,t.accounts.costs],[5900,3000]);
  // A manager approves the cost in Trip Accounts → the bill is open with the supplier.
  const ap=(await acc('boss@x.com','GET','/travel-acc/approvals')).body;
  const item=(ap.rows||[]).find(x=>Number(x.amount)===2000);
  assert.ok(item, JSON.stringify(ap).slice(0,400)); assert.match(JSON.stringify(item),/trip file/i);
  assert.equal((await acc('boss@x.com','POST','/travel-acc/approvals/decide',{type:'line',id:item.id,decision:'approve'})).status,200);
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  let hh=t.services.find(s=>s.id===h.id);
  assert.equal(hh.pay.state,'unpaid'); assert.equal(hh.pay.open,2000); assert.equal(hh.pay.due,day(3));
  // Same money, new text: the line stays; a new price: a new line, the old one cancelled.
  let r=(await call('sales@x.com','POST','/trip-file/service',{id:h.id,type:'hotel',title:'Rove Downtown',cost:2000,sell:2600,confirm_status:'confirmed',ref:'RV-9',supplier_id:h.supplier_id,supplier_due:day(3)})).body;
  assert.deepEqual([r.books.added,r.books.changed,r.books.pending],[0,0,0]);
  r=(await call('sales@x.com','POST','/trip-file/service',{id:h.id,type:'hotel',title:'Rove Downtown',cost:2000,sell:2800,confirm_status:'confirmed',ref:'RV-9',supplier_id:h.supplier_id,supplier_due:day(3)})).body;
  assert.equal(r.books.changed,1);
  // Part payment, then the rest — the state follows the supplier's account.
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:h.supplier_id,amount:500,method:'Bank transfer',date:day(0)});
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body; hh=t.services.find(s=>s.id===h.id);
  assert.equal(hh.pay.state,'part_paid'); assert.equal(hh.pay.open,1500); assert.equal(t.accounts.sales,6100);
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:h.supplier_id,amount:1500,method:'Bank transfer',date:day(0)});
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.equal(t.services.find(s=>s.id===h.id).pay.state,'paid');
  assert.equal(t.accounts.costs,5000);

  // Board: what still needs confirming and what starts soon.
  const b=(await call('sales@x.com','GET','/trip-file/board?days=7')).body;
  assert.deepEqual(b.to_confirm.map(x=>x.title),['Desert safari']);
  assert.ok(b.starting.some(x=>x.title==='EK 501'));

  // Delete by a manager: its lines leave the books.
  const del=(await call('boss@x.com','POST','/trip-file/service/delete',{id:h.id})).body;
  assert.ok(del.ok); assert.equal(del.books.removed,2);
  t=(await call('sales@x.com','GET','/trip-file/trip?id=101')).body;
  assert.equal(t.services.length,2); assert.deepEqual([t.accounts.sales,t.accounts.costs],[3300,3000]);
});

test('money entered by hand stays until accounts hand the trip to the services', async()=>{
  const {call,acc}=env0();
  await acc('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'sale',product:'package',amount:9000,description:'Package'});
  const r=(await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'flight',title:'EK 501',cost:3000,sell:3300})).body;
  assert.equal(r.books.mode,'manual');
  let t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual([t.sync.mode,t.sync.hand_made,t.accounts.sales],['manual',1,9000]);
  assert.equal((await call('sales@x.com','POST','/trip-file/adopt',{trip_id:101})).status,403);
  const a=(await call('boss@x.com','POST','/trip-file/adopt',{trip_id:101})).body;
  assert.equal(a.replaced,1); assert.equal(a.books.added,2);
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual([t.sync.mode,t.accounts.sales,t.accounts.costs],['auto',3300,3000]);
});

test('trip confirmed: services or the quote reach the books and the invoice number is issued', async()=>{
  const {call,trips}=env0();
  // No services: the quote becomes the sale and estimated cost.
  let r=(await call('boss@x.com','POST','/trip-file/confirmed',{trip_id:101,trip_row:trips[0]})).body;
  assert.equal(r.from_quote,true); assert.match(r.invoice_no,/\d/);
  let t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual([t.accounts.sales,t.accounts.costs,t.accounts.invoice_no],[9000,7000,r.invoice_no]);
  // Called again: nothing doubles, same invoice.
  const r2=(await call('boss@x.com','POST','/trip-file/confirmed',{trip_id:101,trip_row:trips[0]})).body;
  assert.equal(r2.from_quote,false); assert.equal(r2.invoice_no,r.invoice_no);
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body; assert.equal(t.accounts.sales,9000);
  // A trip that is not confirmed is skipped.
  const q={...trips[0], Id:103, status:'quoted'};
  assert.equal((await call('boss@x.com','POST','/trip-file/confirmed',{trip_id:103,trip_row:q})).body.skipped,'not_confirmed');
});

test('cancel a service: charge, supplier penalty, credit note; refund or keep as credit; supplier refund', async()=>{
  const {call,acc}=env0();
  const hb=(await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'houseboat',title:'Alleppey houseboat',supplier_name:'Lake Cruises',cost:1000,sell:1500,confirm_status:'confirmed'})).body;
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:1500,method:'Cash',date:day(0)});
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:hb.service.supplier_id,amount:1000,method:'Bank transfer',date:day(0)});
  assert.equal((await call('boss@x.com','POST','/trip-file/service/cancel',{id:hb.id,customer_charge:300,supplier_penalty:200})).status,400); // reason
  assert.equal((await call('boss@x.com','POST','/trip-file/service/cancel',{id:hb.id,customer_charge:9999,supplier_penalty:200,reason:'x'})).status,400);
  const c=(await call('boss@x.com','POST','/trip-file/service/cancel',{id:hb.id,customer_charge:300,supplier_penalty:200,reason:'Guest unwell'})).body;
  assert.ok(c.ok); assert.equal(c.credit_note.amount,1200); assert.match(c.credit_note.no,/TCN/);
  assert.equal(c.customer_owed,1200); assert.deepEqual(c.supplier_owes,{supplier_id:hb.service.supplier_id,amount:800});
  let t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  const s=t.services[0];
  assert.deepEqual([s.confirm_status,s.cancel.charge,s.cancel.penalty,s.cancel.sell],['cancelled',300,200,1500]);
  assert.deepEqual([t.accounts.sales,t.accounts.costs,t.accounts.profit,t.accounts.balance],[300,200,100,-1200]);
  assert.equal(t.credit_notes.length,1);
  assert.equal((await call('boss@x.com','POST','/trip-file/service/cancel',{id:hb.id,customer_charge:0,supplier_penalty:0,reason:'again'})).status,409);
  // Keep the customer's 1,200 as credit for the next trip.
  assert.equal((await acc('boss@x.com','POST','/travel-acc/money',{kind:'refund',trip_id:101,amount:1200,method:t.credit_method,date:day(0),note:'Houseboat cancelled — kept for next trip'})).status,200);
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual([t.accounts.balance,t.wallet],[0,1200]);
  // The supplier refunds what they kept over the penalty.
  const sr=await acc('boss@x.com','POST','/travel-acc/money',{kind:'supplier_refund',supplier_id:s.supplier_id,trip_id:101,amount:800,method:'Bank transfer',date:day(0)});
  assert.equal(sr.status,200, JSON.stringify(sr.body)); assert.match(sr.body.no||'',/TSR/);
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.ok(t.supplier_money.some(m=>m.kind==='supplier_refund'&&m.amount===800));
  assert.equal(t.services[0].pay.state,'paid');
});

test('sub-agent credit: hard block stops the booking; a manager may still pass it', async()=>{
  const {call,acc,trips}=env0();
  assert.equal((await acc('boss@x.com','POST','/travel-acc/agents',{name:'Kerala Trade Partners',credit_limit:1000})).status,200);
  const st=(await acc('boss@x.com','GET','/travel-acc/settings')).body;
  const sv=(await acc('boss@x.com','POST','/travel-acc/settings',{settings:{...st.settings,agent_credit:{hard:true}}})).body;
  assert.equal(sv.settings.agent_credit.hard,true);
  await call('boss@x.com','GET','/trip-file/trip?id=101');
  assert.equal((await acc('boss@x.com','POST','/travel-acc/trip/meta',{id:101,agent:'Kerala Trade Partners'})).status,200);
  const sales=(await call('sales@x.com','POST','/trip-file/service',{trip_id:101,trip_row:trips[0],type:'hotel',title:'Big hotel',sell:5000})).body;
  assert.equal(sales.books.blocked.length,1); assert.equal(sales.books.blocked[0].limit,1000);
  let t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.equal(t.accounts.sales,0); assert.equal(t.agent.name,'Kerala Trade Partners'); assert.equal(t.agent.hard,true);
  const mgr=(await call('boss@x.com','POST','/trip-file/sync',{trip_id:101})).body;
  assert.equal(mgr.books.added,1);
});

test('customer currency: billed in AED, paid in AED at another rate → exchange difference', async()=>{
  const {call,acc}=env0();
  // 1,000 AED at 1.00 → 1,000 QAR sale; the guest pays 1,000 AED that day worth 990 QAR: 10 QAR loss, nothing owed.
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'package',title:'Kerala tour',sell:1000,sell_currency:'AED',sell_rate:1});
  const m=await acc('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:990,method:'Bank transfer',date:day(0),fc_currency:'AED',fc_amount:1000,fx_rate:0.99});
  assert.equal(m.status,200, JSON.stringify(m.body));
  const t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual([t.accounts.fc_currency,t.accounts.fc_balance,t.accounts.fx_diff,t.accounts.balance],['AED',0,10,0]);
  assert.equal(t.accounts.profit,990);
});

test('board lists supplier payments due that were not posted yet; cancelled trips stay out', async()=>{
  const {call}=env0();
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'transfer',title:'Airport → hotel',supplier_name:'Fast Cars',cost:150,supplier_due:day(2)});
  await call('boss@x.com','POST','/trip-file/service',{trip_id:102,type:'hotel',title:'Baku hotel',cost:900,supplier_due:day(1)});
  const b=(await call('boss@x.com','GET','/trip-file/board?days=7')).body;
  assert.deepEqual(b.payments.map(x=>[x.title,x.amount]),[['Airport → hotel',150]]);
  assert.ok(!b.to_confirm.some(x=>x.title==='Baku hotel'));
});

test('guest link: made once, shows only guest-visible services and never costs; revoke stops it', async()=>{
  const {call,acc}=env0();
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'flight',title:'EK 501',start_date:day(5),ref:'PNR1',confirm_status:'confirmed',cost:3000,sell:3300,details:'staff only'});
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'hotel',title:'Rove',ref:'HIDDEN',confirm_status:'requested',guest_note:'Check-in from 3 pm'});
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'other',title:'Internal note',guest_visible:false});
  const s1=(await call('boss@x.com','POST','/trip-file/share',{trip_id:101})).body, s2=(await call('sales@x.com','POST','/trip-file/share',{trip_id:101})).body;
  assert.match(s1.token,/^[0-9a-f]{32}$/); assert.equal(s1.token,s2.token);
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:1000,method:'Cash',date:day(0)});
  const g=(await call('','GET','/trip-file/public?t='+s1.token)).body;
  assert.equal(g.agency.name,'Al Test Tours'); assert.equal(g.agency.logo,'https://x.test/logo.png'); assert.equal(g.trip.name,'Ahmed Ali');
  assert.deepEqual(g.services.map(s=>s.title),['EK 501','Rove']);
  assert.equal(g.services[0].ref,'PNR1'); assert.equal(g.services[1].ref,''); assert.equal(g.services[1].note,'Check-in from 3 pm');
  assert.deepEqual(g.money,{total:3300,paid:1000,balance:2300});
  const raw=JSON.stringify(g); assert.ok(!/cost|3000|staff only|supplier/.test(raw));
  assert.equal((await call('','GET','/trip-file/public?t=nothex')).status,404);
  await call('boss@x.com','POST','/trip-file/share/revoke',{trip_id:101});
  assert.equal((await call('','GET','/trip-file/public?t='+s1.token)).status,404);
});

test('AI read: parses services, rejects bad files, never trusts the shape', async()=>{
  const parsed=tpParseRead('```json\n{"services":[{"type":"flight","title":"EK 501 DXB → COK","start_date":"2027-01-05","start_time":"8:30","ref":"ABC123","supplier":"Emirates","travellers":"A ALI"},{"type":"spaceship","start_date":"05/01/2027"}]}\n```');
  assert.equal(parsed.length,2);
  assert.deepEqual([parsed[0].type,parsed[0].start_time,parsed[0].confirm_status,parsed[0].supplier_name],['flight','08:30','confirmed','Emirates']);
  assert.match(parsed[0].details,/Travellers: A ALI/);
  assert.deepEqual([parsed[1].type,parsed[1].start_date,parsed[1].title],['other','','Other']);
  assert.deepEqual(tpParseRead('no json here'),[]);
  let seen=null;
  const {call}=env0({}, {readDoc:async(env,mime,data,prompt)=>{ seen={mime,data}; return '{"services":[{"type":"hotel","title":"Rove","start_date":"2027-01-06"}]}'; }});
  assert.equal((await call('boss@x.com','POST','/trip-file/read',{mime:'text/plain',data:'eA=='})).status,400);
  const r=(await call('boss@x.com','POST','/trip-file/read',{mime:'image/png',data:'data:image/png;base64,iVBOR'})).body;
  assert.equal(seen.data,'iVBOR'); assert.equal(r.services[0].title,'Rove');
  assert.equal((await env0().call('boss@x.com','POST','/trip-file/read',{mime:'image/png',data:'x'})).status,501);
});

test('guest view: cancelled trips show no money; bad accent colours are dropped', ()=>{
  const v=tpGuestView({client_name:'A', quote_accent_color:'red;background:url(x)'},{trip_id:5,name:'N',currency:'AED'},[],{recorded:true,cancelled:true,sales:1,received:1,balance:0});
  assert.equal(v.money,null); assert.equal(v.agency.accent,''); assert.equal(v.trip.ref,'T5');
});

test('tax rules: per agent / principal, confirmed by the CA, cleared when they change', async()=>{
  const {call,acc}=env0({deal_currency:'INR'});
  const su=(await acc('boss@x.com','GET','/travel-acc/setup')).body;
  const rules=su.presets.IN.rules;
  assert.equal(rules['hotel:principal'].rate,12); assert.equal(rules.hotel.on,'margin');
  let r=(await acc('boss@x.com','POST','/travel-acc/setup',{country:'IN',currency:'INR',tax_name:'GST',tax_rules:rules,tax_confirmed_by:'CA Anil Kumar',tax_confirmed_note:'FY 2026-27'})).body;
  assert.equal(r.ok,true);
  let st=(await acc('boss@x.com','GET','/travel-acc/settings')).body.settings;
  assert.equal(st.tax_confirmed.by,'CA Anil Kumar');
  // The trip file shows each service's tax by how it was sold.
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'houseboat',title:'Alleppey houseboat',mode:'principal',sell:11200,cost:8000});
  await call('boss@x.com','POST','/trip-file/service',{trip_id:101,type:'hotel',title:'Rove',mode:'agent',sell:1180,cost:1000});
  const t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual(t.services.map(s=>[s.type,s.tax.rate,s.tax.on]),[['houseboat',12,'full'],['hotel',18,'margin']]);
  assert.equal(t.tax.confirmed.by,'CA Anil Kumar');
  // Saving the same rules keeps the confirmation; changing a rate clears it.
  await acc('boss@x.com','POST','/travel-acc/settings',{settings:{...st}});
  assert.ok((await acc('boss@x.com','GET','/travel-acc/settings')).body.settings.tax_confirmed);
  await acc('boss@x.com','POST','/travel-acc/setup',{country:'IN',currency:'INR',tax_name:'GST',tax_rules:{...rules,hotel:{rate:5,on:'full'}}});
  assert.equal((await acc('boss@x.com','GET','/travel-acc/settings')).body.settings.tax_confirmed,null);
});

test('one set of books, one currency: setup sets the account currency; Umrah follows; Finance report shows the rest of the books', async()=>{
  const set=[];
  const {acc,env,client}=env0({deal_currency:'QAR'},{setClientFields:async(e,cid,f)=>{ set.push(f); }});
  // Finance setup in AED: the CRM (and so Umrah, quotes, reports) moves to AED with it.
  const r=(await acc('boss@x.com','POST','/travel-acc/setup',{country:'AE',currency:'AED',tax_name:'VAT',tax_rate:5,tax_on:'margin'})).body;
  assert.equal(r.currency,'AED'); assert.deepEqual(set,[{deal_currency:'AED'}]);
  client.deal_currency='AED';
  let me=(await acc('boss@x.com','GET','/travel-acc/me')).body;
  assert.equal(me.currency,'AED'); assert.equal(me.books.differs,false);
  // Umrah posts to the same books without anyone switching it on.
  const {umrahAccLink}=await import('./umrah-accounting.js');
  assert.equal((await umrahAccLink(env,7)).enabled,true);
  // An office expense entered in general Finance (the ledger) shows in the travel Finance report; trip entries are not repeated.
  const {accountCurrency,booksOtherExpenses}=await import('./books-link.js');
  const ex=await env.DB.prepare(`SELECT id FROM acc_accounts WHERE client_id=7 AND type='expense' AND COALESCE(subtype,'')<>'cogs' LIMIT 1`).first();
  const j=await env.DB.prepare(`INSERT INTO acc_journals (client_id, entry_no, entry_date, memo, source_type, source_ref, status, total, created_by, created_at, updated_at) VALUES (7,1,'2026-12-01','Office rent','expense','E1','posted',5000,'x','x','x')`).run();
  await env.DB.prepare(`INSERT INTO acc_journal_lines (client_id, journal_id, account_id, debit, credit) VALUES (7,?,?,5000,0)`).bind(j.meta.last_row_id,ex.id).run();
  const j2=await env.DB.prepare(`INSERT INTO acc_journals (client_id, entry_no, entry_date, memo, source_type, source_ref, status, total, created_by, created_at, updated_at) VALUES (7,2,'2026-12-01','Trip expense','trip_expense','TEX1','posted',100,'x','x','x')`).run();
  await env.DB.prepare(`INSERT INTO acc_journal_lines (client_id, journal_id, account_id, debit, credit) VALUES (7,?,?,100,0)`).bind(j2.meta.last_row_id,ex.id).run();
  assert.deepEqual((await booksOtherExpenses(env,7)).map(x=>[x.amount,x.note]),[[5000,'Office rent']]);
  const f=(await acc('boss@x.com','GET','/travel-acc/finance')).body;
  assert.equal(f.other_expenses.length,1); assert.equal(f.books.umrah,true); assert.equal(f.books.currency,'AED');
  // Once the books hold entries, their currency is the account's — a different CRM currency is flagged.
  client.deal_currency='INR';
  const a=await accountCurrency(env,7,client,'');
  assert.deepEqual([a.currency,a.differs],['AED',true]);
  me=(await acc('boss@x.com','GET','/travel-acc/me')).body; assert.equal(me.currency,'AED'); assert.equal(me.books.differs,true);
  // Setup can't move the account to another currency while the books hold entries.
  const r2=(await acc('boss@x.com','POST','/travel-acc/setup',{country:'IN',currency:'INR'})).body;
  assert.equal(r2.currency,'AED');
});
