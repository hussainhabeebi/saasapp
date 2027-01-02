// ── Lead Routing → 🤝 Hand ready buyers to their assigned person ─────────────────────────────────
// Optional, off unless the account owner switches it on (lead_routing.buyerHandoff.enabled). Not for
// travel agencies (they have Destination Staff Routing). When a customer shows buying intent AND
// the business has already shared product details and a photo in the chat, the bot sends a
// "Chat with <name>" WhatsApp button for the lead's assigned person and then stays silent for
// that customer (a takeover in that person's name) until the team taps "Hand back to bot". Once
// per lead (BuyerHandoffTo).
// Pure: no worker.js imports, so every rule is unit-tested on its own; worker.js does the wiring.

export const BH_LEAD_COLUMNS=['BuyerHandoffTo','BuyerHandoffAt'];
export const BH_MESSAGE_MAX=500;
export const BH_MIN_WIN_PROBABILITY=80;

function parseObj(raw){
  if(raw && typeof raw==='object') return raw;
  try{ const o=JSON.parse(raw||'{}'); return o&&typeof o==='object'?o:{}; }catch(e){ return {}; }
}
const lower=s=>String(s||'').trim().toLowerCase();
const digits=s=>String(s||'').replace(/\D/g, '');

// travel: the worker's own "is this a travel agency" answer (industry or travel style).
export function bhSettings(c, {travel=false}={}){
  const rt=parseObj(c?.lead_routing);
  const raw=rt.buyerHandoff&&typeof rt.buyerHandoff==='object'?rt.buyerHandoff:{};
  const message=typeof raw.message==='string'?raw.message.trim().slice(0, BH_MESSAGE_MAX):'';
  const isTravel=travel===true || lower(c?.industry)==='travel';
  return {on:raw.enabled===true && !isTravel, message, travel:isTravel};
}

