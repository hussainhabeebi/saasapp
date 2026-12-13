// 🧳 Trip file: services timeline, Trip Accounts link, supplier payment state, guest link, AI read — on real SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleTripFile,tpClean,tpTotals,tpParseRead,tpGuestView,tpSort} from './trip-file.js';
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

test('rules: clean, sort, totals and commission', ()=>{
  const s=tpClean({type:'boat',title:'',start_date:'2027-01-05',start_time:'9:05',cost:'-3',sell:'120.456',confirm_status:'x',guest_visible:'0'});
  assert.equal(s.type,'other'); assert.equal(s.title,'Other'); assert.equal(s.start_time,'09:05'); assert.equal(s.cost,0); assert.equal(s.sell,120.46);
  assert.equal(s.confirm_status,'to_book'); assert.equal(s.guest_visible,0);
  assert.throws(()=>tpClean({start_date:'2027-01-05',end_date:'2027-01-01'}),/before the start/);
  // A service already in Trip Accounts keeps its money fields.
  const locked=tpClean({cost:999,sell:999,mode:'agent'},{cost_line_id:3,cost:500,mode:'principal',supplier_due:'2027-01-01'});
  assert.equal(locked.cost,500); assert.equal(locked.mode,'principal'); assert.equal(locked.sell,999);
  const list=[{id:3,start_date:''},{id:2,start_date:'2027-01-02',start_time:'10:00'},{id:1,start_date:'2027-01-02',start_time:'08:00'}].sort(tpSort);
  assert.deepEqual(list.map(x=>x.id),[1,2,3]);
  const t=tpTotals([{sell:1000,cost:800,mode:'principal',confirm_status:'confirmed'},{sell:300,cost:250,mode:'agent',confirm_status:'requested'},{sell:500,cost:400,confirm_status:'cancelled'}]);
  assert.deepEqual([t.sell,t.cost,t.margin,t.commission,t.to_confirm,t.confirmed],[1300,1050,250,50,1,1]);
  assert.equal(t.margin_pct,19.23);
});

test('only travel agencies; needs a session', async()=>{
  assert.equal((await env0({ta_enabled:'No'}).call('boss@x.com','GET','/trip-file/trip?id=101')).status,403);
  assert.equal((await env0().call('','GET','/trip-file/trip?id=101')).status,401);
  assert.equal((await env0().call('boss@x.com','GET','/trip-file/trip?id=999')).status,404);
});

test('services on a timeline, totals, posting to Trip Accounts and supplier payment state', async()=>{
  const {call,acc}=env0();
  const tr=(await call('sales@x.com','GET','/trip-file/trip?id=101')).body;
  assert.equal(tr.trip.name,'Ahmed Ali'); assert.equal(tr.services.length,0); assert.equal(tr.share,'');
  const hotel=(await call('sales@x.com','POST','/trip-file/service',{trip_id:101,type:'hotel',title:'Rove Downtown',start_date:day(6),end_date:day(10),supplier_name:'Rove Hotels',cost:2000,sell:2600,supplier_due:day(3)})).body;
  assert.ok(hotel.ok); assert.equal(hotel.service.supplier_name,'Rove Hotels');
  await call('sales@x.com','POST','/trip-file/service',{trip_id:101,type:'flight',title:'EK 501',start_date:day(5),start_time:'08:30',ref:'ABC123',confirm_status:'confirmed',mode:'agent',cost:3000,sell:3300});
  await call('sales@x.com','POST','/trip-file/service',{trip_id:101,type:'excursion',title:'Desert safari',guest_visible:false});
  let t=(await call('sales@x.com','GET','/trip-file/trip?id=101')).body;
  assert.deepEqual(t.services.map(s=>s.type),['flight','hotel','excursion']);
  assert.deepEqual([t.totals.sell,t.totals.cost,t.totals.margin,t.totals.commission,t.totals.to_confirm],[5900,5000,900,300,2]);
  const h=t.services.find(s=>s.type==='hotel');
  assert.equal(h.pay.state,'not_posted'); assert.equal(h.pay.due,day(3));
  assert.ok(t.suppliers.some(s=>s.name==='Rove Hotels'));

  // Sales can't post costs in Trip Accounts (its own rule) — the page offers it only to managers / accounts.
  assert.equal(t.can.post_cost,false);
  const line=(await acc('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'cost',product:'hotel',amount:2000,supplier_id:h.supplier_id,due_date:day(3),description:'Rove Downtown'})).body;
  assert.ok(line.id);
  // Only a line of the same trip and kind can be linked.
  assert.equal((await call('boss@x.com','POST','/trip-file/service/link',{id:h.id,kind:'sale',line_id:line.id})).status,400);
  assert.equal((await call('boss@x.com','POST','/trip-file/service/link',{id:h.id,kind:'cost',line_id:line.id})).status,200);
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  let hh=t.services.find(s=>s.id===h.id);
  assert.equal(hh.pay.state,'unpaid'); assert.equal(hh.pay.open,2000); assert.equal(hh.pay.due,day(3));
  // Locked money: an edit can't change the posted cost.
  await call('sales@x.com','POST','/trip-file/service',{id:h.id,type:'hotel',title:'Rove Downtown',cost:1,sell:2600,confirm_status:'confirmed',ref:'RV-9'});
  // Part payment, then the rest — the state follows the supplier's account.
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:h.supplier_id,amount:500,method:'Bank transfer',date:day(0)});
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body; hh=t.services.find(s=>s.id===h.id);
  assert.equal(hh.cost,2000); assert.equal(hh.confirm_status,'confirmed'); assert.equal(hh.pay.state,'part_paid'); assert.equal(hh.pay.open,1500);
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:h.supplier_id,amount:1500,method:'Bank transfer',date:day(0)});
  t=(await call('boss@x.com','GET','/trip-file/trip?id=101')).body;
  assert.equal(t.services.find(s=>s.id===h.id).pay.state,'paid');
  assert.equal(t.accounts.recorded,true); assert.equal(t.accounts.costs,2000);

  // Board: what still needs confirming and what starts soon.
  const b=(await call('sales@x.com','GET','/trip-file/board?days=7')).body;
  assert.deepEqual(b.to_confirm.map(x=>x.title),['Desert safari']);
  assert.ok(b.starting.some(x=>x.title==='EK 501'));

  // Delete: gone from the file; a posted service says its Trip Accounts lines stay.
  const del=(await call('sales@x.com','POST','/trip-file/service/delete',{id:h.id})).body;
  assert.ok(del.ok); assert.match(del.message,/Trip Accounts stay/);
  t=(await call('sales@x.com','GET','/trip-file/trip?id=101')).body;
  assert.equal(t.services.length,2);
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
  await acc('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'sale',product:'package',amount:9000,description:'Package'});
  await acc('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:4000,method:'Cash',date:day(0)});
  const g=(await call('','GET','/trip-file/public?t='+s1.token)).body;
  assert.equal(g.agency.name,'Al Test Tours'); assert.equal(g.agency.logo,'https://x.test/logo.png'); assert.equal(g.trip.name,'Ahmed Ali');
  assert.deepEqual(g.services.map(s=>s.title),['EK 501','Rove']);
  assert.equal(g.services[0].ref,'PNR1'); assert.equal(g.services[1].ref,''); assert.equal(g.services[1].note,'Check-in from 3 pm');
  assert.deepEqual(g.money,{total:9000,paid:4000,balance:5000});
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
