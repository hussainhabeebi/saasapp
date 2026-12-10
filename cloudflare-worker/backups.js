/* ── LEAD BACKUPS → R2 (Admin → Tools → Backups) ────────────────────────────────────────────────
   Every account's leads, every day, to a private R2 bucket (binding BACKUPS, "leadvyne-backups").

   Why not D1's own export: a D1 export pauses the whole database while it runs (the bot included).
   Here the Worker reads leads 500 at a time — from D1 for accounts on Fast Leads, else NocoDB — and
   writes them as gzipped NDJSON, one file per 500 leads, so nothing waits. A run can take several
   ticks of the every-minute cron (≤ 20 s each) and picks up where it stopped (cursor in D1), so the
   Worker's time limit is never hit, however many leads there are.

   Layout (one folder per run):
     leads/2026-12-10/r12/client-7/part-0001.ndjson.gz   one lead (all fields) per line
     leads/2026-12-10/r12/manifest.json                  run, per-account counts, bytes, SHA-256
   Parts are gzip members, so an account's parts concatenated are one valid .gz file (the admin
   "Download" does exactly that).

   Schedule: daily at the time set in Admin (UAE time, default 03:30) when auto backup is on; "Back up
   now" any time. Keeps every run of the last 30 days and, before that, the first run of each month
   for 12 months (bkPruneDates). A run that finishes with errors, or no backup for 26 h while auto is
   on, alerts the team (worker.js) and shows in the Reliability section.

   deps = { bucket (R2), listClients() → [{Id, client_name}], fetchLeads(clientId, afterId, limit) → rows,
            report(title, error) } */

export const BK_PAGE=500;
export const BK_TICK_MS=20000;
export const BK_KEEP_DAYS=30, BK_KEEP_MONTHS=12;
export const BK_STALE_MS=26*3600*1000;
const UAE_OFFSET_MS=4*3600*1000;

export const uaeDay=(ms=Date.now())=>new Date(ms+UAE_OFFSET_MS).toISOString().slice(0, 10);
const uaeMinutes=(ms=Date.now())=>{ const d=new Date(ms+UAE_OFFSET_MS); return d.getUTCHours()*60+d.getUTCMinutes(); };
const hhmmToMin=t=>{ const m=/^(\d{1,2}):(\d{2})$/.exec(String(t||'')); return m?Math.min(23, Number(m[1]))*60+Math.min(59, Number(m[2])):210; };

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS backup_settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS backup_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, trigger TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
     status TEXT NOT NULL DEFAULT 'running', clients_total INTEGER NOT NULL DEFAULT 0, clients_done INTEGER NOT NULL DEFAULT 0, leads INTEGER NOT NULL DEFAULT 0,
     bytes INTEGER NOT NULL DEFAULT 0, files INTEGER NOT NULL DEFAULT 0, errors TEXT NOT NULL DEFAULT '[]', cursor_json TEXT NOT NULL DEFAULT '{}')`,
];
const _ready=new WeakMap();
export function bkEnsure(env){
  if(!_ready.has(env.DB)) _ready.set(env.DB, (async()=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); })().catch(e=>{ _ready.delete(env.DB); throw e; }));
  return _ready.get(env.DB);
}

export async function bkSettings(env){
  await bkEnsure(env);
  const rows=(await env.DB.prepare(`SELECT k, v FROM backup_settings`).all()).results||[];
  const m=Object.fromEntries(rows.map(r=>[r.k, r.v]));
  return {auto:m.auto==='1', time:/^\d{1,2}:\d{2}$/.test(m.time||'')?m.time:'03:30'};
}
export async function bkSaveSettings(env, {auto, time}={}){
  await bkEnsure(env);
  const put=(k, v)=>env.DB.prepare(`INSERT INTO backup_settings (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(k, v).run();
  if(auto!==undefined) await put('auto', auto?'1':'0');
  if(time!==undefined){
    if(!/^\d{1,2}:\d{2}$/.test(String(time))) throw new Error('Time must be HH:MM');
    await put('time', String(time));
  }
  return bkSettings(env);
}

// Due now: auto on, past the set time (UAE), and no run started today (UAE date).
export function bkIsDue(settings, lastRun, now=Date.now()){
  if(!settings?.auto) return false;
  if(uaeMinutes(now)<hhmmToMin(settings.time)) return false;
  return !lastRun || lastRun.day!==uaeDay(now);
}

