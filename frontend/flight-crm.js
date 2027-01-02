/* ── FLIGHT LEAD CRM (flight-crm.html) ────────────────────────────────────────────────────────────
   A white-label WhatsApp enquiry CRM for a travel agency that sells flight tickets (built first for
   ZAMRA TRAVELS: three WhatsApp numbers, three staff, Gulf sectors). Opened instead of dashboard.html
   for a client whose CLIENTS.custom_dashboard is 'flight-crm' (set in Leadvyne Admin → Edit client).

   Nothing new on the server: every WhatsApp chat already creates one lead per customer number (the
   Worker de-duplicates by phone), Channels → inbox assignment already routes a number's new chats to
   its staff member and hides them from the others, /chats/v2/thread is the chat history, and
   /travel-insights/followups sends due follow-ups as a phone/desktop push + email.

   What this page adds, stored on the lead (NocoDB Leads, columns created on first use):
     FcEnquiries  JSON [{id, seq, createdAt, createdBy, sector, from, to, depart, ret, adults, children,
                  infants, fare, requirement, status, followUp, followTime, followNote, lostReason,
                  bookingRef, closedAt, remindedOn, fuId, statusLog:[{at,by,from,to,note}],
                  fares:[{at,by,amount,note}], sent:[{at,by,kind,text}]}]
                  — one customer can have several travel enquiries; the last one is the active one.
                  auto:{field:value} — the last value read from the chat for each field (see AUTO-FILL).
     FcFares      JSON [{at, amount}] — fares found in the messages sent (worker flight-crm-auto.js).
     FcAudit      JSON [{at, by, act, detail, enq}] newest first — who changed what (assignments too).
   A lead with no FcEnquiries yet shows one enquiry read from what the dashboard/bot already know
   (TravelRoute, TravelTrips, TravelStatus, QuoteSentTotal…), so the CRM is full on the first day.
   The active enquiry is mirrored to the dashboard's own travel columns (TravelStatus,
   TravelFollowUpAt, TravelStatusLog, TravelRoute, Stage won/lost…) so the full dashboard, its Status
   Board, reports and the Worker's automatic stale follow-ups keep agreeing with this page.

   Settings (owner / admin): CLIENTS.flight_crm_config = {prefix, title, currency, lost:[…], fuDays,
   fuTime, numbers:{<inboxId>:{label}}, excluded:[{phone,name}]}. ── */

const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
const NC=WORKER+'/nocodb';
const LEADS_TABLE='mvg6rcw0ia5qqrx';
const CLIENTS_TABLE='mxl33bg4wi70fqj';
const FULL_ROLES=['admin','general_manager'];

const SECTORS=[
  {key:'saudi',  label:'Saudi Arabia', flag:'🇸🇦', words:['saudi','ksa','jeddah','jedda','jed','riyadh','ruh','dammam','dmm','madinah','medina','madina','med','makkah','mecca','abha','ahb','taif','tif','qassim','gassim','elq','tabuk','tuu','jizan','gizan','giz','yanbu','ynb','hail','has','umrah']},
  {key:'uae',    label:'UAE',          flag:'🇦🇪', words:['uae','emirates','dubai','dxb','dwc','sharjah','shj','abu dhabi','abudhabi','auh','ras al khaimah','rak','rkt','fujairah','fjr','al ain','aan']},
  {key:'qatar',  label:'Qatar',        flag:'🇶🇦', words:['qatar','doha','doh']},
  {key:'bahrain',label:'Bahrain',      flag:'🇧🇭', words:['bahrain','bah','manama']},
  {key:'kuwait', label:'Kuwait',       flag:'🇰🇼', words:['kuwait','kwi']},
  {key:'oman',   label:'Oman',         flag:'🇴🇲', words:['oman','muscat','mct','salalah','sll','sohar','ohs']},
  {key:'other',  label:'Other',        flag:'🌍', words:[]},
];
const SECTOR_BY_KEY=Object.fromEntries(SECTORS.map(s=>[s.key,s]));

// The pipeline. `ts` = the dashboard's TravelStatus key this stage is mirrored to.
const STATUSES=[
  {key:'new',       label:'New Enquiry',          icon:'🆕', grp:'gray',   ts:'new'},
  {key:'contacted', label:'Contacted',            icon:'📞', grp:'blue',   ts:'first_call'},
  {key:'details',   label:'Details Collected',    icon:'📋', grp:'blue',   ts:'first_call'},
  {key:'quoted',    label:'Fare Quoted',          icon:'💰', grp:'violet', ts:'quote_sent'},
  {key:'followup',  label:'Follow-up Pending',    icon:'⏰', grp:'amber',  ts:'follow_up_pending'},
  {key:'interested',label:'Interested',           icon:'👍', grp:'sky',    ts:'negotiating'},
  {key:'payment',   label:'Payment Pending',      icon:'💳', grp:'amber',  ts:'payment_pending'},
  {key:'booked',    label:'Booked / Converted',   icon:'🎉', grp:'green',  ts:'booking_closed', won:true},
  {key:'lost',      label:'Not Interested / Lost',icon:'❌', grp:'red',    ts:'booking_not_done', lost:true},
];
const ST=Object.fromEntries(STATUSES.map((s,i)=>[s.key,{...s,i}]));
const QUOTED_I=ST.quoted.i;
const FROM_TS={new:'new',first_call:'contacted',not_reachable:'contacted',follow_up_done:'contacted',quote_sent:'quoted',
  follow_up_pending:'followup',negotiating:'interested',docs_pending:'payment',payment_pending:'payment',
  booking_closed:'booked',ticket_issued:'booked',travelled:'booked',booking_not_done:'lost',cancelled:'lost',lost:'lost'};
const isClosed=k=>k==='booked'||k==='lost';
const DEFAULT_LOST=['Price too high','Booked with another agency','No response from customer','Plan changed / postponed','Visa / document issue','Dates not available','Just checking fares'];

const AIRPORTS=[
  ['CCJ','Kozhikode'],['COK','Kochi'],['TRV','Thiruvananthapuram'],['CNN','Kannur'],['IXE','Mangaluru'],['BLR','Bengaluru'],['MAA','Chennai'],
  ['BOM','Mumbai'],['DEL','Delhi'],['HYD','Hyderabad'],['CJB','Coimbatore'],['TRZ','Tiruchirappalli'],
  ['JED','Jeddah'],['RUH','Riyadh'],['DMM','Dammam'],['MED','Madinah'],['AHB','Abha'],['TIF','Taif'],['ELQ','Qassim'],['TUU','Tabuk'],['GIZ','Jizan'],['YNB','Yanbu'],
  ['DXB','Dubai'],['SHJ','Sharjah'],['AUH','Abu Dhabi'],['RKT','Ras Al Khaimah'],['DWC','Dubai World Central'],['FJR','Fujairah'],
  ['DOH','Doha'],['BAH','Bahrain'],['KWI','Kuwait'],['MCT','Muscat'],['SLL','Salalah'],
];
const CATEGORIES=[['Air Ticket','✈️'],['Holiday Package','🏝️'],['Visa','🛂'],['Hotel Booking','🏨'],['Umrah / Hajj','🕋'],['Group Booking','👥'],['Other','🗂️']];
const CAT_ICON=Object.fromEntries(CATEGORIES);
const NUM_COLOURS=['#0369A1','#7C3AED','#059669','#DB2777','#D97706','#0891B2'];

/* ═════════ State ═════════ */
let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let clientId='', clientRecord=null, leadCols=new Set();
let leads=[];               // raw lead rows (+ ._enqs, ._audit)
let numbers=[];             // [{inbox_id,name,phone}]
let assignments={};         // inbox_id → staff email
let page='dashboard';
const period={dashboard:'today', leads:'all', reports:'month'};
const filt={sector:'', status:'', staff:'', number:'', category:'', who:'', q:''};
let leadsShown=60;
let reportTab='staff';
let dr=null;                // open drawer: {leadId, idx, draft, dirty, pane, thread}
let _pollTimer=null, _lastSig='';

/* ═════════ Small helpers ═════════ */
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const todayStr=()=>localDay(new Date());
function localDay(d){ const x=new Date(d); if(isNaN(x)) return ''; return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; }
function addDays(day,n){ const d=new Date(day+'T12:00:00'); d.setDate(d.getDate()+n); return localDay(d); }
function parseDate(v){ if(!v) return null; const s=String(v).trim(); const d=new Date(/^\d{4}-\d{2}-\d{2} \d/.test(s)?s.replace(' ','T')+(/[zZ+]/.test(s.slice(10))?'':'Z'):s); return isNaN(d)?null:d; }
function fmtDate(v,{year}={}){ const d=typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)?new Date(v+'T12:00:00'):parseDate(v); if(!d) return ''; return d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',...(year||d.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{})}); }
function fmtDT(v){ const d=parseDate(v); if(!d) return ''; return fmtDate(d)+', '+d.toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}); }
function ago(v){ const d=parseDate(v); if(!d) return ''; const s=(Date.now()-d)/1000; if(s<60) return 'just now'; if(s<3600) return Math.floor(s/60)+'m ago'; if(s<86400) return Math.floor(s/3600)+'h ago'; if(s<86400*7) return Math.floor(s/86400)+'d ago'; return fmtDate(d); }
function cfg(){ try{ const c=JSON.parse(clientRecord?.flight_crm_config||'{}'); return c&&typeof c==='object'?c:{}; }catch(e){ return {}; } }
function currency(){ return cfg().currency||'INR'; }
function money(n){ n=Number(n)||0; if(!n) return ''; const c=currency(); return (c==='INR'?'₹':c+' ')+n.toLocaleString(c==='INR'?'en-IN':'en-US',{maximumFractionDigits:0}); }
function prefix(){ const p=String(cfg().prefix||'').trim().toUpperCase(); if(p) return p; const n=String(clientRecord?.client_name||'L').trim(); return (n[0]||'L').toUpperCase()+'L'; }
function leadCode(lead,e){ const base=prefix()+(10000+Number(lead.Id)); return e&&e.seq>1?`${base}-${e.seq}`:base; }
function initials(n){ return String(n||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?'; }
function phoneOf(l){ const p=String(l?.Phone||''); return p.startsWith('ig:')?'Instagram':p; }
function waLink(l){ const d=String(l?.Phone||'').replace(/\D/g,''); return d?`https://wa.me/${d}`:''; }
function nameOf(l){ return String(l?.Name||'').trim()||phoneOf(l)||'Customer'; }
function toast(msg,kind){ const t=document.createElement('div'); t.className='toast'+(kind?' '+kind:''); t.textContent=msg; $('toasts').appendChild(t); setTimeout(()=>t.remove(),kind==='err'?6000:3200); }
function parseJSON(v,fb){ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x==null?fb:x; }catch(e){ return fb; } }
function uid(){ return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,6); }
function airportLabel(code){ const a=AIRPORTS.find(x=>x[0]===String(code||'').toUpperCase()); return a?`${a[1]} (${a[0]})`:String(code||''); }
// "Kozhikode (CCJ)" / "CCJ" / "Calicut" → shown as typed; city name for the route text.
function cityOf(v){ const s=String(v||'').trim(); const m=/^(.*?)\s*\(([A-Z]{3})\)$/.exec(s); if(m) return m[1]; const a=AIRPORTS.find(x=>x[0]===s.toUpperCase()); return a?a[1]:s; }
function detectSector(...texts){
  const t=' '+texts.filter(Boolean).join(' ').toLowerCase().replace(/[^a-z ]/g,' ')+' ';
  if(!t.trim()) return '';
  for(const s of SECTORS){ if(s.words.some(w=>t.includes(' '+w+' '))) return s.key; }
  return '';
}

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

async function loadLeadCols(){
  try{ const m=await ncGet(`${NC}/api/v2/meta/tables/${LEADS_TABLE}`); leadCols=new Set((m.columns||[]).map(c=>c.title)); }catch(e){}
}
async function ensureLeadCol(name,uidt='SingleLineText'){
  if(leadCols.has(name)) return;
  try{ await ncPost(`${NC}/api/v2/meta/tables/${LEADS_TABLE}/columns`,{column_name:name,title:name,uidt}); }catch(e){}
  leadCols.add(name);
}
let _colsReady=null;
function ensureCrmCols(){
  if(!_colsReady) _colsReady=(async()=>{
    for(const [n,t] of [['FcEnquiries','LongText'],['FcAudit','LongText'],['TravelStatus'],['TravelFollowUpAt'],['TravelStatusAt'],['TravelStatusBy'],['TravelStatusLog','LongText'],['TravelLostReason'],['TravelRoute'],['TravelRouteBy'],['NextTravelDate'],['InboxId'],['EnquiryType'],['FcFares','LongText']])
      await ensureLeadCol(n,t||'SingleLineText');
  })();
  return _colsReady;
}

// Only what the lists need. The status log, notes and audit log are long texts that came with every
// lead on every load; they now come with the one record when a lead is opened (fetchFresh).
const LEAD_FIELDS=['Id','Name','Phone','Owner','SharedWith','InboxId','Date','CreatedAt','UpdatedAt','LastMsgAt','LastCustomerMsgAt','Stage','Destination',
  'PaxCount','QuoteSentTotal','QuoteSentAt','DealValue','TravelStatus','TravelFollowUpAt','TravelStatusAt','TravelStatusBy','TravelLostReason',
  'TravelRoute','TravelTrips','NextTravelDate','ConversationID','ConversationId','CreatedVia','FcEnquiries','FcFares','EnquiryType','ServiceCategory','TravelRouteBy','LastAgentMsgAt','Tags','OptOut'];
