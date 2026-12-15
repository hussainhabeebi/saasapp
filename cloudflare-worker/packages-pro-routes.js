/* ── 📦 Travel Packages Pro — storage and routes (D1 tpp_* tables; pure rules in packages-pro.js) ──
   Wired from worker.js: any /packages-pro/* request → handlePackagesPro(request, env, deps). deps are
   worker.js's own helpers, so this file holds no auth, NocoDB or Meta code of its own:
     requireSession, getClientById, ensureClientColumns, patchClientFields, json,
     readTa(env, c, cid, kind)            → the account's ta_* records (packages, visas, itineraries)
     liveFare(env, cid, search)           → {adult, child, infant, currency, airline} (live suppliers)
     waSend(env, c, cid, graphBody)       → WhatsApp message id from the account's own number
     capi(env, c, eventKey, who, extra)   → Meta CAPI event for a lead (who = {lead_id, phone})

   GET|PUT /packages-pro/settings                       {enabled, features:{key:bool}, config}
   — everything below needs the module on (Travel Agency on + pkg_pro_enabled) —
   GET  /packages-pro/overview                           packages + pricing + allotments + chain
   GET|PUT /packages-pro/pricing?package_id=             cost breakdown, live route, margin
   POST /packages-pro/quote {package_id, adults, …, live}  priced quote (live fare if set)
   POST /packages-pro/fare/refresh {package_id, date}    re-read the live fare for a package
   POST /packages-pro/build {text}                       one sentence → up to 3 priced options
   GET|POST|PATCH|DELETE /packages-pro/allotments        seat / room blocks per departure
   GET  /packages-pro/bookings?allotment_id=&package_id=  POST /packages-pro/bookings
   POST /packages-pro/bookings/action {id, action: cancel|complete}   POST /packages-pro/bookings/pay
   GET  /packages-pro/tasks?booking_id=                  POST /packages-pro/tasks {id, status}
   POST /packages-pro/events {package_id, phone, kind}   GET /packages-pro/leads
   GET  /packages-pro/pnl          GET /packages-pro/instalments?booking_id=|due=1
   GET  /packages-pro/trip?allotment_id=                 POST /packages-pro/broadcast {allotment_id, text}
   GET|POST /packages-pro/reviews  GET /packages-pro/repeat   POST /packages-pro/repeat/send
   GET  /packages-pro/analytics    GET|POST|PATCH /packages-pro/subagents
   GET  /packages-pro/messages     POST /packages-pro/run   (today's automations, now)

   Seats: a booking only takes seats through one conditional INSERT … SELECT … WHERE seats fit, so
   two staff can never both sell the last seat. Every WhatsApp message is claimed in tpp_msg_log
   (unique per event + target) before it is sent, so a message is never sent twice. ── */
import {
  tppOn,tppAvailable,tppConfig,tppRole,tppCanActivate,tppSettingsPatch,TPP_FEATURES,
  tppCleanPricing,tppPrice,tppPublicPrice,tppPax,tppParseRequest,tppBuildOptions,tppOptionsText,
  tppCleanAllotment,tppAllotmentStats,tppInterestScore,TPP_EVENT_KINDS,tppCapiEvent,tppOpsTasks,tppMatchVisa,
  tppPnl,tppInstalmentPlan,tppInstalmentStatus,tppParseDays,tppTripSchedule,tppRating,tppReviewFromText,
  tppRepeatCandidates,tppFunnel,tppCleanSubagent,tppCommission,tppPhone,tppWaMessage,tppMoney,tppMoneyText,tppDay,tppAddDays,tppDaysBetween,
} from './packages-pro.js';
import {taMatchItinerary,taParseNotesPlan} from './travel-itinerary.js';
import {tlSyncBooking} from './tpp-links.js';
import {
  tdTripCode,tdReceiptNo,tdInvoiceNo,tdDeparturePrice,tdCleanPassenger,tdCleanPassengers,tdCleanMethod,tdPaymentKind,tdBookingMoney,
  tdDepartureTotals,tdBalanceReminderDue,tdInvoiceHtml,tdReceiptHtml,tdReceiptText,tdBalanceReminderText,tdExportSheet,TD_EXPORT_KINDS,TD_METHODS,
  TD_DEFAULT_REFUND_POLICY,tdDay,
} from './tpp-desk.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const nowIso=()=>new Date().toISOString();
const todayIso=()=>new Date().toISOString().slice(0,10);
const pkgId=p=>String(p?.Id??p?.id??'').trim();

const _ensured=new WeakSet();
export async function tppEnsureSchema(env){
  if(_ensured.has(env.DB)) return;
  const T='TEXT NOT NULL DEFAULT \'\'';
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_pricing (client_id INTEGER NOT NULL, package_id TEXT NOT NULL, data_json TEXT NOT NULL DEFAULT '{}', fare_json TEXT NOT NULL DEFAULT '{}', fare_at ${T}, updated_by ${T}, updated_at ${T}, PRIMARY KEY(client_id, package_id))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_allotments (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, package_id TEXT NOT NULL, package_name ${T}, depart_date ${T}, return_date ${T}, release_date ${T}, seats_total INTEGER NOT NULL DEFAULT 0, rooms_total INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', data_json TEXT NOT NULL DEFAULT '{}', created_by ${T}, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_allot ON tpp_allotments(client_id, package_id, depart_date)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, ref TEXT NOT NULL, allotment_id INTEGER NOT NULL, package_id TEXT NOT NULL, package_name ${T}, depart_date ${T}, return_date ${T}, name ${T}, phone ${T}, pax INTEGER NOT NULL DEFAULT 0, rooms INTEGER NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, commission REAL NOT NULL DEFAULT 0, collected REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'confirmed', subagent_id INTEGER, lead_id ${T}, data_json TEXT NOT NULL DEFAULT '{}', created_by ${T}, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(client_id, ref))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_bk_allot ON tpp_bookings(client_id, allotment_id, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_bk_phone ON tpp_bookings(client_id, phone)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_events (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, package_id TEXT NOT NULL, phone ${T}, lead_id ${T}, kind TEXT NOT NULL, at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_ev ON tpp_events(client_id, package_id, at)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_ev_phone ON tpp_events(client_id, phone)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_id INTEGER NOT NULL, key TEXT NOT NULL, label ${T}, status TEXT NOT NULL DEFAULT 'open', data_json TEXT NOT NULL DEFAULT '{}', updated_by ${T}, updated_at TEXT NOT NULL, UNIQUE(client_id, booking_id, key))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_instalments (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_id INTEGER NOT NULL, seq INTEGER NOT NULL, label ${T}, due_on TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, paid_amount REAL NOT NULL DEFAULT 0, paid_at ${T}, UNIQUE(client_id, booking_id, seq))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_msg_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, event TEXT NOT NULL, target_key TEXT NOT NULL, phone ${T}, status TEXT NOT NULL, error ${T}, message_id ${T}, at TEXT NOT NULL, UNIQUE(client_id, event, target_key))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, package_id TEXT NOT NULL, booking_id INTEGER, phone ${T}, name ${T}, rating INTEGER NOT NULL, comment ${T}, at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS uq_tpp_review_bk ON tpp_reviews(client_id, booking_id) WHERE booking_id IS NOT NULL`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_subagents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, code TEXT NOT NULL, name ${T}, phone ${T}, commission_pct REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, UNIQUE(client_id, code))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_counters (client_id INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(client_id, kind))`),
    // 🧭 Departure desk (tpp-desk.js): passengers per booking, the payment ledger, share links.
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_passengers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_id INTEGER NOT NULL, allotment_id INTEGER NOT NULL, name ${T}, phone ${T}, age INTEGER, gender ${T}, boarding_point ${T}, room_sharing ${T}, travel_from ${T}, travel_to ${T}, notes ${T}, status TEXT NOT NULL DEFAULT 'active', created_by ${T}, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_px_allot ON tpp_passengers(client_id, allotment_id, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_px_bk ON tpp_passengers(client_id, booking_id, status)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_id INTEGER NOT NULL, allotment_id INTEGER NOT NULL, receipt_no TEXT NOT NULL, kind ${T}, paid_on TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, method ${T}, ref ${T}, note ${T}, paid_before REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ok', created_by ${T}, created_at TEXT NOT NULL, UNIQUE(client_id, receipt_no))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_pay_bk ON tpp_payments(client_id, booking_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_tpp_pay_allot ON tpp_payments(client_id, allotment_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tpp_doc_links (token TEXT PRIMARY KEY, client_id INTEGER NOT NULL, kind TEXT NOT NULL, target_id INTEGER NOT NULL, origin ${T}, views INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(client_id, kind, target_id))`),
  ]);
  // Trip ID per departure — added to tables created before it existed (fails harmlessly once there).
  try{ await env.DB.prepare(`ALTER TABLE tpp_allotments ADD COLUMN trip_code TEXT NOT NULL DEFAULT ''`).run(); }catch(e){}
  try{ await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS uq_tpp_trip_code ON tpp_allotments(client_id, trip_code) WHERE trip_code<>''`).run(); }catch(e){}
  // 👤 / 💼 links (tpp-links.js): a passenger's traveller profile, a payment's Trip Accounts receipt.
  try{ await env.DB.prepare(`ALTER TABLE tpp_passengers ADD COLUMN profile_id INTEGER`).run(); }catch(e){}
  try{ await env.DB.prepare(`ALTER TABLE tpp_payments ADD COLUMN acc_money_id INTEGER`).run(); }catch(e){}
  _ensured.add(env.DB);
}
// Every departure gets its Trip ID once — new ones when they are added, older ones the first time
// the account's departures are read.
async function ensureTripCodes(env,cid){
  const {results}=await env.DB.prepare(`SELECT id FROM tpp_allotments WHERE client_id=? AND trip_code='' ORDER BY depart_date, id`).bind(cid).all();
  for(const r of results||[]) await env.DB.prepare(`UPDATE tpp_allotments SET trip_code=? WHERE id=? AND client_id=? AND trip_code=''`).bind(tdTripCode(await nextNo(env,cid,'trip')),r.id,cid).run();
}
async function nextNo(env,cid,kind){
  const r=await env.DB.prepare(`INSERT INTO tpp_counters (client_id, kind, n) VALUES (?,?,1) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+1 RETURNING n`).bind(cid,kind).first();
  return Number(r?.n)||1;
}

/* ── rows ── */
const rowAllot=r=>r&&({...J(r.data_json,{}), id:r.id, trip_code:r.trip_code||'', package_id:r.package_id, package_name:r.package_name, depart_date:r.depart_date, return_date:r.return_date, release_date:r.release_date, seats_total:r.seats_total, rooms_total:r.rooms_total, status:r.status});
const rowBooking=r=>r&&({...J(r.data_json,{}), id:r.id, ref:r.ref, allotment_id:r.allotment_id, package_id:r.package_id, package_name:r.package_name, depart_date:r.depart_date, return_date:r.return_date, name:r.name, phone:r.phone, pax:r.pax, rooms:r.rooms, total:r.total, cost:r.cost, commission:r.commission, collected:r.collected, status:r.status, subagent_id:r.subagent_id, lead_id:r.lead_id, created_by:r.created_by, created_at:r.created_at});
const hideBooking=(b,role)=>{ if(!b||role==='manager') return b; const {cost,commission,...rest}=b; return rest; };

async function usedByAllot(env,cid){
  const {results}=await env.DB.prepare(`SELECT allotment_id, SUM(pax) pax, SUM(rooms) rooms FROM tpp_bookings WHERE client_id=? AND status<>'cancelled' GROUP BY allotment_id`).bind(cid).all();
  return new Map((results||[]).map(r=>[Number(r.allotment_id),{pax:Number(r.pax)||0,rooms:Number(r.rooms)||0}]));
}
async function loadAllots(env,cid,cfg,where='',args=[]){
  await ensureTripCodes(env,cid);
  const [{results},used]=await Promise.all([
    env.DB.prepare(`SELECT * FROM tpp_allotments WHERE client_id=? ${where} ORDER BY depart_date, id`).bind(cid,...args).all(),
    usedByAllot(env,cid),
  ]);
  return (results||[]).map(r=>{ const a=rowAllot(r); return {...a, ...tppAllotmentStats(a,used.get(Number(a.id))||{},todayIso(),cfg)}; });
}
async function loadPricing(env,cid){
  const {results}=await env.DB.prepare(`SELECT * FROM tpp_pricing WHERE client_id=?`).bind(cid).all();
  return new Map((results||[]).map(r=>[String(r.package_id),{pricing:J(r.data_json,{}), fare:J(r.fare_json,null), fare_at:r.fare_at}]));
}
async function loadEvents(env,cid,sinceDays=120){
  const since=new Date(Date.now()-sinceDays*86400000).toISOString();
  const {results}=await env.DB.prepare(`SELECT package_id, phone, lead_id, kind, at FROM tpp_events WHERE client_id=? AND at>=? ORDER BY at`).bind(cid,since).all();
  return results||[];
}
async function loadBookings(env,cid,where='',args=[],limit=0){
  const {results}=await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE client_id=? ${where} ORDER BY id DESC${limit?` LIMIT ${Number(limit)}`:''}`).bind(cid,...args).all();
  return (results||[]).map(rowBooking);
}
const currencyOf=(cfg,pkg,c)=>cfg.currency||String(pkg?.currency||'').toUpperCase()||String(c?.deal_currency||'').toUpperCase()||'';

