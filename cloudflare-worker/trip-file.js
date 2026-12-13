/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   🧳 TRIP FILE — the operations side of Travel Agency → Trips (money stays in Trip Accounts).
   Only for travel-agency accounts (CLIENTS.ta_enabled = 'Yes'). Opened from a trip in the Trips tab;
   nothing here touches the Inbox.

   Per trip (trip_id = the NocoDB Trips row Id, the same id Trip Accounts uses):
     • services on one timeline — flight, hotel, transfer, excursion, visa, insurance, car, other —
       each with dates, supplier, confirmation number and a confirmation status
     • a price (sell) and cost per service → margin per trip; "agent" services count as commission
     • "Add to Trip Accounts" posts the service as a sale / cost line through the normal Trip Accounts
       route (its roles, approvals and locks), then links it here; from then on the money is read from
       Trip Accounts — supplier payment status and due date come from the supplier's account
     • vouchers (made in the browser) and a guest link: a read-only page with the itinerary and balance
     • 📎 read a ticket / hotel confirmation (photo or PDF) into services for a person to accept

   GET  /trip-file/trip?id=                 the trip, its services, suppliers, totals, guest link
   POST /trip-file/service {id?, trip_id, …} add or change a service
   POST /trip-file/service/delete {id}
   POST /trip-file/service/link {id, kind:'cost'|'sale', line_id}   after Trip Accounts made the line
   POST /trip-file/share {trip_id}          the guest link token (made once)
   POST /trip-file/share/revoke {trip_id}   the old link stops working
   POST /trip-file/read {mime, data}        AI read of a ticket / confirmation → proposed services
   GET  /trip-file/board?days=              services to confirm, starting soon, supplier payments due
   GET  /trip-file/public?t=                the guest page (no login; random token per trip)
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import {J,m2,day,todayIso,addDays,tfOn,tfRoleFor,tfCan,tfEnsureSchema,tfLoadSettings,tfLoad,tfTripSummary,tfSupplierLedger,tfSnapFromTrip,tfUpsertSnaps,tfCancelled} from './travel-accounts.js';

export const TP_TYPES=['flight','hotel','transfer','excursion','visa','insurance','car','other'];
export const TP_TYPE_LABEL={flight:'Flight',hotel:'Hotel',transfer:'Transfer',excursion:'Excursion',visa:'Visa',insurance:'Insurance',car:'Car rental',other:'Other'};
// Service type → Trip Accounts product line (TF_PRODUCTS), so the books and "profit by product" follow.
export const TP_PRODUCT={flight:'flight',hotel:'hotel',transfer:'transport',excursion:'package',visa:'visa',insurance:'insurance',car:'car',other:'other'};
export const TP_CONFIRM=['to_book','requested','confirmed','cancelled'];
const MAX_READ=4*1024*1024;

const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const text=(v,n=1500)=>String(v??'').replace(/\r/g,'').trim().slice(0,n);
const time=v=>{ const m=String(v||'').trim().match(/^(\d{1,2}):(\d{2})/); return m&&+m[1]<24&&+m[2]<60?`${m[1].padStart(2,'0')}:${m[2]}`:''; };
const nowIso=()=>new Date().toISOString();
const err=(status,message)=>Object.assign(new Error(message),{status});
const token=()=>{ const b=new Uint8Array(16); crypto.getRandomValues(b); return [...b].map(x=>x.toString(16).padStart(2,'0')).join(''); };

export const TP_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS tp_services (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'other', title TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '', start_time TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '', end_time TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', supplier_id INTEGER, ref TEXT NOT NULL DEFAULT '', confirm_status TEXT NOT NULL DEFAULT 'to_book', mode TEXT NOT NULL DEFAULT 'principal', cost REAL NOT NULL DEFAULT 0, sell REAL NOT NULL DEFAULT 0, supplier_due TEXT NOT NULL DEFAULT '', cost_line_id INTEGER, sale_line_id INTEGER, guest_visible INTEGER NOT NULL DEFAULT 1, guest_note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_tp_services_trip ON tp_services(client_id, trip_id)`,
  `CREATE TABLE IF NOT EXISTS tp_share (token TEXT PRIMARY KEY, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, trip_id))`,
];
const _ready=new WeakSet();
export async function tpEnsureSchema(env){
  if(_ready.has(env.DB)) return;
  await tfEnsureSchema(env);
  let ok=false; try{ await env.DB.prepare(`SELECT supplier_due FROM tp_services LIMIT 0`).all(); await env.DB.prepare(`SELECT token FROM tp_share LIMIT 0`).all(); ok=true; }catch(e){}
  if(!ok) await env.DB.batch(TP_SCHEMA.map(s=>env.DB.prepare(s)));
  _ready.add(env.DB);
}

