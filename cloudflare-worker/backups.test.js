// backups.js — lead backups to R2. D1 = node:sqlite; R2 = an in-memory bucket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { bkIsDue, bkPruneDates, bkTick, bkStart, bkSaveSettings, bkSettings, bkRuns, bkHealth, bkPrune, uaeDay, BK_PAGE, bkCompare, bkVerify, bkReadClient, bkRestorePlan, bkRestoreBody } from './backups.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare};
}
function bucket(){
  const m=new Map();
  return {m,
    async put(k, v){ m.set(k, v instanceof Uint8Array?v:new TextEncoder().encode(String(v))); },
    async get(k){ const v=m.get(k); return v?{arrayBuffer:async()=>v.buffer.slice(v.byteOffset, v.byteOffset+v.byteLength)}:null; },
    async delete(keys){ for(const k of [].concat(keys)) m.delete(k); },
    async list({prefix='', delimiter}={}){
      const keys=[...m.keys()].filter(k=>k.startsWith(prefix)).sort();
      if(!delimiter) return {objects:keys.map(key=>({key})), truncated:false};
      const pre=new Set(keys.map(k=>{ const rest=k.slice(prefix.length); const i=rest.indexOf(delimiter); return i<0?null:prefix+rest.slice(0, i+1); }).filter(Boolean));
      return {objects:[], delimitedPrefixes:[...pre], truncated:false};
    }};
}
const ms=(iso)=>Date.parse(iso);

test('due once a day after the set time (UAE), only when auto is on', ()=>{
  const at=ms('2026-12-10T00:00:00Z');   // 04:00 UAE
  assert.equal(bkIsDue({auto:false, time:'03:30'}, null, at), false);
  assert.equal(bkIsDue({auto:true, time:'03:30'}, null, at), true);
  assert.equal(bkIsDue({auto:true, time:'05:00'}, null, at), false, 'before the set time');
  assert.equal(bkIsDue({auto:true, time:'03:30'}, {day:'2026-12-10'}, at), false, 'already ran today');
  assert.equal(bkIsDue({auto:true, time:'03:30'}, {day:'2026-12-09'}, at), true);
  assert.equal(uaeDay(ms('2026-12-09T21:00:00Z')), '2026-12-10', 'UAE date');
});

test('retention: 30 days of runs, then the first run of each month for 12 months', ()=>{
  const now=ms('2026-12-10T06:00:00Z');
  const days=['2026-12-10', '2026-11-12', '2026-11-10', '2026-11-03', '2026-11-01', '2026-10-15', '2026-10-02', '2026-01-05', '2025-11-01'];
  assert.deepEqual(bkPruneDates(days, now).sort(), ['2025-11-01', '2026-10-15', '2026-11-03'].sort());
});

test('a full backup over several ticks: every lead once, an unreadable account reported, the manifest', async ()=>{
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)}; const b=bucket();
  const leads7=Array.from({length:1200}, (_, i)=>({Id:i+1, ClientId:7, Name:'L'+(i+1), Phone:'91980000'+String(i).padStart(4, '0')}));
  const reports=[];
  let clock=ms('2026-12-10T00:00:00Z');
  const deps={bucket:b, listClients:async ()=>[{Id:7, client_name:'Acme'}, {Id:8, client_name:'Empty'}, {Id:9, client_name:'Broken'}],
    fetchLeads:async (cid, after, limit)=>{ clock+=8000; if(cid===9) throw new Error('NocoDB 503'); return cid===7?leads7.filter(l=>l.Id>after).slice(0, limit):[]; },
    report:async (t, e)=>reports.push(t+': '+e.message)};
  await bkStart(env, deps, {trigger:'manual', now:clock});
  let ticks=0, run;
  do{ run=await bkTick(env, deps, {now:()=>clock, budgetMs:15000}); ticks++; }while(run.status==='running' && ticks<20);
  assert.ok(ticks>1, 'spread over several ticks');
  assert.equal(run.status, 'done_with_errors');
  assert.equal(run.leads, 1200); assert.equal(run.clients_done, 3);
  const base=`leads/2026-12-10/r${run.id}`;
  const parts=[...b.m.keys()].filter(k=>k.startsWith(`${base}/client-7/`)).sort();
  assert.equal(parts.length, Math.ceil(1200/BK_PAGE));
  // Parts concatenated = one valid gzip with every lead once (what the admin download serves).
  const all=Buffer.concat(parts.map(k=>Buffer.from(b.m.get(k))));
  const ids=gunzipSync(all).toString().trim().split('\n').map(l=>JSON.parse(l).Id);
  assert.equal(ids.length, 1200); assert.equal(new Set(ids).size, 1200);
  const man=JSON.parse(new TextDecoder().decode(b.m.get(`${base}/manifest.json`)));
  assert.equal(man.leads, 1200);
  assert.deepEqual(man.clients.map(c=>[c.id, c.count]), [[7, 1200], [8, 0], [9, 0]]);
  assert.equal(man.clients[0].sha.length, parts.length);
  assert.match(man.errors[0].error, /NocoDB 503/);
  assert.match(reports[0], /1 account\(s\) not backed up/);
});

