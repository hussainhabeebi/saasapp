// Fazil Desk fares (fazil-fares.js): seats, holds, expiry, what the bot is told. The bot's own reader is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fdHandleRoute, fdAdminChose, fdFaresTick } from './fazil-routes.js';
import { FF_SCHEMA } from './fazil-fares.js';
import { fdFareState, fdCleanFare } from './fazil.js';
import { ltPortalRows } from './live-travel-wa-menu.js';

const client={Id:7, authentik_email:'boss@x.com', ta_table_ids:'{"group_fares":"G","special_fares":"S"}', team_permissions:JSON.stringify({'chat@x.com':{modules:['chats']}})}, iso=ms=>new Date(Date.now()+ms).toISOString(), DAY=864e5;
async function setup(){
  const db=new DatabaseSync(':memory:'), rows={G:[], S:[]}, st={down:false, before:null, n:0};
  const prepare=sql=>{ let a=[]; const s={bind(...x){ a=x; return s; }, async run(){ const r=db.prepare(sql).run(...a); return {meta:{changes:Number(r.changes)}}; }, async all(){ return {results:db.prepare(sql).all(...a)}; }, async first(){ return db.prepare(sql).get(...a)||null; }}; return s; };
  const env={WORKER_BASE_URL:'https://w.test', DB:{prepare, async batch(l){ const o=[]; for(const s of l) o.push(await s.run()); return o; }}, ECOM_CATEGORY_MEDIA:{async put(){}, async get(){ return null; }, async delete(){}}};
  const nc=async(e, path, {method='GET', body}={})=>{
    const t=rows[path.split('/')[3]], hook=st.before; st.before=null; const late=method==='PATCH'&&hook?hook():null; await late; if(st.down) return new Response('{}', {status:503});
    if(method==='POST'){ const Id=++st.n; t.push({Id, ...body}); return Response.json({Id}); } const i=t.findIndex(r=>r.Id===body?.Id);
    if(method==='PATCH'){ if(i<0) return new Response('{}', {status:404}); Object.assign(t[i], body); return Response.json({}); } if(method==='DELETE'){ t.splice(i, 1); return Response.json({}); }
    const id=/\(Id,eq,(\d+)\)/.exec(path)?.[1], cid=/client_id,eq,(\d+)/.exec(path)[1]; return Response.json({list:t.filter(r=>String(r.client_id)===cid&&(!id||r.Id===Number(id)))}); };
  const deps={json:(d, status=200)=>Response.json(d, {status}), requireSession:async r=>{ const [cid, email]=(r.headers.get('who')||'').split('|'); return cid?{cid, email}:null; }, getClient:async()=>client, nccLatest:async()=>null, nc, columns:async()=>{}};
  const call=async(path, body, who='7|boss@x.com')=>{ const u=new URL('https://w.test/fazil/'+path), form=body instanceof FormData, r=await fdHandleRoute(new Request(u, {method:body?'POST':'GET', headers:who?{who}:{}, body:form?body:body&&JSON.stringify(body)}), env, deps, u); return {status:r.status, ...(await r.json())}; };
  await fdAdminChose(env, 7, 'fazil-desk');
  const fare=(x={})=>call('fares/save', {source:'group', from:'Dubai', to:'Kochi', price:650, currency:'AED', total:10, expires_at:iso(DAY), expires_day:iso(DAY).slice(0,10), departure_date:iso(9*DAY).slice(0,10), ...x});
  const book=(id, seats, x={})=>call('fares/book', {source:'group', id, name:'Aisha', seats, req:'r'+(++st.n), ...x}), one=async id=>(await call('fares')).list.find(f=>f.id===id), offered=()=>ltPortalRows('group_fares', rows.G);
  return {db, rows, st, call, fare, book, one, offered, tick:()=>fdFaresTick(env, deps), later:s=>db.prepare(s).run()};
}

test('every fares route refuses other accounts and logins without the travel module', async()=>{
  const {call}=await setup();
  for(const [p, b] of [['fares'], ['fares/seats?source=group&id=1'], ...['save','book','seat','close','remove','unlink'].map(x=>['fares/'+x, {id:1}])]) for(const [who, s] of [['', 401], ['8|a@b.c', 403], ['7|chat@x.com', 403]]) assert.equal((await call(p, b, who)).status, s, p);
});