/* ── pure rules ── */
// A service as sent from the form → the columns we store. `locked` keeps the money fields of a
// service already posted to Trip Accounts (those are changed there, with its approvals).
export function tpClean(b,prev=null){
  const type=TP_TYPES.includes(b.type)?b.type:'other';
  const out={type, title:clip(b.title,160)||TP_TYPE_LABEL[type], start_date:day(b.start_date), start_time:time(b.start_time),
    end_date:day(b.end_date), end_time:time(b.end_time), location:clip(b.location,160), details:text(b.details),
    ref:clip(b.ref,60), confirm_status:TP_CONFIRM.includes(b.confirm_status)?b.confirm_status:'to_book',
    mode:b.mode==='agent'?'agent':'principal', cost:Math.max(0,m2(b.cost)), sell:Math.max(0,m2(b.sell)), supplier_due:day(b.supplier_due),
    guest_visible:b.guest_visible===false||b.guest_visible===0||b.guest_visible==='0'?0:1, guest_note:text(b.guest_note,600)};
  if(out.end_date&&out.start_date&&out.end_date<out.start_date) throw err(400,'The end date is before the start date.');
  if(prev?.cost_line_id){ out.cost=m2(prev.cost); out.mode=prev.mode; out.supplier_due=prev.supplier_due; }
  if(prev?.sale_line_id){ out.sell=m2(prev.sell); out.mode=prev.mode; }
  return out;
}
// Timeline order: dated services by date and time, undated ones last (in the order they were added).
export const tpSort=(a,b)=>(a.start_date||'9999').localeCompare(b.start_date||'9999')||(a.start_time||'99').localeCompare(b.start_time||'99')||(a.id-b.id);

// Supplier payment state of one service. Posted to Trip Accounts → from the supplier's account
// (payments settle the oldest bills first there); otherwise just the due date typed here.
export function tpPayState(s,data,ledgers,today=todayIso()){
  if(!s.cost_line_id){
    if(!(m2(s.cost)>0)) return {state:'none'};
    return {state:'not_posted', due:s.supplier_due||'', overdue:!!s.supplier_due&&s.supplier_due<today};
  }
  const l=(data.lines||[]).find(x=>Number(x.id)===Number(s.cost_line_id));
  if(!l||l.status==='cancelled') return {state:'line_cancelled'};
  if(l.status==='pending') return {state:'awaiting_approval', amount:m2(l.amount)};
  const led=ledgers.get(Number(l.supplier_id)); const bill=led?.open?.find(b=>Number(b.id)===Number(l.id));
  if(!bill) return {state:'paid', amount:m2(l.amount)};
  const due=bill.due||'';
  return {state:bill.open<m2(l.amount)-0.004?'part_paid':'unpaid', amount:m2(l.amount), open:m2(bill.open), due, overdue:!!due&&due<today};
}
// Totals from the services: client total, cost, margin; agent services' margin is commission.
export function tpTotals(services){
  const act=services.filter(s=>s.confirm_status!=='cancelled');
  const sell=m2(act.reduce((a,s)=>a+m2(s.sell),0)), cost=m2(act.reduce((a,s)=>a+m2(s.cost),0));
  const commission=m2(act.filter(s=>s.mode==='agent').reduce((a,s)=>a+m2(s.sell)-m2(s.cost),0));
  const margin=m2(sell-cost);
  return {sell, cost, margin, margin_pct:sell>0?m2(margin/sell*100):0, commission,
    to_confirm:act.filter(s=>s.confirm_status!=='confirmed').length, confirmed:act.filter(s=>s.confirm_status==='confirmed').length, count:act.length};
}

