// STAGING ONLY — NocoDB answered from the staging Worker's own D1 database.
// Used by worker-staging-entry.js; production never loads this file.
//
// On staging, NOCODB_BASE is a made-up address (https://nocodb.staging.invalid) and every request
// the Worker sends there is answered here instead, from two tables in the staging D1:
//   stg_nc_tables  one row per NocoDB table: its title, base and columns
//   stg_nc_rows    one row per record: the record as JSON
// So staging never talks to any real NocoDB server, and its test data lives in its own database.
//
// Covers the NocoDB v2 API the Worker uses: records list (where / sort / fields / limit / offset),
// count, one record, create, update and delete (one or many), and the table / column info
// (meta/tables, meta/tables/…/fields|columns, meta/bases/…/tables). Made for test-sized data:
// a list reads its whole table and filters it in JS.

export const STAGING_NOCODB_ORIGIN='https://nocodb.staging.invalid';
const MAX_LIMIT=1000;
const SYSTEM=['Id', 'CreatedAt', 'UpdatedAt'];

const ready=new WeakMap();
export function ncEmuEnsure(db){
  if(!ready.has(db)) ready.set(db, (async()=>{
    await db.prepare(`CREATE TABLE IF NOT EXISTS stg_nc_tables (table_id TEXT PRIMARY KEY, title TEXT, base_id TEXT, columns TEXT NOT NULL DEFAULT '[]', next_id INTEGER NOT NULL DEFAULT 1)`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS stg_nc_rows (table_id TEXT NOT NULL, id INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (table_id, id))`).run();
    return true;
  })().catch(e=>{ ready.delete(db); throw e; }));
  return ready.get(db);
}

const json=(d, status=200)=>new Response(JSON.stringify(d), {status, headers:{'Content-Type':'application/json'}});
const notFound=msg=>json({msg, error:msg}, 404);
const nowIso=()=>new Date().toISOString();

// ── Tables and columns ──────────────────────────────────────────────────────────────────────────
function guessUidt(v){
  if(typeof v==='number') return 'Number';
  if(typeof v==='boolean') return 'Checkbox';
  if(typeof v==='string'&&v.length>255) return 'LongText';
  return 'SingleLineText';
}
function column(tableId, title, uidt='SingleLineText', extra={}){
  return {id:`stgc_${tableId}_${title}`.slice(0, 80), title, column_name:title, uidt, pk:title==='Id', system:title==='CreatedAt'||title==='UpdatedAt', ...extra};
}
async function tableInfo(db, tableId){
  const r=await db.prepare(`SELECT table_id, title, base_id, columns, next_id FROM stg_nc_tables WHERE table_id=?`).bind(tableId).first();
  let cols=[]; try{ cols=JSON.parse(r?.columns||'[]'); }catch(e){}
  return {exists:!!r, title:r?.title||tableId, base_id:r?.base_id||'stg_base', next_id:Number(r?.next_id)||1, columns:Array.isArray(cols)?cols:[]};
}
async function saveTable(db, tableId, t){
  await db.prepare(`INSERT INTO stg_nc_tables (table_id, title, base_id, columns, next_id) VALUES (?,?,?,?,?)
    ON CONFLICT(table_id) DO UPDATE SET title=excluded.title, base_id=excluded.base_id, columns=excluded.columns, next_id=excluded.next_id`)
    .bind(tableId, t.title||tableId, t.base_id||'stg_base', JSON.stringify(t.columns||[]), Number(t.next_id)||1).run();
}
// The table's columns: what was set (copied structure / created fields), plus every field any row
// holds, plus Id / CreatedAt / UpdatedAt.
function allColumns(tableId, t, rows=[]){
  const out=[...t.columns.filter(c=>c&&c.title)];
  const have=new Set(out.map(c=>c.title));
  for(const s of SYSTEM) if(!have.has(s)){ out.unshift(column(tableId, s, s==='Id'?'ID':s==='CreatedAt'?'CreatedTime':'LastModifiedTime')); have.add(s); }
  for(const r of rows) for(const [k, v] of Object.entries(r)) if(!have.has(k)){ out.push(column(tableId, k, guessUidt(v))); have.add(k); }
  return out;
}
// Fields a write names that the table doesn't have yet become columns (NocoDB would refuse them;
// staging is lenient so features that add their own fields work without a migration step).
function learnColumns(tableId, t, record){
  const have=new Set(t.columns.map(c=>c.title));
  let changed=false;
  for(const [k, v] of Object.entries(record)) if(!SYSTEM.includes(k)&&!have.has(k)){ t.columns.push(column(tableId, k, guessUidt(v))); have.add(k); changed=true; }
  return changed;
}
// Sets the table's columns from a copied NocoDB structure (structure only, never rows).
export async function ncEmuSetColumns(db, tableId, {title, base_id, columns}={}){
  await ncEmuEnsure(db);
  const t=await tableInfo(db, tableId);
  const keep=(columns||[]).filter(c=>c&&c.title&&!/^(Links|LinkToAnotherRecord|Lookup|Rollup|Formula|Button|QrCode|Barcode)$/.test(String(c.uidt||'')))
    .map(c=>column(tableId, String(c.title), String(c.uidt||'SingleLineText'), c.meta?{meta:c.meta}:{}));
  const titles=new Set(keep.map(c=>c.title));
  t.columns=[...keep, ...t.columns.filter(c=>!titles.has(c.title))];
  if(title) t.title=String(title);
  if(base_id) t.base_id=String(base_id);
  await saveTable(db, tableId, t);
  return t.columns.length;
}

async function readRows(db, tableId){
  const r=await db.prepare(`SELECT id, data FROM stg_nc_rows WHERE table_id=?`).bind(tableId).all();
  return (r.results||[]).map(x=>{ let o={}; try{ o=JSON.parse(x.data); }catch(e){} return {...o, Id:Number(x.id)}; });
}
async function readRow(db, tableId, id){
  const x=await db.prepare(`SELECT id, data FROM stg_nc_rows WHERE table_id=? AND id=?`).bind(tableId, Number(id)).first();
  if(!x) return null;
  let o={}; try{ o=JSON.parse(x.data); }catch(e){}
  return {...o, Id:Number(x.id)};
}
const writeRow=(db, tableId, row)=>db.prepare(`INSERT INTO stg_nc_rows (table_id, id, data) VALUES (?,?,?) ON CONFLICT(table_id, id) DO UPDATE SET data=excluded.data`)
  .bind(tableId, Number(row.Id), JSON.stringify(row));

// ── where=(Field,op,value)~and(…)~or(…) ─────────────────────────────────────────────────────────
// Returns a predicate row → boolean. ~and binds tighter than ~or (as NocoDB's SQL does); ~not
// negates the group after it.
export function ncParseWhere(src){
  const s=String(src||'').trim();
  if(!s) return ()=>true;
  let i=0;
  const group=()=>{
    let neg=false;
    if(s.startsWith('~not', i)){ neg=true; i+=4; }
    if(s[i]!=='(') throw new Error(`bad where at ${i}: ${s.slice(i, i+20)}`);
    // Find the matching ')'.
    let depth=0, j=i;
    for(; j<s.length; j++){ if(s[j]==='(') depth++; else if(s[j]===')'){ depth--; if(depth===0) break; } }
    const inner=s.slice(i+1, j);
    i=j+1;
    const f=/^\s*(~not)?\(/.test(inner)?ncParseWhere(inner):condition(inner);
    return neg?row=>!f(row):f;
  };
  const ors=[]; let ands=[group()];
  while(i<s.length){
    if(s.startsWith('~and', i)){ i+=4; ands.push(group()); }
    else if(s.startsWith('~or', i)){ i+=3; ors.push(ands); ands=[group()]; }
    else if(/\s/.test(s[i])) i++;
    else throw new Error(`bad where at ${i}: ${s.slice(i, i+20)}`);
  }
  ors.push(ands);
  return row=>ors.some(a=>a.every(f=>f(row)));
}

const isBlank=v=>v==null||v===''||(Array.isArray(v)&&!v.length);
const num=v=>typeof v==='number'?v:(typeof v==='string'&&v.trim()!==''&&!isNaN(Number(v))?Number(v):null);
const dateLike=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}/.test(v)&&!isNaN(Date.parse(v.replace(' ', 'T')));
const ts=v=>Date.parse(String(v).replace(' ', 'T'));
function cmp(a, b){
  const na=num(a), nb=num(b);
  if(na!=null&&nb!=null) return na-nb;
  if(dateLike(a)&&dateLike(b)) return ts(a)-ts(b);
  return String(a).localeCompare(String(b));
}
function equals(v, rhs){
  if(rhs==='') return isBlank(v);
  if(v==null) return false;
  if(typeof v==='boolean') return v===(/^(true|1)$/i.test(rhs));
  const nv=num(v), nr=num(rhs);
  if(nv!=null&&nr!=null) return nv===nr;
  return String(v).toLowerCase()===String(rhs).toLowerCase();
}
function likeRe(pat){
  const p=String(pat).includes('%')?String(pat):`%${pat}%`;
  return new RegExp('^'+p.split('%').map(x=>x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/_/g, '.')).join('.*')+'$', 'is');
}
function relDate(rest){
  // "exactDate,2024-01-31" | "today" | "daysAgo,7" | "daysFromNow,3" | "oneWeekAgo" | "oneMonthAgo"
  const [sub, arg='']=String(rest).split(/,(.*)/s);
  const day=d=>new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  const now=new Date();
  switch(sub){
    case 'exactDate': return arg;
    case 'today': return day(now);
    case 'yesterday': return day(new Date(now-86400000));
    case 'tomorrow': return day(new Date(+now+86400000));
    case 'daysAgo': case 'pastNumberOfDays': return day(new Date(now-Number(arg)*86400000));
    case 'daysFromNow': case 'nextNumberOfDays': return day(new Date(+now+Number(arg)*86400000));
    case 'oneWeekAgo': return day(new Date(now-7*86400000));
    case 'oneMonthAgo': return day(new Date(now-30*86400000));
    case 'oneWeekFromNow': return day(new Date(+now+7*86400000));
    case 'oneMonthFromNow': return day(new Date(+now+30*86400000));
    default: return null;
  }
}
const DATE_SUBS=/^(exactDate|today|yesterday|tomorrow|daysAgo|pastNumberOfDays|daysFromNow|nextNumberOfDays|oneWeekAgo|oneMonthAgo|oneWeekFromNow|oneMonthFromNow)(,|$)/;
function getField(row, f){
  if(Object.hasOwn(row, f)) return row[f];
  const lf=f.toLowerCase();
  const k=Object.keys(row).find(k=>k.toLowerCase()===lf);
  return k===undefined?undefined:row[k];
}
function condition(inner){
  const m=/^([^,]*),([^,]*)(?:,(.*))?$/s.exec(inner);
  if(!m) throw new Error(`bad condition: ${inner}`);
  const field=m[1].trim(), op=m[2].trim().toLowerCase();
  let rhs=m[3]??'';
  let dateMode=false;
  if(DATE_SUBS.test(rhs)){ const d=relDate(rhs); if(d!=null){ rhs=d; dateMode=true; } }
  const dayOf=v=>String(v).slice(0, 10);
  return row=>{
    const v=getField(row, field);
    switch(op){
      case 'eq': return dateMode?(!isBlank(v)&&dayOf(v)===dayOf(rhs)):equals(v, rhs);
      case 'neq': case 'ne': return dateMode?!(!isBlank(v)&&dayOf(v)===dayOf(rhs)):!equals(v, rhs);
      case 'like': return !isBlank(v)&&likeRe(rhs).test(String(v));
      case 'nlike': return isBlank(v)||!likeRe(rhs).test(String(v));
      case 'gt': return !isBlank(v)&&cmp(v, rhs)>0;
      case 'lt': return !isBlank(v)&&cmp(v, rhs)<0;
      case 'ge': case 'gte': return !isBlank(v)&&cmp(v, rhs)>=0;
      case 'le': case 'lte': return !isBlank(v)&&cmp(v, rhs)<=0;
      case 'in': return rhs.split(',').some(x=>equals(v, x.trim()));
      case 'nin': case 'notin': return !rhs.split(',').some(x=>equals(v, x.trim()));
      case 'blank': case 'empty': case 'null': return isBlank(v);
      case 'notblank': case 'notempty': case 'notnull': return !isBlank(v);
      case 'is': return /^(null|blank|empty)$/i.test(rhs)?isBlank(v):/^(notnull|notblank|notempty)$/i.test(rhs)?!isBlank(v):equals(v, rhs);
      case 'isnot': return /^(null|blank|empty)$/i.test(rhs)?!isBlank(v):/^(notnull|notblank|notempty)$/i.test(rhs)?isBlank(v):!equals(v, rhs);
      case 'checked': return v===true||/^(true|1)$/i.test(String(v??''));
      case 'notchecked': return !(v===true||/^(true|1)$/i.test(String(v??'')));
      case 'anyof': { const have=String(v??'').split(',').map(x=>x.trim().toLowerCase()); return rhs.split(',').some(x=>have.includes(x.trim().toLowerCase())); }
      case 'nanyof': { const have=String(v??'').split(',').map(x=>x.trim().toLowerCase()); return !rhs.split(',').some(x=>have.includes(x.trim().toLowerCase())); }
      case 'allof': { const have=String(v??'').split(',').map(x=>x.trim().toLowerCase()); return rhs.split(',').every(x=>have.includes(x.trim().toLowerCase())); }
      case 'nallof': { const have=String(v??'').split(',').map(x=>x.trim().toLowerCase()); return !rhs.split(',').every(x=>have.includes(x.trim().toLowerCase())); }
      default: throw new Error(`where: operator "${op}" is not supported on staging`);
    }
  };
}
function sorter(spec){
  const keys=String(spec||'').split(',').map(s=>s.trim()).filter(Boolean).map(k=>k.startsWith('-')?{f:k.slice(1), d:-1}:{f:k.replace(/^\+/, ''), d:1});
  if(!keys.length) keys.push({f:'Id', d:1});
  return (a, b)=>{
    for(const {f, d} of keys){
      const va=getField(a, f), vb=getField(b, f);
      if(isBlank(va)&&isBlank(vb)) continue;
      if(isBlank(va)) return 1;      // blanks last, either direction
      if(isBlank(vb)) return -1;
      const c=cmp(va, vb);
      if(c) return c*d;
    }
    return 0;
  };
}

// ── The API ─────────────────────────────────────────────────────────────────────────────────────
async function bodyOf(req){ const t=await req.text().catch(()=>''); if(!t) return null; try{ return JSON.parse(t); }catch(e){ return undefined; } }
function shape(row, cols, fields){
  if(fields?.length){ const o={}; for(const f of new Set(['Id', ...fields])){ const v=getField(row, f); o[f]=v===undefined?null:v; } return o; }
  const o={};
  for(const c of cols) o[c.title]=row[c.title]===undefined?null:row[c.title];
  for(const [k, v] of Object.entries(row)) if(!(k in o)) o[k]=v;
  return o;
}

export async function ncEmuHandle(db, request){
  await ncEmuEnsure(db);
  const u=new URL(request.url);
  const method=request.method.toUpperCase();
  const p=u.pathname.replace(/\/+$/, '');
  let m;
  try{
    // ── records ──
    if((m=/^\/api\/v2\/tables\/([^/]+)\/records(?:\/(count|\d+))?$/.exec(p))){
      const tableId=decodeURIComponent(m[1]), sub=m[2];
      const t=await tableInfo(db, tableId);
      if(sub==='count'&&method==='GET'){
        const rows=(await readRows(db, tableId)).filter(ncParseWhere(u.searchParams.get('where')));
        return json({count:rows.length});
      }
      if(sub&&sub!=='count'){
        const row=await readRow(db, tableId, sub);
        if(method==='GET') return row?json(shape(row, allColumns(tableId, t, [row]), (u.searchParams.get('fields')||'').split(',').filter(Boolean))):notFound(`Record '${sub}' not found`);
        return json({msg:`${method} on a single record path is not supported`}, 405);
      }
      if(method==='GET'){
        const all=await readRows(db, tableId);
        const rows=all.filter(ncParseWhere(u.searchParams.get('where'))).sort(sorter(u.searchParams.get('sort')));
        const limit=Math.min(MAX_LIMIT, Math.max(1, Number(u.searchParams.get('limit'))||25));
        const offset=Math.max(0, Number(u.searchParams.get('offset'))||0);
        const cols=allColumns(tableId, t, all.slice(0, 200));
        const fields=(u.searchParams.get('fields')||'').split(',').map(s=>s.trim()).filter(Boolean);
        const page=rows.slice(offset, offset+limit).map(r=>shape(r, cols, fields));
        return json({list:page, pageInfo:{totalRows:rows.length, page:Math.floor(offset/limit)+1, pageSize:limit, isFirstPage:offset===0, isLastPage:offset+limit>=rows.length}});
      }
      const body=await bodyOf(request);
      if(body===undefined||body===null) return json({msg:'Invalid JSON body'}, 400);
      const many=Array.isArray(body), list=many?body:[body];
      if(list.some(x=>!x||typeof x!=='object'||Array.isArray(x))) return json({msg:'Each record must be an object'}, 400);
      const out=[], st=[];
      if(method==='POST'){
        for(const rec of list){
          let id=Number(rec.Id)||0;
          if(id&&await readRow(db, tableId, id)) return json({msg:`Record '${id}' already exists`}, 400);
          if(!id) id=t.next_id;
          t.next_id=Math.max(t.next_id, id+1);
          const {Id:_, CreatedAt:_c, UpdatedAt:_u, ...fields}=rec;
          learnColumns(tableId, t, fields);
          const at=nowIso();
          st.push(writeRow(db, tableId, {...fields, Id:id, CreatedAt:rec.CreatedAt||at, UpdatedAt:at}));
          out.push({Id:id});
        }
      }else if(method==='PATCH'){
        for(const rec of list){
          const id=Number(rec.Id);
          const cur=id?await readRow(db, tableId, id):null;
          if(!cur) return notFound(`Record '${rec.Id}' not found`);
          const {Id:_, CreatedAt:_c, UpdatedAt:_u, ...fields}=rec;
          learnColumns(tableId, t, fields);
          st.push(writeRow(db, tableId, {...cur, ...fields, Id:id, UpdatedAt:nowIso()}));
          out.push({Id:id});
        }
      }else if(method==='DELETE'){
        for(const rec of list){
          const id=Number(rec?.Id);
          if(!id) return json({msg:'Id is required'}, 400);
          st.push(db.prepare(`DELETE FROM stg_nc_rows WHERE table_id=? AND id=?`).bind(tableId, id));
          out.push({Id:id});
        }
      }else return json({msg:`${method} is not supported`}, 405);
      await saveTable(db, tableId, t);
      for(let i=0; i<st.length; i+=50) await db.batch(st.slice(i, i+50));
      return json(many?out:out[0]);
    }
    // ── table info ──
    if((m=/^\/api\/v2\/meta\/tables\/([^/]+)(?:\/(fields|columns))?$/.exec(p))){
      const tableId=decodeURIComponent(m[1]), sub=m[2];
      const t=await tableInfo(db, tableId);
      if(method==='GET'){
        const cols=allColumns(tableId, t, (await readRows(db, tableId)).slice(0, 200));
        return sub?json({list:cols, pageInfo:{totalRows:cols.length, isLastPage:true}}):json({id:tableId, title:t.title, table_name:t.title, base_id:t.base_id, columns:cols, fields:cols});
      }
      if(method==='POST'&&sub){
        const b=await bodyOf(request)||{};
        const title=String(b.title||b.column_name||'').trim();
        if(!title) return json({msg:'title is required'}, 400);
        if(allColumns(tableId, t).some(c=>c.title===title)) return json({msg:`Duplicate column name '${title}'`}, 400);
        const c=column(tableId, title, String(b.uidt||'SingleLineText'));
        t.columns.push(c);
        await saveTable(db, tableId, t);
        return json(c);
      }
      if(method==='PATCH'&&!sub){ const b=await bodyOf(request)||{}; if(b.title) t.title=String(b.title); await saveTable(db, tableId, t); return json({id:tableId, title:t.title}); }
      return json({msg:`${method} is not supported`}, 405);
    }
    if((m=/^\/api\/v2\/meta\/(?:fields|columns)\/([^/]+)$/.exec(p))) return json({id:decodeURIComponent(m[1])});   // column edits: accepted, no-op
    if((m=/^\/api\/v2\/meta\/bases\/([^/]+)\/tables$/.exec(p))){
      const baseId=decodeURIComponent(m[1]);
      if(method==='GET'){
        const r=await db.prepare(`SELECT table_id, title, base_id FROM stg_nc_tables ORDER BY title`).all();
        const list=(r.results||[]).filter(x=>!x.base_id||x.base_id===baseId||x.base_id==='stg_base').map(x=>({id:x.table_id, title:x.title, table_name:x.title, base_id:baseId}));
        return json({list, pageInfo:{totalRows:list.length, isLastPage:true}});
      }
      if(method==='POST'){
        const b=await bodyOf(request)||{};
        const id='stg'+crypto.randomUUID().replace(/-/g, '').slice(0, 12);
        await ncEmuSetColumns(db, id, {title:b.title||b.table_name||id, base_id:baseId, columns:b.columns||[]});
        return json({id, title:b.title||b.table_name||id, base_id:baseId});
      }
    }
    return notFound(`Not available on staging: ${method} ${p}`);
  }catch(e){
    return json({msg:String(e?.message||e), error:String(e?.message||e)}, 400);
  }
}
