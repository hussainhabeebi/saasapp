/* ═══════════════════════════════════════════════════════════════════════════
   AIRINDIA CHAT STYLE — menu → booking → "Travel Details" form → checkout on the portal
   Flights → ⚙️ Travel Settings → 🧭 Chat Style → "Airindia". Optional and off by default.
   The same shape as the Air India WhatsApp assistant:

     1. Greeting      "Greetings! I'm {bot}, and I'm here to answer your questions about travelling
                      with {agency} … Click MENU to choose a topic or simply enter your question."
                      + a Menu list (Booking, Baggage, Check-in & documents, Manage booking, Agent)
     2. Booking       "Please choose a subcategory or simply enter your question." → Book a flight
     3. Travel form   a native WhatsApp form (Flow) "Travel Details": Origin, Destination,
                      Departure Date, Adults (12+ yrs), Children (2–11 yrs), Infants (<2 yrs).
                      Without the WhatsApp Cloud API the same questions go as a message and the
                      customer's typed reply is read.
     4. Search card   "✈️ Flight Search Details" (departure, arrival, date, travellers) with
                      Proceed / Edit details buttons.
     5. Flights       Proceed → live fares from the agency's flight suppliers, listed the Air India
                      way ("—— Non-Stop Flights ——", ✈️ flight, 🛫 time → 🛬 time | ⏱️ duration,
                      *Economy* from INR …) with a "Please select from the options above." list.
     6. Checkout      the chosen flight's "Continue booking" button opens the booking site to add
                      passengers and pay. Without live fares (none connected, nothing found) the
                      button opens the agency's booking portal with the search filled in instead.

   Typed questions anywhere (or voice notes, as their transcript): answered ONLY from the bot prompt,
   knowledge base and the agency's catalogues — a product question gets that catalogue's list, and an
   item tapped from it comes with its photos, video and PDF; anything else gets one short sentence,
   then the customer's current step again 5 seconds later. A question none of them cover gets no
   reply at all: the bot waits for the next question, and the team gets a private note.
   Pure (no I/O) — storage, the AI call, the form and WhatsApp sends live in worker.js.
   ═══════════════════════════════════════════════════════════════════════════ */

import {rv1ParseDate} from './hospitality-resorts-v1.js';

export const AIRINDIA_STYLE='airindia';
export const AIR_PREFIX='AIR:';
export const AIR_FORM_SCREEN='TRAVEL_DETAILS';
// Bumped when the form changes: a new WhatsApp Flow is created and published for the client.
export const AIR_FORM_VERSION='3';
// Pause before the flow comes back after an answer (or after an out-of-scope question).
export const AIR_FLOW_DELAY_MS=5000;
// After an out-of-scope question: the team note at once, the last step's confirmation this later.
export const AIR_HUMAN_DELAY_MS=10000;
export const AIR_STATE_TTL_MS=24*60*60*1000;
export const AIR_MAX_DAYS_AHEAD=360;
export const AIR_MAX_ADULTS=9, AIR_MAX_CHILDREN=8, AIR_MAX_INFANTS=4;

const clip=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
export const airIsStyle=(c={})=>String(c?.lt_chat_style||'').trim().toLowerCase()===AIRINDIA_STYLE;

// ── Menu ────────────────────────────────────────────────────────────────────
// Topic rows other than Booking are answered by the AI from the knowledge base (a tap counts as
// the customer asking about that topic), then back to the menu.
export const AIR_TOPICS={
  baggage:{title:'🧳 Baggage',question:'What is the baggage allowance and the baggage rules?'},
  checkin:{title:'🛂 Check-in & documents',question:'How do I check in, and what travel documents do I need?'},
  manage:{title:'📝 Manage booking',question:'How can I change, cancel or manage my booking?'},
};
export function airMenuRows({human=true}={}){
  return [
    // No description: WhatsApp would echo it in the customer's reply bubble.
    {title:'✈️ Booking',value:`${AIR_PREFIX}booking`},
    ...Object.entries(AIR_TOPICS).map(([k,t])=>({title:t.title,value:`${AIR_PREFIX}topic:${k}`})),
    ...(human?[{title:'👤 Talk to an agent',value:`${AIR_PREFIX}agent`}]:[]),
  ];
}
// The search card's buttons, and the flight list's rows.
export function airConfirmButtons(){
  return [{title:'Yes, check',value:`${AIR_PREFIX}proceed`},{title:'Change details',value:`${AIR_PREFIX}book`}];
}
export function airBookingRows(){
  return [
    {title:'✈️ Book a flight',value:`${AIR_PREFIX}book`},
    {title:'📋 Main menu',value:`${AIR_PREFIX}menu`},
  ];
}
// Under an AI answer: straight back into the flow.
export function airBackRows(){
  return [{title:'✈️ Book a flight',value:`${AIR_PREFIX}book`},{title:'📋 Menu',value:`${AIR_PREFIX}menu`}];
}

// ── Messages ────────────────────────────────────────────────────────────────
// Every message reads like a staff member typing on WhatsApp: short, warm, plain words.
export function airWelcomeText(agency, bot=''){
  const who=bot?`I'm ${bot} from *${agency||'our team'}*.`:`Welcome to *${agency||'our travel team'}*!`;
  return `Hi 👋 ${who} How can I help you today?\nTap *Menu* or just type your question.`;
}
export const AIR_BOOKING_TEXT='Sure! What would you like to do? 👇';
export function airFormInviteText(){
  return 'Sure 😊 Tap *Book now* and fill in your travel details.';
}
export function airFormTextFallback(){
  return 'Sure 😊 Just send me where from, where to, the date and how many are travelling.\nE.g. _CCJ to DXB, 5 Dec, 1 adult_';
}
// Handing the chat to the team: "our staff will call you". The agency's own text wins
// (Travel Settings → Airindia → Handover message); Malayalam for a customer writing in Malayalam.
export const AIR_HANDOVER_TEXT='Sure 👍 Our staff will call you shortly 📞';
export const AIR_HANDOVER_TEXT_ML='ശരി 👍 ഞങ്ങളുടെ സ്റ്റാഫ് ഉടൻ വിളിക്കും 📞';
export function airHandoverText(lang='en', custom=''){
  const t=String(custom||'').replace(/\r/g,'').trim().slice(0,300);
  if(t) return t;
  return lang==='ml'?AIR_HANDOVER_TEXT_ML:AIR_HANDOVER_TEXT;
}
export const AIR_RESUME_TEXT='Anything else? Tap *Menu* 👇';

