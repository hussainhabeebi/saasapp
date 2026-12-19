// 💼 Umrah Finance (Phase 2): pure rules (umrah-finance.js) and the routes on SQLite
// (umrah-finance-routes.js through handleUmrahOps), following the client's own examples.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ufStatement,ufSummary,ufInvoiceBalance,ufAgeBucket,ufTripProfit,ufHamlaDue,ufCreditCheck,ufCleanAgent,ufAgentRate} from './umrah-finance.js';
import {uoAmountInWords} from './umrah-ops.js';
import {umrahTestEnv} from './umrah-test-env.js';

/* ── pure ── */
test('statement of account: the brief\'s sample closes at QAR 3,000', ()=>{
  const st=ufStatement({opening_balance:1000},[
    {date:'2026-11-03',type:'invoice',ref:'001',debit:2200,credit:0},{date:'2026-11-10',type:'invoice',ref:'002',debit:1350,credit:0},
    {date:'2026-11-12',type:'payment',ref:'RC',debit:0,credit:2000},{date:'2026-11-14',type:'credit_note',ref:'CN',debit:0,credit:450},
    {date:'2026-11-20',type:'invoice',ref:'003',debit:900,credit:0}],'','');
  assert.deepEqual(st.rows.map(r=>r.balance),[3200,4550,2550,2100,3000]);
  assert.equal(st.closing,3000);
  assert.equal(uoAmountInWords(st.closing),'Qatari Riyals Three Thousand Only');
  // Opening for a later period carries everything before it.
  assert.equal(ufStatement({opening_balance:1000},[{date:'2026-10-01',debit:500,credit:0},{date:'2026-11-01',debit:100,credit:0}],'2026-11-01','').opening,1500);
});

test('consolidated invoice summary, invoice balance, ageing, credit limit, agreed rates', ()=>{
  const lines=[...Array(5)].map(()=>({product:'Saudi multiple entry visa',rate:440,qty:1,discount:0,amount:440})).concat([...Array(3)].map(()=>({product:'Umrah visa',rate:450,qty:1,discount:0,amount:450})));
  assert.deepEqual(ufSummary(lines).map(g=>[g.product,g.qty,g.amount]),[['Saudi multiple entry visa',5,2200],['Umrah visa',3,1350]]);
  const inv={id:1,total:3550,status:'issued'};
  assert.deepEqual(ufInvoiceBalance(inv,[{invoice_id:1,amount:1000}],[{invoice_id:1,amount:550,status:'issued'}]),{paid:1000,credited:550,balance:2000,status:'partial'});
  assert.equal(ufAgeBucket('2026-11-01','2026-12-15'),'d60');
  assert.equal(ufAgeBucket('2026-12-20','2026-12-15'),'current');
  assert.equal(ufCreditCheck({credit_limit:5000},4000,1500).over,500);
  assert.ok(ufCreditCheck({credit_limit:0},99999,1).ok);
  const a=ufCleanAgent({name:'Gulf Agent',rates:{'Saudi multiple entry':'440','':5,'x':'abc'}}).agent;
  assert.deepEqual(a.rates,{'Saudi multiple entry':440});
  assert.equal(ufAgentRate(a,'saudi MULTIPLE entry'),440);
});

test('trip profit: actual bills replace the estimate per cost group; Hamla 40 × 50 = 2,000', ()=>{
  const dep={cost_per_pax:500,visa_cost:300,hamla_share_per_pax:50};
  assert.deepEqual(ufHamlaDue(dep,40),{basis:'per pax',rate:50,pax:40,due:2000});
  assert.equal(ufHamlaDue({...dep,hamla_share_per_trip:1800},40).due,1800);
  const est=ufTripProfit({sales:33000,pax:40,visas:40,dep,bills:[]});
  assert.equal(est.costs,40*500+40*300+2000);
  const act=ufTripProfit({sales:33000,pax:40,visas:40,dep,bills:[{kind:'bill',category:'bus',amount:9000},{kind:'bill',category:'hotel',amount:9500},{kind:'bill',category:'hamla',amount:2000},{kind:'bill',category:'bus',amount:999,reversed_at:'x'}]});
  assert.deepEqual(act.rows.map(r=>[r.key,r.used,r.source]),[['direct',18500,'actual'],['visa',12000,'estimate'],['hamla',2000,'actual'],['commission',0,'estimate']]);
  assert.equal(act.profit,33000-18500-12000-2000);
});

