import test from 'node:test';
import assert from 'node:assert/strict';
import {leadDocsParse, leadDocsSend, leadDocsQuotePdfOpts, leadDocsB64, leadDocsFileName, LEAD_DOCS_FILE_MAX} from './lead-docs.js';

const form=(o, files=[])=>{ const f=new FormData(); for(const [k,v] of Object.entries(o)) f.append(k,v); files.forEach(x=>f.append('files',x)); return f; };
const PKG={Id:7, name:'Agatti Island 3N', nights:3, pdf_url:'https://drive.google.com/file/d/abc/view'};
const LEAD={Id:42, ClientId:5, Name:'Anita', Phone:'919876543210'};
const deps=(over={})=>{
  const calls={email:[], wa:[], pdf:[]};
  return {calls, d:{
    loadLead:async id=>id===42?LEAD:null,
    checkAccess:async()=>'',
    loadPackage:async id=>id==='7'?PKG:null,
    buildPdf:async(pkg,opts)=>{ calls.pdf.push(opts); return new TextEncoder().encode('%PDF-1.4 '+(opts?.tag||'ITIN')); },
    fetchPdf:async()=>new TextEncoder().encode('%PDF-1.4 brochure'),
    sendEmail:async m=>{ calls.email.push(m); return {ok:true}; },
    sendWhatsApp:async(l,m)=>{ calls.wa.push(m); return {ok:true, sent:1+m.files.length, via:'chat'}; },
    ...over}};
};

test('parse: needs a channel, a document, a package for package docs, an email for email, an amount for a quotation', ()=>{
  assert.match(leadDocsParse(form({lead_id:42, docs:'itinerary'})).error, /Email, WhatsApp/);
  assert.match(leadDocsParse(form({lead_id:42, via:'whatsapp'})).error, /at least one document/);
  assert.match(leadDocsParse(form({lead_id:42, via:'whatsapp', docs:'itinerary'})).error, /package/);
  assert.match(leadDocsParse(form({lead_id:42, via:'email', docs:'itinerary', package_id:7, email:'nope'})).error, /email address/);
  assert.match(leadDocsParse(form({lead_id:42, via:'whatsapp', docs:'quotation', package_id:7})).error, /quoted amount/);
  const big=new File([new Uint8Array(LEAD_DOCS_FILE_MAX+1)], 'big.pdf', {type:'application/pdf'});
  assert.match(leadDocsParse(form({lead_id:42, via:'whatsapp'}, [big])).error, /larger than 10 MB/);
  const ok=leadDocsParse(form({lead_id:42, via:'email,whatsapp,fax', docs:'itinerary,brochure,bogus', package_id:7, email:'a@b.co'}));
  assert.deepEqual([ok.docs, ok.via, ok.email], [['itinerary','brochure'], ['email','whatsapp'], 'a@b.co']);
});

test('send: itinerary + brochure + quotation + an attached file go by email and WhatsApp', async ()=>{
  const {calls, d}=deps();
  const extra=new File(['hello'], 'visa-checklist.pdf', {type:'application/pdf'});
  const req=leadDocsParse(form({lead_id:42, via:'email,whatsapp', docs:'itinerary,brochure,quotation', package_id:7, email:'anita@example.com',
    quote:JSON.stringify({amount:85000, ref:'Q-1027', adults:2, children:1, rooms:1, meal:'MAP', travelDate:'2027-01-12'})}, [extra]));
  const out=await leadDocsSend({client_name:'Scallops Holidays'}, req, d);
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.docs.map(x=>x.name), ['Agatti-Island-3N-Itinerary.pdf','Agatti-Island-3N-Brochure.pdf','Quotation-Q-1027.pdf','visa-checklist.pdf']);
  assert.equal(calls.pdf[0], null);                            // the itinerary
  assert.equal(calls.pdf[1].tag, 'QUOTATION');
  assert.match(calls.pdf[1].priceBand.value, /85,000/);
  const mail=calls.email[0];
  assert.equal(mail.to, 'anita@example.com');
  assert.equal(mail.attachments.length, 4);
  assert.equal(Buffer.from(mail.attachments[3].content,'base64').toString(), 'hello');
  assert.match(mail.subject, /Agatti Island 3N/);
  assert.match(mail.html, /Dear Anita/);
  assert.equal(calls.wa[0].files.length, 4);
  assert.deepEqual([out.body.email.ok, out.body.whatsapp.ok, out.body.whatsapp.sent], [true, true, 5]);
});

