// Ecom Google Sheets, kept up to date by themselves (ecommerce accounts only).
//
//   Orders sheet → Ecom Orders   checked every minute, and when somebody opens the Orders page.
//   Leads → the leads sheet      checked every minute with a cheap "did any lead change?" probe.
//
// The "Sync Orders Now" button makes the sheet win over everything: every cell that differs from
// the order is written. Run unattended every minute, that would undo what staff change in the
// dashboard (status, address…) and bring back orders they deleted. So the automatic run remembers
// the sheet as it last saw it (ecom_sheet_snapshot) and only applies what changed IN THE SHEET
// since: a new row becomes an order, an edited cell updates that field, nothing else is touched.
// The first automatic run on a sheet (or after its link / columns change) adds the missing orders
// and otherwise only takes the snapshot; how many orders differ is reported, not changed.
//
// deps = { isEcom(c), sheetRows(env,url), ordersTable(env,cid), readOrders(env,table,cid) → rows|null,
//          bulkWrite(env,table,method,rows), notifyStatus(env,c,before,after), leadsProbe(env,cid) → string|null,
//          syncLeadsSheet(env,c), listClients(env), leadsSheetReady(env), reportError(env,where,err,extra) }
import {esoMapRows,esoPlanUpsert} from './ecom-sheet-orders.js';
import {onceForKey} from './isolate-once.js';

