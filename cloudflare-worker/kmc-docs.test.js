// 🏔️ KMC: passenger edit / delete, and message + PDF as one WhatsApp message (quotation, invoice, receipt).
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
import {handleTravelAccounts} from './travel-accounts-routes.js';
import {kmcQuoteFields,kmcPdfBytes} from './kmc-docs.js';

const BOSS='boss@kmc.org', ACC='acc@kmc.org';
const C={Id:9,client_name:'KMC',industry:'travel',ta_enabled:'Yes',deal_currency:'INR',custom_dashboard:'kmc',authentik_email:BOSS,team_emails:ACC,ta_table_ids:JSON.stringify({bookings:'tb'})};
const latin=b=>new TextDecoder('latin1').decode(b);
function setup(client=C){
  const env={DB:sqliteD1()}, sends=[]; let reply={ok:true,via:'chat'};
  const leads=[{Id:1,Name:'Anu',Phone:'919847000001',InboxId:'5'},{Id:2,Name:'Anu new',Phone:'919847000002'}];
  const crm={getLead:async(e,cid,id)=>leads.find(l=>l.Id===Number(id))||null, leadByPhone:async(e,cid,p)=>leads.find(l=>l.Phone.slice(-10)===String(p).replace(/\D/g,'').slice(-10))||null,
    sendDocument:async(e,c,p,d)=>{ sends.push(d); return reply; }};
  const json=(d,s=200)=>new Response(JSON.stringify(d),{status:s});
  const trips=[{Id:11,client_name:'Anu',client_phone:'919847000001',package_name:'Hampta Pass',departure_date:'2027-05-10',status:'confirmed',pax:2,sell_price:40000,cost_price:20000}];
  const deps={requireSession:async q=>({cid:'9',email:q.headers.get('Authorization').slice(7)}),getClient:async()=>client,json,crm,kmc:crm,
    nccLatest:async(e,cid,prefix)=>prefix.includes('/tb/')?{text:JSON.stringify({list:trips})}:null};
  const call=async(who,path,body)=>{ const r=await (path.startsWith('/kmc')?handleKmc:handleTravelAccounts)(new Request('https://w.test'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+who},...(body?{body:JSON.stringify(body)}:{})}),env,deps);
    const b=new Uint8Array(await r.arrayBuffer()); let j=null; try{ j=JSON.parse(new TextDecoder().decode(b)); }catch(e){} return {status:r.status,body:j,pdf:latin(b)}; };
  return {env,sends,call,answer:r=>{ reply=r; }};
}
async function booked(t){
  await t.call(BOSS,'/kmc/settings',{settings:{roles:{[ACC]:'accounts'}}});
  const trip=(await t.call(BOSS,'/kmc/trips',{name:'Hampta Pass'})).body.id, dep=(await t.call(BOSS,'/kmc/departures',{trip_id:trip,code:'H-1',depart_date:'2027-05-10'})).body.id;
  const add=async(name,phone,lead_id)=>(await t.call(BOSS,'/kmc/passengers',{departure_id:dep,name,phone,package_cost:20000,lead_id})).body;
  const pay=(id,extra={})=>t.call(BOSS,'/kmc/payments',{passenger_id:id,instalment:'advance',amount:5000,paid_on:new Date().toISOString().slice(0,10),method:'Cash',verify:true,...extra});
  return {dep,a:await add('Anu','919847000001',1),b:await add('Biju','919847000009'),pay};
}

