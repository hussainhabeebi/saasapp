/* ═══════════════════════════════════════════════════════════════════════════
   B2B LEADS CHAT STYLE — WhatsApp lead qualification for travel trade partners
   Flights → ⚙️ Travel Settings → 🧭 Chat Style → "B2B Leads". Optional and off by default.
   Built for B2B travel lead campaigns (travel agencies, freelance consultants, tour operators):

     1. Welcome        the agency's welcome / partnership intro (editable)
     2. Full name      typed
     3. Phone          "Can we contact you on +91 …?" ✅ Yes / 📞 Another number; a typed number is
                       checked (7–15 digits) and can be corrected
     4. City           typed
     5. Questions      the agency's qualification questions, one per message, each answered with a
                       tap (buttons for short options, a WhatsApp list otherwise); typing the option,
                       its number or its first words also works
     6. Thank you      the completion message; every answer goes on the lead (one column each), a
                       follow-up priority is set from the options' priority tags, and the chat is
                       handed to the sales team (Stage human_handover) — the bot then stays silent.

   Everything the customer reads — welcome, the contact questions, every question and option, the
   reminder, the thank-you and the handover text — is edited in the CRM (lt_b2b); blank fields use
   the defaults below.

   Copied from the other styles (nothing in them is changed):
   • Airindia — tap-first options, a typed question answered in one or two lines from the bot prompt
     and knowledge base and then the current step again, "talk to an agent" → handover message,
     silent once the chat is with the team.
   • Mountaineers — one short question per message, the details read from what the customer types,
     a summary for the team at the end, restart only when the customer clearly asks.

   Pure (no I/O). Storage, the AI call and WhatsApp sends live in worker.js.
   ═══════════════════════════════════════════════════════════════════════════ */

export const B2B_STYLE='b2b_leads';
export const B2B_PREFIX='B2B:';
export const B2B_STATE_TTL_MS=24*60*60*1000;
export const B2B_MAX_QUESTIONS=10;
export const B2B_MAX_OPTIONS=10;
export const B2B_TEXT_MAX=1000;
export const B2B_Q_MAX=300;
export const B2B_OPTION_MAX=72;
export const B2B_PRIORITIES=['high','medium','nurture'];
export const B2B_PRIORITY_LABEL={high:'High',medium:'Medium',nurture:'Nurture'};
// Two unclear replies in a row on a tap question: the options are shown again with the reminder;
// a third goes to the team instead of looping.
export const B2B_MAX_RETRIES=3;

const clip=(v,n)=>String(v??'').replace(/\r/g,'').replace(/[ \t]+/g,' ').trim().slice(0,n);
const line=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const norm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();

export const B2B_DEFAULTS=Object.freeze({
  welcome:"Hello! Welcome to {agency}'s B2B Travel Partnership Program. We help travel businesses with travel solutions and destination support. Please answer a few quick questions so our team can understand your business requirements.",
  name_q:'May we know your full name?',
  phone_q:'Can we contact you on this WhatsApp number {phone}?',
  phone_yes:'✅ Yes, use this',
  phone_other:'📞 Another number',
  phone_ask:'Please share your contact number (with country code).',
  phone_invalid:"That doesn't look like a valid phone number 🙏 Please send it again with the country code, e.g. +91 98765 43210.",
  city_q:'Which city are you based in?',
  fallback:'Please choose one of the options above 👆',
  done:'Thank you for sharing your business details with {agency}. Your information has been submitted successfully. Our B2B team will review your requirements and contact you shortly.',
  handover:'Sure 👍 Our B2B team will contact you shortly 📞',
  questions:[
    {q:'What type of travel leads are you looking for?',options:[{text:'International Travel Leads'},{text:'Domestic & International Travel Leads'}]},
    {q:'How many years of experience do you have in the travel business?',options:[{text:'Less than 1 year'},{text:'1–3 years'},{text:'Above 3 years'}]},
    {q:'How many travel leads do you need per month?',options:[{text:'50 leads'},{text:'100 leads'}]},
    {q:'What type of travel business do you represent?',options:[{text:'Travel Agency'},{text:'Freelance Travel Consultant'},{text:'Tour Operator'}]},
    {q:'Which international destinations does your business currently offer?',options:[{text:'Asia'},{text:'Middle East'},{text:'Europe'},{text:'Domestic'},{text:'All International Destinations'}]},
    {q:'What type of B2B support are you looking for from {agency}?',options:[{text:'Holiday Package Support'},{text:'International Hotel & Flight Rates'},{text:'Visa Assistance'},{text:'Customized Tour Packages'},{text:'Complete B2B Travel Solutions'}]},
    {q:'When are you planning to start working with us?',options:[{text:'Immediately',priority:'high'},{text:'Within 15 Days',priority:'high'},{text:'Within 1 Month',priority:'medium'},{text:'Just Exploring',priority:'nurture'}]},
  ],
});
const TEXT_KEYS=['welcome','name_q','phone_q','phone_yes','phone_other','phone_ask','phone_invalid','city_q','fallback','done','handover'];
const SHORT_KEYS={phone_yes:20,phone_other:20};

