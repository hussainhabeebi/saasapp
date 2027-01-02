/* ── COMMERCE WORKSPACE (industry === 'ecommerce', desktop only) ──────────────────────────────────
   A store-admin shell for ecommerce clients, modelled on the big commerce back offices: a left
   sidebar (a few everyday items — Home · Orders · Products · Customers · Chats — then collapsible
   Marketing / Shopify / Insights / Money / Settings groups), a store dashboard on top of the
   regular Home (#pageHome — the CRM blocks below it stay, so there's one Home, not two), and the
   Ecom module's own screens (Orders, Products, Shopify, Offers…) opened straight from the sidebar.
   Same layering as travel-view.js — nothing is rebuilt: Customers is the Leads page, Chats is
   Chats, and every store screen is an ecom.html sub-page inside the existing #ecommerceFrame
   (driven by ?tab= on first load and an 'ecom:goto' postMessage after that; &shell=commerce hides
   ecom.html's own sidebar).
   Phones are untouched: the workspace only switches on at ≥768px (html.cv-mode), so the mobile
   bottom nav, More sheet and Home stay exactly as they were. A user can switch back to the
   classic CRM nav (sidebar → Classic CRM view); that choice is per-browser in localStorage.
   Uses dashboard.html's own globals: $id, esc, navigate, PAGE_HOST, clientRecord, clientId,
   sessionToken, allLeads, CONFIG, ncAuthHeaders, renderEcommerce, openAddLead, openDetail,
   openProjectsTool, isAccountOwner, myEmail, getTeamPermissions, MODULE_PERMISSIONS,
   ALWAYS_ON_MODULES, stageLabel, leadDisplayName, TODAY.
   Bump the ?v= on its <script> tag in dashboard.html when changing this file — sw.js serves
   scripts cache-first. ── */

// Sidebar entries that are really an ecom.html sub-page inside #pageEcommerce.
const CV_ECOM_PAGES={
  cvorders:'orders', cvproducts:'products', cvcategories:'categories', cvpromotions:'promotions',
  cvtestimonials:'testimonials', cvshoporders:'shop-orders', cvshopstock:'shop-stock', cvshopify:'shopify',
  cvstoresettings:'settings', cvflow:'flow', cvwashop:'washop', cvforms:'forms',
};
Object.keys(CV_ECOM_PAGES).forEach(p=>{ PAGE_HOST[p]='ecommerce'; });
const CV_TAB_TO_PAGE=Object.fromEntries(Object.entries(CV_ECOM_PAGES).map(([p,t])=>[t,p]));

// The old separate store Home (#pageStorehome) is now the top of #pageHome; keep the key working.
PAGE_HOST.storehome='home';

// A few everyday items, then collapsible groups. [page, icon, label, opts]: opts.badge mirrors a
// classic-nav badge, opts.count shows our own count, opts.under only shows the item while its
// parent is open (Products → Categories), opts.hint is a plain-language tooltip.
const CV_NAV=[
  {items:[
    ['home','🏠','Home'],
    ['cvorders','🧾','Orders',{count:'orders',hint:'Every order — from WhatsApp, your store page and Shopify'}],
    ['cvforms','📋','Forms',{hint:'Send customers a form and collect what you need for the order'}],
    ['cvproducts','📦','Products',{hint:'What you sell: photos, prices and stock'}],
    ['cvcategories','🏷️','Categories',{under:'cvproducts'}],
    ['leads','👥','Customers',{hint:'Everyone who has chatted with or bought from you'}],
    ['cvwashop','📲','WhatsApp shop',{hint:'Customers browse, add to cart and order inside WhatsApp'}],
    ['chats','💬','Chats',{badge:'dnChatBadge',hint:'Your WhatsApp and website conversations'}],
    ['humandeals','🙋','Needs a human',{badge:'dnHdBadge',hint:'Customers the AI assistant handed over to your team'}],
  ]},
  {group:'marketing',label:'Marketing',icon:'📣',items:[
    ['broadcast','📢','Campaigns',{hint:'Send one message to many customers at once'}],
    ['followups','🔁','Follow-ups',{hint:'Automatic reminders to customers who went quiet'}],
    ['cvpromotions','🎁','Offers & coupons'],
    ['cvtestimonials','🌟','Customer reviews'],
  ]},
  {group:'shopify',label:'Shopify',icon:'🛍️',items:[
    ['cvshoporders','🛒','Shopify orders'],
    ['cvshopstock','📊','Shopify stock'],
    ['cvshopify','🔌','Shopify settings'],
  ]},
  {group:'insights',label:'Insights',icon:'📈',items:[
    ['reports','📈','Reports'],
    ['team','👩‍💼','Team performance'],
    ['bizai','✨','Ask AI'],
  ]},
  {group:'money',label:'Money',icon:'💰',items:[
    ['accounting','📒','Accounting'],
    ['billing','💳','Plan & billing',{badge:'dnBillingBadge'}],
  ]},
  {group:'setup',label:'Settings',icon:'⚙️',items:[
    ['cvstoresettings','🛒','Store settings',{hint:'How your shop and AI assistant sell'}],
    ['cvflow','🔀','Order flow'],
    ['settings','🔧','Account & channels',{hint:'WhatsApp, team members, integrations and the bot'}],
    ['__projects','✅','Projects & tasks'],
  ]},
];
const CV_FOOT=[
  ['__classic','↩️','Switch to classic view'],
];
const CV_GROUPS_KEY='lv_cv_groups';
let _cvOpen=(()=>{ try{ return new Set(JSON.parse(localStorage.getItem(CV_GROUPS_KEY)||'[]')); }catch(e){ return new Set(); } })();
function cvToggleGroup(g){
  // On the Chats icon rail a section icon opens the full menu with that section open.
  const H=document.documentElement;
  if(H.classList.contains('cv-chats')&&!H.classList.contains('cv-side-open')&&matchMedia('(min-width:1100px)').matches){
    if(!_cvOpen.has(g)) _cvOpen.add(g);
    document.querySelector(`#commerceSide .cv-grp[data-cv-group="${g}"]`)?.classList.add('open');
    cvToggleSide(true); return;
  }
  if(_cvOpen.has(g)) _cvOpen.delete(g); else _cvOpen.add(g);
  try{ localStorage.setItem(CV_GROUPS_KEY,JSON.stringify([..._cvOpen])); }catch(e){}
  document.querySelector(`#commerceSide .cv-grp[data-cv-group="${g}"]`)?.classList.toggle('open',_cvOpen.has(g));
}

const CV_PREF_KEY=()=>'lv_commerce_view_'+clientId;
function cvPref(){ try{ return localStorage.getItem(CV_PREF_KEY())||'commerce'; }catch(e){ return 'commerce'; } }
function cvSetPref(v){ try{ localStorage.setItem(CV_PREF_KEY(),v); }catch(e){} }
const CV_DESKTOP=window.matchMedia('(min-width:768px)');
// Settings inside a skin's frame (?setonly=1): the skin around it has the menu, so no store workspace there.
function isCommerceView(){ return !window.LV_SETONLY && clientRecord?.industry==='ecommerce' && cvPref()!=='classic' && CV_DESKTOP.matches; }
function cvShopifyOn(){ return !!clientRecord?.shopify_shop_domain; }
function cvBabyCare(){ try{ return ['baby_care','four_l'].includes(JSON.parse(clientRecord?.bot_config||'{}')?.ecom_communication_style); }catch(e){ return false; } }

