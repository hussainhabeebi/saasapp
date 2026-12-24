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

function wrapStatement(st, sql){
  if(!st || st[WRAPPED]) return st;
  return {
    [WRAPPED]:true,
    _inner:st,
    bind:(...a)=>wrapStatement(st.bind(...a), sql),
    first:(col)=>withRetry(()=>col===undefined?st.first():st.first(col), sql),
    all:()=>withRetry(()=>st.all(), sql),
    run:()=>withRetry(()=>st.run(), sql),
    raw:(o)=>withRetry(()=>o===undefined?st.raw():st.raw(o), sql),
  };
}

export function d1Wrap(db){
  if(!db || typeof db.prepare!=='function' || db[WRAPPED]) return db;
  if(cache.has(db)) return cache.get(db);
  const w=new Proxy(db, {
    get(target, prop){
      if(prop===WRAPPED) return true;
      if(prop==='prepare') return sql=>wrapStatement(target.prepare(sql), sql);
      // D1 needs its own statement objects in a batch.
      if(prop==='batch') return stmts=>withRetry(()=>target.batch((stmts||[]).map(s=>s?._inner||s)), `batch of ${(stmts||[]).length}`);
      if(prop==='exec') return sql=>withRetry(()=>target.exec(sql), sql);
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
