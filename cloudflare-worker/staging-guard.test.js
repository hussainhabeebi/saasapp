// Staging (worker-staging-entry.js and its staging-*.js files). Production never loads them.
//   guard     NocoDB is answered from the staging D1, the real NocoDB / WhatsApp / Chatwoot / email
//             and the shared Authentik's admin API are refused, nothing runs until configured
//   emulator  NocoDB's v2 API on D1 (staging-nocodb-d1.js)
//   sanitize  a client's copied settings lose secrets, outside-account links and real phones
//   entry     the real staging Worker end to end: copy a client in, demo customers, sign in, work
import {test, describe, before} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync, readFileSync} from 'node:fs';
import {stagingConfig, stagingDecide, stagingWrapFetch} from './staging-guard.js';
import {ncEmuHandle, ncParseWhere, ncEmuSetColumns, STAGING_NOCODB_ORIGIN} from './staging-nocodb-d1.js';
import {stagingSanitize, stagingSanitizeClient, fakePhone} from './staging-sanitize.js';

class St{ constructor(db, sql, args=[]){ this.db=db; this.sql=sql; this.args=args; }
  bind(...a){ return new St(this.db, this.sql, a.map(v=>v===undefined?null:v)); }
  async run(){ const r=this.db.prepare(this.sql).run(...this.args); return {success:true, meta:{last_row_id:Number(r.lastInsertRowid), changes:Number(r.changes)}}; }
  async first(){ return this.db.prepare(this.sql).get(...this.args)||null; }
  async all(){ return {results:this.db.prepare(this.sql).all(...this.args)}; } }
class D1{ constructor(){ this.db=new DatabaseSync(':memory:'); } prepare(s){ return new St(this.db, s); } async batch(s){ const o=[]; for(const x of s) o.push(await x.run()); return o; } }
const ENV={STAGING:'true', NOCODB_BASE:STAGING_NOCODB_ORIGIN, AUTHENTIK_BASE:'https://secure.leadvyne.com', CHATWOOT_INSTANCE_BASE:'https://app.aiingo.com'};

