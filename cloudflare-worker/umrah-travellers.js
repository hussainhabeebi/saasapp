/* ── 🕌 Umrah & Visa Ops → 👤 Travellers (passenger profiles, pp_* tables in worker.js) ───────────────
   Every traveller saved in Umrah Ops (booking, edit, import, visa application) gets a Travellers
   profile, and their documents are kept there:
     • profile found by the profile already linked (pp_profile_id), else by passport number, else
       created (only with a passport number or a mobile, so typing a bare name doesn't make one);
       empty profile fields are filled, filled ones are never overwritten
     • passport (number, expiry, scanned copy if it was read with 📷), QID (residence permit) and,
       once received, the visa (number, validity, link to the uploaded copy) — the Travellers module's
       expiry reminders then cover them
     • the passenger / visa row keeps pp_profile_id, so the profile shows its Umrah trips and visas.
   Never throws: a profile problem must not stop a booking. ── */
const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const clip=(v,n)=>String(v??'').trim().slice(0,n);
const digits=s=>String(s||'').replace(/\D/g,'');
const phoneKey=s=>digits(s).slice(-9);
const day=s=>/^\d{4}-\d{2}-\d{2}/.test(String(s||''))?String(s).slice(0,10):'';
const docNo=s=>String(s||'').replace(/\s+/g,'').toUpperCase().replace(/[^A-Z0-9/-]/g,'').slice(0,40);
const REL={main:'self',spouse:'spouse',son:'child',daughter:'child',father:'parent',mother:'parent',brother:'sibling',sister:'sibling',relative:'relative',friend:'friend',other:'other'};

