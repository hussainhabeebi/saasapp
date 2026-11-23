// Hospitality style "Hillora" — a short guided WhatsApp chat over the Hospitality module's units.
// Picked in Settings → Modules → Hospitality → Sub-style "Hillora".
//
//   1. Intro: "Greetings From *Hillora Tales Vagamon* 🌲" with the stay questions (name, check-in,
//      check-out, rooms, requirement — Resort / Homestay with or without pool — adults above 12,
//      age 6–12, below 6). The text can be changed in Settings (hillora_intro).
//   2. The guest's reply is read as the details (labelled lines, numbered or free text). Missing
//      dates / adults are asked for once, then the flow moves on with what was given.
//   3. Then the properties (active Hospitality units) as buttons, a list past 3 — the ones that
//      match the requirement / pool preference first.
//   4. Property tap → its photos and details, then the auto handover: the chat goes to the team,
//      the guest gets a "Chat with Staff" button (a WhatsApp link to the staff number) and the bot
//      stays silent for that guest. A property picked before the details → the questions follow,
//      and the handover comes once they are in.
//   5. AI in between: a question at any step is answered by the AI, then the flow picks up where
//      it was (a short reminder of the details, or the property buttons again).
//   6. Two days after the handover it lifts by itself: the bot answers again and the lead is
//      marked as a new lead (worker.js: hilloraReleaseLead, on the 15-minute cron and on the
//      guest's next message).
//
// Pure decisions only (no I/O) so they can be unit-tested; worker.js sends the messages.

import {h3Norm, h3Truncate, h3ExactName, h3MentionsName, h3WordsMatch, h3PageRows} from './hospitality-h3.js';
import {rv1ParseDate} from './hospitality-resorts-v1.js';

export const HILLORA_STYLE='hillora';
export const HILLORA_NAV={
  otherUnits:'↩ Other properties',
};
// The handover lifts by itself this long after it started.
export const HILLORA_HANDOVER_MS=2*24*60*60*1000;
export const HILLORA_CHAT_BUTTON='Chat with Staff';
const DESC_MAX=72;

// The first message: greeting + the stay questions, exactly as Hillora sends it by hand.
export const HILLORA_INTRO_DEFAULT=`Greetings From *Hillora Tales  Vagamon* 🌲
 😊

Please provide us the following details for checking availability and rates 👇🏼

Name :

Check in date :

Checkout date :


How many rooms :

Requirements : Resort type, with pool / without pool homestay?

Adults ( Above 12 years ) :

Age 6 to 12 :

Below 6 years :`;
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
//   'sent'     the intro (stay questions) is out, waiting for the details
//   'asked'    the details came in short; the missing ones were asked for once
//   'details'  the details are in, the property buttons are out
//   'done'     a property was picked with the details in → handed over
export const HILLORA_WAITING=['sent','asked'];

// Decides this turn's step. Returns null when the message isn't part of the guided flow (the
// normal AI reply then runs), else:
//   {type:'intro', aiFirst?}               the greeting + stay questions
//   {type:'details'}                       the message holds the stay details (worker reads them)
//   {type:'nudge', aiFirst:true}           a question while the details are awaited: the AI
//                                          answers, then a short reminder of the details
//   {type:'units', page, aiFirst?}         the property buttons
//   {type:'unit', unitId}                  a property picked → its photos + details, then the
//                                          handover (or the questions, when no details yet)
// ctx = the lead's saved {unit, form}; gotDetails = the message reads as the stay details.
export function hilloraDecide({text, isNewLead=false, ctx={}, units=[], gotDetails=false}){
  const t=String(text||'').trim();
  if(!t) return null;
  const list=hilloraUnits(units);
  if(!list.length) return null;
  const waiting=HILLORA_WAITING.includes(ctx.form);
  const listed=ctx.form==='details';

  const more=hilloraMoreTap(t);
  if(more) return {type:'units', page:more.page};
  if(navIsOtherUnits(t)) return {type:'units', page:1};

  // A tap (or the whole message) naming a property exactly.
  const tap=list.find(u=>h3ExactName(t, u.name));
  if(tap) return {type:'unit', unitId:tap.id};

  if(gotDetails) return {type:'details'};

  // AI in between: a question is answered by the AI, then the flow picks up where it was.
  if(QUESTION_RE.test(t) && t.split(/\s+/).length>2){
    if(waiting) return {type:'nudge', aiFirst:true};
    if(listed) return {type:'units', page:1, aiFirst:true};
    if(isNewLead || !ctx.form) return {type:'intro', aiFirst:true};
    return null;
  }
  const named=longestBy(list, u=>h3MentionsName(t, u.name)) || uniqueBy(list, u=>h3WordsMatch(t, u.name));
  if(named) return {type:'unit', unitId:named.id};

  if(GREETING_RE.test(t)) return listed?{type:'units', page:1}:{type:'intro'};
  if(isNewLead) return {type:'intro'};
  if(ENQUIRY_RE.test(t) && t.split(/\s+/).length<=4){
    if(listed) return {type:'units', page:1};
    if(!ctx.form) return {type:'intro'};
  }
  return null;
}

