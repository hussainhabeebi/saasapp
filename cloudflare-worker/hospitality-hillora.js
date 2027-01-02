// Hospitality style "Hillora" — two bot messages, then the team takes over.
// Picked in Settings → Modules → Hospitality → Sub-style "Hillora".
//
//   1. First message from the guest (any message) → the auto-reply "Thank you for contacting
//      Hillora Tales!" asking for check-in, check-out, number of guests, group type (Mixed Group /
//      Bachelor's) and preferred stay type (Resort / Homestay / Pool Villa). The text can be
//      changed in Settings (hillora_intro).
//   2. The guest's next message (their details) → the confirmation "Thank you for sharing your
//      travel details! …", the details are saved on the lead (hillora_* qualification answers),
//      the chat is handed to the team (assigned to the lead owner, who is alerted, plus a private
//      note with the details) and the bot stays silent for that guest. The handover lifts by
//      itself after 2 days (hilloraReleaseLead) and the flow starts again.
//   Nothing else is sent by the bot: no AI answers in between, no follow-up questions.
//   (The availability / options / hold / voucher helpers below only serve guests already mid-booking
//   from earlier versions of this flow and the staff "Confirm" → voucher.)
//
// Pure decisions only (no I/O) so they can be unit-tested; worker.js sends the messages.

import {h3Norm, h3Truncate, h3ExactName, h3MentionsName, h3WordsMatch, h3PageRows} from './hospitality-h3.js';
import {rv1ParseDate} from './hospitality-resorts-v1.js';
import {hpFmtDate, hpFmtMoney, hpNightsBetween} from './hospitality-pro.js';
import {taPdf} from './travel-itinerary.js';

export const HILLORA_STYLE='hillora';
export const HILLORA_NAV={
  otherUnits:'↩ Other properties',
};
// The handover lifts by itself this long after it started.
export const HILLORA_HANDOVER_MS=2*24*60*60*1000;
export const HILLORA_CHAT_BUTTON='Chat with Staff';
const DESC_MAX=72;

// Step 1: the auto-reply to the guest's first message, with the details to share.
export const HILLORA_INTRO_DEFAULT=`Thank you for contacting *Hillora Tales*! 🌿

Your perfect hill-stay experience begins here. 🏞️

To help us find the perfect stay for you, please share the following details:

*Check-in Date:*
*Check-out Date:*
*Number of Guests:*
*Group Type:* Mixed Group / Bachelor's
*Preferred Stay Type:* Resort / Homestay / Pool Villa

Our team will get back to you shortly. 😊`;
// Step 2: the confirmation once the guest has shared the details; the team takes over after it.
export const HILLORA_CONFIRM_TEXT=`Thank you for sharing your travel details! 🙏

Our team will now check the availability of your preferred stay based on your requirements.

We'll get back to you shortly with the best available options and prices.

Let your perfect hill-stay experience begin with *Hillora Tales*! 🌄✨`;
// Settings → Hospitality → Hillora → Intro message; the default when left blank.
export function hilloraIntroText(c){
  const t=String(c?.hillora_intro||'').replace(/\r/g, '').trim();
  return t || HILLORA_INTRO_DEFAULT;
}

export function hilloraIsStyle(c){
  return !!c && String(c.hospitality_enabled||'').toLowerCase()==='yes' && c.hospitality_style===HILLORA_STYLE;
}

function natCmp(a, b){
  return String(a).localeCompare(String(b), undefined, {numeric:true, sensitivity:'base'});
}
export function hilloraUnits(units){
  return (units||[]).filter(u=>u && String(u.name||'').trim()).slice().sort((a, b)=>natCmp(a.name, b.name));
}
// How well a unit fits the guest's requirement (Resort / Homestay) and pool preference: the ones
// that fit go first. Nothing is hidden — a unit with no type written still shows, after them.
function unitText(u){
  return [u?.name, u?.unit_type, u?.amenities, u?.description].map(x=>String(x||'')).join(' ').toLowerCase();
}
export function hilloraUnitScore(u, f={}){
  const t=unitText(u);
  let s=0;
  if(f.requirement==='Homestay' && /home\s*-?\s*stay/.test(t)) s+=2;
  if(f.requirement==='Resort' && /resort/.test(t)) s+=2;
  const pool=/\bpool\b/.test(t) && !/\bno\s+pool\b|\bwithout\s+(?:a\s+)?pool\b/.test(t);
  if(f.pool==='With Pool' && pool) s+=1;
  if(f.pool==='Without Pool' && !pool) s+=1;
  return s;
}
export function hilloraRankUnits(units, f={}){
  const list=hilloraUnits(units);
  if(!f?.requirement && !f?.pool) return list;
  return list.map((u, i)=>({u, i, s:hilloraUnitScore(u, f)})).sort((a, b)=>b.s-a.s || a.i-b.i).map(x=>x.u);
}

// One line under a unit's name in the list: guests and type.
export function hilloraUnitDesc(u){
  const parts=[];
  const a=Number(u?.capacity_adults)||0, k=Number(u?.capacity_children)||0;
  if(a) parts.push(`${a} adult${a===1?'':'s'}${k?` + ${k} child${k===1?'':'ren'}`:''}`);
  if(u?.unit_type && String(u.unit_type).trim()) parts.push(String(u.unit_type).trim());
  return h3Truncate(parts.join(' · '), DESC_MAX);
}
export function hilloraUnitRows(units, f={}){
  return hilloraRankUnits(units, f).map(u=>({title:u.name, value:u.name, desc:hilloraUnitDesc(u)}));
}
// The properties as one WhatsApp message's options (up to 10, "More units · page N" past that).
export function hilloraUnitPage(units, page=1, f={}){
  return h3PageRows(hilloraUnitRows(units, f), 'units', page);
}
export function hilloraMoreTap(text){
  const m=String(text||'').trim().match(/^(?:more\s+)?units\s*·\s*page\s*(\d+)$/i);
  return m?{page:Number(m[1])}:null;
}
export const HILLORA_UNITS_PROMPT='Please select a property below 👇';
export function hilloraUnitsPromptText(f={}){
  const name=String(f?.name||'').trim().split(/\s+/)[0];
  return `Thank you${name?` ${name}`:''}! 🙏 We've noted your details.\n\n${HILLORA_UNITS_PROMPT}`;
}

