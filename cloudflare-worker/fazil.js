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
// contract: only for roles that may see costs (fazil-library.js).
export const FD_KINDS={package:{public:true}, brochure:{public:true}, fare:{public:true}, contract:{}, cover:{public:true, image:true}, photo:{image:true}, other:{}};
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

/* ═════════ Fares (storage in fazil-fares.js) ═════════ */
export const FD_FARE_SOURCES=['group','special'];
/* Seats left = total − booked − held; a hold whose time is over no longer counts.
   state: open, limited (few left), full, expired, closed (by hand). Only open and limited are offered. */
export function fdFareState({total=null, booked=0, held=0, expires_at='', deadline='', departure='', closed=false}, now){
  const left=total==null?null:Math.max(0, total-booked-held), today=now.slice(0,10), past=d=>!!d&&d.slice(0,10)<today;
  const state=closed?'closed':(expires_at?expires_at<=now:past(deadline))||past(departure)?'expired':left===0?'full':left!=null&&left<total&&left<=Math.max(3, Math.ceil(total*0.2))?'limited':'open';
  return {left, state};
}
// The word the bot knows: it skips a closed fare.
export const fdFareStatus=state=>state==='open'?'available':state==='limited'?'limited':'closed';
const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!isNaN(Date.parse(v));
// What staff typed → the columns of the fare tables. A mistake comes back as {field, error}.
export function fdCleanFare(b){
  const t=(k,n=80)=>line(b?.[k],n), bad=(field,error)=>({field,error}), from=t('from'), to=t('to'), price=Number(b?.price);
  if(!from) return bad('from','Enter where the flight starts.'); if(!to) return bad('to','Enter where the flight goes.');
  if(!(price>0)) return bad('price','Enter the price per person.');
  const currency=t('currency',3).toUpperCase(); if(!/^[A-Z]{3}$/.test(currency)) return bad('currency','Choose the currency.');
  const raw=b?.total, total=raw===''||raw==null?null:Number(raw); if(total!=null&&!(Number.isInteger(total)&&total>=0&&total<=5000)) return bad('total','Enter the seats as a whole number.');
  for(const k of ['departure_date','return_date','expires_day']) if(t(k)&&!isDay(t(k))) return bad(k,'Enter a full date.');
  if(t('return_date')&&t('departure_date')&&t('return_date')<t('departure_date')) return bad('return_date','The return is before the departure.');
  const at=t('expires_at',40), ms=at?Date.parse(at):0; if(at&&isNaN(ms)) return bad('expires_day','Enter the expiry date and time.');
  return {total, expires_at:at?new Date(ms).toISOString():'', fields:{sector:`${from} → ${to}`, from_city:from, to_city:to, fare_price:m2(price), currency, airline:t('airline'), flight_number:t('flight_number',40), departure_date:t('departure_date')||null, return_date:t('return_date')||null,
    departure_time:t('departure_time',10), arrival_time:t('arrival_time',10), baggage_allowance:t('baggage_allowance'), cabin_class:t('cabin_class',30), fare_type:t('fare_type',30), remarks:text(b?.remarks,1500), booking_deadline:at?t('expires_day')||new Date(ms).toISOString().slice(0,10):null}};
}

