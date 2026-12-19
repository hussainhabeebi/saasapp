/* ═══════════════════════════════════════════════════════════════════════════
   📦 TRAVEL PACKAGES PRO — an optional Travel Agency add-on (pure rules; storage and routes in
   packages-pro-routes.js). Off until it is activated in Travel Agency → 🧩 Modules or
   ✈️ Travel Settings → 📦 Packages Pro (owner or CRM admin only), and only while the Travel Agency
   module is on (CLIENTS.ta_enabled). Its own switch: CLIENTS.pkg_pro_enabled; its settings:
   CLIENTS.pkg_pro_config (JSON).

   Nothing here changes the existing Packages tab, the ta_packages table or the bot for accounts
   that have not activated it. Everything Pro keeps is in its own D1 tables (tpp_*), keyed by the
   package's own record id, so turning it off hides it again and loses nothing.

   The 16 features are one chain. Activating the module turns all of them on together; each can
   then be switched off in the Pro tab. A feature that feeds another is turned on with it, and
   switching a feature off also switches off the ones that depend on it (TPP_FEATURES[].needs):

     ad (CAPI per package) → bot matches package → live-priced quote → lead score / routing
     → booking blocks the allotment → ops tasks + visa pack created → instalments in P&L
     → day-by-day trip messages → review → package rating → repeat-traveller offer
   ═══════════════════════════════════════════════════════════════════════════ */
import {uoCanActivate} from './umrah-ops.js';

const yes=v=>String(v||'').trim().toLowerCase()==='yes';
const clip=(v,n=200)=>String(v??'').trim().slice(0,n);
export const tppMoney=v=>{ const n=Number(v); return Number.isFinite(n)?Math.round(n*100)/100:0; };
const pos=v=>Math.max(0,tppMoney(v));
const int=(v,min=0,max=100000)=>{ const n=Math.floor(Number(v)); return Number.isFinite(n)?Math.min(max,Math.max(min,n)):min; };
const DAY=/^\d{4}-\d{2}-\d{2}$/;
export const tppDay=v=>{ const s=String(v||'').trim().slice(0,10); return DAY.test(s)&&!Number.isNaN(Date.parse(s+'T00:00:00Z'))?s:''; };
export const tppAddDays=(iso,n)=>{ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
export const tppDaysBetween=(a,b)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);
const norm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu,' ').trim();

/* ── activation ── */
export function tppAvailable(c){ return String(c?.ta_enabled||'')==='Yes'; }
// On by default for travel accounts: a travel agency that never touched the switch has it on; only
// an explicit "No" (Travel Agency → 🧩 Modules) turns it off. Other industries still opt in.
export function tppSwitchOn(c){
  const v=String(c?.pkg_pro_enabled??'').trim().toLowerCase();
  return v==='yes' || (v==='' && String(c?.industry||'')==='travel');
}
export function tppOn(c){ return tppAvailable(c) && tppSwitchOn(c); }
export const tppCanActivate=uoCanActivate;
// Owner / CRM admin / general manager = manager (sees costs, margins, P&L, commissions, settings).
// Everyone else = staff (quotes, allotments, bookings, messages — never costs).
export function tppRole(c,email){ return uoCanActivate(c,email)?'manager':'staff'; }