// The details sent with a unit's photos: name, guests, type, amenities and description (no price —
// the team shares it once the guest is handed over).
export function hilloraUnitDetailsText(u, property=null){
  const lines=[`*${u.name}*${property?.name?` · ${property.name}`:''}`];
  const d=hilloraUnitDesc(u); if(d) lines.push(`👥 ${d}`);
  if(Number(u.bedrooms)>0) lines.push(`🛏️ ${u.bedrooms} bedroom${Number(u.bedrooms)===1?'':'s'}`);
  if(u.amenities && String(u.amenities).trim()) lines.push(`✨ ${String(u.amenities).trim().replace(/\s*\n\s*/g, ', ')}`);
  if(u.description && String(u.description).trim()) lines.push('', String(u.description).trim());
  return lines.join('\n');
}
export function hilloraPhotoUrls(u){
  return [u?.image_url_1, u?.image_url_2, u?.image_url_3, u?.image_url_4, u?.image_url_5].map(x=>String(x||'').trim()).filter(Boolean);
}

function navIsOtherUnits(text){
  const t=h3Norm(text);
  return h3ExactName(text, HILLORA_NAV.otherUnits) || h3ExactName(text, '↩ Other units')
    || /^(other|another|all|more|different|show)\s+(units?|rooms?|villas?|cottages?|options?|properties|property|stays?)$/.test(t)
    || /^(units|rooms|properties|menu)$/.test(t);
}
const GREETING_RE=/^(hi+|hello+|hey+|hai+|hlo|helo|hola|start|menu|restart|good\s+(morning|afternoon|evening|day)|namaste|namaskaram|salam|assalamu\s*alaikum|as+alam\w*)(\s+(there|team|sir|madam|mam))?[\s!.]*$/i;
const QUESTION_RE=/[?؟]|\b(?:what|which|when|where|why|how|who|is|are|does|do|did|can|could|will|would|should|any|tell|explain|include[sd]?|allowed|near|distance|far)\b/i;
const ENQUIRY_RE=/\b(units?|rooms?|villas?|cottages?|stays?|resorts?|homestays?|properties|property|available|availability|options?|book(ing)?|photos?|pictures?|images?|rates?|price|tariff)\b/i;

function uniqueBy(list, pred){
  const hits=(list||[]).filter(pred);
  return hits.length===1?hits[0]:null;
}
function longestBy(list, pred){
  const hits=(list||[]).filter(pred);
  if(!hits.length) return null;
  return hits.sort((a, b)=>String(b.name).length-String(a.name).length)[0];
}

// The flow's steps, kept in ctx.form:
//   ''         nothing sent yet
//   'sent'     the greeting (stay questions) is out, waiting for the details
//   'asked'    the details came in short; the missing ones were asked for
//   'options'  the details are in, the Available Stay Options are out ('details': the same,
//              saved by the earlier version of this flow)
//   'confirm'  an option was picked: Booking Details out, held, waiting for the payment
//   'claimed'  the guest says it is paid; the team verifies it
//   'booked'   payment verified, booking confirmed, voucher sent
//   'done'     handed to the team (a stay with no rate set)
export const HILLORA_WAITING=['sent','asked'];
export const HILLORA_LISTED=['options','details'];
export const HILLORA_PAYING=['confirm','claimed'];
const PAID_RE=/\b(?:paid|payment\s+(?:done|completed?|made|sent|success(?:ful)?)|(?:amount|money|advance)\s+(?:sent|transferred|paid)|transferred|i\s+have\s+(?:paid|sent)|done\s+(?:the\s+)?payment|gpay\s+done|upi\s+done)\b/i;
export function hilloraIsPaidClaim(text){
  const t=String(text||'').trim();
  return !!t && PAID_RE.test(t) && !/[?؟]|\b(?:how|where|when|can|should)\b/i.test(t);
}

// The two-step flow: which bot message this guest message gets.
//   'intro'    a new guest, or one starting again (no step yet, or an earlier visit finished)
//   'confirm'  the auto-reply is out: this message is the details → confirmation + handover
//   null       a guest mid-booking from an earlier version of this flow (the old steps handle it)
export const HILLORA_RESTART=['', 'done', 'booked'];
export function hilloraTwoStep({ctx={}, isNewLead=false}={}){
  const form=String(ctx?.form||'');
  if(isNewLead) return 'intro';
  if(HILLORA_WAITING.includes(form)) return 'confirm';
  if(HILLORA_RESTART.includes(form)) return 'intro';
  return null;
}

// (Earlier version.) Decides this turn's step. Returns null when the message isn't part of the guided flow — the AI
// answers it (100% AI in between) — else:
//   {type:'intro', aiFirst?}       the greeting + stay questions
//   {type:'details'}               the message holds the stay details (worker checks availability)
//   {type:'options', page?}        the Available Stay Options again
//   {type:'unit', unitId}          an option / property picked → Booking Details + payment (or its
//                                  photos, when the details aren't in yet)
//   {type:'paid'}                  "paid" (or a screenshot — worker) while the payment is awaited
// ctx = the lead's saved {unit, form}; gotDetails = the message reads as the stay details.
export function hilloraDecide({text, isNewLead=false, ctx={}, units=[], gotDetails=false}){
  const t=String(text||'').trim();
  if(!t) return null;
  const list=hilloraUnits(units);
  if(!list.length) return null;
  const waiting=HILLORA_WAITING.includes(ctx.form);
  const listed=HILLORA_LISTED.includes(ctx.form);
  const paying=HILLORA_PAYING.includes(ctx.form);
  const booked=ctx.form==='booked' || ctx.form==='done';

  if(paying && hilloraIsPaidClaim(t)) return {type:'paid'};

  const more=hilloraMoreTap(t);
  if(more) return {type:'options', page:more.page};
  if(navIsOtherUnits(t)) return {type:'options', page:1};

  // A tap (or the whole message) naming a property exactly.
  const tap=list.find(u=>h3ExactName(t, u.name));
  if(tap) return {type:'unit', unitId:tap.id};

  if(gotDetails) return {type:'details'};

  // 100% AI in between: a question is the AI's; the flow picks up where it was.
  if(QUESTION_RE.test(t) && t.split(/\s+/).length>2){
    if(waiting) return null; // the questions are already out — not asked again
    if((isNewLead || !ctx.form) && !booked && !listed && !paying) return {type:'intro', aiFirst:true};
    return null;
  }
  if(booked || paying) return null;
  const named=longestBy(list, u=>h3MentionsName(t, u.name)) || uniqueBy(list, u=>h3WordsMatch(t, u.name));
  if(named && t.split(/\s+/).length<=6) return {type:'unit', unitId:named.id};

  // A "hi" while the stay questions are already out is the AI's (a short hello back): sending the
  // whole intro again is the repeat guests complained about (hospitality audit, Dec 2026).
  if(GREETING_RE.test(t)) return listed?{type:'options', page:1}:(waiting && !/^\s*(start|menu|restart)\b/i.test(t)?null:{type:'intro'});
  if(isNewLead) return {type:'intro'};
  if(ENQUIRY_RE.test(t) && t.split(/\s+/).length<=4){
    if(listed) return {type:'options', page:1};
    if(!ctx.form) return {type:'intro'};
  }
  return null;
}

