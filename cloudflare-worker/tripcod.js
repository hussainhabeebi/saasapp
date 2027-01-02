/* ═══════════════════════════════════════════════════════════════════════════
   TRIPCOD TRAVELS AND SOLUTIONS — this account only (Airindia chat flow).
   · Desert Safari / Farm Stay / Dhow Cruise, typed, spoken or tapped → the full details, every time.
   · A list shows the options' names; the one picked (tap, number or name) comes with its details and files.
   · "Hand back to bot" really hands back.
   Pure (no I/O): lookups and sends live in worker.js. Every use there is behind tcOn(c).
   ═══════════════════════════════════════════════════════════════════════════ */
export const tcOn=c=>/^\s*tripcod\s+travels?\b/i.test(String(c?.client_name||''));

const KINDS=[
  ['safari',/\bs[au]ff?[ae]r(?:i|y|ee|ie)s?\b|സഫാരി|സഫാറി|सफ़?ारी|सफ़ारी|சஃபாரி|சபாரி|سفاري|سفاری/iu],
  ['farm',/\bfarms?(?:\s*-?\s*(?:stays?|houses?))?\b|ഫാം|ഫാമ|फ़?ार्म|फ़ार्म|ஃபார்ம்|مزرعة|فارم/iu],
  ['dhow',/\bdhows?\b|ദൗ|ധൗ|ढो\s*क्रूज|داو/iu],
];
// The package group a message asks for, anywhere in a sentence and in the customer's language
// (a voice note's transcript) → 'safari' | 'farm' | 'dhow' | ''.
export function tcKindIn(text){
  const t=String(text||'').normalize('NFC');
  if(!t.trim()||t.length>400) return '';
  // A flight, a visa or a longer holiday that only includes a safari is another question.
  if(/\b(?:flights?|tickets?|air\s*fares?|visas?|[2-9]\s*(?:nights?|n|days?))\b|വിസ|ടിക്കറ്റ/iu.test(t)) return '';
  const hit=KINDS.filter(([,re])=>re.test(t));
  return hit.length===1?hit[0][0]:'';
}
// Little more than the group's name ("Desert Safari", "farm stay pls") — not booking details.
export function tcBareKind(text){
  const t=String(text||'').trim();
  return !/\d/.test(t)&&t.split(/\s+/).length<=3?tcKindIn(t):'';
}
// A person handed the chat back (Handover 'No' is only ever written by that), but the lead was left
// on the "needs agent" stage, which the flow reads as "with the team". Changes state; true when it did.
export function tcUnstick(c,state){
  if(!tcOn(c)||state?.stage!=='human_handover'||state.lead?.Handover!=='No') return false;
  state.stage='contacted';
  return true;
}
// A package the shared rule leaves under "Other" although its name says farm ("Farm Stay + Desert
// Safari", "Farmhouses in Hatta") → with the farm stays, so the list shows every one of them.
export const tcRowKind=row=>row?.kind==='other'&&/\bfarm\s*-?\s*(?:s\b|stays?|houses?|villas?|\b)/i.test(String(row.title||''))?'farm':row?.kind;
// The rows of a list, numbered. WhatsApp cuts a row's name to 24 characters and sends back only that:
// "Farm Stay Al Awir Villa A" and "… Villa B" came back as the same words, so the tap opened the wrong
// one or the whole list again. The number keeps each apart; words every name starts with are dropped.
export function tcListRows(rows,start=0){
  const list=rows||[],words=list.map(r=>String(r.title||'').trim().split(/\s+/));
  let skip=0;
  if(list.length>1)while(words.every(w=>w.length>skip+1&&w[skip].toLowerCase()===words[0][skip].toLowerCase()))skip++;
  return list.map((r,i)=>{
    const n=start+i+1,short=words[i].slice(skip).join(' ').replace(/^[^\p{L}\p{N}]+/u,'')||r.title;
    return {n,name:r.title,title:`${n}. ${short}`.slice(0,24).trim(),description:[r.title,r.description].filter(Boolean).join(' · ').slice(0,72)};
  });
}
// The list as read: names with place and price only. The details, photos and video come with the pick.
export const tcListText=(rows,start=0)=>(rows||[]).map((r,i)=>`*${start+i+1}. ${r.title}*${r.description?`\n${r.description}`:''}`).join('\n\n');
const ORD={first:1,'1st':1,one:1,second:2,'2nd':2,two:2,third:3,'3rd':3,three:3,fourth:4,'4th':4,four:4,fifth:5,'5th':5,five:5,sixth:6,'6th':6,six:6,seventh:7,'7th':7,seven:7,eighth:8,'8th':8,eight:8,ninth:9,'9th':9,nine:9,tenth:10,'10th':10,ten:10};
// The option a reply picks: its number ("2", "option 2", "farm 2", "the second one"), its row as
// tapped, or its name. numbers=false: names only (a "2" in the middle of a booking is not a pick).
export function tcListPick(pick,text,{numbers=true}={}){
  const rows=Array.isArray(pick)?pick:[],t=String(text||'').trim().replace(/[.!)]+$/,'').toLowerCase();
  if(!t||!rows.length) return null;
  const m=numbers&&/^(?:the\s+|i\s+want\s+|send\s+(?:me\s+)?)?(?:(?:option|number|no\.?|farm(?:\s*(?:stay|house))?)\s*(?:no\.?|number)?\s*|#\s*)?(\d{1,2}|[a-z]+|\d(?:st|nd|rd|th))(?:\s+(?:one|option|farm(?:\s*(?:stay|house))?))?(?:\s+(?:please|pls))?$/.exec(t);
  const n=m?(/^\d+$/.test(m[1])?Number(m[1]):ORD[m[1]]):0;
  if(n) return rows.find((r,i)=>(r.n||i+1)===n)||null;
  const hit=rows.filter(r=>[r.title,r.name].some(x=>x&&String(x).toLowerCase()===t));
  if(hit.length) return hit.length===1?hit[0]:null;
  const cut=t.length>8?rows.filter(r=>String(r.name||r.title).toLowerCase().startsWith(t.replace(/…$/,'').trim())):[];
  return cut.length===1?cut[0]:null;
}
// Drive often serves a video without saying what it is: the file's own header decides. '' = not one
// WhatsApp plays (an iPhone .mov, for example) → the link is sent instead.
export async function tcVideoType(blob){
  if(!blob?.size) return '';
  const h=new TextDecoder('latin1').decode(await blob.slice(4,12).arrayBuffer());
  return !h.startsWith('ftyp')||h.slice(4)==='qt  '?'':h.slice(4,6)==='3g'?'video/3gpp':'video/mp4';
}