function leadQs(extra){
  const fields=leadCols.size?LEAD_FIELDS.filter(f=>leadCols.has(f)):null;
  const qs=new URLSearchParams({where:`(ClientId,eq,${clientId})`, ...extra});
  if(fields) qs.set('fields',fields.join(','));
  return qs;
}
// Newest 300 first (on screen at once), then the rest in pages of 1000.
async function loadLeads(onFirst){
  const first=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${leadQs({limit:'300',sort:'-Id'})}`);
  const out=[...(first.list||[])];
  if(onFirst) onFirst(out.slice());
  if(out.length<300||first.pageInfo?.isLastPage) return out;
  for(let pg=0; pg<12; pg++){
    const d=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${leadQs({limit:'1000',offset:String(300+pg*1000),sort:'-Id'})}`);
    const list=d.list||[]; out.push(...list);
    if(list.length<1000||d.pageInfo?.isLastPage) break;
  }
  return out;
}
// Leads changed since the last look (newest UpdatedAt first) — the minute-by-minute refresh, instead
// of downloading every lead again.
async function loadChanged(){
  if(!leadCols.has('UpdatedAt')) return null;
  const d=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${leadQs({limit:'150',sort:'-UpdatedAt'})}`);
  return d.list||[];
}

/* ═════════ Device copy (IndexedDB) — the CRM opens from it at once, then refreshes ═════════ */
const IDB_NAME='lv-fcrm', IDB_STORE='kv';
function idb(){ return new Promise((res,rej)=>{ try{ const r=indexedDB.open(IDB_NAME,1); r.onupgradeneeded=()=>r.result.createObjectStore(IDB_STORE); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }catch(e){ rej(e); } }); }
async function idbGet(k){ try{ const db=await idb(); return await new Promise(res=>{ const q=db.transaction(IDB_STORE).objectStore(IDB_STORE).get(k); q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null); }); }catch(e){ return null; } }
async function idbSet(k,v){ try{ const db=await idb(); await new Promise(res=>{ const t=db.transaction(IDB_STORE,'readwrite'); t.objectStore(IDB_STORE).put(v,k); t.oncomplete=t.onerror=()=>res(); }); }catch(e){} }
const snapKey=(cid,email)=>`snap_${cid}_${String(email||'').toLowerCase()}`;
let _saveT=null, _chatIds=[];
const FULL_KEEP=150, CHAT_KEEP=60;
async function idbDel(k){ try{ const db=await idb(); await new Promise(res=>{ const t=db.transaction(IDB_STORE,'readwrite'); t.objectStore(IDB_STORE).delete(k); t.oncomplete=t.onerror=()=>res(); }); }catch(e){} }
// Chat history of the last CHAT_KEEP leads opened on this device: the chat tab shows it at once.
const chatKey=id=>`chat_${clientId}_${String(myEmail).toLowerCase()}_${id}`;
function keepChat(id,thread){
  idbSet(chatKey(id),{at:Date.now(),messages:(thread.messages||[]).slice(-120),before:thread.before,has_more:thread.has_more});
  _chatIds=[Number(id),..._chatIds.filter(x=>x!==Number(id))];
  _chatIds.splice(CHAT_KEEP).forEach(x=>idbDel(chatKey(x)));
  saveSnapSoon();
}
function saveSnapSoon(){
  clearTimeout(_saveT);
  _saveT=setTimeout(()=>{ if(!clientId) return;
    // Leads opened on this device keep every column (notes, status history, audit), up to FULL_KEEP.
    const fullIds=new Set(leads.filter(l=>l._full).sort((a,b)=>(b._openedAt||0)-(a._openedAt||0)).slice(0,FULL_KEEP).map(l=>l.Id));
    const slim=leads.map(l=>{ if(fullIds.has(l.Id)){ const o={...l}; delete o._enqs; delete o._audit; return o; }
      const o={}; for(const k of LEAD_FIELDS) if(l[k]!=null&&l[k]!=='') o[k]=l[k]; return o; });
    idbSet(snapKey(clientId,myEmail),{at:Date.now(), client:clientRecord, leads:slim, numbers, assignments, cols:[...leadCols], chats:_chatIds});
  },800);
}

/* ═════════ Team, numbers, permissions ═════════ */
function isOwner(e=myEmail){ return !!e && e===String(clientRecord?.authentik_email||'').trim().toLowerCase(); }
function perms(){ return parseJSON(clientRecord?.team_permissions,{})||{}; }
function myRole(){ return isOwner()?null:(perms()[myEmail]?.role||null); }
function seesAll(){ return isOwner()||FULL_ROLES.includes(myRole()); }
function canWrite(){ if(isOwner()) return true; const v=perms()[myEmail]?.leads; return v!=='read'; }
function team(){
  const owner=String(clientRecord?.authentik_email||'').trim().toLowerCase();
  const names=parseJSON(clientRecord?.team_names,{})||{};
  const nameFor=e=>{ const k=Object.keys(names).find(x=>x.trim().toLowerCase()===e); return k?names[k]:''; };
  const emails=[...new Set([owner,...String(clientRecord?.team_emails||'').split(',').map(s=>s.trim().toLowerCase())].filter(Boolean))];
  return emails.map(e=>({email:e, name:e===owner?(String(clientRecord?.client_name||'').trim()+' (Admin)'):(nameFor(e)||e.split('@')[0])}));
}
function staffName(email){ const e=String(email||'').trim().toLowerCase(); if(!e) return 'Unassigned'; return team().find(m=>m.email===e)?.name||e; }
function myInboxes(){ return new Set(Object.entries(assignments).filter(([,e])=>e===myEmail).map(([i])=>String(i))); }
function visible(l){
  if(seesAll()) return true;
  const own=String(l.Owner||'').trim().toLowerCase();
  if(own===myEmail) return true;
  if(String(l.SharedWith||'').toLowerCase().split(/[,\s]+/).includes(myEmail)) return true;
  if(!own && myInboxes().has(String(l.InboxId||''))) return true;
  return false;
}
function numberInfo(inboxId){
  const id=String(inboxId||'');
  if(!id) return null;
  const i=numbers.findIndex(n=>String(n.inbox_id)===id);
  const n=i>=0?numbers[i]:{inbox_id:id,name:'',phone:''};
  const custom=cfg().numbers?.[id]?.label;
  const idx=i>=0?i:numbers.length;
  return {id, idx, label:custom||`Number ${idx+1}`, phone:n.phone||'', name:n.name||'', colour:NUM_COLOURS[idx%NUM_COLOURS.length], staff:assignments[id]||''};
}
function numberBadge(inboxId){ const n=numberInfo(inboxId); if(!n) return '<span class="muted small">—</span>'; return `<span class="num-badge" style="background:${n.colour}" title="${esc(n.phone||n.name)}">📲 ${esc(n.label)}</span>`; }
function statusTag(k){ const s=ST[k]||ST.new; return `<span class="tag ${s.grp}">${s.icon} ${esc(s.label)}</span>`; }
function sectorTag(k){ const s=SECTOR_BY_KEY[k]; return s?`<span class="tag sky">${s.flag} ${esc(s.label)}</span>`:'<span class="tag gray">🌐 Not set</span>'; }

/* ═════════ Enquiries: read / derive ═════════ */
function deriveEnquiry(l){
  const route=String(l.TravelRoute||'');
  const [rf,rt]=route.split(/\s*(?:→|->|=>)\s*/);
  const trips=parseJSON(l.TravelTrips,[])||[];
  const trip=Array.isArray(trips)&&trips.length?trips[trips.length-1]:{};
  const pax=parseInt(String(l.PaxCount||'').match(/\d+/)?.[0]||'0')||0;
  let status=FROM_TS[String(l.TravelStatus||'')]||'';
  if(!status) status=l.Stage==='won'||l.Stage==='converted'?'booked':l.Stage==='lost'?'lost':(Number(l.QuoteSentTotal)>0?'quoted':'new');
  const log=(parseJSON(l.TravelStatusLog,[])||[]).slice().reverse().map(x=>({at:x.at,by:x.by,from:FROM_TS[x.from]||x.from||'',to:FROM_TS[x.to]||x.to||'',note:x.note||''}));
  const created=l.Date||l.CreatedAt||'';
  const e={id:'d'+l.Id, seq:1, derived:true, createdAt:created, createdBy:'whatsapp',
    from:rf?rf.trim():'', to:rt?rt.trim():(String(l.Destination||'').trim()), depart:trip.depart||l.NextTravelDate||'', ret:trip.ret||'',
    adults:pax, children:0, infants:0, fare:Number(l.QuoteSentTotal||l.DealValue)||0, requirement:String(l.SpecialRequests||'').trim(),
    status, followUp:String(l.TravelFollowUpAt||'').slice(0,10), followTime:'', followNote:'', lostReason:String(l.TravelLostReason||''),
    statusLog:log, fares:l.QuoteSentTotal?[{at:l.QuoteSentAt||created,by:'',amount:Number(l.QuoteSentTotal)}]:[], sent:[]};
  if(e.from==='?') e.from=''; if(e.to==='?') e.to='';
  e.sector=detectSector(e.to,l.Destination,route)||'';
  e.category=catOf(l.EnquiryType)||catOf(l.ServiceCategory)||(e.from&&e.to?'Air Ticket':'');
  // Everything here was read from the chat, so later messages may still update it.
  e.auto={}; for(const k of ['category','from','to','depart','ret','sector']) if(e[k]) e.auto[k]=e[k];
  return e;
}

/* ═════════ AUTO-FILL: what the bot reads in the chat → the enquiry's fields ═════════
   The Worker reads route, dates, category and the fares sent out of every message and keeps them on
   the lead (TravelRoute, TravelTrips, EnquiryType, FcFares). They go into the open enquiry here, each
   time a lead is read; e.auto remembers what was filled, so:
     • an empty field is filled, and a field nobody has touched follows the newest message;
     • what staff typed always wins, and a field staff cleared stays empty until something new comes. */
function catOf(v){
  const s=String(v||'').trim(); if(!s) return '';
  if(CAT_ICON[s]) return s;
  return /umra|hajj/i.test(s)?'Umrah / Hajj':/group/i.test(s)?'Group Booking':/package|holiday|tour/i.test(s)?'Holiday Package':/visa/i.test(s)?'Visa':/hotel|stay/i.test(s)?'Hotel Booking':/ticket|flight|\bair\b/i.test(s)?'Air Ticket':'';
}
function detectedOf(l,list){
  const e=list[list.length-1], prev=list.slice(0,-1), out={};
  const trips=(parseJSON(l.TravelTrips,[])||[]).filter(t=>t&&typeof t==='object');
  const trip=trips.filter(t=>t.auto).pop()||trips[trips.length-1]||{};
  const parts=r=>{ const [a,b]=String(r||'').split(/\s*(?:→|->|=>)\s*/); return [a,b].map(x=>{ x=String(x||'').trim(); return x==='?'?'':x; }); };
  const byChat=String(l.TravelRouteBy||'')==='auto';
  let [from,to]=parts(byChat?l.TravelRoute:(trip.route||l.TravelRoute));
  if(!from&&!to) [from,to]=parts(l.TravelRoute);
  let depart=trip.depart||l.NextTravelDate||'', ret=trip.ret||'';
  if(prev.length){ // a returning customer: the last trip's route and date are not this enquiry's
    const same=(a,b)=>cityOf(a).toLowerCase()===cityOf(b).toLowerCase();
    if(depart&&(depart<todayStr()||prev.some(x=>x.depart===depart))) depart=ret='';
    if(!depart&&prev.some(x=>same(x.from,from)&&same(x.to,to))) from=to='';
  }
  if(from&&to){ out.from=from; out.to=to; }
  else if(to||(!prev.length&&l.Destination)) out.to=to||String(l.Destination).trim();
  if(depart){ out.depart=String(depart).slice(0,10); if(ret) out.ret=String(ret).slice(0,10); }
  out.category=catOf(l.EnquiryType)||(prev.length?'':catOf(l.ServiceCategory))||(out.from&&out.to?'Air Ticket':'');
  // The lowest fare sent to the customer since this enquiry began.
  const fares=(parseJSON(l.FcFares,[])||[]).filter(f=>Number(f?.amount)>0&&(!prev.length||String(f.at)>=String(e.createdAt||'')));
  if(fares.length) out.fare=Math.min(...fares.map(f=>Number(f.amount)));
  out.fares=fares;
  return out;
}
function autoFill(l,list){
  const e=list[list.length-1]; if(!e||isClosed(e.status)) return;
  const d=detectedOf(l,list), a={...(e.auto||{})}, city=v=>cityOf(v).toLowerCase();
  const free=k=>!e[k]?String(a[k]??'')!==String(d[k]??''):String(e[k])===String(a[k]??'');
  const put=(k,v)=>{ e[k]=v; a[k]=v; };
  if(d.from&&d.to){
    if(free('from')&&free('to')){ put('from',d.from); put('to',d.to); }
    else if(!e.from&&free('from')&&city(e.to)===city(d.to)) put('from',d.from);
    else if(!e.to&&free('to')&&city(e.from)===city(d.from)) put('to',d.to);
  }else if(d.to&&!e.to&&free('to')) put('to',d.to);
  if(d.depart&&free('depart')&&(!d.ret||d.ret>=d.depart)){
    const moved=e.depart!==d.depart; put('depart',d.depart);
    if(d.ret&&free('ret')) put('ret',d.ret); else if(moved&&e.ret&&e.ret===a.ret) put('ret','');
  }
  if(d.category&&free('category')) put('category',d.category);
  const sec=detectSector(e.to); if(sec&&free('sector')) put('sector',sec);
  if(d.fare){
    const known=new Set(e.fares.map(f=>String(f.at)));
    if(free('fare')){ put('fare',d.fare); e.fares=[...e.fares,...d.fares.filter(f=>!known.has(String(f.at))).map(f=>({at:f.at,by:'auto',amount:Number(f.amount)}))].sort((x,y)=>String(x.at).localeCompare(String(y.at))).slice(-40); }
  }
  e.auto=a;
  autoStatus(l,e,d);
}
// Status by itself, forwards only: New Enquiry → Contacted (a person replied) → Details Collected
// (route and date known) → Fare Quoted (a fare was sent). Once someone sets the status by hand it
// stays as they left it — except that a fare sent after that still moves it on to Fare Quoted.
const manualStatus=e=>{ const x=e.statusLog[e.statusLog.length-1]; return x&&x.by&&x.by!=='auto'&&x.by!=='whatsapp'&&x.from?x:null; };
function autoStatus(l,e,d){
  const i=ST[e.status].i; if(i>=QUOTED_I) return;
  const man=e.statusBy==='auto'?null:manualStatus(e);
  const lastFare=d.fares.length?d.fares.map(f=>String(f.at)).sort().pop():'';
  let to='', at='';
  if(lastFare&&e.fare&&(!man||lastFare>String(man.at))){ to='quoted'; at=lastFare; }
  else if(!man&&e.from&&e.to&&e.depart){ to='details'; at=l.LastCustomerMsgAt; }
  else if(!man&&l.LastAgentMsgAt&&String(l.LastAgentMsgAt)>=String(e.createdAt||'')){ to='contacted'; at=l.LastAgentMsgAt; }
  if(!to||ST[to].i<=i) return;
  at=(parseDate(at||l.LastMsgAt||e.createdAt)||new Date()).toISOString();
  e.statusLog=[...e.statusLog,{at,by:'auto',from:e.status,to,note:''}]; e.status=to; e.statusBy='auto';
}

/* ═════════ Personal & staff numbers: not customers ═════════
   Marked on the lead (Tags "Personal"/"Staff", the same mark as the dashboard and Chats), listed in
   CRM Settings, or a team member's own WhatsApp number: left out of every list, count and reminder. */
const tail10=p=>String(p||'').replace(/\D/g,'').slice(-10);
let _exKey='', _exSet=new Map();
function excludedNumbers(){
  const key=String(clientRecord?.flight_crm_config||'')+'|'+String(clientRecord?.team_whatsapp||'')+'|'+numbers.map(n=>n.phone).join();
  if(key!==_exKey){ _exKey=key; _exSet=new Map();
    const add=(p,why)=>{ const t=tail10(p); if(t.length>=8&&!_exSet.has(t)) _exSet.set(t,why); };
    (Array.isArray(cfg().excluded)?cfg().excluded:[]).forEach(x=>add(x?.phone,'list'));
    Object.values(parseJSON(clientRecord?.team_whatsapp,{})||{}).forEach(p=>add(p,'team'));
    numbers.forEach(n=>add(n.phone,'own')); }
  return _exSet;
}
const isTagged=l=>String(l.Tags||'').split(',').some(t=>/^(personal|staff)$/i.test(t.trim()));
function excludedBy(l){ return isTagged(l)?'tag':(excludedNumbers().get(tail10(l.Phone))||''); }
function enqsOf(l){
  if(l._enqs) return l._enqs;
  let list=parseJSON(l.FcEnquiries,null);
  if(!Array.isArray(list)||!list.length) list=[deriveEnquiry(l)];
  list.forEach((e,i)=>{ e.seq=e.seq||i+1; e.statusLog=e.statusLog||[]; e.fares=e.fares||[]; e.sent=e.sent||[]; if(!ST[e.status]) e.status='new'; });
  autoFill(l,list);
  list.forEach(e=>decorate(e,l));
  l._enqs=list;
  return list;
}
function auditOf(l){ if(!l._audit) l._audit=parseJSON(l.FcAudit,[])||[]; return l._audit; }
// Times the enquiry first reached Fare Quoted / was booked / lost — for "in this period" counts.
function decorate(e,l){
  const reach=k=>e.statusLog.filter(x=>x.to&&ST[x.to]&&ST[x.to].i>=ST[k].i&&!ST[x.to].lost).map(x=>x.at).sort()[0];
  e.quotedAt=e.fares[0]?.at||reach('quoted')||(e.fare&&ST[e.status].i>=QUOTED_I?(e.createdAt||''):'');
  e.bookedAt=e.status==='booked'?(e.statusLog.filter(x=>x.to==='booked').map(x=>x.at).pop()||e.closedAt||l.TravelStatusAt||e.createdAt):'';
  e.lostAt=e.status==='lost'?(e.statusLog.filter(x=>x.to==='lost').map(x=>x.at).pop()||e.closedAt||l.TravelStatusAt||e.createdAt):'';
  e.lastAt=[e.statusLog.map(x=>x.at).sort().pop(),e.createdAt].filter(Boolean).sort().pop()||'';
}
function active(l){ const a=enqsOf(l); return a[a.length-1]; }
function allRows(excluded){ const out=[]; for(const l of leads){ if(!visible(l)||!!excludedBy(l)!==!!excluded) continue; for(const e of enqsOf(l)) out.push({l,e}); } return out; }
function owner(l){ return String(l.Owner||'').trim().toLowerCase(); }

/* ═════════ Periods ═════════ */
const PERIODS=[['today','Today'],['yesterday','Yesterday'],['week','This week'],['month','This month'],['all','All']];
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
function periodLabel(key){ if(key==='custom'){ const [a,b]=periodRange('custom'); return `${fmtDate(a)} – ${fmtDate(b)}`; } return (PERIODS.find(p=>p[0]===key)||['','Last 30 days'])[1]; }
function renderSeg(el){
  const which=el.dataset.periodFor;
  const opts=which==='reports'?[...PERIODS.filter(p=>p[0]!=='all'),['last30','Last 30 days'],['custom','Custom']]:PERIODS;
  el.innerHTML=opts.map(([k,lbl])=>`<button data-p="${k}" class="${period[which]===k?'active':''}">${lbl}</button>`).join('');
  el.onclick=ev=>{ const b=ev.target.closest('[data-p]'); if(!b) return; period[which]=b.dataset.p; leadsShown=60; renderSeg(el); if(which==='reports') $('customRange').classList.toggle('hidden',period.reports!=='custom'); render(); };
}

/* ═════════ Follow-up state ═════════ */
function fuState(e){
  if(isClosed(e.status)||!e.followUp) return '';
  const t=todayStr();
  return e.followUp<t?'over':e.followUp===t?'today':'later';
}
// Due follow-ups of every lead this person can see (all of them for an admin).
function myDue(){ return allRows().filter(({e})=>{ const s=fuState(e); return s==='over'||s==='today'; }); }

/* ═════════ Boot ═════════ */
// Opens from this device's last copy at once (no waiting), while the session, numbers, staff and
// leads are all asked for at the same time; the screen updates when they arrive.
async function boot(){
  if(!sessionToken){ location.replace('dashboard.html'); return; }
  const cid=localStorage.getItem('lv_cid')||'';
  const snap=cid?await idbGet(snapKey(cid,myEmail)):null;
  const meP=fetch(`${WORKER}/session/me`,{headers:authH()}).catch(()=>{ throw new Error('offline'); }).then(async r=>{ const d=await r.json().catch(()=>({})); if(!r.ok||!d.client_id) throw new Error('session'); return d; });
  const colsP=loadLeadCols();
  const numsP=loadNumbers(), asgP=loadAssignments();
  let shown=false;
  if(snap&&snap.client){
    clientId=cid; clientRecord=snap.client; leads=(snap.leads||[]).map(l=>(l.Notes!==undefined||l.TravelStatusLog!==undefined||l.FcAudit!==undefined)?{...l,_full:true}:l); numbers=snap.numbers||[]; assignments=snap.assignments||{}; leadCols=new Set(snap.cols||[]); _chatIds=snap.chats||[];
    showApp(); shown=true;
    if(snap.at) setSaved(snap.at);
  }
  let me;
  try{ me=await meP; }
  catch(e){
    // No network (not a signed-out session): stay on the copy kept on this device.
    if(shown&&(e.message!=='session'||!navigator.onLine)){ goOffline(); return; }
    location.replace('dashboard.html'); return;
  }
  if(shown&&String(me.client_id)!==String(cid)){ leads=[]; numbers=[]; assignments={}; }
  clientId=String(me.client_id); clientRecord=me.client||{};
  localStorage.setItem('lv_cid',clientId);
  if(me.session_token && !window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(me.email){ myEmail=String(me.email).trim().toLowerCase(); localStorage.setItem('lv_me_email',myEmail); }
  if(CUSTOM_PAGE_GUARD()) return;
  if(!shown){ showApp(); shown=true; } else { applyBrand(); buildNav(); render(); }
  await colsP;
  try{
    const all=await loadLeads(first=>{ if(!leads.length){ leads=first; render(); } });
    leads=all; _lastSig=sigOf(leads); _lastFull=Date.now();
  }catch(e){ showBanner('Could not load leads: '+esc(e.message||'error')+'. <button class="btn sm" onclick="location.reload()">Retry</button>'); }
  await Promise.allSettled([numsP,asgP]);
  $('loadBanner').classList.toggle('hidden',!$('loadBanner').innerHTML||!!leads.length);
  render(); saveSnapSoon(); setSaved(Date.now());
  runAutomations().catch(()=>{});
  cacheModulePages();
  _pollTimer=setInterval(poll,45000);
  setInterval(checkDesktopReminders,5*60000); setTimeout(checkDesktopReminders,4000);
}
// The account's skin is no longer the Flight CRM (an owner / admin picked Classic in the skin picker,
// or Leadvyne Admin changed it): everyone goes to the Classic dashboard. ?skin=preview stays here.
function CUSTOM_PAGE_GUARD(){
  if(new URLSearchParams(location.search).get('skin')==='preview') return false;
  if(String(clientRecord?.custom_dashboard||'').trim()==='flight-crm') return false;
  location.replace('dashboard.html'); return true;
}
function showApp(){
  applyBrand(); buildNav();
  $('splash').classList.add('hidden'); $('app').classList.remove('hidden');
  if(!_wired){ wire(); _wired=true; }
  const start=new URLSearchParams(location.search).get('page')||location.hash.slice(1);
  if(start&&(TITLES[start]||MODULES[start])) go(start); else render();
}
let _wired=false, _lastFull=0;
async function loadNumbers(){ try{ const d=await api(WORKER+'/travel-crm/numbers'); numbers=Array.isArray(d.numbers)?d.numbers:[]; }catch(e){ numbers=[]; } }
async function loadAssignments(){ try{ const d=await api(WORKER+'/channels/inbox-assignments'); assignments={}; (d.assignments||[]).forEach(a=>{ if(a.assigned_email) assignments[String(a.inbox_id)]=String(a.assigned_email).toLowerCase(); }); }catch(e){ assignments={}; } }
// Offline: the device copy stays on screen; it reloads by itself when the connection is back.
function goOffline(){
  showBanner('📴 Offline — showing the copy saved on this device. Changes can be saved once you are back online.');
  window.addEventListener('online',()=>location.reload(),{once:true});
}
function setSaved(at){ const el=$('savedAt'); if(el) el.textContent='Saved on this device · '+new Date(at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}); }
// Ask the service worker to keep the module pages this login can open, so they open instantly too.
function cacheModulePages(){
  const pages=[...new Set(Object.keys(MODULES).filter(moduleOn).map(p=>'/'+frameSrc(p,{}).split('?')[0]))];
  const send=()=>{ const sw=navigator.serviceWorker?.controller; if(!sw) return;
    sw.postMessage({type:'lv-cache-pages',pages});
    // The modules' data this device has read before is refreshed in the background, so the next
    // open shows today's copy at once (sw.js backgroundRefresh, same as the light app).
    sw.postMessage({type:'lv-session',token:sessionToken,client:clientId});
    sw.postMessage({type:'lv-refresh-now'}); };
  (window.requestIdleCallback||setTimeout)(()=>{ if(navigator.serviceWorker?.controller) send(); else navigator.serviceWorker?.addEventListener('controllerchange',send,{once:true}); },3000);
}
function showBanner(html){ const b=$('loadBanner'); b.innerHTML=html; b.classList.remove('hidden'); }

function applyBrand(){
  const c=clientRecord||{};
  const name=String(c.business_name||c.client_name||'CRM').trim();
  const title=cfg().title||'WhatsApp CRM';
  const colour=/^#[0-9a-f]{6}$/i.test(c.brand_color||'')?c.brand_color:(/^#[0-9a-f]{6}$/i.test(c.quote_accent_color||'')?c.quote_accent_color:'');
  if(colour){ const r=document.documentElement.style; r.setProperty('--accent',colour); r.setProperty('--accent-ink',shade(colour,-0.25)); r.setProperty('--accent-soft',tint(colour,0.88)); document.querySelector('meta[name=theme-color]').content=colour; }
  const logo=String(c.brand_logo_url||c.logo_url||c.quote_logo_url||'').trim();
  const mark=/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="" onerror="this.outerHTML='<div class=mark>${esc(initials(name))}</div>'">`:`<div class="mark">${esc(initials(name))}</div>`;
  $('brand').innerHTML=`${mark}<div><div class="nm">${esc(name.toUpperCase())}</div><div class="sub">${esc(title)}</div></div>`;
  $('mobBrand').innerHTML=mark;
  document.title=`${name} · ${title}`;
  const me=team().find(m=>m.email===myEmail);
  $('sideFoot').innerHTML=`<b>${esc(me?.name||myEmail||'')}</b>${seesAll()?'Admin access':'Staff'} ${seesAll()?'· <a href="dashboard.html?classic=1">Full dashboard</a>':''}<br><span id="savedAt" class="saved-at"></span><br><a href="chats.html">WhatsApp inbox</a><button id="btnLogout">Sign out</button>`;
  $('btnLogout').onclick=()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; };
  if(!canWrite()) $('btnNewLead').classList.add('hidden');
}
function hexToRgb(h){ const n=parseInt(h.slice(1),16); return [n>>16&255,n>>8&255,n&255]; }
function rgbHex(a){ return '#'+a.map(v=>Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,'0')).join(''); }
function shade(h,p){ return rgbHex(hexToRgb(h).map(v=>v*(1+p))); }
function tint(h,p){ return rgbHex(hexToRgb(h).map(v=>v+(255-v)*p)); }

