#!/usr/bin/env node
// Copies one client's SET-UP (never its customers) from production to staging, then adds
// made-up customers. Run on your computer from cloudflare-worker/ (Node 18+). docs/STAGING.md.
//
//   1. export  — reads production, cleans, writes a file you can check. READ-ONLY on production.
//      NOCODB_BASE=https://whizz.aiingo.com NOCODB_TOKEN=<a production token> \
//        node tools/staging-copy-client.mjs export --client 9 [--kmc]
//      Reads (GET only): that client's row, and the column lists of the base's tables (structure,
//      no rows). --kmc also reads its KMC settings, trips and departure batches from production D1
//      with `wrangler d1 execute … SELECT` (your wrangler login). Passengers, payments, leads,
//      chats are never read. Secrets are removed, outside-account links cleared and phone numbers
//      faked (staging-sanitize.js); the list of what was changed is printed.
//
//   2. push    — sends that file to the staging Worker (which cleans it again), optionally with
//      made-up customers:
//      STAGING_WORKER_URL=https://leadvyne-api-proxy-staging.<…>.workers.dev STAGING_ADMIN_KEY=<…> \
//        node tools/staging-copy-client.mjs push staging-client-9.json [--demo 20]
//
//   Also: demo --client 9 [--leads 20] · reset --client 9 [--all] · status
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {stagingSanitizeClient, stagingSanitize} from '../staging-sanitize.js';

const CLIENTS_TABLE='mxl33bg4wi70fqj';
const PROD_WORKER_HOSTS=['leadvyne-api-proxy.leadvyne.workers.dev'];
const [cmd, ...rest]=process.argv.slice(2);
const flag=(name, def=null)=>{ const i=rest.indexOf('--'+name); if(i<0) return def; const v=rest[i+1]; return v&&!v.startsWith('--')?v:true; };
const VALUE_FLAGS=new Set(['--client', '--out', '--demo', '--leads']);
const positional=rest.filter((a, i)=>!a.startsWith('--')&&!VALUE_FLAGS.has(rest[i-1]));
const die=m=>{ console.error('✖ '+m); process.exit(1); };
const say=m=>console.error(m);

// ── production: GET only ────────────────────────────────────────────────────────────────────────
async function prodGet(path){
  const base=String(process.env.NOCODB_BASE||'').replace(/\/+$/, ''), token=process.env.NOCODB_TOKEN;
  if(!base||!token) die('set NOCODB_BASE and NOCODB_TOKEN (production NocoDB; only read from)');
  if(/staging\.invalid/.test(base)) die('NOCODB_BASE is the staging placeholder; export reads from the production NocoDB');
  const r=await fetch(`${base}/${path}`, {method:'GET', headers:{'xc-token':token}});
  const t=await r.text();
  if(!r.ok) die(`production NocoDB answered ${r.status} for ${path.split('?')[0]}: ${t.slice(0, 200)}`);
  return JSON.parse(t);
}
function prodD1(sql, args){
  // Read-only: one SELECT, its arguments checked to be numbers.
  if(!/^SELECT\s/i.test(sql)||/;\s*\S/.test(sql)) die('internal: only SELECT is allowed');
  const q=sql.replace(/\?/g, ()=>{ const v=args.shift(); if(!Number.isInteger(v)) die('internal: bad argument'); return String(v); });
  // WRANGLER_BIN: another wrangler executable (default: npx wrangler@4).
  const [bin, ...pre]=process.env.WRANGLER_BIN?[process.env.WRANGLER_BIN]:['npx', '--yes', 'wrangler@4'];
  const out=execFileSync(bin, [...pre, 'd1', 'execute', 'leadvyne-d1', '--remote', '--json', '--command', q], {encoding:'utf8', stdio:['ignore', 'pipe', 'inherit']});
  const j=JSON.parse(out.slice(out.indexOf('[')));
  return j?.[0]?.results||[];
}

