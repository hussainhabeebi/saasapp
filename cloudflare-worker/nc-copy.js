// ── Scheduled NocoDB copy (Phase 6A) ─────────────────────────────────────────────────────────────
// D1 holds every lead, client, order and catalogue row; NocoDB is only a backup copy. Until now each
// save was copied to NocoDB straight away (four queues: leads_d1_outbox, ecom_d1_outbox,
// clients_pending_writes, clients_pending_creates), so a slow or locked NocoDB (it runs on SQLite:
// "database is locked", 504s) touched the CRM all day. Now the queues are only SENT during a copy
// window: nightly / weekly / fortnightly at the time set in Admin (UAE), or "Copy now". Outside the
// window nothing is sent to NocoDB; the queues keep only what changed, so a copy stays short.
//
// Modes: 'scheduled' (copy windows), 'live' (as before — every save copied at once), 'off' (only
// "Copy now"). The mode set in Admin wins; else env NC_COPY_MODE (wrangler.toml); else 'live', so a
// setup without either behaves exactly as before.
//
// Wiring (worker.js): ncCopyOpen(env) gates each queue's send (ldDrain, the ecom drain, client
// saves, new accounts); ncCopyTick(env, deps) runs every minute: opens a window when due, sends
// while open, closes it when every queue is empty (or after WINDOW_MS) and records the run.
// deps = { drainAll(env) → Promise, pending(env) → {leads, modules, clients, accounts} }

export const NC_COPY_WINDOW_MS=4*3600*1000;
const UAE=4*3600*1000;
const SCHEDULES={nightly:1, weekly:7, fortnightly:14};
const MODES=['scheduled', 'live', 'off'];
const SCHEMA=`CREATE TABLE IF NOT EXISTS nc_copy (k TEXT PRIMARY KEY, v TEXT NOT NULL)`;
const _ready=new WeakMap();
async function ensure(env){
  if(!_ready.has(env.DB)) _ready.set(env.DB, env.DB.prepare(SCHEMA).run().catch(e=>{ _ready.delete(env.DB); throw e; }));
  return _ready.get(env.DB);
}
const uaeDay=(ms)=>new Date(ms+UAE).toISOString().slice(0, 10);
const uaeMin=(ms)=>{ const d=new Date(ms+UAE); return d.getUTCHours()*60+d.getUTCMinutes(); };
const hhmm=(t)=>{ const m=/^(\d{1,2}):(\d{2})$/.exec(String(t||'')); return m?Math.min(23, +m[1])*60+Math.min(59, +m[2]):90; };

let _open=null, _openAt=0;
export function _ncCopyReset(){ _open=null; _openAt=0; }

