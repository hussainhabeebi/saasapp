// Fazil Desk: once a day, confirmed trips whose return date has passed become Travelled ("completed" in Trips).
// Only for accounts that use Fazil Desk. A trip without a return date is left alone: nobody knows when it ends.
// The day of the last status change is kept, because Home counts a sale in the month it was confirmed.
const day=v=>String(v||'').slice(0,10), parse=(s, d)=>{ try{ return JSON.parse(s)||d; }catch(e){ return d; } };
const ISO=/^\d{4}-\d{2}-\d{2}$/;

export async function fdTravelledTick(env, deps, {now=new Date(), limit=20}={}){
  if(!env.DB) return 0; const today=now.toISOString().slice(0,10); let list, done=0;
  try{ list=(await env.DB.prepare(`SELECT client_id FROM fd_settings WHERE enabled=1 AND COALESCE(json_extract(data_json,'$.travelled_next'),'')<=? LIMIT ?`).bind(now.toISOString(), limit).all()).results||[]; }
  catch(e){ if(/no such table/i.test(e.message)) return 0; throw e; }
  for(const {client_id:cid} of list){
    // The next run is written first, so two runs at once never do the same account. After a problem it is tried again in an hour.
    const next=v=>env.DB.prepare(`UPDATE fd_settings SET data_json=json_set(data_json,'$.travelled_next',?) WHERE client_id=?`).bind(v, cid).run(), at=n=>new Date(now.getTime()+n).toISOString();
    const mine=await env.DB.prepare(`UPDATE fd_settings SET data_json=json_set(data_json,'$.travelled_next',?) WHERE client_id=? AND COALESCE(json_extract(data_json,'$.travelled_next'),'')<=?`).bind(at(864e5).slice(0,10)+'T00:05:00.000Z', cid, now.toISOString()).run();
    if(!mine.meta.changes) continue;
    try{
      const c=await deps.getClient(env, cid), table=parse(c?.ta_table_ids||'{}', {}).bookings; if(!table) continue;
      const u=`api/v2/tables/${encodeURIComponent(table)}/records`, due=[];
      for(let off=0; off<5000; off+=200){
        const r=await deps.nc(env, `${u}?where=(client_id,eq,${cid})~and(status,eq,confirmed)&fields=Id,status,return_date,client_id&sort=Id&limit=200&offset=${off}`); if(!r?.ok) throw new Error('Trips could not be read');
        const l=(await r.json()).list||[]; due.push(...l.filter(t=>t.status==='confirmed'&&ISO.test(day(t.return_date))&&day(t.return_date)<today)); if(l.length<200) break;
      }
      for(const t of due){ const r=await deps.nc(env, u, {method:'PATCH', body:{Id:Number(t.Id), status:'completed'}}); if(!r?.ok) throw new Error('A trip could not be updated'); done++; }
    }catch(e){ await next(at(36e5)); await Promise.resolve(deps.report?.(env, 'fazil travelled', e, {clientId:cid})).catch(()=>{}); }
  }
  return done;
}
