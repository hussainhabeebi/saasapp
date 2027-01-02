// 🔒 Tenant guard — one account can never read or change another account's data.
//
// The rule everywhere in this file: the account id comes from the signed login session, never from
// the request. A request may still *name* an account (old pages send client_id); naming a different
// one is refused, naming none is filled in.
//
// 1. tenantRoute / tenantBindRequest — the module routes that used to trust ?client_id= / body
//    client_id with no login at all (products, store settings, categories, promotions, …).
// 2. tenantScopeNocodb / tenantFilterResponse — the dashboard's generic /nocodb/* passthrough. Every
//    list is narrowed to the account, every row sent for saving is checked, and every row coming
//    back is checked once more before it leaves the Worker.
//
// This file only decides; worker.js supplies how to read a session, a table layout and a row's owner.

// ── 1. Module routes ─────────────────────────────────────────────────────────────────────────────
// /ecom/public/*, /forms/public/*, /appt/public/* are not here: those are the customer-facing pages.
const LOGIN_ROUTES=[
  /^\/ecom\/(client|products|categories|categories\/media|promotions|testimonials)$/,
  /^\/ecom\/wa-templates(\/|$)/,
  /^\/ecom\/shopify\/(status|orders|stock|resync)$/,
  /^\/(bs|attest|ta|edu)\//,
];
export function tenantRoute(pathname){ return LOGIN_ROUTES.some(re=>re.test(pathname)); }

// The same request with client_id set to the session's account. {request} | {status, error}.
export async function tenantBindRequest(request, cid){
  cid=String(cid);
  const url=new URL(request.url);
  const MISMATCH={status:403, error:'client_id mismatch'};
  if(url.searchParams.getAll('client_id').some(v=>v!=='' && v!==cid)) return MISMATCH;
  url.searchParams.set('client_id', cid);
  if(['GET','HEAD'].includes(request.method)) return {request:new Request(url, request)};
  const headers=new Headers(request.headers);
  headers.delete('content-length');
  if(/multipart\/form-data/i.test(headers.get('content-type')||'')){
    const form=await request.formData().catch(()=>null);
    if(!form) return {status:400, error:'The form could not be read.'};
    if(form.getAll('client_id').some(v=>String(v)!=='' && String(v)!==cid)) return MISMATCH;
    form.set('client_id', cid);
    headers.delete('content-type');   // the new body brings its own boundary
    return {request:new Request(url, {method:request.method, headers, body:form})};
  }
  const text=await request.text();
  let body={};
  if(text.trim()){ try{ body=JSON.parse(text); }catch(e){ return {status:400, error:'The request body is not valid JSON.'}; } }
  if(!isRow(body)) return {status:400, error:'The request body must be an object.'};
  if(body.client_id!==undefined && body.client_id!==null && body.client_id!=='' && String(body.client_id)!==cid) return MISMATCH;
  return {request:new Request(url, {method:request.method, headers, body:JSON.stringify({...body, client_id:cid})})};
}

// ── 2. The /nocodb/* passthrough ─────────────────────────────────────────────────────────────────
const isRow=x=>!!x && typeof x==='object' && !Array.isArray(x);
const norm=k=>String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
const refuse=(status, error, code='TENANT_SCOPE')=>({status, error, code});
const MISMATCH=()=>refuse(403, 'client_id mismatch');

const LIST_PARAMS=new Set(['where','limit','offset','sort','fields','shuffle','page']);
// Plain columns only. A Link / Lookup / Rollup / Formula column could show another table's data
// (the clients table, say) inside a table the account is allowed to read.
const COLUMN_TYPES=new Set(['SingleLineText','LongText','Number','Decimal','Currency','Percent','Date','DateTime','Checkbox','Email','PhoneNumber','URL','Rating','JSON','SingleSelect','MultiSelect']);

