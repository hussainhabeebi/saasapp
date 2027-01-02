/* ═══════════════════════════════════════════════════════════════════════════
   🧳 TRAVELLER VAULT — travellers linked to every chat and lead, kept up to date from WhatsApp
   (pure rules, no I/O; storage, routes and the background jobs live in traveller-vault-routes.js).
   Travel agency accounts only (tvOn).

   A chat contact is the BOOKER. The people who actually travel are 👤 Profiles (pp_profiles),
   linked to the lead many-to-many (a father books for his family; the son books the same mother
   next year). On top of that link:
     1. Travellers panel in each chat: who travels, their documents, what is missing.
     2. Documents sent on WhatsApp are read (passport MRZ checked with its own check digits), matched
        to the right traveller and saved. When unsure, the customer is asked "whose is this?" with
        buttons, or staff pick in the panel. Bad photos get a "please resend" request.
     3. Checks: required documents per trip, passport 6-month rule, name / date-of-birth mismatch
        between a scan and the profile, the same passport on two profiles, minors without an adult.
        "Chase missing" sends each booker one message listing exactly what is still needed.
     4. Profile facts said in chat or voice notes ("my mother needs a wheelchair", "we are
        vegetarian", "my wife's date of birth is…") become suggested updates; low-risk ones
        (meal, seat, room, special assistance) can be accepted automatically.
   ═══════════════════════════════════════════════════════════════════════════ */
import {upMergePassport} from './umrah-pro.js';
import {ppDate,ppFullName,ppAge,ppTravelCheck,ppDocStatus,ppCurrentPassport,PP_DOC_TYPES,PP_RELATIONS} from './passenger-profiles.js';

const yes=v=>String(v||'').trim().toLowerCase()==='yes';
const clip=(v,n)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const lc=s=>String(s||'').toLowerCase();

// Travel agencies only (hospitality guests have their own suite).
export function tvOn(c){
  if(!c) return false;
  return lc(c.industry).trim()==='travel'||yes(c.ta_enabled);
}

/* ── Settings ── */
export const TV_DEFAULTS={
  capture:true,            // read documents customers send in chats
  ask_in_chat:true,        // ask "whose document is this?" with buttons, and ask to resend bad photos
  suggest:true,            // AI suggestions from what customers write / say
  auto_accept_low_risk:true,
  required:['passport','photo'],
  umrah_required:['vaccination'],   // added for Umrah / Hajj / Saudi trips
};
export const TV_LOW_RISK=['meal','seat','room','special_needs'];
export function tvSettings(raw){
  let s=raw; if(typeof s==='string'){ try{ s=JSON.parse(s); }catch(e){ s={}; } }
  s=s&&typeof s==='object'?s:{};
  const out={...TV_DEFAULTS};
  for(const k of ['capture','ask_in_chat','suggest','auto_accept_low_risk']) if(typeof s[k]==='boolean') out[k]=s[k];
  for(const k of ['required','umrah_required']) if(Array.isArray(s[k])) out[k]=[...new Set(s[k].map(String).filter(t=>Object.hasOwn(PP_DOC_TYPES,t)))];
  return out;
}

/* ── Names ── */
const TITLES=new Set(['mr','mrs','ms','miss','mstr','master','dr','md','haji','hajji','hajjah','sheikh','shaikh','smt','shri','sri','baby','bin','binti','bint']);
export function tvNameTokens(name){
  return lc(name).normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/[^a-z\s]/g,' ').split(/\s+/).filter(t=>t.length>1&&!TITLES.has(t));
}
// Share of the shorter name's words found in the other (0…1) and how many words matched.
export function tvNameScore(a,b){
  const x=tvNameTokens(a), y=tvNameTokens(b);
  if(!x.length||!y.length) return {score:0, common:0, shorter:0};
  const sy=new Set(y), common=new Set(x.filter(t=>sy.has(t))).size;
  const shorter=Math.min(new Set(x).size,new Set(y).size);
  return {score:common/shorter, common, shorter};
}
// "FATHIMA BINTI RAHMAN" → "Fathima Binti Rahman" (only when written all in capitals).
export function tvTitleCase(s){
  const t=String(s||'').trim();
  return t&&t===t.toUpperCase()?t.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu,(m,a,b)=>a+b.toUpperCase()):t;
}
const profileName=p=>ppFullName(p)||p?.name||'';

