// 💼 Travel Agency → Accounts: routes on real SQL (node:sqlite), the books, reports and the daily job.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleTravelAccounts,tfRunDaily} from './travel-accounts-routes.js';
import {tfTripSummary,tfVat,tfAccEntries,tfReminderStage,tfAdvanceReminderStage,tfSettings,tfSupplierLedger,tfVatLines,TF_TAX_PRESETS} from './travel-accounts.js';
import {accLedgerEnsureSchema,getSettings,ensureCoa,ledgerSync} from './accounting-core.js';

const day=n=>{ const t=new Date(); t.setUTCDate(t.getUTCDate()+n); return t.toISOString().slice(0,10); };
function env0(clientExtra={}){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', client_name:'Al Test Tours', deal_currency:'QAR',
    team_permissions:JSON.stringify({'acc@x.com':{role:'staff'}}), ta_table_ids:JSON.stringify({bookings:'tb1'}), ...clientExtra};
  const trips=[
    {Id:101, client_name:'Ahmed Ali', client_phone:'+974 5550 1111', package_name:'Turkey 6 nights', departure_date:day(20), return_date:day(27), status:'confirmed', assigned_to:'sales@x.com', pax:2, sell_price:5000, cost_price:3800},
    {Id:102, client_name:'Sara Khan', client_phone:'55502222', package_name:'Dubai flights', departure_date:day(-10), return_date:day(-6), status:'completed', assigned_to:'boss@x.com', pax:1},
    {Id:103, client_name:'Omar Q', client_phone:'55503333', package_name:'Baku', departure_date:day(40), status:'cancelled', status_changed_at:day(-1), pax:1},
  ];
  const env={DB:sqliteD1()}, sent=[];
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClient:async()=>client,
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    nccLatest:async(e,cid,prefix)=>prefix.includes('tb1')?{text:JSON.stringify({list:trips}),savedAt:''}:null,
    waSend:async(e,c,cid,msg)=>{ sent.push(msg); return 'wamid.1'; },
  };
  const call=async(who,method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'}}; if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handleTravelAccounts(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {client,env,deps,call,trips,sent};
}

test('only for travel-agency accounts; roles', async()=>{
  const t=env0({ta_enabled:'No'});
  assert.equal((await t.call('boss@x.com','GET','/travel-acc/me')).status,403);
  const u=env0();
  const me=(await u.call('boss@x.com','GET','/travel-acc/me')).body;
  assert.equal(me.role,'manager'); assert.equal(me.currency,'QAR'); assert.ok(me.can.approve);
  const s=(await u.call('sales@x.com','GET','/travel-acc/me')).body;
  assert.equal(s.role,'sales'); assert.equal(s.can.refunds,false); assert.equal(s.can.receipts,true);
  assert.equal((await u.call('sales@x.com','GET','/travel-acc/report?kind=trip_pl')).status,403);
});