// ── Travel details ──────────────────────────────────────────────────────────
const isoDay=d=>d.toISOString().slice(0,10);
export function airDateLabel(iso){
  const d=new Date(`${iso}T00:00:00Z`);
  if(Number.isNaN(d.getTime())) return String(iso||'');
  return d.toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
}
// "ccj" → "CCJ"; "kozhikode" → "Kozhikode".
export function airPlace(v){
  const s=clip(String(v??'').replace(/[^\p{L}\p{N} .()\-]/gu,' '),40);
  if(!s) return '';
  if(/^[a-z]{3}$/i.test(s)) return s.toUpperCase();
  return s.replace(/\b\p{L}/gu,ch=>ch.toUpperCase());
}
const count=(v,max,def)=>{
  if(v==null||String(v).trim()==='') return def;
  const n=parseInt(String(v).replace(/[^\d]/g,''),10);
  return Number.isFinite(n)?Math.min(max,Math.max(0,n)):def;
};
// A WhatsApp DatePicker answer (a millisecond timestamp before Flow JSON 5.0, YYYY-MM-DD after) or
// a typed date → YYYY-MM-DD, '' when none.
export function airParseDate(v, today=new Date()){ return rv1ParseDate(v, today)||''; }
export function airCheckDate(iso, today=new Date()){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(iso||''))) return 'missing';
  const t=isoDay(today);
  if(iso<=t) return 'past';
  const max=isoDay(new Date(new Date(`${t}T00:00:00Z`).getTime()+AIR_MAX_DAYS_AHEAD*86400000));
  if(iso>max) return 'too_far';
  return '';
}
// The form's answers (or the fields read from a typed reply) → clean details.
export function airCleanDetails(raw={}, today=new Date()){
  const returnDate=airParseDate(raw.return_date??raw.returnDate??'', today);
  return {...airCleanDetailsCore(raw,today),...(returnDate?{returnDate}:{})};
}
function airCleanDetailsCore(raw={}, today=new Date()){
  return {
    origin:airPlace(raw.origin),
    destination:airPlace(raw.destination),
    date:airParseDate(raw.date??raw.departure_date, today),
    adults:count(raw.adults,AIR_MAX_ADULTS,1)||1,
    children:count(raw.children,AIR_MAX_CHILDREN,0),
    infants:Math.min(count(raw.infants,AIR_MAX_INFANTS,0), count(raw.adults,AIR_MAX_ADULTS,1)||1),
  };
}
// What still stops the checkout link: origin, destination and a bookable date.
export function airMissing(f, today=new Date()){
  const out=[];
  if(!f.origin) out.push('origin');
  if(!f.destination) out.push('destination');
  if(f.origin&&f.destination&&f.origin.toLowerCase()===f.destination.toLowerCase()) out.push('same');
  const d=airCheckDate(f.date, today);
  if(d) out.push(d==='missing'?'date':`date_${d}`);
  if(f.returnDate&&f.date&&f.returnDate<=f.date) out.push('return_before');
  return out;
}
export function airMissingText(miss, f){
  const lines=[];
  if(miss.includes('same')) lines.push('From and to are the same 🙂 Please check once.');
  if(miss.includes('date_past')) lines.push(`${airDateLabel(f.date)} has already passed 🙂 Please pick a later date.`);
  if(miss.includes('date_too_far')) lines.push('We can book up to 12 months ahead 🙂 Please pick an earlier date.');
  if(miss.includes('return_before')) lines.push('The return date is before the departure 🙂 Please check once.');
  const need=[miss.includes('origin')&&'where from',miss.includes('destination')&&'where to',miss.includes('date')&&'the date'].filter(Boolean);
  if(need.length) lines.push(`Please send me ${need.join(', ').replace(/, ([^,]*)$/,' and $1')} 🙂`);
  return lines.join('\n');
}
// A typed reply to the text form: "CCJ to DXB, 5 Dec 2026, 1 adult 1 child", or the numbered
// answers one per line. Only what is written is read; null when it doesn't look like travel details.
// A day typed without a month ("25th", "on 3rd") → its next date after `after` (YYYY-MM-DD), ''
// when none. Counts ("2 adults") are never read as a day.
export function airParseDayOnly(text, after){
  const t=String(text||'');
  const m=t.match(/\b(\d{1,2})(?:st|nd|rd|th)\b(?!\s*(?:adults?|child|children|kids?|infants?|pax|persons?|people|nights?|days?))/i)
    ||t.match(/\bon\s+(\d{1,2})\b(?!\s*(?:adults?|child|children|kids?|infants?|pax|persons?|people|nights?|days?|[\/.\-:]))/i);
  if(!m) return '';
  const day=Number(m[1]);
  if(day<1||day>31) return '';
  const base=new Date(`${after}T00:00:00Z`);
  if(Number.isNaN(base.getTime())) return '';
  for(let i=0;i<13;i++){
    const d=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+i,day));
    if(d.getUTCDate()!==day) continue; // 31st in a 30-day month
    const iso=d.toISOString().slice(0,10);
    if(iso>after) return iso;
  }
  return '';
}
// A typed reply to the text form: "CCJ to DXB, 5 Dec 2026, 1 adult 1 child", "AUH to KUT (Georgia)
// 25th and return January 2nd", or the numbered answers one per line. Only what is written is read;
// null when it doesn't look like travel details (no route). A route with the date (or more) missing
// is returned as it is — the caller asks for what's missing.
export function airParseTyped(text, today=new Date()){
  // "(Georgia)" and other notes in brackets are only hints for the reader, not part of the place.
  const s=String(text||'').replace(/\r/g,'').replace(/\([^)]*\)/g,' ').replace(/[ \t]+/g,' ').trim();
  if(!s) return null;
  const raw={};
  const lines=s.split(/\n+/).map(l=>l.replace(/^\s*(?:\d{1,2}\s*[.)]\s+|\d️?⃣\s*|[-•*]\s+)/u,'').trim()).filter(Boolean);
  const label=(re,l)=>{ const m=l.match(re); return m?m[1].trim():null; };
  for(const l of lines){
    const o=label(/^(?:origin|from|departure city|leaving from)\s*[:\-]\s*(.+)$/i,l); if(o!=null){ raw.origin=o; continue; }
    const d=label(/^(?:destination|to|going to)\s*[:\-]\s*(.+)$/i,l); if(d!=null){ raw.destination=d; continue; }
    const r=label(/^(?:return(?: date)?|returning|back)\s*[:\-]\s*(.+)$/i,l); if(r!=null){ raw.return_date=r; continue; }
    const t=label(/^(?:departure date|date|travel date|on)\s*[:\-]\s*(.+)$/i,l); if(t!=null){ raw.date=t; continue; }
  }
  const flat=lines.join(', ');
  // The return part ("and return January 2nd", "back on 3rd") is read on its own.
  const retM=flat.match(/\b(?:return(?:ing)?|coming back|come back|back)\b(?:\s+(?:on|date))?\s*[:\-]?\s*(.+)$/i);
  const outText=retM?flat.slice(0,retM.index):flat;
  if(!raw.origin||!raw.destination){
    const m=outText.match(/(?:^|from\s+)([\p{L}][\p{L} .]{1,30}?)\s+(?:to|→|->|-)\s+([\p{L}][\p{L} .]{1,30}?)(?=\s*(?:,|\bon\b|\band\b|\d|$))/iu);
    // "I want a ticket to Dubai" names no origin: wording before the place is never a city.
    const cleanPlace=v=>String(v||'').replace(/^.*\b(?:tickets?|flights?|fares?|book(?:ing)?|want|need|going|go|travel(?:ling)?|fly(?:ing)?)\b\s*/i,'').replace(/^from\s+/i,'').trim();
    if(m){ raw.origin=raw.origin||cleanPlace(m[1]); raw.destination=raw.destination||m[2]; }
  }
  const todayIso=today.toISOString().slice(0,10);
  if(!raw.date) raw.date=airParseDate(outText, today)||airParseDayOnly(outText, todayIso);
  if(!raw.return_date&&retM){
    const outDate=airParseDate(raw.date, today)||todayIso;
    raw.return_date=airParseDate(retM[1], today)||airParseDayOnly(retM[1], outDate);
  }
  const n=(re)=>{ const m=flat.match(re); return m?m[1]:undefined; };
  raw.adults=n(/(\d{1,2})\s*(?:adults?|adt|pax|persons?|people)\b/i);
  raw.children=n(/(\d{1,2})\s*(?:child(?:ren)?|kids?|chd)\b/i);
  raw.infants=n(/(\d{1,2})\s*(?:infants?|bab(?:y|ies)|inf)\b/i);
  // Without labels, a bare list of 6 answers: origin, destination, date, adults, children, infants.
  if(!raw.origin&&lines.length>=3&&!/[?？]/.test(s)){
    [raw.origin,raw.destination]=[lines[0],lines[1]];raw.date=lines[2];
    if(lines[3]!=null&&raw.adults==null) raw.adults=lines[3];
    if(lines[4]!=null&&raw.children==null) raw.children=lines[4];
    if(lines[5]!=null&&raw.infants==null) raw.infants=lines[5];
  }
  const f=airCleanDetails(raw, today);
  if(!f.origin||!f.destination) return null;
  if(/[?？]/.test(s)&&!f.date&&!/\b(?:flights?|tickets?|fares?)\b/i.test(s)) return null; // "do you fly CCJ to DXB?" is a question
  return f;
}
// A message about flights that the flow must answer (never the out-of-scope silence): a flight /
// ticket / fare question, or a route typed ("AUH to KUT").
export function airIsFlightAsk(text){
  const t=String(text||'');
  if(/\b(?:flights?|tickets?|air\s*fares?|fares?|airline|one[\s-]?way|round[\s-]?trip|return\s+ticket)\b|ടിക്കറ്റ്|ഫ്ലൈറ്റ്/i.test(t)) return true;
  return /\b[A-Za-z]{3}\s+(?:to|→|->)\s+[A-Za-z]{3}\b/.test(t);
}
export const AIR_FLIGHT_DETAILS_ASK='Sure ✈️ Please send me where from, where to and the date — and the return date for a round trip 🙂\nE.g. _AUH to KUT, 25 Dec, return 2 Jan, 1 adult_';
export function airSummaryLines(f){
  return [`🛫 Origin: ${f.origin}`,`🛬 Destination: ${f.destination}`,`📅 Departure: ${airDateLabel(f.date)}`,...(f.returnDate?[`↩️ Return: ${airDateLabel(f.returnDate)}`]:[]),
    `👨 Adults: ${f.adults}`,`👧 Children: ${f.children}`,`👶 Infants: ${f.infants}`];
}
// No live fares: the portal link ("Continue booking"), or — with no portal — the team calls.
export function airCheckoutText(f, {hasLink=true, lang='en', handover=''}={}){
  if(!hasLink) return airHandoverText(lang, handover);
  return `Here's your booking link for ${f.origin} → ${f.destination}, ${airShortDate(f.date)}${f.returnDate?` – return ${airShortDate(f.returnDate)}`:''} 👇\nTap *Continue booking* to see flights and pay.`;
}
// "5 Dec"
export function airShortDate(iso){
  const d=new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime())?String(iso||''):d.toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});
}
const paxShort=f=>[`${f.adults} adult${f.adults==1?'':'s'}`,f.children?`${f.children} child${f.children==1?'':'ren'}`:'',f.infants?`${f.infants} infant${f.infants==1?'':'s'}`:''].filter(Boolean).join(', ');
export function airQualAnswers(f){
  return {origin:f.origin||'',destination:f.destination||'',travel_date:f.date||'',...(f.returnDate?{return_date:f.returnDate,trip_type:'round_trip'}:{}),adults:String(f.adults??''),children:String(f.children??0),infants:String(f.infants??0),departure_city:f.origin||''};
}
// The booking portal link with the search filled in. A link with {origin} {destination} {date}
// {return_date} {adults} {children} {infants} {phone} placeholders is filled; any other link gets
// them as query parameters (return_date only on a round trip). '' when no portal link is saved.
export function airPortalLink(base, f, {phone='', clientId=''}={}){
  const link=String(base||'').trim();
  if(!/^https:\/\/\S+$/i.test(link)) return '';
  const v={origin:f.origin,destination:f.destination,date:f.date,return_date:f.returnDate||'',adults:f.adults,children:f.children,infants:f.infants,phone:String(phone||'').replace(/\D/g,''),client:clientId};
  if(/\{(?:origin|destination|date|return_date|adults|children|infants|phone|client)\}/i.test(link))
    return link.replace(/\{(origin|destination|date|return_date|adults|children|infants|phone|client)\}/gi,(_,k)=>encodeURIComponent(String(v[k.toLowerCase()]??'')));
  let u; try{ u=new URL(link); }catch(e){ return ''; }
  for(const k of ['origin','destination','date','adults','children','infants']) u.searchParams.set(k,String(v[k]??''));
  if(v.return_date) u.searchParams.set('return_date',v.return_date);
  u.searchParams.set('source','whatsapp');
  return u.toString();
}

