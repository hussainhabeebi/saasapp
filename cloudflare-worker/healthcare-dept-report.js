// 🏥 Reports → Departments (healthcare): which department each lead is for.
// A booked appointment decides first (its doctor's, else its service's department). Otherwise the
// patient's own chat messages are matched against department names, service names / short labels /
// aliases and doctor names / specialisations — the department with the most mentions wins.
// Pure: worker.js loads the rows and serves GET /reports/healthcare-departments.

export function hdNorm(value){
  return String(value||'').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

// Words too common to point at a department on their own.
const GENERIC=new Set(['general', 'consultation', 'checkup', 'check', 'test', 'tests', 'doctor', 'dr', 'clinic', 'service',
  'services', 'department', 'appointment', 'medical', 'medicine', 'centre', 'center', 'care', 'health', 'the', 'and', 'of']);

// Phrases → department, strongest first. departments [{id,name}], services [{department_id,name,
// short_label,aliases}], doctors [{department_id,name,specialization}].
export function hdKeywords({departments=[], services=[], doctors=[]}={}){
  const ids=new Set(departments.map(d=>Number(d.id)));
  const out=[];
  const add=(dept, text, weight)=>{
    const p=hdNorm(text).replace(/^dr /, '');
    if(!ids.has(Number(dept)) || p.length<3 || GENERIC.has(p)) return;
    out.push({dept:Number(dept), phrase:p, weight});
  };
  for(const d of departments){
    add(d.id, d.name, 3);
    // "Dental Department" → also "dental".
    const core=hdNorm(d.name).split(' ').filter(w=>!GENERIC.has(w)).join(' ');
    if(core && core!==hdNorm(d.name)) add(d.id, core, 3);
  }
  for(const s of services){
    add(s.department_id, s.name, 2);
    add(s.department_id, s.short_label, 2);
    for(const a of String(s.aliases||'').split(/[,;\n|]/)) add(s.department_id, a, 2);
    // Single distinctive words of a service ("Child Vaccination" → "vaccination").
    for(const w of hdNorm(s.name).split(' ')) if(w.length>=5) add(s.department_id, w, 1);
  }
  for(const d of doctors){
    add(d.department_id, d.name, 2);
    add(d.department_id, d.specialization, 1);
  }
  const seen=new Set();
  return out.filter(k=>{ const key=`${k.dept}|${k.phrase}`; if(seen.has(key)) return false; seen.add(key); return true; })
    .sort((a, b)=>b.phrase.length-a.phrase.length);
}

// Department scores for one text: {deptId: score}.
export function hdScoreText(text, keywords){
  const t=` ${hdNorm(text)} `;
  const scores={};
  if(t.trim()==='') return scores;
  // One message counts once per department ("teeth cleaning" is not also "cleaning").
  for(const k of keywords) if(t.includes(` ${k.phrase} `)) scores[k.dept]=Math.max(scores[k.dept]||0, k.weight);
  return scores;
}

// lead → {d: department id, via: 'appointment' | 'chat'}.
// appointments [{lead_id, doctor_id, service_id, appointment_date, created_at}]; messages
// [{lead_id, content}] (the patient's own messages); services / doctors as for hdKeywords.
export function hdAssignLeads({appointments=[], messages=[], departments=[], services=[], doctors=[]}={}){
  const svcDept=new Map(services.map(s=>[Number(s.id), Number(s.department_id)||0]));
  const docDept=new Map(doctors.map(d=>[Number(d.id), Number(d.department_id)||0]));
  const ids=new Set(departments.map(d=>Number(d.id)));
  const apptDept=a=>{ const d=docDept.get(Number(a.doctor_id))||svcDept.get(Number(a.service_id))||0; return ids.has(d)?d:0; };
  const out={};
  // Newest appointment per lead decides.
  const sorted=appointments.slice().sort((a, b)=>String(b.created_at||b.appointment_date||'').localeCompare(String(a.created_at||a.appointment_date||'')));
  for(const a of sorted){
    const lead=Number(a.lead_id); if(!lead || out[lead]) continue;
    const d=apptDept(a); if(d) out[lead]={d, via:'appointment'};
  }
  const keywords=hdKeywords({departments, services, doctors});
  if(keywords.length){
    const totals={};
    for(const m of messages){
      const lead=Number(m.lead_id); if(!lead || out[lead]) continue;
      const s=hdScoreText(m.content, keywords);
      for(const [d, n] of Object.entries(s)){ const t=totals[lead]||(totals[lead]={}); t[d]=(t[d]||0)+n; }
    }
    for(const [lead, s] of Object.entries(totals)){
      const best=Object.entries(s).sort((a, b)=>b[1]-a[1]||Number(a[0])-Number(b[0]))[0];
      if(best) out[lead]={d:Number(best[0]), via:'chat'};
    }
  }
  return out;
}

// Appointments per department: {deptId: {booked, completed, cancelled, no_show}}.
export function hdAppointmentsByDept({appointments=[], services=[], doctors=[], departments=[]}={}){
  const svcDept=new Map(services.map(s=>[Number(s.id), Number(s.department_id)||0]));
  const docDept=new Map(doctors.map(d=>[Number(d.id), Number(d.department_id)||0]));
  const ids=new Set(departments.map(d=>Number(d.id)));
  const out={};
  for(const a of appointments){
    let d=docDept.get(Number(a.doctor_id))||svcDept.get(Number(a.service_id))||0;
    if(!ids.has(d)) d=0;
    const r=out[d]||(out[d]={booked:0, completed:0, cancelled:0, no_show:0});
    r.booked++;
    const st=String(a.status||'').toLowerCase();
    if(st==='completed') r.completed++;
    else if(st==='cancelled' || st==='canceled') r.cancelled++;
    else if(st==='no_show' || st==='no-show' || st==='noshow') r.no_show++;
  }
  return out;
}
