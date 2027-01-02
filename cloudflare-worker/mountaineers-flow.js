/* ═══════════════════════════════════════════════════════════════════════════
   MOUNTAINEERS CHAT STYLE — a friendly person on WhatsApp, in Malayalam
   Flights → ⚙️ Travel Settings → 🧭 Chat Style → "Mountaineers". Optional and off by default.

   No buttons, lists or menus. Every customer message gets one short WhatsApp message back — exactly
   what the CRM shows — with at most one question. When the customer asks for something (the
   itinerary, fares, a detail), the answer goes first as its own message and the next question
   follows as a second message; an itinerary asked for is the client's own, sent as it is. The first reply greets
   with the greeting written in the agency's bot prompt (there is no built-in greeting while the
   AI works).

   Language: one language per chat (st.lang), set by the customer's first clear message — English,
   or Malayalam (Malayalam script / Manglish) — and kept until the customer asks for the other one
   (mtnChatLang). Malayalam is short and simple, mixed with English travel words, never long
   paragraphs. The client's itinerary is still sent in Malayalam.

   A travel consultant, not a questionnaire: the customer's own question is answered first; the
   details are gathered naturally, never asked again once given, and a detail the customer passes
   over twice is not asked again (mtnSkipUnanswered). A customer back within MTN_RETURN_DAYS (15)
   whose last chat settled a package is asked whether they still want it or another destination;
   anyone else starts as a new enquiry — old chat history is never carried into a new chat.

   The conversation itself gathers the booking details — package / destination → travel date →
   how many people → children's ages → Kerala boarding station → room sharing → name (each only
   when it applies; the name is skipped when we have it) — and reads how interested the customer
   really is. Built-in package knowledge (mountaineers-kb.js: KMC Kashmir 2027 and Kashmir – Agra –
   Delhi 2027) gives the AI fares, dates, child fares, route fares, inclusions and the rules, and
   the itinerary. Once everything is in: the final handover message, and the chat goes to the team
   (Stage human_handover); the bot stays silent until the customer says hi again. During the chat
   nothing is sent unasked: the itinerary, the package PDF and photos / video go only when the
   customer asks. The final handover message carries the client's itinerary (KMC's format) unless it
   was already sent in the chat — every customer gets it once; asked again, it is sent again.

   Without the AI (off, no key, an error) a short Malayalam script asks for the next detail.

   Pure (no I/O). Storage, the AI call and WhatsApp sends live in worker.js.
   ═══════════════════════════════════════════════════════════════════════════ */

export const MTN_STYLE='mountaineers';
export const MTN_DEFAULT_NAME='Mountaineers';
export const MTN_STATE_TTL_MS=24*60*60*1000;
export const MTN_REPLY_MAX=700;       // characters in one reply
export const MTN_MAX_PHOTOS=3;
export const MTN_STEPS=['destination','date','travellers','kids_ages','boarding','sharing','name'];
export const MTN_ROUTES=['kerala','delhi','srinagar'];
// KMC's train 2nd AC upgrade (Mountaineers only): per person, over the standard package price.
export const MTN_UPGRADES={delhi:{label:'2nd AC (Up to Delhi)',fare:2600},full:{label:'2nd AC (Full Journey)',fare:3400}};
const upgradeKey=v=>{const k=String(v||'').toLowerCase();return Object.hasOwn(MTN_UPGRADES,k)?k:'';};
export const MTN_INTEREST=['high','medium','low','unknown'];

import {taPackagePrice,taList,taMatchItinerary,taItineraryPlan} from './travel-itinerary.js';
const clip=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const norm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const firstName=n=>clip(n,40).split(' ')[0]||'';

// Travel Settings → 🧭 Chat Style "Mountaineers" (lt_chat_style).
export function mtnIsStyle(c){
  return !!c && String(c.lt_chat_style||'').trim().toLowerCase()===MTN_STYLE;
}
export function mtnAgencyName(c){
  return clip(c?.lt_flyindo_agency_name,60)||clip(c?.client_name,60)||MTN_DEFAULT_NAME;
}

// ── State ────────────────────────────────────────────────────────────────────
export function mtnStart(){
  return {v:3,destination:'',pkgId:'',date:'',adults:0,kids:0,kidsAges:'',route:'',boarding:'',sharing:'',flight:'',upgrade:'',
    askBoarding:false,sharingOptions:[],name:'',interest:'unknown',mediaSent:[],turns:0,done:false};
}
// The details still to collect, in the order they are asked. Children's ages only with children;
// the Kerala boarding station and room sharing only for packages that need them (the built-in KMC
// train packages: pkg.mtn_boarding / pkg.mtn_sharing) — no boarding station for a Delhi-to-Delhi or
// Srinagar-to-Srinagar trip.
export function mtnMissing(st,{knownName=''}={}){
  const skip=new Set(Array.isArray(st?.skipped)?st.skipped:[]);
  return mtnMissingAll(st,{knownName}).filter(k=>!skip.has(k));
}
// Every detail still unknown, those the customer passed over included.
function mtnMissingAll(st,{knownName=''}={}){
  const out=[];
  if(!st?.destination) out.push('destination');
  if(!st?.date) out.push('date');
  if(!(Number(st?.adults)>0)) out.push('travellers');
  if(Number(st?.kids)>0 && !st?.kidsAges) out.push('kids_ages');
  if(st?.askBoarding && !st?.boarding && (!st?.route || st.route==='kerala')) out.push('boarding');
  if((st?.sharingOptions||[]).length && !st?.sharing) out.push('sharing');
  if(!st?.name && !clip(knownName,40)) out.push('name');
  return out;
}
// Not insisting: each detail the bot asks for is counted (mtnRecordAsk); one asked twice and still
// not given is let go (mtnSkipUnanswered) — not asked again, and the team picks it up. The package
// itself is never let go (the trip cannot be handed over without it).
export const MTN_MAX_ASKS=2;
export function mtnRecordAsk(st,step){
  const s={...st,asks:{...(st?.asks||{})}};
  if(step&&MTN_STEPS.includes(step)){s.asks[step]=(Number(s.asks[step])||0)+1;s.lastAsk=step;}
  else s.lastAsk='';
  return s;
}
export function mtnSkipUnanswered(st,{knownName=''}={}){
  const k=st?.lastAsk;
  if(!k||k==='destination'||(Number(st?.asks?.[k])||0)<MTN_MAX_ASKS||!mtnMissingAll(st,{knownName}).includes(k)) return st;
  return {...st,skipped:[...new Set([...(st.skipped||[]),k])],lastAsk:''};
}
// Details asked for MTN_MAX_ASKS times already — the AI is told not to ask for them again.
export function mtnAskedEnough(st,{knownName=''}={}){
  const miss=mtnMissing(st,{knownName});
  return Object.entries(st?.asks||{}).filter(([k,n])=>Number(n)>=MTN_MAX_ASKS&&miss.includes(k)&&k!=='destination').map(([k])=>k);
}
// A customer back after a while: their last chat's package ({pkgId, name, at} — saved whenever a
// chat settles one) counts only within MTN_RETURN_DAYS. null → a new enquiry.
export const MTN_RETURN_DAYS=15;
export function mtnReturning(last,{now=Date.now()}={}){
  const at=Date.parse(last?.at||'');
  const name=clip(last?.name,80);
  if(!name||!Number.isFinite(at)) return null;
  const days=Math.floor((now-at)/86400000);
  if(days<0||days>MTN_RETURN_DAYS) return null;
  return {pkgId:clip(last.pkgId,40),name,days};
}
// After a handover the bot stays silent while the team has the chat — until the customer says hi
// again, or the chat has been quiet for MTN_RETURN_DAYS: no message from the customer, the team or
// the bot in that time (the newest known one counts). Nothing known → still silent.
export function mtnHandoverExpired(times,{now=Date.now()}={}){
  const ms=(times||[]).map(t=>Date.parse(t||'')).filter(Number.isFinite);
  if(!ms.length) return false;
  return now-Math.max(...ms)>=MTN_RETURN_DAYS*86400000;
}
// Without the AI: the two openings, in KMC's words.
export function mtnReturningLine(prev,{lang='en'}={}){
  if(lang==='ml') return `Hello! 😊 കുറച്ച് ദിവസം മുമ്പ്${prev?.name?` ${clip(prev.name,80)}`:' ഒരു travel package'}-നെ കുറിച്ച് നമ്മൾ സംസാരിച്ചിരുന്നു. അതേ package തന്നെയാണോ, അതോ another destination നോക്കുന്നുണ്ടോ?`;
  return 'Hello! 😊 We had a conversation a few days ago regarding one of our travel packages'
    +`${prev?.name?` — ${clip(prev.name,80)}`:''}. Are you still interested in the same package, or would you like to explore another destination?`;
}

const ROUTE_LABEL={kerala:'Kerala-to-Kerala',delhi:'Delhi-to-Delhi',srinagar:'Srinagar-to-Srinagar'};
export function mtnTravellersText(st){
  const a=Number(st?.adults)||0,k=Number(st?.kids)||0;
  if(!a) return '';
  return `${a} adult${a===1?'':'s'}${k?`, ${k} kid${k===1?'':'s'}`:''}`;
}
export function mtnQualAnswers(st){
  const out={};
  if(st.destination) out.destination=st.destination;
  if(st.date) out.travel_date=st.date;
  if(Number(st.adults)>0) out.travellers=mtnTravellersText(st);
  if(st.kidsAges) out.children_ages=st.kidsAges;
  if(st.route) out.route=ROUTE_LABEL[st.route]||st.route;
  if(st.boarding) out.boarding_station=st.boarding;
  if(st.sharing) out.room_sharing=st.sharing;
  if(st.flight) out.one_way_flight=st.flight;
  if(st.upgrade&&MTN_UPGRADES[st.upgrade]) out.train_upgrade=MTN_UPGRADES[st.upgrade].label;
  if(st.name) out.name=st.name;
  if(st.interest&&st.interest!=='unknown') out.interest_level=st.interest;
  return out;
}
export function mtnSummaryNotes(st,{upgrades=null}={}){
  const up=mtnUpgrades(upgrades);
  return [st.destination&&`Destination: ${st.destination}`,st.date&&`Travel date: ${st.date}`,
    Number(st.adults)>0&&`Travellers: ${mtnTravellersText(st)}`,st.kidsAges&&`Children's ages: ${st.kidsAges}`,
    st.route&&`Route: ${ROUTE_LABEL[st.route]||st.route}`,st.boarding&&`Boarding station: ${st.boarding}`,st.sharing&&`Room sharing: ${st.sharing}`,
    st.upgrade&&up[st.upgrade]&&`Train upgrade: ${up[st.upgrade].label} (+₹${up[st.upgrade].fare} per person; KMC to confirm availability)`,
    st.flight&&`One-way flight: ${st.flight} (KMC to check the flight fare and train-fare deduction, then recalculate the price)`,
    st.name&&`Name: ${st.name}`,st.interest&&st.interest!=='unknown'&&`Interest: ${st.interest}`]
    .filter(Boolean).join('\n');
}