// Same rule as applyUserModulePermissions(): owner or no saved restriction = everything. Store
// screens need the 'ecommerce' module permission.
function cvCanSee(page){
  if(page==='home'||page==='storehome'||page==='__classic'||page==='__projects') return true;
  if(CV_ECOM_PAGES[page]){
    if((page==='cvshoporders'||page==='cvshopstock')&&!cvShopifyOn()) return false;
    if(page==='cvflow'&&!cvBabyCare()) return false;
    page='ecommerce';
  }
  // A classic nav button the dashboard has hidden (module off, plan gate, role) stays hidden here.
  const classic=document.querySelector(`#desktopNav [data-page="${page}"]`);
  if(classic && classic.style.display==='none' && page!=='ecommerce') return false;
  if(!clientRecord||!myEmail||isAccountOwner()) return true;
  const mine=getTeamPermissions()[myEmail];
  if(!mine||!Array.isArray(mine.modules)) return true;
  if(page==='followups') page='broadcast';
  if(typeof ALWAYS_ON_MODULES!=='undefined'&&ALWAYS_ON_MODULES.has(page)) return true;
  const known=(typeof MODULE_PERMISSIONS!=='undefined'?MODULE_PERMISSIONS:[]).some(m=>m.key===page);
  return !known||mine.modules.includes(page);
}

function cvInjectStyle(){
  if($id('cvStyle')) return;
  const st=document.createElement('style'); st.id='cvStyle';
  st.textContent=`
#commerceSide{display:none}
@media(min-width:768px){
  /* The store workspace wears the Commerce Inbox colours (same tokens as ecom.html and Chats'
     skin=commerce). Accent only, so dark mode's neutral colours still apply. */
  html.cv-mode{--accent:#7C3AED;--accent-ink:#6D28D9;--accent-soft:#EDE9FE}
  html.cv-mode #app.show{display:grid;grid-template-columns:236px minmax(0,1fr);grid-template-rows:var(--hdr) auto minmax(0,1fr)}
  html.cv-mode #hdr{grid-column:1/-1;grid-row:1}
  html.cv-mode #desktopNav,html.cv-mode #travelNav{display:none!important}
  /* Trial / payment banner: its own full-width row (0 high when hidden). Without a place it lands in
     the 236px sidebar column and squeezes the whole workspace. */
  html.cv-mode #siteNotice{grid-column:1/-1;grid-row:2;min-width:0}
  html.cv-mode #commerceSide{display:flex;grid-column:1;grid-row:3}
  html.cv-mode #pages{grid-column:2;grid-row:3}
  html.cv-mode .cv-hide{display:none!important}
  html.cv-mode #pages .page-pad{max-width:1440px}
  html.cv-mode #hChip{display:none}
  /* One Home: the store dashboard replaces the CRM hero, its action row and Quick Actions card. */
  html.cv-mode #pageHome .home-hero,html.cv-mode #pageHome .home-ai-row,html.cv-mode #homeQuickActionsCard{display:none!important}
  /* Settings: its sub-menu becomes a tab strip, not a second sidebar next to ours. */
  html.cv-mode .s-page:not(.hidden){flex-direction:column}
  html.cv-mode .s-nav{flex-direction:row;width:auto;min-width:0;border-right:none;border-bottom:1px solid var(--line);padding:10px 20px;gap:4px;overflow-x:auto}
  html.cv-mode .ssnav-btn{width:auto;padding:8px 14px;border-radius:20px}
  html.cv-mode .ssnav-btn.active{background:var(--accent);color:#fff}
}
html:not(.cv-mode) .cv-home{display:none!important}
/* Chats (Commerce Inbox) runs full width with its own folder column; the store menu slides over
   it from the ☰ at the top of the folders. */
@media(min-width:1100px){
  /* The store menu becomes an icon rail (names on hover); a section icon or ☰ opens the full menu over Chats. */
  html.cv-mode.cv-chats #app.show{grid-template-columns:64px minmax(0,1fr)}
  html.cv-mode.cv-chats #pages{grid-column:2}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide{width:64px}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide :is(.cv-lbl,.cv-chev,.cv-badge:not(.hot),.cv-grp-items,.cv-store>div:not(.cv-store-av),.cv-item.under){display:none!important}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-store{justify-content:center;padding-left:0;padding-right:0}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-scroll{padding:8px 6px;scrollbar-width:none}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-foot{padding:6px}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide :is(.cv-item,.cv-grp-h){justify-content:center;padding:10px 0;position:relative}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-ic{width:auto;font-size:18px}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-badge.hot{position:absolute;top:3px;right:5px;padding:0 4px;font-size:9px;line-height:14px;min-width:14px;text-align:center}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-dot{position:absolute;top:7px;right:10px}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-grp.has-badge .cv-dot{display:inline-block}
  html.cv-mode.cv-chats:not(.cv-side-open) #commerceSide .cv-sep{margin:8px 4px}
  html.cv-mode.cv-chats.cv-side-open #commerceSide{display:flex;position:fixed;left:0;top:var(--hdr);bottom:0;width:236px;z-index:60;box-shadow:12px 0 32px rgba(12,10,30,.18)}
  html.cv-mode.cv-chats.cv-side-open #cvSideBack{display:block}
}
#cvSideBack{display:none;position:fixed;inset:0;z-index:59;background:rgba(12,10,30,.18)}
#commerceSide{flex-direction:column;min-height:0;background:var(--card);border-right:1px solid var(--line);overflow:hidden}
.cv-store{display:flex;align-items:center;gap:10px;padding:14px 14px 12px;border-bottom:1px solid var(--line)}
.cv-store-av{width:34px;height:34px;border-radius:9px;background:linear-gradient(135deg,var(--accent),var(--accent-ink));color:#fff;font-family:var(--disp);font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:14px}
.cv-store-name{font-family:var(--disp);font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cv-store-sub{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cv-scroll{flex:1;overflow-y:auto;padding:8px 10px 10px;scrollbar-width:thin}
.cv-sec{font-family:var(--disp);font-size:10.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);opacity:.85;padding:14px 10px 5px}
.cv-item{display:flex;align-items:center;gap:9px;width:100%;border:none;background:none;cursor:pointer;border-radius:8px;padding:7px 10px;margin:1px 0;font-family:var(--body,inherit);font-size:13.5px;font-weight:500;color:var(--ink);text-align:left;transition:background .12s}
.cv-item:hover{background:var(--bg)}
.cv-item.active{background:var(--accent-soft);color:var(--accent-ink);font-weight:600}
.cv-item.sub{padding-left:36px;font-size:13px;color:var(--muted)}
.cv-item.sub.active{color:var(--accent-ink)}
.cv-ic{width:18px;text-align:center;font-size:15px;line-height:1;flex-shrink:0}
.cv-lbl{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cv-badge{font-family:var(--mono);font-size:10.5px;font-weight:700;border-radius:99px;padding:1px 7px;background:var(--accent-soft);color:var(--accent-ink)}
.cv-badge.hot{background:#ef4444;color:#fff}
.cv-foot{border-top:1px solid var(--line);padding:6px 10px}
.cv-foot .cv-item{font-size:12px;color:var(--muted)}
.cv-grp{margin-top:4px}
.cv-grp-h{display:flex;align-items:center;gap:9px;width:100%;border:none;background:none;cursor:pointer;border-radius:8px;padding:8px 10px;font-family:inherit;font-size:13.5px;font-weight:600;color:var(--ink);text-align:left}
.cv-grp-h:hover{background:var(--bg)}
.cv-chev{margin-left:auto;color:var(--muted);font-size:13px;transition:transform .15s}
.cv-grp.open .cv-chev{transform:rotate(90deg)}
.cv-grp-items{display:none;padding-left:14px;margin:1px 0 4px 18px;border-left:1.5px solid var(--line)}
.cv-grp.open .cv-grp-items{display:block}
.cv-grp-items .cv-item{font-size:13px;padding:6px 10px}
.cv-dot{width:7px;height:7px;border-radius:50%;background:#ef4444;display:none}
.cv-grp.has-badge:not(.open) .cv-dot{display:inline-block}
.cv-item.under{display:none;padding-left:36px;font-size:13px;color:var(--muted)}
.cv-item.under.show{display:flex}
.cv-sep{height:1px;background:var(--line);margin:8px 6px}

/* Commerce Home */
.cv-head{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:18px}
.cv-head h1{font-family:var(--disp);font-size:23px;font-weight:700;margin:0;letter-spacing:-.01em}
.cv-head .cv-sub{font-size:13px;color:var(--muted);margin-top:4px}
.cv-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.cv-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:9px;padding:8px 13px;font-family:var(--disp);font-weight:600;font-size:13px;cursor:pointer;text-decoration:none;white-space:nowrap}
.cv-btn:hover{background:var(--bg)}
.cv-btn.pri{background:var(--accent);border-color:var(--accent);color:#fff}
.cv-btn.pri:hover{filter:brightness(1.05);background:var(--accent)}
.cv-sel{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:9px;padding:8px 10px;font-size:13px;font-family:inherit}
.cv-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:16px}
.cv-kpi{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;box-shadow:var(--shadow);min-width:0}
.cv-kpi.click{cursor:pointer}.cv-kpi.click:hover{border-color:var(--ls)}
.cv-kpi-l{font-size:12px;color:var(--muted);display:flex;justify-content:space-between;gap:6px}
.cv-kpi-v{font-family:var(--disp);font-size:24px;font-weight:700;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cv-kpi-f{font-size:12px;color:var(--muted);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cv-kpi.warn .cv-kpi-v{color:#B45309}.cv-kpi.bad .cv-kpi-v{color:#B91C1C}
.cv-up{color:#047857;font-weight:600}.cv-down{color:#B91C1C;font-weight:600}
.cv-grid{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(0,1fr);gap:16px;margin-bottom:16px}
@media(max-width:1180px){.cv-grid{grid-template-columns:1fr}}
.cv-card{background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);padding:16px 18px;min-width:0}
.cv-card-h{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}
.cv-card-h h3{font-family:var(--disp);font-size:15px;font-weight:700;margin:0}
.cv-link{font-size:12px;font-weight:600;color:var(--accent-ink);background:none;border:none;cursor:pointer;font-family:inherit;padding:0}
.cv-chart{width:100%;height:auto;display:block}
.cv-chart text{font-size:10px;fill:var(--muted);font-family:inherit}
.cv-row{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px;cursor:pointer}
.cv-row:last-child{border-bottom:none}
.cv-row:hover{background:var(--bg)}
.cv-row .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cv-row .amt{font-family:var(--mono);font-size:12.5px;font-weight:700;white-space:nowrap}
.cv-muted{color:var(--muted);font-size:12px}
.cv-empty{color:var(--muted);font-size:13px;padding:18px 0;text-align:center}
.cv-pill{display:inline-block;border-radius:20px;padding:2px 9px;font-size:11px;font-weight:600;white-space:nowrap;background:var(--bg);color:var(--muted)}
.cv-pill.ok{background:#DCFCE7;color:#166534}.cv-pill.warn{background:#FEF3C7;color:#92400E}
.cv-pill.info{background:#DBEAFE;color:#1E40AF}.cv-pill.bad{background:#FEE2E2;color:#991B1B}
.cv-bar{display:flex;align-items:center;gap:10px;font-size:13px;padding:6px 0}
.cv-bar .lbl{width:150px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cv-bar .trk{flex:1;height:8px;background:var(--bg);border-radius:6px;overflow:hidden}
.cv-bar .trk i{display:block;height:100%;background:var(--accent);border-radius:6px}
.cv-bar .n{min-width:90px;text-align:right;font-family:var(--mono);font-size:12px;font-weight:700}
.cv-funnel .cv-bar .lbl{width:120px}
.cv-todo .cv-row .ic{width:22px;text-align:center}
.cv-banner{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--card);margin-bottom:16px;font-size:13px}
.cv-home-top{margin-bottom:6px}
.cv-hero{background:linear-gradient(135deg,#7C3AED 0%,#6D28D9 55%,#2E1065 100%);color:#fff;border-radius:16px;padding:22px 24px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;box-shadow:0 8px 24px rgba(124,58,237,.2)}
.cv-hero h1{font-family:var(--disp);font-size:25px;font-weight:700;margin:0;letter-spacing:-.01em}
.cv-hero .cv-sum{margin-top:6px;font-size:14px;opacity:.92;line-height:1.5}
.cv-hero .cv-sum b{font-weight:700}
.cv-hero .cv-sel{background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.35);color:#fff}
.cv-hero .cv-sel option{color:#0C1E16}
.cv-hero .cv-btn{background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.35);color:#fff}
.cv-hero .cv-btn:hover{background:rgba(255,255,255,.28)}
.cv-qa{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:18px}
.cv-qa button{display:flex;align-items:center;gap:10px;text-align:left;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;cursor:pointer;font-family:inherit;color:var(--ink);box-shadow:var(--shadow);transition:border-color .12s,transform .12s}
.cv-qa button:hover{border-color:var(--accent);transform:translateY(-1px)}
.cv-qa .qi{font-size:20px;width:36px;height:36px;border-radius:10px;background:var(--accent-soft);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.cv-qa b{display:block;font-size:13.5px;font-family:var(--disp)}
.cv-qa small{display:block;font-size:11.5px;color:var(--muted);margin-top:1px}
.cv-info{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;border-radius:50%;border:1px solid var(--ls);color:var(--muted);font-size:9.5px;font-weight:700;cursor:help;margin-left:4px;vertical-align:1px}
.cv-queue{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:18px}
.cv-queue button{display:flex;flex-direction:column;gap:3px;text-align:left;background:var(--card);border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:12px;padding:11px 13px;cursor:pointer;font-family:inherit;color:var(--ink);box-shadow:var(--shadow);transition:border-color .12s,transform .12s}
.cv-queue button:hover{border-color:var(--accent);transform:translateY(-1px)}
.cv-queue button.hot{border-left-color:#DC2626}.cv-queue button.calm{border-left-color:var(--line)}
.cv-queue .ql{font-size:11.5px;color:var(--muted);display:flex;gap:6px;align-items:center}
.cv-queue .qn{font-family:var(--mono);font-size:20px;font-weight:600;line-height:1.1}
.cv-queue .qm{font-family:var(--mono);font-size:11.5px;color:var(--muted)}
.cv-divider{display:flex;align-items:center;gap:12px;margin:26px 0 16px;font-family:var(--disp);font-size:13px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.cv-divider::after{content:'';flex:1;height:1px;background:var(--line)}
`;
  document.head.appendChild(st);
}