/* ── routes ── */
async function setup(){
  const t=umrahTestEnv({umrah_ops_enabled:'Yes'});
  const on=await t.call('boss@x.com','PUT','/umrah-ops/settings',{finance_enabled:true});
  assert.equal(on.status,200); assert.equal(on.body.finance_enabled,true);
  return t;
}
const pp=n=>Array.from({length:n},(_,i)=>({full_name:`P${i}`,passport_no:`X${Math.random().toString(36).slice(2,9)}`}));

test('finance switch: separate, needs Umrah Ops, owner/admin only, off with Ops', async ()=>{
  const t=umrahTestEnv({umrah_ops_enabled:'Yes'});
  assert.equal((await t.call('boss@x.com','GET','/umrah-ops/fin/agents')).status,403);
  assert.equal((await t.call('acc@x.com','PUT','/umrah-ops/settings',{finance_enabled:true})).status,403);
  assert.equal((await t.call('boss@x.com','PUT','/umrah-ops/settings',{finance_enabled:true})).body.finance_enabled,true);
  assert.equal((await t.call('boss@x.com','GET','/umrah-ops/fin/agents')).status,200);
  await t.call('boss@x.com','PUT','/umrah-ops/settings',{enabled:false});
  assert.equal(t.client.umrah_finance_enabled,'No');
  const t2=umrahTestEnv({});
  assert.equal((await t2.call('boss@x.com','PUT','/umrah-ops/settings',{finance_enabled:true})).status,400);
});

