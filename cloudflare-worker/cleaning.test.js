// The Cleaning module end to end on the real Worker: contract → visits → phone check-in → approval →
// invoice → payment, and who may do what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { runCleaningForAllClients } from './worker.js';
import { CLN_SCHEMA } from './cleaning-schema.js';
import { cmPut, _resetClientsMirror } from './clients-d1.js';
import { clnConfig, clnLocal } from './cleaning.js';
import { addDays, prevMonth, nextMonth, monthStart } from './cleaning-billing.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const s=db.prepare(sql), r=/^\s*select|returning/i.test(sql)?(s.all(...args),{changes:0}):s.run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid||0)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ db.exec('SAVEPOINT b'); try{ const out=[]; for(const s of stmts) out.push(await s.run()); db.exec('RELEASE b'); return out; }catch(e){ db.exec('ROLLBACK TO b'); throw e; } }};
}
async function sign(payload){
  const body=btoa(JSON.stringify({...payload, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('s'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
const TZ='Asia/Dubai', today=clnLocal(TZ).day, month=today.slice(0,7);
async function world(fn, {client={}}={}){
  const db=new DatabaseSync(':memory:'), files=new Map(), wait=[], sent=[];
  const env={SESSION_SIGNING_KEY:'s', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', WORKER_BASE_URL:'https://worker.test', DB:d1(db),
    HOSPITALITY_MEDIA:{put:async(k,v,o)=>{ files.set(k,{body:v,httpMetadata:o.httpMetadata}); }, get:async k=>files.get(k)||null}};
  _resetClientsMirror?.();
  const row={Id:7, client_name:'Sparkle', authentik_email:'owner@x.test', industry:'cleaning', cleaning_enabled:'Yes', deal_currency:'AED', bot_config:JSON.stringify({timezone:TZ}), ...client};
  const real=globalThis.fetch;
  globalThis.fetch=async(url,opts={})=>{ const u=String(url);
    if(u.includes('razorpay.com')){ sent.push({razorpay:JSON.parse(opts.body)}); return Response.json({short_url:'https://rzp.test/l'+sent.length}); }
    if(/\/records\/7\b/.test(u)) return Response.json(row); if(opts.method&&opts.method!=='GET') return Response.json({}); return Response.json({list:/mxl33bg4wi70fqj/.test(u)?[row]:[]}); };
  const ctx={waitUntil:p=>wait.push(p)};
  const raw=(path,o={})=>worker.fetch(new Request('https://worker.test'+path,o),env,ctx);
  const call=async(who,path,body,form)=>{
    const t=who.includes('@')?await sign({cid:7,email:who}):who;
    const r=await raw('/cleaning/'+path,{method:body||form?'POST':'GET',headers:{Authorization:'Bearer '+t,...(form?{}:{'Content-Type':'application/json'})},...(form?{body:form}:body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,d:await r.json()};
  };
  const ok=async(...a)=>{ const r=await call(...a); assert.equal(r.status,200,a[1]+': '+JSON.stringify(r.d)); return r.d; };
  const settle=async()=>{ while(wait.length) await wait.shift(); };
  try{ await fn({db,env,raw,call,ok,row,sent,settle,files,O:'owner@x.test',data:(w='owner@x.test')=>ok(w,'data')}); await settle(); } finally{ globalThis.fetch=real; }
}
const all7=[0,1,2,3,4,5,6];
async function setup(w, {mode='per_visit', rate=100, start=today, line={}, contract={}}={}){
  const {ok,O}=w;
  const cu=(await ok(O,'customer',{name:'Asha Rao',phone:'0501234567'})).id, si=(await ok(O,'site',{customer_id:cu,name:'Marina 1204',lat:25.08,lng:55.14,radius:150})).id;
  const s1=(await ok(O,'staff',{name:'Mina K',phone:'0507777777'})).id, s2=(await ok(O,'staff',{name:'Ravi P',phone:'0508888888'})).id;
  const k=await ok(O,'contract',{customer_id:cu,name:'Asha home',billing_mode:mode,start_date:start,billing_day:1,due_days:7,tax_pct:5,lines:[{site_id:si,service:'Home',weekdays:all7,time:'09:00',minutes:120,rate,staff_ids:[s1],...line}],...contract});
  return {cu,si,s1,s2,k:k.id,made:k.visits};
}
async function login(w, phone='0507777777'){
  const s=(await w.data()).staff.find(x=>x.phone.endsWith(phone.slice(1))), {code}=await w.ok(w.O,'staff-code',{id:s.id});
  const r=await w.raw('/cleaning/staff/login',{method:'POST',body:JSON.stringify({c:7,phone,code})}); assert.equal(r.status,200); return (await r.json()).token;
}
const photo=id=>{ const f=new FormData(); f.set('id',String(id)); f.set('file',new Blob([new Uint8Array([1,2,3])],{type:'image/jpeg'}),'p.jpg'); return f; };
const todays=(d,k)=>d.visits.find(v=>v.contract_id===k&&v.date===d.today);

test('the schema and migration 0160 are the same', ()=>{
  const n=s=>s.replace(/^--.*$/gm,'').split(';').map(x=>x.replace(/\s+/g,' ').trim()).filter(Boolean);
  assert.deepEqual(n(readFileSync(new URL('./migrations/0160_cleaning.sql',import.meta.url),'utf8')),CLN_SCHEMA.map(s=>s.replace(/\s+/g,' ').trim().replace(/;$/,'')));
});

test('contract → schedule → check-in → approval → invoice → payment', ()=>world(async w=>{
  const {ok,call,O,data,db,settle}=w, {k,cu,s1,made}=await setup(w); assert.ok(made>27);
  const t=await login(w); let me=await ok(t,'staff/me'); const job=me.jobs.find(j=>j.date===today);
  assert.doesNotMatch(JSON.stringify(me),/rate|price|invoice|total|amount/i);
  assert.equal((await call(t,'staff/checkin',{id:job.id,lat:25.08,lng:55.14})).d.code,'CONSENT'); await ok(t,'staff/consent',{});
  assert.equal((await call(t,'staff/checkin',{id:job.id})).d.code,'NO_LOCATION');
  assert.equal((await call(t,'staff/checkin',{id:job.id,lat:25.2,lng:55.14,accuracy:5000})).d.code,'AWAY');
  await ok(t,'staff/checkin',{id:job.id,lat:25.0805,lng:55.14,accuracy:20});
  assert.equal((await call(t,'staff/checkout',{id:job.id})).d.code,'PHOTO');
  await ok(t,'staff/photo',null,photo(job.id)); await ok(t,'staff/checkout',{id:job.id,checklist:['Floors'],report:'All good'}); await settle();
  assert.equal((await call(t,'staff/photo',null,photo(job.id))).status,409);       // finished: no more changes
  let d=await data(), v=todays(d,k); assert.equal(v.status,'done'); assert.equal(v.report,'All good'); assert.equal(v.sent_via,'manual'); assert.equal(v.photos.length,1);
  assert.equal(d.unbilled.reduce((a,x)=>a+x.amount,0),100);
  // The customer: opening the link changes nothing, the button does, once.
  const path=v.link.replace('https://worker.test',''), page=await (await w.raw(path)).text(); assert.match(page,/Confirm the work/); assert.equal(todays(await data(),k).confirm_state,'');
  const press=f=>w.raw(path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:f}); assert.equal((await press('do=confirm')).status,303); await press('do=problem&text=x'); assert.equal(todays(await data(),k).confirm_state,'confirmed');
  await ok(O,'visit',{id:v.id,do:'approve'});
  assert.equal((await ok(O,'drafts',{period:month})).made,1); let i=(await data()).invoices[0]; assert.equal(i.total,105);
  assert.equal((await call(O,'issue',{id:i.id,total:105})).d.code,'EARLY'); assert.equal((await call(O,'issue',{id:i.id,total:90,early:true})).d.code,'CHANGED');
  const r=await ok(O,'issue',{id:i.id,total:105,early:true}); assert.equal(r.send.via,'manual'); assert.match(r.send.text,/CLN-0001/);
  assert.equal((await call(O,'issue',{id:i.id,total:105,early:true})).status,409);
  d=await data(); assert.equal(todays(d,k).invoice_id,i.id); assert.equal(d.unbilled.length,0); assert.equal((await call(O,'visit',{id:v.id,do:'unapprove'})).status,409);
  assert.equal(d.reconcile[month][0].billed,1);
  assert.match(await (await w.raw(d.invoices[0].link.replace('https://worker.test',''))).text(),/AED 105/);
  // Cash on the spot, by the cleaner: receipt for the customer, waiting to be handed over.
  const cash=await ok(t,'staff/cash',{id:job.id,amount:40}); assert.deepEqual(Object.keys(cash).sort(),['ok','receipt','sent']);
  d=await data(); assert.equal(d.invoices[0].balance,65); assert.equal(d.invoices[0].state,'part'); assert.equal(d.payments[0].staff_id,s1); await ok(O,'payment',{id:d.payments[0].id,do:'handover'});
  await ok(O,'payment',{customer_id:cu,invoice_id:i.id,amount:65,method:'bank'}); assert.equal((await data()).invoices[0].state,'paid');
  // Cancelled: the visit can be billed again, the money stays the customer's credit.
  await ok(O,'cancel',{id:i.id,reason:'Wrong name'}); d=await data(); assert.equal(todays(d,k).invoice_id,null); assert.equal(d.credit[cu],105); assert.equal(d.unbilled.length,1);
  await ok(O,'drafts',{period:month}); i=(await data()).invoices.find(x=>x.status==='draft'); await ok(O,'issue',{id:i.id,total:105,early:true}); i=(await data()).invoices[0]; assert.equal(i.number,'CLN-0002'); assert.equal(i.state,'paid');
  assert.ok(db.prepare('SELECT COUNT(*) n FROM cln_audit').get().n>5);
}));

test('roles: supervisor sees no money, accounts asks, only the owner approves', ()=>world(async w=>{
  const {ok,call,O,data}=w, {k,cu,si}=await setup(w,{mode:'monthly',rate:654.37}); await ok(O,'config',{roles:{'sup@x.test':'supervisor','acc@x.test':'accounts'},price_list:[{name:'Sofa',price:150}]});
  const S='sup@x.test', A='acc@x.test', s=await data(S); assert.equal(s.role,'supervisor'); assert.equal(/654\.37|invoices|payments|rates|upi/.exec(JSON.stringify(s)),null);
  assert.equal((await data('other@x.test')).visits,undefined);
  for(const p of ['contract','issue','drafts','payment','config','decide','cancel','compare']) assert.equal((await call(S,p,{})).status,403,p); assert.equal((await call('other@x.test','visit',{})).status,403); assert.equal((await call(A,'issue',{})).status,403);
  // A rate change by accounts waits for the owner.
  const c=(await data()).contracts[0], body={...c,rate_from:nextMonth(month)+'-01',lines:c.lines.map(l=>({...l,rate:900}))};
  assert.equal((await ok(A,'contract',body)).pending,true); let d=await data(); assert.equal(d.contracts[0].lines[0].rates.length,1); assert.equal((await call(A,'decide',{id:d.approvals[0].id,approve:true})).status,403);
  await ok(O,'decide',{id:d.approvals[0].id,approve:true}); d=await data(); assert.deepEqual(d.contracts[0].lines[0].rates.map(r=>r.rate),[654.37,900]);
  // So does a discount; two of them don't overwrite each other.
  await ok(O,'drafts',{period:month}); const inv=(await data()).invoices[0]; await ok(A,'adjust',{id:inv.id,label:'Goodwill',amount:-50}); await ok(A,'adjust',{id:inv.id,label:'Loyalty',amount:-20});
  assert.equal((await data()).invoices[0].total,inv.total); for(const a of (await data()).approvals.filter(a=>a.status==='pending')) await ok(O,'decide',{id:a.id,approve:true}); assert.equal((await data()).invoices[0].adjustments.length,2);
  // Extra work: a supervisor uses the price list; the customer's yes is needed before it can be done or billed.
  assert.equal((await call(S,'extra',{contract_id:k,site_id:si,description:'Balcony',unit_price:5})).status,403);
  const x=await ok(S,'extra',{contract_id:k,site_id:si,description:'Sofa clean',price_item:'Sofa',qty:2}); assert.match(x.send.text,/AED 300/); assert.equal((await call(S,'extra',{id:x.id,do:'finish'})).status,409);
  const link=(await data(S)).extras[0].link.replace('https://worker.test',''); await w.raw(link,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'do=approve'}); await ok(S,'extra',{id:x.id,do:'finish'});
  await ok(O,'drafts',{period:month}); assert.ok((await data()).invoices[0].lines.some(l=>l.kind==='extra'&&l.amount===300));
}));

test('staff sign-in: a wrong number looks the same, five tries, one use, signed out when removed', ()=>world(async w=>{
  const {ok,O,db,raw,call}=w, {s1}=await setup(w), post=(p,b)=>raw('/cleaning/staff/'+p,{method:'POST',body:JSON.stringify({c:7,...b})});
  const a=await (await post('code',{phone:'0507777777'})).json(), b=await (await post('code',{phone:'0500000000'})).json(); assert.deepEqual(a,b);
  let {code}=await ok(O,'staff-code',{id:s1}); assert.doesNotMatch(db.prepare('SELECT hash FROM cln_codes').get().hash,new RegExp(code));
  for(let i=0;i<5;i++) assert.equal((await post('login',{phone:'0507777777',code:'000000'})).status,401); assert.equal((await post('login',{phone:'0507777777',code})).status,401);
  ({code}=await ok(O,'staff-code',{id:s1})); const {token}=await (await post('login',{phone:'0507777777',code})).json(); assert.equal((await post('login',{phone:'0507777777',code})).status,401);
  assert.equal((await call(token,'data')).status,401); assert.equal((await call(token+'x','staff/me')).status,401);
  assert.equal((await call(await login(w,'0508888888'),'staff/checkin',{id:(await w.data()).visits[0].id,lat:1,lng:1})).d.code,'CONSENT');
  await ok(O,'staff',{id:s1,name:'Mina',phone:'0507777777',active:false}); assert.equal((await call(token,'staff/me')).status,401); assert.equal((await w.data()).visits[0].staff.length,0);
}));

test('schedule: edits keep moved visits, absent staff are replaced, someone else’s job is refused', ()=>world(async w=>{
  const {ok,O,data,call}=w, {k,s1,s2}=await setup(w), d=await data(), t=await login(w,'0508888888'); await ok(t,'staff/consent',{});
  assert.equal((await call(t,'staff/checkin',{id:todays(d,k).id,lat:25.08,lng:55.14})).status,403);
  const mv=d.visits.find(v=>v.date===addDays(today,2)); await ok(O,'visit',{id:mv.id,do:'edit',start_time:'15:00'});
  const c=d.contracts[0], n=d.visits.length; await ok(O,'contract',{...c,lines:c.lines.map(l=>({...l,rate:100,time:'10:00'}))}); const e=await data(); assert.equal(e.visits.length,n); assert.equal(e.visits.find(v=>v.id===mv.id).start_time,'15:00'); assert.equal(e.visits.filter(v=>v.start_time==='10:00').length,n-1);
  const r=await ok(O,'absent',{staff_id:s1,date:today}); assert.equal(r.moved[0].staff_id,s2);
}));

test('online payment: told twice, counted once; another account’s notes are refused', ()=>world(async w=>{
  const {ok,O,data,env,db,sent}=w, {k}=await setup(w,{mode:'monthly',rate:1000,contract:{start_date:today}});
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS fp_config (client_id INTEGER PRIMARY KEY, razorpay_key_id TEXT, razorpay_key_secret TEXT, razorpay_webhook_secret TEXT)`).run(); db.exec(`INSERT INTO fp_config (client_id, razorpay_key_id, razorpay_key_secret, razorpay_webhook_secret) VALUES (7,'k','s','wh')`);
  await ok(O,'drafts',{period:month}); let i=(await data()).invoices[0]; await ok(O,'issue',{id:i.id,total:i.total,early:true}); const link=sent.find(x=>x.razorpay).razorpay; assert.equal(link.amount,Math.round(i.total*100)); assert.equal(link.notes.cln_invoice_id,String(i.id));
  const hook=async(notes,id)=>{ const body=JSON.stringify({event:'payment_link.paid',payload:{payment:{entity:{id,amount:link.amount,currency:'AED'}},payment_link:{entity:{notes}}}}); const key=await crypto.subtle.importKey('raw',new TextEncoder().encode('wh'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const sig=[...new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body)))].map(b=>b.toString(16).padStart(2,'0')).join(''); return w.raw(HOOK,{method:'POST',headers:{'X-Razorpay-Signature':sig},body}); };
  await hook(link.notes,'pay_1'); await hook(link.notes,'pay_1'); await hook({...link.notes,cln_client_id:'8'},'pay_2');
  const d=await data(); assert.equal(d.payments.length,1); assert.equal(d.invoices[0].state,'paid');
}));
const HOOK='/financial/razorpay-webhook/7';

test('every 15 minutes: missed visits, last month’s draft and reminders, each once', ()=>world(async w=>{
  const {ok,O,data,env,db}=w, {k}=await setup(w), P=prevMonth(month);
  db.prepare(`UPDATE cln_contracts SET start_date=?, bill_from=?`).run(monthStart(P),P); db.prepare(`UPDATE cln_contracts SET lines_json=replace(lines_json,?,?)`).run(`"from":"${today}"`,`"from":"${monthStart(P)}"`);
  const id=(await data()).visits[0].id; db.prepare(`UPDATE cln_visits SET date=?, plan_date=? WHERE id=?`).run(monthStart(P),monthStart(P),id);
  await runCleaningForAllClients(env,{waitUntil(){}}); await runCleaningForAllClients(env,{waitUntil(){}});
  let d=await data(); assert.equal(d.visits.find(v=>v.id===id).status,'missed'); assert.equal(d.visits.find(v=>v.id===id).missed_by,'company');
  // The supervisor says it was done: it goes on last month's draft, which the owner then approves.
  await ok(O,'visit',{id,do:'done',from:'09:00',to:'11:00',reason:'Phone broken'}); await ok(O,'visit',{id,do:'approve'}); await ok(O,'drafts',{period:P}); d=await data(); const i=d.invoices.find(x=>x.period===P); assert.equal(i.total,105);
  assert.equal(d.visits.find(v=>v.id===id).worked,120);
}));

test('off for accounts without the module; the assistant knows only this customer’s bills', ()=>world(async w=>{
  const {ok,O,data,env,call}=w, {k}=await setup(w,{mode:'monthly',rate:500}); await ok(O,'drafts',{period:month}); const i=(await data()).invoices[0]; await ok(O,'issue',{id:i.id,total:i.total,early:true});
  const {clnBotContext}=await import('./cleaning.js'), t=await clnBotContext(env,w.row,'971501234567','https://worker.test'); assert.match(t,/Unpaid invoice CLN-0001/); assert.doesNotMatch(await clnBotContext(env,w.row,'971509999999','x'),/CLN-0001/);
  assert.equal(clnConfig({roles:{'a@b':'owner','c@d':'accounts'}}).roles['a@b'],undefined);
  w.row.cleaning_enabled='No'; await cmPut?.(env,w.row).catch(()=>{}); _resetClientsMirror?.(); assert.equal((await call(O,'data')).d.code,'MODULE_OFF');
}));
