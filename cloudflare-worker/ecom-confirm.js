// ✅ Confirmed orders (Ecom → Orders, and "Confirm order" on a lead).
//
// Staff confirm an order by hand — a phone / DM / walk-in sale, a lead who said yes, or a predicted
// order (a chat draft or an order link the bot sent). One confirmation:
//   1. saves the order (a predicted order for the same customer becomes this order, no second row),
//   2. links it to the customer's lead (by lead id, else phone) — deal value + close date,
//   3. reports a Purchase with the order's value to Meta (Conversions API),
//   4. sends the review request on WhatsApp, now or after a delay.
// ecom_order_confirms (D1, migrations/0155) holds one row per confirmed order: what was reported and
// what is still due. That row is also the guard — confirming twice never reports or asks twice.
//
// Routes (all need the dashboard session; the client comes from the session, never the request):
//   POST /ecom/orders/confirm      GET /ecom/orders/predicted      GET /ecom/orders/lead-search?q=
import {onceForKey} from './isolate-once.js';

export const OC_STATUSES=['pending','received','processing','shipped','delivered'];
export const OC_MAX_REVIEW_DELAY_HOURS=24*60;
const DAY=24*3600*1000;
// A Purchase already sent for this lead within this time (e.g. the lead was marked Won just before
// its order was entered) is this same sale; an older one was an earlier sale.
export const OC_SAME_SALE_MS=7*DAY;
const LEADS_WHERE_STAGES=['interested','cart','chat_order','baby_quality_select','baby_customize','baby_print_theme','baby_addons','baby_order_details','baby_order_confirm'];
const CLOSED_STAGE=/^(?:won|closed_won|converted|lost|closed_lost|opt out|closed)$/i;

