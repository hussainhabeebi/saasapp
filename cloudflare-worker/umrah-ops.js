import {plusConfig} from './umrah-plus.js';
/* ═══════════════════════════════════════════════════════════════════════════
   🕌 UMRAH & VISA OPS — an add-on module of the Travel Agency module.
   Off for every account until it is activated in Travel Agency → 🧩 Modules
   (CLIENTS.umrah_ops_enabled = 'Yes'), and only offered while the Travel Agency module itself is on
   (CLIENTS.ta_enabled = 'Yes'). Nothing here changes any other screen of the CRM.

   What it adds (Phase 1 of a scheduled-bus Umrah + visa operation):
     • departures (date + package) with one or more buses: total capacity vs. the seats allocated
       to this agency, so seats sold can never pass the allocation — the check runs inside a single
       SQL statement on the server, so two staff booking the last seat at once can't both win;
     • bookings: one reference, one row per traveller (adult / child / infant, chargeable or free,
       needs a seat or not), temporary holds that expire, a waiting list, cancel and transfer;
     • visa applications with three independent statuses (visa / payment / delivery), instant
       issue (pending → received), rejection to a separate queue, resubmission as a linked attempt;
     • receipts (auto-numbered, several per booking or visa), reversals instead of deletes, refunds
       with manager approval;
     • one-click trip sheets: operator manifest (no money), internal trip sheet, rooming list,
       pending list, final departure list and a trip summary.
   Roles inside the module (manager / operations / sales / accounts) decide who sees costs and
   profit and who may approve. This file is pure (no I/O) so it is unit-tested without a network;
   storage and routes are in umrah-ops-routes.js.
   ═══════════════════════════════════════════════════════════════════════════ */

const yes=v=>String(v||'').trim().toLowerCase()==='yes';
const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const clipLong=(v,n=2000)=>String(v??'').trim().slice(0,n);
const ISO=/^\d{4}-\d{2}-\d{2}$/;
export const uoDay=v=>{ const s=String(v||'').trim().slice(0,10); return ISO.test(s)?s:''; };
const TIME=/^\d{2}:\d{2}$/;
const time=v=>{ const s=String(v||'').trim().slice(0,5); return TIME.test(s)?s:''; };
export const uoMoney=v=>{ const n=Number(v); return Number.isFinite(n)?Math.round(n*100)/100:0; };
const posMoney=v=>Math.max(0,uoMoney(v));
const int=(v,min=0,max=100000)=>{ const n=Math.floor(Number(v)); return Number.isFinite(n)?Math.min(max,Math.max(min,n)):min; };

/* ── activation ── */
export function uoAvailable(c){ return String(c?.ta_enabled||'')==='Yes'; }
export function uoOn(c){ return uoAvailable(c) && yes(c?.umrah_ops_enabled); }

export const UO_DEFAULT_CONFIG={
  currency:'QAR',
  hold_minutes:30,
  standard_target:40,
  vip_target:20,
  packages:['5 days','7 days','10 days','7 days VIP','Special'],
  visa_types:['Saudi Umrah','Saudi multiple entry','UAE tourist','Qatar Hayya','UK assistance','USA assistance','China assistance'],
  payment_methods:['Cash','Fawran','Bank transfer','Card','Cheque'],
  roles:{},
};
export function uoCurrency(c,cfg){
  const crm=String(c?.deal_currency||'').trim().toUpperCase().slice(0,6);
  if(crm) return crm;
  let own=cfg?.currency; if(own==null){ try{ own=JSON.parse(c?.umrah_ops_config||'{}').currency; }catch(e){} }
  return clip(own||UO_DEFAULT_CONFIG.currency,6).toUpperCase()||'QAR';
}
export function uoConfig(c){
  let cfg={}; try{ cfg=JSON.parse(c?.umrah_ops_config||'{}')||{}; }catch(e){ cfg={}; }
  const list=(v,d,n=60)=>{ const a=Array.isArray(v)?[...new Set(v.map(x=>clip(x,n)).filter(Boolean))].slice(0,40):[]; return a.length?a:d.slice(); };
  const roles={};
  if(cfg.roles&&typeof cfg.roles==='object') for(const [e,r] of Object.entries(cfg.roles)){
    const em=String(e||'').trim().toLowerCase();
    if(em.includes('@') && UO_ROLES.includes(r)) roles[em]=r;
  }
  return {
    // One currency for the whole account: the CRM's deal currency (CRM Settings). The module's own
    // stored value is only a fallback for accounts that never set one in the CRM.
    currency:uoCurrency(c,cfg),
    currency_source:String(c?.deal_currency||'').trim()?'crm':'umrah',
    hold_minutes:int(cfg.hold_minutes??UO_DEFAULT_CONFIG.hold_minutes,5,7*24*60),
    standard_target:int(cfg.standard_target??UO_DEFAULT_CONFIG.standard_target,0,500),
    vip_target:int(cfg.vip_target??UO_DEFAULT_CONFIG.vip_target,0,500),
    packages:list(cfg.packages,UO_DEFAULT_CONFIG.packages),
    visa_types:list(cfg.visa_types,UO_DEFAULT_CONFIG.visa_types),
    payment_methods:list(cfg.payment_methods,UO_DEFAULT_CONFIG.payment_methods,30),
    roles,
    plus:plusConfig(cfg.plus),
  };
}