test('delete: gone from every list and total, number not reused, kept in the history', async()=>{
  const t=setup(), s=await booked(t);
  assert.equal((await t.call(ACC,'/kmc/passengers/delete',{id:s.b.id})).status,403,'admin only');
  assert.equal((await t.call(BOSS,'/kmc/passengers/delete',{id:s.b.id})).status,200);
  const d=(await t.call(BOSS,'/kmc/data')).body;
  assert.deepEqual(d.passengers.map(p=>p.name),['Anu']); assert.equal(d.totals.overall.passengers,1); assert.equal(d.totals.overall.revenue,20000);
  for(const [path,b] of [['/kmc/passengers/delete',{id:s.b.id}],['/kmc/passengers/cancel',{id:s.b.id,reason:'x'}],['/kmc/passengers',{id:s.b.id,departure_id:s.dep,name:'X',package_cost:1}]]) assert.equal((await t.call(BOSS,path,b)).status,404,path);
  assert.equal((await s.pay(s.b.id)).status,400);
  const c=(await t.call(BOSS,'/kmc/passengers',{departure_id:s.dep,name:'Chitra',package_cost:1000})).body; assert.notEqual(c.booking_no,s.b.booking_no);
  const h=JSON.stringify((await t.call(BOSS,`/kmc/audit?entity=passenger&id=${s.b.id}`)).body); assert.match(h,/delete/); assert.match(h,/Biju/);
});
test('delete is refused while money is recorded; once reversed, its payment leaves with it', async()=>{
  const t=setup(), s=await booked(t), p=(await s.pay(s.a.id)).body;
  const no=await t.call(BOSS,'/kmc/passengers/delete',{id:s.a.id}); assert.equal(no.status,409); assert.match(no.body.error,/Reverse them first/);
  assert.equal((await t.call(BOSS,'/kmc/payments/reverse',{id:p.id,reason:'wrong person'})).status,200);
  assert.equal((await t.call(BOSS,'/kmc/passengers/delete',{id:s.a.id})).status,200);
  const d=(await t.call(BOSS,'/kmc/data')).body; assert.equal(d.payments.length,0); assert.equal(d.totals.overall.received,0);
});
test('edit: receipts use the new name and go to the new number, not the old enquiry; Traveller ID stays', async()=>{
  const t=setup(), s=await booked(t), p=(await s.pay(s.a.id)).body;
  const before=(await t.call(BOSS,'/kmc/data')).body.passengers.find(x=>x.id===s.a.id).traveller_no;
  assert.equal((await t.call(BOSS,'/kmc/passengers',{id:s.a.id,departure_id:s.dep,name:'Anupama',phone:'919847000002',package_cost:21000})).status,200);
  const d=(await t.call(BOSS,'/kmc/data')).body, x=d.passengers.find(q=>q.id===s.a.id);
  assert.equal(x.name,'Anupama'); assert.equal(x.traveller_no,before); assert.equal(d.totals.overall.revenue,41000);
  assert.equal((await t.call(BOSS,'/kmc/receipt/send',{id:p.id,message:'Thank you!'})).status,200);
  const m=t.sends[0]; assert.equal(m.phone,'919847000002'); assert.equal(m.lead.Id,2); assert.equal(m.message,'Thank you!'); assert.match(latin(m.bytes),/Anupama/);
  assert.equal((await t.env.DB.prepare('SELECT name FROM kmc_travellers WHERE traveller_no=?').bind(before).first()).name,'Anupama');
});
test('quotation from the Inbox: preview, one send with message and PDF, asks before a repeat', async()=>{
  const t=setup(), q={lead_id:1,dest:'Everest Base Camp',dep:'2027-04-10',pax:2,price:90000,cur:'INR',inc:'Permits, guide',adv:10000,valid:'2027-01-05'};
  const v=await t.call(ACC,'/kmc/quote/preview',q); assert.equal(v.status,200); assert.match(v.pdf,/^%PDF/); assert.match(v.pdf,/Everest Base Camp/); assert.match(v.pdf,/Rs\. 90,000/); assert.match(v.pdf,/Rs\. 45,000/); assert.equal(t.sends.length,0);
  assert.equal((await t.call(ACC,'/kmc/quote/send',q)).status,400,'needs a message');
  const r=await t.call(ACC,'/kmc/quote/send',{...q,message:'Hi Anu, നമസ്കാരം'}); assert.equal(r.status,200); assert.match(r.body.quote_no,/^KMC-Q-\d+$/);
  assert.equal(t.sends.length,1); assert.equal(t.sends[0].kind,'quotation'); assert.equal(t.sends[0].message,'Hi Anu, നമസ്കാരം'); assert.ok(latin(t.sends[0].bytes).includes(r.body.quote_no));
  const again=await t.call(ACC,'/kmc/quote/send',{...q,message:'Hi'}); assert.equal(again.status,409); assert.equal(again.body.code,'already_sent');
  assert.equal((await t.call(ACC,'/kmc/quote/send',{...q,message:'Hi',resend:again.body.last.attempt})).status,200);
  assert.equal((await t.call(ACC,'/kmc/quote/send',{...q,price:85000,message:'New price'})).status,200,'a changed quote is a new one');
  t.answer({ok:false,error:'WhatsApp is not connected'}); const bad=await t.call(ACC,'/kmc/quote/send',{...q,price:1000,adv:0,message:'x'}); assert.equal(bad.status,502); assert.match(bad.body.error,/not connected/);
  assert.equal((await t.call(ACC,'/kmc/quote/send',{...q,lead_id:77,message:'x'})).status,404);
  const many=Array.from({length:90},(_,i)=>'it'+(i+10)).join('\n'), full=await t.call(ACC,'/kmc/quote/preview',{...q,inc:many,exc:many.slice(0,390)});
  assert.ok(full.pdf.includes('it99')&&full.pdf.includes('it70')); for(const m of full.pdf.matchAll(/Tf \d+ (-?\d+) Td/g)) assert.ok(Number(m[1])>=40);
  assert.throws(()=>kmcQuoteFields({...q,dest:'ഹംപ്ത'}),/English letters/); assert.throws(()=>kmcQuoteFields({...q,adv:99999}),/more than/);
});
test('Trip Accounts: invoice and receipt go with their message in one send; other accounts are refused', async()=>{
  const t=setup(); await t.call(BOSS,'/travel-acc/trip/from-quote',{id:11});
  const doc=b=>t.call(BOSS,'/travel-acc/trip/document',{id:11,kind:'invoice',message:'Your invoice',...b});
  assert.equal((await doc({})).status,400,'no invoice number yet');
  const no=(await t.call(BOSS,'/travel-acc/trip/invoice',{id:11})).body.invoice_no;
  assert.match((await doc({preview:true})).pdf,/^%PDF/); assert.equal(t.sends.length,0);
  assert.equal((await doc({pdf:btoa('<html>')})).status,400);
  assert.equal((await doc({pdf:btoa('%PDF-1.4 letterhead')})).status,200);
  assert.equal(latin(t.sends[0].bytes),'%PDF-1.4 letterhead'); assert.equal(t.sends[0].message,'Your invoice'); assert.equal(t.sends[0].kind,'invoice'); assert.equal(t.sends[0].template.invoice_no,no);
  assert.equal((await doc({})).status,409);
  const rc=(await t.call(BOSS,'/travel-acc/money',{trip_id:11,kind:'receipt',amount:10000,method:'Cash',date:new Date().toISOString().slice(0,10)})).body;
  assert.equal((await doc({message:'After payment'})).status,200,'the balance changed, so it is a new document'); assert.match(latin(t.sends[1].bytes),/30,000\.00/);
  assert.equal((await doc({kind:'receipt',money_id:rc.id,message:'Receipt',pdf:btoa('%PDF-r')})).status,200); assert.equal(t.sends[2].template.receipt_no,rc.no);
  assert.equal((await doc({kind:'receipt',money_id:999,message:'x'})).status,404);
  assert.equal((await t.call(BOSS,'/travel-acc/me')).body.kmc,true);
  const o=setup({...C,custom_dashboard:''}); assert.equal((await o.call(BOSS,'/travel-acc/trip/document',{id:11,kind:'invoice',message:'x'})).status,403); assert.equal((await o.call(BOSS,'/travel-acc/me')).body.kmc,false);
  assert.throws(()=>kmcPdfBytes(''),/missing/);
});
