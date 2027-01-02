// ── Guided WhatsApp shop (Ecom → 🛍️ WhatsApp Shop → "Guided checkout", made for Baby Care) ──────
// The whole shop runs inside WhatsApp, one step at a time:
//   1. "Hi"           → welcome photo + "Hello! 👋 Welcome to <store>. How can we assist you today?"
//                       with two buttons: Explore Products / Talk to an Expert.
//   2. Explore        → the WhatsApp catalogue (View catalogue); the customer adds to cart and sends it.
//   3. Cart arrives   → an Ecom order (pending) + "Before confirming your order, please share the
//                       following details" → Name → Contact number (or "Use this number") →
//                       Address → Pincode (a pincode inside the address is picked up, not asked again).
//   4. Order Summary  → Confirm Order ✅ / Cancel & Reorder 🔄.
//   5. Confirm        → WhatsApp Pay "Review and pay" (when set up), else cash on delivery.
//   6. Paid / COD     → "Order Confirmed! ✅" with the items and total.
//   7. Shipped        → staff set the order to Shipped in Ecom → "🚚 Your order is on the way!" with
//                       the Track ID and Invoice No.
// A question asked at any step ("is this safe for newborns?", "delivery charge?") is answered by the
// AI as usual, and the same step is asked again straight after, so the order is never lost.
//
// Pure: no I/O. wa-commerce.js keeps the checkout state (D1 wa_shop_checkout) and talks to Meta;
// worker.js (engineBabyShopTurn) runs a customer message through babyShopDecide.

export const BSHOP={EXPLORE:'BSHOP_EXPLORE', EXPERT:'BSHOP_EXPERT', CONFIRM:'BSHOP_CONFIRM', CANCEL:'BSHOP_CANCEL', USE_NUMBER:'BSHOP_USE_NUMBER', CONTINUE:'BSHOP_CONTINUE'};
export const BSHOP_DETAIL_STEPS=['name','phone','address','pincode'];
// Stages where an order is open and the bot is waiting on the customer.
export const BSHOP_OPEN_STAGES=[...BSHOP_DETAIL_STEPS,'confirm','pay'];
// An open checkout nobody touched for this long is treated as abandoned (a new "Hi" starts over).
export const BSHOP_STALE_MS=3*24*60*60*1000;

export const BSHOP_BUTTONS={
  welcome:[{title:'Explore Products 🛍️', value:BSHOP.EXPLORE}, {title:'Talk to an Expert 😊', value:BSHOP.EXPERT}],
  phone:[{title:'Use this number', value:BSHOP.USE_NUMBER}],
  confirm:[{title:'Confirm Order ✅', value:BSHOP.CONFIRM}, {title:'Cancel & Reorder 🔄', value:BSHOP.CANCEL}],
};

const digits=v=>String(v||'').replace(/\D/g,'');
const num=v=>{ const n=Number(v); return Number.isFinite(n)?n:0; };
// "Explore Products 🛍️" / "explore products" / "BSHOP_EXPLORE" → "explore products" / "bshop_explore"
export function babyShopNorm(text){
  return String(text||'').toLowerCase().replace(/&/g,' and ').replace(/[^\p{L}\p{N}_ ]+/gu,' ').replace(/\s+/g,' ').trim();
}

const TAPS=[
  [BSHOP.EXPLORE, ['explore products','explore product','explore','view catalogue','view catalog','shop now','browse products']],
  [BSHOP.EXPERT, ['talk to an expert','talk to expert','talk to an agent','speak to an expert','expert']],
  [BSHOP.CONFIRM, ['confirm order','confirm','confirm my order','yes confirm']],
  [BSHOP.CANCEL, ['cancel and reorder','cancel reorder','cancel order','cancel','reorder']],
  [BSHOP.USE_NUMBER, ['use this number','use this no','same number','this number','same']],
  [BSHOP.CONTINUE, ['continue order','continue','resume order','back to order']],
];
// A tapped button (its id in direct mode, its title through Chatwoot) or the same words typed.
export function babyShopTap(text){
  const raw=String(text||'').trim();
  if(/^BSHOP_[A-Z_]+$/.test(raw)) return Object.values(BSHOP).includes(raw)?raw:'';
  const n=babyShopNorm(raw);
  if(!n) return '';
  for(const [id, words] of TAPS) if(words.includes(n)) return id;
  return '';
}

