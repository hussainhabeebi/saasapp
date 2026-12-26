/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   🧳 TRIP FILE — one folder per trip: customer, dates, every service, what was charged, what each
   supplier cost, the margin, the money in and out. Only for travel-agency accounts (ta_enabled = Yes).
   Opened from a trip in the Trips tab; nothing here touches the Inbox.

   Per trip (trip_id = the NocoDB Trips row Id, the same id Trip Accounts uses):
     • services on one timeline — flight, hotel, houseboat, transfer, excursion, package, visa,
       insurance, car — each with dates, supplier, confirmation no. and a confirmation status
     • a price and a cost per service, each in its own currency (USD supplier, AED customer) with the
       rate to ours; agent (we only arrange it: tax on our fee) or principal (our own sale: tax on all)
     • the books follow on their own (trip-sync.js): each service is the trip's sale and cost lines in
       Trip Accounts, so profit per trip is always the books' profit
     • confirming the trip (Trips → status) issues the invoice; a trip with no services posts its quote
     • cancelling a service: the customer's charge, the supplier's penalty, a credit note for what the
       customer no longer owes; then refund / keep as credit, and the supplier's refund when it arrives
     • vouchers (made in the browser), a guest link, 📎 read a ticket into services

   GET  /trip-file/trip?id=                 the trip file: services, money, plan, tax, suppliers, guest link
   POST /trip-file/service {id?, trip_id, …} add or change a service (the books follow)
   POST /trip-file/service/delete {id}
   POST /trip-file/service/cancel {id, customer_charge, supplier_penalty, reason}
   POST /trip-file/confirmed {trip_id, trip_row}   the trip was confirmed / advance paid: post and invoice
   POST /trip-file/adopt {trip_id}          hand-made Trip Accounts lines → replaced by the services
   POST /trip-file/sync {trip_id}           post the services again (after rights changed, a trip reopened…)
   POST /trip-file/share {trip_id}  /share/revoke {trip_id}   guest link
   POST /trip-file/read {mime, data}        AI read of a ticket / confirmation → proposed services
   GET  /trip-file/rate?from=USD            today's rate to our currency (Live Agency's rate snapshot)
   GET  /trip-file/board?days=              services to confirm, starting soon, supplier payments due
   GET  /trip-file/public?t=                the guest page (no login; random token per trip)
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import {J,m2,day,todayIso,addDays,tfOn,tfRoleFor,tfCan,tfCanMap,tfEnsureSchema,tfLoadSettings,tfLoad,tfTripSummary,tfSupplierLedger,tfSnapFromTrip,tfUpsertSnaps,tfCancelled,tfTaxRuleFor,tfVatLines,tfCustomerKey,tfLive,TF_METHODS,TF_CREDIT} from './travel-accounts.js';
import {tfPlanFor,tfWallet,tfAgentCreditCheck} from './travel-accounts-pro.js';
import {nextNo} from './travel-accounts-routes.js';
import {accountCurrency} from './books-link.js';
import {tsSyncTrip,tsAdopt,tsLines,tsHandMade,TS_PRODUCT} from './trip-sync.js';
import {ltFxRates,ltFxRate} from './live-travel-fx.js';

export const TP_TYPES=['flight','hotel','houseboat','transfer','excursion','package','visa','insurance','car','other'];
export const TP_TYPE_LABEL={flight:'Flight',hotel:'Hotel',houseboat:'Houseboat',transfer:'Transfer',excursion:'Excursion',package:'Package',visa:'Visa',insurance:'Insurance',car:'Car rental',other:'Other'};
export const TP_PRODUCT=TS_PRODUCT;
export const TP_CONFIRM=['to_book','requested','confirmed','cancelled'];
const MAX_READ=4*1024*1024;

const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const text=(v,n=1500)=>String(v??'').replace(/\r/g,'').trim().slice(0,n);
const time=v=>{ const m=String(v||'').trim().match(/^(\d{1,2}):(\d{2})/); return m&&+m[1]<24&&+m[2]<60?`${m[1].padStart(2,'0')}:${m[2]}`:''; };
const cur3=v=>{ const c=String(v||'').trim().toUpperCase(); return /^[A-Z]{3}$/.test(c)?c:''; };
const nowIso=()=>new Date().toISOString();
const err=(status,message)=>Object.assign(new Error(message),{status});
const token=()=>{ const b=new Uint8Array(16); crypto.getRandomValues(b); return [...b].map(x=>x.toString(16).padStart(2,'0')).join(''); };