// The store dashboard lives inside the regular Home: greeting + quick actions on top (above the
// billing banners and Getting Started), the store numbers right after Getting Started, and the
// existing CRM blocks (Weekly Arena, briefing, activity, follow-ups…) carry on below.
function cvEnsurePage(){
  const body=document.querySelector('#pageHome .home-body'); if(!body||$id('cvHomeBody')) return;
  const top=document.createElement('div'); top.id='cvHomeTop'; top.className='cv-home cv-home-top';
  body.insertBefore(top, body.firstChild);
  const main=document.createElement('div'); main.id='cvHomeBody'; main.className='cv-home';
  const after=$id('onboardingChecklist')||$id('homeBillingBanners');
  if(after) after.insertAdjacentElement('afterend',main); else body.insertBefore(main, top.nextSibling);
}

function cvItemHtml([page,icon,label,opts={}]){
  if(page==='cvshopify'&&!cvShopifyOn()) label='Connect Shopify';
  return `<button class="cv-item${opts.under?' under':''}" data-cv-page="${page}"${opts.under?` data-cv-under="${opts.under}"`:''} title="${esc(opts.hint?label+' — '+opts.hint:label)}" onclick="cvGo('${page}')">
    <span class="cv-ic">${icon}</span><span class="cv-lbl">${esc(label)}</span>
    ${opts.badge?`<span class="cv-badge hot" data-cv-mirror="${opts.badge}" style="display:none"></span>`:''}
    ${opts.count?`<span class="cv-badge" data-cv-count="${opts.count}" style="display:none"></span>`:''}
  </button>`;
}
function cvBuildSide(){
  let side=$id('commerceSide');
  if(!side){
    side=document.createElement('nav'); side.id='commerceSide'; side.setAttribute('aria-label','Store navigation');
    $id('desktopNav')?.insertAdjacentElement('afterend',side);
  }
  const name=clientRecord?.client_name||'My store';
  const sub=cvShopifyOn()?clientRecord.shopify_shop_domain:'Store admin';
  side.innerHTML=`
    <div class="cv-store"><div class="cv-store-av">${esc(name.trim().charAt(0).toUpperCase()||'S')}</div>
      <div style="min-width:0"><div class="cv-store-name">${esc(name)}</div><div class="cv-store-sub">${esc(sub)}</div></div></div>
    <div class="cv-scroll">${CV_NAV.map(g=>{
      const items=g.items.filter(i=>cvCanSee(i[0]));
      if(!items.length) return '';
      if(!g.group) return items.map(cvItemHtml).join('')+'<div class="cv-sep"></div>';
      return `<div class="cv-grp${_cvOpen.has(g.group)?' open':''}" data-cv-group="${g.group}">
        <button class="cv-grp-h" onclick="cvToggleGroup('${g.group}')" aria-label="${esc(g.label)}" title="${esc(g.label)}"><span class="cv-ic">${g.icon}</span><span class="cv-lbl">${esc(g.label)}</span><span class="cv-dot"></span><span class="cv-chev">›</span></button>
        <div class="cv-grp-items">${items.map(cvItemHtml).join('')}</div></div>`;
    }).join('')}</div>
    <div class="cv-foot">${CV_FOOT.filter(i=>cvCanSee(i[0])).map(cvItemHtml).join('')}</div>`;
  cvMirrorBadges();
  cvSetActive(typeof _curPage!=='undefined'?_curPage:'');
  cvRenderCounts();
}