test('automatic: starts by itself when due, once a day; health goes stale after 26 h', async ()=>{
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)}; const b=bucket();
  const deps={bucket:b, listClients:async ()=>[{Id:7}], fetchLeads:async (cid, after)=>after?[]:[{Id:1, ClientId:7}]};
  const at=ms('2026-12-10T00:00:00Z');
  assert.equal(await bkTick(env, deps, {now:()=>at}), null, 'off by default');
  await bkSaveSettings(env, {auto:true, time:'03:30'});
  const st=await bkSettings(env);
  assert.equal(st.auto, true); assert.equal(st.time, '03:30');
  const run=await bkTick(env, deps, {now:()=>at});
  assert.equal(run.status, 'done'); assert.equal(run.trigger, 'auto'); assert.equal(run.leads, 1);
  assert.equal(await bkTick(env, deps, {now:()=>at+3600000}), null, 'not twice the same day');
  const last=(await bkRuns(env))[0];
  assert.equal(bkHealth({auto:true}, last, at+3600000).status, 'ok');
  assert.equal(bkHealth({auto:true}, last, at+27*3600000).status, 'fail');
  assert.equal(bkHealth({auto:false}, null).status, 'off');
  await assert.rejects(bkSaveSettings(env, {time:'3pm'}), /HH:MM/);
});

test('pruning removes whole old runs and keeps the monthly ones', async ()=>{
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)}; const b=bucket();
  for(const d of ['2026-12-09', '2026-10-01', '2026-10-20']) await b.put(`leads/${d}/r1/client-7/part-0001.ndjson.gz`, new Uint8Array([1]));
  await bkPrune(env, {bucket:b}, ms('2026-12-10T06:00:00Z'));
  assert.deepEqual([...b.m.keys()].map(k=>k.split('/')[1]).sort(), ['2026-10-01', '2026-12-09']);
});

// Runs one full backup to the end with these accounts → lead counts.
async function fullRun(env, b, counts, {clock, reports=[], tables=null}={}){
  const leads=Object.fromEntries(Object.entries(counts).map(([id, n])=>[id, Array.from({length:n}, (_, i)=>({Id:Number(id)*10000+i+1, ClientId:Number(id), Phone:'9198'+id+String(i).padStart(6, '0')}))]));
  const deps={bucket:b, listClients:async ()=>Object.keys(counts).map(id=>({Id:Number(id), client_name:'C'+id})),
    fetchLeads:async (cid, after, limit)=>(leads[cid]||[]).filter(l=>l.Id>after).slice(0, limit),
    report:async (t, e)=>reports.push(t+'\n'+e.message)};
  if(tables){ deps.d1Tables=async ()=>Object.keys(tables); deps.d1Read=async (t, after, limit)=>tables[t].filter(r=>r._rowid>after).slice(0, limit); }
  await bkStart(env, deps, {trigger:'auto', now:clock});
  let run, n=0; do{ run=await bkTick(env, deps, {now:()=>clock}); }while(run.status==='running' && ++n<50);
  return {run, deps, leads};
}

