// The cleaning bill: fixed rules, no AI (cleaning-billing.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDraft, totals, allocate, unbilled, reconcile, suggest, timesheet, plannedDates, rateAt, payState } from './cleaning-billing.js';

const line=(o={})=>({id:'a',site_id:1,service:'Office',weekdays:[1,3,5],time:'09:00',minutes:60,rates:[{from:'2000-01-01',rate:1000}],staff_ids:[],from:'2026-01-01',to:null,...o});
const con=(o={})=>({id:1,customer_id:1,billing_mode:'monthly',missed_policy:'credit',start_date:'2026-01-01',end_date:null,bill_from:'2026-01',lines:[line()],...o});
let n=0; const visit=(o={})=>({id:++n,contract_id:1,customer_id:1,line_id:'a',site_id:1,kind:'regular',date:'2026-02-02',plan_date:o.date||'2026-02-02',start_time:'09:00',minutes:60,status:'approved',confirm_state:'',missed_by:'',staff:[],invoice_id:null,...o});
const bill=(c,visits=[],extras=[],cfg={round_minutes:15})=>buildDraft({contract:c,period:'2026-02',visits,extras,cfg,siteName:()=>'HQ'});
const sum=d=>totals(d.lines,[],0).total;

test('monthly: the full fee, part months by days, and a new rate only from its date', ()=>{
  assert.equal(sum(bill(con())),1000);
  assert.equal(sum(bill(con({start_date:'2026-02-15'}))),500);
  assert.equal(sum(bill(con({end_date:'2026-02-07'}))),250);
  const l=line({rates:[{from:'2000-01-01',rate:1000},{from:'2026-03-01',rate:1200}]});
  assert.equal(rateAt(l,'2026-02-28'),1000); assert.equal(rateAt(l,'2026-03-01'),1200);
  assert.equal(sum(bill(con({lines:[l]}))),1000);
});
test('monthly: a missed visit follows the contract: credit, repeat or nothing', ()=>{
  const planned=plannedDates(con(),line(),'2026-02-01','2026-02-28').length; assert.equal(planned,12);
  const miss=visit({status:'missed',missed_by:'company'});
  assert.equal(sum(bill(con(),[miss])),Math.round((1000-83.33)*100)/100);
  assert.equal(sum(bill(con(),[{...miss,missed_by:'customer'}])),1000);
  assert.equal(sum(bill(con({missed_policy:'none'}),[miss])),1000);
  const r=bill(con({missed_policy:'repeat'}),[miss]); assert.equal(sum(r),1000); assert.equal(r.warnings[0].kind,'repeat'); assert.deepEqual(r.visit_ids,[]);
  const done=bill(con({missed_policy:'repeat'}),[miss,visit({kind:'repeat',repeat_of:miss.id})]); assert.equal(done.warnings.length,0); assert.equal(done.visit_ids.length,2);
});
test('per visit: only approved visits, never twice, late ones on the next bill', ()=>{
  const c=con({billing_mode:'per_visit',lines:[line({rates:[{from:'2000-01-01',rate:50}]})]});
  const v=[visit(),visit({date:'2026-02-04'}),visit({status:'done'}),visit({status:'scheduled'}),visit({invoice_id:9}),visit({confirm_state:'problem'}),visit({date:'2026-01-30'}),visit({date:'2026-03-02'})];
  const d=bill(c,v); assert.equal(sum(d),150); assert.deepEqual(d.visit_ids,[v[0].id,v[1].id,v[6].id]);
  assert.deepEqual(d.warnings.map(w=>[w.kind,w.count]),[['unapproved',1],['problem',1]]);
  assert.equal(sum(bill(c,[visit({status:'missed',missed_by:'company'})])),0);
});
test('per hour: every cleaner’s time added up, rounded per visit; a corrected time wins', ()=>{
  const c=con({billing_mode:'per_hour',lines:[line({rates:[{from:'2000-01-01',rate:20}]})]});
  const s=(a,b)=>({staff_id:1,in_at:`2026-02-02T${a}:00Z`,out_at:`2026-02-02T${b}:00Z`});
  assert.equal(sum(bill(c,[visit({staff:[s('09:00','11:04'),s('09:00','11:00')]})])),80);
  assert.equal(sum(bill(c,[visit({billed_minutes:90,staff:[s('09:00','11:00')]})])),30);
  assert.equal(bill(c,[visit()]).warnings[0].kind,'zero');
});
test('a repeat after a complaint is free; a repeat of a missed visit is charged', ()=>{
  const c=con({billing_mode:'per_visit',lines:[line({rates:[{from:'2000-01-01',rate:50}]})]});
  const bad=visit({confirm_state:'problem',problem_fixed_at:'x'}), miss=visit({status:'missed',missed_by:'company'});
  assert.equal(sum(bill(c,[bad,visit({kind:'repeat',repeat_of:bad.id})])),50);
  assert.equal(sum(bill(c,[miss,visit({kind:'repeat',repeat_of:miss.id})])),50);
});
test('extra work: only when the customer approved it and it is done', ()=>{
  const x={contract_id:1,customer_id:1,description:'Sofa',qty:2,unit_price:75.5};
  const d=bill(con(),[],[{...x,id:1,status:'approved',done_on:'2026-02-10'},{...x,id:2,status:'approved',done_on:null},{...x,id:3,status:'sent'},{...x,id:4,status:'declined'},{...x,id:5,status:'approved',done_on:'2026-02-10',invoice_id:3}]);
  assert.equal(sum(d),1151); assert.deepEqual(d.extra_ids,[1]); assert.deepEqual(d.warnings.map(w=>w.kind),['extra','extra_open']);
  assert.deepEqual(totals(d.lines,[{amount:-151}],5),{subtotal:1000,tax:50,total:1050});
});
test('payments: the named invoice first, the rest to the oldest, extra stays as credit', ()=>{
  const inv=[{id:1,customer_id:1,status:'issued',total:100,issue_date:'2026-01-01'},{id:2,customer_id:1,status:'issued',total:200,issue_date:'2026-02-01',due_date:'2026-02-08'},{id:3,customer_id:1,status:'cancelled',total:50,issue_date:'2026-02-02'}];
  const a=allocate(inv,[{customer_id:1,invoice_id:2,amount:250},{customer_id:1,amount:70},{customer_id:1,amount:999,reversed_at:'x'}]);
  assert.equal(a.paid.get(2),200); assert.equal(a.paid.get(1),100); assert.equal(a.credit.get(1),20);
  assert.equal(payState(inv[1],50,'2026-02-09'),'overdue'); assert.equal(payState(inv[1],50,'2026-02-08'),'part'); assert.equal(payState(inv[1],200,'2026-03-08'),'paid');
});
test('done but not billed, and planned / done / billed', ()=>{
  const c=con({billing_mode:'per_visit',lines:[line({rates:[{from:'2000-01-01',rate:50}]})]}), v=[visit(),visit({status:'done'}),visit({invoice_id:7})];
  assert.equal(unbilled({contracts:[c],visits:v,extras:[],invoices:[],today:'2026-02-20'}).reduce((t,x)=>t+x.amount,0),100);
  assert.deepEqual(reconcile(c,v,'2026-02',[{id:7,status:'issued'}]),{planned:3,done:3,approved:2,billed:1,missed:0});
  assert.deepEqual(unbilled({contracts:[con()],visits:[],extras:[],invoices:[{contract_id:1,period:'2026-01',status:'issued'}],today:'2026-03-05'}).map(x=>x.text),['2026-02']);
});
test('replacements: free, not on leave, nearest first; hours and overtime', ()=>{
  const sites=new Map([[1,{lat:25,lng:55}]]), staff=[{id:1,name:'A',active:1,lat:25.2,lng:55},{id:2,name:'B',active:1,lat:25.01,lng:55},{id:3,name:'C',active:1,lat:25,lng:55},{id:4,name:'D',active:1,lat:25,lng:55}];
  const v=visit(), busy=visit({start_time:'09:30',staff:[{staff_id:3}]});
  assert.deepEqual(suggest(v,{staff,visits:[v,busy],leave:[{staff_id:4,status:'approved',from_date:'2026-02-01',to_date:'2026-02-03'}],sites}).map(s=>s.name),['B','A']);
  const t=timesheet(1,'2026-02',{visits:[visit({staff:[{staff_id:1,in_at:'2026-02-02T05:00:00Z',out_at:'2026-02-02T15:00:00Z',late:1}]})],dayHours:8});
  assert.equal(t.minutes,600); assert.equal(t.overtime,120); assert.equal(t.late,1);
});