// Chats / Human Deals / Billing badges are maintained on the classic nav — copy them across.
function cvMirrorBadges(){
  document.querySelectorAll('#commerceSide [data-cv-mirror]').forEach(el=>{
    const src=$id(el.dataset.cvMirror);
    const txt=src&&src.style.display!=='none'?String(src.textContent||'').trim():'';
    el.textContent=txt; el.style.display=txt?'':'none';
  });
  // A closed group shows a red dot when something inside it has a badge.
  document.querySelectorAll('#commerceSide .cv-grp').forEach(g=>{
    g.classList.toggle('has-badge',[...g.querySelectorAll('.cv-badge')].some(b=>b.style.display!=='none'&&b.textContent));
  });
}
let _cvBadgeObs=null;
function cvWatchBadges(){
  if(_cvBadgeObs||!window.MutationObserver) return;
  const nav=$id('desktopNav'); if(!nav) return;
  _cvBadgeObs=new MutationObserver(()=>{ if(isCommerceView()) cvMirrorBadges(); });
  _cvBadgeObs.observe(nav,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['style']});
}

function cvSetActive(page){
  let key=SETTINGS_GROUP.includes(page)?'settings':(HUMANDEALS_GROUP.includes(page)?'humandeals':page);
  if(key==='storehome') key='home';
  const items=[...document.querySelectorAll('#commerceSide .cv-item')];
  items.forEach(b=>b.classList.toggle('active',b.dataset.cvPage===key));
  // Products → Categories only shows while you're in Products or Categories.
  const parent=items.find(b=>b.dataset.cvPage===key)?.dataset.cvUnder||key;
  items.forEach(b=>{ if(b.dataset.cvUnder) b.classList.toggle('show',b.dataset.cvUnder===parent); });
  // Open the group holding the current page (without saving — it's not the user's toggle).
  const grp=items.find(b=>b.dataset.cvPage===key)?.closest('.cv-grp');
  if(grp) grp.classList.add('open');
}

// Called from applyTheme() (login + industry change), updateEcomTabVisibility(), and on resize
// across the desktop breakpoint.
// ☰ in Chats' folder column → the store menu over Chats (click outside to close).
function cvToggleSide(force){
  let back=$id('cvSideBack');
  if(!back){ back=document.createElement('div'); back.id='cvSideBack'; back.onclick=()=>cvToggleSide(false); }
  // Same stacking context as the menu, just before it, so it dims Chats and not the menu.
  const side=$id('commerceSide'); if(side&&back.nextElementSibling!==side) side.insertAdjacentElement('beforebegin',back); else if(!back.parentNode) document.body.appendChild(back);
  document.documentElement.classList.toggle('cv-side-open',force);
}
function cvApply(){
  if(!clientRecord) return;
  cvInjectStyle();
  cvEnsurePage();
  const on=isCommerceView();
  const was=document.documentElement.classList.contains('cv-mode');
  document.documentElement.classList.toggle('cv-mode',on);
  if(on){ cvBuildSide(); cvWatchBadges(); }
  cvBuildClassicEntry();
  // The ecom frame's own sidebar differs between views (&shell=commerce) — reload it on next open.
  if(was!==on){
    $id('ecommerceFrame')?.removeAttribute('src');
    // Chats switches skin too (Commerce Inbox in the store workspace) — reload it on next open.
    const cf=$id('chatsFrame'); if(cf?.getAttribute('src')){ cf.removeAttribute('src'); try{ _chatsReady=false; }catch(e){} }
  }
  if(on){ cvLoadStore(); cvSchedulePreload(); }
}
CV_DESKTOP.addEventListener?.('change',()=>{
  if(!clientRecord||clientRecord.industry!=='ecommerce') return;
  const cur=typeof _curPage!=='undefined'?_curPage:'home';
  cvApply();
  if(!isCommerceView()&&CV_ECOM_PAGES[cur]) navigate('ecommerce');
  else if(cur==='home'||cur==='storehome') navigate('home');
});

// Classic nav entry back into the workspace (ecommerce clients who switched to classic).
function cvBuildClassicEntry(){
  const show=clientRecord?.industry==='ecommerce' && cvPref()==='classic';
  let b=$id('dnCvSwitch');
  if(!b){
    b=document.createElement('button'); b.id='dnCvSwitch'; b.className='dnTab';
    b.textContent='🛒 Store workspace';
    b.addEventListener('click',()=>cvSwitch('commerce'));
    $id('desktopNav')?.insertBefore(b,$id('desktopNav').firstElementChild?.nextSibling||null);
  }
  b.style.display=show?'':'none';
}

function cvSwitch(mode){
  cvSetPref(mode);
  cvApply();
  navigate('home');
}

// Opens a store screen with its "+ Add …" form already open (Add product / Create order).
let _cvNextAction='', _cvNextData=null;
function cvNew(page){
  _cvNextAction='new';
  navigate(page);
  _cvNextAction='';
}
// Opens a store screen from another module (Chats, Customers, Home cards): tab = an ecom.html
// screen, data = {order: Id} to open one order, or {name, phone} to prefill a new order.
function cvOpenStore(tab,action,data){
  const page=CV_TAB_TO_PAGE[tab];
  if(isCommerceView()&&page){
    _cvNextAction=action||''; _cvNextData=data||null;
    navigate(page);
    _cvNextAction=''; _cvNextData=null;
  }else{
    // Frame first: navigate() would otherwise load it without this screen and its data.
    renderEcommerce(tab,action,data);
    navigate('ecommerce');
  }
}
// Opens the chat with this phone number (from an order in ecom.html, or a Home card).
function cvOpenChatByPhone(phone,name){
  const key=window.LVEcomCache?LVEcomCache.phoneKey(phone):String(phone||'').replace(/\D/g,'').slice(-10);
  const lead=key?(allLeads||[]).find(l=>{ const d=String(l.Phone||'').replace(/\D/g,''); return d&&(d.length>10?d.slice(-10):d)===key; }):null;
  if(!lead){
    if(typeof showToast==='function') showToast(`No chat with ${name||phone||'this customer'} yet — they haven't messaged your WhatsApp.`,'err');
    return false;
  }
  navigate('chats');
  if(typeof chatSelectLead==='function') chatSelectLead(lead.Id);
  return true;
}
function cvShareStore(link,btn){
  const done=()=>{ if(btn){ const t=btn.querySelector('b'); if(t){ const o=t.textContent; t.textContent='Link copied ✓'; setTimeout(()=>{ t.textContent=o; },2000); } } };
  try{ navigator.clipboard.writeText(link).then(done,()=>window.open(link,'_blank')); }catch(e){ window.open(link,'_blank'); }
}

