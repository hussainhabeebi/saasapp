/* ── 🕌 Umrah & Visa Ops → Accounting ledger (accounting-core.js) ────────────────────────────────────
   When a travel client switches on Settings → Accounting link, every ledger sync (ledgerSync) also
   derives journal entries from Umrah & Visa Ops and Umrah Finance. Like every derived source they
   are rebuilt on each sync: edits re-post, reversals and removals void, locked periods are respected.

   Revenue is recognised on the travel date:
     • receipt before departure      Dr Cash/Bank            Cr Customer Deposits — Trips
     • receipt on/after departure    Dr Cash/Bank            Cr Accounts Receivable
     • departure (confirmed booking) Dr Accounts Receivable  Cr Tour Package Revenue + Visa Service Revenue
                                     Dr Customer Deposits    Cr Accounts Receivable   (deposits applied)
     • cancelled booking             refunds out of deposits; what is kept → Cancellation Charges Retained
     • standalone visa               Dr AR Cr Visa Service Revenue on booking; receipts against AR;
                                     cancelled / rejected → amount kept to Cancellation Charges
     • B2B agent receipt             Dr Cash/Bank  Cr AR (party = agent)
     • supplier bill (Finance)       Dr Tour / Visa Costs, or Prepaid Trip Costs when the trip departs
                                     later (moved to costs on departure)          Cr Accounts Payable
     • supplier payment / advance    Dr AP  Cr Cash/Bank;  supplier credit  Dr AP  Cr costs / prepaid
     • cash-up variance              Cash/Bank ↔ Cash Over / Short
   Payment methods map to ledger accounts (default: Cash → Cash in Hand, others → Undeposited Funds).
   Optional "post from" date: earlier Umrah transactions are left to the books as they are. ── */
import {newEntry, dr, cr} from './accounting-core.js';
import {travelBooksOn} from './books-link.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const m2=n=>Math.round((Number(n)||0)*100)/100;
const day=s=>String(s||'').slice(0,10);
const todayIso=()=>new Date().toISOString().slice(0,10);

import {UMRAH_COA,UMRAH_SOURCE_TYPES,UMRAH_SOURCE_LABELS} from './umrah-accounting-types.js';
export {UMRAH_COA,UMRAH_SOURCE_TYPES,UMRAH_SOURCE_LABELS};

