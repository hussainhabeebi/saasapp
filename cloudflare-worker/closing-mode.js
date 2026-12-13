// ── Closing Mode ─────────────────────────────────────────────────────────────────────────────────
// A switch-on layer that takes over a lead once it has a price in front of it. Off until the
// account turns it on (🔁 Follow-ups → 🎯 Closing Mode). Once on:
//   - Entry: a proposal is sent, or the bot's reply quotes a price, or the customer asks how to
//     pay / for the final price / for a discount. A full package/total price or a proposal starts
//     FULL closing; a single-item / "starting from" price starts SOFT closing (fill the missing
//     facts, then give the full quote, which upgrades it to FULL).
//   - The bot's prompt gains a closing section (cmPromptSection): start from the quote, find the
//     one real blocker, trade concessions only inside the owner's rules, end every reply with one
//     next step.
//   - A reply guard (cmGuardReply) blocks any price below the owner's floor before it is sent.
//   - Its own follow-up ladder (cmDecide), spaced wider each step, plus a fast path for a payment
//     link that was opened but not paid.
//   - While a lead is in closing mode only this module sends it follow-ups: Follow-up V3, the
//     classic cron, the pipeline cadence and backend/recovery.js all skip it (cmActiveLeadIds /
//     the ClosingMode column on the leads table).
// Sales models borrowed (see docs/closing-mode.md): Sandler up-front contract & takeaway, LAER
// objection handling, Harvard interests/BATNA, Voss labeling + shrinking concessions, assumptive
// and alternative-choice closes. Pressure tactics are banned in the prompt: no fake scarcity, no
// invented discounts or deadlines.
//
// Isolation: every table is new (migrations/0200_closing_mode.sql, also created lazily here). This
// file imports only pure helpers from followup-pro.js; worker.js passes everything else in as
// `deps` (CLOSING_MODE_DEPS) — see cmHandleRoute / cmRunCron for the list.

import {fpParseLater} from './followup-pro.js';
import {bpBotMode} from './bot-persona.js';

const MIN=60000, H=3600000, D=24*H;

export const CM_STAGES=['quoted', 'checkin', 'blocker', 'negotiate', 'commit', 'pay', 'parked', 'won', 'lost'];
export const CM_OPEN_STAGES=new Set(['quoted', 'checkin', 'blocker', 'negotiate', 'commit', 'pay', 'parked']);
export const CM_STAGE_LABELS={quoted:'Quoted', checkin:'Check-in', blocker:'Blocker', negotiate:'Negotiate', commit:'Commit', pay:'Payment', parked:'Parked', won:'Won', lost:'Lost'};

// Lead stages (the leads table's Stage) that end closing mode.
const WON_STAGES=new Set(['converted', 'won', 'closed_won', 'booked', 'paid', 'order_placed', 'visit_booked']);
const LOST_STAGES=new Set(['lost', 'closed_lost', 'not_interested', 'opt_out', 'closed', 'junk', 'spam']);

export const CM_DEFAULT_CONCESSIONS=[
  {kind:'terms', label:'Split payment: deposit now, balance later'},
  {kind:'addon', label:'A free add-on that costs us little'},
  {kind:'upgrade', label:'A small upgrade'},
  {kind:'discount', label:'A small cash discount (within the limit)'},
];

export const CM_DEFAULTS={
  enabled:false,
  soft_mode:true,             // "starting from" / single-item price → soft closing (qualify first)
  intent_trigger:true,        // "how to pay" / "final price" / "discount?" enters full closing
  quote_validity_days:7,      // the quote's expiry; the urgency step only mentions it when > 0
  ladder_hours:[3, 24, 72, 120, 216], // follow-ups after the quote / last activity, with no reply
  soft_ladder_hours:[6, 48],  // soft closing: just two light check-ins
  max_messages:6,             // hard cap of closing follow-ups per lead per closing episode
  unpaid_link_minutes:45,     // payment link opened but not paid → nudge after this
  link_unopened_hours:24,     // payment link never opened → resend once after this
  quiet_start:21, quiet_end:9, // local hours with no sends
  max_discount_pct:0,         // 0 = the bot may not give any cash discount
  approval_above_pct:0,       // asks above this % (and up to the max) go to a human; 0 = none
  max_concessions:2,          // concessions per deal
  concessions:CM_DEFAULT_CONCESSIONS,
  hot_alert_amount:0,         // alert the team when FULL closing starts on a quote ≥ this (0 = off)
  hot_alert_always:false,     // alert on every FULL closing start
  ai_followups:true,          // AI writes each follow-up from the deal summary (fallback: fixed text)
  messages:{},                // optional per-step fixed wording, keyed by step number (1-based)
  template_name:'',           // approved WhatsApp template for follow-ups outside the 24h window ({{1}} = name)
  template_language:'en',
  payment_links:false,        // "how do I pay?" → the bot sends a tracked Razorpay link (needs Razorpay keys)
  deposit_pct:0,              // the link asks for this % of the quote as a deposit (0 = the full amount)
};

const num=(v, d)=>{ const n=Number(v); return Number.isFinite(n)?n:d; };
const clamp=(v, lo, hi)=>Math.min(hi, Math.max(lo, v));

export function cmConfig(raw){
  let r=raw;
  if(typeof r==='string'){ try{ r=JSON.parse(r); }catch(e){ r={}; } }
  r=r&&typeof r==='object'?r:{};
  const c={...CM_DEFAULTS, ...r};
  c.enabled=r.enabled===true||r.enabled==='true'||r.enabled===1;
  c.soft_mode=r.soft_mode===undefined?CM_DEFAULTS.soft_mode:!!r.soft_mode;
  c.intent_trigger=r.intent_trigger===undefined?CM_DEFAULTS.intent_trigger:!!r.intent_trigger;
  c.ai_followups=r.ai_followups===undefined?CM_DEFAULTS.ai_followups:!!r.ai_followups;
  c.hot_alert_always=!!r.hot_alert_always;
  const hours=(v, d)=>{ const a=(Array.isArray(v)?v:String(v??'').split(',')).map(Number).filter(n=>Number.isFinite(n)&&n>0).slice(0, 8); return a.length?a.map(n=>clamp(n, 0.5, 24*60)):d; };
  c.ladder_hours=hours(r.ladder_hours, CM_DEFAULTS.ladder_hours);
  c.soft_ladder_hours=hours(r.soft_ladder_hours, CM_DEFAULTS.soft_ladder_hours);
  c.quote_validity_days=clamp(Math.round(num(r.quote_validity_days, CM_DEFAULTS.quote_validity_days)), 0, 365);
  c.max_messages=clamp(Math.round(num(r.max_messages, CM_DEFAULTS.max_messages)), 1, 12);
  c.unpaid_link_minutes=clamp(num(r.unpaid_link_minutes, CM_DEFAULTS.unpaid_link_minutes), 10, 24*60);
  c.link_unopened_hours=clamp(num(r.link_unopened_hours, CM_DEFAULTS.link_unopened_hours), 1, 24*7);
  c.quiet_start=clamp(Math.round(num(r.quiet_start, CM_DEFAULTS.quiet_start)), 0, 23);
  c.quiet_end=clamp(Math.round(num(r.quiet_end, CM_DEFAULTS.quiet_end)), 0, 23);
  c.max_discount_pct=clamp(num(r.max_discount_pct, 0), 0, 90);
  c.approval_above_pct=clamp(num(r.approval_above_pct, 0), 0, c.max_discount_pct);
  c.max_concessions=clamp(Math.round(num(r.max_concessions, CM_DEFAULTS.max_concessions)), 0, 5);
  c.hot_alert_amount=Math.max(0, num(r.hot_alert_amount, 0));
  const conc=Array.isArray(r.concessions)?r.concessions:CM_DEFAULT_CONCESSIONS;
  c.concessions=conc.map(x=>({kind:String(x?.kind||'addon').slice(0, 20), label:String(x?.label||'').trim().slice(0, 160)})).filter(x=>x.label).slice(0, 10);
  c.payment_links=!!r.payment_links;
  c.deposit_pct=clamp(num(r.deposit_pct, 0), 0, 100);
  c.template_name=String(r.template_name||'').trim().slice(0, 120);
  c.template_language=String(r.template_language||'en').trim().slice(0, 12)||'en';
  const msgs=r.messages&&typeof r.messages==='object'?r.messages:{};
  c.messages={}; for(const k of Object.keys(msgs)){ const t=String(msgs[k]||'').trim().slice(0, 600); if(t&&/^\d{1,2}$/.test(k)) c.messages[k]=t; }
  return c;
}

// ── Price detection ──────────────────────────────────────────────────────────────────────────────
// A currency marker next to a number: ₹12,500 · Rs. 12500 · INR 1.2 lakh · AED 3,400 · $99 · 12,500/-
const CUR='(?:₹|rs\\.?|inr|aed|sar|qar|omr|kwd|bhd|usd|us\\$|\\$|€|eur|£|gbp|dhs?|riyals?|dirhams?)';
const AMT='(\\d{1,3}(?:[,\\s]\\d{2,3})+|\\d+)(?:\\.(\\d{1,2}))?\\s*(lakhs?|lacs?|l\\b|k\\b|thousand|crores?|cr\\b)?';
const PRICE_RE=new RegExp(`(?:${CUR}\\s*${AMT})|(?:\\b${AMT}\\s*(?:${CUR}|/-|rupees|rupee))`, 'gi');