export const b2bIsStyle=(c={})=>String(c?.lt_chat_style||'').trim().toLowerCase()===B2B_STYLE;
export function b2bAgencyName(c){ return line(c?.lt_flyindo_agency_name,60)||line(c?.client_name,60)||'our team'; }

// ── Settings (lt_b2b) ────────────────────────────────────────────────────────
// Saved settings (object or JSON text) → the full config, defaults filling every blank. Questions
// keep only those with a question and at least two options; none usable → the default seven.
export function b2bNormalizeConfig(raw){
  let s=raw;
  if(typeof s==='string'){ try{ s=JSON.parse(s||'{}'); }catch(e){ s={}; } }
  if(!s||typeof s!=='object'||Array.isArray(s)) s={};
  const out={};
  for(const k of TEXT_KEYS){
    const v=SHORT_KEYS[k]?line(s[k],SHORT_KEYS[k]):clip(s[k],B2B_TEXT_MAX);
    out[k]=v||B2B_DEFAULTS[k];
  }
  const qs=(Array.isArray(s.questions)?s.questions:[]).map(b2bNormalizeQuestion).filter(Boolean).slice(0,B2B_MAX_QUESTIONS);
  out.questions=qs.length?qs:B2B_DEFAULTS.questions.map(q=>({q:q.q,options:q.options.map(o=>({text:o.text,priority:o.priority||''}))}));
  out.ai=s.ai!==false;
  out.sheet_url=b2bSheetUrl(s.sheet_url);
  return out;
}
export function b2bNormalizeQuestion(q){
  const text=clip(q?.q,B2B_Q_MAX);
  const seen=new Set();
  const options=(Array.isArray(q?.options)?q.options:[]).map(o=>typeof o==='string'?{text:o}:o)
    .map(o=>({text:line(o?.text,B2B_OPTION_MAX),priority:B2B_PRIORITIES.includes(String(o?.priority||'').toLowerCase())?String(o.priority).toLowerCase():''}))
    .filter(o=>o.text&&!seen.has(o.text.toLowerCase())&&seen.add(o.text.toLowerCase()))
    .slice(0,B2B_MAX_OPTIONS);
  return text&&options.length>=2?{q:text,options}:null;
}
// What the CRM saves: only what differs from the defaults, so later fixes to the defaults still
// reach the agency. {} = all defaults.
export function b2bConfigForSave(raw){
  const n=b2bNormalizeConfig(raw),out={};
  for(const k of TEXT_KEYS) if(n[k]!==B2B_DEFAULTS[k]) out[k]=n[k];
  const def=b2bNormalizeConfig({}).questions;
  if(JSON.stringify(n.questions)!==JSON.stringify(def)) out.questions=n.questions;
  if(n.ai===false) out.ai=false;
  if(n.sheet_url) out.sheet_url=n.sheet_url;
  return out;
}
const fill=(t,{agency='',phone=''}={})=>String(t||'').replace(/\{agency\}/gi,agency||'our team').replace(/\{phone\}/gi,phone||'');

