/* ── FAZIL DESK (fazil-desk.html): fazil.ai's own dashboard ───────────────────────────────────────────
   Opened instead of dashboard.html for the one account Leadvyne Admin gave it to (custom dashboard
   'fazil-desk'). The server checks that on every /fazil/* call (cloudflare-worker/fazil-routes.js).

   1. Home        the flow from enquiry to travel, today's work, trips and money.
   2. Enquiries   the drag and drop board. It saves the same statuses as the Inbox (TravelStatus + Stage),
                  so both always agree. Dragging is in fazil-board.js.
   3. Follow-ups  LEADS.TravelFollowUpAt / ReminderDate.
   4. Everything else (Inbox, Trips, Quotations, Packages, Fares…) opens inside as it is, unchanged.

   Started as a copy of travel-skin.js, which other clients use: do not edit that file for this one.
   This dashboard never changes the WhatsApp bot's chat flow. ── */

const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
const NC=WORKER+'/nocodb';
const LEADS_TABLE='mvg6rcw0ia5qqrx';
const FULL_ROLES=['admin','general_manager'];
const SKIN='fazil-desk';

/* ═════════ Icons ═════════ */
const ICON={
  home:'<path d="M3 11 12 4l9 7v8a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>', chat:'<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/>',
  board:'<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/>',
  clock:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', doc:'<path d="M14 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V7.5z"/><path d="M14 3v4.5h4.5M9 13h6M9 16.5h4"/>',
  box:'<path d="M20.5 7.5 12 3 3.5 7.5v9L12 21l8.5-4.5z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/>', moon:'<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
  tag:'<path d="M3.5 11V4.5a1 1 0 0 1 1-1H11l9.5 9.5-7.5 7.5z"/><circle cx="8" cy="8" r="1.2"/>', pass:'<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M9 17h6"/>',
  plane:'<path d="M10.5 13.5 3 11l1.5-1.5 7 .5L16 5.500c1-1 2.800-1.500 3.500-.8s.2 2.500-.8 3.500L14 12.700l.5 7L13 21z"/>', bed:'<path d="M3 5v14M3 16h18v3M21 16v-3a3 3 0 0 0-3-3h-7v6"/><circle cx="7" cy="11.500" r="2"/>',
  ticket:'<path d="M3 8a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v2.500a1.500 1.500 0 0 0 0 3V16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2.500a1.500 1.500 0 0 0 0-3z"/><path d="M14 7v10" stroke-dasharray="2 2"/>',
  people:'<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20a6.500 6.500 0 0 1 13 0M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.500a6.500 6.500 0 0 1 3.500 5.500"/>', wallet:'<rect x="3" y="6" width="18" height="14" rx="2.500"/><path d="M3 10h18M16.500 15h.5M6 6l10-3v3"/>',
  chart:'<path d="M4 4v16h16M8.500 16v-4M13 16V8M17.500 16v-6"/>', book:'<path d="M5 4.500A1.500 1.500 0 0 1 6.500 3H19v18H6.500A1.500 1.500 0 0 1 5 19.500zM5 17.500h14"/>', car:'<path d="M4 16v-4l2-5.500h12l2 5.500v4zM4 12h16"/><circle cx="7.500" cy="17" r="1.800"/><circle cx="16.500" cy="17" r="1.800"/>',
  horn:'<path d="M4 10v4h3l9 5V5l-9 5zM19.500 9.500a3.500 3.500 0 0 1 0 5M8 14.500l1.500 5"/>', drop:'<path d="M12 3.500s6.500 7 6.500 11a6.500 6.500 0 0 1-13 0c0-4 6.500-11 6.500-11z"/>', cal:'<rect x="3.500" y="5" width="17" height="15.500" rx="2"/><path d="M3.500 10h17M8 3v4M16 3v4"/>',
  gear:'<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M5.600 18.400l2.100-2.100M16.300 7.700l2.100-2.100"/>', list:'<path d="M8.500 6H20M8.500 12H20M8.500 18H20M4 6h.01M4 12h.01M4 18h.01"/>',
  find:'<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>', plus:'<path d="M12 5v14M5 12h14"/>', x:'<path d="m6 6 12 12M18 6 6 18"/>', redo:'<path d="M20 12a8 8 0 1 1-2.500-5.800L20 8.500M20 4v4.500h-4.500"/>', fold:'<path d="m11 6-6 6 6 6M19 6l-6 6 6 6"/>',
  drag:'<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3"/>', up:'<path d="m6 14.500 6-6 6 6"/>', down:'<path d="m6 9.500 6 6 6-6"/>',
  phone:'<path d="M5 4h4l1.500 5-2.300 1.600a12 12 0 0 0 5.200 5.200L15 13.500l5 1.500v4a1.500 1.500 0 0 1-1.600 1.500A16 16 0 0 1 3.500 5.600 1.500 1.500 0 0 1 5 4z"/>', move:'<path d="M4 12h15M13.500 6.500 19 12l-5.500 5.500"/>', out:'<path d="M10 4H5v16h5M14.500 8l4.500 4-4.500 4M9.500 12H19"/>', check:'<path d="m5 12.500 4.500 4.500L19 7.500"/>',
};
const ic=n=>`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]||ICON.doc}</svg>`;

/* ═════════ Statuses ═════════ */
// The same keys as the Inbox and the Status Board (travel-status.js TS_STATUSES): keep in step.
// The colours are Fazil Desk's own: blue new, violet quoted, amber waiting, green confirmed, red lost.
const STATUSES=[
  ['new','New inquiry','#2563EB'],['first_call','First call done','#0E7490'],['not_reachable','Not reachable','#64748B'],['quote_sent','Quote sent','#7C3AED'],
  ['follow_up_pending','Follow up pending','#B45309'],['follow_up_done','Follow up done','#0E7490'],['negotiating','Negotiating','#A21CAF'],['docs_pending','Documents pending','#B45309'],
  ['payment_pending','Payment pending','#B45309'],['booking_closed','Booking closed','#15803D','won'],['ticket_issued','Ticket / voucher issued','#15803D','won'],['travelled','Travelled','#0F766E','won'],
  ['booking_not_done','Booking not done','#C62839','lost'],['cancelled','Cancelled','#C62839','lost'],['lost','Lost','#C62839','lost'],
].map(([key,label,c,outcome='open'])=>({key,label,c,outcome}));
const LOST_REASONS=['Price too high','Dates didn\'t work','Booked with a competitor','No response','Changed plans','Visa issue'];
const TRIP={requested:['New request','amber'],contacted:['Contacted','blue'],quoted:['Quoted','violet'],advance_paid:['Advance paid','amber'],confirmed:['Confirmed','green'],completed:['Travelled','gray'],cancelled:['Cancelled','red']};

/* ═════════ State ═════════ */
let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let FDME={};                                       // {role, sees_money} from /fazil/session; the server checks again on every call
let clientId='', clientRecord=null, leadCols=new Set(), leads=[], trips=[], tripsErr='', HOME=null, homeErr='';
let GOT={};                                     // what has arrived: leads, trips. Until then placeholders are shown
let page='dashboard';
const PF={q:'',owner:'',when:'',dest:'',step:''};     // the board's filters, remembered per login on this device