/* ── the 16 features and how they feed each other ── */
export const TPP_FEATURES=[
  {key:'live_price',    n:1,  icon:'💹', label:'Live-priced packages',          needs:[],                        links:'Packages + Live fares + Quotation'},
  {key:'chat_builder',  n:2,  icon:'💬', label:'Package builder in chat',       needs:['live_price'],            links:'WhatsApp bot + Packages + Live fares + Quotation'},
  {key:'allotment',     n:3,  icon:'💺', label:'Seat & room allotment',         needs:[],                        links:'Packages + Departures + Bookings'},
  {key:'release_alerts',n:4,  icon:'⏰', label:'Allotment release alerts',      needs:['allotment','interest'],  links:'Allotment + Campaigns + Lead routing'},
  {key:'interest',      n:5,  icon:'🎯', label:'Package interest → lead score', needs:[],                        links:'Bot package match + Travel CRM + Lead routing'},
  {key:'capi',          n:6,  icon:'📈', label:'Package-level Meta CAPI events',needs:['interest'],              links:'Packages + Meta CAPI + Campaigns'},
  {key:'booking_ops',   n:7,  icon:'🧾', label:'Booking → ops automatically',   needs:['allotment'],             links:'Booking + Passports + Rooming list'},
  {key:'visa_attach',   n:8,  icon:'🛂', label:'Visa package auto-attached',    needs:['booking_ops'],           links:'Packages + Visa + Ops tasks'},
  {key:'pnl',           n:9,  icon:'📊', label:'Package P&L',                   needs:['live_price'],            links:'Packages + Finance + Live fares'},
  {key:'instalments',   n:10, icon:'🗓️', label:'Instalment plans',              needs:['pnl'],                   links:'Packages + Finance + WhatsApp'},
  {key:'trip_messages', n:11, icon:'🧭', label:'Day-by-day trip messages',      needs:['booking_ops'],           links:'Day plan + WhatsApp + Passengers'},
  {key:'broadcast',     n:12, icon:'📣', label:'Package-group broadcast',       needs:['booking_ops'],           links:'Passengers by package + WhatsApp'},
  {key:'reviews',       n:13, icon:'⭐', label:'Post-trip review → rating',     needs:['trip_messages'],         links:'WhatsApp + Packages + Bot answers'},
  {key:'repeat',        n:14, icon:'🔁', label:'Repeat-traveller offers',       needs:['booking_ops','interest'],links:'Passengers + Travel CRM + Campaigns'},
  {key:'analytics',     n:15, icon:'🔍', label:'Package demand analytics',      needs:['interest'],              links:'Bot matches + Quotes + Bookings'},
  {key:'subagents',     n:16, icon:'🤝', label:'Sub-agent package sharing',     needs:['pnl'],                   links:'Packages + Lead routing + Finance'},
];
export const TPP_KEYS=TPP_FEATURES.map(f=>f.key);
const BY_KEY=Object.fromEntries(TPP_FEATURES.map(f=>[f.key,f]));
// Everything a feature needs, directly or through another feature.
export function tppNeedsAll(key,seen=new Set()){
  for(const n of BY_KEY[key]?.needs||[]) if(!seen.has(n)){ seen.add(n); tppNeedsAll(n,seen); }
  return seen;
}
// Every feature that needs this one, directly or indirectly.
export function tppDependants(key){ return TPP_KEYS.filter(k=>k!==key && tppNeedsAll(k).has(key)); }
// Apply a change ({key:bool}) to the current switches: on pulls its needs on, off pushes its
// dependants off. The result is always consistent (no feature on without what it needs).
export function tppResolveFeatures(prev,change={}){
  const out={...Object.fromEntries(TPP_KEYS.map(k=>[k,prev?.[k]!==false]))};
  for(const [k,v] of Object.entries(change||{})){
    if(!BY_KEY[k]) continue;
    if(v){ out[k]=true; for(const n of tppNeedsAll(k)) out[n]=true; }
    else{ out[k]=false; for(const d of tppDependants(k)) out[d]=false; }
  }
  for(const k of TPP_KEYS) if(out[k] && [...tppNeedsAll(k)].some(n=>!out[n])) out[k]=false;
  return out;
}

/* ── settings ── */
export const TPP_DEFAULT_CONFIG={
  currency:'',
  margin_type:'pct', margin_value:15,
  release_warn_days:7,
  deposit_pct:25, instalment_months:3, last_due_days_before:14,
  review_delay_days:2, repeat_after_days:180,
  country_code:'',
  hot_score:60, warm_score:30,
  refund_policy:'', balance_reminder_days:7,
  templates:{},
};
export function tppConfig(c){
  let cfg={}; try{ cfg=JSON.parse(c?.pkg_pro_config||'{}')||{}; }catch(e){ cfg={}; }
  const t=cfg.templates&&typeof cfg.templates==='object'?cfg.templates:{};
  const templates={};
  for(const ev of TPP_WA_EVENTS) if(t[ev]&&typeof t[ev]==='object') templates[ev]={name:clip(t[ev].name,120).replace(/[^a-z0-9_]/gi,''), lang:clip(t[ev].lang||'en',10)};
  return {
    features:tppResolveFeatures(cfg.features||{}),
    currency:clip(cfg.currency||'',6).toUpperCase(),
    margin_type:cfg.margin_type==='fixed'?'fixed':'pct',
    margin_value:pos(cfg.margin_value??TPP_DEFAULT_CONFIG.margin_value),
    release_warn_days:int(cfg.release_warn_days??TPP_DEFAULT_CONFIG.release_warn_days,1,90),
    deposit_pct:int(cfg.deposit_pct??TPP_DEFAULT_CONFIG.deposit_pct,0,100),
    instalment_months:int(cfg.instalment_months??TPP_DEFAULT_CONFIG.instalment_months,1,24),
    last_due_days_before:int(cfg.last_due_days_before??TPP_DEFAULT_CONFIG.last_due_days_before,0,120),
    review_delay_days:int(cfg.review_delay_days??TPP_DEFAULT_CONFIG.review_delay_days,0,30),
    repeat_after_days:int(cfg.repeat_after_days??TPP_DEFAULT_CONFIG.repeat_after_days,7,1500),
    country_code:String(cfg.country_code||'').replace(/\D/g,'').slice(0,4),
    hot_score:int(cfg.hot_score??TPP_DEFAULT_CONFIG.hot_score,1,100),
    warm_score:int(cfg.warm_score??TPP_DEFAULT_CONFIG.warm_score,1,100),
    // 🧭 Departure desk: printed on every receipt / invoice; a balance reminder every N days after
    // the advance (0 = off) for bookings without an instalment plan.
    refund_policy:String(cfg.refund_policy??'').trim().slice(0,1500),
    balance_reminder_days:int(cfg.balance_reminder_days??TPP_DEFAULT_CONFIG.balance_reminder_days,0,60),
    templates,
  };
}
export function tppFeatureOn(c,key,cfg=tppConfig(c)){ return tppOn(c) && !!cfg.features[key]; }
// PUT /packages-pro/settings → the CLIENTS fields to write. Turning the module on starts with
// every feature on (the full chain); turning it off keeps the saved switches for next time.
export function tppSettingsPatch(body,c){
  const b=body||{};
  const enabled=('enabled' in b)?(b.enabled===true||yes(b.enabled)):tppOn(c);
  if(enabled && !tppAvailable(c)) return {error:'Turn on the Travel Agency module first.'};
  const cur=tppConfig(c);
  let raw={}; try{ raw=JSON.parse(c?.pkg_pro_config||'{}')||{}; }catch(e){}
  const merged={...raw,...(b.config&&typeof b.config==='object'?b.config:{})};
  const firstOn=enabled && !tppOn(c) && !raw.features;
  merged.features=firstOn?tppResolveFeatures({}):tppResolveFeatures(cur.features,b.features||{});
  delete merged.features_change;
  const next=tppConfig({pkg_pro_config:JSON.stringify(merged)});
  return {fields:{pkg_pro_enabled:enabled?'Yes':'No', pkg_pro_config:JSON.stringify(next)}};
}