export const ESA_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS ecom_sheet_sync (client_id INTEGER NOT NULL, kind TEXT NOT NULL, config_key TEXT NOT NULL DEFAULT '', hash TEXT NOT NULL DEFAULT '', lock_until INTEGER NOT NULL DEFAULT 0, checked_at INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, full_at INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0, synced_at TEXT, error TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0, differs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, kind))`,
  `CREATE TABLE IF NOT EXISTS ecom_sheet_snapshot (client_id INTEGER NOT NULL, order_id TEXT NOT NULL, row_json TEXT NOT NULL, PRIMARY KEY (client_id, order_id))`,
];
const LOCK_MS=3*60*1000, MAX_BACKOFF_MIN=60, NOTIFY_CAP=50;
const MIN_GAP_MS=20*1000;          // opening Orders repeatedly doesn't re-read the sheet each time
const LEADS_FULL_MS=15*60*1000;    // staff renames etc. don't touch a lead: full look this often
const PER_TICK=20, PARALLEL=4;     // Google allows 60 reads a minute for the service account

const _ready=new WeakMap();
const ensure=env=>env.DB?onceForKey(_ready, env.DB, async()=>{ for(const s of ESA_SCHEMA) await env.DB.prepare(s).run(); return true; }):Promise.resolve(false);

async function sha(v){
  const b=await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(v)));
  return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export function esaOrdersConfig(c){
  let saved={}; try{ saved=JSON.parse(c?.ecom_orders_column_map||'{}')||{}; }catch(e){}
  return {url:String(c?.ecom_orders_sheet||'').trim(), map:saved.map&&typeof saved.map==='object'?saved.map:{}};
}
export const esaOrdersReady=c=>{ const o=esaOrdersConfig(c); return !!o.url&&!!String(o.map.order_id||'').trim(); };

// What an automatic run changes. snapshot: Map(order_id → the sheet row last seen), or null for a
// first run. Returns {create, update:[{Id,before,fields}], differs}.
export function esaPlanAuto(existing, incoming, snapshot){
  const have=new Map();
  for(const e of existing||[]) if(e?.order_id!==undefined&&e.order_id!==null&&e.order_id!=='') have.set(String(e.order_id), e);
  const create=[], update=[]; let differs=0;
  for(const o of incoming||[]){
    const id=String(o.order_id), cur=have.get(id), seen=snapshot?.get(id);
    if(!cur){ if(!seen) create.push(o); continue; }   // seen before but gone: staff deleted it
    const diff={};
    for(const [k, v] of Object.entries(o)) if(k!=='order_id' && String(cur[k]??'')!==String(v)) diff[k]=v;
    if(!Object.keys(diff).length) continue;
    if(!snapshot){ differs++; continue; }
    const fields=seen?Object.fromEntries(Object.entries(diff).filter(([k, v])=>String(seen[k]??'')!==String(v))):diff;
    if(Object.keys(fields).length) update.push({Id:cur.Id, before:cur, fields});
  }
  return {create, update, differs};
}

async function rowOf(env, cid, kind){ return env.DB.prepare(`SELECT * FROM ecom_sheet_sync WHERE client_id=? AND kind=?`).bind(cid, kind).first(); }
async function claim(env, cid, kind, now){
  await env.DB.prepare(`INSERT OR IGNORE INTO ecom_sheet_sync (client_id, kind) VALUES (?,?)`).bind(cid, kind).run();
  const r=await env.DB.prepare(`UPDATE ecom_sheet_sync SET lock_until=? WHERE client_id=? AND kind=? AND lock_until<?`).bind(now+LOCK_MS, cid, kind, now).run();
  return !!r.meta?.changes;
}
async function finish(env, cid, kind, fields){
  const f={lock_until:0, ...fields}, k=Object.keys(f);
  await env.DB.prepare(`UPDATE ecom_sheet_sync SET ${k.map(x=>x+'=?').join(', ')} WHERE client_id=? AND kind=?`).bind(...k.map(x=>f[x]), cid, kind).run();
}
async function fail(env, cid, kind, row, e, now){
  const fails=Math.min(20, Number(row?.fails||0)+1);
  await finish(env, cid, kind, {error:String(e?.message||e).slice(0, 400), fails, checked_at:now, next_at:now+Math.min(MAX_BACKOFF_MIN, 2**(fails-1))*60000});
}
async function readSnapshot(env, cid){
  const {results}=await env.DB.prepare(`SELECT order_id, row_json FROM ecom_sheet_snapshot WHERE client_id=?`).bind(cid).all();
  const out=new Map();
  for(const r of results||[]){ try{ out.set(r.order_id, JSON.parse(r.row_json)); }catch(e){} }
  return out;
}
async function writeSnapshot(env, cid, orders, before){
  const st=[];
  for(const o of orders){
    const j=JSON.stringify(o), id=String(o.order_id);
    if(before&&JSON.stringify(before.get(id))===j) continue;
    st.push(env.DB.prepare(`INSERT INTO ecom_sheet_snapshot (client_id, order_id, row_json) VALUES (?,?,?) ON CONFLICT(client_id, order_id) DO UPDATE SET row_json=excluded.row_json`).bind(cid, id, j));
  }
  for(let i=0; i<st.length; i+=50) await env.DB.batch(st.slice(i, i+50));
}

// One Orders-sheet sync. manual: the button — every difference is applied, sheet wins.
// Returns {ok, created, updated, …} | {busy} | {skipped}; throws with a message staff can act on.
export async function esaSyncOrders(env, deps, c, {manual=false, url='', map=null, now=Date.now()}={}){
  const cid=Number(c.Id), saved=esaOrdersConfig(c);
  const sheetUrl=url||saved.url, columnMap=map||saved.map;
  const tableId=await deps.ordersTable(env, String(cid));
  if(!tableId) throw new Error('orders table not configured for this client');
  const db=await ensure(env);
  if(db&&!await claim(env, cid, 'orders', now)) return {busy:true};
  const row=db?await rowOf(env, cid, 'orders'):null;
  try{
    const rows=await deps.sheetRows(env, sheetUrl);
    const mapped=esoMapRows(rows, columnMap);
    if(mapped.error) throw new Error(mapped.error);
    const config_key=await sha([sheetUrl, Object.entries(columnMap||{}).filter(([, v])=>v).sort()]);
    const hash=await sha(mapped.orders), known=row?.config_key===config_key;
    if(!manual&&known&&row.hash===hash){ await finish(env, cid, 'orders', {checked_at:now, next_at:0, fails:0, error:''}); return {ok:true, skipped:true}; }
    const existing=await deps.readOrders(env, tableId, String(cid));
    if(!existing) throw new Error('Could not read orders — will try again');   // never guess: a missed page would create doubles
    const snapshot=db&&known?await readSnapshot(env, cid):null;
    const plan=manual?{...esoPlanUpsert(existing, mapped.orders), differs:0}:esaPlanAuto(existing, mapped.orders, snapshot);
    if(plan.create.length) await deps.bulkWrite(env, tableId, 'POST', plan.create.map(o=>({client_id:String(cid), ...o, status:o.status||'received'})));
    if(plan.update.length) await deps.bulkWrite(env, tableId, 'PATCH', plan.update.map(u=>({Id:u.Id, ...u.fields})));
    if(db){
      // Saved before any message goes out: a crash below must not send the same update twice.
      if(!known) await env.DB.prepare(`DELETE FROM ecom_sheet_snapshot WHERE client_id=?`).bind(cid).run();
      await writeSnapshot(env, cid, mapped.orders, snapshot);
      await finish(env, cid, 'orders', {config_key, hash, checked_at:now, next_at:0, fails:0, error:'', synced_at:new Date(now).toISOString(), created:plan.create.length, updated:plan.update.length, differs:plan.differs});
    }
    // Status moves that came in from the sheet send their WhatsApp template, capped so one big edit
    // can't fire a flood of messages.
    let notified=0;
    for(const u of plan.update){
      if(!('status' in u.fields)||notified>=NOTIFY_CAP) continue;
      const res=await deps.notifyStatus(env, c, u.before, {...u.before, ...u.fields}).catch(()=>null);
      if(res?.status==='sent') notified++;
    }
    return {ok:true, rows:Math.max(0, rows.length-1), created:plan.create.length, updated:plan.update.length, differs:plan.differs, skipped_rows:mapped.skipped, notified};
  }catch(e){
    if(db) await fail(env, cid, 'orders', row, e, now).catch(()=>{});
    throw e;
  }
}

// Leads → their sheet, only when a lead changed (or every 15 minutes, for what a lead doesn't show).
export async function esaSyncLeads(env, deps, c, {now=Date.now()}={}){
  const cid=Number(c.Id);
  if(!await ensure(env)||!await claim(env, cid, 'leads', now)) return {busy:true};
  const row=await rowOf(env, cid, 'leads');
  try{
    const probe=await deps.leadsProbe(env, cid);
    const key=probe===null?'':await sha([probe, c.gsheet_url, c.gsheet_cols||'']);
    if(key&&row.hash===key&&now-row.full_at<LEADS_FULL_MS){ await finish(env, cid, 'leads', {checked_at:now, next_at:0, fails:0, error:''}); return {ok:true, skipped:true}; }
    const r=await deps.syncLeadsSheet(env, c);
    await finish(env, cid, 'leads', {hash:key, checked_at:now, next_at:0, full_at:now, fails:0, error:'', ...(r?.skipped?{}:{synced_at:new Date(now).toISOString()})});
    return r;
  }catch(e){
    await fail(env, cid, 'leads', row, e, now).catch(()=>{});
    throw e;
  }
}

// Every minute: the accounts checked longest ago first, a bounded number per tick.
export async function esaRunCron(env, deps, {now=Date.now()}={}){
  if(!await ensure(env)) return {ran:0};
  const leadsOn=deps.leadsSheetReady(env), jobs=[];
  for(const c of await deps.listClients(env)){
    if(!c?.Id||!deps.isEcom(c)) continue;
    if(esaOrdersReady(c)) jobs.push({c, kind:'orders'});
    if(leadsOn&&String(c.gsheet_url||'').trim()) jobs.push({c, kind:'leads'});
  }
  if(!jobs.length) return {ran:0};
  const {results}=await env.DB.prepare(`SELECT client_id, kind, checked_at, next_at FROM ecom_sheet_sync`).all();
  const st=new Map((results||[]).map(r=>[r.client_id+':'+r.kind, r]));
  const due=jobs.map(j=>({...j, s:st.get(Number(j.c.Id)+':'+j.kind)})).filter(j=>!j.s||j.s.next_at<=now)
    .sort((a, b)=>(a.s?.checked_at||0)-(b.s?.checked_at||0)).slice(0, PER_TICK);
  let i=0;
  const worker=async()=>{
    while(i<due.length){
      const {c, kind}=due[i++];
      try{ await (kind==='orders'?esaSyncOrders(env, deps, c, {}):esaSyncLeads(env, deps, c)); }
      catch(e){ console.error('[ecom-sheet]', kind, c.Id, String(e?.message||e)); }
    }
  };
  await Promise.all(Array.from({length:PARALLEL}, worker));
  return {ran:due.length};
}

export async function esaStatus(env, c){
  const on=esaOrdersReady(c);
  if(!on||!await ensure(env)) return {auto:on&&!!env.DB, configured:on};
  const r=await rowOf(env, Number(c.Id), 'orders');
  return {auto:true, configured:true, synced_at:r?.synced_at||null, checked_at:r?.checked_at?new Date(r.checked_at).toISOString():null,
    error:r?.error||'', created:r?.created||0, updated:r?.updated||0, differs:r?.differs||0};
}
// The Orders page: check the sheet now, unless it was just checked.
export async function esaCheckNow(env, deps, c, {now=Date.now()}={}){
  const s=await esaStatus(env, c);
  if(!s.auto) return s;
  if(s.checked_at&&now-Date.parse(s.checked_at)<MIN_GAP_MS) return s;
  const r=await rowOf(env, Number(c.Id), 'orders');
  if(r&&r.next_at>now) return s;
  try{ await esaSyncOrders(env, deps, c, {now}); }catch(e){ /* kept in the status */ }
  return esaStatus(env, c);
}