const ensured=new WeakMap();
export function ocEnsureSchema(env){
  return onceForKey(ensured, env.DB, async()=>{
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ecom_order_confirms (client_id INTEGER NOT NULL, order_row_id INTEGER NOT NULL, order_no TEXT NOT NULL DEFAULT '', lead_id INTEGER, phone TEXT NOT NULL DEFAULT '', customer_name TEXT NOT NULL DEFAULT '', value REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT '', confirmed_by TEXT NOT NULL DEFAULT '', confirmed_at TEXT NOT NULL, meta_status TEXT NOT NULL DEFAULT '', meta_detail TEXT NOT NULL DEFAULT '', meta_at TEXT, review_status TEXT NOT NULL DEFAULT '', review_detail TEXT NOT NULL DEFAULT '', review_due_at TEXT, review_at TEXT, PRIMARY KEY (client_id, order_row_id))`).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_ecom_order_confirms_due ON ecom_order_confirms(review_status, review_due_at)`).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_ecom_order_confirms_lead ON ecom_order_confirms(client_id, lead_id)`).run();
    return true;
  });
}

const now=()=>new Date().toISOString();
const str=(v, max)=>String(v??'').trim().slice(0, max);

/* ── Predicted orders ─────────────────────────────────────────────────────────────────────────── */
// Order rows that aren't orders yet: a chat draft, or the row logged when the bot sent an order link.
export function ocIsPredictedRow(deps, o){
  const st=String(o?.status||'').trim().toLowerCase();
  return st==='draft' || st==='collecting' || (st==='pending' && !deps.isConversion(o));
}
function rowTime(o){ return Date.parse(o?.CreatedAt||'')||Date.parse(o?.order_date||'')||0; }
// orders = this client's order rows, leads = its open hot / interested / ordering leads.
// → {orders:[…], leads:[…]}: one predicted row per customer (latest), nothing for a customer whose
// real order came after it, and leads only when they have neither a predicted nor a real order.
export function ocPredicted(deps, orders, leads){
  const placed=new Map(), byPhone=new Map(), loose=[];
  for(const o of orders||[]){
    const k=deps.phoneKey(o?.customer_phone);
    if(k && deps.isConversion(o)) placed.set(k, Math.max(placed.get(k)||0, rowTime(o)||1));
  }
  for(const o of orders||[]){
    if(!ocIsPredictedRow(deps, o)) continue;
    const k=deps.phoneKey(o.customer_phone);
    if(!k){ loose.push(o); continue; }
    if(placed.has(k) && placed.get(k)>=rowTime(o)) continue;
    const cur=byPhone.get(k);
    if(!cur || rowTime(o)>rowTime(cur) || (rowTime(o)===rowTime(cur) && Number(o.Id)>Number(cur.Id))) byPhone.set(k, o);
  }
  const rows=[...byPhone.values(), ...loose].sort((a,b)=>rowTime(b)-rowTime(a)||Number(b.Id)-Number(a.Id));
  const leadByPhone=new Map();
  for(const l of leads||[]){ const k=deps.phoneKey(l.Phone); if(k && !leadByPhone.has(k)) leadByPhone.set(k, l); }
  const outOrders=rows.slice(0, 100).map(o=>({
    order_row_id:Number(o.Id), order_id:String(o.order_id||o.Id), name:String(o.customer_name||''), phone:String(o.customer_phone||''),
    items:String(o.items||''), total:Number(o.total)||0, currency:String(o.currency||''), at:String(o.CreatedAt||o.order_date||''),
    lead_id:leadByPhone.get(deps.phoneKey(o.customer_phone))?.Id||null,
    reason:String(o.status||'').toLowerCase()==='pending'?'Order link sent':'Started ordering in chat',
  }));
  const seen=new Set();
  const outLeads=[];
  for(const l of leads||[]){
    const k=deps.phoneKey(l.Phone);
    if(!k || seen.has(k) || placed.has(k) || byPhone.has(k) || l.OptOut==='Yes' || CLOSED_STAGE.test(String(l.Stage||''))) continue;
    seen.add(k);
    const stage=String(l.Stage||'').toLowerCase(), hot=String(l.Score||'')==='Hot';
    const reason=stage==='cart'?'At checkout':/^(chat_order|baby_)/.test(stage)?'Started ordering in chat':hot?'Hot lead':'Interested';
    outLeads.push({lead_id:Number(l.Id), name:String(l.Name||''), phone:String(l.Phone||''), stage:String(l.Stage||''), score:String(l.Score||''),
      total:Number(String(l.DealValue??'').replace(/[^0-9.]/g,''))||0, currency:String(l.DealCurrency||''), at:String(l.LastMsgAt||l.Date||''), reason,
      rank:reason==='Started ordering in chat'?0:reason==='At checkout'?1:hot?2:3});
  }
  outLeads.sort((a,b)=>a.rank-b.rank||(Date.parse(b.at)||0)-(Date.parse(a.at)||0));
  return {orders:outOrders, leads:outLeads.slice(0, 100).map(({rank, ...l})=>l)};
}

/* ── Leads ────────────────────────────────────────────────────────────────────────────────────── */
async function readLeads(env, deps, where, {limit=200, sort='-LastMsgAt'}={}){
  const sets=['Id,ClientId,Name,Phone,Stage,Score,Owner,SharedWith,LastMsgAt,Date,DealValue,DealCurrency,OptOut','Id,ClientId,Name,Phone,Stage,Score,Owner,LastMsgAt,Date,OptOut'];
  // A base without one of the optional columns refuses the whole read — ask for fewer.
  for(const [fields, s] of [[sets[0],sort],[sets[1],sort],[sets[1],'']]){
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(where)}${s?`&sort=${s}`:''}&limit=${limit}&fields=${fields}`);
    if(r.ok) return (await r.json().catch(()=>({})))?.list||[];
  }
  return null;
}
async function leadById(env, deps, cid, id){
  const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${Number(id)}`);
  const l=r.ok?await r.json().catch(()=>null):null;
  return l?.Id && String(l.ClientId)===String(cid) ? l : null;
}
async function leadByPhone(env, deps, cid, phone){
  const key=deps.phoneKey(phone);
  if(key.length<7) return null;
  const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(`(ClientId,eq,${Number(cid)})~and(Phone,like,%${key})`)}&fields=Id,Phone&limit=10`);
  const hit=(r.ok?(await r.json().catch(()=>({})))?.list||[]:[]).find(l=>deps.phoneKey(l.Phone)===key);
  return hit?leadById(env, deps, cid, hit.Id):null;
}
// The lead side of a confirmed order. A lead still partway through ordering in chat is taken out of
// that step, so the bot doesn't go on to place the same order again.
export function ocLeadPatch(deps, lead, {total, currency}, at=now()){
  const patch={};
  if(!lead.ClosedAt) patch.ClosedAt=at;
  if(total>0 && !(Number(String(lead.DealValue??'').replace(/[^0-9.]/g,''))>0)){ patch.DealValue=total; if(currency) patch.DealCurrency=currency; }
  if(deps.orderingStages.has(String(lead.Stage||''))){ patch.Stage='new'; patch.OrderCollect=''; }
  return patch;
}
async function updateLead(env, deps, cid, lead, order, markWon){
  const patch=ocLeadPatch(deps, lead, order);
  if(Object.keys(patch).length){
    await deps.ensureLeadsColumns(env, ['ClosedAt','DealValue','DealCurrency']).catch(()=>{});
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:{Id:Number(lead.Id), ...patch}});
    if(!r.ok) return false;
    await deps.leadChanged(env, cid, lead.Id, patch).catch(()=>{});
  }
  return markWon ? (await deps.markWon(env, cid, {...lead, ...patch}))==='won' : true;
}

