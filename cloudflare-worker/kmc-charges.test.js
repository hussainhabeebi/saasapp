// 🏔️ KMC: additional charges on a quotation, and the client's own terms and cancellation policy on its PDF.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
import {kmcQuoteFields,kmcQuoteTotal,kmcQuotePdf} from './kmc-docs.js';
import {kmcPdfFit} from './kmc-crm.js';

const BOSS='boss@kmc.org', AGENT='agent@kmc.org';
const C={Id:9,client_name:'KMC',industry:'travel',custom_dashboard:'kmc',authentik_email:BOSS,team_emails:AGENT};
const CHARGES=[{name:'First-class train upgrade',amount:2000,type:'add'},{name:'Pichola boat ride',amount:500,type:'add'},{name:'One-way flight only',amount:3000,type:'deduct'}];
const Q={lead_id:1,dest:'Rajasthan 6D',pax:1,price:20000,cur:'INR',charges:CHARGES,message:'Hi',record:1};
const latin=b=>new TextDecoder('latin1').decode(b), pages=pdf=>(pdf.match(/\/Type \/Page /g)||[]).length;
const lines=pdf=>[...pdf.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m=>m[1].replace(/\\(.)/g,'$1'));
function setup(){
  const env={DB:sqliteD1()}, sends=[], trips=[], events=[], leads=[{Id:1,Name:'Anu',Phone:'919847000001'},{Id:2,Name:'Biju',Phone:'919847000002'}];
  const crm={getLead:async(e,c,id)=>leads.find(l=>l.Id===Number(id))||null,leadByPhone:async()=>null,sendDocument:async(e,c,p,d)=>{ sends.push(d); return {ok:true,via:'chat',url:'https://w.test/inv/a'}; },
    patchLeads:async()=>{},broadcast:async()=>{},fileTrip:async(e,c,row)=>{ trips.push(row); return true; },chatEvent:async(e,c,l,t)=>events.push(t),packages:async()=>[]};
  const call=async(path,body,who=BOSS)=>{ const r=await handleKmc(new Request('https://w.test/kmc'+path,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})}),env,{requireSession:async()=>({cid:'9',email:who}),getClient:async()=>C,json:(d,s=200)=>new Response(JSON.stringify(d),{status:s}),crm});
    const b=new Uint8Array(await r.arrayBuffer()); let j=null; try{ j=JSON.parse(new TextDecoder().decode(b)); }catch(e){} return {status:r.status,body:j,pdf:latin(b)}; };
  return {call,sends,trips,events};
}
test('the sample charges make 20,000 into 19,500, on the PDF and everywhere it is recorded', async()=>{
  const t=setup(), v=lines((await t.call('/quote/preview',Q)).pdf), at=v.indexOf('Package price');
  assert.deepEqual(v.slice(at,at+10),['Package price','Rs. 20,000','Additional charges','+ Rs. 2,000','First-class train upgrade','+ Rs. 500','Pichola boat ride','- Rs. 3,000','One-way flight only','Final total']); assert.equal(v[at+10],'Rs. 19,500');
  assert.equal((await t.call('/quote/send',Q)).status,200);
  assert.equal(t.trips[0].sell_price,19500); assert.match(t.trips[0].notes,/Package price: INR 20000[\s\S]*- One-way flight only: INR 3000/);
  assert.match(t.events[0],/INR 19,500/); assert.equal(t.sends[0].template.amount,'INR 19,500'); assert.match(latin(t.sends[0].bytes),/Rs\. 19,500/);
  const mine=(await t.call('/quote/list?lead_id=1')).body.mine[0].q; assert.equal(mine.price,20000); assert.deepEqual(mine.charges,CHARGES);
  const other=(await t.call('/quote/list?lead_id=2')).body.recent[0]; assert.equal(other.price,20000); assert.equal(other.charges,undefined,"another customer's charges are not offered");
});
test('editing or deleting a charge makes a new quotation; no charges, no section', async()=>{
  const t=setup(); await t.call('/quote/send',Q); assert.equal((await t.call('/quote/send',Q)).status,409);
  const less={...Q,charges:CHARGES.slice(0,2)}; assert.equal((await t.call('/quote/send',less)).status,200); assert.match(latin(t.sends[1].bytes),/Rs\. 22,500/);
  const none=lines((await t.call('/quote/preview',{...Q,charges:[]})).pdf); assert.ok(none.includes('Total price')); assert.ok(!none.some(x=>/Additional|Final total|Package price|Terms|Cancellation/.test(x)));
});
test('a charge that is half filled, or takes the price to nothing, is refused', ()=>{
  const f=charges=>()=>kmcQuoteFields({...Q,charges});
  assert.throws(f([{name:'',amount:5,type:'add'}]),/what each/); assert.throws(f([{name:'Train',amount:0,type:'add'}]),/amount for "Train"/); assert.throws(f([{name:'Train',amount:-5,type:'add'}]),/amount/);
  assert.throws(f([{name:'Train',amount:5}]),/Add or Deduct/); assert.throws(f([{name:'ബോട്ട്',amount:5,type:'add'}]),/English letters/); assert.throws(f([{name:'x',amount:20000,type:'deduct'}]),/deductions/);
  assert.throws(()=>kmcQuoteFields({...Q,adv:19600}),/advance/); assert.equal(kmcQuoteTotal(kmcQuoteFields({...Q,charges:[{name:'a',amount:.1,type:'add'},{name:'b',amount:.2,type:'add'}]})),20000.3);
});
test('terms and cancellation policy: saved by the admin, whole on the PDF over several pages', async()=>{
  const t=setup(), terms=Array.from({length:120},(_,i)=>`${i+1}. TERM-${i+1}- the guest agrees to follow the trip leader and carry a valid ID (₹${i}).`).join('\n'), cancellation_policy='• Before 30 days: 10%\n• Later: '+'X'.repeat(300)+' END-OF-POLICY';
  assert.equal((await t.call('/settings',{settings:{terms:'x'}},AGENT)).status,403);
  assert.equal((await t.call('/settings',{settings:{terms,cancellation_policy}})).status,200);
  const s=(await t.call('/settings',null,AGENT)).body.settings; assert.equal(s.terms,terms); assert.equal(s.cancellation_policy,cancellation_policy);
  await t.call('/settings',{settings:{phone:'99'}}); assert.equal((await t.call('/settings')).body.settings.terms,terms,'other settings leave it alone');
  const pdf=(await t.call('/quote/preview',Q)).pdf, v=lines(pdf), all=v.join(' ');
  assert.ok(pages(pdf)>=3); assert.match(pdf,new RegExp(`/Count ${pages(pdf)}>>`));
  for(let i=1;i<=120;i++) assert.ok(all.includes(`TERM-${i}-`),`term ${i}`);
  assert.ok(v.includes('Terms and conditions')&&v.includes('Cancellation policy')); assert.equal(v.join('').match(/X/g).length,300); assert.match(all,/END-OF-POLICY/); assert.match(all,/- Before 30 days/);
  for(const m of pdf.matchAll(/ Tf (\d+) (-?[\d.]+) Td/g)) assert.ok(Number(m[2])>=36,'nothing below the page');
  // Every object sits where the file's index says: a PDF viewer opens it without repair.
  const offs=[...pdf.slice(pdf.lastIndexOf('\nxref')).matchAll(/(\d{10}) 00000 n/g)].map(m=>Number(m[1])); offs.forEach((o,i)=>assert.ok(pdf.startsWith(`${i+1} 0 obj`,o)));
  const svg=(await t.call('/quote/preview',{...Q,page:1})).body.svg; assert.match(svg,new RegExp(`viewBox="0 0 595 ${842*pages(pdf)}"`)); assert.match(svg,/END-OF-POLICY/);
  const bad=await t.call('/settings',{settings:{terms:'നിബന്ധനകൾ'}}); assert.equal(bad.status,400); assert.match(bad.body.error,/English letters/);
  assert.equal((await t.call('/settings',{settings:{terms:'a'.repeat(20001)}})).status,400,'never cut silently');
});
test('many charges run on to the next page; lines fit their width', ()=>{
  const q=kmcQuoteFields({...Q,inc:Array.from({length:18},(_,i)=>'item '+i).join('\n'),charges:Array.from({length:30},(_,i)=>({name:`Charge ${i+1} `+'W'.repeat(100),amount:1,type:'add'}))});
  const pdf=latin(kmcQuotePdf(q,{settings:{}})), v=lines(pdf); assert.ok(pages(pdf)>1); assert.equal(v.join('').match(/W/g).length,3000); assert.ok(v.includes('Rs. 20,030'));
  assert.deepEqual(kmcPdfFit('aa bb',12,10),['aa','bb']);
});
