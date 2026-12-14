/* ── 💼 Travel accounts — routes for the professional features (called from travel-accounts-routes.js) ──
   GET  /travel-acc/plan?trip_id=            POST /travel-acc/plan {trip_id, items:[{due, amount, label}]}
   POST /travel-acc/lines/bill {id, bill_no, amount}        supplier's actual bill vs the expected cost
   POST /travel-acc/lines/bill-accept {id, note}            a manager / accounts accepts the difference
   GET  /travel-acc/agents   POST /travel-acc/agents {id?, name, …}   GET /travel-acc/agent?id=
   GET  /travel-acc/blocks   POST /travel-acc/blocks {id?, …}  POST /travel-acc/blocks/writeoff {id, amount?, date?}  /blocks/close {id}
   GET  /travel-acc/expenses POST /travel-acc/expenses {…}  POST /travel-acc/expenses/cancel {id, reason}
   POST /travel-acc/bsp/import {csv}         GET /travel-acc/bsp?from=&to=
   GET  /travel-acc/files?entity=&id=        POST /travel-acc/files {entity, entity_id, trip_id, name, type, data(base64)}
   GET  /travel-acc/file?id=                 download
   POST /travel-acc/commission/pay {month}   mark the month's due commission as paid
   GET  /travel-acc/wallet?key=              customer credit
   GET  /travel-acc/export?kind=money|lines|trips|suppliers|expenses&from=&to=
   GET  /travel-acc/finance                  sale / cost lines, trips, office expenses (Finance report)
   GET  /travel-acc/owner-summary            the text of the daily owner summary (preview)
   POST /travel-acc/pay-link/secret          new webhook secret (manager)
   POST /travel-acc/pay-webhook?c=&k=        payment provider callback (no session) ── */
import {m2,day,tfOn,tfEnsureSchema,tfLoadSettings,tfLoad,tfSettings,tfBlockUse,TF_METHODS,TF_EXPENSE_CATS} from './travel-accounts.js';
import {booksOtherExpenses,booksInfo} from './books-link.js';
import {umrahAccLink} from './umrah-accounting.js';
import {tfWallet,tfPlanFor,tfAgentStatement,tfAgentsSummary,tfBlocksSummary,tfBspParse,tfBspRecon,tfCommission,tfExport,tfOwnerSummary,tfExpenseReport} from './travel-accounts-pro.js';

const MAX_FILE=4*1024*1024;
const FILE_ENTITIES=['trip','line','money','expense','block','supplier'];

export function tfPayLink(settings,t,amount){
  const tpl=settings?.pay_link?.template; if(!tpl) return '';
  const v={amount:m2(amount).toFixed(2), ref:`T${t.trip_id}`, name:t.name||'', phone:String(t.phone||'').replace(/\D/g,'')};
  return tpl.replace(/\{(amount|ref|name|phone)\}/g,(m,k)=>encodeURIComponent(v[k]));
}