/* ── shared helpers (also used by worker.js's bot hook and the daily cron) ── */
export async function tppRecordEvent(env,c,cid,{package_id,phone='',lead_id='',kind},deps={}){
  try{
    if(!tppOn(c)||!env.DB||!TPP_EVENT_KINDS.includes(kind)||!package_id) return;
    const cfg=tppConfig(c);
    if(!cfg.features.interest && kind!=='booked') return;
    await tppEnsureSchema(env);
    const ph=String(phone||'').replace(/\D/g,'').slice(-15);
    // One "asked"/"details"/"media" per lead + package per hour is enough for the score.
    if(['asked','details','media'].includes(kind) && ph){
      const recent=await env.DB.prepare(`SELECT 1 x FROM tpp_events WHERE client_id=? AND package_id=? AND phone=? AND kind=? AND at>=? LIMIT 1`).bind(cid,String(package_id),ph,kind,new Date(Date.now()-3600000).toISOString()).first();
      if(recent) return;
    }
    await env.DB.prepare(`INSERT INTO tpp_events (client_id, package_id, phone, lead_id, kind, at) VALUES (?,?,?,?,?,?)`).bind(cid,String(package_id),ph,String(lead_id||''),kind,nowIso()).run();
    if(cfg.features.capi && deps.capi && (lead_id||ph)){
      const ev=tppCapiEvent(kind,package_id,deps.value||0,deps.currency||'');
      if(ev) await deps.capi(env,c,ev.eventKey,{lead_id,phone:ph},ev.extra).catch(()=>{});
    }
  }catch(e){}
}
// Bot: the next open departure of a package and its seats left — for "🔥 Only 4 seats left".
export async function tppPackageAvailability(env,c,cid,package_id){
  try{
    if(!tppOn(c)||!env.DB||!tppConfig(c).features.allotment) return null;
    await tppEnsureSchema(env);
    const list=(await loadAllots(env,cid,tppConfig(c),`AND package_id=? AND status='open' AND depart_date>=?`,[String(package_id),todayIso()])).filter(a=>a.seats_left>0);
    return list[0]||null;
  }catch(e){ return null; }
}
// Bot: a customer answering the review request ("5 — lovely trip") right after it was sent.
export async function tppMaybeCaptureReview(env,c,cid,phone,text){
  try{
    if(!tppOn(c)||!env.DB||!tppConfig(c).features.reviews) return null;
    const r=tppReviewFromText(text); if(!r) return null;
    await tppEnsureSchema(env);
    const ph=String(phone||'').replace(/\D/g,'');
    if(!ph) return null;
    const since=new Date(Date.now()-10*86400000).toISOString();
    const sent=await env.DB.prepare(`SELECT target_key FROM tpp_msg_log WHERE client_id=? AND event='review_request' AND status='sent' AND phone=? AND at>=? ORDER BY at DESC LIMIT 1`).bind(cid,ph,since).first();
    if(!sent) return null;
    const bk=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(sent.target_key)||0,cid).first());
    if(!bk) return null;
    const ins=await env.DB.prepare(`INSERT OR IGNORE INTO tpp_reviews (client_id, package_id, booking_id, phone, name, rating, comment, at) VALUES (?,?,?,?,?,?,?,?)`).bind(cid,bk.package_id,bk.id,ph,bk.name||'',r.rating,r.comment,nowIso()).run();
    if(!ins.meta?.changes) return null;
    await tppRecordEvent(env,c,cid,{package_id:bk.package_id,phone:ph,kind:'review'});
    return {rating:r.rating, text:r.rating>=4?`🙏 Thank you for the ${r.rating}⭐ review of *${bk.package_name}*! We're so glad you enjoyed it.`:`🙏 Thank you for your feedback on *${bk.package_name}*. We're sorry it wasn't perfect — our team will call you to understand what we can do better.`};
  }catch(e){ return null; }
}
// Bot: a one-sentence request ("5 days Malaysia, 2 adults 1 kid") → up to 3 priced options.
export async function tppBotBuild(env,c,cid,text,packages){
  try{
    if(!tppOn(c)||!env.DB) return null;
    const cfg=tppConfig(c); if(!cfg.features.chat_builder) return null;
    const req=tppParseRequest(text);
    if(!req.words.length || !(req.nights||req.adults||req.children||req.budget)) return null;
    await tppEnsureSchema(env);
    const pricing=await loadPricing(env,cid);
    const opts=tppBuildOptions(req,packages,p=>{ const pr=pricing.get(pkgId(p)); return tppPrice(p,pr?.pricing,req,{fare:pr?.fare,cfg}); });
    if(!opts.length) return null;
    for(const o of opts) await tppRecordEvent(env,c,cid,{package_id:pkgId(o.pkg),kind:'quoted'});
    return {options:opts, text:tppOptionsText(req,opts,currencyOf(cfg,opts[0].pkg,c)).replace('Reply with the number to get the full itinerary and book.','Tap a package below for the full itinerary and to book.')};
  }catch(e){ return null; }
}

/* ── WhatsApp, once per event + target ── */
async function waOnce(env,c,cid,deps,cfg,event,targetKey,phoneRaw,text){
  if(!deps.waSend) return {skipped:'whatsapp not connected'};
  const to=tppPhone(phoneRaw,cfg.country_code); if(!to) return {skipped:'no phone'};
  const claim=await env.DB.prepare(`INSERT OR IGNORE INTO tpp_msg_log (client_id, event, target_key, phone, status, at) VALUES (?,?,?,?, 'sending', ?)`).bind(cid,event,String(targetKey),to,nowIso()).run();
  if(!claim.meta?.changes) return {skipped:'already sent'};
  try{
    const id=await deps.waSend(env,c,cid,tppWaMessage(cfg,event,to,text));
    await env.DB.prepare(`UPDATE tpp_msg_log SET status='sent', message_id=?, at=? WHERE client_id=? AND event=? AND target_key=?`).bind(String(id||''),nowIso(),cid,event,String(targetKey)).run();
    return {sent:true};
  }catch(e){
    await env.DB.prepare(`UPDATE tpp_msg_log SET status='failed', error=?, at=? WHERE client_id=? AND event=? AND target_key=?`).bind(String(e.message||e).slice(0,300),nowIso(),cid,event,String(targetKey)).run();
    return {error:String(e.message||e)};
  }
}
const agencyName=c=>c?.client_name||c?.business_name||'';

async function tripDaysFor(env,c,cid,deps,package_id){
  const [pkgs,itins]=await Promise.all([deps.readTa(env,c,cid,'packages'),deps.readTa(env,c,cid,'itineraries')]);
  const pkg=(pkgs||[]).find(p=>pkgId(p)===String(package_id));
  if(!pkg) return {pkg:null,days:[]};
  const it=taMatchItinerary(pkg,itins||[]);
  let days=tppParseDays(it?.days);
  if(!days.length) days=tppParseDays(taParseNotesPlan(pkg.notes).days);
  return {pkg,days};
}

