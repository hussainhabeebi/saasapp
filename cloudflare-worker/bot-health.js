// ── 🤖 Bot Health Card (Settings → Integrations → 🩺 Health Check → Bot health card) ─────────────
// Everything the bot health card needs, as pure functions (no worker.js imports) so each rule is
// unit-tested on its own; worker.js reads the data (bot_reply_log, lead_messages, ai_usage_daily,
// bh_test_cases) and does the wiring.
//
//   Test hours      every clock hour in the last 7 days in which the bot handled at least one
//                   customer message, or ran a saved test question. A grade needs at least
//                   BH_MIN_TEST_HOURS of them; with fewer it is shown as provisional.
//   Affected hours  test hours with at least one problem: a reply not delivered, an AI error, a
//                   "didn't understand", leaked internal text, a repeated answer, a robotic reply,
//                   a question the customer had already answered, a dead end, a reply slower than
//                   30 s, or a failed test question.
//   Health score    0-100 = 50% healthy-hours share + 50% the chatbot checks (ok 100, warn 60,
//                   fail 0; not-tested checks are left out). Grade A+ … F from the score.
//
// Two new bot_config switches (both OFF unless switched on from the health card):
//   bh_humanize      reply sounds like a person: template phrases ("As an AI…", "I hope this
//                    message finds you well", "Feel free to reach out…") are removed, at most one
//                    emoji, plus a prompt rule
//   bh_repeat_guard  sentences the bot already sent in this chat are dropped from a new reply
//                    (the reply is kept whole if nothing would be left), plus a prompt rule
import {rqIsDontUnderstand} from './reply-quality.js';
import {bqExtractFacts, BQ_ASK_RES} from './bot-quality.js';

export const BH_TOGGLES=['bh_humanize', 'bh_repeat_guard'];
export const BH_MIN_TEST_HOURS=10;
export const BH_DAYS=7;
export const BH_SLOW_MS=30000;
export const BH_REPEAT_SIMILARITY=0.8;
export const BH_REPEAT_WINDOW_MS=24*60*60*1000;

function parseObj(raw){
  if(raw && typeof raw==='object') return raw;
  try{ const o=JSON.parse(raw||'{}'); return o&&typeof o==='object'?o:{}; }catch(e){ return {}; }
}
export function bhConfig(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  const out={};
  for(const k of BH_TOGGLES) out[k.slice(3)]=bc[k]===true;
  out.any=BH_TOGGLES.some(k=>bc[k]===true);
  return out;
}

