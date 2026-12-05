/* ── 💼 Umrah Finance — storage and routes (pure rules in umrah-finance.js) ────────────────────────
   Reached through handleUmrahOps (umrah-ops-routes.js) for /umrah-ops/fin/*, after the session,
   the Umrah Ops switch and the role are already known. Refused unless CLIENTS.umrah_finance_enabled.

   GET|POST|PATCH /umrah-ops/fin/agents          GET /umrah-ops/fin/agent?id=   (ledger + uninvoiced)
   GET  /umrah-ops/fin/invoices?agent_id=&status= POST /umrah-ops/fin/invoices {agent_id, items, date}
   GET  /umrah-ops/fin/invoice?id=                POST /umrah-ops/fin/invoices/cancel {id, reason}
   POST /umrah-ops/fin/credit-notes {agent_id, invoice_id?, amount, reason}   …/cancel {id}
   POST /umrah-ops/fin/agent-receipts {agent_id, amount, method, allocations:[{invoice_id, amount}]}
   POST /umrah-ops/fin/allocate {payment_id, allocations}
   GET  /umrah-ops/fin/soa?agent_id=&from=&to=    GET /umrah-ops/fin/ageing
   GET|POST|PATCH /umrah-ops/fin/suppliers        GET /umrah-ops/fin/supplier?id=
   POST /umrah-ops/fin/supplier-txns              POST /umrah-ops/fin/supplier-txns/reverse {id, reason}
   GET  /umrah-ops/fin/trip?departure_id=         GET /umrah-ops/fin/hamla?from=&to=
   POST /umrah-ops/fin/hamla/post {departure_id, supplier_id}
   GET  /umrah-ops/fin/summary                    GET /umrah-ops/fin/report?kind=&from=&to=
   Nothing is deleted: invoices and credit notes are cancelled, receipts and supplier entries are
   reversed; every change is written to uo_audit. ── */
import {uoMoney,uoDay,uoAmountInWords,uoPaymentSummary} from './umrah-ops.js';
import {
  ufOn,ufCan,ufCanMap,ufCleanAgent,ufAgentRate,ufCreditCheck,ufLinesForBooking,ufLineForVisa,ufSummary,ufDueDate,
  ufInvoiceBalance,ufAgeBucket,UF_AGE_BUCKETS,ufStatement,ufCleanSupplier,ufCleanTxn,ufSupplierBalance,UF_COST_CATEGORIES,
  ufTripProfit,ufHamlaDue,UF_TXN_KINDS,
} from './umrah-finance.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const nowIso=()=>new Date().toISOString();
const todayIso=()=>new Date().toISOString().slice(0,10);
const pad=(n,w=5)=>String(n).padStart(w,'0');
const T='TEXT NOT NULL DEFAULT \'\'';

const _ensured=new WeakSet();
export async function ufEnsureSchema(env){
  if(_ensured.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_agents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, code ${T}, name ${T}, active INTEGER NOT NULL DEFAULT 1, data_json TEXT NOT NULL DEFAULT '{}', created_by ${T}, created_at TEXT NOT NULL, updated_by ${T}, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS uq_uo_agent_code ON uo_agents(client_id, code) WHERE code<>''`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no TEXT NOT NULL, agent_id INTEGER NOT NULL, date ${T}, due_date ${T}, status TEXT NOT NULL DEFAULT 'issued', total REAL NOT NULL DEFAULT 0, data_json TEXT NOT NULL DEFAULT '{}', created_by ${T}, created_at TEXT NOT NULL, cancelled_at ${T}, cancelled_by ${T}, UNIQUE(client_id, no))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_inv_agent ON uo_invoices(client_id, agent_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_invoice_items (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, item_type TEXT NOT NULL, item_id INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1)`),
    env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS uq_uo_inv_item ON uo_invoice_items(client_id, item_type, item_id) WHERE active=1`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_credit_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no TEXT NOT NULL, agent_id INTEGER NOT NULL, invoice_id INTEGER, date ${T}, amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'issued', data_json TEXT NOT NULL DEFAULT '{}', created_by ${T}, created_at TEXT NOT NULL, UNIQUE(client_id, no))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_allocations (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, payment_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, amount REAL NOT NULL, created_by ${T}, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_alloc_inv ON uo_allocations(client_id, invoice_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name ${T}, type TEXT NOT NULL DEFAULT 'other', active INTEGER NOT NULL DEFAULT 1, data_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_supplier_txns (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no TEXT NOT NULL, supplier_id INTEGER NOT NULL, kind TEXT NOT NULL, date ${T}, amount REAL NOT NULL, departure_id INTEGER, category ${T}, data_json TEXT NOT NULL DEFAULT '{}', reversed_at ${T}, reversed_by ${T}, created_by ${T}, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_stx_sup ON uo_supplier_txns(client_id, supplier_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_stx_dep ON uo_supplier_txns(client_id, departure_id)`),
  ]);
  _ensured.add(env.DB);
}
async function nextNo(env,cid,kind){
  const r=await env.DB.prepare(`INSERT INTO uo_counters (client_id, kind, n) VALUES (?,?,1) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+1 RETURNING n`).bind(cid,kind).first();
  return Number(r?.n)||1;
}
const audit=(env,cid,entity,id,action,detail,by)=>env.DB.prepare(`INSERT INTO uo_audit (client_id, entity, entity_id, action, detail, by, at) VALUES (?,?,?,?,?,?,?)`).bind(cid,entity,id==null?null:Number(id),action,String(detail||'').slice(0,500),String(by||''),nowIso()).run().catch(()=>{});

const rowAgent=r=>r&&({...J(r.data_json,{}), id:r.id, code:r.code, name:r.name, active:!!r.active});
const rowInv=r=>r&&({...J(r.data_json,{}), id:r.id, no:r.no, agent_id:r.agent_id, date:r.date, due_date:r.due_date, status:r.status, total:r.total, created_by:r.created_by, created_at:r.created_at, cancelled_at:r.cancelled_at});
const rowCn=r=>r&&({...J(r.data_json,{}), id:r.id, no:r.no, agent_id:r.agent_id, invoice_id:r.invoice_id, date:r.date, amount:r.amount, status:r.status, created_by:r.created_by});
const rowSup=r=>r&&({...J(r.data_json,{}), id:r.id, name:r.name, type:r.type, active:!!r.active});
const rowTxn=r=>r&&({...J(r.data_json,{}), id:r.id, no:r.no, supplier_id:r.supplier_id, kind:r.kind, date:r.date, amount:r.amount, departure_id:r.departure_id, category:r.category, reversed_at:r.reversed_at, created_by:r.created_by, created_at:r.created_at});
const rowItem=r=>({...J(r.data_json,{}), ...r, data_json:undefined});

export async function ufAgent(env,cid,id){
  await ufEnsureSchema(env);
  return rowAgent(await env.DB.prepare(`SELECT * FROM uo_agents WHERE id=? AND client_id=?`).bind(Number(id)||0,cid).first());
}

