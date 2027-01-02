// 🛍️ Ecom CRM — the server half of the store skin (frontend/ecom-crm.html, custom_dashboard 'ecom-crm').
//
// Orders, products, the chat flow and the inbox are the Ecom module's own and are not touched here.
// This file adds what the skin needs on top, in its own D1 tables (ecrm_*, migrations/0159), so an
// account that doesn't use the skin has no rows and nothing about it changes:
//   ecrm_config         store costs, customer groups, "post to the books"
//   ecrm_product_costs  what each product costs the store
//   ecrm_order_money    per order: paid?, courier / packing cost, fee, return, refund, delivered day
//   ecrm_customers      per customer: tags, note, next action, the baby details staff corrected
//   ecrm_book_orders    delivered orders as the general ledger posts them (only while books_on)
// Expenses are the Accounting module's own rows (accounting_expenses): one list, never two.
//
// Costs here are the store's own estimates per order. They give profit in the skin and are NOT
// posted: the books get the sale, the money received and the return; what the store spends reaches
// them as expenses and bills, so a cost is never counted twice.
//
// Routes (dashboard session; the account comes from the session, never the request):
//   GET  /ecom-crm/data            orders with their money, product costs, customers, expenses, settings
//   GET  /ecom-crm/babies?cursor=  baby details the bot already learned (read only, KV baby_profile)
//   POST /ecom-crm/order           {id, …}          payment, costs, return
//   POST /ecom-crm/cod/settle      {ids, date, ref} the courier paid these COD orders
//   POST /ecom-crm/cost            {product_id, name, cost}
//   POST /ecom-crm/customer        {phone, …}
//   POST /ecom-crm/expense         {date, category, amount, …}
//   POST /ecom-crm/config          {…}
import {onceForKey} from './isolate-once.js';

const r2=n=>Math.round((Number(n)||0)*100)/100;
const num=v=>{ const n=Number(v); return Number.isFinite(n)?n:0; };
const str=(v,max=200)=>String(v??'').trim().slice(0,max);
const low=v=>String(v??'').trim().toLowerCase();
const today=()=>new Date().toISOString().slice(0,10);
const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&&!isNaN(Date.parse(v+'T00:00:00Z'));
const J=(s,d)=>{ try{ const v=JSON.parse(s||''); return v&&typeof v==='object'?v:d; }catch(e){ return d; } };