test('trip money: sale, costs, receipts, refunds, approvals, invoice, statements, reports', async()=>{
  const {call}=env0();
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{roles:{'acc@x.com':'accounts'}, approvals:{discount_pct:10, refund_over:500, supplier_pay_over:2000}}});
  // Trip header comes from the saved Trips copy.
  let tr=(await call('sales@x.com','GET','/travel-acc/trip?id=101')).body;
  assert.equal(tr.trip.name,'Ahmed Ali'); assert.equal(tr.summary.recorded,false); assert.equal(tr.summary.estimate.profit,1200);
  // Quote → first lines.
  assert.equal((await call('acc@x.com','POST','/travel-acc/trip/from-quote',{id:101})).status,200);
  assert.equal((await call('acc@x.com','POST','/travel-acc/trip/from-quote',{id:101})).status,409);
  // A discount over 10% from sales waits for a manager.
  const disc=(await call('sales@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'sale',product:'insurance',amount:80,list_amount:100,description:'Travel insurance'})).body;
  assert.equal(disc.status,'pending');
  // Sales can't add costs.
  assert.equal((await call('sales@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'cost',amount:10,supplier_name:'X'})).status,403);
  // Agent-mode flight: sale 1200, cost 1100 to the airline → 100 commission.
  await call('acc@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'sale',product:'flight',mode:'agent',amount:1200,description:'Flights'});
  const fc=(await call('acc@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'cost',product:'flight',mode:'agent',amount:1100,supplier_name:'Qatar Airways',due_date:day(5)})).body;
  assert.ok(fc.ok);
  tr=(await call('acc@x.com','GET','/travel-acc/trip?id=101')).body;
  assert.equal(tr.summary.sales,6200); assert.equal(tr.summary.costs,4900); assert.equal(tr.summary.profit,1300); assert.equal(tr.summary.revenue,5100);
  // Approve the discount.
  const ap=(await call('boss@x.com','GET','/travel-acc/approvals')).body.rows; assert.equal(ap.length,1);
  assert.equal((await call('acc@x.com','POST','/travel-acc/approvals/decide',{type:'line',id:ap[0].id,decision:'approve'})).status,403);
  assert.equal((await call('boss@x.com','POST','/travel-acc/approvals/decide',{type:'line',id:ap[0].id,decision:'approve'})).body.status,'active');
  // Receipts: numbered in order.
  const r1=(await call('sales@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:2000,method:'Cash'})).body;
  const r2=(await call('sales@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:1000,method:'Bank transfer',ref:'TRX99'})).body;
  assert.equal(r1.no,'TR-00001'); assert.equal(r2.no,'TR-00002');
  // Refund: needs a reason, can't exceed what was received, over 500 needs approval.
  assert.equal((await call('acc@x.com','POST','/travel-acc/money',{kind:'refund',trip_id:101,amount:100})).status,400);
  assert.equal((await call('acc@x.com','POST','/travel-acc/money',{kind:'refund',trip_id:101,amount:5000,note:'x'})).status,400);
  const rf=(await call('acc@x.com','POST','/travel-acc/money',{kind:'refund',trip_id:101,amount:600,note:'Dropped a night'})).body; assert.equal(rf.status,'pending');
  await call('boss@x.com','POST','/travel-acc/approvals/decide',{type:'money',id:rf.id,decision:'reject',note:'Not agreed'});
  await call('acc@x.com','POST','/travel-acc/money',{kind:'refund',trip_id:101,amount:200,note:'Room upgrade not given'});
  tr=(await call('acc@x.com','GET','/travel-acc/trip?id=101')).body;
  assert.equal(tr.summary.received,2800); assert.equal(tr.summary.balance,3480);
  // Cancel (never delete): a receipt with a reason.
  assert.equal((await call('sales@x.com','POST','/travel-acc/money/cancel',{id:r1.id,reason:'x'})).status,403);
  assert.equal((await call('acc@x.com','POST','/travel-acc/money/cancel',{id:r1.id})).status,400);
  assert.equal((await call('acc@x.com','POST','/travel-acc/money/cancel',{id:r1.id,reason:'Entered twice'})).status,200);
  tr=(await call('acc@x.com','GET','/travel-acc/trip?id=101')).body;
  assert.equal(tr.summary.received,800); assert.ok(tr.money.find(m=>m.no==='TR-00001'&&m.status==='cancelled'));
  assert.ok(tr.audit.some(a=>a.action==='cancel'&&/Entered twice/.test(a.detail)));
  // Invoice number, once.
  const inv=(await call('sales@x.com','POST','/travel-acc/trip/invoice',{id:101})).body; assert.equal(inv.invoice_no,'TINV-00001');
  assert.equal((await call('sales@x.com','POST','/travel-acc/trip/invoice',{id:101})).body.invoice_no,'TINV-00001');
  // Supplier: payment over 2000 by accounts waits; manager's posts.
  const sid=tr.lines.find(l=>l.kind==='cost'&&l.mode==='agent').supplier_id;
  const sp=(await call('acc@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:sid,amount:2500,method:'Bank transfer'})).body; assert.equal(sp.status,'pending');
  const sp2=(await call('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:sid,amount:600,method:'Bank transfer'})).body; assert.equal(sp2.status,'posted'); assert.equal(sp2.no,'TSP-00002');
  const st=(await call('acc@x.com','GET','/travel-acc/supplier?id='+sid)).body; assert.equal(st.balance,500); assert.equal(st.open[0].open,500);
  // Customer statement.
  const cs=(await call('acc@x.com','GET','/travel-acc/customer?key='+encodeURIComponent(tr.customer_key))).body;
  assert.equal(cs.balance,5480); assert.equal(cs.customer.name,'Ahmed Ali');
  // Reports.
  const pl=(await call('acc@x.com','GET','/travel-acc/report?kind=trip_pl')).body; assert.equal(pl.totals.profit,1380); assert.equal(pl.rows[0].trip_id,101);
  const by=(await call('acc@x.com','GET','/travel-acc/report?kind=profit_by&by=salesperson')).body; assert.equal(by.rows[0].key,'sales@x.com');
  const prod=(await call('acc@x.com','GET','/travel-acc/report?kind=profit_by&by=product')).body; assert.equal(prod.rows.find(r=>r.key==='flight').profit,100);
  const dep=(await call('acc@x.com','GET','/travel-acc/report?kind=deposits')).body; assert.equal(dep.total,800);
  const pay=(await call('acc@x.com','GET','/travel-acc/report?kind=pay_list&days=7')).body; assert.equal(pay.total,500);
  const cn=(await call('acc@x.com','GET','/travel-acc/report?kind=cash_needed')).body; assert.equal(cn.windows[0].supplier_due,500);
  const rr=(await call('acc@x.com','GET','/travel-acc/report?kind=refunds')).body; assert.equal(rr.refunded,200); assert.equal(rr.refunds.length,2);
  const cb=(await call('acc@x.com','GET','/travel-acc/report?kind=cashbook')).body; assert.equal(cb.by_method['Bank transfer'],1000-600);
  const ov=(await call('boss@x.com','GET','/travel-acc/overview')).body; assert.equal(ov.deposits,800); assert.equal(ov.approvals,1);
  const pack=(await call('boss@x.com','GET','/travel-acc/report?kind=month_pack')).body; assert.ok(Array.isArray(pack.checklist)); assert.ok(pack.trip_pl);
});

test('day close, month close locks the books, cancelled trip keeps the money', async()=>{
  const {call}=env0();
  await call('boss@x.com','POST','/travel-acc/trip/from-quote',{id:101});
  await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:300,method:'Cash'});
  const dc=(await call('boss@x.com','POST','/travel-acc/dayclose',{counted:{Cash:290}})).body; assert.equal(dc.variance.Cash,-10);
  const ex=(await call('boss@x.com','GET','/travel-acc/report?kind=exceptions')).body; assert.ok(ex.rows.some(r=>r.kind==='cash_short'));
  // Cancelled trip 103: 400 received, 100 refunded → 300 kept.
  await call('boss@x.com','GET','/travel-acc/trip?id=103');
  await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:103,amount:400,method:'Cash',date:day(-3)});
  await call('boss@x.com','POST','/travel-acc/money',{kind:'refund',trip_id:103,amount:100,note:'Part refund',date:day(-1)});
  const t3=(await call('boss@x.com','GET','/travel-acc/trip?id=103')).body.summary; assert.equal(t3.kept,300); assert.equal(t3.balance,0);
  // Month close: last month (no open items) → books lock to its end; money dated there is refused.
  const lm=day(-new Date().getUTCDate()).slice(0,7);
  // Early in a month the cash taken above (3 days ago, refunded yesterday) is last month's: those days are closed first.
  for(const d of [day(-3),day(-1)]) if(d.slice(0,7)===lm) assert.equal((await call('boss@x.com','POST','/travel-acc/dayclose',{date:d,counted:{Cash:0}})).status,200);
  const mc=(await call('boss@x.com','POST','/travel-acc/month/close',{month:lm})).body; assert.ok(mc.ok, JSON.stringify(mc));
  assert.equal((await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:5,method:'Cash',date:lm+'-05'})).status,409);
  assert.equal((await call('acc@x.com','POST','/travel-acc/month/close',{month:lm})).status,403);
});

test('daily job: reminders 30/14/7, supplier alert, auto-close a settled trip', async()=>{
  const {call,env,client,deps,sent}=env0();
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{supplier_alert:{on:true,days:7,phone:'55509999'}}});
  // Trip 101 travels in 20 days with a balance → the 30-day reminder.
  await call('boss@x.com','POST','/travel-acc/trip/from-quote',{id:101});
  // Trip 102 travelled, fully paid, supplier paid → closes.
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'sale',product:'flight',mode:'agent',amount:900});
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'cost',product:'flight',mode:'agent',amount:800,supplier_name:'Air X',line_date:day(-12)});
  await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:102,amount:900,method:'Card',date:day(-12)});
  // A supplier bill due in 3 days → manager alert.
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'cost',amount:700,supplier_name:'Hotel Y',due_date:day(3)});
  let q=(await call('boss@x.com','GET','/travel-acc/reminders')).body.rows; assert.equal(q.find(r=>r.trip_id===101).stage,'d30');
  let r=await tfRunDaily(env,client,7,deps);
  assert.equal(r.closed,0);   // 102 still owes the airline
  assert.equal(r.reminders_sent,1); assert.equal(r.supplier_alert,true);
  assert.ok(sent.some(m=>/balance of QAR 5,000/.test(m.text?.body||'')));
  assert.ok(sent.some(m=>/Hotel Y/.test(m.text?.body||'')&&/Air X/.test(m.text?.body||'')));
  const air=(await call('boss@x.com','GET','/travel-acc/suppliers')).body.rows.find(s=>s.name==='Air X');
  await call('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:air.id,amount:800,method:'Bank transfer',date:day(-11)});
  r=await tfRunDaily(env,client,7,deps);
  assert.equal(r.closed,1); assert.equal(r.reminders_sent,0);   // same stage is never sent twice
  const t2=(await call('boss@x.com','GET','/travel-acc/trip?id=102')).body; assert.ok(t2.trip.closed_at);
  assert.equal((await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:102,amount:1,method:'Cash'})).status,409);
  assert.equal((await call('acc@x.com','POST','/travel-acc/trip/reopen',{id:102})).status,403);
  assert.equal((await call('boss@x.com','POST','/travel-acc/trip/reopen',{id:102})).status,200);
});

