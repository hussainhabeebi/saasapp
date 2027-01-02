// 🔒 One account can never read or change another's data (tenant-guard.js and its hooks in worker.js).
// Two accounts, 7 and 8, on a stubbed NocoDB. `naive` makes that NocoDB ignore every filter, to show
// the answer is checked again before it leaves. D1 in memory.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { _resetFastEcom } from './ecom-d1.js';
import { nccResetCaches } from './nc-read-copy.js';
import { cmPut, cmGet, _resetClientsMirror } from './clients-d1.js';
import { tenantRoute, tenantWhere, tenantClaims } from './tenant-guard.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');this.db.exec('CREATE TABLE rate_limit_counters (rl_key TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL)');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const CLIENTS='mxl33bg4wi70fqj', LEADS='mvg6rcw0ia5qqrx', ANALYTICS='m2in19v8n7phitr', PRODUCTS='mjlc2vi6iqbp87c', CAMPAIGNS='md3ghcfigac4yqs';
const realFetch=globalThis.fetch;
let env, nc, cols, titles, naive, writes, down;
async function session(cid, {exp=3600, key:k='k'}={}){
  const body=btoa(JSON.stringify({cid:String(cid), email:`boss${cid}@x.com`, exp:Math.floor(Date.now()/1000)+exp}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode(k), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
// Filters as NocoDB reads them: ~and / ~or, brackets, eq / neq / gt / in / like.
function matches(where, row){
  if(!where) return true;
  let i=0;
  const expr=()=>{ let v=term(); while(where.startsWith('~', i)){ const and=where.startsWith('~and', i); i+=and?4:3; const r=term(); v=and?(v&&r):(v||r); } return v; };
  const term=()=>{ i++; if(where[i]==='('){ const v=expr(); i++; return v; } const end=where.indexOf(')', i), [f, op, ...rest]=where.slice(i, end).split(','); i=end+1; const val=rest.join(','), x=String(row[f]??'');
    return op==='eq'?x===val:op==='neq'?x!==val:op==='gt'?Number(x)>Number(val):op==='in'?rest.includes(x):op==='like'?x.includes(val.replace(/%/g,'')):false; };
  return expr();
}
function nocodb(url, init){
  const u=new URL(url), method=init.method||'GET', body=init.body?JSON.parse(init.body):null;
  const meta=u.pathname.match(/^\/api\/v2\/meta\/tables\/(\w+)(\/columns)?$/);
  if(meta){ if(method==='POST') writes.push({path:u.pathname, body}); return Response.json({id:meta[1], base_id:'base1', title:titles[meta[1]]||meta[1], columns:(cols[meta[1]]||[]).map(title=>({title}))}); }
  if(u.pathname==='/api/v2/meta/bases/base1/tables'){ if(method==='POST'){ writes.push({path:u.pathname, body}); return Response.json({id:'tnew'}); } return Response.json({list:Object.entries(titles).map(([id, title])=>({id, title}))}); }
  const m=u.pathname.match(/^\/api\/v2\/tables\/(\w+)\/records(?:\/(\d+))?$/);
  if(!m) return Response.json({msg:'reached '+u.pathname});
  const rows=nc[m[1]]||(nc[m[1]]=[]);
  if(method==='GET'){
    if(m[2]){ const r=rows.find(x=>x.Id===Number(m[2])); return r?Response.json(r):Response.json({msg:'Record not found'}, {status:404}); }
    const list=rows.filter(r=>naive||matches(u.searchParams.get('where')||'', r));
    return Response.json({list, pageInfo:{totalRows:list.length, isLastPage:true}});
  }
  writes.push({path:u.pathname, method, body});
  for(const b of [].concat(body)){
    const at=rows.findIndex(x=>x.Id===Number(b.Id));
    if(method==='POST') rows.push({...b, Id:b.Id||1000+rows.length});
    else if(at<0) return Response.json({msg:'Record not found'}, {status:404});
    else if(method==='PATCH') Object.assign(rows[at], b);
    else rows.splice(at, 1);
  }
  return Response.json(Array.isArray(body)?body.map(b=>({Id:b.Id||1000})):{Id:body.Id||1000});
}
const account=(Id, more={})=>({Id, client_name:'Shop '+Id, authentik_email:`boss${Id}@x.com`, active:'Yes', ecom_enabled:'Yes', client_slug:'shop-'+Id, wa_token:'secret-'+Id, wa_phone_id:'PH'+Id,
  engine_webhook_secret:'hook-secret-number-'+Id, chatwoot_base:'https://cw.test', chatwoot_account_id:String(Id), chatwoot_inbox_id:'1'+Id, chatwoot_user_id:'5'+Id, ...more});
beforeEach(async()=>{
  _resetFastEcom(); _resetNcHealth(); nccResetCaches(); _resetClientsMirror(); naive=false; down=false; writes=[];
  nc={
    [CLIENTS]:[account(7, {appt_table_ids:JSON.stringify({bookings:'tb7'})}), account(8)],
    [LEADS]:[{Id:1, ClientId:'7', Name:'Asha', Phone:'1'}, {Id:2, ClientId:'8', Name:'Rival lead', Phone:'2'}],
    [PRODUCTS]:[{Id:11, client_id:'7', name:'Blue shirt', sku:'B1', price:10, stock:3, status:'active', cost_price:4}, {Id:12, client_id:'8', name:'Rival shoe', sku:'R1', price:20, status:'active'}, {Id:13, client_id:'7', name:'Hidden', sku:'H1', status:'inactive'}],
    [CAMPAIGNS]:[{Id:21, client_id:'7', name:'Mine'}, {Id:22, client_id:'8', name:'Theirs'}],
    [ANALYTICS]:[{Id:31, ClientId:'7', ClientName:'Shop 7'}, {Id:32, ClientId:'8', ClientName:'Shop 8'}, {Id:33, ClientId:'8', ClientName:'Shop 8'}],
    tb7:[{Id:41, customer_name:'My booking'}], tb8:[{Id:42, customer_name:'Their booking'}], tother:[{Id:51, secret:'x'}],
  };
  cols={tb7:['customer_name'], tb8:['customer_name'], tother:['secret'], [LEADS]:['ClientId','Name','Phone']};
  titles={tb7:'Appt_Bookings_7', tb8:'Appt_Bookings_8', tpack:'ta_packages'};
  env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
  globalThis.fetch=async(url, init={})=>{
    url=String(url);
    if(url.startsWith('https://nc.test')) return down?new Response('down', {status:503}):nocodb(url, init);
    return Response.json({}, {status:404});
  };
  for(const c of nc[CLIENTS]) await cmPut(env, {...c});
  for(const f of ['0012_ecom_categories','0065_edu_d1_tables']) env.DB.db.exec(readFileSync(new URL(`./migrations/${f}.sql`, import.meta.url), 'utf8'));
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

async function call(path, {method='GET', body, cid=7, token, login=true, form}={}){
  const headers={...(form?{}:{'Content-Type':'application/json'}), ...(login?{Authorization:'Bearer '+(token||await session(cid))}:{})};
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers, body:form||(body===undefined?undefined:JSON.stringify(body))}), env, {waitUntil(){}});
  const text=await r.text(); let data=null; try{ data=JSON.parse(text); }catch(e){}
  return {status:r.status, data, text};
}
const T=(t, rest='')=>`/nocodb/api/v2/tables/${t}/records${rest}`;
const q=w=>'?where='+encodeURIComponent(w);
const names=r=>(r.data?.list||[]).map(x=>x.Name||x.name||x.customer_name);

describe('the clients table', ()=>{
  test('the whole table, a filter, a count and a new or deleted row are all refused', async()=>{
    for(const rest of ['', '?limit=1000', q('(Id,eq,7)'), q('(Id,gt,0)'), '/count']) { const r=await call(T(CLIENTS, rest)); assert.equal(r.status, 403, rest); assert.ok(!r.text.includes('secret-')); }
    assert.equal((await call(T(CLIENTS), {method:'POST', body:{client_name:'x'}})).status, 403);
    assert.equal((await call(T(CLIENTS), {method:'DELETE', body:{Id:7}})).status, 403);
    assert.equal(writes.length, 0);
  });
  test('the account\'s own row: read and saved as before; another\'s: neither', async()=>{
    assert.equal((await call(T(CLIENTS, '/7'))).data.client_name, 'Shop 7');
    assert.equal((await call(T(CLIENTS, '/8'))).status, 403);
    assert.equal((await call(T(CLIENTS), {method:'PATCH', body:{Id:7, client_name:'New name'}})).status, 200);
    assert.equal((await cmGet(env, 7)).client_name, 'New name');
    for(const body of [{Id:8, client_name:'hijack'}, [{Id:7, client_name:'a'}, {Id:8, client_name:'hijack'}], {Id:7, id:8, client_name:'hijack'}, {client_name:'hijack'}]) assert.equal((await call(T(CLIENTS), {method:'PATCH', body})).status, 403);
    assert.equal((await cmGet(env, 8)).client_name, 'Shop 8');
  });
  test('sending the row inside a list does not get around the plan check', async()=>{
    const one=await call(T(CLIENTS), {method:'PATCH', body:{Id:7, plan_tier:'enterprise'}});
    const list=await call(T(CLIENTS), {method:'PATCH', body:[{Id:7, plan_tier:'enterprise'}]});
    assert.notEqual(one.status, 200);
    assert.equal(list.status, one.status);
  });
  test('a setting can not point at another account\'s table, number, inbox, login or webhook', async()=>{
    const save=body=>call(T(CLIENTS), {method:'PATCH', body:{Id:7, ...body}});
    for(const body of [{appt_table_ids:JSON.stringify({bookings:'tb8'})}, {ecom_table_ids:JSON.stringify({products:CLIENTS})}, {ta_table_ids:JSON.stringify({packages:LEADS})}, {ecom_table_ids:JSON.stringify({products:[CLIENTS]})}, {appt_table_ids:JSON.stringify({bookings:'tother'})},
      {wa_phone_id:'PH8'}, {chatwoot_inbox_id:'18'}, {chatwoot_user_id:'58'}, {team_chatwoot_users:JSON.stringify({'a@x.com':58})}, {engine_webhook_secret:'hook-secret-number-8'}, {authentik_email:'BOSS8@x.com'},
      {chatwoot_account_id:'8', chatwoot_token:'not-theirs'}, {chatwoot_base:'http://cw.test:443/', chatwoot_account_id:'8'}]) assert.equal((await save(body)).status, 403, JSON.stringify(body));
    down=true; assert.equal((await save({appt_table_ids:JSON.stringify({bookings:'tunknown'})})).status, 503, 'a table that can not be checked waits'); down=false; _resetNcHealth();
    assert.equal((await save({wa_phone_id:'PH7', chatwoot_base:'https://cw.test', chatwoot_account_id:'7', chatwoot_inbox_id:'17'})).status, 200, 'saving the same again is fine');
    assert.equal((await save({wa_phone_id:'PH-new', appt_table_ids:JSON.stringify({bookings:'tb7'})})).status, 200, 'and so is a new number of its own');
  });
  test('two accounts that already share a Chatwoot account keep it; a working login for it may join', ()=>{
    const a=account(7, {chatwoot_account_id:'8'}), b=account(8);
    assert.equal(tenantClaims(a, {chatwoot_account_id:'8', client_name:'x'}, [a, b]), null);
    assert.deepEqual(tenantClaims(account(7), {chatwoot_account_id:'8', chatwoot_token:'t'}, [b]).account, {base:'https://cw.test', id:'8', token:'t'});
    assert.equal(tenantClaims(account(7), {chatwoot_base:'https://own.test', chatwoot_account_id:'8'}, [b]), null, 'the same number on another server is someone else');
  });
});

describe('rows (leads, products, campaigns, analytics)', ()=>{
  test('a list without a filter, or with one that tries to widen it, gives only the account\'s rows', async()=>{
    for(const w of ['', '(ClientId,eq,7)', '(Id,gt,0)', '(ClientId,eq,7)~or(Id,gt,0)', '(ClientId,eq,7)~and(Id,gt,0)~or(Id,gt,0)', '(ClientId,neq,7)~or(ClientId,eq,7)', '(ClientId,in,7,8)'])
      assert.deepEqual(names(await call(T(LEADS, w?q(w):''))), ['Asha'], w||'no filter');
    assert.deepEqual(names(await call(T(PRODUCTS))), ['Blue shirt', 'Hidden']);
    assert.deepEqual(names(await call(T(CAMPAIGNS, q('(Id,gt,0)')))), ['Mine']);
    assert.deepEqual((await call(T(ANALYTICS, '?limit=2000'))).data.list.map(x=>x.ClientName), ['Shop 7']);
  });
  test('naming another account is refused; a filter that can be read two ways or an unknown option too', async()=>{
    assert.equal((await call(T(LEADS, q('(ClientId,eq,8)')))).status, 403);
    assert.equal((await call(T(LEADS, q('(ClientId,eq,7)~or(ClientId,eq,8)')))).status, 403);
    assert.equal((await call(T(PRODUCTS, q('(client_id,eq,8)')))).status, 403);
    for(const w of ['(ClientId,eq,7)~and(Name,eq,"(")~or(Id,gt,0)~and(Name,neq,")")', '(ClientId,eq,7))~or((Id,gt,0)', '(ClientId,eq,7']) assert.equal((await call(T(LEADS, q(w)))).status, 400, w);
    for(const rest of ['?filterArrJson=[]', '?viewId=v1', '?where=(ClientId,eq,7)&where=(Id,gt,0)', '?nested[x][limit]=5']) assert.equal((await call(T(LEADS, rest))).status, 400, rest);
  });
  test('even a database that ignores the filter can not leak: the answer is checked too', async()=>{
    naive=true;
    assert.deepEqual(names(await call(T(LEADS, q('(ClientId,eq,7)')))), ['Asha']);
    assert.deepEqual(names(await call(T(PRODUCTS, '?fields=Id,name'))), ['Blue shirt', 'Hidden']);
  });
  test('one row by number: the account\'s own only', async()=>{
    assert.equal((await call(T(LEADS, '/1'))).data.Name, 'Asha');
    assert.equal((await call(T(LEADS, '/1?fields=Id,Name'))).status, 200);
    for(const p of [T(LEADS, '/2'), T(LEADS, '/2?fields=Id,Name'), T(PRODUCTS, '/12'), T(CAMPAIGNS, '/22')]){ const r=await call(p); assert.equal(r.status, 404, p); assert.ok(!/Rival|Theirs/.test(r.text)); }
  });
  test('edit and delete: own rows yes, another\'s never, mixed lists not at all', async()=>{
    assert.equal((await call(T(LEADS), {method:'PATCH', body:{Id:1, Name:'Asha M'}})).status, 200);
    assert.equal((await call(T(PRODUCTS), {method:'PATCH', body:[{Id:11, price:12}]})).status, 200);
    writes=[];
    for(const [t, mine, theirs] of [[LEADS, 1, 2], [PRODUCTS, 11, 12], [CAMPAIGNS, 21, 22]]) for(const method of ['PATCH', 'DELETE']) for(const body of [{Id:theirs, name:'x'}, [{Id:mine, name:'x'}, {Id:theirs, name:'x'}]])
      assert.equal((await call(T(t), {method, body})).status, 404, `${t} ${method}`);
    assert.equal((await call(T(LEADS), {method:'PATCH', body:{Id:1, ClientId:'8'}})).status, 403, 'a row can not be given away');
    assert.equal((await call(T(LEADS), {method:'PATCH', body:{Id:1, id:2, Name:'x'}})).status, 400);
    assert.equal((await call(T(LEADS), {method:'DELETE', body:{Id:'2)~or(Id,gt,0'}})).status, 400);
    assert.deepEqual(writes, []);
    assert.equal((await call(T(CAMPAIGNS), {method:'DELETE', body:{Id:21}})).status, 200);
  });
  test('a new row always belongs to the session\'s account', async()=>{
    assert.equal((await call(T(LEADS), {method:'POST', body:{Name:'New', Phone:'9'}})).status, 200);
    const kept=[...nc[LEADS], ...env.DB.db.prepare('SELECT client_id AS ClientId, data_json FROM leads_d1').all().map(r=>({...JSON.parse(r.data_json), ClientId:r.ClientId}))].filter(r=>r.Name==='New');
    assert.ok(kept.length && kept.every(r=>String(r.ClientId)==='7'));
    assert.equal((await call(T(LEADS), {method:'POST', body:[{Name:'a', ClientId:7}, {Name:'b', ClientId:8}]})).status, 403);
    assert.equal((await call(T(PRODUCTS), {method:'POST', body:{name:'x', 'Client Id':'8'}})).status, 403);
  });
  test('database not answering: a change is held back, never let through unchecked', async()=>{
    down=true;
    assert.equal((await call(T(PRODUCTS), {method:'PATCH', body:{Id:12, name:'x'}})).status, 503);
  });
});

describe('tables and everything else behind /nocodb/', ()=>{
  test('appointments tables: the account\'s own work, another\'s don\'t exist, unknown ones are closed', async()=>{
    assert.deepEqual(names(await call(T('tb7', '?limit=500&sort=-created_at'))), ['My booking']);
    assert.equal((await call(T('tb7'), {method:'PATCH', body:{Id:41, customer_name:'Edited'}})).status, 200);
    assert.equal((await call(T('tb7'), {method:'POST', body:{customer_name:'New'}})).status, 200);
    for(const t of ['tb8', 'tother']){ assert.equal((await call(T(t))).status, 404); assert.equal((await call(T(t), {method:'PATCH', body:{Id:42, customer_name:'x'}})).status, 404); assert.equal((await call(`/nocodb/api/v2/meta/tables/${t}`)).status, 404); }
  });
  test('table list hides other accounts\' tables; creating: known tables only', async()=>{
    assert.deepEqual((await call('/nocodb/api/v2/meta/bases/base1/tables')).data.list.map(t=>t.id), ['tb7', 'tpack']);
    const make=(title, columns=[{title:'client_id', uidt:'SingleLineText'}])=>call('/nocodb/api/v2/meta/bases/base1/tables', {method:'POST', body:{title, columns}});
    assert.equal((await make('ta_visas')).status, 200);
    assert.equal((await make('Appt_Services_7', [{title:'name', uidt:'SingleLineText'}])).status, 200);
    assert.equal((await make('Appt_Services_8')).status, 403);
    assert.equal((await make('anything')).status, 403);
    assert.equal((await make('ta_cars', [{title:'name', uidt:'SingleLineText'}])).status, 400);
    assert.equal((await call('/nocodb/api/v2/meta/bases/base2/tables')).status, 403);
  });
  test('columns: plain ones yes; links to other tables, formulas and the owner column no', async()=>{
    const add=body=>call(`/nocodb/api/v2/meta/tables/${LEADS}/columns`, {method:'POST', body});
    assert.equal((await add({column_name:'VisitDate', title:'VisitDate', uidt:'Date'})).status, 200);
    for(const uidt of ['Links', 'LinkToAnotherRecord', 'Lookup', 'Rollup', 'Formula']) assert.equal((await add({title:'x', uidt})).status, 400, uidt);
    assert.equal((await add({title:'client_id'})).status, 403);
    assert.equal((await add({title:'ok', column_name:'ClientId'})).status, 403);
  });
  test('no other NocoDB address can be reached, with any method', async()=>{
    for(const p of ['api/v1/db/data/noco/p/Clients', 'api/v1/auth/user/me', 'api/v2/meta/bases', 'api/v2/meta/bases/base1/users', `api/v2/tables/${CLIENTS}/links/x/records/7`, `api/v3/data/base1/${CLIENTS}/records`, 'api/v2/meta/tables/'+CLIENTS+'/share', `api/v2/tables/${LEADS}/../${CLIENTS}/records`, `api/v2/tables/${LEADS}%2F..%2F${CLIENTS}/records`])
      assert.equal((await call('/nocodb/'+p)).status, 403, p);
    assert.equal((await call('/nocodb/api/v2/meta/tables/'+LEADS, {method:'DELETE'})).status, 403);
    assert.equal((await call('/nocodb/api/v2/meta/tables/'+LEADS, {method:'PATCH', body:{title:'x'}})).status, 403);
  });
  test('no login, an expired one and a forged one are refused', async()=>{
    for(const o of [{login:false}, {token:await session(7, {exp:-10})}, {token:await session(7, {key:'guess'})}]) assert.equal((await call(T(LEADS), o)).status, 401);
  });
});

describe('what the dashboard and the phone app really ask for', ()=>{
  test('requests the app already sends correctly are passed on exactly as they are', ()=>{
    for(const w of ['(ClientId,eq,7)', '(ClientId,eq,7)~and(Stage,neq,lost)', "(ClientId,eq,7)~and(Name,like,%O'Brien%)"]) assert.equal(tenantWhere(w, 'ClientId', 7), w);
  });
  test('dashboard: leads, one lead, its edit, layout, settings', async()=>{
    assert.deepEqual(names(await call(T(LEADS, '?where=(ClientId,eq,7)&sort=-Date&limit=2000'))), ['Asha']);
    assert.deepEqual(names(await call(T(LEADS, q('(ClientId,eq,7)~and(Phone,eq,1)')+'&limit=1'))), ['Asha']);
    assert.equal((await call(`/nocodb/api/v2/meta/tables/${LEADS}`)).status, 200);
    assert.equal((await call(`/nocodb/api/v2/meta/tables/${CLIENTS}`)).data.base_id, 'base1');
  });
  test('dashboard: the benchmark card gets two numbers, no other account\'s rows or names', async()=>{
    const r=await call('/analytics/benchmark');
    assert.deepEqual(r.data, {my_leads:1, avg_leads:2});
    assert.equal((await call('/analytics/benchmark', {login:false})).status, 401);
  });
  test('phone app: its short leads list and order phones', async()=>{
    const r=await call(T(LEADS, '?where=(ClientId,eq,7)&sort=-Date&limit=2000&fields=Id,Name,Phone'));
    assert.deepEqual(names(r), ['Asha']);
    assert.notEqual((await call('/ecom/order-phones?client_id=7')).status, 401);
  });
});

const ROUTES=[['/ecom/client', 'GET PATCH'], ['/ecom/products', 'POST PATCH DELETE'], ['/ecom/categories', 'GET POST PATCH DELETE'], ['/ecom/categories/media', 'POST DELETE'], ['/ecom/promotions', 'GET POST PATCH DELETE'],
  ['/ecom/testimonials', 'GET POST PATCH DELETE'], ['/ecom/wa-templates', 'GET'], ['/ecom/wa-templates/create-preset', 'POST'], ['/ecom/wa-templates/create-from-library', 'POST'], ['/ecom/shopify/status', 'GET'], ['/ecom/shopify/stock', 'POST'], ['/ecom/shopify/resync', 'POST'],
  ['/bs/client', 'GET PATCH'], ['/bs/categories', 'GET POST PATCH DELETE'], ['/bs/services', 'GET POST PATCH DELETE'], ['/attest/services', 'GET POST PATCH DELETE'], ['/ta/properties', 'GET POST PATCH DELETE'], ['/ta/properties/reorder', 'POST'], ['/ta/properties/folder-photos', 'GET'],
  ['/edu/client', 'GET PATCH'], ['/edu/courses', 'GET POST PATCH DELETE'], ['/edu/enrollments', 'GET POST PATCH DELETE'], ['/edu/students', 'GET POST'], ['/edu/enroll', 'POST'], ['/edu/admissions', 'GET PATCH'], ['/edu/admissions/detail', 'GET'], ['/edu/categories', 'GET POST PATCH DELETE'], ['/edu/categories/media', 'POST DELETE'], ['/edu/promotions', 'GET POST PATCH DELETE'], ['/edu/stories', 'GET POST PATCH DELETE']];
describe('store, services, travel and education routes', ()=>{
  test('every one needs a login, and refuses another account\'s number', async()=>{
    for(const [path, methods] of ROUTES) for(const method of methods.split(' ')){
      const get=method==='GET', url=path+(get?'?client_id=8':''), body=get?undefined:{client_id:'8', Id:12, name:'x'};
      assert.equal((await call(url, {method, body, login:false})).status, 401, `${method} ${path} without a login`);
      assert.equal((await call(url, {method, body})).status, 403, `${method} ${path} for another account`);
    }
    assert.deepEqual(writes, []);
  });
  test('the account comes from the login: in the address, the body, or not named at all', async()=>{
    assert.equal((await call('/ecom/products?client_id=8', {method:'POST', body:{client_id:'7', name:'x', sku:'x'}})).status, 403);
    assert.equal((await call('/ecom/products?client_id=7&client_id=8')).status, 403);
    assert.deepEqual(names(await call('/ecom/products')), ['Blue shirt']);
    assert.equal((await call('/ecom/products', {method:'POST', body:{name:'Cap', sku:'C1', price:5}})).status, 200);
    assert.equal(String(nc[PRODUCTS].at(-1).client_id), '7');
  });
  test('with a login the store screens work as before', async()=>{
    assert.deepEqual(names(await call('/ecom/products?client_id=7&include_inactive=true')), ['Blue shirt', 'Hidden']);
    assert.equal((await call('/ecom/products', {method:'PATCH', body:{client_id:'7', Id:11, price:15}})).status, 200);
    assert.equal(nc[PRODUCTS][0].price, 15);
    assert.notEqual((await call('/ecom/products', {method:'PATCH', body:{client_id:'7', Id:12, price:1}})).status, 200, 'another account\'s product number');
    assert.equal(nc[PRODUCTS][1].price, 20);
    assert.equal((await call('/ecom/client?client_id=7')).status, 200);
    assert.equal((await call('/ecom/client', {method:'PATCH', body:{client_id:'7', review_link:'https://g.page/x'}})).status, 200);
    assert.equal((await cmGet(env, 7)).review_link, 'https://g.page/x');
    for(const [p, b] of [['/ecom/categories', {name:'Shirts'}], ['/bs/services', {name:'Wash'}], ['/attest/services', {name:'Degree', document_type:'Degree'}], ['/ta/properties', {name:'Resort'}], ['/edu/courses', {name:'Maths'}]]){
      const r=await call(p, {method:'POST', body:{client_id:'7', ...b}}); assert.equal(r.status, 200, p+' '+r.text);
      assert.ok((await call(p+'?client_id=7')).text.includes(b.name), p);
      assert.ok(!(await call(p+'?client_id=8', {cid:8})).text.includes(b.name), p+' seen by another account');
    }
  });
  test('a photo upload (form) is checked the same way', async()=>{
    const form=cid=>{ const f=new FormData(); f.set('client_id', cid); f.set('category_id', '1'); f.set('slot', 'image_url_1'); f.set('file', new File(['x'], 'a.png', {type:'image/png'})); return f; };
    assert.equal((await call('/ecom/categories/media', {method:'POST', form:form('8')})).status, 403);
    assert.equal((await call('/ecom/categories/media', {method:'POST', form:form('7'), login:false})).status, 401);
    assert.ok(![401, 403].includes((await call('/ecom/categories/media', {method:'POST', form:form('7')})).status), 'the form arrives whole');
  });
  test('the store\'s tables can not be set to another account\'s', async()=>{
    assert.notEqual((await call('/ecom/client', {method:'PATCH', body:{client_id:'7', ecom_table_ids:JSON.stringify({products:CLIENTS})}})).status, 200);
  });
});

describe('customers and automations, without a login', ()=>{
  test('public store pages still read products, by store name or number', async()=>{
    for(const p of ['/ecom/public/products?client_id=7', '/ecom/public/products?slug=shop-7']){ const r=await call(p, {login:false}); assert.equal(r.status, 200, p); assert.deepEqual(names(r).includes('Blue shirt'), true, p); assert.ok(!r.text.includes('cost_price')); }
    assert.equal((await call('/ecom/public/client?client_id=7', {login:false})).status, 200);
    assert.equal((await call('/ecom/public/stores', {login:false})).status, 200);
  });
  test('GET /ecom/products without a login (automations): what the store page shows, nothing more', async()=>{
    const r=await call('/ecom/products?client_id=7&include_inactive=true', {login:false});
    assert.equal(r.status, 200);
    assert.deepEqual(names(r), ['Blue shirt']);
    assert.ok(!('cost_price' in r.data.list[0]) && !('client_id' in r.data.list[0]));
    assert.equal((await call('/ecom/products?client_id='+encodeURIComponent('7)~or(Id,gt,0'), {login:false})).status, 400);
    assert.equal((await call('/ecom/products?client_id=7', {token:'bad.token'})).status, 401, 'a wrong login is not treated as no login');
  });
  test('chatbot, public chat, bookings, forms, webhooks and login pages are not behind this check', async()=>{
    for(const p of ['/engine/webhook/x', '/public/chat/config', '/public/chat/message', '/appt/public/book', '/hc/book', '/forms/public/x', '/ecom/public/order', '/ecom/shopify/webhook', '/ecom/category-media/x.png', '/signup', '/session/password', '/mcp', '/oauth/token', '/ecom/order-link', '/ecom/order-lookup']) assert.equal(tenantRoute(p), false, p);
    const hook=await call('/engine/webhook/hook-secret-number-7', {method:'POST', login:false, body:{event:'message_created', message_type:'outgoing', content:'hi'}});
    assert.ok(hook.status<400, `chatbot webhook ${hook.status} ${hook.text}`);
  });
});
