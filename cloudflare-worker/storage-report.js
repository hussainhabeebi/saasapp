/* ── STORAGE REPORT — how big the NocoDB data is, and whether it fits D1 (Phase 3 planning).
   Admin → Clients → 🗄️ Storage. worker.js lists every table of the NocoDB base, counts its rows,
   samples the newest rows to estimate their size, counts rows added in the last 30 days, and reads
   D1's own size; everything below turns that into the report. Pure (no I/O). ── */

export const D1_DB_LIMIT_BYTES=10*1e9;   // 10 GB per D1 database (cannot be raised)
export const STORAGE_SAMPLE=25;

// Bytes of one row as JSON (UTF-8), the closest cheap stand-in for its stored size.
export function rowBytes(row){
  try{ return new TextEncoder().encode(JSON.stringify(row??{})).length; }catch(e){ return 0; }
}

// The fields taking most space in the sampled rows: [{field, avgBytes}], biggest first.
export function biggestFields(rows=[], top=5){
  const sum=new Map();
  for(const r of rows||[]) for(const [k, v] of Object.entries(r||{})){
    const b=v==null?0:rowBytes(v);
    sum.set(k, (sum.get(k)||0)+b);
  }
  const n=Math.max(1, (rows||[]).length);
  return [...sum.entries()].map(([field, b])=>({field, avgBytes:Math.round(b/n)}))
    .filter(x=>x.avgBytes>0).sort((a, b)=>b.avgBytes-a.avgBytes).slice(0, top);
}

// One table: {id, title, rows, sample:[rows], added30:number|null} → its line in the report.
export function tableEstimate({id, title, rows, sample=[], added30=null}){
  const sampleBytes=(sample||[]).map(rowBytes);
  const avg=sampleBytes.length?Math.round(sampleBytes.reduce((s, b)=>s+b, 0)/sampleBytes.length):0;
  const count=Number(rows)||0;
  return {id, title, rows:count, avgRowBytes:avg, estBytes:avg*count,
    added30:Number.isFinite(Number(added30))&&added30!==null?Number(added30):null,
    growthBytes30:Number.isFinite(Number(added30))&&added30!==null?avg*Number(added30):null,
    biggestFields:biggestFields(sample)};
}

export function fmtBytes(b){
  const n=Number(b)||0;
  if(n>=1e9) return `${(n/1e9).toFixed(2)} GB`;
  if(n>=1e6) return `${(n/1e6).toFixed(1)} MB`;
  if(n>=1e3) return `${(n/1e3).toFixed(0)} KB`;
  return `${n} B`;
}

// Months until `bytes` growing by `perMonth` reaches `limit` (null: not growing / unknown).
export function monthsToLimit(bytes, perMonth, limit=D1_DB_LIMIT_BYTES){
  if(!(perMonth>0)) return null;
  return Math.max(0, Math.round(10*(limit-bytes)/perMonth)/10);
}

// The whole report: tables biggest first, totals, D1 now, and the fit verdict.
export function storageReport({tables=[], d1Bytes=null, errors=[], now=new Date()}={}){
  const list=(tables||[]).map(tableEstimate).sort((a, b)=>b.estBytes-a.estBytes);
  const totalBytes=list.reduce((s, t)=>s+t.estBytes, 0);
  const known=list.filter(t=>t.growthBytes30!==null);
  const growth30=known.length?known.reduce((s, t)=>s+t.growthBytes30, 0):null;
  const totalRows=list.reduce((s, t)=>s+t.rows, 0);
  const combined=totalBytes+(Number(d1Bytes)||0);
  const months=growth30===null?null:monthsToLimit(combined, growth30);
  const biggest=list[0]||null;
  let verdict;
  if(combined>=0.8*D1_DB_LIMIT_BYTES) verdict='Too big for one D1 database — split it (e.g. chats in their own database) or consider Postgres.';
  else if(biggest && biggest.estBytes>=0.5*D1_DB_LIMIT_BYTES) verdict=`Fits, but "${biggest.title}" alone is ${fmtBytes(biggest.estBytes)} — give it its own D1 database.`;
  else if(months!==null && months<24) verdict=`Fits in one D1 database today, but at this growth it reaches 10 GB in about ${months} months — plan a separate chats database.`;
  else verdict='Fits comfortably in one D1 database.';
  return {at:(now instanceof Date?now:new Date(now)).toISOString(), tables:list, totalRows, totalBytes, growthBytes30:growth30,
    d1Bytes:d1Bytes==null?null:Number(d1Bytes), combinedBytes:combined, monthsTo10GB:months, verdict, errors,
    note:'Sizes are estimates: average JSON size of the newest rows × row count. NocoDB\'s own disk use (indexes, history) is higher.'};
}