// ── Packages ─────────────────────────────────────────────────────────────────
const GENERIC=new Set(['trip','tour','tours','package','packages','holiday','holidays','travel','days','nights','day','night','the','and','with','for','of','to','in','a','trip','special','group','camp','trek','trekking']);
const keyWords=s=>norm(s).split(' ').filter(w=>w.length>2&&!GENERIC.has(w)&&!/^\d+$/.test(w));
export function mtnPkgId(p){ return String(p?.Id??p?.id??'').trim(); }
// The package a message (or a destination the AI read out of it) is about: the most of the
// package's own name / destination words named ("kashmir agra" → Kashmir – Agra – Delhi, not
// Kashmir), the full destination breaking a tie. null when nothing clear matches.
export function mtnMatchPackage(packages,text){
  return mtnScorePackages(packages,text)[0]?.p||null;
}
// How long the customer says the trip is, as nights: "11 days" → 10, "10 nights" / "10N" → 10,
// "11 ദിവസം" → 10. 0 when not said.
export function mtnNightsSaid(text){
  const t=String(text||'').toLowerCase();
  const n=/(\d{1,2})\s*(?:nights?|n\b|രാത്രി)/u.exec(t);
  if(n) return Number(n[1]);
  const d=/(\d{1,2})\s*(?:days?|d\b|ദിവസ)/u.exec(t);
  return d&&Number(d[1])>1?Number(d[1])-1:0;
}
// Every package the text points at, best first: its name / destination words named (×5), the full
// destination (+3), the trip length said matching the package's nights (+4).
function mtnScorePackages(packages,text){
  const t=` ${norm(text)} `;
  if(!t.trim()) return [];
  const nights=mtnNightsSaid(text);
  const out=[];
  for(const p of packages||[]){
    const dest=norm(p?.destination);
    const words=[...new Set([...keyWords(p?.name),...keyWords(p?.destination)])];
    let s=words.filter(w=>t.includes(` ${w} `)).length*5;
    if(s&&dest&&t.includes(` ${dest} `)) s+=3;
    if(s&&nights&&Number(p?.nights)===nights) s+=4;
    if(s) out.push({p,s});
  }
  return out.sort((a,b)=>b.s-a.s);
}
// The package the customer clearly means — as a person would read it — or null when it is still
// open: only one package fits the places named, or the trip length / extra places said leave just
// one ("kashmir 11 days" → Kashmir Group Tour; "kashmir" alone → still two Kashmir packages).
export function mtnClearPackage(packages,text){
  const all=mtnScorePackages(packages,text);
  if(!all.length) return null;
  if(all.length===1) return all[0].p;
  return all[0].s>all[1].s&&(mtnNightsSaid(text)||all[0].s-all[1].s>=5)?all[0].p:null;
}
// An agency package (📦 Packages) that is the same trip as a built-in KMC one — the same place and
// length, no other places in its name (e.g. "Kashmir", 10 nights) — is not offered twice: its
// photos, video and PDF go on the built-in package and the duplicate is dropped.
// The catalogue entry itself stays on the built-in package (mtn_catalogue): its price, child rates,
// inclusions … are the ones the bot gives (mtnCatalogueLines), over the built-in knowledge.
const MTN_MEDIA_FIELDS=['image_url','image_url_2','image_url_3','video_url','pdf_url'];
export function mtnMergePackages(builtin,agency){
  const out=(builtin||[]).map(b=>({...b}));
  const rest=[];
  for(const p of agency||[]){
    const kw=[...new Set([...keyWords(p?.name),...keyWords(p?.destination)])];
    const nights=Number(p?.nights)||0;
    let same=kw.length?out.filter(b=>{
      const bw=new Set([...keyWords(b.name),...keyWords(b.destination)]);
      return kw.every(w=>bw.has(w))&&(!nights||Number(b.nights)===nights);
    }):[];
    if(same.length>1) same=same.filter(b=>norm(b.destination)===norm(p?.destination||p?.name));
    if(same.length!==1){rest.push(p);continue;}
    const b=same[0];
    for(const f of MTN_MEDIA_FIELDS) if(!String(b[f]||'').trim()&&String(p?.[f]||'').trim()) b[f]=p[f];
    b.mtn_catalogue=p;
    b.mtn_alias_ids=[...(b.mtn_alias_ids||[]),mtnPkgId(p)];
  }
  return [...out,...rest];
}
// A package by id — also by the id of an agency package merged into it.
export function mtnFindPackage(packages,id){
  const k=String(id||'');
  if(!k) return null;
  return (packages||[]).find(p=>mtnPkgId(p)===k)||(packages||[]).find(p=>(p?.mtn_alias_ids||[]).includes(k))||null;
}
// Photos (up to MTN_MAX_PHOTOS) then the video — no formal captions: the chat around them talks.
export function mtnMediaItems(p){
  if(!p) return [];
  const items=['image_url','image_url_2','image_url_3'].map(f=>String(p?.[f]||'').trim()).filter(u=>/^https?:\/\//i.test(u))
    .slice(0,MTN_MAX_PHOTOS).map(url=>({kind:'image',url}));
  const video=String(p?.video_url||'').trim();
  if(/^https:\/\//i.test(video)) items.push({kind:'video',url:video});
  return items;
}
// The package PDF (📦 Packages → pdf_url), only when the customer asks for it.
export function mtnDocItems(p){
  const url=String(p?.pdf_url||'').trim();
  if(!/^https?:\/\//i.test(url)) return [];
  const name=clip(p?.name,60).replace(/[^\p{L}\p{N} ._-]+/gu,'').trim()||'itinerary';
  return [{kind:'pdf',url,filename:`${name}.pdf`}];
}
// The customer asks for a PDF / brochure / document.
export function mtnWantsDoc(text){
  return /\b(?:pdf|brochure|broch[ue]r|brocher|broucher|docs?|documents?|file)\b|ബ്രോഷർ|പിഡിഎഫ്|ഡോക്യുമെന്റ്/i.test(String(text||''));
}
export function mtnHasMedia(p){ return mtnMediaItems(p).length>0; }

// ── 📦 Package Catalogue — the entry as the agency typed it ──
// The catalogue entry behind a package: the agency's own row, or the one merged into a built-in trip.
export function mtnCatalogueOf(p){ return p?.mtn_catalogue||(p&&!p.mtn_kb?p:null); }
// "INR 25,499.50" — never rounded; Indian grouping for rupees.
export function mtnMoney(n,cur){
  const v=Number(n), c=clip(cur,4)||'INR';
  return v>0?`${c} ${v.toLocaleString(c==='INR'?'en-IN':'en-US',{maximumFractionDigits:2})}`:'';
}
export function mtnCataloguePrice(p){ return taPackagePrice(p)||Number(p?.price_from??p?.price??p?.adult_price)||0; }
// Every child rate set on the entry, with its age band when one is typed.
export function mtnCatalogueChildRates(p){
  return [['with_bed',p?.child_price,p?.child_age],['no_bed',p?.child_nobed_price,p?.child_nobed_age||p?.child_age],['infant',p?.infant_price,p?.infant_age]]
    .map(([key,v,age])=>({key,amount:Number(v)||0,age:clip(age,40)})).filter(r=>r.amount>0);
}
const CAT_LABELS={
  en:{destination:'📍 Destination',type:'🏷️ Type',duration:'🌙 Duration',nights:'Nights',days:'Days',group:'👥 Group size',adult:'💰 Adult rate',per:'per person',child:'🧒 Child rates',with_bed:'Child (with bed)',no_bed:'Child (no bed)',infant:'Infant',inc:'✅ Inclusions',exc:'❌ Exclusions',itinerary:'🗓️ Itinerary',notes:'📝 Details',booking:'🔗 Booking'},
  ml:{destination:'📍 Destination',type:'🏷️ Type',duration:'🌙 Duration',nights:'Nights',days:'Days',group:'👥 Group size',adult:'💰 മുതിർന്നവർക്ക് (Adult)',per:'ഒരാൾക്ക്',child:'🧒 കുട്ടികളുടെ നിരക്ക്',with_bed:'Child (with bed)',no_bed:'Child (no bed)',infant:'Infant',inc:'✅ ഉൾപ്പെടുന്നത് (Inclusions)',exc:'❌ ഉൾപ്പെടാത്തത് (Exclusions)',itinerary:'🗓️ Itinerary',notes:'📝 വിശദാംശങ്ങൾ',booking:'🔗 Booking'},
};
const ageText=a=>a&&/^[\d\s–.-]+$/.test(a)?`${a} years`:a;
// The entry's day-wise plan: the itinerary built for it (🗺️ on its card), as typed.
function catDays(p){ return (Array.isArray(p?.mtn_days)?p.mtn_days:[]).map(d=>[
  `*Day ${d.day_no}${d.title?` – ${d.title}`:''}*`,d.description,
  ...(d.items||[]).filter(it=>it.description!==d.title).map(it=>`• ${it.time?`${it.time} `:''}${it.description}`),
  d.overnight?`🌙 ${d.overnight}`:''].filter(Boolean).join('\n')); }
// The whole entry, field for field: only what is filled in, every value exactly as saved. The cost
// price is given to a customer only when it is the only price (as in every other package message).
export function mtnCatalogueCard(pkg,lang='en'){
  const p=mtnCatalogueOf(pkg);
  if(!p?.name) return '';
  const L=CAT_LABELS[lang==='ml'?'ml':'en'], nights=Number(p.nights)||0, price=mtnCataloguePrice(p);
  const min=Number(p.pax_min)||0, max=Number(p.pax_max)||0;
  const list=v=>taList(v).map(x=>`• ${x}`).join('\n');
  // 1–99 is the form's own default, not something the agency typed.
  const group=max>0&&max<99?`${Math.max(1,min)}–${max}`:min>1?`${min}+`:'';
  const kids=mtnCatalogueChildRates(p), days=catDays(p), inc=list(p.inclusions), exc=list(p.exclusions), notes=String(p.notes||'').trim();
  return [
    [`*${String(p.name).trim()}*`,
      p.destination?`${L.destination}: ${String(p.destination).trim()}`:'',
      nights?`${L.duration}: ${nights} ${L.nights} / ${nights+1} ${L.days}`:'',
      group?`${L.group}: ${group}`:'',
      price?`${L.adult}: ${mtnMoney(price,p.currency)} ${L.per}`:''].filter(Boolean).join('\n'),
    kids.length?[`${L.child}:`,...kids.map(r=>`• ${L[r.key]}${r.age?` (${ageText(r.age)})`:''}: ${mtnMoney(r.amount,p.currency)}`)].join('\n'):'',
    inc?`${L.inc}:\n${inc}`:'',
    exc?`${L.exc}:\n${exc}`:'',
    days.length?`${L.itinerary}:\n${days.join('\n\n')}`:'',
    notes?`${/\bday\s*0?1\b/i.test(notes)&&!days.length?L.itinerary:L.notes}:\n${notes}`:'',
    /^https?:\/\//i.test(String(p.booking_url||''))?`${L.booking}: ${String(p.booking_url).trim()}`:'',
  ].filter(Boolean).join('\n\n');
}
// The day-wise plan alone ('' when the entry has none).
export function mtnCatalogueItinerary(pkg){
  const p=mtnCatalogueOf(pkg);
  if(!p) return '';
  const days=catDays(p), notes=String(p.notes||'').trim();
  const body=days.length?days.join('\n\n'):/\bday\s*0?1\b/i.test(notes)?notes:'';
  return body?`*${String(p.name).trim()}*\n\n${body}`:'';
}
// The itineraries built from catalogue packages, put on their package (mtn_days).
export function mtnWithItineraries(packages,itineraries){
  return (packages||[]).map(p=>{
    const it=taMatchItinerary(p,itineraries), plan=it?taItineraryPlan({},it):null;
    return plan?.days?.length?{...p,mtn_days:plan.days}:p;
  });
}
// The customer asks for the package as a whole ("package details", "what is included"), not one fact.
export function mtnWantsDetails(text){
  const t=String(text||'');
  return /\b(?:package|full|more|complete|all|trip|tour)\s+(?:the\s+)?(?:details?|info(?:rmation)?|vivar\w*)\b|\bdetails?\s+(?:please|pls|plz|venam|ayakk\w*|tharu\w*|parayu\w*|send|undo|of)\b|^\W*(?:send\s+)?(?:the\s+)?details?\W*$|\binclu(?:sions?|ded?)\b|\bexclu(?:sions?|ded?)\b|വിശദാംശ|വിവരങ്ങൾ|ഉൾപ്പെ/i.test(t);
}
function pkgLine(p){
  const cat=mtnCatalogueOf(p), cur=cat?.currency||p?.currency;
  const price=mtnCataloguePrice(cat)||mtnCataloguePrice(p);
  const nights=Number(p?.nights)||0;
  return `- id ${mtnPkgId(p)}: ${clip(p?.name,80)}${p?.destination?` (${clip(p.destination,40)})`:''}`
    +`${nights?`, ${nights}N/${nights+1}D`:''}${price?`, from ${clip(cur||'INR',4)} ${price}`:''}`
    +`${mtnHasMedia(p)?', has photos/video':''}`;
}

// ── One reply ────────────────────────────────────────────────────────────────
const SENTENCE_RE=/[^.!?…]+(?:[.!?…]+|$)/gu;
// The prompt's language rules for the chat's language (one language for the whole chat).
function mtnLanguageRules(lang){
  const common='- Use this ONE language in every message — "answer" and "reply" alike — for the whole chat. Never switch, not even for one message, unless the customer asks for the other language. Suggested lines in the agency instructions or the package knowledge (and their greeting) are said in this language. This rule overrides any language rule written there.';
  if(lang==='en') return ['LANGUAGE — English (the customer writes in English):',
    '- Reply only in simple, clear, polite English. No Malayalam words or Malayalam script at all.',common];
  const ml=['- Short, simple everyday Malayalam (Malayalam script) mixed with English words: package / place names, dates, prices and travel words (package, booking, train, flight, room sharing, itinerary, confirm, advance, details) stay in English.',
    '- Never write long Malayalam paragraphs: one or two short Malayalam sentences per message; fares, dates and inclusions as short lines. Keep every sentence simple so its spelling and grammar are correct and natural — and keep the Malayalam: never send a whole message in English.',
    '- Malayalam quality matters most: natural, polite Kerala Malayalam as a person at KMC would text it (ഉണ്ട്, ആണ്, പറയാമോ, അറിയിക്കാം…), correct spelling in Malayalam script — never Manglish (Malayalam in English letters), never word-for-word translations from English.'];
  if(lang==='ml') return ['LANGUAGE — Malayalam (the customer writes in Malayalam / Manglish):',...ml,common];
  return ['LANGUAGE — Malayalam (the default: the customer has not written clearly in English):',
    '- Malayalam comes first: write in short, simple Malayalam mixed with English as below — the greeting too, even when the agency\'s greeting above is written in English (say it in Malayalam). Switch to English only once the customer writes whole messages in English or asks for English.',...ml,common];
}

// The AI's reply → one WhatsApp message: list markers, headings and bold dropped, blank-line
// runs closed up, and only the first question kept (one question per reply).
export function mtnCleanReply(input){
  const raw=Array.isArray(input)?input.map(x=>String(x??'')).join('\n'):String(input??'');
  const lines=raw.replace(/\r/g,'').split('\n')
    .map(l=>l.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/,'').replace(/^#+\s*/,'').replace(/\*{1,2}([^*\n]+?)\*{1,2}/g,'$1').trim())
    .filter(Boolean);
  let asked=false;
  const kept=[];
  for(const line of lines){
    const parts=(line.match(SENTENCE_RE)||[line]).map(x=>x.trim()).filter(Boolean).filter(sn=>{
      if(!/\?/.test(sn)) return !asked;  // nothing after the question
      if(asked) return false;
      asked=true; return true;
    });
    if(parts.length) kept.push(parts.join(' '));
  }
  let out=kept.join('\n').trim();
  if(out.length>MTN_REPLY_MAX) out=out.slice(0,MTN_REPLY_MAX).replace(/\s+\S*$/,'')+'…';
  return out;
}

// The answer to what the customer asked, sent before the question as its own WhatsApp message:
// list markers kept (an answer may list dates or fares), headings and markdown bold dropped, and
// no question in it — the question goes in the second message.
export const MTN_ANSWER_MAX=1500;
export function mtnCleanAnswer(input){
  const raw=Array.isArray(input)?input.map(x=>String(x??'')).join('\n'):String(input??'');
  const lines=raw.replace(/\r/g,'').split('\n')
    .map(l=>l.replace(/^#+\s*/,'').replace(/\*{2}([^*\n]+?)\*{2}/g,'$1').trim())
    .map(l=>(l.match(SENTENCE_RE)||[l]).map(x=>x.trim()).filter(sn=>sn&&!/\?/.test(sn)).join(' '))
    .filter(Boolean);
  let out=lines.join('\n').trim();
  if(out.length>MTN_ANSWER_MAX) out=out.slice(0,MTN_ANSWER_MAX).replace(/\s+\S*$/,'')+'…';
  return out;
}
// The customer asks for the itinerary / day-wise plan (English, Manglish, Malayalam; common typos).
export function mtnWantsItinerary(text){
  return /\b(?:it[ei]?n[ae]?r[ae]?r?[iy]e?s?|day[\s-]*(?:wise|by[\s-]*day)|full\s+plan|trip\s+plan|tour\s+plan|schedule|programme)\b|ഇറ്റിന|ഐറ്റിന|യാത്രാ\s*പ്ലാൻ|ദിവസവാര|ഷെഡ്യൂൾ/i.test(String(text||''));
}
// A long text in WhatsApp-sized pieces, cut at line breaks.
export function mtnSplitWa(text,max=MTN_WA_MAX){
  const parts=[];let cur='';
  for(const line of String(text||'').split('\n')){
    const next=cur?`${cur}\n${line}`:line;
    if(next.length>max&&cur){parts.push(cur);cur=line.slice(0,max);}
    else cur=next.slice(0,max);
  }
  if(cur.trim()) parts.push(cur);
  return parts;
}
// A day-by-day plan in a message (an itinerary, typed by the team or sent earlier): three or more
// "Day 1" / "ദിവസം 1" / "1-ാം ദിവസം" markers.
export function mtnLooksLikeItinerary(text){
  const t=String(text||'');
  const n=(t.match(/(?:\bday\s*[-:]?\s*\d{1,2}\b|ദിവസം\s*[-:]?\s*\d{1,2}|\d{1,2}\s*(?:-?\s*ാം|ആം)?\s*ദിവസം)/gi)||[]).length;
  return n>=3;
}
// Was the itinerary already sent in this chat? Asked for and sent (the chat-level flag), the PDF
// sent for it, or a day-by-day plan / the itinerary's own opening line among the recent messages
// from us (the bot or the team). Then the final message leaves it out.
export function mtnItinAlreadySent({sent=false,history=[],itinerary=''}={}){
  if(sent) return true;
  const head=String(itinerary||'').split('\n').map(x=>x.trim()).find(x=>x.length>=15)||'';
  const key=head.replace(/\s+/g,' ').slice(0,40).toLowerCase();
  return (Array.isArray(history)?history:[]).some(h=>{
    if(!h||h.role==='user') return false;
    const c=String(h.content||'');
    return /\[itinerary sent\]/.test(c)||mtnLooksLikeItinerary(c)||(key&&c.replace(/\s+/g,' ').toLowerCase().includes(key));
  });
}
// The messages for one turn, in order: what the customer asked for (the client's itinerary when
// they asked for it and the package has one, else the AI's answer), then the reply with the next
// question. Empty parts are left out.
export function mtnTurnMessages({itinerary='',answer='',reply=''}={}){
  const it=String(itinerary||'').trim(), an=String(answer||'').trim(), re=String(reply||'').trim();
  return [...(it?mtnSplitWa(it):an?[an]:[]),...(re?[re]:[])];
}

// ── Script (no AI): one Malayalam message ────────────────────────────────────
// ── One language per chat ──
// The customer asks for a language: "reply in English", "english please", "malayalathil parayamo"…
export function mtnLangRequest(text){
  const t=String(text||'').toLowerCase();
  if(/\b(?:in|reply in|talk in|speak in|chat in|use|only|switch to|change to)\s+english\b|\benglish\s*(?:please|pls|plz|il|ilu|mathi|venam|only)\b|^english\W*$|ഇംഗ്ലീഷ്/.test(t)) return 'en';
  if(/\bmalayal[ae]?m?\w*|\bmalayalathil\b|മലയാള/.test(t)) return 'ml';
  return '';
}
const MANGLISH=/\b(?:ethra|ethre|entha|enthu|enth|undo|undu|und|illa|venam|veno|vendi|aano|ano|aanu|anu|ayakk\w*|ayachu|tharam|tharumo|kittum\w*|parayam\w*|paranju|mathi|onnu|evide|eppo|eppol|engane|alle|aa+no|cheyy\w*|kond\w*|nokk\w*|kuttik\w*|kutti|per|vayas\w*|sheri|shari|okke|ningal\w*|njan|njangal\w*|ente|enik\w*|varum|pokan|povan|poya|paisa|rate\w*nu|aakum|akum|ariy\w*|kanum|kaanum|pattum|pattumo|cheyyamo|thanne|ithu|athu|athinu|ivide|avide)\b/;
// (Politeness — thank you, please, hello — is said in English by everyone: it doesn't count.)
const ENGLISH_WORDS=/\b(?:give|send|show|tell|share|what|which|when|where|how|much|many|want|need|looking|interested|available|we|my|me|your|is|are|the|for|and|can|could|would|should|do|does|any|about|there|have|has|this|that|with|i'm|i am|i|to|know|like|get|of|it)\b/g;
// The language a message is clearly written in: 'ml' (Malayalam script or Manglish), 'en', or ''
// when it does not say ("hi", "ok", "Kashmir", "january", "12").
export function mtnDetectLang(text){
  const t=String(text||'');
  const mal=(t.match(/[\u0D00-\u0D7F]/g)||[]).length, lat=(t.match(/[a-z]/gi)||[]).length;
  if(mal>=2&&mal>=lat/3) return 'ml';
  const low=t.toLowerCase();
  if(MANGLISH.test(low)) return 'ml';
  // Travel words (package, tour, adults, kids, price…) are said in Manglish too: only plain English
  // words count.
  // Malayalam first: English only when the message is clearly written in English — two plain
  // English words or more, and a good share of the message ("what is the price", "how much"), not
  // one "please" in "Kashmir package details please".
  const en=(low.match(ENGLISH_WORDS)||[]).length, words=(low.match(/[a-z']+/g)||[]).length;
  if((en>=2||(en>=1&&words>=3))&&en/Math.max(1,words)>=0.3) return 'en';
  return '';
}
// The chat's language for this turn: a request wins; otherwise the language already set stays;
// otherwise the first clear message sets it. '' while not known yet.
// Malayalam has priority: an English chat goes back to Malayalam when the customer writes in
// Malayalam (script or Manglish); a Malayalam chat turns English only when they ask for it.
export function mtnChatLang(st,text){
  const req=mtnLangRequest(text);
  if(req) return req;
  if(st?.lang==='ml') return 'ml';
  if(st?.lang==='en') return mtnDetectLang(text)==='ml'?'ml':'en';
  return mtnDetectLang(text);
}
const ASK_EN={
  destination:'Which package are you looking for?',
  date:'When would you like to travel? The month is fine.',
  travellers:'How many people are travelling?',
  kids_ages:'How old are the kids?',
  boarding:'Which railway station in Kerala would you like to board from?',
  sharing:'Which room sharing would you like?',
  name:'May I have your name?',
};
// Short, simple Malayalam mixed with English, as people in Kerala text.
const ASK_ML={
  destination:'ഏത് package ആണ് നോക്കുന്നത്?',
  date:'Travel date ഏതാണ്? Month പറഞ്ഞാലും മതി.',
  travellers:'എത്ര പേരുണ്ട് trip-ൽ?',
  kids_ages:'Kids-ന്റെ age എത്രയാണ്?',
  boarding:'Kerala-യിൽ ഏത് railway station-ൽ നിന്നാണ് കയറുന്നത്?',
  sharing:'Room sharing ഏതാണ് വേണ്ടത്?',
  name:'നിങ്ങളുടെ പേര് പറയാമോ?',
};
// ── Children: age groups and child fares from the package's own "CHILD FARES" lines ──
// "- Below 5 years: ₹800 — …", "- 5–10 years: … ₹19,600 … ₹24,999", "- Above 10 years: full adult fare."
export function mtnChildFares(pkg){
  const kb=String(pkg?.mtn_kb||'');
  const at=kb.search(/CHILD FARES/i); if(at<0) return [];
  const out=[];
  for(const line of kb.slice(at).split('\n').slice(1)){
    const m=/^\s*-\s*([^:]{3,40}?):\s*(.+)$/.exec(line);
    if(!m){ if(out.length&&!line.trim().startsWith('-')) break; continue; }
    const label=m[1].trim(), text=m[2].trim(), low=label.toLowerCase();
    let min=0, max=99, n;
    if((n=/(?:below|under|less than)\s*(\d{1,2})/.exec(low))) max=Number(n[1])-0.01;
    else if((n=/(\d{1,2})\s*[–-]\s*(\d{1,2})/.exec(low))){ min=Number(n[1]); max=Number(n[2]); }
    else if((n=/(?:above|over|more than)\s*(\d{1,2})/.exec(low))) min=Number(n[1])+0.01;
    else continue;
    const amounts=[...new Set((text.match(/₹\s?[\d,]+/g)||[]).map(x=>x.replace(/\s/g,'')))];
    const nums=amounts.map(a=>Number(a.replace(/[₹,]/g,''))).filter(Boolean);
    const fare=/\bfree\b/i.test(text)&&!nums.length?{kind:'free'}:/full\b/i.test(text)&&!nums.length?{kind:'full'}
      :nums.length?{kind:'amount', lo:Math.min(...nums), hi:Math.max(...nums)}:{kind:'confirm'};
    out.push({label, min, max, fare, text});
  }
  return out;
}
const inrN=n=>'₹'+Number(n).toLocaleString('en-IN');
function childGroupLabel(g,en){
  if(g.max<99&&g.min===0) return en?`Below ${Math.round(g.max)} years`:`${Math.round(g.max)} വയസ്സിൽ താഴെ`;
  if(g.max>=99) return en?`Above ${Math.round(g.min)} years`:`${Math.round(g.min)} വയസ്സിന് മുകളിൽ`;
  return en?`${g.min}–${g.max} years`:`${g.min}–${g.max} വയസ്സ്`;
}
function childFareText(g,en){
  const f=g.fare;
  if(f.kind==='free') return en?'Free':'ഫ്രീ';
  if(f.kind==='full') return en?'Full fare':'ഫുൾ fare';
  if(f.kind==='confirm') return en?'KMC will confirm':'KMC confirm ചെയ്യും';
  if(/less than the package fare/i.test(g.text)) return en?`${inrN(f.lo)} less than the package fare`:`Package fare-ൽ നിന്ന് ${inrN(f.lo)} കുറവ്`;
  const note=/cable car/i.test(g.text)?(en?' (Cable Car ticket)':' (Cable Car ticket മാത്രം)'):'';
  return (f.lo===f.hi?inrN(f.lo):`${inrN(f.lo)} – ${inrN(f.hi)}`)+note;
}
// The age question with the age groups (and their child fares, when the package gives them).
// The child rates of the catalogue entry as lines ("Child (with bed) (5–11 years) – INR 19,600").
function catChildLines(pkg){
  const p=mtnCatalogueOf(pkg);
  return mtnCatalogueChildRates(p).map(r=>`${CAT_LABELS.en[r.key]}${r.age?` (${ageText(r.age)})`:''} – ${mtnMoney(r.amount,p.currency)}`);
}
export function mtnKidsAgeAsk(st,pkg){
  const en=st?.lang==='en', many=Number(st?.kids)>1, groups=mtnChildFares(pkg), cat=catChildLines(pkg);
  const q=en?(many?'How old are the children?':'How old is the child?'):(many?'കുട്ടികളുടെ പ്രായം എത്രയാണ്?':'കുട്ടിയുടെ പ്രായം എത്രയാണ്?');
  // Rates set in the catalogue come first; the built-in ones only when it has none.
  if(cat.length) return [en?'Child fares:':'കുട്ടികളുടെ നിരക്ക്:',...cat.map(x=>`• ${x}`),q].join('\n');
  if(!groups.length) return en?`${q} (Below 5 / 5–10 / Above 10 years)`:`${q} (5 വയസ്സിൽ താഴെ / 5–10 വയസ്സ് / 10 വയസ്സിന് മുകളിൽ)`;
  return [en?'Child fares:':'കുട്ടികളുടെ നിരക്ക്:',...groups.map(g=>`• ${childGroupLabel(g,en)} – ${childFareText(g,en)}`),q].join('\n');
}
// Each child's fare once the ages are known ("7" → "5–10 വയസ്സ് – ₹19,600 – ₹24,999"); an age on
// the boundary of two groups is left to KMC. '' when the package gives no child fares.
export function mtnKidFares(st,pkg){
  const groups=mtnChildFares(pkg), en=st?.lang==='en', cat=catChildLines(pkg);
  if(cat.length) return /\d/.test(String(st?.kidsAges||''))?`🎫 Child fare:\n${cat.map(x=>`• ${x}`).join('\n')}`:'';
  // "below 5" (the group picked from the options) counts as an age inside it.
  const raw=String(st?.kidsAges||'').replace(/(?:below|under)\s*(\d{1,2})/gi,(m,n)=>String(Math.max(0,Number(n)-1)));
  const ages=(raw.match(/\d{1,2}/g)||[]).map(Number).slice(0,6);
  if(!groups.length||!ages.length) return '';
  const lines=ages.map(a=>{
    const hit=groups.filter(g=>a>=g.min&&a<=g.max);
    const head=en?`${a} yrs`:`${a} വയസ്സ്`;
    return hit.length===1?`${head} – ${childFareText(hit[0],en)}`:`${head} – ${en?'KMC will confirm':'KMC confirm ചെയ്യും'}`;
  });
  return `🎫 Child fare: ${lines.join(' · ')}`;
}
export function mtnAskNext(st,{knownName='',pkg=null}={}){
  const next=mtnMissing(st,{knownName})[0];
  const en=st?.lang==='en';
  if(next==='kids_ages') return mtnKidsAgeAsk(st,pkg);
  if(next==='sharing') return en?`Which room sharing would you like — ${(st.sharingOptions||[]).join(' / ')}?`:`Room sharing ഏതാണ് വേണ്ടത് — ${(st.sharingOptions||[]).join(' / ')}?`;
  return next?(en?ASK_EN:ASK_ML)[next]:'';
}
// The few fixed lines the bot says itself, in the chat's language.
export function mtnLine(key,lang,v=''){
  const en=lang==='en';
  if(key==='ok') return en?'OK 👍':'ശരി 👍';
  if(key==='picked') return en?`Great, ${v} 👍`:`ശരി, ${v} 👍`;
  if(key==='handover') return en?'Sure 👍 Our team will contact you shortly 🙏':MTN_HANDOVER_TEXT;
  return '';
}
export const MTN_HANDOVER_TEXT='ശരി 👍 ഞങ്ങളുടെ ടീം ഉടനെ നിങ്ങളെ ബന്ധപ്പെടും 🙏';
// Only when the AI is unavailable — with the AI the greeting comes from the agency's prompt.
export function mtnFallbackGreeting(agency,{name='',lang='en'}={}){
  const n=firstName(name);
  if(lang==='ml') return `നമസ്കാരം${n?` ${n}`:''} 😊 ${agency||MTN_DEFAULT_NAME}-ലേക്ക് സ്വാഗതം!\nഏത് destination / package ആണ് നോക്കുന്നത്?`;
  return `Welcome to ${agency||MTN_DEFAULT_NAME}${n?`, ${n}`:''}! 😊\nWhich destination or travel package are you looking for?`;
}
// The final handover (KMC's format): every detail recorded, the package rate and booking advance
// (only where known — never invented), the client's Malayalam itinerary inside the same message,
// then the team's sign-off. One WhatsApp message; split only past WhatsApp's length limit
// (summary · itinerary · sign-off). Each line is left out when its detail is not known.
export const MTN_WA_MAX=3900;
const inr=(n,cur='INR')=>clip(cur||'INR',4)!=='INR'?mtnMoney(n,cur):`₹${Number(n).toLocaleString('en-IN')}`;
// "Kerala Mountaineering Club" → "KMC"; one word stays as it is.
export function mtnTeamName(agency){
  const words=clip(agency||MTN_DEFAULT_NAME,60).split(' ').filter(w=>/\p{L}/u.test(w)&&!/^(of|and|the|&)$/i.test(w));
  return words.length>1?words.map(w=>w[0].toUpperCase()).join(''):(words[0]||MTN_DEFAULT_NAME);
}
export function mtnPackageRate(pkg,st){
  if(!pkg) return 0;
  // The fare for the route and room sharing chosen (which the catalogue does not list), else the
  // catalogue's adult rate.
  if(pkg.mtn_fares){
    const route=st?.route==='delhi'||st?.route==='srinagar'?st.route:'kerala';
    const fare=Number(pkg.mtn_fares?.[route]?.[st?.sharing])||0;
    return fare||(route==='kerala'&&pkg.mtn_catalogue?mtnCataloguePrice(pkg.mtn_catalogue):0);
  }
  return mtnCataloguePrice(pkg);
}
// The final message's wording (Travel Settings → Mountaineers → ✏️ Final message); {team} = the
// team name ("KMC"). Every key can be changed; an empty one keeps this default.
export const MTN_HANDOVER_TEXT_DEFAULTS={
  opening:'ശരി! നിങ്ങളുടെ എല്ലാ വിവരങ്ങളും ഞങ്ങൾ രേഖപ്പെടുത്തിയിട്ടുണ്ട്.',
  package:'🌴',
  departure:'📍 Departure',
  date:'📅 Travel Date',
  adults:'👥 Adults',
  children:'🧒 Children',
  ages:'വയസ്സ്',
  room:'🛏️ Room Preference',
  sharing:'Sharing',
  flight:'✈️ One-way Flight',
  upgrade:'🚆 Train Upgrade',
  upgrade_note:'അധികം / ഒരാൾക്ക് (ലഭ്യത KMC ഉറപ്പാക്കും)',
  rate:'💰 Package Rate',
  per_person:'/ ഒരാൾക്ക്',
  rate_flight:'ഫ്ലൈറ്റ് നിരക്കും ട്രെയിൻ ചാർജ് കുറവും പരിശോധിച്ച ശേഷം ഫൈനൽ തുക അറിയിക്കും',
  advance:'💳 Booking Advance',
  itinerary:'📋 യാത്രയുടെ വിശദമായ Full Itinerary താഴെ നൽകുന്നു.',
  closing:'ഇനിയുള്ള കാര്യങ്ങൾക്കായി {team} ടീം നിങ്ങളെ ബന്ധപ്പെടും.\n\nനിങ്ങളുടെ താൽപര്യത്തിന് നന്ദി!',
  signoff:'Team {team}',
};
// The same lines for a chat in English (used where the client has not changed that line in the CRM).
export const MTN_HANDOVER_TEXT_EN={
  opening:'Great! We have noted all your details.',
  ages:'yrs',
  upgrade_note:'extra / person (KMC will confirm availability)',
  per_person:'/ person',
  rate_flight:'The final amount will be shared after checking the flight fare and the train-fare deduction',
  itinerary:'📋 The full itinerary is below.',
  closing:'The {team} team will contact you for the next steps.\n\nThank you for your interest!',
};
// The 2nd AC upgrade fares per person (edited fares win over these).
export function mtnUpgrades(fares){
  const o={};
  for(const [k,v] of Object.entries(MTN_UPGRADES)) o[k]={label:v.label,fare:Number(fares?.[k])>0?Number(fares[k]):v.fare};
  return o;
}
export function mtnHandoverParts(st,{pkg=null,agency='',itinerary='',text={},upgrades=null,lang=''}={}){
  const team=mtnTeamName(agency);
  const t={...MTN_HANDOVER_TEXT_DEFAULTS,...((lang||st?.lang)==='en'?MTN_HANDOVER_TEXT_EN:{})};
  for(const [k,v] of Object.entries(text||{})) if(Object.hasOwn(t,k)&&String(v||'').trim()) t[k]=String(v).replace(/\r/g,'').trim();
  const fill=v=>v.replace(/\{team\}/g,team);
  const up=mtnUpgrades(upgrades);
  const departure=st?.route==='delhi'?'Delhi':st?.route==='srinagar'?'Srinagar':st?.boarding;
  const rate=mtnPackageRate(pkg,st);
  const kids=Number(st?.kids)||0;
  const upg=st?.upgrade&&up[st.upgrade];
  const details=[
    departure?`${t.departure}: ${clip(departure,40)}`:'',
    st?.date?`${t.date}: ${clip(st.date,40)}`:'',
    st?.adults?`${t.adults}: ${st.adults}`:'',
    kids?`${t.children}: ${kids}${st.kidsAges?` (${clip(st.kidsAges,30)} ${t.ages})`:''}`:'',
    kids&&st.kidsAges&&mtnKidFares({...st,lang:(lang||st?.lang)},pkg)?mtnKidFares({...st,lang:(lang||st?.lang)},pkg):'',
    st?.sharing?`${t.room}: ${st.sharing} ${t.sharing}`:'',
    st?.flight?`${t.flight}: ${clip(st.flight,60)}`:'',
    upg?`${t.upgrade}: ${upg.label} — ${inr(upg.fare)} ${t.upgrade_note}`:'',
  ].filter(Boolean).join('\n');
  // Blocks with a blank line between them, as in KMC's own message.
  const summary=[fill(t.opening),
    `${t.package} ${clip(pkg?.name||st?.destination,80)}`,details,
    // One way by flight: the price is recalculated by KMC — never quoted before the flight fare is checked.
    st?.flight?`${t.rate}: ${t.rate_flight}`
      :rate?`${t.rate}: ${inr(rate,mtnCatalogueOf(pkg)?.currency)} ${t.per_person}`:'',
    pkg?.mtn_advance?`${t.advance}: ${inr(pkg.mtn_advance)}`:'',
    itinerary?fill(t.itinerary):''].filter(Boolean).join('\n\n');
  const close=[fill(t.closing),fill(t.signoff)].filter(Boolean).join('\n\n');
  const whole=[summary,itinerary,close].filter(Boolean).join('\n\n');
  if(whole.length<=MTN_WA_MAX) return [whole];
  // Too long for one WhatsApp message: the summary, the itinerary (in pieces at line breaks), the sign-off.
  const parts=[summary];
  let cur='';
  for(const line of String(itinerary).split('\n')){
    const next=cur?`${cur}\n${line}`:line;
    if(next.length>MTN_WA_MAX&&cur){parts.push(cur);cur=line.slice(0,MTN_WA_MAX);}
    else cur=next.slice(0,MTN_WA_MAX);
  }
  if(cur&&`${cur}\n\n${close}`.length<=MTN_WA_MAX) parts.push(`${cur}\n\n${close}`);
  else{ if(cur) parts.push(cur); parts.push(close); }
  return parts;
}
export function mtnDoneText(st,{knownName='',withItinerary=false}={}){
  const n=firstName(st?.name||knownName);
  const sum=[st.destination,st.date,mtnTravellersText(st),st.boarding,st.sharing&&`${st.sharing} sharing`].filter(Boolean).join(' · ');
  return `സൂപ്പർ${n?` ${n}`:''} 👍 എല്ലാ വിവരങ്ങളും കിട്ടി (${sum}).`
    +(withItinerary?' ട്രിപ്പിന്റെ ഫുൾ ഐറ്റിനററി താഴെ അയക്കുന്നുണ്ട്.':'')
    +' ലഭ്യതയും ബെസ്റ്റ് റേറ്റും നോക്കിയിട്ട് ഞങ്ങളുടെ ടീം ഉടനെ നിങ്ങളെ ബന്ധപ്പെടും 🙏';
}

// Plain reading of a message without the AI: a travellers count ("4 people", "2 adults 1 kid"),
// a name after "I'm / my name is", a month or date, a package / destination named.
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
export function mtnReadPlain(text,{packages=[],step=''}={}){
  const t=String(text||'').trim();
  const low=t.toLowerCase();
  const out={};
  const adults=/(\d{1,2})\s*(?:adults?|people|persons?|pax|members?|of us|guys|friends|ppl)\b/i.exec(t);
  const kids=/(\d{1,2})\s*(?:kids?|child(?:ren)?|babies|baby|infants?)\b/i.exec(t);
  if(adults) out.adults=Number(adults[1]);
  if(kids) out.kids=Number(kids[1]);
  if(!adults&&step==='travellers'){const n=/^\s*(\d{1,2})\s*$/.exec(t);if(n)out.adults=Number(n[1]);}
  if(step==='kids_ages'&&!adults){
    // "below 5" / "5 വയസ്സിൽ താഴെ" picks the group, not the age 5.
    const below=/(?:below|under|less than|താഴെ|tha+z?he|ta+zhe)/i.test(t), ages=t.match(/\d{1,2}/g);
    if(ages) out.kidsAges=below&&ages.length===1?`below ${ages[0]}`:ages.slice(0,6).join(', ');
  }
  if(step==='boarding'&&/^[\p{L} .-]{3,30}$/u.test(t)&&t.split(/\s+/).length<=3) out.boarding=t.replace(/\b\w/g,ch=>ch.toUpperCase());
  if(step==='sharing'){const m=/\b(double|triple|quad)\b/i.exec(t);if(m)out.sharing=m[1][0].toUpperCase()+m[1].slice(1).toLowerCase();}
  if(/\b(?:just me|only me|solo|alone)\b/i.test(t)) out.adults=1;
  if(/\b(?:couple|me and my (?:wife|husband|partner|gf|bf)|two of us)\b/i.test(t)&&!out.adults) out.adults=2;
  const nm=/\b(?:i am|i'm|im|my name is|this is|name is)\s+([A-Za-z][A-Za-z.'-]{1,20}(?:\s+[A-Za-z][A-Za-z.'-]{1,20})?)\s*$/i.exec(t);
  if(nm&&!/\b(?:planning|looking|interested|going|travel)/i.test(nm[1])) out.name=nm[1].replace(/\b\w/g,ch=>ch.toUpperCase());
  else if(step==='name'&&/^[A-Za-z][A-Za-z.' -]{1,40}$/.test(t)&&t.split(/\s+/).length<=3) out.name=t.replace(/\b\w/g,ch=>ch.toUpperCase());
  const dateHit=/\b(\d{1,2}(?:st|nd|rd|th)?\s*(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*\d{0,2}|\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?|next (?:week|month|weekend)|this (?:weekend|month)|tomorrow|christmas|new year)\b/i.exec(t);
  if(dateHit&&!(step!=='date'&&/^may$/i.test(dateHit[1].trim()))) out.date=dateHit[1].trim();
  const pkg=mtnMatchPackage(packages,t);
  if(pkg){out.pkgId=mtnPkgId(pkg);out.destination=clip(pkg.destination||pkg.name,60);}
  else if(step==='destination'&&t.split(/\s+/).length<=4&&!/[?]/.test(t)&&!MONTHS.some(m=>low.startsWith(m))&&!/^\d/.test(t)
    &&!/\b(?:hi|hello|hey|ok|okay|yes|no|price|cost|how|what|when|where|why)\b/i.test(t)) out.destination=clip(t.replace(/\b\w/g,ch=>ch.toUpperCase()),60);
  return out;
}

// Details (from the AI or mtnReadPlain) into the state. Returns {state, newDestination}.
export function mtnApply(st,d={},{packages=[]}={}){
  const s={...mtnStart(),...st,mediaSent:[...(st?.mediaSent||[])]};
  const before=s.destination;
  let pkg=d.pkgId?mtnFindPackage(packages,d.pkgId):null;
  if(!pkg&&d.destination) pkg=mtnMatchPackage(packages,d.destination);
  if(d.destination||pkg){
    s.destination=clip(pkg?.destination||d.destination||pkg?.name,60);
    s.pkgId=pkg?mtnPkgId(pkg):(norm(d.destination)===norm(before)?s.pkgId:'');
  }
  if(d.date) s.date=clip(d.date,40);
  if(Number(d.adults)>0&&Number(d.adults)<100) s.adults=Math.round(Number(d.adults));
  if(Number(d.kids)>=0&&Number(d.kids)<50&&d.kids!=null&&d.kids!=='') s.kids=Math.round(Number(d.kids));
  if(d.name) s.name=clip(d.name,40);
  if(d.kidsAges) s.kidsAges=clip(d.kidsAges,60);
  if(d.boarding) s.boarding=clip(d.boarding,40);
  if(d.sharing) s.sharing=clip(d.sharing,20);
  if(d.flight) s.flight=clip(d.flight,60);
  if(upgradeKey(d.upgrade)) s.upgrade=upgradeKey(d.upgrade);
  if(MTN_ROUTES.includes(d.route)) s.route=d.route;
  if(d.interest&&d.interest!=='unknown') s.interest=d.interest;
  const cur=s.pkgId?mtnFindPackage(packages,s.pkgId):null;
  s.askBoarding=!!cur?.mtn_boarding;
  s.sharingOptions=Array.isArray(cur?.mtn_sharing)?[...cur.mtn_sharing]:[];
  return {state:s,newDestination:!!s.destination&&norm(s.destination)!==norm(before)};
}

// ── AI ───────────────────────────────────────────────────────────────────────
// Package knowledge for the prompt: the built-in knowledge (pkg.mtn_kb) of the package being
// discussed, or of every built-in package while none is chosen yet, plus the shared rules.
// The client's own itinerary for a package (lt_mtn_itineraries) is added to that package's
// knowledge, so the AI's answers about the plan match what is sent at the end.
export const MTN_CATALOGUE_MAX=24000;
export function mtnPackageKnowledge(st,packages,{rules='',itineraries=[]}={}){
  const all=packages||[];
  const withKb=all.filter(p=>p?.mtn_kb);
  const cur=st?.pkgId?mtnFindPackage(all,st.pkgId):null;
  const own=cur?mtnItineraryFor(cur,itineraries):'';
  // Every catalogue entry in full, the one being discussed first.
  const cards=[];let used=0;
  for(const p of cur?[cur,...all.filter(x=>x!==cur)]:all){
    const card=mtnCatalogueCard(p,'en');
    if(!card||used+card.length>MTN_CATALOGUE_MAX) continue;
    used+=card.length;cards.push(`[id ${mtnPkgId(p)}]\n${card}`);
  }
  const catalogue=cards.length?['PACKAGE CATALOGUE — the agency\'s own entries, exactly as saved. Rules:',
    '- Copy every value exactly as written here: never round, reword, shorten, translate a price or leave out an item of a list you give.',
    '- When you give a package\'s price or details, always give its child rates too (with their ages) when they are listed.',
    '- A field that is not listed is not known: do not mention it, and never make it up. If asked, say the team will confirm.',
    '- Where the built-in knowledge says something else, the catalogue is right.',
    '',cards.join('\n\n---\n\n')].join('\n'):'';
  const list=cur?.mtn_kb?[cur]:cur?[]:withKb;
  const kb=withKb.length&&(list.length||rules)?[rules,...list.map(p=>{
    const it=mtnItineraryFor(p,itineraries);
    return it?`${p.mtn_kb}\n\nCLIENT ITINERARY (day-wise plan):\n${it}`:p.mtn_kb;
  })]:[];
  if(own&&!cur?.mtn_kb) kb.push(`CLIENT ITINERARY for ${clip(cur.name,80)}:\n${own}`);
  return [catalogue,...kb].filter(Boolean).join('\n\n');
}

// ── Client itineraries (Travel Settings → 🧭 Chat Style → Mountaineers → 📄 Itineraries) ──
// lt_mtn_itineraries: [{key, name, text}] — key is a built-in package id (kmc_kashmir, kmc_kad) or
// '' for one of the agency's own 📦 Packages, matched by name. Only these are ever sent: there is no
// built-in or automatic itinerary in this style.
export const MTN_ITIN_MAX=12, MTN_ITIN_TEXT_MAX=8000;
export function mtnNormalizeItineraries(raw){
  let list=raw;
  if(typeof raw==='string'){ try{ list=JSON.parse(raw||'[]'); }catch(e){ list=[]; } }
  const seen=new Set();
  return (Array.isArray(list)?list:[]).map(x=>({
    key:/^[a-z0-9_]{1,40}$/.test(String(x?.key||''))?String(x.key):'',
    name:clip(x?.name,80),
    // The heading sent on top of the itinerary (CRM: the box's title); '' = no heading.
    title:clip(x?.title,120),
    text:String(x?.text??'').replace(/\r/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,MTN_ITIN_TEXT_MAX),
  })).filter(x=>x.text&&(x.key||x.name)).filter(x=>{
    const k=x.key||`n:${norm(x.name)}`;
    if(seen.has(k)) return false;
    seen.add(k); return true;
  }).slice(0,MTN_ITIN_MAX);
}
export function mtnItineraryFor(pkg,itineraries){
  if(!pkg) return '';
  const id=mtnPkgId(pkg),name=norm(pkg.name);
  const hit=(itineraries||[]).find(x=>x.key&&x.key===id)||(itineraries||[]).find(x=>!x.key&&name&&norm(x.name)===name);
  if(!hit) return '';
  const title=clip(hit.title,120);
  // The title goes on top in bold, unless the text already starts with it.
  return title&&!norm(hit.text.split('\n')[0]).startsWith(norm(title))?`*${title}*\n\n${hit.text}`:hit.text;
}
// Malayalam check for the itinerary: at least 40% of its words are in Malayalam script (place
// names, prices and dates in English are fine).
export function mtnIsMalayalam(text){
  // By words (Malayalam vowel signs are not letters): place and train names may stay in English.
  const words=String(text||'').match(/[\p{L}\p{M}]+/gu)||[];
  if(!words.length) return false;
  const ml=words.filter(w=>/[\u0D00-\u0D7F]/.test(w)).length;
  return ml/words.length>=0.4;
}
// An itinerary typed in English → Malayalam, keeping its layout and every fact.
export function mtnTranslatePrompt(text){
  return {
    system:['Translate this travel itinerary into Malayalam (Malayalam script) for a customer on WhatsApp.',
      '- Keep the same lines, day headings, order and layout (line breaks, *bold* markers, emojis).',
      '- Keep every fact exactly: days, dates, prices, numbers, meal lists, inclusions and exclusions.',
      '- Place names, train names (e.g. Vande Bharat) and package names may stay in English letters.',
      '- Do not add, drop or summarise anything. Reply with the translated itinerary only.'].join('\n'),
    user:String(text||''),
  };
}
export function mtnBuildAiPrompt(st,{text='',agency='',mainPrompt='',kb='',packages=[],packageKnowledge='',history=[],knownName='',today=new Date(),first=false,previous=null}={}){
  const missing=mtnMissing(st,{knownName});
  const enough=mtnAskedEnough(st,{knownName});
  const skipped=(st?.skipped||[]).filter(Boolean);
  const have=mtnQualAnswers(st);
  const hist=(history||[]).slice(-12).map(h=>`${h?.role==='assistant'?'You':'Customer'}: ${clip(h?.content||h?.text,300)}`).join('\n');
  const system=[
    mainPrompt?`AGENCY INSTRUCTIONS (follow these first — tone, greeting, facts):\n${clip(mainPrompt,4000)}\n`:'',
    `You are a friendly travel consultant at ${agency||MTN_DEFAULT_NAME}, chatting with a customer on WhatsApp like a real person.`,
    '',
    ...mtnLanguageRules(st?.lang),
    '',
    'BE A TRAVEL CONSULTANT, NOT A QUESTIONNAIRE:',
    '- First understand what the customer actually wants and help with exactly that. Answer every question fully and at once — never hold an answer back to collect details first, and never insist on details before helping.',
    '- Gather the details naturally along the way, one at a time, only when it fits the conversation. There is no fixed sequence: follow the customer\'s lead and ask what is most relevant now.',
    '- Never ask for anything the customer already told you — check "Already known" below AND the recent chat (an earlier message counts).',
    '- If the customer skips or avoids a question, do not repeat it or push: keep helping with what they ask. The team can collect it later.',
    '',
    'HOW TO REPLY — answer first, then ask, as two WhatsApp messages:',
    '- "answer": when the customer asks for something (a question, fares, dates, inclusions, a policy, details), give the answer here in full, from the facts given here only (never invent prices, dates or inclusions; if you do not know, say the team will confirm). It is sent first, as its own message, with NO question in it. Leave it empty when the customer only answered your question.',
    '- "reply": 1–2 short sentences sent right after the answer as a second message — usually ONE relevant, natural question to keep the chat going. Never two questions. Do not repeat the answer here. When a question would feel pushy, "reply" may be a short friendly line or empty.',
    '- Children\'s ages: when you ask for them, list the age groups with their child fares from the package knowledge (e.g. 5 വയസ്സിൽ താഴെ / 5–10 വയസ്സ് / 10 വയസ്സിന് മുകളിൽ) so the customer sees the options; once the ages are given, tell each child\'s fare from the package knowledge.',
    '- "asking": which detail your "reply" asks for — destination, date, travellers, kids_ages, boarding, sharing or name — or empty when it asks none of them.',
    '',
    'UNDERSTAND LIKE A PERSON:',
    '- Read what the customer means, not just the words: use every clue — trip length ("11 days" = 10 nights), places, month, price, and the question you just asked. Short answers ("kashmir", "first one", "athu mathi", "same", "yes") answer your last question.',
    '- When you offered options and the customer repeats a word that fits one of them best, that is their choice: "kashmir" after "Kashmir Group Tour or Kashmir – Agra – Delhi?" means the Kashmir Group Tour; "agra" / "delhi" / "12 days" means Kashmir – Agra – Delhi. Take it and move on.',
    '- Never ask the same question twice in a row. If an answer is still a little unclear after you asked once, go with the most likely meaning, say it back in a few words (e.g. "ശരി, കാശ്മീർ ഗ്രൂപ്പ് ടൂർ 2027 👍") and ask the next thing — the customer will correct you if needed.',
    '- Never offer two options that are the same trip; never apologise for not understanding.',
    '- Warm, polite and natural, like a professional consultant texting. At most one emoji. No headings, bold, menus or "choose / select / reply with a number"; in "reply" no lists (short lines in "answer" are fine for fares or dates).',
    '- ITINERARY: when the customer asks for the itinerary / day-wise plan, set "itinerary": true. If the package is known and a CLIENT ITINERARY is given below for it, it is sent for you word for word as the answer — leave "answer" empty, do not retype or summarise it, and just ask the next question in "reply". If there is none, "answer" says the team will share the day-wise plan. If the package is not known yet, ask which package in "reply". Never write out a day-wise plan yourself.',
    '- PACKAGE DETAILS: when the customer asks for a package\'s details as a whole (what is included, full details) and the package is known and has a PACKAGE CATALOGUE entry, set "details": true and leave "answer" empty — the entry is sent for you word for word. For one single fact (a price, a child rate), answer it yourself with the catalogue\'s exact value.',
    '- If the customer sincerely asks whether they are talking to a bot, do not deny being an assistant: say you are the agency\'s assistant and the team is here too.',
    first&&previous?.name
      ?`- RETURNING CUSTOMER: ${previous.days<1?'earlier today':previous.days===1?'yesterday':`${previous.days} days ago`} they chatted with us about ${clip(previous.name,80)}${previous.pkgId?` (id ${clip(previous.pkgId,40)})`:''}. Unless their message already says what they want, politely ask — in the language style above — like: "Hello! We had a conversation ${previous.days<2?'recently':'a few days ago'} regarding ${clip(previous.name,80)}. Are you still interested in the same package, or would you like to explore another destination?" No full agency greeting. If they say yes / the same one, set package_id to that id. Do not assume or reuse any other earlier detail (date, travellers, station…) — ask again only what is needed. If they already asked something, answer it first.`
      :first
      ?'- THIS IS THE FIRST REPLY — a new enquiry: start with the greeting written in the agency instructions above; if they give none, greet like '+(st?.lang==='en'?'"Welcome to '+clip(agency||MTN_DEFAULT_NAME,60)+'! 😊 Which destination or travel package are you looking for?"':'"നമസ്കാരം! '+clip(agency||MTN_DEFAULT_NAME,60)+'-ലേക്ക് സ്വാഗതം 😊 ഏത് package ആണ് നോക്കുന്നത്?"')+'. Treat it as a brand-new enquiry: do not assume anything from any earlier chat. If the customer already asked something, answer it too.'
      :'- Do not greet again or re-introduce the agency.',
    '',
    'GOAL — while helping, find out naturally whether the customer is really interested, and over the conversation learn (any order that fits, one at a time): package / destination, departure date (a month is fine), number of travellers (adults and children), children\'s ages (when there are children), boarding station in Kerala (train packages starting in Kerala), room sharing (when the package has options), name.',
    `Still missing: ${missing.length?missing.join(', '):'nothing'}.`,
    enough.length?`Already asked twice — do NOT ask for these again (use them only if the customer gives them): ${enough.join(', ')}.`:'',
    skipped.length?`The customer passed over these — never ask for them again: ${skipped.join(', ')}.`:'',
    st?.sharingOptions?.length?`Room-sharing options for this package: ${st.sharingOptions.join(', ')}.`:'',
    `Already known: ${Object.keys(have).length?JSON.stringify(have):'nothing yet'}.`,
    !st?.pkgId&&Number(st?.pkgAsks)>0?`You have already asked which package ${st.pkgAsks===1?'once':`${st.pkgAsks} times`} — do not ask again: choose the package the customer most likely means and set package_id.`:'',
    knownName?`The customer's name is ${clip(knownName,40)} (do not ask for it).`:'',
    `Today is ${today.toISOString().slice(0,10)}.`,
    '',
    packages.length?`Our packages:\n${packages.slice(0,30).map(pkgLine).join('\n')}`:'',
    packageKnowledge?`PACKAGE KNOWLEDGE (the facts to answer from — follow its rules exactly):\n${packageKnowledge}`:'',
    kb?`Knowledge base:\n${clip(kb,6000)}`:'',
    '',
    'Answer with JSON only, no other text:',
    '{"answer":"","reply":"one question","asking":"","itinerary":false,"details":false,"destination":"","package_id":"","date":"","adults":0,"kids":0,"kids_ages":"","route":"","boarding_station":"","room_sharing":"","one_way_flight":"","train_upgrade":"","name":"","interest":"unknown","send_media":false,"send_doc":false,"handover":false}',
    '- destination/date/adults/kids/kids_ages/boarding_station/room_sharing/name: only what THIS customer message gives (empty or 0 otherwise). date as the customer said it, e.g. "12 March" or "April". kids_ages like "4, 8". room_sharing one of the package\'s options.',
    '- package_id: the id of the package the customer means. Leave it (and destination) empty only when it is really open — e.g. a first "Kashmir" with no other clue, when two Kashmir packages fit: then ask which one, once. After you have asked, pick the most likely one.',
    '- train_upgrade: "delhi" when the customer chooses the 2nd AC upgrade up to Delhi (onward & return), "full" for the full round trip; empty otherwise.',
    '- one_way_flight: when the customer wants to fly one way instead of the train, which way, e.g. "Kerala → Srinagar" or "Srinagar → Kerala" (empty otherwise).',
    '- route: "kerala", "delhi" or "srinagar" when the customer says where the trip should start and end (Kerala-to-Kerala, Delhi-to-Delhi, Srinagar-to-Srinagar); empty otherwise.',
    '- interest: how interested the customer seems in booking — "high", "medium", "low" or "unknown".',
    '- send_media: true only when the customer asks for photos, pics or a video.',
    '- send_doc: true only when the customer asks for the PDF / brochure / document. Never send anything the customer did not ask for.',
    '- handover: true when the customer clearly asks for a human / a call / to talk to someone, or the package knowledge says this request goes to the team at once (e.g. a refund / cancellation dispute). Then "reply" briefly says the team will help, with no question, and "answer" is empty.',
    '- In "reply", do NOT ask for a detail this message just gave you; ask for the next missing one (or, with nothing missing, a short closing line without a question).',
  ].filter(l=>l!=='').join('\n');
  const user=`${hist?`Recent chat:\n${hist}\n\n`:''}Customer: ${clip(text,1500)}`;
  return {system,user};
}
export function mtnParseAiReply(raw){
  if(!raw) return null;
  let o=null;
  const s=String(raw).trim().replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'');
  try{o=JSON.parse(s);}catch(e){
    const m=/\{[\s\S]*\}/.exec(s);
    if(m){try{o=JSON.parse(m[0]);}catch(e2){o=null;}}
  }
  if(!o||typeof o!=='object') return null;
  const reply=mtnCleanReply(o.reply??o.messages??'');
  let answer=mtnCleanAnswer(o.answer??'');
  if(answer&&norm(answer)===norm(reply)) answer='';  // the answer repeated as the reply: once
  if(!reply&&!answer&&o.details!==true) return null;
  const num=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?Math.round(n):0;};
  const interest=MTN_INTEREST.includes(String(o.interest||'').toLowerCase())?String(o.interest).toLowerCase():'unknown';
  const route=String(o.route||'').trim().toLowerCase();
  const asking=String(o.asking||'').trim().toLowerCase();
  return {reply,answer,asking:MTN_STEPS.includes(asking)?asking:'',itinerary:o.itinerary===true,...(o.details===true?{details:true}:{}),destination:clip(o.destination,60),pkgId:clip(o.package_id,40),date:clip(o.date,40),
    adults:num(o.adults),kids:num(o.kids),kidsAges:clip(o.kids_ages,60),route:MTN_ROUTES.includes(route)?route:'',
    boarding:clip(o.boarding_station,40),sharing:clip(o.room_sharing,20),flight:clip(o.one_way_flight,60),upgrade:upgradeKey(o.train_upgrade),name:clip(o.name,40),
    interest,sendMedia:o.send_media===true,sendDoc:o.send_doc===true,handover:o.handover===true};
}
// Customer asks for pictures / a video in plain words (Manglish too).
export function mtnWantsMedia(text){
  return /\b(?:pics?|pictures?|photos?|fotos?|images?|videos?|reels?|clips?)\b|ഫോട്ടോ|വീഡിയോ|ചിത്ര/i.test(String(text||''));
}
export function mtnWantsHuman(text){
  return /\b(?:talk|speak|chat|connect)\s+(?:to|with)\s+(?:an?\s+|the\s+|some\s*one|a\s+real\s+)?(?:agent|human|person|team|consultant|someone|executive|staff)\b|\bcall me\b|\bvilikk?(?:uka|amo|u)\b/i.test(String(text||''));
}
export function mtnIsRestart(text){
  return /^(?:hi+|hello+|hey+|hii+|hai+|helo+|namaskaram|നമസ്കാരം|ഹായ്|start|restart|start over|new trip|new booking)[!. ]*$/i.test(String(text||'').trim());
}

// ── The KMC style, edited in the CRM (Travel Settings → Chat Style → Mountaineers → ✏️) ──
// lt_mtn_kmc = {rules, packages, upgrades, handover}: rules '' / packages null / upgrades null /
// handover {} keep the built-in defaults (mountaineers-kb.js), so later fixes to them still reach
// clients who did not change that part.
export const MTN_KMC_MAX_PACKAGES=8, MTN_KMC_TEXT_MAX=15000;
const money=v=>{const n=Math.round(Number(v));return Number.isFinite(n)&&n>0&&n<10000000?n:0;};
export function mtnNormalizeKmc(raw){
  let o=raw;
  if(typeof raw==='string'){ try{ o=JSON.parse(raw||'{}'); }catch(e){ o={}; } }
  o=o&&typeof o==='object'&&!Array.isArray(o)?o:{};
  const text=v=>String(v??'').replace(/\r/g,'').trim().slice(0,MTN_KMC_TEXT_MAX);
  let packages=null;
  if(Array.isArray(o.packages)){
    const seen=new Set();
    packages=o.packages.filter(p=>p&&typeof p==='object'&&clip(p.name,80)).slice(0,MTN_KMC_MAX_PACKAGES).map((p,i)=>{
      const name=clip(p.name,80);
      let base=String(p.id||'').toLowerCase();
      if(!/^kmc_[a-z0-9_]{1,30}$/.test(base)) base=`kmc_${norm(name).replace(/ /g,'_').replace(/[^a-z0-9_]/g,'').slice(0,24)||`pkg${i+1}`}`;
      let id=base,n=2;
      while(seen.has(id)) id=`${base.slice(0,30)}_${n++}`;
      seen.add(id);
      const list=Array.isArray(p.sharing)?p.sharing:String(p.sharing||'').split(/[,/]+/);
      const sharing=[...new Set(list.map(x=>clip(x,20)).filter(Boolean).map(x=>x[0].toUpperCase()+x.slice(1)))].slice(0,4);
      const fares={};
      for(const r of MTN_ROUTES){
        const row={};
        for(const sh of sharing){const v=money(p.fares?.[r]?.[sh]);if(v)row[sh]=v;}
        if(Object.keys(row).length) fares[r]=row;
      }
      const nights=Math.round(Number(p.nights));
      return {id,name,destination:clip(p.destination,60)||name,nights:nights>0&&nights<61?nights:0,sharing,
        boarding:p.boarding!==false,fares,advance:money(p.advance),kb:text(p.kb)};
    });
    if(!packages.length) packages=null;
  }
  let upgrades=null;
  if(o.upgrades&&typeof o.upgrades==='object'){
    const u={};
    for(const k of Object.keys(MTN_UPGRADES)){const v=money(o.upgrades[k]);if(v)u[k]=v;}
    upgrades=Object.keys(u).length?u:null;
  }
  const handover={};
  if(o.handover&&typeof o.handover==='object')
    for(const k of Object.keys(MTN_HANDOVER_TEXT_DEFAULTS)){const v=String(o.handover[k]??'').replace(/\r/g,'').trim().slice(0,600);if(v)handover[k]=v;}
  return {rules:text(o.rules),packages,upgrades,handover};
}
// An edited package in the shape of the 📦 Packages records the flow reads.
export function mtnKmcPackage(p){
  const all=Object.values(p.fares||{}).flatMap(r=>Object.values(r)).filter(Boolean);
  return {Id:p.id,name:p.name,destination:p.destination,nights:p.nights,price:all.length?Math.min(...all):0,currency:'INR',
    mtn_kb:p.kb||`${p.name}`,mtn_boarding:!!p.boarding,mtn_sharing:[...p.sharing],mtn_fares:p.fares,...(p.advance?{mtn_advance:p.advance}:{})};
}
// The other way, for the CRM's editor.
export function mtnKmcEditable(p){
  return {id:p.Id,name:p.name,destination:p.destination,nights:p.nights||0,sharing:[...(p.mtn_sharing||[])],boarding:!!p.mtn_boarding,
    fares:JSON.parse(JSON.stringify(p.mtn_fares||{})),advance:p.mtn_advance||0,kb:p.mtn_kb||''};
}
