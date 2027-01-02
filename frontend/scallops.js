/* ── SCALLOPS (scallops.html) — enquiry & quotation CRM for a destination / tour operator ─────────────
   Built for a Lakshadweep operator. Opened instead of dashboard.html for a client whose
   CLIENTS.custom_dashboard is 'scallops' (Leadvyne Admin → Edit client, or the skin picker).

   Two jobs, two places:
   • Telecallers capture a call step by step (📞 New Enquiry): first the customer — name, contact
     number, B2B / B2C, agency, lead source — then what the customer is asking for. B2B rates, a
     brochure, an itinerary or package details are shared and the status is saved right there; only a
     quotation request opens the travel fields (passengers, island, resort category, dates, nights,
     rooms, meal plan, other requirements) and, once submitted, goes to the Quotation Team.
   • The Quotation Team works in its own section (📝 Quotation Team, 🗂️ Quotation Queue): the requests
     given to them, where they set Pending / In Progress / Sent / Follow-up / Confirmed, the date the
     quotation was sent, the amount and their remarks. Telecallers see that status, read-only.

   Nothing new on the server. Every enquiry lives on the customer's lead (NocoDB Leads, one lead per
   phone number, columns created on first use):
     ScCustomer   JSON {type:'B2B'|'B2C', agency, source, email, city}
     ScEnquiries  JSON [{id, seq, createdAt, createdBy, source, kind:'info'|'quotation', asks:[…],
                  shared:[…], shareVia, status, note, followUp, followTime, followNote, followBy:'tc'|'qt',
                  lostReason, adults, children, childAges, islands:[…], resort, travelDate, flexible,
                  nights, rooms, meal, extras:[…], budget, reqNote, submittedAt, submittedBy, qAssignee,
                  qPickedAt, qStartedAt, qSentAt, qAmount, qRef, confirmedAt, remarks:[{at,by,text,who}],
                  statusLog:[{at,by,from,to,note}], fuId, fuDue}]   — the last one is the active one.
     ScAudit      JSON [{at, by, act, detail, enq}] newest first.
   The quotation team is added to the lead's SharedWith when a quotation is requested, so the
   server shows them the lead whichever WhatsApp number it came from. The active enquiry is mirrored
   to the dashboard's travel columns (TravelStatus, TravelFollowUpAt, Stage won/lost, Destination…).
   Follow-ups and call-backs use /travel-insights/followups (phone / desktop push + email).

   Settings (owner / admin): CLIENTS.scallops_config = {name, tag, prefix, roles:{email:'tc'|'qt'|'both'},
   assign:'least'|'round'|'none', fuDays, islands, resorts, meals, sources, extras, lost,
   links:{rates, brochure, itin}}.
   The Travel Agency modules and the WhatsApp Inbox open inside the page, as in the Flight CRM. ── */

const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
const NC=WORKER+'/nocodb';
const LEADS_TABLE='mvg6rcw0ia5qqrx';
const CLIENTS_TABLE='mxl33bg4wi70fqj';
const FULL_ROLES=['admin','general_manager'];

/* ═════════ Vocabulary ═════════ */
const STATUSES=[
  {key:'new',        label:'New – to capture',    pill:'gray',   ts:'new'},
  {key:'shared',     label:'Info Shared',         pill:'teal',   ts:'first_call'},
  {key:'callback',   label:'Call Back',           pill:'violet', ts:'follow_up_pending'},
  {key:'pending',    label:'Quotation Pending',   pill:'red',    ts:'first_call',        q:true},
  {key:'in_progress',label:'In Progress',         pill:'blue',   ts:'first_call',        q:true},
  {key:'sent',       label:'Sent',                pill:'green',  ts:'quote_sent',        q:true},
  {key:'followup',   label:'Follow-up Required',  pill:'amber',  ts:'follow_up_pending', q:true},
  {key:'confirmed',  label:'Confirmed / Booked',  pill:'slate',  ts:'booking_closed',    q:true, won:true},
  {key:'lost',       label:'Not Interested',      pill:'gray',   ts:'booking_not_done',  lost:true},
];
const ST=Object.fromEntries(STATUSES.map((s,i)=>[s.key,{...s,i}]));
const Q_STATUSES=['pending','in_progress','sent','followup','confirmed','lost'];
const OPEN_Q=['pending','in_progress'];
const isClosed=k=>k==='confirmed'||k==='lost'||k==='shared';
const ASKS=[
  {key:'b2b_rates', label:'B2B Rates',       icon:'💼', desc:'Agent rate sheet / net rates', link:'rates'},
  {key:'brochure',  label:'Brochure',        icon:'📘', desc:'Company / destination brochure', link:'brochure'},
  {key:'itinerary', label:'Itinerary',       icon:'🗺️', desc:'Sample day-wise itinerary', link:'itin'},
  {key:'packages',  label:'Package details', icon:'🏝️', desc:'Packages, inclusions, permits'},
  {key:'general',   label:'General info',    icon:'ℹ️', desc:'Permit, ship, flights, best season…'},
];
const ASK=Object.fromEntries(ASKS.map(a=>[a.key,a]));
// The outcome of the last call to the customer (kept on the customer, ScCustomer.callSt) — filterable on Enquiries.
const CALL_ST=[{key:'dna',label:'Did Not Answer',icon:'📵'},{key:'busy',label:'Busy',icon:'⛔'},{key:'notint',label:'Not Interested',icon:'✖'},
  {key:'call',label:'Call',icon:'📞'},{key:'followback',label:'Follow Back',icon:'🔁'},{key:'later',label:'Call Later',icon:'⏰'}];
const CST=Object.fromEntries(CALL_ST.map(c=>[c.key,c]));
const DEF={
  islands:['Agatti','Bangaram','Kavaratti','Kadmat','Minicoy','Kalpeni','Thinnakara','Kiltan','Not decided'],
  resorts:['Budget / Homestay','3 Star','4 Star','Premium / Luxury','Government resort','Any'],
  meals:['Room only (EP)','Breakfast (CP)','Half Board (MAP)','Full Board (AP)'],
  sources:['Phone Call','Outgoing Call','WhatsApp','Website','Instagram / Facebook','Referral','Walk-in','Repeat customer'],
  extras:['Flight tickets','Ship tickets','Entry permit','Airport transfer','Scuba diving','Water sports','Honeymoon setup','Island hopping'],
  lost:['Price too high','Booked elsewhere','Dates not available','Permit / document issue','Plan postponed','Only checking rates','No response'],
};

/* ═════════ State ═════════ */
let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let clientId='', clientRecord=null, leadCols=new Set();
let leads=[], numbers=[], assignments={};
let page='dashboard';
const period={dashboard:'month', enquiries:'all', reports:'month'};
const filt={type:'', status:'', call:'', cust:'', staff:[], qt:'', source:'', q:''};
const qf={from:'', to:'', status:'', who:'', q:''};
let enqShown=80, reportTab='tc';
let sel=null;          // open enquiry: {leadId, enqId, tab, where:'inline'|'drawer'}
let W=null;            // New Enquiry wizard
let _pollTimer=null, _lastSig='';

/* ═════════ Helpers ═════════ */
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const todayStr=()=>localDay(new Date());
function localDay(d){ const x=new Date(d); if(isNaN(x)) return ''; return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; }
function addDays(day,n){ const d=new Date(day+'T12:00:00'); d.setDate(d.getDate()+n); return localDay(d); }
function parseDate(v){ if(!v) return null; const s=String(v).trim(); const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(s)?s+'T12:00:00':/^\d{4}-\d{2}-\d{2} \d/.test(s)?s.replace(' ','T')+(/[zZ+]/.test(s.slice(10))?'':'Z'):s); return isNaN(d)?null:d; }
function fmtDate(v){ const d=parseDate(v); if(!d) return ''; return `${String(d.getDate()).padStart(2,'0')}-${String(d.getMonth()+1).padStart(2,'0')}-${d.getFullYear()}`; }
function fmtShort(v){ const d=parseDate(v); if(!d) return ''; return d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',...(d.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{})}); }
function fmtDT(v){ const d=parseDate(v); if(!d) return ''; return fmtShort(d)+', '+d.toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}); }
function ago(v){ const d=parseDate(v); if(!d) return ''; const s=(Date.now()-d)/1000; if(s<60) return 'just now'; if(s<3600) return Math.floor(s/60)+'m'; if(s<86400) return Math.floor(s/3600)+'h'; return Math.floor(s/86400)+'d'; }
function hoursBetween(a,b){ const x=parseDate(a), y=parseDate(b); return x&&y?(y-x)/3600e3:null; }
function initials(n){ return String(n||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?'; }
function money(n){ n=Number(n)||0; return n?'₹'+n.toLocaleString('en-IN',{maximumFractionDigits:0}):''; }
function toast(msg,kind){ const t=document.createElement('div'); t.className='toast'+(kind?' '+kind:''); t.textContent=msg; $('toasts').appendChild(t); setTimeout(()=>t.remove(),kind==='err'?6000:3200); }
function parseJSON(v,fb){ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x==null?fb:x; }catch(e){ return fb; } }
function uid(){ return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,6); }
const digits=s=>String(s||'').replace(/\D/g,'');
const lines=v=>String(v||'').split('\n').map(s=>s.trim()).filter(Boolean);
function cfg(){ const c=parseJSON(clientRecord?.scallops_config,{}); return c&&typeof c==='object'?c:{}; }
function list(k){ const v=cfg()[k]; return Array.isArray(v)&&v.length?v:DEF[k]; }
function prefix(){ return String(cfg().prefix||'SCQ').toUpperCase(); }
function enqCode(l,e){ const base=prefix()+(1000+Number(l.Id)); return e&&e.seq>1?`${base}-${e.seq}`:base; }
function phoneOf(l){ const p=String(l?.Phone||''); return p.startsWith('ig:')?'Instagram':p; }
function nameOf(l){ return String(l?.Name||'').trim()||phoneOf(l)||'Customer'; }
// 💬 / ✉️ Contact the customer straight from the user's own WhatsApp and email app.
function senderEmail(){ return String(cfg().senderEmail||'hello@thescallops.com').trim(); }
function waNum(p){ if(String(p||'').startsWith('ig:')) return ''; let d=digits(p); if(d.length===10) d=String(cfg().cc||'91')+d; return d.length>=10?d:''; }
function greetText(name){ const n=String(name||'').trim().split(/\s+/)[0]; return `Hello${n?' '+n:''},\nThank you for contacting ${cfg().name||'Scallops'}.`; }
function waHref(phone,name){ const d=waNum(phone); return d?`https://wa.me/${d}?text=${encodeURIComponent(greetText(name))}`:''; }
function mailHref(email,name){
  const sign=`\n\nRegards,\n${cfg().name||'Scallops'}\n${senderEmail()}`;
  return `mailto:${String(email||'').trim()}?subject=${encodeURIComponent('Your Lakshadweep enquiry — '+(cfg().name||'Scallops'))}&body=${encodeURIComponent(greetText(name)+sign)}`;
}
function contactCustomer(kind,{phone,email,name}){
  if(kind==='wa'){ const h=waHref(phone,name); if(!h) return toast('Enter a valid contact number first','err'); window.open(h,'_blank','noopener'); return; }
  if(!validEmail(email)) return toast("Enter the customer's email address first",'err');
  const a=document.createElement('a'); a.href=mailHref(email,name); a.rel='noopener'; document.body.appendChild(a); a.click(); a.remove();
}
function contactBtnsHTML(sm){ return `<button type="button" class="btn ${sm?'sm':''} wa" data-contact="wa">💬 WhatsApp</button><button type="button" class="btn ${sm?'sm':''} blue" data-contact="mail">✉️ Email</button>`; }
function waLink(l,text){ const d=digits(l?.Phone); return d?`https://wa.me/${d}${text?'?text='+encodeURIComponent(text):''}`:''; }
const pill=(k,txt)=>{ const s=ST[k]||ST.new; return `<span class="pill ${s.pill}">${esc(txt||s.label)}</span>`; };

/* ═════════ API ═════════ */
function authH(extra){ return {'Authorization':'Bearer '+sessionToken,...(extra||{})}; }
async function api(url,opts={}){
  const r=await fetch(url,{...opts,headers:authH(opts.body&&typeof opts.body==='string'?{'Content-Type':'application/json',...(opts.headers||{})}:opts.headers)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(d.error||d.msg||d.message||('HTTP '+r.status)),{status:r.status});
  return d;
}
const ncGet=url=>api(url);
const ncPatch=(url,body)=>api(url,{method:'PATCH',body:JSON.stringify(body)});
const ncPost=(url,body)=>api(url,{method:'POST',body:JSON.stringify(body)});
async function loadLeadCols(){ try{ const m=await ncGet(`${NC}/api/v2/meta/tables/${LEADS_TABLE}`); leadCols=new Set((m.columns||[]).map(c=>c.title)); }catch(e){} }
async function ensureLeadCol(name,uidt='SingleLineText'){
  if(leadCols.has(name)) return;
  try{ await ncPost(`${NC}/api/v2/meta/tables/${LEADS_TABLE}/columns`,{column_name:name,title:name,uidt}); }catch(e){}
  leadCols.add(name);
}
let _colsReady=null;
function ensureCols(){
  if(!_colsReady) _colsReady=(async()=>{
    if(!leadCols.size) await loadLeadCols();     // unknown columns → read them once instead of trying to create all 11
    await Promise.all([['ScEnquiries','LongText'],['ScAudit','LongText'],['ScCustomer','LongText'],['TravelStatus'],['TravelFollowUpAt'],['TravelStatusAt'],['TravelStatusBy'],['TravelLostReason'],['NextTravelDate'],['InboxId'],['CreatedVia']]
      .map(([n,t])=>ensureLeadCol(n,t||'SingleLineText')));
  })().catch(()=>{});
  return _colsReady;
}
const LEAD_FIELDS=['Id','Name','Phone','Owner','SharedWith','InboxId','Date','CreatedAt','UpdatedAt','LastMsgAt','LastCustomerMsgAt','Stage','Destination',
  'PaxCount','DealValue','TravelStatus','TravelFollowUpAt','NextTravelDate','CreatedVia','Email','ScEnquiries','ScCustomer'];
function leadQs(extra){
  const fields=leadCols.size?LEAD_FIELDS.filter(f=>leadCols.has(f)):null;
  const qs=new URLSearchParams({where:`(ClientId,eq,${clientId})`, ...extra});
  if(fields) qs.set('fields',fields.join(','));
  return qs;
}
async function loadLeads(onFirst){
  const first=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${leadQs({limit:'300',sort:'-Id'})}`);
  const out=[...(first.list||[])];
  if(onFirst) onFirst(out.slice());
  if(out.length<300||first.pageInfo?.isLastPage) return out;
  for(let pg=0; pg<12; pg++){
    const d=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${leadQs({limit:'1000',offset:String(300+pg*1000),sort:'-Id'})}`);
    const l=d.list||[]; out.push(...l);
    if(l.length<1000||d.pageInfo?.isLastPage) break;
  }
  return out;
}
async function loadChanged(){
  if(!leadCols.has('UpdatedAt')) return null;
  const d=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${leadQs({limit:'150',sort:'-UpdatedAt'})}`);
  return d.list||[];
}
async function loadNumbers(){ try{ const d=await api(WORKER+'/travel-crm/numbers'); numbers=Array.isArray(d.numbers)?d.numbers:[]; }catch(e){ numbers=[]; } }
async function loadAssignments(){ try{ const d=await api(WORKER+'/channels/inbox-assignments'); assignments={}; (d.assignments||[]).forEach(a=>{ if(a.assigned_email) assignments[String(a.inbox_id)]=String(a.assigned_email).toLowerCase(); }); }catch(e){ assignments={}; } }

/* ═════════ Device copy (IndexedDB): the page opens from it at once, then refreshes ═════════ */
const IDB_NAME='lv-scallops', IDB_STORE='kv';
function idb(){ return new Promise((res,rej)=>{ try{ const r=indexedDB.open(IDB_NAME,1); r.onupgradeneeded=()=>r.result.createObjectStore(IDB_STORE); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }catch(e){ rej(e); } }); }
async function idbGet(k){ try{ const db=await idb(); return await new Promise(res=>{ const q=db.transaction(IDB_STORE).objectStore(IDB_STORE).get(k); q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null); }); }catch(e){ return null; } }
async function idbSet(k,v){ try{ const db=await idb(); await new Promise(res=>{ const t=db.transaction(IDB_STORE,'readwrite'); t.objectStore(IDB_STORE).put(v,k); t.oncomplete=t.onerror=()=>res(); }); }catch(e){} }
const snapKey=(cid,email)=>`snap_${cid}_${String(email||'').toLowerCase()}`;
let _saveT=null;
function saveSnapSoon(){
  clearTimeout(_saveT);
  _saveT=setTimeout(()=>{ if(!clientId) return;
    const slim=leads.map(l=>{ const o={}; for(const k of [...LEAD_FIELDS,'ScAudit']) if(l[k]!=null&&l[k]!=='') o[k]=l[k]; return o; });
    idbSet(snapKey(clientId,myEmail),{at:Date.now(), client:clientRecord, leads:slim, numbers, assignments, cols:[...leadCols]});
  },800);
}

/* ═════════ Team & roles ═════════ */
function isOwner(e=myEmail){ return !!e && e===String(clientRecord?.authentik_email||'').trim().toLowerCase(); }
function perms(){ return parseJSON(clientRecord?.team_permissions,{})||{}; }
function myRole(){ return isOwner()?null:(perms()[myEmail]?.role||null); }
function seesAll(){ return isOwner()||FULL_ROLES.includes(myRole()); }
function canWrite(){ if(isOwner()) return true; return perms()[myEmail]?.leads!=='read'; }
function team(){
  const own=String(clientRecord?.authentik_email||'').trim().toLowerCase();
  const names=parseJSON(clientRecord?.team_names,{})||{};
  const nameFor=e=>{ const k=Object.keys(names).find(x=>x.trim().toLowerCase()===e); return k?names[k]:''; };
  const emails=[...new Set([own,...String(clientRecord?.team_emails||'').split(',').map(s=>s.trim().toLowerCase())].filter(Boolean))];
  return emails.map(e=>({email:e, name:e===own?(String(clientRecord?.client_name||'').trim()||'Admin')+' (Admin)':(nameFor(e)||e.split('@')[0])}));
}
function staffName(email){ const e=String(email||'').trim().toLowerCase(); if(!e) return 'Unassigned'; if(e==='auto') return 'Automatic'; return team().find(m=>m.email===e)?.name||e.split('@')[0]; }
// Scallops role of a team member: 'tc' telecaller (default) · 'qt' quotation team · 'both'.
function roleOf(e){ e=String(e||'').toLowerCase(); if(isOwner(e)) return 'both'; const r=cfg().roles?.[e]; return ['tc','qt','both'].includes(r)?r:'tc'; }
const isQT=e=>['qt','both'].includes(roleOf(e));
const isTC=e=>roleOf(e)!=='qt';
function quoteTeam(){ return team().filter(m=>!isOwner(m.email)&&isQT(m.email)); }
function canQuote(){ return seesAll()||isQT(myEmail); }
function canCapture(){ return canWrite()&&(seesAll()||isTC(myEmail)); }
function roleLabel(){ if(isOwner()) return 'Admin'; if(seesAll()) return 'Admin access'; const r=roleOf(myEmail); return r==='qt'?'Quotation Team':r==='both'?'Telecaller · Quotation Team':'Telecaller'; }
function myInboxes(){ return new Set(Object.entries(assignments).filter(([,e])=>e===myEmail).map(([i])=>String(i))); }
function owner(l){ return String(l.Owner||'').trim().toLowerCase(); }
function sharedWith(l){ return String(l.SharedWith||'').toLowerCase().split(/[,\s]+/).filter(Boolean); }
function visible(l){
  if(seesAll()) return true;
  const own=owner(l);
  if(!isTC(myEmail)) return own===myEmail||enqsOf(l).some(e=>e.kind==='quotation'&&(e.qAssignee===myEmail||!e.qAssignee));
  if(own===myEmail||sharedWith(l).includes(myEmail)) return true;
  if(!own){ const ib=String(l.InboxId||''); if(!ib||!assignments[ib]||myInboxes().has(ib)) return true; }
  if(isQT(myEmail)&&enqsOf(l).some(e=>e.kind==='quotation'&&(e.qAssignee===myEmail||!e.qAssignee))) return true;
  return false;
}

/* ═════════ Customer & enquiries ═════════ */
function custOf(l){ if(!l._cust){ const c=parseJSON(l.ScCustomer,{})||{}; l._cust={type:c.type==='B2B'?'B2B':c.type==='B2C'?'B2C':'',agency:c.agency||'',source:c.source||'',email:c.email||String(l.Email||''),city:c.city||'',note:c.note||'',callSt:CST[c.callSt]?c.callSt:'',callAt:c.callAt||'',callBy:c.callBy||''}; } return l._cust; }
function deriveEnquiry(l){
  const via=String(l.CreatedVia||'').toLowerCase();
  return {id:'d'+l.Id, seq:1, derived:true, kind:'', asks:[], shared:[], status:'new', createdAt:l.Date||l.CreatedAt||'', createdBy:via==='manual'||via==='import'?'':'whatsapp',
    source:via==='import'?(custOf(l).source||'Imported list'):via==='manual'?'':'WhatsApp', imported:via==='import', islands:String(l.Destination||'').trim()?[String(l.Destination).trim()]:[], remarks:[], statusLog:[]};
}
function enqsOf(l){
  if(l._enqs) return l._enqs;
  let arr=parseJSON(l.ScEnquiries,null);
  if(!Array.isArray(arr)||!arr.length) arr=[deriveEnquiry(l)];
  arr.forEach((e,i)=>{ e.seq=e.seq||i+1; e.asks=e.asks||[]; e.shared=e.shared||[]; e.islands=e.islands||[]; e.extras=e.extras||[]; e.remarks=e.remarks||[]; e.statusLog=e.statusLog||[]; if(!ST[e.status]) e.status='new'; });
  l._enqs=arr;
  return arr;
}
function auditOf(l){ if(!l._audit) l._audit=parseJSON(l.ScAudit,[])||[]; return l._audit; }
function active(l){ const a=enqsOf(l); return a[a.length-1]; }
function allRows(){ const out=[]; for(const l of leads){ if(!visible(l)) continue; for(const e of enqsOf(l)) out.push({l,e}); } return out; }
function findLead(id){ return leads.find(l=>Number(l.Id)===Number(id)); }
function findEnq(l,id){ return enqsOf(l).find(e=>e.id===id)||active(l); }
const paxNum=e=>(Number(e.adults)||0)+(Number(e.children)||0);
function paxText(e){ const a=Number(e.adults)||0,c=Number(e.children)||0; if(!a&&!c) return ''; return `${a} Adult${a!==1?'s':''}${c?`, ${c} Child${c>1?'ren':''}`:''}`; }
function typeLabel(e){ if(e.derived) return e.imported?'Imported — to call':'Not captured'; if(e.kind==='quotation') return 'Package Enquiry'+(e.pkgName?' · '+e.pkgName:''); const a=(e.asks||[]).map(k=>ASK[k]?.label).filter(Boolean); return 'Basic Enquiry'+(a.length?' · '+a.join(', '):''); }
function islandText(e){ return (e.islands||[]).filter(x=>x&&x!=='Not decided').join(', ')||((e.islands||[]).length?'Not decided':''); }
function travelText(e){
  if(e.kind!=='quotation'){ return e.derived?`<span class="muted">${e.imported?'Imported lead — call and capture':'WhatsApp lead — not captured yet'}</span>`:esc((e.shared?.length?'Shared: '+e.shared.map(k=>ASK[k]?.label||k).join(', '):'')||'—'); }
  const parts=[islandText(e)||'Island not decided', e.nights?`${e.nights} Night${e.nights>1?'s':''}`:'', paxNum(e)?`${paxNum(e)} Pax`:''].filter(Boolean);
  return esc(parts.join(' • '));
}
function daysText(e){ const n=Number(e.nights)||0; return n?`${n+1} Days / ${n} Night${n>1?'s':''}`:''; }
function checkout(e){ return e.travelDate&&e.nights?addDays(e.travelDate,Number(e.nights)):''; }
// Who must act on a follow-up date: the quotation team member for a quotation follow-up, otherwise the telecaller.
function responsible(l,e){ return e.followBy==='qt'?String(e.qAssignee||''):owner(l); }
function fuState(e){ if(isClosed(e.status)||!e.followUp) return ''; const t=todayStr(); return e.followUp<t?'over':e.followUp===t?'today':'later'; }
function myDue(){ return allRows().filter(({l,e})=>{ const s=fuState(e); if(s!=='over'&&s!=='today') return false; const r=responsible(l,e); return r===myEmail||(seesAll()&&!r); }); }

/* ═════════ Periods ═════════ */
const PERIODS=[['today','Today'],['week','This week'],['month','This month'],['all','All']];
function periodRange(key){
  const t=todayStr();
  if(key==='today') return [t,t];
  if(key==='yesterday'){ const y=addDays(t,-1); return [y,y]; }
  if(key==='week'){ const d=new Date(t+'T12:00:00'); const dow=(d.getDay()+6)%7; return [addDays(t,-dow),t]; }
  if(key==='month') return [t.slice(0,8)+'01',t];
  if(key==='last30') return [addDays(t,-29),t];
  if(key==='custom') return [$('rFrom').value||addDays(t,-29),$('rTo').value||t];
  return ['0000-01-01','9999-12-31'];
}
const inRange=(v,[a,b])=>{ const d=v?localDay(parseDate(v)||v):''; return !!d&&d>=a&&d<=b; };
function periodLabel(key){ if(key==='custom'){ const [a,b]=periodRange('custom'); return `${fmtShort(a)} – ${fmtShort(b)}`; } return ({today:'Today',yesterday:'Yesterday',week:'This week',month:'This month',last30:'Last 30 days',all:'All time'})[key]||''; }
function renderSeg(el){
  const which=el.dataset.periodFor;
  const opts=which==='reports'?[['today','Today'],['week','This week'],['month','This month'],['last30','Last 30 days'],['custom','Custom']]:PERIODS;
  el.innerHTML=opts.map(([k,lbl])=>`<button data-p="${k}" class="${period[which]===k?'on':''}">${lbl}</button>`).join('');
  el.onclick=ev=>{ const b=ev.target.closest('[data-p]'); if(!b) return; period[which]=b.dataset.p; enqShown=80; renderSeg(el); if(which==='reports') $('customRange').classList.toggle('hidden',period.reports!=='custom'); render(); };
}

/* ═════════ Boot ═════════ */
async function boot(){
  if(!sessionToken){ location.replace('dashboard.html'); return; }
  const cid=localStorage.getItem('lv_cid')||'';
  const snap=cid?await idbGet(snapKey(cid,myEmail)):null;
  const meP=fetch(`${WORKER}/session/me`,{headers:authH()}).catch(()=>{ throw new Error('offline'); }).then(async r=>{ const d=await r.json().catch(()=>({})); if(!r.ok||!d.client_id) throw new Error('session'); return d; });
  const colsP=loadLeadCols(), numsP=loadNumbers(), asgP=loadAssignments();
  let shown=false;
  if(snap&&snap.client){
    clientId=cid; clientRecord=snap.client; leads=snap.leads||[]; numbers=snap.numbers||[]; assignments=snap.assignments||{}; leadCols=new Set(snap.cols||[]);
    showApp(); shown=true;
  }
  let me;
  try{ me=await meP; }
  catch(e){
    if(shown&&(e.message!=='session'||!navigator.onLine)){ goOffline(); return; }
    location.replace('dashboard.html'); return;
  }
  if(shown&&String(me.client_id)!==String(cid)){ leads=[]; numbers=[]; assignments={}; }
  clientId=String(me.client_id); clientRecord=me.client||{};
  localStorage.setItem('lv_cid',clientId);
  if(me.session_token && !window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(me.email){ myEmail=String(me.email).trim().toLowerCase(); localStorage.setItem('lv_me_email',myEmail); }
  if(skinGuard()) return;
  if(!shown){ showApp(); shown=true; } else { applyBrand(); buildNav(); render(); }
  await colsP;
  try{
    const all=await loadLeads(first=>{ if(!leads.length){ leads=first; render(); } });
    leads=all; _lastSig=sigOf(leads); _lastFull=Date.now();
  }catch(e){ showBanner('Could not load enquiries: '+esc(e.message||'error')+'. <button class="btn sm" onclick="location.reload()">Retry</button>'); }
  await Promise.allSettled([numsP,asgP]);
  if(leads.length) $('loadBanner').classList.add('hidden');
  render(); saveSnapSoon();
  cacheModulePages();
  _pollTimer=setInterval(poll,45000);
  setInterval(checkDesktopReminders,5*60000); setTimeout(checkDesktopReminders,4000);
}
// The account's skin is no longer Scallops: everyone goes to the dashboard. ?skin=preview stays here.
function skinGuard(){
  if(new URLSearchParams(location.search).get('skin')==='preview') return false;
  if(String(clientRecord?.custom_dashboard||'').trim()==='scallops') return false;
  location.replace('dashboard.html'); return true;
}
let _wired=false, _lastFull=0;
function showApp(){
  applyBrand(); buildNav();
  $('splash').classList.add('hidden'); $('app').classList.remove('hidden');
  if(!_wired){ wire(); _wired=true; }
  const start=new URLSearchParams(location.search).get('page')||location.hash.slice(1);
  if(start&&pageOn(start)) go(start); else go(homePage());
}
// Quotation team members start on their section; everyone else on the dashboard.
function homePage(){ return !seesAll()&&roleOf(myEmail)==='qt'?'quotation':'dashboard'; }
function goOffline(){ showBanner('📴 Offline — showing the copy saved on this device. Changes can be saved once you are back online.'); window.addEventListener('online',()=>location.reload(),{once:true}); }
function showBanner(html){ const b=$('loadBanner'); b.innerHTML=html; b.classList.remove('hidden'); }
function cacheModulePages(){
  const pages=[...new Set(Object.keys(MODULES).filter(moduleOn).map(p=>'/'+frameSrc(p,{}).split('?')[0]))];
  const send=()=>{ const sw=navigator.serviceWorker?.controller; if(!sw) return;
    sw.postMessage({type:'lv-cache-pages',pages}); sw.postMessage({type:'lv-session',token:sessionToken,client:clientId}); sw.postMessage({type:'lv-refresh-now'}); };
  (window.requestIdleCallback||setTimeout)(()=>{ if(navigator.serviceWorker?.controller) send(); else navigator.serviceWorker?.addEventListener('controllerchange',send,{once:true}); },3000);
}

function applyBrand(){
  const c=clientRecord||{}, k=cfg();
  const name=String(k.name||'Scallops').trim();
  const tag=String(k.tag||'Destination • Lakshadweep').trim();
  const logo=String(c.brand_logo_url||c.logo_url||c.quote_logo_url||'').trim();
  const mark=/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="" onerror="this.outerHTML='<div class=mark>🏝️</div>'">`:'<div class="mark">🏝️</div>';
  $('brand').innerHTML=`${mark}<div><div class="nm">${esc(name)}</div><div class="sub">${esc(tag)}</div></div>`;
  document.title=`${name} · Enquiries & Quotations`;
  const me=team().find(m=>m.email===myEmail);
  const nm=(me&&!isOwner()?me.name:'')||String(c.client_name||'').trim()||myEmail.split('@')[0];
  $('meAv').textContent=initials(roleLabel()==='Quotation Team'?'Quotation Team':nm);
  $('meName').textContent=nm; $('meRole').textContent=roleLabel();
  $('meMenu').innerHTML=`<div class="who"><b>${esc(nm)}</b>${esc(myEmail)}<br>${esc(roleLabel())}</div>
    ${seesAll()?'<a href="dashboard.html?classic=1">🧭 Full dashboard</a>':''}
    <a href="chats.html">💬 WhatsApp inbox (full screen)</a>
    ${seesAll()?'<button data-go="settings">⚙️ Settings</button>':''}
    <button id="btnLogout">🚪 Sign out</button>`;
  $('btnLogout').onclick=()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; };
  $('sideFoot').innerHTML=`<span id="savedAt"></span>`;
}