// ── Stay details ────────────────────────────────────────────────────────────────────────────────
export const HILLORA_FORM_FIELDS=['name','checkin','checkout','guests','group','requirement','rooms','pool','adults','kids_6_12','kids_below_6'];
export const HILLORA_FORM_LABEL={
  name:'Name', checkin:'Check-in Date', checkout:'Check-out Date', guests:'Number of Guests', group:'Group Type',
  requirement:'Preferred Stay Type', rooms:'How many rooms',
  pool:'Pool Preference', adults:'Adults (Above 12 years)', kids_6_12:'Age 6–12 years', kids_below_6:'Below 6 years',
};
// The minimum to check availability: the dates. Asked for once when the reply left them out;
// everything else (guests, rooms, requirement, pool) is used if given, never asked again.
export const HILLORA_REQUIRED=['checkin','checkout'];
export const HILLORA_REQUIREMENTS=['Resort','Homestay','Pool Villa'];
export const HILLORA_GROUPS=['Mixed Group',"Bachelor's"];
export const HILLORA_POOL=['With Pool','Without Pool'];

export function hilloraMissing(f){
  return HILLORA_REQUIRED.filter(k=>!f?.[k]);
}
export function hilloraAskMissingText(f){
  const L={checkin:'Check-in Date', checkout:'Check-out Date', adults:'Adults (Above 12 years)'};
  const name=String(f?.name||'').trim().split(/\s+/)[0];
  return `Thank you${name?` ${name}`:''}! 🙏 To check availability, please also share:\n\n${hilloraMissing(f).map(k=>`*${L[k]}:*`).join('\n')}`;
}
export function hilloraThanksText(){
  return HILLORA_CONFIRM_TEXT;
}
// A property picked before the greeting went out: the questions follow, naming it. (Once the
// greeting is out, a property tap shows just its photos — the questions are not repeated.)
export function hilloraUnitQuestionsText(unit, c){
  return `${unit?`🏡 *${unit}* — great choice!\n\n`:''}${hilloraIntroText(c).replace(/^[\s\S]*?(Please provide)/, '$1')}`;
}
// The "Chat with Staff" button's WhatsApp link: the staff number, with a first message that names
// the unit and dates so the guest doesn't have to repeat them. '' when no usable number.
export function hilloraStaffLink(phone, {unit='', f={}}={}){
  const digits=String(phone||'').replace(/\D/g, '');
  if(digits.length<8 || digits.length>15) return '';
  const dates=[f.checkin, f.checkout].filter(Boolean).join(' to ');
  const msg=`Hi, I'd like to book${unit?` ${unit}`:''}${dates?` (${dates})`:''}.`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`;
}

const count=v=>{ const m=String(v??'').match(/\d{1,3}/); const n=m?Number(m[0]):NaN; return Number.isFinite(n)&&n>=0&&n<=500?String(n):''; };
// "No" / "nil" / "none" for a count is 0.
const countOrNone=v=>{ const s=String(v??'').trim(); if(/^(?:no|nil|none|zero|nope|-)$/i.test(s)) return '0'; return count(s); };
function cleanRequirement(v){
  const s=String(v??'').toLowerCase();
  const hits=[[/home\s*-?\s*stay/, 'Homestay'], [/resort/, 'Resort'], [/pool\s*-?\s*villa/, 'Pool Villa']].filter(([re])=>re.test(s));
  return hits.length===1?hits[0][1]:''; // neither, or several ("Resort / Homestay / Pool Villa" left as written)
}
function cleanGroup(v){
  const s=String(v??'').toLowerCase();
  const bach=/bachelor|stag|\bboys\b|\bguys\b/.test(s), mixed=/mixed|family|families|couples?|ladies|girls|women/.test(s);
  if(bach===mixed) return ''; // neither, or both ("Mixed Group / Bachelor's" left as written)
  return bach?"Bachelor's":'Mixed Group';
}
function cleanPool(v){
  const s=String(v??'').toLowerCase().trim();
  if(!s) return '';
  const without=/without|\bno\b|\bnon\b|not\s+needed|don'?t|dont|\bnope\b/.test(s);
  const withPool=/\bwith\b(?!out)|\byes\b|\bneed(?:ed)?\b(?<!not\s+needed)/.test(s) || (!without && /pool/.test(s));
  if(without && /\bwith\s+pool\b/.test(s)) return ''; // "With Pool / Without Pool" left as written
  if(without) return 'Without Pool';
  return withPool?'With Pool':'';
}
function cleanName(v){
  const s=String(v??'').replace(/[*_~]/g, '').replace(/\s+/g, ' ').trim();
  if(!s || s.length>60 || /\d{3,}|https?:|@/.test(s)) return '';
  if(!/\p{L}/u.test(s)) return '';
  return s;
}
// Cleans a set of answers (from the parser, the AI or a saved lead): only well-formed values are kept.
export function hilloraCleanDetails(raw={}, today=new Date()){
  const out={};
  const n=cleanName(raw.name); if(n) out.name=n;
  const ci=rv1ParseDate(raw.checkin, today); if(ci) out.checkin=ci;
  let co=rv1ParseDate(raw.checkout, today);
  // "22 Dec" after a 20 Dec check-in is this trip, even across a new year ("2 Jan" after "30 Dec").
  if(co && ci && co<ci){
    const next=`${Number(co.slice(0,4))+1}${co.slice(4)}`;
    co=next>ci?next:'';
  }
  if(co) out.checkout=co;
  for(const k of ['guests','rooms','adults','kids_6_12','kids_below_6']){ const v=countOrNone(raw[k]); if(v!=='') out[k]=v; }
  if(out.guests==='0') delete out.guests;
  const g=cleanGroup(raw.group); if(g) out.group=g;
  const r=cleanRequirement(raw.requirement); if(r) out.requirement=r;
  const p=cleanPool(raw.pool); if(p) out.pool=p;
  return out;
}
export function hilloraHasDetails(f){
  return !!f && HILLORA_FORM_FIELDS.some(k=>f[k]!=null && String(f[k])!=='');
}
// A typed message counts as the guest's details when it gives at least two of them (one stray
// number or word is not the details), or three when it reads as a question. Once the missing
// ones were asked for, one is enough.
export function hilloraIsDetailsReply(text, f, {asked=false}={}){
  const n=HILLORA_FORM_FIELDS.filter(k=>f?.[k]!=null && String(f[k])!=='').length;
  if(asked && n>=1 && !/[?؟]/.test(String(text||''))) return true;
  return /[?؟]/.test(String(text||''))?n>=3:n>=2;
}

// Which field a typed label names ("Adults ( Above 12 years )", "Checkout date", "Age 6 to 12").
function labelField(label){
  const l=String(label||'').toLowerCase().replace(/[–—]/g, '-').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  if(/^(?:guest\s+|your\s+|full\s+)?name$/.test(l)) return 'name';
  if(/below\s*6|under\s*6|<\s*6|less\s+than\s*6|infant|toddler/.test(l)) return 'kids_below_6';
  if(/6\s*(?:-|to)\s*12|child|kid/.test(l)) return 'kids_6_12';
  if(/^(?:(?:total\s+)?(?:number|no\.?|count)\s+of\s+|total\s+|how\s+many\s+)?(?:guests?|members?|people|persons?|pax)$/.test(l)) return 'guests';
  if(/adult|above\s*12|elder/.test(l)) return 'adults';
  if(/group/.test(l)) return 'group';
  if(/check\s*-?\s*out|departure|leaving|till|until|^to$/.test(l)) return 'checkout';
  if(/check\s*-?\s*in|arrival|^from$|^date$/.test(l)) return 'checkin';
  if(/room/.test(l)) return 'rooms';
  if(/pool/.test(l)) return 'pool';
  if(/require|type|stay|property|resort|homestay/.test(l)) return 'requirement';
  return '';
}
// The intro's own example text left in a reply ("Resort type, with pool / without pool homestay?").
function isTemplateValue(v){
  const s=String(v||'').toLowerCase();
  return /with\s+pool\s*\/\s*without\s+pool/.test(s) || /resort\s*\/\s*home\s*-?\s*stay/.test(s) || /mixed\s+group\s*\/\s*bachelor/.test(s);
}
// Every date written in the text, in order (for "20 Dec to 22 Dec").
function datesIn(text, today){
  const s=String(text||'');
  const out=[];
  const re=/\b(?:20\d\d-\d{1,2}-\d{1,2}|\d{1,2}[\/.\-]\d{1,2}(?:[\/.\-]\d{2,4})?|\d{1,2}(?:st|nd|rd|th)?\s*(?:of\s+)?[a-z]{3,9}\.?(?:,?\s*\d{4})?|[a-z]{3,9}\.?\s*\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?)\b/gi;
  for(const m of s.matchAll(re)){
    const d=rv1ParseDate(m[0], today);
    if(d) out.push(d);
  }
  return out;
}
// The order the intro asks in (pool is part of "Requirements").
const BARE_ORDER=['name','checkin','checkout','rooms','requirement','pool','adults','kids_6_12','kids_below_6'];
// Reads the stay details the guest typed: the intro filled in ("Label : value" lines), numbered
// answers in the questions' order, or free text ("20 Dec to 22 Dec, 1 room, homestay, no pool,
// 2 adults"). Only what is actually written is returned — nothing is guessed.
export function hilloraParseDetails(text, today=new Date()){
  const src=String(text||'').replace(/\r/g, '').trim();
  if(!src) return {};
  const raw={};
  const lines=src.split(/\n+/).map(l=>l.replace(/^\s*(?:\d+\s*[.)]\s+|\d️⃣\s*|[•-]\s+)/u, '').replace(/[*_~]/g, '').trim()).filter(Boolean);
  // 1. "Label : value" lines.
  let labelled=0;
  const kept=[];
  for(const line of lines){
    const m=line.match(/^([^:=]{2,40}?)\s*[:=]\s*(.*)$/);
    const k=m?labelField(m[1]):'';
    if(!k){ kept.push(line); continue; }
    labelled++;
    const v=m[2].trim();
    if(!v || isTemplateValue(v)) continue;
    kept.push(v);
    if(raw[k]==null) raw[k]=v;
    // "Requirements : Homestay with pool" holds the pool preference too.
    if(k==='requirement' && raw.pool==null && /pool/i.test(v)) raw.pool=v;
  }
  // 2. Free text anywhere in the message (the intro's own lines and labels left out).
  const all=kept.join(' ').replace(/with\s+pool\s*\/\s*without\s+pool/ig, ' ');
  const grab=(re, k)=>{ if(raw[k]==null){ const m=all.match(re); if(m) raw[k]=m[1]; } };
  grab(/\b(\d{1,3})\s*(?:adults?|adlts?|elders|pax|persons?|people)\b/i, 'adults');
  grab(/\b(\d{1,2})\s*rooms?\b/i, 'rooms');
  grab(/\b(\d{1,3})\s*(?:guests?|members?)\b/i, 'guests');
  if(raw.group==null){ const g=cleanGroup(all); if(g) raw.group=g; }
  grab(/\b(\d{1,2})\s*(?:kids?|child(?:ren)?)\s*(?:\(?\s*(?:aged?\s*)?(?:below|under)\s*6)/i, 'kids_below_6');
  grab(/\b(\d{1,2})\s*(?:kids?|child(?:ren)?)\s*\(?\s*(?:aged?\s*)?6\s*(?:-|–|to)\s*12/i, 'kids_6_12');
  grab(/\b(\d{1,2})\s*(?:infants?|bab(?:y|ies)|toddlers?)\b/i, 'kids_below_6');
  grab(/\b(?:my\s+name\s+is|name\s*[-:]|this\s+is|i\s+am|i'm)\s+([a-z][a-z.'\s]{1,40}?)(?=\s*(?:[,.\n]|$|\bfrom\b|\band\b|\d))/i, 'name');
  if(raw.requirement==null){ const r=cleanRequirement(all); if(r) raw.requirement=r; }
  if(raw.pool==null && /pool/i.test(all)) raw.pool=/(?:without|no|non[-\s]?)\s*(?:a\s+)?pool|pool\s*(?:not\s+needed|no\b)/i.test(all)?'without':'with';
  if(raw.checkin==null || raw.checkout==null){
    const ds=datesIn(all, today);
    if(raw.checkin==null && ds[0]) raw.checkin=ds[0];
    if(raw.checkout==null && ds[1]) raw.checkout=ds[1];
  }
  // 3. Bare answers in the questions' order ("Asha, 20 Dec, 22 Dec, 1, Homestay, With Pool, 2, 1, 0"),
  //    with or without the name first; "Resort with pool" in one answer covers both questions.
  if(!labelled){
    const parts=(lines.length>=3?lines:src.split(/\s*[,;]\s*/)).map(x=>x.trim()).filter(Boolean);
    if(parts.length>=3){
      let order=rv1ParseDate(parts[0], today)?BARE_ORDER.slice(1):BARE_ORDER.slice();
      let k=0;
      for(const p of parts){
        let key=order[k];
        // A requirement / pool left out ("…, 1, 2, 1, 0"): the number is the adults.
        if(key==='requirement' && /^\d{1,3}$/.test(p)){ order=order.filter(x=>x!=='requirement' && x!=='pool'); key=order[k]; }
        else if(key==='pool' && /^\d{1,3}$/.test(p)){ order=order.filter(x=>x!=='pool'); key=order[k]; }
        k++;
        if(!key) break;
        if(/^\d{1,3}$/.test(p) && ['rooms','adults','kids_6_12','kids_below_6'].includes(key)) raw[key]=p;
        if(key==='name' && raw.name==null && !/\d/.test(p) && !cleanRequirement(p) && !/pool/i.test(p)) raw.name=p;
        if(key==='requirement' && /pool/i.test(p)) order=order.filter(x=>x!=='pool');
      }
    }
  }
  return hilloraCleanDetails(raw, today);
}
// Merges this message's details over what the guest gave before (a later answer wins).
export function hilloraMergeDetails(prev={}, next={}){
  const out={...(prev||{})};
  for(const [k, v] of Object.entries(next||{})) if(v!=null && String(v)!=='') out[k]=v;
  return out;
}
// The details saved on the lead (qualification answers) → the details object.
export function hilloraDetailsFromQual(q={}){
  const raw={};
  for(const k of HILLORA_FORM_FIELDS) if(q?.[`hillora_${k}`]) raw[k]=q[`hillora_${k}`];
  return raw;
}

// The details → the lead's qualification answers, and one line per detail for the team.
export function hilloraQual(f, unit=''){
  const q={};
  if(unit) q.hillora_unit=String(unit);
  for(const k of HILLORA_FORM_FIELDS) if(f?.[k]) q[`hillora_${k}`]=String(f[k]);
  if(f?.checkin){ q.travel_date=f.checkin; q.travel_month=f.checkin.slice(0, 7); }
  if(f?.adults) q.adults=f.adults;
  else if(f?.guests) q.adults=f.guests;
  if(f?.rooms) q.rooms=f.rooms;
  return q;
}
export function hilloraSummaryLines(f, unit=''){
  const L=HILLORA_FORM_LABEL;
  const lines=[];
  if(unit) lines.push(`Property: ${unit}`);
  // The asked-for details always (— when not given); the others only when the guest wrote them.
  const ASKED=['checkin','checkout','guests','group','requirement'];
  for(const k of HILLORA_FORM_FIELDS){
    const has=f?.[k]!=null && String(f[k])!=='';
    if(has || ASKED.includes(k)) lines.push(`${L[k]}: ${has?f[k]:'—'}`);
  }
  return lines;
}

// ── Availability, options and booking ──────────────────────────────────────────────────────────
const n0=v=>{ const n=Number(v); return Number.isFinite(n)&&n>0?Math.floor(n):0; };
// Rooms and guests from the details. Children below 6 stay free and don't take a bed, so only
// the adults and the 6–12s count against a room's capacity.
export function hilloraParty(f={}){
  const adults=n0(f.adults), kids=n0(f.kids_6_12), small=n0(f.kids_below_6);
  const rooms=Math.max(1, n0(f.rooms) || 1);
  return {rooms, adults, kids, small};
}
export function hilloraGuestsText(f={}){
  const {adults, kids, small}=hilloraParty(f);
  const bits=[];
  if(adults) bits.push(`${adults} Adult${adults===1?'':'s'}`);
  if(kids) bits.push(`${kids} Child${kids===1?'':'ren'} (6–12)`);
  if(small) bits.push(`${small} Child${small===1?'':'ren'} (below 6)`);
  return bits.join(', ') || 'To be confirmed';
}
// Fits when the rooms asked for hold the adults and the 6–12s.
export function hilloraFits(u, f={}){
  const {rooms, adults, kids}=hilloraParty(f);
  const ca=Number(u?.capacity_adults)||0, cc=Number(u?.capacity_children)||0;
  if(!ca) return true; // no capacity set: the team checks
  return adults<=ca*rooms && adults+kids<=(ca+cc)*rooms;
}
export function hilloraPoolOf(u){
  const t=unitText(u);
  return /\bpool\b/.test(t) && !/\bno\s+pool\b|\bwithout\s+(?:a\s+)?pool\b/.test(t) ? 'With Pool' : 'Without Pool';
}
export function hilloraTypeOf(u){
  const t=String(u?.unit_type||'').trim();
  if(t) return t;
  const all=unitText(u);
  return /home\s*-?\s*stay/.test(all)?'Homestay':/resort/.test(all)?'Resort':'Stay';
}
// The stay's price: the nightly rates (base / weekend / per-date overrides, worked out by the
// caller) × rooms. priced=false when the unit has no rate set — the team quotes it.
export function hilloraQuote(nightly, rooms=1, currency='INR'){
  const list=Array.isArray(nightly)?nightly:[];
  const perRoom=list.reduce((s, n)=>s+(Number(n.rate)||0), 0);
  const priced=list.length>0 && list.every(n=>Number(n.rate)>0);
  const r=Math.max(1, n0(rooms)||1);
  return {nights:list.length, rooms:r, per_room:Math.round(perRoom), per_night:list.length?Math.round(perRoom/list.length):0, total:priced?Math.round(perRoom*r):0, priced, currency:currency||'INR'};
}
// Orders the available stays: the guest's own pick first, then the best fit for the requirement
// and pool, then the lower total. No property is pushed ahead of another otherwise.
export function hilloraOrderOptions(options, f={}, preferName=''){
  return (options||[]).map((o, i)=>({o, i, s:hilloraUnitScore(o.unit, f), p:preferName && String(o.unit?.name)===String(preferName)?1:0}))
    .sort((a, b)=>b.p-a.p || b.s-a.s || (a.o.quote.priced===b.o.quote.priced?0:a.o.quote.priced?-1:1) || a.o.quote.total-b.o.quote.total || a.i-b.i)
    .map(x=>x.o);
}
export const HILLORA_MAX_OPTIONS=5;
export const HILLORA_OPTIONS_HEADER='*Available Stay Options 🌲*';
export const HILLORA_SELECT_PROMPT='Please select your preferred stay option to proceed with the booking enquiry. 😊';
function rangeLines(f){
  const n=f.checkin&&f.checkout?hpNightsBetween(f.checkin, f.checkout):0;
  return [`📅 Check-in: ${f.checkin?hpFmtDate(f.checkin):'—'}`, `📅 Check-out: ${f.checkout?hpFmtDate(f.checkout):'—'}${n>0?` (${n} night${n===1?'':'s'})`:''}`];
}
function money(n, cur){ return hpFmtMoney(n, cur||'INR'); }
// One option's card (sent as the caption of its first photo).
export function hilloraOptionText(i, o, f={}){
  const u=o.unit, q=o.quote;
  const L=[`*Option ${i} – ${u.name}*${o.property?.name?` · ${o.property.name}`:''}`, `🏡 Type: ${hilloraTypeOf(u)}`, ...rangeLines(f),
    `🛏️ Rooms: ${q.rooms}`, `👨‍👩‍👧 Guests: ${hilloraGuestsText(f)}`, `🏊 Pool: ${hilloraPoolOf(u)}`];
  const fac=String(u.amenities||'').trim().replace(/\s*\n\s*/g, ', ');
  if(fac) L.push(`✨ Facilities: ${h3Truncate(fac, 160)}`);
  if(q.priced) L.push(`💰 Total: *${money(q.total, q.currency)}*${q.nights?` (${money(q.per_night, q.currency)}/night${q.rooms>1?` × ${q.rooms} rooms`:''})`:''}`);
  else L.push('💰 Rate: shared by our team on request');
  const terms=String(u.description||'').trim();
  if(terms) L.push(`📝 ${h3Truncate(terms.replace(/\s*\n\s*/g, ' '), 200)}`);
  return L.join('\n');
}
export function hilloraOptionRows(options){
  return (options||[]).map((o, i)=>({title:o.unit.name, value:o.unit.name,
    desc:h3Truncate([`Option ${i+1}`, o.quote.priced?money(o.quote.total, o.quote.currency):'Rate on request', hilloraPoolOf(o.unit)].join(' · '), DESC_MAX)}));
}
export function hilloraNoOptionsText(f={}){
  const range=f.checkin&&f.checkout?`${hpFmtDate(f.checkin)} → ${hpFmtDate(f.checkout)}`:'those dates';
  const guests=hilloraParty(f).adults||hilloraParty(f).kids?` for ${hilloraGuestsText(f)}`:'';
  return `Sorry 🙏 we couldn't find a stay that's free for *${range}*${guests}${hilloraParty(f).rooms>1?` in ${hilloraParty(f).rooms} rooms`:''}.\n\nPlease share other dates (or fewer guests per room) and we'll check again — or ask us anything here. 😊`;
}
// Step 4: the picked option with the final amount, and how to pay.
export function hilloraBookingDetailsText(o, f={}, {deposit=0, payUrl='', payText='', until='', terms=''}={}){
  const u=o.unit, q=o.quote;
  const L=['*Booking Details 🌲*', '', `Stay: *${u.name}*${o.property?.name?` · ${o.property.name}`:''}`,
    `Check-in: ${f.checkin?hpFmtDate(f.checkin):'—'}`, `Check-out: ${f.checkout?hpFmtDate(f.checkout):'—'}${q.nights?` (${q.nights} night${q.nights===1?'':'s'})`:''}`,
    `Rooms: ${q.rooms}`, `Guests: ${hilloraGuestsText(f)}`, `Total Amount: *${money(q.total, q.currency)}*`];
  const adv=Math.round(Number(deposit)||0);
  if(adv>0 && adv<q.total) L.push(`Advance to confirm: *${money(adv, q.currency)}* (balance ${money(q.total-adv, q.currency)} at check-in)`);
  if(terms) L.push('', `📝 ${terms}`);
  L.push('', '*Please proceed with the payment to confirm your booking.*');
  if(payUrl) L.push(`💳 Pay here: ${payUrl}`);
  else if(payText) L.push(`💳 ${payText}`);
  else L.push('💳 Our team will share the payment details here in a moment.');
  L.push('', `Once paid, reply *PAID* or send the payment screenshot.${until?` (This stay is held for you until ${until}.)`:''}`);
  return L.join('\n');
}
export const HILLORA_PAID_TEXT='🙏 Thank you! We\'ve noted your payment. Our team will verify it and confirm your booking shortly — your booking voucher will follow here.';
// Step 6.
export function hilloraConfirmedText(v, business='Hillora Tales Vagamon'){
  const nights=v.checkin&&v.checkout?hpNightsBetween(v.checkin, v.checkout):0;
  const L=['*🎉 Booking Confirmed!*', '', `Thank you for choosing *${business||'Hillora Tales Vagamon'}* 🌲😊`, '', '*Booking Details:*',
    `Guest Name: ${v.guestName||'—'}`, `Stay: ${v.stay}`, `Check-in: ${v.checkin?hpFmtDate(v.checkin):'—'}`,
    `Check-out: ${v.checkout?hpFmtDate(v.checkout):'—'}${nights>0?` (${nights} night${nights===1?'':'s'})`:''}`,
    `Rooms: ${v.rooms||1}`, `Guests: ${hilloraGuestsText(v.f||{})}`, `Booking Amount: ${money(v.total, v.currency)}`];
  if(Number(v.paid)>0 && Number(v.paid)<Number(v.total)) L.push(`Paid: ${money(v.paid, v.currency)} · Balance: ${money(v.total-v.paid, v.currency)}`);
  L.push(`Booking ID: ${v.bookingRef}`, 'Booking Status: *Confirmed ✅*', '', 'Your booking voucher is shared below. 👇');
  return L.join('\n');
}
export function hilloraBookingRef(bookingId){ return `HT-${String(Number(bookingId)||0).padStart(5, '0')}`; }
export function hilloraVoucherName(bookingId){ return `Booking-Voucher-${hilloraBookingRef(bookingId)}.pdf`; }
export const HILLORA_VOUCHER_NOTES_DEFAULT=[
  'Please show this voucher (on your phone or printed) at check-in.',
  'Carry a valid government photo ID (Aadhaar / Passport / Driving Licence) for every adult guest.',
  'Any balance amount is payable at check-in.',
  'For changes or help with directions, message us on WhatsApp.',
];
export function hilloraVoucherNotes(c){
  const own=String(c?.hillora_voucher_notes||'').split('\n').map(x=>x.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);
  return (own.length?own:HILLORA_VOUCHER_NOTES_DEFAULT).slice(0, 8);
}

