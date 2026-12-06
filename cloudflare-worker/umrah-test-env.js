// Test helper (not a test): a D1 stand-in on node:sqlite plus a fake session/client, so the Umrah
// Ops / Finance routes run against real SQL in unit tests (umrah-ops.test.js, umrah-finance.test.js).
import {DatabaseSync} from 'node:sqlite';
import {handleUmrahOps} from './umrah-ops-routes.js';

export function sqliteD1(){
  const db=new DatabaseSync(':memory:');
  const norm=a=>a.map(v=>v===undefined?null:typeof v==='boolean'?(v?1:0):v);
  const exec=(sql,args,mode)=>{
    const st=db.prepare(sql);
    if(mode==='first'){ const r=st.get(...norm(args)); return r?{...r}:null; }
    if(mode==='all') return {results:st.all(...norm(args)).map(r=>({...r})), meta:{changes:0}};
    const r=st.run(...norm(args)); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}};
  };
  const stmt=(sql,args=[])=>({sql,args,bind:(...a)=>stmt(sql,a),first:async()=>exec(sql,args,'first'),all:async()=>exec(sql,args,'all'),run:async()=>exec(sql,args,'run')});
  return {raw:db, prepare:sql=>stmt(sql), batch:async list=>{
    db.exec('BEGIN');
    try{ const out=list.map(s=>exec(s.sql,s.args,/^\s*(select|with)\b/i.test(s.sql)?'all':'run')); db.exec('COMMIT'); return out; }
    catch(e){ db.exec('ROLLBACK'); throw e; }
  }};
}
export function umrahTestEnv(clientExtra={},depsExtra={}){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', team_emails:'boss@x.com,sales@x.com,ops@x.com,acc@x.com',
    umrah_ops_config:JSON.stringify({roles:{'ops@x.com':'operations','acc@x.com':'accounts'}}), ...clientExtra};
  const files=new Map();
  const env={DB:sqliteD1(), UMRAH_DOCS:{put:async(k,b,o)=>files.set(k,{b,o}), get:async k=>files.has(k)?{body:files.get(k).b,httpMetadata:files.get(k).o.httpMetadata}:null, delete:async k=>files.delete(k)}};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClientById:async()=>client,
    ensureClientColumns:async()=>{},
    patchClientFields:async(e,id,f)=>Object.assign(client,f),
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    ...depsExtra,
  };
  const call=async(who,method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'}};
    if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handleUmrahOps(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {client,env,deps,call};
}
