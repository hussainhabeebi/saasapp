/* ── KMC (kmc.html) — Kerala Mountaineering Club's dashboard skin ─────────────────────────────────────
   Opened instead of dashboard.html for a client whose custom_dashboard is 'kmc'.

   1. Enquiry pipeline — the stages of the "KMC Leadvyne CRM — Sales & Travel Automation Manual".
      They are the account's travel stages (flow_json.travelStages, LEADS.TravelStatus): the same list
      the Status Board, the Inbox and the Drip Builder use, so a drip campaign tied to a KMC stage
      starts when a lead enters it. Settings → "Install KMC stages" writes the list once.
   2. Trip Accounts — KMC's "CRM Vendor – Implementation Requirements": trip → departure batches →
      passengers (package cost) → instalment payments (verified before they count), expenses per batch,
      A4 receipts, reports with Excel / PDF, roles and audit (server: cloudflare-worker/kmc-trips.js).
   3. Modules inside the page: Travel Inbox, Campaigns, Drip Builder, the Travel Agency modules.
   4. 📖 Message Library — the manual's bilingual drips (kmc-library.js), to copy into templates. ── */

const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
const NC=WORKER+'/nocodb';
const LEADS_TABLE='mvg6rcw0ia5qqrx';
const CLIENTS_TABLE='mxl33bg4wi70fqj';
const FULL_ROLES=['admin','general_manager'];

/* ═════════ KMC pipeline (manual section 1) ═════════ */
// key: the travel-stage key (default keys where the manual's stage exists already, c_… for KMC's own).
const KMC_STAGES=[
  {key:'new',               label:'New Enquiry',                       icon:'🆕', grp:'gray',  c:'#64748B', outcome:'open', when:'A new lead has arrived; no meaningful qualification yet.'},
  {key:'not_reachable',     label:'Not Reachable',                     icon:'📵', grp:'amber', c:'#D97706', outcome:'open', when:'A call was attempted but the customer could not be reached.'},
  {key:'c_qualified',       label:'Qualified',                         icon:'✅', grp:'blue',  c:'#2563EB', outcome:'open', when:'The customer has connected and their travel requirements are understood.'},
  {key:'follow_up_pending', label:'Follow-up Pending',                 icon:'⏰', grp:'amber', c:'#CA8A04', outcome:'open', when:'The customer has asked KMC to contact them later or at a specified time.'},
  {key:'c_no_response',     label:'No Response',                       icon:'🔕', grp:'amber', c:'#BE185D', outcome:'open', when:'All follow-ups were sent and the customer has not replied. A reply moves them back to Qualified.'},
  {key:'quote_sent',        label:'Quotation Sent / Decision Pending', icon:'📤', grp:'blue',  c:'#7C3AED', outcome:'open', when:'Quotation, itinerary and price have been sent; customer is reviewing and deciding.'},
  {key:'payment_pending',   label:'Booking – Payment Pending',         icon:'💳', grp:'amber', c:'#EA580C', outcome:'open', when:'Customer has agreed in principle, but advance payment has not been received.'},
  {key:'booking_closed',    label:'Confirmed',                         icon:'🎉', grp:'green', c:'#16A34A', outcome:'won',  when:'Advance payment received and booking confirmed.'},
  {key:'c_pax_details',     label:'Passenger Details Pending',         icon:'🪪', grp:'green', c:'#0D9488', outcome:'won',  when:'Booking confirmed; passenger information is incomplete.'},
  {key:'c_balance_pending', label:'Balance Payment Pending',           icon:'🧾', grp:'green', c:'#0E7490', outcome:'won',  when:'A balance amount remains unpaid and has an agreed due date.'},
  {key:'c_repeat_referral', label:'Repeat / Referral',                 icon:'🔁', grp:'green', c:'#65A30D', outcome:'won',  when:'Past customer may be contacted for a relevant new trip or referral.'},
  {key:'lost',              label:'Lost',                              icon:'🥀', grp:'red',   c:'#DC2626', outcome:'lost', when:'Customer has decided not to proceed, or the enquiry is closed.'},
];
const KMC_DEFAULT_COLORS=Object.fromEntries(KMC_STAGES.map(s=>[s.key,s.c]));
const KST=Object.fromEntries(KMC_STAGES.map((s,i)=>[s.key,{...s,i}]));
const PRE_BOOKING=['new','not_reachable','c_qualified','follow_up_pending','c_no_response','quote_sent','payment_pending'];
// Other travel stages a lead may still sit in (set elsewhere before KMC's list) — shown, never lost.
const OTHER_STAGES={first_call:'First call done',follow_up_done:'Follow up done',negotiating:'Negotiating',docs_pending:'Documents pending',
  ticket_issued:'Ticket / voucher issued',travelled:'Travelled',booking_not_done:'Booking not done',cancelled:'Cancelled'};
const LOST_REASONS=['No Response','Price too high','Dates not suitable','Booked elsewhere','Plan postponed','Health / fitness','Only checking','Other'];
// Manual section 3 — automation rules that apply to every stage.
const RULES=[
  ['Customer replies','Pause the scheduled drip immediately. Let the bot answer using conversation context, or assign a human.'],
  ['Human takeover','Customer asks for a call / a human, or the issue needs manual handling → assign the coordinator and pause automated sales messages.'],
  ['Language','Malayalam message for a Malayalam conversation; English for English. Do not force English-only replies.'],
  ['One question at a time','When the bot needs information, ask only the next necessary question.'],
  ['Booking / payment','On advance receipt, stop all sales drips and move to Confirmed. Record payment amount and date.'],
  ['Declines / opt-out','Declined → Lost, stop sales follow-ups. Opted out of marketing → suppress promotional messages.'],
  ['No duplicate automation','Before sending, check stage, last customer reply, booking status and whether another workflow is active.'],
  ['Payment reminders','Only when the amount is genuinely outstanding. Stop immediately when payment is recorded.'],
  ['Customer-service window','Use approved templates for business-initiated messages whenever WhatsApp requires them.'],
];

/* ═════════ State ═════════ */
let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let clientId='', clientRecord=null, leadCols=new Set(), leads=[];
let K={role:null, can:{}, settings:null, trips:[], departures:[], passengers:[], payments:[], expenses:[], groups:[], moves:[], totals:{overall:null,departures:{}}};
let page='dashboard';
const F={trip:'', dep:'', status:'', q:'', from:'', to:''};       // shared Trip Accounts filters
const PF={q:'', mine:false, stage:''};                            // pipeline filters
let payF={status:'', method:'', from:'', to:''}, expF={cat:''}, reportTab='batches', libQ='';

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
const cur=()=>K.settings?.currency||'INR';
function money(n,{zero=true}={}){ n=Number(n)||0; if(!n&&!zero) return ''; const sym=cur()==='INR'?'₹':cur()+' '; return sym+n.toLocaleString('en-IN',{maximumFractionDigits:2}); }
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
const kmc=(path,body)=>api(WORKER+'/kmc'+path,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
const ncGet=url=>api(url);
const ncPatch=(url,body)=>api(url,{method:'PATCH',body:JSON.stringify(body)});
const ncPost=(url,body)=>api(url,{method:'POST',body:JSON.stringify(body)});

/* ═════════ Team ═════════ */
function isOwner(e=myEmail){ return !!e && e===lc(clientRecord?.authentik_email); }
function perms(){ return parseJSON(clientRecord?.team_permissions,{})||{}; }
function seesAll(){ return isOwner()||FULL_ROLES.includes(perms()[myEmail]?.role); }
function team(){
  const own=lc(clientRecord?.authentik_email), names=parseJSON(clientRecord?.team_names,{})||{};
  const nameFor=e=>{ const k=Object.keys(names).find(x=>lc(x)===e); return k?names[k]:''; };
  const emails=[...new Set([own,...String(clientRecord?.team_emails||'').split(',').map(lc)].filter(Boolean))];
  return emails.map(e=>({email:e, name:e===own?(String(clientRecord?.client_name||'').trim()||'Admin'):(nameFor(e)||e.split('@')[0])}));
}
function staffName(e){ e=lc(e); if(!e) return '—'; return team().find(m=>m.email===e)?.name||e.split('@')[0]; }
function roleLabel(){ return ({admin:'Admin',accounts:'Accounts',coordinator:'Coordinator'})[K.role]||'Team'; }
const can=k=>!!K.can?.[k];

/* ═════════ Leads (NocoDB) ═════════ */
const LEAD_FIELDS=['Id','Name','Phone','Owner','SharedWith','InboxId','Date','CreatedAt','UpdatedAt','LastMsgAt','LastCustomerMsgAt','Stage','Destination',
  'PaxCount','DealValue','TravelStatus','TravelFollowUpAt','TravelStatusAt','TravelStatusBy','TravelLostReason','TravelStatusLog','CreatedVia','Email','Source',
  'LeadSource','AdCampaign','CallLog','ReminderDate','OptOut','OffPipeline'];
async function loadLeadCols(){ try{ const m=await ncGet(`${NC}/api/v2/meta/tables/${LEADS_TABLE}`); leadCols=new Set((m.columns||[]).map(c=>c.title)); }catch(e){} }
async function ensureLeadCol(name,uidt='SingleLineText'){ if(leadCols.has(name)) return; try{ await ncPost(`${NC}/api/v2/meta/tables/${LEADS_TABLE}/columns`,{column_name:name,title:name,uidt}); }catch(e){} leadCols.add(name); }
function leadQs(extra){ const fields=leadCols.size?LEAD_FIELDS.filter(f=>leadCols.has(f)):null; const qs=new URLSearchParams({where:`(ClientId,eq,${clientId})`,...extra}); if(fields) qs.set('fields',fields.join(',')); return qs; }
async function loadLeads(){
  const out=[];
  for(let pg=0; pg<15; pg++){
    const d=await ncGet(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${leadQs({limit:'1000',offset:String(pg*1000),sort:'-Id'})}`);
    const l=d.list||[]; out.push(...l);
    if(l.length<1000||d.pageInfo?.isLastPage) break;
  }
  return out;
}
const findLead=id=>leads.find(l=>Number(l.Id)===Number(id));
const leadName=l=>String(l?.Name||'').trim()||(String(l?.Phone||'').startsWith('ig:')?'Instagram lead':l?.Phone)||'Enquiry';
const leadPhone=l=>String(l?.Phone||'').startsWith('ig:')?'Instagram':(l?.Phone||'');
// A lead's KMC stage: its travel status; a lead won / lost elsewhere shows Confirmed / Lost.
function stageOf(l){
  const ts=String(l.TravelStatus||''), st=lc(l.Stage);
  if((st==='won'||st==='converted')&&!(KST[ts]?.outcome==='won'||['ticket_issued','travelled'].includes(ts))) return 'booking_closed';
  if(st==='lost'&&!(KST[ts]?.outcome==='lost'||['booking_not_done','cancelled'].includes(ts))) return 'lost';
  if(KST[ts]||OTHER_STAGES[ts]||CUSTOM_STAGES[ts]) return ts;
  return 'new';
}
const stageLabel=k=>KST[k]?.label||OTHER_STAGES[k]||CUSTOM_STAGES[k]?.label||k;
function visibleLead(l){
  if(seesAll()||K.role==='admin'||K.role==='accounts') return true;
  const own=lc(l.Owner); return !own||own===myEmail||String(l.SharedWith||'').toLowerCase().includes(myEmail);
}
// The stages the account has saved: are KMC's installed?
function stagesInstalled(){ const f=parseJSON(clientRecord?.flow_json,{})||{}; const saved=new Map((f.travelStages||[]).map(s=>[s.key,s.label])); return KMC_STAGES.every(s=>saved.get(s.key)===s.label||(s.key==='c_no_response'&&!saved.has(s.key))); }

/* ═════════ Trip Accounts data ═════════ */
async function loadKmc(){
  const d=await kmc('/data');
  K={...K, ...d, totals:d.totals||{overall:null,departures:{}}};
  K.instalments=K.settings?.instalments||[];
}
const tripOf=id=>K.trips.find(t=>t.id===Number(id));
const depOf=id=>K.departures.find(d=>d.id===Number(id));
const paxOf=id=>K.passengers.find(p=>p.id===Number(id));
const depLabel=d=>d?`${d.code} · ${fmtShort(d.depart_date)}`:'—';
const insLabel=k=>(K.instalments.find(i=>i.key===k)||{}).label||k;
function statusPill(s){ return `<span class="pill ${s==='Cancelled'?'gray':s==='Paid'?'green':s==='Part Paid'?'amber':'red'}">${esc(s||'—')}</span>`; }
function payPill(s){ return `<span class="pill ${s==='verified'?'green':s==='pending'?'amber':'gray'}">${esc(s==='verified'?'Verified':s==='pending'?'Awaiting verification':'Reversed')}</span>`; }
function depStatusPill(s){ const c={'Planned':'gray','Open for booking':'blue','Full':'violet','Confirmed':'green','Completed':'gray','Cancelled':'red'}[s]||'gray'; return `<span class="pill ${c}">${esc(s||'Planned')}</span>`; }
// Passengers after the shared filters (trip, batch, status, departure dates, name / phone / booking id).
function filteredPax({withCancelled=false,anyStatus=false}={}){
  const q=lc(F.q);
  return K.passengers.filter(p=>{
    if(!withCancelled&&p.status==='cancelled') return false;
    const d=depOf(p.departure_id);
    if(F.dep&&String(p.departure_id)!==String(F.dep)) return false;
    if(F.trip&&String(d?.trip_id)!==String(F.trip)) return false;
    if(!anyStatus&&F.status&&p.money?.payment_status!==F.status) return false;
    if(F.from&&(d?.depart_date||'')<F.from) return false;
    if(F.to&&(d?.depart_date||'')>F.to) return false;
    if(q&&!`${p.name} ${p.phone} ${p.booking_no} ${p.plan} ${grpOf(p.group_id)?.group_no||''}`.toLowerCase().includes(q)) return false;
    return true;
  });
}
function filteredDeps(){ return K.departures.filter(d=>(!F.trip||String(d.trip_id)===String(F.trip))&&(!F.dep||String(d.id)===String(F.dep))&&(!F.from||d.depart_date>=F.from)&&(!F.to||d.depart_date<=F.to)); }
let filtersOpen=false;
function filterBar(opts={}){
  const tripOpts=K.trips.map(t=>`<option value="${t.id}" ${String(F.trip)===String(t.id)?'selected':''}>${esc(t.name)}</option>`).join('');
  const depOpts=K.departures.filter(d=>!F.trip||String(d.trip_id)===String(F.trip)).map(d=>`<option value="${d.id}" ${String(F.dep)===String(d.id)?'selected':''}>${esc(depLabel(d))}</option>`).join('');
  // On a phone the filters fold away behind one button; the search stays.
  const on=['trip','dep','from','to',...(opts.status===false?[]:['status'])].filter(k=>F[k]).length;
  return `<div class="flt fold ${filtersOpen?'open':''}" data-filters>
    <button type="button" class="btn fold-b" data-fold aria-expanded="${filtersOpen}">☰ Filters${on?` · ${on} on`:''}</button>
    <select class="inp" data-f="trip"><option value="">All trips</option>${tripOpts}</select>
    <select class="inp" data-f="dep"><option value="">All batches</option>${depOpts}</select>
    ${opts.status===false?'':`<select class="inp" data-f="status"><option value="">Any payment status</option>${['Not Paid','Part Paid','Paid'].map(s=>`<option ${F.status===s?'selected':''}>${s}</option>`).join('')}</select>`}
    <label class="small muted">Departs</label><input class="inp" type="date" data-f="from" aria-label="Departs from" value="${esc(F.from)}"><span class="muted dash">–</span><input class="inp" type="date" data-f="to" aria-label="Departs to" value="${esc(F.to)}">
    ${opts.q===false?'':`<input class="inp" type="search" data-f="q" placeholder="Passenger name, phone, booking ID" value="${esc(F.q)}" style="width:220px">`}
  </div>`;
}
const wireFold=root=>root.querySelector('[data-fold]')?.addEventListener('click',e=>{ filtersOpen=!filtersOpen; root.querySelectorAll('.fold,.fold2').forEach(x=>x.classList.toggle('open',filtersOpen)); e.currentTarget.setAttribute('aria-expanded',filtersOpen); });
function wireFilters(root,rerender){
  wireFold(root);
  root.querySelectorAll('[data-f]').forEach(el=>{
    const k=el.dataset.f, ev=el.tagName==='INPUT'&&el.type==='search'?'input':'change';
    el.addEventListener(ev,()=>{ F[k]=el.value; if(k==='trip') F.dep=''; clearTimeout(el._t); el._t=setTimeout(()=>{ const pos=k==='q'?el.selectionStart:null; rerender(); if(k==='q'){ const n=root.querySelector('[data-f="q"]'); if(n){ n.focus(); try{ n.setSelectionRange(pos,pos); }catch(e){} } } }, k==='q'?250:0); });
  });
}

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
  try{
    const r=await fetch(`${WORKER}/session/me`,{headers:authH()});
    me=await r.json().catch(()=>({}));
    if(!r.ok||!me.client_id) throw new Error('session');
  }catch(e){ if(!navigator.onLine){ $('splash').innerHTML='<div class="empty">📴 You are offline. Connect to the internet and reload.</div>'; return; } location.replace('dashboard.html'); return; }
  clientId=String(me.client_id); clientRecord=me.client||{};
  localStorage.setItem('lv_cid',clientId);
  if(me.session_token&&!window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(me.email){ myEmail=lc(me.email); localStorage.setItem('lv_me_email',myEmail); }
  if(skinGuard()) return;
  applyStageColors();
  try{ await loadKmc(); }catch(e){ showBanner('Could not load Trip Accounts: '+esc(e.message)+' <button class="btn sm" onclick="location.reload()">Retry</button>'); }
  showApp();
  await loadLeadCols();
  try{ leads=await loadLeads(); }catch(e){ showBanner('Could not load enquiries: '+esc(e.message)); }
  render(); buildNav();
  if(_bookNow) bookFromChat({leadId:_bookNow});
  setInterval(()=>{ if(document.visibilityState==='visible'&&!document.querySelector('.modal-bg,.overlay')) refresh(true); },90000);
}
// The account's skin is no longer KMC: back to the dashboard. ?skin=preview stays here.
function skinGuard(){
  if(new URLSearchParams(location.search).get('skin')==='preview') return false;
  if(String(clientRecord?.custom_dashboard||'').trim()==='kmc') return false;
  location.replace('dashboard.html'); return true;
}
async function refresh(quiet){
  try{ await Promise.all([loadKmc(), loadLeads().then(l=>{ leads=l; })]); render(); buildNav(); if(!quiet) toast('Up to date'); }
  catch(e){ if(!quiet) toast('Could not refresh: '+e.message,'err'); }
}
function showBanner(html){ const b=$('loadBanner'); b.innerHTML=html; b.classList.remove('hidden'); }
let _wired=false, _bookNow=0;
function showApp(){
  applyBrand(); buildNav();
  $('splash').classList.add('hidden'); $('app').classList.remove('hidden');
  if(!_wired){ wire(); _wired=true; }
  const start=new URLSearchParams(location.search).get('page')||location.hash.slice(1);
  // From the phone app's Home (kmc-phone.js): #do-pay, #do-update, #do-dues, #do-pax, #dep-12, #money-12
  // Book in a full-screen chat (kmc-quote.js): the same chat opens here, with the booking form over it.
  const book=Number(new URLSearchParams(location.search).get('book'))||0;
  if(book){ history.replaceState(null,'',location.pathname+(new URLSearchParams(location.search).has('app')?'?app=1':'')); pageOn('inbox')?go('inbox',{leadId:book}):go('dashboard'); _bookNow=book; return; }
  const act=String(start||'').match(/^(do|dep|money)-(\w+)$/);
  go(!act&&start&&pageOn(start)?start:'dashboard');
  if(act&&K.can) act[1]==='dep'?openDeparture(act[2]):act[1]==='money'?depMoney(act[2]):({pay:()=>can('record')&&recordPayment(),update:()=>can('record')&&updatePayments(),dues:()=>can('money')&&ACTIONS.allDues(),pax:()=>can('passengers')&&editPassenger()}[act[2]]||(()=>{}))();
}
function applyBrand(){
  const s=K.settings||{}, c=clientRecord||{};
  const name=s.org_short||'KMC', full=s.org_name||'Kerala Mountaineering Club';
  const logo=String(s.logo_url||c.brand_logo_url||c.logo_url||c.quote_logo_url||'').trim();
  const mark=/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="" onerror="this.outerHTML='<div class=mark>🏔️</div>'">`:'<div class="mark">🏔️</div>';
  const back=new URLSearchParams(location.search).has('app')?`<a class="icon-btn app-back" href="m.html#${new URLSearchParams(location.search).has('book')?'chats':'more'}" aria-label="Back to the app" title="Back to the app">←</a>`:'';
  $('brand').innerHTML=`${back}${mark}<div><div class="nm">${esc(name)}</div><div class="sub">${esc(full)}</div></div>`;
  document.title=`${name} · Treks, Batches & Payments`;
  const nm=team().find(m=>m.email===myEmail)?.name||myEmail.split('@')[0];
  $('meAv').textContent=initials(nm); $('meName').textContent=nm; $('meRole').textContent=roleLabel();
  $('meMenu').innerHTML=`<div class="who"><b>${esc(nm)}</b>${esc(myEmail)}<br>${esc(roleLabel())}</div>
    ${seesAll()?'<a href="dashboard.html?classic=1">🧭 Full dashboard</a>':''}
    ${seesAll()?'<button data-skin>🎨 Dashboard skin</button>':''}
    <a href="chats.html">💬 WhatsApp inbox (full screen)</a>
    ${can('settings')?'<button data-go="settings">⚙️ Settings</button>':''}
    <button id="btnLogout">🚪 Sign out</button>`;
  $('btnLogout').onclick=()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; };
  $('meMenu').querySelector('[data-skin]')?.addEventListener('click',()=>{ $('meMenu').classList.add('hidden'); openSkinPicker(); });
}
function openSkinPicker(){
  if(!window.LVSkins) return toast('Still loading — try again','err');
  LVSkins.open({current:'kmc', canChange:seesAll(), token:sessionToken, onSaved:(skin,pg)=>{ clientRecord.custom_dashboard=skin; if(skin!=='kmc'){ toast('Opening your new dashboard…'); setTimeout(()=>location.replace(pg||'dashboard.html'),400); } }});
}

/* ═════════ Modules inside the page ═════════ */
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
const yes=v=>String(v||'').trim().toLowerCase()==='yes';
const MODULES={
  inbox:      {label:'Travel Inbox',         icon:'💬', src:()=>`chats.html?${qsAuth()}&skin=travel`, frame:'chats', perm:'chats'},
  campaigns:  {label:'Campaigns',            icon:'📣', src:()=>`broadcast.html?embed=1&fcframe=1&view=campaigns`, frame:'bc', perm:'broadcast'},
  drips:      {label:'Drip Builder',         icon:'💧', src:()=>`broadcast.html?embed=1&fcframe=1&view=followups#campaigns`, frame:'bc', perm:'broadcast', ws:{ws:'followups', target:'campaigns'}},
  quotes:     {label:'Quotes & Itineraries', icon:'🗺️', ta:'itineraries'},
  packages:   {label:'Packages',             icon:'📦', ta:'packages'},
  pkgpro:     {label:'Travel Packages Pro',  icon:'🧳', ta:'pkgpro', on:c=>yes(c.pkg_pro_enabled)||(!String(c.pkg_pro_enabled||'').trim()&&c.industry==='travel')},
  bookings:   {label:'Trips & Bookings',     icon:'🎫', ta:'bookings'},
  travellers: {label:'Travellers',           icon:'🧑‍🤝‍🧑', src:()=>`profiles.html?${qsAuth()}`},
  services:   {label:'Services',             icon:'🗂️', ta:'services'},
  proposals:  {label:'Proposals',            icon:'📄', src:()=>`proposals.html?${qsAuth()}`},
  calendar:   {label:'Meetings Calendar',    icon:'📅', src:()=>`meetings-calendar.html?${qsAuth()}`},
  finance:    {label:'Reports & P&L',        icon:'💰', ta:'finance', admin:true},
  agencyacc:  {label:'Agency Accounts',      icon:'💼', src:()=>`travel-accounts.html?${qsAuth()}`, admin:true},
  accounting: {label:'Accounting (books)',   icon:'📒', src:()=>`accounting.html?${qsAuth()}`, on:c=>yes(c.accounting_enabled)||['business_intelligence','marketing_pro'].includes(String(c.plan_tier||'').trim()), perm:'accounting', admin:true},
};
const PAGES={
  dashboard:{label:'Dashboard',icon:'🏠'}, pipeline:{label:'Enquiry Pipeline',icon:'🧭'}, followups:{label:'Follow-ups & Dues',icon:'⏰'}, automation:{label:'Automation',icon:'🤖'},
  trips:{label:'Trips & Batches',icon:'🏔️'}, ledger:{label:'Passenger Ledger',icon:'🧑‍🤝‍🧑'}, payments:{label:'Payments & Receipts',icon:'💳'},
  expenses:{label:'Expense Register',icon:'🧾'}, reports:{label:'Reports',icon:'📊'}, library:{label:'Message Library',icon:'📖'}, settings:{label:'Settings',icon:'⚙️'},
};
const NAV=[
  ['', ['dashboard','pipeline','followups']],
  ['Trip Accounts', ['trips','ledger','payments','expenses','reports']],
  ['Messaging', ['inbox','campaigns','drips','automation','library']],
  ['Travel Agency', ['quotes','packages','pkgpro','bookings','travellers','services','proposals','calendar']],
  ['Finance', ['finance','agencyacc','accounting']],
  ['', ['settings']],
];
function isTravelAccount(){ const c=clientRecord||{}; return lc(c.industry)==='travel'||c.ta_enabled==='Yes'; }
function moduleOn(p){
  const m=MODULES[p]; if(!m) return false; const c=clientRecord||{};
  if(m.admin&&!seesAll()) return false;
  if(m.on&&!m.on(c)) return false;
  if((m.ta||p==='agencyacc'||p==='travellers')&&!isTravelAccount()) return false;
  const mods=isOwner()?null:perms()[myEmail]?.modules;
  if(Array.isArray(mods)){ const key=m.perm||(m.ta||['agencyacc','travellers'].includes(p)?'agency':null); if(key&&!mods.includes(key)) return false; }
  return true;
}
function pageOn(p){
  if(MODULES[p]) return moduleOn(p);
  if(!PAGES[p]) return false;
  if(p==='settings') return can('settings');
  if(['payments','expenses','reports'].includes(p)) return can('money');
  return true;
}
const _navShut=new Set(JSON.parse(localStorage.getItem('kmc_nav_shut')||'["Finance"]'));
function navCount(p){
  if(p==='followups'){ const n=leads.filter(l=>inPipe(l)&&['over','today'].includes(fuState(l))).length; return n||''; }
  if(p==='payments'){ const n=K.payments.filter(x=>x.status==='pending').length; return n||''; }
  if(p==='pipeline'){ const n=leads.filter(l=>inPipe(l)&&stageOf(l)==='new').length; return n||''; }
  return '';
}
function buildNav(){
  const item=p=>{ const m=MODULES[p]||PAGES[p]; return `<button data-page="${p}" class="${p===page?'active':''}" title="${esc(m.label)}"><span class="ic">${m.icon}</span>${esc(m.label)}<span class="cnt">${navCount(p)}</span></button>`; };
  $('sideNav').innerHTML=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return '';
    return g?`<div class="grp ${_navShut.has(g)?'shut':''}" data-grp="${esc(g)}">${esc(g)}</div><div class="grp-b">${on.map(item).join('')}</div>`:`<div class="grp-b">${on.map(item).join('')}</div>`; }).join('');
  $('sideNav').querySelectorAll('[data-grp]').forEach(h=>h.onclick=()=>{ const g=h.dataset.grp; h.classList.toggle('shut'); h.classList.contains('shut')?_navShut.add(g):_navShut.delete(g); localStorage.setItem('kmc_nav_shut',JSON.stringify([..._navShut])); });
  const pend=K.payments.filter(x=>x.status==='pending').length;
  $('dotVerify').textContent=pend; $('dotVerify').classList.toggle('hidden',!pend||!can('verify')); $('btnVerifyQ').classList.toggle('hidden',!can('money'));
  $('sideFoot').innerHTML=`${esc(roleLabel())} · ${K.departures.length} batch${K.departures.length===1?'':'es'}`;
  const ib=document.querySelector('#bottomNav [data-page="inbox"]'); if(ib) ib.classList.toggle('hidden',!moduleOn('inbox'));
}
const _frames={}, _frameReady={};
function frameKey(p){ const m=MODULES[p]; return m.ta?'ta':(m.frame||p); }
function frameSrc(p){ const m=MODULES[p]; return m.ta?`travel-agency.html?${qsAuth()}&shell=travel&tab=${encodeURIComponent(m.ta)}`:m.src(); }
function showModule(p,opts={}){
  const key=frameKey(p), m=MODULES[p];
  let f=_frames[key], fresh=false;
  if(!f){
    f=document.createElement('iframe'); f.dataset.key=key; f.title=m.label;
    f.setAttribute('allow','clipboard-write; microphone; camera; geolocation');
    $('frames').appendChild(f); _frames[key]=f; f.src=frameSrc(p); fresh=true;
    f.onload=()=>{ if(key!=='chats') _frameReady[key]=true; };
  }
  Object.values(_frames).forEach(x=>x.classList.toggle('on',x===f));
  const post=msg=>{ try{ f.contentWindow.postMessage(msg,location.origin); }catch(e){} };
  if(!fresh){
    if(m.ta) post({type:'ta:goto',page:m.ta});
    if(key==='bc') post({source:'lv-dash',type:'workspace',...(m.ws||{ws:'campaigns'})});
  }
  if(key==='chats'&&opts.leadId){ const send=()=>post({source:'lv-dashboard',leadId:opts.leadId}); _frameReady.chats?send():setTimeout(send,1500); }
}
window.addEventListener('message',e=>{
  if(e.origin!==location.origin) return;
  const d=e.data||{};
  if(d.source==='lv-chats'){ if(d.type==='ready') _frameReady.chats=true; else if(d.type==='openLead') openLead(d.leadId); else if(d.type==='home') go('dashboard'); else if(d.type==='book') bookFromChat(d); return; }
  if(d.type==='ta:openLead'||d.type==='pc:openLead') openLead(d.leadId);
  else if(d.type==='pc:openChat') openInbox(d.leadId);
});
function openInbox(leadId){ if(!moduleOn('inbox')){ const l=findLead(leadId), n=waNum(l?.Phone); if(n) window.open('https://wa.me/'+n,'_blank','noopener'); return; } closeOverlays(); go('inbox',{leadId}); }