function toAmount(intPart, frac, unit){
  if(!intPart) return null;
  let n=Number(String(intPart).replace(/[,\s]/g, ''))+(frac?Number('0.'+frac):0);
  const u=String(unit||'').toLowerCase();
  if(/^(lakhs?|lacs?|l)$/.test(u)) n*=100000;
  else if(/^(k|thousand)$/.test(u)) n*=1000;
  else if(/^(crores?|cr)$/.test(u)) n*=10000000;
  return Number.isFinite(n)&&n>0?n:null;
}

// Every price in a text, in order: [{amount, raw, index}]
export function cmFindPrices(text){
  const t=String(text||'');
  const out=[];
  PRICE_RE.lastIndex=0;
  let m;
  while((m=PRICE_RE.exec(t))){
    const amount=m[1]!==undefined?toAmount(m[1], m[2], m[3]):toAmount(m[4], m[5], m[6]);
    if(amount!==null&&amount>=1) out.push({amount, raw:m[0].trim(), index:m.index});
  }
  return out;
}

const SOFT_RE=/\b(starting\s+(?:from|at)|starts?\s+(?:from|at)|from\s+just|onwards|upwards|as\s+low\s+as|price\s+range|range\s+(?:from|is)|depending\s+on|varies|approx(?:imately)?|around|roughly|per\s+(?:item|piece|kg|night|unit))\b|\b(?:₹|rs\.?|inr|aed|sar|\$)\s*[\d,]+\s*(?:-|–|to)\s*(?:₹|rs\.?|inr|aed|sar|\$)?\s*[\d,]+/i;
const FULL_RE=/\b(package|per\s+(?:person|head|pax|adult|couple)|for\s+your\s+(?:dates|trip|group|family|booking)|total|grand\s+total|final\s+(?:price|amount|cost)|all[-\s]inclusive|package\s+(?:price|cost)|net\s+(?:price|amount)|for\s+(?:all|the\s+whole|\d+\s+(?:people|persons|pax|adults|guests))|including\s+(?:taxes|gst|everything)|you\s+(?:pay|will\s+pay)|amount\s+payable|quotation|quote\s+(?:is|for))\b/i;

// What a bot reply means for closing: {mode:'full'|'soft', amount, raw} or null.
export function cmDetectReplyQuote(reply){
  const prices=cmFindPrices(reply);
  if(!prices.length) return null;
  const t=String(reply||'');
  // Full = a total / package / per-person price. A bare item price, a range, "starting from" or a
  // menu of prices is browsing: soft.
  const full=FULL_RE.test(t)&&!SOFT_RE.test(t)&&prices.length<3;
  const soft=!full;
  const pick=full?prices.reduce((a, b)=>(b.amount>a.amount?b:a)):prices[0];
  return {mode:soft?'soft':'full', amount:pick.amount, raw:pick.raw};
}

// Customer buying signals that go straight to full closing.
const INTENT_PAY_RE=/\b(how\s+(?:do\s+i|can\s+i|to|should\s+i)\s+(?:pay|book|confirm|transfer)|payment\s+(?:link|details|method|options?)|send\s+(?:me\s+)?(?:the\s+)?(?:payment\s+)?link|account\s+(?:number|details)|upi\s*(?:id)?|gpay|google\s*pay|phonepe|paytm|bank\s+details|ready\s+to\s+(?:pay|book)|want\s+to\s+(?:book|confirm|pay)|let'?s\s+(?:book|confirm|do\s+it)|book\s+(?:it|now|for\s+me)|confirm\s+(?:the\s+)?(?:booking|order|seats?)|block\s+(?:the\s+)?(?:seats?|rooms?|dates?)|advance\s+amount|deposit)\b/i;
const INTENT_NEGOTIATE_RE=/\b(final\s+price|best\s+price|last\s+price|lowest\s+price|any\s+(?:discount|offer)|discount|less\s+(?:price|amount)|reduce|cheaper|too\s+(?:costly|expensive|much)|expensive|negotiable|bargain|kuravu|kuraykk?|kam\s+(?:karo|kar\s+do|ho\s+sakta)|thoda\s+kam)\b/i;

export function cmDetectIntent(text){
  const t=String(text||'');
  if(INTENT_PAY_RE.test(t)) return 'pay';
  if(INTENT_NEGOTIATE_RE.test(t)) return 'negotiate';
  return null;
}

const NO_RE=/\b(not\s+interested|no\s+thanks?|no\s+thank\s+you|don'?t\s+(?:want|need)|cancel\s+(?:it|this)|drop\s+(?:it|this)|went\s+with\s+(?:another|someone|other)|already\s+(?:booked|bought)\s+(?:with|from|elsewhere)|booked\s+elsewhere|not\s+going\s+ahead|we\s+(?:will|'ll)\s+pass|stop\s+messag)/i;
const LATER_RE=/\b(later|next\s+(?:week|month)|after\s+(?:salary|payday|some\s+days)|will\s+(?:let\s+you\s+know|tell\s+you|inform|confirm\s+later|get\s+back)|let\s+me\s+(?:think|check|discuss|ask)|need\s+(?:to\s+)?(?:time|to\s+think|to\s+discuss|to\s+ask)|ask\s+(?:my\s+)?(?:husband|wife|family|parents|father|mother|dad|mom|boss|partner|brother|sister)|discuss\s+with|think\s+about\s+it|not\s+now|tomorrow|weekend)\b/i;
const FAMILY_RE=/\b(husband|wife|family|parents|father|mother|dad|mom|boss|partner|brother|sister|son|daughter|manager|team|spouse)\b/i;
const POSITIVE_RE=/\b(ok(?:ay)?|yes|yeah|yep|sure|fine|good|great|perfect|sounds\s+good|looks\s+good|interested|go\s+ahead|done|deal|agreed)\b/i;

// ── Stage machine on an inbound customer message ─────────────────────────────────────────────────
// Pure: given the current closing state and the customer's message (+ classifier output), returns
// the patch to apply. Never moves a closed (won/lost) state.
export function cmOnCustomerMessage({state, text, objection='', sentiment='', now=Date.now(), tz='Asia/Kolkata'}){
  if(!state||!CM_OPEN_STAGES.has(state.stage)) return null;
  const t=String(text||'');
  const patch={last_customer_at:new Date(now).toISOString(), followups_since_reply:0, next_due_at:null};
  const obj=String(objection||'').toLowerCase();
  if(NO_RE.test(t)){ patch.stage='lost'; patch.closed_reason='customer_declined'; patch.closed_at=patch.last_customer_at; return patch; }
  const intent=cmDetectIntent(t);
  if(intent==='pay'){ patch.stage=state.pay_link_url?'pay':'commit'; patch.blocker=''; if(state.mode!=='full') patch.mode='full'; return patch; }
  if(intent==='negotiate'||obj==='price'){ patch.stage='negotiate'; patch.blocker='price'; if(state.mode!=='full') patch.mode='full'; return patch; }
  if(LATER_RE.test(t)){
    const at=fpParseLater(t, now, tz);
    patch.stage='parked';
    patch.parked_until=new Date(at||now+3*D).toISOString();
    patch.blocker=FAMILY_RE.test(t)?'decision_maker':'timing';
    return patch;
  }
  if(obj&&obj!=='none'){ patch.stage='blocker'; patch.blocker=obj; return patch; }
  if(/frustrat|angry|negative/i.test(String(sentiment))){ patch.stage='blocker'; patch.blocker=patch.blocker||'unhappy'; return patch; }
  if(state.stage==='quoted') patch.stage=POSITIVE_RE.test(t)?'commit':'checkin';
  else if(state.stage==='parked') patch.stage='checkin';
  else if(state.stage==='checkin'&&POSITIVE_RE.test(t)) patch.stage='commit';
  else if(state.stage==='blocker'&&POSITIVE_RE.test(t)){ patch.stage='commit'; patch.blocker=''; }
  return patch;
}

// The lead's own Stage (leads table) says the deal is over?
export function cmLeadOutcome(lead){
  const s=String(lead?.Stage||'').toLowerCase().replace(/\s+/g, '_');
  if(String(lead?.OptOut||'')==='Yes'||lead?.OptOut===true) return {stage:'lost', reason:'opt_out'};
  if(WON_STAGES.has(s)) return {stage:'won', reason:'stage_'+s};
  if(LOST_STAGES.has(s)) return {stage:'lost', reason:'stage_'+s};
  return null;
}

