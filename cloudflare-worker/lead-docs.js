/* ── 📤 Send a package's documents to a lead (Scallops → Enquiry details → 📤 Send documents) ──
   Staff pick one of the agency's Packages (Travel Agency → Packages), tick the documents —
   🗺️ Itinerary (the package's itinerary PDF, built like the WhatsApp bot's), 📘 Brochure (the
   package's own PDF brochure), 📝 Quotation (the same branded PDF, tagged QUOTATION, with the
   quoted price, travel dates and travellers) and 📎 other files they attach — and send them
   straight to the customer by Email (the client's own Resend account, the Bulk Marketing
   integration) and / or WhatsApp (into the customer's chat; a direct WhatsApp Cloud API send when
   there is no chat yet). The browser then records what went out on the lead.

   Routes (worker.js): GET /lead-docs/packages, POST /lead-docs/send (multipart form).
   Everything the worker owns (NocoDB, Chatwoot, Meta, Resend, the PDF builder) comes in as `deps`,
   so this file is tested on its own (lead-docs.test.js). ── */

export const LEAD_DOCS_KINDS=['itinerary','brochure','quotation'];
export const LEAD_DOCS_VIA=['email','whatsapp'];
export const LEAD_DOCS_MAX_FILES=5;
export const LEAD_DOCS_FILE_MAX=10*1024*1024;     // one attached file
export const LEAD_DOCS_EMAIL_MAX=30*1024*1024;    // all attachments of one email (Resend: 40 MB with encoding)
const EMAIL_RE=/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i;

const str=(v,max=200)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,max);
const LABEL={itinerary:'Itinerary', brochure:'Brochure', quotation:'Quotation'};
export const leadDocsLabel=k=>LABEL[k]||k;

// The form → what to send, or {error}. Files are kept as the File objects the form holds.
export function leadDocsParse(form){
  const get=k=>form?.get?.(k);
  const leadId=Number(get('lead_id'))||0;
  if(!leadId) return {error:'lead_id required'};
  const docs=[...new Set(String(get('docs')||'').split(',').map(s=>s.trim()).filter(k=>LEAD_DOCS_KINDS.includes(k)))];
  const via=[...new Set(String(get('via')||'').split(',').map(s=>s.trim()).filter(k=>LEAD_DOCS_VIA.includes(k)))];
  const files=(form.getAll?.('files')||[]).filter(f=>f&&typeof f==='object'&&Number(f.size)>0);
  const ids=k=>[...new Set(String(get(k)||'').split(',').map(s=>str(s,40)).filter(Boolean))].slice(0,10);
  const resources=ids('resources'), itins=ids('itins'), pkgBrochures=ids('pkg_brochures');
  const messageOnly=String(get('mode')||'')==='message';
  const message=String(get('message')||'').trim().slice(0,4000);
  if(!via.length) return {error:'Choose Email, WhatsApp or both.'};
  if(messageOnly&&!message) return {error:'Write the message first.'};
  if(!messageOnly&&!docs.length&&!files.length&&!resources.length&&!itins.length&&!pkgBrochures.length) return {error:'Choose at least one document to send.'};
  if(files.length>LEAD_DOCS_MAX_FILES) return {error:`Attach at most ${LEAD_DOCS_MAX_FILES} files.`};
  const big=files.find(f=>f.size>LEAD_DOCS_FILE_MAX);
  if(big) return {error:`"${str(big.name,80)}" is larger than 10 MB.`};
  const packageId=str(get('package_id'),40);
  if(docs.length&&!packageId) return {error:'Choose a package first.'};
  const email=str(get('email'),200);
  if(via.includes('email')&&!EMAIL_RE.test(email)) return {error:'Enter the customer\'s email address.'};
  let quote={}; try{ quote=JSON.parse(String(get('quote')||'{}'))||{}; }catch(e){ quote={}; }
  if(docs.includes('quotation')&&!(Number(quote.amount)>0)) return {error:'Enter the quoted amount for the quotation.'};
  return {leadId, packageId, docs, via, files, resources, itins, pkgBrochures, messageOnly, email, quote:leadDocsQuote(quote),
    subject:str(get('subject'),200), message};
}

