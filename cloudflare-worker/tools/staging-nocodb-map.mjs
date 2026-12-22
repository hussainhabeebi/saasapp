#!/usr/bin/env node
// Builds STAGING_NOCODB_TABLE_MAP for the staging Worker: production NocoDB table / base id →
// the id of the same table in the staging copy of the base. Tables are matched by name.
// Read-only: it only lists tables (NocoDB meta API); it changes nothing in either base.
//
// One-time setup (docs/STAGING.md): in NocoDB, duplicate the production base WITHOUT its data
// ("Duplicate base" → untick data), then run:
//
//   NOCODB_BASE=https://whizz.aiingo.com \
//   NOCODB_PROD_TOKEN=<token that can read the production base's tables> \
//   NOCODB_STAGING_TOKEN=<the staging-only token> \
//   PROD_BASE_IDS=p_prod1[,p_prod2] STAGING_BASE_IDS=p_stag1[,p_stag2] \
//   node tools/staging-nocodb-map.mjs > staging-map.json
//
// then: npx wrangler secret put STAGING_NOCODB_TABLE_MAP --config wrangler.staging.toml < staging-map.json
// It also checks that every table id written into the code (worker and frontend) is in the map,
// and that the staging token cannot open the production base.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const need=k=>{ const v=String(process.env[k]||'').trim(); if(!v){ console.error(`Set ${k}`); process.exit(2); } return v; };
const BASE=need('NOCODB_BASE').replace(/\/+$/,'');
const PROD_TOKEN=need('NOCODB_PROD_TOKEN'), STAGING_TOKEN=need('NOCODB_STAGING_TOKEN');
const prodBases=need('PROD_BASE_IDS').split(',').map(s=>s.trim()).filter(Boolean);
const stagingBases=need('STAGING_BASE_IDS').split(',').map(s=>s.trim()).filter(Boolean);
if(prodBases.length!==stagingBases.length){ console.error('PROD_BASE_IDS and STAGING_BASE_IDS must list the same number of bases, in the same order'); process.exit(2); }

async function tables(baseId, token){
  const r=await fetch(`${BASE}/api/v2/meta/bases/${encodeURIComponent(baseId)}/tables`, {headers:{'xc-token':token}});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(`${baseId}: HTTP ${r.status} ${d.msg||d.message||''}`), {status:r.status});
  return (d.list||[]).map(t=>({id:t.id, title:String(t.title||''), name:String(t.table_name||'')}));
}
const key=t=>t.title.trim().toLowerCase();

const map={};
const problems=[];
for(let i=0;i<prodBases.length;i++){
  const [p,s]=[prodBases[i],stagingBases[i]];
  if(p===s){ console.error(`${p} is listed as both production and staging`); process.exit(2); }
  const prod=await tables(p, PROD_TOKEN);
  const stag=await tables(s, STAGING_TOKEN);
  map[p]=s;
  const byTitle=new Map(stag.map(t=>[key(t),t]));
  for(const t of prod){
    const hit=byTitle.get(key(t));
    if(hit) map[t.id]=hit.id; else problems.push(`no staging table named "${t.title}" (production ${t.id}) in base ${s}`);
  }
  // The staging token must NOT open the production base: then an id missing from the map fails.
  try{ await tables(p, STAGING_TOKEN); problems.push(`the staging token can read the production base ${p} — give staging a NocoDB user that can open only the staging base`); }
  catch(e){ /* refused: good */ }
}

// Every NocoDB id written into the code should be in the map.
const here=path.dirname(fileURLToPath(import.meta.url));
const roots=[path.resolve(here,'..'), path.resolve(here,'../../frontend')];
const coded=new Set();
for(const dir of roots){
  for(const f of fs.readdirSync(dir)){
    if(!/\.(js|html)$/.test(f)||/\.test\.js$/.test(f)) continue;
    const s=fs.readFileSync(path.join(dir,f),'utf8');
    for(const m of s.matchAll(/['"`/=](m[a-z0-9]{14})(?=['"`/&?]|$)/g)) coded.add(m[1]);
  }
}
const prodIds=new Set(Object.keys(map));
const missing=[...coded].filter(id=>!prodIds.has(id));
// Ids in the code that are not tables of the listed production bases are reported, not fatal
// (they may be a client-specific table or an old id); check each one.
if(missing.length) problems.push(`ids in the code that are not in the map (check each): ${missing.join(', ')}`);

process.stdout.write(JSON.stringify(map)+'\n');
console.error(`Mapped ${Object.keys(map).length-prodBases.length} table(s) in ${prodBases.length} base(s).`);
if(problems.length){ console.error('\nCheck:\n- '+problems.join('\n- ')); process.exitCode=1; }