test('drop alert: fewer accounts / leads than the previous full backup names the accounts', async ()=>{
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)}; const b=bucket();
  const reports=[];
  await fullRun(env, b, {1:600, 2:300, 3:100, 4:80}, {clock:ms('2026-12-12T00:00:00Z'), reports});
  assert.equal(reports.filter(r=>/fewer leads/.test(r)).length, 0, 'first run: nothing to compare');
  const {run}=await fullRun(env, b, {1:600, 2:200, 4:0}, {clock:ms('2026-12-13T00:00:00Z'), reports});
  const alert=reports.find(r=>/fewer leads than the previous backup/.test(r));
  assert.ok(alert, reports.join(' | '));
  assert.match(alert, /no longer backed up: C3 #3 \(100 leads\)/);
  assert.match(alert, /now with no leads: C4 #4/);
  assert.match(alert, /far fewer leads: C2 #2 \(300 → 200 leads\)/);
  const last=(await bkRuns(env))[0];
  assert.equal(last.compare.alert, true);
  assert.equal(bkHealth({auto:true}, last, ms('2026-12-13T01:00:00Z')).status, 'warn');
  // A normal day (a few new leads) is not an alert.
  assert.equal(bkCompare({ids:[1], per:{1:{count:100}}}, {ids:[1], per:{1:{count:103}}}).alert, false);
});

test('a full run also copies every D1 table, 1,000 rows per file', async ()=>{
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)}; const b=bucket();
  const tables={clients_mirror:[{_rowid:1, id:1, row_json:'{}'}], lead_messages:Array.from({length:2500}, (_, i)=>({_rowid:i+1, lead_id:1, text:'m'+i}))};
  const {run}=await fullRun(env, b, {1:10}, {clock:ms('2026-12-13T00:00:00Z'), tables});
  assert.equal(run.status, 'done');
  const base=`leads/2026-12-13/r${run.id}/d1`;
  const parts=[...b.m.keys()].filter(k=>k.startsWith(base+'/lead_messages/')).sort();
  assert.equal(parts.length, 3);
  const rows=Buffer.concat(parts.map(k=>Buffer.from(b.m.get(k))));
  assert.equal(gunzipSync(rows).toString().trim().split('\n').length, 2500);
  assert.ok(b.m.has(base+'/clients_mirror/part-0001.ndjson.gz'));
  const r=(await bkRuns(env))[0];
  assert.deepEqual(r.d1.map(x=>[x.table, x.rows]), [['clients_mirror', 1], ['lead_messages', 2500]]);
});

test('restore check: one account read back — OK, and a damaged file is caught and reported', async ()=>{
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)}; const b=bucket();
  const reports=[];
  const {run, deps}=await fullRun(env, b, {5:1200}, {clock:ms('2026-12-13T00:00:00Z'), reports});
  const auto=(await bkSettings(env)).verify;
  assert.equal(auto?.ok, true, 'monthly check ran after the first full backup');
  assert.equal(auto.found, 1200);
  // Damage one file: the next check fails, says which, and alerts.
  const key=`leads/2026-12-13/r${run.id}/client-5/part-0002.ndjson.gz`;
  const bad=new Uint8Array(b.m.get(key)); bad[bad.length-5]^=0xff; b.m.set(key, bad);
  const v=await bkVerify(env, deps, {runId:run.id});
  assert.equal(v.ok, false); assert.match(v.detail, /file 2 is damaged/);
  assert.ok(reports.some(r=>/restore check failed/i.test(r)));
  assert.equal(bkHealth({auto:true, verify:v}, (await bkRuns(env))[0], ms('2026-12-13T01:00:00Z')).status, 'warn');
});

test('restore: only leads that are gone (not by Id, not by phone) come back, as new leads of that account', async ()=>{
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)}; const b=bucket();
  const {run, deps, leads}=await fullRun(env, b, {6:700}, {clock:ms('2026-12-13T00:00:00Z')});
  const backup=await bkReadClient(deps, run, 6);
  assert.equal(backup.length, 700);
  // Now: 690 still there, 1 merged into another lead (same phone, other Id), 9 deleted.
  const current=leads[6].slice(0, 690).concat([{Id:999999, Phone:leads[6][690].Phone}]);
  const plan=bkRestorePlan(backup.concat([{Id:5, Name:'no phone'}]), current);
  assert.equal(plan.missing.length, 9);
  assert.equal(plan.no_phone, 1);
  const body=bkRestoreBody({...plan.missing[0], CreatedAt:'x', nc_order:3, Tags:[{a:1}]}, 6);
  assert.equal(body.Id, undefined); assert.equal(body.CreatedAt, undefined); assert.equal(body.nc_order, undefined); assert.equal(body.Tags, undefined);
  assert.equal(body.ClientId, '6'); assert.equal(body.Phone, plan.missing[0].Phone);
});