/* ═════════ Helpers ═════════ */
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const localDay=d=>{ const x=new Date(d); if(isNaN(x)) return ''; return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; };
const todayStr=()=>localDay(new Date());
function addDays(day,n){ const d=new Date(day+'T12:00:00'); d.setDate(d.getDate()+n); return localDay(d); }
function parseDate(v){ if(!v) return null; const s=String(v).trim(); const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(s)?s+'T12:00:00':/^\d{4}-\d{2}-\d{2} \d/.test(s)?s.replace(' ','T')+'Z':s); return isNaN(d)?null:d; }
function fmtDate(v){ const d=parseDate(v); return d?d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}):''; }
function fmtShort(v){ const d=parseDate(v); return d?d.toLocaleDateString('en-GB',{day:'2-digit',month:'short'}):''; }
function fmtDT(v){ const d=parseDate(v); return d?fmtShort(d)+' '+d.toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):''; }
function daysSince(v){ const d=parseDate(v); return d?Math.floor((Date.now()-d)/864e5):null; }
function initials(n){ return String(n||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?'; }
const cur=()=>String(clientRecord?.deal_currency||'AED').toUpperCase();
function money(n,c){ c=String(c||cur()).toUpperCase(); return (c==='INR'?'₹':c+'\u00a0')+(Number(n)||0).toLocaleString(c==='INR'?'en-IN':'en-US',{maximumFractionDigits:2}); }
// undo: a function; the message then stays longer and carries an Undo button.
function toast(msg,kind,undo){
  const t=document.createElement('div'); t.className='toast'+(kind?' '+kind:''); t.innerHTML=`<span>${esc(msg)}</span>${undo?'<button>Undo</button>':''}`; $('toasts').appendChild(t);
  if(undo){ $('toasts').querySelectorAll('[data-undo]').forEach(x=>x.remove()); t.dataset.undo='1'; t.querySelector('button').onclick=()=>{ t.remove(); undo(); }; }
  setTimeout(()=>t.remove(),undo?9000:kind==='warn'?9000:kind==='err'?7000:3200);
}
function parseJSON(v,fb){ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x==null?fb:x; }catch(e){ return fb; } }
const digits=s=>String(s||'').replace(/\D/g,'');
const lc=s=>String(s||'').trim().toLowerCase();
function waNum(p){ if(String(p||'').startsWith('ig:')) return ''; let d=digits(p); return d.length>=10?d:''; }

/* ═════════ API ═════════ */
function authH(extra){ return {'Authorization':'Bearer '+sessionToken,...(extra||{})}; }
async function api(url,opts={}){
  const r=await fetch(url,{...opts,headers:authH(opts.body&&typeof opts.body==='string'?{'Content-Type':'application/json',...(opts.headers||{})}:opts.headers)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(d.error||d.msg||d.message||('HTTP '+r.status)),{status:r.status, code:d.code, data:d});
  return d;
}
const ncGet=url=>api(url);
const ncPatch=(url,body)=>api(url,{method:'PATCH',body:JSON.stringify(body)});
const ncPost=(url,body)=>api(url,{method:'POST',body:JSON.stringify(body)});

/* ═════════ Team ═════════ */
const yes=v=>lc(v)==='yes';
function isOwner(){ return !!myEmail&&myEmail===lc(clientRecord?.authentik_email); }
function perms(){ return parseJSON(clientRecord?.team_permissions,{})||{}; }
function myPerm(){ const p=perms(), k=Object.keys(p).find(x=>lc(x)===myEmail); return k?p[k]:null; }
function seesAll(){ return isOwner()||FULL_ROLES.includes(myPerm()?.role); }
function hasModule(m){ const mods=isOwner()?null:myPerm()?.modules; return !Array.isArray(mods)||mods.includes(m); }
function staffName(e){
  e=lc(e); if(!e) return '—';
  const n=parseJSON(clientRecord?.team_names,{})||{}, k=Object.keys(n).find(x=>lc(x)===e); return (k&&n[k])||(e===lc(clientRecord?.authentik_email)&&String(clientRecord?.client_name||'').trim())||e.split('@')[0];
}
function team(){ return [...new Set([lc(clientRecord?.authentik_email),...String(clientRecord?.team_emails||'').split(',').map(lc)].filter(Boolean))].map(e=>[e,staffName(e)]); }

/* ═════════ Enquiries (LEADS) ═════════ */
const LEAD_FIELDS=['Id','Name','Phone','Owner','SharedWith','Date','CreatedAt','UpdatedAt','LastMsgAt','LastCustomerMsgAt','Stage','QualAnswers','CallLog','Destination','TravelRoute','ServiceCategory','ReminderDate','TravelStatus','TravelStatusAt','TravelStatusBy','TravelFollowUpAt','TravelLostReason','Handover','HandoverAt'];
const LONG=['TravelStatusLog'];
async function loadLeadCols(){ const m=await ncGet(`${NC}/api/v2/meta/tables/${LEADS_TABLE}`); leadCols=new Set((m.columns||[]).map(c=>c.title)); }
async function ensureLeadCol(name){
  if(!leadCols.size) await loadLeadCols(); if(leadCols.has(name)) return;
  try{ await ncPost(`${NC}/api/v2/meta/tables/${LEADS_TABLE}/columns`,{column_name:name,title:name,uidt:LONG.includes(name)?'LongText':'SingleLineText'}); leadCols.add(name); }
  catch(e){ await loadLeadCols(); if(!leadCols.has(name)) throw e; }
}
const leadsUrl=x=>`${NC}/api/v2/tables/${LEADS_TABLE}/records?${new URLSearchParams({where:`(ClientId,eq,${clientId})`,fields:LEAD_FIELDS.filter(f=>leadCols.has(f)).join(','),...x})}`;
const mineOnly=list=>seesAll()?list:list.filter(l=>{ const o=lc(l.Owner); return !o||o===myEmail||lc(l.SharedWith).includes(myEmail); });
const newest=list=>list.reduce((m,l)=>String(l.UpdatedAt||'')>m?String(l.UpdatedAt):m,'');
let _fullAt=0, _newest='';
// The Worker's saved copy of a read, at once (x-nc-copy-first).
async function getCopy(url,seen){ const x=await fetch(url,{headers:authH({'x-nc-copy-first':'1'})}); const d=await x.json().catch(()=>null); if(!x.ok||!d) throw new Error('HTTP '+x.status); if(x.headers.get('x-nc-stale')==='1') seen.copy=true; return d; }
// Only whether a call was logged is needed (statusOf), not what was said in it.
const slimLead=l=>{ if(l.CallLog){ const c=parseJSON(l.CallLog,null); l.CallLog=Array.isArray(c)&&c.length?'[1]':''; } return l; };
// Every enquiry, two pages at a time. seen: take saved copies (seen.copy is set when one was used).
async function loadLeads(seen){
  if(!leadCols.size) await loadLeadCols();
  const out=[], one=async pg=>{ const u=leadsUrl({limit:'1000',offset:String(pg*1000),sort:'-Id'}); return (await (seen?getCopy(u,seen):ncGet(u))).list||[]; };
  for(let pg=0; pg<16; pg+=2){
    const next=one(pg+1); next.catch(()=>{});
    const a=await one(pg); out.push(...a); if(a.length<1000) break;   // no second page: not waited for, and the server may answer it with an error
    const b=await next; out.push(...b); if(b.length<1000) break;
  }
  if(!seen?.copy){ _fullAt=Date.now(); _newest=newest(out); }
  return mineOnly([...new Map(out.map(l=>[Number(l.Id),slimLead(l)])).values()]);   // one that moved between the pages is in both
}
// The regular refresh asks only for what changed; everything again every 10 minutes (deleted ones go),
// or when more changed than one page holds.
async function loadChanged(){
  if(!_newest||Date.now()-_fullAt>10*60e3||!leadCols.has('UpdatedAt')) return loadLeads();
  const d=(await ncGet(leadsUrl({limit:'150',sort:'-UpdatedAt'}))).list||[]; d.forEach(slimLead);
  if(d.length>=150&&String(d.at(-1).UpdatedAt||'')>_newest) return loadLeads();
  const n=newest(d); if(n>_newest) _newest=n;
  const by=new Map(leads.map(l=>[Number(l.Id),l])), keep=new Set(mineOnly(d));
  d.forEach(l=>keep.has(l)?by.set(Number(l.Id),l):by.delete(Number(l.Id)));
  return [...by.values()].sort((a,b)=>b.Id-a.Id);
}
const findLead=id=>leads.find(l=>Number(l.Id)===Number(id));
const isIg=l=>String(l?.Phone||'').startsWith('ig:');
const leadName=l=>String(l?.Name||'').trim()||(isIg(l)?'Instagram customer':l?.Phone)||'Customer';
const leadPhone=l=>isIg(l)?'Instagram':(l?.Phone||'');
const phoneKey=p=>digits(p).slice(-10);
// The account's own list when it customised the board (flow_json.travelStages), else the list above.
// Kept until the settings change: flow_json also holds the whole bot flow, and this is asked for
// several times per enquiry on every redraw.
let _stRaw=null, _st=STATUSES, _stBy=new Map(STATUSES.map(s=>[s.key,s]));
function statuses(){
  const raw=clientRecord?.flow_json||'';
  if(raw!==_stRaw){ _stRaw=raw; _st=buildStatuses(raw); _stBy=new Map(_st.map(s=>[s.key,s])); }
  return _st;
}
function buildStatuses(raw){
  const cfg=parseJSON(raw,{})?.travelStages; if(!Array.isArray(cfg)) return STATUSES;
  const out=[], seen=new Set();
  cfg.forEach(c=>{ const key=String(c?.key||''), base=STATUSES.find(s=>s.key===key), label=String(c?.label||'').trim(); if(!key||seen.has(key)||(!base&&!/^c_[a-z0-9_]{1,40}$/.test(key))) return;
    seen.add(key); out.push({c:'#64748B',outcome:['won','lost'].includes(c.outcome)?c.outcome:'open',...base,key,label:label||base?.label||key,hidden:!!c.hidden}); });
  STATUSES.forEach(s=>{ if(!seen.has(s.key)) out.push(s); });
  return out;
}
const statusInfo=k=>(statuses(),_stBy.get(k))||STATUSES[0];
const isWon=l=>['won','converted'].includes(lc(l.Stage));
// Same rule as the Status Board (chats-travel.js statusOf): a won / lost Stage wins.
function statusOf(l){
  statuses(); const s=_stBy.get(l.TravelStatus), o=s?.outcome;
  if(isWon(l)&&o!=='won') return 'booking_closed';
  if(lc(l.Stage)==='lost'&&o!=='lost') return 'booking_not_done';
  if(s) return s.key;
  const log=parseJSON(l.CallLog,null); return Array.isArray(log)&&log.length?'first_call':'new';
}
const isOpen=l=>statusInfo(statusOf(l)).outcome==='open';
const withTeam=l=>yes(l.Handover)||lc(l.Stage)==='human_handover';
const waitingReply=l=>{ const i=parseDate(l.LastCustomerMsgAt), m=parseDate(l.LastMsgAt); return !!i&&(!m||m-i<1000); };
const nextFu=l=>{ const s=String(l.TravelFollowUpAt||l.ReminderDate||'').replace(' ','T').slice(0,16); return /^\d{4}-\d{2}-\d{2}/.test(s)?s:''; };
const fuText=v=>fmtShort(v.slice(0,10))+(v.length>10?' '+v.slice(11):'');
function fuState(l){ const v=nextFu(l); if(!v||!isOpen(l)) return ''; const d=v.slice(0,10), t=todayStr(); if(d<t) return 'over'; if(d>t) return 'later'; return v.length>10&&new Date(v)<new Date()?'over':'today'; }
// What the customer told the bot (the Airindia flow's trip answers), else the columns staff fill in.
function tripOf(l){
  const q=parseJSON(l?.QualAnswers,{})||{}, g=k=>String(q[k]??'').trim(), n=k=>parseInt(q[k],10)||0;
  const from=g('origin')||g('departure_city'), to=g('destination')||String(l?.Destination||'').trim(), pax=n('adults')+n('children')+n('infants');
  return {from,to,route:from&&to?`${from} → ${to}`:String(l?.TravelRoute||'').trim()||to, date:g('travel_date')||g('travel_month'), back:g('return_date'), pax, topic:String(l?.ServiceCategory||'').trim()};
}
const tripLine=t=>[t.route,t.date?(fmtShort(t.date)||t.date)+(t.back?` – ${fmtShort(t.back)||t.back}`:''):'',t.pax?`${t.pax} ${t.pax===1?'person':'people'}`:'',t.topic].filter(Boolean).join(' · ');
let _saving=0, _savedAt=0;
const leadRow=(id,fields)=>ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${new URLSearchParams({where:`(ClientId,eq,${clientId})~and(Id,eq,${Number(id)})`,limit:'1',fields})}`).then(d=>(d.list||[]).find(x=>Number(x.Id)===Number(id)));
const swap=(l,o)=>{ Object.keys(l).forEach(k=>delete l[k]); Object.assign(l,o); };
/* Shown at once, then saved; put back with a plain reason when it cannot be saved.
   log: a status change ({from, to…}). The enquiry is read again first: its history is too big to keep for
   every one, and when a teammate has moved it meanwhile, their change is shown and nothing is overwritten. */
async function saveLead(l,patch,{msg,log,undo}={}){
  const before={...l}; Object.assign(l,patch); _saving++; render(); buildNav();
  try{
    if(log){
      const row=slimLead(await leadRow(l.Id,['Id','TravelStatus','TravelStatusAt','TravelStatusBy','TravelStatusLog','TravelFollowUpAt','TravelLostReason','Stage','CallLog'].filter(f=>f==='Id'||leadCols.has(f)).join(','))||{});
      if(!row.Id) throw new Error('this enquiry was not found');
      const was=parseJSON(row.TravelStatusLog,[]); delete row.TravelStatusLog;
      const now={...before,...row};
      if(statusOf(now)!==log.from){
        swap(l,now); render(); buildNav();
        toast(`${lc(row.TravelStatusBy)===myEmail?'You':staffName(row.TravelStatusBy).replace('—','A teammate')} already moved ${leadName(l)} to ${statusInfo(statusOf(l)).label}. Your move was not saved.`,'warn'); return false;
      }
      if('Stage' in row) before.Stage=row.Stage;
      patch={...patch,TravelStatusLog:JSON.stringify([log,...(Array.isArray(was)?was:[])].slice(0,200))};
    }
    for(const k of Object.keys(patch)) await ensureLeadCol(k);
    await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:Number(l.Id),...patch});
    if(_ready.chats) tell('chats',{source:'lv-dashboard',leadPatch:{leadId:l.Id,patch}});
    if(msg) toast(msg,'',undo&&(()=>undo(before)));
    return true;
  }catch(e){ swap(l,before); render(); buildNav(); toast(`Not saved: ${e.message}. ${leadName(l)} was put back.`,'err'); return false; }
  finally{ _saving--; _savedAt=Date.now(); saveSnapSoon(); }
}

/* ═════════ Trips (Trips & Bookings) ═════════ */
async function loadTrips(seen){
  const id=parseJSON(clientRecord?.ta_table_ids,{})?.bookings; if(!id||!pageOn('trips')) return [];
  const u=`${NC}/api/v2/tables/${encodeURIComponent(id)}/records?where=(client_id,eq,${clientId})&limit=500&sort=-CreatedAt`;
  return (await (seen?getCopy(u,seen):ncGet(u))).list||[];
}
const tripSt=b=>TRIP[b.status]?b.status:'quoted';
const depart=b=>String(b.departure_date||'').slice(0,10);
const sold=b=>['advance_paid','confirmed'].includes(tripSt(b));
const due=b=>sold(b)?Math.max(0,(Number(b.sell_price)||0)-(Number(b.deposit)||0)):0;
const tripPill=b=>`<span class="pill ${TRIP[tripSt(b)][1]}">${TRIP[tripSt(b)][0]}</span>`;
// Totals are kept per currency: amounts in different currencies are never added together.
function sumMoney(list,f){ const by={}; list.forEach(b=>{ const c=String(b.currency||cur()).toUpperCase(); by[c]=(by[c]||0)+f(b); }); const e=Object.entries(by).filter(([,v])=>v); return e.length?e.map(([c,v])=>money(v,c)).join(' + '):money(0); }

/* ═════════ From enquiry to travel ═════════ */
// The eight steps every sale goes through. Nothing extra is saved: the step comes from the enquiry's
// status and its trip, so it is always the same as in the Inbox and in Trips.
const STEPS=[
  ['Enquiry','Talk to the customer','Find out where, when and how many people.'],
  ['Plan','Plan the trip','Pick a package, an Umrah package or a fare, or start blank.'],
  ['Quote','Make the quotation','Add the services and set the selling price.'],
  ['Send','Send the quotation','Send the PDF in the chat, then mark it as sent.'],
  ['Accept','Get the answer','The customer has the quotation. Follow up until they say yes or no.'],
  ['Trip','Create the trip','The customer said yes. Create the trip so nothing has to be typed again.'],
  ['Confirm','Confirm with suppliers','Confirm each service in the trip and collect the payment.'],
  ['Travel','Ready to travel','Everything is booked. Share the vouchers and check the balance.'],
].map(([name,title,hint])=>({name,title,hint}));
const DONE=8;
const STEP_OF={new:0,not_reachable:0,first_call:1,quote_sent:4,follow_up_pending:4,follow_up_done:4,negotiating:4,docs_pending:5,payment_pending:5,booking_closed:5,ticket_issued:7,travelled:DONE};
const TRIP_STEP={requested:1,contacted:2,quoted:3,advance_paid:6,confirmed:7,completed:DONE};
let _tFor=null, _tBy=new Map();
function tripsOf(l){
  if(_tFor!==trips){ _tFor=trips; _tBy=new Map(); const add=(k,b)=>k&&(_tBy.get(k)||_tBy.set(k,[]).get(k)).push(b);
    trips.forEach(b=>{ if(Number(b.lead_id)) add('l'+Number(b.lead_id),b); const p=phoneKey(b.client_phone); if(p.length>=8) add('p'+p,b); }); }
  const p=isIg(l)?'':phoneKey(l.Phone); return [...new Set([...(_tBy.get('l'+Number(l.Id))||[]),...(p.length>=8&&_tBy.get('p'+p)||[])])];
}
// → 0-7, 8 when travelled, -1 when lost. A travelled trip counts only for a booked enquiry: a customer
// who comes back starts again.
function stepOf(l){
  const k=statusOf(l), s=statusInfo(k); if(s.outcome==='lost') return -1;
  const base=STEP_OF[k]??(s.outcome==='won'?5:1), won=s.outcome==='won';
  return tripsOf(l).reduce((m,b)=>{ const t=TRIP_STEP[tripSt(b)]; return t===undefined||(t===DONE&&!won)?m:Math.max(m,t); },base);
}
const inFlow=l=>{ const n=stepOf(l); return n>=0&&n<DONE&&(isOpen(l)||n>5||daysSince(l.TravelStatusAt)<=60); };   // an old booking without a trip is history, not work

/* ═════════ Boot ═════════ */
// Phones: the bottom bar's real height (safe area included) for the embedded modules' bottom edge,
// and kb-open while the on-screen keyboard is up (the viewport shrinks well below its tallest).
function watchMobileChrome(){
  const bn=$('bottomNav'), root=document.documentElement;
  const setH=()=>{ if(bn&&bn.offsetHeight) root.style.setProperty('--bn-h',bn.offsetHeight+'px'); };
  if(bn&&window.ResizeObserver) new ResizeObserver(setH).observe(bn);
  setH();
  const vv=window.visualViewport; let tallest=0;
  const kb=()=>{ const h=vv?vv.height:innerHeight; tallest=Math.max(tallest,h); document.body.classList.toggle('kb-open',h<tallest*0.75); };
  (vv||window).addEventListener('resize',kb); addEventListener('orientationchange',()=>{ tallest=0; setTimeout(kb,300); }); kb();
}
async function loadHome(){ try{ HOME=await api(WORKER+'/fazil/home'); homeErr=''; }catch(e){ if(e.code==='fd_not_enabled') return leaveForGood(); HOME=null; homeErr=e.message; throw e; } finally{ redraw(); } }
// Each part is shown as it arrives; nothing waits for the slowest one. → the parts that failed.
async function loadAll(full){
  const put=(k,v,set)=>{ const same=GOT[k]&&JSON.stringify(v[0])===JSON.stringify(v[1]); GOT[k]=true; if(!same){ set(); redraw(); } };
  // First visit on this device: the Worker's saved copy is shown while the live answer is on its way.
  const quick=async(k,load,set,was)=>{ if(GOT[k]) return false; const seen={}; try{ const v=await load(seen); if(GOT[k]) return false; put(k,[was,v],()=>set(v)); return !seen.copy; }catch(e){ return false; } };
  const L=async()=>{ if(await quick('leads',loadLeads,v=>{ leads=v; },leads)) return;
    let at, l; for(let i=0;i<3;i++){ at=Date.now(); l=await (full?loadLeads():loadChanged()); if(!_saving&&_savedAt<at) break; }   // an answer from before a save is asked again
    if(!_saving&&_savedAt<at) put('leads',[leads,l],()=>{ leads=l; }); };
  const T=async()=>{ if(await quick('trips',loadTrips,v=>{ trips=v; },trips)){ tripsErr=''; return; } try{ const t=await loadTrips(); if(tripsErr) GOT.trips=false; tripsErr=''; put('trips',[trips,t],()=>{ trips=t; }); }catch(e){ if(!GOT.trips) tripsErr=e.message||'error'; redraw(); throw e; } };
  // Money and confirmations are worked out from the trips just read, so they are asked for after them.
  const r=await Promise.allSettled([L(),T().finally(()=>loadHome().catch(()=>{}))]);
  if(r[0].status==='fulfilled') saveSnapSoon();
  return ['enquiries','trips'].map((n,i)=>r[i].status==='rejected'?`${n} (${esc(r[i].reason?.message||'error')})`:'').filter(Boolean);
}
// Redraws the page, or waits until the person has finished typing or moving a card.
let _drawT=null;
function redraw(){ buildNav(); clearTimeout(_drawT); if(busy()) _drawT=setTimeout(redraw,2000); else render(); }

/* ── Device copy: the dashboard opens from it at once, then updates. Removed on sign out. ── */
const IDB_NAME='lv-fdesk', IDB_STORE='kv';
function idb(){ return new Promise((res,rej)=>{ try{ const r=indexedDB.open(IDB_NAME,1); r.onupgradeneeded=()=>r.result.createObjectStore(IDB_STORE); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }catch(e){ rej(e); } }); }
async function idbGet(k){ try{ const db=await idb(); return await new Promise(res=>{ const q=db.transaction(IDB_STORE).objectStore(IDB_STORE).get(k); q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null); }); }catch(e){ return null; } }
async function idbSet(k,v){ try{ const db=await idb(); await new Promise(res=>{ const t=db.transaction(IDB_STORE,'readwrite'); t.objectStore(IDB_STORE).put(v,k); t.oncomplete=t.onerror=()=>res(); }); }catch(e){} }
const snapKey=()=>`snap_${clientId}_${myEmail}`;
let _snapT=null;
function saveSnapSoon(){ if(window.LV_IMPERSONATING) return; clearTimeout(_snapT); _snapT=setTimeout(()=>{ if(GOT.leads&&!_saving) idbSet(snapKey(),{v:1,me:FDME,client:clientRecord,leads,trips,GOT,cols:[...leadCols]}); },800); }
const dropSnap=()=>{ clearTimeout(_snapT); return new Promise(ok=>{ try{ const q=indexedDB.deleteDatabase(IDB_NAME); q.onsuccess=q.onerror=q.onblocked=()=>ok(); }catch(e){ ok(); } setTimeout(ok,500); }); };
const failed=bad=>bad.length?`Could not load ${bad.join(', ')}. <button class="btn sm" data-act="retry">Try again</button>`:'';
const toDashboard=()=>location.replace('dashboard.html');
// Not this account's dashboard. ?classic=1: dashboard.html would otherwise send an account whose
// saved choice is still 'fazil-desk' straight back here.
function leaveForGood(){ clearTimeout(_snapT); try{ indexedDB.deleteDatabase(IDB_NAME); }catch(e){} location.replace('dashboard.html?classic=1'); return new Promise(()=>{}); }
async function boot(){
  watchMobileChrome();
  if(!sessionToken) return toDashboard();
  const meP=fetch(`${WORKER}/session/me`,{headers:authH()}).then(async r=>{ const d=await r.json().catch(()=>({})); if(!r.ok||!d.client_id) throw new Error('session'); return d; }), colsP=loadLeadCols().catch(()=>{});
  const okP=api(WORKER+'/fazil/session').catch(e=>({err:e})); meP.catch(()=>{});
  clientId=localStorage.getItem('lv_cid')||'';
  const who=clientId+'|'+myEmail, snap=clientId&&myEmail&&!window.LV_IMPERSONATING?await idbGet(snapKey()):null;
  if(snap?.v===1&&snap.client){ FDME=snap.me||{}; ({client:clientRecord,leads,trips,GOT}=snap); if(!leadCols.size) leadCols=new Set(snap.cols); showApp(); }
  let me;
  try{ me=await meP; }
  catch(e){
    if(navigator.onLine||e.message==='session') return toDashboard();
    if(clientRecord) banner('You are offline. This is the copy saved on this device.'); else $('splash').innerHTML='<div>You are offline. Connect to the internet and reload.</div>';
    window.addEventListener('online',()=>location.reload(),{once:true}); return;
  }
  const ok=await okP; if(ok.err?.code==='fd_not_enabled') return leaveForGood(); if(!ok.err) FDME=ok;
  clientId=String(me.client_id); if(me.email) myEmail=lc(me.email);
  if(who!==clientId+'|'+myEmail){ leads=[]; trips=[]; GOT={}; }                  // the copy was someone else's
  clientRecord=me.client||{};
  localStorage.setItem('lv_cid',clientId); localStorage.setItem('lv_me_email',myEmail);
  if(me.session_token&&!window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(leaveSkin()) return;
  if(_wired){ loadFilters(); applyBrand(); if(!pageOn(page)) go('dashboard'); redraw(); } else showApp();
  await colsP;
  banner(failed(await loadAll(true)));
  cacheModulePages(); preloadInbox();
  setInterval(()=>{ if(document.visibilityState==='visible') refresh(true); },90000);
}
function showApp(){
  loadFilters(); applyBrand(); buildNav(); wire();
  $('splash').classList.add('hidden'); $('app').classList.remove('hidden');
  go(location.hash.slice(1)||'dashboard');
}
// Never redraw under someone who is typing, moving a card, or has a window open.
const busy=()=>FDBoard.dragging()||!!document.querySelector('.modal-bg,.overlay')||(/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&!!document.activeElement.closest('#content'));
// Another dashboard was chosen for the account: back to it.
function leaveSkin(){ if(String(clientRecord?.custom_dashboard||'').trim()===SKIN) return false; toDashboard(); return true; }
let _refreshAt=0;
async function refresh(quiet){
  _refreshAt=Date.now(); if(!quiet) $('btnRefresh').classList.add('busy');
  const bad=await loadAll(!quiet); $('btnRefresh').classList.remove('busy');
  if(!quiet||!bad.length) banner(failed(bad)); if(!quiet) toast(bad.length?'Some information could not be refreshed':'Everything is up to date',bad.length?'err':'');
}
async function refreshAccount(){ try{ const d=await api(`${WORKER}/session/me`); if(String(d.client_id)!==clientId||!d.client) return; clientRecord=d.client; if(leaveSkin()) return; applyBrand(); buildNav(); if(!busy()) render(); }catch(e){} }
function banner(html){ $('loadBanner').innerHTML=html; $('loadBanner').classList.toggle('hidden',!html); }
function applyBrand(){
  const c=clientRecord||{}, name=String(c.client_name||'').trim()||'fazil.ai', logo=String(c.brand_logo_url||c.logo_url||c.quote_logo_url||'').trim();
  $('brand').innerHTML=`${/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="" onerror="this.outerHTML='<div class=mark>F</div>'">`:'<div class="mark">F</div>'}<div><div class="nm">${esc(name)}</div><div class="sub">Fazil Desk</div></div>`;
  document.title=`${name} · Fazil Desk`;
  const nm=staffName(myEmail);
  $('meAv').textContent=initials(nm); $('meName').textContent=nm; $('meRole').textContent=isOwner()?'Owner':seesAll()?'Admin':'Team';
  $('meMenu').innerHTML=`<div class="who"><b>${esc(nm)}</b>${esc(myEmail)}</div>
    ${pageOn('gensettings')?`<button data-page="gensettings">${ic('gear')}Settings</button>`:''}${seesAll()?`<a href="dashboard.html?classic=1">${ic('board')}Full dashboard</a>`:''}
    <button data-act="logout">${ic('out')}Sign out</button>`;
}

// The Inbox, the page used most, loads in its hidden frame once the dashboard is up, so it opens at
// once (Classic does the same, chats.js). Not on phones, Data Saver or a very slow connection.
function preloadInbox(){
  const c=navigator.connection||{}; if(c.saveData||/(^|-)2g$/.test(c.effectiveType||'')||!matchMedia('(min-width:901px)').matches||!pageOn('inbox')) return;
  setTimeout(()=>(window.requestIdleCallback||setTimeout)(()=>{ if(!_frames.chats) addFrame('inbox',{}); },{timeout:5000}),2500);
}
// The module pages this login can open are kept on the device, so they open at once (sw.js).
function cacheModulePages(){
  const pages=[...new Set(Object.keys(MODULES).filter(p=>pageOn(p)&&/fcframe=1/.test(frameSrc(MODULES[p],{}))).map(p=>'/'+frameSrc(MODULES[p],{}).split('?')[0]))];
  const send=()=>navigator.serviceWorker.controller?.postMessage({type:'lv-cache-pages',pages});
  if('serviceWorker' in navigator) setTimeout(()=>navigator.serviceWorker.controller?send():navigator.serviceWorker.addEventListener('controllerchange',send,{once:true}),3000);
}
/* ═════════ Menu and pages ═════════ */
// fcframe=1: served from this device first (sw.js), then updated. Travel Settings are always read live.
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
// Same test as the server (ltLiveAgencyEnabled).
const isTravel=()=>lc(clientRecord?.industry).includes('travel')||yes(clientRecord?.ta_enabled);
//  ta: a travel-agency.html page (one shared frame)   lt: a Travel Settings tab (one shared frame)   src: its own page
const MODULES={
  inbox:      {label:'WhatsApp Inbox',      icon:'chat', src:()=>`chats.html?${qsAuth()}&skin=travel`, frame:'chats', perm:'chats'},
  quotesold:  {label:'Older quotations',    icon:'doc', ta:'itineraries'},      // made before Fazil Desk; opened from Quotations
  pkgtools:   {label:'Older package tools', icon:'box', ta:'packages'},      // import and set-up; opened from Packages
  pkgpro:     {label:'Packages Pro',        icon:'box', ta:'pkgpro', on:c=>yes(c.pkg_pro_enabled)||(!String(c.pkg_pro_enabled||'').trim()&&c.industry==='travel')},
  umrahold:   {label:'Pilgrims and photos', icon:'moon', ta:'umrah'},            // opened from Umrah Packages
  visas:      {label:'Visa',                icon:'pass', ta:'visas'},
  live:       {label:'Live Flights',        icon:'plane', src:()=>`live-travel-agency.html?${qsAuth()}`, perm:'agency', travel:true},
  properties: {label:'Older hotels page',   icon:'bed', ta:'properties'},     // videos and season prices for customers; opened from Hotels & Houseboats
  trips:      {label:'Trips',               icon:'ticket', ta:'bookings'},
  umrahops:   {label:'Umrah & Visa Ops',    icon:'moon', src:()=>`umrah-ops.html?${qsAuth()}&tab=dashboard`, perm:'agency', travel:true, on:c=>yes(c.umrah_ops_enabled)},
  accounts:   {label:'Trip Accounts',       icon:'wallet', src:()=>`travel-accounts.html?${qsAuth()}`, perm:'agency', travel:true},
  travellers: {label:'Travellers',          icon:'people', src:()=>`profiles.html?${qsAuth()}`, perm:'agency', travel:true},
  finance:    {label:'Reports',             icon:'chart', ta:'finance'},
  accounting: {label:'Accounting',          icon:'book', src:()=>`accounting.html?${qsAuth()}`, perm:'accounting', admin:true, on:c=>yes(c.accounting_enabled)||['business_intelligence','marketing_pro'].includes(String(c.plan_tier||'').trim())},
  cars:       {label:'Cars',                icon:'car', ta:'cars'},
  services:   {label:'Other Services',      icon:'list', ta:'services'},
  attestation:{label:'Attestation',         icon:'check', ta:'attestation'},
  campaigns:  {label:'Campaigns',           icon:'horn', src:()=>'broadcast.html?embed=1&fcframe=1&view=campaigns', frame:'bc', ws:'campaigns', perm:'broadcast'},
  autofu:     {label:'Auto Follow-ups',     icon:'drop', src:()=>'broadcast.html?embed=1&fcframe=1&view=followups', frame:'bc', ws:'followups', perm:'broadcast'},
  proposals:  {label:'Proposals',           icon:'doc', src:()=>`proposals.html?${qsAuth()}`},
  calendar:   {label:'Meetings Calendar',   icon:'cal', src:()=>`meetings-calendar.html?${qsAuth()}`},
  gensettings:{label:'Settings',            icon:'gear', src:o=>`dashboard.html?classic=1&setonly=1&page=${encodeURIComponent(o?.sub||'settings')}`, admin:true},
  travelset:  {label:'Travel Settings',     icon:'plane', lt:'fares', admin:true},
  chatstyle:  {label:'Bot Chat Style',      icon:'chat', lt:'chatstyle', admin:true},
  wamenu:     {label:'WhatsApp Menu',       icon:'list', lt:'whatsapp', admin:true},
  tamodules:  {label:'Travel Modules',      icon:'box', ta:'modules', admin:true},
};
const PAGES={
  dashboard:{label:'Home',icon:'home',draw:()=>renderDashboard()}, pipeline:{label:'Enquiries',icon:'board',draw:()=>renderPipeline()}, followups:{label:'Follow-ups',icon:'clock',draw:()=>renderFollowups()},
  // fazil-packages.js, fazil-library.js. package = one package open for changing, not in the menu.
  packages:{label:'Packages',icon:'box',draw:()=>renderPackages(),travel:true,perm:'agency'}, package:{label:'Package',icon:'box',draw:()=>renderPackage(),travel:true,perm:'agency',under:'packages'},
  fares:{label:'Fares',icon:'tag',draw:()=>renderFares(),travel:true,perm:'agency'},                    // fazil-fares.js; seats are counted there, so the two older fare pages are not used
  // fazil-contracts.js. contract = one contract open. money: only for a login that may see costs.
  stays:{label:'Hotels & Houseboats',icon:'bed',draw:()=>renderStays(),travel:true,perm:'agency'}, contracts:{label:'Contracts & Rates',icon:'book',draw:()=>renderCons(),travel:true,perm:'agency',money:true}, contract:{label:'Contract',icon:'book',draw:()=>renderContract(),travel:true,perm:'agency',money:true,under:'contracts'},
  // fazil-quotes.js, fazil-umrah.js. quote and umrahpkg = one open.
  quotes:{label:'Quotations',icon:'doc',draw:()=>renderQuotes(),travel:true,perm:'agency'}, quote:{label:'Quotation',icon:'doc',draw:()=>renderQuote(),travel:true,perm:'agency',under:'quotes'},
  umrah:{label:'Umrah Packages',icon:'moon',draw:()=>renderUmrah(),travel:true,perm:'agency'}, umrahpkg:{label:'Umrah package',icon:'moon',draw:()=>renderUmrahOne(),travel:true,perm:'agency',under:'umrah'},
  documents:{label:'Documents',icon:'doc',draw:()=>renderDocuments(),travel:true,perm:'agency'}, policies:{label:'Policies',icon:'list',draw:()=>renderPolicies(),travel:true,perm:'agency'},
};
const NAV=[
  ['', ['dashboard','inbox','pipeline','followups']],
  ['Sell', ['quotes','packages','pkgpro','umrah','fares','visas','live']],
  ['Suppliers', ['stays','contracts']],
  ['Operations', ['trips','umrahops','accounts','travellers','finance','accounting']],
  ['Library', ['documents','policies']],
  ['More', ['campaigns','autofu','cars','services','attestation','proposals','calendar']],
  ['Settings', ['gensettings','travelset','chatstyle','wamenu','tamodules']],
];
const SETTINGS=NAV.at(-1)[1];
const infoOf=p=>Object.hasOwn(MODULES,p)?MODULES[p]:Object.hasOwn(PAGES,p)?PAGES[p]:null;
function pageOn(p){
  const m=infoOf(p); if(!m) return false;
  if(m.admin&&!seesAll()||m.money&&!FDME.sees_money) return false;
  if((m.ta||m.lt||m.travel)&&!isTravel()) return false;
  if(m.on&&!m.on(clientRecord||{})) return false;
  const perm=m.ta||m.lt?'agency':m.perm; return !perm||hasModule(perm);
}
function navCount(p){
  if(p==='pipeline') return leads.filter(l=>statusOf(l)==='new').length||'';
  if(p==='followups') return leads.filter(l=>['over','today'].includes(fuState(l))).length||'';
  if(p==='trips') return trips.filter(b=>tripSt(b)==='requested').length||'';
  return '';
}
const NOTE={pipeline:'new',followups:'due',trips:'new requests'};
function buildNav(){
  const f=document.activeElement?.closest?.('#sideNav')&&document.activeElement.dataset.page;
  const at=PAGES[page]?.under||({pkgtools:'packages',properties:'stays',quotesold:'quotes',umrahold:'umrah'}[page]||page);
  $('sideNav').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    return (g?`<h2>${esc(g)}</h2>`:'')+on.map(p=>{ const i=infoOf(p), n=navCount(p); return `<button data-page="${p}" title="${esc(i.label)}" class="${p===at?'active':''}" ${p===at?'aria-current="page"':''}>${ic(i.icon)}<span class="lb">${esc(i.label)}</span><span class="cnt" ${n?`aria-label="${n} ${NOTE[p]}"`:''}>${n}</span></button>`; }).join(''); }).join('');
  if(f) $('sideNav').querySelector(`[data-page="${f}"]`)?.focus();
  $('bottomNav').innerHTML=[['dashboard','Home'],['inbox','Inbox'],['pipeline','Enquiries'],['trips','Trips']].filter(([p])=>pageOn(p)).map(([p,t])=>`<button data-page="${p}" class="${p===page?'active':''}">${ic(infoOf(p).icon)}${t}</button>`).join('')+`<button data-act="more">${ic('list')}More</button>`;
}
function go(p,o={}){
  if(!pageOn(p)) p='dashboard';
  if(page==='package'&&p!=='package'&&!pkLeave()||page==='contract'&&p!=='contract'&&!ctLeave()||page==='quote'&&p!=='quote'&&!QT.leave()||page==='umrahpkg'&&p!=='umrahpkg'&&!UM.leave()) return;
  if(p==='packages'&&o.action==='new') return openPackage(0);
  if(p==='quotes'&&o.action==='new') return openQuote(0,{lead:o.lead});
  if(p==='umrah'&&o.action==='new') return openUmrah(0);
  if(p==='stays'&&o.action==='new'){ go('stays'); return stayForm(0); }
  if(p==='contracts'&&o.action==='new') return openContract(0);
  if(p==='fares'&&o.action==='new'){ go('fares'); return fareForm(); }
  const was=page, mod=MODULES[p]; page=p; closePops(); if(p==='packages'&&was!==p&&PKGS) loadPackages(); if(p==='fares'&&was!==p&&FARES) loadFares(); if(p==='stays'&&was!==p&&STAYS) loadStays(); if(p==='contracts'&&was!==p&&CONS) loadCons(); if(p==='quotes'&&was!==p&&QUOTES) loadQuotes(); if(p==='umrah'&&was!==p&&UMS) loadUmrah();
  if(was!==p&&SETTINGS.includes(was)) refreshAccount();                         // name, team or modules may have changed
  else if(was!==p&&MODULES[was]&&!mod&&Date.now()-_refreshAt>15000) refresh(true);  // a chat, trip or payment may have
  $('content').classList.toggle('framed',!!mod); $('content').classList.toggle('fit',p==='pipeline'); $('content').scrollTop=0;
  document.querySelectorAll('.page').forEach(s=>s.classList.toggle('active',s.id===(mod?'page-frame':'page-'+p)));
  mod?showModule(p,o):PAGES[p].draw();
  buildNav(); history.replaceState(null,'','#'+(PAGES[p]?.under||p));
}
function render(){ if(!MODULES[page]) PAGES[page].draw(); }