/* ── Meta ─────────────────────────────────────────────────────────────────────────────────────── */
// Was this sale already reported (the lead marked Won, or its "Order placed" label)? Meta gets one
// Purchase per lead from those; a repeat customer's next order must still count.
async function purchaseAlreadyCounted(env, cid, leadId, orderRowId){
  const prev=await env.DB.prepare(`SELECT sent_at FROM meta_capi_events WHERE client_id=? AND lead_id=? AND event='purchase' ORDER BY sent_at DESC LIMIT 1`)
    .bind(Number(cid), Number(leadId)).first().catch(()=>null);
  const at=Date.parse(prev?.sent_at||'');
  if(!at || Date.now()-at>OC_SAME_SALE_MS) return false;
  const other=await env.DB.prepare(`SELECT 1 x FROM ecom_order_confirms WHERE client_id=? AND lead_id=? AND order_row_id<>? AND meta_status='sent' AND meta_at>=? LIMIT 1`)
    .bind(Number(cid), Number(leadId), Number(orderRowId), new Date(at-60e3).toISOString()).first().catch(()=>null);
  return !other;
}
async function reportPurchase(env, deps, c, lead, order){
  if(!c.meta_pixel_id||!c.meta_capi_token) return {status:'not_connected', detail:'Meta Conversions API is not connected (Settings → Integrations → Meta Ads)'};
  if(lead?.Id && await purchaseAlreadyCounted(env, c.Id, lead.Id, order.Id)) return {status:'already_sent', detail:'This lead’s purchase was already reported to Meta'};
  const who=lead?{...lead, Phone:lead.Phone&&!/^ig:/i.test(lead.Phone)?lead.Phone:deps.intlPhone(order.customer_phone, c), Email:lead.Email||order.customer_email||''}
    :{Phone:deps.intlPhone(order.customer_phone, c), Email:order.customer_email||''};
  const r=await deps.sendCapi(env, c, 'purchase', who, {value:Number(order.total)||0, currency:order.currency||'', eventId:`order_${c.Id}_${order.Id}`, repeat:true})
    .catch(e=>({ok:false, error:String(e?.message||e)}));
  if(r.off) return {status:'off', detail:'“Won” is switched off under Meta Ads → Report to Meta'};
  if(r.ok) return {status:'sent', detail:''};
  return {status:'failed', detail:str(r.data?.error?.message||r.error||'Meta refused the event', 300)};
}

