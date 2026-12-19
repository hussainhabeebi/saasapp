// Ecom Orders: the parts that used to run in n8n, now pure helpers for the Worker.
//   1. Orders Google Sheet → Ecom Orders (column detection + upsert by order_id). Replaces the
//      n8n webhooks `leadvyne-ecom-sheet-headers` and `leadvyne-ecom-sync`.
//   2. Order status change → the client's chosen WhatsApp template (Received / Shipped /
//      Delivered, ecom_wa_templates). Replaces the n8n `leadvyne-ecom-order-event` workflow that a
//      NocoDB after.update webhook used to call.
// Everything here is side-effect free; the Worker (worker.js) does the fetching and writing.

// The Orders sheet columns a client can map, same keys as ecom.html's ORDER_FIELDS.
export const ESO_ORDER_FIELDS=['order_id','customer_name','customer_phone','customer_email','order_date','items','total','currency','status','delivery_address','notes'];
export const ESO_MAX_ROWS=5000;

export function esoParseCsv(text){
  const out=[]; let row=[], cell='', q=false;
  const s=String(text||'').replace(/^﻿/, '');
  for(let i=0;i<s.length;i++){
    const ch=s[i];
    if(q){ if(ch==='"'){ if(s[i+1]==='"'){ cell+='"'; i++; } else q=false; } else cell+=ch; }
    else if(ch==='"') q=true;
    else if(ch===','){ row.push(cell); cell=''; }
    else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&s[i+1]==='\n') i++; row.push(cell); out.push(row); row=[]; cell=''; }
    else cell+=ch;
  }
  row.push(cell); out.push(row);
  return out.filter(r=>r.some(x=>String(x).trim())).map(r=>r.map(x=>String(x).trim()));
}

// The header row as the client sees it: trimmed, blanks dropped, duplicates kept once.
export function esoHeaders(rows){
  const seen=new Set(), out=[];
  for(const h of (rows?.[0]||[])){ const t=String(h||'').trim(); if(t && !seen.has(t)){ seen.add(t); out.push(t); } }
  return out;
}

// Sheet rows → Ecom order fields, using the saved column map ({order_id:'Order #', …}). Rows with
// no order id are skipped (nothing to match a later sync on); a later duplicate id wins.
export function esoMapRows(rows, columnMap){
  const header=(rows?.[0]||[]).map(h=>String(h||'').trim());
  const idx={};
  for(const key of ESO_ORDER_FIELDS){
    const col=String(columnMap?.[key]||'').trim();
    if(!col) continue;
    const i=header.indexOf(col);
    if(i>=0) idx[key]=i;
  }
  if(idx.order_id===undefined) return {error:'Map the Order ID column first — it is how synced orders are matched.', orders:[], skipped:0};
  const byId=new Map(); let skipped=0;
  for(const r of (rows||[]).slice(1, ESO_MAX_ROWS+1)){
    const o={};
    for(const [key, i] of Object.entries(idx)){ const v=String(r[i]??'').trim(); if(v!=='') o[key]=v; }
    if(!o.order_id){ skipped++; continue; }
    if(o.status) o.status=o.status.toLowerCase().replace(/\s+/g,'_');
    if(o.total!==undefined){ const t=String(o.total).replace(/[^0-9.\-]/g,''); const n=Number(t); if(/\d/.test(t) && Number.isFinite(n)) o.total=n; else delete o.total; }
    byId.set(o.order_id, o);
  }
  return {orders:[...byId.values()], skipped};
}

// Given the client's existing orders (with Id + order_id) and the sheet's, what to create and
// what to patch. A patch only carries fields whose value actually differs.
export function esoPlanUpsert(existing, incoming){
  const have=new Map();
  for(const e of existing||[]) if(e?.order_id!==undefined && e?.order_id!==null && e.order_id!=='') have.set(String(e.order_id), e);
  const create=[], update=[];
  for(const o of incoming||[]){
    const cur=have.get(String(o.order_id));
    if(!cur){ create.push(o); continue; }
    const diff={};
    for(const [k, v] of Object.entries(o)) if(k!=='order_id' && String(cur[k]??'')!==String(v)) diff[k]=v;
    if(Object.keys(diff).length) update.push({Id:cur.Id, before:cur, fields:diff});
  }
  return {create, update};
}

// ── Order status → WhatsApp template ─────────────────────────────────────────────────────────
const ESO_STATUS_KIND={
  received:'received', confirmed:'received', processing:'received',
  shipped:'shipped', dispatched:'shipped', out_for_delivery:'shipped',
  delivered:'delivered', completed:'delivered',
};
export function esoStatusKind(status){
  return ESO_STATUS_KIND[String(status||'').trim().toLowerCase().replace(/[\s-]+/g,'_')]||'';
}
// The template to send when an order moves from `before` to `after`, or '' for none. Moving
// between two statuses of the same kind (received → processing) sends nothing new.
export function esoNotifyKind(before, after){
  const k=esoStatusKind(after);
  if(!k) return '';
  return esoStatusKind(before)===k?'':k;
}

export function esoTemplateConfig(raw){
  let v=raw;
  if(typeof raw==='string'){ try{ v=JSON.parse(raw||'{}'); }catch(e){ v={}; } }
  return (v&&typeof v==='object'&&v.config&&typeof v.config==='object')?v.config:{};
}

export function esoTemplateVars(order, c){
  let items=order?.items??'';
  if(typeof items!=='string'){ try{ items=JSON.stringify(items); }catch(e){ items=String(items); } }
  return {
    customer_name:String(order?.customer_name||'').trim()||'Customer',
    order_id:String(order?.order_id||order?.Id||''),
    items:String(items).slice(0, 900),
    notes:String(order?.notes||'').slice(0, 900),
    review_link:String(c?.review_link||''),
    store_name:String(c?.client_name||''),
  };
}

// Digits only, in international form. A local number gets a country code: 10 digits (after a
// leading 0 is dropped) are Indian mobiles → 91; 9 digits for a store whose own WhatsApp number
// is in the UAE → 971. Anything else is assumed to already carry its country code.
export function esoPhone(raw, c){
  let d=String(raw||'').replace(/\D/g,'').replace(/^00/,'');
  if(!d) return '';
  if((d.length===11||d.length===10) && d.startsWith('0')) d=d.slice(1);
  const own=String(c?.wa_display_phone||'').replace(/\D/g,'');
  if(d.length===10) d='91'+d;
  else if(d.length===9 && own.startsWith('971')) d='971'+d;
  return d.length>=10?d:'';
}

// Meta's template list → [{name, language, var_count}] of approved templates, the shape the
// ecom.html picker has always used.
export function esoTemplatesFromGraph(data){
  const out=[];
  for(const t of data?.data||[]){
    if(String(t?.status||'').toUpperCase()!=='APPROVED') continue;
    const body=(t.components||[]).find(x=>String(x?.type||'').toUpperCase()==='BODY');
    const nums=[...String(body?.text||'').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(m=>Number(m[1]));
    out.push({name:t.name, language:t.language, category:t.category||'', var_count:nums.length?Math.max(...nums):0});
  }
  return out;
}
