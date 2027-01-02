// ── Voice Pro (Settings → Voice → 🎛️ Voice options) ─────────────────────────────────────────────
// Optional switches on top of live voice-to-voice replies (worker.js engineLiveVoiceAudio /
// engineDeliverReply). Every switch is OFF unless the account turns it on, so an account that never
// opens this card keeps exactly the old behaviour. Stored as bot_config keys (deleted when off), the
// same shape as Human-like chat (bot-persona.js). This module is pure — no worker.js imports — so
// every rule is unit-tested on its own; worker.js does the wiring (API calls, sending, D1).
//
// bot_config keys:
//   vx_voice_choice      use the chosen Sarvam speaker (vx_speaker, per-language vx_speakers) and
//                        speed (vx_pace) instead of the default female voice at normal speed
//   vx_speak_prices      say prices out loud ("AED 1,200" → "1200 dirhams") instead of leaving them
//                        out of the voice note (the caption still shows them)
//   vx_pronounce         fix how names are said, from vx_pronounce_list ("LeadVyne = Lead Vine")
//   vx_typing            the customer sees "typing…" while the voice note is being made
//   vx_shared_cache      keep made voice notes for 30 days so a repeated answer is sent at once and
//                        Sarvam is not paid twice for it
//   vx_free_backup       when Sarvam fails or is slow, try the free voices (Piper, AI4Bharat)
//                        before giving up and sending text
//   vx_match_length      a short question gets a short spoken answer; an upset customer gets a calm
//                        tone (the full answer still follows in text)
//   vx_mixed_lang        Manglish / Hinglish replies written in English letters are turned into the
//                        language's own script first, so they are read with the right accent
//   vx_fast_chunks       a long spoken answer is made in 2-3 parts at the same time and sent as
//                        2-3 short voice notes — faster, and less often "too slow, sent as text"
//   vx_brand_voice       reply in the business's own cloned voice (ElevenLabs voice id
//                        vx_brand_voice_id, model vx_brand_model; key saved in Settings → Voice)
//   vx_staff_voice       Chats → ▾ next to Send → "Send as voice note": the team types, the
//                        customer gets a voice note
//   vx_wa_voice_note     recordings from Chats and the bot's voice replies on a Leadvyne-direct number
//                        arrive as WhatsApp voice notes (mic, waveform), not as audio files
//   vx_summary_more_langs the end-of-chat voice summary also for Tamil, Telugu, Kannada, Bengali,
//                        Gujarati, Marathi, Punjabi, Odia and English (Sarvam voice)
//   vx_intro_voice       text chats too: the first reply to a new customer also goes as a voice note
//   vx_outro_voice       text chats too: the reply to a goodbye / thank-you also goes as a voice note
//   vx_text_voice_only   intro/goodbye voice notes go without the same text after them

export const VX_TOGGLES=['vx_voice_choice','vx_speak_prices','vx_pronounce','vx_typing','vx_shared_cache','vx_free_backup',
  'vx_match_length','vx_mixed_lang','vx_fast_chunks','vx_brand_voice','vx_staff_voice','vx_summary_more_langs',
  'vx_intro_voice','vx_outro_voice','vx_text_voice_only','vx_wa_voice_note'];

// Sarvam bulbul speakers offered in the picker. Any other name can be typed in; if Sarvam does not
// know it, engineSarvamTts's retry drops it and Sarvam's default voice is used.
export const VX_SPEAKERS={
  female:['anushka','manisha','vidya','arya'],
  male:['abhilash','karun','hitesh'],
};
export const VX_LANGS=['en','ml','hi','ta','te','kn','bn','gu','mr','pa','or'];
export const VX_BRAND_MODELS=['eleven_multilingual_v2','eleven_flash_v2_5','eleven_v3'];
export const VX_PACE_MIN=0.7, VX_PACE_MAX=1.5;

function parseObj(raw){
  if(raw && typeof raw==='object') return raw;
  try{ const o=JSON.parse(raw||'{}'); return o&&typeof o==='object'?o:{}; }catch(e){ return {}; }
}
const cleanSpeaker=s=>String(s||'').toLowerCase().replace(/[^a-z0-9_-]/g,'').slice(0,30);