function cvGo(page){
  if(page==='__classic'){ cvSwitch('classic'); return; }
  if(page==='__projects'){ openProjectsTool(); return; }
  navigate(page);
}

// Hook from navigate(): render whichever commerce page was just shown.
function cvOnNavigate(page){
  document.documentElement.classList.toggle('cv-chats',page==='chats'&&isCommerceView());
  document.documentElement.classList.remove('cv-side-open');
  // Phones / classic view: a store screen opened directly (the 🧾 Orders button in the bottom bar).
  if(!isCommerceView()){ if(CV_ECOM_PAGES[page]) renderEcommerce(CV_ECOM_PAGES[page],_cvNextAction,_cvNextData); return; }
  cvSetActive(page);
  if(page==='home'||page==='storehome'){ renderStoreHome(); cvLoadStore(); }
  else if(CV_ECOM_PAGES[page]) renderEcommerce(CV_ECOM_PAGES[page],_cvNextAction,_cvNextData);
  else if(page==='ecommerce') cvSetActive('cvorders');
}

// ecom.html tells us when it switches screens itself (e.g. a "View all orders" link) so the
// sidebar highlight follows.
window.addEventListener('message',e=>{
  if(!(e.origin===location.origin||(location.protocol==='file:'&&e.origin==='null'))||e.data?.source!=='lv-ecom') return;
  // An order's 💬 button in ecom.html → that customer's chat (classic view too).
  if(e.data.type==='ecom:chat'){ cvOpenChatByPhone(e.data.phone,e.data.name); return; }
  // An order was confirmed there → the lead counts as converted here now, not at the next refresh.
  if(e.data.type==='ecom:order-confirmed'){ if(typeof loadEcomOrderPhones==='function'){ _ecomOrderPhonesAt=0; loadEcomOrderPhones(); } return; }
  if(e.data.type!=='ecom:tab'||!isCommerceView()) return;
  if($id('pageEcommerce')?.classList.contains('hidden')) return;
  const page=CV_TAB_TO_PAGE[e.data.tab]; if(!page) return;
  if(typeof _curPage!=='undefined') _curPage=page;
  cvSetActive(page);
});

// Load the store frame once the dashboard has settled, so the first click on Orders/Products
// switches instantly instead of loading a whole page and its data.
let _cvPreloadTimer=null;
function cvSchedulePreload(){
  if(_cvPreloadTimer||!cvCanSee('cvorders')) return;
  const go=()=>{ const f=$id('ecommerceFrame'); if(f&&!f.getAttribute('src')&&isCommerceView()) renderEcommerce('orders'); };
  _cvPreloadTimer=setTimeout(()=>{
    if('requestIdleCallback' in window) requestIdleCallback(go,{timeout:4000}); else go();
  },2500);
}

/* ── store data (orders, products, Shopify) ──
   Same client_id-keyed /ecom/* routes ecom.html reads; refreshed at most once a minute while the
   commerce Home is opened. */
let _cvOrders=null, _cvProducts=null, _cvShop=null, _cvShopOrders=null, _cvLoadedAt=0, _cvLoading=null;
function cvLoadStore(force){
  if(_cvLoading) return _cvLoading;
  // First open on this device session: paint from the copy kept on this PC (LVEcomCache), then refresh.
  if(_cvOrders===null&&window.LVEcomCache){
    const o=LVEcomCache.get(clientId,'orders'), p=LVEcomCache.get(clientId,'products');
    if(o){ _cvOrders=o.data; _cvProducts=p?p.data:[]; cvRenderCounts(); }
  }
  // At most every 5 minutes, and not at all while a copy Chats or the Orders screen saved is that recent.
  if(!force&&Date.now()-_cvLoadedAt<300000&&_cvOrders) return Promise.resolve();
  if(!force&&window.LVEcomCache){
    const o=LVEcomCache.get(clientId,'orders'), p=LVEcomCache.get(clientId,'products');
    if(o&&Date.now()-o.at<300000&&!cvShopifyOn()){ _cvOrders=o.data; if(p) _cvProducts=p.data; _cvLoadedAt=o.at; cvRenderCounts(); return Promise.resolve(); }
  }
  const base=`${CONFIG.WORKER_BASE}`, cid=encodeURIComponent(clientId);
  const get=url=>fetch(url).then(r=>r.ok?r.json():null).catch(()=>null);
  // Orders depend on who asks: staff get the ones that are theirs.
  const getMine=url=>fetch(url,{headers:{Authorization:'Bearer '+sessionToken}}).then(r=>r.ok?r.json():null).catch(()=>null);
  _cvLoading=Promise.all([
    getMine(`${base}/ecom/orders?client_id=${cid}&sort=-order_date&limit=1000`),
    get(`${base}/ecom/products?client_id=${cid}&limit=1000&include_inactive=true`),
    cvShopifyOn()?fetch(`${base}/shopify/analytics`,{headers:ncAuthHeaders()}).then(r=>r.ok?r.json():null).catch(()=>null):null,
    cvShopifyOn()?getMine(`${base}/ecom/shopify/orders?client_id=${cid}`):null,
  ]).then(([o,p,s,so])=>{
    if(o){ _cvOrders=o.list||[]; window.LVEcomCache?.set(clientId,'orders',_cvOrders); }
    if(p){ _cvProducts=p.list||[]; window.LVEcomCache?.set(clientId,'products',_cvProducts); }
    _cvShop=s; _cvShopOrders=so?.list||null;
    _cvLoadedAt=Date.now();
  }).finally(()=>{
    _cvLoading=null;
    cvRenderCounts();
    if(!$id('pageHome')?.classList.contains('hidden')) renderStoreHome();
  });
  return _cvLoading;
}
const CV_OPEN=['pending','received','processing'];
function cvRenderCounts(){
  const n=(_cvOrders||[]).filter(o=>CV_OPEN.includes(String(o.status||'').toLowerCase())).length;
  document.querySelectorAll('#commerceSide [data-cv-count="orders"]').forEach(el=>{ el.textContent=n||''; el.style.display=n?'':'none'; el.title=`${n} to fulfil`; });
}