/* ── AI read of a ticket / booking confirmation ── */
export const TP_READ_PROMPT=`You read travel booking documents (e-tickets, hotel confirmations, transfer or tour vouchers, visas, insurance policies).
Return JSON only: {"services":[{"type":"flight|hotel|transfer|excursion|visa|insurance|car|other","title":"","start_date":"YYYY-MM-DD","start_time":"HH:MM","end_date":"YYYY-MM-DD","end_time":"HH:MM","location":"","ref":"","supplier":"","details":"","travellers":""}]}
Rules: one entry per flight segment, hotel stay, transfer or activity. title is short: "EK 501 DXB → COK", "Rove Downtown · Deluxe room", "Airport → hotel".
ref is the confirmation / PNR / booking number. supplier is the airline, hotel or company. details: class, room type, meal plan, baggage, pickup point.
Leave a field "" when the document does not show it. Never invent dates or numbers.`;
export function tpParseRead(raw){
  const m=String(raw||'').match(/\{[\s\S]*\}/); if(!m) return [];
  const d=J(m[0],{}); const list=Array.isArray(d.services)?d.services:[];
  return list.slice(0,20).map(x=>{
    const type=TP_TYPES.includes(x?.type)?x.type:'other';
    const det=[clip(x?.details,600),x?.travellers?`Travellers: ${clip(x.travellers,300)}`:''].filter(Boolean).join('\n');
    return {type, title:clip(x?.title,160)||TP_TYPE_LABEL[type], start_date:day(x?.start_date), start_time:time(x?.start_time), end_date:day(x?.end_date),
      end_time:time(x?.end_time), location:clip(x?.location,160), ref:clip(x?.ref,60), supplier_name:clip(x?.supplier,120), details:det, confirm_status:x?.ref?'confirmed':'to_book'};
  });
}

// The quote logo is an https link or a pasted image (data URL); anything else is left out.
export const tpLogo=v=>{ const u=String(v||'').trim(); return /^https:\/\/\S{1,600}$/.test(u)||/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]{1,400000}$/.test(u)?u:''; };
/* ── the guest's view: only what the guest should see — never costs, suppliers' terms or staff notes ── */
export function tpGuestView(c,t,services,summary){
  const list=services.filter(s=>s.guest_visible&&s.confirm_status!=='cancelled').sort(tpSort).map(s=>({
    type:s.type, title:s.title, start_date:s.start_date, start_time:s.start_time, end_date:s.end_date, end_time:s.end_time,
    location:s.location, ref:s.confirm_status==='confirmed'?s.ref:'', confirmed:s.confirm_status==='confirmed', note:s.guest_note}));
  const money=summary&&summary.recorded&&!summary.cancelled?{total:summary.sales, paid:summary.received, balance:summary.balance}:null;
  return {agency:{name:c.client_name||c.business_name||'', logo:tpLogo(c.quote_logo_url), accent:/^#[0-9a-f]{6}$/i.test(String(c.quote_accent_color||''))?c.quote_accent_color:'',
      address:text(c.quote_footer_address,400)},
    trip:{name:t.name, package:t.package, depart_date:t.depart_date, return_date:t.return_date, pax:t.pax, status:t.status, ref:`T${t.trip_id}`},
    services:list, money, currency:t.currency||''};
}

