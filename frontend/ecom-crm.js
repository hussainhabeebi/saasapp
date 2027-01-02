/* ── ECOM CRM (ecom-crm.html) ─────────────────────────────────────────────────────────────────────
   The store skin: a separate dashboard for a client whose custom dashboard is 'ecom-crm'. Accounts on
   any other skin never load this page.

   Existing pages, opened inside it as they are: the Inbox (chats.html, commerce skin), Orders,
   Products, Forms, WhatsApp Shop, Store settings and Order flow (ecom.html), Campaigns, Accounting,
   General Settings. The WhatsApp chat flow is not involved.
   Its own pages: Dashboard, Customers, Power Dial (ecom-crm-dial.js), Order pipeline, Reorder reminders,
   Money, Settings. The Inbox gets a WhatsApp-style message menu from ecom-crm-inbox.js. They read
   GET /ecom-crm/data (cloudflare-worker/ecom-crm.js): the Ecom orders plus what the store records here
   — paid / COD collected, costs, returns, customer notes. Each order comes with its money already
   worked out by the Worker (order.money), so this page and the books agree. ── */

const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
const NC=WORKER+'/nocodb';
const LEADS_TABLE='mvg6rcw0ia5qqrx';
const FULL_ROLES=['admin','general_manager'];
const SKIN='ecom-crm';

/* ═════════ State ═════════ */
let sessionToken=localStorage.getItem('lv_session')||'';
let myEmail=(localStorage.getItem('lv_me_email')||'').toLowerCase();
let clientId='', clientRecord=null;
let store=null;             // GET /ecom-crm/data
let leads=[], babies=[];
let custs=[], custBy=new Map();
let page='dashboard', q='', seg='all', shown=60, moneyTab='orders', orderFilter='all';
let period=localStorage.getItem('ecrm_period')||'month';
let dr=null;                // open customer {key, dirty, tags}
let _wired=false, _updReady=false, _loading=false;