/* ═════════ Navigation & wiring ═════════ */
const TITLES={dashboard:'Dashboard',leads:'Leads',pipeline:'Pipeline',followups:'Follow-ups',reports:'Reports',settings:'CRM Settings'};
// The left menu is full on the Dashboard and folds to an icon rail on every other page (more room
// for the leads table, the inbox and the modules); hovering the rail opens it over the page.
// ☰ keeps it open (or folded) everywhere: the choice is remembered on this device.
let _menuPin=localStorage.getItem('fc_menu_pin')||'';   // '' auto · 'open' · 'mini'
// _squeezed: the user started working in a page (clicked or typed in the Inbox / a module, or typed
// a reply in a lead's chat) — the menu folds even if ☰ keeps it open, until ☰ or another page.
let _squeezed=false;
function setMenu(){ $('app').classList.toggle('mini',_squeezed||_menuPin==='mini'||(_menuPin!=='open'&&page!=='dashboard')); peek(false); }
function squeezeMenu(){ if(_squeezed||innerWidth<=900) return; _squeezed=true; setMenu(); }
// Opens a moment after the pointer rests on the rail; picking a page folds it again at once.
let _peekT=null;
function peek(on){ clearTimeout(_peekT); const a=document.querySelector('aside'); if(!on) return a.classList.remove('peek'); _peekT=setTimeout(()=>a.classList.add('peek'),150); }
function toggleMenu(){
  const mini=$('app').classList.contains('mini');
  if(_squeezed){ _squeezed=false; if(mini){ setMenu(); if(!$('app').classList.contains('mini')) return; } }
  _menuPin=mini?'open':(page==='dashboard'?'mini':'');   // folding on a working page = back to auto
  localStorage.setItem('fc_menu_pin',_menuPin); setMenu();
  if(!mini) document.activeElement?.blur();
}
function go(p,opts={}){
  if(MODULES[p]&&!moduleOn(p)) p='dashboard';
  if(p!==page) _squeezed=false;
  if(page==='gensettings'&&p!==page) refreshAccount();
  page=p;
  const mod=MODULES[p];
  setMenu();
  $('content').classList.toggle('framed',!!mod);
  if(!mod) Object.values(_frames).forEach(f=>{ if(f.dataset.stale) reloadFrame(f); });
  document.querySelectorAll('.page').forEach(s=>s.classList.toggle('active',s.id===(mod?'page-frame':'page-'+p)));
  document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));
  $('pageTitle').textContent=mod?mod.label:(TITLES[p]||'');
  $('content').scrollTop=0;
  $('moreSheet').classList.add('hidden');
  if(mod) showModule(p,opts);
  try{ history.replaceState(null,'',location.pathname+location.search.replace(/([?&])page=[^&]*&?/,'$1').replace(/[?&]$/,'')+(p==='dashboard'?'':'#'+p)); }catch(e){}
  render();
}
// General Settings may have changed the name, team, numbers or modules: read them again on leaving it.
async function refreshAccount(){
  try{
    const r=await fetch(`${WORKER}/session/me`,{headers:authH()}); const d=await r.json();
    if(!r.ok||String(d.client_id)!==String(clientId)||!d.client) return;
    clientRecord=d.client;
    if(CUSTOM_PAGE_GUARD()) return;
    await Promise.allSettled([loadNumbers(),loadAssignments()]);
    applyBrand(); buildNav(); render(); saveSnapSoon();
  }catch(e){}
}
function wire(){
  document.addEventListener('click',ev=>{ const b=ev.target.closest('[data-page]'); if(b&&!b.closest('#frames')){ go(b.dataset.page); } });
  $('btnMenu').onclick=toggleMenu;
  // A click or typing inside a module frame moves the focus into it: this window loses focus.
  window.addEventListener('blur',()=>setTimeout(()=>{ const a=document.activeElement; if(a&&a.tagName==='IFRAME'&&a.closest('#frames')) squeezeMenu(); },0));
  // Typing a reply in a lead's WhatsApp chat tab.
  document.addEventListener('input',ev=>{ if(ev.target&&ev.target.id==='msgBox') squeezeMenu(); });
  const side=document.querySelector('aside');
  side.addEventListener('mouseenter',()=>{ if($('app').classList.contains('mini')) peek(true); });
  side.addEventListener('mouseleave',()=>peek(false));
  $('btnMore').onclick=()=>{ buildMore(); $('moreSheet').classList.remove('hidden'); };
  $('moreClose').onclick=()=>$('moreSheet').classList.add('hidden');
  $('moreSheet').onclick=ev=>{ if(ev.target.id==='moreSheet') $('moreSheet').classList.add('hidden'); };
  window.addEventListener('message',onFrameMessage);
  $('btnFast').onclick=enableFast;
  $('btnSkin').onclick=openSkinPicker;
  if('serviceWorker' in navigator){ navigator.serviceWorker.register('sw.js').catch(()=>{});
    navigator.serviceWorker.addEventListener('message',e=>{ if(e.data?.type!=='lv-update'&&e.data?.type!=='lv-data-changed') return;
      if(e.data.type==='lv-data-changed'){ dataChanged(e.data.frame); return; }
      if(!e.data.page||e.data.page==='/flight-crm.html') _updReady=true;
      else frameUpdated(e.data.page); }); }
  document.addEventListener('click',ev=>{
    const gs=ev.target.closest('[data-gset]'); if(gs){ go('gensettings',{sub:gs.dataset.gset}); return; }
    const g=ev.target.closest('[data-go]'); if(g){ go(g.dataset.go); return; }
    const o=ev.target.closest('[data-open]'); if(o){ ev.preventDefault(); openLead(Number(o.dataset.open),o.dataset.enq); return; }
    if(!ev.target.closest('#remPanel')&&!ev.target.closest('#btnBell')) $('remPanel').classList.add('hidden');
  });
  document.querySelectorAll('[data-period-for]').forEach(renderSeg);
  $('q').oninput=()=>{ filt.q=$('q').value.trim().toLowerCase(); leadsShown=60; if(page!=='leads'&&filt.q) go('leads'); else render(); };
  ['fStatus','fStaff','fNumber','fCategory','fWho'].forEach(id=>$(id).onchange=()=>{ filt[{fStatus:'status',fStaff:'staff',fNumber:'number',fCategory:'category',fWho:'who'}[id]]=$(id).value; leadsShown=60; render(); });
  ['pSector','pStaff','pShowClosed','fuStaff'].forEach(id=>$(id).onchange=render);
  $('rFrom').onchange=$('rTo').onchange=render;
  $('btnMoreLeads').onclick=()=>{ leadsShown+=100; render(); };
  $('btnExportLeads').onclick=exportLeads;
  $('btnExportFu').onclick=exportFollowups;
  $('btnNewLead').onclick=()=>openNewLead();
  $('btnBell').onclick=toggleRemPanel;
  $('btnNotify').onclick=askNotify;
  $('btnSaveSettings').onclick=$('btnSaveNumbers').onclick=saveSettings;
  ['input','change'].forEach(t=>$('page-settings').addEventListener(t,()=>markSettings(true)));
  $('btnSearchMob').onclick=()=>{ $('searchBox').classList.toggle('open'); $('q').focus(); };
  if(matchMedia('(max-width:900px)').matches) $('btnSearchMob').style.display='';
  // drawer
  $('drawerBg').onclick=closeDrawer; $('btnDrClose').onclick=closeDrawer; $('btnDrSave').onclick=saveDrawer;
  document.querySelectorAll('.dr-tabs [data-pane]').forEach(b=>b.onclick=()=>setPane(b.dataset.pane));
  document.addEventListener('keydown',ev=>{ if(ev.key==='Escape'){ if($('modalRoot').innerHTML) closeModal(); else if(dr) closeDrawer(); } });
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden){ poll(); return; }
    // A newer version was downloaded in the background: switch to it while nobody is looking.
    if(_updReady&&!dr?.dirty&&!MODULES[page]){ _updReady=false; location.reload(); }
  });
  $('airports').innerHTML=AIRPORTS.map(([c,n])=>`<option value="${esc(n)} (${c})">`).join('');
  window.addEventListener('beforeunload',ev=>{ if(dr?.dirty){ ev.preventDefault(); ev.returnValue=''; } });
}

/* ═════════ Render ═════════ */
function render(){
  const rows=allRows();
  $('cntLeads').textContent=rows.filter(r=>!isClosed(r.e.status)).length;
  const due=myDue().length;
  $('cntFu').textContent=due; $('cntFu').toggleAttribute('data-z',!due); $('bellDot').textContent=due; $('bellDot').classList.toggle('hidden',!due);
  if(page==='dashboard') renderDashboard(rows);
  else if(page==='leads') renderLeads(rows);
  else if(page==='pipeline') renderPipeline(rows);
  else if(page==='followups') renderFollowups(rows);
  else if(page==='reports') renderReports(rows);
  else if(page==='settings') renderSettings();
  sendInboxMap();
}
let _updReady=false;

function staffOptions(sel,{all='All staff',unassigned=true}={}){
  const t=team();
  return `<option value="">${all}</option>`+t.map(m=>`<option value="${esc(m.email)}" ${sel===m.email?'selected':''}>${esc(m.name)}</option>`).join('')+(unassigned?`<option value="__none" ${sel==='__none'?'selected':''}>Unassigned</option>`:'');
}
function matchStaff(l,v){ if(!v) return true; if(v==='__none') return !owner(l); return owner(l)===v; }

/* ── Dashboard ── */
function renderDashboard(rows){
  const h=new Date().getHours();
  const me=team().find(m=>m.email===myEmail);
  $('hello').textContent=(h<12?'Good morning':h<17?'Good afternoon':'Good evening')+(me&&!isOwner()?', '+me.name.split(' ')[0]:'');
  $('helloSub').textContent=`${periodLabel(period.dashboard)} · ${new Date().toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'})}`;
  const rg=periodRange(period.dashboard);
  const inP=rows.filter(r=>inRange(r.e.createdAt,rg));
  const quoted=rows.filter(r=>inRange(r.e.quotedAt,rg));
  const booked=rows.filter(r=>inRange(r.e.bookedAt,rg));
  const lost=rows.filter(r=>inRange(r.e.lostAt,rg));
  const pending=rows.filter(r=>!isClosed(r.e.status)&&r.e.followUp);
  const overdue=pending.filter(r=>fuState(r.e)==='over').length;
  const conv=inP.length?Math.round(inP.filter(r=>r.e.status==='booked').length*100/inP.length):0;
  const val=booked.reduce((s,r)=>s+(Number(r.e.fare)||0),0);
  const k=(cls,ic,bg,l,v,s,act)=>`<button class="kpi ${cls}" ${act}><div class="ic" style="background:${bg}">${ic}</div><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></button>`;
  $('kpis').innerHTML=
    k('hero','💬','', `Leads · ${periodLabel(period.dashboard)}`, inP.length, `${inP.filter(r=>r.e.status==='new').length} still new`, `data-kpi="leads"`)+
    k('','💰','var(--violet-soft)','Fare quoted',quoted.length,`${money(quoted.reduce((s,r)=>s+(Number(r.e.fare)||0),0))||'—'} quoted`,`data-kpi="quoted"`)+
    k('','⏰','var(--amber-soft)','Follow-up pending',pending.length,overdue?`<span style="color:var(--red);font-weight:600">${overdue} overdue</span>`:'none overdue',`data-go="followups"`)+
    k('','🎉','var(--green-soft)','Bookings',booked.length,`${money(val)||'—'} booked`,`data-kpi="booked"`)+
    k('','📈','var(--blue-soft)','Conversion',conv+'%',`${lost.length} lost in period`,`data-go="reports"`);
  $('kpis').querySelectorAll('[data-kpi]').forEach(b=>b.onclick=()=>{ period.leads=period.dashboard; filt.status=b.dataset.kpi==='booked'?'booked':b.dataset.kpi==='quoted'?'quoted':''; document.querySelectorAll('[data-period-for]').forEach(renderSeg); go('leads'); });

  // staff wise
  const t=team(); const by={}; inP.forEach(r=>{ const o=owner(r.l)||'__none'; (by[o]=by[o]||[]).push(r); });
  const staffRows=[...t.map(m=>m.email),...(by.__none?['__none']:[])].filter(e=>by[e]?.length||t.find(m=>m.email===e&&!isOwner(e)));
  $('staffSub').textContent=periodLabel(period.dashboard);
  $('dashStaff').innerHTML=staffRows.length?`<div class="tbl-wrap"><table><thead><tr><th>Staff</th><th>Number</th><th class="num">Leads</th><th class="num">Quoted</th><th class="num">Booked</th><th class="num">Due</th></tr></thead><tbody>${
    staffRows.map(e=>{ const r=by[e]||[]; const num=Object.entries(assignments).filter(([,x])=>x===e).map(([i])=>numberBadge(i)).join(' ');
      const due=pending.filter(x=>(owner(x.l)||'__none')===e&&['over','today'].includes(fuState(x.e))).length;
      return `<tr class="click" data-staff="${esc(e)}"><td><div class="cust"><div class="av">${esc(initials(e==='__none'?'?':staffName(e)))}</div><b>${esc(e==='__none'?'Unassigned':staffName(e))}</b></div></td><td>${num||'<span class="muted small">—</span>'}</td><td class="num"><b>${r.length}</b></td><td class="num">${r.filter(x=>ST[x.e.status].i>=QUOTED_I&&x.e.status!=='lost').length}</td><td class="num">${r.filter(x=>x.e.status==='booked').length}</td><td class="num">${due?`<span class="tag amber">${due}</span>`:'0'}</td></tr>`; }).join('')}</tbody></table></div>`:'<div class="empty"><div class="e">👥</div>No leads in this period</div>';
  $('dashStaff').querySelectorAll('[data-staff]').forEach(tr=>tr.onclick=()=>{ filt.staff=tr.dataset.staff; period.leads=period.dashboard; document.querySelectorAll('[data-period-for]').forEach(renderSeg); go('leads'); });

  // sectors
  const sc=countBy(inP,r=>r.e.sector||'');
  const max=Math.max(1,...Object.values(sc));
  const secList=[...SECTORS.map(s=>s.key),''].filter(k=>sc[k]||k!=='');
  $('dashSectors').innerHTML=secList.map(k=>{ const s=SECTOR_BY_KEY[k]; const n=sc[k]||0;
    return `<div class="bar" data-sector="${k||'__none'}"><span>${s?s.flag+' '+esc(s.label):'🌐 Not set'}</span><div class="track"><div class="fill" style="width:${n*100/max}%"></div></div><span class="num">${n}</span></div>`; }).join('');
  $('dashSectors').querySelectorAll('[data-sector]').forEach(b=>b.onclick=()=>{ filt.sector=b.dataset.sector; period.leads=period.dashboard; document.querySelectorAll('[data-period-for]').forEach(renderSeg); go('leads'); });

  // funnel (current state of the period's enquiries)
  const fc=countBy(inP,r=>r.e.status); const fmax=Math.max(1,...Object.values(fc));
  $('dashFunnel').innerHTML=STATUSES.map(s=>`<div class="bar" data-st="${s.key}"><span>${s.icon} ${esc(s.label)}</span><div class="track"><div class="fill" style="width:${(fc[s.key]||0)*100/fmax}%;background:${s.won?'var(--green)':s.lost?'var(--red)':'var(--accent)'}"></div></div><span class="num">${fc[s.key]||0}</span></div>`).join('');
  $('dashFunnel').querySelectorAll('[data-st]').forEach(b=>b.onclick=()=>{ filt.status=b.dataset.st; period.leads=period.dashboard; document.querySelectorAll('[data-period-for]').forEach(renderSeg); go('leads'); });

  // numbers
  const nc=countBy(inP,r=>String(r.l.InboxId||''));
  const nums=[...new Set([...numbers.map(n=>String(n.inbox_id)),...Object.keys(nc).filter(Boolean)])];
  $('dashNumbers').innerHTML=nums.length?`<div class="tbl-wrap"><table><thead><tr><th>Number</th><th>Staff</th><th class="num">Leads</th><th class="num">Booked</th></tr></thead><tbody>${nums.map(id=>{ const n=numberInfo(id); const r=inP.filter(x=>String(x.l.InboxId||'')===id);
    return `<tr class="click" data-num="${esc(id)}"><td>${numberBadge(id)}<div class="muted small">${esc(n.phone?'+'+String(n.phone).replace(/^\+/,''):n.name)}</div></td><td>${esc(n.staff?staffName(n.staff):'—')}</td><td class="num"><b>${r.length}</b></td><td class="num">${r.filter(x=>x.e.status==='booked').length}</td></tr>`; }).join('')}${nc['']?`<tr><td class="muted">Other / manual</td><td></td><td class="num">${nc['']}</td><td></td></tr>`:''}</tbody></table></div>`:'<div class="empty">No WhatsApp numbers found</div>';
  $('dashNumbers').querySelectorAll('[data-num]').forEach(tr=>tr.onclick=()=>{ filt.number=tr.dataset.num; period.leads=period.dashboard; document.querySelectorAll('[data-period-for]').forEach(renderSeg); go('leads'); });

  // follow-ups due
  const due=myDue().sort((a,b)=>a.e.followUp<b.e.followUp?-1:1).slice(0,6);
  $('dashFu').innerHTML=due.length?due.map(fuMini).join(''):'<div class="empty"><div class="e">✅</div>No follow-ups due today</div>';
  // recent
  const recent=rows.slice().sort((a,b)=>String(b.e.createdAt).localeCompare(String(a.e.createdAt))).slice(0,6);
  $('dashRecent').innerHTML=recent.length?recent.map(({l,e})=>`<div class="rem" data-open="${l.Id}" data-enq="${esc(e.id)}" style="border-radius:10px"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(nameOf(l))}</b>${statusTag(e.status)}</div><div class="muted">${esc(routeText(e)||'Route not collected yet')} · ${numberBadge(l.InboxId)} · ${esc(ago(e.createdAt))}</div></div>`).join(''):'<div class="empty">No enquiries yet</div>';
}
function fuMini({l,e}){
  const s=fuState(e);
  return `<div class="rem" data-open="${l.Id}" data-enq="${esc(e.id)}" style="border-radius:10px"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(nameOf(l))}</b><span class="tag ${s==='over'?'red':'amber'}">${s==='over'?'Overdue · '+fmtDate(e.followUp):'Today'}</span></div><div class="muted">${esc(routeText(e)||'—')}${e.fare?' · '+money(e.fare):''} · ${esc(staffName(owner(l)))}</div>${e.followNote?`<div class="small">📝 ${esc(e.followNote)}</div>`:''}</div>`;
}
function countBy(arr,fn){ const o={}; arr.forEach(x=>{ const k=fn(x); o[k]=(o[k]||0)+1; }); return o; }
function routeText(e){ const f=cityOf(e.from), t=cityOf(e.to); return f||t?`${f||'?'} → ${t||'?'}`:''; }
function paxText(e){ const a=Number(e.adults)||0,c=Number(e.children)||0,i=Number(e.infants)||0; if(!a&&!c&&!i) return ''; return [a?`${a} Adult${a>1?'s':''}`:'',c?`${c} Child${c>1?'ren':''}`:'',i?`${i} Infant${i>1?'s':''}`:''].filter(Boolean).join(', '); }
const paxNum=e=>(Number(e.adults)||0)+(Number(e.children)||0)+(Number(e.infants)||0);

/* ── Leads ── */
function filteredRows(rows,{usePeriod=true}={}){
  const rg=periodRange(period.leads);
  return rows.filter(({l,e})=>{
    const byEvent=(filt.status==='quoted'||filt.status==='booked')&&period.leads!=='all';
    if(usePeriod&&period.leads!=='all'&&!byEvent&&!inRange(e.createdAt,rg)) return false;
    if(filt.sector&&(filt.sector==='__none'?e.sector:e.sector!==filt.sector)) return false;
    if(filt.status&&(byEvent?!inRange(filt.status==='quoted'?e.quotedAt:e.bookedAt,rg):e.status!==filt.status)) return false;
    if(!matchStaff(l,filt.staff)) return false;
    if(filt.number&&String(l.InboxId||'')!==filt.number) return false;
    if(filt.category&&(filt.category==='__none'?e.category:e.category!==filt.category)) return false;
    if(filt.q){ const hay=[nameOf(l),l.Phone,leadCode(l,e),e.from,e.to,routeText(e),e.requirement,SECTOR_BY_KEY[e.sector]?.label,e.category].join(' ').toLowerCase(); if(!hay.includes(filt.q)&&!String(l.Phone||'').replace(/\D/g,'').includes(filt.q.replace(/\D/g,'')||'§')) return false; }
    return true;
  }).sort((a,b)=>String(b.l.LastMsgAt||b.e.createdAt).localeCompare(String(a.l.LastMsgAt||a.e.createdAt)));
}
function renderLeads(rows){
  const ex=allRows(true); if(filt.who==='ex') rows=ex;
  // sector cards: counts follow every filter except sector
  const sv=filt.sector; filt.sector='';
  const pre=filteredRows(rows); filt.sector=sv;
  const sc=countBy(pre,r=>r.e.sector||'__none');
  $('leadSectors').innerHTML=`<button class="sector ${!filt.sector?'active':''}" data-s=""><span class="fl">🧾</span><span><span class="n">${pre.length}</span><br><span class="t">All sectors</span></span></button>`+
    SECTORS.map(s=>`<button class="sector ${filt.sector===s.key?'active':''}" data-s="${s.key}"><span class="fl">${s.flag}</span><span><span class="n">${sc[s.key]||0}</span><br><span class="t">${esc(s.label)}</span></span></button>`).join('')+
    (sc.__none?`<button class="sector ${filt.sector==='__none'?'active':''}" data-s="__none"><span class="fl">🌐</span><span><span class="n">${sc.__none}</span><br><span class="t">Sector not set</span></span></button>`:'');
  $('leadSectors').onclick=ev=>{ const b=ev.target.closest('[data-s]'); if(!b) return; filt.sector=b.dataset.s; leadsShown=60; render(); };
  $('fStatus').innerHTML=`<option value="">All statuses</option>`+STATUSES.map(s=>`<option value="${s.key}" ${filt.status===s.key?'selected':''}>${s.icon} ${esc(s.label)}</option>`).join('');
  $('fStaff').innerHTML=staffOptions(filt.staff); $('fStaff').classList.toggle('hidden',!seesAll());
  $('fNumber').innerHTML=`<option value="">All numbers</option>`+numbers.map(n=>{ const i=numberInfo(n.inbox_id); return `<option value="${esc(i.id)}" ${filt.number===i.id?'selected':''}>📲 ${esc(i.label)}${i.phone?' · '+esc(i.phone):''}</option>`; }).join('');
  $('fCategory').innerHTML=`<option value="">All categories</option>`+CATEGORIES.map(([c,i])=>`<option value="${esc(c)}" ${filt.category===c?'selected':''}>${i} ${esc(c)}</option>`).join('')+`<option value="__none" ${filt.category==='__none'?'selected':''}>Not set</option>`;
  $('fWho').innerHTML=`<option value="">👥 Customers</option><option value="ex" ${filt.who==='ex'?'selected':''}>🚫 Personal / staff (${ex.length})</option>`;
  const list=filteredRows(rows);
  $('leadsCount').textContent=`${list.length} enquir${list.length===1?'y':'ies'}`;
  const show=list.slice(0,leadsShown);
  $('btnMoreLeads').classList.toggle('hidden',list.length<=leadsShown);
  const fu=e=>{ const s=fuState(e); return s?`<span class="tag ${s==='over'?'red':s==='today'?'amber':'gray'}">${s==='over'?'⚠️ ':''}${fmtDate(e.followUp)}</span>`:'<span class="muted small">—</span>'; };
  $('leadsBody').innerHTML=show.length?show.map(({l,e})=>`<tr class="click" data-open="${l.Id}" data-enq="${esc(e.id)}">
    <td class="nowrap mono"><b>${esc(leadCode(l,e))}</b>${enqsOf(l).length>1?`<div class="muted small">${enqsOf(l).length} enquiries</div>`:''}</td>
    <td><div class="cust"><div class="av">${esc(initials(nameOf(l)))}</div><div><b>${esc(nameOf(l))}</b><span class="muted small">${esc(phoneOf(l))}</span></div></div></td>
    <td>${numberBadge(l.InboxId)}<div class="muted small">${esc(fmtDate(e.createdAt))}</div></td>
    <td>${sectorTag(e.sector)}<div class="small" style="margin-top:3px">${esc(routeText(e))}</div></td>
    <td class="small nowrap">${e.category?`${CAT_ICON[e.category]||'🗂️'} ${esc(e.category)}`:'<span class="muted">—</span>'}</td>
    <td class="nowrap small">${e.depart?'🛫 '+esc(fmtDate(e.depart)):'<span class="muted">—</span>'}${e.ret?'<br>🛬 '+esc(fmtDate(e.ret)):''}</td>
    <td class="num">${paxNum(e)||'—'}</td>
    <td class="num nowrap"><b>${money(e.fare)||'—'}</b></td>
    <td>${statusTag(e.status)}</td>
    <td>${fu(e)}</td>
    <td class="small">${esc(staffName(owner(l)))}</td>
    <td class="small muted nowrap">${esc(ago(l.LastMsgAt||e.createdAt))}</td></tr>`).join(''):`<tr><td colspan="12"><div class="empty"><div class="e">🔍</div>No enquiries match these filters</div></td></tr>`;
  $('leadsCards').innerHTML=show.length?show.map(({l,e})=>`<div class="lcard" data-open="${l.Id}" data-enq="${esc(e.id)}">
    <div class="top"><div class="av">${esc(initials(nameOf(l)))}</div><div style="flex:1;min-width:0"><b>${esc(nameOf(l))}</b><div class="muted small">${esc(leadCode(l,e))} · ${esc(phoneOf(l))}</div></div><span class="muted small">${esc(ago(l.LastMsgAt||e.createdAt))}</span></div>
    <div class="route">${SECTOR_BY_KEY[e.sector]?.flag||'🌐'} ${esc(routeText(e)||'Route not collected yet')}${e.fare?` · <b>${money(e.fare)}</b>`:''}</div>
    <div class="meta">${statusTag(e.status)} ${e.category?`<span class="tag gray">${CAT_ICON[e.category]||''} ${esc(e.category)}</span>`:''} ${numberBadge(l.InboxId)} ${e.depart?`<span class="tag gray">🛫 ${esc(fmtDate(e.depart))}</span>`:''} ${fuState(e)?fu(e):''}</div></div>`).join(''):'<div class="empty"><div class="e">🔍</div>No enquiries match these filters</div>';
}