/* ── 1 · live pricing ── */
// pricing: {land_adult, land_child, land_infant, flight_mode:'live'|'fixed'|'none', flight_adult,
//   flight_child, flight_infant, origin, destination, margin_type, margin_value}
export function tppCleanPricing(b,prev={}){
  const o={...prev};
  for(const k of ['land_adult','land_child','land_infant','flight_adult','flight_child','flight_infant','visa_adult','visa_child']) if(k in b) o[k]=pos(b[k]);
  if('flight_mode' in b) o.flight_mode=['live','fixed','none'].includes(b.flight_mode)?b.flight_mode:'none';
  for(const k of ['origin','destination']) if(k in b) o[k]=String(b[k]||'').toUpperCase().replace(/[^A-Z]/g,'').slice(0,3);
  if('margin_type' in b) o.margin_type=b.margin_type==='fixed'?'fixed':b.margin_type==='pct'?'pct':'';
  if('margin_value' in b) o.margin_value=b.margin_value===''||b.margin_value==null?null:pos(b.margin_value);
  if('trip_days' in b) o.trip_days=int(b.trip_days,0,60);
  if(o.flight_mode==='live' && (!o.origin||!o.destination||o.origin.length!==3||o.destination.length!==3)) return {error:'Live flight pricing needs the origin and destination airport codes (3 letters, e.g. COK and KUL).'};
  return {pricing:o};
}
export function tppPax(b){
  const adults=int(b?.adults??1,0,99), children=int(b?.children,0,99), infants=int(b?.infants,0,99);
  return {adults:adults||(children||infants?0:1), children, infants};
}
// The package's price for these travellers. fare = {adult, child, infant} per person from a live
// search (or null → the fixed flight cost on the pricing, else the package's own sell price).
export function tppPrice(pkg,pricing,pax,{fare=null,cfg=TPP_DEFAULT_CONFIG}={}){
  const p=pricing||{}, x=tppPax(pax);
  const hasLand=['land_adult','land_child','land_infant'].some(k=>Number(p[k])>0);
  if(!hasLand){
    // No cost breakdown yet: the package's own prices, exactly as the Packages tab shows them.
    const sell=Number(pkg?.sell_price)>0?Number(pkg.sell_price):Number(pkg?.base_price)||0;
    const child=Number(pkg?.child_price)>0?Number(pkg.child_price):sell, inf=Number(pkg?.infant_price)||0;
    const total=tppMoney(sell*x.adults+child*x.children+inf*x.infants);
    return {source:'package', pax:x, lines:[{label:'Package price',amount:total}], cost:null, margin:null, total, per_adult:tppMoney(sell), fare_used:false};
  }
  const live=p.flight_mode==='live'&&fare&&Number(fare.adult)>0;
  const fl=p.flight_mode==='none'?{adult:0,child:0,infant:0}
    :live?{adult:Number(fare.adult)||0, child:Number(fare.child??fare.adult)||0, infant:Number(fare.infant)||0}
    :{adult:Number(p.flight_adult)||0, child:Number(p.flight_child??p.flight_adult)||0, infant:Number(p.flight_infant)||0};
  const land=tppMoney(p.land_adult*x.adults+(p.land_child||p.land_adult||0)*x.children+(p.land_infant||0)*x.infants);
  const flight=tppMoney(fl.adult*x.adults+fl.child*x.children+fl.infant*x.infants);
  const visa=tppMoney((p.visa_adult||0)*x.adults+(p.visa_child??p.visa_adult??0)*x.children);
  const cost=tppMoney(land+flight+visa);
  const mType=p.margin_type||cfg.margin_type, mVal=p.margin_value!=null&&p.margin_value!==''?Number(p.margin_value):Number(cfg.margin_value)||0;
  const heads=x.adults+x.children;
  const margin=tppMoney(mType==='fixed'?mVal*heads:cost*mVal/100);
  const total=tppMoney(cost+margin);
  const lines=[{label:'Land (hotel, transfers, tours)',amount:land}];
  if(p.flight_mode!=='none') lines.push({label:live?'Flights (live fare)':'Flights',amount:flight});
  if(visa) lines.push({label:'Visa',amount:visa});
  return {source:live?'live':'fixed', pax:x, lines, cost, margin, total, per_adult:heads?tppMoney(total/heads):total, fare_used:!!live,
    margin_pct:cost?tppMoney(margin/cost*100):0};
}
// What staff (not managers) may see of a price.
export function tppPublicPrice(pr){ if(!pr) return pr; const {cost,margin,margin_pct,lines,...rest}=pr; return {...rest, lines:[{label:"Package price",amount:rest.total}]}; }