/* ═════════ Helpers ═════════ */
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const low=v=>String(v??'').trim().toLowerCase();
const yes=v=>low(v)==='yes';
const parseJSON=(v,fb)=>{ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x==null?fb:x; }catch(e){ return fb; } };
const num=v=>Number(v)||0;
const r2=n=>Math.round(num(n)*100)/100;
const phoneKey=p=>{ const d=String(p||'').replace(/\D/g,''); return d.length>10?d.slice(-10):d; };
function localDay(d){ const x=new Date(d); return isNaN(x)?'':`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; }
const today=()=>localDay(new Date());
function addDays(day,n){ const d=new Date(day+'T12:00:00'); d.setDate(d.getDate()+n); return localDay(d); }
function parseDate(v){ if(!v) return null; const s=String(v).trim(); if(/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s+'T12:00:00'); const d=new Date(/^\d{4}-\d{2}-\d{2} \d/.test(s)?s.replace(' ','T')+(/[zZ+]/.test(s.slice(10))?'':'Z'):s); return isNaN(d)?null:d; }
const dayOf=v=>{ const d=parseDate(v); return d?localDay(d):''; };
const orderDay=o=>o._day||(o._day=dayOf(o.order_date)||dayOf(o.CreatedAt));
function fmtDate(v){ const d=parseDate(v); return d?d.toLocaleDateString('en-GB',{day:'numeric',month:'short',...(d.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{})}):'—'; }
const daysSince=day=>day?Math.round((new Date(today()+'T12:00:00')-new Date(day+'T12:00:00'))/864e5):null;
function currency(){ // what most orders are in, else the account's
  if(store?._cur) return store._cur;
  const n={}; (store?.orders||[]).forEach(o=>{ const c=String(o.currency||'').toUpperCase(); if(c) n[c]=(n[c]||0)+1; });
  const c=Object.entries(n).sort((a,b)=>b[1]-a[1])[0]?.[0]||String(clientRecord?.deal_currency||'INR').toUpperCase();
  if(store) store._cur=c; return c;
}
const curOf=o=>String(o.currency||'').toUpperCase()||currency();
function money(n,c=currency()){ n=num(n); try{ return new Intl.NumberFormat(c==='INR'?'en-IN':'en-US',{style:'currency',currency:c,maximumFractionDigits:Number.isInteger(r2(n))?0:2,minimumFractionDigits:0}).format(r2(n)); }catch(e){ return c+' '+r2(n).toLocaleString(); } }
const initials=n=>String(n||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase()||'?';
const plural=(n,w)=>`${n} ${w}${n===1?'':'s'}`;
function toast(msg,kind){ const t=document.createElement('div'); t.className='toast'+(kind?' '+kind:''); t.textContent=msg; $('toasts').appendChild(t); setTimeout(()=>t.remove(),kind==='err'?6000:3200); }
function authH(extra){ return {'Authorization':'Bearer '+sessionToken,...(extra||{})}; }
async function api(url,opts={}){
  const r=await fetch(url,{...opts,headers:authH(opts.body?{'Content-Type':'application/json'}:{})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(d.error||d.message||('HTTP '+r.status)),{status:r.status});
  return d;
}
const post=(p,b)=>api(WORKER+'/ecom-crm/'+p,{method:'POST',body:JSON.stringify(b)});
// Save, then read the store again so every figure on screen follows.
async function save(btn,p,b,msg){
  if(btn) btn.disabled=true;
  try{ const d=await post(p,b); await loadStore(); toast(typeof msg==='function'?msg(d):msg||'Saved','ok'); return d; }
  catch(e){ toast('Not saved: '+e.message,'err'); return null; }
  finally{ if(btn) btn.disabled=false; }
}

/* ── Device copy: opens at once, then refreshes ── */
function idb(){ return new Promise((res,rej)=>{ try{ const r=indexedDB.open('lv-ecrm',1); r.onupgradeneeded=()=>r.result.createObjectStore('kv'); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }catch(e){ rej(e); } }); }
async function idbGet(k){ try{ const db=await idb(); return await new Promise(res=>{ const x=db.transaction('kv').objectStore('kv').get(k); x.onsuccess=()=>res(x.result||null); x.onerror=()=>res(null); }); }catch(e){ return null; } }
async function idbSet(k,v){ try{ const db=await idb(); db.transaction('kv','readwrite').objectStore('kv').put(v,k); }catch(e){} }
const snapKey=(cid,email)=>`snap_${cid}_${low(email)}`;
const saveSnap=()=>{ if(clientId&&store) idbSet(snapKey(clientId,myEmail),{client:clientRecord,store,leads,babies}); };

/* ── Team and access ── */
const isOwner=()=>!!myEmail&&myEmail===low(clientRecord?.authentik_email);
const perms=()=>parseJSON(clientRecord?.team_permissions,{})||{};
const seesAll=()=>isOwner()||FULL_ROLES.includes(perms()[myEmail]?.role);
function staffName(e){ e=low(e); if(!e) return 'Unassigned'; if(e===low(clientRecord?.authentik_email)) return 'Owner'; const n=parseJSON(clientRecord?.team_names,{})||{}; const k=Object.keys(n).find(x=>low(x)===e); return (k&&n[k])||e.split('@')[0]; }
const babyStore=()=>['baby_care','four_l'].includes(low(parseJSON(clientRecord?.bot_config,{})?.ecom_communication_style));

/* ═════════ Boot ═════════ */
async function boot(){
  if(!sessionToken){ location.replace('dashboard.html'); return; }
  const cid=localStorage.getItem('lv_cid')||'';
  const snap=cid?await idbGet(snapKey(cid,myEmail)):null;
  if(snap?.client&&snap.store){ clientId=cid; clientRecord=snap.client; store=snap.store; leads=snap.leads||[]; babies=snap.babies||[]; build(); showApp(); EcrmDial.restore(); }
  let me;
  try{ const r=await fetch(`${WORKER}/session/me`,{headers:authH()}); me=await r.json().catch(()=>({})); if(!r.ok||!me.client_id) throw Object.assign(new Error('session'),{session:r.status===401||r.status===403||r.ok}); }
  catch(e){
    if(snap&&!e.session){ banner('📴 Offline — showing the copy saved on this device.'); window.addEventListener('online',()=>location.reload(),{once:true}); return; }
    location.replace('dashboard.html'); return;
  }
  if(String(me.client_id)!==String(cid)){ store=null; leads=[]; babies=[]; build(); }
  clientId=String(me.client_id); clientRecord=me.client||{};
  localStorage.setItem('lv_cid',clientId);
  if(me.session_token&&!window.LV_IMPERSONATING){ sessionToken=me.session_token; localStorage.setItem('lv_session',sessionToken); }
  if(me.email){ myEmail=low(me.email); localStorage.setItem('lv_me_email',myEmail); }
  if(leaveSkin()) return;
  showApp();
  await loadStore({first:true});
  loadLeads().then(l=>{ leads=l; build(); render(); saveSnap(); EcrmDial.restore(); }).catch(()=>{});
  loadBabies().then(b=>{ babies=b; build(); render(); saveSnap(); }).catch(()=>{});
  setInterval(()=>{ if(!document.hidden) refresh(); },120000);
}
// Another skin was picked for the account: go there. ?skin=preview stays.
function leaveSkin(){
  if(new URLSearchParams(location.search).get('skin')==='preview'||String(clientRecord?.custom_dashboard||'').trim()===SKIN) return false;
  location.replace('dashboard.html'); return true;
}
async function loadStore({first}={}){
  try{ store=await api(WORKER+'/ecom-crm/data'); build(); banner(''); saveSnap(); }
  catch(e){ if(e.status===401){ location.replace('dashboard.html'); return; } if(first||!store) banner('Could not load the store: '+esc(e.message)+'. <button class="btn sm" data-act="reload">Try again</button>'); }
  render();
}
async function refresh(){
  if(_loading||busy()) return; _loading=true;
  try{ await loadStore(); leads=await loadLeads(); build(); render(); saveSnap(); }catch(e){} finally{ _loading=false; }
}
// Never redraw under someone who is typing or has a window open.
const busy=()=>!!_drag||EcrmDial.isOpen()||!!$('modalRoot').innerHTML||!!dr||page==='settings'||/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&!!document.activeElement.closest('#content');
const LEAD_FIELDS=['Id','Name','Phone','Owner','SharedWith','InboxId','Date','CreatedAt','LastMsgAt','LastCustomerMsgAt','Stage','Score','CallLog','Tags','ReminderDate'];
let _leadCols=null;
async function loadLeads(){
  if(!_leadCols){ const m=await api(`${NC}/api/v2/meta/tables/${LEADS_TABLE}`); _leadCols=new Set((m.columns||[]).map(c=>c.title)); }
  const out=[];
  for(let pg=0;pg<12;pg++){
    const qs=new URLSearchParams({where:`(ClientId,eq,${clientId})`,limit:'1000',offset:String(pg*1000),sort:'-Id',fields:LEAD_FIELDS.filter(f=>_leadCols.has(f)).join(',')});
    const list=(await api(`${NC}/api/v2/tables/${LEADS_TABLE}/records?${qs}`)).list||[];
    out.push(...list); if(list.length<1000) break;
  }
  return seesAll()?out:out.filter(l=>low(l.Owner)===myEmail||low(l.SharedWith).split(/[,\s]+/).includes(myEmail));
}
async function loadBabies(){
  if(!babyStore()) return [];
  const out=[]; let cur='';
  for(let i=0;i<30;i++){ const d=await api(`${WORKER}/ecom-crm/babies${cur?'?cursor='+encodeURIComponent(cur):''}`); out.push(...(d.babies||[])); cur=d.cursor; if(!cur) break; }
  return out;
}

/* ═════════ Customers, built from orders + chats ═════════ */
const LIVE=o=>!['draft','cancelled'].includes(o.money.state);
function bornFrom(b){ // the bot stores the age and the day it was said
  if(b?.born) return b.born;
  const m=Number(b?.ageMonths); if(!b||b.ageMonths==null||!Number.isFinite(m)) return '';
  return addDays(b.age_at||today(),-Math.round(m*30.4));
}
const ageMonths=born=>born?daysSince(born)/30.4:null;
function ageText(born){ const m=ageMonths(born); if(m==null) return ''; if(m<0) return 'due '+fmtDate(born); if(m<1) return plural(Math.max(0,daysSince(born)),'day')+' old'; if(m<24) return plural(Math.floor(m),'month')+' old'; return plural(Math.floor(m/12),'year')+' old'; }
const SIZES=[[0,3,'0–3 months'],[3,6,'3–6 months'],[6,9,'6–9 months'],[9,12,'9–12 months'],[12,18,'12–18 months'],[18,24,'18–24 months'],[24,36,'2–3 years'],[36,48,'3–4 years'],[48,60,'4–5 years'],[60,72,'5–6 years']];
const sizeOf=m=>m==null?-1:m<0?-1:SIZES.findIndex(s=>m>=s[0]&&m<s[1]);
const settings=()=>({vip_spend:5000,inactive_days:60,...(store?.config||{})});
function build(){
  custBy=new Map();
  const get=(phone,name)=>{ const key=phoneKey(phone); if(!key) return null; let c=custBy.get(key); if(!c){ c={key,phone:String(phone),name:'',orders:[],lead:null,rec:null,bot:null}; custBy.set(key,c); } if(!c.name&&name) c.name=String(name).trim(); return c; };
  const orders=[...(store?.orders||[])].sort((a,b)=>orderDay(a)<orderDay(b)?1:orderDay(a)>orderDay(b)?-1:b.Id-a.Id);
  if(store) store.orders=orders;
  for(const o of orders) get(o.customer_phone,o.customer_name)?.orders.push(o);
  for(const l of leads){ if(String(l.Phone||'').startsWith('ig:')) continue; const c=get(l.Phone,l.Name); if(c&&!c.lead) c.lead=l; }
  for(const r of store?.customers||[]){ const c=custBy.get(r.phone_key); if(c) c.rec=r; }
  for(const b of babies){ const c=custBy.get(b.phone_key); if(c) c.bot=b; }
  const s=settings();
  for(const c of custBy.values()){
    const live=c.orders.filter(LIVE), mine=live.filter(o=>curOf(o)===currency());
    c.live=live; c.count=live.filter(o=>o.money.state!=='returned').length;
    c.spend=r2(mine.reduce((t,o)=>t+o.money.net,0));
    c.last=live[0]?orderDay(live[0]):''; c.lastMsg=dayOf(c.lead?.LastCustomerMsgAt||c.lead?.LastMsgAt);
    const rb=c.rec?.baby; c.baby=rb?{name:rb.name,born:rb.born,gender:rb.gender,occasion:rb.occasion,by:'staff'}:c.bot?{name:c.bot.babyName||'',born:bornFrom(c.bot),gender:cap(c.bot.gender),occasion:c.bot.occasion||'',by:'chat'}:null;
    c.refused=c.orders.some(o=>o.money.return_kind==='refused');
    c.draft=c.orders.find(o=>low(o.status)==='draft')||null;
    c.segs=new Set([c.count>1?'repeat':c.count===1?'new':'nobuy']);
    if(c.count&&c.spend>=s.vip_spend&&s.vip_spend>0) c.segs.add('vip');
    if(c.count&&daysSince(c.last)>=s.inactive_days) c.segs.add('inactive');
    if(c.refused) c.segs.add('refused');
    if(c.draft&&(!c.last||orderDay(c.draft)>=c.last)) c.segs.add('draft');
    if(c.rec?.next_at) c.segs.add('todo');
  }
  custs=[...custBy.values()].sort((a,b)=>{ const x=a.last>a.lastMsg?a.last:a.lastMsg, y=b.last>b.lastMsg?b.last:b.lastMsg; return x<y?1:x>y?-1:0; });
}
function cap(s){ s=String(s||''); return s?s[0].toUpperCase()+s.slice(1).toLowerCase():''; }
const nameOf=c=>c.name||c.phone||'Customer';

/* ═════════ Periods ═════════ */
const PERIODS=[['today','Today'],['7','7 days'],['month','This month'],['30','30 days'],['90','90 days']];
function range(k=period){ const t=today(); return k==='today'?[t,t]:k==='month'?[t.slice(0,8)+'01',t]:[addDays(t,1-Number(k)),t]; }
const within=(d,[a,b])=>!!d&&d>=a&&d<=b;
const periodSeg=()=>`<div class="seg">${PERIODS.map(([k,l])=>`<button data-act="period" data-v="${k}" class="${period===k?'active':''}">${l}</button>`).join('')}</div>`;
const inCur=o=>curOf(o)===currency();
const STOCK_CAT='Stock purchase';
// Stock is counted as each item's cost when it sells; courier / packing bills only where no per-order
// cost is set. So a cost never counts twice.
function figures(rg){
  const orders=(store?.orders||[]).filter(o=>LIVE(o)&&inCur(o)&&within(orderDay(o),rg));
  const sum=k=>r2(orders.reduce((t,o)=>t+num(o.money[k]),0));
  const f={orders, sales:sum('net'), refunds:sum('refund'), product:sum('product_cost'), ship:sum('ship_cost'), pack:sum('pack_cost'), fee:sum('fee'), gross:sum('profit')};
  const ex=(store?.expenses||[]).filter(e=>within(e.expense_date,rg)&&String(e.currency||currency()).toUpperCase()===currency());
  const total=l=>r2(l.reduce((t,e)=>t+num(e.amount),0));
  const twice=e=>e.category===STOCK_CAT||(e.category==='Courier'&&f.ship>0)||(e.category==='Packing'&&f.pack>0);
  f.expensesAll=total(ex); f.expenses=total(ex.filter(e=>!twice(e))); f.left=ex.filter(twice);
  f.ads=total(ex.filter(e=>/advert|meta ads/i.test(e.category||''))); f.profit=r2(f.gross-f.expenses);
  f.missing=orders.filter(o=>o.money.cost_missing?.length).length;
  return f;
}
const codDue=()=>(store?.orders||[]).filter(o=>o.money.state==='cod_due');
const sumTotal=l=>r2(l.filter(inCur).reduce((t,o)=>t+num(o.total),0));

/* ═════════ Pages ═════════ */
const TITLES={dashboard:'Dashboard',dial:'Power Dial',customers:'Customers',pipeline:'Order pipeline',reorder:'Reorder reminders',money:'Money',settings:'Store CRM settings'};
const ICONS={dashboard:'🏠',dial:'📞',customers:'👥',pipeline:'🗂️',reorder:'🔁',money:'💰',settings:'🛠️'};
const qsAuth=()=>`client=${encodeURIComponent(clientId)}&token=${encodeURIComponent(sessionToken)}&embed=1&fcframe=1`;
const shopify=c=>!!c.shopify_shop_domain;
// ec: — a tab of ecom.html (one shared frame, moved with 'ecom:goto'); src: — its own page.
const MODULES={
  inbox:     {label:'Inbox',            icon:'💬', src:()=>`chats.html?${qsAuth()}&skin=commerce`, frame:'chats', perm:'chats'},
  orders:    {label:'Orders',           icon:'🧾', ec:'orders'},
  forms:     {label:'Forms',            icon:'📋', ec:'forms'},
  products:  {label:'Products',         icon:'📦', ec:'products'},
  categories:{label:'Categories',       icon:'🏷️', ec:'categories'},
  washop:    {label:'WhatsApp Shop',    icon:'📲', ec:'washop'},
  campaigns: {label:'Campaigns',        icon:'📣', src:()=>'broadcast.html?embed=1&fcframe=1&view=campaigns', frame:'bc', ws:'campaigns', perm:'broadcast'},
  followups: {label:'Follow-ups',       icon:'⏰', src:()=>'broadcast.html?embed=1&fcframe=1&view=followups', frame:'bc', ws:'followups', perm:'broadcast'},
  offers:    {label:'Offers & coupons', icon:'🎁', ec:'promotions'},
  reviews:   {label:'Customer reviews', icon:'🌟', ec:'testimonials'},
  shoporders:{label:'Shopify orders',   icon:'🛒', ec:'shop-orders', on:shopify},
  shopstock: {label:'Shopify stock',    icon:'📊', ec:'shop-stock', on:shopify},
  shopify:   {label:'Shopify settings', icon:'🔌', ec:'shopify'},
  website:   {label:'Website Sync',     icon:'🌐', ec:'website'},
  accounting:{label:'Accounting',       icon:'📒', src:()=>`accounting.html?${qsAuth()}`, perm:'accounting', admin:true, on:c=>yes(c.accounting_enabled)||['business_intelligence','marketing_pro'].includes(String(c.plan_tier||'').trim())},
  storeset:  {label:'Store settings',   icon:'🛒', ec:'settings'},
  flow:      {label:'Order flow',       icon:'🔀', ec:'flow', on:()=>babyStore()},
  gensettings:{label:'General Settings',icon:'⚙️', src:o=>`dashboard.html?classic=1&setonly=1&page=${encodeURIComponent(o?.sub||'settings')}`, admin:true},
};
const NAV=[
  ['',['dashboard']],
  ['Sell',['inbox','dial','orders','pipeline','customers','reorder','forms']],
  ['Catalogue',['products','categories','washop']],
  ['Marketing',['campaigns','followups','offers','reviews']],
  ['Money',['money','accounting']],
  ['Shopify & website',['shoporders','shopstock','shopify','website']],
  ['Settings',['storeset','flow','gensettings','settings']],
];
function pageOn(p){
  const m=MODULES[p], own=isOwner()?null:perms()[myEmail]?.modules;
  if(p==='dial') return !Array.isArray(own)||own.includes('leads')||own.includes('ecommerce');
  if(!m) return !!TITLES[p]&&(!['money','settings'].includes(p)||seesAll());
  if(m.admin&&!seesAll()) return false;
  if(m.on&&!m.on(clientRecord||{})) return false;
  return !Array.isArray(own)||own.includes(m.perm||'ecommerce');
}
// The classic dashboard ("old view") and its pages that have no page here. Same people who already had
// the "Full dashboard" link: the owner and full-access roles.
const OLD_PAGES=[['home','🏠','Home'],['leads','👥','Leads list'],['tasks','✅','Tasks'],['reports','📈','Reports'],['team','📊','Team & calls']];
const labelOf=p=>MODULES[p]?.label||TITLES[p], iconOf=p=>MODULES[p]?.icon||ICONS[p];
const _shut=new Set(parseJSON(localStorage.getItem('ecrm_nav_shut'),['Shopify & website']));
function buildNav(){
  const groups=NAV.map(([g,l])=>[g,l.filter(pageOn)]).filter(([,l])=>l.length);
  $('sideNav').innerHTML=groups.map(([g,l])=>`${g?`<div class="grp ${_shut.has(g)?'shut':''}" data-grp="${esc(g)}">${esc(g)}</div>`:''}<div class="grp-b">${l.map(p=>`<button data-page="${p}" title="${esc(labelOf(p))}" class="${p===page?'active':''}"><span class="ic">${iconOf(p)}</span>${esc(labelOf(p))}${p==='reorder'?'<span class="cnt" id="cntReorder" data-z></span>':p==='dial'?'<span class="cnt hidden" id="cntDial"></span>':''}</button>`).join('')}</div>`).join('')+(seesAll()?`<div class="grp ${_shut.has('Old view')?'shut':''}" data-grp="Old view">Old view</div><div class="grp-b">${OLD_PAGES.map(([k,ic,l])=>`<button data-act="oldview" data-v="${k}" title="${l} (old view)"><span class="ic">${ic}</span>${l}</button>`).join('')}</div>`:'');
  $('moreBody').innerHTML=groups.map(([g,l])=>`${g?`<h5>${esc(g)}</h5>`:''}<div class="mgrid">${l.map(p=>`<button data-page="${p}"><span class="ic">${iconOf(p)}</span>${esc(labelOf(p))}</button>`).join('')}</div>`).join('')+(seesAll()?`<h5>Old view</h5><div class="mgrid">${OLD_PAGES.map(([k,ic,l])=>`<button data-act="oldview" data-v="${k}"><span class="ic">${ic}</span>${l}</button>`).join('')}</div>`:'');
  document.querySelectorAll('#bottomNav [data-page]').forEach(b=>b.classList.toggle('hidden',!pageOn(b.dataset.page)));
  $('btnNewOrder').classList.toggle('hidden',!pageOn('orders')); $('btnOldView').classList.toggle('hidden',!seesAll());
}
function applyBrand(){
  const c=clientRecord||{}, name=String(c.business_name||c.client_name||'Store').trim();
  const colour=/^#[0-9a-f]{6}$/i.test(c.brand_color||'')?c.brand_color:'';
  if(colour){ const n=parseInt(colour.slice(1),16), mix=(t,p)=>'#'+[n>>16&255,n>>8&255,n&255].map(v=>Math.round(v+(t-v)*p).toString(16).padStart(2,'0')).join(''), r=document.documentElement.style;
    r.setProperty('--accent',colour); r.setProperty('--accent-ink',mix(0,.25)); r.setProperty('--accent-soft',mix(255,.88)); document.querySelector('meta[name=theme-color]').content=colour; }
  const logo=String(c.brand_logo_url||c.logo_url||'').trim();
  const mark=/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="">`:`<div class="mark">${esc(initials(name))}</div>`;
  $('brand').innerHTML=`${mark}<div><div class="nm">${esc(name)}</div><div class="sub">Store CRM</div></div>`; $('mobBrand').innerHTML=mark;
  document.title=`${name} · Store CRM`;
  $('sideFoot').innerHTML=`<b>${esc(staffName(myEmail))}</b>${seesAll()?'<a href="dashboard.html?classic=1">Full dashboard</a>':''}<button data-act="logout">Sign out</button>`;
}
function showApp(){
  applyBrand(); buildNav();
  $('splash').classList.add('hidden'); $('app').classList.remove('hidden');
  if(_wired){ render(); return; }
  _wired=true; wire();
  const start=location.hash.slice(1); if(start&&(TITLES[start]||MODULES[start])) go(start); else { setMenu(); render(); }
}
let _pin=localStorage.getItem('ecrm_menu_pin')||'';
function setMenu(){ $('app').classList.toggle('mini',_pin==='mini'||(_pin!=='open'&&!!MODULES[page])); document.querySelector('aside').classList.remove('peek'); }
function go(p,opts={}){
  if(!pageOn(p)) p='dashboard';
  const was=page; page=p; const mod=MODULES[p];
  if(was==='gensettings'&&p!==was) refreshAccount();
  if(_stale||(MODULES[was]?.ec&&!mod)){ _stale=false; loadStore(); }          // an order or product may have changed there
  setMenu();
  $('content').classList.toggle('framed',!!mod);
  document.querySelectorAll('.page').forEach(s=>s.classList.toggle('active',s.id===(mod?'page-frame':'page-'+p)));
  document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p));
  $('pageTitle').textContent=labelOf(p); $('content').scrollTop=0; $('moreSheet').classList.add('hidden');
  if(mod) showModule(p,opts);
  try{ history.replaceState(null,'',location.pathname+location.search+(p==='dashboard'?'':'#'+p)); }catch(e){}
  render(); if(p==='dial') EcrmDial.entered();
}
async function refreshAccount(){
  try{ const d=await api(`${WORKER}/session/me`); if(String(d.client_id)!==clientId||!d.client) return; clientRecord=d.client; if(leaveSkin()) return; applyBrand(); buildNav(); build(); render(); saveSnap(); }catch(e){}
}
function banner(html){ $('loadBanner').innerHTML=html; $('loadBanner').classList.toggle('hidden',!html); }

