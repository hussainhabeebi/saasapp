// ── Hospitality bot context: today's date, the guest's details so far, conversation rules ──────────
// One prompt block for EVERY hospitality client's AI reply, whatever the sub-style (Hotel, Resort,
// Houseboat, H3, Hillora, Resorts V1). worker.js appends it in engineBuildFaqSystemPrompt.
//
// Why it exists (hospitality audit, Dec 2026, reproduced on a resort client):
//   - Wrong year / weekday: the prompt only said "Today is <UTC date>" — no weekday, no rule for a
//     date typed without a year, and only for resort/H3 styles. A guest asking for "6 Feb" in
//     December got the wrong year, and the model guessed weekdays (Sat 6 Feb 2027 is a weekend
//     night — that decides the rate). Now the weekday of today and of every night of the guest's
//     stay is computed here, in the client's local time (IST by default), never left to the model.
//   - Re-asking rooms / children / dates / guests: the old date rule told the model never to carry a
//     date forward from history and to ask for it "afresh", and nothing listed what the guest had
//     already said. Now the details are read from this conversation (recent messages only) and
//     listed, with a rule to never ask for them again.
//   - "No" read as declining the package: a bare "no" answered "any children?" / "any add-ons?",
//     but the model treated it as "not interested". Now short replies are tied to the last question.
//   - "Share the cost" with no price: the rule now says to quote from the verified rates, using the
//     weekday/weekend split computed below — except in styles where the team gives the price
//     (H3, Resorts V1: noPrices).
//
// Pure (no I/O) so it can be unit-tested.
import {hpParseDateRange, hpParseGuests, hpAddDays, hpLocalToday, hpNightsBetween} from './hospitality-pro.js';

export const HOSP_CTX_DEFAULT_TZ_MIN=330; // IST
// Details older than this are a previous enquiry, not this one.
export const HOSP_CTX_MAX_AGE_MS=21*86400000;

const DOW=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