/* ── the daily run (2am cron, or "Run now" in the Pro tab) ── */
export async function tppRunDaily(env,c,cid,deps,today=todayIso()){
  const out={release_alerts:0, instalment_reminders:0, trip_messages:0, review_requests:0, completed:0, fares:0, errors:[]};
  if(!tppOn(c)||!env.DB) return out;
  await tppEnsureSchema(env);
  const cfg=tppConfig(c), F=cfg.features, ag=agencyName(c);
  const note=r=>{ if(r?.error) out.errors.push(r.error); return !!r?.sent; };
  // Trips that are over are completed (feeds reviews, repeat offers, P&L).
  const done=await env.DB.prepare(`UPDATE tpp_bookings SET status='completed', updated_at=? WHERE client_id=? AND status='confirmed' AND ((return_date<>'' AND return_date<?) OR (return_date='' AND depart_date<>'' AND depart_date<?))`).bind(nowIso(),cid,today,tppAddDays(today,-30)).run();
  out.completed=Number(done.meta?.changes)||0;
  const allots=await loadAllots(env,cid,cfg);
  // ⏰ Release alerts → warm / hot leads who asked about the package and have not booked.
  if(F.release_alerts){
    const events=await loadEvents(env,cid,60);
    for(const a of allots.filter(x=>x.status==='open'&&x.release_warn)){
      const byPhone=new Map();
      for(const e of events) if(String(e.package_id)===String(a.package_id)&&e.phone){ if(!byPhone.has(e.phone)) byPhone.set(e.phone,[]); byPhone.get(e.phone).push(e); }
      const fresh=Date.now()-24*3600000;
      for(const [phone,evs] of byPhone){
        const s=tppInterestScore(evs,Date.now(),cfg);
        if(!['hot','warm'].includes(s.stage)) continue;
        if(!cfg.templates.release_alert?.name && Date.parse(s.last_at)<fresh) continue; // outside the 24h window without a template
        const text=`⏰ *${a.package_name}* — ${a.depart_date}\n\nOnly *${a.seats_left} seat${a.seats_left===1?'':'s'}* left, and we release them on ${a.release_date}. Reply *BOOK* to hold yours.${ag?`\n\n— ${ag}`:''}`;
        if(note(await waOnce(env,c,cid,deps,cfg,'release_alert',`${a.id}:${phone}`,phone,text))) out.release_alerts++;
      }
    }
  }
  // 🗓️ Instalments due in 3 days or overdue (once per instalment per state).
  if(F.instalments){
    const {results}=await env.DB.prepare(`SELECT i.*, b.phone, b.name, b.package_name, b.ref, b.data_json bdata FROM tpp_instalments i JOIN tpp_bookings b ON b.id=i.booking_id AND b.client_id=i.client_id WHERE i.client_id=? AND b.status='confirmed' AND i.paid_amount<i.amount AND i.due_on<=?`).bind(cid,tppAddDays(today,3)).all();
    for(const r of tppInstalmentStatus(results||[],today)){
      if(!J(r.bdata,{}).wa_consent || !['due_soon','overdue'].includes(r.state)) continue;
      const cur=cfg.currency||'';
      const text=r.state==='overdue'?`Hi ${r.name||''}, a gentle reminder: *${r.label}* of ${tppMoneyText(r.outstanding,cur)} for *${r.package_name}* (${r.ref}) was due on ${r.due_on}.${ag?`\n\n— ${ag}`:''}`
        :`Hi ${r.name||''}, *${r.label}* of ${tppMoneyText(r.outstanding,cur)} for *${r.package_name}* (${r.ref}) is due on ${r.due_on}. Thank you!${ag?`\n\n— ${ag}`:''}`;
      if(note(await waOnce(env,c,cid,deps,cfg,'instalment_due',`${r.id}:${r.state}`,r.phone,text))) out.instalment_reminders++;
    }
  }
  // 💰 Balance reminder after the advance (bookings without an instalment plan; those get the
  // instalment reminders above) — every balance_reminder_days days since the last payment.
  if(F.allotment && cfg.balance_reminder_days>0){
    out.balance_reminders=0;
    const {results}=await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE client_id=? AND status='confirmed' AND collected>0 AND collected<total-0.005 AND depart_date>=?`).bind(cid,today).all();
    const list=(results||[]).map(rowBooking).filter(b=>b.wa_consent);
    if(list.length){
      const ids=list.map(b=>Number(b.id));
      const [led,inst]=await Promise.all([ledgerFor(env,cid,`AND booking_id IN (${ids.map(()=>'?').join(',')})`,ids),instalmentsFor(env,cid,ids)]);
      const byBk=groupBy(led,'booking_id');
      for(const b of list){
        const plan=(inst.get(Number(b.id))||[]).some(r=>Number(r.paid_amount)<Number(r.amount)-0.005);
        const m=tdBookingMoney(b,byBk.get(Number(b.id))||[],inst.get(Number(b.id))||[],today);
        const n=tdBalanceReminderDue(m,{today,everyDays:cfg.balance_reminder_days,hasPlan:plan,departDate:b.depart_date});
        if(!n) continue;
        const link=b.invoice_no?await docLink(env,cid,'invoice',b.id,''):'';
        const text=tdBalanceReminderText(b,m,b.currency||cfg.currency||'',ag,link);
        if(note(await waOnce(env,c,cid,deps,cfg,'balance_reminder',`${b.id}:${m.last_paid_on}:${n}`,b.phone,text))) out.balance_reminders++;
      }
    }
  }
  // 🧭 Today's day of the itinerary → every traveller on a departure that is under way.
  if(F.trip_messages){
    for(const a of allots.filter(x=>x.depart_date&&x.depart_date<=today&&(!x.return_date||x.return_date>=today))){
      const {days}=await tripDaysFor(env,c,cid,deps,a.package_id);
      const todayMsg=tppTripSchedule(days,a,{agency:ag}).find(d=>d.date===today);
      if(!todayMsg) continue;
      for(const b of await loadBookings(env,cid,`AND allotment_id=? AND status<>'cancelled'`,[a.id])){
        if(!b.wa_consent) continue;
        if(note(await waOnce(env,c,cid,deps,cfg,'trip_day',`${a.id}:${todayMsg.day_no}:${b.id}`,b.phone,`${b.name?`Good morning ${b.name}! `:''}${todayMsg.text}`))) out.trip_messages++;
      }
    }
  }
  // ⭐ Review request a couple of days after the trip ends.
  if(F.reviews){
    const since=tppAddDays(today,-(cfg.review_delay_days+7)), upto=tppAddDays(today,-cfg.review_delay_days);
    for(const b of await loadBookings(env,cid,`AND status='completed' AND return_date>=? AND return_date<=?`,[since,upto])){
      if(!b.wa_consent) continue;
      const text=`Hi ${b.name||''}! 🌟 We hope you loved *${b.package_name}*.\n\nHow would you rate your trip from 1 to 5? Just reply with a number (and a few words if you like).${ag?`\n\n— ${ag}`:''}`;
      if(note(await waOnce(env,c,cid,deps,cfg,'review_request',b.id,b.phone,text))) out.review_requests++;
    }
  }
  // 💹 Live fares for packages with an open departure (at most 10 a day, one search each).
  if(F.live_price && deps.liveFare){
    const pricing=await loadPricing(env,cid);
    const next=new Map();
    for(const a of allots) if(a.status==='open'&&a.depart_date>=today&&!next.has(String(a.package_id))) next.set(String(a.package_id),a);
    let n=0;
    for(const [pid,{pricing:p,fare_at}] of pricing){
      if(n>=10||p.flight_mode!=='live'||String(fare_at||'').slice(0,10)===today) continue;
      const a=next.get(pid); if(!a) continue;
      n++;
      try{ await refreshFare(env,c,cid,deps,pid,p,a.depart_date,a.return_date); out.fares++; }catch(e){ out.errors.push(`fare ${a.package_name}: ${e.message}`); }
    }
  }
  return out;
}
async function refreshFare(env,c,cid,deps,package_id,p,date,ret){
  const f=await deps.liveFare(env,cid,{origin:p.origin, destination:p.destination, departure_date:date, return_date:ret||'', adults:1, children:0, infants:0});
  const fare={adult:tppMoney(f.adult), child:tppMoney(f.child??f.adult), infant:tppMoney(f.infant||0), currency:f.currency||'', airline:f.airline||'', date};
  await env.DB.prepare(`UPDATE tpp_pricing SET fare_json=?, fare_at=? WHERE client_id=? AND package_id=?`).bind(JSON.stringify(fare),nowIso(),cid,String(package_id)).run();
  return fare;
}

/* ── booking: blocks seats, then everything the chain hangs off it ── */
async function createBooking(env,c,cid,deps,cfg,role,by,body){
  const F=cfg.features;
  const a=rowAllot(await env.DB.prepare(`SELECT * FROM tpp_allotments WHERE id=? AND client_id=?`).bind(Number(body.allotment_id)||0,cid).first());
  if(!a) return {status:404,error:'Departure not found.'};
  if(a.status!=='open') return {error:'This departure is closed for booking.'};
  const px=tdCleanPassengers(body.passengers);
  if(px.error) return {error:px.error};
  // Passengers named but no head-count given → one adult seat each.
  const counted=['adults','children','infants'].some(k=>String(body[k]??'').trim()!=='');
  const pax=tppPax(!counted&&px.passengers.length?{adults:px.passengers.length}:body), heads=pax.adults+pax.children+pax.infants;
  if(px.passengers.length>heads) return {error:`${px.passengers.length} passengers named but only ${heads} seat(s) booked — add them to the head-count.`};
  const rooms=Math.max(0,Math.floor(Number(body.rooms)||0));
  const name=String(body.name||'').trim().slice(0,120), phone=String(body.phone||'').replace(/[^\d+]/g,'').slice(0,20);
  if(!name) return {error:'Customer name is required.'};
  const pkgs=await deps.readTa(env,c,cid,'packages');
  const pkg=(pkgs||[]).find(p=>pkgId(p)===String(a.package_id))||{name:a.package_name};
  const pr=(await loadPricing(env,cid)).get(String(a.package_id));
  const price=tdDeparturePrice(a,pax)||tppPrice(pkg,pr?.pricing,pax,{fare:pr?.fare,cfg});
  const total=role==='manager'&&body.total!==undefined&&body.total!==''?tppMoney(body.total):price.total;
  if(!(total>0)) return {error:'This package has no price yet — set its price in Pricing or enter a total.'};
  const cost=role==='manager'&&body.cost!==undefined&&body.cost!==''?tppMoney(body.cost):(price.cost||0);
  let sub=null, commission=0;
  if(F.subagents && body.subagent_code){
    sub=await env.DB.prepare(`SELECT * FROM tpp_subagents WHERE client_id=? AND code=? AND active=1`).bind(cid,String(body.subagent_code).toUpperCase()).first();
    if(!sub) return {error:'Unknown or inactive sub-agent code.'};
    commission=tppCommission(total,sub.commission_pct);
  }
  const ref=`PK-${String(await nextNo(env,cid,'booking')).padStart(5,'0')}`, ts=nowIso();
  const data={adults:pax.adults, children:pax.children, infants:pax.infants, wa_consent:body.wa_consent===true||body.wa_consent==='true'||body.wa_consent==='on', notes:String(body.notes||'').slice(0,600), price_source:price.source, flight:pr?.pricing?.flight_mode&&pr.pricing.flight_mode!=='none',
    price_lines:role==='manager'&&body.total!==undefined&&body.total!==''?[]:(price.lines||[]).map(l=>({label:String(l.label||''),amount:tppMoney(l.amount)})).slice(0,12),
    // The trip / quotation in 🎫 Trips this booking came from (Convert quote → booking).
    ...(body.trip_id?{trip_id:String(body.trip_id).replace(/\D/g,'').slice(0,12)}:{}),
    balance_due:a.depart_date?tppAddDays(a.depart_date,-cfg.last_due_days_before):'', currency:currencyOf(cfg,pkg,c)};
  // One statement: the row only goes in while the seats (and rooms) still fit.
  const ins=await env.DB.prepare(`INSERT INTO tpp_bookings (client_id, ref, allotment_id, package_id, package_name, depart_date, return_date, name, phone, pax, rooms, total, cost, commission, collected, status, subagent_id, lead_id, data_json, created_by, created_at, updated_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'confirmed',?,?,?,?,?,?
    WHERE (SELECT seats_total FROM tpp_allotments WHERE id=? AND client_id=?) - (SELECT COALESCE(SUM(pax),0) FROM tpp_bookings WHERE client_id=? AND allotment_id=? AND status<>'cancelled') >= ?
      AND ((SELECT rooms_total FROM tpp_allotments WHERE id=? AND client_id=?)=0 OR (SELECT rooms_total FROM tpp_allotments WHERE id=? AND client_id=?) - (SELECT COALESCE(SUM(rooms),0) FROM tpp_bookings WHERE client_id=? AND allotment_id=? AND status<>'cancelled') >= ?)`)
    .bind(cid,ref,a.id,String(a.package_id),a.package_name,a.depart_date,a.return_date||'',name,phone,heads,rooms,total,cost,commission,sub?.id??null,String(body.lead_id||''),JSON.stringify(data),by,ts,ts,
      a.id,cid,cid,a.id,heads, a.id,cid,a.id,cid,cid,a.id,rooms).run();
  if(!ins.meta?.changes){
    const st=tppAllotmentStats(a,(await usedByAllot(env,cid)).get(Number(a.id))||{},todayIso(),cfg);
    return {status:409, full:true, error:`Not enough space: ${st.seats_left} seat(s)${a.rooms_total?` and ${st.rooms_left} room(s)`:''} left on this departure.`};
  }
  const id=Number(ins.meta.last_row_id);
  if(px.passengers.length) await env.DB.batch(px.passengers.map(p=>insPassenger(env,cid,id,a.id,p,by,ts)));
  let booking=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=?`).bind(id).first());
  const extras={};
  // 🗓️ Instalments.
  if(F.instalments && body.instalments!==false){
    const plan=tppInstalmentPlan({total, depart_date:a.depart_date, deposit:body.deposit, deposit_pct:cfg.deposit_pct, months:body.months||cfg.instalment_months, last_due_days_before:cfg.last_due_days_before});
    if(plan.rows){
      await env.DB.batch(plan.rows.map(r=>env.DB.prepare(`INSERT INTO tpp_instalments (client_id, booking_id, seq, label, due_on, amount) VALUES (?,?,?,?,?,?)`).bind(cid,id,r.seq,r.label,r.due_on,r.amount)));
      extras.instalments=plan.rows;
    }
  }
  // 🧾 Ops tasks, with the 🛂 visa pack and 🧭 trip messages when those are on.
  if(F.booking_ops){
    let visa=null, trip=null;
    if(F.visa_attach) visa=tppMatchVisa(pkg,await deps.readTa(env,c,cid,'visas'));
    if(F.trip_messages){ const {days}=await tripDaysFor(env,c,cid,deps,a.package_id); trip={days:days.length}; }
    const tasks=tppOpsTasks({...booking,flight:data.flight,instalments:!!extras.instalments},{features:F,visa,trip});
    await env.DB.batch(tasks.map(t=>env.DB.prepare(`INSERT OR IGNORE INTO tpp_tasks (client_id, booking_id, key, label, status, data_json, updated_by, updated_at) VALUES (?,?,?,?, 'open', ?,?,?)`).bind(cid,id,t.key,t.label,JSON.stringify(t.data||{}),by,ts)));
    extras.tasks=tasks; extras.visa=visa?{country:visa.visa_country,type:visa.visa_type,processing_time:visa.processing_time||''}:null;
  }
  // 🎯 Lead score + 📈 Meta Purchase.
  await tppRecordEvent(env,c,cid,{package_id:a.package_id,phone,lead_id:body.lead_id,kind:'booked'},{capi:deps.capi,value:total,currency:currencyOf(cfg,pkg,c)});
  // ✅ Confirmation on WhatsApp (only with the customer's consent).
  if(data.wa_consent){
    const cur=currencyOf(cfg,pkg,c);
    const lines=[`✅ *Booking confirmed — ${ref}*`,`${a.package_name}`,`📅 ${a.depart_date}${a.return_date?` → ${a.return_date}`:''}`,`👥 ${heads} traveller${heads===1?'':'s'}`,`💰 Total ${tppMoneyText(total,cur)}`];
    if(extras.instalments) lines.push('',`*Payment plan*`,...extras.instalments.map(r=>`• ${r.label}: ${tppMoneyText(r.amount,cur)} — ${r.due_on}`));
    if(extras.visa) lines.push('',`🛂 Visa: we'll process your ${extras.visa.country} ${extras.visa.type} visa.`);
    if(agencyName(c)) lines.push('',`— ${agencyName(c)}`);
    extras.whatsapp=await waOnce(env,c,cid,deps,cfg,'booking_confirmed',id,phone,lines.join('\n')).catch(e=>({error:e.message}));
  }
  // 💰 The advance taken with the booking → the ledger, its receipt and (with consent) the receipt on WhatsApp.
  const adv=tppMoney(body.advance);
  if(adv>0){
    const r=await recordPayment(env,c,cid,deps,cfg,by,booking,{amount:Math.min(adv,total), method:body.advance_method, paid_on:body.advance_date, ref:body.advance_ref, send:data.wa_consent},deps.origin||'');
    if(r.error) extras.advance_error=r.error; else{ extras.payment=r.payment; extras.receipt=r.whatsapp; booking=r.booking; }
  }
  return {booking:hideBooking(booking,role), ...extras, currency:currencyOf(cfg,pkg,c)};
}
function insPassenger(env,cid,bookingId,allotId,p,by,ts){
  return env.DB.prepare(`INSERT INTO tpp_passengers (client_id, booking_id, allotment_id, name, phone, age, gender, boarding_point, room_sharing, travel_from, travel_to, notes, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'active', ?,?,?)`)
    .bind(cid,bookingId,allotId,p.name,p.phone||'',p.age??null,p.gender||'',p.boarding_point||'',p.room_sharing||'',p.travel_from||'',p.travel_to||'',p.notes||'',by,ts,ts);
}
async function applyPayment(env,cid,b,amount,ts){
  let left=tppMoney(amount);
  const {results}=await env.DB.prepare(`SELECT * FROM tpp_instalments WHERE client_id=? AND booking_id=? ORDER BY seq`).bind(cid,b.id).all();
  const stmts=[];
  for(const r of results||[]){
    if(left<=0) break;
    const owe=tppMoney(r.amount-r.paid_amount); if(owe<=0) continue;
    const take=Math.min(owe,left); left=tppMoney(left-take);
    stmts.push(env.DB.prepare(`UPDATE tpp_instalments SET paid_amount=?, paid_at=? WHERE id=?`).bind(tppMoney(r.paid_amount+take),ts,r.id));
  }
  stmts.push(env.DB.prepare(`UPDATE tpp_bookings SET collected=collected+?, updated_at=? WHERE id=? AND client_id=?`).bind(tppMoney(amount),ts,b.id,cid));
  await env.DB.batch(stmts);
}

