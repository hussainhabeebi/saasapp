/* ── 🧾 The one WhatsApp invoice template, shared by every invoice the account sends ───────────────────
   Trip Accounts invoices (travel-invoice-wa.js) and Dashboard → Quotation / Invoice invoices (worker
   /quote/send) all go through this single approved template, leadvyne_invoice_link — never one template
   per invoice or per screen. The invoice itself is a link ({{4}}), so the same template fits any invoice.
   A template is delivered both inside the customer's 24-hour window and after it has closed.
   It is created in the account's WhatsApp Business Account automatically the first time any invoice is
   issued or sent; its Meta review status is kept in wa_invoice_tpl (one row per account) and re-read at
   most every 10 minutes until approved. ── */

// Meta rules: an example for every {{n}}, the body can't start or end with a variable, few variables for
// its length. UTILITY: a transactional message about something the customer bought.
export const WA_INVOICE_TEMPLATE={
  name:'leadvyne_invoice_link', category:'UTILITY', language:'en',
  body:'Hello {{1}}, your invoice {{2}} for {{3}} is ready. You can view and download it here: {{4}}\n\nThank you for your business. Please reply to this message if you have any questions.',
  example:['Ahmed','INV-00012','QAR 4,500.00','https://leadvyne-api-proxy.leadvyne.workers.dev/inv/Xk29fLq8vN3mR7tYw4pQ2a'],
};
// 🏔️ KMC: the payment receipt after the 24-hour window (kmc-trips.js → /kmc/receipt/send).
export const WA_RECEIPT_TEMPLATE={
  name:'leadvyne_payment_receipt', category:'UTILITY', language:'en', table:'wa_receipt_tpl', what:'receipt',
  body:'Hello {{1}}, we have received your payment. Receipt {{2}} for {{3}}; remaining balance {{4}}. View and download it here: {{5}}\n\nThank you. Please reply to this message if you have any questions.',
  example:['Ahmed','KMC-R-00012','INR 10,000','INR 25,000','https://leadvyne-api-proxy.leadvyne.workers.dev/inv/Xk29fLq8vN3mR7tYw4pQ2a'],
};
// 🏔️ KMC: a quotation from the Inbox after the 24-hour window (kmc-docs.js).
export const WA_QUOTE_TEMPLATE={
  name:'leadvyne_quotation_link', category:'UTILITY', language:'en', table:'wa_quote_tpl', what:'quotation',
  body:'Hello {{1}}, the quotation you asked for is ready: {{2}}, total {{3}}. View and download it here: {{4}}\n\nPlease reply to this message if you have any questions.',
  example:['Ahmed','Everest Base Camp','INR 85,000','https://leadvyne-api-proxy.leadvyne.workers.dev/inv/Xk29fLq8vN3mR7tYw4pQ2a'],
};
// 🏔️ KMC: an itinerary PDF after the 24-hour window (kmc-docs.js).
export const WA_ITINERARY_TEMPLATE={
  name:'leadvyne_itinerary_link', category:'UTILITY', language:'en', table:'wa_itinerary_tpl', what:'itinerary',
  body:'Hello {{1}}, the itinerary you asked for is ready: {{2}}. View and download it here: {{3}}\n\nPlease reply to this message if you have any questions.',
  example:['Ahmed','Kashmir by Train, 10 nights','https://leadvyne-api-proxy.leadvyne.workers.dev/inv/Xk29fLq8vN3mR7tYw4pQ2a'],
};
export const waItineraryParams=({name='',trip='',link=''}={})=>[param(String(name).trim().split(/\s+/)[0],60,'there'),param(trip,100,'your trip'),param(link,500,'')];
export const waQuoteParams=({name='',trip='',amount='',link=''}={})=>[param(String(name).trim().split(/\s+/)[0],60,'there'),param(trip,100,'your trip'),param(amount,60,'as quoted'),param(link,500,'')];
export const waReceiptParams=({name='',receipt_no='',amount='',balance='',link=''}={})=>[param(String(name).trim().split(/\s+/)[0],60,'there'),param(receipt_no,40,'receipt'),param(amount,60,'your booking'),param(balance,60,'0'),param(link,500,'')];
export const WA_WINDOW_MS=24*3600*1000;
const RECHECK_MS=10*60*1000;
const GRAPH='https://graph.facebook.com/v18.0';