export const TP_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS tp_services (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'other', title TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '', start_time TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '', end_time TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', supplier_id INTEGER, ref TEXT NOT NULL DEFAULT '', confirm_status TEXT NOT NULL DEFAULT 'to_book', mode TEXT NOT NULL DEFAULT 'principal', cost REAL NOT NULL DEFAULT 0, sell REAL NOT NULL DEFAULT 0, supplier_due TEXT NOT NULL DEFAULT '', cost_line_id INTEGER, sale_line_id INTEGER, guest_visible INTEGER NOT NULL DEFAULT 1, guest_note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_tp_services_trip ON tp_services(client_id, trip_id)`,
  `CREATE TABLE IF NOT EXISTS tp_share (token TEXT PRIMARY KEY, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, trip_id))`,
];
// Columns added after the first release: each service's price and cost in its own currency, the amounts
// in ours, and what a cancellation changed.
export const TP_ALTERS=['sell_currency TEXT NOT NULL DEFAULT \'\'','sell_rate REAL NOT NULL DEFAULT 1','cost_currency TEXT NOT NULL DEFAULT \'\'','cost_rate REAL NOT NULL DEFAULT 1',
  'sell_base REAL','cost_base REAL','cancel_json TEXT NOT NULL DEFAULT \'\''].map(c=>`ALTER TABLE tp_services ADD COLUMN ${c}`);
const _ready=new WeakSet();
export async function tpEnsureSchema(env){
  if(_ready.has(env.DB)) return;
  await tfEnsureSchema(env);
  let ok=false; try{ await env.DB.prepare(`SELECT cancel_json, sell_base FROM tp_services LIMIT 0`).all(); await env.DB.prepare(`SELECT token FROM tp_share LIMIT 0`).all(); ok=true; }catch(e){}
  if(!ok){ await env.DB.batch(TP_SCHEMA.map(s=>env.DB.prepare(s))); for(const a of TP_ALTERS){ try{ await env.DB.prepare(a).run(); }catch(e){} } }
  _ready.add(env.DB);
}

/* ── pure rules ── */
// A service as sent from the form → the columns we store. base = our currency; a price or cost in
// another currency needs its rate, and is kept in both.
export function tpClean(b,base){
  const type=TP_TYPES.includes(b.type)?b.type:'other';
  const out={type, title:clip(b.title,160)||TP_TYPE_LABEL[type], start_date:day(b.start_date), start_time:time(b.start_time),
    end_date:day(b.end_date), end_time:time(b.end_time), location:clip(b.location,160), details:text(b.details),
    ref:clip(b.ref,60), confirm_status:TP_CONFIRM.includes(b.confirm_status)?b.confirm_status:'to_book',
    mode:b.mode==='agent'?'agent':'principal', cost:Math.max(0,m2(b.cost)), sell:Math.max(0,m2(b.sell)), supplier_due:day(b.supplier_due),
    guest_visible:b.guest_visible===false||b.guest_visible===0||b.guest_visible==='0'?0:1, guest_note:text(b.guest_note,600)};
  if(out.end_date&&out.start_date&&out.end_date<out.start_date) throw err(400,'The end date is before the start date.');
  for(const k of ['sell','cost']){
    const c=cur3(b[k+'_currency']), foreign=!!c&&c!==base, rate=Number(b[k+'_rate']);
    if(foreign&&out[k]>0&&!(rate>0)) throw err(400,`Give the ${c} → ${base} rate for the ${k==='sell'?'price':'cost'}.`);
    out[k+'_currency']=foreign?c:''; out[k+'_rate']=foreign?Math.round(rate*1e6)/1e6:1; out[k+'_base']=foreign?m2(out[k]*rate):out[k];
  }
  return out;
}
// Timeline order: dated services by date and time, undated ones last (in the order they were added).
export const tpSort=(a,b)=>(a.start_date||'9999').localeCompare(b.start_date||'9999')||(a.start_time||'99').localeCompare(b.start_time||'99')||(a.id-b.id);
const base=(s,k)=>m2(s[k+'_base']??s[k]);

