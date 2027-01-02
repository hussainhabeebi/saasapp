/* ── 🌶️ FMCG / FOOD & BEVERAGES (fmcg.html) ──────────────────────────────────────────────────────
   The dashboard of the WhatsApp order flow (Worker: ecom-fmcg-store.js). Accounts on any other skin
   never load this page. Everything here comes from GET /fmcg/data; the Inbox, Orders, Products,
   Campaigns and settings pages are the existing ones, opened inside it.
   Picking this skin does not start the flow: that is the switch in Order flow settings. */
const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev', SKIN='fmcg', FULL_ROLES=['admin','general_manager'];
let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let clientId='', clientRecord=null, store=null, page='dashboard', q='', custSeg='all', tpls=null, draft=null, _wired=false, _loading=false, _updReady=false, _stale=false;
let period=localStorage.getItem('fmcg_period')||'7';

/* ═════════ Helpers ═════════ */
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const low=v=>String(v??'').trim().toLowerCase(), num=v=>Number(v)||0;
const parseJSON=(v,fb)=>{ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x==null?fb:x; }catch(e){ return fb; } };
const https=u=>/^https:\/\//i.test(String(u||''))?String(u):'';
const plural=(n,w)=>`${n} ${w}${n===1?'':'s'}`, initials=n=>String(n||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?';
const money=(n,c='INR')=>{ n=Math.round(num(n)*100)/100; try{ return new Intl.NumberFormat(c==='INR'?'en-IN':'en-US',{style:'currency',currency:c||'INR',maximumFractionDigits:Number.isInteger(n)?0:2,minimumFractionDigits:0}).format(n); }catch(e){ return c+' '+n; } };
const ago=v=>{ const m=Math.round((Date.now()-Date.parse(v||''))/60000); return !Number.isFinite(m)?'':m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':plural(Math.round(m/1440),'day')+' ago'; };
const day=v=>{ const d=new Date(v||NaN); return isNaN(d)?'—':d.toLocaleDateString('en-GB',{day:'numeric',month:'short'}); };
const nicePhone=p=>{ const d=String(p||'').replace(/\D/g,''); return /^91\d{10}$/.test(d)?`+91 ${d.slice(2,7)} ${d.slice(7)}`:d?'+'+d:''; };
function toast(msg,kind){ const t=document.createElement('div'); t.className='toast'+(kind?' '+kind:''); t.textContent=msg; $('toasts').appendChild(t); setTimeout(()=>t.remove(),kind==='err'?6500:3600); }
async function api(url,opts={}){
  const form=opts.body instanceof FormData;
  const r=await fetch(url,{...opts,headers:{'Authorization':'Bearer '+sessionToken,...(opts.body&&!form?{'Content-Type':'application/json'}:{})}}), d=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(d.error||d.message||('HTTP '+r.status)),{status:r.status});
  return d;
}
const post=(p,b)=>api(WORKER+'/fmcg/'+p,{method:'POST',body:b instanceof FormData?b:JSON.stringify(b)});
const isOwner=()=>!!myEmail&&myEmail===low(clientRecord?.authentik_email), perms=()=>parseJSON(clientRecord?.team_permissions,{})||{};
const seesAll=()=>isOwner()||FULL_ROLES.includes(perms()[myEmail]?.role);
function staffName(e){ e=low(e); if(!e) return ''; if(e===low(clientRecord?.authentik_email)) return 'Owner'; const n=parseJSON(clientRecord?.team_names,{})||{}, k=Object.keys(n).find(x=>low(x)===e); return (k&&n[k])||e.split('@')[0]; }

/* ═════════ The data, as the pages use it ═════════ */
const STAGES=[['new','Enquiry','💬'],['order_placed','Order Placed','🧾'],['payment_done','Payment Done','💳'],['shipped','Shipped','🚚'],['delivered','Delivered','📦'],['review_requested','Review Request','⭐']];
const live=()=>(store?.orders||[]).filter(o=>!o.cancelled_at);
const toVerify=()=>live().filter(o=>['claimed','check'].includes(o.pay)&&['order_placed','payment_done'].includes(o.stage));
const toShip=()=>live().filter(o=>(o.stage==='payment_done'&&o.pay!=='check')||(o.stage==='order_placed'&&o.pay==='cod'));
const todo=()=>{ const v=toVerify(); return [...v,...toShip().filter(o=>!v.includes(o))]; };
const needs=()=>(store?.chats||[]).filter(c=>c.needs_at).sort((a,b)=>b.needs_at<a.needs_at?-1:1);
const openPhones=()=>new Set(live().filter(o=>['order_placed','payment_done','shipped'].includes(o.stage)).map(o=>o.phone));
const enquiries=()=>{ const has=openPhones(), from=new Date(Date.now()-7*864e5).toISOString(); return (store?.chats||[]).filter(c=>!has.has(c.phone)&&c.step&&c.step!=='pay'&&c.updated_at>=from); };
const since=()=>{ const d=new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate()-(num(period)-1)); return d.toISOString(); };
const isPaid=o=>['payment_done','shipped','delivered','review_requested'].includes(o.stage)&&(o.pay!=='cod'||['delivered','review_requested'].includes(o.stage));
const LOW=5, lowStock=()=>(store?.products||[]).filter(p=>p.stock!=null&&p.stock<=LOW&&p.status!=='inactive').sort((a,b)=>a.stock-b.stock);
function customers(){
  const m=new Map();
  for(const o of live()){ const c=m.get(o.phone)||{phone:o.phone,name:'',lead_id:o.lead_id,orders:[],spent:0}; c.orders.push(o); c.name=c.name||o.name; c.lead_id=c.lead_id||o.lead_id; if(isPaid(o)) c.spent+=num(o.total); m.set(o.phone,c); }
  return [...m.values()].map(c=>({...c,last:c.orders[0],due:c.orders.find(o=>o.reorder_due_at)?.reorder_due_at||''})).sort((a,b)=>b.last.placed_at<a.last.placed_at?-1:1);
}
const hit=(...v)=>!q||v.some(x=>low(x).includes(q)||(/\d{3}/.test(q)&&String(x||'').replace(/\D/g,'').includes(q.replace(/\D/g,''))&&q.replace(/\D/g,'').length>2));

