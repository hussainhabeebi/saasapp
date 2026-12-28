// ── "Still using NocoDB" (Phase 6B) ──────────────────────────────────────────────────────────────
// Every request the Worker still sends to NocoDB is counted here (worker.js ncHttp), by where it came
// from (a page — through the /nocodb passthrough — or the Worker's own jobs), method, the kind of
// path (ids and filters blanked) and how it ended. worker.js flushes the counts to KV once a minute
// per isolate (ncuse:<hour>:<isolate>); Admin → Tools → "Still using NocoDB" adds them up. The goal
// of Phase 6B is this list going to zero for everything a client does.

let _rows=new Map();

// api/v2/tables/abc123/records/55?where=… → tables/{leads}/records/:id ; meta paths likewise.
export function ncUsePath(url, names={}){
  let p=String(url||'');
  try{ p=new URL(p, 'https://x.invalid').pathname; }catch(e){}
  p=p.replace(/^\/+/, '').replace(/^.*?api\/v[12]\//, '');
  p=p.replace(/\/(\d+)(?=\/|$)/g, '/:id');
  return p.replace(/(tables|bases)\/([A-Za-z0-9_]+)/g, (m, kind, id)=>`${kind}/${names[id]?`{${names[id]}}`:id}`);
}
// outcome: 'ok', 'http_<status>', 'timeout', 'error', 'fast_fail' (breaker open: not even sent).
export function ncUseNote(src, method, url, outcome, ms=0, names={}){
  const k=`${src||'server'}|${String(method||'GET').toUpperCase()} ${ncUsePath(url, names)}`;
  const e=_rows.get(k)||{n:0, ok:0, failed:0, ms:0, last:''};
  e.n++; if(outcome==='ok') e.ok++; else { e.failed++; e.last=outcome; }
  e.ms+=Math.max(0, Math.round(ms||0));
  _rows.set(k, e);
}
export function ncUseTake(){ const out=[..._rows.entries()]; _rows=new Map(); return out; }
export function ncUseSize(){ return _rows.size; }
// Merge one isolate-hour's stored counts with new ones (kept to the 200 busiest shapes).
export function ncUseMerge(cur, rows){
  const o={...(cur||{})};
  for(const [k, v] of rows){
    const e=o[k]||{n:0, ok:0, failed:0, ms:0, last:''};
    e.n+=v.n; e.ok+=v.ok; e.failed+=v.failed; e.ms+=v.ms; if(v.last) e.last=v.last;
    o[k]=e;
  }
  return Object.fromEntries(Object.entries(o).sort((a, b)=>b[1].n-a[1].n).slice(0, 200));
}
// Admin view: the per-isolate maps added up into rows, busiest first.
export function ncUseSummary(maps){
  const tot=new Map();
  for(const m of maps) for(const [k, v] of Object.entries(m||{})){
    const t=tot.get(k)||{n:0, ok:0, failed:0, ms:0, last:''};
    t.n+=v.n; t.ok+=v.ok; t.failed+=v.failed; t.ms+=v.ms; if(v.last) t.last=v.last;
    tot.set(k, t);
  }
  const rows=[...tot.entries()].map(([k, v])=>{ const [src, ...rest]=k.split('|'); return {src, call:rest.join('|'), ...v, avg_ms:v.n?Math.round(v.ms/v.n):0}; })
    .sort((a, b)=>b.n-a.n);
  const sum=rows.reduce((a, r)=>({n:a.n+r.n, failed:a.failed+r.failed, page:a.page+(r.src.startsWith('page')?r.n:0)}), {n:0, failed:0, page:0});
  return {total:sum, rows};
}
export function _resetNcUse(){ _rows=new Map(); }
