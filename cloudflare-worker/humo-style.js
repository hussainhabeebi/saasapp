// ── 💬 Chat Style "Humo" (Bot Behavior → Chat Style, bot_config.chat_style='humo') ──────────────
// Chats like a friendly shop staff member texting on Instagram / WhatsApp:
//   • the AI follows HUMO_RULES (tone, 4–5 word lines, one question last, 2 choices, out-of-stock
//     wording, product intro line + shop line, ₹ prices, light greeting and ending);
//   • the reply goes out as at most HUMO_MAX_MESSAGES short messages of at most HUMO_MAX_LINES lines,
//     each after "typing…" and a 0.7–2.5 s pause that grows with its length (humoTypingDelayMs);
//   • ecommerce products the AI picks (its hidden "PRODUCTS: a | b" line) are sent stacked down the
//     chat — photo with name + price, one after another, about 1 s apart, at most HUMO_MAX_PRODUCTS —
//     never as a slider.
// Pure helpers only; worker.js does the sending.

export const HUMO_STYLE='humo';
export const HUMO_MAX_MESSAGES=5;
export const HUMO_MAX_LINES=2;
export const HUMO_MAX_PRODUCTS=4;
export const HUMO_IMAGE_GAP_MS=1000;
export const HUMO_TYPING_MIN_MS=700;
export const HUMO_TYPING_MAX_MS=2500;

function parseObj(raw){
  if(raw && typeof raw==='object') return raw;
  try{ const o=JSON.parse(raw||'{}'); return o&&typeof o==='object'?o:{}; }catch(e){ return {}; }
}