/* ── 2 · package builder from one sentence ── */
const NUMW={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12,fourteen:14,fifteen:15};
const n_=s=>{ const v=String(s||'').toLowerCase(); return NUMW[v]??Number(v); };
export function tppParseRequest(text){
  const t=` ${String(text||'').toLowerCase().replace(/[,;]/g,' ')} `;
  const num='(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|fifteen)';
  const pick=re=>{ const m=new RegExp(re,'i').exec(t); return m?n_(m[1]):0; };
  let nights=pick(`${num}\\s*(?:n\\b|nights?)`);
  const days=pick(`${num}\\s*(?:d\\b|days?)`);
  if(!nights && days) nights=Math.max(0,days-1);
  const adults=pick(`${num}\\s*(?:adults?|pax|persons?|people|guests?)`)||(/\bcouple\b/.test(t)?2:0);
  const children=pick(`${num}\\s*(?:child(?:ren)?|kids?)`);
  const infants=pick(`${num}\\s*(?:infants?|babies|baby)`);
  const fam=/\bfamily of\s+(\d{1,2})\b/.exec(t);
  const bud=/(?:budget|under|below|within|max)\s*(?:of\s*)?(?:rs\.?|inr|₹|aed|qar|sar|usd|\$)?\s*([\d.]+)\s*(k|l|lakh|lac)?/i.exec(t);
  let budget=0;
  if(bud){ budget=Number(bud[1])||0; const u=(bud[2]||'').toLowerCase(); if(u==='k') budget*=1000; if(u==='l'||u==='lakh'||u==='lac') budget*=100000; }
  const stop=new Set(['days','day','nights','night','adults','adult','kids','kid','children','child','infant','infants','budget','under','trip','tour','package','packages','holiday','for','with','and','the','a','to','in','of','family','couple','pax','people','persons','please','pls','plan','want','need','looking','days','from','under','below','within','max','rs','inr','aed','qar','sar','usd','k','l','lakh','lac','honeymoon','me','us','we','i','my','our','any','show','give','send']);
  const words=norm(text).split(' ').filter(w=>w.length>2&&!stop.has(w)&&!/^\d/.test(w)&&!NUMW[w]);
  return {nights, adults:adults||(fam?Math.max(1,Number(fam[1])-children-infants):0), children, infants, budget, words};
}
// Up to 3 packages that fit the request, best first (destination words, then nights, then budget).
export function tppBuildOptions(req,packages,priceFor){
  const scored=[];
  for(const p of packages||[]){
    const hay=norm(`${p.name} ${p.destination} ${p.keywords||''} ${p.region||''}`);
    const hits=req.words.filter(w=>hay.split(' ').includes(w)||(w.length>=5&&hay.includes(w))).length;
    if(req.words.length && !hits) continue;
    const pn=Number(p.nights)||0;
    const nightGap=req.nights&&pn?Math.abs(pn-req.nights):req.nights?3:0;
    const price=priceFor(p);
    const overBudget=req.budget&&price?.total>req.budget;
    scored.push({pkg:p, price, score:hits*10-nightGap*2-(overBudget?6:0), over_budget:!!overBudget, night_gap:nightGap});
  }
  return scored.sort((a,b)=>b.score-a.score||(a.price?.total||0)-(b.price?.total||0)).slice(0,3);
}
export function tppOptionsText(req,opts,currency){
  if(!opts.length) return '';
  const m=v=>`${currency?currency+' ':''}${Number(v||0).toLocaleString('en-US',{maximumFractionDigits:0})}`;
  const who=[req.adults?`${req.adults} adult${req.adults>1?'s':''}`:'',req.children?`${req.children} child${req.children>1?'ren':''}`:'',req.infants?`${req.infants} infant${req.infants>1?'s':''}`:''].filter(Boolean).join(', ');
  const lines=opts.map((o,i)=>{ const n=Number(o.pkg.nights)||0; return `${i+1}. *${String(o.pkg.name).trim()}*${n?` — ${n}N/${n+1}D`:''} — *${m(o.price.total)}*${o.price.fare_used?' (today\'s fare)':''}${o.over_budget?' _(above budget)_':''}`; });
  return `✨ *${opts.length} option${opts.length>1?'s':''} for you*${who?` — ${who}`:''}:\n\n${lines.join('\n')}\n\nReply with the number to get the full itinerary and book.`;
}

