// 🔒 Tenant guard — one account can never see or change another account's data.
//
// 1. guardNocodb(): every request on the dashboard's generic /nocodb/* route. The account number
//    always comes from the signed-in session, never from the request:
//      - only the request shapes the app uses are let through (records, table layouts, adding a
//        plain column, creating the app's own tables); everything else is refused
//      - the Clients table (WhatsApp tokens, passwords): your own row by its number, nothing else
//      - a list always carries this account's filter, ANDed with whatever the page asked for, and
//        the answer is checked again row by row (checkRows) before it leaves the Worker
//      - adding stamps this account on the row; changing / deleting first proves every row is ours
//    Anything that can't be proven is refused, never let through.
// 2. guardRoute(): routes that take a client_id (/ecom, /edu, /bs, /attest, /ta, …) need a login
//    whose account is that client_id. The ones an outside n8n flow calls also accept a shared
//    server key (AUTOMATION_KEY). Public pages use their own /…/public/… routes, not these.

const J=(o, status=200)=>new Response(JSON.stringify(o), {status, headers:{'Content-Type':'application/json'}});
const deny=(error, status=403, code='TENANT')=>({res:J({error, msg:error, code}, status)});
const NOT_FOUND='Record not found';
const ID=/^[A-Za-z0-9_]+$/;
const squash=k=>String(k).toLowerCase().replace(/[^a-z0-9]/g, '');