/* ═════════ Modules (Travel Agency pages and the Inbox, inside this page) ═════════ */
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
const yes=v=>String(v||'').trim().toLowerCase()==='yes';
const MODULES={
  inbox:      {label:'WhatsApp Inbox',       icon:'💬', src:()=>`chats.html?${qsAuth()}&skin=travel`, frame:'chats', perm:'chats'},
  quotes:     {label:'Quotes & Itineraries', icon:'🗺️', ta:'itineraries'},
  packages:   {label:'Packages',             icon:'📦', ta:'packages'},
  pkgpro:     {label:'Travel Packages Pro',  icon:'🧳', ta:'pkgpro', on:c=>yes(c.pkg_pro_enabled)||(!String(c.pkg_pro_enabled||'').trim()&&c.industry==='travel')},
  trips:      {label:'Trips & Bookings',     icon:'🎫', ta:'bookings'},
  travellers: {label:'Travellers',           icon:'🧑‍🤝‍🧑', src:()=>`profiles.html?${qsAuth()}`, on:()=>true},
  services:   {label:'Services',             icon:'🗂️', ta:'services'},
  finance:    {label:'Reports & P&L',        icon:'💰', ta:'finance', admin:true},
  accounts:   {label:'Trip Accounts',        icon:'💼', src:()=>`travel-accounts.html?${qsAuth()}`},
  accounting: {label:'Accounting (books)',   icon:'📒', src:()=>`accounting.html?${qsAuth()}`, on:c=>yes(c.accounting_enabled)||['business_intelligence','marketing_pro'].includes(String(c.plan_tier||'').trim()), perm:'accounting', admin:true},
  campaigns:  {label:'Campaigns',            icon:'📣', src:()=>`broadcast.html?embed=1&fcframe=1&view=campaigns`, perm:'broadcast'},
  proposals:  {label:'Proposals',            icon:'📄', src:()=>`proposals.html?${qsAuth()}`},
  calendar:   {label:'Meetings Calendar',    icon:'📅', src:()=>`meetings-calendar.html?${qsAuth()}`},
};
const TITLES={dashboard:'Dashboard',newenq:'New Enquiry',enquiries:'Enquiries',quotation:'Quotation Team',queue:'Quotation Queue',followups:'Follow-ups',catalogue:'Package Catalogue',reports:'Reports',settings:'Settings'};
const ICONS={dashboard:'🏠',newenq:'📞',enquiries:'📋',quotation:'📝',queue:'🗂️',followups:'⏰',catalogue:'📚',reports:'📊',settings:'⚙️'};
const NAV=[
  ['', ['dashboard','newenq','enquiries','quotation','queue','followups','catalogue']],
  ['Sales', ['inbox','quotes','pkgpro','proposals','campaigns']],
  ['Operations', ['trips','travellers','services','calendar']],
  ['Finance', ['finance','accounts','accounting']],
  ['', ['reports','settings']],
];
function isTravelAccount(){ const c=clientRecord||{}; return String(c.industry||'').toLowerCase()==='travel'||c.ta_enabled==='Yes'; }
function moduleOn(p){
  const m=MODULES[p]; if(!m) return false; const c=clientRecord||{};
  if(m.admin&&!seesAll()) return false;
  if(m.on&&!m.on(c)) return false;
  if(m.ta||p==='accounts'){ if(!isTravelAccount()) return false; }
  const mods=isOwner()?null:perms()[myEmail]?.modules;
  if(Array.isArray(mods)){ const key=m.perm||(m.ta||['accounts','travellers'].includes(p)?'agency':null); if(key&&!mods.includes(key)) return false; }
  return true;
}
function pageOn(p){
  if(MODULES[p]) return moduleOn(p);
  if(p==='settings') return seesAll();
  if(p==='newenq') return canCapture();
  if(p==='quotation'||p==='queue') return canQuote();
  return !!TITLES[p];
}
const _navShut=new Set(JSON.parse(localStorage.getItem('sc_nav_shut')||'["Finance"]'));
function buildNav(){
  const item=p=>{ const m=MODULES[p]; const lbl=m?m.label:TITLES[p]; const ic=m?m.icon:ICONS[p];
    const cnt={enquiries:'cntEnq',quotation:'cntQuote',queue:'cntQueue',followups:'cntFu'}[p];
    return `<button data-page="${p}" title="${esc(lbl)}" class="${p===page?'active':''}"><span class="ic">${ic}</span>${esc(lbl)}${cnt?`<span class="cnt" id="${cnt}"></span>`:''}</button>`; };
  $('sideNav').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    return g?`<div class="grp ${_navShut.has(g)?'shut':''}" data-grp="${esc(g)}">${esc(g)}</div><div class="grp-b">${on.map(item).join('')}</div>`:`<div class="grp-b">${on.map(item).join('')}</div>`; }).join('');
  $('sideNav').querySelectorAll('[data-grp]').forEach(h=>h.onclick=()=>{ const g=h.dataset.grp; h.classList.toggle('shut'); h.classList.contains('shut')?_navShut.add(g):_navShut.delete(g); localStorage.setItem('sc_nav_shut',JSON.stringify([..._navShut])); });
  // Phones: the bottom bar shows what this person works in.
  $('bnQuote').classList.toggle('hidden',!canQuote());
  document.querySelector('#bottomNav [data-page="newenq"]').classList.toggle('hidden',!canCapture());
}
function buildMore(){
  $('moreBody').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    return `${g?`<h5>${esc(g)}</h5>`:'<h5>&nbsp;</h5>'}<div class="mgrid">${on.map(p=>{ const m=MODULES[p]; return `<button data-page="${p}"><span class="ic">${m?m.icon:ICONS[p]}</span>${esc(m?m.label:TITLES[p])}</button>`; }).join('')}</div>`; }).join('');
}
const _frames={}, _frameReady={}, _framePending={};
function frameKey(p){ const m=MODULES[p]; return m.ta?'ta':(m.frame||p); }
function frameSrc(p,opts){
  const m=MODULES[p];
  if(m.ta){ let u=`travel-agency.html?${qsAuth()}&shell=travel&tab=${encodeURIComponent(m.ta)}`; if(opts.action==='new') u+='&action=new'; if(opts.open) u+='&open='+encodeURIComponent(JSON.stringify(opts.open)); return u; }
  return m.src();
}
function showModule(p,opts={}){
  const key=frameKey(p), m=MODULES[p];
  let f=_frames[key];
  if(!f){
    f=document.createElement('iframe'); f.dataset.key=key; f.title=m.label;
    f.setAttribute('allow','clipboard-write; microphone; camera; geolocation');
    $('frames').appendChild(f); _frames[key]=f;
    f.src=frameSrc(p,opts);
    f.onload=()=>{ if(key!=='chats'){ _frameReady[key]=true; flushFrame(key); } };
    opts={...opts,_fresh:true};
  }
  Object.values(_frames).forEach(x=>{ if(x!==f&&x.classList.contains('on')&&x.dataset.stale) reloadFrame(x); x.classList.toggle('on',x===f); });
  if(m.ta&&!opts._fresh) postFrame('ta',{type:'ta:goto',page:m.ta,...(opts.action?{action:opts.action}:{}),...(opts.open?{open:opts.open}:{})});
  if(key==='chats'&&opts.leadId) postFrame('chats',{source:'lv-dashboard',leadId:opts.leadId});
}
function postFrame(key,msg){
  const f=_frames[key]; if(!f) return;
  if(!_frameReady[key]){ _framePending[key]={...(_framePending[key]||{}),...msg}; return; }
  try{ f.contentWindow.postMessage(msg,location.protocol==='file:'?'*':location.origin); }catch(e){}
}
function flushFrame(key){ const m=_framePending[key]; if(m){ delete _framePending[key]; postFrame(key,m); } }
function frameUpdated(path){ Object.values(_frames).forEach(f=>{ if(new URL(f.src,location.href).pathname.endsWith(path)&&f.dataset.key!=='chats'){ if(f.classList.contains('on')) f.dataset.stale='1'; else reloadFrame(f); } }); }
function reloadFrame(f){ delete f.dataset.stale; _frameReady[f.dataset.key]=false; f.src=f.src; }
function frameOf(win){ return Object.entries(_frames).find(([,f])=>f.contentWindow===win)?.[0]||''; }
const TV_TO_MODULE={tvquotes:'quotes',tvaccounts:'accounts',tvtrips:'trips',tvpackages:'catalogue',tvfinance:'finance'};
function onFrameMessage(e){
  if(location.protocol!=='file:'&&e.origin!==location.origin) return;
  const key=frameOf(e.source); if(!key) return;
  const d=e.data||{};
  if(d.source==='lv-chats'){
    if(d.type==='ready'){ _frameReady.chats=true; flushFrame('chats'); }
    else if(d.type==='openLead') openLeadAnywhere(d.leadId);
    else if(d.type==='thread'){ inboxLead=Number(d.leadId)||null; renderInboxBar(); }
    else if(d.type==='home') go('dashboard');
    return;
  }
  if(d.type==='ta:openLead'||d.type==='pc:openLead') openLeadAnywhere(d.leadId);
  else if(d.type==='pc:openChat') openInbox(d.leadId);
  else if(d.type==='ta:navigate'&&TV_TO_MODULE[d.page]) go(TV_TO_MODULE[d.page]);
  else if(d.type==='ta:openLeadCategory') go('enquiries');
}
/* The WhatsApp Inbox conversation open in the Inbox module → a bar over it with the Scallops actions
   for that customer: send documents / quotation, send a message, open the enquiry. */
let inboxLead=null;
async function renderInboxBar(){
  let bar=$('inboxBar');
  if(!bar){ bar=document.createElement('div'); bar.id='inboxBar'; bar.className='inboxbar hidden'; $('frames').appendChild(bar); }
  const id=inboxLead;
  const hide=()=>{ bar.classList.add('hidden'); $('frames').classList.remove('ibar'); };
  if(!id||page!=='inbox') return hide();
  if(!findLead(id)){ try{ const row=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${id}`); if(row?.Id&&String(row.ClientId||clientId)===String(clientId)&&!findLead(row.Id)) leads.unshift(row); }catch(e){} }
  const l=findLead(id);
  if(id!==inboxLead||page!=='inbox') return;
  if(!l||!visible(l)) return hide();
  const e=active(l), send=canSendDocs(l);
  bar.innerHTML=`<span class="ib-n" title="${esc(typeLabel(e))}">${esc(nameOf(l))} · <span class="muted">${esc(enqCode(l,e))}</span></span>
    ${send?'<button class="btn sm blue" data-ib="docs">📤 Send documents</button><button class="btn sm blue" data-ib="msg">✉️ Send message</button>':''}
    <button class="btn sm" data-ib="open">📋 Enquiry</button>`;
  bar.classList.remove('hidden'); $('frames').classList.add('ibar');
  bar.querySelectorAll('[data-ib]').forEach(b=>b.onclick=()=>{ const L=findLead(id); if(!L) return; const E=active(L);
    if(b.dataset.ib==='docs') openSendDocs(L,E,E.calc?.total?{calc:E.calc}:{});
    else if(b.dataset.ib==='msg') openSendMessage(L,E);
    else openEnquiry(L.Id,E.id); });
}
async function openLeadAnywhere(id){
  id=Number(id); if(!id) return;
  if(!findLead(id)){ try{ const row=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${id}`); if(row?.Id&&String(row.ClientId||clientId)===String(clientId)) leads.unshift(row); }catch(e){} }
  const l=findLead(id);
  if(!l||!visible(l)){ toast('This customer is not in your list','err'); return; }
  openEnquiry(l.Id,active(l).id);
}
function openInbox(leadId){ if(!moduleOn('inbox')){ const l=findLead(leadId); if(l&&waLink(l)) window.open(waLink(l),'_blank'); return; } closeDrawer(); go('inbox',{leadId}); }

/* ═════════ Navigation & wiring ═════════ */
function go(p,opts={}){
  if(p==='packages') p='catalogue';     // Scallops keeps its packages as PDFs (📚 Package Catalogue)
  if(!pageOn(p)) p=homePage();
  page=p;
  const mod=MODULES[p];
  $('content').classList.toggle('framed',!!mod);
  document.querySelectorAll('.page').forEach(s=>s.classList.toggle('active',s.id===(mod?'page-frame':'page-'+p)));
  document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));
  $('content').scrollTop=0;
  $('moreSheet').classList.add('hidden'); $('meMenu').classList.add('hidden');
  if(mod) showModule(p,opts);
  renderInboxBar();
  if(p==='newenq'&&(!W||opts.fresh||W.saved)) startWizard(opts.wiz||{});
  if(p==='settings'){ _setDirty=false; S_RES=null; }
  if(p!=='quotation'&&sel?.where==='inline') sel=null;
  try{ history.replaceState(null,'',location.pathname+location.search.replace(/([?&])page=[^&]*&?/,'$1').replace(/[?&]$/,'')+(p==='dashboard'?'':'#'+p)); }catch(e){}
  render();
}
function wire(){
  document.addEventListener('click',ev=>{
    const pg=ev.target.closest('[data-page]'); if(pg&&!pg.closest('#frames')){ go(pg.dataset.page); return; }
    const g=ev.target.closest('[data-go]'); if(g){ go(g.dataset.go,g.dataset.go==='newenq'?{fresh:true}:{}); return; }
    const ct=ev.target.closest('[data-contact]'); if(ct){ ev.preventDefault();
      const l=ct.dataset.lead?findLead(ct.dataset.lead):null;
      contactCustomer(ct.dataset.contact,l?{phone:l.Phone,email:custOf(l).email,name:nameOf(l)}:{phone:W?.cust.phone,email:W?.cust.email,name:W?.cust.name}); return; }
    const o=ev.target.closest('[data-open]'); if(o&&!ev.target.closest('.ck')){ ev.preventDefault(); openEnquiry(Number(o.dataset.open),o.dataset.enq,{where:o.dataset.where}); return; }
    if(!ev.target.closest('#remPanel')&&!ev.target.closest('#btnBell')) $('remPanel').classList.add('hidden');
    if(!ev.target.closest('#meMenu')&&!ev.target.closest('#btnMe')) $('meMenu').classList.add('hidden');
  });
  // Quick-pick chips (single or multi) and − / + number steppers, used by every form on the page.
  document.addEventListener('click',ev=>{
    const c=ev.target.closest('.chips[data-pick] .chip'); if(c){ const box=c.parentElement;
      if(box.dataset.mode==='single'){ const was=c.classList.contains('on'); box.querySelectorAll('.chip').forEach(x=>x.classList.remove('on')); if(!was||box.dataset.req) c.classList.add('on'); }
      else c.classList.toggle('on');
      box.dispatchEvent(new Event('pick',{bubbles:true})); return; }
    const s=ev.target.closest('[data-inc]'); if(s){ const inp=s.parentElement.querySelector('input'); const v=Math.max(Number(inp.min||0),Math.min(Number(inp.max||99),(Number(inp.value)||0)+Number(s.dataset.inc))); inp.value=v; inp.dispatchEvent(new Event('input',{bubbles:true})); }
  });
  $('btnMore').onclick=()=>{ buildMore(); $('moreSheet').classList.remove('hidden'); };
  $('moreClose').onclick=()=>$('moreSheet').classList.add('hidden');
  $('moreSheet').onclick=ev=>{ if(ev.target.id==='moreSheet') $('moreSheet').classList.add('hidden'); };
  $('btnMe').onclick=()=>$('meMenu').classList.toggle('hidden');
  $('btnBell').onclick=toggleRemPanel;
  $('btnNotify').onclick=askNotify;
  $('btnFast').onclick=enableFast;
  $('btnSkin').onclick=openSkinPicker;
  $('btnSaveSettings').onclick=saveSettings;
  $('btnAssignNow').onclick=assignUnassignedNow;
  ['input','change'].forEach(t=>$('page-settings').addEventListener(t,ev=>{ if(ev.target.closest('input,select,textarea')) _setDirty=true; }));
  $('btnCatUp').onclick=openCatUpload; $('catCancel').onclick=()=>$('catUp').classList.add('hidden'); $('catGo').onclick=uploadCatDoc;
  $('catKind').onchange=syncCatForm; $('catFile').onchange=syncCatForm;
  $('catQ').oninput=()=>{ catF.q=$('catQ').value.trim().toLowerCase(); renderCatalogue(); };
  document.querySelectorAll('[data-addres]').forEach(b=>b.onclick=()=>addResource(b.dataset.addres));
  $('btnPrint').onclick=()=>window.print();
  $('btnExportEnq').onclick=exportEnquiries;
  $('btnImport').onclick=openImport;
  $('ckAll').onchange=()=>{ const ids=[...document.querySelectorAll('#enqBody [data-ck]')].map(c=>Number(c.dataset.ck)); ids.forEach(id=>$('ckAll').checked?picked.add(id):picked.delete(id)); render(); };
  $('bulkClear').onclick=()=>{ picked.clear(); render(); };
  $('bulkGo').onclick=bulkAssign;
  $('enqBody').addEventListener('change',ev=>{ const c=ev.target.closest('[data-ck]'); if(!c) return; const id=Number(c.dataset.ck); c.checked?picked.add(id):picked.delete(id); render(); });
  $('btnMoreEnq').onclick=()=>{ enqShown+=100; render(); };
  document.querySelectorAll('[data-period-for]').forEach(renderSeg);
  $('qEnq').oninput=()=>{ filt.q=$('qEnq').value.trim().toLowerCase(); enqShown=80; render(); };
  $('fStaffBtn').onclick=ev=>{ ev.stopPropagation(); const p=$('fStaffPop'); p.classList.toggle('hidden'); if(!p.classList.contains('hidden')) renderStaffPop(); };
  document.addEventListener('click',ev=>{ if(!ev.target.closest('#fStaff')) $('fStaffPop')?.classList.add('hidden'); });
  [['fStatus','status'],['fCust','cust'],['fQt','qt'],['fSource','source']].forEach(([id,k])=>$(id).onchange=()=>{ filt[k]=$(id).value; enqShown=80; render(); });
  [['qFrom','from'],['qTo','to'],['qStatus','status'],['qWho','who']].forEach(([id,k])=>$(id).onchange=()=>{ qf[k]=$(id).value; render(); });
  $('qSearch').oninput=()=>{ qf.q=$('qSearch').value.trim().toLowerCase(); render(); };
  $('queueSent').onchange=render; $('fuWho').onchange=render;
  $('rFrom').onchange=$('rTo').onchange=render;
  $('drawerBg').onclick=closeDrawer;
  window.addEventListener('message',onFrameMessage);
  document.addEventListener('keydown',ev=>{ if(ev.key==='Escape'){ if($('modalRoot').innerHTML) closeModal(); else if(sel?.where==='drawer') closeDrawer(); } });
  if('serviceWorker' in navigator){ navigator.serviceWorker.register('sw.js').catch(()=>{});
    navigator.serviceWorker.addEventListener('message',e=>{ if(e.data?.type!=='lv-update') return;
      if(!e.data.page||e.data.page==='/scallops.html') _updReady=true; else frameUpdated(e.data.page); }); }
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden){ poll(); return; }
    if(_updReady&&!MODULES[page]&&!wizardDirty()){ _updReady=false; location.reload(); }
  });
  window.addEventListener('beforeunload',ev=>{ if(wizardDirty()){ ev.preventDefault(); ev.returnValue=''; } });
  // Quotation Team date range: the last 30 days by default.
  qf.from=addDays(todayStr(),-29); qf.to=todayStr(); $('qFrom').value=qf.from; $('qTo').value=qf.to;
  qf.who=seesAll()?'':'mine'; 
}
let _updReady=false;

/* ═════════ Render ═════════ */
function render(){
  const rows=allRows();
  const set=(id,n)=>{ const el=$(id); if(el) el.textContent=n||''; };
  set('cntEnq',rows.filter(r=>r.e.derived&&inRange(r.e.createdAt,periodRange('week'))).length);
  set('cntQuote',rows.filter(r=>r.e.kind==='quotation'&&OPEN_Q.includes(r.e.status)&&(seesAll()||!r.e.qAssignee||r.e.qAssignee===myEmail)).length);
  set('cntQueue',rows.filter(r=>r.e.kind==='quotation'&&r.e.status==='pending'&&!r.e.qAssignee).length);
  const due=myDue().length; set('cntFu',due);
  $('bellDot').textContent=due; $('bellDot').classList.toggle('hidden',!due);
  if(page==='dashboard') renderDashboard(rows);
  else if(page==='newenq') renderWizard();
  else if(page==='enquiries') renderEnquiries(rows);
  else if(page==='quotation') renderQuotation(rows);
  else if(page==='queue') renderQueue(rows);
  else if(page==='followups') renderFollowups(rows);
  else if(page==='catalogue') renderCatalogue();
  else if(page==='reports') renderReports(rows);
  else if(page==='settings') renderSettings();
  if(sel) renderDetail();
}

/* ═════════ 📞 New Enquiry — the telecaller's step-by-step capture ═════════
   1 Customer (name, number, B2B/B2C, agency, source) → 2 What do they want? →
   3a Share & status (rates / brochure / itinerary / package details: saved here) or
   3b Travel requirements (only for a quotation) → 4 Review & submit to the Quotation Team. */