// ── Flight Search Details card ──────────────────────────────────────────────
// cityOf(code) → the city name for an airport code ('' when unknown).
export function airPlaceLabel(v, cityOf=()=>''){
  const s=String(v||'').trim();
  if(/^[A-Z]{3}$/.test(s)){ const city=cityOf(s); return city?`${city} (${s})`:s; }
  return s;
}
export const AIR_SEARCH_CARD_TITLE='✈️ Your trip';
export function airSearchCardText(f, cityOf=()=>''){
  return `${airPlaceLabel(f.origin,cityOf)} → ${airPlaceLabel(f.destination,cityOf)}\n📅 ${airDateLabel(f.date)}${f.returnDate?`\n↩️ Return ${airDateLabel(f.returnDate)}`:''} · 👥 ${paxShort(f)}\n\nShall I check flights for you?`;
}

// ── Flight list (Air India style) ───────────────────────────────────────────
// Offers are the stored chat offers (worker ltStoredChatOffer): airline, flightNumber,
// departureTime, arrivalTime, duration (minutes), stops, cabin, currency, total.
const clock=v=>{ const m=String(v||'').match(/(\d{1,2}):(\d{2})/); return m?`${m[1].padStart(2,'0')}:${m[2]}`:'—'; };
const dayOf=v=>String(v||'').match(/^\d{4}-\d{2}-\d{2}/)?.[0]||'';
export function airFlightNo(o){
  const n=String(o?.flightNumber||'').trim();
  if(!n) return String(o?.airline||'Flight');
  return /[A-Z]/i.test(n)?n:`${o?.airline||''} ${n}`.trim();
}
export function airStopsLabel(o){ const n=Number(o?.stops||0); return n===0?'Non-Stop':`${n} Stop${n===1?'':'s'}`; }
export function airDuration(o){ const d=Number(o?.duration||0); return d?`${Math.floor(d/60)}h ${d%60}m`:''; }
// Short, the way a staff member would send it — one line per flight, non-stop first:
//   "2 flights for 5 Dec, CCJ → DXB 👇
//    1. AI 6537 · 08:50–11:35 · Non-stop · INR 25,893 …
//    Which one should I book?"
const flightLine=(o,i,{showFares,money})=>{
  const dep=dayOf(o.departureTime),arr=dayOf(o.arrivalTime);
  const plus=dep&&arr&&arr>dep?Math.round((Date.parse(arr)-Date.parse(dep))/86400000):0;
  const stops=Number(o.stops||0)===0?'Non-stop':airStopsLabel(o).toLowerCase();
  return `${i+1}. ${airFlightNo(o)} · ${clock(o.departureTime)}–${clock(o.arrivalTime)}${plus?`+${plus}`:''} · ${stops}${showFares?` · ${money(Number(o.total)||0,o.currency)}`:''}`;
};
export function airFlightsText(offers, f, {showFares=true, money=(n,cur)=>`${cur} ${n}`}={}){
  const list=offers||[];
  const head=`${list.length===1?'1 flight':`${list.length} flights`} for ${airShortDate(f.date)}, ${f.origin} → ${f.destination} 👇`;
  return `${head}\n\n${list.map((o,i)=>flightLine(o,i,{showFares,money})).join('\n')}\n\n${AIR_SELECT_TEXT}`;
}
export const AIR_SELECT_TEXT='Which one should I book?';
// The list rows, in the same order as the cards (non-stop first) — value AIR:fare:<index>.
export function airFlightOrder(offers){
  const list=offers||[];
  return [...list.filter(o=>Number(o.stops||0)===0),...list.filter(o=>Number(o.stops||0)>0)];
}
export function airFlightRows(offers, {showFares=true, money=(n,cur)=>`${cur} ${n}`}={}){
  return (offers||[]).map((o,i)=>({title:`${i+1}. ${airFlightNo(o)} · ${clock(o.departureTime)}`.slice(0,24),value:`${AIR_PREFIX}fare:${i}`,
    description:[Number(o.stops||0)===0?'Non-stop':airStopsLabel(o).toLowerCase(),showFares?money(Number(o.total)||0,o.currency):''].filter(Boolean).join(' · ').slice(0,72)}));
}
export function airFareChosenText(o, f, {showFares=true, money=(n,cur)=>`${cur} ${n}`}={}){
  const fare=showFares?`, ${money(Number(o.total)||0,o.currency)}`:'';
  return `Great choice 👍 ${airFlightNo(o)}, ${clock(o.departureTime)}–${clock(o.arrivalTime)} on ${airShortDate(f.date)}${fare}.\nTap *Continue booking* to add passenger details and pay.`;
}
// A typed pick in the flight list: "1", "option 2", or the flight number. -1 when none.
export function airFarePick(offers, text){
  const t=String(text||'').trim(),list=offers||[];
  const m=t.match(/^(?:option\s*)?([1-9])$/i);
  if(m){ const i=Number(m[1])-1; return i<list.length?i:-1; }
  const key=t.toUpperCase().replace(/[^A-Z0-9]/g,'');
  if(key.length<3) return -1;
  const hits=list.map((o,i)=>({i,k:airFlightNo(o).toUpperCase().replace(/[^A-Z0-9]/g,'')})).filter(x=>x.k&&(x.k===key||key.includes(x.k)));
  return hits.length===1?hits[0].i:-1;
}

