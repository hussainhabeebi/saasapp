/* ── 💼 Trip Accounts → 🖨️ Invoice on WhatsApp ────────────────────────────────────────────────────────
   The invoice goes to the customer as a private link (worker /inv/<token>, the live invoice page with a
   "Print / Save as PDF" button), sent straight from the account's WhatsApp Business number:
   • the approved "invoice link" template (TF_INVOICE_TEMPLATE) whenever it is approved — a template is
     delivered both inside the customer's 24-hour window and after it has closed;
   • while Meta is still reviewing it (or rejected it), a plain text with the link — only inside the
     24-hour window, when WhatsApp allows free-form messages;
   • otherwise (no Business API, or the window closed before the template was approved) the caller gets
     the link and the text back, so the agent can send it from their own WhatsApp in one tap.
   The template is the account's single invoice template (wa-invoice-template.js), shared with every other
   invoice the account sends on WhatsApp; it is created automatically the first time an invoice is issued
   or sent. ── */
import {pcShareToken,pcIsPreviewBot} from './product-catalog.js';
import {WA_INVOICE_TEMPLATE,WA_WINDOW_MS,waInvoiceParams,waInvoiceText,waInvoiceMessage,waInvoiceTemplateState,waInvoiceTemplateNote} from './wa-invoice-template.js';

export const TF_INVOICE_TEMPLATE=WA_INVOICE_TEMPLATE;
export const TF_WINDOW_MS=WA_WINDOW_MS;
export const tfInvoiceTemplateParams=waInvoiceParams;
export const tfInvoiceTemplateText=waInvoiceText;
export const tfInvoiceTemplateState=waInvoiceTemplateState;
export const tfInvoiceTemplateNote=waInvoiceTemplateNote;
const GRAPH='https://graph.facebook.com/v18.0';
export const tfMoneyText=(cur,n)=>`${cur?cur+' ':''}${(Number(n)||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
// The free-form message (inside the 24-hour window, or sent by hand from the agent's own WhatsApp).
export function tfInvoiceMessage({t,s,cur,link,agency=''}){
  const first=String(t?.name||'').trim().split(/\s+/)[0]||'';
  return [`Dear ${first||'customer'},`,'',
    `Here is your invoice *${t.invoice_no}*${t.package?` for ${t.package}`:''}.`,
    `Total: ${tfMoneyText(cur,s.sales)}`,
    ...(s.received>0.004?[`Received: ${tfMoneyText(cur,s.received)}`]:[]),
    `Balance due: ${tfMoneyText(cur,s.balance)}`,'',
    `View or download it here: ${link}`,
    ...(agency?['',`Thank you — ${agency}`]:[])].join('\n');
}
// WhatsApp number (digits) from a trip phone: local numbers get the account's country code.
export function tfWaPhone(raw,cc='974'){
  let d=String(raw||'').replace(/\D/g,''); if(d.startsWith('00')) d=d.slice(2);
  if(d.length<=8&&cc) d=String(cc).replace(/\D/g,'')+d;
  return d.length>=8?d:'';
}
export const tfAccountCc=c=>{ try{ return String(JSON.parse(c?.umrah_ops_config||'{}').wa?.country_code||'974'); }catch(e){ return '974'; } };

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS tf_invoice_links (token TEXT PRIMARY KEY, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, view_count INTEGER NOT NULL DEFAULT 0, last_viewed_at TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '', sent_via TEXT NOT NULL DEFAULT '', sent_by TEXT NOT NULL DEFAULT '')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_tf_invoice_links_trip ON tf_invoice_links(client_id, trip_id)`
];
const _ready=new WeakSet();
export async function tfInvoiceEnsureSchema(env){
  if(_ready.has(env.DB)) return;
  await env.DB.batch(SCHEMA.map(s=>env.DB.prepare(s)));
  _ready.add(env.DB);
}
// The trip's private invoice link token (one per trip, kept so a resent link stays the same).
export async function tfInvoiceToken(env,cid,tripId,by=''){
  await tfInvoiceEnsureSchema(env);
  const sel=()=>env.DB.prepare(`SELECT token FROM tf_invoice_links WHERE client_id=? AND trip_id=?`).bind(cid,Number(tripId)).first();
  let r=await sel(); if(r?.token) return r.token;
  await env.DB.prepare(`INSERT OR IGNORE INTO tf_invoice_links (token, client_id, trip_id, created_by, created_at) VALUES (?,?,?,?,?)`).bind(pcShareToken(),cid,Number(tripId),String(by||''),new Date().toISOString()).run();
  r=await sel(); return r.token;
}