const GREETING_RE=/^(?:hi+|hii+|hello+|hey+|hai|helo|hlo|hy|hiya|good\s+(?:morning|afternoon|evening)|assalamu\s*alaikum|salaam|namaste|start|menu|main menu)[!. ,🙏👋]*$/iu;
export function babyShopIsGreeting(text){ return GREETING_RE.test(String(text||'').trim()); }

const CATALOG_RE=/\b(?:catalog(?:ue)?s?|products?|collections?|price\s*list|what\s+(?:all\s+)?(?:do|did)\s+you\s+(?:have|sell)|show\s+(?:me\s+)?(?:your\s+|the\s+)?(?:products|items|shop|store|range))\b/i;
export function babyShopIsCatalogAsk(text){
  const t=String(text||'');
  // "is this product safe?" is a question about a product, not a browse ask.
  return CATALOG_RE.test(t) && !babyShopIsQuestion(t);
}

const Q_START=/^(?:what|whats|what's|why|how|when|where|which|who|whom|whose|is|are|am|was|were|can|could|do|does|did|will|would|should|shall|may|might|have|has|any|tell|explain|price|cost|rate|delivery|shipping|cod|return|refund|exchange|offer|discount|size|age|stock|available|ethu|enthu|entha|ennu|evide|eppo|undo|kittumo)\b/i;
const Q_WORDS=/\b(?:price|cost|how much|delivery charge|shipping charge|cash on delivery|cod available|return policy|refund|exchange|discount|offer|coupon|safe for|suitable|newborn|months old|age group|size chart|in stock|out of stock|when will|how long|how many days|ingredients?|material|organic|warranty|expiry|original)\b/i;
// A message that asks something (for the AI), not an answer to the step's question.
export function babyShopIsQuestion(text){
  const t=String(text||'').trim();
  if(!t) return false;
  if(/[?؟]/.test(t)) return true;
  if(Q_START.test(t)) return true;
  return Q_WORDS.test(t);
}

// ── Answer checks for each details step ───────────────────────────────────────────────────────
export function babyShopParseName(text){
  const t=String(text||'').trim().replace(/^(?:my\s+name\s+is|name\s*[:\-]|i\s*am|i'm|this\s+is)\s*/i,'').trim();
  if(!t||t.length>60||/\d{3,}/.test(t)) return '';
  const words=t.split(/\s+/);
  if(words.length>6) return '';
  if(!/^[\p{L}][\p{L} .'\-]*$/u.test(t)) return '';
  return t.replace(/\s+/g,' ').replace(/\b\p{Ll}/gu, ch=>ch.toUpperCase());
}
// Indian mobile (10 digits, optional 91/0 in front) or any 10–15 digit international number.
export function babyShopParsePhone(text){
  const d=digits(text);
  if(/^(?:91)?[6-9]\d{9}$/.test(d)) return d.length===10?'91'+d:d;
  if(/^0[6-9]\d{9}$/.test(d)) return '91'+d.slice(1);
  if(d.length>=10&&d.length<=15&&digits(text).length===d.length&&!/[a-z]{3,}/i.test(text)) return d;
  return '';
}
export function babyShopParsePincode(text){
  const m=String(text||'').match(/(?:^|\D)([1-9]\d{2}\s?\d{3})(?!\d)/);
  return m?m[1].replace(/\s/g,''):'';
}
export function babyShopParseAddress(text){
  const t=String(text||'').trim().replace(/\s+\n/g,'\n');
  if(t.length<8||t.length>500) return null;
  if(!/\p{L}{2,}/u.test(t)) return null;
  const pincode=babyShopParsePincode(t);
  return {address:t, pincode};
}

// Shows +91 98765 43210 as "+91 ••••• •3210".
export function babyShopMaskPhone(phone){
  const d=digits(phone);
  if(d.length<6) return d;
  return `${d.length>10?`+${d.slice(0,-10)} `:''}••••• •${d.slice(-4)}`;
}

// ── Money and text ────────────────────────────────────────────────────────────────────────────
export function babyShopMoney(v, currency='INR'){
  const n=num(v);
  const s=n.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2});
  return currency==='INR'||!currency?`₹${s}`:`${currency} ${s}`;
}
export function babyShopItemLines(ctx){
  return (ctx?.lines||[]).map(l=>`${num(l.quantity)||1} X ${String(l.title||'').trim()}`).join('\n');
}
export function babyShopSummaryText(ctx){
  return [
    '*Order Summary*',
    '------------------------------',
    'Please confirm your details ✅',
    '',
    `Name : ${ctx.name||''}`,
    `Phone no: ${ctx.phone?'+'+digits(ctx.phone):''}`,
    `Address : ${ctx.address||''}`,
    `Pincode: ${ctx.pincode||''}`,
    '',
    '🛒 *Cart Items :*',
    babyShopItemLines(ctx),
    '',
    `---- 💰 *Total: ${babyShopMoney(ctx.total, ctx.currency)}* ----`,
  ].join('\n');
}
export function babyShopConfirmedText(ctx, {cod=false}={}){
  return [
    'Order Confirmed! ✅',
    'Thank you for your order! Your order has been confirmed successfully.',
    '',
    '🛒 Order Details:',
    babyShopItemLines(ctx).replace(/ X /g,' × '),
    `💰 Total: ${babyShopMoney(ctx.total, ctx.currency)}${cod?' (Cash on delivery)':''}`,
    ctx.order_ref?`🧾 Order ID: ${ctx.order_ref}`:'',
    '',
    'Your order will be processed shortly.',
    'Thank you for shopping with us! 🙏',
  ].filter((l,i,a)=>l!==''||a[i-1]!=='').join('\n');
}
export function babyShopShippedText({tracking='', invoice='', url='', ref=''}={}){
  return [
    '🚚 Your order is on the way!',
    tracking?`🔹 Track ID: ${tracking}`:'',
    invoice?`📄 Invoice No: ${invoice}`:'',
    !tracking&&!invoice&&ref?`🧾 Order ID: ${ref}`:'',
    tracking?'You can use the Track ID to check the status of your order.':'',
    url?`🔗 ${url}`:'',
    'Thank you for shopping with us! 😊',
  ].filter(Boolean).join('\n');
}

export function babyShopText(key, {brand='', ctx={}, phone='', count=0, total=0, currency='INR', ref=''}={}){
  const store=String(brand||'').trim()||'our store';
  switch(key){
    case 'welcome': return `Hello! 👋 Welcome to *${store}*.\nHow can we assist you today?`;
    case 'explore': return `Explore our range of baby care essentials 👶🍼\nTap *View catalogue*, add what you like to your cart 🛒 and send the cart here to order.`;
    case 'expert': return `Sure! 😊 Connecting you to our baby care expert — they'll reply right here shortly.`;
    case 'cart': return `🛒 Got your cart — ${count} item${count===1?'':'s'}, ${babyShopMoney(total, currency)}.\n\nBefore confirming your order, please share the following details 👇`;
    case 'name': return `👤 Your *full name*?`;
    case 'phone': return phone?`📞 Your *contact number*?\nOr tap *Use this number* for ${babyShopMaskPhone(phone)}.`:`📞 Your *contact number*?`;
    case 'address': return `🏠 Your *delivery address*?\n(House / flat, street, area, city)`;
    case 'pincode': return `📮 Your *pincode*?`;
    case 'name_retry': return `Please send just your full name 🙂`;
    case 'phone_retry': return `That doesn't look like a phone number — please send a 10-digit mobile number 📞`;
    case 'address_retry': return `Please send your full delivery address (house / flat, street, area, city) 🏠`;
    case 'pincode_retry': return `Please send your 6-digit pincode 📮`;
    case 'pay': return `Tap *Review and pay* above to complete the payment for order ${ctx.order_ref||ref} 💳`;
    case 'pay_sent': return `Please make the payment to confirm your order 👇`;
    case 'cancelled': return `No problem — order ${ctx.order_ref||ref} is cancelled ❌\nPick your items again from our catalogue 👇`;
    case 'resume': return `Now, back to your order 👇`;
    case 'welcome_back': return `Welcome back! 👋 Let's finish your order 👇`;
    case 'no_order': return `Your cart has expired — tap *Explore Products* to pick again 🛍️`;
    default: return '';
  }
}

// What to ask (text + buttons) for the stage the checkout is in.
export function babyShopStepPrompt(ctx, {brand='', waPhone=''}={}){
  const stage=String(ctx?.stage||'');
  if(stage==='name') return {text:babyShopText('name'), buttons:[]};
  if(stage==='phone') return {text:babyShopText('phone', {phone:waPhone}), buttons:waPhone?BSHOP_BUTTONS.phone:[]};
  if(stage==='address') return {text:babyShopText('address'), buttons:[]};
  if(stage==='pincode') return {text:babyShopText('pincode'), buttons:[]};
  if(stage==='confirm') return {text:babyShopSummaryText(ctx), buttons:BSHOP_BUTTONS.confirm};
  if(stage==='pay') return {text:babyShopText('pay', {ctx}), buttons:[]};
  return {text:babyShopText('welcome', {brand}), buttons:BSHOP_BUTTONS.welcome};
}

export function babyShopIsOpen(ctx, now=Date.now()){
  if(!BSHOP_OPEN_STAGES.includes(String(ctx?.stage||''))) return false;
  const at=Date.parse(ctx.updated_at||'')||0;
  return !at || now-at<BSHOP_STALE_MS;
}

// The next details step still missing (name → phone → address → pincode), or 'confirm'.
export function babyShopNextStep(ctx){
  if(!ctx.name) return 'name';
  if(!ctx.phone) return 'phone';
  if(!ctx.address) return 'address';
  if(!ctx.pincode) return 'pincode';
  return 'confirm';
}

// One customer message → what the bot does. Returns null when the guided shop has nothing to do
// with it (the regular engine and AI answer it as before).
//   {type:'welcome'} {type:'explore'} {type:'expert'} {type:'resume', greet?}
//   {type:'ask', step, retry?, patch}   — next details question (patch already applied to ctx)
//   {type:'confirm'} {type:'cancel'}
//   {type:'ai'}                          — the AI answers, then the current step is asked again
export function babyShopDecide({text='', ctx={}, waPhone='', now=Date.now()}={}){
  const t=String(text||'').trim();
  const tap=babyShopTap(t);
  const open=babyShopIsOpen(ctx, now);
  const stage=open?String(ctx.stage||''):'';

  // Anytime: the two welcome buttons.
  if(tap===BSHOP.EXPERT) return {type:'expert'};
  if(tap===BSHOP.EXPLORE && !['confirm','pay'].includes(stage)) return {type:'explore'};

  if(!open){
    if(!t) return null;
    if(babyShopIsGreeting(t)) return {type:'welcome'};
    if(tap===BSHOP.CONFIRM||tap===BSHOP.CANCEL||tap===BSHOP.CONTINUE) return ctx?.stage&&ctx.stage!=='done'&&ctx.stage!=='cancelled'?{type:'expired'}:null;
    if(babyShopIsCatalogAsk(t)) return {type:'explore'};
    return null;
  }

  if(tap===BSHOP.CONTINUE) return {type:'resume'};
  if(babyShopIsGreeting(t)) return {type:'resume', greet:true};

  if(BSHOP_DETAIL_STEPS.includes(stage)){
    if(tap===BSHOP.CANCEL) return {type:'cancel'};
    let patch=null;
    if(stage==='name'){
      const name=babyShopParseName(t);
      if(name && !babyShopIsQuestion(t)) patch={name};
    }else if(stage==='phone'){
      if(tap===BSHOP.USE_NUMBER && digits(waPhone).length>=10) patch={phone:digits(waPhone)};
      else{ const p=babyShopParsePhone(t); if(p) patch={phone:p}; }
    }else if(stage==='address'){
      const a=!babyShopIsQuestion(t)?babyShopParseAddress(t):null;
      if(a) patch=a.pincode&&!ctx.pincode?{address:a.address, pincode:a.pincode}:{address:a.address};
    }else if(stage==='pincode'){
      const p=babyShopParsePincode(t);
      if(p && digits(t).length===6) patch={pincode:p};
    }
    if(patch){
      const next={...ctx, ...patch};
      const step=babyShopNextStep(next);
      return {type:'ask', step, patch:{...patch, stage:step}};
    }
    if(babyShopIsQuestion(t)||t.split(/\s+/).length>6) return {type:'ai'};
    return {type:'ask', step:stage, retry:true, patch:{}};
  }

  if(stage==='confirm'){
    if(tap===BSHOP.CONFIRM) return {type:'confirm'};
    if(tap===BSHOP.CANCEL) return {type:'cancel'};
    // "change my address" / "wrong pincode" → that step again.
    const n=babyShopNorm(t);
    if(/\b(?:change|edit|wrong|update|correct)\b/.test(n)){
      for(const [step, re] of [['address',/\baddress\b/],['pincode',/\bpin\s?code|\bpin\b/],['phone',/\b(?:phone|number|mobile|contact)\b/],['name',/\bname\b/]])
        if(re.test(n)) return {type:'ask', step, patch:{stage:step, [step]:''}};
    }
    return {type:'ai'};
  }

  if(stage==='pay'){
    if(tap===BSHOP.CANCEL || /^(?:cancel(?:\s+(?:my\s+)?order)?)$/i.test(t)) return {type:'cancel'};
    return {type:'ai'};
  }
  return null;
}
