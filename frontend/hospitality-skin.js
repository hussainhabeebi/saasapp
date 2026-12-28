/* ── 🌿 HOSPITALITY SKIN (hospitality-skin.html) ──────────────────────────────────────────────────────
   Opened instead of dashboard.html for a client whose custom_dashboard is 'hospitality'. Modelled on
   the KMC skin (kmc.js), for hill stays, and built around the Hillora chat flow
   (cloudflare-worker/hospitality-hillora.js): the bot asks for the stay details, confirms, and hands
   the guest to the team — everything after that is done here.

   1. Enquiry pipeline — LEADS.Stage, the same stages as the Inbox and the Classic pipeline for a
      hospitality account. The details the guest gave the bot are read from QualAnswers (hillora_*).
   2. Find a Stay — free stays for the guest's dates, priced and worded by the chat flow's own code.
   3. Bookings & Payments — hospitality_bookings + the payments ledger (/hospitality/skin/*).
   4. Pages opened inside as they are: Inbox, front desk calendar / stays / guests (hospitality.html),
      Campaigns, Follow-ups, Accounting, General Settings. ── */

const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
const NC=WORKER+'/nocodb';
const LEADS_TABLE='mvg6rcw0ia5qqrx';
const FULL_ROLES=['admin','general_manager'];
const SKIN='hospitality';

/* ═════════ Enquiry stages ═════════ */
// Ids are the hospitality defaults of dashboard.html / chats.html, so a card moved here moves there too.
const STAGES=[
  {key:'new',             label:'New enquiry',       icon:'🌱', c:'#64748B', when:'The guest wrote in. The chat flow has asked for their stay details.'},
  {key:'human_handover',  label:'Details received',  icon:'📝', c:'#B9803A', when:'The guest shared their details and the bot has handed over. Check availability and reply.'},
  {key:'contacted',       label:'In conversation',   icon:'💬', c:'#2563EB', when:'The team is talking with the guest.'},
  {key:'quote_sent',      label:'Options sent',      icon:'🏡', c:'#7C3AED', when:'Stay options and prices were sent. The guest is deciding.'},
  {key:'dates_confirmed', label:'Stay chosen',       icon:'📅', c:'#0E7490', when:'The guest picked a stay and dates.'},
  {key:'advance_pending', label:'Advance pending',   icon:'💳', c:'#C2570C', when:'Payment details were shared. Waiting for the advance.'},
  {key:'won',             label:'Booked',            icon:'🎉', c:'#15803D', when:'The booking is confirmed.', done:true},
  {key:'lost',            label:'Lost',              icon:'🍂', c:'#B4233C', when:'The guest will not be booking.', done:true},
];
const KNOWN=Object.fromEntries(STAGES.map(s=>[s.key,s]));
const LOST_REASONS=['No reply','Price too high','Dates not available','Booked elsewhere','Plan postponed','Only checking','Other'];
const BK={inquiry:['On hold','amber'],confirmed:['Confirmed','green'],checked_in:['Staying now','blue'],checked_out:['Checked out','gray'],cancelled:['Cancelled','red']};
const LIVE=['confirmed','checked_in','checked_out'];
const TYPES=['Resort','Homestay','Pool Villa'], GROUPS=['Mixed Group',"Bachelor's"];

/* ═════════ State ═════════ */
let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let clientId='', clientRecord=null, leadCols=new Set(), leads=[];
let A={today:'',units:[],properties:[],payments:[],bookings:[],methods:['UPI','Cash']}, hospOff=false;
let FL=null;                                    // the chat flow (GET /flow)
let page='dashboard';
const PF={q:'',mine:false,stage:''}, BF={tab:'upcoming',q:'',unit:''};
let FD={checkin:'',checkout:'',guests:'2',rooms:'1',type:'',pool:'',lead:null}, FR=null, picked=new Set();
let repMonth='';

