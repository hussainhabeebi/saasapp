// Fazil Desk (fazil.ai's own dashboard, frontend/fazil-desk.html): the rules only, no storage.
// Routes and tables are in fazil-routes.js.
import {m2, day, tfSummaries, tfSupplierLedger, tfRoleFor} from './travel-accounts.js';

export const FD_SKIN='fazil-desk';

// Owner, admin and general manager = manager; then the role given in Trip Accounts; everyone else = sales.
export const fdRole=(c, email, settings)=>tfRoleFor(c, email, settings);
export const fdSeesMoney=role=>role==='manager'||role==='accounts';

const SOLD=['advance_paid','confirmed','completed'];
// The day a trip was confirmed: its invoice day, else the day its status last changed.
export const fdConfirmedOn=t=>day(t.invoice_date)||day(t.status_at);
const put=(o,c,n)=>{ if(n) o[c]=m2((o[c]||0)+n); };

/* This month's confirmed sales and margin, and what is owed to suppliers.
   Quoted trips are never sales. Amounts are kept per currency and never added across currencies.
   A trip with a sale but no cost would show its whole price as margin, so it is left out of the
   margin and counted in no_cost. */
export function fdMoney(data, settings, {currency='', today=''}={}){
  const home=String(currency||'').toUpperCase(), month=today.slice(0,7), sums=tfSummaries(data, settings);
  const out={month, sales:{}, margin:{}, supplier_due:{}, trips:0, no_cost:0, overdue_bills:0};
  for(const t of data.trips){
    if(!SOLD.includes(String(t.status||''))||fdConfirmedOn(t).slice(0,7)!==month) continue;
    const s=sums.get(Number(t.trip_id)), v=s?.recorded?{sales:s.sales, costs:s.costs, profit:s.profit, c:home}
      :{sales:m2(t.quote_sell), costs:m2(t.quote_cost), profit:m2(t.quote_sell-t.quote_cost), c:String(t.currency||home).toUpperCase()};
    out.trips++; put(out.sales, v.c, v.sales);
    if(v.sales>0&&!(v.costs>0)) out.no_cost++; else put(out.margin, v.c, v.profit);
  }
  for(const s of data.suppliers) for(const b of tfSupplierLedger(s, data).open){ put(out.supplier_due, home, b.open); if(b.due&&b.due<today) out.overdue_bills++; }
  return out;
}

// Bookings the supplier has not confirmed yet, on trips that are going ahead.
export function fdToConfirm(services, trips){
  const by=new Map(trips.map(t=>[Number(t.trip_id), t])), out={hotel:0, houseboat:0, other:0};
  for(const s of services){
    const t=by.get(Number(s.trip_id));
    if(!t||!['advance_paid','confirmed'].includes(String(t.status))||t.closed_at||!['to_book','requested'].includes(s.confirm_status)) continue;
    out[s.type==='hotel'||s.type==='houseboat'?s.type:'other']++;
  }
  return out;
}

/* ═════════ Library and packages (storage in fazil-library.js) ═════════ */
// The same test as the menu (hasModule in fazil-desk.js): a login limited to some modules needs 'agency'.
export function fdCanLibrary(c, email){
  const e=String(email||'').trim().toLowerCase(); if(!e||e===String(c?.authentik_email||'').trim().toLowerCase()) return true;
  let p={}; try{ p=JSON.parse(c?.team_permissions||'{}')||{}; }catch(x){ return false; }
  const k=Object.keys(p).find(x=>x.trim().toLowerCase()===e), mods=k?p[k]?.modules:null;
  return !Array.isArray(mods)||mods.includes('agency');
}
// public: may have a link that opens without a login. An internal document never gets one.
export const FD_KINDS={package:{public:true}, brochure:{public:true}, fare:{public:true}, cover:{public:true, image:true}, photo:{image:true}, other:{}};
export const FD_POLICY_TYPES=['cancellation','refund','payment','booking','exclusions','terms'];
export const FD_MAX_FILE=20*1024*1024, FD_MAX_IMAGE=5*1024*1024;      // WhatsApp takes pictures up to 5 MB

// What the file really is, from its first bytes: a name or a stated type can be wrong.
export function fdFileType(b){
  const s=String.fromCharCode(...b.slice(0,12));
  if(s.startsWith('%PDF-')) return ['application/pdf','pdf'];
  if(b[0]===0xFF&&b[1]===0xD8&&b[2]===0xFF) return ['image/jpeg','jpg'];
  if(s.startsWith('\x89PNG')) return ['image/png','png'];
  return null;
}
const line=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n), text=(v,n=4000)=>String(v??'').replace(/\r/g,'').trim().slice(0,n);

/* A package's day plan, policies and PDF choice as they are stored. A day price left empty stays empty (null):
   nothing planned is not the same as free. */
export function fdCleanPackage(d){
  const days=(Array.isArray(d?.days)?d.days:[]).slice(0,60).map(x=>{
    const p=x?.price===''||x?.price==null?null:Number(x.price);
    return {title:line(x?.title,160), text:text(x?.text), stay:line(x?.stay,160), meals:['breakfast','lunch','dinner'].filter(m=>Array.isArray(x?.meals)&&x.meals.includes(m)),
      photos:[...new Set((Array.isArray(x?.photos)?x.photos:[]).map(Number).filter(n=>Number.isInteger(n)&&n>0))].slice(0,12), price:Number.isFinite(p)&&p>=0?m2(p):null};
  });
  const policies=(Array.isArray(d?.policies)?d.policies:[]).slice(0,20).map(p=>({type:FD_POLICY_TYPES.includes(p?.type)?p.type:'terms', title:line(p?.title,120), text:text(p?.text,8000)})).filter(p=>p.title||p.text);
  return {days, policies, show_day_price:d?.show_day_price===true};
}
// The AI only puts the staff's own places in order: it answers with place numbers, one list per day.
// Anything else (an unknown number, a place missing or twice, another number of days) is refused.
export function fdArrange(places, days, answer){
  let g; try{ g=JSON.parse(String(answer||'').replace(/^[^[{]*/,'').replace(/[^\]}]*$/,'')); }catch(e){ return null; }
  if(!Array.isArray(g)) g=g?.days;
  if(!Array.isArray(g)||g.length!==days||!g.every(Array.isArray)) return null;
  const all=g.flat().map(Number);
  if(all.length!==places.length||new Set(all).size!==all.length||!all.every(n=>Number.isInteger(n)&&n>=1&&n<=places.length)) return null;
  return g.map(l=>l.map(n=>places[Number(n)-1]));
}
