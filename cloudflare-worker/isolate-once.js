// A setup step (a D1 schema, a NocoDB column check) run once per Worker isolate.
//
// Only the RESULT is kept, once the step has finished — never the pending promise. On Cloudflare a
// promise belongs to the request that created it: if that request ends before the promise settles
// (the response went out, the client hung up), another request that awaits the same promise fails
// with "This promise was created by a request that has since ended, so it can never settle"
// (HTTP 500 — a Chats message showed "Not delivered · Server problem"). Until the step has finished
// once, each request runs its own copy, so these steps must be safe to repeat (CREATE … IF NOT
// EXISTS, "add the column if missing").
//
// isolateOnce(run, {keep}) → fn(...args): the first successful result is reused; a step that throws,
// or whose result `keep` rejects, runs again next time. fn.reset() forgets the result (tests).
export function isolateOnce(run, {keep=()=>true}={}){
  let done=false, value;
  const fn=async(...args)=>{
    if(done) return value;
    const v=await run(...args);
    if(keep(v)){ done=true; value=v; }
    return v;
  };
  fn.reset=()=>{ done=false; value=undefined; };
  return fn;
}

// The same, kept per key in `map` (usually a WeakMap keyed by env.DB): `start()` runs the step and
// returns its promise. A finished result is stored as {done, value}; until then nothing is stored,
// so no request ever waits on another request's pending promise. A result of `false` (a step that
// caught its own error) is not kept, so it runs again next time.
export function onceForKey(map, key, start){
  const hit=map.get(key);
  if(hit&&typeof hit==='object'&&hit.done===true) return Promise.resolve(hit.value);
  return Promise.resolve(start()).then(v=>{ if(v!==false) map.set(key, {done:true, value:v}); return v; });
}

// Schema set-up that has already been done on this database is skipped with ONE read. Without it
// every fresh Worker isolate re-ran dozens of CREATE / ALTER statements, one database trip each,
// while a customer's message waited behind them. The mark holds a hash of the statements, so
// changing the schema runs the set-up again. Any trouble with the mark just runs the set-up.
export async function schemaMarked(DB, name, statements, run){
  let h=5381;
  const src=statements.join('\n');
  for(let i=0;i<src.length;i++) h=((h*33)^src.charCodeAt(i))>>>0;
  const want=`${src.length}:${h}`;
  const hit=await DB.prepare('SELECT v FROM schema_marks WHERE k=?').bind(name).first().catch(()=>null);
  if(hit?.v===want) return true;
  const out=await run();
  if(out!==false){
    try{
      await DB.prepare('CREATE TABLE IF NOT EXISTS schema_marks (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
      await DB.prepare('INSERT INTO schema_marks (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(name, want).run();
    }catch(e){}
  }
  return out;
}