// ── Stay details ────────────────────────────────────────────────────────────────────────────────
export const HILLORA_FORM_FIELDS=['name','checkin','checkout','rooms','requirement','pool','adults','kids_6_12','kids_below_6'];
export const HILLORA_FORM_LABEL={
  name:'Name', checkin:'Check-in Date', checkout:'Check-out Date', rooms:'How many rooms', requirement:'Requirement',
  pool:'Pool Preference', adults:'Adults (Above 12 years)', kids_6_12:'Age 6–12 years', kids_below_6:'Below 6 years',
};
// Asked for once when the reply left them out.
export const HILLORA_REQUIRED=['checkin','checkout','adults'];
export const HILLORA_REQUIREMENTS=['Resort','Homestay'];
export const HILLORA_POOL=['With Pool','Without Pool'];

// Sent after the AI answers a question while the details are awaited.
export const HILLORA_NUDGE_TEXT='😊 To check availability and rates, please share your name, check-in & check-out dates, rooms, requirement (Resort / Homestay, with or without pool) and the number of guests.';
export function hilloraMissing(f){
  return HILLORA_REQUIRED.filter(k=>!f?.[k]);
}
export function hilloraAskMissingText(f){
  const L={checkin:'Check in date', checkout:'Checkout date', adults:'Adults ( Above 12 years )'};
  const name=String(f?.name||'').trim().split(/\s+/)[0];
  return `Thank you${name?` ${name}`:''}! 🙏 Please also share:\n\n${hilloraMissing(f).map(k=>`${L[k]} :`).join('\n\n')}`;
}
export function hilloraThanksText(unit){
  return `Thank you! 🙏 We've received your details${unit?` for *${unit}*`:''}.\n\nOur team will confirm availability and share the best rates shortly. Tap below to chat with our staff 👇`;
}
// A property picked before the details: the questions follow, naming it.
export function hilloraUnitQuestionsText(unit, c){
  return `${unit?`🏡 *${unit}* — great choice!\n\n`:''}${hilloraIntroText(c).replace(/^[\s\S]*?(Please provide us)/, '$1')}`;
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
  const home=/home\s*-?\s*stay/.test(s), resort=/resort/.test(s);
  if(home===resort) return ''; // neither, or both ("Resort / Homestay" left as written)
  return home?'Homestay':'Resort';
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
  for(const k of ['rooms','adults','kids_6_12','kids_below_6']){ const v=countOrNone(raw[k]); if(v!=='') out[k]=v; }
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
  if(/adult|above\s*12|elder|pax|guests?/.test(l)) return 'adults';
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
  return /with\s+pool\s*\/\s*without\s+pool/.test(s) || /resort\s*\/\s*home\s*-?\s*stay/.test(s);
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
const BARE_ORDER=['name','checkin','checkout','rooms','requirement','adults','kids_6_12','kids_below_6'];
// Reads the stay details the guest typed: the intro filled in ("Label : value" lines), numbered
// answers in the questions' order, or free text ("20 Dec to 22 Dec, 1 room, homestay, no pool,
// 2 adults"). Only what is actually written is returned — nothing is guessed.
export function hilloraParseDetails(text, today=new Date()){
  const src=String(text||'').replace(/\r/g, '').trim();
  if(!src) return {};
  const raw={};
  const lines=src.split(/\n+/).map(l=>l.replace(/^\s*(?:\d+\s*[.)]\s+|\d️⃣\s*|[•*-]\s+)/u, '').trim()).filter(Boolean);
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
  // 3. Bare answers in the questions' order ("Asha, 20 Dec, 22 Dec, 1, Resort with pool, 2, 1, 0"),
  //    with or without the name first.
  if(!labelled){
    const parts=(lines.length>=3?lines:src.split(/\s*[,;]\s*/)).map(x=>x.trim()).filter(Boolean);
    if(parts.length>=3){
      const order=rv1ParseDate(parts[0], today)?BARE_ORDER.slice(1):BARE_ORDER;
      parts.slice(0, order.length).forEach((p, i)=>{
        const k=order[i];
        if(/^\d{1,3}$/.test(p) && ['rooms','adults','kids_6_12','kids_below_6'].includes(k)) raw[k]=p;
        if(k==='name' && raw.name==null && !/\d/.test(p) && !cleanRequirement(p) && !/pool/i.test(p)) raw.name=p;
      });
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
  if(f?.rooms) q.rooms=f.rooms;
  return q;
}
export function hilloraSummaryLines(f, unit=''){
  const L=HILLORA_FORM_LABEL;
  const lines=[];
  if(unit) lines.push(`Property: ${unit}`);
  for(const k of HILLORA_FORM_FIELDS) lines.push(`${L[k]}: ${f?.[k]!=null && String(f[k])!=='' ? f[k] : '—'}`);
  return lines;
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
  const patch={Handover:'No', HandoverBy:'', HandoverAt:'', SlaAlerted:'No'};
  const stage=String(lead?.Stage||'');
  if(!stage || stage==='human_handover' || stage==='new') patch.Stage='new';
  return patch;
}
