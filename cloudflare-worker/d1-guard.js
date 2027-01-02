// ── D1 overload guard ────────────────────────────────────────────────────────────────────────────
// Cloudflare limits how much work one D1 database does in any 10-second window; past it D1 answers
// "D1 DB is overloaded. Too many resources consumed within a 10 second window" and the request
// fails. Such a request was refused before it ran, so trying it again is safe (writes included).
//
// d1Guard(env) wraps env.DB (and every other D1 binding on env) once per isolate: each statement's
// first / all / run / raw, db.batch and db.exec wait briefly and try again (0.3 s, 1 s, 2 s, with a
// little jitter) when D1 says it is overloaded, so pages, the bot and scheduled jobs carry on. If it
// is still overloaded after that, the error says so in plain words (marked d1Overloaded) instead of
// D1's raw text. Every other error is passed through unchanged.
//
// The same wrapper is reused for the same binding, so caches keyed on env.DB (schema "ensure" maps)
// keep working. Counts of retries / give-ups are kept per isolate (d1GuardStats) for the ops report.

// Only D1's "refused for load" answers — never a real error such as a full database or bad SQL.
const OVERLOAD=/D1 DB is overloaded|too many resources consumed|too many requests queued/i;
export const D1_BUSY_MESSAGE='The database is busy for a moment — please try again in a few seconds.';
export const D1_RETRY_DELAYS=[300, 1000, 2000];
const WRAPPED=Symbol('d1Guard');
const cache=new WeakMap();
const stats={retries:0, recovered:0, gaveUp:0, lastAt:null, lastSql:''};
let onGiveUp=null;

export function d1IsOverloaded(e){ return OVERLOAD.test(String(e?.message||e||'')); }
export function d1GuardStats(){ return {...stats}; }
export function d1GuardReset(){ stats.retries=0; stats.recovered=0; stats.gaveUp=0; stats.lastAt=null; stats.lastSql=''; }
// Called (once per give-up) with (error, sql) — worker.js reports it to the ops alerts.
export function d1GuardOnGiveUp(fn){ onGiveUp=fn; }

let sleep=ms=>new Promise(r=>setTimeout(r, ms));
export function _d1GuardSleep(fn){ sleep=fn; }

// ── Load per kind of query (Admin → Tools → D1 load) ──
// Each statement's shape (numbers and strings blanked) → how often it ran, rows read / written (from
// D1's own meta), time and overload refusals, kept per isolate and handed to worker.js to store.
const load=new Map();
const MAX_SHAPES=300;
export function d1Shape(sql){
  return String(sql||'').replace(/\s+/g, ' ').replace(/'(?:[^']|'')*'/g, "'?'").replace(/\b\d+(?:\.\d+)?\b/g, '?')
    .replace(/\(\s*\?(?:\s*,\s*\?)+\s*\)/g, '(?,…)').trim().slice(0, 220);
}
function metaOf(out){
  const one=m=>({rr:Number(m?.rows_read)||0, rw:Number(m?.rows_written)||0});
  if(Array.isArray(out)) return out.reduce((a, r)=>{ const m=one(r?.meta); return {rr:a.rr+m.rr, rw:a.rw+m.rw}; }, {rr:0, rw:0});
  return one(out?.meta);
}
function track(sql, ms, out, over){
  let k=d1Shape(sql);
  if(!load.has(k) && load.size>=MAX_SHAPES) k='(other queries)';
  const e=load.get(k)||{n:0, rr:0, rw:0, ms:0, over:0, max:0};
  if(over){ e.over++; } else { const m=metaOf(out); e.n++; e.rr+=m.rr; e.rw+=m.rw; e.ms+=ms; if(ms>e.max) e.max=ms; }
  load.set(k, e);
}
export function d1LoadSize(){ return load.size; }
// Everything gathered since the last take, as [shape, {n, rr, rw, ms, over, max}] — and cleared.
export function d1LoadTake(){ const out=[...load.entries()]; load.clear(); return out; }