test('two people booking the last seat: only one succeeds; the same press twice is one booking', async()=>{
  const {fare, book, one, call, offered}=await setup(), {id}=await fare({total:3}); await book(id, 2);
  const r=await Promise.all([book(id, 1), book(id, 1)]); assert.deepEqual(r.map(x=>x.status).sort(), [200, 409]); assert.match(r.find(x=>x.status===409).error, /No seats are left/);
  let f=await one(id); assert.deepEqual([f.booked, f.left, f.state], [3, 0, 'full']); assert.equal(offered().length, 0);
  const s=(await call(`fares/seats?source=group&id=${id}`)).list; await call('fares/seat', {id:s[0].id, action:'release'}); await call('fares/seat', {id:s[0].id, action:'release'});
  assert.equal((await one(id)).left, 1); assert.equal(offered()[0].fare.seats, 1);
  assert.equal((await book(id, 1, {req:'same'})).status, 200); assert.equal((await book(id, 1, {req:'same'})).status, 200); assert.equal((await one(id)).booked, 3);
});

test('the bot stops offering a fare after its exact time; a hold that runs out gives the seats back', async()=>{
  const {fare, book, one, call, offered, tick, later, rows}=await setup(), a=(await fare()).id, b=(await fare({total:4})).id;
  await book(b, 4, {hold_until:iso(3600e3)}); assert.deepEqual(offered().map(r=>r.id), [String(a)]); assert.equal(await tick(), 0);
  later(`UPDATE fd_fare_seats SET hold_until='2020-01-01T00:00:00.000Z'`); later(`UPDATE fd_fares SET due_at='2020-01-01T00:00:00.000Z' WHERE fare_id=${b}`);
  assert.equal((await one(b)).left, 4); assert.equal(await tick(), 1); assert.equal(rows.G[1].available_seats, 4); assert.equal(offered().length, 2);
  later(`UPDATE fd_fares SET expires_at='2020-01-01T00:00:00.000Z', due_at='2020-01-01T00:00:00.000Z' WHERE fare_id=${a}`);
  assert.equal((await book(a, 1)).error, 'This fare has expired.'); await tick(); assert.equal(rows.G[0].status, 'closed'); assert.deepEqual(offered().map(r=>r.id), [String(b)]); assert.equal(await tick(), 0);
  // The hold is over, others took the seats: it cannot become a booking.
  const h=await call(`fares/seats?source=group&id=${b}`); assert.equal(h.list.length, 0); await book(b, 3); assert.equal((await call('fares/seat', {id:1, action:'book'})).status, 409);
});

test('a hold becomes a booking even after the fare expired; a closed fare takes no bookings', async()=>{
  const {fare, book, one, call, later, offered}=await setup(), {id}=await fare(); await book(id, 2, {hold_until:iso(3600e3)});
  await call('fares/close', {source:'group', id, closed:true}); assert.equal(offered().length, 0); assert.match((await book(id, 1)).error, /closed/); await call('fares/close', {source:'group', id, closed:false}); assert.equal(offered()[0].fare.seats, 8);
  later(`UPDATE fd_fares SET expires_at='2020-01-01T00:00:00.000Z'`); const s=(await call(`fares/seats?source=group&id=${id}`)).list[0]; assert.equal((await call('fares/seat', {id:s.id, action:'book'})).status, 200); const f=await one(id); assert.deepEqual([f.booked, f.held, f.state], [2, 0, 'expired']);
  assert.equal((await call('fares/remove', {source:'group', id})).status, 409); await call('fares/seat', {id:s.id, action:'release'}); assert.equal((await call('fares/remove', {source:'group', id})).status, 200); assert.equal((await call('fares')).list.length, 0);
});

