/* ── 👥 KMC group bookings: one person books and pays for many, every passenger keeps their own account ──
   Each seat is an ordinary passenger row (kmc-trips.js), named or still "Passenger 3", so seats, batch
   totals and reports need nothing special. The group ties them to one leader.

   Money. A group payment is one kmc_payments row that is never changed by what happens to the group. Who it
   belongs to is worked out here each time it is read (kmcMoney): split equally between the passengers who are
   going, no one past their own package cost. So passengers added later share the earlier payments at once.
   A passenger's own payments stay with that passenger. Everything else that moves money is a row in kmc_moves:
     share     what a passenger had paid out of the group payments, fixed when they cancel
     charge    cancellation charges kept          refund   given back to the customer
     transfer  to another passenger               group    into the group's own balance
   Held for a cancelled passenger = their payments + moves in − moves out: that is what can still be refunded.
   Rows are never deleted; a wrong one is reversed with a reason.

   Adults, children and infants: a passenger's type is a row in kmc_pax_types (none = adult), a group's price for a
   child and an infant a row in kmc_group_rates. Each seat still has one package cost, so the money above is the same.

     POST /kmc/groups {departure_id, name, phone, email, adults, children, infants, rate, child_rate, infant_rate, plan, notes, lead_id, names, confirm_full?}
                      names: [{name, phone, type}]; an older page sends pax (all adults) instead of the three counts
                      {from_passenger_id, adults…, rate…, names, share_payments}   an existing passenger becomes the leader
                      {passenger_ids, leader_id, notes}   passengers already booked on one departure; costs and payments stay
     POST /kmc/groups/add    {id, adults…, rate…, names, passenger_ids, confirm_full?}
     POST /kmc/groups/names  {id, names}            names for the seats still without one
     POST /kmc/groups/update {id, leader_id, departure_id, rate, child_rate, infant_rate, notes, confirm_full?}
     POST /kmc/settle {passenger_id, kind, amount, to_passenger_id?, moved_on, method, reference, note}   admin
     POST /kmc/settle/reverse {id, reason}                                                               admin ── */
const err=(status,message,code)=>Object.assign(new Error(message),{status,code});
const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const text=(v,n=2000)=>String(v??'').trim().slice(0,n);
const m2=n=>Math.round((Number(n)||0)*100)/100;
const p100=n=>Math.round((Number(n)||0)*100);
const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''));
const nowIso=()=>new Date().toISOString();
const inr=n=>m2(n).toLocaleString('en-IN');
import {kmcRoom, kmcRoomSetGroup} from './kmc-rooms.js';
export const KMC_GROUP_MAX=99;

export const KMC_GROUP_DDL=[
  `CREATE TABLE IF NOT EXISTS kmc_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, group_no TEXT NOT NULL, departure_id INTEGER NOT NULL, leader_id INTEGER, rate REAL NOT NULL DEFAULT 0, notes TEXT,
    created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_groups_no ON kmc_groups (client_id, group_no)`,
  `CREATE TABLE IF NOT EXISTS kmc_group_members (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, group_id INTEGER NOT NULL, named INTEGER NOT NULL DEFAULT 1, at TEXT)`,
  `CREATE INDEX IF NOT EXISTS kmc_group_members_grp ON kmc_group_members (client_id, group_id)`,
  `CREATE TABLE IF NOT EXISTS kmc_group_payments (payment_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, group_id INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS kmc_group_payments_grp ON kmc_group_payments (client_id, group_id)`,
  `CREATE TABLE IF NOT EXISTS kmc_moves (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, move_no TEXT, kind TEXT NOT NULL, group_id INTEGER, payment_id INTEGER, src_move_id INTEGER, from_passenger INTEGER, to_passenger INTEGER,
    amount REAL NOT NULL, moved_on TEXT, method TEXT, reference TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'active', by TEXT, at TEXT, reversed_by TEXT, reversed_at TEXT, reverse_reason TEXT)`,
  `CREATE INDEX IF NOT EXISTS kmc_moves_from ON kmc_moves (client_id, from_passenger)`,
  `CREATE INDEX IF NOT EXISTS kmc_moves_to ON kmc_moves (client_id, to_passenger)`,
  `CREATE TABLE IF NOT EXISTS kmc_pax_types (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, type TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS kmc_group_rates (group_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, child_rate REAL, infant_rate REAL)`,
];

/* ── Adults, children, infants ── */
const TYPES=['adult','child','infant'], COUNT={adult:'adults',child:'children',infant:'infants'}, RATE={adult:'rate',child:'child_rate',infant:'infant_rate'};
export const kmcPaxType=v=>TYPES.includes(v)?v:'adult';
// How many of each. Without the three counts (an older page) everyone is an adult.
function counts(body,all){
  if(!TYPES.some(k=>body[COUNT[k]]!=null)) return {adult:Math.round(Number(all)||0),child:0,infant:0};
  return Object.fromEntries(TYPES.map(k=>{ const v=body[COUNT[k]], n=v==null||v===''?0:Number(v); if(!Number.isInteger(n)||n<0) throw err(400,`The number of ${COUNT[k]} must be a whole number.`); return [k,n]; }));
}
// What one passenger of this type pays. An adult's rate is above 0; a child or an infant can travel free (0), said on purpose.
function fare(k,v){
  if(k==='adult') return price(v);
  const n=Number(v); if(v==null||String(v).trim()===''||!isFinite(n)||n<0) throw err(400,`Give the rate per ${k}. Enter 0 if ${k==='child'?'children travel':'infants travel'} free.`);
  return m2(n);
}

