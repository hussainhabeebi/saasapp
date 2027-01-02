/* ── ✉️ Email with the enquiry's documents (Scallops → Enquiry details → ✉️ Email) ──
   The composer gathers what is already on the enquiry — files attached to it, the package PDF,
   the quotation PDF, catalogue documents sent before — and the user reviews them before sending.
   Each attachment is read from the CRM's own storage here on the server (R2, the Package
   Catalogue, the package's brochure link, or the quotation PDF built fresh), checked (type and
   size), then either
     • sent from the CRM by the client's own email account (the Resend integration), or
     • returned as an .eml draft ("X-Unsent: 1") that Outlook / Apple Mail open as a new message
       with the files already attached, to send from the user's own mailbox.
   Routes (worker.js): POST /lead-docs/email {mode:'check'|'send'|'eml', …}.
   Everything the worker owns comes in as `deps`, so this file is tested on its own
   (lead-email.test.js). ── */
import {leadDocsB64, leadDocsEmailHtml, leadDocsQuote, leadDocsQuotePdfOpts, leadDocsFileName} from './lead-docs.js';

export const LEAD_EMAIL_FILE_MAX=10*1024*1024;    // one attachment
export const LEAD_EMAIL_TOTAL_MAX=25*1024*1024;   // all attachments of one email (well under Resend's 40 MB encoded)
export const LEAD_EMAIL_MAX_ITEMS=10;
export const LEAD_EMAIL_MODES=['check','send','eml'];
const EMAIL_RE=/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i;
const str=(v,max=200)=>String(v??'').replace(/[\r\n\t]+/g,' ').replace(/\s+/g,' ').trim().slice(0,max);

// The four types a customer's email may carry, told apart by their first bytes (not the name).
export const LEAD_EMAIL_TYPES={
  pdf:{mime:'application/pdf', label:'PDF'},
  jpg:{mime:'image/jpeg', label:'JPG'},
  png:{mime:'image/png', label:'PNG'},
  docx:{mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label:'DOCX'},
};
export function leadEmailSniff(bytes, name=''){
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes||[]);
  const at=(...xs)=>xs.every((x,i)=>b[i]===x);
  if(at(0x25,0x50,0x44,0x46,0x2D)) return 'pdf';
  if(at(0xFF,0xD8,0xFF)) return 'jpg';
  if(at(0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A)) return 'png';
  // A .docx is a zip; an .xlsx / .pptx / plain zip renamed .docx still carries "word/" inside.
  if(at(0x50,0x4B,0x03,0x04)&&/\.docx$/i.test(String(name))&&leadEmailZipHas(b,'word/')) return 'docx';
  return '';
}
function leadEmailZipHas(b, prefix){
  const p=new TextEncoder().encode(prefix), n=Math.min(b.length, 4*1024*1024);
  outer: for(let i=0;i<n-p.length;i++){ for(let j=0;j<p.length;j++) if(b[i+j]!==p[j]) continue outer; return true; }
  return false;
}
// "Agatti Package.final" + pdf → "Agatti-Package.final.pdf": safe for every mail client, right extension.
export function leadEmailFileName(name, type){
  const ext=type==='jpg'?'jpg':type;
  const base=str(name,90).replace(/\.(pdf|jpe?g|png|docx?)$/i,'').replace(/[^\w.\- ()]+/g,'').trim().replace(/\s+/g,'-')||'document';
  return `${base}.${ext}`;
}
// Enquiry files live under scdocs/<client>/e/ — only this client's keys are ever read.
export function leadEmailKeyValid(key, cid){
  return new RegExp(`^scdocs/${Number(cid)}/e/[0-9a-f]{32}\\.(pdf|jpg|png|docx)$`).test(String(key||''));
}

