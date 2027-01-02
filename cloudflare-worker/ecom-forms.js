// 📋 Ecom Forms (ecommerce accounts only): the store builds a form, sends its link on WhatsApp, and
// what the customer fills in is kept here, tied to their lead, and — if the form is set to — becomes
// a draft order staff confirm from Predicted orders.
//
//   /ecom/forms               GET list · POST save · DELETE    (dashboard session)
//   /ecom/forms/submissions   GET                              (dashboard session)
//   /forms/public/<slug>      GET the form · POST an answer    (no login: frontend/form.html)
//
// The public side is create-only and says nothing about who is already a customer. A form is public
// text anyone can submit with any phone number, so an answer never overwrites a lead's data: it
// only fills in a missing name.
//
// deps = { json, isEcom(c), viewer(request,env,cid) → {error}|{c,me,full}, getClient(env,cid), formUrl(env,slug),
//          phoneKey(p), intlPhone(raw,c), myLeadPhones(env,cid,me) → Set|null, findLead(env,cid,phone) → lead|null|undefined,
//          createLead(env,cid,phone,body), nameLead(env,lead,name), createDraftOrder(env,c,fields), report(env,where,err,meta) }
import {onceForKey} from './isolate-once.js';

export const EF_TYPES=['text','long','phone','email','number','date','select'];
export const EF_MAPS=['','name','phone','email','address','items','notes'];
export const EF_MAX_FIELDS=25, EF_MAX_FORMS=50;
export const EF_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS ecom_forms (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, intro TEXT NOT NULL DEFAULT '', thanks TEXT NOT NULL DEFAULT '', fields_json TEXT NOT NULL, make_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_ecom_forms_client ON ecom_forms(client_id, id)`,
  `CREATE TABLE IF NOT EXISTS ecom_form_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, form_id INTEGER NOT NULL, submit_key TEXT NOT NULL, form_title TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', phone_key TEXT NOT NULL DEFAULT '', answers_json TEXT NOT NULL, lead_id INTEGER, order_no TEXT NOT NULL DEFAULT '', problem TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_ecom_form_sub_key ON ecom_form_submissions(form_id, submit_key)`,
  `CREATE INDEX IF NOT EXISTS idx_ecom_form_sub_client ON ecom_form_submissions(client_id, id)`,
];
const _ready=new WeakMap();
const ensure=env=>onceForKey(_ready, env.DB, async()=>{ for(const s of EF_SCHEMA) await env.DB.prepare(s).run(); return true; });
const str=(v, n)=>String(v??'').replace(/\u0000/g,'').trim().slice(0, n);
const newSlug=()=>[...crypto.getRandomValues(new Uint8Array(12))].map(b=>'abcdefghjkmnpqrstuvwxyz23456789'[b%31]).join('');

// Staff's field list → what is stored, or {error}. Every form needs one phone number: it is how an
// answer finds its lead.
export function efCleanFields(raw){
  if(!Array.isArray(raw)||!raw.length) return {error:'Add at least one question'};
  if(raw.length>EF_MAX_FIELDS) return {error:`A form can have up to ${EF_MAX_FIELDS} questions`};
  const out=[], used=new Set();
  for(let i=0; i<raw.length; i++){
    const f=raw[i]||{}, label=str(f.label, 120);
    if(!label) return {error:`Question ${i+1} needs a name`};
    const type=EF_TYPES.includes(f.type)?f.type:'text';
    let map=EF_MAPS.includes(f.map)?f.map:'';
    if(type==='phone'&&!map&&!raw.some(x=>x?.map==='phone')&&!used.has('phone')) map='phone';
    if(map==='phone'&&type!=='phone') return {error:`“${label}” is the customer’s phone, so its type must be Phone number`};
    if(map&&map!=='items'&&map!=='notes'&&used.has(map)) return {error:`Two questions are both saved as the customer’s ${map}`};
    if(map) used.add(map);
    const options=type==='select'?[...new Set((Array.isArray(f.options)?f.options:String(f.options||'').split(/[\n,]/)).map(o=>str(o, 80)).filter(Boolean))].slice(0, 40):[];
    if(type==='select'&&options.length<2) return {error:`“${label}” needs at least two choices`};
    out.push({id:'q'+(i+1), label, type, required:map==='phone'||!!f.required, map, ...(options.length?{options}:{})});
  }
  if(!used.has('phone')) return {error:'Add a Phone number question — it connects the answer to the customer’s lead'};
  return {fields:out};
}

