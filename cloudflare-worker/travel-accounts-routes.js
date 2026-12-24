/* ── 💼 Travel Agency → Accounts: routes (rules in travel-accounts.js) ───────────────────────────────
   Every route: session → travel-agency account (ta_enabled) → role (tfRoleFor). Client id always from
   the session.
   GET  /travel-acc/me                       role, what this user may do, currency, settings (managers)
   GET  /travel-acc/setup                    first-time Finance setup: country presets, current settings, book state
   POST /travel-acc/setup                    save country, currency, financial year, tax rules, chart of accounts
   GET  /travel-acc/overview                 money held, due, cash needs, pay list, exceptions, reminders, approvals
   POST /travel-acc/trips/sync {trips?}      refresh trip snapshots (from the saved Trips copy, or rows sent)
   GET  /travel-acc/trip?id=                 one trip: lines, money, summary, audit
   POST /travel-acc/trip/meta {id, agent, branch}
   POST /travel-acc/trip/from-quote {id}     first sale + cost line from the trip's quoted prices
   POST /travel-acc/trip/invoice {id}        issue the next invoice number
   POST /travel-acc/trip/invoice/whatsapp {id, window_closed?}  invoice link to the customer on WhatsApp
                                             (approved template, or text inside the 24-hour window — travel-invoice-wa.js)
   POST /travel-acc/trip/document {id, kind:'invoice'|'receipt', money_id?, message, pdf?, resend?}  KMC: the
                                             message and the PDF to the customer as one WhatsApp message (kmc-docs.js)
   GET  /travel-acc/invoice-template?refresh=1   the invoice template's Meta status (created automatically)
   POST /travel-acc/trip/close | /reopen {id}
   POST /travel-acc/lines {...}  /lines/cancel {id, reason}
   POST /travel-acc/money {...}  /money/cancel {id, reason}
   GET  /travel-acc/approvals    POST /travel-acc/approvals/decide {type, id, decision, note}
   GET  /travel-acc/suppliers    POST /travel-acc/suppliers {id?, name, …}   GET /travel-acc/supplier?id=
   GET  /travel-acc/customer?key=
   GET  /travel-acc/report?kind=trip_pl|profit_by|deposits|suppliers|pay_list|cash_needed|refunds|cashbook|exceptions|month_pack
   POST /travel-acc/dayclose {date, branch, counted:{method:amount}, note}
   GET  /travel-acc/month?m=     POST /travel-acc/month/close {month}
   POST /travel-acc/bank/auto-match
   GET  /travel-acc/reminders    POST /travel-acc/reminders/mark {trip_id, stage}
   GET|POST /travel-acc/settings
   POST /travel-acc/run-daily                (manager) the daily job now
   GET  /travel-acc/books                    books of accounts status
   POST /travel-acc/books/setup              (manager) set up the travel books now (also automatic, once)
   GET  /travel-acc/chat-tx?status=&scan=1   money spotted in WhatsApp chats
   POST /travel-acc/chat-tx/scan             read new chat messages now
   POST /travel-acc/chat-tx/approve {id, kind, trip_id, amount, method, date, ref, supplier_id, product}
   POST /travel-acc/chat-tx/reject {id, reason} ── */
import {J,m2,day,todayIso,addDays,tfOn,tfRoleFor,tfCan,tfCanMap,tfSettings,tfLoadSettings,tfEnsureSchema,tfSnapFromTrip,tfUpsertSnaps,tfLoad,
  tfTripSummary,tfSummaries,tfSupplierLedger,tfCustomerKey,tfCustomerStatement,tfReport,tfExceptions,tfMonthChecklist,tfReminderStage,tfAdvanceReminderStage,tfReadyToClose,tfCancelled,tfDate,
  TF_COA,TF_TAX_PRESETS,TF_CURRENCIES,TF_METHODS,TF_PRODUCTS,TF_CREDIT,TF_EXPENSE_CATS} from './travel-accounts.js';
import {tfWallet,tfPlanFor,tfAgentCreditCheck,tfProReport,TF_PRO_REPORTS,tfPlanReminders,tfOwnerSummary} from './travel-accounts-pro.js';
import {tfProRoutes,tfPayWebhook,tfPayLink} from './travel-accounts-pro-routes.js';
import {accountCurrency,crmCurrency,booksOtherExpenses} from './books-link.js';
import {accLedgerEnsureSchema,getSettings,ensureCoa,ledgerSync} from './accounting-core.js';
import {tfChatScan} from './travel-accounts-chat.js';
import {caLeadAccounts,caPackagesProLinks} from './chat-accounts.js';
import {kmcOn,kmcTraveller} from './kmc-crm.js';
import {kmcRecipient,kmcSendPdf,kmcPdfBytes,kmcInvoicePdf} from './kmc-docs.js';
import {tfInvoiceToken,tfInvoiceTemplateState,tfInvoiceTemplateNote,tfInvoiceWaSend,tfInvoiceLinkLookup,tfInvoicePageHtml,tfInvoiceEnsureSchema} from './travel-invoice-wa.js';

const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
// What a line waiting for approval is: a discount over the limit, a B2B agent over credit, or a Trip file cost / change.
export function tfPendingLineText(l,data,sup){
  const what=`${l.description||l.product}`;
  if(l.replaces_id){ const old=data.lines.find(x=>Number(x.id)===Number(l.replaces_id)); return `Trip file change: ${what} ${old?m2(old.amount)+' → ':''}${m2(l.amount)}`; }
  if(l.kind==='cost') return `Supplier cost from the Trip file: ${what}${l.supplier_id?' — '+(sup.get(Number(l.supplier_id))||''):''}`;
  if(m2(l.list_amount)>m2(l.amount)+0.004) return `Discounted sale: ${l.amount} (list ${l.list_amount}, ${m2((l.list_amount-l.amount)/l.list_amount*100)}% off)`;
  return `Sale over a B2B agent's credit limit: ${what}`;
}
const nowIso=()=>new Date().toISOString();
const err=(status,message)=>Object.assign(new Error(message),{status});
// One currency for the whole account (books-link.js): the CRM's deal currency — Finance setup changes it
// for everyone — then what Trip Accounts stored before, then Umrah's. Routes use accountCurrency(), which
// also follows the books once they hold entries.
export const tfCurrency=(c,s)=>crmCurrency(c,s?.currency);

const audit=(env,cid,trip,entity,id,action,detail,by)=>env.DB.prepare(`INSERT INTO tf_audit (client_id, trip_id, entity, entity_id, action, detail, by, at) VALUES (?,?,?,?,?,?,?,?)`)
  .bind(cid,trip==null?null:Number(trip),entity,id==null?null:Number(id),action,String(detail||'').slice(0,500),String(by||''),nowIso()).run().catch(()=>{});
const PREFIX={receipt:'TR',refund:'TRF',supplier_payment:'TSP',supplier_refund:'TSR',invoice:'TINV',expense:'TEX',credit_note:'TCN'};
// Same tax: rate, base and every rule by line of business and way of selling.
const tfTaxSame=(a,b)=>{ const k=x=>JSON.stringify([x.vat_rate,x.vat_on,Object.entries(x.tax_rules||{}).sort(([p],[q])=>p.localeCompare(q))]); return k(a)===k(b); };
export async function nextNo(env,cid,kind){
  await env.DB.prepare(`INSERT INTO tf_seq (client_id, kind, n) VALUES (?,?,1) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+1`).bind(cid,kind).run();
  const r=await env.DB.prepare(`SELECT n FROM tf_seq WHERE client_id=? AND kind=?`).bind(cid,kind).first();
  return `${PREFIX[kind]||kind.toUpperCase()}-${String(r.n).padStart(5,'0')}`;
}
// Books locked up to this date (Accounting → lock) — money dated on/before it can't be added or changed.
async function lockDate(env,cid){ try{ const r=await env.DB.prepare(`SELECT lock_date FROM acc_settings WHERE client_id=?`).bind(cid).first(); return day(r?.lock_date); }catch(e){ return ''; } }

/* Trip snapshots: copy the latest saved Trips table (nc-read-copy) into tf_trips.
   At most once a minute per account and worker (pages open several calls at once); force for "Sync now". */
const _syncAt=new WeakMap();
export async function tfSyncFromCopy(env,cid,c,nccLatest,{force=false}={}){
  let seen=env?.DB&&typeof env.DB==='object'?_syncAt.get(env.DB):null; if(env?.DB&&typeof env.DB==='object'&&!seen) _syncAt.set(env.DB,seen=new Map());
  const k=String(cid), now=Date.now();
  if(seen){ if(!force&&now-(seen.get(k)||0)<60000) return 0; seen.set(k,now); if(seen.size>5000) seen.clear(); }
  try{
    const t=J(c?.ta_table_ids,{}).bookings; if(!t||!nccLatest) return 0;
    const copy=await nccLatest(env,cid,`api/v2/tables/${t}/records?`); const list=J(copy?.text,{}).list||[];
    return await tfUpsertSnaps(env,cid,list.map(tfSnapFromTrip));
  }catch(e){ return 0; }
}