/* ── Reading a document (AI JSON → clean fields) ── */
export const TV_DOC_KINDS=['passport','passport_back','visa','residence','national_id','photo','vaccination','ticket','birth_certificate','marriage_certificate','other_document','not_document'];
export const TV_QUALITY_ISSUES={blurry:'blurry',glare:'has glare or reflections',cropped:'cut off at the edges',too_dark:'too dark',photocopy:'a photocopy or screen photo',wrong_page:'not the photo page'};
export const TV_DOC_PROMPT=`You are checking a file a customer sent to a travel agency on WhatsApp. Return ONLY a JSON object, no prose:
{"doc_type":"passport|passport_back|visa|residence|national_id|photo|vaccination|ticket|birth_certificate|marriage_certificate|other_document|not_document",
"quality":{"readable":true,"issues":["blurry|glare|cropped|too_dark|photocopy|wrong_page"]},
"fields":{"full_name":"","given_names":"","surname":"","document_number":"","nationality":"","date_of_birth":"YYYY-MM-DD","gender":"male|female|","issue_date":"YYYY-MM-DD","expiry_date":"YYYY-MM-DD","place_of_birth":"","issuing_country":"","visa_country":"","visa_type":"","father_name":"","mother_name":"","spouse_name":"","address":""},
"mrz_line1":"","mrz_line2":""}
Rules: passport = the photo/data page; passport_back = the last page (address, parents, spouse). residence = Iqama / Emirates ID / residence card. national_id = Aadhaar, CNIC and other national ID cards. photo = a passport-size photo of one person on a plain background. not_document = anything else (a selfie with friends, a screenshot of a chat, a product, a landscape).
mrz_line1 / mrz_line2: the two machine-readable lines of a passport, exactly, 44 characters each, < for fillers. Use "" for anything you cannot read. Never guess or invent characters.`;

export function tvParseJson(text){
  const s=String(text||''); const a=s.indexOf('{'), b=s.lastIndexOf('}');
  if(a<0||b<a) return null;
  try{ return JSON.parse(s.slice(a,b+1)); }catch(e){ return null; }
}
// Aadhaar numbers are never stored in full: only the last 4 digits.
export function tvMaskNationalId(number){
  const d=String(number||'').replace(/\s+/g,'');
  return /^\d{12}$/.test(d)?'XXXXXXXX'+d.slice(-4):d;
}
function splitName(full,given,surname){
  const g=clip(given,60), s=clip(surname,60);
  if(g||s) return {first_name:g||s, last_name:g?s:''};
  const t=clip(full,120).split(/\s+/).filter(Boolean);
  if(t.length<2) return {first_name:t[0]||'', last_name:''};
  return {first_name:t.slice(0,-1).join(' '), last_name:t[t.length-1]};
}
// ai: the model's JSON. Returns a clean reading, or null when nothing usable came back.
export function tvCleanReading(ai,today=new Date().toISOString().slice(0,10)){
  if(!ai||typeof ai!=='object') return null;
  const kind=TV_DOC_KINDS.includes(String(ai.doc_type))?String(ai.doc_type):'other_document';
  const f=ai.fields&&typeof ai.fields==='object'?ai.fields:{};
  const q=ai.quality&&typeof ai.quality==='object'?ai.quality:{};
  const issues=[...new Set((Array.isArray(q.issues)?q.issues:[]).map(String).filter(i=>Object.hasOwn(TV_QUALITY_ISSUES,i)))];
  const out={kind, quality_ok:q.readable!==false&&!issues.some(i=>['blurry','cropped','too_dark','wrong_page'].includes(i)), quality_issues:issues,
    fields:{full_name:clip(f.full_name,120), number:clip(f.document_number,40).replace(/\s+/g,'').toUpperCase().replace(/[^A-Z0-9/-]/g,''),
      nationality:clip(f.nationality,60), date_of_birth:ppDate(f.date_of_birth), gender:['male','female'].includes(lc(f.gender))?lc(f.gender):'',
      issue_date:ppDate(f.issue_date), expiry_date:ppDate(f.expiry_date), place_of_birth:clip(f.place_of_birth,60), issuing_country:clip(f.issuing_country,60),
      visa_country:clip(f.visa_country,60), visa_type:clip(f.visa_type,60), father_name:clip(f.father_name,120), mother_name:clip(f.mother_name,120),
      spouse_name:clip(f.spouse_name,120), address:clip(f.address,300)},
    verified:{}, mrz_found:false, mrz_valid:false, warnings:[]};
  let names=splitName(f.full_name,f.given_names,f.surname);
  if(kind==='passport'){
    const m=upMergePassport({full_name:out.fields.full_name, passport_no:out.fields.number, nationality:out.fields.nationality, dob:out.fields.date_of_birth,
      gender:out.fields.gender, passport_expiry:out.fields.expiry_date, place_of_birth:out.fields.place_of_birth, mrz_line1:ai.mrz_line1, mrz_line2:ai.mrz_line2},today);
    Object.assign(out.fields,{full_name:m.fields.full_name, number:m.fields.passport_no, nationality:m.fields.nationality, date_of_birth:m.fields.dob||'',
      gender:m.fields.gender, expiry_date:m.fields.passport_expiry||''});
    out.verified=m.verified; out.mrz_found=m.mrz_found; out.mrz_valid=m.mrz_valid; out.warnings=m.warnings;
    if(m.mrz_valid) names=splitName(m.fields.full_name);
    if(!out.fields.number) out.warnings.push('The passport number could not be read.');
    if(!out.fields.expiry_date) out.warnings.push('The expiry date could not be read.');
  }
  if(kind==='national_id') out.fields.number=tvMaskNationalId(out.fields.number);
  out.fields.first_name=tvTitleCase(names.first_name); out.fields.last_name=tvTitleCase(names.last_name);
  if(!out.fields.full_name) out.fields.full_name=[names.first_name,names.last_name].filter(Boolean).join(' ');
  if(out.fields.expiry_date&&out.fields.expiry_date<today&&kind!=='passport') out.warnings.push('This document has expired.');
  return out;
}
// Which 👤 Profiles document type a reading is saved as.
export function tvPpType(kind){
  return {passport:'passport',visa:'visa',residence:'residence',national_id:'national_id',photo:'photo',vaccination:'vaccination',ticket:'ticket',
    birth_certificate:'birth_certificate',marriage_certificate:'marriage_certificate'}[kind]||'other';
}
export function tvKindLabel(kind){
  return {passport:'passport',passport_back:'passport back page',visa:'visa',residence:'residence card',national_id:'ID card',photo:'photo',vaccination:'vaccination certificate',
    ticket:'ticket',birth_certificate:'birth certificate',marriage_certificate:'marriage certificate',other_document:'document'}[kind]||'document';
}