/* ── helpers ── */
const CV_DAY=86400000;
function cvNum(v){ const n=parseFloat(v); return isNaN(n)?0:n; }
function cvOrderDay(o){ return String(o.order_date||o.CreatedAt||'').slice(0,10); }
function cvOrderTs(o){ return Date.parse(o.CreatedAt||'')||Date.parse((o.order_date||'')+'T12:00:00')||0; }
function cvCountable(o){ const s=String(o.status||'').toLowerCase(); return s!=='cancelled'&&s!=='draft'; }
function cvLocalDay(t){ const d=new Date(t); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10); }
function cvMoney(v,cur){
  const n=cvNum(v);
  try{ return new Intl.NumberFormat('en-IN',{style:'currency',currency:cur||'INR',maximumFractionDigits:0}).format(Math.round(n)); }
  catch(e){ return `${cur||''} ${Math.round(n).toLocaleString()}`.trim(); }
}
function cvCompact(v,cur){
  const n=cvNum(v);
  if(Math.abs(n)<100000) return cvMoney(n,cur);
  try{ return new Intl.NumberFormat('en-IN',{style:'currency',currency:cur||'INR',notation:'compact',maximumFractionDigits:1}).format(n); }
  catch(e){ return cvMoney(n,cur); }
}
function cvDelta(cur,prev){
  if(!prev) return cur?'<span class="cv-up">New</span>':'';
  const p=Math.round((cur-prev)/prev*100);
  return `<span class="${p>=0?'cv-up':'cv-down'}">${p>=0?'↑':'↓'} ${Math.abs(p)}%</span>`;
}
function cvShort(day){ const t=Date.parse(day+'T00:00:00'); return t?new Date(t).toLocaleDateString(undefined,{day:'numeric',month:'short'}):'—'; }
function cvItems(text){
  return String(text||'').split(/\n|;|,(?=\s*\d+\s*[x×]\s)/i).map(s=>s.trim()).filter(Boolean).map(line=>{
    const head=line.split('|')[0].trim(); let m;
    if((m=head.match(/^(\d+)\s*[x×]\s+(.+)$/i))) return {name:m[2].trim(),qty:+m[1]||1};
    if((m=head.match(/^(.+?)\s*[x×]\s*(\d+)$/i))) return {name:m[1].trim(),qty:+m[2]||1};
    return {name:head,qty:1};
  });
}
// Where an order came from — the same taken_by / shopify_order_id fields ecom.html records.
function cvChannel(o){
  if(o.shopify_order_id) return 'Shopify';
  const t=String(o.taken_by||'').toLowerCase();
  if(t==='ai_bot') return 'WhatsApp AI bot';
  if(t==='whatsapp_cart') return 'WhatsApp shop (cart)';
  if(t==='store_page') return 'Store page';
  if(t) return 'Team (manual)';
  return 'Other / imported';
}
function cvStatusPill(s){
  const k=String(s||'').toLowerCase();
  const tone={delivered:'ok',shipped:'ok',processing:'info',received:'info',pending:'warn',draft:'',cancelled:'bad'}[k]??'';
  const label=k==='draft'?'Draft (in chat)':(k?k.charAt(0).toUpperCase()+k.slice(1):'—');
  return `<span class="cv-pill ${tone}">${esc(label)}</span>`;
}

let _cvRange=30;
function cvSetRange(v){ _cvRange=Number(v)||30; renderStoreHome(); }

