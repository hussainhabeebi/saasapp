/* ── 🕌 Umrah & Visa Ops — storage and routes (D1 uo_* tables; pure rules in umrah-ops.js) ─────────
   Wired from worker.js: any /umrah-ops/* request → handleUmrahOps(request, env, deps), where deps
   are worker.js's own requireSession / getClientById / ensureClientColumns / patchClientFields /
   json, so this file holds no auth or NocoDB code of its own.

   GET  /umrah-ops/settings                     → {available, enabled, role, can, config, …}
   PUT  /umrah-ops/settings {enabled, config}   owner / admin / general manager (activation)
   — everything below needs the module on (Travel Agency on + umrah_ops_enabled) —
   GET  /umrah-ops/overview?from=&to=&package=  departures with per-bus seat stats + queues
   POST|PATCH|DELETE /umrah-ops/departures      POST|PATCH|DELETE /umrah-ops/buses
   GET  /umrah-ops/departure?id=                one departure, its buses, bookings, travellers
   GET  /umrah-ops/booking?id=                  POST|PATCH /umrah-ops/bookings
   POST /umrah-ops/bookings/action {id, action: confirm|hold|waitlist|cancel|transfer|readiness}
   POST /umrah-ops/bookings/import {departure_id, bus_id, groups:[…]}
   POST /umrah-ops/bookings/remind {id, channel}  logs a balance reminder sent by staff
   POST /umrah-ops/bookings/family {ids, name} | {id, unlink:true}
        Links separate bookings on one trip as a family group (money stays per booking).
   POST /umrah-ops/passports/check {passports, departure_id}  → bookings on current / upcoming trips
   POST /umrah-ops/departures/close {id, action:'check'|'close'|'reopen', note, force}
        A closed trip (after return) is read-only: no booking, payment or refund changes until a
        manager reopens it. Closing stores the final figures on the departure.
   GET  /umrah-ops/travellers/search?q=         GET /umrah-ops/travellers/pick?src=&id=
   GET  /umrah-ops/visas?queue=active|closed|all&q=   POST|PATCH /umrah-ops/visas
   POST /umrah-ops/visas/status | /visas/delivery | /visas/resubmit
   PUT|GET /umrah-ops/visas/file?id=            visa PDF / image in R2 (UMRAH_DOCS binding)
   GET  /umrah-ops/payments?target_type=&target_id= | ?from=&to=   POST /umrah-ops/payments
   POST /umrah-ops/payments/reverse {id, reason}
   GET  /umrah-ops/refunds   POST /umrah-ops/refunds   POST /umrah-ops/refunds/action
   GET  /umrah-ops/export?departure_id=&bus_id=&kind=   {title, columns, rows}
   GET  /umrah-ops/audit?entity=&id=

   Overbooking: a booking only takes seats through one conditional SQL statement (INSERT … SELECT …
   WHERE seats fit, or UPDATE … WHERE seats fit). D1 runs writes one at a time, so of two staff
   taking the last seat at the same moment exactly one statement changes a row; the other gets
   "full" and can put the booking on the waiting list. Travellers are written in the same batch
   (one transaction), guarded by the booking's rev, and a unique index stops one passport being
   booked twice on the same departure. Nothing financial is ever deleted: receipts are reversed,
   bookings are cancelled. ── */