// ── Entry ────────────────────────────────────────────────────────────────────────────────────────
// Decide whether an event starts or upgrades closing mode. Returns the new state fields or null.
// event: {kind:'proposal'|'reply'|'intent', mode?, amount?, item?, title?}
export function cmEntryFor({cfg, state, event, lead, now=Date.now()}){
  if(!cfg?.enabled||!event) return null;
  if(lead&&cmLeadOutcome(lead)) return null;
  if(lead&&(String(lead.Handover||'')==='Yes')) return null;
  let mode=event.kind==='reply'?event.mode:'full';
  if(event.kind==='intent'&&!cfg.intent_trigger) return null;
  if(mode==='soft'&&!cfg.soft_mode) return null;
  if(mode!=='full'&&mode!=='soft') return null;
  const open=state&&CM_OPEN_STAGES.has(state.stage);
  const iso=new Date(now).toISOString();
  const expires=cfg.quote_validity_days>0?new Date(now+cfg.quote_validity_days*D).toISOString():null;
  const quote={};
  if(event.amount>0) quote.quoted_amount=event.amount;
  if(event.item||event.title) quote.quoted_item=String(event.item||event.title).slice(0, 200);
  if(open){
    // A new quote/proposal restarts the ladder; a soft quote never downgrades a full one.
    const upgrade=state.mode==='soft'&&mode==='full';
    const newQuote=event.kind==='proposal'||(event.amount>0&&Number(event.amount)!==Number(state.quoted_amount));
    if(!upgrade&&!newQuote&&event.kind!=='intent') return null;
    if(event.kind==='intent'&&state.mode==='full') return null;
    return {
      ...quote, mode:upgrade||event.kind!=='reply'?'full':state.mode,
      stage:event.kind==='intent'?(event.intent==='negotiate'?'negotiate':'commit'):(newQuote?'quoted':state.stage),
      trigger:event.kind, quoted_at:newQuote?iso:state.quoted_at, quote_expires_at:newQuote?expires:state.quote_expires_at,
      followups_sent:newQuote?0:state.followups_sent, followups_since_reply:0, next_due_at:null, alert_due:upgrade||(mode==='full'&&!state.alerted_at)?1:0,
    };
  }
  return {
    ...quote, mode, stage:event.kind==='intent'?(event.intent==='negotiate'?'negotiate':'commit'):'quoted', trigger:event.kind,
    started_at:iso, quoted_at:iso, quote_expires_at:expires, followups_sent:0, followups_since_reply:0, concessions_json:'[]',
    blocker:event.kind==='intent'&&event.intent==='negotiate'?'price':'', closed_at:null, closed_reason:'', next_due_at:null, alert_due:mode==='full'?1:0,
  };
}

// Should the team be alerted about this lead entering full closing?
export function cmShouldAlert(cfg, state){
  if(!state||state.mode!=='full'||state.alerted_at) return false;
  if(cfg.hot_alert_always) return true;
  return cfg.hot_alert_amount>0&&Number(state.quoted_amount||0)>=cfg.hot_alert_amount;
}

// ── Follow-up decision ───────────────────────────────────────────────────────────────────────────
function localHour(ms, tz){
  try{ return Number(new Intl.DateTimeFormat('en-US', {timeZone:tz||'Asia/Kolkata', hour:'numeric', hourCycle:'h23'}).format(new Date(ms))); }
  catch(e){ return new Date(ms).getUTCHours(); }
}
// Move ms forward out of the quiet hours (checked in 30-minute steps, max a day).
export function cmOutOfQuiet(ms, cfg, tz){
  const qs=cfg.quiet_start, qe=cfg.quiet_end;
  if(qs===qe) return ms;
  const quiet=(h)=>qs>qe?(h>=qs||h<qe):(h>=qs&&h<qe);
  let t=ms;
  for(let i=0;i<48&&quiet(localHour(t, tz));i++) t+=30*MIN;
  return t;
}

const STEP_PURPOSE=['reaction', 'value', 'blocker', 'urgency', 'takeaway'];

// What should happen next for one lead. Pure.
// Returns {status, reason?, due_at?, step?, purpose?, kind?}
//   status: 'closed' | 'human' | 'stopped' | 'waiting' | 'due' | 'done'
//   kind:   'ladder' | 'unpaid_link' | 'link_resend' | 'parked'
export function cmDecide({state, cfg, lead=null, now=Date.now(), tz='Asia/Kolkata'}){
  if(!state) return {status:'stopped', reason:'no_state'};
  if(!CM_OPEN_STAGES.has(state.stage)) return {status:'closed', reason:state.stage};
  if(!cfg.enabled) return {status:'stopped', reason:'disabled'};
  const outcome=lead&&cmLeadOutcome(lead);
  if(outcome) return {status:'closed', reason:outcome.reason, close:outcome.stage};
  if(lead&&String(lead.Handover||'')==='Yes') return {status:'human', reason:'handover'};
  const sent=Number(state.followups_sent||0);
  if(sent>=cfg.max_messages) return {status:'done', reason:'cap_reached', close:'lost'};
  const at=(ms, extra)=>{ const due=cmOutOfQuiet(ms, cfg, tz); return {status:due<=now?'due':'waiting', due_at:new Date(due).toISOString(), ...extra}; };
  const lastSent=state.last_followup_at?Date.parse(state.last_followup_at):0;
  const lastCustomer=state.last_customer_at?Date.parse(state.last_customer_at):0;

  // Payment link paths take priority over the ladder.
  if(state.pay_link_url&&!state.pay_paid_at){
    const linkAt=Date.parse(state.pay_link_at||state.quoted_at||0)||0;
    const openedAt=state.pay_link_opened_at?Date.parse(state.pay_link_opened_at):0;
    const after=(ms)=>ms>lastSent&&ms>=lastCustomer;
    if(openedAt&&!state.unpaid_nudged_at&&after(openedAt)) return at(openedAt+cfg.unpaid_link_minutes*MIN, {kind:'unpaid_link', purpose:'payment_help'});
    if(!openedAt&&!state.link_resent_at&&linkAt&&after(linkAt)) return at(linkAt+cfg.link_unopened_hours*H, {kind:'link_resend', purpose:'payment_resend'});
  }

  if(state.stage==='parked'){
    const until=Date.parse(state.parked_until||0)||0;
    if(until&&(!lastSent||lastSent<until)) return at(until, {kind:'parked', purpose:'parked_return', step:sent+1});
  }

  const ladder=state.mode==='soft'?cfg.soft_ladder_hours:cfg.ladder_hours;
  const since=Number(state.followups_since_reply||0);
  if(since>=ladder.length) return {status:'done', reason:'ladder_exhausted', close:state.mode==='soft'?'expired':'lost'};
  const anchor=since===0?Math.max(lastCustomer, Date.parse(state.quoted_at||0)||0, Date.parse(state.last_bot_at||0)||0):lastSent;
  const gap=since===0?ladder[0]:(ladder[since]-ladder[since-1]);
  const purpose=state.mode==='soft'?'qualify':(STEP_PURPOSE[Math.min(since, STEP_PURPOSE.length-1)]);
  return at(anchor+Math.max(gap, 0.5)*H, {kind:'ladder', step:since+1, purpose});
}

// ── Prompt section ───────────────────────────────────────────────────────────────────────────────
const fmtAmt=(n, cur='')=>{ const v=Number(n||0); if(!v) return ''; return (cur?cur+' ':'')+v.toLocaleString('en-IN', {maximumFractionDigits:2}); };

export function cmFloorAmount(state, cfg){
  const q=Number(state?.quoted_amount||0);
  if(!q) return 0;
  return Math.round(q*(1-(cfg.max_discount_pct||0)/100)*100)/100;
}

function concessionsUsed(state){ try{ const a=JSON.parse(state?.concessions_json||'[]'); return Array.isArray(a)?a:[]; }catch(e){ return []; } }

const STAGE_GOAL={
  quoted:'The customer has just seen the price. Ask ONE short question that invites a reaction (does it fit what they had in mind?).',
  checkin:'Confirm the key details in one line (what, when, how many) and get a clear yes or the real doubt.',
  blocker:'Something is holding them back. Name it back to them in one line (label it), answer it with real facts only, then propose the next step.',
  negotiate:'They are pushing on price. First ask what they are comparing with or what budget they planned. Re-anchor on value. Only then offer ONE concession from the allowed list, always in exchange for something (confirm today, pay the deposit, fix the dates).',
  commit:'They are ready. Summarise in one line and ask for a clear yes to ONE concrete step (e.g. "Shall I block it and send the payment link?").',
  pay:'A payment link has been sent. Help them pay: answer payment questions, offer the split/deposit option if allowed, and ask them to reply once paid.',
  parked:'They asked for time. Respect it: answer what they ask, keep it light, and confirm when you will check back.',
};

export function cmPromptSection(state, cfg, {currency=''}={}){
  if(!state||!CM_OPEN_STAGES.has(state.stage)) return '';
  const lines=['', '── CLOSING MODE (this customer has a price in front of them) ──'];
  const q=fmtAmt(state.quoted_amount, currency);
  if(state.quoted_item||q) lines.push(`Current quote: ${[state.quoted_item, q].filter(Boolean).join(' — ')}.`);
  if(state.quote_expires_at) lines.push(`The quote is valid until ${String(state.quote_expires_at).slice(0, 10)}. You may mention this date; never invent another deadline.`);
  if(state.mode==='soft'){
    lines.push('SOFT CLOSING: they saw a starting/indicative price. Collect the missing facts (what exactly, dates, how many people, budget) one question at a time, then give the full price. Do not ask for payment yet.');
  }else{
    lines.push(`Goal now: ${STAGE_GOAL[state.stage]||STAGE_GOAL.checkin}`);
  }
  if(state.blocker) lines.push(`Known blocker: ${state.blocker}.${state.blocker==='decision_maker'?' Someone else decides too: ask what they will want to know and offer a short summary they can forward.':''}`);
  const used=concessionsUsed(state);
  const left=Math.max(0, cfg.max_concessions-used.length);
  if(cfg.max_discount_pct>0&&state.quoted_amount){
    lines.push(`Lowest price you may ever state: ${fmtAmt(cmFloorAmount(state, cfg), currency)}. Never go below it, never hint that more is possible.`);
  }else{
    lines.push('Never offer a cash discount or a lower price. If asked, explain the value and offer one of the allowed alternatives instead.');
  }
  if(left>0&&cfg.concessions.length){
    lines.push(`Allowed concessions (offer at most one per message, smallest first, only in exchange for a commitment; ${left} left): ${cfg.concessions.map(c=>c.label).join('; ')}.`);
  }else{
    lines.push('No more concessions are allowed on this deal. If they ask for more, say this is the best the team has approved and offer to connect them with a team member.');
  }
  if(used.length) lines.push(`Already offered: ${used.map(u=>u.label||u.kind).join('; ')}. Stay consistent with it.`);
  lines.push('Rules: keep replies short (WhatsApp). Answer their question first, then end with exactly ONE question or next step. Never invent prices, discounts, stock, seats or deadlines. No pressure, no guilt. If they say no, accept it politely.');
  return lines.join('\n');
}

