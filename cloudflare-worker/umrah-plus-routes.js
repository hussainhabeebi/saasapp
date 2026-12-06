/* ── 🕌 Umrah & Visa Ops — policies, documents, rooms, trip day, customer link, insights, cash-up ─────
   Reached through handleUmrahOps for /umrah-ops/plus/* (signed-in staff) and /umrah-ops/public/*
   (the customer's private trip link — no login, a random token per booking). Pure rules are in
   umrah-plus.js; the main module hands over its helpers in `ctx`.

   GET  /umrah-ops/plus/trip?departure_id=        payment rule per booking, guardian / document gaps,
                                                   feedback for the trip
   POST /umrah-ops/plus/release {departure_id}    confirmed bookings past the deposit deadline → waiting list
   POST /umrah-ops/plus/docs {passenger_id, doc, on}
   GET  /umrah-ops/plus/rooms/auto?departure_id=  proposed room plan     POST /umrah-ops/plus/rooms {departure_id, assignments}
   POST /umrah-ops/plus/checkin {passenger_id, point, on}
   POST /umrah-ops/plus/share {booking_id}        → token for the customer link (created once)
   POST /umrah-ops/plus/visas/bulk {ids, status?, supplier?, batch_ref?}
   POST /umrah-ops/plus/visas/link {visa_ids, booking_id}   standalone visa customer added to a trip
   GET  /umrah-ops/plus/season?from=&to=          trips compared, staff performance, agent scorecard
   GET  /umrah-ops/plus/rebook                    past customers who rated the trip 4+ (invite again)
   GET|POST /umrah-ops/plus/letterheads/page?id= {id, data}   uploaded letterhead design (A4 image made from a PDF / Word file)
   GET|POST /umrah-ops/plus/letterheads           companies printed on receipts, confirmations, invoices (logo, address…)
   GET|POST /umrah-ops/plus/accounting {enabled, since, methods}   link to the Accounting ledger (umrah-accounting.js)
   POST /umrah-ops/plus/accounting/sync           re-derive the ledger now
   GET  /umrah-ops/plus/trip-pl?from=&to=&departure_id=   profit & loss per trip (cost centre) from posted ledger lines
   GET  /umrah-ops/plus/alerts                    needs attention: deposits, documents, minors, rooms, cash-up, feedback
   GET  /umrah-ops/plus/cashup?date=              receipts by staff × method for the day (less supplier payouts) + sign-off
   POST /umrah-ops/plus/cashup {date, counted, note}
   GET  /umrah-ops/public/trip?t=                 customer view: itinerary, payment, visas, documents, pack
   POST /umrah-ops/public/feedback {t, ratings, comment}   after departure, one per booking ── */
import {plusConfig,plusPayRule,plusGuardianIssues,plusDocsMissing,plusAutoRooms,plusRoomWarnings,plusSeason,plusAddDays} from './umrah-plus.js';
import {ufOn,ufTripProfit} from './umrah-finance.js';
import {accLedgerEnsureSchema,getSettings,ensureCoa,ledgerSync} from './accounting-core.js';
import {uoTravellerHistory} from './umrah-travellers.js';
import {umrahAccLink,umrahAccSaveLink,umrahAccEnsureCoa,UMRAH_COA,UMRAH_SOURCE_LABELS} from './umrah-accounting.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const m2=n=>Math.round((Number(n)||0)*100)/100;
const todayIso=()=>new Date().toISOString().slice(0,10);
const day=s=>/^\d{4}-\d{2}-\d{2}$/.test(String(s||''))?String(s):'';