/* ── Existing pages inside the skin ── */
const _frames={}, _ready={}, _pending={};
const frameKey=p=>{ const m=MODULES[p]; return m.ta?'ta':m.lt?'lt':m.frame||p; };
function frameSrc(m,o){
  if(m.lt) return `live-travel-agency.html?${qsAuth().replace('&fcframe=1','')}&only=settings&tab=${m.lt}`;
  if(m.ta) return `travel-agency.html?${qsAuth()}&shell=travel&tab=${m.ta}${o.action==='new'?'&action=new':''}${o.open?'&open='+encodeURIComponent(JSON.stringify(o.open)):''}`;
  return m.src(o);
}
function addFrame(p,o){
  const m=MODULES[p], key=frameKey(p), f=_frames[key]=document.createElement('iframe');
  f.dataset.key=key; f.title=m.label; f.setAttribute('allow','clipboard-write; microphone; camera; geolocation'); _ready[key]=false;
  f.src=frameSrc(m,o); f.onload=()=>{ if(key!=='chats') frameReady(key); watchFrame(f); };
  $('frames').appendChild(f); return f;
}
function showModule(p,o){
  const m=MODULES[p], key=frameKey(p), fresh=!_frames[key], f=_frames[key]||addFrame(p,o);
  Object.values(_frames).forEach(x=>{ if(x!==f&&x.dataset.stale&&x.classList.contains('on')) reloadFrame(x); x.classList.toggle('on',x===f); });
  if(!fresh&&m.ta) tell(key,{type:'ta:goto',page:m.ta,...(o.action?{action:o.action}:{}),...(o.open?{open:o.open}:{})});
  if(!fresh&&m.lt) tell(key,{type:'lt:goto',tab:m.lt});
  if(!fresh&&m.ws) tell(key,{source:'lv-dash',type:'workspace',ws:m.ws});
  if(!fresh&&p==='gensettings'&&o.sub) tell(key,{type:'set:goto',page:o.sub});
  if(key==='chats'&&o.leadId) tell('chats',{source:'lv-dashboard',leadId:o.leadId});
}
// Kept pages and data (sw.js) that turned out to be older than the server's: that module updates by
// itself, but never while someone is working in it (same as travel-skin.js).
function frameUpdated(path){
  Object.values(_frames).forEach(f=>{ if(new URL(f.src,location.href).pathname.endsWith(path)&&f.dataset.key!=='chats'){ if(f.classList.contains('on')) f.dataset.stale='1'; else reloadFrame(f); } });
}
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
function reloadFrame(f){ delete f.dataset.stale; _ready[f.dataset.key]=false; f.src=f.src; }
navigator.serviceWorker?.addEventListener('message',e=>{ const d=e.data||{}; if(d.type==='lv-data-changed') dataChanged(d.frame); else if(d.type==='lv-update'&&d.page&&d.page!=='/fazil-desk.html') frameUpdated(d.page); });
function frameReady(key){ _ready[key]=true; const m=_pending[key]; delete _pending[key]; if(m) tell(key,m); }
function tell(key,msg){ const f=_frames[key]; if(!f) return; if(!_ready[key]){ _pending[key]=msg; return; } try{ f.contentWindow.postMessage(msg,location.protocol==='file:'?'*':location.origin); }catch(e){} }
// Page names the embedded pages use (travel-view.js, dashboard.html) → this skin's.
const TV_TO={tvlive:'live',tvumrahops:'umrahops',tvumrahfin:'umrahops',tvquotes:'quotes',tvaccounts:'accounts',tvtrips:'trips',tvpackages:'packages',tvpkgpro:'pkgpro',tvvisa:'visas',tvumrah:'umrah',tvfinance:'finance',tvmodules:'tamodules'};
window.addEventListener('message',e=>{
  if(location.protocol!=='file:'&&e.origin!==location.origin) return;
  if(!Object.values(_frames).some(f=>f.contentWindow===e.source)) return;
  const d=e.data||{};
  if(d.source==='lv-chats'){
    if(d.type==='ready') frameReady('chats'); else if(d.type==='openLead') openLeadAnywhere(d.leadId); else if(d.type==='home') go('dashboard'); else if(d.type==='menu') openMore();
    else if(d.type==='channels') go('gensettings',{sub:'channels'});
    else if(d.type==='lead_patch'){ const l=findLead(d.leadId); if(l&&d.patch){ Object.assign(l,d.patch); buildNav(); } }
  }
  else if(d.type==='ta:openLead'||d.type==='pc:openLead') openLeadAnywhere(d.leadId);
  else if(d.type==='pc:openChat') openChat(d.leadId);
  else if(d.type==='ta:openLeadCategory') go('pipeline');
  else if(d.type==='ta:openProfile') go('travellers');
  else if(d.type==='ta:navigate'&&TV_TO[d.page]) pageOn(TV_TO[d.page])?go(TV_TO[d.page]):toast('This module is not switched on for you','err');
  else if(d.type==='tpp:settings'){ clientRecord.pkg_pro_enabled=d.enabled?'Yes':'No'; buildNav(); }
  else if(d.type==='uo:settings'){ clientRecord.umrah_ops_enabled=d.enabled?'Yes':'No'; buildNav(); }
  else if(d.type==='set:navigate') openClassic(d.page);
});
// A page of the classic dashboard asked for by an embedded page: ours when there is one.
function openClassic(p){
  const own={home:'dashboard',leads:'pipeline',chats:'inbox',broadcast:'campaigns',accounting:'accounting',proposals:'proposals',profiles:'travellers',meetingscalendar:'calendar',agency:'trips'}[p];
  if(p==='logout') return logout();
  if(own&&pageOn(own)) return go(own);
  location.href='dashboard.html?classic=1&page='+encodeURIComponent(p||'home');
}
const logout=async()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); localStorage.removeItem('lv_skin_page'); await dropSnap(); Object.keys(localStorage).filter(k=>k.startsWith('fdesk_draft')).forEach(k=>localStorage.removeItem(k)); location.href='dashboard.html?logout=1'; };
async function openLeadAnywhere(id){ if(!findLead(id)) await refresh(true); findLead(id)?openLead(id):toast('Not found. It may belong to another teammate.','err'); }
// The customer's chat in the Inbox; WhatsApp itself when this login has no Inbox.
function openChat(leadId,phone){
  const l=findLead(leadId), n=waNum(phone||l?.Phone);
  if(leadId&&pageOn('inbox')){ closeOverlays(); return go('inbox',{leadId:l?.Id||leadId}); }
  if(n) return window.open('https://wa.me/'+n,'_blank','noopener');
  toast('No chat or phone number for this customer','err');
}