/* ═════════ Hotels, houseboats and supplier contracts (storage in fazil-contracts.js) ═════════ */
export const FD_MEALS=['room_only','breakfast','half_board','full_board','all_inclusive'], FD_WEEKEND=[5,6];      // Friday and Saturday nights, until the account chooses
export const fdAddDays=(d, n)=>new Date(Date.parse(d+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
export const fdDaysLeft=(end, today)=>Math.round((Date.parse(end)-Date.parse(today))/864e5);
const same=(a, b)=>String(a||'').trim().toLowerCase()===String(b||'').trim().toLowerCase(), within=(r, d)=>r.from_date<=d&&d<=r.to_date;
const span=r=>Math.round((Date.parse(r.to_date)-Date.parse(r.from_date))/864e5);

/* The supplier's cost for each night. A date that is not available gives no rate, and the reason. Then: a
   contract that is active that night, the shortest season that matches, and a weekend (or weekday) row before
   an all-days row. Two rows that are still equal: the contract that started last. No row: staff enter the cost.
   trip 'day' = a houseboat day cruise on the first date. */
export function fdStayNights({contracts=[], dates=[], room='', meal='', trip='night', from, to, weekend=FD_WEEKEND}){
  const out=[], n=trip==='day'?1:Math.max(0, Math.min(90, fdDaysLeft(to, from)));
  for(let i=0; i<n; i++){
    const date=fdAddDays(from, i), wk=weekend.includes(new Date(date).getUTCDay()), live=contracts.filter(c=>c.start_date<=date&&date<=c.end_date), ids=new Set([0, ...live.map(c=>Number(c.id))]);
    const units=dates.filter(d=>!d.blackout&&!Number(d.contract_id)&&within(d, date)).at(-1)?.units??null, night={date, weekend:wk, units}, off=dates.find(d=>d.blackout&&ids.has(Number(d.contract_id))&&within(d, date));
    if(off){ out.push({...night, status:'blackout', reason:off.reason||'Not available on this date'}); continue; }
    const hit=live.flatMap(c=>c.rates.filter(r=>within(r, date)&&same(r.room, room)&&r.meal===meal&&r.trip===trip&&(r.day_type==='all'||r.day_type===(wk?'weekend':'weekday'))).map(r=>({c, r})))
      .sort((a, b)=>span(a.r)-span(b.r)||(a.r.day_type==='all')-(b.r.day_type==='all')||b.c.start_date.localeCompare(a.c.start_date)||b.c.id-a.c.id)[0];
    out.push(hit?{...night, status:'rate', contract_id:hit.c.id, rate_id:hit.r.id, season:hit.r.season, day_type:hit.r.day_type, currency:hit.c.currency, cost:hit.r.cost, extra_bed:hit.r.extra_bed, child_bed:hit.r.child_bed, child_nobed:hit.r.child_nobed}
      :{...night, status:'manual', reason:live.length?'No rate in the contract for this night':'No contract on this night'});
  }
  return out;
}
/* The whole stay. Currencies are never added together. An extra that the contract has no price for is named in
   missing: no price is not the same as free. */
export function fdStayTotal(nights, {rooms=1, extra_bed=0, child_bed=0, child_nobed=0}={}){
  const total={}, missing=new Set(), more={extra_bed, child_bed, child_nobed};
  for(const x of nights){ if(x.status!=='rate') continue; let sum=x.cost*rooms; for(const k in more) if(more[k]>0) x[k]==null?missing.add(k):sum+=x[k]*more[k]; total[x.currency]=m2((total[x.currency]||0)+sum); }
  const units=nights.map(x=>x.units).filter(u=>u!=null), least=units.length?Math.min(...units):null;
  return {total, missing:[...missing], units:least, status:nights.some(x=>x.status==='blackout')?'blackout':least!=null&&least<rooms?'full':nights.every(x=>x.status==='rate')&&!missing.size?'ok':'part'};
}

// A contract as typed → what is stored. A mistake comes back as {error, field} or {error, row} (row of rates or dates, from 1).
export function fdCleanContract(b){
  const bad=(error, x={})=>({error, ...x}), d=v=>line(v,10), start=d(b?.start_date), end=d(b?.end_date), currency=line(b?.currency,3).toUpperCase(), L=x=>Array.isArray(x)?x:[];
  if(!isDay(start)) return bad('Enter the first day of the contract.', {field:'start_date'}); if(!isDay(end)) return bad('Enter the last day of the contract.', {field:'end_date'});
  if(end<start) return bad('The last day is before the first day.', {field:'end_date'}); if(!/^[A-Z]{3}$/.test(currency)) return bad('Choose the currency.', {field:'currency'});
  if(L(b.rates).length>300||L(b.dates).length>200) return bad('This contract has too many rows. Split it into two contracts.');
  const rates=[], dates=[], seen=new Map();
  for(const [i, r] of L(b.rates).entries()){
    const row=i+1, at=(field, error)=>bad(`Rate ${row}: ${error}`, {row, field, part:'rates'}), num=k=>r?.[k]===''||r?.[k]==null?null:Number(r[k]);
    const x={room:line(r?.room,80), meal:FD_MEALS.includes(r?.meal)?r.meal:'', trip:r?.trip==='day'?'day':'night', season:line(r?.season,60), from_date:d(r?.from_date)||start, to_date:d(r?.to_date)||end, day_type:['weekday','weekend'].includes(r?.day_type)?r.day_type:'all', cost:num('cost'), extra_bed:num('extra_bed'), child_bed:num('child_bed'), child_nobed:num('child_nobed')};
    if(!x.room) return at('room', 'enter the room type.'); if(!isDay(x.from_date)) return at('from_date', 'enter a full date.'); if(!isDay(x.to_date)) return at('to_date', 'enter a full date.');
    if(x.to_date<x.from_date) return at('to_date', 'the last day is before the first day.'); if(x.from_date<start) return at('from_date', 'this is before the contract starts.'); if(x.to_date>end) return at('to_date', 'this is after the contract ends.');
    if(!(x.cost>0)) return at('cost', 'enter the cost.');
    for(const k of ['cost','extra_bed','child_bed','child_nobed']) if(x[k]!=null){ if(!(x[k]>=0)) return at(k, 'enter an amount.'); x[k]=m2(x[k]); }
    const key=[x.room.toLowerCase(), x.meal, x.trip, x.from_date, x.to_date, x.day_type].join('|'); if(seen.has(key)) return at('room', `this is the same room, meals and dates as rate ${seen.get(key)}. Remove one of them.`); seen.set(key, row); rates.push(x);
  }
  for(const [i, r] of L(b.dates).entries()){ const x=fdCleanDate({...r, blackout:true}); if(x.error) return bad(`Date ${i+1}: ${x.error}`, {row:i+1, field:x.field, part:'dates'}); dates.push(x); }
  return {start_date:start, end_date:end, currency, ref:line(b?.ref,80), terms:text(b?.terms), child_terms:text(b?.child_terms), rates, dates};
}
// Dates a stay is not available, or how many units the supplier has.
export function fdCleanDate(b){
  const from_date=line(b?.from_date,10), to_date=line(b?.to_date,10)||from_date, blackout=b?.blackout?1:0, units=blackout?null:Number(b?.units);
  if(!isDay(from_date)) return {error:'Enter the first date.', field:'from_date'}; if(!isDay(to_date)||to_date<from_date) return {error:'The last date must not be before the first.', field:'to_date'};
  if(!blackout&&(b?.units===''||b?.units==null||!Number.isInteger(units)||units<0||units>999)) return {error:'Enter how many are available.', field:'units'};
  return {from_date, to_date, blackout, units, reason:line(b?.reason,160)};
}
// The extras of a stay; name, place, rooms and customer price are in ta_properties.
export const fdCleanStay=b=>({...Object.fromEntries(['contact','phone','email','check_in','check_out','bedrooms','ac','route','trips'].map(k=>[k, line(b?.[k],160)])), meals:(Array.isArray(b?.meals)?b.meals:String(b?.meals||'').split(',')).filter(m=>FD_MEALS.includes(m)), notes:text(b?.notes,2000)});
