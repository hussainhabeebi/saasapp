// STAGING ONLY — the staging Worker's own admin endpoints (worker-staging-entry.js).
// Production never loads this file.
//
//   GET  /staging/status            {staging:true} (with the key: what the staging database holds)
//   POST /staging/import            a client's cleaned settings (tools/staging-copy-client.mjs)
//   POST /staging/demo              made-up customers for a client
//   POST /staging/reset             removes a client's test customers (and, with all:true, the client)
//
// Every POST needs the header X-Staging-Key: <STAGING_ADMIN_KEY> (a secret of the staging Worker
// only). Imports accept settings and table structure, never customers: rows are taken only for
// the Clients table, and are cleaned again here (staging-sanitize.js) whatever the tool sent.
import {ncEmuEnsure, ncEmuSetColumns, ncEmuHandle, STAGING_NOCODB_ORIGIN} from './staging-nocodb-d1.js';
import {stagingSanitizeClient, stagingSanitize, fakePhone} from './staging-sanitize.js';

export const STAGING_CLIENTS_TABLE='mxl33bg4wi70fqj';
export const STAGING_LEADS_TABLE='mvg6rcw0ia5qqrx';
// Production D1 tables a copy may bring (a client's own trip set-up; no passengers or payments).
const D1_COPY={
  kmc_settings:['client_id', 'json', 'updated_at', 'updated_by'],
  kmc_trips:['id', 'client_id', 'name', 'notes', 'status', 'created_at', 'created_by', 'updated_at', 'updated_by'],
  kmc_departures:['id', 'client_id', 'trip_id', 'code', 'depart_date', 'return_date', 'coordinator', 'status', 'capacity', 'notes', 'created_at', 'created_by', 'updated_at', 'updated_by'],
};

const json=(d, status=200)=>new Response(JSON.stringify(d, null, 1), {status, headers:{'Content-Type':'application/json', 'Cache-Control':'no-store', 'X-Staging':'1'}});
function sameKey(a, b){
  a=String(a||''); b=String(b||'');
  if(!a||!b||a.length!==b.length) return false;
  let d=0; for(let i=0; i<a.length; i++) d|=a.charCodeAt(i)^b.charCodeAt(i);
  return d===0;
}
// The emulated NocoDB, called the way the Worker calls it.
const nc=(env, path, method='GET', body)=>ncEmuHandle(env.DB, new Request(`${STAGING_NOCODB_ORIGIN}/${path}`, {method, headers:{'Content-Type':'application/json'}, body:body===undefined?undefined:JSON.stringify(body)}))
  .then(async r=>({ok:r.ok, status:r.status, data:await r.json().catch(()=>null)}));
const iso=()=>new Date().toISOString();

export async function handleStagingAdmin(request, env){
  const u=new URL(request.url);
  if(!u.pathname.startsWith('/staging/')) return null;
  if(request.method==='OPTIONS') return new Response(null, {status:204});
  const keyed=!!env.STAGING_ADMIN_KEY&&sameKey(request.headers.get('X-Staging-Key'), env.STAGING_ADMIN_KEY);
  if(u.pathname==='/staging/status'&&request.method==='GET'){
    if(!keyed) return json({staging:true, data:'staging D1'});
    await ncEmuEnsure(env.DB);
    const tables=(await env.DB.prepare(`SELECT t.table_id, t.title, (SELECT COUNT(*) FROM stg_nc_rows r WHERE r.table_id=t.table_id) AS n FROM stg_nc_tables t ORDER BY t.title`).all()).results||[];
    const clients=(await nc(env, `api/v2/tables/${STAGING_CLIENTS_TABLE}/records?fields=Id,client_name,custom_dashboard&limit=1000`)).data?.list||[];
    return json({staging:true, data:'staging D1', clients, tables});
  }
  if(request.method!=='POST') return json({error:'Not found'}, 404);
  if(!env.STAGING_ADMIN_KEY) return json({error:'STAGING_ADMIN_KEY is not set on the staging Worker'}, 503);
  if(!keyed) return json({error:'Wrong or missing X-Staging-Key'}, 401);
  let body; try{ body=await request.json(); }catch(e){ return json({error:'Body must be JSON'}, 400); }
  try{
    if(u.pathname==='/staging/import') return json(await stagingImport(env, body));
    if(u.pathname==='/staging/demo') return json(await stagingDemo(env, body));
    if(u.pathname==='/staging/reset') return json(await stagingReset(env, body));
  }catch(e){ return json({error:String(e?.message||e)}, 400); }
  return json({error:'Not found'}, 404);
}