// ── Filters ──────────────────────────────────────────────────────────────────────────────────────
// Splits a NocoDB filter into its top-level parts. null = brackets don't balance.
export function whereParts(s){
  const parts=[], joins=[]; let depth=0, start=0;
  for(let i=0; i<s.length; i++){
    if(s[i]==='(') depth++;
    else if(s[i]===')'){ if(--depth<0) return null; }
    else if(depth===0 && s[i]==='~'){
      const m=/^~(and|or)(?=\()/i.exec(s.slice(i));
      if(!m) return null;
      parts.push(s.slice(start, i)); joins.push(m[1].toLowerCase()); i+=m[0].length-1; start=i+1;
    }
  }
  if(depth!==0) return null;
  parts.push(s.slice(start));
  return {parts:parts.map(p=>p.trim()), joins};
}
const ALLOWED_QS=new Set(['where', 'fields', 'limit', 'offset', 'sort']);
// The query string with this account's filter on it. Left exactly as it came when it already is
// (the normal case), so saved copies and the D1 store keep answering the same requests.
export function scopeQuery(qs, col, cid, {list=true}={}){
  const mine=`(${col},eq,${cid})`, seen=new Map(), out=[];
  for(const seg of String(qs||'').split('&')){
    if(!seg) continue;
    const [[k, v]=['', '']]=[...new URLSearchParams(seg)];
    if(!ALLOWED_QS.has(k)) continue;                 // viewId, filterArrJson, nested[…]: never used by the app
    if(seen.has(k)) return {error:'The same filter was sent twice.'};
    seen.set(k, v);
    const raw=seg.slice(seg.indexOf('=')+1);
    if(k==='where'){
      if(!list || !v.trim()) { seen.delete(k); continue; }
      const w=whereParts(v.trim());
      if(!w) return {error:'This filter is not valid.'};
      // A filter naming another account is a mistake (or worse): say so instead of answering empty.
      for(const m of v.matchAll(new RegExp(`\\(\\s*${col}\\s*,\\s*eq\\s*,([^)]*)\\)`, 'gi'))) if(m[1].trim()!==String(cid)) return {mismatch:true};
      const own=w.joins.every(j=>j==='and') && w.parts.includes(mine);
      out.push(own?`where=${raw}`:`where=${w.parts.length>1?`(${raw})`:raw}~and${mine}`);
    }else if(k==='fields'){
      const f=v.split(',').map(x=>x.trim()).filter(Boolean);
      if(!f.length) continue;
      out.push(f.includes(col)?`fields=${raw}`:`fields=${raw},${col}`);
    }else out.push(`${k}=${raw}`);
  }
  if(list && !seen.has('where')) out.unshift(`where=${mine}`);
  return {qs:out.join('&')};
}

// ── Request bodies ───────────────────────────────────────────────────────────────────────────────
function parseRows(body){
  let parsed; try{ parsed=JSON.parse(body||'null'); }catch(e){ return null; }
  const many=Array.isArray(parsed), rows=many?parsed:[parsed];
  if(!rows.length || rows.length>1000 || rows.some(r=>!r || typeof r!=='object' || Array.isArray(r))) return null;
  return {parsed, many, rows};
}
// A row may name its own account only (however the column is spelt), and its number only as "Id".
function rowProblem(r, cid){
  for(const [k, v] of Object.entries(r)){
    const s=squash(k);
    if(s==='clientid' && v!==null && v!=='' && String(v)!==String(cid)) return 'client_id mismatch';
    if(s==='id' && k!=='Id') return 'Use "Id" for the record number.';
  }
  return '';
}
const rowIds=rows=>{ const ids=rows.map(r=>Number(r.Id)); return ids.every(n=>Number.isSafeInteger(n) && n>0)?[...new Set(ids)]:null; };
const chunk=(a, n)=>{ const o=[]; for(let i=0; i<a.length; i+=n) o.push(a.slice(i, i+n)); return o; };

// Which of these rows are proven to be this account's → {mine:Set, down} (down = the database didn't
// answer, so a row missing from `mine` may still be ours).
async function ownsRows(env, deps, t, ids, cid){
  const left=new Set(ids), mine=new Set();
  const settle=(list, idKey, cidKey)=>{ for(const r of list||[]){ const id=Number(r[idKey]); if(!left.has(id)) continue; left.delete(id); if(String(r[cidKey])===String(cid)) mine.add(id); } };
  const marks=a=>a.map(()=>'?').join(',');
  const isLeads=t.id===deps.leadsTable;
  for(const part of chunk(ids, 80)){
    if(!env.DB) break;
    const q=isLeads?env.DB.prepare(`SELECT id, client_id FROM leads_d1 WHERE id IN (${marks(part)})`).bind(...part)
      :env.DB.prepare(`SELECT id, client_id FROM ecom_d1_rows WHERE table_id=? AND id IN (${marks(part)})`).bind(t.id, ...part);
    const held=await q.all().catch(()=>null);         // that store isn't on this database yet
    settle(held?.results, 'id', 'client_id');
  }
  let down=false;
  for(const part of chunk([...left], 80)){
    const r=await deps.ncFetch(env, `api/v2/tables/${t.id}/records?where=(${t.col},eq,${cid})~and(Id,in,${part.join(',')})&fields=Id,${t.col}&limit=${part.length}`).catch(()=>null);
    if(!r || r.status>=500 || r.status===429){ down=true; continue; }
    if(!r.ok) continue;
    settle((await r.json().catch(()=>null))?.list, 'Id', t.col);
  }
  if(left.size && down && isLeads && env.DB){
    // NocoDB not answering: Chats knows whose customer a lead is, so edits still go to the outbox.
    for(const part of chunk([...left], 80)){
      const c=await env.DB.prepare(`SELECT lead_id, client_id FROM conversations WHERE lead_id IN (${marks(part)})`).bind(...part).all().catch(()=>null);
      settle(c?.results, 'lead_id', 'client_id');
    }
  }
  return {mine, down:down && left.size>0};
}

// ── Tables ───────────────────────────────────────────────────────────────────────────────────────
const TA_TITLES=new Set(['ta_packages', 'ta_bookings', 'ta_cases', 'ta_itineraries', 'ta_umrah_groups', 'ta_cars', 'ta_car_bookings', 'ta_visas', 'ta_group_fares', 'ta_special_fares']);
const apptTitle=(title, cid)=>title===`Appt_Services_${cid}` || title===`Appt_Bookings_${cid}`;
// Plain columns only: a Link / Lookup / Formula column could pull in another table's data.
const PLAIN_COLUMNS=new Set(['SingleLineText', 'LongText', 'Number', 'Decimal', 'Currency', 'Percent', 'Date', 'DateTime', 'Time', 'Checkbox', 'Email', 'PhoneNumber', 'URL', 'SingleSelect', 'MultiSelect', 'Rating', 'JSON']);
const idsIn=v=>{ let o=v; if(typeof v==='string'){ try{ o=JSON.parse(v||'{}'); }catch(e){ return [v]; } } return o && typeof o==='object'?Object.values(o).filter(x=>typeof x==='string' && x):o?[String(o)]:[]; };

async function layoutOf(env, deps, tableId){
  const r=await deps.layout(env, tableId).catch(()=>null);
  return r && (r.title || Array.isArray(r.columns))?r:null;
}
const hasCol=(layout, col)=>(layout?.columns||[]).some(c=>c?.title===col);

// What a table is for this account: {id, col} (shared table, rows carry the account in `col`),
// {id, own:true} (a table made for this account alone — Appointments), or {problem}.
async function tableFor(env, deps, tableId, cid, write){
  if(tableId===deps.leadsTable || tableId===deps.analyticsTable) return {id:tableId, col:'ClientId'};
  const c=await deps.getClient(env, cid).catch(()=>null);
  if(idsIn(c?.appt_table_ids).includes(tableId)){
    const l=await layoutOf(env, deps, tableId);
    if(!l) return {problem:deny('The database is busy — please try again in a minute.', 503, 'BUSY')};
    if(apptTitle(String(l.title||''), cid)) return {id:tableId, own:true};
  }
  const t={id:tableId, col:'client_id'};
  // Reads are checked row by row afterwards. A write must go to a table that does keep the account on its rows.
  const known=write && [...idsIn(c?.ta_table_ids), ...idsIn(c?.ecom_table_ids), ...deps.sharedTables].includes(tableId);
  // Already held in D1 for this account: a shared table, each row kept with its account.
  const inD1=write && !known && env.DB && await env.DB.prepare(`SELECT 1 AS x FROM ecom_d1_clients WHERE client_id=? AND table_id=? LIMIT 1`).bind(cid, tableId).first().catch(()=>null);
  if(write && !known && !inD1){
    const l=await layoutOf(env, deps, tableId);
    if(!l) return {problem:deny('The database is busy — please try again in a minute.', 503, 'BUSY')};
    if(!hasCol(l, 'client_id')) return {problem:deny('This table can\'t be changed from here.')};
  }
  return t;
}

// ── /nocodb/* ────────────────────────────────────────────────────────────────────────────────────
// → {res} (refused / answered), or {qs, body, check(response)}: pass these on, then check() the answer.
export async function guardNocodb(env, deps, {method, path, qs, body, cid}){
  cid=String(cid||'');
  if(!/^\d+$/.test(cid)) return deny('Invalid or expired session', 401);
  const same=r=>r;

  let m=path.match(/^api\/v2\/meta\/(.+)$/);
  if(m) return guardMeta(m[1], {method, body, cid, same});

  m=path.match(/^api\/v2\/tables\/([A-Za-z0-9_]+)\/records(?:\/(\d+))?$/);
  if(!m || !['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) return deny('This request is not allowed.');
  const [, tableId, recordId]=m;
  if(recordId && method!=='GET') return deny('This request is not allowed.');

  if(tableId===deps.clientsTable){
    if(method==='GET') return recordId===cid?{qs:'', body, check:r=>checkRows(r, {cid, col:'Id'})}:deny(recordId?'client_id mismatch':'This request is not allowed.');
    if(method!=='PATCH') return deny('This request is not allowed.');
    const b=parseRows(body);
    if(!b || b.rows.length!==1) return deny('client_id mismatch');
    const row=b.rows[0], bad=rowProblem(row, cid);
    if(bad || String(row.Id)!==cid) return deny(bad||'client_id mismatch');
    const wrong=await tableIdProblem(env, deps, row, cid);
    if(wrong) return wrong;
    // Always the one-row form, so the permission and plan checks that follow see every field.
    return {qs:'', body:JSON.stringify(row), check:same};
  }
  if(tableId===deps.analyticsTable && method!=='GET') return deny('This request is not allowed.');

  const t=await tableFor(env, deps, tableId, cid, method!=='GET');
  if(t.problem) return t.problem;
  if(t.own) return {qs, body, check:same};

  if(method==='GET'){
    const s=scopeQuery(qs, t.col, cid, {list:!recordId});
    if(s.mismatch) return deny('client_id mismatch');
    if(s.error) return deny(s.error, 400, 'BAD_FILTER');
    return {qs:s.qs, body, check:r=>checkRows(r, {cid, col:t.col, prove:ids=>ownsRows(env, deps, t, ids, cid)})};
  }
  const b=parseRows(body);
  if(!b) return deny('The request body is not valid.', 400, 'BAD_BODY');
  for(const r of b.rows){ const bad=rowProblem(r, cid); if(bad) return deny(bad); }
  if(method==='POST'){
    for(const r of b.rows){ delete r.Id; if(r[t.col]===undefined || r[t.col]===null || r[t.col]==='') r[t.col]=cid; }
    return {qs:'', body:JSON.stringify(b.parsed), check:same};
  }
  const ids=rowIds(b.rows);
  if(!ids) return deny('Every record needs its Id.', 400, 'BAD_BODY');
  const own=await ownsRows(env, deps, t, ids, cid);
  const all=ids.every(i=>own.mine.has(i));
  if(!all && own.down) return deny('The database is busy — your change was not saved. Please try again in a minute.', 503, 'BUSY');
  if(!all) return deny(NOT_FOUND, 404);
  return {qs:'', body, check:same};
}

function guardMeta(rest, {method, body, cid, same}){
  if(/^tables\/[A-Za-z0-9_]+$/.test(rest) && method==='GET') return {qs:'', body, check:same};
  const plain=c=>c && typeof c==='object' && PLAIN_COLUMNS.has(String(c.uidt||'SingleLineText'));
  if(/^tables\/[A-Za-z0-9_]+\/(columns|fields)$/.test(rest) && method==='POST'){
    let b=null; try{ b=JSON.parse(body||'null'); }catch(e){}
    if(!plain(b) || ['clientid', 'id'].includes(squash(b.title||b.column_name||'')) || ['clientid', 'id'].includes(squash(b.column_name||b.title||''))) return deny('This column can\'t be added from here.', 400, 'BAD_COLUMN');
    return {qs:'', body, check:same};
  }
  if(/^bases\/[A-Za-z0-9_]+\/tables$/.test(rest)){
    const ours=title=>TA_TITLES.has(title) || apptTitle(title, cid);
    if(method==='GET') return {qs:'', body, check:async r=>{
      if(!r.ok) return r;
      const d=await r.clone().json().catch(()=>null);
      return J({...d, list:(Array.isArray(d?.list)?d.list:[]).filter(t=>ours(String(t?.title||'')))});
    }};
    if(method==='POST'){
      let b=null; try{ b=JSON.parse(body||'null'); }catch(e){}
      if(!b || !ours(String(b.title||'')) || !Array.isArray(b.columns) || !b.columns.every(plain)) return deny('This table can\'t be created from here.');
      return {qs:'', body, check:same};
    }
  }
  return deny('This request is not allowed.');
}

// Settings that say which table a module uses: never one of the app's own tables, and an
// Appointments table must be the one made for this account (it has no account column to filter by).
export async function tableIdProblem(env, deps, row, cid){
  const fields=Object.keys(row).filter(k=>/_table(_ids?)?$/.test(k));
  if(!fields.length) return null;
  let cur;
  for(const k of fields){
    const ids=idsIn(row[k]);
    if(!ids.length) continue;
    if(cur===undefined) cur=await deps.getClient(env, cid).catch(()=>null);
    const before=new Set(idsIn(cur?.[k]));
    for(const id of ids){
      if(before.has(id)) continue;                    // unchanged
      const system=[deps.clientsTable, deps.analyticsTable, ...(k==='nocodb_leads_table'?[]:[deps.leadsTable])];
      if(!ID.test(id) || system.includes(id)) return deny('This table can\'t be used here.');
      if((k==='nocodb_leads_table' && id===deps.leadsTable) || deps.sharedTables.includes(id)) continue;
      const l=await layoutOf(env, deps, id);
      if(!l) return deny('The database is busy — please try again in a minute.', 503, 'BUSY');
      // Shared module tables keep the account on every row; without that column NocoDB would ignore
      // the account filter and answer with everything.
      if(['ta_table_ids', 'ecom_table_ids', 'email_table_ids'].includes(k) && hasCol(l, 'client_id')) continue;
      if(k==='appt_table_ids' && apptTitle(String(l.title||''), cid)) continue;
      return deny('This table can\'t be used here.');
    }
  }
  return null;
}

// 🚀 SaaS Ops: the account's own customers table, read whole (it has no account column). So it may
// not be one of the app's tables, a shared one, someone's Appointments, or one another account uses.
export const isAppTable=(deps, id)=>!ID.test(String(id||'')) || [deps.clientsTable, deps.leadsTable, deps.analyticsTable, ...deps.sharedTables].includes(String(id));
export async function customersTableProblem(env, deps, id, cid){
  if(isAppTable(deps, id)) return deny('This table can\'t be used here.');
  const other=await env.DB.prepare(`SELECT 1 AS x FROM saas_config WHERE nocodb_customers_table_id=? AND client_id!=? LIMIT 1`).bind(id, Number(cid)).first();
  if(other) return deny('This table can\'t be used here.');
  const l=await layoutOf(env, deps, id);
  if(!l) return deny('This table was not found, or the database is busy. Check the Table ID and try again.', 503, 'BUSY');
  if((l.columns||[]).some(c=>squash(c?.title)==='clientid') || /^(Appt_|ta_)/.test(String(l.title||''))) return deny('This table can\'t be used here.');
  return null;
}

// Last check on an answer: a row that isn't this account's never leaves, whatever produced it.
export async function checkRows(res, {cid, col, prove=null}){
  if(!res.ok) return res;
  const text=await res.text();
  const again=(body, status=res.status)=>{ const h=new Headers(res.headers); h.delete('content-length'); return new Response(body, {status, headers:h}); };
  let d; try{ d=JSON.parse(text); }catch(e){ return J({error:'Unexpected answer from the database', msg:'Unexpected answer from the database'}, 502); }
  const has=r=>r && typeof r==='object' && r[col]!==undefined && r[col]!==null;
  const mine=r=>has(r) && String(r[col])===String(cid);
  if(Array.isArray(d?.list)){
    if(d.list.every(mine)) return again(text);
    const unsure=prove?d.list.filter(r=>!has(r) && Number(r?.Id)>0):[];
    const ok=unsure.length?(await prove(unsure.map(r=>Number(r.Id)))).mine:new Set();
    const list=d.list.filter(r=>mine(r) || (!has(r) && ok.has(Number(r?.Id))));
    if(list.length!==d.list.length) console.error('[tenant-guard] dropped rows of another account:', d.list.length-list.length, 'client', cid);
    return again(JSON.stringify({...d, list}));
  }
  if(mine(d)) return again(text);
  if(!has(d) && prove && Number(d?.Id)>0 && (await prove([Number(d.Id)])).mine.has(Number(d.Id))) return again(text);
  return J({error:NOT_FOUND, msg:NOT_FOUND}, 404);
}

// ── Routes that take a client_id ─────────────────────────────────────────────────────────────────
// Called by an outside n8n flow (no login there): a login, or the AUTOMATION_KEY header.
const AUTOMATION=new Set(['/engine/track', '/ecom/order-link', '/ecom/order-lookup', '/leads/booking-link', '/ai/objection-reply', '/ai/order-signal', '/ai/booking-signal']);
const LOGIN=/^\/(edu|bs|attest)\/|^\/ta\/properties(\/|$)|^\/ecom\/(client|products|categories|promotions|testimonials|wa-templates)(\/|$)/;
export const routeNeedsLogin=p=>AUTOMATION.has(p) || LOGIN.test(p);

async function sameKey(a, b){
  if(!a || !b) return false;
  const h=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y]=await Promise.all([h(a), h(b)]);
  let d=0; for(let i=0; i<x.length; i++) d|=x[i]^y[i];
  return d===0;
}
// null = allowed; otherwise the refusal to send.
export async function guardRoute(request, env, url, requireSession){
  const p=url.pathname;
  if(!routeNeedsLogin(p)) return null;
  if(AUTOMATION.has(p) && await sameKey(request.headers.get('X-Automation-Key'), env.AUTOMATION_KEY)) return null;
  const s=await requireSession(request, env).catch(()=>null);
  if(!s) return J({error:'Please sign in again.', code:'LOGIN_REQUIRED'}, 401);
  const asked=url.searchParams.getAll('client_id');
  if(!['GET', 'HEAD'].includes(request.method)){
    const copy=request.clone();
    if(/multipart\/form-data|x-www-form-urlencoded/i.test(request.headers.get('Content-Type')||'')){
      const f=await copy.formData().catch(()=>null);
      if(f) asked.push(...f.getAll('client_id'));
    }else{
      const b=await copy.json().catch(()=>null);
      if(b && typeof b==='object' && b.client_id!==undefined) asked.push(b.client_id);
    }
  }
  // Missing altogether: the route itself answers "client_id required" and touches nothing.
  if(asked.some(x=>String(x)!==String(s.cid))) return J({error:'Not allowed for this account.', code:'TENANT'}, 403);
  return null;
}
