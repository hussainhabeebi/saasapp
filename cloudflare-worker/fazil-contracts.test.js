// Fazil Desk hotels, contracts and rates (fazil-contracts.js): which rate a night gets, alerts, who sees costs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fdHandleRoute, fdAdminChose, fdContractsTick } from './fazil-routes.js';
import { FC_SCHEMA } from './fazil-contracts.js';
import { fdStayNights, fdStayTotal, fdCleanContract, fdAddDays } from './fazil.js';
import { taPropertyMediaItems } from './ta-properties.js';

const client={Id:7, authentik_email:'boss@x.com', team_permissions:JSON.stringify({'sam@x.com':{role:'agent', modules:['agency']}, 'acc@x.com':{role:'agent', modules:['agency']}, 'gm@x.com':{role:'general_manager'}, 'chat@x.com':{modules:['chats']}})};
const BOSS='7|boss@x.com', SALES='7|sam@x.com', ACC='7|acc@x.com', today=new Date().toISOString().slice(0,10), day=n=>fdAddDays(today, n);
async function setup(){
  const db=new DatabaseSync(':memory:'), box=new Map(), mail=[], src=readFileSync(new URL('./worker.js', import.meta.url), 'utf8'), table=/`(CREATE TABLE IF NOT EXISTS ta_properties\([\s\S]*?)`/.exec(src)[1];
  const prepare=sql=>{ let a=[]; const s={bind(...x){ a=x; return s; }, async run(){ const r=db.prepare(sql).run(...a); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; }, async all(){ return {results:db.prepare(sql).all(...a)}; }, async first(){ return db.prepare(sql).get(...a)||null; }}; return s; };
  const env={WORKER_BASE_URL:'https://w.test', DB:{prepare, async batch(l){ db.exec('BEGIN'); try{ const o=[]; for(const s of l) o.push(await s.run()); db.exec('COMMIT'); return o; }catch(e){ db.exec('ROLLBACK'); throw e; } }}, ECOM_CATEGORY_MEDIA:{async put(k, v){ box.set(k, v); }, async get(k){ return box.has(k)?{body:box.get(k)}:null; }, async delete(){}}};
  const deps={json:(d, status=200)=>Response.json(d, {status}), requireSession:async r=>{ const [cid, email]=(r.headers.get('who')||'').split('|'); return cid?{cid, email}:null; }, getClient:async()=>client, nccLatest:async()=>null, properties:async()=>db.exec(table), mail:async(e, to, subject)=>mail.push(to+': '+subject), report:(e, t, x)=>{ throw x; }};
  const call=async(path, body, who=BOSS)=>{ const u=new URL('https://w.test/fazil/'+path), form=body instanceof FormData, r=await fdHandleRoute(new Request(u, {method:body?'POST':'GET', headers:who?{who}:{}, body:form?body:body&&JSON.stringify(body)}), env, deps, u); return {status:r.status, ...(/json/.test(r.headers.get('Content-Type'))?await r.json():{text:await r.text()})}; };
  const file=(kind, who, x={})=>{ const f=new FormData(); f.append('file', new Blob([kind==='cover'?Uint8Array.from([0xFF, 0xD8, 0xFF, 1]):'%PDF-1.4 cost 100']), 'a.pdf'); f.append('kind', kind); for(const k in x) f.append(k, x[k]); return call('files', f, who); };
  await fdAdminChose(env, 7, 'fazil-desk'); await call('session'); db.exec(`INSERT INTO tf_settings (client_id, data_json) VALUES (7, '{"roles":{"acc@x.com":"accounts"}}')`);
  const stay=async(x={})=>(await call('stays/save', {name:'Lake Hotel', property_type:'hotel', location:'Munnar', currency:'INR', ...x})).id;
  const deal=(stay_id, x={})=>call('contracts/save', {stay_id, start_date:'2027-01-01', end_date:'2027-12-31', currency:'INR', rates:[{room:'Deluxe', meal:'breakfast', cost:4000}], ...x});
  return {db, env, deps, call, file, stay, deal, mail};
}
const R=(x={})=>({id:1, room:'Deluxe', meal:'breakfast', trip:'night', season:'', from_date:'2027-01-01', to_date:'2027-12-31', day_type:'all', cost:100, extra_bed:null, child_bed:null, child_nobed:null, ...x}), C=(rates, x={})=>({id:1, start_date:'2027-01-01', end_date:'2027-12-31', currency:'INR', rates, ...x});