/* ── Who is this document for? ──
   candidates: [{id, first_name, last_name, name, date_of_birth, linked:bool, relation, docs:[{type, number, state, expiry_date}]}]
   → {profile_id, level:'certain'|'likely'|'none', reason, ranked:[ids…]} */
export function tvMatchTraveller(reading,candidates){
  const f=reading?.fields||{};
  const list=Array.isArray(candidates)?candidates:[];
  const none=(reason)=>({profile_id:null, level:'none', reason, ranked:list.filter(c=>c.linked).map(c=>c.id)});
  if(f.number&&!/^X+\d{4}$/.test(f.number)){
    const hit=list.find(c=>(c.docs||[]).some(d=>d.number&&d.number===f.number));
    if(hit) return {profile_id:hit.id, level:'certain', reason:'same document number', ranked:[hit.id]};
  }
  const name=f.full_name||[f.first_name,f.last_name].filter(Boolean).join(' ');
  if(!name){
    const linked=list.filter(c=>c.linked);
    if(linked.length===1) return {profile_id:linked[0].id, level:'likely', reason:'only traveller on this chat', ranked:[linked[0].id]};
    return none(linked.length?'no name on the document':'no travellers linked yet');
  }
  const scored=list.map(c=>{
    const s=tvNameScore(name,profileName(c));
    const dobBoth=!!(f.date_of_birth&&c.date_of_birth), dobSame=dobBoth&&f.date_of_birth===c.date_of_birth;
    const pp=ppCurrentPassport(c.docs||[]);
    const otherPassport=reading.kind==='passport'&&pp?.number&&f.number&&pp.number!==f.number&&pp.expiry_date&&f.expiry_date&&pp.expiry_date>=f.expiry_date;
    let level='none';
    if(dobBoth&&!dobSame) level='none';
    else if(s.score===1&&s.common>=1&&dobSame) level='certain';
    else if(c.linked&&s.score===1&&s.shorter>=2&&!otherPassport) level='certain';
    else if(s.common>=1&&(c.linked||s.score===1)) level='likely';
    return {c, s, level, dobSame, rank:(level==='certain'?2:level==='likely'?1:0)*10+s.score+(c.linked?0.5:0)};
  }).filter(x=>x.level!=='none').sort((a,b)=>b.rank-a.rank);
  if(!scored.length) return none('no traveller with this name');
  const top=scored[0];
  // Two travellers match equally well (same name in one family): never pick one on our own.
  if(scored[1]&&scored[1].level===top.level&&Math.abs(scored[1].rank-top.rank)<0.01) return {profile_id:null, level:'likely', reason:'more than one traveller matches', ranked:scored.map(x=>x.c.id)};
  return {profile_id:top.c.id, level:top.level, reason:top.level==='certain'?(top.dobSame?'same name and date of birth':'same name'):'similar name', ranked:scored.map(x=>x.c.id)};
}