export function hospCtxFmtDay(iso){
  const d=new Date(iso+'T00:00:00Z');
  return `${DOW[d.getUTCDay()]}, ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function hospCtxIsWeekend(iso){
  const dow=new Date(iso+'T00:00:00Z').getUTCDay();
  return dow===0 || dow===6;
}

// "2 rooms", "one room", "3 villas" → 2 / 1 / 3. null when not said.
const WORD_NUM={one:1, a:1, an:1, single:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10};
export function hospCtxParseRooms(text){
  const s=String(text||'').toLowerCase();
  const m=s.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a|an|single)\s*(?:double\s+|deluxe\s+|family\s+|ac\s+)?(?:rooms?|villas?|cottages?|suites?|cabins?|tents?|units?)\b/);
  if(!m) return null;
  const n=/^\d+$/.test(m[1])?Number(m[1]):WORD_NUM[m[1]];
  return n>=1 && n<=50 ? n : null;
}
// "no kids", "without children", "only adults", "kids: 0" → 0. null when not said.
export function hospCtxSaysNoChildren(text){
  const s=String(text||'').toLowerCase();
  return /\b(?:no|zero|0|without|nil)\s*(?:kids?|child(?:ren)?|babies|baby|infants?)\b|\b(?:only|just)\s+(?:adults|us\s+adults|couple)\b|\b(?:kids?|children)\s*[:\-=]\s*(?:0|no|nil|none)\b/.test(s);
}

// Reads the stay details the guest gave in THIS conversation (newest wins, older than
// HOSP_CTX_MAX_AGE_MS ignored). history: [{role, content, ts}] oldest → newest.
export function hospCtxExtractDetails(history, today, nowMs){
  const out={check_in:null, check_out:null, nights:null, adults:null, children:null, rooms:null};
  const msgs=(history||[]).filter(m=>m && m.role==='user' && typeof m.content==='string' && m.content.trim());
  for(let i=msgs.length-1; i>=0; i--){
    const m=msgs[i];
    const at=m.ts?Date.parse(m.ts):NaN;
    if(Number.isFinite(at) && Number.isFinite(nowMs) && nowMs-at>HOSP_CTX_MAX_AGE_MS) break;
    const text=m.content.slice(0, 1000);
    if(!out.check_in){
      const d=hpParseDateRange(text, today);
      if(d && d.check_in){ out.check_in=d.check_in; out.check_out=d.check_out||null; out.nights=d.nights||null; }
      else if(d && d.nights && out.nights===null) out.nights=d.nights;
    }
    if(out.adults===null){
      const g=hpParseGuests(text);
      if(g){ out.adults=g.adults; if(out.children===null && /\d\s*(?:kids?|child|children|infants?|bab)/i.test(text)) out.children=g.children; }
    }
    if(out.children===null){
      if(hospCtxSaysNoChildren(text)) out.children=0;
      else{ const k=text.toLowerCase().match(/(\d{1,2})\s*(?:kids?|children|child|infants?|bab(?:y|ies))\b/); if(k) out.children=Number(k[1]); }
    }
    if(out.rooms===null) out.rooms=hospCtxParseRooms(text);
  }
  if(out.check_in && !out.check_out && out.nights) out.check_out=hpAddDays(out.check_in, out.nights);
  if(out.check_in && out.check_out) out.nights=hpNightsBetween(out.check_in, out.check_out);
  return out;
}

// Lead fields and saved qualification answers the flows already store (H3 / Hillora / Resorts V1).
const LEAD_FIELDS=[['HospSelectedLocation', 'Location chosen'], ['HospSelectedProperty', 'Property chosen'], ['HospSelectedUnit', 'Room chosen']];
function leadFacts(lead, qualAnswers){
  const out=[];
  for(const [k, label] of LEAD_FIELDS){ const v=String(lead?.[k]||'').trim(); if(v) out.push(`${label}: ${v.slice(0, 80)}`); }
  let n=0;
  for(const [k, v] of Object.entries(qualAnswers||{})){
    const val=typeof v==='string'||typeof v==='number'?String(v).trim():'';
    if(!val || n>=12) continue;
    out.push(`${String(k).replace(/_/g, ' ').slice(0, 60)}: ${val.slice(0, 120)}`); n++;
  }
  return out;
}

// The prompt block. opts: {nowMs, tzOffsetMin, history, lead, qualAnswers, noPrices}
export function hospBotPromptBlock(opts={}){
  const nowMs=Number.isFinite(opts.nowMs)?opts.nowMs:Date.now();
  const tz=Number.isFinite(Number(opts.tzOffsetMin)) && opts.tzOffsetMin!==null && opts.tzOffsetMin!=='' ? Number(opts.tzOffsetMin) : HOSP_CTX_DEFAULT_TZ_MIN;
  const today=hpLocalToday(nowMs, tz);
  const year=Number(today.slice(0, 4));
  const d=hospCtxExtractDetails(opts.history, today, nowMs);
  const lines=['\n\n## TODAY AND CALENDAR (computed by the system — always trust these over your own date maths)'];
  lines.push(`Today is ${hospCtxFmtDay(today)}.`);
  lines.push(`YEAR RULE: a date the guest writes without a year means the next time that date comes round — it is never in the past. Dates from today to 31 Dec are ${year}; dates in a month already gone this year are ${year+1}.`);
  lines.push('WEEKEND RULE: Saturday and Sunday nights are weekend nights; Monday–Friday nights are weekday nights. Never work out a weekday yourself — use the days listed here.');
  if(d.check_in){
    const end=d.check_out||hpAddDays(d.check_in, 1);
    const nights=[];
    for(let x=d.check_in, i=0; x<end && i<30; x=hpAddDays(x, 1), i++) nights.push(`  - Night of ${hospCtxFmtDay(x)} — ${hospCtxIsWeekend(x)?'WEEKEND night':'weekday night'}`);
    lines.push(`Guest's stay: check-in ${hospCtxFmtDay(d.check_in)}${d.check_out?`, check-out ${hospCtxFmtDay(d.check_out)} (${d.nights} night${d.nights===1?'':'s'})`:' (check-out not given yet)'}.`);
    lines.push(...nights);
  }

  const known=[];
  if(d.check_in) known.push(`Check-in: ${hospCtxFmtDay(d.check_in)}`);
  if(d.check_out) known.push(`Check-out: ${hospCtxFmtDay(d.check_out)}`);
  else if(d.nights) known.push(`Nights: ${d.nights}`);
  if(d.adults!==null) known.push(`Adults: ${d.adults}`);
  if(d.children!==null) known.push(`Children: ${d.children}`);
  if(d.rooms!==null) known.push(`Rooms: ${d.rooms}`);
  known.push(...leadFacts(opts.lead, opts.qualAnswers));
  lines.push('\n## DETAILS THIS GUEST HAS ALREADY GIVEN');
  lines.push(known.length?known.map(k=>`- ${k}`).join('\n'):'- (none yet)');

  lines.push('\n## HOSPITALITY CONVERSATION RULES');
  lines.push('- MEMORY: Never ask again for anything listed under DETAILS THIS GUEST HAS ALREADY GIVEN or already answered in the conversation (dates, number of adults, children, rooms, property, room type). Use those answers. Ask only for what is still missing, one short question at a time, and only when you need it to answer.');
  lines.push('- SHORT REPLIES: A short reply such as "no", "nope", "yes", "ok", "2" or "none" answers the MOST RECENT question you asked. "No" to "any children?" means 0 children; "no" to "any add-ons / special requests?" means none — the guest is still booking. Never treat "no" as the guest declining the stay or the package, and never close the conversation because of it. Only treat the guest as not interested when they say so plainly (e.g. "not interested", "cancel my enquiry", "booked elsewhere").');
  if(opts.noPrices){
    lines.push('- COST QUESTIONS: When the guest asks the cost ("share the cost", "rate?", "tariff", "how much"), do not give a figure — say warmly that our booking team shares the exact price for their dates personally, and confirm the details you already have so they do not need to repeat them.');
  }else{
    lines.push('- COST QUESTIONS: When the guest asks the cost ("share the cost", "rate?", "tariff", "how much", "price details"), answer with the actual price from the verified rates / packages above — never say only that the team will share it when a rate is listed. For their dates, use the weekday rate for weekday nights and the weekend rate for weekend nights exactly as listed above (if no separate weekend rate is listed, the normal rate applies), and say which rate applies to which night. If their dates are not known yet, give the weekday and weekend rates and ask for the dates. If no price is listed at all, say the team will confirm it — never invent one.');
  }
  lines.push('- TONE: Write like a warm, helpful front-desk person on WhatsApp — short natural sentences, no robotic templates, no repeated greetings mid-conversation, no repeating your previous message. Answer the question first, then ask at most one question.');
  return lines.join('\n');
}