import {
  uoOn,uoAvailable,uoConfig,uoCurrency,uoRoleFor,uoCan,uoCanMap,uoCanActivate,uoSettingsPatch,UO_ROLE_LABELS,UO_ROLES,
  uoCleanDeparture,uoCleanBus,uoBusStats,uoBusTarget,UO_COST_FIELDS,
  uoCleanPassengers,uoCleanBookingHead,uoBookingPrice,
  uoCleanPayment,uoPaymentSummary,uoRefundCalc,UO_REFUND_FLOW,
  uoCleanVisa,uoVisaTransition,UO_VISA_TS,UO_DELIVERY_STATUSES,uoCanRelease,
  uoBookingReadiness,uoTripSheet,UO_EXPORT_KINDS,uoMoney,uoDay,uoPassportKey,uoPhoneKey,uoAmountInWords,
} from './umrah-ops.js';
import {ufOn,ufCanMap,ufAgentRate} from './umrah-finance.js';
import {handleUmrahFinance,ufPrepareAgentSale,ufAgent,ufInvoicedMap} from './umrah-finance-routes.js';
import {upOn} from './umrah-pro.js';
import {handleUmrahPro,upOnEvent} from './umrah-pro-routes.js';
import {handleUmrahPlus,handleUmrahPublic} from './umrah-plus-routes.js';
import {uoTravellersFromBooking,uoTravellersFromVisa} from './umrah-travellers.js';
import {plusGuardianIssues,plusDocsMissing} from './umrah-plus.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const nowIso=()=>new Date().toISOString();
const todayIso=()=>new Date().toISOString().slice(0,10);
const pad=(n,w=6)=>String(n).padStart(w,'0');
export const UO_FILE_MAX_BYTES=5*1024*1024;
const FILE_TYPES={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'};

const _ensured=new WeakSet();
export async function uoEnsureSchema(env){
  if(_ensured.has(env.DB)) return;
  const T='TEXT NOT NULL DEFAULT \'\'';
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_departures (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, code ${T}, package ${T}, depart_date ${T}, return_date ${T}, status TEXT NOT NULL DEFAULT 'open', data_json TEXT NOT NULL DEFAULT '{}', created_by ${T}, created_at TEXT NOT NULL, updated_by ${T}, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_dep_client ON uo_departures(client_id, depart_date)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_buses (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, departure_id INTEGER NOT NULL, label ${T}, bus_type TEXT NOT NULL DEFAULT 'standard', capacity INTEGER NOT NULL DEFAULT 45, allocated INTEGER NOT NULL DEFAULT 45, data_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_bus_dep ON uo_buses(client_id, departure_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, ref TEXT NOT NULL, departure_id INTEGER NOT NULL, bus_id INTEGER NOT NULL, status TEXT NOT NULL, hold_expires_at ${T}, seats INTEGER NOT NULL DEFAULT 0, pax INTEGER NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 1, data_json TEXT NOT NULL DEFAULT '{}', ready_confirmed_at ${T}, ready_confirmed_by ${T}, created_by ${T}, created_at TEXT NOT NULL, updated_by ${T}, updated_at TEXT NOT NULL, UNIQUE(client_id, ref))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_bk_bus ON uo_bookings(client_id, bus_id, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_bk_dep ON uo_bookings(client_id, departure_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_passengers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_id INTEGER NOT NULL, departure_id INTEGER NOT NULL, seq INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', full_name ${T}, passport_no ${T}, phone_key ${T}, data_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_px_booking ON uo_passengers(client_id, booking_id)`),
    env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS uq_uo_px_passport ON uo_passengers(client_id, departure_id, passport_no) WHERE status='active' AND passport_no<>''`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_visas (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, ref TEXT NOT NULL, booking_id INTEGER, passenger_id INTEGER, attempt_of INTEGER, visa_status TEXT NOT NULL DEFAULT 'pending', delivery_status TEXT NOT NULL DEFAULT 'not_sent', full_name ${T}, passport_no ${T}, total REAL NOT NULL DEFAULT 0, data_json TEXT NOT NULL DEFAULT '{}', file_key ${T}, created_by ${T}, created_at TEXT NOT NULL, updated_by ${T}, updated_at TEXT NOT NULL, UNIQUE(client_id, ref))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_visa_status ON uo_visas(client_id, visa_status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_visa_px ON uo_visas(client_id, passenger_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, receipt_no TEXT NOT NULL, kind TEXT NOT NULL, target_type TEXT NOT NULL, target_id INTEGER NOT NULL, amount REAL NOT NULL, method ${T}, paid_on ${T}, data_json TEXT NOT NULL DEFAULT '{}', reverses_id INTEGER, reversed_at ${T}, reversed_by ${T}, created_by ${T}, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_pay_target ON uo_payments(client_id, target_type, target_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_pay_date ON uo_payments(client_id, paid_on)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_refunds (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, target_type TEXT NOT NULL, target_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'requested', original REAL NOT NULL DEFAULT 0, deduction REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0, data_json TEXT NOT NULL DEFAULT '{}', payment_id INTEGER, created_by ${T}, created_at TEXT NOT NULL, updated_by ${T}, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_refund_status ON uo_refunds(client_id, status)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_counters (client_id INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(client_id, kind))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, entity TEXT NOT NULL, entity_id INTEGER, action TEXT NOT NULL, detail ${T}, by ${T}, at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_uo_audit_entity ON uo_audit(client_id, entity, entity_id)`),
  ]);
  _ensured.add(env.DB);
}

// Next number(s) in a per-account series; reserves `k` at once and returns the last one.
async function nextNo(env,cid,kind,k=1){
  const r=await env.DB.prepare(`INSERT INTO uo_counters (client_id, kind, n) VALUES (?,?,?) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+? RETURNING n`).bind(cid,kind,k,k).first();
  return Number(r?.n)||k;
}
const PREFIX={booking:'UB',visa:'UV',receipt:'RC',refund:'RF',reversal:'RV'};
const refOf=(kind,n)=>`${PREFIX[kind]}-${pad(n)}`;
function auditStmt(env,cid,entity,id,action,detail,by){
  return env.DB.prepare(`INSERT INTO uo_audit (client_id, entity, entity_id, action, detail, by, at) VALUES (?,?,?,?,?,?,?)`)
    .bind(cid,entity,id==null?null:Number(id),action,String(detail||'').slice(0,500),String(by||''),nowIso());
}
async function audit(env,cid,entity,id,action,detail,by){ await auditStmt(env,cid,entity,id,action,detail,by).run().catch(()=>{}); }

/* ── row → object ── */
const rowDep=r=>r&&({...J(r.data_json,{}), id:r.id, code:r.code, package:r.package, depart_date:r.depart_date, return_date:r.return_date, status:r.status, updated_at:r.updated_at, updated_by:r.updated_by});
const rowBus=r=>r&&({...J(r.data_json,{}), id:r.id, departure_id:r.departure_id, label:r.label, bus_type:r.bus_type, capacity:r.capacity, allocated:r.allocated});
const rowBooking=r=>r&&({...J(r.data_json,{}), id:r.id, ref:r.ref, departure_id:r.departure_id, bus_id:r.bus_id, status:r.status, hold_expires_at:r.hold_expires_at, seats:r.seats, pax:r.pax, total:r.total, rev:r.rev, ready_confirmed_at:r.ready_confirmed_at, ready_confirmed_by:r.ready_confirmed_by, created_at:r.created_at, created_by:r.created_by, updated_at:r.updated_at, updated_by:r.updated_by});
const rowPax=r=>r&&({...J(r.data_json,{}), id:r.id, booking_id:r.booking_id, departure_id:r.departure_id, seq:r.seq, status:r.status, full_name:r.full_name, passport_no:r.passport_no});
const rowVisa=r=>r&&({...J(r.data_json,{}), id:r.id, ref:r.ref, booking_id:r.booking_id, passenger_id:r.passenger_id, attempt_of:r.attempt_of, visa_status:r.visa_status, delivery_status:r.delivery_status, full_name:r.full_name, passport_no:r.passport_no, total:r.total, has_file:!!r.file_key, created_at:r.created_at, updated_at:r.updated_at, updated_by:r.updated_by});
const rowPay=r=>r&&({...J(r.data_json,{}), id:r.id, receipt_no:r.receipt_no, kind:r.kind, target_type:r.target_type, target_id:r.target_id, amount:r.amount, method:r.method, paid_on:r.paid_on, reverses_id:r.reverses_id, reversed_at:r.reversed_at, reversed_by:r.reversed_by, created_by:r.created_by, created_at:r.created_at});
const rowRefund=r=>r&&({...J(r.data_json,{}), id:r.id, target_type:r.target_type, target_id:r.target_id, status:r.status, original:r.original, deduction:r.deduction, amount:r.amount, payment_id:r.payment_id, created_by:r.created_by, created_at:r.created_at, updated_by:r.updated_by, updated_at:r.updated_at});

// Strip cost / profit for roles that may not see them.
function hideCosts(o,role){
  if(!o||uoCan(role,'view_costs')) return o;
  const c={...o};
  for(const k of UO_COST_FIELDS) delete c[k];
  delete c.cost; delete c.profit; delete c.supplier_refund_expected;
  if(c.rates) c.rates=hideCosts(c.rates,role);
  if(c.final){ c.final={...c.final}; delete c.final.cost; delete c.final.profit; }
  return c;
}

/* ── loaders ── */
const PX_PAY_SQL=`SELECT * FROM uo_payments WHERE client_id=? AND target_type=? AND target_id=? ORDER BY id`;
async function payFor(env,cid,type,id){ const {results}=await env.DB.prepare(PX_PAY_SQL).bind(cid,type,Number(id)).all(); return (results||[]).map(rowPay); }
async function expireHolds(env,cid){
  await env.DB.prepare(`UPDATE uo_bookings SET status='expired', updated_at=? WHERE client_id=? AND status='hold' AND hold_expires_at<>'' AND hold_expires_at<=?`).bind(nowIso(),cid,nowIso()).run().catch(()=>{});
}
async function loadDepartureBundle(env,cid,depId){
  const dep=rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(Number(depId)||0,cid).first());
  if(!dep) return null;
  const [b,k,p,v,pay]=await Promise.all([
    env.DB.prepare(`SELECT * FROM uo_buses WHERE client_id=? AND departure_id=? ORDER BY id`).bind(cid,dep.id).all(),
    env.DB.prepare(`SELECT * FROM uo_bookings WHERE client_id=? AND departure_id=? ORDER BY id`).bind(cid,dep.id).all(),
    env.DB.prepare(`SELECT * FROM uo_passengers WHERE client_id=? AND departure_id=? ORDER BY booking_id, seq`).bind(cid,dep.id).all(),
    env.DB.prepare(`SELECT v.* FROM uo_visas v JOIN uo_bookings b ON b.id=v.booking_id WHERE v.client_id=? AND b.departure_id=? ORDER BY v.id`).bind(cid,dep.id).all(),
    env.DB.prepare(`SELECT p.* FROM uo_payments p JOIN uo_bookings b ON p.target_type='booking' AND p.target_id=b.id WHERE p.client_id=? AND b.client_id=? AND b.departure_id=? ORDER BY p.id`).bind(cid,cid,dep.id).all(),
  ]);
  const buses=(b.results||[]).map(rowBus), bookings=(k.results||[]).map(rowBooking), passengers=(p.results||[]).map(rowPax), visas=(v.results||[]).map(rowVisa);
  const pays=(pay.results||[]).map(rowPay);
  const payBy=new Map(bookings.map(bk=>[Number(bk.id),uoPaymentSummary(bk.total,pays.filter(x=>Number(x.target_id)===Number(bk.id)))]));
  return {departure:dep,buses,bookings,passengers,visas,payBy};
}
// 🔒 Closed trip guard: {error,status} when the departure (or the booking's departure) is closed.
async function closedTrip(env,cid,{departureId,bookingId}){
  let depId=Number(departureId)||0;
  if(!depId&&bookingId) depId=Number((await env.DB.prepare(`SELECT departure_id FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(bookingId)||0,cid).first())?.departure_id)||0;
  if(!depId) return null;
  const d=await env.DB.prepare(`SELECT data_json FROM uo_departures WHERE id=? AND client_id=?`).bind(depId,cid).first();
  return J(d?.data_json,{}).closed_at?{error:'This trip is closed — a manager must reopen it before anything changes.',status:423}:null;
}
// Visa payment: a visa sold inside a booking is paid through that booking (one sale, not two).
async function visaPay(env,cid,v){
  if(v.booking_id){
    const b=await env.DB.prepare(`SELECT total FROM uo_bookings WHERE id=? AND client_id=?`).bind(v.booking_id,cid).first();
    return {...uoPaymentSummary(b?.total||0,await payFor(env,cid,'booking',v.booking_id)), via_booking:true};
  }
  return uoPaymentSummary(v.total,await payFor(env,cid,'visa',v.id));
}

/* ── seat SQL ── */
const USED_SQL=`(SELECT COALESCE(SUM(seats),0) FROM uo_bookings WHERE client_id=? AND bus_id=? AND id<>? AND (status='confirmed' OR (status='hold' AND hold_expires_at>?)))`;
const ALLOC_SQL=`(SELECT allocated FROM uo_buses WHERE id=? AND client_id=?)`;

async function busOf(env,cid,busId,depId){
  const bus=rowBus(await env.DB.prepare(`SELECT * FROM uo_buses WHERE id=? AND client_id=?`).bind(Number(busId)||0,cid).first());
  if(!bus || (depId!=null && Number(bus.departure_id)!==Number(depId))) return null;
  return bus;
}

function paxInsertStmt(env,cid,ref,depId,p,ts){
  const {id,seq,full_name,passport_no,status,...rest}=p;
  return env.DB.prepare(`INSERT INTO uo_passengers (client_id, booking_id, departure_id, seq, status, full_name, passport_no, phone_key, data_json, created_at, updated_at)
    SELECT ?, b.id, ?, ?, 'active', ?, ?, ?, ?, ?, ? FROM uo_bookings b WHERE b.client_id=? AND b.ref=?`)
    .bind(cid,depId,seq,full_name,passport_no,uoPhoneKey(p.phone),JSON.stringify(rest),ts,ts,cid,ref);
}
function visaFromPaxStmt(env,cid,bookingRef,seq,vref,p,dep,by,ts){
  const data={nationality:p.nationality,gender:p.gender,dob:p.dob,passport_expiry:p.passport_expiry,qid:p.qid,qid_expiry:p.qid_expiry,phone:p.phone,
    visa_type:p.visa_type||dep.default_visa_type||'Saudi Umrah', price:p.visa_price!=null?uoMoney(p.visa_price):uoMoney(dep.visa_rate), cost:uoMoney(dep.visa_cost), discount:0, in_package:true, booked_on:todayIso()};
  return env.DB.prepare(`INSERT INTO uo_visas (client_id, ref, booking_id, passenger_id, visa_status, delivery_status, full_name, passport_no, total, data_json, created_by, created_at, updated_by, updated_at)
    SELECT ?, ?, b.id, p.id, 'pending', 'not_sent', ?, ?, 0, ?, ?, ?, ?, ? FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id WHERE b.client_id=? AND b.ref=? AND p.seq=? AND p.status='active'`)
    .bind(cid,vref,p.full_name,p.passport_no,JSON.stringify(data),by,ts,by,ts,cid,bookingRef,seq);
}
const dupMsg=e=>/UNIQUE constraint failed: uo_passengers/i.test(String(e?.message||e))?'One of these passports is already booked on this departure.':null;

// Creates one booking. mode: confirm | hold | waitlist. Returns {booking} or {error,status,full}.
async function createBooking(env,cid,by,role,cfg,body,c={}){
  const dep=rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(Number(body.departure_id)||0,cid).first());
  if(!dep) return {error:'Departure not found',status:404};
  if(['cancelled','completed','departed'].includes(dep.status)) return {error:`This departure is ${dep.status}.`,status:400};
  const bus=await busOf(env,cid,body.bus_id,dep.id);
  if(!bus) return {error:'Choose a bus on this departure.',status:400};
  const px=uoCleanPassengers(body.passengers); if(px.error) return {error:px.error,status:400};
  const hd=uoCleanBookingHead(body); if(hd.error) return {error:hd.error,status:400};
  const head=hd.head;
  if(head.override_total!=null){
    if(!uoCan(role,'price_override')) return {error:'Only a manager can override the price.',status:403};
    if(!head.override_reason) return {error:'Give a reason for the price override.',status:400};
  }
  if(!head.main_name) head.main_name=px.passengers[0].full_name;
  head.staff=head.staff||by;
  const rates={rate_adult:dep.rate_adult||0,rate_child:dep.rate_child||0,rate_infant:dep.rate_infant||0,visa_rate:dep.visa_rate||0,visa_cost:dep.visa_cost||0,cost_per_pax:dep.cost_per_pax||0,hamla_share_per_pax:dep.hamla_share_per_pax||0};
  // 💼 B2B agent (Umrah Finance): the agent's agreed package / visa rates, and the credit limit.
  const ag=await ufPrepareAgentSale(env,cid,c,role,body,{product:dep.package,visaProduct:dep.default_visa_type||'Saudi Umrah'});
  if(ag.error) return ag;
  if(ag.agent){
    if(ag.rate!=null){ rates.rate_adult=ag.rate; if(!rates.rate_child||Number(rates.rate_child)>ag.rate) rates.rate_child=ag.rate; }
    if(ag.vrate!=null) rates.visa_rate=ag.vrate;
    head.agent_id=ag.agent.id; head.b2b_account=ag.agent.name;
  }
  const price=uoBookingPrice(px.passengers,rates,head);
  if(ag.check && body.mode!=='waitlist'){ const cc=await ag.check(price.total); if(cc.error) return cc; if(cc.override) head.credit_override_by=by; }
  const mode=['confirm','hold','waitlist'].includes(body.mode)?body.mode:'confirm';
  const status=mode==='confirm'?'confirmed':mode;
  const ts=nowIso();
  const hold_expires_at=status==='hold'?new Date(Date.now()+cfg.hold_minutes*60000).toISOString():'';
  const ref=refOf('booking',await nextNo(env,cid,'booking'));
  const data={...head, ...price, rates};
  const ins=status==='waitlist'
    ? env.DB.prepare(`INSERT INTO uo_bookings (client_id, ref, departure_id, bus_id, status, hold_expires_at, seats, pax, total, rev, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)`)
      .bind(cid,ref,dep.id,bus.id,status,hold_expires_at,price.seats,price.pax,price.total,JSON.stringify(data),by,ts,by,ts)
    : env.DB.prepare(`INSERT INTO uo_bookings (client_id, ref, departure_id, bus_id, status, hold_expires_at, seats, pax, total, rev, data_json, created_by, created_at, updated_by, updated_at)
        SELECT ?,?,?,?,?,?,?,?,?,1,?,?,?,?,? WHERE ? <= ${ALLOC_SQL} - ${USED_SQL}`)
      .bind(cid,ref,dep.id,bus.id,status,hold_expires_at,price.seats,price.pax,price.total,JSON.stringify(data),by,ts,by,ts, price.seats, bus.id,cid, cid,bus.id,0,ts);
  const needVisa=px.passengers.filter(p=>p.visa_need==='required');
  let vlast=needVisa.length?await nextNo(env,cid,'visa',needVisa.length):0;
  const vrefs=needVisa.map((_,i)=>refOf('visa',vlast-needVisa.length+1+i));
  const stmts=[ins, ...px.passengers.map(p=>paxInsertStmt(env,cid,ref,dep.id,p,ts)),
    ...needVisa.map((p,i)=>visaFromPaxStmt(env,cid,ref,p.seq,vrefs[i],p,dep,by,ts))];
  let res;
  try{ res=await env.DB.batch(stmts); }
  catch(e){ const m=dupMsg(e); if(m) return {error:m,status:409,duplicate:true}; throw e; }
  if(!res[0]?.meta?.changes){
    const st=uoBusStats(bus,(await env.DB.prepare(`SELECT * FROM uo_bookings WHERE client_id=? AND bus_id=?`).bind(cid,bus.id).all()).results||[],ts);
    return {error:`Not enough seats on ${bus.label}: ${st.available} left, ${price.seats} needed. Put it on the waiting list or choose another bus.`,status:409,full:true,available:st.available};
  }
  const row=await env.DB.prepare(`SELECT * FROM uo_bookings WHERE client_id=? AND ref=?`).bind(cid,ref).first();
  await audit(env,cid,'booking',row.id,'created',`${ref} ${status} · ${price.pax} pax · ${price.seats} seats · total ${price.total}${head.override_total!=null?` (override: ${head.override_reason})`:''}`,by);
  return {booking:rowBooking(row)};
}

// Seat-checked status / bus change of one booking. Returns {ok} or {error,status}.
async function seatUpdate(env,cid,bk,{status,bus_id,departure_id,hold_expires_at},by,extra=[]){
  const ts=nowIso(), newRev=bk.rev+1;
  const takesSeats=['confirmed','hold'].includes(status);
  const bus=Number(bus_id||bk.bus_id);
  const cond=takesSeats?` AND ? <= ${ALLOC_SQL} - ${USED_SQL}`:'';
  const args=[status,bus,Number(departure_id||bk.departure_id),hold_expires_at||'',newRev,by,ts,bk.id,cid,bk.rev];
  if(takesSeats) args.push(bk.seats,bus,cid,cid,bus,bk.id,ts);
  const stmt=env.DB.prepare(`UPDATE uo_bookings SET status=?, bus_id=?, departure_id=?, hold_expires_at=?, rev=?, updated_by=?, updated_at=? WHERE id=? AND client_id=? AND rev=?${cond}`).bind(...args);
  let res;
  try{ res=await env.DB.batch([stmt,...extra.map(f=>f(newRev))]); }
  catch(e){ const m=dupMsg(e); if(m) return {error:m,status:409}; throw e; }
  if(!res[0]?.meta?.changes){
    const cur=await env.DB.prepare(`SELECT rev FROM uo_bookings WHERE id=?`).bind(bk.id).first();
    if(Number(cur?.rev)!==Number(bk.rev)) return {error:'Someone else changed this booking — reload and try again.',status:409};
    return {error:'Not enough seats on that bus. Use the waiting list or add a bus.',status:409,full:true};
  }
  return {ok:true};
}
const revGuard=(bookingId)=>`(SELECT rev FROM uo_bookings WHERE id=${Number(bookingId)})`;

async function editBooking(env,cid,by,role,body){
  const bk=rowBooking(await env.DB.prepare(`SELECT * FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
  if(!bk) return {error:'Booking not found',status:404};
  if(['cancelled'].includes(bk.status)) return {error:'This booking is cancelled.',status:400};
  if(body.rev!=null && Number(body.rev)!==Number(bk.rev)) return {error:'Someone else changed this booking — reload and try again.',status:409};
  const prevHead={main_name:bk.main_name,main_phone:bk.main_phone,source:bk.source,staff:bk.staff,b2b_account:bk.b2b_account,notes:bk.notes,special_requests:bk.special_requests,group_type:bk.group_type,lead_id:bk.lead_id,discount:bk.discount||0,surcharge:bk.surcharge||0,override_total:bk.override_total??null,override_reason:bk.override_reason||''};
  const hd=uoCleanBookingHead(body,prevHead).head;
  const changedOverride=(hd.override_total??null)!==(prevHead.override_total??null);
  if(changedOverride && !uoCan(role,'price_override')) return {error:'Only a manager can override the price.',status:403};
  if(hd.override_total!=null && !hd.override_reason) return {error:'Give a reason for the price override.',status:400};
  const {results:cur}=await env.DB.prepare(`SELECT * FROM uo_passengers WHERE client_id=? AND booking_id=? ORDER BY seq`).bind(cid,bk.id).all();
  const existing=(cur||[]).map(rowPax);
  let passengers=existing.filter(p=>p.status==='active');
  let px=null;
  if(Array.isArray(body.passengers)){
    px=uoCleanPassengers(body.passengers); if(px.error) return {error:px.error,status:400};
    const ids=new Set(existing.map(p=>p.id));
    for(const p of px.passengers) if(p.id && !ids.has(p.id)) return {error:'A traveller in this list belongs to another booking.',status:400};
    passengers=px.passengers;
  }
  const price=uoBookingPrice(passengers,bk.rates||{},hd);
  const ts=nowIso(), newRev=bk.rev+1;
  const data={...J((await env.DB.prepare(`SELECT data_json FROM uo_bookings WHERE id=?`).bind(bk.id).first())?.data_json,{}), ...hd, ...price};
  const takesSeats=['confirmed','hold'].includes(bk.status)&&(bk.status!=='hold'||bk.hold_expires_at>ts);
  const cond=takesSeats&&price.seats>bk.seats?` AND ? <= ${ALLOC_SQL} - ${USED_SQL}`:'';
  const args=[price.seats,price.pax,price.total,JSON.stringify(data),newRev,by,ts,bk.id,cid,bk.rev];
  if(cond) args.push(price.seats,bk.bus_id,cid,cid,bk.bus_id,bk.id,ts);
  const stmts=[env.DB.prepare(`UPDATE uo_bookings SET seats=?, pax=?, total=?, data_json=?, rev=?, updated_by=?, updated_at=? WHERE id=? AND client_id=? AND rev=?${cond}`).bind(...args)];
  const G=`${revGuard(bk.id)}=${newRev}`;
  let added=[];
  if(px){
    const keep=new Set(px.passengers.filter(p=>p.id).map(p=>p.id));
    for(const p of existing.filter(p=>p.status==='active'&&!keep.has(p.id))){
      stmts.push(env.DB.prepare(`UPDATE uo_passengers SET status='cancelled', updated_at=? WHERE id=? AND client_id=? AND ${G}`).bind(ts,p.id,cid));
      stmts.push(env.DB.prepare(`UPDATE uo_visas SET visa_status='cancelled', updated_at=?, updated_by=? WHERE client_id=? AND passenger_id=? AND visa_status='pending' AND ${G}`).bind(ts,by,cid,p.id));
    }
    const maxSeq=Math.max(-1,...existing.map(p=>p.seq||0));
    let nextSeq=maxSeq+1;
    for(const p of px.passengers){
      const {id,seq,full_name,passport_no,status,...rest}=p;
      if(id){
        // Documents received and trip-day check-ins are kept by their own routes, not the edit form.
        const prevP=existing.find(x=>x.id===id)||{}, keep={...(prevP.docs?{docs:prevP.docs}:{}),...(prevP.checkins?{checkins:prevP.checkins}:{})};
        stmts.push(env.DB.prepare(`UPDATE uo_passengers SET full_name=?, passport_no=?, phone_key=?, data_json=?, updated_at=? WHERE id=? AND client_id=? AND booking_id=? AND ${G}`)
          .bind(full_name,passport_no,uoPhoneKey(p.phone),JSON.stringify({...rest,...keep}),ts,id,cid,bk.id));
        // Keep the linked visa's applicant details, type and price in step with the traveller.
        const vPrice=p.visa_price!=null?uoMoney(p.visa_price):uoMoney(bk.rates?.visa_rate);
        stmts.push(env.DB.prepare(`UPDATE uo_visas SET full_name=?, passport_no=?, data_json=json_set(data_json,'$.price',?${p.visa_type?",'$.visa_type',?":''}), updated_at=? WHERE client_id=? AND passenger_id=? AND visa_status IN ('pending','submitted','awaiting') AND ${G}`)
          .bind(full_name,passport_no,vPrice,...(p.visa_type?[p.visa_type]:[]),ts,cid,id));
      }else{
        const s=nextSeq++;
        stmts.push(env.DB.prepare(`INSERT INTO uo_passengers (client_id, booking_id, departure_id, seq, status, full_name, passport_no, phone_key, data_json, created_at, updated_at) SELECT ?,?,?,?, 'active', ?,?,?,?,?,? WHERE ${G}`)
          .bind(cid,bk.id,bk.departure_id,s,full_name,passport_no,uoPhoneKey(p.phone),JSON.stringify(rest),ts,ts));
        added.push({...p,seq:s});
      }
    }
  }
  stmts.push(auditStmt(env,cid,'booking',bk.id,'edited',`pax ${bk.pax}→${price.pax} · seats ${bk.seats}→${price.seats} · total ${bk.total}→${price.total}${changedOverride?` · price override (${hd.override_reason||'removed'})`:''}`,by));
  let res;
  try{ res=await env.DB.batch(stmts); }
  catch(e){ const m=dupMsg(e); if(m) return {error:m,status:409}; throw e; }
  if(!res[0]?.meta?.changes){
    const c=await env.DB.prepare(`SELECT rev FROM uo_bookings WHERE id=?`).bind(bk.id).first();
    if(Number(c?.rev)!==Number(bk.rev)) return {error:'Someone else changed this booking — reload and try again.',status:409};
    return {error:'Not enough seats on this bus for the extra travellers.',status:409,full:true};
  }
  await syncBookingVisas(env,cid,bk.id,by);
  return {ok:true};
}
// Every active traveller who needs a visa has one open application linked to them.
async function syncBookingVisas(env,cid,bookingId,by){
  const bk=rowBooking(await env.DB.prepare(`SELECT * FROM uo_bookings WHERE id=? AND client_id=?`).bind(bookingId,cid).first());
  const dep=rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(bk.departure_id,cid).first())||{};
  const {results:ps}=await env.DB.prepare(`SELECT * FROM uo_passengers WHERE client_id=? AND booking_id=? AND status='active'`).bind(cid,bookingId).all();
  const {results:vs}=await env.DB.prepare(`SELECT passenger_id FROM uo_visas WHERE client_id=? AND booking_id=? AND visa_status NOT IN ('rejected','cancelled')`).bind(cid,bookingId).all();
  const has=new Set((vs||[]).map(v=>Number(v.passenger_id)));
  const ts=nowIso();
  for(const r of ps||[]){
    const p=rowPax(r);
    if(p.visa_need==='required' && !has.has(Number(p.id))){
      const vref=refOf('visa',await nextNo(env,cid,'visa'));
      await visaFromPaxStmt(env,cid,bk.ref,p.seq,vref,p,{...dep,visa_rate:bk.rates?.visa_rate,visa_cost:bk.rates?.visa_cost},by,ts).run();
    }else if(p.visa_need!=='required' && has.has(Number(p.id))){
      await env.DB.prepare(`UPDATE uo_visas SET visa_status='cancelled', updated_at=?, updated_by=? WHERE client_id=? AND passenger_id=? AND visa_status='pending'`).bind(ts,by,cid,p.id).run();
    }
  }
}

async function bookingAction(env,cid,by,role,cfg,body,c={}){
  const bk=rowBooking(await env.DB.prepare(`SELECT * FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
  if(!bk) return {error:'Booking not found',status:404};
  const ts=nowIso(), a=body.action;
  if(a==='readiness'){
    if(!uoCan(role,'readiness')) return {error:'Only operations or a manager can confirm travel readiness.',status:403};
    if(body.undo){ await env.DB.prepare(`UPDATE uo_bookings SET ready_confirmed_at='', ready_confirmed_by='', rev=rev+1, updated_at=? WHERE id=?`).bind(ts,bk.id).run(); await audit(env,cid,'booking',bk.id,'readiness_undone','',by); return {ok:true}; }
    const r=await readinessOf(env,cid,bk,c);
    if(!r.ready){
      if(!uoCan(role,'price_override')||!String(body.override_reason||'').trim()) return {error:'Not ready: '+r.issues.slice(0,6).join('; ')+(r.issues.length>6?'…':'')+'. A manager can confirm anyway with a reason.',status:400,issues:r.issues};
    }
    await env.DB.prepare(`UPDATE uo_bookings SET ready_confirmed_at=?, ready_confirmed_by=?, rev=rev+1, updated_at=? WHERE id=?`).bind(ts,by,ts,bk.id).run();
    await audit(env,cid,'booking',bk.id,'ready_confirmed',r.ready?'all checks passed':`override: ${String(body.override_reason).slice(0,200)} · open: ${r.issues.join('; ')}`,by);
    return {ok:true};
  }
  if(bk.status==='cancelled') return {error:'This booking is cancelled.',status:400};
  if(a==='cancel'){
    const reason=String(body.reason||'').trim().slice(0,200);
    if(!reason) return {error:'Give a reason for the cancellation.',status:400};
    const G=n=>`${revGuard(bk.id)}=${n}`;
    const r=await seatUpdate(env,cid,bk,{status:'cancelled'},by,[
      n=>env.DB.prepare(`UPDATE uo_passengers SET status='cancelled', updated_at=? WHERE client_id=? AND booking_id=? AND ${G(n)}`).bind(ts,cid,bk.id),
      n=>env.DB.prepare(`UPDATE uo_visas SET visa_status='cancelled', updated_at=?, updated_by=? WHERE client_id=? AND booking_id=? AND visa_status='pending' AND ${G(n)}`).bind(ts,by,cid,bk.id),
    ]);
    if(r.error) return r;
    await audit(env,cid,'booking',bk.id,'cancelled',reason,by);
    return {ok:true};
  }
  if(a==='confirm'||a==='hold'){
    const status=a==='confirm'?'confirmed':'hold';
    const exp=status==='hold'?new Date(Date.now()+cfg.hold_minutes*60000).toISOString():'';
    const r=await seatUpdate(env,cid,bk,{status,hold_expires_at:exp},by);
    if(r.error) return r;
    await audit(env,cid,'booking',bk.id,status==='hold'?'held':'confirmed',`from ${bk.status}`,by);
    return {ok:true};
  }
  if(a==='waitlist'){
    const r=await seatUpdate(env,cid,bk,{status:'waitlist'},by);
    if(r.error) return r;
    await audit(env,cid,'booking',bk.id,'waitlisted',`from ${bk.status}`,by);
    return {ok:true};
  }
  if(a==='transfer'){
    const bus=await busOf(env,cid,body.bus_id,null);
    if(!bus) return {error:'Choose the bus to move to.',status:400};
    if(Number(bus.id)===Number(bk.bus_id)) return {error:'The booking is already on that bus.',status:400};
    const dep=rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(bus.departure_id,cid).first());
    if(!dep||['cancelled','completed','departed'].includes(dep.status)) return {error:'That departure is not open.',status:400};
    const G=n=>`${revGuard(bk.id)}=${n}`;
    const status=bk.status==='expired'?'waitlist':bk.status;
    const r=await seatUpdate(env,cid,bk,{status,bus_id:bus.id,departure_id:dep.id,hold_expires_at:bk.hold_expires_at},by,[
      n=>env.DB.prepare(`UPDATE uo_passengers SET departure_id=?, updated_at=? WHERE client_id=? AND booking_id=? AND ${G(n)}`).bind(dep.id,ts,cid,bk.id),
    ]);
    if(r.error) return r;
    await audit(env,cid,'booking',bk.id,'transferred',`to ${dep.package} ${dep.depart_date} · ${bus.label}`,by);
    return {ok:true};
  }
  return {error:'Unknown action',status:400};
}
async function readinessOf(env,cid,bk,c={}){
  const dep=rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(bk.departure_id,cid).first());
  const {results:ps}=await env.DB.prepare(`SELECT * FROM uo_passengers WHERE client_id=? AND booking_id=?`).bind(cid,bk.id).all();
  const {results:vs}=await env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND booking_id=? AND visa_status NOT IN ('rejected','cancelled')`).bind(cid,bk.id).all();
  const vmap=new Map((vs||[]).map(r=>{ const v=rowVisa(r); return [Number(v.passenger_id),v]; }));
  const pay=uoPaymentSummary(bk.total,await payFor(env,cid,'booking',bk.id));
  // A B2B agent on credit settles by invoice — an open balance doesn't stop travel.
  const onCredit=bk.agent_id && await creditOk(env,cid,c,bk.agent_id);
  const r=uoBookingReadiness(bk,(ps||[]).map(rowPax),vmap,dep,onCredit?null:pay);
  // Policies (umrah-plus.js): minors need an adult in the booking or its linked family; documents if the setting says so.
  const pc=uoConfig(c).plus, mine=(ps||[]).map(rowPax).filter(p=>p.status!=='cancelled');
  let pool=mine.map(p=>({...p,family_key:bk.family_key||''}));
  if(bk.family_key){ const {results:fam}=await env.DB.prepare(`SELECT p.* FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id WHERE p.client_id=? AND b.departure_id=? AND b.id<>? AND b.status<>'cancelled' AND json_extract(b.data_json,'$.family_key')=?`).bind(cid,bk.departure_id,bk.id,bk.family_key).all();
    pool=pool.concat((fam||[]).map(rowPax).map(p=>({...p,family_key:bk.family_key}))); }
  const g=plusGuardianIssues(pool,pc.guardian_age,dep?.depart_date);
  for(const p of mine){
    const extra=[...(g.has(Number(p.id))?[g.get(Number(p.id))]:[]), ...(pc.docs_block_ready?plusDocsMissing(p,pc.doc_types).map(t=>`${t} not received`):[])];
    if(!extra.length) continue;
    const row=r.passengers.find(x=>Number(x.id)===Number(p.id)); if(row) row.issues.push(...extra);
    r.issues.push(...extra.map(x=>`${p.full_name}: ${x}`)); r.ready=false;
  }
  return r;
}

// Umrah Finance: does this agent buy on credit (visa release / travel without paying first)?
async function creditOk(env,cid,c,agentId){
  if(!agentId || !ufOn(c)) return false;
  const a=await ufAgent(env,cid,agentId).catch(()=>null);
  return !!(a&&a.active&&a.allow_credit);
}
async function bookingAgentId(env,cid,bookingId){
  const r=await env.DB.prepare(`SELECT json_extract(data_json,'$.agent_id') a FROM uo_bookings WHERE id=? AND client_id=?`).bind(bookingId,cid).first();
  return r?.a||null;
}

/* ── the handler ── */
export async function handleUmrahOps(request,env,deps){
  const {requireSession,getClientById,ensureClientColumns,patchClientFields,json}=deps;
  // 🔗 The customer's private trip link: no login, a random token per booking.
  if(new URL(request.url).pathname.startsWith('/umrah-ops/public/')){
    if(env.DB) await uoEnsureSchema(env);
    return handleUmrahPublic(request,env,deps,{uoOn,loadDepartureBundle,uoPaymentSummary,uoConfig});
  }
  const payload=await requireSession(request,env);
  if(!payload) return json({error:'Invalid or expired session'},401);
  const c=await getClientById(env,payload.cid).catch(()=>null);
  if(!c) return json({error:'Client not found'},404);
  const url=new URL(request.url), path=url.pathname, method=request.method, q=url.searchParams;
  const cid=Number(payload.cid), by=String(payload.email||'owner');
  const cfg=uoConfig(c), role=uoRoleFor(c,payload.email,cfg);

  if(path==='/umrah-ops/settings'){
    const view=cc=>{
      const cf=uoConfig(cc), r=uoRoleFor(cc,payload.email,cf);
      const team=String(cc.team_emails||'').split(',').map(e=>e.trim().toLowerCase()).filter(e=>e.includes('@')&&e!==String(cc.authentik_email||'').toLowerCase());
      return {available:uoAvailable(cc), enabled:uoOn(cc), can_activate:uoCanActivate(cc,payload.email), role, role_label:UO_ROLE_LABELS[r],
        can:uoCanMap(r), config:{...cf, roles:uoCan(r,'settings')?cf.roles:{}}, team:uoCan(r,'settings')?team:[], roles:UO_ROLES, role_labels:UO_ROLE_LABELS,
        files:!!env.UMRAH_DOCS, me:by, finance_enabled:ufOn(cc), fin:ufOn(cc)?ufCanMap(r):{}, pro_enabled:upOn(cc), ai_reading:!!(env.GEMINI_API_KEY&&deps.gemini), wa_connected:!!deps.waSend, business:{name:cc.client_name||'', phone:cc.business_phone||cc.phone||''}};
    };
    if(method==='GET') return json(view(c));
    if(method!=='PUT') return json({error:'Method not allowed'},405);
    const body=await request.json().catch(()=>({}));
    const switching=(('enabled' in body) && ((body.enabled===true||body.enabled==='Yes')!==uoOn(c)))
      || (('finance_enabled' in body) && ((body.finance_enabled===true||body.finance_enabled==='Yes')!==ufOn(c)))
      || (('pro_enabled' in body) && ((body.pro_enabled===true||body.pro_enabled==='Yes')!==upOn(c)));
    if(switching && !uoCanActivate(c,payload.email)) return json({error:'Only the account owner or an admin can turn this module on or off.'},403);
    if(!switching && !uoCan(role,'settings')) return json({error:'Only a manager can change these settings.'},403);
    // Currency is the CRM's (deal_currency): changing it here changes it for the whole account.
    const newCur=String(body.config?.currency??'').trim().toUpperCase().slice(0,6);
    const curChange=/^[A-Z]{3}$/.test(newCur)&&newCur!==uoConfig(c).currency;
    if(curChange && !uoCanActivate(c,payload.email)) return json({error:'The currency is the CRM\'s — only the account owner or an admin can change it (CRM Settings → Deal currency).'},403);
    const out=uoSettingsPatch({enabled:('enabled' in body)?body.enabled:uoOn(c), config:body.config, ...(('finance_enabled' in body)?{finance_enabled:body.finance_enabled}:{}), ...(('pro_enabled' in body)?{pro_enabled:body.pro_enabled}:{})},c);
    if(out.error) return json({error:out.error},400);
    await ensureClientColumns(env,['umrah_ops_enabled','umrah_ops_config',...('umrah_finance_enabled' in out.fields?['umrah_finance_enabled']:[]),...('umrah_pro_enabled' in out.fields?['umrah_pro_enabled']:[])]);
    if(curChange){ out.fields.deal_currency=newCur; await ensureClientColumns(env,['deal_currency']); }
    await patchClientFields(env,payload.cid,out.fields);
    if(env.DB && switching){ await uoEnsureSchema(env).catch(()=>{}); await audit(env,cid,'module',null,`Umrah Ops ${out.fields.umrah_ops_enabled==='Yes'?'on':'off'}${'umrah_finance_enabled' in out.fields?` · Finance ${out.fields.umrah_finance_enabled==='Yes'?'on':'off'}`:''}${'umrah_pro_enabled' in out.fields?` · Pro ${out.fields.umrah_pro_enabled==='Yes'?'on':'off'}`:''}`,'',by); }
    return json(view({...c,...out.fields}));
  }

  if(!uoOn(c)) return json({error:'Umrah & Visa Ops is not activated. Turn it on in Travel Agency → Modules.'},403);
  if(!env.DB) return json({error:'Database unavailable'},503);
  await uoEnsureSchema(env);
  // Raw uploads (a passport scan) keep their body for the route that reads it.
  const body=['POST','PATCH','DELETE'].includes(method)&&path!=='/umrah-ops/pro/scan'?await request.json().catch(()=>({})):{};
  const deny=cap=>json({error:'Your role ('+UO_ROLE_LABELS[role]+') can\'t do this.'},403);
  const fail=r=>json({error:r.error, ...(r.full?{full:true}:{}), ...(r.credit?{credit:true}:{}), ...(r.issues?{issues:r.issues}:{}), ...(r.available!=null?{available:r.available}:{})},r.status||400);
  const ts=nowIso();
  if(path.startsWith('/umrah-ops/fin/')) return handleUmrahFinance(request,env,{c,cid,by,role,cfg,json,path,method,q,body});
  if(path.startsWith('/umrah-ops/pro/')) return handleUmrahPro(request,env,{c,cid,by,role,cfg,json,path,method,q,body,deps});
  const loadVisa=async id=>rowVisa(await env.DB.prepare(`SELECT * FROM uo_visas WHERE id=? AND client_id=?`).bind(Number(id)||0,cid).first());
  const visaData=async id=>J((await env.DB.prepare(`SELECT data_json FROM uo_visas WHERE id=?`).bind(id).first())?.data_json,{});
  // Visa status change — shared by the single-visa route and batch updates.
  const visaStatusChange=async(id,b)=>{
    const v=await loadVisa(id); if(!v) return {error:'Visa not found',status:404};
    const data=await visaData(v.id);
    const fields={visa_number:b.visa_number??data.visa_number, rejection_reason:b.rejection_reason??data.rejection_reason};
    const t=uoVisaTransition(v.visa_status,b.status,fields); if(t.error) return {error:t.error};
    const next={...data};
    for(const k of ['visa_number','valid_until','app_ref','rejection_reason','refundable_amount','supplier_refund_expected','notes']) if(k in b) next[k]=k.includes('amount')||k.includes('expected')?uoMoney(b[k]):String(b[k]??'').slice(0,300);
    if(b.valid_until!=null) next.valid_until=uoDay(b.valid_until);
    const tsKey=UO_VISA_TS[b.status]; if(tsKey && b.status!==v.visa_status){ next[tsKey]=ts; next[tsKey.replace('_at','_by')]=by; }
    if(b.status==='received' && !next.submitted_at) next.instant=true;
    await env.DB.prepare(`UPDATE uo_visas SET visa_status=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(b.status,JSON.stringify(next),by,ts,v.id).run();
    if(b.status==='received' && v.visa_status!=='received') await upOnEvent(env,c,cid,deps.waSend,'visa_received',{visa_id:v.id},cfg.currency);
    await audit(env,cid,'visa',v.id,'status',`${v.visa_status} → ${b.status}${b.status==='rejected'?` (${fields.rejection_reason})`:''}`,by);
    if(b.status==='received') await uoTravellersFromVisa(env,cid,by,v.id);
    return {visa:hideCosts(await loadVisa(v.id),role)};
  };
  if(path.startsWith('/umrah-ops/plus/')){
    try{ const r=await handleUmrahPlus({env,cid,by,role,cfg,c,json,path,method,q,body,ts,uoCan,deny,fail,audit,loadDepartureBundle,closedTrip,rowPax,bookingAction,visaStatusChange});
      return r||json({error:'Not found'},404); }
    catch(e){ if(e.status) return json({error:e.message},e.status); throw e; }
  }

  /* overview / dashboard */
  if(path==='/umrah-ops/overview' && method==='GET'){
    await expireHolds(env,cid);
    const from=uoDay(q.get('from'))||todayIso(), to=uoDay(q.get('to'))||'9999-12-31';
    const pkg=String(q.get('package')||'');
    const {results:ds}=await env.DB.prepare(`SELECT * FROM uo_departures WHERE client_id=? AND depart_date>=? AND depart_date<=?${pkg?' AND package=?':''} ORDER BY depart_date, id LIMIT 300`).bind(...[cid,from,to,...(pkg?[pkg]:[])]).all();
    const deps=(ds||[]).map(rowDep);
    const ids=deps.map(d=>d.id);
    const inList=ids.length?ids.join(','):'0';
    const [b,k,v,p]=await Promise.all([
      env.DB.prepare(`SELECT * FROM uo_buses WHERE client_id=? AND departure_id IN (${inList}) ORDER BY id`).bind(cid).all(),
      env.DB.prepare(`SELECT * FROM uo_bookings WHERE client_id=? AND departure_id IN (${inList})`).bind(cid).all(),
      env.DB.prepare(`SELECT v.visa_status, v.delivery_status, b.departure_id FROM uo_visas v JOIN uo_bookings b ON b.id=v.booking_id WHERE v.client_id=? AND b.departure_id IN (${inList}) AND b.status IN ('confirmed','hold')`).bind(cid).all(),
      env.DB.prepare(`SELECT p.* FROM uo_payments p JOIN uo_bookings b ON p.target_type='booking' AND p.target_id=b.id WHERE p.client_id=? AND b.departure_id IN (${inList})`).bind(cid).all(),
    ]);
    const buses=(b.results||[]).map(rowBus), bookings=(k.results||[]).map(rowBooking), pays=(p.results||[]).map(rowPay);
    const out=deps.map(d=>{
      const db=buses.filter(x=>Number(x.departure_id)===d.id).map(bus=>({...bus, stats:uoBusStats(bus,bookings,ts), target:uoBusTarget(bus,cfg)}));
      const bk=bookings.filter(x=>Number(x.departure_id)===d.id&&x.status==='confirmed');
      const due=uoMoney(bk.reduce((s,x)=>s+uoPaymentSummary(x.total,pays.filter(y=>Number(y.target_id)===Number(x.id))).balance,0));
      const vis=(v.results||[]).filter(x=>Number(x.departure_id)===d.id&&!['rejected','cancelled'].includes(x.visa_status));
      const sum=k2=>db.reduce((s,x)=>s+x.stats[k2],0);
      return {...hideCosts(d,role), buses:db, totals:{capacity:sum('capacity'),allocated:sum('allocated'),confirmed:sum('confirmed'),held:sum('held'),available:sum('available'),waitlist:sum('waitlist'),pax:sum('pax'),
        visas_pending:vis.filter(x=>x.visa_status!=='received').length, visas_received:vis.filter(x=>x.visa_status==='received').length, balance_due:due, unpaid_bookings:bk.filter(x=>uoPaymentSummary(x.total,pays.filter(y=>Number(y.target_id)===Number(x.id))).balance>0).length}};
    });
    const [vq,rf,col,hold]=await Promise.all([
      env.DB.prepare(`SELECT visa_status, delivery_status, COUNT(*) n FROM uo_visas WHERE client_id=? GROUP BY visa_status, delivery_status`).bind(cid).all(),
      env.DB.prepare(`SELECT status, COUNT(*) n, COALESCE(SUM(amount),0) amt FROM uo_refunds WHERE client_id=? AND status IN ('requested','approved') GROUP BY status`).bind(cid).all(),
      env.DB.prepare(`SELECT method, kind, COALESCE(SUM(amount),0) amt, COUNT(*) n FROM uo_payments WHERE client_id=? AND paid_on=? AND reversed_at='' AND reverses_id IS NULL GROUP BY method, kind`).bind(cid,todayIso()).all(),
      env.DB.prepare(`SELECT COUNT(*) n FROM uo_bookings WHERE client_id=? AND status='hold'`).bind(cid).first(),
    ]);
    return json({departures:out, visa_queue:vq.results||[], refunds:rf.results||[], collections_today:col.results||[], holds:Number(hold?.n)||0, config:{...cfg,roles:undefined}, role, can:uoCanMap(role)});
  }

  /* departures */
  if(path==='/umrah-ops/departures/close' && method==='POST'){
    if(!uoCan(role,'trip_close')) return json({error:'Only a manager can close or reopen a trip.'},403);
    const B=await loadDepartureBundle(env,cid,body.id); if(!B) return json({error:'Departure not found'},404);
    const d=B.departure, raw=J((await env.DB.prepare(`SELECT data_json FROM uo_departures WHERE id=?`).bind(d.id).first())?.data_json,{});
    const note=String(body.note||'').trim().slice(0,300);
    if(body.action==='reopen'){
      if(!raw.closed_at) return json({error:'This trip is not closed.'},400);
      if(!note) return json({error:'Give the reason for reopening.'},400);
      const st=raw.status_before_close||'departed';
      for(const k of ['closed_at','closed_by','close_note','status_before_close','final']) delete raw[k];
      await env.DB.prepare(`UPDATE uo_departures SET status=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(st,JSON.stringify(raw),by,ts,d.id).run();
      await audit(env,cid,'departure',d.id,'reopened',note,by);
      return json({ok:true});
    }
    if(raw.closed_at) return json({error:'This trip is already closed.'},400);
    const end=d.return_date||d.depart_date;
    if(end>todayIso()) return json({error:`This trip returns on ${end} — close it after it returns.`},400);
    const live=B.bookings.filter(b=>b.status!=='cancelled'), sold=live.filter(b=>b.status==='confirmed'), pay=b=>B.payBy.get(Number(b.id))||{};
    const sum=(list,f)=>uoMoney(list.reduce((s,b)=>s+(Number(f(b))||0),0));
    const pxOf=b=>B.passengers.filter(p=>Number(p.booking_id)===Number(b.id)&&p.status!=='cancelled');
    const cost=sum(sold,b=>{ const r=b.rates||d, ps=pxOf(b), vis=ps.filter(p=>p.visa_need==='required').length;
      return ps.length*((Number(r.cost_per_pax)||0)+(Number(r.hamla_share_per_pax)||0))+vis*(Number(r.visa_cost)||0); });
    const billed=sum(sold,b=>pay(b).total);
    const final={bookings:sold.length, pax:sold.reduce((s,b)=>s+pxOf(b).length,0), billed, received:sum(sold,b=>pay(b).net), balance:sum(sold,b=>pay(b).balance), credit:sum(sold,b=>pay(b).credit), cost, profit:uoMoney(billed-cost)};
    const ids=live.map(b=>Number(b.id));
    const openRf=ids.length?Number((await env.DB.prepare(`SELECT COUNT(*) n FROM uo_refunds WHERE client_id=? AND target_type='booking' AND status IN ('requested','approved') AND target_id IN (${ids.join(',')})`).bind(cid).first())?.n)||0:0;
    const checks=[];
    const unpaid=sold.filter(b=>pay(b).balance>0); if(unpaid.length) checks.push(`${unpaid.length} booking(s) still owe ${final.balance} in total`);
    const over=sold.filter(b=>pay(b).credit>0); if(over.length) checks.push(`${over.length} booking(s) overpaid by ${final.credit} — refund or keep as credit`);
    if(openRf) checks.push(`${openRf} refund(s) still waiting for approval or payout`);
    const pend=live.filter(b=>['hold','waitlist'].includes(b.status)); if(pend.length) checks.push(`${pend.length} booking(s) still on hold or the waiting list`);
    const vp=B.visas.filter(v=>['pending','submitted','awaiting'].includes(v.visa_status)); if(vp.length) checks.push(`${vp.length} visa(s) still in process`);
    // 💼 Finance on: money still owed to suppliers for this trip.
    if(ufOn(c)){ try{ const {results:tx}=await env.DB.prepare(`SELECT kind, SUM(amount) s FROM uo_supplier_txns WHERE client_id=? AND departure_id=? AND reversed_at='' GROUP BY kind`).bind(cid,d.id).all();
      const k=n=>Number((tx||[]).find(x=>x.kind===n)?.s)||0, owed=uoMoney(k('bill')-k('payment')-k('advance')-k('credit'));
      if(owed>0) checks.push(`${owed} still owed to suppliers for this trip (Finance → Suppliers)`); final.supplier_owed=owed; }catch(e){} }
    const show=uoCan(role,'view_costs')?final:hideCosts({final},role).final;
    if(body.action==='check') return json({checks, final:show});
    if(checks.length&&!body.force) return json({error:'Some items are still open.', checks, final:show},409);
    Object.assign(raw,{closed_at:ts, closed_by:by, close_note:note, status_before_close:d.status, final:{...final, closed_on:todayIso()}});
    await env.DB.prepare(`UPDATE uo_departures SET status='completed', data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(JSON.stringify(raw),by,ts,d.id).run();
    await audit(env,cid,'departure',d.id,'closed',`billed ${final.billed} · received ${final.received} · balance ${final.balance} · profit ${final.profit}${checks.length?' · closed with open items: '+checks.join('; '):''}${note?' · '+note:''}`,by);
    return json({ok:true, final:show});
  }
  if(path==='/umrah-ops/departures'){
    if(!uoCan(role,'departures')) return deny();
    if(method==='POST'){
      const r=uoCleanDeparture(body); if(r.error) return json({error:r.error},400);
      const d=r.departure;
      const {code,package:pk,depart_date,return_date,status,...rest}=d;
      const row=await env.DB.prepare(`INSERT INTO uo_departures (client_id, code, package, depart_date, return_date, status, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
        .bind(cid,code||'',pk,depart_date,return_date||'',status,JSON.stringify(rest),by,ts,by,ts).first();
      const buses=Array.isArray(body.buses)&&body.buses.length?body.buses:[{bus_type:'standard'}];
      for(const raw of buses.slice(0,10)){
        const bb=uoCleanBus(raw); if(bb.error) continue;
        const {label,bus_type,capacity,allocated,...brest}=bb.bus;
        await env.DB.prepare(`INSERT INTO uo_buses (client_id, departure_id, label, bus_type, capacity, allocated, data_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(cid,row.id,label,bus_type,capacity,allocated,JSON.stringify(brest),ts,ts).run();
      }
      if(!code) await env.DB.prepare(`UPDATE uo_departures SET code=? WHERE id=?`).bind(`TRIP-${pad(row.id,4)}`,row.id).run();
      await audit(env,cid,'departure',row.id,'created',`${pk} ${depart_date}`,by);
      return json({departure:rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=?`).bind(row.id).first())});
    }
    const cur=rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!cur) return json({error:'Departure not found'},404);
    if(method==='PATCH'){
      if(cur.closed_at) return json({error:'This trip is closed — reopen it first.'},423);
      const {id,updated_at,updated_by,...prev}=cur;
      const r=uoCleanDeparture(body,prev); if(r.error) return json({error:r.error},400);
      const {code,package:pk,depart_date,return_date,status,...rest}=r.departure;
      await env.DB.prepare(`UPDATE uo_departures SET code=?, package=?, depart_date=?, return_date=?, status=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(code||cur.code,pk,depart_date,return_date||'',status,JSON.stringify(rest),by,ts,cur.id).run();
      const changes=['rate_adult','rate_child','rate_infant','visa_rate','cost_per_pax','status','depart_date'].filter(k=>String(cur[k]??'')!==String(r.departure[k]??'')).map(k=>`${k}: ${cur[k]??''}→${r.departure[k]??''}`);
      await audit(env,cid,'departure',cur.id,'edited',changes.join(' · ')||'details',by);
      return json({departure:rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=?`).bind(cur.id).first())});
    }
    if(method==='DELETE'){
      if(!uoCan(role,'delete')) return deny();
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_bookings WHERE client_id=? AND departure_id=?`).bind(cid,cur.id).first();
      if(Number(n?.n)) return json({error:'This departure has bookings — set its status to Cancelled instead.'},400);
      await env.DB.batch([env.DB.prepare(`DELETE FROM uo_buses WHERE client_id=? AND departure_id=?`).bind(cid,cur.id), env.DB.prepare(`DELETE FROM uo_departures WHERE id=?`).bind(cur.id), auditStmt(env,cid,'departure',cur.id,'deleted',`${cur.package} ${cur.depart_date}`,by)]);
      return json({ok:true});
    }
  }
  if(path==='/umrah-ops/buses'){
    if(!uoCan(role,'departures')) return deny();
    if(method==='POST'){
      const dep=await env.DB.prepare(`SELECT id FROM uo_departures WHERE id=? AND client_id=?`).bind(Number(body.departure_id)||0,cid).first();
      if(!dep) return json({error:'Departure not found'},404);
      { const lk=await closedTrip(env,cid,{departureId:dep.id}); if(lk) return fail(lk); }
      const r=uoCleanBus(body); if(r.error) return json({error:r.error},400);
      const {label,bus_type,capacity,allocated,...rest}=r.bus;
      const row=await env.DB.prepare(`INSERT INTO uo_buses (client_id, departure_id, label, bus_type, capacity, allocated, data_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING *`).bind(cid,dep.id,label,bus_type,capacity,allocated,JSON.stringify(rest),ts,ts).first();
      await audit(env,cid,'departure',dep.id,'bus_added',`${label} · ${allocated}/${capacity}`,by);
      return json({bus:rowBus(row)});
    }
    const cur=rowBus(await env.DB.prepare(`SELECT * FROM uo_buses WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!cur) return json({error:'Bus not found'},404);
    { const lk=await closedTrip(env,cid,{departureId:cur.departure_id}); if(lk) return fail(lk); }
    if(method==='PATCH'){
      const {id,departure_id,...prev}=cur;
      const r=uoCleanBus(body,prev); if(r.error) return json({error:r.error},400);
      const {label,bus_type,capacity,allocated,...rest}=r.bus;
      // Never below what is already sold / held on it.
      const res=await env.DB.prepare(`UPDATE uo_buses SET label=?, bus_type=?, capacity=?, allocated=?, data_json=?, updated_at=? WHERE id=? AND ? >= ${USED_SQL}`).bind(label,bus_type,capacity,allocated,JSON.stringify(rest),ts,cur.id,allocated,cid,cur.id,0,ts).run();
      if(!res.meta?.changes) return json({error:'More seats are already sold or held on this bus than that allocation.'},409);
      await audit(env,cid,'departure',cur.departure_id,'bus_edited',`${label} · ${cur.allocated}/${cur.capacity} → ${allocated}/${capacity}`,by);
      return json({bus:rowBus(await env.DB.prepare(`SELECT * FROM uo_buses WHERE id=?`).bind(cur.id).first())});
    }
    if(method==='DELETE'){
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_bookings WHERE client_id=? AND bus_id=? AND status<>'cancelled'`).bind(cid,cur.id).first();
      if(Number(n?.n)) return json({error:'This bus has bookings — move them to another bus first.'},400);
      await env.DB.batch([env.DB.prepare(`DELETE FROM uo_buses WHERE id=?`).bind(cur.id), auditStmt(env,cid,'departure',cur.departure_id,'bus_removed',cur.label,by)]);
      return json({ok:true});
    }
  }
  if(path==='/umrah-ops/departure' && method==='GET'){
    await expireHolds(env,cid);
    const B=await loadDepartureBundle(env,cid,q.get('id'));
    if(!B) return json({error:'Departure not found'},404);
    const visaByP=new Map(B.visas.filter(v=>!['rejected','cancelled'].includes(v.visa_status)).map(v=>[Number(v.passenger_id),v]));
    return json({departure:hideCosts(B.departure,role),
      buses:B.buses.map(bus=>({...bus,stats:uoBusStats(bus,B.bookings,ts),target:uoBusTarget(bus,cfg)})),
      bookings:B.bookings.map(bk=>({...hideCosts(bk,role), pay:B.payBy.get(Number(bk.id)),
        passengers:B.passengers.filter(p=>Number(p.booking_id)===Number(bk.id)).map(p=>({...p, visa:visaByP.get(Number(p.id))?{id:visaByP.get(Number(p.id)).id,ref:visaByP.get(Number(p.id)).ref,visa_status:visaByP.get(Number(p.id)).visa_status,delivery_status:visaByP.get(Number(p.id)).delivery_status,visa_number:visaByP.get(Number(p.id)).visa_number||''}:null}))})),
      can:uoCanMap(role)});
  }

  /* bookings */
  if(path==='/umrah-ops/booking' && method==='GET'){
    const bk=rowBooking(await env.DB.prepare(`SELECT * FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(q.get('id'))||0,cid).first());
    if(!bk) return json({error:'Booking not found'},404);
    const dep=rowDep(await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=?`).bind(bk.departure_id).first());
    const bus=rowBus(await env.DB.prepare(`SELECT * FROM uo_buses WHERE id=?`).bind(bk.bus_id).first());
    const {results:ps}=await env.DB.prepare(`SELECT * FROM uo_passengers WHERE client_id=? AND booking_id=? ORDER BY seq`).bind(cid,bk.id).all();
    const {results:vs}=await env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND booking_id=? ORDER BY id`).bind(cid,bk.id).all();
    const {results:rf}=await env.DB.prepare(`SELECT * FROM uo_refunds WHERE client_id=? AND target_type='booking' AND target_id=? ORDER BY id`).bind(cid,bk.id).all();
    const pays=await payFor(env,cid,'booking',bk.id);
    const readiness=await readinessOf(env,cid,bk,c);
    if(ufOn(c)) bk.invoice_no=(await ufInvoicedMap(env,cid,'booking',[bk.id])).get(Number(bk.id))||'';
    return json({booking:hideCosts(bk,role), departure:hideCosts(dep,role), bus, passengers:(ps||[]).map(rowPax), visas:(vs||[]).map(r=>hideCosts(rowVisa(r),role)),
      payments:pays, pay:uoPaymentSummary(bk.total,pays), refunds:(rf||[]).map(rowRefund), readiness, can:uoCanMap(role)});
  }
  if(path==='/umrah-ops/bookings' && method==='POST'){
    if(!uoCan(role,'bookings')) return deny();
    const r=await createBooking(env,cid,by,role,cfg,body,c);
    if(!r.error) await uoTravellersFromBooking(env,cid,by,r.booking.id);   // 👤 Travellers profiles + documents
    return r.error?fail(r):json(r);
  }
  if(path==='/umrah-ops/bookings' && method==='PATCH'){
    if(!uoCan(role,'bookings')) return deny();
    const lk=await closedTrip(env,cid,{bookingId:body.id}); if(lk) return fail(lk);
    const r=await editBooking(env,cid,by,role,body);
    if(!r.error) await uoTravellersFromBooking(env,cid,by,body.id);
    return r.error?fail(r):json({ok:true});
  }
  if(path==='/umrah-ops/bookings/action' && method==='POST'){
    if(!uoCan(role,'bookings') && body.action!=='readiness') return deny();
    const lk=await closedTrip(env,cid,{bookingId:body.id}); if(lk) return fail(lk);
    const r=await bookingAction(env,cid,by,role,cfg,body,c);
    return r.error?fail(r):json({ok:true});
  }
  if(path==='/umrah-ops/bookings/remind' && method==='POST'){
    if(!uoCan(role,'bookings')&&!uoCan(role,'receipts')) return deny();
    const row=await env.DB.prepare(`SELECT id, data_json FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first();
    if(!row) return json({error:'Booking not found'},404);
    const data=J(row.data_json,{}); data.reminded_at=ts; data.reminded_by=by; data.reminders=(Number(data.reminders)||0)+1;
    await env.DB.prepare(`UPDATE uo_bookings SET data_json=? WHERE id=?`).bind(JSON.stringify(data),row.id).run();
    await audit(env,cid,'booking',row.id,'balance_reminder',`${String(body.channel||'whatsapp').slice(0,20)}${body.balance!=null?' · balance '+uoMoney(body.balance):''}`,by);
    return json({ok:true, reminded_at:ts, reminders:data.reminders});
  }
  if(path==='/umrah-ops/bookings/family' && method==='POST'){
    if(!uoCan(role,'bookings')) return deny();
    const load=async ids=>((await env.DB.prepare(`SELECT id, ref, departure_id, status, data_json FROM uo_bookings WHERE client_id=? AND id IN (${ids.map(()=>'?').join(',')})`).bind(cid,...ids).all()).results||[]).map(r=>({...r,data:J(r.data_json,{})}));
    const save=(r,data,action,detail)=>[env.DB.prepare(`UPDATE uo_bookings SET data_json=?, rev=rev+1, updated_by=?, updated_at=? WHERE id=?`).bind(JSON.stringify(data),by,ts,r.id), auditStmt(env,cid,'booking',r.id,action,detail,by)];
    if(body.unlink){
      const [r]=await load([Number(body.id)||0]); if(!r) return json({error:'Booking not found'},404);
      { const lk=await closedTrip(env,cid,{departureId:r.departure_id}); if(lk) return fail(lk); }
      const key=r.data.family_key; if(!key) return json({error:'This booking is not in a family group.'},400);
      const {results:rest}=await env.DB.prepare(`SELECT id, ref, data_json FROM uo_bookings WHERE client_id=? AND departure_id=? AND id<>? AND json_extract(data_json,'$.family_key')=?`).bind(cid,r.departure_id,r.id,key).all();
      const strip=d=>{ const o={...d}; delete o.family_key; delete o.family_name; return o; };
      const stmts=save(r,strip(r.data),'family_unlinked',r.data.family_name||key);
      // A family of one is no family: release the last member too.
      if((rest||[]).length===1){ const x=rest[0]; stmts.push(...save(x,strip(J(x.data_json,{})),'family_unlinked',r.data.family_name||key)); }
      await env.DB.batch(stmts);
      return json({ok:true});
    }
    const ids=[...new Set((Array.isArray(body.ids)?body.ids:[]).map(Number).filter(Boolean))].slice(0,50);
    if(ids.length<2) return json({error:'Pick at least two bookings to link as a family.'},400);
    let rows=await load(ids);
    if(rows.length!==ids.length) return json({error:'Booking not found'},404);
    const depId=Number(rows[0].departure_id);
    if(rows.some(r=>Number(r.departure_id)!==depId)) return json({error:'A family group can only link bookings on the same trip.'},400);
    if(rows.some(r=>r.status==='cancelled')) return json({error:'A cancelled booking can\'t be linked.'},400);
    { const lk=await closedTrip(env,cid,{departureId:depId}); if(lk) return fail(lk); }
    // Bookings already in families: their whole families join this one.
    const keys=[...new Set(rows.map(r=>r.data.family_key).filter(Boolean))];
    if(keys.length){ const {results:more}=await env.DB.prepare(`SELECT id FROM uo_bookings WHERE client_id=? AND departure_id=? AND status<>'cancelled' AND json_extract(data_json,'$.family_key') IN (${keys.map(()=>'?').join(',')})`).bind(cid,depId,...keys).all();
      const extra=(more||[]).map(m=>Number(m.id)).filter(i=>!ids.includes(i)); if(extra.length) rows=rows.concat(await load(extra)); }
    rows.sort((a,b)=>String(a.ref).localeCompare(String(b.ref)));
    const key=keys[0]||`FAM-${pad(await nextNo(env,cid,'family'),4)}`;
    const name=String(body.name||'').trim().slice(0,80)||rows.find(r=>r.data.family_name)?.data.family_name||`${rows[0].data.main_name||rows[0].ref} family`;
    const refs=rows.map(r=>r.ref).join(', ');
    await env.DB.batch(rows.flatMap(r=>save(r,{...r.data,family_key:key,family_name:name,group_type:'family'},'family_linked',`${name} · ${refs}`)));
    return json({ok:true, family_key:key, family_name:name, bookings:rows.map(r=>({id:r.id,ref:r.ref}))});
  }
  if(path==='/umrah-ops/passports/check' && method==='POST'){
    if(!uoCan(role,'bookings')) return deny();
    const keys=[...new Set((Array.isArray(body.passports)?body.passports:[]).map(uoPassportKey).filter(Boolean))].slice(0,1000);
    const today=todayIso(), dep=Number(body.departure_id)||0, matches=[];
    for(let i=0;i<keys.length;i+=90){ const ch=keys.slice(i,i+90);
      const {results}=await env.DB.prepare(`SELECT p.passport_no, p.full_name, b.ref, b.status, d.id dep_id, d.package, d.depart_date FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id JOIN uo_departures d ON d.id=p.departure_id
        WHERE p.client_id=? AND p.status='active' AND b.status<>'cancelled' AND d.status<>'cancelled' AND (d.id=? OR d.depart_date>=? OR COALESCE(NULLIF(d.return_date,''),date(d.depart_date,'+30 days'))>=?) AND p.passport_no IN (${ch.map(()=>'?').join(',')})`).bind(cid,dep,today,today,...ch).all();
      matches.push(...(results||[]).map(r=>({...r, same_trip:Number(r.dep_id)===dep}))); }
    return json({matches});
  }
  if(path==='/umrah-ops/bookings/import' && method==='POST'){
    if(!uoCan(role,'bookings')) return deny();
    const groups=Array.isArray(body.groups)?body.groups.slice(0,200):[];
    if(!groups.length) return json({error:'Nothing to import.'},400);
    const results=[];
    for(const [i,g] of groups.entries()){
      try{
        const r=await createBooking(env,cid,by,role,cfg,{...g, agent_id:body.agent_id, departure_id:body.departure_id, bus_id:body.bus_id, mode:body.mode==='waitlist'?'waitlist':'confirm', override_total:undefined, override_reason:undefined},c);
        results.push(r.error?{row:i,error:r.error}:{row:i,ref:r.booking.ref,id:r.booking.id});
        if(!r.error) await uoTravellersFromBooking(env,cid,by,r.booking.id);
      }catch(e){ results.push({row:i,error:String(e.message||e).slice(0,200)}); }
    }
    return json({results, created:results.filter(r=>r.ref).length, failed:results.filter(r=>r.error).length});
  }

  /* travellers lookup: earlier Umrah passengers and Travellers profiles */
  if(path==='/umrah-ops/travellers/search' && method==='GET'){
    const raw=String(q.get('q')||'').trim().slice(0,60);
    if(raw.length<2) return json({results:[]});
    const like=`%${raw.replace(/[%_]/g,'')}%`, pk=uoPassportKey(raw), ph=uoPhoneKey(raw);
    const out=[];
    const {results:ux}=await env.DB.prepare(`SELECT p.*, b.ref FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id WHERE p.client_id=? AND (p.full_name LIKE ?${pk.length>=3?' OR p.passport_no LIKE ?':''}${ph.length>=5?' OR p.phone_key LIKE ?':''}) ORDER BY p.id DESC LIMIT 40`)
      .bind(...[cid,like,...(pk.length>=3?[`%${pk}%`]:[]),...(ph.length>=5?[`%${ph}%`]:[])]).all();
    const seen=new Set();
    for(const r of ux||[]){ const p=rowPax(r); const key=p.passport_no||p.full_name.toLowerCase(); if(seen.has(key)) continue; seen.add(key);
      out.push({src:'uo', id:p.id, full_name:p.full_name, passport_no:p.passport_no, nationality:p.nationality||'', dob:p.dob||'', phone:p.phone||'', last_booking:r.ref}); }
    try{
      const {results:pp}=await env.DB.prepare(`SELECT DISTINCT pr.id, pr.name, pr.data_json FROM pp_profiles pr LEFT JOIN pp_documents d ON d.profile_id=pr.id AND d.client_id=pr.client_id AND d.type='passport'
        WHERE pr.client_id=? AND (pr.name LIKE ?${ph.length>=5?' OR pr.phone_key LIKE ?':''}${pk.length>=3?' OR d.number LIKE ?':''}) LIMIT 20`)
        .bind(...[cid,like,...(ph.length>=5?[`%${ph}%`]:[]),...(pk.length>=3?[`%${pk}%`]:[])]).all();
      for(const r of pp||[]){ const d=J(r.data_json,{}); out.push({src:'pp', id:r.id, full_name:r.name, nationality:d.nationality||'', phone:d.phone||'', passport_masked:true}); }
    }catch(e){ /* Travellers profiles not set up on this account */ }
    return json({results:out.slice(0,30)});
  }
  if(path==='/umrah-ops/travellers/pick' && method==='GET'){
    const src=q.get('src'), id=Number(q.get('id'))||0;
    if(src==='uo'){
      const p=rowPax(await env.DB.prepare(`SELECT * FROM uo_passengers WHERE id=? AND client_id=?`).bind(id,cid).first());
      if(!p) return json({error:'Not found'},404);
      const {id:_i,booking_id,departure_id,seq,status,seat_no,room,...rest}=p;
      return json({traveller:rest});
    }
    try{
      const pr=await env.DB.prepare(`SELECT * FROM pp_profiles WHERE id=? AND client_id=?`).bind(id,cid).first();
      if(!pr) return json({error:'Not found'},404);
      const d=J(pr.data_json,{});
      const docs=(await env.DB.prepare(`SELECT * FROM pp_documents WHERE client_id=? AND profile_id=?`).bind(cid,id).all()).results||[];
      const pass=docs.filter(x=>x.type==='passport').sort((a,b)=>String(b.expiry_date).localeCompare(String(a.expiry_date)))[0];
      const qid=docs.find(x=>x.type==='residence'||x.type==='national_id');
      await env.DB.prepare(`INSERT INTO pp_audit (client_id, profile_id, action, detail, by, at) VALUES (?,?,?,?,?,?)`).bind(cid,id,'used_in_umrah_ops','passport copied to an Umrah booking',by,ts).run().catch(()=>{});
      const rel={self:'main',spouse:'spouse',child:'',parent:'',sibling:'',relative:'relative',friend:'friend'}[d.relation]||'';
      return json({traveller:{full_name:pr.name, passport_no:pass?.number||'', passport_expiry:pass?.expiry_date||'', nationality:d.nationality||'', gender:['male','female'].includes(d.gender)?d.gender:'',
        dob:pr.date_of_birth||'', phone:d.phone||d.whatsapp||'', qid:qid?.number||'', qid_expiry:qid?.expiry_date||'', relationship:rel, pp_profile_id:pr.id}});
    }catch(e){ return json({error:'Not found'},404); }
  }

  /* visas */
  if(path==='/umrah-ops/visas' && method==='GET'){
    const queue=q.get('queue')||'active';
    const where=queue==='closed'?`visa_status IN ('rejected','cancelled')`:queue==='all'?'1=1':`visa_status NOT IN ('rejected','cancelled') AND NOT (visa_status='received' AND delivery_status='sent')`;
    const raw=String(q.get('q')||'').trim();
    const like=raw?`%${raw.replace(/[%_]/g,'')}%`:'';
    const {results}=await env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND ${where}${like?` AND (full_name LIKE ? OR passport_no LIKE ? OR ref LIKE ? OR json_extract(data_json,'$.batch_ref') LIKE ?)`:''} ORDER BY id DESC LIMIT 500`).bind(...[cid,...(like?[like,`%${uoPassportKey(raw)||'~'}%`,like,like]:[])]).all();
    const visas=(results||[]).map(rowVisa);
    // Payment per visa: booking-linked visas share their booking's payment state.
    const bIds=[...new Set(visas.filter(v=>v.booking_id).map(v=>Number(v.booking_id)))], vIds=visas.filter(v=>!v.booking_id).map(v=>Number(v.id));
    const bRows=bIds.length?(await env.DB.prepare(`SELECT id, ref, total FROM uo_bookings WHERE client_id=? AND id IN (${bIds.join(',')})`).bind(cid).all()).results||[]:[];
    const pRows=(bIds.length||vIds.length)?(await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND ((target_type='booking' AND target_id IN (${bIds.join(',')||0})) OR (target_type='visa' AND target_id IN (${vIds.join(',')||0})))`).bind(cid).all()).results||[]:[];
    const pays=pRows.map(rowPay);
    const bMap=new Map(bRows.map(b=>[Number(b.id),b]));
    const invMap=ufOn(c)?await ufInvoicedMap(env,cid,'visa',vIds):new Map();
    return json({visas:visas.map(v=>{
      const pay=v.booking_id?{...uoPaymentSummary(bMap.get(Number(v.booking_id))?.total||0,pays.filter(p=>p.target_type==='booking'&&Number(p.target_id)===Number(v.booking_id))),via_booking:true}
        :uoPaymentSummary(v.total,pays.filter(p=>p.target_type==='visa'&&Number(p.target_id)===Number(v.id)));
      return {...hideCosts(v,role), booking_ref:bMap.get(Number(v.booking_id))?.ref||'', invoice_no:invMap.get(Number(v.id))||'', pay};
    }), can:uoCanMap(role)});
  }
  if(path==='/umrah-ops/visas' && method==='POST'){
    if(!uoCan(role,'visas_create')) return deny();
    // One applicant, or a family / B2B batch (applicants:[…]) — each gets its own status.
    const list=Array.isArray(body.applicants)&&body.applicants.length?body.applicants.slice(0,100).map(a=>({...body,...a,applicants:undefined})):[body];
    // 💼 B2B agent: agreed rate per visa type (when no price was typed) and the credit limit.
    const ag=await ufPrepareAgentSale(env,cid,c,role,body,{});
    if(ag.error) return json({error:ag.error},ag.status||400);
    const clean=[];
    for(const a of list){
      const withRate=ag.agent&&(a.price===''||a.price==null)?{...a,price:ufAgentRate(ag.agent,a.visa_type)??a.price}:a;
      const r=uoCleanVisa(withRate); if(r.error) return json({error:r.error},400);
      if(ag.agent){ r.visa.agent_id=ag.agent.id; r.visa.b2b_account=ag.agent.name; }
      clean.push(r.visa);
    }
    if(ag.check){ const cc=await ag.check(uoMoney(clean.reduce((s,v)=>s+(v.price||0)-(v.discount||0),0))); if(cc.error) return json({error:cc.error,credit:true},409); if(cc.override) clean.forEach(v=>v.credit_override_by=by); }
    const last=await nextNo(env,cid,'visa',clean.length);
    const created=[];
    for(const [i,v] of clean.entries()){
      const ref=refOf('visa',last-clean.length+1+i);
      const {full_name,passport_no,...rest}=v;
      const total=uoMoney((v.price||0)-(v.discount||0));
      const row=await env.DB.prepare(`INSERT INTO uo_visas (client_id, ref, visa_status, delivery_status, full_name, passport_no, total, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
        .bind(cid,ref,'pending','not_sent',full_name,passport_no||'',total,JSON.stringify({...rest,booked_on:rest.booked_on||todayIso(),staff:rest.staff||by}),by,ts,by,ts).first();
      await audit(env,cid,'visa',row.id,'created',`${ref} ${v.visa_type} · ${total}`,by);
      created.push(rowVisa(row));
    }
    for(const v of created) await uoTravellersFromVisa(env,cid,by,v.id);
    return json({visas:created});
  }
  if(path==='/umrah-ops/visas' && method==='PATCH'){
    if(!uoCan(role,'visas_create')) return deny();
    const v=await loadVisa(body.id); if(!v) return json({error:'Visa not found'},404);
    const prev={...await visaData(v.id), full_name:v.full_name, passport_no:v.passport_no};
    const patch={...body}; delete patch.id;
    if(v.booking_id){ delete patch.price; delete patch.discount; }          // priced by its booking
    if(!uoCan(role,'view_costs')) delete patch.cost;
    if(!uoCan(role,'visas_process')) for(const k of ['visa_number','rejection_reason','valid_until','app_ref','supplier']) delete patch[k];
    const r=uoCleanVisa(patch,prev); if(r.error) return json({error:r.error},400);
    const {full_name,passport_no,...rest}=r.visa;
    const total=v.booking_id?0:uoMoney((rest.price||0)-(rest.discount||0));
    await env.DB.prepare(`UPDATE uo_visas SET full_name=?, passport_no=?, total=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(full_name,passport_no||'',total,JSON.stringify(rest),by,ts,v.id).run();
    const changed=['full_name','passport_no','passport_expiry','nationality','gender','dob','qid','phone','visa_type','price','discount','cost','visa_number','supplier'].filter(k=>String(prev[k]??'')!==String(r.visa[k]??'')).map(k=>`${k}: ${prev[k]??''}→${r.visa[k]??''}`);
    await audit(env,cid,'visa',v.id,'edited',changed.join(' · ')||'details',by);
    await uoTravellersFromVisa(env,cid,by,v.id);
    return json({visa:hideCosts(await loadVisa(v.id),role)});
  }
  if(path==='/umrah-ops/visas/status' && method==='POST'){
    if(!uoCan(role,'visas_process')) return deny();
    const r=await visaStatusChange(body.id,body);
    return r.error?json({error:r.error},r.status||400):json(r);
  }
  if(path==='/umrah-ops/visas/delivery' && method==='POST'){
    if(!uoCan(role,'visas_process')) return deny();
    const v=await loadVisa(body.id); if(!v) return json({error:'Visa not found'},404);
    const to=body.delivery_status;
    if(!UO_DELIVERY_STATUSES.includes(to)) return json({error:'Unknown delivery status.'},400);
    const data=await visaData(v.id);
    if(to==='sent'){
      if(v.visa_status!=='received') return json({error:'Mark the visa received before sending it.'},400);
      const rel=uoCanRelease(await visaPay(env,cid,v),role,await creditOk(env,cid,c,v.booking_id?(await bookingAgentId(env,cid,v.booking_id)):data.agent_id)); if(rel.error) return json({error:rel.error},403);
      if(rel.on_credit) data.released_on_credit=true;
      data.sent_at=ts; data.sent_by=by; data.sent_via=String(body.channel||'').slice(0,30); data.delivered_on=uoDay(body.delivered_on)||todayIso();
      if(rel.approved_unpaid) data.unpaid_release_by=by;
    }
    if(to==='on_hold') data.hold_reason=String(body.reason||'').slice(0,200);
    await env.DB.prepare(`UPDATE uo_visas SET delivery_status=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(to,JSON.stringify(data),by,ts,v.id).run();
    await audit(env,cid,'visa',v.id,'delivery',`${v.delivery_status} → ${to}${data.unpaid_release_by&&to==='sent'?' (unpaid release approved)':''}${data.sent_via&&to==='sent'?' via '+data.sent_via:''}`,by);
    return json({visa:hideCosts(await loadVisa(v.id),role)});
  }
  if(path==='/umrah-ops/visas/resubmit' && method==='POST'){
    if(!uoCan(role,'visas_process')) return deny();
    const v=await loadVisa(body.id); if(!v) return json({error:'Visa not found'},404);
    if(v.visa_status!=='rejected') return json({error:'Only a rejected application can be resubmitted.'},400);
    const data=await visaData(v.id);
    const keep={...data}; for(const k of ['visa_number','rejection_reason','submitted_at','submitted_by','awaiting_at','awaiting_by','received_at','received_by','rejected_at','rejected_by','sent_at','sent_by','instant']) delete keep[k];
    const ref=refOf('visa',await nextNo(env,cid,'visa'));
    const row=await env.DB.prepare(`INSERT INTO uo_visas (client_id, ref, booking_id, passenger_id, attempt_of, visa_status, delivery_status, full_name, passport_no, total, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,'pending','not_sent',?,?,?,?,?,?,?,?) RETURNING *`)
      .bind(cid,ref,v.booking_id,v.passenger_id,v.id,v.full_name,v.passport_no,v.booking_id?0:uoMoney(body.price!=null?body.price:0),JSON.stringify({...keep,attempt:(Number(data.attempt)||1)+1,price:v.booking_id?keep.price:uoMoney(body.price??0)}),by,ts,by,ts).first();
    await audit(env,cid,'visa',row.id,'resubmitted',`new attempt of ${v.ref}`,by);
    return json({visa:rowVisa(row)});
  }
  if(path==='/umrah-ops/visas/file'){
    const v=await loadVisa(q.get('id')); if(!v) return json({error:'Visa not found'},404);
    if(!env.UMRAH_DOCS) return json({error:'File storage is not set up yet (R2 bucket UMRAH_DOCS).'},501);
    if(method==='GET'){
      const row=await env.DB.prepare(`SELECT file_key FROM uo_visas WHERE id=?`).bind(v.id).first();
      if(!row?.file_key) return json({error:'No file uploaded'},404);
      const obj=await env.UMRAH_DOCS.get(row.file_key);
      if(!obj) return json({error:'File missing'},404);
      const data=await visaData(v.id);
      return new Response(obj.body,{headers:{'Content-Type':obj.httpMetadata?.contentType||'application/octet-stream','Content-Disposition':`inline; filename="${String(data.file_name||v.ref+'.pdf').replace(/[^\w.\- ]/g,'_')}"`,'Cache-Control':'private, no-store'}});
    }
    if(method==='PUT'){
      if(!uoCan(role,'visas_process')) return deny();
      const type=String(request.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
      const ext=FILE_TYPES[type]; if(!ext) return json({error:'Upload a PDF, JPG, PNG or WEBP.'},400);
      const buf=await request.arrayBuffer();
      if(!buf.byteLength) return json({error:'Empty file'},400);
      if(buf.byteLength>UO_FILE_MAX_BYTES) return json({error:'File is larger than 5 MB.'},400);
      const key=`uo/${cid}/visa/${v.id}/${Date.now()}.${ext}`;
      await env.UMRAH_DOCS.put(key,buf,{httpMetadata:{contentType:type}});
      const data=await visaData(v.id);
      const old=(await env.DB.prepare(`SELECT file_key FROM uo_visas WHERE id=?`).bind(v.id).first())?.file_key;
      data.file_name=String(q.get('name')||`${v.ref}.${ext}`).slice(0,120); data.file_at=ts; data.file_by=by;
      await env.DB.prepare(`UPDATE uo_visas SET file_key=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(key,JSON.stringify(data),by,ts,v.id).run();
      if(old) await env.UMRAH_DOCS.delete(old).catch(()=>{});
      await audit(env,cid,'visa',v.id,'file_uploaded',data.file_name,by);
      if(v.visa_status==='received') await uoTravellersFromVisa(env,cid,by,v.id);
      return json({visa:hideCosts(await loadVisa(v.id),role)});
    }
    return json({error:'Method not allowed'},405);
  }

  /* payments */
  if(path==='/umrah-ops/payments' && method==='GET'){
    if(q.get('target_type')){
      const list=await payFor(env,cid,q.get('target_type'),q.get('target_id'));
      return json({payments:list});
    }
    if(!uoCan(role,'export_financial')&&!uoCan(role,'receipts')) return deny();
    const from=uoDay(q.get('from'))||todayIso(), to=uoDay(q.get('to'))||from;
    const {results}=await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND paid_on>=? AND paid_on<=? ORDER BY id DESC LIMIT 2000`).bind(cid,from,to).all();
    return json({payments:(results||[]).map(rowPay)});
  }
  if(path==='/umrah-ops/payments' && method==='POST'){
    if(!uoCan(role,'receipts')) return deny();
    const r=uoCleanPayment(body,cfg); if(r.error) return json({error:r.error},400);
    const p=r.payment;
    let total=0, label='';
    if(p.target_type==='booking'){
      const bk=await env.DB.prepare(`SELECT id, ref, total, status FROM uo_bookings WHERE id=? AND client_id=?`).bind(p.target_id,cid).first();
      if(!bk) return json({error:'Booking not found'},404);
      { const lk=await closedTrip(env,cid,{bookingId:bk.id}); if(lk) return fail(lk); }
      total=bk.total; label=bk.ref;
    }else{
      const v=await loadVisa(p.target_id); if(!v) return json({error:'Visa not found'},404);
      if(v.booking_id){ const b=await env.DB.prepare(`SELECT ref FROM uo_bookings WHERE id=?`).bind(v.booking_id).first(); return json({error:`This visa is part of booking ${b?.ref||''} — take the payment on the booking.`},400); }
      total=v.total; label=v.ref;
    }
    const receipt_no=refOf('receipt',await nextNo(env,cid,'receipt'));
    const {target_type,target_id,amount,method:m,paid_on,...rest}=p;
    const row=await env.DB.prepare(`INSERT INTO uo_payments (client_id, receipt_no, kind, target_type, target_id, amount, method, paid_on, data_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
      .bind(cid,receipt_no,'receipt',target_type,target_id,amount,m,paid_on||todayIso(),JSON.stringify({...rest, in_words:uoAmountInWords(amount,cfg.currency), target_label:label}),by,ts).first();
    await audit(env,cid,target_type,target_id,'payment',`${receipt_no} ${amount} ${m}${rest.reference?' ref '+rest.reference:''}`,by);
    const pay=uoPaymentSummary(total,await payFor(env,cid,target_type,target_id));
    await upOnEvent(env,c,cid,deps.waSend,'payment_receipt',{payment:rowPay(row)},cfg.currency);
    return json({payment:rowPay(row), pay});
  }
  if(path==='/umrah-ops/payments/reverse' && method==='POST'){
    if(!uoCan(role,'reverse')) return deny();
    const reason=String(body.reason||'').trim().slice(0,200);
    if(!reason) return json({error:'Give a reason for the reversal.'},400);
    const p=rowPay(await env.DB.prepare(`SELECT * FROM uo_payments WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!p) return json({error:'Payment not found'},404);
    if(p.reversed_at||p.reverses_id) return json({error:'Already reversed.'},400);
    if(p.target_type==='booking'){ const lk=await closedTrip(env,cid,{bookingId:p.target_id}); if(lk) return fail(lk); }
    const no=refOf('reversal',await nextNo(env,cid,'reversal'));
    const res=await env.DB.batch([
      env.DB.prepare(`UPDATE uo_payments SET reversed_at=?, reversed_by=? WHERE id=? AND reversed_at=''`).bind(ts,by,p.id),
      env.DB.prepare(`INSERT INTO uo_payments (client_id, receipt_no, kind, target_type, target_id, amount, method, paid_on, data_json, reverses_id, created_by, created_at) SELECT ?,?,'reversal',?,?,?,?,?,?,?,?,? WHERE changes()>0`)
        .bind(cid,no,p.target_type,p.target_id,-Math.abs(uoMoney(p.amount)),p.method,todayIso(),JSON.stringify({reason, original:p.receipt_no}),p.id,by,ts),
      auditStmt(env,cid,p.target_type,p.target_id,'payment_reversed',`${p.receipt_no} ${p.amount} — ${reason}`,by),
    ]);
    if(!res[0]?.meta?.changes) return json({error:'Already reversed.'},400);
    return json({ok:true});
  }

  /* refunds */
  if(path==='/umrah-ops/refunds' && method==='GET'){
    const st=q.get('status');
    const {results}=await env.DB.prepare(`SELECT * FROM uo_refunds WHERE client_id=?${st?' AND status=?':''} ORDER BY id DESC LIMIT 500`).bind(...[cid,...(st?[st]:[])]).all();
    const list=(results||[]).map(r=>hideCosts(rowRefund(r),role));
    const bIds=list.filter(r=>r.target_type==='booking').map(r=>Number(r.target_id)), vIds=list.filter(r=>r.target_type==='visa').map(r=>Number(r.target_id));
    const bl=bIds.length?(await env.DB.prepare(`SELECT id, ref, data_json FROM uo_bookings WHERE id IN (${bIds.join(',')})`).all()).results||[]:[];
    const vl=vIds.length?(await env.DB.prepare(`SELECT id, ref, full_name FROM uo_visas WHERE id IN (${vIds.join(',')})`).all()).results||[]:[];
    const lab=new Map([...bl.map(b=>['booking:'+b.id,`${b.ref} · ${J(b.data_json,{}).main_name||''}`]),...vl.map(v=>['visa:'+v.id,`${v.ref} · ${v.full_name}`])]);
    return json({refunds:list.map(r=>({...r,label:lab.get(`${r.target_type}:${r.target_id}`)||''})), can:uoCanMap(role)});
  }
  if(path==='/umrah-ops/refunds' && method==='POST'){
    if(!uoCan(role,'refund_request')) return deny();
    const type=body.target_type==='visa'?'visa':'booking', id=Number(body.target_id)||0;
    let total;
    if(type==='booking'){ const b=await env.DB.prepare(`SELECT total FROM uo_bookings WHERE id=? AND client_id=?`).bind(id,cid).first(); if(!b) return json({error:'Booking not found'},404); total=b.total;
      const lk=await closedTrip(env,cid,{bookingId:id}); if(lk) return fail(lk); }
    else{ const v=await loadVisa(id); if(!v) return json({error:'Visa not found'},404); if(v.booking_id) return json({error:'This visa was paid through its booking — raise the refund on the booking.'},400); total=v.total; }
    const pay=uoPaymentSummary(total,await payFor(env,cid,type,id));
    const open=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_refunds WHERE client_id=? AND target_type=? AND target_id=? AND status IN ('requested','approved')`).bind(cid,type,id).first();
    if(Number(open?.n)) return json({error:'A refund is already open for this one.'},400);
    const calc=uoRefundCalc(pay.net,body.deduction);
    if(!(calc.refundable>0)) return json({error:'Nothing to refund — no money received after deductions.'},400);
    const reason=String(body.reason||'').trim().slice(0,300); if(!reason) return json({error:'Give the reason for the refund.'},400);
    const data={reason, deduction_reason:String(body.deduction_reason||'').slice(0,200), supplier_refund_expected:uoMoney(body.supplier_refund_expected), supplier_refund_received:0};
    const row=await env.DB.prepare(`INSERT INTO uo_refunds (client_id, target_type, target_id, status, original, deduction, amount, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,'requested',?,?,?,?,?,?,?,?) RETURNING *`)
      .bind(cid,type,id,calc.original,calc.deduction,calc.refundable,JSON.stringify(data),by,ts,by,ts).first();
    await audit(env,cid,type,id,'refund_requested',`${calc.original} − ${calc.deduction} = ${calc.refundable} · ${reason}`,by);
    return json({refund:rowRefund(row)});
  }
  if(path==='/umrah-ops/refunds/action' && method==='POST'){
    const rf=rowRefund(await env.DB.prepare(`SELECT * FROM uo_refunds WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!rf) return json({error:'Refund not found'},404);
    if(rf.target_type==='booking'){ const lk=await closedTrip(env,cid,{bookingId:rf.target_id}); if(lk) return fail(lk); }
    const to={approve:'approved',reject:'rejected',pay:'paid',supplier:rf.status}[body.action];
    if(!to) return json({error:'Unknown action'},400);
    const data=J((await env.DB.prepare(`SELECT data_json FROM uo_refunds WHERE id=?`).bind(rf.id).first())?.data_json,{});
    if(body.action==='supplier'){
      if(!uoCan(role,'refund_pay')) return deny();
      data.supplier_refund_received=uoMoney(body.amount); data.supplier_refund_on=uoDay(body.on)||todayIso();
      await env.DB.prepare(`UPDATE uo_refunds SET data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(JSON.stringify(data),by,ts,rf.id).run();
      await audit(env,cid,rf.target_type,rf.target_id,'supplier_refund',`${data.supplier_refund_received}`,by);
      return json({ok:true});
    }
    if(!UO_REFUND_FLOW[rf.status]?.includes(to)) return json({error:`A ${rf.status} refund can't be ${to}.`},400);
    if(to==='approved'||to==='rejected'){
      if(!uoCan(role,'refund_approve')) return json({error:'Only a manager can approve or reject refunds.'},403);
      if(to==='approved' && body.amount!=null){ const a=uoMoney(body.amount); if(!(a>0)||a>rf.original) return json({error:'Approved amount must be between 0 and the amount received.'},400); rf.amount=a; }
      data[to+'_by']=by; data[to+'_at']=ts; if(body.note) data[to+'_note']=String(body.note).slice(0,200);
      await env.DB.prepare(`UPDATE uo_refunds SET status=?, amount=?, data_json=?, updated_by=?, updated_at=? WHERE id=? AND status=?`).bind(to,rf.amount,JSON.stringify(data),by,ts,rf.id,rf.status).run();
      await audit(env,cid,rf.target_type,rf.target_id,'refund_'+to,`${rf.amount}`,by);
      return json({ok:true});
    }
    if(!uoCan(role,'refund_pay')) return deny();
    const method2=String(body.method||'').slice(0,30); if(!cfg.payment_methods.includes(method2)) return json({error:'Choose how the refund was paid.'},400);
    let total;
    if(rf.target_type==='booking') total=(await env.DB.prepare(`SELECT total FROM uo_bookings WHERE id=?`).bind(rf.target_id).first())?.total||0;
    else total=(await env.DB.prepare(`SELECT total FROM uo_visas WHERE id=?`).bind(rf.target_id).first())?.total||0;
    const pay=uoPaymentSummary(total,await payFor(env,cid,rf.target_type,rf.target_id));
    if(rf.amount>pay.net) return json({error:`Only ${pay.net} is held for this — less than the refund of ${rf.amount}.`},400);
    const no=refOf('refund',await nextNo(env,cid,'refund'));
    const prow=await env.DB.prepare(`INSERT INTO uo_payments (client_id, receipt_no, kind, target_type, target_id, amount, method, paid_on, data_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
      .bind(cid,no,'refund',rf.target_type,rf.target_id,rf.amount,method2,uoDay(body.paid_on)||todayIso(),JSON.stringify({reference:String(body.reference||'').slice(0,80), refund_id:rf.id, in_words:uoAmountInWords(rf.amount,cfg.currency)}),by,ts).first();
    data.paid_by=by; data.paid_at=ts; data.credit_note=no;
    await env.DB.prepare(`UPDATE uo_refunds SET status='paid', payment_id=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(prow.id,JSON.stringify(data),by,ts,rf.id).run();
    await audit(env,cid,rf.target_type,rf.target_id,'refund_paid',`${no} ${rf.amount} ${method2}`,by);
    return json({ok:true, receipt_no:no});
  }

  /* exports */
  if(path==='/umrah-ops/export' && method==='GET'){
    const kind=q.get('kind')||'manifest';
    const K=UO_EXPORT_KINDS[kind]; if(!K) return json({error:'Unknown export'},400);
    if(K.financial ? !uoCan(role,'export_financial') : !uoCan(role,'export_manifest')) return deny();
    const B=await loadDepartureBundle(env,cid,q.get('departure_id'));
    if(!B) return json({error:'Departure not found'},404);
    const busId=Number(q.get('bus_id'))||0;
    const scope=busId?{...B, buses:B.buses.filter(b=>Number(b.id)===busId), bookings:B.bookings.filter(b=>Number(b.bus_id)===busId)}:B;
    const out=uoTripSheet(kind,{...scope,docTypes:cfg.plus.doc_types});
    if(out.error) return json({error:out.error},400);
    await audit(env,cid,'departure',B.departure.id,'exported',`${K.title}${busId?' · bus '+busId:''}`,by);
    return json({...out, kind, filename:`${kind}-${B.departure.depart_date}-${(B.departure.package||'').replace(/\W+/g,'_')}`});
  }
  if(path==='/umrah-ops/audit' && method==='GET'){
    const e=String(q.get('entity')||''), id=Number(q.get('id'))||0;
    if(!uoCan(role,'audit') && !['booking','visa'].includes(e)) return deny();
    const {results}=e?await env.DB.prepare(`SELECT * FROM uo_audit WHERE client_id=? AND entity=? AND entity_id=? ORDER BY id DESC LIMIT 200`).bind(cid,e,id).all()
      :await env.DB.prepare(`SELECT * FROM uo_audit WHERE client_id=? ORDER BY id DESC LIMIT 300`).bind(cid).all();
    return json({audit:results||[]});
  }
  return json({error:'Not found'},404);
}