/* ═════════ Navigation ═════════ */
function go(p,opts={}){
  if(!pageOn(p)) p='dashboard';
  page=p;
  document.querySelectorAll('.page').forEach(s=>s.classList.remove('active'));
  const isMod=!!MODULES[p];
  $('content').classList.toggle('framed',isMod);
  if(isMod){ $('page-frame').classList.add('active'); showModule(p,opts); }
  else { $(`page-${p}`).classList.add('active'); renderPage(p); }
  document.querySelectorAll('#sideNav [data-page],#bottomNav [data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));
  history.replaceState(null,'','#'+p);
}
function render(){ if(!MODULES[page]) renderPage(page); }
function renderPage(p){
  ({dashboard:renderDashboard, pipeline:renderPipeline, followups:renderFollowups, automation:renderAutomation, trips:renderTrips, ledger:renderLedger, payments:renderPayments,
    expenses:renderExpenses, reports:renderReports, library:renderLibrary, settings:renderSettings}[p]||(()=>{}))();
}
function wire(){
  document.addEventListener('click',e=>{
    const nav=e.target.closest('[data-page]'); if(nav&&(nav.closest('#sideNav')||nav.closest('#bottomNav')||nav.closest('#moreSheet'))){ closeOverlays(); go(nav.dataset.page); return; }
    const g=e.target.closest('[data-go]'); if(g){ $('meMenu').classList.add('hidden'); closeOverlays(); go(g.dataset.go); return; }
    if(e.target.closest('#meBtn')){ $('meMenu').classList.toggle('hidden'); return; }
    if(!e.target.closest('#meMenu')) $('meMenu').classList.add('hidden');
    if(e.target.closest('[data-more]')) openMore();
  });
  $('btnRefresh').onclick=()=>refresh();
  $('btnVerifyQ').onclick=()=>{ payF.status='pending'; go('payments'); };
  $('topSearch').addEventListener('keydown',e=>{ if(e.key==='Enter'){ globalSearch(e.target.value); } });
  document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeTop(); });
}
function openMore(){
  const body=NAV.map(([g,items])=>{ const on=items.filter(pageOn); if(!on.length) return ''; return `<h5>${esc(g||'KMC')}</h5><div class="mgrid">${on.map(p=>{ const m=MODULES[p]||PAGES[p]; return `<button data-page="${p}"><span class="ic">${m.icon}</span>${esc(m.label)}</button>`; }).join('')}</div>`; }).join('');
  modal({title:'All sections', body:`<div id="moreSheet">${body}</div>`, foot:''});
}
function globalSearch(q){
  q=lc(q); if(!q) return;
  const p=K.passengers.find(x=>`${x.name} ${x.phone} ${x.booking_no} ${x.traveller_no||''}`.toLowerCase().includes(q));
  if(p&&can('money')){ openPassenger(p.id); return; }
  if(p){ F.q=q; go('ledger'); return; }
  const l=leads.find(x=>visibleLead(x)&&`${x.Name} ${x.Phone} ${x.Destination||''}`.toLowerCase().includes(q));
  if(l){ openLead(l.Id); return; }
  toast('Nothing found for "'+q+'"','err');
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
    if(f.type==='html') return `<div style="grid-column:1/-1">${f.html}</div>`;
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
  const confirmed=new Set();
  const read=()=>{ const o={}; m.querySelectorAll('[data-k]').forEach(el=>{ o[el.dataset.k]=el.type==='checkbox'?el.checked:el.value.trim(); }); return o; };
  btn.onclick=async()=>{
    const v=read();
    for(const f of fields){ if(f.req&&f.type!=='check'&&!String(v[f.k]||'').trim()){ errB.textContent=`${f.label} is required.`; errB.classList.remove('hidden'); return; } }
    confirmed.forEach(c=>{ v['confirm_'+c]=true; });
    btn.disabled=true; errB.classList.add('hidden');
    try{ await onSave(v,m); m.remove(); }
    catch(e){
      errB.textContent=e.message; errB.classList.remove('hidden'); btn.disabled=false;
      if(e.status===409&&['possible_duplicate','overpay','full'].includes(e.code)){ confirmed.add(e.code==='possible_duplicate'?'duplicate':e.code); btn.textContent='Save anyway'; btn.classList.remove('primary'); btn.classList.add('sun'); }
    }
  };
  setTimeout(()=>m.querySelector('[data-k]')?.focus(),30);
  return m;
}
function askReason(title,label,onOk){
  return formModal({title, fields:[{k:'reason',label,req:true,span:true,type:'textarea'}], saveLabel:'Confirm', onSave:v=>onOk(v.reason)});
}