const NEGOTIATE_WORDS_RE=/\b(discount|off\b|special|best|final|lowest|last\s+price|reduc|less|lower|cheaper|only\s+for\s+you|for\s+you|deal|can\s+do|bring\s+(?:it\s+)?down|offer|concession|adjust)/i;

// ── Reply guard ──────────────────────────────────────────────────────────────────────────────────
// Blocks a bot reply that states a price below the floor of the current quote (only when closing
// mode is open and the quote is known). Returns {ok:true} or {ok:false, reason, lowest}.
export function cmGuardReply(reply, state, cfg){
  if(!state||!CM_OPEN_STAGES.has(state.stage)) return {ok:true};
  const q=Number(state.quoted_amount||0);
  if(!q) return {ok:true};
  const floor=cmFloorAmount(state, cfg);
  const prices=cmFindPrices(reply);
  // Only amounts in the same ballpark as the quote are "the price" (a ₹5,000 deposit on a
  // ₹1.2 lakh quote is not a discount); anything between 50% of the quote and the floor is.
  // …and only when the sentence offers it as a lower price (discount wording), so naming a
  // cheaper alternative package is still allowed.
  const t=String(reply||'');
  const sentenceAt=(i)=>{ const a=Math.max(t.lastIndexOf('.', i-1), t.lastIndexOf('!', i-1), t.lastIndexOf('?', i-1), t.lastIndexOf('\n', i-1)); const m=/[.!?\n]/.exec(t.slice(i)); return t.slice(a+1, m?i+m.index:t.length); };
  const offending=prices.filter(p=>p.amount<floor-0.01&&p.amount>=q*0.5&&NEGOTIATE_WORDS_RE.test(sentenceAt(p.index)));
  if(!offending.length) return {ok:true};
  const lowest=Math.min(...offending.map(p=>p.amount));
  return {ok:false, reason:'below_floor', lowest, floor};
}

export const CM_GUARD_FALLBACK='Let me check the best I can do with the team and come back to you shortly.';

// Does the reply offer one of the concessions? Recorded so the bot stays consistent.
export function cmConcessionInReply(reply, cfg){
  const t=String(reply||'').toLowerCase();
  const hits=[];
  for(const c of cfg.concessions){
    const words=c.label.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>4);
    const need=Math.min(3, Math.max(2, Math.ceil(words.length*0.6)), words.length);
    if(words.length&&words.filter(w=>t.includes(w)).length>=need) hits.push(c);
  }
  if(/\b(discount|\d+\s*%\s*off|off\s+(?:the|your)\s+(?:price|total)|special\s+price|reduced?\s+(?:the\s+)?(?:price|to))\b/i.test(t)&&cmFindPrices(reply).length) hits.push({kind:'discount', label:'Price discount'});
  return hits;
}

// ── Follow-up wording ────────────────────────────────────────────────────────────────────────────
const FIXED={
  reaction:'Hi {name}, did you get a chance to look at the {item}? Happy to answer any questions.',
  value:'Hi {name}, sharing a quick note on what is included in the {item}, in case it helps you decide. Anything you would like me to check?',
  blocker:'Hi {name}, is it the dates, the budget or something else that is holding you back? Happy to adjust where we can.',
  urgency:'Hi {name}, just a heads-up: the price I shared is valid until {expiry}. Shall I hold it for you?',
  takeaway:'Hi {name}, should I keep this open for you or close it for now? Either is fine, just let me know.',
  qualify:'Hi {name}, any questions about the {item}? Happy to help you pick the right option and share the exact price.',
  parked_return:'Hi {name}, checking back as promised about the {item}. Did you get a chance to decide?',
  payment_help:'Hi {name}, I saw the payment page was opened. Any issue with the payment? I can share another option if it helps.',
  payment_resend:'Hi {name}, sharing the payment link again in case it got buried: {link}',
};

export function cmFixedMessage(purpose, state, lead, cfg, stepNo){
  const custom=stepNo&&cfg.messages?.[String(stepNo)];
  let t=custom||FIXED[purpose]||FIXED.reaction;
  if(purpose==='urgency'&&!state.quote_expires_at) t=FIXED.blocker;
  const first=String(lead?.Name||'').trim().split(/\s+/)[0]||'';
  return t
    .replace(/\{name\}/g, first||'there').replace(/Hi there,/, 'Hi,')
    .replace(/\{item\}/g, state.quoted_item||'quote')
    .replace(/\{expiry\}/g, String(state.quote_expires_at||'').slice(0, 10))
    .replace(/\{link\}/g, state.pay_link_url||'')
    .trim();
}

export function cmFollowupPrompt(purpose, state, lead, cfg, {business='', history='', currency=''}={}){
  const goals={
    reaction:'Ask for their reaction to the quote in one friendly line.',
    value:'Share ONE concrete thing that makes the offer worth it (from the conversation or the quote), then ask if they have questions.',
    blocker:'Gently ask what is holding them back (dates, budget, family, something else) and offer to adjust.',
    urgency:state.quote_expires_at?`Mention, honestly, that the quote is valid until ${String(state.quote_expires_at).slice(0, 10)} and offer to hold it.`:'Ask what is holding them back and offer to adjust.',
    takeaway:'Ask politely whether to keep this open or close it for now. Make "no" an easy answer.',
    qualify:'Ask for the one missing detail needed to give the exact price or to order (dates, how many, size or which option).',
    parked_return:'They asked for time; check back as promised, lightly.',
    payment_help:'They opened the payment page but did not pay. Ask if there was any issue and offer help or another way to pay.',
    payment_resend:'Resend the payment link with one short line.',
  };
  const sys=[
    `You write ONE short WhatsApp follow-up message (1-2 sentences) for ${business||'the business'} to a customer who has a quote and has not replied.`,
    `Goal: ${goals[purpose]||goals.reaction}`,
    `Quote: ${[state.quoted_item, fmtAmt(state.quoted_amount, currency)].filter(Boolean).join(' — ')||'(see conversation)'}.`,
    state.blocker?`Known blocker: ${state.blocker}.`:'',
    'Never invent prices, discounts, deadlines, stock or seats. No pressure, no guilt. Use the customer\'s language from the conversation. Return ONLY the message text.',
    purpose==='payment_resend'&&state.pay_link_url?`Include this link exactly: ${state.pay_link_url}`:'',
  ].filter(Boolean).join('\n');
  const user=`Customer name: ${lead?.Name||'(unknown)'}\nRecent conversation:\n${history||'(none)'}`;
  return {sys, user};
}

// A generated follow-up is usable only if it passes the floor guard and keeps a required link.
export function cmCheckFollowup(text, purpose, state, cfg){
  const t=String(text||'').trim();
  if(t.length<6||t.length>700) return false;
  if(!cmGuardReply(t, state, cfg).ok) return false;
  if(purpose==='payment_resend'&&state.pay_link_url&&!t.includes(state.pay_link_url)) return false;
  return true;
}