/* ── 3 · allotments ── */
export function tppCleanAllotment(b,prev={}){
  const o={...prev};
  if('package_id' in b) o.package_id=clip(b.package_id,40);
  if('package_name' in b) o.package_name=clip(b.package_name,160);
  for(const k of ['depart_date','return_date','release_date']) if(k in b) o[k]=tppDay(b[k]);
  if('seats_total' in b) o.seats_total=int(b.seats_total,0,5000);
  if('rooms_total' in b) o.rooms_total=int(b.rooms_total,0,2000);
  for(const k of ['airline','pnr','hotel','notes','guide_name','guide_phone','boarding_point']) if(k in b) o[k]=clip(b[k],k==='notes'?600:120);
  // Its own price per head (blank = the package's price) — each departure date can sell at its own.
  for(const k of ['price_adult','price_child','price_infant']) if(k in b){ const v=String(b[k]??'').trim(); o[k]=v===''?'':pos(v); }
  if('status' in b) o.status=['open','closed','departed'].includes(b.status)?b.status:'open';
  if(!o.package_id) return {error:'Choose the package.'};
  if(!o.depart_date) return {error:'Departure date is required.'};
  if(o.return_date && o.return_date<o.depart_date) return {error:'Return date is before the departure date.'};
  if(o.release_date && o.release_date>o.depart_date) return {error:'Release date must be on or before the departure date.'};
  if(!o.seats_total) return {error:'How many seats are in this allotment?'};
  return {allotment:o};
}
export function tppAllotmentStats(a,used={pax:0,rooms:0},today=new Date().toISOString().slice(0,10),cfg=TPP_DEFAULT_CONFIG){
  const seats_left=Math.max(0,(a.seats_total||0)-(used.pax||0));
  const rooms_left=a.rooms_total?Math.max(0,a.rooms_total-(used.rooms||0)):null;
  const days_to_release=a.release_date?tppDaysBetween(today,a.release_date):null;
  const days_to_departure=a.depart_date?tppDaysBetween(today,a.depart_date):null;
  const release_warn=days_to_release!=null&&days_to_release>=0&&days_to_release<=cfg.release_warn_days&&seats_left>0;
  return {seats_left, rooms_left, sold:used.pax||0, days_to_release, days_to_departure, release_warn,
    fill_pct:a.seats_total?Math.round((used.pax||0)/a.seats_total*100):0,
    scarcity:seats_left>0&&seats_left<=Math.max(4,Math.ceil((a.seats_total||0)*0.15))};
}

/* ── 5 · interest score ── */
export const TPP_EVENT_WEIGHTS={asked:10, details:15, media:8, pdf:20, quoted:25, enquire:35, booked:100, review:5};
export const TPP_EVENT_KINDS=Object.keys(TPP_EVENT_WEIGHTS);
// Events fade with a 14-day half-life, so a lead who asked twice last month is cooler than one
// who opened the PDF today.
export function tppInterestScore(events,now=Date.now(),cfg=TPP_DEFAULT_CONFIG){
  let s=0, last='';
  for(const e of events||[]){
    const w=TPP_EVENT_WEIGHTS[e.kind]||0; if(!w) continue;
    const ageDays=Math.max(0,(now-Date.parse(e.at))/86400000);
    s+=w*Math.pow(0.5,ageDays/14);
    if(!last||e.at>last) last=e.at;
  }
  const score=Math.min(100,Math.round(s));
  const booked=(events||[]).some(e=>e.kind==='booked');
  return {score, stage:booked?'booked':score>=cfg.hot_score?'hot':score>=cfg.warm_score?'warm':'cold', last_at:last};
}

/* ── 6 · Meta CAPI per package ── */
// Each stage goes to Meta once per lead and package (sendMetaCapiEvent dedupes on lead + key).
export function tppCapiEvent(kind,pkgId,value=0,currency=''){
  const map={details:'ViewContent', pdf:'ViewContent', quoted:'AddToCart', enquire:'InitiateCheckout', booked:'Purchase'};
  const name=map[kind]; if(!name) return null;
  const stage=kind==='pdf'?'details':kind;
  return {eventKey:`funnel:pkg_${stage}_${String(pkgId).replace(/[^\w-]/g,'').slice(0,30)}`, extra:{eventName:name, ...(value?{value:tppMoney(value),currency}:{})}};
}