export const ECRM_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS ecrm_config (client_id INTEGER PRIMARY KEY, config_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT, updated_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS ecrm_product_costs (client_id INTEGER NOT NULL, product_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', cost REAL NOT NULL DEFAULT 0, updated_at TEXT, updated_by TEXT, PRIMARY KEY (client_id, product_id))`,
  `CREATE TABLE IF NOT EXISTS ecrm_order_money (client_id INTEGER NOT NULL, order_row_id INTEGER NOT NULL, pay_state TEXT NOT NULL DEFAULT '', paid_at TEXT, settle_ref TEXT, courier TEXT, ship_cost REAL, pack_cost REAL, fee REAL, product_cost REAL, delivered_at TEXT, return_kind TEXT NOT NULL DEFAULT '', returned_at TEXT, return_reason TEXT, refund REAL, restocked INTEGER NOT NULL DEFAULT 0, updated_at TEXT, updated_by TEXT, PRIMARY KEY (client_id, order_row_id))`,
  `CREATE TABLE IF NOT EXISTS ecrm_customers (client_id INTEGER NOT NULL, phone_key TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', next_at TEXT, next_note TEXT NOT NULL DEFAULT '', baby_json TEXT NOT NULL DEFAULT '', no_promo INTEGER NOT NULL DEFAULT 0, updated_at TEXT, updated_by TEXT, PRIMARY KEY (client_id, phone_key))`,
  `CREATE TABLE IF NOT EXISTS ecrm_book_orders (client_id INTEGER NOT NULL, order_row_id INTEGER NOT NULL, order_no TEXT NOT NULL DEFAULT '', customer TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT '', total REAL NOT NULL DEFAULT 0, sale_date TEXT NOT NULL, paid_at TEXT, returned_at TEXT, refund REAL NOT NULL DEFAULT 0, PRIMARY KEY (client_id, order_row_id))`,
];
const _ready=new WeakMap();
export function ecrmEnsure(env){
  return onceForKey(_ready, env.DB, async()=>{ for(const s of ECRM_SCHEMA) await env.DB.prepare(s).run(); return true; });
}

export const ECRM_DEFAULTS={ship_cost:0, pack_cost:0, cod_fee:0, gateway_pct:0, vip_spend:5000, inactive_days:60, books_on:false, books_from:'', tax_rate:0};
export function ecrmConfig(raw){
  const c={...ECRM_DEFAULTS, ...J(raw,{})};
  for(const k of ['ship_cost','pack_cost','cod_fee','vip_spend']) c[k]=Math.max(0, r2(c[k]));
  c.gateway_pct=Math.min(100, Math.max(0, num(c.gateway_pct)));
  c.tax_rate=Math.min(50, Math.max(0, num(c.tax_rate)));
  c.inactive_days=Math.min(730, Math.max(7, Math.round(num(c.inactive_days))||60));
  c.books_on=c.books_on===true; c.books_from=isDay(c.books_from)?c.books_from:'';
  return c;
}

/* ── One order's money (pure) ── */
export const ecrmIsCod=o=>/\bcod\b|cash\s*on\s*delivery/i.test(String(o?.payment_method||''));
// "2x Princess Baby Set (Pink) | name: Aira" / "Princess Baby Set x2" / line_items_json → [{name, sku, qty}]
export function ecrmItems(o){
  const li=J(o?.line_items_json,null);
  if(Array.isArray(li)&&li.length) return li.map(x=>({name:str(x.title||x.name), sku:str(x.sku), qty:Math.max(1, num(x.quantity)||1)}));
  return String(o?.items||'').split(/\n|;|,(?=\s*\d+\s*[x×]\s)/i).map(s=>s.split('|')[0].trim()).filter(Boolean).map(h=>{
    let m;
    if((m=h.match(/^(\d+)\s*[x×]\s+(.+)$/i))) return {name:m[2].trim(), sku:'', qty:Number(m[1])||1};
    if((m=h.match(/^(.+?)\s*[x×]\s*(\d+)$/i))) return {name:m[1].trim(), sku:'', qty:Number(m[2])||1};
    return {name:h, sku:'', qty:1};
  });
}
// The product an order line is about: same SKU, same name, else the longest product name inside it.
export function ecrmMatchProduct(item, products){
  const sku=low(item.sku), name=low(item.name);
  if(sku){ const p=products.find(x=>low(x.sku)===sku); if(p) return p; }
  if(!name) return null;
  const exact=products.find(p=>low(p.name)===name); if(exact) return exact;
  let best=null;
  for(const p of products){ const n=low(p.name); if(n.length>=4&&name.includes(n)&&(!best||n.length>low(best.name).length)) best=p; }
  return best;
}
const DEAD=new Set(['cancelled','canceled','refunded','failed']);
// state: draft | cancelled | returned | paid | cod_due (delivered, courier hasn't paid) | cod_open | unpaid
export function ecrmOrderMoney(o, m={}, {products=[], costs={}, cfg=ECRM_DEFAULTS, counts=true}={}){
  const status=low(o.status), total=r2(o.total), cod=ecrmIsCod(o);
  const auto=low(o.financial_status)==='paid'||/whatsapp pay/i.test(String(o.payment_method||''));
  const paid=m.pay_state==='paid'||(m.pay_state!=='unpaid'&&auto);
  const back=!!m.return_kind;
  let state;
  if(status==='draft'||status==='collecting'||(!counts&&!DEAD.has(status))) state='draft';
  else if(DEAD.has(status)&&!back) state='cancelled';
  else if(back) state='returned';
  else if(paid) state='paid';
  else if(cod) state=status==='delivered'?'cod_due':'cod_open';
  else state='unpaid';
  const live=state!=='draft'&&state!=='cancelled';
  const refund=back?Math.min(total, m.refund==null?total:Math.max(0, r2(m.refund))):0;
  const net=live?r2(total-refund):0;
  const missing=[]; let product=0;
  if(m.product_cost!=null) product=r2(m.product_cost);
  else for(const it of ecrmItems(o)){
    const p=ecrmMatchProduct(it, products), c=p?costs[p.Id]:null;
    if(c==null) missing.push(it.name); else product=r2(product+c*it.qty);
  }
  if(back&&m.restocked) product=0;      // it is back on the shelf
  const ship=m.ship_cost==null?cfg.ship_cost:r2(m.ship_cost), pack=m.pack_cost==null?cfg.pack_cost:r2(m.pack_cost);
  const fee=m.fee!=null?r2(m.fee):cod?cfg.cod_fee:r2(total*cfg.gateway_pct/100);
  const cost=live?r2(product+ship+pack+fee):0;
  return {state, cod, paid, net, refund, product_cost:live?product:0, ship_cost:live?ship:0, pack_cost:live?pack:0, fee:live?fee:0, cost,
    profit:r2(net-cost), cost_missing:live?missing:[]};
}

/* ── The books (accounting-core.js loadSources / buildDesiredEntries) ── */
// null for every account that hasn't switched it on. A failed read throws, like every other source:
// "nothing to post" would void entries that are already there.
export async function ecrmAccSources(env, clientId){
  let row;
  try{ row=await env.DB.prepare(`SELECT config_json FROM ecrm_config WHERE client_id=?`).bind(clientId).first(); }
  catch(e){ if(/no such table/i.test(String(e.message))) return null; throw e; }
  const cfg=ecrmConfig(row?.config_json);
  if(!cfg.books_on||!cfg.books_from) return null;
  const {results}=await env.DB.prepare(`SELECT * FROM ecrm_book_orders WHERE client_id=? AND sale_date>=?`).bind(clientId, cfg.books_from).all();
  return {cfg, orders:results||[]};
}
export function ecrmAccEntries(S, ctx, H){
  const K=ctx.byKey, out=[];
  const inc=S.cfg.tax_rate;
  const taxOf=v=>inc?r2(v*inc/(100+inc)):0;
  for(const o of S.orders){
    const total=r2(o.total); if(!(total>0)) continue;
    const rate=H.fx(o.currency, o.sale_date), who=H.party('customer', o.customer), no=o.order_no||o.order_row_id, x={currency:o.currency, fx:rate};
    const later=d=>isDay(d)&&d>o.sale_date?d:o.sale_date;   // paid ahead: received on the sale's day
    const sale=H.newEntry('ecom_sale', o.order_row_id, o.sale_date, `Order ${no}`, x), tax=taxOf(total);
    H.dr(sale, K.AR, total*rate, who); H.cr(sale, K.SALES, (total-tax)*rate, who); H.cr(sale, K.TAX_OUT, tax*rate); out.push(sale);
    if(o.paid_at){ const e=H.newEntry('ecom_receipt', o.order_row_id, later(o.paid_at), `Payment for order ${no}`, x);
      H.dr(e, K.UNDEPOSITED, total*rate); H.cr(e, K.AR, total*rate, who); out.push(e); }
    const back=r2(o.refund);
    if(o.returned_at&&back>0){
      const t=taxOf(back), e=H.newEntry('ecom_return', o.order_row_id, later(o.returned_at), `Return of order ${no}`, x);
      H.dr(e, K.SALES_RETURNS, (back-t)*rate, who); H.dr(e, K.TAX_OUT, t*rate); H.cr(e, K.AR, back*rate, who); out.push(e);
      if(o.paid_at){ const f=H.newEntry('ecom_refund', o.order_row_id, later(o.returned_at), `Refund for order ${no}`, x);
        H.dr(f, K.AR, back*rate, who); H.cr(f, K.UNDEPOSITED, back*rate); out.push(f); }
    }
  }
  return out;
}

/* ── Data ── */
async function all(env, sql, ...b){ const {results}=await env.DB.prepare(sql).bind(...b).all(); return results||[]; }
async function batch(env, stmts){ for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i,i+50)); }
const cfgOf=async(env,cid)=>ecrmConfig((await env.DB.prepare(`SELECT config_json FROM ecrm_config WHERE client_id=?`).bind(cid).first())?.config_json);