/* ── roles ── */
export const UO_ROLES=['manager','operations','sales','accounts'];
export const UO_ROLE_LABELS={manager:'Management',operations:'Operations',sales:'Sales',accounts:'Accounts'};
const ALL=UO_ROLES;
export const UO_CAN={
  view_costs:['manager','accounts'],
  departures:['manager','operations'],
  bookings:['manager','operations','sales'],
  visas_create:['manager','operations','sales'],
  visas_process:['manager','operations'],
  visa_release_unpaid:['manager'],
  receipts:['manager','accounts','sales'],
  reverse:['manager','accounts'],
  refund_request:ALL,
  refund_approve:['manager'],
  refund_pay:['manager','accounts'],
  price_override:['manager'],
  trip_close:['manager'],
  export_manifest:ALL,
  export_financial:['manager','accounts'],
  readiness:['manager','operations'],
  delete:['manager'],
  settings:['manager'],
  audit:['manager'],
};
// Account owner (and internal sessions with no email) = manager. Then the module's own role list,
// then the CRM role: admin / general manager = manager. Everyone else starts as Sales.
export function uoRoleFor(c,email,cfg=uoConfig(c)){
  const e=String(email||'').trim().toLowerCase();
  if(!e || e===String(c?.authentik_email||'').trim().toLowerCase()) return 'manager';
  if(cfg.roles[e]) return cfg.roles[e];
  let perms={}; try{ perms=JSON.parse(c?.team_permissions||'{}')||{}; }catch(err){}
  const key=Object.keys(perms).find(k=>k.trim().toLowerCase()===e);
  const crm=key?perms[key]?.role:'';
  return ['admin','general_manager'].includes(crm)?'manager':'sales';
}
export function uoCan(role,cap){ return !!UO_CAN[cap]?.includes(role); }
export function uoCanMap(role){ return Object.fromEntries(Object.keys(UO_CAN).map(k=>[k,uoCan(role,k)])); }
// Who may switch the module on or off: the owner, or a CRM admin / general manager.
export function uoCanActivate(c,email){
  const e=String(email||'').trim().toLowerCase();
  if(!e || e===String(c?.authentik_email||'').trim().toLowerCase()) return true;
  let perms={}; try{ perms=JSON.parse(c?.team_permissions||'{}')||{}; }catch(err){}
  const key=Object.keys(perms).find(k=>k.trim().toLowerCase()===e);
  return ['admin','general_manager'].includes(key?perms[key]?.role:'');
}
export function uoSettingsPatch(body,c){
  const enabled=body?.enabled===true||yes(body?.enabled);
  if(enabled && !uoAvailable(c)) return {error:'Turn on the Travel Agency module first.'};
  const cur=uoConfig(c);
  const next=body?.config&&typeof body.config==='object'?uoConfig({umrah_ops_config:JSON.stringify({...cur,...body.config})}):cur;
  const fields={umrah_ops_enabled:enabled?'Yes':'No', umrah_ops_config:JSON.stringify(next)};
  // 💼 Umrah Finance (Phase 2) has its own switch and needs Umrah Ops on; switching Ops off turns it off.
  if('finance_enabled' in (body||{})){
    const fin=body.finance_enabled===true||yes(body.finance_enabled);
    if(fin && !enabled) return {error:'Activate Umrah & Visa Ops first.'};
    fields.umrah_finance_enabled=fin?'Yes':'No';
  }else if(!enabled && yes(c?.umrah_finance_enabled)) fields.umrah_finance_enabled='No';
  // 🧰 Umrah Pro tools (Phase 3): same pattern — its own switch, needs Umrah Ops on.
  if('pro_enabled' in (body||{})){
    const pro=body.pro_enabled===true||yes(body.pro_enabled);
    if(pro && !enabled) return {error:'Activate Umrah & Visa Ops first.'};
    fields.umrah_pro_enabled=pro?'Yes':'No';
  }else if(!enabled && yes(c?.umrah_pro_enabled)) fields.umrah_pro_enabled='No';
  return {fields};
}

/* ── departures & buses ── */
export const UO_DEPARTURE_STATUSES=['open','closed','departed','completed','cancelled'];
export const UO_BUS_TYPES={standard:45, vip:25, custom:0};
const DEP_TEXT={code:40,package:60,pickup:200,makkah_hotel:120,madinah_hotel:120,makkah_distance:60,madinah_distance:60,
  default_visa_type:60,hamla:120,guide_name:80,guide_phone:30,ameer_name:80,ameer_phone:30,report_time:5,depart_time:5};