// Problems between a scan and the profile it is saved to (never overwritten silently).
export function tvMismatches(reading,profile){
  const f=reading?.fields||{}, out=[];
  const pName=profileName(profile);
  if(f.full_name&&pName){ const s=tvNameScore(f.full_name,pName); if(s.score<1) out.push({code:'name_mismatch', message:`Name on the ${tvKindLabel(reading.kind)} (${f.full_name}) differs from the profile (${pName}).`}); }
  if(f.date_of_birth&&profile?.date_of_birth&&f.date_of_birth!==profile.date_of_birth) out.push({code:'dob_mismatch', message:`Date of birth on the ${tvKindLabel(reading.kind)} (${f.date_of_birth}) differs from the profile (${profile.date_of_birth}).`});
  if(f.gender&&profile?.gender&&f.gender!==profile.gender) out.push({code:'gender_mismatch', message:`Gender on the ${tvKindLabel(reading.kind)} differs from the profile.`});
  return out;
}
// Profile fields a scan may fill — only the empty ones.
export function tvProfileFill(reading,profile){
  const f=reading?.fields||{}, p=profile||{}, patch={};
  const set=(k,v)=>{ if(v&&!String(p[k]||'').trim()) patch[k]=v; };
  if(['passport','national_id','residence','visa','birth_certificate'].includes(reading?.kind)){
    if(!String(p.first_name||'').trim()&&!String(p.last_name||'').trim()){ set('first_name',f.first_name); set('last_name',f.last_name); }
    set('date_of_birth',f.date_of_birth); set('gender',f.gender);
    if(reading.kind!=='visa') set('nationality',f.nationality);
  }
  if(reading?.kind==='passport_back'&&f.address) set('address',f.address);
  return patch;
}
// What goes into the pp_documents row (validated again by ppCleanDocument when saved).
export function tvDocumentInput(reading){
  const f=reading.fields||{}, type=tvPpType(reading.kind);
  return {type, number:f.number, issue_date:f.issue_date, expiry_date:f.expiry_date, issuing_country:f.issuing_country||(type==='passport'?f.nationality:''),
    visa_country:f.visa_country, label:type==='other'?tvKindLabel(reading.kind).replace(/^./,ch=>ch.toUpperCase()):(type==='visa'?f.visa_type:''),
    place_of_issue:'', notes:''};
}

/* ── Trip on the lead (Route & travel dates: TravelTrips / TravelDates / Destination) ── */
export function tvTripFromLead(lead,today=new Date().toISOString().slice(0,10)){
  const l=lead||{};
  let trips=[];
  try{ const v=JSON.parse(l.TravelTrips||'[]'); if(Array.isArray(v)) trips=v.map(t=>({route:String(t?.route||''), depart:ppDate(t?.depart), ret:ppDate(t?.ret)})).filter(t=>t.depart||t.ret); }catch(e){}
  if(!trips.length){ const [a,b]=String(l.TravelDates||'').split('→').map(s=>ppDate(String(s).trim())); if(a||b) trips=[{route:'', depart:a||b, ret:b||''}]; }
  const upcoming=trips.filter(t=>(t.ret||t.depart)>=today).sort((x,y)=>String(x.depart||x.ret).localeCompare(String(y.depart||y.ret)));
  const t=upcoming[0]||null;
  const route=String(t?.route||l.TravelRoute||'');
  const destination=String(l.Destination||'').trim()||route.split('→').pop().trim();
  return {depart:t?.depart||'', ret:t?.ret||'', destination, route, has_dates:!!t};
}
export const TV_UMRAH_RE=/\b(umrah|umra|hajj|haj|saudi|ksa|makkah|mecca|makka|madinah|madina|medina|jeddah|jedda)\b/i;
export function tvRequiredDocs(trip,settings,lead={}){
  const s=tvSettings(settings);
  const text=[trip?.destination,trip?.route,lead?.ServiceCategory,lead?.TripType,lead?.InterestedProduct].join(' ');
  return [...new Set([...s.required,...(TV_UMRAH_RE.test(text)?s.umrah_required:[])])];
}