// The day a delivered order was delivered: kept the first time it is seen delivered. NocoDB's own
// "last changed" is the closest record of it; staff can correct the day on the order.
export function ecrmDeliveredDay(o){ for(const v of [o.UpdatedAt, o.order_date, o.CreatedAt]){ const d=String(v||'').slice(0,10); if(isDay(d)) return d; } return today(); }

async function loadAll(env, deps, cid){
  const [oT,pT]=await Promise.all([deps.resolveTable(env,cid,'orders'), deps.resolveTable(env,cid,'products')]);
  const [cfg, orders, products, costRows, moneyRows]=await Promise.all([
    cfgOf(env,cid), oT?deps.readOrders(env,oT,cid):[], pT?deps.readOrders(env,pT,cid):[],
    all(env,`SELECT product_id, cost FROM ecrm_product_costs WHERE client_id=?`,cid), all(env,`SELECT * FROM ecrm_order_money WHERE client_id=?`,cid)]);
  if(!orders||!products) throw Object.assign(new Error('Could not read the store just now — try again in a minute'),{status:503});
  return {oT, cfg, orders, products, costs:Object.fromEntries(costRows.map(r=>[r.product_id,num(r.cost)])), money:new Map(moneyRows.map(r=>[Number(r.order_row_id),r]))};
}
const moneyFor=(deps,S,o)=>ecrmOrderMoney(o, S.money.get(Number(o.Id))||{}, {products:S.products, costs:S.costs, cfg:S.cfg, counts:deps.isConversion(o)});