function blankReq(){ return {adults:2,children:0,childAges:'',islands:[],resort:'',travelDate:'',flexible:false,nights:3,rooms:1,meal:'',extras:[],budget:'',reqNote:'',qNote:''}; }
function startWizard(o={}){
  W={step:1, leadId:null, convert:null, cust:{type:'',name:'',phone:'',agency:'',source:'',email:'',city:'',callSt:''}, asks:[], quote:false, cat:'', pkg:null,
     share:{done:[],via:'whatsapp',outcome:'shared',followUp:addDays(todayStr(),1),followTime:'',followNote:'',lostReason:'',note:'',res:[]},
     req:blankReq(), assignee:quoteTeam().length?'pick':'auto', tc:seesAll()?'auto':myEmail, saved:null, dirty:false, errs:{}};
  if(!PKGS) loadPackages().then(()=>{ if(page==='newenq'&&W&&!W.saved) renderWizard(); }).catch(()=>{});
  const l=o.leadId?findLead(o.leadId):null;
  if(l){
    const c=custOf(l);
    W.leadId=l.Id; W.cust={type:c.type,name:String(l.Name||'').trim(),phone:String(l.Phone||''),agency:c.agency,source:c.source,email:c.email,city:c.city,callSt:''};
    const e=o.enqId?findEnq(l,o.enqId):null;
    if(e&&e.derived){ W.convert=e.id; if(!W.cust.source) W.cust.source=e.source||'WhatsApp'; }
    else if(e&&e.kind==='info'){            // "Customer now wants a quotation"
      W.convert=e.id; W.asks=[...(e.asks||[])]; W.quote=true; W.cat='package'; W.pkg={id:''}; W.step=3;
      W.req={...blankReq(),...pick(e,['adults','children','childAges','islands','resort','travelDate','flexible','nights','rooms','meal','extras','budget','reqNote'])};
    }
  }
}
function pick(o,keys){ const r={}; keys.forEach(k=>{ if(o[k]!==undefined&&o[k]!==''&&o[k]!==null) r[k]=o[k]; }); return r; }
function wizardDirty(){ return !!(W&&W.dirty&&!W.saved); }
function setW(path,v){ const ks=path.split('.'); let o=W; while(ks.length>1) o=o[ks.shift()]; o[ks[0]]=v; }
const wsteps=()=>['Customer','Enquiry type',W.quote?'Travel requirements':'Resources & status',...(W.quote?['Review & submit']:[])];
function setCat(k){ W.cat=k; W.quote=k==='package'; if(k==='package'){ W.asks=W.asks.filter(x=>x==='packages'); } W.errs={}; W.dirty=true; }
function chipsHTML(path,opts,val,{mode='multi',req=false}={}){
  const on=Array.isArray(val)?val:[val];
  return `<div class="chips" data-pick data-w="${path}" data-mode="${mode}" ${req?'data-req="1"':''}>${opts.map(o=>{ const [v,lbl]=Array.isArray(o)?o:[o,o]; return `<button type="button" class="chip ${on.includes(v)?'on':''}" data-v="${esc(v)}">${esc(lbl)}</button>`; }).join('')}</div>`;
}
const numHTML=(path,val,min=0,max=99,rr)=>`<span class="stepper-num"><button type="button" data-inc="-1">−</button><input type="number" min="${min}" max="${max}" value="${Number(val)||0}" data-w="${path}" ${rr?'data-rr="1"':''}><button type="button" data-inc="1">+</button></span>`;
const errC=k=>W.errs[k]?' err':'';
function renderWizard(){
  if(!W) startWizard();
  const box=$('wiz');
  if(W.saved){ box.innerHTML=wizDoneHTML(); return; }
  const steps=wsteps();
  const track=`<div class="wtrack">${steps.map((s,i)=>`${i?'<span class="sep"></span>':''}<span class="ws ${i+1<W.step?'done':i+1===W.step?'cur':''}"><i>${i+1<W.step?'✓':i+1}</i>${esc(s)}</span>`).join('')}</div>`;
  let html=`<div class="phead"><div class="tile">📞</div><div><h1>${W.convert&&W.quote?'Request a quotation':'New Enquiry'}</h1><div class="sub">Fill in one step at a time — the next fields open when they are needed</div></div><div class="grow"></div>${track}</div>`;
  if(W.step>1) html+=custBarHTML();
  for(let i=1;i<=steps.length;i++){
    if(i<W.step) html+=`<div class="wstep done"><div class="wh" data-wedit="${i}"><span class="n">✓</span><div><h3>${esc(steps[i-1])}</h3></div><button class="btn sm ed" data-wedit="${i}">✏️ Change</button></div>${i===1?'':`<div class="wsum">${stepSummary(i)}</div>`}</div>`;
    else if(i===W.step) html+=stepHTML(i);
  }
  box.innerHTML=html;
  bindWizard(box);
}
function custBarHTML(){
  const c=W.cust, ex=W.leadId?findLead(W.leadId):null;
  return `<div class="custbar"><span class="av">${esc(initials(c.name||c.phone))}</span><div><div class="nm">${esc(c.name||'—')}</div><div class="kv">📞 <b>${esc(c.phone)}</b>${c.email?` · ✉️ ${esc(c.email)}`:''}</div></div>
    <div class="kv">Customer type <b>${c.type?`<span class="pill ${c.type==='B2B'?'blue':'violet'}">${c.type}</span>`:'—'}</b></div>
    ${c.type==='B2B'?`<div class="kv">Agency <b>${esc(c.agency||'—')}</b></div>`:''}
    <div class="kv">Lead source <b>${esc(c.source||'—')}</b></div>
    ${ex?`<div class="kv">Customer ID <b>#${esc(enqCode(ex))}</b> · ${enqsOf(ex).filter(e=>!e.derived).length} earlier enquir${enqsOf(ex).filter(e=>!e.derived).length===1?'y':'ies'}</div>`:''}
    <div class="contact">${contactBtnsHTML(true)}</div></div>`;
}
function stepSummary(i){
  const r=W.req, s=W.share;
  if(i===2) return W.quote?`<b>🏝️ Package Enquiry</b> <span>${esc(W.pkg?.name||'Package not decided')}</span>`:`<b>ℹ️ Basic Enquiry</b> `+W.asks.map(k=>`<b>${ASK[k].icon} ${esc(ASK[k].label)}</b>`).join(' ');
  if(i===3&&W.quote) return `<span>Pax</span><b>${esc(paxText(r))}</b><span>Island</span><b>${esc(islandText(r)||'—')}</b><span>Stay</span><b>${esc(r.resort||'—')}</b><span>Travel</span><b>${r.travelDate?fmtDate(r.travelDate):'Flexible'} · ${esc(daysText(r))}</b><span>Rooms</span><b>${r.rooms}</b><span>Meals</span><b>${esc(r.meal||'—')}</b>`;
  if(i===3) return `<span>Shared</span><b>${esc(s.done.map(k=>ASK[k]?.label).join(', ')||'—')}</b>${s.res.length?`<span>Sending</span><b>${s.res.length} file${s.res.length>1?'s':''}</b>`:''}<span>Status</span><b>${esc(ST[s.outcome]?.label||'')}</b>`;
  return '';
}
function stepHTML(i){
  const head=(t,sub)=>`<div class="wh"><span class="n">${i}</span><div><h3>${t}</h3><div class="sub">${sub}</div></div></div>`;
  const c=W.cust, r=W.req, s=W.share;
  if(i===1){
    const ex=findByPhone(c.phone);
    return `<div class="wstep">${head('Customer details','Who is calling? These are the first things to note on every call.')}<div class="wb">
      <div class="field${errC('type')}"><label>Customer type <span class="req">*</span></label>${chipsHTML('cust.type',[['B2B','🏢 B2B — Travel agent'],['B2C','🙋 B2C — Direct customer']],c.type,{mode:'single',req:true})}</div>
      <div class="g2">
        <div class="field${errC('phone')}"><label>Contact number <span class="req">*</span></label><input data-w="cust.phone" inputmode="tel" placeholder="+91 98765 43210" value="${esc(c.phone)}" autocomplete="off"></div>
        <div class="field${errC('name')}"><label>Customer name <span class="req">*</span></label><input data-w="cust.name" placeholder="Anita Sharma" value="${esc(c.name)}"></div>
      </div>
      <div id="dupBox">${dupHTML(ex)}</div>
      ${c.type==='B2B'?`<div class="g2"><div class="field${errC('agency')}"><label>Agency name <span class="req">*</span></label><input data-w="cust.agency" placeholder="Travel World" value="${esc(c.agency)}"></div><div class="field"><label>City</label><input data-w="cust.city" placeholder="Kochi" value="${esc(c.city)}"></div></div>`:''}
      <div class="field${errC('source')}"><label>Lead source <span class="req">*</span></label>${chipsHTML('cust.source',list('sources'),c.source,{mode:'single'})}</div>
      <div class="g2"><div class="field${errC('email')}"><label>Email address <span class="hint">(for sending documents and quotations)</span></label><input data-w="cust.email" type="email" placeholder="name@email.com" value="${esc(c.email)}" autocomplete="off"></div>${c.type==='B2B'?'':`<div class="field"><label>City <span class="hint">(optional)</span></label><input data-w="cust.city" value="${esc(c.city)}"></div>`}</div>
      <div class="field"><label>Contact the customer <span class="hint">(opens your WhatsApp / your email app)</span></label><div class="contact">${contactBtnsHTML()}
        <span class="hint">WhatsApp: from your WhatsApp to ${esc(waNum(c.phone)?'+'+waNum(c.phone):"the customer's number")}. Email: from <b>${esc(senderEmail())}</b> to ${esc(validEmail(c.email)?c.email.trim():"the customer's email")}.</span></div></div>
      <div class="field"><label>Call status <span class="hint">(optional — how did the call go?)</span></label>${chipsHTML('cust.callSt',CALL_ST.map(x=>[x.key,x.icon+' '+x.label]),c.callSt||'',{mode:'single'})}</div>
      ${tcPickHTML(ex)}
    </div><div class="wf"><button class="btn" data-wcancel>Clear</button><button class="btn blue lg" data-wnext>Continue →</button></div></div>`;
  }
  if(i===2){
    const cat=(k,icon,t,d)=>`<button type="button" class="opt cat ${W.cat===k?'on':''}" data-cat="${k}"><span class="oi">${icon}</span><b>${t}</b><span>${d}</span></button>`;
    let sub='';
    if(W.cat==='package') sub=`<div class="field${errC('pkg')}"><label>Which package is the customer interested in? <span class="req">*</span> <span class="hint">(📚 Package Catalogue)</span></label>${pkgPickHTML()}</div>`;
    if(W.cat==='basic') sub=`<div class="field"><label>What are they asking for? <span class="req">*</span></label><div class="opts">${ASKS.map(a=>`<button type="button" class="opt ${W.asks.includes(a.key)?'on':''}" data-ask="${a.key}"><span class="oi">${a.icon}</span><b>${esc(a.label)}</b><span>${esc(a.desc)}${a.key==='b2b_rates'&&c.type==='B2C'?' (usually for agents)':''}</span></button>`).join('')}</div></div>
      ${W.errs.asks?'<div class="notice">Pick at least one thing the customer asked for.</div>':''}`;
    return `<div class="wstep">${head('Enquiry type','Package Enquiry: interested in a package and needs a price. Basic Enquiry: rates, brochures, itineraries and general questions.')}<div class="wb">
      <div class="opts two">${cat('package','🏝️','Package Enquiry','Interested in a travel package — travel details next, then it goes to the Quotation Team')}${cat('basic','ℹ️','Basic Enquiry','B2B rates, brochures, itineraries or general travel questions — share and save')}</div>
      ${W.errs.cat?'<div class="notice">Choose Package Enquiry or Basic Enquiry.</div>':''}${sub}
    </div><div class="wf"><button class="btn" data-wback>← Back</button><button class="btn blue lg" data-wnext>Continue →</button></div></div>`;
  }
  if(i===3&&!W.quote){
    const shareable=W.asks;
    const links=cfg().links||{};
    const sending=s.res.length&&s.via!=='call';
    return `<div class="wstep">${head('Resources &amp; status','Pick the rate sheets, brochures and itineraries to send, choose the status and save — no quotation fields needed.')}<div class="wb">
      ${resPickHTML()}
      <div class="field"><label>Shared with the customer</label><div class="chips" data-pick data-w="share.done" data-mode="multi">${shareable.map(k=>`<button type="button" class="chip ${s.done.includes(k)?'on':''}" data-v="${k}">${s.done.includes(k)?'✅':'⬜'} ${esc(ASK[k].label)}</button>`).join('')}</div></div>
      <div class="g2"><div class="field"><label>${s.res.length?'Send the picked files by':'Shared on'}</label>${chipsHTML('share.via',[['whatsapp','💬 WhatsApp'],['email','✉️ Email'],['both','WhatsApp + Email'],['call',s.res.length?'Don\'t send — explained on call':'Explained on call']],s.via,{mode:'single',req:true})}</div>
        <div class="field"><label>&nbsp;</label>${sending?`<div class="small muted">📤 Sent straight to the customer when you save${['email','both'].includes(s.via)?(c.email?` · email to <b>${esc(c.email)}</b>`:''):''}.</div>`:digits(c.phone)?`<a class="btn" target="_blank" rel="noopener" href="${esc(waShareLink(c,s.done,links))}">💬 Open WhatsApp with the message</a>`:''}</div></div>
      ${sending&&['email','both'].includes(s.via)&&!validEmail(c.email)?`<div class="field${errC('email')}"><label>Customer's email address <span class="req">*</span></label><input data-w="cust.email" type="email" placeholder="name@email.com" value="${esc(c.email)}"></div>`:''}
      <div class="field${errC('outcome')}"><label>Status <span class="req">*</span></label>${chipsHTML('share.outcome',[['shared','✅ Shared — done'],['callback','📞 Call back / follow up'],['lost','✖ Not interested']],s.outcome,{mode:'single',req:true})}</div>
      ${s.outcome==='callback'?`<div class="g3"><div class="field${errC('followUp')}"><label>Call back on <span class="req">*</span></label><input type="date" data-w="share.followUp" value="${esc(s.followUp)}" min="${todayStr()}"></div><div class="field"><label>Time</label><input type="time" data-w="share.followTime" value="${esc(s.followTime)}"></div><div class="field"><label>Reason</label><input data-w="share.followNote" placeholder="Will discuss with family" value="${esc(s.followNote)}"></div></div>`:''}
      ${s.outcome==='lost'?`<div class="field"><label>Reason</label>${chipsHTML('share.lostReason',list('lost'),s.lostReason,{mode:'single'})}</div>`:''}
      <div class="field"><label>Notes</label><textarea data-w="share.note" placeholder="Anything the team should know">${esc(s.note)}</textarea></div>
      <div class="notice blue">📝 Customer now wants a price? <button class="btn sm outline" data-wquote>Switch to a quotation request</button></div>
    </div><div class="wf"><button class="btn" data-wback>← Back</button><button class="btn green lg" data-wsave>💾 Save enquiry</button></div></div>`;
  }
  if(i===3){
    const isl=list('islands');
    return `<div class="wstep">${head('Travel requirements','What the Quotation Team needs to prepare the quotation.')}<div class="wb">
      ${W.pkg?.id?`<div class="notice blue">🏝️ Package: <b>${esc(W.pkg.name)}</b>${W.pkg.nights?` · ${W.pkg.nights} nights`:''}${W.pkg.price?` · ${esc(W.pkg.currency||'INR')} ${Number(W.pkg.price).toLocaleString('en-IN')} per person`:''}</div>`:''}
      <div class="g4">
        <div class="field${errC('adults')}"><label>Adults <span class="req">*</span></label>${numHTML('req.adults',r.adults,1,60)}</div>
        <div class="field"><label>Children</label>${numHTML('req.children',r.children,0,30,true)}</div>
        ${Number(r.children)>0?`<div class="field" style="grid-column:span 2"><label>Children's ages</label><input data-w="req.childAges" placeholder="e.g. 5, 9" value="${esc(r.childAges)}"></div>`:''}
      </div>
      <div class="field${errC('islands')}"><label>Preferred island <span class="req">*</span> <span class="hint">(pick one or more)</span></label>${chipsHTML('req.islands',isl,r.islands)}</div>
      <div class="field${errC('resort')}"><label>Resort / accommodation category <span class="req">*</span></label>${chipsHTML('req.resort',list('resorts'),r.resort,{mode:'single'})}</div>
      <div class="g4">
        <div class="field${errC('travelDate')}"><label>Travel date <span class="req">*</span></label><input type="date" data-w="req.travelDate" data-rr="1" value="${esc(r.travelDate)}" min="${todayStr()}"></div>
        <div class="field${errC('nights')}"><label>Nights <span class="req">*</span></label>${numHTML('req.nights',r.nights,1,30,true)}</div>
        <div class="field${errC('rooms')}"><label>Rooms <span class="req">*</span></label>${numHTML('req.rooms',r.rooms,1,40)}</div>
        <div class="field"><label>&nbsp;</label><label class="small" style="display:flex;gap:6px;align-items:center;font-weight:600"><input type="checkbox" data-w="req.flexible" data-rr="1" ${r.flexible?'checked':''}> Dates are flexible</label></div>
      </div>
      <div class="notice blue">🗓️ <b>${esc(daysText(r)||'—')}</b>${r.travelDate?` · ${fmtDate(r.travelDate)} → ${fmtDate(checkout(r))}`:''}${paxNum(r)>2&&Number(r.rooms)<Math.ceil(Number(r.adults||0)/2)?` · ⚠️ ${r.adults} adults usually need ${Math.ceil(r.adults/2)} rooms`:''}</div>
      <div class="field${errC('meal')}"><label>Meal plan <span class="req">*</span></label>${chipsHTML('req.meal',list('meals'),r.meal,{mode:'single'})}</div>
      <div class="field"><label>Other requirements</label>${chipsHTML('req.extras',list('extras'),r.extras)}</div>
      <div class="g2"><div class="field"><label>Budget <span class="hint">(optional)</span></label><input data-w="req.budget" placeholder="₹25,000 per person" value="${esc(r.budget)}"></div>
        <div class="field"><label>Special requests</label><input data-w="req.reqNote" placeholder="Sea-facing room, anniversary…" value="${esc(r.reqNote)}"></div></div>
    </div><div class="wf"><button class="btn" data-wback>← Back</button><button class="btn blue lg" data-wnext>Continue →</button></div></div>`;
  }
  // 4 Review & submit
  const qt=quoteTeam(), auto=autoAssignee();
  const others=W.asks;
  return `<div class="wstep">${head('Review &amp; submit','The enquiry goes to the Quotation Team as soon as you submit.')}<div class="wb">
    <div class="kvl"><span>Enquiry type</span><span><span class="pill violet">Package Enquiry</span>${others.length?' + '+others.map(k=>esc(ASK[k].label)).join(', '):''}</span>
      <span>Package</span><span>${esc(W.pkg?.name||'Not decided — the Quotation Team suggests one')}</span>
      <span>Travel details</span><span>${esc(islandText(r)||'—')} | ${esc(r.nights)} Nights | ${paxNum(r)} Pax</span>
      <span>Passengers</span><span>${esc(paxText(r))}${r.childAges?` (ages ${esc(r.childAges)})`:''}</span>
      <span>Preferred resort</span><span>${esc(r.resort)}</span>
      <span>Travel date</span><span>${r.travelDate?fmtDate(r.travelDate):'—'}${r.flexible?' (flexible)':''} · ${esc(daysText(r))}</span>
      <span>Rooms</span><span>${r.rooms} Room${r.rooms>1?'s':''}</span>
      <span>Meal plan</span><span>${esc(r.meal)}</span>
      ${r.extras.length?`<span>Other</span><span>${esc(r.extras.join(', '))}</span>`:''}
      ${r.budget?`<span>Budget</span><span>${esc(r.budget)}</span>`:''}
      ${r.reqNote?`<span>Special requests</span><span>${esc(r.reqNote)}</span>`:''}</div>
    ${others.length?`<div class="field"><label>Also shared on this call</label><div class="chips" data-pick data-w="share.done" data-mode="multi">${others.map(k=>`<button type="button" class="chip ${W.share.done.includes(k)?'on':''}" data-v="${k}">${W.share.done.includes(k)?'✅':'⬜'} ${esc(ASK[k].label)}</button>`).join('')}</div></div>`:''}
    <div class="g2">
      <div class="field${errC('assignee')}"><label>Quotation team member <span class="req">*</span> <span class="hint">(only this person gets the request)</span></label><select data-w="assignee">
        <option value="pick" ${W.assignee==='pick'?'selected':''} disabled>— choose who prepares the quotation —</option>
        ${qt.map(m=>`<option value="${esc(m.email)}" ${W.assignee===m.email?'selected':''}>👤 ${esc(m.name)}</option>`).join('')}
        <option value="auto" ${W.assignee==='auto'?'selected':''}>Automatic${auto?` — ${esc(staffName(auto))}`:' — the team picks it up'}</option>
        <option value="" ${W.assignee===''?'selected':''}>Quotation Queue (anyone in the team)</option></select>
        ${qt.length?'':`<span class="hint">⚠️ No Quotation Team set yet${seesAll()?' — choose who is in it in Settings → Team roles':' — your admin can set it in Settings'}. It will wait in the queue.</span>`}</div>
      <div class="field"><label>Note for the Quotation Team</label><input data-w="req.qNote" placeholder="Customer prefers a beach villa" value="${esc(r.qNote)}"></div>
    </div>
  </div><div class="wf"><button class="btn" data-wback>← Back</button><button class="btn primary lg" data-wsave>📤 Submit to Quotation Team</button></div></div>`;
}
function dupHTML(ex){
  if(!ex) return '';
  const n=enqsOf(ex).filter(e=>!e.derived).length, a=active(ex);
  return `<div class="notice blue">🔁 <span><b>Existing customer:</b> ${esc(nameOf(ex))} · #${esc(enqCode(ex))} · ${n} earlier enquir${n===1?'y':'ies'}${n?` (last: ${esc(typeLabel(a))}, ${pill(a.status)})`:''}. This enquiry is added to the same customer.</span></div>`;
}
function findByPhone(p){ const d=digits(p); if(d.length<8) return null; return leads.find(l=>digits(l.Phone).slice(-10)===d.slice(-10))||null; }
function waShareLink(c,done,links){
  const parts=[`Hello ${String(c.name||'').split(' ')[0]||''},`.replace(' ,',','),'Thank you for contacting '+(cfg().name||'Scallops')+'.'];
  done.forEach(k=>{ const a=ASK[k]; const u=a?.link&&links[a.link]; parts.push(`${a.icon} ${a.label}${u?': '+u:''}`); });
  parts.push('Please let us know if you would like a quotation.');
  return `https://wa.me/${digits(c.phone)}?text=${encodeURIComponent(parts.join('\n'))}`;
}
function bindWizard(root){
  root.querySelectorAll('input[data-w],select[data-w],textarea[data-w]').forEach(el=>{
    const evn=el.type==='checkbox'||el.tagName==='SELECT'||el.type==='date'?'change':'input';
    el.addEventListener(evn,()=>{
      const v=el.type==='checkbox'?el.checked:el.type==='number'?(Number(el.value)||0):el.value;
      setW(el.dataset.w,v); W.dirty=true;
      if(el.dataset.w==='cust.phone'){ const ex=findByPhone(v); $('dupBox').innerHTML=dupHTML(ex); }
      if(el.dataset.rr) renderWizard();
    });
  });
  root.querySelectorAll('.chips[data-w]').forEach(b=>b.addEventListener('pick',()=>{
    const on=[...b.querySelectorAll('.chip.on')].map(c=>c.dataset.v);
    setW(b.dataset.w,b.dataset.mode==='single'?(on[0]||''):on); W.dirty=true; renderWizard();
  }));
  root.querySelectorAll('[data-ask]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.ask;
    if(k==='quote') W.quote=!W.quote; else W.asks=W.asks.includes(k)?W.asks.filter(x=>x!==k):[...W.asks,k];
    W.dirty=true; W.errs={}; renderWizard();
  });
  root.querySelectorAll('[data-cat]').forEach(b=>b.onclick=()=>{ setCat(b.dataset.cat); renderWizard(); });
  root.querySelectorAll('[data-pkg]').forEach(b=>b.onclick=()=>{ const id=b.dataset.pkg; const p=(PKGS?.packages||[]).find(x=>String(x.id)===id);
    W.pkg=p?{id:String(p.id),name:p.name,price:p.price,currency:p.currency,nights:p.nights,destination:p.destination}:{id:''};
    if(p?.nights) W.req.nights=Number(p.nights); W.dirty=true; W.errs={}; renderWizard(); });
  root.querySelectorAll('[data-wres]').forEach(cb=>cb.onchange=()=>{ const v=cb.dataset.wres; W.share.res=cb.checked?[...new Set([...W.share.res,v])]:W.share.res.filter(x=>x!==v);
    const ask=resAsk(v); if(cb.checked&&ask&&!W.share.done.includes(ask)) W.share.done=[...W.share.done,ask]; W.dirty=true; renderWizard(); });
  root.querySelector('#pkgFind')?.addEventListener('input',ev=>{ W.pkgFind=ev.target.value; const q=W.pkgFind.toLowerCase(); root.querySelectorAll('[data-pkg]').forEach(b=>{ b.style.display=!q||b.textContent.toLowerCase().includes(q)||!b.dataset.pkg?'':'none'; }); });
  root.querySelectorAll('[data-wedit]').forEach(b=>b.onclick=ev=>{ ev.stopPropagation(); W.step=Number(b.dataset.wedit); W.errs={}; renderWizard(); });
  root.querySelector('[data-wnext]')?.addEventListener('click',wizNext);
  root.querySelector('[data-wback]')?.addEventListener('click',()=>{ W.step=Math.max(1,W.step-1); W.errs={}; renderWizard(); });
  root.querySelector('[data-wcancel]')?.addEventListener('click',()=>{ if(!W.dirty||confirm('Clear this enquiry?')){ startWizard(); renderWizard(); } });
  root.querySelector('[data-wquote]')?.addEventListener('click',()=>{ setCat('package'); W.pkg=W.pkg||{id:''}; W.step=2; renderWizard(); });
  root.querySelector('[data-wsave]')?.addEventListener('click',saveWizard);
  root.querySelector('[data-wnew]')?.addEventListener('click',()=>{ startWizard(); renderWizard(); $('content').scrollTop=0; });
}
function wizValidate(step){
  const c=W.cust, r=W.req, e={};
  if(step===1){
    if(!c.type) e.type=1; if(digits(c.phone).length<8) e.phone=1; if(!c.name.trim()) e.name=1;
    if(c.type==='B2B'&&!c.agency.trim()) e.agency=1; if(!c.source) e.source=1;
  }
  if(step===2){ if(!W.cat) e.cat=1; else if(W.cat==='basic'&&!W.asks.length) e.asks=1; else if(W.cat==='package'&&!W.pkg) e.pkg=1; }
  if(step===3&&W.quote){
    if(!(Number(r.adults)>=1)) e.adults=1; if(!r.islands.length) e.islands=1; if(!r.resort) e.resort=1;
    if(!r.travelDate&&!r.flexible) e.travelDate=1; if(!(Number(r.nights)>=1)) e.nights=1; if(!(Number(r.rooms)>=1)) e.rooms=1; if(!r.meal) e.meal=1;
  }
  if(step===3&&!W.quote&&W.share.outcome==='callback'&&!W.share.followUp) e.followUp=1;
  if(step===3&&!W.quote&&W.share.res.length&&['email','both'].includes(W.share.via)&&!validEmail(c.email)) e.email=1;
  if(step===1&&c.email.trim()&&!validEmail(c.email)) e.email=1;
  if(step===4&&W.assignee==='pick') e.assignee=1;
  W.errs=e; return !Object.keys(e).length;
}
function wizNext(){
  if(!wizValidate(W.step)){ renderWizard(); toast('Please fill in the marked fields','err'); return; }
  if(W.step===1){ const ex=findByPhone(W.cust.phone); if(ex&&!W.leadId){ W.leadId=ex.Id; const a=active(ex); if(a.derived) W.convert=a.id; } else if(!ex&&W.leadId&&!W.convert){ W.leadId=null; } }
  if(W.step===2&&!W.quote&&!W.share.done.length) W.share.done=[...W.asks];
  if(W.step===2&&W.quote&&!W.share.done.length) W.share.done=[...W.asks];
  W.step++; renderWizard(); $('content').scrollTop=0;
}
function wizDoneHTML(){
  const s=W.saved;
  return `<div class="card done-box"><div class="big">${s.kind==='quotation'?'📤':'✅'}</div><h2>Enquiry #${esc(s.code)} ${s.kind==='quotation'?'sent to the Quotation Team':'saved'}</h2>
    <div class="muted">${s.kind==='quotation'?(s.assignee?`Assigned to <b>${esc(staffName(s.assignee))}</b>.`:'It is waiting in the Quotation Queue.')+' You can follow its status in Enquiries.':'Status: '+pill(s.status)}</div>
    <div class="muted">👤 Telecaller: <b>${esc(staffName(s.owner))}</b></div>
    ${s.sent?(s.sent.via.length?`<div class="notice green">📤 ${s.sent.n} file${s.sent.n>1?'s':''} sent by ${esc(s.sent.via.join(' & '))}${s.sent.whatsapp&&!s.sent.whatsapp.ok?` — WhatsApp failed: ${esc(s.sent.whatsapp.error||'')}`:''}${s.sent.email&&!s.sent.email.ok?` — email failed: ${esc(s.sent.email.error||'')}`:''}</div>`
      :`<div class="notice">The enquiry is saved, but the files were not sent: ${esc(s.sent.error||s.sent.whatsapp?.error||s.sent.email?.error||'')}. Use 📤 Send documents in the enquiry to try again.</div>`):''}
    <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;justify-content:center"><button class="btn blue lg" data-wnew>📞 New enquiry</button><button class="btn lg" data-open="${s.leadId}" data-enq="${esc(s.enqId)}">View enquiry</button></div></div>`;
}
// Quotation team member who gets the next request: fewest open quotations, or the one who was given one longest ago.
function autoAssignee(){
  const qt=quoteTeam().map(m=>m.email); const mode=cfg().assign||'least';
  if(!qt.length||mode==='none') return '';
  const rows=leads.flatMap(l=>enqsOf(l)).filter(e=>e.kind==='quotation');
  if(mode==='round'){ const last=e=>rows.filter(x=>x.qAssignee===e).map(x=>x.submittedAt||'').sort().pop()||''; return qt.slice().sort((a,b)=>last(a)<last(b)?-1:last(a)>last(b)?1:0)[0]; }
  const open=e=>rows.filter(x=>x.qAssignee===e&&OPEN_Q.includes(x.status)).length;
  return qt.slice().sort((a,b)=>open(a)-open(b))[0];
}
const validEmail=v=>/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i.test(String(v||'').trim());
// Step 1: who the enquiry belongs to. A telecaller keeps what they capture; an admin picks one or
// lets autoTelecaller() pick. An existing customer keeps their telecaller.
function tcPickHTML(ex){
  if(ex&&owner(ex)) return `<div class="small muted">👤 Telecaller: <b>${esc(staffName(owner(ex)))}</b> (this customer's telecaller)</div>`;
  if(!seesAll()) return `<div class="small muted">👤 Telecaller: <b>${esc(staffName(myEmail))}</b> — you</div>`;
  const tcs=team().filter(m=>isTC(m.email)&&!isOwner(m.email)), auto=autoTelecaller();
  return `<div class="g2"><div class="field"><label>Telecaller responsible</label><select data-w="tc">
    <option value="auto" ${W.tc==='auto'?'selected':''}>Automatic${auto?` — ${esc(staffName(auto))}`:' — no telecaller available (you)'}</option>
    ${tcs.map(m=>`<option value="${esc(m.email)}" ${W.tc===m.email?'selected':''}>${esc(m.name)}${tcAvailable(m.email)?'':' (not taking new leads)'}</option>`).join('')}
    ${tcs.some(m=>m.email===myEmail)?'':`<option value="${esc(myEmail)}" ${W.tc===myEmail?'selected':''}>Me</option>`}</select>
    <span class="hint">Automatic: ${(cfg().tcAssign||'least')==='round'?'each available telecaller in turn':'the available telecaller with the fewest open enquiries'} (Settings → Telecaller auto-assignment)</span></div></div>`;
}
// Step 2 (Package Enquiry): the agency's packages, Travel Agency → Packages.
function pkgPickHTML(){
  if(!PKGS) return '<div class="muted small">Loading packages…</div>';
  const list=PKGS.packages||[];
  return `${list.length>8?`<input class="inp" id="pkgFind" placeholder="🔍 Search packages" value="${esc(W.pkgFind||'')}" style="margin-bottom:8px">`:''}<div class="pkgs">
    ${list.map(p=>`<button type="button" class="pkgc ${W.pkg?.id===String(p.id)?'on':''}" data-pkg="${esc(p.id)}"><b>${esc(p.name)}</b><span>${esc([p.destination,p.nights?p.nights+' nights':''].filter(Boolean).join(' · '))}</span>${p.price?`<span class="pr">${esc(p.currency)} ${Number(p.price).toLocaleString('en-IN')} <small>/ person</small></span>`:''}</button>`).join('')}
    <button type="button" class="pkgc ${W.pkg&&!W.pkg.id?'on':''}" data-pkg=""><b>🧭 Not decided yet</b><span>The Quotation Team suggests a package</span></button></div>
    ${list.length?'':'<div class="small muted" style="margin-top:6px">No packages yet — upload package PDFs in 📚 Package Catalogue.</div>'}`;
}
// Step 3 (Basic Enquiry): what can be sent for each thing asked — Settings → Resources, the brochures of
// Travel Agency → Packages and the saved Travel Agency → Itineraries. Values: r:<id>, pb:<package id>, it:<itinerary id>.
function resOptions(ask){
  const lib=resources(), P=PKGS||{};
  if(ask==='packages') return lib.filter(r=>r.kind==='package').map(r=>({v:'r:'+r.id,icon:'🏝️',name:r.name,url:r.url,from:'Catalogue'}));
  if(ask==='b2b_rates') return lib.filter(r=>r.kind==='rates').map(r=>({v:'r:'+r.id,icon:'💼',name:r.name,url:r.url,from:'Resources'}));
  if(ask==='brochure') return [...lib.filter(r=>r.kind==='brochure').map(r=>({v:'r:'+r.id,icon:'📘',name:r.name,url:r.url,from:'Resources'})),
    ...(P.packages||[]).filter(p=>p.brochure&&!p.cat).map(p=>({v:'pb:'+p.id,icon:'📘',name:`${p.name} — brochure`,url:p.pdf_url,from:'Packages'}))];
  if(ask==='itinerary') return [...lib.filter(r=>r.kind==='itin').map(r=>({v:'r:'+r.id,icon:'🗺️',name:r.name,url:r.url,from:'Resources'})),
    ...(P.itineraries||[]).map(it=>({v:'it:'+it.id,icon:'🗺️',name:`${it.title}${it.days?` · ${it.days} day${it.days>1?'s':''}`:''}`,url:'',from:'Itineraries'}))];
  return [];
}
function resAsk(v){ for(const a of ['b2b_rates','brochure','itinerary','packages']) if(resOptions(a).some(o=>o.v===v)) return a; return ''; }
function resPickHTML(){
  const asks=W.asks.filter(a=>['b2b_rates','brochure','itinerary','packages'].includes(a));
  if(!asks.length) return '';
  if(!PKGS) loadPackages().then(()=>{ if(page==='newenq'&&W&&W.step===3) renderWizard(); }).catch(()=>{});
  return `<div class="field"><label>Pick what to send <span class="hint">(view any first)</span></label><div class="resbox">${asks.map(a=>{ const opts=resOptions(a);
    return `<div class="resgrp"><div class="resh">${ASK[a].icon} ${esc(ASK[a].label)}</div>${opts.length?opts.map(o=>`<label class="resrow"><input type="checkbox" data-wres="${esc(o.v)}" ${W.share.res.includes(o.v)?'checked':''}><span>${esc(o.name)}</span><span class="small muted">${esc(o.from)}</span>${o.url?`<a href="${esc(o.url)}" target="_blank" rel="noopener" class="small">👁 View</a>`:''}</label>`).join('')
      :`<div class="small muted">Nothing saved yet — upload PDFs in 📚 Package Catalogue${a==='itinerary'?' or Travel Agency → Itineraries':a==='brochure'?' or on a package':''}.</div>`}</div>`; }).join('')}</div></div>`;
}
// Sends the picked resources (and records it on the enquiry) — after a Basic Enquiry is saved.
async function sendPicked(l,e,picked,viaKey,email){
  const fd=new FormData();
  fd.append('lead_id',l.Id);
  fd.append('via',viaKey==='both'?'whatsapp,email':viaKey);
  if(viaKey!=='whatsapp') fd.append('email',email);
  const by=p=>picked.filter(v=>v.startsWith(p)).map(v=>v.slice(p.length)).join(',');
  fd.append('resources',by('r:')); fd.append('itins',by('it:')); fd.append('pkg_brochures',by('pb:'));
  const d=await postDocs(fd);
  const via=[d.email?.ok&&'Email',d.whatsapp?.ok&&'WhatsApp'].filter(Boolean);
  if(via.length){
    const names=[...(d.docs||[]).map(x=>x.name),...(d.links||[]).map(x=>x.label)];
    const kinds=[...new Set(picked.map(resAsk).filter(Boolean).map(a=>a==='b2b_rates'?'rates':a))];
    await persist(l,{enqId:e.id,patch:{},docs:{docs:kinds,files:names,via,res:picked.filter(v=>v.startsWith('r:')).map(v=>v.slice(2)),email:d.email?.ok?d.email.to:'',wa:d.whatsapp?.ok?String(l.Phone||''):''}}).catch(()=>{});
  }
  return {d,via};
}
// POST /lead-docs/send → the result even when one channel failed (then the status is 502).
async function postDocs(fd){
  const r=await fetch(WORKER+'/lead-docs/send',{method:'POST',headers:authH(),body:fd});
  const d=await r.json().catch(()=>({}));
  if(!r.ok&&!d.email&&!d.whatsapp) throw new Error(d.error||('HTTP '+r.status));
  return d;
}
async function saveWizard(){
  if(!wizValidate(W.step)){ renderWizard(); toast('Please fill in the marked fields','err'); return; }
  const btn=document.querySelector('[data-wsave]'); if(btn){ btn.disabled=true; btn.textContent='Saving…'; }
  const at=new Date().toISOString(), c=W.cust, r=W.req, s=W.share;
  const cust={type:c.type,agency:c.type==='B2B'?c.agency.trim():'',source:c.source,email:c.email.trim(),city:c.city.trim(),...(c.callSt?{callSt:c.callSt,callAt:at,callBy:myEmail}:{})};
  let e, share=[];
  if(W.quote){
    const asg=W.assignee==='auto'?autoAssignee():W.assignee;
    e={kind:'quotation',cat:'package',pkgId:W.pkg?.id||'',pkgName:W.pkg?.id?W.pkg.name:'',pkgPrice:W.pkg?.id?Number(W.pkg.price)||0:0,pkgDest:W.pkg?.destination||'',source:c.source,asks:W.asks,shared:s.done.filter(k=>W.asks.includes(k)),shareVia:W.asks.length?s.via:'',
      adults:Number(r.adults)||0,children:Number(r.children)||0,childAges:r.children?r.childAges:'',islands:r.islands,resort:r.resort,travelDate:r.travelDate,flexible:!!r.flexible,
      nights:Number(r.nights)||0,rooms:Number(r.rooms)||0,meal:r.meal,extras:r.extras,budget:r.budget,reqNote:r.reqNote,
      status:'pending',submittedAt:at,submittedBy:myEmail,qAssignee:asg||'',followUp:'',followNote:'',followBy:''};
    share=asg?[asg]:quoteTeam().map(m=>m.email);   // a chosen member only; the queue: the whole team
    if(r.qNote.trim()) e._remark={text:r.qNote.trim(),who:'tc'};
  }else{
    e={kind:'info',cat:'basic',source:c.source,asks:W.asks,shared:s.done,shareVia:s.via,status:s.outcome,note:s.note.trim(),
      followUp:s.outcome==='callback'?s.followUp:'',followTime:s.outcome==='callback'?s.followTime:'',followNote:s.outcome==='callback'?s.followNote:'',followBy:s.outcome==='callback'?'tc':'',
      lostReason:s.outcome==='lost'?s.lostReason:''};
  }
  try{
    let l=W.leadId?findLead(W.leadId):null, saved;
    const own=l&&owner(l)?undefined:wizOwner();
    if(l){
      saved=W.convert?await persist(l,{enqId:W.convert,patch:e,cust,name:c.name,share,owner:own})
                     :await persist(l,{newEnquiry:e,cust,name:c.name,share,owner:own});
    }else{
      ({l,e:saved}=await createLead(c,cust,e,share,own));
    }
    W.saved={leadId:l.Id,enqId:saved.id,code:enqCode(l,saved),kind:saved.kind,status:saved.status,assignee:saved.qAssignee||'',owner:owner(l)};
    if(saved.kind==='info'&&s.res.length&&s.via!=='call'){
      if(btn) btn.textContent='Sending…';
      try{ const {d,via}=await sendPicked(l,saved,s.res,s.via,c.email.trim()); W.saved.sent={via,email:d.email,whatsapp:d.whatsapp,n:(d.docs||[]).length+(d.links||[]).length}; }
      catch(err){ W.saved.sent={via:[],error:err.message}; }
    }
    W.dirty=false;
    toast(saved.kind==='quotation'?'Sent to the Quotation Team':'Enquiry saved','ok');
    render(); $('content').scrollTop=0;
  }catch(err){ toast('Could not save: '+err.message,'err'); if(btn){ btn.disabled=false; btn.textContent=W.quote?'📤 Submit to Quotation Team':'💾 Save enquiry'; } }
}

/* ═════════ Saving ═════════ */
const AUDIT_MAX=300, LOG_MAX=200;
const FIELD_LABELS={adults:'Adults',children:'Children',childAges:"Children's ages",islands:'Island',resort:'Resort category',travelDate:'Travel date',flexible:'Flexible dates',
  nights:'Nights',rooms:'Rooms',meal:'Meal plan',extras:'Other requirements',budget:'Budget',reqNote:'Special requests',qAssignee:'Quotation by',qSentAt:'Quotation sent date',
  qAmount:'Quotation amount',qRef:'Quotation ref',calc:'Quotation calculation',followUp:'Follow-up date',followNote:'Follow-up note',lostReason:'Lost reason',shared:'Shared',note:'Notes',kind:'Enquiry type'};
function showVal(k,v){
  if(Array.isArray(v)) return v.map(x=>k==='shared'?(ASK[x]?.label||x):x).join(', ')||'—';
  if(k==='qAssignee') return staffName(v);
  if(k==='qAmount') return money(v)||'—';
  if(k==='calc') return v?.total?money(v.total):'—';
  if(['travelDate','qSentAt','followUp'].includes(k)) return v?fmtDate(v):'—';
  if(k==='flexible') return v?'Yes':'No';
  return v===''||v==null?'—':String(v).slice(0,60);
}
const same=(a,b)=>JSON.stringify(a??'')===JSON.stringify(b??'');
// Fills the dates a status change implies (only the blank ones).
function statusRules(e,to,at,by){
  const t=todayStr();
  if(to==='pending'&&!e.submittedAt){ e.submittedAt=at; e.submittedBy=by; }
  if(to==='in_progress'&&!e.qStartedAt) e.qStartedAt=at;
  if(['in_progress','sent'].includes(to)&&!e.qAssignee&&isQT(by)) e.qAssignee=by;
  if(to==='sent'){ if(!e.qSentAt) e.qSentAt=t; if(!e.followUp){ e.followUp=addDays(t,Number(cfg().fuDays)||2); e.followBy='qt'; } }
  if(to==='followup'){ e.followBy='qt'; if(!e.followUp) e.followUp=addDays(t,1); }
  if(to==='confirmed'){ e.confirmedAt=at; e.followUp=''; }
  if(to==='lost'||to==='shared'){ e.followUp=''; }
  if(to==='callback') e.followBy='tc';
}
/* persist(lead, change) — re-reads the lead, applies the change and writes ScEnquiries, ScAudit,
   ScCustomer and the dashboard's mirror columns in one PATCH; then shares the lead with the
   Quotation Team (SharedWith, its own PATCH — the server allows it to the lead's owner / admins).
   change: {newEnquiry:{…}} | {enqId, patch:{…}}, plus remark, cust, name, share:[emails], claim, by. */