// ── State ────────────────────────────────────────────────────────────────────
// Steps: name → phone (confirm the WhatsApp number) → phone_type (another number) → city → q0 … qN.
export function b2bStart(now=new Date()){
  return {v:1,step:'name',name:'',phone:'',city:'',answers:[],retries:0,startedAt:new Date(now).toISOString()};
}
export const b2bQuestionIndex=step=>/^q\d+$/.test(String(step||''))?Number(String(step).slice(1)):-1;

// ── Phone numbers ────────────────────────────────────────────────────────────
// A typed number → "+<digits>" (7–15 digits, E.164 length). '' when it isn't a phone number.
export function b2bCleanPhone(v){
  const raw=String(v||'').trim();
  if(!raw||/[a-z]{3,}/i.test(raw.replace(/\b(?:ph|tel|mob|mobile|whatsapp|no|number|call)\b/gi,''))) return '';
  const m=raw.match(/\+?[\d][\d\s().-]{5,22}\d/);
  if(!m) return '';
  const digits=m[0].replace(/\D/g,'');
  if(digits.length<7||digits.length>15) return '';
  return `+${digits}`;
}
export function b2bShowPhone(p){ const d=String(p||'').replace(/\D/g,''); return d?`+${d}`:''; }

// ── Reading a reply ──────────────────────────────────────────────────────────
// Words the customer types to reach a person, or to start again (only when clearly asked).
export function b2bWantsHuman(text){
  const t=String(text||'').trim();
  return /^(?:👤\s*)?(?:can\s+i\s+|i\s+want\s+to\s+|i'?d\s+like\s+to\s+|please\s+)?(?:talk|speak|chat)\s+(?:to|with)\s+(?:an?\s+|the\s+|your\s+)?(?:agent|human|person|someone|team|executive|staff|consultant|sales(?:\s+team)?)\s*[.!]*$/i.test(t)
    || /^(?:please\s+)?call\s+me(?:\s+back)?\s*[.!]*$/i.test(t) || /^(?:👤\s*)?(?:agent|human)\s*[.!]*$/i.test(t);
}
export function b2bIsRestart(text){
  return /^(?:restart|start\s*(?:over|again)|reset|new\s+enquiry|begin\s+again)\s*[.!]*$/i.test(String(text||'').trim());
}
// Looks like a question or a request rather than an answer (for the typed steps: name, city).
export function b2bLooksLikeQuestion(text){
  const t=String(text||'').trim();
  if(!t) return false;
  if(/\?\s*$/.test(t)) return true;
  if(/^(?:what|how|why|when|where|which|who|is|are|do|does|can|could|will|would|price|cost|rate|fees?|charges?|details?|tell\s+me|explain|send)\b/i.test(t)) return true;
  return t.split(/\s+/).length>8;
}
const GREETING=/^(?:hi+|hello+|hey+|hai+|hlo|good\s+(?:morning|afternoon|evening)|namaste|salam|assalamu\s*alaikum)$/i;
const looksLikeName=t=>!GREETING.test(t)&&/\p{L}{2,}/u.test(t)&&!/\d{3,}/.test(t)&&t.length<=60&&t.split(/\s+/).length<=6&&!b2bLooksLikeQuestion(t);
const looksLikeCity=t=>!GREETING.test(t)&&/\p{L}{2,}/u.test(t)&&t.length<=60&&t.split(/\s+/).length<=6&&!b2bLooksLikeQuestion(t);
// "my name is Rahul Nair" → "Rahul Nair"; "I'm from Kochi" → "Kochi".
const stripLead=(t,re)=>String(t||'').replace(re,'').replace(/[.!]+$/,'').trim();
const NAME_LEAD=/^(?:(?:hi|hello|hey)[,!\s]+)?(?:my\s+name\s+is|my\s+name|name\s*[:-]|i\s*(?:'|a)?m|this\s+is|it'?s)\s+/i;
const CITY_LEAD=/^(?:(?:i\s*(?:'|a)?m|we\s+are|i\s+am)\s+)?(?:(?:based|located)\s+)?(?:from|in|at)\s+|^(?:city\s*[:-]\s*)/i;
const titleCase=t=>t.replace(/\p{L}[\p{L}'’-]*/gu,w=>w===w.toLowerCase()?w[0].toUpperCase()+w.slice(1):w);

// The option a reply points at: the tap's value, the option's text (or the shortened title WhatsApp
// shows), its number ("2"), or a reply that names one option and no other. -1 when unclear.
export function b2bMatchOption(options, input, qi=-1){
  const raw=String(input||'').trim();
  if(!raw) return -1;
  const tap=raw.toUpperCase().startsWith(B2B_PREFIX)?raw.slice(B2B_PREFIX.length).split(':'):null;
  if(tap&&tap[0]==='A'){
    const [ ,q,o]=tap.map(Number);
    if((qi<0||q===qi)&&Number.isInteger(o)&&o>=0&&o<options.length) return o;
    return -1;
  }
  const r=norm(raw);
  if(!r) return -1;
  const list=options.map(o=>norm(o.text));
  let i=list.indexOf(r);
  if(i>=0) return i;
  // A shortened title ("Domestic & International…" → "domestic international") or a list number.
  const short=options.map(o=>norm(b2bOptionTitle(o.text)));
  i=short.indexOf(r);
  if(i>=0) return i;
  if(/^\d{1,2}$/.test(r)){ const n=Number(r)-1; if(n>=0&&n<options.length&&!list.some(x=>x===r)) return n; }
  const starts=list.map((x,k)=>x.startsWith(r)&&r.length>=3?k:-1).filter(k=>k>=0);
  if(starts.length===1) return starts[0];
  // The reply contains exactly one option's full text (the longest wins: "Domestic & International"
  // contains "International").
  const inside=list.map((x,k)=>x&&(` ${r} `).includes(` ${x} `)?k:-1).filter(k=>k>=0);
  if(inside.length){
    inside.sort((a,b)=>list[b].length-list[a].length);
    if(inside.length===1||list[inside[0]].length>list[inside[1]].length&&list[inside[0]].includes(list[inside[1]])) return inside[0];
  }
  return -1;
}
// A WhatsApp button title holds 20 characters and a list row 24: long options are shortened there
// and sent in full as the row's description.
export function b2bOptionTitle(text, cap=24){
  const t=line(text,200);
  if(t.length<=cap) return t;
  const s=t.slice(0,cap-1),sp=s.lastIndexOf(' ');
  return (sp>cap*0.4?s.slice(0,sp):s).trimEnd()+'…';
}

// ── Prompts (what the bot sends for a step) ──────────────────────────────────
// {text, rows?, list?, button?} — rows are taps ({title,value,description?}); list forces a
// WhatsApp list (an option longer than a button title, or more than three options).
export function b2bPrompt(st, cfg, {agency='', waPhone='', note=''}={}){
  const c=cfg||b2bNormalizeConfig({});
  const pre=note?`${note}\n\n`:'';
  const ctx={agency,phone:b2bShowPhone(waPhone)};
  switch(st.step){
    case 'name': return {text:pre+fill(c.name_q,ctx)};
    case 'phone':
      if(!ctx.phone) return {text:pre+fill(c.phone_ask,ctx)};
      return {text:pre+fill(c.phone_q,ctx),rows:[{title:c.phone_yes,value:`${B2B_PREFIX}PHONE:yes`},{title:c.phone_other,value:`${B2B_PREFIX}PHONE:other`}]};
    case 'phone_type': return {text:pre+fill(c.phone_ask,ctx)};
    case 'city': return {text:pre+fill(c.city_q,ctx)};
  }
  const qi=b2bQuestionIndex(st.step);
  const q=c.questions[qi];
  if(!q) return {text:pre+fill(c.done,ctx),done:true};
  const n=c.questions.length;
  const list=q.options.length>3||q.options.some(o=>o.text.length>20);
  // Up to three options go as buttons where WhatsApp lists aren't available, and a button shows only
  // 20 characters: options that would be shortened are also written out in full, numbered.
  const spelled=list&&q.options.length<=3?`\n\n${q.options.map((o,i)=>`${i+1}. ${o.text}`).join('\n')}`:'';
  const body=`${pre}*${qi+1}/${n}.* ${fill(q.q,ctx)}${spelled}`;
  const rows=q.options.map((o,oi)=>{
    const title=b2bOptionTitle(o.text,list?24:20);
    return {title,value:`${B2B_PREFIX}A:${qi}:${oi}`,...(title!==o.text?{description:o.text.slice(0,72)}:{})};
  });
  return {text:body,rows,list,button:'Choose',section:`Question ${qi+1}`};
}

// Applies the customer's message to the current step. {state, note?, ai?} — note: the step is
// asked again with it on top; ai: the message looks like a question for the AI (the step stays).
export function b2bAdvance(st, input, cfg, {waPhone=''}={}){
  const c=cfg||b2bNormalizeConfig({});
  const s={...st,answers:[...(st.answers||[])]};
  const text=String(input||'').trim();
  const next=step=>({state:{...s,step,retries:0}});
  const again=(note,{ai=false}={})=>({state:{...s,retries:(Number(s.retries)||0)+1},note,ai});
  switch(s.step){
    case 'name':{
      const n=stripLead(text,NAME_LEAD);
      if(!looksLikeName(n)) return again(SORRY,{ai:b2bLooksLikeQuestion(text)});
      s.name=titleCase(line(n,60));
      return next(b2bShowPhone(waPhone)?'phone':'phone_type');
    }
    case 'phone':{
      const tap=text.toUpperCase().startsWith(`${B2B_PREFIX}PHONE:`)?text.slice(B2B_PREFIX.length+6).toLowerCase():'';
      const t=norm(text);
      const typed=b2bCleanPhone(text);
      if(typed){ s.phone=typed; return next('city'); }
      if(tap==='yes'||t===norm(c.phone_yes)||/^(?:yes|yeah|yep|ok|okay|sure|same|this one|this number|use this|correct|haan|ha|athe|aanu)\b/.test(t)){
        s.phone=b2bShowPhone(waPhone); return next('city');
      }
      if(tap==='other'||t===norm(c.phone_other)||/^(?:no|nope|another|other|different|alternate)\b/.test(t)) return next('phone_type');
      return again(fill(c.fallback),{ai:b2bLooksLikeQuestion(text)});
    }
    case 'phone_type':{
      const p=b2bCleanPhone(text);
      if(p){ s.phone=p; return next('city'); }
      if(b2bLooksLikeQuestion(text)&&!/\d{4}/.test(text)) return again(c.phone_invalid,{ai:true});
      return again(c.phone_invalid);
    }
    case 'city':{
      const city=stripLead(text,CITY_LEAD);
      if(!looksLikeCity(city)) return again(SORRY,{ai:b2bLooksLikeQuestion(text)});
      s.city=titleCase(line(city,60));
      return next('q0');
    }
  }
  const qi=b2bQuestionIndex(s.step);
  const q=c.questions[qi];
  if(!q) return {state:s};
  const oi=b2bMatchOption(q.options,text,qi);
  if(oi<0) return again(c.fallback,{ai:!text.toUpperCase().startsWith(B2B_PREFIX)});
  s.answers[qi]=q.options[oi].text;
  s.answers.length=Math.max(s.answers.length,qi+1);
  return next(qi+1<c.questions.length?`q${qi+1}`:'done');
}
export const B2B_SORRY='Sorry, I didn\'t catch that 🙂';
const SORRY=B2B_SORRY;
export const b2bDone=st=>st?.step==='done';

// ── What is saved ────────────────────────────────────────────────────────────
// Follow-up priority from the options' tags: the highest tag among the chosen options ('' = none).
export function b2bPriority(st, cfg){
  const c=cfg||b2bNormalizeConfig({});
  let best='';
  (st.answers||[]).forEach((a,qi)=>{
    const o=c.questions[qi]?.options.find(x=>x.text===a);
    const p=o?.priority||'';
    if(p&&(!best||B2B_PRIORITIES.indexOf(p)<B2B_PRIORITIES.indexOf(best))) best=p;
  });
  return best;
}
// Lead columns: one per answer (B2BQ1 … B2BQn), plus name, phone, city, priority and when it started.
export function b2bLeadFields(st, cfg){
  const c=cfg||b2bNormalizeConfig({});
  const out={};
  if(st.name) out.Name=st.name;
  if(st.phone) out.B2BContactPhone=st.phone;
  if(st.city) out.B2BCity=st.city;
  c.questions.forEach((q,qi)=>{ if(st.answers?.[qi]) out[`B2BQ${qi+1}`]=st.answers[qi]; });
  const p=b2bPriority(st,c);
  if(p) out.B2BPriority=B2B_PRIORITY_LABEL[p];
  if(st.startedAt) out.B2BStartedAt=st.startedAt;
  out.B2BStatus='New';
  return out;
}
// The lead's qualification answers (shown on the lead in the CRM): the question's own words → answer.
export function b2bQualAnswers(st, cfg, {agency=''}={}){
  const c=cfg||b2bNormalizeConfig({});
  const out={};
  if(st.name) out.full_name=st.name;
  if(st.phone) out.contact_phone=st.phone;
  if(st.city) out.city=st.city;
  c.questions.forEach((q,qi)=>{ if(st.answers?.[qi]) out[`q${qi+1}`]=`${fill(q.q,{agency})} → ${st.answers[qi]}`; });
  const p=b2bPriority(st,c);
  if(p) out.follow_up_priority=B2B_PRIORITY_LABEL[p];
  return out;
}
// A private note for the sales team: everything in one place.
export function b2bSummaryNote(st, cfg, {agency=''}={}){
  const c=cfg||b2bNormalizeConfig({});
  const p=b2bPriority(st,c);
  const rows=[
    '📋 *B2B lead*',
    st.name?`👤 ${st.name}`:'',
    st.phone?`📞 ${st.phone}`:'',
    st.city?`📍 ${st.city}`:'',
    ...c.questions.map((q,qi)=>st.answers?.[qi]?`${qi+1}. ${fill(q.q,{agency})}\n   → *${st.answers[qi]}*`:''),
    p?`🔥 Follow-up priority: *${B2B_PRIORITY_LABEL[p]}*`:'',
  ];
  return rows.filter(Boolean).join('\n');
}
export function b2bWelcomeText(cfg,{agency=''}={}){ return fill((cfg||b2bNormalizeConfig({})).welcome,{agency}); }
export function b2bDoneText(cfg,{agency=''}={}){ return fill((cfg||b2bNormalizeConfig({})).done,{agency}); }
export function b2bHandoverText(cfg,{agency=''}={}){ return fill((cfg||b2bNormalizeConfig({})).handover,{agency}); }

// ── AI (typed questions on any step) ─────────────────────────────────────────
// Like Airindia: a short answer only from the bot prompt and knowledge base; the step comes again
// right after it. {system,user}; the reply is JSON {"answer": "...", "handover": false}.
export function b2bBuildAiPrompt(st, cfg, {text='', agency='', mainPrompt='', kb='', history=[]}={}){
  const c=cfg||b2bNormalizeConfig({});
  const qi=b2bQuestionIndex(st.step);
  const current=qi>=0?fill(c.questions[qi]?.q,{agency}):{name:fill(c.name_q,{agency}),phone:'their contact number',phone_type:'their contact number',city:fill(c.city_q,{agency})}[st.step]||'';
  const hist=(Array.isArray(history)?history:[]).slice(-6).map(h=>`${h.role==='assistant'||h.role==='bot'?'Bot':'Customer'}: ${line(h.content||h.text,300)}`).join('\n');
  const system=[
    `You are the WhatsApp assistant of ${agency||'a travel company'} for its B2B partnership program (travel agencies, freelance travel consultants and tour operators).`,
    'The customer is answering a short qualification form. They typed something that is not a clean answer to the current question.',
    'Answer what they asked in ONE or TWO short sentences, only from the business information below. Never invent prices, commissions or promises. If the information does not cover it, say our B2B team will explain it on the call.',
    'Do not repeat the current question — it is sent again right after your answer. No greeting, no sign-off.',
    'Reply in the customer\'s language.',
    'Set "handover": true only when the customer clearly asks to talk to a person now.',
    'Return JSON only: {"answer": "...", "handover": false}',
    mainPrompt?`\n── Business instructions ──\n${String(mainPrompt).slice(0,6000)}`:'',
    kb?`\n── Knowledge base ──\n${String(kb).slice(0,8000)}`:'',
  ].filter(Boolean).join('\n');
  const user=[hist?`Recent chat:\n${hist}`:'',`Current question: ${current}`,`Customer: ${line(text,600)}`].filter(Boolean).join('\n\n');
  return {system,user};
}
export function b2bParseAiReply(raw){
  if(!raw) return null;
  let j=raw;
  if(typeof raw==='string'){
    const m=raw.replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'').match(/\{[\s\S]*\}/);
    if(!m) return null;
    try{ j=JSON.parse(m[0]); }catch(e){ return null; }
  }
  if(!j||typeof j!=='object') return null;
  const answer=clip(j.answer,600);
  const handover=j.handover===true;
  return answer||handover?{answer,handover}:null;
}

// ── Google Sheet (lt_b2b.sheet_url) ──────────────────────────────────────────
// One row per customer (found by their WhatsApp number in column C), written after every answer,
// so a customer who stops halfway is still in the sheet. Columns: when they started, full name,
// WhatsApp number, city, one column per question ("1/7 …"), then the contact number they gave,
// the follow-up priority, the status and when the row was last written.
export const B2B_SHEET_KEY_COL=3; // C — WhatsApp Number
export const B2B_SHEET_STATUS={progress:'In progress',done:'Completed',team:'Handed to team'};
// A Google Sheets link (docs.google.com/spreadsheets/d/…), trimmed; '' when it isn't one.
export function b2bSheetUrl(v){
  const s=String(v??'').trim().slice(0,500);
  return /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[a-zA-Z0-9_-]{10,}/.test(s)?s:'';
}
export function b2bSheetHeader(cfg,{agency=''}={}){
  const c=cfg||b2bNormalizeConfig({});
  const n=c.questions.length;
  return ['Date / Time','Full Name','WhatsApp Number','City',
    ...c.questions.map((q,qi)=>`${qi+1}/${n} ${fill(q.q,{agency})}`),
    'Contact Number','Follow-up Priority','Status','Last Updated'];
}
// "22 Dec 2026, 10:15 am" in the agency's time zone ('' for no date).
export function b2bSheetTime(at,tz='Asia/Kolkata'){
  const d=new Date(at||'');
  if(!at||Number.isNaN(d.getTime())) return '';
  const o={day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true};
  try{ return d.toLocaleString('en-GB',{...o,timeZone:tz||'Asia/Kolkata'}); }
  catch(e){ return d.toLocaleString('en-GB',{...o,timeZone:'Asia/Kolkata'}); }
}
// status: a B2B_SHEET_STATUS key. Blank cells for what the customer hasn't answered yet.
export function b2bSheetRow(st,cfg,{waPhone='',status='progress',tz='Asia/Kolkata',now=new Date()}={}){
  const c=cfg||b2bNormalizeConfig({});
  const p=b2bPriority(st||{},c);
  return [b2bSheetTime(st?.startedAt||now,tz),st?.name||'',b2bShowPhone(waPhone),st?.city||'',
    ...c.questions.map((q,qi)=>st?.answers?.[qi]||''),
    st?.phone||'',p?B2B_PRIORITY_LABEL[p]:'',B2B_SHEET_STATUS[status]||B2B_SHEET_STATUS.progress,b2bSheetTime(now,tz)];
}
// The sheet's row (1-based) holding this WhatsApp number, from column C's values (row 1 is the
// header); 0 when there is none yet.
export function b2bSheetFindRow(colValues,waPhone){
  const want=String(waPhone||'').replace(/\D/g,'');
  if(!want) return 0;
  const vals=Array.isArray(colValues)?colValues:[];
  for(let i=1;i<vals.length;i++){
    const v=Array.isArray(vals[i])?vals[i][0]:vals[i];
    if(String(v??'').replace(/\D/g,'')===want) return i+1;
  }
  return 0;
}