async function stampDelivered(env, cid, S){
  const at=new Date().toISOString(), stmts=[];
  for(const o of S.orders){
    if(low(o.status)!=='delivered') continue;
    const m=S.money.get(Number(o.Id)); if(m?.delivered_at) continue;
    const day=ecrmDeliveredDay(o);
    S.money.set(Number(o.Id), {...(m||{pay_state:'', return_kind:''}), delivered_at:day});
    stmts.push(env.DB.prepare(`INSERT INTO ecrm_order_money (client_id, order_row_id, delivered_at, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id, order_row_id) DO UPDATE SET delivered_at=COALESCE(delivered_at, excluded.delivered_at)`).bind(cid, Number(o.Id), day, at));
  }
  await batch(env, stmts);
}
// Delivered orders → ecrm_book_orders. An order that is no longer a sale is taken out; one that just
// wasn't in this read stays, unless it is confirmed deleted — a short read must not void entries.
async function syncBooks(env, deps, cid, S, home){
  if(!S.cfg.books_on) return;
  const have=new Map((await all(env,`SELECT * FROM ecrm_book_orders WHERE client_id=?`,cid)).map(r=>[Number(r.order_row_id),r]));
  const stmts=[], seen=new Set();
  const drop=id=>stmts.push(env.DB.prepare(`DELETE FROM ecrm_book_orders WHERE client_id=? AND order_row_id=?`).bind(cid,id));
  for(const o of S.orders){
    const id=Number(o.Id), m=S.money.get(id)||{}, $=moneyFor(deps,S,o); seen.add(id);
    const sold=m.delivered_at&&(low(o.status)==='delivered'||m.return_kind==='returned')&&$.state!=='draft'&&$.state!=='cancelled';
    if(!sold){ if(have.has(id)) drop(id); continue; }
    const row={order_no:str(o.order_id,60), customer:str(o.customer_name||o.customer_phone,140), currency:str(o.currency,3).toUpperCase()||home, total:r2(o.total), sale_date:m.delivered_at,
      paid_at:$.paid?(m.paid_at||m.delivered_at):null, returned_at:m.return_kind?(m.returned_at||m.delivered_at):null, refund:$.refund};
    const h=have.get(id);
    if(h&&Object.keys(row).every(k=>(h[k]??null)===(row[k]??null))) continue;
    stmts.push(env.DB.prepare(`INSERT INTO ecrm_book_orders (client_id, order_row_id, order_no, customer, currency, total, sale_date, paid_at, returned_at, refund) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(client_id, order_row_id) DO UPDATE SET order_no=excluded.order_no, customer=excluded.customer, currency=excluded.currency, total=excluded.total, sale_date=excluded.sale_date, paid_at=excluded.paid_at, returned_at=excluded.returned_at, refund=excluded.refund`)
      .bind(cid,id,row.order_no,row.customer,row.currency,row.total,row.sale_date,row.paid_at,row.returned_at,row.refund));
  }
  for(const id of [...have.keys()].filter(i=>!seen.has(i)).slice(0,20)) if(await deps.orderGone(env, S.oT, cid, id)) drop(id);
  await batch(env, stmts);
}

