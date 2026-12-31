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