async function persist(l,ch){
  await ensureCols();
  const by=ch.by||myEmail||'staff', at=new Date().toISOString();
  let fresh={}; try{ fresh=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${l.Id}`); }catch(e){ fresh=l; }
  const tmp={...l,...fresh}; delete tmp._enqs; delete tmp._audit; delete tmp._cust;
  let arr=enqsOf(tmp).map(x=>JSON.parse(JSON.stringify(x)));
  const audit=auditOf(tmp).slice();
  const add=(act,detail,enq)=>audit.unshift({at,by,act,detail,enq:enq||''});
  let cur, untouched=false;
  if(ch.newEnquiry){
    arr=arr.filter(x=>!x.derived);
    const seq=Math.max(0,...arr.map(x=>x.seq||0))+1;
    const {_remark,...n0}=ch.newEnquiry;
    cur={id:uid(),seq,createdAt:at,createdBy:by,asks:[],shared:[],islands:[],extras:[],remarks:[],...n0,statusLog:[{at,by,from:'',to:n0.status||'new',note:n0.kind==='quotation'?'Quotation requested':'Enquiry captured'}]};
    statusRules(cur,cur.status,at,by);
    if(_remark) cur.remarks.push({at,by,..._remark});
    arr.push(cur);
    add('enquiry',`${enqCode(tmp,cur)}: ${typeLabel(cur)} — ${ST[cur.status].label}${cur.qAssignee?` → ${staffName(cur.qAssignee)}`:''}`,cur.id);
  }else{
    cur=arr.find(x=>x.id===ch.enqId);
    if(!cur&&String(ch.enqId).startsWith('d')) cur=arr.find(x=>x.derived);
    if(!cur) throw new Error('This enquiry was changed by someone else — open it again');
    const code=enqCode(tmp,cur);
    // Only an owner / customer change on a lead nobody has captured yet: leave it "to capture".
    if(cur.derived&&!Object.keys(ch.patch||{}).length) untouched=true;
    else if(cur.derived){ cur.id=uid(); delete cur.derived; cur.createdAt=at; cur.createdBy=by; add('enquiry',`${code}: WhatsApp lead captured`,cur.id); }
    const {_remark,status,...p}=ch.patch||{};
    for(const k of Object.keys(p)){
      if(same(cur[k],p[k])) continue;
      if(FIELD_LABELS[k]&&!(k==='followUp'&&status&&status!==cur.status)) add(k==='qAssignee'?'assign':'edit',`${code}: ${FIELD_LABELS[k]} ${showVal(k,cur[k])} → ${showVal(k,p[k])}`,cur.id);
      cur[k]=p[k];
    }
    if(status&&status!==cur.status){
      cur.statusLog=[...(cur.statusLog||[]),{at,by,from:cur.status,to:status,note:status==='lost'?(cur.lostReason||''):status==='followup'?(cur.followNote||''):''}].slice(-LOG_MAX);
      add('status',`${code}: ${ST[cur.status].label} → ${ST[status].label}`,cur.id);
      cur.status=status; statusRules(cur,status,at,by);
    }
    if(_remark){ cur.remarks=[...(cur.remarks||[]),{at,by,..._remark}]; add('remark',`${code}: ${_remark.text.slice(0,80)}`,cur.id); }
  }
  if(ch.docs){
    const d={at,by,...ch.docs};
    if(!untouched) cur.docsSent=[...(cur.docsSent||[]),d].slice(-20);
    add('docs',`${enqCode(tmp,cur)}: 📤 ${docsText(d)} sent by ${d.via.join(' & ')}`,cur.id);
  }
  if(ch.msg){
    const m={at,by,via:ch.msg.via,text:String(ch.msg.text||'').slice(0,300),email:ch.msg.email||''};
    if(!untouched) cur.msgsSent=[...(cur.msgsSent||[]),m].slice(-20);
    add('message',`${enqCode(tmp,cur)}: ✉️ Message sent by ${m.via.join(' & ')} — ${m.text.slice(0,80)}`,cur.id);
  }
  if(ch.fileAdd?.length&&!untouched){
    cur.files=[...(cur.files||[]),...ch.fileAdd.map(f=>({key:f.key,name:f.name,size:f.size,type:f.type,at,by}))].slice(-ENQ_FILES_MAX);
    add('docs',`${enqCode(tmp,cur)}: 📎 ${ch.fileAdd.length>1?ch.fileAdd.length+' documents attached':'Document attached'} — ${ch.fileAdd.map(f=>f.name).join(', ').slice(0,160)}`,cur.id);
  }
  if(ch.fileRemove&&!untouched){
    const gone=(cur.files||[]).find(f=>f.key===ch.fileRemove);
    cur.files=(cur.files||[]).filter(f=>f.key!==ch.fileRemove);
    if(gone) add('docs',`${enqCode(tmp,cur)}: 🗑 Document removed — ${gone.name}`,cur.id);
  }
  if(ch.mail){
    const m={at,by,via:ch.mail.via,to:ch.mail.to||[],cc:ch.mail.cc||[],subject:String(ch.mail.subject||'').slice(0,200),files:(ch.mail.files||[]).slice(0,10),total:ch.mail.total||0};
    if(!untouched) cur.emailsSent=[...(cur.emailsSent||[]),m].slice(-20);
    const n=m.files.length, att=n?` — ${n} attachment${n>1?'s':''}: ${m.files.join(', ').slice(0,160)}`:' — no attachments';
    add('message',m.via==='outlook'?`${enqCode(tmp,cur)}: ✉️ Outlook draft created${m.to.length?' for '+m.to.join(', '):''}${att}`:`${enqCode(tmp,cur)}: ✉️ Email sent from the CRM to ${m.to.join(', ')}${m.cc.length?' (cc '+m.cc.join(', ')+')':''} · "${m.subject.slice(0,80)}"${att}`,cur.id);
  }
  if(!untouched){ delete cur.derived; await syncServerFollowup(tmp,cur).catch(()=>{}); }
  const patch={Id:Number(l.Id)};
  if(ch.cust){ const old=custOf(tmp), next={...old,...ch.cust}; if(!same(old,next)){ patch.ScCustomer=JSON.stringify(next); if(old.type&&old.type!==next.type) add('edit',`Customer type ${old.type} → ${next.type}`); if(old.agency!==next.agency&&next.agency) add('edit',`Agency ${old.agency||'—'} → ${next.agency}`); if(next.callSt&&old.callSt!==next.callSt) add('call',`📞 Call status: ${CST[next.callSt].label}`); } }
  if(ch.name!==undefined&&ch.name.trim()&&ch.name.trim()!==String(tmp.Name||'').trim()){ add('edit',`Customer name ${tmp.Name||'—'} → ${ch.name.trim()}`); patch.Name=ch.name.trim(); }
  if(ch.owner!==undefined&&String(ch.owner||'')!==owner(tmp)){ patch.Owner=ch.owner||''; add('assign',`Telecaller ${staffName(owner(tmp))} → ${staffName(ch.owner)}`); }
  else if(ch.claim&&!owner(tmp)&&myEmail){ patch.Owner=myEmail; add('assign',`Telecaller: ${staffName(myEmail)}`); }
  if(!untouched){ patch.ScEnquiries=JSON.stringify(arr); Object.assign(patch,mirrorPatch(tmp,arr,at,by)); }
  patch.ScAudit=JSON.stringify(audit.slice(0,AUDIT_MAX));
  // Sharing with the Quotation Team rides in the same save (one request instead of two) when this
  // user may set it; otherwise it is tried after the save without holding it up.
  const shareTo=[...(ch.share||[]),cur.qAssignee].filter(Boolean);
  const sw=sharedPatch(tmp,shareTo,patch.Owner!==undefined?patch.Owner:owner(tmp));
  const inline=sw&&(seesAll()||owner(tmp)===myEmail);
  if(inline) patch.SharedWith=sw;
  for(const k of Object.keys(patch)) if(k!=='Id'&&leadCols.size&&!leadCols.has(k)&&k!=='SharedWith') delete patch[k];
  // Sharing never blocks the save: if the server can't take SharedWith right now, the enquiry is
  // saved without it and the sharing is retried in the background.
  let later=sw&&!inline;
  try{ await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,patch); }
  catch(err){
    if(!inline||!isShareErr(err)) throw err;
    delete patch.SharedWith; later=true;
    await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,patch);
  }
  Object.assign(l,fresh,patch); delete l._enqs; delete l._audit; delete l._cust;
  if(later) shareWithTeam(l,shareTo).catch(()=>{});
  _lastSig=sigOf(leads); saveSnapSoon();
  return untouched?active(l):findEnq(l,cur.id);
}
// The Quotation Team must see the lead whichever WhatsApp number it came from: they are added to
// SharedWith. Allowed to the lead's owner and admins; anyone else's try is simply skipped.
// The SharedWith value with these people added — '' when nothing changes.
function sharedPatch(l,emails,own=owner(l)){
  const have=sharedWith(l);
  const add=[...new Set(emails.map(e=>String(e).toLowerCase()))].filter(e=>e&&e!==own&&!have.includes(e));
  return add.length?','+[...have,...add].join(',')+',':'';
}
// The server's "Sharing isn't available yet" (HTTP 503) — the SharedWith check failed for a moment.
function isShareErr(err){ return err?.status===503||/sharing isn.t available/i.test(String(err?.message||'')); }
async function shareWithTeam(l,emails,tries=0){
  const own=owner(l), have=sharedWith(l);
  const add=[...new Set(emails.map(e=>String(e).toLowerCase()))].filter(e=>e&&e!==own&&!have.includes(e));
  if(!add.length) return;
  if(!seesAll()&&own!==myEmail) return;
  const val=','+[...have,...add].join(',')+',';
  try{ await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:Number(l.Id),SharedWith:val}); l.SharedWith=val; }
  catch(e){ console.warn('share',e.message); if(isShareErr(e)&&tries<4) setTimeout(()=>shareWithTeam(l,emails,tries+1).catch(()=>{}),[20,60,180,600][tries]*1000); }
}
// The active enquiry → the dashboard's own travel columns, so the full dashboard and its reports agree.
function mirrorPatch(l,arr,at,by){
  const e=arr[arr.length-1], s=ST[e.status], out={};
  if(String(l.TravelStatus||'')!==s.ts){ out.TravelStatus=s.ts; out.TravelStatusAt=at; out.TravelStatusBy=by; }
  out.TravelFollowUpAt=!isClosed(e.status)&&e.followUp?e.followUp:'';
  if(e.status==='lost') out.TravelLostReason=e.lostReason||'';
  const isl=islandText(e); if(isl&&isl!=='Not decided') out.Destination=isl; else if(e.pkgDest) out.Destination=e.pkgDest;
  if(e.kind==='quotation'&&!String(l.ServiceCategory||'').trim()) out.ServiceCategory='Package';   // the dashboard's lead category, as the WhatsApp bot sets it
  if(e.travelDate) out.NextTravelDate=e.travelDate;
  if(e.qAmount) out.DealValue=Number(e.qAmount);
  if(paxNum(e)) out.PaxCount=`${paxNum(e)} (${e.adults||0}A${e.children?' '+e.children+'C':''})`;
  const won=l.Stage==='won'||l.Stage==='converted', lost=l.Stage==='lost';
  if(s.won&&!won) out.Stage='won'; else if(s.lost&&!lost) out.Stage='lost'; else if(!s.won&&!s.lost&&(won||lost)) out.Stage='new';
  return out;
}
// Server reminder (push + email) kept in step with the follow-up / call-back date; cancelled when closed.
async function syncServerFollowup(l,e){
  const want=!isClosed(e.status)&&e.followUp;
  const dueAt=want?new Date(`${e.followUp}T${e.followTime||'10:00'}:00`).toISOString():'';
  if(e.fuId&&!want){ await api(`${WORKER}/travel-insights/followups/${e.fuId}`,{method:'PATCH',body:JSON.stringify({status:'cancelled'})}).catch(()=>{}); e.fuId=''; e.fuDue=''; return; }
  if(!want) return;
  const assignee=responsible(l,e)||'';
  if(e.fuDue===dueAt+'|'+assignee&&e.fuId) return;
  const note=`${e.followBy==='qt'?'Quotation follow-up':'Call back'} · ${typeLabel(e)}${e.kind==='quotation'?' · '+islandText(e):''}${e.followNote?' · '+e.followNote:''}`;
  if(e.fuId){ try{ await api(`${WORKER}/travel-insights/followups/${e.fuId}`,{method:'PATCH',body:JSON.stringify({due_at:dueAt,note,assignee})}); e.fuDue=dueAt+'|'+assignee; return; }catch(err){ e.fuId=''; } }
  const d=await api(`${WORKER}/travel-insights/followups`,{method:'POST',body:JSON.stringify({lead_id:Number(l.Id),due_at:dueAt,note,assignee})});
  if(d?.followup?.id){ e.fuId=d.followup.id; e.fuDue=dueAt+'|'+assignee; }
}
async function createLead(c,cust,e0,share,own=myEmail){
  await ensureCols();
  const at=new Date().toISOString();
  const {_remark,...n0}=e0;
  const e={id:uid(),seq:1,createdAt:at,createdBy:myEmail,asks:[],shared:[],islands:[],extras:[],remarks:[],...n0,statusLog:[{at,by:myEmail,from:'',to:n0.status,note:n0.kind==='quotation'?'Quotation requested':'Enquiry captured'}]};
  statusRules(e,e.status,at,myEmail);
  if(_remark) e.remarks.push({at,by:myEmail,..._remark});
  const tmp={Id:0};
  const body={ClientId:String(clientId),Name:c.name.trim(),Phone:c.phone.replace(/[^0-9+]/g,''),Stage:'new',Owner:own||myEmail,Date:at,Language:clientRecord.language||'en',CreatedVia:'manual',
    ScCustomer:JSON.stringify(cust),ScEnquiries:JSON.stringify([e]),ScAudit:JSON.stringify([{at,by:myEmail,act:'create',detail:`Customer added — ${typeLabel(e)}${(own||myEmail)!==myEmail?` · telecaller ${staffName(own)}`:''}`}]),...mirrorPatch(tmp,[e],at,myEmail)};
  const sw=sharedPatch({SharedWith:''},[...share,e.qAssignee].filter(Boolean),own||myEmail); if(sw) body.SharedWith=sw;
  for(const k of Object.keys(body)) if(leadCols.size&&!leadCols.has(k)&&!['ClientId','Name','Phone','Stage','Owner','Date','SharedWith'].includes(k)) delete body[k];
  let created;
  try{ created=await ncPost(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,body); }
  catch(err){ if(!body.SharedWith||!(isShareErr(err)||/SharedWith/i.test(String(err.message||'')))) throw err; delete body.SharedWith; created=await ncPost(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,body); }
  const l={...body,Id:created.Id};
  if(sw&&!body.SharedWith) shareWithTeam(l,[...share,e.qAssignee].filter(Boolean)).catch(()=>{});
  leads.unshift(l);
  if(e.followUp) syncServerFollowup(l,e).then(()=>{ if(e.fuId) ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:l.Id,ScEnquiries:JSON.stringify([e])}).then(()=>{ l.ScEnquiries=JSON.stringify([e]); delete l._enqs; }).catch(()=>{}); }).catch(()=>{});
  _lastSig=sigOf(leads); saveSnapSoon();
  return {l,e:enqsOf(l)[0]};
}

/* ═════════ Enquiry details (inline under the Quotation Team table, elsewhere in a side drawer) ═════════ */
function openEnquiry(leadId,enqId,o={}){
  const l=findLead(leadId); if(!l) return;
  const e=findEnq(l,enqId);
  const where=o.where==='inline'||(page==='quotation'&&o.where!=='drawer'&&innerWidth>900)?'inline':'drawer';
  if(sel&&sel.dirty&&!confirm('Discard the changes you have not saved?')) return;
  sel={leadId:l.Id, enqId:e.id, tab:o.tab||'info', where, dirty:false, form:null};
  if(where==='drawer'){ $('drawer').classList.add('show'); $('drawerBg').classList.add('show'); $('drawer').setAttribute('aria-hidden','false'); }
  else { closeDrawer(true); }
  render();
  if(where==='inline') setTimeout(()=>$('qDetail').scrollIntoView({behavior:'smooth',block:'start'}),30);
  fetchFull(l);
}
// The full row (the audit log is not in the lists) — and any newer save by a teammate.
async function fetchFull(l){
  try{ const row=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${l.Id}`); if(row?.Id){ const ch=String(row.ScEnquiries||'')!==String(l.ScEnquiries||''); Object.assign(l,row); delete l._audit; if(ch){ delete l._enqs; delete l._cust; } if(sel&&!sel.dirty) renderDetail(); saveSnapSoon(); } }catch(e){}
}
function closeDrawer(keepSel){
  if(!keepSel&&sel?.dirty&&!confirm('Discard the changes you have not saved?')) return;
  $('drawer').classList.remove('show'); $('drawerBg').classList.remove('show'); $('drawer').setAttribute('aria-hidden','true');
  if(!keepSel&&sel?.where==='drawer'){ sel=null; }
}
function detailBox(){ return sel?.where==='inline'?$('qDetail'):$('drawer'); }
function renderDetail(){
  if(!sel) { $('qDetail').innerHTML=''; return; }
  const l=findLead(sel.leadId); if(!l){ sel=null; return; }
  if(sel.where==='inline'&&page!=='quotation') return;
  if(sel.dirty) return;   // keep what is being typed; refreshed after Update
  const e=findEnq(l,sel.enqId); sel.enqId=e.id;
  if(sel.where==='inline') $('drawer').innerHTML='';
  else $('qDetail').innerHTML='';
  const tabs=[['info','Customer & Enquiry Info'],['req','Travel Requirements'],['quote','Quotation Details'],...(e.kind==='quotation'?[['calc','🧮 Quotation Calculation']]:[]),['hist','Activity History']];
  const others=enqsOf(l).filter(x=>!x.derived);
  detailBox().innerHTML=`<div class="ed">
    <div class="ed-h"><span class="ic">👥</span><h2>Enquiry Details – #${esc(enqCode(l,e))}</h2>
      ${others.length>1?`<select class="inp" id="edEnq" style="padding:5px 8px;font-size:12px">${others.map(x=>`<option value="${esc(x.id)}" ${x.id===e.id?'selected':''}>#${esc(enqCode(l,x))} · ${esc(typeLabel(x))} · ${esc(fmtShort(x.createdAt))}</option>`).join('')}</select>`:''}
      <div class="st">Status: ${pill(e.status)}<button class="x" id="edClose" title="Close">✕</button></div></div>
    <div class="ed-tabs">${tabs.map(([k,t])=>`<button data-edtab="${k}" class="${sel.tab===k?'on':''}">${t}</button>`).join('')}</div>
    <div class="ed-b"><div class="ed-l">${edLeft(l,e)}</div><div class="ed-r">${edRight(l,e)}</div></div></div>`;
  const box=detailBox();
  box.querySelectorAll('[data-edtab]').forEach(b=>b.onclick=()=>{ sel.tab=b.dataset.edtab; const d=sel.dirty; sel.dirty=false; renderDetail(); sel.dirty=d; });
  box.querySelector('#edClose').onclick=()=>{ if(sel.where==='drawer') closeDrawer(); else { if(sel.dirty&&!confirm('Discard the changes you have not saved?')) return; sel=null; render(); } };
  const es=box.querySelector('#edEnq'); if(es) es.onchange=()=>{ sel.enqId=es.value; sel.dirty=false; renderDetail(); };
  wireDetail(box,l,e);
}
function canEditTc(l){ return canWrite()&&(seesAll()||owner(l)===myEmail||(!owner(l)&&isTC(myEmail))); }
function edLeft(l,e){
  const c=custOf(l), t=sel.tab;
  if(t==='info'){
    return `<div class="info2"><div class="pcard">
      <div class="top"><span class="av">👤</span><div><div class="nm">${esc(nameOf(l))}</div></div></div>
      <div class="ln"><i>📞</i>${esc(phoneOf(l))}</div>
      ${c.email?`<div class="ln"><i>✉️</i>${esc(c.email)}</div>`:''}
      ${c.agency?`<div class="ln"><i>🏢</i>${esc(c.agency)}</div>`:''}
      ${c.city?`<div class="ln"><i>📍</i>${esc(c.city)}</div>`:''}
      <div class="kvl" style="margin-top:8px;border-top:1px solid var(--line);padding-top:10px">
        <span>Customer Type</span><span>${c.type?`<span class="pill ${c.type==='B2B'?'blue':'violet'}">${c.type}</span>`:'<span class="muted">Not set</span>'}</span>
        <span>Lead Source</span><span>${esc(e.source||c.source||'—')}</span>
        <span>Telecaller</span><span>${canAssign()?`<select class="inp" id="edOwner" style="padding:4px 8px;font-size:12.5px"><option value="">Unassigned</option>${team().filter(m=>isTC(m.email)||m.email===owner(l)).map(m=>`<option value="${esc(m.email)}" ${owner(l)===m.email?'selected':''}>${esc(m.name)}</option>`).join('')}</select>`:esc(staffName(owner(l)))}</span></div>
      <div class="kvl" style="margin-top:0"><span>Call status</span><span>${callPill(c)||'<span class="muted">Not set</span>'}${c.callAt?` <span class="small muted">${esc(fmtDT(c.callAt))} · ${esc(staffName(c.callBy))}</span>`:''}</span></div>
      ${canEditTc(l)?`<div class="chips callst">${CALL_ST.map(x=>`<button type="button" class="chip ${c.callSt===x.key?'on':''}" data-callst="${x.key}">${x.icon} ${esc(x.label)}</button>`).join('')}</div>`:''}
      ${c.note?`<div class="small muted" style="margin-top:4px">📝 ${esc(c.note)}</div>`:''}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
        ${waNum(l.Phone)?`<button type="button" class="btn sm wa" data-contact="wa" data-lead="${l.Id}">💬 WhatsApp</button>`:''}${canSendDocs(l)?'<button type="button" class="btn sm" data-act="email">✉️ Email</button>':c.email?`<button type="button" class="btn sm" data-contact="mail" data-lead="${l.Id}">✉️ Email</button>`:''}
        ${canSendDocs(l)?'<button class="btn sm blue" data-act="senddocs">📤 Send documents</button><button class="btn sm blue" data-act="sendmsg">✉️ Send message</button>':''}
        ${canEditTc(l)?'<button class="btn sm" data-act="editcust">✏️ Edit customer</button>':''}
        ${moduleOn('inbox')?'<button class="btn sm" data-act="chat">💬 Inbox</button>':''}
        ${String(l.Phone||'').startsWith('ig:')?'':`<a class="btn sm" href="tel:${esc(digits(l.Phone))}">📞 Call</a>`}
      </div></div>
      <div class="kvl">
        <span>Enquiry Type</span><span><span class="pill violet">${esc(typeLabel(e))}</span></span>
        ${e.kind==='quotation'?`<span>Travel Details</span><span>${esc(islandText(e)||'—')} | ${esc(e.nights||'—')} Nights | ${paxNum(e)} Pax</span>
        <span>Preferred Resort</span><span>${esc(e.resort||'—')}</span>
        <span>Travel Date</span><span>${e.travelDate?fmtDate(e.travelDate):'—'}${e.flexible?' (flexible)':''}</span>
        <span>Rooms</span><span>${e.rooms?`${e.rooms} Room${e.rooms>1?'s':''}`:'—'}</span>
        <span>Meal Plan</span><span>${esc(e.meal||'—')}</span>`
        :`<span>Asked for</span><span>${esc((e.asks||[]).map(k=>ASK[k]?.label).join(', ')||'—')}</span>
        <span>Shared</span><span>${(e.shared||[]).length?esc(e.shared.map(k=>ASK[k]?.label||k).join(', ')):'—'}${e.shareVia?` <span class="muted small">(${esc(e.shareVia)})</span>`:''}</span>
        ${e.followUp?`<span>Call back</span><span>${fmtDate(e.followUp)}${e.followTime?' '+esc(e.followTime):''}${e.followNote?' · '+esc(e.followNote):''}</span>`:''}
        ${e.lostReason?`<span>Reason</span><span>${esc(e.lostReason)}</span>`:''}
        ${e.note?`<span>Notes</span><span>${esc(e.note)}</span>`:''}`}
        ${(e.msgsSent||[]).length?`<span>Messages sent</span><span>${e.msgsSent.slice(-3).reverse().map(m=>`<div class="small">✉️ ${esc(m.text.slice(0,70))} · ${esc(m.via.join(', '))} <span class="muted">${esc(fmtDT(m.at))}</span></div>`).join('')}</span>`:''}
        ${(e.docsSent||[]).length?`<span>Documents sent</span><span>${e.docsSent.slice(-3).reverse().map(d=>`<div class="small">📤 ${esc(docsText(d))} · ${esc(d.via.join(', '))} <span class="muted">${esc(fmtDT(d.at))}</span></div>`).join('')}</span>`:''}
        ${(e.emailsSent||[]).length?`<span>Emails</span><span>${e.emailsSent.slice(-3).reverse().map(m=>`<div class="small">✉️ ${m.via==='outlook'?'Outlook draft':'Sent'}${m.to.length?' to '+esc(m.to.join(', ')):''} · ${m.files.length} attachment${m.files.length===1?'':'s'} <span class="muted">${esc(fmtDT(m.at))} · ${esc(staffName(m.by))}</span></div>`).join('')}</span>`:''}
        <span>Created</span><span>${esc(fmtDT(e.createdAt)||'—')}</span>
      </div>${enqFilesHTML(l,e)}</div>`;
  }
  if(t==='req'){
    if(e.kind!=='quotation') return `<div class="empty"><div class="e">🧾</div>No travel requirements — this enquiry did not ask for a quotation.${canEditTc(l)&&!e.derived?'<br><br><button class="btn blue" data-act="toquote">📝 Customer now wants a quotation</button>':''}</div>`;
    return `<div class="kvl">
      <span>Adults</span><span>${e.adults||0}</span><span>Children</span><span>${e.children||0}${e.childAges?` (ages ${esc(e.childAges)})`:''}</span>
      <span>Preferred island</span><span>${esc((e.islands||[]).join(', ')||'—')}</span><span>Resort category</span><span>${esc(e.resort||'—')}</span>
      <span>Travel date</span><span>${e.travelDate?fmtDate(e.travelDate):'—'}${e.flexible?' (flexible)':''}</span><span>Duration</span><span>${esc(daysText(e)||'—')}${checkout(e)?` · check-out ${fmtDate(checkout(e))}`:''}</span>
      <span>Rooms</span><span>${e.rooms||'—'}</span><span>Meal plan</span><span>${esc(e.meal||'—')}</span>
      <span>Other</span><span>${esc((e.extras||[]).join(', ')||'—')}</span><span>Budget</span><span>${esc(e.budget||'—')}</span>
      <span>Special requests</span><span>${esc(e.reqNote||'—')}</span>
      ${(e.shared||[]).length?`<span>Also shared</span><span>${esc(e.shared.map(k=>ASK[k]?.label||k).join(', '))}</span>`:''}
    </div>${canEditTc(l)&&['pending','in_progress'].includes(e.status)||seesAll()?'<div style="margin-top:12px"><button class="btn sm" data-act="editreq">✏️ Edit requirements</button></div>':''}`;
  }
  if(t==='calc') return calcHTML(l,e);
  if(t==='quote'){
    if(e.kind!=='quotation') return '<div class="empty"><div class="e">📝</div>No quotation was requested for this enquiry.</div>';
    const tat=hoursBetween(e.submittedAt,e.qSentAt&&e.statusLog.find(x=>x.to==='sent')?.at||'');
    return `<div class="kvl">
      <span>Status</span><span>${pill(e.status)}</span>
      <span>Assigned to</span><span>${esc(staffName(e.qAssignee))}</span>
      <span>Requested</span><span>${esc(fmtDT(e.submittedAt)||'—')} by ${esc(staffName(e.submittedBy||owner(l)))}</span>
      <span>Work started</span><span>${esc(fmtDT(e.qStartedAt)||'—')}</span>
      <span>Quotation sent</span><span>${e.qSentAt?fmtDate(e.qSentAt):'—'}${tat!=null?` <span class="muted small">(${tat<24?Math.round(tat)+' h':Math.round(tat/24)+' days'} after the request)</span>`:''}</span>
      <span>Amount</span><span>${money(e.qAmount)||'—'}</span>
      <span>Quotation ref / link</span><span>${e.qRef?(/^https?:\/\//.test(e.qRef)?`<a href="${esc(e.qRef)}" target="_blank" rel="noopener">${esc(e.qRef.slice(0,50))}</a>`:esc(e.qRef)):'—'}</span>
      <span>Next follow-up</span><span>${e.followUp&&e.followBy==='qt'?fmtDate(e.followUp)+(e.followNote?' · '+esc(e.followNote):''):'—'}</span>
      ${e.confirmedAt?`<span>Confirmed</span><span>${esc(fmtDT(e.confirmedAt))}</span>`:''}
      ${e.lostReason?`<span>Lost reason</span><span>${esc(e.lostReason)}</span>`:''}
    </div><h4 style="margin:16px 0 8px;font-size:13px">Remarks</h4>${remarksHTML(e)}`;
  }
  const items=[...(e.statusLog||[]).map(x=>({at:x.at,by:x.by,cls:'q',d:`${x.from?`${ST[x.from]?.label||x.from} → `:''}<b>${esc(ST[x.to]?.label||x.to)}</b>${x.note?' · '+esc(x.note):''}`})),
    ...(e.remarks||[]).map(x=>({at:x.at,by:x.by,cls:'a',d:`💬 ${esc(x.text)}`})),
    ...auditOf(l).filter(a=>a.enq===e.id&&!['status','remark'].includes(a.act)).map(a=>({at:a.at,by:a.by,cls:'',d:esc(a.detail)}))]
    .sort((a,b)=>String(b.at).localeCompare(String(a.at)));
  return items.length?`<div class="tl">${items.map(i=>`<div class="tl-i ${i.cls}"><div class="w">${esc(fmtDT(i.at))} · ${esc(staffName(i.by))}</div><div class="d">${i.d}</div></div>`).join('')}</div>`:'<div class="empty">No activity yet.</div>';
}
function remarksHTML(e){ const r=(e.remarks||[]).slice().reverse(); return r.length?`<div style="display:flex;flex-direction:column;gap:6px">${r.map(x=>`<div class="rmk"><div class="w">${esc(fmtDT(x.at))} · ${esc(staffName(x.by))} · ${x.who==='qt'?'Quotation Team':'Telecaller'}</div>${esc(x.text)}</div>`).join('')}</div>`:'<div class="muted small">No remarks yet.</div>'; }
function edRight(l,e){
  if(e.derived){
    return `<h4>📞 Telecaller Actions</h4><div class="ro">This WhatsApp / website lead has not been captured yet — no customer type, enquiry or status.</div>
      ${canCapture()?`<button class="btn blue" data-act="capture">📞 Capture this enquiry</button>`:''}`;
  }
  if(e.kind==='quotation'){
    if(canQuote()){
      const f=sel.form||(sel.form={status:e.status,qAssignee:e.qAssignee||'',sent:['sent','followup','confirmed'].includes(e.status)?'yes':'no',qSentAt:e.qSentAt||todayStr(),qAmount:e.qAmount||'',qRef:e.qRef||'',followUp:e.followBy==='qt'?e.followUp||'':'',followNote:e.followBy==='qt'?e.followNote||'':'',lostReason:e.lostReason||'',remark:''});
      const qt=quoteTeam();
      return `<h4>✈️ Quotation Team Actions</h4>
        <div class="actrow"><label>Assigned to</label><div style="display:flex;gap:6px;align-items:center">${seesAll()?`<select class="inp" data-f="qAssignee" style="flex:1"><option value="">Unassigned (queue)</option>${qt.map(m=>`<option value="${esc(m.email)}" ${f.qAssignee===m.email?'selected':''}>${esc(m.name)}</option>`).join('')}${f.qAssignee&&!qt.some(m=>m.email===f.qAssignee)?`<option value="${esc(f.qAssignee)}" selected>${esc(staffName(f.qAssignee))}</option>`:''}</select>`:`<b>${esc(staffName(f.qAssignee))}</b>${f.qAssignee!==myEmail?' <button class="btn sm outline" data-act="takeme">Assign to me</button>':''}`}</div></div>
        <div class="actrow"><label>Status</label><select class="inp" data-f="status">${Q_STATUSES.map(k=>`<option value="${k}" ${f.status===k?'selected':''}>${esc(ST[k].label)}</option>`).join('')}</select></div>
        <div class="actrow"><label>Quotation Sent :</label><div class="toggle"><button data-sent="yes" class="${f.sent==='yes'?'on':''}">Yes</button><button data-sent="no" class="${f.sent==='no'?'on':''}">No</button></div></div>
        ${f.sent==='yes'?`<div class="actrow"><label>Quotation Sent Date :</label><input type="date" class="inp" data-f="qSentAt" value="${esc(f.qSentAt)}" max="${todayStr()}"></div>
        <div class="actrow"><label>Amount</label><input class="inp" type="number" min="0" data-f="qAmount" placeholder="₹ total" value="${esc(f.qAmount)}"></div>
        <div class="actrow"><label>Quotation ref / link</label><input class="inp" data-f="qRef" placeholder="Q-1025 or a link" value="${esc(f.qRef)}"></div>`:''}
        ${f.status==='followup'||(f.sent==='yes'&&f.status!=='confirmed'&&f.status!=='lost')?`<div class="actrow"><label>Follow-up on</label><input type="date" class="inp" data-f="followUp" value="${esc(f.followUp)}" min="${todayStr()}"></div>`:''}
        ${f.status==='lost'?`<div class="actrow"><label>Reason</label><select class="inp" data-f="lostReason"><option value="">—</option>${list('lost').map(r=>`<option ${f.lostReason===r?'selected':''}>${esc(r)}</option>`).join('')}</select></div>`:''}
        <div class="actrow" style="align-items:flex-start"><label>Remarks :</label><textarea class="inp" data-f="remark" rows="2" placeholder="Add remarks...">${esc(f.remark)}</textarea></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn blue" data-act="senddocs">📤 Send quotation</button><button class="btn primary" data-act="qupdate">✓ Update</button><button class="btn outline" data-act="addfu">📅 Add Follow-up</button></div>
        ${(e.remarks||[]).length?`<div><div class="small b" style="margin:4px 0 6px">Latest remarks</div>${remarksHTML({remarks:(e.remarks||[]).slice(-3)})}</div>`:''}`;
    }
    return `<h4>📝 Quotation status</h4>
      <div class="ro">Updated by the Quotation Team.<div class="kvl" style="margin-top:8px"><span>Status</span><span>${pill(e.status)}</span><span>Assigned to</span><span>${esc(staffName(e.qAssignee))}</span><span>Sent on</span><span>${e.qSentAt?fmtDate(e.qSentAt):'—'}</span>${e.qAmount?`<span>Amount</span><span>${money(e.qAmount)}</span>`:''}</div></div>
      ${canEditTc(l)?`<div class="field"><label>Note for the Quotation Team</label><textarea data-f="remark" rows="2" placeholder="Customer called again — wants a sea-view room"></textarea></div><div style="text-align:right"><button class="btn primary" data-act="tcremark">💬 Add note</button></div>`:''}
      ${remarksHTML({remarks:(e.remarks||[]).slice(-3)})}`;
  }
  // info enquiry: the telecaller's own status
  if(!canEditTc(l)) return `<h4>📞 Telecaller Actions</h4><div class="ro">Handled by ${esc(staffName(owner(l)))}.<div style="margin-top:6px">${pill(e.status)}</div></div>`;
  const f=sel.form||(sel.form={status:e.status,shared:[...(e.shared||[])],followUp:e.followUp||addDays(todayStr(),1),followTime:e.followTime||'',followNote:e.followNote||'',lostReason:e.lostReason||'',remark:''});
  return `<h4>📞 Telecaller Actions</h4>
    <div class="field"><label>Shared</label><div class="chips" data-pick data-mode="multi" data-f="shared">${(e.asks||[]).map(k=>`<button type="button" class="chip ${f.shared.includes(k)?'on':''}" data-v="${k}">${esc(ASK[k]?.label||k)}</button>`).join('')}</div></div>
    <div class="field"><label>Status</label><div class="chips" data-pick data-mode="single" data-req="1" data-f="status">${[['shared','✅ Shared — done'],['callback','📞 Call back'],['lost','✖ Not interested']].map(([k,t])=>`<button type="button" class="chip ${f.status===k?'on':''}" data-v="${k}">${t}</button>`).join('')}</div></div>
    ${f.status==='callback'?`<div class="g2"><div class="field"><label>Call back on</label><input type="date" data-f="followUp" value="${esc(f.followUp)}"></div><div class="field"><label>Time</label><input type="time" data-f="followTime" value="${esc(f.followTime)}"></div></div><div class="field"><input data-f="followNote" placeholder="Reason" value="${esc(f.followNote)}"></div>`:''}
    ${f.status==='lost'?`<div class="field"><label>Reason</label><select data-f="lostReason"><option value="">—</option>${list('lost').map(r=>`<option ${f.lostReason===r?'selected':''}>${esc(r)}</option>`).join('')}</select></div>`:''}
    <div class="field"><label>Note</label><textarea data-f="remark" rows="2" placeholder="What was discussed"></textarea></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn primary" data-act="tcupdate">✓ Update</button></div>
    <div class="notice blue" style="margin-top:4px">📝 Customer now wants a price? <button class="btn sm outline" data-act="toquote">Request a quotation</button></div>`;
}
function wireDetail(box,l,e){
  if(sel.tab==='calc') wireCalc(box,l,e);
  box.querySelectorAll('[data-callst]').forEach(b=>b.onclick=async()=>{
    const k=b.dataset.callst; if(custOf(l).callSt===k) return;
    box.querySelectorAll('[data-callst]').forEach(x=>x.disabled=true);
    try{ await persist(l,{enqId:e.id,patch:{},cust:{callSt:k,callAt:new Date().toISOString(),callBy:myEmail}}); toast(`Call status: ${CST[k].label}`,'ok');
      sel.form=null; render(); if(['later','followback'].includes(k)) addFollowup(findLead(l.Id),findEnq(findLead(l.Id),e.id)); }
    catch(err){ toast('Could not save: '+err.message,'err'); box.querySelectorAll('[data-callst]').forEach(x=>x.disabled=false); }
  });
  const f=sel.form;
  box.querySelectorAll('[data-f]').forEach(el=>{
    if(el.classList.contains('chips')){ el.addEventListener('pick',()=>{ const on=[...el.querySelectorAll('.chip.on')].map(c=>c.dataset.v); f[el.dataset.f]=el.dataset.mode==='single'?(on[0]||''):on; sel.dirty=false; renderDetail(); sel.dirty=true; }); return; }
    el.addEventListener(el.tagName==='SELECT'||el.type==='date'?'change':'input',()=>{
      if(f) f[el.dataset.f]=el.value; sel.dirty=true;
      if(el.dataset.f==='status'){ if(['sent','followup','confirmed'].includes(el.value)) f.sent='yes'; if(['pending','in_progress'].includes(el.value)) f.sent='no'; sel.dirty=false; renderDetail(); sel.dirty=true; }
    });
  });
  box.querySelectorAll('[data-sent]').forEach(b=>b.onclick=()=>{ f.sent=b.dataset.sent; if(f.sent==='yes'&&OPEN_Q.includes(f.status)) f.status='sent'; if(f.sent==='no'&&['sent','followup'].includes(f.status)) f.status='in_progress'; sel.dirty=false; renderDetail(); sel.dirty=true; });
  box.querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>detailAction(b.dataset.act,l,e,b));
  const ef=box.querySelector('#enqFileIn'); if(ef) ef.onchange=async()=>{ const fs=[...ef.files]; ef.value=''; if(!fs.length) return;
    try{ const n=await attachEnqFiles(l,e,fs); if(n){ toast(`${n} document${n>1?'s':''} attached`,'ok'); render(); } }catch(err){ toast('Not attached: '+err.message,'err'); render(); } };
  const eo=box.querySelector('#edOwner'); if(eo) eo.onchange=async()=>{ eo.disabled=true;
    try{ await persist(l,{enqId:e.id,patch:{},owner:eo.value}); toast(eo.value?`Assigned to ${staffName(eo.value)}`:'Unassigned','ok'); render(); }
    catch(err){ toast('Could not assign: '+err.message,'err'); eo.disabled=false; } };
}
async function detailAction(act,l,e,btn){
  const f=sel.form||{};
  const run=async(fn,okMsg)=>{ btn.disabled=true; try{ await fn(); sel.dirty=false; sel.form=null; toast(okMsg,'ok'); render(); }catch(err){ toast('Could not save: '+err.message,'err'); btn.disabled=false; } };
  if(act==='chat') return openInbox(l.Id);
  if(act==='senddocs') return openSendDocs(l,e,e.calc?.total?{calc:e.calc}:{});
  if(act==='sendmsg') return openSendMessage(l,e);
  if(act==='email') return openEmail(l,e);
  if(act==='fileview') return viewEnqFile(btn.dataset.key);
  if(act==='fileremove') return removeEnqFile(l,e,btn.dataset.key,btn);
  if(act==='capture'||act==='toquote'){ if(sel.dirty&&!confirm('Discard the changes you have not saved?')) return; const id=sel.enqId; sel.dirty=false; if(sel.where==='drawer') closeDrawer(); sel=null; startWizard({leadId:l.Id,enqId:id}); go('newenq'); return; }
  if(act==='editcust') return editCustomer(l);
  if(act==='editreq') return editRequirements(l,e);
  if(act==='takeme') return run(()=>persist(l,{enqId:e.id,patch:{qAssignee:myEmail,qPickedAt:new Date().toISOString(),...(e.status==='pending'?{status:'in_progress'}:{})}}),'Assigned to you');
  if(act==='addfu') return addFollowup(l,e);
  if(act==='qupdate'){
    const p={status:f.status};
    if(seesAll()) p.qAssignee=f.qAssignee||'';
    if(f.sent==='yes'){ p.qSentAt=f.qSentAt||todayStr(); p.qAmount=Number(f.qAmount)||0; p.qRef=String(f.qRef||'').trim(); }
    else if(!['sent','followup','confirmed'].includes(f.status)) p.qSentAt='';
    if(f.followUp&&!['confirmed','lost'].includes(f.status)){ p.followUp=f.followUp; p.followBy='qt'; }
    if(f.status==='lost') p.lostReason=f.lostReason||'';
    if(String(f.remark||'').trim()) p._remark={text:f.remark.trim(),who:'qt'};
    if(p.qSentAt&&p.qSentAt>todayStr()){ toast('The sent date cannot be in the future','err'); return; }
    return run(()=>persist(l,{enqId:e.id,patch:p}),'Quotation updated');
  }
  if(act==='tcremark'){ const t=String(box_val('remark')).trim(); if(!t) return toast('Write a note first','err'); return run(()=>persist(l,{enqId:e.id,patch:{_remark:{text:t,who:'tc'}}}),'Note added'); }
  if(act==='tcupdate'){
    const p={status:f.status,shared:f.shared};
    if(f.status==='callback'){ if(!f.followUp) return toast('Choose the call-back date','err'); p.followUp=f.followUp; p.followTime=f.followTime; p.followNote=f.followNote; p.followBy='tc'; }
    if(f.status==='lost') p.lostReason=f.lostReason;
    if(String(f.remark||'').trim()) p._remark={text:f.remark.trim(),who:'tc'};
    return run(()=>persist(l,{enqId:e.id,patch:p,claim:true}),'Enquiry updated');
  }
}
function box_val(k){ return detailBox().querySelector(`[data-f="${k}"]`)?.value||''; }
function modal(html){ $('modalRoot').innerHTML=`<div class="modal-bg"><div class="modal">${html}</div></div>`; $('modalRoot').querySelectorAll('[data-close]').forEach(b=>b.onclick=closeModal); $('modalRoot').firstChild.onclick=ev=>{ if(ev.target===ev.currentTarget) closeModal(); }; }
function closeModal(){ $('modalRoot').innerHTML=''; }
function addFollowup(l,e){
  modal(`<div class="modal-h"><h3>📅 Add follow-up</h3><button class="xbtn" data-close>✕</button></div><div class="modal-b">
    <div class="g2"><div class="field"><label>Follow up on</label><input type="date" id="fuD" value="${esc(addDays(todayStr(),1))}" min="${todayStr()}"></div><div class="field"><label>Time</label><input type="time" id="fuT" value="10:00"></div></div>
    <div class="field"><label>Note</label><input id="fuN" placeholder="Check if the customer reviewed the quotation"></div>
    <p class="muted small">The status becomes “Follow-up Required”. ${esc(staffName(e.qAssignee||myEmail))} gets a phone / desktop reminder and an email on the day.</p>
  </div><div class="modal-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="fuGo">Save follow-up</button></div>`);
  $('fuGo').onclick=async()=>{ const d=$('fuD').value; if(!d) return toast('Choose a date','err'); $('fuGo').disabled=true;
    try{ await persist(l,{enqId:e.id,patch:{status:'followup',followUp:d,followTime:$('fuT').value,followNote:$('fuN').value.trim(),followBy:'qt',...(!e.qAssignee&&isQT(myEmail)?{qAssignee:myEmail}:{})}}); closeModal(); sel.dirty=false; sel.form=null; toast('Follow-up added','ok'); render(); }
    catch(err){ toast('Could not save: '+err.message,'err'); $('fuGo').disabled=false; } };
}
function editCustomer(l){
  const c=custOf(l);
  modal(`<div class="modal-h"><h3>✏️ Customer details</h3><button class="xbtn" data-close>✕</button></div><div class="modal-b">
    <div class="field"><label>Customer type</label><div class="chips" data-pick data-mode="single" data-req="1" id="ecType">${['B2B','B2C'].map(t=>`<button type="button" class="chip ${c.type===t?'on':''}" data-v="${t}">${t}</button>`).join('')}</div></div>
    <div class="g2"><div class="field"><label>Name</label><input id="ecName" value="${esc(l.Name||'')}"></div><div class="field"><label>Agency</label><input id="ecAgency" value="${esc(c.agency)}"></div></div>
    <div class="g2"><div class="field"><label>Email</label><input id="ecEmail" value="${esc(c.email)}"></div><div class="field"><label>City</label><input id="ecCity" value="${esc(c.city)}"></div></div>
    <div class="field"><label>Lead source</label><select id="ecSource"><option value="">—</option>${list('sources').map(s=>`<option ${c.source===s?'selected':''}>${esc(s)}</option>`).join('')}</select></div>
  </div><div class="modal-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ecGo">Save</button></div>`);
  $('ecGo').onclick=async()=>{ const type=$('ecType').querySelector('.chip.on')?.dataset.v||c.type; $('ecGo').disabled=true;
    try{ await persist(l,{enqId:active(l).id,patch:{},cust:{type,agency:type==='B2B'?$('ecAgency').value.trim():'',email:$('ecEmail').value.trim(),city:$('ecCity').value.trim(),source:$('ecSource').value},name:$('ecName').value}); closeModal(); toast('Customer saved','ok'); render(); }
    catch(err){ toast('Could not save: '+err.message,'err'); $('ecGo').disabled=false; } };
}
function editRequirements(l,e){
  const r={...blankReq(),...pick(e,['adults','children','childAges','islands','resort','travelDate','flexible','nights','rooms','meal','extras','budget','reqNote'])};
  const ch=(id,opts,val,mode)=>`<div class="chips" data-pick data-mode="${mode}" id="${id}">${opts.map(o=>`<button type="button" class="chip ${(Array.isArray(val)?val:[val]).includes(o)?'on':''}" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
  modal(`<div class="modal-h"><h3>✏️ Travel requirements</h3><button class="xbtn" data-close>✕</button></div><div class="modal-b">
    <div class="g3"><div class="field"><label>Adults</label><input type="number" min="1" id="erA" value="${r.adults}"></div><div class="field"><label>Children</label><input type="number" min="0" id="erC" value="${r.children}"></div><div class="field"><label>Ages</label><input id="erCA" value="${esc(r.childAges)}"></div></div>
    <div class="field"><label>Island</label>${ch('erI',list('islands'),r.islands,'multi')}</div>
    <div class="field"><label>Resort category</label>${ch('erR',list('resorts'),r.resort,'single')}</div>
    <div class="g3"><div class="field"><label>Travel date</label><input type="date" id="erD" value="${esc(r.travelDate)}"></div><div class="field"><label>Nights</label><input type="number" min="1" id="erN" value="${r.nights}"></div><div class="field"><label>Rooms</label><input type="number" min="1" id="erRo" value="${r.rooms}"></div></div>
    <div class="field"><label>Meal plan</label>${ch('erM',list('meals'),r.meal,'single')}</div>
    <div class="field"><label>Other requirements</label>${ch('erX',list('extras'),r.extras,'multi')}</div>
    <div class="g2"><div class="field"><label>Budget</label><input id="erB" value="${esc(r.budget)}"></div><div class="field"><label>Special requests</label><input id="erQ" value="${esc(r.reqNote)}"></div></div>
  </div><div class="modal-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="erGo">Save</button></div>`);
  const on=id=>[...$(id).querySelectorAll('.chip.on')].map(c=>c.dataset.v);
  $('erGo').onclick=async()=>{ $('erGo').disabled=true;
    const p={adults:Number($('erA').value)||0,children:Number($('erC').value)||0,childAges:$('erCA').value.trim(),islands:on('erI'),resort:on('erR')[0]||'',travelDate:$('erD').value,nights:Number($('erN').value)||0,rooms:Number($('erRo').value)||0,meal:on('erM')[0]||'',extras:on('erX'),budget:$('erB').value.trim(),reqNote:$('erQ').value.trim()};
    try{ await persist(l,{enqId:e.id,patch:p}); closeModal(); toast('Requirements saved — the Quotation Team sees the change in the history','ok'); render(); }
    catch(err){ toast('Could not save: '+err.message,'err'); $('erGo').disabled=false; } };
}

