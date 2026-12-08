/* ═══════════════════════════════════════════════════════════════════════════
   MOUNTAINEERS CHAT STYLE — talks like a person, not a bot
   Flights → ⚙️ Travel Settings → 🧭 Chat Style → "Mountaineers". Optional and off by default.

   No buttons, no lists, no menus. Every reply is a few short WhatsApp messages, the way a travel
   consultant types on their phone:

       "Hey 👋"
       "This is Mountaineers"
       "Where are you planning to go?"

   Anything longer is cut into separate messages (mtnSplitMessages), sent one after another with a
   short typing pause. Once the trip's place is known and one of the agency's packages matches it,
   the package's photos and video go into the chat ("Check these out from our trips there 📸"),
   then the next question.

   The booking details it gathers, one at a time: destination → travel date → how many people →
   name (only when we don't have it). Then "let me check and get back to you", the chat goes to the
   team (Stage human_handover) and the bot stays silent for that customer.

   AI-first: each message goes to the AI with the details still missing. It answers whatever the
   customer asked from the bot prompt / knowledge base / packages, picks details out of the message
   (one message can give several), and writes the short messages. Without the AI (off, no key, an
   error) a fixed human-sounding script asks for the next missing detail.

   Pure (no I/O). Storage, the AI call and WhatsApp sends live in worker.js.
   ═══════════════════════════════════════════════════════════════════════════ */

