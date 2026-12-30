/* ── ✈️ TRAVEL AGENCY SKIN (travel-skin.html) ─────────────────────────────────────────────────────────
   Opened instead of dashboard.html for a client whose custom_dashboard is 'travel-agency'. Works on
   the Airindia chat flow (cloudflare-worker/airindia-flow.js): the bot answers, collects the trip and
   sends the fares; the team works the enquiry from here.

   1. Dashboard  — today's enquiries, trips and money, and what the bot did this week.
   2. Enquiries  — the Status Board's own statuses (LEADS.TravelStatus + Stage), so a card moved here
                   moves in the Inbox, the Classic dashboard and the reports too.
   3. Follow-ups — LEADS.TravelFollowUpAt / ReminderDate.
   4. Everything else opens inside as it is: every travel-agency.html module, Live Flights, Travel
      Settings (Travel Chat Style, WhatsApp menu), the Travel Inbox, Campaigns, General Settings. ── */

const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
const NC=WORKER+'/nocodb';
const LEADS_TABLE='mvg6rcw0ia5qqrx';
const FULL_ROLES=['admin','general_manager'];
const SKIN='travel-agency';

/* ═════════ Statuses ═════════ */
// The Status Board's list (travel-status.js TS_STATUSES, chats-travel.js BASE) — keep in step.
const STATUSES=[
  ['new','New inquiry','🆕','#64748B'],['first_call','First call done','📞','#2563EB'],['not_reachable','Not reachable','📵','#94A3B8'],['quote_sent','Quote sent','📤','#7C3AED'],
  ['follow_up_pending','Follow up pending','⏰','#CA8A04'],['follow_up_done','Follow up done','✅','#0E7490'],['negotiating','Negotiating','🤝','#DB2777'],['docs_pending','Documents pending','📄','#C2570C'],
  ['payment_pending','Payment pending','💳','#B4233C'],['booking_closed','Booking closed','🎉','#15803D','won'],['ticket_issued','Ticket / voucher issued','🎫','#166534','won'],['travelled','Travelled','🧳','#0F766E','won'],
  ['booking_not_done','Booking not done','❌','#9F1239','lost'],['cancelled','Cancelled','🚫','#78716C','lost'],['lost','Lost','🥀','#57534E','lost'],
].map(([key,label,icon,c,outcome='open'])=>({key,label,icon,c,outcome}));
const LOST_REASONS=['Price too high','Dates didn\'t work','Booked with a competitor','No response','Changed plans','Visa issue'];
const TRIP={requested:['New request','amber'],contacted:['Contacted','blue'],quoted:['Quoted','violet'],advance_paid:['Advance paid','amber'],confirmed:['Confirmed','green'],completed:['Travelled','gray'],cancelled:['Cancelled','red']};
const FLOW_NAMES={'':'Default',flyindo:'Flyindo',greeting:'Greetings only',resorts_v1:'Resorts V1',airindia:'Airindia',mountaineers:'Mountaineers',b2b_leads:'B2B Leads'};

