/* ── 🧰 Umrah Pro tools — storage and routes (pure rules in umrah-pro.js) ─────────────────────────
   Reached through handleUmrahOps for /umrah-ops/pro/*. Refused unless CLIENTS.umrah_pro_enabled.
   worker.js supplies two helpers through deps: gemini(env, mime, base64, prompt) → text, and
   waSend(env, c, cid, graphBody) → message id (Meta Cloud API with the account's own number).

   GET  /umrah-ops/pro/seats?bus_id=            POST /umrah-ops/pro/seats {bus_id, assignments}
   POST /umrah-ops/pro/seats/auto {bus_id}      → proposed family seating (not saved)
   POST /umrah-ops/pro/scan?kind=passport        raw image / PDF body → fields + MRZ checks
   POST /umrah-ops/pro/scan?kind=visa&visa_id=   reads the uploaded visa copy → visa no., validity
   PUT|GET /umrah-ops/pro/photo?passenger_id=    traveller photo (R2 UMRAH_DOCS) for ID cards
   GET  /umrah-ops/pro/idcards?departure_id=&bus_id=
   GET|PUT /umrah-ops/pro/wa    POST /umrah-ops/pro/wa/test    POST /umrah-ops/pro/wa/run    GET /umrah-ops/pro/wa/log
   GET  /umrah-ops/pro/alerts   GET /umrah-ops/pro/analytics?from=&to=
   Automated WhatsApp messages go only to bookings / visas marked "customer agreed to WhatsApp
   updates", each event at most once per booking (uo_wa_log is unique per event + target). ── */
import {uoMoney,uoDay,uoPaymentSummary,uoCan,uoPassengerIssues,uoBusTarget} from './umrah-ops.js';
import {ufOn} from './umrah-finance.js';
import {uoConfig} from './umrah-ops.js';
import {plusPayRule} from './umrah-plus.js';
import {plusShareToken,plusTripLink} from './umrah-plus-routes.js';
import {upOn,upSeatLayout,upValidateSeats,upAutoSeat,upMergePassport,upCheckVisa,upParseAiJson,UP_PASSPORT_PROMPT,UP_VISA_PROMPT,
  upWaConfig,upWaMessage,upPhone,UP_WA_EVENTS,upDays,upMedian} from './umrah-pro.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const nowIso=()=>new Date().toISOString();
