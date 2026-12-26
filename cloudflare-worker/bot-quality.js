// ── Answer quality (Settings → Persona & Tone → 🛡️ Answer quality & safety) ─────────────────────
// Eight separate bot_config toggles that stop wrong answers, hand chats over at the right moment,
// remember what the customer said and keep the bot's cost in check. Every one is OFF unless the
// account switches it on, so an existing account's bot behaves exactly as before. The module is
// pure (no worker.js imports) so each rule is unit-tested on its own; worker.js does the wiring.
//
// bot_config keys:
//   bq_facts_only         prices, fares, availability, policies and dates only from the business's
//                         own data. Not in the data → "let me check", CHECK: note for the team and
//                         the chat is handed over. A price that is not in the data is never sent.
//   bq_smart_handover     hand the chat to a person, with a note for staff, when the bot is not
//                         sure (HANDOVER: line), the customer is angry, asks for a person, has a
//                         payment problem, or the bot failed to answer twice in a row
//   bq_no_repeat_ask      a running record of what the customer already said (dates, travellers,
//                         budget, route / destination, name) — the bot never asks for it again
//   bq_returning          a customer coming back after a day: "Welcome back! Same Kochi → Dubai
//                         route as last time?" from what they asked / booked before
//   bq_next_step          every reply ends with a question or tappable choices, never a dead end
//   bq_chat_scores        Health Check scores each finished chat (resolved, booked, handed over,
//                         stuck) and lists the weakest ones
//   bq_learn_corrections  a team member replying right after the bot = a correction; the bot learns
//                         from those pairs on similar questions
//   bq_limits             daily caps on bot replies (per chat and per account) and on AI calls, so
//                         a loop or a spammer can't run up cost. Options: bq_limit_chat,
//                         bq_limit_day, bq_limit_ai.
import {rqIsDontUnderstand} from './reply-quality.js';

export const BQ_TOGGLES=['bq_facts_only','bq_smart_handover','bq_no_repeat_ask','bq_returning','bq_next_step',
  'bq_chat_scores','bq_learn_corrections','bq_limits'];

function parseObj(raw){
  if(raw && typeof raw==='object') return raw;
  try{ const o=JSON.parse(raw||'{}'); return o&&typeof o==='object'?o:{}; }catch(e){ return {}; }
}
function botConfigOf(cOrBotConfig){
  return parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
}

// Reads the toggles off a client row (or a bot_config object/string). Keys lose their "bq_" prefix.
export function bqConfig(cOrBotConfig){
  const bc=botConfigOf(cOrBotConfig);
  const out={};
  for(const k of BQ_TOGGLES) out[k.slice(3)]=bc[k]===true;
  out.any=BQ_TOGGLES.some(k=>bc[k]===true);
  return out;
}

// ── Prompt rules ─────────────────────────────────────────────────────────────────────────────────
export const BQ_RULES={
  facts_only:'FACTS ONLY: Prices, fares, rates, fees, discounts, stock, seats, rooms or slots available, dates and times, and policies (refund, cancellation, visa, delivery, warranty) must come exactly from the information above (business prompt, knowledge base, catalogue, verified data). Never estimate, round, guess or give a "starting from" / "around" number that is not written there, and never use outside knowledge for these. If the exact fact is not there, do not answer it: write, as the very FIRST line of your reply, CHECK: followed by what the team must check, in English, in under 15 words (that line is removed before the customer sees it), then one short line in the customer\'s language saying you will check and get back to them (e.g. "Let me check this and get back to you shortly."). Everything else you may answer normally.',
  smart_handover:'NOT SURE? HAND OVER: If you are not confident your answer is right (the question needs a decision by the business, is a complaint or a special request, or you would have to guess), do not guess. Write, as the very FIRST line of your reply, HANDOVER: followed by the reason in English, in under 12 words (that line is removed before the customer sees it), then one short line in the customer\'s language saying a team member will reply here shortly.',
  no_repeat_ask:'NEVER ASK TWICE: Read the ALREADY KNOWN list and the whole conversation before you write. Never ask for something the customer already told you (dates, number of people, budget, from / to, destination, name, product, size). Use it instead ("For the 2 adults on 12 Dec…"). If something is unclear, confirm it in a few words rather than asking again from scratch.',
  next_step:'NEXT STEP: End every reply with one clear next step for the customer: a short question that moves things forward ("Shall I check fares for 12 Dec?") or 2-3 choices on a last line written as OPTIONS: First | Second | Third. Never end on a dead end ("Okay.", "Noted.", "Thank you."). Only when the customer is saying thanks or goodbye may you close warmly without a question.',
};