/* ═════════ Boot ═════════ */
async function boot(){
  if(!sessionToken){ location.replace('dashboard.html'); return; }
  let me;
  try{ me=await api(WORKER+'/session/me'); if(!me.client_id) throw Object.assign(new Error('session'),{status:401}); }
  catch(e){ if(e.status&&e.status<500){ location.replace('dashboard.html'); return; } $('splash').innerHTML='<div class="box"><p>Could not reach the server.</p><p style="margin-top:12px"><button class="btn" onclick="location.reload()">Try again</button></p></div>'; return; }
  clientId=String(me.client_id); clientRecord=me.client||{}; localStorage.setItem('lv_cid',clientId);
  if(me.session_token&&!window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(me.email){ myEmail=low(me.email); localStorage.setItem('lv_me_email',myEmail); }
  if(leaveSkin()) return;
  showApp(); await load(); setTimeout(warmInbox,1200); setInterval(()=>{ if(!document.hidden) refresh(); },60000);
}
function leaveSkin(){ if(new URLSearchParams(location.search).get('skin')==='preview'||String(clientRecord?.custom_dashboard||'').trim()===SKIN) return false; location.replace('dashboard.html'); return true; }
async function load(){
  try{ store=await api(WORKER+'/fmcg/data'); banner(''); }
  catch(e){ if(e.status===401){ location.replace('dashboard.html'); return; } if(store&&!e.status){ banner('📴 No connection — showing what was loaded before.'); return; } banner('Could not load the store: '+esc(e.message)+' <button class="btn sm" data-act="reload">Try again</button>'); }
  render();
}
const busy=()=>!!$('modalRoot').innerHTML||page==='settings'||/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&!!document.activeElement.closest('#content');
async function refresh(){ if(_loading||busy()) return; _loading=true; try{ await load(); }finally{ _loading=false; } }
const banner=html=>{ $('loadBanner').innerHTML=html; $('loadBanner').classList.toggle('hidden',!html); };

/* ═════════ Pages and menu ═════════ */
const TITLES={dashboard:'Home',board:'Orders board',customers:'Customers',stock:'Stock',settings:'Order flow settings'}, ICONS={dashboard:'🏠',board:'🗂️',customers:'👥',stock:'📦',settings:'🌶️'};
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
// ec: — a tab of ecom.html (one shared frame, moved with 'ecom:goto'); src: — its own page.
const MODULES={
  inbox:    {label:'Inbox',icon:'💬',src:()=>`chats.html?${qsAuth()}&skin=commerce&fold=1`,frame:'chats',perm:'chats'},
  orders:   {label:'All orders',icon:'🧾',ec:'orders'}, products:{label:'Products',icon:'🏷️',ec:'products'}, forms:{label:'Order forms',icon:'📋',ec:'forms'},
  campaigns:{label:'Campaigns',icon:'📣',src:()=>'broadcast.html?embed=1&fcframe=1&view=campaigns',perm:'broadcast'},
  storeset: {label:'Store settings',icon:'🛒',ec:'settings'},
  gensettings:{label:'General settings',icon:'⚙️',src:o=>`dashboard.html?classic=1&setonly=1&page=${encodeURIComponent(o?.sub||'settings')}`,admin:true},
};
const NAV=[['',['dashboard']],['Sell',['inbox','board','orders','customers','forms']],['Catalogue',['products','stock']],['Marketing',['campaigns']],['Settings',['settings','storeset','gensettings']]];
function pageOn(p){
  const m=MODULES[p]; if(!m) return !!TITLES[p]&&(p!=='settings'||seesAll());
  if(m.admin&&!seesAll()) return false;
  const mods=isOwner()?null:perms()[myEmail]?.modules; return !Array.isArray(mods)||mods.includes(m.perm||'ecommerce');
}
const labelOf=p=>MODULES[p]?.label||TITLES[p], iconOf=p=>MODULES[p]?.icon||ICONS[p];
const phone=()=>matchMedia('(max-width:900px)').matches;
const count=p=>p==='inbox'?needs().length:p==='board'?todo().length:p==='stock'?lowStock().length:0;
function buildNav(){
  const groups=NAV.map(([g,l])=>[g,l.filter(pageOn)]).filter(([,l])=>l.length);
  $('sideNav').innerHTML=groups.map(([g,l])=>`${g?`<div class="grp" style="cursor:default">${g}</div>`:''}<div class="grp-b">${l.map(p=>`<button data-page="${p}" title="${esc(labelOf(p))}" class="${p===page?'active':''}"><span class="ic">${iconOf(p)}</span>${esc(labelOf(p))}${count(p)?`<span class="cnt">${count(p)}</span>`:''}</button>`).join('')}</div>`).join('');
  $('moreBody').innerHTML=groups.map(([g,l])=>`${g?`<h5>${g}</h5>`:''}<div class="mgrid">${l.map(p=>`<button data-page="${p}"><span class="ic">${iconOf(p)}</span>${esc(labelOf(p))}</button>`).join('')}</div>`).join('');
  document.querySelectorAll('#bottomNav [data-page]').forEach(b=>{ b.classList.toggle('hidden',!pageOn(b.dataset.page)); const n=store?count(b.dataset.page):0; let d=b.querySelector('.bdg'); if(!n) return d?.remove(); if(!d){ d=document.createElement('i'); d.className='bdg'; b.append(d); } d.textContent=n>99?'99+':n; });
  $('btnNewOrder').classList.toggle('hidden',!pageOn('orders'));
}
function applyBrand(){
  const c=clientRecord||{}, name=String(c.business_name||c.client_name||'Store').trim(), colour=/^#[0-9a-f]{6}$/i.test(c.brand_color||'')?c.brand_color:'';
  if(colour){ const n=parseInt(colour.slice(1),16), mix=(t,p)=>'#'+[n>>16&255,n>>8&255,n&255].map(v=>Math.round(v+(t-v)*p).toString(16).padStart(2,'0')).join(''), r=document.documentElement.style; r.setProperty('--accent',colour); r.setProperty('--accent-ink',mix(0,.25)); r.setProperty('--accent-soft',mix(255,.88)); document.querySelector('meta[name=theme-color]').content=colour; }
  const logo=https(c.brand_logo_url||c.logo_url), mark=logo?`<img src="${esc(logo)}" alt="">`:`<div class="mark">${esc(initials(name))}</div>`;
  $('brand').innerHTML=`${mark}<div><div class="nm">${esc(name)}</div><div class="sub">Order desk</div></div>`; $('mobBrand').innerHTML=mark; document.title=`${name} · Order desk`;
  $('sideFoot').innerHTML=`<b>${esc(staffName(myEmail))}</b>${seesAll()?'<a href="dashboard.html?classic=1">Full dashboard</a>':''}<button data-act="logout">Sign out</button>`;
}
function showApp(){ applyBrand(); buildNav(); $('splash').classList.add('hidden'); $('app').classList.remove('hidden'); if(!_wired){ _wired=true; wire(); } const s=location.hash.slice(1); if(s&&(TITLES[s]||MODULES[s])) go(s); else { setMenu(); render(); } }
let _pin=localStorage.getItem('fmcg_menu_pin')||'';
function setMenu(){ $('app').classList.toggle('mini',_pin==='mini'||(_pin!=='open'&&!!MODULES[page])); document.querySelector('aside').classList.remove('peek'); }
function go(p,opts={}){
  if(!pageOn(p)) p='dashboard';
  if(page==='settings'&&p!=='settings'&&draft&&dirty()&&!confirm('Leave without saving your settings?')) return;
  const was=page; page=p; const mod=MODULES[p]; if(p!=='inbox') _from=''; if(p!=='settings') draft=null;
  if(was!==p&&(MODULES[was]||_stale)&&!mod){ _stale=false; load(); }
  setMenu(); $('content').classList.toggle('framed',!!mod);
  document.querySelectorAll('.page').forEach(s=>s.classList.toggle('active',s.id===(mod?'page-frame':'page-'+p)));
  document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));
  $('pageTitle').textContent=labelOf(p); $('content').scrollTop=0; $('moreSheet').classList.add('hidden');
  if(mod) showModule(p,opts);
  document.body.classList.toggle('in-inbox',p==='inbox'); paintThread();
  try{ history.replaceState(history.state,'',location.pathname+location.search+(p==='dashboard'?'':'#'+p)); }catch(e){}
  if(p!=='dashboard') armBack();
  render();
}
/* Phones: the Back button closes what is open (window, menu, chat), then goes Home, then leaves. One
   spare history entry is kept while there is something to go back from. */
let _from='', _thread='';
function armBack(){ if(phone()&&!history.state?.fm) try{ history.pushState({fm:1},'',location.href); }catch(e){} }
function onBack(){
  if(!phone()||history.state?.fm) return;
  if($('modalRoot').innerHTML) closeModal();
  else if(!$('moreSheet').classList.contains('hidden')) $('moreSheet').classList.add('hidden');
  else if(page==='inbox'&&_thread) tell('chats',{source:'lv-dashboard',close:true});
  else if(page!=='dashboard') go('dashboard');
  else return;
  if(page!=='dashboard'||$('modalRoot').innerHTML) armBack();
}
/* The chat on screen: on phones it takes the whole screen. When its order waits for something, that
   one action stands above the chat. Closing a chat opened from an order goes back to the orders. */
