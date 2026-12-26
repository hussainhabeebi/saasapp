// ── Human-like chat (Settings → Persona & Tone → 🧑 Human-like chat) ─────────────────────────────
// Fifteen separate bot_config toggles that make bot replies read like a person typing on WhatsApp.
// Every one is OFF unless the account switches it on, so an existing account's bot behaves exactly as
// before. The module is pure (no worker.js imports) so each rule is unit-tested on its own;
// worker.js and followup-v3.js do the wiring.
//
// bot_config keys:
//   bp_split_messages    a long reply goes out as 2-3 short WhatsApp messages, with a pause between
//   bp_ban_phrases       never "I'd be happy to assist", "Great question!", "As an AI", "Feel free to
//                        reach out", "Is there anything else I can help you with?", "Dear customer"
//   bp_calm_punctuation  at most one "!" and one emoji per reply
//   bp_mirror_customer   match the customer's style (short / casual / Manglish / formal)
//   bp_answer_first      answer the question first, then ask
//   bp_one_question      at most one question per reply
//   bp_read_typing       blue ticks (read receipt) + WhatsApp "typing…" while the reply is written
//   bp_human_hours       follow-ups only 9 AM – 8 PM local time, never on Sunday
//   bp_refer_back        refer back to what the customer said earlier / on a previous visit
//   bp_empathy           complaints, delays, refunds: acknowledge first, no selling in that reply
//   bp_back_off          the customer goes quiet or cold → stop pushing; seen-but-unanswered
//                        follow-ups wait longer
//   bp_media_guard       read photos and stickers; a harassing or unrelated image goes to a person
//   bp_previous_answers  read what our side already sent (bot replies, every split message, staff
//                        messages, PDFs) before writing; a repeated question never gets the same
//                        reply twice, and a split part that repeats an earlier message is dropped
//   bp_strict_relevance  "Reply only when needed": photos/files go to the team (no AI reply), never
//                        ask for an ID or document again, ask one short question when a message is
//                        unclear, answer only what was asked, one welcome only, and wait for the
//                        customer to finish a burst of messages (bp_strict_wait_s, default 20 s).
//                        Options: bp_strict_media_reply 'silent' = no "received" line for a photo.
//   bp_silent_unknown    "Silent for unknown questions": a question outside the business, or one the
//                        bot's information does not answer, gets no reply at all; the bot waits for
//                        the customer's next question. The AI writes SILENT, which is never sent.

export const BP_TOGGLES=['bp_split_messages','bp_ban_phrases','bp_calm_punctuation','bp_mirror_customer','bp_answer_first','bp_one_question',
  'bp_read_typing','bp_human_hours','bp_refer_back','bp_empathy','bp_back_off','bp_media_guard','bp_previous_answers','bp_strict_relevance','bp_silent_unknown'];

export const BP_HUMAN_HOURS_START=9;   // first local hour a follow-up may go out
export const BP_HUMAN_HOURS_END=20;    // follow-ups stop at 8 PM local time
export const BP_BACKOFF_MS=48*60*60*1000; // seen-but-unanswered follow-up → next one waits 48 h

function parseObj(raw){
  if(raw && typeof raw==='object') return raw;
  try{ const o=JSON.parse(raw||'{}'); return o&&typeof o==='object'?o:{}; }catch(e){ return {}; }
}

// Reads the toggles off a client row (or a bot_config object/string). Keys lose their "bp_" prefix.
export function bpConfig(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  const out={};
  for(const k of BP_TOGGLES) out[k.slice(3)]=bc[k]===true;
  out.any=BP_TOGGLES.some(k=>bc[k]===true);
  return out;
}

// ── Prompt rules ─────────────────────────────────────────────────────────────────────────────────
export const BP_RULES={
  split_messages:'SHORT MESSAGES: Write like a person on WhatsApp: short lines, no long paragraphs. If you need more than two sentences, put a blank line between the separate thoughts (they are sent as separate messages). Each of those messages must say something new: never repeat in one message what another one already says.',
  ban_phrases:'NO BOT PHRASES: Never write "I\'d be happy to help/assist", "Great question", "Certainly!", "Absolutely!", "As an AI", "I am an AI assistant", "Feel free to reach out", "Don\'t hesitate to contact us", "Is there anything else I can help you with?", "Hope this helps", "Thank you for reaching out" or "Dear customer". Talk like a friendly shop staff member.',
  calm_punctuation:'PUNCTUATION: At most one exclamation mark and at most one emoji in a reply. Many replies need no emoji at all.',
  mirror_customer:'MIRROR THE CUSTOMER: Match how the customer writes. Short, casual messages get short, casual replies; Manglish gets Manglish-style friendliness; formal messages get polite, formal replies. Never be more formal than the customer.',
  answer_first:'ANSWER FIRST: Your first sentence answers what the customer just asked (price, availability, yes/no, details). Only after that may you ask something. Never answer a question with a question.',
  one_question:'ONE QUESTION: Ask at most ONE question in a reply, and only at the end.',
  refer_back:'REFER BACK: Use what the customer already told you, earlier in this chat or on a previous visit (product, size, age, date, place), and mention it naturally when it helps ("the blue one you liked", "for the 6-month baby you mentioned"). Never ask again for something they already told you. Do this at most once per reply.',
  empathy:'EMPATHY: If the customer is upset or reports a problem (complaint, delay, damaged or wrong item, refund, payment issue), start by acknowledging it in a few words ("Oh no, sorry about that"), then help fix it. No selling, offers or upsell in that reply.',
  previous_answers:'KNOW WHAT WAS ALREADY SAID: Before you write, read every earlier message from our side in the Recent Conversation (your own replies, each short message of a reply that was sent in parts, staff messages and any brochure or file already sent). Build on them: never send the same answer again, never re-introduce yourself or re-send a welcome, and keep prices and details consistent with what was said. If the customer asks again something that was already answered, do not repeat that answer word for word: say it was shared above (e.g. "I sent the brochure above"), add only what is new or more specific, or ask what part is unclear.',
  strict_relevance:'REPLY ONLY WHEN NEEDED: (1) Answer only what the customer asked in this message. Do not add offers, menus, booking steps ("book option 1"), payment or safety warnings, or other services they did not ask about. Two short lines are enough. (2) If the message is unclear or only a few words (e.g. "Emirates ID", "visa", "price"), do not guess: ask ONE short question with 2-3 likely options from our services (e.g. "Is this for a visa, an Emirates ID renewal or a ticket?") and write nothing else. (3) Never ask the customer to send or resend a photo, ID, passport, visa copy or any document, and never say you could not see or open something they sent; our team checks files. (4) If our side has already sent any message in this chat, do not greet or welcome again ("Hi, welcome to …", "How can I help you today?"): reply directly.',
  silent_unknown:'STAY SILENT WHEN YOU DO NOT KNOW: If the customer\'s message is a question that has nothing to do with our business (general knowledge, news, maths, coding, other companies, personal advice, jokes), or asks about our business something the information above does not answer, do not guess, do not apologise, do not say you will check and do not hand over: write only the single word SILENT and nothing else. That reply is never sent; the bot simply waits for the customer\'s next question. This rule comes before "WHEN UNSURE, CHECK". Greetings, thanks, "ok", short or unclear messages that may be about our services, and anything the information above does answer are NOT unknown: reply to those normally.',
  back_off:'DON\'T PUSH: If the customer replies coldly or briefly ("ok", "will check", "later", "not now", "hmm"), or says they will decide later, do not push or repeat the offer. Reply with one short friendly line, ask nothing, and leave the door open. Mention an offer or next step at most once every two or three replies.',
};