const DEP_MONEY=['rate_adult','rate_child','rate_infant','visa_rate','visa_cost','room_surcharge','cost_per_pax','hamla_share_per_pax','hamla_share_per_trip'];
export const UO_COST_FIELDS=['visa_cost','cost_per_pax','hamla_share_per_pax','hamla_share_per_trip'];
export function uoCleanDeparture(b,prev={}){
  const o={...prev};
  for(const [k,n] of Object.entries(DEP_TEXT)) if(k in b) o[k]=k.endsWith('_time')?time(b[k]):clip(b[k],n);
  for(const k of DEP_MONEY) if(k in b) o[k]=posMoney(b[k]);
  for(const k of ['depart_date','return_date']) if(k in b) o[k]=uoDay(b[k]);
  for(const k of ['makkah_nights','madinah_nights']) if(k in b) o[k]=int(b[k],0,60);
  if('target_pax' in b) o.target_pax=int(b.target_pax,0,1000);
  if('itinerary' in b) o.itinerary=clipLong(b.itinerary,4000);
  if('notes' in b) o.notes=clipLong(b.notes,2000);
  if('status' in b) o.status=UO_DEPARTURE_STATUSES.includes(b.status)?b.status:'open';
  o.status=o.status||'open';
  if(!o.depart_date) return {error:'Departure date is required.'};
  if(!o.package) return {error:'Package is required.'};
  if(o.return_date && o.return_date<o.depart_date) return {error:'Return date is before the departure date.'};
  return {departure:o};
}
export function uoCleanBus(b,prev={}){
  const o={...prev};
  if('label' in b) o.label=clip(b.label,40);
  if('bus_type' in b) o.bus_type=Object.hasOwn(UO_BUS_TYPES,b.bus_type)?b.bus_type:'custom';
  o.bus_type=o.bus_type||'standard';
  if('capacity' in b) o.capacity=int(b.capacity,1,200);
  if(!o.capacity) o.capacity=UO_BUS_TYPES[o.bus_type]||45;
  if('allocated' in b && b.allocated!==''&&b.allocated!=null) o.allocated=int(b.allocated,0,200);
  if(o.allocated==null) o.allocated=o.capacity;
  if(o.allocated>o.capacity) return {error:'Seats allocated to you can\'t be more than the bus capacity.'};
  if('registration' in b) o.registration=clip(b.registration,30);
  if('notes' in b) o.notes=clipLong(b.notes,1000);
  if('target_pax' in b) o.target_pax=b.target_pax===''||b.target_pax==null?null:int(b.target_pax,0,200);
  o.label=o.label||(o.bus_type==='vip'?'VIP bus':'Bus');
  return {bus:o};
}
// Sales target for a bus: its own value, else the account default by bus type.
export function uoBusTarget(bus,cfg){
  if(bus?.target_pax!=null && bus.target_pax!=='') return Number(bus.target_pax)||0;
  return bus?.bus_type==='vip'?cfg.vip_target:cfg.standard_target;
}

/* ── bookings & passengers ── */
export const UO_BOOKING_STATUSES=['hold','confirmed','waitlist','cancelled','expired'];
export const UO_GROUP_TYPES=['family','bachelor','group'];
export const UO_PAX_TYPES=['adult','child','infant'];
export const UO_VISA_NEEDS=['required','existing','none'];
export const UO_GENDERS=['','male','female'];
export const UO_RELATIONS=['','main','spouse','son','daughter','father','mother','brother','sister','relative','friend','other'];
export const uoPassportKey=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,20);
export const uoPhoneKey=v=>String(v||'').replace(/\D/g,'').slice(-12);