/* ── Money ── */
// Paise split equally over `rooms` (what each can still take). A share someone has no room for goes to the others.
export function kmcSplit(total, rooms){
  const out=rooms.map(()=>0); let left=total;
  for(;;){
    const open=rooms.map((r,i)=>i).filter(i=>rooms[i]-out[i]>0); if(left<=0||!open.length) break;
    const each=Math.floor(left/open.length); let extra=left-each*open.length;
    for(const i of open){ const give=Math.min(each+(extra>0?1:0),rooms[i]-out[i]); if(extra>0) extra--; out[i]+=give; left-=give; }
  }
  if(left>0&&out.length) out[0]+=left;   // more than the whole group owes: shown as overpaid on the first passenger
  return out;
}
const order=x=>`${x.verified_at||''}|${String(x.id).padStart(12,'0')}`;
/* Every passenger's and every group's account. passengers carry group_id, payments carry group_id when the
   money was for the group. → {passengers:{id:{…}}, groups:{id:{…}}} */
export function kmcMoney({passengers=[], payments=[], groups=[], moves=[]}, instalments=[]){
  const own=new Map(), forGroup=new Map(), push=(m,k,x)=>{ const a=m.get(k); a?a.push(x):m.set(k,[x]); };
  for(const x of payments) x.group_id?push(forGroup,Number(x.group_id),x):push(own,Number(x.passenger_id),x);
  const live=moves.filter(x=>x.status==='active'), into=new Map(), outOf=new Map(), shared=new Map(), toGroup=new Map();
  for(const x of live){
    if(x.to_passenger) push(into,Number(x.to_passenger),x); if(x.from_passenger) push(outOf,Number(x.from_passenger),x);
    if(x.kind==='share'){ const k=x.payment_id?'p'+x.payment_id:'m'+x.src_move_id; shared.set(k,(shared.get(k)||0)+p100(x.amount)); }
    if(x.kind==='group') push(toGroup,Number(x.group_id),x);
  }
  const sum=a=>(a||[]).reduce((n,x)=>n+p100(x.amount),0), acc=new Map(), inst=new Map(payments.map(x=>[Number(x.id),x.instalment]));
  for(const p of passengers){
    const mine=own.get(Number(p.id))||[], ok=mine.filter(x=>x.status==='verified'), by={}; for(const i of instalments) by[i.key]=0;
    for(const x of ok) by[x.instalment]=(by[x.instalment]||0)+p100(x.amount);
    for(const x of into.get(Number(p.id))||[]) if(x.kind==='share'&&x.payment_id){ const k=inst.get(Number(x.payment_id)); by[k]=(by[k]||0)+p100(x.amount); }
    acc.set(Number(p.id),{p, by, cost:p100(p.package_cost), paid:sum(ok)+sum(into.get(Number(p.id))), pending:sum(mine.filter(x=>x.status==='pending')), n:mine.length,
      moved_in:sum((into.get(Number(p.id))||[]).filter(x=>x.kind==='transfer')), shares:(into.get(Number(p.id))||[]).filter(x=>x.kind==='share').map(x=>({payment_id:x.payment_id||null, move_id:x.src_move_id||null, amount:p100(x.amount)}))});
  }
  const out={passengers:{}, groups:{}}, members=new Map();
  for(const p of passengers) if(p.group_id) push(members,Number(p.group_id),p);
  for(const g of groups){
    const all=(members.get(Number(g.id))||[]).slice().sort((a,b)=>a.id-b.id), going=all.filter(p=>p.status==='active').map(p=>acc.get(Number(p.id)));
    const pays=forGroup.get(Number(g.id))||[]; let loose=0;
    const pool=[...pays.filter(x=>x.status==='verified').sort((a,b)=>order(a)<order(b)?-1:1).map(x=>({key:'p'+x.id, payment_id:x.id, instalment:x.instalment, amount:p100(x.amount)})),
      ...(toGroup.get(Number(g.id))||[]).map(x=>({key:'m'+x.id, move_id:x.id, amount:p100(x.amount)}))];
    for(const x of pool){
      const left=x.amount-(shared.get(x.key)||0); if(left<=0) continue;
      if(!going.length){ loose+=left; continue; }
      kmcSplit(left,going.map(a=>Math.max(0,a.cost-a.paid))).forEach((v,i)=>{ if(!v) return; const a=going[i]; a.paid+=v; if(x.instalment) a.by[x.instalment]=(a.by[x.instalment]||0)+v; a.shares.push({payment_id:x.payment_id||null, move_id:x.move_id||null, amount:v}); });
    }
    const ids=new Set(all.map(p=>Number(p.id))), kind=k=>live.filter(x=>x.kind===k&&ids.has(Number(x.from_passenger))).reduce((n,x)=>n+p100(x.amount),0);
    const t={pax:going.length, unnamed:all.filter(p=>p.status==='active'&&!p.named).length, children:going.filter(a=>a.p.pax_type==='child').length, infants:going.filter(a=>a.p.pax_type==='infant').length, cancelled:all.filter(p=>p.status==='cancelled').length,
      package_total:going.reduce((n,a)=>n+a.cost,0), received:going.reduce((n,a)=>n+a.paid,0), balance:going.reduce((n,a)=>n+Math.max(0,a.cost-a.paid),0), overpaid:going.reduce((n,a)=>n+Math.max(0,a.paid-a.cost),0),
      pending:sum(pays.filter(x=>x.status==='pending'))+going.reduce((n,a)=>n+a.pending,0), collected:sum(pays.filter(x=>x.status==='verified'))+all.reduce((n,p)=>n+sum((own.get(Number(p.id))||[]).filter(x=>x.status==='verified')),0),
      charges:kind('charge'), refunded:kind('refund'), unallocated:loose, refundable:0};
    for(const p of all) if(p.status==='cancelled') t.refundable+=acc.get(Number(p.id)).paid-sum(outOf.get(Number(p.id)));
    const c=['pax','unnamed','cancelled','children','infants']; out.groups[g.id]=Object.fromEntries(Object.entries(t).map(([k,v])=>[k,c.includes(k)?v:v/100]));
    out.groups[g.id].payment_status=!t.pax?'Cancelled':t.received<=0?'Not Paid':t.balance>0?'Part Paid':'Paid';
  }
  for(const [id,a] of acc){
    const off=a.p.status==='cancelled', o=outOf.get(id)||[], of=(...k)=>o.filter(x=>k.includes(x.kind)).reduce((n,x)=>n+p100(x.amount),0);
    out.passengers[id]={by_instalment:Object.fromEntries(Object.entries(a.by).map(([k,v])=>[k,v/100])), total_paid:a.paid/100, balance:off?0:Math.max(0,a.cost-a.paid)/100, overpaid:off?0:Math.max(0,a.paid-a.cost)/100, pending:a.pending/100,
      payment_status:off?'Cancelled':a.paid<=0?'Not Paid':a.paid<a.cost?'Part Paid':'Paid', payments:a.n, shares:a.shares.map(x=>({...x,amount:x.amount/100})), moved_in:a.moved_in/100,
      ...(off?{charges:of('charge')/100, refunded:of('refund')/100, adjusted:of('transfer','group')/100, refundable:(a.paid-sum(o))/100}:{})};
  }
  return out;
}
// The books as they stood when this payment was verified, so a receipt printed again says the same.
export function kmcAsOf(all, payment, group){
  const at=payment.verified_at||'', from=group&&group.created_at>at?group.created_at:at;
  return {groups:all.groups, payments:all.payments.filter(x=>x.status==='verified'&&order(x)<=order(payment)),
    moves:all.moves.filter(x=>x.at<=from).map(x=>x.status==='reversed'&&x.reversed_at>from?{...x,status:'active'}:x),
    passengers:all.passengers.map(p=>({...p, group_id:p.group_id&&p.member_at<=from?p.group_id:null, status:p.status==='cancelled'&&p.updated_at>from?'active':p.status}))};
}
// What the receipt shows when a group or a transfer is involved; null when the passenger simply pays alone.
export function kmcGroupReceipt(all, x, p, instalments, label){
  const g=all.groups.find(q=>q.id===Number(x.group_id))||null;
  if(!g&&!p.group_id&&!all.moves.some(q=>Number(q.to_passenger)===p.id&&q.kind==='transfer')) return null;
  const then=kmcAsOf(all,x,g), money=kmcMoney(then,instalments), pay=id=>all.payments.find(y=>y.id===id);
  const row=(y,amount,note='')=>({receipt_no:y.receipt_no, paid_on:y.paid_on, amount:m2(amount), label:label(y.instalment)+note});
  let fig, previous;
  if(g){
    const s=money.groups[g.id], ids=new Set(then.passengers.filter(q=>Number(q.group_id)===g.id).map(q=>q.id));
    previous=then.payments.filter(y=>y.id!==x.id&&(Number(y.group_id)===g.id||(!y.group_id&&ids.has(Number(y.passenger_id))))).map(y=>row(y,y.amount));
    fig={package_cost:s.package_total, cumulative:s.received, balance:s.balance, overpaid:s.overpaid};
    const each=[...new Set(then.passengers.filter(q=>ids.has(q.id)&&q.status==='active').map(q=>money.passengers[q.id].shares.find(z=>z.payment_id===x.id)?.amount||0))];
    fig.group={group_no:g.group_no, pax:s.pax, each:Math.max(...each,0)-Math.min(...each)<=0.011?Math.min(...each):0};
  }else{
    const s=money.passengers[p.id]; fig={package_cost:m2(p.package_cost), cumulative:s.total_paid, balance:s.balance, overpaid:s.overpaid};
    previous=[...then.payments.filter(y=>y.id!==x.id&&!y.group_id&&Number(y.passenger_id)===p.id).map(y=>row(y,y.amount)), ...s.shares.filter(z=>z.payment_id).map(z=>row(pay(z.payment_id),z.amount,' (share of group payment)'))];
  }
  const previous_total=m2(fig.cumulative-Number(x.amount)), rest=m2(previous_total-previous.reduce((n,y)=>n+y.amount,0));
  previous.sort((a,b)=>String(a.receipt_no).localeCompare(String(b.receipt_no)));
  if(rest) previous.push({receipt_no:'', paid_on:'', amount:rest, label:'Transfers and cancelled passengers'});
  return {amount:m2(x.amount), ...fig, previous, previous_total};
}