// The request → what to do, or {error}.
export function leadEmailParse(body){
  const b=body&&typeof body==='object'?body:{};
  const mode=LEAD_EMAIL_MODES.includes(b.mode)?b.mode:'check';
  const leadId=Number(b.lead_id)||0;
  if(!leadId) return {error:'lead_id required'};
  const raw=Array.isArray(b.items)?b.items:[];
  if(raw.length>LEAD_EMAIL_MAX_ITEMS) return {error:`Attach at most ${LEAD_EMAIL_MAX_ITEMS} documents to one email.`};
  const items=raw.map(x=>{
    const t=String(x?.t||'');
    if(t==='file') return {t, key:str(x.key,120), name:str(x.name,120)};
    if(t==='res') return {t, id:str(x.id,40)};
    if(t==='pkg') return {t, id:str(x.id,60)};
    if(t==='quote') return {t, pkgId:str(x.pkgId,60), quote:leadDocsQuote(x.quote||{})};
    return null;
  }).filter(Boolean);
  const list=v=>[...new Set(String(v||'').split(/[,;\s]+/).map(s=>s.trim()).filter(Boolean))];
  const to=list(b.to), cc=list(b.cc);
  if(mode!=='check'){
    if(mode==='send'&&!to.length) return {error:"Enter the customer's email address."};
    const bad=[...to,...cc].find(e=>!EMAIL_RE.test(e));
    if(bad) return {error:`"${str(bad,80)}" is not a valid email address.`};
    if(to.length+cc.length>10) return {error:'At most 10 recipients.'};
    if(!str(b.subject)) return {error:'Write a subject.'};
  }
  return {mode, leadId, enqId:str(b.enq_id,40), items, to, cc, subject:str(b.subject,200), message:String(b.message||'').replace(/\r/g,'').trim().slice(0,8000)};
}

/* Reads every attachment. → [{i, name, type, size, ok, error, bytes?}] — bytes only when ok.
   deps: getFile(key) → {bytes, name}|null, loadResources() → [{id, name, url}], fetchPdf(url) → Uint8Array|null,
         loadPackage(id) → {name, pdf_url, …}|null, buildQuotePdf(pkg, opts) → Uint8Array */
export async function leadEmailCollect(cid, items, deps){
  const out=[];
  let lib=null;
  for(const [i,it] of items.entries()){
    const r={i, kind:it.t, name:'', type:'', size:0, ok:false, error:''};
    try{
      let bytes=null, name='';
      if(it.t==='file'){
        name=it.name||'Document';
        if(!leadEmailKeyValid(it.key,cid)){ r.error='This file is not stored on this account.'; }
        else{ const f=await deps.getFile(it.key); if(!f) r.error='This file was deleted from storage.'; else{ bytes=f.bytes; name=it.name||f.name||name; } }
      }else if(it.t==='res'){
        lib=lib||await deps.loadResources();
        const d=(lib||[]).find(x=>String(x?.id)===it.id);
        name=str(d?.name,90)||'Catalogue document';
        if(!d) r.error='This document was removed from the Package Catalogue.';
        else{ bytes=await deps.fetchPdf(String(d.url||'')); if(!bytes?.length) r.error='The file could not be downloaded.'; }
      }else if(it.t==='pkg'){
        const p=await deps.loadPackage(it.id);
        name=p?leadDocsFileName('brochure',p):'Package PDF';
        if(!p) r.error='This package was deleted.';
        else if(!String(p.pdf_url||'').trim()) r.error='This package has no PDF.';
        else{ bytes=await deps.fetchPdf(String(p.pdf_url)); if(!bytes?.length) r.error='The package PDF could not be downloaded.'; }
      }else if(it.t==='quote'){
        if(!(Number(it.quote.amount)>0)){ r.error='The quotation has no amount yet.'; name='Quotation.pdf'; }
        else{
          const p=(it.pkgId&&await deps.loadPackage(it.pkgId))||{name:it.quote.islands?`Lakshadweep — ${it.quote.islands}`:'Lakshadweep Package', nights:it.quote.nights, destination:'Lakshadweep'};
          name=leadDocsFileName('quotation',p,it.quote);
          bytes=await deps.buildQuotePdf(p, leadDocsQuotePdfOpts(it.quote,p));
          if(!bytes?.length) r.error='The quotation PDF could not be created.';
        }
      }
      if(bytes?.length&&!r.error){
        const u=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
        const type=leadEmailSniff(u, name);
        r.size=u.length;
        if(!type) r.error='Only PDF, JPG, PNG and DOCX files can be attached.';
        else if(u.length>LEAD_EMAIL_FILE_MAX) r.error=`Larger than ${LEAD_EMAIL_FILE_MAX/1024/1024} MB.`;
        else{ r.type=type; r.ok=true; r.bytes=u; }
      }
      r.name=r.type?leadEmailFileName(name,r.type):str(name,120);
    }catch(e){ r.error=r.error||'Could not read this document.'; r.name=r.name||'Document'; }
    out.push(r);
  }
  return out;
}

const b64Text=s=>leadDocsB64(new TextEncoder().encode(String(s)));
const wrap76=s=>s.replace(/.{1,76}/g,'$&\r\n');
// RFC 2047 for headers with non-ASCII (a customer's name, ₹ in a subject).
const hdr=s=>/^[\x20-\x7e]*$/.test(s)?s:`=?UTF-8?B?${b64Text(s)}?=`;
/* An .eml draft: Outlook (Windows / Mac) and Apple Mail open a file carrying "X-Unsent: 1" as a new,
   editable message — recipients, subject, body and the attachments already in place — sent from
   whichever mailbox the user has signed in there. */