// Supplier payment state of one service, from the supplier's account (payments settle the oldest bills first).
export function tpPayState(s,lines,ledgers,today=todayIso()){
  const mine=lines.filter(l=>Number(l.service_id)===Number(s.id)&&l.kind==='cost');
  const l=mine.filter(x=>x.status==='active').sort((a,b)=>b.id-a.id)[0], pend=mine.find(x=>x.status==='pending');
  if(!l){
    if(pend) return {state:'awaiting_approval', amount:m2(pend.amount)};
    if(!(base(s,'cost')>0)) return {state:'none'};
    return {state:'not_posted', due:s.supplier_due||'', overdue:!!s.supplier_due&&s.supplier_due<today};
  }
  const led=ledgers.get(Number(l.supplier_id)); const bill=led?.open?.find(b=>Number(b.id)===Number(l.id));
  const extra=pend?{change_waiting:m2(pend.amount)}:{};
  if(!bill) return {state:'paid', amount:m2(l.amount), ...extra};
  const due=bill.due||'';
  return {state:bill.open<m2(l.amount)-0.004?'part_paid':'unpaid', amount:m2(l.amount), open:m2(bill.open), due, overdue:!!due&&due<today, ...extra};
}
// Totals from the services (our currency): client total, cost, margin; agent services' margin is commission.
export function tpTotals(services){
  const act=services.filter(s=>s.status!=='deleted');
  const live=act.filter(s=>s.confirm_status!=='cancelled');
  const sell=m2(act.reduce((a,s)=>a+base(s,'sell'),0)), cost=m2(act.reduce((a,s)=>a+base(s,'cost'),0));
  const commission=m2(live.filter(s=>s.mode==='agent').reduce((a,s)=>a+base(s,'sell')-base(s,'cost'),0));
  const margin=m2(sell-cost);
  return {sell, cost, margin, margin_pct:sell>0?m2(margin/sell*100):0, commission,
    to_confirm:live.filter(s=>s.confirm_status!=='confirmed').length, confirmed:live.filter(s=>s.confirm_status==='confirmed').length, count:live.length};
}
// Tax on one service: agent → on our fee (price − cost), principal → on the full price (per Settings → tax rules).
export function tpTax(s,settings){
  const product=TP_PRODUCT[s.type]||'other', mode=s.mode==='agent'?'agent':'principal', r=tfTaxRuleFor(settings,product,mode);
  const L=[{kind:'sale',product,mode,amount:base(s,'sell')},{kind:'cost',product,mode,amount:base(s,'cost')}];
  return {rate:r.rate, on:r.on, amount:s.confirm_status==='cancelled'?0:tfVatLines(settings,L)};
}

/* ── AI read of a ticket / booking confirmation ── */
export const TP_READ_PROMPT=`You read travel booking documents (e-tickets, hotel or houseboat confirmations, transfer or tour vouchers, visas, insurance policies).
Return JSON only: {"services":[{"type":"flight|hotel|houseboat|transfer|excursion|package|visa|insurance|car|other","title":"","start_date":"YYYY-MM-DD","start_time":"HH:MM","end_date":"YYYY-MM-DD","end_time":"HH:MM","location":"","ref":"","supplier":"","details":"","travellers":"","amount":"","currency":""}]}
Rules: one entry per flight segment, hotel stay, houseboat cruise, transfer or activity. title is short: "EK 501 DXB → COK", "Rove Downtown · Deluxe room", "Alleppey houseboat · 2 bedroom".
ref is the confirmation / PNR / booking number. supplier is the airline, hotel or company. details: class, room type, meal plan, baggage, pickup point.
amount and currency: the price the document shows for that service (as a number, no symbols), if it shows one.
Leave a field "" when the document does not show it. Never invent dates or numbers.`;
export function tpParseRead(raw){
  const m=String(raw||'').match(/\{[\s\S]*\}/); if(!m) return [];
  const d=J(m[0],{}); const list=Array.isArray(d.services)?d.services:[];
  return list.slice(0,20).map(x=>{
    const type=TP_TYPES.includes(x?.type)?x.type:'other';
    const det=[clip(x?.details,600),x?.travellers?`Travellers: ${clip(x.travellers,300)}`:''].filter(Boolean).join('\n');
    const amt=m2(String(x?.amount??'').replace(/[^0-9.]/g,''));
    return {type, title:clip(x?.title,160)||TP_TYPE_LABEL[type], start_date:day(x?.start_date), start_time:time(x?.start_time), end_date:day(x?.end_date),
      end_time:time(x?.end_time), location:clip(x?.location,160), ref:clip(x?.ref,60), supplier_name:clip(x?.supplier,120), details:det, confirm_status:x?.ref?'confirmed':'to_book',
      ...(amt>0?{cost:amt, cost_currency:cur3(x?.currency)}:{})};
  });
}

// The quote logo is an https link or a pasted image (data URL); anything else is left out.
export const tpLogo=v=>{ const u=String(v||'').trim(); return /^https:\/\/\S{1,600}$/.test(u)||/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]{1,400000}$/.test(u)?u:''; };
/* ── the guest's view: only what the guest should see — never costs, suppliers' terms or staff notes ── */
export function tpGuestView(c,t,services,summary,currency=''){
  const list=services.filter(s=>s.guest_visible&&s.confirm_status!=='cancelled'&&s.status!=='deleted').sort(tpSort).map(s=>({
    type:s.type, title:s.title, start_date:s.start_date, start_time:s.start_time, end_date:s.end_date, end_time:s.end_time,
    location:s.location, ref:s.confirm_status==='confirmed'?s.ref:'', confirmed:s.confirm_status==='confirmed', note:s.guest_note}));
  let money=null, cur=currency||t.currency||'';
  if(summary&&summary.recorded&&!summary.cancelled){
    // Billed in the customer's own currency: show it in that currency.
    if(summary.fc_currency&&summary.fc_sales>0){ cur=summary.fc_currency; money={total:summary.fc_sales, paid:m2(summary.fc_sales-summary.fc_balance), balance:summary.fc_balance}; }
    else money={total:summary.sales, paid:summary.received, balance:summary.balance};
  }
  return {agency:{name:c.client_name||c.business_name||'', logo:tpLogo(c.quote_logo_url), accent:/^#[0-9a-f]{6}$/i.test(String(c.quote_accent_color||''))?c.quote_accent_color:'',
      address:text(c.quote_footer_address,400)},
    trip:{name:t.name, package:t.package, depart_date:t.depart_date, return_date:t.return_date, pax:t.pax, status:t.status, ref:`T${t.trip_id}`},
    services:list, money, currency:cur};
}