/* ── 🧭 departure desk: payment ledger, receipts / invoices, passengers (rules in tpp-desk.js) ── */
const randToken=()=>{ const b=new Uint8Array(16); crypto.getRandomValues(b); return [...b].map(x=>x.toString(16).padStart(2,'0')).join(''); };
const DOC_TOKEN=/^[a-f0-9]{32}$/;
const rowPayment=r=>r&&({id:r.id, booking_id:r.booking_id, allotment_id:r.allotment_id, receipt_no:r.receipt_no, kind:r.kind, paid_on:r.paid_on, amount:r.amount, method:r.method, ref:r.ref, note:r.note, paid_before:r.paid_before, status:r.status, created_by:r.created_by, created_at:r.created_at});
const rowPassenger=r=>r&&({id:r.id, booking_id:r.booking_id, allotment_id:r.allotment_id, name:r.name, phone:r.phone, age:r.age, gender:r.gender, boarding_point:r.boarding_point, room_sharing:r.room_sharing, travel_from:r.travel_from, travel_to:r.travel_to, notes:r.notes, status:r.status, profile_id:r.profile_id||null});
async function docLink(env,cid,kind,targetId,origin){
  await env.DB.prepare(`INSERT OR IGNORE INTO tpp_doc_links (token, client_id, kind, target_id, origin, created_at) VALUES (?,?,?,?,?,?)`).bind(randToken(),cid,kind,Number(targetId),String(origin||''),nowIso()).run();
  const r=await env.DB.prepare(`SELECT token, origin FROM tpp_doc_links WHERE client_id=? AND kind=? AND target_id=?`).bind(cid,kind,Number(targetId)).first();
  const o=r?.origin||origin||'';
  return r&&o?`${o}/packages-pro/doc/${r.token}`:'';
}
async function ledgerFor(env,cid,where,args){
  const {results}=await env.DB.prepare(`SELECT * FROM tpp_payments WHERE client_id=? ${where} ORDER BY paid_on, id`).bind(cid,...args).all();
  return (results||[]).map(rowPayment);
}
async function instalmentsFor(env,cid,bookingIds){
  if(!bookingIds.length) return new Map();
  const {results}=await env.DB.prepare(`SELECT * FROM tpp_instalments WHERE client_id=? AND booking_id IN (${bookingIds.map(()=>'?').join(',')}) ORDER BY seq`).bind(cid,...bookingIds).all();
  const m=new Map(); for(const r of results||[]){ const k=Number(r.booking_id); if(!m.has(k)) m.set(k,[]); m.get(k).push(r); }
  return m;
}
const groupBy=(list,k)=>{ const m=new Map(); for(const x of list){ const v=Number(x[k]); if(!m.has(v)) m.set(v,[]); m.get(v).push(x); } return m; };
// Everything an invoice or receipt shows about one booking.
async function bookingDocCtx(env,c,cid,cfg,b){
  const [a,payments,inst,pax]=await Promise.all([
    env.DB.prepare(`SELECT trip_code, data_json FROM tpp_allotments WHERE id=? AND client_id=?`).bind(b.allotment_id,cid).first(),
    ledgerFor(env,cid,'AND booking_id=?',[b.id]), instalmentsFor(env,cid,[b.id]),
    env.DB.prepare(`SELECT * FROM tpp_passengers WHERE client_id=? AND booking_id=? AND status='active' ORDER BY id`).bind(cid,b.id).all()]);
  const passengers=(pax.results||[]).map(rowPassenger);
  return {agency:agencyName(c), agency_contact:[c?.wa_display_phone?'+'+String(c.wa_display_phone).replace(/^\+/,''):'',c?.business_email||''].filter(Boolean).join(' · '),
    currency:b.currency||cfg.currency||String(c?.deal_currency||'').toUpperCase(), trip_code:a?.trip_code||'', booking:b, payments, passengers,
    money:tdBookingMoney(b,payments,inst.get(Number(b.id))||[],todayIso()), refund_policy:cfg.refund_policy||TD_DEFAULT_REFUND_POLICY,
    boarding:J(a?.data_json,{}).boarding_point||passengers.find(p=>p.boarding_point)?.boarding_point||'', lines:b.price_lines||[]};
}
// Spread what has been collected over the instalment plan, oldest first (after a payment is voided).
async function reallocate(env,cid,bookingId,collected,ts){
  const {results}=await env.DB.prepare(`SELECT * FROM tpp_instalments WHERE client_id=? AND booking_id=? ORDER BY seq`).bind(cid,bookingId).all();
  let left=tppMoney(collected); const st=[];
  for(const r of results||[]){ const take=Math.max(0,Math.min(tppMoney(r.amount),left)); left=tppMoney(left-take); st.push(env.DB.prepare(`UPDATE tpp_instalments SET paid_amount=?, paid_at=? WHERE id=?`).bind(take,take>0?(r.paid_at||ts):'',r.id)); }
  if(st.length) await env.DB.batch(st);
}
// One payment in: the ledger row (receipt RC-…), the instalments it pays, the booking's collected
// total, the receipt link and — when asked and allowed — the receipt on WhatsApp.
async function recordPayment(env,c,cid,deps,cfg,by,b,{amount,method,paid_on,ref,note,send},origin){
  const amt=tppMoney(amount);
  if(!(amt>0)) return {error:'Enter the amount received.'};
  if(b.status==='cancelled') return {error:'This booking is cancelled.'};
  const due=tppMoney(b.total-b.collected);
  if(amt>due+0.01) return {error:`That's more than the ${due} still due.`};
  const on=paid_on?tdDay(paid_on):todayIso();
  if(!on) return {error:'Payment date must be YYYY-MM-DD.'};
  const ts=nowIso(), no=tdReceiptNo(await nextNo(env,cid,'receipt'));
  const kind=tdPaymentKind(b.collected,amt,b.total);
  const ins=await env.DB.prepare(`INSERT INTO tpp_payments (client_id, booking_id, allotment_id, receipt_no, kind, paid_on, amount, method, ref, note, paid_before, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'ok', ?,?) RETURNING id`)
    .bind(cid,b.id,b.allotment_id,no,kind,on,amt,tdCleanMethod(method),String(ref||'').slice(0,80),String(note||'').slice(0,300),tppMoney(b.collected),by,ts).first();
  await applyPayment(env,cid,b,amt,ts);
  const booking=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=?`).bind(b.id).first());
  const payment=rowPayment(await env.DB.prepare(`SELECT * FROM tpp_payments WHERE id=?`).bind(ins.id).first());
  const link=await docLink(env,cid,'receipt',payment.id,origin);
  let whatsapp=null;
  if(send){
    const ctx={...await bookingDocCtx(env,c,cid,cfg,booking), payment};
    whatsapp=await waOnce(env,c,cid,deps,cfg,'payment_receipt',payment.id,booking.phone,tdReceiptText(ctx,link)).catch(e=>({error:e.message}));
  }
  return {payment, booking, link, whatsapp};
}
async function departureDetail(env,c,cid,cfg,role,id){
  const a=(await loadAllots(env,cid,cfg,'AND id=?',[id]))[0];
  if(!a) return null;
  const bookings=await loadBookings(env,cid,'AND allotment_id=?',[id]);
  const [payments,pxr,inst]=await Promise.all([ledgerFor(env,cid,'AND allotment_id=?',[id]),
    env.DB.prepare(`SELECT * FROM tpp_passengers WHERE client_id=? AND allotment_id=? AND status='active' ORDER BY booking_id, id`).bind(cid,id).all(),
    instalmentsFor(env,cid,bookings.map(b=>Number(b.id)))]);
  const led=groupBy(payments,'booking_id'), passengers=(pxr.results||[]).map(rowPassenger), byBk=groupBy(passengers,'booking_id');
  const today=todayIso();
  const list=bookings.map(b=>({...hideBooking(b,role), money:tdBookingMoney(b,led.get(Number(b.id))||[],inst.get(Number(b.id))||[],today), passengers:byBk.get(Number(b.id))||[]}));
  return {departure:a, bookings:list, passengers, payments, totals:tdDepartureTotals(list)};
}

// GET /packages-pro/doc/<token> — the invoice (per booking) or receipt (per payment) the token was
// made for, as a printable page, always worked out from the ledger as it stands now.
async function tdPublicDoc(request,env,deps){
  const html=(body,status=200)=>new Response(body,{status,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
  const gone=()=>html('<!DOCTYPE html><meta charset="utf-8"><title>Not found</title><p style="font-family:sans-serif;padding:40px">This document link is not valid any more.</p>',404);
  if(!['GET','HEAD'].includes(request.method)||!env.DB) return gone();
  const token=new URL(request.url).pathname.slice('/packages-pro/doc/'.length);
  if(!DOC_TOKEN.test(token)) return gone();
  await tppEnsureSchema(env);
  const link=await env.DB.prepare(`SELECT * FROM tpp_doc_links WHERE token=?`).bind(token).first();
  if(!link) return gone();
  const cid=Number(link.client_id);
  const c=await deps.getClientById(env,cid).catch(()=>null);
  if(!c||!tppOn(c)) return gone();
  const cfg=tppConfig(c);
  let b=null, payment=null;
  if(link.kind==='receipt'){
    payment=rowPayment(await env.DB.prepare(`SELECT * FROM tpp_payments WHERE id=? AND client_id=?`).bind(link.target_id,cid).first());
    if(!payment) return gone();
    b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(payment.booking_id,cid).first());
  }else{
    b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(link.target_id,cid).first());
  }
  if(!b) return gone();
  const ctx=await bookingDocCtx(env,c,cid,cfg,b);
  if(!/bot|preview|crawler|facebookexternalhit|whatsapp/i.test(request.headers.get('user-agent')||'')) await env.DB.prepare(`UPDATE tpp_doc_links SET views=views+1 WHERE token=?`).bind(token).run().catch(()=>{});
  if(link.kind==='receipt') return html(tdReceiptHtml({...ctx, payment, paid_before:payment.paid_before}));
  return html(tdInvoiceHtml({...ctx, invoice_no:b.invoice_no||b.ref, invoice_date:b.invoice_date||String(b.created_at||'').slice(0,10)}));
}

/* ── the handler ── */
export async function handlePackagesPro(request,env,deps){
  const {requireSession,getClientById,ensureClientColumns,patchClientFields,json}=deps;
  // 🧾 Public invoice / receipt page — no login; the 32-hex token is the only key.
  if(new URL(request.url).pathname.startsWith('/packages-pro/doc/')) return tdPublicDoc(request,env,deps);
  const payload=await requireSession(request,env);
  if(!payload) return json({error:'Invalid or expired session'},401);
  const c=await getClientById(env,payload.cid).catch(()=>null);
  if(!c) return json({error:'Client not found'},404);
  const url=new URL(request.url), path=url.pathname, method=request.method, q=url.searchParams;
  const cid=Number(payload.cid), by=String(payload.email||'owner');
  const role=tppRole(c,payload.email);
  deps={...deps, origin:url.origin};
  // Lead, 👤 profiles and 💼 Trip Accounts for one booking (tpp-links.js) — after every change to it.
  const linkSync=id=>deps.links&&id?tlSyncBooking(env,c,cid,id,deps.links,{currency:tppConfig(c).currency||String(c?.deal_currency||''), by}).catch(e=>({error:e.message})):null;

  if(path==='/packages-pro/settings'){
    const view=cc=>{ const cfg=tppConfig(cc); return {available:tppAvailable(cc), enabled:tppOn(cc), can_activate:tppCanActivate(cc,payload.email), role,
      features:cfg.features, catalog:TPP_FEATURES, config:role==='manager'?cfg:{features:cfg.features,currency:cfg.currency},
      live_fares:!!deps.liveFare, wa_connected:!!deps.waSend, capi:!!deps.capi}; };
    if(method==='GET') return json(view(c));
    if(method!=='PUT') return json({error:'Method not allowed'},405);
    const body=await request.json().catch(()=>({}));
    const switching=('enabled' in body) && ((body.enabled===true||body.enabled==='Yes')!==tppOn(c));
    if(switching && !tppCanActivate(c,payload.email)) return json({error:'Only the account owner or an admin can turn this module on or off.'},403);
    if(!switching && role!=='manager') return json({error:'Only the account owner or an admin can change these settings.'},403);
    if(!switching && !tppOn(c)) return json({error:'Activate Travel Packages Pro first.'},400);
    const out=tppSettingsPatch(body,c);
    if(out.error) return json({error:out.error},400);
    await ensureClientColumns(env,['pkg_pro_enabled','pkg_pro_config']);
    await patchClientFields(env,payload.cid,out.fields);
    if(env.DB && out.fields.pkg_pro_enabled==='Yes') await tppEnsureSchema(env).catch(()=>{});
    return json(view({...c,...out.fields}));
  }

  if(!tppOn(c)) return json({error:'Travel Packages Pro is not activated. Turn it on in Travel Agency → Modules.'},403);
  if(!env.DB) return json({error:'Database unavailable'},503);
  await tppEnsureSchema(env);
  const cfg=tppConfig(c), F=cfg.features;
  const body=['POST','PUT','PATCH','DELETE'].includes(method)?await request.json().catch(()=>({})):{};
  const off=k=>json({error:`${TPP_FEATURES.find(f=>f.key===k)?.label||k} is switched off in Packages Pro → Settings.`},403);
  const mgr=()=>json({error:'Only the account owner or an admin can do this.'},403);
  const readPkgs=async()=>((await deps.readTa(env,c,cid,'packages'))||[]).filter(p=>p?.name&&pkgId(p));

  if(path==='/packages-pro/overview' && method==='GET'){
    const [pkgs,pricing,allots,events,bookings,revs]=await Promise.all([readPkgs(),loadPricing(env,cid),loadAllots(env,cid,cfg),loadEvents(env,cid),loadBookings(env,cid),
      env.DB.prepare(`SELECT package_id, rating FROM tpp_reviews WHERE client_id=?`).bind(cid).all()]);
    const ratings=new Map();
    for(const r of revs.results||[]){ const k=String(r.package_id); if(!ratings.has(k)) ratings.set(k,[]); ratings.get(k).push(r); }
    const list=pkgs.map(p=>{
      const id=pkgId(p), pr=pricing.get(id), price=tppPrice(p,pr?.pricing,{adults:1},{fare:pr?.fare,cfg});
      const next=allots.find(a=>String(a.package_id)===id&&a.status==='open'&&a.depart_date>=todayIso());
      return {package_id:id, name:p.name, destination:p.destination||'', nights:Number(p.nights)||0, region:p.region||'', currency:currencyOf(cfg,p,c),
        pricing:role==='manager'?(pr?.pricing||null):(pr?.pricing?{flight_mode:pr.pricing.flight_mode}:null), fare:pr?.fare||null, fare_at:pr?.fare_at||'',
        price:role==='manager'?price:tppPublicPrice(price), next_departure:next||null, departures:allots.filter(a=>String(a.package_id)===id).length,
        rating:tppRating(ratings.get(id)||[])};
    });
    const sold=bookings.filter(b=>b.status!=='cancelled');
    const chain=TPP_FEATURES.map(f=>({key:f.key, on:!!F[f.key]}));
    return json({packages:list, allotments:allots, features:F, chain, role, currency:cfg.currency,
      stats:{packages:list.length, open_departures:allots.filter(a=>a.status==='open'&&a.depart_date>=todayIso()).length, seats_left:allots.filter(a=>a.status==='open').reduce((s,a)=>s+a.seats_left,0),
        bookings:sold.length, pax:sold.reduce((s,b)=>s+(b.pax||0),0), release_warnings:allots.filter(a=>a.release_warn).length,
        hot_leads:[...groupLeads(events,cfg).values()].filter(l=>l.stage==='hot').length}});
  }

  if(path==='/packages-pro/pricing'){
    if(!F.live_price) return off('live_price');
    const pid=String(q.get('package_id')||body.package_id||'');
    if(!pid) return json({error:'package_id is required'},400);
    if(method==='GET'){
      const r=(await loadPricing(env,cid)).get(pid);
      if(role!=='manager') return json({pricing:r?{flight_mode:r.pricing.flight_mode}:null, fare:r?.fare||null, fare_at:r?.fare_at||''});
      return json({pricing:r?.pricing||null, fare:r?.fare||null, fare_at:r?.fare_at||''});
    }
    if(method!=='PUT') return json({error:'Method not allowed'},405);
    if(role!=='manager') return mgr();
    const prev=(await loadPricing(env,cid)).get(pid)?.pricing||{};
    const o=tppCleanPricing(body,prev); if(o.error) return json({error:o.error},400);
    await env.DB.prepare(`INSERT INTO tpp_pricing (client_id, package_id, data_json, updated_by, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(client_id, package_id) DO UPDATE SET data_json=excluded.data_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(cid,pid,JSON.stringify(o.pricing),by,nowIso()).run();
    return json({pricing:o.pricing});
  }
  if(path==='/packages-pro/fare/refresh' && method==='POST'){
    if(!F.live_price) return off('live_price');
    if(!deps.liveFare) return json({error:'Live fares are not available on this server.'},501);
    const pid=String(body.package_id||''); const r=(await loadPricing(env,cid)).get(pid);
    if(!r||r.pricing.flight_mode!=='live') return json({error:'Set this package\'s flights to "Live fare" with its route first.'},400);
    const date=tppDay(body.date)||tppAddDays(todayIso(),30);
    try{ return json({fare:await refreshFare(env,c,cid,deps,pid,r.pricing,date,tppDay(body.return_date))}); }
    catch(e){ return json({error:'Live fare search failed: '+e.message},502); }
  }
  if(path==='/packages-pro/quote' && method==='POST'){
    const pid=String(body.package_id||'');
    const pkg=(await readPkgs()).find(p=>pkgId(p)===pid);
    if(!pkg) return json({error:'Package not found.'},404);
    const pr=(await loadPricing(env,cid)).get(pid);
    let fare=F.live_price?pr?.fare:null, live_error='';
    if(F.live_price && body.live && pr?.pricing?.flight_mode==='live' && deps.liveFare){
      const date=tppDay(body.depart_date)||tppAddDays(todayIso(),30);
      try{ fare=await refreshFare(env,c,cid,deps,pid,pr.pricing,date,tppDay(body.return_date)); }catch(e){ live_error=e.message; }
    }
    const price=tppPrice(pkg,F.live_price?pr?.pricing:null,body,{fare,cfg});
    if(body.phone) await tppRecordEvent(env,c,cid,{package_id:pid,phone:body.phone,lead_id:body.lead_id,kind:'quoted'},{capi:deps.capi,value:price.total,currency:currencyOf(cfg,pkg,c)});
    const cur=currencyOf(cfg,pkg,c);
    const text=[`🧳 *${String(pkg.name).trim()}*`,pkg.destination?`📍 ${pkg.destination}`:'',Number(pkg.nights)?`🗓️ ${pkg.nights}N/${Number(pkg.nights)+1}D`:'',
      `👥 ${[price.pax.adults&&`${price.pax.adults} adult(s)`,price.pax.children&&`${price.pax.children} child(ren)`,price.pax.infants&&`${price.pax.infants} infant(s)`].filter(Boolean).join(', ')}`,
      '',`💰 *Total ${tppMoneyText(price.total,cur)}*${price.fare_used?` _(includes today's flight fare)_`:''}`].filter(x=>x!=='').join('\n');
    return json({price:role==='manager'?price:tppPublicPrice(price), currency:cur, text, live_error});
  }
  if(path==='/packages-pro/build' && method==='POST'){
    if(!F.chat_builder) return off('chat_builder');
    const req=tppParseRequest(body.text);
    const pkgs=await readPkgs(), pricing=await loadPricing(env,cid);
    const opts=tppBuildOptions(req,pkgs,p=>{ const pr=pricing.get(pkgId(p)); return tppPrice(p,F.live_price?pr?.pricing:null,req,{fare:pr?.fare,cfg}); });
    const cur=currencyOf(cfg,opts[0]?.pkg,c);
    return json({request:req, options:opts.map(o=>({package_id:pkgId(o.pkg), name:o.pkg.name, nights:Number(o.pkg.nights)||0, price:role==='manager'?o.price:tppPublicPrice(o.price), over_budget:o.over_budget})),
      text:tppOptionsText(req,opts,cur), currency:cur});
  }

  /* allotments */
  if(path==='/packages-pro/allotments'){
    if(!F.allotment) return off('allotment');
    if(method==='GET'){
      const pid=q.get('package_id');
      return json({allotments:await loadAllots(env,cid,cfg,pid?'AND package_id=?':'',pid?[pid]:[])});
    }
    if(role!=='manager' && method==='DELETE') return mgr();
    const ts=nowIso();
    if(method==='POST'){
      const o=tppCleanAllotment(body); if(o.error) return json({error:o.error},400);
      const a=o.allotment, {package_id,package_name,depart_date,return_date,release_date,seats_total,rooms_total,status,...rest}=a;
      const r=await env.DB.prepare(`INSERT INTO tpp_allotments (client_id, package_id, package_name, depart_date, return_date, release_date, seats_total, rooms_total, status, data_json, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
        .bind(cid,package_id,package_name||'',depart_date,return_date||'',release_date||'',seats_total,rooms_total||0,status||'open',JSON.stringify(rest),by,ts,ts).first();
      return json({allotment:(await loadAllots(env,cid,cfg,'AND id=?',[r.id]))[0]});
    }
    const id=Number(body.id)||0;
    const prev=rowAllot(await env.DB.prepare(`SELECT * FROM tpp_allotments WHERE id=? AND client_id=?`).bind(id,cid).first());
    if(!prev) return json({error:'Departure not found.'},404);
    if(method==='PATCH'){
      const o=tppCleanAllotment(body,prev); if(o.error) return json({error:o.error},400);
      const used=(await usedByAllot(env,cid)).get(id)||{pax:0,rooms:0};
      if(o.allotment.seats_total<used.pax) return json({error:`${used.pax} seat(s) are already sold — the allotment can't be smaller than that.`},400);
      const {id:_i,trip_code:_t,package_id,package_name,depart_date,return_date,release_date,seats_total,rooms_total,status,seats_left,rooms_left,sold,days_to_release,days_to_departure,release_warn,fill_pct,scarcity,...rest}=o.allotment;
      await env.DB.prepare(`UPDATE tpp_allotments SET package_id=?, package_name=?, depart_date=?, return_date=?, release_date=?, seats_total=?, rooms_total=?, status=?, data_json=?, updated_at=? WHERE id=? AND client_id=?`)
        .bind(package_id,package_name||'',depart_date,return_date||'',release_date||'',seats_total,rooms_total||0,status||'open',JSON.stringify(rest),ts,id,cid).run();
      // Bookings follow their departure's dates.
      await env.DB.prepare(`UPDATE tpp_bookings SET depart_date=?, return_date=?, package_name=? WHERE client_id=? AND allotment_id=?`).bind(depart_date,return_date||'',package_name||'',cid,id).run();
      return json({allotment:(await loadAllots(env,cid,cfg,'AND id=?',[id]))[0]});
    }
    if(method==='DELETE'){
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM tpp_bookings WHERE client_id=? AND allotment_id=? AND status<>'cancelled'`).bind(cid,id).first();
      if(Number(n?.n)) return json({error:'This departure has bookings — close it instead.'},400);
      await env.DB.prepare(`DELETE FROM tpp_allotments WHERE id=? AND client_id=?`).bind(id,cid).run();
      return json({ok:true});
    }
    return json({error:'Method not allowed'},405);
  }

  /* bookings */
  if(path==='/packages-pro/bookings'){
    if(!F.allotment) return off('allotment');
    if(method==='GET'){
      const where=[], args=[];
      if(q.get('allotment_id')){ where.push('AND allotment_id=?'); args.push(Number(q.get('allotment_id'))); }
      if(q.get('package_id')){ where.push('AND package_id=?'); args.push(String(q.get('package_id'))); }
      if(q.get('phone')){ where.push('AND phone LIKE ?'); args.push('%'+String(q.get('phone')).replace(/\D/g,'').slice(-9)); }
      const list=await loadBookings(env,cid,where.join(' '),args,500);
      return json({bookings:list.map(b=>hideBooking(b,role))});
    }
    if(method!=='POST') return json({error:'Method not allowed'},405);
    const r=await createBooking(env,c,cid,deps,cfg,role,by,body);
    if(r.error) return json({error:r.error,...(r.full?{full:true}:{})},r.status||400);
    const links=await linkSync(r.booking?.id);
    return json({...r, links});
  }
  if(path==='/packages-pro/bookings/action' && method==='POST'){
    const b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!b) return json({error:'Booking not found.'},404);
    const next={cancel:'cancelled', complete:'completed', reopen:'confirmed'}[body.action];
    if(!next) return json({error:'Unknown action'},400);
    if(body.action==='cancel' && role!=='manager') return mgr();
    if(body.action==='reopen'){
      // Reopening takes the seats back, so it has to fit again.
      const a=rowAllot(await env.DB.prepare(`SELECT * FROM tpp_allotments WHERE id=? AND client_id=?`).bind(b.allotment_id,cid).first());
      const used=(await usedByAllot(env,cid)).get(Number(b.allotment_id))||{pax:0};
      if(b.status==='cancelled' && a && a.seats_total-used.pax<b.pax) return json({error:'Not enough seats left to reopen this booking.'},409);
    }
    await env.DB.prepare(`UPDATE tpp_bookings SET status=?, updated_at=? WHERE id=? AND client_id=?`).bind(next,nowIso(),b.id,cid).run();
    await linkSync(b.id);
    return json({booking:hideBooking(rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=?`).bind(b.id).first()),role)});
  }
  if(path==='/packages-pro/bookings/pay' && method==='POST'){
    const b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first());
    if(!b) return json({error:'Booking not found.'},404);
    const r=await recordPayment(env,c,cid,deps,cfg,by,b,{amount:body.amount,method:body.method,paid_on:body.paid_on,ref:body.ref,note:body.note,send:body.send===true&&b.wa_consent},url.origin);
    if(r.error) return json({error:r.error},400);
    await linkSync(b.id);
    return json({booking:hideBooking(r.booking,role), payment:r.payment, receipt_url:r.link, whatsapp:r.whatsapp});
  }

  /* 🧭 departure desk — one departure (Trip ID) with its bookings, passengers and payments */
  if(path==='/packages-pro/departure' && method==='GET'){
    if(!F.allotment) return off('allotment');
    const d=await departureDetail(env,c,cid,cfg,role,Number(q.get('id'))||0);
    if(!d) return json({error:'Departure not found.'},404);
    return json({...d, methods:TD_METHODS, currency:cfg.currency||String(c?.deal_currency||'').toUpperCase()});
  }
  if(path==='/packages-pro/departure/export' && method==='GET'){
    if(!F.allotment) return off('allotment');
    const kind=String(q.get('kind')||'');
    if(!TD_EXPORT_KINDS.includes(kind)) return json({error:'kind must be passengers or payments'},400);
    const d=await departureDetail(env,c,cid,cfg,role,Number(q.get('id'))||0);
    if(!d) return json({error:'Departure not found.'},404);
    return json(tdExportSheet(kind,d));
  }
  if(path==='/packages-pro/passengers'){
    if(!F.allotment) return off('allotment');
    if(method==='GET'){
      const bid=Number(q.get('booking_id'))||0, aid=Number(q.get('allotment_id'))||0;
      if(!bid&&!aid) return json({error:'booking_id or allotment_id required'},400);
      const {results}=await env.DB.prepare(`SELECT * FROM tpp_passengers WHERE client_id=? AND ${bid?'booking_id':'allotment_id'}=? AND status='active' ORDER BY booking_id, id`).bind(cid,bid||aid).all();
      return json({passengers:(results||[]).map(rowPassenger)});
    }
    const ts=nowIso();
    if(method==='POST'){
      const b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(body.booking_id)||0,cid).first());
      if(!b) return json({error:'Booking not found.'},404);
      if(b.status==='cancelled') return json({error:'This booking is cancelled.'},400);
      const o=tdCleanPassenger(body); if(o.error) return json({error:o.error},400);
      const n=await env.DB.prepare(`SELECT COUNT(*) n FROM tpp_passengers WHERE client_id=? AND booking_id=? AND status='active'`).bind(cid,b.id).first();
      let grew=false;
      if(Number(n?.n)+1>b.pax){
        // One more traveller than seats held → take one more seat, only while the departure has one.
        const up=await env.DB.prepare(`UPDATE tpp_bookings SET pax=pax+1, updated_at=? WHERE id=? AND client_id=?
          AND (SELECT seats_total FROM tpp_allotments WHERE id=? AND client_id=?) - (SELECT COALESCE(SUM(pax),0) FROM tpp_bookings WHERE client_id=? AND allotment_id=? AND status<>'cancelled') >= 1`)
          .bind(ts,b.id,cid,b.allotment_id,cid,cid,b.allotment_id).run();
        if(!up.meta?.changes) return json({error:'No seat left on this departure for another passenger.',full:true},409);
        grew=true;
      }
      const r=await insPassenger(env,cid,b.id,b.allotment_id,o.passenger,by,ts).run();
      await linkSync(b.id);
      const row=rowPassenger(await env.DB.prepare(`SELECT * FROM tpp_passengers WHERE id=?`).bind(Number(r.meta?.last_row_id)).first());
      return json({passenger:row, seat_added:grew});
    }
    const prev=await env.DB.prepare(`SELECT * FROM tpp_passengers WHERE id=? AND client_id=? AND status='active'`).bind(Number(body.id)||0,cid).first();
    if(!prev) return json({error:'Passenger not found.'},404);
    if(method==='PATCH'){
      const o=tdCleanPassenger(body,rowPassenger(prev)); if(o.error) return json({error:o.error},400);
      const p=o.passenger;
      await env.DB.prepare(`UPDATE tpp_passengers SET name=?, phone=?, age=?, gender=?, boarding_point=?, room_sharing=?, travel_from=?, travel_to=?, notes=?, updated_at=? WHERE id=? AND client_id=?`)
        .bind(p.name,p.phone,p.age,p.gender,p.boarding_point,p.room_sharing,p.travel_from,p.travel_to,p.notes,ts,prev.id,cid).run();
      // A renamed passenger is a different traveller: link the profile again.
      if(p.name.toLowerCase()!==String(prev.name||'').toLowerCase()) await env.DB.prepare(`UPDATE tpp_passengers SET profile_id=NULL WHERE id=?`).bind(prev.id).run();
      await linkSync(prev.booking_id);
      return json({passenger:rowPassenger(await env.DB.prepare(`SELECT * FROM tpp_passengers WHERE id=?`).bind(prev.id).first())});
    }
    if(method==='DELETE'){
      await env.DB.prepare(`UPDATE tpp_passengers SET status='removed', updated_at=? WHERE id=? AND client_id=?`).bind(ts,prev.id,cid).run();
      // Their seat goes back to the departure unless the agent keeps it (the price is not changed).
      let released=false;
      if(body.release_seat!==false){
        const r=await env.DB.prepare(`UPDATE tpp_bookings SET pax=pax-1, updated_at=? WHERE id=? AND client_id=? AND pax>1 AND status<>'cancelled'`).bind(ts,prev.booking_id,cid).run();
        released=!!r.meta?.changes;
      }
      await linkSync(prev.booking_id);
      return json({ok:true, seat_released:released});
    }
    return json({error:'Method not allowed'},405);
  }
  if(path==='/packages-pro/payments'){
    if(!F.allotment) return off('allotment');
    if(method==='GET'){
      const bid=Number(q.get('booking_id'))||0, aid=Number(q.get('allotment_id'))||0;
      if(!bid&&!aid) return json({error:'booking_id or allotment_id required'},400);
      return json({payments:await ledgerFor(env,cid,bid?'AND booking_id=?':'AND allotment_id=?',[bid||aid])});
    }
    if(method==='POST'){
      const b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(body.booking_id)||0,cid).first());
      if(!b) return json({error:'Booking not found.'},404);
      const send=body.send===true&&(b.wa_consent||body.consent===true);
      const r=await recordPayment(env,c,cid,deps,cfg,by,b,{amount:body.amount,method:body.method,paid_on:body.paid_on,ref:body.ref,note:body.note,send},url.origin);
      if(r.error) return json({error:r.error},400);
      await linkSync(b.id);
      return json({booking:hideBooking(r.booking,role), payment:r.payment, receipt_url:r.link, whatsapp:r.whatsapp});
    }
    if(method==='DELETE'){
      // A wrong entry is cancelled (kept on the ledger as void), never deleted — owner / admin only.
      if(role!=='manager') return mgr();
      const p=rowPayment(await env.DB.prepare(`SELECT * FROM tpp_payments WHERE id=? AND client_id=? AND status='ok'`).bind(Number(body.id)||0,cid).first());
      if(!p) return json({error:'Payment not found.'},404);
      const ts=nowIso();
      await env.DB.batch([env.DB.prepare(`UPDATE tpp_payments SET status='void', note=? WHERE id=?`).bind(String(`${p.note?p.note+' · ':''}Cancelled by ${by}${body.reason?': '+String(body.reason).slice(0,120):''}`).slice(0,300),p.id),
        env.DB.prepare(`UPDATE tpp_bookings SET collected=MAX(0,collected-?), updated_at=? WHERE id=? AND client_id=?`).bind(tppMoney(p.amount),ts,p.booking_id,cid)]);
      const b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=?`).bind(p.booking_id).first());
      await reallocate(env,cid,b.id,b.collected,ts);
      await linkSync(b.id);
      return json({ok:true, booking:hideBooking(b,role)});
    }
    return json({error:'Method not allowed'},405);
  }
  if(path==='/packages-pro/receipt/send' && method==='POST'){
    const p=rowPayment(await env.DB.prepare(`SELECT * FROM tpp_payments WHERE id=? AND client_id=?`).bind(Number(body.payment_id)||0,cid).first());
    if(!p) return json({error:'Payment not found.'},404);
    const b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(p.booking_id,cid).first());
    const link=await docLink(env,cid,'receipt',p.id,url.origin);
    const ctx={...await bookingDocCtx(env,c,cid,cfg,b), payment:p};
    const text=tdReceiptText(ctx,link);
    if(body.send!==true) return json({receipt_url:link, text, phone:b.phone});
    const r=await waOnce(env,c,cid,deps,cfg,'payment_receipt',`${p.id}:${Date.now()}`,b.phone,text).catch(e=>({error:e.message}));
    return json({receipt_url:link, text, phone:b.phone, whatsapp:r});
  }
  if(path==='/packages-pro/invoice' && method==='POST'){
    if(!F.allotment) return off('allotment');
    let b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(body.booking_id)||0,cid).first());
    if(!b) return json({error:'Booking not found.'},404);
    if(!b.invoice_no){
      // The invoice number is given once and kept (re-sharing shows the same invoice, up to date).
      const raw=J((await env.DB.prepare(`SELECT data_json FROM tpp_bookings WHERE id=?`).bind(b.id).first())?.data_json,{});
      raw.invoice_no=tdInvoiceNo(await nextNo(env,cid,'invoice')); raw.invoice_date=todayIso();
      await env.DB.prepare(`UPDATE tpp_bookings SET data_json=?, updated_at=? WHERE id=? AND client_id=?`).bind(JSON.stringify(raw),nowIso(),b.id,cid).run();
      b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=?`).bind(b.id).first());
    }
    const link=await docLink(env,cid,'invoice',b.id,url.origin);
    const ctx=await bookingDocCtx(env,c,cid,cfg,b), m=ctx.money;
    const t=v=>tppMoneyText(v,ctx.currency);
    const text=[`📄 *Invoice ${b.invoice_no}* — ${b.package_name} (${b.ref})`,`📅 ${b.depart_date}${b.return_date?` → ${b.return_date}`:''} · 👥 ${b.pax}`,`Total ${t(m.total)} · Paid ${t(m.paid)} · *Balance ${t(m.balance)}*`,'',`View / download: ${link}`,...(ctx.agency?['',`— ${ctx.agency}`]:[])].join('\n');
    if(body.send!==true) return json({invoice_no:b.invoice_no, invoice_url:link, text, phone:b.phone});
    const r=await waOnce(env,c,cid,deps,cfg,'invoice',`${b.id}:${Date.now()}`,b.phone,text).catch(e=>({error:e.message}));
    return json({invoice_no:b.invoice_no, invoice_url:link, text, phone:b.phone, whatsapp:r});
  }

  /* ops tasks */
  if(path==='/packages-pro/tasks'){
    if(!F.booking_ops) return off('booking_ops');
    if(method==='GET'){
      const bid=Number(q.get('booking_id'))||0;
      const {results}=await env.DB.prepare(bid?`SELECT t.*, b.ref, b.name, b.package_name, b.depart_date FROM tpp_tasks t JOIN tpp_bookings b ON b.id=t.booking_id WHERE t.client_id=? AND t.booking_id=? ORDER BY t.id`
        :`SELECT t.*, b.ref, b.name, b.package_name, b.depart_date FROM tpp_tasks t JOIN tpp_bookings b ON b.id=t.booking_id WHERE t.client_id=? AND t.status='open' AND b.status='confirmed' ORDER BY b.depart_date, t.id LIMIT 300`).bind(...(bid?[cid,bid]:[cid])).all();
      return json({tasks:(results||[]).map(r=>({...J(r.data_json,{}), id:r.id, booking_id:r.booking_id, key:r.key, label:r.label, status:r.status, ref:r.ref, name:r.name, package_name:r.package_name, depart_date:r.depart_date, updated_by:r.updated_by, updated_at:r.updated_at}))});
    }
    if(method!=='POST') return json({error:'Method not allowed'},405);
    const st=['open','done','na'].includes(body.status)?body.status:'done';
    await env.DB.prepare(`UPDATE tpp_tasks SET status=?, updated_by=?, updated_at=? WHERE id=? AND client_id=?`).bind(st,by,nowIso(),Number(body.id)||0,cid).run();
    return json({ok:true});
  }

  /* interest + leads */
  if(path==='/packages-pro/events' && method==='POST'){
    if(!TPP_EVENT_KINDS.includes(body.kind)) return json({error:'Unknown event kind'},400);
    await tppRecordEvent(env,c,cid,{package_id:body.package_id,phone:body.phone,lead_id:body.lead_id,kind:body.kind},{capi:deps.capi});
    return json({ok:true});
  }
  if(path==='/packages-pro/leads' && method==='GET'){
    if(!F.interest) return off('interest');
    const [events,pkgs]=await Promise.all([loadEvents(env,cid),readPkgs()]);
    const names=new Map(pkgs.map(p=>[pkgId(p),p.name]));
    const leads=[...groupLeads(events,cfg).values()].map(l=>({...l, packages:l.packages.map(p=>({...p,name:names.get(p.package_id)||'(removed)'}))}))
      .sort((a,b)=>b.score-a.score);
    return json({leads:leads.slice(0,300)});
  }

  /* P&L + instalments */
  if(path==='/packages-pro/pnl' && method==='GET'){
    if(!F.pnl) return off('pnl');
    if(role!=='manager') return mgr();
    const from=tppDay(q.get('from')), to=tppDay(q.get('to'));
    const where=[], args=[];
    if(from){ where.push('AND depart_date>=?'); args.push(from); }
    if(to){ where.push('AND depart_date<=?'); args.push(to); }
    return json(tppPnl(await loadBookings(env,cid,where.join(' '),args)));
  }
  if(path==='/packages-pro/instalments' && method==='GET'){
    if(!F.instalments) return off('instalments');
    const bid=Number(q.get('booking_id'))||0;
    const {results}=await env.DB.prepare(bid?`SELECT i.*, b.ref, b.name, b.phone, b.package_name FROM tpp_instalments i JOIN tpp_bookings b ON b.id=i.booking_id WHERE i.client_id=? AND i.booking_id=? ORDER BY i.seq`
      :`SELECT i.*, b.ref, b.name, b.phone, b.package_name FROM tpp_instalments i JOIN tpp_bookings b ON b.id=i.booking_id WHERE i.client_id=? AND b.status='confirmed' AND i.paid_amount<i.amount ORDER BY i.due_on LIMIT 300`).bind(...(bid?[cid,bid]:[cid])).all();
    return json({instalments:tppInstalmentStatus(results||[])});
  }

  /* trip messages + broadcast */
  if(path==='/packages-pro/trip' && method==='GET'){
    if(!F.trip_messages) return off('trip_messages');
    const a=rowAllot(await env.DB.prepare(`SELECT * FROM tpp_allotments WHERE id=? AND client_id=?`).bind(Number(q.get('allotment_id'))||0,cid).first());
    if(!a) return json({error:'Departure not found.'},404);
    const {days}=await tripDaysFor(env,c,cid,deps,a.package_id);
    const {results}=await env.DB.prepare(`SELECT target_key, status, at FROM tpp_msg_log WHERE client_id=? AND event='trip_day' AND target_key LIKE ?`).bind(cid,`${a.id}:%`).all();
    return json({schedule:tppTripSchedule(days,a,{agency:agencyName(c)}), sent:results||[], has_days:days.length>0});
  }
  if(path==='/packages-pro/broadcast' && method==='POST'){
    if(!F.broadcast) return off('broadcast');
    const text=String(body.text||'').trim().slice(0,1500);
    if(!text) return json({error:'Write the message first.'},400);
    const a=rowAllot(await env.DB.prepare(`SELECT * FROM tpp_allotments WHERE id=? AND client_id=?`).bind(Number(body.allotment_id)||0,cid).first());
    if(!a) return json({error:'Departure not found.'},404);
    const key=`${a.id}:${Date.now()}`;
    const res={sent:0, skipped:0, failed:0};
    for(const b of await loadBookings(env,cid,`AND allotment_id=? AND status<>'cancelled'`,[a.id])){
      if(!b.wa_consent){ res.skipped++; continue; }
      const r=await waOnce(env,c,cid,deps,cfg,'broadcast',`${key}:${b.id}`,b.phone,`📣 *${a.package_name} — ${a.depart_date}*\n\n${text}${agencyName(c)?`\n\n— ${agencyName(c)}`:''}`);
      if(r.sent) res.sent++; else if(r.error) res.failed++; else res.skipped++;
    }
    return json(res);
  }

  /* reviews */
  if(path==='/packages-pro/reviews'){
    if(!F.reviews) return off('reviews');
    if(method==='GET'){
      const {results}=await env.DB.prepare(`SELECT * FROM tpp_reviews WHERE client_id=? ORDER BY at DESC LIMIT 300`).bind(cid).all();
      return json({reviews:results||[]});
    }
    if(method!=='POST') return json({error:'Method not allowed'},405);
    const b=rowBooking(await env.DB.prepare(`SELECT * FROM tpp_bookings WHERE id=? AND client_id=?`).bind(Number(body.booking_id)||0,cid).first());
    if(!b) return json({error:'Booking not found.'},404);
    const rating=Math.max(1,Math.min(5,Math.floor(Number(body.rating)||0)));
    if(!Number(body.rating)) return json({error:'Rating 1–5 is required.'},400);
    const r=await env.DB.prepare(`INSERT OR IGNORE INTO tpp_reviews (client_id, package_id, booking_id, phone, name, rating, comment, at) VALUES (?,?,?,?,?,?,?,?)`).bind(cid,b.package_id,b.id,b.phone,b.name,rating,String(body.comment||'').slice(0,500),nowIso()).run();
    if(!r.meta?.changes) return json({error:'This booking already has a review.'},409);
    await tppRecordEvent(env,c,cid,{package_id:b.package_id,phone:b.phone,kind:'review'});
    return json({ok:true});
  }

  /* repeat offers */
  if(path==='/packages-pro/repeat' && method==='GET'){
    if(!F.repeat) return off('repeat');
    const [bookings,pkgs,allots]=await Promise.all([loadBookings(env,cid),readPkgs(),loadAllots(env,cid,cfg,`AND status='open'`)]);
    const list=tppRepeatCandidates(bookings,pkgs,allots,{afterDays:cfg.repeat_after_days});
    const {results}=await env.DB.prepare(`SELECT target_key, at FROM tpp_msg_log WHERE client_id=? AND event='repeat_offer'`).bind(cid).all();
    const sent=new Map((results||[]).map(r=>[String(r.target_key).split(':')[0],r.at]));
    return json({candidates:list.map(x=>({...x, offered_at:sent.get(String(x.phone).replace(/\D/g,''))||sent.get(tppPhone(x.phone,cfg.country_code))||''}))});
  }
  if(path==='/packages-pro/repeat/send' && method==='POST'){
    if(!F.repeat) return off('repeat');
    const a=(await loadAllots(env,cid,cfg,'AND id=?',[Number(body.allotment_id)||0]))[0];
    if(!a) return json({error:'Departure not found.'},404);
    const to=tppPhone(body.phone,cfg.country_code); if(!to) return json({error:'No valid phone number.'},400);
    const text=`Hi ${body.name||''}! 👋 Welcome back — as one of our travellers you're first to hear: *${a.package_name}* departs ${a.depart_date} and has ${a.seats_left} seat(s) left.\n\nReply *YES* and we'll hold one for you.${agencyName(c)?`\n\n— ${agencyName(c)}`:''}`;
    const r=await waOnce(env,c,cid,deps,cfg,'repeat_offer',`${to}:${a.id}`,to,text);
    if(r.error) return json({error:r.error},502);
    return json(r);
  }

  /* analytics */
  if(path==='/packages-pro/analytics' && method==='GET'){
    if(!F.analytics) return off('analytics');
    const [events,bookings,pkgs]=await Promise.all([loadEvents(env,cid,Number(q.get('days'))||90),loadBookings(env,cid),readPkgs()]);
    return json({funnel:tppFunnel(events,bookings,pkgs).map(r=>role==='manager'?r:{...r,revenue:undefined})});
  }

  /* sub-agents */
  if(path==='/packages-pro/subagents'){
    if(!F.subagents) return off('subagents');
    if(method==='GET'){
      const {results}=await env.DB.prepare(`SELECT s.*, (SELECT COUNT(*) FROM tpp_bookings b WHERE b.client_id=s.client_id AND b.subagent_id=s.id AND b.status<>'cancelled') bookings,
        (SELECT COALESCE(SUM(total),0) FROM tpp_bookings b WHERE b.client_id=s.client_id AND b.subagent_id=s.id AND b.status<>'cancelled') sales,
        (SELECT COALESCE(SUM(commission),0) FROM tpp_bookings b WHERE b.client_id=s.client_id AND b.subagent_id=s.id AND b.status<>'cancelled') commission
        FROM tpp_subagents s WHERE s.client_id=? ORDER BY s.name`).bind(cid).all();
      return json({subagents:(results||[]).map(s=>role==='manager'?s:{id:s.id,code:s.code,name:s.name,active:s.active})});
    }
    if(role!=='manager') return mgr();
    if(method==='POST'){
      const o=tppCleanSubagent(body); if(o.error) return json({error:o.error},400);
      const s=o.subagent;
      try{ await env.DB.prepare(`INSERT INTO tpp_subagents (client_id, code, name, phone, commission_pct, active, created_at) VALUES (?,?,?,?,?,1,?)`).bind(cid,s.code,s.name,s.phone||'',s.commission_pct||0,nowIso()).run(); }
      catch(e){ return json({error:`The code ${s.code} is already used — pick another.`},409); }
      return json({ok:true});
    }
    if(method==='PATCH'){
      const prev=await env.DB.prepare(`SELECT * FROM tpp_subagents WHERE id=? AND client_id=?`).bind(Number(body.id)||0,cid).first();
      if(!prev) return json({error:'Sub-agent not found.'},404);
      const o=tppCleanSubagent(body,prev); if(o.error) return json({error:o.error},400);
      await env.DB.prepare(`UPDATE tpp_subagents SET name=?, phone=?, commission_pct=?, active=? WHERE id=? AND client_id=?`).bind(o.subagent.name,o.subagent.phone||'',o.subagent.commission_pct||0,o.subagent.active??1,prev.id,cid).run();
      return json({ok:true});
    }
    return json({error:'Method not allowed'},405);
  }

  if(path==='/packages-pro/messages' && method==='GET'){
    const {results}=await env.DB.prepare(`SELECT event, target_key, phone, status, error, at FROM tpp_msg_log WHERE client_id=? ORDER BY at DESC LIMIT 200`).bind(cid).all();
    return json({messages:results||[]});
  }
  if(path==='/packages-pro/run' && method==='POST'){
    if(role!=='manager') return mgr();
    return json(await tppRunDaily(env,c,cid,deps));
  }
  return json({error:'Not found'},404);
}

// Interest per lead (phone): score across all their package events, with each package's own score.
function groupLeads(events,cfg){
  const by=new Map();
  for(const e of events){
    if(!e.phone) continue;
    if(!by.has(e.phone)) by.set(e.phone,{phone:e.phone, lead_id:'', evs:[], per:new Map()});
    const l=by.get(e.phone); l.evs.push(e); if(e.lead_id) l.lead_id=e.lead_id;
    if(!l.per.has(String(e.package_id))) l.per.set(String(e.package_id),[]);
    l.per.get(String(e.package_id)).push(e);
  }
  const out=new Map();
  for(const [ph,l] of by){
    const s=tppInterestScore(l.evs,Date.now(),cfg);
    const packages=[...l.per.entries()].map(([pid,evs])=>({package_id:pid, ...tppInterestScore(evs,Date.now(),cfg), events:evs.length})).sort((a,b)=>b.score-a.score);
    out.set(ph,{phone:ph, lead_id:l.lead_id, ...s, top_package:packages[0]?.package_id||'', packages});
  }
  return out;
}