/* ── routes ── */
export async function handleTripFile(request,env,deps){
  const {requireSession,getClient,json,nccLatest,readDoc}=deps;
  const url=new URL(request.url), path=url.pathname, method=request.method, qp=k=>url.searchParams.get(k);
  try{
    if(!env.DB) return json({error:'Unavailable'},503);
    if(path==='/trip-file/public' && method==='GET') return await publicView(env,deps,qp('t'));
    const sess=await requireSession(request,env); if(!sess) return json({error:'Invalid or expired session'},401);
    const cid=Number(sess.cid), c=await getClient(env,cid).catch(()=>null);
    if(!c) return json({error:'Client not found'},404);
    if(!tfOn(c)) return json({error:'Trip files are only for travel-agency accounts. Switch on Travel Agency first.'},403);
    await tpEnsureSchema(env);
    const settings=await tfLoadSettings(env,cid), role=tfRoleFor(c,sess.email,settings), by=String(sess.email||'owner').toLowerCase();
    const body=method==='POST'?await request.json().catch(()=>({})):{};
    const audit=(trip,id,action,detail)=>env.DB.prepare(`INSERT INTO tf_audit (client_id, trip_id, entity, entity_id, action, detail, by, at) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(cid,Number(trip),'service',id==null?null:Number(id),action,String(detail||'').slice(0,500),by,nowIso()).run().catch(()=>{});
    // The trip header comes from Trip Accounts' snapshot (tf_trips); the page sends the row it has open
    // when the snapshot is missing, else it is refreshed from the saved Trips copy.
    const getTrip=async(id,row)=>{
      const sel=()=>env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,Number(id)).first();
      let t=await sel(); if(t) return t;
      if(row&&Number(row.Id)===Number(id)) await tfUpsertSnaps(env,cid,[tfSnapFromTrip(row)]);
      else if(nccLatest){ try{ const tb=J(c.ta_table_ids,{}).bookings; const copy=tb?await nccLatest(env,cid,`api/v2/tables/${tb}/records?`):null; await tfUpsertSnaps(env,cid,(J(copy?.text,{}).list||[]).map(tfSnapFromTrip)); }catch(e){} }
      t=await sel(); if(!t) throw err(404,'Trip not found — open it once in Trips, then try again.'); return t;
    };
    const supplierId=async b=>{
      if(Number(b.supplier_id)>0){ const s=await env.DB.prepare(`SELECT id FROM tf_suppliers WHERE client_id=? AND id=?`).bind(cid,Number(b.supplier_id)).first(); if(!s) throw err(400,'Supplier not found.'); return s.id; }
      const name=clip(b.supplier_name,120); if(!name) return null;
      await env.DB.prepare(`INSERT OR IGNORE INTO tf_suppliers (client_id, name, type, created_at) VALUES (?,?,?,?)`).bind(cid,name,TP_PRODUCT[b.type]||'other',nowIso()).run();
      return (await env.DB.prepare(`SELECT id FROM tf_suppliers WHERE client_id=? AND name=?`).bind(cid,name).first()).id;
    };
    const services=async tripId=>((await env.DB.prepare(`SELECT s.*, f.name AS supplier_name, f.phone AS supplier_phone FROM tp_services s LEFT JOIN tf_suppliers f ON f.client_id=s.client_id AND f.id=s.supplier_id WHERE s.client_id=? AND s.trip_id=? AND s.status='active'`).bind(cid,Number(tripId)).all()).results||[]).sort(tpSort);
    const ledgersOf=data=>new Map((data.suppliers||[]).map(s=>[Number(s.id),tfSupplierLedger(s,data)]));
    const shareOf=async tripId=>(await env.DB.prepare(`SELECT token FROM tp_share WHERE client_id=? AND trip_id=?`).bind(cid,Number(tripId)).first())?.token||'';

    if(path==='/trip-file/trip' && method==='GET'){
      const t=await getTrip(qp('id')); const list=await services(t.trip_id);
      const data=await tfLoad(env,cid), ledgers=ledgersOf(data), today=todayIso();
      const acc=tfTripSummary(t,data.lines,data.money,settings);
      return json({trip:t, role, can:{post_cost:tfCan(role,'costs'), post_sale:tfCan(role,'sale_lines')}, currency:t.currency||'',
        services:list.map(s=>({...s, guest_visible:!!s.guest_visible, pay:tpPayState(s,data,ledgers,today)})),
        totals:tpTotals(list), accounts:{recorded:acc.recorded, sales:acc.sales, costs:acc.costs, profit:acc.profit, margin_pct:acc.margin_pct, received:acc.received, balance:acc.balance},
        suppliers:(data.suppliers||[]).filter(s=>s.active!==0).map(s=>({id:s.id, name:s.name, type:s.type, phone:s.phone})).sort((a,b)=>a.name.localeCompare(b.name)),
        share:await shareOf(t.trip_id), types:TP_TYPES});
    }

    if(path==='/trip-file/service' && method==='POST'){
      const id=Number(body.id)||0;
      const prev=id?await env.DB.prepare(`SELECT * FROM tp_services WHERE client_id=? AND id=? AND status='active'`).bind(cid,id).first():null;
      if(id&&!prev) return json({error:'Service not found.'},404);
      const t=await getTrip(prev?prev.trip_id:body.trip_id, body.trip_row);
      if(t.closed_at&&!prev) return json({error:'This trip is closed in Trip Accounts. A manager can reopen it.'},409);
      const s=tpClean(body,prev);
      const sid=prev?.cost_line_id?prev.supplier_id:await supplierId({...body,type:s.type});
      const at=nowIso();
      const cols=['type','title','start_date','start_time','end_date','end_time','location','details','ref','confirm_status','mode','cost','sell','supplier_due','guest_visible','guest_note'];
      let sidOut=id;
      if(prev){
        await env.DB.prepare(`UPDATE tp_services SET ${cols.map(k=>k+'=?').join(', ')}, supplier_id=?, updated_by=?, updated_at=? WHERE client_id=? AND id=?`).bind(...cols.map(k=>s[k]),sid,by,at,cid,id).run();
        const changed=prev.confirm_status!==s.confirm_status?` — ${prev.confirm_status} → ${s.confirm_status}`:'';
        await audit(t.trip_id,id,'service_edit',`${s.title}${changed}`);
      }else{
        const r=await env.DB.prepare(`INSERT INTO tp_services (client_id, trip_id, ${cols.join(', ')}, supplier_id, created_by, created_at, updated_by, updated_at) VALUES (?,?,${cols.map(()=>'?').join(',')},?,?,?,?,?)`)
          .bind(cid,t.trip_id,...cols.map(k=>s[k]),sid,by,at,by,at).run();
        sidOut=Number(r.meta.last_row_id); await audit(t.trip_id,sidOut,'service_add',`${TP_TYPE_LABEL[s.type]}: ${s.title}`);
      }
      const row=(await services(t.trip_id)).find(x=>Number(x.id)===sidOut);
      return json({ok:true, id:sidOut, service:row, locked:{cost:!!prev?.cost_line_id, sell:!!prev?.sale_line_id}});
    }

    if(path==='/trip-file/service/delete' && method==='POST'){
      const s=await env.DB.prepare(`SELECT * FROM tp_services WHERE client_id=? AND id=? AND status='active'`).bind(cid,Number(body.id)).first();
      if(!s) return json({error:'Service not found.'},404);
      await env.DB.prepare(`UPDATE tp_services SET status='deleted', updated_by=?, updated_at=? WHERE client_id=? AND id=?`).bind(by,nowIso(),cid,s.id).run();
      await audit(s.trip_id,s.id,'service_delete',s.title);
      const posted=s.cost_line_id||s.sale_line_id;
      return json({ok:true, message:posted?'Removed from the trip file. Its lines in Trip Accounts stay — cancel them there if they are no longer due.':''});
    }

    if(path==='/trip-file/service/link' && method==='POST'){
      const kind=body.kind==='sale'?'sale':'cost';
      const s=await env.DB.prepare(`SELECT * FROM tp_services WHERE client_id=? AND id=? AND status='active'`).bind(cid,Number(body.id)).first();
      if(!s) return json({error:'Service not found.'},404);
      const l=await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=? AND id=?`).bind(cid,Number(body.line_id)).first();
      if(!l||Number(l.trip_id)!==Number(s.trip_id)||l.kind!==kind||!['active','pending'].includes(l.status)) return json({error:'That Trip Accounts line does not belong to this service\'s trip.'},400);
      const col=kind==='cost'?'cost_line_id':'sale_line_id';
      if(s[col]&&Number(s[col])!==Number(l.id)) return json({error:'This service is already in Trip Accounts.'},409);
      const extra=kind==='cost'?{cost:m2(l.amount), supplier_id:l.supplier_id, supplier_due:day(l.due_date)||s.supplier_due}:{sell:m2(l.amount)};
      await env.DB.prepare(`UPDATE tp_services SET ${col}=?, ${Object.keys(extra).map(k=>k+'=?').join(', ')}, updated_by=?, updated_at=? WHERE client_id=? AND id=?`).bind(l.id,...Object.values(extra),by,nowIso(),cid,s.id).run();
      await audit(s.trip_id,s.id,'service_posted',`${s.title} → Trip Accounts ${kind} line #${l.id}`);
      return json({ok:true});
    }

    if(path==='/trip-file/share' && method==='POST'){
      const t=await getTrip(body.trip_id, body.trip_row);
      let tok=await shareOf(t.trip_id);
      if(!tok){ await env.DB.prepare(`INSERT OR IGNORE INTO tp_share (token, client_id, trip_id, created_by, created_at) VALUES (?,?,?,?,?)`).bind(token(),cid,t.trip_id,by,nowIso()).run(); tok=await shareOf(t.trip_id); await audit(t.trip_id,null,'guest_link','Guest link created'); }
      return json({ok:true, token:tok});
    }
    if(path==='/trip-file/share/revoke' && method==='POST'){
      await env.DB.prepare(`DELETE FROM tp_share WHERE client_id=? AND trip_id=?`).bind(cid,Number(body.trip_id)).run();
      await audit(body.trip_id,null,'guest_link','Guest link turned off');
      return json({ok:true});
    }

    if(path==='/trip-file/read' && method==='POST'){
      if(!readDoc) return json({error:'AI reading is not set up on the server.'},501);
      const mime=String(body.mime||'').toLowerCase();
      if(!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) return json({error:'Send a photo (JPG / PNG) or a PDF.'},400);
      const data=String(body.data||'').replace(/^data:[^,]*,/,'');
      if(!data) return json({error:'The file is empty.'},400);
      if(data.length*0.75>MAX_READ) return json({error:'The file is over 4 MB — send a smaller photo or PDF.'},413);
      const raw=await readDoc(env,mime,data,TP_READ_PROMPT);
      const list=tpParseRead(raw);
      return json({ok:true, services:list, message:list.length?'':'Nothing to fill in was found in this file.'});
    }

    if(path==='/trip-file/board' && method==='GET'){
      const days=Math.min(60,Math.max(1,Number(qp('days'))||7)), today=todayIso(), until=addDays(today,days);
      const rows=((await env.DB.prepare(`SELECT s.*, f.name AS supplier_name FROM tp_services s LEFT JOIN tf_suppliers f ON f.client_id=s.client_id AND f.id=s.supplier_id WHERE s.client_id=? AND s.status='active'`).bind(cid).all()).results)||[];
      const data=await tfLoad(env,cid), ledgers=ledgersOf(data);
      const trips=new Map(data.trips.map(t=>[Number(t.trip_id),t]));
      const live=rows.filter(s=>{ const t=trips.get(Number(s.trip_id)); return t&&!tfCancelled(t)&&!t.closed_at&&String(t.status)!=='completed'&&s.confirm_status!=='cancelled'; });
      const item=s=>{ const t=trips.get(Number(s.trip_id)); return {id:s.id, trip_id:s.trip_id, guest:t.name, package:t.package, type:s.type, title:s.title, start_date:s.start_date, start_time:s.start_time, supplier:s.supplier_name||'', confirm_status:s.confirm_status}; };
      const to_confirm=live.filter(s=>s.confirm_status!=='confirmed').sort(tpSort).map(item);
      const starting=live.filter(s=>s.start_date&&s.start_date>=today&&s.start_date<=until).sort(tpSort).map(item);
      const payments=live.map(s=>({s, p:tpPayState(s,data,ledgers,today)})).filter(x=>['unpaid','part_paid','not_posted'].includes(x.p.state)&&x.p.due&&x.p.due<=until)
        .sort((a,b)=>a.p.due.localeCompare(b.p.due)).map(x=>({...item(x.s), pay:x.p, amount:x.p.open??m2(x.s.cost)}));
      return json({days, today, to_confirm, starting, payments});
    }

    return json({error:'Not found'},404);
  }catch(e){
    return json({error:e.message||'Something went wrong.'},e.status||500);
  }
}