// ── The WhatsApp form (Flow JSON) ───────────────────────────────────────────
export function airFormFlowJson(){
  const range=(lo,hi)=>Array.from({length:hi-lo+1},(_,i)=>({id:String(lo+i),title:String(lo+i)}));
  const fields=[
    {type:'TextInput',name:'origin',label:'Origin','input-type':'text',required:true,'helper-text':'City or airport code, e.g. CCJ'},
    {type:'TextInput',name:'destination',label:'Destination','input-type':'text',required:true,'helper-text':'City or airport code, e.g. DXB'},
    {type:'DatePicker',name:'date',label:'Departure Date',required:true},
    {type:'DatePicker',name:'return_date',label:'Return Date (optional)',required:false},
    {type:'Dropdown',name:'adults',label:'Adults (12+ yrs)',required:true,'data-source':range(1,AIR_MAX_ADULTS)},
    {type:'Dropdown',name:'children',label:'Children (2–11 yrs)',required:false,'data-source':range(0,AIR_MAX_CHILDREN)},
    {type:'Dropdown',name:'infants',label:'Infants (<2 yrs)',required:false,'data-source':range(0,AIR_MAX_INFANTS)},
  ];
  return {
    version:'3.0',
    // A form that posts to our endpoint (data_exchange) must declare both, or Meta refuses to
    // publish it and the questions would go out as a plain message instead.
    data_api_version:'3.0',
    routing_model:{[AIR_FORM_SCREEN]:['SUCCESS'],SUCCESS:[]},
    screens:[
      {id:AIR_FORM_SCREEN,title:'Travel Details',terminal:false,data:{},
        layout:{type:'SingleColumnLayout',children:[
          {type:'Form',name:'form','init-values':{adults:'1',children:'0',infants:'0'},children:[
            ...fields,
            {type:'Footer',label:'Continue','on-click-action':{name:'data_exchange',payload:Object.fromEntries(fields.map(f=>[f.name,'${form.'+f.name+'}']))}},
          ]},
        ]}},
      {id:'SUCCESS',title:'Thank you',terminal:true,success:true,data:{},layout:{type:'SingleColumnLayout',children:[
        {type:'TextBody',text:'Thanks! Your booking link is waiting in the chat.'},
      ]}},
    ],
  };
}