test('rules: VAT, reminder stage, supplier FIFO', ()=>{
  const st=tfSettings({vat_rate:5, vat_on:'full'});
  assert.equal(tfVat(st,1050,800,0),50);
  assert.equal(tfVat(tfSettings({vat_rate:5, vat_on:'margin'}),1050,840,0),10);
  assert.equal(tfVat(tfSettings({}),1050,800,0),0);
  const s0=tfSettings({});
  assert.equal(tfReminderStage({depart_date:'2026-02-10'},{balance:10,recorded:true},s0,'2026-01-30').stage,'d14');
  assert.equal(tfReminderStage({depart_date:'2026-03-30'},{balance:10,recorded:true},s0,'2026-01-30'),null);
  assert.equal(tfReminderStage({depart_date:'2026-02-10'},{balance:0,recorded:true},s0,'2026-01-30'),null);
  const data={trips:[{trip_id:1,name:'A',depart_date:'2026-02-01'}], lines:[
      {id:1,trip_id:1,kind:'cost',status:'active',supplier_id:9,amount:100,due_date:'2026-01-10',mode:'principal'},
      {id:2,trip_id:1,kind:'cost',status:'active',supplier_id:9,amount:50,due_date:'2026-01-20',mode:'principal'}],
    money:[{kind:'supplier_payment',status:'posted',supplier_id:9,amount:120,date:'2026-01-05',no:'P1',method:'Cash'}]};
  const l=tfSupplierLedger({id:9,name:'S',opening_balance:0},data);
  assert.equal(l.balance,30); assert.deepEqual(l.open.map(b=>[b.id,b.open]),[[2,30]]);
});

