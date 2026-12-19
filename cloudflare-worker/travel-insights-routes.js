/* ── /travel-insights/* — travel agency accounts only. Everything is read from / written to D1. ──
   GET    /travel-insights/profile?lead_id=        customer card: code, phone (+country, Not Saved),
                                                   route (+destination country), travel date, lowest
                                                   fare, WhatsApp times, follow-ups
   PATCH  /travel-insights/profile                 {lead_id, saved?, name?, lowest_fare?, fare_currency?, fare_note?, photo_url?}
   POST   /travel-insights/photo                   multipart {lead_id, file} → R2, sets photo_url
   GET    /travel-insights/photo/<key>             public (unguessable key) so <img> can load it
   GET    /travel-insights/chips?lead_ids=1,2,…    {lead_id: {code, flag, saved, awaiting}} for list rows
   GET    /travel-insights/countries?from&to&by=phone|destination&country=
   GET    /travel-insights/list?from&to&day&by&country&limit&format=csv
   GET    /travel-insights/followups?lead_id&status&from&to
   POST   /travel-insights/followups               {lead_id, due_at, note?, assignee?}
   PATCH  /travel-insights/followups/<id>          {status:'done'|'cancelled'} or {due_at, note, assignee}
   POST   /travel-insights/sync                    catch up now (owner/admin)
   deps = {json, requireSession, getClientById, isTravel(c), seesAll(c,email), routeCodes(text), bucket(env)} ── */
import { tiEnsure, tiGet, tiUpsert, tiDecorate, tiSyncClient, tiCountrySummary, tiCountryList, tiAddFollowup, tiListFollowups, tiUpdateFollowup, tiCustomerCode } from './travel-insights.js';

const PHOTO_KEY=/^tiphoto\/\d+\/[a-f0-9]{32}\.(?:jpg|png|webp)$/;
const PHOTO_TYPES={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};

export function tiCsv(rows){
  const cols=[['customer_code','Customer code'],['name','Name'],['phone_display','Phone'],['phone_country','Phone country'],['saved','Saved'],
    ['route','Route'],['origin','From'],['destination','To'],['dest_country','Destination country'],['travel_date','Travel date'],['return_date','Return date'],
    ['enquiry_type','Enquiry type'],['stage','Stage'],['owner','Owner'],['lowest_fare','Lowest fare'],['fare_currency','Currency'],
    ['first_in_at','First message'],['last_in_at','Customer last wrote'],['last_out_at','Team last replied'],['first_reply_secs','First reply (sec)'],['created_day','Enquiry date']];
  const q=v=>{ const s=v==null?'':String(v); return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s; };
  return [cols.map(c=>c[1]).join(','), ...rows.map(r=>cols.map(([k])=>q(k==='saved'?(r.saved?'Yes':'Not Saved'):r[k])).join(','))].join('\n');
}