/* ── Clicks ── */
const ACTIONS={
  logout, more:()=>openMore(), retry:()=>refresh(), lead:d=>openLead(d.id), chat:d=>openChat(d.id,d.phone), fu:d=>followUpForm(d.id), fuDone:d=>followUpDone(d.id), move:d=>moveMenu(d.id),
  step:d=>{ Object.assign(PF,{q:'',owner:'',when:'',dest:'',step:d.s}); saveFilters(); go('pipeline'); }, clear:()=>{ Object.assign(PF,{q:'',owner:'',when:'',dest:'',step:''}); saveFilters(); render(); },
  col:d=>{ _cols[d.k]=d.open==='1'?'shut':'open'; localStorage.setItem('fdesk_cols_'+clientId,JSON.stringify(_cols)); render(); document.querySelector(`.col[data-col="${CSS.escape(d.k)}"] .col-h`)?.focus(); },
  newLead:()=>newLeadForm(), trip:d=>{ closeOverlays(); go('trips',{open:{id:d.id}}); },
  newTrip:d=>{ const l=findLead(d.id); closeOverlays(); go('trips',{open:l?{name:leadName(l),phone:isIg(l)?'':String(l.Phone||'')}:undefined,action:l?undefined:'new'}); },
  newQuote:d=>{ closeOverlays(); go('quotes',{action:'new',lead:d.id}); },
  add:d=>{ closeOverlays(); go(d.p,{action:'new'}); }, talked:d=>setStatus(d.id,'first_call').then(ok=>ok&&openLead(d.id)), filters:()=>$('page-pipeline').querySelector('.filters').classList.toggle('open',_fOpen=!_fOpen),
  sent:d=>setStatus(d.id,'quote_sent').then(ok=>ok&&openLead(d.id)),
};
Object.assign(ACTIONS,LB_ACTIONS,PK_ACTIONS,FA_ACTIONS,SY_ACTIONS,CT_ACTIONS,QT_ACTIONS,UM_ACTIONS);
let _wired=false;
function wire(){
  if(_wired) return; _wired=true;
  $('findIc').innerHTML=ic('find'); $('btnRefresh').innerHTML=ic('redo'); $('btnNew').innerHTML=ic('plus')+'<span class="lb2">New</span>'; $('navFold').innerHTML=ic('fold')+'<span class="lb">Hide menu names</span>';
  document.addEventListener('click',e=>{
    const t=e.target, pop=(btn,menu)=>{ const open=$(menu).classList.contains('hidden'); closePops(); $(menu).classList.toggle('hidden',!open); $(btn).setAttribute('aria-expanded',open); if(open&&e.detail===0) $(menu).querySelector('button,a')?.focus(); };
    if(t.closest('#meBtn')) return pop('meBtn','meMenu');
    if(t.closest('#btnNew')){ buildNew(); return pop('btnNew','newMenu'); }
    if(!t.closest('.find')) closePops();
    const pg=t.closest('[data-page]'); if(pg){ closeOverlays(); return go(pg.dataset.page); }
    const a=t.closest('[data-act]'); if(!a||a.disabled) return;
    if(a.tagName!=='BUTTON'&&t.closest('a,select,input,label')) return;   // a card's own controls
    if(a.closest('.pop')) closePops();
    ACTIONS[a.dataset.act]?.(a.dataset,a);
  });
  const mini=on=>{ document.body.classList.toggle('nav-mini',on); localStorage.setItem('fdesk_nav_mini',on?'1':''); };
  mini(!!localStorage.getItem('fdesk_nav_mini')); $('navFold').onclick=()=>mini(!document.body.classList.contains('nav-mini'));
  $('btnRefresh').onclick=()=>{ refresh(); ({packages:loadPackages,documents:loadDocs,policies:loadPolicies,fares:loadFares,stays:loadStays,contracts:loadCons,quotes:loadQuotes,umrah:loadUmrah,dashboard:()=>{ if(FARES) loadFares(); if(CONS) loadCons(); }})[page]?.(); };
  $('page-package').addEventListener('input',pkInput);
  const s=$('topSearch'); s.oninput=()=>findAll(s.value); s.onfocus=()=>{ if(s.value) findAll(s.value); };
  document.querySelector('.find').onkeydown=e=>{
    const all=[...$('findBox').querySelectorAll('button')], i=all.indexOf(document.activeElement);
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); (all[i+(e.key==='ArrowDown'?1:-1)]||s).focus(); }
    else if(e.key==='Enter'&&e.target===s&&lc(s.value)){ Object.assign(PF,{q:s.value.trim(),owner:'',when:'',dest:'',step:''}); s.value=''; saveFilters(); go('pipeline'); }
  };
  document.addEventListener('keydown',e=>{ if(e.key==='Escape'){ if(document.querySelector('.pop:not(.hidden)')) closePops(); else closeTop(); } if(e.key==='Tab') keepFocus(e); });
  window.addEventListener('beforeunload',e=>{ if(PK?.dirty||CT?.dirty||QT.x?.dirty||UM.x?.dirty||[...document.querySelectorAll('.modal-bg')].some(m=>m._dirty?.())) e.preventDefault(); });
}
function closePops(){ document.querySelectorAll('.pop').forEach(p=>p.classList.add('hidden')); ['btnNew','meBtn'].forEach(b=>$(b).setAttribute('aria-expanded','false')); }
function buildNew(){
  const add=(p,label,icon)=>pageOn(p)?`<button data-act="add" data-p="${p}">${ic(icon)}${label}</button>`:'';
  $('newMenu').innerHTML=`<button data-act="newLead">${ic('people')}Enquiry</button>${add('quotes','Quotation','doc')}${add('trips','Trip','ticket')}${add('packages','Package','box')}${add('umrah','Umrah package','moon')}${add('fares','Fare','tag')}${add('stays','Hotel','bed')}${canContract()?add('contracts','Contract','book'):''}`;
}
const matches=(l,q)=>{ const d=digits(q); return lc(leadName(l)).includes(q)||(d.length>2&&digits(l.Phone).includes(d))||lc(tripLine(tripOf(l))).includes(q); };
function findAll(v){
  const q=lc(v), box=$('findBox'); box.classList.toggle('hidden',!q); if(!q) return;
  const d=digits(q), L=leads.filter(l=>matches(l,q)), T=pageOn('trips')?trips.filter(b=>lc([b.client_name,b.package_name,b.destination].join(' ')).includes(q)||(d.length>2&&digits(b.client_phone).includes(d))):[];
  if(pageOn('quotes')&&!QUOTES&&!qtErr) loadQuotes().then(()=>{ if($('topSearch').value===v&&!box.classList.contains('hidden')) findAll(v); });
  const Q=pageOn('quotes')?(QUOTES||[]).filter(x=>lc([x.ref,x.name,x.title,x.destination].join(' ')).includes(q)||(d.length>2&&digits(x.phone).includes(d))):[];
  const grp=(t,n,x)=>n?`<h4>${t}</h4>${x}`:'';
  box.innerHTML=grp('Enquiries',L.length,L.slice(0,6).map(l=>`<button data-act="lead" data-id="${l.Id}">${ic('people')}<span><b>${esc(leadName(l))}</b><span class="muted small">${esc([leadPhone(l),statusInfo(statusOf(l)).label].join(' · '))}</span></span></button>`).join('')+(L.length>6?`<div class="none">${L.length-6} more. Press Enter to see all.</div>`:''))
    +grp('Trips',T.length,T.slice(0,6).map(b=>`<button data-act="trip" data-id="${Number(b.Id)}">${ic('ticket')}<span><b>${esc(b.client_name||'Customer')}</b><span class="muted small">${esc([b.package_name||b.destination,fmtDate(depart(b))].filter(Boolean).join(' · '))}</span></span></button>`).join(''))
    +grp('Quotations',Q.length,Q.slice(0,6).map(x=>`<button data-act="qtOpen" data-id="${x.id}">${ic('doc')}<span><b>${esc(x.ref)}, ${esc(x.name)}</b><span class="muted small">${esc([x.title||x.destination,money(x.totals.all.sell,x.currency)].filter(Boolean).join(' · '))}</span></span></button>`).join(''))
    ||`<div class="none">${GOT.leads?'Nothing found. Try the last digits of the phone number.':'Still loading…'}</div>`;
}
function openMore(){
  modal({title:'All pages',foot:'',body:`<div id="moreSheet">${NAV.map(([g,items])=>{ const on=items.filter(pageOn); return on.length?`<h3 style="margin:12px 0 8px">${esc(g||'Daily work')}</h3><div class="mgrid">${on.map(p=>`<button data-page="${p}">${ic(infoOf(p).icon)}${esc(infoOf(p).label)}</button>`).join('')}</div>`:''; }).join('')}<h3 style="margin:14px 0 8px">Your account</h3><div class="mgrid"><button data-act="retry">${ic('redo')}Refresh</button><button data-act="logout">${ic('out')}Sign out</button></div></div>`});
}