// The trip's invoice link: when it last went on WhatsApp, and how often the customer opened it.
async function invoiceLinkInfo(env,cid,tripId){
  try{ await tfInvoiceEnsureSchema(env); const r=await env.DB.prepare(`SELECT sent_at, sent_via, sent_by, view_count, last_viewed_at FROM tf_invoice_links WHERE client_id=? AND trip_id=?`).bind(cid,Number(tripId)).first(); return r||null; }catch(e){ return null; }
}
// GET /inv/<token> — public invoice page (see travel-invoice-wa.js). deps: getClient.
export async function tfInvoicePublic(request,env,token,{getClient}){
  const html=(b,status=200)=>new Response(request.method==='HEAD'?null:b,{status,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'}});
  const msg=t=>html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><p style="font:15px Arial;margin:40px auto;max-width:480px;text-align:center">${t}</p>`,404);
  try{
    await tfEnsureSchema(env);
    const row=await tfInvoiceLinkLookup(env,token,request.method==='GET'?request.headers.get('user-agent'):'WhatsApp');
    if(!row) return msg('This invoice link is not valid.');
    const cid=Number(row.client_id), id=Number(row.trip_id);
    const t=await env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,id).first();
    if(!t||!t.invoice_no) return msg('This invoice is no longer available.');
    const q=async sql=>((await env.DB.prepare(sql).bind(cid,id).all()).results)||[];
    const [lines,money,settings,c,lhRow]=await Promise.all([q(`SELECT * FROM tf_lines WHERE client_id=? AND trip_id=?`),q(`SELECT * FROM tf_money WHERE client_id=? AND trip_id=?`),
      tfLoadSettings(env,cid),getClient(env,cid).catch(()=>null),env.DB.prepare(`SELECT data_json FROM uo_letterheads WHERE client_id=?`).bind(cid).first().catch(()=>null)]);
    const lhs=J(lhRow?.data_json,{}), lh=(lhs.list||[]).find(x=>x.id===lhs.default_id)||(lhs.list||[])[0]||null;
    const s=tfTripSummary(t,lines,money,settings);
    return html(tfInvoicePageHtml({t,lines,s,cur:(await accountCurrency(env,cid,c,settings.currency)).currency,agency:c?.client_name||c?.business_name||'',lh,vatName:settings.vat_name||'VAT'}));
  }catch(e){ return html('Could not open this invoice right now.',500); }
}

export async function handleTravelAccounts(request,env,deps){
  const {requireSession,getClient,json,nccLatest,waSend,metaCreds,setClientFields}=deps;
  const url=new URL(request.url), path=url.pathname, method=request.method, qp=k=>url.searchParams.get(k);
  try{
    // Payment-provider callback: no session — checked against the account's secret instead.
    if(path==='/travel-acc/pay-webhook') return await tfPayWebhook(request,env,{getClient,json,audit,nextNo});
    const sess=await requireSession(request,env); if(!sess) return json({error:'Invalid or expired session'},401);
    const cid=Number(sess.cid), c=await getClient(env,cid).catch(()=>null);
    if(!c) return json({error:'Client not found'},404);
    if(!tfOn(c)) return json({error:'Travel accounts are only for travel-agency accounts. Switch on Travel Agency first.'},403);
    await tfEnsureSchema(env);
    let settings=await tfLoadSettings(env,cid); const by=String(sess.email||'owner').toLowerCase(), role=tfRoleFor(c,sess.email,settings);
    // Books of accounts for travel are on by default: set up once, the first time Trip Accounts is used.
    // A manager who later switches the books off stays off (books_setup is remembered).
    if(!settings.books_setup){ try{ await tfSetupBooks(env,cid,c,'auto',{sync:false}); settings=await tfLoadSettings(env,cid); }catch(e){} }
    const need=cap=>{ if(!tfCan(role,cap)) throw err(403,`Your role (${role}) can't do this — ask a manager.`); };
    const body=method==='POST'||method==='PUT'?await request.json().catch(()=>({})):{};
    const AC=await accountCurrency(env,cid,c,settings.currency), currency=AC.currency, today=todayIso();
    const load=async()=>{ await tfSyncFromCopy(env,cid,c,nccLatest); return tfLoad(env,cid); };
    const getTrip=async id=>{ const sel=()=>env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,Number(id)).first(); let t=await sel(); if(!t){ await tfSyncFromCopy(env,cid,c,nccLatest,{force:true}); t=await sel(); } if(!t) throw err(404,'Trip not found — open it once in Trips, then try again.'); return t; };
    const editable=async(t,date)=>{
      if(t.closed_at) throw err(409,'This trip is closed. A manager can reopen it.');
      const lk=await lockDate(env,cid); if(date&&lk&&date<=lk) throw err(409,`The books are locked up to ${lk} — use a later date.`);
    };
    const supplierId=async(b)=>{
      if(Number(b.supplier_id)>0){ const s=await env.DB.prepare(`SELECT id FROM tf_suppliers WHERE client_id=? AND id=?`).bind(cid,Number(b.supplier_id)).first(); if(!s) throw err(400,'Supplier not found.'); return s.id; }
      const name=clip(b.supplier_name,120); if(!name) return null;
      await env.DB.prepare(`INSERT OR IGNORE INTO tf_suppliers (client_id, name, type, created_at) VALUES (?,?,?,?)`).bind(cid,name,clip(b.product,30)||'other',nowIso()).run();
      return (await env.DB.prepare(`SELECT id FROM tf_suppliers WHERE client_id=? AND name=?`).bind(cid,name).first()).id;
    };

    if(path==='/travel-acc/me' && method==='GET')
      return json({role, can:tfCanMap(role), kmc:kmcOn(c), currency, books:{currency:AC.books, crm:AC.crm, differs:AC.differs, journals:AC.journals}, setup_needed:!settings.setup_done, methods:TF_METHODS, products:TF_PRODUCTS, branches:settings.branches, settings:tfCan(role,'settings')?{...settings, pay_link:{template:settings.pay_link.template, secret:settings.pay_link.secret?'set':''}}:{vat_rate:settings.vat_rate, vat_name:settings.vat_name, vat_on:settings.vat_on, approvals:settings.approvals, min_margin_pct:settings.min_margin_pct, bill_tolerance_pct:settings.bill_tolerance_pct},
        agency:c.client_name||c.business_name||'', credit_method:TF_CREDIT, min_margin_pct:settings.min_margin_pct, expense_cats:TF_EXPENSE_CATS.map(([k,n])=>[k,n]), pay_link:!!settings.pay_link.template,
        agents:((await env.DB.prepare(`SELECT name FROM tf_agents WHERE client_id=? AND active=1 ORDER BY name`).bind(cid).all()).results||[]).map(a=>a.name)});

    if(path==='/travel-acc/trips/sync' && method==='POST'){
      let n=0; if(Array.isArray(body.trips)&&body.trips.length) n+=await tfUpsertSnaps(env,cid,body.trips.slice(0,500).map(tfSnapFromTrip));
      else n+=await tfSyncFromCopy(env,cid,c,nccLatest,{force:true});
      return json({ok:true, updated:n});
    }

    if(path==='/travel-acc/overview' && method==='GET'){
      const data=await load(); const sales=tfCan(role,'reports');
      const S=tfSummaries(data,settings);
      const due=data.trips.filter(t=>!tfCancelled(t)).map(t=>({t,s:S.get(Number(t.trip_id))})).filter(x=>x.s.recorded&&x.s.balance>0.004);
      const [reminders,chatPending]=await Promise.all([reminderQueue(env,cid,data,settings,today).then(r=>r.filter(x=>x.status!=='sent')),
        tfCan(role,'chat_tx')?env.DB.prepare(`SELECT COUNT(*) n FROM tf_chat_tx WHERE client_id=? AND status='pending'`).bind(cid).first().then(r=>Number(r?.n)||0).catch(()=>0):0]);
      return json({currency, today,
        deposits:tfReport('deposits',data,settings,{},today).total,
        customer_due:m2(due.reduce((a,x)=>a+x.s.balance,0)), customer_due_count:due.length,
        travelling_soon:due.filter(x=>tfDate(x.t)&&tfDate(x.t)<=addDays(today,14)).map(x=>({trip_id:x.t.trip_id, name:x.t.name, phone:x.t.phone, package:x.t.package, depart_date:x.t.depart_date, balance:x.s.balance})).sort((a,b)=>a.depart_date.localeCompare(b.depart_date)).slice(0,20),
        ...(sales?{pay_list:tfReport('pay_list',data,settings,{days:settings.supplier_alert.days||7},today), cash_needed:tfReport('cash_needed',data,settings,{},today).windows,
          suppliers_total:tfReport('suppliers',data,settings,{},today).total, exceptions:tfExceptions(data,settings,S,today).slice(0,30),
          month:{m:today.slice(0,7), profit:tfReport('trip_pl',data,settings,{from:today.slice(0,7)+'-01',to:today},today).totals}}:{}),
        reminders:reminders.slice(0,50), approvals:data.money.filter(m=>m.status==='pending').length+data.lines.filter(l=>l.status==='pending').length+data.expenses.filter(x=>x.status==='pending').length,
        chat_pending:chatPending, books:{on:settings.ledger, setup:settings.books_setup},
        trips_ready_to_close:data.trips.filter(t=>tfReadyToClose(t,S.get(Number(t.trip_id)),data,settings,today)).length});
    }

    if(path==='/travel-acc/trips' && method==='GET'){
      const data=await load();
      const rows=data.trips.map(t=>({trip_id:t.trip_id, name:t.name, phone:t.phone, package:t.package, depart_date:t.depart_date, status:t.status, assigned_to:t.assigned_to, closed:!!t.closed_at, ...tfTripSummary(t,data.lines,data.money,settings)}))
        .filter(r=>r.recorded||r.received||r.estimate||qp('all')==='1').sort((a,b)=>(b.depart_date||'').localeCompare(a.depart_date||''));
      return json({rows});
    }

    if(path==='/travel-acc/trip' && method==='GET'){
      const id=Number(qp('id')); let t=await env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,id).first();
      if(!t) t=await getTrip(id);
      const q=async sql=>((await env.DB.prepare(sql).bind(cid,id).all()).results)||[];
      const [lines,money,au]=await Promise.all([q(`SELECT * FROM tf_lines WHERE client_id=? AND trip_id=? ORDER BY id`),q(`SELECT * FROM tf_money WHERE client_id=? AND trip_id=? ORDER BY id`),q(`SELECT * FROM tf_audit WHERE client_id=? AND trip_id=? ORDER BY id DESC LIMIT 100`)]);
      const sup=((await env.DB.prepare(`SELECT id, name, type, phone FROM tf_suppliers WHERE client_id=? AND active=1 ORDER BY name`).bind(cid).all()).results)||[];
      const data=await tfLoad(env,cid), summary=tfTripSummary(t,lines,money,settings), key=tfCustomerKey(t);
      const files=((await env.DB.prepare(`SELECT id, entity, entity_id, name, type, size, by, at FROM tf_files WHERE client_id=? AND trip_id=? ORDER BY id`).bind(cid,id).all()).results)||[];
      const blocks=data.blocks.filter(b=>b.status==='open').map(b=>({id:b.id, name:b.name, supplier_id:b.supplier_id, unit_cost:b.unit_cost}));
      return json({trip:t, lines, money, summary, audit:au, suppliers:sup, customer_key:key, lock_date:await lockDate(env,cid),
        plan:tfPlanFor(data,id,null,today), wallet:tfWallet(key,data).balance, files, blocks, agents:data.agents.filter(a=>Number(a.active)!==0).map(a=>a.name),
        pay_link:settings.pay_link.template&&summary.balance>0.004?tfPayLink(settings,t,summary.balance):'', min_margin_pct:settings.min_margin_pct,
        invoice_link:await invoiceLinkInfo(env,cid,id)});
    }

    if(path==='/travel-acc/trip/meta' && method==='POST'){
      need('receipts'); const t=await getTrip(body.id);
      if(branchBad(body.branch,settings)) return json({error:'Pick a branch from Settings → Branches.'},400);
      await env.DB.prepare(`UPDATE tf_trips SET agent=?, branch=? WHERE client_id=? AND trip_id=?`).bind(clip(body.agent??t.agent,120),clip(body.branch??t.branch,40),cid,t.trip_id).run();
      await audit(env,cid,t.trip_id,'trip',t.trip_id,'details',`agent: ${clip(body.agent??t.agent,120)||'—'}, branch: ${clip(body.branch??t.branch,40)||'—'}`,by);
      return json({ok:true});
    }

    if(path==='/travel-acc/trip/from-quote' && method==='POST'){
      need('sale_lines'); const t=await getTrip(body.id); await editable(t,today);
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM tf_lines WHERE client_id=? AND trip_id=?`).bind(cid,t.trip_id).first();
      if(Number(n?.n)) return json({error:'This trip already has money lines.'},409);
      if(!(m2(t.quote_sell)>0)) return json({error:'The trip has no selling price in its quote.'},400);
      const d=today, stmts=[env.DB.prepare(`INSERT INTO tf_lines (client_id, trip_id, kind, product, mode, description, amount, list_amount, line_date, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(cid,t.trip_id,'sale','package','principal',t.package||'Trip package',m2(t.quote_sell),m2(t.quote_sell),d,'active',by,nowIso())];
      if(m2(t.quote_cost)>0&&tfCan(role,'costs')) stmts.push(env.DB.prepare(`INSERT INTO tf_lines (client_id, trip_id, kind, product, mode, description, amount, list_amount, line_date, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(cid,t.trip_id,'cost','package','principal','Estimated cost (from the quote) — replace with the supplier bills',m2(t.quote_cost),m2(t.quote_cost),d,'active',by,nowIso()));
      await env.DB.batch(stmts); await audit(env,cid,t.trip_id,'trip',t.trip_id,'from_quote',`sale ${m2(t.quote_sell)}, cost ${m2(t.quote_cost)}`,by);
      return json({ok:true});
    }

    if(path==='/travel-acc/trip/invoice' && method==='POST'){
      need('sale_lines'); const t=await getTrip(body.id);
      if(t.invoice_no) return json({ok:true, invoice_no:t.invoice_no, invoice_date:t.invoice_date});
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM tf_lines WHERE client_id=? AND trip_id=? AND kind='sale' AND status='active'`).bind(cid,t.trip_id).first();
      if(!Number(n?.n)) return json({error:'Add the sale first.'},400);
      const no=await nextNo(env,cid,'invoice');
      await env.DB.prepare(`UPDATE tf_trips SET invoice_no=?, invoice_date=? WHERE client_id=? AND trip_id=? AND invoice_no=''`).bind(no,today,cid,t.trip_id).run();
      await audit(env,cid,t.trip_id,'trip',t.trip_id,'invoice',no,by);
      // The WhatsApp invoice template is created in the WABA now, so it is approved by the time it's needed.
      if(metaCreds){ const cr=await metaCreds(env,c,cid).catch(()=>null); if(cr) await tfInvoiceTemplateState(env,cid,cr,{create:true}); }
      const r=await getTrip(t.trip_id); return json({ok:true, invoice_no:r.invoice_no, invoice_date:r.invoice_date});
    }

    if(path==='/travel-acc/trip/document' && method==='POST'){
      if(!kmcOn(c)||!deps.kmc) return json({error:'Not available for this account.'},403);
      const inv=body.kind==='invoice'; if(!inv&&body.kind!=='receipt') return json({error:'Choose the invoice or a receipt.'},400);
      need(inv?'sale_lines':'receipts'); const t=await getTrip(body.id);
      if(!body.preview&&!String(body.message||'').trim()) return json({error:'Write the message that goes with the PDF.'},400);
      const q=async sql=>((await env.DB.prepare(sql).bind(cid,t.trip_id).all()).results)||[];
      const [lines,money]=await Promise.all([q(`SELECT * FROM tf_lines WHERE client_id=? AND trip_id=?`),q(`SELECT * FROM tf_money WHERE client_id=? AND trip_id=?`)]);
      const s=tfTripSummary(t,lines,money,settings), amt=n=>`${currency} ${Number(n||0).toLocaleString('en-US',{maximumFractionDigits:2})}`;
      const m=inv?null:money.find(x=>x.id===Number(body.money_id)&&x.kind==='receipt'&&x.status==='posted'); if(!inv&&!m) return json({error:'This receipt was not found.'},404);
      if(inv&&!t.invoice_no) return json({error:'Issue the invoice first.'},400);
      const no=inv?t.invoice_no:m.no, lead=await kmcRecipient(env,cid,deps.kmc,{phone:t.phone,name:t.name});
      const traveller_no=await kmcTraveller(env,cid,{phone:t.phone,name:t.name,lead_id:lead.Id||null});
      if(body.preview&&inv) return new Response(kmcInvoicePdf({t,lines,s,cur:currency,agency:c.client_name||c.business_name||'',traveller_no}),{headers:{'Content-Type':'application/pdf','Cache-Control':'no-store'}});
      const pdf=body.pdf||!inv?kmcPdfBytes(body.pdf):null;
      const out=await kmcSendPdf(env,c,sess,deps.kmc,{lead,kind:body.kind,doc_key:inv?`tf:${no}:${s.sales}:${s.balance}`:`tf:${no}`,title:`${inv?'Invoice':'Receipt'} ${no}`,message:body.message,name:`${inv?'Invoice':'Receipt'}-${no}.pdf`,
        build:async()=>pdf||kmcInvoicePdf({t,lines,s,cur:currency,agency:c.client_name||c.business_name||'',traveller_no}),
        template:()=>inv?{name:t.name,invoice_no:no,amount:amt(s.balance>0?s.balance:s.sales)}:{name:t.name,receipt_no:no,amount:amt(m.amount),balance:amt(s.balance)},traveller_no,by,resend:body.resend,origin:url.origin});
      if(out.status===200) await audit(env,cid,t.trip_id,'trip',t.trip_id,`${body.kind}_whatsapp`,`${no} → ${lead.Phone} (${out.body.via==='template'?'WhatsApp template with the PDF link':'message and PDF together'})`,by);
      return json({...out.body,no},out.status);
    }

    if(path==='/travel-acc/trip/invoice/whatsapp' && method==='POST'){
      need('sale_lines'); let t=await getTrip(body.id);
      const q=async sql=>((await env.DB.prepare(sql).bind(cid,t.trip_id).all()).results)||[];
      let [lines,money]=await Promise.all([q(`SELECT * FROM tf_lines WHERE client_id=? AND trip_id=?`),q(`SELECT * FROM tf_money WHERE client_id=? AND trip_id=?`)]);
      if(!lines.some(l=>l.kind==='sale'&&l.status==='active')) return json({error:'Add the sale first.'},400);
      if(!t.invoice_no){
        const no=await nextNo(env,cid,'invoice');
        await env.DB.prepare(`UPDATE tf_trips SET invoice_no=?, invoice_date=? WHERE client_id=? AND trip_id=? AND invoice_no=''`).bind(no,today,cid,t.trip_id).run();
        await audit(env,cid,t.trip_id,'trip',t.trip_id,'invoice',no,by); t=await getTrip(t.trip_id);
      }
      const s=tfTripSummary(t,lines,money,settings);
      const link=`${url.origin}/inv/${await tfInvoiceToken(env,cid,t.trip_id,by)}`;
      const out=await tfInvoiceWaSend(env,{c,cid,t,s,cur:currency,link,agency:c.client_name||c.business_name||'',by,force_window_closed:body.window_closed===true},
        {metaCreds,chat:deps.waChat,record:deps.recordChat,logTemplate:deps.logTemplate});
      if(out.ok) await audit(env,cid,t.trip_id,'trip',t.trip_id,'invoice_whatsapp',`${t.invoice_no} → ${out.phone} (${out.via==='template'?'WhatsApp template':'WhatsApp message'})`,by);
      return json({...out, invoice_no:t.invoice_no, invoice_date:t.invoice_date});
    }

    if(path==='/travel-acc/invoice-template' && method==='GET'){
      const cr=metaCreds?await metaCreds(env,c,cid).catch(()=>null):null;
      const tpl=await tfInvoiceTemplateState(env,cid,cr,{create:true,force:qp('refresh')==='1'});
      return json({template:tpl, note:tfInvoiceTemplateNote(tpl)});
    }

    if((path==='/travel-acc/trip/close'||path==='/travel-acc/trip/reopen') && method==='POST'){
      const t=await getTrip(body.id), close=path.endsWith('close');
      need(close?'close_trip':'reopen_trip');
      if(close){
        const data=await tfLoad(env,cid), s=tfTripSummary(t,data.lines,data.money,settings);
        if(s.balance>0.004&&!body.force) return json({error:`The customer still owes ${s.balance}. Collect it first (or a manager can close anyway).`, balance:s.balance},409);
        if(body.force) need('reopen_trip');
        await env.DB.prepare(`UPDATE tf_trips SET closed_at=?, closed_by=? WHERE client_id=? AND trip_id=?`).bind(nowIso(),by,cid,t.trip_id).run();
      }else await env.DB.prepare(`UPDATE tf_trips SET closed_at='', closed_by='' WHERE client_id=? AND trip_id=?`).bind(cid,t.trip_id).run();
      await audit(env,cid,t.trip_id,'trip',t.trip_id,close?'close':'reopen',clip(body.reason,200),by);
      return json({ok:true});
    }

    if(path==='/travel-acc/lines' && method==='POST'){
      const kind=body.kind==='cost'?'cost':'sale'; need(kind==='cost'?'costs':'sale_lines');
      const t=await getTrip(body.trip_id), ld=day(body.line_date)||today; await editable(t,ld);
      const fcCur=clip(body.fc_currency,3).toUpperCase(), fcAmt=m2(body.fc_amount), rate=Number(body.fx_rate)>0?Number(body.fx_rate):1;
      if(fcCur&&fcCur!==currency&&fcAmt>0&&!(m2(body.amount)>0)) body.amount=m2(fcAmt*rate);
      const amount=m2(body.amount), list=Math.max(amount,m2(body.list_amount||body.amount));
      if(!(amount>0)) return json({error:'Enter an amount above 0.'},400);
      const blockId=kind==='cost'&&Number(body.block_id)>0?Number(body.block_id):null;
      if(blockId&&!(await env.DB.prepare(`SELECT id FROM tf_blocks WHERE client_id=? AND id=?`).bind(cid,blockId).first())) return json({error:'Block not found.'},400);
      const product=TF_PRODUCTS.includes(body.product)?body.product:'other', mode=body.mode==='agent'?'agent':'principal';
      const sid=kind==='cost'?await supplierId(body):null;
      if(kind==='cost'&&!sid) return json({error:'Pick or type the supplier for this cost.'},400);
      // A discount over the limit waits for a manager.
      const pct=list>0?(list-amount)/list*100:0, lim=Number(settings.approvals.discount_pct)||0;
      // A B2B agent's trip that would go over the agent's credit limit also waits for a manager.
      const credit=kind==='sale'&&t.agent?tfAgentCreditCheck(t,amount,await tfLoad(env,cid),settings):null;
      // 🤝 Hard credit control (Settings): over the limit is refused outright; a manager can still force it.
      if(credit&&settings.agent_credit?.hard&&!(role==='manager'&&body.force)) return json({error:`Blocked: B2B agent ${credit.agent} would owe ${credit.after}, over their ${credit.limit} credit limit. Collect a payment from the agent first${role==='manager'?' (or book it anyway)':''}.`, code:'agent_credit', credit},409);
      const overDisc=kind==='sale'&&lim&&pct>lim+1e-9, status=(overDisc||credit)&&role!=='manager'?'pending':'active';
      const expected=kind==='cost'?m2(body.expected):0, tol=Number(settings.bill_tolerance_pct)||0;
      const billOk=kind==='cost'&&expected>0&&Math.abs(amount-expected)>expected*tol/100+0.004?0:1;
      const r=await env.DB.prepare(`INSERT INTO tf_lines (client_id, trip_id, kind, product, mode, description, supplier_id, amount, list_amount, foreign_vat, line_date, due_date, ref, status, created_by, created_at, decided_by, expected, bill_no, bill_ok, fc_currency, fc_amount, fx_rate, block_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(cid,t.trip_id,kind,product,mode,clip(body.description,200),sid,amount,list,m2(body.foreign_vat),ld,day(body.due_date),clip(body.ref,60),status,by,nowIso(),status==='active'&&pct>0.004?by:'',
          expected,clip(body.bill_no,60),billOk,fcCur&&fcCur!==currency?fcCur:'',fcCur&&fcCur!==currency?fcAmt:0,fcCur&&fcCur!==currency?rate:1,blockId).run();
      await audit(env,cid,t.trip_id,'line',r.meta.last_row_id,`add_${kind}`,`${product} ${mode} ${amount}${fcCur&&fcCur!==currency?` (${fcCur} ${fcAmt} @ ${rate})`:''}${list>amount?` (list ${list}, discount ${m2(pct)}%)`:''}${credit?` — agent ${credit.agent} over credit limit (${credit.after}/${credit.limit})`:''}${status==='pending'?' — waiting for approval':''}`,by);
      const msg=status==='pending'?(overDisc?`Discount ${m2(pct)}% is over the ${lim}% limit`:`B2B agent ${credit.agent} would owe ${credit.after}, over their ${credit.limit} credit limit`)+' — sent to a manager for approval.'
        :!billOk?`This bill is ${amount}, expected ${expected} — flagged for checking before payment.`:'';
      return json({ok:true, id:r.meta.last_row_id, status, bill_ok:billOk, message:msg});
    }
    if(path==='/travel-acc/lines/cancel' && method==='POST'){
      need('cancel'); const reason=clip(body.reason,200); if(!reason) return json({error:'Give a reason.'},400);
      const l=await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first(); if(!l) return json({error:'Line not found.'},404);
      const t=await getTrip(l.trip_id); await editable(t,l.line_date);
      if(!['active','pending'].includes(l.status)) return json({error:'Already cancelled.'},409);
      await env.DB.prepare(`UPDATE tf_lines SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(reason,by,nowIso(),cid,l.id).run();
      await audit(env,cid,l.trip_id,'line',l.id,'cancel',`${l.kind} ${l.amount} — ${reason}`,by);
      return json({ok:true});
    }

    if(path==='/travel-acc/money' && method==='POST'){
      const kind=['receipt','refund','supplier_payment','supplier_refund'].includes(body.kind)?body.kind:'';
      if(!kind) return json({error:'Unknown money type.'},400);
      need(kind==='receipt'?'receipts':kind==='refund'?'refunds':'supplier_payments');
      // A payment in another currency (USD supplier, AED customer): the amount in our currency is the rate × amount.
      const fcCur=clip(body.fc_currency,3).toUpperCase(), fcAmt=m2(body.fc_amount), rate=Number(body.fx_rate)>0?Number(body.fx_rate):1, fc=kind!=='supplier_refund'&&fcCur&&fcCur!==currency&&fcAmt>0;
      if(fc&&!(m2(body.amount)>0)) body.amount=m2(fcAmt*rate);
      const sup=kind==='supplier_payment'||kind==='supplier_refund';
      const credit=body.method===TF_CREDIT&&!sup;
      const amount=m2(body.amount), date=day(body.date)||today, mtd=credit?TF_CREDIT:TF_METHODS.includes(body.method)?body.method:'Cash';
      if(!(amount>0)) return json({error:'Enter an amount above 0.'},400);
      if(date>today) return json({error:'The date can\'t be in the future.'},400);
      if(branchBad(body.branch,settings)) return json({error:'Pick a branch from Settings → Branches.'},400);
      let t=null, sid=null;
      if(sup){ sid=await supplierId(body); if(!sid) return json({error:'Pick the supplier.'},400); const lk=await lockDate(env,cid); if(lk&&date<=lk) return json({error:`The books are locked up to ${lk} — use a later date.`},409);
        if(body.trip_id) t=await getTrip(body.trip_id); }
      else{ t=await getTrip(body.trip_id); await editable(t,date); }
      if(kind==='receipt'&&credit){
        const w=tfWallet(tfCustomerKey(t),await tfLoad(env,cid)).balance;
        if(amount>w+0.004) return json({error:`This customer has only ${w} credit.`},400);
      }
      if(kind==='supplier_payment'&&!body.force){
        const diff=((await env.DB.prepare(`SELECT COUNT(*) n FROM tf_lines WHERE client_id=? AND supplier_id=? AND kind='cost' AND status='active' AND bill_ok=0`).bind(cid,sid).first())?.n)||0;
        if(diff) return json({error:`${diff} bill${diff>1?'s':''} from this supplier differ from the expected cost — check them first, or pay anyway.`, code:'bill_diff'},409);
      }
      if(kind==='refund'){
        const data=await tfLoad(env,cid), s=tfTripSummary(t,data.lines,data.money,settings);
        const pendingRef=m2(data.money.filter(m=>Number(m.trip_id)===Number(t.trip_id)&&m.kind==='refund'&&m.status==='pending').reduce((a,m)=>a+m2(m.amount),0));
        if(amount>m2(s.received-pendingRef)+0.004) return json({error:`Only ${m2(s.received-pendingRef)} has been received on this trip — a refund can't be more.`},400);
        if(!clip(body.note,300)) return json({error:'Give the reason for the refund.'},400);
      }
      const over=kind==='refund'?Number(settings.approvals.refund_over):kind==='supplier_payment'?Number(settings.approvals.supplier_pay_over):0;
      const status=over>0&&amount>over&&role!=='manager'?'pending':'posted';
      const no=await nextNo(env,cid,kind);
      const blockId=kind==='supplier_payment'&&Number(body.block_id)>0?Number(body.block_id):null;
      const r=await env.DB.prepare(`INSERT INTO tf_money (client_id, no, kind, trip_id, supplier_id, amount, method, date, branch, ref, note, status, created_by, created_at, fc_currency, fc_amount, fx_rate, block_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(cid,no,kind,t?t.trip_id:null,sid,amount,mtd,date,clip(body.branch,40),clip(body.ref,60),clip(body.note,300),status,by,nowIso(),fc?fcCur:'',fc?fcAmt:0,fc?rate:1,blockId).run();
      await audit(env,cid,t?.trip_id??null,'money',r.meta.last_row_id,kind,`${no} ${amount} ${mtd}${status==='pending'?' — waiting for approval':''}`,by);
      return json({ok:true, id:r.meta.last_row_id, no, status, message:status==='pending'?`Over the ${over} limit — sent to a manager for approval.`:''});
    }
    if(path==='/travel-acc/money/cancel' && method==='POST'){
      need('cancel'); const reason=clip(body.reason,200); if(!reason) return json({error:'Give a reason.'},400);
      const m=await env.DB.prepare(`SELECT * FROM tf_money WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first(); if(!m) return json({error:'Not found.'},404);
      if(!['posted','pending'].includes(m.status)) return json({error:'Already cancelled.'},409);
      if(m.trip_id){ const t=await getTrip(m.trip_id); await editable(t,m.date); } else { const lk=await lockDate(env,cid); if(lk&&m.date<=lk) return json({error:`The books are locked up to ${lk}.`},409); }
      await env.DB.prepare(`UPDATE tf_money SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(reason,by,nowIso(),cid,m.id).run();
      if(m.bank_line_id) await env.DB.prepare(`UPDATE acc_bank_recon_lines SET match_status='unmatched' WHERE client_id=? AND id=?`).bind(cid,m.bank_line_id).run().catch(()=>{});
      await audit(env,cid,m.trip_id,'money',m.id,'cancel',`${m.no} ${m.amount} — ${reason}`,by);
      return json({ok:true});
    }

    if(path==='/travel-acc/approvals' && method==='GET'){
      const data=await tfLoad(env,cid), trips=new Map(data.trips.map(t=>[Number(t.trip_id),t])), sup=new Map(data.suppliers.map(s=>[Number(s.id),s.name]));
      const T=id=>{ const t=trips.get(Number(id)); return t?{trip_id:t.trip_id, name:t.name, package:t.package}:{}; };
      return json({rows:[
        ...data.lines.filter(l=>l.status==='pending').map(l=>({type:'line', id:l.id, what:tfPendingLineText(l,data,sup), amount:m2(l.amount), by:l.created_by, at:l.created_at, ...T(l.trip_id)})),
        ...data.money.filter(m=>m.status==='pending').map(m=>({type:'money', id:m.id, what:`${m.kind==='refund'?'Refund':'Supplier payment'} ${m.no}${m.supplier_id?' to '+(sup.get(Number(m.supplier_id))||''):''}${m.note?' — '+m.note:''}`, amount:m2(m.amount), by:m.created_by, at:m.created_at, ...T(m.trip_id)})),
        ...data.expenses.filter(x=>x.status==='pending').map(x=>({type:'expense', id:x.id, what:`Office expense ${x.no}: ${(TF_EXPENSE_CATS.find(k=>k[0]===x.category)||[,'Other'])[1]}${x.payee?' — '+x.payee:''}${x.branch?' ('+x.branch+')':''}`, amount:m2(x.amount), by:x.created_by, at:x.created_at})),
      ]});
    }
    if(path==='/travel-acc/approvals/decide' && method==='POST'){
      need('approve'); const ok=body.decision==='approve', tbl=body.type==='line'?'tf_lines':body.type==='expense'?'tf_expenses':'tf_money', to=ok?(tbl==='tf_lines'?'active':'posted'):'rejected';
      const r=await env.DB.prepare(`UPDATE ${tbl} SET status=?, decided_by=?, decided_at=?, reason=? WHERE client_id=? AND id=? AND status='pending'`).bind(to,by,nowIso(),clip(body.note,200),cid,Number(body.id)).run();
      if(!r.meta?.changes) return json({error:'Nothing waiting with that id.'},404);
      const row=tbl==='tf_expenses'?null:await env.DB.prepare(`SELECT * FROM ${tbl} WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      // 🧳 A changed Trip file price / cost: once approved it takes the old line's place.
      if(ok&&tbl==='tf_lines'&&row?.replaces_id) await env.DB.prepare(`UPDATE tf_lines SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=? AND status IN ('active','pending')`).bind(`Replaced by line #${row.id}`,by,nowIso(),cid,Number(row.replaces_id)).run();
      await audit(env,cid,row?.trip_id,tbl==='tf_lines'?'line':tbl==='tf_expenses'?'expense':'money',body.id,ok?'approve':'reject',clip(body.note,200),by);
      return json({ok:true, status:to});
    }

    if(path==='/travel-acc/suppliers' && method==='GET'){
      const data=await tfLoad(env,cid);
      return json({rows:data.suppliers.map(s=>({...s, ...(()=>{ const x=tfSupplierLedger(s,data); return {billed:x.billed, paid:x.paid, balance:x.balance, next_due:x.open[0]?.due||''}; })()})).sort((a,b)=>a.name.localeCompare(b.name))});
    }
    if(path==='/travel-acc/suppliers' && method==='POST'){
      need('suppliers'); const name=clip(body.name,120); if(!name) return json({error:'Supplier name is required.'},400);
      const cur=clip(body.currency,3).toUpperCase(), f=[name,clip(body.type,30)||'other',clip(body.phone,30),clip(body.email,120),Math.max(0,Math.min(365,Math.floor(Number(body.terms_days)||0))),m2(body.opening_balance),day(body.opening_date),body.active===false?0:1,clip(body.notes,500),/^[A-Z]{3}$/.test(cur)&&cur!==currency?cur:''];
      try{
        if(Number(body.id)>0){ const r=await env.DB.prepare(`UPDATE tf_suppliers SET name=?, type=?, phone=?, email=?, terms_days=?, opening_balance=?, opening_date=?, active=?, notes=?, currency=? WHERE client_id=? AND id=?`).bind(...f,cid,Number(body.id)).run(); if(!r.meta?.changes) return json({error:'Supplier not found.'},404); await audit(env,cid,null,'supplier',body.id,'edit',name,by); return json({ok:true, id:Number(body.id)}); }
        const r=await env.DB.prepare(`INSERT INTO tf_suppliers (client_id, name, type, phone, email, terms_days, opening_balance, opening_date, active, notes, currency, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(cid,...f,nowIso()).run();
        await audit(env,cid,null,'supplier',r.meta.last_row_id,'add',name,by); return json({ok:true, id:r.meta.last_row_id});
      }catch(e){ if(/UNIQUE/i.test(String(e.message))) return json({error:'A supplier with this name already exists.'},409); throw e; }
    }
    if(path==='/travel-acc/supplier' && method==='GET'){
      need('reports'); const s=await env.DB.prepare(`SELECT * FROM tf_suppliers WHERE client_id=? AND id=?`).bind(cid,Number(qp('id'))).first(); if(!s) return json({error:'Supplier not found.'},404);
      return json({...tfSupplierLedger(s,await tfLoad(env,cid)), detail:s, currency});
    }
    // 💬 Inbox side panel: this chat's customer — trips with value / paid / balance and their receipts.
    if(path==='/travel-acc/lead' && method==='GET'){
      const ids=String(qp('trips')||'').split(',').map(Number).filter(n=>n>0).slice(0,50);
      const data=await load(), r=caLeadAccounts(data,settings,{ids, phone:qp('phone'), currency});
      const pp=await caPackagesProLinks(env,cid,r.trips.map(t=>t.trip_id));
      for(const t of r.trips) t.packages_pro=pp.get(t.trip_id)||null;
      return json({...r, can:{receipts:tfCan(role,'receipts'), sale_lines:tfCan(role,'sale_lines'), cancel:tfCan(role,'cancel')}, methods:TF_METHODS, lock_date:await lockDate(env,cid), today});
    }
    if(path==='/travel-acc/customer' && method==='GET'){
      const key=clip(qp('key'),140); if(!key) return json({error:'key required'},400);
      const data=await tfLoad(env,cid); return json({...tfCustomerStatement(key,data), wallet:tfWallet(key,data), currency});
    }

    if(path==='/travel-acc/report' && method==='GET'){
      const kind=clip(qp('kind'),30); if(kind!=='cashbook') need('reports'); else need('dayclose');
      const p={from:qp('from'), to:qp('to'), by:qp('by'), days:qp('days'), date:qp('date'), branch:qp('branch'), month:qp('month'), year:qp('year')};
      if(kind==='commission') need('commission');
      const data=await load(), out=TF_PRO_REPORTS.includes(kind)?tfProReport(kind,data,settings,p,today):tfReport(kind,data,settings,p,today);
      if(out.error) return json(out,400);
      return json({...out, currency, vat_name:settings.vat_name});
    }

    if(path==='/travel-acc/dayclose' && method==='POST'){
      need('dayclose'); const d=day(body.date)||today, branch=clip(body.branch,40);
      const lk=await lockDate(env,cid); if(lk&&d<=lk) return json({error:`The books are locked up to ${lk}.`},409);
      const cb=tfReport('cashbook',await tfLoad(env,cid),settings,{date:d,branch},today);
      const counted={}, variance={}; for(const mth of TF_METHODS){ if(body.counted?.[mth]===''||body.counted?.[mth]==null) continue; counted[mth]=m2(body.counted[mth]); variance[mth]=m2(counted[mth]-(cb.by_method[mth]||0)); }
      const data={expected:cb.by_method, counted, variance, note:clip(body.note,300)};
      await env.DB.prepare(`INSERT INTO tf_dayclose (client_id, date, branch, data_json, by, at) VALUES (?,?,?,?,?,?) ON CONFLICT(client_id, date, branch) DO UPDATE SET data_json=excluded.data_json, by=excluded.by, at=excluded.at`).bind(cid,d,branch,JSON.stringify(data),by,nowIso()).run();
      await audit(env,cid,null,'dayclose',null,'close',`${d}${branch?' '+branch:''}: ${Object.entries(variance).filter(([,v])=>v).map(([k,v])=>`${k} ${v}`).join(', ')||'balanced'}`,by);
      return json({ok:true, ...data});
    }

    if(path==='/travel-acc/month' && method==='GET'){
      need('reports'); const m=/^\d{4}-\d{2}$/.test(qp('m')||'')?qp('m'):today.slice(0,7), data=await load();
      return json({month:m, checklist:tfMonthChecklist(m,data,settings,today), closed:data.monthCloses.find(x=>x.month===m)||null, lock_date:await lockDate(env,cid)});
    }
    if(path==='/travel-acc/month/close' && method==='POST'){
      need('month_close'); const m=/^\d{4}-\d{2}$/.test(body.month||'')?body.month:''; if(!m) return json({error:'Pick a month.'},400);
      const [y,mo]=m.split('-').map(Number), end=new Date(Date.UTC(y,mo,0)).toISOString().slice(0,10);
      if(end>=today) return json({error:'A month can be closed once it has ended.'},400);
      const data=await load(), list=tfMonthChecklist(m,data,settings,today), open=list.filter(x=>!x.ok&&!x.soft);
      if(open.length&&!body.force) return json({error:'Finish the checklist first.', checklist:list},409);
      await env.DB.prepare(`INSERT INTO tf_month_close (client_id, month, data_json, by, at) VALUES (?,?,?,?,?) ON CONFLICT(client_id, month) DO UPDATE SET data_json=excluded.data_json, by=excluded.by, at=excluded.at`).bind(cid,m,JSON.stringify({checklist:list, forced:!!body.force}),by,nowIso()).run();
      // Lock the books to the month end (never moves the lock backwards).
      await accLedgerEnsureSchema(env); await getSettings(env,cid);
      await env.DB.prepare(`UPDATE acc_settings SET lock_date=?, updated_at=? WHERE client_id=? AND (lock_date IS NULL OR lock_date='' OR lock_date<?)`).bind(end,nowIso(),cid,end).run();
      await audit(env,cid,null,'month',null,'close',`${m} — books locked to ${end}${body.force?' (with open items)':''}`,by);
      return json({ok:true, lock_date:await lockDate(env,cid)});
    }

    if(path==='/travel-acc/bank/auto-match' && method==='POST'){
      need('bank'); return json(await bankAutoMatch(env,cid,by));
    }

    if(path==='/travel-acc/reminders' && method==='GET'){
      const data=await load(); return json({rows:await reminderQueue(env,cid,data,settings,today), text:settings.reminders.text, after_text:settings.reminders.after_text, agency:c.client_name||c.business_name||'', currency});
    }
    if(path==='/travel-acc/reminders/mark' && method==='POST'){
      need('receipts'); const stage=clip(body.stage,10);
      await env.DB.prepare(`INSERT INTO tf_reminders (client_id, trip_id, stage, status, detail, at) VALUES (?,?,?,'sent',?,?) ON CONFLICT(client_id, trip_id, stage) DO UPDATE SET status='sent', detail=excluded.detail, at=excluded.at`).bind(cid,Number(body.trip_id),stage,`by ${by}`,nowIso()).run();
      await audit(env,cid,body.trip_id,'reminder',null,'sent',`${stage} (WhatsApp from the app)`,by);
      return json({ok:true});
    }

    if(path==='/travel-acc/settings'){
      if(method==='GET'){ need('settings'); return json({settings, currency, accounts:await accountsFor(env,cid)}); }
      need('settings');
      const next=tfSettings({...settings, ...body.settings, pay_link:{template:body.settings?.pay_link?.template??settings.pay_link.template, secret:settings.pay_link.secret}});
      if(!tfTaxSame(settings,next)) next.tax_confirmed=null;
      await env.DB.prepare(`INSERT INTO tf_settings (client_id, data_json, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET data_json=excluded.data_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(cid,JSON.stringify(next),by,nowIso()).run();
      let added=0, sync=null;
      if(next.ledger){ const r=await tfSetupBooks(env,cid,c,by,{sync:true,keep:next}); added=r.accounts_added; sync=r.sync; }
      await audit(env,cid,null,'settings',null,'save',`books ${next.ledger?'on':'off'}, VAT ${next.vat_on} ${next.vat_rate}%`,by);
      return json({ok:true, settings:next, accounts_added:added, sync});
    }

    /* 🧭 first-time Finance setup: country → currency, financial year, tax and chart of accounts */
    if(path==='/travel-acc/setup' && method==='GET'){
      need('settings');
      return json({presets:TF_TAX_PRESETS, currencies:TF_CURRENCIES, products:TF_PRODUCTS, settings, currency, book:await bookState(env,cid)});
    }
    if(path==='/travel-acc/setup' && method==='POST'){
      need('settings');
      const country=TF_TAX_PRESETS[body.country]?body.country:'XX', P=TF_TAX_PRESETS[country];
      let cur=/^[A-Z]{3}$/.test(String(body.currency||'').toUpperCase())?String(body.currency).toUpperCase():(P.currency||currency);
      const fy=Math.min(12,Math.max(1,Math.round(Number(body.fy_start_month)||P.fy)));
      const rules=body.tax_rules&&typeof body.tax_rules==='object'?body.tax_rules:{};
      const next=tfSettings({...settings, country, currency:cur, vat_name:clip(body.tax_name,20)||P.tax, vat_rate:body.tax_rate??P.rate, vat_on:body.tax_on||P.on,
        tax_rules:rules, tax_reg_no:body.tax_reg_no, coa:body.coa, ledger:body.ledger!==false, setup_done:today});
      // The CA's confirmation of the tax rules: given now, kept while the rules stay the same, else cleared.
      const caBy=clip(body.tax_confirmed_by,120);
      next.tax_confirmed=caBy?{by:caBy, at:today, note:clip(body.tax_confirmed_note,200)}:tfTaxSame(settings,next)?settings.tax_confirmed:null;
      const book=await bookState(env,cid);
      // The book's currency and year can change only while nothing is posted in it.
      const locked=book.journals>0&&(book.base_currency&&book.base_currency!==cur||book.fy&&book.fy!==fy);
      // One currency for the account: once the books hold entries theirs stays; the CRM (and so Umrah,
      // quotes and reports) follows the currency chosen here.
      if(book.journals>0&&book.base_currency&&book.base_currency!==cur){ cur=book.base_currency; next.currency=cur; }
      if(cur!==String(c?.deal_currency||'').trim().toUpperCase()&&setClientFields){ try{ await setClientFields(env,cid,{deal_currency:cur}); c.deal_currency=cur; }catch(e){} }
      await tfEnsureSchema(env); await accLedgerEnsureSchema(env);
      await env.DB.prepare(`INSERT INTO tf_settings (client_id, data_json, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET data_json=excluded.data_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(cid,JSON.stringify(next),by,nowIso()).run();
      const name=c?.client_name||c?.business_name||null;
      await env.DB.prepare(`INSERT OR IGNORE INTO acc_settings (client_id, base_currency, fy_start_month, coa_template, business_name, updated_at) VALUES (?,?,?,?,?,?)`).bind(cid,cur,fy,'travel',name,nowIso()).run();
      if(!book.journals) await env.DB.prepare(`UPDATE acc_settings SET base_currency=?, fy_start_month=?, updated_at=? WHERE client_id=?`).bind(cur,fy,nowIso(),cid).run();
      if(!book.accounts) await env.DB.prepare(`UPDATE acc_settings SET coa_template='travel' WHERE client_id=?`).bind(cid).run();
      if(country==='IN'){
        const gstin=clip(String(body.tax_reg_no||'').toUpperCase(),15), sc=clip(body.state_code,2)||gstin.slice(0,2);
        await env.DB.prepare(`UPDATE acc_settings SET gstin=COALESCE(NULLIF(?,''),gstin), state_code=COALESCE(NULLIF(?,''),state_code) WHERE client_id=?`).bind(gstin,/^\d{2}$/.test(sc)?sc:'',cid).run();
      }
      let r={accounts_added:0, sync:null};
      if(next.ledger) r=await tfSetupBooks(env,cid,c,by,{sync:true,keep:next});
      // Simple chart: fold the per-product travel accounts that were never used back into Tour / Visa revenue and costs.
      let removed=0;
      if(next.coa==='simple') removed=Number((await env.DB.prepare(`DELETE FROM acc_accounts WHERE client_id=? AND (system_key LIKE 'TRAVEL_REV_%' OR system_key LIKE 'TRAVEL_COST_%') AND id NOT IN (SELECT account_id FROM acc_journal_lines)`).bind(cid).run().catch(()=>null))?.meta?.changes)||0;
      // The tax account carries the tax's own name: "GST Payable — Travel", "VAT Payable — Travel".
      await env.DB.prepare(`UPDATE acc_accounts SET name=? WHERE client_id=? AND system_key='TRAVEL_VAT'`).bind(`${next.vat_name} Payable — Travel`,cid).run().catch(()=>{});
      await audit(env,cid,null,'settings',null,'setup',`Finance setup: ${P.name}, ${cur}, FY from month ${fy}, ${next.vat_name} ${Object.keys(next.tax_rules).length?'per line':next.vat_on+' '+next.vat_rate+'%'}, ${next.coa} chart`,by);
      return json({ok:true, settings:next, currency:cur, currency_locked:locked?{book_currency:book.base_currency, book_fy:book.fy}:null, accounts_added:r.accounts_added, accounts_folded:removed, sync:r.sync});
    }

    if(path==='/travel-acc/books' && method==='GET'){
      let info={template:'', base_currency:'', accounts:0, travel_accounts:0};
      try{ const a=await env.DB.prepare(`SELECT coa_template, base_currency FROM acc_settings WHERE client_id=?`).bind(cid).first();
        const n=await env.DB.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN system_key IN (${TF_COA.map(()=>'?').join(',')}) THEN 1 ELSE 0 END) t FROM acc_accounts WHERE client_id=?`).bind(...TF_COA.map(x=>x[4]),cid).first();
        info={template:a?.coa_template||'', base_currency:a?.base_currency||'', accounts:Number(n?.n)||0, travel_accounts:Number(n?.t)||0}; }catch(e){}
      return json({on:settings.ledger, setup:settings.books_setup, currency, travel_total:TF_COA.length, ...info});
    }
    if(path==='/travel-acc/books/setup' && method==='POST'){
      need('settings'); const r=await tfSetupBooks(env,cid,c,by,{sync:true});
      await audit(env,cid,null,'settings',null,'books_setup',`Travel books set up (${r.accounts_added} accounts added)`,by);
      return json(r);
    }

    /* 💬 money spotted in chats — nothing is recorded until a person approves it here */
    if(path==='/travel-acc/chat-tx' && method==='GET'){
      need('chat_tx');
      let scan=null; if(qp('scan')==='1'){ try{ await tfSyncFromCopy(env,cid,c,nccLatest); scan=await tfChatScan(env,cid,settings,{limit:300}); }catch(e){ scan={error:String(e.message||e)}; } }
      const st=['pending','approved','rejected'].includes(qp('status'))?qp('status'):'pending';
      const rows=((await env.DB.prepare(`SELECT x.*, t.name trip_name, t.package trip_package, t.depart_date trip_date, s.name supplier_name FROM tf_chat_tx x LEFT JOIN tf_trips t ON t.client_id=x.client_id AND t.trip_id=x.trip_id LEFT JOIN tf_suppliers s ON s.client_id=x.client_id AND s.id=x.supplier_id
        WHERE x.client_id=? AND x.status=? ORDER BY x.id DESC LIMIT 200`).bind(cid,st).all()).results)||[];
      const pending=st==='pending'?rows.length:Number((await env.DB.prepare(`SELECT COUNT(*) n FROM tf_chat_tx WHERE client_id=? AND status='pending'`).bind(cid).first())?.n)||0;
      return json({rows, pending, scan, on:settings.chat_scan.on, currency});
    }
    if(path==='/travel-acc/chat-tx/scan' && method==='POST'){
      need('chat_tx'); await tfSyncFromCopy(env,cid,c,nccLatest); return json(await tfChatScan(env,cid,{...settings, chat_scan:{...settings.chat_scan, on:true}},{aiExtract:deps.aiExtract?(t=>deps.aiExtract(env,c,t)):null}));
    }
    if(path==='/travel-acc/chat-tx/approve' && method==='POST'){
      need('chat_tx');
      const x=await env.DB.prepare(`SELECT * FROM tf_chat_tx WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!x) return json({error:'Not found.'},404);
      if(x.status!=='pending') return json({error:`Already ${x.status}.`},409);
      const kind=['receipt','refund','supplier_bill'].includes(body.kind)?body.kind:x.kind, amount=m2(body.amount??x.amount);
      if(!(amount>0)) return json({error:'Enter the amount.'},400);
      const tripId=Number(body.trip_id||x.trip_id)||null, date=day(body.date)||x.msg_date||today, ref=clip(body.ref??x.ref,60);
      let sp, sub;
      if(kind==='supplier_bill'){
        if(!tripId) return json({error:'Pick the trip this bill is for.'},400);
        sp='/travel-acc/lines'; sub={kind:'cost', trip_id:tripId, supplier_id:Number(body.supplier_id||x.supplier_id)||undefined, supplier_name:body.supplier_name||x.name, product:body.product||'other', amount, line_date:date, due_date:body.due_date, ref, bill_no:ref, description:clip(body.description||'From WhatsApp: '+x.text,200)};
      } else {
        if(!tripId) return json({error:'Pick the trip this money is for.'},400);
        sp='/travel-acc/money'; sub={kind, trip_id:tripId, amount, method:body.method||x.method||'Bank transfer', date, ref, branch:body.branch, note:clip(body.note||(kind==='refund'?'Refund asked on WhatsApp: ':'From WhatsApp: ')+x.text,300)};
      }
      // Recorded through the normal route, so every rule applies (roles, limits, approvals, locked months).
      const h=new Headers(request.headers); h.delete('content-length'); h.set('content-type','application/json');
      const r=await handleTravelAccounts(new Request(new URL(sp,url).toString(),{method:'POST',headers:h,body:JSON.stringify(sub)}),env,deps);
      const out=await r.json().catch(()=>({}));
      if(!r.ok||!out.ok) return json(out.error?out:{error:'Could not record it.'},r.ok?400:r.status);
      await env.DB.prepare(`UPDATE tf_chat_tx SET status='approved', kind=?, amount=?, trip_id=?, ${kind==='supplier_bill'?'line_id':'money_id'}=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(kind,amount,tripId,out.id,by,nowIso(),cid,x.id).run();
      await audit(env,cid,tripId,'chat_tx',x.id,'approve',`${kind} ${amount} from WhatsApp (${x.name||x.phone})${out.no?' → '+out.no:''}`,by);
      return json({...out, ok:true, chat_id:x.id});
    }
    if(path==='/travel-acc/chat-tx/reject' && method==='POST'){
      need('chat_tx');
      const x=await env.DB.prepare(`SELECT id, status FROM tf_chat_tx WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!x) return json({error:'Not found.'},404);
      if(x.status!=='pending') return json({error:`Already ${x.status}.`},409);
      await env.DB.prepare(`UPDATE tf_chat_tx SET status='rejected', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(clip(body.reason,200)||'Not a payment',by,nowIso(),cid,x.id).run();
      return json({ok:true});
    }

    const pro=await tfProRoutes({request,env,c,cid,path,method,qp,body,settings,role,by,need,json,today,currency,load,getTrip,editable,supplierId,audit,nextNo,lockDate,err,clip,nowIso,waSend});
    if(pro) return pro;

    if(path==='/travel-acc/run-daily' && method==='POST'){
      need('settings'); return json(await tfRunDaily(env,c,cid,{waSend,nccLatest}));
    }

    return json({error:'Not found'},404);
  }catch(e){
    if(e.status) return json({error:e.message},e.status);
    return json({error:'Travel accounts: '+String(e.message||e)},500);
  }
}
/* Books of accounts for a travel agency: the accounting book in the agency's currency, a travel chart
   of accounts (air / hotel / visa / transport / insurance / packages, customer advances, supplier
   payables, B2B agents…) and travel money posting to it. Safe to run again: only adds what is missing,
   and never changes the currency or chart of a book that already has accounts. */
export async function tfSetupBooks(env,cid,c,by='system',{sync=true,keep=null}={}){
  await tfEnsureSchema(env); await accLedgerEnsureSchema(env);
  const cur0s=keep||await tfLoadSettings(env,cid);
  const cur=tfCurrency(c,cur0s), now=nowIso();
  const had=await env.DB.prepare(`SELECT client_id FROM acc_settings WHERE client_id=?`).bind(cid).first();
  const nAcc=Number((await env.DB.prepare(`SELECT COUNT(*) n FROM acc_accounts WHERE client_id=?`).bind(cid).first())?.n)||0;
  if(!had) await env.DB.prepare(`INSERT OR IGNORE INTO acc_settings (client_id, base_currency, fy_start_month, coa_template, business_name, updated_at) VALUES (?,?,?,?,?,?)`).bind(cid,cur,cur==='INR'?4:1,'travel',c?.client_name||c?.business_name||null,now).run();
  else if(!nAcc) await env.DB.prepare(`UPDATE acc_settings SET coa_template='travel', base_currency=?, updated_at=? WHERE client_id=?`).bind(cur,now,cid).run();
  const as=await getSettings(env,cid); await ensureCoa(env,cid,as); const added=await ensureTravelCoa(env,cid,{simple:cur0s.coa==='simple'});
  const cur0=cur0s, next=tfSettings({...cur0, ledger:true, books_setup:cur0.books_setup||todayIso()});
  await env.DB.prepare(`INSERT INTO tf_settings (client_id, data_json, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET data_json=excluded.data_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(cid,JSON.stringify(next),by,now).run();
  let out=null;
  if(sync){ try{ const r=await ledgerSync(env,cid,by,as); out={posted:r.posted, reposted:r.reposted, voided:r.voided, warnings:(r.warnings||[]).filter(w=>w.kind==='travel'||/^Trip/.test(String(w.message))).map(w=>w.message)}; }catch(e){ out={error:String(e.message||e)}; } }
  return {ok:true, on:true, accounts_added:added, currency:as.base_currency, template:as.coa_template, currency_differs:as.base_currency!==cur, setup:next.books_setup, sync:out};
}
const branchBad=(b,settings)=>!!clip(b,40)&&settings.branches.length>0&&!settings.branches.includes(clip(b,40));

// simple: one revenue and one cost account for all travel (no per-product air / hotel / transport / insurance split).
async function ensureTravelCoa(env,cid,{simple=false}={}){
  const have=((await env.DB.prepare(`SELECT code, system_key FROM acc_accounts WHERE client_id=?`).bind(cid).all()).results)||[];
  const codes=new Set(have.map(a=>a.code)), keys=new Set(have.map(a=>a.system_key).filter(Boolean)), now=nowIso();
  const stmts=TF_COA.filter(([,,,,key])=>!keys.has(key)&&!(simple&&/^TRAVEL_(REV|COST)_/.test(key))).map(([code,name,type,subtype,key])=>env.DB.prepare(`INSERT INTO acc_accounts (client_id, code, name, type, subtype, system_key, is_active, created_at) VALUES (?,?,?,?,?,?,1,?)`)
    .bind(cid,codes.has(code)?`${code}.T`:code,name,type,subtype,key,now));
  if(stmts.length) await env.DB.batch(stmts);
  return stmts.length;
}
async function bookState(env,cid){
  try{ await accLedgerEnsureSchema(env);
    const a=await env.DB.prepare(`SELECT base_currency, fy_start_month, coa_template, gstin, state_code FROM acc_settings WHERE client_id=?`).bind(cid).first();
    const j=await env.DB.prepare(`SELECT COUNT(*) n FROM acc_journals WHERE client_id=?`).bind(cid).first();
    const n=await env.DB.prepare(`SELECT COUNT(*) n FROM acc_accounts WHERE client_id=?`).bind(cid).first();
    return {base_currency:a?.base_currency||'', fy:Number(a?.fy_start_month)||0, template:a?.coa_template||'', gstin:a?.gstin||'', state_code:a?.state_code||'', journals:Number(j?.n)||0, accounts:Number(n?.n)||0};
  }catch(e){ return {base_currency:'', fy:0, template:'', gstin:'', state_code:'', journals:0, accounts:0}; }
}
async function accountsFor(env,cid){
  try{ return ((await env.DB.prepare(`SELECT id, code, name FROM acc_accounts WHERE client_id=? AND is_active=1 AND type='asset' AND subtype IN ('cash','bank') ORDER BY code`).bind(cid).all()).results)||[]; }catch(e){ return []; }
}

/* ── balance reminders: who is due a reminder today, and what was already sent ── */
async function reminderQueue(env,cid,data,settings,today){
  const before=settings.reminders.on, after=settings.reminders.after_days>0;
  if(!before&&!after) return [];
  const S=tfSummaries(data,settings);
  const sent=new Map((((await env.DB.prepare(`SELECT trip_id, stage, status, at FROM tf_reminders WHERE client_id=?`).bind(cid).all()).results)||[]).map(r=>[`${r.trip_id}:${r.stage}`,r]));
  const out=[];
  for(const t of data.trips){
    const s=S.get(Number(t.trip_id)), row=(st,log)=>({trip_id:t.trip_id, name:t.name, phone:t.phone, package:t.package, depart_date:t.depart_date, balance:s.balance, stage:st.stage, days_left:st.days_left, after:!!st.after, status:log?.status||'to_send', at:log?.at||''});
    // Days before travel first; the after-advance reminder only on a day that one isn't going out.
    const st=before?tfReminderStage(t,s,settings,today):null, log=st&&sent.get(`${t.trip_id}:${st.stage}`);
    if(st) out.push(row(st,log));
    const st2=after?tfAdvanceReminderStage(t,s,data.money,settings,today):null;
    if(st2&&(!st||(log&&log.status==='sent'&&String(log.at).slice(0,10)!==today))) out.push(row(st2,sent.get(`${t.trip_id}:${st2.stage}`)));
  }
  return out.sort((a,b)=>a.days_left-b.days_left);
}

/* ── bank matching: card / transfer / cheque money ↔ uploaded bank statement lines ── */
async function bankAutoMatch(env,cid,by){
  let lines=[]; try{ lines=((await env.DB.prepare(`SELECT id, txn_date, description, amount, reference FROM acc_bank_recon_lines WHERE client_id=? AND match_status='unmatched'`).bind(cid).all()).results)||[]; }catch(e){ return {matched:0, left_bank:0, left_money:0, note:'No bank statement uploaded yet — Accounting → Bank & Cash → Reconcile.'}; }
  const money=((await env.DB.prepare(`SELECT * FROM tf_money WHERE client_id=? AND status='posted' AND method<>'Cash' AND bank_line_id IS NULL`).bind(cid).all()).results)||[];
  const trips=new Map((((await env.DB.prepare(`SELECT trip_id, name FROM tf_trips WHERE client_id=?`).bind(cid).all()).results)||[]).map(t=>[Number(t.trip_id),t.name]));
  const used=new Set(), pairs=[];
  const near=(a,b)=>Math.abs((Date.parse(a)-Date.parse(b))/86400000)<=3;
  for(const m of money.sort((a,b)=>a.date.localeCompare(b.date))){
    const signed=m.kind==='receipt'?m2(m.amount):-m2(m.amount);
    const cands=lines.filter(l=>!used.has(l.id)&&Math.abs(m2(l.amount)-signed)<0.005&&day(l.txn_date)&&near(day(l.txn_date),m.date));
    if(!cands.length) continue;
    const txt=l=>`${l.description||''} ${l.reference||''}`.toLowerCase(), name=String(trips.get(Number(m.trip_id))||'').toLowerCase().split(/\s+/)[0]||'#';
    const score=l=>(m.ref&&txt(l).includes(String(m.ref).toLowerCase())?4:0)+(txt(l).includes(m.no.toLowerCase())?4:0)+(name.length>2&&txt(l).includes(name)?2:0)-Math.abs((Date.parse(day(l.txn_date))-Date.parse(m.date))/86400000);
    const best=cands.sort((a,b)=>score(b)-score(a))[0];
    // Two equal candidates and no reference to tell them apart: leave it for a person.
    if(cands.length>1&&score(cands[0])===score(cands[1])) continue;
    used.add(best.id); pairs.push([m,best]);
  }
  for(const [m,l] of pairs){
    await env.DB.batch([env.DB.prepare(`UPDATE tf_money SET bank_line_id=? WHERE client_id=? AND id=?`).bind(l.id,cid,m.id),
      env.DB.prepare(`UPDATE acc_bank_recon_lines SET match_status='matched' WHERE client_id=? AND id=?`).bind(cid,l.id)]);
    await audit(env,cid,m.trip_id,'money',m.id,'bank_match',`${m.no} ↔ bank ${l.txn_date} ${l.amount}`,by);
  }
  return {matched:pairs.length, left_bank:lines.length-pairs.length, left_money:money.length-pairs.length};
}

/* ── the daily job: reminders, supplier alert, auto-close ── */
export async function tfRunDaily(env,c,cid,{waSend,nccLatest}={}){
  await tfEnsureSchema(env);
  const settings=await tfLoadSettings(env,cid), today=todayIso();
  await tfSyncFromCopy(env,cid,c,nccLatest,{force:true});
  const data=await tfLoad(env,cid), cur=(await accountCurrency(env,cid,c,settings.currency)).currency, money=n=>`${cur} ${Number(n||0).toLocaleString('en-US',{maximumFractionDigits:2})}`;
  const agency=c?.client_name||c?.business_name||'', out={reminders_sent:0, reminders_queued:0, closed:0, supplier_alert:false, errors:[]};
  const cc=(()=>{ try{ return String(JSON.parse(c?.umrah_ops_config||'{}').wa?.country_code||'974'); }catch(e){ return '974'; } })();
  const phone=raw=>{ let d=String(raw||'').replace(/\D/g,''); if(d.startsWith('00')) d=d.slice(2); if(d.length<=8&&cc) d=cc+d; return d.length>=8?d:''; };
  const fill=(tpl,v)=>String(tpl).replace(/\{(\w+)\}/g,(m,k)=>v[k]!=null&&v[k]!==''?String(v[k]):'—');
  const send=async(to,text,vars)=>{
    const r=settings.reminders;
    const params=r.params.split(',').map(s=>s.trim()).filter(Boolean).map(p=>({type:'text',text:fill(p,vars).slice(0,1000)}));
    const msg=r.template?{messaging_product:'whatsapp',to,type:'template',template:{name:r.template,language:{code:r.language||'en'},components:params.length?[{type:'body',parameters:params}]:[]}}:{messaging_product:'whatsapp',to,type:'text',text:{body:text}};
    return waSend(env,c,cid,msg);
  };
  /* 1. balance reminders (30 / 14 / 7 days before travel by default, and every N days after an advance) */
  if(settings.reminders.on||settings.reminders.after_days>0){
    for(const r of await reminderQueue(env,cid,data,settings,today)){
      if(r.status!=='to_send') continue;
      const claim=await env.DB.prepare(`INSERT OR IGNORE INTO tf_reminders (client_id, trip_id, stage, status, at) VALUES (?,?,?,'queued',?)`).bind(cid,r.trip_id,r.stage,nowIso()).run();
      if(!claim.meta?.changes) continue;
      const vars={name:r.name, package:r.package, date:r.depart_date, balance:money(r.balance), days:r.days_left, agency};
      const to=phone(r.phone);
      if(waSend&&to){
        try{ await send(to,fill(r.after?settings.reminders.after_text:settings.reminders.text,vars),vars); await env.DB.prepare(`UPDATE tf_reminders SET status='sent', detail='WhatsApp (automatic)', at=? WHERE client_id=? AND trip_id=? AND stage=?`).bind(nowIso(),cid,r.trip_id,r.stage).run(); out.reminders_sent++; continue; }
        catch(e){ await env.DB.prepare(`UPDATE tf_reminders SET status='queued', detail=? WHERE client_id=? AND trip_id=? AND stage=?`).bind(('Could not send: '+String(e.message||e)).slice(0,200),cid,r.trip_id,r.stage).run(); }
      }
      out.reminders_queued++;
    }
  }
  /* 2. supplier payments due soon → one WhatsApp to the manager's number */
  if(settings.supplier_alert.on&&settings.supplier_alert.phone&&waSend){
    const pl=tfReport('pay_list',data,settings,{days:settings.supplier_alert.days},today);
    if(pl.rows.length){
      const claim=await env.DB.prepare(`INSERT OR IGNORE INTO tf_reminders (client_id, trip_id, stage, status, at) VALUES (?,0,?,'queued',?)`).bind(cid,'sup'+today,nowIso()).run();
      if(claim.meta?.changes){
        const text=`Supplier payments due by ${pl.until} (${money(pl.total)}):\n`+pl.rows.slice(0,15).map(b=>`• ${b.supplier}: ${money(b.open)} due ${b.due||'now'}${b.overdue?' (overdue)':''} — ${b.text}`).join('\n');
        try{ await waSend(env,c,cid,{messaging_product:'whatsapp',to:phone(settings.supplier_alert.phone),type:'text',text:{body:text.slice(0,3900)}}); out.supplier_alert=true;
          await env.DB.prepare(`UPDATE tf_reminders SET status='sent' WHERE client_id=? AND trip_id=0 AND stage=?`).bind(cid,'sup'+today).run(); }
        catch(e){ out.errors.push('supplier alert: '+String(e.message||e)); }
      }
    }
  }
  /* 3. instalment reminders (a few days before, on the day, then weekly while late) */
  if(settings.plan_reminders.on){
    for(const r of tfPlanReminders(data,settings,today)){
      const claim=await env.DB.prepare(`INSERT OR IGNORE INTO tf_reminders (client_id, trip_id, stage, status, at) VALUES (?,?,?,'queued',?)`).bind(cid,r.trip_id,r.stage,nowIso()).run();
      if(!claim.meta?.changes) continue;
      const to=phone(r.phone), text=`Dear ${r.name||'customer'}, instalment ${r.n} of ${money(r.amount)} for ${r.package||'your trip'} ${r.days_left>0?`is due on ${r.due}`:r.days_left===0?'is due today':`was due on ${r.due}`}.${settings.pay_link.template?' Pay online: '+tfPayLink(settings,{trip_id:r.trip_id,name:r.name,phone:r.phone},r.amount):''} — ${agency}`;
      if(waSend&&to){ try{ await waSend(env,c,cid,{messaging_product:'whatsapp',to,type:'text',text:{body:text}}); await env.DB.prepare(`UPDATE tf_reminders SET status='sent', detail='Instalment (automatic)', at=? WHERE client_id=? AND trip_id=? AND stage=?`).bind(nowIso(),cid,r.trip_id,r.stage).run(); out.instalments_sent=(out.instalments_sent||0)+1; continue; }
        catch(e){ await env.DB.prepare(`UPDATE tf_reminders SET detail=? WHERE client_id=? AND trip_id=? AND stage=?`).bind(('Could not send: '+String(e.message||e)).slice(0,200),cid,r.trip_id,r.stage).run(); } }
      out.instalments_queued=(out.instalments_queued||0)+1;
    }
  }
  /* 4. the owner's daily summary on WhatsApp */
  if(settings.owner_summary.on&&settings.owner_summary.phone&&waSend){
    const claim=await env.DB.prepare(`INSERT OR IGNORE INTO tf_reminders (client_id, trip_id, stage, status, at) VALUES (?,0,?,'queued',?)`).bind(cid,'own'+today,nowIso()).run();
    if(claim.meta?.changes){
      try{ await waSend(env,c,cid,{messaging_product:'whatsapp',to:phone(settings.owner_summary.phone),type:'text',text:{body:tfOwnerSummary(data,settings,{currency:cur,agency,today}).slice(0,3900)}}); out.owner_summary=true;
        await env.DB.prepare(`UPDATE tf_reminders SET status='sent' WHERE client_id=? AND trip_id=0 AND stage=?`).bind(cid,'own'+today).run(); }
      catch(e){ out.errors.push('owner summary: '+String(e.message||e)); }
    }
  }
  /* 5. close trips that are fully settled a few days after return */
  if(settings.auto_close.on){
    const S=tfSummaries(data,settings);
    for(const t of data.trips){
      const s=S.get(Number(t.trip_id));
      if(!tfReadyToClose(t,s,data,settings,today)) continue;
      await env.DB.prepare(`UPDATE tf_trips SET closed_at=?, closed_by='auto' WHERE client_id=? AND trip_id=? AND closed_at=''`).bind(nowIso(),cid,t.trip_id).run();
      await audit(env,cid,t.trip_id,'trip',t.trip_id,'close',`Closed automatically: returned, fully paid, suppliers settled (profit ${s.profit})`,'auto');
      out.closed++;
    }
  }
  return out;
}