async function withRetry(fn, sql){
  for(let i=0; ; i++){
    const t0=Date.now();
    try{
      const out=await fn();
      track(sql, Date.now()-t0, out, false);
      if(i>0) stats.recovered++;
      return out;
    }catch(e){
      if(!d1IsOverloaded(e)) throw e;
      track(sql, 0, null, true);
      if(i>=D1_RETRY_DELAYS.length){
        stats.gaveUp++; stats.lastAt=new Date().toISOString(); stats.lastSql=String(sql||'').slice(0, 160);
        console.error('[d1-guard] still overloaded after', i, 'retries:', String(sql||'').slice(0, 120));
        const busy=Object.assign(new Error(D1_BUSY_MESSAGE), {d1Overloaded:true, cause:e, status:503});
        try{ onGiveUp?.(e, sql); }catch(x){}
        throw busy;
      }
      stats.retries++;
      const base=D1_RETRY_DELAYS[i];
      await sleep(base+Math.floor(Math.random()*base*0.3));
    }
  }
}

// ── Schema statements run once ──
// Many features make sure of their table right before using it ("CREATE TABLE IF NOT EXISTS …"), so
// one customer message carried dozens of these, each a database trip in front of the reply. One that
// already succeeded on this database is answered without a trip: remembered in this isolate, and in
// the table schema_marks so a fresh isolate learns all of them with one read. Dropping or renaming a
// table, or a "no such table" error, forgets that table's, so its set-up runs again.
const DDL=/^\s*(?:CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+IF\s+NOT\s+EXISTS|ALTER\s+TABLE\s+\S+\s+ADD\s+(?:COLUMN\s+)?)/i;
const UNDDL=/\bDROP\s+(?:TABLE|INDEX|COLUMN)\b|\bRENAME\s+(?:TO|COLUMN)\b/i, MISSING=/no such table:?\s*["'`]?(?:main\.)?(\w+)|table ["'`]?(\w+)["'`]? has no column named/i;
const ddlTable=sql=>(/^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+["'`]?(\w+)/i.exec(sql)||/^\s*ALTER\s+TABLE\s+["'`]?(\w+)/i.exec(sql)||/\sON\s+["'`]?(\w+)["'`]?\s*\(/i.exec(sql)||[])[1]?.toLowerCase()||'';
const undoneTables=sql=>[...String(sql).matchAll(/\bDROP\s+(?:TABLE|INDEX)\s+(?:IF\s+EXISTS\s+)?["'`]?(\w+)|\bALTER\s+TABLE\s+["'`]?(\w+)|\bRENAME\s+TO\s+["'`]?(\w+)/gi)].map(m=>(m[1]||m[2]||m[3]).toLowerCase());
const ddlState=new WeakMap(); // raw binding → {loaded, done:Set}
function ddlKey(sql){
  const t=String(sql).replace(/\s+/g, ' ').trim();
  let h=5381, g=52711;
  for(let i=0;i<t.length;i++){ const x=t.charCodeAt(i); h=((h*33)^x)>>>0; g=((g*31)^x)>>>0; }
  return `ddl:${ddlTable(sql)}:${t.length}:${h.toString(36)}${g.toString(36)}`;
}
function ddlOf(db){ let s=ddlState.get(db); if(!s) ddlState.set(db, s={loaded:false, done:new Set()}); return s; }
function ddlForget(db, tables){
  const s=ddlOf(db);
  for(const t of new Set(tables.filter(Boolean))){
    const from=`ddl:${t}:`, mine=[...s.done].filter(k=>k.startsWith(from));
    if(!mine.length) continue;
    for(const k of mine) s.done.delete(k);
    try{ Promise.resolve(db.prepare(`DELETE FROM schema_marks WHERE k>=? AND k<?`).bind(from, `ddl:${t};`).run()).catch(()=>{}); }catch(e){}
  }
}
const missingTable=e=>{ const m=MISSING.exec(String(e?.message||e)); return m?[String(m[1]||m[2]).toLowerCase()]:[]; };
async function ddlOnce(db, sql, run){
  const s=ddlOf(db), k=ddlKey(sql), ok=()=>({success:true, results:[], meta:{changes:0, last_row_id:0, rows_read:0, rows_written:0}});
  if(!s.done.has(k)&&!s.loaded){
    const out=await (async()=>db.prepare(`SELECT k FROM schema_marks WHERE k>='ddl:' AND k<'ddl;'`).all())().catch(()=>null);
    for(const r of out?.results||[]) if(r?.k) s.done.add(String(r.k));
    s.loaded=true;
  }
  if(s.done.has(k)) return ok();
  let out;
  try{ out=await run(); }
  // The column is there already: remembered too, so the next message doesn't ask again.
  catch(e){ if(/duplicate column/i.test(String(e?.message||e))) ddlMark(db, s, k); throw e; }
  ddlMark(db, s, k);
  return out;
}
function ddlMark(db, s, k){
  s.done.add(k);
  try{
    Promise.resolve(s.table||db.prepare('CREATE TABLE IF NOT EXISTS schema_marks (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run())
      .then(()=>{ s.table=true; })
      .then(()=>db.prepare('INSERT OR IGNORE INTO schema_marks (k, v) VALUES (?,?)').bind(k, '1').run()).catch(()=>{});
  }catch(e){}
}
function wrapStatement(st, sql, db=null){
  if(!st || st[WRAPPED]) return st;
  const ddl=db&&DDL.test(sql), un=db&&UNDDL.test(sql)?undoneTables(sql):null;
  const go=fn=>{
    const run=()=>withRetry(fn, sql);
    if(!db) return run();
    if(ddl) return ddlOnce(db, sql, run);
    return run().then(out=>{ if(un) ddlForget(db, un); return out; }, e=>{ ddlForget(db, missingTable(e)); throw e; });
  };
  return {
    [WRAPPED]:true,
    _inner:st,
    _un:un,
    bind:(...a)=>wrapStatement(st.bind(...a), sql, db),
    first:(col)=>go(()=>col===undefined?st.first():st.first(col)),
    all:()=>go(()=>st.all()),
    run:()=>go(()=>st.run()),
    raw:(o)=>go(()=>o===undefined?st.raw():st.raw(o)),
  };
}

export function d1Wrap(db){
  if(!db || typeof db.prepare!=='function' || db[WRAPPED]) return db;
  if(cache.has(db)) return cache.get(db);
  const w=new Proxy(db, {
    get(target, prop){
      if(prop===WRAPPED) return true;
      if(prop==='prepare') return sql=>wrapStatement(target.prepare(sql), sql, target);
      // D1 needs its own statement objects in a batch.
      if(prop==='batch') return stmts=>withRetry(()=>target.batch((stmts||[]).map(s=>s?._inner||s)), `batch of ${(stmts||[]).length}`)
        .then(out=>{ ddlForget(target, (stmts||[]).flatMap(s=>s?._un||[])); return out; }, e=>{ ddlForget(target, missingTable(e)); throw e; });
      if(prop==='exec') return sql=>withRetry(()=>target.exec(sql), sql).then(out=>{ if(UNDDL.test(sql)) ddlForget(target, undoneTables(sql)); return out; });
      const v=target[prop];
      return typeof v==='function'?v.bind(target):v;
    },
  });
  cache.set(db, w);
  return w;
}

// Every D1 binding on env (DB and any other), wrapped in place. Safe to call on every request.
export function d1Guard(env){
  if(!env || typeof env!=='object') return env;
  for(const k of Object.keys(env)){
    const v=env[k];
    if(v && typeof v==='object' && typeof v.prepare==='function' && typeof v.batch==='function' && !v[WRAPPED]){
      try{ env[k]=d1Wrap(v); }catch(e){ /* a read-only env: leave it */ }
    }
  }
  return env;
}