// ── Import: {client:{…row}, tables:{[id]:{title, columns}}, d1:{kmc_settings:[…], …}} ──────────
export async function stagingImport(env, b){
  await ncEmuEnsure(env.DB);
  const out={structure:0, client:null, removed:[], d1:{}};
  for(const [id, t] of Object.entries(b?.tables||{})){
    if(!/^[A-Za-z0-9_]{6,40}$/.test(id)) continue;
    await ncEmuSetColumns(env.DB, id, {title:t?.title, base_id:t?.base_id, columns:Array.isArray(t?.columns)?t.columns:[]});
    out.structure++;
  }
  if(b?.client){
    const {row, report}=stagingSanitizeClient(b.client);
    const id=Number(row.Id);
    if(!id) throw new Error('client.Id is required');
    const {CreatedAt, UpdatedAt, ...fields}=row;
    const exists=(await nc(env, `api/v2/tables/${STAGING_CLIENTS_TABLE}/records/${id}`)).ok;
    const r=await nc(env, `api/v2/tables/${STAGING_CLIENTS_TABLE}/records`, exists?'PATCH':'POST', {...fields, Id:id});
    if(!r.ok) throw new Error('could not save the client: '+JSON.stringify(r.data));
    // The Worker's D1 copy of the clients (clients-d1.js) is refreshed by its own sync; this makes
    // sign-in see the copy at once.
    try{ const {cmPut}=await import('./clients-d1.js'); await cmPut(env, {...fields, Id:id}); }catch(e){}
    out.client={Id:id, client_name:fields.client_name||'', created:!exists};
    out.removed=report;
  }
  for(const [table, cols] of Object.entries(D1_COPY)){
    const rows=b?.d1?.[table];
    if(!Array.isArray(rows)||!rows.length) continue;
    if(table.startsWith('kmc_')){ const {kmcEnsureSchema}=await import('./kmc-trips.js'); await kmcEnsureSchema(env); }
    const st=[];
    for(const raw of rows){
      const row={};
      for(const c of cols) if(raw[c]!==undefined) row[c]=raw[c];
      if(!Number(row.client_id)) continue;
      if(table==='kmc_settings'&&typeof row.json==='string') row.json=stagingSanitize(row.json, out.removed, 'kmc_settings', '');
      if(table!=='kmc_settings') for(const k of ['notes', 'coordinator']) if(typeof row[k]==='string') row[k]=stagingSanitize(row[k], out.removed, `${table}.${k}`, k);
      const keys=Object.keys(row);
      st.push(env.DB.prepare(`INSERT OR REPLACE INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(()=>'?').join(', ')})`).bind(...keys.map(k=>row[k]??null)));
    }
    for(let i=0; i<st.length; i+=50) await env.DB.batch(st.slice(i, i+50));
    out.d1[table]=st.length;
  }
  return out;
}

// ── Made-up customers ─────────────────────────────────────────────────────────────────────────
const FIRST=['Arjun', 'Anjali', 'Rahul', 'Meera', 'Nikhil', 'Divya', 'Akhil', 'Sneha', 'Vishnu', 'Lakshmi', 'Aswin', 'Fathima', 'Joel', 'Riya', 'Sanjay', 'Neha', 'Abhijith', 'Gopika', 'Hari', 'Ameena', 'Kiran', 'Devika', 'Rohan', 'Nandana'];
const LAST=['Nair', 'Menon', 'Pillai', 'Thomas', 'Kurian', 'Varghese', 'Joseph', 'Rahman', 'Krishnan', 'Das', 'George', 'Mathew', 'Iyer', 'Panicker', 'Kumar'];
const DEFAULT_STAGES=['new', 'contacted', 'qualified', 'itinerary_sent', 'negotiation', 'advance_pending', 'confirmed', 'lost'];
function rng(seed){ let s=seed>>>0||1; return ()=>((s=Math.imul(s^(s>>>15), 2246822507)^Math.imul(s^(s>>>13), 3266489909))>>>0)/4294967296; }