/* ── Readiness: per traveller, what is ok / missing / needs attention ──
   travellers: profiles with docs (clear numbers ok) + {relation, flags:[{code,message}], duplicate_of:[ids]} */
export function tvReadiness(travellers,trip,settings,lead={},today=new Date().toISOString().slice(0,10)){
  const required=tvRequiredDocs(trip,settings,lead);
  const list=(travellers||[]).map(p=>{
    const docs=(p.docs||[]).filter(d=>d.state!=='replaced');
    const items=required.map(type=>{
      const label=PP_DOC_TYPES[type]||type;
      const have=type==='passport'?[ppCurrentPassport(docs)].filter(Boolean):docs.filter(d=>d.type===type);
      if(!have.length) return {type, label, state:'missing'};
      const best=have.sort((a,b)=>String(b.expiry_date||'9').localeCompare(String(a.expiry_date||'9')))[0];
      const st=ppDocStatus(best,today);
      return {type, label, state:st==='expired'?'expired':st==='expiring'?'expiring':'ok', expiry_date:best.expiry_date||''};
    });
    const issues=[];
    if(trip?.depart) for(const i of ppTravelCheck(p,docs,{departure:trip.depart,ret:trip.ret,destination:''},today)) if(i.code!=='no_passport'&&i.code!=='minor') issues.push(i);
    for(const fl of p.flags||[]) issues.push({level:'warn', code:fl.code, message:fl.message});
    if((p.duplicate_of||[]).length) issues.push({level:'error', code:'duplicate_passport', message:`${profileName(p)}: the same passport number is on another profile.`});
    const age=p.date_of_birth?ppAge(p.date_of_birth,trip?.depart||today):null;
    const missing=items.filter(i=>i.state!=='ok');
    return {profile_id:p.id, name:profileName(p), relation:p.relation||'', age, items, issues,
      missing:missing.map(i=>i.type), ready:!missing.length&&!issues.some(i=>i.level==='error')};
  });
  const adults=list.filter(t=>t.age==null||t.age>=18).length;
  for(const t of list) if(t.age!=null&&t.age<18&&!adults) t.issues.push({level:'warn', code:'minor_alone', message:`${t.name} is under 18 and no adult traveller is linked to this booking.`});
  return {required, travellers:list, total:list.length, ready:list.filter(t=>t.ready).length,
    missing_count:list.reduce((n,t)=>n+t.missing.length,0), issue_count:list.reduce((n,t)=>n+t.issues.length,0)};
}