export const ECRM_STOCK_CATEGORY='Stock purchase';
async function getData(env, deps, v){
  const cid=Number(v.payload.cid);
  const S=await loadAll(env, deps, cid);
  if(v.full){ await stampDelivered(env, cid, S); await syncBooks(env, deps, cid, S, str(v.c.deal_currency,3).toUpperCase()||'INR'); }
  const mine=await deps.visibleOrders(env, {me:v.me, full:v.full}, String(cid), S.orders);
  if(!mine) throw Object.assign(new Error('Could not check which orders are yours — try again in a minute'),{status:503});
  const orders=mine.map(o=>{
    const $=moneyFor(deps,S,o), m=S.money.get(Number(o.Id))||{};
    const pub={state:$.state, cod:$.cod, paid:$.paid, net:$.net, refund:$.refund, paid_at:m.paid_at||'', courier:m.courier||'', settle_ref:m.settle_ref||'', delivered_at:m.delivered_at||'', return_kind:m.return_kind||'', returned_at:m.returned_at||'', return_reason:m.return_reason||'', restocked:!!m.restocked};
    // What an order costs and earns is for the owner / admins only.
    return {...o, money:v.full?{...$, ...pub, set:{ship_cost:m.ship_cost??null, pack_cost:m.pack_cost??null, fee:m.fee??null, product_cost:m.product_cost??null}}:pub};
  });
  const phones=v.full?null:await deps.myPhones(env, String(cid), v.me);
  if(!v.full) for(const o of mine) phones?.add(deps.phoneKey(o.customer_phone));
  const customers=(await all(env,`SELECT * FROM ecrm_customers WHERE client_id=?`,cid)).filter(r=>v.full||phones?.has(r.phone_key))
    .map(r=>({phone_key:r.phone_key, tags:r.tags?r.tags.split(','):[], note:r.note, next_at:r.next_at||'', next_note:r.next_note, baby:J(r.baby_json,null), no_promo:!!r.no_promo}));
  const products=S.products.map(p=>({Id:p.Id, name:p.name, sku:p.sku||'', price:num(p.price), currency:p.currency||'', stock:p.stock??null, status:p.status||'', category:p.category||'', age_group:p.age_group||'', fabric_type:p.fabric_type||'', image_url:p.image_url||'', ...(v.full?{cost:S.costs[p.Id]??null}:{})}));
  let expenses=[];
  if(v.full){
    const since=new Date(Date.now()-400*864e5).toISOString().slice(0,10);
    try{ expenses=(await all(env,`SELECT id, expense_date, category, vendor, description, amount, currency FROM accounting_expenses WHERE client_id=? AND expense_date>=? AND COALESCE(status,'')<>'deleted' ORDER BY expense_date DESC, id DESC LIMIT 1000`,cid,since)); }
    catch(e){ if(!/no such table/i.test(String(e.message))) throw e; }
  }
  return {ok:true, full:v.full, me:v.me, orders, products, customers, expenses, config:v.full?S.cfg:{vip_spend:S.cfg.vip_spend, inactive_days:S.cfg.inactive_days},
    accounting:v.full?await deps.accountingOn(env, cid):false};
}

