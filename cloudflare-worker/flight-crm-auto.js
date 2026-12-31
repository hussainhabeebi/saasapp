// ✈️ Flight Lead CRM (frontend/flight-crm.html) — what the Worker reads from the chat for it. Pure
// functions; worker.js calls them only for a client whose custom_dashboard is 'flight-crm':
//   fcFareFromText   the lowest fare written in a message we sent → LEADS.FcFares, which the CRM shows
//                    as the Quoted Amount until someone types one;
//   fcCategory       what the customer asks for (Air Ticket, Visa…) → LEADS.EnquiryType;
//   fcExcluded       a number the owner listed in CRM Settings as personal / staff: never a lead, and
//                    the bot doesn't answer it.
import {tripChatService} from './trip-requests.js';

export const FC_LEAD_FIELDS=['FcFares','EnquiryType'];
export const FC_FARES_MAX=30;

export const fcOn=c=>String(c?.custom_dashboard||'').trim()==='flight-crm';
export function fcConfig(c){ try{ const x=JSON.parse(c?.flight_crm_config||'{}'); return x&&typeof x==='object'?x:{}; }catch(e){ return {}; } }

const tail=p=>String(p||'').replace(/\D/g,'').slice(-10);
export function fcExcluded(c, phone){
  const t=tail(phone); if(t.length<8 || !fcOn(c)) return false;
  const list=fcConfig(c).excluded;
  return Array.isArray(list) && list.some(x=>tail(x?.phone)===t);
}

// Which currency a written marker means.
const MARKS={INR:'₹|rs\\.?|inr|rupees?', AED:'aed|dhs?|dirhams?', SAR:'sar|sr|riyals?', QAR:'qar|qr|riyals?', USD:'\\$|usd|dollars?', OMR:'omr', KWD:'kwd|kd', BHD:'bhd|bd'};
const ANY_MARK=Object.values(MARKS).join('|');
const NUM='(\\d{1,3}(?:,\\d{2,3})+|\\d{3,6})(?:\\.\\d{1,2})?(?![\\d,.]*\\d)';
const FARE_WORD=/\b(?:fares?|price|rates?|tickets?|cost|quote|quotation|per\s*(?:person|pax|head|adult)|pp|one\s*way|round\s*trip|return|direct|non\s*-?stop|economy|business\s+class|baggage|indigo|air\s*india|express|akasa|spicejet|saudia|flynas|flyadeal|emirates|etihad|qatar\s+airways|flydubai|air\s*arabia|gulf\s*air|oman\s*air|salam\s*air|jazeera|vistara)\b/i;
// Amounts that are not the fare: money already paid or owed, fees, refunds, discounts.
const NOT_FARE=/\b(?:advance|paid|received|receipt|balance|due|pending|refund(?:able|ed)?|deposit|penalt(?:y|ies)|cancellation|charges?|fees?|extra|discount|cash\s*back|save|off|upi|account|a\/c|ifsc|gst|salary|insurance|pnr)\b/i;
const toNum=s=>Number(String(s).replace(/,/g,''));

// The lowest fare in a message we sent, in the CRM's currency — 0 when it holds none. An amount
// counts when it carries the currency ("₹18,500", "18500/-", "Rs 18500") or stands on a line that
// talks about a fare or an airline ("IndiGo 19200", "fare 18.5k"). Dates, years, weights, times,
// phone and PNR numbers never do.
export function fcFareFromText(text, currency='INR'){
  const cur=MARKS[currency]?currency:'INR', mine=new RegExp(`^(?:${MARKS[cur]})$`,'i');
  const min=cur==='INR'?1000:cur==='USD'||cur==='OMR'||cur==='KWD'||cur==='BHD'?20:100, max=cur==='INR'?900000:90000;
  const whole=String(text||'').slice(0,4000), context=FARE_WORD.test(whole);
  let best=0;
  // "Fare ₹18,500, advance ₹5,000": each part stands for itself (a comma inside a number does not split).
  for(const line of whole.split(/\n|;|\||•|,(?!\d)|\.(?!\d)|\band\b|\s\+\s/i)){
    if(!/\d{2}/.test(line) || NOT_FARE.test(line)) continue;
    const t=line.replace(/\*|_|~/g,'').replace(/\+?\d[\d\s-]{8,}\d/g,m=>m.replace(/\D/g,'').length>=10?' ':m).replace(/\b(\d{1,3}(?:\.\d{1,2})?)\s*k\b(?!g)/gi,(m,n)=>String(Math.round(Number(n)*1000)));
    const re=new RegExp(`(?:(?<![a-z])(${ANY_MARK})\\s*)?(?<!\\d|\\d[.,:/-]|\\+)${NUM}\\s*(\\/-|\\/=|(?:${ANY_MARK})(?![a-z]))?`,'gi');
    for(const m of t.matchAll(re)){
      const n=toNum(m[2]); if(!(n>=min&&n<=max)) continue;
      const before=(m[1]||'').trim(), after=(m[3]||'').trim();
      const mark=before||(/^\//.test(after)?'':after), slash=/^\//.test(after);
      if(mark&&!mine.test(mark)) continue;                             // another currency
      if(!mark&&!slash){
        const next=t.slice(m.index+m[0].length), prev=t.slice(0,m.index);
        if(!context || n<(cur==='INR'?2000:min)) continue;
        if(/^\s*(?:kgs?|pcs?|km|hrs?|hours?|mins?|am|pm|nights?|days?|pax|:|-\d)\b/i.test(next)) continue;
        if(n>=2000&&n<=2099&&!m[2].includes(',')) continue;            // a year
        if(/\b(?:6e|ix|ai|sv|ek|qr|ey|fz|g9|xy|gf|wy|ov|j9|flight(?:\s*no\.?)?|terminal)[\s-]*$/i.test(prev)) continue; // a flight number
      }
      if(!best||n<best) best=n;
    }
  }
  return best;
}

// The fares sent so far plus this one → the new FcFares text, or null when it is already there.
export function fcFaresAdd(raw, amount, at=new Date().toISOString(), id=''){
  let list=[]; try{ const x=JSON.parse(raw||'[]'); if(Array.isArray(x)) list=x; }catch(e){}
  if(!(amount>0) || list.some(f=>f?.at===at&&Number(f.amount)===amount)) return null;
  list=[...list,{at,amount,...(id?{id}:{})}].sort((a,b)=>String(a.at).localeCompare(String(b.at)));
  if(list.length>FC_FARES_MAX){ // the lowest one is never dropped
    const low=list.reduce((a,b)=>Number(b.amount)<Number(a.amount)?b:a); list=list.slice(-FC_FARES_MAX); if(!list.includes(low)) list[0]=low; }
  return JSON.stringify(list);
}

// What the customer asks for. A route or the word "ticket" means a ticket even when a visa is
// mentioned ("I have a visit visa, need ticket to Jeddah").
export function fcCategory(text, {hasRoute=false}={}){
  const t=String(text||'');
  if(/\bgroup\s+(?:booking|fare|ticket|tour)s?\b/i.test(t)) return 'Group Booking';
  if(/\b(?:package|packages|honeymoon|holiday\s+trip|tour)\b/i.test(t)) return /\b(?:umrah|umra|hajj|haj)\b/i.test(t)?'Umrah / Hajj':'Holiday Package';
  if(hasRoute || /\b(?:tickets?|flights?|air\s*fare)\b/i.test(t)) return 'Air Ticket';
  const s=tripChatService({}, t); return s==='Car Rental'?'Other':s;
}