test('each night: season, weekend, not available, and no rate', ()=>{
  const go=(contracts, from, to, x={})=>fdStayNights({contracts, room:'deluxe ', meal:'breakfast', from, to, ...x}), costs=l=>l.map(n=>n.cost??n.status);
  const c=C([R(), R({id:2, day_type:'weekend', cost:150}), R({id:3, from_date:'2027-04-01', to_date:'2027-05-31', cost:200}), R({id:4, from_date:'2027-04-10', to_date:'2027-04-20', cost:300}), R({id:5, from_date:'2027-04-10', to_date:'2027-04-20', day_type:'weekend', cost:350})]);
  assert.deepEqual(costs(go([c], '2027-02-04', '2027-02-08')), [100, 150, 150, 100]);                   // Thursday to Sunday nights; the day of leaving is not a night
  assert.deepEqual(costs(go([c], '2027-02-04', '2027-02-08', {weekend:[0]})), [100, 100, 100, 150]);     // the account's own weekend
  assert.deepEqual(costs(go([c], '2027-04-08', '2027-04-12')), [200, 200, 350, 300]);                    // the shortest season wins, then its weekend row: Friday 9 April stays in the longer season
  assert.deepEqual(costs(go([C([R(), R({day_type:'weekday', cost:90})])], '2027-02-04', '2027-02-06')), [90, 100]);
  const off=go([c], '2027-02-04', '2027-02-06', {dates:[{contract_id:1, blackout:1, from_date:'2027-02-05', to_date:'2027-02-05', reason:'Festival'}, {contract_id:9, blackout:1, from_date:'2027-02-04', to_date:'2027-02-04'}]});
  assert.deepEqual(off.map(n=>[n.status, n.reason]), [['rate', undefined], ['blackout', 'Festival']]); assert.equal(off[1].cost, undefined); assert.equal(fdStayTotal(off).status, 'blackout');
  const end=go([c], '2027-12-31', '2028-01-02'); assert.deepEqual(end.map(n=>n.status), ['rate', 'manual']); assert.match(end[1].reason, /No contract/); assert.match(go([c], '2027-02-04', '2027-02-05', {meal:'full_board'})[0].reason, /No rate/); assert.equal(fdStayTotal(end).status, 'part');
  assert.deepEqual(costs(go([C([R()]), C([R({cost:120})], {id:2, start_date:'2027-02-01'})], '2027-02-08', '2027-02-09')), [120]);
  const boat=C([R({room:'2 bedrooms'}), R({room:'2 bedrooms', trip:'day', cost:60})]); assert.deepEqual(costs(fdStayNights({contracts:[boat], room:'2 bedrooms', meal:'breakfast', trip:'day', from:'2027-02-04', to:'2027-02-04'})), [60]);
});
test('totals: rooms and extras; a missing extra price is named; currencies stay apart', ()=>{
  const n=x=>({status:'rate', currency:'INR', cost:100, extra_bed:20, child_bed:null, child_nobed:0, units:null, ...x});
  assert.deepEqual(fdStayTotal([n(), n()], {rooms:2, extra_bed:1, child_nobed:1}), {total:{INR:440}, missing:[], units:null, status:'ok'});
  assert.deepEqual([fdStayTotal([n()], {child_bed:1}).missing, fdStayTotal([n()], {child_bed:1}).status], [['child_bed'], 'part']); assert.deepEqual(fdStayTotal([n(), n({currency:'AED'})]).total, {INR:100, AED:100}); assert.equal(fdStayTotal([n({units:1}), n({units:3})], {rooms:2}).status, 'full');
});

test('access: another account, a login without travel, and a sales login that must never get a cost', async()=>{
  const {call, file, stay, deal}=await setup(), id=await stay(), doc=(await file('contract', BOSS)).file, k=(await deal(id, {doc_id:doc.doc_id})).id; assert.equal(doc.link, '');
  for(const [p, b] of [['stays'], ['contracts'], ['contracts/one?id='+k], ...['stays/save','stays/date','stays/remove','contracts/save','contracts/remove','contracts/find','contracts/settings'].map(x=>[x, {id:k}])]) for(const [who, s] of [['', 401], ['8|a@b.c', 403], ['7|chat@x.com', 403], ...(p.startsWith('contracts')?[[SALES, 403]]:[])]) assert.equal((await call(p, b, who)).status, s, p+who);
  const s=await call('stays', null, SALES); assert.equal(s.list.length, 1); assert.doesNotMatch(JSON.stringify(s), /contract|cost|4000/);
  assert.equal((await call('files', null, SALES)).list.length, 0); assert.equal((await call('files/get?id='+doc.id, null, SALES)).status, 404); assert.equal((await call('files/versions?doc_id='+doc.doc_id, null, SALES)).list.length, 0); for(const p of ['files/remove', 'files/rename']) assert.equal((await call(p, {doc_id:doc.doc_id, name:'x'}, SALES)).status, 404); assert.equal((await file('contract', SALES)).status, 403); assert.equal((await file('other', SALES, {doc_id:doc.doc_id})).status, 404);
  assert.equal((await call('contracts/one?id='+k, null, ACC)).data.rates[0].cost, 4000); assert.equal((await call('files', null, ACC)).list.length, 1); assert.match((await call('files/get?id='+doc.id, null, ACC)).text, /cost 100/); for(const p of ['contracts/save', 'contracts/remove', 'contracts/settings']) assert.equal((await call(p, {id:k}, ACC)).status, 403); assert.equal((await call('files/remove', {doc_id:doc.doc_id}, ACC)).status, 403); assert.equal((await file('contract', ACC, {doc_id:doc.doc_id})).status, 403);
  assert.equal((await call('contracts/find', {from:'2027-02-01', to:'2027-02-03'}, ACC)).list[0].total.INR, 8000);
});