/* ═════════ Existing pages inside the skin ═════════ */
const _frames={}, _ready={}, _pending={};
const frameKey=p=>MODULES[p].ec?'ecom':(MODULES[p].frame||p);
function ecomUrl(tab,o){ const u=new URLSearchParams({tab}); if(o.action) u.set('action',o.action);
  for(const [k,n] of [['order','order'],['status','ostatus'],['name','cname'],['phone','cphone'],['lead','clead'],['total','ctotal'],['currency','ccur']]) if(o.data?.[k]!=null&&o.data[k]!=='') u.set(n,o.data[k]);
  return `ecom.html?${qsAuth()}&shell=commerce&${u}`; }
function showModule(p,o={}){
  const m=MODULES[p], key=frameKey(p); let f=_frames[key];
  const fresh=!f;
  if(fresh){
    f=_frames[key]=document.createElement('iframe'); f.dataset.key=key; f.title=m.label; f.setAttribute('allow','clipboard-write; microphone; camera; geolocation');
    f.src=m.ec?ecomUrl(m.ec,o):m.src(o);
    f.onload=()=>{ if(key!=='chats') frameReady(key); else inboxMenu(f); };
    $('frames').appendChild(f);
  }
  Object.values(_frames).forEach(x=>x.classList.toggle('on',x===f));
  if(!fresh&&m.ec) tell('ecom',{type:'ecom:goto',tab:m.ec,action:o.action||'',data:o.data||null});
  if(!fresh&&m.ws) tell(key,{source:'lv-dash',type:'workspace',ws:m.ws});
  if(!fresh&&p==='gensettings'&&o.sub) tell(key,{type:'set:goto',page:o.sub});
  if(key==='chats'&&o.leadId) tell('chats',{source:'lv-dashboard',leadId:o.leadId});
}
// Copy / reply / select like WhatsApp, added to the Inbox opened here only (ecom-crm-inbox.js).
function inboxMenu(f){ try{ const doc=f.contentDocument; if(!doc?.body||doc.getElementById('ecrmInboxJs')) return; const s=doc.createElement('script'); s.id='ecrmInboxJs'; s.src='ecom-crm-inbox.js?v=1'; doc.body.appendChild(s); }catch(e){} }
function frameReady(key){ _ready[key]=true; const m=_pending[key]; delete _pending[key]; if(m) tell(key,m); }
function tell(key,msg){ const f=_frames[key]; if(!f) return; if(!_ready[key]){ _pending[key]=msg; return; } try{ f.contentWindow.postMessage(msg,location.protocol==='file:'?'*':location.origin); }catch(e){} }
function onFrame(e){
  if(location.protocol!=='file:'&&e.origin!==location.origin) return;
  if(!Object.values(_frames).some(f=>f.contentWindow===e.source)) return;
  const d=e.data||{};
  if(d.source==='lv-chats'){
    if(d.type==='ready') frameReady('chats');
    else if(d.type==='openLead'){ const l=leads.find(x=>String(x.Id)===String(d.leadId)); const c=l&&custBy.get(phoneKey(l.Phone)); c?openCustomer(c.key):toast('This customer is still loading — try again in a moment'); }
    else if(d.type==='openOrder') go('orders',{data:{order:d.orderId}});
    else if(d.type==='newOrder') go('orders',{action:'new',data:{name:d.name,phone:d.phone}});
    else if(d.type==='home') go('dashboard');
    else if(d.type==='menu') $('moreSheet').classList.remove('hidden');
    else if(d.type==='channels') go('gensettings',{sub:'channels'});
  }else if(d.source==='lv-ecom'){
    if(d.type==='ecom:chat') openChat(d.phone);
    else if(d.type==='ecom:order-confirmed') loadStore();
    else if(d.type==='ecom:tab'&&MODULES[page]?.ec){ const p=Object.keys(MODULES).find(k=>MODULES[k].ec===d.tab); if(d.tab==='home') go('dashboard'); else if(p&&p!==page&&pageOn(p)){ page=p; $('pageTitle').textContent=labelOf(p); document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===p)); } }
  }else if(d.type==='set:navigate'){
    const to={home:'dashboard',leads:'customers',chats:'inbox',broadcast:'campaigns',accounting:'accounting',ecommerce:'orders'}[d.page];
    if(to) go(to); else location.href='dashboard.html?classic=1&page='+encodeURIComponent(d.page||'home');
  }
}
// The customer's chat in the Inbox; WhatsApp itself when they have no chat here.
function openChat(phone){
  const c=custBy.get(phoneKey(phone));
  if(c?.lead&&pageOn('inbox')){ closeDrawer(true); go('inbox',{leadId:c.lead.Id}); return; }
  const d=String(phone||'').replace(/\D/g,''); if(d) window.open('https://wa.me/'+d,'_blank','noopener');
}