/* ═════════ Windows and side panel ═════════ */
// Focus goes into what was opened and back to where it was when it closes.
function show(el,inside){ const from=document.activeElement; el._back=()=>{ if(from?.isConnected) from.focus({preventScroll:true}); }; document.body.appendChild(el); (el.querySelector(inside)||el.querySelector('button'))?.focus({preventScroll:true}); return el; }
function shut(el,force){ if(!el) return; if(!force&&el._dirty?.()&&!confirm('Leave without saving what you typed?')) return false; el.remove(); el._back?.(); return true; }
function keepFocus(e){
  const el=[...document.querySelectorAll('.overlay,.modal-bg')].pop(); if(!el) return;
  const all=[...el.querySelectorAll('button,a[href],input,select,textarea')].filter(x=>!x.disabled&&x.offsetParent!==null); if(!all.length) return;
  const a=all[0], z=all.at(-1); if(!el.contains(document.activeElement)||(e.shiftKey&&document.activeElement===a)||(!e.shiftKey&&document.activeElement===z)){ e.preventDefault(); (e.shiftKey?z:a).focus(); }
}
const closeOverlays=()=>document.querySelectorAll('.overlay,.modal-bg').forEach(x=>x.remove());
const closeTop=()=>shut([...document.querySelectorAll('.overlay,.modal-bg')].pop());
const closeX='<button class="x" data-close aria-label="Close">'+ic('x')+'</button>';
function modal({title,body,foot,focus}){
  const bg=document.createElement('div'); bg.className='modal-bg';
  bg.innerHTML=`<div class="modal" role="dialog" aria-modal="true" aria-label="${title}"><div class="modal-h"><h2>${title}</h2>${closeX}</div><div class="modal-b">${body}</div>${foot===''?'':`<div class="modal-f">${foot||'<button class="btn" data-close>Close</button>'}</div>`}</div>`;
  let down=null; bg.addEventListener('pointerdown',e=>down=e.target);          // letting go outside after selecting text must not close it
  bg.addEventListener('click',e=>{ if((e.target===bg&&down===bg)||e.target.closest('[data-close]')) shut(bg); });
  return show(bg,focus||'.modal-b :is(input,select,textarea,button)');
}
function drawer(title,sub,body,actions=''){
  const old=document.querySelector('.overlay'), at=old?.querySelector('.drawer-b').scrollTop||0; closeOverlays();
  const o=document.createElement('div'); o.className='overlay';
  o.innerHTML=`<div class="drawer" role="dialog" aria-modal="true" aria-label="${title}" ${old?'style="animation:none"':''}><div class="drawer-h"><div><h2>${title}</h2><div class="muted small">${sub||''}</div></div>${actions}${closeX}</div><div class="drawer-b">${body}</div></div>`;
  if(old) o.style.animation='none';
  o.addEventListener('click',e=>{ if(e.target===o||e.target.closest('[data-close]')) shut(o); });
  show(o,'.x'); if(old) o._back=old._back; o.querySelector('.drawer-b').scrollTop=at; return o;
}
/* A form: fields → onSave(values). Mistakes are shown beside the field; onSave may throw {field, message}.
   top: HTML above the fields. A field with more:true goes under "More details"; list: names to choose from.
   draft: a name under which what was typed is kept on this device until it is saved. */