/* ── Review request ───────────────────────────────────────────────────────────────────────────── */
async function sendReview(env, deps, c, row){
  if(!c.review_link) return {status:'failed', detail:'No review link is set (Ecommerce → Settings)'};
  const lead=row.lead_id?await leadById(env, deps, c.Id, row.lead_id):null;
  if(lead?.OptOut==='Yes') return {status:'skipped', detail:'The customer opted out of messages'};
  if(lead){
    const asked=await env.DB.prepare(`SELECT requested_at FROM review_requests WHERE lead_id=? AND requested_at IS NOT NULL`).bind(Number(lead.Id)).first().catch(()=>null);
    if(asked) return {status:'skipped', detail:'This customer was already asked for a review'};
  }
  const link=lead?await deps.reviewLink(env, lead.Id):c.review_link;
  const convId=lead?deps.convId(lead):null;
  const win=lead?await deps.windowOpen(env, lead.Id):{open:false, last_in_at:''};
  const template=deps.reviewTemplate(c);
  // Inside WhatsApp's 24-hour window: the Reviews message, as free text. Outside it only an
  // approved template is delivered. Unknown (no message history kept): the template when there is
  // one, else the text, as the Reviews module has always done.
  const text=convId && c.chatwoot_base && (win.open || (!win.last_in_at && !template));
  let res;
  if(text){
    try{ await deps.sendText(env, c, convId, {...lead, Name:lead.Name||row.customer_name}, link); res={status:'sent', detail:'WhatsApp message'}; }
    catch(e){ res={status:'failed', detail:str(e?.message||e, 300)}; }
  }else if(template){
    const t=await deps.sendTemplate(env, c, template, {customer_name:row.customer_name||lead?.Name||'', order_id:row.order_no, customer_phone:row.phone}, link);
    res=t.status==='sent'?{status:'sent', detail:'WhatsApp template'}:{status:'failed', detail:str(t.detail||'WhatsApp refused the template', 300)};
  }else res={status:'failed', detail:!convId
    ?'No WhatsApp chat with this customer — choose a Review Request template in Ecommerce → Settings to reach them'
    :'The customer last wrote over 24 hours ago — choose a Review Request template in Ecommerce → Settings to reach them'};
  if(res.status==='sent' && lead) await env.DB.prepare(`INSERT INTO review_requests (lead_id, client_id, requested_at) VALUES (?,?,?) ON CONFLICT(lead_id) DO UPDATE SET requested_at=excluded.requested_at`)
    .bind(Number(lead.Id), Number(c.Id), now()).run().catch(()=>{});
  return res;
}
// Claims the row first, so two overlapping runs can't both send.
async function runReview(env, deps, c, orderRowId){
  const claim=await env.DB.prepare(`UPDATE ecom_order_confirms SET review_status='sending' WHERE client_id=? AND order_row_id=? AND review_status='pending'`).bind(Number(c.Id), Number(orderRowId)).run();
  if(!claim?.meta?.changes) return null;
  const row=await env.DB.prepare(`SELECT * FROM ecom_order_confirms WHERE client_id=? AND order_row_id=?`).bind(Number(c.Id), Number(orderRowId)).first();
  const res=await sendReview(env, deps, c, row).catch(e=>({status:'failed', detail:str(e?.message||e, 300)}));
  await env.DB.prepare(`UPDATE ecom_order_confirms SET review_status=?, review_detail=?, review_at=? WHERE client_id=? AND order_row_id=?`)
    .bind(res.status, res.detail||'', now(), Number(c.Id), Number(orderRowId)).run();
  return res;
}
// Cron (every 15 min): review requests that have come due. An order cancelled or deleted meanwhile
// is never asked for a review.
export async function ocSweepReviews(env, deps){
  if(!env.DB) return 0;
  await ocEnsureSchema(env);
  const {results}=await env.DB.prepare(`SELECT client_id, order_row_id FROM ecom_order_confirms WHERE review_status='pending' AND review_due_at<=? ORDER BY review_due_at LIMIT 40`).bind(now()).all();
  let sent=0;
  for(const r of results||[]){
    try{
      const c=await deps.getClient(env, r.client_id);
      if(!c) continue;
      const got=await deps.getOrder(env, r.client_id, r.order_row_id);
      if(got.error) continue; // the orders table didn't answer — next run
      if(!got.order || ['cancelled','canceled','refunded','failed','draft'].includes(String(got.order.status||'').toLowerCase())){
        await env.DB.prepare(`UPDATE ecom_order_confirms SET review_status='skipped', review_detail=?, review_at=? WHERE client_id=? AND order_row_id=? AND review_status='pending'`)
          .bind('The order was cancelled or deleted', now(), r.client_id, r.order_row_id).run();
        continue;
      }
      if((await runReview(env, deps, c, r.order_row_id))?.status==='sent') sent++;
    }catch(e){ console.error('[ecom-confirm] review', r.client_id, r.order_row_id, e?.message||e); }
  }
  return sent;
}
// Leads whose review is this module's to send (waiting, or staff chose not to ask) — the Reviews
// module's own sweep leaves them alone.
export async function ocReviewHeldLeads(env, clientId){
  try{
    await ocEnsureSchema(env);
    const {results}=await env.DB.prepare(`SELECT DISTINCT lead_id FROM ecom_order_confirms WHERE client_id=? AND lead_id IS NOT NULL AND review_status IN ('pending','sending','off')`).bind(Number(clientId)).all();
    return (results||[]).map(r=>Number(r.lead_id));
  }catch(e){ return []; }
}