/* ═════════ Render ═════════ */
function render(){
  if(!store){ if(!MODULES[page]&&page!=='settings') $('page-'+page).innerHTML=$('loadBanner').innerHTML?'':'<div class="skel" style="height:110px"></div><div class="skel" style="height:260px"></div>'; return; }
  const n=reminders().filter(r=>r.due).length, el=$('cntReorder'); if(el){ el.textContent=n; el.toggleAttribute('data-z',!n); el.classList.toggle('hidden',!n); }
  const nd=EcrmDial.count(), ed=$('cntDial'); if(ed){ ed.textContent=nd; ed.classList.toggle('hidden',!nd); }
  if(page==='dial') EcrmDial.render(); else if(page==='dashboard') renderDashboard(); else if(page==='customers') renderCustomers(); else if(page==='pipeline') renderPipeline();
  else if(page==='reorder') renderReorder(); else if(page==='money') renderMoney(); else if(page==='settings') renderSettings();
}
const kpi=(ic,l,v,s,act,cls='')=>`<button class="kpi ${cls} ${act?'':'plain'}" ${act||''}><div class="ic" style="${cls?'':'background:var(--accent-soft)'}">${ic}</div><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></button>`;
const bars=(list,fmt=v=>v)=>{ const max=Math.max(1,...list.map(x=>x[1])); return list.length?`<div class="bars wide">${list.map(([l,v,s])=>`<div class="bar" title="${esc(l)}: ${esc(fmt(v))}"><span>${esc(l)}</span><span class="track"><span class="fill" style="display:block;width:${Math.round(Math.max(0,v)/max*100)}%"></span></span><span class="num">${esc(fmt(v))}${s?` <span class="muted small">${esc(s)}</span>`:''}</span></div>`).join('')}</div>`:'<p class="muted small">Nothing in this period yet.</p>'; };
const card=(h,b,extra='')=>`<div class="card"><div class="card-h"><h3>${h}</h3>${extra}</div>${b}</div>`;
// Same reading of an order line as the Worker (ecrmItems): "2x Name (Pink) | note".
function lineItems(o){
  const li=parseJSON(o.line_items_json,null);
  if(Array.isArray(li)&&li.length) return li.map(x=>({name:String(x.title||x.name||'').trim(),qty:Math.max(1,num(x.quantity)||1)})).filter(x=>x.name);
  return String(o.items||'').split(/\n|;|,(?=\s*\d+\s*[x×]\s)/i).map(s=>s.split('|')[0].trim()).filter(Boolean).map(h=>{ let m;
    if((m=h.match(/^(\d+)\s*[x×]\s+(.+)$/i))) return {name:m[2].trim(),qty:Number(m[1])||1};
    if((m=h.match(/^(.+?)\s*[x×]\s*(\d+)$/i))) return {name:m[1].trim(),qty:Number(m[2])||1};
    return {name:h,qty:1}; });
}
const productFor=name=>{ const n=low(name); let best=null; for(const p of store.products){ const x=low(p.name); if(!x) continue; if(x===n) return p; if(x.length>=4&&n.includes(x)&&(!best||x.length>low(best.name).length)) best=p; } return best; };
const topOf=(map,n=6)=>Object.entries(map).sort((a,b)=>b[1]-a[1]).slice(0,n);

function renderDashboard(){
  const rg=range(), f=figures(rg), full=seesAll(), t=today();
  const h=new Date().getHours(), all=store.orders;
  const st=s=>all.filter(o=>s.includes(low(o.status)));
  const due=codDue(), rem=reminders().filter(r=>r.due), unpaid=all.filter(o=>o.money.state==='unpaid');
  const len=daysSince(rg[0])+1, prev=figures([addDays(rg[0],-len),addDays(rg[0],-1)]);
  const delta=prev.sales?Math.round((f.sales-prev.sales)*100/prev.sales):null;
  const newLeads=leads.filter(l=>within(dayOf(l.Date||l.CreatedAt),rg)).length;
  const buyers=new Set(f.orders.map(o=>phoneKey(o.customer_phone)).filter(Boolean));
  const repeat=[...buyers].filter(k=>(custBy.get(k)?.count||0)>1).length;
  const items={}, age={}, fabric={};
  for(const o of f.orders) for(const it of lineItems(o)){ const p=productFor(it.name); items[p?.name||it.name]=(items[p?.name||it.name]||0)+it.qty; if(p?.age_group) age[p.age_group]=(age[p.age_group]||0)+it.qty; if(p?.fabric_type) fabric[p.fabric_type]=(fabric[p.fabric_type]||0)+it.qty; }
  const occ={}; for(const k of buyers){ const o=custBy.get(k)?.baby?.occasion; if(o) occ[cap(o)]=(occ[cap(o)]||0)+1; }
  const staff={}; for(const o of f.orders){ const took=String(o.taken_by||'').includes('@'), by=took?o.taken_by:o.assigned_to; const who=by?((took?o.taken_by_name:o.assigned_to_name)||staffName(by)):'Shop / not assigned'; (staff[who]=staff[who]||{n:0,v:0}).n++; staff[who].v=r2(staff[who].v+o.money.net); }
  const last=Array.from({length:14},(_,i)=>addDays(t,i-13)), perDay=last.map(d=>all.filter(o=>LIVE(o)&&inCur(o)&&orderDay(o)===d).reduce((s,o)=>s+o.money.net,0)), mx=Math.max(1,...perDay);
  const lowStock=store.products.filter(p=>low(p.status)!=='inactive'&&p.stock!==null&&p.stock!==''&&num(p.stock)<=3);
  const todo=(ic,l,n,act)=>`<button class="todo" ${act}><span>${ic}</span><span>${l}</span><span class="n">${n}</span></button>`;
  const other=all.filter(o=>LIVE(o)&&!inCur(o)&&within(orderDay(o),rg)).length;
  $('page-dashboard').innerHTML=`
    <div class="toolbar"><div><div style="font:700 20px var(--disp)">${h<12?'Good morning':h<17?'Good afternoon':'Good evening'}</div><div class="muted small">${new Date().toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long'})}</div></div><div class="grow"></div>${periodSeg()}</div>
    <div class="kpis">
      ${kpi('🛍️','Sales',money(f.sales),delta==null?plural(f.orders.length,'order'):`${plural(f.orders.length,'order')} · <b>${delta>=0?'▲':'▼'} ${Math.abs(delta)}%</b> vs before`,'data-page="orders"','hero')}
      ${full?kpi('💰','Profit (estimate)',`<span class="${f.profit<0?'neg':''}">${money(f.profit)}</span>`,f.missing?`${plural(f.missing,'order')} without a product cost`:'after costs and expenses','data-page="money"'):''}
      ${full?kpi('🚚','COD to collect',money(sumTotal(due)),`${plural(due.length,'delivered order')}`,'data-act="cod"'):''}
      ${kpi('🧾','Average order',money(f.orders.length?f.sales/f.orders.length:0),`${buyers.size?Math.round(repeat*100/buyers.size):0}% repeat buyers`)}
      ${full?kpi('📣','Ad spend',money(f.ads),f.ads?`sales are ${(f.sales/f.ads).toFixed(1)}× this`:'from your expenses','data-act="mtab" data-v="expenses"'):''}
      ${kpi('↩️','Refunded',money(f.refunds),plural(f.orders.filter(o=>o.money.state==='returned').length,'return'))}
    </div>
    ${other?`<p class="muted small">${plural(other,'order')} in another currency ${other===1?'is':'are'} not in these totals.</p>`:''}
    <div class="row">
      ${card('✅ To do now',todo('📝','Draft orders to confirm',st(['draft']).length,'data-act="orders" data-v="draft"')+todo('🆕','New orders to accept',st(['pending','received']).length,'data-act="orders" data-v="pending"')+todo('📦','Being packed',st(['processing']).length,'data-act="orders" data-v="processing"')+todo('🚚','On the way',st(['shipped']).length,'data-act="orders" data-v="shipped"')+todo('💳','Waiting for payment',unpaid.length,full?'data-act="ofilter" data-v="unpaid"':'data-page="orders"')+todo('🔁','Customers to contact again',rem.length,'data-page="reorder"')+(pageOn('dial')?todo('📞','Customers to call back',EcrmDial.count(),'data-page="dial"'):'')+(lowStock.length?todo('⚠️','Products low on stock',lowStock.length,'data-page="products"'):''))}
      ${card('📈 Sales, last 14 days',`<div class="days">${last.map((d,i)=>`<div title="${esc(fmtDate(d)+': '+money(perDay[i]))}"><i style="height:${Math.round(perDay[i]/mx*120)}px"></i>${Number(d.slice(8))}</div>`).join('')}</div>`,`<span class="sub">${money(perDay.reduce((a,b)=>a+b,0))}</span>`)}
    </div>
    <div class="row">
      ${card('💬 From chat to delivery',bars([['New chats',newLeads],['Orders',f.orders.length],['Shipped',f.orders.filter(o=>['shipped','delivered'].includes(low(o.status))).length],['Delivered',f.orders.filter(o=>low(o.status)==='delivered').length]]))}
      ${card('🏆 Best sellers',bars(topOf(items),v=>v+' sold'))}
    </div>
    ${babyStore()?`<div class="row">${card('👶 Ages selling most',bars(topOf(age),v=>v+' sold'))}${card('🧵 Fabric',bars(topOf(fabric),v=>v+' sold'))}${card('🎉 Occasions',bars(topOf(occ)))}</div>`:''}
    <div class="row">${card('👩‍💼 Staff',bars(Object.entries(staff).sort((a,b)=>b[1].v-a[1].v).map(([n,x])=>[n,x.v,plural(x.n,'order')]),v=>money(v)))}
    ${card('🧾 Latest orders',all.slice(0,6).map(ordRow).join('')||'<p class="muted small">No orders yet.</p>','<button class="btn sm" data-page="orders">All orders</button>')}</div>`;
}
const STATE={draft:['gray','Draft'],cancelled:['gray','Cancelled'],returned:['red','Returned'],paid:['green','Paid'],cod_due:['amber','COD to collect'],cod_open:['blue','COD'],unpaid:['amber','Not paid']};
const stateTag=o=>{ const s=o.money.return_kind==='refused'?['red','Refused']:STATE[o.money.state]||STATE.unpaid; return `<span class="tag ${s[0]}">${s[1]}</span>`; };
const statusTag=o=>{ const s=low(o.status); return `<span class="tag ${({draft:'gray',shipped:'blue',delivered:'green',cancelled:'red',processing:'violet'})[s]||'amber'}">${esc(cap(s)||'New')}</span>`; };
const ordRow=o=>`<button class="todo" data-act="order" data-v="${o.Id}"><span style="min-width:0"><b>${esc(o.customer_name||o.customer_phone||'Customer')}</b><br><span class="muted small">${esc(o.order_id||'#'+o.Id)} · ${fmtDate(orderDay(o))}</span></span><span style="margin-left:auto;text-align:right"><b>${money(o.total,curOf(o))}</b><br>${statusTag(o)}</span></button>`;