/* ── Pipeline ── */
function renderPipeline(rows){
  $('pSector').innerHTML=`<option value="">All sectors</option>`+SECTORS.map(s=>`<option value="${s.key}">${s.flag} ${esc(s.label)}</option>`).join('');
  $('pSector').value=$('pSector').dataset.v||''; $('pSector').onchange=()=>{ $('pSector').dataset.v=$('pSector').value; render(); };
  const sv=$('pStaff').dataset.v||''; $('pStaff').innerHTML=staffOptions(sv); $('pStaff').onchange=()=>{ $('pStaff').dataset.v=$('pStaff').value; render(); }; $('pStaff').classList.toggle('hidden',!seesAll());
  const cutoff=addDays(todayStr(),-30), showOld=$('pShowClosed').checked;
  const list=rows.filter(({l,e})=>{
    if($('pSector').value&&e.sector!==$('pSector').value) return false;
    if(!matchStaff(l,sv)) return false;
    if(filt.q&&!(nameOf(l)+' '+l.Phone+' '+routeText(e)).toLowerCase().includes(filt.q)) return false;
    if(isClosed(e.status)&&!showOld){ const at=localDay(parseDate(e.bookedAt||e.lostAt)||new Date()); if(at<cutoff) return false; }
    return true;
  });
  const by={}; list.forEach(r=>(by[r.e.status]=by[r.e.status]||[]).push(r));
  $('board').innerHTML=STATUSES.map(s=>{ const items=(by[s.key]||[]).sort((a,b)=>String(b.l.LastMsgAt||b.e.createdAt).localeCompare(String(a.l.LastMsgAt||a.e.createdAt)));
    const sum=items.reduce((t,r)=>t+(Number(r.e.fare)||0),0);
    return `<div class="col" data-col="${s.key}"><div class="col-h">${s.icon} ${esc(s.label)}<span class="c">${items.length}</span></div>${sum?`<div class="col-h sum" style="padding-top:0">${money(sum)}</div>`:''}<div class="col-b">${
      items.slice(0,150).map(({l,e})=>`<div class="kc ${fuState(e)==='over'?'overdue':''}" draggable="${canWrite()}" data-lead="${l.Id}" data-enq="${esc(e.id)}"><div class="nm"><span>${esc(nameOf(l))}</span><span class="muted small mono">${esc(leadCode(l,e))}</span></div><div class="rt">${SECTOR_BY_KEY[e.sector]?.flag||'🌐'} ${esc(routeText(e)||'Route not set')}</div><div class="ft"><span>${e.depart?'🛫 '+esc(fmtDate(e.depart)):''} ${e.fare?'<b style="color:var(--ink)">'+money(e.fare)+'</b>':''}</span><span>${fuState(e)?'⏰ '+esc(fmtDate(e.followUp)):esc(staffName(owner(l)).split(' ')[0])}</span></div></div>`).join('')||'<div class="muted small" style="text-align:center;padding:14px 0">Drop here</div>'}</div></div>`; }).join('');
  const board=$('board');
  board.querySelectorAll('.kc').forEach(c=>{
    c.onclick=()=>openLead(Number(c.dataset.lead),c.dataset.enq);
    c.ondragstart=ev=>{ ev.dataTransfer.setData('text/plain',c.dataset.lead+'|'+c.dataset.enq); };
  });
  board.querySelectorAll('.col').forEach(col=>{
    col.ondragover=ev=>{ ev.preventDefault(); col.classList.add('drop'); };
    col.ondragleave=()=>col.classList.remove('drop');
    col.ondrop=ev=>{ ev.preventDefault(); col.classList.remove('drop'); const [lid,eid]=ev.dataTransfer.getData('text/plain').split('|'); quickStatus(Number(lid),eid,col.dataset.col); };
  });
}

/* ── Follow-ups ── */
function renderFollowups(rows){
  const sv=$('fuStaff').dataset.v??(seesAll()?'':myEmail);
  $('fuStaff').innerHTML=staffOptions(sv,{all:'Everyone'}); $('fuStaff').classList.toggle('hidden',!seesAll());
  $('fuStaff').onchange=()=>{ $('fuStaff').dataset.v=$('fuStaff').value; render(); };
  $('btnNotify').classList.toggle('hidden',!('Notification' in window)||Notification.permission==='granted');
  const t=todayStr(), wk=addDays(t,7);
  const list=rows.filter(({l,e})=>!isClosed(e.status)&&e.followUp&&matchStaff(l,sv));
  const groups=[
    ['over','⚠️ Overdue — customer not updated',list.filter(r=>r.e.followUp<t)],
    ['today','📅 Today',list.filter(r=>r.e.followUp===t)],
    ['later','🗓️ Next 7 days',list.filter(r=>r.e.followUp>t&&r.e.followUp<=wk)],
    ['later','Later',list.filter(r=>r.e.followUp>wk)],
  ];
  const noDate=rows.filter(({l,e})=>!isClosed(e.status)&&!e.followUp&&ST[e.status].i>=QUOTED_I&&matchStaff(l,sv));
  $('fuWrap').innerHTML=groups.filter(g=>g[2].length).map(([cls,title,items])=>`<div class="fu-group"><h4>${title}<span class="tag ${cls==='over'?'red':cls==='today'?'amber':'gray'}">${items.length}</span></h4><div class="fu-list">${
    items.sort((a,b)=>a.e.followUp<b.e.followUp?-1:1).map(({l,e})=>`<div class="fu ${cls}">
      <div class="h"><div><b>${esc(nameOf(l))}</b><div class="muted small">${esc(leadCode(l,e))} · ${esc(phoneOf(l))}</div></div>${statusTag(e.status)}</div>
      <div class="kv"><span>Route</span><span>${SECTOR_BY_KEY[e.sector]?.flag||''} ${esc(routeText(e)||'—')}</span><span>Quoted fare</span><span><b>${money(e.fare)||'—'}</b></span><span>Follow-up date</span><span>${esc(fmtDate(e.followUp,{year:true}))}${e.followTime?' · '+esc(e.followTime):''}${cls==='over'?` <span style="color:var(--red)">(${Math.round((new Date(t)-new Date(e.followUp))/864e5)}d late)</span>`:''}</span><span>Assigned staff</span><span>${esc(staffName(owner(l)))}</span>${e.followNote?`<span>Note</span><span>${esc(e.followNote)}</span>`:''}</div>
      <div class="acts"><button class="btn sm primary" data-open="${l.Id}" data-enq="${esc(e.id)}">Open</button>${waLink(l)?`<a class="btn sm" href="${waLink(l)}" target="_blank" rel="noopener">WhatsApp</a>`:''}${canWrite()?`<button class="btn sm" data-snooze="${l.Id}|${esc(e.id)}|1">+1 day</button><button class="btn sm" data-snooze="${l.Id}|${esc(e.id)}|3">+3 days</button><button class="btn sm" data-fudone="${l.Id}|${esc(e.id)}">✓ Done</button>`:''}</div></div>`).join('')}</div></div>`).join('')
    +(noDate.length?`<div class="fu-group"><h4>💡 Quoted but no follow-up date<span class="tag gray">${noDate.length}</span></h4><div class="fu-list">${noDate.slice(0,30).map(({l,e})=>`<div class="fu"><div class="h"><div><b>${esc(nameOf(l))}</b><div class="muted small">${esc(routeText(e)||'—')} · ${money(e.fare)||''}</div></div>${statusTag(e.status)}</div><div class="acts"><button class="btn sm primary" data-open="${l.Id}" data-enq="${esc(e.id)}">Set follow-up</button></div></div>`).join('')}</div></div>`:'')
    ||'<div class="card empty"><div class="e">✅</div>No follow-ups pending. Nice work!</div>';
  $('fuWrap').querySelectorAll('[data-snooze]').forEach(b=>b.onclick=()=>{ const [lid,eid,n]=b.dataset.snooze.split('|'); snooze(Number(lid),eid,Number(n)); });
  $('fuWrap').querySelectorAll('[data-fudone]').forEach(b=>b.onclick=()=>{ const [lid,eid]=b.dataset.fudone.split('|'); openLead(Number(lid),eid,{focusStatus:true}); });
}