describe('guard', ()=>{
  test('valid settings need STAGING, the D1 binding and the made-up NocoDB address', ()=>{
    assert.equal(stagingConfig({...ENV, DB:new D1()}).ok, true);
    assert.equal(stagingConfig({...ENV, DB:new D1(), STAGING:''}).ok, false);
    assert.equal(stagingConfig({...ENV}).ok, false, 'no D1');
    assert.equal(stagingConfig({...ENV, DB:new D1(), NOCODB_BASE:'https://whizz.aiingo.com'}).ok, false, 'the real NocoDB is refused');
    assert.equal(stagingConfig({...ENV, DB:new D1(), NOCODB_BASE:''}).ok, false);
  });
  test('allow / block lists; the real NocoDB server can never be allowed', ()=>{
    const c=stagingConfig({...ENV, DB:new D1(), STAGING_BLOCK_HOSTS:'api.example.com', STAGING_ALLOW_HOSTS:'graph.facebook.com, whizz.aiingo.com'});
    assert.ok(c.block.has('api.example.com'));
    assert.ok(c.allow.has('graph.facebook.com')&&!c.block.has('graph.facebook.com'));
    assert.ok(c.block.has('whizz.aiingo.com')&&!c.allow.has('whizz.aiingo.com'));
  });
  test('what happens to each kind of request', ()=>{
    const c=stagingConfig({...ENV, DB:new D1()});
    const a=url=>stagingDecide(url, c).action;
    assert.equal(a(`${STAGING_NOCODB_ORIGIN}/api/v2/tables/mxl33bg4wi70fqj/records`), 'emulate');
    assert.equal(a('https://whizz.aiingo.com/api/v2/tables/mxl33bg4wi70fqj/records'), 'block');
    assert.equal(a('https://other-nocodb.example/api/v2/tables/x/records'), 'block', 'NocoDB on any other server');
    assert.equal(a('https://graph.facebook.com/v21.0/123/messages'), 'block');
    assert.equal(a('https://app.aiingo.com/api/v1/accounts/1/conversations'), 'block');
    assert.equal(a('https://api.resend.com/emails'), 'block');
    assert.equal(a('https://secure.leadvyne.com/application/o/token/'), 'pass', 'sign-in works');
    assert.equal(a('https://secure.leadvyne.com/api/v3/core/users/12/'), 'block', 'Authentik admin API');
    assert.equal(a('https://api.anthropic.com/v1/messages'), 'pass');
    // Not configured: the made-up address is refused too.
    assert.equal(stagingDecide(`${STAGING_NOCODB_ORIGIN}/api/v2/tables/x/records`, stagingConfig({...ENV})).action, 'block');
  });
  test('wrapped fetch: emulates, blocks with 403, passes the rest, lets Inbox Pro through', async()=>{
    const seen=[];
    const real=async u=>{ seen.push(String(u?.url||u)); return new Response('{}'); };
    let cfg=null;
    const f=stagingWrapFetch(real, ()=>cfg, {internal:u=>String(u).startsWith('https://inbox.internal/'), emulate:async r=>new Response(JSON.stringify({emulated:r.url}))});
    assert.equal((await f(`${STAGING_NOCODB_ORIGIN}/api/v2/tables/x/records`)).status, 403, 'before any env: refused');
    cfg=stagingConfig({...ENV, DB:new D1()});
    assert.match((await (await f(`${STAGING_NOCODB_ORIGIN}/api/v2/tables/x/records?limit=1`)).json()).emulated, /limit=1/);
    const b=await f('https://graph.facebook.com/v21.0/1/messages', {method:'POST'});
    assert.equal(b.status, 403); assert.equal(b.headers.get('X-Staging-Blocked'), '1');
    await f('https://api.anthropic.com/v1/messages'); await f('https://inbox.internal/x');
    assert.deepEqual(seen, ['https://api.anthropic.com/v1/messages', 'https://inbox.internal/x']);
  });
});