// True when the client row (or a bot_config object/string) has Chat Style set to Humo.
export function humoIsStyle(cOrBotConfig){
  if(!cOrBotConfig) return false;
  const bc=parseObj(Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  return String(bc.chat_style||'').trim().toLowerCase()===HUMO_STYLE;
}

const HUMO_BASE_RULES='HUMO CHAT STYLE — follow these rules strictly; they override any other tone, length or format guidance above:\n'
  +'You are a real, friendly shop staff member texting a customer on Instagram or WhatsApp. Never sound like a bot or a brochure.\n'
  +'TONE: Warm, casual and quick, like a helpful friend at the shop. Reply in the customer\'s own language: if they write Manglish, reply in Manglish; if they write English, reply in simple English. Simple everyday words, no formal or corporate phrases. At most ONE emoji in the whole reply, only when it fits (😊 🙌 👍). Never say "As an AI", "I\'m a bot", "Dear customer" or "Kindly". Never repeat back what the customer just said.\n'
  +'LINES: Keep each line to 4–5 words. Each sentence makes one point. Never write a paragraph. No bullet points, numbered lists or headings.\n'
  +'MESSAGES: Break the reply into short separate messages, with a BLANK LINE between messages. Each message has at most 2 short lines. At most 5 messages. Start a new message at every new idea or question. Never break a price, link or phone number across lines.\n'
  +'QUESTIONS: Ask only ONE question, and put it in the last message. Offer 2 choices where possible, e.g. "Navy Blue or Maroon nokkamo?"\n'
  +'NOT AVAILABLE: Say so briefly and kindly, then offer the nearest option straight away, e.g.\n"Ayyoda, black saree ippo\nstock illa ketto."\n\n"Maroon or Navy Blue\nnokkamo?"\n'
  +'PRICES & DETAILS: Write prices like ₹2,349, on one line. Give only what the customer asked for (name, price, colour or size); share more details only if they ask.\n'
  +'GREETING: At most 2 short messages, e.g. "Hi! Welcome to <shop name> 😊" then "Enthu outfit aanu\nnokkunnathu?"\n'
  +'ENDING: Close lightly, with no long thank-you note, e.g. "Okay, enthenkilum venel message cheyyu 😊"\n';
const HUMO_PRODUCTS_ECOM='SHOWING PRODUCTS: When you show products, write ONE short intro line first (e.g. "Maroon-il 2 options undu ketto."). Do NOT write the product names or prices in your messages — instead add one hidden line, after your messages and before any OPTIONS: line, in exactly this format: PRODUCTS: exact catalogue name | exact catalogue name — at most 4 products, names copied exactly from the Product Catalog. The system sends each product as a photo with its name and price, stacked one under another, right after your intro. Your remaining messages come after the photos: end with one short line with the shop link if you have it, e.g. "Ishtapetto? 😊 Website-il vaangam". Leave the PRODUCTS: line out when you are not showing products.';
const HUMO_PRODUCTS_TEXT='SHOWING PRODUCTS: Introduce them in one short line first (e.g. "2 options undu ketto."), then give each one (at most 4) its own message: name on the first line, price on the second. End with one short line with the link if you have it.';

export function humoRules({ecommerce=false}={}){
  return HUMO_BASE_RULES+(ecommerce?HUMO_PRODUCTS_ECOM:HUMO_PRODUCTS_TEXT);
}

// The hidden "PRODUCTS: a | b" line: its names, and the reply without it.
const PRODUCTS_LINE_RE=/^[ \t]*\**[ \t]*PRODUCTS[ \t]*\**[ \t]*[:：][^\n]*$/gim;
export function humoExtractProducts(text){
  const t=String(text||'');
  const names=[];
  const m=t.match(PRODUCTS_LINE_RE)||[];
  for(const line of m){
    for(const n of line.replace(/^[^:：]*[:：]/,'').split('|')){
      const name=n.replace(/^[\s*"'“”]+|[\s*"'“”.]+$/g,'').trim();
      if(name && !names.some(x=>x.toLowerCase()===name.toLowerCase())) names.push(name);
    }
  }
  return {names, text:t.replace(/^[ \t]*\**[ \t]*PRODUCTS[ \t]*\**[ \t]*[:：][^\n]*(?:\n|$)/gim,'').replace(/\n{3,}/g,'\n\n').trim()};
}

// Catalogue rows for the names in the PRODUCTS: line — exact name first, else the one product whose
// name contains it (or is contained in it). Unknown names are dropped: never a made-up product.
export function humoResolveProducts(names=[], products=[], {max=HUMO_MAX_PRODUCTS}={}){
  const out=[];
  const norm=s=>String(s||'').toLowerCase().replace(/\s+/g,' ').trim();
  for(const raw of names||[]){
    const n=norm(raw);
    if(n.length<2) continue;
    let p=(products||[]).find(x=>norm(x?.name)===n);
    if(!p){
      const loose=(products||[]).filter(x=>{ const pn=norm(x?.name); return pn.length>2 && (pn.includes(n)||n.includes(pn)); });
      if(loose.length===1) p=loose[0];
    }
    if(p && !out.includes(p)) out.push(p);
    if(out.length>=max) break;
  }
  return out;
}

// ₹2,349 — Indian digit grouping, no decimals unless the price has paise.
export function humoPrice(price, currency='INR'){
  if(price==null || price==='') return '';
  const n=Number(String(price).replace(/[^\d.]/g,''));
  if(!Number.isFinite(n) || n<=0) return '';
  const cur=String(currency||'INR').trim().toUpperCase();
  const sym=cur==='INR'||cur==='₹'||!cur?'₹':cur==='USD'?'$':cur==='AED'?'AED ':cur+' ';
  const digits=n.toLocaleString('en-IN', {minimumFractionDigits:Number.isInteger(n)?0:2, maximumFractionDigits:2});
  return `${sym}${digits}`;
}

// Photo caption for one stacked product: name, then price on its own line.
export function humoProductCaption(p={}){
  const name=String(p?.name||'').trim();
  const price=humoPrice(p?.sale_price||p?.offer_price||p?.price, p?.currency);
  return [name?`*${name}*`:'', price].filter(Boolean).join('\n');
}

const EMOJI_RE=/(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:️|[\u{1F3FB}-\u{1F3FF}])*(?:‍\p{Extended_Pictographic}(?:️|[\u{1F3FB}-\u{1F3FF}])*)*)/gu;
const BANNED_RE=[
  /\bas an ai\b[^.!?\n]*[.!?]?/gi,
  /\bi['’]?m (?:just )?a bot\b[^.!?\n]*[.!?]?/gi,
  /\bdear (?:customer|sir|madam)\b,?\s*/gi,
  /\bkindly\s+/gi,
];
const LIST_MARK_RE=/^\s*(?:[-*•●▪◦]\s+|\d{1,2}[.)]\s+|#{1,6}\s+)/;

// Tidies the AI's reply into Humo shape: no list markers or headings, no bot phrases, one emoji.
export function humoCleanReply(text){
  let t=String(text||'').replace(/\r/g,'');
  for(const re of BANNED_RE) t=t.replace(re,'');
  t=t.split('\n').map(l=>l.replace(LIST_MARK_RE,'').replace(/^\*\*(.+)\*\*$/,'$1').replace(/[ \t]+$/,'')).join('\n');
  let seen=0;
  t=t.replace(EMOJI_RE, m=>(++seen===1?m:''));
  t=t.split('\n').map(l=>l.replace(/[ \t]{2,}/g,' ').trim()).join('\n');
  // Capitalise a line the bot-phrase removal left starting lower-case ("kindly share" → "Share").
  t=t.split('\n').map(l=>l.replace(/^([a-z])/, ch=>ch.toUpperCase())).join('\n');
  return t.replace(/\n{3,}/g,'\n\n').trim();
}

const LABEL_LINE_RE=/^[^:：\n]{1,30}[:：](?!\/\/)\s*\S/;
function humoIsStructured(lines){
  if(lines.length<3) return false;
  const marked=lines.filter(l=>LIST_MARK_RE.test(l)||LABEL_LINE_RE.test(l)).length;
  return marked>=Math.ceil(lines.length/2);
}

// Splits a Humo reply into at most HUMO_MAX_MESSAGES messages of at most HUMO_MAX_LINES lines.
// Blank lines separate messages; a block of 3+ lines becomes 2-line messages. Lines are never cut,
// so a price, link or phone number always stays whole. An OPTIONS: line stays with the last message.
export function humoSplitReply(text, {maxMessages=HUMO_MAX_MESSAGES, maxLines=HUMO_MAX_LINES}={}){
  const t=String(text||'').trim();
  if(!t) return [];
  const lines=t.split('\n');
  const optIdx=lines.findIndex(l=>/^\s*OPTIONS:/i.test(l));
  const options=optIdx>=0?lines.splice(optIdx).join('\n').trim():'';
  const blocks=lines.join('\n').split(/\n\s*\n/).map(b=>b.split('\n').map(l=>l.trim()).filter(Boolean)).filter(b=>b.length);
  let parts=[];
  for(const b of blocks){
    // A structured block (order summary, address, "Size: M" details, a list) stays one message.
    if(humoIsStructured(b)){ parts.push(b.join('\n')); continue; }
    for(let i=0; i<b.length; i+=maxLines) parts.push(b.slice(i, i+maxLines).join('\n'));
  }
  // Too many → the overflow joins the last allowed message, so nothing the AI wrote is lost.
  if(parts.length>maxMessages) parts=[...parts.slice(0, maxMessages-1), parts.slice(maxMessages-1).join('\n')];
  if(options){
    if(parts.length) parts[parts.length-1]+='\n'+options;
    else parts.push(options);
  }
  return parts;
}

// "typing…" pause before a Humo message: 0.7 s for a word or two, up to 2.5 s for a full 2-line message.
export function humoTypingDelayMs(text, rand=Math.random()){
  const len=String(text||'').replace(/\s*OPTIONS:[^\n]*$/i,'').length;
  const base=HUMO_TYPING_MIN_MS+len*28;
  const jitter=0.9+0.2*Math.max(0, Math.min(1, rand));
  return Math.round(Math.max(HUMO_TYPING_MIN_MS, Math.min(HUMO_TYPING_MAX_MS, base*jitter)));
}

// Orders the reply around stacked product photos: the intro (first message) before the photos, the
// rest after. A one-message reply gets a short shop line after the photos so the buttons, if any,
// have something to sit on.
export function humoProductLayout(text, lang='en'){
  const parts=humoSplitReply(text);
  const intro=parts[0]||'';
  let after=parts.slice(1).join('\n\n');
  if(!after) after=lang==='ml'?'Ishtapetto? 😊':'Like it? 😊';
  if(intro && /\p{Extended_Pictographic}/u.test(intro) && /\p{Extended_Pictographic}/u.test(after) && !parts[1]) after=after.replace(EMOJI_RE,'').trim();
  return {intro, after};
}