// Template parameter text: no line breaks or tabs, no runs of 4+ spaces, never empty.
const param=(v,max,fallback)=>String(v??'').replace(/[\r\n\t]+/g,' ').replace(/ {4,}/g,'   ').trim().slice(0,max)||fallback;
export function waInvoiceParams({name='',invoice_no='',amount='',link=''}={}){
  return [param(String(name).trim().split(/\s+/)[0],60,'there'),param(invoice_no,40,'invoice'),param(amount,60,'your purchase'),param(link,500,'')];
}
// The template's text with its values filled in — what the chat shows for the sent message.
export const waInvoiceText=(params,T=WA_INVOICE_TEMPLATE)=>T.body.replace(/\{\{(\d)\}\}/g,(m,n)=>params[Number(n)-1]??m);
// The Graph message body for the template.
export const waInvoiceMessage=(params,T=WA_INVOICE_TEMPLATE)=>({type:'template',template:{name:T.name,language:{code:T.language},
  components:[{type:'body',parameters:params.map(text=>({type:'text',text}))}]}});

const _ready=new WeakMap();
async function ensure(env,table){
  if(!_ready.has(env.DB)) _ready.set(env.DB,new Set());
  if(_ready.get(env.DB).has(table)) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${table} (client_id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'NONE', reason TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL DEFAULT '')`).run();
  _ready.get(env.DB).add(table);
}

/* The template's state in the account's WABA → {name, language, body, status: APPROVED|PENDING|REJECTED|
   PAUSED|DISABLED|NONE|NO_WABA|ERROR, reason}. create: add it when it isn't there. Never throws. */
export async function waInvoiceTemplateState(env,cid,creds,{create=false,force=false,fetchFn=fetch,tpl:T=WA_INVOICE_TEMPLATE}={}){
  const table=T.table||'wa_invoice_tpl', base={name:T.name,language:T.language,body:T.body};
  try{
    await ensure(env,table);
    const row=await env.DB.prepare(`SELECT * FROM ${table} WHERE client_id=?`).bind(Number(cid)).first();
    const out=r=>({...base,status:r?.status||'NONE',reason:r?.reason||''});
    if(row?.status==='APPROVED'&&!force) return out(row);
    if(row?.status&&!['ERROR','NONE'].includes(row.status)&&!force&&Date.now()-new Date(row.checked_at||0).getTime()<RECHECK_MS) return out(row);
    if(!creds?.waba_id||!creds?.wa_token) return {...base,status:'NO_WABA',reason:'Connect the WhatsApp Business API in Settings → Channels.'};
    const save=async(status,reason='')=>{
      reason=String(reason||'').slice(0,300);
      await env.DB.prepare(`INSERT INTO ${table} (client_id, status, reason, checked_at) VALUES (?,?,?,?)
        ON CONFLICT(client_id) DO UPDATE SET status=excluded.status, reason=excluded.reason, checked_at=excluded.checked_at`)
        .bind(Number(cid),status,reason,new Date().toISOString()).run().catch(()=>{});
      return {...base,status,reason};
    };
    const auth={Authorization:`Bearer ${creds.wa_token}`};
    const g=await fetchFn(`${GRAPH}/${creds.waba_id}/message_templates?name=${encodeURIComponent(T.name)}&fields=name,status,language,rejected_reason&limit=20`,{headers:auth}).catch(()=>null);
    const gd=g?await g.json().catch(()=>({})):{};
    const list=Array.isArray(gd?.data)?gd.data:[];
    const found=list.find(x=>x.name===T.name&&x.language===T.language)||list.find(x=>x.name===T.name);
    if(found) return save(String(found.status||'PENDING').toUpperCase(),found.rejected_reason&&found.rejected_reason!=='NONE'?found.rejected_reason:'');
    if(!create) return row?out(row):{...base,status:'NONE',reason:''};
    const r=await fetchFn(`${GRAPH}/${creds.waba_id}/message_templates`,{method:'POST',headers:{...auth,'Content-Type':'application/json'},
      body:JSON.stringify({name:T.name,category:T.category,language:T.language,allow_category_change:true,
        components:T.components||[{type:'BODY',text:T.body,example:{body_text:[T.example]}}]})}).catch(()=>null);
    const d=r?await r.json().catch(()=>({})):{};
    if(!r?.ok){
      const msg=d?.error?.error_user_msg||d?.error?.message||'HTTP '+(r?.status||'?');
      if(/already exists|duplicate/i.test(msg)) return save('PENDING');
      return save('ERROR',msg);
    }
    return save(String(d?.status||'PENDING').toUpperCase());
  }catch(e){ return {...base,status:'ERROR',reason:String(e?.message||e).slice(0,300)}; }
}
export function waInvoiceTemplateNote(t,what='invoice'){
  if(t.status==='APPROVED') return '';
  if(t.status==='NO_WABA') return t.reason;
  if(['PENDING','IN_APPEAL','NONE'].includes(t.status)) return `The ${what} template "${t.name}" is waiting for Meta's approval (usually minutes, up to 24 hours).`;
  if(t.status==='REJECTED') return `Meta rejected the ${what} template "${t.name}"${t.reason?` (${t.reason})`:''}.`;
  return `The ${what} template "${t.name}" can't be used right now (${t.status}${t.reason?`: ${t.reason}`:''}).`;
}
