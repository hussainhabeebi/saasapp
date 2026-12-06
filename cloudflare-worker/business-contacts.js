/* ═══════════════════════════════════════════════════════════════════════════
   PEOPLE & CONTACTS (Settings → 📇 People & Contacts). Pure, no I/O; storage and routes live in
   worker.js (D1 business_contacts, /settings/contacts).

   One place for the business's official identity (name, logo, address, phone, email…) and the
   contact person for each department (Sales, Tech, custom ones). It does two jobs for the bot:
     1. bcPromptBlock — a section added AFTER the bot prompt on every customer reply, so the bot
        always has the real details and the rules for sharing them;
     2. bcFindInventedContact — a check on every reply: a phone number or email address the bot
        wrote that appears nowhere in what it was given is invented, and must not reach a customer
        (the reply is regenerated once, then the line is removed).
   ═══════════════════════════════════════════════════════════════════════════ */

export const BC_MAX_DEPARTMENTS=20;
export const BC_DEFAULT_DEPARTMENTS=[
  {name:'Sales',handles:'packages, bookings, prices, new enquiries'},
  {name:'Tech support',handles:'payment links, website or app problems'},
];
const IDENTITY_FIELDS={official_name:120,short_name:60,address:300,map_url:500,hours:120,phone:40,whatsapp:40,email:120,website:300,logo_url:600,logo_wide_url:600,logo_print_url:600,
  tagline:140,licence:80,brand_color:7};
// Company Bio / About: the business's introduction, shown on the CRM home and the bot reads a
// one-line copy. Kept with its line breaks (the other fields are single lines).
export const BC_ABOUT_MAX=1500;
export const BC_COLOR_RE=/^#[0-9a-f]{6}$/i;
const DEPT_FIELDS={name:60,person:80,phone:40,email:120,hours:120,handles:200,teammate:120};
export const BC_EMAIL_RE=/^[^\s@,<>]+@[^\s@,<>]+\.[a-z]{2,}$/i;