// ── Voice notes ──
// How speech-to-text often writes the package names ("form stay", "farm's day", "dessert safari").
export const tcHeard=t=>String(t||'')
  .replace(/\b(?:farm|form|foam|firm)(?:'?s)?[\s-]*(?:stays?|stey|states?|days?|house)\b/gi,'farm stay')
  .replace(/\b(?:dessert|desert|deserts)[\s-]*(?:safar\w*|suffer\w*|so\s*far\w*|sapphire)\b/gi,'desert safari');
// Cloudflare's own speech-to-text: needs no key, used when Sarvam and Gemini both gave nothing.
export async function tcWhisper(env,base64,{timeoutMs=25000}={}){
  if(!env?.AI||!base64) return '';
  let timer;
  const r=await Promise.race([env.AI.run('@cf/openai/whisper-large-v3-turbo',{audio:base64}),
    new Promise(x=>{timer=setTimeout(()=>x(null),timeoutMs);})]).finally(()=>clearTimeout(timer));
  return String(r?.text||'').trim();
}
// A voice note is never met with silence: why the flow had no answer → what the customer is told.
// '' = silence is right (a teammate or partner chat, the chat is with the team).
export const tcVoiceFallback=reason=>reason==='unreadable'||reason==='error'
  ?'Sorry, I couldn\'t hear that voice note clearly 🙏 Please send it again or type it, or tap *Menu* to choose.'
  :['not-in-scope','personal','options-waiting','nudged'].includes(reason)
    ?'I got your voice note 🙏 Please tell me what you\'re looking for, or tap *Menu* to choose.':'';

// A package's weekday and weekend fare (Packages form, this account only) → {weekday,weekend} or null.
// Only one filled: the sell price stands for the other (0 = not known, so not shown).
export function tcDayFares(p){
  const n=v=>Number(v)>0?Number(v):0,d=n(p?.weekday_price),e=n(p?.weekend_price),s=n(p?.sell_price)||n(p?.base_price);
  return d||e?{weekday:d||s,weekend:e||s}:null;
}

// ── From an ad ──
// Meta's ready-made first message ("Hello! Can I get more info on this?") and its like: "this" is the ad.
const AD_OPENER=/^(?:(?:hi+|hello|hey|salam|assalamu?\s*alaikum)[\s!,.]*)?(?:(?:can|could|may)\s+(?:i|you)\s+(?:please\s+)?(?:get|have|know|send|share|give)(?:\s+me)?\s+|i(?:'?m|\s+am|\s+want|\s+need|'?d\s+like|\s+would\s+like)?\s+(?:to\s+(?:get|have|know)\s+)?|(?:please\s+)?(?:send|share|give)(?:\s+me)?\s+|need\s+|want\s+|tell\s+me\s+)?(?:(?:the|some|any)\s+)?(?:(?:more|full)\s+)?(?:info(?:rmation)?|details?|price|rate|cost|interested|more|about|how\s+much)(?:\s+(?:is|of|on|about|in|for|regarding))?(?:\s+(?:this|it|the))?(?:\s+(?:ad|offer|package|trip|tour|product|post))?(?:\s+(?:please|pls|plz))?[\s?!.]*$/i;
const AD_OPENER_AR=/المزيد من المعلومات|مزيد من المعلومات|مزيد من التفاصيل/;
export const tcAdOpener=t=>{const s=String(t||'').trim();return s.length<=90&&(AD_OPENER.test(s)||AD_OPENER_AR.test(s));};
// What the ad says, most telling first: its headline, its greeting, its text, then its link.
export function tcAdTexts(ref){
  if(!ref||typeof ref!=='object') return [];
  const w=ref.welcome_message;
  return [ref.headline,typeof w==='string'?w:w?.text,ref.body].map(x=>String(x||'').trim()).filter(Boolean);
}
const GENERIC=new Set('tripcod travel travels solutions package packages trip trips tour tours holiday holidays international domestic special offer offers night nights days from with this your and the for starting price person farm farms stay stays farmhouse house desert safari dhow cruise group family city best book booking visit january february march april june july august september october november december'.split(' '));
const toWords=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim().split(' ').filter(Boolean);
function near(a,b){ // the same word, or a misspelling of a long one ("Kazakastan" / "Kazakhstan")
  if(a===b) return true;
  if(Math.min(a.length,b.length)<7||Math.abs(a.length-b.length)>2||a[0]!==b[0]) return false;
  let p=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){const q=[i];for(let j=1;j<=b.length;j++)q[j]=Math.min(p[j]+1,q[j-1]+1,p[j-1]+(a[i-1]===b[j-1]?0:1));p=q;}
  return p[b.length]<=2;
}
// The packages an ad is about → {rows} (the ones its text names best), {kind} (only "farm stay" /
// "safari" / "dhow"), or null. rows: ltPortalRows; where people leave from ("from UAE") is not a place to go.
export function tcAdMatch(texts,rows){
  for(const raw of texts||[]){
    const text=String(raw||'').slice(0,2000).replace(/\bfrom\s+(?:the\s+)?(?:u\.?a\.?e\.?|dubai|abu\s*dhabi|sharjah|ajman|al\s*ain|fujairah|ras\s+al\s+khaimah)\b/gi,' ');
    const ad=[...new Set(toWords(text))];
    if(!ad.length) continue;
    const kinds=KINDS.filter(([,re])=>re.test(text)).map(x=>x[0]),only=kinds.length===1?kinds[0]:'';
    const scored=(rows||[]).map(row=>{
      const own=[...new Set((row.terms?.length?row.terms:[row.title]).concat(row.keywords||[]).flatMap(toWords))].filter(w=>w.length>=4&&!/^\d/.test(w)&&!GENERIC.has(w));
      const n=own.filter(w=>ad.some(a=>near(a,w))).length;
      return {row,n:n?n+(only&&row.kind===only?0.5:0):0};
    });
    const top=Math.max(0,...scored.map(x=>x.n));
    if(top) return {rows:scored.filter(x=>x.n===top).map(x=>x.row)};
    if(only) return {kind:only};
  }
  return null;
}
