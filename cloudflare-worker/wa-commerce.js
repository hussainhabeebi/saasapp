// ── WhatsApp Shop (Ecom → 🛍️ WhatsApp Shop) ──────────────────────────────────────────────────────
// Shopping inside WhatsApp, built on the client's own Ecom Products and Orders (which, for a
// Shopify-connected store, are the Shopify catalog and orders — see shopify-sync.js):
//   1. Catalog   — every active Ecom product is pushed to the client's Meta catalog (Commerce
//                  Manager) as one item, retailer_id `lv_<Ecom product Id>`, then the catalog is
//                  linked to the WhatsApp number with the cart switched on.
//   2. Browse    — the AI assistant answers "show me your collection / catalogue" with a WhatsApp
//                  multi-product message (tap a product → photos, price, Add to cart), grouped by
//                  category; staff can also send it from Ecom.
//   3. Cart      — a customer's "Place order" arrives as a WhatsApp `order` message. Chatwoot (the
//                  inbox every other message goes through) drops that payload's content — the same
//                  Chatwoot gap the Native Forms module works around (chatwoot/chatwoot#13970) — so
//                  carts need the relay below. The cart becomes an Ecom order (status pending),
//                  or, for a Shopify store set to "Shopify checkout", a Shopify cart link.
//   4. Pay       — Cash on delivery, WhatsApp Pay (India: an order_details "Review and pay" message
//                  through the Razorpay/PayU configuration set up in WhatsApp Manager — the payment
//                  status webhook marks the order paid), or the Shopify checkout link.
// Relay: Meta lets a WABA override its webhook URL for this app (POST /{waba}/subscribed_apps with
// override_callback_uri). With carts on, this number's webhooks come to /wa/shop/webhook/<client>,
// which forwards every request byte-for-byte to the client's Chatwoot WhatsApp webhook FIRST (so the
// inbox, bot and agents keep working exactly as before) and only then reads `order` messages and
// payment statuses. A failed forward answers 502 so Meta retries; cart processing is idempotent on
// the WhatsApp message id. Turning carts off removes the override.
// Built from Meta's published Cloud API / Catalog Batch API docs and not verified against a live
// Meta account yet, same as Native Forms — check one real cart end to end before relying on it.
//
// This file imports nothing from worker.js; worker.js passes helpers in as `deps`
// (WA_SHOP_DEPS): { json, requireSession, getClientById, ncFetch, patchClientFields,
//   ensureClientColumns, ecomResolveTable, ecomListClientRows, ecomListActiveProducts,
//   ensureEcomOrderFields(env, tableId), resolveMetaCredentials, verifyMetaWebhookSignature,
//   hmacSignB64, shopifyFetch, resolveImageUrl, reportOpsError, sendChatwootNote(env, c, convId, text) }

import {BSHOP_BUTTONS,babyShopText,babyShopSummaryText,babyShopConfirmedText,babyShopShippedText,babyShopNextStep,babyShopStepPrompt,babyShopIsOpen} from './ecom-babyshop.js';

export const WA_SHOP_GRAPH='https://graph.facebook.com/v21.0';
export const WA_SHOP_CONFIG_FIELD='wa_shop_config';
export const WA_SHOP_TOKEN_FIELD='wa_shop_catalog_token';
export const WA_SHOP_TAKEN_BY='whatsapp_cart';
export const WA_SHOP_PAYMENT_MODES=['cod','whatsapp_pay','shopify_checkout'];
export const WA_SHOP_GATEWAYS=['razorpay','payu','billdesk','zaakpay'];
const RID_PREFIX='lv_';

const num=v=>{ const n=Number(v); return Number.isFinite(n)?n:0; };
const digits=v=>String(v||'').replace(/\D/g,'');

export function waShopConfig(c){
  let cfg={}; try{ cfg=JSON.parse(c?.[WA_SHOP_CONFIG_FIELD]||'{}')||{}; }catch(e){}
  return {
    catalog_id:String(cfg.catalog_id||''), inbox_id:String(cfg.inbox_id||''),
    send_in_chat:cfg.send_in_chat!==false, carts:cfg.carts===true,
    payment_mode:WA_SHOP_PAYMENT_MODES.includes(cfg.payment_mode)?cfg.payment_mode:'cod',
    gateway:WA_SHOP_GATEWAYS.includes(cfg.gateway)?cfg.gateway:'razorpay',
    payment_config:String(cfg.payment_config||''), chatwoot_webhook_url:String(cfg.chatwoot_webhook_url||''),
    linked_at:cfg.linked_at||'', synced_at:cfg.synced_at||'', synced_count:num(cfg.synced_count), skipped:Array.isArray(cfg.skipped)?cfg.skipped:[],
    // The catalog as Meta reports it (refreshed on Link and daily) — a catalog whose products were
    // added in Commerce Manager itself, not by Leadvyne's sync, is used as it is.
    catalog_name:String(cfg.catalog_name||''), catalog_count:cfg.catalog_count===undefined||cfg.catalog_count===null?null:num(cfg.catalog_count),
    meta_items:Array.isArray(cfg.meta_items)?cfg.meta_items:[], meta_items_at:cfg.meta_items_at||'',
    // Optional growth features (Nov 2026) — all off until the merchant switches them on.
    first_catalog:cfg.first_catalog===true, ads_on:cfg.ads_on===true, broadcast_on:cfg.broadcast_on===true,
    ad_map:waShopCleanAdMap(cfg.ad_map),
    // Guided checkout (Dec 2026, Baby Care): welcome photo + buttons → catalogue → cart → details →
    // Order Summary (Confirm / Cancel & Reorder) → pay → confirmed → shipped. See ecom-babyshop.js.
    guided_checkout:cfg.guided_checkout===true, welcome_image:String(cfg.welcome_image||''),
    pay_within_mins:Math.max(0, Math.min(10080, Math.round(num(cfg.pay_within_mins))))||0,
  };
}
// Products to show in WhatsApp: Leadvyne-synced ones, else the Meta catalog's own items.
export function waShopHasProducts(cfg){ return !!cfg.synced_at || (cfg.meta_items||[]).length>0; }
// A Meta catalog item → the product shape the payload / cart helpers use (retailer id kept as is).
export function waShopMetaItemProduct(it){
  return {_rid:String(it.rid||''), sku:String(it.rid||''), name:String(it.name||it.rid||''), price:num(it.price), category:String(it.category||''), image_url:'meta', currency:it.currency||'INR'};
}
// "₹899.00" / "INR 899" / "899,00 €" → 899
export function waShopParseMetaPrice(v){
  const m=String(v||'').replace(/,(?=\d{3}\b)/g,'').match(/(\d+(?:[.,]\d+)?)/);
  return m?num(m[1].replace(',', '.')):0;
}

/* ── Pure helpers (exported for tests) ────────────────────────────────────────────────────── */
export function waShopRetailerId(p){ return p?._rid?String(p._rid):RID_PREFIX+String(p?.nocodb_id??p?.Id??p?.id??''); }
// Our own `lv_<id>`, or a Shopify "Facebook & Instagram" channel id (shopify_<CC>_<product>_<variant>)
// for a store that linked the catalog Shopify itself keeps in sync.
export function waShopParseRetailerId(rid){
  const s=String(rid||'');
  if(s.startsWith(RID_PREFIX)) return {ecomId:s.slice(RID_PREFIX.length)};
  const m=s.match(/^shopify_[A-Z]{2}_(\d+)_(\d+)$/);
  if(m) return {shopifyProductId:m[1], shopifyVariantId:m[2]};
  return {sku:s};
}
export function waShopFindProduct(products, rid){
  const ref=waShopParseRetailerId(rid);
  const list=products||[];
  if(ref.ecomId) return list.find(p=>String(p.nocodb_id??p.Id)===ref.ecomId)||null;
  if(ref.shopifyProductId) return list.find(p=>String(p.shopify_product_id||'')===ref.shopifyProductId)||null;
  const k=String(ref.sku||'').trim().toLowerCase();
  return k?list.find(p=>String(p.sku||'').trim().toLowerCase()===k)||null:null;
}

// One Catalog Batch API request per product. Meta needs a price, an image and a link — products
// missing one are returned in `skipped` with the reason, so the merchant can fix them.
export function waShopCatalogRequests(products, {currency='INR', fallbackLink='', resolveImageUrl=u=>u}={}){
  const requests=[], skipped=[];
  for(const p of products||[]){
    const name=String(p?.name||'').trim();
    const inactive=String(p?.status||'').toLowerCase()==='inactive';
    if(inactive){ requests.push({method:'DELETE', data:{id:waShopRetailerId(p)}}); continue; }
    const price=num(p?.price), image=String(p?.image_url||'').trim();
    const why=!name?'no name':!(price>0)?'no price':!image?'no photo':'';
    if(why){ skipped.push({id:p?.nocodb_id??p?.Id, name:name||'(unnamed)', reason:why}); continue; }
    const extra=[p.image_url_2,p.image_url_3,p.image_url_4,p.image_url_5].filter(Boolean).map(resolveImageUrl);
    const stock=p.stock===''||p.stock===null||p.stock===undefined?null:num(p.stock);
    const data={
      id:waShopRetailerId(p), title:name.slice(0,150),
      description:(String(p.description||'').trim()||name).slice(0,5000),
      availability:stock!==null&&stock<=0?'out of stock':'in stock', condition:'new',
      price:`${price.toFixed(2)} ${String(p.currency||currency||'INR').toUpperCase()}`,
      link:String(p.shopify_product_url||p.product_link||'').trim()||fallbackLink,
      image_link:resolveImageUrl(image), brand:String(p.brand||'').trim()||undefined,
    };
    if(extra.length) data.additional_image_link=extra.join(',');
    if(p.category) data.product_type=String(p.category).slice(0,750);
    if(stock!==null) data.inventory=Math.max(0, Math.round(stock));
    Object.keys(data).forEach(k=>data[k]===undefined&&delete data[k]);
    requests.push({method:'UPDATE', data});
  }
  return {requests, skipped};
}

// "show me your catalogue", "what do you sell", "collection", "price list" — a browse ask. A named
// category narrows the list to it.
const CATALOG_ASK_RE=/\b(?:catalog(?:ue)?s?|collections?|price\s*list|all\s+(?:the\s+)?(?:products|items|designs|models)|what\s+(?:all\s+)?(?:do|did)\s+you\s+(?:have|sell)|what\s+(?:products|items)\s+(?:do\s+you\s+have|are\s+there)|show\s+(?:me\s+)?(?:your\s+|the\s+)?(?:products|items|shop|store|range))\b/i;
export function waShopIsCatalogAsk(text){ return CATALOG_ASK_RE.test(String(text||'')); }