// What the AI is told about this guest's booking, so it answers from the real options, rates and
// booking — never inventing a price or pushing one property.
export function hilloraAiContextText({ctx={}, f={}, options=null, hold=null}={}){
  const L=['## Hillora booking chat (this guest)'];
  if(hilloraHasDetails(f)) L.push(`Details given: ${hilloraSummaryLines(f).filter(l=>!/: —$/.test(l)).join(' · ')}`);
  const missing=hilloraMissing(f);
  if(HILLORA_WAITING.includes(ctx.form) && missing.length) L.push(`Still needed to check availability: ${missing.map(k=>HILLORA_FORM_LABEL[k]).join(', ')}. The greeting already asked for these — do not ask for them again or list the stay questions.`);
  if(Array.isArray(options)){
    if(options.length){
      L.push('Available stay options for these dates (from the live calendar — quote ONLY these prices):');
      options.forEach((o, i)=>L.push(`  Option ${i+1}: ${o.unit.name} — ${hilloraTypeOf(o.unit)}, ${hilloraPoolOf(o.unit)}, ${o.quote.priced?`total ${money(o.quote.total, o.quote.currency)} for ${o.quote.nights} night(s) × ${o.quote.rooms} room(s)`:'rate on request (the team quotes it)'}`));
      L.push('To book, the guest taps / types the option name; payment and the voucher follow automatically.');
    }else L.push('No stay is free for these dates and guests. Suggest other dates; never promise availability.');
  }
  if(hold) L.push(`Booking in progress: ${hold.unit_name||'stay'} ${hold.check_in} → ${hold.check_out}, total ${money(hold.total_amount, hold.currency)}, status ${hold.status==='payment_claimed'?'payment received — the team is verifying it':hold.status==='converted'?'CONFIRMED (voucher sent)':'awaiting payment'}.`);
  L.push('Rules: present every property on equal terms (no "own resort" push); never invent a price, discount or availability; payment confirmation only comes from the team / payment gateway.');
  return L.join('\n');
}

