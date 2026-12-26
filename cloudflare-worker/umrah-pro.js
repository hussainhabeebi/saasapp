/* ═══════════════════════════════════════════════════════════════════════════
   🧰 UMRAH PRO TOOLS — Phase 3 add-on of 🕌 Umrah & Visa Ops (pure rules; routes in
   umrah-pro-routes.js). Its own switch (CLIENTS.umrah_pro_enabled), only while Umrah Ops is on.

   • Seat maps: a 2+2 (standard) or 2+1 (VIP) grid per bus; seats past the agency's allocation are
     the partners' seats. Family auto-seating keeps each booking together.
   • Passport / visa reading: the scan is read by AI, and a passport's machine-readable zone (MRZ)
     is then checked with its own check digits, so a field is only marked "verified" when the MRZ
     proves it. Staff always confirm before anything is saved.
   • WhatsApp automation: receipt, visa received, departure and balance reminders — only to
     customers who gave consent, as approved templates (any time) or plain text (24 h window).
   • Pilgrim ID cards, alerts and analytics.
   ═══════════════════════════════════════════════════════════════════════════ */
import {uoOn,uoMoney,uoDay} from './umrah-ops.js';

const yes=v=>String(v||'').trim().toLowerCase()==='yes';
export function upOn(c){ return uoOn(c) && yes(c?.umrah_pro_enabled); }