// Reads the switches off a client row (or a bot_config object/string). Keys lose their "vx_" prefix.
export function vxConfig(cOrBotConfig){
  const bc=parseObj(cOrBotConfig&&Object.prototype.hasOwnProperty.call(cOrBotConfig,'bot_config')?cOrBotConfig.bot_config:cOrBotConfig);
  const out={};
  for(const k of VX_TOGGLES) out[k.slice(3)]=bc[k]===true;
  out.any=VX_TOGGLES.some(k=>bc[k]===true);
  out.speaker=cleanSpeaker(bc.vx_speaker);
  const by=parseObj(bc.vx_speakers);
  out.speakers={};
  for(const l of VX_LANGS){ const s=cleanSpeaker(by[l]); if(s) out.speakers[l]=s; }
  const pace=Number(bc.vx_pace);
  out.pace=Number.isFinite(pace)&&pace>0?Math.min(VX_PACE_MAX,Math.max(VX_PACE_MIN,Math.round(pace*100)/100)):1;
  out.pronounce_list=vxParsePronounce(bc.vx_pronounce_list);
  out.brand_voice_id=String(bc.vx_brand_voice_id||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,64);
  out.brand_model=VX_BRAND_MODELS.includes(bc.vx_brand_model)?bc.vx_brand_model:VX_BRAND_MODELS[0];
  return out;
}

// The Sarvam speaker and pace for a language ('' = Sarvam's/the app's default). ISO 639-1 in.
export function vxVoiceFor(cfg, iso){
  if(!cfg?.voice_choice) return {speaker:'', pace:1};
  const lang=String(iso||'').toLowerCase().slice(0,2);
  return {speaker:cfg.speakers?.[lang]||cfg.speaker||'', pace:cfg.pace||1};
}