export function leadEmailBuildEml({to=[], cc=[], subject='', text='', html='', files=[], now=new Date()}){
  const rnd=()=>Array.from(crypto.getRandomValues(new Uint8Array(12)),x=>x.toString(16).padStart(2,'0')).join('');
  const mix='mix_'+rnd(), alt='alt_'+rnd();
  const L=[];
  L.push('X-Unsent: 1','MIME-Version: 1.0',`Date: ${now.toUTCString()}`);
  if(to.length) L.push(`To: ${to.join(', ')}`);
  if(cc.length) L.push(`Cc: ${cc.join(', ')}`);
  L.push(`Subject: ${hdr(subject)}`, `Content-Type: multipart/mixed; boundary="${mix}"`, '', `--${mix}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`, '',
    `--${alt}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64Text(text)).trimEnd(),
    `--${alt}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64Text(html)).trimEnd(),
    `--${alt}--`);
  for(const f of files){
    const fn=String(f.name).replace(/["\\]/g,'');
    L.push(`--${mix}`, `Content-Type: ${LEAD_EMAIL_TYPES[f.type]?.mime||'application/octet-stream'}; name="${fn}"`,
      'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${fn}"`, '', wrap76(leadDocsB64(f.bytes)).trimEnd());
  }
  L.push(`--${mix}--`, '');
  return L.join('\r\n');
}

/* The route. → {status, body} (JSON), or for mode 'eml' {status:200, eml, filename}.
   deps: loadLead(id) → lead|null, checkAccess(lead) → ''|refusal, sendEmail({to, cc, subject, html, text, attachments}) → {ok, error},
         plus leadEmailCollect's. */
export async function leadEmailRun(c, cid, req, deps){
  const lead=await deps.loadLead(req.leadId);
  if(!lead) return {status:404, body:{error:'Lead not found'}};
  const refusal=await deps.checkAccess(lead);
  if(refusal) return {status:403, body:{error:refusal}};
  const got=await leadEmailCollect(cid, req.items, deps);
  const total=got.filter(x=>x.ok).reduce((n,x)=>n+x.size,0);
  const items=got.map(({bytes,...x})=>x);
  const limits={file:LEAD_EMAIL_FILE_MAX, total:LEAD_EMAIL_TOTAL_MAX, items:LEAD_EMAIL_MAX_ITEMS};
  if(req.mode==='check') return {status:200, body:{ok:true, items, total, limits}};
  // Sending: every attachment the user reviewed must still be there — nothing silently left out.
  const bad=got.find(x=>!x.ok);
  if(bad) return {status:409, body:{error:`"${bad.name}" — ${bad.error} Remove it and try again.`, items, total, limits}};
  if(total>LEAD_EMAIL_TOTAL_MAX) return {status:413, body:{error:`The attachments add up to ${(total/1024/1024).toFixed(1)} MB — one email can carry ${LEAD_EMAIL_TOTAL_MAX/1024/1024} MB. Remove some.`, items, total, limits}};
  const agency=str(c?.quote_header_title||c?.client_name,120);
  const text=req.message||`Dear ${str(lead.Name,80)||'Sir / Madam'},\n\nPlease find the documents attached.\n\nRegards,\n${agency||'Our team'}`;
  const html=leadDocsEmailHtml({text, agency, accent:c?.quote_accent_color||'#0B2E6B'});
  const files=got.map(x=>({name:x.name, type:x.type, bytes:x.bytes}));
  const sent={files:files.map(f=>f.name), total};
  if(req.mode==='eml'){
    const eml=leadEmailBuildEml({to:req.to, cc:req.cc, subject:req.subject, text, html, files});
    const filename=(str(req.subject,60).replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-')||'Email')+'.eml';
    return {status:200, eml, filename, sent};
  }
  const r=await deps.sendEmail({to:req.to, cc:req.cc, subject:req.subject, html, text,
    attachments:files.map(f=>({filename:f.name, content:leadDocsB64(f.bytes)}))}).catch(e=>({ok:false, error:e.message}));
  if(!r?.ok) return {status:502, body:{error:'Email not sent: '+(r?.error||'the email service refused it.'), items, total, limits}};
  return {status:200, body:{ok:true, to:req.to, cc:req.cc, items, ...sent}};
}