/* ── Database ── */
export const KMC_HELD=`((SELECT COALESCE(SUM(y.amount),0) FROM kmc_payments y WHERE y.client_id=?1 AND y.passenger_id=?2 AND y.status='verified' AND NOT EXISTS (SELECT 1 FROM kmc_group_payments g WHERE g.payment_id=y.id))
  +(SELECT COALESCE(SUM(amount),0) FROM kmc_moves WHERE client_id=?1 AND to_passenger=?2 AND status='active')-(SELECT COALESCE(SUM(amount),0) FROM kmc_moves WHERE client_id=?1 AND from_passenger=?2 AND status='active'))`;
export const kmcHeld=async(env,cid,id)=>m2((await env.DB.prepare(`SELECT ${KMC_HELD} AS held`).bind(cid,id).first()).held);
export async function kmcTake(env,cid,kind,prefix,n){
  const r=await env.DB.prepare(`INSERT INTO kmc_seq (client_id, kind, n) VALUES (?1,?2,?3) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+?3 RETURNING n`).bind(cid,kind,n).first();
  return Array.from({length:n},(_,i)=>`${prefix}-${String(r.n-n+1+i).padStart(5,'0')}`);
}
// A batch with a number of seats asks before it is overfilled.
export async function kmcSeats(env,cid,departure_id,add,body){
  const d=await env.DB.prepare(`SELECT code, capacity, status, (SELECT COUNT(*) FROM kmc_passengers p WHERE p.client_id=d.client_id AND p.departure_id=d.id AND p.status='active') AS n FROM kmc_departures d WHERE client_id=? AND id=?`).bind(cid,Number(departure_id)||0).first();
  if(!d) throw err(400,'Choose the departure batch.');
  if(d.capacity&&add>0&&d.n+add>d.capacity&&!body.confirm_full) throw err(409,`${d.code} has ${d.capacity} seats and ${Math.max(0,d.capacity-d.n)} left. Save again to go over.`,'full');
}
const names=v=>(Array.isArray(v)?v:[]).map(x=>typeof x==='string'?{name:clip(x,120),phone:''}:{name:clip(x?.name,120),phone:clip(x?.phone,30),...(TYPES.includes(x?.type)?{type:x.type}:{})}).filter(x=>x.name);
function price(v){ const n=Number(v); if(!isFinite(n)||n<=0) throw err(400,'Rate per person must be a number above 0.'); return m2(n); }

