// Fazil Desk library and packages (fazil-library.js): versions, links, policies, day plans, access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fdHandleRoute, fdAdminChose, fdSharedBlob } from './fazil-routes.js';
import { FL_SCHEMA } from './fazil-library.js';
import { fdArrange, fdCleanPackage, fdFileType } from './fazil.js';

const PDF='%PDF-1.4 ', JPG='\xFF\xD8\xFF\xE0', bytes=s=>Uint8Array.from(s, c=>c.charCodeAt(0));
const client={Id:7, authentik_email:'boss@x.com', team_permissions:JSON.stringify({'chat@x.com':{role:'agent', modules:['chats']}})};
async function setup(){
  const db=new DatabaseSync(':memory:'), box=new Map();
  const prepare=sql=>{ let a=[]; const st={bind(...x){ a=x; return st; }, async run(){ const r=db.prepare(sql).run(...a); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; }, async all(){ return {results:db.prepare(sql).all(...a)}; }, async first(){ return db.prepare(sql).get(...a)||null; }}; return st; };
  const env={GEMINI_API_KEY:'k', WORKER_BASE_URL:'https://w.test', DB:{prepare, async batch(l){ db.exec('BEGIN'); try{ const o=[]; for(const s of l) o.push(await s.run()); db.exec('COMMIT'); return o; }catch(e){ db.exec('ROLLBACK'); throw e; } }},
    ECOM_CATEGORY_MEDIA:{async put(k, v){ box.set(k, v); }, async get(k){ return box.has(k)?{body:box.get(k), arrayBuffer:async()=>box.get(k).buffer}:null; }, async delete(k){ box.delete(k); }}};
  const state={ai:''}, deps={json:(d, status=200)=>Response.json(d, {status}), requireSession:async r=>{ const [cid, email]=(r.headers.get('who')||'').split('|'); return cid?{cid, email}:null; }, getClient:async()=>client, nccLatest:async()=>null, ai:async()=>({text:state.ai})};
  const call=async(path, {who='7|boss@x.com', body, form}={})=>{ const u=new URL('https://w.test/fazil/'+path), fd=form&&new FormData(); if(form) for(const [k, v] of Object.entries(form)) k==='file'?fd.append(k, new Blob([bytes(v)]), 'Kerala tour.pdf'):fd.append(k, v);
    const r=await fdHandleRoute(new Request(u, {method:body||form?'POST':'GET', headers:who?{who}:{}, body:fd||(body&&JSON.stringify(body))}), env, deps, u); return {status:r.status, headers:r.headers, data:/json/.test(r.headers.get('Content-Type'))?await r.json():await r.text()}; };
  await fdAdminChose(env, 7, 'fazil-desk'); return {db, box, env, call, state};
}

test('every route refuses another account and a login without the travel module', async()=>{
  const {call}=await setup();
  for(const p of ['files', 'files/versions?doc_id=a', 'files/get?id=1', 'policies', 'packages', 'packages/one?id=1']){
    assert.equal((await call(p, {who:''})).status, 401, p); assert.equal((await call(p, {who:'8|a@b.c'})).data.code, 'fd_not_enabled', p); assert.equal((await call(p, {who:'7|chat@x.com'})).status, 403, p);
  }
  for(const p of ['files/remove', 'files/rename', 'policies', 'packages/save', 'packages/remove', 'packages/arrange']) assert.equal((await call(p, {who:'8|a@b.c', body:{id:1}})).status, 403, p);
});

test('a replaced document becomes the current one everywhere; old versions stay for staff; a removed one is gone', async()=>{
  const {call, box, env}=await setup();
  const a=(await call('files', {form:{file:PDF+'one', kind:'package', owner_id:'5'}})).data.file; assert.equal(a.name, 'Kerala tour'); assert.equal(a.version, 1); assert.match(a.link, /^https:\/\/w\.test\/fazil\/share\/[0-9a-f]{32}\.pdf$/);
  const path=a.link.split('/fazil/')[1];
  const b=(await call('files', {form:{file:PDF+'two', doc_id:a.doc_id}})).data.file; assert.deepEqual([b.version, b.link, b.owner_id, b.kind], [2, a.link, 5, 'package']);
  const open=await call(path, {who:''}); assert.equal(open.data, PDF+'two'); assert.equal(open.headers.get('Cache-Control'), 'no-cache');
  assert.equal(await (await fdSharedBlob(env, a.link)).text(), PDF+'two'); assert.equal(await fdSharedBlob(env, 'https://example.com/a.pdf'), null);   // what the bot sends
  const v=(await call('files/versions?doc_id='+a.doc_id)).data.list; assert.deepEqual(v.map(x=>[x.version, x.current]), [[2, true], [1, false]]);
  assert.equal((await call('files/get?id='+a.id)).data, PDF+'one');
  const l=(await call('files')).data.list; assert.equal(l.length, 1); assert.equal(l[0].versions, 2); assert.equal((await call('packages')).data.by[5].pdf.version, 2);
  await call('files/remove', {body:{doc_id:a.doc_id}}); assert.equal((await call(path, {who:''})).status, 404); assert.equal((await call('files/get?id='+a.id)).status, 404); assert.equal(box.size, 2);
});