// What the chat flow already remembers about each customer's baby. Read only: the bot's own memory
// is never written from here. Its stored age is as of the day the customer said it.
async function getBabies(env, deps, v, url){
  if(!env.KV?.list) return {ok:true, babies:[], cursor:''};
  const cid=Number(v.payload.cid), prefix=`baby_profile:${cid}:`;
  const phones=v.full?null:await deps.myPhones(env, String(cid), v.me);
  if(!v.full&&!phones) throw Object.assign(new Error('Could not check which customers are yours — try again in a minute'),{status:503});
  const page=await env.KV.list({prefix, limit:100, cursor:url.searchParams.get('cursor')||undefined});
  const keys=(page.keys||[]).filter(k=>v.full||phones.has(deps.phoneKey(k.name.slice(prefix.length))));
  const babies=(await Promise.all(keys.map(async k=>{
    const d=J(await env.KV.get(k.name).catch(()=>null),null); if(!d?.profile) return null;
    return {phone_key:deps.phoneKey(k.name.slice(prefix.length)), ...d.profile, age_at:d.ageAt?new Date(Number(d.ageAt)).toISOString().slice(0,10):''};
  }))).filter(Boolean);
  return {ok:true, babies, cursor:page.list_complete?'':(page.cursor||'')};
}

/* ── Writes ── */
const bad=(m,s=400)=>Object.assign(new Error(m),{status:s});
const cost=(b,k)=>{ if(b[k]===null||b[k]==='') return null; const n=Number(b[k]); if(!Number.isFinite(n)||n<0) throw bad('Enter an amount of 0 or more'); return r2(n); };
const COST_KEYS=['ship_cost','pack_cost','fee','product_cost'];