/* Sends the invoice link to the customer. → {ok, via:'template'|'text'|'manual', link, text, phone, template, note, window}
   deps: metaCreds(env,c,cid) → {wa_phone_id, wa_token, waba_id}; chat(env,c,cid,phone) → {lead_id, last_in}
   (the customer's latest message, ISO; optional); record(env,cid,lead_id,content,tplName) (optional);
   logTemplate(env,cid,{template,phone,leadId}) (optional); fetchFn for tests. */
export async function tfInvoiceWaSend(env,{c,cid,t,s,cur,link,agency,by,force_window_closed=false},deps={}){
  const fetchFn=deps.fetchFn||fetch;
  const phone=tfWaPhone(t.phone,tfAccountCc(c));
  const text=tfInvoiceMessage({t,s,cur,link,agency});
  const manual=(note,extra={})=>({ok:false,via:'manual',link,text,phone,note,...extra});
  if(!phone) return manual('This trip has no customer mobile number.',{code:'NO_PHONE'});
  const creds=deps.metaCreds?await deps.metaCreds(env,c,cid).catch(()=>null):null;
  if(!creds?.wa_phone_id||!creds?.wa_token) return manual('The WhatsApp Business API is not connected — send it from your WhatsApp.',{code:'NO_WABA'});
  const tpl=await tfInvoiceTemplateState(env,cid,creds,{create:true,fetchFn});
  const chat=deps.chat?await deps.chat(env,c,cid,phone).catch(()=>null):null;
  const lastIn=chat?.last_in?new Date(chat.last_in).getTime():0;
  const inWindow=!force_window_closed&&lastIn>0&&Date.now()-lastIn<TF_WINDOW_MS;
  const window=inWindow?'open':lastIn?'closed':'unknown';
  const post=async msg=>{
    const r=await fetchFn(`${GRAPH}/${creds.wa_phone_id}/messages`,{method:'POST',headers:{Authorization:`Bearer ${creds.wa_token}`,'Content-Type':'application/json'},
      body:JSON.stringify({messaging_product:'whatsapp',to:phone,...msg})}).catch(e=>({ok:false,status:0,json:async()=>({error:{message:e?.message||'network error'}})}));
    const d=await r.json().catch(()=>({}));
    return r.ok?{ok:true,id:d?.messages?.[0]?.id||''}:{ok:false,error:d?.error?.error_user_msg||d?.error?.message||'HTTP '+r.status};
  };
  const done=async(via,content,id)=>{
    if(deps.record&&chat?.lead_id) await deps.record(env,cid,chat.lead_id,content,via==='template'?tpl.name:'').catch(()=>{});
    if(via==='template'&&deps.logTemplate) await deps.logTemplate(env,cid,{template:tpl.name,phone,leadId:chat?.lead_id||null}).catch(()=>{});
    await tfInvoiceEnsureSchema(env);
    await env.DB.prepare(`UPDATE tf_invoice_links SET sent_at=?, sent_via=?, sent_by=? WHERE client_id=? AND trip_id=?`).bind(new Date().toISOString(),via,String(by||''),cid,Number(t.trip_id)).run().catch(()=>{});
    return {ok:true,via,link,text:content,phone,template:tpl,window,id};
  };
  let tplError='';
  // 1. The approved template: valid inside the 24-hour window and after it.
  if(tpl.status==='APPROVED'){
    const params=tfInvoiceTemplateParams({name:t.name,invoice_no:t.invoice_no,amount:tfMoneyText(cur,s.sales),link});
    const r=await post(waInvoiceMessage(params));
    if(r.ok) return done('template',tfInvoiceTemplateText(params),r.id);
    tplError=r.error;
  }
  // 2. Inside the 24-hour window: a normal message with the link.
  if(inWindow){
    const r=await post({type:'text',text:{body:text.slice(0,4096),preview_url:true}});
    if(r.ok) return done('text',text,r.id);
    return manual(`WhatsApp did not accept the message: ${r.error}`,{code:'SEND_FAILED',template:tpl,window});
  }
  // 3. Window closed (or the customer never wrote) and no usable template: the agent sends it by hand.
  const why=tplError?`WhatsApp refused the invoice template: ${tplError}`:tfInvoiceTemplateNote(tpl);
  return manual(`${window==='closed'?"The customer's 24-hour WhatsApp window has closed":"The customer hasn't messaged this number in the last 24 hours"}, so only an approved template can be sent. ${why}`.trim(),{code:'TEMPLATE_NOT_READY',template:tpl,window});
}

/* GET /inv/<token> — the customer's invoice page (public; the token is the key). Live: it always shows
   the trip's current sales, money received and balance. Opens by link-preview crawlers aren't counted. */