// A customer's answers → {answers:[{label,value,map}], by:{name,phone,…}} or {error, field}.
export function efReadAnswers(fields, given){
  const answers=[], by={};
  for(const f of fields){
    let v=str(given?.[f.id], f.type==='long'?2000:300);
    if(!v){ if(f.required) return {error:`Please fill in “${f.label}”`, field:f.id}; continue; }
    if(f.type==='phone'){ v=v.replace(/[^0-9+]/g,''); const d=v.replace(/\D/g,''); if(d.length<7||d.length>15) return {error:`Please check the phone number in “${f.label}”`, field:f.id}; }
    if(f.type==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return {error:`Please check the email in “${f.label}”`, field:f.id};
    if(f.type==='number'&&!Number.isFinite(Number(v))) return {error:`“${f.label}” must be a number`, field:f.id};
    if(f.type==='date'&&!/^\d{4}-\d{2}-\d{2}$/.test(v)) return {error:`Please pick a date for “${f.label}”`, field:f.id};
    if(f.type==='select'&&!f.options.includes(v)) return {error:`Please choose one of the options for “${f.label}”`, field:f.id};
    answers.push({label:f.label, value:v, map:f.map});
    if(f.map==='items'||f.map==='notes') (by[f.map]??=[]).push(`${f.label}: ${v}`);
    else if(f.map) by[f.map]=v;
  }
  return {answers, by};
}
export function efOrderFields(title, {answers, by}){
  const rest=answers.filter(a=>!a.map||a.map==='notes').map(a=>`${a.label}: ${a.value}`);
  return {customer_name:by.name||'', customer_email:by.email||'', delivery_address:by.address||'',
    items:(by.items||[]).join(', ').slice(0, 2000)||title, notes:[`From the form “${title}”.`, ...rest].join('\n').slice(0, 4000)};
}

const parse=r=>{ try{ return JSON.parse(r.fields_json); }catch(e){ return []; } };
const outForm=(env, deps, r, n)=>({id:r.id, title:r.title, intro:r.intro, thanks:r.thanks, fields:parse(r), make_order:!!r.make_order, active:!!r.active,
  url:deps.formUrl(env, r.slug), answers:n?.n||0, last_at:n?.last_at||null});

async function mine(env, deps, v){ return v.full?null:deps.myLeadPhones(env, String(v.c.Id), v.me); }

async function handleList(env, deps, v){
  const cid=Number(v.c.Id);
  const {results}=await env.DB.prepare(`SELECT * FROM ecom_forms WHERE client_id=? AND deleted_at IS NULL ORDER BY id DESC`).bind(cid).all();
  const counts=new Map();
  if(v.full) for(const r of (await env.DB.prepare(`SELECT form_id, COUNT(*) n, MAX(created_at) last_at FROM ecom_form_submissions WHERE client_id=? GROUP BY form_id`).bind(cid).all()).results||[]) counts.set(r.form_id, r);
  return deps.json({forms:(results||[]).map(r=>outForm(env, deps, r, counts.get(r.id))), can_edit:v.full});
}
async function handleSave(env, deps, v, b){
  if(!v.full) return deps.json({error:'Only the account owner, an Admin or a General Manager can change forms'}, 403);
  const cid=Number(v.c.Id), title=str(b.title, 120);
  if(!title) return deps.json({error:'Give the form a name'}, 400);
  const f=efCleanFields(b.fields);
  if(f.error) return deps.json({error:f.error}, 400);
  const at=new Date().toISOString(), vals=[title, str(b.intro, 1000), str(b.thanks, 500), JSON.stringify(f.fields), b.make_order?1:0, b.active===false?0:1, at];
  let id=Number(b.id)||0;
  if(id){
    const r=await env.DB.prepare(`UPDATE ecom_forms SET title=?, intro=?, thanks=?, fields_json=?, make_order=?, active=?, updated_at=? WHERE id=? AND client_id=? AND deleted_at IS NULL`).bind(...vals, id, cid).run();
    if(!r.meta?.changes) return deps.json({error:'Form not found'}, 404);
  }else{
    const n=await env.DB.prepare(`SELECT COUNT(*) n FROM ecom_forms WHERE client_id=? AND deleted_at IS NULL`).bind(cid).first();
    if((n?.n||0)>=EF_MAX_FORMS) return deps.json({error:`You can have up to ${EF_MAX_FORMS} forms — delete one first`}, 400);
    const r=await env.DB.prepare(`INSERT INTO ecom_forms (title, intro, thanks, fields_json, make_order, active, updated_at, client_id, slug, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(...vals, cid, newSlug(), v.me, at).run();
    id=Number(r.meta?.last_row_id);
  }
  const row=await env.DB.prepare(`SELECT * FROM ecom_forms WHERE id=? AND client_id=?`).bind(id, cid).first();
  return deps.json({ok:true, form:outForm(env, deps, row)});
}
async function handleDelete(env, deps, v, b){
  if(!v.full) return deps.json({error:'Only the account owner, an Admin or a General Manager can change forms'}, 403);
  const r=await env.DB.prepare(`UPDATE ecom_forms SET deleted_at=? WHERE id=? AND client_id=? AND deleted_at IS NULL`).bind(new Date().toISOString(), Number(b.id)||0, Number(v.c.Id)).run();
  return r.meta?.changes?deps.json({ok:true}):deps.json({error:'Form not found'}, 404);
}
async function handleSubmissions(env, deps, v, url){
  const cid=Number(v.c.Id), form=Number(url.searchParams.get('form_id'))||0;
  const phones=await mine(env, deps, v);
  if(!v.full&&!phones) return deps.json({error:'Could not check which answers are yours — try again in a minute'}, 503);
  const {results}=await env.DB.prepare(`SELECT * FROM ecom_form_submissions WHERE client_id=? ${form?'AND form_id=?':''} ORDER BY id DESC LIMIT ?`).bind(...[cid, ...(form?[form]:[]), v.full?300:3000]).all();
  const list=(results||[]).filter(r=>v.full||phones.has(r.phone_key)).slice(0, 300);
  return deps.json({list:list.map(r=>({id:r.id, form_id:r.form_id, form_title:r.form_title, name:r.name, phone:r.phone, answers:JSON.parse(r.answers_json), lead_id:r.lead_id, order_no:r.order_no, problem:v.full?r.problem:'', created_at:r.created_at}))});
}

async function publicForm(env, deps, slug){
  if(!/^[a-z0-9]{6,40}$/.test(slug)) return null;
  const f=await env.DB.prepare(`SELECT * FROM ecom_forms WHERE slug=? AND deleted_at IS NULL AND active=1`).bind(slug).first();
  const c=f?await deps.getClient(env, String(f.client_id)):null;
  return c&&deps.isEcom(c)?{f, c}:null;
}
async function handlePublicGet(env, deps, slug){
  const p=await publicForm(env, deps, slug);
  if(!p) return deps.json({error:'This form is no longer open'}, 404);
  return deps.json({store:String(p.c.client_name||''), title:p.f.title, intro:p.f.intro, thanks:p.f.thanks,
    fields:parse(p.f).map(({id, label, type, required, options})=>({id, label, type, required, ...(options?{options}:{})}))});
}
async function handlePublicPost(request, env, deps, slug){
  const p=await publicForm(env, deps, slug);
  if(!p) return deps.json({error:'This form is no longer open'}, 404);
  const {f, c}=p, cid=Number(c.Id);
  const b=await request.json().catch(()=>({}));
  if(str(b.website, 10)) return deps.json({ok:true});            // hidden field only a bot fills in
  const got=efReadAnswers(parse(f), b.answers);
  if(got.error) return deps.json({error:got.error, field:got.field}, 400);
  const phone=deps.intlPhone(got.by.phone, c)||got.by.phone.replace(/\D/g,'');
  const key=str(b.key, 64).replace(/[^\w-]/g,'')||crypto.randomUUID();
  // The answer is stored before anything else, once per page load (a double tap is the same key).
  const ins=await env.DB.prepare(`INSERT OR IGNORE INTO ecom_form_submissions (client_id, form_id, submit_key, form_title, name, phone, phone_key, answers_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(cid, f.id, key, f.title, str(got.by.name, 200), phone, deps.phoneKey(phone), JSON.stringify(got.answers.map(({label, value})=>({label, value}))), new Date().toISOString()).run();
  if(!ins.meta?.changes) return deps.json({ok:true});
  // From here on the customer is done: a problem below is shown to staff, not to them.
  const problems=[]; let leadId=null, orderNo='';
  try{
    const lead=await deps.findLead(env, String(cid), phone);
    if(lead===undefined) throw new Error('leads could not be read');
    if(lead){ leadId=Number(lead.Id); if(got.by.name&&!String(lead.Name||'').trim()) await deps.nameLead(env, lead, str(got.by.name, 200)); }
    else leadId=Number(await deps.createLead(env, String(cid), phone, {ClientId:String(cid), Name:str(got.by.name, 200), Phone:phone, Stage:'new', CreatedVia:'web'}))||null;
    if(!leadId) throw new Error('the lead could not be created');
  }catch(e){ problems.push('Lead not linked: '+String(e?.message||e).slice(0, 200)); await deps.report(env, 'ecom form lead', e, {clientId:cid, form:f.id}).catch(()=>{}); }
  if(f.make_order){
    try{ orderNo=await deps.createDraftOrder(env, c, {customer_phone:phone, ...efOrderFields(f.title, got)}); }
    catch(e){ problems.push('Draft order not created: '+String(e?.message||e).slice(0, 200)); await deps.report(env, 'ecom form order', e, {clientId:cid, form:f.id}).catch(()=>{}); }
  }
  await env.DB.prepare(`UPDATE ecom_form_submissions SET lead_id=?, order_no=?, problem=? WHERE form_id=? AND submit_key=?`).bind(leadId, orderNo||'', problems.join(' · '), f.id, key).run().catch(()=>{});
  return deps.json({ok:true});
}

export async function efHandleRoute(request, env, deps, url){
  const p=url.pathname, m=request.method;
  if(!env.DB) return deps.json({error:'Forms are not available right now'}, 503);
  if(p.startsWith('/forms/public/')){
    await ensure(env);
    const slug=p.slice('/forms/public/'.length);
    if(m==='GET') return handlePublicGet(env, deps, slug);
    if(m==='POST') return handlePublicPost(request, env, deps, slug);
    return deps.json({error:'Method not allowed'}, 405);
  }
  const body=m==='GET'?{}:await request.json().catch(()=>({}));
  const cid=String(body.client_id||url.searchParams.get('client_id')||'');
  if(!cid) return deps.json({error:'client_id required'}, 400);
  const v=await deps.viewer(request, env, cid);
  if(v.error) return v.error;
  if(!deps.isEcom(v.c)) return deps.json({error:'Forms are part of the Ecommerce module'}, 403);
  await ensure(env);
  if(p==='/ecom/forms/submissions'&&m==='GET') return handleSubmissions(env, deps, v, url);
  if(p==='/ecom/forms'&&m==='GET') return handleList(env, deps, v);
  if(p==='/ecom/forms'&&m==='POST') return handleSave(env, deps, v, body);
  if(p==='/ecom/forms'&&m==='DELETE') return handleDelete(env, deps, v, body);
  return deps.json({error:'Not found'}, 404);
}