function onThread(id){
  const was=_thread; _thread=id?String(id):''; paintThread(); if(_thread) armBack();
  if(was&&!_thread&&_from&&phone()){ const p=_from; _from=''; go(p); }
}
function paintThread(){
  const on=page==='inbox'&&!!_thread; document.body.classList.toggle('thread-open',on);
  const o=on&&live().find(x=>String(x.lead_id)===_thread&&x.stage!=='delivered'&&x.stage!=='review_requested'), b=o&&nextBtn(o);
  $('chatBar').classList.toggle('hidden',!b); $('chatBar').innerHTML=b?`<button class="cb-o" data-act="order" data-v="${o.order_row_id}"><b>${o.total?money(o.total,o.currency):esc(o.order_no)}</b><span>${esc(o.items)}</span></button>${b}`:'';
}
// Chats is opened in the background once the first page is on screen, so the first tap shows it at once.
function warmInbox(){ const c=navigator.connection||{}; if(c.saveData||/(^|-)2g$/.test(c.effectiveType||'')||!pageOn('inbox')||_frames.chats) return; frameFor('inbox',{}); }
/* Existing pages inside the skin */
const _frames={}, _ready={}, _pending={}, frameKey=p=>MODULES[p].ec?'ecom':(MODULES[p].frame||p);
function ecomUrl(tab,o){ const u=new URLSearchParams({tab}); if(o.action) u.set('action',o.action); for(const [k,n] of [['order','order'],['name','cname'],['phone','cphone']]) if(o.data?.[k]) u.set(n,o.data[k]); return `ecom.html?${qsAuth()}&shell=commerce&${u}`; }
function frameFor(p,o){
  const m=MODULES[p], key=frameKey(p); let f=_frames[key];
  if(!f){ f=_frames[key]=document.createElement('iframe'); f.dataset.key=key; f.title=m.label; f.setAttribute('allow','clipboard-write; microphone; camera; geolocation'); f.src=m.ec?ecomUrl(m.ec,o):m.src(o); f.onload=()=>{ tint(f); if(key!=='chats') frameReady(key); }; $('frames').appendChild(f); }
  return f;
}
function showModule(p,o={}){
  const m=MODULES[p], key=frameKey(p), fresh=!_frames[key], f=frameFor(p,o);
  Object.values(_frames).forEach(x=>x.classList.toggle('on',x===f));
  if(!fresh&&m.ec) tell('ecom',{type:'ecom:goto',tab:m.ec,action:o.action||'',data:o.data||null});
  if(!fresh&&p==='gensettings'&&o.sub) tell(key,{type:'set:goto',page:o.sub});
  if(key==='chats'&&o.leadId) tell('chats',{source:'lv-dashboard',leadId:o.leadId});
}
// The existing pages wear this dashboard's colours instead of their own. Only here: the pages
// themselves are not changed, and a dark page keeps its own background.
function tint(f){
  try{
    const d=f.contentDocument, h=d.documentElement, st=getComputedStyle(document.documentElement), v=k=>st.getPropertyValue(k).trim(), a=v('--accent'), soft=`color-mix(in srgb, ${a} 12%, transparent)`;
    const dark=h.classList.contains('dark')||(!h.classList.contains('light')&&f.dataset.key==='gensettings'&&matchMedia('(prefers-color-scheme: dark)').matches);
    for(const el of [h,d.body]){ el.style.setProperty('--accent',a); el.style.setProperty('--accent-soft',soft); if(!dark) for(const k of ['--accent-ink','--bg','--line']) el.style.setProperty(k,v(k)); }
    const css=d.createElement('style'); css.textContent='.save-btn:not(.sec),.btn-primary,.stat.accent,.onb-progress-fill,.biz-ai-fill{background:var(--accent)!important}'; d.head.append(css);
    if(f.dataset.key==='gensettings'||dark) return;
    // Chats and the store pages write their purple into the rules.
    const to={'7C3AED':a,'8B5CF6':a,'9F5CF5':a,'6D28D9':v('--accent-ink'),'5B21B6':v('--accent-ink'),'EDE9FE':v('--accent-soft'),'DDD6FE':v('--line2'),'F7F5FF':v('--bg'),'F5F3FF':v('--bg'),'FBFAFF':v('--bg'),'F1EEFA':v('--line'),'E4E0F5':v('--line'),'0C0A1E':v('--ink'),'5B5280':v('--muted')};
    const re=new RegExp('#('+Object.keys(to).join('|')+')\\b','gi'), dye=x=>{ if(x.tagName!=='STYLE'||x.dataset.dyed) return; x.dataset.dyed='1'; const t=x.textContent, n=t.replace(re,(m,c)=>to[c.toUpperCase()]); if(n!==t) x.textContent=n; };
    d.querySelectorAll('style').forEach(dye); new f.contentWindow.MutationObserver(l=>l.forEach(m=>m.addedNodes.forEach(dye))).observe(d.head,{childList:true});
  }catch(e){}
}
function frameReady(key){ _ready[key]=true; const m=_pending[key]; delete _pending[key]; if(m) tell(key,m); }
function tell(key,msg){ const f=_frames[key]; if(!f) return; if(!_ready[key]){ _pending[key]=msg; return; } try{ f.contentWindow.postMessage(msg,location.protocol==='file:'?'*':location.origin); }catch(e){} }
function onFrame(e){
  if(location.protocol!=='file:'&&e.origin!==location.origin) return;
  if(!Object.values(_frames).some(f=>f.contentWindow===e.source)) return;
  const d=e.data||{};
  if(d.source==='lv-chats'){ if(d.type==='ready') frameReady('chats'); else if(d.type==='thread') onThread(d.leadId); else if(d.type==='openOrder') go('orders',{data:{order:d.orderId}}); else if(d.type==='newOrder') go('orders',{action:'new',data:{name:d.name,phone:d.phone}}); else if(d.type==='home') go('dashboard'); else if(d.type==='menu') openMore(); else if(d.type==='channels') go('gensettings',{sub:'channels'}); else if(d.type==='openLead'){ const c=customers().find(x=>String(x.lead_id)===String(d.leadId)); c?customerModal(c.phone):toast('No orders from this customer yet'); } }
  else if(d.source==='lv-ecom'){ if(d.type==='ecom:chat') openChat(d.phone); else if(d.type==='ecom:tab'){ const p=d.tab==='home'?'dashboard':Object.keys(MODULES).find(k=>MODULES[k].ec===d.tab); if(p&&p!==page&&pageOn(p)){ if(!MODULES[p]) return go(p); page=p; $('pageTitle').textContent=labelOf(p); document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p)); } } }
  else if(d.type==='set:navigate'){ const to={home:'dashboard',leads:'customers',chats:'inbox',broadcast:'campaigns',ecommerce:'orders'}[d.page]; if(to) go(to); else location.href='dashboard.html?classic=1&page='+encodeURIComponent(d.page||'home'); }
}
function openChat(phone){
  const d=String(phone||'').replace(/\D/g,''), x=[...(store?.chats||[]),...(store?.orders||[])].find(r=>r.phone.slice(-10)===d.slice(-10)&&r.lead_id);
  if(x&&pageOn('inbox')){ closeModal(); const p=page; go('inbox',{leadId:x.lead_id}); if(!MODULES[p]) _from=p; return; }
  if(d) window.open('https://wa.me/'+d,'_blank','noopener');
}