test('when the fare record cannot be written the booking stays and the next check copies it; an older number never wins', async()=>{
  const {fare, book, one, st, rows, tick, later}=await setup(), {id}=await fare();
  st.down=true; const r=await book(id, 4); assert.deepEqual([r.status, r.synced], [200, false]); st.down=false; assert.equal(rows.G[0].available_seats, 10); later(`UPDATE fd_fares SET due_at='2020-01-01T00:00:00.000Z'`); await tick(); assert.equal(rows.G[0].available_seats, 6);
  st.before=()=>book(id, 1); await book(id, 1); assert.equal(rows.G[0].available_seats, 4); assert.equal((await one(id)).left, 4);
});

test('a fare from before: typed seats are the total, another account\'s fare is refused, edits are checked', async()=>{
  const {rows, call, one, book, offered, later}=await setup(); rows.G.push({Id:50, client_id:'7', sector:'DXB - COK', fare_price:500, currency:'AED', available_seats:6, status:'available', video_url:'v'}, {Id:51, client_id:'8', sector:'A-B', available_seats:5});
  let f=await one(50); assert.deepEqual([f.from, f.to, f.total, f.left, f.version], ['DXB', 'COK', 6, 6, 0]); assert.equal((await book(51, 1)).status, 404); await book(50, 2);
  const edit=x=>call('fares/save', {source:'group', id:50, version:f.version, from:'DXB', to:'COK', price:520, currency:'AED', total:6, ...x});
  let r=await edit({total:1}); assert.deepEqual([r.status, r.field], [409, 'total']); assert.equal((await edit({total:20, expires_at:iso(DAY), expires_day:iso(DAY).slice(0,10)})).synced, true); assert.deepEqual([rows.G[0].available_seats, rows.G[0].fare_price, rows.G[0].video_url], [18, 520, 'v']); assert.match(offered()[0].detail, /Book by/);
  assert.equal((await edit({})).code, 'changed'); f=await one(50); assert.equal((await edit({total:''})).field, 'total'); assert.equal((await edit({price:0})).field, 'price'); assert.equal(rows.G[1].available_seats, 5);
});

test('the fare PDF gets a customer link; a new version keeps it; removing the PDF clears it for the bot', async()=>{
  const {call, fare, one, rows, offered}=await setup(), up=(x)=>{ const d=new FormData(); d.append('file', new Blob(['%PDF-1.4 x']), 'f.pdf'); for(const [k, v] of Object.entries(x)) d.append(k, v); return call('files', d); };
  const d=(await up({kind:'fare'})).file, {id}=await fare({doc_id:d.doc_id}); assert.equal(rows.G[0].pdf_url, d.link); assert.equal(offered()[0].media[0].url, d.link); assert.equal((await up({doc_id:d.doc_id})).file.link, d.link); assert.equal((await one(id)).file.version, 2);
  assert.equal((await fare({doc_id:'nope'})).status, 400); await call('fares/unlink', {doc_id:d.doc_id}); assert.equal(rows.G[0].pdf_url, ''); assert.equal((await one(id)).file, null);
});

test('states, checks and the migration', ()=>{
  const now='2027-01-01T10:00:00.000Z', s=x=>fdFareState({total:40, ...x}, now).state;
  assert.deepEqual([s({}), s({booked:34}), s({booked:30, held:10}), s({expires_at:now}), s({deadline:'2026-12-31'}), s({deadline:'2026-12-31', expires_at:'2027-01-02T00:00:00.000Z'}), s({departure:'2026-12-31'}), s({closed:true}), s({total:null}), s({total:3})], ['open','limited','full','expired','expired','open','expired','closed','open','open']);
  const ok={from:'A', to:'B', price:'10.5', currency:'aed', total:'5'}; assert.equal(fdCleanFare(ok).fields.fare_price, 10.5); for(const [k, v] of [['from',''],['to',''],['price','x'],['currency',''],['total','1.5'],['total','-1'],['departure_date','soon']]) assert.equal(fdCleanFare({...ok, [k]:v}).field, k);
  assert.equal(fdCleanFare({...ok, departure_date:'2027-02-02', return_date:'2027-02-01'}).field, 'return_date');
  const norm=x=>x.replace(/\s+/g,' ').trim(); assert.deepEqual(readFileSync(new URL('./migrations/0165_fazil_fares.sql', import.meta.url), 'utf8').replace(/^--.*$/gm,'').split(';').map(norm).filter(Boolean), FF_SCHEMA.map(norm));
});
