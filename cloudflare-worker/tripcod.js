/* ═══════════════════════════════════════════════════════════════════════════
   TRIPCOD TRAVELS AND SOLUTIONS — this account only (Airindia chat flow).
   · Desert Safari / Farm Stay / Dhow Cruise, typed, spoken or tapped → the full details, every time.
   · A list of options arrives with each option's details; a tap or its number picks one.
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
// The options of a list, numbered: full details for a few, one line each for many.
const FULL_MAX=6;
export function tcOptionsText(rows){
  const list=rows||[];
  if(list.length>FULL_MAX) return list.map((r,i)=>`*${i+1}. ${r.title}*${r.description?`\n${r.description}`:''}`).join('\n\n');
  return list.map((r,i)=>{
    const body=String(r.detail||'').split('\n').slice(1).join('\n').trim()||r.description||'';
    return `*${i+1}. ${r.title}*${body?`\n${body}`:''}`;
  }).join('\n\n➖➖➖➖➖\n\n');
}
// The option a reply picks: its number, or its name (also as cut to 24 characters on the list).
export function tcListPick(pick,text){
  const rows=Array.isArray(pick)?pick:[],t=String(text||'').trim();
  const n=/^(?:option\s*|no\.?\s*|number\s*|#\s*)?(\d{1,2})[.)]?$/i.exec(t);
  if(n) return rows[Number(n[1])-1]||null;
  const k=t.toLowerCase();
  const hit=k?rows.filter(r=>{const s=String(r.title).toLowerCase();return s===k||(k.endsWith('…')&&k.length>8&&s.startsWith(k.slice(0,-1).trim()));}):[];
  return hit.length===1?hit[0]:null;
}
