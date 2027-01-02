/* ── 🏔️ KMC: a customised message and its PDF, sent on WhatsApp as one message ──
   Used by Trip Accounts (invoice / receipt, travel-accounts-routes.js), the Passenger Ledger (receipt,
   kmc-trips.js) and the Inbox (quotation, below). Inside WhatsApp's 24 hours the PDF goes with the
   message as its caption; after it, WhatsApp only takes an approved template, so that goes with a
   private link to the PDF (deps.sendDocument in worker.js). Each document is claimed first
   (kmcDocClaim): a second send of the same one asks before it repeats.

   A quotation is a `rate` per person for `pax` travellers; `price` is always pax × rate, worked out here
   (quotations from before that have a total only). `charges` are this customer's extras or deductions, and
   kmcQuoteTotal is what they pay. KMC → Settings holds the terms and the cancellation policy, printed
   on every quotation here and every itinerary (made in the browser, frontend/kmc-docs.js).

     GET  /kmc/quote/list?lead_id=                           → {mine, recent, packages} to start from
     POST /kmc/quote/preview {…quote, page?}                → the PDF (page: {svg}, the same page as a picture)
     POST /kmc/itinerary/send {lead_id | phone, name, itin_id, title, message, pdf, resend} → {ok, via, url}
     POST /kmc/quote/send {lead_id, …quote, message, resend, record} → {ok, via, quote_no, url, stage, filed, warn?} */
import {kmcDocClaim, kmcDocDone, kmcAlreadySent, kmcTraveller, kmcPdfText, kmcPdfFile, kmcPdfFit, kmcPdfWrap, kmcPageSvg, kmcOnQuoteSent} from './kmc-crm.js';
import {kmcRoom, kmcRoomLabel} from './kmc-rooms.js';

const err=(status,message)=>Object.assign(new Error(message),{status});
const clip=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const text=(v,n)=>String(v??'').replace(/\r/g,'').trim().slice(0,n);
const last10=p=>String(p||'').replace(/\D/g,'').slice(-10);
export const KMC_CAPTION_MAX=900;   // WhatsApp takes 1024 characters under a document

/* Who gets it: the chat of the number the document is for. An enquiry linked to it counts only while
   it is still that number (a passenger's phone may have been corrected since). */
export async function kmcRecipient(env,cid,crm,{lead_id=0,phone='',name=''}){
  const linked=lead_id?await crm.getLead(env,cid,lead_id):null;
  if(linked&&(!last10(phone)||last10(linked.Phone)===last10(phone))) return linked;
  return (phone?await crm.leadByPhone(env,cid,phone):null)||{Id:0,Name:name,Phone:phone,InboxId:linked?.InboxId||''};
}

// Claim, build, send, record. build(no) → bytes. → Response-ready {status, body}.
export async function kmcSendPdf(env,c,payload,crm,{lead,kind,doc_key,title,message,name,build,template,traveller_no='',by,resend=0,origin}){
  const cid=Number(c.Id), phone=String(lead.Phone||'');
  if(!phone) throw err(400,'There is no WhatsApp number for this customer. Add it first.');
  const claim=await kmcDocClaim(env,cid,{lead_id:lead.Id,kind,doc_key,title,recipient:phone,by,resend,traveller_no});
  if(!claim.ok) return {status:409,body:kmcAlreadySent(claim.last)};
  let out;
  try{ out=await crm.sendDocument(env,c,payload,{lead,phone,kind,message:text(message,KMC_CAPTION_MAX),name,bytes:await build(),template:typeof template==='function'?template():template,origin}); }
  catch(e){ out={ok:false,error:e.message}; }
  await kmcDocDone(env,claim.id,out.ok?'':out.error||'not sent');
  if(!out.ok) return {status:502,body:{error:out.error||'WhatsApp did not accept it.'}};
  return {status:200,body:{ok:true,via:out.via||'chat'},claim_id:claim.id,url:out.url||''};
}

