import {onceForKey} from './isolate-once.js';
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

   After the leads, a full run also copies every D1 table (clients, chats, messages, orders,
   appointments, catalogue … — everything Fast Leads and Phase 4 moved to D1), 1,000 rows per file:
     leads/2026-12-10/r12/d1/<table>/part-0001.ndjson.gz    one row per line, with _rowid

   Checks: each finished run is compared with the previous full run (bkCompare) — fewer accounts,
   fewer leads (> 5 %), an account emptied or shrunk by > 20 % → WhatsApp alert naming them. Once a
   month (and on demand) one random account's files are read back and checked (bkVerify).

   deps = { bucket (R2), listClients() → [{Id, client_name}], fetchLeads(clientId, afterId, limit) → rows,
            report(title, error), d1Tables() → [names] (optional), d1Read(table, afterRowid, limit) → rows } */

export const BK_PAGE=500;
export const BK_TICK_MS=20000;
export const BK_KEEP_DAYS=30, BK_KEEP_MONTHS=12;
export const BK_STALE_MS=26*3600*1000;
export const BK_D1_PAGE=1000;
export const BK_VERIFY_EVERY_MS=30*86400000;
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
  return onceForKey(_ready, env.DB, ()=>(async()=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); })().catch(e=>{ _ready.delete(env.DB); throw e; }));
}

export async function bkSettings(env){
  await bkEnsure(env);
  const rows=(await env.DB.prepare(`SELECT k, v FROM backup_settings`).all()).results||[];
  const m=Object.fromEntries(rows.map(r=>[r.k, r.v]));
  let verify=null; try{ verify=m.verify?JSON.parse(m.verify):null; }catch(e){}
  return {auto:m.auto==='1', time:/^\d{1,2}:\d{2}$/.test(m.time||'')?m.time:'03:30', verify};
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
  return ((await env.DB.prepare(`SELECT id, day, trigger, started_at, finished_at, status, clients_total, clients_done, leads, bytes, files, errors, cursor_json FROM backup_runs ORDER BY id DESC LIMIT ?`).bind(limit).all()).results||[])
    .map(({cursor_json, ...r})=>{
      let c={}; try{ c=JSON.parse(cursor_json||'{}'); }catch(e){}
      const d1=c.d1?Object.entries(c.d1).map(([table, v])=>({table, rows:v.rows, bytes:v.bytes})):[];
      return {...r, errors:JSON.parse(r.errors||'[]'), partial:!!c.partial, stage:c.stage||null, compare:c.compare||null, d1};
    });
}
// The cursor (per-account counts, names) of the full run before `beforeId`.
async function bkPrevFull(env, beforeId){
  const {results}=await env.DB.prepare(`SELECT id, day, cursor_json FROM backup_runs WHERE id<? AND status IN ('done','done_with_errors') ORDER BY id DESC LIMIT 10`).bind(beforeId).all();
  for(const r of results||[]){ try{ const c=JSON.parse(r.cursor_json||'{}'); if(!c.partial && c.per) return {...c, run:r.id, day:r.day}; }catch(e){} }
  return null;
}
// Compares a finished run with the previous full one. alert = something to look at.
export function bkCompare(prev, cur){
  if(!prev?.per || !cur?.per) return null;
  const cnt=(c, id)=>Number(c.per?.[id]?.count||0);
  const name=id=>cur.names?.[id]||prev.names?.[id]||'';
  const sum=c=>(c.ids||[]).reduce((s, id)=>s+cnt(c, id), 0);
  const prevTotal=sum(prev), curTotal=sum(cur);
  const curSet=new Set(cur.ids||[]), prevSet=new Set(prev.ids||[]);
  const gone=(prev.ids||[]).filter(id=>!curSet.has(id) && cnt(prev, id)>0).map(id=>({id, name:name(id), was:cnt(prev, id)}));
  const emptied=(cur.ids||[]).filter(id=>prevSet.has(id) && cnt(prev, id)>0 && cnt(cur, id)===0).map(id=>({id, name:name(id), was:cnt(prev, id)}));
  const shrunk=(cur.ids||[]).filter(id=>{ const a=cnt(prev, id), b=cnt(cur, id); return a>=50 && b>0 && b<a*0.8; }).map(id=>({id, name:name(id), was:cnt(prev, id), now:cnt(cur, id)}));
  const leadDrop=prevTotal?(prevTotal-curTotal)/prevTotal:0;
  const acctDrop=prev.ids?.length?(prev.ids.length-(cur.ids||[]).length)/prev.ids.length:0;
  const alert=leadDrop>0.05 || acctDrop>0.05 || gone.length>0 || emptied.length>0 || shrunk.length>0;
  return {alert, prev_run:prev.run||null, prev_day:prev.day||null, prev_leads:prevTotal, leads:curTotal, prev_accounts:(prev.ids||[]).length, accounts:(cur.ids||[]).length,
    gone:gone.slice(0, 30), emptied:emptied.slice(0, 30), shrunk:shrunk.slice(0, 30)};
}
export function bkCompareText(c){
  const n=v=>Number(v||0).toLocaleString('en-GB');
  const who=list=>list.map(x=>`${x.name||'Client'} #${x.id} (${n(x.was)}${x.now!=null?' → '+n(x.now):''} leads)`).join(', ');
  const lines=[`Previous backup ${c.prev_day||''}: ${n(c.prev_accounts)} accounts, ${n(c.prev_leads)} leads. This one: ${n(c.accounts)} accounts, ${n(c.leads)} leads.`];
  if(c.gone.length) lines.push(`Accounts no longer backed up: ${who(c.gone)}`);
  if(c.emptied.length) lines.push(`Accounts now with no leads: ${who(c.emptied)}`);
  if(c.shrunk.length) lines.push(`Accounts with far fewer leads: ${who(c.shrunk)}`);
  lines.push('If these were deleted or archived on purpose, nothing to do. The previous backup still has them (Admin → Tools → Backups).');
  return lines.join('\n');
}