// ── Never ask twice: what the customer already told us ───────────────────────────────────────────
const MONTHS='jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DATE_RES=[
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?[\\s\\-/.]*(?:of\\s+)?(?:${MONTHS})\\b(?:[\\s,\\-/.]*\\d{4})?`, 'gi'),
  new RegExp(`\\b(?:${MONTHS})[\\s\\-.]*\\d{1,2}(?:st|nd|rd|th)?\\b(?:[\\s,\\-/.]*\\d{4})?`, 'gi'),
  /\b(?:0?[1-9]|[12]\d|3[01])[/\-](?:0?[1-9]|1[0-2])(?:[/\-](?:\d{4}|\d{2}))?\b/g,
  /\b(?:today|tonight|tomorrow|day after tomorrow|this weekend|next weekend|next week|next month|this month)\b/gi,
  new RegExp(`\\b(?:in|on|during|for|by|from)\\s+(?:early\\s+|mid\\s+|late\\s+|end\\s+of\\s+)?(?:january|february|march|april|june|july|august|september|october|november|december)\\b`, 'gi'),
];
const PEOPLE_UNIT='adults?|pax|people|persons?|members?|travell?ers?|passengers?|guests?|kids?|children|child|infants?|babies|baby';
const PEOPLE_RE=new RegExp(`\\b(\\d{1,2})\\s*(${PEOPLE_UNIT})\\b`, 'gi');
const PEOPLE_WORD_RE=new RegExp(`\\b(one|two|three|four|five|six|seven|eight|nine|ten)\\s+(${PEOPLE_UNIT})\\b`, 'gi');
const WORD_NUM={one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10};
const BUDGET_RE=/\b(?:budget|under|below|within|max(?:imum)?|up\s*to|upto|not more than|less than)\s*(?:is|of|:|around|about)?\s*((?:₹|rs\.?|inr|aed|usd|\$|sar|qar|omr|kwd|bhd|£|€)?\s*\d[\d,]*(?:\.\d+)?\s*(?:k|lakhs?|l)?\b(?:\s*(?:₹|rs|inr|aed|usd|dirhams?|rupees?|riyals?|sar|qar))?)/i;
// Words that are never a place in "X to Y" / "going to X".
const NOT_PLACE=new Set(('want wants wanted going go goes like need needs plan planning travel travelling traveling fly flying trip ticket tickets flight '
  +'flights me you us him her them it this that the a an and or is are was be have has get got book booking back return come coming visit '
  +'how what when where which who why please pls plz send share give tell know see check talk speak reply answer chat call message '
  +'up down out in on at by for with from to of my your our their its am also only just more less same price prices cost rate rates '
  +'buy order pay make take bring move shift change cancel confirm reach know able unable try trying start stop wait open close '
  +'next last coming week weekend month year today tomorrow tonight morning evening night soon please asap urgent').split(' '));
const PLACE='[\\p{L}][\\p{L}\\p{M}\'.-]{2,}';
const ROUTE_RES=[
  new RegExp(`\\bfrom\\s+(${PLACE}(?:\\s+\\p{Lu}[\\p{L}\\p{M}]+)?)\\s+(?:to|→|->)\\s+(${PLACE}(?:\\s+\\p{Lu}[\\p{L}\\p{M}]+)?)`, 'iu'),
  new RegExp(`(?:^|[\\s,(])(${PLACE})\\s*(?:\\bto\\b|→|->)\\s*(${PLACE})\\b`, 'iu'),
];
const DEST_RE=new RegExp(`\\b(?:trip to|going to|go to|come to|travel(?:l?ing)? to|fly(?:ing)? to|flight to|ticket to|tickets to|visit(?:ing)?|package (?:to|for)|holiday (?:in|to)|tour (?:to|of)|visa (?:for|to))\\s+(${PLACE}(?:\\s+\\p{Lu}[\\p{L}\\p{M}]+)?)`, 'iu');
const NAME_RE=/\b(?:my name is|my name's|i am called|call me)\s+([\p{L}][\p{L}\p{M}'-]{1,}(?:\s+[\p{Lu}][\p{L}\p{M}'-]+)?)/iu;
const cleanPlace=p=>{
  const words=String(p||'').trim().split(/\s+/).filter(w=>!NOT_PLACE.has(w.toLowerCase()));
  const s=words.join(' ').replace(/[.,'-]+$/, '');
  return s.length>=3 && !NOT_PLACE.has(s.toLowerCase())?s.charAt(0).toUpperCase()+s.slice(1):'';
};
const uniq=list=>{ const seen=new Set(); return list.filter(x=>{ const k=String(x).toLowerCase(); if(seen.has(k)) return false; seen.add(k); return true; }); };

// One customer message → the facts it states ({} when none). Newer messages win when merged.
export function bqExtractFacts(text){
  const t=String(text||'').replace(/\s+/g, ' ').trim();
  const out={};
  if(!t || t.length>1000 || /^FLOW_ANSWER:|^[A-Z_]{4,}$/.test(t)) return out;
  const dates=[];
  for(const re of DATE_RES){ re.lastIndex=0; for(const m of t.matchAll(re)) dates.push(m[0].trim().replace(/^(?:in|on|during|for|by|from)\s+/i, '')); }
  if(dates.length) out.dates=uniq(dates).slice(0, 2).join(' / ');
  const people=[];
  for(const m of t.matchAll(PEOPLE_RE)) people.push(`${Number(m[1])} ${m[2].toLowerCase()}`);
  for(const m of t.matchAll(PEOPLE_WORD_RE)) people.push(`${WORD_NUM[m[1].toLowerCase()]} ${m[2].toLowerCase()}`);
  const fam=t.match(/\bfamily of (\d{1,2}|two|three|four|five|six|seven|eight)\b/i);
  if(fam) people.push(`family of ${WORD_NUM[fam[1].toLowerCase()]||Number(fam[1])}`);
  if(!people.length && /\b(?:me and my (?:wife|husband|friend|mother|father|mom|dad|brother|sister|son|daughter)|couple|honeymoon)\b/i.test(t)) people.push('2 people');
  if(!people.length && /\b(?:solo|just me|only me|myself alone|travell?ing alone)\b/i.test(t)) people.push('1 person');
  if(people.length) out.travellers=uniq(people).slice(0, 3).join(', ');
  const b=t.match(BUDGET_RE);
  if(b && /\d/.test(b[1]) && !/^\s*\d{1,2}\s*$/.test(b[1])) out.budget=b[1].trim();
  for(const re of ROUTE_RES){
    const m=t.match(re);
    if(!m) continue;
    const from=cleanPlace(m[1]), to=cleanPlace(m[2]);
    if(from && to && from.toLowerCase()!==to.toLowerCase()){ out.from=from; out.to=to; break; }
  }
  if(!out.to){ const d=t.match(DEST_RE); const p=d&&cleanPlace(d[1]); if(p) out.to=p; }
  const n=t.match(NAME_RE);
  if(n && !NOT_PLACE.has(n[1].toLowerCase())) out.name=n[1].charAt(0).toUpperCase()+n[1].slice(1);
  return out;
}
// Merges the facts of each customer message, oldest first, on top of what was already known.
export function bqMergeFacts(known={}, texts=[]){
  const out={...(known||{})};
  for(const t of texts||[]) Object.assign(out, bqExtractFacts(t));
  return out;
}
const FACT_LABELS=[['dates','travel / visit dates'],['travellers','people'],['budget','budget'],['route','route'],['to','destination'],
  ['name','name'],['product','interested in']];
export function bqFactsLine(f={}){
  const parts=[];
  for(const [k, label] of FACT_LABELS){
    if(k==='route'){ if(f.from && f.to) parts.push(`${label}: ${f.from} → ${f.to}`); continue; }
    if(k==='to' && f.from) continue;
    if(f[k]) parts.push(`${label}: ${String(f[k]).slice(0, 80)}`);
  }
  return parts.join('; ');
}
export function bqKnownBlock(f={}){
  const line=bqFactsLine(f);
  return line?`ALREADY KNOWN (the customer told us; never ask for these again): ${line}.`:'';
}

// Removes a question sentence asking for something already known ("When are you planning to
// travel?" after "12 Dec"). The reply is kept as it is when nothing else would be left.
const ASK_RES={
  dates:/\b(?:when\b|what dates?|which dates?|which day|travel dates?|dates? of (?:travel|your trip|stay)|date of travel|check-?in (?:date|day)|planning to travel on|how soon)/i,
  travellers:/\bhow many\b[^?]{0,40}\b(?:people|persons?|pax|travell?ers|adults|guests|members|passengers|of you|kids|children)\b|\bnumber of (?:people|persons|pax|travell?ers|guests|passengers|adults)\b|\bwho (?:all )?(?:is|are) travell?ing\b/i,
  budget:/\bbudget\b|\bprice range\b|\bhow much (?:are you|would you like to|do you want to|can you) spend\b/i,
  from:/\b(?:where|which (?:city|airport|place))\b[^?]{0,40}\b(?:from|depart(?:ing|ure)?|flying out|starting)\b|\bdeparture (?:city|airport)\b|\bflying from\b/i,
  to:/\b(?:where|which (?:city|country|place|destination))\b[^?]{0,40}\b(?:go|travel|fly|visit|going|travell?ing|flying|heading|to)\b|\bdestination\b/i,
  name:/\b(?:your (?:good |full )?name|may i (?:know|have) your name|what(?:'s| is) your name)\b/i,
};
export const BQ_ASK_RES=ASK_RES;
const QUESTION_START=/^(?:what|when|where|which|who|how|may|could|can|would|shall|do|does|are|is|will)\b/i;
export function bqDropRepeatAsk(text, facts={}){
  const t=String(text||'');
  const known=Object.keys(ASK_RES).filter(k=>k==='to'?!!(facts.to):!!facts[k]);
  if(!known.length || !t.trim()) return t.trim();
  let changed=false;
  const lines=t.split('\n').map(line=>{
    if(/^\s*OPTIONS:/i.test(line)) return line;
    const parts=line.match(/[^.!?？]+[.!?？]*\s*/g)||[line];
    const kept=parts.filter(s=>{
      const q=/[?？]/.test(s) || QUESTION_START.test(s.trim());
      if(!q) return true;
      const hit=known.some(k=>ASK_RES[k].test(s));
      if(hit) changed=true;
      return !hit;
    });
    return kept.join('').trim();
  });
  if(!changed) return t.trim();
  const out=lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out && !/^\s*OPTIONS:/i.test(out)?out:t.trim();
}

// ── Running record across visits (stored in D1 bq_memory by worker.js) ──────────────────────────
export const BQ_SESSION_MS=24*60*60*1000;
// The stored record → {cur, last, returning}. A record untouched for a day starts a new visit: what
// the customer said last time moves to `last` (for the welcome back) and is no longer "known" —
// old travel dates don't belong to a new trip. The name is kept.
export function bqOpenMemory(stored, {now=Date.now(), updatedAt=null}={}){
  const m=parseObj(stored);
  const cur={...(m.cur||{})}, last=m.last&&typeof m.last==='object'?{...m.last}:null;
  const at=Date.parse(updatedAt||m.at||'');
  if(Number.isFinite(at) && now-at>=BQ_SESSION_MS){
    const {name, ...trip}=cur;
    const hasTrip=Object.keys(trip).length>0;
    return {cur:name?{name}:{}, last:hasTrip?{...trip, at:new Date(at).toISOString()}:last, returning:true};
  }
  return {cur, last, returning:false};
}
export function bqMemoryJson(mem, now=Date.now()){
  return JSON.stringify({cur:mem?.cur||{}, ...(mem?.last?{last:mem.last}:{}), at:new Date(now).toISOString()});
}

// ── Returning customers ──────────────────────────────────────────────────────────────────────────
// What the customer asked for / booked last time, from the stored record and the lead's own fields.
export function bqLastVisit({last=null, lead=null}={}){
  const l=last||{};
  const route=l.from&&l.to?`${l.from} → ${l.to}`:String(lead?.TravelRoute||'').trim();
  const to=!route?String(l.to||lead?.Destination||'').trim():'';
  const product=String(l.product||lead?.InterestedProduct||lead?.['Last Product Name']||lead?.ProductInterest||'').trim();
  const out={};
  if(route) out.route=route.slice(0, 80);
  if(to) out.to=to.slice(0, 60);
  if(product) out.product=product.slice(0, 80);
  if(l.travellers) out.travellers=String(l.travellers).slice(0, 60);
  if(l.dates) out.dates=String(l.dates).slice(0, 60);
  return out;
}
export function bqReturningLine({returning=false, last=null, lead=null, name='', lastCustomerMsgAt=null, now=Date.now()}={}){
  const at=Date.parse(lastCustomerMsgAt||last?.at||'');
  const away=Number.isFinite(at) && now-at>=BQ_SESSION_MS;
  if(!returning && !away) return '';
  const v=bqLastVisit({last, lead});
  const first=String(name||lead?.Name||'').trim().split(/\s+/)[0]||'';
  const days=Number.isFinite(at)?Math.max(1, Math.round((now-at)/BQ_SESSION_MS)):0;
  const what=[v.route&&`route ${v.route}`, v.to&&`destination ${v.to}`, v.product&&`${v.product}`, v.travellers, v.dates&&`dates ${v.dates}`].filter(Boolean);
  if(!what.length) return '';
  const example=v.route?`"Welcome back${first?' '+first:''}! Same ${v.route} route as last time?"`
    :v.to?`"Welcome back${first?' '+first:''}! Planning ${v.to} again?"`
    :`"Welcome back${first?' '+first:''}! Still looking at ${v.product}?"`;
  return `RETURNING CUSTOMER: ${first?first+' ':'This customer '}chatted with us${days?` ${days} day${days===1?'':'s'} ago`:' before'}. Last time: ${what.join(', ')}. If this message does not already say what they want, open with one short, warm welcome back and offer the same again, e.g. ${example}. If it does, answer it and mention the last visit only if it helps. Old dates belong to the last trip: confirm new dates instead of assuming them.`;
}

// ── Facts only / not sure: the hidden lines the AI writes for the team ──────────────────────────
const TAG_LINE=name=>new RegExp(`^[ \\t]*\\[?[ \\t]*\\**[ \\t]*${name}[ \\t]*\\**[ \\t]*[:：][ \\t]*(.*?)[ \\t]*\\]?[ \\t]*$`, 'gim');
const HANDOVER_LINE_RE=TAG_LINE('HANDOVER');
const CHECK_LINE_RE=TAG_LINE('CHECK');
function takeTag(text, re){
  let found='', hit=false;
  const out=String(text||'').replace(re, (m, what)=>{ hit=true; if(!found) found=String(what||'').replace(/\*+/g, '').trim().slice(0, 200); return ''; })
    .replace(/\n{3,}/g, '\n\n').trim();
  return {text:out, value:found, hit};
}
// Takes the HANDOVER: / CHECK: lines out → {text: what the customer reads, handover, check}.
export function bqExtractTags(text){
  const h=takeTag(text, HANDOVER_LINE_RE);
  const c=takeTag(h.text, CHECK_LINE_RE);
  return {text:c.text, handover:h.hit?(h.value||'not sure'):'', check:c.hit?(c.value||'not in our data'):''};
}

// Only the AI's HANDOVER: line out; any other text is returned exactly as it was. Capitals only: this
// runs for every account, and "Handover: Q4 2027" is a real line in a property's details.
const HANDOVER_CAPS_RE=new RegExp(HANDOVER_LINE_RE.source, 'gm');
export function bqStripHandover(text){ const h=takeTag(text, HANDOVER_CAPS_RE); return h.hit?h.text:text; }

// ── Smart handover: what in the customer's message needs a person ───────────────────────────────
const ASK_HUMAN_RES=[
  /\b(?:talk|speak|chat|connect|transfer|put me through)\b[^.?!\n]{0,30}\b(?:human|person|agent|staff|someone|somebody|representative|executive|manager|owner|real person|team member|customer care|support team)\b/i,
  /\b(?:call me|call back|callback|give me a call|can (?:someone|you) call)\b/i,
  /\b(?:human|real person|live agent|customer care) (?:please|pls|plz)\b|\bnot (?:a |the )?bot\b|\bstop (?:the )?bot\b/i,
  /ആളോട്\s*സംസാരിക്കണം|സ്റ്റാഫിനോട്|ഒന്ന്\s*വിളിക്കാമോ|വിളിക്കൂ/,
  /किसी\s*इंसान|एजेंट\s*से\s*बात|कॉल\s*(?:करो|कीजिए|करें)/,
  /موظف|شخص\s*حقيقي|اتصل\s*بي|خدمة\s*العملاء/,
];
const PAYMENT_RES=[
  /\b(?:refund|chargeback|charged twice|double charged|overcharged|wrong amount|extra charge)\b/i,
  /\b(?:money|amount|payment|paid|rs|aed|inr)\b[^.?!\n]{0,30}\b(?:deducted|debited|cut|gone|taken|stuck|not (?:received|reflected|confirmed|returned|credited)|failed)\b/i,
  /\bpaid\b[^.?!\n]{0,30}\b(?:but|still|no)\b[^.?!\n]{0,30}\b(?:not|no|nothing|didn'?t|haven'?t)\b/i,
  /\bpayment (?:failed|issue|problem|error|not (?:done|received|confirmed|reflected))\b/i,
  /പണം\s*(?:പോയി|കട്ട്|കട്ടായി|കുറഞ്ഞു)|റീഫണ്ട്/,
  /पैसे\s*(?:कट|कटे|कट\s*गए)|रिफंड|पेमेंट\s*(?:फेल|नहीं)/,
  /استرداد|استرجاع\s*المبلغ|تم\s*خصم/,
];
const ANGRY_RES=[
  /\b(?:angry|furious|pathetic|useless|worst|ridiculous|nonsense|disgusting|horrible|terrible (?:service|experience)|fed up|sick of|unacceptable|waste of (?:time|money)|stupid|idiot|shame on you|never again|cheat(?:ed|ing)?|fraud|scam(?:mer)?s?|liars?|consumer court|legal action|police complaint)\b/i,
  /\b(?:i want to|i will|going to) (?:complain|file a complaint|report you)\b|\bcomplaint\b/i,
  /മോശം\s*സർവീസ്|തട്ടിപ്പ്|ചതി|വൃത്തികെട്ട/,
  /बकवास|घटिया|धोखा|फ्रॉड/,
  /احتيال|نصاب|سيء\s*جدا|شكوى/,
];
// Shouting: 3+ words in capitals together with !! or ??, e.g. "WHERE IS MY ORDER!!".
function shouting(t){
  const caps=(t.match(/\b[A-Z]{3,}\b/g)||[]).filter(w=>!/^(?:AED|INR|USD|SAR|QAR|OMR|PNR|ETA|ID|OK|OTP|UAE|USA|KSA|UK|GCC|PDF|COD|EMI|GST|VAT)$/.test(w));
  return caps.length>=3 && /[!?]{2,}/.test(t);
}
// The customer's message → {reason} when a person should take over now, else null.
//   payment_dispute > angry > asked_human (the first that matches).
export function bqHandoverTrigger(text){
  const t=String(text||'').trim();
  if(!t || t.length>1500 || /^FLOW_ANSWER:/.test(t)) return null;
  if(PAYMENT_RES.some(re=>re.test(t))) return {reason:'payment_dispute'};
  if(ANGRY_RES.some(re=>re.test(t)) || shouting(t)) return {reason:'angry'};
  if(ASK_HUMAN_RES.some(re=>re.test(t))) return {reason:'asked_human'};
  return null;
}
export const BQ_HANDOVER_WHY={
  payment_dispute:'the customer reports a payment / refund problem',
  angry:'the customer is upset or angry',
  asked_human:'the customer asked for a person',
  not_sure:'the bot was not sure of the answer',
  facts_check:'the answer is not in your data (the bot said it will check)',
  failed_twice:'the bot could not answer twice in a row',
  unverified_price:'the bot was about to quote a price that is not in your data',
  limit_chat:'this chat reached the daily bot-reply limit',
  reception_handoff:'the receptionist collected the customer\'s details',
};
// What the customer reads when the chat is handed over (English, Malayalam, Tamil, Hindi, Arabic;
// worker.js translates for any other language).
export function bqHandoverReply(reason, lang='en'){
  const L={
    payment_dispute:{en:'Sorry for the trouble with the payment 🙏 I\'ve passed this to our team — they\'ll check it and reply here shortly.',
      ml:'പേയ്മെന്റിലെ പ്രശ്നത്തിന് ക്ഷമിക്കണം 🙏 ഞങ്ങളുടെ ടീമിനെ അറിയിച്ചിട്ടുണ്ട്, അവർ പരിശോധിച്ച് ഉടനെ മറുപടി തരും.',
      ta:'பணம் செலுத்தியதில் ஏற்பட்ட சிரமத்திற்கு மன்னிக்கவும் 🙏 எங்கள் டீமிடம் சொல்லியிருக்கிறேன், அவர்கள் சரிபார்த்து விரைவில் பதில் தருவார்கள்.',
      hi:'पेमेंट में हुई परेशानी के लिए माफ़ी 🙏 मैंने हमारी टीम को बता दिया है, वे जाँच करके जल्दी यहीं जवाब देंगे।',
      ar:'نعتذر عن مشكلة الدفع 🙏 أبلغت فريقنا، سيقومون بالمراجعة والرد هنا قريبًا.'},
    angry:{en:'I\'m really sorry about this 🙏 I\'m passing your chat to our team right now so they can sort it out for you personally.',
      ml:'ഇതിൽ വളരെ ഖേദമുണ്ട് 🙏 നിങ്ങളുടെ ചാറ്റ് ഇപ്പോൾ തന്നെ ഞങ്ങളുടെ ടീമിന് കൈമാറുന്നു, അവർ നേരിട്ട് പരിഹരിക്കും.',
      ta:'இதற்கு மிகவும் வருந்துகிறேன் 🙏 உங்கள் சாட்டை இப்போதே எங்கள் டீமிடம் கொடுக்கிறேன், அவர்கள் நேரடியாக சரி செய்வார்கள்.',
      hi:'इसके लिए सच में माफ़ी 🙏 मैं आपकी चैट अभी हमारी टीम को दे रही हूँ, वे खुद इसे ठीक करेंगे।',
      ar:'نعتذر جدًا عن ذلك 🙏 سأحوّل محادثتك الآن إلى فريقنا ليحلّوا الأمر بأنفسهم.'},
    asked_human:{en:'Sure 🙏 Connecting you to our team now — someone will reply here shortly.',
      ml:'തീർച്ചയായും 🙏 ഇപ്പോൾ ഞങ്ങളുടെ ടീമുമായി കണക്ട് ചെയ്യുന്നു, ഉടനെ മറുപടി തരും.',
      ta:'நிச்சயமாக 🙏 இப்போது எங்கள் டீமுடன் இணைக்கிறேன், விரைவில் பதில் தருவார்கள்.',
      hi:'ज़रूर 🙏 अभी हमारी टीम से जोड़ रही हूँ, कोई जल्दी यहीं जवाब देगा।',
      ar:'بالتأكيد 🙏 أوصلك الآن بفريقنا، وسيرد عليك أحدهم هنا قريبًا.'},
    other:{en:'Let me get a team member to help with this — they\'ll reply here shortly 🙏',
      ml:'ഇതിന് ഞങ്ങളുടെ ടീമിലെ ഒരാൾ സഹായിക്കും, ഉടനെ മറുപടി തരും 🙏',
      ta:'இதற்கு எங்கள் டீமில் ஒருவர் உதவுவார், விரைவில் பதில் தருவார்கள் 🙏',
      hi:'इसमें हमारी टीम का कोई सदस्य मदद करेगा, जल्दी यहीं जवाब देंगे 🙏',
      ar:'سيساعدك أحد أعضاء فريقنا في هذا، وسيرد هنا قريبًا 🙏'},
  };
  const set=L[reason]||L.other;
  return set[lang]||set.en;
}
// The private note the team sees in the chat when the bot hands over.
export function bqStaffNote({reason='', detail='', userText='', facts=null}={}){
  const why=BQ_HANDOVER_WHY[reason]||String(reason||'the bot handed over');
  const lines=[`🤝 Bot handed this chat to you: ${why}.`];
  if(detail) lines.push(`Bot's note: ${String(detail).slice(0, 200)}`);
  if(String(userText||'').trim()) lines.push(`Customer said: "${String(userText).trim().slice(0, 300)}"`);
  const known=facts?bqFactsLine(facts):'';
  if(known) lines.push(`Known so far: ${known}`);
  lines.push('Please reply to the customer.');
  return lines.join('\n');
}