async function exportClient(){
  const id=Number(flag('client'));
  if(!Number.isInteger(id)||id<=0) die('--client <id> is required');
  say(`Reading client ${id} from production (read-only)…`);
  const row=await prodGet(`api/v2/tables/${CLIENTS_TABLE}/records/${id}`);
  if(!row?.Id) die(`client ${id} not found`);
  const {row:clean, report}=stagingSanitizeClient(row);
  // Table structure (column lists only) so staging's tables look like production's.
  const tables={};
  const meta=await prodGet(`api/v2/meta/tables/${CLIENTS_TABLE}`);
  const baseId=meta?.base_id;
  const list=baseId?(await prodGet(`api/v2/meta/bases/${baseId}/tables`))?.list||[]:[{id:CLIENTS_TABLE, title:meta?.title}];
  for(const t of list){
    if(!t?.id) continue;
    const m=t.id===CLIENTS_TABLE?meta:await prodGet(`api/v2/meta/tables/${t.id}`);
    tables[t.id]={title:m?.title||t.title, columns:(m?.columns||[]).map(c=>({title:c.title, uidt:c.uidt}))};
  }
  say(`  structure of ${Object.keys(tables).length} tables (no rows)`);
  const d1={};
  if(flag('kmc')){
    say('Reading KMC settings, trips and departure batches from production D1 (SELECT only)…');
    d1.kmc_settings=prodD1('SELECT client_id, json, updated_at, updated_by FROM kmc_settings WHERE client_id=?', [id]);
    d1.kmc_trips=prodD1('SELECT id, client_id, name, notes, status, created_at, created_by, updated_at, updated_by FROM kmc_trips WHERE client_id=?', [id]);
    d1.kmc_departures=prodD1('SELECT id, client_id, trip_id, code, depart_date, return_date, coordinator, status, capacity, notes, created_at, created_by, updated_at, updated_by FROM kmc_departures WHERE client_id=?', [id]);
    for(const r of d1.kmc_settings) r.json=stagingSanitize(r.json, report, 'kmc_settings', '');
    for(const t of ['kmc_trips', 'kmc_departures']) for(const r of d1[t]) for(const k of ['notes', 'coordinator']) if(typeof r[k]==='string') r[k]=stagingSanitize(r[k], report, `${t}.${k}`, k);
    say(`  ${d1.kmc_trips.length} trips, ${d1.kmc_departures.length} departure batches`);
  }
  // Default: cloudflare-worker/staging-exports/ (git-ignored: the file holds staff sign-in emails).
  const dir=fileURLToPath(new URL('../staging-exports/', import.meta.url));
  mkdirSync(dir, {recursive:true});
  const out=flag('out')||`${dir}staging-client-${id}.json`;
  writeFileSync(out, JSON.stringify({client:clean, tables, d1, exported_at:new Date().toISOString()}, null, 1));
  say(`\nCleaned before saving (${report.length}):`);
  for(const r of report) say(`  ${r.action.padEnd(8)} ${r.path}`);
  say(`\nKept for sign-in: ${clean.authentik_email||'(no owner email)'}${clean.team_emails?' + team: '+clean.team_emails:''}`);
  say(`\n✔ Wrote ${out}. Check it, then: node tools/staging-copy-client.mjs push ${out} --demo 20`);
}

// ── staging ─────────────────────────────────────────────────────────────────────────────────────
async function staging(path, body){
  const base=String(process.env.STAGING_WORKER_URL||'').replace(/\/+$/, ''), key=process.env.STAGING_ADMIN_KEY;
  if(!base) die('set STAGING_WORKER_URL (the staging Worker)');
  let host=''; try{ host=new URL(base).hostname; }catch(e){ die('STAGING_WORKER_URL is not a URL'); }
  if(PROD_WORKER_HOSTS.includes(host)||!(/staging/i.test(host)||host==='localhost'||host==='127.0.0.1')) die(`${host} doesn't look like the staging Worker: refusing`);
  const probe=await fetch(`${base}/staging/status`).catch(e=>die(`can't reach ${base}: ${e.message}`));
  const p=await probe.json().catch(()=>null);
  if(probe.headers.get('x-staging')!=='1'||p?.staging!==true) die(`${base} did not answer as the staging Worker (${probe.status}): refusing`);
  if(!key) die('set STAGING_ADMIN_KEY (the staging Worker secret)');
  const r=await fetch(`${base}${path}`, {method:body?'POST':'GET', headers:{'Content-Type':'application/json', 'X-Staging-Key':key}, body:body?JSON.stringify(body):undefined});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) die(`${path}: ${r.status} ${j.error||JSON.stringify(j)}`);
  return j;
}
async function push(){
  const file=positional[0];
  if(!file) die('push <file from export>');
  const bundle=JSON.parse(readFileSync(file, 'utf8'));
  const r=await staging('/staging/import', bundle);
  say(`✔ Client ${r.client?.Id} (${r.client?.client_name}) ${r.client?.created?'created':'updated'} on staging · ${r.structure} table structures · ${Object.entries(r.d1||{}).map(([k, v])=>`${v} ${k}`).join(', ')||'no KMC rows'}`);
  if(r.removed?.length) say(`  the staging Worker cleaned ${r.removed.length} more field(s): ${r.removed.map(x=>x.path).join(', ')}`);
  const n=flag('demo');
  if(n) await demo(r.client?.Id, n===true?20:Number(n));
}
async function demo(cid=Number(flag('client')), leads=Number(flag('leads'))||20){
  if(!cid) die('--client <id> is required');
  const r=await staging('/staging/demo', {client_id:cid, leads});
  say(`✔ Added ${r.leads} made-up customers${r.passengers?`, ${r.passengers} passengers with ${r.pending_payments} pending instalments`:''} to client ${cid} on staging`);
}
async function reset(){
  const cid=Number(flag('client'));
  if(!cid) die('--client <id> is required');
  const r=await staging('/staging/reset', {client_id:cid, all:flag('all')===true});
  say(`✔ Removed ${r.leads_removed} test customers of client ${cid}${r.client_removed?', and the client itself':''} from staging`);
}

const run={export:exportClient, push, demo:()=>demo(), reset, status:async()=>console.log(JSON.stringify(await staging('/staging/status'), null, 1))}[cmd];
if(!run){ say('usage: node tools/staging-copy-client.mjs export|push|demo|reset|status …  (see the top of this file)'); process.exit(cmd?1:0); }
await run();