/* ── Messages to the customer ── */
const firstOf=s=>String(s||'').trim().split(/\s+/)[0]||'';
export function tvChaseMessage(readiness,{bookerName='',business='',trip=null}={}){
  const lines=(readiness?.travellers||[]).filter(t=>t.missing.length).map(t=>{
    const what=t.items.filter(i=>i.state!=='ok').map(i=>`${i.type==='passport'?'passport (photo page)':(PP_DOC_TYPES[i.type]||i.type).toLowerCase()}${i.state==='expired'?' — the one we have has expired':i.state==='expiring'?' — the one we have expires soon':''}`);
    return `• ${t.name||'Traveller'}: ${what.join(', ')}`;
  });
  if(!lines.length) return '';
  const hi=firstOf(bookerName)?`Hi ${firstOf(bookerName)},`:'Hi,';
  const when=trip?.depart?` for your trip on ${new Date(trip.depart+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})}`:'';
  return `${hi} to complete the booking${when} we still need:\n${lines.join('\n')}\n\nPlease send clear photos here — in daylight, whole page visible, no glare. 🙏${business?`\n— ${business}`:''}`;
}
export function tvResendMessage(reading){
  const why=(reading?.quality_issues||[]).map(i=>TV_QUALITY_ISSUES[i]).filter(Boolean);
  return `Thank you! The ${tvKindLabel(reading?.kind)} photo is ${why.length?why.join(' and '):'hard to read'}. Could you please send it again — in daylight, flat on a table, whole page visible and no glare? 🙏`;
}
// Buttons: up to 9 travellers + "Someone new". Titles ≤ 24 chars (WhatsApp list rows), unique.
export function tvAskOptions(travellers){
  const seen=new Set(), out=[];
  for(const t of (travellers||[]).slice(0,9)){
    let title=clip(profileName(t),24)||`Traveller ${out.length+1}`;
    while(seen.has(lc(title))) title=clip(title,21)+' '+(out.length+1);
    seen.add(lc(title)); out.push({title, value:`tv:${t.id}`, profile_id:t.id});
  }
  out.push({title:'Someone new', value:'tv:new', profile_id:'new'});
  return out;
}
export function tvAskText(reading){
  const n=reading?.fields?.full_name;
  return `Got the ${tvKindLabel(reading?.kind)}${n?` of ${n}`:''} ✅ Whose is it? Please choose:`;
}
const normAns=s=>lc(s).normalize('NFC').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
// The customer's reply → one of the options (exact title, its value, or its number), else null.
export function tvMatchAnswer(text,options){
  const t=normAns(text);
  if(!t) return null;
  const opts=Array.isArray(options)?options:[];
  const n=Number(t); if(Number.isInteger(n)&&n>=1&&n<=opts.length) return opts[n-1];
  return opts.find(o=>normAns(o.title)===t||normAns(o.value)===t)||null;
}

/* ── Suggested profile updates from what the customer writes / says ── */
// Cheap first pass — only messages that look like they carry a traveller fact go to the AI.
export const TV_SUGGEST_RE=/\b(wheel\s*chair|wheelchair|walker|stick|elderly|old age|disab\w*|pregnan\w*|diabet\w*|allerg\w*|medical|medicine|oxygen|heart|bp|sugar|veg\w*|non[\s-]?veg|vegan|jain|halal|meal|food|seat|window|aisle|room|bed|twin|double|single|sharing|born|birth|dob|d\.o\.b|age[ds]?|years? old|yrs|wife|husband|spouse|mother|mom|mum|umma|father|dad|uppa|son|daughter|child|children|kids?|baby|infant|brother|sister|grand\w*|uncle|aunt|cousin|friend|name|spelling|spelt|surname|nationality|passport|email|e-mail|@|emergency|contact|number|phone|mobile|adults?|pax|persons?|people|members?|family)\b/i;
export const TV_SUGGEST_FIELDS={
  new_traveller:'New traveller', first_name:'First name', last_name:'Last name', date_of_birth:'Date of birth', gender:'Gender', nationality:'Nationality',
  email:'Email', phone:'Phone', relation:'Relation', meal:'Meal preference', seat:'Seat preference', room:'Room preference',
  special_needs:'Special assistance / medical', emergency_contact:'Emergency contact',
};
export function tvSuggestPrompt(travellers,bookerName){
  const known=(travellers||[]).map(t=>`- ${profileName(t)||'(no name)'}${t.relation?` (${t.relation})`:''}`).join('\n')||'(none yet)';
  return `You read a WhatsApp chat between a travel agency and a customer${bookerName?` (${bookerName})`:''} who books for themselves and their family.
Travellers already on file for this customer:
${known}
From the customer's LATEST message only (earlier lines are context), list facts about a traveller the agency should save. Return ONLY JSON:
{"updates":[{"traveller":"the name or relation the customer used (\\"me\\" for themselves)","relation":"self|spouse|child|parent|sibling|relative|friend|colleague|other|","field":"new_traveller|first_name|last_name|date_of_birth|gender|nationality|email|phone|relation|meal|seat|room|special_needs|emergency_contact","value":"","quote":"the customer's exact words"}]}
- new_traveller: a person who will travel and is not in the list (value = their name, or the relation if no name).
- date_of_birth as YYYY-MM-DD only when a full date is given. special_needs: wheelchair, medical needs, allergies, pregnancy.
- Only facts the customer states. No guesses, no prices, no travel dates, no passport numbers. Nothing to save → {"updates":[]}.`;
}
const REL_WORDS={self:/\b(me|myself|i|self|mine)\b/, spouse:/\b(wife|husband|spouse|bharya|bhartav|begum)\b/, child:/\b(son|daughter|child|kid|baby|infant|mol|mon)\b/,
  parent:/\b(mother|mom|mum|umma|ammi|amma|father|dad|uppa|abba|papa|parents?)\b/, sibling:/\b(brother|sister|sibling)\b/, relative:/\b(uncle|aunt|cousin|grand\w*|nephew|niece|in-?law)\b/};
