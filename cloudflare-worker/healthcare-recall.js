// Healthcare → 🔁 Follow-ups (post-visit recall) and 📣 Patient Campaigns.
//
// Follow-ups: when an appointment is marked Completed, one follow-up is scheduled N days after the
// visit. N comes from the service ("Follow-up after" on the Service form) or, when the service has
// none, the account default in Healthcare → Follow-ups → Settings (30 days unless changed). Ayurveda
// treatments usually need a review after 30–40 days, so nothing goes out early: the message is sent
// on the due date, inside the send window (clinic local time), and only if the patient has not
// already booked again. Staff can change the due date or wording, skip it, or send it now.
//
// Campaigns: pick patients from the Healthcare appointment history by department, service, doctor,
// visit dates, or "no visit for N days", preview the list, then send. Recipients are frozen when
// the campaign is sent and worked through in small batches by the 15-minute cron, so a big list
// never runs past the Worker's time limit and a re-run never messages the same phone twice.
//
// WhatsApp only delivers free-form text inside the 24-hour window after the patient's last message.
// A follow-up 30 days after a visit is almost always outside it, so both features send an approved
// Meta template when one is set, and fall back to a Chatwoot text message otherwise.
//
// Pure helpers are exported for tests; I/O goes through `deps` (see HR_DEPS in worker.js).

const D=86400000;

export const HR_DEFAULTS={
  enabled:0,
  default_days:30,
  template_name:'',
  template_language:'en',
  template_vars:2,
  message:'Hi {name}, it has been {days} days since your {service} at {clinic}. How are you feeling now? Reply here if you would like to book your review visit.',
  send_start:9,
  send_end:20,
};
export const HR_STATUSES=['scheduled','sending','sent','skipped','failed','cancelled'];
export const HR_CAMPAIGN_BATCH=60;
export const HR_RECALL_BATCH=100;

const clampInt=(v,min,max,d)=>{ const n=parseInt(v,10); return Number.isFinite(n)?Math.min(max,Math.max(min,n)):d; };

export function hrNormalizeSettings(o={}){
  const d=HR_DEFAULTS;
  const start=clampInt(o.send_start,0,23,d.send_start), end=clampInt(o.send_end,1,24,d.send_end);
  return {
    enabled:o.enabled===true||o.enabled===1||o.enabled==='1'?1:0,
    default_days:clampInt(o.default_days,1,365,d.default_days),
    template_name:String(o.template_name??'').trim().slice(0,200),
    template_language:String(o.template_language??'').trim().slice(0,20)||d.template_language,
    template_vars:clampInt(o.template_vars,0,4,d.template_vars),
    message:String(o.message??'').trim().slice(0,1000)||d.message,
    send_start:start,
    send_end:end>start?end:Math.min(24,start+1),
  };
}

// "2026-11-30" + 30 → "2026-12-30". Invalid input → ''.
export function hrAddDays(ymd, days){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd||''));
  if(!m) return '';
  const t=Date.UTC(+m[1],+m[2]-1,+m[3])+Number(days||0)*D;
  return new Date(t).toISOString().slice(0,10);
}
export function hrDaysBetween(fromYmd, toYmd){
  const a=Date.parse(fromYmd+'T00:00:00Z'), b=Date.parse(toYmd+'T00:00:00Z');
  return Number.isFinite(a)&&Number.isFinite(b)?Math.round((b-a)/D):0;
}

// Service.recall_days: 0 = use the account default, -1 = no follow-up for this service, N = N days.
export function hrRecallDays(service, settings){
  const own=Number(service?.recall_days)||0;
  if(own<0) return 0;
  if(own>0) return Math.min(365, own);
  return Number(settings?.default_days)||HR_DEFAULTS.default_days;
}

// What to schedule for an appointment that just became Completed, or null.
export function hrPlanRecall(appt, service, settings){
  if(!appt||appt.status!=='completed'||!settings?.enabled) return null;
  if(!String(appt.patient_phone||'').replace(/\D/g,'')) return null;
  const days=hrRecallDays(service, settings);
  if(!days) return null;
  const due=hrAddDays(appt.appointment_date, days);
  return due?{days,due_date:due}:null;
}

export function hrFill(text, vars={}){
  return String(text||'').replace(/\{(\w+)\}/g,(m,k)=>vars[k]!==undefined&&vars[k]!==null&&vars[k]!==''?String(vars[k]):(k==='name'?'there':''))
    .replace(/[ \t]+([,.!?])/g,'$1').replace(/[ \t]{2,}/g,' ').trim();
}