const esc=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const fdate=d=>{ const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(d||'')); return m?`${m[3]}/${m[2]}/${m[1]}`:''; };
const cap=s=>String(s||'').replace(/_/g,' ').replace(/^./,ch=>ch.toUpperCase());
export function tfInvoicePageHtml({t,lines,s,cur,agency='',lh=null,vatName='VAT'}){
  const num=n=>(Number(n)||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const color=/^#[0-9a-f]{3,8}$/i.test(String(lh?.color||''))?lh.color:'#0369A1';
  const logo=/^(data:image\/|https:\/\/)/.test(String(lh?.logo||''))?lh.logo:'';
  const head=lh?`<div class="hd" style="border-color:${color}">${logo?`<img src="${esc(logo)}" alt="">`:''}<div><div class="nm">${esc(lh.name||agency)}</div><div class="sub">${esc([lh.address,lh.phone,lh.email,lh.reg].filter(Boolean).join(' · '))}</div></div></div>`
    :`<div class="hd" style="border-color:${color}"><div class="nm">${esc(agency)}</div></div>`;
  const sale=lines.filter(l=>l.kind==='sale'&&l.status==='active');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Invoice ${esc(t.invoice_no)}${agency?' — '+esc(agency):''}</title>
<style>body{font:14px/1.5 Arial,Helvetica,sans-serif;margin:0;background:#F1F5F9;color:#111}.pg{max-width:760px;margin:16px auto;background:#fff;padding:24px;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,.08)}
.hd{display:flex;gap:14px;align-items:center;border-bottom:3px solid;padding-bottom:10px;margin-bottom:16px}.hd img{max-height:60px;max-width:160px}.nm{font-size:18px;font-weight:700}.sub{font-size:12px;color:#555}
h1{font-size:18px;margin:0 0 8px}table{border-collapse:collapse;width:100%;margin:10px 0}th,td{border:1px solid #ddd;padding:7px 9px;text-align:left;vertical-align:top}th{background:#F8FAFC}.n{text-align:right;white-space:nowrap}.tot td{font-weight:700}
.due{font-size:16px;font-weight:700;color:${s.balance>0.004?'#B91C1C':'#15803D'}}.btn{display:inline-block;margin-top:14px;padding:10px 18px;border:0;border-radius:8px;background:${color};color:#fff;font-size:14px;cursor:pointer}
.ft{font-size:12px;color:#555;margin-top:22px}@media(max-width:600px){.pg{margin:0;border-radius:0;padding:16px}}@media print{body{background:#fff}.pg{box-shadow:none;margin:0;max-width:none}.btn{display:none}}</style></head>
<body><div class="pg">${head}<h1>Invoice ${esc(t.invoice_no)}</h1>
<p><b>${esc(t.name)}</b>${t.phone?' · '+esc(t.phone):''}<br>Date: ${esc(fdate(t.invoice_date))}${t.package?` · Trip: ${esc(t.package)}`:''}${t.depart_date?` · travels ${esc(fdate(t.depart_date))}${t.return_date?' → '+esc(fdate(t.return_date)):''}`:''} · ${Number(t.pax)||1} pax</p>
<table><tr><th>Description</th><th class="n">Amount (${esc(cur)})</th></tr>${sale.map(l=>`<tr><td>${esc(cap(l.product))}${l.description?' — '+esc(l.description):''}${Number(l.list_amount)>Number(l.amount)?` <small>(discount ${num(l.list_amount-l.amount)})</small>`:''}</td><td class="n">${num(l.amount)}</td></tr>`).join('')}
<tr class="tot"><td>Total${s.vat?` (incl. ${esc(vatName)} ${num(s.vat)})`:''}</td><td class="n">${num(s.sales)}</td></tr><tr><td>Received</td><td class="n">${num(s.received)}</td></tr><tr class="tot"><td>Balance due</td><td class="n">${num(s.balance)}</td></tr></table>
<div class="due">${s.balance>0.004?`Balance due: ${esc(cur)} ${num(s.balance)}`:'Paid in full — thank you'}</div>
<button class="btn" onclick="print()">🖨️ Print / Save as PDF</button>${lh?.footer?`<div class="ft">${esc(lh.footer)}</div>`:''}</div></body></html>`;
}
export async function tfInvoiceLinkLookup(env,token,ua=''){
  if(!/^[A-Za-z0-9]{16,40}$/.test(String(token||''))) return null;
  await tfInvoiceEnsureSchema(env);
  const row=await env.DB.prepare(`SELECT * FROM tf_invoice_links WHERE token=?`).bind(token).first();
  if(!row) return null;
  if(!pcIsPreviewBot(ua)) await env.DB.prepare(`UPDATE tf_invoice_links SET view_count=view_count+1, last_viewed_at=? WHERE token=?`).bind(new Date().toISOString(),token).run().catch(()=>{});
  return row;
}