// ── Typed messages ──────────────────────────────────────────────────────────
const norm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/\p{Extended_Pictographic}|️/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
// A tapped row can arrive as its title — map it back to its value. Also the plain words for each.
export function airTapValue(input, {human=true}={}){
  const raw=String(input||'').trim();
  if(raw.toUpperCase().startsWith(AIR_PREFIX)) return AIR_PREFIX+raw.slice(AIR_PREFIX.length);
  const n=norm(raw);
  if(!n) return '';
  const rows=[...airMenuRows({human}),...airBookingRows(),...airBackRows(),...airConfirmButtons()];
  const hit=rows.find(r=>norm(r.title)===n);
  if(hit) return hit.value;
  if(/^(?:booking|book|book (?:a )?(?:flight|ticket)|flight booking|new booking)$/.test(n)) return n==='booking'?`${AIR_PREFIX}booking`:`${AIR_PREFIX}book`;
  return '';
}
export function airIsMenuWord(text){
  return /^(?:menu|main menu|start|restart|start over|hi+|hii+|hello+|hey+|helo|hai|namaste|salam|assalamu ?alaikum|good (?:morning|afternoon|evening))[\s!.]*$/i.test(String(text||'').trim());
}
export function airIsAgentRequest(text){
  return /^(?:👤\s*)?(?:talk|speak|chat|connect)\s+(?:to|with)\s+(?:an?\s+)?(?:agent|human|person|team|staff|consultant|someone)\b/i.test(String(text||'').trim());
}