export function uoCleanPassenger(p,i=0){
  const pax_type=UO_PAX_TYPES.includes(p?.pax_type)?p.pax_type:'adult';
  const o={
    id:Number(p?.id)||null,
    seq:i,
    full_name:clip(p?.full_name,120),
    passport_no:uoPassportKey(p?.passport_no),
    passport_expiry:uoDay(p?.passport_expiry),
    nationality:clip(p?.nationality,60),
    gender:UO_GENDERS.includes(p?.gender)?p.gender:'',
    dob:uoDay(p?.dob),
    relationship:UO_RELATIONS.includes(p?.relationship)?p.relationship:'',
    pax_type,
    // Infants travel free on a lap by default; a child is charged unless marked free.
    chargeable:p?.chargeable==null?pax_type!=='infant':!!p.chargeable&&p.chargeable!=='false'&&p.chargeable!==0,
    needs_seat:p?.needs_seat==null?pax_type!=='infant':!!p.needs_seat&&p.needs_seat!=='false'&&p.needs_seat!==0,
    visa_need:UO_VISA_NEEDS.includes(p?.visa_need)?p.visa_need:'required',
    visa_number:clip(p?.visa_number,40),
    // Visa type and selling price for this traveller (blank price = the trip's / agent's visa rate).
    visa_type:clip(p?.visa_type,60),
    visa_price:p?.visa_price===''||p?.visa_price==null?null:posMoney(p.visa_price),
    qid:clip(p?.qid,20),
    qid_expiry:uoDay(p?.qid_expiry),
    // Emergency information for the Ameer on trip day.
    blood_group:['','A+','A-','B+','B-','AB+','AB-','O+','O-'].includes(p?.blood_group)?p.blood_group:'',
    emergency_contact:clip(p?.emergency_contact,80),
    medical_notes:clip(p?.medical_notes,300),
    passport_scan_key:/^scans\/\d+\/[0-9a-f]{24}\.[a-z]{2,4}$/.test(String(p?.passport_scan_key||''))?String(p.passport_scan_key):'',
    phone:clip(p?.phone,30),
    seat_no:clip(p?.seat_no,8),
    room:clip(p?.room,30),
    room_type:['','sharing','family','double','triple','quad'].includes(p?.room_type)?p.room_type:'',
    notes:clip(p?.notes,300),
    pp_profile_id:Number(p?.pp_profile_id)||null,
  };
  if(!o.full_name) return {error:`Traveller ${i+1}: full name (as on passport) is required.`};
  return {passenger:o};
}
export function uoCleanPassengers(list){
  if(!Array.isArray(list)||!list.length) return {error:'Add at least one traveller.'};
  if(list.length>120) return {error:'Too many travellers in one booking (max 120).'};
  const out=[], seen=new Set();
  for(let i=0;i<list.length;i++){
    const r=uoCleanPassenger(list[i],i);
    if(r.error) return r;
    if(r.passenger.passport_no){
      if(seen.has(r.passenger.passport_no)) return {error:`Passport ${r.passenger.passport_no} is entered twice in this booking.`};
      seen.add(r.passenger.passport_no);
    }
    out.push(r.passenger);
  }
  return {passengers:out};
}
export function uoCleanBookingHead(b,prev={}){
  const o={...prev};
  for(const [k,n] of Object.entries({main_name:120,main_phone:30,source:60,staff:120,b2b_account:120,notes:1000,special_requests:500})) if(k in b) o[k]=clip(b[k],n);
  if('group_type' in b) o.group_type=UO_GROUP_TYPES.includes(b.group_type)?b.group_type:'family';
  o.group_type=o.group_type||'family';
  if('lead_id' in b) o.lead_id=Number(b.lead_id)||null;
  for(const k of ['discount','surcharge']) if(k in b) o[k]=posMoney(b[k]);
  if('override_total' in b) o.override_total=b.override_total===''||b.override_total==null?null:posMoney(b.override_total);
  if('override_reason' in b) o.override_reason=clip(b.override_reason,200);
  // Customer agreed to automated WhatsApp updates (Umrah Pro tools).
  if('wa_consent' in b) o.wa_consent=b.wa_consent===true||b.wa_consent==='true'||b.wa_consent==='on'||yes(b.wa_consent);
  return {head:o};
}
// Counts and price of a booking from its travellers and the departure's rates.
export function uoBookingPrice(passengers,dep,{discount=0,surcharge=0,override_total=null}={}){
  const active=passengers.filter(p=>p.status!=='cancelled');
  const n=t=>active.filter(p=>p.pax_type===t).length;
  const rate=t=>t==='adult'?uoMoney(dep?.rate_adult):t==='child'?uoMoney(dep?.rate_child||dep?.rate_adult):uoMoney(dep?.rate_infant);
  const chargeableList=active.filter(p=>p.chargeable);
  const package_amount=uoMoney(chargeableList.reduce((s,p)=>s+rate(p.pax_type),0));
  const visaList=active.filter(p=>p.visa_need==='required'), visas=visaList.length;
  const visa_amount=uoMoney(visaList.reduce((s,p)=>s+(p.visa_price!=null?uoMoney(p.visa_price):uoMoney(dep?.visa_rate)),0));
  const computed=uoMoney(package_amount+visa_amount+uoMoney(surcharge)-uoMoney(discount));
  const total=override_total!=null?uoMoney(override_total):Math.max(0,computed);
  return {adults:n('adult'), children:n('child'), infants:n('infant'), pax:active.length,
    seats:active.filter(p=>p.needs_seat).length, chargeable:chargeableList.length, visas,
    package_amount, visa_amount, surcharge:uoMoney(surcharge), discount:uoMoney(discount), computed_total:Math.max(0,computed), total};
}
// Seats a bus has sold or holds right now: confirmed bookings plus holds that haven't expired.
export function uoSeatsUsed(bookings,busId,nowIso,exceptId=null){
  return bookings.filter(b=>Number(b.bus_id)===Number(busId) && Number(b.id)!==Number(exceptId)
    && (b.status==='confirmed' || (b.status==='hold' && String(b.hold_expires_at||'')>nowIso)))
    .reduce((s,b)=>s+(Number(b.seats)||0),0);
}
export function uoBusStats(bus,bookings,nowIso){
  const mine=bookings.filter(b=>Number(b.bus_id)===Number(bus.id));
  const confirmed=mine.filter(b=>b.status==='confirmed').reduce((s,b)=>s+(Number(b.seats)||0),0);
  const held=mine.filter(b=>b.status==='hold'&&String(b.hold_expires_at||'')>nowIso).reduce((s,b)=>s+(Number(b.seats)||0),0);
  const waitlist=mine.filter(b=>b.status==='waitlist').reduce((s,b)=>s+(Number(b.seats)||0),0);
  const pax=mine.filter(b=>b.status==='confirmed').reduce((s,b)=>s+(Number(b.pax)||0),0);
  const allocated=Number(bus.allocated)||0;
  return {capacity:Number(bus.capacity)||0, allocated, others:Math.max(0,(Number(bus.capacity)||0)-allocated),
    confirmed, held, waitlist, pax, available:Math.max(0,allocated-confirmed-held), full:allocated-confirmed-held<=0};
}

