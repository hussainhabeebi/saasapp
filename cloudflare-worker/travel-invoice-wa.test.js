// 🖨️ Trip Accounts → invoice on WhatsApp: template (inside and after the 24-hour window), text inside it,
// manual fallback, template auto-create, and the public invoice page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleTravelAccounts,tfInvoicePublic} from './travel-accounts-routes.js';
import {TF_INVOICE_TEMPLATE,tfInvoiceTemplateParams,tfInvoiceTemplateText,tfWaPhone} from './travel-invoice-wa.js';

const day=n=>{ const t=new Date(); t.setUTCDate(t.getUTCDate()+n); return t.toISOString().slice(0,10); };
const hoursAgo=h=>new Date(Date.now()-h*3600e3).toISOString();

// A fake Graph API: template list/create and message sends.
function graph({status=null,create='PENDING',sendOk=true}={}){
  const calls=[]; let tpl=status;
  const fetchFn=async(url,init={})=>{
    const body=init.body?JSON.parse(init.body):null; calls.push({url,method:init.method||'GET',body});
    const res=(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}});
    if(/message_templates\?/.test(url)) return res({data:tpl?[{name:TF_INVOICE_TEMPLATE.name,language:'en',status:tpl}]:[]});
    if(/message_templates$/.test(url)){ tpl=create; return res({id:'t1',status:create}); }
    if(/\/messages$/.test(url)) return sendOk?res({messages:[{id:'wamid.X'}]}):res({error:{message:'Re-engagement message'}},400);
    return res({},404);
  };
  return {calls,fetchFn,setStatus:s=>{ tpl=s; }};
}

function env0({creds={wa_phone_id:'P1',wa_token:'tok',waba_id:'W1'},lastIn=null,g=graph()}={}){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', client_name:'Al Test Tours', deal_currency:'QAR', ta_table_ids:JSON.stringify({bookings:'tb1'})};
  const trips=[{Id:101, client_name:'Ahmed Ali', client_phone:'5550 1111', package_name:'Turkey 6 nights', departure_date:day(20), status:'confirmed', pax:2, sell_price:5000}];
  const env={DB:sqliteD1()}, recorded=[];
  const realFetch=globalThis.fetch;
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClient:async()=>client,
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    nccLatest:async(e,cid,prefix)=>prefix.includes('tb1')?{text:JSON.stringify({list:trips}),savedAt:''}:null,
    waSend:async()=>'wamid.1',
    metaCreds:async()=>creds,
    waChat:async(e,c,cid,phone)=>lastIn===null?null:{lead_id:55,last_in:lastIn,phone},
    recordChat:async(e,cid,leadId,content,tpl)=>{ recorded.push({leadId,content,tpl}); },
  };
  const call=async(method,path,body)=>{
    globalThis.fetch=g.fetchFn;
    try{
      const init={method,headers:{Authorization:'Bearer boss@x.com','Content-Type':'application/json'}}; if(body!==undefined) init.body=JSON.stringify(body);
      const res=await handleTravelAccounts(new Request('https://w.test'+path,init),env,deps);
      return {status:res.status, body:await res.json().catch(()=>null)};
    }finally{ globalThis.fetch=realFetch; }
  };
  const setup=async()=>{ await call('POST','/travel-acc/trips/sync',{}); await call('POST','/travel-acc/lines',{trip_id:101,kind:'sale',product:'package',amount:4500,description:'6 nights'}); };
  return {env,deps,call,g,recorded,setup,client};
}

test('template params and text: no line breaks, first name, filled body', ()=>{
  const p=tfInvoiceTemplateParams({name:'Ahmed  Ali\n',invoice_no:'TINV-00001',amount:'QAR 4,500.00',link:'https://w.test/inv/abc'});
  assert.deepEqual(p,['Ahmed','TINV-00001','QAR 4,500.00','https://w.test/inv/abc']);
  assert.match(tfInvoiceTemplateText(p),/^Hello Ahmed, .*invoice TINV-00001 for QAR 4,500.00 .*https:\/\/w\.test\/inv\/abc/);
  assert.ok(!/^\{\{|\}\}$/.test(TF_INVOICE_TEMPLATE.body.trim()),'body must not start or end with a variable');
  assert.equal(tfWaPhone('5550 1111','974'),'97455501111'); assert.equal(tfWaPhone('+91 98470 12345'),'919847012345'); assert.equal(tfWaPhone(''),'');
});

test('approved template is used even when the 24-hour window has closed', async()=>{
  const t=env0({lastIn:hoursAgo(72),g:graph({status:'APPROVED'})}); await t.setup();
  const r=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body;
  assert.equal(r.ok,true); assert.equal(r.via,'template'); assert.equal(r.window,'closed'); assert.equal(r.invoice_no,'TINV-00001');
  const send=t.g.calls.find(c=>/\/messages$/.test(c.url));
  assert.equal(send.body.type,'template'); assert.equal(send.body.to,'97455501111'); assert.equal(send.body.template.name,'leadvyne_invoice_link');
  const params=send.body.template.components[0].parameters.map(x=>x.text);
  assert.equal(params[1],'TINV-00001'); assert.equal(params[2],'QAR 4,500.00'); assert.match(params[3],/^https:\/\/w\.test\/inv\/[A-Za-z0-9]{22}$/);
  assert.equal(t.recorded[0].tpl,'leadvyne_invoice_link');
  const trip=(await t.call('GET','/travel-acc/trip?id=101')).body;
  assert.equal(trip.invoice_link.sent_via,'template'); assert.equal(trip.invoice_link.view_count,0);
});