const todayIso=()=>new Date().toISOString().slice(0,10);
const addDays=(iso,n)=>{ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
const SCAN_TYPES={'application/pdf':1,'image/jpeg':1,'image/png':1,'image/webp':1,'image/heic':1};
const PHOTO_TYPES={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};

const _ensured=new WeakSet();
export async function upEnsureSchema(env){
  if(_ensured.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_pro (client_id INTEGER PRIMARY KEY, wa_json TEXT NOT NULL DEFAULT '{}', updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS uo_wa_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, event TEXT NOT NULL, target_key TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, UNIQUE(client_id, event, target_key))`),
  ]);
  _ensured.add(env.DB);
}
const audit=(env,cid,entity,id,action,detail,by)=>env.DB.prepare(`INSERT INTO uo_audit (client_id, entity, entity_id, action, detail, by, at) VALUES (?,?,?,?,?,?,?)`).bind(cid,entity,id==null?null:Number(id),action,String(detail||'').slice(0,500),String(by||''),nowIso()).run().catch(()=>{});
async function waCfg(env,cid){ await upEnsureSchema(env); const r=await env.DB.prepare(`SELECT wa_json FROM uo_pro WHERE client_id=?`).bind(cid).first(); return upWaConfig(J(r?.wa_json,{})); }
const b64=buf=>{ let s=''; const u=new Uint8Array(buf); for(let i=0;i<u.length;i+=0x8000) s+=String.fromCharCode(...u.subarray(i,i+0x8000)); return btoa(s); };

/* ── WhatsApp automation (also called from umrah-ops-routes.js and the daily cron) ── */
async function waSendOnce(env,c,cid,waSend,event,targetKey,phoneRaw,vars){
  const cfg=await waCfg(env,cid);
  const ev=cfg.events[event];
  if(!cfg.enabled||!ev?.on||!waSend) return {skipped:'off'};
  const to=upPhone(phoneRaw,cfg.country_code);
  if(!to) return {skipped:'no phone'};
  // Claim the slot first, so two runs can never send the same message twice.
  const claim=await env.DB.prepare(`INSERT OR IGNORE INTO uo_wa_log (client_id, event, target_key, phone, status, at) VALUES (?,?,?,?, 'sending', ?)`).bind(cid,event,targetKey,to,nowIso()).run();
  if(!claim.meta?.changes) return {skipped:'already sent'};
  try{
    const id=await waSend(env,c,cid,upWaMessage(ev,vars,to));
    await env.DB.prepare(`UPDATE uo_wa_log SET status='sent', message_id=?, at=? WHERE client_id=? AND event=? AND target_key=?`).bind(String(id||''),nowIso(),cid,event,targetKey).run();
    return {sent:true};
  }catch(e){
    await env.DB.prepare(`UPDATE uo_wa_log SET status='failed', error=?, at=? WHERE client_id=? AND event=? AND target_key=?`).bind(String(e.message||e).slice(0,300),nowIso(),cid,event,targetKey).run();
    return {error:String(e.message||e)};
  }
}
const agencyName=c=>c?.client_name||c?.business_name||'';
async function bookingVars(env,cid,bk,c,cfgCurrency){
  const dep=await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(bk.departure_id,cid).first();
  const d={...J(dep?.data_json,{}),package:dep?.package,depart_date:dep?.depart_date};
  const pays=((await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND target_type='booking' AND target_id=?`).bind(cid,bk.id).all()).results)||[];
  const pay=uoPaymentSummary(bk.total,pays);
  const m=n=>`${cfgCurrency} ${Number(n||0).toLocaleString('en-US',{maximumFractionDigits:2})}`;
  return {vars:{name:bk.main_name||'', ref:bk.ref, package:d.package||'', date:d.depart_date||'', time:d.depart_time||'', report_time:d.report_time||'', pickup:d.pickup||'',
    ameer:d.ameer_name||'', ameer_phone:d.ameer_phone||'', guide:d.guide_name||'', guide_phone:d.guide_phone||'', balance:m(pay.balance), total:m(pay.total), agency:agencyName(c),
    link:await tripLink(env,cid,bk.id,c)}, pay, dep:d};
}
// {link}: the booking's customer page — only when the customer page address is set in Settings → Policies.
async function tripLink(env,cid,bookingId,c){ const pc=uoConfig(c).plus; if(!pc.trip_url) return ''; try{ return plusTripLink(pc,(await plusShareToken(env,cid,bookingId)).token); }catch(e){ return ''; } }
export async function upOnEvent(env,c,cid,waSend,event,data,currency='QAR'){
  try{
    if(!upOn(c)||!env.DB) return;
    const m=n=>`${currency} ${Number(n||0).toLocaleString('en-US',{maximumFractionDigits:2})}`;
    if(event==='payment_receipt'){
      const p=data.payment;
      let phone='', name='', ref='', consent=false, bal='';
      if(p.target_type==='booking'){
        const r=await env.DB.prepare(`SELECT * FROM uo_bookings WHERE id=? AND client_id=?`).bind(p.target_id,cid).first(); if(!r) return;
        const bk={...J(r.data_json,{}),...r}; consent=!!bk.wa_consent; phone=bk.main_phone; name=bk.main_name; ref=bk.ref;
        bal=(await bookingVars(env,cid,bk,c,currency)).vars.balance;
      }else if(p.target_type==='visa'){
        const r=await env.DB.prepare(`SELECT * FROM uo_visas WHERE id=? AND client_id=?`).bind(p.target_id,cid).first(); if(!r) return;
        const v={...J(r.data_json,{}),...r}; consent=!!v.wa_consent; phone=v.phone; name=v.full_name; ref=v.ref;
        bal=m(uoPaymentSummary(v.total,((await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND target_type='visa' AND target_id=?`).bind(cid,v.id).all()).results)||[]).balance);
      }
      if(!consent) return;
      return await waSendOnce(env,c,cid,waSend,'payment_receipt',`pay:${p.id}`,phone,{name,ref,amount:m(p.amount),receipt:p.receipt_no,balance:bal,agency:agencyName(c)});
    }
    if(event==='visa_received'){
      const r=await env.DB.prepare(`SELECT * FROM uo_visas WHERE id=? AND client_id=?`).bind(data.visa_id,cid).first(); if(!r) return;
      const v={...J(r.data_json,{}),...r};
      let consent=!!v.wa_consent, phone=v.phone;
      if(v.booking_id){ const b=await env.DB.prepare(`SELECT * FROM uo_bookings WHERE id=?`).bind(v.booking_id).first(); const bk={...J(b?.data_json,{}),...b}; consent=consent||!!bk.wa_consent; phone=phone||bk.main_phone; }
      if(!consent) return;
      return await waSendOnce(env,c,cid,waSend,'visa_received',`visa:${v.id}`,phone,{name:v.full_name,ref:v.ref,visa_type:v.visa_type||'',visa_number:v.visa_number||'',valid_until:v.valid_until||'',agency:agencyName(c)});
    }
  }catch(e){ /* automation never breaks the action that triggered it */ }
}
// Daily: departure reminders N days before, balance reminders within N days of departure.
export async function upRunReminders(env,c,cid,waSend,currency='QAR',today=todayIso()){
  if(!upOn(c)) return {sent:0};
  const cfg=await waCfg(env,cid);
  if(!cfg.enabled) return {sent:0};
  let sent=0, failed=0;
  const dr=cfg.events.departure_reminder, br=cfg.events.balance_reminder;
  const horizon=addDays(today,Math.max(dr.days||0,br.days||0));
  const {results}=await env.DB.prepare(`SELECT b.*, d.depart_date FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id WHERE b.client_id=? AND b.status='confirmed' AND d.depart_date>=? AND d.depart_date<=?`).bind(cid,today,horizon).all();
  for(const r of results||[]){
    const bk={...J(r.data_json,{}),...r};
    if(!bk.wa_consent) continue;
    const {vars,pay}=await bookingVars(env,cid,bk,c,currency);
    if(dr.on && r.depart_date===addDays(today,dr.days)){ const x=await waSendOnce(env,c,cid,waSend,'departure_reminder',`dep:${bk.id}:${r.depart_date}`,bk.main_phone,vars); if(x.sent) sent++; if(x.error) failed++; }
    if(br.on && pay.balance>0 && r.depart_date<=addDays(today,br.days)){
      let credit=false;
      if(bk.agent_id && ufOn(c)){ const a=await env.DB.prepare(`SELECT data_json FROM uo_agents WHERE id=?`).bind(bk.agent_id).first().catch(()=>null); credit=J(a?.data_json,{}).allow_credit!==false; }
      if(!credit){ const x=await waSendOnce(env,c,cid,waSend,'balance_reminder',`bal:${bk.id}`,bk.main_phone,vars); if(x.sent) sent++; if(x.error) failed++; }
    }
  }
  // Policies: deposit overdue reminders and feedback requests after return.
  const pc=uoConfig(c).plus, depR=cfg.events.deposit_reminder, fbR=cfg.events.feedback_request;
  if(depR?.on && pc.deposit_per_pax>0){
    const {results:open}=await env.DB.prepare(`SELECT b.*, d.depart_date FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id WHERE b.client_id=? AND b.status='confirmed' AND d.depart_date>=?`).bind(cid,today).all();
    for(const r of open||[]){ const bk={...J(r.data_json,{}),...r}; if(!bk.wa_consent) continue;
      const {vars,pay}=await bookingVars(env,cid,bk,c,currency); const rule=plusPayRule(bk,pay,{depart_date:r.depart_date},pc);
      if(rule.status!=='deposit_overdue') continue;
      const x=await waSendOnce(env,c,cid,waSend,'deposit_reminder',`deposit:${bk.id}`,bk.main_phone,{...vars,deposit:`${currency} ${Number(rule.deposit).toLocaleString('en-US')}`}); if(x.sent) sent++; if(x.error) failed++; }
  }
  if(fbR?.on){
    const back=addDays(today,-(fbR.days||0));
    const {results:done}=await env.DB.prepare(`SELECT b.* FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id WHERE b.client_id=? AND b.status='confirmed' AND COALESCE(NULLIF(d.return_date,''),d.depart_date)=?`).bind(cid,back).all();
    for(const r of done||[]){ const bk={...J(r.data_json,{}),...r}; if(!bk.wa_consent) continue;
      const {vars}=await bookingVars(env,cid,bk,c,currency); if(!vars.link) continue;
      const x=await waSendOnce(env,c,cid,waSend,'feedback_request',`fb:${bk.id}`,bk.main_phone,vars); if(x.sent) sent++; if(x.error) failed++; }
  }
  return {sent, failed};
}

export async function handleUmrahPro(request,env,{c,cid,by,role,cfg,json,path,method,q,body,deps}){
  if(!upOn(c)) return json({error:'Umrah Pro tools are not activated. Turn them on in Travel Agency → Modules.'},403);
  await upEnsureSchema(env);
  const deny=()=>json({error:'Your role can\'t do this.'},403);
  const ts=nowIso(), today=todayIso();
  const cur=cfg.currency||'QAR';

  /* seat maps */
  const busPax=async busId=>{
    const bus=await env.DB.prepare(`SELECT * FROM uo_buses WHERE id=? AND client_id=?`).bind(Number(busId)||0,cid).first();
    if(!bus) return null;
    const {results}=await env.DB.prepare(`SELECT p.*, b.ref, b.status AS bstatus, json_extract(b.data_json,'$.group_type') AS group_type FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id WHERE p.client_id=? AND b.bus_id=? AND p.status='active' AND b.status IN ('confirmed','hold') ORDER BY b.id, p.seq`).bind(cid,bus.id).all();
    const pax=(results||[]).map(r=>({...J(r.data_json,{}), id:r.id, booking_id:r.booking_id, ref:r.ref, booking_status:r.bstatus, group_type:r.group_type, full_name:r.full_name}));
    return {bus:{...J(bus.data_json,{}),id:bus.id,label:bus.label,bus_type:bus.bus_type,capacity:bus.capacity,allocated:bus.allocated,departure_id:bus.departure_id}, pax};
  };
  if(path==='/umrah-ops/pro/seats' && method==='GET'){
    const x=await busPax(q.get('bus_id')); if(!x) return json({error:'Bus not found'},404);
    return json({layout:upSeatLayout(x.bus), bus:x.bus, passengers:x.pax.map(p=>({id:p.id,booking_id:p.booking_id,ref:p.ref,full_name:p.full_name,gender:p.gender||'',pax_type:p.pax_type,needs_seat:p.needs_seat!==false,seat_no:p.seat_no||'',relationship:p.relationship||'',group_type:p.group_type||''})), can_edit:uoCan(role,'bookings')});
  }
  if(path==='/umrah-ops/pro/seats/auto' && method==='POST'){
    const x=await busPax(body.bus_id); if(!x) return json({error:'Bus not found'},404);
    const groups=[...x.pax.reduce((m,p)=>m.set(p.booking_id,[...(m.get(p.booking_id)||[]),p]),new Map()).values()];
    const current=Object.fromEntries(x.pax.filter(p=>p.seat_no).map(p=>[p.id,Number(p.seat_no)]));
    return json({assignments:upAutoSeat(x.bus,groups,current)});
  }
  if(path==='/umrah-ops/pro/seats' && method==='POST'){
    if(!uoCan(role,'bookings')) return deny();
    const x=await busPax(body.bus_id); if(!x) return json({error:'Bus not found'},404);
    const list=Array.isArray(body.assignments)?body.assignments:[];
    const v=upValidateSeats(x.bus,x.pax,list); if(v.error) return json({error:v.error},400);
    const want=new Map(list.map(a=>[Number(a.passenger_id),a.seat_no===''||a.seat_no==null?'':String(Number(a.seat_no))]));
    const stmts=x.pax.filter(p=>want.has(p.id)&&String(p.seat_no||'')!==want.get(p.id)).map(p=>env.DB.prepare(`UPDATE uo_passengers SET data_json=json_set(data_json,'$.seat_no',?), updated_at=? WHERE id=? AND client_id=?`).bind(want.get(p.id),ts,p.id,cid));
    if(stmts.length) await env.DB.batch(stmts);
    await audit(env,cid,'departure',x.bus.departure_id,'seats',`${x.bus.label}: ${stmts.length} seat(s) changed`,by);
    return json({ok:true, changed:stmts.length});
  }

  /* reading passports and visas */
  if(path==='/umrah-ops/pro/scan' && method==='POST'){
    if(!uoCan(role,'bookings')&&!uoCan(role,'visas_create')) return deny();
    if(!deps.gemini) return json({error:'AI reading is not available on this server.'},501);
    const kind=q.get('kind')==='visa'?'visa':'passport';
    let mime, buf, visa=null;
    if(kind==='visa' && q.get('visa_id')){
      const r=await env.DB.prepare(`SELECT * FROM uo_visas WHERE id=? AND client_id=?`).bind(Number(q.get('visa_id'))||0,cid).first();
      if(!r) return json({error:'Visa not found'},404);
      visa={...J(r.data_json,{}),...r};
      if(!r.file_key||!env.UMRAH_DOCS) return json({error:'Upload the visa copy first.'},400);
      const obj=await env.UMRAH_DOCS.get(r.file_key); if(!obj) return json({error:'Visa file missing'},404);
      mime=obj.httpMetadata?.contentType||'application/pdf'; buf=await new Response(obj.body).arrayBuffer();
    }else{
      mime=String(request.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
      if(!SCAN_TYPES[mime]) return json({error:'Upload a photo (JPG / PNG) or PDF of the page.'},400);
      buf=await request.arrayBuffer();
    }
    if(!buf.byteLength) return json({error:'Empty file'},400);
    if(buf.byteLength>8*1024*1024) return json({error:'File is larger than 8 MB.'},400);
    let text;
    try{ text=await deps.gemini(env,mime,b64(buf),kind==='visa'?UP_VISA_PROMPT:UP_PASSPORT_PROMPT); }
    catch(e){ return json({error:e.message||'Could not read the document.'},e.status||502); }
    const ai=upParseAiJson(text);
    if(!ai) return json({error:'Could not read this document — try a clearer, straight photo.'},422);
    await audit(env,cid,kind,visa?.id||null,'scanned',kind==='visa'?`visa ${ai.visa_number||'?'}`:'passport read',by);
    if(kind==='visa') return json(upCheckVisa(ai,visa));
    // 👤 The passport copy is kept (when file storage is on) and travels to the Travellers profile.
    let scan_key='';
    if(env.UMRAH_DOCS){ const b=new Uint8Array(12); crypto.getRandomValues(b); scan_key=`scans/${cid}/${[...b].map(x=>x.toString(16).padStart(2,'0')).join('')}.${SCAN_TYPES[mime]===1?(mime.split('/')[1]||'bin').replace('jpeg','jpg'):'bin'}`;
      try{ await env.UMRAH_DOCS.put(scan_key,buf,{httpMetadata:{contentType:mime}}); }catch(e){ scan_key=''; } }
    return json({...upMergePassport(ai,today), scan_key});
  }

  /* photos + ID cards */
  if(path==='/umrah-ops/pro/photo'){
    const r=await env.DB.prepare(`SELECT * FROM uo_passengers WHERE id=? AND client_id=?`).bind(Number(q.get('passenger_id'))||0,cid).first();
    if(!r) return json({error:'Traveller not found'},404);
    if(!env.UMRAH_DOCS) return json({error:'File storage is not set up yet (R2 bucket UMRAH_DOCS).'},501);
    const data=J(r.data_json,{});
    if(method==='GET'){
      if(!data.photo_key) return json({error:'No photo'},404);
      const obj=await env.UMRAH_DOCS.get(data.photo_key); if(!obj) return json({error:'Photo missing'},404);
      return new Response(obj.body,{headers:{'Content-Type':obj.httpMetadata?.contentType||'image/jpeg','Cache-Control':'private, max-age=300'}});
    }
    if(method==='PUT'){
      if(!uoCan(role,'bookings')) return deny();
      const type=String(request.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
      const ext=PHOTO_TYPES[type]; if(!ext) return json({error:'Upload a JPG, PNG or WEBP photo.'},400);
      const buf=await request.arrayBuffer();
      if(!buf.byteLength||buf.byteLength>3*1024*1024) return json({error:'Photo must be under 3 MB.'},400);
      const key=`uo/${cid}/photo/${r.id}-${Date.now()}.${ext}`;
      await env.UMRAH_DOCS.put(key,buf,{httpMetadata:{contentType:type}});
      if(data.photo_key) await env.UMRAH_DOCS.delete(data.photo_key).catch(()=>{});
      await env.DB.prepare(`UPDATE uo_passengers SET data_json=json_set(data_json,'$.photo_key',?), updated_at=? WHERE id=?`).bind(key,ts,r.id).run();
      return json({ok:true});
    }
    return json({error:'Method not allowed'},405);
  }
  if(path==='/umrah-ops/pro/idcards' && method==='GET'){
    const dep=await env.DB.prepare(`SELECT * FROM uo_departures WHERE id=? AND client_id=?`).bind(Number(q.get('departure_id'))||0,cid).first();
    if(!dep) return json({error:'Departure not found'},404);
    const d={...J(dep.data_json,{}),package:dep.package,depart_date:dep.depart_date,return_date:dep.return_date,code:dep.code};
    const busId=Number(q.get('bus_id'))||0;
    const {results}=await env.DB.prepare(`SELECT p.*, b.ref, b.bus_id, b.data_json AS b_json, bu.label AS bus_label FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id JOIN uo_buses bu ON bu.id=b.bus_id WHERE p.client_id=? AND b.departure_id=? AND b.status='confirmed' AND p.status='active'${busId?' AND b.bus_id=?':''} ORDER BY b.id, p.seq`).bind(...[cid,dep.id,...(busId?[busId]:[])]).all();
    const cards=(results||[]).map(r=>{ const p=J(r.data_json,{}), b=J(r.b_json,{}); return {passenger_id:r.id, full_name:r.full_name, passport_no:r.passport_no, nationality:p.nationality||'', gender:p.gender||'', dob:p.dob||'',
      ref:r.ref, bus:r.bus_label, seat:p.seat_no||'', room:p.room||'', blood_group:p.blood_group||'', medical:p.medical_notes||'', emergency:p.emergency_contact||b.main_phone||'', group_leader:b.main_name||'', has_photo:!!p.photo_key}; });
    return json({departure:{package:d.package,depart_date:d.depart_date,return_date:d.return_date,code:d.code,makkah_hotel:d.makkah_hotel||'',madinah_hotel:d.madinah_hotel||'',ameer:d.ameer_name||'',ameer_phone:d.ameer_phone||'',guide:d.guide_name||'',guide_phone:d.guide_phone||'',hamla:d.hamla||''},
      agency:{name:agencyName(c), phone:c.business_phone||c.phone||''}, cards});
  }

  /* WhatsApp automation settings */
  if(path==='/umrah-ops/pro/wa' && method==='GET') return json({config:await waCfg(env,cid), events:Object.fromEntries(Object.entries(UP_WA_EVENTS).map(([k,v])=>[k,{label:v.label,days:v.days??null}])), connected:!!deps.waSend});
  if(path==='/umrah-ops/pro/wa' && method==='PUT'){
    if(!uoCan(role,'settings')) return deny();
    const put=await request.json().catch(()=>({}));   // PUT bodies aren't pre-read by handleUmrahOps
    const next=upWaConfig(put.config||{});
    await env.DB.prepare(`INSERT INTO uo_pro (client_id, wa_json, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET wa_json=excluded.wa_json, updated_by=excluded.updated_by, updated_at=excluded.updated_at`).bind(cid,JSON.stringify(next),by,ts).run();
    await audit(env,cid,'module',null,'wa_automation',`${next.enabled?'on':'off'}: ${Object.entries(next.events).filter(([,e])=>e.on).map(([k])=>k).join(', ')||'no events'}`,by);
    return json({config:next});
  }
  if(path==='/umrah-ops/pro/wa/test' && method==='POST'){
    if(!uoCan(role,'settings')) return deny();
    const conf=await waCfg(env,cid), ev=conf.events[body.event];
    if(!ev) return json({error:'Unknown message'},400);
    const to=upPhone(body.phone,conf.country_code); if(!to) return json({error:'Enter a valid WhatsApp number.'},400);
    const vars={name:'Test Customer',ref:'UB-000000',amount:`${cur} 1,000`,receipt:'RC-000000',balance:`${cur} 500`,visa_type:'Saudi Umrah',visa_number:'0000000000',package:'7 days',date:addDays(today,2),time:'08:00',report_time:'07:00',pickup:'Office',ameer:'Ameer',ameer_phone:'+974…',agency:agencyName(c)};
    try{ const id=await deps.waSend(env,c,cid,upWaMessage(ev,vars,to)); return json({ok:true, message_id:id}); }
    catch(e){ return json({error:e.message},502); }
  }
  if(path==='/umrah-ops/pro/wa/run' && method==='POST'){
    if(!uoCan(role,'settings')) return deny();
    return json(await upRunReminders(env,c,cid,deps.waSend,cur,today));
  }
  if(path==='/umrah-ops/pro/wa/log' && method==='GET'){
    const {results}=await env.DB.prepare(`SELECT * FROM uo_wa_log WHERE client_id=? ORDER BY id DESC LIMIT 200`).bind(cid).all();
    return json({log:results||[]});
  }

  /* alerts */
  if(path==='/umrah-ops/pro/alerts' && method==='GET'){
    const alerts=[];
    const add=(level,text,go)=>alerts.push({level,text,go});
    const soon=addDays(today,14), week=addDays(today,7), nowTs=ts, in2h=new Date(Date.now()+2*3600000).toISOString();
    const holds=await env.DB.prepare(`SELECT ref, hold_expires_at FROM uo_bookings WHERE client_id=? AND status='hold' AND hold_expires_at>? AND hold_expires_at<=?`).bind(cid,nowTs,in2h).all();
    for(const h of holds.results||[]) add('warn',`Seat hold ${h.ref} expires at ${h.hold_expires_at.slice(11,16)} UTC`,{tab:'departures'});
    const unsent=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_visas WHERE client_id=? AND visa_status='received' AND delivery_status<>'sent'`).bind(cid).first();
    if(unsent?.n) add('bad',`${unsent.n} visa(s) received but not sent to the customer`,{tab:'visas'});
    const slow=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_visas WHERE client_id=? AND visa_status IN ('submitted','awaiting') AND COALESCE(json_extract(data_json,'$.submitted_at'),created_at)<?`).bind(cid,addDays(today,-7)).first();
    if(slow?.n) add('warn',`${slow.n} visa(s) submitted over 7 days ago and still not received`,{tab:'visas'});
    const deps=((await env.DB.prepare(`SELECT * FROM uo_departures WHERE client_id=? AND status='open' AND depart_date>=? AND depart_date<=? ORDER BY depart_date`).bind(cid,today,soon).all()).results)||[];
    for(const d of deps){
      const bk=((await env.DB.prepare(`SELECT * FROM uo_bookings WHERE client_id=? AND departure_id=?`).bind(cid,d.id).all()).results||[]).map(r=>({...J(r.data_json,{}),...r}));
      const conf=bk.filter(b=>b.status==='confirmed');
      const buses=((await env.DB.prepare(`SELECT * FROM uo_buses WHERE client_id=? AND departure_id=?`).bind(cid,d.id).all()).results)||[];
      for(const bus of buses){
        const pax=conf.filter(b=>b.bus_id===bus.id).reduce((s,b)=>s+b.pax,0), seats=conf.filter(b=>b.bus_id===bus.id).reduce((s,b)=>s+b.seats,0);
        const target=uoBusTarget({...J(bus.data_json,{}),bus_type:bus.bus_type},cfg);
        if(pax<target) add('warn',`${d.depart_date} ${d.package} · ${bus.label}: ${pax}/${target} own passengers`,{tab:'departures',depId:d.id});
        const wl=bk.filter(b=>b.status==='waitlist'&&b.bus_id===bus.id);
        if(wl.length && seats<bus.allocated) add('info',`${d.depart_date} ${d.package} · ${bus.label}: ${bus.allocated-seats} seat(s) free and ${wl.length} on the waiting list`,{tab:'departures',depId:d.id});
      }
      if(d.depart_date<=week){
        const pays=conf.length?((await env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND target_type='booking' AND target_id IN (${conf.map(b=>b.id).join(',')})`).bind(cid).all()).results||[]):[];
        const unpaid=conf.filter(b=>!b.agent_id&&uoPaymentSummary(b.total,pays.filter(p=>p.target_id===b.id)).balance>0);
        if(unpaid.length) add('bad',`${d.depart_date} ${d.package}: ${unpaid.length} booking(s) with a balance, departing within 7 days`,{tab:'departures',depId:d.id});
      }
      const px=conf.length?((await env.DB.prepare(`SELECT * FROM uo_passengers WHERE client_id=? AND status='active' AND booking_id IN (${conf.map(b=>b.id).join(',')})`).bind(cid).all()).results||[]):[];
      const vs=conf.length?((await env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND booking_id IN (${conf.map(b=>b.id).join(',')}) AND visa_status NOT IN ('rejected','cancelled')`).bind(cid).all()).results||[]):[];
      const vmap=new Map(vs.map(v=>[v.passenger_id,{...J(v.data_json,{}),...v}]));
      const missing=px.map(r=>({...J(r.data_json,{}),...r})).filter(p=>uoPassengerIssues(p,vmap.get(p.id),d).some(i=>!/^Visa not received$/.test(i)));
      if(missing.length) add('warn',`${d.depart_date} ${d.package}: ${missing.length} traveller(s) with incomplete passport details`,{tab:'departures',depId:d.id});
    }
    const rf=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_refunds WHERE client_id=? AND status IN ('requested','approved')`).bind(cid).first();
    if(rf?.n) add('warn',`${rf.n} refund(s) waiting for approval or payout`,{tab:'payments'});
    if(ufOn(c)){
      try{ const od=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_invoices WHERE client_id=? AND status='issued' AND due_date<?`).bind(cid,today).first();
        if(od?.n) add('info',`${od.n} B2B invoice(s) past their due date — check balances in B2B Agents`,{tab:'agents'}); }catch(e){}
    }
    const failed=await env.DB.prepare(`SELECT COUNT(*) n FROM uo_wa_log WHERE client_id=? AND status='failed' AND at>=?`).bind(cid,addDays(today,-7)).first();
    if(failed?.n) add('bad',`${failed.n} automated WhatsApp message(s) failed this week — see Pro tools → WhatsApp`,{tab:'pro'});
    const order={bad:0,warn:1,info:2};
    return json({alerts:alerts.sort((a,b)=>order[a.level]-order[b.level])});
  }

  /* analytics */
  if(path==='/umrah-ops/pro/analytics' && method==='GET'){
    if(!uoCan(role,'view_costs')&&!uoCan(role,'departures')) return deny();
    const from=uoDay(q.get('from'))||addDays(today,-180), to=uoDay(q.get('to'))||addDays(today,90);
    const deps=((await env.DB.prepare(`SELECT * FROM uo_departures WHERE client_id=? AND depart_date>=? AND depart_date<=? AND status<>'cancelled' ORDER BY depart_date`).bind(cid,from,to).all()).results)||[];
    const ids=deps.map(d=>d.id).join(',')||'0';
    const [bk,bu,px,vs,pays]=await Promise.all([
      env.DB.prepare(`SELECT * FROM uo_bookings WHERE client_id=? AND departure_id IN (${ids})`).bind(cid).all(),
      env.DB.prepare(`SELECT * FROM uo_buses WHERE client_id=? AND departure_id IN (${ids})`).bind(cid).all(),
      env.DB.prepare(`SELECT p.booking_id, p.data_json FROM uo_passengers p WHERE p.client_id=? AND p.status='active' AND p.departure_id IN (${ids})`).bind(cid).all(),
      env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND substr(created_at,1,10)>=? AND substr(created_at,1,10)<=?`).bind(cid,addDays(from,-60),to).all(),
      env.DB.prepare(`SELECT * FROM uo_payments WHERE client_id=? AND paid_on>=? AND paid_on<=? AND reversed_at='' AND reverses_id IS NULL`).bind(cid,from,to).all(),
    ]);
    const bookings=(bk.results||[]).map(r=>({...J(r.data_json,{}),...r})), conf=bookings.filter(b=>b.status==='confirmed');
    const buses=bu.results||[];
    const occupancy=deps.map(d=>{ const b=buses.filter(x=>x.departure_id===d.id); const alloc=b.reduce((s,x)=>s+x.allocated,0); const sold=conf.filter(x=>x.departure_id===d.id).reduce((s,x)=>s+x.seats,0);
      return {date:d.depart_date,label:`${d.depart_date.slice(5)} ${d.package}`,allocated:alloc,sold,pct:alloc?Math.round(sold/alloc*100):0}; });
    const month=s=>String(s||'').slice(0,7);
    const months=[...new Set([...conf.map(b=>month(b.created_at)),...(pays.results||[]).map(p=>month(p.paid_on))])].filter(Boolean).sort();
    const monthly=months.map(m=>({month:m, sales:uoMoney(conf.filter(b=>month(b.created_at)===m).reduce((s,b)=>s+b.total,0)), collected:uoMoney((pays.results||[]).filter(p=>month(p.paid_on)===m).reduce((s,p)=>s+(p.kind==='refund'?-p.amount:p.kind==='receipt'?p.amount:0),0)), pax:conf.filter(b=>month(b.created_at)===m).reduce((s,b)=>s+b.pax,0)}));
    const byKey=(list,key,val)=>{ const m=new Map(); for(const x of list){ const k=key(x)||'—'; m.set(k,(m.get(k)||0)+val(x)); } return [...m.entries()].map(([k,v])=>({key:k,value:uoMoney(v)})).sort((a,b)=>b.value-a.value); };
    const depById=new Map(deps.map(d=>[d.id,d]));
    const packageMix=byKey(conf,b=>depById.get(b.departure_id)?.package,b=>b.pax);
    const sourceMix=byKey(conf,b=>b.source||'Not set',()=>1);
    const staff=byKey(conf,b=>b.staff||b.created_by,b=>b.total).slice(0,10);
    const agents=byKey(conf.filter(b=>b.b2b_account),b=>b.b2b_account,b=>b.total).slice(0,10);
    const groupSizes=byKey(conf,b=>b.pax>=6?'6+':String(b.pax),()=>1).sort((a,b)=>String(a.key).localeCompare(String(b.key)));
    const visas=(vs.results||[]).map(r=>({...J(r.data_json,{}),...r}));
    const turn=visas.filter(v=>v.received_at).map(v=>upDays(v.submitted_at||v.created_at,v.received_at));
    const closed=visas.filter(v=>['received','rejected'].includes(v.visa_status));
    const leadTimes=conf.map(b=>upDays(b.created_at,depById.get(b.departure_id)?.depart_date));
    const sales=uoMoney(conf.reduce((s,b)=>s+b.total,0)), collected=uoMoney((pays.results||[]).filter(p=>p.target_type==='booking'&&conf.some(b=>b.id===p.target_id)).reduce((s,p)=>s+(p.kind==='refund'?-p.amount:p.amount),0));
    const cancelled=bookings.filter(b=>b.status==='cancelled').length;
    return json({from,to,
      kpis:{departures:deps.length, bookings:conf.length, pax:conf.reduce((s,b)=>s+b.pax,0), sales, avg_booking:conf.length?uoMoney(sales/conf.length):0,
        collection_rate:sales?Math.round(collected/sales*100):0, occupancy:occupancy.length?Math.round(occupancy.reduce((s,o)=>s+o.pct,0)/occupancy.length):0,
        cancel_rate:bookings.length?Math.round(cancelled/bookings.length*100):0, visa_median_days:upMedian(turn), visa_rejection_rate:closed.length?Math.round(closed.filter(v=>v.visa_status==='rejected').length/closed.length*100):0,
        lead_time_median:upMedian(leadTimes)},
      occupancy, monthly, package_mix:packageMix, source_mix:sourceMix, staff, agents, group_sizes:groupSizes, currency:cur});
  }
  return json({error:'Not found'},404);
}