// ══ Storage ═══════════════════════════════════════════════════════════════════════════════════════
const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS closing_settings (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, enabled_at TEXT, config TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT, sweep_lock_until TEXT, last_run_at TEXT, last_result TEXT)`,
  `CREATE TABLE IF NOT EXISTS closing_leads (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, mode TEXT NOT NULL DEFAULT 'full', stage TEXT NOT NULL DEFAULT 'quoted',
    trigger TEXT, quoted_amount REAL, quoted_item TEXT, currency TEXT, quoted_at TEXT, quote_expires_at TEXT, started_at TEXT,
    blocker TEXT, parked_until TEXT, followups_sent INTEGER NOT NULL DEFAULT 0, followups_since_reply INTEGER NOT NULL DEFAULT 0, last_followup_at TEXT,
    last_customer_at TEXT, last_bot_at TEXT, concessions_json TEXT NOT NULL DEFAULT '[]',
    pay_link_id TEXT, pay_link_url TEXT, pay_token TEXT, pay_amount REAL, pay_link_at TEXT, pay_link_opened_at TEXT, pay_paid_at TEXT, unpaid_nudged_at TEXT, link_resent_at TEXT,
    alerted_at TEXT, closed_at TEXT, closed_reason TEXT, next_due_at TEXT, updated_at TEXT, PRIMARY KEY (client_id, lead_id))`,
  `CREATE INDEX IF NOT EXISTS idx_closing_leads_open ON closing_leads (client_id, stage, next_due_at)`,
  `CREATE INDEX IF NOT EXISTS idx_closing_leads_token ON closing_leads (pay_token)`,
  `CREATE TABLE IF NOT EXISTS closing_events (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_closing_events_lead ON closing_events (client_id, lead_id, at)`,
];
const _schemaDone=new WeakMap();
export async function cmEnsureSchema(env){
  if(!env?.DB) return false;
  if(_schemaDone.get(env.DB)) return true;
  try{ for(const q of SCHEMA) await env.DB.prepare(q).run(); _schemaDone.set(env.DB, true); return true; }
  catch(e){ console.error('[closing] schema', e.message); return false; }
}

const LEAD_COLS=['mode', 'stage', 'trigger', 'quoted_amount', 'quoted_item', 'currency', 'quoted_at', 'quote_expires_at', 'started_at', 'blocker', 'parked_until',
  'followups_sent', 'followups_since_reply', 'last_followup_at', 'last_customer_at', 'last_bot_at', 'concessions_json', 'pay_link_id', 'pay_link_url', 'pay_token',
  'pay_amount', 'pay_link_at', 'pay_link_opened_at', 'pay_paid_at', 'unpaid_nudged_at', 'link_resent_at', 'alerted_at', 'closed_at', 'closed_reason', 'next_due_at'];

// Per-isolate settings cache: the engine reads it on every inbound message.
const _settingsCache=new Map();
const SETTINGS_TTL=30000;

export async function cmGetSettings(env, cid, {fresh=false}={}){
  const k=Number(cid);
  const hit=_settingsCache.get(k);
  if(!fresh&&hit&&Date.now()-hit.at<SETTINGS_TTL) return hit.v;
  if(!await cmEnsureSchema(env)) return {enabled:false, cfg:cmConfig({}), row:null};
  const row=await env.DB.prepare('SELECT * FROM closing_settings WHERE client_id=?').bind(k).first().catch(()=>null);
  const v={enabled:!!row?.enabled, enabled_at:row?.enabled_at||null, cfg:{...cmConfig(row?.config||'{}'), enabled:!!row?.enabled}, row};
  _settingsCache.set(k, {at:Date.now(), v});
  return v;
}

export async function cmSaveSettings(env, cid, {enabled, config}={}){
  await cmEnsureSchema(env);
  const cur=await cmGetSettings(env, cid, {fresh:true});
  const on=enabled===undefined?cur.enabled:!!enabled;
  const {enabled:_e, ...rest}=cur.cfg;
  const merged={...rest, ...(config&&typeof config==='object'?config:{})};
  delete merged.enabled;
  const clean=cmConfig({...merged, enabled:on});
  const {enabled:_x, ...store}=clean;
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO closing_settings (client_id, enabled, enabled_at, config, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(client_id) DO UPDATE SET enabled=excluded.enabled, enabled_at=CASE WHEN excluded.enabled=1 AND closing_settings.enabled=0 THEN excluded.enabled_at ELSE closing_settings.enabled_at END,
    config=excluded.config, updated_at=excluded.updated_at`).bind(Number(cid), on?1:0, on?now:(cur.enabled_at||null), JSON.stringify(store), now).run();
  _settingsCache.delete(Number(cid));
  return cmGetSettings(env, cid, {fresh:true});
}

export async function cmGetLeadState(env, cid, leadId){
  if(!leadId||!await cmEnsureSchema(env)) return null;
  return await env.DB.prepare('SELECT * FROM closing_leads WHERE client_id=? AND lead_id=?').bind(Number(cid), Number(leadId)).first().catch(()=>null);
}

async function saveLeadState(env, cid, leadId, fields){
  const keys=Object.keys(fields).filter(k=>LEAD_COLS.includes(k));
  const now=new Date().toISOString();
  const cols=['client_id', 'lead_id', ...keys, 'updated_at'];
  const vals=[Number(cid), Number(leadId), ...keys.map(k=>fields[k]===undefined?null:fields[k]), now];
  const upd=[...keys, 'updated_at'].map(k=>`${k}=excluded.${k}`).join(', ');
  await env.DB.prepare(`INSERT INTO closing_leads (${cols.join(', ')}) VALUES (${cols.map(()=>'?').join(',')}) ON CONFLICT(client_id, lead_id) DO UPDATE SET ${upd}`).bind(...vals).run();
}

async function logEvent(env, cid, leadId, kind, detail){
  try{
    await env.DB.prepare('INSERT INTO closing_events (client_id, lead_id, at, kind, detail) VALUES (?,?,?,?,?)')
      .bind(Number(cid), Number(leadId), new Date().toISOString(), String(kind).slice(0, 40), detail==null?null:String(typeof detail==='string'?detail:JSON.stringify(detail)).slice(0, 1000)).run();
  }catch(e){ /* the log never blocks a turn */ }
}

// The leads table mirror (ClosingMode / ClosingStage): other senders that only see the lead row —
// the classic cron, the Smart Follow-ups DO, Follow-up V3, backend/recovery.js — skip on it, and
// the lead card shows it.
export const CM_LEAD_FIELDS=['ClosingMode', 'ClosingStage'];
export function cmLeadInClosing(lead){
  const m=String(lead?.ClosingMode||'').toLowerCase();
  return m==='full'||m==='soft';
}
function mirrorFor(state){
  const open=state&&CM_OPEN_STAGES.has(state.stage);
  return {ClosingMode:open?state.mode:'', ClosingStage:state?.stage||''};
}
async function mirror(env, deps, leadId, state, prevMirror){
  const m=mirrorFor(state);
  if(prevMirror&&String(prevMirror.ClosingMode||'')===m.ClosingMode&&String(prevMirror.ClosingStage||'')===m.ClosingStage) return;
  try{ await deps.patchLead(env, leadId, m); }catch(e){ await deps.reportOpsError?.(env, 'closing mirror', e, {leadId}).catch(()=>{}); }
}

// Apply fields to a state, persist, mirror and log. Returns the merged state.
async function applyState(env, deps, cid, leadId, prev, fields, {event, lead}={}){
  const next={...(prev||{}), ...fields};
  await saveLeadState(env, cid, leadId, fields);
  const prevMirror=lead?{ClosingMode:lead.ClosingMode, ClosingStage:lead.ClosingStage}:mirrorFor(prev);
  await mirror(env, deps, leadId, next, prevMirror);
  if(event) await logEvent(env, cid, leadId, event.kind, event.detail);
  return next;
}

function clientTz(c){
  try{ const b=typeof c?.bot_config==='string'?JSON.parse(c.bot_config||'{}'):(c?.bot_config||{}); return b?.timezone||'Asia/Kolkata'; }catch(e){ return 'Asia/Kolkata'; }
}
const convIdOf=(lead)=>lead?.ConversationID||lead?.conv_id||lead?.ConversationId||lead?.chatwoot_conv_id||'';

// ══ Engine hooks (worker.js handleEngineWebhook) ══════════════════════════════════════════════════
// 1. cmEngineLoad — right after the lead state is loaded. null when the account has it off.
// force: 🎚️ Bot mode = Closer — closing is on for this account even if its switch was never saved.
export async function cmEngineLoad(env, cid, leadId, {force=false}={}){
  const s=await cmGetSettings(env, cid);
  if(!s.enabled && !force) return null;
  const state=leadId?await cmGetLeadState(env, cid, leadId):null;
  return {cid:Number(cid), cfg:{...s.cfg, enabled:true}, state, prev:state?{...state}:null, patch:{}, events:[], payIntent:false, guardBlocked:null};
}

// 2. cmEngineCustomerTurn — after classification, before the reply is written: moves the stage
// from what the customer said, so this turn's prompt already works toward the right goal.
export function cmEngineCustomerTurn(ctx, {text, cls, lead, tz, now=Date.now()}={}){
  if(!ctx) return;
  const intent=cmDetectIntent(text);
  ctx.payIntent=intent==='pay';
  const open=ctx.state&&CM_OPEN_STAGES.has(ctx.state.stage);
  if(open){
    const p=cmOnCustomerMessage({state:ctx.state, text, objection:cls?.objectionCategory||'', sentiment:cls?.sentiment||'', now, tz});
    if(p){ Object.assign(ctx.patch, p); ctx.state={...ctx.state, ...p}; if(p.stage&&p.stage!==ctx.prev?.stage) ctx.events.push({kind:'stage', detail:{from:ctx.prev?.stage, to:p.stage, by:'customer'}}); }
    if(p&&(p.stage==='lost')) ctx.payIntent=false;
  }
  if(intent&&(!open||ctx.state.mode!=='full')){
    const e=cmEntryFor({cfg:ctx.cfg, state:ctx.state, event:{kind:'intent', intent}, lead, now});
    if(e){ Object.assign(ctx.patch, e); ctx.state={...(ctx.state||{}), ...e}; ctx.events.push({kind:'enter', detail:{trigger:'intent', intent, mode:e.mode}}); }
  }
}

// 3. cmEnginePromptBlock — appended to the reply prompts (FAQ + objection).
export function cmEnginePromptBlock(ctx, {currency=''}={}){
  if(!ctx?.state) return '';
  return cmPromptSection(ctx.state, ctx.cfg, {currency});
}