// ── AI: answer only from the prompt / knowledge base, two lines at most ─────
export function airBuildAiPrompt({text='', agency='', mainPrompt='', kb='', catalogue='', history=[], langName='English', today=new Date()}={}){
  const system=[
    `You are a friendly staff member of ${agency||'a travel agency'}, chatting with a customer on WhatsApp.`,
    mainPrompt?`## Business instructions\n${clip(mainPrompt,3500)}`:'',
    kb?`## Knowledge base\n${clip(kb,3000)}`:'',
    catalogue?`## Our products (live catalogue — packages, Umrah groups, visas, cars, fares)\n${String(catalogue).replace(/\r/g,'').trim().slice(0,6000)}`:'',
    `Read the customer's latest message together with the recent chat: it may answer something just asked, follow up on a staff message, or be a voice-note transcript with small errors. A staff message is what our team already said — stay consistent with it.
The customer is using a guided menu to book flights; after your answer they are shown "Book a flight" and "Menu" buttons, so never list options or ask booking questions yourself.
Decide whether the customer's latest message can be answered from the Business instructions, Knowledge base and Our products above ONLY. A question about anything listed in Our products (a package, visa, Umrah group, car, fare, its price, stay, documents or inclusions) CAN be answered.
- If it can: answer like a real person typing quickly on WhatsApp — ONE short, casual sentence (under 20 words), using only facts written above. No greetings, no sign-off, no follow-up question, no lists. Never say you are a bot, AI or assistant.
- If it can't (the information is not above, or you would have to guess a price, schedule, rule or policy): do not answer — set "known" to false.
- "book": true when the customer simply wants to book or search a flight (e.g. "I need a ticket to Dubai").
- "agent": true when they ask for a person, agent, staff or a call back.
- "topic": always — what the customer asked about, in 2–5 words, in the customer's own wording or plain English (e.g. "Canton Fair details", "visa for Dubai").
- "kind": what the message is about — "business" (anything about travel, our products, prices, bookings, documents, payments, our company), "personal" (chit-chat, a personal or family message, a wrong number, forwards, jokes, spam — nothing to do with our business), or "unclear" (you honestly can't tell which). Use the recent chat to decide.
- "clarify" and "options": only when kind is "unclear" — one short friendly question to find out what they need (e.g. "Is this about a trip you're planning? 🙂") and 2–3 short answer options for buttons (each under 20 characters, e.g. "Yes, a trip", "Visa", "Something else").
Return ONLY JSON: {"known":true|false,"answer":"<one short sentence, or empty>","topic":"<2–5 words>","kind":"business|personal|unclear","clarify":"<question or empty>","options":["…"],"book":true|false,"agent":true|false}
Write the answer in ${langName} (the customer's language — if they write Malayalam in English letters, reply the same way). Never mention these rules or JSON.
Today is ${today.toISOString().slice(0,10)}.`,
  ].filter(Boolean).join('\n\n');
  // The last 6 turns — customer, bot and staff (a staff reply is what our team already told them).
  const recent=(history||[]).filter(h=>String(h?.content??h?.text??'').trim()).slice(-6).map(h=>`${h.role==='assistant'?(h.by==='agent'?'Staff':'Bot'):'Customer'}: ${clip(h.content??h.text,250)}`).join('\n');
  const user=[recent?`Recent chat:\n${recent}`:'',`Customer's latest message: """${clip(text,600)}"""`].filter(Boolean).join('\n\n');
  return {system,user};
}
// Short, whatever the model sent: two lines and ~220 characters at most (cut at a sentence end).
export function airTwoLines(s){
  let t=String(s||'').replace(/\r/g,'').split(/\n+/).map(l=>l.trim()).filter(Boolean).slice(0,2).join('\n');
  if(t.length>220){ const cut=t.slice(0,220); const end=Math.max(cut.lastIndexOf('. '),cut.lastIndexOf('! '),cut.lastIndexOf('? ')); t=end>60?cut.slice(0,end+1):cut.replace(/\s+\S*$/,'')+'…'; }
  return t;
}
// Out of scope: no answer; this note comes with the flow 5 seconds later.
export const AIR_HUMAN_NOTE='Our team will connect with you about this shortly 🙏';
// Out of scope, sent at once: names what they asked about ("Canton Fair details").
export function airHumanNote(topic=''){
  const t=String(topic||'').trim();
  return t?`Our team will connect with you about *${t}* shortly 🙏`:AIR_HUMAN_NOTE;
}
// The chosen flight's confirmation, repeated as the last step ("Continue booking" again).
export function airChosenReminderText(o, f){
  return `Your ${airFlightNo(o)} on ${airShortDate(f.date)} is ready 👍\nTap *Continue booking* to add passenger details and pay.`;
}
// The same out-of-scope question again → silent handover. Same words, or nearly (≥ 60% shared).
export function airSameQuestion(a, b){
  const w=s=>new Set(norm(s).split(' ').filter(x=>x.length>1));
  const A=w(a),B=w(b);
  if(!A.size||!B.size) return false;
  if(norm(a)===norm(b)) return true;
  let both=0; for(const x of A) if(B.has(x)) both++;
  return both/Math.max(A.size,B.size)>=0.6;
}
export function airParseAiReply(raw){
  const s=String(raw||'');
  const a=s.indexOf('{'),b=s.lastIndexOf('}');
  if(a<0||b<=a) return null;
  let o; try{ o=JSON.parse(s.slice(a,b+1)); }catch(e){ return null; }
  if(!o||typeof o!=='object') return null;
  const yes=v=>v===true||v==='true';
  const answer=airTwoLines(o.answer);
  const topic=String(o.topic??'').replace(/[*_~`"“”]/g,'').replace(/\s+/g,' ').trim().replace(/[.?!]+$/,'').slice(0,40);
  const kind=['business','personal','unclear'].includes(String(o.kind||'').toLowerCase())?String(o.kind).toLowerCase():'business';
  const clarify=kind==='unclear'?airTwoLines(o.clarify):'';
  const options=kind==='unclear'&&Array.isArray(o.options)?o.options.map(x=>String(x||'').replace(/\s+/g,' ').trim().slice(0,20)).filter(Boolean).slice(0,3):[];
  return {known:yes(o.known)&&!!answer, answer, topic, kind:clarify?kind:(kind==='unclear'?'business':kind), clarify, options, book:yes(o.book), agent:yes(o.agent)};
}

// Steps where the customer is in the middle of a booking: the bot never goes silent there — an
// answer, or a short nudge, and the step again.
export const AIR_FLOW_STEPS=['form','confirm','flights','chosen','portal'];
export const AIR_FLOW_NUDGE_CHECK='I\'ll check that with our team 🙏 Let\'s continue with your booking 👇';
export const AIR_FLOW_NUDGE='Let\'s continue with your booking 🙂👇';

// A first message worth answering rather than only greeting: anything with a question mark, a
// product word, or more than two words ("Dubai visa details pls").
export function airIsQuestionLike(text){
  const t=String(text||'').trim();
  if(!t) return false;
  if(/[?？]/.test(t)) return true;
  if(airCatalogueAsk(t)) return true;
  return t.split(/\s+/).length>2;
}
// Which catalogue a typed message asks about ('' = none). Visas go through ltVisaAsk in the worker
// (shared with the travel menu); these are the other lists.
export function airCatalogueAsk(text){
  const t=String(text||'').toLowerCase();
  if(/\b(?:visas?|e-?visa)\b|വിസ/.test(t)&&!/\b(?:tickets?|flights?|fares?)\b/.test(t)) return 'visas';
  if(/\bumrah?\b|\bumra\b|ഉംറ|عمرة/.test(t)) return 'umrah';
  if(/\battest(?:ation|ed)?\b|\bapostille\b/.test(t)) return 'attestation';
  if(/\b(?:rent(?:al)?\s*(?:a\s*)?cars?|cars?\s*(?:on\s*)?rent(?:al)?|cars?\s+hire|hire\s+(?:a\s+)?car)\b/.test(t)) return 'cars';
  if(/\b(?:group\s*fares?|group\s*tickets?)\b/.test(t)) return 'group_fares';
  if(/\b(?:special\s*fares?|offer\s*fares?|fare\s*offers?)\b/.test(t)) return 'special_fares';
  if(/\b(?:packages?|holidays?|honeymoon|tour\s*packages?)\b/.test(t)) return 'packages';
  return '';
}
// "Dubai visa details pls" → "Dubai visa details" — the topic named in the team note when the AI
// didn't give one.
const TOPIC_FILLER=new Set(['pls','plz','please','kindly','sir','madam','bro','hi','hello','hey','i','want','need','can','you','send','me','give','tell','the','a','an','of','for','about','is','are','do','does','what','how','much','any','my','ok','okay']);
export function airTopicFromText(text){
  const words=String(text||'').replace(/[?？!.,*_~"“”]/g,' ').split(/\s+/).filter(Boolean);
  const kept=words.filter(w=>!TOPIC_FILLER.has(w.toLowerCase()));
  const t=(kept.length?kept:words).slice(0,5).join(' ');
  return t.length>40?t.slice(0,40).replace(/\s+\S*$/,''):t;
}

// ── Unknown questions → the assigned teammate's WhatsApp ───────────────────
// The first unknown question is silent. A second one in the same chat: 60 seconds later, unless a
// teammate has replied in the chat by then, one short message with the assigned teammate's
// WhatsApp link (once per chat).
export const AIR_STAFF_WAIT_MS=60000;
export function airStaffLinkText(staffName=''){
  const first=String(staffName||'').trim().split(/\s+/)[0];
  const who=first&&!first.includes('@')?first:'';
  return who?`Sorry for the wait 🙏 ${who} from our team can help you with this — chat directly 👇`:'Sorry for the wait 🙏 Our team can help you with this — chat directly 👇';
}
export const AIR_STAFF_NO_LINK_TEXT='Sorry for the wait 🙏 Our team will reply to you here shortly.';

// ── Recognising catalogue items in what the customer types ─────────────────
// entries: [{source, id, title, terms:[names]}] — every catalogue row (packages, visas, Umrah
// groups, fares, cars, attestation). A message is matched against each item's names word by word,
// tolerating spelling mistakes ("dezert safari", "kalba fam"); filler words never match.
// Returns null (nothing), {sure:entry} (one clear item) or {options:[entries], typo:boolean}
// (doubtful — ask with buttons).
const MATCH_FILLER=new Set(('a an the and or of to in on at for from with by is are was be do does did i me my we our you your it this that these those '+
  'pls plz please kindly details detail info information price prices rate rates cost how much what which when where any available availability '+
  'send share give tell want need like book booking about package packages tour tours trip trips holiday holidays visa visas umrah group groups fare fares '+
  'ticket tickets plan plans offer offers new hi hello sir madam bro ok okay yes no can could will would should get show more full day days night nights '+
  'person per pax adult adults child children kid kids cheap cheapest best rent rental car cars service services').split(/\s+/));
const mNorm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const mWords=s=>mNorm(s).split(' ').filter(w=>w&&(w.length>=3||/\d/.test(w)));
function editDistance(a,b){
  if(Math.abs(a.length-b.length)>2) return 9;
  const d=Array.from({length:a.length+1},(_,i)=>[i,...Array(b.length).fill(0)]);
  for(let j=1;j<=b.length;j++) d[0][j]=j;
  for(let i=1;i<=a.length;i++) for(let j=1;j<=b.length;j++){
    d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
    if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1]) d[i][j]=Math.min(d[i][j],d[i-2][j-2]+1);
  }
  return d[a.length][b.length];
}
// 1 = the same word, 0.8 = a likely misspelling (1 edit from 4 letters, 2 from 8), else 0.
function wordScore(w,t){
  if(w===t) return 1;
  if(w.length<4||t.length<4) return 0;
  if((w.length>=5&&t.startsWith(w))||(t.length>=5&&w.startsWith(t))) return 0.8;
  const dist=editDistance(w,t);
  return dist<=(Math.min(w.length,t.length)>=8?2:1)?0.8:0;
}
export function airMatchCatalogue(entries, text){
  const said=[...new Set(mWords(text).filter(w=>!MATCH_FILLER.has(w)))];
  if(!said.length) return null;
  const scored=[];
  for(const e of entries||[]){
    const terms=(e.terms&&e.terms.length?e.terms:[e.title]).map(t=>mWords(t).filter(w=>!MATCH_FILLER.has(w))).filter(t=>t.length);
    if(!terms.length) continue;
    // Best single name: how much of it was said (a misspelling counts 0.8).
    let termBest=0,anyFuzzy=false;
    for(const tw of terms){
      let sum=0,hits=0;
      for(const t of tw){const ws=Math.max(0,...said.map(w=>wordScore(w,t)));if(ws>0){sum+=ws;hits++;}}
      if(!hits) continue;
      // A place / name word of 5+ letters said on its own ("sharjah" in "SALAM AIR SHARJAH",
      // or misspelt: "safri") is enough to be a candidate.
      const longExact=tw.some(t=>t.length>=5&&said.includes(t));
      const longFuzzy=tw.some(t=>t.length>=5&&said.some(w=>wordScore(w,t)>0));
      termBest=Math.max(termBest,sum/tw.length,longExact?0.6:longFuzzy?0.5:0);
    }
    if(termBest<0.5) continue;
    // How many of the customer's words this item explains, across all its names.
    const all=terms.flat();
    let covered=0,exactHits=0;
    for(const w of said){
      const ws=Math.max(0,...all.map(t=>wordScore(w,t)));
      if(ws>0){covered++;if(ws===1)exactHits++;else anyFuzzy=true;}
    }
    // Every word of its title was said (exactly): the customer named this very item.
    const titleWords=mWords(e.title).filter(w=>!MATCH_FILLER.has(w));
    const titleFull=titleWords.length>0&&titleWords.every(t=>said.includes(t));
    scored.push({e,covered,exactHits,termBest,titleFull,anyFuzzy});
  }
  if(!scored.length) return null;
  scored.sort((a,b)=>b.covered-a.covered||(b.titleFull-a.titleFull)||b.termBest-a.termBest);
  const top=scored[0];
  const close=scored.filter(x=>x.covered===top.covered);
  if(close.length===1){
    // The only item that fits: sure when matched exactly or on 2+ words; a lone misspelling → ask.
    return top.exactHits>=1||top.covered>=2?{sure:top.e}:{options:[top.e],typo:true};
  }
  const named=close.filter(x=>x.titleFull);
  if(named.length===1) return {sure:named[0].e};
  return {options:close.slice(0,10).map(x=>x.e),typo:false};
}
export function airMatchQuestion(options, typo){
  if(options.length===1) return `Did you mean *${options[0].title}*? 👇`;
  return 'Which one do you mean? 👇';
}

// ── Booking a catalogue item ────────────────────────────────────────────────
// "I want to book", "book this", "booking cheyyanam" … (not a flight route — that is the form).
export function airIsBookIntent(text){
  const t=String(text||'').trim();
  if(!t||t.length>80) return false;
  if(/\b(?:flight|ticket|fare)s?\b/i.test(t)) return false;
  return /\b(?:book(?:ing)?|reserve|confirm)\b|ബുക്ക്/i.test(t);
}
export const AIR_BOOK_PROMPT='Would you like to book this? 👇';
export function airEnquiryAskText(title){
  return `👍 Great choice — *${title}*.\nPlease send your travel date, number of travellers (adults / children) and your full name.`;
}
export function airEnquiryDoneText(title){
  return `Thanks 👍 Our team will confirm availability and the final price for *${title}* here shortly.`;
}

// ── The turn decision ───────────────────────────────────────────────────────
// state: {step:'menu'|'booking'|'form'|'confirm'|'flights', details?, offers?, lastUnknown?, t?}.
// Returns what to do with a message:
//   {type:'welcome'} · {type:'booking'} · {type:'form'} · {type:'topic', key} · {type:'agent'} ·
//   {type:'proceed'} · {type:'fare', index} · {type:'details', details} (a typed reply to the text
//   form) · {type:'ai'} (ask the AI).
export function airDecide(state, text, {human=true, today=new Date()}={}){
  const t=String(text||'').trim();
  const st=state||null;
  if(airIsMenuWord(t)) return {type:'welcome'};
  // A catalogue item tapped from a list (visas, packages, Umrah groups …) → its details.
  // ✅ Book Now under an item (TENQUIRE) → book it: its booking link, else the booking details.
  const portal=/^(TPORTAL|TENQUIRE):([a-z_]+):(.+)$/i.exec(t);
  if(portal) return {type:portal[1].toUpperCase()==='TENQUIRE'?'enquire':'portal',source:portal[2].toLowerCase(),id:portal[3]};
  const tap=airTapValue(t,{human});
  // A new chat: a greeting gets the welcome; a person request hands over; a question is answered
  // (the catalogues, then the AI) — never ignored behind a bare welcome.
  if(!st&&!tap){
    if(human&&airIsAgentRequest(t)) return {type:'agent'};
    return airIsQuestionLike(t)?{type:'ai',first:true}:{type:'welcome'};
  }
  if(tap){
    const [kind,a]=tap.slice(AIR_PREFIX.length).split(':');
    if(kind==='menu') return {type:'welcome',resume:true};
    if(kind==='booking') return {type:'booking'};
    if(kind==='book') return {type:'form'};
    if(kind==='agent') return human?{type:'agent'}:{type:'welcome',resume:true};
    if(kind==='topic'&&AIR_TOPICS[a]) return {type:'topic',key:a};
    if(kind==='proceed') return st?.details?{type:'proceed'}:{type:'welcome',resume:true};
    if(kind==='fare'){
      const i=Number(a);
      return ['flights','chosen'].includes(st?.step)&&Array.isArray(st.offers)&&st.offers[i]?{type:'fare',index:i}:{type:'welcome',resume:true};
    }
  }
  if(human&&airIsAgentRequest(t)) return {type:'agent'};
  if(!st) return {type:'welcome'};
  // After ✅ Book Now (no booking link): the customer's reply is their booking details.
  if(st.step==='enquiry'&&st.enquiry) return {type:'enquiry_details'};
  // "I want to book" right after viewing an item → book that item.
  if(st.lastItem&&airIsBookIntent(t)) return {type:'enquire',source:st.lastItem.source,id:st.lastItem.id};
  if(st.step==='confirm'&&st.details&&/^(?:proceed|yes|ok|okay|continue|go ahead|search)[\s!.]*$/i.test(t)) return {type:'proceed'};
  if(st.step==='flights'||st.step==='chosen'){
    const i=airFarePick(st.offers,t);
    if(i>=0) return {type:'fare',index:i};
  }
  // Travel details typed — after "Book a flight", or a route anywhere ("AUH to KUT 25th").
  if(st.step==='form'||airIsFlightAsk(t)){
    const f=airParseTyped(t,today);
    if(f) return {type:'details',details:f};
  }
  return {type:'ai'};
}