/* ── Routes ───────────────────────────────────────────────────────────────────────────────────── */
async function setup(env, deps, c){
  const cfg=await env.DB.prepare(`SELECT delay_hours FROM review_config WHERE client_id=?`).bind(Number(c.Id)).first().catch(()=>null);
  return {meta:!!(c.meta_pixel_id&&c.meta_capi_token), review_link:!!c.review_link, review_template:!!deps.reviewTemplate(c), review_delay_hours:Number(cfg?.delay_hours)||72};
}
const publicRow=r=>({order_row_id:Number(r.order_row_id), lead_id:r.lead_id||null, confirmed_at:r.confirmed_at,
  meta:{status:r.meta_status, detail:r.meta_detail}, review:{status:r.review_status, detail:r.review_detail, due_at:r.review_due_at||null}});

async function handlePredicted(env, deps, {c, email}){
  const cid=Number(c.Id), me=String(email||'').trim().toLowerCase();
  const {results}=await env.DB.prepare(`SELECT * FROM ecom_order_confirms WHERE client_id=? ORDER BY confirmed_at DESC LIMIT 500`).bind(cid).all();
  const orders=await deps.readOrders(env, cid);
  const want=['(Score,eq,Hot)', ...LEADS_WHERE_STAGES.map(s=>`(Stage,eq,${s})`)].join('~or');
  const leads=await readLeads(env, deps, `(ClientId,eq,${cid})~and(${want})`);
  const p=ocPredicted(deps, orders||[], leads||[]);
  // Staff without full lead access see their own, shared and unassigned leads.
  let confirms=results||[], ordersError=false;
  if(!deps.fullAccess(c, me)){
    // …and only the orders they may see (assigned to them, or their own customer's).
    const mine=await deps.visibleOrders(env, c, me, orders||[]);
    ordersError=!mine;
    const ids=new Set((mine||[]).map(o=>Number(o.Id)));
    p.orders=p.orders.filter(o=>ids.has(o.order_row_id));
    confirms=confirms.filter(r=>ids.has(Number(r.order_row_id)));
    const byId=new Map((leads||[]).map(l=>[Number(l.Id), l]));
    p.leads=p.leads.filter(l=>deps.canSeeLead(byId.get(l.lead_id), me));
  }
  return deps.json({ok:true, ...p, confirms:confirms.map(publicRow), setup:await setup(env, deps, c),
    ...(orders&&leads&&!ordersError?{}:{error:'Some predicted orders could not be read — try again in a minute'})});
}
async function handleLeadSearch(env, deps, {c, email}, url){
  const q=str(url.searchParams.get('q'), 60).replace(/[(),~%]/g,'').trim();
  const digits=q.replace(/\D/g,'');
  if(q.length<2) return deps.json({ok:true, leads:[]});
  const by=digits.length>=4 && /^[+\d\s-]+$/.test(q) ? `(Phone,like,%${digits.slice(-10)}%)` : `(Name,like,%${q}%)`;
  const list=await readLeads(env, deps, `(ClientId,eq,${Number(c.Id)})~and${by}`, {limit:30});
  if(!list) return deps.json({error:'Could not search leads — try again'}, 502);
  const me=String(email||'').trim().toLowerCase(), full=deps.fullAccess(c, me);
  return deps.json({ok:true, leads:list.filter(l=>full||deps.canSeeLead(l, me)).slice(0, 8).map(l=>({lead_id:Number(l.Id), name:String(l.Name||''), phone:String(l.Phone||''), stage:String(l.Stage||''),
    total:Number(String(l.DealValue??'').replace(/[^0-9.]/g,''))||0, currency:String(l.DealCurrency||'')}))});
}