export function hrLocalParts(now, tz){
  try{
    const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:tz||'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'})
      .formatToParts(new Date(now)).map(x=>[x.type,x.value]));
    return {date:`${p.year}-${p.month}-${p.day}`, hour:Number(p.hour)%24};
  }catch(e){
    const d=new Date(now); return {date:d.toISOString().slice(0,10), hour:d.getUTCHours()};
  }
}
export function hrInSendWindow(now, tz, start, end){
  const {hour}=hrLocalParts(now, tz);
  return hour>=Number(start) && hour<Number(end);
}

export function hrNormPhone(p){ return String(p||'').replace(/\D/g,''); }

// Template values in a fixed order: patient, service, doctor, visit date. The template's body
// must have exactly template_vars variables ({{1}} … {{n}}), taken from the front of this list.
export function hrTemplateValues(r, n){
  return [r.patient_name||'Patient', r.service_name||'your treatment', r.doctor_name||'our doctor', r.visit_date||''].slice(0, clampInt(n,0,4,2));
}

// ── Campaign audience ──────────────────────────────────────────────────────────────────────
export function hrNormalizeFilters(f={}){
  const ymd=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))?String(v):'';
  const status=['completed','any'].includes(f.status)?f.status:'completed';
  return {
    department_id:Number(f.department_id)||0,
    service_id:Number(f.service_id)||0,
    doctor_id:Number(f.doctor_id)||0,
    status,
    visited_from:ymd(f.visited_from),
    visited_to:ymd(f.visited_to),
    no_visit_days:clampInt(f.no_visit_days,0,3650,0),
    exclude_upcoming:f.exclude_upcoming===false||f.exclude_upcoming===0?false:true,
  };
}

// rows: healthcare_appointments joined with service_name, doctor_name, service_department_id,
// doctor_department_id. One entry per phone. A patient qualifies when any of their visits matches
// the department/service/doctor/date filters; "no visit for N days" and "skip patients who
// already have an upcoming appointment" look at all their visits.
export function hrAudience(rows, filters, today){
  const f=hrNormalizeFilters(filters);
  const byPhone=new Map();
  for(const r of rows||[]){
    const phone=hrNormPhone(r.patient_phone); if(phone.length<7) continue;
    if(!byPhone.has(phone)) byPhone.set(phone,[]);
    byPhone.get(phone).push(r);
  }
  const out=[];
  for(const [phone, visits] of byPhone){
    const live=visits.filter(v=>!['cancelled','no_show'].includes(v.status));
    const past=live.filter(v=>String(v.appointment_date)<=today);
    if(f.exclude_upcoming && live.some(v=>String(v.appointment_date)>today)) continue;
    const matches=visits.filter(v=>{
      if(f.status==='completed' ? v.status!=='completed' : ['cancelled','no_show'].includes(v.status)) return false;
      if(f.service_id && Number(v.service_id)!==f.service_id) return false;
      if(f.doctor_id && Number(v.doctor_id)!==f.doctor_id) return false;
      if(f.department_id && Number(v.service_department_id)!==f.department_id && Number(v.doctor_department_id)!==f.department_id) return false;
      if(f.visited_from && String(v.appointment_date)<f.visited_from) return false;
      if(f.visited_to && String(v.appointment_date)>f.visited_to) return false;
      return true;
    });
    if(!matches.length) continue;
    const last=[...(past.length?past:matches)].sort((a,b)=>String(b.appointment_date).localeCompare(String(a.appointment_date)))[0];
    if(f.no_visit_days && hrDaysBetween(String(last.appointment_date), today)<f.no_visit_days) continue;
    const named=[...visits].sort((a,b)=>String(b.appointment_date).localeCompare(String(a.appointment_date))).find(v=>String(v.patient_name||'').trim());
    out.push({phone, name:String(named?.patient_name||'').trim(), last_visit:String(last.appointment_date||''),
      last_service:last.service_name||'', last_doctor:last.doctor_name||'', visits:past.length});
  }
  return out.sort((a,b)=>b.last_visit.localeCompare(a.last_visit));
}