export async function stagingDemo(env, b){
  const cid=Number(b?.client_id);
  if(!cid) throw new Error('client_id is required');
  const n=Math.min(200, Math.max(1, Number(b?.leads)||20));
  const client=(await nc(env, `api/v2/tables/${STAGING_CLIENTS_TABLE}/records/${cid}`)).data;
  if(!client?.Id) throw new Error(`client ${cid} is not on staging yet: import it first`);
  let stages=DEFAULT_STAGES;
  try{
    const f=JSON.parse(client.flow_json||'{}');
    const ts=Array.isArray(f.travelStages)?f.travelStages.map(s=>typeof s==='string'?s:(s?.key||s?.id||s?.value)).filter(Boolean):[];
    if(ts.length) stages=ts;
  }catch(e){}
  const {kmcEnsureSchema, kmcSettings}=await import('./kmc-trips.js');
  await kmcEnsureSchema(env).catch(()=>{});
  const trips=((await env.DB.prepare(`SELECT id, name FROM kmc_trips WHERE client_id=?`).bind(cid).all().catch(()=>({results:[]}))).results)||[];
  const r=rng(cid*7919+n);
  const pick=a=>a[Math.floor(r()*a.length)];
  const now=Date.now();
  const leads=[];
  for(let i=0; i<n; i++){
    const name=`${pick(FIRST)} ${pick(LAST)}`;
    const at=new Date(now-Math.floor(r()*45)*86400000-Math.floor(r()*86400000)).toISOString();
    const stage=pick(stages);
    leads.push({ClientId:cid, Name:name, Phone:fakePhone(`${cid}-${i}-${name}`), Email:`${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
      Stage:stage, TravelStatus:stage, TravelStatusAt:at, Date:at, Source:'Staging demo', CreatedVia:'staging-demo',
      PaxCount:1+Math.floor(r()*5), DealValue:(1+Math.floor(r()*12))*5000, Destination:trips.length?pick(trips).name:pick(['Hampta Pass', 'Kedarkantha', 'Meesapulimala', 'Spiti Valley', 'Chembra Peak']),
      Notes:'Made-up customer (staging demo data)'});
  }
  const lr=await nc(env, `api/v2/tables/${STAGING_LEADS_TABLE}/records`, 'POST', leads);
  if(!lr.ok) throw new Error('could not add demo leads: '+JSON.stringify(lr.data));
  // Passengers + pending instalments on each copied departure batch (receipts are left for testers).
  let pax=0, payments=0;
  const deps=((await env.DB.prepare(`SELECT id FROM kmc_departures WHERE client_id=?`).bind(cid).all().catch(()=>({results:[]}))).results)||[];
  if(deps.length&&b?.passengers!==false){
    const sraw=await env.DB.prepare(`SELECT json FROM kmc_settings WHERE client_id=?`).bind(cid).first().catch(()=>null);
    const settings=kmcSettings(sraw?.json);
    const by='staging-demo';
    for(const d of deps){
      const k=2+Math.floor(r()*3);
      for(let j=0; j<k; j++){
        await env.DB.prepare(`INSERT INTO kmc_seq (client_id, kind, n) VALUES (?,?,1) ON CONFLICT(client_id, kind) DO UPDATE SET n=n+1`).bind(cid, 'booking').run();
        const seq=(await env.DB.prepare(`SELECT n FROM kmc_seq WHERE client_id=? AND kind='booking'`).bind(cid).first()).n;
        const name=`${pick(FIRST)} ${pick(LAST)}`, cost=(4+Math.floor(r()*10))*2500;
        const ins=await env.DB.prepare(`INSERT INTO kmc_passengers (client_id, booking_no, departure_id, name, phone, email, plan, package_cost, notes, status, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,'active',?,?,?,?)`)
          .bind(cid, `${settings.booking_prefix}-${String(seq).padStart(5, '0')}`, d.id, name, fakePhone(`${cid}-pax-${seq}`), `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`, 'Standard', cost, 'Made-up passenger (staging demo data)', iso(), by, iso(), by).run();
        pax++;
        const inst=settings.instalments?.[0]?.key||'advance';
        await env.DB.prepare(`INSERT INTO kmc_payments (client_id, passenger_id, instalment, amount, paid_on, method, reference, ref_key, status, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,'pending',?,?)`)
          .bind(cid, ins.meta.last_row_id, String(inst), Math.round(cost*0.3), iso().slice(0, 10), settings.methods?.[0]||'UPI', `DEMO${seq}`, `DEMO${seq}`, iso(), by).run();
        payments++;
      }
    }
  }
  return {client_id:cid, leads:leads.length, passengers:pax, pending_payments:payments, stages};
}

// ── Reset: a client's test customers (all:true also removes the client and its trips) ─────────
export async function stagingReset(env, b){
  const cid=Number(b?.client_id);
  if(!cid) throw new Error('client_id is required');
  await ncEmuEnsure(env.DB);
  const del=await env.DB.prepare(`DELETE FROM stg_nc_rows WHERE table_id=? AND CAST(json_extract(data, '$.ClientId') AS INTEGER)=?`).bind(STAGING_LEADS_TABLE, cid).run();
  const out={client_id:cid, leads_removed:Number(del.meta?.changes)||0};
  // Fast Leads' D1 copy of those leads.
  try{ await env.DB.prepare(`DELETE FROM leads_d1 WHERE client_id=?`).bind(cid).run(); }catch(e){}
  for(const t of ['kmc_payments', 'kmc_groups', 'kmc_group_members', 'kmc_group_payments', 'kmc_payment_splits', 'kmc_pax_types', 'kmc_pax_rooms', 'kmc_group_rates', 'kmc_moves', 'kmc_acc_links', 'kmc_passengers', 'kmc_expenses', 'kmc_audit']){ try{ await env.DB.prepare(`DELETE FROM ${t} WHERE client_id=?`).bind(cid).run(); }catch(e){} }
  if(b?.all===true){
    for(const t of ['kmc_departures', 'kmc_trips', 'kmc_settings', 'kmc_seq']){ try{ await env.DB.prepare(`DELETE FROM ${t} WHERE client_id=?`).bind(cid).run(); }catch(e){} }
    await env.DB.prepare(`DELETE FROM stg_nc_rows WHERE table_id=? AND id=?`).bind(STAGING_CLIENTS_TABLE, cid).run();
    try{ const {cmDelete}=await import('./clients-d1.js'); await cmDelete(env, cid); }catch(e){}
    out.client_removed=true;
  }
  return out;
}