// A PDF made in the browser (Trip Accounts), as base64.
export function kmcPdfBytes(b64,max=7e6){
  const s=String(b64||'').replace(/^data:[^,]*,/,'');
  if(!s||s.length>max) throw err(400,s?'This PDF is too large to send.':'The PDF is missing.');
  let bin; try{ bin=atob(s); }catch(e){ throw err(400,'The PDF could not be read.'); }
  if(!bin.startsWith('%PDF')) throw err(400,'Only a PDF can be sent here.');
  return Uint8Array.from(bin,ch=>ch.charCodeAt(0));
}

/* ── Quotation ── */
const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''));
// The PDF's font has Latin letters only: refuse other scripts rather than print a gap.
const latinOnly=(label,v)=>{ if(/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(v)) throw err(400,`${label}: please write it in English letters — the PDF can't show other scripts. Your message can be in any language.`); };
// Additional charges: [{name, amount, type:'add'|'deduct'}]. A half-filled one is refused, never dropped.
export function kmcCharges(raw){
  if(raw==null||raw==='') return [];
  if(!Array.isArray(raw)) throw err(400,'The additional charges could not be read.');
  if(raw.length>30) throw err(400,'A quotation takes up to 30 additional charges.');
  return raw.map(x=>{
    const name=clip(x?.name,120), amount=Math.round(Number(x?.amount)*100)/100;
    if(!name) throw err(400,'Write what each additional charge is for.');
    if(!(amount>0)) throw err(400,`Add the amount for "${name}".`);
    if(!['add','deduct'].includes(x.type)) throw err(400,`Choose Add or Deduct for "${name}".`);
    latinOnly('Additional charge',name);
    return {name,amount,type:x.type};
  });
}
export const kmcQuoteTotal=q=>Math.round((q.charges||[]).reduce((n,x)=>n+(x.type==='deduct'?-x.amount:x.amount),q.price)*100)/100;
// The two texts of KMC → Settings, checked when saved: what the PDFs can't print is refused, not left out.
export const KMC_POLICY_MAX=20000;
export function kmcPolicyCheck(s){
  for(const [k,label] of [['terms','Terms and conditions'],['cancellation_policy','Cancellation policy']]){
    if(s?.[k]==null) continue;
    if(String(s[k]).length>KMC_POLICY_MAX) throw err(400,`${label}: this is longer than ${KMC_POLICY_MAX.toLocaleString('en-IN')} characters. Please shorten it.`);
    latinOnly(label,String(s[k]));
  }
}
export function kmcQuoteFields(b){
  const q={dest:clip(b.dest,120), dep:isDay(b.dep)?b.dep:'', pax:Math.min(99,Math.max(1,parseInt(b.pax,10)||1)), price:Math.round(Number(b.price)*100)/100,
    cur:/^[A-Z]{3}$/.test(String(b.cur||''))?b.cur:'INR', inc:text(b.inc,600), exc:text(b.exc,400), valid:isDay(b.valid)?b.valid:'', adv:Math.max(0,Math.round(Number(b.adv||0)*100)/100)||0};
  if(!q.dest) throw err(400,'Add the package or destination.');
  if(b.rate!=null&&b.rate!==''){ const rate=Math.round(Number(b.rate)*100)/100; if(!(rate>0)) throw err(400,'Add the rate per person.'); q.rate=rate; q.price=Math.round(rate*q.pax*100)/100; }
  if(!(q.price>0)) throw err(400,'Add the price.');
  const charges=kmcCharges(b.charges); if(charges.length) q.charges=charges;
  const room=kmcRoom(b.room); if(room) q.room=room;
  const total=kmcQuoteTotal(q);
  if(!(total>0)) throw err(400,'The deductions are as much as the package price or more.');
  if(q.adv>total) throw err(400,'The advance is more than the total price.');
  latinOnly('Package',q.dest); latinOnly('Includes',q.inc); latinOnly('Not included',q.exc);
  return q;
}
export const kmcQuotePdf=(q,o)=>kmcPdfFile(kmcQuoteDraw(q,o));
function kmcQuoteDraw(q,{quote_no='DRAFT',name='',phone='',traveller_no='',settings:s,today=new Date().toISOString().slice(0,10)}){
  const cur=q.cur==='INR'?'Rs. ':q.cur+' ', money=n=>cur+Number(n||0).toLocaleString('en-IN',{maximumFractionDigits:2});
  const day=v=>v?new Date(v+'T12:00:00Z').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}):'';
  return ({t,box,page})=>{
    const soft='0.85 0.93 0.89', grey='0.42 0.46 0.5';
    box(0,752,595,90,'0.12 0.36 0.28');
    t(44,806,clip(s.org_name,48),18,true,'1 1 1'); t(44,788,clip([s.phone,s.email,s.website].filter(Boolean).join(' | '),95),9,false,soft); t(44,774,clip(s.address,100),9,false,soft);
    t(44,724,'QUOTATION',16,true); t(370,728,`Quotation no: ${quote_no}`,11,true); t(370,713,`Date: ${day(today)}`,9);
    // Everything below keeps clear of the signature; what doesn't fit goes on the next page.
    let y=690; const need=(h,low=100)=>{ if(y-h<low){ page(); y=790; } };
    const row=(k,v,b)=>{ if(!v) return; t(44,y,k,9.5,false,grey); t(180,y,clip(v,70),10,b); y-=18; };
    row('Prepared for',kmcPdfText(name)||phone,true); row('Traveller ID',traveller_no); row('Phone',phone);
    row('Package',q.dest,true); row('Travel date',day(q.dep)||'To be decided'); row('Travellers',String(q.pax)); row('Room sharing',kmcRoomLabel(q.room),true); row('Valid until',day(q.valid));
    const split=v=>v.split(/\n|;|,(?!\d{3}\b)/).map(x=>x.trim()).filter(Boolean), long=split(q.inc).concat(split(q.exc)).reduce((n,l)=>n+kmcPdfWrap(l,88).length,0)>20;
    // One line each while they fit on the page, else a running paragraph, so nothing is left out.
    const list=(title,v)=>{ const lines=long?[split(v).join('; ')].filter(Boolean):split(v); if(!lines.length) return; need(40); y-=8; t(44,y,title,11,true); y-=17;
      for(const l of lines) kmcPdfWrap(l,88).forEach((x,i)=>{ need(14); t(54,y,(i||long?'  ':'- ')+x,9.5); y-=14; }); };
    list('Includes',q.inc); list('Not included',q.exc);
    y-=14; const sum=(k,v,rgb)=>{ need(30); box(44,y-8,507,26,rgb); t(54,y,k,11,true); t(400,y,v,12,true); y-=30; };
    const extra=q.charges||[];
    if(q.pax>1) sum('Rate per person',money(q.rate||q.price/q.pax),'0.97 0.97 0.97');
    if(q.pax>1&&!extra.length) sum('Number of travellers',String(q.pax),'0.97 0.97 0.97');
    if(extra.length){
      sum(q.pax>1?`Package price (${q.pax} travellers)`:'Package price',money(q.price),'0.97 0.97 0.97'); need(40); t(54,y,'Additional charges',10,true,grey); y-=18;
      for(const x of extra){ const lines=kmcPdfFit(x.name,330,10); need(lines.length*13+6); t(400,y,`${x.type==='deduct'?'-':'+'} ${money(x.amount)}`,10.5); for(const l of lines){ t(54,y,l,10); y-=13; } y-=5; }
      y-=8;
    }
    sum(extra.length?'Final total':q.pax>1?`Total price for ${q.pax} travellers`:'Total price',money(kmcQuoteTotal(q)),'0.86 0.95 0.89'); if(q.adv) sum('Advance to confirm',money(q.adv),'0.99 0.93 0.86');
    t(400,78,clip(s.signatory,30),9.5,true); t(400,65,clip(s.org_name,34),8.5);
    t(44,40,'Seats and prices are confirmed only when the advance is received.',8.5,false,grey);
    // The first lines share this page when there is room; the rest runs on for as many pages as it takes.
    let low=100;
    for(const [title,v] of [['Terms and conditions',s.terms],['Cancellation policy',s.cancellation_policy]]){
      if(!text(v,KMC_POLICY_MAX)) continue;
      const line=h=>{ if(y-h<low){ page(); y=790; low=50; } };
      y-=12; line(46); t(44,y,title,11,true); y-=17;
      for(const p of text(v,KMC_POLICY_MAX).split('\n')){
        const lines=kmcPdfFit(p.replace(/^\s*[•▪●◦‣*]\s*/,'- '),507,9);
        if(!lines.length){ y-=6; continue; }
        for(const l of lines){ line(12.5); t(44,y,l,9); y-=12.5; }
      }
    }
  };
}
// The invoice when it is sent from the Inbox (Trip Accounts sends its own PDF, with the letterhead).
export function kmcInvoicePdf({t,lines,s,cur,agency,traveller_no=''}){
  const n=v=>Number(v||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  return kmcPdfFile(({t:put,box})=>{
    box(0,772,595,70,'0.12 0.36 0.28'); put(44,802,clip(agency,48),18,true,'1 1 1');
    put(44,744,`Invoice ${t.invoice_no}`,16,true); put(400,744,`Date: ${t.invoice_date||''}`,10);
    let y=716; for(const [k,v] of [['Customer',t.name],['Phone',t.phone],['Traveller ID',traveller_no],['Trip',t.package],['Travel date',t.depart_date],['Travellers',t.pax]]){ if(!v) continue; put(44,y,k,9.5,false,'0.42 0.46 0.5'); put(150,y,clip(v,75),10,k==='Customer'); y-=17; }
    y-=10; box(44,y-7,507,22,'0.93 0.95 0.94'); put(52,y,'Description',10,true); put(440,y,`Amount (${cur})`,10,true); y-=24;
    const sale=lines.filter(l=>l.kind==='sale'&&l.status==='active'), shown=sale.slice(0,sale.length>22?21:22);
    for(const l of shown){ put(52,y,clip([l.product,l.description].filter(Boolean).join(' - '),78),10); put(440,y,n(l.amount),10); y-=17; }
    if(sale.length>shown.length){ put(52,y,`${sale.length-shown.length} more items`,10); put(440,y,n(sale.slice(shown.length).reduce((a,l)=>a+Number(l.amount),0)),10); y-=17; }
    y-=8; for(const [k,v,b] of [[`Total${s.vat?` (incl. tax ${n(s.vat)})`:''}`,s.sales,true],['Received',s.received],['Balance due',s.balance,true]]){ if(b) box(44,y-7,507,22,'0.86 0.95 0.89'); put(52,y,k,11,b); put(440,y,n(v),11,b); y-=24; }
  });
}
/* What the Inbox can start a quotation from: this customer's own quotations, the account's packages, and the
   team's latest (package and price only — never whose they were, nor that customer's additional charges and room). */
async function quoteChoices(env,c,cid,crm,lead_id){
  const row=r=>({quote_no:r.quote_no,at:r.at,by:r.sent_by,url:r.url,q:JSON.parse(r.fields)});
  const [mine,recent,packages]=await Promise.all([
    env.DB.prepare(`SELECT * FROM kmc_quotes WHERE client_id=? AND lead_id=? ORDER BY id DESC LIMIT 10`).bind(cid,lead_id).all().then(r=>(r.results||[]).map(row)),
    env.DB.prepare(`SELECT fields FROM kmc_quotes WHERE client_id=? AND lead_id<>? ORDER BY id DESC LIMIT 60`).bind(cid,lead_id).all().then(r=>(r.results||[]).map(x=>{ const {charges,room,...q}=JSON.parse(x.fields); return q; })),
    crm.packages?crm.packages(env,c).catch(()=>[]):[]]);
  const seen=new Set();
  return {mine, recent:recent.filter(q=>{ const k=q.dest.toLowerCase(); return seen.has(k)?false:seen.add(k); }).slice(0,12), packages};
}
// The trip a quotation is filed as (the ta_bookings row the Trips screen shows).
export function kmcQuoteTrip(cid,lead,q,quote_no,now=new Date().toISOString()){
  const note=[`Quotation ${quote_no} sent from the Inbox${q.valid?' - valid till '+q.valid:''}`,q.room?'Room sharing: '+kmcRoomLabel(q.room):'',q.inc?'Includes: '+q.inc:'',q.exc?'Not included: '+q.exc:'',q.rate&&q.pax>1?`Rate: ${q.pax} x ${q.cur} ${q.rate} per person`:'',...(q.charges?[`Package price: ${q.cur} ${q.price}`,...q.charges.map(x=>`${x.type==='deduct'?'-':'+'} ${x.name}: ${q.cur} ${x.amount}`)]:[]),q.adv?`Advance to book: ${q.cur} ${q.adv}`:''].filter(Boolean).join('\n');
  const core={client_name:lead.Name||String(lead.Phone||''),client_phone:String(lead.Phone||''),package_name:q.dest,departure_date:q.dep||null,pax:q.pax,currency:q.cur,sell_price:kmcQuoteTotal(q),deposit:0,status:'quoted',notes:note,client_id:String(cid)};
  return {core,row:{...core,destination:q.dest,adults:q.pax,status_changed_at:now,created_at:now.slice(0,10),lead_id:String(lead.Id),source:'whatsapp_chat'}};
}
/* 🗺️ An itinerary from Quotes → Itineraries: the PDF is made on the phone or PC (it has the photos and layout
   chosen there) and goes out here like every other document, to an enquiry or to a typed number. */
export async function kmcItinerarySend({env,c,cid,payload,body,by,crm,audit,url}){
  const title=clip(body.title,120)||'Itinerary', phone=clip(body.phone,40).replace(/[^\d+]/g,'');
  let lead=await (body.lead_id?crm.getLead(env,cid,Number(body.lead_id)):null);
  if(body.lead_id&&!lead) throw err(404,'Enquiry not found');
  if(!lead){
    if(phone.replace(/\D/g,'').length<10) throw err(400,'Choose the customer, or type their full WhatsApp number.');
    lead=await kmcRecipient(env,cid,crm,{phone,name:clip(body.name,80)});
  }
  const message=text(body.message,KMC_CAPTION_MAX); if(!message) throw err(400,'Write the message that goes with the itinerary.');
  const bytes=kmcPdfBytes(body.pdf,2e7), traveller_no=lead.Id?await kmcTraveller(env,cid,{phone:lead.Phone,name:lead.Name,lead_id:lead.Id}):'';
  // Without an enquiry the number is part of the document's key, so two people never count as one.
  const r=await kmcSendPdf(env,c,payload,crm,{lead,kind:'itinerary',doc_key:`itin:${clip(body.itin_id,40)}${lead.Id?'':':'+last10(lead.Phone)}`,title:`Itinerary: ${title}`,message,
    name:`Itinerary-${title.replace(/[^\w]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40)||'trip'}.pdf`,build:()=>bytes,template:{name:lead.Name,trip:title},traveller_no,by,resend:body.resend,origin:url.origin});
  if(r.status===200) await audit(env,cid,'itinerary',Number(lead.Id)||null,'sent',{itinerary:title,to:lead.Phone,via:r.body.via},by).catch(e=>console.error('[kmc-itinerary]',e.message));
  return {status:r.status,body:r.status===200?{...r.body,url:r.url||''}:r.body};
}
export async function kmcQuoteRoute({env,c,cid,payload,path,method,body,by,crm,settings,nextNo,audit,url}){
  if(path==='/quote/list'&&method==='GET') return {status:200,body:await quoteChoices(env,c,cid,crm,Number(url.searchParams.get('lead_id'))||0)};
  if(method!=='POST'||!/^\/quote\/(preview|send)$/.test(path)) return null;
  const lead=await crm.getLead(env,cid,body.lead_id); if(!lead) throw err(404,'Enquiry not found');
  const q=kmcQuoteFields(body), traveller_no=await kmcTraveller(env,cid,{phone:lead.Phone,name:lead.Name,lead_id:lead.Id});
  const base={name:lead.Name,phone:lead.Phone,traveller_no,settings};
  if(path==='/quote/preview') return body.page?{status:200,body:{svg:kmcPageSvg(kmcQuoteDraw(q,base))}}:new Response(kmcQuotePdf(q,base),{headers:{'Content-Type':'application/pdf','Cache-Control':'no-store'}});
  if(!text(body.message,KMC_CAPTION_MAX)) throw err(400,'Write the message that goes with the quotation.');
  const parts=['inbox',q.dest.toLowerCase(),q.dep,q.pax,q.cur,q.price,q.adv,q.valid,q.inc,q.exc,...(q.charges?[JSON.stringify(q.charges)]:[]),...(q.room?['room:'+q.room]:[])].join('|');
  const doc_key='inbox:'+[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(parts)))].slice(0,12).map(x=>x.toString(16).padStart(2,'0')).join('');
  // The same quotation sent again keeps its number and its trip.
  const prev=await env.DB.prepare(`SELECT quote_no, filed FROM kmc_quotes WHERE client_id=? AND lead_id=? AND doc_key=? ORDER BY id DESC LIMIT 1`).bind(cid,Number(lead.Id),doc_key).first();
  let quote_no='';
  const total=kmcQuoteTotal(q), amount=`${q.cur} ${total.toLocaleString('en-IN')}`;
  const r=await kmcSendPdf(env,c,payload,crm,{lead,kind:'quotation',doc_key,title:`Quotation: ${q.dest} · ${amount}`,message:body.message,name:`Quotation-${q.dest.replace(/[^\w]+/g,'-').slice(0,40)}.pdf`,
    build:async()=>{ quote_no=prev?.quote_no||await nextNo(env,cid,'quotation','KMC-Q'); return kmcQuotePdf(q,{...base,quote_no}); },
    template:{name:lead.Name,trip:q.dest,amount},traveller_no,by,resend:body.resend,origin:url.origin});
  if(r.status!==200) return {status:r.status,body:r.body};
  /* It is with the customer now. Everything about it is recorded here, not in the agent's browser, so it is
     complete even if they close the app; one record failing never hides the send or stops the others.
     (An Inbox page from before this sends no `record` and files the trip and the stage itself.) */
  const warn=[], step=(what,p)=>Promise.resolve().then(p).catch(e=>{ console.error('[kmc-quote]',what,e.message); warn.push(what); return null; });
  let filed=!!prev?.filed;
  const [stage]=await Promise.all([
    body.record?step('the pipeline stage',()=>kmcOnQuoteSent(env,c,lead,quote_no,crm)):null,
    body.record&&!filed&&crm.fileTrip?step('Trips',async()=>{ const t=kmcQuoteTrip(cid,lead,q,quote_no); filed=await crm.fileTrip(env,c,t.row,t.core)!==false; }):null,
    step('the history',()=>audit(env,cid,'quotation',Number(lead.Id),'sent',{quote_no,package:q.dest,price:total,...(q.charges?{charges:q.charges}:{}),...(q.room?{room:q.room}:{}),to:lead.Phone,via:r.body.via},by)),
    crm.chatEvent?step('the chat',()=>crm.chatEvent(env,c,lead,`🧾 Quotation ${quote_no} sent: ${q.dest}, ${amount}`,{type:'quotation',quote_no},by)):null,
  ]);
  await step('the quotation list',()=>env.DB.prepare(`INSERT INTO kmc_quotes (client_id,lead_id,quote_no,doc_key,fields,url,via,filed,sent_by,at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(cid,Number(lead.Id),quote_no,doc_key,JSON.stringify(q),r.url||'',r.body.via,filed?1:0,by,new Date().toISOString()).run());
  return {status:200,body:{...r.body,quote_no,url:r.url||'',stage,filed,...(warn.length?{warn}:{})}};
}