/* ═════════ Dashboard ═════════ */
function barsHTML(obj,{order,go,total}={}){
  const ent=(order||Object.keys(obj).sort((a,b)=>obj[b]-obj[a])).map(k=>[k,obj[k]||0]).filter(([,v])=>v||order);
  const max=Math.max(1,...ent.map(([,v])=>v));
  return ent.length?ent.map(([k,v])=>`<div class="bar" ${go?`data-go="${go}"`:''} style="${go?'cursor:pointer':''}"><span>${esc(k)}</span><div class="track"><div class="fill" style="width:${v/max*100}%"></div></div><span class="num">${v}</span></div>`).join(''):'<div class="empty">Nothing yet</div>';
}
function countBy(arr,fn){ const o={}; arr.forEach(x=>{ const ks=[].concat(fn(x)).filter(Boolean); ks.forEach(k=>o[k]=(o[k]||0)+1); }); return o; }
function renderDashboard(rows){
  const h=new Date().getHours();
  const me=team().find(m=>m.email===myEmail);
  $('hello').textContent=`${h<12?'Good morning':h<17?'Good afternoon':'Good evening'}${me&&!isOwner()?', '+me.name.split(' ')[0]:''}`;
  $('helloSub').textContent=`${periodLabel(period.dashboard)} · ${roleLabel()}${seesAll()?' — whole team':' — your enquiries'}`;
  const rg=periodRange(period.dashboard);
  const cap=rows.filter(r=>!r.e.derived&&inRange(r.e.createdAt,rg));
  const quotes=rows.filter(r=>r.e.kind==='quotation');
  const k=(cls,ic,l,v,s,go)=>`<button class="kpi ${cls}" ${go?`data-go="${go}"`:''}><span class="ci">${ic}</span><span><div class="l">${l}</div><div class="v">${v}</div>${s?`<div class="s">${s}</div>`:''}</span></button>`;
  const fresh=rows.filter(r=>r.e.derived&&inRange(r.e.createdAt,rg)).length;
  $('dashKpis').innerHTML=[
    k('k-blue','📞','Enquiries captured',cap.length,`${cap.filter(r=>custOf(r.l).type==='B2B').length} B2B · ${cap.filter(r=>custOf(r.l).type==='B2C').length} B2C`,'enquiries'),
    k('k-teal','📘','Info shared',cap.filter(r=>r.e.kind==='info').length,'Rates · brochure · itinerary','enquiries'),
    k('k-violet','📝','Quotations requested',cap.filter(r=>r.e.kind==='quotation').length,'',canQuote()?'quotation':'enquiries'),
    k('k-green','📤','Quotations sent',quotes.filter(r=>r.e.qSentAt&&inRange(r.e.qSentAt,rg)).length,'',canQuote()?'quotation':'enquiries'),
    k('k-slate','✅','Confirmed / Booked',quotes.filter(r=>r.e.status==='confirmed'&&inRange(r.e.confirmedAt,rg)).length,'',canQuote()?'quotation':'enquiries'),
    ...(fresh?[k('k-amber','💬','WhatsApp leads to capture',fresh,'Not captured yet','enquiries')]:[]),
  ].join('');
  $('dashQuote').innerHTML=barsHTML(countBy(quotes.filter(r=>!['confirmed','lost'].includes(r.e.status)||inRange(r.e.statusLog.slice(-1)[0]?.at,rg)),r=>ST[r.e.status].label),{order:Q_STATUSES.map(s=>ST[s].label),go:canQuote()?'quotation':''});
  $('dashTypes').innerHTML=barsHTML(countBy(cap,r=>r.e.kind==='quotation'?['Quotation',...r.e.asks.map(a=>ASK[a]?.label)]:r.e.asks.map(a=>ASK[a]?.label)));
  $('dashIslands').innerHTML=barsHTML(countBy(cap.filter(r=>r.e.kind==='quotation'),r=>r.e.islands.length?r.e.islands:['Not decided']));
  const tcs=countBy(cap,r=>staffName(owner(r.l)));
  $('dashTcSub').textContent=periodLabel(period.dashboard);
  $('dashTc').innerHTML=Object.keys(tcs).length?`<table><thead><tr><th>Telecaller</th><th class="num">Enquiries</th><th class="num">Quotations</th><th class="num">Confirmed</th></tr></thead><tbody>${Object.keys(tcs).sort((a,b)=>tcs[b]-tcs[a]).map(n=>{ const mine=cap.filter(r=>staffName(owner(r.l))===n); return `<tr><td>${esc(n)}</td><td class="num">${mine.length}</td><td class="num">${mine.filter(r=>r.e.kind==='quotation').length}</td><td class="num">${mine.filter(r=>r.e.status==='confirmed').length}</td></tr>`; }).join('')}</tbody></table>`:'<div class="empty">No enquiries captured in this period</div>';
  const due=rows.filter(r=>['over','today'].includes(fuState(r.e))).sort((a,b)=>a.e.followUp<b.e.followUp?-1:1);
  $('dashFu').innerHTML=due.length?due.slice(0,6).map(miniRow).join(''):'<div class="empty">✅ Nothing due today</div>';
  const recent=rows.filter(r=>!r.e.derived).sort((a,b)=>String(b.e.createdAt).localeCompare(String(a.e.createdAt))).slice(0,6);
  $('dashRecent').innerHTML=recent.length?recent.map(miniRow).join(''):`<div class="empty"><div class="e">📞</div>No enquiries yet.${canCapture()?'<br><br><button class="btn blue" data-go="newenq">Capture the first one</button>':''}</div>`;
}
function miniRow({l,e}){
  const fs=fuState(e);
  return `<div class="cust" style="padding:8px 0;border-bottom:1px solid var(--line);cursor:pointer" data-open="${l.Id}" data-enq="${esc(e.id)}"><span class="av">${esc(initials(nameOf(l)))}</span><div style="flex:1;min-width:0"><b>${esc(nameOf(l))}</b><div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(typeLabel(e))} · ${travelText(e)}</div></div><div style="text-align:right">${pill(e.status)}<div class="small ${fs==='over'?'':'muted'}" style="${fs==='over'?'color:var(--red);font-weight:700':''}">${fs?(fs==='over'?'Overdue ':'Today ')+fmtShort(e.followUp):fmtShort(e.createdAt)}</div></div></div>`;
}

/* ═════════ Enquiries (all) ═════════ */
function enqMatches(r){
  const {l,e}=r, c=custOf(l);
  if(filt.type==='quotation'&&e.kind!=='quotation') return false;
  if(filt.type==='derived'&&!e.derived) return false;
  if(filt.type==='basic'&&(e.kind!=='info'||e.derived)) return false;
  if(filt.type&&!['quotation','derived','basic'].includes(filt.type)&&!(e.asks||[]).includes(filt.type)) return false;
  if(!filt.type&&e.derived&&!filt.q&&!filt.call) return false;     // WhatsApp leads not captured: under their own chip
  if(filt.status&&e.status!==filt.status) return false;
  if(filt.call&&!callIs(l,e,filt.call)) return false;
  if(filt.cust&&c.type!==filt.cust) return false;
  if(filt.staff.length&&!filt.staff.some(x=>x==='__none'?!owner(l):(owner(l)===x||(e.kind==='quotation'&&e.qAssignee===x)))) return false;
  if(filt.qt&&(e.kind!=='quotation'||(filt.qt==='__none'?!!e.qAssignee:e.qAssignee!==filt.qt))) return false;
  if(filt.source&&(e.source||c.source)!==filt.source) return false;
  if(filt.q){ const hay=[nameOf(l),l.Phone,c.agency,c.email,enqCode(l,e),islandText(e),typeLabel(e)].join(' ').toLowerCase(); if(!hay.includes(filt.q)&&!digits(l.Phone).includes(digits(filt.q)||'@')) return false; }
  return true;
}
// Call status filter: "Not Interested" also takes enquiries closed as not interested, "Call Later" the call-backs.
function callIs(l,e,k){ const cs=custOf(l).callSt; if(k==='notint') return cs==='notint'||e.status==='lost'; if(k==='later') return cs==='later'||e.status==='callback'; return cs===k; }
function callPill(c){ const x=CST[c.callSt]; return x?`<span class="pill ${['dna','busy','notint'].includes(x.key)?'gray':'violet'} callpill">${x.icon} ${esc(x.label)}</span>`:''; }
// 👥 Staff filter: any number of team members (their customers and the quotations given to them).
function staffBtnText(){ const f=filt.staff; if(!f.length) return '👥 All staff'; if(f.length===1) return '👥 '+(f[0]==='__none'?'Not assigned':staffName(f[0])); return `👥 ${f.length} staff`; }
function renderStaffPop(){
  const pop=$('fStaffPop'); if(!pop) return;
  const r=m=>{ const ro=roleOf(m.email); return isOwner(m.email)?'Admin':ro==='qt'?'Quotation Team':ro==='both'?'Telecaller · Quotation':'Telecaller'; };
  pop.innerHTML=`<label class="mrow"><input type="checkbox" data-staff="" ${filt.staff.length?'':'checked'}> <b>All staff</b></label>
    ${team().map(m=>`<label class="mrow"><input type="checkbox" data-staff="${esc(m.email)}" ${filt.staff.includes(m.email)?'checked':''}> ${esc(m.name)} <span class="small muted">${r(m)}</span></label>`).join('')}
    <label class="mrow"><input type="checkbox" data-staff="__none" ${filt.staff.includes('__none')?'checked':''}> <i>Not assigned</i></label>
    <div class="mfoot"><button type="button" class="btn sm" data-staffdone>Done</button></div>`;
  pop.querySelectorAll('[data-staff]').forEach(cb=>cb.onchange=()=>{ const v=cb.dataset.staff;
    filt.staff=!v?[]:cb.checked?[...new Set([...filt.staff,v])]:filt.staff.filter(x=>x!==v);
    enqShown=80; renderStaffPop(); render(); });
  pop.querySelector('[data-staffdone]').onclick=()=>pop.classList.add('hidden');
}
function renderEnquiries(rows){
  const rg=periodRange(period.enquiries);
  const inP=rows.filter(r=>period.enquiries==='all'||inRange(r.e.createdAt,rg));
  const cnt=k=>inP.filter(r=>k==='quotation'?r.e.kind==='quotation':k==='derived'?r.e.derived:k==='basic'?r.e.kind==='info'&&!r.e.derived:(r.e.asks||[]).includes(k)).length;
  $('enqTypes').innerHTML=[['','All',inP.filter(r=>!r.e.derived).length],['quotation','🏝️ Package Enquiry',cnt('quotation')],['basic','ℹ️ Basic Enquiry',cnt('basic')],...ASKS.map(a=>[a.key,`${a.icon} ${a.label}`,cnt(a.key)]),['derived','💬 To capture (WhatsApp / imported)',cnt('derived')]]
    .map(([k,t,n])=>`<button class="chip ${filt.type===k?'on':''}" data-type="${k}">${t} <span class="c">${n}</span></button>`).join('');
  $('enqTypes').querySelectorAll('[data-type]').forEach(b=>b.onclick=()=>{ filt.type=b.dataset.type; enqShown=80; render(); });
  fillSelect('fStatus',[['','All status'],...STATUSES.map(s=>[s.key,s.label])],filt.status);
  $('fStaffBtn').textContent=staffBtnText(); $('fStaffBtn').classList.toggle('on',!!filt.staff.length);
  fillSelect('fQt',[['','All quotation team'],...quoteTeam().map(m=>[m.email,'📝 '+m.name]),['__none','📝 Not assigned (queue)']],filt.qt);
  const cn=k=>inP.filter(r=>callIs(r.l,r.e,k)).length;
  $('enqCalls').innerHTML=`<span class="small muted b">📞 Call status</span>`+CALL_ST.map(x=>`<button class="chip ${filt.call===x.key?'on':''}" data-call="${x.key}">${x.icon} ${esc(x.label)} <span class="c">${cn(x.key)}</span></button>`).join('');
  $('enqCalls').querySelectorAll('[data-call]').forEach(b=>b.onclick=()=>{ filt.call=filt.call===b.dataset.call?'':b.dataset.call; enqShown=80; render(); });
  fillSelect('fSource',[['','All sources'],...list('sources').map(s=>[s,s])],filt.source);
  $('fStaff').classList.toggle('hidden',!seesAll()&&!isQT(myEmail));
  $('fQt').classList.toggle('hidden',!seesAll()&&isTC(myEmail));
  const out=inP.filter(enqMatches).sort((a,b)=>String(b.e.createdAt||b.l.Date||'').localeCompare(String(a.e.createdAt||a.l.Date||'')));
  $('enqCount').textContent=`${out.length} enquir${out.length===1?'y':'ies'}`;
  const show=out.slice(0,enqShown);
  const ca=canAssign();
  $('ckHead').classList.toggle('hidden',!ca);
  [...picked].forEach(id=>{ const l=findLead(id); if(!l||!visible(l)) picked.delete(id); });
  $('bulkBar').classList.toggle('hidden',!ca||!picked.size);
  if(ca&&picked.size){ $('bulkN').textContent=`${picked.size} customer${picked.size>1?'s':''} selected`; fillSelect('bulkWho',[['','— choose —'],['__share','Share equally between telecallers'],...team().filter(m=>isTC(m.email)).map(m=>[m.email,m.name]),['__none','Nobody (unassigned)']],$('bulkWho').value||''); }
  const shownIds=[...new Set(show.map(r=>Number(r.l.Id)))];
  $('ckAll').checked=ca&&shownIds.length>0&&shownIds.every(id=>picked.has(id));
  $('enqBody').innerHTML=show.length?show.map(({l,e})=>{ const c=custOf(l); return `<tr class="click ${picked.has(Number(l.Id))?'sel':''}" data-open="${l.Id}" data-enq="${esc(e.id)}">
    ${ca?`<td class="ck"><input type="checkbox" data-ck="${l.Id}" ${picked.has(Number(l.Id))?'checked':''}></td>`:''}<td class="nowrap b">#${esc(enqCode(l,e))}</td><td><div class="cust"><span class="av">${esc(initials(nameOf(l)))}</span><div><b>${esc(nameOf(l))}</b><span class="small muted">${esc(phoneOf(l))}</span></div></div></td>
    <td>${c.type?`<span class="pill ${c.type==='B2B'?'blue':'violet'}">${c.type}</span>`:'<span class="muted">—</span>'}</td><td>${esc(c.agency||'—')}</td>
    <td>${esc(typeLabel(e))}</td><td>${travelText(e)}</td><td>${pill(e.status)}${c.callSt?`<div style="margin-top:3px">${callPill(c)}</div>`:''}</td><td class="nowrap">${esc(staffName(owner(l)))}</td>
    <td class="nowrap">${e.kind==='quotation'?esc(staffName(e.qAssignee)):'<span class="muted">—</span>'}</td><td class="nowrap small muted">${esc(fmtShort(e.createdAt))}</td></tr>`; }).join('')
    :`<tr><td colspan="11"><div class="empty"><div class="e">📋</div>No enquiries match.</div></td></tr>`;
  $('enqCards').innerHTML=show.map(({l,e})=>{ const c=custOf(l); return `<div class="mcard" data-open="${l.Id}" data-enq="${esc(e.id)}"><div class="t"><span class="av">${esc(initials(nameOf(l)))}</span><div style="flex:1"><b>${esc(nameOf(l))}</b><div class="small muted">#${esc(enqCode(l,e))} · ${esc(phoneOf(l))}</div></div>${pill(e.status)}</div>
    <div class="m">${c.type?`<span class="pill ${c.type==='B2B'?'blue':'violet'}">${c.type}</span>`:''}${c.agency?`<span class="small">${esc(c.agency)}</span>`:''}<span class="small b">${esc(typeLabel(e))}</span></div><div class="small">${travelText(e)}</div></div>`; }).join('')||'<div class="empty">No enquiries match.</div>';
  $('btnMoreEnq').classList.toggle('hidden',out.length<=enqShown);
}
function fillSelect(id,opts,val){ const el=$(id); const html=opts.map(([v,t])=>`<option value="${esc(v)}" ${String(v)===String(val)?'selected':''}>${esc(t)}</option>`).join(''); if(el._h!==html){ el.innerHTML=html; el._h=html; } el.value=val; }

/* ═════════ 📝 Quotation Team — Enquiry Management ═════════ */
function quoteRows(rows){ return rows.filter(r=>r.e.kind==='quotation'); }
function qMatches(r,{ignoreStatus}={}){
  const {l,e}=r;
  const d=localDay(parseDate(e.submittedAt||e.createdAt)||new Date());
  const openNow=OPEN_Q.includes(e.status)||e.status==='followup';
  if(!openNow&&((qf.from&&d<qf.from)||(qf.to&&d>qf.to))) return false;   // open ones always show
  if(!ignoreStatus&&qf.status&&e.status!==qf.status) return false;
  if(qf.who==='mine'&&!(e.qAssignee===myEmail||!e.qAssignee)) return false;
  if(qf.who==='me'&&e.qAssignee!==myEmail) return false;
  if(qf.who==='__none'&&e.qAssignee) return false;
  if(qf.who&&!['mine','me','__none'].includes(qf.who)&&e.qAssignee!==qf.who) return false;
  if(qf.q){ const c=custOf(l); const hay=[nameOf(l),l.Phone,c.agency,enqCode(l,e),islandText(e)].join(' ').toLowerCase(); if(!hay.includes(qf.q)) return false; }
  return true;
}
function renderQuotation(rows){
  const all=quoteRows(rows);
  fillSelect('qStatus',[['','All Status'],...Q_STATUSES.map(k=>[k,ST[k].label])],qf.status);
  fillSelect('qWho',[...(seesAll()?[['','Whole team']]:[]),['mine','Mine + unassigned'],['me','Assigned to me'],['__none','Unassigned'],...(seesAll()?quoteTeam().map(m=>[m.email,m.name]):[])],qf.who);
  const base=all.filter(r=>qMatches(r,{ignoreStatus:true}));
  const n=k=>base.filter(r=>r.e.status===k).length;
  const k=(cls,ic,l,key)=>`<button class="kpi ${cls} ${qf.status===key?'on':''}" data-qs="${key}"><span class="ci">${ic}</span><span><div class="l">${l}</div><div class="v">${n(key)}</div></span></button>`;
  $('qKpis').innerHTML=k('k-blue','📄','Quotation Pending','pending')+k('k-sky','⚙️','In Progress','in_progress')+k('k-green','📤','Quotation Sent','sent')+k('k-amber','⏰','Follow-up Required','followup')+k('k-slate','✔️','Confirmed / Booked','confirmed');
  $('qKpis').querySelectorAll('[data-qs]').forEach(b=>b.onclick=()=>{ qf.status=qf.status===b.dataset.qs?'':b.dataset.qs; render(); });
  const ord={pending:0,in_progress:1,followup:2,sent:3,confirmed:4,lost:5};
  const out=base.filter(r=>!qf.status||r.e.status===qf.status).sort((a,b)=>(ord[a.e.status]-ord[b.e.status])||String(a.e.submittedAt||'').localeCompare(String(b.e.submittedAt||'')));
  $('qBody').innerHTML=out.length?out.map(({l,e},i)=>`<tr class="click ${sel&&sel.enqId===e.id&&sel.where==='inline'?'sel':''}" data-open="${l.Id}" data-enq="${esc(e.id)}" data-where="inline">
    <td>${i+1}</td><td><b>${esc(nameOf(l))}</b>${OPEN_Q.includes(e.status)?`<div class="small ${hoursBetween(e.submittedAt,new Date())>24?'':'muted'}" style="${hoursBetween(e.submittedAt,new Date())>24?'color:var(--red);font-weight:600':''}">waiting ${ago(e.submittedAt)}</div>`:''}</td>
    <td>${esc(custOf(l).agency||(custOf(l).type==='B2C'?'Direct (B2C)':'—'))}</td><td>Quotation</td><td>${travelText(e)}</td><td>${pill(e.status)}</td>
    <td class="nowrap">${e.qAssignee?esc(staffName(e.qAssignee)):'<span class="pill gray">Unassigned</span>'}</td><td>${e.qSentAt?fmtDate(e.qSentAt):'-'}</td>
    <td><button class="view-btn">View ⌄</button></td></tr>`).join('')
    :`<tr><td colspan="9"><div class="empty"><div class="e">📝</div>No quotation requests here.${qf.who==='mine'||qf.who==='me'?' Requests given to you show here as soon as a telecaller submits them.':''}</div></td></tr>`;
  $('qCards').innerHTML=out.map(({l,e})=>`<div class="mcard" data-open="${l.Id}" data-enq="${esc(e.id)}" data-where="drawer"><div class="t"><span class="av">${esc(initials(nameOf(l)))}</span><div style="flex:1"><b>${esc(nameOf(l))}</b><div class="small muted">${esc(custOf(l).agency||'')} · #${esc(enqCode(l,e))}</div></div>${pill(e.status)}</div><div class="small">${travelText(e)}</div><div class="m small muted">${esc(staffName(e.qAssignee))}${e.qSentAt?' · sent '+fmtDate(e.qSentAt):''}</div></div>`).join('')||'<div class="empty">No quotation requests here.</div>';
  if(!sel||sel.where!=='inline') $('qDetail').innerHTML=sel?'':`<div class="ro" style="text-align:center">Pick an enquiry above and press <b>View</b> to update its quotation.</div>`;
}

/* ═════════ 🗂️ Quotation Queue ═════════ */
function renderQueue(rows){
  const showSent=$('queueSent').checked, wk=addDays(todayStr(),-7);
  const q=quoteRows(rows).filter(r=>OPEN_Q.includes(r.e.status)||(showSent&&r.e.status==='sent'&&(r.e.qSentAt||'')>=wk)).sort((a,b)=>String(a.e.submittedAt||'').localeCompare(String(b.e.submittedAt||'')));
  const card=({l,e})=>{ const h=hoursBetween(e.submittedAt,new Date())||0; const c=custOf(l);
    return `<div class="qc ${OPEN_Q.includes(e.status)?(h>24?'late':h>4?'warm':''):''}"><div class="nm"><span>${esc(nameOf(l))}<div class="small muted" style="font-weight:500">${esc(c.agency||c.type||'')} · #${esc(enqCode(l,e))}</div></span>${pill(e.status)}</div>
      <div class="tr">${travelText(e)}</div><div class="small muted">${esc(e.resort||'')}${e.meal?' · '+esc(e.meal):''}${e.travelDate?' · '+fmtShort(e.travelDate):''}</div>
      <div class="ft"><span>⏱ ${OPEN_Q.includes(e.status)?'waiting '+ago(e.submittedAt):'sent '+fmtShort(e.qSentAt)} · by ${esc(staffName(owner(l)))}</span></div>
      <div class="acts">${!e.qAssignee&&isQT(myEmail)?`<button class="btn sm blue" data-qpick="${l.Id}|${esc(e.id)}">✋ Pick up</button>`:''}${e.qAssignee===myEmail&&e.status==='pending'?`<button class="btn sm" data-qstart="${l.Id}|${esc(e.id)}">⚙️ Start</button>`:''}<button class="btn sm outline" data-open="${l.Id}" data-enq="${esc(e.id)}" data-where="drawer">View</button></div></div>`; };
  const col=(title,items,ic)=>`<div class="qcol"><div class="qcol-h">${ic} ${esc(title)}<span class="c">${items.length}</span></div><div class="qcol-b">${items.map(card).join('')||'<div class="muted small" style="padding:8px">Nothing here 🎉</div>'}</div></div>`;
  let cols;
  if(seesAll()){
    const qt=quoteTeam();
    cols=col('Unassigned',q.filter(r=>!r.e.qAssignee),'📥')+qt.map(m=>col(m.name,q.filter(r=>r.e.qAssignee===m.email),'👤')).join('');
    const others=q.filter(r=>r.e.qAssignee&&!qt.some(m=>m.email===r.e.qAssignee));
    if(others.length) cols+=col('Others',others,'👥');
    $('queueSub').textContent=qt.length?'Every open quotation request, by who is working on it — oldest first':'No Quotation Team set yet — choose who is in it in Settings → Team roles';
  }else{
    const mine=q.filter(r=>r.e.qAssignee===myEmail);
    cols=col('Waiting to be picked up',q.filter(r=>!r.e.qAssignee),'📥')+col('My queue — Pending',mine.filter(r=>r.e.status==='pending'),'📄')+col('My queue — In progress',mine.filter(r=>r.e.status==='in_progress'),'⚙️')+(showSent?col('Sent this week',mine.filter(r=>r.e.status==='sent'),'📤'):'');
  }
  $('qboard').innerHTML=cols;
  const act=async(v,patch,msg)=>{ const [id,eid]=v.split('|'); const l=findLead(id); if(!l) return; try{ await persist(l,{enqId:eid,patch}); toast(msg,'ok'); render(); }catch(err){ toast('Could not save: '+err.message,'err'); } };
  $('qboard').querySelectorAll('[data-qpick]').forEach(b=>b.onclick=()=>{ b.disabled=true; act(b.dataset.qpick,{qAssignee:myEmail,qPickedAt:new Date().toISOString(),status:'in_progress'},'Picked up — it is in your queue'); });
  $('qboard').querySelectorAll('[data-qstart]').forEach(b=>b.onclick=()=>{ b.disabled=true; act(b.dataset.qstart,{status:'in_progress'},'Marked In Progress'); });
}

/* ═════════ ⏰ Follow-ups & call-backs ═════════ */
function renderFollowups(rows){
  fillSelect('fuWho',[['mine','Mine'],...(seesAll()||isQT(myEmail)?[['','Everyone I can see']]:[])],$('fuWho').value||'mine');
  const who=$('fuWho').value;
  const fu=rows.filter(r=>fuState(r.e)&&(!who||responsible(r.l,r.e)===myEmail||(seesAll()&&!responsible(r.l,r.e)))).sort((a,b)=>a.e.followUp<b.e.followUp?-1:1);
  const grp=(t,arr,cls)=>arr.length?`<div class="fu-group"><h4>${t} · ${arr.length}</h4><div class="fu-list">${arr.map(({l,e})=>`<div class="fu ${cls}">
    <div class="h"><div><b>${esc(nameOf(l))}</b><div class="small muted">#${esc(enqCode(l,e))} · ${esc(phoneOf(l))}</div></div>${pill(e.status)}</div>
    <div class="small">${e.followBy==='qt'?'📝 Quotation follow-up':'📞 Call back'} · <b>${fmtDate(e.followUp)}${e.followTime?' '+esc(e.followTime):''}</b> · ${esc(staffName(responsible(l,e)))}</div>
    <div class="small muted">${esc(typeLabel(e))} · ${travelText(e)}${e.followNote?'<br>'+esc(e.followNote):''}</div>
    <div class="acts"><button class="btn sm primary" data-open="${l.Id}" data-enq="${esc(e.id)}" data-where="drawer">Open</button>${String(l.Phone||'').startsWith('ig:')?'':`<a class="btn sm" href="tel:${esc(digits(l.Phone))}">📞 Call</a>`}<button class="btn sm" data-snooze="${l.Id}|${esc(e.id)}|1">+1 day</button><button class="btn sm" data-snooze="${l.Id}|${esc(e.id)}|3">+3 days</button></div></div>`).join('')}</div></div>`:'';
  const t=todayStr();
  $('fuWrap').innerHTML=(grp('🔴 Overdue',fu.filter(r=>r.e.followUp<t),'over')+grp('🟠 Today',fu.filter(r=>r.e.followUp===t),'today')+grp('📅 Upcoming',fu.filter(r=>r.e.followUp>t),''))||'<div class="card empty"><div class="e">✅</div>No follow-ups or call-backs.</div>';
  $('fuWrap').querySelectorAll('[data-snooze]').forEach(b=>b.onclick=async()=>{ const [id,eid,d]=b.dataset.snooze.split('|'); const l=findLead(id); if(!l) return; b.disabled=true;
    try{ await persist(l,{enqId:eid,patch:{followUp:addDays(t,Number(d))}}); toast('Moved to '+fmtShort(addDays(t,Number(d))),'ok'); render(); }catch(err){ toast(err.message,'err'); b.disabled=false; } });
  $('btnNotify').classList.toggle('hidden',!('Notification' in window)||Notification.permission==='granted');
}