test('books: trips post balanced entries through the ledger sync', async()=>{
  const {call,env}=env0();
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'sale',product:'package',amount:1000,line_date:day(-20)});
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'sale',product:'flight',mode:'agent',amount:500,line_date:day(-20)});
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'cost',product:'flight',mode:'agent',amount:450,supplier_name:'Air X',line_date:day(-20)});
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'cost',product:'hotel',amount:600,supplier_name:'Hotel Y',line_date:day(-20)});
  await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:102,amount:700,method:'Cash',date:day(-15)});
  await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:102,amount:300,method:'Card',date:day(-2)});
  const save=(await call('boss@x.com','POST','/travel-acc/settings',{settings:{ledger:true, vat_rate:5, vat_on:'full'}})).body;
  // The travel books were already set up automatically on first use (on by default).
  assert.equal(save.settings.ledger,true); assert.ok(save.settings.books_setup);
  const keys=new Set((await env.DB.prepare(`SELECT system_key FROM acc_accounts WHERE client_id=7`).all()).results.map(r=>r.system_key));
  for(const k of ['TRAVEL_REV_FLIGHT','TRAVEL_REV_HOTEL','TRAVEL_COST_FLIGHT','TRAVEL_DEPOSITS','VISA_REV']) assert.ok(keys.has(k),k);
  assert.ok(save.sync&&!save.sync.error, JSON.stringify(save.sync));
  const rows=(await env.DB.prepare(`SELECT j.source_type, SUM(l.debit) d, SUM(l.credit) c FROM acc_journals j JOIN acc_journal_lines l ON l.journal_id=j.id WHERE j.client_id=7 AND j.status='posted' AND j.source_type LIKE 'trip_%' GROUP BY j.id`).all()).results;
  assert.ok(rows.length>=6, JSON.stringify(rows));
  for(const r of rows) assert.ok(Math.abs(r.d-r.c)<0.01, JSON.stringify(r));
  const bal=async key=>{ const r=await env.DB.prepare(`SELECT COALESCE(SUM(l.credit-l.debit),0) b FROM acc_journal_lines l JOIN acc_journals j ON j.id=l.journal_id JOIN acc_accounts a ON a.id=l.account_id WHERE j.client_id=7 AND j.status='posted' AND a.system_key=?`).bind(key).first(); return Math.round(r.b*100)/100; };
  assert.equal(await bal('TRAVEL_COMMISSION'),Math.round((50-50*50/(1000+50))*100)/100);   // agent margin less its share of VAT
  assert.equal(await bal('TRAVEL_VAT'),Math.round((1000*5/105+50*5/105)*100)/100);
  assert.equal(await bal('TRAVEL_DEPOSITS'),0);       // deposits applied on travel
  assert.equal(await bal('AR'),-500);                  // debit balance: 1500 sold − 1000 received
  assert.equal(await bal('AP'),1050);                  // airline 450 + hotel 600
  assert.equal(await bal('TRAVEL_PREPAID'),0);         // costs released on travel
});

test('bank matching: card / transfer money ↔ statement lines by amount, date and reference', async()=>{
  const {call,env}=env0();
  await call('boss@x.com','POST','/travel-acc/trip/from-quote',{id:101});
  const a=(await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:250,method:'Bank transfer',ref:'FT777',date:day(-2)})).body;
  await call('boss@x.com','POST','/travel-acc/money',{kind:'receipt',trip_id:101,amount:90,method:'Cash',date:day(-2)});
  await env.DB.prepare(`CREATE TABLE acc_bank_recon_lines (id INTEGER PRIMARY KEY AUTOINCREMENT,client_id INTEGER NOT NULL,session_id INTEGER NOT NULL,txn_date TEXT,description TEXT,amount REAL,balance REAL,reference TEXT,match_status TEXT NOT NULL DEFAULT 'unmatched',matched_payment_entry_id INTEGER,created_at TEXT NOT NULL)`).run();
  await env.DB.prepare(`INSERT INTO acc_bank_recon_lines (client_id,session_id,txn_date,description,amount,reference,created_at) VALUES (7,1,?,?,250,'FT777','x'),(7,1,?,?,250,'','x'),(7,1,?,?,90,'','x')`).bind(day(-1),'TRANSFER AHMED',day(-1),'OTHER',day(-2),'CASH DEP').run();
  const r=(await call('acc@x.com','POST','/travel-acc/bank/auto-match')).status; assert.equal(r,403);
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{roles:{'acc@x.com':'accounts'}}});
  const m=(await call('acc@x.com','POST','/travel-acc/bank/auto-match')).body;
  assert.equal(m.matched,1); assert.equal(m.left_money,0);
  const tr=(await call('acc@x.com','GET','/travel-acc/trip?id=101')).body; assert.equal(tr.money.find(x=>x.id===a.id).bank_line_id,1);
});

/* ── professional features ── */
import {tfBspParse,tfBspRecon,tfPlanReminders,tfOwnerSummary,tfYearEnd} from './travel-accounts-pro.js';
import {tfLoad as tfLoadAll} from './travel-accounts.js';

function r2(){ const m=new Map(); return {put:async(k,v,o)=>{ m.set(k,{v,o}); }, get:async k=>m.has(k)?{body:m.get(k).v}:null, _m:m}; }