/* ── 7 · ops tasks a booking creates ── */
export function tppOpsTasks(booking,{features={},visa=null,trip=null}={}){
  const pax=Number(booking?.pax)||0, t=[];
  t.push({key:'passports', label:`Collect ${pax} passport ${pax===1?'copy':'copies'}`});
  t.push({key:'rooming', label:'Add to the rooming list'});
  if(booking?.flight) t.push({key:'ticket', label:'Issue / name the air tickets'});
  if(features.visa_attach && visa) t.push({key:'visa', label:`Visa: ${visa.visa_country||''} ${visa.visa_type||''}`.trim(), data:{visa_id:visa.Id??visa.id??'', processing_time:visa.processing_time||'', documents:visa.required_documents||''}});
  t.push({key:'id_cards', label:'Print traveller ID cards'});
  if(features.instalments && booking?.instalments) t.push({key:'instalments', label:'Instalment plan shared with the customer'});
  if(features.trip_messages && trip?.days) t.push({key:'trip_messages', label:`${trip.days} day-by-day WhatsApp messages scheduled`});
  t.push({key:'final_docs', label:'Send final travel documents'});
  return t;
}

/* ── 8 · visa matching ── */
const COUNTRY_HINTS={
  'saudi arabia':['saudi','makkah','mecca','madinah','medina','jeddah','riyadh','umrah','hajj','ksa'],
  'united arab emirates':['uae','dubai','abu dhabi','sharjah','emirates'],
  'malaysia':['malaysia','kuala lumpur','langkawi','penang','genting'],
  'singapore':['singapore'],'thailand':['thailand','bangkok','phuket','pattaya','krabi'],
  'indonesia':['indonesia','bali','jakarta'],'vietnam':['vietnam','hanoi','ho chi minh','da nang'],
  'turkey':['turkey','turkiye','istanbul','cappadocia'],'azerbaijan':['azerbaijan','baku'],
  'georgia':['georgia','tbilisi'],'egypt':['egypt','cairo'],'qatar':['qatar','doha'],
  'oman':['oman','muscat','salalah'],'sri lanka':['sri lanka','colombo'],'maldives':['maldives'],
  'united kingdom':['uk','london','united kingdom','england','scotland'],'schengen':['europe','paris','switzerland','italy','germany','schengen','france','spain'],
  'japan':['japan','tokyo'],'china':['china','beijing','shanghai'],'kazakhstan':['kazakhstan','almaty'],'uzbekistan':['uzbekistan','tashkent','samarkand'],
};
export function tppMatchVisa(pkg,visas){
  if(String(pkg?.region||'').toLowerCase()==='domestic') return null;
  const hay=` ${norm(`${pkg?.destination||''} ${pkg?.name||''}`)} `;
  const live=(visas||[]).filter(v=>String(v.status||'active').toLowerCase()!=='inactive');
  for(const v of live){
    const country=norm(v.visa_country); if(!country) continue;
    const entry=COUNTRY_HINTS[country]||Object.entries(COUNTRY_HINTS).find(([,h])=>h.includes(country))?.[1]||[];
    const hints=[country,...entry];
    if(hints.some(h=>hay.includes(` ${h} `)||hay.includes(` ${h}`))) return v;
  }
  return null;
}

/* ── 9 · P&L ── */
export function tppPnl(bookings){
  const by=new Map();
  for(const b of bookings||[]){
    if(b.status==='cancelled') continue;
    const k=`${b.package_id}|${b.depart_date||''}`;
    const r=by.get(k)||{package_id:b.package_id, package_name:b.package_name, depart_date:b.depart_date, bookings:0, pax:0, sold:0, cost:0, commission:0, collected:0};
    r.bookings++; r.pax+=Number(b.pax)||0; r.sold+=Number(b.total)||0; r.cost+=Number(b.cost)||0;
    r.commission+=Number(b.commission)||0; r.collected+=Number(b.collected)||0;
    by.set(k,r);
  }
  const rows=[...by.values()].map(r=>({...r, sold:tppMoney(r.sold), cost:tppMoney(r.cost), commission:tppMoney(r.commission), collected:tppMoney(r.collected),
    profit:tppMoney(r.sold-r.cost-r.commission), margin_pct:r.sold?tppMoney((r.sold-r.cost-r.commission)/r.sold*100):0, due:tppMoney(r.sold-r.collected)}));
  rows.sort((a,b)=>String(a.depart_date).localeCompare(String(b.depart_date)));
  const t=rows.reduce((s,r)=>({sold:s.sold+r.sold,cost:s.cost+r.cost,commission:s.commission+r.commission,profit:s.profit+r.profit,collected:s.collected+r.collected,due:s.due+r.due,pax:s.pax+r.pax}),{sold:0,cost:0,commission:0,profit:0,collected:0,due:0,pax:0});
  return {rows, totals:Object.fromEntries(Object.entries(t).map(([k,v])=>[k,k==='pax'?v:tppMoney(v)]))};
}