/* ── payments ── */
export const UO_PAYMENT_KINDS=['receipt','refund'];
export function uoCleanPayment(b,cfg){
  const amount=uoMoney(b?.amount);
  if(!(amount>0)) return {error:'Amount must be more than 0.'};
  const method=clip(b?.method,30);
  if(!method) return {error:'Choose how it was paid.'};
  if(cfg && !cfg.payment_methods.includes(method)) return {error:'Unknown payment method.'};
  const target_type=['booking','visa'].includes(b?.target_type)?b.target_type:'';
  const target_id=Number(b?.target_id)||0;
  if(!target_type||!target_id) return {error:'Choose a booking or visa.'};
  return {payment:{target_type,target_id,amount,method,bank:clip(b?.bank,60),reference:clip(b?.reference,80),
    paid_on:uoDay(b?.paid_on)||'',stage:['advance','partial','full'].includes(b?.stage)?b.stage:'',remarks:clip(b?.remarks,300)}};
}
// Payment state of a booking / visa from its money rows (reversed rows don't count).
export function uoPaymentSummary(total,payments){
  const live=(payments||[]).filter(p=>!p.reversed_at && !p.reverses_id);
  const received=uoMoney(live.filter(p=>p.kind==='receipt').reduce((s,p)=>s+uoMoney(p.amount),0));
  const refunded=uoMoney(live.filter(p=>p.kind==='refund').reduce((s,p)=>s+uoMoney(p.amount),0));
  const net=uoMoney(received-refunded);
  const t=uoMoney(total);
  const balance=uoMoney(t-net);
  let status;
  if(t<=0) status=net>0?'credit':'paid';
  else if(net<=0) status='unpaid';
  else if(net<t) status='partial';
  else status=net>t?'overpaid':'paid';
  return {total:t,received,refunded,net,balance:Math.max(0,balance),credit:Math.max(0,-balance),status};
}

/* ── refunds ── */
export function uoRefundCalc(paid,deduction){
  const p=posMoney(paid), d=Math.min(p,posMoney(deduction));
  return {original:p, deduction:d, refundable:uoMoney(p-d)};
}
export const UO_REFUND_FLOW={requested:['approved','rejected'], approved:['paid','rejected'], paid:[], rejected:[]};

/* ── visas ── */
export const UO_VISA_STATUSES=['pending','submitted','awaiting','received','rejected','cancelled'];
export const UO_VISA_LABELS={pending:'Pending to process',submitted:'Processed / submitted',awaiting:'Awaiting visa',received:'Visa received',rejected:'Rejected',cancelled:'Cancelled'};
export const UO_VISA_FLOW=['pending','submitted','awaiting','received'];
export const UO_DELIVERY_STATUSES=['not_sent','on_hold','sent'];
export const UO_VISA_TS={submitted:'submitted_at',awaiting:'awaiting_at',received:'received_at',rejected:'rejected_at',cancelled:'cancelled_at'};
// Forward any number of steps (pending → received is the instant visa), back one step to correct a
// mistake, or out to rejected / cancelled from anywhere before the visa is received.
export function uoVisaTransition(from,to,fields={}){
  if(!UO_VISA_STATUSES.includes(to)) return {error:'Unknown visa status.'};
  if(from===to) return {ok:true};
  if(['rejected','cancelled'].includes(from)) return {error:'This application is closed. Resubmit it as a new attempt instead.'};
  if(to==='rejected'||to==='cancelled'){
    if(from==='received') return {error:'The visa is already received — cancel it through a refund instead.'};
    if(to==='rejected' && !clip(fields.rejection_reason)) return {error:'Add the rejection reason.'};
    return {ok:true};
  }
  const a=UO_VISA_FLOW.indexOf(from), b=UO_VISA_FLOW.indexOf(to);
  if(b<a-1) return {error:'A visa can only go back one step.'};
  if(to==='received' && !clip(fields.visa_number)) return {error:'Enter the visa number to mark it received.'};
  return {ok:true};
}
export function uoCleanVisa(b,prev={}){
  const o={...prev};
  if('passport_scan_key' in b) o.passport_scan_key=/^scans\/\d+\/[0-9a-f]{24}\.[a-z]{2,4}$/.test(String(b.passport_scan_key||''))?String(b.passport_scan_key):'';
  for(const [k,n] of Object.entries({full_name:120,nationality:60,visa_type:60,supplier:80,app_ref:60,staff:120,b2b_account:120,
    visa_number:40,rejection_reason:300,notes:1000,qid:20,phone:30})) if(k in b) o[k]=clip(b[k],n);
  if('passport_no' in b) o.passport_no=uoPassportKey(b.passport_no);
  if('gender' in b) o.gender=UO_GENDERS.includes(b.gender)?b.gender:'';
  for(const k of ['dob','passport_expiry','qid_expiry','valid_until','booked_on']) if(k in b) o[k]=uoDay(b[k]);
  for(const k of ['price','cost','discount']) if(k in b) o[k]=posMoney(b[k]);
  if('wa_consent' in b) o.wa_consent=b.wa_consent===true||b.wa_consent==='true'||b.wa_consent==='on'||yes(b.wa_consent);
  if(!o.full_name) return {error:'Applicant name is required.'};
  if(!o.visa_type) return {error:'Choose the visa type.'};
  return {visa:o};
}
// Unpaid visa release: allowed for a fully paid visa, or by someone who may approve it.
// creditOk: a B2B agent with a credit account (Umrah Finance) may receive it before paying.
export function uoCanRelease(pay,role,creditOk=false){
  if(pay.status==='paid'||pay.status==='overpaid'||pay.balance<=0) return {ok:true};
  if(creditOk) return {ok:true, on_credit:true};
  if(uoCan(role,'visa_release_unpaid')) return {ok:true, approved_unpaid:true};
  return {error:`Balance of ${pay.balance} is unpaid. A manager must approve sending an unpaid visa.`};
}