test('approved template is also used inside the 24-hour window', async()=>{
  const t=env0({lastIn:hoursAgo(1),g:graph({status:'APPROVED'})}); await t.setup();
  const r=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body;
  assert.equal(r.via,'template'); assert.equal(r.window,'open');
});

test('template not approved yet: inside the window a text with the link goes; template is auto-created', async()=>{
  const t=env0({lastIn:hoursAgo(2)}); await t.setup();
  const r=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body;
  assert.equal(r.ok,true); assert.equal(r.via,'text');
  assert.ok(t.g.calls.some(c=>c.method==='POST'&&/message_templates$/.test(c.url)),'template created in the WABA');
  const send=t.g.calls.find(c=>/\/messages$/.test(c.url));
  assert.equal(send.body.type,'text'); assert.match(send.body.text.body,/TINV-00001/); assert.match(send.body.text.body,/Balance due: QAR 4,500.00/); assert.match(send.body.text.body,/\/inv\//);
  // The same link every time.
  const r2=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body; assert.equal(r2.link,r.link);
});

test('window closed and template pending: manual fallback with the link and text, nothing sent', async()=>{
  const t=env0({lastIn:hoursAgo(30)}); await t.setup();
  const r=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body;
  assert.equal(r.ok,false); assert.equal(r.via,'manual'); assert.equal(r.code,'TEMPLATE_NOT_READY'); assert.match(r.note,/24-hour/); assert.match(r.note,/approval/);
  assert.match(r.text,/\/inv\//); assert.ok(!t.g.calls.some(c=>/\/messages$/.test(c.url)));
  // Once Meta approves it (re-checked on force), the same trip goes as the template.
  t.g.setStatus('APPROVED');
  const st=(await t.call('GET','/travel-acc/invoice-template?refresh=1')).body; assert.equal(st.template.status,'APPROVED');
  const r2=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body; assert.equal(r2.via,'template');
});

test('no WhatsApp Business API: manual fallback', async()=>{
  const t=env0({creds:null}); await t.setup();
  const r=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body;
  assert.equal(r.via,'manual'); assert.equal(r.code,'NO_WABA'); assert.equal(r.phone,'97455501111');
});

test('no sale: refused; issuing the invoice creates the template', async()=>{
  const t=env0(); await t.call('POST','/travel-acc/trips/sync',{});
  assert.equal((await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).status,400);
  await t.call('POST','/travel-acc/lines',{trip_id:101,kind:'sale',product:'package',amount:4500});
  await t.call('POST','/travel-acc/trip/invoice',{id:101});
  assert.ok(t.g.calls.some(c=>c.method==='POST'&&/message_templates$/.test(c.url)));
});

test('public invoice page: live totals, view count, bad token', async()=>{
  const t=env0({lastIn:hoursAgo(1)}); await t.setup();
  const r=(await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101})).body;
  const token=r.link.split('/inv/')[1];
  const open=async(tok,ua='Mozilla/5.0')=>{ const res=await tfInvoicePublic(new Request('https://w.test/inv/'+tok,{headers:{'user-agent':ua}}),t.env,tok,{getClient:t.deps.getClient}); return {status:res.status,text:await res.text()}; };
  await open(token,'WhatsApp/2.23'); // link preview — not counted
  const p=await open(token);
  assert.equal(p.status,200); assert.match(p.text,/Invoice TINV-00001/); assert.match(p.text,/Ahmed Ali/); assert.match(p.text,/Balance due: QAR 4,500.00/); assert.match(p.text,/Al Test Tours/);
  await t.call('POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:4500,method:'Cash'});
  assert.match((await open(token)).text,/Paid in full/);
  assert.equal((await open('nope')).status,404); assert.equal((await open('A'.repeat(22))).status,404);
  const trip=(await t.call('GET','/travel-acc/trip?id=101')).body; assert.equal(trip.invoice_link.view_count,2);
});

test('one invoice template per account, shared with every invoice sender', async()=>{
  const {WA_INVOICE_TEMPLATE,waInvoiceTemplateState}=await import('./wa-invoice-template.js');
  assert.equal(TF_INVOICE_TEMPLATE,WA_INVOICE_TEMPLATE,'Trip Accounts uses the shared template');
  assert.ok(!/booking|trip/i.test(WA_INVOICE_TEMPLATE.body),'the wording fits any invoice');
  const t=env0({lastIn:hoursAgo(2)}); await t.setup();
  await t.call('POST','/travel-acc/trip/invoice',{id:101});
  await t.call('POST','/travel-acc/trip/invoice/whatsapp',{id:101});
  // Another sender (Dashboard → Invoice) reads the same state: no second template is created.
  const st=await waInvoiceTemplateState(t.env,7,{waba_id:'W1',wa_token:'tok'},{create:true,fetchFn:t.g.fetchFn});
  assert.equal(st.name,'leadvyne_invoice_link');
  assert.equal(t.g.calls.filter(c=>c.method==='POST'&&/message_templates$/.test(c.url)).length,1,'created once');
  const rows=(await t.env.DB.prepare(`SELECT COUNT(*) n FROM wa_invoice_tpl`).first()).n; assert.equal(rows,1);
});