test('send: a brochure that cannot be downloaded goes as its link; no brochure at all is skipped', async ()=>{
  const {calls, d}=deps({fetchPdf:async()=>null});
  const req=leadDocsParse(form({lead_id:42, via:'whatsapp', docs:'brochure', package_id:7}));
  const out=await leadDocsSend({}, req, d);
  assert.equal(out.status, 200);
  assert.equal(calls.wa[0].files.length, 0);
  assert.match(calls.wa[0].text, /Brochure: https:\/\/drive\.google\.com/);
  const {d:d2}=deps({loadPackage:async()=>({...PKG, pdf_url:''})});
  const none=await leadDocsSend({}, leadDocsParse(form({lead_id:42, via:'whatsapp', docs:'brochure', package_id:7})), d2);
  assert.equal(none.status, 400);
  assert.match(none.body.error, /no PDF brochure/);
});

test('send: refusals and failures are reported, not hidden', async ()=>{
  const {d}=deps({checkAccess:async()=>'This chat is assigned to someone else.'});
  const req=leadDocsParse(form({lead_id:42, via:'whatsapp', docs:'itinerary', package_id:7}));
  assert.equal((await leadDocsSend({}, req, d)).status, 403);
  const {d:d2}=deps({sendWhatsApp:async()=>({ok:false, sent:1, error:'24-hour window closed'}), sendEmail:async()=>({ok:false, error:'Connect Resend first.'})});
  const both=leadDocsParse(form({lead_id:42, via:'email,whatsapp', docs:'itinerary', package_id:7, email:'a@b.co'}));
  const out=await leadDocsSend({}, both, d2);
  assert.equal(out.status, 502);
  assert.deepEqual([out.body.email.error, out.body.whatsapp.error], ['Connect Resend first.', '24-hour window closed']);
  const {d:d3}=deps();
  assert.equal((await leadDocsSend({}, leadDocsParse(form({lead_id:9, via:'whatsapp', docs:'itinerary', package_id:7})), d3)).status, 404);
});

test('helpers: quotation facts, file names, base64', ()=>{
  const o=leadDocsQuotePdfOpts({amount:120000, currency:'INR', ref:'Q-9', validUntil:'2027-02-01', travelDate:'2027-01-12', nights:0, adults:2, children:0, rooms:1, meal:'AP', note:''}, {nights:4});
  assert.deepEqual(o.facts.map(f=>f[0]), ['Travel date','Duration','Travellers','Rooms / meals']);
  assert.equal(o.facts[1][1], '4N / 5D');
  assert.match(o.priceBand.note, /Quotation Q-9 · valid until 1 Feb 2027/);
  assert.equal(leadDocsFileName('itinerary', {name:'Kadmat / Bangaram 5N!'}), 'Kadmat-Bangaram-5N-Itinerary.pdf');
  assert.equal(leadDocsB64(new Uint8Array([104,105])), 'aGk=');
});

test('the real itinerary builder makes the quotation PDF', async ()=>{
  const {taBuildItineraryPdf}=await import('./travel-itinerary.js');
  const pkg={name:'Agatti Island 3N', destination:'Lakshadweep', nights:3, itinerary:'Day 1: Arrive Agatti\nDay 2: Lagoon tour\nDay 3: Bangaram day trip'};
  const bytes=taBuildItineraryPdf(pkg, null, {agencyName:'Scallops', ...leadDocsQuotePdfOpts({amount:85000, currency:'INR', ref:'Q-1', adults:2, children:0, rooms:1, meal:'MAP', travelDate:'2027-01-12', nights:0, validUntil:'', note:''}, pkg)});
  const text=Buffer.from(bytes).toString('latin1');
  assert.match(text, /^%PDF-/);
  assert.match(text, /QUOTATION/);
  assert.match(text, /QUOTED PRICE/);
  assert.match(text, /85,000/);
});
