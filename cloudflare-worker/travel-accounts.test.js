// 💼 Travel Agency → Accounts: routes on real SQL (node:sqlite), the books, reports and the daily job.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleTravelAccounts,tfRunDaily} from './travel-accounts-routes.js';
import {tfTripSummary,tfVat,tfAccEntries,tfReminderStage,tfSettings,tfSupplierLedger} from './travel-accounts.js';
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
  assert.ok(save.accounts_added>=2, JSON.stringify(save));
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