export async function ncCopySettings(env){
  const m={};
  if(env?.DB){
    try{ await ensure(env); for(const r of (await env.DB.prepare(`SELECT k, v FROM nc_copy`).all()).results||[]) m[r.k]=r.v; }catch(e){}
  }
  const envMode=MODES.includes(String(env?.NC_COPY_MODE||''))?String(env.NC_COPY_MODE):'live';
  let stats=null; try{ stats=m.last_stats?JSON.parse(m.last_stats):null; }catch(e){}
  return {
    mode:MODES.includes(m.mode)?m.mode:envMode, mode_from:MODES.includes(m.mode)?'admin':(env?.NC_COPY_MODE?'wrangler':'default'),
    schedule:SCHEDULES[m.schedule]?m.schedule:'nightly', time:/^\d{1,2}:\d{2}$/.test(m.time||'')?m.time:'01:30',
    window_until:Number(m.window_until)||0, window_by:m.window_by||'',
    last_started:Number(m.last_started)||0, last_finished:Number(m.last_finished)||0, last_day:m.last_day||'', last_stats:stats,
  };
}
async function put(env, kv){
  await ensure(env);
  for(const [k, v] of Object.entries(kv))
    await env.DB.prepare(`INSERT INTO nc_copy (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(k, String(v)).run();
  _open=null;
}
export async function ncCopySaveSettings(env, {mode, schedule, time}={}){
  const kv={};
  if(mode!==undefined){ if(!MODES.includes(mode)) throw new Error('Mode must be scheduled, live or off'); kv.mode=mode; }
  if(schedule!==undefined){ if(!SCHEDULES[schedule]) throw new Error('Schedule must be nightly, weekly or fortnightly'); kv.schedule=schedule; }
  if(time!==undefined){ if(!/^\d{1,2}:\d{2}$/.test(String(time))) throw new Error('Time must be HH:MM'); kv.time=String(time); }
  if(Object.keys(kv).length) await put(env, kv);
  return ncCopySettings(env);
}

// May the queues be sent to NocoDB right now? (cached 20 s per isolate)
export async function ncCopyOpen(env, now=Date.now()){
  if(!env?.DB) return true;
  if(_open && now-_openAt<20000) return _open.v;
  const s=await ncCopySettings(env);
  const v=s.mode==='live' || s.window_until>now;
  _open={v}; _openAt=now;
  return v;
}

// Due: scheduled, past the set time today (UAE), and the last copy started N days ago or more.
export function ncCopyDue(s, now=Date.now()){
  if(s.mode!=='scheduled' || s.window_until>now) return false;
  if(uaeMin(now)<hhmm(s.time)) return false;
  if(!s.last_day) return true;
  const days=Math.round((Date.parse(uaeDay(now))-Date.parse(s.last_day))/86400000);
  return days>=SCHEDULES[s.schedule];
}

// "Copy now" (any mode but live): a window opens at once.
export async function ncCopyStart(env, {by='admin', now=Date.now()}={}){
  const s=await ncCopySettings(env);
  if(s.mode==='live') return {already:'live'};
  if(s.window_until>now) return {already:'running'};
  await put(env, {window_until:now+NC_COPY_WINDOW_MS, window_by:by, last_started:now, last_day:uaeDay(now)});
  return {started:true};
}
export async function ncCopyStop(env){ await put(env, {window_until:0}); }

// Every minute. Returns what it did ('opened' / 'sending' / 'closed' / null).
export async function ncCopyTick(env, deps, {now=Date.now()}={}){
  if(!env?.DB) return null;
  let s=await ncCopySettings(env);
  if(s.mode==='live') return null;
  let opened=false;
  if(ncCopyDue(s, now)){ await put(env, {window_until:now+NC_COPY_WINDOW_MS, window_by:'schedule', last_started:now, last_day:uaeDay(now)}); opened=true; s=await ncCopySettings(env); }
  if(!(s.window_until>now)) return opened?'opened':null;
  _open={v:true}; _openAt=now;
  let err='';
  try{ await deps.drainAll(env); }catch(e){ err=String(e?.message||e).slice(0, 200); }
  const left=await deps.pending(env).catch(()=>null);
  const total=left?Object.values(left).reduce((a, n)=>a+(Number(n)||0), 0):null;
  const expired=now+60000>=s.window_until;
  if(total===0 || expired){
    await put(env, {window_until:0, last_finished:now, last_stats:JSON.stringify({left:left||{}, total_left:total, by:s.window_by, minutes:Math.round((now-s.last_started)/60000), error:err, expired:total!==0})});
    return 'closed';
  }
  return opened?'opened':'sending';
}

// One line for the 08:00 ops report.
export function ncCopySummaryLine(s, left, now=Date.now()){
  if(!s || s.mode==='live') return '';
  const n=left?Object.values(left).reduce((a, x)=>a+(Number(x)||0), 0):0;
  const h=s.last_finished?(now-s.last_finished)/3600000:null;
  const when=h===null?'never finished yet':h<1?'under an hour ago':h<48?`${Math.floor(h)} h ago`:`${Math.floor(h/24)} days ago`;
  const st=s.last_stats;
  return `NocoDB copy (${s.mode==='off'?'manual only':s.schedule}): last finished ${when}${st?.expired?` — stopped with ${st.total_left} left`:''} · ${n} change(s) waiting.`;
}