/* ═════════ Helpers ═════════ */
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const localDay=d=>{ const x=new Date(d); if(isNaN(x)) return ''; return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; };
const todayStr=()=>A.today||localDay(new Date());   // the stays' own day (India time), from the server
function addDays(day,n){ const d=new Date(day+'T12:00:00'); d.setDate(d.getDate()+n); return localDay(d); }
function parseDate(v){ if(!v) return null; const s=String(v).trim(); const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(s)?s+'T12:00:00':/^\d{4}-\d{2}-\d{2} \d/.test(s)?s.replace(' ','T')+'Z':s); return isNaN(d)?null:d; }
function fmtDate(v){ const d=parseDate(v); return d?d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}):''; }
function fmtShort(v){ const d=parseDate(v); return d?d.toLocaleDateString('en-GB',{day:'2-digit',month:'short'}):''; }
function fmtDT(v){ const d=parseDate(v); return d?fmtShort(d)+' '+d.toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):''; }
function daysSince(v){ const d=parseDate(v); return d?Math.floor((Date.now()-d)/864e5):null; }
function initials(n){ return String(n||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?'; }
const cur=()=>String(A.units[0]?.currency||clientRecord?.deal_currency||'INR').toUpperCase();
function money(n,c){ c=String(c||cur()).toUpperCase(); return (c==='INR'?'₹':c+' ')+(Number(n)||0).toLocaleString(c==='INR'?'en-IN':'en-US',{maximumFractionDigits:2}); }
function toast(msg,kind){ const t=document.createElement('div'); t.className='toast'+(kind?' '+kind:''); t.textContent=msg; $('toasts').appendChild(t); setTimeout(()=>t.remove(),kind==='warn'?9000:kind==='err'?6500:3200); }
function parseJSON(v,fb){ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x==null?fb:x; }catch(e){ return fb; } }
const digits=s=>String(s||'').replace(/\D/g,'');
const lc=s=>String(s||'').trim().toLowerCase();
function waNum(p){ if(String(p||'').startsWith('ig:')) return ''; let d=digits(p); if(d.length===10) d='91'+d; return d.length>=10?d:''; }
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
const skin=(path,body)=>api(WORKER+'/hospitality/skin'+path,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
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
const LEAD_FIELDS=['Id','Name','Phone','Owner','SharedWith','Date','CreatedAt','LastMsgAt','LastCustomerMsgAt','Stage','Score','QualAnswers','ReminderDate','TravelLostReason','Handover','HandoverAt','OptOut'];
async function loadLeadCols(){ const m=await ncGet(`${NC}/api/v2/meta/tables/${LEADS_TABLE}`); leadCols=new Set((m.columns||[]).map(c=>c.title)); }
async function ensureLeadCol(name){ if(!leadCols.size) await loadLeadCols(); if(leadCols.has(name)) return; try{ await ncPost(`${NC}/api/v2/meta/tables/${LEADS_TABLE}/columns`,{column_name:name,title:name,uidt:'SingleLineText'}); }catch(e){} leadCols.add(name); }
async function loadLeads(){
  if(!leadCols.size) await loadLeadCols();
  const out=[];
  for(let pg=0; pg<15; pg++){
    const qs=new URLSearchParams({where:`(ClientId,eq,${clientId})`,limit:'1000',offset:String(pg*1000),sort:'-Id',fields:LEAD_FIELDS.filter(f=>leadCols.has(f)).join(',')});
    const l=(await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${qs}`)).list||[]; out.push(...l);
    if(l.length<1000) break;
  }
  return seesAll()?out:out.filter(l=>{ const o=lc(l.Owner); return !o||o===myEmail||lc(l.SharedWith).includes(myEmail); });
}
const findLead=id=>leads.find(l=>Number(l.Id)===Number(id));
const isIg=l=>String(l?.Phone||'').startsWith('ig:');
const leadName=l=>String(l?.Name||'').trim()||(isIg(l)?'Instagram guest':l?.Phone)||'Guest';
const leadPhone=l=>isIg(l)?'Instagram':(l?.Phone||'');
const phoneKey=p=>digits(p).slice(-10);
const stageOf=l=>{ const s=lc(l.Stage); return s==='converted'?'won':s||'new'; };
// The account's own pipeline when it was customised (Settings → Pipeline), else the list above.
function boardStages(){
  const p=parseJSON(clientRecord?.flow_json,{})?.pipeline; if(!Array.isArray(p)) return STAGES;
  const own=p.filter(s=>s&&s.id&&!['new','human_handover'].includes(s.id)).map(s=>({icon:'📌',c:'#7C9A83',when:'',...KNOWN[s.id],key:String(s.id),label:String(s.label||KNOWN[s.id]?.label||s.id)}));
  const shut=own.filter(s=>['won','lost'].includes(s.key));
  return [KNOWN.new,KNOWN.human_handover,...own.filter(s=>!shut.includes(s)),...['won','lost'].map(k=>shut.find(s=>s.key===k)||KNOWN[k])];
}
const stageInfo=k=>boardStages().find(s=>s.key===k)||KNOWN[k]||{key:k,label:cap(String(k).replace(/_/g,' ')),icon:'📌',c:'#94A3B8',when:''};
const cap=s=>s?s[0].toUpperCase()+s.slice(1):'';
const isOpen=l=>!['won','lost'].includes(stageOf(l));
const stageChip=k=>{ const s=stageInfo(k); return `<span class="stg" style="--c:${s.c}">${s.icon} ${esc(s.label)}</span>`; };
const waitingReply=l=>{ const i=parseDate(l.LastCustomerMsgAt), m=parseDate(l.LastMsgAt); return !!i&&(!m||m-i<1000); };
const nextFu=l=>{ const s=String(l.ReminderDate||'').replace(' ','T').slice(0,16); return /^\d{4}-\d{2}-\d{2}/.test(s)?s:''; };
const fuText=v=>fmtShort(v.slice(0,10))+(v.length>10?' '+v.slice(11):'');
function fuState(l){ const v=nextFu(l); if(!v||stageOf(l)==='lost') return ''; const d=v.slice(0,10), t=todayStr(); if(d<t) return 'over'; if(d>t) return 'later'; return v.length>10&&new Date(v)<new Date()?'over':'today'; }
// What the guest told the bot (or staff filled in).
function stayOf(l){
  const q=parseJSON(l?.QualAnswers,{})||{}, g=k=>String(q['hillora_'+k]??'').trim(), day=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)?v:'';
  return {checkin:day(g('checkin'))||day(String(q.travel_date||'')), checkout:day(g('checkout')), guests:g('guests')||g('adults'), group:g('group'), type:g('requirement'), pool:g('pool'), rooms:g('rooms'), unit:g('unit')};
}
function stayLine(s){ return [s.checkin?`${fmtShort(s.checkin)}${s.checkout?' → '+fmtShort(s.checkout):''}`:'', s.guests?`${s.guests} guest${s.guests==='1'?'':'s'}`:'', s.type, s.group].filter(Boolean).join(' · '); }
async function saveLead(l,patch,msg){
  const before={...l}; Object.assign(l,patch); render(); buildNav();
  try{
    for(const k of Object.keys(patch)) await ensureLeadCol(k);
    await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:Number(l.Id),...patch});
    tellInbox({sync:l.Id}); if(msg) toast(msg); return true;
  }catch(e){ Object.keys(l).forEach(k=>delete l[k]); Object.assign(l,before); render(); buildNav(); toast('Not saved: '+e.message,'err'); return false; }
}

/* ═════════ Bookings ═════════ */
async function loadAccounts(){
  try{ A={...A,...await skin('/accounts')}; hospOff=false; }
  catch(e){ if(e.code!=='hospitality_off') throw e; hospOff=true; }
}
const bookingOf=id=>A.bookings.find(b=>Number(b.id)===Number(id));
const unitOf=id=>A.units.find(u=>Number(u.id)===Number(id));
const unitName=id=>unitOf(id)?.name||'Stay removed';
const nights=(a,b)=>Math.round((new Date(b+'T12:00Z')-new Date(a+'T12:00Z'))/864e5);
const bkPill=s=>{ const [t,c]=BK[s]||[s,'gray']; return `<span class="pill ${c}">${esc(t)}</span>`; };
const due=b=>b.status==='cancelled'?0:b.money.balance;
const leadOf=b=>findLead(b.lead_id)||(phoneKey(b.guest_phone).length>=8?leads.find(l=>phoneKey(l.Phone)===phoneKey(b.guest_phone)):null)||null;
const bookingsOfLead=l=>A.bookings.filter(b=>Number(b.lead_id)===Number(l.Id)||(!isIg(l)&&phoneKey(l.Phone).length>=8&&phoneKey(b.guest_phone)===phoneKey(l.Phone)));
const dates=b=>`${fmtShort(b.check_in)} → ${fmtShort(b.check_out)}`;
const party=b=>`${b.adults||1} adult${Number(b.adults)>1?'s':''}${Number(b.children)?` + ${b.children} child${Number(b.children)>1?'ren':''}`:''}`;
// Totals are kept per currency: amounts in different currencies are never added together.
function sumMoney(list,f){ const by={}; list.forEach(b=>{ const c=String(b.currency||cur()).toUpperCase(); by[c]=(by[c]||0)+f(b); }); const e=Object.entries(by).filter(([,v])=>v); return e.length?e.map(([c,v])=>money(v,c)).join(' + '):money(0); }
const activeUnits=()=>A.units.filter(u=>Number(u.active));
function occupancy(day){ const n=activeUnits(); if(!n.length) return 0; const ids=new Set(A.bookings.filter(b=>LIVE.includes(b.status)&&b.check_in<=day&&b.check_out>day).map(b=>Number(b.unit_id))); return Math.round(n.filter(u=>ids.has(Number(u.id))).length*100/n.length); }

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
async function boot(){
  watchMobileChrome();
  if(!sessionToken){ location.replace('dashboard.html'); return; }
  let me;
  try{ const r=await fetch(`${WORKER}/session/me`,{headers:authH()}); me=await r.json().catch(()=>({})); if(!r.ok||!me.client_id) throw new Error('session'); }
  catch(e){ if(!navigator.onLine){ $('splash').innerHTML='<div class="empty">📴 You are offline. Connect to the internet and reload.</div>'; return; } location.replace('dashboard.html'); return; }
  clientId=String(me.client_id); clientRecord=me.client||{};
  localStorage.setItem('lv_cid',clientId);
  if(me.session_token&&!window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(me.email){ myEmail=lc(me.email); localStorage.setItem('lv_me_email',myEmail); }
  if(leaveSkin()) return;
  const [a,f,l]=await Promise.allSettled([loadAccounts(), skin('/flow').then(d=>{ FL=d; }), loadLeads().then(x=>{ leads=x; })]);
  const bad=[[a,'bookings'],[f,'chat flow'],[l,'enquiries']].filter(([r])=>r.status==='rejected');
  if(bad.length) banner(`Could not load ${bad.map(([r,n])=>`${n} (${esc(r.reason?.message||'error')})`).join(', ')}. <button class="btn sm" onclick="location.reload()">Try again</button>`);
  applyBrand(); buildNav(); wire();
  $('splash').classList.add('hidden'); $('app').classList.remove('hidden');
  go(location.hash.slice(1)||'dashboard');
  setInterval(()=>{ if(document.visibilityState==='visible'&&!busy()) refresh(true); },90000);
}
// Never redraw under someone who is typing or has a window open.
const busy=()=>!!document.querySelector('.modal-bg,.overlay')||page==='hospset'||(/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&!!document.activeElement.closest('#content'));
// Another skin was picked for the account: back to the dashboard. ?skin=preview stays here.
function leaveSkin(){
  if(new URLSearchParams(location.search).get('skin')==='preview'||String(clientRecord?.custom_dashboard||'').trim()===SKIN) return false;
  location.replace('dashboard.html'); return true;
}
async function refresh(quiet){
  try{ await Promise.all([loadAccounts(), loadLeads().then(l=>{ leads=l; })]); if(!quiet) banner(''); if(!quiet||!busy()) render(); buildNav(); if(!quiet) toast('Up to date'); }
  catch(e){ if(!quiet) toast('Could not refresh: '+e.message,'err'); }
}
async function refreshAccount(){ try{ const d=await api(`${WORKER}/session/me`); if(String(d.client_id)!==clientId||!d.client) return; clientRecord=d.client; if(leaveSkin()) return; FL=await skin('/flow'); applyBrand(); buildNav(); render(); }catch(e){} }
function banner(html){ $('loadBanner').innerHTML=html; $('loadBanner').classList.toggle('hidden',!html); }
function applyBrand(){
  const c=clientRecord||{}, name=String(c.client_name||'').trim()||'Hill Stays';
  const logo=String(c.brand_logo_url||c.logo_url||c.quote_logo_url||'').trim();
  $('brand').innerHTML=`${/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="" onerror="this.outerHTML='<div class=mark>🌿</div>'">`:'<div class="mark">🌿</div>'}<div><div class="nm">${esc(name)}</div><div class="sub">Stays & bookings</div></div>`;
  document.title=`${name} · Stays & Bookings`;
  const nm=staffName(myEmail);
  $('meAv').textContent=initials(nm); $('meName').textContent=nm; $('meRole').textContent=seesAll()?'Admin':'Team';
  $('meMenu').innerHTML=`<div class="who"><b>${esc(nm)}</b>${esc(myEmail)}</div>
    ${seesAll()?'<a href="dashboard.html?classic=1">🧭 Full dashboard</a><button data-act="skin">🎨 Dashboard skin</button>':''}
    <a href="chats.html">💬 WhatsApp inbox (full screen)</a>
    ${pageOn('gensettings')?'<button data-page="gensettings">⚙️ General Settings</button>':''}${pageOn('hospset')?'<button data-page="hospset">🌿 Hospitality Settings</button>':''}
    <button data-act="logout">🚪 Sign out</button>`;
}
function openSkinPicker(){
  if(!window.LVSkins) return toast('Still loading — try again','err');
  LVSkins.open({current:SKIN, canChange:seesAll(), token:sessionToken, onSaved:(s,pg)=>{ if(s!==SKIN){ toast('Opening your new dashboard…'); setTimeout(()=>location.replace(pg||'dashboard.html'),400); } }});
}

/* ═════════ Menu and pages ═════════ */
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
const MODULES={
  inbox:      {label:'Inbox',               icon:'💬', src:()=>`chats.html?${qsAuth()}&skin=hospitality`, frame:'chats', perm:'chats'},
  calendar:   {label:'Availability Calendar',icon:'🗓️', desk:'calendar'},
  rooms:      {label:'Stays & Rates',       icon:'🏡', desk:'rooms'},
  guests:     {label:'Guests',              icon:'🧳', desk:'guests'},
  sales:      {label:'Direct Sales',        icon:'⭐', desk:'sales', on:c=>yes(c.hospitality_pro_enabled)},
  desk:       {label:'Front Desk Settings', icon:'🛎️', desk:'settings', admin:true},
  campaigns:  {label:'Campaigns',           icon:'📣', src:()=>'broadcast.html?embed=1&fcframe=1&view=campaigns', frame:'bc', ws:'campaigns', perm:'broadcast'},
  autofu:     {label:'Auto Follow-ups',     icon:'💧', src:()=>'broadcast.html?embed=1&fcframe=1&view=followups', frame:'bc', ws:'followups', perm:'broadcast'},
  accounting: {label:'Accounting',          icon:'📒', src:()=>`accounting.html?${qsAuth()}`, perm:'accounting', admin:true, on:c=>yes(c.accounting_enabled)||['business_intelligence','marketing_pro'].includes(String(c.plan_tier||'').trim())},
  gensettings:{label:'General Settings',    icon:'⚙️', src:o=>`dashboard.html?classic=1&setonly=1&page=${encodeURIComponent(o?.sub||'settings')}`, admin:true},
};
const PAGES={
  dashboard:{label:'Dashboard',icon:'🏠',draw:()=>renderDashboard()}, pipeline:{label:'Enquiries',icon:'🧭',draw:()=>renderPipeline()}, followups:{label:'Follow-ups & Dues',icon:'⏰',draw:()=>renderFollowups()},
  finder:{label:'Find a Stay',icon:'🔎',perm:'hospitality',draw:()=>renderFinder()}, bookings:{label:'Bookings & Payments',icon:'🛏️',perm:'hospitality',draw:()=>renderBookings()},
  library:{label:'Message Library',icon:'📖',draw:()=>renderLibrary()}, reports:{label:'Reports',icon:'📊',admin:true,draw:()=>renderReports()}, hospset:{label:'Hospitality Settings',icon:'🌿',admin:true,draw:()=>renderHospSettings()},
};
const NAV=[
  ['', ['dashboard','pipeline','followups']],
  ['Stays', ['finder','calendar','bookings','rooms','guests','sales']],
  ['Messaging', ['inbox','library','campaigns','autofu']],
  ['Finance', ['reports','accounting']],
  ['Settings', ['gensettings','hospset','desk']],
];
const infoOf=p=>MODULES[p]||PAGES[p];
function pageOn(p){
  const m=infoOf(p); if(!m) return false;
  if(m.admin&&!seesAll()) return false;
  if(m.on&&!m.on(clientRecord||{})) return false;
  const perm=m.desk?'hospitality':m.perm; return !perm||hasModule(perm);
}
function navCount(p){
  if(p==='pipeline') return leads.filter(l=>stageOf(l)==='human_handover').length||'';
  if(p==='followups') return leads.filter(l=>['over','today'].includes(fuState(l))).length||'';
  if(p==='bookings') return A.bookings.filter(b=>b.status==='inquiry'&&b.check_in>=todayStr()).length||'';
  return '';
}
const _shut=new Set(parseJSON(localStorage.getItem('hskin_nav_shut'),[]));
function buildNav(){
  $('sideNav').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    const b=on.map(p=>`<button data-page="${p}" class="${p===page?'active':''}"><span class="ic">${infoOf(p).icon}</span>${esc(infoOf(p).label)}<span class="cnt">${navCount(p)}</span></button>`).join('');
    return `${g?`<button class="grp ${_shut.has(g)?'shut':''}" data-grp="${esc(g)}" aria-expanded="${!_shut.has(g)}">${esc(g)}</button>`:''}<div class="grp-b">${b}</div>`; }).join('');
  const n=activeUnits().length; $('sideFoot').textContent=`${n} stay${n===1?'':'s'} open for booking`;
  document.querySelectorAll('#bottomNav [data-page]').forEach(b=>b.classList.toggle('hidden',!pageOn(b.dataset.page)));
}
function markNav(){ document.querySelectorAll('#sideNav [data-page],#bottomNav [data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page)); }
function go(p,o={}){
  if(!pageOn(p)) p='dashboard';
  const was=page, mod=MODULES[p]; page=p;
  if(was==='gensettings'&&p!==was) refreshAccount();
  if(MODULES[was]?.desk&&!mod?.desk) refresh(true).then(()=>tellInbox({stays:true}));   // a booking, rate or stay may have changed there
  $('content').classList.toggle('framed',!!mod); $('content').scrollTop=0;
  document.querySelectorAll('.page').forEach(s=>s.classList.toggle('active',s.id===(mod?'page-frame':'page-'+p)));
  mod?showModule(p,o):PAGES[p].draw();
  markNav(); history.replaceState(null,'','#'+p);
}
function render(){ if(!MODULES[page]) PAGES[page].draw(); }

/* ── Existing pages inside the skin ── */
const _frames={}, _ready={}, _pending={}; let deskStale=false;
const frameKey=p=>MODULES[p].desk?'desk':MODULES[p].frame||p;
function showModule(p,o){
  const m=MODULES[p], key=frameKey(p); let f=_frames[key];
  if(f&&key==='desk'&&deskStale){ f.remove(); delete _frames[key]; f=null; }   // booked or paid here since: open it afresh
  const fresh=!f;
  if(fresh){
    f=_frames[key]=document.createElement('iframe'); f.title=m.label; f.setAttribute('allow','clipboard-write; microphone; camera; geolocation'); _ready[key]=false;
    f.src=m.desk?`hospitality.html?embed=1#${m.desk}`:m.src(o); f.onload=()=>{ if(key!=='chats') frameReady(key); };
    $('frames').appendChild(f); if(key==='desk') deskStale=false;
  }else if(m.desk) f.src=`hospitality.html?embed=1#${m.desk}`;                  // only the # changes: no reload
  Object.values(_frames).forEach(x=>x.classList.toggle('on',x===f));
  if(!fresh&&m.ws) tell(key,{source:'lv-dash',type:'workspace',ws:m.ws});
  if(!fresh&&p==='gensettings'&&o.sub) tell(key,{type:'set:goto',page:o.sub});
  if(key==='chats'&&o.leadId) tell('chats',{source:'lv-dashboard',leadId:o.leadId});
}
function frameReady(key){ _ready[key]=true; const m=_pending[key]; delete _pending[key]; if(m) tell(key,m); }
function tell(key,msg){ const f=_frames[key]; if(!f) return; if(!_ready[key]){ _pending[key]=msg; return; } try{ f.contentWindow.postMessage(msg,location.protocol==='file:'?'*':location.origin); }catch(e){} }
window.addEventListener('message',e=>{
  if(location.protocol!=='file:'&&e.origin!==location.origin) return;
  if(!Object.values(_frames).some(f=>f.contentWindow===e.source)) return;
  const d=e.data||{};
  if(d.source==='lv-chats'){
    if(d.type==='ready'){ if(!oldInbox()) frameReady('chats'); } else if(d.type==='openLead') openLead(d.leadId); else if(d.type==='home') go('dashboard'); else if(d.type==='menu') openMore();
    else if(d.type==='channels') go('gensettings',{sub:'channels'});
    else if(d.type==='openBooking') fromChat(()=>bookingOf(d.id),()=>openBooking(d.id)); else if(d.type==='payBooking') fromChat(()=>bookingOf(d.id),()=>paymentForm(d.id));
    else if(d.type==='stayDetails') fromChat(()=>findLead(d.leadId),()=>detailsForm(d.leadId));
    else if(d.type==='newBooking') fromChat(()=>findLead(d.leadId),()=>{ if(d.option) FD={...FD,...d.stay,lead:Number(d.leadId)}; bookingForm({lead:findLead(d.leadId),option:d.option}); });
    else if(d.type==='lead_patch'){ const l=findLead(d.leadId); if(l&&d.patch){ Object.assign(l,d.patch); buildNav(); } }
  }else if(d.source==='lv-hospdesk'){
    if(d.type==='chat') openChat(d.leadId,d.phone); else if(d.type==='lead') openLead(d.leadId); else if(d.type==='crm') openClassic(d.page);
  }else if(d.type==='set:navigate') openClassic(d.page);
});
// Right after an update the service worker may still open the copy of chats.html kept on this device,
// which does not know skin=hospitality. It is fetching the new one meanwhile: open it again, once.
let _inboxRetried=false;
function oldInbox(){
  const f=_frames.chats; let old=false; try{ old=!f.contentDocument.documentElement.classList.contains('skin-h'); }catch(e){}
  if(!old||_inboxRetried) return false;
  _inboxRetried=true; setTimeout(()=>{ f.src=f.src; },1500); return true;
}
// Asked for by the Inbox (chats-hospitality.js). A guest or booking newer than this page's copy is fetched first.
async function fromChat(has,run){ if(!has()) await refresh(true); has()?run():toast('Not found. It may belong to another teammate.','err'); }
// The Inbox shows the same bookings and guest details: tell it when they change here.
const tellInbox=m=>{ if(_ready.chats) tell('chats',{source:'lv-dashboard',...m}); };
// A page of the classic dashboard asked for by an embedded page: ours when there is one.
function openClassic(p){
  const own={home:'dashboard',leads:'pipeline',chats:'inbox',broadcast:'campaigns',accounting:'accounting'}[p];
  if(p==='logout') return logout();
  if(own&&pageOn(own)) return go(own);
  if(p==='modules'&&pageOn('gensettings')) return go('gensettings',{sub:'modules'});
  location.href='dashboard.html?classic=1&page='+encodeURIComponent(p||'home');
}
const logout=()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; };
// The guest's chat in the Inbox; WhatsApp itself when they have none here.
function openChat(leadId,phone){
  const l=findLead(leadId)||(phoneKey(phone).length>=8?leads.find(x=>phoneKey(x.Phone)===phoneKey(phone)):null), n=waNum(phone||l?.Phone);
  if((l||leadId)&&pageOn('inbox')){ closeOverlays(); return go('inbox',{leadId:l?.Id||leadId}); }
  if(n) return window.open('https://wa.me/'+n,'_blank','noopener');
  toast('No chat or phone number for this guest','err');
}

/* ── Clicks ── */
const ACTIONS={
  skin:()=>{ $('meMenu').classList.add('hidden'); openSkinPicker(); }, logout, more:()=>openMore(),
  lead:d=>openLead(d.id), booking:d=>openBooking(d.id), chat:d=>openChat(d.id,d.phone), chatCopy:async d=>{ await copyText(d.text||''); openChat(d.id,d.phone); }, copy:d=>copyText(d.text),
  newBooking:d=>bookingForm({lead:findLead(d.id)}), editBooking:d=>bookingForm({booking:bookingOf(d.id)}), pay:d=>paymentForm(d.id), refund:d=>paymentForm(d.id,'refund'), voidPay:d=>voidPayment(d.id),
  status:d=>setStatus(d.id,d.s), find:d=>findFor(findLead(d.id)), details:d=>detailsForm(d.id), fu:d=>followUpForm(d.id),
  fuDone:d=>saveLead(findLead(d.id),{ReminderDate:''},'Follow-up done'), pipe:d=>{ Object.assign(PF,{stage:d.s||'',q:'',mine:false}); go('pipeline'); }, bk:d=>{ Object.assign(BF,{tab:d.s,q:'',unit:''}); go('bookings'); },
  useFlow:(d,b)=>saveFlow({use:true},b,'The Hillora chat flow is on'), saveFlow:(d,b)=>saveFlow(flowValues(),b,'Saved'), sub:d=>go('gensettings',{sub:d.s}), classic:d=>openClassic(d.s),
  csv:()=>reportCsv(), print:()=>printReport(), optCopy:()=>sendOptions(false), optChat:()=>sendOptions(true), optSent:()=>{ const l=findLead(FD.lead); if(l) moveStage(l.Id,'quote_sent'); }, unlead:()=>{ FD.lead=null; render(); },
  book:d=>bookingForm({lead:findLead(FD.lead),option:FR?.options.find(o=>String(o.unit_id)===d.unit)}),
};
let _wired=false;
function wire(){
  if(_wired) return; _wired=true;
  document.addEventListener('click',e=>{
    const t=e.target; if(!t.closest('#meMenu')&&!t.closest('#meBtn')) $('meMenu').classList.add('hidden');
    if(t.closest('#meBtn')) return $('meMenu').classList.toggle('hidden');
    if(t.closest('[data-more]')) return openMore();
    const gr=t.closest('[data-grp]'); if(gr){ const g=gr.dataset.grp; _shut.has(g)?_shut.delete(g):_shut.add(g); localStorage.setItem('hskin_nav_shut',JSON.stringify([..._shut])); return buildNav(); }
    const pg=t.closest('[data-page]'); if(pg){ $('meMenu').classList.add('hidden'); closeOverlays(); return go(pg.dataset.page); }
    const a=t.closest('[data-act]'); if(!a||a.disabled) return;
    if(a.tagName!=='BUTTON'&&t.closest('a,select,input,label')) return;   // a row's own controls
    ACTIONS[a.dataset.act]?.(a.dataset,a);
  });
  $('btnRefresh').onclick=()=>refresh();
  $('topSearch').onkeydown=e=>{ if(e.key==='Enter') globalSearch(e.target.value); };
  document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeTop(); });
}
function openMore(){
  modal({title:'All sections',foot:'',body:`<div id="moreSheet">${NAV.map(([g,items])=>{ const on=items.filter(pageOn); return on.length?`<h5>${esc(g||'Daily work')}</h5><div class="mgrid">${on.map(p=>`<button data-page="${p}"><span class="ic">${infoOf(p).icon}</span>${esc(infoOf(p).label)}</button>`).join('')}</div>`:''; }).join('')}</div>`});
}
function globalSearch(q){
  q=lc(q); if(!q) return; const d=digits(q), hit=(n,p)=>lc(n).includes(q)||(d.length>3&&digits(p).includes(d));
  const b=pageOn('bookings')&&(A.bookings.find(x=>lc(x.ref)===q||(d&&d===String(x.id)))||A.bookings.find(x=>hit(x.guest_name,x.guest_phone))); if(b) return openBooking(b.id);
  const l=leads.find(x=>hit(x.Name,x.Phone)); l?openLead(l.Id):toast(`Nothing found for "${q}"`,'err');
}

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
const offNote=()=>hospOff?`<div class="notice">Hospitality is not switched on for this account yet, so there are no stays or bookings here. ${seesAll()?'<button class="btn sm primary" data-page="hospset">Open Hospitality Settings</button>':'Ask the account owner to switch it on.'}</div>`:'';
// Keeps the cursor in a search box that redraws its page.
function searchBox(id,set){ const n=$(id); if(!n) return; n.oninput=()=>{ set(n.value); clearTimeout(searchBox.t); searchBox.t=setTimeout(()=>{ render(); const x=$(id); if(x){ x.focus(); x.setSelectionRange(x.value.length,x.value.length); } },250); }; }

/* ═════════ Dashboard ═════════ */
const HILLS=`<svg viewBox="0 0 1200 200" preserveAspectRatio="none" aria-hidden="true"><path fill="#fff" opacity=".1" d="M0 110 Q150 20 310 95 T640 60 T930 95 T1200 40V200H0z"/><path fill="#173D2E" opacity=".35" d="M0 150 Q190 70 370 135 T760 105 T1200 120V200H0z"/><path fill="#122F24" opacity=".5" d="M0 180 Q240 125 480 170 T900 155 T1200 172V200H0z"/></svg>`;
function guestRow(b,act){ return `<div class="guest"><div><b>${esc(b.guest_name||'Guest')}</b><span class="small muted">${esc(unitName(b.unit_id))} · ${esc(dates(b))} · ${esc(party(b))}${due(b)?` · <span style="color:var(--red)">${money(due(b),b.currency)} due</span>`:''}</span></div>${act||''}<button class="btn sm" data-act="booking" data-id="${b.id}">Open</button></div>`; }
function renderDashboard(){
  const t=todayStr(), h=new Date().getHours(), desk=hasModule('hospitality');
  const cnt=k=>leads.filter(l=>stageOf(l)===k).length, open=leads.filter(isOpen);
  const arr=A.bookings.filter(b=>b.check_in===t&&['confirmed','inquiry','checked_in'].includes(b.status)), dep=A.bookings.filter(b=>b.check_out===t&&['checked_in','confirmed'].includes(b.status));
  const stay=A.bookings.filter(b=>b.status==='checked_in'), up=A.bookings.filter(b=>b.check_in>t&&['confirmed','inquiry'].includes(b.status)).sort((a,b)=>a.check_in.localeCompare(b.check_in));
  const owe=A.bookings.filter(b=>due(b)>0&&['confirmed','checked_in'].includes(b.status)), fu=leads.filter(l=>['over','today'].includes(fuState(l))), over=fu.filter(l=>fuState(l)==='over').length;
  const need=leads.filter(l=>stageOf(l)==='human_handover').sort((a,b)=>String(b.HandoverAt||b.LastMsgAt||'').localeCompare(String(a.HandoverAt||a.LastMsgAt||'')));
  const wait=open.filter(waitingReply).length, month=t.slice(0,7), mb=A.bookings.filter(b=>LIVE.includes(b.status)&&b.check_in.slice(0,7)===month);
  const days=[...Array(14)].map((_,i)=>addDays(t,i));
  const list=(a,f,none)=>a.length?a.map(f).join(''):`<div class="empty">${none}</div>`;
  draw('dashboard',`
    <div class="hero">${HILLS}<div><h1>${h<12?'Good morning':h<17?'Good afternoon':'Good evening'}, ${esc(isOwner()?staffName(myEmail):staffName(myEmail).split(' ')[0])}</h1>
      <p>${esc(fmtDate(t))}${desk&&!hospOff?` · ${arr.length} arriving, ${dep.length} leaving, ${stay.length} staying`:''}</p></div>
      <div class="acts">${desk&&!hospOff?'<button class="btn" data-page="finder">🔎 Find a stay</button><button class="btn sun" style="color:#fff" data-act="newBooking">＋ New booking</button>':''}</div></div>
    ${offNote()}${FL&&!FL.active&&seesAll()&&!hospOff?`<div class="notice">This account is on another chat flow, so guests are not asked for their stay details. <button class="btn sm primary" data-act="useFlow">Use the Hillora chat flow</button></div>`:''}
    <div class="card"><div class="card-h"><h3>Enquiries</h3><button class="btn sm" data-page="pipeline">Open enquiries</button></div><div class="kpis">
      ${kpi('New today',leads.filter(l=>localDay(l.Date||l.CreatedAt)===t).length,'','#64748B','data-act="pipe" data-s="new"')}
      ${kpi('Details received',cnt('human_handover'),'check availability','#B9803A','data-act="pipe" data-s="human_handover"')}
      ${kpi('Options sent',cnt('quote_sent'),'guest is deciding','#7C3AED','data-act="pipe" data-s="quote_sent"')}
      ${kpi('Advance pending',cnt('advance_pending'),'','#C2570C','data-act="pipe" data-s="advance_pending"')}
      ${kpi('Waiting for our reply',wait,'','#A9512F','data-page="pipeline"')}
      ${kpi('Follow-ups due',fu.length,over?`<b style="color:var(--red)">${over} overdue</b>`:'','#CA8A04','data-page="followups"')}</div></div>
    ${desk&&!hospOff?`<div class="card"><div class="card-h"><h3>Stays</h3><button class="btn sm" data-page="calendar">Calendar</button></div><div class="kpis">
      ${kpi('Arriving today',arr.length,'','#1F6F4A','data-act="bk" data-s="upcoming"')}${kpi('Staying now',stay.length,`${activeUnits().length} stays open`,'#1D5FC8','data-act="bk" data-s="inhouse"')}
      ${kpi('Occupied tonight',occupancy(t)+'%','','#0E7490')}${kpi('Balance to collect',sumMoney(owe,due),`${owe.length} booking${owe.length===1?'':'s'}`,'#B4233C','data-act="bk" data-s="due"')}
      ${seesAll()?kpi('Booked this month',sumMoney(mb,b=>b.money.total),`${mb.length} booking${mb.length===1?'':'s'} by check-in`,'#15803D','data-page="reports"'):''}</div></div>`:''}
    <div class="row"><div class="card"><div class="card-h"><h3>Guests waiting for options</h3><span class="small muted">${need.length}</span></div>
      ${list(need.slice(0,6),l=>`<div class="guest"><div><b>${esc(leadName(l))}</b><span class="small muted">${esc(stayLine(stayOf(l))||'Details are in the chat')}</span></div>${desk&&!hospOff?`<button class="btn sm primary" data-act="find" data-id="${l.Id}">Find a stay</button>`:''}<button class="btn sm" data-act="lead" data-id="${l.Id}">Open</button></div>`,'Every guest who shared their details has been answered.')}
      ${need.length>6?`<button class="btn sm" data-act="pipe" data-s="human_handover" style="margin-top:10px">All ${need.length}</button>`:''}</div>
      ${desk&&!hospOff?`<div class="card"><div class="card-h"><h3>Today</h3></div>
        ${list([...arr.map(b=>guestRow(b,b.status==='checked_in'?'<span class="pill blue">In</span>':b.status==='inquiry'?bkPill('inquiry'):`<button class="btn sm primary" data-act="status" data-id="${b.id}" data-s="checked_in">Check in</button>`)),...dep.map(b=>guestRow(b,b.status==='checked_in'?`<button class="btn sm green" data-act="status" data-id="${b.id}" data-s="checked_out">Check out</button>`:'<span class="pill gray">Leaving</span>'))],x=>x,'No arrivals or departures today.')}</div>`:''}</div>
    ${desk&&!hospOff?`<div class="row"><div class="card"><div class="card-h"><h3>Coming up</h3><button class="btn sm" data-act="bk" data-s="upcoming">All ${up.length}</button></div>${list(up.slice(0,6),b=>guestRow(b,b.status==='inquiry'?bkPill('inquiry'):''),'No upcoming bookings yet.')}</div>
      <div class="card"><div class="card-h"><h3>Next 14 nights</h3><span class="small muted">stays occupied</span></div><div class="occ">${days.map(d=>{ const o=occupancy(d); return `<div title="${esc(fmtShort(d))}: ${o}%"><span>${o||''}</span><i style="height:${o*.6}%"></i>${Number(d.slice(8))}</div>`; }).join('')}</div></div></div>`:''}`);
}

/* ═════════ Enquiries board ═════════ */
function renderPipeline(){
  const q=lc(PF.q), d=digits(q), all=leads.filter(l=>(!PF.mine||lc(l.Owner)===myEmail)&&(!q||lc(l.Name).includes(q)||(d.length>2&&digits(l.Phone).includes(d))||lc(stayLine(stayOf(l))).includes(q)));
  const by={}; all.forEach(l=>(by[stageOf(l)]=by[stageOf(l)]||[]).push(l));
  const st=boardStages(), cols=[...st,...Object.keys(by).filter(k=>!st.some(s=>s.key===k)).map(stageInfo)], shown=PF.stage?cols.filter(s=>s.key===PF.stage):cols, max=PF.stage?400:50;
  const opts=k=>cols.map(s=>`<option value="${esc(s.key)}" ${s.key===k?'selected':''}>${s.icon} ${esc(s.label)}</option>`).join('');
  const card=l=>{ const k=stageOf(l), s=stayOf(l), f=fuState(l); return `<div class="lc ${f==='over'?'over':''}" draggable="true" data-act="lead" data-id="${l.Id}">
    <b>${esc(leadName(l))}</b><div class="meta">${s.checkin?`<span>📅 ${esc(fmtShort(s.checkin))}${s.checkout?' → '+esc(fmtShort(s.checkout)):''}</span>`:''}${s.guests?`<span>👥 ${esc(s.guests)}</span>`:''}${s.type?`<span>🏡 ${esc(s.type)}</span>`:''}${s.group?`<span>${esc(s.group)}</span>`:''}</div>
    <div class="meta"><span>${esc(leadPhone(l))}</span>${l.Owner?`<span>👤 ${esc(staffName(l.Owner))}</span>`:''}</div>
    ${f||(waitingReply(l)&&isOpen(l))?`<div class="meta">${f?`<span class="pill ${f==='over'?'red':f==='today'?'amber':'blue'}">⏰ ${esc(fuText(nextFu(l)))}</span>`:''}${waitingReply(l)&&isOpen(l)?'<span class="pill amber">Reply to guest</span>':''}</div>`:''}
    ${k==='lost'&&l.TravelLostReason?`<div class="meta"><span class="pill gray">${esc(l.TravelLostReason)}</span></div>`:''}
    <div class="acts"><select data-stage="${l.Id}" aria-label="Move ${esc(leadName(l))} to">${opts(k)}</select><button class="btn sm" data-act="chat" data-id="${l.Id}" aria-label="Open the chat">💬</button>${pageOn('finder')&&k==='human_handover'?`<button class="btn sm primary" data-act="find" data-id="${l.Id}">Find a stay</button>`:''}</div></div>`; };
  const el=draw('pipeline',`${head('🧭','Enquiries','From the first message to a confirmed booking',`<div class="flt"><input class="inp" type="search" id="pfQ" placeholder="Name, phone, stay type" aria-label="Search enquiries" value="${esc(PF.q)}"><label class="ckl"><input type="checkbox" id="pfMine" ${PF.mine?'checked':''}> Mine</label><select class="inp" id="pfStage" aria-label="Stage"><option value="">All stages</option>${opts(PF.stage)}</select></div>`)}
    <div class="board">${shown.map(s=>{ const l=(by[s.key]||[]).sort((a,b)=>String(b.LastMsgAt||b.Date||'').localeCompare(String(a.LastMsgAt||a.Date||''))); return `<div class="col" style="--c:${s.c}" data-col="${esc(s.key)}"><div class="col-h" title="${esc(s.when)}">${s.icon} ${esc(s.label)}<span class="n">${l.length}</span></div><div class="col-b">${l.slice(0,max).map(card).join('')||'<div class="more">None</div>'}${l.length>max?`<div class="more">+${l.length-max} more. Pick this stage above to see them.</div>`:''}</div></div>`; }).join('')}</div>`);
  searchBox('pfQ',v=>PF.q=v); $('pfMine').onchange=e=>{ PF.mine=e.target.checked; render(); }; $('pfStage').onchange=e=>{ PF.stage=e.target.value; render(); };
  el.querySelectorAll('[data-stage]').forEach(s=>s.onchange=async()=>{ await moveStage(s.dataset.stage,s.value); if(s.isConnected) s.value=stageOf(findLead(s.dataset.stage)); });
  el.querySelectorAll('.lc').forEach(c=>c.ondragstart=e=>e.dataTransfer.setData('text/plain',c.dataset.id));
  el.querySelectorAll('.col').forEach(c=>{ c.ondragover=e=>{ e.preventDefault(); c.classList.add('drop'); }; c.ondragleave=()=>c.classList.remove('drop'); c.ondrop=e=>{ e.preventDefault(); c.classList.remove('drop'); const l=findLead(e.dataTransfer.getData('text/plain')); if(l) moveStage(l.Id,c.dataset.col); }; });
}
async function moveStage(id,key,o={}){
  const l=findLead(id); if(!l||stageOf(l)===key) return;
  if(key==='lost'&&!o.reason) return void formModal({title:`Mark ${esc(leadName(l))} as lost`,fields:[{k:'r',label:'Reason',type:'select',options:LOST_REASONS,req:true,span:true}],saveLabel:'Mark as lost',onSave:async v=>{ if(!await moveStage(id,key,{reason:v.r})) throw new Error('Not saved. Try again.'); }});
  // Booked needs a booking behind it, so the dates are blocked and the money is tracked.
  if(key==='won'&&!o.ok&&pageOn('bookings')&&!hospOff&&!bookingsOfLead(l).some(b=>LIVE.includes(b.status))){
    return void modal({title:'No confirmed booking yet',body:`<p>${esc(leadName(l))} has no confirmed booking, so the stay is still open for others on those dates.</p>`,foot:'<button class="btn" data-any>Move anyway</button><button class="btn primary" data-book>Create the booking</button>',
      onOpen:m=>{ m.querySelector('[data-any]').onclick=()=>{ m.remove(); moveStage(id,key,{ok:true}); }; m.querySelector('[data-book]').onclick=()=>{ m.remove(); bookingForm({lead:l}); }; }});
  }
  return saveLead(l,{Stage:key,...(o.reason?{TravelLostReason:o.reason}:{})},`${leadName(l)}: ${stageInfo(key).label}`);
}
function openLead(id){
  const l=findLead(id); if(!l) return toast('This enquiry is not in your list','err');
  const k=stageOf(l), s=stayOf(l), n=waNum(isIg(l)?'':l.Phone), bs=pageOn('bookings')?bookingsOfLead(l):[], kv=(a,b)=>`<div><span>${a}</span><b>${esc(b||'—')}</b></div>`;
  const o=drawer(esc(leadName(l)),`${esc(leadPhone(l))} · enquired ${esc(fmtDate(l.Date||l.CreatedAt))}`,`
    <div class="card"><div class="card-h"><h3>Stay details</h3><button class="btn sm" data-act="details" data-id="${id}">Edit</button></div>
      <div class="kv">${kv('Check-in',fmtDate(s.checkin))}${kv('Check-out',fmtDate(s.checkout))}${kv('Guests',s.guests)}${kv('Group',s.group)}${kv('Stay type',s.type)}${s.pool?kv('Pool',s.pool):''}${s.unit?kv('Asked about',s.unit):''}${kv('Handled by',l.Owner?staffName(l.Owner):'')}</div>
      <div class="flt" style="margin-top:12px">${pageOn('finder')&&!hospOff?`<button class="btn primary" data-act="find" data-id="${id}">🔎 Find a stay</button><button class="btn" data-act="newBooking" data-id="${id}">＋ Booking</button>`:''}<button class="btn" data-act="fu" data-id="${id}">⏰ ${nextFu(l)?`Follow-up ${esc(fuText(nextFu(l)))}`:'Set follow-up'}</button></div></div>
    <div class="card"><div class="card-h"><h3>Stage</h3>${stageChip(k)}</div><div class="chips">${boardStages().map(x=>`<button class="chip ${x.key===k?'on':''}" data-mv="${esc(x.key)}" title="${esc(x.when)}">${x.icon} ${esc(x.label)}</button>`).join('')}</div><p class="small muted" style="margin-top:8px">${esc(stageInfo(k).when)}${k==='lost'&&l.TravelLostReason?` Reason: ${esc(l.TravelLostReason)}.`:''}</p></div>
    ${pageOn('bookings')&&!hospOff?`<div class="card"><div class="card-h"><h3>Bookings</h3></div>${bs.length?bs.map(b=>guestRow(b,bkPill(b.status))).join(''):'<div class="empty">No bookings for this guest yet.</div>'}</div>`:''}`,
    `<button class="btn sm" data-act="chat" data-id="${id}">💬 Chat</button>${n?`<a class="btn sm wa" target="_blank" rel="noopener" href="https://wa.me/${n}">WhatsApp</a>`:''}`);
  o.querySelectorAll('[data-mv]').forEach(b=>b.onclick=async()=>{ if(await moveStage(id,b.dataset.mv)&&o.isConnected) openLead(id); });
}
function detailsForm(id){
  const l=findLead(id), s=stayOf(l);
  formModal({title:'Stay details',values:s,fields:[{k:'checkin',label:'Check-in',type:'date'},{k:'checkout',label:'Check-out',type:'date'},{k:'guests',label:'Number of guests',type:'number'},{k:'rooms',label:'Rooms',type:'number'},{k:'group',label:'Group type',type:'select',options:GROUPS},{k:'type',label:'Stay type',type:'select',options:TYPES}],
    onSave:async v=>{
      if(v.checkin&&v.checkout&&v.checkout<=v.checkin) throw new Error('Check-out must be after check-in.');
      const q={...(parseJSON(l.QualAnswers,{})||{})}, put=(k,x)=>{ x?q[k]=x:delete q[k]; };
      // Same keys the chat flow writes (hilloraQual), so the bot and the team read one set of answers.
      [['checkin'],['checkout'],['guests'],['rooms'],['group'],['type','requirement']].forEach(([k,to])=>put('hillora_'+(to||k),v[k]));
      put('travel_date',v.checkin); put('travel_month',v.checkin.slice(0,7)); put('adults',v.guests); put('rooms',v.rooms); if(v.guests!==s.guests) delete q.hillora_adults;
      if(!await saveLead(l,{QualAnswers:JSON.stringify(q)},'Stay details saved')) throw new Error('Not saved. Try again.');
      openLead(id);
    }});
}
function followUpForm(id){
  const l=findLead(id), v=nextFu(l);
  formModal({title:`Follow up with ${esc(leadName(l))}`,values:{d:v.slice(0,10)||addDays(todayStr(),1),t:v.slice(11)},fields:[{k:'d',label:'Date',type:'date',req:true},{k:'t',label:'Time (optional)',type:'time'}],saveLabel:'Save follow-up',
    onSave:async x=>{ if(!await saveLead(l,{ReminderDate:x.t?`${x.d}T${x.t}`:x.d},'Follow-up saved')) throw new Error('Not saved. Try again.'); if(document.querySelector('.overlay')) openLead(id); }});
}

/* ═════════ Follow-ups & dues ═════════ */
function renderFollowups(){
  const L=leads.filter(fuState).sort((a,b)=>nextFu(a).localeCompare(nextFu(b))), t=todayStr();
  const D=pageOn('bookings')?A.bookings.filter(b=>due(b)>0&&['confirmed','checked_in'].includes(b.status)&&b.check_in<=addDays(t,30)).sort((a,b)=>a.check_in.localeCompare(b.check_in)):[];
  draw('followups',`${head('⏰','Follow-ups & Dues','Guests to get back to, and balances for stays in the next 30 days')}
    <div class="row"><div class="card"><div class="card-h"><h3>Follow-ups</h3><span class="small muted">${L.filter(l=>fuState(l)==='over').length} overdue</span></div>
      ${L.length?L.map(l=>{ const f=fuState(l); return `<div class="guest"><div><b>${esc(leadName(l))}</b><span class="small muted">${esc(stayLine(stayOf(l))||leadPhone(l))}</span></div><span class="pill ${f==='over'?'red':f==='today'?'amber':'blue'}">${esc(fuText(nextFu(l)))}</span><button class="btn sm" data-act="fuDone" data-id="${l.Id}">Done</button><button class="btn sm" data-act="lead" data-id="${l.Id}">Open</button></div>`; }).join(''):'<div class="empty">No follow-ups set. Open an enquiry to set one.</div>'}</div>
    ${pageOn('bookings')&&!hospOff?`<div class="card"><div class="card-h"><h3>Balances due</h3><b>${sumMoney(D,due)}</b></div>${D.length?D.map(b=>`<div class="guest"><div><b>${esc(b.guest_name||'Guest')}</b><span class="small muted">${esc(unitName(b.unit_id))} · ${esc(dates(b))}</span></div><b class="nowrap" style="color:var(--red)">${money(due(b),b.currency)}</b><button class="btn sm" data-act="chatCopy" data-id="${b.lead_id||''}" data-phone="${esc(b.guest_phone||'')}" data-text="${esc(msgFor('balance',{b}))}">Copy reminder & chat</button><button class="btn sm primary" data-act="pay" data-id="${b.id}">Payment</button></div>`).join(''):'<div class="empty">No balances due for stays in the next 30 days.</div>'}</div>`:''}</div>`);
}

/* ═════════ Find a stay ═════════ */
function findFor(l){
  if(!l) return; const s=stayOf(l);
  FD={checkin:s.checkin,checkout:s.checkout,guests:s.guests||'2',rooms:s.rooms||'1',type:s.type,pool:s.pool,lead:Number(l.Id)}; FR=null; picked=new Set();
  closeOverlays(); go('finder'); if(FD.checkin&&FD.checkout) runFinder();
}
async function runFinder(){
  const qs=new URLSearchParams({checkin:FD.checkin,checkout:FD.checkout,guests:FD.guests,rooms:FD.rooms,type:FD.type,pool:FD.pool,...(FD.lead?{lead_id:FD.lead}:{})}), key=runFinder.key=String(qs);
  FR={loading:true,options:[]}; if(page==='finder') render();
  let r; try{ r=await skin('/options?'+qs); }catch(e){ r={error:e.message,options:[]}; }
  if(runFinder.key!==key) return;
  FR=r; picked=new Set(r.options.slice(0,3).map(o=>String(o.unit_id))); if(page==='finder') render();
}
function renderFinder(){
  const l=findLead(FD.lead), sel=(k,list,any)=>`<select data-fd="${k}"><option value="">${any}</option>${list.map(x=>`<option ${FD[k]===x?'selected':''}>${esc(x)}</option>`).join('')}</select>`, inp=(k,t)=>`<input data-fd="${k}" type="${t}" ${t==='number'?'min="1"':''} value="${esc(FD[k])}">`;
  const el=draw('finder',`${head('🔎','Find a Stay','Free stays for the guest’s dates, at today’s rates')}${offNote()}
    <form class="card" id="fdForm">${l?`<div class="notice ok" style="margin-bottom:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span class="grow">For <b>${esc(leadName(l))}</b>${stayOf(l).group?` · ${esc(stayOf(l).group)}`:''}</span><button type="button" class="btn sm" data-act="lead" data-id="${l.Id}">Open enquiry</button><button type="button" class="btn sm" data-act="unlead">Remove guest</button></div>`:''}
      <div class="g3"><div class="field"><label>Check-in</label>${inp('checkin','date')}</div><div class="field"><label>Check-out</label>${inp('checkout','date')}</div><div class="field"><label>Guests</label>${inp('guests','number')}</div>
      <div class="field"><label>Rooms</label>${inp('rooms','number')}</div><div class="field"><label>Stay type (shown first)</label>${sel('type',TYPES,'Any')}</div><div class="field"><label>Pool (shown first)</label>${sel('pool',['With Pool','Without Pool'],'Any')}</div></div>
      <button class="btn primary" style="margin-top:14px">Check availability</button></form>
    ${!FR?'':FR.loading?'<div class="empty">Checking…</div>':FR.error?`<div class="err-box">${esc(FR.error)}</div>`:!FR.options.length?`<div class="card"><div class="card-h"><h3>Nothing free for these dates</h3></div><div class="wa-prev">${esc(FR.none)}</div><button class="btn" style="margin-top:12px" data-act="copy" data-text="${esc(FR.none)}">Copy message</button></div>`
      :`<div class="phead"><div><b>${FR.options.length} free</b><div class="small muted">Tick the ones to send. The message is worded like the chat flow’s.</div></div><div class="grow"></div>${l?`<button class="btn primary" data-act="optChat">Copy options & open chat</button><button class="btn" data-act="optSent">Mark options sent</button>`:'<button class="btn primary" data-act="optCopy">Copy options</button>'}</div>
      <div class="stays">${FR.options.map(o=>{ const u=unitOf(o.unit_id), on=picked.has(String(o.unit_id)); return `<div class="stay ${on?'on':''}"><label class="ckl"><input type="checkbox" data-pick="${o.unit_id}" ${on?'checked':''}><h4>${esc(o.name)}</h4></label><div class="small muted">${esc([o.property,o.type,o.sleeps?`${o.sleeps} adults per room`:''].filter(Boolean).join(' · '))}</div>${u?.amenities?`<div class="small">${esc(String(u.amenities).replace(/\s*\n\s*/g,', ').slice(0,120))}</div>`:''}
        <div class="price">${o.quote.priced?money(o.quote.total,o.quote.currency):'Rate not set'}</div>${o.quote.priced?`<div class="small muted">${money(o.quote.per_night,o.quote.currency)} a night × ${o.quote.nights}${o.quote.rooms>1?` × ${o.quote.rooms} rooms`:''}</div>`:''}<button class="btn" data-act="book" data-unit="${o.unit_id}">Book this stay</button></div>`; }).join('')}</div>`}`);
  el.querySelectorAll('[data-fd]').forEach(i=>i.onchange=()=>{ FD[i.dataset.fd]=i.value; });
  $('fdForm').onsubmit=e=>{ e.preventDefault(); el.querySelectorAll('[data-fd]').forEach(i=>FD[i.dataset.fd]=i.value); if(!FD.checkin||!(FD.checkout>FD.checkin)) return toast('Choose a check-in and a later check-out date','err'); runFinder(); };
  el.querySelectorAll('[data-pick]').forEach(c=>c.onchange=()=>{ c.checked?picked.add(c.dataset.pick):picked.delete(c.dataset.pick); c.closest('.stay').classList.toggle('on',c.checked); });
}
async function sendOptions(chat){
  const list=(FR?.options||[]).filter(o=>picked.has(String(o.unit_id))); if(!list.length) return toast('Tick at least one stay','err');
  await copyText([FR.header,...list.map((o,i)=>o.text.replace('{n}',i+1)),'Please tell us which one you like, and we will hold it for you. 😊'].join('\n\n'));
  if(chat) openChat(FD.lead);
}

/* ═════════ Bookings & payments ═════════ */
const BTABS={upcoming:['Upcoming',b=>b.check_in>=todayStr()&&['confirmed','inquiry'].includes(b.status)],inhouse:['Staying now',b=>b.status==='checked_in'],due:['Balance due',b=>due(b)>0&&['confirmed','checked_in','checked_out'].includes(b.status)],past:['Past',b=>b.status==='checked_out'||(b.check_out<todayStr()&&b.status!=='cancelled')],cancelled:['Cancelled',b=>b.status==='cancelled'],payments:['Payments',()=>false]};
function payTable(list,one){ return list.length?`<div class="tbl-wrap"><table><thead><tr>${one?'':'<th>Guest</th>'}<th>Date</th><th>Type</th><th>Method</th><th>Reference / note</th><th class="num">Amount</th><th></th></tr></thead><tbody>${list.map(p=>{ const b=bookingOf(p.booking_id); return `<tr class="${p.status==='void'?'off':''}">${one?'':`<td><b>${esc(b?.guest_name||'Booking removed')}</b><div class="small muted">${esc(b?.ref||'#'+p.booking_id)}</div></td>`}<td class="nowrap">${esc(fmtDT(p.created_at))}</td><td>${{deposit:'Advance',balance:'Payment',extra:'Extras',refund:'Refund'}[p.kind]||esc(p.kind)}${p.status!=='paid'?` <span class="pill gray">${p.status==='void'?'Cancelled entry':esc(p.status)}</span>`:''}</td><td>${esc(p.method||'')}</td><td class="small">${esc([p.ref,p.note].filter(Boolean).join(' · '))}</td><td class="num b">${p.kind==='refund'?'−':''}${money(p.amount,b?.currency)}</td><td>${seesAll()&&p.status!=='void'?`<button class="btn sm danger" data-act="voidPay" data-id="${p.id}">Cancel entry</button>`:''}</td></tr>`; }).join('')}</tbody></table></div>`:'<div class="card empty">No payments recorded yet.</div>'; }
function renderBookings(){
  const q=lc(BF.q), d=digits(q), hit=b=>(!BF.unit||String(b.unit_id)===BF.unit)&&(!q||lc(b.guest_name).includes(q)||lc(b.ref).includes(q)||lc(unitName(b.unit_id)).includes(q)||(d.length>2&&digits(b.guest_phone).includes(d)));
  const L=A.bookings.filter(BTABS[BF.tab][1]).filter(hit); if(!['past','cancelled'].includes(BF.tab)) L.sort((a,b)=>a.check_in.localeCompare(b.check_in));
  const pays=A.payments.filter(p=>{ const b=bookingOf(p.booking_id); return b?hit(b):!q&&!BF.unit; });
  draw('bookings',`${head('🛏️','Bookings & Payments','Every stay, what is paid and what is due','<button class="btn primary" data-act="newBooking">＋ New booking</button>')}${offNote()}
    <div class="flt"><input class="inp" type="search" id="bfQ" placeholder="Guest, phone, booking no. or stay" aria-label="Search bookings" value="${esc(BF.q)}" style="width:270px"><select class="inp" id="bfU" aria-label="Stay"><option value="">All stays</option>${A.units.map(u=>`<option value="${u.id}" ${BF.unit===String(u.id)?'selected':''}>${esc(u.name)}</option>`).join('')}</select></div>
    <div class="tabs">${Object.entries(BTABS).map(([k,[t,f]])=>`<button class="${k===BF.tab?'on':''}" data-act="bk" data-s="${k}">${t}${k==='payments'?'':` (${A.bookings.filter(f).length})`}</button>`).join('')}</div>
    ${BF.tab==='payments'?payTable(pays.slice(0,300)):L.length?`<div class="tbl-wrap"><table><thead><tr><th>Guest</th><th>Stay</th><th>Dates</th><th>Status</th><th class="num">Total</th><th class="num">Received</th><th class="num">Balance</th><th></th></tr></thead><tbody>${L.slice(0,300).map(b=>`<tr class="click" data-act="booking" data-id="${b.id}"><td><b>${esc(b.guest_name||'Guest')}</b><div class="small muted">${esc(b.ref)} · ${esc(b.guest_phone||'no phone')}</div></td><td>${esc(unitName(b.unit_id))}<div class="small muted">${esc(party(b))}</div></td><td class="nowrap">${esc(dates(b))}<div class="small muted">${b.nights} night${b.nights===1?'':'s'}</div></td><td>${bkPill(b.status)}</td><td class="num">${money(b.money.total,b.currency)}</td><td class="num">${money(b.money.received-b.money.refunded,b.currency)}</td><td class="num b" ${due(b)?'style="color:var(--red)"':''}>${money(due(b),b.currency)}</td>
      <td class="nowrap">${['confirmed','inquiry','checked_in','checked_out'].includes(b.status)&&due(b)?`<button class="btn sm" data-act="pay" data-id="${b.id}">Payment</button>`:''}</td></tr>`).join('')}</tbody><tfoot><tr><td colspan="4">${L.length} booking${L.length===1?'':'s'}</td><td class="num">${sumMoney(L,b=>b.money.total)}</td><td class="num">${sumMoney(L,b=>b.money.received-b.money.refunded)}</td><td class="num">${sumMoney(L,due)}</td><td></td></tr></tfoot></table></div>${L.length>300?'<div class="small muted">Showing the first 300. Search to narrow the list.</div>':''}`:'<div class="card empty">No bookings here.</div>'}`);
  searchBox('bfQ',v=>BF.q=v); $('bfU').onchange=e=>{ BF.unit=e.target.value; render(); };
}
// Read everything again after a change, so every figure on screen follows.
async function reload(){ deskStale=true; try{ await loadAccounts(); tellInbox({stays:true}); }catch(e){ toast('Saved, but the list could not be refreshed: '+e.message,'warn'); } render(); buildNav(); }
function openBooking(id){
  const b=bookingOf(id); if(!b) return toast('Booking not found','err');
  const l=leadOf(b), m=b.money, kv=(a,v)=>`<div><span>${a}</span><b>${v}</b></div>`, chat=`data-id="${l?.Id||''}" data-phone="${esc(b.guest_phone||'')}"`, btn=(s,t,c='')=>`<button class="btn ${c}" data-act="status" data-id="${id}" data-s="${s}">${t}</button>`;
  const o=drawer(esc(b.guest_name||'Guest'),`${esc(b.ref)} · ${esc(b.guest_phone||'no phone')}`,`
    <div class="card"><div class="card-h"><h3>${esc(unitName(b.unit_id))}</h3>${bkPill(b.status)}</div><div class="kv">${kv('Check-in',esc(fmtDate(b.check_in)))}${kv('Check-out',esc(fmtDate(b.check_out)))}${kv('Nights',b.nights)}${kv('Guests',esc(party(b)))}</div>${b.notes?`<p class="small" style="margin-top:10px;white-space:pre-line">${esc(b.notes)}</p>`:''}
      <div class="flt" style="margin-top:12px">${b.status==='inquiry'?btn('confirmed','Confirm booking','primary'):''}${b.status==='confirmed'?btn('checked_in','Check in','primary'):''}${b.status==='checked_in'?btn('checked_out','Check out','primary'):''}<button class="btn" data-act="editBooking" data-id="${id}">Edit</button>${['inquiry','confirmed'].includes(b.status)?btn('cancelled','Cancel booking','danger'):''}</div></div>
    <div class="card"><div class="card-h"><h3>Money</h3><div class="flt">${b.status!=='cancelled'?`<button class="btn sm primary" data-act="pay" data-id="${id}">＋ Payment</button>`:''}${m.received>m.refunded?`<button class="btn sm" data-act="refund" data-id="${id}">Refund</button>`:''}</div></div>
      <div class="kv">${kv('Total',money(m.total,b.currency))}${m.extras?kv('of which extras',money(m.extras,b.currency)):''}${kv('Received',money(m.received,b.currency))}${m.refunded?kv('Refunded',money(m.refunded,b.currency)):''}${kv('Balance',money(due(b),b.currency))}</div><div style="margin-top:12px">${A.payments.some(p=>Number(p.booking_id)===Number(id))?payTable(A.payments.filter(p=>Number(p.booking_id)===Number(id)),true):`<p class="small muted">${Number(b.deposit_amount)?`Advance of ${money(b.deposit_amount,b.currency)} was entered on the booking.`:'No payments recorded yet.'}</p>`}</div></div>
    <div class="card"><div class="card-h"><h3>Message the guest</h3></div><div class="flt">${['confirm',...(due(b)?['balance']:[]),'arrival','thanks'].map(k=>`<button class="btn sm" data-act="chatCopy" ${chat} data-text="${esc(msgFor(k,{b}))}">${esc(MSG[k][0])}</button>`).join('')}</div><p class="small muted" style="margin-top:8px">Copies the message and opens the chat, so you can read it before sending.</p></div>`,
    `${l?`<button class="btn sm" data-act="lead" data-id="${l.Id}">Enquiry</button>`:''}<button class="btn sm" data-act="chat" ${chat}>💬 Chat</button>`);
  labelTables(o);
}
async function setStatus(id,s,ok){
  const b=bookingOf(id); if(!b) return;
  if(s==='cancelled'&&!ok) return void modal({title:'Cancel this booking?',body:`<p>The dates open up again for ${esc(unitName(b.unit_id))}.${b.money.received>b.money.refunded?` ${money(b.money.received-b.money.refunded,b.currency)} has been received; record any refund separately.`:''}</p>`,foot:'<button class="btn" data-close>Keep booking</button><button class="btn danger fill" data-yes>Cancel booking</button>',onOpen:m=>m.querySelector('[data-yes]').onclick=()=>{ m.remove(); setStatus(id,s,true); }});
  try{ await api(WORKER+'/hospitality/bookings',{method:'PATCH',body:JSON.stringify({id:Number(id),status:s})}); }catch(e){ return toast('Not saved: '+e.message,'err'); }
  toast(`${b.guest_name||'Booking'}: ${BK[s][0]}`); const was=!!document.querySelector('.overlay'); await reload();
  if(s==='confirmed') await leadBooked(leadOf(b)); if(was&&bookingOf(id)) openBooking(id);
}
const leadBooked=async l=>{ if(l&&stageOf(l)!=='won') await saveLead(l,{Stage:'won'}); };
// Same nightly rule as the server: the weekend rate on Saturday and Sunday nights.
function rateFor(u,a,b){ let t=0; if(u) for(let d=a;d<b;d=addDays(d,1)){ const w=new Date(d+'T12:00').getDay(); t+=(w===0||w===6)&&Number(u.weekend_rate)?Number(u.weekend_rate):Number(u.base_rate)||0; } return t; }
function bookingForm({booking:b,lead:l,option:o}={}){
  if(hospOff||!A.units.length) return toast(hospOff?'Switch Hospitality on first, in Hospitality Settings':'Add your stays first, in Stays & Rates','err');
  const s=stayOf(l), ci=b?.check_in||(o&&FD.checkin)||s.checkin||todayStr(), co=b?.check_out||(o&&FD.checkout)||(s.checkout>ci?s.checkout:'')||addDays(ci,1);
  const v=b?{...b}:{unit_id:o?.unit_id||activeUnits()[0]?.id||A.units[0].id,check_in:ci,check_out:co,guest_name:l?.Name||'',guest_phone:l&&!isIg(l)?l.Phone:'',adults:(o&&FD.guests)||s.guests||2,children:0,status:'confirmed',total_amount:o?.quote.total||'',notes:o?.quote.rooms>1?`${o.quote.rooms} rooms`:'',method:'UPI'};
  let typed=!!b||!!o?.quote.priced;
  const m=formModal({title:b?`Edit ${esc(b.ref)}`:'New booking',wide:true,values:v,saveLabel:b?'Save booking':'Create booking',fields:[
    {k:'unit_id',label:'Stay',type:'select',blank:false,options:A.units.filter(u=>Number(u.active)||Number(u.id)===Number(v.unit_id)).map(u=>[u.id,u.name])},{k:'status',label:'Status',type:'select',blank:false,options:(b?Object.keys(BK):['confirmed','inquiry']).map(k=>[k,BK[k][0]]),hint:'On hold does not block the dates.'},
    {k:'check_in',label:'Check-in',type:'date',req:true},{k:'check_out',label:'Check-out',type:'date',req:true},{k:'guest_name',label:'Guest name',req:true},{k:'guest_phone',label:'WhatsApp number'},{k:'adults',label:'Adults',type:'number'},{k:'children',label:'Children',type:'number'},{k:'total_amount',label:'Total for the stay',type:'number'},
    ...(b?[]:[{k:'advance',label:'Advance received',type:'number'},{k:'method',label:'Paid by',type:'select',blank:false,options:A.methods},{k:'ref',label:'Payment reference'}]),{k:'notes',label:'Notes',type:'textarea',span:true}],
    onSave:async x=>{
      if(!(x.check_out>x.check_in)) throw new Error('Check-out must be after check-in.');
      const adv=Number(x.advance)||0, total=Number(x.total_amount)||0; if(adv>total) throw new Error('The advance is more than the total.');
      const u=unitOf(x.unit_id), n=nights(x.check_in,x.check_out), body={unit_id:Number(x.unit_id),status:x.status,check_in:x.check_in,check_out:x.check_out,guest_name:x.guest_name,guest_phone:x.guest_phone,adults:Number(x.adults)||1,children:Number(x.children)||0,total_amount:total,rate_per_night:Math.round(total/n),notes:x.notes};
      let id=b?.id;
      if(b) await api(WORKER+'/hospitality/bookings',{method:'PATCH',body:JSON.stringify({id:Number(b.id),...body})});
      else{
        id=(await api(WORKER+'/hospitality/bookings',{method:'POST',body:JSON.stringify({...body,currency:u?.currency||cur(),lead_id:l?.Id||null})})).Id;
        // The booking exists from here on: a payment that fails must not make staff create it twice.
        if(adv) try{ await skin('/payments',{booking_id:id,kind:'deposit',amount:adv,method:x.method,ref:x.ref}); }catch(e){ toast(`The booking is saved, but not the advance: ${e.message}. Add it from the booking.`,'warn'); }
      }
      await reload(); if(x.status==='confirmed') await leadBooked(l||leadOf(bookingOf(id)||{})); closeOverlays(); toast(b?'Booking saved':'Booking created'); if(bookingOf(id)) openBooking(id);
    }});
  const f=k=>m.querySelector(`[data-k="${k}"]`), calc=()=>{ if(!typed&&f('check_out').value>f('check_in').value) f('total_amount').value=rateFor(unitOf(f('unit_id').value),f('check_in').value,f('check_out').value)||''; };
  f('total_amount').addEventListener('input',()=>{ typed=true; });
  ['unit_id','check_in','check_out'].forEach(k=>f(k).addEventListener('change',()=>{ if(!b) typed=false; calc(); })); calc();
}
function paymentForm(id,kind){
  const b=bookingOf(id), rf=kind==='refund', first=!b.money.received, was=!!document.querySelector('.overlay');
  formModal({title:`${rf?'Refund to':'Payment from'} ${esc(b.guest_name||'guest')}`,note:rf?`${money(b.money.received-b.money.refunded,b.currency)} received so far. This records a refund you have already paid out.`:`Balance ${money(due(b),b.currency)} of ${money(b.money.total,b.currency)}`,values:{method:'UPI',amount:rf||first?'':due(b)},saveLabel:rf?'Record refund':'Record payment',
    fields:[{k:'amount',label:`Amount (${b.currency||cur()})`,type:'number',req:true},{k:'method',label:'Method',type:'select',blank:false,options:A.methods},{k:'ref',label:'Reference'},{k:'note',label:'Note'}],
    onSave:async v=>{ await skin('/payments',{...v,booking_id:Number(id),kind:rf?'refund':first?'deposit':'balance'}); toast(rf?'Refund recorded':'Payment recorded'); await reload(); if(was) openBooking(id); }});
}
function voidPayment(id){
  const p=A.payments.find(x=>Number(x.id)===Number(id)), was=!!document.querySelector('.overlay');
  formModal({title:'Cancel this entry?',note:'The amount stops counting. The entry stays in the list with your reason.',fields:[{k:'reason',label:'Reason',req:true,span:true}],saveLabel:'Cancel entry',onSave:async v=>{ await skin('/payments/void',{id:Number(id),reason:v.reason}); toast('Entry cancelled'); await reload(); if(was) openBooking(p.booking_id); }});
}

/* ═════════ Messages ═════════ */
const brandName=()=>String(clientRecord?.client_name||'').trim()||'our team';
// {tokens} are filled from the booking; the library shows them as they are.
const MSG={
  confirm:['Booking confirmed','Booking','Hello {name}, your stay is confirmed! 🎉\n\n🏡 {stay}\n📅 {checkin} to {checkout} ({nights})\n👥 {guests}\n🧾 Booking no. {ref}\n💰 Total {total}, received {received}, balance {balance}\n\nThank you for choosing {brand}. 🌿'],
  balance:['Balance reminder','Booking','Hello {name}, a gentle reminder that {balance} is pending for your stay at {stay} from {checkin}. Please share the payment screenshot here once done. Thank you! 🙏'],
  arrival:['Before arrival','Booking','Hello {name}, we look forward to welcoming you to {stay} on {checkin}. 🌄\n\nPlease carry a valid photo ID for every adult. What time do you expect to arrive? We can help with directions too.'],
  thanks:['Thank you after the stay','After the stay','Hello {name}, thank you for staying at {stay}. 🌿 We hope the hills treated you well! A short review would mean a lot to us, and we would love to host you again.'],
  follow1:['After sending options','Enquiry','Hello! Did you get a chance to look at the stay options we shared? 😊 Happy to hold one for you or suggest something different.'],
  follow2:['Dates filling up','Enquiry','Hello! Stays for your dates are being booked. Would you like us to hold your preferred one? A small advance confirms it.'],
  advance:['Ask for the advance','Enquiry','Great choice! 🏡 To confirm your booking, please pay the advance and send the screenshot here. We will share your booking details right after.'],
  nodates:['Dates not available','Enquiry','Sorry, that stay is full on your dates. 🙏 Can you move by a day or two, or shall we suggest a similar stay nearby?'],
};
function msgFor(k,{b}){
  const v={name:String(b.guest_name||'there').trim().split(/\s+/)[0],stay:unitName(b.unit_id),checkin:fmtDate(b.check_in),checkout:fmtDate(b.check_out),nights:`${b.nights} night${b.nights===1?'':'s'}`,guests:party(b),ref:b.ref,total:money(b.money.total,b.currency),received:money(b.money.received,b.currency),balance:money(due(b),b.currency),brand:brandName()};
  return MSG[k][2].replace(/\{(\w+)\}/g,(x,n)=>v[n]??x);
}
function renderLibrary(){
  draw('library',`${head('📖','Message Library','Ready replies to copy into a chat')}<div class="notice">Open a booking to get its messages with the guest’s name, dates and balance filled in. Outside WhatsApp’s 24-hour window, use an approved template from the Inbox.</div>
    ${['Enquiry','Booking','After the stay'].map(g=>`<div class="card-h" style="margin:4px 0 0"><h3>${g}</h3></div><div class="msgs">${Object.values(MSG).filter(m=>m[1]===g).map(([t,,x])=>{ x=x.replace('{brand}',brandName()); return `<div class="card"><b>${esc(t)}</b><div class="wa-prev">${esc(x)}</div><button class="btn sm" data-act="copy" data-text="${esc(x)}">Copy</button></div>`; }).join('')}</div>`).join('')}`);
}

/* ═════════ Reports ═════════ */
function reportData(){
  const m=repMonth||todayStr().slice(0,7), start=m+'-01', nx=new Date(start+'T12:00'); nx.setMonth(nx.getMonth()+1); const end=localDay(nx), days=nights(start,end);
  const B=A.bookings.filter(b=>LIVE.includes(b.status)&&b.check_in<end&&b.check_out>start), arr=B.filter(b=>b.check_in>=start), inM=b=>Math.max(0,nights(b.check_in>start?b.check_in:start,b.check_out<end?b.check_out:end));
  const units=A.units.map(u=>{ const all=B.filter(b=>Number(b.unit_id)===Number(u.id)), a=all.filter(b=>b.check_in>=start); return {u,a,n:all.reduce((s,b)=>s+inM(b),0)}; }).filter(x=>Number(x.u.active)||x.n);
  const L=leads.filter(l=>localDay(l.Date||l.CreatedAt).slice(0,7)===m), count=f=>{ const o={}; L.forEach(l=>{ const k=f(l); if(k) o[k]=(o[k]||0)+1; }); return Object.entries(o).sort((a,b)=>b[1]-a[1]); };
  const pay=A.payments.filter(p=>p.status==='paid'&&localDay(p.created_at).slice(0,7)===m).map(p=>({p,currency:bookingOf(p.booking_id)?.currency}));
  return {m,days,arr,units,L,pay,won:L.filter(l=>stageOf(l)==='won').length,types:count(l=>stayOf(l).type),groups:count(l=>stayOf(l).group),lost:count(l=>stageOf(l)==='lost'?l.TravelLostReason||'Not given':'')};
}
const net=x=>x.p.kind==='refund'?-x.p.amount:x.p.amount;
function renderReports(){
  const r=reportData(), nn=r.units.reduce((s,x)=>s+x.n,0), cap_=activeUnits().length*r.days;
  const bars=(t,l)=>`<div class="card"><div class="card-h"><h3>${t}</h3></div>${l.length?l.map(([k,n])=>`<div style="display:flex;gap:10px;align-items:center;margin:7px 0"><span style="flex:1">${esc(k)}</span><div class="bar" style="width:110px"><i style="width:${Math.round(n*100/l[0][1])}%"></i></div><b>${n}</b></div>`).join(''):'<div class="empty">Nothing recorded this month.</div>'}</div>`;
  draw('reports',`${head('📊','Reports','By check-in month',`<input class="inp" type="month" id="repM" aria-label="Month" value="${r.m}"><button class="btn" data-act="csv">Download CSV</button><button class="btn" data-act="print">Print</button>`)}
    <div class="kpis">${kpi('Bookings',r.arr.length,'checking in this month','#1F6F4A')}${kpi('Booking value',sumMoney(r.arr,b=>b.money.total),'','#2563EB')}${kpi('Payments received',sumMoney(r.pay,net),'recorded this month, less refunds','#15803D')}${kpi('Balance due',sumMoney(r.arr,due),'on these bookings','#B4233C')}${kpi('Occupancy',(cap_?Math.round(nn*100/cap_):0)+'%',`${nn} of ${cap_} nights`,'#0E7490')}${kpi('Enquiries',r.L.length,`${r.won} booked (${r.L.length?Math.round(r.won*100/r.L.length):0}%)`,'#B9803A')}</div>
    <div class="card" id="repStays"><div class="card-h"><h3>By stay</h3></div><div class="tbl-wrap"><table><thead><tr><th>Stay</th><th class="num">Bookings</th><th class="num">Nights sold</th><th class="num">Occupancy</th><th class="num">Value</th><th class="num">Received</th><th class="num">Balance</th></tr></thead><tbody>${r.units.map(x=>`<tr><td><b>${esc(x.u.name)}</b></td><td class="num">${x.a.length}</td><td class="num">${x.n}</td><td class="num">${Math.round(x.n*100/r.days)}%</td><td class="num">${sumMoney(x.a,b=>b.money.total)}</td><td class="num">${sumMoney(x.a,b=>b.money.received-b.money.refunded)}</td><td class="num">${sumMoney(x.a,due)}</td></tr>`).join('')||'<tr><td colspan="7" class="empty">No stays yet.</td></tr>'}</tbody></table></div></div>
    <div class="row">${bars('Stay type asked for',r.types)}${bars('Group type',r.groups)}${bars('Why guests were lost',r.lost)}</div>
    <p class="small muted">An advance typed straight on a booking counts as received on that booking, but not under “Payments received”, because it has no payment date.</p>`);
  $('repM').onchange=e=>{ repMonth=e.target.value; render(); };
}
function reportCsv(){
  // A leading = + - @ would run as a formula in Excel.
  const cell=v=>{ let s=String(v??''); if(typeof v!=='number'&&/^[=+\-@\t]/.test(s)) s="'"+s; return `"${s.replace(/"/g,'""')}"`; }, r=reportData();
  const rows=[['Booking','Guest','Phone','Stay','Check-in','Check-out','Nights','Status','Currency','Total','Received','Refunded','Balance'],...r.arr.map(b=>[b.ref,b.guest_name,b.guest_phone,unitName(b.unit_id),b.check_in,b.check_out,b.nights,BK[b.status][0],b.currency,b.money.total,b.money.received,b.money.refunded,due(b)])];
  download(`bookings-${r.m}.csv`,new Blob(['\ufeff'+rows.map(x=>x.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
}
function printReport(){ $('printArea').innerHTML=`<div class="rpt-print"><h2>${esc(brandName())} · ${esc(reportData().m)}</h2>${$('repStays').querySelector('.tbl-wrap').outerHTML}</div>`; window.print(); }

/* ═════════ Hospitality Settings ═════════ */
function flowValues(){ return Object.fromEntries([...document.querySelectorAll('[data-flow]')].map(e=>[e.dataset.flow,e.value.trim()===(FL.intro_default||'').trim()&&e.dataset.flow==='hillora_intro'?'':e.value])); }
async function saveFlow(body,btn,msg){
  if(btn) btn.disabled=true;
  try{ FL=await skin('/flow',body); if(body.use){ Object.assign(clientRecord,{hospitality_enabled:'Yes',hospitality_style:'hillora'}); await loadAccounts(); } toast(msg); render(); buildNav(); }
  catch(e){ toast('Not saved: '+e.message,'err'); if(btn) btn.disabled=false; }
}
function renderHospSettings(){
  if(!FL) return draw('hospset',`${head('🌿','Hospitality Settings','')}<div class="err-box">The chat flow settings could not be loaded. Reload the page to try again.</div>`);
  const f=(k,l,h,rows,v,ph='')=>`<div class="field"><label for="fl_${k}">${l}</label>${rows?`<textarea id="fl_${k}" data-flow="${k}" rows="${rows}" placeholder="${esc(ph)}">${esc(v)}</textarea>`:`<input id="fl_${k}" data-flow="${k}" value="${esc(v)}" placeholder="${esc(ph)}">`}<div class="hint">${h}</div></div>`;
  const link=(a,i,t,s)=>`<button class="guest" ${a}><span style="font-size:20px">${i}</span><div><b>${t}</b><span class="small muted">${s}</span></div><span class="muted">›</span></button>`;
  draw('hospset',`${head('🌿','Hospitality Settings','The guest chat flow, booking terms and front desk','<button class="btn" data-page="gensettings">⚙️ General Settings</button>')}
    ${FL.active?`<div class="notice ok"><b>The Hillora chat flow is on.</b> It answers the first message, takes the stay details and hands the guest to your team.${FL.bot_off?' <b>Bot replies are switched off for this account, so guests get nothing until they are switched on in General Settings.</b>':''}</div>`:`<div class="notice"><b>The Hillora chat flow is off.</b> ${FL.style?`This account uses another hospitality flow (${esc(FL.style)}). Switching replaces it for every guest from the next message.`:'Switching it on also turns Hospitality on for this account and replaces its current bot replies.'} <button class="btn sm primary" data-act="useFlow">Use the Hillora chat flow</button></div>`}
    <div class="steps"><div class="card"><div class="card-h"><h3>1. First reply</h3></div>${f('hillora_intro','Message','Sent to a new guest. Keep the lines the guest fills in, so their answers are read.',13,FL.intro||FL.intro_default)}</div>
      <div class="card"><div class="card-h"><h3>2. After the guest shares details</h3></div><div class="wa-prev">${esc(FL.confirm)}</div><p class="small muted" style="margin-top:10px">Then the chat goes to your team, and the guest appears here under Details received. The bot stays quiet for 2 days, or until you hand the chat back.</p></div>
      <div class="card" style="display:flex;flex-direction:column;gap:14px"><div class="card-h" style="margin:0"><h3>Booking terms & voucher</h3></div>${f('hillora_staff_phone','Staff WhatsApp number','With the country code.',0,FL.staff_phone,'+91 98765 43210')}${f('hillora_terms','Booking terms','Shown with the booking details.',2,FL.terms,'Free cancellation up to 7 days before check-in.')}${f('hillora_voucher_notes','Voucher notes','One per line, printed on the booking voucher.',4,FL.voucher_notes,FL.voucher_notes_default)}</div></div>
    <div><button class="btn primary" data-act="saveFlow">Save settings</button></div>
    <div class="card"><div class="card-h"><h3>More hospitality settings</h3></div>${link('data-page="rooms"','🏡','Stays & rates','Names, capacity, weekday and weekend rates')}${link('data-act="classic" data-s="hospitality"','📷','Photos & properties','Unit photos, videos and properties, in the full dashboard')}${link('data-page="desk"','🛎️','Front desk settings','Front desk and Hospitality Pro switches')}${link('data-act="sub" data-s="modules"','🧩','Modules','Hospitality on or off, and other modules')}${link('data-act="skin"','🎨','Dashboard skin','Change how the dashboard looks for the whole team')}</div>`);
}

boot();
