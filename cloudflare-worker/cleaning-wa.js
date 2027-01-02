// 🧹 Cleaning — what customers and staff get on WhatsApp, and the private pages those messages open.
//
// Every message is sent the same way (clnSend): the approved template when there is one (it is delivered
// at any time), else a normal message while the customer's 24-hour window is open, else nothing is sent
// and the caller gets the text back so staff can send it from their own WhatsApp. Templates are created
// in the account's WhatsApp Business Account the first time they are needed (wa-invoice-template.js).
//
// The pages (/cleaning/c/<kind>/<token>) need no login: the token is the key. Opening one changes
// nothing — link previews open links too — only its buttons (POST) do.
import {WA_INVOICE_TEMPLATE, WA_RECEIPT_TEMPLATE, WA_WINDOW_MS, waInvoiceMessage, waInvoiceText, waInvoiceTemplateState, waInvoiceTemplateNote} from './wa-invoice-template.js';

const LINK='https://leadvyne-api-proxy.leadvyne.workers.dev/cleaning/c/v/4f9c2d7a1b3e4f9c2d7a1b3e4f9c2d7a';
const T=(name,what,body,example)=>({name, what, category:'UTILITY', language:'en', table:'wa_'+name.replace('leadvyne_','')+'_tpl', body, example});
export const CLN_TPL={
  visit:T('leadvyne_cleaning_visit','visit','Hello {{1}}, the cleaning at {{2}} on {{3}} is complete. Please confirm the work, or report a problem, here: {{4}}\n\nThank you. You can also reply to this message.',['Asha','Marina Tower 1204','12 Jan',LINK]),
  extra:T('leadvyne_cleaning_extra','extra work','Hello {{1}}, extra work was requested at {{2}}: {{3}}. The price is {{4}}. Please approve or decline it here: {{5}}\n\nIt is billed only if you approve it.',['Asha','Marina Tower 1204','Sofa cleaning','AED 150',LINK]),
  reminder:T('leadvyne_cleaning_reminder','payment reminder','Hello {{1}}, this is a reminder about invoice {{2}}. The balance is {{3}}, due on {{4}}. You can view and pay it here: {{5}}\n\nIf you have already paid, please ignore this message.',['Asha','CLN-0012','AED 400','10 Jan',LINK]),
  summary:T('leadvyne_cleaning_summary','daily summary','Hello {{1}}, here is today’s cleaning summary. Visits done: {{2}}. Missed or not started: {{3}}. Waiting for approval: {{4}}. Done but not billed: {{5}}. Cash collected: {{6}}.\n\nOpen your dashboard for the details.',['Sam','14','1','3','AED 1,250','AED 300']),
  invoice:{...WA_INVOICE_TEMPLATE, what:'invoice'},
  receipt:{...WA_RECEIPT_TEMPLATE, what:'receipt'},
  // Meta writes the text of an authentication template itself ("123456 is your verification code").
  code:{name:'leadvyne_cleaning_code', what:'sign-in code', category:'AUTHENTICATION', language:'en', table:'wa_cleaning_code_tpl', body:'{{1}} is your verification code.', example:['123456'],
    components:[{type:'BODY', add_security_recommendation:true},{type:'FOOTER', code_expiration_minutes:10},{type:'BUTTONS', buttons:[{type:'OTP', otp_type:'COPY_CODE', text:'Copy code'}]}]},
};
const param=v=>String(v??'').replace(/[\r\n\t]+/g,' ').replace(/ {4,}/g,'   ').trim().slice(0,500)||'-';
const CC={INR:['91',10],AED:['971',9],SAR:['966',9],QAR:['974',8],OMR:['968',8],KWD:['965',8],BHD:['973',8],PKR:['92',10],BDT:['880',10],LKR:['94',9],NPR:['977',10],GBP:['44',10],USD:['1',10]};
export const clnCountryCode=cur=>(CC[String(cur||'').toUpperCase()]||CC.INR)[0];
// Digits with the country code. Typed with + or 00 it is used as it is; a local number gets the account's code.
export function clnPhone(raw, cc='91'){
  const t=String(raw||'').trim(); let d=t.replace(/\D/g,''); if(!d) return '';
  if(t.startsWith('+')) return d.length>=8&&d.length<=15?d:'';
  if(d.startsWith('00')) d=d.slice(2);
  else{ d=d.replace(/^0+/,''); const max=(Object.values(CC).find(x=>x[0]===cc)||['',10])[1]; if(d.length<=max) d=cc+d; }
  return d.length>=8&&d.length<=15?d:'';
}

/* → {ok, via:'template'|'text'|'manual', text, phone, note}. Never throws.
   wa: metaCreds(env,c,cid), waChat(env,c,cid,phone) → {lead_id,last_in}, recordChat, logTemplate, fetchFn (tests). */