function formModal({title,fields,values={},saveLabel='Save',onSave,note,draft,top='',again}){
  const key=draft&&`fdesk_draft_${draft}_${clientId}_${myEmail}`, kept=key?parseJSON(localStorage.getItem(key),null):null, v0={...values,...kept};
  const fld=f=>{
    const v=v0[f.k]??'', id='f_'+f.k, a=`id="${id}" data-k="${f.k}" aria-describedby="${id}_e"`;
    const input=f.type==='select'?`<select ${a}>${f.blank!==false?`<option value="">${esc(f.blank||'Choose')}</option>`:''}${f.options.map(o=>{ const [val,lab]=Array.isArray(o)?o:[o,o]; return `<option value="${esc(val)}" ${String(val)===String(v)?'selected':''}>${esc(lab)}</option>`; }).join('')}</select>`
      :f.type==='textarea'?`<textarea ${a} rows="5" placeholder="${esc(f.ph||'')}">${esc(v)}</textarea>`:`<input ${a} type="${f.type||'text'}" value="${esc(v)}" placeholder="${esc(f.ph||'')}" ${f.type==='number'?`min="0" step="${f.step||1}" inputmode="${f.step?'decimal':'numeric'}"`:''} ${f.list?`list="${id}_l"`:''} autocomplete="off">${f.list?`<datalist id="${id}_l">${f.list.map(o=>`<option value="${esc(o)}">`).join('')}</datalist>`:''}`;
    return `<div class="field ${f.span?'span':''}" data-f="${f.k}"><label for="${id}">${esc(f.label)}${f.req?' <span class="req" aria-hidden="true">*</span>':''}</label>${input}${f.hint?`<div class="hint">${esc(f.hint)}</div>`:''}<div class="er" id="${id}_e"></div></div>`;
  };
  const m=modal({title,body:`${note?`<p class="muted">${note}</p>`:''}${kept?'<div class="notice">This is your unfinished draft.<button class="btn sm" data-fresh>Start again</button></div>':''}${top}<div class="g2">${fields.filter(f=>!f.more).map(fld).join('')}</div>${fields.some(f=>f.more)?`<details><summary>More details</summary><div class="g2" style="margin-top:12px">${fields.filter(f=>f.more).map(fld).join('')}</div></details>`:''}<div class="er" data-err role="alert" style="color:var(--red)"></div>`,
    foot:`<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>${esc(saveLabel)}</button>`,focus:'[data-k]'});
  const read=()=>Object.fromEntries([...m.querySelectorAll('[data-k]')].map(x=>[x.dataset.k,x.value.trim()])), start=JSON.stringify(read()), btn=m.querySelector('[data-save]');
  const bad=(k,html)=>{ const f=k&&m.querySelector(`[data-f="${k}"]`); if(!f){ m.querySelector('[data-err]').innerHTML=html; return; } f.classList.add('bad'); f.closest('details')?.setAttribute('open',''); f.querySelector('.er').innerHTML=html; f.querySelector('[data-k]').setAttribute('aria-invalid','true'); };
  const clear=()=>{ m.querySelectorAll('.bad').forEach(x=>x.classList.remove('bad')); m.querySelectorAll('.er').forEach(x=>x.innerHTML=''); m.querySelectorAll('[aria-invalid]').forEach(x=>x.removeAttribute('aria-invalid')); };
  let saved=false; m._dirty=()=>!saved&&!key&&(m._more||JSON.stringify(read())!==start);     // a draft is kept, so there is nothing to lose
  m.addEventListener('input',()=>{ if(key) localStorage.setItem(key,JSON.stringify(read())); });
  const fresh=m.querySelector('[data-fresh]'); if(fresh) fresh.onclick=()=>{ localStorage.removeItem(key); shut(m,true); again?again():formModal({title,fields,values,saveLabel,onSave,note,draft,top}); };
  const save=async()=>{
    if(btn.disabled) return; clear(); const v=read(), miss=fields.filter(f=>f.req&&!v[f.k]);
    if(miss.length){ miss.forEach(f=>bad(f.k,`Please fill in: ${esc(f.label)}`)); m.querySelector('.bad [data-k]').focus(); return; }
    btn.disabled=true; btn.textContent='Saving…';
    try{ const after=await onSave(v); saved=true; if(key) localStorage.removeItem(key); shut(m,true); if(typeof after==='function') after(); }
    catch(e){ bad(e.field,(e.html||esc(e.message))); btn.disabled=false; btn.textContent=saveLabel; m.querySelector('.bad [data-k]')?.focus(); }
  };
  btn.onclick=save; m.addEventListener('keydown',e=>{ if(e.key==='Enter'&&e.target.tagName==='INPUT'){ e.preventDefault(); save(); } });
  return m;
}
// → the page's element, or null when nothing changed: a refresh then leaves the page as it is.
function draw(id,html){ const el=$('page-'+id); if(el._html===html) return null; el._html=html; el.innerHTML=html; return el; }
const head=(title,sub,actions='')=>`<div class="phead"><div><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div><div class="grow"></div>${actions}</div>`;
const wait='<span class="sk" style="width:70px;height:28px"></span>', lines=n=>'<div class="li"><span class="sk" style="flex:1"></span></div>'.repeat(n);
const emptyBox=(t,x,btn='')=>`<div class="empty"><b>${t}</b>${x}${btn?`<div>${btn}</div>`:''}</div>`;
const pill=(c,t)=>`<span class="pill ${c}">${t}</span>`;
const stPill=l=>{ const s=statusInfo(statusOf(l)); return `<span class="pill gray" style="color:${s.c};background:color-mix(in srgb,${s.c} 10%,#fff)">${esc(s.label)}</span>`; };

/* ═════════ Home ═════════ */
const kpi=(l,v,s,c,act)=>`<${act?'button':'div'} class="kpi" style="--k:${c}" ${act||''}><span class="l"><i></i>${l}</span><span class="v ${String(v).length>13&&!String(v).includes('<')?'long':''}">${v}</span>${s?`<span class="s">${s}</span>`:''}</${act?'button':'div'}>`;
const sums=o=>Object.entries(o||{}).map(([c,v])=>money(v,c)).join(' + ')||money(0);
const plural=(n,a,b=a+'s')=>`${n} ${n===1?a:b}`;
function renderDashboard(){
  const t=todayStr(), h=new Date().getHours(), T=pageOn('trips'), open=leads.filter(isOpen), n=v=>GOT.leads?v:wait, tn=v=>tripsErr?'—':GOT.trips?v:wait;
  const fresh=leads.filter(l=>localDay(l.Date||l.CreatedAt)===t).length, needs=open.filter(l=>waitingReply(l)||withTeam(l)).sort((a,b)=>String(b.LastCustomerMsgAt||b.LastMsgAt||'').localeCompare(String(a.LastCustomerMsgAt||a.LastMsgAt||'')));
  const reply=open.filter(waitingReply).length, fu=leads.filter(l=>['over','today'].includes(fuState(l))), late=fu.filter(l=>fuState(l)==='over').length;
  const soon=trips.filter(b=>sold(b)&&depart(b)>=t&&depart(b)<=addDays(t,14)).sort((a,b)=>depart(a).localeCompare(depart(b))), owe=trips.filter(b=>due(b)>0), req=trips.filter(b=>tripSt(b)==='requested').length;
  const by=Array(8).fill(0); leads.forEach(l=>{ if(inFlow(l)) by[stepOf(l)]++; });
  const M=HOME?.money, W=HOME?.quotes, C=HOME?.to_confirm, first=staffName(myEmail).split(' ')[0];
  const task=(x,label,act,c='amber')=>x?`<button class="li" ${act}><div class="t"><b>${label}</b></div><span class="big" style="color:var(--${c})">${x}</span></button>`:'';
  const tasks=[task(late,'Follow-ups that are late','data-page="followups"','red'),task(fu.length-late,'Follow-ups due today','data-page="followups"'),task(req,'New trip requests','data-page="trips"','blue'),
    ...(T&&C?[task(C.hotel,'Hotel bookings to confirm','data-page="trips"'),task(C.houseboat,'Houseboat bookings to confirm','data-page="trips"'),task(C.other,'Other services to confirm','data-page="trips"')]:[]),
    pageOn('quotes')?task(W?.ending,'Quotations that end in 2 days','data-act="qtShow" data-s="late"'):'', task(faToday(),'Fares that end today','data-page="fares"'), task(M?.overdue_bills,'Supplier payments that are late','data-page="accounts"','red')].join('');
  draw('dashboard',`
    ${head(`${h<12?'Good morning':h<17?'Good afternoon':'Good evening'}, ${esc(first)}`,esc(new Date().toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long'})))}
    ${!isTravel()?`<div class="notice">The travel pages are not switched on for this account. ${seesAll()?'Switch on Travel Agency in Settings, Modules.':'Ask the account owner to switch them on.'}</div>`:yes(clientRecord?.bot_reply_disabled)&&seesAll()?'<div class="notice">Bot replies are switched off, so customers only hear from your team.<button class="btn sm" data-page="gensettings">Open settings</button></div>':''}
    <div class="card"><div class="card-h"><h2>From enquiry to travel</h2><span class="muted small">Tap a step to see its customers</span></div>
      <ol class="flow">${STEPS.map((s,i)=>`<li class="${by[i]?'has':''}"><button data-act="step" data-s="${i}" aria-label="${s.name}: ${by[i]} customers"><span class="dot">${GOT.leads?by[i]:'…'}</span>${s.name}</button></li>`).join('')}</ol></div>
    <div class="kpis">
      ${kpi('New enquiries',n(fresh),'today','var(--blue)','data-page="pipeline"')}
      ${kpi('Waiting for reply',n(reply),'customers wrote last','var(--coral)',pageOn('inbox')?'data-page="inbox"':'')}
      ${pageOn('quotes')?kpi('Quotes awaiting reply',W?W.waiting:homeErr?'—':wait,'sent, no answer yet','var(--violet)','data-act="qtShow" data-s="wait"'):''}
      ${T?kpi('Departing in 14 days',tn(soon.length),'confirmed trips','var(--accent)','data-page="trips"'):''}
      ${M?kpi('Confirmed sales',sums(M.sales),`${plural(M.trips,'trip')} this month`,'var(--green)','data-page="trips"')+kpi('Margin',sums(M.margin),M.no_cost?`${plural(M.no_cost,'trip')} without a cost left out`:'this month','var(--sun)','data-page="accounts"'):''}
      ${T?kpi('Balance to collect',tn(sumMoney(owe,due)),plural(owe.length,'trip'),'var(--red)','data-page="trips"'):''}
      ${M?kpi('Supplier dues',sums(M.supplier_due),M.overdue_bills?`${plural(M.overdue_bills,'bill')} late`:'nothing late','var(--amber)','data-page="accounts"'):''}</div>
    ${homeErr?`<div class="notice">Sales, supplier and confirmation figures could not be loaded. <button class="btn sm" data-act="retry">Try again</button></div>`:''}
    <div class="row"><div class="card"><div class="card-h"><h2>Needs action today</h2></div>${tasks||(GOT.leads?emptyBox('All done','Nothing is waiting for you right now.'):lines(3))}</div>
      <div class="card"><div class="card-h"><h2>Customers to answer</h2>${needs.length?`<span class="muted small">${needs.length}</span>`:''}</div>${needs.slice(0,6).map(l=>personRow(l,withTeam(l)?pill('violet','With your team'):pill('amber','Reply'))).join('')||(GOT.leads?emptyBox('No one is waiting','New WhatsApp messages show here.'):lines(3))}</div></div>
    ${contractCard()}${fareCard()}
    ${T?`<div class="card"><div class="card-h"><h2>Next departures</h2><button class="btn sm" data-page="trips">All trips</button></div>${tripsErr?`<div class="empty">Trips could not be loaded: ${esc(tripsErr)}</div>`:soon.slice(0,6).map(tripRow).join('')||(GOT.trips?emptyBox('No confirmed departures in the next 14 days','Trips show here once they are confirmed or an advance is paid.'):lines(2))}</div>`:''}`);
}
const personRow=(l,x='')=>`<div class="li"><button class="t" style="text-align:left" data-act="lead" data-id="${l.Id}"><b>${esc(leadName(l))}</b><span>${esc(tripLine(tripOf(l))||leadPhone(l))}</span></button>${x}<button class="icon-btn" data-act="chat" data-id="${l.Id}" title="Chat" aria-label="Chat with ${esc(leadName(l))}">${ic('chat')}</button></div>`;
const tripRow=b=>`<button class="li" data-act="trip" data-id="${Number(b.Id)}"><div class="t"><b>${esc(b.client_name||'Customer')}</b><span>${esc([b.package_name||b.destination,fmtDate(depart(b)),plural(Number(b.pax)||1,'person','people')].filter(Boolean).join(' · '))}</span></div>${due(b)?pill('red',`${money(due(b),b.currency)} due`):''}${tripPill(b)}</button>`;