const linkSchema=`CREATE TABLE IF NOT EXISTS uo_acc_link (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL DEFAULT '{}', updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`;
const _linkReady=new WeakSet();
export async function umrahAccLink(env,cid){
  try{ if(!_linkReady.has(env.DB)){ await env.DB.prepare(linkSchema).run(); _linkReady.add(env.DB); } const r=await env.DB.prepare(`SELECT enabled, data_json FROM uo_acc_link WHERE client_id=?`).bind(cid).first();
    // Never set here: Umrah posts to the same books as Trip Accounts once those are set up (books-link.js).
    if(!r){ const on=await travelBooksOn(env,cid); return {enabled:on, auto:on, since:'', methods:{}}; }
    const d=J(r?.data_json,{}); return {enabled:!!r?.enabled, since:/^\d{4}-\d{2}-\d{2}$/.test(d.since||'')?d.since:'', methods:d.methods&&typeof d.methods==='object'?d.methods:{}}; }
  catch(e){ return {enabled:false, since:'', methods:{}}; }
}
export async function umrahAccSaveLink(env,cid,{enabled,since,methods},by){
  await env.DB.prepare(linkSchema).run();
  const m={}; for(const [k,v] of Object.entries(methods||{})) if(Number(v)) m[String(k).slice(0,30)]=Number(v);
  const data={since:/^\d{4}-\d{2}-\d{2}$/.test(since||'')?since:'', methods:m};
  await env.DB.prepare(`INSERT INTO uo_acc_link (client_id, enabled, data_json, updated_by, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET enabled=excluded.enabled, data_json=excluded.data_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .bind(cid,enabled?1:0,JSON.stringify(data),by,new Date().toISOString()).run();
  return {enabled:!!enabled, ...data};
}
// Adds the travel accounts that are missing (by system key) to the client's chart.
export async function umrahAccEnsureCoa(env,cid){
  const have=((await env.DB.prepare(`SELECT code, system_key FROM acc_accounts WHERE client_id=?`).bind(cid).all()).results)||[];
  const codes=new Set(have.map(a=>a.code)), keys=new Set(have.map(a=>a.system_key).filter(Boolean)), now=new Date().toISOString();
  const stmts=UMRAH_COA.filter(([code,,,,key])=>!keys.has(key)).map(([code,name,type,subtype,key])=>env.DB.prepare(`INSERT INTO acc_accounts (client_id, code, name, type, subtype, system_key, is_active, created_at) VALUES (?,?,?,?,?,?,1,?)`)
    .bind(cid,codes.has(code)?`${code}.T`:code,name,type,subtype,key,now));
  if(stmts.length) await env.DB.batch(stmts);
  return stmts.length;
}

/* ── sources (read by loadSources) ── */
export async function umrahAccSources(env,cid){
  const link=await umrahAccLink(env,cid); if(!link.enabled) return null;
  const q=async(sql)=>{ try{ return ((await env.DB.prepare(sql).bind(cid).all()).results)||[]; }catch(e){ return []; } };
  const [deps,bookings,payments,visas,refunds,agents,suppliers,txns,cashups]=await Promise.all([
    q(`SELECT id, code, package, depart_date, return_date, status, data_json FROM uo_departures WHERE client_id=?`),
    q(`SELECT id, ref, departure_id, status, total, data_json, created_at, updated_at FROM uo_bookings WHERE client_id=?`),
    q(`SELECT * FROM uo_payments WHERE client_id=?`),
    q(`SELECT id, ref, booking_id, visa_status, total, full_name, data_json, created_at, updated_at FROM uo_visas WHERE client_id=? AND booking_id IS NULL`),
    q(`SELECT target_type, target_id, amount, status FROM uo_refunds WHERE client_id=? AND status IN ('requested','approved')`),
    q(`SELECT id, code, name FROM uo_agents WHERE client_id=?`),
    q(`SELECT id, name FROM uo_suppliers WHERE client_id=?`),
    q(`SELECT * FROM uo_supplier_txns WHERE client_id=?`),
    q(`SELECT date, data_json FROM uo_cashup WHERE client_id=?`),
  ]);
  return {link, deps, bookings, payments, visas, refunds, agents, suppliers, txns, cashups};
}

/* ── posting rules (called from buildDesiredEntries) ── */
export function umrahAccEntries(U,ctx,party,warnings,today=todayIso()){
  const K=ctx.byKey, out=[];
  const need=['TRAVEL_DEPOSITS','TOUR_REV','VISA_REV','CANCEL_INCOME','TOUR_COST','VISA_COST','TRAVEL_PREPAID','CASH_SHORT','AR','AP','CASH'];
  const missing=need.filter(k=>!K[k]);
  if(missing.length){ warnings.push({kind:'umrah', message:`Umrah accounting link: accounts missing (${missing.join(', ')}) — open Umrah Ops → Settings → Accounting link and save to add them.`}); return out; }
  const since=U.link.since||'0000-00-00', ok=d=>d>=since&&d<=today;
  const payAcct=m=>{ const id=Number(U.link.methods?.[m]); return id&&ctx.byId[id]?id:(/^cash$/i.test(String(m||''))?K.CASH:(K.UNDEPOSITED||K.CASH)); };
  const depBy=new Map(U.deps.map(d=>[Number(d.id),{...J(d.data_json,{}),...d}]));
  const openRefund=(type,id)=>U.refunds.filter(r=>r.target_type===type&&Number(r.target_id)===Number(id)).reduce((s,r)=>s+m2(r.amount),0);
  const payDate=p=>day(p.paid_on)||day(p.created_at);
  // A payment's signed effect on what the customer has paid: receipts +, refunds −, reversals (stored negative) −.
  const signed=p=>p.kind==='refund'?-Math.abs(m2(p.amount)):m2(p.amount);
  const paysFor=(type,id)=>U.payments.filter(p=>p.target_type===type&&Number(p.target_id)===Number(id));
  const label=p=>`${p.receipt_no}${p.kind==='refund'?' refund':p.kind==='reversal'?' reversal':''}`;
  const post=(type,ref,date,memo,fn)=>{ if(!ok(date)) return; const e=newEntry(type,ref,date,memo); fn(e); out.push(e); };

  /* trip bookings */
  for(const r of U.bookings){
    const b={...J(r.data_json,{}),...r}, d=depBy.get(Number(b.departure_id)); if(!d) continue;
    const D=day(d.depart_date), departed=D<=today, who=party('customer',b.b2b_account||b.main_name||b.ref), trip=`${d.package} ${D}`;
    const pays=paysFor('booking',b.id);
    for(const p of pays){
      const dt=payDate(p), acct=b.status==='confirmed'&&dt>=D?K.AR:K.TRAVEL_DEPOSITS, amt=signed(p);
      post('umrah_receipt',p.receipt_no,dt,`${label(p)} — ${b.ref} ${b.main_name||''} (${trip})`,e=>{ dr(e,payAcct(p.method),amt); cr(e,acct,amt,acct===K.AR||acct===K.TRAVEL_DEPOSITS?who:{}); });
    }
    if(b.status==='confirmed'&&departed){
      const total=m2(b.total), visa=Math.min(total,m2(b.visa_amount));
      post('umrah_sale',b.ref,D,`Trip sale ${b.ref} — ${b.main_name||''} (${trip})`,e=>{ dr(e,K.AR,total,who); cr(e,K.TOUR_REV,total-visa); cr(e,K.VISA_REV,visa); });
      const pre=m2(pays.filter(p=>payDate(p)<D).reduce((s,p)=>s+signed(p),0));
      if(pre) post('umrah_deposit_apply',b.ref,D,`Deposits applied ${b.ref} (${trip})`,e=>{ dr(e,K.TRAVEL_DEPOSITS,pre,who); cr(e,K.AR,pre,who); });
    }
    if(b.status==='cancelled'){
      const kept=m2(pays.reduce((s,p)=>s+signed(p),0)-openRefund('booking',b.id));
      const cd=day(b.cancelled_at)||day(b.updated_at)||today;
      if(kept>0) post('umrah_cancel',b.ref,cd,`Cancellation charges kept ${b.ref} (${trip})`,e=>{ dr(e,K.TRAVEL_DEPOSITS,kept,who); cr(e,K.CANCEL_INCOME,kept); });
    }
  }
  /* standalone visas */
  for(const r of U.visas){
    const v={...J(r.data_json,{}),...r}, who=party('customer',v.b2b_account||v.full_name||v.ref), bd=day(v.booked_on)||day(v.created_at);
    const pays=paysFor('visa',v.id), dead=['cancelled','rejected'].includes(v.visa_status);
    for(const p of pays){ const amt=signed(p); post('umrah_receipt',p.receipt_no,payDate(p),`${label(p)} — visa ${v.ref} ${v.full_name||''}`,e=>{ dr(e,payAcct(p.method),amt); cr(e,K.AR,amt,who); }); }
    if(!dead&&m2(v.total)>0) post('umrah_visa',v.ref,bd,`Visa sale ${v.ref} — ${v.full_name||''} (${v.visa_type||''})`,e=>{ dr(e,K.AR,m2(v.total),who); cr(e,K.VISA_REV,m2(v.total)); });
    if(dead){ const kept=m2(pays.reduce((s,p)=>s+signed(p),0)-openRefund('visa',v.id));
      if(kept>0) post('umrah_visa_cancel',v.ref,day(v.updated_at)||today,`Visa ${v.visa_status} ${v.ref} — charges kept`,e=>{ dr(e,K.AR,kept,who); cr(e,K.CANCEL_INCOME,kept); }); }
  }
  /* B2B agent receipts (Umrah Finance) */
  const agentBy=new Map(U.agents.map(a=>[Number(a.id),a]));
  for(const p of U.payments.filter(x=>x.target_type==='agent')){
    const a=agentBy.get(Number(p.target_id)), who=party('customer',a?.name||'Agent'), amt=signed(p);
    post('umrah_agent_receipt',p.receipt_no,payDate(p),`${label(p)} — agent ${a?.code||''} ${a?.name||''}`,e=>{ dr(e,payAcct(p.method),amt); cr(e,K.AR,amt,who); });
  }
  /* supplier bills / payments / credits (Umrah Finance) */
  const supBy=new Map(U.suppliers.map(s=>[Number(s.id),s.name]));
  const costAcct=t=>t.category==='visa'?K.VISA_COST:K.TOUR_COST;
  const release=new Map(); // departure → {acct → amount} prepaid costs to move on departure
  for(const t of U.txns){
    if(t.reversed_at) continue;
    const who=party('supplier',supBy.get(Number(t.supplier_id))||'Supplier'), dt=day(t.date)||day(t.created_at), amt=m2(t.amount), x=J(t.data_json,{});
    const d=t.departure_id?depBy.get(Number(t.departure_id)):null, D=d?day(d.depart_date):'', prepaid=!!(D&&dt<D);
    const memo=`${t.no} — ${supBy.get(Number(t.supplier_id))||''}${x.reference?' ('+x.reference+')':''}${d?` · ${d.package} ${D}`:''}`;
    if(t.kind==='bill'||t.kind==='credit'){
      const acct=prepaid?K.TRAVEL_PREPAID:costAcct(t), sgn=t.kind==='bill'?1:-1;
      post(t.kind==='bill'?'umrah_supplier_bill':'umrah_supplier_payment',t.no,dt,memo,e=>{ if(sgn>0){ dr(e,acct,amt); cr(e,K.AP,amt,who); } else { dr(e,K.AP,amt,who); cr(e,acct,amt); } });
      if(prepaid&&dt>=since){ const m=release.get(Number(t.departure_id))||new Map(); m.set(costAcct(t),m2((m.get(costAcct(t))||0)+sgn*amt)); release.set(Number(t.departure_id),m); }
    }else post('umrah_supplier_payment',t.no,dt,memo,e=>{ dr(e,K.AP,amt,who); cr(e,payAcct(x.method),amt); });
  }
  for(const [depId,m] of release){
    const d=depBy.get(depId), D=day(d.depart_date); if(D>today) continue;
    post('umrah_cost_release',`dep-${depId}`,D,`Trip costs released on departure — ${d.package} ${D}`,e=>{ for(const [acct,amt] of m){ dr(e,acct,amt); cr(e,K.TRAVEL_PREPAID,amt); } });
  }
  /* cash-up variances */
  for(const c of U.cashups){
    const x=J(c.data_json,{}), off=Object.entries(x.variance||{}).filter(([,v])=>m2(v));
    if(off.length) post('umrah_cashup',c.date,day(c.date),`Cash-up ${c.date}${x.note?' — '+x.note:''}`,e=>{ for(const [m,v] of off){ dr(e,payAcct(m),m2(v)); cr(e,K.CASH_SHORT,m2(v)); } });
  }
  return out;
}
