/* ═══════════════════════════════════════════════════════════════════════════
   MOUNTAINEERS CHAT STYLE — a friendly person on WhatsApp, in Malayalam
   Flights → ⚙️ Travel Settings → 🧭 Chat Style → "Mountaineers". Optional and off by default.

   No buttons, lists or menus. Every customer message gets ONE WhatsApp message back — exactly what
   the CRM shows — with a short, relevant answer and at most one question. The first reply greets
   with the greeting written in the agency's bot prompt (there is no built-in greeting while the
   AI works).

   Malayalam first: replies are always in Malayalam (Malayalam script), also when the customer
   writes Manglish or English; English only for names, prices and words with no natural Malayalam.

   The conversation itself gathers the booking details — destination / package → travel date →
   how many people → name (skipped when we have it) — and reads how interested the customer
   really is. Once everything is in: a wrap-up message, then the package's full itinerary (only
   now, at the very end), and the chat goes to the team (Stage human_handover); the bot stays
   silent until the customer says hi again. Photos / video go only when the customer asks.

   Without the AI (off, no key, an error) a short Malayalam script asks for the next detail.

   Pure (no I/O). Storage, the AI call and WhatsApp sends live in worker.js.
   ═══════════════════════════════════════════════════════════════════════════ */

export const MTN_STYLE='mountaineers';
export const MTN_DEFAULT_NAME='Mountaineers';
export const MTN_STATE_TTL_MS=24*60*60*1000;
export const MTN_REPLY_MAX=700;       // characters in one reply
export const MTN_MAX_PHOTOS=3;
export const MTN_STEPS=['destination','date','travellers','name'];
export const MTN_INTEREST=['high','medium','low','unknown'];

const clip=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const norm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const firstName=n=>clip(n,40).split(' ')[0]||'';

// Travel Settings → 🧭 Chat Style "Mountaineers" (lt_chat_style).
export function mtnIsStyle(c){
  return !!c && String(c.lt_chat_style||'').trim().toLowerCase()===MTN_STYLE;
}
export function mtnAgencyName(c){
  return clip(c?.lt_flyindo_agency_name,60)||clip(c?.client_name,60)||MTN_DEFAULT_NAME;
}

// ── State ────────────────────────────────────────────────────────────────────
export function mtnStart(){
  return {v:2,destination:'',pkgId:'',date:'',adults:0,kids:0,name:'',interest:'unknown',mediaSent:[],turns:0,done:false};
}
export function mtnMissing(st,{knownName=''}={}){
  const out=[];
  if(!st?.destination) out.push('destination');
  if(!st?.date) out.push('date');
  if(!(Number(st?.adults)>0)) out.push('travellers');
  if(!st?.name && !clip(knownName,40)) out.push('name');
  return out;
}
export function mtnTravellersText(st){
  const a=Number(st?.adults)||0,k=Number(st?.kids)||0;
  if(!a) return '';
  return `${a} adult${a===1?'':'s'}${k?`, ${k} kid${k===1?'':'s'}`:''}`;
}
export function mtnQualAnswers(st){
  const out={};
  if(st.destination) out.destination=st.destination;
  if(st.date) out.travel_date=st.date;
  if(Number(st.adults)>0) out.travellers=mtnTravellersText(st);
  if(st.name) out.name=st.name;
  if(st.interest&&st.interest!=='unknown') out.interest_level=st.interest;
  return out;
}
export function mtnSummaryNotes(st){
  return [st.destination&&`Destination: ${st.destination}`,st.date&&`Travel date: ${st.date}`,
    Number(st.adults)>0&&`Travellers: ${mtnTravellersText(st)}`,st.name&&`Name: ${st.name}`,st.interest&&st.interest!=='unknown'&&`Interest: ${st.interest}`]
    .filter(Boolean).join('\n');
}