test('B2B: agreed rates, credit limit + override, weekly invoice without duplicates, receipt over 3 invoices, SOA', async ()=>{
  const {call}=await setup();
  assert.equal((await call('sales@x.com','POST','/umrah-ops/fin/agents',{name:'X'})).status,403);
  const ag=(await call('acc@x.com','POST','/umrah-ops/fin/agents',{name:'Gulf Travel',payment_terms_days:7,credit_limit:5000,opening_balance:1000,opening_date:'2026-11-01',rates:{'Saudi multiple entry':440,'Saudi Umrah':450,'7 days':700}})).body.agent;
  assert.equal(ag.code,'AG0001');
  // 5 multiple-entry visas at the agreed 440 (no price typed).
  const v=await call('sales@x.com','POST','/umrah-ops/visas',{agent_id:ag.id,visa_type:'Saudi multiple entry',price:'',applicants:[...Array(5)].map((_,i)=>({full_name:'A'+i}))});
  assert.equal(v.status,200,JSON.stringify(v.body)); assert.ok(v.body.visas.every(x=>x.total===440));
  // Opening 1000 + 2200 = 3200 owed; another 3 × 450 = 1350 → 4550, within 5000.
  assert.equal((await call('sales@x.com','POST','/umrah-ops/visas',{agent_id:ag.id,visa_type:'Saudi Umrah',applicants:[{full_name:'B1'},{full_name:'B2'},{full_name:'B3'}]})).status,200);
  // Over the limit: refused for sales, allowed with a manager's override.
  const over=await call('sales@x.com','POST','/umrah-ops/visas',{agent_id:ag.id,visa_type:'Saudi Umrah',applicants:[{full_name:'C1'},{full_name:'C2'}]});
  assert.equal(over.status,409); assert.equal(over.body.credit,true);
  assert.equal((await call('sales@x.com','POST','/umrah-ops/visas',{agent_id:ag.id,visa_type:'Saudi Umrah',credit_override:true,applicants:[{full_name:'C1'},{full_name:'C2'}]})).status,409);
  assert.equal((await call('boss@x.com','POST','/umrah-ops/visas',{agent_id:ag.id,visa_type:'Saudi Umrah',credit_override:true,applicants:[{full_name:'C1'}]})).status,200);
  // Weekly invoice: the 5 multiple-entry + 3 Umrah visas → 3,550 (the brief's sample invoice).
  let det=(await call('acc@x.com','GET',`/umrah-ops/fin/agent?id=${ag.id}`)).body;
  assert.equal(det.uninvoiced.length,9);
  const first8=det.uninvoiced.filter(u=>u.ref<'UV-000009').map(u=>({type:u.type,id:u.id}));
  const inv1=(await call('acc@x.com','POST','/umrah-ops/fin/invoices',{agent_id:ag.id,items:first8,date:'2026-11-07'})).body.invoice;
  assert.equal(inv1.total,3550); assert.equal(inv1.due_date,'2026-11-14');
  assert.deepEqual(inv1.summary.map(s=>[s.product,s.qty,s.rate]),[['Saudi multiple entry',5,440],['Saudi Umrah',3,450]]);
  const dup=await call('acc@x.com','POST','/umrah-ops/fin/invoices',{agent_id:ag.id,items:first8.slice(0,1)});
  assert.equal(dup.status,409);
  // Package booking under the agent at the agreed 700 + visa 450.
  const {body:d}=await call('ops@x.com','POST','/umrah-ops/departures',{package:'7 days',depart_date:'2026-12-05',rate_adult:850,visa_rate:500,buses:[{}]});
  const dep=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.departure.id}`)).body;
  const bk=await call('boss@x.com','POST','/umrah-ops/bookings',{departure_id:dep.departure.id,bus_id:dep.buses[0].id,agent_id:ag.id,credit_override:true,passengers:pp(1)});
  assert.equal(bk.status,200,JSON.stringify(bk.body)); assert.equal(bk.body.booking.total,1150);
  det=(await call('acc@x.com','GET',`/umrah-ops/fin/agent?id=${ag.id}`)).body;
  const inv2=(await call('acc@x.com','POST','/umrah-ops/fin/invoices',{agent_id:ag.id,items:det.uninvoiced.filter(u=>u.type==='visa').map(u=>({type:u.type,id:u.id})),date:'2026-11-14'})).body.invoice;
  const inv3=(await call('acc@x.com','POST','/umrah-ops/fin/invoices',{agent_id:ag.id,items:[{type:'booking',id:bk.body.booking.id}],date:'2026-11-15'})).body.invoice;
  assert.deepEqual([inv2.total,inv3.total],[450,1150]);
  assert.deepEqual(inv3.lines.map(l=>[l.product,l.qty,l.rate]),[['Umrah 7 days',1,700],['Saudi Umrah',1,450]]);
  // One receipt across three invoices.
  const rc=await call('acc@x.com','POST','/umrah-ops/fin/agent-receipts',{agent_id:ag.id,amount:5000,method:'Bank transfer',paid_on:'2026-11-20',
    allocations:[{invoice_id:inv1.id,amount:3550},{invoice_id:inv2.id,amount:450},{invoice_id:inv3.id,amount:500}]});
  assert.equal(rc.status,200,JSON.stringify(rc.body)); assert.equal(rc.body.unallocated,500);
  const tooMuch=await call('acc@x.com','POST','/umrah-ops/fin/allocate',{payment_id:rc.body.payment.id,allocations:[{invoice_id:inv3.id,amount:651}]});
  assert.equal(tooMuch.status,400);
  const invs=(await call('acc@x.com','GET',`/umrah-ops/fin/invoices?agent_id=${ag.id}`)).body.invoices;
  assert.deepEqual(invs.map(i=>[i.no,i.status,i.balance]),[['INV-00003','partial',650],['INV-00002','paid',0],['INV-00001','paid',0]]);
  // Credit note against INV-00003, then the statement.
  assert.equal((await call('acc@x.com','POST','/umrah-ops/fin/credit-notes',{agent_id:ag.id,invoice_id:inv3.id,amount:700,reason:'x'})).status,400);
  await call('acc@x.com','POST','/umrah-ops/fin/credit-notes',{agent_id:ag.id,invoice_id:inv3.id,amount:150,reason:'Goodwill',date:'2026-11-21'});
  const soa=(await call('acc@x.com','GET',`/umrah-ops/fin/soa?agent_id=${ag.id}&from=2026-11-01&to=2099-12-31`)).body;
  // 1000 + 3550 + 450 + 1150 − 5000 − 150 = 1000
  assert.equal(soa.opening,1000); assert.equal(soa.closing,1000);
  assert.equal(soa.closing_words,'Qatari Riyals One Thousand Only');
  assert.equal(soa.rows[soa.rows.length-1].balance,1000);
  // Cancelling an invoice frees its items; one with money on it can't be cancelled.
  assert.equal((await call('acc@x.com','POST','/umrah-ops/fin/invoices/cancel',{id:inv1.id,reason:'x'})).status,400);
});

test('credit agent: visa released before payment; readiness ignores the balance', async ()=>{
  const {call}=await setup();
  const ag=(await call('acc@x.com','POST','/umrah-ops/fin/agents',{name:'Credit Co',allow_credit:true})).body.agent;
  const cash=(await call('acc@x.com','POST','/umrah-ops/fin/agents',{name:'Cash Co',allow_credit:false})).body.agent;
  const mk=async a=>(await call('sales@x.com','POST','/umrah-ops/visas',{agent_id:a.id,visa_type:'Saudi Umrah',price:450,full_name:'V'})).body.visas[0];
  const v1=await mk(ag), v2=await mk(cash);
  for(const v of [v1,v2]) await call('ops@x.com','POST','/umrah-ops/visas/status',{id:v.id,status:'received',visa_number:'N'+v.id});
  assert.equal((await call('ops@x.com','POST','/umrah-ops/visas/delivery',{id:v1.id,delivery_status:'sent'})).status,200);
  assert.equal((await call('ops@x.com','POST','/umrah-ops/visas/delivery',{id:v2.id,delivery_status:'sent'})).status,403);
});

test('suppliers, Hamla settlement, trip profit from bills, and every report runs', async ()=>{
  const {call}=await setup();
  const {body:d}=await call('ops@x.com','POST','/umrah-ops/departures',{package:'5 days',depart_date:'2026-12-07',rate_adult:500,visa_rate:0,cost_per_pax:300,hamla_share_per_pax:50,buses:[{}]});
  const dep=(await call('ops@x.com','GET',`/umrah-ops/departure?id=${d.departure.id}`)).body;
  for(let i=0;i<4;i++) await call('sales@x.com','POST','/umrah-ops/bookings',{departure_id:dep.departure.id,bus_id:dep.buses[0].id,passengers:pp(10).map(p=>({...p,visa_need:'none'}))});
  const ham=(await call('acc@x.com','POST','/umrah-ops/fin/suppliers',{name:'Al Manaseek',type:'hamla'})).body.supplier;
  const bus=(await call('acc@x.com','POST','/umrah-ops/fin/suppliers',{name:'Bus Co',type:'bus',opening_balance:100})).body.supplier;
  const h=(await call('acc@x.com','GET','/umrah-ops/fin/hamla')).body;
  assert.deepEqual([h.rows[0].pax,h.rows[0].due,h.rows[0].to_bill],[40,2000,2000]);
  assert.equal((await call('acc@x.com','POST','/umrah-ops/fin/hamla/post',{departure_id:dep.departure.id,supplier_id:ham.id})).body.amount,2000);
  assert.equal((await call('acc@x.com','POST','/umrah-ops/fin/hamla/post',{departure_id:dep.departure.id,supplier_id:ham.id})).status,400); // no double billing
  await call('acc@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:bus.id,kind:'bill',amount:8000,category:'bus',departure_id:dep.departure.id});
  const pay=(await call('acc@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:bus.id,kind:'payment',amount:5000,method:'Bank transfer'})).body.txn;
  await call('acc@x.com','POST','/umrah-ops/fin/supplier-txns',{supplier_id:bus.id,kind:'bill',amount:1200,category:'overhead'});
  let s=(await call('acc@x.com','GET',`/umrah-ops/fin/supplier?id=${bus.id}`)).body.supplier;
  assert.equal(s.balance,100+8000-5000+1200);
  await call('acc@x.com','POST','/umrah-ops/fin/supplier-txns/reverse',{id:pay.id,reason:'bounced'});
  s=(await call('acc@x.com','GET',`/umrah-ops/fin/supplier?id=${bus.id}`)).body.supplier;
  assert.equal(s.balance,9300);
  const trip=(await call('acc@x.com','GET',`/umrah-ops/fin/trip?departure_id=${dep.departure.id}`)).body;
  assert.equal(trip.sales,20000);
  assert.deepEqual(trip.rows.map(r=>[r.key,r.used,r.source]),[['direct',8000,'actual'],['visa',0,'estimate'],['hamla',2000,'actual'],['commission',0,'estimate']]);
  assert.equal(trip.profit,10000);
  assert.equal((await call('sales@x.com','GET','/umrah-ops/fin/trip?departure_id='+dep.departure.id)).status,403);
  for(const kind of ['sales','collections','receivables','payables','expenses','refunds','trips','pnl','staff']){
    const r=await call('boss@x.com','GET',`/umrah-ops/fin/report?kind=${kind}&from=2026-01-01&to=2099-12-31`);
    assert.equal(r.status,200,kind+' '+JSON.stringify(r.body)); assert.ok(Array.isArray(r.body.rows)&&r.body.columns.length,kind);
  }
  const trips=(await call('boss@x.com','GET','/umrah-ops/fin/report?kind=trips&from=2026-01-01&to=2099-12-31')).body;
  assert.equal(trips.rows[0][11],10000);
  const pnl=(await call('boss@x.com','GET','/umrah-ops/fin/report?kind=pnl&from=2026-01-01&to=2099-12-31')).body;
  const tot=pnl.rows[pnl.rows.length-1];
  assert.deepEqual(tot.slice(1),[20000,10000,10000,1200,8800]);
  const sum=(await call('boss@x.com','GET','/umrah-ops/fin/summary')).body;
  assert.equal(sum.supplier_payable,9300+2000);
});