/* ═════════ Render ═════════ */
function render(){
  buildNav(); paintThread(); if(MODULES[page]) return;
  const el=$('page-'+page);
  if(!store){ el.innerHTML=$('loadBanner').innerHTML?'':'<div class="skel" style="height:110px"></div><div class="skel" style="height:260px"></div>'; return; }
  if(page==='settings'&&draft&&dirty()) return;
  ({dashboard:home,board,customers:customersPage,stock,settings})[page](el);
}
const card=(title,body,side='')=>`<div class="card"><div class="card-h"><h3>${title}</h3>${side}</div>${body}</div>`;
const empty=(e,t)=>`<div class="empty"><div class="e">${e}</div>${t}</div>`;
const payTag=o=>o.pay==='cod'?'<span class="tag gray">COD</span>':o.pay==='ok'?'<span class="tag green">✓ Paid</span>':o.pay==='claimed'?'<span class="tag amber">Check payment</span>':o.pay==='check'?'<span class="tag red">Payment problem</span>':o.stage==='order_placed'?'<span class="tag gray">Waiting for payment</span>':'<span class="tag green">Paid</span>';
const who=o=>esc(o.name||nicePhone(o.phone)||'Customer');
const btn=(act,v,label,cls='')=>`<button class="btn sm ${cls}" data-act="${act}" data-v="${esc(v)}">${label}</button>`;

