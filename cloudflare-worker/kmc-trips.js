/* ── 🏔️ KMC skin → Trip Accounts: trips, departure batches, passengers, instalments, expenses, receipts ──
   Built for Kerala Mountaineering Club's "CRM Vendor – Implementation Requirements" (frontend/kmc.html).
   One trip has many departure batches; each passenger belongs to one batch and has an agreed package
   cost; payments are transactions against an instalment (Advance, 1st, 2nd, 3rd, Final — labels
   editable); expenses belong to a batch. Nothing is ever deleted: a wrong payment or expense is
   reversed with a reason, a passenger is cancelled (or, with no money on it, taken off the lists), and every change goes to kmc_audit.

   Money rules (kmcPaxSummary):
     total paid  = verified, not reversed payments only — a payment recorded but not verified, a payment
                   link sent or a customer's claim never counts.
     balance     = max(0, package cost − total paid) — never negative; anything over is "overpaid".
     status      = Not Paid (0) · Part Paid (0 < paid < cost) · Paid (paid ≥ cost).
     net         = collected + cancellation charges kept − expenses (per batch and overall); payments and expenses stay separate.

   Roles (kmcRoleFor): admin = account owner, a full-access team role, or kmc settings role 'admin';
   'accounts' = record / verify payments, receipts, passengers, expenses, reports; everyone else on the
   team is a coordinator: the batches they coordinate, read-only, payment status without transactions.

   Routes (client id always from the session):
     GET  /kmc/me                          role, permissions, settings
     GET  /kmc/data                        trips, batches, passengers (with money), payments, expenses, totals
     POST /kmc/trips {id?, name, notes}                                      admin
     POST /kmc/departures {id?, trip_id, code, depart_date, return_date, coordinator, status, capacity, notes}  admin
     POST /kmc/passengers {id?, departure_id, name, phone, email, plan, package_cost, notes, lead_id}  admin/accounts
     POST /kmc/passengers/cancel {id, reason, charge?}                       admin
     Group bookings, and what happens to a cancelled passenger's money: kmc-groups.js
     POST /kmc/passengers/delete {id, reason?}  only without live payments    admin
     POST /kmc/payments {passenger_id | group_id, instalment, amount, paid_on, method, reference, received_by, notes,
                         verify?, confirm_duplicate?, confirm_overpay?}      admin/accounts
     Several passengers at once (one payment split between them, one change for all): kmc-many.js
     POST /kmc/payments/verify {id | split_no}                                       admin/accounts
     POST /kmc/payments/reverse {id, reason}                                 admin
     POST /kmc/payments/correct {id, instalment, amount, paid_on, method, reference, received_by, notes, reason}
                           waiting: changed in place (admin/accounts) · verified: reversed + entered again (admin)
     Verified / reversed payments also post to Trip Accounts (kmc-link.js); the answer's `accounts` says how it went.
     POST /kmc/expenses {id?, departure_id, spent_on, category, amount, vendor, bill_no, remarks}  admin/accounts
     POST /kmc/expenses/reverse {id, reason}                                 admin
     GET  /kmc/receipt?id=                 one verified payment, as printed on the receipt
     GET  /kmc/audit?entity=&id=&limit=    change history                    admin/accounts
     GET|POST /kmc/settings                instalment labels, receipt / tax fields, roles, lists   (POST admin)
     GET  /kmc/export                      everything, for backup                                   admin ── */

import {kmcCrmRoute, kmcCrmSchema, kmcPassengerTraveller, kmcTravellerRename, kmcReceiptPdf} from './kmc-crm.js';
import {kmcRecipient, kmcSendPdf, kmcQuoteRoute, kmcItinerarySend, kmcPolicyCheck, KMC_POLICY_MAX} from './kmc-docs.js';
import {kmcTemplatesRoute} from './kmc-templates.js';
import {kmcAccPost, kmcAccUndo} from './kmc-link.js';
import {KMC_GROUP_DDL, kmcPaxType, kmcTake, kmcMoney, kmcGroupRoute, kmcGroupReceipt, kmcSeats, kmcPaymentUndo, kmcCancelPassenger} from './kmc-groups.js';
import {KMC_ROOM_DDL, kmcRoom, kmcRoomSet, kmcRoomSetGroup, kmcRoomText} from './kmc-rooms.js';
import {KMC_MANY_DDL, kmcManyRoute, kmcSplitMove} from './kmc-many.js';

const nowIso=()=>new Date().toISOString();
const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const text=(v,n=2000)=>String(v??'').trim().slice(0,n);
export const m2=n=>Math.round((Number(n)||0)*100)/100;
const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''));
const lc=s=>String(s||'').trim().toLowerCase();
const err=(status,message,code)=>Object.assign(new Error(message),{status,code});
const parse=(v,fb)=>{ try{ const x=typeof v==='string'?JSON.parse(v):v; return x??fb; }catch(e){ return fb; } };

export const KMC_DEFAULT_INSTALMENTS=[
  {key:'advance', label:'Advance'}, {key:'i1', label:'1st Instalment'}, {key:'i2', label:'2nd Instalment'},
  {key:'i3', label:'3rd Instalment'}, {key:'final', label:'Final Instalment'},
];
export const KMC_DEPARTURE_STATUSES=['Planned','Open for booking','Full','Confirmed','Completed','Cancelled'];
export const KMC_DEFAULTS={
  org_name:'Kerala Mountaineering Club', org_short:'KMC', address:'', phone:'', email:'', website:'',
  currency:'INR', booking_prefix:'KMC-B', receipt_prefix:'KMC-R',
  tax_enabled:false, tax_label:'GST', tax_id:'', tax_rate:0, tax_note:'',
  signatory:'Authorised Signatory', receipt_footer:'This is a payment receipt for the amount received. Thank you for travelling with KMC.',
  logo_url:'',
  terms:'', cancellation_policy:'', // printed on every quotation and itinerary (kmc-docs.js)
  instalments:KMC_DEFAULT_INSTALMENTS,
  methods:['UPI','Cash','Bank Transfer','Card','Cheque','Payment Link'],
  expense_categories:['Transport','Accommodation','Food','Guide / Porter','Permits & Fees','Equipment','Insurance','Marketing','Miscellaneous'],
  plans:['Standard','Twin sharing','Triple sharing','Single occupancy','Student'],
  roles:{},
  cooldown_hours:72, rules_paused:false, // automation (kmc-crm.js)
};