// WhatsApp multi-product message: ≤10 sections, ≤30 products in total, section titles ≤24 chars.
export function waShopProductListPayload(to, catalogId, products, {header='Our collection', body='Tap a product to see photos and price, then add it to your cart 🛒', category=''}={}){
  const sections=waShopSections(products, category);
  if(!sections.length) return null;
  return {messaging_product:'whatsapp', recipient_type:'individual', to:digits(to), type:'interactive', interactive:{
    type:'product_list', header:{type:'text', text:String(header).slice(0,60)}, body:{text:String(body).slice(0,1024)},
    action:{catalog_id:String(catalogId), sections},
  }};
}
// Up to 10 sections / 30 products, grouped by category — the shape both the product_list message
// and the catalog (MPM) template button take.
export function waShopSections(products, category=''){
  const want=String(category||'').trim().toLowerCase();
  const pool=(products||[]).filter(p=>!want||String(p.category||'').trim().toLowerCase()===want);
  const groups=new Map();
  for(const p of pool){
    const k=String(p.category||'').trim()||'More';
    if(!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  // Every category gets a fair share of the 30 slots, so a big one doesn't push the rest out.
  const share=Math.max(1, Math.floor(30/Math.min(groups.size||1, 10)));
  const sections=[]; let total=0;
  for(const [title, list] of groups){
    if(sections.length>=10||total>=30) break;
    const items=list.slice(0, Math.min(share, 30-total)).map(p=>({product_retailer_id:waShopRetailerId(p)}));
    if(!items.length) continue;
    sections.push({title:title.slice(0,24), product_items:items});
    total+=items.length;
  }
  return total?sections:[];
}

// Inbound `order` message → the cart.
export function waShopParseOrder(message){
  const o=message?.order; if(!o) return null;
  return {catalogId:String(o.catalog_id||''), note:String(o.text||''), items:(o.product_items||[]).map(it=>({
    rid:String(it.product_retailer_id||''), qty:Math.max(1, Math.round(num(it.quantity))||1), price:num(it.item_price), currency:String(it.currency||'INR').toUpperCase(),
  }))};
}
// Cart → Ecom Orders fields. The cart's own price is what WhatsApp showed the customer, so it wins
// over a product price edited since.
export function waShopOrderFields(clientId, cart, products, {phone='', name='', now=new Date(), ref=''}={}){
  const lines=cart.items.map(it=>{
    const p=waShopFindProduct(products, it.rid);
    return {title:p?.name||it.rid, quantity:it.qty, price:it.price||num(p?.price), sku:p?.sku||'', product_id:String(p?.nocodb_id??p?.Id??'')};
  });
  const total=Math.round(lines.reduce((s,l)=>s+l.price*l.quantity, 0)*100)/100;
  const day=new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
  return {
    client_id:String(clientId), order_id:ref||waShopOrderRef(now), customer_name:name, customer_phone:digits(phone),
    order_date:day, items:lines.map(l=>`${l.quantity}x ${l.title}`).join(', '), line_items_json:JSON.stringify(lines),
    total, currency:cart.items[0]?.currency||'INR', status:'pending',
    notes:`WhatsApp cart${cart.note?` — "${cart.note}"`:''}. Waiting for delivery address.`,
    taken_by:WA_SHOP_TAKEN_BY, taken_by_name:'WhatsApp shop (cart)', taken_by_at:now.toISOString(),
  };
}
export function waShopOrderRef(now=new Date()){
  return 'WA-'+now.toISOString().slice(2,10).replace(/-/g,'')+'-'+Math.random().toString(36).slice(2,6).toUpperCase();
}
export function waShopOrderSummary(order, lines){
  const cur=order.currency==='INR'?'₹':order.currency+' ';
  return `🛒 *Order ${order.order_id}*\n${lines.map(l=>`• ${l.quantity} × ${l.title} — ${cur}${(l.price*l.quantity).toLocaleString('en-IN')}`).join('\n')}\n*Total: ${cur}${Number(order.total).toLocaleString('en-IN')}*`;
}
// India-only WhatsApp Pay "Review and pay" message for an Ecom order.
export function waShopPaymentPayload(to, order, lines, {gateway='razorpay', configName='', body='', expiresInMins=0, now=Date.now()}={}){
  const paise=v=>Math.round(num(v)*100);
  // Meta takes an expiry between 5 minutes and 30 days out.
  const mins=Math.max(0, Math.round(num(expiresInMins)));
  const expiration=mins>=5?{timestamp:String(Math.floor(now/1000)+mins*60), description:'This order has expired'}:null;
  return {messaging_product:'whatsapp', recipient_type:'individual', to:digits(to), type:'interactive', interactive:{
    type:'order_details', body:{text:String(body||'').slice(0,1024)||`Thanks for your order! Tap below to review and pay ${order.currency==='INR'?'₹':order.currency+' '}${Number(order.total).toLocaleString('en-IN')}.`},
    action:{name:'review_and_pay', parameters:{
      reference_id:order.order_id, type:'physical-goods', currency:order.currency||'INR',
      payment_settings:[{type:'payment_gateway', payment_gateway:{type:gateway, configuration_name:configName}}],
      total_amount:{value:paise(order.total), offset:100},
      order:{status:'pending', ...(expiration?{expiration}:{}), items:lines.map(l=>({retailer_id:l.product_id?RID_PREFIX+l.product_id:l.sku||l.title, name:String(l.title).slice(0,60), amount:{value:paise(l.price), offset:100}, quantity:l.quantity})),
        subtotal:{value:paise(order.total), offset:100}, tax:{value:0, offset:100}},
    }},
  }};
}
// A payment status from the webhook (statuses[].type === 'payment').
export function waShopParsePayment(st){
  if(st?.type!=='payment'||!st.payment) return null;
  const p=st.payment, t=p.transaction||{};
  const state=String(t.status||st.status||'').toLowerCase();
  return {ref:String(p.reference_id||''), paid:['success','captured'].includes(state), failed:['failed','canceled','cancelled'].includes(state),
    txn:String(t.id||''), method:String(t.type||''), amount:num(p.amount?.value)/(num(p.amount?.offset)||100)};
}
export function waShopShopifyCartUrl(shop, lines){
  const parts=lines.filter(l=>l.variantId).map(l=>`${l.variantId}:${l.quantity}`);
  return parts.length?`https://${shop}/cart/${parts.join(',')}`:'';
}
// Where this number's Chatwoot inbox listens for WhatsApp Cloud webhooks.
export function waShopChatwootTarget(c, cfg, creds){
  if(cfg.chatwoot_webhook_url) return cfg.chatwoot_webhook_url;
  const phone=digits(creds?.display_phone||c?.wa_display_phone);
  return c?.chatwoot_base&&phone?`${String(c.chatwoot_base).replace(/\/$/,'')}/webhooks/whatsapp/+${phone}`:'';
}

/* ── Graph / store helpers ─────────────────────────────────────────────────────────────────── */
function creds(deps, c, cfg){
  return deps.resolveMetaCredentials(c, cfg.inbox_id?{inbox_id:cfg.inbox_id}:{});
}
// 15s cap: a hung Meta call used to hold the request until the platform cut it off, which the
// browser only reports as "Failed to fetch" — now it comes back as a readable error.
async function graph(path, token, {method='GET', body}={}){
  const ctl=new AbortController(); const timer=setTimeout(()=>ctl.abort(), 15000);
  try{
    const r=await fetch(`${WA_SHOP_GRAPH}/${path}`, {method, headers:{Authorization:`Bearer ${token}`, ...(body?{'Content-Type':'application/json'}:{})}, body:body?JSON.stringify(body):undefined, signal:ctl.signal});
    const data=await r.json().catch(()=>({}));
    return {ok:r.ok, status:r.status, data, code:data?.error?.code, error:data?.error?.error_user_msg||data?.error?.message||(r.ok?'':`HTTP ${r.status}`)};
  }catch(e){
    return {ok:false, status:0, data:{}, error:e?.name==='AbortError'?'Meta did not answer in time — try again in a minute.':`Could not reach Meta: ${e?.message||e}`};
  }finally{ clearTimeout(timer); }
}
// Tries each token in turn (the catalog System User token first for catalog calls, then the
// WhatsApp token) — returns the first success, else the most useful failure.
async function graphAny(path, tokens, opts){
  let last={ok:false, error:'No access token saved.'};
  for(const t of tokens){ const r=await graph(path, t, opts); if(r.ok) return {...r, token:t}; last=r; }
  return last;
}
// Couplo (Oct 2026): "✓ Token saved" yet Link only ever tried the WhatsApp token — NocoDB drops a
// PATCH field whose column couldn't be created, silently. The token is now also kept server-side in
// KV (never returned to the browser) and read from there whenever the column comes back empty.
const tokenKey=cid=>`wa_shop_catalog_token:${cid}`;
// Couplo (Nov 2026): the same silent drop hit wa_shop_config — Link said "✓ 24 products" yet the
// page came back empty and Sync said "Add your Meta catalog ID first". The config is now mirrored
// in KV too and read from there whenever the column comes back empty.
const configKey=cid=>`wa_shop_config:${cid}`;
async function withCatalogToken(env, c){
  const kv=env?.MATRI_CACHE;
  if(!c||!kv) return c;
  let out=c;
  if(!String(c[WA_SHOP_TOKEN_FIELD]||'').trim()){
    const t=await kv.get(tokenKey(c.Id)).catch(()=>null);
    if(t) out={...out, [WA_SHOP_TOKEN_FIELD]:t};
  }
  // The newer of the two copies wins (saved_at) — a column that keeps an old value but drops new
  // writes would otherwise hide every later save.
  const j=await kv.get(configKey(c.Id)).catch(()=>null);
  if(j){
    const at=x=>{ try{ return String(JSON.parse(x||'{}')?.saved_at||''); }catch(e){ return ''; } };
    if(!String(c[WA_SHOP_CONFIG_FIELD]||'').trim()||at(j)>at(c[WA_SHOP_CONFIG_FIELD])) out={...out, [WA_SHOP_CONFIG_FIELD]:j};
  }
  return out;
}
// Writes the config to the client row and to KV; throws only if neither kept it.
async function persistConfig(env, deps, c, next){
  next={...next, saved_at:new Date().toISOString()};
  const json=JSON.stringify(next);
  let inKv=false, dbErr=null;
  if(env?.MATRI_CACHE) try{ await env.MATRI_CACHE.put(configKey(c.Id), json); inKv=true; }catch(e){}
  try{
    await deps.ensureClientColumns(env, [WA_SHOP_CONFIG_FIELD]);
    await deps.patchClientFields(env, c.Id, {[WA_SHOP_CONFIG_FIELD]:json});
  }catch(e){ dbErr=e; }
  if(!inKv&&dbErr) throw dbErr;
  return next;
}
export const waShopLoadClient=withCatalogToken;
export function waShopTokens(c, cr, prefer='catalog'){
  const cat=String(c?.[WA_SHOP_TOKEN_FIELD]||'').trim(), wa=String(cr?.wa_token||'').trim();
  return [...new Set(prefer==='catalog'?[cat, wa]:[wa, cat])].filter(Boolean);
}
// Name, product count and up to 200 items of the catalog, straight from Meta.
async function fetchCatalogInfo(catalogId, tokens){
  const head=await graphAny(`${catalogId}?fields=name,product_count`, tokens);
  if(!head.ok) return {ok:false, error:head.error};
  const items=[]; let path=`${catalogId}/products?fields=retailer_id,name,price,currency,category,availability&limit=100`;
  for(let page=0; page<2 && path; page++){
    const r=await graph(path, head.token);
    if(!r.ok) break;
    for(const it of r.data?.data||[]) if(it.retailer_id) items.push({rid:String(it.retailer_id), name:String(it.name||'').slice(0,80), price:waShopParseMetaPrice(it.price), currency:String(it.currency||'INR').toUpperCase(), category:String(it.category||'').slice(0,60), available:String(it.availability||'in stock')!=='out of stock'});
    const next=r.data?.paging?.next||''; path=next?next.replace(`${WA_SHOP_GRAPH}/`, ''):'';
  }
  return {ok:true, name:String(head.data?.name||''), count:num(head.data?.product_count)||items.length, items};
}
async function sendWa(cr, payload){ return graph(`${cr.wa_phone_id}/messages`, cr.wa_token, {method:'POST', body:payload}); }
function storedConfig(c){ try{ return JSON.parse(c?.[WA_SHOP_CONFIG_FIELD]||'{}')||{}; }catch(e){ return {}; } }
async function saveConfig(env, deps, c, patch){
  return persistConfig(env, deps, c, {...storedConfig(c), ...patch});
}
async function verifyToken(env, deps, cid){ return (await deps.hmacSignB64(env, `wa-shop:${cid}`)).replace(/[^A-Za-z0-9]/g,'').slice(0,40); }

async function ensureEventsTable(env){
  if(!env.DB) return false;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS wa_shop_events (id TEXT PRIMARY KEY, client_id INTEGER NOT NULL, kind TEXT NOT NULL, order_ref TEXT, phone TEXT, total REAL, currency TEXT, detail TEXT, created_at TEXT NOT NULL)`).run().catch(()=>{});
  return true;
}
// First writer wins — a webhook Meta redelivers is skipped.
async function claimEvent(env, row){
  if(!await ensureEventsTable(env)) return true;
  const r=await env.DB.prepare(`INSERT OR IGNORE INTO wa_shop_events (id, client_id, kind, order_ref, phone, total, currency, detail, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(row.id, Number(row.client_id), row.kind, row.order_ref||'', row.phone||'', row.total||0, row.currency||'', row.detail||'', new Date().toISOString()).run().catch(()=>null);
  return !!r?.meta?.changes;
}

async function syncCatalog(env, deps, c){
  const cfg=waShopConfig(c);
  if(!cfg.catalog_id) throw new Error('Add your Meta catalog ID first.');
  const cr=creds(deps, c, cfg);
  const token=c[WA_SHOP_TOKEN_FIELD]||cr?.wa_token;
  if(!token) throw new Error('Connect WhatsApp first (Settings → Channels).');
  const tableId=await deps.ecomResolveTable(env, c.Id, 'products');
  const products=tableId?await deps.ecomListClientRows(env, tableId, c.Id):[];
  const fallbackLink=c.client_slug?`https://onshope.com/${encodeURIComponent(c.client_slug)}`:`https://app.leadvyne.com/store.html?client=${c.Id}`;
  const {requests, skipped}=waShopCatalogRequests(products, {currency:c.currency||'INR', fallbackLink, resolveImageUrl:deps.resolveImageUrl});
  const handles=[];
  for(let i=0; i<requests.length; i+=500){
    const r=await graph(`${cfg.catalog_id}/items_batch`, token, {method:'POST', body:{item_type:'PRODUCT_ITEM', allow_upsert:true, requests:requests.slice(i, i+500)}});
    if(!r.ok) throw new Error(`Meta catalog: ${r.error}${/permission|catalog_management/i.test(r.error)?' — the token needs the catalog_management permission (add a Catalog access token below).':''}`);
    handles.push(...(r.data?.handles||[]));
  }
  const synced=requests.filter(q=>q.method==='UPDATE').length;
  await saveConfig(env, deps, c, {synced_at:new Date().toISOString(), synced_count:synced, skipped:skipped.slice(0,50)});
  return {synced, removed:requests.length-synced, skipped, handles};
}

/* ── Routes (session — these change what the WhatsApp number does) ───────────────────────── */
async function session(request, env, deps){
  const payload=await deps.requireSession(request, env);
  if(!payload) return {error:deps.json({error:'Sign in again to change WhatsApp Shop settings.'}, 401)};
  const c=await withCatalogToken(env, await deps.getClientById(env, payload.cid));
  if(!c) return {error:deps.json({error:'Client not found'}, 404)};
  return {c, cid:payload.cid};
}

async function handleStatus(request, env, deps){
  const {c, error}=await session(request, env, deps); if(error) return error;
  const cfg=waShopConfig(c), cr=creds(deps, c, cfg);
  let stats={carts:0, paid:0, revenue:0, recent:[]};
  if(await ensureEventsTable(env)){
    const rows=(await env.DB.prepare(`SELECT kind, order_ref, phone, total, currency, detail, created_at FROM wa_shop_events WHERE client_id=? ORDER BY created_at DESC LIMIT 5000`).bind(Number(c.Id)).all().catch(()=>({results:[]})))?.results||[];
    const since=new Date(Date.now()-30*86400000).toISOString();
    const recent=rows.filter(r=>r.created_at>=since);
    stats={carts:recent.filter(r=>r.kind==='cart').length, paid:recent.filter(r=>r.kind==='payment').length,
      revenue:Math.round(recent.filter(r=>r.kind==='cart').reduce((s,r)=>s+num(r.total),0)), recent:rows.filter(r=>r.kind==='cart').slice(0,10),
      first_catalog:recent.filter(r=>r.kind==='first_catalog').length, ad_sends:recent.filter(r=>r.kind==='ad_product'||r.kind==='ad_category').length,
      broadcast:recent.filter(r=>r.kind==='broadcast').length};
  }
  return deps.json({config:cfg, whatsapp:!!cr?.wa_phone_id, has_catalog_token:!!c[WA_SHOP_TOKEN_FIELD], shopify:!!c.shopify_shop_domain,
    display_phone:cr?.display_phone||c.wa_display_phone||'', chatwoot_target:waShopChatwootTarget(c, cfg, cr), stats});
}

async function handleConfig(request, env, deps){
  const {c, error}=await session(request, env, deps); if(error) return error;
  const b=await request.json().catch(()=>({}));
  const patch={};
  if('catalog_id' in b){ const id=digits(b.catalog_id); if(b.catalog_id&&!id) return deps.json({error:'The catalog ID is the number shown in Commerce Manager.'}, 400); patch.catalog_id=id; }
  if('payment_mode' in b){ if(!WA_SHOP_PAYMENT_MODES.includes(b.payment_mode)) return deps.json({error:'Unknown payment option.'}, 400);
    if(b.payment_mode==='shopify_checkout'&&!c.shopify_shop_domain) return deps.json({error:'Connect Shopify to use Shopify checkout.'}, 400); patch.payment_mode=b.payment_mode; }
  if('gateway' in b){ if(!WA_SHOP_GATEWAYS.includes(b.gateway)) return deps.json({error:'Unknown payment gateway.'}, 400); patch.gateway=b.gateway; }
  if('payment_config' in b) patch.payment_config=String(b.payment_config||'').trim().slice(0,100);
  if('send_in_chat' in b) patch.send_in_chat=!!b.send_in_chat;
  if('inbox_id' in b) patch.inbox_id=digits(b.inbox_id);
  for(const k of ['first_catalog','ads_on','broadcast_on','guided_checkout']) if(k in b) patch[k]=b[k]===true;
  if('welcome_image' in b){ const u=String(b.welcome_image||'').trim(); if(u&&!/^https:\/\/\S+$/.test(u)) return deps.json({error:'The welcome photo must be an https:// link to an image.'}, 400); patch.welcome_image=u.slice(0,500); }
  if('pay_within_mins' in b) patch.pay_within_mins=Math.max(0, Math.min(10080, Math.round(num(b.pay_within_mins))));
  if('ad_map' in b) patch.ad_map=waShopCleanAdMap(b.ad_map);
  if('chatwoot_webhook_url' in b){ const u=String(b.chatwoot_webhook_url||'').trim(); if(u&&!/^https:\/\//.test(u)) return deps.json({error:'The Chatwoot webhook URL must start with https://'}, 400); patch.chatwoot_webhook_url=u; }
  if((patch.payment_mode||waShopConfig(c).payment_mode)==='whatsapp_pay'&&!(patch.payment_config??waShopConfig(c).payment_config))
    return deps.json({error:'Add the payment configuration name from WhatsApp Manager → Payments to use WhatsApp Pay.'}, 400);
  const fields={};
  if(Object.keys(patch).length) await persistConfig(env, deps, c, {...storedConfig(c), ...patch});
  const hasToken='catalog_token' in b, token=String(b.catalog_token||'').trim();
  if(hasToken){
    if(token&&!/^EA[A-Za-z0-9]{20,}$/.test(token)) return deps.json({error:'That doesn\'t look like a Meta access token — it starts with EAA and has no spaces.'}, 400);
    await deps.ensureClientColumns(env, [WA_SHOP_TOKEN_FIELD]); fields[WA_SHOP_TOKEN_FIELD]=token;
  }
  if(!hasToken) return Object.keys(patch).length?deps.json({ok:true}):deps.json({error:'Nothing to save'}, 400);
  await deps.patchClientFields(env, c.Id, fields);
  const kv=env?.MATRI_CACHE;
  let inKv=false;
  if(kv) try{ token?await kv.put(tokenKey(c.Id), token):await kv.delete(tokenKey(c.Id)); inKv=true; }catch(e){}
  const fresh=await deps.getClientById(env, c.Id).catch(()=>null);
  const inDb=String(fresh?.[WA_SHOP_TOKEN_FIELD]||'').trim()===token;
  if(token&&!inDb&&!inKv) return deps.json({error:'The token could not be stored — try again, or ask support to add the wa_shop_catalog_token column.'}, 500);
  return deps.json({ok:true, token_saved:!!token});
}

// Links the catalog to the WhatsApp Business account and shows it (with the cart) on the number.
// Couplo (Oct 2026): catalog already connected in WhatsApp Manager + a System User token saved
// here, and "Link to my WhatsApp" did nothing. It only ever used the WhatsApp messaging token
// (not the saved catalog_management token) and treated Meta's "this catalog is already connected"
// refusal as a failure unless the text said "already". Now: an already-connected catalog counts
// as linked, both tokens are tried, and the catalog's real name / product count is read back.
async function handleConnect(request, env, deps){
  const {c, error}=await session(request, env, deps); if(error) return error;
  const b=await request.json().catch(()=>({}));
  const cfg=waShopConfig(c), cr=creds(deps, c, cfg);
  // The ID typed in the box wins (and is saved below), so a just-saved setting can't be missed.
  if(b.catalog_id!==undefined){ const id=digits(b.catalog_id); if(!id) return deps.json({error:'Enter the catalog ID — the long number shown in Commerce Manager.'}, 400); cfg.catalog_id=id; }
  if(!cfg.catalog_id) return deps.json({error:'Add your Meta catalog ID first.'}, 400);
  if(!cr?.wa_phone_id||!cr.waba_id) return deps.json({error:'Connect WhatsApp first (Settings → Channels).'}, 400);
  const tokens=waShopTokens(c, cr, 'catalog');
  if(!tokens.length) return deps.json({error:'No Meta access token — connect WhatsApp (Settings → Channels) or save a catalog access token below.'}, 400);
  // 1. Is it already connected to this WhatsApp Business account (e.g. done in WhatsApp Manager)?
  const list=await graphAny(`${cr.waba_id}/product_catalogs?fields=id,name`, tokens);
  let alreadyLinked=list.ok && (list.data?.data||[]).some(x=>String(x.id)===cfg.catalog_id);
  const otherCatalog=list.ok ? (list.data?.data||[]).find(x=>String(x.id)!==cfg.catalog_id) : null;
  // 2. If not, connect it.
  if(!alreadyLinked){
    const link=await graphAny(`${cr.waba_id}/product_catalogs`, tokens, {method:'POST', body:{catalog_id:cfg.catalog_id}});
    // Meta's "already connected to this account" refusal = done; anything else (e.g. a different
    // catalog holds the WhatsApp account's one slot) is a real failure.
    if(link.ok || (!otherCatalog && /\balready\b/i.test(link.error))) alreadyLinked=!link.ok;
    else if(otherCatalog) return deps.json({error:waShopLinkError(link, otherCatalog)}, 502);
    else return deps.json({error:await diagnoseLink(c, cr, cfg.catalog_id, link)}, 502);
  }
  // 3. Show the catalog and the cart on the number.
  // Couplo (Nov 2026): the link succeeded but this POST came back "(#1) An unknown error has
  // occurred" and the whole Link failed — nothing saved, so Sync then said "add your catalog ID".
  // Now: skip the POST when Meta already has both switches on, and a failed POST no longer undoes
  // the link — it's saved and the merchant gets the two switches to flip in WhatsApp Manager.
  const shown=await waShopShowOnNumber(cr.wa_phone_id, waShopTokens(c, cr, 'whatsapp'));
  // 4. What's in it, as Meta sees it.
  const info=await fetchCatalogInfo(cfg.catalog_id, tokens);
  await saveConfig(env, deps, c, {catalog_id:cfg.catalog_id, linked_at:new Date().toISOString(),
    ...(info.ok?{catalog_name:info.name, catalog_count:info.count, meta_items:info.items.slice(0,100), meta_items_at:new Date().toISOString()}:{})});
  if(!shown.ok) await deps.reportOpsError?.(env, 'wa shop commerce settings (catalog icon / cart)', new Error(shown.error), {clientId:c.Id}).catch(()=>{});
  return deps.json({ok:true, already_linked:alreadyLinked, catalog_name:info.ok?info.name:'', product_count:info.ok?info.count:null,
    shown_on_number:shown.ok, ...(shown.ok?{}:{show_error:shown.error, manual_steps:WA_SHOP_MANUAL_SHOW_STEPS}),
    ...(info.ok?{}:{warning:`Linked, but the catalog's products couldn't be read: ${info.error}`})});
}
export const WA_SHOP_MANUAL_SHOW_STEPS='WhatsApp Manager → Account tools → Catalog → (your catalog) → turn on "Show catalog icon in chat header" and "Enable cart"';
// Turns the catalog icon and the cart on for a number. Reads the current settings first (already on
// = nothing to do), then POSTs; Meta's (#1) "unknown error" is often transient, so one retry.
export async function waShopShowOnNumber(phoneId, tokens){
  const cur=await graphAny(`${phoneId}/whatsapp_commerce_settings`, tokens);
  const s=(cur.ok&&cur.data?.data?.[0])||{};
  if(s.is_catalog_visible===true&&s.is_cart_enabled===true) return {ok:true, already:true};
  const path=`${phoneId}/whatsapp_commerce_settings?is_catalog_visible=true&is_cart_enabled=true`;
  let r=await graphAny(path, tokens, {method:'POST'});
  if(!r.ok&&(r.code===1||r.code===2||/unknown error|temporar|try again/i.test(r.error))){
    await new Promise(res=>setTimeout(res, 1500));
    r=await graphAny(path, tokens, {method:'POST'});
  }
  return r.ok?{ok:true}:{ok:false, error:r.error||'Meta refused the change'};
}
// Couplo (Oct 2026): Meta answered "invalid product catalogue ID" for a real catalog, even with a
// System User token saved — that text also covers "this token can't see it" and "the catalog belongs
// to a different business than the WhatsApp account". Ask Meta which one it is, per token.
async function diagnoseLink(c, cr, catalogId, link){
  const cat=String(c?.[WA_SHOP_TOKEN_FIELD]||'').trim(), wa=String(cr?.wa_token||'').trim();
  const tokens=[...(cat?[['catalog token', cat]]:[]), ...(wa&&wa!==cat?[['WhatsApp token', wa]]:[])];
  let catalog=null, waba=null; const blind=[];
  for(const [label, t] of tokens){
    const r=await graph(`${catalogId}?fields=id,name,business{id,name}`, t);
    if(r.ok){ catalog=catalog||r.data; } else blind.push(`${label}: ${r.error}`);
    if(!waba){ const w=await graph(`${cr.waba_id}?fields=id,name,owner_business_info`, t); if(w.ok) waba=w.data; }
  }
  return waShopLinkDiagnosis({catalogId, catalog, waba, blind, linkError:link?.error});
}
export function waShopLinkDiagnosis({catalogId, catalog, waba, blind=[], linkError=''}){
  if(!catalog) return `None of your saved tokens can open catalog ${catalogId} (${blind.join('; ')||linkError}). `+
    `Either the ID isn't the catalog's (Commerce Manager → the catalog → Settings → Catalog ID — not the Business or Commerce account ID), `+
    `or the System User behind the catalog token isn't assigned to this catalog (Business Settings → Data sources → Catalogs → Assign people → your System User, Full control), then generate a new token.`;
  const cb=catalog.business||{}, wb=waba?.owner_business_info||{};
  const name=catalog.name?`"${catalog.name}"`:catalogId;
  if(cb.id&&wb.id&&String(cb.id)!==String(wb.id))
    return `Catalog ${name} belongs to the business "${cb.name||cb.id}", but your WhatsApp account belongs to "${wb.name||wb.id}". `+
      `Meta only links a catalog owned by the same business as the WhatsApp account — create the catalog in Commerce Manager under "${wb.name||wb.id}" and use that ID.`;
  return `Catalog ${name} exists and your token can see it, but Meta still refused to link it (${linkError}). `+
    `Link it once by hand — WhatsApp Manager → Account tools → Catalog → Choose a catalog (or Commerce Manager → Settings → Business assets → WhatsApp accounts) — then press "Link to my WhatsApp" again.`;
}
// A Meta refusal in words the merchant can act on.
export function waShopLinkError(r, otherCatalog=null){
  const e=String(r?.error||'');
  if(otherCatalog) return `Your WhatsApp account already has another catalog connected (${otherCatalog.name||otherCatalog.id}). Disconnect it in WhatsApp Manager → Catalog, or enter that catalog's ID here.`;
  if(/permission|not authori[sz]ed|\(#10\)|\(#200\)|catalog_management|whatsapp_business_management/i.test(e))
    return `Meta says the token isn't allowed to connect this catalog (${e}). The System User needs catalog_management and whatsapp_business_management, and must be assigned to both the catalog and the WhatsApp account in Business Settings.`;
  if(/does not exist|unsupported get request|invalid/i.test(e)) return `Meta can't find that catalog — check the Catalog ID in Commerce Manager (${e}).`;
  return `Couldn't link the catalog to your WhatsApp account: ${e}`;
}

async function handleSync(request, env, deps){
  const {c, error}=await session(request, env, deps); if(error) return error;
  const b=await request.json().catch(()=>({}));
  const cfg=waShopConfig(c);
  const managed=cfg.meta_items.filter(it=>!String(it.rid).startsWith(RID_PREFIX)).length;
  if(managed && !cfg.synced_at && b.confirm!==true)
    return deps.json({error:'meta_managed', message:`Your catalog already has ${managed} products added in Meta, and they are already used in WhatsApp. Syncing adds your Leadvyne products to it as well, which can show the same product twice. Sync anyway?`, managed}, 409);
  try{ return deps.json({ok:true, ...await syncCatalog(env, deps, c)}); }
  catch(e){ return deps.json({error:e.message}, 400); }
}

// Carts on → this number's webhooks come through the relay; off → back to the app default.
async function handleCarts(request, env, deps){
  const {c, cid, error}=await session(request, env, deps); if(error) return error;
  const {enable}=await request.json().catch(()=>({}));
  const cfg=waShopConfig(c), cr=creds(deps, c, cfg);
  if(!cr?.wa_token||!cr.waba_id) return deps.json({error:'Connect WhatsApp first (Settings → Channels).'}, 400);
  if(enable){
    if(!waShopChatwootTarget(c, cfg, cr)) return deps.json({error:'Your Chatwoot WhatsApp webhook URL is unknown — add it under Advanced so messages keep reaching your inbox.'}, 400);
    const r=await graph(`${cr.waba_id}/subscribed_apps`, cr.wa_token, {method:'POST', body:{override_callback_uri:`${env.WORKER_BASE_URL}/wa/shop/webhook/${cid}`, verify_token:await verifyToken(env, deps, cid)}});
    if(!r.ok) return deps.json({error:`Meta refused the webhook change: ${r.error}`}, 502);
  }else{
    await graph(`${cr.waba_id}/subscribed_apps`, cr.wa_token, {method:'DELETE'});
    const r=await graph(`${cr.waba_id}/subscribed_apps`, cr.wa_token, {method:'POST'});
    if(!r.ok) return deps.json({error:`Couldn't restore the default webhook: ${r.error} — re-subscribe the app in Meta Business Manager.`}, 502);
  }
  await saveConfig(env, deps, c, {carts:!!enable});
  return deps.json({ok:true, carts:!!enable});
}

// Staff: send the catalog (or one category of it) to a customer from Ecom.
async function handleSend(request, env, deps){
  const {c, error}=await session(request, env, deps); if(error) return error;
  const {phone, category}=await request.json().catch(()=>({}));
  if(digits(phone).length<8) return deps.json({error:'Enter the customer’s WhatsApp number with country code.'}, 400);
  const r=await sendCatalog(env, deps, c, phone, {category});
  return r.ok?deps.json({ok:true, count:r.count}):deps.json({error:r.error}, 400);
}

// The products a catalog message can show: synced Ecom products (with price, photo, stock), else
// the items already in the Meta catalog.
async function catalogProducts(env, deps, c, cfg){
  const skippedIds=new Set(cfg.skipped.map(s=>String(s.id)));
  return cfg.synced_at
    ? (await deps.ecomListActiveProducts(env, c.Id)||[]).filter(p=>!skippedIds.has(String(p.nocodb_id??p.Id))&&num(p.price)>0&&p.image_url&&!(p.stock!==null&&p.stock!==''&&p.stock!==undefined&&num(p.stock)<=0))
    : cfg.meta_items.filter(it=>it.available!==false).map(waShopMetaItemProduct);
}
async function sendCatalog(env, deps, c, phone, {category='', inboxId=''}={}){
  const cfg=waShopConfig(c);
  if(!cfg.catalog_id||!waShopHasProducts(cfg)) return {ok:false, error:'Link your catalog (or sync your products to it) first.'};
  const cr=deps.resolveMetaCredentials(c, inboxId?{inbox_id:inboxId}:cfg.inbox_id?{inbox_id:cfg.inbox_id}:{});
  if(!cr?.wa_token||!cr.wa_phone_id) return {ok:false, error:'WhatsApp is not connected for this number.'};
  const products=await catalogProducts(env, deps, c, cfg);
  const payload=waShopProductListPayload(phone, cfg.catalog_id, products, {category, header:category?String(category):'Our collection'});
  if(!payload) return {ok:false, error:category?`No products in “${category}” to show.`:'No products to show yet.'};
  const r=await sendWa(cr, payload);
  if(!r.ok) return {ok:false, error:`WhatsApp refused the catalog message: ${r.error}`};
  return {ok:true, count:payload.interactive.action.sections.reduce((s,x)=>s+x.product_items.length,0)};
}

// Engine hook (worker.js handleEngineWebhook): a browse ask gets the catalog as a WhatsApp product
// list instead of photos. Returns the history text, or null when it doesn't apply.
export async function waShopMaybeSendCatalog(env, deps, c, {phone, convId, inboxId, text, categories=[]}){
  const cfg=waShopConfig(c);
  if(!cfg.send_in_chat||!cfg.catalog_id||!waShopHasProducts(cfg)||!cfg.linked_at||!waShopIsCatalogAsk(text)) return null;
  const low=` ${String(text||'').toLowerCase()} `;
  const category=(categories||[]).find(n=>{ const k=String(n||'').trim().toLowerCase(); return k.length>=3&&low.includes(` ${k} `); })||'';
  const r=await sendCatalog(env, deps, c, phone, {category, inboxId});
  if(!r.ok) return null;
  if(convId) await deps.sendChatwootNote(env, c, convId, `🛍️ Sent the WhatsApp catalog${category?` (${category})`:''} — ${r.count} product${r.count===1?'':'s'}. The customer can add to cart and order right in WhatsApp.`).catch(()=>{});
  // What the customer saw — kept in the conversation history the AI reads next turn.
  return `Here's our ${category?category+' ':''}collection on WhatsApp 🛍️ Tap a product to see photos and price, add it to your cart, and send the order right here.`;
}

/* ── Relay: Meta → (Chatwoot, untouched) → carts and payments ─────────────────────────────── */
async function handleWebhookVerify(request, env, deps, cid){
  const url=new URL(request.url);
  if(url.searchParams.get('hub.mode')==='subscribe'&&url.searchParams.get('hub.verify_token')===await verifyToken(env, deps, cid))
    return new Response(url.searchParams.get('hub.challenge')||'', {status:200});
  return new Response('Verification failed', {status:403});
}

async function handleWebhook(request, env, deps, cid, ctx){
  const raw=await request.text();
  const c=await withCatalogToken(env, await deps.getClientById(env, cid));
  if(!c) return new Response('ok', {status:200});
  const cfg=waShopConfig(c), cr=creds(deps, c, cfg);
  const target=waShopChatwootTarget(c, cfg, cr);
  // Couplo (Nov 2026): a "Hi" sent with carts on got no reply — the relay counted any answer below
  // 500 (a 404/401 from a wrong inbox address) as delivered and told Meta "ok", so the message was
  // lost with no trace. Only a 2xx counts now; anything else is reported and Meta retries.
  let forwarded=!target, fwdStatus='no target';
  if(target){
    const ctl=new AbortController(); const timer=setTimeout(()=>ctl.abort(), 9000);
    try{
      const headers={'Content-Type':'application/json'};
      const sig=request.headers.get('X-Hub-Signature-256'); if(sig) headers['X-Hub-Signature-256']=sig;
      const r=await fetch(target, {method:'POST', headers, body:raw, signal:ctl.signal});
      forwarded=r.ok; fwdStatus=`HTTP ${r.status}`;
    }catch(e){ forwarded=false; fwdStatus=e?.name==='AbortError'?'timeout':String(e?.message||e); }
    finally{ clearTimeout(timer); }
  }
  const work=(async()=>{
    if(env.META_APP_SECRET&&!await deps.verifyMetaWebhookSignature(env, raw, request.headers.get('X-Hub-Signature-256'))) return;
    let body; try{ body=JSON.parse(raw); }catch(e){ return; }
    await waShopProcessWebhook(env, deps, c, body);
  })().catch(e=>deps.reportOpsError(env, 'wa shop webhook', e, {clientId:cid}));
  if(ctx?.waitUntil) ctx.waitUntil(work); else await work;
  // Chatwoot didn't take it → let Meta retry (cart processing is idempotent on the message id).
  if(!forwarded) await deps.reportOpsError(env, 'wa shop relay → Chatwoot forward failed', new Error(`${fwdStatus} from ${target}`), {clientId:cid});
  return new Response(forwarded?'ok':'retry', {status:forwarded?200:502});
}

export async function waShopProcessWebhook(env, deps, c, body){
  for(const entry of body?.entry||[]) for(const ch of entry.changes||[]){
    const v=ch.value||{};
    if(ch.field!=='messages') continue;
    const cr=deps.resolveMetaCredentials(c, {wa_phone_id:v.metadata?.phone_number_id})||creds(deps, c, waShopConfig(c));
    if(!cr?.wa_token) continue;
    const names=Object.fromEntries((v.contacts||[]).map(x=>[String(x.wa_id), x.profile?.name||'']));
    for(const m of v.messages||[]) if(m.type==='order') await handleCart(env, deps, c, cr, m, names[String(m.from)]||'');
    for(const st of v.statuses||[]){ const pay=waShopParsePayment(st); if(pay) await handlePayment(env, deps, c, cr, st, pay); }
  }
}

async function handleCart(env, deps, c, cr, m, name){
  const cart=waShopParseOrder(m);
  if(!cart?.items.length) return;
  const cfg=waShopConfig(c);
  const tableId=await deps.ecomResolveTable(env, c.Id, 'products');
  // Meta-managed catalog items (retailer ids not ours) resolve by their retailer id → name.
  const products=[...(tableId?await deps.ecomListClientRows(env, tableId, c.Id):[]), ...cfg.meta_items.map(waShopMetaItemProduct)];
  const order=waShopOrderFields(c.Id, cart, products, {phone:m.from, name});
  if(!await claimEvent(env, {id:m.id, client_id:c.Id, kind:'cart', order_ref:order.order_id, phone:order.customer_phone, total:order.total, currency:order.currency})) return;
  const lines=JSON.parse(order.line_items_json);

  // Shopify checkout: Shopify takes the payment and its order syncs back into Ecom Orders by webhook.
  if(cfg.payment_mode==='shopify_checkout'&&c.shopify_shop_domain&&c.shopify_access_token){
    const withVariants=[];
    for(const it of cart.items){
      const ref=waShopParseRetailerId(it.rid), p=waShopFindProduct(products, it.rid);
      let variantId=ref.shopifyVariantId||'';
      if(!variantId&&p?.shopify_product_id){
        const r=await deps.shopifyFetch(env, c.shopify_shop_domain, c.shopify_access_token, `/products/${p.shopify_product_id}.json?fields=variants`).catch(()=>null);
        const vs=r?.ok?((await r.json().catch(()=>({})))?.product?.variants||[]):[];
        variantId=String((vs.find(v=>!v.inventory_management||num(v.inventory_quantity)>0)||vs[0]||{}).id||'');
      }
      withVariants.push({variantId, quantity:it.qty});
    }
    const url=waShopShopifyCartUrl(c.shopify_shop_domain, withVariants);
    if(url){
      await sendWa(cr, {messaging_product:'whatsapp', to:order.customer_phone, type:'interactive', interactive:{type:'cta_url',
        body:{text:`${waShopOrderSummary(order, lines)}\n\nTap below to add your address and pay securely.`},
        action:{name:'cta_url', parameters:{display_text:'Checkout', url}}}});
      return;
    }
  }

  const ordersTable=await deps.ecomResolveTable(env, c.Id, 'orders');
  if(ordersTable){
    await deps.ensureEcomOrderFields(env, ordersTable);
    const r=await deps.ncFetch(env, `api/v2/tables/${ordersTable}/records`, {method:'POST', body:order});
    if(!r.ok) await deps.reportOpsError(env, 'wa shop cart → Ecom order', new Error(`HTTP ${r.status}`), {clientId:c.Id, ref:order.order_id});
  }
  // Guided checkout: details step by step, then the Order Summary — payment comes after Confirm.
  if(cfg.guided_checkout){
    let rowId=0;
    if(ordersTable){ const row=await findOrder(env, deps, c, ordersTable, order.order_id); rowId=row?.Id||0; }
    await waShopGuidedStartCheckout(env, deps, c, cr, {order, lines, rowId, profileName:name});
    return;
  }
  const summary=waShopOrderSummary(order, lines);
  if(cfg.payment_mode==='whatsapp_pay'&&cfg.payment_config){
    const pay=await sendWa(cr, waShopPaymentPayload(order.customer_phone, order, lines, {gateway:cfg.gateway, configName:cfg.payment_config}));
    await sendWa(cr, {messaging_product:'whatsapp', to:order.customer_phone, type:'text', text:{body:`${summary}\n\n📍 Please reply with your full delivery address and pincode.`}});
    if(!pay.ok) await deps.reportOpsError(env, 'wa shop payment message', new Error(pay.error), {clientId:c.Id, ref:order.order_id});
    return;
  }
  await sendWa(cr, {messaging_product:'whatsapp', to:order.customer_phone, type:'text', text:{body:`${summary}\n\n💵 Cash on delivery.\n📍 Please reply with your full delivery address and pincode to confirm.`}});
}

async function handlePayment(env, deps, c, cr, st, pay){
  if(!pay.ref||!(pay.paid||pay.failed)) return;
  if(!await claimEvent(env, {id:`pay:${st.id||pay.txn}:${pay.paid?'ok':'fail'}`, client_id:c.Id, kind:pay.paid?'payment':'payment_failed', order_ref:pay.ref, total:pay.amount, detail:pay.txn})) return;
  const ordersTable=await deps.ecomResolveTable(env, c.Id, 'orders');
  if(!ordersTable) return;
  const r=await deps.ncFetch(env, `api/v2/tables/${ordersTable}/records?where=${encodeURIComponent(`(client_id,eq,${c.Id})~and(order_id,eq,${pay.ref})`)}&limit=1`);
  const row=((await r.json().catch(()=>({})))?.list||[])[0];
  if(!row) return;
  // Guided checkout: the customer's open checkout for this order (the WhatsApp number that ordered).
  const waTo=digits(st.recipient_id||row.customer_phone);
  const guided=waShopConfig(c).guided_checkout?await waShopCheckoutGet(env, c.Id, waTo):null;
  const isGuided=!!guided&&guided.order_ref===pay.ref;
  if(pay.paid){
    await deps.ncFetch(env, `api/v2/tables/${ordersTable}/records`, {method:'PATCH', body:{Id:row.Id, status:'processing', payment_method:'WhatsApp Pay', notes:`${row.notes||''} Paid on WhatsApp${pay.method?` (${pay.method})`:''}${pay.txn?` · txn ${pay.txn}`:''}.`.trim()}});
    if(isGuided){
      await sendWa(cr, textPayload(waTo, babyShopConfirmedText(guided)));
      await waShopCheckoutSave(env, c.Id, waTo, {...guided, stage:'done', paid_at:new Date().toISOString()});
    }
    else if(row.customer_phone) await sendWa(cr, {messaging_product:'whatsapp', to:digits(row.customer_phone), type:'text', text:{body:`✅ Payment received for order ${pay.ref}. Thank you! We'll let you know when it ships.`}});
  }else if(isGuided){
    await sendWa(cr, textPayload(waTo, `⚠️ The payment for order ${pay.ref} didn't go through. Please try again from the *Review and pay* message above 💳`));
  }else if(row.customer_phone){
    await sendWa(cr, {messaging_product:'whatsapp', to:digits(row.customer_phone), type:'text', text:{body:`⚠️ The payment for order ${pay.ref} didn't go through. You can try again from the payment message above, or reply "COD" for cash on delivery.`}});
  }
}

/* ── Guided checkout (ecom-babyshop.js) ─────────────────────────────────────────────────────────
   State: one row per (client, WhatsApp number) in D1 wa_shop_checkout — the open order, the details
   given so far and the step being asked. The engine (worker.js engineBabyShopTurn) reads it for every
   customer message; the cart and payment webhooks above write it. */
const textPayload=(to, body)=>({messaging_product:'whatsapp', recipient_type:'individual', to:digits(to), type:'text', text:{body:String(body).slice(0,4096), preview_url:true}});
// Reply buttons (max 3, titles ≤ 20), with an optional photo on top.
export function waShopButtonsPayload(to, body, buttons, {imageUrl='', footer=''}={}){
  const list=(buttons||[]).slice(0,3).map(b=>({type:'reply', reply:{id:String(b.value).slice(0,256), title:String(b.title).slice(0,20)}}));
  return {messaging_product:'whatsapp', recipient_type:'individual', to:digits(to), type:'interactive', interactive:{
    type:'button', ...(imageUrl?{header:{type:'image', image:{link:imageUrl}}}:{}), body:{text:String(body).slice(0,1024)},
    ...(footer?{footer:{text:String(footer).slice(0,60)}}:{}), action:{buttons:list}}};
}
// "View catalogue" — the whole catalog behind one button (WhatsApp catalog_message).
export function waShopCatalogMessagePayload(to, body, thumbnailRid=''){
  return {messaging_product:'whatsapp', recipient_type:'individual', to:digits(to), type:'interactive', interactive:{
    type:'catalog_message', body:{text:String(body).slice(0,1024)},
    action:{name:'catalog_message', ...(thumbnailRid?{parameters:{thumbnail_product_retailer_id:String(thumbnailRid)}}:{})}}};
}

async function ensureCheckoutTable(env){
  if(!env?.DB) return false;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS wa_shop_checkout (client_id INTEGER NOT NULL, phone TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (client_id, phone))`).run().catch(()=>{});
  return true;
}
export async function waShopCheckoutGet(env, clientId, phone){
  if(!await ensureCheckoutTable(env)) return {};
  const row=await env.DB.prepare(`SELECT data_json FROM wa_shop_checkout WHERE client_id=? AND phone=?`).bind(Number(clientId), digits(phone)).first().catch(()=>null);
  try{ return JSON.parse(row?.data_json||'{}')||{}; }catch(e){ return {}; }
}
export async function waShopCheckoutSave(env, clientId, phone, data){
  if(!await ensureCheckoutTable(env)) return false;
  const at=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO wa_shop_checkout (client_id, phone, data_json, updated_at) VALUES (?,?,?,?) ON CONFLICT(client_id, phone) DO UPDATE SET data_json=excluded.data_json, updated_at=excluded.updated_at`)
    .bind(Number(clientId), digits(phone), JSON.stringify({...data, updated_at:at}).slice(0, 20000), at).run();
  return true;
}

async function findOrder(env, deps, c, ordersTable, ref){
  const r=await deps.ncFetch(env, `api/v2/tables/${ordersTable}/records?where=${encodeURIComponent(`(client_id,eq,${c.Id})~and(order_id,eq,${ref})`)}&limit=1`);
  return ((await r.json().catch(()=>({})))?.list||[])[0]||null;
}
async function patchOrder(env, deps, c, ctx, fields){
  const t=await deps.ecomResolveTable(env, c.Id, 'orders');
  if(!t) return false;
  const id=ctx.order_row_id||(await findOrder(env, deps, c, t, ctx.order_ref))?.Id;
  if(!id) return false;
  const r=await deps.ncFetch(env, `api/v2/tables/${t}/records`, {method:'PATCH', body:{Id:id, ...fields}});
  if(!r.ok) await deps.reportOpsError?.(env, 'wa shop guided order update', new Error(`HTTP ${r.status}`), {clientId:c.Id, ref:ctx.order_ref}).catch(()=>{});
  return r.ok;
}
function guidedCreds(deps, c, inboxId=''){
  const cfg=waShopConfig(c);
  return deps.resolveMetaCredentials(c, inboxId?{inbox_id:inboxId}:cfg.inbox_id?{inbox_id:cfg.inbox_id}:{});
}
// Sends one payload to the customer on the shop's WhatsApp number. {ok, error}
export async function waShopGuidedSend(env, deps, client, payload, {inboxId=''}={}){
  const c=await withCatalogToken(env, client);
  const cr=guidedCreds(deps, c, inboxId);
  if(!cr?.wa_token||!cr.wa_phone_id) return {ok:false, error:'WhatsApp is not connected for this number.'};
  const r=await sendWa(cr, payload);
  if(!r.ok) await deps.reportOpsError?.(env, `wa shop guided send (${payload?.interactive?.type||payload?.type})`, new Error(r.error), {clientId:c.Id}).catch(()=>{});
  return r;
}

// Cart in → order details step by step (asked by the engine from here on).
async function waShopGuidedStartCheckout(env, deps, c, cr, {order, lines, rowId, profileName}){
  const to=order.customer_phone;
  const prev=await waShopCheckoutGet(env, c.Id, to);
  // A cart sent while an earlier one was still open replaces it (the earlier order is cancelled).
  if(babyShopIsOpen(prev)&&prev.order_ref&&prev.order_ref!==order.order_id)
    await patchOrder(env, deps, c, prev, {status:'cancelled', notes:'Replaced by a newer WhatsApp cart.'}).catch(()=>{});
  // Details already given on an earlier order are kept, so a repeat customer only confirms.
  const keep=k=>String(prev?.[k]||'').trim();
  const ctx={order_ref:order.order_id, order_row_id:rowId||0, lines:lines.map(l=>({title:l.title, quantity:l.quantity, price:l.price, sku:l.sku, product_id:l.product_id})),
    total:order.total, currency:order.currency, wa_phone:to, profile_name:profileName||'', name:keep('name'), phone:keep('phone'), address:keep('address'), pincode:keep('pincode'), cart_at:new Date().toISOString()};
  ctx.stage=babyShopNextStep(ctx);
  await waShopCheckoutSave(env, c.Id, to, ctx);
  await sendWa(cr, textPayload(to, babyShopText('cart', {count:lines.reduce((s,l)=>s+num(l.quantity),0), total:order.total, currency:order.currency})));
  const step=babyShopStepPrompt(ctx, {waPhone:to});
  const r=await sendWa(cr, step.buttons.length?waShopButtonsPayload(to, step.text, step.buttons):textPayload(to, step.text));
  if(!r.ok) await deps.reportOpsError?.(env, 'wa shop guided first step', new Error(r.error), {clientId:c.Id, ref:order.order_id}).catch(()=>{});
}

// Explore Products → the catalog ("View catalogue"), else the product list. {ok, text}
export async function waShopGuidedExplore(env, deps, client, phone, {inboxId='', body=''}={}){
  const c=await withCatalogToken(env, client);
  const cfg=waShopConfig(c);
  const text=body||babyShopText('explore');
  if(!cfg.catalog_id) return {ok:false, error:'No catalog linked.'};
  const cr=guidedCreds(deps, c, inboxId);
  if(!cr?.wa_token||!cr.wa_phone_id) return {ok:false, error:'WhatsApp is not connected for this number.'};
  const products=await catalogProducts(env, deps, c, cfg).catch(()=>[]);
  const thumb=products[0]?waShopRetailerId(products[0]):'';
  let r=await sendWa(cr, waShopCatalogMessagePayload(phone, text, thumb));
  if(!r.ok){
    const list=waShopProductListPayload(phone, cfg.catalog_id, products, {header:'Our collection', body:text});
    if(list) r=await sendWa(cr, list);
  }
  if(!r.ok) await deps.reportOpsError?.(env, 'wa shop guided catalogue', new Error(r.error), {clientId:c.Id}).catch(()=>{});
  return {ok:r.ok, text, error:r.error};
}

// Confirm Order → details onto the Ecom order, then WhatsApp Pay or cash on delivery. {ctx, text}
export async function waShopGuidedConfirm(env, deps, client, phone, ctx, {inboxId=''}={}){
  const c=await withCatalogToken(env, client);
  const cfg=waShopConfig(c);
  // customer_phone stays the WhatsApp number that ordered (chat links, shipped message); a different
  // contact number for the courier goes on the address.
  const contact=digits(ctx.phone), waNum=digits(ctx.wa_phone||phone);
  const address=[ctx.address, ctx.pincode&&!String(ctx.address||'').includes(ctx.pincode)?`PIN ${ctx.pincode}`:'',
    contact&&contact!==waNum?`Contact: +${contact}`:''].filter(Boolean).join(' — ');
  const base={customer_name:ctx.name||'', customer_phone:waNum, delivery_address:address.slice(0,500)};
  const cr=guidedCreds(deps, c, inboxId);
  if(cfg.payment_mode==='whatsapp_pay'&&cfg.payment_config&&cr?.wa_token){
    await patchOrder(env, deps, c, ctx, {...base, notes:`WhatsApp cart — details confirmed, waiting for payment.`});
    const mins=cfg.pay_within_mins;
    const payBody=`Please make the payment${mins?` within ${mins} mins`:''} 👇
Order ${ctx.order_ref} · ${(ctx.lines||[]).length} item${(ctx.lines||[]).length===1?'':'s'}`;
    const order={order_id:ctx.order_ref, total:ctx.total, currency:ctx.currency||'INR'};
    const r=await sendWa(cr, waShopPaymentPayload(phone, order, ctx.lines||[], {gateway:cfg.gateway, configName:cfg.payment_config, body:payBody, expiresInMins:mins}));
    if(r.ok) return {ctx:{...ctx, stage:'pay', confirmed_at:new Date().toISOString()}, text:payBody, sent:true};
    await deps.reportOpsError?.(env, 'wa shop guided payment message', new Error(r.error), {clientId:c.Id, ref:ctx.order_ref}).catch(()=>{});
    // Payment message refused → fall through to cash on delivery rather than leave the order hanging.
  }
  await patchOrder(env, deps, c, ctx, {...base, status:'processing', payment_method:'Cash on delivery', notes:'WhatsApp cart — confirmed by the customer (cash on delivery).'});
  return {ctx:{...ctx, stage:'done', confirmed_at:new Date().toISOString(), cod:true}, text:babyShopConfirmedText(ctx, {cod:true}), sent:false};
}

// Cancel & Reorder → the order is cancelled and the catalogue is sent again.
export async function waShopGuidedCancel(env, deps, client, phone, ctx, {inboxId=''}={}){
  const c=await withCatalogToken(env, client);
  if(ctx.order_ref) await patchOrder(env, deps, c, ctx, {status:'cancelled', notes:'Cancelled by the customer on WhatsApp (Cancel & Reorder).'});
  const text=babyShopText('cancelled', {ctx});
  const r=await waShopGuidedExplore(env, deps, c, phone, {inboxId, body:text});
  return {ctx:{...ctx, stage:'cancelled', cancelled_at:new Date().toISOString()}, text, sent:r.ok};
}

// Ecom → Orders: an order from the guided WhatsApp shop set to Shipped → "Your order is on the way".
// Only free-form inside WhatsApp's 24-hour window; outside it Meta refuses and staff are told why.
export async function waShopGuidedShipped(env, deps, client, order){
  const c=await withCatalogToken(env, client);
  const cfg=waShopConfig(c);
  if(!cfg.guided_checkout||String(order?.taken_by||'')!==WA_SHOP_TAKEN_BY) return {ok:false, skipped:true};
  const to=digits(order.customer_phone);
  if(!to) return {ok:false, error:'The order has no phone number.'};
  const ctx=await waShopCheckoutGet(env, c.Id, to);
  // Delivered to the WhatsApp number that ordered (it can differ from the contact number given).
  const waTo=ctx.order_ref===order.order_id&&ctx.wa_phone?digits(ctx.wa_phone):to;
  const text=babyShopShippedText({tracking:order.tracking_number||'', invoice:order.invoice_no||'', url:order.tracking_url||'', ref:order.order_id||''});
  const r=await waShopGuidedSend(env, deps, c, textPayload(waTo, text));
  if(r.ok&&ctx.order_ref===order.order_id) await waShopCheckoutSave(env, c.Id, waTo, {...ctx, stage:'shipped', shipped_at:new Date().toISOString()}).catch(()=>{});
  return {ok:r.ok, error:r.error, text};
}
export {BSHOP_BUTTONS as WA_SHOP_GUIDED_BUTTONS};

// Daily: keep price, stock and photos in the WhatsApp catalog in step with Ecom Products.
export async function waShopDailySync(env, deps, client){
  const c=await withCatalogToken(env, client);
  const cfg=waShopConfig(c);
  if(cfg.catalog_id && cfg.linked_at){
    const info=await fetchCatalogInfo(cfg.catalog_id, waShopTokens(c, creds(deps, c, cfg), 'catalog')).catch(()=>null);
    if(info?.ok) await saveConfig(env, deps, c, {catalog_name:info.name, catalog_count:info.count, meta_items:info.items.slice(0,100), meta_items_at:new Date().toISOString()}).catch(()=>{});
  }
  if(!cfg.catalog_id||!cfg.synced_at) return;
  try{ await syncCatalog(env, deps, c); }catch(e){ await deps.reportOpsError(env, 'wa shop daily catalog sync', e, {clientId:c.Id}); }
}

export async function waShopHandleRoute(request, env, deps, url, ctx){
  const p=url.pathname, m=request.method;
  const hook=p.match(/^\/wa\/shop\/webhook\/(\d+)$/);
  if(hook) return m==='GET'?handleWebhookVerify(request, env, deps, hook[1]):m==='POST'?handleWebhook(request, env, deps, hook[1], ctx):null;
  if(p==='/ecom/wa-shop/status'&&m==='GET') return handleStatus(request, env, deps);
  if(p==='/ecom/wa-shop/config'&&m==='POST') return handleConfig(request, env, deps);
  if(p==='/ecom/wa-shop/connect'&&m==='POST') return handleConnect(request, env, deps);
  if(p==='/ecom/wa-shop/sync'&&m==='POST') return handleSync(request, env, deps);
  if(p==='/ecom/wa-shop/carts'&&m==='POST') return handleCarts(request, env, deps);
  if(p==='/ecom/wa-shop/send'&&m==='POST') return handleSend(request, env, deps);
  if(p==='/ecom/wa-shop/ads'&&m==='GET') return handleAds(request, env, deps);
  if(p==='/ecom/wa-shop/bc/templates'&&m==='GET') return handleBcTemplates(request, env, deps);
  if(p==='/ecom/wa-shop/bc/templates'&&m==='POST') return handleBcTemplateCreate(request, env, deps);
  if(p==='/ecom/wa-shop/bc/audience'&&m==='POST') return handleBcAudience(request, env, deps);
  if(p==='/ecom/wa-shop/bc/send'&&m==='POST') return handleBcSend(request, env, deps);
  return null;
}

/* ── Optional growth features (Nov 2026, Couplo) ─────────────────────────────────────────────────
   All three are off until switched on in Ecom → 🛍️ WhatsApp Shop; nothing above changes when off.
   1. first_catalog — a brand-new WhatsApp customer gets the catalog with the bot's first reply.
   2. ads_on + ad_map — a chat that starts from a mapped Click-to-WhatsApp ad gets that product's
      card (or that category's catalog) straight away.
   3. broadcast_on — a "catalog template" (Meta marketing template with a View items button) can
      be sent to past customers / leads any time, outside the 24-hour window. Sent straight
      through the Cloud API (Chatwoot can't send this template type), in small batches the page
      drives, opted-out contacts left out. */

// [{ad_id, ad_name, kind:'product'|'category', target, label}] — cleaned, max 100, one per ad.
export function waShopCleanAdMap(list){
  const out=[], seen=new Set();
  for(const x of Array.isArray(list)?list:[]){
    const ad=digits(x?.ad_id), kind=x?.kind==='category'?'category':'product', target=String(x?.target||'').trim().slice(0,120);
    if(!ad||!target||seen.has(ad)) continue;
    seen.add(ad);
    out.push({ad_id:ad, ad_name:String(x?.ad_name||'').trim().slice(0,120), kind, target, label:String(x?.label||'').trim().slice(0,120)});
    if(out.length>=100) break;
  }
  return out;
}
// A single product card with Add to cart.
export function waShopProductPayload(to, catalogId, retailerId, body='Tap to see photos and price, then add it to your cart 🛒'){
  return {messaging_product:'whatsapp', recipient_type:'individual', to:digits(to), type:'interactive', interactive:{
    type:'product', body:{text:String(body).slice(0,1024)}, action:{catalog_id:String(catalogId), product_retailer_id:String(retailerId)}}};
}
// What, if anything, to send on an incoming customer message. Pure — the engine hook below sends it.
export function waShopInboundPlan(cfg, {isNewLead=false, adId='', channel='whatsapp'}={}){
  if(String(channel||'whatsapp').toLowerCase()==='instagram') return null;
  if(!cfg?.catalog_id||!cfg.linked_at||!waShopHasProducts(cfg)) return null;
  const ad=digits(adId);
  if(cfg.ads_on&&ad){
    const hit=(cfg.ad_map||[]).find(x=>x.ad_id===ad);
    if(hit) return {kind:hit.kind==='category'?'ad_category':'ad_product', target:hit.target, label:hit.label||hit.target, ad_id:ad};
  }
  // Guided checkout sends its own welcome (Explore Products → catalogue) — no catalog on top of it.
  if(cfg.first_catalog&&isNewLead&&!cfg.guided_checkout) return {kind:'first_catalog'};
  return null;
}
// Engine hook (worker.js handleEngineWebhook, next to the welcome video): sends the planned
// catalog / product card before the AI reply. Returns a line for the reply prompt ("## Just Sent"),
// or '' when nothing was sent. Never throws.
export async function waShopOnInbound(env, deps, client, {phone, inboxId='', isNewLead=false, adId='', channel='whatsapp'}={}){
  try{
    const c=await withCatalogToken(env, client);
    const cfg=waShopConfig(c);
    const plan=waShopInboundPlan(cfg, {isNewLead, adId, channel});
    if(!plan) return '';
    let r, note='';
    if(plan.kind==='ad_product'){
      const cr=deps.resolveMetaCredentials(c, inboxId?{inbox_id:inboxId}:cfg.inbox_id?{inbox_id:cfg.inbox_id}:{});
      if(!cr?.wa_token||!cr.wa_phone_id) return '';
      r=await sendWa(cr, waShopProductPayload(phone, cfg.catalog_id, plan.target));
      note=`The customer came from our ad for "${plan.label}" and was just sent that product's WhatsApp card (photos, price, Add to cart) before this reply. Do not list or describe other products unless asked; welcome them and invite them to tap the card to see it and add it to their cart.`;
    }else{
      const category=plan.kind==='ad_category'?plan.target:'';
      r=await sendCatalog(env, deps, c, phone, {category, inboxId});
      note=category
        ? `The customer came from our ad for "${plan.label}" and was just sent our ${category} catalog in WhatsApp (tappable product cards with Add to cart) before this reply. Do not list the products again; invite them to tap "View items".`
        : `The customer was just sent our product catalog in WhatsApp (tappable product cards with Add to cart) before this reply. Do not list the products again; you may briefly invite them to tap "View items" to browse and order.`;
    }
    if(!r?.ok){ await deps.reportOpsError?.(env, `wa shop ${plan.kind}`, new Error(r?.error||'send failed'), {clientId:c.Id}).catch(()=>{}); return ''; }
    if(await ensureEventsTable(env)) await claimEvent(env, {id:`${plan.kind}:${c.Id}:${digits(phone)}:${Date.now()}`, client_id:c.Id, kind:plan.kind, phone:digits(phone), detail:plan.ad_id||plan.target||''}).catch(()=>{});
    return note;
  }catch(e){ await deps.reportOpsError?.(env, 'wa shop inbound catalog', e, {clientId:client?.Id}).catch(()=>{}); return ''; }
}

// Ads (from Reports → Ads ROI's synced list) and products, for the ad → product picker.
async function handleAds(request, env, deps){
  const {c, error}=await session(request, env, deps); if(error) return error;
  const cfg=waShopConfig(c);
  let ads=[];
  if(env.DB){
    const rows=(await env.DB.prepare(`SELECT ad_id, ad_name, campaign_name, status FROM meta_ads_ads WHERE client_id=? ORDER BY CASE WHEN status='ACTIVE' THEN 0 ELSE 1 END, updated_at DESC LIMIT 300`).bind(Number(c.Id)).all().catch(()=>({results:[]})))?.results||[];
    ads=rows.map(r=>({ad_id:String(r.ad_id), ad_name:String(r.ad_name||''), campaign:String(r.campaign_name||''), active:r.status==='ACTIVE'}));
  }
  const products=(await catalogProducts(env, deps, c, cfg).catch(()=>[])).map(p=>({rid:waShopRetailerId(p), name:String(p.name||p.title||p.sku||''), category:String(p.category||'')}));
  return deps.json({ads, products, categories:[...new Set(products.map(p=>p.category).filter(Boolean))].sort()});
}

// Catalog templates = this WhatsApp account's templates with a "View items" (MPM) button.
export const WA_SHOP_BC_NAME_RE=/^[a-z0-9_]{1,500}$/;
export function waShopIsCatalogTemplate(t){
  return (t?.components||[]).some(cm=>String(cm.type).toUpperCase()==='BUTTONS'&&(cm.buttons||[]).some(b=>String(b.type).toUpperCase()==='MPM'));
}
export function waShopCatalogTemplateBody({name, language='en', header, body}){
  return {name, language, category:'MARKETING', components:[
    {type:'HEADER', format:'TEXT', text:String(header).slice(0,60)},
    {type:'BODY', text:String(body).slice(0,1024)},
    {type:'BUTTONS', buttons:[{type:'MPM', text:'View items'}]},
  ]};
}
export function waShopCatalogTemplateSend(to, {name, language='en'}, sections){
  const first=sections?.[0]?.product_items?.[0]?.product_retailer_id||'';
  return {messaging_product:'whatsapp', recipient_type:'individual', to:digits(to), type:'template', template:{name, language:{code:language}, components:[
    {type:'button', sub_type:'mpm', index:0, parameters:[{type:'action', action:{thumbnail_product_retailer_id:first, sections}}]},
  ]}};
}
async function bcContext(request, env, deps){
  const s=await session(request, env, deps); if(s.error) return s;
  const cfg=waShopConfig(s.c), cr=creds(deps, s.c, cfg);
  if(!cfg.broadcast_on) return {error:deps.json({error:'Turn on “Catalog broadcasts” first.'}, 400)};
  if(!cr?.wa_token||!cr.waba_id||!cr.wa_phone_id) return {error:deps.json({error:'Connect WhatsApp first (Settings → Channels).'}, 400)};
  return {...s, cfg, cr};
}
async function handleBcTemplates(request, env, deps){
  const {cr, error}=await bcContext(request, env, deps); if(error) return error;
  const r=await graph(`${cr.waba_id}/message_templates?fields=name,status,language,category,components,rejected_reason&limit=200`, cr.wa_token);
  if(!r.ok) return deps.json({error:`Meta: ${r.error}`}, 502);
  const list=(r.data?.data||[]).filter(waShopIsCatalogTemplate).map(t=>{
    const part=type=>(t.components||[]).find(cm=>String(cm.type).toUpperCase()===type)||{};
    return {name:t.name, language:t.language, status:t.status, rejected_reason:t.rejected_reason||'', header:part('HEADER').text||'', body:part('BODY').text||''};
  });
  return deps.json({templates:list});
}
async function handleBcTemplateCreate(request, env, deps){
  const {cr, error}=await bcContext(request, env, deps); if(error) return error;
  const b=await request.json().catch(()=>({}));
  const name=String(b.name||'').trim().toLowerCase().replace(/[\s-]+/g,'_');
  if(!WA_SHOP_BC_NAME_RE.test(name)) return deps.json({error:'Template name: lowercase letters, numbers and _ only, e.g. new_arrivals_nov'}, 400);
  const header=String(b.header||'').trim(), body=String(b.body||'').trim();
  if(!header||!body) return deps.json({error:'Add a title and a message.'}, 400);
  if(/\{\{\d+\}\}/.test(header+body)) return deps.json({error:'Leave out {{1}}-style placeholders — catalog templates are sent as written.'}, 400);
  const language=/^[a-z]{2}(_[A-Z]{2})?$/.test(String(b.language||''))?b.language:'en';
  const r=await graph(`${cr.waba_id}/message_templates`, cr.wa_token, {method:'POST', body:waShopCatalogTemplateBody({name, language, header, body})});
  if(!r.ok) return deps.json({error:`Meta refused the template: ${r.error}`}, 502);
  return deps.json({ok:true, name, status:r.data?.status||'PENDING'});
}
// Phone numbers to send to: past WhatsApp Shop / Ecom customers, or every WhatsApp lead. Opted-out
// leads and Instagram-only contacts are always left out.
async function handleBcAudience(request, env, deps){
  const {c, error}=await bcContext(request, env, deps); if(error) return error;
  const b=await request.json().catch(()=>({}));
  const audience=b.audience==='leads'?'leads':'customers';
  const leads=[];
  if(deps.leadsTable) for(let offset=0; offset<50000; offset+=1000){
    const qs=new URLSearchParams({where:`(ClientId,eq,${c.Id})`, limit:'1000', offset:String(offset), fields:'Phone,OptOut,Channel'});
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?${qs.toString()}`);
    if(!r.ok) break;
    const list=(await r.json().catch(()=>({})))?.list||[];
    leads.push(...list);
    if(list.length<1000) break;
  }
  const optedOut=new Set(leads.filter(l=>String(l.OptOut||'')==='Yes').map(l=>digits(l.Phone)));
  let phones=[];
  if(audience==='leads') phones=leads.filter(l=>String(l.Channel||'').toLowerCase()!=='instagram').map(l=>digits(l.Phone));
  else{
    const t=await deps.ecomResolveTable(env, c.Id, 'orders');
    if(t) phones=(await deps.ecomListClientRows(env, t, c.Id, '', 'customer_phone')).map(r=>digits(r.customer_phone));
  }
  phones=[...new Set(phones.filter(p=>p.length>=10&&p.length<=15&&!optedOut.has(p)))];
  return deps.json({audience, phones, count:phones.length, opted_out:optedOut.size});
}
// One batch (max 25) — the page sends the list in batches and shows progress.
async function handleBcSend(request, env, deps){
  const {c, cfg, cr, error}=await bcContext(request, env, deps); if(error) return error;
  const b=await request.json().catch(()=>({}));
  const name=String(b.template||''), language=String(b.language||'en');
  if(!WA_SHOP_BC_NAME_RE.test(name)) return deps.json({error:'Pick an approved catalog template.'}, 400);
  const phones=[...new Set((Array.isArray(b.phones)?b.phones:[]).map(digits).filter(p=>p.length>=10))].slice(0,25);
  if(!phones.length) return deps.json({error:'No numbers in this batch.'}, 400);
  const sections=waShopSections(await catalogProducts(env, deps, c, cfg), b.category||'');
  if(!sections.length) return deps.json({error:b.category?`No products in “${b.category}” to show.`:'No products to show yet.'}, 400);
  const runId=String(b.run_id||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,40)||String(Date.now());
  const events=await ensureEventsTable(env);
  let sent=0; const failed=[];
  for(const to of phones){
    // A retried batch never messages the same customer twice in one run.
    if(events&&!await claimEvent(env, {id:`bc:${c.Id}:${runId}:${to}`, client_id:c.Id, kind:'broadcast', phone:to, detail:name})) continue;
    const r=await sendWa(cr, waShopCatalogTemplateSend(to, {name, language}, sections));
    if(r.ok) sent++; else failed.push({phone:to, error:r.error});
  }
  return deps.json({ok:true, sent, failed});
}