function home(el){
  const from=since(), inP=live().filter(o=>o.placed_at>=from), sold=inP.filter(isPaid), ch=(store.chats||[]).filter(c=>c.updated_at>=from), people=new Set([...ch.map(c=>c.phone),...inP.map(o=>o.phone)]), need=needs(), ver=toVerify(), ship=toShip(), low=lowStock();
  const kpi=(l,v,s,act='',hero='')=>`<button class="kpi ${hero} ${act?'':'plain'}" ${act}><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></button>`;
  const avg=sold.length?sold.reduce((t,o)=>t+num(o.total),0)/sold.length:0, buyers=new Set(inP.map(o=>o.phone)).size;
  el.innerHTML=`${setupCard()}
  <div class="toolbar"><div class="seg" role="group" aria-label="Period">${[['1','Today'],['7','7 days'],['30','30 days'],['90','90 days']].map(([v,l])=>`<button data-act="period" data-v="${v}" class="${v===period?'active':''}" aria-pressed="${v===period}">${l}</button>`).join('')}</div></div>
  <div class="kpis">${kpi('Sales',money(sold.reduce((t,o)=>t+num(o.total),0)),`${plural(sold.length,'paid order')} · average ${money(Math.round(avg))}`,'','hero')}${kpi('Orders',inP.length,people.size?`${Math.round(buyers/people.size*100)}% of ${plural(people.size,'customer')} who wrote`:'No chats yet','data-page="board"')}${kpi('Payments to check',ver.length,ver.length?money(ver.reduce((t,o)=>t+num(o.total),0)):'All checked','data-act="mstage" data-v="todo"')}${kpi('To ship',ship.length,ship.length?'Oldest: '+ago(ship.at(-1).paid_at||ship.at(-1).placed_at):'Nothing waiting','data-act="mstage" data-v="todo"')}</div>
  <div class="o-last">${card('Where the orders are',`<div class="flow">${STAGES.map(([k,l,i])=>`<button data-act="mstage" data-v="${k}"><div class="n">${k==='new'?enquiries().length:live().filter(o=>o.stage===k).length}</div><div class="t">${i} ${l}</div></button>`).join('')}</div>`)}</div>
  <div class="row">
    ${card('🙋 Needs your team',need.length?need.slice(0,12).map(c=>`<div class="work"><div class="grow"><b>${who(c)}</b> <span class="muted small">${ago(c.needs_at)}</span><div>${esc(c.needs_why)}</div>${c.needs_text?`<div class="q">“${esc(c.needs_text.slice(0,180))}”</div>`:''}</div><div class="act-row">${btn('chat',c.phone,'Open chat','primary')}${btn('done',c.phone,'Done')}</div></div>`).join('')+(need.length>12?`<p class="muted small" style="margin-top:10px">and ${need.length-12} more</p>`:''):empty('✅','No customer is waiting for a person.'),`<span class="sub">${need.length?plural(need.length,'chat'):''}</span>`)}
    ${card('💳 Payments to check',ver.length?ver.slice(0,10).map(o=>`<div class="work"><div class="grow"><b>${who(o)}</b> · ${money(o.total,o.currency)} <span class="muted small">${esc(o.order_no)}</span><div class="q">${o.pay_ref?'Ref '+esc(o.pay_ref):''}${o.pay_amount?` · shows ${money(o.pay_amount)}`:''}${o.pay_note?` ${esc(o.pay_note)}`:''}</div></div><div class="act-row">${btn('verify',o.order_row_id,'Check','primary')}</div></div>`).join(''):empty('💳','Every payment is checked.'))}
  </div>
  <div class="row">
    ${card('🚚 Ready to ship',ship.length?ship.slice(0,10).map(o=>`<div class="work"><div class="grow"><b>${who(o)}</b> <span class="muted small">${esc(o.order_no)}</span><div class="q">${esc(o.items)}</div></div><div class="act-row">${btn('ship',o.order_row_id,'Mark shipped','primary')}</div></div>`).join(''):empty('🚚','Nothing is waiting to be shipped.'))}
    ${card('📦 Low stock',low.length?low.slice(0,8).map(p=>`<div class="work"><div class="grow"><b>${esc(p.name)}</b> ${esc(p.size||'')}</div><span class="tag ${p.stock?'amber':'red'}">${p.stock?p.stock+' left':'Out of stock'}</span></div>`).join(''):empty('📦','Stock is fine.'),'<button class="btn sm" data-page="stock">All stock</button>')}
  </div>`;
}
function setupCard(){
  const c=store.config, items=[[c.qr_key||c.upi_id,'Add your payment QR and UPI ID','settings'],[(store.products||[]).some(p=>p.price>0),'Add your products with prices and stock','products'],[c.review_link,'Add your Google review link','settings'],[c.tpl?.delivery_check,'Choose the “did you receive it?” WhatsApp template','settings'],[!store.bot_off,'Switch on Bot Auto-Reply for the account','gensettings'],[c.enabled,'Switch on the order flow','settings']];
  const left=items.filter(x=>!x[0]); if(!left.length) return '';
  if(!seesAll()) return c.enabled?'':'<div class="banner">The WhatsApp order flow is off. The account owner can switch it on.</div>';
  return card(c.enabled?'Almost ready':'🌶️ Set up your WhatsApp order flow',`<div class="checks">${items.map(([ok,t,p])=>`<div><span aria-hidden="true">${ok?'✅':'⬜'}</span><span class="${ok?'muted':''}">${t}</span>${ok?'':`<button class="btn sm" data-page="${p}">Open</button>`}</div>`).join('')}</div>`,`<span class="sub">${items.length-left.length} of ${items.length} done</span>`);
}
// The one thing this order waits for.
function nextBtn(o){
  const id=o.order_row_id;
  if(['claimed','check'].includes(o.pay)&&['order_placed','payment_done'].includes(o.stage)) return btn('verify',id,'Check payment','primary');
  if(o.stage==='order_placed'&&o.pay!=='cod') return btn('sendqr',id,'Send QR');
  if(o.stage==='payment_done'||o.stage==='order_placed') return btn('ship',id,'Mark shipped','primary');
  return o.stage==='shipped'?btn('delivered',id,'Delivered'):'';
}
function orderCard(o){
  const id=o.order_row_id, a=[nextBtn(o)]; if(o.stage==='order_placed'&&!o.pay) a.push(btn('payok',id,'Mark paid'));
  a.push(btn('chat',o.phone,'💬','ic-only" aria-label="Open chat'),btn('order',id,'Details','det'));
  return `<div class="kc ${o.pay==='check'?'warn':''}" data-card="${id}"><div class="nm"><span>${who(o)}</span><span class="nowrap">${o.total?money(o.total,o.currency):''}</span></div><div class="it">${esc(o.items)}</div>${o.tracking||o.courier?`<div class="it muted">${esc([o.courier,o.tracking].filter(Boolean).join(' · '))}</div>`:''}<div class="ft"><span>${['order_placed','payment_done'].includes(o.stage)?payTag(o):o.stage==='shipped'&&o.check_at?'<span class="tag blue">Asked if delivered</span>':`<span>${esc(o.order_no)}</span>`}</span><span>${ago(o.review_at||o.delivered_at||o.shipped_at||o.paid_at||o.placed_at)}</span></div><div class="act-row">${a.join('')}</div></div>`;
}
const productName=l=>{ const p=(store.products||[]).find(x=>x.id===num(l.row)); return p?[p.name,p.size].filter(Boolean).join(' '):''; };
function board(el){
  const ENDED=new Date(Date.now()-30*864e5).toISOString(), os=live().filter(o=>hit(o.name,o.phone,o.order_no,o.tracking,o.items)), enq=enquiries().filter(c=>hit(c.name,c.phone));
  if(phone()) return boardPhone(el,os,enq,ENDED);
  el.innerHTML=`<div class="board">${STAGES.map(([k,l,i])=>{
    const list=k==='new'?enq:os.filter(o=>o.stage===k&&(!['delivered','review_requested'].includes(k)||(o.delivered_at||o.placed_at)>=ENDED)), total=k==='new'?0:list.reduce((t,o)=>t+num(o.total),0);
    return `<div class="col" data-stage="${k}"><div class="col-h"><span>${i} ${l}</span>${total?`<span class="sum">${money(total)}</span>`:''}<span class="c">${list.length}</span></div><div class="col-b">${list.slice(0,80).map(x=>k==='new'?`${enqCard(x)}`:orderCard(x)).join('')||'<div class="muted small" style="padding:10px 4px">None</div>'}${list.length>80?`<div class="muted small">and ${list.length-80} more — see All orders</div>`:''}</div></div>`; }).join('')}</div>`;
}
const enqCard=x=>`<div class="kc" data-cardchat="${esc(x.phone)}"><div class="nm"><span>${who(x)}</span></div><div class="it">${esc((x.lines||[]).map(productName).filter(Boolean).join(', ')||'Looking at the products')}</div><div class="ft"><span>${x.reminded?'<span class="tag gray">Reminded once</span>':''}</span><span>${ago(x.updated_at)}</span></div><div class="act-row">${btn('chat',x.phone,'💬 Chat')}</div></div>`;
/* Phones: one stage at a time as a list — tap a stage or swipe sideways. Starts on what waits for you. */
let mstage='todo';
const MTABS=[['todo','To do','⚡'],...STAGES];
function boardPhone(el,os,enq,ended){
  const wait=new Set(todo()), of=k=>k==='todo'?os.filter(o=>wait.has(o)).reverse():k==='new'?enq:os.filter(o=>o.stage===k&&(!['delivered','review_requested'].includes(k)||(o.delivered_at||o.placed_at)>=ended));
  if(q&&!of(mstage).length) mstage=MTABS.find(([k])=>of(k).length)?.[0]||mstage;     // a search shows the stage that has it
  const list=of(mstage), left=el.querySelector('.mtabs')?.scrollLeft||0;
  el.innerHTML=`<div class="mtabs" role="tablist">${MTABS.map(([k,l,i])=>`<button role="tab" aria-selected="${k===mstage}" class="chip ${k===mstage?'active':''}" data-act="mstage" data-v="${k}">${i} ${l} <span class="c">${of(k).length}</span></button>`).join('')}</div>
  <div class="mlist">${list.slice(0,80).map(x=>mstage==='new'?enqCard(x):orderCard(x)).join('')||(mstage==='todo'?empty('✅','All done. Nothing to check or ship.'):empty(MTABS.find(t=>t[0]===mstage)[2],'No orders here.'))}${list.length>80?`<p class="muted small">and ${list.length-80} more — see All orders</p>`:''}</div>`;
  const bar=el.querySelector('.mtabs'), on=bar.querySelector('.active'); bar.scrollLeft=left; const x=on.offsetLeft-bar.offsetLeft; if(x<left||x+on.offsetWidth>left+bar.clientWidth) bar.scrollTo({left:x-40,behavior:'smooth'});
}
function setStage(k){ mstage=k; $('content').scrollTop=0; page==='board'?render():go('board'); }
function swipeBoard(el){
  let x0=0,y0=0,ok=false;
  el.addEventListener('touchstart',e=>{ const t=e.touches[0]; ok=e.touches.length===1&&!e.target.closest('.mtabs'); x0=t.clientX; y0=t.clientY; },{passive:true});
  el.addEventListener('touchend',e=>{ if(!ok||!phone()) return; const t=e.changedTouches[0], dx=t.clientX-x0, dy=t.clientY-y0; if(Math.abs(dx)<70||Math.abs(dy)>Math.abs(dx)*.5) return; const k=MTABS[MTABS.findIndex(m=>m[0]===mstage)+(dx<0?1:-1)]?.[0]; if(k) setStage(k); },{passive:true});
}
function customersPage(el){
  const all=customers(), now=new Date(Date.now()+3*864e5).toISOString(), segs={all:['All',()=>true],repeat:['Ordered again',c=>c.orders.length>1],due:['Running low',c=>c.due&&c.due<=now&&c.orders[0].reorder_due_at===c.due],unpaid:['Waiting to pay',c=>c.orders.some(o=>o.stage==='order_placed'&&o.pay!=='cod')]};
  const list=all.filter(c=>hit(c.name,c.phone)).filter(segs[custSeg][1]);
  el.innerHTML=`<div class="chips">${Object.entries(segs).map(([k,[l,f]])=>`<button class="chip ${k===custSeg?'active':''}" data-act="seg" data-v="${k}" aria-pressed="${k===custSeg}">${l} <span class="c">${all.filter(f).length}</span></button>`).join('')}</div>
  ${list.length?`<div class="tbl-wrap keep"><table><thead><tr><th>Customer</th><th class="num">Orders</th><th class="num">Paid</th><th>Last order</th><th>Runs low</th><th></th></tr></thead><tbody>${list.slice(0,300).map(c=>`<tr class="click" data-act="cust" data-v="${esc(c.phone)}"><td><div class="cust"><div class="av">${esc(initials(c.name))}</div><div><b>${who(c)}</b><span class="muted small">${esc(nicePhone(c.phone))}</span></div></div></td><td class="num" data-l="Orders">${c.orders.length}</td><td class="num" data-l="Paid">${money(c.spent)}</td><td data-l="Last order"><div>${day(c.last.placed_at)}</div><div class="muted small">${esc(c.last.items.slice(0,60))}</div></td><td data-l="Runs low">${c.due?day(c.due):'—'}</td><td class="nowrap act">${btn('chat',c.phone,'💬 Chat')}</td></tr>`).join('')}</tbody></table></div>`:empty('👥',all.length?'No customer matches.':'Customers appear here with their first order.')}`;
}
function stock(el){
  const l=(store.products||[]).filter(p=>hit(p.name,p.size)).sort((a,b)=>(a.stock??1e9)-(b.stock??1e9)), sold={}; const from=new Date(Date.now()-30*864e5).toISOString();
  for(const o of live()) if(o.placed_at>=from) for(const x of o.lines||[]) sold[x.row]=(sold[x.row]||0)+num(x.qty);
  el.innerHTML=`<div class="toolbar"><p class="muted small grow">Stock goes down by itself with each WhatsApp order and comes back if the order is cancelled.</p><button class="btn" data-page="products">Edit products</button></div>
  ${l.length?`<div class="tbl-wrap keep"><table><thead><tr><th>Product</th><th class="num">Price</th><th class="num">Sold in 30 days</th><th class="num">In stock</th><th>Lasts about</th></tr></thead><tbody>${l.map(p=>{ const s=sold[p.id]||0; return `<tr><td><b>${esc(p.name)}</b> ${esc(p.size)}</td><td class="num" data-l="Price">${money(p.price,p.currency)}</td><td class="num" data-l="Sold, 30 days">${s}</td><td class="num" data-l="In stock">${p.stock==null?'<span class="muted">not counted</span>':`<span class="tag ${!p.stock?'red':p.stock<=LOW?'amber':'green'}">${p.stock}</span>`}</td><td data-l="Lasts about">${p.stock==null||!s?'—':p.stock?plural(Math.max(1,Math.round(p.stock/(s/30))),'day'):'Out of stock'}</td></tr>`; }).join('')}</tbody></table></div>`:empty('📦',store.products_ok?'No products yet.':'The products could not be loaded.')}`;
}