describe('NocoDB on D1', ()=>{
  const db=new D1();
  const T='mvg6rcw0ia5qqrx';
  const call=async(method, path, body)=>{
    const r=await ncEmuHandle(db, new Request(`${STAGING_NOCODB_ORIGIN}/${path}`, {method, headers:{'Content-Type':'application/json'}, body:body===undefined?undefined:JSON.stringify(body)}));
    return {status:r.status, data:await r.json()};
  };
  before(async()=>{
    await call('POST', `api/v2/tables/${T}/records`, [
      {ClientId:9, Name:'Arjun Nair', Phone:'915550000001', Stage:'new', Date:'2026-12-01T10:00:00Z', Total:10},
      {ClientId:9, Name:'Meera Menon', Phone:'915550000002', Stage:'confirmed', Date:'2026-12-10 09:00:00+00:00', Total:25},
      {ClientId:9, Name:'Rahul', Phone:'', Stage:'new', Date:'2026-12-20T10:00:00Z', Total:5},
      {ClientId:7, Name:'Other client', Stage:'new', Total:99},
    ]);
  });
  test('create, read one, update one and many, delete, 404', async()=>{
    const c=await call('POST', `api/v2/tables/${T}/records`, {ClientId:9, Name:'Temp'});
    assert.deepEqual(c.data, {Id:5});
    assert.equal((await call('GET', `api/v2/tables/${T}/records/5`)).data.Name, 'Temp');
    assert.ok((await call('GET', `api/v2/tables/${T}/records/5`)).data.CreatedAt);
    assert.deepEqual((await call('PATCH', `api/v2/tables/${T}/records`, {Id:5, Stage:'lost'})).data, {Id:5});
    assert.deepEqual((await call('PATCH', `api/v2/tables/${T}/records`, [{Id:5, Name:'Temp 2'}])).data, [{Id:5}]);
    const one=(await call('GET', `api/v2/tables/${T}/records/5`)).data;
    assert.equal(one.Stage, 'lost'); assert.equal(one.Name, 'Temp 2'); assert.equal(one.ClientId, 9, 'a patch keeps the other fields');
    assert.equal((await call('PATCH', `api/v2/tables/${T}/records`, {Id:404, Stage:'x'})).status, 404);
    assert.deepEqual((await call('DELETE', `api/v2/tables/${T}/records`, {Id:5})).data, {Id:5});
    assert.equal((await call('GET', `api/v2/tables/${T}/records/5`)).status, 404);
    assert.equal((await call('POST', `api/v2/tables/${T}/records`, {Id:1, Name:'dup'})).status, 400, 'an Id that exists');
    assert.deepEqual((await call('POST', `api/v2/tables/${T}/records`, {Id:10000000, Name:'own id'})).data, {Id:10000000}, 'an Id given by the caller');
    await call('DELETE', `api/v2/tables/${T}/records`, [{Id:10000000}]);
  });
  test('where, sort, fields, limit / offset, count', async()=>{
    const list=async q=>(await call('GET', `api/v2/tables/${T}/records?${q}`)).data;
    assert.deepEqual((await list('where=(ClientId,eq,9)&sort=-Id&fields=Name')).list.map(r=>r.Name), ['Rahul', 'Meera Menon', 'Arjun Nair']);
    assert.deepEqual(Object.keys((await list('where=(ClientId,eq,9)&fields=Name')).list[0]).sort(), ['Id', 'Name']);
    assert.equal((await list('where=(ClientId,eq,9)~and(Stage,eq,NEW)')).list.length, 2, 'eq ignores case');
    assert.equal((await list('where=(ClientId,eq,9)~and(Stage,neq,new)')).list.length, 1);
    assert.equal((await list('where=(Name,like,%menon%)')).list[0].Name, 'Meera Menon');
    assert.equal((await list('where=(Name,like,arjun)')).list.length, 1, 'like without % matches inside');
    assert.equal((await list('where=(Total,gt,9)~and(ClientId,eq,9)')).list.length, 2, 'numbers');
    assert.equal((await list('where=(Date,gte,exactDate,2026-12-10)')).list.length, 2, 'dates, either format');
    assert.equal((await list('where=(Stage,in,confirmed,lost)')).list.length, 1);
    assert.equal((await list('where=(ClientId,eq,9)~and(Phone,blank)')).list.length, 1);
    assert.equal((await list('where=(ClientId,eq,9)~and(Phone,notblank)')).list.length, 2);
    assert.equal((await list('where=(Phone,is,null)')).list.length, 2, 'is null: no value or empty');
    assert.equal((await list('where=(ClientId,eq,7)~or(Stage,eq,confirmed)')).list.length, 2);
    assert.equal((await list('where=(ClientId,eq,9)~and((Stage,eq,confirmed)~or(Total,lt,6))')).list.length, 2, 'nested');
    assert.equal((await list('where=(ClientId,eq,9)~and~not(Stage,eq,new)')).list.length, 1, '~not');
    const p=await list('where=(ClientId,eq,9)&sort=Id&limit=2&offset=0');
    assert.equal(p.list.length, 2); assert.equal(p.pageInfo.isLastPage, false); assert.equal(p.pageInfo.totalRows, 3);
    const p2=await list('where=(ClientId,eq,9)&sort=Id&limit=2&offset=2');
    assert.equal(p2.list.length, 1); assert.equal(p2.pageInfo.isLastPage, true);
    assert.deepEqual((await call('GET', `api/v2/tables/${T}/records/count?where=(ClientId,eq,9)`)).data, {count:3});
    assert.equal((await call('GET', `api/v2/tables/${T}/records?where=(Name,weird,x)`)).status, 400, 'an unknown operator is an error, not "everything"');
  });
  test('where parser on its own', ()=>{
    assert.equal(ncParseWhere('')({}), true);
    assert.equal(ncParseWhere('(a,eq,1)~or(b,eq,2)~and(c,eq,3)')({a:1}), true, '~and binds tighter');
    assert.equal(ncParseWhere('(a,eq,1)~or(b,eq,2)~and(c,eq,3)')({b:2}), false);
    assert.equal(ncParseWhere('(Name,eq,Smith, John)')({Name:'Smith, John'}), true, 'a value with a comma');
  });
  test('table info: copied structure, fields any row has, added fields, base table list', async()=>{
    await ncEmuSetColumns(db, T, {title:'Leads', base_id:'stg_base', columns:[{title:'Name', uidt:'SingleLineText'}, {title:'TravelStatus', uidt:'SingleLineText'}, {title:'Total2', uidt:'Formula'}]});
    const m=(await call('GET', `api/v2/meta/tables/${T}`)).data;
    const titles=m.columns.map(c=>c.title);
    for(const t of ['Id', 'CreatedAt', 'UpdatedAt', 'Name', 'TravelStatus', 'ClientId', 'Phone']) assert.ok(titles.includes(t), t);
    assert.ok(!titles.includes('Total2'), 'formula columns are not copied');
    assert.equal(m.columns.find(c=>c.title==='Id').uidt, 'ID');
    assert.ok(m.columns.find(c=>c.title==='CreatedAt').system);
    const f=await call('POST', `api/v2/meta/tables/${T}/fields`, {title:'SharedWith', uidt:'LongText'});
    assert.equal(f.status, 200);
    assert.ok((await call('GET', `api/v2/meta/tables/${T}/fields`)).data.list.some(c=>c.title==='SharedWith'));
    assert.equal((await call('POST', `api/v2/meta/tables/${T}/columns`, {title:'SharedWith'})).status, 400, 'a duplicate');
    assert.ok((await call('GET', 'api/v2/meta/bases/any/tables')).data.list.some(t=>t.id===T));
    assert.equal((await call('GET', 'api/v2/something/else')).status, 404);
  });
});