// Splits a NocoDB filter at its outermost level. null = brackets don't match up.
function topLevel(where){
  let depth=0, or=false;
  for(let i=0;i<where.length;i++){
    const ch=where[i];
    if(ch==='(') depth++;
    else if(ch===')'){ if(--depth<0) return null; }
    else if(depth===0 && where.slice(i, i+3).toLowerCase()==='~or') or=true;
  }
  return depth===0?{or}:null;
}
// A bracket inside a quoted value reads differently depending on who parses it, so it could hide an
// ~or from the check below. Nothing in the app sends one.
const hidesBrackets=w=>/,\s*(["'`])(?:(?!\1).)*[()]/.test(w) || (/,\s*["'`]/.test(w) && w.includes('\\'));
// The filter with the account on the outside. Filters the app already sends correctly come back
// unchanged, so saved copies and the D1 readers see exactly what they always have.
export function tenantWhere(where, column, cid){
  const own=`(${column},eq,${cid})`, w=String(where||'').trim();
  if(!w) return own;
  const top=hidesBrackets(w)?null:topLevel(w);
  if(!top) return null;
  if(w===own || (w.startsWith(own+'~and') && !top.or)) return w;
  return `${own}~and${top.or || !w.startsWith('(')?`(${w})`:w}`;
}

// Rewrites only what has to change in the query string. {qs} | refusal.
function scopeQuery(qs, column, cid, {single=false, keepFields=false}={}){
  const params=new URLSearchParams(qs), seen=new Set();
  for(const k of params.keys()){
    if(!LIST_PARAMS.has(k) || seen.has(k)) return refuse(400, `This request is not supported (${String(k).slice(0, 40)}).`);
    seen.add(k);
  }
  if(!column) return {qs};
  let changed=false;
  const parts=qs?qs.split('&').filter(Boolean):[];
  const set=(key, value)=>{ const i=parts.findIndex(p=>{ try{ return decodeURIComponent(p.split('=')[0])===key; }catch(e){ return false; } }); if(i<0) parts.push(`${key}=${value}`); else parts[i]=`${key}=${value}`; };
  if(!single){
    const where=params.get('where')||'';
    // An account other than the session's, named outright: refused, as it always was.
    for(const m of where.matchAll(/\(\s*(ClientId|client_id)\s*,\s*eq\s*,\s*([^)]*)\)/gi)) if(m[2].trim()!==String(cid)) return MISMATCH();
    const next=tenantWhere(where, column, cid);
    if(next===null) return refuse(400, 'This filter is not supported.');
    if(next!==where){ changed=true; set('where', encodeURIComponent(next)); }
  }
  // The owner column must be in the answer for tenantFilterResponse to check it. keepFields (leads):
  // a list that was already narrowed correctly is passed on untouched, because the copies kept for
  // when NocoDB is down are found by the exact request.
  const fields=params.get('fields');
  if(fields && !(keepFields && !single && !changed) && !fields.split(',').map(f=>f.trim()).includes(column)) set('fields', encodeURIComponent(fields+','+column));
  return {qs:parts.join('&')};
}

function parseRows(body){
  let parsed; try{ parsed=JSON.parse(body||''); }catch(e){ return null; }
  const rows=Array.isArray(parsed)?parsed:[parsed];
  return rows.length && rows.every(isRow)?{parsed, rows}:null;
}
// A row may carry the account's own id under any spelling of the column, never another one.
function namesOther(row, cid){ return Object.entries(row).some(([k, v])=>norm(k)==='clientid' && v!==null && v!=='' && String(v)!==String(cid)); }
// NocoDB also finds a row by `id` or its hidden record id; only `Id` is checked, so only `Id` may be sent.
function oddId(row){ return Object.keys(row).some(k=>k!=='Id' && (norm(k)==='id' || norm(k).startsWith('ncrecord'))); }

const columnOk=c=>isRow(c) && COLUMN_TYPES.has(String(c.uidt||'SingleLineText'));
const cleanColumn=c=>{ const title=String(c.title||c.column_name||'').trim(); const out={column_name:String(c.column_name||title), title, uidt:String(c.uidt||'SingleLineText')}; if(c.dtxp!==undefined && /Select$/.test(out.uidt)) out.dtxp=String(c.dtxp); return out; };
// Appointments' own tables carry the account in their name: Appt_Bookings_<account id>.
export function tenantOfTitle(title){ return String(title||'').match(/^Appt_\w+?_(\d+)$/)?.[1]||''; }

// deps: clientsTable, sharedTables (titles an account may create), resolve(tableId) →
//   {column} rows are told apart by this column | {own:true} the account's own table | {other:true} |
//   {unavailable:true}; ownsRows(tableId, column, ids) → true | false | null (could not be checked);
//   baseId() → the one NocoDB base the app uses, '' when unknown.
// Returns {qs, body, check} to go on with, or {status, error, code}.
export async function tenantScopeNocodb({path, method, qs='', body, cid, deps}){
  cid=String(cid); method=String(method).toUpperCase();
  const NOT_ALLOWED=refuse(403, 'This request is not allowed.');
  let m;

  // Table layouts
  if((m=path.match(/^api\/v2\/meta\/bases\/([A-Za-z0-9_]+)\/tables$/))){
    const base=await deps.baseId();
    if(base && base!==m[1]) return NOT_ALLOWED;
    if(method==='GET') return {qs:'', body, check:{kind:'tables', cid}};
    if(method!=='POST') return NOT_ALLOWED;
    const t=parseRows(body)?.parsed;
    if(!isRow(t) || !Array.isArray(t.columns) || !t.columns.every(columnOk)) return refuse(400, 'This table can not be created here.');
    const title=String(t.title||''), shared=deps.sharedTables.includes(title);
    if(!shared && tenantOfTitle(title)!==cid) return NOT_ALLOWED;
    const columns=t.columns.map(cleanColumn);
    if(shared && !columns.some(c=>c.title==='client_id')) return refuse(400, 'This table needs a client_id column.');
    return {qs:'', body:JSON.stringify({title, columns}), check:null};
  }
  if((m=path.match(/^api\/v2\/meta\/tables\/([A-Za-z0-9_]+)(\/(?:columns|fields))?$/))){
    const adding=!!m[2];
    if(method!==(adding?'POST':'GET')) return NOT_ALLOWED;
    if(m[1]!==deps.clientsTable){
      const t=await deps.resolve(m[1]);
      if(t.other) return refuse(404, 'Table not found');
      if(t.unavailable) return refuse(503, 'The database is not answering — please try again in a minute.');
    }
    if(!adding) return {qs:'', body, check:null};
    const c=parseRows(body)?.parsed;
    if(!isRow(c) || !columnOk(c)) return refuse(400, 'This column can not be added here.');
    const col=cleanColumn(c);
    if(!col.title) return refuse(400, 'The column needs a name.');
    if([col.title, col.column_name].some(n=>['clientid','id'].includes(norm(n)))) return NOT_ALLOWED;
    return {qs:'', body:JSON.stringify(col), check:null};
  }

  // Rows
  m=path.match(/^api\/v2\/tables\/([A-Za-z0-9_]+)\/records(?:\/(\d+))?$/);
  if(!m) return NOT_ALLOWED;
  const table=m[1], tail=m[2]||'', single=!!tail;
  if(tail && method!=='GET') return NOT_ALLOWED;

  // The clients table: the account's own row, one at a time. Never a list, a new row or a delete.
  if(table===deps.clientsTable){
    if(method==='GET' && single) return tail===cid?{qs, body, check:null}:MISMATCH();
    if(method!=='PATCH') return refuse(403, 'The clients table can not be read or changed as a whole.');
    const p=parseRows(body);
    if(!p || qs) return refuse(400, 'This save is not supported.');
    if(p.rows.length!==1 || p.rows.some(r=>String(r.Id)!==cid || oddId(r))) return MISMATCH();
    // Which tables an account's modules use is a setting on its own row: it may not point at others' data.
    const ids=tableIdsIn(p.rows[0]);
    if(ids.length){
      const current=new Set(tableIdsIn(await deps.ownRow()||{}));
      for(const id of ids) if(!current.has(id)){
        const t=await deps.resolve(id);
        if(t.other || t.reserved) return NOT_ALLOWED;
        if(t.unavailable || t.unsure) return refuse(503, 'This table could not be checked — please try again in a minute.');
      }
    }
    const taken=await deps.claims(p.rows[0]);
    if(taken) return refuse(taken.status||403, taken.error, 'IN_USE');
    return {qs, body:JSON.stringify(p.rows[0]), check:null};
  }

  const t=await deps.resolve(table);
  if(t.other) return refuse(404, 'Record not found');
  if(t.unavailable) return refuse(503, 'The database is not answering — please try again in a minute.');
  const column=t.own?null:t.column;

  if(method==='GET'){
    const q=scopeQuery(qs, column, cid, {single, keepFields:t.keepFields});
    return q.status?q:{qs:q.qs, body, check:column?{kind:single?'row':'rows', column, cid, table}:null};
  }
  if(!['POST','PATCH','DELETE'].includes(method)) return NOT_ALLOWED;
  // Its layout couldn't be read, so it isn't certain the row would be stored as the account's.
  if(t.unsure && method==='POST') return refuse(503, 'The database is not answering — please try again in a minute.');
  if(qs) return refuse(400, 'This save is not supported.');
  const p=parseRows(body);
  if(!p) return refuse(400, 'The request body is not valid.');
  if(p.rows.some(oddId)) return refuse(400, 'Rows are saved by Id.');
  if(!column) return {qs, body:JSON.stringify(p.parsed), check:null};
  if(p.rows.some(r=>namesOther(r, cid))) return MISMATCH();
  if(method==='POST'){
    const own=p.rows.map(r=>({...r, [column]:r[column]===undefined||r[column]===null||r[column]===''?cid:r[column]}));
    return {qs, body:JSON.stringify(Array.isArray(p.parsed)?own:own[0]), check:null};
  }
  const ids=[...new Set(p.rows.map(r=>Number(r.Id)))];
  if(ids.some(id=>!Number.isSafeInteger(id) || id<=0)) return refuse(400, 'Rows are saved by Id.');
  const owns=await deps.ownsRows(table, column, ids);
  if(owns===null) return refuse(503, 'The database is not answering — please try again in a minute.');
  return owns?{qs, body:JSON.stringify(p.parsed), check:null}:refuse(404, 'Record not found');
}

// Table ids inside a client row's *_table_ids settings.
export function tableIdsIn(row){
  const out=[];
  for(const [k, v] of Object.entries(row||{})){
    if(!/_table_ids$/.test(k) || !v) continue;
    let o=v; if(typeof v==='string'){ try{ o=JSON.parse(v); }catch(e){ continue; } }
    if(o && typeof o==='object') for(const id of Object.values(o)) if(id) out.push(String(id));   // ["x"] is used as "x" too
  }
  return out;
}

// Settings that decide whose messages and logins a row receives. Saving one that belongs to another
// account would route that account's customers here. Returns null, or {error, account?}; `account`
// (a Chatwoot account two Leadvyne accounts may really share) is for the caller to prove.
const str=v=>String(v??'').trim();
export const tenantHost=u=>{ try{ return new URL(/^https?:/i.test(str(u))?str(u):'https://'+str(u)).hostname.toLowerCase(); }catch(e){ return ''; } };
const credRows=r=>{ try{ const l=JSON.parse(r?.meta_channel_credentials||'[]'); return Array.isArray(l)?l.filter(isRow):[]; }catch(e){ return []; } };
const userIds=v=>{ let o=v; if(typeof v==='string'){ try{ o=JSON.parse(v||'{}'); }catch(e){ return ['?']; } } return Object.values(o||{}).map(str).filter(Boolean); };
export const CLAIM_FIELDS=['chatwoot_base','chatwoot_account_id','chatwoot_inbox_id','chatwoot_user_id','team_chatwoot_users','wa_phone_id','meta_channel_credentials','engine_webhook_secret','authentik_email'];
export function tenantClaims(before, patch, others){
  const after={...before, ...patch};
  const NO={error:'This is already used by another Leadvyne account. Please contact support.'};
  // Who may be signed in to Chatwoot is set by the server when it makes the login, never by a save.
  const known=new Set([str(before.chatwoot_user_id), ...userIds(before.team_chatwoot_users)]);
  if([str(after.chatwoot_user_id), ...userIds(after.team_chatwoot_users)].some(id=>id && !known.has(id))) return {error:'Chatwoot logins are added from User Management.'};
  const host=tenantHost(after.chatwoot_base), moved=host!==tenantHost(before.chatwoot_base);
  const phones=r=>[str(r.wa_phone_id), ...credRows(r).map(x=>str(x.wa_phone_id))].filter(Boolean);
  const inboxes=r=>[str(r.chatwoot_inbox_id), ...credRows(r).map(x=>str(x.inbox_id))].filter(Boolean);
  const fresh=(list)=>{ const had=new Set(list(before)); return new Set(list(after).filter(v=>!had.has(v))); };
  const newPhones=fresh(phones), newInboxes=moved?new Set(inboxes(after)):fresh(inboxes);
  const newAccount=str(after.chatwoot_account_id) && (moved || str(after.chatwoot_account_id)!==str(before.chatwoot_account_id))?str(after.chatwoot_account_id):'';
  const changed=k=>str(after[k]) && str(after[k]).toLowerCase()!==str(before[k]).toLowerCase()?str(after[k]).toLowerCase():'';
  const secret=changed('engine_webhook_secret'), owner=changed('authentik_email');
  let account=null;
  for(const o of others){
    if(!o?.Id || str(o.Id)===str(before.Id) || o.active==='No') continue;
    if((secret && str(o.engine_webhook_secret).toLowerCase()===secret) || (owner && str(o.authentik_email).toLowerCase()===owner)) return NO;
    if(phones(o).some(p=>newPhones.has(p))) return NO;
    if(!host || tenantHost(o.chatwoot_base)!==host) continue;
    if(inboxes(o).some(i=>newInboxes.has(i))) return NO;
    if(newAccount && str(o.chatwoot_account_id)===newAccount) account={base:str(o.chatwoot_base), id:newAccount, token:str(after.chatwoot_token)};
  }
  return account?{...NO, account}:null;
}

// The last check, on the answer itself: rows that are not the account's are taken out, whatever the
// filter did. `onLeak(n)` hears about it. verify(id): is this single row the account's? — asked only
// when the answer doesn't carry the owner column.
export async function tenantFilterResponse(res, check, {onLeak=()=>{}, verify=async()=>false, lenient=false}={}){
  if(!check || !res.ok) return res;
  const text=await res.text();
  const again=body=>{ const headers=new Headers(res.headers); headers.delete('content-length'); return new Response(body, {status:res.status, headers}); };
  let d; try{ d=JSON.parse(text); }catch(e){ return again(text); }
  const no=error=>new Response(JSON.stringify({error, msg:error, code:'TENANT_SCOPE'}), {status:404, headers:{'Content-Type':'application/json'}});
  if(check.kind==='tables'){
    if(!Array.isArray(d?.list)) return again(text);
    return again(JSON.stringify({...d, list:d.list.filter(t=>{ const o=tenantOfTitle(t?.title); return !o || o===check.cid; })}));
  }
  const owner=r=>r?.[check.column]===undefined||r[check.column]===null||r[check.column]===''?'':String(r[check.column]);
  if(check.kind==='row'){
    const o=owner(d);
    if(o===check.cid || (!o && await verify(Number(d?.Id)))) return again(text);
    onLeak(1);
    return no('Record not found');
  }
  if(!Array.isArray(d?.list)) return again(text);
  const keep=d.list.filter(r=>{ const o=owner(r); return o===check.cid || (!o && lenient); });
  if(keep.length===d.list.length) return again(text);
  onLeak(d.list.length-keep.length);
  return again(JSON.stringify({...d, list:keep}));
}