/* ── MRZ (ICAO 9303 TD3 passports: two lines of 44) ── */
const val=ch=>ch==='<'?0:/[0-9]/.test(ch)?Number(ch):/[A-Z]/.test(ch)?ch.charCodeAt(0)-55:NaN;
export function mrzCheckDigit(s){
  const w=[7,3,1]; let sum=0;
  for(let i=0;i<s.length;i++){ const v=val(s[i]); if(Number.isNaN(v)) return -1; sum+=v*w[i%3]; }
  return sum%10;
}
export function mrzNormLine(s){ return String(s||'').toUpperCase().replace(/[«‹]/g,'<').replace(/\s+/g,'').replace(/[^A-Z0-9<]/g,'').slice(0,44).padEnd(44,'<'); }
const NATIONS={IND:'Indian',PAK:'Pakistani',BGD:'Bangladeshi',LKA:'Sri Lankan',NPL:'Nepalese',PHL:'Filipino',IDN:'Indonesian',EGY:'Egyptian',SDN:'Sudanese',JOR:'Jordanian',SYR:'Syrian',LBN:'Lebanese',PSE:'Palestinian',YEM:'Yemeni',QAT:'Qatari',SAU:'Saudi',ARE:'Emirati',KWT:'Kuwaiti',BHR:'Bahraini',OMN:'Omani',IRN:'Iranian',IRQ:'Iraqi',TUR:'Turkish',AFG:'Afghan',MAR:'Moroccan',TUN:'Tunisian',DZA:'Algerian',ETH:'Ethiopian',KEN:'Kenyan',NGA:'Nigerian',SOM:'Somali',MYS:'Malaysian',GBR:'British',USA:'American',CAN:'Canadian',AUS:'Australian',FRA:'French',DEU:'German',D:'German'};
export function mrzNationality(code){ const c=String(code||'').replace(/</g,''); return NATIONS[c]||c; }
function yymmdd(s,{future}={}){
  if(!/^\d{6}$/.test(s)) return '';
  const yy=Number(s.slice(0,2)), mm=s.slice(2,4), dd=s.slice(4,6);
  const nowYY=new Date().getUTCFullYear()%100;
  const year=future?2000+yy:(yy>nowYY?1900+yy:2000+yy);
  const iso=`${year}-${mm}-${dd}`;
  return uoDay(iso)&&!Number.isNaN(Date.parse(iso+'T00:00:00Z'))?iso:'';
}
// Returns {valid, checks:{passport_no,dob,expiry,composite}, fields:{…}} or null if not a TD3 MRZ.
export function mrzParse(line1,line2){
  const l1=mrzNormLine(line1), l2=mrzNormLine(line2);
  if(!l1.startsWith('P')) return null;
  const names=l1.slice(5).split('<<');
  const surname=names[0].replace(/</g,' ').trim(), given=(names.slice(1).join(' ')||'').replace(/</g,' ').replace(/\s+/g,' ').trim();
  const pno=l2.slice(0,9), pnoCd=l2[9], nat=l2.slice(10,13), dob=l2.slice(13,19), dobCd=l2[19], sex=l2[20], exp=l2.slice(21,27), expCd=l2[27];
  const composite=l2.slice(0,10)+l2.slice(13,20)+l2.slice(21,43), compCd=l2[43];
  const ok=(s,cd)=>String(mrzCheckDigit(s))===cd;
  const checks={passport_no:ok(pno,pnoCd), dob:ok(dob,dobCd), expiry:ok(exp,expCd), composite:compCd==='<'||ok(composite,compCd)};
  return {valid:Object.values(checks).every(Boolean), checks, fields:{
    full_name:[given,surname].filter(Boolean).join(' '), surname, given_names:given, issuing_state:l1.slice(2,5).replace(/</g,''),
    passport_no:pno.replace(/</g,''), nationality:mrzNationality(nat), nationality_code:nat.replace(/</g,''),
    dob:yymmdd(dob), gender:sex==='M'?'male':sex==='F'?'female':'', passport_expiry:yymmdd(exp,{future:true})}};
}
// Combine the AI reading with the MRZ: MRZ-verified values win and are flagged; the rest are
// returned as "read, please check".
export function upMergePassport(ai,today=new Date().toISOString().slice(0,10)){
  const a=ai&&typeof ai==='object'?ai:{};
  const mrz=a.mrz_line1&&a.mrz_line2?mrzParse(a.mrz_line1,a.mrz_line2):null;
  const clean=v=>String(v??'').trim();
  const fields={full_name:clean(a.full_name), passport_no:clean(a.passport_no).toUpperCase().replace(/[^A-Z0-9]/g,''), nationality:clean(a.nationality),
    dob:uoDay(a.dob), gender:['male','female'].includes(String(a.gender||'').toLowerCase())?String(a.gender).toLowerCase():'', passport_expiry:uoDay(a.passport_expiry), place_of_birth:clean(a.place_of_birth)};
  const verified={};
  if(mrz){
    for(const k of ['passport_no','dob','passport_expiry']){
      const ck=k==='passport_expiry'?'expiry':k;
      if(mrz.checks[ck] && mrz.fields[k]){ fields[k]=mrz.fields[k]; verified[k]=true; }
    }
    if(mrz.valid){ if(mrz.fields.full_name) fields.full_name=mrz.fields.full_name; if(mrz.fields.gender) fields.gender=mrz.fields.gender; if(mrz.fields.nationality) fields.nationality=mrz.fields.nationality; verified.full_name=verified.gender=verified.nationality=true; }
  }
  const warnings=[];
  if(!mrz) warnings.push('No machine-readable zone found — check every field against the passport.');
  else if(!mrz.valid) warnings.push('The machine-readable zone did not pass all its check digits — fields not marked ✓ must be checked by hand.');
  if(fields.passport_expiry && fields.passport_expiry<today) warnings.push('This passport has expired.');
  return {fields, verified, mrz_found:!!mrz, mrz_valid:!!mrz?.valid, warnings};
}
export const UP_PASSPORT_PROMPT=`You are reading a scan of a passport data page for a travel agency. Return ONLY a JSON object, no prose, with these keys:
{"full_name":"given names then surname, as printed","passport_no":"","nationality":"","dob":"YYYY-MM-DD","gender":"male|female","passport_expiry":"YYYY-MM-DD","place_of_birth":"","mrz_line1":"first machine-readable line exactly, 44 chars, using < for fillers","mrz_line2":"second machine-readable line exactly, 44 chars"}
Use "" for anything you cannot read. Never guess or invent characters.`;
export const UP_VISA_PROMPT=`You are reading a visa document (e.g. a Saudi e-visa PDF) for a travel agency. Return ONLY a JSON object, no prose:
{"visa_number":"","visa_type":"","holder_name":"","passport_no":"","nationality":"","issue_date":"YYYY-MM-DD","valid_until":"YYYY-MM-DD","duration_days":"","entry_type":"single|multiple|"}
Use "" for anything you cannot read. Never guess.`;
export function upParseAiJson(text){
  const s=String(text||''); const a=s.indexOf('{'), b=s.lastIndexOf('}');
  if(a<0||b<a) return null;
  try{ return JSON.parse(s.slice(a,b+1)); }catch(e){ return null; }
}
export function upCheckVisa(ai,visa){
  const a=ai&&typeof ai==='object'?ai:{};
  const pk=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const fields={visa_number:String(a.visa_number||'').trim().slice(0,40), valid_until:uoDay(a.valid_until), issue_date:uoDay(a.issue_date), visa_type_read:String(a.visa_type||'').slice(0,60), holder_name:String(a.holder_name||'').slice(0,120), passport_no:pk(a.passport_no)};
  const warnings=[];
  if(!fields.visa_number) warnings.push('Visa number not found — enter it by hand.');
  if(visa?.passport_no && fields.passport_no && pk(visa.passport_no)!==fields.passport_no) warnings.push(`Passport on the visa (${fields.passport_no}) does not match the application (${visa.passport_no}).`);
  if(fields.valid_until && fields.valid_until<new Date().toISOString().slice(0,10)) warnings.push('This visa has already expired.');
  return {fields, passport_match:!!(visa?.passport_no&&fields.passport_no&&pk(visa.passport_no)===fields.passport_no), warnings};
}

