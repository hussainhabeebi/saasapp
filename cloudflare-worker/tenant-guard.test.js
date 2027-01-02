// 🔒 Two accounts (7 and 8): neither can see or change the other's data through any dashboard
// route, and nothing that takes a client_id works without a login. Runs the real Worker against the
// staging NocoDB stand-in (staging-nocodb-d1.js), which really applies filters.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { _resetNcHealth } from './worker.js';
import { ncEmuHandle, ncEmuSetColumns } from './staging-nocodb-d1.js';
import { _resetClientsMirror } from './clients-d1.js';
import { _resetFastEcom } from './ecom-d1.js';
import { nccResetCaches } from './nc-read-copy.js';
import { whereParts, scopeQuery, checkRows, routeNeedsLogin } from './tenant-guard.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){return Promise.all(s.map(x=>x.run()));} }

const CLIENTS='mxl33bg4wi70fqj', LEADS='mvg6rcw0ia5qqrx', ANALYTICS='m2in19v8n7phitr', PRODUCTS='mjlc2vi6iqbp87c';
const realFetch=globalThis.fetch;
let env, nc, down;
async function session(cid){
  const body=btoa(JSON.stringify({cid:String(cid), email:`boss${cid}@x.com`, exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
const db=(path, method='GET', body)=>ncEmuHandle(nc, new Request('https://nocodb.staging.invalid/'+path, {method, headers:{'Content-Type':'application/json'}, body:body===undefined?undefined:JSON.stringify(body)}));
const row=async(t, id)=>{ const r=await db(`api/v2/tables/${t}/records/${id}`); return r.ok?r.json():null; };
const col=(...t)=>t.map(title=>({title, uidt:'SingleLineText'}));
async function call(path, {method='GET', body, cid=7, headers={}, raw}={}){
  const r=await worker.fetch(new Request('https://w.test'+path, {method, headers:{...(raw?{}:{'Content-Type':'application/json'}), ...(cid?{Authorization:'Bearer '+await session(cid)}:{}), ...headers},
    body:raw||(body===undefined?undefined:JSON.stringify(body))}), env, {waitUntil(){}});
  const text=await r.text(); let data=null; try{ data=JSON.parse(text); }catch(e){}
  return {status:r.status, text, data};
}
const nocodb=(path, o)=>call('/nocodb/'+path, o);
const rec=t=>`api/v2/tables/${t}/records`;

beforeEach(async()=>{
  _resetNcHealth(); _resetClientsMirror(); _resetFastEcom(); nccResetCaches(); down=false;
  nc=new D1(); env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nocodb.staging.invalid', NOCODB_TOKEN:'nc'};
  await ncEmuSetColumns(nc, LEADS, {title:'Leads', columns:col('ClientId','Name','Phone','Notes')});
  await ncEmuSetColumns(nc, ANALYTICS, {title:'Analytics', columns:col('ClientId','ClientName')});
  await ncEmuSetColumns(nc, PRODUCTS, {title:'Products', columns:col('client_id','name')});
  await ncEmuSetColumns(nc, 'tpk', {title:'ta_packages', columns:col('client_id','name')});
  await ncEmuSetColumns(nc, 'tother', {title:'SomethingElse', columns:col('name')});
  for(const c of [7,8]){
    await ncEmuSetColumns(nc, 'appt'+c, {title:`Appt_Bookings_${c}`, columns:col('Name')});
    await db(rec(CLIENTS), 'POST', {Id:c, client_name:'Client '+c, authentik_email:`boss${c}@x.com`, active:'Yes', chatwoot_token:'SECRET'+c,
      ta_table_ids:JSON.stringify({packages:'tpk'}), appt_table_ids:JSON.stringify({bookings:'appt'+c})});
    await db(rec(LEADS), 'POST', {Id:c*10, ClientId:String(c), Name:'Lead of '+c, Phone:'9'+c});
    await db(rec('tpk'), 'POST', {Id:c*10, client_id:String(c), name:'Package of '+c});
    await db(rec('appt'+c), 'POST', {Id:1, Name:'Patient of '+c});
    await db(rec(ANALYTICS), 'POST', {Id:c, ClientId:String(c), ClientName:'Client '+c});
  }
  globalThis.fetch=async(input, init)=>{
    const q=new Request(input, init);
    if(!q.url.startsWith('https://nocodb.staging.invalid')) return Response.json({}, {status:404});
    return down?new Response('down', {status:503}):ncEmuHandle(nc, q);
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; _resetNcHealth(); });

test('the set-up is real: each row is there', async()=>{
  assert.equal((await row(LEADS, 80)).Name, 'Lead of 8');
  assert.equal((await row(CLIENTS, 8)).chatwoot_token, 'SECRET8');
});

test('Clients table: your own row only — no list, no other row, no create or delete', async()=>{
  const own=await nocodb(`${rec(CLIENTS)}/7`);
  assert.equal(own.status, 200); assert.equal(own.data.Id, 7);
  for(const p of [rec(CLIENTS), `${rec(CLIENTS)}?limit=1000`, `${rec(CLIENTS)}?where=(Id,eq,7)`, `${rec(CLIENTS)}/8`, `api/v2/tables/${CLIENTS}/records/count`, `api/v2/tables/${CLIENTS}/links/x/records/8`]){
    const r=await nocodb(p);
    assert.equal(r.status, 403, p); assert.ok(!r.text.includes('SECRET'), p);
  }
  for(const [method, body] of [['DELETE',{Id:8}], ['DELETE',{Id:7}], ['POST',{client_name:'x'}], ['PATCH',{Id:8, notes:'x'}], ['PATCH',[{Id:7, notes:'a'},{Id:8, notes:'x'}]], ['PATCH',{Id:7, id:8, notes:'x'}], ['PUT',{Id:8}]])
    assert.equal((await nocodb(rec(CLIENTS), {method, body})).status, 403, method+JSON.stringify(body));
  assert.equal((await row(CLIENTS, 8)).notes, undefined);
});

test('Clients table: your own settings still save, and a list around the row skips no check', async()=>{
  assert.equal((await nocodb(rec(CLIENTS), {method:'PATCH', body:{Id:7, review_link:'https://g.page/a'}})).status, 200);
  const one=await nocodb(rec(CLIENTS), {method:'PATCH', body:{Id:7, plan_tier:'enterprise'}});
  const listed=await nocodb(rec(CLIENTS), {method:'PATCH', body:[{Id:7, plan_tier:'enterprise'}]});
  assert.equal(listed.status, one.status);
  assert.notEqual(one.status, 200, 'plan fields are never the browser\'s to set');
});

test('which table a module uses can\'t be pointed at other accounts\' data', async()=>{
  const set=(k, v)=>nocodb(rec(CLIENTS), {method:'PATCH', body:{Id:7, [k]:typeof v==='string'?v:JSON.stringify(v)}});
  assert.equal((await set('appt_table_ids', {bookings:'appt8'})).status, 403);
  assert.equal((await set('appt_table_ids', {bookings:CLIENTS})).status, 403);
  assert.equal((await set('ta_table_ids', {packages:CLIENTS})).status, 403);
  assert.equal((await set('ta_table_ids', {packages:'tother'})).status, 403, 'a table without an account column');
  assert.equal((await set('ta_table_ids', {packages:'tpk'})).status, 200);
});

test('Leads: lists and single rows only ever hold your own, whatever the filter', async()=>{
  const wheres=['', '?limit=1000', '?where=', '?where=(Id,gt,0)', '?where=(ClientId,eq,7)~or(Id,gt,0)', '?where=(Id,gt,0)~or(ClientId,eq,7)', '?where=(ClientId,neq,7)', '?where=((ClientId,eq,7)~or(Id,gt,0))',
    '?where=(Name,like,Lead)&fields=Name', '?viewId=abc', '?where=%28ClientId%2Ceq%2C7%29%7Eor%28Id%2Cgt%2C0%29', '?filterArrJson=%5B%5D'];
  for(const w of wheres){
    const r=await nocodb(rec(LEADS)+w);
    assert.ok(!r.text.includes('Lead of 8'), w);
    if(w!=='?where=(ClientId,neq,7)') assert.deepEqual(r.data.list.map(x=>x.Name), ['Lead of 7'], w);
  }
  for(const w of ['(ClientId,eq,8)', '(clientid,eq,8)', '(Id,gt,0)~or(ClientId,eq,8)', '( ClientId , eq , 8)']) assert.equal((await nocodb(`${rec(LEADS)}?where=${encodeURIComponent(w)}`)).status, 403, w);
  for(const q of ['where=(Id,gt,0))~or((Id,gt,0)', 'where=(Id,eq,1)&where=(Id,gt,0)']) assert.equal((await nocodb(`${rec(LEADS)}?${q}`)).status, 400, q);
  assert.equal((await nocodb(`${rec(LEADS)}/70`)).data.Name, 'Lead of 7');
  assert.equal((await nocodb(`${rec(LEADS)}/80`)).status, 404);
  assert.equal((await nocodb(`${rec(LEADS)}/80?fields=Name`)).status, 404);
});

test('Leads: change, delete and add — only your own', async()=>{
  for(const [method, body] of [['PATCH',{Id:80, Name:'x'}], ['PATCH',[{Id:70, Name:'x'},{Id:80, Name:'x'}]], ['DELETE',{Id:80}], ['DELETE',[{Id:70},{Id:80}]]])
    assert.equal((await nocodb(rec(LEADS), {method, body})).status, 404, method);
  assert.equal((await nocodb(rec(LEADS), {method:'PATCH', body:{Id:70, ClientId:'8'}})).status, 403, 'moving a lead to another account');
  assert.equal((await nocodb(rec(LEADS), {method:'PATCH', body:{Id:70, clientid:'8'}})).status, 403);
  assert.equal((await nocodb(rec(LEADS), {method:'PATCH', body:{id:80, Name:'x'}})).status, 403);
  assert.equal((await nocodb(rec(LEADS), {method:'PATCH', body:{Name:'x'}})).status, 400);
  assert.equal((await nocodb(rec(LEADS), {method:'POST', body:{ClientId:'8', Name:'planted'}})).status, 403);
  assert.deepEqual([(await row(LEADS, 70)).Name, (await row(LEADS, 80)).Name], ['Lead of 7', 'Lead of 8']);
  assert.equal((await nocodb(rec(LEADS), {method:'PATCH', body:{Id:70, Name:'Renamed'}})).status, 200);
  assert.equal((await row(LEADS, 70)).Name, 'Renamed');
  assert.equal((await nocodb(rec(LEADS), {method:'DELETE', body:{Id:70}})).status, 200);
  assert.equal(await row(LEADS, 70), null);
});

test('module tables: same rules; a new row is always stamped with your account', async()=>{
  assert.deepEqual((await nocodb(rec('tpk'))).data.list.map(x=>x.name), ['Package of 7']);
  assert.equal((await nocodb(`${rec('tpk')}/80`)).status, 404);
  assert.equal((await nocodb(rec('tpk'), {method:'PATCH', body:{Id:80, name:'x'}})).status, 404);
  assert.equal((await nocodb(rec('tpk'), {method:'DELETE', body:{Id:80}})).status, 404);
  const made=await nocodb(rec('tpk'), {method:'POST', body:{name:'New'}});
  assert.equal(made.status, 200);
  assert.equal((await row('tpk', made.data.Id)).client_id, '7');
  assert.equal((await nocodb(rec('tother'), {method:'POST', body:{name:'x'}})).status, 403, 'not a module table');
});

test('appointment tables: your own works, another account\'s doesn\'t', async()=>{
  assert.equal((await nocodb(rec('appt7'))).data.list[0].Name, 'Patient of 7');
  assert.equal((await nocodb(rec('appt7'), {method:'PATCH', body:{Id:1, Name:'Seen'}})).status, 200);
  assert.ok(!(await nocodb(rec('appt8'))).text.includes('Patient'));
  assert.ok(!(await nocodb(`${rec('appt8')}/1`)).text.includes('Patient'));
  assert.equal((await nocodb(rec('appt8'), {method:'PATCH', body:{Id:1, Name:'x'}})).status, 403);
  assert.equal((await nocodb(rec('appt8'), {method:'DELETE', body:{Id:1}})).status, 403);
});

test('structure requests: only what the app needs', async()=>{
  assert.equal((await nocodb('api/v2/meta/tables/tpk')).status, 200);
  const add=(t, b)=>nocodb(`api/v2/meta/tables/${t}/columns`, {method:'POST', body:b});
  assert.equal((await add('tpk', {title:'extra', uidt:'SingleLineText'})).status, 200);
  for(const b of [{title:'l', uidt:'LinkToAnotherRecord'}, {title:'f', uidt:'Formula'}, {title:'Client_Id', uidt:'SingleLineText'}]) assert.equal((await add('tpk', b)).status, 400);
  const tables=await nocodb('api/v2/meta/bases/b1/tables');
  assert.ok(!tables.text.includes('Appt_Bookings_8') && !tables.text.includes('SomethingElse'));
  assert.equal((await nocodb('api/v2/meta/bases/b1/tables', {method:'POST', body:{title:'Appt_Bookings_8', columns:[]}})).status, 403);
  for(const [p, method] of [['api/v2/meta/tables/tpk','DELETE'], ['api/v2/meta/tables/tpk','PATCH'], ['api/v2/meta/bases','GET'], ['api/v1/db/data/noco/x/y','GET'], ['api/v2/tables/tpk/records/../../../meta/bases','GET'], ['api/v2/tables/tpk%2Frecords','GET'], ['api/v2/storage/upload','POST']])
    assert.equal((await nocodb(p, {method, body:method==='GET'?undefined:{}})).status, 403, p);
});

test('database not answering: a change that can\'t be proven yours is refused, not let through', async()=>{
  await nocodb(`${rec(CLIENTS)}/7`);
  down=true;
  assert.equal((await nocodb(rec(LEADS), {method:'PATCH', body:{Id:80, Name:'x'}})).status, 503);
});

test('benchmark: two numbers, no other account\'s name or rows', async()=>{
  assert.deepEqual((await call('/analytics/benchmark')).data, {mine:1, average:1});
  assert.equal((await call('/analytics/benchmark', {cid:null})).status, 401);
  assert.ok(!(await nocodb(rec(ANALYTICS))).text.includes('Client 8'));
});

const ROUTES=[['/ecom/client','PATCH'],['/ecom/products','POST'],['/ecom/products','PATCH'],['/ecom/products','DELETE'],['/ecom/categories','POST'],['/ecom/categories/media','POST'],['/ecom/promotions','POST'],['/ecom/testimonials','POST'],
  ['/ecom/wa-templates/create-preset','POST'],['/edu/client','PATCH'],['/edu/courses','POST'],['/edu/enrollments','DELETE'],['/bs/client','PATCH'],['/bs/services','POST'],['/attest/services','POST'],['/ta/properties','POST'],['/ta/properties/reorder','POST'],
  ['/engine/track','POST'],['/ecom/order-link','POST'],['/ecom/order-lookup','POST'],['/leads/booking-link','POST'],['/ai/objection-reply','POST'],['/ai/order-signal','POST'],['/ai/booking-signal','POST']];
test('routes that take a client_id: no login → 401; another account\'s client_id → 403', async()=>{
  for(const [p, method] of ROUTES){
    assert.equal((await call(p, {method, cid:null, body:{client_id:'7', Id:1}})).status, 401, `${method} ${p}`);
    assert.equal((await call(p, {method, cid:8, body:{client_id:'7', Id:1}})).status, 403, `${method} ${p}`);
    assert.equal((await call(`${p}?client_id=7`, {method, cid:8, body:{client_id:'8', Id:1}})).status, 403, `${method} ${p} query`);
  }
  for(const p of ['/ecom/client','/ecom/products','/ecom/categories','/edu/client','/edu/students','/edu/admissions','/bs/client','/attest/services','/ta/properties']){
    assert.equal((await call(`${p}?client_id=7`, {cid:null})).status, 401, p);
    assert.equal((await call(`${p}?client_id=7`, {cid:8})).status, 403, p);
    assert.equal((await call(`${p}?client_id=8&client_id=7`, {cid:8})).status, 403, p);
  }
  const f=new FormData(); f.set('client_id', '7');
  assert.equal((await call('/ecom/categories/media', {method:'POST', cid:8, raw:f})).status, 403, 'upload form');
});

test('signed in to the account, the store routes still work', async()=>{
  const r=await call('/ecom/products?client_id=7');
  assert.equal(r.status, 200);
  const made=await call('/ecom/products', {method:'POST', body:{client_id:'7', name:'Shirt', price:10}});
  assert.equal(made.status, 200, made.text);
});

test('n8n routes: the automation key works in place of a login, only on those routes, and only when set', async()=>{
  const k={'X-Automation-Key':'auto-1'}, body={client_id:'7'};
  assert.equal((await call('/engine/track', {method:'POST', cid:null, body, headers:k})).status, 401, 'no key set on the Worker');
  assert.equal((await call('/engine/track', {method:'POST', cid:null, body, headers:{'X-Automation-Key':''}})).status, 401);
  env.AUTOMATION_KEY='auto-1';
  assert.equal((await call('/engine/track', {method:'POST', cid:null, body, headers:k})).status, 400, 'reaches the route ("phone required")');
  assert.equal((await call('/engine/track', {method:'POST', cid:null, body, headers:{'X-Automation-Key':'auto-2'}})).status, 401);
  assert.equal((await call('/ecom/client', {method:'PATCH', cid:null, body, headers:k})).status, 401);
});

test('public pages and login stay open', async()=>{
  for(const p of ['/ecom/public/products', '/appt/public/x', '/hc/book/x', '/signup', '/session/exchange', '/mcp']) assert.equal(routeNeedsLogin(p), false, p);
  assert.notEqual((await call('/ecom/public/catalog?client_id=7', {cid:null})).data?.code, 'LOGIN_REQUIRED');
});

test('filter and answer checks on their own', async()=>{
  assert.equal(whereParts('(a,eq,1))'), null);
  assert.equal(scopeQuery('where=(ClientId,eq,7)&sort=-Id&limit=25', 'ClientId', '7').qs, 'where=(ClientId,eq,7)&sort=-Id&limit=25', 'the usual request is left as it is');
  assert.equal(scopeQuery('where=(ClientId,eq,7)~and(Id,in,1,2)', 'ClientId', '7').qs, 'where=(ClientId,eq,7)~and(Id,in,1,2)');
  const r=await checkRows(Response.json({list:[{Id:1, ClientId:'7'},{Id:2, ClientId:'8'},{Id:3}]}), {cid:'7', col:'ClientId'});
  assert.deepEqual((await r.json()).list.map(x=>x.Id), [1]);
});