export function tvRelationOf(text){
  const t=lc(text);
  for(const [rel,re] of Object.entries(REL_WORDS)) if(re.test(t)) return rel;
  return '';
}
function cleanValue(field,v){
  const s=clip(v,field==='special_needs'?200:120);
  if(!s) return '';
  if(field==='date_of_birth') return ppDate(s);
  if(field==='gender') return ['male','female'].includes(lc(s))?lc(s):'';
  if(field==='relation') return PP_RELATIONS.includes(lc(s))&&lc(s)?lc(s):'';
  if(field==='email') return /^[^\s@,<>]+@[^\s@,<>]+\.[a-z]{2,}$/i.test(s)?lc(s):'';
  if(field==='phone'){ const d=s.replace(/[^\d+]/g,''); return d.replace(/\D/g,'').length>=7?d:''; }
  return s;
}
// ai: {updates:[…]} → [{profile_id|null, traveller_hint, relation, field, value, quote, low_risk}]
export function tvCleanSuggestions(ai,travellers){
  const list=Array.isArray(ai?.updates)?ai.updates:[];
  const ts=travellers||[];
  const out=[], seen=new Set();
  for(const u of list.slice(0,12)){
    const field=String(u?.field||'');
    if(!Object.hasOwn(TV_SUGGEST_FIELDS,field)) continue;
    const value=cleanValue(field,u?.value);
    if(!value&&field!=='new_traveller') continue;
    const hint=clip(u?.traveller,60);
    const relation=PP_RELATIONS.includes(lc(u?.relation))&&lc(u?.relation)?lc(u.relation):tvRelationOf(hint);
    let profile_id=null;
    if(field!=='new_traveller'){
      const byName=hint?ts.filter(t=>tvNameScore(hint,profileName(t)).common>=1):[];
      const byRel=relation?ts.filter(t=>t.relation===relation):[];
      const pick=byName.length===1?byName[0]:byRel.length===1?byRel[0]:(!hint&&ts.length===1?ts[0]:null);
      profile_id=pick?.id||null;
    }else if(ts.some(t=>[hint,value].some(n=>n&&tvNameTokens(n).length&&tvNameScore(n,profileName(t)).score===1))) continue;   // already on file
    const nv=field==='new_traveller'?(value||hint||relation):value;
    if(!nv) continue;
    const key=`${profile_id}|${field}|${lc(nv)}`;
    if(seen.has(key)) continue; seen.add(key);
    out.push({profile_id, traveller_hint:hint, relation, field, value:nv, quote:clip(u?.quote,200), low_risk:TV_LOW_RISK.includes(field)});
  }
  return out;
}
// The profile patch an accepted suggestion makes. special_needs is appended to the notes.
export function tvSuggestionPatch(s,profile){
  const p=profile||{};
  if(s.field==='special_needs'){
    const notes=String(p.notes||'');
    if(lc(notes).includes(lc(s.value))) return {};
    return {notes:(notes?notes+'\n':'')+`♿ ${s.value}`};
  }
  if(s.field==='phone') return {whatsapp:p.whatsapp||s.value, phone:p.phone||s.value};
  if(['first_name','last_name','date_of_birth','gender','nationality','email','relation','meal','seat','room','emergency_contact'].includes(s.field)) return {[s.field]:s.value};
  return {};
}
// A new traveller's profile from a suggestion ("my mother Khadeeja") or a scan.
export function tvNewProfileInput({name='',relation='',reading=null,bookerPhone='',leadId=null}={}){
  const f=reading?.fields||{};
  const n=splitName(name||f.full_name,'','');
  const first=reading?f.first_name:tvTitleCase(n.first_name), last=reading?f.last_name:tvTitleCase(n.last_name);
  return {first_name:first||'', last_name:last||'', date_of_birth:f.date_of_birth||'', gender:f.gender||'', nationality:reading?.kind==='visa'?'':(f.nationality||''),
    relation:PP_RELATIONS.includes(relation)?relation:'', whatsapp:relation==='self'?bookerPhone:'', lead_id:leadId, tags:'WhatsApp'};
}