export async function tiHandleRoute(request, env, deps, ctx){
  const url=new URL(request.url), path=url.pathname, m=request.method;
  const {json}=deps;
  // Public photo (the key is 32 random hex characters).
  if(m==='GET'&&path.startsWith('/travel-insights/photo/')){
    const key=decodeURIComponent(path.slice('/travel-insights/photo/'.length));
    const b=deps.bucket(env);
    if(!PHOTO_KEY.test(key)||!b) return json({error:'Not found'},404);
    const obj=await b.get(key); if(!obj) return json({error:'Not found'},404);
    const h=new Headers(); obj.writeHttpMetadata(h); h.set('Cache-Control','private, max-age=86400'); h.set('X-Content-Type-Options','nosniff');
    return new Response(obj.body,{headers:h});
  }
  const payload=await deps.requireSession(request, env);
  if(!payload) return json({error:'Invalid or expired session'},401);
  const c=await deps.getClientById(env, payload.cid);
  if(!c) return json({error:'Client not found'},404);
  if(!deps.isTravel(c)) return json({error:'Travel Insights is for travel agency accounts.'},403);
  if(!env.DB) return json({error:'D1 is not set up on this server.'},503);
  await tiEnsure(env);
  const cid=Number(payload.cid), email=String(payload.email||'').toLowerCase();
  const all=deps.seesAll(c, payload.email);
  const prefix=String(c.travel_code_prefix||'LV');
  const q=Object.fromEntries(url.searchParams);
  // A teammate without full access only sees enquiries they own.
  const mine=r=>all||!r||!r.owner||String(r.owner).toLowerCase()===email;

  if(path==='/travel-insights/profile'&&m==='GET'){
    const leadId=Number(q.lead_id); if(!leadId) return json({error:'lead_id required'},400);
    await tiSyncClient(env, cid, deps, {leadBatch:50, msgBatch:500, prefix}).catch(e=>console.error('[travel-insights] sync', e.message));
    let row=await tiGet(env, cid, leadId);
    if(!row){
      // Not in Fast Leads yet: start the row from what the dashboard already knows.
      row=await tiUpsert(env, cid, leadId, {}, {phone:String(q.phone||''), createdAt:String(q.created_at||''), prefix});
    }
    if(!mine(row)) return json({error:'Not your enquiry'},403);
    const followups=await tiListFollowups(env, cid, {leadId});
    return json({ok:true, profile:tiDecorate(row), followups});
  }
  if(path==='/travel-insights/profile'&&m==='PATCH'){
    const b=await request.json().catch(()=>({}));
    const leadId=Number(b.lead_id); if(!leadId) return json({error:'lead_id required'},400);
    const row=await tiGet(env, cid, leadId)||await tiUpsert(env, cid, leadId, {}, {phone:String(b.phone||''), prefix});
    if(!mine(row)) return json({error:'Not your enquiry'},403);
    const patch={};
    if(b.saved!==undefined) patch.saved=b.saved?1:0;
    if(b.name!==undefined) patch.name=String(b.name||'').trim().slice(0,120);
    if(b.photo_url!==undefined) patch.photo_url=String(b.photo_url||'').slice(0,500);
    if(b.lowest_fare!==undefined){
      const a=Number(b.lowest_fare);
      if(b.lowest_fare===''||b.lowest_fare===null){ patch.lowest_fare=null; patch.fare_currency=''; patch.fare_note=''; patch.fare_at=''; }
      else if(!(a>0)) return json({error:'Enter the fare as a number'},400);
      else{ patch.lowest_fare=a; patch.fare_currency=String(b.fare_currency||'AED').toUpperCase().slice(0,3); patch.fare_note=String(b.fare_note||'').slice(0,200); patch.fare_at=new Date().toISOString(); }
    }
    if(b.travel_date!==undefined){ const d=String(b.travel_date||''); if(d&&!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({error:'Travel date must be YYYY-MM-DD'},400); patch.travel_date=d; }
    const out=await tiUpsert(env, cid, leadId, patch);
    return json({ok:true, profile:tiDecorate(out)});
  }
  if(path==='/travel-insights/photo'&&m==='POST'){
    const b=deps.bucket(env); if(!b) return json({error:'Photo storage is not set up on this server.'},503);
    const form=await request.formData().catch(()=>null);
    const file=form?.get('file'), leadId=Number(form?.get('lead_id'));
    if(!leadId) return json({error:'lead_id required'},400);
    if(!file||typeof file==='string') return json({error:'Choose a photo.'},400);
    const mime=String(file.type||'').split(';')[0].toLowerCase(), ext=PHOTO_TYPES[mime];
    if(!ext) return json({error:'Use a JPG, PNG or WebP photo.'},400);
    if(file.size>3*1048576) return json({error:'Photo is too large — max 3 MB.'},400);
    const row=await tiGet(env, cid, leadId)||await tiUpsert(env, cid, leadId, {}, {prefix});
    if(!mine(row)) return json({error:'Not your enquiry'},403);
    const rand=Array.from(crypto.getRandomValues(new Uint8Array(16)), x=>x.toString(16).padStart(2,'0')).join('');
    const key=`tiphoto/${cid}/${rand}.${ext}`;
    await b.put(key, await file.arrayBuffer(), {httpMetadata:{contentType:mime}});
    const base=String(env.WORKER_BASE_URL||url.origin).replace(/\/$/,'');
    const out=await tiUpsert(env, cid, leadId, {photo_url:`${base}/travel-insights/photo/${key}`});
    return json({ok:true, profile:tiDecorate(out)});
  }
  if(path==='/travel-insights/chips'&&m==='GET'){
    const ids=String(q.lead_ids||'').split(',').map(Number).filter(Boolean).slice(0,300);
    if(!ids.length) return json({ok:true, chips:{}});
    const rows=(await env.DB.prepare(`SELECT * FROM travel_enquiries WHERE client_id=? AND lead_id IN (${ids.map(()=>'?').join(',')})`).bind(cid,...ids).all()).results||[];
    const chips={};
    for(const r of rows){ if(!mine(r)) continue; const d=tiDecorate(r); chips[r.lead_id]={code:d.customer_code, flag:d.phone_flag, country:d.phone_country, saved:!!d.saved, awaiting:d.awaiting_reply, dest:d.dest_country, dest_flag:d.dest_flag, travel_date:d.travel_date, photo:d.photo_url}; }
    return json({ok:true, chips});
  }
  if(path==='/travel-insights/countries'&&m==='GET'){
    if(!all) return json({error:'Country analytics is for the account owner and admins.'},403);
    return json({ok:true, ...(await tiCountrySummary(env, cid, q))});
  }
  if(path==='/travel-insights/list'&&m==='GET'){
    const r=await tiCountryList(env, cid, q);
    r.rows=r.rows.filter(mine); r.count=r.rows.length;
    if(q.format==='csv') return new Response(tiCsv(r.rows),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="enquiries-${q.country||'all'}-${r.from}-${r.to}.csv"`}});
    return json({ok:true, ...r});
  }
  if(path==='/travel-insights/followups'&&m==='GET'){
    let rows=await tiListFollowups(env, cid, {leadId:q.lead_id, status:q.status, from:q.from, to:q.to});
    if(!all) rows=rows.filter(f=>!f.assignee||String(f.assignee).toLowerCase()===email);
    return json({ok:true, followups:rows});
  }
  if(path==='/travel-insights/followups'&&m==='POST'){
    const b=await request.json().catch(()=>({}));
    if(!Number(b.lead_id)) return json({error:'lead_id required'},400);
    const out=await tiAddFollowup(env, cid, b.lead_id, b, email);
    if(out.error) return json(out,400);
    return json({ok:true, followup:out});
  }
  const fm=/^\/travel-insights\/followups\/(\d+)$/.exec(path);
  if(fm&&m==='PATCH'){
    if(!all){
      const f=await env.DB.prepare(`SELECT assignee FROM travel_followups WHERE client_id=? AND id=?`).bind(cid,Number(fm[1])).first();
      if(f&&f.assignee&&String(f.assignee).toLowerCase()!==email) return json({error:'This follow-up belongs to a teammate'},403);
    }
    const out=await tiUpdateFollowup(env, cid, fm[1], await request.json().catch(()=>({})));
    if(out?.error) return json(out,400);
    return json({ok:true, followup:out});
  }
  if(path==='/travel-insights/sync'&&m==='POST'){
    if(!all) return json({error:'Only the account owner or an admin can do this.'},403);
    let total={leads:0,messages:0,fares:0};
    for(let i=0;i<5;i++){ const r=await tiSyncClient(env, cid, deps, {prefix}); for(const k in total) total[k]+=r[k]; if(!r.leads&&!r.messages&&!r.fares) break; }
    return json({ok:true, ...total});
  }
  return json({error:'Not found'},404);
}

// Cron helpers (worker.js scheduled()).
export async function tiSyncAllTravelClients(env, clients, deps){
  let n=0;
  for(const c of clients){
    if(!deps.isTravel(c)) continue;
    try{ await tiSyncClient(env, Number(c.Id), deps, {prefix:String(c.travel_code_prefix||'LV')}); n++; }
    catch(e){ console.error('[travel-insights] sync failed for', c.Id, e.message); }
  }
  return n;
}
export { tiCustomerCode };