/* ═════════ Enquiries: the board ═════════ */
const fKey=()=>`fdesk_filters_${clientId}_${myEmail}`;
let _fOpen=false;                                                 // phones: the filters are behind one button
let _cols={};                                                      // columns the person opened or folded
function loadFilters(){ Object.assign(PF,{q:'',owner:'',when:'',dest:'',step:''},parseJSON(localStorage.getItem(fKey()),{})); _cols=parseJSON(localStorage.getItem('fdesk_cols_'+clientId),{}); }
function saveFilters(){ const {q,step,...keep}=PF; localStorage.setItem(fKey(),JSON.stringify(keep)); }      // a search or a step is for now; the rest is a habit
const WHEN=[['0','Today'],['7','Last 7 days'],['30','Last 30 days'],['90','Last 90 days']];
const place=l=>tripOf(l).to;
function filtered(){
  const q=lc(PF.q), from=PF.when===''?'':addDays(todayStr(),-Number(PF.when));
  return leads.filter(l=>(!q||matches(l,q))&&(!PF.owner||(PF.owner==='none'?!lc(l.Owner):lc(l.Owner)===PF.owner))&&(!from||localDay(parseDate(l.Date||l.CreatedAt))>=from)&&(!PF.dest||lc(place(l))===PF.dest)&&(PF.step===''||(inFlow(l)&&stepOf(l)===Number(PF.step))));
}
const callable=l=>!isIg(l)&&digits(l.Phone).length>=8;
function cardHtml(l){
  const f=fuState(l), t=tripOf(l), late=f==='over', nm=esc(leadName(l)), open=isOpen(l), day=l.LastMsgAt||l.Date||l.CreatedAt;
  const tags=[f?pill(late?'red':f==='today'?'amber':'blue',`${late?'Late: ':'Follow up '}${esc(fuText(nextFu(l)))}`):'',open&&withTeam(l)?pill('violet','With your team'):'',open&&waitingReply(l)?pill('amber','Reply'):'',statusInfo(statusOf(l)).outcome==='lost'&&l.TravelLostReason?pill('gray',esc(l.TravelLostReason)):''].join('');
  return `<article class="lc ${late?'late':''}" data-act="lead" data-id="${l.Id}"><button class="nm" data-act="lead" data-id="${l.Id}">${nm}</button>
    <div class="ln">${esc(tripLine(t)||leadPhone(l))}</div><div class="ln">${l.Owner?esc(staffName(l.Owner)):'No one yet'}${day?` · ${localDay(parseDate(day))===todayStr()?esc(parseDate(day).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})):esc(fmtShort(day))}`:''}</div>${tags?`<div class="tags">${tags}</div>`:''}
    <div class="acts"><button class="a" data-act="chat" data-id="${l.Id}" title="Chat" aria-label="Chat with ${nm}">${ic('chat')}</button>${callable(l)?`<a class="a" href="tel:+${digits(l.Phone)}" title="Call" aria-label="Call ${nm}">${ic('phone')}</a>`:''}${pageOn('quotes')?`<button class="a" data-act="newQuote" data-id="${l.Id}" title="New quotation" aria-label="New quotation for ${nm}">${ic('doc')}</button>`:''}<button class="mv" data-act="move" data-id="${l.Id}" aria-label="Move ${nm} to another stage">Move to${ic('move')}</button></div></article>`;
}
function renderPipeline(){
  const all=filtered(), by={}, nf=['owner','when','dest','step'].filter(k=>PF[k]!=='').length, on=PF.q||PF.owner||PF.when||PF.dest||PF.step!=='';
  all.forEach(l=>(by[statusOf(l)]=by[statusOf(l)]||[]).push(l));
  const cols=statuses().filter(s=>!s.hidden||by[s.key]), dests=new Map(); leads.forEach(l=>{ const d=place(l); if(d){ const e=dests.get(lc(d)); e?e.n++:dests.set(lc(d),{d,n:1}); } });
  const top=[...dests].sort((a,b)=>b[1].n-a[1].n).slice(0,40).sort((a,b)=>a[1].d.localeCompare(b[1].d)); if(PF.dest&&!top.some(([k])=>k===PF.dest)) top.push([PF.dest,{d:PF.dest}]);
  const sel=(k,label,opts)=>`<select class="inp ${PF[k]!==''?'on':''}" data-pf="${k}" aria-label="${label}"><option value="">${label}</option>${opts.map(([v,t])=>`<option value="${esc(v)}" ${String(v)===PF[k]?'selected':''}>${esc(t)}</option>`).join('')}</select>`;
  const old=document.querySelector('#page-pipeline .board'), left=old?.scrollLeft||0, tops=Object.fromEntries([...(old?.querySelectorAll('.col')||[])].map(c=>[c.dataset.col,c.querySelector('[data-cards]')?.scrollTop||0]));
  const act=document.activeElement, foc=act?.closest?.('#page-pipeline .lc')?[act.closest('.lc').dataset.id,act.dataset.act]:null;
  const col=s=>{
    const l=(by[s.key]||[]).sort((a,b)=>String(b.LastMsgAt||b.Date||'').localeCompare(String(a.LastMsgAt||a.Date||''))), k=esc(s.key);
    // Empty and closed columns are folded to a thin strip until someone opens them.
    const open=_cols[s.key]?_cols[s.key]==='open':!GOT.leads||(l.length>0&&s.outcome!=='lost'&&s.key!=='travelled');
    const hd=`<button class="col-h" data-act="col" data-k="${k}" data-open="${open?1:0}" aria-expanded="${open}" title="${open?'Fold':'Open'} ${esc(s.label)}"><span class="lb">${esc(s.label)}</span><span class="n">${l.length}</span></button>`;
    return `<section class="col ${open?'':'shut'}" style="--c:${esc(s.c)}" data-col="${k}" aria-label="${esc(s.label)}">${hd}${open?`<div class="col-b" data-cards>${l.slice(0,60).map(cardHtml).join('')||`<div class="more">${GOT.leads?'Empty. Drag a customer here.':'<span class="sk" style="height:96px"></span>'}</div>`}${l.length>60?`<div class="more">${l.length-60} more. Use the filters above to find them.</div>`:''}</div>`:''}</section>`;
  };
  const el=draw('pipeline',`${head('Enquiries',GOT.leads?`${plural(all.length,'customer')}${on?' found':''}`:'Loading…')}
    <div class="filters ${_fOpen?'open':''}"><input class="inp ${PF.q?'on':''}" type="search" id="pfQ" placeholder="Name, phone or place" aria-label="Filter by name, phone or place" value="${esc(PF.q)}"><button class="btn fbtn" data-act="filters">Filters${nf?` (${nf})`:''}</button>${sel('owner','All staff',[[myEmail,'Mine'],['none','No one yet'],...(seesAll()?team().filter(([e])=>e!==myEmail):[])])}${sel('when','Any date',WHEN)}${sel('dest','All destinations',top.map(([k,e])=>[k,e.d]))}${sel('step','All steps',STEPS.map((s,i)=>[String(i),`${i+1}. ${s.name}`]))}${on?'<button class="btn sm" data-act="clear">Clear filters</button>':''}</div>
    ${GOT.leads&&!all.length?`<div class="card">${on?emptyBox('No customer matches','Change or clear the filters to see everyone.','<button class="btn" data-act="clear">Clear filters</button>'):emptyBox('No enquiries yet','Customers who write on WhatsApp show here by themselves. You can also add one yourself.','<button class="btn primary" data-act="newLead">Add an enquiry</button>')}</div>`:`<div class="board">${cols.map(col).join('')}</div>`}`);
  if(!el) return;
  const b=el.querySelector('.board'); if(b){ b.scrollLeft=left; b.querySelectorAll('.col').forEach(c=>{ const x=c.querySelector('[data-cards]'); if(x) x.scrollTop=tops[c.dataset.col]||0; }); FDBoard.attach(b,{card:'.lc',column:'.col',grip:'.acts',onDrop:(id,key)=>setStatus(id,key)}); }
  el.querySelectorAll('[data-pf]').forEach(s=>s.onchange=()=>{ PF[s.dataset.pf]=s.value; saveFilters(); render(); $('page-pipeline').querySelector(`[data-pf="${s.dataset.pf}"]`)?.focus(); });
  const q=$('pfQ'); q.oninput=()=>{ PF.q=q.value; clearTimeout(renderPipeline.t); renderPipeline.t=setTimeout(()=>{ if(page!=='pipeline') return; render(); const x=$('pfQ'); if(x===document.activeElement) return; x.focus(); x.setSelectionRange(x.value.length,x.value.length); },250); };
  if(foc) el.querySelector(`.lc[data-id="${foc[0]}"] [data-act="${foc[1]}"]`)?.focus({preventScroll:true});
}
// The same choice without dragging: works with a keyboard and a screen reader.
function moveMenu(id){
  const l=findLead(id); if(!l) return; const k=statusOf(l);
  const m=modal({title:`Move ${esc(leadName(l))} to`,foot:'',body:stagePick(k)});
  m.querySelectorAll('[data-mv]').forEach(b=>b.onclick=()=>{ shut(m,true); setStatus(id,b.dataset.mv).then(()=>document.querySelector(`.lc[data-id="${Number(id)}"] .mv`)?.focus()); });
}
const stagePick=k=>`<div class="pick">${statuses().filter(x=>!x.hidden||x.key===k).map(x=>`<button data-mv="${esc(x.key)}" style="--c:${esc(x.c)}" class="${x.key===k?'on':''}" ${x.key===k?'aria-current="true"':''}><i></i>${esc(x.label)}</button>`).join('')}</div>`;

/* The same fields the Status Board and the Inbox save (chats-travel.js saveStatus). Only a save: nothing
   is sent to the customer from here. → true when saved. */