/* ── 🏠 COMMERCE HOME ── */
function renderStoreHome(){
  const el=$id('cvHomeBody'), topEl=$id('cvHomeTop');
  if(!el||!topEl||!isCommerceView()||$id('pageHome')?.classList.contains('hidden')) return;
  const name=clientRecord?.client_name||'';
  const h=new Date().getHours();
  const greet=h<12?'Good morning':h<17?'Good afternoon':'Good evening';
  const storeLink=(clientRecord?.external_store_link||'').trim()||(clientRecord?.client_slug?`https://onshope.com/${encodeURIComponent(clientRecord.client_slug)}`:'');
  const tile=(icon,title,sub,go,page)=>(!page||cvCanSee(page))?`<button onclick="${go}"><span class="qi">${icon}</span><span><b>${esc(title)}</b><small>${esc(sub)}</small></span></button>`:'';
  const tiles=`<div class="cv-qa">
    ${tile('📦','Add a product','Photo, price and stock',"cvNew('cvproducts')",'cvproducts')}
    ${tile('🧾','Create an order','For a phone or walk-in sale',"cvNew('cvorders')",'cvorders')}
    ${tile('💬','Reply to chats','WhatsApp & website',"navigate('chats')",'chats')}
    ${tile('📢','Send a campaign','Message many customers',"navigate('broadcast')",'broadcast')}
    ${storeLink?`<button onclick="cvShareStore('${esc(storeLink)}',this)"><span class="qi">🔗</span><span><b>Share your store</b><small>Copy your store link</small></span></button>`:''}
    ${tile('✨','Ask AI','“How were sales this week?”',"navigate('bizai')",'bizai')}
  </div>`;
  const hero=summary=>`<div class="cv-hero">
      <div style="min-width:0"><h1>${greet}${name?', '+esc(name):''} 👋</h1>
        <div class="cv-sum">${summary}</div></div>
      <div class="cv-actions">
        <select class="cv-sel" aria-label="Period" onchange="cvSetRange(this.value)">
          ${[[7,'Last 7 days'],[30,'Last 30 days'],[90,'Last 90 days']].map(([v,l])=>`<option value="${v}"${_cvRange===v?' selected':''}>${l}</option>`).join('')}
        </select>
        ${storeLink?`<a class="cv-btn" href="${esc(storeLink)}" target="_blank" rel="noopener">View store ↗</a>`:''}
      </div></div>`;
  if(_cvOrders===null){
    topEl.innerHTML=hero('Loading your store…')+tiles;
    el.innerHTML=`<div class="cv-kpis">${'<div class="cv-kpi"><div class="sk sk-row"></div><div class="sk sk-row"></div></div>'.repeat(5)}</div>`;
    return;
  }

  const days=_cvRange, now=Date.now(), from=now-days*CV_DAY, prevFrom=from-days*CV_DAY;
  const orders=_cvOrders, products=_cvProducts||[];
  const cur=orders.find(o=>o.currency)?.currency||clientRecord?.currency||'INR';
  const inR=(o,a,b)=>{ const t=cvOrderTs(o); return t>=a&&t<b; };
  const curO=orders.filter(o=>cvCountable(o)&&inR(o,from,now+CV_DAY));
  const prevO=orders.filter(o=>cvCountable(o)&&inR(o,prevFrom,from));
  const sum=l=>l.reduce((s,o)=>s+cvNum(o.total),0);
  const sales=sum(curO), prevSales=sum(prevO);
  const aov=curO.length?sales/curO.length:0, prevAov=prevO.length?prevSales/prevO.length:0;
  const toFulfil=orders.filter(o=>CV_OPEN.includes(String(o.status||'').toLowerCase()));
  const drafts=orders.filter(o=>String(o.status||'').toLowerCase()==='draft');
  const live=products.filter(p=>String(p.status||'').toLowerCase()!=='inactive');
  const out=live.filter(p=>cvNum(p.stock)<=0), low=live.filter(p=>{ const n=cvNum(p.stock); return n>0&&n<=5; });

  // Customers: chats (leads) that started in the period vs. orders placed — WhatsApp commerce's
  // own conversion rate. Repeat rate is by phone across every order on record.
  const leads=typeof allLeads!=='undefined'?allLeads:[];
  const fromDay=cvLocalDay(from), prevDay=cvLocalDay(prevFrom);
  const newLeads=leads.filter(l=>String(l.Date||'').slice(0,10)>=fromDay);
  const prevLeads=leads.filter(l=>{ const d=String(l.Date||'').slice(0,10); return d>=prevDay&&d<fromDay; });
  const conv=newLeads.length?Math.min(100,Math.round(curO.length/newLeads.length*100)):0;
  const prevConv=prevLeads.length?Math.min(100,Math.round(prevO.length/prevLeads.length*100)):0;
  const pk=o=>{ const d=String(o.customer_phone||'').replace(/\D/g,''); return d.length>10?d.slice(-10):d; };
  const perPhone={}; orders.filter(cvCountable).forEach(o=>{ const k=pk(o); if(k) perPhone[k]=(perPhone[k]||0)+1; });
  const buyers=[...new Set(curO.map(pk).filter(Boolean))];
  const repeat=buyers.filter(k=>perPhone[k]>1).length;

  const kpi=(l,v,{badge='',foot='',tone='',go='',hint=''}={})=>`<div class="cv-kpi ${tone}${go?' click':''}"${go?` onclick="${go}"`:''}><div class="cv-kpi-l"><span>${esc(l)}${hint?`<span class="cv-info" title="${esc(hint)}">i</span>`:''}</span>${badge}</div><div class="cv-kpi-v">${v}</div>${foot?`<div class="cv-kpi-f">${foot}</div>`:''}</div>`;
  // Needs attention — the Commerce Inbox queues, each one click from the list behind it.
  const unreadChats=typeof chatAllConvoLeads==='function'&&typeof chatIsUnread==='function'?chatAllConvoLeads().filter(chatIsUnread).length:0;
  const human=parseInt($id('dnHdBadge')?.style.display!=='none'?$id('dnHdBadge')?.textContent:'',10)||0;
  const isS=s=>o=>String(o.status||'').toLowerCase()===s;
  const newO=orders.filter(isS('pending')), packO=orders.filter(o=>['received','processing'].includes(String(o.status||'').toLowerCase()));
  const shipO=orders.filter(isS('shipped'));
  const q=(icon,label,n,money,go,{page='',hot=false}={})=>(!page||cvCanSee(page))?`<button class="${n?(hot?'hot':''):'calm'}" onclick="${go}"><span class="ql">${icon} ${esc(label)}</span><span class="qn">${n}</span>${money?`<span class="qm">${esc(money)}</span>`:''}</button>`:'';
  const queue=`<div class="cv-queue">
    ${q('💬','Unread chats',unreadChats,'',"navigate('chats')",{page:'chats',hot:true})}
    ${q('🙋','Needs a human',human,'',"navigate('humandeals')",{page:'humandeals',hot:true})}
    ${q('🆕','New orders to confirm',newO.length,newO.length?cvMoney(sum(newO),cur)+' waiting':'',"cvOpenStore('orders','',{status:'pending'})",{page:'cvorders',hot:true})}
    ${q('📦','To pack',packO.length,packO.length?cvMoney(sum(packO),cur):'',"cvOpenStore('orders','',{status:'processing'})",{page:'cvorders'})}
    ${q('🚚','Shipped, not delivered',shipO.length,'',"cvOpenStore('orders','',{status:'shipped'})",{page:'cvorders'})}
    ${q('📝','Drafts in chat',drafts.length,drafts.length?cvMoney(sum(drafts),cur):'',"cvOpenStore('orders','',{status:'draft'})",{page:'cvorders'})}
    ${q('⚠️','Out of stock',out.length,low.length?low.length+' running low':'',"navigate('cvproducts')",{page:'cvproducts'})}
  </div>`;
  const kpis=queue+`<div class="cv-kpis">
    ${kpi('Total sales',cvCompact(sales,cur),{badge:cvDelta(sales,prevSales),foot:`${esc(cvCompact(prevSales,cur))} the ${days} days before`,hint:'Money from orders in this period. Cancelled orders and unfinished WhatsApp drafts are not counted.'})}
    ${kpi('Orders',curO.length.toLocaleString(),{badge:cvDelta(curO.length,prevO.length),foot:`${toFulfil.length} still to pack or ship`,go:"navigate('cvorders')",hint:'Orders placed in this period, from every channel.'})}
    ${kpi('Average order',cvMoney(aov,cur),{badge:cvDelta(aov,prevAov),hint:'How much a customer spends per order, on average.'})}
    ${kpi('Chats that ordered',newLeads.length?conv+'%':'—',{badge:newLeads.length?cvDelta(conv,prevConv):'',foot:`${curO.length} orders from ${newLeads.length} new chats`,go:"navigate('leads')",hint:'Out of the new customers who started chatting in this period, how many placed an order.'})}
    ${kpi('Returning customers',buyers.length?Math.round(repeat/buyers.length*100)+'%':'—',{foot:`${repeat} of ${buyers.length} buyers came back`,go:"navigate('leads')",hint:'Buyers in this period who had ordered from you before.'})}
  </div>`;

  // Sales over time — one bar per day (revenue; order count in each bar's tooltip).
  const buckets=[]; for(let i=days-1;i>=0;i--) buckets.push({day:cvLocalDay(now-i*CV_DAY),v:0,n:0});
  const byDay=Object.fromEntries(buckets.map(b=>[b.day,b]));
  curO.forEach(o=>{ const b=byDay[cvOrderDay(o)]; if(b){ b.v+=cvNum(o.total); b.n++; } });
  const W=760,H=210,pl=52,pb=22,pt=10;
  const maxV=Math.max(1,...buckets.map(b=>b.v));
  const bw=(W-pl-6)/buckets.length, y=v=>pt+(H-pt-pb)*(1-v/maxV);
  let svg='';
  [0,.5,1].forEach(f=>{ const yy=y(maxV*f); svg+=`<line x1="${pl}" x2="${W}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" stroke="var(--line)"${f?' stroke-dasharray="3 3"':''}/><text x="${pl-6}" y="${(yy+3).toFixed(1)}" text-anchor="end">${esc(cvCompact(maxV*f,cur))}</text>`; });
  const every=Math.ceil(buckets.length/8);
  buckets.forEach((b,i)=>{
    const x=pl+i*bw+bw*.15;
    svg+=`<rect x="${x.toFixed(1)}" y="${y(b.v).toFixed(1)}" width="${Math.max(1,bw*.7).toFixed(1)}" height="${Math.max(0,H-pb-y(b.v)).toFixed(1)}" rx="2" fill="var(--accent)" opacity="${b.v?.85:.15}"><title>${esc(cvShort(b.day))}: ${esc(cvMoney(b.v,cur))} · ${b.n} order${b.n===1?'':'s'}</title></rect>`;
    if(i%every===0) svg+=`<text x="${(x+bw*.35).toFixed(1)}" y="${H-6}" text-anchor="middle">${esc(cvShort(b.day))}</text>`;
  });

  // To-do list — the store's "needs attention" queue, each row a shortcut.
  const chatsWaiting=Number(String($id('dnChatBadge')?.style.display!=='none'&&$id('dnChatBadge')?.textContent||'').replace(/\D/g,''))||0;
  const handovers=leads.filter(l=>!['won','converted','lost'].includes(l.Stage)&&(l.Stage==='human_handover'||l.Handover==='Yes')).length;
  const shopUnful=(_cvShopOrders||[]).filter(o=>!o.cancelled_at&&!['fulfilled','restocked'].includes(String(o.fulfillment_status||'unfulfilled'))).length;
  const abandoned=_cvShop&&_cvShop.total_checkouts?(_cvShop.total_checkouts-_cvShop.completed_checkouts):0;
  const todo=[
    [toFulfil.length,'🧾',`<b>${toFulfil.length}</b> order${toFulfil.length===1?'':'s'} to pack & ship`,"navigate('cvorders')"],
    [drafts.length,'📝',`<b>${drafts.length}</b> customer${drafts.length===1?' is':'s are'} still ordering in WhatsApp`,"navigate('cvorders')"],
    [chatsWaiting,'💬',`<b>${chatsWaiting}</b> unread chat${chatsWaiting===1?'':'s'}`,"navigate('chats')"],
    [handovers,'🤝',`<b>${handovers}</b> customer${handovers===1?'':'s'} waiting for a person to reply`,"navigate('humandeals')"],
    [shopUnful,'🛍️',`<b>${shopUnful}</b> Shopify order${shopUnful===1?'':'s'} unfulfilled`,"navigate('cvshoporders')"],
    [abandoned,'🛒',`<b>${abandoned}</b> left their Shopify cart without paying`,"navigate('reports')"],
    [out.length,'⛔',`<b>${out.length}</b> product${out.length===1?'':'s'} out of stock`,"navigate('cvproducts')"],
    [low.length,'⚠️',`<b>${low.length}</b> product${low.length===1?'':'s'} low on stock (≤ 5)`,"navigate('cvproducts')"],
  ].filter(t=>t[0]>0&&cvCanSee(t[3].match(/'(\w+)'/)[1]));

  // Top products, channels and the order funnel.
  const top={};
  curO.forEach(o=>{
    let lines=null; try{ lines=o.line_items_json?JSON.parse(o.line_items_json):null; }catch(e){}
    if(Array.isArray(lines)&&lines.length) lines.forEach(li=>{ const k=li.title||'Item'; const t=top[k]||(top[k]={q:0,r:0}); t.q+=cvNum(li.quantity)||1; t.r+=cvNum(li.price)*(cvNum(li.quantity)||1); });
    else { const items=cvItems(o.items); const share=items.length?cvNum(o.total)/items.reduce((s,i)=>s+i.qty,0):0;
      items.forEach(i=>{ const t=top[i.name]||(top[i.name]={q:0,r:0}); t.q+=i.qty; t.r+=share*i.qty; }); }
  });
  const topList=Object.entries(top).sort((a,b)=>b[1].r-a[1].r||b[1].q-a[1].q).slice(0,6);
  const maxR=Math.max(1,...topList.map(([,t])=>t.r));
  const chan={}; curO.forEach(o=>{ const c=cvChannel(o); const x=chan[c]||(chan[c]={n:0,r:0}); x.n++; x.r+=cvNum(o.total); });
  const chanList=Object.entries(chan).sort((a,b)=>b[1].r-a[1].r);
  const maxC=Math.max(1,...chanList.map(([,c])=>c.r));
  const recent=[...orders].sort((a,b)=>cvOrderTs(b)-cvOrderTs(a)).slice(0,7);
  const fShipped=curO.filter(o=>['shipped','delivered'].includes(String(o.status||'').toLowerCase())).length;
  const fDelivered=curO.filter(o=>String(o.status||'').toLowerCase()==='delivered').length;
  const funnel=[['New chats',newLeads.length],['Orders placed',curO.length],['Shipped',fShipped],['Delivered',fDelivered]];
  const fMax=Math.max(1,...funnel.map(f=>f[1]));

  const bits=[];
  if(toFulfil.length) bits.push(`<b>${toFulfil.length}</b> order${toFulfil.length===1?'':'s'} to pack`);
  if(chatsWaiting) bits.push(`<b>${chatsWaiting}</b> unread chat${chatsWaiting===1?'':'s'}`);
  if(handovers) bits.push(`<b>${handovers}</b> customer${handovers===1?'':'s'} waiting for you`);
  if(out.length) bits.push(`<b>${out.length}</b> product${out.length===1?'':'s'} out of stock`);
  const salesLine=`You made <b>${esc(cvCompact(sales,cur))}</b> from <b>${curO.length}</b> order${curO.length===1?'':'s'} in the last ${days} days.`;
  topEl.innerHTML=hero(`${salesLine}<br>${bits.length?'Today: '+bits.join(' · ')+'.':'Nothing urgent right now — everything is on track. ✨'}`)+tiles;
  el.innerHTML=(cvShopifyOn()?'':`<div class="cv-banner">🛍️ <span style="flex:1">Sell on Shopify too? Connect your store and its orders and stock sync here automatically.</span>
      ${cvCanSee('settings')?`<button class="cv-btn" onclick="openEcomShopify()">Connect Shopify</button>`:''}</div>`)+kpis+`
    <div class="cv-grid">
      <div class="cv-card"><div class="cv-card-h"><h3>Your sales</h3><span class="cv-muted">${esc(cvMoney(sales,cur))} · ${curO.length} orders</span></div>
        <svg class="cv-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily sales">${svg}</svg></div>
      <div class="cv-card cv-todo"><div class="cv-card-h"><h3>Needs your attention</h3></div>
        ${todo.length?todo.map(([,ic,t,go])=>`<div class="cv-row" onclick="${go}"><span class="ic">${ic}</span><span class="grow">${t}</span><span class="cv-muted">→</span></div>`).join(''):'<div class="cv-empty">✨ All caught up — nothing needs you right now.</div>'}</div>
    </div>
    <div class="cv-grid">
      <div class="cv-card"><div class="cv-card-h"><h3>Recent orders</h3>${cvCanSee('cvorders')?`<button class="cv-link" onclick="navigate('cvorders')">View all →</button>`:''}</div>
        ${recent.length?recent.map(o=>`<div class="cv-row" onclick="navigate('cvorders')"><b style="min-width:84px">#${esc(String(o.order_id||o.Id||'').replace(/^#/,''))}</b><span class="grow">${esc(o.customer_name||o.customer_phone||'—')}<span class="cv-muted"> · ${esc(cvShort(cvOrderDay(o)))} · ${esc(cvChannel(o))}</span></span>${cvStatusPill(o.status)}<span class="amt" style="min-width:90px;text-align:right">${esc(cvMoney(o.total,o.currency||cur))}</span></div>`).join(''):'<div class="cv-empty">No orders yet — orders from WhatsApp chats, your store page and Shopify all land here.</div>'}</div>
      <div class="cv-card"><div class="cv-card-h"><h3>Best sellers</h3>${cvCanSee('cvproducts')?`<button class="cv-link" onclick="navigate('cvproducts')">Catalog →</button>`:''}</div>
        ${topList.length?topList.map(([n,t])=>`<div class="cv-bar"><span class="lbl" title="${esc(n)}">${esc(n)}</span><span class="trk"><i style="width:${Math.round(t.r/maxR*100)||4}%"></i></span><span class="n">${t.r?esc(cvCompact(t.r,cur)):t.q+' sold'}</span></div>`).join(''):`<div class="cv-empty">No items sold in the last ${days} days.</div>`}</div>
    </div>
    <div class="cv-grid">
      <div class="cv-card"><div class="cv-card-h"><h3>Where orders come from</h3><span class="cv-muted">Last ${days} days</span></div>
        ${chanList.length?chanList.map(([c,x])=>`<div class="cv-bar"><span class="lbl">${esc(c)}</span><span class="trk"><i style="width:${Math.round(x.r/maxC*100)||4}%"></i></span><span class="n">${esc(cvCompact(x.r,cur))} · ${x.n}</span></div>`).join(''):'<div class="cv-empty">No sales in this period.</div>'}</div>
      <div class="cv-card cv-funnel"><div class="cv-card-h"><h3>From chat to delivery</h3><span class="cv-muted">Last ${days} days</span></div>
        ${funnel.map(([l,n])=>`<div class="cv-bar"><span class="lbl">${l}</span><span class="trk"><i style="width:${Math.round(n/fMax*100)}%"></i></span><span class="n">${n}</span></div>`).join('')}</div>
    </div>
    <div class="cv-grid">
      <div class="cv-card"><div class="cv-card-h"><h3>Newest customers</h3>${cvCanSee('leads')?`<button class="cv-link" onclick="navigate('leads')">All customers →</button>`:''}</div>
        ${leads.length?[...leads].sort((a,b)=>String(b.Date||'').localeCompare(String(a.Date||''))).slice(0,6).map(l=>`<div class="cv-row" onclick="openDetail(${Number(l.Id)})"><span class="grow">${esc((typeof leadDisplayName==='function'?leadDisplayName(l):l.Name||l.Phone)||'Customer')}<span class="cv-muted"> · ${esc(cvShort(String(l.Date||'').slice(0,10)))}</span></span><span class="cv-pill">${esc(typeof stageLabel==='function'?stageLabel(l.Stage||'new'):(l.Stage||'new'))}</span></div>`).join(''):'<div class="cv-empty">No customers yet.</div>'}</div>
      <div class="cv-card"><div class="cv-card-h"><h3>Stock</h3>${cvCanSee('cvproducts')?`<button class="cv-link" onclick="navigate('cvproducts')">Manage →</button>`:''}</div>
        <div class="cv-bar"><span class="lbl">Active products</span><span class="n" style="margin-left:auto">${live.length}</span></div>
        <div class="cv-bar"><span class="lbl">In stock</span><span class="n" style="margin-left:auto">${live.length-out.length}</span></div>
        <div class="cv-bar"><span class="lbl">Low (≤ 5)</span><span class="n" style="margin-left:auto;color:#B45309">${low.length}</span></div>
        <div class="cv-bar"><span class="lbl">Out of stock</span><span class="n" style="margin-left:auto;color:#B91C1C">${out.length}</span></div>
        ${cvShopifyOn()&&cvCanSee('cvshopstock')?`<div style="margin-top:8px"><button class="cv-link" onclick="navigate('cvshopstock')">Shopify stock levels →</button></div>`:''}</div>
    </div>
    <div class="cv-divider">Team & customer activity</div>`;
}