// ── Pronunciation list ───────────────────────────────────────────────────────────────────────────
// One rule per line: "LeadVyne = Lead Vine" (also "->", "=>" or ":"). At most 100 rules.
export function vxParsePronounce(raw){
  const out=[];
  for(const line of String(raw||'').split(/\r?\n/)){
    const m=line.match(/^\s*(.+?)\s*(?:=>|->|=|:)\s*(.+?)\s*$/);
    if(!m) continue;
    const from=m[1].slice(0,60), to=m[2].slice(0,120);
    if(from && to && from.toLowerCase()!==to.toLowerCase()) out.push({from, to});
    if(out.length>=100) break;
  }
  return out;
}
const reEsc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
// Whole words only, any case. Longer names first, so "LeadVyne Pro" wins over "LeadVyne".
export function vxApplyPronounce(text, list){
  let t=String(text||'');
  const rules=[...(list||[])].sort((a,b)=>b.from.length-a.from.length);
  for(const {from, to} of rules){
    t=t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${reEsc(from)}(?![\\p{L}\\p{N}])`,'giu'), to);
  }
  return t;
}

// ── Prices said out loud ─────────────────────────────────────────────────────────────────────────
const CUR_WORDS={
  AED:{en:'dirhams', hi:'दिरहम', ml:'ദിർഹം', ta:'திர்ஹாம்', te:'దిర్హామ్‌లు', kn:'ದಿರ್ಹಾಮ್', bn:'দিরহাম', gu:'દિરહામ', mr:'दिरहम', pa:'ਦਿਰਹਾਮ', or:'ଦିରହାମ'},
  INR:{en:'rupees', hi:'रुपये', ml:'രൂപ', ta:'ரூபாய்', te:'రూపాయలు', kn:'ರೂಪಾಯಿ', bn:'টাকা', gu:'રૂપિયા', mr:'रुपये', pa:'ਰੁਪਏ', or:'ଟଙ୍କା'},
  USD:{en:'dollars', hi:'डॉलर', ml:'ഡോളർ', ta:'டாலர்', te:'డాలర్లు', kn:'ಡಾಲರ್', bn:'ডলার', gu:'ડોલર', mr:'डॉलर', pa:'ਡਾਲਰ', or:'ଡଲାର'},
  SAR:{en:'riyals', hi:'रियाल', ml:'റിയാൽ', ta:'ரியால்'},
  QAR:{en:'Qatari riyals', hi:'क़तरी रियाल', ml:'ഖത്തർ റിയാൽ'},
  EUR:{en:'euros', hi:'यूरो', ml:'യൂറോ', ta:'யூரோ'},
  GBP:{en:'pounds', hi:'पाउंड', ml:'പൗണ്ട്', ta:'பவுண்ட்'},
};
const CUR_ALIAS={'₹':'INR', 'RS':'INR', 'RS.':'INR', 'INR':'INR', '$':'USD', 'USD':'USD', '€':'EUR', 'EUR':'EUR', '£':'GBP', 'GBP':'GBP', 'AED':'AED', 'DHS':'AED', 'SAR':'SAR', 'QAR':'QAR'};
const CUR_TOKEN='(AED|Dhs|USD|INR|EUR|GBP|SAR|QAR|Rs\\.?|₹|\\$|€|£)';
const NUM_TOKEN='(\\d[\\d,]*(?:\\.\\d+)?)';
function curWord(code, iso){ const w=CUR_WORDS[code]||{}; return w[iso]||w.en||code; }
function cleanNum(n){ let s=String(n).replace(/,/g,''); if(/\.0+$/.test(s)) s=s.replace(/\.0+$/,''); return s; }
export function vxSpeakPrices(text, iso='en'){
  const lang=String(iso||'en').toLowerCase().slice(0,2);
  let t=String(text||'');
  t=t.replace(new RegExp(`${CUR_TOKEN}\\s?${NUM_TOKEN}(?:\\s*\\/-)?`,'gi'), (_m, cur, num)=>`${cleanNum(num)} ${curWord(CUR_ALIAS[cur.toUpperCase()], lang)}`);
  t=t.replace(new RegExp(`${NUM_TOKEN}\\s?(AED|Dhs|USD|INR|EUR|GBP|SAR|QAR)\\b`,'gi'), (_m, num, cur)=>`${cleanNum(num)} ${curWord(CUR_ALIAS[cur.toUpperCase()], lang)}`);
  return t;
}

// ── Mixed language (Manglish / Hinglish) ─────────────────────────────────────────────────────────
// True when the letters are mostly English (Latin) letters — the case worth turning into the
// language's own script before an Indic voice reads it.
export function vxIsMostlyLatin(text){
  const letters=String(text||'').match(/\p{L}/gu)||[];
  if(letters.length<4) return false;
  const latin=letters.filter(ch=>/[A-Za-z]/.test(ch)).length;
  return latin/letters.length>=0.8;
}

// Which language a typed message is in, from its script ('' when it's Latin / unknown).
const SCRIPTS=[['ml',/[ഀ-ൿ]/g],['hi',/[ऀ-ॿ]/g],['ta',/[஀-௿]/g],['te',/[ఀ-౿]/g],
  ['kn',/[ಀ-೿]/g],['bn',/[ঀ-৿]/g],['gu',/[઀-૿]/g],['pa',/[਀-੿]/g],['or',/[଀-୿]/g]];
export function vxDetectScriptLang(text){
  const t=String(text||'');
  let best='', n=0;
  for(const [lang, re] of SCRIPTS){ const k=(t.match(re)||[]).length; if(k>n){ n=k; best=lang; } }
  return n>=2?best:'';
}

// ── Faster long answers ──────────────────────────────────────────────────────────────────────────
// Splits a spoken script into at most `max` parts at sentence ends, roughly even in length.
// Short scripts (under minLen) stay one part.
export function vxSplitChunks(text, max=3, minLen=180){
  const t=String(text||'').trim();
  if(!t) return [];
  if(t.length<minLen || max<2) return [t];
  const sentences=t.match(/[^.!?।॥]+(?:[.!?।॥]+|$)/g)?.map(s=>s.trim()).filter(Boolean)||[t];
  if(sentences.length<2) return [t];
  const parts=Math.min(max, sentences.length, Math.max(2, Math.ceil(t.length/170)));
  const target=t.length/parts;
  const out=[]; let cur='';
  for(const s of sentences){
    if(cur && (cur.length+s.length+1)>target && out.length<parts-1){ out.push(cur); cur=s; }
    else cur=cur?`${cur} ${s}`:s;
  }
  if(cur) out.push(cur);
  return out;
}

// ── Goodbye / thank-you detection (vx_outro_voice) ───────────────────────────────────────────────
const CLOSE_RE=/^(?:(?:ok(?:ay)?|okk+|k|sure|great|perfect|fine|alright|cool|done|noted|got it|super|nice)[\s,!.]*)*(?:thanks?(?: you| u| a lot| so much)?|thank u|thx|tq|ty|tnx|bye+|good ?bye|see you|take care|that'?s all|nothing else|no more questions?|done|booked|confirmed|ok(?:ay)? (?:thanks?|bye)|nanni|നന്ദി|ശരി|ok mathi|mathi|മതി|dhanyavaa?d|धन्यवाद|shukriya|शुक्रिया|bas|बस|theek hai|ठीक है|shukran|شكرا|nandri|நன்றி|dhanyavadalu|ధన్యవాదాలు)(?:[\s,!.🙏👍😊❤️]*(?:bro|sir|madam|ma'?am|da|di|ji|chetta|chechi|again|a lot|so much|for (?:the|your) help|bye|ok))*[\s!.🙏👍😊❤️]*$/iu;
export function vxIsClosingMessage(text){
  const t=String(text||'').trim();
  if(!t || t.length>80 || /\?/.test(t)) return false;
  if(t.split(/\s+/).length>8) return false;
  return CLOSE_RE.test(t);
}

// ── Spoken style (vx_match_length) ───────────────────────────────────────────────────────────────
export function vxWordCount(text){ return (String(text||'').trim().match(/\S+/g)||[]).length; }
const UPSET_RE=/\b(?:angry|upset|worst|bad|terrible|cheat|fraud|refund|complain|complaint|delay(?:ed)?|late|not (?:working|received|happy)|disappointed|useless|wrong|damaged|broken)\b|😡|😠|🤬|😤/iu;
export function vxIsUpset(text){ return UPSET_RE.test(String(text||'')); }
// How long the spoken answer may be, and the extra line for the "say it out loud" prompt.
export function vxSpokenStyle(cfg, customerText){
  if(!cfg?.match_length) return {maxChars:0, note:''};
  const words=vxWordCount(customerText);
  const upset=vxIsUpset(customerText);
  const maxChars=words&&words<=8?160:words<=25?300:0;
  const bits=[];
  if(maxChars===160) bits.push('The customer asked something short, so answer in one short sentence.');
  else if(maxChars===300) bits.push('Keep it to at most two short sentences.');
  if(upset) bits.push('The customer sounds upset: start by gently saying sorry, and speak calmly and warmly.');
  return {maxChars, note:bits.join(' '), upset};
}

// ── Voice numbers (Settings → Voice → 📊) ────────────────────────────────────────────────────────
// Summary of voice_message_log rows (newest first, any order works).
export function vxStats(rows){
  const list=Array.isArray(rows)?rows:[];
  const received=list.filter(r=>r.event==='received').length;
  const voice=list.filter(r=>r.event==='voice_reply');
  const text=list.filter(r=>r.event==='text_reply');
  const extra=list.filter(r=>r.event==='intro_voice'||r.event==='outro_voice'||r.event==='staff_voice'||r.event==='summary_voice');
  const ms=voice.map(r=>Number(r.ms)).filter(n=>Number.isFinite(n)&&n>=0).sort((a,b)=>a-b);
  const pct=p=>ms.length?ms[Math.min(ms.length-1, Math.floor(p*(ms.length-1)+0.5))]:null;
  const providers={};
  for(const r of [...voice, ...extra]){ const p=r.provider||'unknown'; providers[p]=(providers[p]||0)+1; }
  const reasons={};
  for(const r of text){ const why=String(r.detail||'Sent as text').replace(/\s+/g,' ').slice(0,120); reasons[why]=(reasons[why]||0)+1; }
  const answered=voice.length+text.length;
  return {
    received, voice_replies:voice.length, text_replies:text.length,
    voice_rate:answered?Math.round(voice.length*100/answered):null,
    median_ms:pct(0.5), p90_ms:pct(0.9),
    cached:providers.cache||0,
    extra:{intro:list.filter(r=>r.event==='intro_voice').length, outro:list.filter(r=>r.event==='outro_voice').length,
      staff:list.filter(r=>r.event==='staff_voice').length, summary:list.filter(r=>r.event==='summary_voice').length},
    providers,
    top_text_reasons:Object.entries(reasons).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([why,count])=>({why,count})),
  };
}

// Key for the 30-day voice store: everything that changes the sound is part of it.
export function vxCacheKeyText({provider='sarvam', bcp47='', speaker='', pace=1, voiceId='', model='', text=''}){
  return [provider, bcp47, speaker, pace, voiceId, model, text].join('|');
}
