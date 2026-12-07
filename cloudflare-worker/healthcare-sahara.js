// Healthcare style "Sahara" — the Sahara Medical Centre WhatsApp flow.
// Picked in Settings → Modules → Healthcare → Sub-style "Sahara — Medical Centre flow"
// (clients.healthcare_style === 'sahara').
//
//   0. No bot at all for staff, doctors, partner labs / clinics, insurance contacts, the clinic's own
//      numbers (saharaStaffOrPartner, Sahara settings → staff_phones) and other businesses'
//      auto-replies; while a teammate is talking in the chat the bot only saves what is said.
//   1. Greeting: "Sahara's AI assistant", then English / العربية / മലയാളം / हिंदी — only for a bare
//      greeting. A first message that asks something is answered first (stage 'q'); one that says
//      what it is about goes straight to its path. Reschedule / cancel → the team with the details.
//      Job seekers get the jobs email (Sahara settings → jobs_email).
//   2. Who is messaging: Patient / Appointment, Lab Test / Reports, Job / CV, HR / Staff matter,
//      Supplier / Business, Other — or read from what they type (saharaClassify). Unclear → asked
//      once ("Are you a patient, or contacting us for something else?"), then handed over.
//   2A. Patient: new or existing. Existing → matched by WhatsApp number, else file number.
//       New → consent first (with a timestamp), then name, date of birth and Emirates ID.
//       Then cash or insurance. Then the regular Healthcare flow (departments, doctors, slots,
//       booking) and the AI answer, from Healthcare data only.
//   2B. Lab / Reports: name, file number or registered mobile, request type → a Handover card
//       tagged Lab / Reports (result questions are priority). The bot never shares or reads reports.
//   2C. Job / CV, HR, Business, Other: name, purpose and any attachment → a Handover card.
//   3. Red-flag symptoms at any step → the emergency message (998 / nearest ER) + urgent handover.
//   9. After booking (saharaJourneyReply): 24 h / 2 h reminders with Confirm / Reschedule / Cancel,
//      "we missed you" after a no-show, the follow-up review reminder and "your report is ready".
//   8. Handover rules (saharaHandoverReason) at any step once the patient is past the intro.
//      Once handed over the bot stays silent until staff close the card (or hand the chat back).
//
// Pure decisions only (no I/O) so they can be unit-tested; worker.js sends the messages, stores
// the state (healthcare_sahara_state) and the cards (healthcare_handovers).

export const SAHARA_STYLE='sahara';

export function saharaIsStyle(c){
  if(!c || c.healthcare_style!==SAHARA_STYLE) return false;
  return String(c.healthcare_enabled||'').toLowerCase()==='yes' || String(c.industry||'').toLowerCase()==='healthcare';
}

// ── Languages ────────────────────────────────────────────────────────────────────────────────
export const SAHARA_LANGS=['en','ar','ml','hi'];
export const SAHARA_LANG_OPTIONS=[
  {title:'English', value:'SAHARA_LANG:en'},
  {title:'العربية', value:'SAHARA_LANG:ar'},
  {title:'മലയാളം', value:'SAHARA_LANG:ml'},
  {title:'हिंदी', value:'SAHARA_LANG:hi'},
];
export const SAHARA_LANG_NAMES={en:'English', ar:'Arabic', ml:'Malayalam', hi:'Hindi'};