export async function clnSend(env, wa, {c, kind, phone, params}){
  const tpl=CLN_TPL[kind], cid=Number(c.Id), p=params.map(param), text=waInvoiceText(p,tpl), f=wa.fetchFn||((...a)=>fetch(...a));
  const manual=note=>({ok:false, via:'manual', text, phone, note});
  try{
    if(!phone) return manual('No WhatsApp number.');
    const creds=await wa.metaCreds(env,c,cid).catch(()=>null);
    if(!creds?.wa_phone_id||!creds?.wa_token) return manual('WhatsApp Business API is not connected.');
    const st=await waInvoiceTemplateState(env,cid,creds,{create:true,fetchFn:f,tpl});
    const post=async msg=>{
      const r=await f(`https://graph.facebook.com/v18.0/${creds.wa_phone_id}/messages`,{method:'POST',headers:{Authorization:`Bearer ${creds.wa_token}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to:phone,...msg})});
      const d=await r.json().catch(()=>({})); return r.ok?'':(d?.error?.error_user_msg||d?.error?.message||'HTTP '+r.status);
    };
    const chat=kind==='code'?null:await wa.waChat(env,c,cid,phone).catch(()=>null);
    const done=async via=>{
      if(chat?.lead_id&&kind!=='summary') await wa.recordChat(env,cid,chat.lead_id,text,via==='template'?tpl.name:'').catch(()=>{});
      if(via==='template') await wa.logTemplate(env,cid,{template:tpl.name,phone,leadId:chat?.lead_id||null}).catch(()=>{});
      return {ok:true, via, text, phone, note:''};
    };
    let why='';
    if(st.status==='APPROVED'){
      const msg=waInvoiceMessage(p,tpl);
      if(kind==='code') msg.template.components.push({type:'button',sub_type:'url',index:'0',parameters:[{type:'text',text:p[0]}]});
      why=await post(msg); if(!why) return done('template');
    }
    if(chat?.last_in&&Date.now()-Date.parse(chat.last_in)<WA_WINDOW_MS){ why=await post({type:'text',text:{body:text,preview_url:false}}); if(!why) return done('text'); }
    return manual(why?`WhatsApp did not accept it: ${why}`:waInvoiceTemplateNote(st,tpl.what));
  }catch(e){ return manual(String(e?.message||e).slice(0,200)); }
}

/* ── Customer pages ── */
const esc=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export function clnPage(brand, title, body, status=200){
  const colour=/^#[0-9a-f]{6}$/i.test(brand.color||'')?brand.color:'#0E7490', logo=/^https:\/\//.test(brand.logo||'')?`<img src="${esc(brand.logo)}" alt="">`:'';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} — ${esc(brand.name)}</title><style>
*{box-sizing:border-box}body{margin:0;background:#EEF4F6;color:#12303A;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:620px;margin:0 auto;min-height:100vh;background:#fff;padding:22px 18px 40px}
.b{display:flex;gap:12px;align-items:center;padding-bottom:14px;border-bottom:3px solid ${colour};font-weight:700}.b img{height:42px;max-width:140px;object-fit:contain}h1{font-size:22px;line-height:1.25;margin:20px 0 6px}p{margin:8px 0}.m{color:#56707A;font-size:14px}
.ph{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;margin:14px 0}.ph img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;display:block}ul{padding-left:20px}
button,.btn{display:block;width:100%;text-align:center;border:0;border-radius:10px;padding:14px;font:600 16px inherit;font-family:inherit;background:${colour};color:#fff;text-decoration:none;margin-top:12px;cursor:pointer}.s{background:#fff;color:#12303A;border:1px solid #B9CBD1}
textarea{width:100%;min-height:90px;border:1px solid #B9CBD1;border-radius:10px;padding:12px;font:inherit;margin-top:6px}details{margin-top:14px}summary{cursor:pointer;padding:10px 0;font-weight:600}
table{width:100%;border-collapse:collapse;margin:14px 0;font-size:15px}td,th{padding:9px 6px;border-bottom:1px solid #DCE7EA;text-align:left;vertical-align:top}.n{text-align:right;white-space:nowrap}.t td{font-weight:700;border:0}.ok{background:#E3F6EC;border-radius:10px;padding:12px 14px}.w{background:#FEF1DC;border-radius:10px;padding:12px 14px}
@media print{body{background:#fff}button,.btn{display:none}}</style></head><body><main><div class="b">${logo}<span>${esc(brand.name)}</span></div>${body}</main></body></html>`,
    {status, headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:; script-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}});
}
const photoGrid=l=>l.length?`<div class="ph">${l.map(u=>`<a href="${esc(u)}"><img src="${esc(u)}" alt="Photo of the work" loading="lazy"></a>`).join('')}</div>`:'';
export function clnVisitBody(v){
  const state=v.confirm_state==='confirmed'?'<p class="ok">You confirmed this visit. Thank you.</p>':v.confirm_state==='problem'?`<p class="w">You reported: “${esc(v.problem)}”. ${v.problem_fixed_at?'This has been dealt with.':'We will contact you about it.'}</p>`:'';
  const form=v.confirm_state?'':`<form method="post"><input type="hidden" name="do" value="confirm"><button>Confirm the work</button></form>
    <details><summary>Report a problem</summary><form method="post"><input type="hidden" name="do" value="problem"><label for="t">What was wrong?</label><textarea id="t" name="text" required maxlength="1000"></textarea><button class="s">Send report</button></form></details>`;
  return `<h1>Your cleaning visit</h1><p>${esc(v.site)}<br><span class="m">${esc(v.when)}${v.staff?` · ${esc(v.staff)}`:''}</span></p>${v.report?`<p>${esc(v.report)}</p>`:''}${v.checklist.length?`<ul>${v.checklist.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}${photoGrid(v.photos)}${state}${form}`;
}
export function clnExtraBody(x){
  const st={approved:'<p class="ok">You approved this work. It will be on your next invoice once it is done.</p>',declined:'<p class="w">You declined this work. It will not be done or billed.</p>',cancelled:'<p class="w">This request was withdrawn.</p>'}[x.status];
  return `<h1>Extra work at ${esc(x.site)}</h1><table><tr><td>${esc(x.description)}${x.qty!==1?` × ${esc(x.qty)}`:''}</td><td class="n">${esc(x.total)}</td></tr></table>${x.tax?`<p class="m">${esc(x.tax)}</p>`:''}${st||(x.status==='sent'?`<form method="post"><input type="hidden" name="do" value="approve"><button>Approve</button></form><form method="post"><input type="hidden" name="do" value="decline"><button class="s">Decline</button></form>`:'<p class="m">This request is still being prepared.</p>')}`;
}
export function clnInvoiceBody(i){
  if(i.status!=='issued') return `<h1>Invoice ${esc(i.number)}</h1><p class="w">This invoice was cancelled. There is nothing to pay on it.</p>`;
  return `<h1>Invoice ${esc(i.number)}</h1><p>${esc(i.customer)}${i.address?`<br><span class="m">${esc(i.address)}</span>`:''}${i.tax_no?`<br><span class="m">Tax no. ${esc(i.tax_no)}</span>`:''}</p><p class="m">Date ${esc(i.date)} · Due ${esc(i.due)} · For ${esc(i.period)}</p>
    <table>${i.lines.map(l=>`<tr><td>${esc(l.label)}${l.sub?`<br><span class="m">${esc(l.sub)}</span>`:''}</td><td class="n">${esc(l.amount)}</td></tr>`).join('')}${i.tax?`<tr><td>Subtotal</td><td class="n">${esc(i.subtotal)}</td></tr><tr><td>${esc(i.tax_label)}</td><td class="n">${esc(i.tax)}</td></tr>`:''}<tr class="t"><td>Total</td><td class="n">${esc(i.total)}</td></tr>${i.paid?`<tr><td>Paid</td><td class="n">${esc(i.paid)}</td></tr>`:''}<tr class="t"><td>Balance</td><td class="n">${esc(i.balance)}</td></tr></table>
    ${i.open?`${i.pay_link?`<a class="btn" href="${esc(i.pay_link)}">Pay ${esc(i.balance)}</a>`:''}${i.upi?`<a class="btn ${i.pay_link?'s':''}" href="${esc(i.upi)}">Pay with a UPI app</a>`:''}${i.pay_note?`<p>${esc(i.pay_note)}</p>`:''}`:'<p class="ok">Paid in full. Thank you.</p>'}<button class="s" onclick="print()">Print or save as PDF</button>${i.business?`<p class="m">${esc(i.business)}</p>`:''}`;
}
export const clnReceiptBody=r=>`<h1>Receipt ${esc(r.no)}</h1>${r.reversed?'<p class="w">This receipt was cancelled.</p>':''}<table><tr><td>Received from</td><td class="n">${esc(r.customer)}</td></tr><tr><td>Date</td><td class="n">${esc(r.date)}</td></tr><tr><td>How</td><td class="n">${esc(r.method)}</td></tr>${r.staff?`<tr><td>Collected by</td><td class="n">${esc(r.staff)}</td></tr>`:''}<tr class="t"><td>Amount</td><td class="n">${esc(r.amount)}</td></tr></table><p class="m">If the amount is not what you paid, please tell us.</p><button class="s" onclick="print()">Print or save as PDF</button>`;