/* ── Customers ── */
const SEGS=[['all','Everyone'],['new','First order'],['repeat','Repeat'],['vip','VIP'],['inactive','Gone quiet'],['draft','Unfinished order'],['refused','Refused COD'],['nobuy','Chatted, not bought'],['todo','Follow-up set']];
const SEG_TAG={new:['blue','First order'],repeat:['green','Repeat'],vip:['violet','VIP'],inactive:['amber','Gone quiet'],refused:['red','Refused COD'],draft:['gray','Unfinished order']};
const segTags=c=>Object.keys(SEG_TAG).filter(k=>c.segs.has(k)).map(k=>`<span class="tag ${SEG_TAG[k][0]}">${SEG_TAG[k][1]}</span>`).join(' ')+(c.rec?.tags||[]).map(t=>` <span class="tag sky">${esc(t)}</span>`).join('');
const matchQ=c=>{ if(!q) return true; const d=q.replace(/\D/g,''); return low(c.name).includes(q)||(d.length>=3&&c.phone.replace(/\D/g,'').includes(d))||(c.rec?.tags||[]).some(t=>low(t).includes(q))||low(c.baby?.name).includes(q)||c.orders.some(o=>low(o.order_id).includes(q)); };
const custRows=()=>custs.filter(c=>(seg==='all'||c.segs.has(seg))&&matchQ(c));
function renderCustomers(){
  const list=custRows(), n=k=>k==='all'?custs.length:custs.filter(c=>c.segs.has(k)).length;
  $('page-customers').innerHTML=`<div class="chips">${SEGS.map(([k,l])=>`<button class="chip ${seg===k?'active':''}" data-act="seg" data-v="${k}">${l} <span class="c">${n(k)}</span></button>`).join('')}</div>
    <div class="toolbar"><span class="muted small">${plural(list.length,'customer')}${q?` matching “${esc(q)}”`:''}</span><div class="grow"></div>${seesAll()?'<button class="btn sm" data-act="export">⬇️ Export</button>':''}</div>
    ${list.length?`<div class="tbl-wrap keep card" style="padding:0"><table><thead><tr><th>Customer</th><th class="num">Orders</th><th class="num">Spent</th><th>Last order</th>${babyStore()?'<th>Baby</th>':''}<th>Group</th></tr></thead><tbody>${list.slice(0,shown).map(c=>`<tr class="click" data-act="cust" data-v="${c.key}"><td><div class="cust"><div class="av">${esc(initials(nameOf(c)))}</div><div><b>${esc(nameOf(c))}</b><span class="muted small">${esc(c.phone)}</span></div></div></td><td class="num">${c.count}</td><td class="num">${c.spend?money(c.spend):'—'}</td><td class="nowrap">${c.last?fmtDate(c.last):'—'}</td>${babyStore()?`<td class="nowrap">${c.baby?esc([c.baby.name,ageText(c.baby.born)].filter(Boolean).join(', ')||'—'):'—'}</td>`:''}<td>${segTags(c)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty"><div class="e">👥</div>No customers here.</div>'}
    ${list.length>shown?'<div style="text-align:center"><button class="btn" data-act="more">Show more</button></div>':''}`;
}
function exportCustomers(){
  const cell=v=>{ let s=String(v??''); if(/^[=+\-@\t]/.test(s)&&!/^\+?\d+$/.test(s)) s="'"+s; return `"${s.replace(/"/g,'""')}"`; };
  const rows=[['Name','Phone','Orders','Spent','Last order','Baby','Birth date','Tags','No promotions'],...custRows().map(c=>[c.name,c.phone,c.count,c.spend,c.last,c.baby?.name,c.baby?.born,(c.rec?.tags||[]).join(' '),c.rec?.no_promo?'Yes':''])];
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(cell).join(',')).join('\n')],{type:'text/csv'})); a.download=`customers-${today()}.csv`; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
function openCustomer(key){
  const c=custBy.get(key); if(!c) return;
  const r=c.rec||{}, b=c.baby;
  dr={key,dirty:false,babyDirty:false};
  $('drHead').innerHTML=`<div class="dr-top"><div class="av">${esc(initials(nameOf(c)))}</div><div><h2>${esc(nameOf(c))}</h2><div class="meta"><span class="muted small">${esc(c.phone)}</span>${segTags(c)}</div></div><button class="dr-close" data-act="drclose" aria-label="Close">✕</button></div>
    <div class="dr-acts" style="padding-bottom:14px"><button class="btn" data-act="chat" data-v="${esc(c.phone)}">💬 Chat</button>${pageOn('dial')?`<button class="btn" data-act="dcall" data-v="${esc(c.key)}">📞 Call</button>`:''}${pageOn('orders')?`<button class="btn" data-act="neworder" data-v="${c.key}">＋ New order</button>`:''}</div>`;
  $('drBody').innerHTML=`<div class="dr-pane active">
    <div class="profile"><div><span>Orders</span><b>${c.count}</b></div><div><span>Spent</span><b>${money(c.spend)}</b></div><div><span>Average order</span><b>${c.live.length?money(c.spend/c.live.length):'—'}</b></div><div><span>Last order</span><b>${c.last?fmtDate(c.last):'—'}</b></div></div>
    ${c.refused?'<div class="banner">This customer refused a cash-on-delivery parcel before. Ask for advance payment.</div>':''}
    ${babyStore()?`<div class="card"><div class="card-h"><h3>👶 Baby</h3><span class="sub">${b?.by==='chat'?'From the WhatsApp chat — check and save to keep':b?esc(ageText(b.born)):''}</span></div><div class="grid2">
      <div class="field"><label for="dBaby">Name</label><input id="dBaby" data-baby value="${esc(b?.name)}" maxlength="60"></div><div class="field"><label for="dBorn">Birth date${b?.by==='chat'&&b.born?' (estimate)':''}</label><input id="dBorn" data-baby type="date" value="${esc(b?.born)}"></div>
      <div class="field"><label for="dGender">Girl / boy</label><select id="dGender" data-baby>${['','Girl','Boy'].map(g=>`<option value="${g}" ${b?.gender===g?'selected':''}>${g||'Not known'}</option>`).join('')}</select></div><div class="field"><label for="dOcc">Occasion</label><input id="dOcc" data-baby value="${esc(b?.occasion)}" maxlength="60" placeholder="Birthday, naming…"></div></div></div>`:''}
    <div class="card"><div class="card-h"><h3>📌 Notes</h3></div><div class="grid2"><div class="field"><label for="dNext">Contact again on</label><input id="dNext" type="date" value="${esc(r.next_at)}"></div><div class="field"><label for="dNextNote">About</label><input id="dNextNote" value="${esc(r.next_note)}" maxlength="300"></div></div>
      <div class="field" style="margin-top:12px"><label for="dTags">Tags (comma between)</label><input id="dTags" value="${esc((r.tags||[]).join(', '))}"></div>
      <div class="field" style="margin-top:12px"><label for="dNote">Note</label><textarea id="dNote" maxlength="2000">${esc(r.note)}</textarea></div>
      <label class="small" style="display:flex;gap:8px;margin-top:12px"><input type="checkbox" id="dNoPromo" ${r.no_promo?'checked':''}> Leave out of reorder reminders</label></div>
    ${EcrmDial.history(c)?`<div class="card"><div class="card-h"><h3>📞 Calls</h3></div>${EcrmDial.history(c)}</div>`:''}
    <div class="card"><div class="card-h"><h3>🧾 Orders</h3></div>${c.orders.map(o=>`<div class="ord" style="margin-bottom:8px"><div class="grow"><b>${esc(o.order_id||'#'+o.Id)}</b> <span class="muted small">${fmtDate(orderDay(o))}</span><br><span class="small">${esc(o.items||'')}</span></div><div style="text-align:right"><b>${money(o.total,curOf(o))}</b><br>${statusTag(o)} ${stateTag(o)}</div><button class="btn sm" data-act="order" data-v="${o.Id}">Open</button>${LIVE(o)?`<button class="btn sm" data-act="omoney" data-v="${o.Id}">Payment</button>`:''}</div>`).join('')||'<p class="muted small">No orders yet.</p>'}</div></div>`;
  $('drMsg').textContent=''; $('drawer').classList.add('show'); $('drawerBg').classList.add('show'); $('drawer').setAttribute('aria-hidden','false');
}
function closeDrawer(force){ if(!dr) return true; if(!force&&dr.dirty&&!confirm('Close without saving?')) return false; dr=null; $('drawer').classList.remove('show'); $('drawerBg').classList.remove('show'); $('drawer').setAttribute('aria-hidden','true'); return true; }
async function saveCustomer(){
  const c=dr&&custBy.get(dr.key); if(!c) return;
  const b={phone:c.phone,tags:$('dTags').value.split(','),note:$('dNote').value,next_at:$('dNext').value,next_note:$('dNextNote').value,no_promo:$('dNoPromo').checked};
  if($('dBaby')&&(dr.babyDirty||c.baby)){ const x={name:$('dBaby').value,born:$('dBorn').value,gender:$('dGender').value,occasion:$('dOcc').value}; b.baby=Object.values(x).some(Boolean)?x:null; }
  if(await save($('btnDrSave'),'customer',b,'Customer saved')){ closeDrawer(true); render(); }
}