async function upsertMoney(env, cid, id, set, me){
  const row={...set, updated_at:new Date().toISOString(), updated_by:me}, k=Object.keys(row);
  await env.DB.prepare(`INSERT INTO ecrm_order_money (client_id, order_row_id, ${k.join(', ')}) VALUES (?,?,${k.map(()=>'?').join(',')}) ON CONFLICT(client_id, order_row_id) DO UPDATE SET ${k.map(x=>`${x}=excluded.${x}`).join(', ')}`).bind(cid,id,...k.map(x=>row[x])).run();
}
async function orderOf(env, deps, v, id){
  const cid=String(v.payload.cid), table=await deps.resolveTable(env, cid, 'orders');
  const o=table&&id?await deps.getOrder(env, table, cid, id):null;
  if(!o) throw bad('Order not found',404);
  const ok=await deps.visibleOrders(env, {me:v.me, full:v.full}, cid, [o]);
  if(!ok) throw bad('Could not check this order — try again in a minute',503);
  if(!ok.length) throw bad('This order is assigned to someone else',403);
  return o;
}
async function saveOrder(env, deps, v, b){
  const cid=Number(v.payload.cid), id=parseInt(b.id,10), o=await orderOf(env, deps, v, id), set={};
  if('pay_state' in b){ if(!['','paid','unpaid'].includes(b.pay_state)) throw bad('Unknown payment status'); set.pay_state=b.pay_state; set.paid_at=b.pay_state==='paid'?(isDay(b.paid_at)?b.paid_at:today()):null; }
  if('courier' in b) set.courier=str(b.courier,80);
  if('return_kind' in b){
    if(!['','returned','refused'].includes(b.return_kind)) throw bad('Unknown return type');
    set.return_kind=b.return_kind; set.returned_at=b.return_kind?(isDay(b.returned_at)?b.returned_at:today()):null;
    set.return_reason=b.return_kind?str(b.return_reason,300):null; set.restocked=b.return_kind&&b.restocked?1:0;
    set.refund=b.return_kind==='returned'?cost(b,'refund'):null;     // refused at the door: nothing was sold
    if(set.refund!=null&&set.refund>r2(o.total)) throw bad('The refund is more than the order total');
  }
  if(COST_KEYS.some(k=>k in b)||'delivered_at' in b){
    if(!v.full) throw bad('Only the owner or an admin can change costs and dates',403);
    for(const k of COST_KEYS) if(k in b) set[k]=cost(b,k);
    if('delivered_at' in b){ if(b.delivered_at&&!isDay(b.delivered_at)) throw bad('Enter the delivery date'); set.delivered_at=b.delivered_at||null; }
  }
  if(!Object.keys(set).length) throw bad('Nothing to save');
  await upsertMoney(env, cid, id, set, v.me);
  return {ok:true};
}
async function settleCod(env, deps, v, b){
  const cid=Number(v.payload.cid), ids=[...new Set((Array.isArray(b.ids)?b.ids:[]).map(Number).filter(Boolean))];
  if(!ids.length) throw bad('Pick the orders the courier paid for');
  if(ids.length>200) throw bad('Up to 200 orders at a time');
  if(!isDay(b.date)) throw bad('Enter the date the money came in');
  const S=await loadAll(env, deps, cid), by=new Map(S.orders.map(o=>[Number(o.Id),o])), done=[], skipped=[];
  let total=0;
  for(const id of ids){
    const o=by.get(id), $=o&&moneyFor(deps,S,o);
    if(!$||!$.cod||!['cod_due','cod_open'].includes($.state)){ skipped.push(id); continue; }
    await upsertMoney(env, cid, id, {pay_state:'paid', paid_at:b.date, settle_ref:str(b.ref,80)}, v.me);
    done.push(id); total=r2(total+num(o.total));
  }
  return {ok:true, settled:done.length, skipped, total};
}
async function saveCost(env, deps, v, b){
  const cid=Number(v.payload.cid), id=parseInt(b.product_id,10); if(!id) throw bad('Product not found',404);
  const c=cost(b,'cost');
  if(c==null) await env.DB.prepare(`DELETE FROM ecrm_product_costs WHERE client_id=? AND product_id=?`).bind(cid,id).run();
  else await env.DB.prepare(`INSERT INTO ecrm_product_costs (client_id, product_id, name, cost, updated_at, updated_by) VALUES (?,?,?,?,?,?) ON CONFLICT(client_id, product_id) DO UPDATE SET name=excluded.name, cost=excluded.cost, updated_at=excluded.updated_at, updated_by=excluded.updated_by`).bind(cid,id,str(b.name),c,new Date().toISOString(),v.me).run();
  return {ok:true};
}
async function saveCustomer(env, deps, v, b){
  const cid=Number(v.payload.cid), key=deps.phoneKey(b.phone); if(!key) throw bad('This customer has no phone number');
  if(!v.full){
    const phones=await deps.myPhones(env, String(cid), v.me);
    if(!phones) throw bad('Could not check this customer — try again in a minute',503);
    if(!phones.has(key)) throw bad('This customer is assigned to someone else',403);
  }
  const set={};
  if('tags' in b) set.tags=[...new Set((Array.isArray(b.tags)?b.tags:[]).map(t=>str(t,30).replace(/,/g,' ')).filter(Boolean))].slice(0,20).join(',');
  if('note' in b) set.note=str(b.note,2000);
  if('next_at' in b){ if(b.next_at&&!isDay(b.next_at)) throw bad('Enter the follow-up date'); set.next_at=b.next_at||null; }
  if('next_note' in b) set.next_note=str(b.next_note,300);
  if('no_promo' in b) set.no_promo=b.no_promo?1:0;
  if('baby' in b){
    if(!b.baby) set.baby_json='';
    else{
      const born=isDay(b.baby.born)?b.baby.born:'';
      if(born&&born>new Date(Date.now()+300*864e5).toISOString().slice(0,10)) throw bad('Check the birth date');
      set.baby_json=JSON.stringify({name:str(b.baby.name,60), born, gender:['Girl','Boy'].includes(b.baby.gender)?b.baby.gender:'', occasion:str(b.baby.occasion,60)});
    }
  }
  if(!Object.keys(set).length) throw bad('Nothing to save');
  const row={...set, updated_at:new Date().toISOString(), updated_by:v.me}, k=Object.keys(row);
  await env.DB.prepare(`INSERT INTO ecrm_customers (client_id, phone_key, ${k.join(', ')}) VALUES (?,?,${k.map(()=>'?').join(',')}) ON CONFLICT(client_id, phone_key) DO UPDATE SET ${k.map(x=>`${x}=excluded.${x}`).join(', ')}`).bind(cid,key,...k.map(x=>row[x])).run();
  return {ok:true};
}
async function saveExpense(env, deps, v, b){
  const cid=Number(v.payload.cid), amount=r2(b.amount), cat=str(b.category,60);
  if(!(amount>0)) throw bad('Enter the amount'); if(!cat) throw bad('Pick a category'); if(!isDay(b.date)) throw bad('Enter the date');
  const cur=str(b.currency,3).toUpperCase()||str(v.c.deal_currency,3).toUpperCase()||'INR';
  const r=await env.DB.prepare(`INSERT INTO accounting_expenses (client_id, expense_account, expense_account_name, amount, currency, expense_date, category, vendor, description, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,'unsynced',?)`)
    .bind(cid, cat, cat, amount, cur, b.date, cat, str(b.vendor,140)||null, str(b.note,300)||null, new Date().toISOString()).run();
  const id=r?.meta?.last_row_id;
  // The approval rule of the Accounting module applies here too.
  await deps.onExpense(env, cid, id, v.me).catch(e=>deps.report(env,'ecom-crm expense approval',e,{clientId:cid}));
  return {ok:true, id};
}
async function saveConfig(env, deps, v, b){
  const cid=Number(v.payload.cid), was=await cfgOf(env,cid), next={...was};
  for(const k of Object.keys(ECRM_DEFAULTS)) if(k in b) next[k]=b[k];
  if(next.books_on===true){
    if(!was.books_on&&!await deps.accountingOn(env,cid)) throw bad('Switch on the Accounting module for this account first');
    if(!isDay(next.books_from)) throw bad('Pick the date to post orders from');
  }
  const cfg=ecrmConfig(JSON.stringify(next));
  await env.DB.prepare(`INSERT INTO ecrm_config (client_id, config_json, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at, updated_by=excluded.updated_by`).bind(cid,JSON.stringify(cfg),new Date().toISOString(),v.me).run();
  return {ok:true, config:cfg};
}