// ── Buying intent ────────────────────────────────────────────────────────────────────────────────
const BUY_RE=/\b(?:i(?:'ll| will)? (?:take|buy|order|book)(?: it| this| that| one| them)?|i want (?:to )?(?:buy|order|book)|want to (?:buy|order|book|purchase)|(?:place|confirm)(?: my| the| an)? order|order (?:it|this|that|now|pls|please|cheyyam|cheyyanam)|ready to (?:buy|order|book|pay)|how (?:can|do|to) i (?:pay|order|buy|book)|how to (?:pay|order|buy|book)|send (?:me )?(?:the )?(?:payment|gpay|upi|bank|account) (?:link|details|number|id)|payment (?:link|details)|can i pay|i(?:'ll| will) pay|book (?:it|this|that|now|one)|buy (?:it|this|that|now)|confirm (?:it|this|booking)|edukkam|eduthu tharu|venam|vangam|vaangam|book cheyyam|order cheyyam)\b/i;
// The customer's own words say "I want to buy" (any industry), even when classification was skipped.
export function bhBuyingWords(text){
  const t=String(text||'').replace(/\s+/g, ' ').trim();
  if(!t || t.length>300) return false;
  if(/\b(?:not|don'?t|no|never|later|maybe|vendaa?|venda)\b/i.test(t) && !/\bno (?:problem|issue)\b/i.test(t)) return false;
  return BUY_RE.test(t);
}
// cls: the turn's classification (intent BOOKING = wants to buy / book; aiWinProbability 0-100).
export function bhBuyingIntent(cls, text){
  if(bhBuyingWords(text)) return true;
  const intent=String(cls?.intent||'');
  if(intent==='BOOKING') return true;
  const wp=Number(cls?.aiWinProbability);
  return (intent==='AFFIRMATIVE' || intent==='QUESTION') && Number.isFinite(wp) && wp>=BH_MIN_WIN_PROBABILITY;
}

// ── Details shared ───────────────────────────────────────────────────────────────────────────────
const PRICE_RE=/(?:₹|rs\.?\s?\d|inr\s?\d|aed\s?\d|sar\s?\d|qar\s?\d|usd\s?\d|\$\s?\d|€\s?\d|£\s?\d|\d[\d,]*(?:\.\d+)?\s?(?:rs|inr|aed|sar|qar|usd|rupees|dirhams?|\/-))/i;
// A business message in the chat gave the details: a price, or a real description (not a one-liner).
export function bhDetailsShared(history=[]){
  return (history||[]).slice(-30).some(m=>{
    if(!m || (m.role!=='assistant' && m.role!=='bot')) return false;
    const t=String(m.content||'');
    return PRICE_RE.test(t) || t.replace(/\s+/g, ' ').trim().length>=150;
  });
}

// ── Who the customer goes to ─────────────────────────────────────────────────────────────────────
// The lead's assigned person, else the routing catch-all, else the account owner — someone still on
// the team with a WhatsApp number on file (User Management → WhatsApp). null when nobody fits.
export function bhPickPerson({owner='', catchall='', accountOwner='', members=[], numbers={}}={}){
  const team=new Set((members||[]).map(lower).filter(Boolean));
  const acct=lower(accountOwner);
  if(acct) team.add(acct);
  for(const [email, why] of [[lower(owner), 'owner'], [lower(catchall), 'catchall'], [acct, 'account_owner']]){
    if(!email || !team.has(email)) continue;
    const phone=digits(numbers?.[email]);
    if(phone.length>=8 && phone.length<=15) return {email, phone, why};
  }
  return null;
}

function firstName(s){ return String(s||'').trim().split(/\s+/)[0]||''; }
// wa.me link that opens a chat with the teammate, the customer's first message already typed.
export function bhWaLink(phone, text=''){
  const p=digits(phone);
  return `https://wa.me/${p}${text?`?text=${encodeURIComponent(String(text).slice(0, 500))}`:''}`;
}
// What the customer reads, and the button. message: the business's own text ({name} = the
// teammate's name, {customer} = the customer's first name); empty → the default.
export function bhHandoffMessage({staffName='', staffPhone='', customerName='', business='', product='', message=''}={}){
  const phone=digits(staffPhone);
  if(phone.length<8 || phone.length>15) return null;
  const name=String(staffName||'').trim();
  const label=name && !name.includes('@') ? name : '';
  const first=firstName(label);
  const cust=firstName(customerName);
  const who=label||'our team';
  const text=(message
    ? message.replace(/\{name\}/gi, who).replace(/\{customer\}/gi, cust||'').replace(/\s{2,}/g, ' ').trim()
    : `Great choice${cust?` ${cust}`:''}! 😊 ${label?`*${label}*`:'Our team'} will help you complete your order. Tap below to chat on WhatsApp.`).slice(0, 1024);
  const button=first && `Chat with ${first}`.length<=20 ? `Chat with ${first}` : 'Chat on WhatsApp';
  const hello=`Hi${first?` ${first}`:''}, I'd like to buy${product?` ${String(product).slice(0, 80)}`:''}${business?` from ${business}`:''}.`;
  return {text, button, url:bhWaLink(phone, hello), phone};
}

// Every condition in one place → {go:true} or {go:false, reason}. photoShared comes from the
// worker (a photo the business sent in this chat).
export function bhShouldHandOff({settings, lead=null, cls=null, text='', history=[], photoShared=false}={}){
  if(!settings?.on) return {go:false, reason:'off'};
  if(!lead) return {go:false, reason:'no_lead'};
  if(lead.Handover==='Yes' || lead.Stage==='human_handover') return {go:false, reason:'already_handed_over'};
  if(lead.BuyerHandoffTo) return {go:false, reason:'already_sent'};
  if(!bhBuyingIntent(cls, text)) return {go:false, reason:'no_buying_intent'};
  if(!bhDetailsShared(history)) return {go:false, reason:'no_details_yet'};
  if(!photoShared) return {go:false, reason:'no_photo_yet'};
  return {go:true};
}