/* ═════════ Dashboard (manual section 7 + trip money) ═════════ */
function renderDashboard(){
  const el=$('page-dashboard'), t=todayStr(), typing=document.activeElement?.id==='hdQ'?document.activeElement.selectionStart:null;
  const L=leads.filter(inPipe), st=l=>stageOf(l);
  const cnt=k=>L.filter(l=>st(l)===k).length;
  const newToday=L.filter(l=>localDay(l.Date||l.CreatedAt)===t).length;
  const fuDue=L.filter(l=>fuState(l)==='today').length, fuOver=L.filter(l=>fuState(l)==='over').length;
  const openL=L.filter(l=>outcomeOf(st(l))==='open'), noAgent=openL.filter(l=>!l.Owner).length, noFu=openL.filter(l=>!nextFu(l)).length, noReply=openL.filter(waitingReply).length;
  const won=L.filter(l=>KST[st(l)]?.outcome==='won').length, lost=L.filter(l=>st(l)==='lost').length;
  const conv=won+lost?Math.round(won*100/(won+lost)):0;
  const o=K.totals.overall;
  const hello=(()=>{ const h=new Date().getHours(); return h<12?'Good morning':h<17?'Good afternoon':'Good evening'; })();
  const kpi=(l,v,s,c,go)=>`<${go?'button':'div'} class="kpi" style="--k:${c}" ${go?`data-dgo="${go}"`:''}><span class="l">${l}</span><span class="v">${v}</span>${s?`<span class="s">${s}</span>`:''}</${go?'button':'div'}>`;
  const pend=K.payments.filter(x=>x.status==='pending');
  const lostBy={}; L.filter(l=>st(l)==='lost').forEach(l=>{ const r=l.TravelLostReason||'Not given'; lostBy[r]=(lostBy[r]||0)+1; });
  el.innerHTML=`
    <div class="phead"><div class="tile">🏔️</div><div><h1>${hello}, ${esc(($('meName').textContent||'').split(' ')[0])}</h1><div class="sub">${esc(K.settings?.org_name||'Kerala Mountaineering Club')} · ${fmtDate(t)}</div></div><div class="grow"></div>
      ${can('passengers')?'<button class="btn" data-act="newPax">➕ Passenger</button>':''}${can('record')?'<button class="btn sun" data-act="newPay">💳 Record payment</button>':''}</div>
    <div class="quick-a">${[['money','data-act="allDues"','💰','Pending balances'],['record','data-act="updPay"','✏️','Update a payment'],['verify','data-dgo="payments:pending"','✅',`Verify payments${pend.length?` (${pend.length})`:''}`],['','data-go="trips"','🗓️','Trips & batches'],['money','data-go="ledger"','🧑‍🤝‍🧑','Passenger ledger'],['money','data-go="reports"','📊','Reports']].filter(a=>!a[0]||can(a[0])).map(a=>`<button class="btn" ${a[1]}><span>${a[2]}</span>${a[3]}</button>`).join('')}</div>
    ${homeTrips()}${homeDesk()}
    ${!stagesInstalled()&&can('settings')?`<div class="notice">The KMC pipeline stages are not saved on this account yet, so the Inbox, Status Board and Drip Builder still use the default travel stages. <button class="btn sm primary" data-act="installStages">Install KMC stages</button></div>`:''}
    <div class="card"><div class="card-h"><h3>📋 Today's enquiry dashboard</h3><button class="btn sm" data-go="pipeline">Open pipeline →</button></div>
      <div class="kpis">
        ${kpi('New leads today',newToday,'','#94A3B8','pipeline:new')}
        ${kpi('Not reachable',cnt('not_reachable'),'call again','#D97706','pipeline:not_reachable')}
        ${kpi('Qualified',cnt('c_qualified'),'requirements captured','#2563EB','pipeline:c_qualified')}
        ${kpi('Quotations — deciding',cnt('quote_sent'),'','#7C3AED','pipeline:quote_sent')}
        ${kpi('Follow-ups due',fuDue+fuOver,fuOver?`<b style="color:var(--red)">${fuOver} overdue</b>`:'today','#F59E0B','followups')}
        ${kpi('No agent assigned',noAgent,'open enquiries','#DC2626','pipeline::noagent')}
        ${kpi('No next follow-up',noFu,'open enquiries','#B45309','pipeline::nofu')}
        ${kpi('Waiting for our reply',noReply,'','#BE185D','pipeline::reply')}
        ${kpi('Awaiting advance',cnt('payment_pending'),'Booking – Payment Pending','#EA580C','pipeline:payment_pending')}
        ${kpi('Confirmed bookings',cnt('booking_closed'),'','#16A34A','pipeline:booking_closed')}
        ${kpi('Pax details / balance',`${cnt('c_pax_details')} / ${cnt('c_balance_pending')}`,'pending','#0F766E','pipeline:c_balance_pending')}
        ${kpi('Conversion',conv+'%',`${won} won · ${lost} lost`,'#65A30D','')}
      </div></div>
    ${o?`<div class="card"><div class="card-h"><h3>💰 Trip accounts — all departures</h3><button class="btn sm" data-go="reports">Reports →</button></div>
      <div class="kpis">
        ${kpi('Passengers',o.passengers,`${o.paid} paid · ${o.part} part · ${o.unpaid} not paid`,'#1F5B47','ledger')}
        ${kpi('Package revenue',money(o.revenue),'','#2563EB','')}
        ${kpi('Amount received',money(o.received),'verified payments','#16A34A','payments')}
        ${kpi('Balance due',money(o.balance),'','#DC2626','ledger:due')}
        ${kpi('Expenses',money(o.expenses),'','#B45309','expenses')}
        ${kpi('Net collection',money(o.net),'received − expenses','#0F766E','')}
        ${o.pending?kpi('Awaiting verification',money(o.pending),`${pend.length} payment${pend.length===1?'':'s'}`,'#E8A33D','payments:pending'):''}
      </div></div>`:''}
    <div class="row">
      <div class="card"><div class="card-h"><h3>⏰ Follow-ups due</h3><button class="btn sm" data-go="followups">All →</button></div>${fuList(L.filter(l=>['over','today'].includes(fuState(l))).slice(0,8))}</div>
    </div>
    <div class="row">
      ${can('verify')&&pend.length?`<div class="card"><div class="card-h"><h3>🧾 Payments awaiting verification</h3><button class="btn sm" data-dgo="payments:pending">All →</button></div>${payTable(pend.slice(0,6),{compact:true})}</div>`:''}
      <div class="card"><div class="card-h"><h3>🧭 Pipeline</h3></div>${stageBar(L)}</div>
      ${Object.keys(lostBy).length?`<div class="card" style="max-width:420px"><div class="card-h"><h3>🥀 Lost by reason</h3></div>${Object.entries(lostBy).sort((a,b)=>b[1]-a[1]).map(([r,n])=>`<div style="display:flex;gap:8px;align-items:center;margin:5px 0"><span style="flex:1">${esc(r)}</span><div class="bar" style="width:110px"><i style="width:${Math.round(n*100/lost)}%"></i></div><b>${n}</b></div>`).join('')}</div>`:''}
    </div>`;
  wirePage(el); wireDesk();
  if(typing!=null){ $('hdQ')?.focus(); $('hdQ')?.setSelectionRange(typing,typing); } // the page refreshed itself mid-search
}
// ── Home: upcoming trips and passenger payments, so daily work starts here ──
const HD={q:'',dep:'',all:false};
const daysTo=d=>Math.round((new Date(d+'T12:00')-new Date(todayStr()+'T12:00'))/864e5);
const upcomingDeps=()=>K.departures.filter(d=>d.depart_date>=todayStr()&&d.status!=='Cancelled').sort((a,b)=>String(a.depart_date).localeCompare(String(b.depart_date)));
function homeTrips(){
  const all=upcomingDeps(), list=all.slice(0,6), M=can('money');
  return `<div class="card" id="homeTrips"><div class="card-h"><h3>🏔️ Upcoming trips</h3><button class="btn sm" data-go="trips">${all.length>6?`All ${all.length}`:'All trips'} →</button></div>${list.length?`<div class="tbl-wrap"><table><thead><tr><th>Trip</th><th>Departure</th><th class="num">Passengers</th>${M?'<th class="num">Total collected</th><th class="num">Pending balance</th>':'<th>Payment status</th>'}<th></th></tr></thead><tbody>${list.map(d=>{ const t=K.totals.departures?.[d.id]||{}, n=daysTo(d.depart_date), pct=t.revenue?Math.min(100,Math.round((t.received||0)*100/t.revenue)):0;
    return `<tr class="click" data-dep="${d.id}"><td><b>${esc(tripOf(d.trip_id)?.name||'')}</b><div class="small muted">${esc(d.code)} · ${esc(d.status||'')}</div></td><td class="nowrap">${esc(fmtDate(d.depart_date))}<div class="small" style="color:var(--${n<=7?'red':n<=30?'amber':'muted'})">${n===0?'Today':n===1?'Tomorrow':`in ${n} days`}</div></td><td class="num">${seatsText(t,d.capacity)}</td>
      ${M?`<td class="num">${money(t.received)}<div class="bar" style="margin-top:3px"><i style="width:${pct}%"></i></div></td><td class="num b" ${t.balance?'style="color:var(--red)"':''}>${money(t.balance)}</td>`:`<td class="small">${t.paid||0} paid · ${t.part||0} part · ${t.unpaid||0} not paid</td>`}
      <td class="nowrap acts"><button class="btn sm" data-act="openDep" data-id="${d.id}">👁 View</button>${M?` <button class="btn sm" data-act="depMoney" data-id="${d.id}">💳 Payments</button>`:''}</td></tr>`; }).join('')}</tbody></table></div>`:'<div class="empty">No upcoming departures. Create a trip and its batches in Trips & Batches.</div>'}</div>`;
}
function deskRows(){
  const q=lc(HD.q), d8=q.replace(/\D/g,''), up=new Set(upcomingDeps().map(d=>d.id)), when=p=>depOf(p.departure_id)?.depart_date||'9999';
  const list=K.passengers.filter(p=>p.status!=='cancelled'&&(!HD.dep||String(p.departure_id)===String(HD.dep))&&(q?[p.name,p.booking_no,p.traveller_no].some(v=>lc(v).includes(q))||(d8.length>3&&digits(p.phone).includes(d8)):HD.dep||(p.money?.balance>0&&up.has(p.departure_id))))
    .sort((a,b)=>when(a).localeCompare(when(b))||(b.money?.balance||0)-(a.money?.balance||0)||a.id-b.id);
  const seen=new Set(), rows=list.filter(p=>!p.group_id||(!seen.has(p.group_id)&&seen.add(p.group_id)));   // a group is one row
  const shown=HD.all?rows:rows.slice(0,6), due=list.reduce((s,p)=>s+(p.money?.balance||0),0);
  return `<div class="small muted" style="margin:8px 0">${q||HD.dep?`${list.length} passenger${list.length===1?'':'s'}`:`${list.length} with a balance on upcoming trips`} · pending <b>${money(due)}</b></div>
    ${shown.length?`<div class="tbl-wrap"><table><thead><tr><th>Passenger</th><th>Trip</th><th class="num">Package</th><th class="num">Received</th><th class="num">Balance</th><th></th></tr></thead><tbody>${shown.map(p=>{ const g=p.group_id&&grpOf(p.group_id), m=(g||p).money||{}, d=depOf(p.departure_id), has=!g&&K.payments.some(x=>x.passenger_id===p.id&&x.status!=='reversed');
      return `<tr class="click" ${g?`data-grp="${g.id}"`:`data-pax="${p.id}"`}><td><b>${esc(g?'👥 '+grpName(g):p.name)}</b><div class="small muted">${esc(g?g.group_no:p.booking_no)}${p.phone&&!g?' · '+esc(p.phone):''}</div></td><td class="small">${esc(tripOf(d?.trip_id)?.name||'')}<div class="muted">${esc(depLabel(d))}</div></td><td class="num">${money(g?m.package_total:p.package_cost)}</td><td class="num">${money(g?m.received:m.total_paid)}${m.pending?`<div class="small" style="color:var(--amber)">+${money(m.pending)} to verify</div>`:''}</td><td class="num b">${money(m.balance)}</td>
      <td class="nowrap acts">${can('record')?`<button class="btn sm sun" data-act="newPay" ${g?`data-group="${g.id}"`:`data-pax="${p.id}"`}>💳 Add payment</button>`:''}${has&&can('record')?` <button class="btn sm" data-act="updPay" data-pax="${p.id}">✏️ Update</button>`:''}</td></tr>`; }).join('')}</tbody></table></div>`:`<div class="empty">${q||HD.dep?'No passenger matches.':'No balances pending on upcoming trips 🎉'}</div>`}
    ${rows.length>6?`<button class="btn sm" data-deskall style="margin-top:10px">${HD.all?'Show fewer':`Show all ${rows.length}`}</button>`:''}`;
}
function homeDesk(){
  if(!can('money')) return '';
  const deps=[...K.departures].filter(d=>d.status!=='Cancelled').sort((a,b)=>String(b.depart_date).localeCompare(String(a.depart_date)));
  return `<div class="card" id="homeDesk"><div class="card-h"><h3>💳 Passenger payments</h3><button class="btn sm" data-go="payments">Payment history →</button></div>
    <div class="desk-f"><input class="inp" type="search" id="hdQ" placeholder="Find a passenger: name, phone or booking no." aria-label="Find a passenger" value="${esc(HD.q)}"><select class="inp" id="hdDep" aria-label="Trip"><option value="">All upcoming trips</option>${deps.map(d=>`<option value="${d.id}" ${String(HD.dep)===String(d.id)?'selected':''}>${esc(tripOf(d.trip_id)?.name||'')} — ${esc(depLabel(d))}</option>`).join('')}</select></div><div id="hdList">${deskRows()}</div></div>`;
}
function wireDesk(){
  const box=$('hdList'); if(!box) return;
  const draw=()=>{ box.innerHTML=deskRows(); wirePage(box); all(); }, all=()=>{ const b=box.querySelector('[data-deskall]'); if(b) b.onclick=()=>{ HD.all=!HD.all; draw(); }; };
  $('hdQ').oninput=e=>{ HD.q=e.target.value.trim(); HD.all=false; draw(); }; $('hdDep').onchange=e=>{ HD.dep=e.target.value; HD.all=false; draw(); }; all();
}
// 💳 on a trip: that trip's passengers in the payments box below.
function depMoney(id){
  HD.q=''; HD.dep=String(id); HD.all=true; closeOverlays(); if(page!=='dashboard') go('dashboard'); else renderDashboard();
  $('homeDesk')?.scrollIntoView({behavior:'smooth',block:'start'});
}
function stageBar(L){
  return `<div class="stagebar">${KMC_STAGES.map(s=>`<button style="--c:${s.c}" data-dgo="pipeline:${s.key}"><b>${L.filter(l=>stageOf(l)===s.key).length}</b><span>${s.icon} ${esc(s.label)}</span></button>`).join('')}</div>`;
}
// Buttons shared by every page: data-act / data-dgo / row clicks.
// Phones show each table row as a card (kmc.html): every cell carries its column's name.
function labelTables(el){
  el.querySelectorAll('.tbl-wrap>table').forEach(t=>{ const h=[...t.querySelectorAll('thead th')].map(x=>x.textContent.trim()); if(!h.length){ t.classList.add('rows'); return; }
    t.classList.add('cards'); t.querySelectorAll('tbody tr').forEach(r=>[...r.children].forEach((c,i)=>{ if(!c.colSpan||c.colSpan<2) c.dataset.l=h[i]||''; if(!c.textContent.trim()) c.classList.add('nil'); }));
    const f=t.querySelector('tfoot tr'); if(f){ let i=0; [...f.children].forEach(c=>{ c.dataset.l=i?h[i]||'':''; if(!c.textContent.trim()) c.classList.add('nil'); i+=c.colSpan||1; }); } });
}
function wirePage(el){
  el.querySelectorAll('[data-dgo]').forEach(b=>b.onclick=()=>{ const [p,arg,need]=b.dataset.dgo.split(':');
    if(p==='pipeline'){ PF.stage=arg||''; PX.need=need||''; } if(p==='payments'){ payF.status=arg||''; } if(p==='ledger'){ F.status=arg==='due'?'':F.status; F._due=arg==='due'; }
    go(p); });
  labelTables(el); wireGroups(el); wireTicks(el);
  el.querySelectorAll('[data-act]').forEach(b=>b.onclick=e=>{ e.preventDefault(); e.stopPropagation(); ACTIONS[b.dataset.act]?.(b.dataset); });
  el.querySelectorAll('[data-pax]:not([data-act])').forEach(r=>r.onclick=e=>{ if(e.target.closest('button,a,select,input')) return; can('money')?openPassenger(r.dataset.pax):null; });
  el.querySelectorAll('[data-dep]:not([data-act])').forEach(r=>r.onclick=e=>{ if(e.target.closest('button,a,select,input')) return; openDeparture(r.dataset.dep); });
  el.querySelectorAll('[data-lead]:not([data-act])').forEach(r=>r.onclick=e=>{ if(e.target.closest('button,a,select,input')) return; openLead(r.dataset.lead); });
}
const ACTIONS={
  ...GROUP_ACTIONS,
  openJoint:d=>openJoint(d.no), openDep:d=>openDeparture(d.id), depMoney:d=>depMoney(d.id), updPay:d=>updatePayments(d.pax), editPay:d=>correctPayment(d.id),
  allDues:()=>{ Object.assign(HD,{q:'',dep:'',all:true}); renderDashboard(); $('homeDesk')?.scrollIntoView({behavior:'smooth',block:'start'}); },
  editPax:d=>editPassenger(d.id), delPax:d=>deletePassenger(d.id),
  newPax:d=>editPassenger(null,{departure_id:d.dep}), newPay:d=>recordPayment(d.pax,d.group), newExp:d=>editExpense(null,{departure_id:d.dep}),
  newTrip:()=>editTrip(), editTrip:d=>editTrip(d.id), newDep:d=>editDeparture(null,{trip_id:d.trip}), editDep:d=>editDeparture(d.id),
  installStages:()=>installStages(), verify:d=>verifyPayment(d.id), receipt:d=>printReceipt(d.id), sendReceipt:d=>sendReceipt(d.id), setFu:d=>setFollowUp(d.id), doneFu:d=>doneFollowUp(d.id), reversePay:d=>reversePayment(d.id),
  editExp:d=>editExpense(d.id), reverseExp:d=>reverseExpense(d.id), audit:d=>showAudit(d.ent,d.id), openPax:d=>openPassenger(d.id),
};