/* ═════════ Settings ═════════ */
const MSG_LABEL={welcome:'Welcome',welcome_back:'Returning customer',variant:'Which size?',qty:'How many?',addon:'Add another product?',address:'Name and address',summary:'Order summary',pay:'Payment with QR',cod_ok:'Cash on Delivery chosen',paid:'Payment received',shipped:'Shipped',delivery_check:'Did you receive it?',review:'Review request',remind:'Reminder (order not finished)',remind_pay:'Reminder (not paid)',human:'Handed to your team'};
const TPL={delivery_check:['Did you receive it?','Sent some days after shipping. Needed: WhatsApp allows only templates after 24 hours.'],review:['Review request','Used when you mark an order delivered and the chat is older than 24 hours.'],reorder:['Time to order again','Sent 30 days after small packs, 60 days after 1 kg packs.']};
function settings(el){
  const c=draft=draft||JSON.parse(JSON.stringify(store.config)), t=(k,l,x='',hint='')=>`<div class="field"><label for="f_${k}">${l}</label><input id="f_${k}" data-f="${k}" value="${esc(c[k]??'')}" ${x}>${hint?`<span class="hint">${hint}</span>`:''}</div>`, area=(k,l,ph)=>`<div class="field"><label for="f_${k}">${l}</label><textarea id="f_${k}" data-f="${k}" placeholder="${esc(ph)}">${esc(c[k]||'')}</textarea></div>`, tick=(k,l,hint)=>`<label class="switch"><input type="checkbox" data-f="${k}" ${c[k]?'checked':''}><span><b>${l}</b><span class="muted small">${hint}</span></span></label>`;
  const qr=c.qr_key?`${WORKER}/fmcg/qr/${c.qr_key.split('/').slice(1).join('/')}`:'', def=store.default_messages[c.lang]||{};
  el.innerHTML=`
  ${card('WhatsApp order flow',tick('enabled','The bot takes orders on WhatsApp','It answers what it knows, stays silent for the rest and tells your team.')+(store.bot_off?'<div class="banner" style="margin-top:12px">Bot Auto-Reply is off for this account, so nothing is answered yet. <button class="btn sm" data-page="gensettings">General settings</button></div>':'')+`<div class="grid2" style="margin-top:14px"><div class="field"><label for="f_lang">Messages in</label><select id="f_lang" data-f="lang"><option value="ml" ${c.lang==='ml'?'selected':''}>Malayalam</option><option value="en" ${c.lang==='en'?'selected':''}>English</option></select></div></div>`)}
  <div class="row">
  ${card('💳 Payment',`<div class="qr-box">${qr?`<img src="${esc(qr)}" alt="Your payment QR">`:'<div class="qr-none">No QR yet</div>'}<div><input type="file" id="qrFile" accept="image/png,image/jpeg" hidden><button class="btn" data-act="qr">${qr?'Change QR':'Upload QR'}</button> ${qr?'<button class="btn" data-act="qrdel">Remove</button>':''}<p class="muted small" style="margin-top:8px">Your Google Pay / PhonePe / Paytm QR.<br>PNG or JPG. Saved right away.</p></div></div>
    <div class="grid2" style="margin-top:14px">${t('upi_id','UPI ID','placeholder="name@bank" autocapitalize="off" spellcheck="false"')}${t('upi_name','Name shown on the payment')}</div><div style="margin-top:14px">${tick('cod','Also offer Cash on Delivery','A button under the QR.')}</div>${store.image_read?'':'<p class="muted small" style="margin-top:12px">Photo reading is off for this account: a screenshot is accepted as payment, but the amount is not read. Ask Leadvyne to switch on “Read customer photos with AI”.</p>'}`)}
  ${card('🚚 Delivery',`<div class="grid2">${t('shipping_fee','Shipping per order (₹)','type="number" min="0" inputmode="decimal"')}${t('free_above','Free shipping from (₹)','type="number" min="0" inputmode="decimal"','0 = never free')}${t('delivery_days','Ask “did you receive it?” after (days)','type="number" min="1" max="30"')}${t('bulk_from','Packs that count as a bulk order','type="number" min="2"','This many or more go to your team')}</div><div style="margin-top:12px">${area('delivery_info','What the bot may say about delivery','e.g. All over India by DTDC. Kerala 2–3 days, other states 4–6 days.')}</div>`)}
  </div>
  ${card('💬 What the bot may answer',`<div class="grid2">${area('about','About your products','e.g. No artificial colours. 200 g is enough for 1 kg rice. Best before 6 months.')}${area('payment_info','About payment','e.g. Pay by any UPI app. We send the bill with the parcel.')}</div><p class="muted small" style="margin-top:8px">Your products, prices and stock are already known, and so is your knowledge base. Anything else is left for your team.</p>`)}
  ${card('⭐ After the order',`<div class="grid2">${t('review_link','Google review link','placeholder="https://g.page/r/…/review" inputmode="url"')}${t('recipe_url','Recipe video link (optional)','placeholder="https://…" inputmode="url"')}</div><div style="margin-top:16px;display:grid;gap:14px">${tick('remind','Remind once when an order is not finished',`One message after <input type="number" min="10" max="1200" data-f="remind_minutes" value="${c.remind_minutes}" aria-label="Minutes before the reminder" style="width:76px;height:auto;border:1px solid var(--line2);border-radius:8px;padding:3px 6px"> minutes. Never a second one.`)}${tick('addon','Offer a second product before the address','Once per order.')}${tick('reorder','Remind customers when they run low','Needs the “time to order again” template below.')}</div>`)}
  ${card('📄 WhatsApp templates',`<div id="tplBox">${tplRows(c)}</div>`,'<span class="sub">Approved by WhatsApp, usually within a day</span>')}
  ${card('✏️ Wording',`<details><summary>Change the messages</summary><p class="muted small" style="margin:6px 0 12px">Leave a box empty to use ours. Words in {brackets} are filled in by the bot.</p><div class="grid2">${Object.keys(def).map(k=>`<div class="field"><label for="m_${k}">${MSG_LABEL[k]||k}</label><textarea id="m_${k}" data-m="${k}" placeholder="${esc(def[k])}">${esc(c.messages?.[k]||'')}</textarea></div>`).join('')}</div></details>`)}
  ${card('🎨 Dashboard skin','<p class="muted small">Your whole team works in this skin. Changing it does not switch the order flow off.</p><div style="margin-top:10px"><button class="btn" data-act="skin">Change skin</button></div>')}
  <div class="savebar"><button class="btn primary" data-act="save">Save settings</button><span class="muted small" id="saveMsg"></span></div>`;
  if(!tpls) loadTpls();
}
function tplRows(c){
  return Object.entries(TPL).map(([k,[l,h]])=>{ const cur=c.tpl?.[k], v=cur?cur.name+'|'+cur.lang:'', all=(tpls?.templates||[]), ok=all.filter(t=>t.status==='APPROVED'), mine=cur&&all.find(t=>t.name===cur.name&&t.lang===cur.lang), st=!cur?'':!tpls?.ok?'':!mine?'<span class="tag red">Not found on WhatsApp</span>':mine.status==='APPROVED'?'<span class="tag green">Approved</span>':mine.status==='REJECTED'?'<span class="tag red">Rejected</span>':'<span class="tag amber">Waiting for WhatsApp</span>';
    return `<div class="tpl"><div><b>${l}</b> ${st}<div class="muted small">${h}</div></div><select class="pill" data-t="${k}" aria-label="${l} template"><option value="">Not chosen</option>${cur&&!ok.some(t=>t.name===cur.name&&t.lang===cur.lang)?`<option value="${esc(v)}" selected>${esc(cur.name)}</option>`:''}${ok.map(t=>`<option value="${esc(t.name+'|'+t.lang)}" ${t.name+'|'+t.lang===v?'selected':''}>${esc(t.name)} (${esc(t.lang)})</option>`).join('')}</select><button class="btn sm" data-act="mktpl" data-v="${k}">Create for me</button></div>`; }).join('')+(tpls&&!tpls.ok?`<p class="muted small">${esc(tpls.error)}</p>`:'');
}
async function loadTpls(){ try{ tpls=await api(WORKER+'/fmcg/templates'); }catch(e){ tpls={ok:false,error:'The templates could not be loaded: '+e.message,templates:[]}; } if($('tplBox')&&draft) $('tplBox').innerHTML=tplRows(draft); }
function readForm(t){
  if(!draft) return; const d=t.dataset;
  if(d.f) draft[d.f]=t.type==='checkbox'?t.checked:t.type==='number'?(t.value===''?0:Number(t.value)):t.value;
  else if(d.m) draft.messages={...(draft.messages||{}),[d.m]:t.value};
  else if(d.t){ const [name,lang]=t.value.split('|'); draft.tpl={...(draft.tpl||{})}; if(name) draft.tpl[d.t]={name,lang}; else delete draft.tpl[d.t]; }
  else return;
  if(d.f==='lang') return settings($('page-settings')); if($('saveMsg')) $('saveMsg').textContent=dirty()?'Not saved yet':'';
}
const norm=c=>JSON.stringify({...c,messages:Object.fromEntries(Object.entries(c.messages||{}).filter(([,v])=>String(v).trim()))}), dirty=()=>!!draft&&norm(draft)!==norm(store.config);
async function saveSettings(b){
  b.disabled=true;
  try{ const d=await post('config',{config:draft}); store.config=d.config; draft=null; settings($('page-settings')); toast('Settings saved','ok'); if(d.warnings?.length) modal('Saved — still to do',`<div class="checks">${d.warnings.map(w=>`<div><span>⬜</span><span>${esc(w)}</span></div>`).join('')}</div>`,'<button class="btn primary" data-act="mclose">OK</button>'); buildNav(); }
  catch(e){ toast('Not saved: '+e.message,'err'); } finally{ b.disabled=false; }
}
// The QR and "Create for me" save by themselves: what is being typed elsewhere on the page stays.
const keepDraft=(cfg,ks)=>{ store.config=cfg; for(const k of ks) draft[k]=JSON.parse(JSON.stringify(cfg[k])); settings($('page-settings')); };
async function uploadQr(f){ if(!f) return; const fd=new FormData(); fd.append('file',f); try{ const d=await post('qr',fd); keepDraft(d.config,['qr_key']); toast('QR saved','ok'); }catch(e){ toast('QR not saved: '+e.message,'err'); } }