describe('sanitize', ()=>{
  test('a client copy: secrets removed, outside links cleared, phones faked, sign-in emails kept', ()=>{
    const {row, report}=stagingSanitizeClient({Id:9, client_name:'KMC', authentik_email:'owner@kmc.test', team_emails:'a@kmc.test,b@kmc.test', custom_dashboard:'kmc', ta_enabled:'Yes',
      wa_phone_number_id:'109876543210', chatwoot_account_id:4, chatwoot_inbox_id:12, meta_page_id:'555', ai_api_key:'AIzaSyABCDEFGH12345678', stripe_customer_id:'cus_123', webhook_url:'https://x.test/h',
      support_phone:'9847012345', owner_mobile:919847012346, notes:'Ring +91 98470 12347 after 5',
      flow_json:JSON.stringify({travelStages:[{key:'new'}], n8n:{url:'https://n8n.test'}, sheet_id:'abc', welcome:'Hi! Call 9847012348', token:'t'}),
      opaque:'a8F3kd9Qm2Lx7Pz1Rt5Vb6Nc4Yw0Je8Hs', link:'https://x.test/cal?token=abc'});
    assert.equal(row.authentik_email, 'owner@kmc.test'); assert.equal(row.team_emails, 'a@kmc.test,b@kmc.test');
    assert.equal(row.custom_dashboard, 'kmc'); assert.equal(row.ta_enabled, 'Yes');
    for(const k of ['ai_api_key', 'stripe_customer_id', 'webhook_url', 'opaque', 'link']) assert.ok(!(k in row), k);
    assert.equal(row.wa_phone_number_id, ''); assert.equal(row.chatwoot_account_id, null); assert.equal(row.chatwoot_inbox_id, null); assert.equal(row.meta_page_id, '');
    assert.match(row.support_phone, /^91555\d{7}$/); assert.match(String(row.owner_mobile), /^91555\d{7}$/);
    assert.match(row.notes, /^Ring \+91555\d{7} after 5$/);
    const f=JSON.parse(row.flow_json);
    assert.deepEqual(f.travelStages, [{key:'new'}]);
    assert.ok(!('token' in f)); assert.deepEqual(f.n8n, {}); assert.equal(f.sheet_id, '');
    assert.match(f.welcome, /Call 91555\d{7}$/);
    assert.ok(report.length>=12);
    assert.ok(!JSON.stringify(row).match(/98470|1098765|AIza|cus_123/), 'nothing real is left');
  });
  test('cleaning twice changes nothing more; a fake number is stable', ()=>{
    const once=stagingSanitizeClient({Id:1, phone:'9847012345', text:'call 9847012345'}).row;
    const r=[]; const twice=stagingSanitize(once, r);
    assert.deepEqual(twice, once); assert.equal(r.length, 0);
    assert.equal(fakePhone('9847012345'), fakePhone('9847012345'));
  });
});