test('wallet, payment plan + ageing, margin, bill check, fx supplier, agent credit, expenses, blocks', async()=>{
  const t=env0(), {call}=t; t.env.UMRAH_DOCS=r2();
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{roles:{'acc@x.com':'accounts'}, min_margin_pct:15, bill_tolerance_pct:2, expense_over:500, commission:{on:true, pct:10}}});
  // Cancelled trip 103: 1000 received, 600 kept as customer credit.
  await call('boss@x.com','POST','/travel-acc/money',{trip_id:103,kind:'receipt',amount:1000,date:day(-5)});
  const rf=(await call('boss@x.com','POST','/travel-acc/money',{trip_id:103,kind:'refund',amount:600,method:'Customer credit',note:'Kept for next trip'})).body;
  assert.equal(rf.status,'posted');
  // Same customer books again (same phone) — trip 104 from the copy.
  t.trips.push({Id:104, client_name:'Omar Q', client_phone:'55503333', package_name:'Georgia', departure_date:day(30), status:'confirmed', pax:1, sell_price:2000, cost_price:1800});
  let tr=(await call('boss@x.com','GET','/travel-acc/trip?id=104')).body;
  assert.equal(tr.wallet,600);
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:104,kind:'sale',amount:2000});
  assert.equal((await call('boss@x.com','POST','/travel-acc/money',{trip_id:104,kind:'receipt',amount:700,method:'Customer credit'})).status,400);
  assert.equal((await call('boss@x.com','POST','/travel-acc/money',{trip_id:104,kind:'receipt',amount:600,method:'Customer credit'})).body.status,'posted');
  tr=(await call('boss@x.com','GET','/travel-acc/trip?id=104')).body; assert.equal(tr.wallet,0); assert.equal(tr.summary.balance,1400);
  // Cash book leaves customer credit out.
  const cb=(await call('boss@x.com','GET','/travel-acc/report?kind=cashbook')).body; assert.ok(!cb.rows.some(r=>r.method==='Customer credit'));
  // Payment plan: two instalments, the first already late.
  const pl=(await call('boss@x.com','POST','/travel-acc/plan',{trip_id:104, items:[{due:day(-40),amount:1000},{due:day(10),amount:1000}]})).body;
  assert.equal(pl.plan.items[0].status,'part'); assert.equal(pl.plan.items[0].open,400); assert.ok(pl.plan.items[0].overdue_days>=40);
  const age=(await call('boss@x.com','GET','/travel-acc/report?kind=ageing')).body;
  const row=age.rows.find(r=>r.trip_id===104); assert.equal(row.d60,400); assert.equal(row.current,1000);
  const ex=(await call('boss@x.com','GET','/travel-acc/report?kind=exceptions')).body.rows;
  assert.ok(ex.some(e=>e.kind==='instalment_late'&&e.trip_id===104));
  // Cost with an expected price: bill 5% over → flagged; paying the supplier needs a confirm.
  const cl=(await call('acc@x.com','POST','/travel-acc/lines',{trip_id:104,kind:'cost',amount:1890,expected:1800,supplier_name:'Tbilisi DMC'})).body;
  assert.equal(cl.bill_ok,0);
  assert.ok((await call('boss@x.com','GET','/travel-acc/report?kind=exceptions')).body.rows.some(e=>e.kind==='bill_diff'));
  assert.ok((await call('boss@x.com','GET','/travel-acc/report?kind=exceptions')).body.rows.some(e=>e.kind==='low_margin'));   // 110/2000 = 5.5% < 15%
  const sup=(await call('boss@x.com','GET','/travel-acc/suppliers')).body.rows.find(s=>s.name==='Tbilisi DMC');
  const p1=await call('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:sup.id,amount:1890});
  assert.equal(p1.status,409); assert.equal(p1.body.code,'bill_diff');
  assert.equal((await call('acc@x.com','POST','/travel-acc/lines/bill-accept',{id:cl.id})).status,200);
  assert.equal((await call('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:sup.id,amount:1890})).status,200);
  // Foreign-currency supplier: billed USD 1000 @ 3.64, paid USD 1000 @ 3.60 → 40 exchange gain.
  await call('acc@x.com','POST','/travel-acc/suppliers',{name:'NY Hotels',currency:'USD'});
  const ny=(await call('boss@x.com','GET','/travel-acc/suppliers')).body.rows.find(s=>s.name==='NY Hotels');
  await call('acc@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'cost',supplier_id:ny.id,fc_currency:'USD',fc_amount:1000,fx_rate:3.64});
  await call('acc@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:ny.id,fc_currency:'USD',fc_amount:1000,fx_rate:3.6});
  const led=(await call('boss@x.com','GET','/travel-acc/supplier?id='+ny.id)).body;
  assert.equal(led.fx_diff,40); assert.equal(led.balance,0);
  // B2B agent with a 1000 credit limit: a sale from sales staff that would go over waits for a manager.
  await call('boss@x.com','POST','/travel-acc/agents',{name:'Doha Partners', credit_limit:1000, commission_pct:5});
  await call('boss@x.com','POST','/travel-acc/trip/meta',{id:102, agent:'Doha Partners'});
  const ag=(await call('sales@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'sale',amount:1500})).body;
  assert.equal(ag.status,'pending'); assert.match(ag.message,/credit limit/);
  const agents=(await call('boss@x.com','GET','/travel-acc/agents')).body.rows; assert.equal(agents[0].name,'Doha Partners');
  // Office expense over 500 from accounts → approval; approved → branch net.
  const e=(await call('acc@x.com','POST','/travel-acc/expenses',{category:'rent',amount:3000,payee:'Landlord'})).body;
  assert.equal(e.status,'pending'); assert.match(e.no,/^TEX-/);
  const ap=(await call('boss@x.com','GET','/travel-acc/approvals')).body.rows; assert.ok(ap.some(a=>a.type==='expense'));
  assert.equal((await call('boss@x.com','POST','/travel-acc/approvals/decide',{type:'expense',id:e.id,decision:'approve'})).status,200);
  const bn=(await call('boss@x.com','GET','/travel-acc/report?kind=branch_net')).body; assert.equal(bn.totals.expenses,3000);
  // Block: 2000 advance for 4 rooms, one used, release passed → write off what is left.
  const blk=(await call('boss@x.com','POST','/travel-acc/blocks',{supplier_name:'Makkah Hotel',name:'Ramadan block',package:'Umrah Ramadan',depart_date:day(-3),release_date:day(-20),units:4,unit_cost:500})).body;
  const mh=(await call('boss@x.com','GET','/travel-acc/suppliers')).body.rows.find(s=>s.name==='Makkah Hotel');
  await call('boss@x.com','POST','/travel-acc/money',{kind:'supplier_payment',supplier_id:mh.id,amount:2000,block_id:blk.id,date:day(-30)});
  await call('acc@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'cost',supplier_id:mh.id,amount:500,block_id:blk.id});
  let bl=(await call('boss@x.com','GET','/travel-acc/blocks')).body.rows[0]; assert.equal(bl.advance_left,1500); assert.equal(bl.units_left,3); assert.equal(bl.expired,true);
  const wo=(await call('boss@x.com','POST','/travel-acc/blocks/writeoff',{id:blk.id})).body; assert.equal(wo.written_off,1500);
  assert.equal((await call('boss@x.com','GET','/travel-acc/supplier?id='+mh.id)).body.balance,0);
  // Attachment on the expense.
  const up=(await call('acc@x.com','POST','/travel-acc/files',{entity:'expense',entity_id:e.id,name:'rent.pdf',type:'application/pdf',data:Buffer.from('%PDF-1.4 test').toString('base64')})).body;
  assert.ok(up.id); assert.equal((await call('acc@x.com','GET',`/travel-acc/files?entity=expense&id=${e.id}`)).body.rows.length,1);
  // Reports all answer.
  for(const k of ['quote_vs_actual','commission','departure_pl','yoy','customers','year_end','expenses','blocks','agents']){ const r=await call('boss@x.com','GET','/travel-acc/report?kind='+k); assert.equal(r.status,200,k); }
  assert.equal((await call('acc@x.com','GET','/travel-acc/report?kind=commission')).status,403);
  const exp=(await call('boss@x.com','GET','/travel-acc/export?kind=money')).body; assert.ok(exp.rows.length>=5);
  const cust=(await call('boss@x.com','GET','/travel-acc/report?kind=customers')).body; const om=cust.rows.find(r=>r.name==='Omar Q'); assert.equal(om.trips,1); assert.equal(om.cancelled,1);
  // Books: wallet, fx, write-off and expenses post and balance.
  await accLedgerEnsureSchema(t.env); await t.env.DB.prepare(`INSERT OR IGNORE INTO acc_settings (client_id, base_currency, updated_at) VALUES (7,'QAR','x')`).run();
  const st=(await call('boss@x.com','POST','/travel-acc/settings',{settings:{ledger:true}})).body; assert.ok(!st.sync?.error, JSON.stringify(st.sync));
  const rows=(await t.env.DB.prepare(`SELECT j.source_type, SUM(l.debit) d, SUM(l.credit) c FROM acc_journals j JOIN acc_journal_lines l ON l.journal_id=j.id WHERE j.client_id=7 AND j.status='posted' AND j.source_type LIKE 'trip_%' GROUP BY j.id`).all()).results;
  for(const k of ['trip_fx','trip_block_writeoff','trip_expense']) assert.ok(rows.some(r=>r.source_type===k), k+' '+JSON.stringify(rows.map(r=>r.source_type)));
  for(const r of rows) assert.ok(Math.abs(r.d-r.c)<0.01, JSON.stringify(r));
  const bal=async key=>{ const r=await t.env.DB.prepare(`SELECT COALESCE(SUM(l.credit-l.debit),0) b FROM acc_journal_lines l JOIN acc_journals j ON j.id=l.journal_id JOIN acc_accounts a ON a.id=l.account_id WHERE j.client_id=7 AND j.status='posted' AND a.system_key=?`).bind(key).first(); return Math.round(r.b*100)/100; };
  assert.equal(await bal('TRAVEL_CREDIT'),0);   // 600 kept, 600 used
  assert.equal(await bal('FX_GAIN_LOSS'),40);
});

test('payment link + webhook (idempotent), owner summary, instalment reminders, BSP reconciliation, books', async()=>{
  const t=env0(), {call}=t;
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{pay_link:{template:'https://pay.test/?a={amount}&r={ref}'}, owner_summary:{on:true, phone:'55509999'}}});
  const sec=(await call('boss@x.com','POST','/travel-acc/pay-link/secret')).body; assert.match(sec.webhook,/k=[a-f0-9]{40}$/);
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'sale',amount:5000});
  const tr=(await call('boss@x.com','GET','/travel-acc/trip?id=101')).body; assert.equal(tr.pay_link,'https://pay.test/?a=5000.00&r=T101');
  const hook=async(k,b)=>{ const res=await handleTravelAccounts(new Request('https://w.test'+sec.webhook.replace(/k=.*/,'k='+k),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),t.env,t.deps); return {status:res.status, body:await res.json()}; };
  const k=sec.webhook.split('k=')[1];
  assert.equal((await hook('bad',{txn:'x1',ref:'T101',amount:1000})).status,403);
  assert.equal((await hook(k,{txn:'x1',ref:'T101',amount:1000,status:'paid'})).body.no,'TR-00001');
  assert.equal((await hook(k,{txn:'x1',ref:'T101',amount:1000,status:'paid'})).body.duplicate,true);
  assert.equal((await call('boss@x.com','GET','/travel-acc/trip?id=101')).body.summary.received,1000);
  // Instalment reminder due today + owner summary through the daily job.
  await call('boss@x.com','POST','/travel-acc/plan',{trip_id:101, items:[{due:day(-60),amount:1000},{due:day(0),amount:2000},{due:day(15),amount:2000}]});
  const out=await tfRunDaily(t.env,t.client,7,{waSend:t.deps.waSend,nccLatest:t.deps.nccLatest});
  assert.equal(out.owner_summary,true); assert.equal(out.instalments_sent,1);
  assert.ok(t.sent.some(m=>/instalment 2/.test(m.text?.body||'')&&/pay\.test/.test(m.text.body)));
  assert.ok(t.sent.some(m=>/Customers owe/.test(m.text?.body||'')));
  const again=await tfRunDaily(t.env,t.client,7,{waSend:t.deps.waSend,nccLatest:t.deps.nccLatest}); assert.ok(!again.owner_summary&&!again.instalments_sent);
  // BSP: one match, one wrong fare, one we never recorded, one refund not passed on.
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'sale',product:'flight',mode:'agent',amount:1300});
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'cost',product:'flight',mode:'agent',amount:1100,supplier_name:'QR',ref:'157-2400000001'});
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'cost',product:'flight',mode:'agent',amount:900,supplier_name:'QR',ref:'1572400000002'});
  const csv='Ticket Number;Type;Issue Date;Passenger;Net Amount\n1572400000001;TKTT;01/11/2026;KHAN/SARA;1100.00\n1572400000002;TKTT;02/11/2026;ALI/AHMED;950.00\n1572400000009;TKTT;03/11/2026;X/Y;500\n1572400000001;RFND;05/11/2026;KHAN/SARA;-300';
  assert.equal(tfBspParse(csv).rows.length,4);
  assert.equal((await call('boss@x.com','POST','/travel-acc/bsp/import',{csv})).body.imported,4);
  const rec=(await call('boss@x.com','GET','/travel-acc/bsp')).body;
  assert.equal(rec.counts.ok,1); assert.equal(rec.counts.wrong_fare,1); assert.equal(rec.counts.not_recorded,1); assert.equal(rec.counts.refund_not_passed,1);
  // Books: expense, write-off, fx, commission entries balance.
  await call('boss@x.com','POST','/travel-acc/expenses',{category:'utilities',amount:250});
  await accLedgerEnsureSchema(t.env); await t.env.DB.prepare(`INSERT OR IGNORE INTO acc_settings (client_id, base_currency, updated_at) VALUES (7,'QAR','x')`).run();
  const st=(await call('boss@x.com','POST','/travel-acc/settings',{settings:{ledger:true}})).body;
  assert.ok(!st.sync?.error, JSON.stringify(st.sync));
  const rows=(await t.env.DB.prepare(`SELECT j.source_type, SUM(l.debit) d, SUM(l.credit) c FROM acc_journals j JOIN acc_journal_lines l ON l.journal_id=j.id WHERE j.client_id=7 AND j.status='posted' AND j.source_type LIKE 'trip_%' GROUP BY j.id`).all()).results;
  assert.ok(rows.some(r=>r.source_type==='trip_expense'), JSON.stringify(rows));
  for(const r of rows) assert.ok(Math.abs(r.d-r.c)<0.01, JSON.stringify(r));
});