/* ── travel readiness ── */
export function uoAddMonths(iso,m){
  const d=new Date(iso+'T00:00:00Z'); if(isNaN(d)) return '';
  d.setUTCMonth(d.getUTCMonth()+m); return d.toISOString().slice(0,10);
}
export function uoPassengerIssues(p,visa,dep){
  const out=[];
  if(!p.passport_no) out.push('Passport number');
  if(!p.passport_expiry) out.push('Passport expiry');
  else{
    const need=uoAddMonths(dep?.return_date||dep?.depart_date||'',6);
    if(need && p.passport_expiry<need) out.push('Passport valid < 6 months after return');
  }
  if(!p.nationality) out.push('Nationality');
  if(!p.gender) out.push('Gender');
  if(!p.dob) out.push('Date of birth');
  if(p.visa_need==='required' && !(visa&&visa.visa_status==='received')) out.push('Visa not received');
  if(p.visa_need==='existing' && !p.visa_number) out.push('Existing visa number');
  return out;
}
export function uoBookingReadiness(booking,passengers,visasByPassenger,dep,pay){
  const rows=passengers.filter(p=>p.status!=='cancelled').map(p=>({id:p.id, name:p.full_name, issues:uoPassengerIssues(p,visasByPassenger.get(p.id),dep)}));
  const issues=rows.flatMap(r=>r.issues.map(i=>`${r.name}: ${i}`));
  if(pay && pay.balance>0) issues.push(`Balance due ${pay.balance}`);
  if(booking.status!=='confirmed') issues.push('Booking is not confirmed');
  return {ready:!issues.length, issues, passengers:rows};
}