describe('staging Worker end to end', ()=>{
  // The network as staging sees it: anything that reaches this is a request that left the Worker.
  const left=[];
  let worker;
  before(async()=>{
    globalThis.fetch=async(url, init={})=>{
      url=String(url?.url||url);
      if(url==='https://auth.test/application/o/userinfo/'){ const h=init.headers||{}; return new Response(JSON.stringify({email:String(h.Authorization||h.get?.('Authorization')).slice(7)})); }
      left.push(`${init.method||'GET'} ${url.split('?')[0]}`);
      return new Response('{}', {status:404});
    };
    worker=(await import('./worker-staging-entry.js')).default;
  });
  const newDb=()=>{ const d=new D1(); for(const f of readdirSync(new URL('./migrations/', import.meta.url)).filter(f=>f.endsWith('.sql')).sort()) d.db.exec(readFileSync(new URL(`./migrations/${f}`, import.meta.url), 'utf8')); return d; };
  const ctx={waitUntil(p){ p?.catch?.(()=>{}); }, passThroughOnException(){}};
  const req=async(env, method, path, body, headers={})=>{
    const r=await worker.fetch(new Request(`https://staging.test${path}`, {method, headers:{'Content-Type':'application/json', ...headers}, body:body?JSON.stringify(body):undefined}), env, ctx);
    return {status:r.status, headers:r.headers, data:await r.json().catch(()=>null)};
  };

  test('not configured (real NocoDB address): 503 for everything, nothing sent', async()=>{
    const env={DB:new D1(), STAGING:'true', NOCODB_BASE:'https://whizz.aiingo.com'};
    const r=await req(env, 'GET', '/session/me');
    assert.equal(r.status, 503); assert.match(r.data.reason, /nocodb\.staging\.invalid/);
    assert.equal(left.length, 0);
  });

  test('copy a client in, add demo customers, staff sign in and work: nothing leaves the Worker', async()=>{
    const env={DB:newDb(), STAGING:'true', NOCODB_BASE:STAGING_NOCODB_ORIGIN, NOCODB_TOKEN:'staging-d1', SESSION_SIGNING_KEY:'s', AUTHENTIK_BASE:'https://auth.test', STAGING_ADMIN_KEY:'k'};
    const K={'X-Staging-Key':'k'};
    assert.equal((await req(env, 'POST', '/staging/import', {client:{Id:9}})).status, 401, 'no key');
    assert.equal((await req(env, 'POST', '/staging/import', {client:{Id:9}}, {'X-Staging-Key':'nope'})).status, 401, 'wrong key');
    const st=await req(env, 'GET', '/staging/status');
    assert.equal(st.data.staging, true); assert.equal(st.headers.get('X-Staging'), '1'); assert.equal(st.data.tables, undefined, 'no detail without the key');
    const imp=await req(env, 'POST', '/staging/import', {
      client:{Id:9, client_name:'Kerala Mountaineering Club', authentik_email:'owner@kmc.test', team_emails:'staff@kmc.test', industry:'travel', ta_enabled:'Yes', custom_dashboard:'kmc',
        whatsapp_token:'EAAGabcdefghijklmnop', wa_phone_number_id:'1098765', flow_json:JSON.stringify({travelStages:[{key:'new'}, {key:'confirmed'}]})},
      d1:{kmc_trips:[{id:1, client_id:9, name:'Hampta Pass', status:'active'}], kmc_departures:[{id:1, client_id:9, trip_id:1, code:'HP-01', status:'Open for booking', capacity:20}],
        kmc_passengers:[{id:1, client_id:9, booking_no:'REAL-1', departure_id:1, name:'A real person'}]}}, K);
    assert.equal(imp.status, 200, JSON.stringify(imp.data));
    assert.deepEqual(imp.data.d1, {kmc_trips:1, kmc_departures:1}, 'passengers are never imported');
    assert.ok(imp.data.removed.some(x=>x.path==='whatsapp_token'), 'cleaned on the Worker too');
    const demo=await req(env, 'POST', '/staging/demo', {client_id:9, leads:12}, K);
    assert.equal(demo.status, 200, JSON.stringify(demo.data));
    assert.equal(demo.data.leads, 12); assert.ok(demo.data.passengers>=2);
    assert.deepEqual(demo.data.stages, ['new', 'confirmed']);

    const owner=await req(env, 'POST', '/session/exchange', {access_token:'owner@kmc.test'});
    assert.equal(owner.status, 200, JSON.stringify(owner.data)); assert.equal(String(owner.data.client_id), '9');
    assert.equal(String((await req(env, 'POST', '/session/exchange', {access_token:'staff@kmc.test'})).data.client_id), '9', 'the team signs in too');
    const A={Authorization:'Bearer '+owner.data.session_token};
    const leads=await req(env, 'GET', '/nocodb/api/v2/tables/mvg6rcw0ia5qqrx/records?where=(ClientId,eq,9)&limit=1000&sort=-Id', null, A);
    assert.equal(leads.status, 200); assert.equal(leads.data.list.length, 12);
    assert.ok(leads.data.list.every(l=>/^91555\d{7}$/.test(l.Phone)&&['new', 'confirmed'].includes(l.TravelStatus)), 'made-up numbers, the client\'s own stages');
    const id=leads.data.list[0].Id;
    assert.equal((await req(env, 'PATCH', '/nocodb/api/v2/tables/mvg6rcw0ia5qqrx/records', {Id:id, TravelStatus:'confirmed'}, A)).status, 200);
    assert.equal((await req(env, 'GET', `/nocodb/api/v2/tables/mvg6rcw0ia5qqrx/records/${id}`, null, A)).data.TravelStatus, 'confirmed');
    const client=(await req(env, 'GET', '/nocodb/api/v2/tables/mxl33bg4wi70fqj/records/9', null, A)).data;
    assert.ok(!('whatsapp_token' in client)&&client.wa_phone_number_id==='', 'the copied client has no secrets or links');
    const kmc=await req(env, 'GET', '/kmc/data', null, A);
    assert.equal(kmc.status, 200, JSON.stringify(kmc.data).slice(0, 200));
    assert.ok(JSON.stringify(kmc.data).includes('Hampta Pass'));
    assert.ok(!JSON.stringify(kmc.data).includes('A real person'));
    // A brand-new email: an empty staging account.
    const fresh=await req(env, 'POST', '/session/exchange', {access_token:'someone@new.test'});
    assert.equal(fresh.status, 200); assert.notEqual(String(fresh.data.client_id), '9');
    // Reset removes the test customers.
    const reset=await req(env, 'POST', '/staging/reset', {client_id:9}, K);
    assert.equal(reset.data.leads_removed, 12);
    assert.deepEqual(left.filter(x=>!/open\.er-api\.com/.test(x)), [], 'no request left the staging Worker');
  });
});