// Only the fields the quotation PDF prints, each cut to size: a browser can't slip anything else in.
export function leadDocsQuote(q={}){
  const n=v=>Math.max(0,Math.round(Number(v)||0));
  return {amount:Math.max(0,Number(q.amount)||0), currency:str(q.currency,8)||'INR', ref:str(q.ref,60), validUntil:str(q.validUntil,10),
    travelDate:str(q.travelDate,10), nights:n(q.nights), adults:n(q.adults), children:n(q.children), rooms:n(q.rooms),
    meal:str(q.meal,60), resort:str(q.resort,80), islands:str(q.islands,120), note:String(q.note||'').trim().slice(0,600),
    lines:(Array.isArray(q.lines)?q.lines:[]).slice(0,30).map(x=>({label:str(x?.label,90), amount:Math.round((Number(x?.amount)||0)*100)/100,
      kind:['item','charge','discount','tax','total'].includes(x?.kind)?x.kind:'item'})).filter(x=>x.label)};
}
const fmtDate=d=>{ const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d||'')); if(!m) return ''; return `${Number(m[3])} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m[2])-1]} ${m[1]}`; };
export function leadDocsMoney(amount, currency='INR'){
  const v=Number(amount)||0;
  const s=currency==='INR'?v.toLocaleString('en-IN',{maximumFractionDigits:2}):v.toLocaleString('en-US',{maximumFractionDigits:2});
  return `${currency==='INR'?'Rs.':currency} ${s}`;
}
// The quotation PDF's options for taBuildItineraryPdf: its tag, key facts, price band and foot note.
export function leadDocsQuotePdfOpts(q, pkg){
  const pax=[q.adults?`${q.adults} Adult${q.adults>1?'s':''}`:'', q.children?`${q.children} Child${q.children>1?'ren':''}`:''].filter(Boolean).join(', ');
  const nights=q.nights||Number(pkg?.nights)||0;
  const stay=[q.rooms?`${q.rooms} Room${q.rooms>1?'s':''}`:'', q.meal].filter(Boolean).join(' · ');
  const facts=[['Travel date',fmtDate(q.travelDate)], ['Duration',nights?`${nights}N / ${nights+1}D`:''], ['Travellers',pax], ['Rooms / meals',stay]]
    .filter(f=>f[1]);
  const note=[q.ref?`Quotation ${q.ref}`:'', q.validUntil?`valid until ${fmtDate(q.validUntil)}`:'', q.resort?`Stay: ${q.resort}`:''].filter(Boolean).join(' · ');
  return {tag:'QUOTATION', facts:facts.length?facts:null,
    priceBand:{label:'QUOTED PRICE (TOTAL)', value:leadDocsMoney(q.amount,q.currency), note:[note,q.note].filter(Boolean).join(' — ')},
    priceLines:q.lines?.length?q.lines.map(x=>[x.label, (x.kind==='discount'?'- ':'')+leadDocsMoney(Math.abs(x.amount),q.currency), {bold:x.kind==='total', minus:x.kind==='discount'}]):null,
    footNote:'This quotation is subject to availability at the time of booking. Rates may change until the booking is confirmed and paid.'};
}
export const leadDocsFileName=(kind,pkg,q={})=>{
  const base=str(pkg?.name||'Package',60).replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-')||'Package';
  return kind==='quotation'?`Quotation-${q.ref?str(q.ref,30).replace(/[^\w\-]+/g,''):base}.pdf`:kind==='brochure'?`${base}-Brochure.pdf`:`${base}-Itinerary.pdf`;
};