/* Payment provider → us. Idempotent on the transaction id: a repeated call never records a second receipt. */
export async function tfPayWebhook(request,env,{getClient,json,audit,nextNo}){
  const url=new URL(request.url), cid=Number(url.searchParams.get('c')), key=String(url.searchParams.get('k')||'');
  if(request.method!=='POST') return json({error:'POST only'},405);
  if(!(cid>0)||!key) return json({error:'Missing account or key'},400);
  const c=await getClient(env,cid).catch(()=>null); if(!c||!tfOn(c)) return json({error:'Unknown account'},404);
  await tfEnsureSchema(env);
  const settings=await tfLoadSettings(env,cid), secret=settings.pay_link.secret;
  let same=!!secret&&secret.length===key.length; for(let i=0;i<Math.max(secret.length,key.length);i++) if(secret.charCodeAt(i)!==key.charCodeAt(i)) same=false;
  if(!same) return json({error:'Bad key'},403);
  const b=await request.json().catch(()=>({}));
  const pick=(...k)=>{ for(const x of k){ const v=x.split('.').reduce((o,p)=>o?.[p],b); if(v!=null&&v!=='') return v; } return ''; };
  const txn=String(pick('txn','transaction_id','id','data.id','payment_id')).slice(0,80), ref=String(pick('ref','reference','order_id','data.reference','metadata.ref')), amount=m2(pick('amount','data.amount'));
  const status=String(pick('status','data.status')||'paid').toLowerCase();
  if(!txn) return json({error:'Missing transaction id'},400);
  if(!/^(paid|success|succeeded|captured|completed|approved)$/.test(status)) return json({ok:true, ignored:status});
  const tripId=Number((ref.match(/T?(\d+)/i)||[])[1]);
  const trip=tripId>0?await env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,tripId).first():null;
  if(!trip) return json({error:'Unknown trip reference'},404);
  if(!(amount>0)) return json({error:'Missing amount'},400);
  const now=new Date().toISOString();
  const claim=await env.DB.prepare(`INSERT OR IGNORE INTO tf_pay_events (client_id, txn, trip_id, amount, status, at) VALUES (?,?,?,?,?,?)`).bind(cid,txn,tripId,amount,status,now).run();
  if(!claim.meta?.changes) return json({ok:true, duplicate:true});
  const no=await nextNo(env,cid,'receipt');
  const r=await env.DB.prepare(`INSERT INTO tf_money (client_id, no, kind, trip_id, amount, method, date, ref, note, status, created_by, created_at) VALUES (?,?,'receipt',?,?,'Online link',?,?,?,'posted','online',?)`)
    .bind(cid,no,tripId,amount,now.slice(0,10),txn,'Paid online',now).run();
  await env.DB.prepare(`UPDATE tf_pay_events SET money_id=? WHERE client_id=? AND txn=?`).bind(r.meta.last_row_id,cid,txn).run();
  await audit(env,cid,tripId,'money',r.meta.last_row_id,'receipt',`${no} ${amount} Online link (txn ${txn})`,'online');
  return json({ok:true, no});
}

const b64ToBytes=s=>{ const bin=atob(String(s||'').replace(/^data:[^,]*,/,'')); const u=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) u[i]=bin.charCodeAt(i); return u; };