// ── Prompt rules ─────────────────────────────────────────────────────────────────────────────────
export const BH_RULES={
  humanize:'SOUND HUMAN: Write like a friendly person from the team texting on WhatsApp. Never say you are an AI, a bot or a language model. Never use stock phrases such as "I hope this message finds you well", "Thank you for reaching out", "I understand your concern", "Feel free to reach out", "Please do not hesitate to contact us", "Is there anything else I can help you with?" or "Certainly!". Vary how you start each message; do not open every reply the same way. Short sentences, at most one emoji, no walls of text.',
  repeat_guard:'NO REPEATS: Read your own earlier messages in this chat before you write. Never send the same answer, greeting, introduction or paragraph again. If the customer asks the same thing again, answer in one short line in new words, or ask what is still unclear.',
};
export function bhPromptBlock(cfg, {recentReplies=[]}={}){
  if(!cfg?.any) return '';
  const parts=[];
  if(cfg.humanize) parts.push(BH_RULES.humanize);
  if(cfg.repeat_guard){
    parts.push(BH_RULES.repeat_guard);
    const prev=(recentReplies||[]).map(t=>String(t||'').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(-3);
    if(prev.length) parts.push('YOUR LAST MESSAGES IN THIS CHAT (do not repeat them):\n'+prev.map(t=>`- ${t.slice(0, 200)}`).join('\n'));
  }
  return '\n\n'+parts.join('\n\n');
}

// ── Text helpers ─────────────────────────────────────────────────────────────────────────────────
export function bhNorm(t){
  return String(t||'').toLowerCase().replace(/[*_~`]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}
const words=t=>bhNorm(t).split(' ').filter(Boolean);
// Dice similarity on word bigrams (single words for very short texts). 1 = same text.
export function bhSimilarity(a, b){
  const wa=words(a), wb=words(b);
  if(!wa.length || !wb.length) return 0;
  if(wa.join(' ')===wb.join(' ')) return 1;
  const grams=w=>{ const m=new Map(); const list=w.length<3?w:w.slice(1).map((x, i)=>w[i]+' '+x); for(const g of list) m.set(g, (m.get(g)||0)+1); return m; };
  const ga=grams(wa), gb=grams(wb);
  let both=0, na=0, nb=0;
  for(const v of ga.values()) na+=v;
  for(const v of gb.values()) nb+=v;
  for(const [g, v] of ga) both+=Math.min(v, gb.get(g)||0);
  return 2*both/(na+nb);
}
const EMOJI_RE=/\p{Extended_Pictographic}/gu;
export function bhEmojiCount(t){ return (String(t||'').match(EMOJI_RE)||[]).length; }
const sentencesOf=t=>String(t||'').match(/[^.!?？\n]+[.!?？]*\s*|\n/g)||[];

// ── Robotic replies ──────────────────────────────────────────────────────────────────────────────
export const BH_ROBOTIC_PHRASES=[
  {id:'ai_self', re:/\b(?:as an ai(?: language model| assistant)?|i(?:'m| am) (?:just )?an? (?:ai|bot|virtual assistant|language model)|i(?:'m| am) a chatbot)\b/i, label:'says it is an AI'},
  {id:'finds_you_well', re:/\bi hope (?:this|my) (?:message|email) finds you well\b/i, label:'"I hope this message finds you well"'},
  {id:'reaching_out', re:/\bthank you (?:so much )?for (?:reaching out|contacting us|your (?:message|inquiry|enquiry|query))\b/i, label:'"Thank you for reaching out"'},
  {id:'understand_concern', re:/\bi (?:completely |totally )?understand your (?:concern|frustration|query)\b/i, label:'"I understand your concern"'},
  {id:'feel_free', re:/\b(?:please )?(?:feel free to|do not hesitate to|don't hesitate to) (?:reach out|contact|ask|let (?:me|us) know)\b[^.!?\n]*[.!?]?/i, label:'"Feel free to reach out"'},
  {id:'anything_else', re:/\b(?:is there anything else (?:i|we) (?:can|may) (?:help|assist) you with(?: today)?|how (?:else )?(?:can|may) i (?:assist|help) you (?:further|today))\s*\??/i, label:'"Is there anything else I can help you with?"'},
  {id:'certainly', re:/^(?:certainly|absolutely|of course)[!.,]\s*/i, label:'opens with "Certainly!"'},
  {id:'great_question', re:/\b(?:great|good|excellent) question[!.,]?\s*/i, label:'"Great question!"'},
  {id:'apologize_inconvenience', re:/\bwe apologi[sz]e for (?:any|the) inconvenience(?: caused)?\b[.!]?/i, label:'"We apologize for any inconvenience"'},
];
// Why a reply reads as robotic ([] = it reads fine).
export function bhRoboticFlags(text){
  const t=String(text||'');
  if(!t.trim()) return [];
  const out=BH_ROBOTIC_PHRASES.filter(p=>p.re.test(t)).map(p=>p.label);
  if(bhEmojiCount(t)>3) out.push('too many emojis');
  if(t.length>900) out.push('wall of text');
  return out;
}
// Removes the stock phrases, keeps one emoji. Never returns an empty reply.
export function bhHumanize(text){
  const orig=String(text||'');
  if(!orig.trim()) return orig;
  let t=orig;
  // Whole sentences that are only filler go; inside a sentence the phrase alone goes.
  const lines=t.split('\n').map(line=>{
    if(/^\s*OPTIONS:/i.test(line)) return line;
    const kept=sentencesOf(line).filter(s=>{
      const plain=s.trim();
      if(!plain) return true;
      const hit=BH_ROBOTIC_PHRASES.find(p=>p.id!=='certainly' && p.id!=='great_question' && p.re.test(plain));
      if(!hit) return true;
      const rest=plain.replace(hit.re, '').replace(/^[\s,.;:!-]+|[\s,;:-]+$/g, '');
      return rest.replace(/[^\p{L}\p{N}]/gu, '').length>=12;
    }).map(s=>{
      let x=s;
      for(const p of BH_ROBOTIC_PHRASES) if(p.id!=='certainly') x=x.replace(p.re, '');
      return x.replace(/^[\s,;:-]+/, '').replace(/\s{2,}/g, ' ');
    });
    return kept.join('').replace(/^\s*(?:certainly|absolutely|of course)[!.,]\s*/i, '').trim();
  });
  t=lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // At most one emoji.
  let seen=0;
  t=t.replace(EMOJI_RE, m=>(++seen>1?'':m)).replace(/️(?!\p{Extended_Pictographic})/gu, m=>m).replace(/ {2,}/g, ' ').trim();
  if(t && /^\p{Ll}/u.test(t) && /^\p{Lu}/u.test(orig.trim())) t=t.charAt(0).toUpperCase()+t.slice(1);
  return t.replace(/[^\p{L}\p{N}]/gu, '').length>=2?t:orig.trim();
}

// ── Repeated answers ─────────────────────────────────────────────────────────────────────────────
// Drops the sentences of a new reply that the bot already sent in this chat. Kept whole when
// nothing (or almost nothing) would be left.
export function bhDropRepeated(reply, previous=[], {threshold=0.85}={}){
  const t=String(reply||'');
  const prevSentences=(previous||[]).flatMap(p=>sentencesOf(p).map(s=>s.trim()).filter(s=>words(s).length>=4));
  if(!t.trim() || !prevSentences.length) return t.trim();
  let changed=false;
  const lines=t.split('\n').map(line=>{
    if(/^\s*OPTIONS:/i.test(line)) return line;
    const kept=sentencesOf(line).filter(s=>{
      if(words(s).length<4) return true;
      const hit=prevSentences.some(p=>bhSimilarity(s, p)>=threshold);
      if(hit) changed=true;
      return !hit;
    });
    return kept.join('').trim();
  });
  if(!changed) return t.trim();
  const out=lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return words(out.replace(/^\s*OPTIONS:.*$/gim, '')).length>=3?out:t.trim();
}

// ── Reading the reply log ────────────────────────────────────────────────────────────────────────
const stepsOf=r=>{ try{ const s=JSON.parse(r?.steps_json||'[]'); return Array.isArray(s)?s:[]; }catch(e){ return []; } };
const LEAK_RE=/^\s*(?:CHECK|HANDOVER)\s*:|\b(?:system prompt|my instructions say|as per my instructions|ALREADY KNOWN \(|STRICT_ZERO_HALLUCINATION)\b/im;
const DEAD_END_RE=/^(?:ok(?:ay)?|noted|sure|thank you|thanks|done|alright|fine)[.!]*\s*\p{Extended_Pictographic}?\s*$/iu;
const GOODBYE_RE=/\b(?:thanks?|thank you|bye|good ?night|ok(?:ay)? thanks?|great thanks?|that'?s all)\b/i;
const scriptOf=t=>/[ऀ-෿؀-ۿ]/.test(String(t||''))?'other':'latin';
const convKey=r=>String(r?.conv_id||r?.phone||'');

/* One flag list per reply-log row (the problems that make its hour an "affected" hour). Rows in
   any order; returns them oldest first as {...row, ts, flags:[…], kinds:Set}. */
export function bhAnalyzeRows(rows=[]){
  const list=(rows||[]).filter(r=>r&&r.created_at).map(r=>({...r, ts:Date.parse(r.created_at)})).filter(r=>Number.isFinite(r.ts))
    .sort((a, b)=>a.ts-b.ts);
  const sentBy=new Map(), factsBy=new Map();
  for(const r of list){
    const k=convKey(r);
    const s=stepsOf(r), names=s.map(x=>x?.step).filter(Boolean);
    const kinds=new Set();
    const reply=String(r.reply||'');
    if(r.user_text){ const f=factsBy.get(k)||{}; Object.assign(f, bqExtractFacts(r.user_text)); factsBy.set(k, f); }
    if(!r.ok) kinds.add('not_delivered');
    if(names.includes('ai_gave_up') || reply.trim()==='One moment 🙏') kinds.add('ai_error');
    if(names.includes('fallback_used') || (r.ok && rqIsDontUnderstand(reply))) kinds.add('fallback');
    if(reply && LEAK_RE.test(reply)) kinds.add('leak');
    if(reply && r.ok){
      if(bhRoboticFlags(reply).length) kinds.add('robotic');
      const prev=(sentBy.get(k)||[]).filter(p=>r.ts-p.ts<=BH_REPEAT_WINDOW_MS);
      if(words(reply).length>=4 && prev.some(p=>bhSimilarity(reply, p.reply)>=BH_REPEAT_SIMILARITY)) kinds.add('repeat');
      const facts=factsBy.get(k)||{};
      const asks=sentencesOf(reply).filter(x=>/[?？]/.test(x));
      if(asks.some(q=>Object.keys(BQ_ASK_RES).some(f=>(f==='to'?!!facts.to:!!facts[f]) && BQ_ASK_RES[f].test(q)))) kinds.add('asked_twice');
      if(DEAD_END_RE.test(reply.trim()) && r.user_text && !GOODBYE_RE.test(r.user_text)) kinds.add('dead_end');
      const ut=String(r.user_text||'');
      if(ut.replace(/[^\p{L}]/gu, '').length>=3 && !/^\[/.test(ut) && scriptOf(ut)!==scriptOf(reply)) kinds.add('wrong_language');
      prev.push({ts:r.ts, reply});
      sentBy.set(k, prev.slice(-10));
    }
    const last=s.length?Number(s[s.length-1]?.ms):NaN;
    if(Number.isFinite(last) && last>BH_SLOW_MS) kinds.add('slow');
    r.kinds=kinds;
    r.flags=[...kinds];
  }
  return list;
}
export const BH_KIND_LABEL={not_delivered:'not delivered', ai_error:'AI error', fallback:'"didn\'t understand"', leak:'leaked internal text',
  robotic:'robotic wording', repeat:'repeated answer', asked_twice:'asked again for something already given', dead_end:'dead-end reply',
  wrong_language:'wrong language', slow:'slower than 30 s', test_failed:'test question failed'};
export function bhCountKinds(analyzed=[]){
  const out={turns:0};
  for(const k of Object.keys(BH_KIND_LABEL)) out[k]=0;
  for(const r of analyzed){ out.turns++; for(const k of r.kinds||[]) out[k]=(out[k]||0)+1; }
  return out;
}
// The chats where a kind happened, newest first: [{key, conv_id, phone, n, sample, at}].
export function bhExamples(analyzed=[], kind, max=5){
  const by=new Map();
  for(const r of analyzed){
    if(!r.kinds?.has(kind)) continue;
    const k=convKey(r);
    const e=by.get(k)||{key:k, conv_id:r.conv_id||'', phone:r.phone||'', n:0};
    e.n++; e.sample=String(r.reply||'').slice(0, 160); e.customer=String(r.user_text||'').slice(0, 120); e.at=r.created_at;
    by.set(k, e);
  }
  return [...by.values()].sort((a, b)=>String(b.at).localeCompare(String(a.at))).slice(0, max);
}

// ── Hours ────────────────────────────────────────────────────────────────────────────────────────
const hourOf=ts=>Math.floor(ts/3600000);
/* analyzed: bhAnalyzeRows output. testRuns: [{ts, pass}] (saved test questions that ran).
   Returns the 7-day hour picture and one entry per day for the chart. */
export function bhHours(analyzed=[], {now=Date.now(), days=BH_DAYS, testRuns=[], minHours=BH_MIN_TEST_HOURS}={}){
  const from=now-days*86400000;
  const tested=new Map(); // hour → {problems:Set}
  const mark=(ts, problems)=>{
    if(!(ts>=from && ts<=now)) return;
    const h=hourOf(ts), e=tested.get(h)||{problems:new Set()};
    for(const p of problems||[]) e.problems.add(p);
    tested.set(h, e);
  };
  for(const r of analyzed) mark(r.ts, r.kinds);
  for(const t of testRuns||[]){ const ts=typeof t.ts==='number'?t.ts:Date.parse(t.ts); if(Number.isFinite(ts)) mark(ts, t.pass?[]:['test_failed']); }
  const testedHours=tested.size;
  const affected=[...tested.values()].filter(e=>e.problems.size).length;
  const byKind={};
  for(const e of tested.values()) for(const p of e.problems) byKind[p]=(byKind[p]||0)+1;
  const perDay=[];
  for(let d=days-1; d>=0; d--){
    const start=new Date(now-d*86400000); start.setUTCHours(0, 0, 0, 0);
    const a=hourOf(start.getTime()), b=a+24;
    let t=0, x=0;
    for(const [h, e] of tested) if(h>=a && h<b){ t++; if(e.problems.size) x++; }
    perDay.push({day:start.toISOString().slice(0, 10), tested:t, affected:x});
  }
  return {days, window_hours:days*24, tested_hours:testedHours, affected_hours:affected, healthy_hours:testedHours-affected,
    healthy_pct:testedHours?Math.round(100*(testedHours-affected)/testedHours):null,
    min_test_hours:minHours, enough:testedHours>=minHours, affected_by:byKind, per_day:perDay};
}

// ── Score and grade ──────────────────────────────────────────────────────────────────────────────
const CHECK_POINTS={ok:100, warn:60, fail:0};
export function bhGrade(score){
  if(score==null) return '—';
  return score>=95?'A+':score>=90?'A':score>=80?'B':score>=70?'C':score>=60?'D':'F';
}
export const BH_GRADE_LABEL={'A+':'Excellent', A:'Very good', B:'Good', C:'Fair', D:'Poor', F:'Failing', '—':'Not graded'};
// checks: the chatbot-category health results. hours: bhHours output.
export function bhScore({checks=[], hours=null}={}){
  const counted=(checks||[]).filter(c=>c && CHECK_POINTS[c.status]!=null);
  const checkScore=counted.length?Math.round(counted.reduce((n, c)=>n+CHECK_POINTS[c.status], 0)/counted.length):null;
  const hourScore=hours?.tested_hours?hours.healthy_pct:null;
  let score=null;
  if(checkScore!=null && hourScore!=null) score=Math.round(0.5*checkScore+0.5*hourScore);
  else score=checkScore??hourScore;
  const grade=bhGrade(score);
  return {score, grade, grade_label:BH_GRADE_LABEL[grade], check_score:checkScore, hour_score:hourScore,
    provisional:!hours?.enough, checks_counted:counted.length};
}

// ── AI usage and charges ─────────────────────────────────────────────────────────────────────────
// USD per 1M tokens [input, output]. Estimates: the provider's own bill is the final word.
export const BH_PRICES={
  'claude-haiku-5-5':[0.10, 0.50], 'claude-haiku-4-5':[1, 5], 'claude-sonnet-5-5':[2, 10], 'claude-sonnet-5':[2, 10],
  'claude-opus-5-5':[4, 20], 'claude-opus-5':[5, 25], 'claude-fable-5-1':[10, 50], 'claude-fable-5-2':[8, 40],
  'gemini-2.5-flash':[0.30, 2.50], 'gemini-2.5-pro':[1.25, 10], 'google/gemini-2.5-flash':[0.30, 2.50],
  'deepseek-chat':[0.27, 1.10], 'mistral-small-latest':[0.10, 0.30], 'mistral-large-latest':[2, 6],
  '@cf/meta/llama-3.1-8b-instruct':[0, 0],
};
export function bhPriceOf(model){
  const m=String(model||'').toLowerCase();
  if(BH_PRICES[m]) return BH_PRICES[m];
  const k=Object.keys(BH_PRICES).find(x=>m.startsWith(x)||m.endsWith('/'+x));
  return k?BH_PRICES[k]:null;
}
export function bhCost(model, inTokens, outTokens){
  const p=bhPriceOf(model);
  if(!p) return null;
  return (Number(inTokens||0)*p[0]+Number(outTokens||0)*p[1])/1e6;
}
// Token counts from a provider response body (Anthropic, Gemini, OpenAI-compatible).
export function bhUsageFromResponse(format, d){
  if(!d || typeof d!=='object') return null;
  if(format==='anthropic' && d.usage) return {in:Number(d.usage.input_tokens||0)+Number(d.usage.cache_read_input_tokens||0)+Number(d.usage.cache_creation_input_tokens||0), out:Number(d.usage.output_tokens||0)};
  if(format==='gemini' && d.usageMetadata) return {in:Number(d.usageMetadata.promptTokenCount||0), out:Number(d.usageMetadata.candidatesTokenCount||0)+Number(d.usageMetadata.thoughtsTokenCount||0)};
  if(d.usage) return {in:Number(d.usage.prompt_tokens||0), out:Number(d.usage.completion_tokens||0)};
  return null;
}
// ai_usage_daily rows ({day, model, caller, calls, in_tokens, out_tokens}) → totals for the card.
export function bhUsageSummary(rows=[], {now=Date.now()}={}){
  const today=new Date(now).toISOString().slice(0, 10);
  const since7=new Date(now-6*86400000).toISOString().slice(0, 10);
  const blank=()=>({calls:0, in_tokens:0, out_tokens:0, tokens:0, cost_usd:0, unpriced_calls:0});
  const t={today:blank(), d7:blank(), d30:blank()};
  const byModel=new Map(), byCaller=new Map(), perDay=new Map();
  for(const r of rows||[]){
    const inT=Number(r.in_tokens||0), outT=Number(r.out_tokens||0), calls=Number(r.calls||0);
    const cost=bhCost(r.model, inT, outT);
    const add=o=>{ o.calls+=calls; o.in_tokens+=inT; o.out_tokens+=outT; o.tokens+=inT+outT; if(cost==null) o.unpriced_calls+=calls; else o.cost_usd+=cost; };
    add(t.d30);
    if(r.day>=since7) add(t.d7);
    if(r.day===today) add(t.today);
    const m=byModel.get(r.model)||{model:r.model, ...blank()}; add(m); byModel.set(r.model, m);
    const c=byCaller.get(r.caller||'other')||{caller:r.caller||'other', ...blank()}; add(c); byCaller.set(r.caller||'other', c);
    const d=perDay.get(r.day)||{day:r.day, tokens:0, cost_usd:0}; d.tokens+=inT+outT; d.cost_usd+=cost||0; perDay.set(r.day, d);
  }
  const round=o=>({...o, cost_usd:Math.round(o.cost_usd*10000)/10000});
  return {today:round(t.today), d7:round(t.d7), d30:round(t.d30),
    by_model:[...byModel.values()].map(round).sort((a, b)=>b.tokens-a.tokens),
    by_caller:[...byCaller.values()].map(round).sort((a, b)=>b.tokens-a.tokens),
    per_day:[...perDay.values()].map(round).sort((a, b)=>a.day.localeCompare(b.day))};
}

// ── Team writing quality (from the inbox) ────────────────────────────────────────────────────────
const MISSPELLINGS=/\b(?:recieve[ds]?|definately|seperate(?:ly)?|adress|tommorow|tomorow|untill|wich|occured|accomodation|calender|beleive|truely|goverment|enviroment|wierd|arguement|existance|neccessary|occassion|payed|alot)\b/i;
const TEXTSPEAK=/(?:^|\s)(?:u|ur|r|pls|plz|thx|tnx|k|kk|bcoz|coz|wat|wen|abt|msg|dat|dis|n)(?=[\s.,!?]|$)/i;
const BARE_ACK=/^(?:ok(?:ay)?|k+|yes|no|ya|yeah|yup|done|noted|hmm+|sure)[.!]*$/i;
const POLITE=/\b(?:please|thank(?:s| you)|sorry|welcome|happy to|glad|kindly|regards|dear|sir|madam|ma'am)\b/i;
const GREETING=/^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening)|greetings|assalam|namaste|salam)/i;
// One staff message → {score 0-100, issues:[…]}. prevCustomer: the customer message it answers.
export function bhWritingScore(text, {prevCustomer='', firstInChat=false}={}){
  const t=String(text||'').trim();
  const issues=[];
  if(!t) return {score:0, issues:['empty']};
  const letters=t.replace(/[^\p{L}]/gu, '');
  const latin=!/[ऀ-෿؀-ۿ]/.test(t);
  let score=100;
  if(letters.length>=8 && latin && letters.replace(/[^\p{Lu}]/gu, '').length/letters.length>0.6){ score-=20; issues.push('all capitals'); }
  if(BARE_ACK.test(t) && /\?/.test(prevCustomer)){ score-=30; issues.push('one-word reply to a question'); }
  if(latin && MISSPELLINGS.test(t)){ score-=15; issues.push('spelling'); }
  if(latin && TEXTSPEAK.test(t)){ score-=10; issues.push('text-speak (u, pls, thx…)'); }
  if(latin && /(?:^|\s)i(?=\s|')/.test(t)){ score-=5; issues.push('lowercase "i"'); }
  if(/([!?.])\1{2,}/.test(t)){ score-=5; issues.push('repeated punctuation'); }
  if(t.length>60 && !/[.!?。؟]/.test(t)){ score-=10; issues.push('no punctuation'); }
  if(bhEmojiCount(t)>3){ score-=5; issues.push('too many emojis'); }
  if(firstInChat && !GREETING.test(t) && !POLITE.test(t)){ score-=10; issues.push('no greeting'); }
  if(prevCustomer && scriptOf(prevCustomer)!==scriptOf(t) && prevCustomer.replace(/[^\p{L}]/gu, '').length>=3){ score-=10; issues.push('different language than the customer'); }
  return {score:Math.max(0, score), issues, polite:POLITE.test(t)};
}
/* lead_messages rows {lead_id, role, content, ts, sender_type, sender_name, sender_email} (any
   order) → one row per team member: messages, average writing score, polite share, typical
   response time (customer message → their reply), and their weakest replies. */
export function bhStaffQuality(rows=[], {maxExamples=3}={}){
  const byLead=new Map();
  for(const r of rows||[]){ const k=String(r.lead_id||''); if(!k) continue; if(!byLead.has(k)) byLead.set(k, []); byLead.get(k).push(r); }
  const agents=new Map();
  for(const [leadId, list] of byLead){
    list.sort((a, b)=>String(a.ts).localeCompare(String(b.ts)));
    let lastCustomer=null, staffSeen=false;
    for(const m of list){
      const isCustomer=m.role==='user';
      if(isCustomer){ lastCustomer=m; continue; }
      if(m.sender_type!=='agent') { lastCustomer=null; continue; }
      const who=String(m.sender_email||m.sender_name||'Team member').trim()||'Team member';
      const a=agents.get(who)||{agent:who, name:m.sender_name||who, messages:0, total:0, polite:0, response_ms:[], examples:[], issues:{}};
      const w=bhWritingScore(m.content, {prevCustomer:lastCustomer?.content||'', firstInChat:!staffSeen});
      a.messages++; a.total+=w.score; if(w.polite) a.polite++;
      for(const i of w.issues) a.issues[i]=(a.issues[i]||0)+1;
      if(lastCustomer){ const ms=Date.parse(m.ts)-Date.parse(lastCustomer.ts); if(ms>=0 && ms<7*86400000) a.response_ms.push(ms); }
      if(w.issues.length) a.examples.push({lead_id:leadId, text:String(m.content||'').slice(0, 160), score:w.score, issues:w.issues, ts:m.ts});
      agents.set(who, a);
      staffSeen=true; lastCustomer=null;
    }
  }
  return [...agents.values()].map(a=>{
    const rt=[...a.response_ms].sort((x, y)=>x-y);
    const median=rt.length?rt[Math.floor(rt.length/2)]:null;
    const avg=a.messages?Math.round(a.total/a.messages):0;
    return {agent:a.agent, name:a.name, messages:a.messages, writing_score:avg, grade:bhGrade(avg), polite_pct:a.messages?Math.round(100*a.polite/a.messages):0,
      median_response_min:median==null?null:Math.round(median/6000)/10, replies_timed:rt.length,
      top_issues:Object.entries(a.issues).sort((x, y)=>y[1]-x[1]).slice(0, 3).map(([issue, n])=>({issue, n})),
      weakest:a.examples.sort((x, y)=>x.score-y.score).slice(0, maxExamples)};
  }).sort((a, b)=>b.messages-a.messages);
}
// Hours the team spent in the inbox: distinct clock hours in which each member sent a reply.
export function bhStaffHours(rows=[]){
  const by=new Map();
  for(const m of rows||[]){
    if(m.role==='user' || m.sender_type!=='agent') continue;
    const ts=Date.parse(m.ts); if(!Number.isFinite(ts)) continue;
    const who=String(m.sender_email||m.sender_name||'Team member').trim()||'Team member';
    if(!by.has(who)) by.set(who, new Set());
    by.get(who).add(hourOf(ts));
  }
  return [...by.entries()].map(([agent, hours])=>({agent, active_hours:hours.size})).sort((a, b)=>b.active_hours-a.active_hours);
}
// Team time the bot saved: every bot-answered customer turn ≈ minutesPerTurn of a person's time.
export function bhHoursSaved(turns, minutesPerTurn=3){ return Math.round(Number(turns||0)*minutesPerTurn/6)/10; }

// ── Saved test questions (chat tester) ───────────────────────────────────────────────────────────
// tc = {question, expect (one phrase per line — each must appear), forbid (one per line — none
// may appear)} → {pass, reasons:[…]}. Also fails on a robotic or "didn't understand" reply.
export function bhEvalTestCase(tc, reply){
  const r=String(reply||'');
  const reasons=[];
  if(!r.trim()) return {pass:false, reasons:['no reply']};
  const low=bhNorm(r);
  const lines=v=>String(v||'').split('\n').map(s=>s.trim()).filter(Boolean).slice(0, 10);
  for(const e of lines(tc?.expect)) if(!low.includes(bhNorm(e))) reasons.push(`missing "${e}"`);
  for(const f of lines(tc?.forbid)) if(low.includes(bhNorm(f))) reasons.push(`contains "${f}"`);
  if(rqIsDontUnderstand(r)) reasons.push('"didn\'t understand" answer');
  if(r.trim()==='One moment 🙏') reasons.push('AI did not answer');
  if(LEAK_RE.test(r)) reasons.push('leaked internal text');
  return {pass:!reasons.length, reasons, robotic:bhRoboticFlags(r)};
}
export const BH_MAX_TEST_CASES=10;

// ── Reply speed: the last N replies, why each one took its time and how to make it faster ──────
// Every reply-log row carries its steps with ms since the turn started; the AI attempts also carry
// took_ms. A reply's time splits into: before the AI (reading the chat, sorting the intent), the AI
// itself (every attempt, failed ones included) and after it (checks, re-writes, buttons, sending).
export const BH_FAST_MS=10000;
export const BH_BIG_PROMPT_TOKENS=12000;
const AI_STEP_NAME={ai_own_provider:'your own AI key', ai_shared_claude:'shared Claude', ai_shared_gemini:'shared Gemini', ai_openrouter:'OpenRouter'};
const secs=ms=>`${(ms/1000).toFixed(ms<10000?1:0)} s`;
export function bhReplyTiming(row){
  const s=stepsOf(row);
  const ms=s.map(x=>Number(x?.ms)).filter(Number.isFinite);
  const total=ms.length?Math.max(...ms):null;
  const attempts=s.filter(x=>AI_STEP_NAME[x?.step]).map(x=>({provider:AI_STEP_NAME[x.step], model:x.model||'', ms:Math.max(0, Number(x.took_ms)||0), ok:x.ok!==false&&!x.error, error:x.error||'', end:Number(x.ms)||0}));
  const ai=attempts.reduce((n, a)=>n+a.ms, 0);
  const aiStart=attempts.length?Math.max(0, attempts[0].end-attempts[0].ms):null;
  const before=total==null?0:aiStart==null?total:Math.min(total, aiStart);
  const after=total==null?0:Math.max(0, total-before-ai);
  const promptChars=Math.max(0, ...s.map(x=>Number(x?.prompt_chars)||0));
  const promptTokens=Math.round(promptChars/4);
  const names=new Set(s.map(x=>x?.step));
  const split=s.find(x=>x?.step==='human_like_split');
  const reasons=[];
  const add=(why, fix, kind)=>reasons.push({kind, why, fix});
  if(row && !row.ok) add('The reply was not delivered to WhatsApp.', 'Check the WhatsApp connection in Settings → Integrations, then press Retry on the message in the inbox.', 'not_delivered');
  if(names.has('ai_gave_up')) add('Every AI provider failed, so the customer got a holding message.', 'Check the AI key in Persona & Tone and switch on "use shared AI as fallback".', 'ai_error');
  const failed=attempts.filter(a=>!a.ok);
  if(failed.length && attempts.some(a=>a.ok)) add(`${failed[0].provider.charAt(0).toUpperCase()+failed[0].provider.slice(1)} failed after ${secs(failed[0].ms)}, then the bot tried again with ${attempts.find(a=>a.ok).provider}.`, `Fix or replace ${failed[0].provider} so the first try works — this alone saves ${secs(failed.reduce((n, a)=>n+a.ms, 0))}.`, 'ai_retry');
  if(names.has('check_echo') || names.has('checks_failed')) add('The first answer failed a quality check (repeat, invented price or link) and was written again.', 'Add the missing prices, links and FAQs to the Knowledge Base so the first answer passes.', 'rewrite');
  if(promptTokens>=BH_BIG_PROMPT_TOKENS) add(`The AI had to read a very long prompt (about ${promptTokens.toLocaleString('en-US')} tokens).`, 'Move products, prices and FAQs into the Knowledge Base and keep the last 15 messages of history.', 'big_prompt');
  if(ai-failed.reduce((n, a)=>n+a.ms, 0)>10000) add(`The AI model itself took ${secs(ai-failed.reduce((n, a)=>n+a.ms, 0))} to answer.`, 'Choose a faster model in Persona & Tone, or shorten the business prompt.', 'slow_model');
  if(before>5000) add(`Getting ready took ${secs(before)} (reading the chat and working out what the customer wants).`, 'Keep chat history to the last 15 messages; if it only happens at busy times, no action is needed.', 'slow_prepare');
  if(split && after>3000) add(`The answer was sent as ${split.messages} messages with typing pauses.`, 'Turn off split messages in Persona & Tone if speed matters more than sounding human.', 'split');
  else if(names.has('buttons_failed') || names.has('list_failed') || names.has('link_button_failed')) add('The button message was refused by WhatsApp and sent again as plain text.', 'Shorten button titles to 20 characters and list rows to 24.', 'buttons');
  else if(after>5000) add(`Sending took ${secs(after)} after the answer was ready.`, 'Usually WhatsApp or the inbox being slow; if it repeats, check Settings → Integrations.', 'slow_send');
  if(total==null) add('No timing was recorded for this reply.', 'Timing is recorded for every new reply.', 'no_timing');
  const speed=total==null?'unknown':total<=BH_FAST_MS?'fast':total<=BH_SLOW_MS?'ok':'slow';
  if(!reasons.length) add(speed==='fast'?'Answered quickly.':`Took ${secs(total)} with no single cause — the AI and sending were both a little slow.`, speed==='fast'?'Nothing to fix.':'Fill the Knowledge Base and keep history short to bring it under 10 s.', speed==='fast'?'ok':'mixed');
  return {total_ms:total, before_ms:before, ai_ms:ai, after_ms:after, attempts:attempts.map(({end, ...a})=>a), prompt_tokens:promptTokens||null, speed, reasons};
}
// The last n customer messages the bot answered, newest first, with their timing and a summary.
export function bhRecentTimings(rows=[], {n=10}={}){
  const list=(rows||[]).filter(r=>r && r.created_at && r.user_text).map(r=>({r, ts:Date.parse(r.created_at)})).filter(x=>Number.isFinite(x.ts))
    .sort((a, b)=>b.ts-a.ts).slice(0, n)
    .map(({r})=>({at:r.created_at, phone:r.phone||'', conv_id:r.conv_id||'', customer:String(r.user_text||'').slice(0, 140), reply:String(r.reply||'').slice(0, 160), ok:!!r.ok, ...bhReplyTiming(r)}));
  const timed=list.map(x=>x.total_ms).filter(v=>v!=null).sort((a, b)=>a-b);
  return {items:list, summary:{count:list.length, timed:timed.length,
    median_ms:timed.length?timed[Math.floor(timed.length/2)]:null, slowest_ms:timed.length?timed[timed.length-1]:null,
    fast:list.filter(x=>x.speed==='fast').length, slow:list.filter(x=>x.speed==='slow').length,
    fast_ms:BH_FAST_MS, slow_ms:BH_SLOW_MS}};
}