/* ── trip sheets ── */
const FIN_MANIFEST=['Booking ref','Group size','Family / bachelor','Relationship','Adult / child / infant','Seat','Room','Booking source','Package price','Visa price','Paid','Balance','Remarks'];
export const UO_EXPORT_KINDS={
  manifest:{title:'Passenger manifest', financial:false},
  internal:{title:'Trip sheet (internal)', financial:true},
  seats:{title:'Seat / family list', financial:false},
  rooming:{title:'Hotel rooming list', financial:false},
  pending:{title:'Pending visa / payment list', financial:false},
  final:{title:'Final departure list', financial:false},
  summary:{title:'Trip summary', financial:true},
  emergency:{title:'Emergency & medical list', financial:false},
  documents:{title:'Documents checklist', financial:false},
};
const cap=s=>s?s.charAt(0).toUpperCase()+s.slice(1):'';
// One row per traveller, grouped by booking. Booking-level money (package / visa / paid / balance)
// is written on the first row of each booking only, so a column total is the real total.
export function uoTripSheet(kind,{departure,buses,bookings,passengers,visas,payBy,docTypes=[]}){
  const K=UO_EXPORT_KINDS[kind]; if(!K) return {error:'Unknown export.'};
  const busById=new Map(buses.map(b=>[Number(b.id),b]));
  const visaByP=new Map(visas.filter(v=>v.passenger_id&&!['rejected','cancelled'].includes(v.visa_status)).map(v=>[Number(v.passenger_id),v]));
  // Linked family bookings stay next to each other (ordered by the family's first booking ref).
  const famFirst=new Map(); for(const b of [...bookings].sort((a,b)=>String(a.ref).localeCompare(String(b.ref)))) if(b.family_key&&!famFirst.has(b.family_key)) famFirst.set(b.family_key,String(b.ref));
  const ordKey=b=>(b.family_key&&famFirst.get(b.family_key))||String(b.ref);
  const live=bookings.filter(b=>b.status==='confirmed').sort((a,b)=>ordKey(a).localeCompare(ordKey(b))||String(a.ref).localeCompare(String(b.ref)));
  const paxOf=b=>passengers.filter(p=>Number(p.booking_id)===Number(b.id)&&p.status!=='cancelled').sort((x,y)=>(x.seq||0)-(y.seq||0));
  const busLabel=b=>{ const bus=busById.get(Number(b.bus_id)); return bus?(bus.label+(bus.registration?` (${bus.registration})`:'')):''; };
  const title=`${K.title} — ${departure.package} ${departure.depart_date}${buses.length===1?' · '+busLabel({bus_id:buses[0].id}):''}`;
  if(kind==='summary') return {title, columns:['Metric','Value'], rows:uoTripSummaryRows({departure,buses,bookings,passengers,visas,payBy})};
  if(kind==='rooming'){
    const rows=[]; let sl=0;
    const all=live.flatMap(b=>paxOf(b).map(p=>({b,p})));
    const byRoom=new Map();
    for(const x of all){ const k=x.p.room||`(no room) ${x.b.ref}`; if(!byRoom.has(k)) byRoom.set(k,[]); byRoom.get(k).push(x); }
    for(const [room,list] of [...byRoom.entries()].sort((a,b)=>a[0].localeCompare(b[0]))){
      list.forEach((x,i)=>rows.push([++sl, i===0?room:'', i===0?cap(x.p.room_type):'', x.p.full_name, cap(x.p.gender), cap(x.p.pax_type), x.b.ref, x.b.special_requests||'']));
    }
    return {title, columns:['Sl. No.','Room','Room type','Full name','Gender','Adult / child / infant','Booking ref','Special requests'], rows};
  }
  if(kind==='seats'){
    const rows=[]; let sl=0;
    for(const b of live){ const ps=paxOf(b); ps.forEach((p,i)=>rows.push([++sl, p.seat_no||'', p.full_name, i===0?b.ref:'', i===0?ps.length:'', i===0?cap(b.group_type):'', i===0?(b.family_name||''):'', cap(p.relationship), cap(p.pax_type), p.needs_seat?'Yes':'No (lap)', busLabel(b)])); }
    return {title, columns:['Sl. No.','Seat','Full name','Booking ref','Group size','Family / bachelor','Family group','Relationship','Adult / child / infant','Needs seat','Bus'], rows};
  }
  if(kind==='emergency'){
    const rows=[]; let sl=0;
    for(const b of live) for(const p of paxOf(b)) rows.push([++sl, p.full_name, p.seat_no||'', p.room||'', p.blood_group||'', p.medical_notes||'', p.emergency_contact||'', p.phone||b.main_phone||'', b.ref, b.family_name||'', busLabel(b)]);
    return {title, columns:['Sl. No.','Full name','Seat','Room','Blood group','Medical notes','Emergency contact','Mobile','Booking ref','Family group','Bus'], rows};
  }
  if(kind==='documents'){
    const rows=[]; let sl=0;
    for(const b of live) for(const p of paxOf(b)){ const d=p.docs||{}; rows.push([++sl, p.full_name, b.ref, b.main_phone||p.phone||'', ...docTypes.map(t=>d[t]?'✓':'—'), docTypes.filter(t=>!d[t]).join(', ')]); }
    return {title, columns:['Sl. No.','Full name','Booking ref','Contact',...docTypes,'Missing'], rows};
  }
  if(kind==='pending'){
    const rows=[]; let sl=0;
    for(const b of bookings.filter(x=>['confirmed','hold'].includes(x.status))){
      const pay=payBy.get(Number(b.id));
      for(const p of paxOf(b)){
        const issues=uoPassengerIssues(p,visaByP.get(Number(p.id)),departure);
        if(!issues.length && !(pay&&pay.balance>0)) continue;
        rows.push([++sl, p.full_name, b.ref, b.main_phone||p.phone||'', issues.join('; '), pay?cap(pay.status):'', b.staff||'']);
      }
    }
    return {title, columns:['Sl. No.','Full name','Booking ref','Contact','Missing','Payment','Staff'], rows};
  }
  const manifestCols=['Sl. No.','Full name','Passport number','Passport expiry','Visa number','Visa type','Nationality','Gender','Date of birth','Contact number','Trip date','Bus'];
  const fin=kind==='internal';
  const rows=[]; let sl=0;
  for(const b of live){
    if(kind==='final' && !b.ready_confirmed_at) continue;
    const ps=paxOf(b), pay=payBy.get(Number(b.id));
    ps.forEach((p,i)=>{
      const v=visaByP.get(Number(p.id));
      const row=[++sl, p.full_name, p.passport_no, p.passport_expiry, v?.visa_number||p.visa_number||'', v?.visa_type||(p.visa_need==='existing'?'Existing':''),
        p.nationality, cap(p.gender), p.dob, p.phone||(i===0?b.main_phone:'')||'', departure.depart_date, busLabel(b)];
      if(fin){
        const first=i===0;
        row.push(b.ref, first?ps.length:'', first?cap(b.group_type):'', cap(p.relationship), cap(p.pax_type), p.seat_no||'', p.room||'', first?(b.source||''):'',
          first?uoMoney(b.package_amount):'', first?uoMoney(b.visa_amount):'', first?(pay?pay.net:0):'', first?(pay?pay.balance:uoMoney(b.total)):'', first?(b.notes||''):'');
      }
      rows.push(row);
    });
  }
  return {title, columns:fin?[...manifestCols,...FIN_MANIFEST]:manifestCols, rows};
}
export function uoTripSummaryRows({departure,buses,bookings,passengers,visas,payBy}){
  const conf=bookings.filter(b=>b.status==='confirmed');
  const confIds=new Set(conf.map(b=>Number(b.id)));
  const pax=passengers.filter(p=>confIds.has(Number(p.booking_id))&&p.status!=='cancelled');
  const cap=buses.reduce((s,b)=>s+(Number(b.capacity)||0),0), alloc=buses.reduce((s,b)=>s+(Number(b.allocated)||0),0);
  const seats=conf.reduce((s,b)=>s+(Number(b.seats)||0),0);
  const vis=visas.filter(v=>v.passenger_id&&pax.some(p=>Number(p.id)===Number(v.passenger_id))&&!['rejected','cancelled'].includes(v.visa_status));
  const visDone=vis.filter(v=>v.visa_status==='received').length;
  const sales=uoMoney(conf.reduce((s,b)=>s+uoMoney(b.total),0));
  const collected=uoMoney(conf.reduce((s,b)=>s+(payBy.get(Number(b.id))?.net||0),0));
  const outstanding=uoMoney(conf.reduce((s,b)=>s+(payBy.get(Number(b.id))?.balance??uoMoney(b.total)),0));
  const direct=uoMoney(pax.length*uoMoney(departure.cost_per_pax)+vis.length*uoMoney(departure.visa_cost));
  const hamla=uoMoney(pax.length*uoMoney(departure.hamla_share_per_pax));
  return [
    ['Capacity / allocated / sold seats / available', `${cap} / ${alloc} / ${seats} / ${Math.max(0,alloc-seats)}`],
    ['Own passengers', pax.length],
    ['Visa completed / pending', `${visDone} / ${vis.length-visDone}`],
    ['Package + visa sales', sales],
    ['Collected / outstanding', `${collected} / ${outstanding}`],
    ['Direct costs (estimated) / Hamla share', `${direct} / ${hamla}`],
    ['Gross trip profit (estimated)', uoMoney(sales-direct-hamla)],
  ];
}