// ── Schema ────────────────────────────────────────────────────────────────────────────────
const HR_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS healthcare_recall_settings (
    client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, default_days INTEGER NOT NULL DEFAULT 30,
    template_name TEXT NOT NULL DEFAULT '', template_language TEXT NOT NULL DEFAULT 'en', template_vars INTEGER NOT NULL DEFAULT 2,
    message TEXT NOT NULL DEFAULT '', send_start INTEGER NOT NULL DEFAULT 9, send_end INTEGER NOT NULL DEFAULT 20,
    updated_at TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS healthcare_recalls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, appointment_id INTEGER NOT NULL,
    patient_name TEXT NOT NULL DEFAULT '', patient_phone TEXT NOT NULL DEFAULT '',
    service_id INTEGER NOT NULL DEFAULT 0, doctor_id INTEGER NOT NULL DEFAULT 0,
    visit_date TEXT NOT NULL, due_date TEXT NOT NULL, days INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'scheduled', message TEXT NOT NULL DEFAULT '',
    sent_at TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '',
    UNIQUE(client_id, appointment_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_healthcare_recalls_due ON healthcare_recalls(status, due_date)`,
  `CREATE INDEX IF NOT EXISTS idx_healthcare_recalls_client ON healthcare_recalls(client_id, due_date)`,
  `CREATE TABLE IF NOT EXISTS healthcare_campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL,
    filters_json TEXT NOT NULL DEFAULT '{}', message TEXT NOT NULL DEFAULT '',
    template_name TEXT NOT NULL DEFAULT '', template_language TEXT NOT NULL DEFAULT 'en', template_vars INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'draft', audience_count INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0, failed_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '', finished_at TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS healthcare_campaign_recipients (
    campaign_id INTEGER NOT NULL, client_id INTEGER NOT NULL, phone TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    last_visit TEXT NOT NULL DEFAULT '', last_service TEXT NOT NULL DEFAULT '', last_doctor TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending', error TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (campaign_id, phone)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_healthcare_campaigns_status ON healthcare_campaigns(status)`,
];
const schemaReady=new WeakMap();
export async function hrEnsureSchema(env){
  if(!env?.DB) throw new Error('D1 DB binding is not configured');
  if(schemaReady.get(env.DB)) return schemaReady.get(env.DB);
  const p=(async()=>{
    for(const s of HR_SCHEMA) await env.DB.prepare(s).run();
    // Per-service follow-up interval (0 = account default, -1 = none, N = days).
    await env.DB.prepare(`ALTER TABLE healthcare_services ADD COLUMN recall_days INTEGER NOT NULL DEFAULT 0`).run().catch(()=>null);
  })();
  schemaReady.set(env.DB,p);
  try{ await p; }catch(e){ schemaReady.delete(env.DB); throw e; }
}

export async function hrSettings(env, clientId){
  await hrEnsureSchema(env);
  const row=await env.DB.prepare(`SELECT * FROM healthcare_recall_settings WHERE client_id=?`).bind(Number(clientId)).first();
  return hrNormalizeSettings(row||{});
}

// ── Appointment hooks (called from worker.js) ─────────────────────────────────────────────
export async function hrOnAppointmentChange(env, row, previous){
  if(!row) return null;
  await hrEnsureSchema(env);
  const cid=Number(row.client_id), now=new Date().toISOString();
  if(row.status!=='completed'){
    // Un-completed (marked by mistake, or moved back to confirmed): drop a follow-up not yet sent.
    if(previous?.status==='completed') await env.DB.prepare(`UPDATE healthcare_recalls SET status='cancelled',updated_at=? WHERE client_id=? AND appointment_id=? AND status='scheduled'`).bind(now,cid,Number(row.id)).run();
    return null;
  }
  const settings=await hrSettings(env, cid);
  const service=row.service_id?await env.DB.prepare(`SELECT * FROM healthcare_services WHERE id=? AND client_id=?`).bind(Number(row.service_id),cid).first():null;
  const plan=hrPlanRecall(row, service, settings);
  if(!plan) return null;
  const existing=await env.DB.prepare(`SELECT * FROM healthcare_recalls WHERE client_id=? AND appointment_id=?`).bind(cid,Number(row.id)).first();
  if(existing && !['cancelled'].includes(existing.status)) return existing; // keep staff edits / sent history
  if(existing){
    await env.DB.prepare(`UPDATE healthcare_recalls SET status='scheduled',visit_date=?,due_date=?,days=?,patient_name=?,patient_phone=?,service_id=?,doctor_id=?,last_error='',updated_at=? WHERE id=?`)
      .bind(row.appointment_date,plan.due_date,plan.days,row.patient_name||'',row.patient_phone||'',Number(row.service_id)||0,Number(row.doctor_id)||0,now,existing.id).run();
  }else{
    await env.DB.prepare(`INSERT OR IGNORE INTO healthcare_recalls (client_id,appointment_id,patient_name,patient_phone,service_id,doctor_id,visit_date,due_date,days,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?,?)`)
      .bind(cid,Number(row.id),row.patient_name||'',row.patient_phone||'',Number(row.service_id)||0,Number(row.doctor_id)||0,row.appointment_date,plan.due_date,plan.days,now,now).run();
  }
  return env.DB.prepare(`SELECT * FROM healthcare_recalls WHERE client_id=? AND appointment_id=?`).bind(cid,Number(row.id)).first();
}
export async function hrOnAppointmentDelete(env, row){
  if(!row) return;
  await hrEnsureSchema(env);
  await env.DB.prepare(`UPDATE healthcare_recalls SET status='cancelled',updated_at=? WHERE client_id=? AND appointment_id=? AND status='scheduled'`)
    .bind(new Date().toISOString(),Number(row.client_id),Number(row.id)).run();
}

// ── Sending ───────────────────────────────────────────────────────────────────────────────
async function recallRow(env, cid, id){
  return env.DB.prepare(`SELECT r.*,s.name service_name,d.name doctor_name FROM healthcare_recalls r
    LEFT JOIN healthcare_services s ON s.id=r.service_id LEFT JOIN healthcare_doctors d ON d.id=r.doctor_id
    WHERE r.id=? AND r.client_id=?`).bind(Number(id),Number(cid)).first();
}
export function hrRecallText(r, settings, c){
  return hrFill(r.message||settings.message, {name:r.patient_name, service:r.service_name||'treatment', doctor:r.doctor_name||'',
    visit_date:r.visit_date, days:r.days||hrDaysBetween(r.visit_date, r.due_date), clinic:c?.client_name||'the clinic'});
}

// Sends one follow-up. `force` (Send now) skips the "already booked again" check.
export async function hrSendRecall(env, deps, c, settings, r, {force=false}={}){
  const cid=Number(r.client_id), now=new Date().toISOString();
  const claim=await env.DB.prepare(`UPDATE healthcare_recalls SET status='sending',updated_at=? WHERE id=? AND client_id=? AND status IN ('scheduled','failed')`).bind(now,r.id,cid).run();
  if(!claim?.meta?.changes) return {ok:false, error:'Already sent or not scheduled'};
  try{
    if(!force){
      const again=await env.DB.prepare(`SELECT id FROM healthcare_appointments WHERE client_id=? AND id!=? AND appointment_date>? AND status NOT IN ('cancelled','no_show')
        AND REPLACE(REPLACE(REPLACE(patient_phone,'+',''),' ',''),'-','')=? LIMIT 1`).bind(cid,Number(r.appointment_id),String(r.visit_date),hrNormPhone(r.patient_phone)).first();
      if(again){
        await env.DB.prepare(`UPDATE healthcare_recalls SET status='skipped',last_error=?,updated_at=? WHERE id=?`).bind('Patient already booked another visit',now,r.id).run();
        return {ok:true, skipped:true};
      }
    }
    if(settings.template_name){
      await deps.sendTemplate(env, c, r.patient_phone, settings.template_name, settings.template_language, hrTemplateValues(r, settings.template_vars), 'healthcare_recall');
    }else{
      await deps.sendText(env, c, cid, r.patient_phone, hrRecallText(r, settings, c));
    }
    await env.DB.prepare(`UPDATE healthcare_recalls SET status='sent',sent_at=?,last_error='',updated_at=? WHERE id=?`).bind(new Date().toISOString(),new Date().toISOString(),r.id).run();
    return {ok:true};
  }catch(e){
    const msg=String(e?.message||e).slice(0,300);
    await env.DB.prepare(`UPDATE healthcare_recalls SET status='failed',last_error=?,updated_at=? WHERE id=?`).bind(msg,new Date().toISOString(),r.id).run();
    return {ok:false, error:msg};
  }
}

export function hrCampaignVars(rec, c){
  return {name:rec.name, last_service:rec.last_service, service:rec.last_service, last_visit:rec.last_visit, doctor:rec.last_doctor, clinic:c?.client_name||'the clinic'};
}
async function sendCampaignBatch(env, deps, c, camp, limit=HR_CAMPAIGN_BATCH){
  const {results}=await env.DB.prepare(`SELECT * FROM healthcare_campaign_recipients WHERE campaign_id=? AND status='pending' LIMIT ?`).bind(camp.id,limit).all();
  let sent=0, failed=0;
  for(const rec of results||[]){
    const claim=await env.DB.prepare(`UPDATE healthcare_campaign_recipients SET status='sending' WHERE campaign_id=? AND phone=? AND status='pending'`).bind(camp.id,rec.phone).run();
    if(!claim?.meta?.changes) continue;
    try{
      if(camp.template_name){
        const vals=[rec.name||'there', rec.last_service||'your treatment', rec.last_visit||''].slice(0, clampInt(camp.template_vars,0,3,1));
        await deps.sendTemplate(env, c, rec.phone, camp.template_name, camp.template_language||'en', vals, 'healthcare_campaign');
      }else{
        await deps.sendText(env, c, Number(camp.client_id), rec.phone, hrFill(camp.message, hrCampaignVars(rec, c)));
      }
      await env.DB.prepare(`UPDATE healthcare_campaign_recipients SET status='sent',sent_at=?,error='' WHERE campaign_id=? AND phone=?`).bind(new Date().toISOString(),camp.id,rec.phone).run();
      sent++;
    }catch(e){
      await env.DB.prepare(`UPDATE healthcare_campaign_recipients SET status='failed',error=? WHERE campaign_id=? AND phone=?`).bind(String(e?.message||e).slice(0,300),camp.id,rec.phone).run();
      failed++;
    }
  }
  const left=await env.DB.prepare(`SELECT COUNT(*) n FROM healthcare_campaign_recipients WHERE campaign_id=? AND status IN ('pending','sending')`).bind(camp.id).first();
  const now=new Date().toISOString();
  await env.DB.prepare(`UPDATE healthcare_campaigns SET sent_count=sent_count+?,failed_count=failed_count+?,status=?,finished_at=?,updated_at=? WHERE id=?`)
    .bind(sent,failed,(left?.n||0)?'sending':'sent',(left?.n||0)?'':now,now,camp.id).run();
  return {sent,failed,left:left?.n||0};
}

// 15-minute cron: due follow-ups (inside each clinic's send window) and campaigns being sent.
export async function hrRunForAllClients(env, deps, now=Date.now()){
  if(!env?.DB) return;
  try{ await hrEnsureSchema(env); }catch(e){ return; }
  const clients=new Map(), getC=async id=>{ if(!clients.has(id)) clients.set(id, await deps.getClientById(env,id).catch(()=>null)); return clients.get(id); };
  // Per clinic that switched Follow-ups on, so one clinic's backlog (or one outside its send hours)
  // never holds up another's. Each clinic sends at most HR_RECALL_BATCH per tick.
  const {results:enabled}=await env.DB.prepare(`SELECT * FROM healthcare_recall_settings WHERE enabled=1 LIMIT 500`).all().catch(()=>({results:[]}));
  for(const row of enabled||[]){
    try{
      const c=await getC(row.client_id); if(!c) continue;
      const s=hrNormalizeSettings(row), tz=deps.clientTz(c), local=hrLocalParts(now, tz);
      if(!hrInSendWindow(now, tz, s.send_start, s.send_end)) continue;
      const {results:due}=await env.DB.prepare(`SELECT r.*,sv.name service_name,d.name doctor_name FROM healthcare_recalls r
        LEFT JOIN healthcare_services sv ON sv.id=r.service_id LEFT JOIN healthcare_doctors d ON d.id=r.doctor_id
        WHERE r.client_id=? AND r.status='scheduled' AND r.due_date<=? ORDER BY r.due_date LIMIT ?`).bind(Number(row.client_id),local.date,HR_RECALL_BATCH).all();
      for(const r of due||[]) await hrSendRecall(env, deps, c, s, r);
    }catch(e){ await deps.reportOpsError?.(env,'healthcare recall send',e,{clientId:row.client_id}); }
  }
  const {results:camps}=await env.DB.prepare(`SELECT * FROM healthcare_campaigns WHERE status='sending' LIMIT 20`).all().catch(()=>({results:[]}));
  for(const camp of camps||[]){
    try{ const c=await getC(camp.client_id); if(c) await sendCampaignBatch(env, deps, c, camp); }
    catch(e){ await deps.reportOpsError?.(env,'healthcare campaign batch',e,{clientId:camp.client_id}); }
  }
}

// ── Routes ────────────────────────────────────────────────────────────────────────────────
async function audienceRows(env, cid){
  const {results}=await env.DB.prepare(`SELECT a.patient_name,a.patient_phone,a.appointment_date,a.status,a.service_id,a.doctor_id,
      s.name service_name,s.department_id service_department_id,d.name doctor_name,d.department_id doctor_department_id
    FROM healthcare_appointments a LEFT JOIN healthcare_services s ON s.id=a.service_id LEFT JOIN healthcare_doctors d ON d.id=a.doctor_id
    WHERE a.client_id=? ORDER BY a.appointment_date DESC LIMIT 20000`).bind(Number(cid)).all();
  return results||[];
}
function campaignBody(b){
  return {
    name:String(b.name||'').trim().slice(0,200),
    filters_json:JSON.stringify(hrNormalizeFilters(b.filters||{})),
    message:String(b.message||'').trim().slice(0,1500),
    template_name:String(b.template_name||'').trim().slice(0,200),
    template_language:String(b.template_language||'').trim().slice(0,20)||'en',
    template_vars:clampInt(b.template_vars,0,3,1),
  };
}

const ROUTES=new Set(['/healthcare/recall-settings','/healthcare/recalls','/healthcare/recalls/send','/healthcare/recalls/backfill',
  '/healthcare/campaigns','/healthcare/campaigns/preview','/healthcare/campaigns/send','/healthcare/campaigns/recipients']);
export function hrIsRoute(pathname){ return ROUTES.has(pathname); }

export async function hrHandleRoute(request, env, url, deps){
  const {json}=deps, p=url.pathname, m=request.method;
  if(!ROUTES.has(p)) return null;
  const auth=await deps.auth(request, env);
  if(!auth) return json({error:'Invalid or expired session'},401);
  await hrEnsureSchema(env);
  const cid=Number(auth.payload.cid), c=auth.c, now=new Date().toISOString();
  const body=m==='GET'?{}:await request.json().catch(()=>({}));
  const tz=deps.clientTz(c), today=hrLocalParts(Date.now(), tz).date;

  if(p==='/healthcare/recall-settings'){
    if(m==='GET') return json({...(await hrSettings(env,cid)), defaults:HR_DEFAULTS});
    if(m==='PATCH'){
      const s=hrNormalizeSettings({...(await hrSettings(env,cid)), ...body});
      await env.DB.prepare(`INSERT INTO healthcare_recall_settings (client_id,enabled,default_days,template_name,template_language,template_vars,message,send_start,send_end,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(client_id) DO UPDATE SET enabled=excluded.enabled,default_days=excluded.default_days,template_name=excluded.template_name,
        template_language=excluded.template_language,template_vars=excluded.template_vars,message=excluded.message,send_start=excluded.send_start,send_end=excluded.send_end,updated_at=excluded.updated_at`)
        .bind(cid,s.enabled,s.default_days,s.template_name,s.template_language,s.template_vars,s.message,s.send_start,s.send_end,now).run();
      return json(s);
    }
  }

  if(p==='/healthcare/recalls'){
    if(m==='GET'){
      const binds=[cid]; let where='r.client_id=?';
      const st=url.searchParams.get('status'); if(st&&HR_STATUSES.includes(st)){ where+=' AND r.status=?'; binds.push(st); }
      const {results}=await env.DB.prepare(`SELECT r.*,s.name service_name,d.name doctor_name FROM healthcare_recalls r
        LEFT JOIN healthcare_services s ON s.id=r.service_id LEFT JOIN healthcare_doctors d ON d.id=r.doctor_id
        WHERE ${where} ORDER BY CASE r.status WHEN 'failed' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, r.due_date ASC LIMIT 1000`).bind(...binds).all();
      const counts=await env.DB.prepare(`SELECT status,COUNT(*) n FROM healthcare_recalls WHERE client_id=? GROUP BY status`).bind(cid).all();
      const dueWeek=await env.DB.prepare(`SELECT COUNT(*) n FROM healthcare_recalls WHERE client_id=? AND status='scheduled' AND due_date<=?`).bind(cid,hrAddDays(today,7)).first();
      return json({list:results||[], today, counts:Object.fromEntries((counts.results||[]).map(x=>[x.status,x.n])), due_this_week:dueWeek?.n||0});
    }
    if(m==='PATCH'){
      const r=await recallRow(env,cid,body.id); if(!r) return json({error:'Not found'},404);
      if(['sent','sending'].includes(r.status)) return json({error:'This follow-up was already sent.'},409);
      const sets=[], vals=[];
      if(body.due_date!==undefined){
        if(!/^\d{4}-\d{2}-\d{2}$/.test(String(body.due_date))) return json({error:'Due date must be YYYY-MM-DD'},400);
        sets.push('due_date=?','days=?'); vals.push(String(body.due_date), hrDaysBetween(r.visit_date,String(body.due_date)));
      }
      if(body.message!==undefined){ sets.push('message=?'); vals.push(String(body.message).trim().slice(0,1000)); }
      if(body.status!==undefined){
        if(!['scheduled','skipped'].includes(body.status)) return json({error:'Status can be scheduled or skipped'},400);
        sets.push('status=?'); vals.push(body.status);
        if(body.status==='scheduled'){ sets.push("last_error=''"); }
      }
      if(!sets.length) return json({ok:true});
      sets.push('updated_at=?'); vals.push(now, r.id, cid);
      await env.DB.prepare(`UPDATE healthcare_recalls SET ${sets.join(',')} WHERE id=? AND client_id=?`).bind(...vals).run();
      return json(await recallRow(env,cid,r.id));
    }
  }

  if(p==='/healthcare/recalls/send' && m==='POST'){
    const r=await recallRow(env,cid,body.id); if(!r) return json({error:'Not found'},404);
    if(r.status==='skipped'||r.status==='cancelled') await env.DB.prepare(`UPDATE healthcare_recalls SET status='scheduled' WHERE id=?`).bind(r.id).run();
    const res=await hrSendRecall(env, deps, c, await hrSettings(env,cid), r, {force:true});
    if(!res.ok) return json({error:res.error||'Send failed'},502);
    return json({ok:true, recall:await recallRow(env,cid,r.id)});
  }

  if(p==='/healthcare/recalls/backfill' && m==='POST'){
    // Go-live helper: schedule follow-ups for visits completed before the switch was on.
    const s=await hrSettings(env,cid);
    if(!s.enabled) return json({error:'Switch Follow-ups on first.'},400);
    const daysBack=clampInt(body.days_back,1,365,60);
    const {results}=await env.DB.prepare(`SELECT a.* FROM healthcare_appointments a WHERE a.client_id=? AND a.status='completed' AND a.appointment_date>=?
      AND NOT EXISTS (SELECT 1 FROM healthcare_recalls r WHERE r.client_id=a.client_id AND r.appointment_id=a.id) LIMIT 2000`).bind(cid,hrAddDays(today,-daysBack)).all();
    let created=0, overdue=0;
    for(const a of results||[]){
      const r=await hrOnAppointmentChange(env, a, null);
      if(r){ created++; if(String(r.due_date)<today){ overdue++; await env.DB.prepare(`UPDATE healthcare_recalls SET due_date=? WHERE id=?`).bind(today,r.id).run(); } }
    }
    return json({ok:true, created, moved_to_today:overdue});
  }

  if(p==='/healthcare/campaigns'){
    if(m==='GET'){
      const {results}=await env.DB.prepare(`SELECT * FROM healthcare_campaigns WHERE client_id=? ORDER BY id DESC LIMIT 200`).bind(cid).all();
      return json({list:(results||[]).map(x=>({...x, filters:JSON.parse(x.filters_json||'{}')}))});
    }
    if(m==='POST'){
      const b=campaignBody(body);
      if(!b.name) return json({error:'Campaign name is required'},400);
      if(!b.template_name&&!b.message) return json({error:'Add a message or an approved template name'},400);
      const r=await env.DB.prepare(`INSERT INTO healthcare_campaigns (client_id,name,filters_json,message,template_name,template_language,template_vars,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'draft',?,?)`)
        .bind(cid,b.name,b.filters_json,b.message,b.template_name,b.template_language,b.template_vars,now,now).run();
      return json(await env.DB.prepare(`SELECT * FROM healthcare_campaigns WHERE id=?`).bind(r.meta.last_row_id).first());
    }
    if(m==='PATCH'||m==='DELETE'){
      const camp=await env.DB.prepare(`SELECT * FROM healthcare_campaigns WHERE id=? AND client_id=?`).bind(Number(body.id),cid).first();
      if(!camp) return json({error:'Not found'},404);
      if(m==='DELETE'){
        if(camp.status==='sending') return json({error:'Stop the campaign before deleting it.'},409);
        await env.DB.prepare(`DELETE FROM healthcare_campaign_recipients WHERE campaign_id=?`).bind(camp.id).run();
        await env.DB.prepare(`DELETE FROM healthcare_campaigns WHERE id=?`).bind(camp.id).run();
        return json({ok:true});
      }
      if(body.action==='stop'){
        if(camp.status!=='sending') return json({error:'Campaign is not sending'},409);
        await env.DB.prepare(`UPDATE healthcare_campaign_recipients SET status='stopped' WHERE campaign_id=? AND status='pending'`).bind(camp.id).run();
        await env.DB.prepare(`UPDATE healthcare_campaigns SET status='stopped',finished_at=?,updated_at=? WHERE id=?`).bind(now,now,camp.id).run();
        return json({ok:true});
      }
      if(camp.status!=='draft') return json({error:'Only draft campaigns can be edited. Duplicate it to send again.'},409);
      const b=campaignBody({...camp, filters:JSON.parse(camp.filters_json||'{}'), ...body});
      if(!b.name) return json({error:'Campaign name is required'},400);
      await env.DB.prepare(`UPDATE healthcare_campaigns SET name=?,filters_json=?,message=?,template_name=?,template_language=?,template_vars=?,updated_at=? WHERE id=?`)
        .bind(b.name,b.filters_json,b.message,b.template_name,b.template_language,b.template_vars,now,camp.id).run();
      return json(await env.DB.prepare(`SELECT * FROM healthcare_campaigns WHERE id=?`).bind(camp.id).first());
    }
  }

  if(p==='/healthcare/campaigns/preview' && m==='POST'){
    const list=hrAudience(await audienceRows(env,cid), body.filters||{}, today);
    return json({count:list.length, sample:list.slice(0,50)});
  }

  if(p==='/healthcare/campaigns/send' && m==='POST'){
    const camp=await env.DB.prepare(`SELECT * FROM healthcare_campaigns WHERE id=? AND client_id=?`).bind(Number(body.id),cid).first();
    if(!camp) return json({error:'Not found'},404);
    if(camp.status!=='draft') return json({error:'This campaign was already sent.'},409);
    if(!camp.template_name&&!camp.message) return json({error:'Add a message or an approved template name'},400);
    const list=hrAudience(await audienceRows(env,cid), JSON.parse(camp.filters_json||'{}'), today);
    if(!list.length) return json({error:'No patients match these filters.'},400);
    const claim=await env.DB.prepare(`UPDATE healthcare_campaigns SET status='sending',audience_count=?,sent_at=?,updated_at=? WHERE id=? AND status='draft'`).bind(list.length,now,now,camp.id).run();
    if(!claim?.meta?.changes) return json({error:'This campaign was already sent.'},409);
    for(let i=0;i<list.length;i+=50){
      await env.DB.batch(list.slice(i,i+50).map(x=>env.DB.prepare(`INSERT OR IGNORE INTO healthcare_campaign_recipients (campaign_id,client_id,phone,name,last_visit,last_service,last_doctor,status) VALUES (?,?,?,?,?,?,?,'pending')`)
        .bind(camp.id,cid,x.phone,x.name,x.last_visit,x.last_service,x.last_doctor)));
    }
    const first=await sendCampaignBatch(env, deps, c, {...camp, status:'sending'}, 25);
    return json({ok:true, audience:list.length, ...first});
  }

  if(p==='/healthcare/campaigns/recipients' && m==='GET'){
    const id=Number(url.searchParams.get('id'));
    const camp=await env.DB.prepare(`SELECT id FROM healthcare_campaigns WHERE id=? AND client_id=?`).bind(id,cid).first();
    if(!camp) return json({error:'Not found'},404);
    const {results}=await env.DB.prepare(`SELECT * FROM healthcare_campaign_recipients WHERE campaign_id=? ORDER BY CASE status WHEN 'failed' THEN 0 ELSE 1 END, name LIMIT 5000`).bind(id).all();
    return json({list:results||[]});
  }
  return json({error:'Method not allowed'},405);
}