/* ── Settings ── */
export function kmcSettings(raw){
  const s={...KMC_DEFAULTS, ...(parse(raw,{})||{})};
  let ins=Array.isArray(s.instalments)?s.instalments:KMC_DEFAULT_INSTALMENTS;
  const seen=new Set();
  ins=ins.map(x=>({key:clip(x?.key,20).toLowerCase().replace(/[^a-z0-9_]/g,''), label:clip(x?.label,40)})).filter(x=>x.key&&x.label&&!seen.has(x.key)&&seen.add(x.key)).slice(0,10);
  s.instalments=ins.length?ins:KMC_DEFAULT_INSTALMENTS;
  const list=(v,d,n=30)=>{ const a=(Array.isArray(v)?v:d).map(x=>clip(x,60)).filter(Boolean); return [...new Set(a)].slice(0,n).length?[...new Set(a)].slice(0,n):d; };
  s.methods=list(s.methods,KMC_DEFAULTS.methods);
  s.expense_categories=list(s.expense_categories,KMC_DEFAULTS.expense_categories,40);
  s.plans=list(s.plans,KMC_DEFAULTS.plans);
  const roles={}; Object.entries(s.roles&&typeof s.roles==='object'?s.roles:{}).forEach(([e,r])=>{ if(lc(e).includes('@')&&['admin','accounts','coordinator'].includes(r)) roles[lc(e)]=r; });
  s.roles=roles;
  const cool=Math.round(Number(s.cooldown_hours)); s.cooldown_hours=Number.isFinite(cool)?Math.min(2160,Math.max(0,cool)):72; s.rules_paused=!!s.rules_paused;
  s.tax_enabled=!!s.tax_enabled; s.tax_rate=Math.min(100,Math.max(0,m2(s.tax_rate)));
  for(const k of ['org_name','org_short','address','phone','email','website','currency','booking_prefix','receipt_prefix','tax_label','tax_id','tax_note','signatory','receipt_footer','logo_url'])
    s[k]=text(s[k], k==='address'||k==='receipt_footer'||k==='tax_note'?500:k==='logo_url'?500:120);
  for(const k of ['terms','cancellation_policy']) s[k]=text(String(s[k]??'').replace(/\r/g,''),KMC_POLICY_MAX);
  s.currency=(s.currency||'INR').toUpperCase().slice(0,3);
  s.booking_prefix=s.booking_prefix.replace(/[^A-Za-z0-9-]/g,'').slice(0,12)||'KMC-B';
  s.receipt_prefix=s.receipt_prefix.replace(/[^A-Za-z0-9-]/g,'').slice(0,12)||'KMC-R';
  if(s.logo_url&&!/^https:\/\//.test(s.logo_url)) s.logo_url='';
  return s;
}

/* ── Roles ── */
const FULL_ROLES=['admin','general_manager'];
export function kmcRoleFor(c, email, settings){
  const e=lc(email); if(!e) return null;
  if(e===lc(c?.authentik_email)) return 'admin';
  const perms=parse(c?.team_permissions,{})||{};
  const k=Object.keys(perms).find(x=>lc(x)===e);
  if(k&&FULL_ROLES.includes(perms[k]?.role)) return 'admin';
  const r=settings?.roles?.[e];
  if(r==='admin'||r==='accounts') return r;
  return 'coordinator';
}
export function kmcCan(role){
  const admin=role==='admin', acc=admin||role==='accounts';
  return {setup:admin, passengers:acc, cancel_passenger:admin, record:acc, verify:acc, reverse:admin, expenses:acc,
    reports:acc, audit:acc, settings:admin, export:admin, money:acc};
}

/* ── Money ── */
export function kmcPaxSummary(p, payments, instalments=KMC_DEFAULT_INSTALMENTS){
  const mine=payments.filter(x=>Number(x.passenger_id)===Number(p.id));
  const ok=mine.filter(x=>x.status==='verified');
  const by={}; instalments.forEach(i=>{ by[i.key]=0; });
  let paid=0;
  for(const x of ok){ by[x.instalment]=m2((by[x.instalment]||0)+Number(x.amount)); paid=m2(paid+Number(x.amount)); }
  const cost=m2(p.package_cost);
  const pending=m2(mine.filter(x=>x.status==='pending').reduce((s,x)=>s+Number(x.amount),0));
  return {by_instalment:by, total_paid:paid, balance:m2(Math.max(0,cost-paid)), overpaid:m2(Math.max(0,paid-cost)), pending,
    payment_status:paid<=0?'Not Paid':paid<cost?'Part Paid':'Paid', payments:mine.length};
}
// Per batch and overall. Cancelled passengers and reversed expenses don't count.
export function kmcSummaries({departures=[], passengers=[], payments=[], expenses=[], groups=[], moves=[]}, instalments){
  const live=passengers.filter(p=>p.status!=='cancelled');
  const money=kmcMoney({passengers,payments,groups,moves},instalments), pax=new Map(Object.entries(money.passengers).map(([k,v])=>[Number(k),v]));
  const row=()=>({passengers:0, revenue:0, received:0, balance:0, overpaid:0, pending:0, expenses:0, net:0, paid:0, part:0, unpaid:0, charges:0, refundable:0});
  const per={}; departures.forEach(d=>{ per[d.id]=row(); });
  const all=row();
  for(const p of live){
    const s=pax.get(p.id), d=per[p.departure_id]||(per[p.departure_id]=row());
    for(const t of [d,all]){
      t.passengers++; t.revenue=m2(t.revenue+Number(p.package_cost)); t.received=m2(t.received+s.total_paid);
      t.balance=m2(t.balance+s.balance); t.overpaid=m2(t.overpaid+s.overpaid); t.pending=m2(t.pending+s.pending);
      t[s.payment_status==='Paid'?'paid':s.payment_status==='Part Paid'?'part':'unpaid']++;
    }
  }
  // A cancelled passenger's money counts only as far as it was kept as a cancellation charge.
  for(const p of passengers) if(p.status==='cancelled'){ const s=pax.get(p.id), d=per[p.departure_id]||(per[p.departure_id]=row()); for(const t of [d,all]){ t.charges=m2(t.charges+s.charges); t.refundable=m2(t.refundable+s.refundable); } }
  for(const e of expenses){ if(e.status==='reversed') continue; const d=per[e.departure_id]||(per[e.departure_id]=row());
    d.expenses=m2(d.expenses+Number(e.amount)); all.expenses=m2(all.expenses+Number(e.amount)); }
  for(const t of [all,...Object.values(per)]) t.net=m2(t.received+t.charges-t.expenses);
  return {overall:all, departures:per, passengers:money.passengers, groups:money.groups};
}
// What the receipt prints for one verified payment: this payment, everything verified up to and
// including it (in the order verified), and the balance left after it.
export function kmcReceiptFigures(payment, passenger, payments){
  const ok=payments.filter(x=>Number(x.passenger_id)===Number(passenger.id)&&x.status==='verified');
  const ord=x=>`${x.verified_at||''}|${String(x.id).padStart(12,'0')}`;
  const upto=ok.filter(x=>ord(x)<=ord(payment));
  const cumulative=m2(upto.reduce((s,x)=>s+Number(x.amount),0));
  const cost=m2(passenger.package_cost);
  return {amount:m2(payment.amount), cumulative, package_cost:cost, balance:m2(Math.max(0,cost-cumulative)), overpaid:m2(Math.max(0,cumulative-cost))};
}
export const kmcRef=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');

/* ── Schema ── */
const DDL=[
  `CREATE TABLE IF NOT EXISTS kmc_settings (client_id INTEGER PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated_at TEXT, updated_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS kmc_seq (client_id INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, kind))`,
  `CREATE TABLE IF NOT EXISTS kmc_trips (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, notes TEXT, status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS kmc_departures (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, code TEXT NOT NULL, depart_date TEXT, return_date TEXT,
    coordinator TEXT, status TEXT, capacity INTEGER, notes TEXT, created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_departures_code ON kmc_departures (client_id, code)`,
  `CREATE TABLE IF NOT EXISTS kmc_passengers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_no TEXT NOT NULL, departure_id INTEGER NOT NULL, name TEXT NOT NULL,
    phone TEXT, email TEXT, plan TEXT, package_cost REAL NOT NULL DEFAULT 0, notes TEXT, lead_id INTEGER, status TEXT NOT NULL DEFAULT 'active', cancel_reason TEXT,
    created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_passengers_no ON kmc_passengers (client_id, booking_no)`,
  `CREATE INDEX IF NOT EXISTS kmc_passengers_dep ON kmc_passengers (client_id, departure_id)`,
  `CREATE TABLE IF NOT EXISTS kmc_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, passenger_id INTEGER NOT NULL, instalment TEXT NOT NULL, amount REAL NOT NULL,
    paid_on TEXT, method TEXT, reference TEXT, ref_key TEXT, received_by TEXT, notes TEXT, status TEXT NOT NULL DEFAULT 'pending', receipt_no TEXT,
    verified_by TEXT, verified_at TEXT, reversed_by TEXT, reversed_at TEXT, reverse_reason TEXT, created_at TEXT, created_by TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_payments_receipt ON kmc_payments (client_id, receipt_no)`,
  `CREATE INDEX IF NOT EXISTS kmc_payments_pax ON kmc_payments (client_id, passenger_id)`,
  `CREATE TABLE IF NOT EXISTS kmc_expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, departure_id INTEGER NOT NULL, spent_on TEXT, category TEXT, amount REAL NOT NULL,
    vendor TEXT, bill_no TEXT, remarks TEXT, status TEXT NOT NULL DEFAULT 'active', reversed_by TEXT, reversed_at TEXT, reverse_reason TEXT,
    created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS kmc_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, entity TEXT, entity_id INTEGER, action TEXT, detail TEXT, by TEXT, at TEXT)`,
  `CREATE INDEX IF NOT EXISTS kmc_audit_ent ON kmc_audit (client_id, entity, entity_id)`,
  ...KMC_GROUP_DDL,
  ...KMC_MANY_DDL,
  ...KMC_ROOM_DDL,
];
const _ready=new WeakMap();
export async function kmcEnsureSchema(env){
  const k=env.DB; if(_ready.get(k)) return _ready.get(k);
  const p=(async()=>{ for(const s of DDL) await env.DB.prepare(s).run(); })().catch(e=>{ _ready.delete(k); throw e; });
  _ready.set(k,p); return p;
}
async function loadSettings(env,cid){
  const r=await env.DB.prepare(`SELECT json FROM kmc_settings WHERE client_id=?`).bind(cid).first();
  return kmcSettings(r?.json||'{}');
}
async function nextNo(env,cid,kind,prefix){
  await env.DB.prepare(`INSERT INTO kmc_seq (client_id, kind, n) VALUES (?,?,1) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+1`).bind(cid,kind).run();
  const r=await env.DB.prepare(`SELECT n FROM kmc_seq WHERE client_id=? AND kind=?`).bind(cid,kind).first();
  return `${prefix}-${String(r.n).padStart(5,'0')}`;
}
const audit=(env,cid,entity,id,action,detail,by)=>env.DB.prepare(`INSERT INTO kmc_audit (client_id, entity, entity_id, action, detail, by, at) VALUES (?,?,?,?,?,?,?)`)
  .bind(cid,entity,id==null?null:Number(id),action,(typeof detail==='string'?detail:JSON.stringify(detail||{})).slice(0,2000),String(by||''),nowIso()).run();
// Field-by-field changes for the audit trail.
function diff(before,after,keys){ const out={}; for(const k of keys){ const a=before?.[k]??'', b=after[k]??''; if(String(a)!==String(b)) out[k]=[a,b]; } return out; }

async function loadAll(env,cid){
  const q=async(sql)=>(await env.DB.prepare(sql).bind(cid).all()).results||[];
  const [trips,departures,passengers,payments,expenses,groups,moves]=await Promise.all([
    q(`SELECT * FROM kmc_trips WHERE client_id=? ORDER BY id`),
    q(`SELECT * FROM kmc_departures WHERE client_id=? ORDER BY depart_date, id`),
    q(`SELECT p.*, m.group_id, COALESCE(m.named,1) AS named, m.at AS member_at, COALESCE(t.type,'adult') AS pax_type, COALESCE(o.room,'') AS room FROM kmc_passengers p LEFT JOIN kmc_group_members m ON m.passenger_id=p.id LEFT JOIN kmc_pax_types t ON t.passenger_id=p.id LEFT JOIN kmc_pax_rooms o ON o.passenger_id=p.id WHERE p.client_id=? ORDER BY p.id`),
    q(`SELECT y.*, g.group_id, s.split_no, s.pax AS split_pax, s.paid_by FROM kmc_payments y LEFT JOIN kmc_group_payments g ON g.payment_id=y.id LEFT JOIN kmc_payment_splits s ON s.payment_id=y.id WHERE y.client_id=? ORDER BY y.id`),
    q(`SELECT * FROM kmc_expenses WHERE client_id=? ORDER BY spent_on, id`),
    q(`SELECT g.*, r.child_rate, r.infant_rate FROM kmc_groups g LEFT JOIN kmc_group_rates r ON r.group_id=g.id WHERE g.client_id=? ORDER BY g.id`),
    q(`SELECT * FROM kmc_moves WHERE client_id=? ORDER BY id`),
  ]);
  // A deleted passenger is out of every list and total, with its (reversed) payments.
  const gone=new Set(passengers.filter(p=>p.status==='deleted').map(p=>p.id));
  const kept=passengers.filter(p=>!gone.has(p.id)), used=new Set(kept.map(p=>p.group_id));
  return {trips,departures,passengers:kept,payments:payments.filter(x=>!gone.has(x.passenger_id)),expenses,groups:groups.filter(g=>used.has(g.id)),moves};
}
// A coordinator sees the batches they coordinate, their passengers and payment status — no amounts
// paid per transaction, no expenses, no revenue.
function forCoordinator(all,email,sum){
  const mineDeps=all.departures.filter(d=>lc(d.coordinator)===email);
  const ids=new Set(mineDeps.map(d=>d.id)), trips=new Set(mineDeps.map(d=>d.trip_id));
  const passengers=all.passengers.filter(p=>ids.has(p.departure_id)).map(p=>{ const s=sum.passengers[p.id]; return {...p, package_cost:undefined,
    money:s?{payment_status:s.payment_status, balance_due:s.balance>0}:null}; });
  return {trips:all.trips.filter(t=>trips.has(t.id)), departures:mineDeps, passengers, payments:[], expenses:[], moves:[],
    groups:all.groups.filter(g=>ids.has(g.departure_id)).map(({rate,child_rate,infant_rate,...g})=>({...g, money:{pax:sum.groups[g.id].pax, children:sum.groups[g.id].children, infants:sum.groups[g.id].infants, unnamed:sum.groups[g.id].unnamed, payment_status:sum.groups[g.id].payment_status}})),
    totals:{overall:null, departures:Object.fromEntries(mineDeps.map(d=>[d.id,{passengers:sum.departures[d.id]?.passengers||0, paid:sum.departures[d.id]?.paid||0, part:sum.departures[d.id]?.part||0, unpaid:sum.departures[d.id]?.unpaid||0}]))}};
}

// Everything a receipt shows: this payment, the ones before it, and what is left.
async function loadReceipt(env,cid,id,settings){
  const x=await env.DB.prepare(`SELECT * FROM kmc_payments WHERE client_id=? AND id=?`).bind(cid,id||0).first();
  if(!x) throw err(404,'Payment not found');
  if(x.status!=='verified') throw err(400,x.status==='pending'?'Verify the payment first — a receipt is issued only for a verified payment.':'This payment was reversed; its receipt is void.');
  const p=await env.DB.prepare(`SELECT * FROM kmc_passengers WHERE client_id=? AND id=?`).bind(cid,x.passenger_id).first();
  const d=await env.DB.prepare(`SELECT * FROM kmc_departures WHERE client_id=? AND id=?`).bind(cid,p.departure_id).first();
  const t=d?await env.DB.prepare(`SELECT * FROM kmc_trips WHERE client_id=? AND id=?`).bind(cid,d.trip_id).first():null;
  const pays=(await env.DB.prepare(`SELECT * FROM kmc_payments WHERE client_id=? AND passenger_id=?`).bind(cid,p.id).all()).results||[];
  const label=k=>settings.instalments.find(i=>i.key===k)?.label||k, ord=y=>`${y.verified_at||''}|${String(y.id).padStart(12,'0')}`;
  const previous=pays.filter(y=>y.status==='verified'&&ord(y)<ord(x)).sort((a,b)=>ord(a)<ord(b)?-1:1).map(y=>({receipt_no:y.receipt_no,paid_on:y.paid_on,amount:m2(y.amount),label:label(y.instalment)}));
  const all=await loadAll(env,cid), tagged=all.payments.find(y=>y.id===x.id)||x;
  const fig=kmcGroupReceipt(all,tagged,all.passengers.find(q=>q.id===p.id)||p,settings.instalments,label)||kmcReceiptFigures(x,p,pays);
  const mates=tagged.group_id?all.passengers.filter(q=>q.group_id===tagged.group_id&&q.status==='active'):[], room=kmcRoomText(mates.length?mates:all.passengers.filter(q=>q.id===p.id));
  return {receipt:{receipt_no:x.receipt_no, issued_at:x.verified_at, payment:x, instalment_label:label(x.instalment), passenger:p, traveller_no:await kmcPassengerTraveller(env,cid,p), departure:d, trip:t, room, joint:tagged.split_no?{no:tagged.split_no, pax:tagged.split_pax, paid_by:tagged.paid_by||''}:null,
    previous, previous_total:m2(fig.cumulative-fig.amount), ...fig}, settings:{...settings,roles:undefined}};
}

// How and when it was paid, checked. The other payments that came in with `old` (kmc-many.js) share its reference.
async function checkDetails(env,cid,settings,body,old=null){
  const skip=old?.id||0;
  if(!settings.instalments.some(i=>i.key===body.instalment)&&body.instalment!==old?.instalment) throw err(400,'Choose the instalment this payment is for.');
  if(!isDay(body.paid_on)) throw err(400,'Give the payment date.');
  if(body.paid_on>new Date(Date.now()+86400e3).toISOString().slice(0,10)) throw err(400,'Payment date is in the future.');
  const method_=clip(body.method,40); if(!method_) throw err(400,'Choose the payment method.');
  const reference=clip(body.reference,80), ref_key=kmcRef(reference);
  if(method_.toLowerCase()!=='cash'&&!ref_key) throw err(400,'Give the transaction / reference number (only cash can be without one).');
  if(ref_key){
    const dup=await env.DB.prepare(`SELECT p.id, p.receipt_no, x.name FROM kmc_payments p LEFT JOIN kmc_passengers x ON x.id=p.passenger_id WHERE p.client_id=? AND p.ref_key=? AND p.status<>'reversed' AND p.id<>?
      AND NOT EXISTS (SELECT 1 FROM kmc_payment_splits a JOIN kmc_payment_splits b ON b.client_id=a.client_id AND b.split_no=a.split_no WHERE a.payment_id=p.id AND b.payment_id=?)`).bind(cid,ref_key,skip,skip).first();
    if(dup) throw err(409,`Reference ${reference} is already recorded${dup.name?' for '+dup.name:''}${dup.receipt_no?' (receipt '+dup.receipt_no+')':''}. The same transaction can't be entered twice.`,'duplicate_reference');
  }
  return {method_,reference,ref_key};
}
// One payment as typed, checked. `old` = the payment being corrected: it doesn't count against itself.
async function checkPayment(env,cid,settings,p,body,old=null,group_id=0){
  const amount=Number(body.amount), skip=old?.id||0;
  if(!isFinite(amount)||m2(amount)<=0) throw err(400,'Amount must be a number above 0.');
  const {method_,reference,ref_key}=await checkDetails(env,cid,settings,body,old);
  const same=await env.DB.prepare(`SELECT id FROM kmc_payments WHERE client_id=? AND passenger_id=? AND instalment=? AND amount=? AND paid_on=? AND status<>'reversed' AND id<>?`).bind(cid,p.id,body.instalment,m2(amount),body.paid_on,skip).first();
  if(same&&!body.confirm_duplicate) throw err(409,'A payment with the same amount, date and instalment is already recorded for this passenger. Save again only if this is a separate payment.','possible_duplicate');
  const all=await loadAll(env,cid), money=kmcMoney({...all, payments:all.payments.filter(x=>x.id!==skip)},settings.instalments), s=group_id?money.groups[group_id]:money.passengers[p.id];
  if(!group_id&&p.status==='cancelled') s.balance=m2(Math.max(0,p.package_cost-s.total_paid));
  if(m2(amount)>m2(s.balance-s.pending)+0.004&&!body.confirm_overpay)
    throw err(409,`This is more than the balance (${m2(Math.max(0,s.balance-s.pending))}${s.pending?' after payments waiting for verification':''}). Save again to record it anyway.`,'overpay');
  return {amount:m2(amount),method_,reference,ref_key};
}

/* ── Routes ── */
export async function handleKmc(request, env, {requireSession, getClient, json, crm=null, nccLatest=null}){
  try{
    const payload=await requireSession(request, env);
    if(!payload) return json({error:'Invalid or expired session'},401);
    if(!env.DB) return json({error:'Database not configured'},500);
    const cid=Number(payload.cid), email=lc(payload.email);
    const c=await getClient(env,cid);
    if(!c) return json({error:'Account not found'},404);
    await kmcEnsureSchema(env); await kmcCrmSchema(env);
    const settings=await loadSettings(env,cid);
    const role=kmcRoleFor(c,email,settings), can=kmcCan(role);
    const url=new URL(request.url), path=url.pathname.replace(/^\/kmc/,''), method=request.method;
    const body=method==='POST'?await request.json().catch(()=>({})):{};
    const need=k=>{ if(!can[k]) throw err(403,'Your KMC role does not allow this. Ask the account admin.'); };
    const by=email;
    // Trip Accounts follows the ledger (kmc-link.js).
    const post=(id,x)=>kmcAccPost(env,c,cid,id,by,{nccLatest,currency:settings.currency,...x}), undo=(id,why)=>kmcAccUndo(env,c,cid,id,by,why);
    if(crm){ const r=await kmcCrmRoute({env,c,cid,path,method,body,url,email,role,json,deps:crm})||await kmcTemplatesRoute({env,c,cid,path,method,body,need,json,deps:crm}); if(r) return r; }

    // Several payments of one transaction: the trips are refreshed for the first one only.
    const postAll=async ids=>{ const out=[]; for(const [i,id] of ids.entries()) out.push(await post(id,{sync:!i})); return out; };
    const ctx={env,cid,path,method,body,need,by,settings,json,load:()=>loadAll(env,cid),audit:(ent,id,act,d)=>audit(env,cid,ent,id,act,d,by)};
    const grp=await kmcGroupRoute(ctx)||await kmcManyRoute({...ctx,can,checkDetails:b=>checkDetails(env,cid,settings,b),post:postAll}); if(grp) return grp;

    if(path==='/me'&&method==='GET') return json({role, can, email, settings:role==='admin'?settings:{...settings, roles:undefined}});

    if(path==='/data'&&method==='GET'){
      const all=await loadAll(env,cid);
      const nos=new Map(((await env.DB.prepare(`SELECT passenger_id, traveller_no FROM kmc_passenger_traveller WHERE client_id=?`).bind(cid).all()).results||[]).map(r=>[r.passenger_id,r.traveller_no]));
      // Passengers booked before Traveller IDs existed get theirs a few at a time.
      for(const p of all.passengers.filter(p=>p.named&&!nos.has(p.id)).slice(0,25)) nos.set(p.id,await kmcPassengerTraveller(env,cid,p));
      for(const p of all.passengers) p.traveller_no=nos.get(p.id)||'';
      const sum=kmcSummaries(all,settings.instalments);
      if(!can.money) return json({role, can, settings:{...settings,roles:undefined}, ...forCoordinator(all,email,sum)});
      const passengers=all.passengers.map(p=>({...p, money:sum.passengers[p.id]||null}));
      return json({role, can, settings:role==='admin'?settings:{...settings,roles:undefined}, ...all, passengers, groups:all.groups.map(g=>({...g, money:sum.groups[g.id]})), totals:{overall:sum.overall, departures:sum.departures}});
    }

    if(path==='/settings'){
      if(method==='GET') return json({settings:role==='admin'?settings:{...settings,roles:undefined}});
      need('settings'); kmcPolicyCheck(body.settings);
      const next=kmcSettings({...settings, ...(body.settings||{})});
      // A label can change; a key that has payments against it can't disappear.
      const used=(await env.DB.prepare(`SELECT DISTINCT instalment FROM kmc_payments WHERE client_id=?`).bind(cid).all()).results?.map(r=>r.instalment)||[];
      const missing=used.filter(k=>!next.instalments.some(i=>i.key===k));
      if(missing.length) throw err(400,`An instalment that already has payments can be renamed but not removed (${missing.join(', ')}).`);
      await env.DB.prepare(`INSERT INTO kmc_settings (client_id, json, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
        .bind(cid,JSON.stringify(next),nowIso(),by).run();
      await audit(env,cid,'settings',null,'update',diff(settings,next,['org_name','currency','booking_prefix','receipt_prefix','tax_enabled','tax_label','tax_id','tax_rate','cooldown_hours','rules_paused','terms','cancellation_policy']),by);
      return json({ok:true, settings:next});
    }

    if(path==='/trips'&&method==='POST'){
      need('setup');
      const name=clip(body.name,120); if(!name) throw err(400,'Give the trip / package a name.');
      const notes=text(body.notes,2000), status=body.status==='archived'?'archived':'active';
      if(body.id){
        const old=await env.DB.prepare(`SELECT * FROM kmc_trips WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
        if(!old) throw err(404,'Trip not found');
        await env.DB.prepare(`UPDATE kmc_trips SET name=?, notes=?, status=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`).bind(name,notes,status,nowIso(),by,cid,old.id).run();
        await audit(env,cid,'trip',old.id,'update',diff(old,{name,notes,status},['name','notes','status']),by);
        return json({ok:true, id:old.id});
      }
      const r=await env.DB.prepare(`INSERT INTO kmc_trips (client_id, name, notes, status, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?)`).bind(cid,name,notes,status,nowIso(),by,nowIso(),by).run();
      const id=r.meta.last_row_id; await audit(env,cid,'trip',id,'create',{name},by);
      return json({ok:true, id});
    }

    if(path==='/departures'&&method==='POST'){
      need('setup');
      const trip=await env.DB.prepare(`SELECT id FROM kmc_trips WHERE client_id=? AND id=?`).bind(cid,Number(body.trip_id)).first();
      if(!trip) throw err(400,'Choose the trip this departure belongs to.');
      const code=clip(body.code,30).toUpperCase(); if(!code) throw err(400,'Give the batch a code, e.g. HMP-MAY-01.');
      if(!isDay(body.depart_date)) throw err(400,'Give the departure date.');
      if(body.return_date&&!isDay(body.return_date)) throw err(400,'Return date is not a valid date.');
      if(body.return_date&&body.return_date<body.depart_date) throw err(400,'Return date is before the departure date.');
      const row={trip_id:trip.id, code, depart_date:body.depart_date, return_date:body.return_date||'', coordinator:lc(body.coordinator).slice(0,120),
        status:KMC_DEPARTURE_STATUSES.includes(body.status)?body.status:'Planned', capacity:Math.max(0,Math.round(Number(body.capacity)||0))||null, notes:text(body.notes)};
      const dup=await env.DB.prepare(`SELECT id FROM kmc_departures WHERE client_id=? AND code=? AND id<>?`).bind(cid,code,Number(body.id)||0).first();
      if(dup) throw err(409,`Batch code ${code} is already used.`);
      if(body.id){
        const old=await env.DB.prepare(`SELECT * FROM kmc_departures WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
        if(!old) throw err(404,'Departure not found');
        await env.DB.prepare(`UPDATE kmc_departures SET trip_id=?, code=?, depart_date=?, return_date=?, coordinator=?, status=?, capacity=?, notes=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`)
          .bind(row.trip_id,row.code,row.depart_date,row.return_date,row.coordinator,row.status,row.capacity,row.notes,nowIso(),by,cid,old.id).run();
        await audit(env,cid,'departure',old.id,'update',diff(old,row,Object.keys(row)),by);
        return json({ok:true, id:old.id});
      }
      const r=await env.DB.prepare(`INSERT INTO kmc_departures (client_id, trip_id, code, depart_date, return_date, coordinator, status, capacity, notes, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(cid,row.trip_id,row.code,row.depart_date,row.return_date,row.coordinator,row.status,row.capacity,row.notes,nowIso(),by,nowIso(),by).run();
      const id=r.meta.last_row_id; await audit(env,cid,'departure',id,'create',{code,depart_date:row.depart_date},by);
      return json({ok:true, id});
    }

    if(path==='/passengers'&&method==='POST'){
      need('passengers');
      const dep=await env.DB.prepare(`SELECT id FROM kmc_departures WHERE client_id=? AND id=?`).bind(cid,Number(body.departure_id)).first();
      if(!dep) throw err(400,'Choose the departure batch for this passenger.');
      const name=clip(body.name,120); if(!name) throw err(400,'Give the passenger name.');
      const cost=Number(body.package_cost);
      if(!isFinite(cost)||cost<0||String(body.package_cost??'').trim()==='') throw err(400,'Package cost must be a number, 0 or more.');
      const row={departure_id:dep.id, name, phone:clip(body.phone,30), email:clip(body.email,120), plan:clip(body.plan,60), package_cost:m2(cost), notes:text(body.notes), lead_id:Number(body.lead_id)||null};
      // Adult, child or infant (kmc-groups.js). Not sent = not changed.
      const setType=id=>env.DB.prepare(`INSERT INTO kmc_pax_types (passenger_id, client_id, type) VALUES (?,?,?) ON CONFLICT(passenger_id) DO UPDATE SET type=excluded.type`).bind(id,cid,pax_type).run();
      let pax_type=kmcPaxType(body.pax_type); const room=kmcRoom(body.room);
      if(body.id){
        const old=await env.DB.prepare(`SELECT p.*, COALESCE(t.type,'adult') AS pax_type, COALESCE(o.room,'') AS room FROM kmc_passengers p LEFT JOIN kmc_pax_types t ON t.passenger_id=p.id LEFT JOIN kmc_pax_rooms o ON o.passenger_id=p.id WHERE p.client_id=? AND p.id=?`).bind(cid,Number(body.id)).first();
        if(!old) throw err(404,'Passenger not found');
        if(old.status==='deleted') throw err(404,'Passenger not found');
        if(old.status==='cancelled') throw err(400,'This booking is cancelled.');
        const member=await env.DB.prepare(`SELECT group_id FROM kmc_group_members WHERE passenger_id=?`).bind(old.id).first();
        if(row.departure_id!==old.departure_id){ if(member) throw err(400,'This passenger is in a group. Move the whole group from its Edit button.'); await kmcSeats(env,cid,row.departure_id,1,body); }
        if(member&&row.name!==old.name) await env.DB.prepare(`UPDATE kmc_group_members SET named=1 WHERE passenger_id=?`).bind(old.id).run();
        await env.DB.prepare(`UPDATE kmc_passengers SET departure_id=?, name=?, phone=?, email=?, plan=?, package_cost=?, notes=?, lead_id=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`)
          .bind(row.departure_id,row.name,row.phone,row.email,row.plan,row.package_cost,row.notes,row.lead_id,nowIso(),by,cid,old.id).run();
        if(body.pax_type==null) pax_type=old.pax_type; if(pax_type!==old.pax_type) await setType(old.id);
        for(const s of kmcRoomSet(env,cid,[old.id],room)) await s.run();
        await audit(env,cid,'passenger',old.id,'update',diff(old,{...row,pax_type,room:room??old.room},[...Object.keys(row),'pax_type','room']),by);
        await kmcTravellerRename(env,cid,old.id,row.name);
        return json({ok:true, id:old.id, booking_no:old.booking_no});
      }
      await kmcSeats(env,cid,row.departure_id,1,body);
      const booking_no=await nextNo(env,cid,'booking',settings.booking_prefix);
      const r=await env.DB.prepare(`INSERT INTO kmc_passengers (client_id, booking_no, departure_id, name, phone, email, plan, package_cost, notes, lead_id, status, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?)`)
        .bind(cid,booking_no,row.departure_id,row.name,row.phone,row.email,row.plan,row.package_cost,row.notes,row.lead_id,nowIso(),by,nowIso(),by).run();
      const id=r.meta.last_row_id; if(pax_type!=='adult') await setType(id);
      if(room) for(const s of kmcRoomSet(env,cid,[id],room)) await s.run();
      await audit(env,cid,'passenger',id,'create',{booking_no,name,package_cost:row.package_cost,...(pax_type==='adult'?{}:{pax_type}),...(room?{room}:{})},by);
      return json({ok:true, id, booking_no, traveller_no:await kmcPassengerTraveller(env,cid,{...row,id})});
    }
    if(path==='/passengers/cancel'&&method==='POST'){
      need('cancel_passenger');
      const reason=clip(body.reason,300); if(!reason) throw err(400,'Give a reason for cancelling.');
      const p=await env.DB.prepare(`SELECT * FROM kmc_passengers WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!p||p.status==='deleted') throw err(404,'Passenger not found');
      if(p.status==='cancelled') return json({ok:true});
      const all=await loadAll(env,cid);
      const out=await kmcCancelPassenger(env,cid,all.passengers.find(x=>x.id===p.id),all,kmcMoney(all,settings.instalments),{reason,charge:body.charge||0,by});
      await audit(env,cid,'passenger',p.id,'cancel',{reason,...(out.paid?out:{})},by);
      return json({ok:true,...out});
    }

    // Added by mistake: it leaves every list, total and report. The row stays in the database (with its
    // change history) so booking and receipt numbers are never used twice. Money must be reversed first.
    if(path==='/passengers/delete'&&method==='POST'){
      need('cancel_passenger');
      const p=await env.DB.prepare(`SELECT * FROM kmc_passengers WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!p||p.status==='deleted') throw err(404,'Passenger not found');
      const now=nowIso();
      if(await env.DB.prepare(`SELECT 1 AS y FROM kmc_groups g WHERE g.client_id=?1 AND g.leader_id=?2 AND EXISTS (SELECT 1 FROM kmc_group_members m JOIN kmc_passengers q ON q.id=m.passenger_id WHERE m.group_id=g.id AND q.id<>?2 AND q.status<>'deleted')`).bind(cid,p.id).first())
        throw err(409,'This is the group leader. Choose another leader first (Edit on the group booking).');
      // One statement, so a payment recorded at the same moment can't end up on a deleted passenger.
      const r=await env.DB.prepare(`UPDATE kmc_passengers SET status='deleted', cancel_reason=?, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND NOT EXISTS (SELECT 1 FROM kmc_payments x WHERE x.client_id=? AND x.passenger_id=? AND x.status<>'reversed') AND NOT EXISTS (SELECT 1 FROM kmc_moves v WHERE v.client_id=? AND v.status='active' AND (v.from_passenger=? OR v.to_passenger=?))`)
        .bind(clip(body.reason,300),now,by,cid,p.id,cid,p.id,cid,p.id,p.id).run();
      if(!r.meta.changes) throw err(409,'This passenger has payments. Reverse them first, or use Cancel booking, which keeps the payment history.');
      await audit(env,cid,'passenger',p.id,'delete',{booking_no:p.booking_no,name:p.name,phone:p.phone,package_cost:p.package_cost,reason:clip(body.reason,300)},by);
      return json({ok:true});
    }
    if(path==='/payments'&&method==='POST'){
      need('record');
      // For the whole group: one payment, kept under the leader, shared between the passengers when it is read.
      const g=body.group_id?await env.DB.prepare(`SELECT id, group_no, leader_id FROM kmc_groups WHERE client_id=? AND id=?`).bind(cid,Number(body.group_id)).first():null;
      if(body.group_id&&!g) throw err(400,'Choose the group booking.');
      const p=await env.DB.prepare(`SELECT * FROM kmc_passengers WHERE client_id=? AND id=?`).bind(cid,g?g.leader_id:Number(body.passenger_id)).first();
      if(!p||p.status==='deleted') throw err(400,'Choose the passenger.');
      if(g&&!await env.DB.prepare(`SELECT 1 AS y FROM kmc_group_members m JOIN kmc_passengers q ON q.id=m.passenger_id WHERE m.group_id=? AND q.status='active' LIMIT 1`).bind(g.id).first()) throw err(400,'Everyone in this group has cancelled — no payments can be added.');
      if(!g&&p.status==='cancelled') throw err(400,'This booking is cancelled — no payments can be added.');
      const room=kmcRoom(body.room), {amount,method_,reference,ref_key}=await checkPayment(env,cid,settings,p,body,null,g?.id);
      const verify=!!body.verify&&can.verify;
      const receipt_no=verify?await nextNo(env,cid,'receipt',settings.receipt_prefix):null;
      const t=nowIso();
      const ins=env.DB.prepare(`INSERT INTO kmc_payments (client_id, passenger_id, instalment, amount, paid_on, method, reference, ref_key, received_by, notes, status, receipt_no, verified_by, verified_at, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(cid,p.id,body.instalment,m2(amount),body.paid_on,method_,reference,ref_key||null,clip(body.received_by,80)||by,text(body.notes,500),verify?'verified':'pending',receipt_no,verify?by:null,verify?t:null,t,by);
      const [r]=await env.DB.batch([ins,...(g?[env.DB.prepare(`INSERT INTO kmc_group_payments (payment_id, client_id, group_id) VALUES (last_insert_rowid(),?,?)`).bind(cid,g.id),...kmcRoomSetGroup(env,cid,g.group_no,room)]:kmcRoomSet(env,cid,[p.id],room))]);
      const id=r.meta.last_row_id;
      await audit(env,cid,'payment',id,verify?'record_verify':'record',{...(g?{group:g.group_no}:{}), passenger:p.booking_no, instalment:body.instalment, amount:m2(amount), method:method_, reference, receipt_no, ...(room?{room}:{})},by);
      return json({ok:true, id, receipt_no, status:verify?'verified':'pending', ...(verify?{accounts:await post(id)}:{})});
    }
    if(path==='/payments/verify'&&method==='POST'){
      need('verify');
      // One transaction in the bank: everything recorded from it is verified together.
      if(body.split_no){
        const L=((await env.DB.prepare(`SELECT y.id FROM kmc_payments y JOIN kmc_payment_splits s ON s.payment_id=y.id WHERE s.client_id=? AND s.split_no=? AND y.status='pending' ORDER BY y.id`).bind(cid,String(body.split_no)).all()).results)||[];
        if(!L.length) throw err(400,'Nothing of this payment is waiting for verification.');
        const nos=await kmcTake(env,cid,'receipt',settings.receipt_prefix,L.length), t=nowIso();
        const r=await env.DB.batch(L.map((x,i)=>env.DB.prepare(`UPDATE kmc_payments SET status='verified', receipt_no=?, verified_by=?, verified_at=? WHERE client_id=? AND id=? AND status='pending'`).bind(nos[i],by,t,cid,x.id)));
        const done=L.map((x,i)=>({id:x.id,receipt_no:nos[i]})).filter((_,i)=>r[i].meta.changes); if(!done.length) throw err(409,'Someone else changed this payment — refresh.');
        for(const x of done) await audit(env,cid,'payment',x.id,'verify',{receipt_no:x.receipt_no,joint:String(body.split_no)},by);
        return json({ok:true, payments:done, accounts:await postAll(done.map(x=>x.id))});
      }
      const x=await env.DB.prepare(`SELECT * FROM kmc_payments WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!x) throw err(404,'Payment not found');
      if(x.status==='pending'&&await env.DB.prepare(`SELECT 1 AS y FROM kmc_group_payments g WHERE g.payment_id=?1 AND NOT EXISTS (SELECT 1 FROM kmc_group_members m JOIN kmc_passengers q ON q.id=m.passenger_id WHERE m.group_id=g.group_id AND q.status='active')`).bind(x.id).first())
        throw err(400,'Everyone in this group has cancelled. Reverse this payment, or add a passenger first.');
      if(x.status!=='pending') throw err(400,x.status==='verified'?'Already verified.':'This payment was reversed.');
      const receipt_no=await nextNo(env,cid,'receipt',settings.receipt_prefix);
      const r=await env.DB.prepare(`UPDATE kmc_payments SET status='verified', receipt_no=?, verified_by=?, verified_at=? WHERE client_id=? AND id=? AND status='pending'`).bind(receipt_no,by,nowIso(),cid,x.id).run();
      if(!r.meta.changes) throw err(409,'Someone else changed this payment — refresh.');
      await audit(env,cid,'payment',x.id,'verify',{receipt_no},by);
      return json({ok:true, receipt_no, accounts:await post(x.id)});
    }
    if(path==='/payments/reverse'&&method==='POST'){
      need('reverse');
      const reason=clip(body.reason,300); if(!reason) throw err(400,'Give the reason for the reversal.');
      const x=await env.DB.prepare(`SELECT * FROM kmc_payments WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!x) throw err(404,'Payment not found');
      if(x.status==='reversed') return json({ok:true});
      const back=await kmcPaymentUndo(env,cid,x,by,reason);
      await env.DB.batch([env.DB.prepare(`UPDATE kmc_payments SET status='reversed', reversed_by=?, reversed_at=?, reverse_reason=? WHERE client_id=? AND id=?`).bind(by,nowIso(),reason,cid,x.id),...back.list]);
      await audit(env,cid,'payment',x.id,'reverse',{was:x.status, amount:x.amount, receipt_no:x.receipt_no, reason},by);
      return json({ok:true, accounts:await undo(x.id,reason)});
    }
    // A payment waiting for verification is changed in place. A verified one has a receipt out, so it is
    // reversed and entered again under a new receipt number, both or neither.
    if(path==='/payments/correct'&&method==='POST'){
      const x=await env.DB.prepare(`SELECT * FROM kmc_payments WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!x) throw err(404,'Payment not found');
      if(x.status==='reversed') throw err(400,'This payment was reversed. Record a new one.');
      need(x.status==='verified'?'reverse':'record');
      const p=await env.DB.prepare(`SELECT * FROM kmc_passengers WHERE client_id=? AND id=?`).bind(cid,x.passenger_id).first();
      const g=await env.DB.prepare(`SELECT group_id FROM kmc_group_payments WHERE payment_id=?`).bind(x.id).first();
      const v={amount:x.amount,instalment:x.instalment,paid_on:x.paid_on,method:x.method,reference:x.reference,received_by:x.received_by,notes:x.notes,...body};
      const {amount,method_,reference,ref_key}=await checkPayment(env,cid,settings,p,v,x,g?.group_id);
      const next={instalment:v.instalment,amount,paid_on:v.paid_on,method:method_,reference,received_by:clip(v.received_by,80)||by,notes:text(v.notes,500)};
      const ch=diff(x,next,Object.keys(next)); if(!Object.keys(ch).length) throw err(400,'Nothing was changed.');
      const gone=()=>err(409,'Someone else changed this payment — refresh.'), money=['instalment','amount','paid_on','method','reference'].some(k=>ch[k]);
      if(x.status==='pending'||!money){
        const r=await env.DB.prepare(`UPDATE kmc_payments SET instalment=?, amount=?, paid_on=?, method=?, reference=?, ref_key=?, received_by=?, notes=? WHERE client_id=? AND id=? AND status=? AND amount=?`)
          .bind(next.instalment,amount,next.paid_on,method_,reference,ref_key||null,next.received_by,next.notes,cid,x.id,x.status,x.amount).run();
        if(!r.meta.changes) throw gone();
        await audit(env,cid,'payment',x.id,'correct',ch,by);
        return json({ok:true, id:x.id, status:x.status, receipt_no:x.receipt_no});
      }
      const reason=clip(body.reason,300); if(!reason) throw err(400,'Give the reason for the correction.');
      await kmcPaymentUndo(env,cid,x,by,reason,amount);
      const receipt_no=await nextNo(env,cid,'receipt',settings.receipt_prefix), t=nowIso(), why=`Corrected, see ${receipt_no}: ${reason}`;
      const [a,b]=await env.DB.batch([
        env.DB.prepare(`UPDATE kmc_payments SET status='reversed', reversed_by=?, reversed_at=?, reverse_reason=? WHERE client_id=? AND id=? AND status='verified'`).bind(by,t,why,cid,x.id),
        env.DB.prepare(`INSERT INTO kmc_payments (client_id, passenger_id, instalment, amount, paid_on, method, reference, ref_key, received_by, notes, status, receipt_no, verified_by, verified_at, created_at, created_by)
          SELECT ?,?,?,?,?,?,?,?,?,?,'verified',?,?,?,?,? WHERE EXISTS (SELECT 1 FROM kmc_payments WHERE client_id=? AND id=? AND reverse_reason=?)`)
          .bind(cid,p.id,next.instalment,amount,next.paid_on,method_,reference,ref_key||null,next.received_by,next.notes,receipt_no,by,t,t,by,cid,x.id,why),
        kmcSplitMove(env,cid,x.id,receipt_no),
        // A group payment stays the group's, and what cancelled passengers took from it moves along.
        ...(g?[env.DB.prepare(`INSERT INTO kmc_group_payments (payment_id, client_id, group_id) SELECT id, client_id, ? FROM kmc_payments WHERE client_id=? AND receipt_no=?`).bind(g.group_id,cid,receipt_no),
          env.DB.prepare(`UPDATE kmc_moves SET payment_id=(SELECT id FROM kmc_payments WHERE client_id=?1 AND receipt_no=?2) WHERE client_id=?1 AND payment_id=?3 AND kind='share' AND status='active' AND EXISTS (SELECT 1 FROM kmc_payments WHERE client_id=?1 AND receipt_no=?2)`).bind(cid,receipt_no,x.id)]:[])]);
      if(!a.meta.changes||!b.meta.changes) throw gone();
      const id=b.meta.last_row_id;
      await audit(env,cid,'payment',x.id,'reverse',{was:'verified', amount:x.amount, receipt_no:x.receipt_no, reason:why},by);
      await audit(env,cid,'payment',id,'correct',{...ch, replaces:x.receipt_no, receipt_no, reason},by);
      const u=await undo(x.id,why), acc=u.ok||['none','off'].includes(u.reason)?await post(id):u;
      return json({ok:true, id, status:'verified', receipt_no, replaced:x.receipt_no, accounts:acc});
    }

    if(path==='/expenses'&&method==='POST'){
      need('expenses');
      const dep=await env.DB.prepare(`SELECT id FROM kmc_departures WHERE client_id=? AND id=?`).bind(cid,Number(body.departure_id)).first();
      if(!dep) throw err(400,'Choose the departure batch for this expense.');
      const amount=Number(body.amount);
      if(!isFinite(amount)||amount<=0) throw err(400,'Amount must be a number above 0.');
      if(!isDay(body.spent_on)) throw err(400,'Give the expense date.');
      const row={departure_id:dep.id, spent_on:body.spent_on, category:clip(body.category,60)||'Miscellaneous', amount:m2(amount), vendor:clip(body.vendor,120), bill_no:clip(body.bill_no,60), remarks:text(body.remarks,500)};
      if(body.id){
        const old=await env.DB.prepare(`SELECT * FROM kmc_expenses WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
        if(!old) throw err(404,'Expense not found');
        if(old.status==='reversed') throw err(400,'This expense was reversed.');
        await env.DB.prepare(`UPDATE kmc_expenses SET departure_id=?, spent_on=?, category=?, amount=?, vendor=?, bill_no=?, remarks=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`)
          .bind(row.departure_id,row.spent_on,row.category,row.amount,row.vendor,row.bill_no,row.remarks,nowIso(),by,cid,old.id).run();
        await audit(env,cid,'expense',old.id,'update',diff(old,row,Object.keys(row)),by);
        return json({ok:true, id:old.id});
      }
      if(row.bill_no){
        const dup=await env.DB.prepare(`SELECT id FROM kmc_expenses WHERE client_id=? AND departure_id=? AND bill_no=? AND status<>'reversed'`).bind(cid,dep.id,row.bill_no).first();
        if(dup&&!body.confirm_duplicate) throw err(409,`Bill ${row.bill_no} is already entered for this batch. Save again only if it is a different bill.`,'possible_duplicate');
      }
      const r=await env.DB.prepare(`INSERT INTO kmc_expenses (client_id, departure_id, spent_on, category, amount, vendor, bill_no, remarks, status, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,'active',?,?,?,?)`)
        .bind(cid,row.departure_id,row.spent_on,row.category,row.amount,row.vendor,row.bill_no,row.remarks,nowIso(),by,nowIso(),by).run();
      const id=r.meta.last_row_id; await audit(env,cid,'expense',id,'create',row,by);
      return json({ok:true, id});
    }
    if(path==='/expenses/reverse'&&method==='POST'){
      need('reverse');
      const reason=clip(body.reason,300); if(!reason) throw err(400,'Give the reason for the reversal.');
      const x=await env.DB.prepare(`SELECT * FROM kmc_expenses WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
      if(!x) throw err(404,'Expense not found');
      if(x.status==='reversed') return json({ok:true});
      await env.DB.prepare(`UPDATE kmc_expenses SET status='reversed', reversed_by=?, reversed_at=?, reverse_reason=? WHERE client_id=? AND id=?`).bind(by,nowIso(),reason,cid,x.id).run();
      await audit(env,cid,'expense',x.id,'reverse',{amount:x.amount, reason},by);
      return json({ok:true});
    }

    if(path==='/receipt'&&method==='GET'){
      need('record');
      return json(await loadReceipt(env,cid,Number(url.searchParams.get('id')),settings));
    }
    // The receipt as a PDF on WhatsApp, with a personal message. `resend` = the attempt shown to the person.
    if(path==='/receipt/send'&&method==='POST'){
      need('record');
      if(!crm) throw err(500,'Sending is not available here.');
      const d=await loadReceipt(env,cid,Number(body.id),settings), r=d.receipt, p=r.passenger;
      const lead=await kmcRecipient(env,cid,crm,{lead_id:p.lead_id,phone:p.phone,name:p.name}), phone=String(lead.Phone||'');
      const cur=settings.currency==='INR'?'₹':settings.currency+' ', money=n=>cur+Number(n||0).toLocaleString('en-IN');
      const message=text(body.message,900)||`Hello ${p.name.split(' ')[0]}, thank you! We have received ${money(r.amount)}. Your receipt ${r.receipt_no} is attached.`;
      const out=await kmcSendPdf(env,c,payload,crm,{lead,kind:'receipt',doc_key:r.receipt_no,title:`Receipt ${r.receipt_no}`,message,name:`Receipt-${r.receipt_no}.pdf`,build:()=>kmcReceiptPdf(d),
        template:{name:p.name,receipt_no:r.receipt_no,amount:money(r.amount),balance:money(r.balance)},traveller_no:r.traveller_no,by,resend:body.resend,origin:url.origin});
      if(out.status===200) await audit(env,cid,'payment',Number(body.id),'receipt sent',{receipt_no:r.receipt_no,to:phone,via:out.body.via},by);
      return json(out.body,out.status);
    }

    if(crm&&path==='/itinerary/send'&&method==='POST'){
      const r=await kmcItinerarySend({env,c,cid,payload,body,by,crm,audit,url});
      return json(r.body,r.status);
    }
    if(crm&&path.startsWith('/quote/')){
      const r=await kmcQuoteRoute({env,c,cid,payload,path,method,body,by,crm,settings,nextNo,audit,url});
      if(r) return r instanceof Response?r:json(r.body,r.status);
    }

    if(path==='/audit'&&method==='GET'){
      need('audit');
      const ent=clip(url.searchParams.get('entity'),20), id=Number(url.searchParams.get('id'))||0, lim=Math.min(500,Math.max(1,Number(url.searchParams.get('limit'))||200));
      const where=['client_id=?'], args=[cid];
      if(ent){ where.push('entity=?'); args.push(ent); }
      if(id){ where.push('entity_id=?'); args.push(id); }
      const rows=(await env.DB.prepare(`SELECT * FROM kmc_audit WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${lim}`).bind(...args).all()).results||[];
      return json({audit:rows});
    }

    if(path==='/export'&&method==='GET'){
      need('export');
      const all=await loadAll(env,cid);
      const aud=(await env.DB.prepare(`SELECT * FROM kmc_audit WHERE client_id=? ORDER BY id`).bind(cid).all()).results||[];
      await audit(env,cid,'export',null,'backup',{trips:all.trips.length, passengers:all.passengers.length, payments:all.payments.length},by);
      return json({exported_at:nowIso(), client_id:cid, settings, ...all, audit:aud});
    }

    return json({error:'Not found'},404);
  }catch(e){
    if(e.status) return json({error:e.message, code:e.code},e.status);
    console.error('kmc',e);
    return json({error:'Something went wrong: '+(e.message||e)},500);
  }
}