/* ── CSV (import of an existing passenger sheet, and a plain export) ── */
export function uoParseCsv(text){
  const rows=[]; let row=[], cell='', q=false;
  const s=String(text||'').replace(/^﻿/,'');
  for(let i=0;i<s.length;i++){
    const ch=s[i];
    if(q){
      if(ch==='"'){ if(s[i+1]==='"'){ cell+='"'; i++; } else q=false; }
      else cell+=ch;
    }else if(ch==='"') q=true;
    else if(ch===','){ row.push(cell); cell=''; }
    else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&s[i+1]==='\n') i++; row.push(cell); rows.push(row); row=[]; cell=''; }
    else cell+=ch;
  }
  if(cell!==''||row.length){ row.push(cell); rows.push(row); }
  return rows.filter(r=>r.some(c=>String(c).trim()!==''));
}
export function uoToCsv(columns,rows){
  const c=v=>{ const s=String(v??''); return /[",\n\r]/.test(s)||/^[=+\-@]/.test(s)?`"${(/^[=+\-@]/.test(s)?"'":'')+s.replace(/"/g,'""')}"`:s; };
  return [columns,...rows].map(r=>r.map(c).join(',')).join('\r\n');
}

/* ── amounts in words (receipts, QAR) ── */
const ONES=['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
const TENS=['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
function words999(n){
  const h=Math.floor(n/100), r=n%100, out=[];
  if(h) out.push(ONES[h]+' Hundred');
  if(r) out.push(r<20?ONES[r]:TENS[Math.floor(r/10)]+(r%10?'-'+ONES[r%10]:''));
  return out.join(' ');
}
export function uoAmountInWords(amount,currency='QAR'){
  const n=Math.max(0,uoMoney(amount)); let whole=Math.floor(n); const frac=Math.round((n-whole)*100);
  const names={QAR:['Qatari Riyals','Dirhams'],SAR:['Saudi Riyals','Halalas'],AED:['UAE Dirhams','Fils'],INR:['Rupees','Paise'],USD:['US Dollars','Cents']}[currency]||[currency,'cents'];
  if(!whole && !frac) return `${names[0]} Zero Only`;
  const parts=[]; const scales=[[1e9,'Billion'],[1e6,'Million'],[1e3,'Thousand']];
  for(const [v,l] of scales){ if(whole>=v){ parts.push(words999(Math.floor(whole/v))+' '+l); whole%=v; } }
  if(whole) parts.push(words999(whole));
  return `${names[0]} ${parts.join(' ')||'Zero'}${frac?` and ${words999(frac)} ${names[1]}`:''} Only`;
}
