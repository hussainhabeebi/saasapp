/* ── 🔎 Travel workspace search (Ctrl + K) ──────────────────────────────────────────────────────────
   GET /travel/search?q=  — one box for a traveller's name, a booking / visa ref, a passport number or a
   phone number, across:
     • Trips (ta_bookings) — from the Worker's saved D1 copy of the table (nc-read-copy.js), so a search
       never waits on NocoDB; the copy is refreshed every time anyone opens the Trips list
     • Umrah & Visa Ops — bookings (ref, main contact, mobile), their travellers (name, passport) and
       visa applications (ref, name, passport, visa number)
     • Travellers — profiles (name, mobile) and their documents (passport / visa / ID numbers)
   Each result says where to open it ({page, kind, id}). Only this account's rows. ── */
const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const digits=s=>String(s||'').replace(/\D/g,'');
const yes=v=>/^(yes|true|1)$/i.test(String(v||''));
// SQL for "these digits appear in this phone column", ignoring spaces, + and -.
const phoneSql=col=>`replace(replace(replace(replace(COALESCE(${col},''),' ',''),'+',''),'-',''),'(','')`;

export async function travelSearch(env,cid,c,qRaw,{nccLatest}={}){
  const q=String(qRaw||'').trim().slice(0,80);
  if(q.length<2) return {q, groups:[]};
  const like=`%${q.replace(/[%_]/g,'')}%`, d=digits(q), dl=d.length>=4?`%${d}%`:null, up=`%${q.replace(/\s+/g,'').toUpperCase().replace(/[%_]/g,'')}%`;
  const rows=async(sql,...b)=>{ try{ return ((await env.DB.prepare(sql).bind(...b).all()).results)||[]; }catch(e){ return []; } };
  const groups=[];

  /* Trips — the saved copy of the Trips table */
  try{
    const ids=J(c?.ta_table_ids,{}); const t=ids.bookings;
    if(t&&nccLatest&&yes(c?.ta_enabled)){
      const copy=await nccLatest(env,cid,`api/v2/tables/${t}/records?`);
      const list=J(copy?.text,{}).list||[], ql=q.toLowerCase();
      const hit=list.filter(b=>[b.client_name,b.destination,b.package_name,b.departure_city,String(b.Id)].some(v=>String(v||'').toLowerCase().includes(ql))||(d.length>=4&&digits(b.client_phone).includes(d))).slice(0,6);
      if(hit.length) groups.push({key:'trips', label:'Trips', items:hit.map(b=>({title:b.client_name||`Trip #${b.Id}`, sub:[b.package_name||b.destination, b.departure_date||b.travel_month, b.client_phone].filter(Boolean).join(' · '), badge:String(b.status||'').replace(/_/g,' '), open:{page:'tvtrips', kind:'trip', id:b.Id}}))});
    }
  }catch(e){}

  /* Umrah & Visa Ops */
  if(yes(c?.umrah_ops_enabled)){
    const bk=await rows(`SELECT b.id, b.ref, b.status, json_extract(b.data_json,'$.main_name') n, json_extract(b.data_json,'$.main_phone') ph, d.package, d.depart_date FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id
      WHERE b.client_id=? AND (b.ref LIKE ? OR json_extract(b.data_json,'$.main_name') LIKE ?${dl?` OR ${phoneSql("json_extract(b.data_json,'$.main_phone')")} LIKE ?`:''}) ORDER BY b.id DESC LIMIT 6`,cid,like,like,...(dl?[dl]:[]));
    const px=await rows(`SELECT p.full_name, p.passport_no, b.id, b.ref, b.status, d.package, d.depart_date FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id JOIN uo_departures d ON d.id=b.departure_id
      WHERE p.client_id=? AND p.status='active' AND (p.full_name LIKE ? OR p.passport_no LIKE ?) ORDER BY b.id DESC LIMIT 6`,cid,like,up);
    const seen=new Set(), items=[];
    for(const r of bk){ seen.add(r.id); items.push({title:`${r.ref} · ${r.n||''}`, sub:[r.package,r.depart_date,r.ph].filter(Boolean).join(' · '), badge:r.status, open:{page:'tvumrahops', kind:'booking', id:r.id}}); }
    for(const r of px) if(!seen.has(r.id)){ seen.add(r.id); items.push({title:`${r.full_name}`, sub:[`Booking ${r.ref}`, r.package, r.depart_date, r.passport_no].filter(Boolean).join(' · '), badge:r.status, open:{page:'tvumrahops', kind:'booking', id:r.id}}); }
    if(items.length) groups.push({key:'umrah', label:'Umrah bookings', items:items.slice(0,8)});
    const vs=await rows(`SELECT id, ref, full_name, passport_no, visa_status, json_extract(data_json,'$.visa_type') vt, json_extract(data_json,'$.visa_number') vn FROM uo_visas
      WHERE client_id=? AND (ref LIKE ? OR full_name LIKE ? OR passport_no LIKE ? OR json_extract(data_json,'$.visa_number') LIKE ?) ORDER BY id DESC LIMIT 6`,cid,like,like,up,like);
    if(vs.length) groups.push({key:'visas', label:'Visa applications', items:vs.map(v=>({title:`${v.ref} · ${v.full_name}`, sub:[v.vt,v.passport_no,v.vn?'visa '+v.vn:''].filter(Boolean).join(' · '), badge:v.visa_status, open:{page:'tvumrahops', kind:'visa', id:v.id, ref:v.ref}}))});
  }

  /* Travellers */
  const pr=await rows(`SELECT id, name, json_extract(data_json,'$.phone') ph, json_extract(data_json,'$.nationality') nat FROM pp_profiles WHERE client_id=? AND (name LIKE ?${d.length>=4?' OR phone_key LIKE ?':''}) ORDER BY updated_at DESC LIMIT 6`,cid,like,...(d.length>=4?[`%${d.slice(-9)}%`]:[]));
  const dc=await rows(`SELECT p.id, p.name, d.type, d.number FROM pp_documents d JOIN pp_profiles p ON p.id=d.profile_id WHERE d.client_id=? AND d.number LIKE ? LIMIT 6`,cid,up);
  const seenP=new Set(), trav=[];
  for(const r of pr){ seenP.add(r.id); trav.push({title:r.name, sub:[r.nat,r.ph].filter(Boolean).join(' · '), open:{page:'profiles', kind:'profile', id:r.id}}); }
  // Document numbers: only the last digits are shown here (the full number stays behind 👁 Show in Travellers).
  for(const r of dc) if(!seenP.has(r.id)){ seenP.add(r.id); trav.push({title:r.name, sub:`${r.type} ••••${String(r.number).slice(-3)}`, open:{page:'profiles', kind:'profile', id:r.id}}); }
  if(trav.length) groups.push({key:'travellers', label:'Travellers', items:trav.slice(0,8)});
  return {q, groups};
}