const POSTS={'/ecom-crm/order':[saveOrder,false], '/ecom-crm/customer':[saveCustomer,false], '/ecom-crm/cod/settle':[settleCod,true],
  '/ecom-crm/cost':[saveCost,true], '/ecom-crm/expense':[saveExpense,true], '/ecom-crm/config':[saveConfig,true]};
export async function ecrmHandleRoute(request, env, deps, url){
  const p=url.pathname, get=request.method==='GET'&&['/ecom-crm/data','/ecom-crm/babies'].includes(p), post=request.method==='POST'&&POSTS[p];
  if(!get&&!post) return null;
  const payload=await deps.requireSession(request, env), me=low(payload?.email);
  if(!payload||!me) return deps.json({error:'Sign in again to open your store'}, 401);
  if(!env.DB) return deps.json({error:'Database not configured'}, 500);
  const c=await deps.getClient(env, payload.cid);
  if(!c) return deps.json({error:'Account not found'}, 404);
  if(!deps.isEcom(c)) return deps.json({error:'The Ecommerce module is not on for this account'}, 403);
  const v={payload, c, me, full:deps.fullAccess(c, me)};
  try{
    await ecrmEnsure(env);
    if(get) return deps.json(p.endsWith('/data')?await getData(env,deps,v):await getBabies(env,deps,v,url));
    if(post[1]&&!v.full) return deps.json({error:'Only the owner or an admin can do this'}, 403);
    return deps.json(await post[0](env, deps, v, await request.json().catch(()=>({}))));
  }catch(e){
    if(e.status) return deps.json({error:e.message}, e.status);
    await deps.report(env, 'ecom-crm '+p, e, {clientId:payload.cid});
    return deps.json({error:'Something went wrong — try again in a minute'}, 500);
  }
}
