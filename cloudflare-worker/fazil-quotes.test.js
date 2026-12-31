// Fazil Desk phases 5 to 7: quotations and accepting them, Umrah prices and seats, reading a package PDF, Travelled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fdHandleRoute, fdAdminChose, fdUmrahTick, fdTravelledTick } from './fazil-routes.js';
import { FQ_SCHEMA } from './fazil-quotes.js';
import { FU_SCHEMA } from './fazil-umrah.js';
import { fdAddDays, fdQuoteTotals, fdQuoteState, fdUmrahTotal, fdUmrahFrom, fdParsePackage } from './fazil.js';

const client={Id:7, ta_enabled:'Yes', industry:'travel', deal_currency:'INR', umrah_ops_enabled:'Yes', authentik_email:'boss@x.com', ta_table_ids:JSON.stringify({bookings:'T', umrah_groups:'U'}), team_permissions:JSON.stringify({'sam@x.com':{role:'agent', modules:['agency']}, 'acc@x.com':{role:'agent', modules:['agency']}})};
const SALES='7|sam@x.com', ACC='7|acc@x.com', today=new Date().toISOString().slice(0,10), day=n=>fdAddDays(today, n);
async function setup(){
  const db=new DatabaseSync(':memory:'), box=new Map(), src=readFileSync(new URL('./worker.js', import.meta.url), 'utf8'), table=/`(CREATE TABLE IF NOT EXISTS ta_properties\([\s\S]*?)`/.exec(src)[1];
  const prepare=sql=>{ let a=[]; const s={bind(...x){ a=x; return s; }, async run(){ const r=db.prepare(sql).run(...a); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; }, async all(){ return {results:db.prepare(sql).all(...a)}; }, async first(){ return db.prepare(sql).get(...a)||null; }, now(){ const r=db.prepare(sql).run(...a); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; }}; return s; };
  const env={GEMINI_API_KEY:'k', WORKER_BASE_URL:'https://w.test', DB:{prepare, async batch(l){ db.exec('BEGIN'); try{ const o=l.map(s=>s.now()); db.exec('COMMIT'); return o; }catch(e){ db.exec('ROLLBACK'); throw e; } }}, ECOM_CATEGORY_MEDIA:{async put(k, v){ box.set(k, v); }, async get(k){ return box.has(k)?{body:box.get(k), arrayBuffer:async()=>box.get(k)}:null; }, async delete(){}}};
  // A small NocoDB: the tables T (trips) and U (Umrah).
  const nc={T:[], U:[], fail:null, posts:0, next:1};
  const ncFetch=async(e, path, {method='GET', body}={})=>{
    const t=/tables\/(\w+)\//.exec(path)[1], rows=nc[t]; if(nc.fail?.(method, t, body)) return new Response('{}', {status:500}); await null;
    if(method==='POST'){ nc.posts++; const r={...body, Id:nc.next++}; rows.push(r); if(nc.lost){ nc.lost=false; return new Response('{}', {status:504}); } return Response.json({Id:r.Id}); }
    if(method==='PATCH'){ const r=rows.find(x=>x.Id===body.Id); if(!r) return new Response('{}', {status:404}); Object.assign(r, body); return Response.json(r); }
    if(method==='DELETE'){ nc[t]=rows.filter(x=>x.Id!==body.Id); return Response.json({}); }
    const w=[...new URL('http://x/'+path).searchParams.get('where').matchAll(/\((\w+),eq,([^)]*)\)/g)]; return Response.json({list:rows.filter(r=>w.every(([, k, v])=>String(r[k]??'')===v))});
  };
  const st={read:''}, reports=[];
  const deps={json:(d, status=200)=>Response.json(d, {status}), requireSession:async r=>{ const [cid, email]=(r.headers.get('who')||'').split('|'); return cid?{cid, email}:null; }, getClient:async()=>client, nccLatest:async()=>null, properties:async()=>db.exec(table), nc:ncFetch, columns:async()=>{}, readDoc:async()=>st.read, report:(e, t, x)=>{ reports.push(t); if(!st.quiet) throw x; }};
  const call=async(path, body, who='7|boss@x.com')=>{ const u=new URL('https://w.test/fazil/'+path), form=body instanceof FormData, r=await fdHandleRoute(new Request(u, {method:body?'POST':'GET', headers:who?{who}:{}, body:form?body:body&&JSON.stringify(body)}), env, deps, u), text=await r.text(); return {status:r.status, text, ...JSON.parse(text)}; };
  await fdAdminChose(env, 7, 'fazil-desk'); await call('session'); db.exec(`INSERT INTO tf_settings (client_id, data_json) VALUES (7, '{"roles":{"acc@x.com":"accounts"}}')`);
  const hotel=async()=>{ const s=(await call('stays/save', {name:'Lake Hotel', property_type:'hotel', location:'Munnar', currency:'INR', supplier:'Lake Co'})).id, k=await call('contracts/save', {stay_id:s, start_date:'2027-01-01', end_date:'2027-12-31', currency:'INR', rates:[{room:'Deluxe', meal:'breakfast', cost:4000}]}); return {s, k:k.id, pick:{stay_id:s, room:'Deluxe', meal:'breakfast', trip:'night', from:'2027-03-01', to:'2027-03-04', rooms:2}}; };
  return {db, env, deps, call, nc, st, reports, hotel, one:q=>db.prepare(q).get(), all:q=>db.prepare(q).all()};
}
const line=(key, x={})=>({key, part:'tour', type:'transfer', title:key, qty:1, sell:1000, cost:600, ...x}), Q=(lines, x={})=>({type:'both', name:'Asha', phone:'971501234567', currency:'INR', title:'Kerala', start_date:'2027-03-01', end_date:'2027-03-06', valid_until:day(5), adults:2, children:1, lines, ...x});
const stayLine=(h, x={})=>line('stay-1', {part:'hotel', type:'hotel', title:'Lake Hotel', start_date:'2027-03-01', end_date:'2027-03-04', sell:30000, cost:'', fresh:true, pick:h.pick, ...x});
// Every place where a cost could show in an answer.
const secret=r=>/"(cost|margin|rate|supplier|copy|cost_currency)":/.test(r.text);

