/* ── 🕌 Umrah & Visa Ops — operating policies and insights (pure rules, no storage) ──────────────────
   Used by umrah-plus-routes.js and by the page through the settings payload. Covers:
     • payment rules: deposit per traveller (due N hours after booking) and full payment N days
       before departure → a status per booking (paid / deposit due / deposit overdue / full overdue)
     • cancellation policy: deduction tiers by days before departure (+ visa fee non-refundable)
     • document checklist (configurable list), guardian check for minors, room auto-allocation
       and room warnings, check-in points for trip day, travel-pack notes
     • season / staff / agent statistics for the Insights tab
   Settings live under umrah_ops_config.plus and are normalised by plusConfig(). ── */

const m2=n=>Math.round((Number(n)||0)*100)/100;
const int=(v,lo,hi,d)=>{ const n=Math.round(Number(v)); return Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):d; };
const clip=(s,n)=>String(s??'').trim().slice(0,n);
const day=s=>/^\d{4}-\d{2}-\d{2}/.test(String(s||''))?String(s).slice(0,10):'';
const addDays=(iso,n)=>{ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
const daysBetween=(a,b)=>Math.round((new Date(b+'T00:00:00Z')-new Date(a+'T00:00:00Z'))/864e5);

export const PLUS_DEFAULTS={
  deposit_per_pax:0,          // 0 = no deposit rule
  deposit_hours:48,           // deposit due this long after the booking is made
  full_pay_days:14,           // full payment due this many days before departure (0 = off)
  cancel_policy:[             // first tier whose `days` ≤ days before departure applies
    {days:30, pct:0, visa:true},
    {days:15, pct:25, visa:true},
    {days:7, pct:50, visa:true},
    {days:0, pct:100, visa:true},
  ],
  doc_types:['Passport copy','Photo','Vaccination certificate','QID copy'],
  guardian_age:18,
  pack_notes:'Carry your original passport and QID.\nMen: two sets of Ihram. Women: modest clothing and comfortable shoes.\nKeep medicines in your hand luggage with a copy of the prescription.\nSave the Ameer\'s number and keep your phone charged.',
  checkin_points:['Departure','Makkah → Madinah','Return'],
  docs_block_ready:false,     // missing documents stop "ready to travel"
  trip_url:'',                // address of umrah-trip.html, for links sent automatically
};

export function plusConfig(raw){
  const p=raw&&typeof raw==='object'?raw:{};
  const list=(v,d,n=60,max=20)=>{ const a=Array.isArray(v)?[...new Set(v.map(x=>clip(x,n)).filter(Boolean))].slice(0,max):[]; return a.length?a:d.slice(); };
  let tiers=Array.isArray(p.cancel_policy)?p.cancel_policy.map(t=>({days:int(t?.days,0,365,0), pct:int(t?.pct,0,100,0), visa:t?.visa!==false&&t?.visa!=='false'})):[];
  tiers=[...new Map(tiers.map(t=>[t.days,t])).values()].sort((a,b)=>b.days-a.days).slice(0,10);
  if(!tiers.length) tiers=PLUS_DEFAULTS.cancel_policy.map(t=>({...t}));
  if(!tiers.some(t=>t.days===0)) tiers.push({days:0,pct:100,visa:true});
  return {
    deposit_per_pax:m2(Math.max(0,Number(p.deposit_per_pax??PLUS_DEFAULTS.deposit_per_pax)||0)),
    deposit_hours:int(p.deposit_hours??PLUS_DEFAULTS.deposit_hours,1,24*60,48),
    full_pay_days:int(p.full_pay_days??PLUS_DEFAULTS.full_pay_days,0,180,14),
    cancel_policy:tiers,
    doc_types:list(p.doc_types,PLUS_DEFAULTS.doc_types,40,12),
    guardian_age:int(p.guardian_age??PLUS_DEFAULTS.guardian_age,0,25,18),
    pack_notes:clip(p.pack_notes??PLUS_DEFAULTS.pack_notes,2000),
    checkin_points:list(p.checkin_points,PLUS_DEFAULTS.checkin_points,40,8),
    docs_block_ready:p.docs_block_ready===true||p.docs_block_ready==='true',
    trip_url:/^https?:\/\/[^\s<>"]+$/i.test(String(p.trip_url||''))?String(p.trip_url).slice(0,300):'',
  };
}

/* ── payment rules ── */
// booking: {pax,total,created_at}, pay: {total,net,balance}, dep: {depart_date}
export function plusPayRule(booking,pay,dep,pc,nowIso=new Date().toISOString()){
  const today=nowIso.slice(0,10);
  const total=m2(pay?.total??booking?.total), net=m2(pay?.net), balance=m2(pay?.balance??(total-net));
  const deposit=pc.deposit_per_pax>0?m2(Math.min(total,pc.deposit_per_pax*(Number(booking?.pax)||1))):0;
  const created=String(booking?.created_at||nowIso);
  const deposit_due_at=deposit?new Date(new Date(created).getTime()+pc.deposit_hours*3600e3).toISOString():'';
  const full_due=pc.full_pay_days>0&&dep?.depart_date?addDays(dep.depart_date,-pc.full_pay_days):'';
  let status='ok';
  if(balance<=0) status='paid';
  else if(deposit>0&&net<deposit) status=nowIso>deposit_due_at?'deposit_overdue':'deposit_due';
  else if(full_due&&today>full_due) status='full_overdue';
  else if(full_due) status='full_due';
  return {deposit, deposit_due_at, full_due, status, balance};
}

/* ── cancellation policy ── */
export function plusCancel(policy,daysBefore,received,visaAmount=0){
  const rec=m2(received), d=Math.max(0,Math.floor(Number(daysBefore)||0));
  const tiers=[...policy].sort((a,b)=>b.days-a.days);
  const tier=tiers.find(t=>d>=t.days)||tiers[tiers.length-1]||{days:0,pct:100,visa:true};
  const visa=tier.visa?Math.min(rec,m2(visaAmount)):0;
  const deduction=m2(Math.min(rec,visa+(rec-visa)*tier.pct/100));
  const label=`${d} day${d===1?'':'s'} before departure → ${tier.pct}% deduction${tier.visa&&visa?` + visa fee ${visa}`:''} (policy: ${tier.days}+ days)`;
  return {tier, days:d, deduction, refund:m2(rec-deduction), label};
}

/* ── travellers ── */
export function plusAge(dob,onDate){
  if(!day(dob)||!day(onDate)) return null;
  const [y,m,d]=dob.split('-').map(Number), [Y,M,D]=onDate.split('-').map(Number);
  return Y-y-((M<m||(M===m&&D<d))?1:0);
}
const isMinor=(p,age,on)=>{ const a=plusAge(p.dob,on); return a==null?['child','infant'].includes(p.pax_type):a<age; };
// Minors need an adult in the same booking or the same linked family. pax: [{id,booking_id,family_key,dob,pax_type,status}]
export function plusGuardianIssues(pax,age,departDate){
  const live=pax.filter(p=>p.status!=='cancelled');
  const unit=p=>p.family_key?'f:'+p.family_key:'b:'+p.booking_id;
  const adults=new Set(live.filter(p=>!isMinor(p,age,departDate)).map(unit));
  const out=new Map();
  if(!age) return out;
  for(const p of live) if(isMinor(p,age,departDate)&&!adults.has(unit(p))) out.set(Number(p.id),`Under ${age} with no adult in the booking or family`);
  return out;
}
export function plusDocsMissing(p,types){ const d=p?.docs||{}; return types.filter(t=>!d[t]); }

/* ── rooms ── */
export const ROOM_CAP={quad:4,triple:3,double:2,single:1,family:6,sharing:4};
// Families (linked family or booking) stay together; bachelors share by gender. Returns {pid:{room,room_type}}.
export function plusAutoRooms(pax,{prefix='R'}={}){
  const live=pax.filter(p=>p.status!=='cancelled');
  const groups=new Map();
  for(const p of live){
    const fam=p.family_key||(p.group_type!=='bachelor'||live.filter(x=>x.booking_id===p.booking_id).length>1?'b'+p.booking_id:'');
    const k=fam?'fam:'+fam:'solo:'+(p.gender||'x');
    if(!groups.has(k)) groups.set(k,[]); groups.get(k).push(p);
  }
  const out={}; let n=0;
  const name=()=>`${prefix}${String(++n).padStart(2,'0')}`;
  const typeFor=s=>s>=4?'quad':s===3?'triple':s===2?'double':'single';
  const fill=(list,shared)=>{ for(let i=0;i<list.length;i+=4){ const chunk=list.slice(i,i+4), r=name(), t=shared?'sharing':typeFor(chunk.length); for(const p of chunk) out[p.id]={room:r,room_type:t}; } };
  const fams=[...groups.entries()].filter(([k])=>k.startsWith('fam:')).sort((a,b)=>b[1].length-a[1].length);
  for(const [,list] of fams){ const ord=[...list].sort((a,b)=>(a.booking_id-b.booking_id)||((a.seq||0)-(b.seq||0))); fill(ord,false); }
  for(const [,list] of [...groups.entries()].filter(([k])=>k.startsWith('solo:')).sort()) fill(list,true);
  return out;
}
// Warnings: over capacity, unrelated men and women sharing a room.
export function plusRoomWarnings(pax,assign){
  const rooms=new Map();
  for(const p of pax.filter(x=>x.status!=='cancelled')){ const a=assign[p.id]||{room:p.room,room_type:p.room_type}; if(!a?.room) continue; if(!rooms.has(a.room)) rooms.set(a.room,{type:a.room_type,list:[]}); rooms.get(a.room).list.push(p); }
  const out=[];
  for(const [room,{type,list}] of rooms){
    const cap=ROOM_CAP[type]; if(cap&&list.length>cap) out.push(`${room}: ${list.length} people in a ${type} room (max ${cap})`);
    const units=new Set(list.map(p=>p.family_key||'b'+p.booking_id));
    const g=new Set(list.map(p=>p.gender).filter(Boolean));
    if(units.size>1&&g.size>1) out.push(`${room}: unrelated men and women in one room`);
  }
  return out;
}

/* ── insights ── */
// trips: [{dep, bookings:[{status,pax,total,discount,staff,b2b_account,agent_id,pay,created_at}], visas:[{visa_status}], allocated, cost}]
export function plusSeason(trips){
  const rows=trips.map(({dep,bookings,visas,allocated,cost})=>{
    const sold=bookings.filter(b=>b.status==='confirmed'), all=bookings.filter(b=>b.status!=='expired');
    const pax=sold.reduce((s,b)=>s+(Number(b.pax)||0),0), revenue=m2(sold.reduce((s,b)=>s+(Number(b.pay?.total??b.total)||0),0));
    const disc=m2(sold.reduce((s,b)=>s+(Number(b.discount)||0),0)), coll=m2(sold.reduce((s,b)=>s+(Number(b.pay?.net)||0),0));
    const canc=all.filter(b=>b.status==='cancelled').length, vDone=visas.filter(v=>['received','rejected'].includes(v.visa_status));
    return {departure_id:dep.id, code:dep.code||'', package:dep.package||'', depart_date:dep.depart_date, status:dep.status, allocated, pax,
      occupancy:allocated?Math.round(pax*100/allocated):0, bookings:sold.length, revenue, discount:disc, avg_discount:sold.length?m2(disc/sold.length):0,
      collected:coll, collection_rate:revenue?Math.round(coll*100/revenue):0, cancel_rate:all.length?Math.round(canc*100/all.length):0,
      visa_rejection_rate:vDone.length?Math.round(vDone.filter(v=>v.visa_status==='rejected').length*100/vDone.length):0,
      ...(cost!=null?{cost:m2(cost), profit:m2(revenue-cost), profit_per_pax:pax?m2((revenue-cost)/pax):0}:{})};
  });
  const by=(keyOf)=>{ const map=new Map();
    for(const {bookings} of trips) for(const b of bookings){ if(b.status==='expired') continue; const k=keyOf(b); if(!k) continue;
      if(!map.has(k)) map.set(k,{key:k,agent_id:null,bookings:0,pax:0,revenue:0,discount:0,collected:0,balance:0,cancelled:0,overdue:0});
      const x=map.get(k); if(b.agent_id) x.agent_id=Number(b.agent_id);
      if(b.status==='cancelled'){ x.cancelled++; continue; }
      if(b.status!=='confirmed') continue;
      x.bookings++; x.pax+=Number(b.pax)||0; x.revenue+=Number(b.pay?.total??b.total)||0; x.discount+=Number(b.discount)||0;
      x.collected+=Number(b.pay?.net)||0; x.balance+=Number(b.pay?.balance)||0; if(['deposit_overdue','full_overdue'].includes(b.rule?.status)) x.overdue++; }
    return [...map.values()].map(x=>({...x, revenue:m2(x.revenue), discount:m2(x.discount), collected:m2(x.collected), balance:m2(x.balance),
      collection_rate:x.revenue?Math.round(x.collected*100/x.revenue):0, discount_rate:x.revenue+x.discount?Math.round(x.discount*1000/(x.revenue+x.discount))/10:0,
      cancel_rate:x.bookings+x.cancelled?Math.round(x.cancelled*100/(x.bookings+x.cancelled)):0})).sort((a,b)=>b.revenue-a.revenue); };
  return {trips:rows, staff:by(b=>b.staff||'—'), agents:by(b=>b.b2b_account||'')};
}
export {addDays as plusAddDays, daysBetween as plusDaysBetween};