export function leadDocsB64(bytes){
  const u=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
  let s=''; for(let i=0;i<u.length;i+=0x8000) s+=String.fromCharCode.apply(null, u.subarray(i,i+0x8000));
  return btoa(s);
}
const escHtml=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export function leadDocsDefaultText({name, pkg, kinds, agency}){
  const what=kinds.length?kinds.join(', ').replace(/, ([^,]*)$/,' and $1'):'the documents';
  return `Dear ${name||'Sir / Madam'},\n\nPlease find attached the ${what}${pkg?` for ${pkg}`:''}.\nDo reply to this message or call us if you have any questions.\n\nRegards,\n${agency||'Our team'}`;
}
export function leadDocsEmailHtml({text, links=[], agency='', accent='#0B2E6B'}){
  const body=escHtml(text).replace(/\n/g,'<br>');
  const ls=links.length?`<p style="margin:16px 0 0">${links.map(l=>`${escHtml(l.label)}: <a href="${escHtml(l.url)}">${escHtml(l.url)}</a>`).join('<br>')}</p>`:'';
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;max-width:600px">
<div style="border-top:4px solid ${escHtml(accent)};padding:18px 0 0">${body}${ls}</div>
${agency?`<p style="margin:22px 0 0;font-size:12px;color:#6b7280">${escHtml(agency)}</p>`:''}</div>`;
}

/* The send. Returns the JSON body and status for the route.
   deps: {loadLead(id) → lead|null, checkAccess(lead) → ''|refusal, loadPackage(id) → pkg|null,
          buildPdf(pkg, opts|null) → Uint8Array (opts null = itinerary), fetchPdf(url) → Uint8Array|null,
          loadResources() → [{id, kind:'rates'|'brochure'|'itin', name, url}] (Settings → Resources),
          loadItinerary(id) → itinerary record|null, buildItinPdf(itin) → Uint8Array (Travel Agency → Itineraries),
          sendEmail({to, subject, html, attachments}) → {ok, error},
          sendWhatsApp(lead, {files:[File], text}) → {ok, sent, error, via}} */
export async function leadDocsSend(c, req, deps){
  const lead=await deps.loadLead(req.leadId);
  if(!lead) return {status:404, body:{error:'Lead not found'}};
  const refusal=await deps.checkAccess(lead);
  if(refusal) return {status:403, body:{error:refusal}};
  const pkg=req.packageId?await deps.loadPackage(req.packageId):null;
  if(req.docs.length&&!pkg) return {status:404, body:{error:'Package not found — it may have been deleted.'}};
  const files=[], links=[], skipped=[];
  for(const kind of req.docs){
    try{
      if(kind==='brochure'){
        const url=String(pkg.pdf_url||'').trim();
        if(!url){ skipped.push({doc:kind, reason:'This package has no PDF brochure (Packages → Photos & PDF).'}); continue; }
        const bytes=await deps.fetchPdf(url);
        if(bytes?.length) files.push({kind, name:leadDocsFileName(kind,pkg), type:'application/pdf', bytes});
        else links.push({kind, label:'Brochure', url});
        continue;
      }
      const bytes=await deps.buildPdf(pkg, kind==='quotation'?leadDocsQuotePdfOpts(req.quote,pkg):null);
      files.push({kind, name:leadDocsFileName(kind,pkg,req.quote), type:'application/pdf', bytes});
    }catch(e){ skipped.push({doc:kind, reason:`Could not create the ${leadDocsLabel(kind).toLowerCase()} PDF.`}); }
  }
  if(req.resources.length){
    const lib=await deps.loadResources();
    for(const id of req.resources){
      const r=(lib||[]).find(x=>String(x?.id)===id);
      if(!r||!/^https?:\/\//i.test(String(r.url||''))){ skipped.push({doc:'resource', reason:`A document was removed from the Package Catalogue.`}); continue; }
      const bytes=await deps.fetchPdf(String(r.url)).catch(()=>null);
      const name=str(r.name,80)||'Document';
      if(bytes?.length) files.push({kind:'resource', rkind:r.kind, name:name.replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-')+'.pdf', type:'application/pdf', bytes});
      else links.push({kind:'resource', rkind:r.kind, label:name, url:String(r.url)});
    }
  }
  // Travel Agency → Itineraries: each picked one as its own itinerary PDF.
  for(const id of req.itins||[]){
    const it=await deps.loadItinerary(id).catch(()=>null);
    if(!it){ skipped.push({doc:'itinerary', reason:'An itinerary was removed from Travel Agency → Itineraries.'}); continue; }
    try{ files.push({kind:'itinerary', rkind:'itin', name:leadDocsFileName('itinerary',{name:it.title}), type:'application/pdf', bytes:await deps.buildItinPdf(it)}); }
    catch(e){ skipped.push({doc:'itinerary', reason:`Could not create the PDF for "${str(it.title,60)}".`}); }
  }
  // Travel Agency → Packages: the brochures of the packages picked.
  for(const id of req.pkgBrochures||[]){
    const p=await deps.loadPackage(id).catch(()=>null), url=String(p?.pdf_url||'').trim();
    if(!url){ skipped.push({doc:'brochure', reason:`${p?`"${str(p.name,60)}" has`:'A package has'} no PDF brochure.`}); continue; }
    const bytes=await deps.fetchPdf(url).catch(()=>null);
    if(bytes?.length) files.push({kind:'brochure', rkind:'brochure', name:leadDocsFileName('brochure',p), type:'application/pdf', bytes});
    else links.push({kind:'brochure', rkind:'brochure', label:`${str(p.name,60)} brochure`, url});
  }
  for(const f of req.files) files.push({kind:'other', name:str(f.name,120)||'document', type:String(f.type||'application/octet-stream'), bytes:new Uint8Array(await f.arrayBuffer())});
  if(!req.messageOnly&&!files.length&&!links.length) return {status:400, body:{error:skipped[0]?.reason||'Nothing to send.', skipped}};

  const agency=str(c?.quote_header_title||c?.client_name,120);
  const kinds=[...req.docs.filter(k=>!skipped.some(s=>s.doc===k)).map(leadDocsLabel), ...(req.resources.length||req.files.length||req.itins.length||req.pkgBrochures.length?['documents']:[])].map(s=>s.toLowerCase());
  const text=req.message||leadDocsDefaultText({name:str(lead.Name,80), pkg:pkg?str(pkg.name,120):'', kinds, agency});
  const out={ok:false, docs:files.map(f=>({kind:f.kind, name:f.name, ...(f.rkind?{rkind:f.rkind}:{})})), links, skipped};

  if(req.via.includes('email')){
    const total=files.reduce((n,f)=>n+f.bytes.length,0);
    if(total>LEAD_DOCS_EMAIL_MAX) out.email={ok:false, to:req.email, error:'The files are too large for one email (30 MB).'};
    else{
      const r=await deps.sendEmail({to:req.email, subject:req.subject||(req.messageOnly?`Message from ${agency||'us'}`:null)||`${pkg?str(pkg.name,120)+' — ':''}${kinds.length?kinds.map(k=>k[0].toUpperCase()+k.slice(1)).join(', '):'Documents'}${agency?` | ${agency}`:''}`,
        html:leadDocsEmailHtml({text, links, agency, accent:c?.quote_accent_color||'#0B2E6B'}),
        attachments:files.map(f=>({filename:f.name, content:leadDocsB64(f.bytes)}))}).catch(e=>({ok:false, error:e.message}));
      out.email={ok:!!r?.ok, to:req.email, ...(r?.ok?{}:{error:r?.error||'Email not sent'})};
    }
  }
  if(req.via.includes('whatsapp')){
    const linkText=links.map(l=>`${l.kind==='brochure'?'📘':'📎'} ${l.label}: ${l.url}`).join('\n');
    const waFiles=files.map(f=>new File([f.bytes], f.name, {type:f.type}));
    const r=await deps.sendWhatsApp(lead, {files:waFiles, text:[text,linkText].filter(Boolean).join('\n\n')}).catch(e=>({ok:false, error:e.message}));
    out.whatsapp={ok:!!r?.ok, sent:r?.sent||0, ...(r?.via?{via:r.via}:{}), ...(r?.ok?{}:{error:r?.error||'WhatsApp not sent'})};
  }
  out.ok=!!(out.email?.ok||out.whatsapp?.ok);
  return {status:out.ok?200:502, body:out};
}