test('the tables are the same as in the migration', ()=>{
  const m=readFileSync(new URL('./migrations/0167_fazil_quotes.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').map(s=>s.trim()).filter(Boolean); assert.deepEqual([...FQ_SCHEMA, ...FU_SCHEMA], m);
});
test('totals: unknown costs and missing exchange rates are counted, not treated as free; states', ()=>{
  const l=(x)=>({part:'tour', qty:1, sell:100, cost:60, cost_currency:'INR', rate:1, ...x}), t=fdQuoteTotals([l(), l({part:'hotel', qty:2, sell:50.005, cost:1, cost_currency:'AED', rate:22.5}), l({cost:null}), l({cost:5, cost_currency:'USD', rate:null})], 'INR');
  assert.deepEqual(t.hotel, {lines:1, sell:100.01, cost:45, margin:55.01, no_cost:0}); assert.deepEqual(t.tour, {lines:3, sell:300, cost:60, margin:40, no_cost:2}); assert.equal(t.all.margin, 95.01);
  const s=x=>fdQuoteState({type:'both', sent_at:'x', valid_until:day(1), hotel_answer:'', tour_answer:'', ...x}, today);
  assert.deepEqual([s(), s({sent_at:''}), s({valid_until:day(-1)}), s({hotel_answer:'accepted'}), s({hotel_answer:'accepted', tour_answer:'rejected'}), s({hotel_answer:'accepted', tour_answer:'accepted'}), s({hotel_answer:'rejected'}), s({hotel_answer:'rejected', tour_answer:'rejected'}), s({type:'hotel', hotel_answer:'accepted'})], ['sent','draft','expired','part','part','accepted','sent','rejected','accepted']);
});
test('mistakes are named; the same new quotation sent twice is one; a teammate is not overwritten', async()=>{
  const {call, one}=await setup(); for(const [x, f] of [[{type:''}, 'type'], [{name:' '}, 'name'], [{currency:''}, 'currency'], [{end_date:'2027-02-01'}, 'end_date']]) assert.equal((await call('quotes/save', Q([], x))).field, f);
  const r=await call('quotes/save', Q([line('aaaa'), line('bbbb', {qty:0})])); assert.deepEqual([r.status, r.row, r.field], [400, 2, 'qty']);
  const a=await call('quotes/save', Q([line('aaaa')], {req:'12345678-x'})), b=await call('quotes/save', Q([line('aaaa')], {req:'12345678-x'})); assert.equal(a.ref, 'Q-1001'); assert.equal(b.id, a.id); assert.equal((await call('quotes/save', Q([]))).ref, 'Q-1002'); assert.equal(one('SELECT COUNT(*) n FROM fd_quotes').n, 2);
  const c=await call('quotes/save', {...Q([line('aaaa')]), id:a.id, version:a.version}); assert.deepEqual([c.status, c.code, c.by], [409, 'changed', 'boss@x.com']); assert.equal((await call('quotes', null, '7|nobody@x.com|')).status, 200); assert.equal((await call('quotes', null, '')).status, 401);
  assert.equal((await call('quotes/save', Q([line('hhhh', {part:'hotel', type:'hotel'})], {type:'tour'}))).lines.length, 0);
});
test('a contract rate is copied; later contract changes do not reach a quotation; other dates ask for a check', async()=>{
  const {call, hotel, one}=await setup(), h=await hotel(), a=await call('quotes/save', Q([stayLine(h)])), l=a.lines[0]; assert.deepEqual([l.cost, l.source, l.supplier, l.copy.nights.length], [24000, 'contract', 'Lake Co', 3]); assert.equal(a.totals.hotel.margin, 6000);
  const send=x=>({...Q([{...l, fresh:false, pick:null, ...x}]), id:a.id}); await call('contracts/save', {id:h.k, version:1, stay_id:h.s, start_date:'2027-01-01', end_date:'2027-12-31', currency:'INR', rates:[{room:'Deluxe', meal:'breakfast', cost:9999}]});
  const b=await call('quotes/save', {...send(), version:a.version}); assert.deepEqual([b.lines[0].cost, b.lines[0].source], [24000, 'contract']);
  const c=await call('quotes/save', {...send({end_date:'2027-03-05'}), version:b.version}); assert.equal(c.lines[0].source, 'check'); const d=await call('quotes/save', {...send({end_date:'2027-03-05', cost_ok:true}), version:c.version}); assert.equal(d.lines[0].source, 'manual');
  const n=await call('quotes/save', Q([stayLine(h, {pick:{...h.pick, meal:'full_board'}}), stayLine(h, {key:'stay-2', cost:20000})])); assert.deepEqual(n.lines.map(x=>[x.cost, x.source]), [[null, 'manual'], [20000, 'manual']]); assert.equal(n.totals.hotel.no_cost, 1); assert.equal(one('SELECT COUNT(*) n FROM fd_quote_lines').n, 3);
});
test('sales: no cost in any answer, its own costs are ignored, and existing costs stay', async()=>{
  const {call, hotel, one}=await setup(), h=await hotel(), f=await call('quotes/find', {from:'2027-03-01', to:'2027-03-04', rooms:2}, SALES); assert.equal(f.list.length, 1); assert.equal(f.list[0].status, 'ok'); assert.ok(!secret(f)&&!/4000|8000|24000/.test(f.text));
  const a=await call('quotes/save', Q([stayLine(h, {cost:1}), line('cab-1', {cost:5})]), SALES); assert.ok(!secret(a)&&!/24000/.test(a.text)); assert.deepEqual([one(`SELECT cost c FROM fd_quote_lines WHERE key='stay-1'`).c, one(`SELECT cost c FROM fd_quote_lines WHERE key='cab-1'`).c], [24000, null]);
  const b=await call('quotes/save', {...Q([{...a.lines[0], cost:7}, {...a.lines[1], sell:1500}]), id:a.id, version:a.version}, SALES); assert.equal(one(`SELECT cost c FROM fd_quote_lines WHERE key='stay-1'`).c, 24000); assert.equal(one(`SELECT source c FROM fd_quote_lines WHERE key='stay-1'`).c, 'contract');
  await call('quotes/sent', {id:a.id}, SALES); await call('quotes/save', {...Q([line('cab-1')]), id:a.id, version:b.version+1}, SALES);
  for(const p of ['quotes', `quotes/one?id=${a.id}`, `quotes/one?id=${a.id}&no=1`]){ const r=await call(p, null, SALES); assert.equal(r.status, 200); assert.ok(!secret(r)&&!/24000/.test(r.text), p); }
  const acc=await call('quotes/one?id='+a.id+'&no=1', null, ACC); assert.equal(acc.lines[0].cost, 24000); const w=await call('quotes/answer', {id:a.id, part:'tour', answer:'accepted'}, SALES); assert.equal(w.status, 200); assert.ok(!secret(w)); assert.ok(!('money' in await call('home', null, SALES)));
});
test('a change after sending makes a new version and keeps the old one; expiry and Home counts', async()=>{
  const {call, db}=await setup(); let a=await call('quotes/save', Q([line('aaaa')])); assert.equal(a.state, 'draft'); assert.equal((await call('quotes/sent', {id:(await call('quotes/save', Q([]))).id})).status, 400);
  a=await call('quotes/sent', {id:a.id, version:a.version}); assert.deepEqual([a.state, a.waits], ['sent', true]); assert.deepEqual((await call('home')).quotes, {waiting:1, ending:0}); db.exec(`UPDATE fd_quotes SET valid_until='${day(1)}'`); assert.deepEqual((await call('home')).quotes, {waiting:1, ending:1});
  const b=await call('quotes/save', {...Q([line('aaaa', {sell:1200})]), id:a.id, version:a.version}); assert.deepEqual([b.quote_version, b.state, b.versions.length, b.totals.tour.sell], [2, 'draft', 1, 1200]); const o=await call(`quotes/one?id=${a.id}&no=1`); assert.deepEqual([o.old, o.totals.tour.sell, o.quote_version], [true, 1000, 1]);
  const c=await call('quotes/save', {...Q([line('aaaa', {sell:1300})]), id:a.id, version:b.version}); assert.equal(c.quote_version, 2);
  await call('quotes/sent', {id:a.id}); db.exec(`UPDATE fd_quotes SET valid_until='${day(-1)}'`); assert.equal((await call('quotes')).list.find(x=>x.id===a.id).state, 'expired'); assert.equal((await call('home')).quotes.waiting, 0);
});
test('hotel accepted, tour pending; then the tour; accepting twice gives one trip and one service for each line', async()=>{
  const {call, hotel, nc, one, all}=await setup(), h=await hotel(); let a=await call('quotes/save', Q([stayLine(h), line('cab-1', {qty:2}), line('visa-1', {type:'visa', cost:''})], {lead_id:55})); await call('quotes/sent', {id:a.id});
  a=await call('quotes/answer', {id:a.id, part:'hotel', answer:'accepted'}); assert.deepEqual([a.status, a.state, a.hotel_answer, a.tour_answer, a.waits], [200, 'part', 'accepted', '', true]); assert.equal(nc.T.length, 1);
  const T=nc.T[0]; assert.deepEqual([T.client_name, T.sell_price, T.status, T.pax, T.departure_date, T.return_date, T.lead_id, T.quote_ref, T.client_id], ['Asha', 30000, 'confirmed', 3, '2027-03-01', '2027-03-06', '55', 'Q-1001', '7']); assert.ok(!('cost_price' in T));
  const s=one('SELECT * FROM tp_services'); assert.deepEqual([s.trip_id, s.type, s.title, s.sell, s.cost, s.confirm_status], [T.Id, 'hotel', 'Lake Hotel', 30000, 24000, 'to_book']); assert.equal(one('SELECT name n FROM tf_suppliers WHERE id='+s.supplier_id).n, 'Lake Co'); assert.equal(one(`SELECT SUM(amount) n FROM tf_lines WHERE kind='sale' AND status='active'`).n, 30000);
  const again=await call('quotes/answer', {id:a.id, part:'hotel', answer:'accepted'}); assert.equal(again.again, true); assert.equal(one('SELECT COUNT(*) n FROM tp_services').n, 1); assert.equal((await call('quotes/answer', {id:a.id, part:'hotel', answer:'rejected'})).status, 409); assert.equal((await call('quotes/remove', {id:a.id})).status, 409);
  // The tour can still change; the hotel line cannot.
  const c=await call('quotes/save', {...Q([{...a.lines[0], sell:1}, line('cab-1', {qty:3}), line('visa-1', {type:'visa', cost:''})]), id:a.id, version:again.version}); assert.deepEqual([c.lines[0].sell, c.lines[0].locked, c.quote_version, c.state], [30000, true, 2, 'part']); assert.equal((await call('quotes/save', {...Q([], {type:'tour'}), id:a.id, version:c.version})).field, 'type');
  const two=await Promise.all([1, 2].map(()=>call('quotes/answer', {id:a.id, part:'all', answer:'accepted'}))); assert.ok(two.some(r=>r.status===200)); assert.equal(nc.T.length, 1); assert.equal(one('SELECT COUNT(*) n FROM tp_services').n, 3); assert.equal(nc.T[0].sell_price, 34000); assert.equal(new Set(all('SELECT service_id s FROM fd_quote_lines').map(x=>x.s)).size, 3);
  const z=await call('quotes/one?id='+a.id); assert.equal(z.state, 'accepted'); assert.ok(two.find(r=>r.status===200).notes.some(n=>/visa-1: enter the cost/.test(n))); assert.equal((await call('quotes/save', {...Q([]), id:a.id, version:z.version})).status, 409);
});
test('a broken connection while the trip is made: the next try finds it; a full failure accepts nothing', async()=>{
  const {call, nc, one}=await setup(), a=await call('quotes/save', Q([line('aaaa')], {type:'tour'})), yes=()=>call('quotes/answer', {id:a.id, part:'tour', answer:'accepted'}); nc.lost=true; const r=await yes(); assert.equal(r.status, 502); assert.equal(one('SELECT tour_answer t FROM fd_quotes').t, ''); assert.equal(nc.T.length, 1);
  assert.equal((await yes()).state, 'accepted'); assert.equal(nc.T.length, 1); assert.equal(one('SELECT trip_id t FROM fd_quotes').t, nc.T[0].Id); assert.equal(one('SELECT busy_at b FROM fd_quotes').b, '');
  const b=await call('quotes/save', Q([line('bbbb')], {type:'tour'})); nc.fail=m=>m==='GET'; assert.equal((await call('quotes/answer', {id:b.id, part:'tour', answer:'accepted'})).status, 502); nc.fail=null; assert.equal(nc.T.length, 1);
});
test('an existing trip keeps its own price; a foreign currency needs a rate; a trip that is over is refused; rejected and back', async()=>{
  const {call, nc, one}=await setup(); nc.T.push({Id:90, client_id:'7', client_name:'Asha', status:'quoted', sell_price:500, currency:'INR'}, {Id:91, client_id:'7', client_name:'Old', status:'cancelled'}, {Id:92, client_id:'8', client_name:'Other'}); nc.next=100;
  const a=await call('quotes/save', Q([line('aaaa')], {type:'tour'})), yes=x=>call('quotes/answer', {id:a.id, part:'tour', answer:'accepted', ...x}); assert.equal((await yes({trip_id:92})).code, 'no_trip'); assert.equal(one('SELECT trip_id t FROM fd_quotes').t, 0); assert.equal((await yes({trip_id:91})).status, 409);
  const no=await call('quotes/answer', {id:a.id, part:'tour', answer:'rejected', reason:'Too expensive'}); assert.deepEqual([no.state, no.reason], ['rejected', 'Too expensive']); assert.equal((await call('quotes/answer', {id:a.id, part:'tour', answer:''})).state, 'draft');
  const b=await call('quotes/save', Q([line('bbbb', {cost_currency:'USD', cost:10, rate:3})], {type:'tour', currency:'ZZZ'})), r=await call('quotes/answer', {id:b.id, part:'tour', answer:'accepted'}); assert.equal(r.code, 'rate'); const k=await call('quotes/answer', {id:b.id, part:'tour', answer:'accepted', home_rate:20}); assert.equal(k.status, 200);
  const s=one('SELECT * FROM tp_services'); assert.deepEqual([s.sell_currency, s.sell_base, s.cost_currency, s.cost, s.cost_base], ['ZZZ', 20000, 'USD', 10, 600]);
});
test('an existing trip that is chosen', async()=>{
  const {call, nc}=await setup(); nc.T.push({Id:90, client_id:'7', client_name:'Asha', status:'quoted', sell_price:500, currency:'INR'}); const a=await call('quotes/save', Q([line('aaaa')], {type:'tour'})), r=await call('quotes/answer', {id:a.id, part:'tour', answer:'accepted', trip_id:90, trip_status:'advance_paid'}); assert.equal(r.trip_id, 90); assert.equal(nc.posts, 0); assert.deepEqual([nc.T[0].sell_price, nc.T[0].status], [500, 'advance_paid']); assert.match(r.notes.join(' '), /selling price/);
});

const P=(o, mode='flight')=>Object.entries(o).map(([k, v])=>{ const [pax, sharing='']=k.split(' '); return {pax, sharing, mode, price:v[0], cost:v[1]??''}; }), FAMILY={'adult quad':[5000, 4000], 'adult triple':[5500, 4400], 'adult double':[6500, 5200], 'child quad':[4000, 3000], 'child triple':[4200, 3100], 'child double':[4800, 3600], infant:[900, 700]};
const U=(dates, x={})=>({name:'Ramadan Umrah', currency:'SAR', makkah_hotel:'Hilton', madinah_hotel:'Oberoi', makkah_nights:5, madinah_nights:4, dates, ...x});
test('Umrah: quad, triple and double for a family with a child and an infant; a missing price is named', ()=>{
  const p=P(FAMILY).map(x=>({...x, date:'d'})), t=(sharing, x={})=>fdUmrahTotal(p, {date:'d', mode:'flight', sharing, adults:2, children:1, infants:1, ...x}); assert.deepEqual(['quad','triple','double'].map(s=>[t(s).total, t(s).cost]), [[14900, 11700], [16100, 12600], [18700, 14700]]); assert.deepEqual(t('quad', {adults:1, children:0, infants:0}).rows.map(r=>r.total), [5000]);
  const m=fdUmrahTotal(p.filter(x=>x.pax!=='infant'), {date:'d', mode:'flight', sharing:'quad', adults:2, children:1, infants:1}); assert.deepEqual([m.total, m.missing, m.cost], [14000, ['infant'], null]); assert.equal(fdUmrahFrom([...p, ...P({'adult quad':[3000]}, 'land').map(x=>({...x, date:'d'}))], 'd'), 5000); assert.equal(fdUmrahFrom(P({'adult quad':[3000]}, 'land').map(x=>({...x, date:'d'})), 'd'), 3000);
});
test('Umrah: the record gets the next departure, lowest price and seats; sales cannot change or see costs; a passed departure moves on', async()=>{
  const {call, nc, db, env, deps}=await setup(), a=await call('umrah/save', U([{date:day(40), return_date:day(49), seats:30, prices:P(FAMILY)}, {date:day(10), return_date:day(19), seats:20, prices:P({'adult quad':[4800, 1], 'adult double':[6000]})}])); assert.equal(a.synced, true); const r=nc.U[0];
  assert.deepEqual([r.name, r.departure_date, r.return_date, r.price_per_pax, r.seats, r.currency], ['Ramadan Umrah', day(10), day(19), 4800, 20, 'SAR']); const L=(await call('umrah', null, SALES)).list[0]; assert.deepEqual([L.next, L.from, L.dates, L.seats.left], [day(10), 4800, 2, 20]);
  const o=await call('umrah/one?id='+a.id, null, SALES), t=await call('umrah/total', {id:a.id, date:day(40), adults:2, children:1, infants:1}, SALES); assert.ok(!/"cost"|margin/.test(o.text+t.text)); assert.deepEqual(t.list.map(x=>x.total), [14900, 16100, 18700]); assert.equal((await call('umrah/total', {id:a.id, date:day(40), adults:2}, ACC)).list[0].margin, 2000); assert.equal((await call('umrah/save', U([{date:day(9)}]), SALES)).status, 403);
  db.exec(`UPDATE fd_umrah SET data_json=replace(data_json,'${day(10)}','${day(-1)}'), due_at='2020'`); assert.equal(await fdUmrahTick(env, deps), 1); assert.deepEqual([r.departure_date, r.price_per_pax, r.seats], [day(40), 5000, 30]); assert.equal(await fdUmrahTick(env, deps), 0);
  nc.fail=m=>m==='PATCH'; const b=await call('umrah/save', {...U([{date:day(40), seats:30, prices:P(FAMILY)}], {name:'New name'}), id:a.id, version:1}); assert.equal(b.synced, false); assert.equal(r.name, 'Ramadan Umrah'); assert.equal((await call('umrah')).list[0].name, 'New name'); nc.fail=null; db.exec(`UPDATE fd_umrah SET due_at='2020'`); await fdUmrahTick(env, deps); assert.equal(r.name, 'New name');
  const c=await call('umrah/save', {...U([{date:day(40)}]), id:a.id, version:1}); assert.deepEqual([c.status, c.code], [409, 'changed']); assert.equal((await call('umrah/save', U([{date:day(1)}, {date:day(1)}]))).row, 2); assert.equal((await call('umrah/save', U([]))).field, 'dates');
});
test('Umrah: a sales quotation gets the package cost from the server', async()=>{
  const {call, one}=await setup(), a=await call('umrah/save', U([{date:day(40), seats:9, prices:P(FAMILY)}])), q=await call('quotes/save', Q([line('u-adult', {type:'package', qty:2, sell:5000, cost:'', fresh:true, pick:{umrah:a.id, date:day(40), mode:'flight', sharing:'quad', pax:'adult'}})], {type:'tour', currency:'SAR'}), SALES); assert.ok(!secret(q)); const l=one('SELECT * FROM fd_quote_lines'); assert.deepEqual([l.cost, l.cost_currency, l.source], [4000, 'SAR', 'contract']);
});
test('Umrah: a linked departure takes its seats from Umrah & Visa Ops, once', async()=>{
  const {call, nc, db}=await setup(); db.exec(`CREATE TABLE uo_departures (id INTEGER PRIMARY KEY, client_id INTEGER, code TEXT, package TEXT, depart_date TEXT, return_date TEXT, status TEXT); CREATE TABLE uo_buses (id INTEGER PRIMARY KEY, client_id INTEGER, departure_id INTEGER, allocated INTEGER); CREATE TABLE uo_bookings (id INTEGER PRIMARY KEY, client_id INTEGER, bus_id INTEGER, seats INTEGER, status TEXT, hold_expires_at TEXT);
    INSERT INTO uo_departures VALUES (3,7,'D1','10 days','${day(10)}','${day(20)}','open'); INSERT INTO uo_buses VALUES (1,7,3,40),(2,7,3,10); INSERT INTO uo_bookings VALUES (1,7,1,5,'confirmed',''),(2,7,1,3,'hold','${day(2)}'),(3,7,1,9,'hold','2020'),(4,7,2,12,'confirmed',''),(5,7,1,4,'cancelled','')`);
  const o=await call('umrah/one?id=0'); assert.deepEqual([o.ops[0].left, o.ops[0].total], [32, 50]); const a=await call('umrah/save', U([{date:day(10), seats:500, departure_id:3, prices:P(FAMILY)}])); assert.equal(nc.U[0].seats, 32); nc.U[0].pilgrims='[{},{}]'; db.exec(`UPDATE fd_umrah SET due_at='x'`); assert.deepEqual((await call('umrah')).list[0].seats, {left:32, total:50, ops:true});
  await call('umrah/save', {...U([{date:day(10), departure_id:3, prices:P(FAMILY)}]), id:a.id, version:1}); assert.equal(nc.U[0].seats, 34); assert.equal((await call('umrah/remove', {id:a.id})).status, 409);          // the bot takes the 2 pilgrims off itself
});
test('Umrah: a package from before Fazil Desk opens with its own date and price; its PDF link reaches the bot; delete', async()=>{
  const {call, nc}=await setup(); nc.U.push({Id:4, client_id:'7', name:'Old', departure_date:day(5), return_date:day(9), seats:12, price_per_pax:3000, currency:'SAR', pilgrims:'[{}]'}); nc.next=9; const o=await call('umrah/one?id=4'); assert.deepEqual([o.version, o.data.dates[0].date, o.data.dates[0].free.left, o.prices[0].price], [0, day(5), 11, 3000]); assert.equal(nc.U[0].seats, 12);
  nc.U[0].pilgrims='[]'; const s=await call('umrah/save', {...U([{...o.data.dates[0], prices:o.prices}], {name:'Old'}), id:4, version:0}); assert.equal(s.version, 1); const f=new FormData(); f.append('file', new Blob(['%PDF-1.4']), 'a.pdf'); f.append('kind', 'umrah'); const d=(await call('files', f)).file; assert.equal((await call('umrah/pdf', {id:4, doc_id:d.doc_id})).synced, true); assert.match(nc.U[0].pdf_url, /fazil\/share/); assert.equal((await call('umrah/unlink', {doc_id:d.doc_id})).status, 200); assert.equal(nc.U[0].pdf_url, ''); assert.equal((await call('umrah/remove', {id:4})).status, 200); assert.equal(nc.U.length, 0);
});

test('a package PDF becomes a draft; nothing is saved but the PDF; a scan and a wrong answer are refused', async()=>{
  const {call, st, one}=await setup(), f=new FormData(); f.append('file', new Blob(['%PDF-1.4 old']), 'old.pdf'); f.append('kind', 'other'); const d=(await call('files', f)).file; st.read='```json\n{"name":"Kerala","destination":"Kochi","nights":"4 nights","currency":"inr","adult":"₹ 12,500","child":"","days":[{"title":"Arrival","text":"Boat","meals":["dinner","lies"]},{}],"inclusions":["Hotel"],"exclusions":[],"unclear":["Two prices"]}\n```';
  const r=await call('packages/read', {doc_id:d.doc_id}); assert.equal(r.status, 200); assert.deepEqual([r.draft.name, r.draft.nights, r.draft.currency, r.draft.sell_price, r.draft.child_price, r.draft.days.length, r.draft.days[0].meals, r.draft.unclear], ['Kerala', 4, 'INR', 12500, '', 1, ['dinner'], ['Two prices']]); assert.equal(one('SELECT COUNT(*) n FROM fd_packages').n, 0); assert.equal(one('SELECT COUNT(*) n FROM fd_files').n, 1);
  st.read='{"name":""}'; assert.equal((await call('packages/read', {doc_id:d.doc_id})).status, 422); assert.equal(fdParsePackage('sorry'), null); assert.equal((await call('packages/read', {doc_id:'zz'})).status, 404);
});
test('Travelled: once a day, only confirmed trips that are back, and the confirmation day is kept', async()=>{
  const {nc, env, deps, db, reports, st}=await setup(), T=(Id, x)=>({Id, client_id:'7', status:'confirmed', status_changed_at:'2026-01-02', return_date:day(-1), ...x}); nc.T.push(T(1), T(2, {return_date:today}), T(3, {return_date:''}), T(4, {status:'advance_paid'}), T(5, {status:'cancelled'}), T(6, {client_id:'8'}));
  assert.equal(await fdTravelledTick(env, deps), 1); assert.deepEqual(nc.T.map(t=>t.status), ['completed','confirmed','confirmed','advance_paid','cancelled','confirmed']); assert.equal(nc.T[0].status_changed_at, '2026-01-02'); nc.T.push(T(7)); assert.equal(await fdTravelledTick(env, deps), 0);
  st.quiet=true; nc.fail=()=>true; const tomorrow=new Date(Date.now()+864e5); assert.equal(await fdTravelledTick(env, deps, {now:tomorrow}), 0); assert.equal(reports.length, 1); await fdTravelledTick(env, deps, {now:tomorrow}); assert.equal(reports.length, 1); nc.fail=null; assert.equal(await fdTravelledTick(env, deps, {now:new Date(tomorrow.getTime()+37e5)}), 2);
  db.exec('UPDATE fd_settings SET enabled=0'); assert.equal(await fdTravelledTick(env, deps, {now:new Date(Date.now()+9*864e5)}), 0);
});