// Same schema as worker.js ppEnsureSchema (CREATE IF NOT EXISTS, so whichever runs first wins).
const _ready=new WeakSet();
async function schema(env){
  if(_ready.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone_key TEXT NOT NULL DEFAULT '', lead_id INTEGER, date_of_birth TEXT NOT NULL DEFAULT '', anniversary TEXT NOT NULL DEFAULT '', family_group TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_pp_profiles_client ON pp_profiles(client_id, phone_key)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_documents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, profile_id INTEGER NOT NULL, type TEXT NOT NULL, number TEXT NOT NULL DEFAULT '', expiry_date TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_pp_documents_profile ON pp_documents(client_id, profile_id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS pp_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, profile_id INTEGER, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL)`),
  ]);
  _ready.add(env.DB);
}
const audit=(env,cid,pid,action,detail,by)=>env.DB.prepare(`INSERT INTO pp_audit (client_id, profile_id, action, detail, by, at) VALUES (?,?,?,?,?,?)`).bind(cid,pid,action,String(detail).slice(0,300),by,new Date().toISOString()).run().catch(()=>{});

// One person → their profile id (found or created). t: {full_name, passport_no, passport_expiry, nationality, gender, dob, phone, qid, emergency_contact, relationship, pp_profile_id, family_group, source}
async function profileFor(env,cid,by,t){
  const now=new Date().toISOString(), pp=docNo(t.passport_no);
  let row=null;
  if(Number(t.pp_profile_id)) row=await env.DB.prepare(`SELECT * FROM pp_profiles WHERE id=? AND client_id=?`).bind(Number(t.pp_profile_id),cid).first();
  if(!row&&pp){ const d=await env.DB.prepare(`SELECT profile_id FROM pp_documents WHERE client_id=? AND type='passport' AND number=? ORDER BY id DESC LIMIT 1`).bind(cid,pp).first();
    if(d) row=await env.DB.prepare(`SELECT * FROM pp_profiles WHERE id=? AND client_id=?`).bind(d.profile_id,cid).first(); }
  const name=clip(t.full_name,120); if(!name) return null;
  const parts=name.split(/\s+/), first=parts.length>1?parts.slice(0,-1).join(' '):name, last=parts.length>1?parts[parts.length-1]:'';
  const fresh={first_name:first.slice(0,60), last_name:last.slice(0,60), nationality:clip(t.nationality,60), gender:['male','female'].includes(t.gender)?t.gender:'', phone:clip(t.phone,40),
    emergency_contact:clip(t.emergency_contact,160), relation:REL[t.relationship]||'', tags:'Umrah', source:clip(t.source,80)};
  if(!row){
    if(!pp&&!phoneKey(t.phone)) return null;
    const r=await env.DB.prepare(`INSERT INTO pp_profiles (client_id, name, phone_key, date_of_birth, family_group, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id`)
      .bind(cid,name,phoneKey(t.phone),day(t.dob),clip(t.family_group,80),JSON.stringify(fresh),by,now,by,now).first();
    await audit(env,cid,r.id,'created','from Umrah & Visa Ops'+(t.source?' · '+t.source:''),by);
    return r.id;
  }
  // Existing profile: fill only what is empty.
  const d=J(row.data_json,{}); let changed=false;
  for(const [k,v] of Object.entries(fresh)) if(v&&!d[k]&&k!=='tags'&&k!=='source'){ d[k]=v; changed=true; }
  if(!String(d.tags||'').includes('Umrah')){ d.tags=[d.tags,'Umrah'].filter(Boolean).join(', ').slice(0,200); changed=true; }
  const dob=row.date_of_birth||day(t.dob), pk=row.phone_key||phoneKey(t.phone), fg=row.family_group||clip(t.family_group,80);
  if(changed||dob!==row.date_of_birth||pk!==row.phone_key||fg!==row.family_group)
    await env.DB.prepare(`UPDATE pp_profiles SET data_json=?, date_of_birth=?, phone_key=?, family_group=?, updated_by=?, updated_at=? WHERE id=?`).bind(JSON.stringify(d),dob,pk,fg,by,now,row.id).run();
  return row.id;
}
// A document on the profile: same type + number → updated (expiry, extra data); new → added.
async function keepDoc(env,cid,by,pid,{type,number,expiry,label,country,extra={}}){
  const no=docNo(number); if(!no) return;
  const now=new Date().toISOString(), ex=day(expiry);
  const have=await env.DB.prepare(`SELECT * FROM pp_documents WHERE client_id=? AND profile_id=? AND type=? AND number=?`).bind(cid,pid,type,no).first();
  if(have){
    const d={...J(have.data_json,{}), ...Object.fromEntries(Object.entries(extra).filter(([,v])=>v!=null&&v!==''))};
    if(label&&!d.label) d.label=label; if(country&&!d.visa_country&&type==='visa') d.visa_country=country;
    const exp=ex||have.expiry_date;
    if(exp!==have.expiry_date||JSON.stringify(d)!==have.data_json)
      await env.DB.prepare(`UPDATE pp_documents SET expiry_date=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`).bind(exp,JSON.stringify(d),by,now,have.id).run();
    return;
  }
  // The same number on another traveller's profile: leave it (the Travellers module flags duplicates).
  const other=await env.DB.prepare(`SELECT profile_id FROM pp_documents WHERE client_id=? AND type=? AND number=? AND profile_id<>? LIMIT 1`).bind(cid,type,no,pid).first();
  if(other) return;
  if(type==='passport'&&ex) await env.DB.prepare(`UPDATE pp_documents SET state='replaced', updated_at=? WHERE client_id=? AND profile_id=? AND type='passport' AND state<>'replaced' AND expiry_date<>'' AND expiry_date<?`).bind(now,cid,pid,ex).run();
  const data={...(label?{label}:{}), ...(type==='visa'&&country?{visa_country:country}:{}), ...(type==='passport'&&country?{issuing_country:country}:{}), notes:'Saved from Umrah & Visa Ops', ...Object.fromEntries(Object.entries(extra).filter(([,v])=>v!=null&&v!==''))};
  await env.DB.prepare(`INSERT INTO pp_documents (client_id, profile_id, type, number, expiry_date, state, data_json, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,'',?,?,?,?)`).bind(cid,pid,type,no,ex,JSON.stringify(data),now,by,now).run();
  await audit(env,cid,pid,'document_added',`${type} from Umrah & Visa Ops`,by);
}
const visaCountry=t=>/saudi|umrah|hajj/i.test(t||'')?'Saudi Arabia':/uae|dubai/i.test(t||'')?'United Arab Emirates':/qatar|hayya/i.test(t||'')?'Qatar':'';

async function syncPerson(env,cid,by,t,visa){
  const pid=await profileFor(env,cid,by,t); if(!pid) return null;
  if(t.passport_no) await keepDoc(env,cid,by,pid,{type:'passport',number:t.passport_no,expiry:t.passport_expiry,country:t.nationality,extra:{file_key:t.passport_scan_key||''}});
  if(t.qid) await keepDoc(env,cid,by,pid,{type:'residence',number:t.qid,expiry:t.qid_expiry,label:'Qatar ID (QID)'});
  if(t.visa_need==='existing'&&t.visa_number) await keepDoc(env,cid,by,pid,{type:'visa',number:t.visa_number,label:t.visa_type||'Visa',country:visaCountry(t.visa_type)});
  if(visa&&visa.visa_status==='received'&&visa.visa_number)
    await keepDoc(env,cid,by,pid,{type:'visa',number:visa.visa_number,expiry:visa.valid_until,label:visa.visa_type||'Visa',country:visaCountry(visa.visa_type),extra:{uo_visa_id:visa.id,uo_visa_ref:visa.ref,has_copy:visa.has_file?1:''}});
  return pid;
}

// After a booking is saved: every active traveller on it.
export async function uoTravellersFromBooking(env,cid,by,bookingId){
  try{
    await schema(env);
    const b=await env.DB.prepare(`SELECT id, ref, departure_id, data_json FROM uo_bookings WHERE id=? AND client_id=?`).bind(Number(bookingId)||0,cid).first(); if(!b) return;
    const bd=J(b.data_json,{});
    const {results:ps}=await env.DB.prepare(`SELECT * FROM uo_passengers WHERE client_id=? AND booking_id=? AND status='active' ORDER BY seq`).bind(cid,b.id).all();
    const {results:vs}=await env.DB.prepare(`SELECT * FROM uo_visas WHERE client_id=? AND booking_id=? AND visa_status NOT IN ('cancelled','rejected')`).bind(cid,b.id).all();
    const vBy=new Map((vs||[]).map(v=>[Number(v.passenger_id),{...J(v.data_json,{}),id:v.id,ref:v.ref,visa_status:v.visa_status,has_file:!!v.file_key}]));
    for(const r of ps||[]){
      const p={...J(r.data_json,{}), id:r.id, full_name:r.full_name, passport_no:r.passport_no};
      const pid=await syncPerson(env,cid,by,{...p, phone:p.phone||(p.relationship==='main'?bd.main_phone:''), family_group:bd.family_name||((ps||[]).length>1?`${bd.main_name||b.ref} (${b.ref})`:''), source:`Booking ${b.ref}`},vBy.get(Number(r.id)));
      if(pid&&Number(p.pp_profile_id)!==pid) await env.DB.prepare(`UPDATE uo_passengers SET data_json=json_set(data_json,'$.pp_profile_id',?) WHERE id=?`).bind(pid,r.id).run();
    }
  }catch(e){ console.warn('[umrah→travellers] booking',bookingId,e?.message||e); }
}
// After a visa application is saved / received / its copy uploaded.
export async function uoTravellersFromVisa(env,cid,by,visaId){
  try{
    await schema(env);
    const v=await env.DB.prepare(`SELECT * FROM uo_visas WHERE id=? AND client_id=?`).bind(Number(visaId)||0,cid).first(); if(!v) return;
    if(v.booking_id) return uoTravellersFromBooking(env,cid,by,v.booking_id);
    const d={...J(v.data_json,{}), id:v.id, ref:v.ref, visa_status:v.visa_status, has_file:!!v.file_key, full_name:v.full_name, passport_no:v.passport_no};
    const pid=await syncPerson(env,cid,by,{...d, source:`Visa ${v.ref}`},d);
    if(pid&&Number(d.pp_profile_id)!==pid) await env.DB.prepare(`UPDATE uo_visas SET data_json=json_set(data_json,'$.pp_profile_id',?) WHERE id=?`).bind(pid,v.id).run();
  }catch(e){ console.warn('[umrah→travellers] visa',visaId,e?.message||e); }
}
// What a profile has in Umrah & Visa Ops (shown on the Travellers profile).
export async function uoTravellerHistory(env,cid,profileId){
  await schema(env);
  const pid=Number(profileId)||0;
  const pps=((await env.DB.prepare(`SELECT number FROM pp_documents WHERE client_id=? AND profile_id=? AND type='passport'`).bind(cid,pid).all()).results||[]).map(r=>r.number);
  const ph=pps.length?` OR p.passport_no IN (${pps.map(()=>'?').join(',')})`:'';
  const {results:bk}=await env.DB.prepare(`SELECT DISTINCT b.id, b.ref, b.status, d.package, d.depart_date, d.return_date FROM uo_passengers p JOIN uo_bookings b ON b.id=p.booking_id JOIN uo_departures d ON d.id=b.departure_id
    WHERE p.client_id=? AND p.status='active' AND (json_extract(p.data_json,'$.pp_profile_id')=?${ph}) ORDER BY d.depart_date DESC LIMIT 50`).bind(cid,pid,...pps).all().catch(()=>({results:[]}));
  const vh=pps.length?` OR passport_no IN (${pps.map(()=>'?').join(',')})`:'';
  const {results:vs}=await env.DB.prepare(`SELECT id, ref, visa_status, booking_id, json_extract(data_json,'$.visa_type') visa_type, json_extract(data_json,'$.visa_number') visa_number, json_extract(data_json,'$.valid_until') valid_until, CASE WHEN file_key<>'' THEN 1 ELSE 0 END has_file
    FROM uo_visas WHERE client_id=? AND (json_extract(data_json,'$.pp_profile_id')=?${vh}) ORDER BY id DESC LIMIT 50`).bind(cid,pid,...pps).all().catch(()=>({results:[]}));
  return {bookings:bk||[], visas:vs||[]};
}