test('finance report data: active lines, trips and posted office expenses in one call (reports role)', async()=>{
  const {call}=env0();
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'sale',product:'visa',amount:300,line_date:day(-3)});
  const c=(await call('boss@x.com','POST','/travel-acc/lines',{trip_id:101,kind:'cost',product:'visa',amount:200,supplier_name:'Embassy',line_date:day(-3)})).body;
  await call('boss@x.com','POST','/travel-acc/lines/cancel',{id:c.id, reason:'wrong'});
  await call('boss@x.com','POST','/travel-acc/expenses',{date:day(-2),category:'rent',amount:150,method:'Cash'});
  const f=(await call('boss@x.com','GET','/travel-acc/finance')).body;
  assert.equal(f.currency,'QAR');
  assert.deepEqual(f.lines.map(l=>[l.product,l.type,l.amount]),[['visa','sale',300]]);
  assert.ok(f.trips.some(t=>t.trip_id===101));
  assert.equal(f.expenses.length,1); assert.equal(f.expenses[0].amount,150);
  assert.equal((await call('sales@x.com','GET','/travel-acc/finance')).status,403);
});

test('Finance setup: GCC / India presets, per-line GST, currency and year, simple chart, lock once posted', async()=>{
  // Per-line tax: India package 5% on the full price, an agent air ticket 18% on the commission only.
  const IN=tfSettings({tax_rules:TF_TAX_PRESETS.IN.rules, vat_rate:18, vat_on:'margin'});
  const v=tfVatLines(IN,[{kind:'sale',product:'package',amount:10500},{kind:'cost',product:'package',amount:9000},
    {kind:'sale',product:'flight',mode:'agent',amount:20000},{kind:'cost',product:'flight',mode:'agent',amount:19000}]);
  assert.equal(v,Math.round((10500*5/105+1000*18/118)*100)/100);
  // Without rules the one rate still applies (old behaviour).
  assert.equal(tfVatLines(tfSettings({vat_rate:5,vat_on:'full'}),[{kind:'sale',product:'hotel',amount:1050}]),50);
  for(const k of ['QA','AE','SA','BH','OM','KW','IN']) assert.ok(TF_TAX_PRESETS[k].currency,k);

  const {call,env}=env0({deal_currency:''});
  let me=(await call('boss@x.com','GET','/travel-acc/me')).body; assert.equal(me.setup_needed,true);
  const g=(await call('boss@x.com','GET','/travel-acc/setup')).body;
  assert.equal(g.presets.AE.rate,5); assert.equal(g.presets.IN.fy,4); assert.equal(g.book.journals,0);
  assert.equal((await call('sales@x.com','GET','/travel-acc/setup')).status,403);
  assert.equal((await call('sales@x.com','POST','/travel-acc/setup',{country:'IN'})).status,403);

  // India, simple chart, GSTIN fills the state code.
  const s=(await call('boss@x.com','POST','/travel-acc/setup',{country:'IN', currency:'INR', fy_start_month:4, tax_name:'GST', tax_rate:18, tax_on:'margin',
    tax_rules:TF_TAX_PRESETS.IN.rules, tax_reg_no:'32ABCDE1234F1Z5', coa:'simple'})).body;
  assert.equal(s.ok,true); assert.equal(s.currency,'INR'); assert.equal(s.currency_locked,null);
  assert.equal(s.settings.tax_rules.package.rate,5); assert.equal(s.settings.coa,'simple'); assert.ok(s.settings.setup_done);
  const a=await env.DB.prepare(`SELECT base_currency, fy_start_month, gstin, state_code FROM acc_settings WHERE client_id=7`).first();
  assert.deepEqual({...a},{base_currency:'INR', fy_start_month:4, gstin:'32ABCDE1234F1Z5', state_code:'32'});
  const keys=new Set((await env.DB.prepare(`SELECT system_key FROM acc_accounts WHERE client_id=7`).all()).results.map(x=>x.system_key));
  assert.ok(!keys.has('TRAVEL_REV_FLIGHT')&&keys.has('TOUR_REV')&&keys.has('TRAVEL_DEPOSITS'), [...keys].join());
  const vat=await env.DB.prepare(`SELECT name FROM acc_accounts WHERE client_id=7 AND system_key='TRAVEL_VAT'`).first();
  assert.equal(vat.name,'GST Payable — Travel');
  me=(await call('boss@x.com','GET','/travel-acc/me')).body; assert.equal(me.setup_needed,false); assert.equal(me.currency,'INR');

  // Once entries are posted the book's currency stays; the answer says so.
  await call('boss@x.com','POST','/travel-acc/lines',{trip_id:102,kind:'sale',product:'package',amount:1050,line_date:day(-20)});
  await call('boss@x.com','POST','/travel-acc/settings',{settings:{ledger:true}});
  const n=(await env.DB.prepare(`SELECT COUNT(*) n FROM acc_journals WHERE client_id=7`).first()).n; assert.ok(n>0);
  const r=(await call('boss@x.com','POST','/travel-acc/setup',{country:'AE', currency:'AED', fy_start_month:1})).body;
  assert.deepEqual(r.currency_locked,{book_currency:'INR', book_fy:4});
  assert.equal((await env.DB.prepare(`SELECT base_currency b FROM acc_settings WHERE client_id=7`).first()).b,'INR');
  assert.equal(r.settings.vat_rate,5); assert.equal(r.settings.vat_on,'margin'); assert.deepEqual(r.settings.tax_rules,{});
});