const _ensured=new WeakSet();
async function plusSchema(env){
  if(_ensured.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_share (token TEXT PRIMARY KEY, client_id INTEGER NOT NULL, booking_id INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS uq_uo_share_booking ON uo_share(client_id, booking_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_id INTEGER NOT NULL, departure_id INTEGER NOT NULL, data_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, UNIQUE(client_id, booking_id))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_letterheads (client_id INTEGER PRIMARY KEY, data_json TEXT NOT NULL DEFAULT '{}', updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_lh_pages (client_id INTEGER NOT NULL, lh_id TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(client_id, lh_id))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_cashup (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, date TEXT NOT NULL, data_json TEXT NOT NULL DEFAULT '{}', signed_by TEXT NOT NULL DEFAULT '', signed_at TEXT NOT NULL, UNIQUE(client_id, date))`),
  ]);
  _ensured.add(env.DB);
}
const token=()=>{ const b=new Uint8Array(16); crypto.getRandomValues(b); return [...b].map(x=>x.toString(16).padStart(2,'0')).join(''); };
const RATINGS=['overall','hotel','bus','ameer'];
// The customer link token for a booking (created once). Used by staff routes and Pro WhatsApp messages.
export async function plusShareToken(env,cid,bookingId,by='system'){
  await plusSchema(env);
  let s=await env.DB.prepare(`SELECT token FROM uo_share WHERE client_id=? AND booking_id=?`).bind(cid,bookingId).first();
  if(s) return {token:s.token, created:false};
  await env.DB.prepare(`INSERT OR IGNORE INTO uo_share (token, client_id, booking_id, created_by, created_at) VALUES (?,?,?,?,?)`).bind(token(),cid,bookingId,by,new Date().toISOString()).run();
  s=await env.DB.prepare(`SELECT token FROM uo_share WHERE client_id=? AND booking_id=?`).bind(cid,bookingId).first();
  return {token:s.token, created:true};
}
export const plusTripLink=(pc,tok)=>pc?.trip_url&&tok?`${pc.trip_url}${pc.trip_url.includes('?')?'&':'?'}t=${tok}`:'';

/* ── customer link (no login) ── */
export async function handleUmrahPublic(request,env,deps,{uoOn,loadDepartureBundle,uoPaymentSummary,uoConfig}){
  const {json,getClientById}=deps;
  if(!env.DB) return json({error:'Unavailable'},503);
  await plusSchema(env);
  const url=new URL(request.url), method=request.method;
  const body=method==='POST'?await request.json().catch(()=>({})):{};
  const t=String((method==='POST'?body.t:url.searchParams.get('t'))||'').replace(/[^0-9a-f]/g,'').slice(0,32);
  const share=t.length===32?await env.DB.prepare(`SELECT * FROM uo_share WHERE token=?`).bind(t).first():null;
  if(!share) return json({error:'This link is not valid.'},404);
  const c=await getClientById(env,share.client_id).catch(()=>null);
  if(!c||!uoOn(c)) return json({error:'This link is not valid.'},404);
  const cid=Number(share.client_id);
  const bkRow=await env.DB.prepare(`SELECT * FROM uo_bookings WHERE id=? AND client_id=?`).bind(share.booking_id,cid).first();
  if(!bkRow) return json({error:'This link is not valid.'},404);
  const bk={...J(bkRow.data_json,{}), id:bkRow.id, ref:bkRow.ref, status:bkRow.status, total:bkRow.total, departure_id:bkRow.departure_id, bus_id:bkRow.bus_id};
  const B=await loadDepartureBundle(env,cid,bk.departure_id); const d=B.departure;
  const started=todayIso()>=d.depart_date;
  if(url.pathname==='/umrah-ops/public/feedback' && method==='POST'){
    if(!started) return json({error:'Feedback opens once the trip has started.'},400);
    const ratings={}; for(const k of RATINGS){ const v=Math.round(Number(body.ratings?.[k])); if(v>=1&&v<=5) ratings[k]=v; }
    if(!ratings.overall) return json({error:'Give an overall rating.'},400);
    const data={ratings, comment:String(body.comment||'').trim().slice(0,1000), name:bk.main_name||''};
    await env.DB.prepare(`INSERT INTO uo_feedback (client_id, booking_id, departure_id, data_json, created_at) VALUES (?,?,?,?,?) ON CONFLICT(client_id, booking_id) DO UPDATE SET data_json=excluded.data_json, created_at=excluded.created_at`)
      .bind(cid,bk.id,bk.departure_id,JSON.stringify(data),new Date().toISOString()).run();
    return json({ok:true});
  }
  const cfg=uoConfig(c), pc=cfg.plus;
  const pay=B.payBy.get(Number(bk.id))||uoPaymentSummary(bk.total,[]);
  const bus=B.buses.find(b=>Number(b.id)===Number(bk.bus_id));
  const ps=B.passengers.filter(p=>Number(p.booking_id)===Number(bk.id)&&p.status!=='cancelled');
  const vBy=new Map(B.visas.filter(v=>!['cancelled'].includes(v.visa_status)).map(v=>[Number(v.passenger_id),v]));
  const fb=await env.DB.prepare(`SELECT data_json FROM uo_feedback WHERE client_id=? AND booking_id=?`).bind(cid,bk.id).first();
  return json({
    agency:{name:c.client_name||c.business_name||'', currency:cfg.currency},
    booking:{ref:bk.ref, status:bk.status, main_name:bk.main_name||'', pax:ps.length},
    trip:{package:d.package, depart_date:d.depart_date, return_date:d.return_date, depart_time:d.depart_time||'', report_time:d.report_time||'', pickup:d.pickup||'',
      makkah_hotel:d.makkah_hotel||'', makkah_nights:d.makkah_nights||'', madinah_hotel:d.madinah_hotel||'', madinah_nights:d.madinah_nights||'',
      ameer_name:d.ameer_name||'', ameer_phone:d.ameer_phone||'', guide_name:d.guide_name||'', guide_phone:d.guide_phone||'', bus:bus?.label||''},
    travellers:ps.map(p=>{ const v=vBy.get(Number(p.id)); return {name:p.full_name, pax_type:p.pax_type, seat_no:p.seat_no||'', room:p.room||'',
      visa:p.visa_need==='required'?(v?{status:v.visa_status, type:v.visa_type||''}:{status:'pending'}):{status:p.visa_need}, docs_missing:plusDocsMissing(p,pc.doc_types)}; }),
    pay:{total:pay.total, paid:pay.net, balance:pay.balance, status:pay.status, rule:plusPayRule({...bk,pax:ps.length,created_at:bkRow.created_at},pay,d,pc)},
    pack_notes:pc.pack_notes, feedback:{open:started, given:J(fb?.data_json,null)},
  });
}

/* ── staff routes ── */
export async function handleUmrahPlus(ctx){
  const {env,cid,by,role,cfg,c,json,path,method,q,body,ts,uoCan,deny,fail,audit,loadDepartureBundle,closedTrip,rowPax,bookingAction,visaStatusChange}=ctx;
  await plusSchema(env);
  const pc=cfg.plus;
  const paxRow=async id=>{ const r=await env.DB.prepare(`SELECT p.*, b.status AS b_status FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id WHERE p.id=? AND p.client_id=?`).bind(Number(id)||0,cid).first(); return r?{...rowPax(r),b_status:r.b_status,data:J(r.data_json,{})}:null; };
  const savePax=(id,data)=>env.DB.prepare(`UPDATE uo_passengers SET data_json=?, updated_at=? WHERE id=?`).bind(JSON.stringify(data),ts,id).run();
  const famOf=B=>new Map(B.bookings.map(b=>[Number(b.id),b]));

  if(path==='/umrah-ops/plus/trip' && method==='GET'){
    const B=await loadDepartureBundle(env,cid,q.get('departure_id')); if(!B) return json({error:'Departure not found'},404);
    const bmap=famOf(B), d=B.departure;
    const rules={}; for(const b of B.bookings) if(['confirmed','hold'].includes(b.status)) rules[b.id]=plusPayRule(b,B.payBy.get(Number(b.id)),d,pc);
    const live=B.passengers.filter(p=>p.status!=='cancelled'&&['confirmed','hold'].includes(bmap.get(Number(p.booking_id))?.status));
    const pax=live.map(p=>({...p, family_key:bmap.get(Number(p.booking_id))?.family_key||''}));
    const guardian=Object.fromEntries(plusGuardianIssues(pax,pc.guardian_age,d.depart_date));
    const docs={}; for(const p of live){ const m=plusDocsMissing(p,pc.doc_types); if(m.length) docs[p.id]=m; }
    const {results:fb}=await env.DB.prepare(`SELECT booking_id, data_json, created_at FROM uo_feedback WHERE client_id=? AND departure_id=? ORDER BY id DESC`).bind(cid,d.id).all();
    const items=(fb||[]).map(r=>({booking_id:r.booking_id, ref:bmap.get(Number(r.booking_id))?.ref||'', at:r.created_at, ...J(r.data_json,{})}));
    const avg={}; for(const k of ['overall','hotel','bus','ameer']){ const v=items.map(i=>i.ratings?.[k]).filter(Boolean); if(v.length) avg[k]=Math.round(v.reduce((s,x)=>s+x,0)/v.length*10)/10; }
    const shared=new Set(((await env.DB.prepare(`SELECT booking_id FROM uo_share WHERE client_id=?`).bind(cid).all()).results||[]).map(r=>Number(r.booking_id)));
    return json({config:pc, rules, guardian, docs, docs_total:live.length*pc.doc_types.length, docs_missing:Object.values(docs).reduce((s,m)=>s+m.length,0),
      feedback:{items, avg, count:items.length}, shared:[...shared].filter(id=>bmap.has(id))});
  }
  if(path==='/umrah-ops/plus/release' && method==='POST'){
    if(!uoCan(role,'price_override')) return json({error:'Only a manager can release unpaid seats.'},403);
    const B=await loadDepartureBundle(env,cid,body.departure_id); if(!B) return json({error:'Departure not found'},404);
    { const lk=await closedTrip(env,cid,{departureId:B.departure.id}); if(lk) return fail(lk); }
    const over=B.bookings.filter(b=>b.status==='confirmed'&&plusPayRule(b,B.payBy.get(Number(b.id)),B.departure,pc).status==='deposit_overdue');
    const done=[];
    for(const b of over){ const r=await bookingAction(env,cid,by,role,cfg,{id:b.id,action:'waitlist'},c); if(!r.error){ done.push(b.ref); await audit(env,cid,'booking',b.id,'released','deposit not paid by the deadline',by); } }
    return json({released:done});
  }
  if(path==='/umrah-ops/plus/docs' && method==='POST'){
    if(!uoCan(role,'bookings')) return deny();
    const p=await paxRow(body.passenger_id); if(!p) return json({error:'Traveller not found'},404);
    const doc=String(body.doc||'').slice(0,40); if(!pc.doc_types.includes(doc)) return json({error:'Unknown document.'},400);
    const data={...p.data, docs:{...(p.data.docs||{})}};
    if(body.on) data.docs[doc]={at:ts,by}; else delete data.docs[doc];
    await savePax(p.id,data);
    await audit(env,cid,'booking',p.booking_id,'document',`${p.full_name}: ${doc} ${body.on?'received':'not received'}`,by);
    return json({ok:true, missing:plusDocsMissing(data,pc.doc_types)});
  }
  if(path.startsWith('/umrah-ops/plus/rooms')){
    if(!uoCan(role,'departures')&&!uoCan(role,'bookings')) return deny();
    const B=await loadDepartureBundle(env,cid,method==='GET'?q.get('departure_id'):body.departure_id); if(!B) return json({error:'Departure not found'},404);
    const bmap=famOf(B);
    const pax=B.passengers.filter(p=>p.status!=='cancelled'&&bmap.get(Number(p.booking_id))?.status==='confirmed')
      .map(p=>{ const b=bmap.get(Number(p.booking_id)); return {...p, family_key:b.family_key||'', group_type:b.group_type, ref:b.ref}; });
    if(method==='GET'){ const a=plusAutoRooms(pax); return json({assignments:a, warnings:plusRoomWarnings(pax,a)}); }
    { const lk=await closedTrip(env,cid,{departureId:B.departure.id}); if(lk) return fail(lk); }
    const asg=body.assignments&&typeof body.assignments==='object'?body.assignments:{};
    const clean={}, touched=new Set(), stmts=[];
    for(const p of pax){ if(!(String(p.id) in asg)) continue;
      const a=asg[p.id]||{}, room=String(a.room||'').trim().slice(0,30), room_type=['','sharing','family','double','triple','quad','single'].includes(a.room_type)?a.room_type:'';
      clean[p.id]={room,room_type};
      if(room===(p.room||'')&&room_type===(p.room_type||'')) continue;
      const data={...J((await env.DB.prepare(`SELECT data_json FROM uo_passengers WHERE id=?`).bind(p.id).first())?.data_json,{}), room, room_type};
      stmts.push(env.DB.prepare(`UPDATE uo_passengers SET data_json=?, updated_at=? WHERE id=?`).bind(JSON.stringify(data),ts,p.id)); touched.add(Number(p.booking_id)); }
    // Bookings whose travellers moved get a new rev, so an edit form opened earlier can't overwrite the rooms.
    for(const id of touched) stmts.push(env.DB.prepare(`UPDATE uo_bookings SET rev=rev+1 WHERE id=?`).bind(id));
    if(stmts.length) await env.DB.batch(stmts);
    await audit(env,cid,'departure',B.departure.id,'rooms',`${Object.keys(clean).length} travellers in ${new Set(Object.values(clean).map(x=>x.room).filter(Boolean)).size} rooms`,by);
    return json({ok:true, warnings:plusRoomWarnings(pax,clean)});
  }
  if(path==='/umrah-ops/plus/checkin' && method==='POST'){
    if(!uoCan(role,'readiness')&&!uoCan(role,'bookings')) return deny();
    const p=await paxRow(body.passenger_id); if(!p) return json({error:'Traveller not found'},404);
    const point=String(body.point||'').slice(0,40); if(!pc.checkin_points.includes(point)) return json({error:'Unknown check-in point.'},400);
    const data={...p.data, checkins:{...(p.data.checkins||{})}};
    if(body.on) data.checkins[point]={at:ts,by}; else delete data.checkins[point];
    await savePax(p.id,data);
    return json({ok:true});
  }
  if(path==='/umrah-ops/plus/share' && method==='POST'){
    if(!uoCan(role,'bookings')&&!uoCan(role,'receipts')) return deny();
    const b=await env.DB.prepare(`SELECT id, ref FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(body.booking_id)||0,cid).first();
    if(!b) return json({error:'Booking not found'},404);
    const s=await plusShareToken(env,cid,b.id,by);
    if(s.created) await audit(env,cid,'booking',b.id,'customer_link','created',by);
    return json({token:s.token, url:plusTripLink(pc,s.token)});
  }
  if(path==='/umrah-ops/plus/visas/bulk' && method==='POST'){
    if(!uoCan(role,'visas_process')) return deny();
    const ids=[...new Set((Array.isArray(body.ids)?body.ids:[]).map(Number).filter(Boolean))].slice(0,200);
    if(!ids.length) return json({error:'Pick at least one visa.'},400);
    const supplier=String(body.supplier||'').trim().slice(0,80), batch=String(body.batch_ref||'').trim().slice(0,40);
    const results=[];
    for(const id of ids){
      const row=await env.DB.prepare(`SELECT id, ref, data_json FROM uo_visas WHERE id=? AND client_id=?`).bind(id,cid).first();
      if(!row){ results.push({id,error:'not found'}); continue; }
      if(supplier||batch){ const data={...J(row.data_json,{}), ...(supplier?{supplier}:{}), ...(batch?{batch_ref:batch}:{})};
        await env.DB.prepare(`UPDATE uo_visas SET data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(JSON.stringify(data),by,ts,id).run(); }
      if(body.status){ const r=await visaStatusChange(id,{status:body.status}); if(r.error){ results.push({id,ref:row.ref,error:r.error}); continue; } }
      if(batch) await audit(env,cid,'visa',id,'batch',`${batch}${supplier?' · '+supplier:''}`,by);
      results.push({id,ref:row.ref,ok:true});
    }
    return json({results, done:results.filter(r=>r.ok).length, failed:results.filter(r=>r.error).length});
  }
  // A standalone visa customer added to a trip: the booking was made with the visa marked "existing"
  // (no second visa charge); here the visa and the booking point at each other.
  if(path==='/umrah-ops/plus/visas/link' && method==='POST'){
    if(!uoCan(role,'bookings')) return deny();
    const b=await env.DB.prepare(`SELECT id, ref, departure_id, data_json FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(body.booking_id)||0,cid).first();
    if(!b) return json({error:'Booking not found'},404);
    const ids=[...new Set((Array.isArray(body.visa_ids)?body.visa_ids:[]).map(Number).filter(Boolean))].slice(0,50);
    const linked=[];
    for(const id of ids){
      const v=await env.DB.prepare(`SELECT id, ref, booking_id, data_json FROM uo_visas WHERE id=? AND client_id=?`).bind(id,cid).first();
      if(!v||v.booking_id) continue;
      const data={...J(v.data_json,{}), trip_booking_id:b.id, trip_booking_ref:b.ref, trip_departure_id:b.departure_id};
      await env.DB.prepare(`UPDATE uo_visas SET data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(JSON.stringify(data),by,ts,v.id).run();
      await audit(env,cid,'visa',v.id,'added_to_trip',b.ref,by);
      linked.push({id:v.id,ref:v.ref});
    }
    if(linked.length){ const bd=J(b.data_json,{}); const have=new Map((bd.linked_visas||[]).map(x=>[x.id,x])); for(const x of linked) have.set(x.id,x);
      await env.DB.prepare(`UPDATE uo_bookings SET data_json=? WHERE id=?`).bind(JSON.stringify({...bd,linked_visas:[...have.values()]}),b.id).run();
      await audit(env,cid,'booking',b.id,'visas_linked',linked.map(x=>x.ref).join(', '),by); }
    return json({linked});
  }
  if(path==='/umrah-ops/plus/season' && method==='GET'){
    if(!uoCan(role,'export_financial')) return json({error:'Only management or accounts can see these figures.'},403);
    const from=day(q.get('from'))||plusAddDays(todayIso(),-365), to=day(q.get('to'))||plusAddDays(todayIso(),180);
    const {results:ds}=await env.DB.prepare(`SELECT id FROM uo_departures WHERE client_id=? AND depart_date>=? AND depart_date<=? AND status<>'cancelled' ORDER BY depart_date LIMIT 120`).bind(cid,from,to).all();
    const costs=uoCan(role,'view_costs');
    const trips=[];
    for(const {id} of ds||[]){
      const B=await loadDepartureBundle(env,cid,id); if(!B) continue; const d=B.departure;
      const bookings=B.bookings.map(b=>({...b, pay:B.payBy.get(Number(b.id)), rule:['confirmed','hold'].includes(b.status)?plusPayRule(b,B.payBy.get(Number(b.id)),d,pc):null}));
      let cost=null;
      if(costs){ cost=0; for(const b of bookings.filter(x=>x.status==='confirmed')){ const r=b.rates||d, ps=B.passengers.filter(p=>Number(p.booking_id)===Number(b.id)&&p.status!=='cancelled');
        cost+=ps.length*((+r.cost_per_pax||0)+(+r.hamla_share_per_pax||0))+ps.filter(p=>p.visa_need==='required').length*(+r.visa_cost||0); }
        // 💼 Finance on: supplier bills tagged to the trip replace the estimates (same rule as Trip profitability).
        if(ufOn(c)){ try{ const sold=bookings.filter(x=>x.status==='confirmed'), ids=new Set(sold.map(b=>Number(b.id)));
          const px=B.passengers.filter(p=>ids.has(Number(p.booking_id))&&p.status!=='cancelled');
          const {results:bills}=await env.DB.prepare(`SELECT kind, category, amount, reversed_at FROM uo_supplier_txns WHERE client_id=? AND departure_id=?`).bind(cid,d.id).all();
          if((bills||[]).some(x=>x.kind==='bill'&&!x.reversed_at)) cost=ufTripProfit({sales:0,pax:px.length,visas:px.filter(p=>p.visa_need==='required').length,dep:d,bills:bills||[]}).costs;
        }catch(e){} } }
      trips.push({dep:d, bookings, visas:B.visas, allocated:B.buses.reduce((s,b)=>s+(Number(b.allocated)||0),0), cost});
    }
    return json({from, to, ...plusSeason(trips)});
  }
  if(path==='/umrah-ops/plus/rebook' && method==='GET'){
    if(!uoCan(role,'bookings')) return deny();
    const {results}=await env.DB.prepare(`SELECT f.data_json AS f, f.created_at AS at, b.id, b.ref, b.data_json AS b, d.package, d.depart_date FROM uo_feedback f JOIN uo_bookings b ON b.id=f.booking_id JOIN uo_departures d ON d.id=f.departure_id WHERE f.client_id=? ORDER BY f.id DESC LIMIT 300`).bind(cid).all();
    const rows=(results||[]).map(r=>{ const f=J(r.f,{}), b=J(r.b,{}); return {booking_id:r.id, ref:r.ref, name:b.main_name||'', phone:b.main_phone||'', package:r.package, depart_date:r.depart_date, rating:f.ratings?.overall||0, comment:f.comment||'', at:r.at}; });
    return json({customers:rows.filter(r=>r.rating>=4)});
  }
  if(path==='/umrah-ops/plus/letterheads/page'){
    const id=String((method==='GET'?q.get('id'):body.id)||'').replace(/[^\w-]/g,'').slice(0,20); if(!id) return json({error:'Which letterhead?'},400);
    if(method==='GET'){ const r=await env.DB.prepare(`SELECT data FROM uo_lh_pages WHERE client_id=? AND lh_id=?`).bind(cid,id).first(); return json({id, data:r?.data||''}); }
    if(!uoCan(role,'settings')) return json({error:'Only a manager can change letterheads.'},403);
    const data=String(body.data||'');
    if(!data){ await env.DB.prepare(`DELETE FROM uo_lh_pages WHERE client_id=? AND lh_id=?`).bind(cid,id).run(); return json({ok:true}); }
    if(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data)||data.length>1800000) return json({error:'The letterhead design must be an image under about 1.3 MB (it is made from your PDF / Word file in the browser).'},400);
    await env.DB.prepare(`INSERT INTO uo_lh_pages (client_id, lh_id, data, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id, lh_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`).bind(cid,id,data,ts).run();
    await audit(env,cid,'settings',null,'letterhead_design',id,by);
    return json({ok:true});
  }
  if(path==='/umrah-ops/plus/letterheads'){
    const pages=async()=>new Set((((await env.DB.prepare(`SELECT lh_id FROM uo_lh_pages WHERE client_id=?`).bind(cid).all()).results)||[]).map(r=>r.lh_id));
    if(method==='GET'){ const r=await env.DB.prepare(`SELECT data_json FROM uo_letterheads WHERE client_id=?`).bind(cid).first(); const d={...{list:[],default_id:''},...J(r?.data_json,{})}, pg=await pages();
      return json({...d, list:d.list.map(x=>({...x, has_page:pg.has(x.id)}))}); }
    if(method!=='POST') return json({error:'Method not allowed'},405);
    if(!uoCan(role,'settings')) return json({error:'Only a manager can change letterheads.'},403);
    const clip=(v,n)=>String(v??'').trim().slice(0,n);
    const list=(Array.isArray(body.list)?body.list:[]).slice(0,8).map((x,i)=>{
      const logo=String(x?.logo||'');
      if(logo&&(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo)||logo.length>400000)) throw Object.assign(new Error(`Logo for ${clip(x?.name,60)||'company '+(i+1)} must be a PNG, JPG or WebP under 300 KB.`),{status:400});
      return {id:clip(x?.id,20).replace(/[^\w-]/g,'')||'lh'+(i+1)+Date.now().toString(36), name:clip(x?.name,120), address:clip(x?.address,300), phone:clip(x?.phone,60), email:clip(x?.email,120),
        website:clip(x?.website,120), reg:clip(x?.reg,120), footer:clip(x?.footer,300), color:/^#[0-9a-f]{6}$/i.test(String(x?.color||''))?x.color:'#0369A1', logo,
        // Uploaded design: blank space kept for the document (mm from the page edges).
        mt:Math.min(150,Math.max(0,Math.round(Number(x?.mt??45)))), mb:Math.min(120,Math.max(0,Math.round(Number(x?.mb??30)))), ms:Math.min(50,Math.max(0,Math.round(Number(x?.ms??15))))};
    }).filter(x=>x.name);
    const ids=list.map(x=>x.id); if(new Set(ids).size!==ids.length) return json({error:'Two letterheads have the same id.'},400);
    const data={list, default_id:ids.includes(body.default_id)?body.default_id:(ids[0]||'')};
    await env.DB.prepare(`INSERT INTO uo_letterheads (client_id, data_json, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET data_json=excluded.data_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(cid,JSON.stringify(data),by,ts).run();
    // Designs of removed letterheads go too.
    const keep=new Set(ids); for(const lid of await pages()) if(!keep.has(lid)) await env.DB.prepare(`DELETE FROM uo_lh_pages WHERE client_id=? AND lh_id=?`).bind(cid,lid).run();
    { const pg=await pages(); data.list=data.list.map(x=>({...x, has_page:pg.has(x.id)})); }
    await audit(env,cid,'settings',null,'letterheads',list.map(x=>x.name).join(', ')||'none',by);
    return json(data);
  }
  if(path.startsWith('/umrah-ops/plus/accounting')){
    if(!uoCan(role,'export_financial')&&!uoCan(role,'settings')) return json({error:'Only management or accounts can use the accounting link.'},403);
    await accLedgerEnsureSchema(env);
    // A fresh book starts in the Umrah currency (the ledger would otherwise default to INR).
    await env.DB.prepare(`INSERT OR IGNORE INTO acc_settings (client_id, base_currency, updated_at) VALUES (?,?,?)`).bind(cid,cfg.currency,ts).run();
    const settings=await getSettings(env,cid);
    const sync=async()=>{ const r=await ledgerSync(env,cid,by,settings); return {posted:r.posted, reposted:r.reposted, voided:r.voided, warnings:(r.warnings||[]).filter(w=>w.kind==='umrah'||/^(Umrah|Visa|Trip|Travel|B2B|Cash-up)/.test(String(w.message))).map(w=>w.message)}; };
    if(path==='/umrah-ops/plus/accounting/currency' && method==='POST'){
      if(!uoCan(role,'settings')) return json({error:'Only a manager can change the books\' currency.'},403);
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM acc_journals WHERE client_id=? AND status='posted'`).bind(cid).first();
      if(Number(n?.n)) return json({error:`The books already have ${n.n} posted entries in ${settings.base_currency} — change the currency in Accounting → Settings with your accountant.`},409);
      await env.DB.prepare(`UPDATE acc_settings SET base_currency=?, updated_at=? WHERE client_id=?`).bind(cfg.currency,ts,cid).run();
      await audit(env,cid,'settings',null,'books_currency',`${settings.base_currency} → ${cfg.currency} (CRM currency)`,by);
      return json({ok:true, currency:cfg.currency});
    }
    if(path==='/umrah-ops/plus/accounting/sync' && method==='POST'){ const link=await umrahAccLink(env,cid); if(!link.enabled) return json({error:'Switch on the accounting link first.'},400); return json(await sync()); }
    if(method==='POST'){
      if(!uoCan(role,'settings')) return json({error:'Only a manager can change the accounting link.'},403);
      const link=await umrahAccSaveLink(env,cid,{enabled:body.enabled===true,since:body.since,methods:body.methods},by);
      let added=0; if(link.enabled){ await ensureCoa(env,cid,settings); added=await umrahAccEnsureCoa(env,cid); }
      await audit(env,cid,'settings',null,'accounting_link',`${link.enabled?'on':'off'}${link.since?' from '+link.since:''}${added?` · ${added} travel accounts added`:''}`,by);
      return json({link, accounts_added:added, sync:await sync()});
    }
    const link=await umrahAccLink(env,cid);
    const acc=((await env.DB.prepare(`SELECT id, code, name, type, subtype, system_key FROM acc_accounts WHERE client_id=? AND is_active=1 ORDER BY code`).bind(cid).all()).results)||[];
    const {results:sum}=await env.DB.prepare(`SELECT source_type, COUNT(*) n, SUM(total) t FROM acc_journals WHERE client_id=? AND status='posted' AND source_type LIKE 'umrah_%' GROUP BY source_type`).bind(cid).all();
    const keys=UMRAH_COA.map(r=>r[4]).concat(['AR','AP']);
    const {results:bal}=await env.DB.prepare(`SELECT a.system_key k, a.code, a.name, a.type, SUM(l.debit) d, SUM(l.credit) c FROM acc_journal_lines l JOIN acc_journals j ON j.id=l.journal_id JOIN acc_accounts a ON a.id=l.account_id
      WHERE l.client_id=? AND j.status='posted' AND a.system_key IN (${keys.map(()=>'?').join(',')}) GROUP BY a.id`).bind(cid,...keys).all();
    const posted=Number((await env.DB.prepare(`SELECT COUNT(*) n FROM acc_journals WHERE client_id=? AND status='posted'`).bind(cid).first())?.n)||0;
    return json({link, currency:{books:settings.base_currency, umrah:cfg.currency, crm:cfg.currency_source==='crm', books_empty:!posted}, lock_date:settings.lock_date||'',
      pay_accounts:acc.filter(a=>a.type==='asset'&&['cash','bank'].includes(a.subtype)).map(a=>({id:a.id,code:a.code,name:a.name})),
      entries:(sum||[]).map(r=>({type:r.source_type,label:UMRAH_SOURCE_LABELS[r.source_type]||r.source_type,count:r.n,total:m2(r.t)})),
      balances:(bal||[]).map(r=>({key:r.k,code:r.code,name:r.name,balance:m2(['asset','expense'].includes(r.type)?(r.d-r.c):(r.c-r.d))}))});
  }
  // 📒 Trip P&L: posted ledger lines grouped by trip. A journal belongs to a trip through its Umrah
  // source (booking ref, supplier entry, receipt, cost release) or, for manual journals, Branch = trip code.
  if(path==='/umrah-ops/plus/trip-pl' && method==='GET'){
    if(!uoCan(role,'export_financial')) return json({error:'Only management or accounts can see trip profit and loss.'},403);
    const link=await umrahAccLink(env,cid);
    if(!link.enabled) return json({error:'Switch on the accounting link (Payments & Refunds → Accounting link) to build trip P&L from the books.',link_off:true},400);
    await accLedgerEnsureSchema(env);
    const one=Number(q.get('departure_id'))||0, from=day(q.get('from'))||plusAddDays(todayIso(),-365), to=day(q.get('to'))||plusAddDays(todayIso(),180);
    const rows=async(sql,...b)=>((await env.DB.prepare(sql).bind(cid,...b).all()).results)||[];
    const deps=one?await rows(`SELECT id, code, package, depart_date, return_date, status FROM uo_departures WHERE client_id=? AND id=?`,one)
      :await rows(`SELECT id, code, package, depart_date, return_date, status FROM uo_departures WHERE client_id=? AND depart_date>=? AND depart_date<=? AND status<>'cancelled' ORDER BY depart_date`,from,to);
    const depSet=new Map(deps.map(d=>[Number(d.id),d])), byCode=new Map(deps.filter(d=>d.code).map(d=>[String(d.code),Number(d.id)]));
    const bk=await rows(`SELECT id, ref, departure_id, status, pax FROM uo_bookings WHERE client_id=?`);
    const bkRef=new Map(bk.map(b=>[b.ref,Number(b.departure_id)])), bkId=new Map(bk.map(b=>[Number(b.id),Number(b.departure_id)]));
    const pays=await rows(`SELECT receipt_no, target_type, target_id FROM uo_payments WHERE client_id=?`);
    const payDep=new Map(pays.filter(p=>p.target_type==='booking').map(p=>[p.receipt_no,bkId.get(Number(p.target_id))]));
    let txDep=new Map(); try{ txDep=new Map((await rows(`SELECT no, departure_id FROM uo_supplier_txns WHERE client_id=? AND departure_id IS NOT NULL`)).map(t=>[t.no,Number(t.departure_id)])); }catch(e){}
    const resolve=j=>{
      if(['umrah_sale','umrah_deposit_apply','umrah_cancel'].includes(j.source_type)) return bkRef.get(j.source_ref);
      if(j.source_type==='umrah_cost_release') return Number(String(j.source_ref).replace('dep-',''));
      if(['umrah_supplier_bill','umrah_supplier_payment'].includes(j.source_type)) return txDep.get(j.source_ref);
      if(j.source_type==='umrah_receipt') return payDep.get(j.source_ref);
      return j.branch&&byCode.has(String(j.branch))?byCode.get(String(j.branch)):null;
    };
    const codes=[...byCode.keys()];
    const lines=await rows(`SELECT j.id jid, j.entry_no, j.entry_date, j.memo, j.source_type, j.source_ref, j.branch, l.debit, l.credit, a.code, a.name, a.type, a.system_key FROM acc_journals j JOIN acc_journal_lines l ON l.journal_id=j.id JOIN acc_accounts a ON a.id=l.account_id
      WHERE j.client_id=? AND j.status='posted' AND (j.source_type LIKE 'umrah_%'${codes.length?` OR j.branch IN (${codes.map(()=>'?').join(',')})`:''})`,...codes);
    const T=new Map(), other={visa:{revenue:0,cost:0}, unlinked:{revenue:0,cost:0}};
    const get=id=>{ if(!T.has(id)){ const d=depSet.get(id); T.set(id,{departure_id:id, code:d.code||'', package:d.package, depart_date:d.depart_date, return_date:d.return_date||'', status:d.status, departed:d.depart_date<=todayIso(),
      revenue:new Map(), costs:new Map(), deposits_held:0, prepaid:0, journals:new Map()}); } return T.get(id); };
    for(const l of lines){
      const id=resolve(l), inc=l.type==='income', exp=l.type==='expense', amt=inc?m2(l.credit-l.debit):m2(l.debit-l.credit);
      if(!id||!depSet.has(id)){
        if(one||!(inc||exp)||l.entry_date<from||l.entry_date>to) continue;
        const b=['umrah_visa','umrah_visa_cancel'].includes(l.source_type)?other.visa:other.unlinked; if(inc) b.revenue+=amt; else b.cost+=amt; continue;
      }
      const t=get(id);
      if(inc||exp){ const m=inc?t.revenue:t.costs, k=`${l.code}|${l.name}`; m.set(k,m2((m.get(k)||0)+amt)); }
      else if(l.system_key==='TRAVEL_DEPOSITS') t.deposits_held=m2(t.deposits_held+l.credit-l.debit);
      else if(l.system_key==='TRAVEL_PREPAID') t.prepaid=m2(t.prepaid+l.debit-l.credit);
      if(one&&(inc||exp)){ const j=t.journals.get(l.jid)||{entry_no:l.entry_no, date:l.entry_date, memo:l.memo, source:UMRAH_SOURCE_LABELS[l.source_type]||(l.source_type==='manual'?'Manual journal':l.source_type), amount:0}; j.amount=m2(j.amount+(inc?amt:-amt)); t.journals.set(l.jid,j); }
    }
    const pax=new Map(); for(const b of bk) if(b.status==='confirmed') pax.set(Number(b.departure_id),(pax.get(Number(b.departure_id))||0)+(Number(b.pax)||0));
    const list=deps.map(d=>get(Number(d.id))).map(t=>{
      const rev=[...t.revenue].map(([k,v])=>{ const [code,name]=k.split('|'); return {code,name,amount:v}; }).filter(x=>x.amount);
      const cost=[...t.costs].map(([k,v])=>{ const [code,name]=k.split('|'); return {code,name,amount:v}; }).filter(x=>x.amount);
      const R=m2(rev.reduce((s,x)=>s+x.amount,0)), C=m2(cost.reduce((s,x)=>s+x.amount,0)), P=m2(R-C), n=pax.get(t.departure_id)||0;
      return {departure_id:t.departure_id, code:t.code, package:t.package, depart_date:t.depart_date, return_date:t.return_date, status:t.status, departed:t.departed, pax:n,
        revenue:rev, costs:cost, revenue_total:R, cost_total:C, profit:P, margin:R?Math.round(P*1000/R)/10:0, profit_per_pax:n?m2(P/n):0, deposits_held:t.deposits_held, prepaid:t.prepaid,
        ...(one?{journals:[...t.journals.values()].sort((a,b)=>a.date.localeCompare(b.date)||a.entry_no-b.entry_no)}:{})};
    });
    const sum=k=>m2(list.reduce((s,x)=>s+x[k],0));
    const settings=await getSettings(env,cid);
    return json({from, to, currency:settings.base_currency, trips:list, totals:{revenue:sum('revenue_total'), costs:sum('cost_total'), profit:sum('profit'), deposits_held:sum('deposits_held'), prepaid:sum('prepaid'), pax:sum('pax')},
      ...(one?{}:{other:{visa:{revenue:m2(other.visa.revenue),costs:m2(other.visa.cost)}, unlinked:{revenue:m2(other.unlinked.revenue),costs:m2(other.unlinked.cost)}}})});
  }
  // 👤 For the Travellers profile: this traveller's Umrah trips and visas; and stored passport scans.
  if(path==='/umrah-ops/plus/traveller' && method==='GET') return json(await uoTravellerHistory(env,cid,q.get('profile_id')));
  if(path==='/umrah-ops/plus/scan' && method==='GET'){
    const key=String(q.get('key')||'');
    if(!new RegExp(`^scans/${cid}/[0-9a-f]{24}\\.[a-z]{2,4}$`).test(key)) return json({error:'Not found'},404);
    if(!env.UMRAH_DOCS) return json({error:'File storage is not set up.'},501);
    const obj=await env.UMRAH_DOCS.get(key); if(!obj) return json({error:'File missing'},404);
    return new Response(obj.body,{headers:{'Content-Type':obj.httpMetadata?.contentType||'application/octet-stream','Content-Disposition':'inline','Cache-Control':'private, max-age=3600'}});
  }
  if(path==='/umrah-ops/plus/alerts' && method==='GET'){
    const today=todayIso(), out=[], add=(level,text,go)=>out.push({level,text,go});
    // Trips departing in the next 30 days (and the last 3), loaded together rather than one by one.
    const {results:ds}=await env.DB.prepare(`SELECT id FROM uo_departures WHERE client_id=? AND status IN ('open','closed','departed') AND depart_date>=? AND depart_date<=? ORDER BY depart_date LIMIT 20`).bind(cid,plusAddDays(today,-3),plusAddDays(today,30)).all();
    const bundles=await Promise.all((ds||[]).map(({id})=>loadDepartureBundle(env,cid,id).catch(()=>null)));
    for(const B of bundles){
      if(!B||B.departure.closed_at) continue;
      const d=B.departure, name=`${d.depart_date} ${d.package}`, go={tab:'departures',depId:d.id}, days=Math.round((new Date(d.depart_date)-new Date(today))/864e5);
      const bmap=famOf(B), sold=B.bookings.filter(b=>['confirmed','hold'].includes(b.status));
      const rules=sold.map(b=>plusPayRule(b,B.payBy.get(Number(b.id)),d,pc));
      const dep=rules.filter(r=>r.status==='deposit_overdue').length; if(dep) add('bad',`${name}: ${dep} booking(s) with the deposit overdue`,go);
      const full=rules.filter(r=>r.status==='full_overdue').length; if(full&&days>=0) add('bad',`${name}: ${full} booking(s) past the full-payment date`,go);
      const live=B.passengers.filter(p=>p.status!=='cancelled'&&bmap.get(Number(p.booking_id))?.status==='confirmed');
      if(days<=30){ const g=plusGuardianIssues(live.map(p=>({...p,family_key:bmap.get(Number(p.booking_id))?.family_key||''})),pc.guardian_age,d.depart_date).size; if(g) add('bad',`${name}: ${g} minor(s) with no adult in their booking or family`,go); }
      if(days<=14&&pc.doc_types.length){ const n=live.filter(p=>plusDocsMissing(p,pc.doc_types).length).length; if(n) add('warn',`${name}: ${n} traveller(s) with documents missing`,go); }
      if(days<=10){ const n=live.filter(p=>!p.room).length; if(n) add('warn',`${name}: ${n} traveller(s) without a room`,go); }
    }
    const {results:low}=await env.DB.prepare(`SELECT f.booking_id, f.data_json, b.ref, b.departure_id FROM uo_feedback f JOIN uo_bookings b ON b.id=f.booking_id WHERE f.client_id=? AND f.created_at>=? ORDER BY f.id DESC LIMIT 50`).bind(cid,plusAddDays(today,-30)).all();
    for(const r of low||[]){ const f=J(r.data_json,{}); if((f.ratings?.overall||5)<=2) add('warn',`${r.ref} rated the trip ${f.ratings.overall}★${f.comment?': “'+String(f.comment).slice(0,80)+'”':''}`,{tab:'departures',depId:r.departure_id}); }
    if(uoCan(role,'reverse')){ const y=plusAddDays(today,-1);
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_payments WHERE client_id=? AND substr(created_at,1,10)=?`).bind(cid,y).first();
      const s=await env.DB.prepare(`SELECT 1 FROM uo_cashup WHERE client_id=? AND date=?`).bind(cid,y).first();
      if(Number(n?.n)&&!s) add('warn',`Yesterday's cash-up (${y}) is not signed off`,{tab:'payments',cash:y}); }
    return json({alerts:out});
  }
  if(path==='/umrah-ops/plus/cashup'){
    if(!uoCan(role,'receipts')&&!uoCan(role,'reverse')) return deny();
    const date=day(method==='GET'?q.get('date'):body.date)||todayIso();
    const {results}=await env.DB.prepare(`SELECT kind, method, amount, created_by FROM uo_payments WHERE client_id=? AND substr(created_at,1,10)=?`).bind(cid,date).all();
    const rows=new Map(), methods=new Map();
    for(const p of results||[]){ const amt=p.kind==='refund'?-Math.abs(m2(p.amount)):m2(p.amount); const k=`${p.created_by}|${p.method}`;
      rows.set(k,m2((rows.get(k)||0)+amt)); methods.set(p.method,m2((methods.get(p.method)||0)+amt)); }
    // 💼 Finance on: supplier payments / advances made the same day leave the drawer too.
    const payouts={};
    if(ufOn(c)){ try{ const {results:out}=await env.DB.prepare(`SELECT amount, data_json FROM uo_supplier_txns WHERE client_id=? AND kind IN ('payment','advance') AND reversed_at='' AND substr(created_at,1,10)=?`).bind(cid,date).all();
      for(const t of out||[]){ const m=J(t.data_json,{}).method||'Other'; payouts[m]=m2((payouts[m]||0)+m2(t.amount)); methods.set(m,m2((methods.get(m)||0)-m2(t.amount))); } }catch(e){} }
    const expected=Object.fromEntries(methods);
    if(method==='GET'){
      const s=await env.DB.prepare(`SELECT * FROM uo_cashup WHERE client_id=? AND date=?`).bind(cid,date).first();
      return json({date, rows:[...rows].map(([k,v])=>{ const [staff,m]=k.split('|'); return {staff,method:m,amount:v}; }), expected, payouts, signoff:s?{...J(s.data_json,{}), signed_by:s.signed_by, signed_at:s.signed_at}:null, can_sign:uoCan(role,'reverse')});
    }
    if(method!=='POST') return json({error:'Method not allowed'},405);
    if(!uoCan(role,'reverse')) return json({error:'Only management or accounts can sign off the cash-up.'},403);
    const counted={}; for(const [k,v] of Object.entries(body.counted||{})) counted[String(k).slice(0,30)]=m2(v);
    const variance={}; for(const k of new Set([...Object.keys(expected),...Object.keys(counted)])) variance[k]=m2((counted[k]||0)-(expected[k]||0));
    const data={expected, counted, variance, note:String(body.note||'').slice(0,300)};
    await env.DB.prepare(`INSERT INTO uo_cashup (client_id, date, data_json, signed_by, signed_at) VALUES (?,?,?,?,?) ON CONFLICT(client_id, date) DO UPDATE SET data_json=excluded.data_json, signed_by=excluded.signed_by, signed_at=excluded.signed_at`).bind(cid,date,JSON.stringify(data),by,ts).run();
    const off=Object.entries(variance).filter(([,v])=>v).map(([k,v])=>`${k} ${v>0?'+':''}${v}`);
    await audit(env,cid,'cashup',null,'signed',`${date}${off.length?' · variance '+off.join(', '):' · balanced'}${data.note?' · '+data.note:''}`,by);
    return json({ok:true, ...data});
  }
  return null;
}