/* ═════════ Windows ═════════ */
let _back=null;
function modal(title,body,foot){ if(!$('modalRoot').innerHTML) _back=document.activeElement; armBack(); $('modalRoot').innerHTML=`<div class="modal-bg" data-bg><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-h"><h3>${esc(title)}</h3><button class="dr-close" data-act="mclose" aria-label="Close">✕</button></div><div class="modal-b">${body}</div><div class="modal-f">${foot||''}</div></div></div>`; ((!phone()&&$('modalRoot').querySelector('.modal-b input'))||$('modalRoot').querySelector('.btn.primary,button'))?.focus(); }
function closeModal(){ if(!$('modalRoot').innerHTML) return; $('modalRoot').innerHTML=''; _back?.focus?.({preventScroll:true}); _back=null; }
const openMore=()=>{ $('moreSheet').classList.remove('hidden'); armBack(); };
const addr=o=>[o.details?.name||o.name,o.details?.address,o.details?.pincode&&'PIN '+o.details.pincode,nicePhone(o.phone)].filter(Boolean).join('\n');
const ord=id=>(store.orders||[]).find(o=>o.order_row_id===Number(id));
const facts=o=>`<div class="kv">${[['Customer',who(o)],['Phone',esc(nicePhone(o.phone))],['Items',esc(o.items)],['Total',o.total?money(o.total,o.currency):''],['Address',esc([o.details?.address,o.details?.pincode].filter(Boolean).join(' - '))],['Payment',payTag(o)+(o.pay_ref?` Ref ${esc(o.pay_ref)}`:'')+(o.pay_note?`<div class="muted small">${esc(o.pay_note)}</div>`:'')],['Ordered',`${day(o.placed_at)} · ${({chat:'WhatsApp',form:'Order form in the chat',web:'Website',team:'Taken by your team'})[o.source]||''}`],['Shipped',o.shipped_at?[day(o.shipped_at),esc(o.courier),esc(o.tracking),https(o.track_url)?`<a href="${esc(o.track_url)}" target="_blank" rel="noopener">Track</a>`:''].filter(Boolean).join(' · '):''],['Delivery check',o.stage==='shipped'?(o.check_at?'Asked on '+day(o.check_at):'Will be asked on '+day(o.check_due_at)):''],['Delivered',o.delivered_at?day(o.delivered_at):'']].filter(x=>x[1]).map(([k,v])=>`<span>${k}</span><div>${v}</div>`).join('')}</div>`;
function orderModal(id){ const o=ord(id); if(!o) return; const before=['order_placed','payment_done'].includes(o.stage);
  modal('Order '+o.order_no,facts(o),`${before?btn('cancel',id,'Cancel order','danger'):''}${o.stage==='order_placed'&&o.pay!=='cod'?btn('cod',id,'Make it COD'):''}${id>0&&pageOn('orders')?btn('openrow',id,'Edit'):''}${o.details?.address?btn('copyaddr',id,'Copy address'):''}<a class="btn sm" href="tel:+${esc(String(o.phone).replace(/\D/g,''))}">📞 Call</a>${btn('chat',o.phone,'💬 Open chat','primary')}`); }
function verifyModal(id){ const o=ord(id); if(!o) return; const img=https(o.pay_image), differs=o.pay_amount&&Math.abs(o.pay_amount-o.total)>1&&o.total;
  modal('Check the payment',`${img?`<a href="${esc(img)}" target="_blank" rel="noopener"><img class="shot" src="${esc(img)}" alt="Payment screenshot" onerror="this.outerHTML='The picture could not be shown — open it here'"></a>`:'<p class="muted">No screenshot — the customer typed the reference.</p>'}${differs?`<div class="banner">The screenshot shows ${money(o.pay_amount)}, the order is ${money(o.total,o.currency)}.</div>`:''}${facts(o)}<p class="muted small">Look for it in your bank or UPI app before you ship: a screenshot can be edited.</p>`,`${btn('paybad',id,'Not received','danger')}${btn('payok',id,'Payment received','primary')}`); }