// 4. cmEngineGuard — on the final reply text, before it is sent.
export function cmEngineGuard(ctx, reply){
  if(!ctx?.state||!reply) return {reply, blocked:false};
  const g=cmGuardReply(reply, ctx.state, ctx.cfg);
  if(g.ok) return {reply, blocked:false};
  ctx.guardBlocked={lowest:g.lowest, floor:g.floor, draft:String(reply).slice(0, 300)};
  ctx.events.push({kind:'guard_blocked', detail:ctx.guardBlocked});
  return {reply:CM_GUARD_FALLBACK, blocked:true};
}

// 5. cmEngineAfterTurn — after the lead is saved. Detects the bot's own quote, records offered
// concessions, persists everything, alerts the team, and sends the payment link when asked.
export async function cmEngineAfterTurn(env, deps, ctx, {c, leadId, lead, sentText, convId, now=Date.now()}={}){
  if(!ctx||!leadId) return null;
  try{
    const cid=ctx.cid;
    const iso=new Date(now).toISOString();
    if(sentText){
      const q=cmDetectReplyQuote(sentText);
      if(q){
        const e=cmEntryFor({cfg:ctx.cfg, state:ctx.state, event:{kind:'reply', mode:q.mode, amount:q.amount, item:lead?.InterestedProduct||''}, lead, now});
        if(e){
          if(!e.currency) e.currency=lead?.DealCurrency||c?.deal_currency||'';
          Object.assign(ctx.patch, e); ctx.state={...(ctx.state||{}), ...e};
          ctx.events.push({kind:ctx.prev&&CM_OPEN_STAGES.has(ctx.prev.stage)?'requote':'enter', detail:{trigger:'reply', mode:e.mode, amount:q.amount, raw:q.raw}});
        }
      }
      if(ctx.state&&CM_OPEN_STAGES.has(ctx.state.stage)){
        ctx.patch.last_bot_at=iso;
        const offered=cmConcessionInReply(sentText, ctx.cfg);
        if(offered.length){
          const used=concessionsUsed(ctx.state);
          const add=offered.filter(o=>!used.some(u=>u.label===o.label)).map(o=>({...o, at:iso}));
          if(add.length){ ctx.patch.concessions_json=JSON.stringify([...used, ...add].slice(-10)); ctx.events.push({kind:'concession', detail:add}); }
        }
      }
    }
    if(!Object.keys(ctx.patch).length&&!ctx.events.length) return ctx.state;
    if(!ctx.state) return null;
    let state=await applyState(env, deps, cid, leadId, ctx.prev, ctx.patch, {lead});
    for(const ev of ctx.events) await logEvent(env, cid, leadId, ev.kind, ev.detail);
    // Team alert: big quote / every full closing start, or a blocked below-floor reply.
    if(ctx.guardBlocked&&deps.alert) await deps.alert(env, c, leadId, lead, 'closing_floor', `asked below the lowest price (${ctx.guardBlocked.lowest})`).catch(()=>{});
    if(cmShouldAlert(ctx.cfg, state)&&deps.alert){
      const r=await deps.alert(env, c, leadId, lead, 'closing', [state.quoted_item, state.quoted_amount?fmtAmt(state.quoted_amount, state.currency):''].filter(Boolean).join(' — ')).catch(()=>null);
      state=await applyState(env, deps, cid, leadId, state, {alerted_at:iso});
      if(r) await logEvent(env, cid, leadId, 'alert', r);
    }
    // Payment link on "how do I pay?" — once per quote, only when switched on and Razorpay is connected.
    if(ctx.payIntent&&ctx.cfg.payment_links&&CM_OPEN_STAGES.has(state.stage)&&!state.pay_paid_at&&state.quoted_amount>0){
      const link=await cmEnsurePayLink(env, deps, c, leadId, lead, state).catch(e=>({error:e.message}));
      if(link?.url&&!link.error){
        state=link.state;
        if(!link.existing||!link.state.pay_link_opened_at){
          const conv=convId||convIdOf(lead);
          const amt=fmtAmt(state.pay_amount, state.currency);
          const msg=`Here is your secure payment link${amt?` for ${amt}`:''}: ${link.url}\nPlease reply here once it's done 🙏`;
          if(conv&&deps.sendText){ const r=await deps.sendText(c, conv, msg); await logEvent(env, cid, leadId, 'pay_link_sent', {ok:!!r?.ok, url:link.url}); }
        }
      }else if(link?.error) await logEvent(env, cid, leadId, 'pay_link_error', link.error);
    }
    return state;
  }catch(e){
    await deps.reportOpsError?.(env, 'closing after-turn', e, {clientId:ctx.cid, leadId}).catch(()=>{});
    return null;
  }
}

// ══ Proposal hook (worker.js pcMarkProposalSent) ══════════════════════════════════════════════════
export async function cmOnProposal(env, deps, c, lead, {total=0, title='', currency=''}={}){
  try{
    const cid=Number(c?.Id);
    const s=await cmGetSettings(env, cid);
    const mode=bpBotMode(c);
    if(mode==='receptionist'||!(s.enabled||mode==='closer')||!lead?.Id) return null;
    const prev=await cmGetLeadState(env, cid, lead.Id);
    const e=cmEntryFor({cfg:{...s.cfg, enabled:true}, state:prev, event:{kind:'proposal', amount:Number(total)||0, title}, lead});
    if(!e) return prev;
    if(currency) e.currency=currency;
    let state=await applyState(env, deps, cid, lead.Id, prev, e, {lead, event:{kind:prev&&CM_OPEN_STAGES.has(prev.stage)?'requote':'enter', detail:{trigger:'proposal', amount:total, title}}});
    if(cmShouldAlert(s.cfg, state)&&deps.alert){
      await deps.alert(env, c, lead.Id, lead, 'closing', [title, total?fmtAmt(total, currency):''].filter(Boolean).join(' — ')).catch(()=>null);
      state=await applyState(env, deps, cid, lead.Id, state, {alerted_at:new Date().toISOString()});
    }
    return state;
  }catch(e){ await deps.reportOpsError?.(env, 'closing proposal', e, {clientId:c?.Id, leadId:lead?.Id}).catch(()=>{}); return null; }
}

// ══ Payment links (Razorpay, the account's own keys in fp_config) ═════════════════════════════════
function randToken(){
  const a=new Uint8Array(16); crypto.getRandomValues(a);
  return Array.from(a, b=>b.toString(16).padStart(2, '0')).join('');
}
export function cmPayAmount(state, cfg){
  const q=Number(state?.quoted_amount||0);
  if(!q) return 0;
  return cfg.deposit_pct>0&&cfg.deposit_pct<100?Math.round(q*cfg.deposit_pct)/100:q;
}