// ── Packages ─────────────────────────────────────────────────────────────────
const GENERIC=new Set(['trip','tour','tours','package','packages','holiday','holidays','travel','days','nights','day','night','the','and','with','for','of','to','in','a','trip','special','group','camp','trek','trekking']);
const keyWords=s=>norm(s).split(' ').filter(w=>w.length>2&&!GENERIC.has(w));
export function mtnPkgId(p){ return String(p?.Id??p?.id??'').trim(); }
// The package a message (or a destination the AI read out of it) is about: the destination named
// in full, else the most of the package name's own words. null when nothing clear matches.
export function mtnMatchPackage(packages,text){
  const t=` ${norm(text)} `;
  if(!t.trim()) return null;
  let best=null,score=0;
  for(const p of packages||[]){
    const dest=norm(p?.destination);
    let s=0;
    if(dest&&t.includes(` ${dest} `)) s=10+dest.length;
    else{
      const hits=keyWords(p?.name).filter(w=>t.includes(` ${w} `)).length;
      if(hits) s=hits*3;
    }
    if(s>score){score=s;best=p;}
  }
  return best;
}
// Photos (up to MTN_MAX_PHOTOS) then the video — no formal captions: the chat around them talks.
export function mtnMediaItems(p){
  if(!p) return [];
  const items=['image_url','image_url_2','image_url_3'].map(f=>String(p?.[f]||'').trim()).filter(u=>/^https?:\/\//i.test(u))
    .slice(0,MTN_MAX_PHOTOS).map(url=>({kind:'image',url}));
  const video=String(p?.video_url||'').trim();
  if(/^https:\/\//i.test(video)) items.push({kind:'video',url:video});
  return items;
}
export function mtnHasMedia(p){ return mtnMediaItems(p).length>0; }
function pkgLine(p){
  const price=Number(p?.price_from??p?.price??p?.adult_price)||0;
  const nights=Number(p?.nights)||0;
  return `- id ${mtnPkgId(p)}: ${clip(p?.name,80)}${p?.destination?` (${clip(p.destination,40)})`:''}`
    +`${nights?`, ${nights}N/${nights+1}D`:''}${price?`, from ${clip(p?.currency||'INR',4)} ${price}`:''}`
    +`${mtnHasMedia(p)?', has photos/video':''}`;
}

// ── One reply ────────────────────────────────────────────────────────────────
const SENTENCE_RE=/[^.!?…]+(?:[.!?…]+|$)/gu;
// The AI's reply → one WhatsApp message: list markers, headings and bold dropped, blank-line
// runs closed up, and only the first question kept (one question per reply).
export function mtnCleanReply(input){
  const raw=Array.isArray(input)?input.map(x=>String(x??'')).join('\n'):String(input??'');
  const lines=raw.replace(/\r/g,'').split('\n')
    .map(l=>l.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/,'').replace(/^#+\s*/,'').replace(/\*{1,2}([^*\n]+?)\*{1,2}/g,'$1').trim())
    .filter(Boolean);
  let asked=false;
  const kept=[];
  for(const line of lines){
    const parts=(line.match(SENTENCE_RE)||[line]).map(x=>x.trim()).filter(Boolean).filter(sn=>{
      if(!/\?/.test(sn)) return !asked;  // nothing after the question
      if(asked) return false;
      asked=true; return true;
    });
    if(parts.length) kept.push(parts.join(' '));
  }
  let out=kept.join('\n').trim();
  if(out.length>MTN_REPLY_MAX) out=out.slice(0,MTN_REPLY_MAX).replace(/\s+\S*$/,'')+'…';
  return out;
}

// ── Script (no AI): one Malayalam message ────────────────────────────────────
const ASK_ML={
  destination:'ഏത് സ്ഥലത്തേക്കാണ് യാത്ര പ്ലാൻ ചെയ്യുന്നത്?',
  date:'എപ്പോഴാണ് പോകാൻ ഉദ്ദേശിക്കുന്നത്? ഡേറ്റ് ഫിക്സ് അല്ലെങ്കിൽ മാസം പറഞ്ഞാലും മതി.',
  travellers:'എത്ര പേരാണ് യാത്രയിൽ ഉള്ളത്?',
  name:'നിങ്ങളുടെ പേര് ഒന്ന് പറയാമോ?',
};
export function mtnAskNext(st,{knownName=''}={}){
  const next=mtnMissing(st,{knownName})[0];
  return next?ASK_ML[next]:'';
}
// Only when the AI is unavailable — with the AI the greeting comes from the agency's prompt.
export function mtnFallbackGreeting(agency,{name=''}={}){
  const n=firstName(name);
  return `നമസ്കാരം${n?` ${n}`:''} 😊 ${agency||MTN_DEFAULT_NAME}-ലേക്ക് സ്വാഗതം!\n${ASK_ML.destination}`;
}
export function mtnDoneText(st,{knownName='',withItinerary=false}={}){
  const n=firstName(st?.name||knownName);
  const sum=[st.destination,st.date,mtnTravellersText(st)].filter(Boolean).join(' · ');
  return `സൂപ്പർ${n?` ${n}`:''} 👍 എല്ലാ വിവരങ്ങളും കിട്ടി (${sum}).`
    +(withItinerary?' ട്രിപ്പിന്റെ ഫുൾ itinerary താഴെ അയക്കുന്നുണ്ട്.':'')
    +' ലഭ്യതയും ബെസ്റ്റ് റേറ്റും നോക്കിയിട്ട് ഞങ്ങളുടെ ടീം ഉടനെ നിങ്ങളെ ബന്ധപ്പെടും 🙏';
}

// Plain reading of a message without the AI: a travellers count ("4 people", "2 adults 1 kid"),
// a name after "I'm / my name is", a month or date, a package / destination named.
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
export function mtnReadPlain(text,{packages=[],step=''}={}){
  const t=String(text||'').trim();
  const low=t.toLowerCase();
  const out={};
  const adults=/(\d{1,2})\s*(?:adults?|people|persons?|pax|members?|of us|guys|friends|ppl)\b/i.exec(t);
  const kids=/(\d{1,2})\s*(?:kids?|child(?:ren)?|babies|baby|infants?)\b/i.exec(t);
  if(adults) out.adults=Number(adults[1]);
  if(kids) out.kids=Number(kids[1]);
  if(!adults&&step==='travellers'){const n=/^\s*(\d{1,2})\s*$/.exec(t);if(n)out.adults=Number(n[1]);}
  if(/\b(?:just me|only me|solo|alone)\b/i.test(t)) out.adults=1;
  if(/\b(?:couple|me and my (?:wife|husband|partner|gf|bf)|two of us)\b/i.test(t)&&!out.adults) out.adults=2;
  const nm=/\b(?:i am|i'm|im|my name is|this is|name is)\s+([A-Za-z][A-Za-z.'-]{1,20}(?:\s+[A-Za-z][A-Za-z.'-]{1,20})?)\s*$/i.exec(t);
  if(nm&&!/\b(?:planning|looking|interested|going|travel)/i.test(nm[1])) out.name=nm[1].replace(/\b\w/g,ch=>ch.toUpperCase());
  else if(step==='name'&&/^[A-Za-z][A-Za-z.' -]{1,40}$/.test(t)&&t.split(/\s+/).length<=3) out.name=t.replace(/\b\w/g,ch=>ch.toUpperCase());
  const dateHit=/\b(\d{1,2}(?:st|nd|rd|th)?\s*(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*\d{0,2}|\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?|next (?:week|month|weekend)|this (?:weekend|month)|tomorrow|christmas|new year)\b/i.exec(t);
  if(dateHit&&!(step!=='date'&&/^may$/i.test(dateHit[1].trim()))) out.date=dateHit[1].trim();
  const pkg=mtnMatchPackage(packages,t);
  if(pkg){out.pkgId=mtnPkgId(pkg);out.destination=clip(pkg.destination||pkg.name,60);}
  else if(step==='destination'&&t.split(/\s+/).length<=4&&!/[?]/.test(t)&&!MONTHS.some(m=>low.startsWith(m))&&!/^\d/.test(t)
    &&!/\b(?:hi|hello|hey|ok|okay|yes|no|price|cost|how|what|when|where|why)\b/i.test(t)) out.destination=clip(t.replace(/\b\w/g,ch=>ch.toUpperCase()),60);
  return out;
}

// Details (from the AI or mtnReadPlain) into the state. Returns {state, newDestination}.
export function mtnApply(st,d={},{packages=[]}={}){
  const s={...mtnStart(),...st,mediaSent:[...(st?.mediaSent||[])]};
  const before=s.destination;
  let pkg=d.pkgId?(packages||[]).find(p=>mtnPkgId(p)===String(d.pkgId)):null;
  if(!pkg&&d.destination) pkg=mtnMatchPackage(packages,d.destination);
  if(d.destination||pkg){
    s.destination=clip(pkg?.destination||d.destination||pkg?.name,60);
    s.pkgId=pkg?mtnPkgId(pkg):(norm(d.destination)===norm(before)?s.pkgId:'');
  }
  if(d.date) s.date=clip(d.date,40);
  if(Number(d.adults)>0&&Number(d.adults)<100) s.adults=Math.round(Number(d.adults));
  if(Number(d.kids)>=0&&Number(d.kids)<50&&d.kids!=null&&d.kids!=='') s.kids=Math.round(Number(d.kids));
  if(d.name) s.name=clip(d.name,40);
  if(d.interest&&d.interest!=='unknown') s.interest=d.interest;
  return {state:s,newDestination:!!s.destination&&norm(s.destination)!==norm(before)};
}

// ── AI ───────────────────────────────────────────────────────────────────────
export function mtnBuildAiPrompt(st,{text='',agency='',mainPrompt='',kb='',packages=[],history=[],knownName='',today=new Date(),first=false}={}){
  const missing=mtnMissing(st,{knownName});
  const have=mtnQualAnswers(st);
  const hist=(history||[]).slice(-12).map(h=>`${h?.role==='assistant'?'You':'Customer'}: ${clip(h?.content||h?.text,300)}`).join('\n');
  const system=[
    mainPrompt?`AGENCY INSTRUCTIONS (follow these first — tone, greeting, facts):\n${clip(mainPrompt,4000)}\n`:'',
    `You are a friendly travel consultant at ${agency||MTN_DEFAULT_NAME}, chatting with a customer on WhatsApp like a real person.`,
    '',
    'LANGUAGE — Malayalam first:',
    '- Always reply in Malayalam, written in Malayalam script — also when the customer writes in Manglish (Malayalam in English letters) or in English.',
    '- Use English words only when really needed: place / package names, prices, dates, and words people normally say in English.',
    '',
    'HOW TO REPLY:',
    '- ONE short WhatsApp message: 1–3 short sentences. It is sent exactly as you write it.',
    '- Always reply to what the customer just said: answer their question first, from the facts given here only (never invent prices, dates or inclusions; if you do not know, say the team will confirm).',
    '- Then ask exactly ONE relevant question to keep the chat going. Never two questions.',
    '- Warm and natural, like a person texting. At most one emoji. No bullet points, lists, headings, bold, menus, options or "choose / select / reply with a number".',
    '- Do not send the full itinerary or day-wise plan — a line or two of highlights is fine; the full itinerary is sent at the end.',
    '- If the customer sincerely asks whether they are talking to a bot, do not deny being an assistant: say you are the agency\'s assistant and the team is here too.',
    first
      ?'- THIS IS THE FIRST REPLY: start with the greeting written in the agency instructions above (in Malayalam). If they give no greeting, greet warmly in one short Malayalam line. If the customer already asked something, answer it too.'
      :'- Do not greet again or re-introduce the agency.',
    '',
    'GOAL — through the conversation, find out whether the customer is really interested in a package and collect, one at a time, in this order: destination / package, travel date (a month is fine), number of travellers (adults and kids), name.',
    `Still missing: ${missing.length?missing.join(', '):'nothing'}.`,
    `Already known: ${Object.keys(have).length?JSON.stringify(have):'nothing yet'}.`,
    knownName?`The customer's name is ${clip(knownName,40)} (do not ask for it).`:'',
    `Today is ${today.toISOString().slice(0,10)}.`,
    '',
    packages.length?`Our packages:\n${packages.slice(0,30).map(pkgLine).join('\n')}`:'',
    kb?`Knowledge base:\n${clip(kb,3000)}`:'',
    '',
    'Answer with JSON only, no other text:',
    '{"reply":"one WhatsApp message","destination":"","package_id":"","date":"","adults":0,"kids":0,"name":"","interest":"unknown","send_media":false,"handover":false}',
    '- destination/date/adults/kids/name: only what THIS customer message gives (empty or 0 otherwise). date as the customer said it, e.g. "15 Jan" or "March".',
    '- package_id: the id of the package the customer means, when clear.',
    '- interest: how interested the customer seems in booking — "high", "medium", "low" or "unknown".',
    '- send_media: true only when the customer asks for photos, pics or a video.',
    '- handover: true only when the customer clearly asks for a human / a call / to talk to someone.',
    '- In "reply", do NOT ask for a detail this message just gave you; ask for the next missing one (or, with nothing missing, a short closing line without a question).',
  ].filter(l=>l!=='').join('\n');
  const user=`${hist?`Recent chat:\n${hist}\n\n`:''}Customer: ${clip(text,1500)}`;
  return {system,user};
}
export function mtnParseAiReply(raw){
  if(!raw) return null;
  let o=null;
  const s=String(raw).trim().replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'');
  try{o=JSON.parse(s);}catch(e){
    const m=/\{[\s\S]*\}/.exec(s);
    if(m){try{o=JSON.parse(m[0]);}catch(e2){o=null;}}
  }
  if(!o||typeof o!=='object') return null;
  const reply=mtnCleanReply(o.reply??o.messages??'');
  if(!reply) return null;
  const num=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?Math.round(n):0;};
  const interest=MTN_INTEREST.includes(String(o.interest||'').toLowerCase())?String(o.interest).toLowerCase():'unknown';
  return {reply,destination:clip(o.destination,60),pkgId:clip(o.package_id,40),date:clip(o.date,40),
    adults:num(o.adults),kids:num(o.kids),name:clip(o.name,40),interest,sendMedia:o.send_media===true,handover:o.handover===true};
}
// Customer asks for pictures / a video in plain words (Manglish too).
export function mtnWantsMedia(text){
  return /\b(?:pics?|pictures?|photos?|fotos?|images?|videos?|reels?|clips?)\b|ഫോട്ടോ|വീഡിയോ|ചിത്ര/i.test(String(text||''));
}
export function mtnWantsHuman(text){
  return /\b(?:talk|speak|chat|connect)\s+(?:to|with)\s+(?:an?\s+|the\s+|some\s*one|a\s+real\s+)?(?:agent|human|person|team|consultant|someone|executive|staff)\b|\bcall me\b|\bvilikk?(?:uka|amo|u)\b/i.test(String(text||''));
}
export function mtnIsRestart(text){
  return /^(?:hi+|hello+|hey+|hii+|hai+|helo+|namaskaram|നമസ്കാരം|ഹായ്|start|restart|start over|new trip|new booking)[!. ]*$/i.test(String(text||'').trim());
}