export const MTN_STYLE='mountaineers';
export const MTN_DEFAULT_NAME='Mountaineers';
export const MTN_STATE_TTL_MS=24*60*60*1000;
export const MTN_MAX_MESSAGES=5;      // short messages in one reply
export const MTN_MSG_MAX=200;         // characters in one short message before it is cut
export const MTN_MAX_PHOTOS=3;
export const MTN_MAX_TURN_PAUSE_MS=9000; // all typing pauses of one reply together
export const MTN_STEPS=['destination','date','travellers','name'];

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
  return {v:1,destination:'',pkgId:'',date:'',adults:0,kids:0,name:'',mediaSent:[],turns:0,done:false};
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
  return out;
}
export function mtnSummaryNotes(st){
  return [st.destination&&`Destination: ${st.destination}`,st.date&&`Travel date: ${st.date}`,
    Number(st.adults)>0&&`Travellers: ${mtnTravellersText(st)}`,st.name&&`Name: ${st.name}`]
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

// ── Short messages ───────────────────────────────────────────────────────────
const SENTENCE_RE=/[^.!?…]+(?:[.!?…]+|$)/gu;
function cutLong(line,limit){
  if(line.length<=limit) return [line];
  const out=[];let cur='';
  for(const s of (line.match(SENTENCE_RE)||[line]).map(x=>x.trim()).filter(Boolean)){
    if(cur&&(cur+' '+s).length>limit){out.push(cur);cur=s;}
    else cur=cur?`${cur} ${s}`:s;
  }
  if(cur) out.push(cur);
  return out;
}
// A reply (one string with line breaks, or a list) → short separate messages: every line is its
// own message, a long line is cut between sentences, list markers, headings and bold are dropped
// (a person on WhatsApp doesn't send bullet points). At most `max`: the rest joins the last message.
export function mtnSplitMessages(input,{max=MTN_MAX_MESSAGES,limit=MTN_MSG_MAX}={}){
  const raw=Array.isArray(input)?input.map(x=>String(x??'')).join('\n'):String(input??'');
  const lines=raw.replace(/\r/g,'').split('\n')
    .map(l=>l.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/,'').replace(/^#+\s*/,'').replace(/\*{1,2}([^*\n]+?)\*{1,2}/g,'$1').trim())
    .filter(Boolean);
  let parts=[];
  for(const l of lines) parts.push(...cutLong(l,limit));
  parts=parts.filter((p,i)=>p!==parts[i-1]);
  if(parts.length>max) parts=[...parts.slice(0,max-1),parts.slice(max-1).join(' ')];
  return parts;
}
// Typing pause before a message: longer text, longer pause (0.9–3 s); scaled down so one reply's
// pauses never pass MTN_MAX_TURN_PAUSE_MS. `fixed` (env override, e.g. 0 in tests) wins.
export function mtnPauses(messages,{fixed=null}={}){
  if(fixed!=null&&Number.isFinite(Number(fixed))) return messages.map((_,i)=>i?Math.max(0,Number(fixed)):0);
  const raw=messages.map((m,i)=>i?Math.min(3000,Math.max(900,500+String(m).length*28)):0);
  const total=raw.reduce((a,b)=>a+b,0);
  const k=total>MTN_MAX_TURN_PAUSE_MS?MTN_MAX_TURN_PAUSE_MS/total:1;
  return raw.map(ms=>Math.round(ms*k));
}

// ── Script (no AI) ───────────────────────────────────────────────────────────
const ASK={
  destination:['Where are you planning to go?'],
  date:['When are you planning to travel?','Dates or even just the month is fine'],
  travellers:['How many of you are going?','Any kids too?'],
  name:['Can I get your name please?'],
};
export function mtnAskNext(st,{knownName=''}={}){
  const next=mtnMissing(st,{knownName})[0];
  return next?[...ASK[next]]:[];
}
export function mtnGreeting(agency,{name=''}={}){
  const n=firstName(name);
  return [n?`Hey ${n} 👋`:'Hey 👋',`This is ${agency||MTN_DEFAULT_NAME}`,'Where are you planning to go?'];
}
export function mtnDoneMessages(st,{knownName=''}={}){
  const n=firstName(st?.name||knownName);
  return [`Perfect${n?` ${n}`:''}, noted everything 👍`,
    [st.destination,st.date,mtnTravellersText(st)].filter(Boolean).join(' · '),
    'Let me check availability and the best price for you',
    'Will get back to you here shortly'];
}
export function mtnMediaIntro(dest){
  return dest?`Check these out from our ${dest} trips 📸`:'Check these out from our trips 📸';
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
  return {state:s,newDestination:!!s.destination&&norm(s.destination)!==norm(before)};
}

// ── AI ───────────────────────────────────────────────────────────────────────
export function mtnBuildAiPrompt(st,{text='',agency='',mainPrompt='',kb='',packages=[],history=[],langName='English',knownName='',today=new Date(),replyStyle=''}={}){
  const missing=mtnMissing(st,{knownName});
  const have=mtnQualAnswers(st);
  const hist=(history||[]).slice(-10).map(h=>`${h?.role==='assistant'?'You':'Customer'}: ${clip(h?.content||h?.text,300)}`).join('\n');
  const system=[
    `You are a travel consultant at ${agency||MTN_DEFAULT_NAME}, a travel agency, chatting with a customer on WhatsApp.`,
    'Write exactly like a real person texting from their phone:',
    '- 1 to 4 SHORT messages. Each message is one line, usually under 12 words. Never a paragraph.',
    '- Casual, warm and natural. Lowercase-ish texting is fine. At most one emoji per reply, often none.',
    '- No bullet points, no numbered lists, no headings, no bold, no menus, no "choose an option", no buttons.',
    '- Never sound like a bot or a form: no "Please provide", "Kindly", "I am here to assist", "How may I help you today".',
    '- Ask only ONE question per reply, as the last message.',
    '- If the customer asked something, answer it first (from the facts below only — never invent prices, dates or inclusions). If you do not know, say the team will confirm.',
    '- If the customer sincerely asks whether they are talking to a bot or a real person, do not deny being an assistant: say you are the agency\'s assistant and the team is right here too.',
    `- Reply in ${langName}.`,
    '',
    'Your goal: get these booking details, one at a time, in this order: destination, travel date (a month is fine), number of travellers (adults and kids), name.',
    `Still missing: ${missing.length?missing.join(', '):'nothing'}.`,
    `Already known: ${Object.keys(have).length?JSON.stringify(have):'nothing yet'}.`,
    knownName?`The customer's name is ${clip(knownName,40)} (do not ask for it).`:'',
    `Today is ${today.toISOString().slice(0,10)}.`,
    '',
    packages.length?`Our packages:\n${packages.slice(0,30).map(pkgLine).join('\n')}`:'',
    mainPrompt?`About the agency:\n${clip(mainPrompt,3000)}`:'',
    kb?`Knowledge base:\n${clip(kb,3000)}`:'',
    replyStyle?`Style notes:\n${clip(replyStyle,800)}`:'',
    '',
    'Answer with JSON only, no other text:',
    '{"messages":["short msg", "..."],"destination":"","package_id":"","date":"","adults":0,"kids":0,"name":"","send_media":false,"handover":false}',
    '- destination/date/adults/kids/name: only what THIS customer message gives (empty or 0 otherwise). date as the customer said it, e.g. "15 Jan" or "March".',
    '- package_id: the id of the package the customer means, when clear.',
    '- send_media: true when the customer asks for photos, pics or a video.',
    '- handover: true only when the customer clearly asks for a human / to call / to talk to someone.',
    '- Do NOT ask in "messages" for a detail this message just gave you; ask for the next missing one.',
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
  const messages=mtnSplitMessages(Array.isArray(o.messages)?o.messages:String(o.messages||o.reply||''));
  if(!messages.length) return null;
  const num=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?Math.round(n):0;};
  return {messages,destination:clip(o.destination,60),pkgId:clip(o.package_id,40),date:clip(o.date,40),
    adults:num(o.adults),kids:num(o.kids),name:clip(o.name,40),sendMedia:o.send_media===true,handover:o.handover===true};
}
// Customer asks for pictures / a video in plain words.
export function mtnWantsMedia(text){
  return /\b(?:pics?|pictures?|photos?|images?|videos?|reels?|clips?)\b/i.test(String(text||''));
}
export function mtnWantsHuman(text){
  return /\b(?:talk|speak|chat|connect)\s+(?:to|with)\s+(?:an?\s+|the\s+|some\s*one|a\s+real\s+)?(?:agent|human|person|team|consultant|someone|executive|staff)\b|\bcall me\b/i.test(String(text||''));
}
export function mtnIsRestart(text){
  return /^(?:hi+|hello+|hey+|hii+|start|restart|start over|new trip|new booking)[!. ]*$/i.test(String(text||'').trim());
}

// ── One reply ────────────────────────────────────────────────────────────────
// The messages / media plan of one reply: `before` messages → media → `after` messages. With media,
// the closing question moves after the photos ("Ooh Manali 😍" / [photos, video] / "When are you
// planning to go?") and a short intro line goes before them.
export function mtnPlan(messages,{media=[],destination=''}={}){
  const msgs=[...messages];
  if(!media.length) return {before:msgs,media:[],after:[]};
  let after=[];
  if(msgs.length>1&&/\?\s*$/.test(msgs[msgs.length-1])) after=[msgs.pop()];
  else if(msgs.length===1&&/\?\s*$/.test(msgs[0])) after=[msgs.pop()];
  return {before:[...msgs,mtnMediaIntro(destination)],media,after};
}