export async function cmEnsurePayLink(env, deps, c, leadId, lead, state, {force=false}={}){
  const cid=Number(c.Id);
  const s=await cmGetSettings(env, cid);
  const amount=cmPayAmount(state, s.cfg);
  if(!amount) throw new Error('No quoted amount for this lead yet');
  const base=deps.publicBase(env);
  if(state.pay_link_url&&state.pay_token&&!force&&Math.abs(Number(state.pay_amount||0)-amount)<0.01){
    return {url:`${base}/c/pay/${state.pay_token}`, existing:true, state};
  }
  const keys=await env.DB.prepare('SELECT razorpay_key_id, razorpay_key_secret FROM fp_config WHERE client_id=?').bind(cid).first().catch(()=>null);
  if(!keys?.razorpay_key_id||!keys?.razorpay_key_secret) throw new Error('Razorpay is not connected (Financial Planning → Settings)');
  const currency=String(state.currency||c.deal_currency||'INR').toUpperCase().replace(/[^A-Z]/g, '')||'INR';
  const digits=String(lead?.Phone||'').replace(/\D/g, '');
  const body={amount:Math.round(amount*100), currency:currency.length===3?currency:'INR', accept_partial:false, reference_id:`cm-${cid}-${leadId}-${Date.now().toString(36)}`,
    description:String(state.quoted_item||c.client_name||'Booking').slice(0, 200),
    customer:{name:String(lead?.Name||'').slice(0, 80), ...(digits?{contact:'+'+digits}:{})}, notify:{sms:false, email:false}, reminder_enable:false,
    ...(state.quote_expires_at&&Date.parse(state.quote_expires_at)>Date.now()+20*MIN?{expire_by:Math.floor(Date.parse(state.quote_expires_at)/1000)}:{}),
    notes:{cm_lead_id:String(leadId), cm_client_id:String(cid)}};
  const r=await fetch('https://api.razorpay.com/v1/payment_links', {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Basic '+btoa(`${keys.razorpay_key_id}:${keys.razorpay_key_secret}`)}, body:JSON.stringify(body)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok||!data.short_url) throw new Error(data?.error?.description||`Razorpay HTTP ${r.status}`);
  const token=randToken();
  const iso=new Date().toISOString();
  const next=await applyState(env, deps, cid, leadId, state, {pay_link_id:data.id, pay_link_url:data.short_url, pay_token:token, pay_amount:amount, pay_link_at:iso,
    pay_link_opened_at:null, unpaid_nudged_at:null, link_resent_at:null, stage:'pay'}, {lead, event:{kind:'pay_link', detail:{amount, id:data.id}}});
  return {url:`${base}/c/pay/${token}`, existing:false, state:next};
}

// Public tracked redirect: /c/pay/<token> → notes the first open, then sends them to Razorpay.
export async function cmHandlePayRedirect(env, token){
  const t=String(token||'').replace(/[^a-f0-9]/g, '');
  if(t.length!==32||!await cmEnsureSchema(env)) return new Response('Link not found', {status:404});
  const row=await env.DB.prepare('SELECT client_id, lead_id, pay_link_url, pay_link_opened_at FROM closing_leads WHERE pay_token=?').bind(t).first().catch(()=>null);
  if(!row?.pay_link_url) return new Response('Link not found', {status:404});
  if(!row.pay_link_opened_at){
    await env.DB.prepare('UPDATE closing_leads SET pay_link_opened_at=?, updated_at=? WHERE client_id=? AND lead_id=?').bind(new Date().toISOString(), new Date().toISOString(), row.client_id, row.lead_id).run().catch(()=>{});
    await logEvent(env, row.client_id, row.lead_id, 'pay_link_opened', null);
  }
  return Response.redirect(row.pay_link_url, 302);
}

// worker.js handleRazorpayWebhook: payment_link.paid with our notes → won.
export async function cmOnPaymentPaid(env, deps, clientId, notes, {amount=0, paymentId=''}={}){
  const leadId=Number(notes?.cm_lead_id);
  if(!leadId||String(notes?.cm_client_id)!==String(clientId)) return false;
  const state=await cmGetLeadState(env, clientId, leadId);
  if(!state) return false;
  if(state.pay_paid_at) return true;
  const iso=new Date().toISOString();
  let lead=await deps.getLead?.(env, leadId).catch(()=>null);
  if(lead&&String(lead.ClientId)!==String(clientId)) lead=null;
  await applyState(env, deps, clientId, leadId, state, {pay_paid_at:iso, stage:'won', closed_at:iso, closed_reason:'paid', next_due_at:null},
    {lead, event:{kind:'paid', detail:{amount, paymentId}}});
  if(lead&&deps.markWon) await deps.markWon(env, clientId, lead, {amount:Number(state.quoted_amount)||amount}).catch(e=>deps.reportOpsError?.(env, 'closing mark won', e, {clientId, leadId}));
  return true;
}

// ══ Follow-up sweep (cron, every 15 minutes) ══════════════════════════════════════════════════════
function lastCustomerMs(lead, state){
  return Math.max(Date.parse(lead?.LastCustomerMsgAt||0)||0, Date.parse(state?.last_customer_at||0)||0);
}
const WINDOW_MS=23.5*H;

async function writeFollowup(env, deps, c, lead, state, cfg, decision){
  const stepNo=decision.step||0;
  const fixed=cmFixedMessage(decision.purpose, state, lead, cfg, decision.kind==='ladder'?stepNo:0);
  if(!cfg.ai_followups||!deps.ai||(decision.kind==='ladder'&&cfg.messages?.[String(stepNo)])) return fixed;
  let hist=[];
  try{ hist=JSON.parse(lead?.ConvHistory||'[]'); }catch(e){}
  const history=(Array.isArray(hist)?hist:[]).slice(-8).map(m=>`${m.role}: ${String(m.content||'').slice(0, 300)}`).join('\n');
  const {sys, user}=cmFollowupPrompt(decision.purpose, state, lead, cfg, {business:c.client_name||'', history, currency:state.currency||''});
  const out=await deps.ai(env, c, sys, user, {maxTokens:200}).catch(()=>null);
  const text=String(out||'').trim().replace(/^["']|["']$/g, '');
  return cmCheckFollowup(text, decision.purpose, state, cfg)?text:fixed;
}

export async function cmProcessClient(env, deps, c, settings, {now=Date.now(), leadId=null}={}){
  const cid=Number(c.Id), cfg=settings.cfg, tz=clientTz(c);
  const out={checked:0, sent:0, closed:0, skipped:0, errors:0};
  const q=leadId
    ?env.DB.prepare(`SELECT * FROM closing_leads WHERE client_id=? AND lead_id=?`).bind(cid, Number(leadId))
    :env.DB.prepare(`SELECT * FROM closing_leads WHERE client_id=? AND stage IN ('quoted','checkin','blocker','negotiate','commit','pay','parked') AND (next_due_at IS NULL OR next_due_at<=?) ORDER BY next_due_at LIMIT 200`).bind(cid, new Date(now).toISOString());
  const {results}=await q.all();
  for(const state of results||[]){
    out.checked++;
    try{
      const lead=await deps.getLead(env, state.lead_id);
      if(!lead||String(lead.ClientId)!==String(cid)){ await applyState(env, deps, cid, state.lead_id, state, {stage:'lost', closed_at:new Date(now).toISOString(), closed_reason:lead?'lead_moved':'lead_deleted', next_due_at:null}); out.closed++; continue; }
      const d=cmDecide({state, cfg, lead, now, tz});
      if(d.status==='closed'||d.status==='done'){
        const to=d.close==='won'?'won':'lost';
        const reason=d.close==='expired'?'soft_expired':d.reason; // soft closing that never got a full quote: not a lost deal
        await applyState(env, deps, cid, state.lead_id, state, {stage:to, closed_at:new Date(now).toISOString(), closed_reason:reason, next_due_at:null}, {lead, event:{kind:'close', detail:{to, reason}}});
        out.closed++; continue;
      }
      if(d.status==='human'||d.status==='stopped'){
        // Re-check in an hour (handover can end); nothing is sent meanwhile.
        await saveLeadState(env, cid, state.lead_id, {next_due_at:new Date(now+H).toISOString()}); out.skipped++; continue;
      }
      if(d.status==='waiting'){ await saveLeadState(env, cid, state.lead_id, {next_due_at:d.due_at}); continue; }
      // Due: send inside the 24h window as a normal message, else the approved template, else skip the step.
      const iso=new Date(now).toISOString();
      const inWindow=now-lastCustomerMs(lead, state)<WINDOW_MS;
      const conv=convIdOf(lead);
      const stepFields=d.kind==='unpaid_link'?{unpaid_nudged_at:iso}:d.kind==='link_resend'?{link_resent_at:iso}
        :{followups_since_reply:Number(state.followups_since_reply||0)+1, ...(d.kind==='parked'?{stage:'checkin', parked_until:null}:{})};
      let sent=null;
      if(inWindow&&conv){
        const text=await writeFollowup(env, deps, c, lead, state, cfg, d);
        const r=await deps.sendText(c, conv, text);
        sent=r?.ok?{via:'session', text}:null;
        if(!r?.ok) await logEvent(env, cid, state.lead_id, 'send_failed', r?.error||r?.status||'send failed');
      }else if(cfg.template_name&&deps.sendTemplate){
        const r=await deps.sendTemplate(env, c, lead, {template_name:cfg.template_name, template_language:cfg.template_language, purpose:d.purpose}).catch(e=>({ok:false, error:e.message}));
        sent=r?.ok!==false?{via:'template', text:cfg.template_name}:null;
        if(!sent) await logEvent(env, cid, state.lead_id, 'send_failed', r?.error||'template failed');
      }
      if(sent){
        await applyState(env, deps, cid, state.lead_id, state, {...stepFields, followups_sent:Number(state.followups_sent||0)+1, last_followup_at:iso, next_due_at:null},
          {lead, event:{kind:'followup', detail:{kind:d.kind, purpose:d.purpose, step:d.step||null, via:sent.via, text:String(sent.text).slice(0, 300)}}});
        out.sent++;
      }else{
        // Couldn't send (outside 24h with no template, or a failed send): this step is skipped so
        // the ladder moves on instead of retrying every 15 minutes.
        await applyState(env, deps, cid, state.lead_id, state, {...stepFields, last_followup_at:iso, next_due_at:null},
          {lead, event:{kind:'followup_skipped', detail:{kind:d.kind, purpose:d.purpose, why:inWindow?'send_failed':'outside_24h_no_template'}}});
        out.skipped++;
      }
    }catch(e){ out.errors++; await deps.reportOpsError?.(env, 'closing sweep lead', e, {clientId:cid, leadId:state.lead_id}).catch(()=>{}); }
  }
  return out;
}

export async function cmRunForAllClients(env, deps, {now=Date.now()}={}){
  if(!await cmEnsureSchema(env)) return;
  const {results}=await env.DB.prepare('SELECT client_id FROM closing_settings WHERE enabled=1').all().catch(()=>({results:[]}));
  for(const row of results||[]){
    const cid=row.client_id;
    try{
      // A sweep lock so two overlapping cron runs never double-send.
      const until=new Date(now+10*MIN).toISOString();
      const lock=await env.DB.prepare('UPDATE closing_settings SET sweep_lock_until=? WHERE client_id=? AND (sweep_lock_until IS NULL OR sweep_lock_until<?)').bind(until, cid, new Date(now).toISOString()).run();
      if(!Number(lock?.meta?.changes)) continue;
      try{
        const c=await deps.getClientById(env, cid);
        if(!c||c.active==='No') continue;
        // 🎚️ Bot mode = Receptionist: no closing follow-ups.
        if(bpBotMode(c)==='receptionist') continue;
        const s=await cmGetSettings(env, cid, {fresh:true});
        if(!s.enabled) continue;
        const res=await cmProcessClient(env, deps, c, s, {now});
        await env.DB.prepare('UPDATE closing_settings SET last_run_at=?, last_result=? WHERE client_id=?').bind(new Date(now).toISOString(), JSON.stringify(res), cid).run();
      }finally{
        await env.DB.prepare('UPDATE closing_settings SET sweep_lock_until=NULL WHERE client_id=?').bind(cid).run().catch(()=>{});
      }
    }catch(e){ await deps.reportOpsError?.(env, 'closing sweep', e, {clientId:cid}).catch(()=>{}); }
  }
}

// ══ Dashboard routes (/closing/*) ═════════════════════════════════════════════════════════════════
export function cmPipelineSummary(rows, {now=Date.now(), days=30}={}){
  const counts=Object.fromEntries(CM_STAGES.map(s=>[s, 0]));
  const since=now-days*D;
  const blockers={};
  let won=0, lost=0, wonValue=0, openValue=0, toPayMs=[];
  for(const r of rows){
    const closedMs=Date.parse(r.closed_at||0)||0;
    if(CM_OPEN_STAGES.has(r.stage)){ counts[r.stage]++; openValue+=Number(r.quoted_amount||0); }
    else if(closedMs>=since&&r.closed_reason!=='soft_expired'){ counts[r.stage]=(counts[r.stage]||0)+1; }
    if(r.blocker) blockers[r.blocker]=(blockers[r.blocker]||0)+1;
    if(r.stage==='won'&&closedMs>=since){ won++; wonValue+=Number(r.quoted_amount||0); const st=Date.parse(r.quoted_at||r.started_at||0); if(st&&closedMs>st) toPayMs.push(closedMs-st); }
    if(r.stage==='lost'&&closedMs>=since&&r.closed_reason!=='soft_expired') lost++;
  }
  toPayMs.sort((a, b)=>a-b);
  return {counts, open:CM_STAGES.filter(s=>CM_OPEN_STAGES.has(s)).reduce((a, s)=>a+counts[s], 0), won, lost,
    close_rate:won+lost?Math.round(won*100/(won+lost)):null, won_value:wonValue, open_value:openValue,
    median_hours_to_pay:toPayMs.length?Math.round(toPayMs[Math.floor(toPayMs.length/2)]/H):null,
    top_blockers:Object.entries(blockers).sort((a, b)=>b[1]-a[1]).slice(0, 5).map(([k, n])=>({blocker:k, count:n}))};
}

export async function cmHandleRoute(request, env, deps, url){
  const {json}=deps;
  const payload=await deps.requireSession(request, env);
  if(!payload) return json({error:'Invalid or expired session'}, 401);
  if(!await cmEnsureSchema(env)) return json({error:'Storage unavailable'}, 503);
  const cid=Number(payload.cid);
  const c=await deps.getClientById(env, cid);
  if(!c) return json({error:'Client not found'}, 404);
  const path=url.pathname.replace(/^\/closing/, '');
  const method=request.method;

  if(path==='/settings'&&method==='GET'){
    const s=await cmGetSettings(env, cid, {fresh:true});
    const rzp=await env.DB.prepare('SELECT razorpay_key_id FROM fp_config WHERE client_id=?').bind(cid).first().catch(()=>null);
    return json({enabled:s.enabled, enabled_at:s.enabled_at, config:s.cfg, defaults:CM_DEFAULTS, last_run_at:s.row?.last_run_at||null,
      last_result:(()=>{ try{ return JSON.parse(s.row?.last_result||'null'); }catch(e){ return null; } })(), razorpay_connected:!!rzp?.razorpay_key_id, stage_labels:CM_STAGE_LABELS});
  }
  if(path==='/settings'&&method==='POST'){
    const body=await request.json().catch(()=>({}));
    const s=await cmSaveSettings(env, cid, {enabled:body.enabled, config:body.config});
    if(s.enabled&&deps.ensureLeadColumns) await deps.ensureLeadColumns(env).catch(()=>{});
    return json({ok:true, enabled:s.enabled, enabled_at:s.enabled_at, config:s.cfg});
  }
  if(path==='/pipeline'&&method==='GET'){
    const since=new Date(Date.now()-30*D).toISOString();
    const {results}=await env.DB.prepare(`SELECT * FROM closing_leads WHERE client_id=? AND (stage IN ('quoted','checkin','blocker','negotiate','commit','pay','parked') OR closed_at>=?) ORDER BY updated_at DESC LIMIT 500`).bind(cid, since).all();
    const rows=results||[];
    const s=await cmGetSettings(env, cid);
    const leads=rows.filter(r=>CM_OPEN_STAGES.has(r.stage)).slice(0, 200).map(r=>({lead_id:r.lead_id, mode:r.mode, stage:r.stage, stage_label:CM_STAGE_LABELS[r.stage],
      quoted_item:r.quoted_item||'', quoted_amount:r.quoted_amount||0, currency:r.currency||'', quote_expires_at:r.quote_expires_at, blocker:r.blocker||'',
      followups_sent:r.followups_sent||0, next_due_at:r.next_due_at||null, pay_link:!!r.pay_link_url, pay_opened:!!r.pay_link_opened_at, updated_at:r.updated_at}));
    const names=deps.leadNames?await deps.leadNames(env, leads.map(l=>l.lead_id)).catch(()=>({})):{};
    for(const l of leads) l.name=names[l.lead_id]||'';
    return json({enabled:s.enabled, summary:cmPipelineSummary(rows), leads, stage_labels:CM_STAGE_LABELS});
  }
  const m=/^\/lead\/(\d+)(\/action)?$/.exec(path);
  if(m){
    const leadId=Number(m[1]);
    const lead=await deps.getLead(env, leadId);
    if(!lead||String(lead.ClientId)!==String(cid)) return json({error:'Not your lead'}, 403);
    let state=await cmGetLeadState(env, cid, leadId);
    if(!m[2]&&method==='GET'){
      const {results}=await env.DB.prepare('SELECT at, kind, detail FROM closing_events WHERE client_id=? AND lead_id=? ORDER BY id DESC LIMIT 30').bind(cid, leadId).all();
      const s=await cmGetSettings(env, cid);
      const next=state&&CM_OPEN_STAGES.has(state.stage)?cmDecide({state, cfg:s.cfg, lead, tz:clientTz(c)}):null;
      return json({enabled:s.enabled, state, stage_label:state?CM_STAGE_LABELS[state.stage]:'', next, events:results||[], floor:state?cmFloorAmount(state, s.cfg):0});
    }
    if(m[2]&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const s=await cmGetSettings(env, cid, {fresh:true});
      const iso=new Date().toISOString();
      const action=String(body.action||'');
      if(action==='start'){
        const amount=Number(body.amount)||Number(lead.DealValue)||0;
        const e=cmEntryFor({cfg:{...s.cfg, enabled:true}, state, event:{kind:'proposal', amount, title:String(body.item||lead.InterestedProduct||'')}, lead});
        if(!e) return json({error:'This lead cannot enter closing mode (won, lost, opted out or handed over).'}, 409);
        state=await applyState(env, deps, cid, leadId, state, {...e, currency:lead.DealCurrency||c.deal_currency||''}, {lead, event:{kind:'enter', detail:{trigger:'manual', by:payload.email||''}}});
        return json({ok:true, state});
      }
      if(!state) return json({error:'This lead is not in closing mode'}, 404);
      if(action==='exit'||action==='won'||action==='lost'){
        const to=action==='won'?'won':'lost';
        state=await applyState(env, deps, cid, leadId, state, {stage:to, closed_at:iso, closed_reason:action==='exit'?'manual_exit':'manual_'+to, next_due_at:null}, {lead, event:{kind:'close', detail:{to, by:payload.email||'', manual:true}}});
        if(action==='won'&&deps.markWon) await deps.markWon(env, cid, lead, {amount:Number(state.quoted_amount)||0}).catch(()=>{});
        return json({ok:true, state});
      }
      if(action==='stage'&&CM_OPEN_STAGES.has(String(body.stage))){
        state=await applyState(env, deps, cid, leadId, state, {stage:String(body.stage), next_due_at:null}, {lead, event:{kind:'stage', detail:{to:body.stage, by:payload.email||''}}});
        return json({ok:true, state});
      }
      if(action==='pay_link'){
        try{
          const link=await cmEnsurePayLink(env, deps, c, leadId, lead, state, {force:!!body.force});
          return json({ok:true, url:link.url, existing:link.existing, amount:link.state.pay_amount});
        }catch(e){ return json({error:e.message}, 400); }
      }
      return json({error:'Unknown action'}, 400);
    }
  }
  return json({error:'Not found'}, 404);
}

// Lead ids currently in closing mode for an account (empty unless it is switched on). For senders
// that read the leads table with a fixed column list (the classic cron, the Smart Follow-ups DO):
// asking NocoDB for a ClosingMode column a base doesn't have yet would fail the whole read, so they
// check D1 instead of the leads-table mirror.
export async function cmActiveLeadIds(env, cid){
  const s=await cmGetSettings(env, cid).catch(()=>null);
  if(!s?.enabled) return new Set();
  const {results}=await env.DB.prepare(`SELECT lead_id FROM closing_leads WHERE client_id=? AND stage IN ('quoted','checkin','blocker','negotiate','commit','pay','parked')`).bind(Number(cid)).all().catch(()=>({results:[]}));
  return new Set((results||[]).map(r=>Number(r.lead_id)));
}