// Which run dates to delete: older than BK_KEEP_DAYS, except the first of each of the last
// BK_KEEP_MONTHS months.
export function bkPruneDates(dates, now=Date.now()){
  const today=uaeDay(now);
  const cutoff=uaeDay(now-BK_KEEP_DAYS*86400000);
  const months=new Set();
  for(let i=0;i<BK_KEEP_MONTHS;i++){ const d=new Date(today+'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth()-i); months.add(d.toISOString().slice(0, 7)); }
  const firstOfMonth=new Map();
  for(const d of [...dates].sort()) if(!firstOfMonth.has(d.slice(0, 7))) firstOfMonth.set(d.slice(0, 7), d);
  return dates.filter(d=>d<cutoff && !(months.has(d.slice(0, 7)) && firstOfMonth.get(d.slice(0, 7))===d));
}

async function gzip(text){
  const stream=new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function sha256Hex(bytes){
  const d=await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2, '0')).join('');
}

export async function bkLastRun(env){
  await bkEnsure(env);
  return await env.DB.prepare(`SELECT * FROM backup_runs ORDER BY id DESC LIMIT 1`).first();
}
export async function bkRuns(env, limit=40){
  await bkEnsure(env);
  return ((await env.DB.prepare(`SELECT id, day, trigger, started_at, finished_at, status, clients_total, clients_done, leads, bytes, files, errors FROM backup_runs ORDER BY id DESC LIMIT ?`).bind(limit).all()).results||[])
    .map(r=>({...r, errors:JSON.parse(r.errors||'[]')}));
}

// Starts a run (all accounts, or `clientIds`). An unfinished run stays the only one.
export async function bkStart(env, deps, {trigger='manual', clientIds=null, now=Date.now()}={}){
  await bkEnsure(env);
  const running=await env.DB.prepare(`SELECT id FROM backup_runs WHERE status='running' LIMIT 1`).first();
  if(running) return {id:running.id, already:true};
  const clients=(await deps.listClients()).filter(c=>c?.Id && (!clientIds || clientIds.includes(Number(c.Id))));
  const cursor={ids:clients.map(c=>Number(c.Id)), names:Object.fromEntries(clients.map(c=>[c.Id, String(c.client_name||'')])), i:0, after:0, part:1, per:{}};
  const r=await env.DB.prepare(`INSERT INTO backup_runs (day, trigger, started_at, clients_total, cursor_json) VALUES (?,?,?,?,?)`)
    .bind(uaeDay(now), trigger, new Date(now).toISOString(), cursor.ids.length, JSON.stringify(cursor)).run();
  return {id:r.meta.last_row_id};
}

// One slice of work on the running backup (≤ BK_TICK_MS). Returns the run row, or null when idle.
export async function bkTick(env, deps, {now=()=>Date.now(), budgetMs=BK_TICK_MS}={}){
  await bkEnsure(env);
  let run=await env.DB.prepare(`SELECT * FROM backup_runs WHERE status='running' ORDER BY id LIMIT 1`).first();
  if(!run){
    const settings=await bkSettings(env);
    if(!bkIsDue(settings, await bkLastRun(env), now())) return null;
    await bkStart(env, deps, {trigger:'auto', now:now()});
    run=await env.DB.prepare(`SELECT * FROM backup_runs WHERE status='running' ORDER BY id LIMIT 1`).first();
  }
  const t0=now();
  const cur=JSON.parse(run.cursor_json||'{}');
  const errors=JSON.parse(run.errors||'[]');
  let {leads, bytes, files, clients_done:done}=run;
  const base=`leads/${run.day}/r${run.id}`;
  while(cur.i<cur.ids.length && now()-t0<budgetMs){
    const cid=cur.ids[cur.i];
    let rows;
    try{ rows=await deps.fetchLeads(cid, cur.after, BK_PAGE); }
    catch(e){
      errors.push({client:cid, error:String(e?.message||e).slice(0, 200)});
      cur.i++; cur.after=0; cur.part=1; done++;
      continue;
    }
    const per=cur.per[cid]||(cur.per[cid]={count:0, bytes:0, parts:0, sha:[]});
    if(rows.length){
      const body=await gzip(rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
      const key=`${base}/client-${cid}/part-${String(cur.part).padStart(4, '0')}.ndjson.gz`;
      await deps.bucket.put(key, body, {httpMetadata:{contentType:'application/gzip'}, customMetadata:{client:String(cid), leads:String(rows.length)}});
      per.count+=rows.length; per.bytes+=body.byteLength; per.parts++; per.sha.push(await sha256Hex(body));
      leads+=rows.length; bytes+=body.byteLength; files++;
      cur.after=Math.max(...rows.map(r=>Number(r.Id)||0), cur.after); cur.part++;
    }
    if(rows.length<BK_PAGE){ cur.i++; cur.after=0; cur.part=1; done++; }
  }
  const finished=cur.i>=cur.ids.length;
  if(finished){
    const manifest={run:run.id, day:run.day, trigger:run.trigger, started_at:run.started_at, finished_at:new Date(now()).toISOString(),
      format:'gzip NDJSON, one lead per line; parts of an account concatenated = one .gz', leads, bytes, files, errors,
      clients:cur.ids.map(id=>({id, name:cur.names?.[id]||'', ...(cur.per[id]||{count:0, bytes:0, parts:0, sha:[]})}))};
    await deps.bucket.put(`${base}/manifest.json`, JSON.stringify(manifest, null, 1), {httpMetadata:{contentType:'application/json'}});
    files++;
  }
  await env.DB.prepare(`UPDATE backup_runs SET leads=?, bytes=?, files=?, clients_done=?, errors=?, cursor_json=?, status=?, finished_at=? WHERE id=?`)
    .bind(leads, bytes, files, done, JSON.stringify(errors.slice(-50)), JSON.stringify(cur), finished?(errors.length?'done_with_errors':'done'):'running',
      finished?new Date(now()).toISOString():null, run.id).run();
  if(finished){
    if(errors.length) await deps.report?.(`Lead backup finished with ${errors.length} account(s) not backed up`, new Error(errors.slice(0, 3).map(e=>`#${e.client}: ${e.error}`).join('; ')));
    await bkPrune(env, deps, now()).catch(e=>console.error('[backups] prune', e?.message));
  }
  return await env.DB.prepare(`SELECT * FROM backup_runs WHERE id=?`).bind(run.id).first();
}

// Deletes run folders bkPruneDates says go (R2 objects; their run rows stay as history).
export async function bkPrune(env, deps, now=Date.now()){
  const days=[];
  let cursor;
  do{
    const l=await deps.bucket.list({prefix:'leads/', delimiter:'/', cursor});
    for(const p of l.delimitedPrefixes||[]){ const m=/^leads\/(\d{4}-\d{2}-\d{2})\/$/.exec(p); if(m) days.push(m[1]); }
    cursor=l.truncated?l.cursor:undefined;
  }while(cursor);
  let removed=0;
  for(const d of bkPruneDates(days, now)){
    let c;
    do{
      const l=await deps.bucket.list({prefix:`leads/${d}/`, cursor:c});
      const keys=(l.objects||[]).map(o=>o.key);
      if(keys.length){ await deps.bucket.delete(keys); removed+=keys.length; }
      c=l.truncated?l.cursor:undefined;
    }while(c);
  }
  return removed;
}

// Health: ok / warn / fail for the Reliability section.
export function bkHealth(settings, last, now=Date.now()){
  if(!settings?.auto && !last) return {status:'off', detail:'Automatic lead backup is off (Admin → Tools → Backups)'};
  if(!last) return {status:'warn', detail:'No backup has run yet', hint:'It runs at the time set in Admin → Tools → Backups, or press "Back up now".'};
  const age=now-Date.parse(last.finished_at||last.started_at);
  if(last.status==='running') return {status:age>6*3600000?'warn':'ok', detail:`Backup running: ${last.clients_done}/${last.clients_total} accounts, ${last.leads} leads so far`};
  const detail=`Last backup ${last.day}: ${last.leads} leads of ${last.clients_total} accounts${last.status==='done_with_errors'?' — some accounts were not backed up':''}`;
  if(settings?.auto && age>BK_STALE_MS) return {status:'fail', detail:`${detail} — over 26 hours ago`, hint:'Automatic backups have stopped: check Admin → Tools → Backups.'};
  if(last.status==='done_with_errors') return {status:'warn', detail, hint:'Open Admin → Tools → Backups to see which accounts and why.'};
  return {status:'ok', detail};
}