/* A payment is being reversed (keep = null) or replaced (keep = the new amount). → statements to run with it.
   Shares already fixed for cancelled passengers go back with it, unless that money has left again. */
export async function kmcPaymentUndo(env,cid,x,by,why,keep=null){
  const group=await env.DB.prepare(`SELECT group_id FROM kmc_group_payments WHERE payment_id=? AND client_id=?`).bind(x.id,cid).first();
  const who=async id=>(await env.DB.prepare(`SELECT name, status FROM kmc_passengers WHERE client_id=? AND id=?`).bind(cid,id).first())||{};
  const stuck=n=>err(409,`${n||'A cancelled passenger'} was already settled out of this payment (charge, refund or transfer). Reverse that entry first.`);
  if(x.status!=='verified') return {group_id:group?.group_id||0, list:[]};
  if(!group){ const p=await who(x.passenger_id); if(p.status==='cancelled'&&await kmcHeld(env,cid,x.passenger_id)-Number(x.amount)+(keep||0)<-0.004) throw stuck(p.name); return {group_id:0, list:[]}; }
  const shares=((await env.DB.prepare(`SELECT * FROM kmc_moves WHERE client_id=? AND kind='share' AND payment_id=? AND status='active'`).bind(cid,x.id).all()).results)||[];
  if(keep!==null){
    if(m2(shares.reduce((n,s)=>n+Number(s.amount),0))>keep+0.004) throw err(409,'Cancelled passengers already took more than that from this payment. Reverse their settlement first.');
    return {group_id:group.group_id, list:[]};
  }
  const list=[];
  for(const s of shares){
    if(await kmcHeld(env,cid,s.to_passenger)-Number(s.amount)<-0.004) throw stuck((await who(s.to_passenger)).name);
    list.push(env.DB.prepare(`UPDATE kmc_moves SET status='reversed', reversed_by=?, reversed_at=?, reverse_reason=? WHERE client_id=? AND id=?`).bind(by,nowIso(),why,cid,s.id));
  }
  return {group_id:group.group_id, list};
}
/* Cancel one passenger: only their row changes. What they had paid out of the group's payments is fixed to them,
   so the others keep exactly the share they had. */
export async function kmcCancelPassenger(env,cid,p,all,money,{reason,charge,by}){
  const t=nowIso(), s=money.passengers[p.id], fee=m2(charge), gone=`EXISTS (SELECT 1 FROM kmc_passengers WHERE id=? AND client_id=? AND status='cancelled' AND updated_at=?)`;
  if(!(fee>=0)) throw err(400,'Cancellation charges must be a number, 0 or more.');
  if(fee>s.total_paid+0.004) throw err(400,`Cancellation charges can't be more than what was paid (${inr(s.total_paid)}).`);
  const shares=p.group_id?s.shares:[];
  const no=fee>0?(await kmcTake(env,cid,'move','KMC-A',1))[0]:'';
  const r=await env.DB.batch([
    env.DB.prepare(`UPDATE kmc_passengers SET status='cancelled', cancel_reason=?, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND status='active'`).bind(reason,t,by,cid,p.id),
    ...shares.map(x=>env.DB.prepare(`INSERT INTO kmc_moves (client_id, move_no, kind, group_id, payment_id, src_move_id, to_passenger, amount, moved_on, note, by, at) SELECT ?,'','share',?,?,?,?,?,?,?,?,? WHERE ${gone}`)
      .bind(cid,p.group_id,x.payment_id,x.move_id,p.id,x.amount,t.slice(0,10),'Share of the group payment when cancelled',by,t,p.id,cid,t)),
    ...(fee>0?[env.DB.prepare(`INSERT INTO kmc_moves (client_id, move_no, kind, group_id, from_passenger, amount, moved_on, note, by, at) SELECT ?,?,'charge',?,?,?,?,?,?,? WHERE ${gone}`).bind(cid,no,p.group_id||null,p.id,fee,t.slice(0,10),reason,by,t,p.id,cid,t)]:[])]);
  if(!r[0].meta.changes) throw err(409,'Someone else changed this booking. Refresh and check it.');
  return {paid:s.total_paid, charge:fee, refundable:m2(s.total_paid-fee)};
}

