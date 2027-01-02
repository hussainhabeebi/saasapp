// WhatsApp text-length safety: the Cloud API rejects a text message over 4096 characters, and the
// customer then gets nothing (Chatwoot shows the bubble with a red ⚠). Long text is split into
// several messages at the most natural break that fits — paragraph, then line, then sentence, then
// word — never mid-word unless a single word is longer than the limit.
//
// Pure: no env, no fetch.

// Under 4096 with headroom for WhatsApp counting some emoji / formatting differently.
export const WA_TEXT_MAX=3500;

const SPLITTERS=[
  t=>t.split(/\n{2,}/),                     // paragraphs / sections
  t=>t.split(/\n/),                          // lines (bullet points)
  t=>t.match(/[^.!?。]+(?:[.!?。]+|$)\s*/g)||[t], // sentences
  t=>t.split(/(?<=\s)/),                     // words
];
const JOINERS=['\n\n','\n','',''];

function splitAt(text,max,level){
  if(text.length<=max) return [text];
  if(level>=SPLITTERS.length) return text.match(new RegExp(`[\\s\\S]{1,${max}}`,'g'))||[];
  const parts=SPLITTERS[level](text).filter(p=>p!=='');
  if(parts.length<=1) return splitAt(text,max,level+1);
  const join=JOINERS[level];
  const out=[];let cur='';
  for(const p of parts){
    const pieces=p.length>max?splitAt(p,max,level+1):[p];
    for(const piece of pieces){
      if(cur&&cur.length+join.length+piece.length>max){out.push(cur);cur='';}
      cur=cur?cur+join+piece:piece;
    }
  }
  if(cur) out.push(cur);
  return out;
}

// One or more messages, each ≤ max characters, in order. Short text comes back as-is in one item.
export function waSplitText(text,max=WA_TEXT_MAX){
  const t=String(text??'').trim();
  if(!t) return [];
  return splitAt(t,max,0).map(s=>s.trim()).filter(Boolean);
}