test('a hotel: the bot record, supplier and photos; two people editing; another account; removing', async()=>{
  const {call, file, stay, deal, db}=await setup(), p=(await file('cover', BOSS)).file; await call('stays'); db.exec(`INSERT INTO ta_properties (client_id, name) VALUES ('8', 'Theirs')`);
  const id=await stay({property_type:'houseboat', supplier:'Lake Boats', bedrooms:'2', ac:'9 pm to 6 am', meals:'full_board,x', photos:[p.doc_id]}), row=()=>db.prepare('SELECT * FROM ta_properties WHERE id=?').get(id); assert.equal(taPropertyMediaItems(row())[0].url, p.link);
  let s=await call('stays'); assert.deepEqual(s.suppliers, ['Lake Boats']); assert.equal(s.list.length, 1); s=s.list[0]; assert.deepEqual([s.supplier, s.bedrooms, s.meals, s.photos.length, s.property_type], ['Lake Boats', '2', ['full_board'], 1, 'houseboat']);
  assert.equal((await call('stays/save', {...s, name:'Lake Boat 1', supplier:'lake boats', photos:[]})).status, 200); assert.equal(row().name, 'Lake Boat 1'); assert.equal(row().image_url, ''); assert.equal((await call('stays/save', {...s, name:'Old', photos:[]})).code, 'changed'); assert.equal(row().name, 'Lake Boat 1'); assert.equal((await call('stays')).suppliers.length, 1);
  db.prepare(`UPDATE ta_properties SET image_url='https://drive.google.com/file/d/abc/view', price_range_min=5 WHERE id=?`).run(id); await call('stays/save', {id, version:2, name:'B', photos:[]}); assert.match(row().image_url, /drive/); assert.equal(row().price_range_min, 5);     // photos and prices from the older page stay
  for(const x of ['stays/save', 'stays/date', 'stays/remove']) assert.equal((await call(x, {id:1, name:'x', from_date:today})).status, 404); assert.equal((await stay({supplier:'New one'}), await call('stays/save', {name:'Z', supplier:'Nobody'}, SALES)).field, 'supplier'); assert.equal((await call('stays/save', {name:' '})).field, 'name');
  assert.equal((await call('stays/date', {id, from_date:day(3), units:'2'})).status, 200); assert.equal((await call('stays/date', {id, from_date:day(3), units:''})).field, 'units'); const d=(await call('stays')).list.find(x=>x.id===id).dates; assert.equal(d[0].units, 2); await call('stays/date', {id, remove:d[0].id}); assert.equal((await call('stays')).list.find(x=>x.id===id).dates.length, 0);
  const k=(await deal(id)).id; assert.equal((await call('stays/remove', {id})).status, 409); await call('contracts/remove', {id:k}); assert.equal((await call('stays/remove', {id})).status, 200);
});