/* ── Order pipeline: chats that haven't ordered, then every open order by status ── */
const STAGES=[['chat','💬 New chat'],['interested','👍 Interested'],['draft','📝 Draft order'],['confirmed','✅ Confirmed'],['processing','📦 Packing'],['shipped','🚚 On the way'],['delivered','🎉 Delivered'],['back','↩️ Returned']];
const STAGE_STATUS={confirmed:'received',processing:'processing',shipped:'shipped',delivered:'delivered'};
const orderStage=o=>{ const s=low(o.status); if(o.money.return_kind) return 'back'; return s==='draft'?'draft':s==='processing'||s==='shipped'||s==='delivered'?s:['cancelled','refunded','failed'].includes(s)?'':'confirmed'; };
function renderPipeline(){
  const since=addDays(today(),-30), col=Object.fromEntries(STAGES.map(([k])=>[k,[]]));
  for(const o of store.orders){ const s=orderStage(o); if(!s||(['delivered','back','draft'].includes(s)&&orderDay(o)<since)) continue; if(q&&!low(o.customer_name+' '+o.order_id+' '+o.customer_phone).includes(q)) continue; col[s].push(o); }
  for(const c of custs){ if(!c.lead||c.orders.length||!matchQ(c)||(c.lastMsg||dayOf(c.lead.Date))<since) continue; const st=low(c.lead.Stage); if(st==='lost') continue; col[/^hot|warm/.test(low(c.lead.Score))||/interest|order|qualif/.test(st)?'interested':'chat'].push(c); }
  $('page-pipeline').innerHTML=`<div class="toolbar"><span class="muted small">Chats, drafts, delivered and returned orders from the last 30 days; all open orders. Drag an order to change its status.</span></div>
    <div class="board">${STAGES.map(([k,l])=>{ const a=col[k], v=['chat','interested'].includes(k)?0:sumTotal(a); return `<div class="col" data-stage="${k}"><div class="col-h">${l}<span class="c">${a.length}</span></div>${v?`<div class="sum muted small" style="padding:0 12px 6px">${money(v)}</div>`:''}<div class="col-b">${a.slice(0,60).map(x=>x.key?`<div class="kc" data-act="cust" data-v="${x.key}"><div class="nm">${esc(nameOf(x))}</div><div class="ft"><span>${esc(x.phone)}</span><span>${fmtDate(x.lastMsg)}</span></div></div>`
      :`<div class="kc" ${STAGE_STATUS[k]?`draggable="true" data-drag="${x.Id}"`:''} data-act="${LIVE(x)?'omoney':'order'}" data-v="${x.Id}"><div class="nm">${esc(x.customer_name||x.customer_phone||'Customer')}<span>${money(x.total,curOf(x))}</span></div><div class="rt">${esc(String(x.items||'').slice(0,70))}</div><div class="ft">${stateTag(x)}<span>${fmtDate(orderDay(x))}</span></div></div>`).join('')}${a.length>60?`<p class="muted small">and ${a.length-60} more</p>`:''}</div></div>`; }).join('')}</div>`;
}
async function moveOrder(id,stage){
  const o=store.orders.find(x=>x.Id===id), to=STAGE_STATUS[stage]; if(!o||orderStage(o)===stage) return;
  if(!to){ toast(stage==='back'?'Open the order and record the return there':'Orders can’t go back to a chat or draft'); return; }
  if(!confirm(`Change order ${o.order_id||'#'+o.Id} to ${cap(to)}?\n\nIf you set up WhatsApp order updates, the customer gets the one for this status.`)) return;
  try{ const d=await api(WORKER+'/ecom/orders',{method:'PATCH',body:JSON.stringify({client_id:clientId,Id:id,status:to})});
    if(d.whatsapp_shipped&&d.whatsapp_shipped.ok===false) toast('Status changed, but the WhatsApp message was not sent','err'); else toast('Order updated','ok');
    await loadStore(); }
  catch(e){ toast('Not changed: '+e.message,'err'); }
}

/* ── Who to contact again ── */
function reminders(){
  const out=[], t=today(), s=settings();
  for(const c of custs){
    const r=c.rec||{};
    if(r.next_at) out.push({c,due:r.next_at<=t,when:r.next_at,kind:'📌',why:r.next_note||'Follow-up you set'});
    if(r.no_promo||r.next_at>t||!c.count) continue;
    if(babyStore()&&c.baby?.born){
      const now=sizeOf(ageMonths(c.baby.born)), then=sizeOf(ageMonths(c.baby.born)-daysSince(c.last)/30.4);
      if(now>=0&&now>then) out.push({c,due:true,when:t,kind:'👕',why:`${c.baby.name||'Baby'} now needs size ${SIZES[now][2]} (last bought at ${then<0?'birth':SIZES[then][2]})`});
      const y=Number(t.slice(0,4)), md=c.baby.born.slice(5); if(c.baby.by==='staff'){ let d=`${y}-${md}`; if(d<t) d=`${y+1}-${md}`; const n=-daysSince(d); if(n<=30&&c.baby.born<d) out.push({c,due:n<=21,when:d,kind:'🎂',why:`${c.baby.name||'Baby'} turns ${Number(d.slice(0,4))-Number(c.baby.born.slice(0,4))} on ${fmtDate(d)}`}); }
    }
    if(c.segs.has('inactive')&&c.count>1&&daysSince(c.last)<s.inactive_days+60) out.push({c,due:true,when:t,kind:'💤',why:`Regular customer, no order for ${daysSince(c.last)} days`});
  }
  for(const c of custs) if(c.segs.has('draft')&&!c.rec?.no_promo){ const n=daysSince(orderDay(c.draft)); if(n>=1&&n<=14) out.push({c,due:true,when:t,kind:'📝',why:`Started an order ${plural(n,'day')} ago and didn’t finish`}); }
  return out.filter(x=>matchQ(x.c)).sort((a,b)=>a.when<b.when?-1:a.when>b.when?1:0);
}
function renderReorder(){
  const l=reminders(), row=x=>`<div class="fu ${x.due?'today':''}"><div class="h"><div><b>${x.kind} ${esc(nameOf(x.c))}</b><br><span class="muted small">${esc(x.c.phone)}</span></div>${x.due?'':`<span class="tag gray">${fmtDate(x.when)}</span>`}</div><div>${esc(x.why)}</div><div class="muted small">${x.c.count?`${plural(x.c.count,'order')} · ${money(x.c.spend)} · last ${fmtDate(x.c.last)}`:'No order yet'}</div><div class="acts"><button class="btn sm primary" data-act="chat" data-v="${esc(x.c.phone)}">💬 Chat</button><button class="btn sm" data-act="dcall" data-v="${x.c.key}">📞 Call</button><button class="btn sm" data-act="cust" data-v="${x.c.key}">Open</button><button class="btn sm" data-act="snooze" data-v="${x.c.key}">In 30 days</button></div></div>`;
  const due=l.filter(x=>x.due), later=l.filter(x=>!x.due);
  $('page-reorder').innerHTML=`<p class="muted small">${babyStore()?'Babies who grew into a new size, birthdays, regular customers who went quiet, unfinished orders':'Regular customers who went quiet, unfinished orders'} and follow-ups you set. Nothing is sent by itself. WhatsApp only allows a free-form message within 24 hours of the customer’s last one; after that, send a template.</p>
    ${due.length?`<div class="fu-list">${due.slice(0,120).map(row).join('')}</div>`:'<div class="empty"><div class="e">🎉</div>Nobody to contact today.</div>'}${later.length?`<div class="fu-group"><h4>Coming up</h4><div class="fu-list">${later.slice(0,60).map(row).join('')}</div></div>`:''}`;
}