/* ═════════ Reports ═════════ */
const REPORTS=[['staff','👥 Staff performance'],['sector','🌍 Sector wise'],['fare','💰 Fare quotations'],['booked','🎉 Booked vs not booked'],['pending','⏰ Pending follow-ups'],['lost','❌ Lost customers'],['number','📲 WhatsApp number wise']];
function reportData(rows){
  const rg=periodRange(period.reports);
  const inP=rows.filter(r=>inRange(r.e.createdAt,rg));
  const pct=(a,b)=>b?Math.round(a*100/b)+'%':'—';
  const quotedOf=list=>list.filter(r=>ST[r.e.status].i>=QUOTED_I&&r.e.status!=='lost'||r.e.fare>0);
  const sumFare=list=>list.reduce((s,r)=>s+(Number(r.e.fare)||0),0);
  const group=(keyFn,keys,labelFn)=>keys.map(k=>{ const r=inP.filter(x=>keyFn(x)===k); const b=r.filter(x=>x.e.status==='booked');
    return [labelFn(k), r.length, quotedOf(r).length, r.filter(x=>x.e.status==='followup'||fuState(x.e)).length, b.length, r.filter(x=>x.e.status==='lost').length, pct(b.length,r.length), money(sumFare(b))||'—']; }).filter(x=>x[1]);
  const H=['Leads','Quoted','Follow-up','Booked','Lost','Conversion','Booked value'];
  const detail=(list)=>list.map(({l,e})=>[leadCode(l,e),nameOf(l),phoneOf(l),numberInfo(l.InboxId)?.label||'',SECTOR_BY_KEY[e.sector]?.label||'',routeText(e),e.depart?fmtDate(e.depart,{year:true}):'',paxNum(e)||'',e.fare?money(e.fare):'',ST[e.status].label,staffName(owner(l)),fmtDate(e.createdAt,{year:true})]);
  const DH=['Lead ID','Customer','WhatsApp','Number','Sector','Route','Travel date','Pax','Quoted fare','Status','Staff','Enquiry date'];
  switch(reportTab){
    case 'staff': { const t=team().map(m=>m.email); const keys=[...t,...(inP.some(r=>!owner(r.l))?['']:[])];
      return {head:['Staff',...H], rows:group(r=>owner(r.l),keys,k=>k?staffName(k):'Unassigned'), note:'Leads created in the period, by the staff member who handles them now.'}; }
    case 'sector': return {head:['Sector',...H], rows:group(r=>r.e.sector||'',[...SECTORS.map(s=>s.key),''],k=>SECTOR_BY_KEY[k]?`${SECTOR_BY_KEY[k].flag} ${SECTOR_BY_KEY[k].label}`:'Not set')};
    case 'number': { const keys=[...new Set([...numbers.map(n=>String(n.inbox_id)),...inP.map(r=>String(r.l.InboxId||''))])];
      return {head:['WhatsApp number',...H], rows:group(r=>String(r.l.InboxId||''),keys,k=>{ const n=numberInfo(k); return n?`${n.label}${n.phone?' ('+n.phone+')':''}`:'Other / manual'; })}; }
    case 'fare': { const list=rows.filter(r=>inRange(r.e.quotedAt,rg)&&r.e.fare>0);
      return {head:DH, rows:detail(list), total:`${list.length} quotations · ${money(sumFare(list))||'—'} quoted · ${list.filter(r=>r.e.status==='booked').length} booked`}; }
    case 'booked': { const b=inP.filter(r=>r.e.status==='booked'), lost=inP.filter(r=>r.e.status==='lost'), open=inP.filter(r=>!isClosed(r.e.status));
      return {head:['Result','Enquiries','Share','Value'], rows:[['🎉 Booked',b.length,pct(b.length,inP.length),money(sumFare(b))||'—'],['❌ Not booked (lost)',lost.length,pct(lost.length,inP.length),money(sumFare(lost))||'—'],['⏳ Still open',open.length,pct(open.length,inP.length),money(sumFare(open))||'—'],['Total',inP.length,'100%','']],
        extra:{head:DH, rows:detail(b)}, extraTitle:'Booked enquiries'}; }
    case 'pending': { const list=rows.filter(r=>!isClosed(r.e.status)&&r.e.followUp).sort((a,b)=>a.e.followUp<b.e.followUp?-1:1);
      return {head:['Follow-up date','State','Note',...DH], rows:list.map(r=>[fmtDate(r.e.followUp,{year:true}),fuState(r.e)==='over'?'Overdue':fuState(r.e)==='today'?'Today':'Upcoming',r.e.followNote||'',...detail([r])[0]]), total:`${list.length} pending · ${list.filter(r=>fuState(r.e)==='over').length} overdue`, note:'All open follow-ups (not limited to the period).'}; }
    case 'lost': { const list=rows.filter(r=>inRange(r.e.lostAt,rg)); const reasons=countBy(list,r=>r.e.lostReason||'No reason given');
      return {head:['Reason',...DH], rows:list.map(r=>[r.e.lostReason||'—',...detail([r])[0]]), summary:Object.entries(reasons).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<span class="chip">${esc(k)} <span class="c">${v}</span></span>`).join(''), total:`${list.length} lost customers`}; }
  }
  return {head:[],rows:[]};
}
function renderReports(rows){
  $('reportTabs').innerHTML=REPORTS.map(([k,l])=>`<button class="chip ${reportTab===k?'active':''}" data-r="${k}">${l}</button>`).join('');
  $('reportTabs').onclick=ev=>{ const b=ev.target.closest('[data-r]'); if(!b) return; reportTab=b.dataset.r; render(); };
  const d=reportData(rows);
  const title=REPORTS.find(r=>r[0]===reportTab)[1];
  const table=(head,rws)=>rws.length?`<div class="tbl-wrap"><table><thead><tr>${head.map((h,i)=>`<th class="${i&&typeof rws[0][i]==='number'?'num':''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rws.map(r=>`<tr>${r.map(c=>`<td class="${typeof c==='number'?'num':''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<div class="empty"><div class="e">📭</div>Nothing in this period</div>';
  $('reportCard').innerHTML=`<div class="card-h"><div><h3>${title}</h3><div class="sub">${esc(periodLabel(period.reports))}${d.note?' · '+esc(d.note):''}</div></div><button class="btn sm" id="btnExportReport">⬇️ Export Excel / CSV</button></div>
    ${d.total?`<p style="margin-bottom:12px;font-weight:600">${esc(d.total)}</p>`:''}${d.summary?`<div class="chips" style="margin-bottom:12px">${d.summary}</div>`:''}
    ${table(d.head,d.rows)}${d.extra?`<h3 style="font:700 14px var(--disp);margin:18px 0 10px">${esc(d.extraTitle)}</h3>${table(d.extra.head,d.extra.rows)}`:''}`;
  $('btnExportReport').onclick=()=>downloadCsv(`${reportTab}-report-${periodRange(period.reports).join('_')}`,[d.head,...d.rows,...(d.extra?[[],[d.extraTitle],d.extra.head,...d.extra.rows]:[])]);
}
function downloadCsv(name,rows){
  const q=v=>{ const s=v==null?'':String(v); return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s; };
  const blob=new Blob(['﻿'+rows.map(r=>r.map(q).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name.replace(/[^\w.-]+/g,'-')+'.csv'; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },500);
}
function exportLeads(){
  const list=filteredRows(allRows(filt.who==='ex'));
  downloadCsv('leads-'+todayStr(),[['Lead ID','Customer','WhatsApp','Source number','Enquiry date','Staff','Category','Sector','From','To','Travel date','Return date','Passengers','Quoted amount','Requirement','Status','Next follow-up','Follow-up note','Lost reason','Last message'],
    ...list.map(({l,e})=>[leadCode(l,e),nameOf(l),phoneOf(l),numberInfo(l.InboxId)?.label||'',fmtDT(e.createdAt),staffName(owner(l)),e.category||'',SECTOR_BY_KEY[e.sector]?.label||'',e.from,e.to,e.depart,e.ret,paxText(e),e.fare||'',e.requirement,ST[e.status].label,e.followUp,e.followNote,e.lostReason,fmtDT(l.LastMsgAt)])]);
}
function exportFollowups(){
  const list=allRows().filter(r=>!isClosed(r.e.status)&&r.e.followUp).sort((a,b)=>a.e.followUp<b.e.followUp?-1:1);
  downloadCsv('follow-ups-'+todayStr(),[['Follow-up date','Customer','WhatsApp','Lead ID','Route','Quoted fare','Status','Staff','Note'],...list.map(({l,e})=>[e.followUp,nameOf(l),phoneOf(l),leadCode(l,e),routeText(e),e.fare||'',ST[e.status].label,staffName(owner(l)),e.followNote])]);
}

/* ═════════ Settings ═════════ */
// Typed but not saved yet: a background refresh must not put the saved values back over it.
let _setDirty=false;
function markSettings(on){ _setDirty=on; document.querySelectorAll('.set-unsaved').forEach(e=>e.classList.toggle('hidden',!on)); }
function renderSettings(){
  if(!seesAll()){ go('dashboard'); return; }
  if(_setDirty) return;
  loadFastStatus();
  const c=cfg();
  $('sPrefix').value=c.prefix||prefix(); $('sTitle').value=c.title||''; $('sCurrency').value=c.currency||'INR';
  $('sLost').value=(c.lost&&c.lost.length?c.lost:DEFAULT_LOST).join('\n');
  $('sExcluded').value=(Array.isArray(c.excluded)?c.excluded:[]).map(x=>[x.phone,x.name].filter(Boolean).join(', ')).join('\n');
  $('sFuDays').value=String(c.fuDays||1); $('sFuTime').value=c.fuTime||'10:00';
  $('sNumbers').innerHTML=numbers.length?`<div class="tbl-wrap"><table><thead><tr><th>WhatsApp number</th><th>Label shown in the CRM</th><th>Handled by</th></tr></thead><tbody>${numbers.map(n=>{ const i=numberInfo(n.inbox_id);
    return `<tr><td>${numberBadge(i.id)}<div class="muted small">${esc(n.phone||n.name||'Inbox '+i.id)}</div></td><td><input class="pill" data-numlabel="${esc(i.id)}" value="${esc(c.numbers?.[i.id]?.label||'')}" placeholder="Number ${i.idx+1}"></td><td>${i.staff?esc(staffName(i.staff)):'<span class="tag amber">Not assigned</span>'}</td></tr>`; }).join('')}</tbody></table></div>`:'<div class="empty">No WhatsApp numbers connected yet.</div>';
}
// One number per line, with an optional name: "+91 98000 11111, Driver Salim".
function readExcluded(){
  return $('sExcluded').value.split('\n').map(s=>{ const m=/^[^\d+]*(\+?[\d\s()-]{8,})[\s,;:-]*(.*)$/.exec(s.trim()); if(!m) return null; const phone=m[1].replace(/\D/g,''); return phone.length>=8?{phone,name:m[2].trim().slice(0,40)}:null; }).filter(Boolean).slice(0,300);
}
async function saveSettings(){
  const btns=[$('btnSaveSettings'),$('btnSaveNumbers')]; btns.forEach(b=>b.disabled=true);
  try{
    const nums={}; document.querySelectorAll('[data-numlabel]').forEach(i=>{ const v=i.value.trim(); if(v) nums[i.dataset.numlabel]={label:v.slice(0,30)}; });
    const next={...cfg(), prefix:$('sPrefix').value.trim().toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,5), title:$('sTitle').value.trim().slice(0,40), currency:$('sCurrency').value,
      lost:$('sLost').value.split('\n').map(s=>s.trim()).filter(Boolean).slice(0,20), fuDays:Number($('sFuDays').value)||1, fuTime:$('sFuTime').value||'10:00', numbers:nums, excluded:readExcluded()};
    try{ const m=await ncGet(`${NC}/api/v2/meta/tables/${CLIENTS_TABLE}`); if(!(m.columns||[]).some(c=>c.title==='flight_crm_config')) await ncPost(`${NC}/api/v2/meta/tables/${CLIENTS_TABLE}/columns`,{column_name:'flight_crm_config',title:'flight_crm_config',uidt:'LongText'}); }catch(e){}
    const val=JSON.stringify(next);
    await ncPatch(`${NC}/api/v2/tables/${CLIENTS_TABLE}/records`,{Id:Number(clientId),flight_crm_config:val});
    clientRecord.flight_crm_config=val;
    markSettings(false);
    postFrame('chats',{source:'lv-dashboard',numConfig:val}); // the Inbox shows the new number labels at once
    applyBrand(); toast('Settings saved','ok'); render(); saveSnapSoon();
  }catch(e){ toast('Could not save settings: '+e.message,'err'); }
  finally{ btns.forEach(b=>b.disabled=false); }
}

/* ═════════ Lead drawer ═════════ */
// The form's copy, and the values it started from: only what was changed in the form is saved, so a
// field the chat fills meanwhile is not put back.
function draftOf(e){ return {draft:JSON.parse(JSON.stringify(e)), base:JSON.parse(JSON.stringify(e))}; }
function findLead(id){ return leads.find(l=>Number(l.Id)===Number(id)); }
function openLead(id,enqId,opts={}){
  const l=findLead(id); if(!l) return;
  if(dr?.dirty&&Number(dr.leadId)!==Number(id)&&!confirm('Discard unsaved changes?')) return;
  const list=enqsOf(l);
  let idx=list.findIndex(e=>e.id===enqId); if(idx<0) idx=list.length-1;
  dr={leadId:l.Id, idx, ...draftOf(list[idx]), owner:owner(l), name:l.Name||'', dirty:false, pane:dr&&Number(dr.leadId)===Number(id)?dr.pane:'details', thread:null};
  $('drawer').classList.add('show'); $('drawerBg').classList.add('show'); $('drawer').setAttribute('aria-hidden','false');
  renderDrawer();
  setPane(dr.pane);
  if(opts.focusStatus) setTimeout(()=>$('dStatus')?.focus(),300);
  l._openedAt=Date.now();
  fetchFresh(l).then(saveSnapSoon).catch(()=>{});
}
// The full row (TravelStatusLog, notes…) and the newest saved enquiries, in case another staff
// member changed it since the list loaded.
async function fetchFresh(l){
  const f=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${l.Id}`);
  const changed=['TravelRoute','TravelTrips','NextTravelDate','EnquiryType','FcFares','LastAgentMsgAt','Tags'].some(k=>String(f[k]||'')!==String(l[k]||''))||String(f.FcEnquiries||'')!==String(l.FcEnquiries||'')||String(f.Owner||'')!==String(l.Owner||'')||(!l.FcEnquiries&&!l._full&&!!f.TravelStatusLog);
  Object.assign(l,f); l._full=true; delete l._audit;
  if(changed){ delete l._enqs; delete l._audit; if(dr&&Number(dr.leadId)===Number(l.Id)&&!dr.dirty){ const list=enqsOf(l); dr.idx=Math.min(dr.idx,list.length-1); Object.assign(dr,draftOf(list[dr.idx])); dr.owner=owner(l); renderDrawer(); setPane(dr.pane); } render(); }
  else if(dr&&Number(dr.leadId)===Number(l.Id)&&dr.pane==='history') renderHistory();
}
function closeDrawer(){
  if(dr?.dirty&&!confirm('You have unsaved changes. Close without saving?')) return;
  dr=null; $('drawer').classList.remove('show'); $('drawerBg').classList.remove('show'); $('drawer').setAttribute('aria-hidden','true');
}
function setPane(p){
  if(!dr) return; dr.pane=p;
  document.querySelectorAll('.dr-tabs [data-pane]').forEach(b=>b.classList.toggle('active',b.dataset.pane===p));
  document.querySelectorAll('.dr-pane').forEach(x=>x.classList.toggle('active',x.id==='pane-'+p));
  $('drFoot').style.display=p==='details'?'':'none';
  if(p==='chat') renderChat();
  if(p==='history') renderHistory();
}
function markDirty(){ if(!dr) return; dr.dirty=true; $('drMsg').textContent='Unsaved changes'; }
// ‹ › on a row wider than its box (hscroll.js).
const scrollRow=el=>{ if(window.LVHScroll) LVHScroll(el); };
function renderDrawer(){
  const l=findLead(dr.leadId); const list=enqsOf(l); const e=dr.draft;
  const prior=list.filter(x=>x.status==='booked').length;
  $('drTop').innerHTML=`<div class="av">${esc(initials(nameOf(l)))}</div><div style="min-width:0"><h2>${esc(nameOf(l))}</h2><div class="meta"><span class="tag gray mono">${esc(leadCode(l,e))}</span><span class="tag gray">📞 ${esc(phoneOf(l))}</span>${numberBadge(l.InboxId)}${excludedBy(l)?'<span class="tag red">🚫 Personal / staff — not a customer</span>':''}${list.length>1?`<span class="tag violet">🔁 Returning customer · ${list.length} enquiries</span>`:''}${prior?`<span class="tag green">🎫 Booked ${prior}× before</span>`:''}</div></div>
    <div style="margin-left:auto;display:flex;gap:6px"><button class="dr-close" id="drX">✕</button></div>`;
  $('drX').onclick=closeDrawer;
  const acts=[
    moduleOn('inbox')?`<button class="btn" data-act="inbox">💬 Open in Inbox</button>`:(waLink(l)?`<a class="btn" href="${waLink(l)}" target="_blank" rel="noopener">💬 WhatsApp</a>`:''),
    moduleOn('trips')?`<button class="btn" data-act="trip">🎫 Create trip / booking</button>`:'',
    moduleOn('quotes')?`<button class="btn" data-act="quote">🗺️ New quote / itinerary</button>`:'',
    moduleOn('live')?`<button class="btn" data-act="live">🔴 Search live fares</button>`:'',
    moduleOn('travellers')?`<button class="btn" data-act="travellers">🧳 Travellers</button>`:'',
    canWrite()?`<button class="btn" data-act="exclude">${excludedBy(l)?'👥 Back to customers':'🚫 Personal / staff number'}</button>`:'',
  ].filter(Boolean).join('');
  let box=$('drActs'); if(!box){ box=document.createElement('div'); box.id='drActs'; box.className='dr-acts'; $('drTop').after(box); }
  box.innerHTML=acts; box.classList.toggle('hidden',!acts);
  box.onclick=ev=>{ const b=ev.target.closest('[data-act]'); if(!b) return; leadAction(l,b.dataset.act); };
  $('enqBar').innerHTML=list.map((x,i)=>`<button class="${i===dr.idx?'active':''}" data-i="${i}">${SECTOR_BY_KEY[x.sector]?.flag||'✈️'} #${x.seq} ${esc(routeText(x)||'Enquiry')} · ${ST[x.status].icon}</button>`).join('')+(canWrite()?'<button data-new="1">＋ New enquiry</button>':'');
  $('enqBar').onclick=ev=>{ const b=ev.target.closest('button'); if(!b) return; if(b.dataset.new) return newEnquiryFor(l); const i=Number(b.dataset.i); if(i===dr.idx) return; if(dr.dirty&&!confirm('Discard unsaved changes?')) return; dr.idx=i; Object.assign(dr,draftOf(list[i])); dr.dirty=false; renderDrawer(); setPane(dr.pane); };
  scrollRow($('enqBar')); $('enqBar').querySelector('.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
  renderDetails();
  $('drMsg').textContent=e.derived?'Read from the chat — save to keep it in the CRM':'';
  $('btnDrSave').disabled=!canWrite();
}
function renderDetails(){
  const l=findLead(dr.leadId), e=dr.draft, ro=canWrite()?'':'disabled';
  const lostReasons=(cfg().lost&&cfg().lost.length?cfg().lost:DEFAULT_LOST);
  const ci=ST[e.status].i;
  $('pane-details').innerHTML=`
    <div class="card" style="padding:14px">
      <div class="card-h" style="margin-bottom:10px"><h3>Lead status</h3>${statusTag(e.status)}</div>
      <div class="stepper">${STATUSES.map(s=>`<button class="step ${s.key===e.status?'cur '+(s.won?'won':s.lost?'lost':''):(!ST[e.status].lost&&s.i<ci&&!s.lost?'done':'')}" data-st="${s.key}" ${ro}><span class="i">${s.icon}</span>${esc(s.label)}</button>`).join('')}</div>
      <div class="grid2" style="margin-top:12px">
        <div class="field"><label>Status</label><select id="dStatus" ${ro}>${STATUSES.map(s=>`<option value="${s.key}" ${s.key===e.status?'selected':''}>${s.icon} ${esc(s.label)}</option>`).join('')}</select></div>
        <div class="field"><label>Assigned staff</label><select id="dOwner" ${ro} ${seesAll()||!dr.owner||dr.owner===myEmail?'':'disabled'}>${team().map(m=>`<option value="${esc(m.email)}" ${dr.owner===m.email?'selected':''}>${esc(m.name)}</option>`).join('')}<option value="" ${!dr.owner?'selected':''}>Unassigned</option></select></div>
      </div>
      <div class="muted small" id="stBy" style="margin-top:6px">${statusByText(e)}</div>
      <div class="grid3" style="margin-top:12px" id="fuBox">
        <div class="field"><label>Next follow-up</label><input type="date" id="dFu" value="${esc(e.followUp||'')}" ${ro}></div>
        <div class="field"><label>Time</label><input type="time" id="dFuTime" value="${esc(e.followTime||cfg().fuTime||'10:00')}" ${ro}></div>
        <div class="field"><label>Quick pick</label><div style="display:flex;gap:4px"><button class="btn sm" data-fu="1" ${ro}>Tomorrow</button><button class="btn sm" data-fu="3" ${ro}>+3d</button><button class="btn sm" data-fu="7" ${ro}>+1w</button></div></div>
      </div>
      <div class="field" style="margin-top:12px"><label>Follow-up note / next action</label><input id="dFuNote" value="${esc(e.followNote||'')}" placeholder="e.g. Customer will confirm after talking to family" ${ro}></div>
      <div class="grid2 ${e.status==='lost'?'':'hidden'}" id="lostBox" style="margin-top:12px"><div class="field"><label>Lost reason (required)</label><select id="dLost" ${ro}><option value="">Choose a reason…</option>${lostReasons.map(r=>`<option ${e.lostReason===r?'selected':''}>${esc(r)}</option>`).join('')}${e.lostReason&&!lostReasons.includes(e.lostReason)?`<option selected>${esc(e.lostReason)}</option>`:''}</select></div></div>
      <div class="grid2 ${e.status==='booked'?'':'hidden'}" id="bookBox" style="margin-top:12px"><div class="field"><label>PNR / booking reference</label><input id="dPnr" value="${esc(e.bookingRef||'')}" ${ro}></div></div>
    </div>
    <div class="card" style="padding:14px">
      <div class="card-h" style="margin-bottom:10px"><h3>✈️ Travel details</h3><span class="sub">Enquiry date: ${esc(fmtDT(e.createdAt)||'—')}</span></div>
      <div class="grid2" style="margin-bottom:12px"><div class="field"><label>Customer name</label><input id="dName" value="${esc(dr.name)}" ${ro}></div>
        <div class="field"><label>Category ${autoMark(e,'category')}</label><select id="dCat" ${ro}><option value="">Not set</option>${CATEGORIES.map(([c,i])=>`<option value="${esc(c)}" ${e.category===c?'selected':''}>${i} ${esc(c)}</option>`).join('')}${e.category&&!CAT_ICON[e.category]?`<option selected>${esc(e.category)}</option>`:''}</select></div></div>
      <div class="field" style="margin-bottom:12px"><label>Sector category</label><div class="sector-pick" id="dSector">${SECTORS.map(s=>`<button class="${e.sector===s.key?'active':''}" data-sec="${s.key}" ${ro}>${s.flag} ${esc(s.label)}</button>`).join('')}</div></div>
      <div class="grid2">
        <div class="field"><label>Travel From ${autoMark(e,'from')}</label><input id="dFrom" list="airports" value="${esc(e.from||'')}" placeholder="Kozhikode (CCJ)" ${ro}></div>
        <div class="field"><label>Travel To ${autoMark(e,'to')}</label><input id="dTo" list="airports" value="${esc(e.to||'')}" placeholder="Jeddah (JED)" ${ro}></div>
        <div class="field"><label>Travel date ${autoMark(e,'depart')}</label><input type="date" id="dDepart" value="${esc(e.depart||'')}" ${ro}></div>
        <div class="field"><label>Return date <span class="muted">(blank = one way)</span></label><input type="date" id="dRet" value="${esc(e.ret||'')}" ${ro}></div>
      </div>
      <div class="grid3" style="margin-top:12px">
        <div class="field"><label>Adults</label><input type="number" min="0" id="dAd" value="${esc(e.adults||'')}" ${ro}></div>
        <div class="field"><label>Children</label><input type="number" min="0" id="dCh" value="${esc(e.children||'')}" ${ro}></div>
        <div class="field"><label>Infants</label><input type="number" min="0" id="dIn" value="${esc(e.infants||'')}" ${ro}></div>
      </div>
      <div class="grid2" style="margin-top:12px">
        <div class="field"><label>Quoted amount (${esc(currency())}) ${autoMark(e,'fare')}</label><input type="number" min="0" step="1" id="dFare" value="${esc(e.fare||'')}" placeholder="18500" ${ro}></div>
        <div class="field"><label>WhatsApp source</label><input readonly value="${esc(numberInfo(l.InboxId)?`${numberInfo(l.InboxId).label} ${numberInfo(l.InboxId).phone}`:'—')}"></div>
      </div>
      <div class="field" style="margin-top:12px"><label>Customer requirement</label><textarea id="dReq" placeholder="Airline preference, baggage, timing, budget…" ${ro}>${esc(e.requirement||'')}</textarea></div>
    </div>`;
  const P=$('pane-details');
  scrollRow(P.querySelector('.stepper'));
  if($('stAuto')) $('stAuto').onclick=async()=>{ const id=dr.draft.id; try{ await persist(l,{enqId:id,draft:{...dr.base,_autoStatus:true},base:dr.base}); toast('The status follows the chat again','ok'); if(dr&&Number(dr.leadId)===Number(l.Id)){ dr.dirty=false; openLead(l.Id,id); } render(); }catch(err){ toast(err.message,'err'); } };
  P.oninput=ev=>{ readForm(ev.target,false); markDirty(); };
  P.onchange=ev=>{ readForm(ev.target,true); markDirty(); };
  P.querySelectorAll('[data-st]').forEach(b=>b.onclick=()=>{ $('dStatus').value=b.dataset.st; readForm($('dStatus'),true); markDirty(); });
  P.querySelectorAll('[data-sec]').forEach(b=>b.onclick=()=>{ dr.draft.sector=b.dataset.sec; P.querySelectorAll('[data-sec]').forEach(x=>x.classList.toggle('active',x===b)); markDirty(); });
  P.querySelectorAll('[data-fu]').forEach(b=>b.onclick=()=>{ $('dFu').value=addDays(todayStr(),Number(b.dataset.fu)); readForm($('dFu'),true); markDirty(); });
}
// "auto" beside a field the chat filled; gone as soon as someone types their own value.
function autoMark(e,k){ return e[k]&&e.auto&&String(e.auto[k]??'')===String(e[k])?`<span class="auto" title="${k==='fare'?'Lowest fare sent to the customer':'Read from the chat'} — type to change it">✨ auto</span>`:''; }
function statusByText(e){
  if(isClosed(e.status)) return '';
  const man=e.status===dr.base.status?(e.statusBy==='auto'?null:manualStatus(e)):{by:myEmail};
  if(man) return `✋ Set by ${esc(staffName(man.by))} — it stays until changed.${canWrite()?' <button type="button" class="lnk" id="stAuto">Set automatically</button>':''}`;
  return '✨ Set automatically from the chat — choose another status to change it.';
}
// Re-render after a status click without losing typed values.
function renderDetailsKeep(){ const y=$('pane-details').parentElement.scrollTop; renderDetails(); $('pane-details').parentElement.scrollTop=y; }
function readForm(t,committed){
  const e=dr.draft, v=id=>$(id)?.value;
  e.status=v('dStatus'); dr.owner=v('dOwner')??dr.owner; dr.name=v('dName')??dr.name;
  e.followUp=v('dFu')||''; e.followTime=v('dFuTime')||''; e.followNote=v('dFuNote')||'';
  e.lostReason=v('dLost')||''; e.bookingRef=v('dPnr')||'';
  e.category=v('dCat')||'';
  e.from=v('dFrom')||''; e.to=v('dTo')||''; e.depart=v('dDepart')||''; e.ret=v('dRet')||'';
  e.adults=Number(v('dAd'))||0; e.children=Number(v('dCh'))||0; e.infants=Number(v('dIn'))||0;
  e.fare=Number(v('dFare'))||0; e.requirement=v('dReq')||'';
  if(t?.id==='dTo'||t?.id==='dFrom'){ const s=detectSector(e.to); if(s&&!e.sector){ e.sector=s; document.querySelectorAll('#dSector [data-sec]').forEach(x=>x.classList.toggle('active',x.dataset.sec===s)); } }
  if(t?.id==='dStatus'&&committed){
    $('lostBox').classList.toggle('hidden',e.status!=='lost'); $('bookBox').classList.toggle('hidden',e.status!=='booked');
    if(e.status==='followup'&&!e.followUp){ e.followUp=addDays(todayStr(),Number(cfg().fuDays)||1); $('dFu').value=e.followUp; }
    if(e.status==='quoted'&&!e.followUp){ e.followUp=addDays(todayStr(),Number(cfg().fuDays)||1); $('dFu').value=e.followUp; }
    renderDetailsKeep();
  }
  if(t?.id==='dFare'&&committed&&e.fare&&ST[e.status].i<QUOTED_I){ e.status='quoted'; if(!e.followUp) e.followUp=addDays(todayStr(),Number(cfg().fuDays)||1); renderDetailsKeep(); }
}

async function saveDrawer(){
  if(!dr||!canWrite()) return;
  readForm();
  const e=dr.draft;
  if(e.status==='lost'&&!e.lostReason){ toast('Choose why this customer was lost','err'); $('dLost')?.focus(); return; }
  if(e.status==='followup'&&!e.followUp){ toast('Set the next follow-up date','err'); $('dFu')?.focus(); return; }
  const btn=$('btnDrSave'); btn.disabled=true; $('drMsg').textContent='Saving…';
  try{
    const l=findLead(dr.leadId);
    await persist(l,{enqId:e.id, draft:e, base:dr.base, owner:dr.owner, name:dr.name});
    dr.dirty=false;
    if(!visible(l)){ toast(`Handed over to ${staffName(owner(l))}`,'ok'); closeDrawer(); render(); return; }
    const list=enqsOf(l); dr.idx=Math.max(0,list.findIndex(x=>x.id===e.id)); if(dr.idx<0) dr.idx=list.length-1;
    Object.assign(dr,draftOf(list[dr.idx])); dr.owner=owner(l); dr.name=l.Name||'';
    renderDrawer(); setPane(dr.pane);
    toast('Saved','ok'); render();
  }catch(err){ $('drMsg').textContent=''; toast('Could not save: '+err.message,'err'); }
  finally{ btn.disabled=!canWrite(); }
}

/* ═════════ Save: enquiries + audit + mirrors ═════════ */
const AUDIT_MAX=300, LOG_MAX=200;
const FIELD_LABELS={category:'Category',sector:'Sector',from:'Travel From',to:'Travel To',depart:'Travel date',ret:'Return date',adults:'Adults',children:'Children',infants:'Infants',fare:'Quoted amount',requirement:'Requirement',followUp:'Next follow-up',followNote:'Follow-up note',lostReason:'Lost reason',bookingRef:'PNR'};
function showVal(k,v){ if(k==='fare') return money(v)||'—'; if(k==='sector') return SECTOR_BY_KEY[v]?.label||'—'; if(['depart','ret','followUp'].includes(k)) return v?fmtDate(v,{year:true}):'—'; return v===''||v==null||v===0?'—':String(v).slice(0,60); }
/* persist(lead, change) — re-reads the lead, applies the change to the enquiry it names (or adds a
   new one), writes FcEnquiries + FcAudit + the dashboard's mirror columns in one PATCH.
   change: {enqId, draft} | {newEnquiry:{…}} plus optional owner, name, by, auditNote. */
async function persist(l,ch){
  await ensureCrmCols();
  const by=ch.by||myEmail||'staff', at=new Date().toISOString();
  let fresh={}; try{ fresh=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${l.Id}`); }catch(e){ fresh=l; }
  const tmp={...l,...fresh}; delete tmp._enqs; delete tmp._audit;
  const list=enqsOf(tmp).map(x=>{ const c={...x}; delete c.derived; delete c.quotedAt; delete c.bookedAt; delete c.lostAt; delete c.lastAt; return c; });
  if(list.length===1&&String(list[0].id).startsWith('d')) list[0].id=uid();
  const audit=auditOf(tmp).slice();
  const add=(act,detail,enq)=>audit.unshift({at,by,act,detail,enq:enq||''});
  let idx;
  if(ch.newEnquiry){
    const seq=Math.max(0,...list.map(x=>x.seq||0))+1;
    const n={id:uid(),seq,createdAt:at,createdBy:by,category:'',sector:'',from:'',to:'',depart:'',ret:'',adults:0,children:0,infants:0,fare:0,requirement:'',status:'new',followUp:'',followTime:'',followNote:'',lostReason:'',bookingRef:'',statusLog:[{at,by,from:'',to:'new',note:ch.auditNote||'New enquiry'}],fares:[],sent:[],...ch.newEnquiry};
    list.push(n); idx=list.length-1;
    add('enquiry',`New enquiry #${seq}${ch.auditNote?' — '+ch.auditNote:''}`,n.id);
  }else{
    idx=list.findIndex(x=>x.id===ch.enqId||(String(ch.enqId).startsWith('d')&&list.length===1));
    if(idx<0) throw new Error('This enquiry was changed by someone else — reopen the lead');
    const cur=list[idx], d=ch.draft, code=leadCode(l,cur), det=idx===list.length-1?detectedOf(tmp,list):{};
    for(const k of Object.keys(FIELD_LABELS)){
      const a=cur[k]??'', b=d[k]??'';
      // Not touched in the form: whatever the lead holds now stays.
      if(ch.base&&String(ch.base[k]??'')===String(b)) continue;
      if(String(a)!==String(b)){
        if(!b&&det[k]) cur.auto={...cur.auto,[k]:det[k]};      // cleared by hand: not filled again with the same
        if(k==='fare'&&Number(b)>0){ cur.fares=[...(cur.fares||[]),{at,by,amount:Number(b),note:d._fareNote||''}]; add('fare',`${code}: Quoted amount ${showVal(k,a)} → ${showVal(k,b)}`,cur.id); }
        else if(!['followTime'].includes(k)) add('edit',`${code}: ${FIELD_LABELS[k]} ${showVal(k,a)} → ${showVal(k,b)}`,cur.id);
        cur[k]=b;
      }
    }
    if(!ch.base||String(ch.base.followTime||'')!==String(d.followTime||'')) cur.followTime=d.followTime||'';
    if(d.sent&&d.sent.length>(cur.sent||[]).length) cur.sent=d.sent;
    if(d.remindedOn) cur.remindedOn=d.remindedOn;
    if(d._autoStatus){ // back to automatic: worked out again from what the chat holds
      const was=cur.status, log=cur.statusLog||[]; cur.status='new'; cur.statusBy='auto'; if(det.fares) autoStatus(tmp,cur,det);
      cur.statusLog=was===cur.status?log:[...log,{at,by:'auto',from:was,to:cur.status,note:'Set automatically'}];
    }
    if(d.status!==cur.status&&!(ch.base&&ch.base.status===d.status)){
      cur.statusBy=by==='auto'?'auto':'';
      cur.statusLog=[...(cur.statusLog||[]),{at,by,from:cur.status,to:d.status,note:d.status==='lost'?d.lostReason:d.status==='followup'?d.followNote:''}].slice(-LOG_MAX);
      add('status',`${code}: ${ST[cur.status].label} → ${ST[d.status].label}${d.status==='lost'&&d.lostReason?' ('+d.lostReason+')':''}`,cur.id);
      cur.status=d.status;
      cur.closedAt=isClosed(d.status)?at:'';
    }
  }
  const e=list[idx];
  // Server reminder (push + email): kept in step with the follow-up date; cancelled once closed.
  await syncServerFollowup(l, e, ch.owner!==undefined?ch.owner:owner(tmp), nameOf(tmp)).catch(()=>{});
  const patch={Id:Number(l.Id)};
  if(ch.owner!==undefined&&String(ch.owner||'')!==owner(tmp)){
    add('assign',`Assigned staff ${staffName(owner(tmp))} → ${staffName(ch.owner)}`);
    patch.Owner=ch.owner||'';
  }
  if(ch.name!==undefined&&ch.name.trim()!==String(tmp.Name||'').trim()){ add('edit',`Customer name ${tmp.Name||'—'} → ${ch.name.trim()}`); patch.Name=ch.name.trim(); }
  patch.FcEnquiries=JSON.stringify(list);
  patch.FcAudit=JSON.stringify(audit.slice(0,AUDIT_MAX));
  Object.assign(patch,mirrorPatch(tmp,list,at,by));
  for(const k of Object.keys(patch)) if(k!=='Id'&&leadCols.size&&!leadCols.has(k)) delete patch[k];
  await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,patch);
  Object.assign(l,fresh,patch); delete l._enqs; delete l._audit; l._full=true;
  _lastSig=sigOf(leads); saveSnapSoon();
  return list[idx];
}
// The active (last) enquiry → the dashboard's travel columns, so the full dashboard, its reports and
// the Worker's automatic follow-ups see the same status.
function mirrorPatch(l,list,at,by){
  const e=list[list.length-1], s=ST[e.status], out={};
  const oldTs=String(l.TravelStatus||'');
  if(oldTs!==s.ts){
    out.TravelStatus=s.ts; out.TravelStatusAt=at; out.TravelStatusBy=by;
    const log=parseJSON(l.TravelStatusLog,[])||[];
    out.TravelStatusLog=JSON.stringify([{at,by,from:oldTs,to:s.ts,...(e.followUp?{fu:e.followUp}:{}),...(e.status==='lost'&&e.lostReason?{note:e.lostReason}:{})},...log].slice(0,LOG_MAX));
  }
  out.TravelFollowUpAt=!isClosed(e.status)&&e.followUp?e.followUp:'';
  if(e.status==='lost') out.TravelLostReason=e.lostReason||'';
  // Route: written once both ends are known. 'auto' lets the next message update it; a route typed by
  // staff is theirs. A new enquiry with no route yet hands the field back to the chat.
  const rt=e.from&&e.to?routeText(e):'';
  if(rt&&rt!==String(l.TravelRoute||'')) out.TravelRoute=rt;
  if(rt||list.length>1){ const auto=!rt||(e.auto&&e.auto.from===e.from&&e.auto.to===e.to); if(auto!==(String(l.TravelRouteBy||'')==='auto')) out.TravelRouteBy=auto?'auto':'staff'; }
  if(e.category!==undefined&&String(e.category||'')!==String(l.EnquiryType||'')) out.EnquiryType=e.category||'';
  if(e.depart) out.NextTravelDate=e.depart;
  if(e.fare) out.DealValue=Number(e.fare);
  const pax=paxNum(e); if(pax) out.PaxCount=`${pax} (${e.adults||0}A${e.children?' '+e.children+'C':''}${e.infants?' '+e.infants+'I':''})`;
  if(!String(l.Destination||'').trim()&&e.to) out.Destination=cityOf(e.to);
  const won=l.Stage==='won'||l.Stage==='converted', lost=l.Stage==='lost';
  if(s.won&&!won) out.Stage='won'; else if(s.lost&&!lost) out.Stage='lost'; else if(!s.won&&!s.lost&&(won||lost)) out.Stage='new';
  return out;
}
async function syncServerFollowup(l,e,assignee,who){
  const want=!isClosed(e.status)&&e.followUp;
  const dueAt=want?new Date(`${e.followUp}T${e.followTime||cfg().fuTime||'10:00'}:00`).toISOString():'';
  if(e.fuId&&!want){ await api(`${WORKER}/travel-insights/followups/${e.fuId}`,{method:'PATCH',body:JSON.stringify({status:'cancelled'})}).catch(()=>{}); e.fuId=''; e.fuDue=''; return; }
  if(!want) return;
  if(e.fuDue===dueAt&&e.fuId) return;
  const note=`${cityOf(e.from)||''}${e.to?' → '+cityOf(e.to):''}${e.fare?' · '+money(e.fare):''}${e.followNote?' · '+e.followNote:''}`.trim()||'Follow up with customer';
  if(e.fuId){ try{ await api(`${WORKER}/travel-insights/followups/${e.fuId}`,{method:'PATCH',body:JSON.stringify({due_at:dueAt,note,assignee:assignee||''})}); e.fuDue=dueAt; return; }catch(err){ e.fuId=''; } }
  const d=await api(`${WORKER}/travel-insights/followups`,{method:'POST',body:JSON.stringify({lead_id:Number(l.Id),due_at:dueAt,note,assignee:assignee||''})});
  if(d?.followup?.id){ e.fuId=d.followup.id; e.fuDue=dueAt; }
}

async function quickStatus(leadId,enqId,status){
  const l=findLead(leadId); if(!l||!canWrite()) return;
  const e=enqsOf(l).find(x=>x.id===enqId); if(!e||e.status===status) return;
  const d=JSON.parse(JSON.stringify(e)); d.status=status;
  if(status==='lost'||(status==='followup'&&!d.followUp)){ openLead(leadId,enqId); dr.draft.status=status; if(status==='followup') dr.draft.followUp=addDays(todayStr(),Number(cfg().fuDays)||1); dr.dirty=true; renderDetails(); toast(status==='lost'?'Choose the lost reason, then Save':'Check the follow-up date, then Save'); return; }
  if(status==='quoted'&&!d.followUp) d.followUp=addDays(todayStr(),Number(cfg().fuDays)||1);
  try{ await persist(l,{enqId,draft:d,base:e}); toast(`${nameOf(l)} → ${ST[status].label}`,'ok'); }catch(err){ toast('Could not move: '+err.message,'err'); }
  render();
}
async function snooze(leadId,enqId,days){
  const l=findLead(leadId); const e=l&&enqsOf(l).find(x=>x.id===enqId); if(!e) return;
  const d=JSON.parse(JSON.stringify(e)); d.followUp=addDays(todayStr(),days); if(d.status!=='followup'&&ST[d.status].i<=ST.followup.i) d.status='followup';
  try{ await persist(l,{enqId,draft:d,base:e}); toast(`Follow-up moved to ${fmtDate(d.followUp)}`,'ok'); }catch(err){ toast(err.message,'err'); }
  render();
}
async function newEnquiryFor(l,extra={},note){
  if(dr?.dirty&&!confirm('Discard unsaved changes?')) return;
  try{
    const n=await persist(l,{newEnquiry:extra,auditNote:note||''});
    toast('New enquiry started — older enquiries are kept','ok');
    openLead(l.Id,n.id); render();
  }catch(err){ toast('Could not add enquiry: '+err.message,'err'); }
}

/* ═════════ Chat ═════════ */
const isOut=m=>['assistant','bot','agent'].includes(m?.role);
async function renderChat(){
  const l=findLead(dr.leadId), e=dr.draft, P=$('pane-chat');
  P.innerHTML=`<div class="summary" id="chatSum"></div>
    <div class="thread" id="thread"><div class="muted" style="margin:auto">Loading chat…</div></div>
    ${canWrite()?`<div class="quick"><button class="btn sm" id="qFare">💰 Send fare details</button><button class="btn sm" id="qOpts">🎫 Send ticket options</button><button class="btn sm" id="qFu">🙏 Follow-up message</button><a class="btn sm" href="chats.html" target="_blank" rel="noopener">Open full inbox ↗</a></div>
    <div class="compose"><textarea id="msgBox" placeholder="Type a WhatsApp reply…" rows="1"></textarea><button class="btn primary" id="btnSend">Send</button></div>`:''}`;
  if(canWrite()){
    const box=$('msgBox'); box.oninput=()=>{ box.style.height='auto'; box.style.height=Math.min(160,box.scrollHeight)+'px'; };
    $('qFare').onclick=()=>{ readForm(); box.value=fareText(dr.draft); box.dataset.kind='fare'; box.oninput(); box.focus(); };
    $('qOpts').onclick=()=>{ readForm(); openOptionsModal(dr.draft); };
    $('qFu').onclick=()=>{ box.value=`Hi ${nameOf(l).split(' ')[0]}, just following up on your ${routeText(e)||'ticket'} enquiry${e.fare?' (fare '+money(e.fare)+')':''}. Fares can change quickly — shall we go ahead and book? 🙏`; box.dataset.kind='followup'; box.oninput(); box.focus(); };
    $('btnSend').onclick=()=>sendMsg();
    box.onkeydown=ev=>{ if(ev.key==='Enter'&&(ev.ctrlKey||ev.metaKey)){ ev.preventDefault(); sendMsg(); } };
  }
  // The copy kept on this device first, then the server's.
  const kept=await idbGet(chatKey(l.Id));
  if(kept&&dr&&dr.leadId===l.Id&&!dr.thread){ dr.thread={messages:kept.messages||[],before:kept.before,has_more:kept.has_more,kept:true}; drawThread(); }
  try{
    const d=await api(`${WORKER}/chats/v2/thread?${new URLSearchParams({lead_id:l.Id,limit:'80'})}`);
    if(!dr||dr.leadId!==l.Id) return;
    dr.thread={messages:d.messages||[],before:d.before,has_more:d.has_more};
    keepChat(l.Id,dr.thread);
  }catch(err){ if(!dr||dr.leadId!==l.Id) return; if(dr.thread?.kept){ toast('Offline — showing the chat saved on this device'); return; } dr.thread={messages:[],error:err.message}; }
  drawThread();
}
function drawThread(){
  const t=dr?.thread; if(!t) return; const l=findLead(dr.leadId), e=dr.draft;
  const msgs=t.messages.slice().sort((a,b)=>String(a.ts).localeCompare(String(b.ts)));
  const firstIn=msgs.find(m=>!isOut(m)), lastIn=[...msgs].reverse().find(m=>!isOut(m)), lastOut=[...msgs].reverse().find(m=>isOut(m));
  const fares=msgs.filter(m=>isOut(m)&&/(₹|rs\.?\s?\d|inr|aed|sar|fare|price)/i.test(String(m.content||''))).length+(e.sent||[]).filter(s=>s.kind==='fare').length;
  const opts=(e.sent||[]).filter(s=>s.kind==='options').length;
  const next=isClosed(e.status)?ST[e.status].label:e.followUp?`${fmtDate(e.followUp)}${e.followNote?' — '+e.followNote:''}`:'Set a follow-up date';
  $('chatSum').innerHTML=`<div><span>First message</span>${esc(firstIn?String(firstIn.content||'(media)').slice(0,90):'—')}<div class="muted small">${esc(firstIn?fmtDT(firstIn.ts):'')}</div></div>
    <div><span>Last spoken</span>Customer: ${esc(lastIn?ago(lastIn.ts):'—')}<br>Team: ${esc(lastOut?ago(lastOut.ts):'—')}</div>
    <div><span>Sent</span>💰 Fare details: ${fares}<br>🎫 Ticket options: ${opts}</div>
    <div><span>Next action</span>${esc(next)}</div>`;
  const th=$('thread'); if(!th) return;
  if(t.error&&!msgs.length){ th.innerHTML=`<div class="muted" style="margin:auto;text-align:center">Chat could not be loaded (${esc(t.error)}).<br><a href="chats.html" target="_blank">Open the WhatsApp inbox</a></div>`; return; }
  if(!msgs.length){ th.innerHTML='<div class="muted" style="margin:auto">No messages yet</div>'; return; }
  let day='', html=t.has_more?'<button class="btn sm" id="btnOlder" style="align-self:center">Load older messages</button>':'';
  for(const m of msgs){
    const dd=localDay(parseDate(m.ts)||new Date()); if(dd!==day){ day=dd; html+=`<div class="day">${esc(fmtDate(dd,{year:true}))}</div>`; }
    const out=isOut(m), txt=String(m.content||'').trim()||(m.media_url||m.attachment?'📎 Attachment':'');
    const who=out?(m.role==='agent'?(m.sender_name||m.agent_name||'Staff'):'Auto-reply'):'';
    const isFare=out&&/(₹|fare|price)/i.test(txt);
    html+=`<div class="bub ${out?'out':'in'} ${isFare?'fare':''}">${who?`<span class="who">${esc(who)}</span>`:''}${esc(txt.slice(0,2000))}<span class="t">${esc(parseDate(m.ts)?parseDate(m.ts).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):'')}${m._pending?' ⏳':''}</span></div>`;
  }
  th.innerHTML=html; th.scrollTop=th.scrollHeight;
  $('btnOlder')?.addEventListener('click',async()=>{ try{ const d=await api(`${WORKER}/chats/v2/thread?${new URLSearchParams({lead_id:l.Id,limit:'80',before:t.before})}`); const ids=new Set(t.messages.map(m=>m.id)); t.messages=[...(d.messages||[]).filter(m=>!ids.has(m.id)),...t.messages]; t.before=d.before; t.has_more=d.has_more; drawThread(); $('thread').scrollTop=0; }catch(err){ toast(err.message,'err'); } });
}
const iata=v=>{ const s=String(v||'').trim(); return /\(([A-Z]{3})\)$/.exec(s)?.[1]||(/^[A-Z]{3}$/.test(s)?s:''); };
const place=v=>{ const c=cityOf(v), i=iata(v); return c?(i&&c!==i?`${c} (${i})`:c):''; };
function fareText(e){
  const lines=[`✈️ *${place(e.from)||'From'} → ${place(e.to)||'To'}*`];
  if(e.depart) lines.push(`📅 Travel: ${fmtDate(e.depart,{year:true})}${e.ret?`  |  Return: ${fmtDate(e.ret,{year:true})}`:' (one way)'}`);
  if(paxText(e)) lines.push(`👥 ${paxText(e)}`);
  lines.push(`💰 Fare: *${money(e.fare)||'—'}*${paxNum(e)>1?' (total)':''}`);
  lines.push('','Fares are subject to availability at the time of booking. Shall I block the seats for you?');
  return lines.join('\n');
}
function openOptionsModal(e){
  modal(`<div class="modal-h"><h3>🎫 Ticket options</h3><button class="dr-close" data-close>✕</button></div><div class="modal-b">
    ${[1,2,3].map(i=>`<div class="grid3"><div class="field"><label>Option ${i} airline</label><input id="oA${i}" placeholder="${['Air India Express','IndiGo','Saudia'][i-1]}"></div><div class="field"><label>Timing / via</label><input id="oT${i}" placeholder="Direct · 08:40"></div><div class="field"><label>Fare</label><input id="oF${i}" type="number" placeholder="18500"></div></div>`).join('')}
    </div><div class="modal-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="oGo">Put in reply box</button></div>`);
  $('oGo').onclick=()=>{
    const opts=[1,2,3].map(i=>({a:$('oA'+i).value.trim(),t:$('oT'+i).value.trim(),f:Number($('oF'+i).value)||0})).filter(o=>o.a||o.f);
    if(!opts.length){ toast('Add at least one option','err'); return; }
    const head=`✈️ *${routeText(e)||'Ticket options'}*${e.depart?' · '+fmtDate(e.depart,{year:true}):''}${paxText(e)?' · '+paxText(e):''}`;
    const body=opts.map((o,i)=>`${i+1}️⃣ ${o.a||'Option '+(i+1)}${o.t?' — '+o.t:''}${o.f?' — *'+money(o.f)+'*':''}`).join('\n');
    const box=$('msgBox'); box.value=`${head}\n\n${body}\n\nReply with the option number to book.`; box.dataset.kind='options'; box.dataset.minFare=String(Math.min(...opts.map(o=>o.f).filter(Boolean))||''); box.oninput(); closeModal(); box.focus();
  };
}
async function sendMsg(){
  const box=$('msgBox'), text=box.value.trim(); if(!text) return;
  const l=findLead(dr.leadId), kind=box.dataset.kind||'', btn=$('btnSend');
  btn.disabled=true;
  if(!dr.thread) dr.thread={messages:[]};
  const pending={id:'p'+Date.now(),role:'agent',content:text,ts:new Date().toISOString(),_pending:true,sender_name:'You'};
  dr.thread.messages.push(pending); drawThread();
  try{
    let conv=l.ConversationID||l.ConversationId||'';
    if(!conv){ const r=await api(WORKER+'/chat/resolve-conv',{method:'POST',body:JSON.stringify({lead_id:Number(l.Id)})}).catch(()=>null); conv=r?.conv_id||''; }
    await api(WORKER+'/chat/send',{method:'POST',body:JSON.stringify({conv_id:conv,lead_id:Number(l.Id),text,...(l.InboxId?{inbox_id:l.InboxId}:{})})});
    const minFare=Number(box.dataset.minFare)||0;
    pending._pending=false; box.value=''; box.dataset.kind=''; box.dataset.minFare=''; box.oninput();
    // A fare / options message is part of the lead record: logged, and the enquiry moves to Fare Quoted.
    if(kind==='fare'||kind==='options'){
      const e=enqsOf(l)[dr.idx]; const d=JSON.parse(JSON.stringify(dr.dirty?dr.draft:e));
      d.sent=[...(e.sent||[]),{at:new Date().toISOString(),by:myEmail,kind,text:text.slice(0,600)}];
      const min=minFare; if(kind==='options'&&min&&!d.fare) d.fare=min;
      const base=dr.dirty?dr.base:e;
      if(ST[d.status].i<QUOTED_I) d.status='quoted';
      if(!d.followUp) d.followUp=addDays(todayStr(),Number(cfg().fuDays)||1);
      await persist(l,{enqId:e.id,draft:d,base}).catch(()=>{});
      if(!dr.dirty){ Object.assign(dr,draftOf(enqsOf(l).find(x=>x.id===e.id)||d)); renderDrawer(); }
      render();
    }
    toast('Sent on WhatsApp','ok'); drawThread();
  }catch(err){
    dr.thread.messages=dr.thread.messages.filter(m=>m!==pending); drawThread();
    toast(/24|window|template/i.test(err.message)?'The 24-hour WhatsApp window is closed — send a template from the inbox.':'Not sent: '+err.message,'err');
  }finally{ btn.disabled=false; }
}

/* ═════════ History & customer profile ═════════ */
function renderHistory(){
  const l=findLead(dr.leadId), list=enqsOf(l), audit=auditOf(l), e=list[dr.idx]||list[list.length-1];
  const first=list.map(x=>x.createdAt).filter(Boolean).sort()[0]||l.Date;
  const booked=list.filter(x=>x.status==='booked');
  const staffSet=[...new Set([owner(l),...audit.filter(a=>a.act==='assign').map(a=>a.by)].filter(Boolean))];
  const assigns=audit.filter(a=>a.act==='assign');
  $('pane-history').innerHTML=`
    <div class="profile">
      <div><span>First message</span><b>${esc(fmtDate(first,{year:true})||'—')}</b></div>
      <div><span>Enquiries</span><b>${list.length}</b></div>
      <div><span>Booked before</span><b>${booked.length?'Yes · '+booked.length+'×':'No'}</b></div>
      <div><span>Sectors asked</span><b>${[...new Set(list.map(x=>SECTOR_BY_KEY[x.sector]?.flag).filter(Boolean))].join(' ')||'—'}</b></div>
      <div><span>Last fare</span><b>${money([...list].reverse().find(x=>x.fare)?.fare)||'—'}</b></div>
      <div><span>Handled by</span><b style="font-size:13px">${esc(staffName(owner(l)))}</b></div>
    </div>
    <div class="card" style="padding:14px"><div class="card-h"><h3>🧳 All enquiries of this customer</h3></div>
      <div class="tbl-wrap"><table><thead><tr><th>Lead ID</th><th>Date</th><th>Sector / Route</th><th>Travel</th><th class="num">Fare</th><th>Status</th></tr></thead><tbody>${list.slice().reverse().map(x=>`<tr class="click" data-i="${list.indexOf(x)}"><td class="mono">${esc(leadCode(l,x))}</td><td class="small">${esc(fmtDate(x.createdAt,{year:true}))}</td><td>${SECTOR_BY_KEY[x.sector]?.flag||''} ${esc(routeText(x)||'—')}</td><td class="small">${esc(x.depart?fmtDate(x.depart,{year:true}):'—')}${x.ret?' – '+esc(fmtDate(x.ret,{year:true})):''}</td><td class="num">${money(x.fare)||'—'}</td><td>${statusTag(x.status)}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="row">
      <div class="card" style="padding:14px"><div class="card-h"><h3>📌 Status history — ${esc(leadCode(l,e))}</h3></div>
        ${e.statusLog.length?`<div class="tl">${e.statusLog.slice().reverse().map(x=>`<div class="tl-i"><div class="d">${x.from&&ST[x.from]?esc(ST[x.from].label)+' → ':''}<b>${esc(ST[x.to]?.label||x.to)}</b>${x.note?` <span class="muted">— ${esc(x.note)}</span>`:''}</div><div class="w">${esc(fmtDT(x.at))} · ${esc(x.by==='auto'?'Automatic':staffName(x.by))}</div></div>`).join('')}</div>`:'<div class="muted small">No status changes yet</div>'}
        ${(e.fares||[]).length?`<h4 style="margin:12px 0 8px;font-size:13px">💰 Fares quoted</h4><div class="tl">${e.fares.slice().reverse().map(f=>`<div class="tl-i fare"><div class="d"><b>${money(f.amount)}</b></div><div class="w">${esc(fmtDT(f.at))}${f.by?' · '+esc(f.by==='auto'?'Read from the chat':staffName(f.by)):''}</div></div>`).join('')}</div>`:''}
      </div>
      <div class="card" style="padding:14px"><div class="card-h"><h3>🔁 Assignment history</h3></div>
        ${assigns.length?`<div class="tl">${assigns.map(a=>`<div class="tl-i assign"><div class="d">${esc(a.detail.replace(/^Assigned staff /,''))}</div><div class="w">${esc(fmtDT(a.at))} · by ${esc(staffName(a.by))}</div></div>`).join('')}</div>`:`<div class="muted small">Handled by ${esc(staffName(owner(l)))} since the first message.</div>`}
      </div>
    </div>
    <div class="card" style="padding:14px"><div class="card-h"><h3>🧾 Audit log</h3><span class="sub">Who changed what</span></div>
      ${audit.length?`<div class="tl">${audit.slice(0,120).map(a=>`<div class="tl-i ${a.act==='assign'?'assign':a.act==='fare'?'fare':''}"><div class="d">${esc(a.detail)}</div><div class="w">${esc(fmtDT(a.at))} · ${esc(a.by==='auto'?'Automatic':staffName(a.by))}</div></div>`).join('')}</div>`:'<div class="muted small">No changes recorded yet</div>'}
    </div>`;
  $('pane-history').querySelectorAll('tr[data-i]').forEach(tr=>tr.onclick=()=>{ const i=Number(tr.dataset.i); if(dr.dirty&&!confirm('Discard unsaved changes?')) return; dr.idx=i; Object.assign(dr,draftOf(list[i])); dr.dirty=false; renderDrawer(); setPane('details'); });
}

/* ═════════ New lead ═════════ */
function modal(html){ $('modalRoot').innerHTML=`<div class="modal-bg"><div class="modal">${html}</div></div>`; $('modalRoot').querySelectorAll('[data-close]').forEach(b=>b.onclick=closeModal); $('modalRoot').firstChild.onclick=ev=>{ if(ev.target===ev.currentTarget) closeModal(); }; }
function closeModal(){ $('modalRoot').innerHTML=''; }
function openNewLead(){
  modal(`<div class="modal-h"><h3>＋ New lead</h3><button class="dr-close" data-close>✕</button></div><div class="modal-b">
    <div class="grid2"><div class="field"><label>Customer name</label><input id="nName" placeholder="Mohammed"></div><div class="field"><label>WhatsApp number (with country code)</label><input id="nPhone" inputmode="tel" placeholder="9198XXXXXXXX"></div></div>
    <div id="nDup"></div>
    <div class="grid2"><div class="field"><label>WhatsApp source</label><select id="nNum"><option value="">Walk-in / phone call</option>${numbers.map(n=>{ const i=numberInfo(n.inbox_id); return `<option value="${esc(i.id)}">📲 ${esc(i.label)} ${esc(i.phone)}</option>`; }).join('')}</select></div>
      <div class="field"><label>Assigned staff</label><select id="nOwner">${team().map(m=>`<option value="${esc(m.email)}" ${m.email===myEmail?'selected':''}>${esc(m.name)}</option>`).join('')}</select></div></div>
    <div class="field"><label>Category</label><select id="nCat">${CATEGORIES.map(([c,i])=>`<option value="${esc(c)}">${i} ${esc(c)}</option>`).join('')}</select></div>
    <div class="grid2"><div class="field"><label>Travel From</label><input id="nFrom" list="airports" placeholder="Kozhikode (CCJ)"></div><div class="field"><label>Travel To</label><input id="nTo" list="airports" placeholder="Jeddah (JED)"></div>
      <div class="field"><label>Travel date</label><input type="date" id="nDep"></div><div class="field"><label>Return date</label><input type="date" id="nRet"></div></div>
    <div class="grid2"><div class="field"><label>Adults</label><input type="number" min="0" id="nAd" value="1"></div><div class="field"><label>Quoted amount</label><input type="number" min="0" id="nFare"></div></div>
    <div class="field"><label>Requirement</label><textarea id="nReq"></textarea></div>
  </div><div class="modal-f"><button class="btn" data-close>Cancel</button><button class="btn primary" id="nGo">Create lead</button></div>`);
  $('nNum').onchange=()=>{ const s=assignments[$('nNum').value]; if(s) $('nOwner').value=s; };
  $('nPhone').oninput=()=>{
    const d=$('nPhone').value.replace(/\D/g,''); const ex=d.length>=8?leads.find(l=>String(l.Phone||'').replace(/\D/g,'').slice(-10)===d.slice(-10)):null;
    $('nDup').innerHTML=ex?`<div class="banner">🔁 <span><b>${esc(nameOf(ex))}</b> (${esc(leadCode(ex))}) already has this number — ${enqsOf(ex).length} enquir${enqsOf(ex).length>1?'ies':'y'}.</span><button class="btn sm" id="nUseEx">Add new enquiry to this customer</button></div>`:'';
    if(ex) $('nUseEx').onclick=()=>{ const extra=newLeadExtra(); closeModal(); newEnquiryFor(ex,extra,'Added by hand'); };
  };
  $('nGo').onclick=createLead;
}
function newLeadExtra(){
  const to=$('nTo').value.trim();
  const fare=Number($('nFare').value)||0;
  return {category:$('nCat').value,from:$('nFrom').value.trim(),to,depart:$('nDep').value,ret:$('nRet').value,adults:Number($('nAd').value)||0,fare,requirement:$('nReq').value.trim(),sector:detectSector(to),status:fare?'quoted':'new',...(fare?{fares:[{at:new Date().toISOString(),by:myEmail,amount:fare}],followUp:addDays(todayStr(),Number(cfg().fuDays)||1)}:{})};
}
async function createLead(){
  const phone=$('nPhone').value.replace(/[^0-9+]/g,''); const name=$('nName').value.trim();
  if(!phone){ toast('WhatsApp number is required','err'); return; }
  const btn=$('nGo'); btn.disabled=true;
  try{
    await ensureCrmCols(); await ensureLeadCol('CreatedVia');
    const at=new Date().toISOString(), ex=newLeadExtra();
    const enq={id:uid(),seq:1,createdAt:at,createdBy:myEmail,children:0,infants:0,followUp:'',followTime:'',followNote:'',lostReason:'',bookingRef:'',fares:[],sent:[],...ex,statusLog:[{at,by:myEmail,from:'',to:ex.status,note:'Created by hand'}]};
    const body={ClientId:String(clientId),Name:name,Phone:phone,Stage:'new',Owner:$('nOwner').value,Date:at,Language:clientRecord.language||'en',CreatedVia:'manual',
      FcEnquiries:JSON.stringify([enq]),FcAudit:JSON.stringify([{at,by:myEmail,act:'create',detail:'Lead created by hand'}])};
    if($('nNum').value) body.InboxId=$('nNum').value;
    Object.assign(body,mirrorPatch({},[enq],at,myEmail));
    for(const k of Object.keys(body)) if(leadCols.size&&!leadCols.has(k)&&!['ClientId','Name','Phone','Stage','Owner','Date'].includes(k)) delete body[k];
    const created=await ncPost(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,body);
    const row={...body,Id:created.Id};
    leads.unshift(row);
    if(enq.followUp) syncServerFollowup(row,enq,body.Owner,name).then(()=>{ if(enq.fuId) ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:row.Id,FcEnquiries:JSON.stringify([enq])}).then(()=>{ row.FcEnquiries=JSON.stringify([enq]); delete row._enqs; }).catch(()=>{}); }).catch(()=>{});
    closeModal(); toast('Lead created','ok'); render(); openLead(row.Id);
  }catch(err){ toast('Could not create the lead: '+err.message,'err'); btn.disabled=false; }
}

/* ═════════ Automations (run while someone has the CRM open) ═════════ */
// 1) A customer who writes again after their last enquiry was Booked / Lost gets a new enquiry, so
//    the new trip is tracked without touching the old one.
// 2) A follow-up that passed without any update is reminded again today (push + email), every day,
//    until the enquiry is Booked or Lost.
// Each lead is handled by its own staff member's browser (or an admin's, when unassigned), so two
// people with the CRM open never both act on it.
async function runAutomations(){
  if(!canWrite()) return;
  const t=todayStr(); let n=0;
  for(const l of leads){
    if(n>=15) break;
    const mine=owner(l)===myEmail||(!owner(l)&&seesAll());
    if(!mine||!visible(l)||excludedBy(l)) continue;
    const list=enqsOf(l), e=list[list.length-1];
    const closedAt=parseDate(e.closedAt||e.statusLog.filter(x=>isClosed(x.to)).map(x=>x.at).pop()||'');
    const lastIn=parseDate(l.LastCustomerMsgAt);
    if(isClosed(e.status)&&closedAt&&lastIn&&lastIn-closedAt>12*3600e3){
      n++;
      try{ await persist(l,{newEnquiry:{sector:'',createdBy:'auto'},by:'auto',auditNote:'Customer wrote again after the last enquiry was '+ST[e.status].label.toLowerCase()}); }catch(err){}
      continue;
    }
    if(!isClosed(e.status)&&e.followUp&&e.followUp<t&&e.remindedOn!==t&&!e.derived){
      n++;
      const d=JSON.parse(JSON.stringify(e)); d.remindedOn=t;
      try{
        const due=new Date(`${t}T${cfg().fuTime||'10:00'}:00`); const dueAt=(due<new Date()?new Date(Date.now()+60e3):due).toISOString();
        await api(`${WORKER}/travel-insights/followups`,{method:'POST',body:JSON.stringify({lead_id:Number(l.Id),due_at:dueAt,note:`Overdue since ${fmtDate(e.followUp)} — ${routeText(e)||'enquiry'}${e.fare?' · '+money(e.fare):''}`,assignee:owner(l)})}).catch(()=>{});
        await persist(l,{enqId:e.id,draft:d,base:e,by:'auto'});
      }catch(err){}
    }
  }
  if(n) render();
  await readOldChats();
}
// Enquiries from before the chat was read for route, date, category and fares: the Worker goes through
// the conversation once (🔎 /travel-crm/detect) — the newest open ones first, a few per visit, and
// again only when the customer has written since.
async function readOldChats(max=20){
  const key='fc_read_'+clientId; let seen={}; try{ seen=JSON.parse(localStorage.getItem(key)||'{}')||{}; }catch(e){}
  const since=addDays(todayStr(),-45);
  const todo=leads.filter(l=>{ if(!l.LastCustomerMsgAt||localDay(parseDate(l.LastCustomerMsgAt)||0)<since||!visible(l)||excludedBy(l)) return false;
    const e=active(l); return !isClosed(e.status)&&!(e.from&&e.to&&e.depart&&e.category&&e.fare)&&seen[l.Id]!==String(l.LastCustomerMsgAt); })
    .sort((a,b)=>String(b.LastCustomerMsgAt).localeCompare(String(a.LastCustomerMsgAt))).slice(0,max);
  let found=0;
  for(const l of todo){
    try{ const d=await api(WORKER+'/travel-crm/detect',{method:'POST',body:JSON.stringify({lead_id:Number(l.Id)})});
      seen[l.Id]=String(l.LastCustomerMsgAt);
      if(d.found&&d.patch){ Object.assign(l,d.patch); if(dr?.dirty&&Number(dr.leadId)===Number(l.Id)){} else delete l._enqs; found++; }
    }catch(e){ if(e.status===400||e.status===404) seen[l.Id]=String(l.LastCustomerMsgAt); else break; }
  }
  const keep=Object.entries(seen).slice(-600); try{ localStorage.setItem(key,JSON.stringify(Object.fromEntries(keep))); }catch(e){}
  if(found){ render(); saveSnapSoon(); }
}

/* ═════════ Live refresh & reminders ═════════ */
function sigOf(list){ let h=list.length; for(const l of list){ const s=`${l.Id}|${l.LastMsgAt||''}|${l.Owner||''}|${l.TravelStatus||''}|${String(l.FcEnquiries||'').length}|${l.Name||''}|${l.TravelRoute||''}|${l.TravelTrips||''}|${l.EnquiryType||''}|${l.FcFares||''}|${l.Tags||''}|${l.LastAgentMsgAt||''}`; for(let i=0;i<s.length;i++) h=(h*31+s.charCodeAt(i))|0; } return h; }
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
        if(String(cur.UpdatedAt||'')===String(row.UpdatedAt||'')&&String(cur.FcEnquiries||'')===String(row.FcEnquiries||'')) continue;
        Object.assign(cur,row); delete cur._enqs; delete cur._audit; changed=true;
      }
    }else{
      const fresh=await loadLeads(); _lastFull=Date.now();
      const sig=sigOf(fresh);
      if(sig!==_lastSig){
        const keep=new Map(leads.filter(l=>l._full).map(l=>[Number(l.Id),l]));
        leads=fresh.map(r=>{ const k=keep.get(Number(r.Id)); return k&&String(k.FcEnquiries||'')===String(r.FcEnquiries||'')?Object.assign(k,r):r; });
        changed=true;
      }
    }
    if(changed){
      _lastSig=sigOf(leads); saveSnapSoon();
      if(dr){ const l=findLead(dr.leadId); if(l&&!dr.dirty){ const list=enqsOf(l); dr.idx=Math.min(dr.idx,list.length-1); Object.assign(dr,draftOf(list[dr.idx])); dr.owner=owner(l); renderDrawer(); setPane(dr.pane); } }
      render();
    }
    setSaved(Date.now());
  }catch(e){}
  finally{ _polling=false; }
}
function toggleRemPanel(){
  const p=$('remPanel'); if(!p.classList.contains('hidden')){ p.classList.add('hidden'); return; }
  const due=myDue().sort((a,b)=>a.e.followUp<b.e.followUp?-1:1);
  p.innerHTML=`<div class="ph"><span>⏰ Follow-up reminders</span><span class="tag ${due.length?'amber':'green'}">${due.length} due</span></div>`+(due.length?due.slice(0,20).map(({l,e})=>`<div class="rem" data-open="${l.Id}" data-enq="${esc(e.id)}"><b>${esc(nameOf(l))}</b> <span class="tag ${fuState(e)==='over'?'red':'amber'}">${fuState(e)==='over'?'Overdue':'Today'}</span><br>Route: ${esc(routeText(e)||'—')}<br>Quoted fare: ${money(e.fare)||'—'} · Follow-up: ${esc(fmtDate(e.followUp,{year:true}))}<br>Assigned staff: ${esc(staffName(owner(l)))}</div>`).join('')+`<div class="rem" data-go="followups" style="text-align:center;font-weight:600">See all follow-ups →</div>`:'<div class="empty">✅ Nothing due</div>');
  p.classList.remove('hidden');
}
async function askNotify(){ if(!('Notification' in window)) return; const r=await Notification.requestPermission(); if(r==='granted'){ toast('Desktop reminders on','ok'); checkDesktopReminders(); } render(); }
function checkDesktopReminders(){
  if(!('Notification' in window)||Notification.permission!=='granted') return;
  const t=todayStr(), key='fc_notified_'+t; let seen={}; try{ seen=JSON.parse(localStorage.getItem(key)||'{}'); }catch(e){}
  const now=new Date();
  for(const {l,e} of myDue()){
    if(owner(l)!==myEmail&&!(!owner(l)&&seesAll())) continue;
    const k=l.Id+'|'+e.id; if(seen[k]) continue;
    if(e.followUp===t&&e.followTime&&new Date(`${t}T${e.followTime}:00`)>now) continue;
    try{ const n=new Notification(`⏰ Follow up: ${nameOf(l)}`,{body:`${routeText(e)||'Enquiry'}${e.fare?' · '+money(e.fare):''}${e.followNote?'\n'+e.followNote:''}`,tag:'fc-'+k}); n.onclick=()=>{ window.focus(); openLead(l.Id,e.id); }; }catch(err){}
    seen[k]=1;
  }
  try{ localStorage.setItem(key,JSON.stringify(seen)); }catch(e){}
}

/* ═════════ Travel Agency modules & Inbox inside the CRM ═════════
   The existing Leadvyne pages open inside this CRM (kept alive once opened, so switching back is
   instant) and talk to it: a chat's "open lead", a trip's customer or a quote's lead opens this
   CRM's lead record; the lead record opens its chat, a new trip or a new quote for that customer.
     ta:  — a travel-agency.html sub-page (one shared frame, moved with a 'ta:goto' message)
     src: — its own page                                                                     */
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
const MODULES={
  inbox:      {label:'WhatsApp Inbox',       icon:'💬', src:()=>`chats.html?${qsAuth()}&skin=travel&fcwa=1`, frame:'chats', perm:'chats'},
  trips:      {label:'Trips & Bookings',     icon:'🎫', ta:'bookings'},
  quotes:     {label:'Quotes & Itineraries', icon:'🗺️', ta:'itineraries'},
  live:       {label:'Live Flights',         icon:'🔴', src:()=>`live-travel-agency.html?${qsAuth()}`},
  travellers: {label:'Travellers',           icon:'🧳', src:()=>`profiles.html?${qsAuth()}`, on:()=>true},
  umrahops:   {label:'Umrah & Visa Ops',     icon:'🕋', src:()=>`umrah-ops.html?${qsAuth()}&tab=dashboard`, on:c=>yes(c.umrah_ops_enabled)},
  packages:   {label:'Packages',             icon:'📦', ta:'packages'},
  pkgpro:     {label:'Travel Packages Pro',  icon:'🧳', ta:'pkgpro', on:c=>yes(c.pkg_pro_enabled)||(!String(c.pkg_pro_enabled||'').trim()&&c.industry==='travel')}, // on by default for travel
  visas:      {label:'Visa & Docs',          icon:'🛂', ta:'visas'},
  umrah:      {label:'Umrah / Hajj',         icon:'🕌', ta:'umrah'},
  groupfares: {label:'Group Fares',          icon:'👥', ta:'groupfares'},
  specialfares:{label:'Special Fares',       icon:'🎟️', ta:'specialfares'},
  services:   {label:'Services',             icon:'🗂️', ta:'services'},
  attestation:{label:'Attestation',          icon:'📋', ta:'attestation'},
  cars:       {label:'Cars',                 icon:'🚗', ta:'cars'},
  finance:    {label:'Reports & P&L',        icon:'💰', ta:'finance'},
  accounts:   {label:'Trip Accounts',        icon:'💼', src:()=>`travel-accounts.html?${qsAuth()}`},
  accounting: {label:'Accounting (books)',   icon:'📒', src:()=>`accounting.html?${qsAuth()}`, on:c=>yes(c.accounting_enabled)||['business_intelligence','marketing_pro'].includes(String(c.plan_tier||'').trim()), perm:'accounting', admin:true},
  campaigns:  {label:'Campaigns',            icon:'📣', src:()=>`broadcast.html?embed=1&fcframe=1&view=campaigns`, perm:'broadcast'},
  proposals:  {label:'Proposals',            icon:'📄', src:()=>`proposals.html?${qsAuth()}`},
  calendar:   {label:'Meetings Calendar',    icon:'📅', src:()=>`meetings-calendar.html?${qsAuth()}`},
  // The dashboard's own Settings pages (team, channels, AI, billing…) without its menus: dashboard.html LV_SETONLY.
  gensettings:{label:'General Settings',     icon:'⚙️', src:o=>`dashboard.html?classic=1&setonly=1&page=${encodeURIComponent(o?.sub||'settings')}`, admin:true},
};
const yes=v=>String(v||'').trim().toLowerCase()==='yes';
// Sidebar: [group, [page…]] — CRM pages and modules side by side, in the order an agent works.
const NAV=[
  ['', ['dashboard']],
  ['Sales', ['leads','pipeline','followups','inbox','quotes']],
  ['Operations', ['trips','live','travellers','umrahops']],
  ['Catalogue', ['packages','pkgpro','visas','umrah','groupfares','specialfares','services','attestation','cars']],
  ['Finance', ['finance','accounts','accounting']],
  ['Grow', ['reports','campaigns','proposals','calendar']],
  ['Settings', ['gensettings','settings']],
];
const CRM_ICONS={dashboard:'📊',leads:'🧾',pipeline:'🗂️',followups:'⏰',reports:'📈',settings:'🛠️'};
function isTravelAccount(){ const c=clientRecord||{}; return String(c.industry||'').toLowerCase()==='travel'||c.ta_enabled==='Yes'; }
function moduleOn(p){
  const m=MODULES[p]; if(!m) return false; const c=clientRecord||{};
  if(m.admin&&!seesAll()) return false;
  if(m.on&&!m.on(c)) return false;
  if(m.ta||['live','accounts','umrahops'].includes(p)){ if(!isTravelAccount()) return false; }
  // User Management → module access (owner / no saved restriction = everything).
  const mods=isOwner()?null:perms()[myEmail]?.modules;
  if(Array.isArray(mods)){ const key=m.perm||(m.ta||['live','accounts','umrahops','travellers'].includes(p)?'agency':null); if(key&&!mods.includes(key)) return false; }
  return true;
}
function pageOn(p){ if(MODULES[p]) return moduleOn(p); if(p==='settings') return seesAll(); return !!TITLES[p]; }
const _navShut=new Set(JSON.parse(localStorage.getItem('fc_nav_shut')||'["Catalogue"]'));
function buildNav(){
  const item=p=>{ const m=MODULES[p]; const lbl=m?m.label:TITLES[p]; const ic=m?m.icon:CRM_ICONS[p];
    const cnt=p==='leads'?'<span class="cnt" id="cntLeads">0</span>':p==='followups'?'<span class="cnt" id="cntFu">0</span>':'';
    return `<button data-page="${p}" title="${esc(lbl)}" ${p==='settings'?'id="navSettings"':''} class="${p===page?'active':''}"><span class="ic">${ic}</span>${esc(lbl)}${cnt}</button>`; };
  $('sideNav').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    return g?`<div class="grp ${_navShut.has(g)?'shut':''}" data-grp="${esc(g)}">${esc(g)}</div><div class="grp-b">${on.map(item).join('')}</div>`:`<div class="grp-b">${on.map(item).join('')}</div>`; }).join('');
  $('sideNav').querySelectorAll('[data-grp]').forEach(h=>h.onclick=()=>{ const g=h.dataset.grp; h.classList.toggle('shut'); h.classList.contains('shut')?_navShut.add(g):_navShut.delete(g); localStorage.setItem('fc_nav_shut',JSON.stringify([..._navShut])); });
  document.querySelector('#bottomNav [data-page="inbox"]')?.classList.toggle('hidden',!moduleOn('inbox'));
}
function buildMore(){
  $('moreBody').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    return `${g?`<h5>${esc(g)}</h5>`:''}<div class="mgrid">${on.map(p=>{ const m=MODULES[p]; return `<button data-page="${p}"><span class="ic">${m?m.icon:CRM_ICONS[p]}</span>${esc(m?m.label:TITLES[p])}</button>`; }).join('')}</div>`; }).join('');
}

const _frames={}, _frameReady={}, _framePending={};
function frameKey(p){ const m=MODULES[p]; return m.ta?'ta':(m.frame||p); }
function frameSrc(p,opts){
  const m=MODULES[p];
  if(m.ta){ let u=`travel-agency.html?${qsAuth()}&shell=travel&tab=${encodeURIComponent(m.ta)}`; if(opts.action==='new') u+='&action=new'; if(opts.open) u+='&open='+encodeURIComponent(JSON.stringify(opts.open)); return u; }
  return m.src(opts);
}
function showModule(p,opts={}){
  const key=frameKey(p), m=MODULES[p];
  let f=_frames[key];
  if(!f){
    f=document.createElement('iframe'); f.dataset.key=key; f.title=m.label;
    f.setAttribute('allow','clipboard-write; microphone; camera; geolocation');
    $('frames').appendChild(f); _frames[key]=f;
    f.src=frameSrc(p,opts);
    f.onload=()=>{ if(key==='ta') _frameReady.ta=true; if(key!=='chats') { _frameReady[key]=true; flushFrame(key); } watchFrame(f); };
    opts={...opts, _fresh:true};
  }
  Object.values(_frames).forEach(x=>{ if(x!==f&&x.classList.contains('on')&&x.dataset.stale) reloadFrame(x); x.classList.toggle('on',x===f); });
  if(m.ta&&!opts._fresh) postFrame('ta',{type:'ta:goto',page:m.ta,...(opts.action?{action:opts.action}:{}),...(opts.open?{open:opts.open}:{})});
  if(p==='gensettings'&&opts.sub&&!opts._fresh) postFrame(key,{type:'set:goto',page:opts.sub});
  if(key==='chats'&&opts.leadId) postFrame('chats',{source:'lv-dashboard',leadId:opts.leadId});
}
function postFrame(key,msg){
  const f=_frames[key]; if(!f) return;
  if(!_frameReady[key]){ _framePending[key]={...(_framePending[key]||{}),...msg}; return; }
  try{ f.contentWindow.postMessage(msg,location.protocol==='file:'?'*':location.origin); }catch(e){}
}
function flushFrame(key){ const m=_framePending[key]; if(m){ delete _framePending[key]; postFrame(key,m); } }
// A new version of a module page was saved on this device: frames not on screen reload at once,
// the one on screen when the user leaves it (so nothing typed there is lost).
function frameUpdated(path){
  Object.values(_frames).forEach(f=>{ if(new URL(f.src,location.href).pathname.endsWith(path)&&f.dataset.key!=='chats'){ if(f.classList.contains('on')) f.dataset.stale='1'; else reloadFrame(f); } });
}
/* ── Live updates for the modules: they open from the device (sw.js apiReadCacheFirst) and the
   service worker says when the server's copy differs. The module then refreshes by itself — at once
   when it isn't on screen, and on screen only while nobody is typing, has a window open or has
   touched it in the last 15 s (checked again every 5 s). Travel Agency refreshes its lists in
   place (taRetryLoad); a page with window.lvLiveRefresh uses that; any other page reloads, which
   is instant since its files and data are on the device. Chats has its own live updates. */
function watchFrame(f){
  try{ const d=f.contentDocument; if(!d||d._lvWatched) return; d._lvWatched=true;
    const mark=()=>{ f._lastAct=Date.now(); }; ['pointerdown','keydown','input','wheel'].forEach(t=>d.addEventListener(t,mark,true)); }catch(e){}
}
function frameBusy(f){
  if(Date.now()-(f._lastAct||0)<15000) return true;
  try{
    const d=f.contentDocument; if(!d) return false;
    const a=d.activeElement; if(a&&(a.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return true;
    return !![...d.querySelectorAll('.modal.open,.modal.show,.modal-bg.show,.overlay.show,.ov,.tk-ov,dialog[open],[role="dialog"],[aria-modal="true"]')].find(el=>el.offsetParent!==null||getComputedStyle(el).position==='fixed'&&getComputedStyle(el).display!=='none');
  }catch(e){ return true; }
}
function dataChanged(frameUrl){
  const f=Object.values(_frames).find(x=>x.dataset.key!=='chats'&&x.contentWindow&&(()=>{ try{ return x.contentWindow.location.href===frameUrl; }catch(e){ return x.src===frameUrl; } })());
  if(!f) return;
  clearTimeout(f._liveT); f._liveT=setTimeout(()=>liveRefresh(f),1200);   // several reads change together
}
function liveRefresh(f){
  clearTimeout(f._liveT); f._liveT=null;
  if(!f.isConnected) return;
  if(f.classList.contains('on')&&!document.hidden&&frameBusy(f)){ f._liveT=setTimeout(()=>liveRefresh(f),5000); return; }
  try{
    const w=f.contentWindow;
    if(typeof w.lvLiveRefresh==='function'){ w.lvLiveRefresh(); return; }
    if(typeof w.taRetryLoad==='function'){ w.taRetryLoad(null,{quiet:true}); return; }
  }catch(e){}
  reloadFrame(f);
}
function reloadFrame(f){ delete f.dataset.stale; _frameReady[f.dataset.key]=false; f.src=f.src; }
function frameOf(win){ return Object.entries(_frames).find(([,f])=>f.contentWindow===win)?.[0]||''; }
const TV_TO_MODULE={tvlive:'live',tvumrahops:'umrahops',tvumrahfin:'umrahops',tvquotes:'quotes',tvaccounts:'accounts',tvtrips:'trips',tvpackages:'packages',tvvisa:'visas',tvumrah:'umrah',tvfinance:'finance'};
function onFrameMessage(e){
  if(location.protocol!=='file:'&&e.origin!==location.origin) return;
  const key=frameOf(e.source); if(!key) return;
  const d=e.data||{};
  if(d.source==='lv-chats'){
    if(d.type==='ready'){ _frameReady.chats=true; flushFrame('chats'); _mapSig=''; sendInboxMap(); }
    else if(d.type==='fcSave') inboxSave(d);
    else if(d.type==='fcExclude'){ const l=findLead(d.leadId); if(l) setExcluded(l,!excludedBy(l)); }
    else if(d.type==='fcPoll') poll();
    else if(d.type==='openLead') openLeadAnywhere(d.leadId);
    else if(d.type==='home') go('dashboard');
    return;
  }
  if(d.type==='ta:openLead'||d.type==='pc:openLead') openLeadAnywhere(d.leadId);
  else if(d.type==='pc:openChat') openInbox(d.leadId);
  else if(d.type==='ta:navigate'&&TV_TO_MODULE[d.page]) go(TV_TO_MODULE[d.page]);
  else if(d.type==='ta:openLeadCategory') go('leads');
  else if(d.type==='set:navigate'){ // a link in General Settings to a page outside Settings
    const to={home:'dashboard',leads:'leads',chats:'inbox',reports:'reports',broadcast:'campaigns',accounting:'accounting',proposals:'proposals',profiles:'travellers',meetingscalendar:'calendar'}[d.page];
    if(to) go(to); else location.href='dashboard.html?classic=1&page='+encodeURIComponent(d.page||'home');
  }
}
/* ── The Inbox shows and edits the same enquiry (chats-travel.js, fcwa=1): each chat's category, route,
   date, status, documents and fare go into the frame; its Enquiry box saves through persist(). ── */
let _mapSig='';
function inboxRow(l){
  const e=active(l), ex=excludedBy(l), o={id:e.id, cat:e.category||'', from:e.from||'', to:e.to||'', dep:e.depart||'', ret:e.ret||'', st:e.status, sec:e.sector||'', fare:Number(e.fare)||0, n:e.seq};
  if(ex) o.ex=ex;
  const a=['category','from','to','depart','fare'].filter(k=>autoMark(e,k)); if(a.length) o.a=a;
  if(!isClosed(e.status)&&(e.statusBy==='auto'||!manualStatus(e))) o.sa=1;
  return o;
}
function sendInboxMap(){
  if(!_frames.chats||!_frameReady.chats) return;
  const map={}; for(const l of leads) if(visible(l)) map[l.Id]=inboxRow(l);
  const sig=JSON.stringify(map); if(sig===_mapSig) return; _mapSig=sig;
  postFrame('chats',{source:'lv-dashboard',fcLeads:map,fcMeta:{currency:currency(),write:canWrite(),lost:cfg().lost?.length?cfg().lost:DEFAULT_LOST,
    statuses:STATUSES.map(s=>({k:s.key,l:s.label,i:s.icon,g:s.grp})),categories:CATEGORIES,sectors:SECTORS.map(s=>({k:s.key,l:s.label,f:s.flag})),airports:AIRPORTS.map(([c,n])=>`${n} (${c})`)}});
}
async function inboxSave(d){
  const back=x=>postFrame('chats',{source:'lv-dashboard',fcSaved:{leadId:d.leadId,...x}});
  try{
    if(!canWrite()) throw new Error('You can only view leads');
    let l=findLead(d.leadId);
    if(!l){ const row=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${Number(d.leadId)}`); if(row?.Id&&String(row.ClientId||clientId)===String(clientId)){ leads.unshift(row); l=row; } }
    if(!l||!visible(l)) throw new Error('This lead is not in your list');
    const e=enqsOf(l).find(x=>x.id===d.enqId)||active(l), n={...JSON.parse(JSON.stringify(e))}, base={...e}, v=d.values||{};
    for(const k of ['category','from','to','depart','ret','status','lostReason']) if(typeof v[k]==='string') n[k]=v[k].trim().slice(0,120);
    if(v.fare!==undefined) n.fare=Math.max(0,Number(v.fare)||0);
    if(!ST[n.status]) n.status=e.status;
    if(n.to!==e.to){ const s=detectSector(n.to); if(s&&(!e.sector||e.sector===detectSector(e.to))) n.sector=s; }
    if(n.fare&&n.fare!==e.fare&&n.status===e.status&&ST[n.status].i<QUOTED_I) n.status='quoted';
    if(n.status==='lost'&&!n.lostReason) throw new Error('Choose why this customer was lost');
    if(['quoted','followup'].includes(n.status)&&n.status!==e.status&&!n.followUp) n.followUp=addDays(todayStr(),Number(cfg().fuDays)||1);
    await persist(l,{enqId:e.id,draft:n,base});
    render(); back({ok:true});
  }catch(err){ back({error:err.message||'Could not save'}); }
}
async function openLeadAnywhere(id){
  id=Number(id); if(!id) return;
  if(!findLead(id)){
    try{ const row=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records/${id}`); if(row?.Id&&String(row.ClientId||clientId)===String(clientId)){ leads.unshift(row); } }catch(e){}
  }
  if(!findLead(id)||!visible(findLead(id))){ toast('This lead is not in your list','err'); return; }
  openLead(id);
}
function openInbox(leadId){ if(!moduleOn('inbox')){ const l=findLead(leadId); if(l&&waLink(l)) window.open(waLink(l),'_blank'); return; } if(dr&&!dr.dirty) closeDrawer(); go('inbox',{leadId}); }
// Personal / staff number: the same mark Chats and the dashboard use, so the bot stays silent too.
async function setExcluded(l,on){
  const why=excludedBy(l);
  if(!on&&why&&why!=='tag'){ toast(why==='list'?'This number is in CRM Settings → Personal & staff numbers. Remove it there.':'This is one of your own team / business numbers.','err'); return; }
  if(on&&!confirm(`Mark ${nameOf(l)} as a personal / staff number?\n\nThey leave the enquiry list and the bot stops replying to them. You can undo this.`)) return;
  const tags=String(l.Tags||'').split(',').map(t=>t.trim()).filter(t=>t&&!/^(personal|staff)$/i.test(t));
  const patch={Tags:(on?[...tags,'Personal']:tags).join(', '), OptOut:on?'Yes':'No'};
  try{
    await ensureLeadCol('Tags'); await ensureLeadCol('OptOut');
    const audit=[{at:new Date().toISOString(),by:myEmail,act:'edit',detail:on?'Marked as a personal / staff number':'Put back in the customer list',enq:''},...auditOf(l)].slice(0,AUDIT_MAX);
    await ensureCrmCols(); patch.FcAudit=JSON.stringify(audit);
    await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:Number(l.Id),...patch});
    Object.assign(l,patch); delete l._audit; saveSnapSoon();
    toast(on?'Marked as personal / staff — removed from the enquiry list':'Back in the customer list','ok');
    if(on) closeDrawer(); else if(dr) openLead(l.Id);
    render();
  }catch(e){ toast('Could not save: '+e.message,'err'); }
}
function leadAction(l,act){
  if(dr?.dirty&&!confirm('You have unsaved changes on this lead. Leave without saving?')) return;
  const e=dr?.draft||active(l), name=nameOf(l), phone=String(l.Phone||'');
  if(act==='exclude') return setExcluded(l,!excludedBy(l));
  dr&&(dr.dirty=false);
  if(act==='inbox') return openInbox(l.Id);
  closeDrawer();
  if(act==='trip') go('trips',{open:{name,phone,lead_id:l.Id,route:routeText(e),depart:e.depart||''}});
  else if(act==='quote') go('quotes',{action:'new'});
  else if(act==='live') go('live');
  else if(act==='travellers') go('travellers');
}

/* ═════════ 🎨 Dashboard skin (dashboard-skins.js) ═════════ */
function openSkinPicker(){
  if(!window.LVSkins) return;
  LVSkins.open({current:String(clientRecord?.custom_dashboard||'flight-crm').trim()||'flight-crm', canChange:seesAll(), token:sessionToken,
    onSaved:(skin,page)=>{ clientRecord.custom_dashboard=skin; saveSnapSoon();
      if(page&&!/flight-crm\.html$/.test(page)){ toast(skin?'Opening the new skin…':'Opening the Classic dashboard…','ok'); setTimeout(()=>location.replace(page),400); } }});
}

/* ═════════ ⚡ Fast Leads (Settings) ═════════ */
async function loadFastStatus(){
  try{ const d=await api(WORKER+'/leads-d1/status');
    $('fastStatus').innerHTML=d.enabled?(d.ready?'<span class="tag green">On</span>':'<span class="tag amber">Copying leads…</span>'):'<span class="tag gray">Off</span>';
    $('btnFast').disabled=!!d.enabled||d.available===false; $('btnFast').textContent=d.enabled?'Fast Leads is on':'Switch on Fast Leads';
  }catch(e){ $('fastStatus').textContent='Not available'; }
}
async function enableFast(){
  if(!confirm('Switch on Fast Leads?\n\nYour leads get a fast copy so this CRM and the inbox load much quicker. It cannot be switched off afterwards.')) return;
  $('btnFast').disabled=true;
  try{ await api(WORKER+'/leads-d1/enable',{method:'POST',body:JSON.stringify({confirm:true})}); toast('Fast Leads switched on — the first copy takes a few minutes','ok'); }
  catch(e){ toast('Could not switch on: '+e.message,'err'); }
  loadFastStatus();
}

boot();