// ── Failed twice in a row ────────────────────────────────────────────────────────────────────────
const CHECK_PROMISE_RE=/\b(?:let me check|i(?:'ll| will) check|checking (?:this|that|for you)|get back to you|one moment,? checking)\b|ടീമിനോട് ചോദിച്ച|നോക്കിയിട്ട് പറയാം|டீமிடம் கேட்டு|சரிபார்த்துச் சொல்கிறேன்|टीम से पूछकर|देखकर बताती/i;
// A bot reply that answered nothing: "I didn't understand", or "let me check / get back to you".
export function bqIsDeadEnd(text){
  const t=String(text||'').trim();
  if(!t) return true;
  return rqIsDontUnderstand(t) || (t.length<=220 && CHECK_PROMISE_RE.test(t));
}
// This reply is a dead end and so was the bot's previous one (staff messages don't count).
export function bqFailedTwice(history=[], reply='', {thisTurnStuck=false}={}){
  if(!thisTurnStuck && !bqIsDeadEnd(reply)) return false;
  const lastBot=[...(history||[])].reverse().find(m=>m?.role==='assistant' && !m.by && typeof m.content==='string');
  return !!lastBot && bqIsDeadEnd(lastBot.content);
}

// ── Next step ────────────────────────────────────────────────────────────────────────────────────
const CLOSING_RE=/^(?:ok+|okay|k+|thanks?|thank\s*(?:you|u)|thx|tq|ty|bye|goodbye|good night|gn|see you|noted|fine|done|great|cool|sure|alright|👍|🙏|❤️|nanni|nandi|sheri|seri|shukran|dhanyavad|धन्यवाद|شكرا)[\s!.,🙏👍😊❤️]*$/iu;
// True when the reply leaves the customer with nothing to do: no question, no buttons, and the
// customer wasn't just closing the chat.
export function bqIsDeadEndReply(reply, {userText='', hasButtons=false}={}){
  const r=String(reply||'').trim();
  if(!r || hasButtons) return false;
  if(/[?？]/.test(r) || /^\s*OPTIONS:/im.test(r)) return false;
  if(CLOSING_RE.test(String(userText||'').trim())) return false;
  return true;
}
// Tappable fallback for a dead-end reply (values land on existing handling: a question / WANTS_HUMAN).
export function bqNextStepButtons({handover=true}={}){
  return [{title:'Ask another question', value:'I have another question'}, ...(handover?[{title:'Talk to our team', value:'Talk to a human'}]:[])];
}

// ── Learn from staff corrections ─────────────────────────────────────────────────────────────────
export const BQ_CORRECTION_WINDOW_MS=30*60*1000;
export const BQ_CORRECTIONS_MAX=200;
export const BQ_CORRECTIONS_PROMPT=4;
function words(s){ return new Set(String(s||'').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[]); }
function similarity(a, b){
  const wa=words(a), wb=words(b);
  if(!wa.size || !wb.size) return 0;
  let o=0; for(const w of wa) if(wb.has(w)) o++;
  return o/Math.max(wa.size, wb.size);
}
const clean=(s, n)=>String(s||'').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
// A team member's message right after a bot reply (no customer message in between, within 30 min)
// → {customer_text, bot_text, staff_text}; null when it isn't a correction.
export function bqCorrectionPair(history=[], staffText='', {now=Date.now()}={}){
  const staff=clean(staffText, 600);
  if(staff.length<4 || /^https?:\/\/\S+$/i.test(staff) || /^\s*OPTIONS:/im.test(staff) || (staff.match(/\p{L}/gu)||[]).length<3) return null;
  const h=(history||[]).filter(m=>m && typeof m.content==='string' && (m.role==='user' || m.role==='assistant'));
  // The team's own message may already be in the history: look at what came before it.
  while(h.length && h[h.length-1].role==='assistant' && h[h.length-1].by) h.pop();
  const lastIdx=h.length-1;
  const bot=h[lastIdx];
  if(!bot || bot.role!=='assistant' || bot.by) return null;
  const at=Date.parse(bot.ts||'');
  if(Number.isFinite(at) && now-at>BQ_CORRECTION_WINDOW_MS) return null;
  const botText=clean(bot.content, 600);
  if(!botText || similarity(botText, staff)>=0.8) return null;
  const user=[...h.slice(0, lastIdx)].reverse().find(m=>m.role==='user');
  if(!user) return null;
  return {customer_text:clean(user.content, 300), bot_text:botText, staff_text:staff};
}
// The corrections that fit this customer message best (at least one shared word), newest first on ties.
export function bqPickCorrections(rows=[], userText='', max=BQ_CORRECTIONS_PROMPT){
  const q=words(userText);
  if(!q.size) return [];
  return (rows||[])
    .filter(r=>r && r.enabled!==0 && r.enabled!==false && String(r.staff_text||'').trim())
    .map(r=>{ let o=0; for(const w of words(`${r.customer_text||''} ${r.bot_text||''}`)) if(q.has(w)) o++; return {r, o}; })
    .filter(x=>x.o>0)
    .sort((a, b)=>b.o-a.o || String(b.r.created_at||'').localeCompare(String(a.r.created_at||'')))
    .slice(0, max).map(x=>x.r);
}
export function bqCorrectionsBlock(picked=[]){
  if(!picked?.length) return '';
  const q=s=>JSON.stringify(clean(s, 300));
  return '\n\nTEAM CORRECTIONS: In earlier chats a team member stepped in right after a bot reply. Learn from them: answer the way the team did and avoid the bot\'s mistake. Take prices, dates and other facts only from the information above (an old correction may be out of date).\n'
    +picked.map(r=>`  Customer: ${q(r.customer_text)} → Bot said: ${q(r.bot_text)} → Team replied: ${q(r.staff_text)}`).join('\n');
}

// ── Daily limits ─────────────────────────────────────────────────────────────────────────────────
export const BQ_LIMIT_CHAT_OPTIONS=[10,20,30,50,100];
export const BQ_LIMIT_DAY_OPTIONS=[100,200,500,1000,2000,5000];
export const BQ_LIMIT_AI_OPTIONS=[200,500,1000,1500,3000,5000,10000];
export const BQ_LIMIT_DEFAULTS={chat:30, day:500, ai:1500};
export function bqLimitsConfig(cOrBotConfig){
  const bc=botConfigOf(cOrBotConfig);
  const pick=(v, opts, d)=>opts.includes(Number(v))?Number(v):d;
  return {on:bc.bq_limits===true,
    chat:pick(bc.bq_limit_chat, BQ_LIMIT_CHAT_OPTIONS, BQ_LIMIT_DEFAULTS.chat),
    day:pick(bc.bq_limit_day, BQ_LIMIT_DAY_OPTIONS, BQ_LIMIT_DEFAULTS.day),
    ai:pick(bc.bq_limit_ai, BQ_LIMIT_AI_OPTIONS, BQ_LIMIT_DEFAULTS.ai)};
}
// Counts so far today → the limit this turn would go over ('day' | 'ai' | 'chat'), or ''.
export function bqLimitHit({chat=0, day=0, ai=0}={}, cfg){
  if(!cfg?.on) return '';
  if(day>=cfg.day) return 'day';
  if(ai>=cfg.ai) return 'ai';
  if(chat>=cfg.chat) return 'chat';
  return '';
}
// The day the counters belong to (UTC date, the same for every isolate).
export function bqDayKey(now=Date.now()){ return new Date(now).toISOString().slice(0, 10); }
export function bqLimitNote(scope, cfg){
  if(scope==='chat') return `⏸️ Bot paused for this chat: it already sent ${cfg.chat} replies here today (daily limit per chat, Settings → Persona & Tone → Answer quality). This can be a loop or a spammer. Please take over; the bot answers this chat again tomorrow.`;
  if(scope==='ai') return `⏸️ Bot paused: the account reached its daily limit of ${cfg.ai} AI calls (Settings → Persona & Tone → Answer quality). Please reply to customers yourself today, or raise the limit.`;
  return `⏸️ Bot paused: the account reached its daily limit of ${cfg.day} bot replies (Settings → Persona & Tone → Answer quality). Please reply to customers yourself today, or raise the limit.`;
}

// ── Chat scores (Health Check) ───────────────────────────────────────────────────────────────────
export const BQ_FINISHED_MS=6*60*60*1000;
const steps=r=>{ try{ const s=JSON.parse(r?.steps_json||'[]'); return Array.isArray(s)?s.map(x=>x?.step).filter(Boolean):[]; }catch(e){ return []; } };
const BOOKED_ROUTE_RE=/order|book|checkout|selfserve|payment|confirm/i;
const BOOKED_TEXT_RE=/\b(?:booking (?:is )?confirmed|order (?:is |has been )?(?:confirmed|placed)|payment (?:received|successful|confirmed)|your voucher|booking id|order id|order number|thank you for (?:your )?(?:order|booking))\b/i;
// bot_reply_log rows (any order) → one score per chat that has gone quiet for 6 h.
//   outcome: booked | handed_over | stuck | resolved     score: 0-100 (higher is better)
export function bqScoreChats(rows=[], {now=Date.now(), finishedMs=BQ_FINISHED_MS}={}){
  const by=new Map();
  for(const r of rows||[]){
    const k=String(r?.conv_id||r?.phone||'');
    if(!k) continue;
    if(!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const out=[];
  for(const [k, list] of by){
    list.sort((a, b)=>String(a.created_at).localeCompare(String(b.created_at)));
    const lastAt=Date.parse(list[list.length-1].created_at);
    if(!Number.isFinite(lastAt) || now-lastAt<finishedMs) continue;
    let stuck=0, failed=0, handed=false, booked=false, limited=false, notSure=0;
    const why=[];
    for(const r of list){
      const s=steps(r);
      const isStuck=s.includes('fallback_used') || s.includes('ai_gave_up') || s.includes('bq_failed_twice') || (r.ok && rqIsDontUnderstand(r.reply));
      if(isStuck) stuck++;
      if(!r.ok) failed++;
      if(s.includes('bq_check') || s.includes('human_like_check') || s.includes('bq_not_sure')) notSure++;
      if(r.route==='human' || s.includes('rq_handover') || s.includes('bq_handover') || s.includes('buyer_handoff')) handed=true;
      if(s.includes('bq_limit')) limited=true;
      if(BOOKED_ROUTE_RE.test(String(r.route||'')) && BOOKED_TEXT_RE.test(String(r.reply||''))) booked=true;
      else if(BOOKED_TEXT_RE.test(String(r.reply||''))) booked=true;
    }
    let score=100-25*stuck-15*failed-10*notSure-(limited?20:0)-(handed&&!booked?10:0);
    score=Math.max(0, Math.min(100, score));
    if(booked) score=Math.max(score, 80);
    const outcome=booked?'booked':handed?'handed_over':stuck?'stuck':'resolved';
    if(stuck) why.push(`${stuck} unanswered`);
    if(failed) why.push(`${failed} not delivered`);
    if(notSure) why.push(`${notSure} "let me check"`);
    if(limited) why.push('hit the daily limit');
    if(handed) why.push('handed to the team');
    const lastUser=[...list].reverse().find(r=>String(r.user_text||'').trim());
    out.push({conv_id:list[0].conv_id||'', phone:list[0].phone||'', key:k, turns:list.length, score, outcome, why:why.join(', '),
      last_customer_text:String(lastUser?.user_text||'').slice(0, 120), last_at:list[list.length-1].created_at});
  }
  return out;
}
export function bqScoreSummary(scored=[]){
  const s={total:scored.length, booked:0, handed_over:0, stuck:0, resolved:0, average:0};
  for(const c of scored) s[c.outcome]++;
  s.average=scored.length?Math.round(scored.reduce((n, c)=>n+c.score, 0)/scored.length):0;
  return s;
}
export function bqWeakestChats(scored=[], max=5){
  return [...scored].filter(c=>c.score<100).sort((a, b)=>a.score-b.score || String(b.last_at).localeCompare(String(a.last_at))).slice(0, max);
}
// "+971 50 *** 4567" — enough for the owner to recognise the chat, no full number in the report.
export function bqMaskPhone(p){
  const d=String(p||'').replace(/\D/g, '');
  return d.length>=6?`+${d.slice(0, d.length-7>0?d.length-7:2)}…${d.slice(-4)}`:String(p||'');
}

// ── Prompt block ─────────────────────────────────────────────────────────────────────────────────
export function bqPromptBlock(cfg, {facts=null, returningLine='', corrections=[]}={}){
  if(!cfg?.any) return '';
  const parts=[];
  for(const key of Object.keys(BQ_RULES)) if(cfg[key]) parts.push(BQ_RULES[key]);
  if(cfg.no_repeat_ask){ const k=bqKnownBlock(facts||{}); if(k) parts.push(k); }
  if(cfg.returning && returningLine) parts.push(returningLine);
  let out=parts.length?'\n\nANSWER QUALITY (follow these over the default style):\n'+parts.map(p=>'- '+p).join('\n'):'';
  if(cfg.learn_corrections) out+=bqCorrectionsBlock(corrections);
  return out;
}