export function saharaNorm(text){
  return String(text||'').normalize('NFC').toLowerCase().replace(/[​-‍﻿]/g,'').replace(/[!?.,;:'"()*_~]+/g,' ').replace(/\s+/g,' ').trim();
}

// A tap or a typed language name → 'en' | 'ar' | 'ml' | 'hi', else ''.
export function saharaLangChoice(text){
  const raw=String(text||'').trim();
  const m=raw.match(/^SAHARA_LANG:(en|ar|ml|hi)$/);
  if(m) return m[1];
  const t=saharaNorm(raw);
  if(/^(english|انجليزي|إنجليزي|الانجليزية|الإنجليزية)$/.test(t)) return 'en';
  if(/^(arabic|arabi|عربي|العربية|عربى)$/.test(t)) return 'ar';
  if(/^(malayalam|മലയാളം)$/.test(t)) return 'ml';
  if(/^(hindi|हिंदी|हिन्दी)$/.test(t)) return 'hi';
  if(/^(malayalam ?\/ ?hindi|hindi ?\/ ?malayalam)$/.test(t)) return 'ml';
  return '';
}

// The language a free-typed message is written in (script based). Latin text stays as chosen /
// English — Manglish and Arabizi are answered in the patient's style by the AI prompt.
export function saharaDetectLang(text, fallback='en'){
  const s=String(text||'');
  if(/[؀-ۿ]/.test(s)) return 'ar';
  if(/[ഀ-ൿ]/.test(s)) return 'ml';
  if(/[ऀ-ॿ]/.test(s)) return 'hi';
  return fallback||'en';
}

// ── Who is messaging ─────────────────────────────────────────────────────────────────────────
export const SAHARA_CATEGORIES=['patient','lab','job','hr','business','other'];
export const SAHARA_CATEGORY_LABELS={
  patient:'Patient / Appointment', lab:'Lab / Reports', job:'CV', hr:'HR', business:'Business', other:'Other',
};
export function saharaWhoOptions(lang='en'){
  const t=SAHARA_TEXT[lang]?.who_options || SAHARA_TEXT.en.who_options;
  return SAHARA_CATEGORIES.map(k=>({title:t[k], value:`SAHARA_WHO:${k}`}));
}

const RX={
  patient:/\b(book(ing)?|appointment|appoint?ment|consult(ation)?|doctor|dr|visit|checkup|check ?up|clinic|dentist|dental|derma|skin|pediatric|paediatric|gynae?c?|ortho|ent|physio|pain|fever|cough|cold|headache|sick|ill|symptom|treatment|slot|available|timing|fee|cost|price)\b|موعد|حجز|دكتور|طبيب|عيادة|كشف|ألم|الم|حمى|ഡോക്ടർ|അപ്പോയിന്റ്|ബുക്ക്|डॉक्टर|अपॉइंटमेंट|बुक/i,
  lab:/\b(lab|labs|laboratory|report|reports|result|results|blood ?test|test result|sample|home sample|home collection|scan report|x-?ray report|cbc|hba1c|vitamin d|lipid|thyroid|urine test|prescription)\b|مختبر|تحليل|نتيجة|نتائج|تقرير|عينة|ലാബ്|റിപ്പോർട്ട്|रिपोर्ट|लैब|जांच/i,
  job:/\b(cv|resume|résumé|curriculum vitae|job|jobs|vacanc(y|ies)|opening|career|careers|hiring|recruit(ment)?|apply for (a |the )?(job|post|position)|job application|nurse job|job interview)\b|وظيفة|وظائف|سيرة ذاتية|توظيف|ജോലി|नौकरी/i,
  hr:/\b(salary|payslip|pay slip|annual leave|hr|human resources|i work at sahara|i am (a )?staff|i'm (a )?staff|employee|attendance|visa renewal|labour card|end of service|gratuity)\b|راتب|إجازة|اجازة|موارد بشرية|ശമ്പളം|ലീവ്|वेतन|छुट्टी/i,
  business:/\b(supply|supplier|suppliers|vendor|distributor|tie-?up|partnership|partner|proposal|quotation|business|collaborat(e|ion)|marketing agency|sponsor(ship)?)\b|مورد|توريد|شراكة|عرض|ബിസിനസ്|सप्लाई|साझेदारी/i,
};

// A tap or the first message → a category, else ''. attachment: 'cv' | 'document' | 'image' | ''.
export function saharaClassify(text, {attachment=''}={}){
  const raw=String(text||'').trim();
  const m=raw.match(/^SAHARA_WHO:(patient|lab|job|hr|business|other)$/);
  if(m) return m[1];
  const t=saharaNorm(raw);
  // Exact button titles in any language.
  for(const lang of SAHARA_LANGS){
    const o=SAHARA_TEXT[lang]?.who_options||{};
    for(const k of SAHARA_CATEGORIES) if(o[k] && saharaNorm(o[k])===t) return k;
  }
  if(/^(patient|i am a patient|i'm a patient|مريض)$/.test(t)) return 'patient';
  if(/^(other|something else|others|غير ذلك|شيء آخر)$/.test(t)) return 'other';
  // A CV / resume file, or a lab report / prescription photo.
  if(attachment==='cv') return 'job';
  if(RX.lab.test(raw) && !/\b(book|appointment)\b/i.test(raw)) return 'lab';
  if(RX.job.test(raw)) return 'job';
  if(RX.hr.test(raw)) return 'hr';
  if(RX.business.test(raw)) return 'business';
  if(RX.lab.test(raw)) return 'lab';
  if(RX.patient.test(raw)) return 'patient';
  return '';
}

// A document's file name / caption that looks like a CV.
export function saharaAttachmentKind(mediaType, fileName='', caption=''){
  if(mediaType==='image') return 'image';
  if(mediaType!=='document') return '';
  const s=`${fileName} ${caption}`.toLowerCase();
  if(/(^|[^a-z])(cv|resume|résumé|curriculum)([^a-z]|$)/.test(s)) return 'cv';
  return 'document';
}

// ── Safety ───────────────────────────────────────────────────────────────────────────────────
const RED_FLAG=/\b(chest pain|chest tightness|heart attack|can'?t breathe|cannot breathe|can not breathe|difficulty breathing|trouble breathing|breathing (problem|difficulty|trouble)|short(ness)? of breath|not breathing|choking|heavy bleeding|bleeding (heavily|a lot|won'?t stop)|severe bleeding|unconscious|fainted|passed out|seizure|fits|stroke|face drooping|slurred speech|suicid(e|al)|overdose|poison(ed|ing)?|severe allergic|anaphyla(xis|ctic)|swollen throat)\b|ألم في الصدر|الم في الصدر|ضيق في التنفس|صعوبة في التنفس|نزيف|فقدان الوعي|إغماء|جلطة|നെഞ്ചുവേദന|ശ്വാസം മുട്ട|രക്തസ്രാവം|सीने में दर्द|सांस लेने में|खून बह/i;
export function saharaRedFlag(text){ return RED_FLAG.test(String(text||'')); }

const ASK_HUMAN=/\b(?:talk|speak|chat|connect me)\s+(?:to|with)\s+(?:a |an |the |your |some )?(?:human|person|someone|somebody|agent|staff|receptionist|reception|team|representative)\b|\b(?:real person|human agent|live agent|call me|call back|callback|phone me|ring me|(?:need|want) (?:a )?(?:human|person|agent))\b|^\s*(?:human|agent|staff|reception|receptionist)\s*$|أريد موظف|اريد موظف|كلمني|اتصل بي|تواصل معي|ആളുമായി സംസാരിക്കണം|എന്നെ വിളിക്ക|किसी से बात|मुझे कॉल/i;
const MEDICAL=/\b(diagnos(e|is)|what disease|is it serious|should i take|can i take|which (medicine|tablet)|medicine|medication|tablet|tablets|dose|dosage|mg\b|antibiotic|painkiller|side effects?|prescribe|prescription refill|interpret|what does my (report|result) mean|normal range)\b|دواء|جرعة|حبوب|مضاد حيوي|മരുന്ന്|ഗുളിക|दवा|खुराक/i;
const COMPLAINT=/\b(complain(t)?|complaining|worst|terrible|horrible|disgusting|rude|unprofessional|angry|furious|unacceptable|ridiculous|pathetic|never again|waste of time|lawyer|legal action|refund|charged (me )?twice|overcharged|wrong bill|billing (issue|problem|dispute)|dispute)\b|شكوى|سيء|استرداد|ഫ്രോഡ്|पैसे वापस|शिकायत/i;
const VIP=/\b(vip|corporate|company (account|tie-?up)|employees? (health|check)|bulk|group booking|package|packages|health package|executive check ?up|annual check ?up package|wellness package)\b|باقة|شركات|كبار الشخصيات/i;

// The handover reason for a message once past the intro, else ''. Lab and non-patient enquiries
// are handled by their own paths and are not repeated here.
export function saharaHandoverReason(text){
  const s=String(text||'');
  if(!s.trim()) return '';
  if(ASK_HUMAN.test(s)) return 'human_request';
  if(COMPLAINT.test(s)) return 'complaint';
  if(MEDICAL.test(s)) return 'medical';
  if(VIP.test(s)) return 'vip';
  return '';
}
// ── Who should never get the bot ─────────────────────────────────────────────────────────────
// Doctors, partner labs / clinics, insurance and claim contacts, and the clinic's own numbers talk
// to the front desk, not to the patient bot. staffPhones: Sahara settings → staff_phones.
const STAFF_NAME=/^\s*(?:dr|dr\.|doctor)\s+\S|\b(?:clinic|medical cent(?:er|re)|polyclinic|poly clinic|hospital|laborator(?:y|ies)|labs?|diagnostics?|pharmacy|insurance|claims?|tpa|healthcare llc|medical llc)\b/i;
const STAFF_TEXT=/\b(?:follow ?up with (?:this|the|that) patient|please (?:check|see|call) (?:this|the) patient|claim form|claim (?:no|number|status)|pre-?approval (?:approved|rejected|request(?:ed)?|for (?:the )?patient)|approval (?:code|no|number)|eligibility (?:check|request)|referral (?:letter|for (?:the )?patient)|patient (?:name|file|id) ?:|lab results? for (?:the )?patient|sample (?:collected|received) for)\b/i;
export function saharaStaffOrPartner({text='', senderName='', phone='', staffPhones='', clinicName=''}={}){
  const list=String(staffPhones||'').split(/[,;\n]+/).map(x=>x.replace(/\D/g,'')).filter(x=>x.length>=7);
  const p=String(phone||'').replace(/\D/g,'');
  if(p && list.some(x=>x.slice(-9)===p.slice(-9))) return 'staff_number';
  const n=String(senderName||'').trim();
  // The clinic's own number: its WhatsApp name is the clinic's name, or its first word alone ("Sahara").
  const nn=saharaNorm(n), own=saharaNorm(clinicName);
  if(nn && own && (nn===own || (nn===own.split(' ')[0] && nn.length>=4))) return 'own_number';
  if(n && STAFF_NAME.test(n)) return 'partner_name';
  if(STAFF_TEXT.test(String(text||''))) return 'staff_message';
  return '';
}
// Another business's auto-reply ("Thank you for contacting …", "Grazie per averci contattato"):
// never answered, or two bots greet each other forever.
const AUTO_REPLY=/\b(?:auto(?:matic|mated)?[- ]?(?:reply|response|message)|this is an automated|out of (?:the )?office|thank(?:s| you) for (?:contacting|reaching out to|messaging|your message to) (?!sahara)\S+|we (?:have )?received your message and will|our (?:office|business) hours are|we will (?:get back|reply|respond) to you (?:as soon as|shortly|soon)|risposta automatica|grazie per (?:averci contattat\w*|il (?:tuo|vostro) messaggio)|respuesta autom[aá]tica|gracias por (?:contactar\w*|comunicarte)|r[ée]ponse automatique|merci de (?:nous avoir contact\w*|votre message)|automatische antwort|danke f[üu]r ihre nachricht)\b|رد آلي|شكرا لتواصلك مع/i;
export function saharaIsAutoReply(text){ return AUTO_REPLY.test(String(text||'')); }

// A question to answer first (price, hours, location, services, sick leave, insurance, jobs …).
const QUESTION_TOPIC={
  price:/\b(?:price|prices|fee|fees|cost|costs|charge|charges|rate|rates|how much|aed|dhs|dirham)\b|كم السعر|سعر|تكلفة|رسوم|എത്ര|ഫീസ്|कितना|फीस|कीमत/i,
  hours:/\b(?:timing|timings|time table|timetable|open|opening|close|closing|hours|working hours|which days?|available today|available tomorrow|is dr\.? \S+ available|doctor (?:timing|available|availability|schedule))\b|مواعيد|الدوام|متى تفتح|സമയം|समय/i,
  location:/\b(?:location|where (?:is|are)|address|map|directions?|parking|park|how to (?:reach|come)|near (?:to )?which)\b|الموقع|العنوان|موقف|ലൊക്കേഷൻ|പാർക്കിംഗ്|पता|पार्किंग/i,
  services:/\b(?:do you (?:have|do|offer|provide)|is there (?:an? )?|any (?:ent|eye|ortho|skin|derma|gyn\w*|pediatric\w*|physio\w*)|ent|eye|ophthalm\w*|ortho\w*|cardio\w*|x-?ray|ultrasound|scan|vaccin\w*|services?|specialit(?:y|ies)|speciali[sz]t)\b|هل يوجد|عندكم|ഉണ്ടോ|है क्या/i,
  sick_leave:/\b(?:sick ?leave|medical (?:leave|certificate|report)|sick note|attest(?:ed|ation)?)\b|إجازة مرضية|اجازة مرضية|تقرير طبي|സിക്ക് ലീവ്|मेडिकल सर्टिफिकेट/i,
  insurance:/\b(?:insurance|insurer|covered|cover|coverage|eligible|eligibility|direct billing|accept\w* (?:my )?(?:card|insurance))\b|تأمين|ഇൻഷുറൻസ്|बीमा/i,
  jobs:/\b(?:vacanc(?:y|ies)|job|jobs|hiring|opening|openings|career|careers|cv|resume)\b|وظيفة|وظائف|ജോലി|नौकरी/i,
};
export function saharaQuestionTopic(text){
  const s=String(text||'').trim();
  if(!s || /^SAHARA_/.test(s)) return '';
  for(const [k, rx] of Object.entries(QUESTION_TOPIC)) if(rx.test(s)) return k;
  return '';
}
const QUESTION_SHAPE=/\?|؟|^\s*(?:what|whats|what's|how|when|where|which|who|why|is|are|do|does|can|could|will|any|price|fee|cost|timing)\b|\b(?:how much|is there|do you|can i|could you|tell me|want to know|i need to know|let me know)\b/i;
export function saharaIsQuestion(text){
  const s=String(text||'').trim();
  if(!s || /^SAHARA_/.test(s)) return false;
  if(QUESTION_SHAPE.test(s)) return true;
  return !!saharaQuestionTopic(s) && s.split(/\s+/).length<=12 && !/^(?:yes|no|ok|okay)\b/i.test(s) && !RX.lab.test(s);
}
// "I want to book", "book for 6:30 pm", "yes please" after an answer: the patient is booking now.
const BOOKING_INTENT=/\b(?:book(?:ing)?|appointment|appoint?ment|reserve|slot|consult(?:ation)?|see (?:a |the )?doctor|visit (?:today|tomorrow|now))\b|حجز|موعد|ബുക്ക്|അപ്പോയിന്റ്|बुक|अपॉइंटमेंट/i;
export function saharaWantsToBook(text){ return BOOKING_INTENT.test(String(text||'')); }

// A typed reschedule / cancel ask with no reminder waiting → straight to the team, with the details.
const CHANGE_RX={
  cancel:/^\s*cancel\s*$|\b(?:cancel (?:my|the|this|our|that) (?:appointment|booking|visit|slot)|want to cancel|please cancel|can'?t (?:come|make it)|cannot (?:come|make it)|won'?t be able to come)\b|إلغاء الموعد|الغاء الموعد|റദ്ദാക്ക|रद्द कर/i,
  reschedule:/^\s*reschedule\s*$|\b(?:reschedul\w*|re-schedul\w*|postpone|prepone|change (?:my|the|this|our) (?:appointment|booking|time|date|slot)|another (?:time|day|slot)|different (?:time|day|slot)|shift (?:my|the) appointment|move (?:my|the) appointment)\b|تغيير الموعد|تأجيل|സമയം മാറ്റ|समय बदल/i,
};
export function saharaChangeRequest(text){
  const s=String(text||'');
  if(!s.trim() || /^SAHARA_/.test(s.trim())) return '';
  if(CHANGE_RX.cancel.test(s)) return 'cancel';
  if(CHANGE_RX.reschedule.test(s)) return 'reschedule';
  return '';
}

// What a button tap shows in Chats instead of its internal code (SAHARA_LANG:en → "English").
export function saharaPayloadLabel(text, lang='en'){
  const raw=String(text||'').trim();
  const m=raw.match(/^SAHARA_([A-Z]+)(?::(.*))?$/);
  if(!m) return raw;
  const T=SAHARA_TEXT[lang]||SAHARA_TEXT.en;
  const [, kind, v='']=m;
  if(kind==='LANG') return (SAHARA_LANG_OPTIONS.find(o=>o.value===raw)||{}).title||raw;
  if(kind==='WHO') return T.who_options?.[v]||SAHARA_TEXT.en.who_options[v]||raw;
  if(kind==='PT') return v==='new'?T.btn_new:v==='existing'?T.btn_existing:raw;
  if(kind==='CONSENT') return v==='yes'?T.btn_agree:v==='no'?T.btn_decline:raw;
  if(kind==='PAY') return v==='cash'?T.btn_cash:v==='insurance'?T.btn_insurance:raw;
  if(kind==='LAB') return T.lab_types?.[v]||raw;
  if(kind==='THIS') return T.btn_this_number;
  if(kind==='ELSE') return T.btn_else;
  if(kind==='RATE') return `${'⭐'.repeat(Number(v)||0)} ${v}`.trim();
  if(kind==='APPT'){ const a=v.split(':')[1]||''; return (T.journey_btn||{})[a]||SAHARA_TEXT.en.journey_btn[a]||raw; }
  return raw;
}

export const SAHARA_REASON_LABELS={
  human_request:'Asked for a person', complaint:'Complaint / billing dispute', medical:'Medical or medicine question',
  vip:'VIP / corporate / package enquiry', emergency:'Red-flag symptom (urgent)', insurance:'Insurance needs checking / pre-approval',
  lab:'Lab / Reports enquiry', not_understood:'The AI could not understand twice', non_patient:'Non-patient enquiry',
  not_in_data:'Answer not in the panel data', rating_low:'Low rating after visit',
  reschedule:'Wants to reschedule an appointment',
  cancel:'Wants to cancel an appointment',
  no_answer:'Question not answered (the bot does not ask twice)',
};

// ── Patient details ──────────────────────────────────────────────────────────────────────────
// Emirates ID: 784-YYYY-NNNNNNN-N (15 digits starting 784), dashes / spaces optional.
export function saharaParseEmiratesId(text){
  const d=String(text||'').replace(/[\s-]/g,'').replace(/[٠-٩]/g, x=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(x)));
  const m=d.match(/784\d{12}/);
  if(!m) return '';
  const v=m[0];
  return `${v.slice(0,3)}-${v.slice(3,7)}-${v.slice(7,14)}-${v.slice(14)}`;
}
// Date of birth: dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, yyyy-mm-dd, or "12 March 1990". → yyyy-mm-dd.
const MONTHS={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12};
export function saharaParseDob(text, now=new Date()){
  const s=String(text||'').trim().toLowerCase().replace(/[٠-٩]/g, x=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(x)));
  let y, mo, d;
  let m=s.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if(m){ y=+m[1]; mo=+m[2]; d=+m[3]; }
  else if((m=s.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/))){ d=+m[1]; mo=+m[2]; y=+m[3]; }
  else if((m=s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?\s+(\d{4})\b/)) && MONTHS[m[2].slice(0,m[2].startsWith('sept')?4:3)]){ d=+m[1]; mo=MONTHS[m[2].slice(0,m[2].startsWith('sept')?4:3)]; y=+m[3]; }
  else if((m=s.match(/\b([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/)) && MONTHS[m[1].slice(0,3)]){ mo=MONTHS[m[1].slice(0,3)]; d=+m[2]; y=+m[3]; }
  else return '';
  if(mo<1||mo>12||d<1||d>31) return '';
  const dt=new Date(Date.UTC(y, mo-1, d));
  if(dt.getUTCMonth()!==mo-1) return '';
  if(dt.getTime()>now.getTime() || y<now.getUTCFullYear()-120) return '';
  return `${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}
export function saharaParseName(text){
  let s=String(text||'').trim().replace(/^(my name is|name is|name:|i am|i'm|this is|اسمي|انا|എന്റെ പേര്|मेरा नाम)\s*/i,'').replace(/\s+/g,' ').trim();
  s=s.replace(/[.!,]+$/,'');
  if(s.length<2 || s.length>80) return '';
  if(/\d{3,}/.test(s)) return '';
  if(s.split(' ').length>6) return '';
  return s;
}
// A preferred time ("around 3pm", "after 9", "any time", "evening") — noted, never read as a name.
const TIME_RE=/\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)(?=\W|$)|\b(?:any\s?time|morning|afternoon|evening|tonight|noon|tomorrow|today|day after tomorrow|next week|this week|weekend|(?:this |next |on )?(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|after\s+\d{1,2}|before\s+\d{1,2}|between\s+\d{1,2})\b|صباح|مساء|രാവിലെ|വൈകുന്നേരം|सुबह|शाम/i;
export function saharaParseTime(text){
  const s=String(text||'').trim();
  return s && TIME_RE.test(s) ? s.replace(/\s+/g,' ').slice(0,120) : '';
}
// Words that never make up a person's name (a question or an answer to something else).
const NOT_NAME=/\b(h+m+|u+m+|uh|ah|wait|later|busy|test|not|sure|idea|maybe|unknown|forgot|nothing|what|why|how|when|where|which|who|time|date|birth|dob|book|booking|appointment|doctor|please|pls|yes|no|ok|okay|thanks|thank|know|don'?t|sorry|hello|hi|need|want|can|possible|clinic|insurance|cash|card)\b|\?/i;
export function saharaLooksLikeName(text){
  const s=saharaParseName(text);
  if(!s || /\d/.test(s) || NOT_NAME.test(s) || saharaParseTime(s)) return '';
  return s;
}
// Same person, written more fully ("Ali Imran" → "Ali Imran Farman Ali"): at least one shared word.
function sameishName(a, b){
  const w=x=>new Set(String(x||'').toLowerCase().split(/\s+/).filter(t=>t.length>=2));
  const A=w(a); for(const t of w(b)) if(A.has(t)) return true;
  return false;
}
// Everything a message gives at the details step, line by line (a burst arrives as several lines;
// "Ali Imran, 24/05/1989" as one).
export function saharaPickDetails(text, now=new Date()){
  const out={name:'', dob:'', eid:'', time:''};
  const parts=String(text||'').split(/\n|;|,(?!\d)/).map(x=>x.trim()).filter(Boolean);
  for(const part of parts){
    const eid=saharaParseEmiratesId(part);
    if(eid){ out.eid=eid; continue; }
    const dob=saharaParseDob(part, now);
    if(dob){ out.dob=dob; const rest=part.replace(/\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/,'').trim(); const n=rest&&saharaLooksLikeName(rest.replace(/^(dob|born|date of birth)\s*:?\s*/i,'')); if(n&&!out.name) out.name=n; continue; }
    const time=saharaParseTime(part);
    if(time){ out.time=out.time?`${out.time}; ${time}`:time; continue; }
    const name=saharaLooksLikeName(part);
    if(name) out.name=name;
  }
  return out;
}
function saharaDetailsStep(c, raw, L, now, pending=[]){
  const stage=c.stage;
  const got=saharaPickDetails(raw, now);
  // A date of birth / Emirates ID sent earlier that never got its answer is not asked for again.
  for(const t of (pending||[]).map(x=>String(x||'').trim()).filter(x=>x && x!==raw)){
    const p=saharaPickDetails(t, now);
    if(!got.dob && p.dob) got.dob=p.dob;
    if(!got.eid && p.eid) got.eid=p.eid;
  }
  const patch={};
  let lead='', leadVars={};
  if(got.name){
    if(!c.name) patch.name=got.name;
    else if(got.name!==c.name && (stage==='p_name' || sameishName(c.name, got.name))){ patch.name=got.name; lead='name_updated'; leadVars={name:got.name}; }
  }
  if(got.dob && got.dob!==c.dob) patch.dob=got.dob;
  if(got.eid && got.eid!==c.eid) patch.eid=got.eid;
  if(got.time){ patch.pref_time=got.time; if(!lead){ lead='noted_time'; leadVars={time:got.time}; } }
  const next={...c, ...patch};
  const progressed=['name','dob','eid'].some(k=>patch[k]);
  const reply=(key, nextStage, extra={})=>({type:'reply', key, lang:L, ...(lead?{lead, lead_vars:leadVars}:{}), ...extra, patch:{...patch, stage:nextStage}});
  if(!next.name) return reply(stage==='p_name' && !progressed && !lead ? 'ask_full_name_again' : 'ask_name_next', 'p_name');
  if(!next.dob){
    // A non-date at the date step: say so once, then just ask plainly (never the same "Sorry" twice).
    if(!progressed && !lead && stage==='p_dob' && !got.name){
      const tries=Number(c.dob_tries||0);
      patch.dob_tries=tries+1;
      return reply(tries>=1?'ask_dob_example':'ask_dob_again', 'p_dob');
    }
    return reply('ask_dob', 'p_dob');
  }
  if(!next.eid){
    if(!progressed && !lead && stage==='p_eid') return reply('ask_eid_again', 'p_eid');
    return reply('ask_eid', 'p_eid');
  }
  return {type:'reply', key:'registered', lang:L, ...(lead?{lead, lead_vars:leadVars}:{}), patch:{...patch, stage:'p_pay'}, save:'new'};
}
// File number (letters/digits, 3–20) or a mobile number (UAE / international).
export function saharaParseFileOrMobile(text){
  const s=String(text||'').trim();
  const digits=s.replace(/[^\d+]/g,'');
  if(/^\+?\d{9,15}$/.test(digits) && !/[a-z]/i.test(s.replace(/(mobile|phone|number|no|file|:)/gi,''))) return {mobile:digits, file_no:''};
  const m=s.match(/\b([A-Z]{0,4}[-/]?\d{3,12}[A-Z]?)\b/i);
  if(m) return {file_no:m[1].toUpperCase(), mobile:''};
  return null;
}
export function saharaYes(text){
  const raw=String(text||'').trim();
  if(raw==='SAHARA_CONSENT:yes') return true;
  return /^(yes|y|ok|okay|agree|i agree|accept|sure|نعم|موافق|أوافق|اوافق|ശരി|സമ്മതം|हाँ|हां|सहमत)\b/i.test(saharaNorm(raw));
}
export function saharaNo(text){
  const raw=String(text||'').trim();
  if(raw==='SAHARA_CONSENT:no') return true;
  return /^(no|n|nope|don'?t|do not|decline|disagree|no thanks|لا|ഇല്ല|नहीं)\b/i.test(saharaNorm(raw));
}

export const SAHARA_LAB_TYPES=['status','booking','home','result'];
export function saharaLabTypeOptions(lang='en'){
  const t=SAHARA_TEXT[lang]?.lab_types || SAHARA_TEXT.en.lab_types;
  return SAHARA_LAB_TYPES.map(k=>({title:t[k], value:`SAHARA_LAB:${k}`}));
}
export function saharaLabType(text){
  const raw=String(text||'').trim();
  const m=raw.match(/^SAHARA_LAB:(status|booking|home|result)$/);
  if(m) return m[1];
  const t=saharaNorm(raw);
  for(const lang of SAHARA_LANGS){
    const o=SAHARA_TEXT[lang]?.lab_types||{};
    for(const k of SAHARA_LAB_TYPES) if(o[k] && saharaNorm(o[k])===t) return k;
  }
  if(/\b(home|house|collect(ion)? at home|home sample)\b|منزل|البيت|വീട്|घर/i.test(raw)) return 'home';
  if(/\b(mean|normal|high|low|explain|interpret|question about (my )?result|result question|is it ok)\b|معنى|طبيعي/i.test(raw)) return 'result';
  if(/\b(ready|status|collect|pick ?up|when will|received)\b|جاهز|متى/i.test(raw)) return 'status';
  if(/\b(book|booking|test|timing|fasting|appointment)\b|حجز/i.test(raw)) return 'booking';
  return '';
}

export function saharaPatientTypeOptions(lang='en'){
  const t=SAHARA_TEXT[lang]||SAHARA_TEXT.en;
  return [{title:t.btn_new, value:'SAHARA_PT:new'},{title:t.btn_existing, value:'SAHARA_PT:existing'}];
}
export function saharaPatientType(text){
  const raw=String(text||'').trim();
  const m=raw.match(/^SAHARA_PT:(new|existing)$/);
  if(m) return m[1];
  const t=saharaNorm(raw);
  for(const lang of SAHARA_LANGS){
    const o=SAHARA_TEXT[lang]||{};
    if(o.btn_new && saharaNorm(o.btn_new)===t) return 'new';
    if(o.btn_existing && saharaNorm(o.btn_existing)===t) return 'existing';
  }
  if(/\b(new|first time|first visit|never been)\b|جديد|പുതിയ|नया|नई/i.test(raw)) return 'new';
  if(/\b(existing|old|already|registered|returning|been before|file (no|number))\b|مسجل|سابق|പഴയ|पुराना/i.test(raw)) return 'existing';
  return '';
}
export function saharaConsentOptions(lang='en'){
  const t=SAHARA_TEXT[lang]||SAHARA_TEXT.en;
  return [{title:t.btn_agree, value:'SAHARA_CONSENT:yes'},{title:t.btn_decline, value:'SAHARA_CONSENT:no'}];
}
export function saharaPayOptions(lang='en'){
  const t=SAHARA_TEXT[lang]||SAHARA_TEXT.en;
  return [{title:t.btn_cash, value:'SAHARA_PAY:cash'},{title:t.btn_insurance, value:'SAHARA_PAY:insurance'}];
}
export function saharaPayChoice(text){
  const raw=String(text||'').trim();
  const m=raw.match(/^SAHARA_PAY:(cash|insurance)$/);
  if(m) return m[1];
  const t=saharaNorm(raw);
  for(const lang of SAHARA_LANGS){
    const o=SAHARA_TEXT[lang]||{};
    if(o.btn_cash && saharaNorm(o.btn_cash)===t) return 'cash';
    if(o.btn_insurance && saharaNorm(o.btn_insurance)===t) return 'insurance';
  }
  if(/\b(cash|card payment|self ?pay|pay myself|credit card|debit card)\b|نقد|كاش|ക്യാഷ്|नकद|कैश/i.test(raw)) return 'cash';
  if(/\b(insurance|insured|insurer|daman|thiqa|nextcare|nas|neuron|axa|adnic|oman insurance|sukoon|mednet|gig|bupa|aetna|cigna|allianz|metlife)\b|تأمين|ضمان|ثقة|ഇൻഷുറൻസ്|बीमा|इंश्योरेंस/i.test(raw)) return 'insurance';
  return '';
}
// The active insurance rows whose provider / network / plan name the message mentions.
export function saharaMatchInsurance(text, rows){
  const t=saharaNorm(text);
  if(!t) return [];
  return (rows||[]).filter(r=>{
    for(const f of [r.provider_name, r.network_name, r.plan_name]){
      const n=saharaNorm(f);
      if(n && n.length>=3 && (t.includes(n) || (t.length>=4 && n.includes(t)))) return true;
    }
    return false;
  });
}
export function saharaInsuranceText(rows, lang='en'){
  const T=SAHARA_TEXT[lang]||SAHARA_TEXT.en;
  const lines=[T.ins_accepted];
  for(const r of rows.slice(0,3)){
    const name=[r.provider_name, r.network_name, r.plan_name].filter(x=>String(x||'').trim()).join(' · ');
    lines.push(`• ${name}`);
    if(r.covered_services && String(r.covered_services).trim()) lines.push(`  ${T.ins_covered}: ${String(r.covered_services).trim()}`);
    if(r.verification_note && String(r.verification_note).trim()) lines.push(`  ${String(r.verification_note).trim()}`);
  }
  lines.push('', T.ins_estimate_note);
  return lines.join('\n');
}

// ── Office hours (Asia/Dubai, UTC+4, no DST) ─────────────────────────────────────────────────
export function saharaInOfficeHours(settings, now=new Date()){
  const s=settings||{};
  const local=new Date(now.getTime()+4*3600000);
  const day=local.getUTCDay();
  const days=String(s.office_days ?? '0,1,2,3,4,5,6').split(',').map(x=>x.trim()).filter(Boolean).map(Number);
  if(days.length && !days.includes(day)) return false;
  const toMin=v=>{ const m=/^(\d{1,2}):(\d{2})$/.exec(String(v||'')); return m?(+m[1])*60+(+m[2]):null; };
  const open=toMin(s.office_open||'08:00'), close=toMin(s.office_close||'23:00');
  if(open===null||close===null) return true;
  const mins=local.getUTCHours()*60+local.getUTCMinutes();
  return close>open ? (mins>=open && mins<close) : (mins>=open || mins<close);
}

// ── The step for this message ────────────────────────────────────────────────────────────────
// ctx: the stored state ({stage, lang, category, unclear, name, dob, eid, file_no, mobile,
//   consent_at, patient, payment, lab_type, purpose, attachment, pre}).
// known: an existing patient record matched on the WhatsApp number ({name, file_no}) or null.
// insurers: active Healthcare → Insurance rows.
// Returns {type, ...} — type 'reply' (text + options, stage patch), 'handover' (card + reply),
// 'emergency', or 'pass' (the regular Healthcare flow and the AI answer this message).
// Staff in the chat: the newest staff (human agent) message after the bot's last message, within
// 3 hours (SAHARA_STAFF_WINDOW_MS). history: ConvHistory turns ({role, content, by:'agent'|'template', ts}).
export const SAHARA_STAFF_WINDOW_MS=3*3600*1000;
export function saharaStaffContext(history=[], {now=new Date(), lastAgentAt=''}={}){
  const h=Array.isArray(history)?history:[];
  for(let i=h.length-1;i>=0;i--){
    const m=h[i];
    if(!m || m.role!=='assistant') continue;
    if(m.by!=='agent') return {active:false};
    const at=Date.parse(m.ts||lastAgentAt||'');
    const active=Number.isFinite(at) ? now.getTime()-at<=SAHARA_STAFF_WINDOW_MS : false;
    return {active, text:String(m.content||'').slice(0,500), agent:m.agent||''};
  }
  return {active:false};
}
// Which question a reply asks: the same question is never sent twice in a row.
const SAHARA_ASK_OF={
  ask_full_name:'name', ask_full_name_again:'name', ask_name_next:'name', ask_name:'name',
  ask_dob:'dob', ask_dob_again:'dob', ask_dob_example:'dob', ask_eid:'eid', ask_eid_again:'eid',
  consent:'consent', ask_patient_type:'ptype', ask_file:'file', who:'who', ask_unclear:'who',
  lab_ask_id:'lab_id', lab_ask_type:'lab_type', np_ask_purpose:'purpose',
  ask_payment:'pay', registered:'pay', welcome_back:'pay', ask_insurance:'insurance',
};
const SAHARA_DATA_KEYS=['name','dob','eid','file_no','mobile','patient','consent_at','consent','payment','lab_type','purpose','insurer','category','lang'];
// staff: saharaStaffContext(...) — while a person on the team is talking to the patient the bot
// says nothing at all: what the patient sends is saved, never answered over the staff member.
// An unanswered question is not asked again: the chat goes to the team (reason no_answer).
// facts: Sahara settings the flow needs ({jobs_email}).
export function saharaDecide(args={}){
  const r=saharaDecideStep(args);
  return saharaGuard(r, args.ctx||{}, args);
}
function saharaGuard(r, ctx, {staff=null, text=''}={}){
  if(!r || (r.type!=='reply' && r.type!=='pass')) return r;
  const L=r.lang||ctx.lang||'en';
  const raw=String(text||'').trim();
  const patch={...(r.patch||{})};
  // "Ok" to a time the staff offered ("can you possible at 3pm") is the agreed time.
  if(staff?.active){
    const t=saharaParseTime(staff.text);
    if(t && (saharaYes(raw) || /^(fine|done|confirmed|perfect|👍|yes please)\b/i.test(raw))) patch.pref_time=`${t} (agreed with ${staff.agent||'staff'})`;
  }
  const stageMoved=!!patch.stage && patch.stage!==(ctx.stage||'');
  const progressed=!!r.save || stageMoved || SAHARA_DATA_KEYS.some(k=>patch[k]!==undefined && patch[k]!==ctx[k]);
  const ask=r.type==='reply'?(SAHARA_ASK_OF[r.key]||''):'';
  const quiet=(reason)=>{ const q={...patch}; delete q.last_ask; delete q.last_key; if(q.stage===ctx.stage) delete q.stage; return {type:'quiet', lang:L, reason, patch:q}; };
  if(staff?.active) return quiet('staff_active');
  // The same question again in another language (the patient switched language) is not a repeat.
  if(r.relang) return {...r, patch:{...patch, last_ask:ask, last_key:r.key}};
  if(r.type==='reply' && ask && ask===ctx.last_ask){
    if(r.lead) return {type:'reply', key:r.lead, vars:r.lead_vars||{}, lang:L, patch:{...patch, last_ask:ask}};
    if(progressed) return quiet('saved');
    return handover({...ctx, ...patch}, L, {category:ctx.category||'patient', reason:'no_answer'}, 'handover_no_answer');
  }
  if(r.type==='reply'){ patch.last_ask=ask; patch.last_key=r.key; }
  // A question answered by the AI: the step's question may be asked once more afterwards.
  if(r.type==='pass' && r.answered){ patch.last_ask=''; }
  return {...r, patch};
}
function saharaDecideStep({text='', ctx={}, attachment='', attachmentUrl='', known=null, insurers=[], now=new Date(), pending=[], facts={}}={}){
  const c={...ctx};
  const stage=c.stage||'';
  const raw=String(text||'').trim();
  const lang=SAHARA_LANGS.includes(c.lang)?c.lang:'';

  // Red flag at any step (also before a language is chosen).
  if(saharaRedFlag(raw)){
    const l=lang||saharaDetectLang(raw);
    return {type:'emergency', lang:l, patch:{lang:l, stage:'handed_over'}, card:{category:c.category||'patient', reason:'emergency', priority:1}};
  }

  // Another business's auto-reply: never answered (no welcome menu back, no bot-to-bot loop).
  if(saharaIsAutoReply(raw)) return {type:'quiet', lang:lang||'en', reason:'auto_reply', patch:{}};

  // A language name / tap once the language is set: the same language is a duplicate of the tap
  // (nothing to say); another language repeats the open question in that language.
  if(stage && stage!=='lang'){
    const l=saharaLangChoice(raw);
    if(l){
      if(l===lang || !c.last_key) return {type:'quiet', lang:l, reason:'same_language', patch:l===lang?{}:{lang:l}};
      return {type:'reply', key:c.last_key, lang:l, relang:true, options:optionsFor(c.last_key, l, c), patch:{lang:l}};
    }
  }

  // A typed "reschedule" / "cancel my appointment" (no reminder waiting): straight to the team.
  const change=stage!=='handed_over' ? saharaChangeRequest(raw) : '';
  if(change){
    const L0=lang||saharaDetectLang(raw);
    return handover({...c, lang:L0, purpose:raw.slice(0,300)}, L0, {category:'patient', reason:change}, 'handover_change');
  }

  // 1. Greeting + language choice — only for a bare greeting. A first message that already says
  // what it is about is answered straight away in the language it is written in.
  if(!stage){
    const l=saharaLangChoice(raw);
    if(l) return toWho({...c, lang:l}, l);
    const L0=saharaDetectLang(raw, 'en');
    const first=firstAsk({...c, attachment:attachmentUrl||c.attachment||''}, raw, L0, attachment, known, facts);
    if(first) return first;
    const pre=saharaClassify(raw, {attachment});
    return {type:'reply', key:'greeting', lang:L0, options:SAHARA_LANG_OPTIONS,
      patch:{stage:'lang', pre:pre||'', first:pre?raw.slice(0,500):'', attachment:attachmentUrl||c.attachment||''}};
  }
  if(stage==='lang'){
    let l=saharaLangChoice(raw);
    if(!l){
      // Not a tap: their own writing picks the language, and the message is read as the first ask.
      l=saharaDetectLang(raw, 'en');
      const first=firstAsk({...c, attachment:attachmentUrl||c.attachment||''}, raw, l, attachment, known, facts);
      if(first) return first;
      return toWho({...c, lang:l}, l);
    }
    if(c.pre) return startCategory({...c, lang:l}, c.pre, l, c.first||'', known, facts);
    return toWho({...c, lang:l}, l);
  }
  const L=lang||'en';
  const att=attachmentUrl||c.attachment||'';

  // A question that came before any intake (stage 'q'): booking now → the patient steps; another
  // category → its path; anything else is answered by the AI again (no menu, no form).
  if(stage==='q'){
    const cat=saharaClassify(raw, {attachment});
    if(cat && cat!=='patient' && (!saharaIsQuestion(raw) || /^SAHARA_WHO:/.test(raw) || cat==='job' && facts.jobs_email))
      return startCategory({...c, attachment:att}, cat, L, raw, known, facts);
    if(saharaWantsToBook(raw) || /^SAHARA_WHO:patient$/.test(raw) || (saharaYes(raw) && !saharaIsQuestion(raw))){
      const r=startCategory({...c, attachment:att}, 'patient', L, raw, known, facts);
      const t=saharaParseTime(raw);
      return t ? {...r, patch:{...(r.patch||{}), pref_time:t}} : r;
    }
    return {type:'pass', lang:L, answered:true, patch:{}};
  }

  // Job seekers, HR and suppliers in the middle of the patient steps go to their own path (they are
  // never asked for "the patient's full name").
  if(/^p_(type|consent|name|dob|eid|file)$/.test(stage)){
    const cat=saharaClassify(raw, {attachment});
    if(['job','hr','business'].includes(cat) && (cat!=='hr' || !/sick ?leave/i.test(raw))) return startCategory({...c, attachment:att}, cat, L, raw, known, facts);
  }
  // A question at a step answers the question first; the step's question waits (asked once more).
  const questionFirst=/^(who|p_type|p_consent|p_file|p_name|p_dob|p_eid|l_name|l_id|l_type|n_name)$/.test(stage)
    && saharaIsQuestion(raw) && !saharaParseDob(raw, now) && !saharaParseEmiratesId(raw) && !saharaRedFlag(raw)
    && !saharaHandoverReason(raw) && saharaLangChoice(raw)==='';
  if(questionFirst){
    if(saharaQuestionTopic(raw)==='jobs' && facts.jobs_email) return startCategory({...c, attachment:att}, 'job', L, raw, known, facts);
    return {type:'pass', lang:L, answered:true, patch:{}};
  }

  // After a handover the staff closed (or handed back): patients carry on where they were,
  // everyone else is asked what they need again.
  if(stage==='closed' || stage==='handed_over'){
    if(c.category==='patient'){
      const r=saharaDecideStep({text, ctx:{...c, stage:'p_ready'}, attachment, attachmentUrl, known, insurers, now, pending, facts});
      return {...r, patch:{stage:'p_ready', ...(r.patch||{})}, reopened:true};
    }
    const cat=saharaClassify(raw, {attachment});
    if(cat) return startCategory({...c, attachment:att}, cat, L, raw, known, facts);
    if(saharaIsQuestion(raw)) return {type:'pass', lang:L, answered:true, patch:{stage:'q'}};
    return toWho(c, L);
  }

  // 2. Who is messaging.
  if(stage==='who'){
    if(raw==='SAHARA_ELSE' || saharaNorm(raw)===saharaNorm(SAHARA_TEXT[L].btn_else))
      return {type:'reply', key:'who_else', lang:L, options:saharaWhoOptions(L).filter(o=>o.value!=='SAHARA_WHO:patient'), patch:{}};
    const cat=saharaClassify(raw, {attachment});
    if(cat) return startCategory({...c, attachment:att}, cat, L, raw, known, facts);
    if(Number(c.unclear||0)>=1)
      return handover({...c}, L, {category:'other', reason:'not_understood'}, 'handover_unclear');
    return {type:'reply', key:'ask_unclear', lang:L, options:[{title:SAHARA_TEXT[L].btn_patient, value:'SAHARA_WHO:patient'},{title:SAHARA_TEXT[L].btn_else, value:'SAHARA_ELSE'}],
      patch:{unclear:Number(c.unclear||0)+1}};
  }

  // 2B. Lab / Reports.
  if(stage==='l_name'){
    const name=saharaParseName(raw);
    if(!name) return {type:'reply', key:'ask_name', lang:L, patch:{}};
    return {type:'reply', key:'lab_ask_id', lang:L, options:[{title:SAHARA_TEXT[L].btn_this_number, value:'SAHARA_THIS_NUMBER'}], patch:{name, stage:'l_id'}};
  }
  if(stage==='l_id'){
    let id=raw==='SAHARA_THIS_NUMBER'||saharaNorm(raw)===saharaNorm(SAHARA_TEXT[L].btn_this_number)?{mobile:'whatsapp', file_no:''}:saharaParseFileOrMobile(raw);
    if(!id) return {type:'reply', key:'lab_ask_id', lang:L, options:[{title:SAHARA_TEXT[L].btn_this_number, value:'SAHARA_THIS_NUMBER'}], patch:{}};
    const next={...c, ...id, stage:'l_type'};
    if(c.lab_type) return labHandover(next, L);
    return {type:'reply', key:'lab_ask_type', lang:L, options:saharaLabTypeOptions(L), patch:{...id, stage:'l_type'}};
  }
  if(stage==='l_type'){
    const lt=saharaLabType(raw);
    if(!lt) return {type:'reply', key:'lab_ask_type', lang:L, options:saharaLabTypeOptions(L), patch:{}};
    return labHandover({...c, lab_type:lt}, L);
  }

  // 2C. Non-patient.
  if(stage==='n_name'){
    const name=saharaParseName(raw);
    if(!name) return {type:'reply', key:'ask_name', lang:L, patch:{}};
    if(c.purpose) return npHandover({...c, name}, L);
    return {type:'reply', key:'np_ask_purpose', lang:L, patch:{name, stage:'n_purpose'}};
  }
  if(stage==='n_purpose'){
    if(!raw && !att) return {type:'reply', key:'np_ask_purpose', lang:L, patch:{}};
    return npHandover({...c, purpose:(raw||'(attachment)').slice(0,500), attachment:att}, L);
  }

  // 8. Handover rules from here on (patient path).
  const reason=saharaHandoverReason(raw);
  if(reason && stage!=='handed_over') return handover({...c, attachment:att}, L, {category:c.category||'patient', reason}, 'handover');
  // A lab / report or non-patient mention later in a patient chat goes to its own path.
  if(stage==='p_ready' || stage==='p_pay'){
    const cat=saharaClassify(raw, {attachment});
    if(cat==='lab' || (cat && cat!=='patient' && /^SAHARA_WHO:/.test(raw))) return startCategory({...c, attachment:att}, cat, L, raw, known, facts);
  }

  // 2A. Patient.
  if(stage==='p_type'){
    const pt=saharaPatientType(raw);
    if(pt==='existing') return {type:'reply', key:'ask_file', lang:L, patch:{patient:'existing', stage:'p_file'}};
    if(pt==='new') return {type:'reply', key:'consent', lang:L, options:saharaConsentOptions(L), patch:{patient:'new', stage:'p_consent'}};
    return {type:'reply', key:'ask_patient_type', lang:L, options:saharaPatientTypeOptions(L), patch:{}};
  }
  if(stage==='p_file'){
    const id=saharaParseFileOrMobile(raw);
    if(!id) return {type:'reply', key:'ask_file', lang:L, patch:{}};
    return {type:'reply', key:'ask_payment', lang:L, options:saharaPayOptions(L), patch:{...id, stage:'p_pay'}, save:'existing'};
  }
  if(stage==='p_consent'){
    if(saharaYes(raw)) return {type:'reply', key:'ask_full_name', lang:L, patch:{consent_at:now.toISOString(), stage:'p_name'}};
    if(saharaNo(raw)) return {type:'reply', key:'consent_declined', lang:L, patch:{consent_at:'', stage:'p_ready', consent:'declined'}};
    return {type:'reply', key:'consent', lang:L, options:saharaConsentOptions(L), patch:{}};
  }
  // Name, date of birth and Emirates ID are collected together: an answer is taken whatever
  // question it answers, a swipe-reply that corrects the name updates it, and nothing that was
  // already given is asked again.
  if(stage==='p_name' || stage==='p_dob' || stage==='p_eid') return saharaDetailsStep(c, raw, L, now, pending);
  if(stage==='p_pay'){
    const pay=saharaPayChoice(raw);
    if(pay==='cash') return {type:'reply', key:c.usual_doctor?'cash_ok_usual':'cash_ok', vars:{doctor:c.usual_doctor||''}, lang:L, patch:{payment:'cash', stage:'p_ready'}};
    if(pay==='insurance'){
      // "Insurance – Daman" in one go: read the insurer straight away.
      const hit=saharaMatchInsurance(raw, insurers);
      if(hit.length) return insuranceResult({...c, payment:'insurance'}, L, hit, att);
      return {type:'reply', key:'ask_insurance', lang:L, patch:{payment:'insurance', stage:'p_ins'}};
    }
    // A question instead of a choice: the AI answers it; the payment question waits.
    return {type:'pass', lang:L, patch:{}};
  }
  if(stage==='p_ins'){
    // A card photo: it goes to the team with the image (they verify the plan).
    if(attachment==='image' && att && !saharaMatchInsurance(raw, insurers).length)
      return handover({...c, attachment:att}, L, {category:'patient', reason:'insurance'}, 'handover_insurance');
    const hit=saharaMatchInsurance(raw, insurers);
    if(hit.length) return insuranceResult(c, L, hit, att);
    if(saharaPayChoice(raw)==='cash') return {type:'reply', key:c.usual_doctor?'cash_ok_usual':'cash_ok', vars:{doctor:c.usual_doctor||''}, lang:L, patch:{payment:'cash', stage:'p_ready'}};
    return handover({...c, attachment:att, insurer:raw.slice(0,120)}, L, {category:'patient', reason:'insurance'}, 'handover_insurance');
  }
  if(stage==='p_ready') return {type:'pass', lang:L, patch:{}};
  return {type:'pass', lang:L, patch:{}};
}

// The first real message (not a bare greeting): what it asks is handled straight away.
function firstAsk(c, raw, L, attachment, known, facts){
  const cat=saharaClassify(raw, {attachment});
  if(cat==='job' && facts.jobs_email) return startCategory(c, 'job', L, raw, known, facts);
  // Lab / reports go to the lab team (results are never discussed by the bot); a CV, HR or
  // supplier message that is not a question goes to its own path.
  if(cat==='lab' || (cat && cat!=='patient' && !QUESTION_SHAPE.test(raw))) return startCategory(c, cat, L, raw, known, facts);
  if(saharaIsQuestion(raw)) return {type:'pass', lang:L, answered:true, patch:{lang:L, stage:'q'}};
  if(cat){
    const r=startCategory(c, cat, L, raw, known, facts);
    const t=cat==='patient'?saharaParseTime(raw):'';
    return t ? {...r, patch:{...(r.patch||{}), pref_time:t}} : r;
  }
  return null;
}
// The buttons that go with a question key (to repeat it in another language).
function optionsFor(key, L, c={}){
  if(key==='who') return saharaWhoOptions(L);
  if(key==='ask_patient_type') return saharaPatientTypeOptions(L);
  if(key==='consent') return saharaConsentOptions(L);
  if(['ask_payment','registered','welcome_back','welcome_back_usual'].includes(key)) return saharaPayOptions(L);
  if(key==='lab_ask_type') return saharaLabTypeOptions(L);
  if(key==='lab_ask_id') return [{title:SAHARA_TEXT[L].btn_this_number, value:'SAHARA_THIS_NUMBER'}];
  if(key==='ask_unclear') return [{title:SAHARA_TEXT[L].btn_patient, value:'SAHARA_WHO:patient'},{title:SAHARA_TEXT[L].btn_else, value:'SAHARA_ELSE'}];
  return undefined;
}
function toWho(c, l){
  return {type:'reply', key:'who', lang:l, options:saharaWhoOptions(l), patch:{lang:l, stage:'who', unclear:0}};
}
function startCategory(c, cat, L, raw, known, facts={}){
  const base={lang:L, category:cat};
  // Job seekers: the clinic's jobs email, no form and no card in the team's queue.
  if(cat==='job' && String(facts?.jobs_email||'').trim())
    return {type:'reply', key:'job_email', vars:{email:String(facts.jobs_email).trim()}, lang:L, patch:{...base, stage:'closed'}};
  if(cat==='patient'){
    if(known && (known.name||known.file_no))
      return {type:'reply', key:known.last_doctor?'welcome_back_usual':'welcome_back', vars:{name:known.name||'', doctor:known.last_doctor||''}, lang:L, options:saharaPayOptions(L),
        patch:{...base, patient:'existing', name:known.name||c.name||'', file_no:known.file_no||'', usual_doctor:known.last_doctor||'', stage:'p_pay'}};
    return {type:'reply', key:'ask_patient_type', lang:L, options:saharaPatientTypeOptions(L), patch:{...base, stage:'p_type'}};
  }
  if(cat==='lab'){
    const lt=saharaLabType(raw);
    const next={...c, ...base, lab_type:lt||c.lab_type||''};
    if(!next.name) return {type:'reply', key:'lab_intro', lang:L, patch:{...base, lab_type:next.lab_type, stage:'l_name'}};
    return {type:'reply', key:'lab_ask_id', lang:L, options:[{title:SAHARA_TEXT[L].btn_this_number, value:'SAHARA_THIS_NUMBER'}], patch:{...base, lab_type:next.lab_type, stage:'l_id'}};
  }
  // Non-patient: the first message already says what it is about (unless it was only a tap).
  const purpose=raw && !/^SAHARA_/.test(raw) && saharaNorm(raw).split(' ').length>=3 ? raw.slice(0,500) : '';
  const next={...c, ...base, purpose:purpose||c.purpose||''};
  if(next.name) return next.purpose ? npHandover(next, L) : {type:'reply', key:'np_ask_purpose', lang:L, patch:{...base, stage:'n_purpose'}};
  return {type:'reply', key:'np_intro', lang:L, patch:{...base, purpose:next.purpose, stage:'n_name'}};
}
function labHandover(c, L){
  return handover(c, L, {category:'lab', reason:'lab', priority:c.lab_type==='result'?1:0}, 'lab_thanks');
}
function npHandover(c, L){
  return handover(c, L, {category:c.category||'other', reason:'non_patient'}, 'np_thanks');
}
function insuranceResult(c, L, rows, att){
  if(rows.some(r=>Number(r.preapproval_required)===1 || r.preapproval_required===true))
    return handover({...c, attachment:att, insurer:rows[0].provider_name||''}, L, {category:'patient', reason:'insurance'}, 'handover_insurance');
  return {type:'reply', key:'insurance_ok', lang:L, insurance:rows, patch:{payment:'insurance', insurer:rows[0].provider_name||'', stage:'p_ready'}};
}
function handover(c, L, card, key){
  return {type:'handover', key, lang:L, card:{priority:0, ...card}, patch:{...pick(c), stage:'handed_over', category:card.category||c.category||''}};
}
function pick(c){
  const out={};
  for(const k of ['name','file_no','mobile','lab_type','purpose','attachment','insurer']) if(c[k]!==undefined) out[k]=c[k];
  return out;
}

// What the patient is told for this step (deterministic copy; Malayalam / Hindi are localized by
// worker.js from the English text).
export function saharaText(key, lang='en', vars={}){
  const T=SAHARA_TEXT[lang]||SAHARA_TEXT.en;
  let s=T[key] ?? SAHARA_TEXT.en[key] ?? '';
  vars={...vars};
  if(vars.name_sep===undefined) vars.name_sep=String(vars.name||'').trim()?(lang==='ar'?'، ':', '):'';
  for(const [k,v] of Object.entries(vars||{})) s=s.split(`{${k}}`).join(String(v??''));
  return s.replace(/\s+,/g,',').replace(/ {2,}/g,' ').trim();
}

// Handover card fields from the state.
export function saharaCardSummary(ctx, card, history=[]){
  const lines=[];
  const cat=card.category||ctx.category||'other';
  lines.push(`Category: ${SAHARA_CATEGORY_LABELS[cat]||cat}`);
  lines.push(`Reason: ${SAHARA_REASON_LABELS[card.reason]||card.reason||'-'}`);
  if(ctx.name) lines.push(`Name: ${ctx.name}`);
  if(ctx.file_no) lines.push(`File no: ${ctx.file_no}`);
  if(ctx.mobile) lines.push(`Registered mobile: ${ctx.mobile==='whatsapp'?'this WhatsApp number':ctx.mobile}`);
  if(ctx.lab_type) lines.push(`Lab request: ${SAHARA_TEXT.en.lab_types[ctx.lab_type]||ctx.lab_type}`);
  if(ctx.purpose) lines.push(`Purpose: ${ctx.purpose}`);
  if(ctx.insurer) lines.push(`Insurance: ${ctx.insurer}`);
  if(ctx.payment) lines.push(`Payment: ${ctx.payment}`);
  if(ctx.pref_time) lines.push(`Preferred time: ${ctx.pref_time}`);
  if(ctx.attachment) lines.push(`Attachment: ${ctx.attachment}`);
  const recent=(history||[]).filter(h=>h && h.role==='user' && String(h.content||'').trim()).slice(-4).map(h=>String(h.content).trim().slice(0,160));
  if(recent.length) lines.push(`Recent messages: ${recent.join(' | ')}`);
  return lines.join('\n');
}
export function saharaCardLabels(card){
  const labels=['human-requested', `sahara-${card.category||'other'}`];
  if(card.priority) labels.push('priority');
  if(card.reason==='emergency') labels.push('urgent');
  return labels;
}

// The rating after a visit: 1–5 → 'high' (4–5, review link) | 'low' (1–3, complaint card) | ''.
export function saharaRating(text){
  const m=String(text||'').trim().match(/^(?:SAHARA_RATE:)?([1-5])(?:\s*(?:\/\s*5|stars?|⭐+))?$/i);
  if(!m) return null;
  const n=Number(m[1]);
  return {n, band:n>=4?'high':'low'};
}
export function saharaRatingOptions(){
  return [1,2,3,4,5].map(n=>({title:`${'⭐'.repeat(n)} ${n}`, value:`SAHARA_RATE:${n}`}));
}

// The extra AI rules for Sahara chats (appended to the Healthcare system prompt).
export function saharaPromptRules(lang='en', facts={}){
  const hours=facts.office_open&&facts.office_close?` The clinic is open ${saharaFormatTime(facts.office_open)} – ${saharaFormatTime(facts.office_close)}.`:'';
  const jobs=String(facts.jobs_email||'').trim()?` Job seekers: ask them to email their CV to ${String(facts.jobs_email).trim()} (never ask a job seeker for patient details).`:'';
  return `\n\nSAHARA MEDICAL CENTRE STYLE: You are Sahara Medical Centre's AI assistant on WhatsApp. Reply short and warm, like a kind receptionist, in the patient's language and style — ${SAHARA_LANG_NAMES[lang]||'English'} unless they write otherwise; mirror Manglish (Malayalam in English letters) or Arabizi (Arabic in English letters) when they use it. Answer off-menu questions naturally (parking, location, hours, wait time, payment methods, general services) using ONLY the clinic data above, then guide back to the goal, e.g. "Shall I book that for you?". Remember what the patient already told you and never ask for the same detail twice. If the answer is not in the data, reply exactly that you will check with the team ("Let me check with our team") — never guess. Never give medical advice, a diagnosis, medicine names or dosages, or any opinion on reports or results. Never share, send or interpret lab reports or values. Never mention offers or discounts. Map a visit reason to a department only, without suggesting what the condition is. ANSWER THE QUESTION FIRST: when the patient asks about fees, doctor timings, services, sick leave, location, parking, insurance or jobs, give the answer from the data in one or two lines before anything else — never reply to a question with only a booking link or a menu. Ask for name, date of birth or Emirates ID only when the patient is actually booking. Never ask the same question twice. Reschedule or cancel requests go to the team (say so). Never use sales language (no "convinced", no offers, no upselling a package or check-up the patient did not ask about).${hours}${jobs}`;
}
export function saharaNotInDataReply(text){
  return /let me check with our team|check with (our|the) team|not (verified|available in (our|the) (data|records))/i.test(String(text||''));
}

// ── Patient journey after booking ────────────────────────────────────────────────────────────
// The 24 h / 2 h reminders (Confirm / Reschedule / Cancel), the "we missed you" message after a
// no-show (Book / Not now) and the follow-up review reminder (Book / Not now). A button carries
// what it is about: SAHARA_APPT:<kind>:<action>:<id> (id = the appointment, or the follow-up for
// kind 'followup'). A typed answer ("confirm", "cancel", "نعم") counts only while one of these
// messages is waiting for an answer (ctx.journey = {kind, id, at}), for 48 hours, and only when
// the patient is not in the middle of another step.
export const SAHARA_JOURNEY_KINDS=['reminder','noshow','followup','recall'];
const JOURNEY_ACTIONS={reminder:['confirm','reschedule','cancel'], noshow:['book','no'], followup:['book','no'], recall:['book','no','stop']};
export const SAHARA_JOURNEY_TTL_MS=48*3600000;
const JOURNEY_FREE_STAGES=['','closed','p_ready'];
export function saharaJourneyOptions(kind, id, lang='en'){
  const b=(SAHARA_TEXT[lang]||SAHARA_TEXT.en).journey_btn||SAHARA_TEXT.en.journey_btn;
  return (JOURNEY_ACTIONS[kind]||[]).map(a=>({title:b[a]||SAHARA_TEXT.en.journey_btn[a], value:`SAHARA_APPT:${kind}:${a}:${Number(id)}`}));
}
const TYPED={
  confirm:/^(confirm|confirmed|yes|yes i will come|i will come|i ll come|i will be there|ok|okay|coming|sure|نعم|أكيد|اكيد|تأكيد|تاكيد|سآتي|سوف آتي|ശരി|അതെ|വരാം|हाँ|हां|ठीक है|आऊंगा|आऊँगा)$/,
  reschedule:/^(reschedule|change|change time|change the time|change date|change the date|another time|another day|different time|postpone|تغيير|تأجيل|موعد آخر|മാറ്റണം|സമയം മാറ്റണം|बदलें|समय बदलें|दूसरा समय)$/,
  cancel:/^(cancel|cancel it|cancel appointment|cancel the appointment|cancel my appointment|i can t come|i cannot come|cannot come|can t come|can t make it|إلغاء|الغاء|ألغي|الغي|റദ്ദാക്കുക|റദ്ദാക്കണം|रद्द|रद्द करें|कैंसिल)$/,
  book:/^(book|book now|yes|yes please|rebook|book again|book it|ok|okay|sure|نعم|احجز|حجز|ശരി|അതെ|बुक|हाँ|हां)$/,
  no:/^(no|no thanks|no thank you|not now|later|maybe later|لا|لا شكرا|ليس الآن|ഇല്ല|പിന്നീട്|नहीं|बाद में)$/,
  stop:/^(stop|stop it|unsubscribe|opt out|stop messages|stop these|don t message me|إيقاف|أوقف|اوقف|توقف|നിർത്തുക|ഇനി വേണ്ട|बंद|बंद करें|मत भेजें)$/,
};
// A button tap or a typed answer to a waiting journey message → {kind, action, id}, else null.
export function saharaJourneyReply(text, ctx={}, now=new Date()){
  const raw=String(text||'').trim();
  const m=raw.match(/^SAHARA_APPT:(reminder|noshow|followup|recall):(confirm|reschedule|cancel|book|no|stop):(\d+)$/);
  if(m) return (JOURNEY_ACTIONS[m[1]]||[]).includes(m[2])?{kind:m[1], action:m[2], id:Number(m[3])}:null;
  const j=ctx?.journey;
  if(!j || !SAHARA_JOURNEY_KINDS.includes(j.kind) || !Number(j.id)) return null;
  const at=Date.parse(j.at||'');
  if(!Number.isFinite(at) || now.getTime()-at>SAHARA_JOURNEY_TTL_MS) return null;
  if(!JOURNEY_FREE_STAGES.includes(ctx.stage||'')) return null;
  const t=saharaNorm(raw).replace(/'/g,' ');
  for(const a of JOURNEY_ACTIONS[j.kind]) if(TYPED[a].test(t)) return {kind:j.kind, action:a, id:Number(j.id)};
  return null;
}
// Before a reminder goes out: never for a booking the patient requested themselves (WhatsApp,
// website, form) that staff have not confirmed yet — its doctor and time are not settled — nor for
// a time outside opening hours, nor when the same patient has another booking at the same date and
// time (two reminders for one slot with two doctors). siblings: the patient's other appointments on
// that date. Returns the reason it must not be sent ('' = send).
export const SAHARA_SELF_BOOKED_SOURCES=['whatsapp','public','form','website','chat'];
export function saharaReminderBlock(row={}, siblings=[], settings={}){
  const status=String(row.status||'');
  if(status!=='confirmed' && (status!=='requested' || SAHARA_SELF_BOOKED_SOURCES.includes(String(row.source||'')))) return 'not_confirmed';
  const m=/^(\d{1,2}):(\d{2})/.exec(String(row.start_time||''));
  if(!m) return 'no_time';
  const toMin=v=>{ const x=/^(\d{1,2}):(\d{2})$/.exec(String(v||'')); return x?(+x[1])*60+(+x[2]):null; };
  const open=toMin(settings.office_open||'08:00'), close=toMin(settings.office_close||'23:00'), at=(+m[1])*60+(+m[2]);
  if(open!==null && close!==null && close>open && (at<open || at>=close)) return 'outside_hours';
  const slot=String(row.start_time).slice(0,5);
  const clash=(siblings||[]).filter(x=>x && Number(x.id)!==Number(row.id) && !['cancelled','no_show'].includes(String(x.status||''))
    && String(x.appointment_date||'')===String(row.appointment_date||'') && String(x.start_time||'').slice(0,5)===slot);
  if(clash.length) return 'duplicate_slot';
  return '';
}
export const SAHARA_REMINDER_BLOCK_LABELS={
  not_confirmed:'Reminder not sent: the appointment is not confirmed yet',
  no_time:'Reminder not sent: the appointment has no time',
  outside_hours:'Reminder not sent: the time is outside opening hours — check the booking',
  duplicate_slot:'Reminder not sent: the patient has two bookings at the same time — keep one',
};

// " with Dr Asha (Dental check-up)" in the patient's language, for the journey texts.
export function saharaApptDetail(row={}, lang='en'){
  const doctor=String(row.doctor_name||'').trim(), service=String(row.service_name||'').trim();
  let s='';
  if(lang==='ml' || lang==='hi'){
    const parts=[doctor, service].filter(Boolean);
    return parts.length?` (${parts.join(', ')})`:'';
  }
  if(doctor) s+=lang==='ar'?` مع ${doctor}`:` with ${doctor}`;
  if(service) s+=` (${service})`;
  return s;
}
// "2026-10-07" → "Wed, 7 Oct 2026" (English) or the patient's own language and script;
// "14:30" → "2:30 PM". Unparseable values pass through as they are.
const SAHARA_LOCALE={ar:'ar-AE', ml:'ml-IN', hi:'hi-IN'};
export function saharaFormatDate(date, lang='en'){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date||''));
  if(!m) return String(date||'');
  const d=new Date(Date.UTC(+m[1], +m[2]-1, +m[3]));
  if(SAHARA_LOCALE[lang]){
    try{ return new Intl.DateTimeFormat(SAHARA_LOCALE[lang], {weekday:'short', day:'numeric', month:'short', year:'numeric', timeZone:'UTC', numberingSystem:'latn'}).format(d); }catch(e){}
  }
  return `${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getUTCDay()]}, ${+m[3]} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2]-1]} ${m[1]}`;
}
export function saharaFormatTime(time, lang='en'){
  const m=/^(\d{1,2}):(\d{2})/.exec(String(time||''));
  if(!m) return String(time||'');
  const h=+m[1];
  if(SAHARA_LOCALE[lang]){
    try{ return new Intl.DateTimeFormat(SAHARA_LOCALE[lang], {hour:'numeric', minute:'2-digit', hour12:true, timeZone:'UTC', numberingSystem:'latn'}).format(new Date(Date.UTC(2000,0,1,h,+m[2]))); }catch(e){}
  }
  return `${h%12||12}:${m[2]} ${h<12?'AM':'PM'}`;
}
// Every message of the flow is written out in this language (no machine translation needed).
export function saharaHasCopy(lang){ return !!SAHARA_TEXT[lang]; }
// Two phone numbers are the same patient when their last 9 digits match (with / without 971, 0).
export function saharaSamePhone(a, b){
  const x=String(a||'').replace(/\D/g,''), y=String(b||'').replace(/\D/g,'');
  if(!x || !y) return false;
  return x.slice(-9)===y.slice(-9);
}
// Template parameters may not hold new lines, tabs or 4+ spaces in a row (WhatsApp rule).
export function saharaTemplateParam(text){
  return String(text||'').replace(/[\r\n\t]+/g,' ').replace(/ {2,}/g,' ').trim().slice(0,1000);
}

// ── Copy ─────────────────────────────────────────────────────────────────────────────────────
export const SAHARA_TEXT={
  en:{
    greeting:"Hello and welcome to Sahara Medical Centre 👋\nI'm Sahara's AI assistant. Please choose your language:",
    who:'How can we help you today?',
    who_options:{patient:'Patient / Appointment', lab:'Lab Test / Reports', job:'Job / CV', hr:'HR / Staff matter', business:'Supplier / Business', other:'Other'},
    who_else:'Sure — what is it about?',
    ask_unclear:'Are you a patient, or contacting us for something else?',
    btn_patient:'I am a patient', btn_else:'Something else',
    ask_patient_type:'Are you a new patient, or have you visited Sahara before?',
    btn_new:'New patient', btn_existing:'Existing patient',
    welcome_back:'Welcome back{name_sep}{name} 😊 We found your record. Will you pay by cash or insurance?',
    ask_file:'Please share your file number or the mobile number registered with us.',
    consent:'Before I save your details: Sahara Medical Centre will store your name, date of birth and Emirates ID to manage your appointments, on UAE-hosted systems. Do you agree?',
    btn_agree:'I agree', btn_decline:'No, thanks',
    consent_declined:"No problem — I won't save any details. I can still answer your questions, and our reception can book for you at the clinic or by phone.",
    ask_full_name:'Thank you. What is the patient\'s full name?',
    ask_full_name_again:'Sorry, I did not catch the name. What is the patient\'s full name? (for example Ali Imran)',
    ask_name_next:'What is the patient\'s full name?',
    ask_dob_example:'Please send the date of birth as day/month/year, for example 14/03/1990.',
    name_updated:'Got it, I have updated the name to {name}.',
    noted_time:'Noted: {time}. Our team will confirm the time when booking.',
    ask_dob:'And the date of birth? (for example 14/03/1990)',
    ask_dob_again:'Sorry, I could not read that date. Please send it like 14/03/1990.',
    ask_eid:'Please share the Emirates ID number (784-XXXX-XXXXXXX-X).',
    ask_eid_again:'That does not look like an Emirates ID. It has 15 digits and starts with 784 — for example 784-1990-1234567-1.',
    registered:"Thank you, you're registered ✅ Will you pay by cash or insurance?",
    ask_payment:'Will you pay by cash or insurance?',
    btn_cash:'Cash / Card', btn_insurance:'Insurance',
    cash_ok:'Great. Which department or doctor would you like to see? You can also tell me the reason for your visit.',
    ask_insurance:'Please send a clear photo of the front of your insurance card, or type your insurance company and plan.',
    ins_accepted:'Good news — we accept this insurance:', ins_covered:'Covers',
    ins_estimate_note:'Your exact copay is confirmed at reception. Which department or doctor would you like to see?',
    insurance_ok:'',
    handover_insurance:'Thank you. Our team will check your insurance{and_approval} and get back to you here {eta}.',
    lab_intro:'Sure, our lab team will help you. May I have the patient\'s full name?',
    lab_ask_id:'Please share the file number or the mobile number registered with us.',
    btn_this_number:'Use this number',
    lab_ask_type:'What do you need help with?',
    lab_types:{status:'Report status / collect', booking:'Book a lab test', home:'Home sample collection', result:'Question about a result'},
    lab_thanks:'Thank you, our lab team will assist you shortly {eta}.',
    np_intro:'Sure. May I have your name, please?',
    np_ask_purpose:'Please tell us briefly what it is about. You can attach a file (CV, proposal) too.',
    np_thanks:"Passed to our team — they'll reply here {eta}.",
    job_email:'Thank you for your interest in working with Sahara Medical Centre 🙏 Please email your CV to {email} with the position you are applying for. Our HR team reviews every application.',
    handover_change:'Sure — I have passed this to our front desk with your details. They will message you here {eta} to sort out your appointment.',
    ask_name:'May I have your full name, please?',
    handover_no_answer:'Thank you 🙏 A member of our team will continue with you here {eta}.',
    handover:'Connecting you to our team 🙏 Someone will reply here {eta}.',
    handover_unclear:"Sorry, I didn't quite catch that. Connecting you to our team — someone will reply here {eta}.",
    emergency:'⚠️ This may need urgent medical care. Please call 998 (Ambulance) now or go to the nearest Emergency Room. Do not wait for a reply here.\n\nOur team has been alerted.',
    eta_soon:'as soon as someone at our front desk is free (we are open until {close})', eta_morning:'first thing in the morning (we are closed now)',
    rating_ask:'Thank you for visiting Sahara Medical Centre today 🙏 How was your experience? Please rate us from 1 to 5.',
    rating_high:'Thank you so much! 😊 It would mean a lot if you shared it on Google: {link}',
    rating_high_nolink:'Thank you so much! 😊 We are glad you had a good visit.',
    rating_low:"We're sorry it wasn't better. Our team will contact you to make it right.",
    journey_btn:{confirm:'✅ Confirm', reschedule:'🔁 Reschedule', cancel:'❌ Cancel', book:'📅 Book now', no:'Not now', stop:'🔕 Stop these'},
    welcome_back_usual:'Welcome back{name_sep}{name} 😊 Last time you saw {doctor}. Will you pay by cash or insurance?',
    cash_ok_usual:'Great. Would you like to see {doctor} again, or someone else? You can also tell me the reason for your visit.',
    recall:"Hi{name_sep}{name} 👋 It's been a while since your last visit to Sahara Medical Centre{detail}.{note} Would you like to book a check-up?",
    recall_stopped:"Done — we won't send you these reminders any more. You can still message us here anytime 🙏",
    reminder_24h:'Hi{name_sep}{name} 👋 A reminder of your appointment at Sahara Medical Centre tomorrow, {date} at {time}{detail}. Will you be able to come?',
    reminder_2h:'Hi{name_sep}{name}, your appointment at Sahara Medical Centre is today at {time}{detail}. Please arrive 10 minutes early with your Emirates ID and insurance card. Can you still make it?',
    appt_confirmed:'Thank you, your appointment is confirmed ✅ See you on {date} at {time}. Please bring your Emirates ID and insurance card.',
    appt_cancelled:'Your appointment on {date} at {time} is cancelled. If you would like another time, just tell me the day that suits you.',
    appt_reschedule:'Sure — our team will find you a new time and message you here {eta}. Your current appointment stays booked until then.',
    appt_gone:"That appointment has already been changed or closed. Tell me what you need and I'll help, or our team will.",
    noshow:'Hi{name_sep}{name}, we missed you at your appointment today at {time}{detail}. We hope all is well 🙏 Would you like to book another time?',
    followup:"Hi{name_sep}{name} 👋 It's time for your follow-up review at Sahara Medical Centre{detail}.{note} Would you like to book it now?",
    book_yes:'Great 😊 Which day and time suit you? You can also tell me the doctor or department.',
    book_no:'No problem. Whenever you are ready, just message us here. Take care 🙏',
    lab_ready:"Hi{name_sep}{name}, your lab report is ready ✅ {pickup} For your privacy we don't share results on WhatsApp — your doctor will go through them with you.",
    lab_pickup:'You can collect it from reception.',
    and_approval:'(and any pre-approval)', emergency_contact:'Emergency contact',
  },
  ar:{
    greeting:'مرحباً بكم في مركز صحارى الطبي 👋\nأنا المساعد الذكي لمركز صحارى. يرجى اختيار اللغة:',
    who:'كيف يمكننا مساعدتك اليوم؟',
    who_options:{patient:'مريض / موعد', lab:'تحاليل / تقارير', job:'وظيفة / سيرة ذاتية', hr:'شؤون الموظفين', business:'مورد / أعمال', other:'أخرى'},
    who_else:'بالتأكيد — ما الموضوع؟',
    ask_unclear:'هل أنت مريض، أم تتواصل معنا لأمر آخر؟',
    btn_patient:'أنا مريض', btn_else:'أمر آخر',
    ask_patient_type:'هل أنت مريض جديد، أم زرت مركز صحارى من قبل؟',
    btn_new:'مريض جديد', btn_existing:'مريض مسجل',
    welcome_back:'أهلاً بعودتك{name_sep}{name} 😊 وجدنا ملفك. هل الدفع نقداً أم عن طريق التأمين؟',
    ask_file:'يرجى إرسال رقم الملف أو رقم الجوال المسجل لدينا.',
    consent:'قبل حفظ بياناتك: سيحفظ مركز صحارى الطبي اسمك وتاريخ ميلادك ورقم الهوية الإماراتية لإدارة مواعيدك، على أنظمة مستضافة في الإمارات. هل توافق؟',
    btn_agree:'أوافق', btn_decline:'لا، شكراً',
    consent_declined:'لا مشكلة — لن أحفظ أي بيانات. يمكنني الإجابة عن أسئلتك، ويمكن للاستقبال الحجز لك في المركز أو بالهاتف.',
    ask_full_name:'شكراً. ما الاسم الكامل للمريض؟',
    ask_full_name_again:'عذراً، لم أفهم الاسم. ما الاسم الكامل للمريض؟',
    ask_name_next:'ما الاسم الكامل للمريض؟',
    ask_dob_example:'يرجى إرسال تاريخ الميلاد بصيغة يوم/شهر/سنة، مثال 14/03/1990.',
    name_updated:'تم، قمت بتحديث الاسم إلى {name}.',
    noted_time:'تم تسجيل الوقت: {time}. سيؤكد فريقنا الموعد عند الحجز.',
    ask_dob:'وتاريخ الميلاد؟ (مثال 14/03/1990)',
    ask_dob_again:'عذراً، لم أتمكن من قراءة التاريخ. يرجى إرساله بهذا الشكل 14/03/1990.',
    ask_eid:'يرجى إرسال رقم الهوية الإماراتية (784-XXXX-XXXXXXX-X).',
    ask_eid_again:'هذا لا يبدو رقم هوية إماراتية. يتكون من 15 رقماً ويبدأ بـ 784 — مثال 784-1990-1234567-1.',
    registered:'شكراً، تم تسجيلك ✅ هل الدفع نقداً أم عن طريق التأمين؟',
    ask_payment:'هل الدفع نقداً أم عن طريق التأمين؟',
    btn_cash:'نقداً / بطاقة', btn_insurance:'تأمين',
    cash_ok:'ممتاز. أي قسم أو طبيب تود زيارته؟ يمكنك أيضاً إخباري بسبب الزيارة.',
    ask_insurance:'يرجى إرسال صورة واضحة لوجه بطاقة التأمين، أو كتابة اسم شركة التأمين والخطة.',
    ins_accepted:'خبر جيد — نقبل هذا التأمين:', ins_covered:'يشمل',
    ins_estimate_note:'يتم تأكيد نسبة التحمل في الاستقبال. أي قسم أو طبيب تود زيارته؟',
    insurance_ok:'',
    handover_insurance:'شكراً. سيتحقق فريقنا من تأمينك{and_approval} ويرد عليك هنا {eta}.',
    lab_intro:'بالتأكيد، سيساعدك فريق المختبر. ما الاسم الكامل للمريض؟',
    lab_ask_id:'يرجى إرسال رقم الملف أو رقم الجوال المسجل لدينا.',
    btn_this_number:'استخدم هذا الرقم',
    lab_ask_type:'بماذا يمكننا مساعدتك؟',
    lab_types:{status:'حالة التقرير / استلام', booking:'حجز تحليل', home:'سحب عينة من المنزل', result:'سؤال عن نتيجة'},
    lab_thanks:'شكراً لك، سيساعدك فريق المختبر قريباً {eta}.',
    np_intro:'بالتأكيد. ما اسمك من فضلك؟',
    np_ask_purpose:'يرجى إخبارنا باختصار عن الموضوع. يمكنك إرفاق ملف (سيرة ذاتية، عرض).',
    np_thanks:'تم تحويل طلبك إلى فريقنا — سيردون عليك هنا {eta}.',
    job_email:'شكراً لاهتمامك بالعمل في مركز صحارى الطبي 🙏 يرجى إرسال سيرتك الذاتية إلى {email} مع ذكر الوظيفة المطلوبة. يراجع فريق الموارد البشرية كل الطلبات.',
    handover_change:'بالتأكيد — حوّلت طلبك مع بياناتك إلى الاستقبال. سيراسلونك هنا {eta} لترتيب موعدك.',
    ask_name:'ما اسمك الكامل من فضلك؟',
    handover_no_answer:'شكراً 🙏 سيكمل معك أحد أعضاء فريقنا هنا {eta}.',
    handover:'جارٍ تحويلك إلى فريقنا 🙏 سيرد عليك أحدهم هنا {eta}.',
    handover_unclear:'عذراً، لم أفهم تماماً. جارٍ تحويلك إلى فريقنا — سيرد عليك أحدهم هنا {eta}.',
    emergency:'⚠️ قد تحتاج هذه الحالة إلى رعاية طبية عاجلة. يرجى الاتصال بالإسعاف 998 الآن أو التوجه إلى أقرب قسم طوارئ. لا تنتظر الرد هنا.\n\nتم تنبيه فريقنا.',
    eta_soon:'في أقرب وقت يتفرغ فيه أحد موظفي الاستقبال (نعمل حتى {close})', eta_morning:'صباح الغد أول شيء (نحن مغلقون الآن)',
    rating_ask:'شكراً لزيارتك مركز صحارى الطبي اليوم 🙏 كيف كانت تجربتك؟ يرجى التقييم من 1 إلى 5.',
    rating_high:'شكراً جزيلاً! 😊 يسعدنا أن تشاركنا تقييمك على جوجل: {link}',
    rating_high_nolink:'شكراً جزيلاً! 😊 يسعدنا أن زيارتك كانت جيدة.',
    rating_low:'نأسف لأن التجربة لم تكن أفضل. سيتواصل معك فريقنا لتصحيح ذلك.',
    journey_btn:{confirm:'✅ تأكيد', reschedule:'🔁 تغيير الموعد', cancel:'❌ إلغاء', book:'📅 احجز الآن', no:'ليس الآن', stop:'🔕 أوقف التذكير'},
    welcome_back_usual:'أهلاً بعودتك{name_sep}{name} 😊 في المرة السابقة زرت {doctor}. هل الدفع نقداً أم عن طريق التأمين؟',
    cash_ok_usual:'ممتاز. هل تود زيارة {doctor} مرة أخرى، أم طبيب آخر؟ يمكنك أيضاً إخباري بسبب الزيارة.',
    recall:'مرحباً{name_sep}{name} 👋 مضى بعض الوقت منذ زيارتك الأخيرة لمركز صحارى الطبي{detail}.{note} هل تود حجز موعد للفحص؟',
    recall_stopped:'تم — لن نرسل لك هذه التذكيرات بعد الآن. يمكنك مراسلتنا هنا في أي وقت 🙏',
    reminder_24h:'مرحباً{name_sep}{name} 👋 تذكير بموعدك في مركز صحارى الطبي غداً، {date} الساعة {time}{detail}. هل ستتمكن من الحضور؟',
    reminder_2h:'مرحباً{name_sep}{name}، موعدك في مركز صحارى الطبي اليوم الساعة {time}{detail}. يرجى الحضور قبل 10 دقائق مع الهوية الإماراتية وبطاقة التأمين. هل ما زلت قادراً على الحضور؟',
    appt_confirmed:'شكراً لك، تم تأكيد موعدك ✅ نراك يوم {date} الساعة {time}. يرجى إحضار الهوية الإماراتية وبطاقة التأمين.',
    appt_cancelled:'تم إلغاء موعدك يوم {date} الساعة {time}. إذا رغبت بموعد آخر، أخبرني باليوم المناسب لك.',
    appt_reschedule:'بالتأكيد — سيجد لك فريقنا موعداً جديداً ويراسلك هنا {eta}. يبقى موعدك الحالي محجوزاً حتى ذلك الحين.',
    appt_gone:'تم تغيير هذا الموعد أو إغلاقه بالفعل. أخبرني بما تحتاجه وسأساعدك، أو سيساعدك فريقنا.',
    noshow:'مرحباً{name_sep}{name}، افتقدناك في موعدك اليوم الساعة {time}{detail}. نتمنى أن تكون بخير 🙏 هل تود حجز موعد آخر؟',
    followup:'مرحباً{name_sep}{name} 👋 حان وقت مراجعة المتابعة في مركز صحارى الطبي{detail}.{note} هل تود الحجز الآن؟',
    book_yes:'رائع 😊 ما اليوم والوقت المناسبان لك؟ يمكنك أيضاً إخباري بالطبيب أو القسم.',
    book_no:'لا مشكلة. متى ما كنت جاهزاً، راسلنا هنا. نتمنى لك الصحة 🙏',
    lab_ready:'مرحباً{name_sep}{name}، تقرير المختبر الخاص بك جاهز ✅ {pickup} حفاظاً على خصوصيتك لا نشارك النتائج عبر واتساب — سيشرحها لك طبيبك.',
    lab_pickup:'يمكنك استلامه من الاستقبال.',
    and_approval:'والموافقة المسبقة إن لزم', emergency_contact:'رقم الطوارئ',
  },
  // Malayalam and Hindi are written out too, so nothing patients read in the flow is machine
  // translated — above all the consent and emergency messages.
  ml:{
    greeting:'നമസ്കാരം, സഹാറ മെഡിക്കൽ സെന്ററിലേക്ക് സ്വാഗതം 👋\nഞാൻ സഹാറയുടെ AI അസിസ്റ്റന്റ് ആണ്. ദയവായി ഭാഷ തിരഞ്ഞെടുക്കുക:',
    who:'ഇന്ന് ഞങ്ങൾ എങ്ങനെ സഹായിക്കണം?',
    who_options:{patient:'രോഗി / അപ്പോയിന്റ്മെന്റ്', lab:'ലാബ് / റിപ്പോർട്ട്', job:'ജോലി / CV', hr:'HR / സ്റ്റാഫ് കാര്യം', business:'സപ്ലയർ / ബിസിനസ്', other:'മറ്റുള്ളവ'},
    who_else:'ശരി — എന്തിനെക്കുറിച്ചാണ്?',
    ask_unclear:'നിങ്ങൾ രോഗിയാണോ, അതോ മറ്റെന്തെങ്കിലും കാര്യത്തിനാണോ ബന്ധപ്പെടുന്നത്?',
    btn_patient:'ഞാൻ രോഗിയാണ്', btn_else:'മറ്റൊരു കാര്യം',
    ask_patient_type:'നിങ്ങൾ പുതിയ രോഗിയാണോ, അതോ മുമ്പ് സഹാറയിൽ വന്നിട്ടുണ്ടോ?',
    btn_new:'പുതിയ രോഗി', btn_existing:'മുമ്പ് വന്നിട്ടുണ്ട്',
    welcome_back:'വീണ്ടും സ്വാഗതം{name_sep}{name} 😊 നിങ്ങളുടെ റെക്കോർഡ് കണ്ടെത്തി. പണമായാണോ ഇൻഷുറൻസ് വഴിയാണോ പേയ്മെന്റ്?',
    ask_file:'നിങ്ങളുടെ ഫയൽ നമ്പർ, അല്ലെങ്കിൽ ഞങ്ങളുടെ പക്കൽ രജിസ്റ്റർ ചെയ്ത മൊബൈൽ നമ്പർ അയക്കുക.',
    consent:'നിങ്ങളുടെ വിവരങ്ങൾ സേവ് ചെയ്യുന്നതിന് മുമ്പ്: അപ്പോയിന്റ്മെന്റുകൾ കൈകാര്യം ചെയ്യാൻ സഹാറ മെഡിക്കൽ സെന്റർ നിങ്ങളുടെ പേര്, ജനനത്തീയതി, എമിറേറ്റ്സ് ഐഡി എന്നിവ UAE-യിലെ സിസ്റ്റങ്ങളിൽ സൂക്ഷിക്കും. നിങ്ങൾ സമ്മതിക്കുന്നുണ്ടോ?',
    btn_agree:'ഞാൻ സമ്മതിക്കുന്നു', btn_decline:'വേണ്ട, നന്ദി',
    consent_declined:'കുഴപ്പമില്ല — ഒരു വിവരവും സേവ് ചെയ്യില്ല. നിങ്ങളുടെ ചോദ്യങ്ങൾക്ക് ഇപ്പോഴും ഉത്തരം നൽകാം; ക്ലിനിക്കിലോ ഫോണിലോ ഞങ്ങളുടെ റിസപ്ഷൻ നിങ്ങൾക്കായി ബുക്ക് ചെയ്യും.',
    ask_full_name:'നന്ദി. രോഗിയുടെ മുഴുവൻ പേര് എന്താണ്?',
    ask_full_name_again:'ക്ഷമിക്കണം, പേര് മനസ്സിലായില്ല. രോഗിയുടെ മുഴുവൻ പേര് എന്താണ്?',
    ask_name_next:'രോഗിയുടെ മുഴുവൻ പേര് എന്താണ്?',
    ask_dob_example:'ജനനത്തീയതി ദിവസം/മാസം/വർഷം എന്ന രീതിയിൽ അയക്കുക, ഉദാഹരണത്തിന് 14/03/1990.',
    name_updated:'ശരി, പേര് {name} എന്ന് മാറ്റി.',
    noted_time:'സമയം കുറിച്ചു: {time}. ബുക്ക് ചെയ്യുമ്പോൾ ഞങ്ങളുടെ ടീം സമയം ഉറപ്പിക്കും.',
    ask_dob:'ജനനത്തീയതി? (ഉദാഹരണത്തിന് 14/03/1990)',
    ask_dob_again:'ക്ഷമിക്കണം, ആ തീയതി മനസ്സിലായില്ല. 14/03/1990 എന്ന രീതിയിൽ അയക്കുക.',
    ask_eid:'എമിറേറ്റ്സ് ഐഡി നമ്പർ അയക്കുക (784-XXXX-XXXXXXX-X).',
    ask_eid_again:'ഇത് എമിറേറ്റ്സ് ഐഡി പോലെ തോന്നുന്നില്ല. അതിൽ 784-ൽ തുടങ്ങുന്ന 15 അക്കങ്ങളുണ്ട് — ഉദാഹരണത്തിന് 784-1990-1234567-1.',
    registered:'നന്ദി, നിങ്ങളുടെ രജിസ്ട്രേഷൻ പൂർത്തിയായി ✅ പണമായാണോ ഇൻഷുറൻസ് വഴിയാണോ പേയ്മെന്റ്?',
    ask_payment:'പണമായാണോ ഇൻഷുറൻസ് വഴിയാണോ പേയ്മെന്റ്?',
    btn_cash:'പണം / കാർഡ്', btn_insurance:'ഇൻഷുറൻസ്',
    cash_ok:'ശരി. ഏത് ഡിപ്പാർട്ട്മെന്റ് അല്ലെങ്കിൽ ഏത് ഡോക്ടറെയാണ് കാണേണ്ടത്? വരുന്നതിന്റെ കാരണം പറഞ്ഞാലും മതി.',
    ask_insurance:'ഇൻഷുറൻസ് കാർഡിന്റെ മുൻവശത്തിന്റെ വ്യക്തമായ ഫോട്ടോ അയക്കുക, അല്ലെങ്കിൽ ഇൻഷുറൻസ് കമ്പനിയുടെയും പ്ലാനിന്റെയും പേര് ടൈപ്പ് ചെയ്യുക.',
    ins_accepted:'സന്തോഷവാർത്ത — ഈ ഇൻഷുറൻസ് ഞങ്ങൾ സ്വീകരിക്കുന്നു:', ins_covered:'കവർ ചെയ്യുന്നത്',
    ins_estimate_note:'നിങ്ങളുടെ കൃത്യമായ കോ-പേ റിസപ്ഷനിൽ സ്ഥിരീകരിക്കും. ഏത് ഡിപ്പാർട്ട്മെന്റ് അല്ലെങ്കിൽ ഡോക്ടറെയാണ് കാണേണ്ടത്?',
    insurance_ok:'',
    handover_insurance:'നന്ദി. ഞങ്ങളുടെ ടീം നിങ്ങളുടെ ഇൻഷുറൻസ്{and_approval} പരിശോധിച്ച് {eta} ഇവിടെ മറുപടി നൽകും.',
    and_approval:'(ആവശ്യമെങ്കിൽ പ്രീ-അപ്രൂവലും)',
    lab_intro:'തീർച്ചയായും, ഞങ്ങളുടെ ലാബ് ടീം സഹായിക്കും. രോഗിയുടെ മുഴുവൻ പേര് പറയാമോ?',
    lab_ask_id:'ഫയൽ നമ്പർ, അല്ലെങ്കിൽ ഞങ്ങളുടെ പക്കൽ രജിസ്റ്റർ ചെയ്ത മൊബൈൽ നമ്പർ അയക്കുക.',
    btn_this_number:'ഈ നമ്പർ മതി',
    lab_ask_type:'എന്തിനാണ് സഹായം വേണ്ടത്?',
    lab_types:{status:'റിപ്പോർട്ട് സ്റ്റാറ്റസ്', booking:'ലാബ് ടെസ്റ്റ് ബുക്കിംഗ്', home:'വീട്ടിൽ സാമ്പിൾ എടുക്കൽ', result:'റിസൾട്ടിനെക്കുറിച്ച്'},
    lab_thanks:'നന്ദി, ഞങ്ങളുടെ ലാബ് ടീം {eta} നിങ്ങളെ സഹായിക്കും.',
    np_intro:'ശരി. നിങ്ങളുടെ പേര് പറയാമോ?',
    np_ask_purpose:'എന്തിനെക്കുറിച്ചാണെന്ന് ചുരുക്കി പറയുക. ഫയലും (CV, പ്രൊപ്പോസൽ) അയക്കാം.',
    np_thanks:'ഞങ്ങളുടെ ടീമിന് കൈമാറി — {eta} അവർ ഇവിടെ മറുപടി നൽകും.',
    job_email:'സഹാറ മെഡിക്കൽ സെന്ററിൽ ജോലി ചെയ്യാനുള്ള താൽപ്പര്യത്തിന് നന്ദി 🙏 ഏത് തസ്തികയിലേക്കാണെന്ന് സൂചിപ്പിച്ച് നിങ്ങളുടെ CV {email} എന്ന വിലാസത്തിലേക്ക് ഇമെയിൽ ചെയ്യുക. എല്ലാ അപേക്ഷകളും ഞങ്ങളുടെ HR ടീം പരിശോധിക്കും.',
    handover_change:'തീർച്ചയായും — നിങ്ങളുടെ വിവരങ്ങൾ സഹിതം ഇത് ഞങ്ങളുടെ ഫ്രണ്ട് ഡെസ്കിന് കൈമാറി. അപ്പോയിന്റ്മെന്റ് ശരിയാക്കാൻ {eta} അവർ ഇവിടെ മെസ്സേജ് അയക്കും.',
    ask_name:'നിങ്ങളുടെ മുഴുവൻ പേര് പറയാമോ?',
    handover_no_answer:'നന്ദി 🙏 {eta} ഞങ്ങളുടെ ടീമിലെ ഒരാൾ ഇവിടെ തുടരും.',
    handover:'നിങ്ങളെ ഞങ്ങളുടെ ടീമുമായി ബന്ധിപ്പിക്കുന്നു 🙏 {eta} ഇവിടെ ഒരാൾ മറുപടി നൽകും.',
    handover_unclear:'ക്ഷമിക്കണം, എനിക്ക് ശരിക്കും മനസ്സിലായില്ല. നിങ്ങളെ ഞങ്ങളുടെ ടീമുമായി ബന്ധിപ്പിക്കുന്നു — {eta} ഇവിടെ ഒരാൾ മറുപടി നൽകും.',
    emergency:'⚠️ ഇതിന് അടിയന്തര ചികിത്സ ആവശ്യമായേക്കാം. ദയവായി ഇപ്പോൾ തന്നെ 998 (ആംബുലൻസ്) വിളിക്കുക, അല്ലെങ്കിൽ ഏറ്റവും അടുത്തുള്ള എമർജൻസി റൂമിൽ പോകുക. ഇവിടെ മറുപടിക്കായി കാത്തിരിക്കരുത്.\n\nഞങ്ങളുടെ ടീമിനെ അറിയിച്ചിട്ടുണ്ട്.',
    emergency_contact:'എമർജൻസി നമ്പർ',
    eta_soon:'ഫ്രണ്ട് ഡെസ്കിലെ ഒരാൾ ഫ്രീ ആകുന്ന ഉടൻ ({close} വരെ ഞങ്ങൾ തുറന്നിരിക്കും)', eta_morning:'നാളെ രാവിലെ ആദ്യം തന്നെ (ഇപ്പോൾ ഞങ്ങൾ അടച്ചിരിക്കുകയാണ്)',
    rating_ask:'ഇന്ന് സഹാറ മെഡിക്കൽ സെന്റർ സന്ദർശിച്ചതിന് നന്ദി 🙏 നിങ്ങളുടെ അനുഭവം എങ്ങനെയായിരുന്നു? 1 മുതൽ 5 വരെ റേറ്റ് ചെയ്യുക.',
    rating_high:'വളരെ നന്ദി! 😊 ഇത് ഗൂഗിളിൽ പങ്കുവെച്ചാൽ ഞങ്ങൾക്ക് വലിയ സന്തോഷമാകും: {link}',
    rating_high_nolink:'വളരെ നന്ദി! 😊 നിങ്ങളുടെ സന്ദർശനം നല്ലതായിരുന്നതിൽ സന്തോഷം.',
    rating_low:'ഇതിലും നന്നാകേണ്ടതായിരുന്നു, ക്ഷമിക്കണം. ഇത് പരിഹരിക്കാൻ ഞങ്ങളുടെ ടീം നിങ്ങളെ ബന്ധപ്പെടും.',
    journey_btn:{confirm:'✅ ഉറപ്പിക്കുന്നു', reschedule:'🔁 സമയം മാറ്റണം', cancel:'❌ റദ്ദാക്കുക', book:'📅 ബുക്ക് ചെയ്യാം', no:'ഇപ്പോൾ വേണ്ട', stop:'🔕 ഇനി അയക്കേണ്ട'},
    welcome_back_usual:'വീണ്ടും സ്വാഗതം{name_sep}{name} 😊 കഴിഞ്ഞ തവണ നിങ്ങൾ {doctor}-നെയാണ് കണ്ടത്. പണമായാണോ ഇൻഷുറൻസ് വഴിയാണോ പേയ്മെന്റ്?',
    cash_ok_usual:'ശരി. വീണ്ടും {doctor}-നെ കാണണോ, അതോ മറ്റൊരു ഡോക്ടറെയോ? വരുന്നതിന്റെ കാരണം പറഞ്ഞാലും മതി.',
    recall:'നമസ്കാരം{name_sep}{name} 👋 സഹാറ മെഡിക്കൽ സെന്ററിലെ നിങ്ങളുടെ അവസാന സന്ദർശനത്തിന്{detail} ശേഷം കുറച്ച് കാലമായി.{note} ഒരു ചെക്കപ്പ് ബുക്ക് ചെയ്യണോ?',
    recall_stopped:'ശരി — ഇനി ഈ ഓർമ്മപ്പെടുത്തലുകൾ അയക്കില്ല. എപ്പോൾ വേണമെങ്കിലും ഇവിടെ മെസ്സേജ് അയക്കാം 🙏',
    reminder_24h:'നമസ്കാരം{name_sep}{name} 👋 നാളെ, {date} {time}-ന് സഹാറ മെഡിക്കൽ സെന്ററിൽ നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ്{detail} ഉണ്ടെന്ന് ഓർമ്മിപ്പിക്കുന്നു. വരാൻ കഴിയുമോ?',
    reminder_2h:'നമസ്കാരം{name_sep}{name}, ഇന്ന് {time}-ന് സഹാറ മെഡിക്കൽ സെന്ററിൽ നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ്{detail} ഉണ്ട്. എമിറേറ്റ്സ് ഐഡിയും ഇൻഷുറൻസ് കാർഡുമായി 10 മിനിറ്റ് നേരത്തെ എത്തുക. വരാൻ കഴിയുമോ?',
    appt_confirmed:'നന്ദി, നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് ഉറപ്പായി ✅ {date} {time}-ന് കാണാം. എമിറേറ്റ്സ് ഐഡിയും ഇൻഷുറൻസ് കാർഡും കൊണ്ടുവരിക.',
    appt_cancelled:'{date} {time}-നുള്ള നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് റദ്ദാക്കി. മറ്റൊരു സമയം വേണമെങ്കിൽ, സൗകര്യമുള്ള ദിവസം പറഞ്ഞാൽ മതി.',
    appt_reschedule:'തീർച്ചയായും — ഞങ്ങളുടെ ടീം പുതിയ സമയം കണ്ടെത്തി {eta} ഇവിടെ അറിയിക്കും. അതുവരെ ഇപ്പോഴത്തെ അപ്പോയിന്റ്മെന്റ് നിലനിൽക്കും.',
    appt_gone:'ആ അപ്പോയിന്റ്മെന്റ് ഇതിനകം മാറ്റുകയോ അവസാനിപ്പിക്കുകയോ ചെയ്തിട്ടുണ്ട്. എന്താണ് വേണ്ടതെന്ന് പറയൂ — ഞാനോ ഞങ്ങളുടെ ടീമോ സഹായിക്കാം.',
    noshow:'നമസ്കാരം{name_sep}{name}, ഇന്ന് {time}-നുള്ള അപ്പോയിന്റ്മെന്റിന്{detail} നിങ്ങളെ കണ്ടില്ല. എല്ലാം സുഖമാണെന്ന് കരുതുന്നു 🙏 മറ്റൊരു സമയം ബുക്ക് ചെയ്യണോ?',
    followup:'നമസ്കാരം{name_sep}{name} 👋 സഹാറ മെഡിക്കൽ സെന്ററിൽ നിങ്ങളുടെ ഫോളോ-അപ്പ് പരിശോധനയുടെ{detail} സമയമായി.{note} ഇപ്പോൾ ബുക്ക് ചെയ്യണോ?',
    book_yes:'നന്നായി 😊 ഏത് ദിവസവും സമയവുമാണ് സൗകര്യം? ഡോക്ടറുടെയോ ഡിപ്പാർട്ട്മെന്റിന്റെയോ പേരും പറയാം.',
    book_no:'കുഴപ്പമില്ല. തയ്യാറാകുമ്പോൾ ഇവിടെ മെസ്സേജ് അയച്ചാൽ മതി. ശ്രദ്ധിക്കുക 🙏',
    lab_ready:'നമസ്കാരം{name_sep}{name}, നിങ്ങളുടെ ലാബ് റിപ്പോർട്ട് തയ്യാറാണ് ✅ {pickup} നിങ്ങളുടെ സ്വകാര്യതയ്ക്കായി റിസൾട്ടുകൾ വാട്സ്ആപ്പിൽ പങ്കുവെക്കില്ല — ഡോക്ടർ അവ നിങ്ങൾക്ക് വിശദീകരിച്ചു തരും.',
    lab_pickup:'റിസപ്ഷനിൽ നിന്ന് വാങ്ങാം.',
  },
  hi:{
    greeting:'नमस्ते, सहारा मेडिकल सेंटर में आपका स्वागत है 👋\nमैं सहारा का AI असिस्टेंट हूँ। कृपया अपनी भाषा चुनें:',
    who:'आज हम आपकी कैसे मदद कर सकते हैं?',
    who_options:{patient:'मरीज़ / अपॉइंटमेंट', lab:'लैब टेस्ट / रिपोर्ट', job:'नौकरी / CV', hr:'HR / स्टाफ़ से जुड़ा', business:'सप्लायर / बिज़नेस', other:'अन्य'},
    who_else:'ज़रूर — किस बारे में है?',
    ask_unclear:'क्या आप मरीज़ हैं, या किसी और काम से संपर्क कर रहे हैं?',
    btn_patient:'मैं मरीज़ हूँ', btn_else:'कुछ और',
    ask_patient_type:'क्या आप नए मरीज़ हैं, या पहले सहारा आ चुके हैं?',
    btn_new:'नया मरीज़', btn_existing:'पुराना मरीज़',
    welcome_back:'फिर से स्वागत है{name_sep}{name} 😊 हमें आपका रिकॉर्ड मिल गया। भुगतान नकद से करेंगे या इंश्योरेंस से?',
    ask_file:'कृपया अपना फ़ाइल नंबर या हमारे पास रजिस्टर्ड मोबाइल नंबर भेजें।',
    consent:'आपकी जानकारी सेव करने से पहले: अपॉइंटमेंट संभालने के लिए सहारा मेडिकल सेंटर आपका नाम, जन्म तिथि और एमिरेट्स आईडी UAE में होस्ट किए गए सिस्टम पर रखेगा। क्या आप सहमत हैं?',
    btn_agree:'मैं सहमत हूँ', btn_decline:'नहीं, धन्यवाद',
    consent_declined:'कोई बात नहीं — कोई जानकारी सेव नहीं की जाएगी। आपके सवालों के जवाब फिर भी दिए जा सकते हैं, और हमारा रिसेप्शन क्लिनिक में या फ़ोन पर आपकी बुकिंग कर सकता है।',
    ask_full_name:'धन्यवाद। मरीज़ का पूरा नाम क्या है?',
    ask_full_name_again:'माफ़ कीजिए, नाम समझ नहीं आया। मरीज़ का पूरा नाम क्या है?',
    ask_name_next:'मरीज़ का पूरा नाम क्या है?',
    ask_dob_example:'कृपया जन्म तिथि दिन/महीना/साल में भेजें, जैसे 14/03/1990।',
    name_updated:'ठीक है, नाम {name} कर दिया है।',
    noted_time:'समय नोट कर लिया: {time}। बुकिंग के समय हमारी टीम समय पक्का करेगी।',
    ask_dob:'और जन्म तिथि? (जैसे 14/03/1990)',
    ask_dob_again:'माफ़ कीजिए, वह तारीख़ समझ नहीं आई। कृपया 14/03/1990 की तरह भेजें।',
    ask_eid:'कृपया एमिरेट्स आईडी नंबर भेजें (784-XXXX-XXXXXXX-X)।',
    ask_eid_again:'यह एमिरेट्स आईडी जैसा नहीं लगता। इसमें 15 अंक होते हैं और यह 784 से शुरू होती है — जैसे 784-1990-1234567-1।',
    registered:'धन्यवाद, आपका रजिस्ट्रेशन हो गया ✅ भुगतान नकद से करेंगे या इंश्योरेंस से?',
    ask_payment:'भुगतान नकद से करेंगे या इंश्योरेंस से?',
    btn_cash:'नकद / कार्ड', btn_insurance:'इंश्योरेंस',
    cash_ok:'बढ़िया। आप किस विभाग या किस डॉक्टर को दिखाना चाहेंगे? आप आने की वजह भी बता सकते हैं।',
    ask_insurance:'कृपया अपने इंश्योरेंस कार्ड के सामने वाले हिस्से की साफ़ फ़ोटो भेजें, या इंश्योरेंस कंपनी और प्लान का नाम लिखें।',
    ins_accepted:'अच्छी ख़बर — हम यह इंश्योरेंस स्वीकार करते हैं:', ins_covered:'कवर',
    ins_estimate_note:'आपका सही को-पे रिसेप्शन पर कन्फ़र्म होगा। आप किस विभाग या डॉक्टर को दिखाना चाहेंगे?',
    insurance_ok:'',
    handover_insurance:'धन्यवाद। हमारी टीम आपका इंश्योरेंस{and_approval} जाँचकर {eta} यहाँ जवाब देगी।',
    and_approval:'(और ज़रूरत हो तो प्री-अप्रूवल)',
    lab_intro:'ज़रूर, हमारी लैब टीम आपकी मदद करेगी। मरीज़ का पूरा नाम बताएँगे?',
    lab_ask_id:'कृपया फ़ाइल नंबर या हमारे पास रजिस्टर्ड मोबाइल नंबर भेजें।',
    btn_this_number:'यही नंबर लें',
    lab_ask_type:'आपको किस चीज़ में मदद चाहिए?',
    lab_types:{status:'रिपोर्ट की स्थिति / लेना', booking:'लैब टेस्ट बुक करें', home:'घर से सैंपल', result:'रिज़ल्ट पर सवाल'},
    lab_thanks:'धन्यवाद, हमारी लैब टीम {eta} आपकी मदद करेगी।',
    np_intro:'ज़रूर। आपका नाम बताएँगे?',
    np_ask_purpose:'कृपया संक्षेप में बताएँ कि किस बारे में है। आप फ़ाइल (CV, प्रपोज़ल) भी भेज सकते हैं।',
    np_thanks:'हमारी टीम को भेज दिया गया है — वे {eta} यहाँ जवाब देंगे।',
    job_email:'सहारा मेडिकल सेंटर में काम करने में रुचि के लिए धन्यवाद 🙏 कृपया जिस पद के लिए आवेदन कर रहे हैं उसका नाम लिखकर अपना CV {email} पर ईमेल करें। हमारी HR टीम हर आवेदन देखती है।',
    handover_change:'ज़रूर — मैंने आपकी जानकारी के साथ यह हमारे फ़्रंट डेस्क को भेज दिया है। आपका अपॉइंटमेंट ठीक करने के लिए वे {eta} यहाँ मैसेज करेंगे।',
    ask_name:'कृपया अपना पूरा नाम बताएँ।',
    handover_no_answer:'धन्यवाद 🙏 {eta} हमारी टीम का कोई सदस्य यहाँ आपसे बात जारी रखेगा।',
    handover:'आपको हमारी टीम से जोड़ा जा रहा है 🙏 {eta} कोई यहाँ जवाब देगा।',
    handover_unclear:'माफ़ कीजिए, बात ठीक से समझ नहीं आई। आपको हमारी टीम से जोड़ा जा रहा है — {eta} कोई यहाँ जवाब देगा।',
    emergency:'⚠️ इसमें तुरंत इलाज की ज़रूरत हो सकती है। कृपया अभी 998 (एम्बुलेंस) पर कॉल करें या सबसे नज़दीकी इमरजेंसी रूम जाएँ। यहाँ जवाब का इंतज़ार न करें।\n\nहमारी टीम को सूचना दे दी गई है।',
    emergency_contact:'इमरजेंसी नंबर',
    eta_soon:'जैसे ही फ़्रंट डेस्क पर कोई ख़ाली हो ({close} तक हम खुले हैं)', eta_morning:'कल सुबह सबसे पहले (अभी हम बंद हैं)',
    rating_ask:'आज सहारा मेडिकल सेंटर आने के लिए धन्यवाद 🙏 आपका अनुभव कैसा रहा? कृपया 1 से 5 तक रेटिंग दें।',
    rating_high:'बहुत-बहुत धन्यवाद! 😊 अगर आप इसे Google पर साझा करें तो हमें बहुत ख़ुशी होगी: {link}',
    rating_high_nolink:'बहुत-बहुत धन्यवाद! 😊 हमें ख़ुशी है कि आपकी विज़िट अच्छी रही।',
    rating_low:'हमें खेद है कि अनुभव बेहतर नहीं रहा। हमारी टीम इसे ठीक करने के लिए आपसे संपर्क करेगी।',
    journey_btn:{confirm:'✅ कन्फ़र्म', reschedule:'🔁 समय बदलें', cancel:'❌ रद्द करें', book:'📅 अभी बुक करें', no:'अभी नहीं', stop:'🔕 ये मैसेज बंद'},
    welcome_back_usual:'फिर से स्वागत है{name_sep}{name} 😊 पिछली बार आपने {doctor} को दिखाया था। भुगतान नकद से करेंगे या इंश्योरेंस से?',
    cash_ok_usual:'बढ़िया। क्या आप फिर से {doctor} को दिखाना चाहेंगे, या किसी और डॉक्टर को? आप आने की वजह भी बता सकते हैं।',
    recall:'नमस्ते{name_sep}{name} 👋 सहारा मेडिकल सेंटर में आपकी पिछली विज़िट{detail} को काफ़ी समय हो गया है।{note} क्या आप चेकअप बुक करना चाहेंगे?',
    recall_stopped:'ठीक है — अब आपको ये रिमाइंडर नहीं भेजे जाएँगे। आप जब चाहें यहाँ मैसेज कर सकते हैं 🙏',
    reminder_24h:'नमस्ते{name_sep}{name} 👋 याद दिला दें कि कल, {date} को {time} पर सहारा मेडिकल सेंटर में आपका अपॉइंटमेंट{detail} है। क्या आप आ पाएँगे?',
    reminder_2h:'नमस्ते{name_sep}{name}, आज {time} पर सहारा मेडिकल सेंटर में आपका अपॉइंटमेंट{detail} है। कृपया एमिरेट्स आईडी और इंश्योरेंस कार्ड के साथ 10 मिनट पहले पहुँचें। क्या आप अब भी आ पाएँगे?',
    appt_confirmed:'धन्यवाद, आपका अपॉइंटमेंट कन्फ़र्म हो गया ✅ {date} को {time} पर मिलते हैं। कृपया एमिरेट्स आईडी और इंश्योरेंस कार्ड साथ लाएँ।',
    appt_cancelled:'{date} को {time} पर आपका अपॉइंटमेंट रद्द कर दिया गया है। अगर कोई और समय चाहिए, तो बस अपनी सुविधा का दिन बताएँ।',
    appt_reschedule:'ज़रूर — हमारी टीम आपके लिए नया समय ढूँढकर {eta} यहाँ बताएगी। तब तक आपका मौजूदा अपॉइंटमेंट बुक रहेगा।',
    appt_gone:'वह अपॉइंटमेंट पहले ही बदला या बंद किया जा चुका है। बताइए आपको क्या चाहिए — हम मदद करेंगे।',
    noshow:'नमस्ते{name_sep}{name}, आज {time} पर आपके अपॉइंटमेंट{detail} में आप नहीं आ पाए। उम्मीद है सब ठीक है 🙏 क्या आप कोई और समय बुक करना चाहेंगे?',
    followup:'नमस्ते{name_sep}{name} 👋 सहारा मेडिकल सेंटर में आपके फ़ॉलो-अप चेकअप{detail} का समय हो गया है।{note} क्या आप अभी बुक करना चाहेंगे?',
    book_yes:'बढ़िया 😊 आपको कौन-सा दिन और समय ठीक रहेगा? आप डॉक्टर या विभाग का नाम भी बता सकते हैं।',
    book_no:'कोई बात नहीं। जब भी आप तैयार हों, यहाँ मैसेज कर दें। अपना ध्यान रखें 🙏',
    lab_ready:'नमस्ते{name_sep}{name}, आपकी लैब रिपोर्ट तैयार है ✅ {pickup} आपकी निजता के लिए हम रिज़ल्ट WhatsApp पर साझा नहीं करते — आपके डॉक्टर उन्हें आपको समझाएँगे।',
    lab_pickup:'आप इसे रिसेप्शन से ले सकते हैं।',
  },
};