test('a contract saves whole or not at all; the finder uses it; sent twice is one', async()=>{
  const {call, stay, deal, db}=await setup(), id=await stay(), req='abcdefgh1', x={req, rates:[{room:'Deluxe', meal:'breakfast', cost:'4000', extra_bed:'800'}, {room:'Deluxe', meal:'breakfast', cost:5000, day_type:'weekend'}, {room:'Suite', cost:9000}], dates:[{from_date:'2027-02-14', reason:'Full'}]};
  const a=await deal(id, x), b=await deal(id, x); assert.equal(a.id, b.id); assert.equal((await call('contracts')).list.length, 1); assert.equal(db.prepare('SELECT COUNT(*) n FROM fd_rates').get().n, 3);
  const one=await call('contracts/one?id='+a.id); assert.deepEqual([one.data.rates[0].extra_bed, one.data.rates[1].extra_bed, one.data.dates[0].reason], [800, null, 'Full']);
  const old=await deal(id, {id:a.id, version:1, rates:[]}); assert.equal(old.code, 'changed'); assert.equal((await call('contracts/one?id='+a.id)).data.rates.length, 3);
  let f=await call('contracts/find', {q:'munnar', from:'2027-02-04', to:'2027-02-06', rooms:2}); assert.deepEqual(f.list.map(r=>[r.room, r.total.INR, r.status]), [['Deluxe', 18000, 'ok'], ['Suite', 36000, 'ok']]);
  f=await call('contracts/find', {stay_id:id, from:'2027-02-13', to:'2027-02-15'}); assert.equal(f.list[0].status, 'blackout'); assert.equal(f.list[0].nights[1].reason, 'Full'); assert.equal((await call('contracts/find', {from:'2027-02-04', to:'2027-02-04'})).field, 'to');
  assert.deepEqual((await call('contracts/settings', {weekend:[4, 9]})).weekend, [4]); assert.equal((await call('contracts/find', {stay_id:id, from:'2027-02-04', to:'2027-02-05'})).list[0].total.INR, 5000);
  assert.equal((await call('contracts/save', {...one.data, stay_id:99})).status, 404); const w=await deal(id, {rates:[{room:'A', cost:1}, {room:'B', cost:''}]}); assert.deepEqual([w.row, w.field, w.part], [2, 'cost', 'rates']); assert.equal((await call('contracts')).list.length, 1);
});

test('alerts go once at 60 and once at 30 days; not for a renewed contract', async()=>{
  const {call, stay, deal, mail, env, deps, db}=await setup(), id=await stay(), at=n=>fdContractsTick(env, deps, {now:new Date(day(n)+'T06:00:00Z')}), k=(await deal(id, {start_date:day(-10), end_date:day(100), rates:[]})).id;
  assert.equal(await at(39), 0); assert.equal(await at(40), 1); assert.deepEqual(mail, ['boss@x.com: Contract with Lake Hotel ends in 60 days', 'gm@x.com: Contract with Lake Hotel ends in 60 days']); assert.deepEqual(await Promise.all([at(40), at(41), at(69)]), [0, 0, 0]);
  await deal(id, {id:k, version:1, start_date:day(-10), end_date:day(100), rates:[]}); assert.equal(await at(41), 0);                       // saving again does not repeat it
  mail.length=0; assert.deepEqual([await at(70), await at(71), await at(100), await at(130)], [1, 0, 0, 0]); assert.match(mail[0], /in 30 days/);
  await deal(id, {id:k, version:2, start_date:day(-10), end_date:day(45), rates:[]}); mail.length=0; assert.equal(await at(0), 1); assert.match(mail[0], /in 45 days/); assert.equal(await at(1), 0);
  await deal(id, {start_date:day(46), end_date:day(400), rates:[]}); assert.equal(await at(15), 0); assert.equal((await call('contracts')).list.find(c=>c.id===k).renewed, true); db.exec(`UPDATE fd_settings SET enabled=0`); assert.equal(await at(390), 0);
});

test('contract checks and the migration', ()=>{
  const ok={start_date:'2027-01-01', end_date:'2027-12-31', currency:'aed', rates:[{room:'A', cost:5}]}, bad=(x, y)=>{ const e=fdCleanContract({...ok, ...x}); assert.deepEqual([e.field, e.row], y, JSON.stringify(x)); }; assert.deepEqual([fdCleanContract(ok).currency, fdCleanContract(ok).rates[0].to_date], ['AED', '2027-12-31']);
  bad({start_date:''}, ['start_date', undefined]); bad({end_date:'2026-01-01'}, ['end_date', undefined]); bad({currency:''}, ['currency', undefined]); bad({rates:[{room:'', cost:1}]}, ['room', 1]); bad({rates:[{room:'A', cost:0}]}, ['cost', 1]); bad({rates:[{room:'A', cost:1, from_date:'2026-12-01'}]}, ['from_date', 1]); bad({rates:[{room:'A', cost:1, extra_bed:-1}]}, ['extra_bed', 1]); bad({rates:[{room:'A', cost:1}, {room:'a', cost:2}]}, ['room', 2]); bad({dates:[{from_date:'x'}]}, ['from_date', 1]);
  const norm=x=>x.replace(/\s+/g,' ').trim(); assert.deepEqual(readFileSync(new URL('./migrations/0166_fazil_contracts.sql', import.meta.url), 'utf8').replace(/^--.*$/gm,'').split(';').map(norm).filter(Boolean), FC_SCHEMA.map(norm));
});