/* ═════════ Pipeline ═════════ */
function renderPipeline(){
  const el=$('page-pipeline'), q=lc(PF.q);
  const all=leads.filter(inPipe), L=all.filter(pipeMatch).filter(l=>(!PF.mine||lc(l.Owner)===myEmail)&&(!q||`${l.Name} ${l.Phone} ${l.Destination}`.toLowerCase().includes(q)));
  const by={}; L.forEach(l=>{ const k=stageOf(l); (by[k]=by[k]||[]).push(l); });
  const others=Object.keys(by).filter(k=>!KST[k]);
  const cols=[...KMC_STAGES.map(s=>s.key),...others];
  const shown=PF.stage?[PF.stage]:cols, shownIds=shown.flatMap(k=>(by[k]||[]).map(l=>l.Id));
  const card=l=>{ const k=stageOf(l), fu=fuState(l), next=nextFu(l), todo=pendingAction(l), last=lastActivity(l), open=outcomeOf(k)==='open', days=daysSince(l.TravelStatusAt||l.Date||l.CreatedAt);
    return `<div class="lc ${fu==='over'?'over':''}" draggable="true" data-lead="${l.Id}" data-drag="${l.Id}">
      <b>${PX.sel?`<input type="checkbox" data-pick="${l.Id}" ${PX.sel.has(Number(l.Id))?'checked':''} aria-label="Select ${esc(leadName(l))}"> `:''}${esc(leadName(l))}</b>
      <div class="meta">${leadPhone(l)?`<span>📞 ${esc(leadPhone(l))}</span>`:''}${l.Destination?`<span>🏔️ ${esc(l.Destination)}</span>`:''}${days!=null?`<span>${days}d here</span>`:''}${l.Owner?`<span>👤 ${esc(staffName(l.Owner))}</span>`:''}${last?`<span title="Last activity">🕘 ${esc(fmtDT(last.toISOString()))}</span>`:''}</div>
      ${next||open?`<div class="meta">${next&&fu?`<span class="pill ${fu==='over'?'red':fu==='today'?'amber':'blue'}">⏰ ${esc(fuText(next))}</span>`:''}${open&&!l.Owner?'<span class="pill red">No agent</span>':''}${open&&!next?'<span class="pill amber">No follow-up</span>':''}</div>`:''}
      ${todo?`<div class="meta"><span>→ ${esc(todo)}</span></div>`:''}
      ${k==='lost'&&l.TravelLostReason?`<div class="meta"><span class="pill gray">${esc(l.TravelLostReason)}</span></div>`:''}
      <div class="acts"><select data-stage="${l.Id}" aria-label="Move to stage">${KMC_STAGES.map(s=>`<option value="${s.key}" ${s.key===k?'selected':''}>${s.icon} ${esc(s.label)}</option>`).join('')}${KST[k]?'':`<option value="${k}" selected>${esc(stageLabel(k))}</option>`}</select>
        ${moduleOn('inbox')?`<button class="btn sm" data-chat="${l.Id}" title="Open the chat">💬</button>`:''}</div>
    </div>`; };
  el.innerHTML=`
    <div class="phead"><div class="tile">🧭</div><div><h1>Enquiry Pipeline</h1><div class="sub">KMC journey — move a lead only when the stage's entry condition is met</div></div><div class="grow"></div>
      <div class="flt"><input class="inp" type="search" id="pfQ" placeholder="Name, phone, destination" value="${esc(PF.q)}" style="width:210px">
        <label class="ckl"><input type="checkbox" id="pfMine" ${PF.mine?'checked':''}> Mine</label>
        <select class="inp" id="pfStage"><option value="">All stages</option>${cols.map(k=>`<option value="${k}" ${PF.stage===k?'selected':''}>${esc(stageLabel(k))}</option>`).join('')}</select>
        <button class="btn sm" id="pfRules">📜 Working rules</button></div></div>
    ${pipeBar(all)}
    ${!stagesInstalled()?`<div class="notice">${can('settings')?'<button class="btn sm primary" data-act="installStages" style="float:right">Install KMC stages</button>':''}These stages are saved on each lead's travel status. Until the KMC stages are installed on the account, the Inbox and Drip Builder show the default travel stage names.</div>`:''}
    <div class="board">${shown.map(k=>{ const s=KST[k]||CUSTOM_STAGES[k]||{label:stageLabel(k),icon:'📌',c:'#94A3B8',when:'A stage from the default travel list.'}; const list=(by[k]||[]).sort((a,b)=>String(b.TravelStatusAt||b.Date||'').localeCompare(String(a.TravelStatusAt||a.Date||'')));
      return `<div class="col" style="--c:${s.c}" data-col="${k}"><div class="col-h" title="${esc(s.when||'')}">${s.icon} ${esc(s.label)}<span class="n">${list.length}</span></div>
        <div class="col-b">${list.slice(0,PF.stage?400:60).map(card).join('')}${list.length>(PF.stage?400:60)?`<div class="more">+${list.length-60} more — pick this stage above to see all</div>`:''}${list.length?'':'<div class="more">—</div>'}</div></div>`; }).join('')}</div>`;
  $('pfQ').oninput=e=>{ PF.q=e.target.value; clearTimeout(renderPipeline._t); renderPipeline._t=setTimeout(()=>{ renderPipeline(); const n=$('pfQ'); n.focus(); n.setSelectionRange(n.value.length,n.value.length); },250); };
  $('pfMine').onchange=e=>{ PF.mine=e.target.checked; renderPipeline(); };
  $('pfStage').onchange=e=>{ PF.stage=e.target.value; renderPipeline(); };
  $('pfRules').onclick=showRules; wirePipeBar(el,shownIds);
  el.querySelectorAll('[data-stage]').forEach(s=>s.onchange=()=>moveStage(Number(s.dataset.stage),s.value));
  el.querySelectorAll('[data-chat]').forEach(b=>b.onclick=e=>{ e.stopPropagation(); openInbox(b.dataset.chat); });
  // Drag a card to another column.
  el.querySelectorAll('[data-drag]').forEach(c=>c.addEventListener('dragstart',e=>{ e.dataTransfer.setData('text/plain',c.dataset.drag); }));
  el.querySelectorAll('[data-col]').forEach(col=>{
    col.addEventListener('dragover',e=>{ e.preventDefault(); col.classList.add('drop'); });
    col.addEventListener('dragleave',()=>col.classList.remove('drop'));
    col.addEventListener('drop',e=>{ e.preventDefault(); col.classList.remove('drop'); const id=Number(e.dataTransfer.getData('text/plain')); if(id&&KST[col.dataset.col]) moveStage(id,col.dataset.col); });
  });
  wirePage(el);
}
function showRules(){
  modal({title:'📜 Automation rules for every stage', wide:true, body:`<div class="tbl-wrap"><table><thead><tr><th>Trigger / condition</th><th>Required automation action</th></tr></thead><tbody>${RULES.map(([a,b])=>`<tr><td class="b">${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</tbody></table></div>
    <div class="notice">Drips are set up per stage in <b>💧 Drip Builder</b>: a campaign starts when a lead enters its stage and stops when the customer replies or the lead changes stage. The bilingual messages are in <b>📖 Message Library</b>.</div>`,
    foot:`<button class="btn" data-close>Close</button>${moduleOn('drips')?'<button class="btn primary" data-go="drips">Open Drip Builder</button>':''}`});
}
// Move a lead to a KMC stage: TravelStatus (+ follow-up date / lost reason), pipeline Stage won / lost,
// and a history entry — the same fields the Status Board writes.
async function moveStage(id,key,extra={}){
  const l=findLead(id); if(!l||!KST[key]) return;
  const from=stageOf(l);
  if(from===key&&!extra.force) return;
  if(key==='follow_up_pending'&&!extra.TravelFollowUpAt){ return askFollowUp(l,v=>moveStage(id,key,{...extra,TravelFollowUpAt:v})); }
  if(key==='lost'&&!extra.TravelLostReason){ return formModal({title:`🥀 Mark ${esc(leadName(l))} as Lost`, fields:[{k:'r',label:'Reason',type:'select',options:LOST_REASONS,req:true,span:true}], saveLabel:'Mark Lost', onSave:v=>moveStage(id,key,{...extra,TravelLostReason:v.r})}); }
  // Manual: Booking – Payment Pending → Confirmed only after the advance is received and recorded.
  if(key==='booking_closed'&&PRE_BOOKING.includes(from)&&!extra.ok){
    const pax=K.passengers.filter(p=>Number(p.lead_id)===Number(id)&&p.status!=='cancelled');
    const paid=pax.some(p=>(p.money?.total_paid||0)>0||p.money?.payment_status==='Part Paid'||p.money?.payment_status==='Paid');
    if(!paid){
      return modal({title:'Advance not recorded yet', body:`<p>KMC moves a lead to <b>Confirmed</b> only after the advance payment is received and recorded.</p>
        <p class="muted small">${pax.length?`${esc(leadName(l))} is booked as ${pax.map(p=>esc(p.booking_no)).join(', ')} but no verified payment is recorded.`:`${esc(leadName(l))} is not added as a passenger to a departure batch yet.`}</p>`,
        foot:`<button class="btn" data-close>Cancel</button>${can('reverse')?'<button class="btn" data-force>Move anyway</button>':''}${can('passengers')?`<button class="btn primary" data-book>${pax.length?'💳 Record the advance':'➕ Add as passenger'}</button>`:''}`,
        onOpen:m=>{ m.querySelector('[data-force]')?.addEventListener('click',()=>{ m.remove(); moveStage(id,key,{...extra,ok:true}); });
          m.querySelector('[data-book]')?.addEventListener('click',()=>{ m.remove(); pax.length?recordPayment(pax[0].id):editPassenger(null,{name:leadName(l),phone:leadPhone(l),lead_id:id,email:l.Email||''}); }); }});
    }
  }
  if(await saveLead(l,stagePatch(l,key,extra))) toast(`${leadName(l)} → ${KST[key].label}`);
}
const ensureStageCols=()=>Promise.all([['TravelStatus'],['TravelStatusAt'],['TravelStatusBy'],['TravelFollowUpAt'],['TravelLostReason'],['ReminderDate'],['TravelStatusLog','LongText']].map(([n,t])=>ensureLeadCol(n,t)));
function stagePatch(l,key,extra={}){
  const now=new Date().toISOString(), from=stageOf(l), fu=extra.TravelFollowUpAt;
  const patch={TravelStatus:key, TravelStatusAt:now, TravelStatusBy:myEmail, ...(fu?{TravelFollowUpAt:fu,ReminderDate:fu}:{}), ...(extra.TravelLostReason?{TravelLostReason:extra.TravelLostReason}:{})};
  // The follow-up date stays with the enquiry when it leaves Follow-up Pending.
  if(!fu&&from==='follow_up_pending'&&nextFu(l)) patch.ReminderDate=nextFu(l);
  const out=KST[key].outcome, st=lc(l.Stage);
  if(out==='won'&&st!=='won'&&st!=='converted') patch.Stage='won';
  else if(out==='lost'&&st!=='lost') patch.Stage='lost';
  else if(out==='open'&&['won','converted','lost'].includes(st)) patch.Stage='new';
  let log=parseJSON(l.TravelStatusLog,[]); if(!Array.isArray(log)) log=[];
  log=[{at:now, by:myEmail, from, to:key, ...(fu?{fu}:{}), ...(extra.TravelLostReason?{reason:extra.TravelLostReason}:{})},...log];
  patch.TravelStatusLog=JSON.stringify(log.slice(0,200));
  return patch;
}
function askFollowUp(l,cb){
  const m=formModal({title:`⏰ Follow-up for ${esc(leadName(l))}`, fields:[{k:'d',label:'Callback date',type:'date',req:true,def:addDays(todayStr(),1)},{k:'t',label:'Time (optional)',type:'time'}],
    saveLabel:'Save follow-up', note:'Move here only when the customer asked KMC to contact them later or at a specific time.', onSave:v=>cb(v.t?`${v.d}T${v.t}`:v.d)});
  return m;
}

/* ═════════ Follow-ups & dues ═════════ */
let fuTab='';
function fuList(list,acts=false){
  if(!list.length) return '<div class="empty">Nothing due. 🎉</div>';
  return `<div class="tbl-wrap"><table><tbody>${list.map(l=>{ const s=fuState(l); return `<tr class="click" data-lead="${l.Id}"><td><b>${esc(leadName(l))}</b><div class="small muted">${esc(leadPhone(l))}${l.Destination?' · '+esc(l.Destination):''}</div></td>
    <td class="nowrap"><span class="pill ${s==='over'?'red':s==='today'?'amber':'blue'}">${esc(fuText(nextFu(l)))}</span></td><td>${stageChip(stageOf(l))}</td><td class="small">${esc(staffName(l.Owner))}</td>${acts?`<td class="nowrap"><button class="btn sm green" data-act="doneFu" data-id="${l.Id}">✓ Done</button> <button class="btn sm" data-act="setFu" data-id="${l.Id}">Reschedule</button></td>`:''}</tr>`; }).join('')}</tbody></table></div>`;
}
function renderFollowups(){
  const el=$('page-followups'), t=todayStr();
  const L=leads.filter(inPipe).filter(l=>fuState(l)).sort((a,b)=>nextFu(a).localeCompare(nextFu(b))), n=s=>L.filter(l=>fuState(l)===s).length;
  const tab=fuTab||(n('over')?'over':n('today')?'today':'later');
  const soon=K.departures.filter(d=>d.depart_date>=t&&d.depart_date<=addDays(t,30)&&d.status!=='Cancelled');
  const dues=can('money')?K.passengers.filter(p=>p.status!=='cancelled'&&(p.money?.balance||0)>0&&soon.some(d=>d.id===p.departure_id))
    .sort((a,b)=>String(depOf(a.departure_id)?.depart_date).localeCompare(String(depOf(b.departure_id)?.depart_date))):[];
  el.innerHTML=`
    <div class="phead"><div class="tile">⏰</div><div><h1>Follow-ups & Dues</h1><div class="sub">Callbacks and follow-ups (the agent is reminded when each is due), and balances due before departures in the next 30 days</div></div></div>
    <div class="row">
      <div class="card"><div class="card-h"><h3>📞 Callbacks and follow-ups</h3><span class="small muted">${n('over')} overdue · ${n('today')} today</span></div>
        <div class="tabs">${[['over','Overdue'],['today','Today'],['later','Upcoming']].map(([k,t])=>`<button class="${tab===k?'on':''}" data-futab="${k}">${t} (${n(k)})</button>`).join('')}</div>${fuList(L.filter(l=>fuState(l)===tab),true)}</div>
      ${can('money')?`<div class="card"><div class="card-h"><h3>🧾 Balances due — departing within 30 days</h3><span class="small muted">${money(dues.reduce((s,p)=>s+p.money.balance,0))}</span></div>
        ${dues.length?`<div class="tbl-wrap"><table><thead><tr><th>Passenger</th><th>Batch</th><th class="num">Balance</th><th></th></tr></thead><tbody>${dues.map(p=>{ const d=depOf(p.departure_id); const n=waNum(p.phone);
          const msg=`Hello ${p.name.split(' ')[0]}, this is a reminder from ${K.settings?.org_short||'KMC'} that the balance of ${money(p.money.balance)} for ${tripOf(d?.trip_id)?.name||'your trip'} (departing ${fmtDate(d?.depart_date)}) is due. Please share the payment confirmation once completed. Thank you!`;
          return `<tr class="click" data-pax="${p.id}"><td><b>${esc(p.name)}</b><div class="small muted">${esc(p.booking_no)} · ${esc(p.phone)}</div></td><td class="small">${esc(depLabel(d))}</td><td class="num b">${money(p.money.balance)}</td>
          <td class="nowrap">${n?`<a class="btn sm wa" target="_blank" rel="noopener" href="https://wa.me/${n}?text=${encodeURIComponent(msg)}">💬 Remind</a>`:''} ${can('record')?`<button class="btn sm" data-act="newPay" data-pax="${p.id}">💳</button>`:''}</td></tr>`; }).join('')}</tbody></table></div>`:'<div class="empty">No balances due for upcoming departures.</div>'}</div>`:''}
    </div>
    <div class="notice">Payment reminders go only when an amount is genuinely outstanding, and stop as soon as the payment is recorded (manual, section 3). The 💬 Remind button opens WhatsApp with the message ready for you to check and send.</div>`;
  el.querySelectorAll('[data-futab]').forEach(b=>b.onclick=()=>{ fuTab=b.dataset.futab; renderFollowups(); });
  wirePage(el);
}

/* ═════════ Lead drawer ═════════ */
function dripTx(label,text,action){ return `<div class="tx"><div class="tx-h"><span class="lg">${label}</span>${action||''}</div><div class="txt">${esc(text)}</div></div>`; }
function openLead(id){
  const l=findLead(id); if(!l) return toast('This enquiry is not in your list','err');
  const k=stageOf(l), pax=K.passengers.filter(p=>Number(p.lead_id)===Number(id));
  let log=parseJSON(l.TravelStatusLog,[]); if(!Array.isArray(log)) log=[];
  const lib=(window.KMC_LIBRARY||[]).find(s=>s.stage===k);
  const n=waNum(l.Phone);
  const o=drawer(`${esc(leadName(l))}`,`${esc(leadPhone(l))}${l.Destination?' · '+esc(l.Destination):''} · ${esc(stageLabel(k))}`,`
    <div class="kv"><div><span>Stage</span><b>${stageChip(k)}</b></div><div><span>Owner</span><b>${esc(staffName(l.Owner))}</b></div>
      <div><span>Enquired</span><b>${esc(fmtDate(l.Date||l.CreatedAt))}</b></div>${leadKv(l)}${l.TravelLostReason&&k==='lost'?`<div><span>Lost reason</span><b>${esc(l.TravelLostReason)}</b></div>`:''}</div>
    <div class="card"><div class="card-h"><h3>Move to stage</h3></div><div class="chips">${KMC_STAGES.map(s=>`<button class="chip ${s.key===k?'on':''}" data-mv="${s.key}" title="${esc(s.when)}">${s.icon} ${esc(s.label)}</button>`).join('')}</div>
      ${KST[k]?`<div class="small muted" style="margin-top:8px">Entry condition: ${esc(KST[k].when)}</div>`:''}</div>
    ${l.OffPipeline==='Yes'?'<div class="notice">This customer was removed from the pipeline. Their record, chat and history are kept.</div>':''}${leadExtras(l)}
    <div class="card"><div class="card-h"><h3>🎒 Bookings</h3>${can('passengers')?`<span class="flt"><button class="btn sm primary" data-addpax>➕ Add to a batch</button><button class="btn sm" data-addgrp>👥 Group booking</button></span>`:''}</div>
      ${pax.length?`<div class="tbl-wrap"><table><tbody>${pax.map(p=>`<tr class="click ${p.status==='cancelled'?'off':''}" data-pax="${p.id}"><td><b>${esc(p.booking_no)}</b> · ${esc(depLabel(depOf(p.departure_id)))}</td><td>${p.money?statusPill(p.money.payment_status):''}</td><td class="num">${p.money?.balance!=null?money(p.money.balance):''}</td></tr>`).join('')}</tbody></table></div>`:'<div class="muted small">Not booked on a departure batch yet.</div>'}</div>
    ${lib&&lib.drips.length?`<div class="card"><div class="card-h"><h3>📖 Messages for this stage</h3><span class="small muted">${esc(lib.timing)}</span></div><div class="drips">${lib.drips.map(d=>`<div class="drip"><div class="w">${esc(d.when)}</div>
      ${dripTx('EN',d.en,n?`<a class="btn sm wa" target="_blank" rel="noopener" href="https://wa.me/${n}?text=${encodeURIComponent(d.en)}">Send</a>`:'')}
      ${dripTx('മലയാളം',d.ml,n?`<a class="btn sm wa" target="_blank" rel="noopener" href="https://wa.me/${n}?text=${encodeURIComponent(d.ml)}">Send</a>`:'')}</div>`).join('')}</div></div>`:''}
    <div class="card"><div class="card-h"><h3>🕘 Stage history</h3></div>${log.length?`<div class="tbl-wrap"><table><tbody>${log.slice(0,25).map(x=>`<tr><td class="small nowrap">${esc(fmtDT(x.at))}</td><td class="small">${esc(stageLabel(x.from||'new'))} → <b>${esc(stageLabel(x.to))}</b>${x.reason?` · ${esc(x.reason)}`:''}${x.fu?` · ⏰ ${esc(fmtDT(x.fu))}`:''}</td><td class="small muted">${esc(x.rule?'Rule: '+x.rule:x.by==='auto'?'Automation':staffName(x.by))}</td></tr>`).join('')}</tbody></table></div>`:'<div class="muted small">No stage changes recorded yet.</div>'}</div>${K.role==='admin'?`<div><button class="btn sm danger" data-dellead>🗑️ Delete contact</button></div>`:''}`,
    `${moduleOn('inbox')?`<button class="btn sm" data-chatl>💬 Chat</button>`:''}${n?`<a class="btn sm wa" target="_blank" rel="noopener" href="https://wa.me/${n}">WhatsApp</a>`:''}`);
  wireLead(o,Number(id));
  o.querySelectorAll('[data-mv]').forEach(b=>b.onclick=async()=>{ await moveStage(Number(id),b.dataset.mv); if(document.body.contains(o)) openLead(id); });
  o.querySelector('[data-addgrp]')?.addEventListener('click',()=>newGroup({lead:l}));
  o.querySelector('[data-addpax]')?.addEventListener('click',()=>editPassenger(null,{lead:l}));
  o.querySelector('[data-chatl]')?.addEventListener('click',()=>openInbox(id));
  o.querySelector('[data-dellead]')?.addEventListener('click',()=>deleteLead(id));
  wirePage(o);
}

// Admin: delete the contact (the lead record) — it leaves the pipeline, Leads and the Inbox list.
// Trip bookings, payments and receipts are accounts records and stay.
function deleteLead(id){
  const l=findLead(id); if(!l) return;
  if(K.role!=='admin') return toast('Only an admin can delete a contact','err');
  const booked=(K.passengers||[]).filter(p=>Number(p.lead_id)===Number(id)&&p.status!=='cancelled').length;
  modal({title:'Delete this contact?',
    body:`<p><b>${esc(leadName(l))}</b>${leadPhone(l)?' · '+esc(leadPhone(l)):''} will be removed from the pipeline, Leads and the Travel Inbox list. This cannot be undone.</p>
      ${booked?`<div class="notice" style="margin-top:10px">${booked} trip booking${booked>1?'s are':' is'} linked to this contact. ${booked>1?'They stay':'It stays'} in Trip Accounts with ${booked>1?'their':'its'} payments and receipts.</div>`:''}`,
    foot:`<button class="btn" data-close>Cancel</button><button class="btn danger fill" data-yes>🗑️ Delete</button>`,
    onOpen:bg=>bg.querySelector('[data-yes]').onclick=async e=>{
      const b=e.currentTarget; b.disabled=true;
      try{
        await api(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{method:'DELETE',body:JSON.stringify({Id:Number(id)})});
        leads=leads.filter(x=>Number(x.Id)!==Number(id));
        closeOverlays(); buildNav(); render(); toast('Contact deleted');
      }catch(err){ b.disabled=false; toast('Could not delete: '+err.message,'err'); }
    }});
}