function shipModal(id){ const o=ord(id); if(!o) return; modal('Mark shipped',`<div class="muted small">${who(o)} · ${esc(o.items)}</div>${o.details?.address?`<div class="addr"><span>${esc(addr(o))}</span>${btn('copyaddr',id,'Copy')}</div>`:''}<div class="grid2"><div class="field"><label for="s_courier">Courier</label><input id="s_courier" list="couriers" placeholder="DTDC"><datalist id="couriers">${['DTDC','India Post','Delhivery','Blue Dart','Professional Courier','ST Courier','Trackon'].map(x=>`<option>${x}</option>`).join('')}</datalist></div><div class="field"><label for="s_track">Tracking number</label><input id="s_track" autocapitalize="characters"></div></div><div class="field"><label for="s_url">Tracking link (optional)</label><input id="s_url" placeholder="https://…" inputmode="url"></div><label class="switch"><input type="checkbox" id="s_tell" checked><span>Tell the customer on WhatsApp</span></label><p class="muted small">If you send the tracking details in the chat yourself, this order is marked shipped by itself.</p>`,`<button class="btn" data-act="mclose">Close</button>${btn('shipgo',id,'Mark shipped','primary')}`); }
function customerModal(phone){ const c=customers().find(x=>x.phone===phone); if(!c) return; modal(c.name||nicePhone(phone),`<div class="muted small">${esc(nicePhone(phone))} · ${plural(c.orders.length,'order')} · ${money(c.spent)} paid</div>${c.orders.map(o=>`<button class="work" style="width:100%;background:none;border-width:0 0 1px;text-align:left" data-act="order" data-v="${o.order_row_id}"><span class="grow"><b>${day(o.placed_at)} · ${esc(o.order_no)}</b><span class="q" style="display:block">${esc(o.items)}</span></span><span class="tag gray">${STAGES.find(s=>s[0]===o.stage)?.[1]||''}</span></button>`).join('')}`,`${pageOn('orders')?btn('neworder',phone,'New order'):''}${btn('chat',phone,'Open chat','primary')}`); }
async function orderAct(b,id,action,extra,msg){
  if(b) b.disabled=true;
  try{ const d=await post('order',{id:Number(id),action,...extra}); closeModal(); toast(msg+(d.told==='whatsapp'?' · customer told on WhatsApp':d.told==='template'?' · template sent':''),'ok'); await load(); }
  catch(e){ toast(e.message,'err'); if(b) b.disabled=false; }
}

/* ═════════ Wiring ═════════ */
const ACT={
  reload:()=>location.reload(), logout:()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; },
  period:v=>{ period=v; localStorage.setItem('fmcg_period',v); render(); }, seg:v=>{ custSeg=v; render(); }, chat:openChat, cust:customerModal, mclose:closeModal,
  done:async(v,b)=>{ b.disabled=true; try{ await post('done',{phone:v}); const c=store.chats.find(x=>x.phone===v); if(c) c.needs_at=null; render(); }catch(e){ toast(e.message,'err'); b.disabled=false; } },
  mstage:setStage, copyaddr:v=>{ navigator.clipboard?.writeText(addr(ord(v))).then(()=>toast('Address copied','ok'),()=>toast('Could not copy','err')); },
  order:orderModal, verify:verifyModal, ship:shipModal, openrow:v=>{ closeModal(); go('orders',{data:{order:Number(v)}}); }, neworder:v=>{ const c=customers().find(x=>x.phone===v); closeModal(); go('orders',{action:'new',data:{name:c?.name,phone:v}}); },
  payok:(v,b)=>orderAct(b,v,'pay_ok',{},'Payment received'), paybad:(v,b)=>orderAct(b,v,'pay_bad',{},'Back to “Order Placed”'), sendqr:(v,b)=>orderAct(b,v,'send_qr',{},'QR sent'), cod:(v,b)=>orderAct(b,v,'cod',{},'Cash on Delivery'),
  shipgo:(v,b)=>orderAct(b,v,'ship',{courier:$('s_courier').value,tracking:$('s_track').value,url:$('s_url').value,tell:$('s_tell').checked},'Marked shipped'),
  delivered:(v,b)=>orderAct(b,v,'delivered',{},'Delivered'), cancel:(v,b)=>{ if(confirm('Cancel this order? Its stock goes back on the shelf.')) orderAct(b,v,'cancel',{},'Order cancelled'); },
  save:(v,b)=>saveSettings(b), qr:()=>$('qrFile').click(), qrdel:async(v,b)=>{ if(!confirm('Remove the QR? Customers will only get the UPI ID.')) return; b.disabled=true; try{ const d=await post('config',{config:{},remove_qr:true}); keepDraft(d.config,['qr_key']); }catch(e){ toast(e.message,'err'); b.disabled=false; } },
  mktpl:async(v,b)=>{ b.disabled=true; try{ const d=await post('template',{kind:v,lang:draft.lang}); keepDraft(d.config,['tpl']); toast(d.status==='EXISTS'?'This template already exists — chosen':'Sent to WhatsApp for approval','ok'); tpls=null; loadTpls(); }catch(e){ toast('Template not created: '+e.message,'err'); b.disabled=false; } },
  skin:()=>window.LVSkins&&LVSkins.open({current:String(clientRecord?.custom_dashboard||SKIN),canChange:seesAll(),token:sessionToken,onSaved:(skin,pg)=>{ clientRecord.custom_dashboard=skin; if(pg&&!/fmcg\.html$/.test(pg)) setTimeout(()=>location.replace(pg),400); }}),
};
function wire(){
  document.addEventListener('click',ev=>{
    if(ev.target.matches('[data-bg]')) return closeModal();
    const a=ev.target.closest('[data-act]'); if(a){ ACT[a.dataset.act]?.(a.dataset.v,a); return; }
    const k=phone()&&!ev.target.closest('a')&&ev.target.closest('[data-card],[data-cardchat]'); if(k) return k.dataset.card?orderModal(k.dataset.card):openChat(k.dataset.cardchat);
    const p=ev.target.closest('[data-page]'); if(!p) return;
    if(p.dataset.page===page&&p.closest('#bottomNav')){ // the tab you are on: back to the top (or to the chat list), and the newest data
      if(page==='inbox'&&_thread) tell('chats',{source:'lv-dashboard',close:true}); else if(!MODULES[page]){ $('content').scrollTo({top:0,behavior:'smooth'}); refresh(); } return; }
    go(p.dataset.page);
  });
  $('page-settings').addEventListener('input',ev=>readForm(ev.target));
  $('page-settings').addEventListener('change',ev=>{ if(ev.target.id==='qrFile') uploadQr(ev.target.files[0]); });
  $('btnNewOrder').onclick=()=>go('orders',{action:'new'});
  $('btnMore').onclick=openMore; $('moreClose').onclick=()=>$('moreSheet').classList.add('hidden');
  $('moreSheet').addEventListener('click',ev=>{ if(ev.target.id==='moreSheet') $('moreSheet').classList.add('hidden'); });
  $('btnSearchMob').onclick=()=>{ $('searchBox').classList.toggle('open'); $('q').focus(); };
  $('q').oninput=()=>{ q=low($('q').value); if(q&&!['board','customers','stock'].includes(page)) go('board'); else render(); };
  $('btnMenu').onclick=()=>{ _pin=$('app').classList.contains('mini')?'open':'mini'; localStorage.setItem('fmcg_menu_pin',_pin); setMenu(); };
  const side=document.querySelector('aside'); let pt; side.onmouseenter=()=>{ if($('app').classList.contains('mini')) pt=setTimeout(()=>side.classList.add('peek'),150); }; side.onmouseleave=()=>{ clearTimeout(pt); side.classList.remove('peek'); };
  document.addEventListener('keydown',ev=>{ if(ev.key==='Escape') closeModal(); });
  window.addEventListener('beforeunload',ev=>{ if(page==='settings'&&dirty()){ ev.preventDefault(); ev.returnValue=''; } });
  window.addEventListener('message',onFrame); window.addEventListener('popstate',onBack); swipeBoard($('page-board'));
  matchMedia('(max-width:900px)').addEventListener('change',()=>{ if(page==='board') render(); });
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) refresh(); else if(_updReady&&!busy()&&!MODULES[page]) location.reload(); });
  if('serviceWorker' in navigator&&location.protocol!=='file:'){ navigator.serviceWorker.register('sw.js').catch(()=>{}); navigator.serviceWorker.addEventListener('message',e=>{ if(e.data?.type==='lv-update'&&(!e.data.page||e.data.page==='/fmcg.html')) _updReady=true; }); }
}
boot();