/* ── seat maps ── */
export function upSeatLayout(bus){
  const capacity=Math.max(1,Number(bus?.capacity)||45), allocated=Math.min(capacity,Math.max(0,Number(bus?.allocated)||capacity));
  const perRow=bus?.bus_type==='vip'?3:4;
  const rows=[];
  for(let s=1,r=0;s<=capacity;r++){
    const row=[]; for(let i=0;i<perRow&&s<=capacity;i++,s++) row.push({no:s, partner:s>allocated});
    rows.push(row);
  }
  return {capacity, allocated, perRow, aisleAfter:2, rows};
}
// assignments: [{passenger_id, seat_no}] for passengers on this bus. Returns {error} or {ok}.
export function upValidateSeats(bus,passengers,assignments){
  const L=upSeatLayout(bus);
  const ids=new Set(passengers.map(p=>Number(p.id)));
  const taken=new Map();
  for(const a of assignments){
    if(!ids.has(Number(a.passenger_id))) return {error:'A traveller in this seat plan is not on this bus.'};
    if(a.seat_no===''||a.seat_no==null) continue;
    const n=Number(a.seat_no);
    if(!Number.isInteger(n)||n<1||n>L.allocated) return {error:`Seat ${a.seat_no} is not one of your ${L.allocated} seats on this bus.`};
    if(taken.has(n)) return {error:`Seat ${n} is given to two travellers.`};
    taken.set(n,a.passenger_id);
  }
  return {ok:true};
}
// Family auto-seating: each booking gets the first run of consecutive free seats it fits in,
// else the first free seats. groups: [[passenger,…],…] in booking order; current: {passenger_id: seat}.
export function upAutoSeat(bus,groups,current={}){
  const L=upSeatLayout(bus);
  const used=new Set(Object.values(current).map(Number).filter(Boolean));
  const out={...current};
  const free=()=>{ const f=[]; for(let s=1;s<=L.allocated;s++) if(!used.has(s)) f.push(s); return f; };
  for(const g of groups){
    const need=g.filter(p=>p.needs_seat!==false&&!out[p.id]);
    if(!need.length) continue;
    const f=free(); if(!f.length) break;
    let start=-1;
    for(let i=0;i+need.length<=f.length;i++){ if(f[i+need.length-1]-f[i]===need.length-1){ start=i; break; } }
    const pick=start>=0?f.slice(start,start+need.length):f.slice(0,need.length);
    need.forEach((p,i)=>{ if(pick[i]){ out[p.id]=pick[i]; used.add(pick[i]); } });
  }
  return out;
}

