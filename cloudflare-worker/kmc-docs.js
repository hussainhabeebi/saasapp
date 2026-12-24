/* ── 🏔️ KMC: a customised message and its PDF, sent on WhatsApp as one message ──
   Used by Trip Accounts (invoice / receipt, travel-accounts-routes.js), the Passenger Ledger (receipt,
   kmc-trips.js) and the Inbox (quotation, below). Inside WhatsApp's 24 hours the PDF goes with the
   message as its caption; after it, WhatsApp only takes an approved template, so that goes with a
   private link to the PDF (deps.sendDocument in worker.js). Each document is claimed first
   (kmcDocClaim): a second send of the same one asks before it repeats.

     POST /kmc/quote/preview {…quote}                       → the PDF
     POST /kmc/quote/send {lead_id, …quote, message, resend} → {ok, via, quote_no} */
import {kmcDocClaim, kmcDocDone, kmcAlreadySent, kmcTraveller, kmcPdfText, kmcPdfFile, kmcPdfWrap} from './kmc-crm.js';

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
  return {status:200,body:{ok:true,via:out.via||'chat'},claim_id:claim.id};
}

// A PDF made in the browser (Trip Accounts), as base64.
export function kmcPdfBytes(b64){
  const s=String(b64||'').replace(/^data:[^,]*,/,'');
  if(!s||s.length>7e6) throw err(400,s?'This PDF is too large to send.':'The PDF is missing.');
  let bin; try{ bin=atob(s); }catch(e){ throw err(400,'The PDF could not be read.'); }
  if(!bin.startsWith('%PDF')) throw err(400,'Only a PDF can be sent here.');
  return Uint8Array.from(bin,ch=>ch.charCodeAt(0));
}