// Starts a run (all accounts, or `clientIds`). An unfinished run stays the only one.
export async function bkStart(env, deps, {trigger='manual', clientIds=null, now=Date.now()}={}){
  await bkEnsure(env);
  const running=await env.DB.prepare(`SELECT id FROM backup_runs WHERE status='running' LIMIT 1`).first();
  if(running) return {id:running.id, already:true};
  const clients=(await deps.listClients()).filter(c=>c?.Id && (!clientIds || clientIds.includes(Number(c.Id))));
  const cursor={ids:clients.map(c=>Number(c.Id)), names:Object.fromEntries(clients.map(c=>[c.Id, String(c.client_name||'')])), i:0, after:0, part:1, per:{}, partial:!!clientIds, stage:'leads'};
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
  // Stage 2 (full runs): every D1 table, 1,000 rows per file.
  if(cur.i>=cur.ids.length && !cur.partial && deps.d1Tables && deps.d1Read && cur.stage!=='done' && now()-t0<budgetMs){
    if(cur.stage!=='d1'){ cur.stage='d1'; cur.tables=await deps.d1Tables().catch(e=>{ errors.push({table:'(list)', error:String(e?.message||e).slice(0, 200)}); return []; }); cur.t=0; cur.rowid=0; cur.tpart=1; cur.d1={}; }
    while(cur.t<cur.tables.length && now()-t0<budgetMs){
      const table=cur.tables[cur.t];
      let rows;
      try{ rows=await deps.d1Read(table, cur.rowid, BK_D1_PAGE); }
      catch(e){ errors.push({table, error:String(e?.message||e).slice(0, 200)}); cur.t++; cur.rowid=0; cur.tpart=1; continue; }
      const st=cur.d1[table]||(cur.d1[table]={rows:0, bytes:0, parts:0});
      if(rows.length){
        const body=await gzip(rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
        await deps.bucket.put(`${base}/d1/${table}/part-${String(cur.tpart).padStart(4, '0')}.ndjson.gz`, body, {httpMetadata:{contentType:'application/gzip'}, customMetadata:{table, rows:String(rows.length)}});
        st.rows+=rows.length; st.bytes+=body.byteLength; st.parts++;
        bytes+=body.byteLength; files++;
        cur.rowid=Math.max(...rows.map(r=>Number(r._rowid)||0), cur.rowid); cur.tpart++;
      }
      if(rows.length<BK_D1_PAGE){ cur.t++; cur.rowid=0; cur.tpart=1; }
    }
    if(cur.t>=cur.tables.length) cur.stage='done';
  }
  const finished=cur.i>=cur.ids.length && (cur.partial || !deps.d1Tables || !deps.d1Read || cur.stage==='done');
  let compare=null;
  if(finished){
    if(!cur.partial){
      compare=bkCompare(await bkPrevFull(env, run.id).catch(()=>null), cur);
      if(compare) cur.compare=compare;
    }
    const manifest={run:run.id, day:run.day, trigger:run.trigger, started_at:run.started_at, finished_at:new Date(now()).toISOString(),
      format:'gzip NDJSON, one lead per line; parts of an account concatenated = one .gz', leads, bytes, files, errors,
      clients:cur.ids.map(id=>({id, name:cur.names?.[id]||'', ...(cur.per[id]||{count:0, bytes:0, parts:0, sha:[]})})),
      d1:cur.d1||{}, compare};
    await deps.bucket.put(`${base}/manifest.json`, JSON.stringify(manifest, null, 1), {httpMetadata:{contentType:'application/json'}});
    files++;
  }
  await env.DB.prepare(`UPDATE backup_runs SET leads=?, bytes=?, files=?, clients_done=?, errors=?, cursor_json=?, status=?, finished_at=? WHERE id=?`)
    .bind(leads, bytes, files, done, JSON.stringify(errors.slice(-50)), JSON.stringify(cur), finished?(errors.length?'done_with_errors':'done'):'running',
      finished?new Date(now()).toISOString():null, run.id).run();
  if(finished){
    const accErr=errors.filter(e=>!e.table).length, tabErr=errors.length-accErr;
    if(errors.length) await deps.report?.(`Lead backup finished with ${[accErr?`${accErr} account(s)`:'', tabErr?`${tabErr} table(s)`:''].filter(Boolean).join(' and ')} not backed up`, new Error(errors.slice(0, 3).map(e=>e.table?`table ${e.table}: ${e.error}`:`#${e.client}: ${e.error}`).join('; ')));
    if(compare?.alert){
      const diff=compare.prev_leads-compare.leads;
      await deps.report?.(diff>0?`Lead backup: ${diff.toLocaleString('en-GB')} fewer leads than the previous backup`:`Lead backup: accounts missing or emptied since the previous backup`, new Error(bkCompareText(compare)));
    }
    await bkPrune(env, deps, now()).catch(e=>console.error('[backups] prune', e?.message));
    // Monthly: read one account's files back and check them.
    if(!cur.partial){
      const v=(await bkSettings(env)).verify;
      if(!v || now()-Date.parse(v.at||0)>BK_VERIFY_EVERY_MS) await bkVerify(env, deps, {runId:run.id, now:now()}).catch(e=>console.error('[backups] verify', e?.message));
    }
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
  const detail=`Last backup ${last.day}: ${last.leads} leads of ${last.clients_total} accounts${last.status==='done_with_errors'?' — some parts were not backed up':''}`;
  if(settings?.auto && age>BK_STALE_MS) return {status:'fail', detail:`${detail} — over 26 hours ago`, hint:'Automatic backups have stopped: check Admin → Tools → Backups.'};
  if(last.status==='done_with_errors') return {status:'warn', detail, hint:'Open Admin → Tools → Backups to see which accounts and why.'};
  const v=settings?.verify;
  if(v && !v.ok) return {status:'warn', detail:`${detail} — restore check failed on ${String(v.at||'').slice(0, 10)}: ${v.detail}`, hint:'Open Admin → Tools → Backups → Check a backup now.'};
  let cmp=last.compare; if(cmp===undefined){ try{ cmp=JSON.parse(last.cursor_json||'{}').compare; }catch(e){} }
  if(cmp?.alert) return {status:'warn', detail:`${detail} — ${Number(cmp.prev_leads-cmp.leads).toLocaleString('en-GB')} fewer leads / ${cmp.prev_accounts-cmp.accounts} fewer accounts than ${cmp.prev_day||'the previous backup'}`, hint:'If accounts were deleted or archived on purpose, nothing to do. Otherwise compare in Admin → Tools → Backups.'};
  return {status:'ok', detail:v?.ok?`${detail} · restore check OK (${String(v.at).slice(0, 10)})`:detail};
}

async function gunzip(bytes){
  return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
// All backed-up leads of one account in one run (parts in order).
export async function bkReadClient(deps, run, clientId){
  const prefix=`leads/${run.day}/r${run.id}/client-${Number(clientId)}/`;
  const keys=[]; let c;
  do{ const l=await deps.bucket.list({prefix, cursor:c}); keys.push(...(l.objects||[]).map(o=>o.key)); c=l.truncated?l.cursor:undefined; }while(c);
  keys.sort();
  const out=[];
  for(const k of keys){
    const o=await deps.bucket.get(k);
    if(!o) throw new Error('missing file '+k);
    const text=await gunzip(new Uint8Array(await o.arrayBuffer()));
    for(const line of text.split('\n')) if(line.trim()) out.push(JSON.parse(line));
  }
  return out;
}

// Restore check: one account (random, with leads) of a finished full run is read back — every file
// there, SHA-256 as recorded, every line valid JSON of that account, as many leads as recorded.
export async function bkVerify(env, deps, {runId=null, clientId=null, now=Date.now(), random=Math.random}={}){
  await bkEnsure(env);
  const run=runId?await env.DB.prepare(`SELECT * FROM backup_runs WHERE id=?`).bind(Number(runId)).first()
    :await env.DB.prepare(`SELECT * FROM backup_runs WHERE status IN ('done','done_with_errors') ORDER BY id DESC LIMIT 1`).first();
  if(!run) throw new Error('No finished backup to check yet');
  const cur=JSON.parse(run.cursor_json||'{}');
  const ids=(cur.ids||[]).filter(id=>Number(cur.per?.[id]?.count||0)>0);
  if(!ids.length) throw new Error('That backup has no leads to check');
  const cid=clientId?Number(clientId):ids[Math.floor(random()*ids.length)];
  const per=cur.per?.[cid]||{count:0, parts:0, sha:[]};
  const res={at:new Date(now).toISOString(), run:run.id, day:run.day, client:cid, name:cur.names?.[cid]||'', expected:per.count, found:0, ok:false, detail:''};
  try{
    const base=`leads/${run.day}/r${run.id}/client-${cid}/`;
    for(let p=1; p<=per.parts; p++){
      const key=`${base}part-${String(p).padStart(4, '0')}.ndjson.gz`;
      const o=await deps.bucket.get(key);
      if(!o) throw new Error(`file ${p} of ${per.parts} is missing`);
      const bytes=new Uint8Array(await o.arrayBuffer());
      if(per.sha?.[p-1] && await sha256Hex(bytes)!==per.sha[p-1]) throw new Error(`file ${p} is damaged (checksum differs)`);
      for(const line of (await gunzip(bytes)).split('\n')){
        if(!line.trim()) continue;
        const row=JSON.parse(line);
        if(row.ClientId!=null && Number(row.ClientId)!==cid) throw new Error(`file ${p} holds another account's lead`);
        res.found++;
      }
    }
    if(res.found!==per.count) throw new Error(`${res.found} leads read back, ${per.count} recorded`);
    res.ok=true; res.detail=`${res.found.toLocaleString('en-GB')} leads of ${res.name||'#'+cid} read back from ${run.day} — all files complete`;
  }catch(e){ res.detail=String(e?.message||e).slice(0, 200); }
  await env.DB.prepare(`INSERT INTO backup_settings (k, v) VALUES ('verify', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`).bind(JSON.stringify(res)).run();
  if(!res.ok) await deps.report?.('Backup restore check failed', new Error(`${res.name||'#'+cid} in backup ${run.day}: ${res.detail}`));
  return res;
}

// Restore plan for one account: backed-up leads that are no longer there — not by Id, and not by
// phone (a merged duplicate keeps its phone on the lead it was merged into, so it isn't "missing").
// Leads without a phone can't be matched safely and are only counted.
const tail=p=>String(p||'').replace(/\D/g, '').slice(-9);
export function bkRestorePlan(backup, current){
  const ids=new Set(current.map(r=>Number(r.Id))), phones=new Set(current.map(r=>tail(r.Phone)).filter(t=>t.length>=6));
  const missing=[], seen=new Set(); let noPhone=0;
  for(const r of backup){
    if(ids.has(Number(r.Id))) continue;
    const t=tail(r.Phone);
    if(t.length<6){ noPhone++; continue; }
    if(phones.has(t) || seen.has(t)) continue;
    seen.add(t); missing.push(r);
  }
  return {backup:backup.length, current:current.length, missing, no_phone:noPhone};
}
// The fields of a backed-up lead to create it again (system fields left to the database).
export function bkRestoreBody(row, clientId){
  const out={};
  for(const [k, v] of Object.entries(row||{})){
    if(['Id', 'CreatedAt', 'UpdatedAt', 'created_at', 'updated_at'].includes(k) || /^nc_/.test(k) || v==null) continue;
    if(typeof v==='object') continue;      // links / attachments: not re-creatable as plain fields
    out[k]=v;
  }
  out.ClientId=String(clientId);
  return out;
}