async function setStatus(id,key,o={}){
  const l=findLead(id), s=statuses().find(x=>x.key===key); if(!l||!s) return false;
  const from=statusOf(l); if(from===key) return false;
  const name=leadName(l), won=statusInfo(from).outcome==='won';
  if(s.outcome==='lost'&&!o.asked) return ask(done=>formModal({title:`${esc(name)}: ${esc(s.label)}`,fields:[{k:'r',label:'Why?',type:'select',options:LOST_REASONS,blank:'I do not know',span:true}],saveLabel:'Save',onSave:async v=>saveOr(done,await setStatus(id,key,{asked:true,reason:v.r}))}));
  if(s.outcome==='won'&&!won&&!o.asked&&pageOn('trips')) return ask(done=>bookedForm(l,s,done));
  const now=new Date().toISOString(), st=lc(l.Stage), patch={TravelStatus:key,TravelStatusAt:now,TravelStatusBy:myEmail};
  if(s.outcome==='lost') patch.TravelLostReason=o.reason||'';
  if(s.outcome==='won'&&!isWon(l)) patch.Stage='won'; else if(s.outcome==='lost'&&st!=='lost') patch.Stage='lost'; else if(s.outcome==='open'&&(isWon(l)||st==='lost')) patch.Stage='new';
  return saveLead(l,patch,{msg:`${name} moved to ${s.label}`,log:{at:now,by:myEmail,from,to:key,...(o.reason?{reason:o.reason}:{}),...(o.trip?{trip:o.trip}:{})},
    undo:was=>{ const x=findLead(id); if(!x) return; const at=new Date().toISOString(), back=Object.fromEntries(Object.keys(patch).map(k=>[k,was[k]??'']));
      saveLead(x,back,{msg:`${name} is back in ${s2(from)}`,log:{at,by:myEmail,from:key,to:from,undo:true}}); }});
}
const s2=k=>statusInfo(k).label;
const ask=open=>new Promise(res=>{ const m=open(res); const el=m, i=setInterval(()=>{ if(!el.isConnected){ clearInterval(i); res(false); } },150); });
// A question's answer was saved, or a message already said why not: the window closes either way.
const saveOr=(done,ok)=>{ done(ok); };
function bookedForm(l,s,done){
  const T=tripsOf(l).filter(b=>tripSt(b)!=='cancelled'), row=(v,t,x,on)=>`<label><input type="radio" name="tr" value="${v}" ${on?'checked':''}><span><b>${t}</b><br><span class="muted small">${x}</span></span></label>`;
  const m=modal({title:`${esc(leadName(l))} is booked`,body:`<p class="muted">Which trip is this? Nothing is sent to the customer.</p><div class="pick one">${T.map((b,i)=>row(Number(b.Id),esc(b.package_name||b.destination||'Trip'),`${esc([fmtDate(depart(b)),TRIP[tripSt(b)][0]].filter(Boolean).join(' · '))}`,!i)).join('')}${row('new','Create the trip now','The trip form opens with the customer filled in.',!T.length)}${row('none','No trip for this booking','For example a ticket or a visa only.')}</div>`,
    foot:'<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save as booked</button>'});
  m.querySelector('[data-save]').onclick=async()=>{ const v=m.querySelector('input:checked').value; shut(m,true); const ok=await setStatus(l.Id,s.key,{asked:true,trip:Number(v)||undefined}); done(ok); if(ok&&v==='new') ACTIONS.newTrip({id:l.Id}); };
  return m;
}
// The follow-up date only: the customer stays in the same column.
function followUpForm(id){
  const l=findLead(id); if(!l) return; const v=nextFu(l), panel=!!document.querySelector('.overlay');
  formModal({title:`Follow up with ${esc(leadName(l))}`,values:{d:v.slice(0,10)||addDays(todayStr(),1),t:v.slice(11)},fields:[{k:'d',label:'Date',type:'date',req:true},{k:'t',label:'Time',type:'time',hint:'You can leave this empty.'}],saveLabel:'Save follow-up',
    onSave:async x=>{ const at=x.t?`${x.d}T${x.t}`:x.d; if(!await saveLead(l,{TravelFollowUpAt:at},{msg:`Follow-up saved for ${fuText(at)}`})) throw new Error('Not saved. Try again.'); if(panel) return ()=>openLead(id); }});
}
async function followUpDone(id){
  const l=findLead(id); if(!l) return;
  const patch={TravelFollowUpAt:'',...(l.ReminderDate?{ReminderDate:''}:{})}, panel=!!document.querySelector('.overlay');
  await saveLead(l,patch,{msg:`Follow-up with ${leadName(l)} is done`,undo:was=>saveLead(findLead(id)||l,Object.fromEntries(Object.keys(patch).map(k=>[k,was[k]??''])),{msg:'Follow-up is back'})});
  if(panel) openLead(id);
}

/* ═════════ One customer: the side panel ═════════ */
function nextStep(l,n){
  const b=(act,t,main,x='')=>`<button class="btn ${main?'primary':''}" data-act="${act}" data-id="${l.Id}" ${x}>${t}</button>`, pg=(p,t)=>pageOn(p)?`<button class="btn" data-page="${p}">${t}</button>`:'';
  const T=tripsOf(l).filter(x=>['advance_paid','confirmed'].includes(tripSt(x)))[0], openTrip=T?`<button class="btn primary" data-act="trip" data-id="${Number(T.Id)}">Open the trip</button>`:'';
  const quote=main=>pageOn('quotes')?b('newQuote','New quotation',main):'', trip=main=>pageOn('trips')?b('newTrip','Create trip',main):'';
  return [b('chat','Open chat',1)+b('talked','Mark as contacted'), pg('packages','Packages')+pg('umrah','Umrah packages')+pg('fares','Fares')+quote(1), quote(1)+b('chat','Open chat'), b('chat','Open chat',1)+b('sent','Mark as sent'), b('chat','Open chat',1)+b('fu','Set follow-up')+quote(0)+trip(0), trip(1), openTrip||trip(1), openTrip||pg('trips','Open trips')][n]||'';
}
function openLead(id){
  const l=findLead(id); if(!l) return toast('This enquiry is not in your list','err');
  const k=statusOf(l), t=tripOf(l), kv=(a,b)=>`<div><span>${a}</span><b>${esc(b||'—')}</b></div>`, mine=tripsOf(l), n=stepOf(l), f=fuState(l), wa=waNum(isIg(l)?'':l.Phone);
  const flow=n<0?`<div class="notice">This enquiry is closed: ${esc(s2(k))}${l.TravelLostReason?`, ${esc(l.TravelLostReason)}`:''}. Choose another stage below to open it again.</div>`
    :`<ol class="flow">${STEPS.map((s,i)=>`<li class="${i<n?'done':i===n?'now':''}"><div class="stp" ${i===n?'aria-current="step"':''}><span class="dot">${i<n?ic('check'):i+1}</span>${s.name}</div></li>`).join('')}</ol>
      <div class="next">${n>=DONE?'<div><b>Travelled</b><span class="muted">This trip is finished.</span></div>':`<div><b>Next: ${STEPS[n].title}</b><span class="muted">${STEPS[n].hint}</span></div><div class="acts-row" style="flex:0 1 auto">${nextStep(l,n)}</div>`}</div>`;
  const o=drawer(esc(leadName(l)),`${esc(leadPhone(l))} · enquired ${esc(fmtDate(l.Date||l.CreatedAt))}`,`
    <div class="card">${flow}</div>
    <div class="card"><div class="card-h"><h2>Trip details</h2>${stPill(l)}</div><div class="kv">${kv('Route',t.route)}${kv('Travel date',fmtDate(t.date)||t.date)}${t.back?kv('Return',fmtDate(t.back)||t.back):''}${kv('Travellers',t.pax||'')}${t.topic?kv('Service',t.topic):''}${kv('Handled by',l.Owner?staffName(l.Owner):'No one yet')}</div></div>
    <div class="card"><div class="card-h"><h2>Follow-up</h2>${f?pill(f==='over'?'red':f==='today'?'amber':'blue',`${f==='over'?'Late: ':''}${esc(fuText(nextFu(l)))}`):''}</div><div class="acts-row"><button class="btn" data-act="fu" data-id="${l.Id}">${ic('clock')}${nextFu(l)?'Change follow-up':'Set follow-up'}</button>${nextFu(l)?`<button class="btn" data-act="fuDone" data-id="${l.Id}">${ic('check')}Mark as done</button>`:''}</div></div>
    ${quoteCard(l)}${pageOn('trips')?`<div class="card"><div class="card-h"><h2>Trips</h2><button class="btn sm" data-act="newTrip" data-id="${l.Id}">Create trip</button></div>${mine.map(tripRow).join('')||emptyBox('No trip yet','Create one when the customer says yes.')}</div>`:''}
    <div class="card"><div class="card-h"><h2>Move to</h2></div>${stagePick(k)}</div>`,
    `<button class="btn sm" data-act="chat" data-id="${l.Id}">${ic('chat')}Chat</button>${callable(l)?`<a class="btn sm" href="tel:+${digits(l.Phone)}">${ic('phone')}Call</a>`:wa?'':''}`);
  o.querySelectorAll('[data-mv]').forEach(b=>b.onclick=async()=>{ if(b.dataset.mv===statusOf(l)) return; await setStatus(id,b.dataset.mv); if(o.isConnected) openLead(id); });
}

/* ═════════ New enquiry ═════════ */
function newLeadForm(){
  formModal({title:'New enquiry',draft:'lead',values:{o:myEmail,a:'1'},saveLabel:'Save enquiry',fields:[
    {k:'n',label:'Customer name',req:true},{k:'p',label:'WhatsApp number',type:'tel',req:true,ph:'971 50 123 4567',hint:'With the country code.'},{k:'f',label:'Travelling from'},{k:'t',label:'Going to'},
    {k:'d',label:'Travel date',type:'date'},{k:'r',label:'Return date',type:'date'},{k:'a',label:'Adults',type:'number'},{k:'c',label:'Children',type:'number'},...(seesAll()?[{k:'o',label:'Handled by',type:'select',options:team(),blank:'No one yet',span:true}]:[])],
    onSave:async v=>{
      const phone=digits(v.p).replace(/^00/,''); if(phone.length<10||phone.length>15) throw Object.assign(new Error('Enter the full number with the country code, for example 971 50 123 4567.'),{field:'p'});
      const same=leads.find(l=>!isIg(l)&&phoneKey(l.Phone)===phoneKey(phone)); if(same) throw Object.assign(new Error('exists'),{field:'p',html:`${esc(leadName(same))} already has this number.<br><button class="btn sm" data-act="lead" data-id="${same.Id}">Open this customer</button>`});
      if(v.r&&v.d&&v.r<v.d) throw Object.assign(new Error('The return date is before the travel date.'),{field:'r'});
      await ensureLeadCol('CreatedVia'); await ensureLeadCol('QualAnswers');
      const at=new Date().toISOString(), qa=Object.fromEntries(Object.entries({origin:v.f,destination:v.t,travel_date:v.d,return_date:v.r,adults:v.a,children:v.c}).filter(([,x])=>x));
      const body={ClientId:String(clientId),Name:v.n,Phone:phone,Stage:'new',Owner:seesAll()?v.o:myEmail,Date:at,Language:clientRecord?.language||'en',CreatedVia:'manual',QualAnswers:JSON.stringify(qa),...(v.t&&leadCols.has('Destination')?{Destination:v.t}:{})};
      if(!leadCols.has('Language')) delete body.Language;
      const d=[].concat(await ncPost(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,body))[0]; if(!Number(d?.Id)) throw new Error('The server did not confirm the new enquiry. Refresh before trying again.');
      leads=[{...body,Id:Number(d.Id)},...leads.filter(l=>Number(l.Id)!==Number(d.Id))]; _savedAt=Date.now(); saveSnapSoon();
      return ()=>{ toast(`${v.n} was added`); buildNav(); render(); openLead(d.Id); };
    }});
}

/* ═════════ Follow-ups ═════════ */
function renderFollowups(){
  const L=leads.filter(fuState).sort((a,b)=>nextFu(a).localeCompare(nextFu(b))), G=[['over','Late','red'],['today','Today','amber'],['later','Coming up','blue']];
  draw('followups',`${head('Follow-ups','Customers to get back to')}${G.map(([k,t,c])=>{ const g=L.filter(l=>fuState(l)===k); return g.length?`<div class="card"><div class="card-h"><h2>${t}</h2>${pill(c,g.length)}</div>${g.slice(0,100).map(l=>personRow(l,`${pill(c,esc(fuText(nextFu(l))))}<button class="btn sm" data-act="fu" data-id="${l.Id}">Change</button><button class="btn sm" data-act="fuDone" data-id="${l.Id}">Done</button>`)).join('')}${g.length>100?`<div class="more">${g.length-100} more, shown as you finish these.</div>`:''}</div>`:''; }).join('')||`<div class="card">${GOT.leads?emptyBox('No follow-ups','Open a customer and choose a follow-up date. It shows here on that day.','<button class="btn" data-page="pipeline">Open enquiries</button>'):lines(4)}</div>`}`);
}

boot();