/* ── 10 · instalments ── */
// Deposit today, then equal monthly payments, the last one at least `last_due_days_before` days
// before departure. Rounding goes into the last payment so the plan always adds up to the total.
export function tppInstalmentPlan({total,depart_date,start=new Date().toISOString().slice(0,10),deposit_pct=25,deposit=null,months=3,last_due_days_before=14}){
  const T=pos(total); if(!T) return {error:'The booking has no total to split.'};
  const dep=deposit!=null&&deposit!==''?Math.min(T,pos(deposit)):tppMoney(T*int(deposit_pct,0,100)/100);
  const latest=tppDay(depart_date)?tppAddDays(depart_date,-last_due_days_before):'';
  let n=int(months,1,24);
  const dueFor=i=>{ const d=new Date(start+'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth()+i); return d.toISOString().slice(0,10); };
  if(latest){ while(n>1 && dueFor(n)>latest) n--; }
  const rest=tppMoney(T-dep), each=Math.floor(rest/n*100)/100;
  const rows=[];
  if(dep>0) rows.push({seq:0, due_on:start, amount:dep, label:'Deposit'});
  for(let i=1;i<=n;i++){
    let due=dueFor(i); if(latest && due>latest) due=latest<start?start:latest;
    rows.push({seq:i, due_on:due, amount:i===n?tppMoney(rest-each*(n-1)):each, label:`Instalment ${i}`});
  }
  return {rows:rows.filter(r=>r.amount>0), total:T};
}
export function tppInstalmentStatus(rows,today=new Date().toISOString().slice(0,10)){
  return (rows||[]).map(r=>{
    const paid=Number(r.paid_amount)||0, due=tppMoney((Number(r.amount)||0)-paid);
    return {...r, outstanding:due, state:due<=0?'paid':r.due_on<today?'overdue':tppDaysBetween(today,r.due_on)<=3?'due_soon':'upcoming'};
  });
}

/* ── 11 · day-by-day trip messages ── */
const ICON={flight:'✈️',hotel:'🏨',meal:'🍽️',transfer:'🚐',activity:'📍',sightseeing:'📍'};
export function tppParseDays(raw){
  let d=raw; if(typeof d==='string'){ try{ d=JSON.parse(d); }catch(e){ d=[]; } }
  return (Array.isArray(d)?d:[]).map((x,i)=>({day_no:Number(x?.day_no)||i+1, title:clip(x?.title,120), description:clip(x?.description,500),
    items:(Array.isArray(x?.items)?x.items:[]).map(it=>({type:String(it?.type||'activity'), time:clip(it?.time,10), description:clip(it?.description,200)})).filter(it=>it.description)}))
    .filter(x=>x.title||x.description||x.items.length);
}
export function tppTripSchedule(days,allot,{agency='',name=''}={}){
  if(!tppDay(allot?.depart_date)) return [];
  return (days||[]).map(d=>{
    const date=tppAddDays(allot.depart_date,(Number(d.day_no)||1)-1);
    const lines=[`🌅 *Day ${d.day_no}${d.title?` – ${d.title}`:''}*`];
    if(d.description) lines.push(d.description);
    for(const it of d.items||[]) lines.push(`${ICON[it.type]||'•'} ${it.time?it.time+' ':''}${it.description}`);
    if(allot.guide_name||allot.guide_phone) lines.push('',`👤 Your guide: ${[allot.guide_name,allot.guide_phone].filter(Boolean).join(' · ')}`);
    if(agency) lines.push('',`— ${agency}`);
    return {day_no:d.day_no, date, text:`${name?`Good morning ${name}! `:''}${lines.join('\n')}`.slice(0,1500)};
  });
}

/* ── 13 · reviews → rating ── */
export function tppRating(reviews){
  const r=(reviews||[]).filter(x=>Number(x.rating)>=1);
  if(!r.length) return {avg:0,count:0,stars:''};
  const avg=Math.round(r.reduce((s,x)=>s+Number(x.rating),0)/r.length*10)/10;
  return {avg, count:r.length, stars:'⭐'.repeat(Math.round(avg))};
}
export function tppReviewFromText(text){
  const t=String(text||'').trim(); const m=/^\s*([1-5])(?:\s*(?:\/\s*5|stars?|⭐+))?\b/i.exec(t)||/^(⭐{1,5})/.exec(t);
  if(!m) return null;
  const rating=m[1].startsWith('⭐')?m[1].length:Number(m[1]);
  return {rating, comment:clip(t.slice(m[0].length).replace(/^[\s,.\-–:]+/,''),500)};
}

/* ── 14 · repeat-traveller offers ── */
// Travellers whose last trip ended at least `afterDays` ago get the best-fitting package they have
// not done yet: same region first, then their own package's newer departures.
export function tppRepeatCandidates(bookings,packages,openAllots,{today=new Date().toISOString().slice(0,10),afterDays=180}={}){
  const byPhone=new Map();
  for(const b of bookings||[]){
    if(b.status==='cancelled'||!b.phone) continue;
    const end=b.return_date||b.depart_date; if(!end) continue;
    const cur=byPhone.get(b.phone);
    if(!cur||end>cur.end) byPhone.set(b.phone,{...b,end,done:new Set([...(cur?.done||[]),String(b.package_id)])});
    else cur.done.add(String(b.package_id));
  }
  const pkgById=new Map((packages||[]).map(p=>[String(p.Id??p.id),p]));
  const upcoming=(openAllots||[]).filter(a=>a.depart_date>today && a.seats_left>0);
  const out=[];
  for(const [phone,b] of byPhone){
    if(b.end>today||tppDaysBetween(b.end,today)<afterDays) continue;
    const last=pkgById.get(String(b.package_id));
    const region=String(last?.region||'').toLowerCase();
    const notDone=upcoming.filter(a=>!b.done.has(String(a.package_id)));
    const pick=notDone.find(a=>region&&String(pkgById.get(String(a.package_id))?.region||'').toLowerCase()===region)||notDone[0]
      ||upcoming.find(a=>String(a.package_id)===String(b.package_id));
    if(!pick) continue;
    out.push({phone, name:b.name, last_package:b.package_name, last_trip:b.end, days_since:tppDaysBetween(b.end,today),
      offer:{allotment_id:pick.id, package_id:pick.package_id, package_name:pick.package_name, depart_date:pick.depart_date, seats_left:pick.seats_left}});
  }
  return out.sort((a,b)=>b.days_since-a.days_since);
}

/* ── 15 · demand funnel ── */
export function tppFunnel(events,bookings,packages){
  const pk=new Map((packages||[]).map(p=>[String(p.Id??p.id),{package_id:String(p.Id??p.id), name:String(p.name||''), leads:new Set(), asked:0, viewed:0, quoted:0, enquired:0, booked:0, pax:0, revenue:0}]));
  const row=id=>{ const k=String(id); if(!pk.has(k)) pk.set(k,{package_id:k,name:'(removed package)',leads:new Set(),asked:0,viewed:0,quoted:0,enquired:0,booked:0,pax:0,revenue:0}); return pk.get(k); };
  for(const e of events||[]){
    const r=row(e.package_id); if(e.phone) r.leads.add(e.phone);
    if(e.kind==='asked') r.asked++; else if(['details','pdf','media'].includes(e.kind)) r.viewed++;
    else if(e.kind==='quoted') r.quoted++; else if(e.kind==='enquire') r.enquired++;
  }
  for(const b of bookings||[]){ if(b.status==='cancelled') continue; const r=row(b.package_id); r.booked++; r.pax+=Number(b.pax)||0; r.revenue+=Number(b.total)||0; }
  return [...pk.values()].map(r=>{
    const leads=r.leads.size;
    const conv=leads?Math.round(r.booked/leads*1000)/10:0;
    const flag=leads>=5&&r.booked===0?'interest_no_bookings':r.quoted>=3&&r.booked===0?'quoted_not_booked':'';
    return {...r, leads, conversion_pct:conv, revenue:tppMoney(r.revenue), flag};
  }).filter(r=>r.leads||r.booked).sort((a,b)=>b.leads-a.leads||b.booked-a.booked);
}

/* ── 16 · sub-agents ── */
export function tppCleanSubagent(b,prev={}){
  const o={...prev};
  if('name' in b) o.name=clip(b.name,120);
  if('phone' in b) o.phone=String(b.phone||'').replace(/[^\d+]/g,'').slice(0,20);
  if('commission_pct' in b) o.commission_pct=Math.min(100,pos(b.commission_pct));
  if('code' in b) o.code=String(b.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,12);
  if('active' in b) o.active=b.active===false||b.active==='false'||b.active===0?0:1;
  if(!o.name) return {error:'Sub-agent name is required.'};
  if(!o.code) o.code=o.name.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6)||'AGENT';
  return {subagent:o};
}
export function tppCommission(total,pct){ return tppMoney(pos(total)*Math.min(100,pos(pct))/100); }

/* ── WhatsApp ── */
export const TPP_WA_EVENTS=['release_alert','instalment_due','trip_day','review_request','repeat_offer','broadcast','booking_confirmed','payment_receipt','balance_reminder','invoice'];
export function tppPhone(raw,cc=''){
  let d=String(raw||'').replace(/[^\d+]/g,'');
  if(d.startsWith('+')) d=d.slice(1); else if(d.startsWith('00')) d=d.slice(2);
  else if(cc && d.length<=10) d=cc+d.replace(/^0+/,'');
  d=d.replace(/\D/g,'');
  return d.length>=8&&d.length<=15?d:'';
}
// A plain text message, or the approved template when one is set for this event (needed outside
// WhatsApp's 24-hour window). The template gets the message text as its one body parameter.
export function tppWaMessage(cfg,event,to,text){
  const t=cfg?.templates?.[event];
  if(t?.name) return {messaging_product:'whatsapp', to, type:'template', template:{name:t.name, language:{code:t.lang||'en'}, components:[{type:'body', parameters:[{type:'text', text:String(text).replace(/\s*\n+\s*/g,' · ').slice(0,1000)}]}]}};
  return {messaging_product:'whatsapp', to, type:'text', text:{body:String(text).slice(0,4000), preview_url:false}};
}
export function tppMoneyText(v,cur){ return `${cur?cur+' ':''}${Number(v||0).toLocaleString('en-US',{maximumFractionDigits:2})}`; }