/* ═════════ Trips & batches ═════════ */
function depTable(list,{compact=false}={}){
  const money_=can('money');
  return `<div class="tbl-wrap"><table><thead><tr><th>Departure</th><th>Batch</th>${compact?'':'<th>Trip</th>'}<th class="num">Pax</th>${money_?'<th class="num">Revenue</th><th class="num">Received</th><th class="num">Balance</th>'+(compact?'':'<th class="num">Expenses</th><th class="num">Net</th>'):'<th>Payment status</th>'}<th>Coordinator</th><th>Status</th></tr></thead>
    <tbody>${list.map(d=>{ const t=K.totals.departures?.[d.id]||{}; const pct=money_&&t.revenue?Math.round((t.received||0)*100/t.revenue):0;
      return `<tr class="click" data-dep="${d.id}"><td class="nowrap"><b>${esc(fmtDate(d.depart_date))}</b>${d.return_date?`<div class="small muted">to ${esc(fmtShort(d.return_date))}</div>`:''}</td><td class="b">${esc(d.code)}</td>${compact?'':`<td>${esc(tripOf(d.trip_id)?.name||'')}</td>`}
      <td class="num">${seatsText(t,d.capacity)}</td>
      ${money_?`<td class="num">${money(t.revenue)}</td><td class="num">${money(t.received)}<div class="bar" style="margin-top:3px"><i style="width:${pct}%"></i></div></td><td class="num ${t.balance?'b':''}">${money(t.balance)}</td>${compact?'':`<td class="num">${money(t.expenses)}</td><td class="num b">${money(t.net)}</td>`}`
        :`<td class="small">${t.paid||0} paid · ${t.part||0} part · ${t.unpaid||0} not paid</td>`}
      <td class="small">${esc(staffName(d.coordinator))}</td><td>${depStatusPill(d.status)}</td></tr>`; }).join('')}</tbody></table></div>`;
}
function renderTrips(){
  const el=$('page-trips');
  const trips=K.trips.filter(t=>!F.trip||String(t.id)===String(F.trip));
  el.innerHTML=`
    <div class="phead"><div class="tile">🏔️</div><div><h1>Trips & Departure Batches</h1><div class="sub">One trip / package → many departure batches, each with its own coordinator, status and notes</div></div><div class="grow"></div>
      ${can('setup')?'<button class="btn primary" data-act="newTrip">➕ New trip</button>':''}</div>
    ${filterBar({status:false,q:false})}
    ${!K.trips.length?`<div class="card empty">${can('setup')?'No trips yet. Create the first trip (e.g. “Hampta Pass Trek”), then add its departure batches.':'No departure batches are assigned to you yet.'}</div>`:''}
    ${trips.map(t=>{ const deps=filteredDeps().filter(d=>d.trip_id===t.id); const tot=deps.reduce((a,d)=>{ const x=K.totals.departures?.[d.id]||{}; ['passengers','revenue','received','balance','expenses','net'].forEach(k=>a[k]=(a[k]||0)+(x[k]||0)); return a; },{});
      return `<div class="card"><div class="card-h"><div><h3>🏔️ ${esc(t.name)} ${t.status==='archived'?'<span class="pill gray">Archived</span>':''}</h3>${t.notes?`<div class="small muted">${esc(t.notes)}</div>`:''}</div>
        <div class="flt">${can('money')?`<span class="small muted">${tot.passengers||0} pax · received ${money(tot.received)} of ${money(tot.revenue)} · net ${money(tot.net)}</span>`:''}
        ${can('setup')?`<button class="btn sm" data-act="editTrip" data-id="${t.id}">✏️ Edit</button><button class="btn sm primary" data-act="newDep" data-trip="${t.id}">➕ Departure batch</button>`:''}</div></div>
        ${deps.length?depTable(deps):'<div class="muted small">No departure batches yet.</div>'}</div>`; }).join('')}`;
  wireFilters(el,renderTrips); wirePage(el);
}
function editTrip(id){
  const t=id?tripOf(id):{};
  formModal({title:id?'✏️ Edit trip':'➕ New trip / package', values:t, fields:[{k:'name',label:'Trip / package name',req:true,span:true,ph:'e.g. Hampta Pass Trek'},{k:'notes',label:'Notes',type:'textarea',span:true},
    ...(id?[{k:'status',label:'Status',type:'select',blank:false,options:[['active','Active'],['archived','Archived']]}]:[])],
    onSave:async v=>{ const r=await kmc('/trips',{id:id||undefined,...v}); await loadKmc(); render(); toast(id?'Trip saved':'Trip created'); if(!id) editDeparture(null,{trip_id:r.id}); }});
}
function editDeparture(id,pre={}){
  const d=id?depOf(id):{status:'Open for booking',...pre};
  formModal({title:id?`✏️ Edit batch ${esc(d.code)}`:'➕ New departure batch', values:d, fields:[
    {k:'trip_id',label:'Trip',type:'select',req:true,blank:false,options:K.trips.map(t=>[t.id,t.name]),span:true},
    {k:'code',label:'Batch code',req:true,ph:'e.g. HMP-MAY-01',hint:'Unique — printed on receipts and reports'},
    {k:'status',label:'Status',type:'select',blank:false,options:['Planned','Open for booking','Full','Confirmed','Completed','Cancelled']},
    {k:'depart_date',label:'Departure date',type:'date',req:true},{k:'return_date',label:'Return date',type:'date'},
    {k:'coordinator',label:'Coordinator',type:'select',options:team().map(m=>[m.email,m.name]),blank:'— Not assigned —',hint:'Sees this batch and its passengers'},
    {k:'capacity',label:'Seats (optional)',type:'number'},{k:'notes',label:'Notes',type:'textarea',span:true}],
    onSave:async v=>{ await kmc('/departures',{id:id||undefined,...v}); await loadKmc(); render(); toast('Batch saved'); }});
}
function openDeparture(id){
  const d=depOf(id); if(!d) return; const t=K.totals.departures?.[d.id]||{};
  const pax=K.passengers.filter(p=>p.departure_id===d.id), exps=K.expenses.filter(e=>e.departure_id===d.id);
  const o=drawer(`${esc(d.code)} · ${esc(tripOf(d.trip_id)?.name||'')}`,`${esc(fmtDate(d.depart_date))}${d.return_date?' → '+esc(fmtDate(d.return_date)):''} · Coordinator: ${esc(staffName(d.coordinator))}`,`
    ${can('money')?`<div class="kv"><div><span>Passengers</span><b>${seatsText(t,d.capacity)}</b></div><div><span>Package revenue</span><b>${money(t.revenue)}</b></div><div><span>Received</span><b>${money(t.received)}</b></div>
      <div><span>Balance due</span><b>${money(t.balance)}</b></div>${t.charges?`<div><span>Cancellation charges kept</span><b>${money(t.charges)}</b></div>`:''}${t.refundable?`<div><span>Cancelled, to settle</span><b style="color:var(--red)">${money(t.refundable)}</b></div>`:''}<div><span>Expenses</span><b>${money(t.expenses)}</b></div><div><span>Net collection</span><b>${money(t.net)}</b></div></div>`:''}
    ${d.notes?`<div class="notice">${esc(d.notes)}</div>`:''}
    <div class="card"><div class="card-h"><h3>🧑‍🤝‍🧑 Passengers</h3>${can('passengers')?`<span class="flt"><button class="btn sm primary" data-act="newPax" data-dep="${d.id}">➕ Passenger</button><button class="btn sm" data-act="newGrp" data-dep="${d.id}">👥 Group booking</button></span>`:''}</div>${paxTable(pax,{dep:false,ctx:'dep:'+d.id})}</div>${groupCard(pax)}
    ${can('money')?`<div class="card"><div class="card-h"><h3>🧾 Expenses</h3>${can('expenses')?`<button class="btn sm primary" data-act="newExp" data-dep="${d.id}">➕ Expense</button>`:''}</div>${expTable(exps,{dep:false})}</div>`:''}`,
    `${can('setup')?`<button class="btn sm" data-act="editDep" data-id="${d.id}">✏️ Edit</button>`:''}${can('audit')?`<button class="btn sm" data-act="audit" data-ent="departure" data-id="${d.id}">🕘</button>`:''}`);
  wirePage(o);
}

/* ═════════ Passenger ledger ═════════ */
// ctx = the list it is in ('ledger', 'dep:3', 'grp:2'): then passengers can be ticked and handled together (kmc-many.js).
function paxTable(list,{dep=true,full=false,ctx=''}={}){
  if(!list.length) return '<div class="empty">No passengers.</div>';
  const M=can('money'), ins=K.instalments, T=!!ctx&&canTick(list);
  const tot={cost:0,paid:0,bal:0,by:{}};
  const rows=list.map(p=>{ const m=p.money||{}; const d=depOf(p.departure_id); const off=p.status==='cancelled';
    if(!off&&M){ tot.cost+=Number(p.package_cost)||0; tot.paid+=m.total_paid||0; tot.bal+=m.balance||0; ins.forEach(i=>tot.by[i.key]=(tot.by[i.key]||0)+(m.by_instalment?.[i.key]||0)); }
    const rcpts=M?K.payments.filter(x=>x.passenger_id===p.id&&x.status==='verified').map(x=>x.receipt_no):[];
    return `<tr class="${M?'click':''} ${off?'off':''}" data-pax="${p.id}"><td>${T?tickBox(p):''}<b>${esc(p.name)}</b>${typeTag(p)}${off?' <span class="pill gray">Cancelled</span>':p.named===0?' <span class="pill amber">Name to add</span>':''}<div class="small muted">${esc(p.booking_no)}${p.plan?' · '+esc(p.plan):''}${p.group_id?` · 👥 ${esc(grpOf(p.group_id)?.group_no||'')}`:''}</div></td>
      ${dep?`<td class="nowrap small">${esc(fmtShort(d?.depart_date))}<div class="b">${esc(d?.code||'')}</div></td>`:''}<td class="small nowrap">${esc(p.phone||'')}</td>
      ${M?`<td class="num">${money(p.package_cost)}</td>${full?ins.map(i=>`<td class="num">${money(m.by_instalment?.[i.key],{zero:false})}</td>`).join(''):''}<td class="num">${money(m.total_paid)}${m.pending?`<div class="small" style="color:var(--amber)">+${money(m.pending)} to verify</div>`:''}</td><td class="num b">${money(m.balance)}${m.overpaid?`<div class="small" style="color:var(--violet)">${money(m.overpaid)} over</div>`:''}${m.refundable>0?`<div class="small" style="color:var(--red)">${money(m.refundable)} to settle</div>`:''}</td>`:''}
      <td>${statusPill(m.payment_status)}${!M&&m.balance_due?'':''}</td>
      ${full?`<td class="small">${esc(rcpts.join(', '))}</td><td class="small muted">${esc(p.notes||'')}</td>`:''}
      ${M?`<td class="nowrap acts">${off?'':`${can('record')?`<button class="btn sm" data-act="newPay" data-pax="${p.id}" title="Record payment" aria-label="Record payment">💳</button>`:''}${can('passengers')?` <button class="btn sm" data-act="editPax" data-id="${p.id}" title="Edit passenger" aria-label="Edit ${esc(p.name)}">✏️</button>`:''}`}${can('cancel_passenger')?` <button class="btn sm danger" data-act="delPax" data-id="${p.id}" title="Delete passenger" aria-label="Delete ${esc(p.name)}">🗑️</button>`:''}</td>`:''}</tr>`; }).join('');
  const html=`<div class="tbl-wrap"><table><thead><tr><th>Passenger</th>${dep?'<th>Departure</th>':''}<th>Phone</th>${M?`<th class="num">Package cost</th>${full?ins.map(i=>`<th class="num">${esc(i.label)}</th>`).join(''):''}<th class="num">Total paid</th><th class="num">Balance</th>`:''}<th>Status</th>${full?'<th>Receipts</th><th>Notes</th>':''}${M?'<th></th>':''}</tr></thead>
    <tbody>${rows}</tbody>${M&&list.length>1?`<tfoot><tr><td>Total (${list.filter(p=>p.status!=='cancelled').length})</td>${dep?'<td></td>':''}<td></td><td class="num">${money(tot.cost)}</td>${full?ins.map(i=>`<td class="num">${money(tot.by[i.key])}</td>`).join(''):''}<td class="num">${money(tot.paid)}</td><td class="num">${money(tot.bal)}</td><td></td>${full?'<td></td><td></td>':''}<td></td></tr></tfoot>`:''}</table></div>`;
  return T?`<div class="paxsel" data-ctx="${ctx}">${tickHead}${html}${tickBar}</div>`:html;
}
function renderLedger(){
  const el=$('page-ledger');
  let list=filteredPax({withCancelled:F._cancelled});
  if(F._due) list=list.filter(p=>(p.money?.balance||0)>0);
  el.innerHTML=`
    <div class="phead"><div class="tile">🧑‍🤝‍🧑</div><div><h1>Passenger Ledger</h1><div class="sub">One record per passenger, linked to one departure batch · instalments · total paid · balance · status</div></div><div class="grow"></div>
      ${can('passengers')?'<button class="btn primary" data-act="newPax">➕ Passenger</button><button class="btn" data-act="newGrp">👥 Group booking</button>':''}${can('money')?'<button class="btn" id="lgXlsx">⬇️ Excel</button>':''}</div>
    ${filterBar()}
    <div class="flt"><label class="ckl"><input type="checkbox" id="lgDue" ${F._due?'checked':''}> Balance due only</label><label class="ckl"><input type="checkbox" id="lgCan" ${F._cancelled?'checked':''}> Show cancelled</label><span class="small muted">${list.length} passenger${list.length===1?'':'s'}</span></div>
    ${groupCard(list)}${paxTable(list,{full:can('money'),ctx:'ledger'})}`;
  $('lgDue').onchange=e=>{ F._due=e.target.checked; renderLedger(); };
  $('lgCan').onchange=e=>{ F._cancelled=e.target.checked; renderLedger(); };
  $('lgXlsx')?.addEventListener('click',()=>exportReport('passengers'));
  wireFilters(el,renderLedger); wirePage(el);
}
function editPassenger(id,pre={}){
  const p=id?paxOf(id):{plan:K.settings?.plans?.[0]||'',pax_type:'adult',departure_id:F.dep||'',...Object.fromEntries(Object.entries(pre).filter(([,v])=>v))};
  const deps=K.departures.filter(d=>d.status!=='Cancelled'||String(d.id)===String(p.departure_id));
  if(!deps.length) return toast(can('setup')?'Create a trip and a departure batch first (Trips & Batches).':'No departure batch to add passengers to yet — ask the admin.','err');
  const m=formModal({title:id?`✏️ Edit ${esc(p.name)} · ${esc(p.booking_no)}`:'➕ New passenger', values:p, fields:[
    {k:'departure_id',label:'Departure batch',type:'select',req:true,options:deps.map(d=>[d.id,`${tripOf(d.trip_id)?.name||''} — ${d.code} · ${fmtDate(d.depart_date)}`]),span:true},
    {k:'name',label:'Passenger name',req:true},{k:'phone',label:'Phone number',type:'tel'},
    {k:'pax_type',label:'Traveller',type:'select',blank:false,options:PAX_TYPES},{k:'email',label:'Email',type:'email'},{k:'plan',label:'Package / plan',list:K.settings?.plans||[]},
    {k:'package_cost',label:'Total package cost',type:'number',req:true,hint:'Agreed price for this passenger'},
    {k:'notes',label:'Notes / expense note',type:'textarea',span:true}],
    note:id?'':'A unique booking ID is given on save. Payments are recorded separately, one transaction per instalment.',
    onSave:async (v,f)=>{ const r=await kmc('/passengers',{id:id||undefined,lead_id:p.lead_id||Number(f.dataset.lead)||undefined,...v}); await loadKmc(); render(); buildNav();
      toast(id?'Passenger saved':`Booked: ${r.booking_no}`);
      if(!id&&can('record')) setTimeout(()=>{ if(confirm(`Record the advance for ${v.name} now?`)) recordPayment(r.id); },150); }});
  // The price follows the type while it is still the group's rate for the old one; an infant starts free.
  const cost=m.querySelector('[data-k="package_cost"]'), type=m.querySelector('[data-k="pax_type"]'), g=grpOf(p.group_id)||{}, rateOf=t=>({adult:g.rate,child:g.child_rate,infant:g.infant_rate??0})[t]; let was=type.value;
  type.onchange=()=>{ const now=rateOf(type.value); if(now!=null&&(cost.value===''||Number(cost.value)===rateOf(was))) cost.value=now; was=type.value; };
  if(!id) contactPicker(m,pre.lead);
}
// Delete = off every list, total and report (a booking added by mistake). With money on it the booking
// is cancelled instead, or its payments are reversed first, so nothing received ever disappears.
function deletePassenger(id){
  const p=paxOf(id); if(!p) return; const live=K.payments.filter(x=>x.passenger_id===p.id&&x.status!=='reversed');
  if(live.length){
    const m=modal({title:`🗑️ ${esc(p.name)} has payments`, body:`<div class="notice">${live.length} payment${live.length===1?'':'s'} (${money(live.reduce((s,x)=>s+Number(x.amount),0))}) ${live.length===1?'is':'are'} recorded for ${esc(p.booking_no)}, so it can't be deleted.<br><br>If the traveller is not going, <b>cancel the booking</b>: the payments stay in the history. If the entry is wrong, reverse the payment first, then delete.</div>`,
      foot:`<button class="btn" data-close>Close</button>${p.status!=='cancelled'?'<button class="btn danger" data-cancel>Cancel booking</button>':''}`});
    m.querySelector('[data-cancel]')?.addEventListener('click',()=>{ m.remove(); cancelPassenger(p); }); return;
  }
  const m=modal({title:`🗑️ Delete ${esc(p.name)}?`, body:`<div>${esc(p.booking_no)} · ${esc(depLabel(depOf(p.departure_id)))} · ${money(p.package_cost)}</div><div class="notice">It is removed from the ledger, the departure batch, totals and reports. The change history keeps who deleted it.</div><div class="err-box hidden" data-err></div>`,
    foot:`<button class="btn" data-close>Keep</button><button class="btn danger" data-del>Delete passenger</button>`});
  const b=m.querySelector('[data-del]'), er=m.querySelector('[data-err]');
  b.onclick=async()=>{ b.disabled=true; er.classList.add('hidden');
    try{ await kmc('/passengers/delete',{id:p.id}); }catch(e){ er.textContent=e.message; er.classList.remove('hidden'); b.disabled=false; return; }
    closeOverlays(); toast(`${p.name} deleted`); await loadKmc(); render(); buildNav(); };
}
function openPassenger(id){
  const p=paxOf(id); if(!p) return; const d=depOf(p.departure_id), m=p.money||{};
  const pays=K.payments.filter(x=>x.passenger_id===p.id&&!x.group_id).sort((a,b)=>b.id-a.id);
  const lead=p.lead_id?findLead(p.lead_id):null;
  const o=drawer(`${esc(p.name)}`,`${esc(p.booking_no)} · ${esc(tripOf(d?.trip_id)?.name||'')} · ${esc(depLabel(d))}${p.status==='cancelled'?' · <b style="color:var(--red)">Cancelled</b>':''}`,`
    <div class="kv"><div><span>Package cost</span><b>${money(p.package_cost)}</b></div><div><span>Total paid</span><b>${money(m.total_paid)}</b></div><div><span>Balance</span><b>${money(m.balance)}</b></div>
      <div><span>Status</span><b>${statusPill(m.payment_status)}</b></div>${m.pending?`<div><span>Awaiting verification</span><b style="color:var(--amber)">${money(m.pending)}</b></div>`:''}${m.overpaid?`<div><span>Overpaid</span><b style="color:var(--violet)">${money(m.overpaid)}</b></div>`:''}</div>
    ${p.status==='cancelled'?settleCard(p):''}<div class="card"><div class="card-h"><h3>Instalments</h3></div><div class="kv">${K.instalments.map(i=>`<div><span>${esc(i.label)}</span><b>${money(m.by_instalment?.[i.key],{zero:true})}</b></div>`).join('')}</div></div>
    <div class="card"><div class="card-h"><h3>💳 Payment history</h3>${can('record')&&p.status!=='cancelled'?`<button class="btn sm sun" data-act="newPay" data-pax="${p.id}">💳 Record payment</button>`:''}</div>${pays.length?payTable(pays,{pax:false}):`<div class="muted small">${p.group_id?'No payment of their own.':'No payments yet.'}</div>`}</div>${sharesCard(p)}${p.status==='cancelled'?'':settleCard(p)}
    <div class="card"><div class="card-h"><h3>Details</h3></div><div class="kv"><div><span>Traveller</span><b>${esc((PAX_TYPES.find(x=>x[0]===p.pax_type)||PAX_TYPES[0])[1])}</b></div><div><span>Traveller ID</span><b>${esc(p.traveller_no||'—')}</b></div><div><span>Phone</span><b>${esc(p.phone||'—')}</b></div><div><span>Email</span><b>${esc(p.email||'—')}</b></div><div><span>Plan</span><b>${esc(p.plan||'—')}</b></div>
      <div><span>Created</span><b class="small">${esc(fmtDT(p.created_at))} · ${esc(staffName(p.created_by))}</b></div>${p.updated_at!==p.created_at?`<div><span>Last change</span><b class="small">${esc(fmtDT(p.updated_at))} · ${esc(staffName(p.updated_by))}</b></div>`:''}</div>
      ${p.notes?`<div class="notice" style="margin-top:10px">${esc(p.notes)}</div>`:''}${p.cancel_reason?`<div class="notice bad" style="margin-top:10px">Cancelled: ${esc(p.cancel_reason)}</div>`:''}
      ${lead?`<div style="margin-top:10px"><button class="btn sm" data-lead="${lead.Id}">🧭 Enquiry: ${esc(stageLabel(stageOf(lead)))}</button></div>`:''}</div>`,
    `${can('passengers')&&p.status!=='cancelled'?`<button class="btn sm" data-edit>✏️ Edit</button>${p.group_id?'':`<button class="btn sm" data-act="toGrp" data-id="${p.id}">👥 Make a group</button>`}`:''}${can('cancel_passenger')&&p.status!=='cancelled'?'<button class="btn sm danger" data-cancel>Cancel booking</button>':''}${can('cancel_passenger')?`<button class="btn sm danger" data-act="delPax" data-id="${p.id}">🗑️ Delete</button>`:''}${can('audit')?`<button class="btn sm" data-act="audit" data-ent="passenger" data-id="${p.id}">🕘</button>`:''}`);
  o.querySelector('[data-edit]')?.addEventListener('click',()=>editPassenger(p.id));
  o.querySelector('[data-cancel]')?.addEventListener('click',()=>cancelPassenger(p));
  wirePage(o);
}