/* ── Money ── */
const MTABS=[['orders','Orders'],['cod','COD to collect'],['products','Product costs'],['expenses','Expenses']];
const EXP_CATS=['Stock purchase','Packing','Courier','Advertising','Salary','Rent','Software','Other'];
function renderMoney(){
  const f=figures(range()), line=(l,v,neg)=>`<div class="sum-row"><span>${l}</span><span>${neg&&v?'− ':''}${money(v)}</span></div>`;
  let body='';
  if(moneyTab==='orders'){
    const flt={all:'All',unpaid:'Not paid',cod_open:'COD, not delivered',returned:'Returned',missing:'No product cost'};
    // "Not paid" is a to-do list: every one, whatever the period.
    const src=orderFilter==='unpaid'?store.orders:store.orders.filter(o=>LIVE(o)&&within(orderDay(o),range()));
    const list=src.filter(o=>(orderFilter==='all'||(orderFilter==='missing'?o.money.cost_missing?.length:o.money.state===orderFilter))&&(!q||low(o.customer_name+' '+o.order_id+' '+o.customer_phone).includes(q)));
    body=`<div class="chips" style="margin-bottom:12px">${Object.entries(flt).map(([k,l])=>`<button class="chip ${orderFilter===k?'active':''}" data-act="ofilter" data-v="${k}">${l}</button>`).join('')}</div>${list.length?`<div class="tbl-wrap keep"><table><thead><tr><th>Order</th><th>Customer</th><th>Payment</th><th class="num">Sale</th><th class="num">Costs</th><th class="num">Profit</th></tr></thead><tbody>${list.slice(0,shown).map(o=>`<tr class="click" data-act="omoney" data-v="${o.Id}"><td class="nowrap"><b>${esc(o.order_id||'#'+o.Id)}</b><br><span class="muted small">${fmtDate(orderDay(o))}</span></td><td>${esc(o.customer_name||o.customer_phone)}</td><td>${stateTag(o)}</td><td class="num">${money(o.money.net,curOf(o))}</td><td class="num">${money(o.money.cost,curOf(o))}${o.money.cost_missing?.length?' <span title="A product has no cost">⚠️</span>':''}</td><td class="num"><b class="${o.money.profit<0?'neg':''}">${money(o.money.profit,curOf(o))}</b></td></tr>`).join('')}</tbody></table></div>${list.length>shown?'<div style="text-align:center;margin-top:10px"><button class="btn" data-act="more">Show more</button></div>':''}`:'<p class="muted small">No orders here.</p>'}`;
  }else if(moneyTab==='cod'){
    const l=codDue();
    body=l.length?`<div class="toolbar" style="margin-bottom:12px"><label class="small"><input type="checkbox" id="codAll"> Select all</label><span class="muted small" id="codSum">Tick the orders the courier has paid you for</span><div class="grow"></div><input type="date" class="btn sm" id="codDate" value="${today()}" aria-label="Date received"><input class="btn sm" id="codRef" placeholder="Courier reference" maxlength="80"><button class="btn sm primary" data-act="settle">Mark as received</button></div><div class="tbl-wrap keep"><table><thead><tr><th></th><th>Order</th><th>Customer</th><th>Courier</th><th>Delivered</th><th class="num">To collect</th></tr></thead><tbody>${l.map(o=>`<tr><td><input type="checkbox" class="codx" value="${o.Id}" aria-label="Select order ${esc(o.order_id||o.Id)}"></td><td><b>${esc(o.order_id||'#'+o.Id)}</b></td><td>${esc(o.customer_name||o.customer_phone)}</td><td>${esc(o.money.courier||'—')}</td><td class="nowrap">${fmtDate(o.money.delivered_at)}${daysSince(o.money.delivered_at)>10?' <span class="tag red">late</span>':''}</td><td class="num"><b>${money(o.total,curOf(o))}</b></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty"><div class="e">✅</div>No cash waiting with a courier.</div>';
  }else if(moneyTab==='products'){
    const l=store.products.filter(p=>!q||low(p.name+' '+p.sku).includes(q));
    body=`<p class="muted small" style="margin-bottom:12px">What one piece costs you to buy or make. Past orders use it too.</p><div class="tbl-wrap keep"><table><thead><tr><th>Product</th><th class="num">Price</th><th class="num">Your cost</th><th class="num">Margin</th><th class="num">Stock</th></tr></thead><tbody>${l.slice(0,300).map(p=>`<tr><td>${esc(p.name)}</td><td class="num">${money(p.price,p.currency||currency())}</td><td class="num"><input class="cost" type="number" min="0" step="any" value="${p.cost??''}" data-cost="${p.Id}" aria-label="Cost of ${esc(p.name)}"></td><td class="num">${p.cost!=null&&p.price?Math.round((p.price-p.cost)*100/p.price)+'%':'—'}</td><td class="num">${p.stock??'—'}</td></tr>`).join('')}</tbody></table></div>`;
  }else{
    const l=store.expenses.filter(e=>within(e.expense_date,range()));
    body=`<div class="toolbar" style="margin-bottom:12px"><span class="muted small">The same list as Accounting → Expenses. Meta ad spend comes in by itself when Ads is connected.</span><div class="grow"></div><button class="btn sm primary" data-act="expense">＋ Expense</button></div>${l.length?`<div class="tbl-wrap keep"><table><thead><tr><th>Date</th><th>Category</th><th>Paid to</th><th>Note</th><th class="num">Amount</th></tr></thead><tbody>${l.map(e=>`<tr><td class="nowrap">${fmtDate(e.expense_date)}</td><td>${esc(e.category||'—')}</td><td>${esc(e.vendor||'')}</td><td class="small">${esc(e.description||'')}</td><td class="num">${money(e.amount,e.currency||currency())}</td></tr>`).join('')}</tbody></table></div>`:'<p class="muted small">No expenses in this period.</p>'}`;
  }
  $('page-money').innerHTML=`<div class="toolbar">${periodSeg()}</div>
    <div class="row"><div class="card"><div class="card-h"><h3>Profit (estimate)</h3></div>${line('Sales after refunds',f.sales)}${line('Product cost',f.product,1)}${line('Courier',f.ship,1)}${line('Packing',f.pack,1)}${line('Payment / COD fees',f.fee,1)}${line('Other expenses',f.expenses,1)}<div class="sum-row tot"><span>Profit</span><span class="${f.profit<0?'neg':'pos'}">${money(f.profit)}</span></div>
      ${f.missing?`<p class="small neg">${plural(f.missing,'order')} ${f.missing===1?'has':'have'} a product without a cost, so profit looks higher than it is. <a href="#" data-act="mtab" data-v="products">Add costs</a></p>`:''}${f.left.length?`<p class="muted small">Bills already counted per order are left out here: ${esc([...new Set(f.left.map(e=>e.category))].join(', '))} (${money(f.left.reduce((s,e)=>s+num(e.amount),0))}).</p>`:''}</div>
    <div class="card"><div class="card-h"><h3>Money to come in</h3></div><div class="sum-row"><span>COD with the courier</span><b>${money(sumTotal(codDue()))}</b></div><div class="sum-row"><span>COD on the way</span><b>${money(sumTotal(store.orders.filter(o=>o.money.state==='cod_open')))}</b></div><div class="sum-row"><span>Orders not paid</span><b>${money(sumTotal(store.orders.filter(o=>o.money.state==='unpaid')))}</b></div>
      <p class="muted small" style="margin-top:12px">${store.config.books_on?`Delivered orders are posted to Accounting from ${fmtDate(store.config.books_from)}.`:'Orders are not posted to Accounting.'} <a href="#" data-page="settings">Change</a></p></div></div>
    <div class="card"><div class="chips" style="margin-bottom:14px">${MTABS.map(([k,l])=>`<button class="chip ${moneyTab===k?'active':''}" data-act="mtab" data-v="${k}">${l}${k==='cod'&&codDue().length?` <span class="c">${codDue().length}</span>`:''}</button>`).join('')}</div>${body}</div>`;
}
function modal(title,body,foot,wide){ $('modalRoot').innerHTML=`<div class="modal-bg"><div class="modal ${wide?'wide':''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-h"><h3>${esc(title)}</h3><button class="dr-close" data-act="mclose" aria-label="Close">✕</button></div><div class="modal-b">${body}</div><div class="modal-f">${foot}</div></div></div>`; }
const closeModal=()=>{ $('modalRoot').innerHTML=''; };
function openMoney(id){
  const o=store.orders.find(x=>x.Id===id); if(!o) return; const m=o.money, s=m.set||{}, full=seesAll();
  const amt=(k,l,def)=>`<div class="field"><label for="m_${k}">${l}</label><input id="m_${k}" type="number" min="0" step="any" value="${s[k]??''}" placeholder="${r2(def)}"></div>`;
  modal(`Order ${o.order_id||'#'+o.Id}`,`<div><b>${esc(o.customer_name||o.customer_phone)}</b> · ${money(o.total,curOf(o))} · ${statusTag(o)} ${stateTag(o)}<br><span class="small muted">${esc(o.items||'')}</span></div>
    <div class="grid2"><div class="field"><label for="m_pay">Payment</label><select id="m_pay"><option value="paid" ${m.paid?'selected':''}>${m.cod?'Cash received from courier':'Paid'}</option><option value="unpaid" ${m.paid?'':'selected'}>${m.cod?'Cash not received yet':'Not paid'}</option></select></div><div class="field"><label for="m_paid_at">Received on</label><input id="m_paid_at" type="date" value="${esc(m.paid_at||today())}"></div>
      <div class="field"><label for="m_courier">Courier</label><input id="m_courier" value="${esc(m.courier)}" maxlength="80"></div>${full&&low(o.status)==='delivered'?`<div class="field"><label for="m_delivered">Delivered on</label><input id="m_delivered" type="date" value="${esc(m.delivered_at)}"></div>`:''}</div>
    <div class="grid2"><div class="field"><label for="m_ret">Return</label><select id="m_ret">${[['','No return'],['returned','Customer returned it'],['refused','Refused at the door (COD)']].map(([v,l])=>`<option value="${v}" ${m.return_kind===v?'selected':''}>${l}</option>`).join('')}</select></div></div>
    <div id="m_retbox" class="${m.return_kind?'':'hidden'}"><div class="grid2"><div class="field"><label for="m_ret_at">Returned on</label><input id="m_ret_at" type="date" value="${esc(m.returned_at||today())}"></div><div class="field ${m.return_kind==='refused'?'hidden':''}" id="m_refundbox"><label for="m_refund">Refund</label><input id="m_refund" type="number" min="0" step="any" value="${m.return_kind==='returned'?m.refund:r2(o.total)}"></div></div><div class="field" style="margin-top:10px"><label for="m_reason">Reason</label><input id="m_reason" value="${esc(m.return_reason)}" maxlength="300"></div><label class="small" style="display:flex;gap:8px;margin-top:10px"><input type="checkbox" id="m_restock" ${m.restocked?'checked':''}> Item can be sold again (its cost is not a loss). Stock numbers do not change here.</label></div>
    ${full?`<div><b class="small">What this order cost you</b> <span class="muted small">— empty uses the grey amount</span></div><div class="grid2">${amt('product_cost','Products',m.product_cost)}${amt('ship_cost','Courier',m.ship_cost)}${amt('pack_cost','Packing',m.pack_cost)}${amt('fee',m.cod?'COD fee':'Payment fee',m.fee)}</div>${m.cost_missing?.length?`<p class="small neg">No cost set for: ${esc(m.cost_missing.join(', '))}</p>`:''}<div class="sum-row tot"><span>Profit now</span><span class="${m.profit<0?'neg':'pos'}">${money(m.profit,curOf(o))}</span></div>`:''}`,
    `<button class="btn" data-act="order" data-v="${o.Id}" style="margin-right:auto">Open order</button><button class="btn" data-act="mclose">Cancel</button><button class="btn primary" data-act="msave" data-v="${o.Id}">Save</button>`,true);
  $('m_ret').onchange=()=>{ $('m_retbox').classList.toggle('hidden',!$('m_ret').value); $('m_refundbox').classList.toggle('hidden',$('m_ret').value==='refused'); };
}
async function saveMoney(btn,id){
  const o=store.orders.find(x=>x.Id===id), m=o.money, b={id,courier:$('m_courier').value};
  const pay=$('m_pay').value; if((pay==='paid')!==m.paid||(pay==='paid'&&m.paid_at!==$('m_paid_at').value)){ b.pay_state=pay; b.paid_at=$('m_paid_at').value; }
  const ret=$('m_ret').value; if(ret||m.return_kind) Object.assign(b,{return_kind:ret,returned_at:$('m_ret_at').value,refund:$('m_refund').value,return_reason:$('m_reason').value,restocked:$('m_restock').checked});
  if(seesAll()) for(const k of ['product_cost','ship_cost','pack_cost','fee']) b[k]=$('m_'+k).value;
  if($('m_delivered')&&$('m_delivered').value) b.delivered_at=$('m_delivered').value;
  if(await save(btn,'order',b,'Order saved')){ closeModal(); if(dr&&!dr.dirty) openCustomer(dr.key); render(); }
}
function expenseModal(){
  modal('Add expense',`<div class="grid2"><div class="field"><label for="x_date">Date</label><input id="x_date" type="date" value="${today()}"></div><div class="field"><label for="x_cat">Category</label><select id="x_cat">${EXP_CATS.map(c=>`<option>${c}</option>`).join('')}</select></div><div class="field"><label for="x_amt">Amount (${esc(currency())})</label><input id="x_amt" type="number" min="0" step="any"></div><div class="field"><label for="x_vendor">Paid to</label><input id="x_vendor" maxlength="140"></div></div><div class="field"><label for="x_note">Note</label><input id="x_note" maxlength="300"></div>`,`<button class="btn" data-act="mclose">Cancel</button><button class="btn primary" data-act="xsave">Add expense</button>`);
}