/* ── Quotation ── */
const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''));
// The PDF's font has Latin letters only: refuse other scripts rather than print a gap.
const latinOnly=(label,v)=>{ if(/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(v)) throw err(400,`${label}: please write it in English letters — the PDF can't show other scripts. Your message can be in any language.`); };
export function kmcQuoteFields(b){
  const q={dest:clip(b.dest,120), dep:isDay(b.dep)?b.dep:'', pax:Math.min(99,Math.max(1,parseInt(b.pax,10)||1)), price:Math.round(Number(b.price)*100)/100,
    cur:/^[A-Z]{3}$/.test(String(b.cur||''))?b.cur:'INR', inc:text(b.inc,600), exc:text(b.exc,400), valid:isDay(b.valid)?b.valid:'', adv:Math.max(0,Math.round(Number(b.adv||0)*100)/100)||0};
  if(!q.dest) throw err(400,'Add the package or destination.');
  if(!(q.price>0)) throw err(400,'Add the price.');
  if(q.adv>q.price) throw err(400,'The advance is more than the total price.');
  latinOnly('Package',q.dest); latinOnly('Includes',q.inc); latinOnly('Not included',q.exc);
  return q;
}
export function kmcQuotePdf(q,{quote_no='DRAFT',name='',phone='',traveller_no='',settings:s,today=new Date().toISOString().slice(0,10)}){
  const cur=q.cur==='INR'?'Rs. ':q.cur+' ', money=n=>cur+Number(n||0).toLocaleString('en-IN',{maximumFractionDigits:2});
  const day=v=>v?new Date(v+'T12:00:00Z').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}):'';
  return kmcPdfFile(({t,box})=>{
    const soft='0.85 0.93 0.89', grey='0.42 0.46 0.5';
    box(0,752,595,90,'0.12 0.36 0.28');
    t(44,806,clip(s.org_name,48),18,true,'1 1 1'); t(44,788,clip([s.phone,s.email,s.website].filter(Boolean).join(' | '),95),9,false,soft); t(44,774,clip(s.address,100),9,false,soft);
    t(44,724,'QUOTATION',16,true); t(370,728,`Quotation no: ${quote_no}`,11,true); t(370,713,`Date: ${day(today)}`,9);
    let y=690; const row=(k,v,b)=>{ if(!v) return; t(44,y,k,9.5,false,grey); t(180,y,clip(v,70),10,b); y-=18; };
    row('Prepared for',kmcPdfText(name)||phone,true); row('Traveller ID',traveller_no); row('Phone',phone);
    row('Package',q.dest,true); row('Travel date',day(q.dep)||'To be decided'); row('Travellers',String(q.pax)); row('Valid until',day(q.valid));
    const split=v=>v.split(/\n|;|,(?!\d{3}\b)/).map(x=>x.trim()).filter(Boolean), long=split(q.inc).concat(split(q.exc)).reduce((n,l)=>n+kmcPdfWrap(l,88).length,0)>20;
    // One line each while they fit on the page, else a running paragraph, so nothing is left out.
    const list=(title,v)=>{ const lines=long?[split(v).join('; ')].filter(Boolean):split(v); if(!lines.length) return; y-=8; t(44,y,title,11,true); y-=17;
      for(const l of lines) kmcPdfWrap(l,88).forEach((x,i)=>{ t(54,y,(i||long?'  ':'- ')+x,9.5); y-=14; }); };
    list('Includes',q.inc); list('Not included',q.exc);
    y-=14; const sum=(k,v,rgb)=>{ box(44,y-8,507,26,rgb); t(54,y,k,11,true); t(400,y,v,12,true); y-=30; };
    if(q.pax>1) sum('Per person',money(q.price/q.pax),'0.97 0.97 0.97');
    sum('Total price',money(q.price),'0.86 0.95 0.89'); if(q.adv) sum('Advance to confirm',money(q.adv),'0.99 0.93 0.86');
    t(400,78,clip(s.signatory,30),9.5,true); t(400,65,clip(s.org_name,34),8.5);
    t(44,40,'Seats and prices are confirmed only when the advance is received.',8.5,false,grey);
  });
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
export async function kmcQuoteRoute({env,c,cid,payload,path,method,body,by,crm,settings,nextNo,audit,origin}){
  if(method!=='POST'||!/^\/quote\/(preview|send)$/.test(path)) return null;
  const lead=await crm.getLead(env,cid,body.lead_id); if(!lead) throw err(404,'Enquiry not found');
  const q=kmcQuoteFields(body), traveller_no=await kmcTraveller(env,cid,{phone:lead.Phone,name:lead.Name,lead_id:lead.Id});
  const base={name:lead.Name,phone:lead.Phone,traveller_no,settings};
  if(path==='/quote/preview') return new Response(kmcQuotePdf(q,base),{headers:{'Content-Type':'application/pdf','Cache-Control':'no-store'}});
  if(!text(body.message,KMC_CAPTION_MAX)) throw err(400,'Write the message that goes with the quotation.');
  const doc_key=['inbox',q.dest.toLowerCase(),q.dep,q.pax,q.cur,q.price,q.adv,q.valid,q.inc,q.exc].join('|');
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(doc_key)))].slice(0,12).map(x=>x.toString(16).padStart(2,'0')).join('');
  let quote_no='';
  const r=await kmcSendPdf(env,c,payload,crm,{lead,kind:'quotation',doc_key:'inbox:'+hash,title:`Quotation: ${q.dest} · ${q.cur} ${q.price.toLocaleString('en-IN')}`,message:body.message,name:`Quotation-${q.dest.replace(/[^\w]+/g,'-').slice(0,40)}.pdf`,
    build:async()=>{ quote_no=await nextNo(env,cid,'quotation','KMC-Q'); return kmcQuotePdf(q,{...base,quote_no}); },
    template:{name:lead.Name,trip:q.dest,amount:`${q.cur} ${q.price.toLocaleString('en-IN')}`},traveller_no,by,resend:body.resend,origin});
  if(r.status===200) await audit(env,cid,'quotation',Number(lead.Id),'sent',{quote_no,package:q.dest,price:q.price,to:lead.Phone,via:r.body.via},by);
  return {status:r.status,body:{...r.body,...(r.status===200?{quote_no}:{})}};
}
