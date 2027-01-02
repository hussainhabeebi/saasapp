// 🌶️ FMCG / Food & Beverages — the order flow with its data: D1 (fmcg_*, migrations/0169), the chat
// turn, what our team writes in the chat, the every-minute jobs and the dashboard's routes.
// The decisions are in ecom-fmcg.js (pure). Everything outside D1 comes in as `deps` (worker.js FMCG_DEPS).
//
// fmTurn       a customer's message → {turn} to send, or {silent, why}; null = the flow is off
// fmObserve    the same message in a chat the bot may not answer (taken over, bot off): payment only, no send
// fmOnStaff    what our team sent → shipped / payment checked, "needs a person" cleared
// fmCron       the one reminder, "did you receive it?" after N days, reorder templates
// fmOnWebOrder an order from the website's order page or an order form → payment QR
// fmOnOrderStatus  the status changed on the Orders page → the same stage here and in the CRM
// fmRoute      /fmcg/*  (dashboard session; the account always comes from the session)
import {onceForKey} from './isolate-once.js';
import * as F from './ecom-fmcg.js';

export const FM_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS fmcg_config (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, config_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT, updated_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS fmcg_chats (client_id INTEGER NOT NULL, phone TEXT NOT NULL, conv_id TEXT NOT NULL DEFAULT '', lead_id INTEGER, name TEXT NOT NULL DEFAULT '', step TEXT NOT NULL DEFAULT '', state_json TEXT NOT NULL DEFAULT '{}', remind_at TEXT, reminded INTEGER NOT NULL DEFAULT 0, needs_at TEXT, needs_why TEXT NOT NULL DEFAULT '', needs_text TEXT NOT NULL DEFAULT '', lock_at TEXT, updated_at TEXT, PRIMARY KEY (client_id, phone))`,
  `CREATE INDEX IF NOT EXISTS idx_fmcg_chats_remind ON fmcg_chats (remind_at) WHERE remind_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS fmcg_orders (client_id INTEGER NOT NULL, order_row_id INTEGER NOT NULL, order_no TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL, conv_id TEXT NOT NULL DEFAULT '', lead_id INTEGER, name TEXT NOT NULL DEFAULT '', items TEXT NOT NULL DEFAULT '', lines_json TEXT NOT NULL DEFAULT '[]', details_json TEXT NOT NULL DEFAULT '{}', total REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'INR', stage TEXT NOT NULL DEFAULT 'order_placed', pay TEXT NOT NULL DEFAULT '', pay_ref TEXT NOT NULL DEFAULT '', pay_amount REAL, pay_image TEXT NOT NULL DEFAULT '', pay_note TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'chat', placed_at TEXT, paid_at TEXT, shipped_at TEXT, courier TEXT NOT NULL DEFAULT '', tracking TEXT NOT NULL DEFAULT '', track_url TEXT NOT NULL DEFAULT '', check_due_at TEXT, check_at TEXT, delivered_at TEXT, review_at TEXT, reorder_due_at TEXT, reorder_at TEXT, cancelled_at TEXT, stock_taken INTEGER NOT NULL DEFAULT 0, updated_at TEXT, PRIMARY KEY (client_id, order_row_id))`,
  `CREATE INDEX IF NOT EXISTS idx_fmcg_orders_phone ON fmcg_orders (client_id, phone, placed_at)`,
  `CREATE INDEX IF NOT EXISTS idx_fmcg_orders_check ON fmcg_orders (stage, check_due_at)`,
  `CREATE INDEX IF NOT EXISTS idx_fmcg_orders_reorder ON fmcg_orders (reorder_due_at) WHERE reorder_due_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS fmcg_live (client_id INTEGER NOT NULL, phone TEXT NOT NULL, staff_at TEXT, turn_at TEXT, PRIMARY KEY (client_id, phone))`,
];
const _ready=new WeakMap(), _cfg=new WeakMap();
export const fmEnsure=env=>onceForKey(_ready, env.DB, async()=>{ for(const s of FM_SCHEMA) await env.DB.prepare(s).run(); return true; });

const num=v=>{ const n=Number(v); return Number.isFinite(n)?n:0; };
const str=(v,max=300)=>String(v??'').trim().slice(0,max);
const digits=v=>String(v??'').replace(/\D/g,'');
const J=(s,d)=>{ try{ const v=JSON.parse(s||''); return v&&typeof v==='object'?v:d; }catch(e){ return d; } };
const iso=(ms=Date.now())=>new Date(ms).toISOString();
const DAY=864e5, STAFF_QUIET_MS=2*3600e3, STAFF_LED_MS=DAY, SAME_REPLY_MS=2*60e3, TURN_MAX_MS=60e3, WEB_ORDER_MS=3*DAY, OPEN_MS=45*DAY;
// One customer however their number was typed (with or without 91).
export const fmPhone=p=>{ const d=digits(p).replace(/^0+/,''); return d.length===10?'91'+d:d; };

/* ── Settings ── */
// null = no settings saved. Kept for a minute per Worker copy: this is asked for every message.
export async function fmLoad(env, cid, {fresh=false}={}){
  if(!env?.DB) return null;
  let m=_cfg.get(env.DB); if(!m){ m=new Map(); _cfg.set(env.DB,m); }
  const hit=m.get(String(cid)); if(!fresh&&hit&&Date.now()-hit.at<60000) return hit.v;
  let v=null;
  try{ const r=await env.DB.prepare(`SELECT enabled, config_json FROM fmcg_config WHERE client_id=?`).bind(num(cid)).first(); if(r) v=F.fmConfig({...J(r.config_json,{}), enabled:!!r.enabled}); }
  catch(e){ if(!/no such table/i.test(String(e?.message))) return hit?.v||null; }
  m.set(String(cid),{at:Date.now(), v}); return v;
}
export const fmOn=async(env,cid)=>!!(await fmLoad(env,cid))?.enabled;
async function saveConfig(env, cid, cfg, me){
  await fmEnsure(env);
  const {enabled,...rest}=cfg;
  await env.DB.prepare(`INSERT INTO fmcg_config (client_id, enabled, config_json, updated_at, updated_by) VALUES (?,?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET enabled=excluded.enabled, config_json=excluded.config_json, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
    .bind(num(cid), enabled?1:0, JSON.stringify(rest), iso(), str(me)).run();
  _cfg.get(env.DB)?.delete(String(cid));
}

/* ── Chats and orders ── */
const getChat=(env,cid,phone)=>env.DB.prepare(`SELECT * FROM fmcg_chats WHERE client_id=? AND phone=?`).bind(num(cid),phone).first();
// `remind`: when the one reminder is due (null = none). A new order attempt clears "already reminded".
async function saveChat(env, cid, phone, st, {convId='', leadId=null, name='', remind=null, newTry=false}={}){
  await env.DB.prepare(`INSERT INTO fmcg_chats (client_id, phone, conv_id, lead_id, name, step, state_json, remind_at, reminded, updated_at) VALUES (?,?,?,?,?,?,?,?,0,?)
    ON CONFLICT(client_id, phone) DO UPDATE SET conv_id=CASE WHEN excluded.conv_id<>'' THEN excluded.conv_id ELSE conv_id END, lead_id=COALESCE(excluded.lead_id, lead_id), name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE name END,
      step=excluded.step, state_json=excluded.state_json, remind_at=excluded.remind_at, reminded=CASE WHEN ? THEN 0 ELSE reminded END, updated_at=excluded.updated_at`)
    .bind(num(cid), phone, str(convId), num(leadId)||null, str(name,120), str(st.step,30), JSON.stringify(st).slice(0,20000), remind, iso(), newTry?1:0).run();
}
export async function fmNeeds(env, cid, phone, why, text='', {convId='', leadId=null, name=''}={}){
  await env.DB.prepare(`INSERT INTO fmcg_chats (client_id, phone, conv_id, lead_id, name, needs_at, needs_why, needs_text, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(client_id, phone) DO UPDATE SET needs_at=excluded.needs_at, needs_why=excluded.needs_why, needs_text=excluded.needs_text, conv_id=CASE WHEN excluded.conv_id<>'' THEN excluded.conv_id ELSE conv_id END, lead_id=COALESCE(excluded.lead_id, lead_id), name=CASE WHEN name='' THEN excluded.name ELSE name END`)
    .bind(num(cid), phone, str(convId), num(leadId)||null, str(name,120), iso(), str(why,160), str(text,400), iso()).run();
}
const clearNeeds=(env,cid,phone)=>env.DB.prepare(`UPDATE fmcg_chats SET needs_at=NULL, needs_why='', needs_text='' WHERE client_id=? AND phone=? AND needs_at IS NOT NULL`).bind(num(cid),phone).run();
// When a person on our team last wrote in this chat (ms, 0 = never): the Chats thread has it at once,
// fmcg_live also knows photos and voice notes, the lead's own field is the slowest.
async function staffLastAt(env, deps, cid, phone, lead){
  const live=await env.DB.prepare(`SELECT staff_at FROM fmcg_live WHERE client_id=? AND phone=?`).bind(num(cid),phone).first().catch(()=>null);
  const thread=lead?.Id?await deps.staffAt?.(env,lead.Id).catch(()=>''):'';
  return Math.max(0,...[lead?.LastAgentMsgAt,live?.staff_at,thread].map(x=>Date.parse(x||'')||0));
}
// One turn at a time in a chat: two quick messages are answered one after the other, each knowing
// what the other did. A turn that died lets go after a minute.
async function takeTurn(env, deps, cid, phone){
  const sleep=deps.sleep||(ms=>new Promise(r=>setTimeout(r,ms)));
  for(let i=0;;i++){
    const token=iso();
    const r=await env.DB.prepare(`INSERT INTO fmcg_live (client_id, phone, turn_at) VALUES (?,?,?) ON CONFLICT(client_id, phone) DO UPDATE SET turn_at=excluded.turn_at WHERE turn_at IS NULL OR turn_at<?`).bind(num(cid),phone,token,iso(Date.now()-TURN_MAX_MS)).run();
    if(r.meta?.changes||i>=60) return {waited:i>0, done:()=>env.DB.prepare(`UPDATE fmcg_live SET turn_at=NULL WHERE client_id=? AND phone=? AND turn_at=?`).bind(num(cid),phone,token).run().catch(()=>{})};
    await sleep(500);
  }
}
const sayKey=say=>{ const t=say.map(s=>s.text).join('\n'); let h=5381; for(let i=0;i<t.length;i++) h=(h*33^t.charCodeAt(i))>>>0; return t.length+':'+h; };
const shape=r=>r&&({...r, lines:J(r.lines_json,[]), details:J(r.details_json,{})});
async function ordersOf(env, cid, phone){
  const {results}=await env.DB.prepare(`SELECT * FROM fmcg_orders WHERE client_id=? AND phone=? AND cancelled_at IS NULL ORDER BY placed_at DESC LIMIT 10`).bind(num(cid),phone).all();
  const all=(results||[]).map(shape);
  const live=all.filter(o=>['order_placed','payment_done','shipped'].includes(o.stage)&&Date.now()-Date.parse(o.placed_at)<OPEN_MS);
  return {all, open:live.find(o=>o.stage==='order_placed'&&o.pay!=='cod')||live[0]||null, last:all.find(o=>o.lines.length)||null};
}
const orderById=async(env,cid,id)=>shape(await env.DB.prepare(`SELECT * FROM fmcg_orders WHERE client_id=? AND order_row_id=?`).bind(num(cid),num(id)).first());
// Changes an order only while it is still in one of `from`. false = someone else got there first.
async function setOrder(env, cid, id, set, from=null){
  const ks=Object.keys(set);
  const r=await env.DB.prepare(`UPDATE fmcg_orders SET ${ks.map(k=>k+'=?').join(', ')}, updated_at=? WHERE client_id=? AND order_row_id=? AND cancelled_at IS NULL${from?` AND stage IN (${from.map(()=>'?').join(',')})`:''}`)
    .bind(...ks.map(k=>set[k]), iso(), num(cid), num(id), ...(from||[])).run();
  return !!r.meta?.changes;
}
async function addOrder(env, cid, o){
  const r=await env.DB.prepare(`INSERT OR IGNORE INTO fmcg_orders (client_id, order_row_id, order_no, phone, conv_id, lead_id, name, items, lines_json, details_json, total, currency, stage, source, placed_at, stock_taken, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(num(cid), o.id, o.order_no, o.phone, str(o.conv_id), num(o.lead_id)||null, str(o.name,120), str(o.items,1000), JSON.stringify(o.lines||[]), JSON.stringify(o.details||{}), num(o.total), o.currency||'INR', o.stage||'order_placed', o.source||'chat', o.placed_at||iso(), o.stock?1:0, iso()).run();
  return !!r.meta?.changes;
}
const newNo=()=>'FM'+String(Date.now()).slice(-8);
// An order our team took by hand and never entered: kept here so its payment and delivery are followed.
// A minus number: there is no row behind it on the Orders page.
const manualOrder=async(env,cid,x)=>{ const id=-Math.floor(Date.now()/10); await addOrder(env,cid,{id, order_no:newNo(), items:'Order taken in the chat', source:'team', ...x}); return orderById(env,cid,id); };
const patchRow=async(env,deps,cid,o,fields)=>{ if(o.order_row_id>0) await deps.patchOrder(env,cid,o.order_row_id,fields).catch(e=>deps.report(env,'fmcg order row',e,{clientId:cid, order:o.order_no})); };
async function stageLead(env, deps, cid, o, stage, lead=null){
  const l=lead?.Id?lead:await deps.getLead(env,cid,{id:o.lead_id, phone:o.phone}).catch(()=>null);
  if(l?.Id) await deps.moveStage(env,cid,l,stage).catch(e=>deps.report(env,'fmcg stage',e,{clientId:cid}));
  return l;
}

/* ── Creating the order ── */
const groupsOf=async(env,deps,cid)=>F.fmGroups(await deps.products(env,cid));
// Takes the stock, then saves the order. {order} | {short:{row,left}} | {error} | {busy}
async function createOrder(env, deps, c, {phone, convId, st, groups, cfg, source='chat'}){
  const cid=num(c.Id), t=F.fmTotals(st.lines,groups,cfg);
  if(!t.rows.length) return {error:'nothing in the order'};
  const lock=await env.DB.prepare(`UPDATE fmcg_chats SET lock_at=? WHERE client_id=? AND phone=? AND (lock_at IS NULL OR lock_at<?)`).bind(iso(),cid,phone,iso(Date.now()-60000)).run();
  if(!lock.meta?.changes) return {busy:true};
  const taken=[], back=async()=>{ for(const x of taken) await deps.adjustStock(env,cid,x.row,x.qty).catch(()=>{}); };
  try{
    for(const x of t.rows){
      const r=await deps.adjustStock(env,cid,x.row,-x.qty);
      if(r?.short){ await back(); return {short:{row:x.row, left:num(r.left)}}; }
      if(r?.ok) taken.push({row:x.row, qty:x.qty});
    }
    const d=st.details, order_no=newNo(), items=F.fmItemsText(t);
    const row=await deps.createOrder(env,c,{order_id:order_no, customer_name:d.name, customer_phone:phone, items, total:t.total, currency:t.currency, delivery_address:[d.address,d.pincode].filter(Boolean).join(' - '), status:'pending', payment_method:'UPI', order_date:iso().slice(0,10), notes:`WhatsApp order.${t.shipping?` Shipping ${F.fmMoney(t.shipping,t.currency)} included.`:''}`});
    if(!row?.Id) throw new Error('the order was not saved');
    await addOrder(env,cid,{id:num(row.Id), order_no, phone, conv_id:convId, name:d.name, items, lines:t.rows.map(({row:r,qty,name,price})=>({row:r,qty,name,price})), details:d, total:t.total, currency:t.currency, source, stock:taken.length});
    return {order:await orderById(env,cid,row.Id), totals:t};
  }catch(e){ await back(); await deps.report(env,'fmcg create order',e,{clientId:cid}).catch(()=>{}); return {error:String(e?.message||e)}; }
  finally{ await env.DB.prepare(`UPDATE fmcg_chats SET lock_at=NULL WHERE client_id=? AND phone=?`).bind(cid,phone).run().catch(()=>{}); }
}
export function fmPaySay(cfg, o, {placed=false}={}){
  const total=F.fmMoney(o.total,o.currency), head=placed?F.fmText(cfg,'placed',{order:o.order_no, items:String(o.items||'').split(', ').join('\n'), total})+'\n\n':'';
  const opts=cfg.cod?[{title:F.fmText({lang:cfg.lang},'b_cod'), value:'FMK:cod'}]:[];
  if(!cfg.qr_key&&!cfg.upi_id) return [{text:head+F.fmText(cfg,'pay_team'), options:opts}];
  const text=head+F.fmText(cfg,'pay',{total, order:o.order_no, upi:cfg.upi_id, upi_line:cfg.upi_id?'\n'+F.fmText(cfg,'upi_line',{upi:cfg.upi_id+(cfg.upi_name?` (${cfg.upi_name})`:'')}):''});
  return [{text, photoKey:cfg.qr_key||'', options:cfg.qr_key?[]:opts}, ...(cfg.qr_key&&opts.length?[{text:F.fmText({lang:cfg.lang},'b_cod')+'?', options:opts}]:[])];
}
const trackText=(cfg,o)=>o.tracking||o.track_url?'\n'+F.fmText(cfg,'track_line',{courier:o.courier, tracking:[o.tracking,o.track_url].filter(Boolean).join('\n')}):'';
const statusSay=(cfg,o)=>{
  if(o.stage==='shipped') return [{text:F.fmText(cfg,'status_shipped',{order:o.order_no, track:trackText(cfg,o)})}];
  return [{text:F.fmText(cfg,o.pay==='cod'&&o.stage==='order_placed'?'cod_ok':'status_paid',{order:o.order_no, total:F.fmMoney(o.total,o.currency)})}];
};

/* ── Payment ── */
// Records what the customer sent for an unpaid order. The stage moves to Payment Done; `pay` stays
// 'claimed' until our team ticks it (a screenshot can be edited).
async function takePayment(env, deps, c, o, {ref='', amount=null, image='', note='', to=''}={}, lead=null){
  const cid=num(c.Id);
  if(ref){ const dup=await env.DB.prepare(`SELECT order_no FROM fmcg_orders WHERE client_id=? AND pay_ref=? AND order_row_id<>? LIMIT 1`).bind(cid,ref,o.order_row_id).first(); if(dup) return {dup:dup.order_no}; }
  const ok=await setOrder(env,cid,o.order_row_id,{stage:'payment_done', pay:'claimed', pay_ref:ref, pay_amount:amount||null, pay_image:str(image,600), pay_note:str([note, to&&'Paid to '+to].filter(Boolean).join(' · '),200), paid_at:iso()},['order_placed']);
  if(!ok) return {already:true};
  await patchRow(env,deps,cid,o,{status:'processing', payment_method:'UPI'});
  await deps.markPaid?.(env,cid,o.order_row_id,true).catch(()=>{});
  await stageLead(env,deps,cid,o,'payment_done',lead);
  return {ok:true};
}
// What a photo means: {kind:'paid'|'check'|'failed'|'short'|'other'|'unread', p}
async function readPayment(env, deps, c, url, total){
  if(!deps.imageOn(c)) return {kind:'unread'};
  const p=F.fmParsePayment(await deps.readImage(env,c,url,F.FM_PAY_PROMPT).catch(()=>''));
  if(!p) return {kind:'unread'};
  if(!p.payment) return {kind:'other', p};
  return {kind:{ok:'paid',failed:'failed',short:'short',unsure:'check'}[F.fmMatchPayment(p,total)], p};
}

/* ── Delivered → review ── */
async function markDelivered(env, deps, c, cfg, o, lead=null){
  const cid=num(c.Id), groups=await groupsOf(env,deps,cid).catch(()=>[]);
  const due=cfg.reorder&&o.lines.length?iso(Date.now()+F.fmReorderDays(o.lines,groups)*DAY):null;
  if(!await setOrder(env,cid,o.order_row_id,{stage:'delivered', delivered_at:iso(), reorder_due_at:due},['order_placed','payment_done','shipped'])) return null;
  await patchRow(env,deps,cid,o,{status:'delivered'});
  return {lead:await stageLead(env,deps,cid,o,'delivered',lead)};
}
async function reviewSay(env, deps, c, cfg, o){
  const link=cfg.review_link||await deps.reviewLink(env,c,o.lead_id).catch(()=>'');
  return {link, say:[...(link?[{text:F.fmText(cfg,'review',{brand:brandOf(c), link})}]:[]), ...(cfg.recipe_url?[{text:F.fmText(cfg,'recipe',{link:cfg.recipe_url})}]:[])]};
}
async function markReviewAsked(env, deps, c, o, lead){
  const cid=num(c.Id);
  if(!await setOrder(env,cid,o.order_row_id,{stage:'review_requested', review_at:iso()},['delivered'])) return;
  await deps.markReviewed?.(env,cid,o.lead_id||lead?.Id).catch(()=>{});
  await stageLead(env,deps,cid,o,'review_requested',lead?{...lead,Stage:'delivered'}:null);
}
const brandOf=c=>str(c.business_name||c.client_name,80);

/* ── Orders from the website ── */
// An unpaid order from the order page / an order form, not seen here yet → ours (shipping added, items read).
async function adopt(env, deps, c, cfg, row, groups, {convId='', leadId=null, source='web'}={}){
  const cid=num(c.Id), phone=fmPhone(row.customer_phone), id=num(row.Id);
  if(!id||!phone) return null;
  const lines=F.fmParseOrder(row.items,groups).filter(l=>l.row).map(l=>({...l, qty:l.qty||1})), t=F.fmTotals(lines,groups,cfg);
  const base=num(row.total), sub=base>0?base:t.sub;
  if(!(sub>0)) return null;
  const ship=cfg.free_above>0&&sub>=cfg.free_above?0:cfg.shipping_fee, total=Math.round((sub+ship)*100)/100;
  if(!await addOrder(env,cid,{id, order_no:str(row.order_id,60)||('FM'+id), phone, conv_id:convId, lead_id:leadId, name:row.customer_name, items:row.items, lines:t.rows.map(x=>({row:x.row,qty:x.qty,name:x.name,price:x.price})), details:{name:str(row.customer_name,60), address:str(row.delivery_address,400), pincode:(String(row.delivery_address||'').match(/(?<!\d)[1-9]\d{5}(?!\d)/)||[''])[0]}, total, currency:str(row.currency,5)||'INR', source})) return orderById(env,cid,id);
  const o=await orderById(env,cid,id);
  await patchRow(env,deps,cid,o,{total, status:'pending', notes:[str(row.notes,1500), ship?`Shipping ${F.fmMoney(ship)} included in the total.`:''].filter(Boolean).join('\n')});
  return o;
}
async function adoptRecent(env, deps, c, cfg, phone, groups, ids){
  const rows=await deps.recentOrders(env,num(c.Id),phone).catch(()=>[]);
  for(const r of rows||[]){
    const at=Date.parse(r.CreatedAt||r.created_at||r.order_date||'');
    if(!/^(?:pending|received|draft)$/i.test(str(r.status))||!(Date.now()-at<WEB_ORDER_MS)) continue;
    if(/draft/i.test(str(r.status))&&!/^FORM-/.test(str(r.order_id))) continue;      // the bot's own guesses are not orders
    if(!(await env.DB.prepare(`SELECT 1 x FROM fmcg_orders WHERE client_id=? AND order_row_id=?`).bind(num(c.Id),num(r.Id)).first())) return adopt(env,deps,c,cfg,r,groups,ids);
  }
  return null;
}
// Right after the website saved an order. → what its "thank you" page can show, and the QR in WhatsApp when the chat is open.
export async function fmOnWebOrder(env, deps, c, row, {send=true}={}){
  const cfg=await fmLoad(env,c?.Id); if(!cfg?.enabled||!row?.Id) return null;
  await fmEnsure(env);
  const cid=num(c.Id), phone=fmPhone(row.customer_phone), groups=await groupsOf(env,deps,cid);
  const lead=await deps.getLead(env,cid,{phone}).catch(()=>null);
  const o=await adopt(env,deps,c,cfg,row,groups,{convId:lead?.ConversationID||'', leadId:lead?.Id||null});
  if(!o){ await fmNeeds(env,cid,phone,'Website order — check the items and price',row.items,{convId:lead?.ConversationID, leadId:lead?.Id, name:row.customer_name}); return null; }
  if(lead) await stageLead(env,deps,cid,o,'order_placed',lead);
  const chat=F.fmState(J((await getChat(env,cid,phone))?.state_json,{}));
  let sent=false;
  if(send&&lead&&!botOff(c,lead)&&lead.ConversationID&&await deps.windowOpen(env,lead.Id).catch(()=>false)) sent=await sendOut(env,deps,c,{phone, convId:lead.ConversationID, leadId:lead.Id},fmPaySay(cfg,o,{placed:true}),chat,'pay:'+o.order_row_id);
  await saveChat(env,cid,phone,{...chat, step:'pay', lines:[], at:iso()},{convId:lead?.ConversationID, leadId:lead?.Id, name:row.customer_name, remind:sent&&cfg.remind?iso(Date.now()+cfg.remind_minutes*60000):null, newTry:true});
  return {order_no:o.order_no, total:o.total, currency:o.currency, upi_id:cfg.upi_id, upi_name:cfg.upi_name, qr:cfg.qr_key?`/fmcg/qr/${cfg.qr_key.split('/').slice(1).join('/')}`:'', sent};
}
const botOff=(c,lead)=>c.bot_reply_disabled==='Yes'||c.engine_disabled==='Yes'||c.active==='No'||lead?.OptOut==='Yes'||lead?.Handover==='Yes';

/* ── Sending outside a customer's turn (jobs, dashboard) ── */
// Sends the messages in order, keeps their buttons in the state (taps come back as the button's words).
async function sendSay(env, deps, c, to, say, st, key=''){
  let opts=null; if(st&&say.length) st.said={k:key||sayKey(say), at:iso()};
  for(const s of say){
    if(s.photoKey) await deps.sendPhotoKey(env,c,to,s.photoKey,s.text);
    else if(s.options?.length){ const shown=await deps.sendOptions(env,c,to,s.text,s.options,s.image||''); opts=Array.isArray(shown)&&shown.length?shown:s.options; }
    else await deps.sendText(env,c,to,s.text);
  }
  if(opts&&st) st.opts=[opts.map(o=>({title:o.title,value:o.value})), ...(st.opts||[])].slice(0,4);
  return opts;
}
async function sendOut(env, deps, c, to, say, st, key=''){
  if(!say.length) return false;
  try{
    const opts=await sendSay(env,deps,c,to,say,st,key);
    await deps.saveBotMessage(env,c,to,say.map(s=>s.text).filter(Boolean).join('\n\n'),opts).catch(()=>{});
    return true;
  }catch(e){ await deps.report(env,'fmcg send',e,{clientId:c.Id}).catch(()=>{}); return false; }
}
const resolveTap=(st,text)=>{ const t=String(text||'').trim().toLowerCase().normalize('NFC'); for(const m of st.opts||[]){ const o=m.find(x=>String(x.title).trim().toLowerCase().normalize('NFC')===t); if(o) return o.value; } return ''; };
const plain=s=>s.replace(/\s*[\p{Extended_Pictographic}\uFE0F]+\s*$/gu,'').trim();

/* ── A customer's message ── */
// m = {phone, convId, name, lead, stage, text, mediaType, media:[{type,url}], spam?}
export async function fmTurn(env, deps, c, m){
  const cfg=await fmLoad(env,c.Id); if(!cfg?.enabled) return null;
  await fmEnsure(env);
  const cid=num(c.Id), phone=fmPhone(m.phone), held=await takeTurn(env,deps,cid,phone);
  try{
    if(held.waited){ const l=await deps.getLead(env,cid,{id:m.lead?.Id, phone}).catch(()=>null); if(l?.Id){ m={...m, lead:{...(m.lead||{}),...l}, stage:l.Stage||m.stage}; m.onStage?.(m.stage); } }
    const staffAt=await staffLastAt(env,deps,cid,phone,m.lead);
    const r=await turnOnce(env,deps,c,cfg,m,staffAt), t=r?.turn;
    if(!t){ await held.done(); return r; }
    const {key,was,save,keep,isNew}=t.fm;
    // The very same message again (a double tap, a form sent twice): once is enough.
    const same=was?.k===key&&Date.now()-Date.parse(was.at)<SAME_REPLY_MS;
    // A person answered while this turn was thinking: never a second answer on top of theirs.
    const beaten=!same&&(await staffLastAt(env,deps,cid,phone,m.lead)>staffAt||!!await deps.staffReplied?.(env,c,m.convId).catch(()=>false));
    if(same||beaten){
      if(keep&&beaten) await save(m.lead?.Id||null,{quiet:true});
      if(isNew&&beaten) await fmNeeds(env,cid,phone,'New order — you replied first, so send the payment details',m.text,{convId:m.convId, leadId:m.lead?.Id, name:m.name});
      await held.done(); return {silent:true, why:same?'same-reply':'staff-replied-first'};
    }
    const after=t.afterSave; t.afterSave=async(...a)=>{ try{ return await after(...a); }finally{ await held.done(); } };
    return r;
  }catch(e){ await held.done(); throw e; }
}
async function turnOnce(env, deps, c, cfg, m, staffAt){
  // The turn is saved with the lead's stage after this returns, so a stage moved here must be the one it saves.
  let stageNow=m.stage||'new'; const move=deps.moveStage;
  deps={...deps, moveStage:async(e,id,l,s)=>{ await move(e,id,l,s); stageNow=s; m.onStage?.(s); }};
  const cid=num(c.Id), phone=fmPhone(m.phone), brand=brandOf(c), lead=m.lead||null;
  const chat=await getChat(env,cid,phone), raw=J(chat?.state_json,{}); let st=F.fmState(raw);
  const ids={convId:m.convId, leadId:lead?.Id||null, name:m.name||''};
  const needs=(why,text=m.text)=>fmNeeds(env,cid,phone,why,text,ids);
  const silent=async(why,flag='')=>{ if(flag) await needs(flag); return {silent:true, why}; };
  const handed=lead?.Handover==='Yes'||m.stage==='human_handover';
  // talking: our team wrote in the last 2 hours. led: theirs is the last word of our side, for up to a
  // day — what the customer writes is meant for them, unless it is clearly for the bot (see below).
  const since=Date.now()-staffAt, talking=staffAt>0&&since<STAFF_QUIET_MS, led=staffAt>0&&since<STAFF_LED_MS&&staffAt>=(Date.parse(raw.at||'')||0), staffHere=talking||led;
  const groups=await groupsOf(env,deps,cid);
  let {open:order,last}=await ordersOf(env,cid,phone);
  let text=str(m.text,4000), spoken=false;
  if(m.mediaType==='voice'||m.mediaType==='audio'){
    text=str(await deps.transcribe(env,c,m.media?.[0]?.url).catch(()=>''),4000); spoken=true;
    if(!text) return silent('voice-not-heard','Voice note — could not be read');
  }
  const pics=(m.media||[]).filter(x=>x?.url&&(x.type==='image'||x.type==='document'));
  const quietSince=Date.now()-Date.parse(chat?.updated_at||0);
  if(!order&&(pics.length||!(quietSince<30*60000)||F.fmPaymentRef(text)||F.fmSaysPaid(text))) order=await adoptRecent(env,deps,c,cfg,phone,groups,{convId:m.convId, leadId:lead?.Id||null})||null;
  const unpaid=order?.stage==='order_placed'&&order.pay!=='cod';

  // one turn = what is sent, the chat's new state, the lead's new stage
  const turn=(say,{state=st, stage='', intent='ORDER', remind=true, newTry=false, human=false, orderId=0, threadText='', key=''}={})=>{
    const body=say.map(s=>s.text).filter(Boolean).join('\n\n'), next={...state, at:iso()};
    const due=remind&&cfg.remind&&(next.step==='pay'||next.step&&next.lines.length)?iso(Date.now()+cfg.remind_minutes*60000):null;
    return {turn:{route:'industry_flow', next:stageNow, preserveCrmStage:true, intent, lang:cfg.lang, text:body, ...(human?{leadFields:{Handover:'Yes'}}:{}),
      fm:{key:key||sayKey(say), was:raw.said, keep:!!(stage||orderId), isNew:stage==='order_placed', save:(...a)=>save(...a)},
      deliver:()=>sendSay(env,deps,c,{phone, convId:m.convId, leadId:lead?.Id||null, inboxId:m.inboxId||''},say,next,key),
      afterSave:leadId=>save(leadId)}, threadText, spoken:spoken?text:''};
    async function save(leadId,{quiet=false}={}){
        await saveChat(env,cid,phone,next,{...ids, leadId, remind:human||quiet?null:due, newTry});
        if(orderId) await env.DB.prepare(`UPDATE fmcg_orders SET lead_id=COALESCE(lead_id,?), conv_id=CASE WHEN conv_id='' THEN ? ELSE conv_id END WHERE client_id=? AND order_row_id=?`).bind(num(leadId)||null,str(m.convId),cid,orderId).run();
        if(stage&&leadId) await deps.moveStage(env,cid,{...(lead||{}), Id:leadId, Stage:stageNow},stage).catch(e=>deps.report(env,'fmcg stage',e,{clientId:cid}));
        if(human) await deps.label?.(c,m.convId).catch(()=>{});
    }
  };
  const toPerson=async why=>{ await needs(why); return handed||staffHere?{silent:true, why:'needs-person'}:turn([{text:F.fmText(cfg,'human')}],{human:true, intent:'HUMAN', remind:false}); };

  // ── Payment first: it counts even while our team has the chat.
  const ack=(say,o)=>handed?{silent:true, why:'handed-over'}:turn(say,{orderId:o.order_row_id, remind:false, state:{...st, step:'', lines:[]}, intent:'PAYMENT'});
  const flagPay=async(o,why,key)=>{ await setOrder(env,cid,o.order_row_id,{pay:'check', pay_note:why, pay_image:pics[0]?.url||o.pay_image}); await needs('Payment: '+why); return handed?{silent:true, why:'handed-over'}:turn([{text:F.fmText(cfg,key)}],{orderId:o.order_row_id, remind:false, intent:'PAYMENT'}); };
  const pay=async(info)=>{ const r=await takePayment(env,deps,c,order,info,lead?{...lead,Stage:m.stage||lead.Stage}:null);
    if(r.dup) return flagPay(order,`this payment reference was already used for order ${r.dup}`,'paid_check');
    return ack([{text:F.fmText(cfg,'paid',{order:order.order_no, total:F.fmMoney(order.total,order.currency)})}],order); };
  if(pics.length){
    const read=await readPayment(env,deps,c,pics[0].url,unpaid?order.total:0), p=read.p||{}, info={ref:p.ref, amount:p.amount, image:pics[0].url, to:p.to};
    if(unpaid){
      if(read.kind==='paid') return pay(info);
      if(read.kind==='failed') return flagPay(order,'the screenshot shows a payment that is not completed','pay_failed');
      if(read.kind==='short') return flagPay(order,`the screenshot shows ${F.fmMoney(p.amount)}, the order is ${F.fmMoney(order.total)}`,'paid_check');
      if(read.kind==='check'||read.kind==='unread') return pay({...info, note:read.kind==='unread'?'Photo not read — please check it':'Amount not clear — please check it'});
    }else if(['paid','check','short'].includes(read.kind)){
      if(order&&p.ref&&p.ref===order.pay_ref) return silent('same-screenshot');
      if(order) return silent('second-payment','Another payment screenshot');
      const o=await manualOrder(env,cid,{phone, conv_id:m.convId, lead_id:lead?.Id, name:m.name, total:p.amount||0});
      order=o; await needs('Payment received, but there is no order for it here');
      const r=await takePayment(env,deps,c,o,info,lead);
      if(r.dup) return flagPay(o,`this payment reference was already used for order ${r.dup}`,'paid_check');
      return ack([{text:F.fmText(cfg,'paid_check')}],o);
    }
    if(!text||/^\(/.test(text)) return silent('photo','Sent a photo');
  }else if(['video','file','location','sticker','contact'].includes(m.mediaType)&&!text) return silent('media','Sent a '+m.mediaType);
  if(unpaid&&!F.fmTap(text)){
    const ref=F.fmPaymentRef(text);
    if(ref) return pay({ref, note:'The customer typed the reference — no screenshot'});
    if(F.fmSaysPaid(text)&&!/\d{6}/.test(text)) return handed||led?silent('handed-over','Says they have paid'):turn([{text:F.fmText(cfg,'ask_proof')}],{intent:'PAYMENT', remind:false});
  }

  // ── A button (ours, or a template's quick reply, which comes back as its words).
  // A typed "2" looks like our old "2" button: after a teammate wrote, it is for the teammate.
  const value=F.fmTap(text)?text:(led&&/^\s*\d+\s*$/.test(text)?'':resolveTap(st,text))||F.fmTemplateTap(text,order?.stage==='shipped'&&!!order.check_at), tap=F.fmTap(value);
  let label=''; if(tap&&value===text) for(const x of st.opts||[]) label=label||x.find(o=>o.value===value)?.title||'';
  if(tap) text=value;
  const out=x=>{ if(x?.turn&&label){ x.turn.historyUserText=label; x.threadText=label; } return x; };
  if(handed&&!(tap&&'DR'.includes(tap.k))) return silent('handed-over',F.fmIsAck(text)?'':'Waiting for your reply');

  let d=F.fmDecide({text,st:raw,groups,cfg,last:last&&{lines:last.lines,details:last.details},order,brand});
  st={...d.st, opts:raw.opts};
  const started=!raw.step||raw.step==='pay', fresh=s=>started&&!!s.lines?.length;
  // Our team is talking to them: taps, answers to our own question and complete orders only.
  // "ok" or "2" after a teammate's message answers the teammate, not the bot's older question.
  const form=!tap&&!!F.fmParseForm(text,groups), named=F.fmParseOrder(text,groups).length>0;
  const mine=!!tap||form||d.act==='unmatched'||(d.act==='pay'&&F.fmAsksPay(text))||(d.act==='status'&&F.fmAsksStatus(text))
    ||(!led&&!started&&!['ai','human','silent'].includes(d.act))
    ||(!talking&&(named||d.act==='ai'));            // they have gone quiet: a product, or a question with a sure answer
  if(staffHere&&!mine) return silent('staff-active',F.fmIsAck(text)?'':'Waiting for your reply');
  // The order we already have, sent again (the website's message after its own order): not a second order.
  const again=d.act==='create'&&form&&unpaid&&order.lines.length>0&&order.lines.length===st.lines.length&&st.lines.every(l=>order.lines.some(o=>num(o.row)===num(l.row)&&num(o.qty)===num(l.qty)));
  if(again){ d={...d, act:'pay'}; st={...st, lines:[]}; }

  // ── A question, or something we did not understand.
  if(d.act==='ai'){
    const kb=await deps.kb(env,c).catch(()=>''), facts=F.fmFacts({groups,cfg,kb,order,brand});
    const a=F.fmAiParse(await deps.ai(env,c,F.fmAiPrompt({facts,cfg,step:st.step==='pay'||led?'':st.step,staff:led}),text).catch(()=>null),{groups,facts,question:text});
    if(a?.kind==='person') return toPerson('Needs a person');
    if(led&&!named&&!(a?.answer&&a.kind==='question')) return silent('staff-active',F.fmIsAck(text)?'':'Waiting for your reply');
    if(a?.lines.length&&a.kind==='order'){
      const n=F.fmApplyLines(started?{...F.fmFresh(), details:st.details, opts:st.opts}:st,a.lines,groups,cfg,brand);
      d={...n, say:[...(a.answer?[{text:a.answer}]:[]),...n.say]}; st={...d.st, opts:raw.opts};
    }
    else if(a?.answer) return turn([{text:a.answer}],{intent:'QUESTION', remind:true});
    else if(a?.kind==='browse'||(d.first&&!a)||(d.order&&!a)) d={...F.fmDecide({text:'hi',st:started?{details:st.details}:raw,groups,cfg,last:last&&{lines:last.lines,details:last.details},brand}), act:''}, st={...d.st, opts:raw.opts};
    else return silent('unknown',F.fmIsAck(text)?'':'Question the bot could not answer');
  }
  const big=st.lines.find(l=>l.qty>=cfg.bulk_from); if(big&&d.act!=='human') d={...d, act:'human', why:'bulk order'};
  if(d.act==='silent') return silent('no-reply-needed');
  if(d.act==='unmatched') return silent('not-in-catalogue',d.why);
  if(d.act==='human') return out(await toPerson(d.why==='bulk order'?'Bulk order':d.why||'Needs a person'));
  if(d.act==='pay') return out(turn(fmPaySay(cfg,order),{state:{...st,step:'pay'}, orderId:order.order_row_id, intent:'PAYMENT', key:(again||tap?'pay:':'pay-asked:')+order.order_row_id}));
  if(d.act==='status') return order?out(turn(statusSay(cfg,order),{orderId:order.order_row_id, remind:false})):silent('no-order');
  if(d.act==='cod'){
    await setOrder(env,cid,order.order_row_id,{pay:'cod'},['order_placed']); await patchRow(env,deps,cid,order,{payment_method:'COD', status:'received'});
    return out(turn([{text:F.fmText(cfg,'cod_ok',{order:order.order_no, total:F.fmMoney(order.total,order.currency)})}],{state:{...st,step:'',lines:[]}, orderId:order.order_row_id, remind:false}));
  }
  if(d.act==='delivered'||d.act==='not_delivered'){
    const o=order?.stage==='shipped'?order:null;
    if(!o) return silent('already-answered');
    if(d.act==='not_delivered'){ await needs('Order '+o.order_no+' not received'); return out(handed?{silent:true,why:'handed-over'}:turn([{text:F.fmText(cfg,'not_delivered')}],{human:true, intent:'HUMAN', remind:false, orderId:o.order_row_id})); }
    const done=await markDelivered(env,deps,c,cfg,o,lead?{...lead,Stage:m.stage||lead.Stage}:null); if(!done) return silent('already-answered');
    const rv=await reviewSay(env,deps,c,cfg,o), t=turn([{text:F.fmText(cfg,'delivered')},...rv.say],{remind:false, orderId:o.order_row_id, intent:'DELIVERED'});
    if(rv.link){ const was=t.turn.afterSave; stageNow='delivered'; t.turn.afterSave=async id=>{ await was(id); await markReviewAsked(env,deps,c,o,{...(lead||{}),Id:id}); }; }
    return out(t);
  }
  if(d.act==='create'){
    await saveChat(env,cid,phone,{...st, at:iso()},ids);
    const r=await createOrder(env,deps,c,{phone, convId:m.convId, st, groups, cfg, source:st.direct?'form':'chat'});
    if(r.busy) return silent('order-being-saved');
    if(r.short){
      for(const g of groups) for(const x of g.rows) if(x.id===num(r.short.row)) x.stock=r.short.left;
      const n=F.fmNext(st,groups,{...cfg,brand}); return out(turn(n.say,{state:{...n.st, opts:raw.opts}}));
    }
    if(r.error) return toPerson('The order could not be saved: '+r.error);
    if(!cfg.qr_key&&!cfg.upi_id) await needs('New order — send the payment details (no QR or UPI ID in Settings)');
    return out(turn(fmPaySay(cfg,r.order,{placed:true}),{state:{...F.fmFresh(), details:st.details, step:'pay', opts:raw.opts}, stage:'order_placed', orderId:r.order.order_row_id, newTry:true, key:'pay:'+r.order.order_row_id}));
  }
  return d.say.length?out(turn(d.say,{newTry:fresh(st)||d.act==='cancelled'})):silent('nothing-to-say');
}

// The chat is our team's or the bot is off: nothing is sent, but a payment still moves the order on.
export async function fmObserve(env, deps, c, m){
  const cfg=await fmLoad(env,c.Id); if(!cfg?.enabled) return false;
  const pics=(m.media||[]).filter(x=>x?.url&&(x.type==='image'||x.type==='document')), ref=F.fmPaymentRef(m.text);
  if(!pics.length&&!ref) return false;
  await fmEnsure(env);
  const cid=num(c.Id), phone=fmPhone(m.phone); let {open:order}=await ordersOf(env,cid,phone);
  const ids={convId:m.convId, leadId:m.lead?.Id||null, name:m.name||''};
  if(!order) order=await adoptRecent(env,deps,c,cfg,phone,await groupsOf(env,deps,cid).catch(()=>[]),ids);
  const unpaid=order?.stage==='order_placed'&&order.pay!=='cod';
  if(ref&&!pics.length) return unpaid?!!(await takePayment(env,deps,c,order,{ref,note:'The customer typed the reference'},m.lead)).ok:false;
  const read=await readPayment(env,deps,c,pics[0].url,unpaid?order.total:0), p=read.p||{};
  if(!['paid','check'].includes(read.kind)){ if(unpaid&&read.kind!=='other'){ await setOrder(env,cid,order.order_row_id,{pay:'check', pay_image:pics[0].url, pay_note:read.kind==='unread'?'Photo not read — please check it':`The screenshot does not match (${F.fmMoney(p.amount)})`}); } return false; }
  if(order&&!unpaid) return false;
  if(!order) order=await manualOrder(env,cid,{phone, conv_id:m.convId, lead_id:m.lead?.Id, name:m.name, total:p.amount||0});
  return !!(await takePayment(env,deps,c,order,{ref:p.ref, amount:p.amount, image:pics[0].url, to:p.to, note:read.kind==='check'?'Amount not clear — please check it':''},m.lead)).ok;
}

/* ── Our team's message in the chat ── */
export async function ship(env, deps, c, cfg, o, info, {lead=null}={}){
  const cid=num(c.Id);
  const ok=await setOrder(env,cid,o.order_row_id,{stage:'shipped', shipped_at:iso(), courier:str(info.courier,60), tracking:str(info.tracking,60), track_url:/^https?:\/\//.test(info.url||'')?str(info.url,400):'', check_due_at:iso(Date.now()+cfg.delivery_days*DAY), check_at:null},['order_placed','payment_done']);
  if(!ok){ // already shipped: a later message may only add the tracking number
    if(o.stage==='shipped'&&!o.tracking&&(info.tracking||info.url)){ await setOrder(env,cid,o.order_row_id,{courier:str(info.courier||o.courier,60), tracking:str(info.tracking,60), track_url:str(info.url,400)},['shipped']); await patchRow(env,deps,cid,o,{tracking_number:str(info.tracking,60), tracking_url:str(info.url,400)}); return 'tracking'; }
    return '';
  }
  await patchRow(env,deps,cid,o,{status:'shipped', ...(info.tracking?{tracking_number:str(info.tracking,60)}:{}), ...(info.url?{tracking_url:str(info.url,400)}:{})});
  await stageLead(env,deps,cid,o,'shipped',lead);
  return 'shipped';
}
// m = {phone, convId, text, images:[url], lead, at}. → 'shipped' | 'paid' | ''
export async function fmOnStaff(env, deps, c, m){
  const cfg=await fmLoad(env,c.Id); if(!cfg?.enabled||!m.phone) return '';
  await fmEnsure(env);
  const cid=num(c.Id), phone=fmPhone(m.phone), {all,open}=await ordersOf(env,cid,phone);
  const at=iso(Date.parse(m.at||'')||Date.now());
  await env.DB.prepare(`INSERT INTO fmcg_live (client_id, phone, staff_at) VALUES (?,?,?) ON CONFLICT(client_id, phone) DO UPDATE SET staff_at=MAX(COALESCE(staff_at,''),excluded.staff_at)`).bind(cid,phone,at).run();
  await clearNeeds(env,cid,phone);
  // A person is in the chat now: our reminder would only get in their way.
  await env.DB.prepare(`UPDATE fmcg_chats SET remind_at=NULL WHERE client_id=? AND phone=? AND remind_at IS NOT NULL`).bind(cid,phone).run();
  let text=String(m.text||''); for(const o of all) text=text.split(o.order_no).join(' ');
  let info=F.fmDetectShipment(text);
  const waiting=open&&(open.stage==='payment_done'||open.pay==='cod');
  if(!info&&waiting&&m.images?.length&&deps.imageOn(c)) info=F.fmParseSlip(await deps.readImage(env,c,m.images[0],F.FM_SLIP_PROMPT).catch(()=>''));
  if(info){
    const o=open||await adoptRecent(env,deps,c,cfg,phone,await groupsOf(env,deps,cid).catch(()=>[]),{convId:m.convId, leadId:m.lead?.Id})
      ||((info.tracking||info.url)&&!all.some(x=>x.tracking&&x.tracking===info.tracking)?await manualOrder(env,cid,{phone, conv_id:m.convId, lead_id:m.lead?.Id, name:m.lead?.Name}):null);
    return o?ship(env,deps,c,cfg,o,info,{lead:m.lead}):'';
  }
  if(open&&open.pay!=='ok'&&open.pay!=='cod'&&F.fmStaffSaysPaid(text)){ await payOk(env,deps,c,open,'our team, in the chat'); return 'paid'; }
  return '';
}
async function payOk(env, deps, c, o, by){
  const cid=num(c.Id), first=o.stage==='order_placed';
  await setOrder(env,cid,o.order_row_id,{pay:'ok', pay_note:str('Checked by '+by,200), ...(first?{stage:'payment_done', paid_at:iso()}:{})});
  if(first){ await patchRow(env,deps,cid,o,{status:'processing'}); await stageLead(env,deps,cid,o,'payment_done'); }
  await deps.markPaid?.(env,cid,o.order_row_id,true).catch(()=>{});
}
async function cancelOrder(env, deps, c, o, {row=true}={}){
  const cid=num(c.Id), r=await env.DB.prepare(`UPDATE fmcg_orders SET cancelled_at=?, updated_at=? WHERE client_id=? AND order_row_id=? AND cancelled_at IS NULL`).bind(iso(),iso(),cid,o.order_row_id).run();
  if(!r.meta?.changes) return false;
  if(o.stock_taken&&!['shipped','delivered','review_requested'].includes(o.stage)) for(const l of o.lines) await deps.adjustStock(env,cid,l.row,l.qty).catch(()=>{});
  if(row) await patchRow(env,deps,cid,o,{status:'cancelled'});
  await env.DB.prepare(`UPDATE fmcg_chats SET remind_at=NULL, step=CASE WHEN step='pay' THEN '' ELSE step END WHERE client_id=? AND phone=?`).bind(cid,o.phone).run();
  await stageLead(env,deps,cid,o,'new');
  return true;
}
// The Orders page (or anything else) changed this order's status.
export async function fmOnOrderStatus(env, deps, c, rowId, status, fields={}){
  const cfg=await fmLoad(env,c?.Id); if(!cfg?.enabled) return;
  await fmEnsure(env);
  const o=await orderById(env,c.Id,rowId); if(!o||o.cancelled_at) return;
  const s=str(status).toLowerCase(), quiet={...deps, patchOrder:async()=>{}};       // the row is already right
  if(s==='shipped') await ship(env,quiet,c,cfg,o,{tracking:fields.tracking_number||'', url:fields.tracking_url||'', courier:fields.courier||''});
  else if(s==='delivered') await markDelivered(env,quiet,c,cfg,o);
  else if(s==='processing'&&o.stage==='order_placed'&&o.pay!=='cod') await payOk(env,quiet,c,o,'the Orders page');
  else if(s==='cancelled'||s==='canceled') await cancelOrder(env,quiet,c,o,{row:false});
}

/* ── Every minute ── */
export async function fmCron(env, deps, now=Date.now()){
  if(!env?.DB) return {};
  const on=await env.DB.prepare(`SELECT client_id FROM fmcg_config WHERE enabled=1`).all().then(r=>r.results||[]).catch(()=>[]);
  const out={reminded:0, checked:0, reorder:0}; if(!on.length) return out;
  await fmEnsure(env);
  const ids=on.map(r=>num(r.client_id)), IN=ids.join(','), clients=new Map();
  const client=async id=>{ if(!clients.has(id)) clients.set(id,await deps.getClient(env,String(id)).catch(()=>null)); return clients.get(id); };
  const each=async(rows,fn)=>{ for(const r of rows||[]) try{ const c=await client(num(r.client_id)), cfg=c&&await fmLoad(env,r.client_id); if(cfg?.enabled) await fn(r,c,cfg); }catch(e){ await deps.report(env,'fmcg job',e,{clientId:r.client_id}).catch(()=>{}); } };

  // 1. The one reminder. Claimed before anything is sent, so it can never go out twice.
  const due=await env.DB.prepare(`SELECT * FROM fmcg_chats WHERE client_id IN (${IN}) AND remind_at IS NOT NULL AND remind_at<=? ORDER BY remind_at LIMIT 30`).bind(iso(now)).all();
  await each(due.results,async(r,c,cfg)=>{
    const claim=await env.DB.prepare(`UPDATE fmcg_chats SET remind_at=NULL, reminded=1 WHERE client_id=? AND phone=? AND remind_at=? AND reminded=0`).bind(r.client_id,r.phone,r.remind_at).run();
    if(!claim.meta?.changes){ await env.DB.prepare(`UPDATE fmcg_chats SET remind_at=NULL WHERE client_id=? AND phone=? AND remind_at=?`).bind(r.client_id,r.phone,r.remind_at).run(); return; }
    if(!cfg.remind||now-Date.parse(r.remind_at)>6*3600e3) return;                     // hours late (an outage): better none
    const lead=await deps.getLead(env,r.client_id,{id:r.lead_id, phone:r.phone}); if(!lead||botOff(c,lead)||String(lead.Stage)==='human_handover') return;
    if(await staffLastAt(env,deps,r.client_id,r.phone,lead)>(Date.parse(J(r.state_json,{}).at||r.updated_at)||0)) return;
    if(!await deps.windowOpen(env,lead.Id)) return;
    const st=F.fmState(J(r.state_json,{}),now), {open}=await ordersOf(env,r.client_id,r.phone);
    const msg=F.fmReminder(st,{groups:await groupsOf(env,deps,r.client_id),cfg,order:st.step==='pay'?open:null,brand:brandOf(c)}); if(!msg) return;
    const next={...(msg.st||st), opts:st.opts, at:st.at};
    if(await sendOut(env,deps,c,{phone:r.phone, convId:r.conv_id||lead.ConversationID, leadId:lead.Id},[msg],next)) out.reminded++;
    await saveChat(env,r.client_id,r.phone,next,{remind:null});
  });

  // 2 and 3 are messages we start: daytime only (9 AM – 8 PM in India).
  const h=new Date(now+5.5*3600e3).getUTCHours(); if(h<9||h>=20) return out;
  const ship=await env.DB.prepare(`SELECT * FROM fmcg_orders WHERE client_id IN (${IN}) AND stage='shipped' AND cancelled_at IS NULL AND check_at IS NULL AND check_due_at<=? ORDER BY check_due_at LIMIT 20`).bind(iso(now)).all();
  await each(ship.results,async(r,c,cfg)=>{
    if(now-await staffLastAt(env,deps,r.client_id,r.phone,{Id:r.lead_id})<STAFF_QUIET_MS) return;      // our team is talking to them: later
    const claim=await env.DB.prepare(`UPDATE fmcg_orders SET check_at=? WHERE client_id=? AND order_row_id=? AND stage='shipped' AND check_at IS NULL`).bind(iso(now),r.client_id,r.order_row_id).run();
    if(!claim.meta?.changes) return;
    const lead=await deps.getLead(env,r.client_id,{id:r.lead_id, phone:r.phone}), o=shape(r), ask=why=>fmNeeds(env,r.client_id,r.phone,`Ask if order ${r.order_no} was delivered — ${why}`,'',{convId:r.conv_id, leadId:r.lead_id, name:r.name});
    if(c.bot_reply_disabled==='Yes'||c.active==='No'||lead?.OptOut==='Yes') return ask('automatic messages are off');
    const to={phone:r.phone, convId:r.conv_id||lead?.ConversationID||'', leadId:lead?.Id||r.lead_id};
    let sent=false;
    if(to.convId&&lead&&await deps.windowOpen(env,lead.Id)){
      const chat=F.fmState(J((await getChat(env,r.client_id,r.phone))?.state_json,{}),now);
      sent=await sendOut(env,deps,c,to,[{text:F.fmText(cfg,'delivery_check',{brand:brandOf(c), order:r.order_no}), options:[{title:F.fmText({lang:cfg.lang},'b_yes'), value:'FMD:yes'},{title:F.fmText({lang:cfg.lang},'b_no'), value:'FMD:no'}]}],chat);
      if(sent) await saveChat(env,r.client_id,r.phone,chat,{remind:null});
    }else if(cfg.tpl.delivery_check) sent=await template(env,deps,c,cfg,'delivery_check',o,lead);
    if(sent) out.checked++; else await ask(cfg.tpl.delivery_check?'the template could not be sent':'choose a WhatsApp template in Settings');
  });

  const again=await env.DB.prepare(`SELECT * FROM fmcg_orders WHERE client_id IN (${IN}) AND reorder_due_at IS NOT NULL AND reorder_due_at<=? AND reorder_at IS NULL AND cancelled_at IS NULL ORDER BY reorder_due_at LIMIT 20`).bind(iso(now)).all();
  await each(again.results,async(r,c,cfg)=>{
    if(now-await staffLastAt(env,deps,r.client_id,r.phone,{Id:r.lead_id})<STAFF_QUIET_MS) return;
    const claim=await env.DB.prepare(`UPDATE fmcg_orders SET reorder_at=? WHERE client_id=? AND order_row_id=? AND reorder_at IS NULL`).bind(iso(now),r.client_id,r.order_row_id).run();
    if(!claim.meta?.changes||!cfg.reorder||!cfg.tpl.reorder||c.bot_reply_disabled==='Yes'||c.active==='No') return;
    const {all}=await ordersOf(env,r.client_id,r.phone); if(all.some(x=>x.placed_at>r.placed_at)) return;      // they already ordered again
    const lead=await deps.getLead(env,r.client_id,{id:r.lead_id, phone:r.phone}); if(lead?.OptOut==='Yes'||lead?.Handover==='Yes') return;
    if(await template(env,deps,c,cfg,'reorder',shape(r),lead)) out.reorder++;
  });
  return out;
}
async function template(env, deps, c, cfg, kind, o, lead){
  const t=cfg.tpl[kind], name=o.details?.name||o.name||lead?.Name||'there', brand=brandOf(c);
  const params={delivery_check:[name,o.order_no,brand], review:[name,brand,cfg.review_link||await deps.reviewLink(env,c,o.lead_id).catch(()=>'')], reorder:[name,brand,o.items]}[kind].map(x=>str(x,300).replace(/\s+/g,' ')||'-');
  const r=await deps.sendTemplate(env,c,{phone:o.phone, leadId:lead?.Id||o.lead_id, name:t.name, lang:t.lang, params}).catch(e=>({ok:false,error:String(e?.message||e)}));
  if(!r?.ok) await deps.report(env,'fmcg template '+kind,new Error(r?.error||'not sent'),{clientId:c.Id, template:t.name}).catch(()=>{});
  return !!r?.ok;
}

/* ── Dashboard routes ── */
const QR_TYPES={'image/png':'png','image/jpeg':'jpg'}, QR_MAX=3*1024*1024;
export async function fmRoute(request, env, deps, url){
  const path=url.pathname.replace(/^\/fmcg/,''), json=deps.json;
  // The store's own payment QR: public (order page), only with its long random name.
  const qr=path.match(/^\/qr\/(\d+\/[A-Za-z0-9]{8,40}\.(?:png|jpg))$/);
  if(qr&&request.method==='GET'){ const o=await deps.getFile(env,'fmcgqr/'+qr[1]); return o?new Response(o.body,{headers:{'Content-Type':qr[1].endsWith('png')?'image/png':'image/jpeg','Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'}}):json({error:'Not found'},404); }
  const s=await deps.requireSession(request,env); if(!s) return json({error:'Invalid or expired session'},401);
  const c=await deps.getClient(env,String(s.cid)); if(!c) return json({error:'Account not found'},404);
  if(!deps.isEcom(c)) return json({error:'Switch on the Ecommerce module for this account first.'},403);
  const cid=num(c.Id), me=str(s.email||s.me).toLowerCase(), full=deps.fullAccess(c,me);
  await fmEnsure(env);
  const cfg=await fmLoad(env,cid,{fresh:true})||F.fmConfig({});
  const mine=async rows=>full?rows:(await deps.visibleOrders(env,{me,full:false},String(cid),rows.map(r=>({...r,customer_phone:r.phone}))));
  const post=request.method==='POST';

  if(path==='/data'&&request.method==='GET'){
    const since=iso(Date.now()-120*DAY);
    const [o,ch,products]=await Promise.all([
      env.DB.prepare(`SELECT * FROM fmcg_orders WHERE client_id=? AND placed_at>=? ORDER BY placed_at DESC LIMIT 1000`).bind(cid,since).all(),
      env.DB.prepare(`SELECT phone, conv_id, lead_id, name, step, state_json, reminded, needs_at, needs_why, needs_text, updated_at FROM fmcg_chats WHERE client_id=? AND (needs_at IS NOT NULL OR updated_at>=?) ORDER BY updated_at DESC LIMIT 400`).bind(cid,iso(Date.now()-14*DAY)).all(),
      deps.products(env,cid).catch(()=>null)]);
    const orders=await mine((o.results||[]).map(shape)), chats=await mine(ch.results||[]);
    if(!orders||!chats) return json({error:'Could not check which orders are yours — try again in a minute'},503);
    return json({ok:true, full, me, config:cfg, products_ok:!!products, image_read:deps.imageOn(c), bot_off:c.bot_reply_disabled==='Yes', whatsapp:!!(c.wa_phone_id&&c.wa_token), brand:brandOf(c),
      default_messages:{ml:F.fmDefaultMessages('ml'), en:F.fmDefaultMessages('en')},
      orders:orders.map(({lines_json,details_json,customer_phone,...x})=>x),
      chats:chats.map(({state_json,customer_phone,...x})=>({...x, lines:F.fmState(J(state_json,{})).lines})),
      products:(products||[]).map(p=>({id:num(p.Id??p.nocodb_id), name:p.name, size:p.size||'', price:num(p.price), currency:p.currency||'INR', stock:p.stock===''||p.stock==null?null:num(p.stock), image:p.image_url||'', status:p.status||''}))});
  }
  if(path==='/templates'&&request.method==='GET') return json(await deps.listTemplates(env,c));
  if(!post) return json({error:'Not found'},404);

  if(path==='/order'){
    const b=await request.json().catch(()=>({})), o=await orderById(env,cid,b.id);
    if(!o||o.cancelled_at) return json({error:'Order not found'},404);
    const seen=await mine([o]); if(!seen) return json({error:'Try again in a minute'},503); if(!seen.length) return json({error:'This order is assigned to someone else'},403);
    const lead=await deps.getLead(env,cid,{id:o.lead_id, phone:o.phone}).catch(()=>null), to={phone:o.phone, convId:o.conv_id||lead?.ConversationID||'', leadId:lead?.Id||o.lead_id};
    const canSend=!!to.convId&&!!lead&&lead.OptOut!=='Yes'&&await deps.windowOpen(env,lead.Id).catch(()=>false);
    const chat=F.fmState(J((await getChat(env,cid,o.phone))?.state_json,{})), keep=()=>saveChat(env,cid,o.phone,chat,{convId:to.convId, leadId:to.leadId});
    let told='';
    if(b.action==='pay_ok'){ await payOk(env,deps,c,o,me||'our team'); if(b.tell!==false&&canSend&&o.stage==='order_placed') told=await sendOut(env,deps,c,to,[{text:F.fmText(cfg,'paid',{order:o.order_no})}],chat)?'whatsapp':''; }
    else if(b.action==='pay_bad'){ if(!await setOrder(env,cid,o.order_row_id,{stage:'order_placed', pay:'', pay_ref:'', pay_image:'', pay_note:str('Payment not found — '+me,200), paid_at:null},['payment_done','order_placed'])) return json({error:'This order has already been shipped'},409);
      await patchRow(env,deps,cid,o,{status:'pending'}); await deps.markPaid?.(env,cid,o.order_row_id,false).catch(()=>{}); await stageLead(env,deps,cid,o,'order_placed',lead); }
    else if(b.action==='send_qr'){ if(o.stage!=='order_placed') return json({error:'This order is already paid'},409); if(!canSend) return json({error:'The customer has not written in the last 24 hours, so WhatsApp does not allow this message.'},409); if(!await sendOut(env,deps,c,to,fmPaySay(cfg,o),chat)) return json({error:'The message could not be sent'},502); told='whatsapp'; chat.step='pay'; await keep(); }
    else if(b.action==='cod'){ if(!await setOrder(env,cid,o.order_row_id,{pay:'cod'},['order_placed'])) return json({error:'This order is already paid'},409); await patchRow(env,deps,cid,o,{payment_method:'COD', status:'received'}); }
    else if(b.action==='ship'){
      const info={courier:str(b.courier,60), tracking:str(b.tracking,60), url:/^https?:\/\/\S+$/.test(str(b.url,400))?str(b.url,400):''};
      if(!await ship(env,deps,c,cfg,o,info,{lead})) return json({error:'This order has already been shipped'},409);
      if(b.tell!==false){
        const n={...o,...info,track_url:info.url};
        if(canSend) told=await sendOut(env,deps,c,to,[{text:F.fmText(cfg,'shipped',{order:o.order_no, track:trackText(cfg,n), courier:info.courier, tracking:info.tracking})}],chat)?'whatsapp':'';
        else if(o.order_row_id>0) told=await deps.statusTemplate(env,c,o.order_row_id,'shipped').catch(()=>false)?'template':'';
      }
    }
    else if(b.action==='delivered'){
      const r=await markDelivered(env,deps,c,cfg,o,lead); if(!r) return json({error:'Already marked as delivered'},409);
      if(b.tell!==false){ const rv=await reviewSay(env,deps,c,cfg,o);
        if(rv.link){ if(canSend) told=await sendOut(env,deps,c,to,rv.say,chat)?'whatsapp':''; else if(cfg.tpl.review&&lead?.OptOut!=='Yes') told=await template(env,deps,c,cfg,'review',o,lead)?'template':''; if(told) await markReviewAsked(env,deps,c,o,lead); } }
    }
    else if(b.action==='cancel'){ if(!await cancelOrder(env,deps,c,o)) return json({error:'Already cancelled'},409); }
    else return json({error:'Unknown action'},400);
    return json({ok:true, told, can_send:canSend});
  }
  if(path==='/done'){ const b=await request.json().catch(()=>({})), ph=fmPhone(b.phone); const seen=await mine([{phone:ph}]); if(!seen?.length) return json({error:'This chat is assigned to someone else'},403); await clearNeeds(env,cid,ph); return json({ok:true}); }

  if(!full) return json({error:'Only the owner or an admin can change these settings'},403);
  if(path==='/config'){
    const b=await request.json().catch(()=>({})), {qr_key,...rest}=b.config&&typeof b.config==='object'?b.config:{};
    const n=F.fmConfig({...cfg, ...rest, qr_key:b.remove_qr?'':cfg.qr_key}), warn=[];
    if(str(rest.upi_id)&&!n.upi_id) return json({error:'The UPI ID does not look right — it should be like name@bank'},400);
    for(const k of ['review_link','recipe_url']) if(str(rest[k])&&!n[k]) return json({error:'Links must start with https://'},400);
    if(n.enabled){ if(!n.qr_key&&!n.upi_id) warn.push('Add your payment QR or UPI ID — until then your team is asked to send the payment details.'); if(!n.tpl.delivery_check) warn.push('Choose the “did you receive it?” template — WhatsApp needs one after 24 hours.'); if(c.bot_reply_disabled==='Yes') warn.push('Bot Auto-Reply is off for this account, so the flow does not answer yet.'); if(!deps.imageOn(c)) warn.push('Photo reading is off — payment screenshots are accepted but not read; check each one yourself.'); }
    await saveConfig(env,cid,n,me); return json({ok:true, config:n, warnings:warn});
  }
  if(path==='/qr'){
    const f=(await request.formData().catch(()=>null))?.get('file'); if(!f||typeof f==='string') return json({error:'Choose the QR picture'},400);
    const buf=await f.arrayBuffer(), b=new Uint8Array(buf), type=b[0]===0x89&&b[1]===0x50?'image/png':b[0]===0xff&&b[1]===0xd8?'image/jpeg':'';
    if(!type) return json({error:'Use a PNG or JPG picture'},400); if(buf.byteLength>QR_MAX) return json({error:'The picture is too large — 3 MB at most'},400);
    const key=`fmcgqr/${cid}/${[...crypto.getRandomValues(new Uint8Array(12))].map(x=>x.toString(16).padStart(2,'0')).join('')}.${QR_TYPES[type]}`;
    if(!await deps.putFile(env,key,buf,type)) return json({error:'File storage is not set up on this server'},503);
    const n=F.fmConfig({...cfg, qr_key:key}); await saveConfig(env,cid,n,me); return json({ok:true, config:n});
  }
  if(path==='/template'){
    const b=await request.json().catch(()=>({})), p=F.fmTemplatePreset(b.kind, b.lang==='en'?'en':b.lang==='ml'?'ml':cfg.lang); if(!p) return json({error:'Unknown template'},400);
    const r=await deps.createTemplate(env,c,p); if(!r?.ok) return json({error:r?.error||'WhatsApp did not accept the template'},502);
    const n=F.fmConfig({...cfg, tpl:{...cfg.tpl,[b.kind]:{name:p.name,lang:p.language}}}); await saveConfig(env,cid,n,me);
    return json({ok:true, config:n, name:p.name, status:r.status||'PENDING'});
  }
  return json({error:'Not found'},404);
}