async function publicView(env,deps,raw){
  const {json,getClient}=deps;
  await tpEnsureSchema(env);
  const t=String(raw||'').replace(/[^0-9a-f]/g,'').slice(0,32);
  const share=t.length===32?await env.DB.prepare(`SELECT * FROM tp_share WHERE token=?`).bind(t).first():null;
  if(!share) return json({error:'This link is not valid.'},404);
  const cid=Number(share.client_id);
  const c=await getClient(env,cid).catch(()=>null);
  if(!c||!tfOn(c)) return json({error:'This link is not valid.'},404);
  const trip=await env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,share.trip_id).first();
  if(!trip) return json({error:'This link is not valid.'},404);
  const list=((await env.DB.prepare(`SELECT s.*, f.name AS supplier_name FROM tp_services s LEFT JOIN tf_suppliers f ON f.client_id=s.client_id AND f.id=s.supplier_id WHERE s.client_id=? AND s.trip_id=? AND s.status='active'`).bind(cid,share.trip_id).all()).results)||[];
  const settings=await tfLoadSettings(env,cid);
  const lines=((await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=? AND trip_id=?`).bind(cid,share.trip_id).all()).results)||[];
  const money=((await env.DB.prepare(`SELECT * FROM tf_money WHERE client_id=? AND trip_id=?`).bind(cid,share.trip_id).all()).results)||[];
  return json(tpGuestView(c,trip,list,tfTripSummary(trip,lines,money,settings)));
}