export async function tfProRoutes(x){
  const {env,c,cid,path,method,qp,body,settings,role,by,need,json,today,currency,load,getTrip,editable,supplierId,audit,nextNo,lockDate,err,clip,nowIso}=x;
  const P=p=>path===`/travel-acc/${p}`;

  /* ── payment plans ── */
  if(P('plan')&&method==='GET'){ const data=await tfLoad(env,cid); await getTrip(qp('trip_id')); return json({plan:tfPlanFor(data,Number(qp('trip_id')),null,today), currency}); }
  if(P('plan')&&method==='POST'){
    need('plans'); const t=await getTrip(body.trip_id); if(t.closed_at) throw err(409,'This trip is closed.');
    const items=(Array.isArray(body.items)?body.items:[]).slice(0,24).map(i=>({due:day(i.due), amount:m2(i.amount), label:clip(i.label,60)})).filter(i=>i.amount>0);
    if(items.some(i=>!i.due)) return json({error:'Every instalment needs a due date.'},400);
    await env.DB.prepare(`INSERT INTO tf_plans (client_id, trip_id, data_json, by, at) VALUES (?,?,?,?,?) ON CONFLICT(client_id, trip_id) DO UPDATE SET data_json=excluded.data_json, by=excluded.by, at=excluded.at`).bind(cid,t.trip_id,JSON.stringify(items),by,nowIso()).run();
    await audit(env,cid,t.trip_id,'plan',t.trip_id,items.length?'save':'clear',items.map(i=>`${i.due} ${i.amount}`).join(', '),by);
    const data=await tfLoad(env,cid), plan=tfPlanFor(data,t.trip_id,null,today);
    return json({ok:true, plan, message:plan&&Math.abs(plan.differs)>0.004?`The instalments add up to ${plan.total}, the trip's sale is ${m2(plan.total-plan.differs)}.`:''});
  }

  /* ── supplier bill vs expected ── */
  if(P('lines/bill')&&method==='POST'){
    need('costs'); const l=await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=? AND id=? AND kind='cost'`).bind(cid,Number(body.id)).first(); if(!l) return json({error:'Cost line not found.'},404);
    const t=await getTrip(l.trip_id); await editable(t,l.line_date);
    const amount=m2(body.amount)>0?m2(body.amount):m2(l.amount), expected=m2(l.expected)>0?m2(l.expected):m2(l.amount), tol=Number(settings.bill_tolerance_pct)||0;
    const ok=Math.abs(amount-expected)<=expected*tol/100+0.004?1:0;
    await env.DB.prepare(`UPDATE tf_lines SET bill_no=?, amount=?, expected=?, bill_ok=? WHERE client_id=? AND id=?`).bind(clip(body.bill_no,60),amount,expected,ok,cid,l.id).run();
    await audit(env,cid,l.trip_id,'line',l.id,'bill',`bill ${clip(body.bill_no,60)} ${amount} (expected ${expected})${ok?'':' — differs, to check'}`,by);
    return json({ok:true, bill_ok:ok, diff:m2(amount-expected), message:ok?'Bill matches the expected cost.':`Bill is ${m2(amount-expected)} ${amount>expected?'more':'less'} than expected — flagged before payment.`});
  }
  if(P('lines/bill-accept')&&method==='POST'){
    need('approve_bills'); const l=await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first(); if(!l) return json({error:'Not found.'},404);
    await env.DB.prepare(`UPDATE tf_lines SET bill_ok=1 WHERE client_id=? AND id=?`).bind(cid,l.id).run();
    await audit(env,cid,l.trip_id,'line',l.id,'bill_accept',`${l.amount} vs expected ${l.expected}${body.note?' — '+clip(body.note,200):''}`,by);
    return json({ok:true});
  }

  /* ── B2B agents ── */
  if(P('agents')&&method==='GET'){ need('agents'); const data=await load(); return json({rows:tfAgentsSummary(data,settings), currency}); }
  if(P('agents')&&method==='POST'){
    need('agents'); const name=clip(body.name,120); if(!name) return json({error:'Agent name is required.'},400);
    const f=[name,clip(body.phone,30),clip(body.email,120),Math.max(0,m2(body.credit_limit)),Math.max(0,Math.min(365,Math.floor(Number(body.terms_days)||0))),Math.max(0,Math.min(100,Number(body.commission_pct)||0)),body.active===false?0:1,clip(body.notes,500)];
    try{
      if(Number(body.id)>0){ const r=await env.DB.prepare(`UPDATE tf_agents SET name=?, phone=?, email=?, credit_limit=?, terms_days=?, commission_pct=?, active=?, notes=? WHERE client_id=? AND id=?`).bind(...f,cid,Number(body.id)).run(); if(!r.meta?.changes) return json({error:'Agent not found.'},404); await audit(env,cid,null,'agent',body.id,'edit',name,by); return json({ok:true, id:Number(body.id)}); }
      const r=await env.DB.prepare(`INSERT INTO tf_agents (client_id, name, phone, email, credit_limit, terms_days, commission_pct, active, notes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(cid,...f,nowIso()).run();
      await audit(env,cid,null,'agent',r.meta.last_row_id,'add',name,by); return json({ok:true, id:r.meta.last_row_id});
    }catch(e){ if(/UNIQUE/i.test(String(e.message))) return json({error:'An agent with this name already exists.'},409); throw e; }
  }
  if(P('agent')&&method==='GET'){
    need('agents'); const a=await env.DB.prepare(`SELECT * FROM tf_agents WHERE client_id=? AND id=?`).bind(cid,Number(qp('id'))).first(); if(!a) return json({error:'Agent not found.'},404);
    return json({...tfAgentStatement(a,await load(),settings), currency});
  }

  /* ── supplier blocks / advances ── */
  if(P('blocks')&&method==='GET'){ need('blocks'); return json({rows:tfBlocksSummary(await tfLoad(env,cid),today), currency}); }
  if(P('blocks')&&method==='POST'){
    need('blocks'); const name=clip(body.name,120); if(!name) return json({error:'Give the block a name (e.g. "Hajj 2027 — Hilton 40 rooms").'},400);
    const sid=await supplierId(body); if(!sid) return json({error:'Pick the supplier.'},400);
    const f=[sid,name,clip(body.package,140),day(body.depart_date),day(body.release_date),Math.max(0,Math.floor(Number(body.units)||0)),Math.max(0,m2(body.unit_cost)),clip(body.notes,500)];
    if(Number(body.id)>0){ const r=await env.DB.prepare(`UPDATE tf_blocks SET supplier_id=?, name=?, package=?, depart_date=?, release_date=?, units=?, unit_cost=?, notes=? WHERE client_id=? AND id=?`).bind(...f,cid,Number(body.id)).run(); if(!r.meta?.changes) return json({error:'Block not found.'},404); await audit(env,cid,null,'block',body.id,'edit',name,by); return json({ok:true, id:Number(body.id)}); }
    const r=await env.DB.prepare(`INSERT INTO tf_blocks (client_id, supplier_id, name, package, depart_date, release_date, units, unit_cost, notes, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(cid,...f,by,nowIso()).run();
    await audit(env,cid,null,'block',r.meta.last_row_id,'add',`${name} ${f[5]} × ${f[6]}`,by); return json({ok:true, id:r.meta.last_row_id});
  }
  if((P('blocks/writeoff')||P('blocks/close'))&&method==='POST'){
    need('blocks'); const b=await env.DB.prepare(`SELECT * FROM tf_blocks WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first(); if(!b) return json({error:'Block not found.'},404);
    if(P('blocks/close')){ await env.DB.prepare(`UPDATE tf_blocks SET status='closed' WHERE client_id=? AND id=?`).bind(cid,b.id).run(); await audit(env,cid,null,'block',b.id,'close','',by); return json({ok:true}); }
    need('approve'); const data=await tfLoad(env,cid), u=tfBlockUse(b,data), date=day(body.date)||today;
    const lk=await lockDate(env,cid); if(lk&&date<=lk) return json({error:`The books are locked up to ${lk}.`},409);
    const amt=m2(body.amount)>0?Math.min(m2(body.amount),u.advance_left):u.advance_left;
    if(!(amt>0)) return json({error:'Nothing left of the advance to write off.'},400);
    await env.DB.prepare(`UPDATE tf_blocks SET writeoff=?, writeoff_date=?, status='closed' WHERE client_id=? AND id=?`).bind(m2(m2(b.writeoff)+amt),date,cid,b.id).run();
    await audit(env,cid,null,'block',b.id,'writeoff',`${amt} unused advance written off${body.note?' — '+clip(body.note,200):''}`,by);
    return json({ok:true, written_off:amt});
  }

  /* ── office expenses / petty cash ── */
  if(P('expenses')&&method==='GET'){ need('expenses'); return json({...tfExpenseReport(await tfLoad(env,cid),{from:qp('from'),to:qp('to')}), cats:TF_EXPENSE_CATS.map(([k,n])=>[k,n]), currency}); }
  if(P('expenses')&&method==='POST'){
    need('expenses'); const amount=m2(body.amount), date=day(body.date)||today;
    if(!(amount>0)) return json({error:'Enter an amount above 0.'},400);
    if(date>today) return json({error:'The date can\'t be in the future.'},400);
    const lk=await lockDate(env,cid); if(lk&&date<=lk) return json({error:`The books are locked up to ${lk} — use a later date.`},409);
    const branch=clip(body.branch,40); if(branch&&settings.branches.length&&!settings.branches.includes(branch)) return json({error:'Pick a branch from Settings → Branches.'},400);
    const cat=TF_EXPENSE_CATS.some(k=>k[0]===body.category)?body.category:'other', mtd=TF_METHODS.includes(body.method)?body.method:'Cash';
    const over=Number(settings.expense_over)||0, status=over>0&&amount>over&&role!=='manager'?'pending':'posted';
    const no=await nextNo(env,cid,'expense');
    const r=await env.DB.prepare(`INSERT INTO tf_expenses (client_id, no, date, branch, category, amount, method, payee, note, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(cid,no,date,branch,cat,amount,mtd,clip(body.payee,120),clip(body.note,300),status,by,nowIso()).run();
    await audit(env,cid,null,'expense',r.meta.last_row_id,'add',`${no} ${cat} ${amount} ${mtd}${status==='pending'?' — waiting for approval':''}`,by);
    return json({ok:true, id:r.meta.last_row_id, no, status, message:status==='pending'?`Over the ${over} limit — sent to a manager for approval.`:''});
  }
  if(P('expenses/cancel')&&method==='POST'){
    need('cancel'); const reason=clip(body.reason,200); if(!reason) return json({error:'Give a reason.'},400);
    const e=await env.DB.prepare(`SELECT * FROM tf_expenses WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first(); if(!e) return json({error:'Not found.'},404);
    if(!['posted','pending'].includes(e.status)) return json({error:'Already cancelled.'},409);
    const lk=await lockDate(env,cid); if(lk&&e.date<=lk) return json({error:`The books are locked up to ${lk}.`},409);
    await env.DB.prepare(`UPDATE tf_expenses SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(reason,by,nowIso(),cid,e.id).run();
    await audit(env,cid,null,'expense',e.id,'cancel',`${e.no} ${e.amount} — ${reason}`,by);
    return json({ok:true});
  }

  /* ── BSP / airline settlement ── */
  if(P('bsp/import')&&method==='POST'){
    need('bsp'); const parsed=tfBspParse(body.csv); if(parsed.error) return json({error:parsed.error},400);
    if(!parsed.rows.length) return json({error:'No ticket rows found in the file.'},400);
    const now=nowIso(), stmts=parsed.rows.slice(0,5000).map(r=>env.DB.prepare(`INSERT INTO tf_bsp (client_id, ticket, kind, date, amount, pax, airline, imported_by, imported_at) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(client_id, ticket, kind) DO UPDATE SET date=excluded.date, amount=excluded.amount, pax=excluded.pax, airline=excluded.airline, imported_by=excluded.imported_by, imported_at=excluded.imported_at`).bind(cid,r.ticket,r.kind,r.date,r.amount,r.pax,r.airline,by,now));
    for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i,i+50));
    await audit(env,cid,null,'bsp',null,'import',`${stmts.length} rows`,by);
    return json({ok:true, imported:stmts.length});
  }
  if(P('bsp')&&method==='GET'){
    need('bsp'); const bsp=((await env.DB.prepare(`SELECT * FROM tf_bsp WHERE client_id=?`).bind(cid).all()).results)||[];
    return json({...tfBspRecon(await load(),bsp,{from:qp('from'),to:qp('to')}), currency});
  }

  /* ── attachments (bills, receipts, tickets) ── */
  if(P('files')&&method==='GET'){
    const ent=clip(qp('entity'),20), id=Number(qp('id'));
    const rows=((await env.DB.prepare(`SELECT id, entity, entity_id, trip_id, name, type, size, by, at FROM tf_files WHERE client_id=? AND entity=? AND entity_id=? ORDER BY id`).bind(cid,ent,id).all()).results)||[];
    return json({rows});
  }
  if(P('files')&&method==='POST'){
    need('files'); if(!env.UMRAH_DOCS) return json({error:'File storage is not set up.'},503);
    const ent=FILE_ENTITIES.includes(body.entity)?body.entity:''; if(!ent) return json({error:'Unknown entry type.'},400);
    const bytes=b64ToBytes(body.data); if(!bytes.length) return json({error:'The file is empty.'},400);
    if(bytes.length>MAX_FILE) return json({error:'Files up to 4 MB.'},413);
    const type=/^(image\/(png|jpeg|webp|gif)|application\/pdf)$/.test(String(body.type||''))?body.type:'application/octet-stream';
    let tripId=Number(body.trip_id)>0?Number(body.trip_id):null; if(tripId) await getTrip(tripId);
    const name=clip(body.name,120).replace(/[^\w.\- ()]/g,'_')||'file', key=`travel-acc/${cid}/${ent}/${Number(body.entity_id)||0}/${Date.now()}-${name}`;
    await env.UMRAH_DOCS.put(key,bytes,{httpMetadata:{contentType:type}});
    const r=await env.DB.prepare(`INSERT INTO tf_files (client_id, entity, entity_id, trip_id, r2_key, name, type, size, by, at) VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(cid,ent,Number(body.entity_id)||0,tripId,key,name,type,bytes.length,by,nowIso()).run();
    await audit(env,cid,tripId,'file',r.meta.last_row_id,'attach',`${name} on ${ent} #${body.entity_id}`,by);
    return json({ok:true, id:r.meta.last_row_id});
  }
  if(P('file')&&method==='GET'){
    const f=await env.DB.prepare(`SELECT * FROM tf_files WHERE client_id=? AND id=?`).bind(cid,Number(qp('id'))).first(); if(!f) return json({error:'Not found.'},404);
    const o=await env.UMRAH_DOCS?.get(f.r2_key); if(!o) return json({error:'File missing from storage.'},404);
    return new Response(o.body,{headers:{'Content-Type':f.type||'application/octet-stream','Content-Disposition':`inline; filename="${f.name.replace(/"/g,'')}"`,'Access-Control-Allow-Origin':'*'}});
  }

  /* ── staff commission ── */
  if(P('commission/pay')&&method==='POST'){
    need('commission'); const data=await load(), rep=tfCommission(data,settings,body.month,today);
    const due=rep.rows.filter(r=>!r.paid&&r.fully_paid&&r.amount>0); if(!due.length) return json({error:'Nothing due to pay for this month.'},400);
    const now=nowIso();
    await env.DB.batch(due.map(r=>env.DB.prepare(`INSERT OR IGNORE INTO tf_comm (client_id, trip_id, email, amount, month, by, at) VALUES (?,?,?,?,?,?,?)`).bind(cid,r.trip_id,r.email,r.amount,rep.month,by,now)));
    await audit(env,cid,null,'commission',null,'pay',`${rep.month}: ${due.length} trips, ${m2(due.reduce((a,r)=>a+r.amount,0))}`,by);
    return json({ok:true, trips:due.length, total:m2(due.reduce((a,r)=>a+r.amount,0))});
  }

  /* ── wallet, export, owner summary preview, pay-link secret ── */
  if(P('wallet')&&method==='GET'){ const key=clip(qp('key'),140); return json({...tfWallet(key,await tfLoad(env,cid)), currency}); }
  if(P('export')&&method==='GET'){
    need('reports'); const rows=tfExport(clip(qp('kind'),20),await load(),settings,{from:qp('from'),to:qp('to')});
    if(!rows) return json({error:'Unknown export'},400); return json({rows, currency});
  }
  // 💰 Finance report (Travel Agency → Finance): the recorded sale / cost lines, trips and office
  // expenses in one call — the page groups them by trip, line of business and month.
  if(P('finance')&&method==='GET'){
    need('reports'); const data=await load();
    return json({currency, setup_needed:!settings.setup_done, tax:{name:settings.vat_name, country:settings.country}, lines:tfExport('lines',data,settings,{}).filter(l=>l.status==='active'), trips:tfExport('trips',data,settings,{}),
      expenses:tfExport('expenses',data,settings,{}).filter(x=>x.status==='posted'),
      // The rest of the business from the same books: general Finance expenses, bills, payroll… — so this
      // report and Accounting → P&L agree. Trip Accounts' and Umrah's own entries are not repeated.
      other_expenses:settings.ledger?await booksOtherExpenses(env,cid):[],
      books:{...(await booksInfo(env,cid)), trips:!!settings.ledger, umrah:(await umrahAccLink(env,cid)).enabled}});
  }
  if(P('owner-summary')&&method==='GET'){ need('reports'); return json({text:tfOwnerSummary(await load(),settings,{currency,agency:c.client_name||c.business_name||'',today})}); }
  if(P('pay-link/secret')&&method==='POST'){
    need('settings'); const a=new Uint8Array(20); crypto.getRandomValues(a); const secret=[...a].map(x=>x.toString(16).padStart(2,'0')).join('');
    const next=tfSettings({...settings, pay_link:{...settings.pay_link, secret}});
    await env.DB.prepare(`INSERT INTO tf_settings (client_id, data_json, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET data_json=excluded.data_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(cid,JSON.stringify(next),by,nowIso()).run();
    await audit(env,cid,null,'settings',null,'pay_link_secret','new webhook key',by);
    return json({ok:true, webhook:`/travel-acc/pay-webhook?c=${cid}&k=${secret}`});
  }
  return null;
}