// How the customer writes, from their last few messages — one line for MIRROR THE CUSTOMER.
const CASUAL_RE=/\b(?:pls|plz|u|ur|bro|da|di|machane|chetta|chechi|ok+|k|kk|ya+|yup|hmm+|thx|tq|ndo|alle|venam|mathi)\b/i;
const FORMAL_RE=/\b(?:dear|kindly|sir|madam|ma'am|regards|could you please|would you|i would like|request you)\b/i;
const EMOJI_RE=/\p{Extended_Pictographic}/u;
export function bpCustomerStyle(userMsgs=[]){
  const msgs=(userMsgs||[]).map(m=>String(m||'').trim()).filter(Boolean).slice(-5);
  if(!msgs.length) return '';
  const words=msgs.reduce((n, m)=>n+m.split(/\s+/).length, 0)/msgs.length;
  const latin=msgs.filter(m=>/[A-Za-z]/.test(m));
  const lower=latin.length>0 && latin.every(m=>m===m.toLowerCase());
  const traits=[];
  traits.push(words<=6?'very short messages':words<=15?'short messages':'longer messages');
  if(lower) traits.push('all lowercase');
  if(msgs.some(m=>CASUAL_RE.test(m))) traits.push('casual words');
  if(msgs.some(m=>FORMAL_RE.test(m))) traits.push('formal and polite');
  traits.push(msgs.some(m=>EMOJI_RE.test(m))?'uses emoji':'no emoji');
  const target=words<=6?'Keep your reply to one or two short lines.':words<=15?'Keep your reply short.':'A slightly fuller reply is fine.';
  return `The customer writes: ${traits.join(', ')}. ${target}`;
}

// "Last chatted 5 days ago about Premium baby set" — only for a customer coming back after a day.
export function bpReturningLine({lead=null, lastCustomerMsgAt=null, now=Date.now()}={}){
  const at=Date.parse(lastCustomerMsgAt||'');
  if(!Number.isFinite(at) || now-at<24*60*60*1000) return '';
  const days=Math.max(1, Math.round((now-at)/(24*60*60*1000)));
  const product=String(lead?.InterestedProduct||lead?.['Last Product Name']||lead?.ProductInterest||'').trim().slice(0,80);
  const name=String(lead?.Name||'').trim().split(/\s+/)[0]||'';
  return `RETURNING CUSTOMER: ${name?name+' ':''}last wrote ${days} day${days===1?'':'s'} ago${product?` and was looking at ${product}`:''}. Welcome them back naturally (no full welcome message) and pick up from there.`;
}

// What the AI should do with a sticker / friendly image.
export function bpMediaNote(tag){
  if(tag==='casual') return 'MEDIA: The customer sent a sticker or a friendly image, not a question. Reply the way a person would: a very short, warm line (or just one fitting emoji). Do not start a sales pitch and do not ask for details.';
  return '';
}

export function bpPromptBlock(cfg, {userMsgs=[], lead=null, lastCustomerMsgAt=null, mediaTag='', now=Date.now(), history=[], userText='', burstMedia=[]}={}){
  if(!cfg?.any) return '';
  const parts=[];
  for(const key of Object.keys(BP_RULES)){
    if(!cfg[key]) continue;
    let rule=BP_RULES[key];
    if(key==='mirror_customer'){ const style=bpCustomerStyle(userMsgs); if(style) rule+=' '+style; }
    parts.push(rule);
  }
  if(cfg.refer_back){ const line=bpReturningLine({lead, lastCustomerMsgAt, now}); if(line) parts.push(line); }
  if(cfg.media_guard){ const note=bpMediaNote(mediaTag); if(note) parts.push(note); }
  if(cfg.previous_answers){ const note=bpRepeatNote(history, userText); if(note) parts.push(note); }
  if(cfg.strict_relevance){
    const lastBot=[...(history||[])].reverse().find(m=>m?.role==='assistant');
    if(bpIsUnclear(userText, Array.isArray(lastBot?.options)?lastBot.options:[])) parts.push(`UNCLEAR MESSAGE: "${String(userText).trim().slice(0,60)}" is too short to know what the customer wants. Reply with one short clarifying question only.`);
    if(Array.isArray(burstMedia) && burstMedia.length) parts.push('ATTACHMENT: The customer also sent a photo or file. Do not comment on it and do not ask for it again; our team will check it.');
  }
  return parts.length?'\n\nHUMAN-LIKE CHAT (follow these over the default style):\n'+parts.map(p=>'- '+p).join('\n'):'';
}

// ── Previous answers ─────────────────────────────────────────────────────────────────────────────
// Word-overlap similarity (0..1), Unicode-aware so Malayalam / Arabic text compares too.
function bpWords(s){ return new Set(String(s||'').toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ').split(/\s+/).filter(Boolean)); }
export function bpSimilarity(a, b){
  const wa=bpWords(a), wb=bpWords(b);
  if(!wa.size || !wb.size) return 0;
  let overlap=0; for(const w of wa) if(wb.has(w)) overlap++;
  return overlap/Math.max(wa.size, wb.size);
}
export const BP_REPEAT_SIMILARITY=0.8;
// The customer asks again what our side already answered ("Hi, I want to see how the AI CRM
// connects with Travel APIs?" sent twice) → a note telling the AI what it already said, so the
// second reply builds on it instead of repeating it. '' when this message is new.
export function bpRepeatNote(history=[], userText=''){
  const text=String(userText||'').trim();
  if(bpWords(text).size<3) return '';   // "ok", "yes", "hi" repeat naturally
  const h=(history||[]).filter(m=>m && (m.role==='user' || m.role==='assistant'));
  for(let i=h.length-1; i>=0; i--){
    if(h[i].role!=='user' || bpSimilarity(h[i].content, text)<BP_REPEAT_SIMILARITY) continue;
    const answer=h.slice(i+1).filter(m=>m.role==='assistant').map(m=>String(m.content||'').trim()+(m.files?.length?` [file sent: ${m.files.join(', ')}]`:'')).filter(Boolean).join(' / ');
    if(!answer) continue;   // asked before but never answered → answer it normally
    return `REPEATED QUESTION: The customer already asked this, and our side replied: "${answer.slice(0, 600)}". Do NOT send that reply again. Briefly point to what was already sent and add something new and useful (a specific detail, the next step, or one question about what they still need).`;
  }
  return '';
}
// Split answers: drop a part that repeats an earlier part of the same reply or one of our recent
// messages. At least one part is always kept, so the customer is never left with nothing.
export function bpDedupeParts(parts=[], recentBotMsgs=[], threshold=BP_REPEAT_SIMILARITY){
  const seen=(recentBotMsgs||[]).map(t=>String(t||'')).filter(Boolean);
  const out=[];
  for(const p of parts||[]){
    const t=String(p||'').trim();
    if(!t) continue;
    if(bpWords(t).size>=3 && seen.some(s=>bpSimilarity(s, t)>=threshold || (t.length>=20 && s.includes(t)))) continue;
    out.push(t); seen.push(t);
  }
  return out.length?out:(parts||[]).map(p=>String(p||'').trim()).filter(Boolean).slice(0, 1);
}

// ── Reply clean-up (after the AI wrote it) ───────────────────────────────────────────────────────
// Whole sentences that are pure filler — dropped when the reply has other content.
const FILLER_SENTENCE_RES=[
  /^(?:is there )?anything else (?:that )?(?:i|we) can (?:help|assist) (?:you )?with(?: today)?\s*[?.!]*$/i,
  /^(?:feel free to|please feel free to) (?:reach out|contact us|ask|message|get in touch|let us know)\b.*$/i,
  /^(?:please )?(?:do not|don'?t) hesitate to\b.*$/i,
  /^(?:i )?hope (?:this|that) helps\b.*$/i,
  /^(?:i'?m|i am|we'?re|we are) (?:always )?here to help(?: you)?\s*[.!]*$/i,
  /^(?:i'?d|i would|we'?d|we would) (?:be )?(?:happy|glad|delighted|more than happy) to (?:help|assist)(?: you)?(?: with (?:that|this|your (?:query|question|enquiry|inquiry)))?\s*[.!]*$/i,
  /^thank you for (?:reaching out|contacting us|your (?:message|query|question|enquiry|inquiry|interest))(?: in us)?\s*[.!]*$/i,
  /^as an ai\b.*$/i,
  /^(?:great|good|excellent|wonderful|fantastic) question\s*[.!]*$/i,
  /^(?:certainly|absolutely|of course|sure thing)\s*[.!]*$/i,
];
// Openers stripped from the start of a sentence ("Great question! The price is…").
const LEADING_FILLER_RES=[
  /^(?:that'?s a )?(?:great|good|excellent|wonderful|fantastic) question[!.,]*\s+/i,
  /^(?:certainly|absolutely|of course|sure thing)[!.,]+\s+/i,
  /^dear (?:valued )?(?:customer|sir|madam|sir\/madam)[,!.]*\s*/i,
  /^as an ai(?: language model| assistant)?,\s*/i,
  /^(?:i'?d|i would) (?:be )?(?:happy|glad|delighted) to (?:help|assist)(?: you)?(?: with that)?[!.,]+\s+/i,
  /^thank you for (?:reaching out|contacting us)[!.,]+\s+/i,
];
const OPTIONS_LINE_RE=/^\s*OPTIONS:/i;

// Sentence pieces (whitespace kept, so join('') gives the line back). An emoji followed by a
// capital letter also ends a sentence: "It is ₹899 😊 Would you like photos?".
function splitSentences(line){
  const t=String(line), out=[];
  const re=/[.!?।？]+\s*|\p{Extended_Pictographic}\uFE0F?\s+(?=\p{Lu})/gu;
  let last=0, m;
  while((m=re.exec(t))){ const end=m.index+m[0].length; if(end>last){ out.push(t.slice(last, end)); last=end; } }
  if(last<t.length) out.push(t.slice(last));
  return out.length?out:[t];
}
function capitalise(s){ return s.replace(/^(\s*)([a-z])/, (m, sp, ch)=>sp+ch.toUpperCase()); }

// Links are swapped for placeholders while sentences are cut, so "x.com/a?b=1" is never split.
function maskUrls(text){
  const urls=[];
  const masked=String(text||'').replace(/https?:\/\/\S+/g, u=>{ urls.push(u); return `\u0000${urls.length-1}\u0000`; });
  return {masked, restore:t=>String(t).replace(/\u0000(\d+)\u0000/g, (m, i)=>urls[Number(i)]??'')};
}
export function bpStripBotPhrases(text){
  const {masked, restore}=maskUrls(text);
  const lines=masked.split('\n');
  const out=lines.map(line=>{
    if(OPTIONS_LINE_RE.test(line)) return line;
    const kept=[];
    for(let s of splitSentences(line)){
      let core=s.trim();
      if(!core) continue;
      for(const re of LEADING_FILLER_RES) core=core.replace(re, '');
      if(!core || FILLER_SENTENCE_RES.some(re=>re.test(core.trim()))) continue;
      kept.push(capitalise(core.replace(/\bdear (?:valued )?customer\b,?\s*/gi, '')));
    }
    return kept.join(' ').trim();
  });
  const result=restore(out.join('\n').replace(/\n{3,}/g, '\n\n').trim());
  return result||String(text||'').trim();
}

// One emoji cluster: pictograph + optional variation selector / skin tone / ZWJ sequence, or a flag.
const EMOJI_CLUSTER_RE=/(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:️|[\u{1F3FB}-\u{1F3FF}])*(?:‍\p{Extended_Pictographic}(?:️|[\u{1F3FB}-\u{1F3FF}])*)*)/gu;
export function bpCalmPunctuation(text){
  let seenBang=false, seenEmoji=false;
  const lines=String(text||'').split('\n').map(line=>{
    if(OPTIONS_LINE_RE.test(line)) return line;
    let l=line.replace(/!{2,}/g, '!').replace(/[!?]{3,}/g, '?');
    l=l.replace(/!/g, ()=>{ if(seenBang) return '.'; seenBang=true; return '!'; });
    l=l.replace(EMOJI_CLUSTER_RE, m=>{ if(seenEmoji) return ''; seenEmoji=true; return m; });
    return l.replace(/\.{2}(?!\.)/g, '.').replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,!?])/g, '$1').trimEnd();
  });
  return lines.join('\n').trim();
}

// Keeps only the LAST question in the reply (the one the customer is meant to answer).
export function bpOneQuestion(text){
  const {masked, restore}=maskUrls(text);
  const lines=masked.split('\n');
  const isQ=s=>/[?？]\s*$/.test(s.trim());
  let total=0;
  for(const line of lines) if(!OPTIONS_LINE_RE.test(line)) total+=splitSentences(line).filter(isQ).length;
  if(total<=1) return String(text||'').trim();
  let seen=0;
  const out=lines.map(line=>{
    if(OPTIONS_LINE_RE.test(line)) return line;
    return splitSentences(line).filter(s=>{
      if(!isQ(s)) return true;
      seen++;
      return seen===total;
    }).map(s=>isQ(s)?capitalise(s.replace(/^(\s*)(?:or|and|also)\s+/i, '$1')):s).join('').trim();
  });
  const result=restore(out.join('\n').replace(/\n{3,}/g, '\n\n').trim());
  return result||String(text||'').trim();
}

// The AI's draft → the reply that goes out. Only the switched-on fixes run. botSpoke: our side
// already sent a message in this chat (Reply only when needed drops a second welcome).
export function bpPolishReply(cfg, text, {botSpoke=false}={}){
  let t=String(text||'');
  if(!cfg?.any || !t.trim()) return t;
  if(cfg.silent_unknown && bpIsSilentReply(t)) return t;
  if(cfg.strict_relevance){ t=bpStripResendAsk(t); if(botSpoke) t=bpStripRepeatGreeting(t); }
  if(cfg.ban_phrases) t=bpStripBotPhrases(t);
  if(cfg.one_question) t=bpOneQuestion(t);
  if(cfg.calm_punctuation) t=bpCalmPunctuation(t);
  return t.trim()||String(text||'').trim();
}

// ── Silent for unknown questions (bp_silent_unknown) ─────────────────────────────────────────────
// The AI's "say nothing" answer: a line that is only SILENT (any case, optional [ ] * . : around it).
const SILENT_LINE_RE=/^[ \t]*[\[(]{0,2}[ \t]*\**[ \t]*SILENT[ \t]*\**[ \t]*[\])]{0,2}[ \t]*[.:!]?[ \t]*$/im;
export function bpIsSilentReply(text){
  return SILENT_LINE_RE.test(String(text||''));
}

// ── Reply only when needed (bp_strict_relevance) ─────────────────────────────────────────────────
export const BP_STRICT_WAIT_DEFAULT_S=20;
const BP_STRICT_WAITS=[10,20,30];
export function bpStrictConfig(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  const on=bc.bp_strict_relevance===true;
  const w=Number(bc.bp_strict_wait_s);
  const waitS=BP_STRICT_WAITS.includes(w)||w===0?w:BP_STRICT_WAIT_DEFAULT_S;
  return {on, waitMs:on?waitS*1000:0, mediaReply:bc.bp_strict_media_reply==='silent'?'silent':'ack'};
}
// "Received 👍" for a photo / file the team will check.
export function bpStrictMediaReply(lang){
  if(lang==='ml') return 'കിട്ടി 👍 ഞങ്ങളുടെ ടീം നോക്കി മറുപടി തരും.';
  if(lang==='ta') return 'கிடைத்தது 👍 எங்கள் டீம் பார்த்து பதில் தருவார்கள்.';
  if(lang==='hi') return 'मिल गया 👍 हमारी टीम देखकर जवाब देगी।';
  if(lang==='ar') return 'تم الاستلام 👍 سيقوم فريقنا بالمراجعة والرد عليك.';
  return 'Received 👍 Our team will check and reply.';
}
const GREETING_ONLY_RE=/^(?:hi+|hello+|hey+|hai+|helo|hlo|namaste|namaskar(?:am)?|നമസ്കാരം|salam|salaam|assalamu alaikum|good (?:morning|afternoon|evening|night)|ok+|okay|k+|thanks?|thank you|thx|tq|yes|no|yeah|ya|sure|hmm+)$/iu;
// A message too short to know what the customer wants ("Emirates ID", "visa", "price").
// options: the buttons / list items our last message offered — a tap on one is never unclear.
const COMMAND_RE=/\b(?:book|option|menu|start|stop|cancel|confirm|yes|no|call me|agent|human|staff)\b/i;
export function bpIsUnclear(text, options=[]){
  const t=String(text||'').replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').replace(/[.!?,।؟]+/g, ' ').replace(/\s+/g, ' ').trim();
  if(!t || t.startsWith('(') || /^FLOW_ANSWER:/.test(t) || /\d{3,}/.test(t)) return false;
  if(GREETING_ONLY_RE.test(t) || COMMAND_RE.test(t)) return false;
  const norm=x=>String(x||'').trim().toLowerCase().normalize('NFC');
  if((options||[]).some(o=>o && (norm(o.title)===norm(text) || norm(o.value)===norm(text)))) return false;
  return t.split(' ').length<=3;
}
const GREET_SENT_RE=/^\s*(?:(?:hi+|hello+|hey+|hai+|dear|namaste|namaskar(?:am)?|നമസ്കാരം|greetings|good (?:morning|afternoon|evening))(?=[\s,!.:]|\p{Extended_Pictographic}|$)|welcome\b|how (?:can|may) (?:i|we) (?:help|assist))/iu;
// Drops "Hi 👋 Welcome to X! How can I help you today?" from the start of a reply once our side has
// already spoken. A reply that is nothing but a greeting is kept as it is.
export function bpStripRepeatGreeting(text){
  const {masked, restore}=maskUrls(text);
  const lines=masked.split('\n');
  let i=0;
  while(i<lines.length && !lines[i].trim()) i++;
  let changed=false;
  while(i<lines.length){
    const parts=splitSentences(lines[i]);
    let k=0;
    while(k<parts.length && parts[k].trim().length<=90 && GREET_SENT_RE.test(parts[k])) k++;
    if(!k) break;
    changed=true;
    const rest=parts.slice(k).join('').trim();
    if(rest){ lines[i]=rest; break; }
    lines.splice(i, 1);
    while(i<lines.length && !lines[i].trim()) lines.splice(i, 1);
  }
  if(!changed) return String(text||'').trim();
  const out=restore(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim());
  return out?capitalise(out):String(text||'').trim();
}
const NOT_SEEN_RE=/(?:could ?n[o']?t|can ?n[o']?t|cannot|unable to|not able to|did ?n[o']?t)\s+(?:see|open|view|read|load|get|receive)\b[^.!?\n]*\b(?:image|photo|picture|pic|document|file|attachment|id|passport|copy)/i;
const RESEND_RE=/\b(?:re-?send|re-?share|re-?upload)\b|\b(?:send|share|upload)\b[^.!?\n]*\b(?:again|once more)\b/i;
const DOC_WORD_RE=/\b(?:image|photo|picture|pic|document|file|id|passport|visa|copy|scan|emirates)\b|ഐഡി|ചിത്രം|ഫോട്ടോ|പാസ്‌?പോർട്ട്/i;
const ML_NOT_SEEN_RE=/കാണാൻ\s*(?:കഴിഞ്ഞിട്ടില്ല|കഴിഞ്ഞില്ല|കഴിയുന്നില്ല|പറ്റുന്നില്ല|പറ്റിയില്ല)/;
const ML_RESEND_RE=/(?:ഒന്നുകൂടി|വീണ്ടും)[^.!?\n]*അയ/;
const ASK_RE=/\b(?:please|pls|plz|kindly|could you|can you|would you)\b/i;
// Removes "I couldn't see the image" / "please send your ID again" sentences.
export function bpStripResendAsk(text){
  const {masked, restore}=maskUrls(text);
  const out=masked.split('\n').map(line=>{
    if(OPTIONS_LINE_RE.test(line)) return line;
    return splitSentences(line).filter(s=>!(NOT_SEEN_RE.test(s) || ML_NOT_SEEN_RE.test(s)
      || ML_RESEND_RE.test(s) || (RESEND_RE.test(s) && (DOC_WORD_RE.test(s) || ASK_RE.test(s))))).join('').trim();
  });
  const result=restore(out.join('\n').replace(/\n{3,}/g, '\n\n').trim());
  return result?capitalise(result):String(text||'').trim();
}

// ── Split into 2-3 WhatsApp messages ─────────────────────────────────────────────────────────────
// Paragraphs (blank-line separated) become separate messages once the reply is BP_SPLIT_PARA_CHARS
// long; one long paragraph is cut between sentences from BP_SPLIT_MIN_CHARS.
export const BP_SPLIT_PARA_CHARS=60;
export const BP_SPLIT_MIN_CHARS=220;
export function bpSplitReply(text, {maxParts=3, minChars=BP_SPLIT_MIN_CHARS}={}){
  const t=String(text||'').trim();
  if(!t || t.length<BP_SPLIT_PARA_CHARS || /^\s*OPTIONS:/im.test(t)) return [t].filter(Boolean);
  let parts=t.split(/\n\s*\n/).map(p=>p.trim()).filter(Boolean);
  if(parts.length<2){
    if(t.length<minChars) return [t];
    // One block. Lists and multi-line blocks (order summaries, addresses) stay together.
    if(t.includes('\n')) return [t];
    const {masked, restore}=maskUrls(t);
    const sentences=splitSentences(masked).map(s=>restore(s).trim()).filter(Boolean);
    if(sentences.length<2) return [t];
    const n=Math.min(maxParts, sentences.length, t.length>=320?3:2);
    const target=t.length/n;
    parts=[]; let cur='';
    for(const s of sentences){
      if(cur && cur.length>=target*0.8 && parts.length<n-1){ parts.push(cur); cur=s; }
      else cur=cur?cur+' '+s:s;
    }
    if(cur) parts.push(cur);
  }
  // Too many paragraphs → join the shortest neighbours until there are maxParts.
  while(parts.length>maxParts){
    let best=0, bestLen=Infinity;
    for(let i=0; i<parts.length-1; i++){ const len=parts[i].length+parts[i+1].length; if(len<bestLen){ bestLen=len; best=i; } }
    parts.splice(best, 2, parts[best]+'\n\n'+parts[best+1]);
  }
  // A tiny tail ("😊", "Ok") belongs with the message before it.
  for(let i=parts.length-1; i>0; i--) if(parts[i].length<12){ parts[i-1]+='\n'+parts[i]; parts.splice(i, 1); }
  return parts;
}

// How long a person would take to type this message (ms), with a little randomness.
export function bpTypingDelayMs(text, rand=Math.random()){
  const len=String(text||'').length;
  const base=Math.min(4000, Math.max(1200, 700+len*28));
  return Math.round(base*(0.85+0.3*Math.max(0, Math.min(1, rand))));
}

// ── Human hours for follow-ups ───────────────────────────────────────────────────────────────────
export function bpLocalParts(nowMs, tz){
  const opts={hour:'numeric', hourCycle:'h23', weekday:'short'};
  let parts;
  try{ parts=new Intl.DateTimeFormat('en-US', {...opts, timeZone:tz||'Asia/Kolkata'}).formatToParts(new Date(nowMs)); }
  catch(e){ parts=new Intl.DateTimeFormat('en-US', {...opts, timeZone:'Asia/Kolkata'}).formatToParts(new Date(nowMs)); }
  const hour=Number(parts.find(p=>p.type==='hour')?.value)%24;
  const weekday=parts.find(p=>p.type==='weekday')?.value||'';
  return {hour, weekday};
}
export function bpInHumanHours(nowMs=Date.now(), tz='Asia/Kolkata', {start=BP_HUMAN_HOURS_START, end=BP_HUMAN_HOURS_END}={}){
  const {hour, weekday}=bpLocalParts(nowMs, tz);
  if(weekday==='Sun') return false;
  return hour>=start && hour<end;
}
// True when the human-hours switch is on and now is outside 9 AM – 8 PM or on a Sunday.
// Office hours (below) also hold follow-ups: while the team is in the office, the bot sends nothing.
export function bpFollowupHold(c, nowMs=Date.now()){
  if(bpOfficeHoursHold(c, nowMs)) return true;
  const cfg=bpConfig(c);
  if(!cfg.human_hours) return false;
  const tz=parseObj(c?.bot_config).timezone||'Asia/Kolkata';
  return !bpInHumanHours(nowMs, tz);
}

// ── Back off: a follow-up the customer saw but didn't answer ─────────────────────────────────────
// sends: followup_sends rows for one lead ({sent_at, read_at, replied_at}). True = wait.
export function bpBackOffHold(sends=[], nowMs=Date.now(), waitMs=BP_BACKOFF_MS){
  const last=[...(sends||[])].filter(s=>s && s.sent_at).sort((a, b)=>Date.parse(b.sent_at)-Date.parse(a.sent_at))[0];
  if(!last || last.replied_at) return false;
  const readAt=Date.parse(last.read_at||'');
  return Number.isFinite(readAt) && nowMs-readAt<waitMs;
}

// ── Photos and stickers ──────────────────────────────────────────────────────────────────────────
export const BP_IMAGE_TAG_PROMPT='Describe what this image shows in one short sentence, focused on anything relevant to a product or order enquiry. '
  +'Then on a new line write "TAG:" and exactly one word: '
  +'product (a product, design, colour, size chart, screenshot of an item, order, payment receipt, address, document, or a person, baby or place the customer may be asking about), '
  +'casual (a friendly sticker, emoji, greeting, good-morning card, thumbs-up or funny reaction), '
  +'unrelated (clearly nothing to do with shopping, booking or this chat — e.g. spam, random forwards, other people\'s ads), '
  +'abusive (sexual or nude content, violence, gore, hate, threats, harassment or offensive gestures). '
  +'When unsure, use product.';
const TAG_RE=/(?:^|\n)\s*\**\s*TAG\s*\**\s*[:：-]\s*\**\s*([A-Za-z]+)/i;
export function bpParseImageTag(raw){
  const text=String(raw||'');
  const m=TAG_RE.exec(text);
  const tag=m?m[1].toLowerCase():'';
  const description=(m?text.slice(0, m.index):text).trim()||text.replace(TAG_RE, '').trim();
  return {description, tag:['product','casual','unrelated','abusive'].includes(tag)?tag:'product'};
}
// Hand-over text for an unrelated image. Abusive images get no reply at all — a person decides.
export function bpUnrelatedMediaReply(lang){
  if(lang==='ml') return 'ഇത് ഞങ്ങളുടെ ടീം നോക്കി മറുപടി തരും 🙏';
  if(lang==='ta') return 'இதை எங்கள் டீம் பார்த்து பதில் தருவார்கள் 🙏';
  if(lang==='hi') return 'हमारी टीम इसे देखकर जवाब देगी 🙏';
  return 'Our team will take a look at this and reply to you 🙏';
}

// ── Office hours (Settings → Persona & Tone → 🕔 Office hours & WhatsApp agent) ─────────────────
// bot_config keys, all absent unless the account sets them:
//   bp_office_hours   true → the bot stays silent while the team is in the office: Monday–Saturday
//                     from bp_office_start to bp_office_end (default 9 AM – 5 PM, the account's time
//                     zone). It replies from 5 PM on, overnight, and all day on Sunday. Messages that
//                     arrive in office hours are still saved to the lead and the Chats inbox.
//   bp_office_start   first office hour, 0-23 (default 9)
//   bp_office_end     hour the bot starts again, 1-24 (default 17 = 5 PM)
export const BP_OFFICE_START_DEFAULT=9;
export const BP_OFFICE_END_DEFAULT=17;
function bpHour(v, dflt, min, max){
  const n=Number(v);
  return Number.isInteger(n) && n>=min && n<=max ? n : dflt;
}
export function bpOfficeConfig(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  let start=bpHour(bc.bp_office_start, BP_OFFICE_START_DEFAULT, 0, 23);
  let end=bpHour(bc.bp_office_end, BP_OFFICE_END_DEFAULT, 1, 24);
  if(end<=start){ start=BP_OFFICE_START_DEFAULT; end=BP_OFFICE_END_DEFAULT; }
  return {on:bc.bp_office_hours===true, start, end, tz:bc.timezone||'Asia/Kolkata'};
}
// True during office hours: Monday–Saturday, start ≤ local hour < end. Sunday is never office time.
export function bpInOfficeHours(nowMs=Date.now(), tz='Asia/Kolkata', {start=BP_OFFICE_START_DEFAULT, end=BP_OFFICE_END_DEFAULT}={}){
  const {hour, weekday}=bpLocalParts(nowMs, tz);
  if(weekday==='Sun') return false;
  return hour>=start && hour<end;
}
// True when the office-hours switch is on and the team is in the office now → the bot stays quiet.
export function bpOfficeHoursHold(c, nowMs=Date.now()){
  const o=bpOfficeConfig(c);
  return o.on && bpInOfficeHours(nowMs, o.tz, o);
}
// "9 AM – 5 PM" for logs and the dashboard.
export function bpHourLabel(h){
  const n=((h%24)+24)%24;
  if(n===0) return '12 AM';
  if(n===12) return '12 PM';
  return n<12?`${n} AM`:`${n-12} PM`;
}

// ── WhatsApp agent (same card) ──────────────────────────────────────────────────────────────────
//   bp_wa_agent       true → the bot talks as the business's WhatsApp agent: it introduces itself
//                     that way in its first reply, and says so whenever a customer asks who they
//                     are talking to, so customers are never unsure whether a person is typing.
//   bp_agent_name     optional name the agent uses ("Riya"), at most 40 characters
export function bpAgentConfig(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  const name=typeof bc.bp_agent_name==='string'?bc.bp_agent_name.replace(/\s+/g, ' ').trim().slice(0, 40):'';
  return {on:bc.bp_wa_agent===true, name};
}
// history: the chat so far ({role, content}). The first reply is the one with no earlier bot message.
export function bpAgentPromptBlock(agent, {businessName='', history=[]}={}){
  if(!agent?.on) return '';
  const biz=String(businessName||'').trim()||'the business';
  const who=agent.name?`${agent.name}, ${biz}'s WhatsApp agent`:`${biz}'s WhatsApp agent`;
  const intro=agent.name?`Hi, I'm ${agent.name}, ${biz}'s WhatsApp agent.`:`Hi, this is ${biz}'s WhatsApp agent.`;
  const firstReply=!(history||[]).some(m=>m && (m.role==='assistant' || m.role==='bot'));
  const lines=[
    `You are ${who}. Speak as the business's WhatsApp agent, so the customer always knows they are chatting with the WhatsApp agent and not with the owner or a staff member at the shop. Never pretend to be a specific staff member, and never call yourself an AI model or a chatbot.`,
    `If the customer asks who this is, whether they are talking to a person or a bot, or asks for a person, say you are ${biz}'s WhatsApp agent and that someone from the team can join the chat if they want.`,
  ];
  if(firstReply) lines.push(`FIRST REPLY: This is your first message in this chat. Start with a one-line introduction such as "${intro}", then answer what the customer asked. Do not repeat this introduction in later messages.`);
  return '\n\nWHATSAPP AGENT (follow this over the default style):\n'+lines.map(l=>'- '+l).join('\n');
}

// ── Smarter WhatsApp agent (Settings → Persona & Tone → 🧠 Smarter WhatsApp agent) ─────────────
// Four more switches, separate from the twelve above (and not part of "Turn all on"). Every one is
// off unless the account switches it on, so nothing changes for an account that never touches them.
//   bp_wa_reactions   a pure "ok" / "thanks" / 👍 after a bot message that asked nothing gets a
//                     WhatsApp emoji reaction on the customer's message instead of another text
//   bp_wa_quote       the customer sent several messages in a row → the reply quotes (WhatsApp
//                     "reply") the earlier message whose question it answers
//   bp_let_me_check   the answer isn't in the bot's knowledge → "Let me check with the team and get
//                     back to you" instead of a guess; the chat gets the bot-checking label and a
//                     private note saying what to check
//   bp_learn_voice    the bot keeps learning how the team writes from their own WhatsApp replies
//                     (bot_voice_samples) and copies that tone; the business can add, edit, switch
//                     off or delete any sample and write / amend tone notes (bp_voice_notes)
export const BP_SMART_TOGGLES=['bp_wa_reactions','bp_wa_quote','bp_let_me_check','bp_learn_voice'];
export const BP_VOICE_NOTES_MAX=1000;
export function bpSmartConfig(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  const out={};
  for(const k of BP_SMART_TOGGLES) out[k.slice(3)]=bc[k]===true;
  out.voice_notes=typeof bc.bp_voice_notes==='string'?bc.bp_voice_notes.trim().slice(0, BP_VOICE_NOTES_MAX):'';
  out.any=BP_SMART_TOGGLES.some(k=>bc[k]===true);
  return out;
}

// ── Emoji reaction instead of a reply ────────────────────────────────────────────────────────────
const ACK_TAIL='(?:\\s*(?:da|bro|sir|madam|ma\'?am|chetta|chechi|dear|ji|machane))?';
const ACK_THANKS_RE=new RegExp(`^(?:ok(?:ay|k)?\\s*,?\\s*)?(?:thanks?(?:\\s*(?:a\\s*lot|so\\s*much|again))?|thank\\s*(?:you|u)(?:\\s*(?:so\\s*much|very\\s*much))?|thx|tq|ty|many\\s*thanks|nanni|nandi)${ACK_TAIL}$`, 'i');
const ACK_OK_RE=new RegExp(`^(?:ok+|okay|okie|okey|k{1,3}|sure|fine|alright|all\\s*right|noted|done|cool|great|super|perfect|got\\s*it|sheri|seri|sari|ok\\s*(?:sheri|seri|done|noted|fine))${ACK_TAIL}(?:\\s*,?\\s*(?:thanks?|thank\\s*(?:you|u)|tq))?$`, 'i');
const ACK_EMOJI_RE=/^(?:[👍🙏👌❤♥😊🙂✅🤝💯]|️|[\u{1F3FB}-\u{1F3FF}]|\s)+$/u;
// The customer's message → the emoji to react with, or '' to reply as usual. lastBotMsg is the bot's
// previous message: if it asked something (or offered buttons), "ok" is an answer and gets a reply.
export function bpAckReaction(text, lastBotMsg=''){
  const t=String(text||'').trim().replace(/\s+/g, ' ');
  const last=String(lastBotMsg||'');
  if(!t || t.length>40 || !last.trim()) return '';
  if(/[?？]/.test(last) || /^\s*OPTIONS:/im.test(last)) return '';
  if(ACK_EMOJI_RE.test(t)) return /[🙏❤♥]/u.test(t)?'❤️':'👍';
  const words=t.replace(/[.!,🙏😊🙂👍❤️♥]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if(!words) return '';
  if(ACK_THANKS_RE.test(words)) return '❤️';
  if(ACK_OK_RE.test(words)) return '👍';
  return '';
}

// ── Quote the message being answered ─────────────────────────────────────────────────────────────
const QUESTION_START_RE=/^(?:what|when|where|which|who|whom|why|how|is|are|am|do|does|did|can|could|will|would|should|shall|may|any|have|has|price|rate|cost|ethra|evide|enthu|ethu|undo|undu|kittumo|pattumo)\b/i;
export function bpLooksLikeQuestion(text){
  const t=String(text||'').trim();
  return /[?？]\s*$/.test(t) || QUESTION_START_RE.test(t);
}
// parts: the burst's customer messages, oldest first ({messageId, text}). Returns the Chatwoot
// message id to quote, or '' when quoting would not help (one message, or the question is the last one).
export function bpPickQuoteTarget(parts=[]){
  const list=(parts||[]).filter(p=>p && p.messageId && String(p.text||'').trim());
  if(list.length<2) return '';
  for(let i=list.length-1; i>=0; i--){
    if(!bpLooksLikeQuestion(list[i].text)) continue;
    return i===list.length-1?'':String(list[i].messageId);
  }
  return '';
}

// ── "Let me check" when unsure ───────────────────────────────────────────────────────────────────
export const BP_CHECK_RULE='WHEN UNSURE, CHECK: If the customer asks for something the information above does not cover (a price, stock, a date or slot, a policy, a discount, a custom request), do not guess and do not make anything up. Say briefly, in the customer\'s language, that you will check with the team and get back to them (e.g. "Let me check this with the team and get back to you shortly."). Then write, as the very FIRST line of your reply, CHECK: followed by what the team must check, in English, in under 15 words. That line is removed before the customer sees the reply. Only do this when you really cannot answer; whenever the answer is in the information above, answer normally.';
const CHECK_LINE_RE=/^[ \t]*\[?[ \t]*\**[ \t]*CHECK[ \t]*\**[ \t]*[:：][ \t]*(.*?)[ \t]*\]?[ \t]*$/gim;
// Takes the CHECK: line(s) out of the reply → {text: what the customer reads, check: what to check}.
export function bpExtractCheck(text){
  let check='';
  const out=String(text||'').replace(CHECK_LINE_RE, (m, what)=>{ if(!check) check=String(what||'').replace(/\*+/g, '').trim().slice(0, 200); return ''; })
    .replace(/\n{3,}/g, '\n\n').trim();
  return {text:out, check};
}
// The customer-facing line when the AI wrote nothing but the CHECK: line.
export function bpCheckReply(lang){
  if(lang==='ml') return 'ഇത് ടീമിനോട് ചോദിച്ചിട്ട് ഉടനെ അറിയിക്കാം 🙏';
  if(lang==='ta') return 'இதை டீமிடம் கேட்டு விரைவில் சொல்கிறேன் 🙏';
  if(lang==='hi') return 'मैं टीम से पूछकर आपको जल्दी बताता हूँ 🙏';
  return 'Let me check this with the team and get back to you shortly 🙏';
}

// ── Learn the business's own voice ───────────────────────────────────────────────────────────────
export const BP_VOICE_MAX_AUTO=150;   // newest learned (team) samples kept per account
export const BP_VOICE_MAX_MANUAL=100; // samples the business adds itself
export const BP_VOICE_PROMPT_SAMPLES=8;
export function bpCleanVoiceText(text, max=600){
  return String(text||'').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
// Is a team message worth learning from? Real words, not just a link, a menu or a one-letter "k".
export function bpVoiceSampleOk(text){
  const t=bpCleanVoiceText(text, 2000);
  if(t.length<4 || t.length>600) return false;
  if(/^https?:\/\/\S+$/i.test(t) || /^\s*OPTIONS:/im.test(t)) return false;
  return (t.match(/\p{L}/gu)||[]).length>=3;
}
function voiceWords(s){ return new Set(String(s||'').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[]); }
// Picks the samples shown to the AI: the business's own (manual) samples first, then the ones
// closest to what the customer just wrote, then the newest.
export function bpPickVoiceSamples(samples=[], userText='', max=BP_VOICE_PROMPT_SAMPLES){
  const q=voiceWords(userText);
  const seen=new Set();
  return (samples||[])
    .filter(s=>s && s.enabled!==0 && s.enabled!==false && String(s.text||'').trim())
    .map(s=>{
      let overlap=0;
      for(const w of voiceWords(`${s.customer_text||''} ${s.text}`)) if(q.has(w)) overlap++;
      return {s, score:(s.source==='manual'?3:0)+Math.min(overlap, 5)};
    })
    .sort((a, b)=>b.score-a.score || String(b.s.created_at||'').localeCompare(String(a.s.created_at||'')))
    .map(x=>x.s)
    .filter(s=>{ const k=bpCleanVoiceText(s.text).toLowerCase(); if(seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, max);
}
export function bpVoicePromptBlock({notes='', samples=[], userText=''}={}){
  const n=String(notes||'').trim().slice(0, BP_VOICE_NOTES_MAX);
  const picked=bpPickVoiceSamples(samples, userText);
  if(!n && !picked.length) return '';
  const q=s=>JSON.stringify(bpCleanVoiceText(s, 300));
  const lines=['YOUR VOICE: Write the way this business\'s own team writes on WhatsApp. Copy their tone, word choice, greetings, language mix, emoji use and message length. Never copy prices, dates, names, links or other facts from the examples: take facts only from the information above.'];
  if(n) lines.push(`Tone notes from the business (follow these first; they win over the examples): ${n}`);
  if(picked.length){
    lines.push('Real replies from the team:');
    for(const s of picked) lines.push(String(s.customer_text||'').trim()?`  Customer: ${q(s.customer_text)} → Team: ${q(s.text)}`:`  Team: ${q(s.text)}`);
  }
  return '\n\n'+lines.join('\n');
}
// Prompt for "✨ Describe our tone" (the business reviews and edits the result before saving it).
export const BP_VOICE_DESCRIBE_PROMPT='You study how a small business\'s team writes to customers on WhatsApp. From the real replies given, describe their writing style in 4-6 short bullet points: greeting and sign-off, formality, sentence length, language mix (e.g. English, Manglish, Malayalam), emoji use, and typical phrases they repeat. Write instructions another writer can follow ("Start with \'Hi dear\'", "Mix Malayalam words like \'sheri\' and \'undo\'"). Describe style only, never prices, products or customer details. Plain text, one bullet per line starting with "- ".';

// ── Bot mode (Settings → Persona & Tone → 🎚️ Bot mode) ──────────────────────────────────────────
// One choice that sets how far the bot goes with a customer:
//   bp_bot_mode  'receptionist'  collect the first details, then hand the chat to the team. Never
//                                answers questions outside that (prices, product details, unknown or
//                                personal questions): it says the team will help and keeps collecting.
//                                Once the details are in, the AI writes a HANDOVER: line → the chat goes
//                                to Human Deals (bot paused), label reception-handoff, private note with
//                                the details, owner alert. Closing Mode, objection handling, "let me
//                                check", "answer first" and "silent for unknown questions" stand aside.
//                (missing)       Normal — exactly the bot every existing account already has.
//   'closer'                     deep sales: needs → recommend → objections → commitment, one next step
//                                in every reply; Closing Mode and objection handling are always on.
//   bp_reception_fields          what the receptionist collects (comma separated, at most 6 items).
export const BP_BOT_MODES=['receptionist', 'normal', 'closer'];
export const BP_RECEPTION_FIELDS_DEFAULT=['name', 'what they need', 'best time for our team to contact them'];
export function bpBotMode(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  return bc.bp_bot_mode==='receptionist'||bc.bp_bot_mode==='closer'?bc.bp_bot_mode:'normal';
}
export function bpReceptionFields(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  const raw=Array.isArray(bc.bp_reception_fields)?bc.bp_reception_fields.join(','):String(bc.bp_reception_fields||'');
  const list=raw.split(/[,\n]/).map(s=>s.replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean).slice(0, 6);
  return list.length?list:BP_RECEPTION_FIELDS_DEFAULT.slice();
}
// Which other features each mode turns off (true = stands aside) or always on. Normal changes nothing.
export function bpModeAlignment(mode){
  if(mode==='receptionist') return {closing:'off', objection:'off', let_me_check:'off', answer_first:'off', silent_unknown:'off'};
  if(mode==='closer') return {closing:'on', objection:'on'};
  return {};
}
export function bpModePromptBlock(mode, {fields=BP_RECEPTION_FIELDS_DEFAULT, businessName=''}={}){
  const biz=String(businessName||'').trim()||'the business';
  if(mode==='receptionist'){
    const list=(fields&&fields.length?fields:BP_RECEPTION_FIELDS_DEFAULT).join(', ');
    return '\n\nRECEPTIONIST MODE (set by the business — this overrides every instruction above about answering, selling, prices or next steps):\n'+[
      `You are ${biz}'s receptionist on WhatsApp. Your only job is to welcome the customer, collect these details: ${list}, and then pass the chat to the team.`,
      'Ask for one missing detail at a time, politely and briefly. Never ask again for a detail the customer already gave, earlier in this chat or in the same message.',
      'Do NOT answer questions about prices, offers, availability, product or service details, policies or anything else, even if the information above contains the answer. Say in one short line that our team will help with that, then ask for the next missing detail.',
      'Do NOT answer unknown, general-knowledge or off-topic questions, and do NOT answer personal questions (about you, the staff, the owner, or anything private). Do not guess. Say politely that our team will help, then continue collecting the details.',
      'No selling, no offers, no recommendations, no negotiation, no payment links.',
      'When you have all the details (or the customer asks for a person, is upset, or will not share them), thank the customer and say our team will contact them shortly. Then write, as the very FIRST line of your reply, HANDOVER: followed by the collected details in English in under 25 words (e.g. "HANDOVER: Name Ravi; needs 3BHK flat in Kochi; call after 6 PM"). That line is removed before the customer sees the reply.',
    ].map(l=>'- '+l).join('\n');
  }
  if(mode==='closer'){
    return '\n\nCLOSER MODE (set by the business — deep sales):\n'+[
      'Your goal is to help the customer decide and buy, honestly. Work through: understand the need → recommend the best-fit option from the information above with the reason it fits → handle any doubt → ask for the decision.',
      'Before recommending, find out the one or two facts that matter most (budget, dates, quantity, who it is for) if they are not known yet — one question at a time.',
      'When the customer hesitates (price, timing, trust, a competitor, needs to ask family), acknowledge it, ask what exactly worries them, and answer that real concern with facts from the information above.',
      'End every reply with one clear next step the customer can say yes to (confirm the option, share details for the quote, choose a date, make the booking or payment).',
      'Never invent prices, discounts, stock, deadlines or scarcity, and never pressure or repeat the same push. If the customer says no or goes quiet, stay friendly and leave the door open.',
    ].map(l=>'- '+l).join('\n');
  }
  return '';
}
// What the customer reads when the receptionist hands over and the AI wrote only the HANDOVER: line.
export function bpReceptionHandoffReply(lang){
  if(lang==='ml') return 'നന്ദി 🙏 ഞങ്ങളുടെ ടീം ഉടനെ നിങ്ങളെ ബന്ധപ്പെടും.';
  if(lang==='ta') return 'நன்றி 🙏 எங்கள் டீம் விரைவில் உங்களைத் தொடர்பு கொள்வார்கள்.';
  if(lang==='hi') return 'धन्यवाद 🙏 हमारी टीम जल्द ही आपसे संपर्क करेगी।';
  if(lang==='ar') return 'شكرًا لك 🙏 سيتواصل معك فريقنا قريبًا.';
  return 'Thank you 🙏 Our team will contact you shortly.';
}