/* ── an agent's whole ledger ── */
export async function ufAgentLedger(env,cid,agent){
  const aid=Number(agent.id);
  const [bk,vs,inv,items,cn,ap]=await Promise.all([
    env.DB.prepare(`SELECT b.*, d.package, d.depart_date, d.data_json AS dep_json FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id WHERE b.client_id=? AND json_extract(b.data_json,'$.agent_id')=? AND b.status IN ('confirmed','hold')`).bind(cid,aid).all(),
    env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND booking_id IS NULL AND json_extract(data_json,'$.agent_id')=? AND visa_status NOT IN ('cancelled')`).bind(cid,aid).all(),
    env.DB.prepare(`SELECT * FROM uo_invoices WHERE client_id=? AND agent_id=? ORDER BY id`).bind(cid,aid).all(),
    env.DB.prepare(`SELECT ii.* FROM uo_invoice_items ii JOIN uo_invoices i ON i.id=ii.invoice_id WHERE ii.client_id=? AND i.agent_id=? AND ii.active=1`).bind(cid,aid).all(),
    env.DB.prepare(`SELECT * FROM uo_credit_notes WHERE client_id=? AND agent_id=? ORDER BY id`).bind(cid,aid).all(),
    env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND target_type='agent' AND target_id=? ORDER BY id`).bind(cid,aid).all(),
  ]);
  const bookings=(bk.results||[]).map(r=>{ const o=rowItem(r); const dep={...J(r.dep_json,{}),package:r.package,depart_date:r.depart_date}; return {...o, dep}; });
  const visas=(vs.results||[]).map(rowItem);
  const invoices=(inv.results||[]).map(rowInv), credits=(cn.results||[]).map(rowCn);
  const agentPays=(ap.results||[]).map(r=>({...J(r.data_json,{}),...r,data_json:undefined}));
  const invoiced=new Map((items.results||[]).map(i=>[`${i.item_type}:${i.item_id}`,i.invoice_id]));
  // Receipts taken directly on an agent's booking / visa also settle the agent's account.
  const bIds=bookings.map(b=>b.id), vIds=visas.map(v=>v.id);
  const itemPays=(bIds.length||vIds.length)?((await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND ((target_type='booking' AND target_id IN (${bIds.join(',')||0})) OR (target_type='visa' AND target_id IN (${vIds.join(',')||0})))`).bind(cid).all()).results||[]):[];
  const livePay=p=>!p.reversed_at&&!p.reverses_id&&p.kind!=='reversal';
  const liveAgentIds=agentPays.filter(livePay).map(p=>p.id);
  const allocs=liveAgentIds.length?((await env.DB.prepare(`SELECT * FROM uo_allocations WHERE client_id=? AND payment_id IN (${liveAgentIds.join(',')})`).bind(cid).all()).results||[]):[];
  const invView=invoices.map(i=>({...i, ...ufInvoiceBalance(i,allocs,credits)}));
  const uninvoiced=[...bookings.filter(b=>!invoiced.has(`booking:${b.id}`)&&b.status==='confirmed').map(b=>({type:'booking',id:b.id,ref:b.ref,date:b.dep.depart_date,label:`${b.dep.package} ${b.dep.depart_date} — ${b.main_name||''} (${b.pax} pax)`,amount:uoMoney(b.total)})),
    ...visas.filter(v=>!invoiced.has(`visa:${v.id}`)&&v.visa_status!=='rejected').map(v=>({type:'visa',id:v.id,ref:v.ref,date:v.booked_on||String(v.created_at).slice(0,10),label:`${v.visa_type} — ${v.full_name}${v.passport_no?' · '+v.passport_no:''}`,amount:uoMoney(v.total)}))]
    .sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  // Statement lines.
  const txns=[];
  for(const i of invoices) if(i.status!=='cancelled') txns.push({date:i.date,seq:1,type:'invoice',ref:i.no,detail:'Invoice'+(i.period_from?` ${i.period_from} – ${i.period_to}`:''),debit:uoMoney(i.total),credit:0});
  for(const c of credits) if(c.status!=='cancelled') txns.push({date:c.date,seq:2,type:'credit_note',ref:c.no,detail:'Credit note'+(c.reason?' — '+c.reason:''),debit:0,credit:uoMoney(c.amount)});
  for(const p of agentPays.filter(livePay)) txns.push({date:p.paid_on,seq:3,type:'payment',ref:p.receipt_no,detail:`Payment — ${p.method}${p.reference?' '+p.reference:''}`,debit:0,credit:uoMoney(p.amount)});
  const refOf=new Map([...bookings.map(b=>[`booking:${b.id}`,b.ref]),...visas.map(v=>[`visa:${v.id}`,v.ref])]);
  for(const p of itemPays.filter(livePay)){
    const r=refOf.get(`${p.target_type}:${p.target_id}`)||'';
    if(p.kind==='refund') txns.push({date:p.paid_on,seq:4,type:'refund',ref:p.receipt_no,detail:`Refund paid — ${r}`,debit:uoMoney(p.amount),credit:0});
    else txns.push({date:p.paid_on,seq:3,type:'payment',ref:p.receipt_no,detail:`Payment on ${r} — ${p.method}`,debit:0,credit:uoMoney(p.amount)});
  }
  const all=ufStatement(agent,txns,'','');
  const unallocated=agentPays.filter(livePay).map(p=>({id:p.id,receipt_no:p.receipt_no,date:p.paid_on,amount:uoMoney(p.amount),allocated:uoMoney(allocs.filter(a=>a.payment_id===p.id).reduce((s,a)=>s+a.amount,0))})).map(p=>({...p,unallocated:uoMoney(p.amount-p.allocated)})).filter(p=>p.unallocated>0);
  const uninvTotal=uoMoney(uninvoiced.reduce((s,u)=>s+u.amount,0));
  return {invoices:invView, credits, agentPays, allocs, uninvoiced, uninvoiced_total:uninvTotal, txns, balance:all.closing, exposure:uoMoney(all.closing+uninvTotal), unallocated, bookings, visas};
}
// For the booking / visa forms: agreed rates and the credit check.
export async function ufPrepareAgentSale(env,cid,c,role,body,{product,visaProduct,amount}){
  if(!ufOn(c) || !body.agent_id) return {};
  const agent=await ufAgent(env,cid,body.agent_id);
  if(!agent) return {error:'Agent not found',status:404};
  if(!agent.active) return {error:`${agent.name} is inactive.`,status:400};
  const rate=product?ufAgentRate(agent,product):null, vrate=visaProduct?ufAgentRate(agent,visaProduct):null;
  return {agent, rate, vrate, check:async total=>{
    const led=await ufAgentLedger(env,cid,agent);
    const cc=ufCreditCheck(agent,led.exposure,total);
    if(cc.ok) return {};
    if(body.credit_override && ufCan(role,'credit_override')) return {override:true, cc};
    return {error:`${agent.name} would be ${cc.over} over the credit limit of ${cc.limit} (owes ${cc.exposure} incl. uninvoiced). A manager can override.`,status:409,credit:true};
  }};
}
// Invoice number per booking / visa id (for badges in lists).
export async function ufInvoicedMap(env,cid,type,ids){
  if(!ids.length) return new Map();
  try{
    const {results}=await env.DB.prepare(`SELECT ii.item_id, i.no FROM uo_invoice_items ii JOIN uo_invoices i ON i.id=ii.invoice_id WHERE ii.client_id=? AND ii.item_type=? AND ii.active=1 AND ii.item_id IN (${ids.map(Number).join(',')})`).bind(cid,type).all();
    return new Map((results||[]).map(r=>[Number(r.item_id),r.no]));
  }catch(e){ return new Map(); }
}

export async function handleUmrahFinance(request,env,{c,cid,by,role,cfg,json,path,method,q,body}){
  if(!ufOn(c)) return json({error:'Umrah Finance is not activated. Turn it on in Travel Agency → Modules.'},403);
  await ufEnsureSchema(env);
  const deny=()=>json({error:'Your role can\'t do this.'},403);
  const ts=nowIso(), today=todayIso();
  const cur=cfg.currency||'QAR';

  /* agents */
  if(path==='/umrah-ops/fin/agents'){
    if(method==='GET'){
      if(!ufCan(role,'agents_view')) return deny();
      const {results}=await env.DB.prepare(`SELECT * FROM uo_agents WHERE client_id=? ORDER BY active DESC, name`).bind(cid).all();
      const agents=(results||[]).map(rowAgent);
      if(q.get('balances')==='1' && ufCan(role,'agents_edit')){
        for(const a of agents){ const l=await ufAgentLedger(env,cid,a); Object.assign(a,{balance:l.balance,uninvoiced_total:l.uninvoiced_total,exposure:l.exposure,overdue:uoMoney(l.invoices.filter(i=>i.balance>0&&i.due_date<today).reduce((s,i)=>s+i.balance,0))}); }
      }
      return json({agents, can:ufCanMap(role)});
    }
    if(!ufCan(role,'agents_edit')) return deny();
    const prev=method==='PATCH'?await ufAgent(env,cid,body.id):{};
    if(method==='PATCH'&&!prev) return json({error:'Agent not found'},404);
    const r=ufCleanAgent(body,prev||{}); if(r.error) return json({error:r.error},400);
    const {id:_i,code,name,active,...rest}=r.agent;
    let finalCode=code;
    if(!finalCode) finalCode=`AG${pad(await nextNo(env,cid,'agent'),4)}`;
    try{
      if(method==='POST'){
        const row=await env.DB.prepare(`INSERT INTO uo_agents (client_id, code, name, active, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING *`).bind(cid,finalCode,name,active?1:0,JSON.stringify(rest),by,ts,by,ts).first();
        await audit(env,cid,'agent',row.id,'created',`${finalCode} ${name} · limit ${rest.credit_limit}`,by);
        return json({agent:rowAgent(row)});
      }
      await env.DB.prepare(`UPDATE uo_agents SET code=?, name=?, active=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(finalCode,name,active?1:0,JSON.stringify(rest),by,ts,prev.id).run();
      const ch=['credit_limit','payment_terms_days','opening_balance'].filter(k=>String(prev[k]??'')!==String(rest[k]??'')).map(k=>`${k}: ${prev[k]??''}→${rest[k]}`);
      if(JSON.stringify(prev.rates||{})!==JSON.stringify(rest.rates||{})) ch.push('agreed rates changed');
      await audit(env,cid,'agent',prev.id,'edited',ch.join(' · ')||'details',by);
      return json({agent:await ufAgent(env,cid,prev.id)});
    }catch(e){ if(/UNIQUE/i.test(e.message)) return json({error:'That account code is already used.'},409); throw e; }
  }
  if(path==='/umrah-ops/fin/agent' && method==='GET'){
    if(!ufCan(role,'agents_edit')) return deny();
    const a=await ufAgent(env,cid,q.get('id')); if(!a) return json({error:'Agent not found'},404);
    const l=await ufAgentLedger(env,cid,a);
    return json({agent:a, balance:l.balance, exposure:l.exposure, uninvoiced:l.uninvoiced, uninvoiced_total:l.uninvoiced_total, invoices:l.invoices.slice().reverse(), credits:l.credits.slice().reverse(),
      receipts:l.agentPays.slice().reverse(), unallocated:l.unallocated, can:ufCanMap(role)});
  }

  /* invoices */
  if(path==='/umrah-ops/fin/invoices' && method==='GET'){
    if(!ufCan(role,'invoices')) return deny();
    const aid=Number(q.get('agent_id'))||0;
    const {results}=await env.DB.prepare(`SELECT i.*, a.name AS agent_name FROM uo_invoices i JOIN uo_agents a ON a.id=i.agent_id WHERE i.client_id=?${aid?' AND i.agent_id=?':''} ORDER BY i.id DESC LIMIT 500`).bind(...[cid,...(aid?[aid]:[])]).all();
    const invs=(results||[]).map(r=>({...rowInv(r),agent_name:r.agent_name}));
    const ids=invs.map(i=>i.id);
    const allocs=ids.length?((await env.DB.prepare(`SELECT al.* FROM uo_allocations al JOIN uo_payments p ON p.id=al.payment_id WHERE al.client_id=? AND al.invoice_id IN (${ids.join(',')}) AND p.reversed_at=''`).bind(cid).all()).results||[]):[];
    const cns=ids.length?((await env.DB.prepare(`SELECT * FROM uo_credit_notes WHERE client_id=? AND invoice_id IN (${ids.join(',')})`).bind(cid).all()).results||[]).map(rowCn):[];
    return json({invoices:invs.map(i=>({...i,...ufInvoiceBalance(i,allocs,cns),lines:undefined,summary:undefined}))});
  }
  if(path==='/umrah-ops/fin/invoice' && method==='GET'){
    if(!ufCan(role,'invoices')) return deny();
    const inv=rowInv(await env.DB.prepare(`SELECT * FROM uo_invoices WHERE id=? AND client_id=?`).bind(Number(q.get('id'))||0,cid).first());
    if(!inv) return json({error:'Invoice not found'},404);
    const agent=await ufAgent(env,cid,inv.agent_id);
    const allocs=(await env.DB.prepare(`SELECT al.*, p.receipt_no, p.paid_on FROM uo_allocations al JOIN uo_payments p ON p.id=al.payment_id WHERE al.client_id=? AND al.invoice_id=? AND p.reversed_at=''`).bind(cid,inv.id).all()).results||[];
    const cns=((await env.DB.prepare(`SELECT * FROM uo_credit_notes WHERE client_id=? AND invoice_id=?`).bind(cid,inv.id).all()).results||[]).map(rowCn);
    return json({invoice:{...inv,...ufInvoiceBalance(inv,allocs,cns), in_words:uoAmountInWords(inv.total,cur)}, agent, allocations:allocs, credit_notes:cns});
  }
  if(path==='/umrah-ops/fin/invoices' && method==='POST'){
    if(!ufCan(role,'invoices')) return deny();
    const agent=await ufAgent(env,cid,body.agent_id); if(!agent) return json({error:'Agent not found'},404);
    const want=Array.isArray(body.items)?body.items.map(i=>`${i.type}:${Number(i.id)}`):[];
    if(!want.length) return json({error:'Choose at least one booking or visa to invoice.'},400);
    const l=await ufAgentLedger(env,cid,agent);
    const open=new Map(l.uninvoiced.map(u=>[`${u.type}:${u.id}`,u]));
    const bad=want.filter(k=>!open.has(k));
    if(bad.length) return json({error:'Some of these are already invoiced or not this agent\'s — reload and try again.'},409);
    const lines=[];
    for(const k of want){
      const [type,id]=k.split(':');
      if(type==='booking'){ const b=l.bookings.find(x=>String(x.id)===id); lines.push(...ufLinesForBooking(b,b.dep)); }
      else{ const v=l.visas.find(x=>String(x.id)===id); lines.push(ufLineForVisa(v)); }
    }
    const total=uoMoney(lines.reduce((s,x)=>s+x.amount,0));
    const date=uoDay(body.date)||today;
    const due=uoDay(body.due_date)||ufDueDate(date,agent.payment_terms_days);
    const no=`INV-${pad(await nextNo(env,cid,'invoice'))}`;
    const dates=lines.map(x=>x.date).filter(Boolean).sort();
    const data={lines, summary:ufSummary(lines), period_from:uoDay(body.period_from)||dates[0]||'', period_to:uoDay(body.period_to)||dates[dates.length-1]||'', notes:String(body.notes||'').slice(0,500), agent_name:agent.name, currency:cur};
    try{
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO uo_invoices (client_id, no, agent_id, date, due_date, status, total, data_json, created_by, created_at) VALUES (?,?,?,?,?,'issued',?,?,?,?)`).bind(cid,no,agent.id,date,due,total,JSON.stringify(data),by,ts),
        ...want.map(k=>{ const [type,id]=k.split(':'); return env.DB.prepare(`INSERT INTO uo_invoice_items (client_id, invoice_id, item_type, item_id, active) SELECT ?, id, ?, ?, 1 FROM uo_invoices WHERE client_id=? AND no=?`).bind(cid,type,Number(id),cid,no); }),
      ]);
    }catch(e){ if(/UNIQUE constraint failed: uo_invoice_items/i.test(e.message)) return json({error:'One of these items was just invoiced by someone else — reload.'},409); throw e; }
    const row=await env.DB.prepare(`SELECT * FROM uo_invoices WHERE client_id=? AND no=?`).bind(cid,no).first();
    await audit(env,cid,'agent',agent.id,'invoice_issued',`${no} · ${want.length} item(s) · ${total}`,by);
    return json({invoice:rowInv(row)});
  }
  if(path==='/umrah-ops/fin/invoices/cancel' && method==='POST'){
    if(!ufCan(role,'invoices')) return deny();
    const reason=String(body.reason||'').trim().slice(0,200); if(!reason) return json({error:'Give a reason.'},400);
    const inv=rowInv(await env.DB.prepare(`SELECT * FROM uo_invoices WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!inv) return json({error:'Invoice not found'},404);
    if(inv.status==='cancelled') return json({error:'Already cancelled.'},400);
    const paid=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_allocations al JOIN uo_payments p ON p.id=al.payment_id WHERE al.client_id=? AND al.invoice_id=? AND p.reversed_at=''`).bind(cid,inv.id).first();
    const cn=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_credit_notes WHERE client_id=? AND invoice_id=? AND status<>'cancelled'`).bind(cid,inv.id).first();
    if(Number(paid?.n)||Number(cn?.n)) return json({error:'Payments or credit notes are applied to this invoice — use a credit note instead.'},400);
    await env.DB.batch([
      env.DB.prepare(`UPDATE uo_invoices SET status='cancelled', cancelled_at=?, cancelled_by=?, data_json=json_set(data_json,'$.cancel_reason',?) WHERE id=?`).bind(ts,by,reason,inv.id),
      env.DB.prepare(`UPDATE uo_invoice_items SET active=0 WHERE client_id=? AND invoice_id=?`).bind(cid,inv.id),
    ]);
    await audit(env,cid,'agent',inv.agent_id,'invoice_cancelled',`${inv.no} — ${reason}`,by);
    return json({ok:true});
  }

  /* credit notes */
  if(path==='/umrah-ops/fin/credit-notes' && method==='POST'){
    if(!ufCan(role,'credit_notes')) return deny();
    const agent=await ufAgent(env,cid,body.agent_id); if(!agent) return json({error:'Agent not found'},404);
    const amount=uoMoney(body.amount); if(!(amount>0)) return json({error:'Amount must be more than 0.'},400);
    const reason=String(body.reason||'').trim().slice(0,200); if(!reason) return json({error:'Give the reason for the credit note.'},400);
    let invId=Number(body.invoice_id)||null;
    if(invId){
      const l=await ufAgentLedger(env,cid,agent); const inv=l.invoices.find(i=>i.id===invId);
      if(!inv||inv.status==='cancelled') return json({error:'Invoice not found'},404);
      if(amount>inv.balance) return json({error:`Only ${inv.balance} is open on ${inv.no}.`},400);
    }
    const no=`CN-${pad(await nextNo(env,cid,'credit_note'))}`;
    const row=await env.DB.prepare(`INSERT INTO uo_credit_notes (client_id, no, agent_id, invoice_id, date, amount, status, data_json, created_by, created_at) VALUES (?,?,?,?,?,?,'issued',?,?,?) RETURNING *`)
      .bind(cid,no,agent.id,invId,uoDay(body.date)||today,amount,JSON.stringify({reason, in_words:uoAmountInWords(amount,cur)}),by,ts).first();
    await audit(env,cid,'agent',agent.id,'credit_note',`${no} ${amount} — ${reason}`,by);
    return json({credit_note:rowCn(row)});
  }
  if(path==='/umrah-ops/fin/credit-notes/cancel' && method==='POST'){
    if(!ufCan(role,'credit_notes')) return deny();
    const cn=rowCn(await env.DB.prepare(`SELECT * FROM uo_credit_notes WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!cn||cn.status==='cancelled') return json({error:'Credit note not found'},404);
    await env.DB.prepare(`UPDATE uo_credit_notes SET status='cancelled', data_json=json_set(data_json,'$.cancelled_by',?,'$.cancelled_at',?) WHERE id=?`).bind(by,ts,cn.id).run();
    await audit(env,cid,'agent',cn.agent_id,'credit_note_cancelled',cn.no,by);
    return json({ok:true});
  }

  /* agent receipts + allocation */
  const allocate=async(agent,payment,list)=>{
    const l=await ufAgentLedger(env,cid,agent);
    const already=uoMoney(l.allocs.filter(a=>a.payment_id===payment.id).reduce((s,a)=>s+a.amount,0));
    let left=uoMoney(payment.amount-already);
    const stmts=[];
    for(const a of list||[]){
      const amt=uoMoney(a.amount); if(!(amt>0)) continue;
      const inv=l.invoices.find(i=>i.id===Number(a.invoice_id));
      if(!inv||inv.status==='cancelled') return {error:'Invoice not found for this agent.'};
      if(amt>inv.balance+0.001) return {error:`${inv.no} only has ${inv.balance} open.`};
      if(amt>left+0.001) return {error:'Allocations are more than the receipt.'};
      left=uoMoney(left-amt); inv.balance=uoMoney(inv.balance-amt);
      stmts.push(env.DB.prepare(`INSERT INTO uo_allocations (client_id, payment_id, invoice_id, amount, created_by, created_at) VALUES (?,?,?,?,?,?)`).bind(cid,payment.id,inv.id,amt,by,ts));
    }
    if(stmts.length) await env.DB.batch(stmts);
    return {ok:true, unallocated:left};
  };
  if(path==='/umrah-ops/fin/agent-receipts' && method==='POST'){
    if(!ufCan(role,'agent_receipts')) return deny();
    const agent=await ufAgent(env,cid,body.agent_id); if(!agent) return json({error:'Agent not found'},404);
    const amount=uoMoney(body.amount); if(!(amount>0)) return json({error:'Amount must be more than 0.'},400);
    const m=String(body.method||''); if(!cfg.payment_methods.includes(m)) return json({error:'Choose how it was paid.'},400);
    // Check allocations before anything is written.
    const l=await ufAgentLedger(env,cid,agent);
    let sum=0; for(const a of body.allocations||[]){ const inv=l.invoices.find(i=>i.id===Number(a.invoice_id)); const amt=uoMoney(a.amount); if(!(amt>0)) continue; if(!inv||inv.status==='cancelled') return json({error:'Invoice not found for this agent.'},400); if(amt>inv.balance+0.001) return json({error:`${inv.no} only has ${inv.balance} open.`},400); sum+=amt; }
    if(sum>amount+0.001) return json({error:'Allocations are more than the receipt.'},400);
    const r=await env.DB.prepare(`INSERT INTO uo_counters (client_id, kind, n) VALUES (?,?,1) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+1 RETURNING n`).bind(cid,'receipt').first();
    const no=`RC-${String(r.n).padStart(6,'0')}`;
    const row=await env.DB.prepare(`INSERT INTO uo_payments (client_id, receipt_no, kind, target_type, target_id, amount, method, paid_on, data_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
      .bind(cid,no,'receipt','agent',agent.id,amount,m,uoDay(body.paid_on)||today,JSON.stringify({bank:String(body.bank||'').slice(0,60),reference:String(body.reference||'').slice(0,80),remarks:String(body.remarks||'').slice(0,300),in_words:uoAmountInWords(amount,cur),target_label:`${agent.code} ${agent.name}`}),by,ts).first();
    const al=await allocate(agent,{id:row.id,amount},body.allocations);
    await audit(env,cid,'agent',agent.id,'payment',`${no} ${amount} ${m}`,by);
    return json({payment:{...J(row.data_json,{}),...row,data_json:undefined}, unallocated:al.unallocated??amount});
  }
  if(path==='/umrah-ops/fin/allocate' && method==='POST'){
    if(!ufCan(role,'agent_receipts')) return deny();
    const p=await env.DB.prepare(`SELECT * FROM uo_payments WHERE id=? AND client_id=? AND target_type='agent'`).bind(Number(body.payment_id)||0,cid).first();
    if(!p||p.reversed_at) return json({error:'Receipt not found'},404);
    const agent=await ufAgent(env,cid,p.target_id);
    const r=await allocate(agent,p,body.allocations); if(r.error) return json({error:r.error},400);
    await audit(env,cid,'agent',agent.id,'allocated',`${p.receipt_no}`,by);
    return json(r);
  }

  /* statement of account + ageing */
  if(path==='/umrah-ops/fin/soa' && method==='GET'){
    if(!ufCan(role,'agents_edit')) return deny();
    const agent=await ufAgent(env,cid,q.get('agent_id')); if(!agent) return json({error:'Agent not found'},404);
    const from=uoDay(q.get('from'))||'', to=uoDay(q.get('to'))||today;
    const l=await ufAgentLedger(env,cid,agent);
    const st=ufStatement(agent,l.txns,from,to);
    const ageing=Object.fromEntries(UF_AGE_BUCKETS.map(([k])=>[k,0]));
    for(const i of l.invoices) if(i.balance>0) ageing[ufAgeBucket(i.due_date,today)]=uoMoney(ageing[ufAgeBucket(i.due_date,today)]+i.balance);
    return json({agent, from, to, ...st, closing_words:uoAmountInWords(Math.abs(st.closing),cur)+(st.closing<0?' (in credit)':''), ageing, buckets:UF_AGE_BUCKETS,
      uninvoiced:l.uninvoiced, uninvoiced_total:l.uninvoiced_total, currency:cur});
  }
  if(path==='/umrah-ops/fin/ageing' && method==='GET'){
    if(!ufCan(role,'reports')) return deny();
    const {results}=await env.DB.prepare(`SELECT * FROM uo_agents WHERE client_id=? ORDER BY name`).bind(cid).all();
    const rows=[];
    for(const a of (results||[]).map(rowAgent)){
      const l=await ufAgentLedger(env,cid,a);
      const b=Object.fromEntries(UF_AGE_BUCKETS.map(([k])=>[k,0]));
      for(const i of l.invoices) if(i.balance>0){ const k=ufAgeBucket(i.due_date,today); b[k]=uoMoney(b[k]+i.balance); }
      if(l.balance||l.uninvoiced_total) rows.push({agent_id:a.id, code:a.code, name:a.name, phone:a.phone||'', credit_limit:a.credit_limit, balance:l.balance, uninvoiced:l.uninvoiced_total, unallocated:uoMoney(l.unallocated.reduce((s,u)=>s+u.unallocated,0)), ...b});
    }
    return json({rows, buckets:UF_AGE_BUCKETS});
  }

  /* suppliers */
  const supTxns=async sid=>((await env.DB.prepare(`SELECT * FROM uo_supplier_txns WHERE client_id=? AND supplier_id=? ORDER BY date, id`).bind(cid,sid).all()).results||[]).map(rowTxn);
  if(path==='/umrah-ops/fin/suppliers'){
    if(method==='GET'){
      if(!ufCan(role,'suppliers')) return deny();
      const sups=((await env.DB.prepare(`SELECT * FROM uo_suppliers WHERE client_id=? ORDER BY active DESC, name`).bind(cid).all()).results||[]).map(rowSup);
      const tx=((await env.DB.prepare(`SELECT * FROM uo_supplier_txns WHERE client_id=?`).bind(cid).all()).results||[]).map(rowTxn);
      return json({suppliers:sups.map(s=>({...s,...ufSupplierBalance(s,tx.filter(t=>t.supplier_id===s.id))})), categories:UF_COST_CATEGORIES, kinds:UF_TXN_KINDS});
    }
    if(!ufCan(role,'suppliers')) return deny();
    const prev=method==='PATCH'?rowSup(await env.DB.prepare(`SELECT * FROM uo_suppliers WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first()):{};
    if(method==='PATCH'&&!prev) return json({error:'Supplier not found'},404);
    const r=ufCleanSupplier(body,prev||{}); if(r.error) return json({error:r.error},400);
    const {id:_i,name,type,active,...rest}=r.supplier;
    if(method==='POST'){
      const row=await env.DB.prepare(`INSERT INTO uo_suppliers (client_id, name, type, active, data_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?) RETURNING *`).bind(cid,name,type,active?1:0,JSON.stringify(rest),ts,ts).first();
      await audit(env,cid,'supplier',row.id,'created',name,by);
      return json({supplier:rowSup(row)});
    }
    await env.DB.prepare(`UPDATE uo_suppliers SET name=?, type=?, active=?, data_json=?, updated_at=? WHERE id=?`).bind(name,type,active?1:0,JSON.stringify(rest),ts,prev.id).run();
    await audit(env,cid,'supplier',prev.id,'edited',name,by);
    return json({ok:true});
  }
  if(path==='/umrah-ops/fin/supplier' && method==='GET'){
    if(!ufCan(role,'suppliers')) return deny();
    const s=rowSup(await env.DB.prepare(`SELECT * FROM uo_suppliers WHERE id=? AND client_id=?`).bind(Number(q.get('id'))||0,cid).first());
    if(!s) return json({error:'Supplier not found'},404);
    const tx=await supTxns(s.id);
    const deps=new Map((((await env.DB.prepare(`SELECT id, package, depart_date FROM uo_departures WHERE client_id=?`).bind(cid).all()).results)||[]).map(d=>[d.id,`${d.package} ${d.depart_date}`]));
    let bal=uoMoney(s.opening_balance||0);
    const rows=tx.map(t=>{ if(!t.reversed_at){ bal=uoMoney(bal+(t.kind==='bill'?t.amount:-t.amount)); } return {...t, departure:t.departure_id?deps.get(t.departure_id)||'':'', running:bal}; });
    return json({supplier:{...s,...ufSupplierBalance(s,tx)}, txns:rows.reverse(), categories:UF_COST_CATEGORIES, kinds:UF_TXN_KINDS});
  }
  if(path==='/umrah-ops/fin/supplier-txns' && method==='POST'){
    if(!ufCan(role,'supplier_txns')) return deny();
    const s=rowSup(await env.DB.prepare(`SELECT * FROM uo_suppliers WHERE id=? AND client_id=?`).bind(Number(body.supplier_id)||0,cid).first());
    if(!s) return json({error:'Supplier not found'},404);
    const r=ufCleanTxn(body); if(r.error) return json({error:r.error},400);
    const t=r.txn;
    if(t.departure_id){ const d=await env.DB.prepare(`SELECT id FROM uo_departures WHERE id=? AND client_id=?`).bind(t.departure_id,cid).first(); if(!d) return json({error:'Departure not found'},404); }
    const no=`${{bill:'SB',payment:'SP',advance:'SA',credit:'SC'}[t.kind]}-${pad(await nextNo(env,cid,'sup_'+t.kind))}`;
    const row=await env.DB.prepare(`INSERT INTO uo_supplier_txns (client_id, no, supplier_id, kind, date, amount, departure_id, category, data_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
      .bind(cid,no,s.id,t.kind,t.date,t.amount,t.departure_id,t.category,JSON.stringify({reference:t.reference,method:t.method,note:t.note}),by,ts).first();
    await audit(env,cid,'supplier',s.id,t.kind,`${no} ${t.amount}${t.category?' · '+t.category:''}`,by);
    return json({txn:rowTxn(row)});
  }
  if(path==='/umrah-ops/fin/supplier-txns/reverse' && method==='POST'){
    if(!ufCan(role,'supplier_txns')) return deny();
    const reason=String(body.reason||'').trim().slice(0,200); if(!reason) return json({error:'Give a reason.'},400);
    const t=rowTxn(await env.DB.prepare(`SELECT * FROM uo_supplier_txns WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!t) return json({error:'Entry not found'},404);
    const res=await env.DB.prepare(`UPDATE uo_supplier_txns SET reversed_at=?, reversed_by=?, data_json=json_set(data_json,'$.reverse_reason',?) WHERE id=? AND reversed_at=''`).bind(ts,by,reason,t.id).run();
    if(!res.meta?.changes) return json({error:'Already reversed.'},400);
    await audit(env,cid,'supplier',t.supplier_id,'reversed',`${t.no} — ${reason}`,by);
    return json({ok:true});
  }

  /* trips: profitability and Hamla */
  const tripData=async depIds=>{
    if(!depIds.length) return new Map();
    const list=depIds.join(',');
    const [bk,px,vs,bills]=await Promise.all([
      env.DB.prepare(`SELECT id, departure_id, total FROM uo_bookings WHERE client_id=? AND status='confirmed' AND departure_id IN (${list})`).bind(cid).all(),
      env.DB.prepare(`SELECT p.departure_id, COUNT(*) n FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id WHERE p.client_id=? AND p.status='active' AND b.status='confirmed' AND p.departure_id IN (${list}) GROUP BY p.departure_id`).bind(cid).all(),
      env.DB.prepare(`SELECT b.departure_id, COUNT(*) n FROM uo_visas v JOIN uo_bookings b ON b.id=v.booking_id WHERE v.client_id=? AND b.status='confirmed' AND v.visa_status NOT IN ('rejected','cancelled') AND b.departure_id IN (${list}) GROUP BY b.departure_id`).bind(cid).all(),
      env.DB.prepare(`SELECT * FROM uo_supplier_txns WHERE client_id=? AND departure_id IN (${list})`).bind(cid).all(),
    ]);
    const m=new Map(depIds.map(id=>[id,{sales:0,pax:0,visas:0,bills:[]}]));
    for(const b of bk.results||[]) m.get(b.departure_id).sales=uoMoney(m.get(b.departure_id).sales+b.total);
    for(const r of px.results||[]) m.get(r.departure_id).pax=r.n;
    for(const r of vs.results||[]) m.get(r.departure_id).visas=r.n;
    for(const t of (bills.results||[]).map(rowTxn)) m.get(t.departure_id)?.bills.push(t);
    return m;
  };
  const depRows=async(from,to)=>((await env.DB.prepare(`SELECT * FROM uo_departures WHERE client_id=? AND depart_date>=? AND depart_date<=? ORDER BY depart_date`).bind(cid,from,to).all()).results||[]).map(r=>({...J(r.data_json,{}),id:r.id,code:r.code,package:r.package,depart_date:r.depart_date,status:r.status}));
  if(path==='/umrah-ops/fin/trip' && method==='GET'){
    if(!ufCan(role,'reports')) return deny();
    const r=await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(Number(q.get('departure_id'))||0,cid).first();
    if(!r) return json({error:'Departure not found'},404);
    const dep={...J(r.data_json,{}),id:r.id,package:r.package,depart_date:r.depart_date};
    const d=(await tripData([dep.id])).get(dep.id);
    const sups=new Map((((await env.DB.prepare(`SELECT id, name FROM uo_suppliers WHERE client_id=?`).bind(cid).all()).results)||[]).map(s=>[s.id,s.name]));
    // Supplier payables for this trip: bills, payments / advances and credits tagged to it, per supplier.
    const {results:tx}=await env.DB.prepare(`SELECT supplier_id, kind, amount FROM uo_supplier_txns WHERE client_id=? AND departure_id=? AND reversed_at=''`).bind(cid,dep.id).all();
    const pm=new Map();
    for(const t of tx||[]){ const k=Number(t.supplier_id); if(!pm.has(k)) pm.set(k,{supplier_id:k, supplier:sups.get(k)||'', billed:0, paid:0, credits:0});
      const x=pm.get(k); if(t.kind==='bill') x.billed+=uoMoney(t.amount); else if(t.kind==='credit') x.credits+=uoMoney(t.amount); else x.paid+=uoMoney(t.amount); }
    const payables=[...pm.values()].map(x=>({...x, billed:uoMoney(x.billed), paid:uoMoney(x.paid), credits:uoMoney(x.credits), owed:uoMoney(x.billed-x.paid-x.credits)}));
    return json({...ufTripProfit({...d,dep}), pax:d.pax, visas:d.visas, hamla:ufHamlaDue(dep,d.pax), bills:d.bills.map(b=>({...b,supplier:sups.get(b.supplier_id)||''})), payables});
  }
  if(path==='/umrah-ops/fin/hamla' && method==='GET'){
    if(!ufCan(role,'reports')) return deny();
    const from=uoDay(q.get('from'))||'0000-01-01', to=uoDay(q.get('to'))||'9999-12-31';
    const deps=(await depRows(from,to)).filter(d=>d.status!=='cancelled');
    const td=await tripData(deps.map(d=>d.id));
    const rows=deps.map(d=>{ const x=td.get(d.id); const due=ufHamlaDue(d,x.pax);
      const live=x.bills.filter(b=>!b.reversed_at&&b.category==='hamla');
      const billed=uoMoney(live.filter(b=>b.kind==='bill').reduce((s,b)=>s+b.amount,0)), paid=uoMoney(live.filter(b=>b.kind!=='bill').reduce((s,b)=>s+b.amount,0));
      return {departure_id:d.id, code:d.code, package:d.package, depart_date:d.depart_date, hamla:d.hamla||'', ...due, billed, to_bill:uoMoney(Math.max(0,due.due-billed)), paid, balance:uoMoney(Math.max(due.due,billed)-paid)}; });
    const tot=k=>uoMoney(rows.reduce((s,r)=>s+r[k],0));
    return json({rows, totals:{pax:tot('pax'),due:tot('due'),billed:tot('billed'),paid:tot('paid'),balance:tot('balance')}});
  }
  if(path==='/umrah-ops/fin/hamla/post' && method==='POST'){
    if(!ufCan(role,'supplier_txns')) return deny();
    const r=await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(Number(body.departure_id)||0,cid).first();
    if(!r) return json({error:'Departure not found'},404);
    const s=await env.DB.prepare(`SELECT id, name FROM uo_suppliers WHERE id=? AND client_id=?`).bind(Number(body.supplier_id)||0,cid).first();
    if(!s) return json({error:'Choose the Hamla supplier.'},400);
    const dep={...J(r.data_json,{}),id:r.id,package:r.package,depart_date:r.depart_date};
    const x=(await tripData([dep.id])).get(dep.id), due=ufHamlaDue(dep,x.pax);
    const billed=uoMoney(x.bills.filter(b=>!b.reversed_at&&b.kind==='bill'&&b.category==='hamla').reduce((s,b)=>s+b.amount,0));
    const amt=uoMoney(due.due-billed);
    if(!(amt>0)) return json({error:'Nothing left to bill for this trip.'},400);
    const no=`SB-${pad(await nextNo(env,cid,'sup_bill'))}`;
    await env.DB.prepare(`INSERT INTO uo_supplier_txns (client_id, no, supplier_id, kind, date, amount, departure_id, category, data_json, created_by, created_at) VALUES (?,?,?,'bill',?,?,?,'hamla',?,?,?)`)
      .bind(cid,no,s.id,today,amt,dep.id,JSON.stringify({note:`Hamla share ${dep.package} ${dep.depart_date}: ${due.basis==='per pax'?`${due.pax} × ${due.rate}`:'per trip'}`}),by,ts).run();
    await audit(env,cid,'supplier',s.id,'bill',`${no} ${amt} · hamla ${dep.package} ${dep.depart_date}`,by);
    return json({ok:true, no, amount:amt});
  }

  /* dashboard figures */
  if(path==='/umrah-ops/fin/summary' && method==='GET'){
    if(!ufCan(role,'reports')) return json({});
    const agents=((await env.DB.prepare(`SELECT * FROM uo_agents WHERE client_id=?`).bind(cid).all()).results||[]).map(rowAgent);
    let receivable=0, overdue=0, uninv=0, overLimit=0;
    for(const a of agents){ const l=await ufAgentLedger(env,cid,a); receivable+=l.balance; uninv+=l.uninvoiced_total; overdue+=l.invoices.filter(i=>i.balance>0&&i.due_date<today).reduce((s,i)=>s+i.balance,0); if(a.credit_limit>0&&l.exposure>a.credit_limit) overLimit++; }
    const sups=((await env.DB.prepare(`SELECT * FROM uo_suppliers WHERE client_id=?`).bind(cid).all()).results||[]).map(rowSup);
    const tx=((await env.DB.prepare(`SELECT * FROM uo_supplier_txns WHERE client_id=?`).bind(cid).all()).results||[]).map(rowTxn);
    const payable=sups.reduce((s,x)=>s+ufSupplierBalance(x,tx.filter(t=>t.supplier_id===x.id)).balance,0);
    return json({b2b_receivable:uoMoney(receivable), b2b_overdue:uoMoney(overdue), b2b_uninvoiced:uoMoney(uninv), agents_over_limit:overLimit, supplier_payable:uoMoney(payable)});
  }

  /* reports → {title, columns, rows} */
  if(path==='/umrah-ops/fin/report' && method==='GET'){
    if(!ufCan(role,'reports')) return deny();
    const kind=q.get('kind'), from=uoDay(q.get('from'))||today.slice(0,8)+'01', to=uoDay(q.get('to'))||today;
    const range=`${from} – ${to}`;
    const agentsById=new Map((((await env.DB.prepare(`SELECT * FROM uo_agents WHERE client_id=?`).bind(cid).all()).results)||[]).map(r=>[r.id,rowAgent(r)]));
    const sales=async()=>{
      const bk=((await env.DB.prepare(`SELECT b.*, d.package, d.depart_date FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id WHERE b.client_id=? AND b.status IN ('confirmed','cancelled') AND substr(b.created_at,1,10)>=? AND substr(b.created_at,1,10)<=? ORDER BY b.created_at`).bind(cid,from,to).all()).results||[]).map(r=>({...rowItem(r)}));
      const vs=((await env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND booking_id IS NULL AND visa_status<>'cancelled' AND substr(created_at,1,10)>=? AND substr(created_at,1,10)<=? ORDER BY created_at`).bind(cid,from,to).all()).results||[]).map(rowItem);
      return [...bk.filter(b=>b.status==='confirmed').map(b=>({date:String(b.created_at).slice(0,10),ref:b.ref,customer:b.main_name||'',agent:agentsById.get(b.agent_id)?.name||'',product:`${b.package} ${b.depart_date}`,type:'Package',pax:b.pax,visas:b.visas||0,staff:b.staff||b.created_by,value:uoMoney(b.total)})),
        ...vs.map(v=>({date:String(v.created_at).slice(0,10),ref:v.ref,customer:v.full_name,agent:agentsById.get(v.agent_id)?.name||'',product:v.visa_type,type:'Visa',pax:0,visas:1,staff:v.staff||v.created_by,value:uoMoney(v.total)}))].sort((a,b)=>a.date.localeCompare(b.date));
    };
    const pays=async()=>((await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND paid_on>=? AND paid_on<=? AND reversed_at='' AND reverses_id IS NULL ORDER BY paid_on, id`).bind(cid,from,to).all()).results||[]).map(r=>({...J(r.data_json,{}),...r,data_json:undefined}));
    const allTx=async()=>((await env.DB.prepare(`SELECT * FROM uo_supplier_txns WHERE client_id=? AND reversed_at=''`).bind(cid).all()).results||[]).map(rowTxn);
    if(kind==='sales'){
      const s=await sales();
      return json({title:`Daily sales ${range}`, columns:['Date','Ref','Customer','B2B agent','Product','Type','Pax','Visas','Staff','Booking value'], rows:[...s.map(x=>[x.date,x.ref,x.customer,x.agent,x.product,x.type,x.pax,x.visas,x.staff,x.value]),['','','','','','Total',s.reduce((a,x)=>a+x.pax,0),s.reduce((a,x)=>a+x.visas,0),'',uoMoney(s.reduce((a,x)=>a+x.value,0))]]});
    }
    if(kind==='collections'){
      const p=await pays(); const methods=[...new Set(p.map(x=>x.method))].sort();
      const days=[...new Set(p.map(x=>x.paid_on))].sort();
      const v=(d,m)=>uoMoney(p.filter(x=>x.paid_on===d&&x.method===m).reduce((s,x)=>s+(x.kind==='refund'?-x.amount:x.amount),0));
      const rows=days.map(d=>[d,...methods.map(m=>v(d,m)),uoMoney(methods.reduce((s,m)=>s+v(d,m),0))]);
      rows.push(['Total',...methods.map(m=>uoMoney(days.reduce((s,d)=>s+v(d,m),0))),uoMoney(rows.reduce((s,r)=>s+r[r.length-1],0))]);
      return json({title:`Daily collections ${range} (refunds deducted)`, columns:['Date',...methods,'Total'], rows});
    }
    if(kind==='receivables'){
      const rows=[];
      for(const a of agentsById.values()){ const l=await ufAgentLedger(env,cid,a); if(l.balance||l.uninvoiced_total) rows.push(['B2B agent',`${a.code} ${a.name}`,a.phone||'',l.balance,l.uninvoiced_total,uoMoney(l.invoices.filter(i=>i.balance>0&&i.due_date<today).reduce((s,i)=>s+i.balance,0))]); }
      const bk=((await env.DB.prepare(`SELECT b.*, d.package, d.depart_date FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id WHERE b.client_id=? AND b.status='confirmed' AND json_extract(b.data_json,'$.agent_id') IS NULL`).bind(cid).all()).results||[]).map(rowItem);
      const ps=bk.length?((await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND target_type='booking' AND target_id IN (${bk.map(b=>b.id).join(',')})`).bind(cid).all()).results||[]):[];
      for(const b of bk){ const s=uoPaymentSummary(b.total,ps.filter(p=>p.target_id===b.id)); if(s.balance>0) rows.push(['Customer',`${b.ref} ${b.main_name||''}`,b.main_phone||'',s.balance,0,b.depart_date<=today?s.balance:0]); }
      rows.sort((a,b)=>b[3]-a[3]);
      rows.push(['Total','','',uoMoney(rows.reduce((s,r)=>s+r[3],0)),uoMoney(rows.reduce((s,r)=>s+r[4],0)),uoMoney(rows.reduce((s,r)=>s+r[5],0))]);
      return json({title:`Receivables at ${today}`, columns:['Type','Account','Phone','Balance (invoiced / booked)','Not yet invoiced','Overdue'], rows});
    }
    if(kind==='payables'){
      const sups=((await env.DB.prepare(`SELECT * FROM uo_suppliers WHERE client_id=? ORDER BY name`).bind(cid).all()).results||[]).map(rowSup);
      const tx=await allTx();
      const rows=sups.map(s=>{ const b=ufSupplierBalance(s,tx.filter(t=>t.supplier_id===s.id)); return [s.name,s.type,b.opening,b.bills,b.paid,b.credits,b.balance]; }).filter(r=>r.slice(2).some(Boolean));
      rows.push(['Total','',...[2,3,4,5,6].map(i=>uoMoney(rows.reduce((s,r)=>s+r[i],0)))]);
      return json({title:`Supplier payables at ${today}`, columns:['Supplier','Type','Opening','Bills','Paid / advances','Credits','Balance owed'], rows});
    }
    if(kind==='expenses'){
      const tx=(await allTx()).filter(t=>t.date>=from&&t.date<=to);
      const sups=new Map((((await env.DB.prepare(`SELECT id, name FROM uo_suppliers WHERE client_id=?`).bind(cid).all()).results)||[]).map(s=>[s.id,s.name]));
      const deps=new Map((((await env.DB.prepare(`SELECT id, package, depart_date FROM uo_departures WHERE client_id=?`).bind(cid).all()).results)||[]).map(d=>[d.id,`${d.package} ${d.depart_date}`]));
      const cat=new Map(UF_COST_CATEGORIES);
      return json({title:`Supplier bills & payments ${range}`, columns:['Date','No.','Supplier','Kind','Category','Trip','Method','Reference','Amount'],
        rows:tx.sort((a,b)=>a.date.localeCompare(b.date)).map(t=>[t.date,t.no,sups.get(t.supplier_id)||'',UF_TXN_KINDS[t.kind],cat.get(t.category)||'',t.departure_id?deps.get(t.departure_id)||'':'',t.method||'',t.reference||'',t.amount])});
    }
    if(kind==='refunds'){
      const rf=((await env.DB.prepare(`SELECT * FROM uo_refunds WHERE client_id=? AND substr(created_at,1,10)>=? AND substr(created_at,1,10)<=? ORDER BY id`).bind(cid,from,to).all()).results||[]).map(rowItem);
      return json({title:`Refund register ${range}`, columns:['Requested','For','Received','Deduction','Refund','Status','Reason','Approved by','Paid by','Credit note','Supplier refund expected','Supplier refund received'],
        rows:rf.map(r=>[String(r.created_at).slice(0,10),`${r.target_type} #${r.target_id}`,r.original,r.deduction,r.amount,r.status,r.reason||'',r.approved_by||'',r.paid_by||'',r.credit_note||'',r.supplier_refund_expected||0,r.supplier_refund_received||0])});
    }
    if(kind==='trips'){
      const deps=(await depRows(from,to)).filter(d=>d.status!=='cancelled');
      const td=await tripData(deps.map(d=>d.id));
      const rows=deps.map(d=>{ const x=td.get(d.id); const p=ufTripProfit({...x,dep:d}); const g=k=>p.rows.find(r=>r.key===k).used;
        return [d.depart_date,d.code,d.package,x.pax,x.visas,p.sales,g('direct'),g('visa'),g('hamla'),g('commission'),p.costs,p.profit,p.estimated_profit,p.all_actual?'Actual':'Partly estimated']; });
      const s=i=>uoMoney(rows.reduce((a,r)=>a+r[i],0));
      rows.push(['Total','','',s(3),s(4),s(5),s(6),s(7),s(8),s(9),s(10),s(11),s(12),'']);
      return json({title:`Trip profitability (departures ${range})`, columns:['Date','Trip','Package','Pax','Visas','Sales','Direct costs','Visa cost','Hamla share','Commission','Total costs','Gross profit','Estimated profit','Costs basis'], rows});
    }
    if(kind==='pnl'){
      // Revenue by sale date; direct costs = trip bills (by bill date) + visa-supplier bills; overheads = bills marked overhead.
      const s=await sales(); const tx=(await allTx()).filter(t=>t.kind==='bill'&&t.date>=from&&t.date<=to);
      const credits=(await allTx()).filter(t=>t.kind==='credit'&&t.date>=from&&t.date<=to);
      const months=[...new Set([...s.map(x=>x.date.slice(0,7)),...tx.map(t=>t.date.slice(0,7))])].sort();
      const rows=months.map(m=>{ const rev=uoMoney(s.filter(x=>x.date.startsWith(m)).reduce((a,x)=>a+x.value,0));
        const direct=uoMoney(tx.filter(t=>t.date.startsWith(m)&&t.category!=='overhead').reduce((a,t)=>a+t.amount,0)-credits.filter(t=>t.date.startsWith(m)&&t.category!=='overhead').reduce((a,t)=>a+t.amount,0));
        const over=uoMoney(tx.filter(t=>t.date.startsWith(m)&&t.category==='overhead').reduce((a,t)=>a+t.amount,0));
        return [m,rev,direct,uoMoney(rev-direct),over,uoMoney(rev-direct-over)]; });
      const t=i=>uoMoney(rows.reduce((a,r)=>a+r[i],0));
      rows.push(['Total',t(1),t(2),t(3),t(4),t(5)]);
      return json({title:`Monthly P&L ${range} (actual supplier bills; enter trip costs as bills)`, columns:['Month','Revenue','Direct costs','Gross profit','Overheads','Operating profit'], rows});
    }
    if(kind==='staff'){
      const s=await sales(), p=await pays();
      const staff=[...new Set([...s.map(x=>x.staff),...p.map(x=>x.created_by)])].filter(Boolean).sort();
      const rows=staff.map(st=>{ const mine=s.filter(x=>x.staff===st);
        return [st,mine.filter(x=>x.type==='Package').length,mine.reduce((a,x)=>a+x.pax,0),mine.reduce((a,x)=>a+x.visas,0),uoMoney(mine.reduce((a,x)=>a+x.value,0)),
          uoMoney(p.filter(x=>x.created_by===st&&x.kind==='receipt').reduce((a,x)=>a+x.amount,0))]; });
      return json({title:`Sales performance ${range}`, columns:['Staff','Bookings','Passengers','Visas','Sales value','Collections taken'], rows});
    }
    return json({error:'Unknown report'},400);
  }
  return json({error:'Not found'},404);
}