/* ═════════ Payments ═════════ */
function payTable(list,{pax=true,compact=false}={}){
  return `<div class="tbl-wrap"><table><thead><tr><th>Date</th>${pax?'<th>Passenger</th>':''}<th>Instalment</th><th class="num">Amount</th>${compact?'':'<th>Method / reference</th><th>Received by</th>'}<th>Status</th><th>Receipt</th><th></th></tr></thead><tbody>
    ${list.map(x=>{ const p=paxOf(x.passenger_id); return `<tr class="${x.status==='reversed'?'off':''}"><td class="nowrap small">${esc(fmtDate(x.paid_on))}</td>
      ${pax?`<td><a href="#" data-act="openPax" data-id="${x.passenger_id}"><b>${esc(p?.name||'')}</b></a><div class="small muted">${x.group_id?`👥 ${esc(grpOf(x.group_id)?.group_no||'Group')}, for everyone`:esc(p?.booking_no||'')} · ${esc(depOf(p?.departure_id)?.code||'')}</div></td>`:''}
      <td class="small">${esc(insLabel(x.instalment))}${x.split_no?`<div><a href="#" data-act="openJoint" data-no="${esc(x.split_no)}" title="Paid together for ${x.split_pax} passengers">${esc(x.split_no)}</a>${x.paid_by?` <span class="muted">by ${esc(x.paid_by)}</span>`:''}</div>`:''}</td><td class="num b">${money(x.amount)}</td>
      ${compact?'':`<td class="small">${esc(x.method)}${x.reference?`<div class="muted">${esc(x.reference)}</div>`:''}</td><td class="small">${esc(x.received_by?staffName(x.received_by)||x.received_by:'')}</td>`}
      <td>${payPill(x.status)}${x.status==='reversed'?`<div class="small muted" title="${esc(x.reverse_reason)}">${esc(x.reverse_reason||'')}</div>`:''}</td>
      <td class="small nowrap">${esc(x.receipt_no||'')}</td>
      <td class="nowrap">${x.status==='pending'&&can('verify')?`<button class="btn sm green" data-act="verify" data-id="${x.id}">✓ Verify</button>`:''}${x.status==='verified'?`<button class="btn sm" data-act="receipt" data-id="${x.id}" title="Print / PDF receipt">🖨️</button><button class="btn sm" data-act="sendReceipt" data-id="${x.id}" title="Send the receipt on WhatsApp">💬</button>`:''}${canCorrect(x)?`<button class="btn sm" data-act="editPay" data-id="${x.id}" title="Update amount or details" aria-label="Update payment ${money(x.amount)}">✏️</button>`:''}${x.status!=='reversed'&&can('reverse')?`<button class="btn sm danger" data-act="reversePay" data-id="${x.id}" title="Reverse">↩</button>`:''}</td></tr>`; }).join('')}</tbody></table></div>`;
}
function renderPayments(){
  const el=$('page-payments');
  const pax=new Set(filteredPax({withCancelled:true,anyStatus:true}).map(p=>p.id));
  const list=K.payments.filter(x=>pax.has(x.passenger_id)&&(!payF.status||x.status===payF.status)&&(!payF.method||x.method===payF.method)&&(!payF.from||x.paid_on>=payF.from)&&(!payF.to||x.paid_on<=payF.to)).sort((a,b)=>String(b.paid_on).localeCompare(String(a.paid_on))||b.id-a.id);
  const sum=list.filter(x=>x.status==='verified').reduce((s,x)=>s+Number(x.amount),0), pend=list.filter(x=>x.status==='pending');
  el.innerHTML=`
    <div class="phead"><div class="tile">💳</div><div><h1>Payments & Receipts</h1><div class="sub">Every transaction is kept. A payment counts only after staff verify it — a link sent or a customer's claim is not a payment.</div></div><div class="grow"></div>
      ${can('record')?'<button class="btn sun" data-act="newPay">💳 Record payment</button>':''}<button class="btn" id="pyXlsx">⬇️ Excel</button></div>
    ${filterBar({status:false})}
    <div class="flt fold2 ${filtersOpen?'open':''}"><select class="inp" id="pyS"><option value="">All statuses</option>${[['pending','Awaiting verification'],['verified','Verified'],['reversed','Reversed']].map(([k,l])=>`<option value="${k}" ${payF.status===k?'selected':''}>${l}</option>`).join('')}</select>
      <select class="inp" id="pyM"><option value="">Any method</option>${(K.settings?.methods||[]).map(m=>`<option ${payF.method===m?'selected':''}>${esc(m)}</option>`).join('')}</select>
      <label class="small muted">Paid</label><input class="inp" type="date" id="pyF" value="${esc(payF.from)}"><span class="muted dash">–</span><input class="inp" type="date" id="pyT" value="${esc(payF.to)}">
      <span class="small muted keep">${list.length} payment${list.length===1?'':'s'} · verified ${money(sum)}${pend.length?` · <b style="color:var(--amber)">${pend.length} to verify</b>`:''}</span></div>
    ${list.length?payTable(list):'<div class="card empty">No payments match.</div>'}`;
  const bind=(id,k)=>$(id).onchange=e=>{ payF[k]=e.target.value; renderPayments(); };
  bind('pyS','status'); bind('pyM','method'); bind('pyF','from'); bind('pyT','to');
  $('pyXlsx').onclick=()=>exportReport('payments');
  wireFilters(el,renderPayments); wirePage(el);
}
const canCorrect=x=>(x.status==='pending'&&can('record'))||(x.status==='verified'&&can('reverse'));
// How Trip Accounts took it (kmc-link.js): only something to act on is worth a message.
function accToast(a){ if(!a) return; if(a.ok&&a.no) toast(`Trip Accounts updated · ${a.no}`); else if(a.message) toast(a.message,'warn'); }
// Which payment to update: a passenger's own list, or a search over the latest ones.
function updatePayments(paxId){
  const p=paxId?paxOf(paxId):null, live=K.payments.filter(x=>x.status!=='reversed'&&(!p||x.passenger_id===p.id)).sort((a,b)=>b.id-a.id);
  if(p&&live.length===1&&canCorrect(live[0])) return correctPayment(live[0].id);
  const m=modal({title:p?`✏️ Payments of ${esc(p.name)}`:'✏️ Update a payment', wide:true, body:`${p?`<div class="kv" style="margin-bottom:12px"><div><span>Package cost</span><b>${money(p.package_cost)}</b></div><div><span>Received</span><b>${money(p.money?.total_paid)}</b></div><div><span>Balance</span><b>${money(p.money?.balance)}</b></div></div>`:'<input class="inp" type="search" data-q placeholder="Passenger, phone, receipt or reference no." aria-label="Find a payment" style="width:100%;margin-bottom:10px">'}<div data-l></div>${can('reverse')?'':'<div class="notice" style="margin-top:10px">A verified payment has a receipt, so only the admin can change it.</div>'}`,
    foot:`<button class="btn" data-close>Close</button>${p&&can('record')&&p.status!=='cancelled'?`<button class="btn sun" data-act="newPay" data-pax="${p.id}">💳 Add payment</button>`:''}`});
  const draw=q=>{ const L=live.filter(x=>{ const y=paxOf(x.passenger_id); return !q||[y?.name,y?.phone,y?.booking_no,x.receipt_no,x.reference].some(v=>lc(v).includes(q)); });
    const box=m.querySelector('[data-l]'); box.innerHTML=L.length?payTable(L.slice(0,p?99:12),{pax:!p}):'<div class="empty">No payments found.</div>'; wirePage(m);
    m.querySelectorAll('[data-act]').forEach(b=>{ const f=b.onclick; b.onclick=e=>{ m.remove(); f(e); }; }); };
  m.querySelector('[data-q]')?.addEventListener('input',e=>draw(lc(e.target.value.trim()))); draw('');
}
function correctPayment(id){
  const x=K.payments.find(y=>y.id===Number(id)); if(!x||!canCorrect(x)) return; const p=paxOf(x.passenger_id), V=x.status==='verified';
  formModal({title:`✏️ Update payment · ${esc(p?.name||'')}`, values:{...x,reason:''}, saveLabel:'Save changes',
    note:V?`Receipt ${esc(x.receipt_no)} was issued for ${money(x.amount)}. Changing the amount, date, instalment, method or reference cancels it and issues a new receipt; both stay in the history.`:'This payment is waiting for verification, so it can be changed freely.',
    fields:[{k:'amount',label:'Amount received',type:'number',req:true},{k:'instalment',label:'Instalment',type:'select',req:true,blank:false,options:K.instalments.map(i=>[i.key,i.label])},
      {k:'paid_on',label:'Payment date',type:'date',req:true},{k:'method',label:'Payment method',type:'select',req:true,blank:false,options:[...new Set([x.method,...(K.settings?.methods||[])])]},
      {k:'reference',label:'Transaction / reference no.'},{k:'received_by',label:'Received by',type:'select',blank:false,options:[...(team().some(t=>t.email===x.received_by)||!x.received_by?[]:[[x.received_by,staffName(x.received_by)]]),...team().map(t=>[t.email,t.name])]},
      {k:'notes',label:'Notes',type:'textarea',span:true},...(V?[{k:'reason',label:'Reason for the change',span:true,ph:'e.g. Amount typed wrongly'}]:[])],
    onSave:async v=>{ const r=await kmc('/payments/correct',{...v,id:x.id}); await loadKmc(); render(); buildNav();
      toast(r.replaced?`Updated · new receipt ${r.receipt_no}`:'Payment updated'); accToast(r.accounts);
      reopen(p,x.group_id); if(r.replaced) setTimeout(()=>sendReceipt(r.id),120); }});
}
// For one passenger, or for a whole group: then it is one payment, shared by the Worker.
function recordPayment(paxId,groupId){
  const active=K.passengers.filter(p=>p.status!=='cancelled'), groups=(K.groups||[]).filter(g=>g.money?.pax);
  if(!active.length) return toast('Add a passenger first.','err');
  const lead_=paxId&&groups.find(x=>x.leader_id===Number(paxId)), g0=grpOf(groupId)||lead_||null, p=g0?active.find(x=>x.group_id===g0.id):paxId?paxOf(paxId):null, pick=v=>String(v).startsWith('g')?{g:grpOf(String(v).slice(1))}:{p:paxOf(v)};
  const nextIns=p?(K.instalments.find(i=>!(p.money?.by_instalment?.[i.key]>0))||K.instalments[K.instalments.length-1]).key:K.instalments[0]?.key;
  const m=formModal({title:'💳 Record payment', values:{passenger_id:g0?'g'+g0.id:p?.id||'', instalment:nextIns, paid_on:todayStr(), method:K.settings?.methods?.[0]||'UPI', received_by:myEmail, amount:'', verify:false},
    fields:[
      {k:'passenger_id',label:groups.length?'Whole group or one passenger':'Passenger',type:'select',req:true,span:true,options:[...groups.map(x=>['g'+x.id,`👥 ${grpName(x)} — ${x.group_no} · balance ${money(x.money.balance)}`]),...active.map(x=>[x.id,`${x.name} — ${x.booking_no} · ${depOf(x.departure_id)?.code||''} · balance ${money(x.money?.balance)}`])]},
      {k:'instalment',label:'Instalment',type:'select',req:true,blank:false,options:K.instalments.map(i=>[i.key,i.label])},
      {k:'amount',label:'Amount received',type:'number',req:true},
      {k:'paid_on',label:'Payment date',type:'date',req:true},
      {k:'method',label:'Payment method',type:'select',req:true,blank:false,options:K.settings?.methods||['UPI','Cash']},
      {k:'reference',label:'Transaction / reference no.',hint:'UTR, cheque no.… Required unless cash. The same reference can\'t be entered twice.'},
      {k:'received_by',label:'Received by',type:'select',blank:false,options:team().map(t=>[t.email,t.name])},
      {k:'notes',label:'Notes',type:'textarea',span:true},
      ...(can('verify')?[{k:'verify',label:'I have checked this payment in the bank / cash — mark verified and issue the receipt',type:'check',span:true}]:[])],
    note:'Record only money actually received. A payment link sent or a customer saying they paid is not a payment until it is verified.',
    saveLabel:'Save payment',
    onSave:async v=>{
      const to=pick(v.passenger_id), r=await kmc('/payments',{...v, passenger_id:to.p?.id, group_id:to.g?.id});
      await loadKmc(); render(); buildNav();
      const px=to.g?paxOf(to.g.leader_id):paxOf(to.p.id);
      if(r.status==='verified'){ toast(`Verified · receipt ${r.receipt_no}`); accToast(r.accounts); afterVerified(px); setTimeout(()=>{ sendReceipt(r.id); },120); }
      else toast('Saved — waiting for verification. It counts once verified.');
      reopen(px,to.g?.id);
    }});
  // Show the passenger's balance under the picker.
  const sel=m.querySelector('[data-k="passenger_id"]'), hint=document.createElement('div'); hint.className='hint'; sel.after(hint);
  if(active.length>1){ const many=document.createElement('button'); many.type='button'; many.className='btn sm'; many.style.marginTop='6px'; many.style.alignSelf='flex-start'; many.textContent='👥 One payment for several passengers';
    many.onclick=()=>{ const {p:one}=pick(sel.value); m.remove(); payMany(one?[one.id]:[]); }; hint.after(many); }
  const amt=m.querySelector('[data-k="amount"]'), show=()=>{ const {g}=pick(sel.value), x=g?null:paxOf(sel.value), n=Number(amt.value)||0;
    if(g) return void(hint.innerHTML=`${g.money.pax} passengers · total ${money(g.money.package_total)} · received ${money(g.money.received)} · <b>balance ${money(g.money.balance)}</b>${g.money.pending?` · ${money(g.money.pending)} awaiting verification`:''}<br>${n>0?`<b>${money(n)}</b> is shared equally: about ${money(Math.floor(n*100/g.money.pax)/100)} for each passenger`:'Shared equally between the passengers.'}`);
    hint.innerHTML=x?`Package ${money(x.package_cost)} · paid ${money(x.money?.total_paid)} · <b>balance ${money(x.money?.balance)}</b>${x.money?.pending?` · ${money(x.money.pending)} awaiting verification`:''}`:''; };
  sel.addEventListener('change',show); amt.addEventListener('input',show); show();
}
// The advance is in: the enquiry moves to Confirmed (sales drips stop), as the manual asks.
function afterVerified(p){
  if(!p?.lead_id) return; const l=findLead(p.lead_id); if(!l) return;
  if(PRE_BOOKING.includes(stageOf(l))) moveStage(l.Id,'booking_closed',{ok:true});
}
async function verifyPayment(id){
  const x=K.payments.find(y=>y.id===Number(id)); if(!x) return; const p=paxOf(x.passenger_id);
  const mates=x.split_no?K.payments.filter(y=>y.split_no===x.split_no&&y.status==='pending'):[]; if(mates.length>1) return verifyJoint(x,mates);
  if(!confirm(`Verify ${money(x.amount)} from ${p?.name||''} (${x.method}${x.reference?' · '+x.reference:''})?\n\nOnly verify after checking the money is in the bank / cash.`)) return;
  try{ const r=await kmc('/payments/verify',{id:x.id}); await loadKmc(); render(); buildNav(); toast(`Verified · receipt ${r.receipt_no}`); accToast(r.accounts); afterVerified(p); reopen(p,x.group_id); sendReceipt(x.id); }
  catch(e){ toast(e.message,'err'); }
}
function reversePayment(id){
  const x=K.payments.find(y=>y.id===Number(id)); if(!x) return;
  askReason(`↩ Reverse payment ${esc(x.receipt_no||'')} · ${money(x.amount)}`,'Reason (kept in the audit trail)',async r=>{
    const d=await kmc('/payments/reverse',{id:x.id,reason:r}); await loadKmc(); render(); buildNav(); toast('Payment reversed — it stays in the history'); accToast(d.accounts);
    reopen(paxOf(x.passenger_id),x.group_id); });
}