/* ── routes ── */
export async function handleTripFile(request,env,deps){
  const {requireSession,getClient,json,nccLatest,readDoc}=deps;
  const url=new URL(request.url), path=url.pathname, method=request.method, qp=k=>url.searchParams.get(k);
  try{
    if(!env.DB) return json({error:'Unavailable'},503);
    if(path==='/trip-file/public' && method==='GET') return await publicView(env,deps,qp('t'));
    const sess=await requireSession(request,env); if(!sess) return json({error:'Invalid or expired session'},401);
    const cid=Number(sess.cid), c=await getClient(env,cid).catch(()=>null);
    if(!c) return json({error:'Client not found'},404);
    if(!tfOn(c)) return json({error:'Trip files are only for travel-agency accounts. Switch on Travel Agency first.'},403);
    await tpEnsureSchema(env);
    const settings=await tfLoadSettings(env,cid), role=tfRoleFor(c,sess.email,settings), by=String(sess.email||'owner').toLowerCase();
    const currency=(await accountCurrency(env,cid,c,settings.currency)).currency, today=todayIso();
    const body=method==='POST'?await request.json().catch(()=>({})):{};
    const audit=(trip,entity,id,action,detail)=>env.DB.prepare(`INSERT INTO tf_audit (client_id, trip_id, entity, entity_id, action, detail, by, at) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(cid,trip==null?null:Number(trip),entity,id==null?null:Number(id),action,String(detail||'').slice(0,500),by,nowIso()).run().catch(()=>{});
    // The trip header comes from Trip Accounts' snapshot (tf_trips); the page sends the row it has open
    // (kept current), else it is refreshed from the saved Trips copy.
    const getTrip=async(id,row)=>{
      const sel=()=>env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,Number(id)).first();
      if(row&&Number(row.Id)===Number(id)) await tfUpsertSnaps(env,cid,[tfSnapFromTrip(row)]);
      let t=await sel(); if(t) return t;
      if(nccLatest){ try{ const tb=J(c.ta_table_ids,{}).bookings; const copy=tb?await nccLatest(env,cid,`api/v2/tables/${tb}/records?`):null; await tfUpsertSnaps(env,cid,(J(copy?.text,{}).list||[]).map(tfSnapFromTrip)); }catch(e){} }
      t=await sel(); if(!t) throw err(404,'Trip not found — open it once in Trips, then try again.'); return t;
    };
    const supplierId=async b=>{
      if(Number(b.supplier_id)>0){ const s=await env.DB.prepare(`SELECT id FROM tf_suppliers WHERE client_id=? AND id=?`).bind(cid,Number(b.supplier_id)).first(); if(!s) throw err(400,'Supplier not found.'); return s.id; }
      const name=clip(b.supplier_name,120); if(!name) return null;
      await env.DB.prepare(`INSERT OR IGNORE INTO tf_suppliers (client_id, name, type, created_at) VALUES (?,?,?,?)`).bind(cid,name,TP_PRODUCT[b.type]||'other',nowIso()).run();
      return (await env.DB.prepare(`SELECT id FROM tf_suppliers WHERE client_id=? AND name=?`).bind(cid,name).first()).id;
    };
    const services=async(tripId,all=false)=>((await env.DB.prepare(`SELECT s.*, f.name AS supplier_name, f.phone AS supplier_phone FROM tp_services s LEFT JOIN tf_suppliers f ON f.client_id=s.client_id AND f.id=s.supplier_id WHERE s.client_id=? AND s.trip_id=?${all?'':` AND s.status='active'`}`).bind(cid,Number(tripId)).all()).results||[]).sort(tpSort);
    const ledgersOf=data=>new Map((data.suppliers||[]).map(s=>[Number(s.id),tfSupplierLedger(s,data)]));
    const shareOf=async tripId=>(await env.DB.prepare(`SELECT token FROM tp_share WHERE client_id=? AND trip_id=?`).bind(cid,Number(tripId)).first())?.token||'';
    const sync=tripId=>tsSyncTrip(env,cid,tripId,{role,by,settings,labels:TP_TYPE_LABEL});
    const getService=async id=>{ const s=await env.DB.prepare(`SELECT * FROM tp_services WHERE client_id=? AND id=? AND status='active'`).bind(cid,Number(id)).first(); if(!s) throw err(404,'Service not found.'); return s; };
    const invoice=async t=>{
      if(t.invoice_no) return t.invoice_no;
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM tf_lines WHERE client_id=? AND trip_id=? AND kind='sale' AND status='active'`).bind(cid,t.trip_id).first();
      if(!Number(n?.n)) return '';
      const no=await nextNo(env,cid,'invoice');
      await env.DB.prepare(`UPDATE tf_trips SET invoice_no=?, invoice_date=? WHERE client_id=? AND trip_id=? AND invoice_no=''`).bind(no,today,cid,t.trip_id).run();
      await audit(t.trip_id,'trip',t.trip_id,'invoice',`${no} (trip confirmed)`);
      return (await env.DB.prepare(`SELECT invoice_no FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,t.trip_id).first())?.invoice_no||no;
    };

    if(path==='/trip-file/trip' && method==='GET'){
      const t=await getTrip(qp('id')); const list=await services(t.trip_id);
      const data=await tfLoad(env,cid), ledgers=ledgersOf(data);
      const lines=data.lines.filter(l=>Number(l.trip_id)===Number(t.trip_id)), money=data.money.filter(m=>Number(m.trip_id)===Number(t.trip_id));
      const acc=tfTripSummary(t,data.lines,data.money,settings), plan=tfPlanFor(data,t.trip_id,null,today);
      const hand=tsHandMade(lines), pending=lines.filter(l=>l.status==='pending');
      const credit=t.agent?tfAgentCreditCheck(t,0.01,data,settings):null, agent=t.agent?(data.agents||[]).find(a=>String(a.name).toLowerCase()===String(t.agent).toLowerCase()):null;
      const notes=((await env.DB.prepare(`SELECT * FROM tf_credit_notes WHERE client_id=? AND trip_id=? ORDER BY id`).bind(cid,t.trip_id).all()).results)||[];
      const sup=new Map(data.suppliers.map(s=>[Number(s.id),s.name]));
      // When the balance is due: each instalment of the plan, else the whole balance before travel.
      const due=plan?.next?{date:plan.next.due, amount:plan.next.open, label:plan.next.label||'Instalment', overdue:plan.next.overdue_days>0}
        :acc.balance>0.004?{date:t.depart_date||'', amount:acc.balance, label:'Balance before travel', overdue:!!t.depart_date&&t.depart_date<today}:null;
      return json({trip:t, role, can:tfCanMap(role), currency, today,
        services:list.map(s=>({...s, guest_visible:!!s.guest_visible, cancel:J(s.cancel_json,null), pay:tpPayState(s,lines,ledgers,today), tax:tpTax(s,settings)})),
        totals:tpTotals(list),
        accounts:{recorded:acc.recorded, sales:acc.sales, costs:acc.costs, vat:acc.vat, profit:acc.profit, margin_pct:acc.margin_pct, received:acc.received, balance:acc.balance,
          fx_diff:acc.fx_diff, fc_currency:acc.fc_currency, fc_balance:acc.fc_balance, invoice_no:t.invoice_no||'', closed:!!t.closed_at},
        sync:{mode:t.closed_at?'closed':hand.length?'manual':'auto', hand_made:hand.length, pending:pending.length, cost_pending:pending.filter(l=>l.kind==='cost').length},
        money:money.filter(m=>m.kind!=='supplier_payment'&&m.kind!=='supplier_refund').map(m=>({id:m.id, no:m.no, kind:m.kind, amount:m2(m.amount), method:m.method, date:m.date, status:m.status, note:m.note, fc_currency:m.fc_currency, fc_amount:m2(m.fc_amount)})).sort((a,b)=>(b.date||'').localeCompare(a.date||'')),
        supplier_money:money.filter(m=>m.kind==='supplier_payment'||m.kind==='supplier_refund').map(m=>({no:m.no, kind:m.kind, amount:m2(m.amount), date:m.date, status:m.status, supplier:sup.get(Number(m.supplier_id))||''})),
        plan, due, wallet:tfWallet(tfCustomerKey(t),data).balance, credit_notes:notes,
        agent:t.agent?{name:t.agent, limit:m2(agent?.credit_limit), over:!!credit, owed:credit?.owed??null, hard:!!settings.agent_credit?.hard}:null,
        agents:(data.agents||[]).filter(a=>Number(a.active)!==0).map(a=>a.name),
        tax:{on:Object.values(settings.tax_rules||{}).some(r=>r.on!=='none'&&r.rate)||(settings.vat_on!=='none'&&settings.vat_rate>0), name:settings.vat_name, confirmed:settings.tax_confirmed},
        suppliers:(data.suppliers||[]).filter(s=>s.active!==0).map(s=>({id:s.id, name:s.name, type:s.type, phone:s.phone, currency:s.currency||''})).sort((a,b)=>a.name.localeCompare(b.name)),
        methods:TF_METHODS, credit_method:TF_CREDIT,
        share:await shareOf(t.trip_id), types:TP_TYPES});
    }

    if(path==='/trip-file/service' && method==='POST'){
      const id=Number(body.id)||0;
      const prev=id?await getService(id):null;
      const t=await getTrip(prev?prev.trip_id:body.trip_id, body.trip_row);
      if(t.closed_at) return json({error:'This trip is closed in Trip Accounts. A manager can reopen it.'},409);
      if(prev?.confirm_status==='cancelled'&&body.confirm_status!=='cancelled') return json({error:'This service was cancelled. Add it again as a new service.'},409);
      const s=tpClean(body,currency);
      if(prev?.confirm_status!=='cancelled'&&s.confirm_status==='cancelled') return json({error:'Use Cancel service — it records the customer\'s charge and the supplier\'s penalty.'},400);
      const sid=await supplierId({...body,type:s.type});
      const at=nowIso();
      const cols=['type','title','start_date','start_time','end_date','end_time','location','details','ref','confirm_status','mode','cost','sell','supplier_due','guest_visible','guest_note','sell_currency','sell_rate','cost_currency','cost_rate','sell_base','cost_base'];
      let sidOut=id;
      if(prev){
        await env.DB.prepare(`UPDATE tp_services SET ${cols.map(k=>k+'=?').join(', ')}, supplier_id=?, updated_by=?, updated_at=? WHERE client_id=? AND id=?`).bind(...cols.map(k=>s[k]),sid,by,at,cid,id).run();
        const changed=prev.confirm_status!==s.confirm_status?` — ${prev.confirm_status} → ${s.confirm_status}`:'';
        await audit(t.trip_id,'service',id,'service_edit',`${s.title}${changed}`);
      }else{
        const r=await env.DB.prepare(`INSERT INTO tp_services (client_id, trip_id, ${cols.join(', ')}, supplier_id, created_by, created_at, updated_by, updated_at) VALUES (?,?,${cols.map(()=>'?').join(',')},?,?,?,?,?)`)
          .bind(cid,t.trip_id,...cols.map(k=>s[k]),sid,by,at,by,at).run();
        sidOut=Number(r.meta.last_row_id); await audit(t.trip_id,'service',sidOut,'service_add',`${TP_TYPE_LABEL[s.type]}: ${s.title}`);
      }
      const books=await sync(t.trip_id);
      const row=(await services(t.trip_id)).find(x=>Number(x.id)===sidOut);
      return json({ok:true, id:sidOut, service:row, books});
    }

    if(path==='/trip-file/service/delete' && method==='POST'){
      const s=await getService(body.id), t=await getTrip(s.trip_id);
      if(t.closed_at) return json({error:'This trip is closed in Trip Accounts. A manager can reopen it.'},409);
      await env.DB.prepare(`UPDATE tp_services SET status='deleted', updated_by=?, updated_at=? WHERE client_id=? AND id=?`).bind(by,nowIso(),cid,s.id).run();
      await audit(s.trip_id,'service',s.id,'service_delete',s.title);
      const books=await sync(s.trip_id);
      return json({ok:true, books, message:books.notes.join(' ')});
    }

    // ❌ Cancel one service: what the customer still pays (cancellation charge) and what the supplier keeps
    // (penalty). The books follow: the price becomes the charge, the cost becomes the penalty, and the
    // difference the customer no longer owes gets a credit note.
    if(path==='/trip-file/service/cancel' && method==='POST'){
      const s=await getService(body.id), t=await getTrip(s.trip_id);
      if(t.closed_at) return json({error:'This trip is closed in Trip Accounts. A manager can reopen it.'},409);
      if(s.confirm_status==='cancelled') return json({error:'Already cancelled.'},409);
      const charge=Math.max(0,m2(body.customer_charge)), penalty=Math.max(0,m2(body.supplier_penalty)), reason=clip(body.reason,200);
      if(!reason) return json({error:'Give the reason for the cancellation.'},400);
      const before={sell:base(s,'sell'), cost:base(s,'cost'), sell_currency:s.sell_currency, cost_currency:s.cost_currency, sell_fc:m2(s.sell), cost_fc:m2(s.cost)};
      if(charge>before.sell+0.004) return json({error:`The cancellation charge can't be more than the price (${before.sell}).`},400);
      const credit=m2(before.sell-charge);
      let cn=null;
      if(credit>0.004){
        cn=await nextNo(env,cid,'credit_note');
        await env.DB.prepare(`INSERT INTO tf_credit_notes (client_id, no, trip_id, service_id, amount, reason, date, by, at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(cid,cn,t.trip_id,s.id,credit,`${s.title} cancelled — ${reason}`.slice(0,300),today,by,nowIso()).run();
      }
      const info={...before, charge, penalty, reason, credit_note:cn, credit, at:nowIso(), by};
      await env.DB.prepare(`UPDATE tp_services SET confirm_status='cancelled', sell=?, sell_currency='', sell_rate=1, sell_base=?, cost=?, cost_currency='', cost_rate=1, cost_base=?, cancel_json=?, updated_by=?, updated_at=? WHERE client_id=? AND id=?`)
        .bind(charge,charge,penalty,penalty,JSON.stringify(info),by,nowIso(),cid,s.id).run();
      await audit(t.trip_id,'service',s.id,'service_cancel',`${s.title}: charge ${charge}, supplier penalty ${penalty}${cn?`, credit note ${cn} ${credit}`:''} — ${reason}`);
      const books=await sync(t.trip_id);
      const data=await tfLoad(env,cid), acc=tfTripSummary(t,data.lines,data.money,settings);
      // Paid the supplier more than the penalty → they owe it back (a supplier refund to record when it comes).
      const led=s.supplier_id?tfSupplierLedger(data.suppliers.find(x=>Number(x.id)===Number(s.supplier_id))||{id:s.supplier_id},data):null;
      return json({ok:true, books, credit_note:cn?{no:cn, amount:credit}:null, customer_owed:acc.balance<-0.004?m2(-acc.balance):0,
        supplier_owes:led&&led.balance<-0.004?{supplier_id:s.supplier_id, amount:m2(-led.balance)}:null});
    }

    // ✅ The trip was confirmed (or an advance paid) in Trips: the books get the services — or, with none,
    // the quoted price — and the invoice number is issued. Nobody types the booking twice.
    if(path==='/trip-file/confirmed' && method==='POST'){
      const t=await getTrip(body.trip_id, body.trip_row);
      if(!tfLive(t)) return json({ok:true, skipped:'not_confirmed'});
      if(t.closed_at) return json({ok:true, skipped:'closed'});
      const list=await services(t.trip_id), lines=await tsLines(env,cid,t.trip_id);
      let books=null, from_quote=false;
      if(list.length) books=await sync(t.trip_id);
      else if(!lines.some(l=>['active','pending'].includes(l.status))&&m2(t.quote_sell)>0&&tfCan(role,'sale_lines')){
        const st=[env.DB.prepare(`INSERT INTO tf_lines (client_id, trip_id, kind, product, mode, description, amount, list_amount, line_date, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(cid,t.trip_id,'sale','package','principal',t.package||'Trip package',m2(t.quote_sell),m2(t.quote_sell),today,'active',by,nowIso())];
        if(m2(t.quote_cost)>0) st.push(env.DB.prepare(`INSERT INTO tf_lines (client_id, trip_id, kind, product, mode, description, amount, list_amount, line_date, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(cid,t.trip_id,'cost','package','principal','Estimated cost (from the quote)',m2(t.quote_cost),m2(t.quote_cost),today,tfCan(role,'costs')?'active':'pending',by,nowIso()));
        await env.DB.batch(st); from_quote=true;
        await audit(t.trip_id,'trip',t.trip_id,'from_quote',`sale ${m2(t.quote_sell)}, cost ${m2(t.quote_cost)} (trip confirmed)`);
      }
      const no=await invoice(t);
      return json({ok:true, books, from_quote, invoice_no:no});
    }

    if(path==='/trip-file/adopt' && method==='POST'){
      if(!tfCan(role,'costs')||!tfCan(role,'cancel')) return json({error:`Your role (${role}) can't do this — ask accounts or a manager.`},403);
      const t=await getTrip(body.trip_id);
      if(t.closed_at) return json({error:'This trip is closed in Trip Accounts. A manager can reopen it.'},409);
      const n=await tsAdopt(env,cid,t.trip_id,{by});
      await audit(t.trip_id,'trip',t.trip_id,'trip_file_adopt',`${n} hand-made line${n===1?'':'s'} replaced by the trip file services`);
      return json({ok:true, replaced:n, books:await sync(t.trip_id)});
    }
    if(path==='/trip-file/sync' && method==='POST'){ const t=await getTrip(body.trip_id); return json({ok:true, books:await sync(t.trip_id)}); }

    if(path==='/trip-file/share' && method==='POST'){
      const t=await getTrip(body.trip_id, body.trip_row);
      let tok=await shareOf(t.trip_id);
      if(!tok){ await env.DB.prepare(`INSERT OR IGNORE INTO tp_share (token, client_id, trip_id, created_by, created_at) VALUES (?,?,?,?,?)`).bind(token(),cid,t.trip_id,by,nowIso()).run(); tok=await shareOf(t.trip_id); await audit(t.trip_id,'service',null,'guest_link','Guest link created'); }
      return json({ok:true, token:tok});
    }
    if(path==='/trip-file/share/revoke' && method==='POST'){
      await env.DB.prepare(`DELETE FROM tp_share WHERE client_id=? AND trip_id=?`).bind(cid,Number(body.trip_id)).run();
      await audit(body.trip_id,'service',null,'guest_link','Guest link turned off');
      return json({ok:true});
    }

    if(path==='/trip-file/rate' && method==='GET'){
      const from=cur3(qp('from')); if(!from) return json({error:'Which currency?'},400);
      if(from===currency) return json({from, to:currency, rate:1});
      const R=await ltFxRates(env,{allowFetch:false}).catch(()=>null), rate=R?ltFxRate(from,currency,R.rates):null;
      return json({from, to:currency, rate:rate?Math.round(rate*1e6)/1e6:null, as_of:R?.fetched_at||'', source:R?.source||''});
    }

    if(path==='/trip-file/read' && method==='POST'){
      if(!readDoc) return json({error:'AI reading is not set up on the server.'},501);
      const mime=String(body.mime||'').toLowerCase();
      if(!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) return json({error:'Send a photo (JPG / PNG) or a PDF.'},400);
      const data=String(body.data||'').replace(/^data:[^,]*,/,'');
      if(!data) return json({error:'The file is empty.'},400);
      if(data.length*0.75>MAX_READ) return json({error:'The file is over 4 MB — send a smaller photo or PDF.'},413);
      const raw=await readDoc(env,mime,data,TP_READ_PROMPT);
      const list=tpParseRead(raw);
      return json({ok:true, services:list, message:list.length?'':'Nothing to fill in was found in this file.'});
    }

    if(path==='/trip-file/board' && method==='GET'){
      const days=Math.min(60,Math.max(1,Number(qp('days'))||7)), until=addDays(today,days);
      const rows=((await env.DB.prepare(`SELECT s.*, f.name AS supplier_name FROM tp_services s LEFT JOIN tf_suppliers f ON f.client_id=s.client_id AND f.id=s.supplier_id WHERE s.client_id=? AND s.status='active'`).bind(cid).all()).results)||[];
      const data=await tfLoad(env,cid), ledgers=ledgersOf(data);
      const trips=new Map(data.trips.map(t=>[Number(t.trip_id),t]));
      const live=rows.filter(s=>{ const t=trips.get(Number(s.trip_id)); return t&&!tfCancelled(t)&&!t.closed_at&&String(t.status)!=='completed'&&s.confirm_status!=='cancelled'; });
      const item=s=>{ const t=trips.get(Number(s.trip_id)); return {id:s.id, trip_id:s.trip_id, guest:t.name, package:t.package, type:s.type, title:s.title, start_date:s.start_date, start_time:s.start_time, supplier:s.supplier_name||'', confirm_status:s.confirm_status}; };
      const to_confirm=live.filter(s=>s.confirm_status!=='confirmed').sort(tpSort).map(item);
      const starting=live.filter(s=>s.start_date&&s.start_date>=today&&s.start_date<=until).sort(tpSort).map(item);
      const payments=live.map(s=>({s, p:tpPayState(s,data.lines,ledgers,today)})).filter(x=>['unpaid','part_paid','not_posted'].includes(x.p.state)&&x.p.due&&x.p.due<=until)
        .sort((a,b)=>a.p.due.localeCompare(b.p.due)).map(x=>({...item(x.s), pay:x.p, amount:x.p.open??base(x.s,'cost')}));
      return json({days, today, to_confirm, starting, payments});
    }

    return json({error:'Not found'},404);
  }catch(e){
    return json({error:e.message||'Something went wrong.'},e.status||500);
  }
}

async function publicView(env,deps,raw){
  const {json,getClient}=deps;
  await tpEnsureSchema(env);
  const t=String(raw||'').replace(/[^0-9a-f]/g,'').slice(0,32);
  const share=t.length===32?await env.DB.prepare(`SELECT * FROM tp_share WHERE token=?`).bind(t).first():null;
  if(!share) return json({error:'This link is not valid.'},404);
  const cid=Number(share.client_id);
  const c=await getClient(env,cid).catch(()=>null);
  if(!c||!tfOn(c)) return json({error:'This link is not valid.'},404);
  const trip=await env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,share.trip_id).first();
  if(!trip) return json({error:'This link is not valid.'},404);
  const list=((await env.DB.prepare(`SELECT * FROM tp_services WHERE client_id=? AND trip_id=? AND status='active'`).bind(cid,share.trip_id).all()).results)||[];
  const settings=await tfLoadSettings(env,cid);
  const lines=((await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=? AND trip_id=?`).bind(cid,share.trip_id).all()).results)||[];
  const money=((await env.DB.prepare(`SELECT * FROM tf_money WHERE client_id=? AND trip_id=?`).bind(cid,share.trip_id).all()).results)||[];
  return json(tpGuestView(c,trip,list,tfTripSummary(trip,lines,money,settings),(await accountCurrency(env,cid,c,settings.currency)).currency));
}