const KIND={charge:'Cancellation charge',refund:'Refund',transfer:'Transfer',group:'Adjustment to the group balance'};
export async function kmcGroupRoute({env,cid,path,method,body,need,by,settings,audit,load,json}){
  if(method!=='POST'||!/^\/(groups|settle)(\/|$)/.test(path)) return null;
  const Q=(sql,...a)=>env.DB.prepare(sql).bind(...a), t=nowIso();
  const groupOf=async id=>{ const g=await Q(`SELECT g.*, r.child_rate, r.infant_rate FROM kmc_groups g LEFT JOIN kmc_group_rates r ON r.group_id=g.id WHERE g.client_id=? AND g.id=?`,cid,Number(id)||0).first(); if(!g) throw err(404,'Group booking not found'); return g; };
  const paxOf=async id=>Q(`SELECT p.*, m.group_id, COALESCE(t.type,'adult') AS pax_type, COALESCE(o.room,'') AS room FROM kmc_passengers p LEFT JOIN kmc_group_members m ON m.passenger_id=p.id LEFT JOIN kmc_pax_types t ON t.passenger_id=p.id LEFT JOIN kmc_pax_rooms o ON o.passenger_id=p.id WHERE p.client_id=? AND p.id=?`,cid,Number(id)||0).first();
  // Who sits where: {type, who, rate} for n of each type, the names given first. `first` is a new leader, an adult.
  const places=(n,given,rates,first)=>TYPES.flatMap(k=>{
    const L=[...(first&&k==='adult'?[first]:[]), ...given.filter(x=>kmcPaxType(x.type)===k)];
    if(L.length>n[k]) throw err(400,`${L.length-(first&&k==='adult'?1:0)} names were given for ${n[k]-(first&&k==='adult'?1:0)} ${k==='adult'?'passengers besides the leader':COUNT[k]}. Raise the number of ${k==='adult'?'passengers':COUNT[k]}.`);
    return Array.from({length:n[k]},(_,i)=>({type:k,who:L[i],rate:rates[k]})); });
  // Seats without a name yet are "Passenger n" until someone fills them in.
  const seats=async(gid,list,{plan,departure_id,start,lead_id})=>{
    if(!list.length) return [];
    const nos=await kmcTake(env,cid,'booking',settings.booking_prefix,list.length);
    return nos.flatMap((no,i)=>{ const {who:w,rate,type}=list[i];
      return [Q(`INSERT INTO kmc_passengers (client_id, booking_no, departure_id, name, phone, email, plan, package_cost, notes, lead_id, status, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,'',?,'active',?,?,?,?)`,
          cid,no,departure_id,w?.name||`Passenger ${start+i}`,w?.phone||'',w?.email||'',plan||'',rate,i===0&&lead_id||null,t,by,t,by),
        Q(`INSERT INTO kmc_group_members (passenger_id, client_id, group_id, named, at) SELECT last_insert_rowid(), ?, id, ?, ? FROM kmc_groups WHERE client_id=? AND group_no=?`,cid,w?1:0,t,cid,gid),
        ...(type==='adult'?[]:[Q(`INSERT INTO kmc_pax_types (passenger_id, client_id, type) SELECT id, client_id, ? FROM kmc_passengers WHERE client_id=? AND booking_no=?`,type,cid,no)])]; });
  };
  // The prices of the types in use; a type nobody has yet keeps what the group already says.
  const faresFor=(n,g={})=>Object.fromEntries(TYPES.map(k=>[k,n[k]?fare(k,body[RATE[k]]??g[RATE[k]]):null]));
  const saveRates=(group_no,child,infant)=>Q(`INSERT INTO kmc_group_rates (group_id, client_id, child_rate, infant_rate) SELECT id, client_id, ?, ? FROM kmc_groups WHERE client_id=? AND group_no=? ON CONFLICT(group_id) DO UPDATE SET child_rate=excluded.child_rate, infant_rate=excluded.infant_rate`,child??null,infant??null,cid,group_no);
  const all3=n=>n.adult+n.child+n.infant, mix=n=>n.child||n.infant?{adults:n.adult,children:n.child,infants:n.infant}:{};
  const tooMany=n=>{ if(n>KMC_GROUP_MAX) throw err(400,`A group can have up to ${KMC_GROUP_MAX} passengers.`); };

  if(path==='/groups'){
    need('passengers');
    // Passengers booked one by one become a group as they are: each keeps their own cost and payments.
    if(Array.isArray(body.passenger_ids)){
      const ids=[...new Set(body.passenger_ids.map(Number).filter(Boolean))], pax=[]; if(ids.length<2) throw err(400,'Choose at least 2 passengers.'); tooMany(ids.length);
      const found=new Map((await load()).passengers.map(p=>[p.id,p]));
      for(const id of ids){ const p=found.get(id); if(!p||p.status!=='active') throw err(400,'Only active passengers can be in a group. Refresh and choose again.'); if(p.group_id) throw err(409,`${p.name} is already in a group.`); pax.push(p); }
      if(pax.some(p=>p.departure_id!==pax[0].departure_id)) throw err(400,'A group travels on one departure batch. Choose passengers of the same batch.');
      const lead=pax.find(p=>p.id===Number(body.leader_id))||pax[0], [group_no]=await kmcTake(env,cid,'group','KMC-G',1);
      await env.DB.batch([
        Q(`INSERT INTO kmc_groups (client_id, group_no, departure_id, leader_id, rate, notes, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)`,cid,group_no,lead.departure_id,lead.id,m2(lead.package_cost),text(body.notes),t,by,t,by),
        ...pax.map(p=>Q(`INSERT INTO kmc_group_members (passenger_id, client_id, group_id, named, at) SELECT ?, ?, id, 1, ? FROM kmc_groups WHERE client_id=? AND group_no=?`,p.id,cid,t,cid,group_no))]);
      const g=await Q(`SELECT id FROM kmc_groups WHERE client_id=? AND group_no=?`,cid,group_no).first();
      await audit('group',g.id,'create',{group_no,leader:lead.name,passengers:pax.length,from:pax.map(p=>p.booking_no).join(', ')});
      return json({ok:true, id:g.id, group_no, leader_id:lead.id});
    }
    const base=body.from_passenger_id?await paxOf(body.from_passenger_id):null;
    if(body.from_passenger_id&&(!base||base.status!=='active')) throw err(400,'This booking is not active.');
    if(base?.group_id) throw err(409,'This passenger is already in a group.');
    const by3=counts(body,body.pax), n=all3(by3), lt=base?.pax_type||'adult', given=names(body.names), name=base?.name||clip(body.name,120), departure_id=base?.departure_id||Number(body.departure_id);
    if(!name) throw err(400,'Give the group leader’s name.');
    if(!(n>=2)) throw err(400,'A group needs at least 2 passengers, the leader included.');
    if(!by3[lt]) throw err(400,`Count the group leader too: ${COUNT[lt]} must be at least 1.`);
    tooMany(n); const fares=faresFor(by3), own=fares[lt], rate=fares.adult??price(body.rate);
    const list=places(base?{...by3,[lt]:by3[lt]-1}:by3,given,fares,base?null:{name,phone:clip(body.phone,30),email:clip(body.email,120)});
    await kmcSeats(env,cid,departure_id,base?n-1:n,body);
    const [group_no]=await kmcTake(env,cid,'group','KMC-G',1), plan=clip(body.plan,60)||base?.plan||'', room=kmcRoom(body.room??base?.room);
    await env.DB.batch([
      Q(`INSERT INTO kmc_groups (client_id, group_no, departure_id, rate, notes, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)`,cid,group_no,departure_id,rate,text(body.notes),t,by,t,by),
      ...(base?[Q(`INSERT INTO kmc_group_members (passenger_id, client_id, group_id, named, at) SELECT ?, ?, id, 1, ? FROM kmc_groups WHERE client_id=? AND group_no=?`,base.id,cid,t,cid,group_no),
        Q(`UPDATE kmc_passengers SET package_cost=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`,own,t,by,cid,base.id),
        ...(body.share_payments?[Q(`INSERT OR IGNORE INTO kmc_group_payments (payment_id, client_id, group_id) SELECT y.id, ?, g.id FROM kmc_payments y, kmc_groups g WHERE y.client_id=? AND y.passenger_id=? AND y.status<>'reversed' AND g.client_id=? AND g.group_no=?`,cid,cid,base.id,cid,group_no)]:[])]:[]),
      ...await seats(group_no,list,{plan, departure_id, start:base?2:1, lead_id:base?null:Number(body.lead_id)||null}),
      ...(by3.child||by3.infant?[saveRates(group_no,fares.child,fares.infant)]:[]),
      ...(room?kmcRoomSetGroup(env,cid,group_no,room):[]),
      Q(`UPDATE kmc_groups SET leader_id=(SELECT MIN(passenger_id) FROM kmc_group_members m WHERE m.group_id=kmc_groups.id) WHERE client_id=? AND group_no=?`,cid,group_no)]);
    const g=await Q(`SELECT * FROM kmc_groups WHERE client_id=? AND group_no=?`,cid,group_no).first();
    await audit('group',g.id,'create',{group_no,leader:name,passengers:n,...mix(by3),rate,...(room?{room}:{}),...(base?{from:base.booking_no,package_cost:[base.package_cost,own],payments_shared:!!body.share_payments}:{})});
    return json({ok:true, id:g.id, group_no, leader_id:g.leader_id});
  }
  if(path==='/groups/add'){
    need('passengers');
    const g=await groupOf(body.id), given=names(body.names), join=[...new Set((Array.isArray(body.passenger_ids)?body.passenger_ids:[]).map(Number).filter(Boolean))];
    const by3=counts(body,Math.max(given.length,Math.round(Number(body.count)||0)));
    for(const k of TYPES) by3[k]=Math.max(by3[k],given.filter(x=>kmcPaxType(x.type)===k).length);
    const count=all3(by3), fares=faresFor(by3,g), rate=fares.adult;
    if(count<1&&!join.length) throw err(400,'Say how many passengers to add.');
    const had=await Q(`SELECT COUNT(*) AS n, SUM(p.status='active') AS live, (SELECT plan FROM kmc_passengers WHERE id=?) AS plan FROM kmc_group_members m JOIN kmc_passengers p ON p.id=m.passenger_id WHERE m.client_id=? AND m.group_id=?`,g.leader_id,cid,g.id).first();
    tooMany(Number(had.live||0)+count+join.length);
    for(const id of join){ const p=await paxOf(id); if(!p||p.status!=='active'||p.departure_id!==g.departure_id) throw err(400,'Only an active passenger of the same departure can join the group.'); if(p.group_id) throw err(409,`${p.name} is already in a group.`); }
    await kmcSeats(env,cid,g.departure_id,count,body);
    // A group that all shares the same way: whoever joins does too.
    const rooms=new Set((await load()).passengers.filter(p=>p.group_id===g.id&&p.status==='active').map(p=>p.room)), room=rooms.size===1?[...rooms][0]:'';
    await env.DB.batch([...await seats(g.group_no,places(by3,given,fares),{plan:had.plan, departure_id:g.departure_id, start:had.n+1}),
      // The first child or infant sets the group's price for that type.
      ...((fares.child!=null&&g.child_rate==null)||(fares.infant!=null&&g.infant_rate==null)?[saveRates(g.group_no,g.child_rate??fares.child,g.infant_rate??fares.infant)]:[]),
      ...join.map(id=>Q(`INSERT INTO kmc_group_members (passenger_id, client_id, group_id, named, at) VALUES (?,?,?,1,?)`,id,cid,g.id,t)),
      ...(room?kmcRoomSetGroup(env,cid,g.group_no,room,true):[]),
      Q(`UPDATE kmc_groups SET updated_at=?, updated_by=? WHERE id=?`,t,by,g.id)]);
    await audit('group',g.id,'add passengers',{added:count+join.length,...mix(by3),rate:rate||undefined,names:given.map(x=>x.name).join(', ')||undefined});
    return json({ok:true, id:g.id, added:count+join.length});
  }
  if(path==='/groups/names'){
    need('passengers');
    const g=await groupOf(body.id), given=names(body.names); if(!given.length) throw err(400,'Write at least one name.');
    const open=((await Q(`SELECT p.id, COALESCE(t.type,'adult') AS type FROM kmc_group_members m JOIN kmc_passengers p ON p.id=m.passenger_id LEFT JOIN kmc_pax_types t ON t.passenger_id=p.id WHERE m.client_id=? AND m.group_id=? AND m.named=0 AND p.status='active' ORDER BY p.id`,cid,g.id).all()).results)||[];
    if(given.length>open.length) throw err(400,open.length?`Only ${open.length} seat${open.length===1?' is':'s are'} still without a name. Use Add passengers for the others.`:'Every seat already has a name. Use Add passengers to add more.');
    // A child's name goes to a child's seat.
    const free=open.slice(), to=given.map(w=>{ const i=free.findIndex(o=>!w.type||o.type===w.type); if(i<0) throw err(400,`There are more ${COUNT[w.type]} named than seats without a name. Use Add passengers for the others.`); return free.splice(i,1)[0].id; });
    await env.DB.batch(given.flatMap((w,i)=>[Q(`UPDATE kmc_passengers SET name=?, phone=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`,w.name,w.phone,t,by,cid,to[i]),Q(`UPDATE kmc_group_members SET named=1 WHERE passenger_id=?`,to[i])]));
    await audit('group',g.id,'names added',{names:given.map(x=>x.name).join(', ')});
    return json({ok:true, named:given.length});
  }
  if(path==='/groups/update'){
    need('passengers');
    const g=await groupOf(body.id), next={leader_id:Number(body.leader_id)||g.leader_id, departure_id:Number(body.departure_id)||g.departure_id, rate:body.rate==null||body.rate===''?g.rate:price(body.rate),
      ...Object.fromEntries(['child','infant'].map(k=>[RATE[k],body[RATE[k]]==null||body[RATE[k]]===''?g[RATE[k]]:fare(k,body[RATE[k]])])), notes:body.notes==null?g.notes:text(body.notes)};
    if(next.leader_id!==g.leader_id){ const p=await paxOf(next.leader_id); if(!p||p.group_id!==g.id||p.status!=='active') throw err(400,'The leader must be an active passenger of this group.'); }
    const room=kmcRoom(body.room);
    const live=`client_id=? AND status='active' AND id IN (SELECT passenger_id FROM kmc_group_members WHERE client_id=? AND group_id=?)`;
    if(next.departure_id!==g.departure_id) await kmcSeats(env,cid,next.departure_id,(await Q(`SELECT COUNT(*) AS n FROM kmc_passengers WHERE ${live}`,cid,cid,g.id).first()).n,body);
    await env.DB.batch([
      Q(`UPDATE kmc_groups SET leader_id=?, departure_id=?, rate=?, notes=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`,next.leader_id,next.departure_id,next.rate,next.notes,t,by,cid,g.id),
      ...(next.departure_id!==g.departure_id?[Q(`UPDATE kmc_passengers SET departure_id=?, updated_at=?, updated_by=? WHERE ${live}`,next.departure_id,t,by,cid,cid,g.id)]:[]),
      ...(next.child_rate!==g.child_rate||next.infant_rate!==g.infant_rate?[saveRates(g.group_no,next.child_rate,next.infant_rate)]:[]),
      ...kmcRoomSetGroup(env,cid,g.group_no,room),
      // A passenger with a price of their own keeps it.
      ...TYPES.filter(k=>g[RATE[k]]!=null&&next[RATE[k]]!==g[RATE[k]]).map(k=>Q(`UPDATE kmc_passengers SET package_cost=?, updated_at=?, updated_by=? WHERE package_cost=? AND COALESCE((SELECT type FROM kmc_pax_types WHERE passenger_id=kmc_passengers.id),'adult')=? AND ${live}`,next[RATE[k]],t,by,g[RATE[k]],k,cid,cid,g.id))]);
    await audit('group',g.id,'update',{...Object.fromEntries(Object.keys(next).filter(k=>String(next[k]??'')!==String(g[k]??'')).map(k=>[k,[g[k]??'',next[k]??'']])),...(room===undefined?{}:{room:room||'not chosen'})});
    return json({ok:true, id:g.id});
  }

  if(path==='/settle'){
    need('cancel_passenger');
    const kind=body.kind, amount=m2(body.amount), all=await load(), money=kmcMoney(all,settings.instalments), p=all.passengers.find(x=>x.id===Number(body.passenger_id));
    if(!p||p.status!=='cancelled') throw err(400,'Only a cancelled passenger’s money can be settled.');
    if(!KIND[kind]) throw err(400,'Choose what to do with the money.');
    if(!(amount>0)) throw err(400,'Amount must be a number above 0.');
    const left=money.passengers[p.id].refundable; if(amount>left+0.004) throw err(400,`Only ${inr(left)} is left to settle for ${p.name}.`);
    const moved_on=isDay(body.moved_on)?body.moved_on:t.slice(0,10), method_=clip(body.method,40), reference=clip(body.reference,80); let to=null;
    if(moved_on>new Date(Date.now()+86400e3).toISOString().slice(0,10)) throw err(400,'The date is in the future.');
    if(kind==='refund'){ if(!method_) throw err(400,'Choose how the refund was paid.'); if(method_.toLowerCase()!=='cash'&&!reference) throw err(400,'Give the transaction / reference number (only cash can be without one).'); }
    if(kind==='transfer'){
      to=all.passengers.find(x=>x.id===Number(body.to_passenger_id)); if(!to||to.status!=='active') throw err(400,'Choose the passenger who gets this money.');
      const due=money.passengers[to.id].balance; if(amount>due+0.004) throw err(400,`${to.name} has only ${inr(due)} left to pay.`);
    }
    if(kind==='group'){
      const s=money.groups[p.group_id]; if(!s?.pax) throw err(400,'There is no group booking to adjust this against.');
      if(amount>s.balance+0.004) throw err(400,`The group has only ${inr(s.balance)} left to pay.`);
    }
    const [no]=await kmcTake(env,cid,'move','KMC-A',1);
    // Checked again in the statement itself, so two people settling at once can't give the same money twice.
    const r=await Q(`INSERT INTO kmc_moves (client_id, move_no, kind, group_id, from_passenger, to_passenger, amount, moved_on, method, reference, note, by, at) SELECT ?1,?3,?4,?5,?2,?6,?7,?8,?9,?10,?11,?12,?13 WHERE ${KMC_HELD}>=?7-0.004`,
      cid,p.id,no,kind,p.group_id||null,to?.id||null,amount,moved_on,kind==='refund'?method_:'',kind==='refund'?reference:'',text(body.note,300),by,t).run();
    if(!r.meta.changes) throw err(409,'Someone else just settled this. Refresh and check it.');
    await audit('settlement',r.meta.last_row_id,KIND[kind].toLowerCase(),{no,passenger:p.booking_no,amount,...(to?{to:to.booking_no}:{}),...(reference?{reference}:{})});
    return json({ok:true, id:r.meta.last_row_id, move_no:no, left:m2(left-amount)});
  }
  if(path==='/settle/reverse'){
    need('cancel_passenger');
    const reason=clip(body.reason,300); if(!reason) throw err(400,'Give the reason for the reversal.');
    const x=await Q(`SELECT * FROM kmc_moves WHERE client_id=? AND id=?`,cid,Number(body.id)||0).first();
    if(!x||x.kind==='share') throw err(404,'Entry not found');
    if(x.status==='reversed') return json({ok:true});
    const to=x.to_passenger?await paxOf(x.to_passenger):null;
    if((to?.status==='cancelled'&&await kmcHeld(env,cid,to.id)<Number(x.amount)-0.004)||(x.kind==='group'&&await Q(`SELECT 1 AS y FROM kmc_moves WHERE client_id=? AND src_move_id=? AND status='active'`,cid,x.id).first()))
      throw err(409,'Part of this money was already used for another passenger who cancelled. Record a new entry instead.');
    await Q(`UPDATE kmc_moves SET status='reversed', reversed_by=?, reversed_at=?, reverse_reason=? WHERE client_id=? AND id=? AND status='active'`,by,t,reason,cid,x.id).run();
    await audit('settlement',x.id,'reverse',{no:x.move_no,kind:x.kind,amount:x.amount,reason});
    return json({ok:true});
  }
  return null;
}