/* ── WhatsApp automation ── */
export const UP_WA_EVENTS={
  payment_receipt:{label:'Payment received',text:'Assalamu alaikum {name}, we received {amount} for booking {ref} ({receipt}). Balance: {balance}. Thank you — {agency}.'},
  visa_received:{label:'Visa received',text:'Assalamu alaikum {name}, your {visa_type} visa is ready (no. {visa_number}). We will share the copy shortly — {agency}.'},
  departure_reminder:{label:'Departure reminder',days:2,text:'Assalamu alaikum {name}, reminder: your {package} Umrah departs on {date} at {time} from {pickup}. Please report by {report_time}. Ameer: {ameer} {ameer_phone}. — {agency}'},
  balance_reminder:{label:'Balance reminder',days:7,text:'Assalamu alaikum {name}, your booking {ref} for {date} has a balance of {balance}. Kindly settle before departure — {agency}.'},
  // Policies (umrah-plus.js): sent by the daily run. {link} is the customer's private trip page (Settings → Policies → customer page address).
  deposit_reminder:{label:'Deposit overdue reminder',text:'Assalamu alaikum {name}, the deposit of {deposit} for booking {ref} ({package}, {date}) is now due. Kindly pay to keep your seats. Details: {link} — {agency}.'},
  feedback_request:{label:'Feedback request (days after return)',days:1,text:'Assalamu alaikum {name}, we hope your {package} Umrah was blessed. Please rate your trip: {link} — {agency}.'},
};
export function upWaConfig(raw){
  const r=raw&&typeof raw==='object'?raw:{};
  const ev={};
  for(const [k,d] of Object.entries(UP_WA_EVENTS)){
    const e=r.events?.[k]||{};
    ev[k]={on:e.on===true, template:String(e.template||'').trim().slice(0,80), language:String(e.language||'en').trim().slice(0,10)||'en',
      params:String(e.params||'').slice(0,300), text:String(e.text||d.text).slice(0,1000), ...(d.days!=null?{days:Math.min(30,Math.max(0,Math.floor(Number(e.days??d.days))||0))}:{})};
  }
  return {enabled:r.enabled===true, country_code:String(r.country_code||'974').replace(/\D/g,'').slice(0,4)||'974', events:ev};
}
export function upFill(tpl,vars){ return String(tpl||'').replace(/\{(\w+)\}/g,(m,k)=>vars[k]!=null&&vars[k]!==''?String(vars[k]):'—'); }
export function upPhone(raw,cc='974'){
  let d=String(raw||'').replace(/\D/g,'');
  if(!d) return '';
  if(d.startsWith('00')) d=d.slice(2);
  else if(d.startsWith('0')) d=cc+d.slice(1);
  else if(d.length<=8) d=cc+d;
  return d.length>=8&&d.length<=15?d:'';
}
// The Graph API body for one message (template when one is named, else plain text).
export function upWaMessage(eventCfg,vars,to){
  if(eventCfg.template){
    const params=String(eventCfg.params||'').split(',').map(s=>s.trim()).filter(Boolean).map(p=>({type:'text',text:upFill(p,vars).slice(0,1000)}));
    return {messaging_product:'whatsapp',to,type:'template',template:{name:eventCfg.template,language:{code:eventCfg.language||'en'},components:params.length?[{type:'body',parameters:params}]:[]}};
  }
  return {messaging_product:'whatsapp',to,type:'text',text:{body:upFill(eventCfg.text,vars)}};
}

/* ── analytics helpers ── */
export function upDays(a,b){ const x=Date.parse(String(a).slice(0,10)+'T00:00:00Z'), y=Date.parse(String(b).slice(0,10)+'T00:00:00Z'); return Number.isNaN(x)||Number.isNaN(y)?null:Math.round((y-x)/86400000); }
export function upMedian(list){ const a=list.filter(n=>n!=null&&Number.isFinite(n)).sort((x,y)=>x-y); if(!a.length) return null; const m=Math.floor(a.length/2); return a.length%2?a[m]:uoMoney((a[m-1]+a[m])/2); }