// {Id?, lead_id?, customer_name, customer_phone*, customer_email, items, total, currency, status,
//  payment_method, delivery_address, notes, order_id, order_date, assigned_to?, tracking…,
//  report_meta, review?:{send, delay_hours}, mark_won, allow_duplicate}
async function handleConfirm(request, env, deps, {c, email}){
  const b=await request.json().catch(()=>({}));
  const cid=Number(c.Id);
  const digits=String(b.customer_phone||'').replace(/\D/g,'');
  if(digits.length<7) return deps.json({error:'A valid customer phone number is required'}, 400);
  const total=Number(b.total);
  if(!Number.isFinite(total) || total<0) return deps.json({error:'Total must be a number'}, 400);
  const status=String(b.status||'received').toLowerCase();
  if(!OC_STATUSES.includes(status)) return deps.json({error:`A confirmed order can’t be “${status}”`}, 400);
  const delay=Number(b.review?.delay_hours??0);
  if(b.review?.send && !(delay>=0 && delay<=OC_MAX_REVIEW_DELAY_HOURS)) return deps.json({error:'Review delay must be between 0 and 60 days'}, 400);

  let lead=null;
  if(b.lead_id){ lead=await leadById(env, deps, cid, b.lead_id); if(!lead) return deps.json({error:'Lead not found'}, 404); }
  else lead=await leadByPhone(env, deps, cid, b.customer_phone);

  // Which row: the one given, else this customer's latest predicted order (last 7 days).
  let existing=null;
  if(b.Id){
    const got=await deps.getOrder(env, cid, b.Id);
    if(got.error) return deps.json({error:'Could not read that order — try again'}, 502);
    if(!got.order) return deps.json({error:'Order not found'}, 404);
    existing=got.order;
  }else{
    const recent=await deps.recentOrders(env, cid, b.customer_phone);
    if(b.allow_duplicate!==true){
      const dup=deps.findDuplicate(recent.filter(o=>!ocIsPredictedRow(deps, o)), {customer_phone:b.customer_phone});
      if(dup) return deps.json({error:'duplicate', message:`This phone number already has an open order (#${dup.order_id||dup.Id}, ${dup.status}) from the last 24 hours.`,
        duplicate_of:{Id:dup.Id, order_id:dup.order_id, status:dup.status}}, 409);
    }
    existing=recent.find(o=>ocIsPredictedRow(deps, o) && Date.now()-(rowTime(o)||Date.now())<7*DAY)||null;
  }

  const fields={customer_name:str(b.customer_name, 200), customer_phone:String(b.customer_phone).replace(/[^0-9+]/g,''), customer_email:str(b.customer_email, 200),
    items:str(b.items, 2000), total, currency:str(b.currency||c.deal_currency||'INR', 10).toUpperCase(), status, delivery_address:str(b.delivery_address, 1000),
    notes:deps.cleanNotes(str(b.notes, 4000)), order_date:/^\d{4}-\d{2}-\d{2}$/.test(b.order_date||'')?b.order_date:now().slice(0, 10)};
  for(const k of ['payment_method','tracking_number','invoice_no','tracking_url']) if(b[k]!==undefined) fields[k]=str(b[k], 500);
  if(b.assigned_to!==undefined) fields.assigned_to=b.assigned_to;
  // A predicted order picked up by phone keeps what the chat already collected and staff left blank.
  if(existing && !b.Id) for(const k of ['customer_name','customer_email','items','delivery_address','notes']) if(!fields[k] && existing[k]) fields[k]=k==='notes'?deps.cleanNotes(String(existing[k])):existing[k];
  // The placeholder on an order-link row isn't a product.
  if(fields.items==='Catalog link sent') fields.items='';
  const orderNo=str(b.order_id, 60)||String(existing?.order_id||'')||('ORD-'+Date.now());
  const saved=await deps.saveOrder(request, env, existing?{client_id:String(cid), Id:Number(existing.Id), order_id:orderNo, ...fields}
    :{client_id:String(cid), order_id:orderNo, ...fields, allow_duplicate:true}, existing?'PATCH':'POST');
  const rowId=Number(existing?.Id||saved.data?.Id);
  if(!saved.ok || !rowId) return deps.json({error:saved.data?.error||saved.data?.msg||'The order could not be saved'}, saved.status>=400?saved.status:502);
  const order={Id:rowId, order_id:orderNo, ...fields};

  // From here on the order is saved: nothing below may turn this into an error.
  const out={ok:true, Id:rowId, order_id:orderNo, from_predicted:!!existing&&ocIsPredictedRow(deps, existing), lead_id:lead?.Id||null,
    meta:{status:'', detail:''}, review:{status:'', detail:'', due_at:null}, ...(saved.data?.whatsapp_status_template?{whatsapp_status_template:saved.data.whatsapp_status_template}:{}),
    ...(saved.data?.whatsapp_shipped?{whatsapp_shipped:saved.data.whatsapp_shipped}:{})};
  try{
    deps.orderPhonesChanged(cid);
    if(lead){ const ok=await updateLead(env, deps, cid, lead, order, b.mark_won===true).catch(()=>false); if(!ok) out.lead_error='The order was saved, but its lead could not be updated'; }
    await env.DB.prepare(`INSERT OR IGNORE INTO ecom_order_confirms (client_id, order_row_id, order_no, lead_id, phone, customer_name, value, currency, confirmed_by, confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .bind(cid, rowId, orderNo, lead?.Id||null, fields.customer_phone, fields.customer_name||String(lead?.Name||''), total, fields.currency, String(email||''), now()).run();
    const keep=[cid, rowId];
    if(b.report_meta===true){
      const claim=await env.DB.prepare(`UPDATE ecom_order_confirms SET meta_status='sending' WHERE client_id=? AND order_row_id=? AND meta_status NOT IN ('sent','sending','already_sent')`).bind(...keep).run();
      if(claim?.meta?.changes){
        const m=await reportPurchase(env, deps, c, lead, order);
        await env.DB.prepare(`UPDATE ecom_order_confirms SET meta_status=?, meta_detail=?, meta_at=? WHERE client_id=? AND order_row_id=?`).bind(m.status, m.detail, now(), ...keep).run();
      }
    }
    if(b.review && typeof b.review==='object'){
      const send=b.review.send===true;
      const claim=await env.DB.prepare(`UPDATE ecom_order_confirms SET review_status=?, review_detail='', review_due_at=? WHERE client_id=? AND order_row_id=? AND review_status NOT IN ('sent','sending')`)
        .bind(send?'pending':'off', send?new Date(Date.now()+delay*3600e3).toISOString():null, ...keep).run();
      if(send && delay===0 && claim?.meta?.changes) await runReview(env, deps, c, rowId);
    }
    const row=await env.DB.prepare(`SELECT * FROM ecom_order_confirms WHERE client_id=? AND order_row_id=?`).bind(...keep).first();
    if(row){ const p=publicRow(row); out.meta=p.meta; out.review=p.review; }
  }catch(e){
    await deps.report(env, 'ecom confirm order — after save', e, {clientId:cid, orderId:rowId}).catch(()=>{});
    out.warning='The order was saved, but reporting it did not finish';
  }
  return deps.json(out);
}

export async function ocHandleRoute(request, env, deps, url){
  const p=url.pathname, m=request.method;
  const run=p==='/ecom/orders/confirm'&&m==='POST'?a=>handleConfirm(request, env, deps, a)
    :p==='/ecom/orders/predicted'&&m==='GET'?a=>handlePredicted(env, deps, a)
    :p==='/ecom/orders/lead-search'&&m==='GET'?a=>handleLeadSearch(env, deps, a, url):null;
  if(!run) return null;
  const payload=await deps.requireSession(request, env);
  if(!payload) return deps.json({error:'Sign in to the dashboard to confirm orders'}, 401);
  const c=await deps.getClient(env, payload.cid);
  if(!c) return deps.json({error:'Client not found'}, 404);
  if(!deps.isEcom(c)) return deps.json({error:'Ecommerce is not enabled for this account'}, 400);
  await ocEnsureSchema(env);
  return run({c, email:payload.email||''});
}