test('Finance setup: detailed chart adds the per-product travel accounts', async()=>{
  const {call,env}=env0();
  const r=(await call('boss@x.com','POST','/travel-acc/setup',{country:'QA', coa:'detailed'})).body;
  assert.equal(r.currency,'QAR'); assert.equal(r.settings.vat_on,'none');
  const keys=new Set((await env.DB.prepare(`SELECT system_key FROM acc_accounts WHERE client_id=7`).all()).results.map(x=>x.system_key));
  for(const k of ['TRAVEL_REV_FLIGHT','TRAVEL_COST_HOTEL','TRAVEL_DEPOSITS']) assert.ok(keys.has(k),k);
});

test('after an advance: balance reminder every N days from the last payment', ()=>{
  const off=tfSettings({}), on=tfSettings({reminders:{after_days:7}});
  assert.equal(off.reminders.after_days, 0);
  const t={trip_id:5, depart_date:'2026-03-30'}, s={balance:500, received:200, recorded:true};
  const money=[{trip_id:5, kind:'receipt', status:'posted', date:'2026-01-10'}, {trip_id:6, kind:'receipt', status:'posted', date:'2026-01-25'}];
  assert.equal(tfAdvanceReminderStage(t,s,money,off,'2026-01-30'), null);
  assert.equal(tfAdvanceReminderStage(t,s,money,on,'2026-01-15'), null);
  const a=tfAdvanceReminderStage(t,s,money,on,'2026-01-17');
  assert.equal(a.stage, 'a2026-01-10#1'); assert.equal(a.after, true);
  assert.equal(tfAdvanceReminderStage(t,s,money,on,'2026-01-24').stage, 'a2026-01-10#2');
  // A new payment starts again; fully paid, nothing received, travelled or closed → none.
  assert.equal(tfAdvanceReminderStage(t,s,[...money,{trip_id:5, kind:'receipt', status:'posted', date:'2026-01-20'}],on,'2026-01-24'), null);
  assert.equal(tfAdvanceReminderStage(t,{...s,balance:0},money,on,'2026-01-24'), null);
  assert.equal(tfAdvanceReminderStage(t,{...s,received:0},money,on,'2026-01-24'), null);
  assert.equal(tfAdvanceReminderStage(t,s,money,on,'2026-04-02'), null);
  assert.equal(tfAdvanceReminderStage({...t,closed_at:'x'},s,money,on,'2026-01-24'), null);
});