const clip=(v,n)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const digits=s=>String(s||'').replace(/\D/g,'');
// The part of a phone number that is the same however it is written (+971 52…, 0097152…, 052…).
export const bcPhoneKey=s=>digits(s).slice(-9);
export function bcValidPhone(s){ const d=digits(s); return d.length>=7&&d.length<=15; }
// "+971 52 931 9100" stays as typed, only tidied (single spaces, no stray characters).
export function bcTidyPhone(s){ return clip(s,40).replace(/[^\d+()\s-]/g,'').replace(/\s+/g,' ').trim(); }
const safeUrl=s=>{ const v=clip(s,600); return !v||/^https:\/\/[^\s"'<>]+$/i.test(v)?v:''; };
const deptId=()=>'d'+Math.random().toString(36).slice(2,9);

export function bcEmpty(){
  return {identity:{...Object.fromEntries(Object.keys(IDENTITY_FIELDS).map(k=>[k,''])),about:''},
    departments:BC_DEFAULT_DEPARTMENTS.map((d,i)=>({id:'d'+(i+1),name:d.name,person:'',phone:'',whatsapp:true,email:'',hours:'',handles:d.handles,public:true,is_default:i===0,teammate:''})),
    guard:true,handover_contact:true};
}

// Cleans what the settings page sent. Returns {data, errors}; errors are messages for the page.
export function bcNormalize(input){
  const src=input&&typeof input==='object'?input:{};
  const errors=[];
  const id=src.identity&&typeof src.identity==='object'?src.identity:{};
  const identity={};
  for(const [k,n] of Object.entries(IDENTITY_FIELDS)) identity[k]=clip(id[k],n);
  identity.about=String(id.about??'').replace(/\r/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,BC_ABOUT_MAX);
  identity.brand_color=identity.brand_color.toLowerCase();
  if(identity.brand_color&&!BC_COLOR_RE.test(identity.brand_color)){ errors.push('Brand colour must be a hex colour like #0369a1.'); identity.brand_color=''; }
  identity.phone=bcTidyPhone(identity.phone);
  identity.whatsapp=bcTidyPhone(identity.whatsapp);
  identity.email=identity.email.toLowerCase();
  for(const k of ['map_url','website','logo_url','logo_wide_url','logo_print_url']) identity[k]=safeUrl(identity[k]);
  if(id.website&&!identity.website) errors.push('Website must start with https://');
  if(id.map_url&&!identity.map_url) errors.push('Map link must start with https://');
  if(identity.phone&&!bcValidPhone(identity.phone)) errors.push('Main phone number looks incomplete.');
  if(identity.whatsapp&&!bcValidPhone(identity.whatsapp)) errors.push('Main WhatsApp number looks incomplete.');
  if(identity.email&&!BC_EMAIL_RE.test(identity.email)) errors.push('Main email address is not valid.');

  const seen=new Set();
  const departments=(Array.isArray(src.departments)?src.departments:[]).slice(0,BC_MAX_DEPARTMENTS).map(d=>{
    const o={};
    for(const [k,n] of Object.entries(DEPT_FIELDS)) o[k]=clip(d?.[k],n);
    o.phone=bcTidyPhone(o.phone);
    o.email=o.email.toLowerCase();
    o.teammate=o.teammate.toLowerCase();
    o.id=/^[a-z0-9]{2,12}$/i.test(String(d?.id||''))&&!seen.has(d.id)?String(d.id):deptId();
    seen.add(o.id);
    o.whatsapp=d?.whatsapp!==false;
    o.public=d?.public!==false;
    o.is_default=d?.is_default===true;
    return o;
  }).filter(d=>d.name||d.person||d.phone||d.email);
  departments.forEach((d,i)=>{
    const label=d.name||`Row ${i+1}`;
    if(!d.name) errors.push(`${label}: department name is required.`);
    if(d.phone&&!bcValidPhone(d.phone)) errors.push(`${label}: phone number looks incomplete.`);
    if(d.email&&!BC_EMAIL_RE.test(d.email)) errors.push(`${label}: email address is not valid.`);
  });
  const names=departments.map(d=>d.name.toLowerCase()).filter(Boolean);
  if(new Set(names).size!==names.length) errors.push('Two departments have the same name.');
  // Exactly one default, and it must be one customers may be given.
  const pub=departments.filter(d=>d.public);
  let def=pub.find(d=>d.is_default)||pub[0]||null;
  departments.forEach(d=>{ d.is_default=d===def; });
  return {data:{identity,departments,guard:src.guard!==false,handover_contact:src.handover_contact!==false},errors};
}

// Stored JSON → data, never throwing (an unreadable row reads as "nothing set yet").
export function bcParse(raw){
  if(!raw) return null;
  try{ const o=typeof raw==='string'?JSON.parse(raw):raw; return o&&typeof o==='object'?bcNormalize(o).data:null; }catch(e){ return null; }
}

export function bcHasContent(data){
  if(!data) return false;
  const id=data.identity||{};
  return ['official_name','address','phone','whatsapp','email','website','hours','about'].some(k=>id[k])
    ||(data.departments||[]).some(d=>d.public&&(d.phone||d.email||d.person));
}

// The section added after the bot prompt. '' when nothing is set, so accounts that never open the
// tab get exactly the prompt they had before.
export function bcPromptBlock(data){
  if(!bcHasContent(data)) return '';
  const id=data.identity||{};
  const lines=['','','## Official business details — use exactly as written'];
  const add=(label,v)=>{ if(v) lines.push(`${label}: ${v}`); };
  add('Official name',id.official_name);
  if(id.short_name&&id.short_name!==id.official_name) add('Short name (casual replies)',id.short_name);
  add('Address',id.address);
  add('Map',id.map_url);
  add('Office hours',id.hours);
  add('Main phone',id.phone);
  if(id.whatsapp&&bcPhoneKey(id.whatsapp)!==bcPhoneKey(id.phone)) add('WhatsApp',id.whatsapp);
  add('Email',id.email);
  add('Website',id.website);
  add('Licence / registration',id.licence);
  add('Tagline',id.tagline);
  if(id.about) add('About the business',bcAboutLine(id.about));
  const depts=(data.departments||[]).filter(d=>d.public&&(d.phone||d.email||d.person));
  if(depts.length){
    lines.push('','## Official contacts by department — share ONLY these');
    for(const d of depts){
      const how=[d.person,d.phone?`${d.phone}${d.whatsapp?' (call / WhatsApp)':' (call)'}`:'',d.email,d.hours?`hours ${d.hours}`:''].filter(Boolean).join(' — ');
      lines.push(`- ${d.name}${d.handles?` (${d.handles})`:''}: ${how}${d.is_default?'  [DEFAULT]':''}`);
    }
  }
  lines.push('','Rules for contact details:',
    '- Give only the ONE contact that fits what the customer asked. Do not list every contact.',
    depts.length?'- If no department clearly fits, give the [DEFAULT] one.':'- When a customer needs to reach the team, give the main phone or email above.',
    '- Never invent, guess, change, shorten or "complete" a name, phone number, email, address or link. Copy them exactly as written above.',
    '- If a detail is not written above, do not make one up: say the team will share it.');
  return lines.join('\n');
}

// The About text on one line, for the bot block (a long bio is cut at a sentence end).
export function bcAboutLine(about,max=600){
  const one=String(about||'').replace(/\s+/g,' ').trim();
  if(one.length<=max) return one;
  const cut=one.slice(0,max), end=Math.max(cut.lastIndexOf('. '),cut.lastIndexOf('! '),cut.lastIndexOf('? '));
  return (end>max*0.5?cut.slice(0,end+1):cut.replace(/\s+\S*$/,'')+'…').trim();
}

// Company Profile → the client record, so every place that already reads those fields shows the
// same name, address, contacts and colour: quotation / invoice / itinerary PDFs
// (quote_footer_address, quote_accent_color), the chat widget (brand_color) and the CRM header and
// travel home (business_name / business_tagline / business_about). Only fields the profile
// actually has are written, so an empty profile never wipes what was set elsewhere.
export function bcClientFields(data){
  const id=data?.identity||{}, out={};
  const contacts=[id.phone, id.whatsapp&&bcPhoneKey(id.whatsapp)!==bcPhoneKey(id.phone)?`WhatsApp ${id.whatsapp}`:'', id.email, id.website?id.website.replace(/^https:\/\//i,'').replace(/\/$/,''):''].filter(Boolean);
  const footer=[id.address, contacts.join(' · ')].filter(Boolean).join('\n');
  if(footer) out.quote_footer_address=footer;
  if(id.brand_color&&BC_COLOR_RE.test(id.brand_color)){ out.brand_color=id.brand_color; out.quote_accent_color=id.brand_color; }
  if(id.official_name) out.business_name=id.official_name;
  out.business_tagline=id.tagline||'';
  out.business_about=id.about||'';
  out.business_licence=id.licence||'';
  // The Maps link is also the client record's google_maps_url (the bot's location button and the
  // "## Location" prompt line). People & Contacts is its only editor now, so clearing it here clears both.
  out.google_maps_url=id.map_url||'';
  return out;
}

// Everything a reply may legitimately quote: the visible contacts plus any extra text (the system
// prompt the model saw, the customer's message). Hidden departments are left out on purpose.
export function bcAllowedSource(data,...extra){
  const parts=[...extra.map(x=>String(x||''))];
  if(data){
    const id=data.identity||{};
    parts.push(id.phone,id.whatsapp,id.email);
    for(const d of data.departments||[]) if(d.public) parts.push(d.phone,d.email);
  }
  return parts.filter(Boolean).join('\n');
}

// Phone-like runs: optional +/00, then digits with spaces, dashes, dots or brackets between (never across a line break, so two numbers on two lines stay two numbers).
const PHONE_RE=/(?:\+|\b00)?\(?\d[\d \t\u00a0().-]{5,}\d/g;
const EMAIL_RE=/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
// True for a run that reads as a phone number rather than a price, date, time or reference.
function looksLikePhone(raw,text,at){
  const s=raw.trim();
  const d=digits(s);
  if(d.length<8||d.length>15) return false;
  if(/\d[.]\d{1,2}$/.test(s)&&!/\s/.test(s)) return false;           // 1299.00
  if(/^\d{1,4}[-.]\d{1,2}[-.]\d{1,4}$/.test(s)) return false;          // 2026-11-06, 06.11.2026
  const before=text.slice(Math.max(0,at-12),at);
  if(/(?:₹|rs\.?|inr|aed|usd|sar|qar|\$|€|£)\s*$/i.test(before)) return false; // a price
  if(/(?:pnr|ref|booking|order|invoice|id|no\.?|#)\s*[:#]?\s*$/i.test(before)&&!/^\+/.test(s)) return false;
  // Plain 8–9 digit runs without a + or leading 0 are usually references, not phones.
  if(!/^(?:\+|00|0|\()/.test(s)&&d.length<10) return false;
  return true;
}
export function bcPhonesIn(text){
  const t=String(text||'');
  const out=[];
  for(const m of t.matchAll(PHONE_RE)) if(looksLikePhone(m[0],t,m.index)) out.push(m[0].trim());
  return out;
}
export function bcEmailsIn(text){ return (String(text||'').match(EMAIL_RE)||[]).map(e=>e.replace(/\.+$/,'').toLowerCase()); }

// The first phone number or email in `reply` that is not in `source`, or null when every contact
// detail in the reply was given to the bot. Phones compare on their last 9 digits, so a real
// number written another way (+971529319100, 052 931 9100) still passes.
export function bcFindInventedContact(reply,source){
  const src=String(source||'');
  const keys=new Set();
  for(const m of src.matchAll(PHONE_RE)){ const d=digits(m[0]); if(d.length>=7) keys.add(d.slice(-9)); }
  const emails=new Set(bcEmailsIn(src));
  for(const p of bcPhonesIn(reply)) if(!keys.has(bcPhoneKey(p))) return p;
  for(const e of bcEmailsIn(reply)) if(!emails.has(e)) return e;
  return null;
}

// Last resort when a regenerated reply still has an invented contact: drop each line/sentence
// that carries one (a number cut out mid-sentence reads worse than no sentence).
export function bcStripInvented(reply,source){
  const pieces=String(reply||'').split(/\n/);
  const kept=pieces.map(line=>{
    if(!bcFindInventedContact(line,source)) return line;
    const sentences=line.split(/(?<=[.!?।])\s+/).filter(s=>!bcFindInventedContact(s,source));
    return sentences.join(' ');
  }).filter((l,i,a)=>l.trim()||(i>0&&a[i-1].trim()));
  return kept.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

// The instruction added for the one regeneration.
export function bcCorrection(bad,data){
  const allowed=[];
  if(data){
    const id=data.identity||{};
    if(id.phone) allowed.push(id.phone);
    if(id.whatsapp&&bcPhoneKey(id.whatsapp)!==bcPhoneKey(id.phone)) allowed.push(id.whatsapp);
    if(id.email) allowed.push(id.email);
    for(const d of data.departments||[]) if(d.public){ if(d.phone) allowed.push(`${d.name}: ${d.phone}`); if(d.email) allowed.push(`${d.name}: ${d.email}`); }
  }
  return `\n\nIMPORTANT: your draft reply included a phone number or email address that was never given to you: "${bad}". Never invent, guess or complete a phone number or email. `
    +(allowed.length?`The ONLY real ones you may share: ${allowed.join('; ')}. Give just the one that fits.`:'You have no contact number or email to share right now — say the team will reach out instead.');
}

// ── Hand-over contact (step 3) ──────────────────────────────────────────────────────────────
// The department whose name or "handles" words appear in the customer's message (most matches
// wins), else the default. Only departments customers may be given, and only ones with a way to
// reach them. null when there is none.
const STOP=new Set(['and','the','for','with','from','your','our','about','status','other','team','help','support','issue','issues','problem','problems','new']);
const words=s=>String(s||'').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>=3&&!STOP.has(w));
export function bcPickDepartment(data,text){
  const deps=(data?.departments||[]).filter(d=>d.public&&(d.phone||d.email));
  if(!deps.length) return null;
  const msg=` ${String(text||'').toLowerCase()} `;
  let best=null,score=0;
  for(const d of deps){
    let n=0;
    for(const w of new Set([...words(d.name),...words(d.handles)])) if(msg.includes(w)) n+=w.length>=5?2:1;
    if(n>score){score=n;best=d;}
  }
  return best||deps.find(d=>d.is_default)||deps[0];
}
// The contact lines of the fixed hand-over message, copied from the saved data (never written by
// the AI, so a number in it can't be invented). Main phone/email when no department fits.
export function bcContactCard(data,text){
  if(!data||data.handover_contact===false) return '';
  const d=bcPickDepartment(data,text);
  if(d){
    const head=[d.name,d.person].filter(Boolean).join(' — ');
    return [head?`👤 ${head}`:'',d.phone?`📞 ${d.phone}${d.whatsapp?' (call / WhatsApp)':''}`:'',d.email?`✉️ ${d.email}`:'',d.hours?`🕘 ${d.hours}`:''].filter(Boolean).join('\n');
  }
  const id=data.identity||{};
  if(!id.phone&&!id.whatsapp&&!id.email) return '';
  return [id.official_name?`🏢 ${id.official_name}`:'',id.phone?`📞 ${id.phone}`:'',id.whatsapp&&bcPhoneKey(id.whatsapp)!==bcPhoneKey(id.phone)?`💬 WhatsApp ${id.whatsapp}`:'',id.email?`✉️ ${id.email}`:'',id.hours?`🕘 ${id.hours}`:''].filter(Boolean).join('\n');
}

// ── Official logo (step 3) ──────────────────────────────────────────────────────────────────
// For pages and <img>: the uploaded square logo, else an http(s) logo set the old way in
// Quotation settings. Data URIs are left out (they can be 500 KB inside a JSON response).
export function bcLogoForPages(data,c){
  const u=data?.identity?.logo_url||'';
  if(u) return u;
  const q=String(c?.quote_logo_url||'').trim();
  return /^https:\/\//i.test(q)?q:'';
}
// For server-made PDFs (order receipt, itinerary): the JPEG copy made at upload, which every PDF
// writer here can embed, else the Quotation logo.
export function bcLogoForPdf(data,c){
  return data?.identity?.logo_print_url||String(c?.quote_logo_url||'').trim();
}

// ── Contact requests (answered from settings, not by the AI) ────────────────────────────────
// "Contact number", "give me a staff member contact", "talk to human", "നമ്പർ തരൂ"… — a customer
// asking how to reach a person. A message that carries a phone number is the customer sharing
// their own, not asking for ours. A product word on its own ("WhatsApp API price?", "works on
// mobile?", "AI agent feature?") is a question about the product, not a contact request: it needs
// an ask ("your number", "give me the contact", "talk to someone") or a short message made of the
// ask alone ("Contact number", "Human please").
// "phone number", "WhatsApp no", "contact details", "your number", "email id" — but not
// "WhatsApp number verification", "a number for my business", "number of users" or "email support".
const NOT_PRODUCT='(?!\\s+(?:verification|verify|api|integration|feature|marketing|broadcast|campaign|bot|business|limit|format|change|update|form|support|template|list|sync|import|migration|porting)\\b)';
const CONTACT_NOUN='(?:(?:contact|phone|mobile|cell|whats ?app|telephone)\\s*(?:no\\.?|number|num|details?|info)\\b|(?:your|ur|yr|the|any)\\s+(?:contact|number)\\b(?!\\s+of\\b)|e-?mail\\s+(?:id|address)\\b|mail id\\b)'+NOT_PRODUCT;
const ASK_RE=[
  // "your WhatsApp", "ur number", "office phone no", "staff member contact"
  new RegExp('\\b(?:your|ur|yr|office|shop|store|company|staff(?: member)?)\\s+(?:contact|phone|mobile|cell|whats ?app|telephone|number|no\\.|e-?mail|mail id)\\b'+NOT_PRODUCT,'i'),
  // "number pls", "give me a staff member contact", "need the phone number", "send your email"
  /\b(?:number|no\.)\s*(?:pls|please|plz)\b/i,
  new RegExp('\\b(?:give|send|share|need|want|get)\\b[^.?!]{0,30}\\b'+CONTACT_NOUN,'i'),
  /\b(?:talk|speak|chat|connect|call)\s+(?:me\s+)?(?:to|with)\s+(?:a\s+|an\s+|your\s+|the\s+|some\s+)?(?:human|person|staff|agent|someone|somebody|team|manager|representative|executive|advisor|real person|owner)\b/i,
  /\b(?:customer care|helpline|office number|contact person)\b/i,
  /(?:നമ്പർ|നമ്പര്|നംബർ|ബന്ധപ്പെട|കോൺടാക്ട|കോണ്ടാക്ട|വിളിക്ക|സ്റ്റാഫ്|ആളുമായി)/u,
  /(?:رقم|اتصال|تواصل|موظف|الهاتف)/u,
  /(?:नंबर|नम्बर|संपर्क|कॉन्टैक्ट|फोन|स्टाफ)/u,
];
// A message of a few words that is only the ask: "Contact number", "Contact?", "Phone no pls",
// "Human please", "Agent". Not a question about the product ("Do you have agents?", "Phone case price?").
const SHORT_ASK_RE=/\b(?:contact|human|staff|agent|representative|executive|manager|(?:phone|mobile|cell|whats ?app)\s*(?:no\.?|number|num))\b/i;
const SHORT_NOT_RE=/^(?:do|does|did|is|are|can|could|will|would|what|which|how|why|when|where)\b|\b(?:price|cost|rate|fee|charges?|pricing|how much|plan|case|cover|charger)\b/i;
const NOT_ASK_RE=/\b(?:i(?:'ll| will)\s+(?:contact|call)|will call you|contact you|call you back|contact lens|my (?:number|phone|mobile|contact|whatsapp)(?:\s+(?:no\.?|number))?\s+is)\b/i;
export function bcIsContactRequest(text){
  const t=String(text||'').trim();
  if(!t||t.length>300) return false;
  if(bcPhonesIn(t).length||NOT_ASK_RE.test(t)) return false;
  if(ASK_RE.some(re=>re.test(t))) return true;
  return t.split(/\s+/).length<=4 && SHORT_ASK_RE.test(t) && !SHORT_NOT_RE.test(t);
}

// ── Contact reply that reads like a person ───────────────────────────────────────────────────
// Words that only make up the ask itself ("can you please send me your contact number sir").
const ASK_FILLER=new Set(('a an the i im i\'m me my you your ur yr u is are am was be can could would will may might please pls plz '
  +'kindly sir madam maam mam bro hi hello hey ok okay thanks thank yes also and or so just to for of on in at with from '
  +'give send share need want get have has there any do does tell what whats which how where who whom reach '
  +'contact contacts number numbers no num phone mobile cell whatsapp telephone tel details detail info email e-mail mail id address '
  +'talk speak chat connect call calling someone somebody anyone person people human staff member agent team manager '
  +'representative executive advisor owner real customer care helpline office directly direct possible available now').split(' '));
// True when the message is only the ask ("Contact number", "give me a staff member contact"), false
// when it also asks something else ("price of the gold plan? and send your number") — then the AI
// answers that first and the contact follows. Messages in other scripts count as only the ask.
export function bcContactAskOnly(text){
  const t=String(text||'').toLowerCase();
  if(/[^\x00-\x7F‘’]/.test(t.replace(/[\u{1F000}-\u{1FFFF}☀-➿️]/gu,''))) return true;
  const rest=t.split(/[^a-z'0-9-]+/).filter(w=>w.length>=3 && !ASK_FILLER.has(w));
  return rest.length<3;
}
// The fixed reply to a contact request: a warm first line naming who will help, then only the ways
// to reach them, copied exactly from settings. The first line changes with the customer's message so
// asking twice doesn't get the very same sentence. null when there is nothing to share.
export function bcContactReply(data,text){
  if(!data||data.handover_contact===false) return null;
  const d=bcPickDepartment(data,text);
  const pick=arr=>arr[[...String(text||'')].reduce((h,ch)=>(h*31+ch.codePointAt(0))>>>0,7)%arr.length];
  if(d){
    const name=String(d.name||'').trim(), person=String(d.person||'').trim();
    const team=name?(/\bteam$/i.test(name)?`our ${name}`:`our ${name} team`):'our team';
    const who=person?`${person} from ${team}`:team;
    const lines=[d.phone?`📞 ${d.phone}${d.whatsapp?' (call or WhatsApp)':''}`:'',d.email?`✉️ ${d.email}`:'',d.hours?`🕘 Available ${d.hours}`:''].filter(Boolean);
    if(!lines.length) return null;
    const Who=who[0].toUpperCase()+who.slice(1);
    const lead=pick([`Of course! ${Who} will be happy to help you 😊`,`Sure! You can reach ${who} directly:`,`Happy to help! ${Who} can take care of this for you:`]);
    return {lead, lines:lines.join('\n')};
  }
  const card=bcContactCard(data,text);
  return card?{lead:pick(['Of course! You can reach us here 😊','Sure! Here is how to reach us:','Happy to help! You can reach us here:']), lines:card}:null;
}