// ── Booking voucher PDF ─────────────────────────────────────────────────────────────────────────
// One A4 page: letterhead (logo, business, contact), BOOKING VOUCHER with the booking ID, a
// Confirmed badge, guest, stay and payment details, check-in instructions and support details.
// v = {bookingId, guestName, phone, stay, property, checkin, checkout, rooms, f, total, paid,
//      currency, paymentRef, issuedAt}; brand = {business, address, phone, email, website,
//      accent, logo (taPrepareImage result), notes:[…]}.
export function hilloraBuildVoucherPdf(v, brand={}){
  const {safe, esc, wrap, textWidth, hexRgb}=taPdf;
  const W=595, H=842, MX=44, CW=W-MX*2;
  const accent=brand.accent||'#1F6F4A';
  const AC=hexRgb(accent, [0.12, 0.44, 0.29]).map(x=>x.toFixed(3)).join(' ');
  const TINT=hexRgb(accent, [0.12, 0.44, 0.29]).map(x=>(0.93+x*0.07).toFixed(3)).join(' ');
  const INK='0.13 0.15 0.19', MUTED='0.42 0.45 0.5', BODY='0.25 0.28 0.32', RULE='0.84 0.87 0.89', GREEN='0.09 0.52 0.29';
  const ops=[]; const o=x=>ops.push(x);
  const fit=(t, size, bold, w)=>{ t=safe(t); if(textWidth(t, size, bold)<=w) return t; while(t && textWidth(t+'...', size, bold)>w) t=t.slice(0, -1); return t+'...'; };
  const txt=(x, y, t, size, bold, rgb=INK)=>o(`BT ${rgb} rg /${bold?'F2':'F1'} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${esc(safe(t))}) Tj ET`);
  const right=(xr, y, t, size, bold, rgb)=>txt(xr-textWidth(safe(t), size, bold), y, t, size, bold, rgb);
  const rect=(x, y, w, h, rgb)=>o(`${rgb} rg ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  const hline=(x1, x2, y, rgb=RULE, w=0.6)=>o(`${rgb} RG ${w} w ${x1.toFixed(1)} ${y.toFixed(1)} m ${x2.toFixed(1)} ${y.toFixed(1)} l S`);
  const cur=v.currency||'INR';
  const rs=n=>safe(hpFmtMoney(n, cur)).replace(/^\?/, cur==='INR'?'Rs. ':'');
  const biz=safe(brand.business||'Hillora Tales Vagamon').trim();
  const ref=hilloraBookingRef(v.bookingId);
  const issued=v.issuedAt?new Date(v.issuedAt):new Date();
  const dateText=iso=>iso?safe(hpFmtDate(iso)).replace(/,/, ',')+` ${iso.slice(0, 4)}`:'-';
  const nights=v.checkin&&v.checkout?hpNightsBetween(v.checkin, v.checkout):0;
  const logo=brand.logo||null;

  // Letterhead
  rect(0, H-8, W, 8, AC);
  let top=H-34, tx=MX;
  if(logo){ const bh=56, bw=Math.min(120, Math.max(56, bh*logo.w/logo.h)); const s=Math.min(bw/logo.w, bh/logo.h);
    o(`q ${(logo.w*s).toFixed(2)} 0 0 ${(logo.h*s).toFixed(2)} ${MX.toFixed(1)} ${(top-bh+(bh-logo.h*s)/2).toFixed(2)} cm /Im1 Do Q`); tx=MX+bw+14; }
  let ly=top-16;
  wrap(biz, 16, true, W-MX-210-tx, 2).forEach(l=>{ txt(tx, ly, l, 16, true); ly-=19; });
  String(brand.address||'').split('\n').map(x=>x.trim()).filter(Boolean).slice(0, 3).forEach(a=>{ txt(tx, ly, fit(a, 8.8, false, W-MX-210-tx), 8.8, false, MUTED); ly-=11.5; });
  const contact=[brand.phone, brand.email, String(brand.website||'').replace(/^https?:\/\//i, '')].map(x=>safe(x||'').trim()).filter(Boolean);
  if(contact.length){ txt(tx, ly, fit(contact.join('  |  '), 8.8, false, W-MX-210-tx), 8.8, false, MUTED); ly-=11.5; }
  right(W-MX, top-18, 'BOOKING VOUCHER', 19, true, AC);
  right(W-MX, top-36, `Booking ID: ${ref}`, 10, true);
  right(W-MX, top-50, `Issued: ${dateText(issued.toISOString().slice(0, 10))}`, 9, false, MUTED);
  let y=Math.min(ly, top-62, logo?top-60:top)-8;
  hline(MX, W-MX, y, AC, 1.2);
  y-=26;

  // Confirmed badge + headline
  const badge='CONFIRMED';
  const bw=textWidth(badge, 10, true)+28;
  rect(MX, y-6, bw, 22, GREEN);
  txt(MX+14, y+1.5, badge, 10, true, '1 1 1');
  txt(MX+bw+12, y+1.5, fit(`Your stay at ${v.stay||'Hillora Tales'} is confirmed.`, 11, true, CW-bw-12), 11, true);
  y-=34;

  // Boxes: guest | stay
  const box=(x, w, title, rows, h)=>{
    rect(x, y-h, w, h, TINT); rect(x, y-h, 3, h, AC);
    txt(x+14, y-18, title, 8.5, true, AC);
    let ty=y-36;
    rows.forEach(([k, val])=>{ txt(x+14, ty, k, 8.6, false, MUTED); txt(x+110, ty, fit(val, 9.6, true, w-124), 9.6, true); ty-=16; });
  };
  const gap=14, half=(CW-gap)/2;
  const guestRows=[['Guest name', v.guestName||'-'], ['Contact', v.phone||'-'], ['Adults', String(hilloraParty(v.f).adults||'-')],
    ['Age 6-12', String(hilloraParty(v.f).kids)], ['Below 6', String(hilloraParty(v.f).small)]];
  const stayRows=[['Stay', v.stay||'-'], ...(v.property?[['Property', v.property]]:[]), ['Check-in', dateText(v.checkin)], ['Check-out', dateText(v.checkout)],
    ['Nights', String(nights||'-')], ['Rooms', String(v.rooms||1)]];
  const bh=36+Math.max(guestRows.length, stayRows.length)*16+6;
  box(MX, half, 'GUEST DETAILS', guestRows, bh);
  box(MX+half+gap, half, 'STAY DETAILS', stayRows, bh);
  y-=bh+22;

  // Payment table
  txt(MX, y, 'PAYMENT DETAILS', 10.5, true, AC); hline(MX, W-MX, y-7); y-=26;
  const paid=Math.max(0, Number(v.paid)||0), total=Math.max(0, Number(v.total)||0), bal=Math.max(0, total-paid);
  const payRows=[['Total amount', rs(total)], ['Amount paid', rs(paid)], ['Balance (payable at check-in)', rs(bal)],
    ['Payment reference', v.paymentRef?String(v.paymentRef).replace(/^razorpay:/, 'Razorpay '):'-'], ['Booking status', 'Confirmed']];
  payRows.forEach(([k, val], i)=>{
    if(i%2===0) rect(MX, y-6, CW, 20, '0.97 0.975 0.98');
    txt(MX+10, y, k, 9.6, false, BODY);
    right(W-MX-10, y, fit(val, 9.8, true, 260), 9.8, true, k==='Booking status'?GREEN:INK);
    y-=20;
  });
  y-=16;

  // Instructions
  const notes=(brand.notes&&brand.notes.length?brand.notes:HILLORA_VOUCHER_NOTES_DEFAULT);
  txt(MX, y, 'IMPORTANT STAY / CHECK-IN INSTRUCTIONS', 10.5, true, AC); hline(MX, W-MX, y-7); y-=24;
  for(const n of notes){
    const ls=wrap(n, 9.6, false, CW-20, 3);
    if(y-ls.length*13<110) break;
    rect(MX+3, y+1.5, 4.5, 4.5, AC);
    ls.forEach(l=>{ txt(MX+16, y, l, 9.6, false, BODY); y-=13; });
    y-=4;
  }

  // Support
  const sy=92;
  rect(MX, sy-8, CW, 40, TINT);
  txt(MX+14, sy+16, 'NEED HELP?', 8.5, true, AC);
  txt(MX+14, sy+2, fit(`Contact ${biz}${contact.length?': '+contact.join('  |  '):' on WhatsApp'}`, 9.4, false, CW-28), 9.4, false, BODY);
  rect(0, 0, W, 5, AC);
  hline(MX, W-MX, 52, RULE, 0.6);
  txt(MX, 38, fit(`${biz}  |  Booking ${ref}`, 8, true, CW-120), 8, true, MUTED);
  right(W-MX, 38, 'Thank you for choosing us!', 8, false, MUTED);

  // Assemble
  const enc=new TextEncoder();
  const parts=[]; let pos=0; const offs=[];
  const put=x=>{ const b=typeof x==='string'?enc.encode(x):x; parts.push(b); pos+=b.length; };
  const objs=[];
  const reserve=()=>{ objs.push(null); return objs.length; };
  const cat=reserve(), pagesObj=reserve(), f1=reserve(), f2=reserve(), page=reserve(), content=reserve();
  const im=logo?reserve():0, sm=logo&&logo.smask?reserve():0;
  objs[cat-1]=`<</Type /Catalog /Pages ${pagesObj} 0 R>>`;
  objs[pagesObj-1]=`<</Type /Pages /Kids [${page} 0 R] /Count 1>>`;
  objs[f1-1]='<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding>>';
  objs[f2-1]='<</Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding>>';
  const res=`<</Font <</F1 ${f1} 0 R /F2 ${f2} 0 R>>${im?` /XObject <</Im1 ${im} 0 R>>`:''}>>`;
  objs[page-1]=`<</Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${content} 0 R /Resources ${res}>>`;
  const body=enc.encode(ops.join('\n'));
  objs[content-1]={dict:`<</Length ${body.length}>>`, data:body};
  if(im){
    objs[im-1]={dict:`<</Type /XObject /Subtype /Image /Width ${logo.w} /Height ${logo.h} /ColorSpace /${logo.cs} /BitsPerComponent 8 /Filter /${logo.filter}${logo.decode?' /Decode [1 0 1 0 1 0 1 0]':''}${sm?` /SMask ${sm} 0 R`:''} /Length ${logo.data.length}>>`, data:logo.data};
    if(sm) objs[sm-1]={dict:`<</Type /XObject /Subtype /Image /Width ${logo.w} /Height ${logo.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${logo.smask.length}>>`, data:logo.smask};
  }
  put('%PDF-1.4\n');
  objs.forEach((ob, i)=>{
    offs[i+1]=pos;
    if(typeof ob==='string') put(`${i+1} 0 obj\n${ob}\nendobj\n`);
    else{ put(`${i+1} 0 obj\n${ob.dict}\nstream\n`); put(ob.data); put('\nendstream\nendobj\n'); }
  });
  const xref=pos;
  put(`xref\n0 ${objs.length+1}\n0000000000 65535 f \n`);
  for(let i=1; i<=objs.length; i++) put(String(offs[i]).padStart(10, '0')+' 00000 n \n');
  put(`trailer\n<</Size ${objs.length+1} /Root ${cat} 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
  const out=new Uint8Array(pos); let at=0;
  for(const b of parts){ out.set(b, at); at+=b.length; }
  return out;
}

// Whether the handover on this lead is old enough to lift (HANDOVER_MS after HandoverAt).
export function hilloraHandoverExpired(lead, nowMs=Date.now()){
  if(!lead || lead.Handover!=='Yes') return false;
  const at=Date.parse(lead.HandoverAt||'');
  if(!Number.isFinite(at)) return false;
  return Number(nowMs)-at>=HILLORA_HANDOVER_MS;
}
// Only the bot's handover lifts by itself — a teammate who took the chat over by hand in Chats
// (HandoverBy set) keeps it until they hand it back.
export function hilloraHandoverLiftable(lead, nowMs=Date.now()){
  return hilloraHandoverExpired(lead, nowMs) && !String(lead?.HandoverBy||'').trim();
}
// The lead fields written when the handover lifts. The lead goes back to "new" only from the
// handover stage — one the team has since moved on (booked, won, lost…) keeps its stage.
export function hilloraReleasePatch(lead){
  const patch={Handover:'No', HandoverBy:'', HandoverAt:null, SlaAlerted:'No'};
  const stage=String(lead?.Stage||'');
  if(!stage || stage==='human_handover' || stage==='new') patch.Stage='new';
  return patch;
}