/* ═════════ 📊 Reports ═════════ */
const REPORTS=[['tc','👥 Telecallers'],['qt','📝 Quotation Team'],['island','🏝️ Islands'],['type','📋 Enquiry types'],['source','📣 Lead sources'],['agency','🏢 B2B agencies'],['lost','✖ Not interested']];
function reportData(rows){
  const rg=periodRange(period.reports);
  const cap=rows.filter(r=>!r.e.derived&&inRange(r.e.createdAt,rg));
  const q=rows.filter(r=>r.e.kind==='quotation'&&inRange(r.e.submittedAt||r.e.createdAt,rg));
  const group=(arr,keyFn)=>{ const m=new Map(); arr.forEach(r=>[].concat(keyFn(r)).filter(Boolean).forEach(k=>{ if(!m.has(k)) m.set(k,[]); m.get(k).push(r); })); return [...m.entries()].sort((a,b)=>b[1].length-a[1].length); };
  const conf=a=>a.filter(r=>r.e.status==='confirmed').length;
  const rate=(a,b)=>b?Math.round(a/b*100)+'%':'—';
  if(reportTab==='tc') return {cols:['Telecaller','Enquiries','B2B','B2C','Info shared','Quotations requested','Confirmed','Not interested'],
    rows:group(cap,r=>staffName(owner(r.l))).map(([k,a])=>[k,a.length,a.filter(r=>custOf(r.l).type==='B2B').length,a.filter(r=>custOf(r.l).type==='B2C').length,a.filter(r=>r.e.kind==='info').length,a.filter(r=>r.e.kind==='quotation').length,conf(a),a.filter(r=>r.e.status==='lost').length])};
  if(reportTab==='qt') return {cols:['Quotation by','Requests','Pending','In progress','Sent','Follow-up','Confirmed','Conversion','Avg. time to send'],
    rows:group(q,r=>staffName(r.e.qAssignee)).map(([k,a])=>{ const sent=a.filter(r=>r.e.qSentAt); const hrs=sent.map(r=>hoursBetween(r.e.submittedAt,(r.e.statusLog.find(x=>x.to==='sent')||{}).at||r.e.qSentAt)).filter(h=>h!=null&&h>=0); const avg=hrs.length?hrs.reduce((x,y)=>x+y,0)/hrs.length:null;
      return [k,a.length,a.filter(r=>r.e.status==='pending').length,a.filter(r=>r.e.status==='in_progress').length,sent.length,a.filter(r=>r.e.status==='followup').length,conf(a),rate(conf(a),a.length),avg==null?'—':avg<24?Math.round(avg)+' h':(avg/24).toFixed(1)+' days']; })};
  if(reportTab==='island') return {cols:['Island','Quotation requests','Pax','Sent','Confirmed','Conversion'],
    rows:group(q,r=>r.e.islands.length?r.e.islands:['Not decided']).map(([k,a])=>[k,a.length,a.reduce((x,r)=>x+paxNum(r.e),0),a.filter(r=>r.e.qSentAt).length,conf(a),rate(conf(a),a.length)])};
  if(reportTab==='type') return {cols:['Enquiry type','Enquiries','B2B','B2C','Confirmed'],
    rows:group(cap,r=>r.e.kind==='quotation'?'Quotation':(r.e.asks||[]).map(k=>ASK[k]?.label)).map(([k,a])=>[k,a.length,a.filter(r=>custOf(r.l).type==='B2B').length,a.filter(r=>custOf(r.l).type==='B2C').length,conf(a)])};
  if(reportTab==='source') return {cols:['Lead source','Enquiries','Quotations','Confirmed','Conversion'],
    rows:group(cap,r=>r.e.source||custOf(r.l).source||'Not set').map(([k,a])=>[k,a.length,a.filter(r=>r.e.kind==='quotation').length,conf(a),rate(conf(a),a.length)])};
  if(reportTab==='agency') return {cols:['Agency','Enquiries','Quotations','Confirmed','Last enquiry'],
    rows:group(cap.filter(r=>custOf(r.l).type==='B2B'),r=>custOf(r.l).agency||'(no name)').map(([k,a])=>[k,a.length,a.filter(r=>r.e.kind==='quotation').length,conf(a),fmtDate(a.map(r=>r.e.createdAt).sort().pop())])};
  return {cols:['Reason','Enquiries','Quotations'],rows:group(rows.filter(r=>r.e.status==='lost'&&inRange((r.e.statusLog.slice(-1)[0]||{}).at||r.e.createdAt,rg)),r=>r.e.lostReason||'No reason given').map(([k,a])=>[k,a.length,a.filter(r=>r.e.kind==='quotation').length])};
}
function renderReports(rows){
  $('reportTabs').innerHTML=REPORTS.filter(([k])=>k!=='qt'||canQuote()).map(([k,t])=>`<button class="chip ${reportTab===k?'on':''}" data-rt="${k}">${t}</button>`).join('');
  $('reportTabs').querySelectorAll('[data-rt]').forEach(b=>b.onclick=()=>{ reportTab=b.dataset.rt; render(); });
  const d=reportData(rows), title=REPORTS.find(r=>r[0]===reportTab)[1];
  $('reportCard').innerHTML=`<div class="card-h"><h3>${title} · ${esc(periodLabel(period.reports))}</h3><button class="btn sm" id="btnCsv">⬇️ Excel (CSV)</button></div>
    ${d.rows.length?`<div class="tbl-wrap" style="box-shadow:none"><table><thead><tr>${d.cols.map((c,i)=>`<th class="${i?'num':''}">${esc(c)}</th>`).join('')}</tr></thead><tbody>${d.rows.map(r=>`<tr>${r.map((v,i)=>`<td class="${i?'num':''}">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<div class="empty"><div class="e">📊</div>No data in this period.</div>'}`;
  $('btnCsv').onclick=()=>downloadCsv(`scallops-${reportTab}-${todayStr()}.csv`,[d.cols,...d.rows]);
}
function downloadCsv(name,rows){
  const csv='﻿'+rows.map(r=>r.map(v=>{ const s=String(v??''); return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s; }).join(',')).join('\n');
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'})); a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
function exportEnquiries(){
  const rg=periodRange(period.enquiries);
  const out=allRows().filter(r=>(period.enquiries==='all'||inRange(r.e.createdAt,rg))&&enqMatches(r));
  downloadCsv(`scallops-enquiries-${todayStr()}.csv`,[['Enquiry ID','Customer','Phone','Type','Agency','Email','Lead source','Enquiry','Island','Nights','Adults','Children','Resort','Travel date','Rooms','Meal plan','Other','Status','Telecaller','Quotation by','Quotation sent','Amount','Created'],
    ...out.map(({l,e})=>{ const c=custOf(l); return [enqCode(l,e),nameOf(l),l.Phone,c.type,c.agency,c.email,e.source||c.source,typeLabel(e),(e.islands||[]).join(' / '),e.nights||'',e.adults||'',e.children||'',e.resort||'',e.travelDate||'',e.rooms||'',e.meal||'',(e.extras||[]).join(' / '),ST[e.status].label,staffName(owner(l)),e.kind==='quotation'?staffName(e.qAssignee):'',e.qSentAt||'',e.qAmount||'',fmtDate(e.createdAt)]; })]);
}

/* ═════════ ⚙️ Settings ═════════ */
// Edits not saved yet: a background refresh must not put the saved values back over them.
let _setDirty=false;
function renderSettings(){
  if(!seesAll()){ go(homePage()); return; }
  loadFastStatus();
  const waiting=unassignedLeads().length;
  $('sUnassigned').innerHTML=waiting?`<b>${waiting}</b> lead${waiting>1?'s':''} without a telecaller`:'None — every lead has a telecaller';
  $('btnAssignNow').disabled=!waiting;
  if(_setDirty) return;
  const c=cfg();
  $('sName').value=c.name||''; $('sTag').value=c.tag||''; $('sPrefix').value=c.prefix||''; $('sSender').value=c.senderEmail||''; $('sCc').value=c.cc||'';
  $('sAssign').value=c.assign||'least'; $('sFuDays').value=String(c.fuDays||2);
  [['sIslands','islands'],['sResorts','resorts'],['sMeals','meals'],['sSources','sources'],['sExtras','extras'],['sLost','lost']].forEach(([id,k])=>{ if(document.activeElement!==$(id)) $(id).value=list(k).join('\n'); });
  $('sTcAssign').value=c.tcAssign||'least';
  $('sTax').value=c.tax??''; $('sChildPct').value=c.childPct??''; $('sValidDays').value=c.validDays??'';
  if(document.activeElement!==$('sCharges')) $('sCharges').value=chargePresets().map(x=>`${x.label}, ${x.amount}, ${x.per==='person'?'per person':'total'}`).join('\n');
  if(!S_RES) S_RES=resources().map(r=>({...r}));
  renderResEditor();
  const members=team();
  $('sRoles').innerHTML=`<div class="tbl-wrap" style="box-shadow:none"><table><thead><tr><th>Team member</th><th>Role in Scallops</th><th>Takes new leads</th><th>Sees</th></tr></thead><tbody>${members.map(m=>{ const own=isOwner(m.email); const r=roleOf(m.email);
    return `<tr><td><b>${esc(m.name)}</b><div class="small muted">${esc(m.email)}</div></td><td>${own?'<span class="pill navy">Admin — everything</span>':`<select class="inp" data-role="${esc(m.email)}"><option value="tc" ${r==='tc'?'selected':''}>📞 Telecaller</option><option value="qt" ${r==='qt'?'selected':''}>📝 Quotation Team</option><option value="both" ${r==='both'?'selected':''}>📞 + 📝 Both</option></select>`}</td>
      <td>${own?'<span class="muted small">—</span>':`<label class="small" style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" data-avail="${esc(m.email)}" ${tcAvailable(m.email)?'checked':''} ${r==='qt'?'disabled':''}> ${r==='qt'?'Quotation Team':'Available'}</label>`}</td>
      <td class="small muted">${own||FULL_ROLES.includes(perms()[m.email]?.role)?'Everything (admin access)':r==='qt'?'Quotation Team, Quotation Queue, quotation enquiries':r==='both'?'New Enquiry + Quotation Team':'New Enquiry, their own enquiries, quotation status (read-only)'}</td></tr>`; }).join('')}</tbody></table></div>
    ${members.length<2?'<p class="muted small" style="margin-top:8px">Add your telecallers and quotation team as users first (Full dashboard → User Management), then give each a role here.</p>':''}`;
}
async function saveSettings(){
  const btn=$('btnSaveSettings'); btn.disabled=true;
  try{
    const roles={}; document.querySelectorAll('[data-role]').forEach(s=>{ roles[s.dataset.role]=s.value; });
    const away=[...document.querySelectorAll('[data-avail]')].filter(x=>!x.checked&&!x.disabled).map(x=>x.dataset.avail);
    const res=(S_RES||resources()).map(r=>({...r,id:r.id||uid(),kind:r.kind,name:String(r.name||'').trim().slice(0,80),url:String(r.url||'').trim().slice(0,500)})).filter(r=>r.name&&/^https?:\/\//i.test(r.url)).slice(0,60);
    const bad=(S_RES||[]).filter(r=>(r.name||r.url)&&!(String(r.name||'').trim()&&/^https?:\/\//i.test(String(r.url||'').trim())));
    if(bad.length){ toast('Each resource needs a name and a link starting with https://','err'); btn.disabled=false; return; }
    const num=(id,min,max)=>{ const v=$(id).value.trim(); if(v==='') return undefined; const n=Number(v); return isFinite(n)?Math.min(max,Math.max(min,n)):undefined; };
    const L=id=>lines($(id).value).slice(0,40);
    const next={...cfg(), name:$('sName').value.trim().slice(0,40), tag:$('sTag').value.trim().slice(0,50), prefix:$('sPrefix').value.trim().toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,5),
      senderEmail:validEmail($('sSender').value)?$('sSender').value.trim().toLowerCase():'', cc:digits($('sCc').value).slice(0,4),
      roles, assign:$('sAssign').value, fuDays:Number($('sFuDays').value)||2,
      islands:L('sIslands'), resorts:L('sResorts'), meals:L('sMeals'), sources:L('sSources'), extras:L('sExtras'), lost:L('sLost'),
      tcAssign:$('sTcAssign').value, tcAway:away, resources:res,
      links:{rates:res.find(r=>r.kind==='rates')?.url||'',brochure:res.find(r=>r.kind==='brochure')?.url||'',itin:res.find(r=>r.kind==='itin')?.url||''},
      tax:num('sTax',0,40), childPct:num('sChildPct',0,100), validDays:num('sValidDays',1,90), charges:parseCharges($('sCharges').value)};
    if(!clientRecord||!('scallops_config' in clientRecord)) try{ const m=await ncGet(`${NC}/api/v2/meta/tables/${CLIENTS_TABLE}`); if(!(m.columns||[]).some(c=>c.title==='scallops_config')) await ncPost(`${NC}/api/v2/meta/tables/${CLIENTS_TABLE}/columns`,{column_name:'scallops_config',title:'scallops_config',uidt:'LongText'}); }catch(e){}
    const val=JSON.stringify(next);
    await ncPatch(`${NC}/api/v2/tables/${CLIENTS_TABLE}/records`,{Id:Number(clientId),scallops_config:val});
    clientRecord.scallops_config=val; saveSnapSoon(); S_RES=null; _setDirty=false;
    await saveRouting(next).catch(err=>toast('Saved, but automatic assignment of WhatsApp leads could not be switched: '+err.message,'err'));
    // Quotation team members newly named see the open requests at once.
    const qt=quoteTeam().map(m=>m.email);
    // Open requests still in the queue (no member chosen) → shared with the team in batches of 50.
    const rows=leads.filter(l=>enqsOf(l).some(e=>e.kind==='quotation'&&!e.qAssignee&&!['confirmed','lost'].includes(e.status)))
      .map(l=>({l,v:sharedPatch(l,qt)})).filter(x=>x.v);
    for(let i=0;i<rows.length;i+=50){ const part=rows.slice(i,i+50);
      try{ await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,part.map(x=>({Id:Number(x.l.Id),SharedWith:x.v}))); part.forEach(x=>{ x.l.SharedWith=x.v; }); }catch(e){ console.warn('share',e.message); } }
    applyBrand(); buildNav(); toast('Settings saved','ok'); render();
  }catch(e){ toast('Could not save settings: '+e.message,'err'); }
  finally{ btn.disabled=false; }
}
/* ── 🔀 Telecaller auto-assignment ──
   Who takes new leads: telecallers (role tc / both) ticked "Takes new leads" (cfg.tcAway lists the
   unticked). Enquiries captured inside Scallops: the telecaller who captures it keeps it; one an admin
   captures goes to autoTelecaller(). WhatsApp / website leads arrive on the server, so the same pool
   is written to the account's Lead Routing as its round-robin pool (CLIENTS.lead_routing) — they are
   shared in turn as they arrive, whether or not anyone has this page open. */
function tcAvailable(e){ return !(cfg().tcAway||[]).includes(e); }
function tcPool(){ return team().filter(m=>isTC(m.email)&&!isOwner(m.email)&&tcAvailable(m.email)).map(m=>m.email); }
function autoTelecaller(){
  const pool=tcPool(), mode=cfg().tcAssign||'least';
  if(!pool.length||mode==='none') return '';
  if(mode==='round'){ const last=e=>leads.filter(l=>owner(l)===e).map(l=>String(l.Date||l.CreatedAt||'')).sort().pop()||''; return pool.slice().sort((a,b)=>last(a)<last(b)?-1:last(a)>last(b)?1:0)[0]; }
  const open=e=>leads.filter(l=>owner(l)===e&&!isClosed(active(l).status)).length;
  return pool.slice().sort((a,b)=>open(a)-open(b))[0];
}
// Owner of an enquiry saved now: the telecaller capturing it, else the chosen / automatic telecaller.
function wizOwner(){
  if(W.tc&&W.tc!=='auto') return W.tc;
  if(isTC(myEmail)&&!seesAll()) return myEmail;
  if(isTC(myEmail)&&W.tc!=='auto') return myEmail;
  return autoTelecaller()||myEmail;
}
function unassignedLeads(){ return leads.filter(l=>!owner(l)&&!isClosed(active(l).status)); }
async function assignUnassignedNow(){
  const list=unassignedLeads(); if(!list.length) return;
  if(!tcPool().length) return toast('No telecaller is ticked as available in Team roles','err');
  if(!confirm(`Give ${list.length} lead${list.length>1?'s':''} to the available telecallers?`)) return;
  const btn=$('btnAssignNow'); btn.disabled=true; let ok=0;
  try{
    const rows=[];
    for(const l of list){ const to=autoTelecaller()||tcPool()[0]; rows.push({Id:Number(l.Id),Owner:to}); l.Owner=to; }
    for(let i=0;i<rows.length;i+=50){ await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,rows.slice(i,i+50)); ok+=Math.min(50,rows.length-i); }
    toast(`${ok} assigned`,'ok');
  }catch(err){ toast(`Could not assign${ok?` (${ok} saved before the error)`:''}: ${err.message}`,'err'); }
  _lastSig=sigOf(leads); saveSnapSoon(); render();
}
// The server's Lead Routing round-robin pool ← the available telecallers. Other routing the account
// set up in the full dashboard (products, locations, catch-all) is kept.
async function saveRouting(next){
  if(!isOwner()&&!FULL_ROLES.includes(myRole())) return;
  let r={}; try{ r=JSON.parse(clientRecord.lead_routing||'{}')||{}; }catch(e){}
  const old=JSON.stringify(r);
  const pool=team().filter(m=>{ const role=next.roles?.[m.email]||'tc'; return !isOwner(m.email)&&(role==='tc'||role==='both')&&!(next.tcAway||[]).includes(m.email); }).map(m=>m.email);
  const modes=new Set(Array.isArray(r.modes)?r.modes:[]);
  const rules={...(r.rules||{})};
  if(next.tcAssign!=='none'&&pool.length){
    modes.add('roundrobin');
    team().forEach(m=>{ if(!isOwner(m.email)) rules[m.email]={...(rules[m.email]||{}),inPool:pool.includes(m.email)}; });
    r={...r,enabled:true,modes:[...modes],rules,scallops:true};
  }else if(r.scallops){
    modes.delete('roundrobin');
    Object.keys(rules).forEach(e=>{ if(rules[e]) rules[e]={...rules[e],inPool:false}; });
    r={...r,modes:[...modes],rules,enabled:modes.size>0&&r.enabled!==false,scallops:false};
  }else return;
  const val=JSON.stringify(r); if(val===old) return;
  await ncPatch(`${NC}/api/v2/tables/${CLIENTS_TABLE}/records`,{Id:Number(clientId),lead_routing:val});
  clientRecord.lead_routing=val; saveSnapSoon();
}

/* ═════════ 📚 Package Catalogue ═════════
   PDFs the staff upload (POST /lead-docs/upload → stored on the server, listed in scallops_config.resources)
   plus the brochures already on Travel Agency → Packages. Each opens in the browser; the same documents
   are offered in 📤 Send documents and in a Basic Enquiry's "Pick what to send". */
const catF={kind:'',q:''};
function fmtSize(n){ n=Number(n)||0; return n>=1048576?(n/1048576).toFixed(1)+' MB':n?Math.max(1,Math.round(n/1024))+' KB':''; }
function catItems(){
  const P=PKGS?.packages||[], pkName=id=>P.find(p=>String(p.id)===String(id))?.name||'';
  const lib=resources().map(r=>({...r,pkgName:pkName(r.pkgId),src:'lib'}));
  const pk=P.filter(p=>p.pdf_url&&!p.cat).map(p=>({id:'pb:'+p.id,kind:'brochure',name:`${p.name} — brochure`,url:p.pdf_url,pkgId:String(p.id),pkgName:p.name,src:'pkg'}));
  return [...lib,...pk];
}
const inr=n=>Number(n)?'₹'+Number(n).toLocaleString('en-IN'):'';
function renderCatalogue(){
  if(!PKGS) loadPackages().then(()=>{ if(page==='catalogue') renderCatalogue(); }).catch(()=>{});
  const all=catItems(), q=catF.q;
  $('btnCatUp').classList.toggle('hidden',!canWrite());
  $('catKinds').innerHTML=[['','All',all.length],...Object.entries(RES_KINDS).map(([k,v])=>[k,`${v.icon} ${v.label}`,all.filter(x=>x.kind===k).length])]
    .map(([k,t,n])=>`<button class="chip ${catF.kind===k?'on':''}" data-catk="${k}">${t} <span class="c">${n}</span></button>`).join('');
  $('catKinds').querySelectorAll('[data-catk]').forEach(b=>b.onclick=()=>{ catF.kind=b.dataset.catk; renderCatalogue(); });
  // The old package list (Travel Agency → Packages / Itineraries): an admin can clear it once the PDFs are in.
  const ta=PKGS?.ta||{};
  $('catOld').innerHTML=seesAll()&&(ta.packages||ta.itineraries)?`<div class="notice">🗂️ <span>The old lists still hold
      ${ta.packages?`<b>${ta.packages} package${ta.packages>1?'s':''}</b>`:''}${ta.packages&&ta.itineraries?' and ':''}${ta.itineraries?`<b>${ta.itineraries} itinerar${ta.itineraries>1?'ies':'y'}</b>`:''}
      (Travel Agency). They still show when picking a package, next to your PDFs.</span>
      ${ta.packages?'<button class="btn sm" data-taclear="packages">🗑 Delete all old packages</button>':''}${ta.itineraries?'<button class="btn sm" data-taclear="itineraries">🗑 Delete all old itineraries</button>':''}</div>`:'';
  $('catOld').querySelectorAll('[data-taclear]').forEach(b=>b.onclick=()=>clearOldList(b.dataset.taclear));
  const out=all.filter(x=>(!catF.kind||x.kind===catF.kind)&&(!q||[x.name,x.pkgName,x.dest].join(' ').toLowerCase().includes(q)));
  const canEd=x=>x.src==='lib'&&canWrite()&&(seesAll()||x.by===myEmail);
  $('catList').innerHTML=out.length?out.map(x=>{ const k=RES_KINDS[x.kind]||RES_KINDS.package;
    const facts=x.kind==='package'?[x.dest&&'📍 '+x.dest, Number(x.nights)?`${x.nights}N / ${Number(x.nights)+1}D`:'', inr(x.price)&&`<b>${inr(x.price)}</b> / person`].filter(Boolean).join(' · '):'';
    return `<div class="catc"><div class="t"><span class="ic">${k.icon}</span><div style="flex:1;min-width:0"><div class="nm">${esc(x.name)}</div>
      <div class="meta">${esc(k.label)}${x.pkgName?` · 🏝️ ${esc(x.pkgName)}`:''}${x.size?` · ${fmtSize(x.size)}`:''}</div>
      ${facts?`<div class="meta" style="color:var(--ink)">${facts.replace(/</g,'&lt;').replace(/&lt;(\/?)b>/g,'<$1b>')}</div>`:''}
      <div class="meta">${x.src==='pkg'?'From Travel Agency → Packages':x.file?`Uploaded${x.by?' by '+esc(staffName(x.by)):''}${x.at?' · '+esc(fmtShort(x.at)):''}`:'Link'}</div></div></div>
      <div class="acts"><a class="btn sm blue" href="${esc(x.url)}" target="_blank" rel="noopener">👁 Open PDF</a>${canEd(x)&&x.file?`<button class="btn sm" data-cated="${esc(x.id)}">✏️ Edit</button>`:''}${canEd(x)?`<button class="btn sm" data-catrm="${esc(x.id)}">🗑 Remove</button>`:''}</div></div>`; }).join('')
    :`<div class="empty"><div class="e">📚</div>${all.length?'No documents match.':'No documents yet — upload your package PDFs, brochures and itineraries.'}</div>`;
  $('catList').querySelectorAll('[data-catrm]').forEach(b=>b.onclick=()=>removeCatDoc(b.dataset.catrm));
  $('catList').querySelectorAll('[data-cated]').forEach(b=>b.onclick=()=>editCatDoc(b.dataset.cated));
}
function syncCatForm(){ const pk=$('catKind').value==='package'; $('catPkgFields').classList.toggle('hidden',!pk); $('catPkgWrap').classList.toggle('hidden',pk);
  const n=$('catFile').files.length; $('catNameWrap').classList.toggle('hidden',n>1); $('catMulti').textContent=n>1?`${n} PDFs — each is named after its file; the details below apply to all.`:''; }
function openCatUpload(){
  const box=$('catUp'); box.classList.remove('hidden');
  fillSelect('catKind',Object.entries(RES_KINDS).map(([k,v])=>[k,`${v.icon} ${v.label}`]),$('catKind').value||'package');
  fillSelect('catPkg',[['','— not for one package —'],...(PKGS?.packages||[]).map(p=>[String(p.id),p.name])],$('catPkg').value||'');
  $('catFile').value=''; $('catName').value=''; ['catPrice','catNights','catDest'].forEach(id=>$(id).value='');
  syncCatForm();
}
async function uploadCatDoc(){
  const fs=[...$('catFile').files];
  if(!fs.length) return toast('Choose a PDF file','err');
  for(const f of fs){
    if(!/\.pdf$/i.test(f.name)&&f.type!=='application/pdf') return toast(`${f.name}: only PDF files can be uploaded`,'err');
    if(f.size>20*1048576) return toast(`${f.name} is larger than 20 MB`,'err');
  }
  const b=$('catGo'); b.disabled=true; let ok=0;
  try{
    for(const f of fs){
      b.textContent=fs.length>1?`Uploading ${ok+1} of ${fs.length}…`:'Uploading…';
      const fd=new FormData(); fd.append('file',f,f.name); fd.append('kind',$('catKind').value); fd.append('package_id',$('catPkg').value);
      fd.append('name',(fs.length===1&&$('catName').value.trim())||f.name.replace(/\.pdf$/i,'').replace(/[_-]+/g,' ').trim());
      fd.append('price',$('catPrice').value); fd.append('nights',$('catNights').value); fd.append('destination',$('catDest').value.trim());
      const r=await fetch(WORKER+'/lead-docs/upload',{method:'POST',headers:authH(),body:fd});
      const d=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(`${f.name}: ${d.error||('HTTP '+r.status)}`);
      clientRecord.scallops_config=d.scallops_config; ok++;
    }
    $('catUp').classList.add('hidden'); toast(ok>1?`${ok} PDFs uploaded`:'Uploaded','ok');
  }catch(err){ toast((ok?`${ok} uploaded, then — `:'Not uploaded: ')+err.message,'err'); }
  finally{ b.disabled=false; b.textContent='⬆️ Upload'; saveSnapSoon(); if(ok){ PKGS=null; } renderCatalogue(); }
}
function editCatDoc(id){
  const x=resources().find(r=>String(r.id)===String(id)); if(!x) return;
  const pk=x.kind==='package';
  modal(`<div class="modal-h"><h3>✏️ ${esc(RES_KINDS[x.kind]?.label||'Document')}</h3><button class="xbtn" data-close>✕</button></div><div class="modal-b">
    <div class="field"><label>Name</label><input id="ceName" maxlength="80" value="${esc(x.name)}"></div>
    ${pk?`<div class="g3"><div class="field"><label>Price per person (₹)</label><input id="cePrice" type="number" min="0" value="${esc(x.price||'')}"></div>
      <div class="field"><label>Nights</label><input id="ceNights" type="number" min="0" max="60" value="${esc(x.nights||'')}"></div>
      <div class="field"><label>Destination</label><input id="ceDest" maxlength="80" value="${esc(x.dest||'')}"></div></div>`:''}
    </div><div class="modal-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ceGo">Save</button></div>`);
  $('ceGo').onclick=async()=>{ const b=$('ceGo'); b.disabled=true;
    try{ const d=await api(WORKER+'/lead-docs/update',{method:'POST',body:JSON.stringify({id,name:$('ceName').value,...(pk?{price:$('cePrice').value,nights:$('ceNights').value,destination:$('ceDest').value}:{})})});
      clientRecord.scallops_config=d.scallops_config; saveSnapSoon(); PKGS=null; closeModal(); toast('Saved','ok'); renderCatalogue(); }
    catch(err){ toast('Could not save: '+err.message,'err'); b.disabled=false; } };
}
async function clearOldList(kind){
  const n=PKGS?.ta?.[kind]||0; const what=kind==='packages'?'package':'itinerary';
  if(prompt(`Delete all ${n} old ${kind} from Travel Agency for good? Enquiries keep the package name they were saved with.\n\nType DELETE to confirm.`)!=='DELETE') return;
  try{ const d=await api(WORKER+'/lead-docs/ta-clear',{method:'POST',body:JSON.stringify({kind})}); toast(`${d.deleted} old ${d.deleted===1?what:kind} deleted`,'ok'); }
  catch(err){ toast('Could not delete: '+err.message,'err'); }
  PKGS=null; renderCatalogue();
}
async function removeCatDoc(id){
  const x=resources().find(r=>String(r.id)===String(id)); if(!x) return;
  if(!confirm(`Remove "${x.name}" from the catalogue?`)) return;
  try{
    if(x.file){ const d=await api(WORKER+'/lead-docs/remove',{method:'POST',body:JSON.stringify({id})}); clientRecord.scallops_config=d.scallops_config; }
    else{ const next={...cfg(),resources:resources().filter(r=>r!==x)}; const val=JSON.stringify(next);
      await ncPatch(`${NC}/api/v2/tables/${CLIENTS_TABLE}/records`,{Id:Number(clientId),scallops_config:val}); clientRecord.scallops_config=val; }
    saveSnapSoon(); if(x.kind==='package') PKGS=null; toast('Removed','ok'); renderCatalogue();
  }catch(err){ toast('Could not remove: '+err.message,'err'); }
}

/* ── 📚 Resources (Settings) — B2B rate sheets, brochures, itineraries for Basic Enquiries ── */
const RES_KINDS={package:{icon:'🏝️',label:'Package PDF',ask:'packages'},rates:{icon:'💼',label:'B2B Rates',ask:'b2b_rates'},brochure:{icon:'📘',label:'Brochure',ask:'brochure'},itin:{icon:'🗺️',label:'Itinerary',ask:'itinerary'}};
let S_RES=null;
function resources(){
  const c=cfg();
  if(Array.isArray(c.resources)) return c.resources.filter(r=>r&&RES_KINDS[r.kind]&&r.url);
  const L=c.links||{};   // before the library: one link each
  return [['rates','B2B rate sheet',L.rates],['brochure','Brochure',L.brochure],['itin','Sample itinerary',L.itin]].filter(x=>x[2]).map(([kind,name,url])=>({id:'l-'+kind,kind,name,url}));
}
function renderResEditor(){
  const box=$('sRes'); if(!box) return;
  box.innerHTML=S_RES.length?`<div class="tbl-wrap" style="box-shadow:none"><table><thead><tr><th style="width:150px">Type</th><th>Name</th><th>Link</th><th></th></tr></thead><tbody>${S_RES.map((r,i)=>`<tr>
      <td><select class="inp" data-res="${i}" data-k="kind">${Object.entries(RES_KINDS).map(([k,v])=>`<option value="${k}" ${r.kind===k?'selected':''}>${v.icon} ${v.label}</option>`).join('')}</select></td>
      <td><input class="inp" data-res="${i}" data-k="name" value="${esc(r.name||'')}" placeholder="Lakshadweep B2B rates 2027"></td>
      <td><input class="inp" data-res="${i}" data-k="url" value="${esc(r.url||'')}" placeholder="https://drive.google.com/file/d/…"></td>
      <td style="white-space:nowrap">${/^https?:\/\//.test(r.url||'')?`<a class="btn sm" target="_blank" rel="noopener" href="${esc(r.url)}">👁</a>`:''}<button class="btn sm" data-rmres="${i}" title="Remove">✕</button></td></tr>`).join('')}</tbody></table></div>`
    :'<div class="muted small">No resources yet — add your B2B rate sheets, brochures and sample itineraries.</div>';
  box.querySelectorAll('[data-res]').forEach(el=>el.addEventListener(el.tagName==='SELECT'?'change':'input',()=>{ S_RES[Number(el.dataset.res)][el.dataset.k]=el.value; }));
  box.querySelectorAll('[data-rmres]').forEach(b=>b.onclick=()=>{ _setDirty=true; S_RES.splice(Number(b.dataset.rmres),1); renderResEditor(); });
}
function addResource(kind){ _setDirty=true; if(!S_RES) S_RES=resources().map(r=>({...r})); S_RES.push({id:uid(),kind,name:'',url:''}); renderResEditor(); const ins=$('sRes').querySelectorAll('[data-k="name"]'); ins[ins.length-1]?.focus(); }

/* ── 🧮 Quotation calculation defaults ── */
const DEF_CHARGES=[{label:'Ferry tickets',amount:0,per:'person'},{label:'Entry permit',amount:0,per:'person'},{label:'Airport transfer',amount:0,per:'total'}];
function chargePresets(){ const c=cfg().charges; return Array.isArray(c)&&c.length?c:DEF_CHARGES; }
function parseCharges(text){
  return lines(text).slice(0,20).map(l=>{ const [label,amount,per]=l.split(',').map(x=>x.trim());
    return {label:String(label||'').slice(0,60),amount:Math.max(0,Number(String(amount||'').replace(/[^0-9.]/g,''))||0),per:/person|pax|head/i.test(per||'')?'person':'total'}; }).filter(x=>x.label);
}

async function loadFastStatus(){
  try{ const d=await api(WORKER+'/leads-d1/status');
    $('fastStatus').innerHTML=d.enabled?(d.ready?'<span class="pill green">On</span>':'<span class="pill amber">Copying leads…</span>'):'<span class="pill gray">Off</span>';
    $('btnFast').disabled=!!d.enabled||d.available===false; $('btnFast').textContent=d.enabled?'Fast Leads is on':'Switch on Fast Leads';
  }catch(e){ $('fastStatus').textContent='Not available'; }
}
async function enableFast(){
  if(!confirm('Switch on Fast Leads?\n\nYour leads get a fast copy so this page and the inbox load much quicker. It cannot be switched off afterwards.')) return;
  $('btnFast').disabled=true;
  try{ await api(WORKER+'/leads-d1/enable',{method:'POST',body:JSON.stringify({confirm:true})}); toast('Fast Leads switched on — the first copy takes a few minutes','ok'); }
  catch(e){ toast('Could not switch on: '+e.message,'err'); }
  loadFastStatus();
}
function openSkinPicker(){
  if(!window.LVSkins) return;
  LVSkins.open({current:String(clientRecord?.custom_dashboard||'scallops').trim()||'scallops', canChange:seesAll(), token:sessionToken,
    onSaved:(skin,pg)=>{ clientRecord.custom_dashboard=skin; saveSnapSoon();
      if(pg&&!/scallops\.html$/.test(pg)){ toast(skin?'Opening the new skin…':'Opening the Classic dashboard…','ok'); setTimeout(()=>location.replace(pg),400); } }});
}

/* ═════════ Live refresh & reminders ═════════ */
function sigOf(arr){ let h=arr.length; for(const l of arr){ const s=`${l.Id}|${l.UpdatedAt||''}|${l.Owner||''}|${String(l.ScEnquiries||'').length}|${l.Name||''}`; for(let i=0;i<s.length;i++) h=(h*31+s.charCodeAt(i))|0; } return h; }
let _polling=false;
async function poll(){
  if(_polling||document.hidden||!clientId) return; _polling=true;
  try{
    let changed=false;
    const delta=Date.now()-_lastFull<10*60e3?await loadChanged().catch(()=>null):null;
    if(delta){
      const byId=new Map(leads.map(l=>[Number(l.Id),l]));
      for(const row of delta){
        const cur=byId.get(Number(row.Id));
        if(!cur){ leads.unshift(row); changed=true; continue; }
        if(String(cur.UpdatedAt||'')===String(row.UpdatedAt||'')&&String(cur.ScEnquiries||'')===String(row.ScEnquiries||'')) continue;
        Object.assign(cur,row); delete cur._enqs; delete cur._audit; delete cur._cust; changed=true;
      }
    }else{
      const fresh=await loadLeads(); _lastFull=Date.now();
      if(sigOf(fresh)!==_lastSig){ leads=fresh; changed=true; }
    }
    if(changed){ _lastSig=sigOf(leads); saveSnapSoon(); if(page!=='newenq') render(); else if(sel) renderDetail(); }
    const el=$('savedAt'); if(el) el.textContent='Updated '+new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
  }catch(e){}
  finally{ _polling=false; }
}
function toggleRemPanel(){
  const p=$('remPanel'); if(!p.classList.contains('hidden')){ p.classList.add('hidden'); return; }
  const due=myDue().sort((a,b)=>a.e.followUp<b.e.followUp?-1:1);
  p.innerHTML=`<div class="ph"><span>⏰ Due today</span><span class="pill ${due.length?'amber':'green'}">${due.length}</span></div>`+(due.length?due.slice(0,20).map(({l,e})=>`<div class="rem" data-open="${l.Id}" data-enq="${esc(e.id)}" data-where="drawer"><b>${esc(nameOf(l))}</b> <span class="pill ${fuState(e)==='over'?'red':'amber'}">${fuState(e)==='over'?'Overdue':'Today'}</span><br>${e.followBy==='qt'?'📝 Quotation follow-up':'📞 Call back'} · ${esc(typeLabel(e))}${e.followNote?'<br>'+esc(e.followNote):''}</div>`).join('')+'<div class="rem" data-go="followups" style="text-align:center;font-weight:700">All follow-ups →</div>':'<div class="empty">✅ Nothing due</div>');
  p.classList.remove('hidden');
}
async function askNotify(){ if(!('Notification' in window)) return; const r=await Notification.requestPermission(); if(r==='granted'){ toast('Desktop reminders on','ok'); checkDesktopReminders(); } render(); }
function checkDesktopReminders(){
  if(!('Notification' in window)||Notification.permission!=='granted') return;
  const t=todayStr(), key='sc_notified_'+t; let seen={}; try{ seen=JSON.parse(localStorage.getItem(key)||'{}'); }catch(e){}
  const now=new Date();
  for(const {l,e} of myDue()){
    const k=l.Id+'|'+e.id; if(seen[k]) continue;
    if(e.followUp===t&&e.followTime&&new Date(`${t}T${e.followTime}:00`)>now) continue;
    try{ const n=new Notification(`${e.followBy==='qt'?'📝 Quotation follow-up':'📞 Call back'}: ${nameOf(l)}`,{body:`${typeLabel(e)}${e.followNote?'\n'+e.followNote:''}`,tag:'sc-'+k}); n.onclick=()=>{ window.focus(); openEnquiry(l.Id,e.id,{where:'drawer'}); }; }catch(err){}
    seen[k]=1;
  }
  try{ localStorage.setItem(key,JSON.stringify(seen)); }catch(e){}
}

/* ═════════ 👤 Assign leads (Enquiries tab, owner / admins) ═════════
   Ticked customers get a telecaller (the lead's Owner): one person, shared equally between the
   telecallers (fewest open first), or nobody. Saved 50 at a time; the server tells each new owner. */
const picked=new Set();
function canAssign(){ return seesAll()&&canWrite(); }
async function bulkAssign(){
  const who=$('bulkWho').value; if(!who) return toast('Choose who to assign them to','err');
  const ids=[...picked].filter(id=>findLead(id));
  let targets;
  if(who==='__share'){
    const tcs=team().filter(m=>isTC(m.email)&&!isOwner(m.email)).map(m=>m.email);
    if(!tcs.length) return toast('No telecallers yet — set roles in Settings → Team roles','err');
    const load=Object.fromEntries(tcs.map(e=>[e,leads.filter(l=>owner(l)===e&&!isClosed(active(l).status)).length]));
    targets=ids.map(()=>{ const e=tcs.slice().sort((a,b)=>load[a]-load[b])[0]; load[e]++; return e; });
  }else targets=ids.map(()=>who==='__none'?'':who);
  const rows=ids.map((id,i)=>({Id:id,Owner:targets[i]})).filter(r=>owner(findLead(r.Id))!==r.Owner);
  if(!rows.length){ toast('They are already assigned that way','ok'); picked.clear(); render(); return; }
  if(!confirm(`Assign ${rows.length} customer${rows.length>1?'s':''}?`)) return;
  const btn=$('bulkGo'); btn.disabled=true; let ok=0;
  try{
    for(let i=0;i<rows.length;i+=50){
      const part=rows.slice(i,i+50);
      btn.textContent=`Saving ${i+part.length}/${rows.length}…`;
      await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,part);
      part.forEach(r=>{ const l=findLead(r.Id); if(l) l.Owner=r.Owner; }); ok+=part.length;
    }
    toast(`${ok} assigned`,'ok'); picked.clear();
  }catch(err){ toast(`Could not assign${ok?` (${ok} saved before the error)`:''}: ${err.message}`,'err'); }
  finally{ btn.disabled=false; btn.textContent='👤 Assign'; _lastSig=sigOf(leads); saveSnapSoon(); render(); }
}

/* ═════════ 🧮 Quotation Calculation (a Package Enquiry's own tab) ═════════
   Package price per adult (from Travel Agency → Packages) and per child (Settings → child %), the
   common extra charges (per person or for the booking), a discount (% or ₹) and tax → the total.
   Saved on the enquiry (calc, and qAmount → the dashboard's DealValue); "Send quotation" opens the
   send window with the quotation PDF ticked, the total and every line of the breakdown. */
function calcDraft(l,e){
  if(sel.calc&&sel.calc.enqId===e.id) return sel.calc;
  const c=cfg(), pk=(PKGS?.packages||[]).find(p=>String(p.id)===String(e.calc?.pkgId??e.pkgId));
  const adultPrice=e.calc?.adultPrice??(pk?.price||e.pkgPrice||0);
  sel.calc={enqId:e.id, pkgId:String(e.calc?.pkgId??e.pkgId??''), adults:e.calc?.adults??(Number(e.adults)||1), children:e.calc?.children??(Number(e.children)||0),
    adultPrice, childPrice:e.calc?.childPrice??Math.round(adultPrice*(c.childPct??50)/100),
    charges:(e.calc?.charges||chargePresets().filter(x=>x.amount>0)).map(x=>({...x})), discType:e.calc?.discType||'pct', disc:e.calc?.disc??0,
    tax:e.calc?.tax??(c.tax??5), note:e.calc?.note||''};
  return sel.calc;
}
function calcTotals(k){
  const n=v=>Math.max(0,Number(v)||0), pax=n(k.adults)+n(k.children);
  const base=n(k.adults)*n(k.adultPrice)+n(k.children)*n(k.childPrice);
  const charges=(k.charges||[]).reduce((a,x)=>a+n(x.amount)*(x.per==='person'?pax:1),0);
  const sub=base+charges;
  const disc=Math.min(sub,k.discType==='pct'?sub*Math.min(100,n(k.disc))/100:n(k.disc));
  const taxable=sub-disc, tax=taxable*n(k.tax)/100, total=Math.round(taxable+tax);
  return {pax,base,charges,sub,disc,taxable,tax,total,per:pax?Math.round(total/pax):0};
}
const r2=v=>Math.round(v*100)/100;
// The breakdown as printed on the quotation PDF (lead-docs.js → Price Breakdown).
function calcLines(k){
  const t=calcTotals(k), n=v=>Number(v)||0, pk=(PKGS?.packages||[]).find(p=>String(p.id)===String(k.pkgId)), fm=v=>'₹'+n(v).toLocaleString('en-IN');
  const L=[];
  if(n(k.adults)) L.push({label:`${pk?.name||'Package'} — ${k.adults} adult${k.adults>1?'s':''} × ${fm(k.adultPrice)}`,amount:r2(n(k.adults)*n(k.adultPrice)),kind:'item'});
  if(n(k.children)) L.push({label:`${k.children} child${k.children>1?'ren':''} × ${fm(k.childPrice)}`,amount:r2(n(k.children)*n(k.childPrice)),kind:'item'});
  (k.charges||[]).filter(x=>n(x.amount)).forEach(x=>L.push({label:x.per==='person'?`${x.label} (${fm(x.amount)} × ${t.pax})`:x.label,amount:r2(n(x.amount)*(x.per==='person'?t.pax:1)),kind:'charge'}));
  if(t.disc) L.push({label:k.discType==='pct'?`Discount ${n(k.disc)}%`:'Discount',amount:-r2(t.disc),kind:'discount'});
  if(t.tax) L.push({label:`Tax (GST) ${n(k.tax)}%`,amount:r2(t.tax),kind:'tax'});
  L.push({label:`Total${t.pax?` (${t.pax} traveller${t.pax>1?'s':''})`:''}`,amount:t.total,kind:'total'});
  return L;
}
function calcHTML(l,e){
  if(!PKGS){ loadPackages().then(()=>{ if(sel?.tab==='calc'){ sel.calc=null; const d=sel.dirty; sel.dirty=false; renderDetail(); sel.dirty=d; } }).catch(()=>{}); }
  const k=calcDraft(l,e), ro=!canQuote()||!canWrite(), dis=ro?'disabled':'';
  const pk=PKGS?.packages||[];
  return `<div id="calcBox" class="calc">
    ${ro?'<div class="ro" style="margin-bottom:10px">Prepared by the Quotation Team.</div>':''}
    <div class="g3">
      <div class="field" style="grid-column:span 2"><label>Package <span class="hint">(📚 Package Catalogue)</span></label><select class="inp" data-c="pkgId" ${dis}><option value="">— custom / not in the catalogue —</option>${pk.map(p=>`<option value="${esc(p.id)}" ${String(k.pkgId)===String(p.id)?'selected':''}>${esc(p.name)}${p.price?` · ₹${Number(p.price).toLocaleString('en-IN')}/person`:''}</option>`).join('')}</select></div>
      <div class="field"><label>Tax (GST) %</label><input class="inp" type="number" min="0" max="40" step="0.5" data-c="tax" value="${esc(k.tax)}" ${dis}></div>
    </div>
    <div class="g4">
      <div class="field"><label>Adults</label><input class="inp" type="number" min="0" data-c="adults" value="${esc(k.adults)}" ${dis}></div>
      <div class="field"><label>Price per adult (₹)</label><input class="inp" type="number" min="0" data-c="adultPrice" value="${esc(k.adultPrice)}" ${dis}></div>
      <div class="field"><label>Children</label><input class="inp" type="number" min="0" data-c="children" value="${esc(k.children)}" ${dis}></div>
      <div class="field"><label>Price per child (₹)</label><input class="inp" type="number" min="0" data-c="childPrice" value="${esc(k.childPrice)}" ${dis}></div>
    </div>
    <div class="field"><label>Additional charges</label>
      <div class="charges">${k.charges.map((x,i)=>`<div class="chg"><input class="inp" data-ch="${i}" data-k="label" value="${esc(x.label)}" placeholder="Ferry tickets" ${dis}><input class="inp" type="number" min="0" data-ch="${i}" data-k="amount" value="${esc(x.amount)}" placeholder="₹" ${dis}>
        <select class="inp" data-ch="${i}" data-k="per" ${dis}><option value="person" ${x.per==='person'?'selected':''}>per person</option><option value="total" ${x.per!=='person'?'selected':''}>for the booking</option></select>${ro?'':`<button type="button" class="btn sm" data-rmch="${i}" title="Remove">✕</button>`}</div>`).join('')||'<div class="small muted">No additional charges.</div>'}</div>
      ${ro?'':`<div class="chips" style="margin-top:6px">${chargePresets().filter(p=>!k.charges.some(x=>x.label===p.label)).map(p=>`<button type="button" class="chip" data-addch="${esc(p.label)}">+ ${esc(p.label)}</button>`).join('')}<button type="button" class="chip" data-addch="">+ Other charge</button></div>`}</div>
    <div class="g3">
      <div class="field"><label>Discount</label><div style="display:flex;gap:6px;align-items:center"><input class="inp" type="number" min="0" data-c="disc" value="${esc(k.disc)}" style="flex:1;min-width:80px" ${dis}><div class="toggle" style="flex:none;width:auto"><button type="button" data-disc="pct" class="${k.discType==='pct'?'on':''}" ${dis}>%</button><button type="button" data-disc="amt" class="${k.discType!=='pct'?'on':''}" ${dis}>₹</button></div></div></div>
      <div class="field" style="grid-column:span 2"><label>Note on the quotation</label><input class="inp" data-c="note" value="${esc(k.note)}" placeholder="Includes ferry and permit; flights extra" ${dis}></div>
    </div>
    <div id="calcSum">${calcSumHTML(k)}</div>
    ${ro?'':`<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:10px"><button class="btn primary" data-calc="save">💾 Save calculation</button><button class="btn blue" data-calc="send">📤 Send quotation (WhatsApp / Email)</button></div>`}
    ${e.calc?.savedAt?`<div class="small muted" style="text-align:right;margin-top:6px">Saved ${esc(fmtDT(e.calc.savedAt))} by ${esc(staffName(e.calc.savedBy))}</div>`:''}
  </div>`;
}
function calcSumHTML(k){
  const t=calcTotals(k), L=calcLines(k);
  return `<div class="calcsum">${L.map(x=>`<div class="cl ${x.kind}"><span>${esc(x.label)}</span><b>${x.amount<0?'− ':''}₹${Math.abs(x.amount).toLocaleString('en-IN',{maximumFractionDigits:2})}</b></div>`).join('')}
    ${t.pax?`<div class="cl per"><span>Per person</span><b>₹${t.per.toLocaleString('en-IN')}</b></div>`:''}</div>`;
}
function wireCalc(box,l,e){
  const k=calcDraft(l,e), sum=()=>{ const el=box.querySelector('#calcSum'); if(el) el.innerHTML=calcSumHTML(k); sel.dirty=true; };
  const redraw=()=>{ const cb=box.querySelector('#calcBox'); if(!cb) return; cb.outerHTML=calcHTML(l,e); wireCalc(box,l,e); sel.dirty=true; };
  box.querySelectorAll('[data-c]').forEach(el=>el.addEventListener(el.tagName==='SELECT'?'change':'input',()=>{
    const f=el.dataset.c; k[f]=['note','pkgId'].includes(f)?el.value:Number(el.value)||0;
    if(f==='pkgId'){ const p=(PKGS?.packages||[]).find(x=>String(x.id)===el.value); if(p?.price){ k.adultPrice=Number(p.price); k.childPrice=Math.round(k.adultPrice*(cfg().childPct??50)/100); } return redraw(); }
    if(f==='adultPrice'&&!e.calc) { const cp=box.querySelector('[data-c="childPrice"]'); k.childPrice=Math.round(k.adultPrice*(cfg().childPct??50)/100); if(cp) cp.value=k.childPrice; }
    sum(); }));
  box.querySelectorAll('[data-ch]').forEach(el=>el.addEventListener(el.tagName==='SELECT'?'change':'input',()=>{ const x=k.charges[Number(el.dataset.ch)]; x[el.dataset.k]=el.dataset.k==='amount'?Number(el.value)||0:el.value; sum(); }));
  box.querySelectorAll('[data-rmch]').forEach(b=>b.onclick=()=>{ k.charges.splice(Number(b.dataset.rmch),1); redraw(); });
  box.querySelectorAll('[data-addch]').forEach(b=>b.onclick=()=>{ const p=chargePresets().find(x=>x.label===b.dataset.addch); k.charges.push(p?{...p}:{label:'',amount:0,per:'total'}); redraw(); });
  box.querySelectorAll('[data-disc]').forEach(b=>b.onclick=()=>{ k.discType=b.dataset.disc; redraw(); });
  box.querySelectorAll('[data-calc]').forEach(b=>b.onclick=async()=>{
    const t=calcTotals(k);
    if(!t.total) return toast('Enter the package price first','err');
    if(k.charges.some(x=>!String(x.label||'').trim()&&Number(x.amount))) return toast('Give each charge a name','err');
    const {enqId,...rest}=k;
    const calc={...rest,charges:k.charges.filter(x=>String(x.label||'').trim()),total:t.total,lines:calcLines(k),savedAt:new Date().toISOString(),savedBy:myEmail};
    b.disabled=true;
    try{
      await persist(l,{enqId:e.id,patch:{calc,qAmount:t.total}});
      sel.dirty=false; sel.calc=null; sel.form=null;
      if(b.dataset.calc==='send'){ render(); const fresh=findEnq(findLead(l.Id),e.id); openSendDocs(findLead(l.Id),fresh,{calc}); }
      else { toast(`Saved — total ₹${t.total.toLocaleString('en-IN')}`,'ok'); render(); }
    }catch(err){ toast('Could not save: '+err.message,'err'); b.disabled=false; }
  });
}

/* ═════════ 📤 Send documents (Enquiry details → 📤 Send documents / Send quotation) ═════════
   Step by step: pick one of the agency's Packages (Travel Agency → Packages), then the documents —
   🗺️ Itinerary, 📘 Brochure, 📝 Quotation (Quotation Team only, on a quotation enquiry) and 📎 any
   other files — then Email (the client's Resend account) and / or WhatsApp. The worker builds and
   sends them (POST /lead-docs/send, lead-docs.js); what went out is then recorded on the enquiry:
   its "Documents sent" list and history, the items it marks as Shared, and — for a quotation — the
   status Sent with today's date and the amount. */
const DOC_KINDS=[
  {key:'itinerary', icon:'🗺️', label:'Itinerary',  desc:'Day-by-day PDF of the package'},
  {key:'brochure',  icon:'📘', label:'Brochure',   desc:"The package's own PDF brochure"},
  {key:'quotation', icon:'📝', label:'Quotation',  desc:'Branded PDF with the quoted price'},
];
const DOC_LABEL={itinerary:'Itinerary',brochure:'Brochure',quotation:'Quotation',other:'Other documents',resource:'Catalogue documents',rates:'B2B rates',packages:'Package PDF'};
function docsText(d){ const k=(d.docs||[]).map(x=>DOC_LABEL[x]||x).join(', ')||'Documents'; return d.pkgName?`${k} (${d.pkgName})`:k; }
function canSendDocs(l){ return canWrite()&&(canEditTc(l)||canQuote()); }
let DOCS=null, PKGS=null;
async function loadPackages(force){ if(PKGS&&!force) return PKGS; PKGS=await api(WORKER+'/lead-docs/packages'); return PKGS; }
function openSendDocs(l,e,o={}){
  if(!canSendDocs(l)) return toast('You cannot send documents to this customer','err');
  const c=custOf(l), quoteOk=canQuote()&&e.kind==='quotation';
  const noWa=!digits(l.Phone)||String(l.Phone||'').startsWith('ig:');
  DOCS={res:new Set(), leadId:l.Id, enqId:e.id, pkg:String(o.calc?.pkgId||e.pkgId||''), docs:new Set(quoteOk?['quotation']:[]), files:[], quoteOk, noWa,
    via:new Set([...(noWa?[]:['whatsapp']),...(c.email?['email']:[])]), email:c.email||'', subject:'', message:'',
    quote:{amount:o.calc?.total||e.qAmount||'', lines:o.calc?.lines||e.calc?.lines||[], currency:'INR', ref:e.qRef&&!/^https?:\/\//.test(e.qRef)?e.qRef:'Q-'+enqCode(l,e), validUntil:addDays(todayStr(),Number(cfg().validDays)||7), note:o.calc?.note||e.calc?.note||'',
      travelDate:e.travelDate||'', nights:e.nights||'', adults:e.adults||'', children:e.children||'', rooms:e.rooms||'', meal:e.meal||'', resort:e.resort||'', islands:(e.islands||[]).join(', ')}};
  modal(`<div class="modal-h"><h3>📤 Send documents — ${esc(nameOf(l))}</h3><button class="xbtn" data-close>✕</button></div>
    <div class="modal-b" id="docBody"><div class="muted small">Loading packages…</div></div>
    <div class="modal-f" id="docFoot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="docGo" disabled>📤 Send</button></div>`);
  document.querySelector('#modalRoot .modal').classList.add('wide');
  $('docGo').onclick=runSendDocs;
  loadPackages().then(()=>{ if(DOCS?.leadId===l.Id){ if(DOCS.pkg&&!(PKGS.packages||[]).some(p=>String(p.id)===DOCS.pkg)) DOCS.pkg='';
    if((PKGS.packages||[]).find(p=>String(p.id)===DOCS.pkg)?.cat) DOCS.docs.add('brochure'); renderSendDocs(); } })
    .catch(err=>{ const b=$('docBody'); if(b) b.innerHTML=`<div class="notice">Could not load the packages: ${esc(err.message)}</div>`; });
}
// 📚 Catalogue documents in the send window: the chosen package's first, then the rest.
function catPickHTML(D){
  const lib=resources(); if(!lib.length) return '';
  const own=r=>'c:'+r.id===String(D.pkg);     // a catalogue package's own PDF goes as its "Package PDF"
  const mine=lib.filter(r=>!own(r)&&D.pkg&&String(r.pkgId||'')===String(D.pkg)), rest=lib.filter(r=>!own(r)&&!mine.includes(r));
  const row=r=>`<label><input type="checkbox" data-dres="${esc(r.id)}" ${D.res.has(String(r.id))?'checked':''}> ${RES_KINDS[r.kind]?.icon||'📄'} ${esc(r.name)} <a class="small" href="${esc(r.url)}" target="_blank" rel="noopener">👁</a></label>`;
  return `<div class="dres-pick"><div class="small b">📚 From the Package Catalogue</div>${mine.map(row).join('')}${rest.length?`<details ${mine.length?'':'open'}><summary class="small muted">${mine.length?'Other documents':'All documents'} (${rest.length})</summary>${rest.map(row).join('')}</details>`:''}</div>`;
}
function docsReady(){
  const D=DOCS; if(!D) return '';
  if(!D.pkg) return 'Choose a package';
  if(!D.docs.size&&!D.files.length&&!D.res.size) return 'Choose what to send';
  if(D.docs.has('quotation')&&!(Number(D.quote.amount)>0)) return 'Enter the quoted amount';
  if(!D.via.size) return 'Choose Email or WhatsApp';
  if(D.via.has('email')&&!/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i.test(D.email.trim())) return "Enter the customer's email";
  return '';
}
function syncDocsGo(){ const b=$('docGo'); if(!b) return; const why=docsReady(); b.disabled=!!why; b.title=why; b.textContent=why&&DOCS.pkg?why:'📤 Send'; }
function renderSendDocs(){
  const D=DOCS, box=$('docBody'); if(!D||!box) return;
  const l=findLead(D.leadId), P=PKGS||{packages:[]};
  const pk=(P.packages||[]).find(p=>String(p.id)===String(D.pkg));
  const step=(n,t,body)=>`<div class="dstep"><div class="dstep-h"><span class="n">${n}</span>${t}</div>${body}</div>`;
  let h=step(1,'Package',`<select class="inp" id="docPkg"><option value="">— choose a package —</option>
      ${(P.packages||[]).map(p=>`<option value="${esc(p.id)}" ${String(D.pkg)===String(p.id)?'selected':''}>${esc(p.name)}${p.nights?` · ${p.nights}N`:''}${p.price?` · ${esc(p.currency)} ${Number(p.price).toLocaleString('en-IN')}`:''}</option>`).join('')}
      <option value="__none" ${D.pkg==='__none'?'selected':''}>No package — only attach files</option></select>
    ${(P.packages||[]).length?'':'<div class="small muted" style="margin-top:6px">No packages yet — upload package PDFs in 📚 Package Catalogue.</div>'}`);
  if(D.pkg){
    const kinds=D.pkg==='__none'?[]:DOC_KINDS.filter(k=>(k.key!=='quotation'||D.quoteOk)&&!(pk?.cat&&k.key==='itinerary'))
      .map(k=>pk?.cat&&k.key==='brochure'?{...k,icon:'🏝️',label:'Package PDF',desc:'The package PDF from the catalogue'}:k);
    h+=step(2,'Documents',`<div class="dkinds">${kinds.map(k=>{ const off=k.key==='brochure'&&!pk?.brochure;
        return `<button type="button" class="dkind ${D.docs.has(k.key)?'on':''}" data-doc="${k.key}" ${off?'disabled title="This package has no PDF brochure"':''}><span class="i">${k.icon}</span><b>${k.label}</b><span class="small muted">${off?'No brochure on this package':k.desc}</span></button>`; }).join('')}
        <label class="dkind file"><span class="i">📎</span><b>Other documents</b><span class="small muted">Rate sheet, visa / permit checklist… (PDF, image, 10 MB each)</span><input type="file" id="docFiles" multiple accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx"></label></div>
      ${catPickHTML(D)}
      ${D.files.length?`<div class="dfiles">${D.files.map((f,i)=>`<span class="dfile">📎 ${esc(f.name)} <button type="button" data-rmfile="${i}" title="Remove">✕</button></span>`).join('')}</div>`:''}
      ${D.docs.has('quotation')?`<div class="dquote"><div class="g3">
          <div class="field"><label>Quoted amount (total) *</label><input class="inp" type="number" min="0" data-q="amount" value="${esc(D.quote.amount)}" placeholder="₹"></div>
          <div class="field"><label>Quotation ref</label><input class="inp" data-q="ref" value="${esc(D.quote.ref)}"></div>
          <div class="field"><label>Valid until</label><input class="inp" type="date" data-q="validUntil" value="${esc(D.quote.validUntil)}" min="${todayStr()}"></div></div>
        <div class="field"><label>Note on the quotation</label><input class="inp" data-q="note" value="${esc(D.quote.note)}" placeholder="Includes ferry tickets and permit; flights extra"></div>
        ${D.quote.lines?.length?`<div class="small" style="color:var(--accent-ink)">🧮 The price breakdown from the Quotation Calculation tab (${D.quote.lines.length} lines) is printed on the PDF.</div>`:''}
        <div class="small muted">Also printed: ${esc([D.quote.travelDate&&fmtDate(D.quote.travelDate), D.quote.nights&&D.quote.nights+' nights', [D.quote.adults&&D.quote.adults+' adults', D.quote.children&&D.quote.children+' children'].filter(Boolean).join(', '), D.quote.rooms&&D.quote.rooms+' rooms', D.quote.meal].filter(Boolean).join(' · ')||'the travel requirements')}</div></div>`:''}`);
  }
  if(D.pkg&&(D.docs.size||D.files.length||D.res.size)){
    const em=P.email||{};
    h+=step(3,'Send via',`<div class="dkinds">
        <button type="button" class="dkind ${D.via.has('email')?'on':''}" data-via="email" ${em.ready?'':'disabled'}><span class="i">✉️</span><b>Email</b><span class="small muted">${em.ready?`From ${esc(em.from)}`:'Connect Resend: Full dashboard → Settings → Integrations'}</span></button>
        <button type="button" class="dkind ${D.via.has('whatsapp')?'on':''}" data-via="whatsapp" ${D.noWa?'disabled':''}><span class="i">💬</span><b>WhatsApp</b><span class="small muted">${D.noWa?'No WhatsApp number':esc(phoneOf(l))}</span></button></div>
      ${D.via.has('email')?`<div class="g2"><div class="field"><label>Email to *</label><input class="inp" type="email" id="docEmail" value="${esc(D.email)}" placeholder="customer@example.com"></div>
        <div class="field"><label>Subject</label><input class="inp" id="docSubject" value="${esc(D.subject)}" placeholder="${esc(pk?pk.name+' — '+[...D.docs].map(k=>DOC_LABEL[k]).join(', '):'Documents')}"></div></div>`:''}
      <div class="field"><label>Message</label><textarea class="inp" id="docMsg" rows="4" placeholder="Dear ${esc(nameOf(l))}, please find attached…">${esc(D.message)}</textarea>
        <div class="small muted">Left empty, a short greeting naming the documents and the package is sent.</div></div>
      ${D.via.has('whatsapp')?'<div class="small muted">💬 WhatsApp only delivers within 24 hours of the customer\'s last message — after that, use Email or send them a template first.</div>':''}`);
  }
  box.innerHTML=h;
  const re=()=>{ renderSendDocs(); };
  box.querySelector('#docPkg').onchange=ev=>{ D.pkg=ev.target.value; const p=(PKGS.packages||[]).find(x=>String(x.id)===D.pkg);
    if(D.pkg==='__none') D.docs.clear(); else{ if(!p?.brochure) D.docs.delete('brochure'); if(p?.cat){ D.docs.delete('itinerary'); D.docs.add('brochure'); } } re(); };
  box.querySelectorAll('[data-doc]').forEach(b=>b.onclick=()=>{ const k=b.dataset.doc; D.docs.has(k)?D.docs.delete(k):D.docs.add(k); re(); });
  box.querySelectorAll('[data-via]').forEach(b=>b.onclick=()=>{ const k=b.dataset.via; D.via.has(k)?D.via.delete(k):D.via.add(k); re(); });
  box.querySelectorAll('[data-dres]').forEach(cb=>cb.onchange=()=>{ const v=cb.dataset.dres; cb.checked?D.res.add(v):D.res.delete(v); re(); });
  box.querySelectorAll('[data-rmfile]').forEach(b=>b.onclick=()=>{ D.files.splice(Number(b.dataset.rmfile),1); re(); });
  const fi=box.querySelector('#docFiles'); if(fi) fi.onchange=()=>{ for(const f of fi.files){ if(f.size>10e6){ toast(`${f.name} is larger than 10 MB`,'err'); continue; } if(D.files.length>=5){ toast('At most 5 files','err'); break; } D.files.push(f); } re(); };
  box.querySelectorAll('[data-q]').forEach(i=>i.oninput=()=>{ D.quote[i.dataset.q]=i.value;
    // A total changed by hand no longer matches the calculated lines: they are left off the PDF.
    if(i.dataset.q==='amount'&&D.quote.lines?.length&&Number(i.value)!==Number(D.quote.lines[D.quote.lines.length-1].amount)){ D.quote.lines=[]; renderSendDocs(); $('docBody').querySelector('[data-q="amount"]')?.focus(); return; }
    syncDocsGo(); });
  [['docEmail','email'],['docSubject','subject'],['docMsg','message']].forEach(([id,k])=>{ const i=box.querySelector('#'+id); if(i) i.oninput=()=>{ D[k]=i.value; syncDocsGo(); }; });
  syncDocsGo();
}
async function runSendDocs(){
  const D=DOCS; if(!D||docsReady()) return;
  const l=findLead(D.leadId); if(!l) return;
  const e=findEnq(l,D.enqId), pk=(PKGS?.packages||[]).find(p=>String(p.id)===String(D.pkg));
  const fd=new FormData();
  fd.append('lead_id',l.Id);
  if(pk) fd.append('package_id',pk.id);
  fd.append('docs',[...D.docs].join(','));
  fd.append('via',[...D.via].join(','));
  if(D.via.has('email')){ fd.append('email',D.email.trim()); fd.append('subject',D.subject.trim()); }
  fd.append('message',D.message.trim());
  if(D.docs.has('quotation')) fd.append('quote',JSON.stringify(D.quote));
  D.files.forEach(f=>fd.append('files',f,f.name));
  if(D.res.size) fd.append('resources',[...D.res].join(','));
  const btn=$('docGo'); btn.disabled=true; btn.textContent='Sending…';
  let d;
  try{
    const r=await fetch(WORKER+'/lead-docs/send',{method:'POST',headers:authH(),body:fd});
    d=await r.json().catch(()=>({}));
    if(!r.ok&&!d.email&&!d.whatsapp) throw new Error(d.error||('HTTP '+r.status));
  }catch(err){ toast('Not sent: '+err.message,'err'); syncDocsGo(); return; }
  const via=[d.email?.ok&&'Email', d.whatsapp?.ok&&'WhatsApp'].filter(Boolean);
  let recorded='';
  if(via.length){
    const kinds=[...new Set((d.docs||[]).map(x=>x.kind).concat((d.links||[]).map(x=>x.kind)))];
    const rec={pkg:pk?String(pk.id):'', pkgName:pk?.name||'', docs:kinds, files:(d.docs||[]).map(x=>x.name), via, res:[...D.res],
      email:d.email?.ok?d.email.to:'', wa:d.whatsapp?.ok?String(l.Phone||''):''};
    const patch={};
    if(!e.derived&&e.kind!=='quotation'){
      const add=kinds.filter(k=>k==='itinerary'||k==='brochure'); if(pk) add.push('packages');
      const shared=[...new Set([...(e.shared||[]),...add.filter(k=>(e.asks||[]).includes(k))])];
      if(shared.length!==(e.shared||[]).length){ patch.shared=shared; patch.shareVia=via.join(' + '); }
    }
    if(!e.derived&&e.kind==='quotation'&&kinds.includes('quotation')&&canQuote()){
      if(OPEN_Q.includes(e.status)) patch.status='sent';
      patch.qSentAt=todayStr(); patch.qAmount=Number(D.quote.amount)||e.qAmount||0; if(D.quote.ref) patch.qRef=D.quote.ref.trim();
      if(!e.qAssignee) patch.qAssignee=myEmail;
    }
    try{ await persist(l,{enqId:e.id,patch,docs:rec}); recorded='ok'; }
    catch(err){ recorded=err.message; }
    if(sel&&sel.leadId===l.Id){ sel.form=null; sel.dirty=false; }
    render();
  }
  const line=(icon,t,r)=>r?`<div class="dres ${r.ok?'ok':'bad'}">${icon} <b>${t}</b> — ${r.ok?`sent${r.to?' to '+esc(r.to):''}${r.sent?` (${r.sent} message${r.sent>1?'s':''})`:''}`:'not sent: '+esc(r.error||'')}</div>`:'';
  $('docBody').innerHTML=`<div class="dresults">
    ${line('✉️','Email',d.email)}${line('💬','WhatsApp',d.whatsapp)}
    ${(d.docs||[]).length?`<div class="small muted" style="margin-top:6px">Documents: ${(d.docs||[]).map(x=>esc(x.name)).join(', ')}</div>`:''}
    ${(d.links||[]).length?`<div class="small muted">Sent as a link (the file could not be downloaded): ${(d.links||[]).map(x=>esc(x.label)).join(', ')}</div>`:''}
    ${(d.skipped||[]).map(x=>`<div class="small" style="color:#8A4B08">⚠️ ${esc(DOC_LABEL[x.doc]||x.doc)}: ${esc(x.reason)}</div>`).join('')}
    ${recorded==='ok'?`<div class="notice green" style="margin-top:10px">✓ Recorded on the enquiry${e.kind==='quotation'&&(d.docs||[]).some(x=>x.kind==='quotation')&&canQuote()?' — quotation marked Sent today':''}.</div>`
      :recorded?`<div class="notice" style="margin-top:10px">Sent, but it could not be recorded on the enquiry: ${esc(recorded)}</div>`:''}</div>`;
  $('docFoot').innerHTML=`${via.length<(d.email?1:0)+(d.whatsapp?1:0)?'<button class="btn" id="docRetry">↩ Back</button>':''}<button class="btn primary" data-close>Done</button>`;
  $('docFoot').querySelector('[data-close]').onclick=closeModal;
  const rb=$('docRetry'); if(rb) rb.onclick=()=>{ $('docFoot').innerHTML='<button class="btn" data-close>Cancel</button><button class="btn primary" id="docGo">📤 Send</button>'; $('docFoot').querySelector('[data-close]').onclick=closeModal; $('docGo').onclick=runSendDocs; if(via.includes('Email')) D.via.delete('email'); if(via.includes('WhatsApp')) D.via.delete('whatsapp'); renderSendDocs(); };
  toast(via.length?`Sent by ${via.join(' & ')}`:'Not sent',via.length?'ok':'err');
}

/* ═════════ ✉️ Send message (WhatsApp / Email) ═════════
   A plain message to the customer by WhatsApp (in the WhatsApp Inbox conversation) and / or Email
   (the client's Resend account) — POST /lead-docs/send with mode=message, then logged on the enquiry. */
let MSG=null;
function msgTemplates(l){
  const n=nameOf(l).split(' ')[0]||'there', ag=cfg().name||'Scallops';
  return [['👋 Follow-up',`Hi ${n}, just following up on your Lakshadweep enquiry. Is there anything else you would like to know?`],
    ['📞 Call back',`Hi ${n}, we tried to reach you about your enquiry. Please let us know a good time to call.`],
    ['✅ Received',`Hi ${n}, thank you for your enquiry. Our team is preparing the details and will get back to you shortly.`],
    ['📋 Documents',`Hi ${n}, to process your Lakshadweep permit we need a copy of the ID proof of each traveller.`],
    ['🙏 Thanks',`Thank you for choosing ${ag}, ${n}! We look forward to hosting you.`]];
}
function openSendMessage(l,e){
  if(!canSendDocs(l)) return toast('You cannot message this customer','err');
  const c=custOf(l), noWa=!digits(l.Phone)||String(l.Phone||'').startsWith('ig:');
  MSG={leadId:l.Id, enqId:e.id, noWa, via:new Set(noWa?(c.email?['email']:[]):['whatsapp']), email:c.email||'', subject:'', text:''};
  modal(`<div class="modal-h"><h3>✉️ Send message — ${esc(nameOf(l))}</h3><button class="xbtn" data-close>✕</button></div>
    <div class="modal-b" id="msgBody"></div>
    <div class="modal-f" id="msgFoot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="msgGo" disabled>✉️ Send</button></div>`);
  $('msgGo').onclick=runSendMessage;
  renderSendMessage();
  loadPackages().then(()=>{ if(MSG?.leadId===l.Id) renderSendMessage(); }).catch(()=>{});
}
function msgReady(){
  const M=MSG; if(!M) return '';
  if(!M.via.size) return 'Choose WhatsApp or Email';
  if(M.via.has('email')&&!/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i.test(M.email.trim())) return "Enter the customer's email";
  if(!M.text.trim()) return 'Write the message';
  return '';
}
function syncMsgGo(){ const b=$('msgGo'); if(!b) return; const why=msgReady(); b.disabled=!!why; b.title=why; b.textContent=why||'✉️ Send'; }
function renderSendMessage(){
  const M=MSG, box=$('msgBody'); if(!M||!box) return;
  const l=findLead(M.leadId), em=PKGS?.email||null, emOff=em&&!em.ready;
  box.innerHTML=`<div class="field"><label>Send via</label><div class="dkinds">
      <button type="button" class="dkind ${M.via.has('whatsapp')?'on':''}" data-mvia="whatsapp" ${M.noWa?'disabled':''}><span class="i">💬</span><b>WhatsApp</b><span class="small muted">${M.noWa?'No WhatsApp number':esc(phoneOf(l))}</span></button>
      <button type="button" class="dkind ${M.via.has('email')?'on':''}" data-mvia="email" ${emOff?'disabled':''}><span class="i">✉️</span><b>Email</b><span class="small muted">${emOff?'Connect Resend: Full dashboard → Settings → Integrations':em?`From ${esc(em.from)}`:'Via Resend'}</span></button></div></div>
    ${M.via.has('email')?`<div class="g2"><div class="field"><label>Email to *</label><input class="inp" type="email" id="msgEmail" value="${esc(M.email)}" placeholder="customer@example.com"></div>
      <div class="field"><label>Subject</label><input class="inp" id="msgSubject" value="${esc(M.subject)}" placeholder="Message from ${esc(cfg().name||'Scallops')}"></div></div>`:''}
    <div class="field"><label>Quick messages</label><div class="chips">${msgTemplates(l).map(([k],i)=>`<button type="button" class="chip" data-mtpl="${i}">${esc(k)}</button>`).join('')}</div></div>
    <div class="field"><label>Message *</label><textarea class="inp" id="msgText" rows="5" maxlength="4000" placeholder="Type your message…">${esc(M.text)}</textarea></div>
    ${M.via.has('whatsapp')?'<div class="small muted">💬 WhatsApp only delivers within 24 hours of the customer\'s last message — after that, use Email or send them a template from the Inbox.</div>':''}`;
  box.querySelectorAll('[data-mvia]').forEach(b=>b.onclick=()=>{ const k=b.dataset.mvia; M.via.has(k)?M.via.delete(k):M.via.add(k); renderSendMessage(); });
  box.querySelectorAll('[data-mtpl]').forEach(b=>b.onclick=()=>{ M.text=msgTemplates(l)[Number(b.dataset.mtpl)][1]; renderSendMessage(); });
  [['msgEmail','email'],['msgSubject','subject'],['msgText','text']].forEach(([id,k])=>{ const i=box.querySelector('#'+id); if(i) i.oninput=()=>{ M[k]=i.value; syncMsgGo(); }; });
  syncMsgGo();
}
async function runSendMessage(){
  const M=MSG; if(!M||msgReady()) return;
  const l=findLead(M.leadId); if(!l) return;
  const e=findEnq(l,M.enqId)||active(l);
  const fd=new FormData();
  fd.append('lead_id',l.Id); fd.append('mode','message'); fd.append('via',[...M.via].join(','));
  if(M.via.has('email')){ fd.append('email',M.email.trim()); fd.append('subject',M.subject.trim()); }
  fd.append('message',M.text.trim());
  const btn=$('msgGo'); btn.disabled=true; btn.textContent='Sending…';
  let d; try{ d=await postDocs(fd); }catch(err){ toast('Not sent: '+err.message,'err'); syncMsgGo(); return; }
  const via=[d.email?.ok&&'Email', d.whatsapp?.ok&&'WhatsApp'].filter(Boolean);
  let recorded='';
  if(via.length){
    try{ await persist(l,{enqId:e.id,patch:{},msg:{via,text:M.text.trim(),email:d.email?.ok?d.email.to:''}}); recorded='ok'; }catch(err){ recorded=err.message; }
    // A new email address typed here is kept on the customer.
    if(d.email?.ok&&!custOf(l).email) persist(l,{enqId:e.id,patch:{},cust:{email:d.email.to}}).catch(()=>{});
    render();
  }
  const line=(icon,t,r)=>r?`<div class="dres ${r.ok?'ok':'bad'}">${icon} <b>${t}</b> — ${r.ok?`sent${r.to?' to '+esc(r.to):''}`:'not sent: '+esc(r.error||'')}</div>`:'';
  $('msgBody').innerHTML=`<div class="dresults">${line('💬','WhatsApp',d.whatsapp)}${line('✉️','Email',d.email)}
    ${recorded==='ok'?'<div class="notice green" style="margin-top:10px">✓ Recorded on the enquiry.</div>':recorded?`<div class="notice" style="margin-top:10px">Sent, but it could not be recorded: ${esc(recorded)}</div>`:''}</div>`;
  $('msgFoot').innerHTML='<button class="btn primary" data-close>Done</button>';
  $('msgFoot').querySelector('[data-close]').onclick=closeModal;
  toast(via.length?`Sent by ${via.join(' & ')}`:'Not sent',via.length?'ok':'err');
}

/* ═════════ 📎 Enquiry documents + ✉️ Email with attachments (Enquiry details → ✉️ Email) ═════════
   Documents can be attached to an enquiry (PDF, JPG, PNG, DOCX — 10 MB each, kept in the CRM's own
   storage, visible only to signed-in staff). ✉️ Email opens a composer that gathers what is already
   on the enquiry — its attached documents, the package PDF, the quotation PDF and the catalogue
   documents sent before — checks each one on the server (still there? type? size?) and lets the
   user review the message and the files before sending:
     • ✉️ Send from CRM — the server reads the files from storage and sends them by the client's
       email account (Full dashboard → Settings → Integrations → Resend), replies to the sender address;
     • 🪟 Open in Outlook — an .eml draft with the files already attached opens in Outlook / Apple
       Mail, to send from the user's own mailbox.
   Either way it is recorded on the enquiry ("Emails" and the Activity History). lead-email.js. */
const ENQ_FILES_MAX=30, ENQ_FILE_MAX=10*1024*1024, EMAIL_TOTAL_MAX=25*1024*1024;
const ENQ_FILE_ACCEPT='.pdf,.jpg,.jpeg,.png,.docx';
const FILE_ICON={pdf:'📄',jpg:'🖼️',png:'🖼️',docx:'📝'};
function enqFilesHTML(l,e){
  const files=e.files||[], can=canSendDocs(l);
  if(!files.length&&!can) return '';
  return `<div class="enqfiles"><div class="enqfiles-h"><b>📎 Documents</b><span class="small muted">${files.length?files.length+' on this enquiry':'None yet'}</span>
      ${can?(e.derived?'<span class="small muted">Capture the enquiry to attach documents</span>':`<label class="btn sm">＋ Attach<input type="file" id="enqFileIn" multiple accept="${ENQ_FILE_ACCEPT}" hidden></label>`):''}</div>
    ${files.map(f=>`<div class="enqfile"><span>${FILE_ICON[f.type]||'📄'}</span><span class="nm" title="${esc(f.name)}"><b>${esc(f.name)}</b><span class="small muted">${esc(fmtSize(f.size))} · ${esc(staffName(f.by))}</span></span>
      <button type="button" class="btn sm" data-act="fileview" data-key="${esc(f.key)}" title="Open">👁</button>${can?`<button type="button" class="btn sm" data-act="fileremove" data-key="${esc(f.key)}" title="Remove">✕</button>`:''}</div>`).join('')}
    ${can&&!e.derived?'<div class="small muted">PDF, JPG, PNG or DOCX · up to 10 MB each. ✉️ Email attaches them for you.</div>':''}</div>`;
}
// Uploads to the CRM's storage, then adds them to the enquiry in one save. → how many were attached.
async function attachEnqFiles(l,e,files){
  const ok=[], bad=[];
  for(const f of files){
    if(!/\.(pdf|jpe?g|png|docx)$/i.test(f.name)){ bad.push(`${f.name}: only PDF, JPG, PNG or DOCX`); continue; }
    if(f.size>ENQ_FILE_MAX){ bad.push(`${f.name}: larger than 10 MB`); continue; }
    if((e.files||[]).length+ok.length>=ENQ_FILES_MAX){ bad.push(`${f.name}: at most ${ENQ_FILES_MAX} documents on an enquiry`); continue; }
    const fd=new FormData(); fd.append('file',f,f.name); fd.append('lead_id',l.Id);
    try{ const r=await fetch(WORKER+'/lead-docs/enq-upload',{method:'POST',headers:authH(),body:fd}); const d=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(d.error||('HTTP '+r.status)); ok.push(d.file); }
    catch(err){ bad.push(`${f.name}: ${err.message}`); }
  }
  if(bad.length) toast(bad.join(' · '),'err');
  if(ok.length) await persist(l,{enqId:e.id,patch:{},fileAdd:ok});
  return ok.length;
}
async function removeEnqFile(l,e,key,btn){
  const f=(e.files||[]).find(x=>x.key===key); if(!f) return;
  if(!confirm(`Remove "${f.name}" from this enquiry? The file is deleted.`)) return;
  if(btn) btn.disabled=true;
  try{ await persist(l,{enqId:e.id,patch:{},fileRemove:key}); api(WORKER+'/lead-docs/enq-remove',{method:'POST',body:JSON.stringify({key})}).catch(()=>{}); toast('Document removed','ok'); render(); }
  catch(err){ toast('Could not remove: '+err.message,'err'); if(btn) btn.disabled=false; }
}
// Private files: fetched with the session, opened from memory (no public link exists).
async function viewEnqFile(key){
  const w=window.open('','_blank');
  try{ const r=await fetch(`${WORKER}/lead-docs/enq-file?key=${encodeURIComponent(key)}`,{headers:authH()});
    if(!r.ok){ const d=await r.json().catch(()=>({})); throw new Error(d.error||('HTTP '+r.status)); }
    const url=URL.createObjectURL(await r.blob()); if(w) w.location=url; else location.assign(url); setTimeout(()=>URL.revokeObjectURL(url),60000); }
  catch(err){ if(w) w.close(); toast('Could not open: '+err.message,'err'); }
}
// The quotation as the Send documents window builds it, for the quotation PDF.
function quoteOf(l,e){
  return {amount:e.qAmount||e.calc?.total||0, lines:e.calc?.lines||[], currency:'INR', ref:e.qRef&&!/^https?:\/\//.test(e.qRef)?e.qRef:'Q-'+enqCode(l,e),
    validUntil:addDays(todayStr(),Number(cfg().validDays)||7), note:e.calc?.note||'', travelDate:e.travelDate||'', nights:e.nights||'', adults:e.adults||'',
    children:e.children||'', rooms:e.rooms||'', meal:e.meal||'', resort:e.resort||'', islands:(e.islands||[]).join(', ')};
}
// What is already on the enquiry, as attachments: its documents, package PDF, quotation, catalogue documents sent.
function enqAttachments(l,e){
  const out=[], seen=new Set(), push=(id,a)=>{ if(seen.has(id)) return; seen.add(id); out.push({id,on:true,src:'enquiry',...a}); };
  (e.files||[]).forEach(f=>push('f:'+f.key,{item:{t:'file',key:f.key,name:f.name},name:f.name,icon:FILE_ICON[f.type]||'📄',from:'Attached to the enquiry'}));
  const pk=(PKGS?.packages||[]).find(p=>String(p.id)===String(e.pkgId||''));
  if(pk&&pk.brochure) push('p:'+pk.id,{item:{t:'pkg',id:String(pk.id)},name:pk.name,icon:'🏝️',from:pk.cat?'Package PDF':'Package brochure'});
  if(e.kind==='quotation'&&Number(e.qAmount||e.calc?.total)>0) push('q',{item:{t:'quote',pkgId:pk?String(pk.id):'',quote:quoteOf(l,e)},name:`Quotation ${quoteOf(l,e).ref}`,icon:'📝',from:`Quotation PDF · ${money(e.qAmount||e.calc?.total)}`});
  const sent=[...new Set((e.docsSent||[]).flatMap(d=>d.res||[]))];
  for(const id of sent){ const r=resources().find(x=>String(x.id)===String(id)); push('r:'+id,{item:{t:'res',id:String(id)},name:r?.name||'Catalogue document',icon:RES_KINDS[r?.kind]?.icon||'📚',from:'Sent before · Package Catalogue'}); }
  return out;
}
let EM=null;
function openEmail(l,e){
  if(!canSendDocs(l)) return toast('You cannot email this customer','err');
  const c=custOf(l), ag=cfg().name||clientRecord?.client_name||'Scallops';
  EM={leadId:l.Id, enqId:e.id, to:c.email||'', cc:'', subject:`Your Lakshadweep enquiry #${enqCode(l,e)} — ${ag}`,
    message:`Dear ${nameOf(l)||'Sir / Madam'},\n\nPlease find the documents for your Lakshadweep trip attached.\nDo reply to this email or call us if you have any questions.\n\nRegards,\n${ag}`,
    atts:[], checked:{}, checking:false, busy:false};
  modal(`<div class="modal-h"><h3>✉️ Email — ${esc(nameOf(l))}</h3><button class="xbtn" data-close>✕</button></div>
    <div class="modal-b" id="emBody"><div class="muted small">Gathering the enquiry's documents…</div></div>
    <div class="modal-f" id="emFoot"><button class="btn" data-close>Cancel</button><button class="btn" id="emOutlook" disabled>🪟 Open in Outlook</button><button class="btn primary" id="emSend" disabled>✉️ Send from CRM</button></div>`);
  document.querySelector('#modalRoot .modal').classList.add('wide');
  $('emSend').onclick=()=>runEmail('send'); $('emOutlook').onclick=()=>runEmail('eml');
  loadPackages().catch(()=>{}).finally(()=>{ if(EM?.leadId!==l.Id) return; EM.atts=enqAttachments(l,findEnq(l,e.id)||e); renderEmail(); checkEmail(); });
}
// Asks the server about each attachment (still in storage? type? size?) — the review the user sees.
async function checkEmail(){
  const M=EM; if(!M) return;
  const todo=M.atts.filter(a=>!M.checked[a.id]); if(!todo.length) return renderEmail();
  M.checking=true; renderEmail();
  try{ const d=await api(WORKER+'/lead-docs/email',{method:'POST',body:JSON.stringify({mode:'check',lead_id:M.leadId,enq_id:M.enqId,items:todo.map(a=>a.item)})});
    if(EM!==M) return;
    todo.forEach((a,i)=>{ const r=(d.items||[])[i]||{ok:false,error:'Not checked'}; M.checked[a.id]=r; if(!r.ok) a.on=false; }); }
  catch(err){ if(EM===M) todo.forEach(a=>{ M.checked[a.id]={ok:false,error:'Could not check: '+err.message}; a.on=false; }); }
  M.checking=false; renderEmail();
}
function emailTotal(){ return EM.atts.filter(a=>a.on&&EM.checked[a.id]?.ok).reduce((n,a)=>n+(EM.checked[a.id].size||0),0); }
function emailReady(mode){
  const M=EM; if(!M) return 'Not ready';
  if(M.checking) return 'Checking the documents…';
  if(M.busy) return 'Working…';
  const to=M.to.split(/[,;\s]+/).filter(Boolean), cc=M.cc.split(/[,;\s]+/).filter(Boolean);
  if(mode==='send'&&!to.length) return "Enter the customer's email";
  if([...to,...cc].some(x=>!validEmail(x))) return 'Check the email addresses';
  if(!M.subject.trim()) return 'Write a subject';
  if(M.atts.filter(a=>a.on).length>10) return 'At most 10 attachments';
  if(emailTotal()>EMAIL_TOTAL_MAX) return 'Attachments over 25 MB';
  if(mode==='send'&&PKGS?.email&&!PKGS.email.ready) return 'Email not connected';
  return '';
}
function syncEmailBtns(){
  const s=$('emSend'), o=$('emOutlook'); if(!s||!EM) return;
  const ws=emailReady('send'), wo=emailReady('eml'), n=EM.atts.filter(a=>a.on).length;
  s.disabled=!!ws; s.title=ws||`Send from ${PKGS?.email?.from||'the CRM'}`; s.textContent=ws&&ws!=='Write a subject'?(ws==='Email not connected'?'✉️ Send from CRM (not connected)':'✉️ Send from CRM'):`✉️ Send from CRM${n?` · ${n} file${n>1?'s':''}`:''}`;
  o.disabled=!!wo; o.title=wo||'Download a draft with the files attached — opens in Outlook / Apple Mail';
  const m=$('emMeter'); if(m){ const t=emailTotal(); m.innerHTML=`<span class="bar"><i style="width:${Math.min(100,t/EMAIL_TOTAL_MAX*100)}%"></i></span> ${fmtSize(t)||'0 KB'} of 25 MB`; m.classList.toggle('over',t>EMAIL_TOTAL_MAX); }
}
function renderEmail(){
  const M=EM, box=$('emBody'); if(!M||!box) return;
  const l=findLead(M.leadId), em=PKGS?.email;
  const lib=resources().filter(r=>!M.atts.some(a=>a.id==='r:'+r.id));
  const row=a=>{ const ck=M.checked[a.id], bad=ck&&!ck.ok;
    return `<label class="ematt ${bad?'bad':''}"><input type="checkbox" data-ematt="${esc(a.id)}" ${a.on?'checked':''} ${bad||!ck?'disabled':''}>
      <span class="ic">${a.icon}</span><span class="nm"><b>${esc(ck?.ok?ck.name:a.name)}</b><span class="small muted">${esc(a.from)}</span></span>
      <span class="small ${bad?'err':'muted'}">${!ck?'checking…':bad?'⚠️ '+esc(ck.error):esc(fmtSize(ck.size))}</span>
      ${a.src==='new'?`<button type="button" class="btn sm" data-emrm="${esc(a.id)}" title="Take off this email">✕</button>`:''}</label>`; };
  box.innerHTML=`${em&&!em.ready?`<div class="notice">✉️ <b>Send from CRM</b> needs the email account connected (Full dashboard → Settings → Integrations → Resend). You can still use <b>🪟 Open in Outlook</b>.</div>`:''}
    <div class="g2"><div class="field"><label>To *</label><input class="inp" type="email" id="emTo" value="${esc(M.to)}" placeholder="customer@example.com"></div>
      <div class="field"><label>Cc</label><input class="inp" id="emCc" value="${esc(M.cc)}" placeholder="optional — separate with commas"></div></div>
    <div class="field"><label>Subject *</label><input class="inp" id="emSubject" value="${esc(M.subject)}" maxlength="200"></div>
    <div class="field"><label>Message</label><textarea class="inp" id="emMsg" rows="6" maxlength="8000">${esc(M.message)}</textarea></div>
    <div class="field"><label>Attachments <span class="muted small">— review before sending; untick what should not go</span></label>
      <div class="ematts">${M.atts.length?M.atts.map(row).join(''):'<div class="small muted">No documents on this enquiry yet — add some below.</div>'}</div>
      <div class="emadd"><label class="btn sm">📎 Add from computer<input type="file" id="emFiles" multiple accept="${ENQ_FILE_ACCEPT}" hidden></label>
        ${lib.length?`<select class="inp" id="emLib" style="max-width:260px"><option value="">📚 Add from the Package Catalogue…</option>${lib.map(r=>`<option value="${esc(r.id)}">${RES_KINDS[r.kind]?.icon||'📄'} ${esc(r.name)}</option>`).join('')}</select>`:''}
        <span class="emmeter" id="emMeter"></span></div>
      <div class="small muted">PDF, JPG, PNG or DOCX · 10 MB each · 25 MB in all. Files added from the computer are also kept on the enquiry.</div></div>
    <div class="small muted">✉️ <b>Send from CRM</b>: from ${esc(em?.from||'your email account')}${cfg().senderEmail?`, replies go to ${esc(cfg().senderEmail)}`:''}. 🪟 <b>Open in Outlook</b>: downloads a draft with the files attached — open it, check it, press Send in Outlook.</div>`;
  [['emTo','to'],['emCc','cc'],['emSubject','subject'],['emMsg','message']].forEach(([id,k])=>{ const i=box.querySelector('#'+id); i.oninput=()=>{ M[k]=i.value; syncEmailBtns(); }; });
  box.querySelectorAll('[data-ematt]').forEach(cb=>cb.onchange=()=>{ const a=M.atts.find(x=>x.id===cb.dataset.ematt); if(a) a.on=cb.checked; syncEmailBtns(); });
  box.querySelectorAll('[data-emrm]').forEach(b=>b.onclick=ev=>{ ev.preventDefault(); M.atts=M.atts.filter(a=>a.id!==b.dataset.emrm); renderEmail(); });
  const lb=box.querySelector('#emLib'); if(lb) lb.onchange=()=>{ const r=resources().find(x=>String(x.id)===lb.value); if(!r) return;
    M.atts.push({id:'r:'+r.id,on:true,src:'new',item:{t:'res',id:String(r.id)},name:r.name,icon:RES_KINDS[r.kind]?.icon||'📚',from:'Package Catalogue'}); checkEmail(); };
  const fi=box.querySelector('#emFiles'); if(fi) fi.onchange=async()=>{ const fs=[...fi.files]; fi.value=''; if(!fs.length) return;
    const l2=findLead(M.leadId), e2=findEnq(l2,M.enqId); const before=new Set((e2.files||[]).map(f=>f.key));
    M.busy=true; syncEmailBtns();
    try{ if(await attachEnqFiles(l2,e2,fs)){ if(sel&&sel.leadId===M.leadId&&!sel.dirty) renderDetail(); } }catch(err){ toast('Not attached: '+err.message,'err'); }
    M.busy=false; if(EM!==M) return;
    for(const f of findEnq(findLead(M.leadId),M.enqId).files||[]) if(!before.has(f.key)) M.atts.push({id:'f:'+f.key,on:true,src:'enquiry',item:{t:'file',key:f.key,name:f.name},name:f.name,icon:FILE_ICON[f.type]||'📄',from:'Added now · kept on the enquiry'});
    checkEmail(); };
  syncEmailBtns();
}
async function runEmail(mode){
  const M=EM; if(!M||emailReady(mode)) return;
  const l=findLead(M.leadId); if(!l) return;
  const e=findEnq(l,M.enqId)||active(l), atts=M.atts.filter(a=>a.on&&M.checked[a.id]?.ok);
  const body={mode, lead_id:l.Id, enq_id:e.id, to:M.to, cc:M.cc, subject:M.subject.trim(), message:M.message.trim(), items:atts.map(a=>a.item)};
  M.busy=true; syncEmailBtns(); const b=$(mode==='send'?'emSend':'emOutlook'); if(b) b.textContent=mode==='send'?'Sending…':'Preparing…';
  let rec;
  try{
    const r=await fetch(WORKER+'/lead-docs/email',{method:'POST',headers:authH({'Content-Type':'application/json'}),body:JSON.stringify(body)});
    if(!r.ok){ const d=await r.json().catch(()=>({}));
      // A document went missing since the review: show which, and let the user decide.
      if(Array.isArray(d.items)) atts.forEach((a,i)=>{ const x=d.items[i]; if(x){ M.checked[a.id]=x; if(!x.ok) a.on=false; } });
      throw new Error(d.error||('HTTP '+r.status)); }
    const to=M.to.split(/[,;\s]+/).filter(Boolean), cc=M.cc.split(/[,;\s]+/).filter(Boolean);
    if(mode==='eml'){
      const blob=await r.blob(), name=(body.subject.slice(0,60).replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-')||'Email')+'.eml';
      const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),60000);
      rec={via:'outlook',to,cc,subject:body.subject,files:atts.map(x=>M.checked[x.id].name),total:emailTotal(),file:name};
    }else{
      const d=await r.json().catch(()=>({}));
      rec={via:'crm',to:d.to||to,cc:d.cc||cc,subject:body.subject,files:d.files||atts.map(x=>M.checked[x.id].name),total:d.total||emailTotal()};
    }
  }catch(err){ M.busy=false; toast((mode==='send'?'Not sent: ':'Draft not created: ')+err.message,'err'); renderEmail(); return; }
  let recorded='';
  try{ await persist(l,{enqId:e.id,patch:{},mail:rec}); recorded='ok';
    if(rec.to[0]&&!custOf(l).email) persist(l,{enqId:e.id,patch:{},cust:{email:rec.to[0]}}).catch(()=>{}); }
  catch(err){ recorded=err.message; }
  if(sel&&sel.leadId===l.Id){ sel.form=null; sel.dirty=false; }
  render();
  const files=rec.files.length?`<div class="small muted" style="margin-top:6px">📎 ${rec.files.map(esc).join(', ')} · ${esc(fmtSize(rec.total)||'0 KB')}</div>`:'<div class="small muted">No attachments.</div>';
  $('emBody').innerHTML=`<div class="dresults">${rec.via==='crm'
      ?`<div class="dres ok">✉️ <b>Sent from the CRM</b> to ${esc(rec.to.join(', '))}${rec.cc.length?` (cc ${esc(rec.cc.join(', '))})`:''}</div>`
      :`<div class="dres ok">🪟 <b>Outlook draft downloaded</b> — ${esc(rec.file)}</div>
        <div class="small">Open the downloaded file (double-click it, or from the browser's downloads). Outlook or Apple Mail opens a new email with the files attached — check it and press <b>Send</b> there.</div>`}
    ${files}
    ${recorded==='ok'?'<div class="notice green" style="margin-top:10px">✓ Recorded on the enquiry (Emails and Activity History).</div>':`<div class="notice" style="margin-top:10px">Done, but it could not be recorded on the enquiry: ${esc(recorded)}</div>`}</div>`;
  $('emFoot').innerHTML='<button class="btn primary" data-close>Done</button>';
  $('emFoot').querySelector('[data-close]').onclick=closeModal;
  EM=null;
  toast(rec.via==='crm'?'Email sent':'Outlook draft downloaded','ok');
}

/* ═════════ ⬆️ Import leads from a CSV file (Enquiries tab) ═════════
   One row per customer: name and phone, plus any of customer type, agency, email, city, lead
   source, notes and telecaller. Columns are matched by their heading and can be changed before
   importing. Numbers already in the list are skipped. The new customers show under
   "To capture" for the telecallers to call; CreatedVia is 'import'. */
const IMP_FIELDS=[
  ['name','Customer name',/^(customer\s*)?(full\s*)?name$|^customer$|^contact\s*name$/i],
  ['phone','Phone / WhatsApp *',/phone|mobile|whats\s*app|contact\s*(no|number)|^number$|^tel/i],
  ['type','B2B / B2C',/b2b|b2c|customer\s*type|^type$|category/i],
  ['agency','Agency',/agency|company|firm|business/i],
  ['email','Email',/e-?mail/i],
  ['city','City',/city|place|location|district/i],
  ['source','Lead source',/source|channel|campaign/i],
  ['note','Notes',/note|remark|comment|requirement|enquiry|inquiry/i],
  ['owner','Telecaller',/telecaller|owner|assign|staff|agent\s*name|executive/i],
];
let IMP=null;
function parseCsv(text){
  const rows=[]; let row=[], f='', q=false;
  text=String(text).replace(/^\ufeff/,'');
  const sep=(text.split('\n')[0].match(/;/g)||[]).length>(text.split('\n')[0].match(/,/g)||[]).length?';':(text.split('\n')[0].includes('\t')&&!text.split('\n')[0].includes(',')?'\t':',');
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(q){ if(ch==='"'){ if(text[i+1]==='"'){ f+='"'; i++; } else q=false; } else f+=ch; continue; }
    if(ch==='"'&&f==='') q=true;
    else if(ch===sep){ row.push(f); f=''; }
    else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&text[i+1]==='\n') i++; row.push(f); f=''; if(row.some(x=>x.trim())) rows.push(row); row=[]; }
    else f+=ch;
  }
  row.push(f); if(row.some(x=>x.trim())) rows.push(row);
  return rows;
}
function openImport(){
  if(!canCapture()) return toast('Only telecallers and admins can import leads','err');
  IMP=null;
  modal(`<div class="modal-h"><h3>⬆️ Import leads from CSV</h3><button class="xbtn" data-close>✕</button></div><div class="modal-b" id="impBody">
    <p class="small muted">One row per customer. Needed: a <b>phone</b> column. Also read: name, B2B/B2C, agency, email, city, lead source, notes, telecaller. Excel: <i>File → Save as → CSV</i>.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input type="file" id="impFile" accept=".csv,text/csv,text/plain"><button class="btn sm" id="impTpl">⬇️ Sample file</button></div>
    <div id="impStep"></div>
  </div><div class="modal-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="impGo" disabled>Import</button></div>`);
  document.querySelector('#modalRoot .modal').classList.add('wide');
  $('impTpl').onclick=()=>downloadCsv('scallops-import-sample.csv',[['Name','Phone','Customer type','Agency','Email','City','Lead source','Notes','Telecaller'],['Anita Sharma','919876543210','B2B','Travel World','anita@example.com','Kochi','Phone Call','Wants Agatti rates',''],['Rahul K','918765432109','B2C','','','Bengaluru','Instagram / Facebook','Honeymoon, March','']]);
  $('impFile').onchange=async()=>{ const file=$('impFile').files[0]; if(!file) return;
    if(file.size>5e6) return toast('The file is too large (5 MB max)','err');
    const rows=parseCsv(await file.text());
    if(rows.length<2) return toast('No rows found under the heading row','err');
    const head=rows[0].map(h=>h.trim());
    const map={}; IMP_FIELDS.forEach(([k,,re])=>{ const i=head.findIndex((h,ix)=>re.test(h)&&!Object.values(map).includes(ix)); if(i>=0) map[k]=i; });
    IMP={head,rows:rows.slice(1,5001),map,assign:''}; renderImport(); };
  $('impGo').onclick=runImport;
}
function impRows(){
  const {rows,map}=IMP; const val=(r,k)=>map[k]!==undefined?String(r[map[k]]??'').trim():'';
  const seen=new Set(leads.map(l=>digits(l.Phone).slice(-10)).filter(Boolean));
  const out={ok:[],dup:[],bad:[]};
  rows.forEach((r,i)=>{
    const ph=digits(val(r,'phone'));
    if(ph.length<8){ out.bad.push(i+2); return; }
    const k=ph.slice(-10); if(seen.has(k)){ out.dup.push(i+2); return; } seen.add(k);
    const t=val(r,'type').toUpperCase();
    const own=val(r,'owner'); const m=own?team().find(x=>x.email===own.toLowerCase()||x.name.toLowerCase()===own.toLowerCase()):null;
    out.ok.push({phone:ph.length===10?'91'+ph:ph,name:val(r,'name'),type:t.includes('B2B')||/agent|agency/i.test(t)?'B2B':t.includes('B2C')||/direct|customer/i.test(t)?'B2C':'',
      agency:val(r,'agency'),email:val(r,'email'),city:val(r,'city'),source:val(r,'source'),note:val(r,'note').slice(0,500),owner:m?m.email:''});
  });
  return out;
}
function renderImport(){
  const {head,rows,map}=IMP, r=impRows();
  const tcs=team().filter(m=>isTC(m.email));
  $('impStep').innerHTML=`<div class="card-h" style="margin:8px 0 0"><h3>Match the columns</h3><span class="sub">${rows.length} row${rows.length>1?'s':''} in the file</span></div>
    <div class="imp-map">${IMP_FIELDS.map(([k,lbl])=>`<div class="field"><label>${esc(lbl)}</label><select data-map="${k}"><option value="">— not in file —</option>${head.map((h,i)=>`<option value="${i}" ${map[k]===i?'selected':''}>${esc(h||'Column '+(i+1))}</option>`).join('')}</select></div>`).join('')}</div>
    <div class="field"><label>Telecaller for these leads</label><select id="impAssign">
      ${canAssign()?`<option value="" ${IMP.assign===''?'selected':''}>${map.owner!==undefined?'From the Telecaller column (others unassigned)':'Nobody yet (assign later)'}</option><option value="__share" ${IMP.assign==='__share'?'selected':''}>Share equally between telecallers</option>${tcs.map(m=>`<option value="${esc(m.email)}" ${IMP.assign===m.email?'selected':''}>${esc(m.name)}</option>`).join('')}`
        :`<option value="${esc(myEmail)}">Me (${esc(staffName(myEmail))})</option>`}</select></div>
    <div class="notice ${r.ok.length?'green':''}">✅ <b>${r.ok.length}</b> new customer${r.ok.length===1?'':'s'} to import${r.dup.length?` · 🔁 ${r.dup.length} already in your list (skipped)`:''}${r.bad.length?` · ⚠️ ${r.bad.length} without a valid phone (rows ${r.bad.slice(0,8).join(', ')}${r.bad.length>8?'…':''})`:''}</div>
    ${r.ok.length?`<div class="imp-prev"><table><thead><tr><th>Name</th><th>Phone</th><th>Type</th><th>Agency</th><th>Source</th><th>Telecaller</th></tr></thead><tbody>${r.ok.slice(0,8).map(x=>`<tr><td>${esc(x.name||'—')}</td><td>${esc(x.phone)}</td><td>${esc(x.type||'—')}</td><td>${esc(x.agency||'—')}</td><td>${esc(x.source||'—')}</td><td>${esc(x.owner?staffName(x.owner):'—')}</td></tr>`).join('')}</tbody></table></div>`:''}`;
  $('impStep').querySelectorAll('[data-map]').forEach(sl=>sl.onchange=()=>{ if(sl.value==='') delete IMP.map[sl.dataset.map]; else IMP.map[sl.dataset.map]=Number(sl.value); renderImport(); });
  $('impAssign').onchange=()=>{ IMP.assign=$('impAssign').value; };
  if(!canAssign()) IMP.assign=myEmail;
  $('impGo').disabled=!r.ok.length||IMP.map.phone===undefined;
  $('impGo').textContent=r.ok.length?`Import ${r.ok.length}`:'Import';
}
async function runImport(){
  const r=impRows().ok; if(!r.length) return;
  const btn=$('impGo'); btn.disabled=true;
  await ensureCols();
  const at=new Date().toISOString();
  let owners;
  if(IMP.assign==='__share'){ const tcs=team().filter(m=>isTC(m.email)&&!isOwner(m.email)).map(m=>m.email); const load=Object.fromEntries(tcs.map(e=>[e,0]));
    owners=r.map(()=>{ if(!tcs.length) return ''; const e=tcs.slice().sort((a,b)=>load[a]-load[b])[0]; load[e]++; return e; }); }
  else owners=r.map(x=>IMP.assign||x.owner||'');
  const body=r.map((x,i)=>{ const o={ClientId:String(clientId),Name:x.name,Phone:x.phone,Stage:'new',Owner:owners[i],Date:at,CreatedVia:'import',Language:clientRecord.language||'en',
      ScCustomer:JSON.stringify({type:x.type,agency:x.type==='B2C'?'':x.agency,source:x.source||'Imported list',email:x.email,city:x.city,note:x.note}),
      ScAudit:JSON.stringify([{at,by:myEmail,act:'create',detail:'Imported from a CSV file'}])};
    for(const k of Object.keys(o)) if(leadCols.size&&!leadCols.has(k)&&!['ClientId','Name','Phone','Stage','Owner','Date'].includes(k)) delete o[k];
    return o; });
  let saved=0, failed=0;
  for(let i=0;i<body.length;i+=100){
    const part=body.slice(i,i+100);
    btn.textContent=`Importing ${Math.min(i+100,body.length)}/${body.length}…`;
    try{ const d=await ncPost(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,part); const ids=[].concat(d||[]);
      part.forEach((row,j)=>{ const id=Number(ids[j]?.Id); if(id){ leads.unshift({...row,Id:id}); saved++; } else failed++; }); }
    catch(err){ failed+=part.length; toast('Some rows were not imported: '+err.message,'err'); }
  }
  closeModal(); _lastSig=sigOf(leads); saveSnapSoon();
  toast(`Imported ${saved} lead${saved===1?'':'s'}${failed?` · ${failed} not imported`:''}`,saved?'ok':'err');
  filt.type='derived'; enqShown=80; go('enquiries');
}

boot();