/* ═════════ Expenses ═════════ */
function expTable(list,{dep=true}={}){
  if(!list.length) return '<div class="empty">No expenses.</div>';
  const tot=list.filter(e=>e.status!=='reversed').reduce((s,e)=>s+Number(e.amount),0);
  return `<div class="tbl-wrap"><table><thead><tr><th>Date</th>${dep?'<th>Batch</th>':''}<th>Category</th><th>Paid to / vendor</th><th>Bill / ref</th><th>Remarks</th><th class="num">Amount</th><th></th></tr></thead><tbody>
    ${list.map(e=>`<tr class="${e.status==='reversed'?'off':''}"><td class="nowrap small">${esc(fmtDate(e.spent_on))}</td>${dep?`<td class="small">${esc(depLabel(depOf(e.departure_id)))}</td>`:''}<td>${esc(e.category)}</td><td>${esc(e.vendor||'')}</td><td class="small">${esc(e.bill_no||'')}</td>
      <td class="small muted">${esc(e.remarks||'')}${e.status==='reversed'?`<div style="color:var(--red)">Reversed: ${esc(e.reverse_reason||'')}</div>`:''}</td><td class="num b">${money(e.amount)}</td>
      <td class="nowrap">${e.status!=='reversed'&&can('expenses')?`<button class="btn sm" data-act="editExp" data-id="${e.id}">✏️</button>`:''}${e.status!=='reversed'&&can('reverse')?`<button class="btn sm danger" data-act="reverseExp" data-id="${e.id}">↩</button>`:''}${can('audit')?`<button class="btn sm" data-act="audit" data-ent="expense" data-id="${e.id}">🕘</button>`:''}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="${dep?6:5}">Total</td><td class="num">${money(tot)}</td><td></td></tr></tfoot></table></div>`;
}
function renderExpenses(){
  const el=$('page-expenses'), deps=new Set(filteredDeps().map(d=>d.id));
  const list=K.expenses.filter(e=>deps.has(e.departure_id)&&(!expF.cat||e.category===expF.cat)).sort((a,b)=>String(b.spent_on).localeCompare(String(a.spent_on))||b.id-a.id);
  const byCat={}; list.filter(e=>e.status!=='reversed').forEach(e=>byCat[e.category]=(byCat[e.category]||0)+Number(e.amount));
  el.innerHTML=`
    <div class="phead"><div class="tile">🧾</div><div><h1>Expense Register</h1><div class="sub">Each expense belongs to a departure batch — kept separate from passenger payments so nothing is counted twice</div></div><div class="grow"></div>
      ${can('expenses')?'<button class="btn primary" data-act="newExp">➕ Expense</button>':''}<button class="btn" id="exXlsx">⬇️ Excel</button></div>
    ${filterBar({status:false,q:false})}
    <div class="flt"><select class="inp" id="exC"><option value="">All categories</option>${(K.settings?.expense_categories||[]).map(c=>`<option ${expF.cat===c?'selected':''}>${esc(c)}</option>`).join('')}</select>
      ${Object.entries(byCat).sort((a,b)=>b[1]-a[1]).map(([c,v])=>`<span class="pill gray">${esc(c)} ${money(v)}</span>`).join('')}</div>
    ${expTable(list)}`;
  $('exC').onchange=e=>{ expF.cat=e.target.value; renderExpenses(); };
  $('exXlsx').onclick=()=>exportReport('expenses');
  wireFilters(el,renderExpenses); wirePage(el);
}
function editExpense(id,pre={}){
  const e=id?K.expenses.find(x=>x.id===Number(id)):{spent_on:todayStr(),departure_id:F.dep||(K.departures.length===1?K.departures[0].id:''),...Object.fromEntries(Object.entries(pre).filter(([,v])=>v))};
  if(!K.departures.length) return toast('Create a departure batch first.','err');
  formModal({title:id?'✏️ Edit expense':'➕ New expense', values:e, fields:[
    {k:'departure_id',label:'Departure batch',type:'select',req:true,span:true,options:K.departures.map(d=>[d.id,`${tripOf(d.trip_id)?.name||''} — ${d.code} · ${fmtDate(d.depart_date)}`])},
    {k:'spent_on',label:'Expense date',type:'date',req:true},{k:'category',label:'Category',type:'select',blank:false,options:K.settings?.expense_categories||['Miscellaneous']},
    {k:'amount',label:'Amount',type:'number',req:true},{k:'vendor',label:'Paid to / vendor'},
    {k:'bill_no',label:'Bill / reference no.'},{k:'remarks',label:'Remarks',type:'textarea',span:true}],
    onSave:async v=>{ await kmc('/expenses',{id:id||undefined,...v}); await loadKmc(); render(); toast('Expense saved'); }});
}
function reverseExpense(id){
  askReason('↩ Reverse expense','Reason (kept in the audit trail)',async r=>{ await kmc('/expenses/reverse',{id:Number(id),reason:r}); await loadKmc(); render(); toast('Expense reversed'); });
}

/* ═════════ Receipt (A4, print / PDF) ═════════ */
async function printReceipt(id){
  let d; try{ d=await kmc('/receipt?id='+Number(id)); }catch(e){ return toast(e.message,'err'); }
  const r=d.receipt, s=d.settings, x=r.payment;
  const tax=s.tax_enabled&&s.tax_rate?Math.round(r.amount*s.tax_rate/(100+s.tax_rate)*100)/100:0;
  $('printArea').innerHTML=`<div class="rc">
    <div class="rc-h">${s.logo_url?`<img src="${esc(s.logo_url)}" alt="">`:''}<div><h1>${esc(s.org_name)}</h1><div class="ad">${esc(s.address||'').replace(/\n/g,'<br>')}${s.phone?'<br>☎ '+esc(s.phone):''}${s.email?' · '+esc(s.email):''}${s.website?' · '+esc(s.website):''}${s.tax_enabled&&s.tax_id?`<br>${esc(s.tax_label)}: ${esc(s.tax_id)}`:''}</div></div></div>
    <div class="rc-t"><h2>PAYMENT RECEIPT</h2><div style="text-align:right"><div>Receipt no. <b>${esc(r.receipt_no)}</b></div><div>Issue date: <b>${esc(fmtDate(r.issued_at))}</b></div></div></div>
    <table><tbody>
      <tr><th>Passenger</th><td><b>${esc(r.passenger.name)}</b> · ${esc(r.passenger.phone||'')}</td></tr>
      <tr><th>Traveller ID / booking ID</th><td><b>${esc(r.traveller_no||'')}</b> · ${esc(r.passenger.booking_no)}</td></tr>
      <tr><th>Trip / package</th><td>${esc(r.trip?.name||'')}${r.passenger.plan?' — '+esc(r.passenger.plan):''}</td></tr>
      <tr><th>Departure date / batch</th><td>${esc(fmtDate(r.departure?.depart_date))} · ${esc(r.departure?.code||'')}</td></tr>
      ${r.joint?`<tr><th>Paid together</th><td><b>${esc(r.joint.no)}</b> · one payment for ${r.joint.pax} passengers${r.joint.paid_by?` · paid by ${esc(r.joint.paid_by)}`:''}</td></tr>`:''}
      ${r.group?`<tr><th>Group booking</th><td><b>${esc(r.group.group_no)}</b> · ${esc(r.group.mix||`${r.group.pax} passengers`)}${r.group.each?` · ${money(r.group.each)} each from this payment`:''}</td></tr>`:''}
      <tr><th>${r.group?'Group package cost':'Package cost'}</th><td>${money(r.package_cost)}</td></tr>
      <tr><th>Previous payments</th><td>${(r.previous||[]).map(p=>`${p.receipt_no?`${esc(fmtDate(p.paid_on))} · ${esc(p.receipt_no)}`:esc(p.label||'')} · ${money(p.amount)}`).join('<br>')}${r.previous?.length?`<br><b>${money(r.previous_total)}</b>`:'None'}</td></tr>
      <tr class="tot"><th>Amount received (this payment)</th><td>${money(r.amount)} <span style="font-weight:600;font-size:12px">· ${esc(r.instalment_label)}</span></td></tr>
      ${tax?`<tr><th>Includes ${esc(s.tax_label)} @ ${s.tax_rate}%</th><td>${money(tax)}</td></tr>`:''}
      <tr><th>Payment date</th><td>${esc(fmtDate(x.paid_on))}</td></tr>
      <tr><th>Payment method / reference</th><td>${esc(x.method)}${x.reference?' · '+esc(x.reference):''}</td></tr>
      <tr><th>Total paid to date</th><td><b>${money(r.cumulative)}</b></td></tr>
      <tr class="tot"><th>Balance due</th><td>${money(r.balance)}${r.overpaid?` <span style="font-size:12px">(overpaid ${money(r.overpaid)})</span>`:''}</td></tr>
      <tr><th>Received by</th><td>${esc(staffName(x.received_by)||x.received_by||'')}</td></tr>
    </tbody></table>
    ${s.tax_enabled&&s.tax_note?`<div class="ft">${esc(s.tax_note)}</div>`:''}
    <div class="sig"><div>Customer</div><div>${esc(s.signatory||'Authorised Signatory')}<br><small>${esc(s.org_name)}</small></div></div>
    <div class="ft">${esc(s.receipt_footer||'')}<br>Printed ${esc(fmtDT(new Date().toISOString()))} by ${esc(staffName(myEmail))}.</div></div>`;
  const imgs=[...$('printArea').querySelectorAll('img')];
  await Promise.all(imgs.map(i=>i.complete?0:new Promise(res=>{ i.onload=i.onerror=res; setTimeout(res,2500); })));
  window.print();
}
function showAudit(ent,id){
  kmc(`/audit?entity=${encodeURIComponent(ent||'')}&id=${Number(id)||''}`).then(d=>{
    const rows=d.audit||[];
    const det=a=>{ const o=parseJSON(a.detail,null); if(!o||typeof o!=='object') return esc(a.detail||''); return Object.entries(o).map(([k,v])=>Array.isArray(v)&&v.length===2?`<div><b>${esc(k)}</b>: ${esc(v[0])} → ${esc(v[1])}</div>`:`<div><b>${esc(k)}</b>: ${esc(typeof v==='object'?JSON.stringify(v):v)}</div>`).join(''); };
    modal({title:'🕘 Change history', wide:true, body:rows.length?`<div class="tbl-wrap"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead><tbody>${rows.map(a=>`<tr><td class="small nowrap">${esc(fmtDT(a.at))}</td><td class="small">${esc(staffName(a.by))}</td><td class="small b">${esc(a.entity)} ${esc(a.action)}</td><td class="small">${det(a)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">No changes recorded.</div>'});
  }).catch(e=>toast(e.message,'err'));
}

/* ═════════ Reports (Excel + PDF) ═════════ */
// Each report: [title, columns, rows] from the current filters.
function reportData(kind){
  if(kind.startsWith('enq_')) return enqReport(kind);
  const ins=K.instalments;
  if(kind==='groups'||kind==='moves') return groupReport(kind);
  if(kind==='batches'){
    const deps=filteredDeps();
    const rows=deps.map(d=>{ const t=K.totals.departures?.[d.id]||{}; return [d.depart_date, d.code, tripOf(d.trip_id)?.name||'', t.passengers||0, t.revenue||0, t.received||0, t.balance||0, t.expenses||0, t.net||0, staffName(d.coordinator), d.status||'', t.children||0, t.infants||0]; });
    const sum=i=>rows.reduce((s,r)=>s+(Number(r[i])||0),0);
    if(rows.length>1) rows.push(['','TOTAL','',sum(3),sum(4),sum(5),sum(6),sum(7),sum(8),'','',sum(11),sum(12)]);
    return ['Departure-wise summary',['Departure date','Batch code','Trip','Passengers','Package revenue','Total received','Balance due','Expenses','Net collection','Coordinator','Status','Children','Infants'],rows];
  }
  if(kind==='passengers'){
    const list=filteredPax({withCancelled:F._cancelled});
    return ['Passenger-wise report',['Booking ID','Passenger','Departure date','Batch','Trip','Phone','Package / plan','Package cost',...ins.map(i=>i.label),'Total paid','Balance','Payment status','Receipts','Notes','Booking status','Group','Transfers in','Cancellation charges','Refunded','Still to settle','Traveller type'],
      list.map(p=>{ const d=depOf(p.departure_id), m=p.money||{}; return [p.booking_no,p.name,d?.depart_date||'',d?.code||'',tripOf(d?.trip_id)?.name||'',p.phone||'',p.plan||'',Number(p.package_cost)||0,
        ...ins.map(i=>m.by_instalment?.[i.key]||0),m.total_paid||0,m.balance||0,m.payment_status||'',K.payments.filter(x=>x.passenger_id===p.id&&x.status==='verified').map(x=>x.receipt_no).join(', '),p.notes||'',p.status==='cancelled'?'Cancelled':'Active',grpOf(p.group_id)?.group_no||'',m.moved_in||0,m.charges||0,m.refunded||0,m.refundable||0,(PAX_TYPES.find(x=>x[0]===p.pax_type)||PAX_TYPES[0])[1]]; })];
  }
  if(kind==='payments'){
    const pax=new Set(filteredPax({withCancelled:true,anyStatus:true}).map(p=>p.id));
    const list=K.payments.filter(x=>pax.has(x.passenger_id)&&(!payF.status||x.status===payF.status)&&(!payF.method||x.method===payF.method)&&(!payF.from||x.paid_on>=payF.from)&&(!payF.to||x.paid_on<=payF.to));
    return ['Payment register',['Payment date','Receipt no.','Booking ID','Passenger','Batch','Instalment','Amount','Method','Reference','Received by','Status','Verified by','Verified at','Reversal reason','Group','Paid together','Paid by'],
      list.map(x=>{ const p=paxOf(x.passenger_id); return [x.paid_on,x.receipt_no||'',p?.booking_no||'',p?.name||'',depOf(p?.departure_id)?.code||'',insLabel(x.instalment),Number(x.amount),x.method,x.reference||'',staffName(x.received_by),x.status,x.verified_by?staffName(x.verified_by):'',x.verified_at?fmtDT(x.verified_at):'',x.reverse_reason||'',grpOf(x.group_id)?.group_no||'',x.split_no||'',x.paid_by||'']; })];
  }
  if(kind==='expenses'){
    const deps=new Set(filteredDeps().map(d=>d.id));
    const list=K.expenses.filter(e=>deps.has(e.departure_id)&&(!expF.cat||e.category===expF.cat)&&e.status!=='reversed');
    const rows=list.map(e=>[e.spent_on,depOf(e.departure_id)?.code||'',tripOf(depOf(e.departure_id)?.trip_id)?.name||'',e.category,e.vendor||'',e.bill_no||'',e.remarks||'',Number(e.amount)]);
    if(rows.length>1) rows.push(['','','','','','','TOTAL',rows.reduce((s,r)=>s+r[7],0)]);
    return ['Expense report',['Date','Batch','Trip','Category','Paid to / vendor','Bill / ref','Remarks','Amount'],rows];
  }
  return ['',[],[]];
}
function filterText(){ const p=[]; if(F.trip) p.push(tripOf(F.trip)?.name); if(F.dep) p.push(depOf(F.dep)?.code); if(F.status) p.push(F.status); if(F.from||F.to) p.push(`departing ${F.from||'…'} – ${F.to||'…'}`); if(F.q) p.push(`"${F.q}"`); return p.filter(Boolean).join(' · ')||'All trips and batches'; }
function exportReport(kind){
  const [title,cols,rows]=reportData(kind);
  if(!window.uoXlsx) return toast('Excel export is still loading','err');
  const name=`${K.settings?.org_short||'KMC'} ${title} ${todayStr()}`;
  download(name+'.xlsx',new Blob([uoXlsx.build(title.slice(0,31),`${K.settings?.org_name||'KMC'} — ${title} — ${kind.startsWith('enq_')?enqFilterText():filterText()}`,cols,rows)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
}
function printReport(kind){
  const [title,cols,rows]=reportData(kind);
  const isNum=(v,i)=>typeof v==='number'&&!kind.startsWith('enq_')&&!/date|passengers/i.test(cols[i]);
  $('printArea').innerHTML=`<div class="rpt-print"><h2>${esc(K.settings?.org_name||'KMC')} — ${esc(title)}</h2><div class="small" style="margin-bottom:8px">${esc(kind.startsWith('enq_')?enqFilterText():filterText())} · printed ${esc(fmtDT(new Date().toISOString()))}</div>
    <table><thead><tr>${cols.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map((v,i)=>`<td style="${isNum(v,i)?'text-align:right':''}">${isNum(v,i)?money(v):esc(/date/i.test(cols[i])&&/^\d{4}-/.test(v)?fmtDate(v):v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  window.print();
}
function renderReports(){
  const el=$('page-reports'), o=K.totals.overall||{};
  const tabs=[['batches','🗓️ Departure-wise'],['passengers','🧑‍🤝‍🧑 Passenger-wise'],['payments','💳 Payments'],['expenses','🧾 Expenses'],['groups','👥 Groups'],['moves','↔️ Refunds & adjustments'],...ENQ_TABS];
  const [title,cols,rows]=reportData(reportTab);
  const isNum=(v,i)=>typeof v==='number'&&!reportTab.startsWith('enq_')&&!/passengers/i.test(cols[i]);
  el.innerHTML=`
    <div class="phead"><div class="tile">📊</div><div><h1>Reports</h1><div class="sub">Overall and per departure · passenger-wise · payments · expenses · enquiries — export to Excel or PDF</div></div><div class="grow"></div>
      <button class="btn" id="rpX">⬇️ Excel</button><button class="btn" id="rpP">🖨️ PDF / Print</button></div>
    <div class="kpis">
      <div class="kpi" style="--k:#2563EB"><span class="l">Package revenue</span><span class="v">${money(o.revenue)}</span><span class="s">${o.passengers||0} passengers</span></div>
      <div class="kpi" style="--k:#16A34A"><span class="l">Total received</span><span class="v">${money(o.received)}</span><span class="s">verified only</span></div>
      <div class="kpi" style="--k:#DC2626"><span class="l">Outstanding balance</span><span class="v">${money(o.balance)}</span></div>
      <div class="kpi" style="--k:#B45309"><span class="l">Total expenses</span><span class="v">${money(o.expenses)}</span></div>
      <div class="kpi" style="--k:#0F766E"><span class="l">Net collection</span><span class="v">${money(o.net)}</span><span class="s">received − expenses</span></div>
    </div>
    ${reportTab.startsWith('enq_')?enqFilterBar():filterBar({status:reportTab==='passengers'})}
    <div class="tabs">${tabs.map(([k,l])=>`<button class="${reportTab===k?'on':''}" data-rt="${k}">${l}</button>`).join('')}</div>
    ${rows.length?`<div class="tbl-wrap"><table><thead><tr>${cols.map((c,i)=>`<th class="${typeof rows[0][i]==='number'?'num':''}">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r,ri)=>`<tr ${r[1]==='TOTAL'||r[6]==='TOTAL'?'style="font-weight:800;background:#F3F7F4"':''}>${r.map((v,i)=>`<td class="${typeof v==='number'?'num':''}">${isNum(v,i)?money(v):esc(/date/i.test(cols[i])&&/^\d{4}-/.test(v)?fmtDate(v):v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<div class="card empty">Nothing to show for these filters.</div>'}`;
  el.querySelectorAll('[data-rt]').forEach(b=>b.onclick=()=>{ reportTab=b.dataset.rt; renderReports(); });
  el.querySelectorAll('[data-er]').forEach(i=>i.onchange=()=>{ ER[i.dataset.er]=i.value; renderReports(); });
  labelTables(el); $('rpX').onclick=()=>exportReport(reportTab); $('rpP').onclick=()=>printReport(reportTab);
  wireFilters(el,renderReports);
}

/* ═════════ 📖 Message library ═════════ */
// The account's WhatsApp templates and their approval (Worker kmc-templates.js). null = not loaded.
let WT=null, wtErr='', wtBusy=false; const libOpen=new Set();
const WT_ST={APPROVED:['green','✓ Approved'],REJECTED:['red','✕ Rejected'],ERROR:['red','✕ Not accepted'],PAUSED:['amber','Paused'],DISABLED:['red','Disabled']};
const wtPill=t=>{ const [c,l]=WT_ST[t.status]||(/PENDING|APPEAL/.test(t.status)?['amber','⏳ In review']:['gray',t.status.toLowerCase()]); return `<span class="pill ${c}">${l}</span>`; };
const wtBad=t=>['REJECTED','ERROR'].includes(t.status);
const wtText=s=>String(s||'').replace(/\s+/g,' ').trim();
const libKey=(s,i,lg)=>`kmc_${s.stage}_${i+1}_${lg}`;
// A message's template: the one sent from here, else one with the same words.
function libTpl(s,i,lg){
  const re=new RegExp(`^lv_${libKey(s,i,lg)}(_v(\\d+))?$`), v=t=>Number(t.name.match(re)[2]||1);
  return (WT||[]).filter(t=>re.test(t.name)).sort((a,b)=>v(b)-v(a))[0]||(WT||[]).find(t=>t.body&&wtText(t.body)===wtText(s.drips[i][lg]))||null;
}
async function loadWT(){
  if(wtBusy) return; wtBusy=true;
  try{ const d=await kmc('/templates'); WT=d.list||[]; wtErr=d.error||''; }
  catch(e){ WT=WT||[]; wtErr=e.message; }
  wtBusy=false; if(page!=='library') return;
  const at=document.activeElement?.id==='libQ'?document.activeElement.selectionStart:null; if(at!=null) libQ=$('libQ').value;
  renderLibrary(); if(at!=null){ $('libQ').focus(); $('libQ').setSelectionRange(at,at); }
}
function editTemplate(t,m){
  const live=t&&['APPROVED','PAUSED'].includes(t.status), ml=(t?t.language:m.lg)==='ml';
  const cat=t?.category||(['payment_pending','booking_closed','c_balance_pending'].includes(m?.s.stage)?'UTILITY':'MARKETING');
  formModal({title:t?(wtBad(t)?'Fix & resubmit':'Edit template'):'Send to WhatsApp for approval', wide:true, saveLabel:t?'Resubmit to WhatsApp':'Send to WhatsApp',
    values:{body:t?t.body:m.s.drips[m.i][m.lg], category:cat},
    note:(t?.error?`<b>WhatsApp said:</b> ${esc(t.error)}<br>`:'')+(live?'WhatsApp reviews the new wording again. Until it is approved, campaigns that use this template may wait. WhatsApp allows about one change a day to an approved template.':'WhatsApp reviews it, usually within a day. Once approved, you can pick it in the Drip Builder.')
      +(ml&&!t?'<br><b>Check the Malayalam:</b> the manual has no spaces between the words.':''),
    fields:[{k:'body',label:'Message',type:'textarea',req:true,span:true,hint:live?'Keep any {{1}}, {{2}} … as they are.':'Optional: {{1}} customer\'s first name, {{2}} your business name, {{3}} what they asked about. A message can\'t start or end with one.'},
      ...(live?[]:[{k:'category',label:'Type',type:'select',blank:false,options:[['MARKETING','Marketing (offers, follow-ups)'],['UTILITY','Utility (an existing booking or payment)']]}])],
    onSave:async v=>{
      await (t?.id?kmc('/templates/edit',{id:t.id,name:t.name,...v}):kmc('/templates/submit',t?{kind:t.kind,...v}:{key:libKey(m.s,m.i,m.lg),label:`${m.s.title} ${m.i+1} (${m.lg==='ml'?'Malayalam':'English'})`,...v}));
      toast('✓ Sent to WhatsApp for approval'); loadWT();
    }}).querySelector('textarea').rows=8;
}
function wtBtn(t,attr){ return !can('settings')||(t&&t.locked)?'':`<button class="btn sm ${t&&wtBad(t)?'primary':''}" ${attr}>${!t?'✏️ Edit & send':wtBad(t)?'✏️ Fix & resubmit':'✏️ Edit'}</button>`; }
function libTx(s,i,lg){
  const t=libTpl(s,i,lg), text=t?.body||s.drips[i][lg];
  return dripTx(lg==='ml'?'മലയാളം':'EN',text,`<span class="tx-a">${t?wtPill(t):''}${WT&&s.stage?wtBtn(t,`data-lt="${esc(s.stage)}:${i}:${lg}"`):''}<button class="btn sm" data-cp="${esc(text)}">Copy</button></span>`)
    .replace(/<\/div>$/,t?.error?`<div class="small red">WhatsApp: ${esc(t.error)}</div></div>`:'</div>');
}
function renderLibrary(){
  const el=$('page-library'), q=lc(libQ), lib=window.KMC_LIBRARY||[];
  const match=s=>!q||`${s.title} ${s.purpose} ${s.drips.map((d,i)=>[d.en,d.ml,libTpl(s,i,'en')?.body,libTpl(s,i,'ml')?.body].join(' ')).join(' ')}`.toLowerCase().includes(q);
  const rank=t=>wtBad(t)?0:/PENDING|APPEAL/.test(t.status)?1:2;
  const tpl=(WT||[]).filter(t=>!q||`${t.name} ${t.label||''} ${t.body}`.toLowerCase().includes(q)).sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name)), n=r=>tpl.filter(t=>rank(t)===r).length;
  el.innerHTML=`
    <div class="phead"><div class="tile">📖</div><div><h1>Message Library</h1><div class="sub">Stage-wise bilingual WhatsApp drips from the KMC automation manual (v1.3). ${can('settings')?'Edit a message and send it to WhatsApp for approval here':'An admin sends them to WhatsApp for approval'}, then set the timing in Drip Builder.</div></div><div class="grow"></div>
      <input class="inp" type="search" id="libQ" placeholder="Search messages" value="${esc(libQ)}" style="width:200px"><button class="btn" id="wtCheck" ${wtBusy?'disabled':''}>↻ Check approval</button>${moduleOn('drips')?'<button class="btn primary" data-go="drips">💧 Open Drip Builder</button>':''}</div>
    <div class="notice">The timings are suggested <b>maximum</b> sequences, not mandatory sends: don't send the next drip if the customer replied, the lead moved stage, or the message no longer fits. Use the customer's language. The Malayalam text is copied from the manual as written — it has no spaces between words there, so have it checked before submitting templates to Meta.</div>
    ${wtErr?`<div class="err-box">WhatsApp templates: ${esc(wtErr)}</div>`:''}
    <details class="lib-st lib-wa" data-sec="wa" ${libOpen.has('wa')?'open':''}><summary>📋 Your WhatsApp templates<span class="grow"></span>${WT?`${n(0)?`<span class="pill red">${n(0)} to fix</span>`:''}${n(1)?`<span class="pill amber">${n(1)} in review</span>`:''}<span class="small muted">${tpl.length} template${tpl.length===1?'':'s'}</span>`:'<span class="small muted">Loading…</span>'}</summary>
      <div class="lib-b">${tpl.map(t=>`<div class="wt" data-name="${esc(t.name)}"><div class="tx-h"><b class="grow">${esc(t.label||t.name)}</b><span class="small muted">${esc(t.language)}</span>${wtPill(t)}${wtBtn(t,`data-wt="${WT.indexOf(t)}"`)}</div><div class="txt">${esc(t.body)}</div>${t.error?`<div class="small red">WhatsApp: ${esc(t.error)}</div>`:''}${t.locked&&can('settings')?`<div class="small muted">${esc(t.locked)}</div>`:''}</div>`).join('')||`<div class="small muted">${WT?'No templates found.':'Loading…'}</div>`}</div></details>
    ${lib.filter(match).map(s=>{ const st=KST[s.stage]; return `<details class="lib-st" data-sec="${esc(s.sec)}" style="--c:${st?.c||'#94A3B8'}" ${q||libOpen.has(s.sec)?'open':''}><summary>${st?.icon||'📣'} ${esc(s.sec)} ${esc(s.title)}<span class="grow"></span><span class="small muted">${s.drips.length} message${s.drips.length===1?'':'s'}</span></summary>
      <div class="lib-b"><div class="small"><b>Purpose:</b> ${esc(s.purpose)}</div>${s.timing?`<div class="small"><b>Suggested timing:</b> ${esc(s.timing)}</div>`:''}${s.entry?`<div class="small"><b>Entry condition:</b> ${esc(s.entry)}</div>`:''}
        <div class="drips">${s.drips.map((d,i)=>`<div class="drip"><div class="w">Drip ${i+1} — ${esc(d.when)}</div>${libTx(s,i,'en')}${libTx(s,i,'ml')}</div>`).join('')}</div>
        ${s.rule?`<div class="notice">${esc(s.rule)}</div>`:''}${s.after?`<div class="notice">${esc(s.after)}</div>`:''}
        ${st&&moduleOn('drips')?`<div><button class="btn sm" data-go="drips">💧 Build the "${esc(st.label)}" drip</button></div>`:''}</div></details>`; }).join('')}`;
  $('libQ').oninput=e=>{ libQ=e.target.value; clearTimeout(renderLibrary._t); renderLibrary._t=setTimeout(()=>{ renderLibrary(); const n=$('libQ'); n.focus(); n.setSelectionRange(n.value.length,n.value.length); },250); };
  el.querySelectorAll('[data-cp]').forEach(b=>b.onclick=e=>{ e.preventDefault(); copyText(b.dataset.cp); });
  el.querySelectorAll('[data-sec]>summary').forEach(x=>x.onclick=()=>{ const d=x.parentNode; d.open?libOpen.delete(d.dataset.sec):libOpen.add(d.dataset.sec); });
  el.querySelectorAll('[data-wt]').forEach(b=>b.onclick=()=>editTemplate(WT[b.dataset.wt]));
  el.querySelectorAll('[data-lt]').forEach(b=>b.onclick=()=>{ const [k,i,lg]=b.dataset.lt.split(':'), s=lib.find(x=>x.stage===k); editTemplate(libTpl(s,+i,lg),{s,i:+i,lg}); });
  $('wtCheck').onclick=e=>{ e.target.disabled=true; loadWT(); };
  if(!WT) loadWT();
}

/* ═════════ Settings (admin) ═════════ */
async function installStages(){
  if(!confirm('Save the KMC pipeline stages on this account?\n\nThe Inbox, Status Board and Drip Builder will use them. Leads keep their current stage; default stages KMC does not use are hidden.')) return;
  try{
    let flow={}; try{ flow=JSON.parse(clientRecord?.flow_json||'{}')||{}; }catch(e){}
    const mine=KMC_STAGES.map(s=>({key:s.key,label:s.label,icon:s.icon,grp:s.grp,outcome:s.outcome,color:s.c,hidden:false}));
    // The default stages KMC doesn't use stay (leads may sit in them), hidden where the board allows it.
    const LOCKED=['new','first_call','not_reachable','follow_up_pending','booking_closed','booking_not_done','lost'];
    const keep=Object.keys(OTHER_STAGES).map(k=>({key:k,label:OTHER_STAGES[k],icon:'📌',grp:['booking_not_done','cancelled'].includes(k)?'red':['ticket_issued','travelled'].includes(k)?'green':'blue',outcome:['booking_not_done','cancelled'].includes(k)?'lost':['ticket_issued','travelled'].includes(k)?'won':'open',hidden:!LOCKED.includes(k)}));
    const prev=Array.isArray(flow.travelStages)?flow.travelStages.filter(s=>!KST[s.key]&&!OTHER_STAGES[s.key]):[];
    const val=JSON.stringify({...flow, travelStages:[...mine,...keep,...prev]});
    await ncPatch(`${NC}/api/v2/tables/${CLIENTS_TABLE}/records`,{Id:Number(clientId),flow_json:val});
    clientRecord.flow_json=val; applyStageColors(); render(); toast('✓ KMC stages installed');
  }catch(e){ toast('Could not save: '+e.message,'err'); }
}
// The client's own wording, printed on every quotation and itinerary PDF (kmc-docs.js on both sides).
function policyCard(s){
  return `<div class="card" id="policyCard"><div class="card-h"><h3>📜 Terms & cancellation policy</h3><span class="small muted">Printed in full on every new quotation and itinerary PDF, each under its own heading</span></div>
      <div class="field" style="margin-bottom:10px"><label for="plTerms">Terms and conditions</label><textarea id="plTerms" rows="8" style="min-height:160px" placeholder="Type or paste your terms and conditions here">${esc(s.terms||'')}</textarea></div>
      <div class="field"><label for="plCancel">Cancellation policy</label><textarea id="plCancel" rows="8" style="min-height:160px" placeholder="Type or paste your cancellation policy here">${esc(s.cancellation_policy||'')}</textarea></div>
      <div class="flt" style="margin-top:12px"><button class="btn primary" id="plSave">Save terms & policy</button><span class="small muted">Write in English letters: the PDFs can't show other scripts. PDFs already sent don't change.</span></div></div>`;
}
function renderSettings(){
  const el=$('page-settings'), s=K.settings||{};
  const roles=s.roles||{};
  el.innerHTML=`
    <div class="phead"><div class="tile">⚙️</div><div><h1>Settings</h1><div class="sub">Pipeline stages, instalments, receipt and tax fields, roles, lists, backup</div></div></div>
    ${policyCard(s)}
    <div class="row">
      <div class="card"><div class="card-h"><h3>🧭 Pipeline stages</h3>${stagesInstalled()?'<span class="pill green">Installed</span>':'<span class="pill amber">Not installed</span>'}</div>
        <p class="small muted" style="margin-bottom:10px">The KMC stages become the account's travel stages, used by the Inbox, the Status Board and the Drip Builder (a drip starts when a lead enters its stage).</p>
        <div class="chips" style="margin-bottom:10px">${KMC_STAGES.map(x=>`<label class="stgpick"><input type="color" data-stc="${x.key}" value="${x.c}" ${stagesInstalled()?'':'disabled'} aria-label="Colour of ${esc(x.label)}">${esc(x.label)}</label>`).join('')}</div>
        ${stagesInstalled()?'<p class="small muted" style="margin-bottom:8px">The colours show in the pipeline, the Inbox and the phone app.</p><button class="btn" id="stcSave">Save colours</button> ':''}
        <button class="btn primary" data-act="installStages">${stagesInstalled()?'Re-install KMC stages':'Install KMC stages'}</button></div>
      <div class="card"><div class="card-h"><h3>💳 Instalments</h3></div>
        <p class="small muted" style="margin-bottom:8px">Rename them if the process changes. An instalment that has payments can be renamed, not removed.</p>
        <div id="insList">${(s.instalments||[]).map(i=>`<div class="flt" style="margin-bottom:6px"><input class="inp" data-ik="${esc(i.key)}" value="${esc(i.label)}" style="flex:1"><span class="small muted">${esc(i.key)}</span></div>`).join('')}</div>
        <div class="flt"><button class="btn sm" id="insAdd">➕ Add instalment</button><button class="btn sm primary" id="insSave">Save instalments</button></div></div>
    </div>
    <div class="card"><div class="card-h"><h3>🧾 Receipt / invoice</h3><span class="small muted">Tax / GST fields and official numbering can be set once KMC confirms its accounting requirements</span></div>
      <div class="g3">
        ${[['org_name','Organisation name'],['org_short','Short name'],['phone','Phone'],['email','Email'],['website','Website'],['logo_url','Logo URL (https://…)'],['receipt_prefix','Receipt number prefix'],['booking_prefix','Booking ID prefix'],['currency','Currency (INR)'],['signatory','Signatory line']].map(([k,l])=>`<div class="field"><label>${l}</label><input data-sk="${k}" value="${esc(s[k]??'')}"></div>`).join('')}
        <div class="field" style="grid-column:1/-1"><label>Address</label><textarea data-sk="address">${esc(s.address||'')}</textarea></div>
        <div class="field" style="grid-column:1/-1"><label>Receipt footer</label><textarea data-sk="receipt_footer">${esc(s.receipt_footer||'')}</textarea></div>
        <label class="ckl"><input type="checkbox" data-sk="tax_enabled" ${s.tax_enabled?'checked':''}> Show tax / GST on receipts</label>
        <div class="field"><label>Tax label</label><input data-sk="tax_label" value="${esc(s.tax_label||'GST')}"></div>
        <div class="field"><label>Tax registration no. (GSTIN)</label><input data-sk="tax_id" value="${esc(s.tax_id||'')}"></div>
        <div class="field"><label>Tax rate % (included in amount)</label><input data-sk="tax_rate" type="number" step="0.01" min="0" value="${esc(s.tax_rate||0)}"></div>
        <div class="field" style="grid-column:span 2"><label>Tax note on receipt</label><input data-sk="tax_note" value="${esc(s.tax_note||'')}"></div>
      </div>
      <div class="flt" style="margin-top:12px"><button class="btn primary" id="rcSave">Save receipt settings</button><span class="small muted">Prefix changes apply to new numbers only.</span></div></div>
    <div class="row">
      <div class="card"><div class="card-h"><h3>👥 Roles</h3></div>
        <p class="small muted" style="margin-bottom:8px"><b>Admin</b>: full access, setup, corrections, reports, permissions. <b>Accounts</b>: record & verify payments, receipts, passengers, expenses, reports. <b>Coordinator</b>: their departure batches and payment status only. The owner and full-access team members are always Admin.</p>
        <div class="tbl-wrap"><table><tbody>${team().map(m=>{ const fixed=isOwner(m.email)||FULL_ROLES.includes(perms()[m.email]?.role); const r=fixed?'admin':(roles[m.email]||'coordinator');
          return `<tr><td><b>${esc(m.name)}</b><div class="small muted">${esc(m.email)}</div></td><td>${fixed?'<span class="pill green">Admin (owner / full access)</span>':`<select class="inp" data-role="${esc(m.email)}">${[['admin','Admin'],['accounts','Accounts'],['coordinator','Coordinator']].map(([k,l])=>`<option value="${k}" ${r===k?'selected':''}>${l}</option>`).join('')}</select>`}</td></tr>`; }).join('')}</tbody></table></div>
        <div style="margin-top:10px"><button class="btn primary" id="roleSave">Save roles</button></div></div>
      <div class="card"><div class="card-h"><h3>📋 Lists</h3></div>
        ${[['methods','Payment methods'],['expense_categories','Expense categories'],['plans','Packages / plans']].map(([k,l])=>`<div class="field" style="margin-bottom:10px"><label>${l} (one per line)</label><textarea data-lk="${k}">${esc((s[k]||[]).join('\n'))}</textarea></div>`).join('')}
        <button class="btn primary" id="listSave">Save lists</button></div>
    </div>
    <div class="card"><div class="card-h"><h3>💾 Backup, export & audit</h3></div>
      <p class="small muted" style="margin-bottom:10px">KMC owns its data. Download everything — trips, batches, passengers, every payment (verified, pending and reversed), expenses, settings and the full change history — as one file, or the reports as Excel.</p>
      <div class="flt"><button class="btn primary" id="bkJson">⬇️ Full backup (JSON)</button><button class="btn" id="bkX1">⬇️ Passengers (Excel)</button><button class="btn" id="bkX2">⬇️ Payments (Excel)</button><button class="btn" id="bkX3">⬇️ Expenses (Excel)</button><button class="btn" data-act="audit" data-ent="" data-id="">🕘 Audit log</button></div></div>`;
  const save=async(part,msg)=>{ try{ const r=await kmc('/settings',{settings:part}); K.settings=r.settings; K.instalments=r.settings.instalments; applyBrand(); renderSettings(); toast(msg||'Saved'); }catch(e){ toast(e.message,'err'); } };
  $('insAdd').onclick=()=>{ const n=document.querySelectorAll('[data-ik]').length+1; const key='x'+Date.now().toString(36).slice(-5); $('insList').insertAdjacentHTML('beforeend',`<div class="flt" style="margin-bottom:6px"><input class="inp" data-ik="${key}" value="Instalment ${n}" style="flex:1"><span class="small muted">new</span></div>`); };
  if($('stcSave')) $('stcSave').onclick=()=>saveStageColors(Object.fromEntries([...el.querySelectorAll('[data-stc]')].map(i=>[i.dataset.stc,i.value.toUpperCase()]))).catch(e=>toast('Could not save: '+e.message,'err'));
  $('insSave').onclick=()=>save({instalments:[...document.querySelectorAll('[data-ik]')].map(i=>({key:i.dataset.ik,label:i.value.trim()})).filter(i=>i.label)},'Instalments saved');
  $('plSave').onclick=()=>save({terms:$('plTerms').value,cancellation_policy:$('plCancel').value},'Terms and cancellation policy saved');
  $('rcSave').onclick=()=>{ const o={}; el.querySelectorAll('[data-sk]').forEach(i=>{ o[i.dataset.sk]=i.type==='checkbox'?i.checked:i.value; }); save(o,'Receipt settings saved'); };
  $('roleSave').onclick=()=>{ const r={}; el.querySelectorAll('[data-role]').forEach(i=>{ if(i.value!=='coordinator') r[i.dataset.role]=i.value; }); save({roles:r},'Roles saved'); };
  $('listSave').onclick=()=>{ const o={}; el.querySelectorAll('[data-lk]').forEach(t=>{ o[t.dataset.lk]=t.value.split('\n').map(x=>x.trim()).filter(Boolean); }); save(o,'Lists saved'); };
  $('bkJson').onclick=async()=>{ try{ const d=await kmc('/export'); download(`${s.org_short||'KMC'} trip accounts backup ${todayStr()}.json`,new Blob([JSON.stringify(d,null,1)],{type:'application/json'})); }catch(e){ toast(e.message,'err'); } };
  $('bkX1').onclick=()=>exportReport('passengers'); $('bkX2').onclick=()=>exportReport('payments'); $('bkX3').onclick=()=>exportReport('expenses');
  wirePage(el);
}

boot();