/* ── Settings ── */
function renderSettings(){
  if(!store) return; const c=store.config, f=(k,l,h='')=>`<div class="field"><label for="s_${k}">${l}</label><input id="s_${k}" type="number" min="0" step="any" value="${c[k]}">${h?`<small class="muted">${h}</small>`:''}</div>`;
  $('page-settings').innerHTML=`
    ${card('💸 Usual cost of an order',`<div class="grid2">${f('ship_cost','Courier per order')}${f('pack_cost','Packing per order')}${f('cod_fee','COD fee per order')}${f('gateway_pct','Online payment fee (%)')}</div><p class="muted small" style="margin-top:10px">Used for every order unless you type a different amount on it.</p>`)}
    ${card('👥 Customer groups',`<div class="grid2">${f('vip_spend','VIP when they have spent')}${f('inactive_days','Gone quiet after (days)')}</div>`)}
    ${card('📒 Accounting',`${store.accounting||c.books_on?`<label style="display:flex;gap:8px"><input type="checkbox" id="s_books_on" ${c.books_on?'checked':''}> Post store orders to the books</label><div class="grid2" style="margin-top:12px"><div class="field"><label for="s_books_from">Orders delivered from</label><input id="s_books_from" type="date" value="${esc(c.books_from||today().slice(0,8)+'01')}"></div>${f('tax_rate','Tax included in your prices (%)','0 if you don’t charge tax')}</div>
      <p class="muted small" style="margin-top:10px">A sale is posted on the day it is <b>delivered</b>, the payment when you mark it received, and returns as refunds. Your order costs above are estimates and are not posted: record courier bills and stock as expenses. If you also make invoices for these orders in Accounting, leave this off, or the sale counts twice. The books follow whenever the owner or an admin opens this CRM. Switching this off takes the posted orders out again, except in months you have locked.</p>`:'<p class="muted small">The Accounting module is not on for this account. Once it is, delivered orders can be posted to the books here.</p>'}`)}
    ${card('🎨 Dashboard skin','<p class="muted small">Your whole team works in this skin. You can go back to the Classic dashboard any time; nothing is lost.</p><div style="margin-top:10px"><button class="btn" data-act="skin">Change skin</button></div>','<span class="sub">Ecom CRM</span>')}
    ${card('🤖 Claude AI','<p class="muted small" id="aiState">Checking…</p><div style="margin-top:10px"><button class="btn" data-act="gset" data-v="aiquality">Open AI Models</button></div>')}
    ${card('⚙️ Everything else','<div class="chips"><button class="chip" data-page="storeset">Store settings</button><button class="chip" data-act="gset" data-v="channels">Channels</button><button class="chip" data-act="gset" data-v="usermanagement">Team</button><button class="chip" data-act="gset" data-v="settings">General Settings</button></div>')}
    <div><button class="btn primary" data-act="ssave">Save settings</button></div>`;
  aiState();
}
// Which AI writes the bot's replies (General Settings → AI Assistant → Reply Quality & Speed → AI Models).
async function aiState(){
  let t; try{
    const d=await api(WORKER+'/ai-provider/config'), a=d.config||{}, p=a.providers?.[a.provider], claude=['anthropic','leadvyne_claude'].includes(a.provider);
    if(a.connected&&a.enabled) t=`${claude?'✅ Claude is connected':'Another AI is connected: '+esc(p?.label||a.provider)}${a.model?` (${esc(a.model)})`:''}.${a.last_error&&(!a.last_ok_at||a.last_error_at>a.last_ok_at)?` <span class="neg">Last error: ${esc(String(a.last_error).slice(0,200))}</span>`:''}`;
    else t=`Your own Claude account is not connected. The bot uses Leadvyne’s AI${d.shared_ready?', which has Claude in it':''}. ${d.server_ready?'To use your own, open AI Models below, choose “Claude (Anthropic)” and paste an API key from console.anthropic.com.':'Connecting your own key is not switched on for this server yet; ask Leadvyne support.'}`;
  }catch(e){ t='Could not check the AI connection: '+esc(e.message); }
  if($('aiState')) $('aiState').innerHTML=t;
}
async function saveSettings(btn){
  const b={}; for(const k of ['ship_cost','pack_cost','cod_fee','gateway_pct','vip_spend','inactive_days','tax_rate']) if($('s_'+k)) b[k]=Number($('s_'+k).value)||0;
  if($('s_books_on')){ b.books_on=$('s_books_on').checked; b.books_from=$('s_books_from').value; }
  await save(btn,'config',b,'Settings saved');
}

/* ═════════ Wiring ═════════ */
const ACT={ ...EcrmDial.acts,
  oldview:v=>{ if(closeDrawer()) location.href='dashboard.html?classic=1&page='+(v||'home'); },
  reload:()=>location.reload(), logout:()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; },
  period:v=>{ period=v; localStorage.setItem('ecrm_period',v); shown=60; render(); }, seg:v=>{ seg=v; shown=60; render(); }, more:()=>{ shown+=100; render(); }, export:exportCustomers,
  cust:openCustomer, drclose:()=>closeDrawer(), chat:v=>openChat(v),
  neworder:v=>{ const c=custBy.get(v); if(closeDrawer()) go('orders',{action:'new',data:{name:c.name,phone:c.phone}}); },
  order:v=>{ if(!closeDrawer()) return; closeModal(); if(pageOn('orders')) go('orders',{data:{order:Number(v)}}); },
  orders:v=>go('orders',{data:{status:v}}), cod:()=>{ moneyTab='cod'; go('money'); }, mtab:v=>{ moneyTab=v; shown=60; page==='money'?render():go('money'); }, ofilter:v=>{ orderFilter=v; moneyTab='orders'; shown=60; page==='money'?render():go('money'); },
  omoney:v=>openMoney(Number(v)), msave:(v,b)=>saveMoney(b,Number(v)), mclose:closeModal, expense:expenseModal,
  xsave:async(v,b)=>{ if(await save(b,'expense',{date:$('x_date').value,category:$('x_cat').value,amount:$('x_amt').value,vendor:$('x_vendor').value,note:$('x_note').value,currency:currency()},'Expense added')) closeModal(); },
  settle:async(v,b)=>{ const ids=[...document.querySelectorAll('.codx:checked')].map(x=>Number(x.value)); if(!ids.length) return toast('Tick the orders first'); await save(b,'cod/settle',{ids,date:$('codDate').value,ref:$('codRef').value},d=>`${plural(d.settled,'order')} marked as received`+(d.skipped.length?` · ${d.skipped.length} skipped`:'')); },
  snooze:async(v,b)=>{ const c=custBy.get(v); await save(b,'customer',{phone:c.phone,next_at:addDays(today(),30),next_note:c.rec?.next_note||'Reorder reminder'},'Will come back in 30 days'); },
  gset:v=>go('gensettings',{sub:v}), ssave:(v,b)=>saveSettings(b),
  skin:()=>window.LVSkins&&LVSkins.open({current:String(clientRecord?.custom_dashboard||SKIN),canChange:seesAll(),token:sessionToken,onSaved:(skin,pg)=>{ clientRecord.custom_dashboard=skin; saveSnap(); if(pg&&!/ecom-crm\.html$/.test(pg)) setTimeout(()=>location.replace(pg),400); }}),
};
function codSum(){ const l=[...document.querySelectorAll('.codx:checked')].map(x=>store.orders.find(o=>o.Id===Number(x.value))); $('codSum').textContent=l.length?`${plural(l.length,'order')} · ${money(sumTotal(l))}`:'Tick the orders the courier has paid you for'; }
function wire(){
  document.addEventListener('click',ev=>{
    const a=ev.target.closest('[data-act]'); if(a){ if(a.tagName==='A') ev.preventDefault(); ACT[a.dataset.act]?.(a.dataset.v,a); return; }
    const p=ev.target.closest('[data-page]'); if(p){ if(p.tagName==='A') ev.preventDefault(); go(p.dataset.page); return; }
    const g=ev.target.closest('[data-grp]'); if(g){ const k=g.dataset.grp; g.classList.toggle('shut')?_shut.add(k):_shut.delete(k); localStorage.setItem('ecrm_nav_shut',JSON.stringify([..._shut])); }
  });
  document.addEventListener('change',ev=>{ const t=ev.target;
    if(t.id==='codAll'){ document.querySelectorAll('.codx').forEach(x=>x.checked=t.checked); codSum(); } else if(t.classList.contains('codx')) codSum();
    else if(t.dataset.cost){ const p=store.products.find(x=>String(x.Id)===t.dataset.cost), next=t.value; t.disabled=true; post('cost',{product_id:p.Id,name:p.name,cost:next}).then(()=>{ toast('Cost saved','ok'); _stale=true; p.cost=next===''?null:Number(next); const td=t.closest('td').nextElementSibling; td.textContent=p.cost!=null&&p.price?Math.round((p.price-p.cost)*100/p.price)+'%':'—'; clearTimeout(_costT); _costT=setTimeout(refresh,4000); }).catch(e=>{ t.value=p.cost??''; toast('Not saved: '+e.message,'err'); }).finally(()=>{ t.disabled=false; }); } });
  $('drawer').addEventListener('input',ev=>{ if(!dr) return; dr.dirty=true; if('baby' in ev.target.dataset) dr.babyDirty=true; $('drMsg').textContent='Not saved yet'; });
  document.addEventListener('dragstart',ev=>{ const k=ev.target.closest?.('[data-drag]'); _drag=k?Number(k.dataset.drag):0; if(_drag) ev.dataTransfer.setData('text/plain',String(_drag)); });
  document.addEventListener('dragover',ev=>{ const c=ev.target.closest?.('.col'); document.querySelectorAll('.col.drop').forEach(x=>x!==c&&x.classList.remove('drop')); if(c&&_drag){ ev.preventDefault(); c.classList.add('drop'); } });
  document.addEventListener('drop',ev=>{ const c=ev.target.closest?.('.col'); document.querySelectorAll('.col.drop').forEach(x=>x.classList.remove('drop')); if(c&&_drag){ ev.preventDefault(); const id=_drag; _drag=0; moveOrder(id,c.dataset.stage); } _drag=0; });
  document.addEventListener('dragend',()=>{ _drag=0; });
  $('drawerBg').onclick=$('btnDrClose').onclick=()=>closeDrawer(); $('btnDrSave').onclick=saveCustomer;
  $('btnNewOrder').onclick=()=>go('orders',{action:'new'});
  $('btnMore').onclick=()=>$('moreSheet').classList.remove('hidden'); $('moreClose').onclick=()=>$('moreSheet').classList.add('hidden');
  $('moreSheet').addEventListener('click',ev=>{ if(ev.target.id==='moreSheet') $('moreSheet').classList.add('hidden'); });
  $('btnSearchMob').onclick=()=>{ $('searchBox').classList.toggle('open'); $('q').focus(); };
  $('q').oninput=()=>{ q=low($('q').value); shown=60; if(q&&!['customers','dial','pipeline','reorder','money'].includes(page)){ seg='all'; go('customers'); } else render(); };
  $('btnMenu').onclick=()=>{ _pin=$('app').classList.contains('mini')?'open':'mini'; localStorage.setItem('ecrm_menu_pin',_pin); setMenu(); };
  const side=document.querySelector('aside'); let pt; side.onmouseenter=()=>{ if($('app').classList.contains('mini')) pt=setTimeout(()=>side.classList.add('peek'),150); }; side.onmouseleave=()=>{ clearTimeout(pt); side.classList.remove('peek'); };
  document.addEventListener('keydown',ev=>{ if(ev.key!=='Escape') return; if($('modalRoot').innerHTML) closeModal(); else closeDrawer(); });
  window.addEventListener('beforeunload',ev=>{ if(dr?.dirty){ ev.preventDefault(); ev.returnValue=''; } });
  window.addEventListener('message',onFrame);
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) refresh(); else if(_updReady&&!busy()&&!MODULES[page]) location.reload(); });
  if('serviceWorker' in navigator&&location.protocol!=='file:'){ navigator.serviceWorker.register('sw.js').catch(()=>{}); navigator.serviceWorker.addEventListener('message',e=>{ if(e.data?.type==='lv-update'&&(!e.data.page||e.data.page==='/ecom-crm.html')) _updReady=true; }); }
}
let _costT, _stale=false, _drag=0;
boot();