test('an internal document never gets a link; the real file type decides', async()=>{
  const {call, db}=await setup();
  const f=(await call('files', {form:{file:PDF, kind:'other'}})).data.file; assert.equal(f.link, '');
  db.prepare(`UPDATE fd_files SET share_token=? WHERE id=?`).run('a'.repeat(32), f.id); assert.equal((await call('share/'+'a'.repeat(32), {who:''})).status, 404);
  assert.equal((await call('files', {form:{file:'<html>', kind:'package'}})).status, 415); assert.equal((await call('files', {form:{file:JPG, kind:'package'}})).status, 415); assert.equal((await call('files', {form:{file:PDF, kind:'photo'}})).status, 415);
  assert.equal((await call('files', {form:{file:PDF, kind:'nonsense'}})).status, 400); assert.equal((await call('files', {form:{file:JPG, kind:'photo'}})).data.file.link, '');
  assert.equal((await call('files')).data.list.length, 1); assert.equal(fdFileType(bytes('GIF89a')), null);
});

test('a day plan comes back whole; a teammate\'s save is not overwritten; only own photos', async()=>{
  const {call}=await setup(), p=(await call('files', {form:{file:JPG, kind:'photo'}})).data.file.id;
  const day={title:'Kochi', text:'Fort Kochi\nBoat', stay:'Hotel A', meals:['breakfast','dinner'], photos:[p], price:350.5}, data={days:[day, {...day, title:'Rest', photos:[], price:null}], policies:[{type:'refund', title:'Refund', text:'7 days'}], show_day_price:true};
  assert.equal((await call('packages/save', {body:{id:5, version:0, data}})).data.version, 1);
  const one=(await call('packages/one?id=5')).data; assert.deepEqual([one.data, one.version], [data, 1]);
  assert.equal((await call('packages/save', {body:{id:5, version:1, data}})).data.version, 2);
  const late=await call('packages/save', {body:{id:5, version:1, data}}); assert.deepEqual([late.status, late.data.code, late.data.by], [409, 'changed', 'boss@x.com']); assert.equal((await call('packages/save', {body:{id:5, version:0, data}})).status, 409);
  assert.equal((await call('packages/save', {body:{id:6, data:{days:[{photos:[999]}]}}})).status, 400);
  await call('packages/remove', {body:{id:5}}); assert.equal((await call('packages/one?id=5')).data.version, 0);
  assert.deepEqual(fdCleanPackage({days:[{price:''}, {price:0}, {price:-4}, {price:'x'}], show_day_price:'yes'}), {days:[null, 0, null, null].map(price=>({title:'', text:'', stay:'', meals:[], photos:[], price})), policies:[], show_day_price:false});
});

test('policies: a template can be changed and removed', async()=>{
  const {call}=await setup(), t={type:'cancellation', title:'Standard', text:'48 hours'}, id=(await call('policies', {body:t})).data.id;
  await call('policies', {body:{...t, id, text:'72 hours'}}); assert.equal((await call('policies')).data.list[0].text, '72 hours');
  assert.equal((await call('policies', {body:{...t, type:'x'}})).status, 400); await call('policies', {body:{id, remove:true}}); assert.deepEqual((await call('policies')).data.list, []);
});

test('AI may only arrange the places that were entered', async()=>{
  const {call, state}=await setup(), places=['Munnar', 'Fort Kochi', 'Tea Museum'];
  assert.match((await call('packages/arrange', {body:{places:[' '], days:2}})).data.error, /Enter the places first/);
  state.ai='```json\n[[2],[1,3]]\n```'; assert.deepEqual((await call('packages/arrange', {body:{places, days:2}})).data.days, [['Fort Kochi'], ['Munnar', 'Tea Museum']]);
  for(const x of ['[[1,2],[4]]', '[[1,2],[2,3]]', '[[1],[2]]', '[[1,2,3]]', '[["Athirappilly"],[1]]', 'sorry', '{"days":3}']) assert.equal(fdArrange(places, 2, x), null, x);
  state.ai='[[1,2],[4]]'; assert.equal((await call('packages/arrange', {body:{places, days:2}})).status, 502);
});

test('the migration and the tables the Worker creates are the same', ()=>{ const sql=readFileSync(new URL('./migrations/0164_fazil_library.sql', import.meta.url), 'utf8'); assert.equal((sql.match(/^CREATE/gm)||[]).length, FL_SCHEMA.length); for(const s of FL_SCHEMA) assert.ok(sql.includes(s+';')); });