let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let clientId='', clientRecord=null, leadCols=new Set(), leads=[], trips=[], tripsErr='';
let GOT={};                                     // what has arrived: leads, trips. Until then a number shows as …
let FL=null, REP=null;                          // the chat style, and the bot's last 7 days
let page='dashboard';
const PF={q:'',mine:false,stage:''};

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
function money(n,c){ c=String(c||cur()).toUpperCase(); return (c==='INR'?'₹':c+' ')+(Number(n)||0).toLocaleString(c==='INR'?'en-IN':'en-US',{maximumFractionDigits:2}); }
function toast(msg,kind){ const t=document.createElement('div'); t.className='toast'+(kind?' '+kind:''); t.textContent=msg; $('toasts').appendChild(t); setTimeout(()=>t.remove(),kind==='warn'?9000:kind==='err'?6500:3200); }
function parseJSON(v,fb){ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x==null?fb:x; }catch(e){ return fb; } }
const digits=s=>String(s||'').replace(/\D/g,'');
const lc=s=>String(s||'').trim().toLowerCase();
function waNum(p){ if(String(p||'').startsWith('ig:')) return ''; let d=digits(p); return d.length>=10?d:''; }
function download(name,blob){ const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },1000); }
async function copyText(t){ try{ await navigator.clipboard.writeText(t); toast('Copied'); }catch(e){ toast('Could not copy','err'); } }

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
  if(e===lc(clientRecord?.authentik_email)) return String(clientRecord?.client_name||'').trim()||'Owner';
  const n=parseJSON(clientRecord?.team_names,{})||{}, k=Object.keys(n).find(x=>lc(x)===e); return (k&&n[k])||e.split('@')[0];
}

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
    seen.add(key); out.push({icon:'📌',c:'#7C93AD',outcome:['won','lost'].includes(c.outcome)?c.outcome:'open',...base,key,label:label||base?.label||key,...(c.icon?{icon:String(c.icon)}:{}),hidden:!!c.hidden}); });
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
const tripLine=t=>[t.route,t.date?(fmtShort(t.date)||t.date)+(t.back?` – ${fmtShort(t.back)||t.back}`:''):'',t.pax?`${t.pax} pax`:'',t.topic].filter(Boolean).join(' · ');
let _saving=0, _savedAt=0;
// log: a status change. The history is read just before it is saved: it is too big to keep for every
// enquiry, and a teammate may have added to it.
async function saveLead(l,patch,msg,log){
  const before={...l}; Object.assign(l,patch); render(); buildNav(); _saving++;
  try{
    if(log){
      const row=leadCols.has('TravelStatusLog')?((await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${new URLSearchParams({where:`(ClientId,eq,${clientId})~and(Id,eq,${Number(l.Id)})`,limit:'1',fields:'Id,TravelStatusLog'})}`)).list||[]).find(x=>Number(x.Id)===Number(l.Id)):{};
      if(!row) throw new Error('This enquiry was not found');
      const was=parseJSON(row.TravelStatusLog,[]); patch={...patch,TravelStatusLog:JSON.stringify([log,...(Array.isArray(was)?was:[])].slice(0,200))};
    }
    for(const k of Object.keys(patch)) await ensureLeadCol(k);
    await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:Number(l.Id),...patch});
    if(_ready.chats) tell('chats',{source:'lv-dashboard',leadPatch:{leadId:l.Id,patch}}); if(msg) toast(msg); return true;
  }catch(e){ Object.keys(l).forEach(k=>delete l[k]); Object.assign(l,before); render(); buildNav(); toast('Not saved: '+e.message,'err'); return false; }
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
async function loadFlow(){
  FL=await api(WORKER+'/live-travel/travel-settings');
  REP=FL.lt_chat_style==='airindia'?await api(WORKER+'/live-travel/airindia/report?days=7').catch(()=>null):null;
}
// Each part is shown as it arrives; nothing waits for the slowest one. → the parts that failed.
async function loadAll(full){
  const put=(k,v,set)=>{ const same=GOT[k]&&JSON.stringify(v[0])===JSON.stringify(v[1]); GOT[k]=true; if(!same){ set(); redraw(); } };
  // First visit on this device: the Worker's saved copy is shown while the live answer is on its way.
  const quick=async(k,load,set,was)=>{ if(GOT[k]) return false; const seen={}; try{ const v=await load(seen); put(k,[was,v],()=>set(v)); return !seen.copy; }catch(e){ return false; } };
  const L=async()=>{ if(await quick('leads',loadLeads,v=>{ leads=v; },leads)) return;
    let at, l; for(let i=0;i<3;i++){ at=Date.now(); l=await (full?loadLeads():loadChanged()); if(!_saving&&_savedAt<at) break; }   // an answer from before a save is asked again
    if(!_saving&&_savedAt<at) put('leads',[leads,l],()=>{ leads=l; }); };
  const T=async()=>{ if(await quick('trips',loadTrips,v=>{ trips=v; },trips)){ tripsErr=''; return; } try{ const t=await loadTrips(); if(tripsErr) GOT.trips=false; tripsErr=''; put('trips',[trips,t],()=>{ trips=t; }); }catch(e){ if(!GOT.trips) tripsErr=e.message||'error'; redraw(); throw e; } };
  const F=async()=>{ if(!isTravel()) return; const was=JSON.stringify([FL,REP]); await loadFlow(); if(JSON.stringify([FL,REP])!==was) redraw(); };
  const r=await Promise.allSettled([L(),T(),F()]);
  if(r[0].status==='fulfilled') saveSnapSoon();   // trips or the bot report failing must not cost the device copy
  return ['enquiries','trips','chat style'].map((n,i)=>r[i].status==='rejected'?`${n} (${esc(r[i].reason?.message||'error')})`:'').filter(Boolean);
}
// Redraws the page, or waits until the person has finished typing.
let _drawT=null;
function redraw(){ buildNav(); clearTimeout(_drawT); if(busy()) _drawT=setTimeout(redraw,2000); else render(); }

/* ── Device copy: the dashboard opens from it at once, then updates. Removed on sign out. ── */
const IDB_NAME='lv-tskin', IDB_STORE='kv';
function idb(){ return new Promise((res,rej)=>{ try{ const r=indexedDB.open(IDB_NAME,1); r.onupgradeneeded=()=>r.result.createObjectStore(IDB_STORE); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }catch(e){ rej(e); } }); }
async function idbGet(k){ try{ const db=await idb(); return await new Promise(res=>{ const q=db.transaction(IDB_STORE).objectStore(IDB_STORE).get(k); q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null); }); }catch(e){ return null; } }
async function idbSet(k,v){ try{ const db=await idb(); await new Promise(res=>{ const t=db.transaction(IDB_STORE,'readwrite'); t.objectStore(IDB_STORE).put(v,k); t.oncomplete=t.onerror=()=>res(); }); }catch(e){} }
const snapKey=()=>`snap_${clientId}_${myEmail}`;
let _snapT=null;
function saveSnapSoon(){ if(window.LV_IMPERSONATING) return; clearTimeout(_snapT); _snapT=setTimeout(()=>{ if(GOT.leads&&!_saving) idbSet(snapKey(),{v:1,client:clientRecord,leads,trips,GOT,FL,REP,cols:[...leadCols]}); },800); }
const dropSnap=()=>{ clearTimeout(_snapT); return new Promise(ok=>{ try{ const q=indexedDB.deleteDatabase(IDB_NAME); q.onsuccess=q.onerror=q.onblocked=()=>ok(); }catch(e){ ok(); } setTimeout(ok,500); }); };
const failed=bad=>bad.length?`Could not load ${bad.join(', ')}. <button class="btn sm" data-act="retry">Try again</button>`:'';
// Back to the sign-in / Classic page. lv_skin_page would send this browser straight here again.
const toDashboard=()=>{ localStorage.removeItem('lv_skin_page'); location.replace('dashboard.html'); };
async function boot(){
  watchMobileChrome();
  if(!sessionToken) return toDashboard();
  const meP=fetch(`${WORKER}/session/me`,{headers:authH()}).then(async r=>{ const d=await r.json().catch(()=>({})); if(!r.ok||!d.client_id) throw new Error('session'); return d; }), colsP=loadLeadCols().catch(()=>{});
  meP.catch(()=>{});
  clientId=localStorage.getItem('lv_cid')||'';
  const who=clientId+'|'+myEmail, snap=clientId&&myEmail&&!window.LV_IMPERSONATING?await idbGet(snapKey()):null;
  if(snap?.v===1&&snap.client){ ({client:clientRecord,leads,trips,GOT,FL,REP}=snap); if(!leadCols.size) leadCols=new Set(snap.cols); showApp(); }
  let me;
  try{ me=await meP; }
  catch(e){
    if(navigator.onLine||e.message==='session') return toDashboard();
    if(clientRecord) banner('📴 You are offline. This is the copy saved on this device.'); else $('splash').innerHTML='<div class="empty">📴 You are offline. Connect to the internet and reload.</div>';
    window.addEventListener('online',()=>location.reload(),{once:true}); return;
  }
  clientId=String(me.client_id); if(me.email) myEmail=lc(me.email);
  if(who!==clientId+'|'+myEmail){ leads=[]; trips=[]; GOT={}; FL=REP=null; }     // the copy was someone else's
  clientRecord=me.client||{};
  localStorage.setItem('lv_cid',clientId); localStorage.setItem('lv_me_email',myEmail);
  if(me.session_token&&!window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(leaveSkin()) return;
  if(!window.LV_IMPERSONATING&&String(clientRecord.custom_dashboard||'').trim()===SKIN) localStorage.setItem('lv_skin_page',clientId+'|travel-skin.html');   // dashboard.html opens this page at once
  if(_wired){ applyBrand(); if(!pageOn(page)) go('dashboard'); redraw(); } else showApp();
  await colsP;
  banner(failed(await loadAll(true)));
  cacheModulePages(); preloadInbox();
  setInterval(()=>{ if(document.visibilityState==='visible') refresh(true); },90000);
}
function showApp(){
  applyBrand(); buildNav(); wire();
  $('splash').classList.add('hidden'); $('app').classList.remove('hidden');
  go(location.hash.slice(1)||'dashboard');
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
// Never redraw under someone who is typing or has a window open.
const busy=()=>!!document.querySelector('.modal-bg,.overlay')||(/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&!!document.activeElement.closest('#content'));
// Another skin was picked for the account: back to the dashboard. ?skin=preview stays here.
function leaveSkin(){
  if(new URLSearchParams(location.search).get('skin')==='preview'||String(clientRecord?.custom_dashboard||'').trim()===SKIN) return false;
  toDashboard(); return true;
}
let _refreshAt=0;
async function refresh(quiet){ _refreshAt=Date.now(); const bad=await loadAll(!quiet); if(!quiet||!bad.length) banner(failed(bad)); if(!quiet) toast(bad.length?'Some data could not be refreshed':'Up to date',bad.length?'err':''); }
async function refreshAccount(){ try{ const d=await api(`${WORKER}/session/me`); if(String(d.client_id)!==clientId||!d.client) return; clientRecord=d.client; if(leaveSkin()) return; if(isTravel()) await loadFlow(); applyBrand(); buildNav(); if(!busy()) render(); }catch(e){} }
function banner(html){ $('loadBanner').innerHTML=html; $('loadBanner').classList.toggle('hidden',!html); }
function applyBrand(){
  const c=clientRecord||{}, name=String(c.client_name||'').trim()||'Travel Agency';
  const logo=String(c.brand_logo_url||c.logo_url||c.quote_logo_url||'').trim();
  $('brand').innerHTML=`${/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="" onerror="this.outerHTML='<div class=mark>✈️</div>'">`:'<div class="mark">✈️</div>'}<div><div class="nm">${esc(name)}</div><div class="sub">Travel Agency</div></div>`;
  document.title=`${name} · Travel Agency`;
  const nm=staffName(myEmail);
  $('meAv').textContent=initials(nm); $('meName').textContent=nm; $('meRole').textContent=seesAll()?'Admin':'Team';
  $('meMenu').innerHTML=`<div class="who"><b>${esc(nm)}</b>${esc(myEmail)}</div>
    ${seesAll()?'<a href="dashboard.html?classic=1">🧭 Full dashboard</a><button data-act="skin">🎨 Dashboard skin</button>':''}
    ${pageOn('gensettings')?'<button data-page="gensettings">⚙️ General Settings</button>':''}${pageOn('chatstyle')?'<button data-page="chatstyle">🧭 Travel Chat Style</button>':''}
    <button data-act="logout">🚪 Sign out</button>`;
}
function openSkinPicker(){
  if(!window.LVSkins) return toast('Still loading — try again','err');
  LVSkins.open({current:SKIN, canChange:seesAll(), token:sessionToken, onSaved:(s,pg)=>{ if(s!==SKIN){ toast('Opening your new dashboard…'); setTimeout(()=>location.replace(pg||'dashboard.html'),400); } }});
}

/* ═════════ Menu and pages ═════════ */
// fcframe=1: served from this device first (sw.js), then updated. Travel Settings are always read live.
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
// Same test as the server (ltLiveAgencyEnabled).
const isTravel=()=>lc(clientRecord?.industry).includes('travel')||yes(clientRecord?.ta_enabled);
//  ta: a travel-agency.html page (one shared frame)   lt: a Travel Settings tab (one shared frame)   src: its own page
const MODULES={
  inbox:      {label:'WhatsApp Inbox',      icon:'💬', src:()=>`chats.html?${qsAuth()}&skin=travel`, frame:'chats', perm:'chats'},
  trips:      {label:'Trips & Bookings',    icon:'🎫', ta:'bookings'},
  quotes:     {label:'Quotes & Itineraries',icon:'🗺️', ta:'itineraries'},
  live:       {label:'Live Flights',        icon:'🔴', src:()=>`live-travel-agency.html?${qsAuth()}`, perm:'agency', travel:true},
  travellers: {label:'Travellers',          icon:'🧳', src:()=>`profiles.html?${qsAuth()}`, perm:'agency', travel:true},
  umrahops:   {label:'Umrah & Visa Ops',    icon:'🕋', src:()=>`umrah-ops.html?${qsAuth()}&tab=dashboard`, perm:'agency', travel:true, on:c=>yes(c.umrah_ops_enabled)},
  packages:   {label:'Packages',            icon:'📦', ta:'packages'},
  pkgpro:     {label:'Travel Packages Pro', icon:'🧳', ta:'pkgpro', on:c=>yes(c.pkg_pro_enabled)||(!String(c.pkg_pro_enabled||'').trim()&&c.industry==='travel')},
  visas:      {label:'Visa',                icon:'🛂', ta:'visas'},
  umrah:      {label:'Umrah / Hajj',        icon:'🕌', ta:'umrah'},
  groupfares: {label:'Group Fares',         icon:'👥', ta:'groupfares'},
  specialfares:{label:'Special Fares',      icon:'🎟️', ta:'specialfares'},
  properties: {label:'Resorts & Hotels',    icon:'🏨', ta:'properties'},
  cars:       {label:'Cars',                icon:'🚗', ta:'cars'},
  services:   {label:'Services',            icon:'🗂️', ta:'services'},
  attestation:{label:'Attestation',         icon:'📋', ta:'attestation'},
  finance:    {label:'Reports & P&L',       icon:'💰', ta:'finance'},
  accounts:   {label:'Trip Accounts',       icon:'💼', src:()=>`travel-accounts.html?${qsAuth()}`, perm:'agency', travel:true},
  accounting: {label:'Accounting (books)',  icon:'📒', src:()=>`accounting.html?${qsAuth()}`, perm:'accounting', admin:true, on:c=>yes(c.accounting_enabled)||['business_intelligence','marketing_pro'].includes(String(c.plan_tier||'').trim())},
  campaigns:  {label:'Campaigns',           icon:'📣', src:()=>'broadcast.html?embed=1&fcframe=1&view=campaigns', frame:'bc', ws:'campaigns', perm:'broadcast'},
  autofu:     {label:'Auto Follow-ups',     icon:'💧', src:()=>'broadcast.html?embed=1&fcframe=1&view=followups', frame:'bc', ws:'followups', perm:'broadcast'},
  proposals:  {label:'Proposals',           icon:'📄', src:()=>`proposals.html?${qsAuth()}`},
  calendar:   {label:'Meetings Calendar',   icon:'📅', src:()=>`meetings-calendar.html?${qsAuth()}`},
  chatstyle:  {label:'Travel Chat Style',   icon:'🧭', lt:'chatstyle', admin:true},
  wamenu:     {label:'WhatsApp Menu',       icon:'📋', lt:'whatsapp', admin:true},
  travelset:  {label:'Travel Settings',     icon:'✈️', lt:'fares', admin:true},
  tamodules:  {label:'Travel Modules',      icon:'🧩', ta:'modules', admin:true},
  gensettings:{label:'General Settings',    icon:'⚙️', src:o=>`dashboard.html?classic=1&setonly=1&page=${encodeURIComponent(o?.sub||'settings')}`, admin:true},
};
const PAGES={
  dashboard:{label:'Dashboard',icon:'🏠',draw:()=>renderDashboard()}, pipeline:{label:'Enquiries',icon:'🧾',draw:()=>renderPipeline()}, followups:{label:'Follow-ups',icon:'⏰',draw:()=>renderFollowups()},
};
const NAV=[
  ['', ['dashboard','inbox','pipeline','followups']],
  ['Bookings', ['trips','quotes','live','travellers','umrahops']],
  ['Catalogue', ['packages','pkgpro','visas','umrah','groupfares','specialfares','properties','cars','services','attestation']],
  ['Finance', ['finance','accounts','accounting']],
  ['Marketing', ['campaigns','autofu','proposals','calendar']],
  ['Settings', ['gensettings','chatstyle','wamenu','travelset','tamodules']],
];
const SETTINGS=['gensettings','chatstyle','wamenu','travelset','tamodules'];
const infoOf=p=>MODULES[p]||PAGES[p];
function pageOn(p){
  const m=infoOf(p); if(!m) return false;
  if(m.admin&&!seesAll()) return false;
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
const _shut=new Set(parseJSON(localStorage.getItem('tskin_nav_shut'),[]));
function buildNav(){
  $('sideNav').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    const b=on.map(p=>`<button data-page="${p}" class="${p===page?'active':''}"><span class="ic">${infoOf(p).icon}</span>${esc(infoOf(p).label)}<span class="cnt">${navCount(p)}</span></button>`).join('');
    return `${g?`<button class="grp ${_shut.has(g)?'shut':''}" data-grp="${esc(g)}" aria-expanded="${!_shut.has(g)}">${esc(g)}</button>`:''}<div class="grp-b">${b}</div>`; }).join('');
  $('sideFoot').textContent=FL?`Chat style: ${FLOW_NAMES[FL.lt_chat_style]||FL.lt_chat_style}`:'';
  document.querySelectorAll('#bottomNav [data-page]').forEach(b=>b.classList.toggle('hidden',!pageOn(b.dataset.page)));
}
function markNav(){ document.querySelectorAll('#sideNav [data-page],#bottomNav [data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page)); }
function go(p,o={}){
  if(!pageOn(p)) p='dashboard';
  const was=page, mod=MODULES[p]; page=p;
  if(was!==p&&SETTINGS.includes(was)) refreshAccount();                         // name, team, modules or chat style may have changed
  else if(was!==p&&MODULES[was]&&!mod&&Date.now()-_refreshAt>15000) refresh(true);                           // a chat, trip or payment may have
  $('content').classList.toggle('framed',!!mod); $('content').scrollTop=0;
  document.querySelectorAll('.page').forEach(s=>s.classList.toggle('active',s.id===(mod?'page-frame':'page-'+p)));
  mod?showModule(p,o):PAGES[p].draw();
  markNav(); history.replaceState(null,'','#'+p);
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
// itself, but never while someone is working in it (same as flight-crm.js).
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
navigator.serviceWorker?.addEventListener('message',e=>{ const d=e.data||{}; if(d.type==='lv-data-changed') dataChanged(d.frame); else if(d.type==='lv-update'&&d.page&&d.page!=='/travel-skin.html') frameUpdated(d.page); });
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
const logout=async()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); localStorage.removeItem('lv_skin_page'); await dropSnap(); location.href='dashboard.html?logout=1'; };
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
  skin:()=>{ $('meMenu').classList.add('hidden'); openSkinPicker(); }, logout, more:()=>openMore(), retry:()=>refresh(),
  lead:d=>openLead(d.id), chat:d=>openChat(d.id,d.phone), fu:d=>followUpForm(d.id), fuDone:d=>followUpDone(d.id), pipe:d=>{ Object.assign(PF,{stage:d.s||'',q:'',mine:false}); go('pipeline'); },
  newTrip:d=>{ const l=findLead(d.id); closeOverlays(); go('trips',{open:l?{name:leadName(l),phone:isIg(l)?'':String(l.Phone||'')}:undefined,action:l?undefined:'new'}); },
  newQuote:()=>{ closeOverlays(); go('quotes',{action:'new'}); }, useFlow:(d,b)=>useFlow(b), sub:d=>go('gensettings',{sub:d.s}),
};
let _wired=false;
function wire(){
  if(_wired) return; _wired=true;
  document.addEventListener('click',e=>{
    const t=e.target; if(!t.closest('#meMenu')&&!t.closest('#meBtn')) $('meMenu').classList.add('hidden');
    if(t.closest('#meBtn')) return $('meMenu').classList.toggle('hidden');
    if(t.closest('[data-more]')) return openMore();
    const gr=t.closest('[data-grp]'); if(gr){ const g=gr.dataset.grp; _shut.has(g)?_shut.delete(g):_shut.add(g); localStorage.setItem('tskin_nav_shut',JSON.stringify([..._shut])); return buildNav(); }
    const pg=t.closest('[data-page]'); if(pg){ $('meMenu').classList.add('hidden'); closeOverlays(); return go(pg.dataset.page); }
    const a=t.closest('[data-act]'); if(!a||a.disabled) return;
    if(a.tagName!=='BUTTON'&&t.closest('a,select,input,label')) return;   // a row's own controls
    ACTIONS[a.dataset.act]?.(a.dataset,a);
  });
  // A click anywhere in the page folds the side menu to icons; it opens on hover (travel-skin.html).
  const mini=()=>{ document.body.classList.add('nav-mini'); localStorage.setItem('tskin_nav_mini','1'); };
  if(localStorage.getItem('tskin_nav_mini')) mini();
  document.addEventListener('pointerdown',e=>{ if(e.target.closest('.main')) mini(); });
  // Clicks inside an embedded page never reach this one, but its frame takes the focus.
  window.addEventListener('blur',()=>setTimeout(()=>{ if(document.activeElement?.closest?.('#frames')) mini(); }));
  $('btnRefresh').onclick=()=>refresh();
  $('topSearch').onkeydown=e=>{ if(e.key==='Enter') globalSearch(e.target.value); };
  document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeTop(); });
}
function openMore(){
  modal({title:'All sections',foot:'',body:`<div id="moreSheet">${NAV.map(([g,items])=>{ const on=items.filter(pageOn); return on.length?`<h5>${esc(g||'Daily work')}</h5><div class="mgrid">${on.map(p=>`<button data-page="${p}"><span class="ic">${infoOf(p).icon}</span>${esc(infoOf(p).label)}</button>`).join('')}</div>`:''; }).join('')}</div>`});
}
function globalSearch(q){ if(!lc(q)) return; Object.assign(PF,{q:q.trim(),stage:'',mine:false}); go('pipeline'); }

/* ═════════ Modals & drawers ═════════ */
function modal({title, body, foot, wide, onOpen}){
  const bg=document.createElement('div'); bg.className='modal-bg';
  bg.innerHTML=`<div class="modal ${wide?'wide':''}" role="dialog" aria-modal="true"><div class="modal-h"><h3>${title}</h3><button class="x" data-close aria-label="Close">✕</button></div>
    <div class="modal-b">${body}</div>${foot===''?'':`<div class="modal-f">${foot||'<button class="btn" data-close>Close</button>'}</div>`}</div>`;
  document.body.appendChild(bg);
  bg.addEventListener('click',e=>{ if(e.target===bg||e.target.closest('[data-close]')) bg.remove(); });
  onOpen&&onOpen(bg);
  return bg;
}
function drawer(title,sub,body,actions=''){
  closeOverlays();
  const o=document.createElement('div'); o.className='overlay';
  o.innerHTML=`<div class="drawer"><div class="drawer-h"><div class="grow"><h2>${title}</h2><div class="small muted">${sub||''}</div></div>${actions}<button class="x" data-close aria-label="Close">✕</button></div><div class="drawer-b">${body}</div></div>`;
  document.body.appendChild(o);
  o.addEventListener('click',e=>{ if(e.target===o||e.target.closest('[data-close]')) o.remove(); });
  return o;
}
function closeOverlays(){ document.querySelectorAll('.overlay,.modal-bg').forEach(x=>x.remove()); }
function closeTop(){ const all=[...document.querySelectorAll('.overlay,.modal-bg')]; all.pop()?.remove(); }
// A form modal: fields → onSave(values) (throws to show the error); a 409 with a known code asks to confirm.
function formModal({title, fields, values={}, saveLabel='Save', onSave, wide, note}){
  const fld=f=>{
    const v=values[f.k]??f.def??'';
    const req=f.req?' <span class="req">*</span>':'';
    let input;
    if(f.type==='select') input=`<select data-k="${f.k}">${f.blank!==false?`<option value="">${esc(f.blank||'—')}</option>`:''}${f.options.map(o=>{ const [val,lab]=Array.isArray(o)?o:[o,o]; return `<option value="${esc(val)}" ${String(val)===String(v)?'selected':''}>${esc(lab)}</option>`; }).join('')}</select>`;
    else if(f.type==='textarea') input=`<textarea data-k="${f.k}" placeholder="${esc(f.ph||'')}">${esc(v)}</textarea>`;
    else if(f.type==='check') return `<label class="ckl ${f.span?'span':''}" style="${f.span?'grid-column:1/-1':''}"><input type="checkbox" data-k="${f.k}" ${v?'checked':''}> ${esc(f.label)}</label>`;
    else input=`<input data-k="${f.k}" type="${f.type||'text'}" value="${esc(v)}" placeholder="${esc(f.ph||'')}" ${f.type==='number'?'step="0.01" min="0" inputmode="decimal"':''} ${f.list?`list="dl_${f.k}"`:''}>${f.list?`<datalist id="dl_${f.k}">${f.list.map(x=>`<option value="${esc(x)}">`).join('')}</datalist>`:''}`;
    return `<div class="field" style="${f.span?'grid-column:1/-1':''}"><label>${esc(f.label)}${req}</label>${input}${f.hint?`<div class="hint">${f.hint}</div>`:''}</div>`;
  };
  const m=modal({title, wide, body:`${note?`<div class="notice">${note}</div>`:''}<div class="g2">${fields.map(fld).join('')}</div><div class="err-box hidden" data-err></div>`,
    foot:`<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>${esc(saveLabel)}</button>`});
  const btn=m.querySelector('[data-save]'), errB=m.querySelector('[data-err]');
  let confirmCode=null;
  const read=()=>{ const o={}; m.querySelectorAll('[data-k]').forEach(el=>{ o[el.dataset.k]=el.type==='checkbox'?el.checked:el.value.trim(); }); return o; };
  btn.onclick=async()=>{
    const v=read();
    for(const f of fields){ if(f.req&&f.type!=='check'&&!String(v[f.k]||'').trim()){ errB.textContent=`${f.label} is required.`; errB.classList.remove('hidden'); return; } }
    if(confirmCode) v['confirm_'+confirmCode]=true;
    btn.disabled=true; errB.classList.add('hidden');
    try{ await onSave(v,m); m.remove(); }
    catch(e){
      errB.textContent=e.message; errB.classList.remove('hidden'); btn.disabled=false;
      if(e.status===409&&['possible_duplicate','overpay'].includes(e.code)){ confirmCode=e.code==='overpay'?'overpay':'duplicate'; btn.textContent='Save anyway'; btn.classList.remove('primary'); btn.classList.add('sun'); }
    }
  };
  setTimeout(()=>m.querySelector('[data-k]')?.focus(),30);
  return m;
}
// Phones show each table row as a card (the table.cards styles): every cell carries its column's name.
function labelTables(el){
  el.querySelectorAll('.tbl-wrap>table').forEach(t=>{ const h=[...t.querySelectorAll('thead th')].map(x=>x.textContent.trim()); if(!h.length){ t.classList.add('rows'); return; }
    t.classList.add('cards'); t.querySelectorAll('tbody tr').forEach(r=>[...r.children].forEach((c,i)=>{ if(!c.colSpan||c.colSpan<2) c.dataset.l=h[i]||''; if(!c.textContent.trim()) c.classList.add('nil'); }));
    const f=t.querySelector('tfoot tr'); if(f){ let i=0; [...f.children].forEach(c=>{ c.dataset.l=i?h[i]||'':''; if(!c.textContent.trim()) c.classList.add('nil'); i+=c.colSpan||1; }); } });
}
function draw(id,html){ const el=$('page-'+id); el.innerHTML=html; labelTables(el); return el; }
const head=(icon,title,sub,actions='')=>`<div class="phead"><div class="tile">${icon}</div><div><h1>${title}</h1><div class="sub">${sub}</div></div><div class="grow"></div>${actions}</div>`;
const kpi=(l,v,s,c,act)=>`<${act?'button':'div'} class="kpi" style="--k:${c}" ${act||''}><span class="l">${l}</span><span class="v">${v}</span>${s?`<span class="s">${s}</span>`:''}</${act?'button':'div'}>`;
// Keeps the cursor in a search box that redraws its page.
function searchBox(id,set){ const n=$(id); if(!n) return; n.oninput=()=>{ set(n.value); clearTimeout(searchBox.t); searchBox.t=setTimeout(()=>{ render(); const x=$(id); if(x){ x.focus(); x.setSelectionRange(x.value.length,x.value.length); } },250); }; }

/* ═════════ Dashboard ═════════ */
const ROUTE=`<svg viewBox="0 0 1200 200" preserveAspectRatio="none" aria-hidden="true"><path d="M420 170 Q760 -40 1160 60" fill="none" stroke="#fff" stroke-opacity=".28" stroke-width="2" stroke-dasharray="7 9" vector-effect="non-scaling-stroke"/></svg>`;
const personRow=(l,x='')=>`<div class="guest"><div><b>${esc(leadName(l))}</b><span class="small muted">${esc(tripLine(tripOf(l))||leadPhone(l))}</span></div>${x}<button class="btn sm" data-act="chat" data-id="${l.Id}" aria-label="Open the chat">💬</button><button class="btn sm" data-act="lead" data-id="${l.Id}">Open</button></div>`;
// The chat style in use: shown to the owner / admin when the bot is not on the Airindia flow.
function flowNote(){
  if(!isTravel()) return `<div class="notice">Travel Agency is not switched on for this account, so the travel modules are hidden. ${seesAll()?'<button class="btn sm primary" data-act="sub" data-s="modules">Open Modules</button>':'Ask the account owner to switch it on.'}</div>`;
  if(!seesAll()) return '';
  if(yes(clientRecord?.bot_reply_disabled)) return '<div class="notice">Bot replies are switched off for this account, so customers only hear from your team. <button class="btn sm" data-page="gensettings">General Settings</button></div>';
  if(!FL||FL.lt_chat_style==='airindia') return '';
  return `<div class="notice">Your WhatsApp bot is on the <b>${esc(FLOW_NAMES[FL.lt_chat_style]||FL.lt_chat_style)}</b> chat style. This dashboard is made for the Airindia flow. <button class="btn sm primary" data-act="useFlow">Use the Airindia flow</button> <button class="btn sm" data-page="chatstyle">See all styles</button></div>`;
}
async function useFlow(btn){
  btn.disabled=true;
  try{ await api(WORKER+'/live-travel/travel-settings',{method:'PUT',body:JSON.stringify({lt_chat_style:'airindia'})}); toast('The Airindia chat flow is on'); _frames.lt?.remove(); delete _frames.lt; await loadFlow(); render(); buildNav(); }
  catch(e){ toast('Not saved: '+e.message,'err'); btn.disabled=false; }
}
function renderDashboard(){
  const t=todayStr(), h=new Date().getHours(), T=pageOn('trips');
  const n=v=>GOT.leads?v:'…', none=t=>GOT.leads?t:'Loading…';   // not known yet is not zero
  const cnt=k=>leads.filter(l=>statusOf(l)===k).length, open=leads.filter(isOpen), S=k=>`data-act="pipe" data-s="${k}"`;
  const fu=leads.filter(l=>['over','today'].includes(fuState(l))), over=fu.filter(l=>fuState(l)==='over').length, wait=open.filter(waitingReply);
  const req=trips.filter(b=>tripSt(b)==='requested'), soon=trips.filter(b=>sold(b)&&depart(b)>=t&&depart(b)<=addDays(t,14)).sort((a,b)=>depart(a).localeCompare(depart(b))), owe=trips.filter(b=>due(b)>0);
  const need=open.filter(l=>withTeam(l)||waitingReply(l)).sort((a,b)=>String(b.LastCustomerMsgAt||b.LastMsgAt||'').localeCompare(String(a.LastCustomerMsgAt||a.LastMsgAt||'')));
  const won=leads.filter(l=>statusInfo(statusOf(l)).outcome==='won'&&localDay(l.TravelStatusAt).slice(0,7)===t.slice(0,7)).length;
  const list=(a,f,x)=>a.length?a.map(f).join(''):`<div class="empty">${x}</div>`, F=REP?.funnel||[], Q=REP?.unanswered||[];
  const cat=NAV.find(n=>n[0]==='Catalogue')[1].filter(pageOn);
  draw('dashboard',`
    <div class="hero">${ROUTE}<div><h1>${h<12?'Good morning':h<17?'Good afternoon':'Good evening'}, ${esc(isOwner()?staffName(myEmail):staffName(myEmail).split(' ')[0])}</h1>
      <p>${esc(fmtDate(t))} · ${n(wait.length)} waiting for a reply${T&&!tripsErr&&GOT.trips?`, ${soon.length} departing in the next 14 days`:''}</p></div>
      <div class="acts">${pageOn('live')?'<button class="btn" data-page="live">🔴 Search flights</button>':''}${pageOn('quotes')?'<button class="btn" data-act="newQuote">🗺️ New quote</button>':''}${T?'<button class="btn sun" style="color:#fff" data-act="newTrip">＋ New trip</button>':''}</div></div>
    ${flowNote()}
    <div class="card"><div class="card-h"><h3>Enquiries</h3><button class="btn sm" data-page="pipeline">Open enquiries</button></div><div class="kpis">
      ${kpi('New today',n(leads.filter(l=>localDay(l.Date||l.CreatedAt)===t).length),'','#64748B',S('new'))}
      ${kpi('Waiting for our reply',n(wait.length),'','#C2410C','data-page="inbox"')}
      ${kpi('Follow-ups due',n(fu.length),over?`<b style="color:var(--red)">${over} overdue</b>`:'','#CA8A04','data-page="followups"')}
      ${kpi('Quote sent',n(cnt('quote_sent')),'customer is deciding','#7C3AED',S('quote_sent'))}
      ${kpi('Payment pending',n(cnt('payment_pending')),'','#B4233C',S('payment_pending'))}
      ${kpi('Booked this month',n(won),'','#15803D',S('booking_closed'))}</div></div>
    ${T?`<div class="card"><div class="card-h"><h3>Trips</h3><button class="btn sm" data-page="trips">Open trips</button></div>${tripsErr?`<div class="err-box">Trips could not be loaded: ${esc(tripsErr)}</div>`:`<div class="kpis">
      ${kpi('New trip requests',GOT.trips?req.length:'…','','#E08A1E','data-page="trips"')}${kpi('Departing in 14 days',GOT.trips?soon.length:'…','','#0B63B6','data-page="trips"')}
      ${kpi('Balance to collect',GOT.trips?sumMoney(owe,due):'…',`${owe.length} trip${owe.length===1?'':'s'}`,'#B4233C','data-page="trips"')}</div>`}</div>`:''}
    <div class="row"><div class="card"><div class="card-h"><h3>Needs your team</h3><span class="small muted">${n(need.length)}</span></div>${list(need.slice(0,6),l=>personRow(l,withTeam(l)?'<span class="pill violet">With team</span>':'<span class="pill amber">Reply</span>'),none('No customer is waiting.'))}</div>
      ${T&&!tripsErr?`<div class="card"><div class="card-h"><h3>Next departures</h3></div>${list(soon.slice(0,6),b=>`<div class="guest"><div><b>${esc(b.client_name||'Customer')}</b><span class="small muted">${esc([b.package_name||b.destination,fmtShort(depart(b)),`${b.pax||1} pax`].filter(Boolean).join(' · '))}${due(b)?` · <span style="color:var(--red)">${money(due(b),b.currency)} due</span>`:''}</span></div>${tripPill(b)}</div>`,GOT.trips?'No confirmed departures in the next 14 days.':'Loading…')}</div>`:''}</div>
    ${REP?`<div class="row"><div class="card" id="botWeek"><div class="card-h"><h3>WhatsApp bot, last 7 days</h3></div>${F.map(x=>`<div style="display:flex;gap:10px;align-items:center;margin:7px 0"><span style="flex:1">${esc(x.label)}</span><div class="bar" style="width:110px"><i style="width:${Math.min(100,Number(x.pct)||0)}%"></i></div><b style="width:34px;text-align:right">${Number(x.n)||0}</b></div>`).join('')}</div>
      <div class="card" id="botSkipped"><div class="card-h"><h3>Questions the bot skipped</h3>${pageOn('chatstyle')&&Q.length?'<button class="btn sm" data-page="chatstyle">Teach the bot</button>':''}</div>${list(Q.slice(0,6),q=>`<div class="guest"><div><b>${esc(q.question)}</b>${q.count>1?`<span class="small muted">asked ${Number(q.count)} times</span>`:''}</div></div>`,'None this week.')}</div></div>`:''}
    ${cat.length?`<div class="card"><div class="card-h"><h3>Catalogue</h3><span class="small muted">What the bot offers customers</span></div><div class="flt">${cat.map(p=>`<button class="btn" data-page="${p}">${infoOf(p).icon} ${esc(infoOf(p).label)}</button>`).join('')}</div></div>`:''}`);
}

/* ═════════ Enquiries board ═════════ */
function renderPipeline(){
  const q=lc(PF.q), d=digits(q), all=leads.filter(l=>(!PF.mine||lc(l.Owner)===myEmail)&&(!q||lc(leadName(l)).includes(q)||(d.length>2&&digits(l.Phone).includes(d))||lc(tripLine(tripOf(l))).includes(q)));
  const by={}; all.forEach(l=>(by[statusOf(l)]=by[statusOf(l)]||[]).push(l));
  const cols=statuses().filter(s=>!s.hidden||by[s.key]), shown=PF.stage?cols.filter(s=>s.key===PF.stage):cols, max=PF.stage?400:50;
  const opts=k=>cols.map(s=>`<option value="${esc(s.key)}" ${s.key===k?'selected':''}>${esc(s.icon)} ${esc(s.label)}</option>`).join('');
  const card=l=>{ const k=statusOf(l), f=fuState(l), line=tripLine(tripOf(l)); return `<div class="lc ${f==='over'?'over':''}" draggable="true" data-act="lead" data-id="${l.Id}">
    <b>${esc(leadName(l))}</b>${line?`<div class="meta"><span>✈️ ${esc(line)}</span></div>`:''}
    <div class="meta"><span>${esc(leadPhone(l))}</span>${l.Owner?`<span>👤 ${esc(staffName(l.Owner))}</span>`:''}</div>
    <div class="meta">${f?`<span class="pill ${f==='over'?'red':f==='today'?'amber':'blue'}">⏰ ${esc(fuText(nextFu(l)))}</span>`:''}${withTeam(l)&&isOpen(l)?'<span class="pill violet">With team</span>':''}${waitingReply(l)&&isOpen(l)?'<span class="pill amber">Reply to customer</span>':''}${statusInfo(k).outcome==='lost'&&l.TravelLostReason?`<span class="pill gray">${esc(l.TravelLostReason)}</span>`:''}</div>
    <div class="acts"><select data-stage="${l.Id}" aria-label="Move ${esc(leadName(l))} to">${opts(k)}</select><button class="btn sm" data-act="chat" data-id="${l.Id}" aria-label="Open the chat">💬</button></div></div>`; };
  const at=document.querySelector('#page-pipeline .board')?.scrollLeft||0;
  const el=draw('pipeline',`${head('🧾','Enquiries','The same statuses as your Inbox and Status Board',`<div class="flt"><input class="inp" type="search" id="pfQ" placeholder="Name, phone, route" aria-label="Search enquiries" value="${esc(PF.q)}"><label class="ckl"><input type="checkbox" id="pfMine" ${PF.mine?'checked':''}> Mine</label><select class="inp" id="pfStage" aria-label="Status"><option value="">All statuses</option>${opts(PF.stage)}</select></div>`)}
    <div class="board">${shown.map(s=>{ const l=(by[s.key]||[]).sort((a,b)=>String(b.LastMsgAt||b.Date||'').localeCompare(String(a.LastMsgAt||a.Date||''))); return `<div class="col" style="--c:${s.c}" data-col="${esc(s.key)}"><div class="col-h">${esc(s.icon)} ${esc(s.label)}<span class="n">${l.length}</span></div><div class="col-b">${l.slice(0,max).map(card).join('')||`<div class="more">${GOT.leads?'None':'Loading…'}</div>`}${l.length>max?`<div class="more">+${l.length-max} more. Pick this status above to see them.</div>`:''}</div></div>`; }).join('')}</div>`);
  el.querySelector('.board').scrollLeft=at; searchBox('pfQ',v=>PF.q=v); $('pfMine').onchange=e=>{ PF.mine=e.target.checked; render(); }; $('pfStage').onchange=e=>{ PF.stage=e.target.value; render(); };
  el.querySelectorAll('[data-stage]').forEach(s=>s.onchange=async()=>{ await setStatus(s.dataset.stage,s.value); if(s.isConnected) s.value=statusOf(findLead(s.dataset.stage)); });
  el.querySelectorAll('.lc').forEach(c=>c.ondragstart=e=>e.dataTransfer.setData('text/plain',c.dataset.id));
  el.querySelectorAll('.col').forEach(c=>{ c.ondragover=e=>{ e.preventDefault(); c.classList.add('drop'); }; c.ondragleave=()=>c.classList.remove('drop'); c.ondrop=e=>{ e.preventDefault(); c.classList.remove('drop'); const l=findLead(e.dataTransfer.getData('text/plain')); if(l) setStatus(l.Id,c.dataset.col); }; });
}
// The same fields the Status Board and the Inbox save (chats-travel.js saveStatus).
async function setStatus(id,key,o={}){
  const l=findLead(id), s=statuses().find(x=>x.key===key); if(!l||!s||statusOf(l)===key&&!o.fu) return false;
  if(s.outcome==='lost'&&!o.asked) return void formModal({title:`${esc(leadName(l))}: ${esc(s.label)}`,fields:[{k:'r',label:'Why was it lost? (optional)',type:'select',options:LOST_REASONS,span:true}],saveLabel:'Save',onSave:async v=>{ if(!await setStatus(id,key,{asked:true,reason:v.r})) throw new Error('Not saved. Try again.'); }});
  if(key==='follow_up_pending'&&!o.fu) return void followUpForm(id);
  const now=new Date().toISOString(), from=statusOf(l), st=lc(l.Stage), patch={TravelStatus:key,TravelStatusAt:now,TravelStatusBy:myEmail};
  if(o.fu) patch.TravelFollowUpAt=o.fu;
  if(s.outcome==='lost') patch.TravelLostReason=o.reason||'';
  if(s.outcome==='won'&&!isWon(l)) patch.Stage='won'; else if(s.outcome==='lost'&&st!=='lost') patch.Stage='lost'; else if(s.outcome==='open'&&(isWon(l)||st==='lost')) patch.Stage='new';
  const log={at:now,by:myEmail,from,to:key,...(o.fu?{fu:o.fu}:{}),...(o.reason?{reason:o.reason}:{})};
  return saveLead(l,patch,`${leadName(l)}: ${s.label}`,log);
}
function followUpForm(id){
  const l=findLead(id), v=nextFu(l), was=!!document.querySelector('.overlay');
  formModal({title:`Follow up with ${esc(leadName(l))}`,values:{d:v.slice(0,10)||addDays(todayStr(),1),t:v.slice(11)},fields:[{k:'d',label:'Date',type:'date',req:true},{k:'t',label:'Time (optional)',type:'time'}],saveLabel:'Save follow-up',
    onSave:async x=>{ if(!await setStatus(id,'follow_up_pending',{fu:x.t?`${x.d}T${x.t}`:x.d})) throw new Error('Not saved. Try again.'); if(was) openLead(id); }});
}
async function followUpDone(id){
  const l=findLead(id); if(!l) return;
  // Cleared first: a done follow-up must not come back as overdue.
  if(await saveLead(l,{TravelFollowUpAt:'',...(l.ReminderDate?{ReminderDate:''}:{})})) statusOf(l)==='follow_up_pending'?setStatus(id,'follow_up_done'):toast('Follow-up done');
}
function openLead(id){
  const l=findLead(id); if(!l) return toast('This enquiry is not in your list','err');
  const k=statusOf(l), t=tripOf(l), n=waNum(isIg(l)?'':l.Phone), kv=(a,b)=>`<div><span>${a}</span><b>${esc(b||'—')}</b></div>`;
  const mine=trips.filter(b=>Number(b.lead_id)===Number(l.Id)||(!isIg(l)&&phoneKey(l.Phone).length>=8&&phoneKey(b.client_phone)===phoneKey(l.Phone)));
  const o=drawer(esc(leadName(l)),`${esc(leadPhone(l))} · enquired ${esc(fmtDate(l.Date||l.CreatedAt))}`,`
    <div class="card"><div class="card-h"><h3>Trip</h3>${withTeam(l)?'<span class="pill violet">With team</span>':''}</div>
      <div class="kv">${kv('Route',t.route)}${kv('Travel date',fmtDate(t.date)||t.date)}${t.back?kv('Return',fmtDate(t.back)||t.back):''}${kv('Travellers',t.pax||'')}${t.topic?kv('Service',t.topic):''}${kv('Handled by',l.Owner?staffName(l.Owner):'')}</div>
      <div class="flt" style="margin-top:12px">${pageOn('trips')?`<button class="btn primary" data-act="newTrip" data-id="${l.Id}">＋ Create trip</button>`:''}${pageOn('quotes')?'<button class="btn" data-act="newQuote">🗺️ New quote</button>':''}<button class="btn" data-act="fu" data-id="${l.Id}">⏰ ${nextFu(l)?`Follow-up ${esc(fuText(nextFu(l)))}`:'Set follow-up'}</button></div></div>
    <div class="card"><div class="card-h"><h3>Status</h3></div><div class="chips">${statuses().filter(x=>!x.hidden||x.key===k).map(x=>`<button class="chip ${x.key===k?'on':''}" data-mv="${esc(x.key)}">${esc(x.icon)} ${esc(x.label)}</button>`).join('')}</div>${l.TravelLostReason&&statusInfo(k).outcome==='lost'?`<p class="small muted" style="margin-top:8px">Reason: ${esc(l.TravelLostReason)}</p>`:''}</div>
    ${pageOn('trips')?`<div class="card"><div class="card-h"><h3>Trips</h3></div>${mine.length?mine.map(b=>`<div class="guest"><div><b>${esc(b.package_name||b.destination||'Trip')}</b><span class="small muted">${esc([fmtDate(depart(b)),`${b.pax||1} pax`].filter(Boolean).join(' · '))}${due(b)?` · ${money(due(b),b.currency)} due`:''}</span></div>${tripPill(b)}</div>`).join(''):'<div class="empty">No trips for this customer yet.</div>'}</div>`:''}`,
    `<button class="btn sm" data-act="chat" data-id="${l.Id}">💬 Chat</button>${n?`<a class="btn sm wa" target="_blank" rel="noopener" href="https://wa.me/${n}">WhatsApp</a>`:''}`);
  o.querySelectorAll('[data-mv]').forEach(b=>b.onclick=async()=>{ if(await setStatus(id,b.dataset.mv)&&o.isConnected) openLead(id); });
}

/* ═════════ Follow-ups ═════════ */
function renderFollowups(){
  const L=leads.filter(fuState).sort((a,b)=>nextFu(a).localeCompare(nextFu(b)));
  draw('followups',`${head('⏰','Follow-ups','Customers to get back to')}<div class="card"><div class="card-h"><h3>${L.length} follow-up${L.length===1?'':'s'}</h3><span class="small muted">${L.filter(l=>fuState(l)==='over').length} overdue</span></div>
    ${L.length?L.map(l=>{ const f=fuState(l); return personRow(l,`<span class="pill ${f==='over'?'red':f==='today'?'amber':'blue'}">${esc(fuText(nextFu(l)))}</span><button class="btn sm" data-act="fu" data-id="${l.Id}">Change</button><button class="btn sm" data-act="fuDone" data-id="${l.Id}">Done</button>`); }).join(''):`<div class="empty">${GOT.leads?'No follow-ups set. Open an enquiry to set one.':'Loading…'}</div>`}</div>`);
}

boot();
