import {isolateOnce} from './isolate-once.js';
// ── Template Broadcast jobs (Campaigns → Template Broadcast, broadcast.html) ──────────────────────
// A template broadcast is stored as a job plus one row per recipient, and sent by the Worker in
// batches — by default 250 recipients, then a 5-minute break, then the next 250 — until every
// recipient is done. It runs on the once-a-minute cron (worker.js scheduled()), so the page can be
// closed while it sends, and it can be paused, resumed or cancelled from the page.
//
// Only recipients with a valid mobile number are queued (bcMobileNumber); the page hides the rest
// with the same rules (broadcast.html bcMobileNumber — keep the two in step).
//
//   bc_jobs       one row per broadcast: template, variables, counts, status, next_at (when the
//                 next batch is due), claimed_until (a running batch's lock).
//   bc_job_items  one row per recipient: lead, phone, conversation, status pending/sent/failed/
//                 skipped, error.
//
// Sending itself is the caller's (deps.makeSender, worker.js) so this file stays testable.

const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS bc_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', template_name TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', total INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'running', batch_size INTEGER NOT NULL DEFAULT 250, gap_ms INTEGER NOT NULL DEFAULT 300000, batches_done INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, claimed_until INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_bc_jobs_due ON bc_jobs(status, next_at)`,
  `CREATE INDEX IF NOT EXISTS idx_bc_jobs_client ON bc_jobs(client_id, id)`,
  `CREATE TABLE IF NOT EXISTS bc_job_items (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, lead_id INTEGER, name TEXT NOT NULL DEFAULT '', product TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', conv_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', error TEXT NOT NULL DEFAULT '', sent_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_bc_job_items_job ON bc_job_items(job_id, status, id)`,
];
export const BCJ_BATCH_DEFAULT=250, BCJ_GAP_MIN_DEFAULT=5, BCJ_MAX_RECIPIENTS=50000;
const CLAIM_MS=20*60*1000;
const _ready=isolateOnce(async env=>{ for(const s of SCHEMA) await env.DB.prepare(s).run(); return true; });
export function _resetBroadcastJobs(){ _ready.reset(); }
export function bcjEnsure(env){
  if(!env?.DB) return Promise.resolve(false);
  return _ready(env).catch(e=>{ console.error('[broadcast-jobs] schema', e?.message||e); return false; });
}

// ── Mobile number check ──
// National mobile number length and first digit for the countries this app's clients mostly
// message. A number from a country not listed only needs a plausible international length.
const MOBILE_RULES={
  '91':{len:[10], start:/^[6-9]/},      // India
  '971':{len:[9], start:/^5/},          // UAE
  '973':{len:[8], start:/^[36]/},       // Bahrain
  '966':{len:[9], start:/^5/},          // Saudi Arabia
  '968':{len:[8], start:/^[79]/},       // Oman
  '974':{len:[8], start:/^[3567]/},     // Qatar
  '965':{len:[8], start:/^[569]/},      // Kuwait
  '92':{len:[10], start:/^3/},          // Pakistan
  '880':{len:[10], start:/^1/},         // Bangladesh
  '977':{len:[10], start:/^9/},         // Nepal
  '94':{len:[9], start:/^7/},           // Sri Lanka
  '63':{len:[10], start:/^9/},          // Philippines
  '20':{len:[10], start:/^1/},          // Egypt
  '962':{len:[9], start:/^7/},          // Jordan
  '44':{len:[10], start:/^7/},          // UK
  '1':{len:[10], start:/^[2-9]/},       // US / Canada
  '61':{len:[9], start:/^4/},           // Australia
  '65':{len:[8], start:/^[89]/},        // Singapore
  '60':{len:[9,10], start:/^1/},        // Malaysia
};
const CC_BY_LENGTH=Object.keys(MOBILE_RULES).sort((a,b)=>b.length-a.length);
// The number WhatsApp should be sent to (digits with country code), or '' when it isn't a valid
// mobile number. Local numbers (no + / 00) of 8–10 digits get the client's default country code,
// the same rule as worker.js waTemplateRecipient.
export function bcMobileNumber(phone, defaultCc='91'){
  let raw=String(phone||'').trim();
  if(!raw||/^ig:/i.test(raw)) return '';
  const intl=/^(\+|00)/.test(raw);
  let d=raw.replace(/\D/g,'');
  if(intl&&raw.startsWith('00')) d=d.slice(2);
  if(!intl){
    d=d.replace(/^0+/,'');
    const cc=String(defaultCc||'').replace(/\D/g,'');
    if(cc&&d.length>=8&&d.length<=10) d=cc+d;
  }
  if(d.length<10||d.length>15) return '';
  if(/^(\d)\1+$/.test(d)) return '';
  const cc=CC_BY_LENGTH.find(c=>d.startsWith(c));
  if(cc){
    const nat=d.slice(cc.length), rule=MOBILE_RULES[cc];
    if(!rule.len.includes(nat.length)||!rule.start.test(nat)) return '';
    if(/^(\d)\1+$/.test(nat)) return '';
  }
  return d;
}

// ── Personalisation, same as the page's: {{name}} / {{product}} inside a variable's value. ──
export function bcjVars(vars, personalize, item){
  return (Array.isArray(vars)?vars:[]).map(v=>{
    const t=String(v??'');
    return personalize?t.replace(/\{\{name\}\}/gi, item?.name||'').replace(/\{\{product\}\}/gi, item?.product||''):t;
  });
}
export function bcjFill(body, vars){
  let out=String(body||'');
  (vars||[]).forEach((v,i)=>{ out=out.split(`{{${i+1}}}`).join(v); });
  return out;
}

// ── Create ──
// input: {template:{name, language, category, components}, rich, body_text, vars, personalize,
// inbox_id, header_media_url, cards:[{media_url, vars}], buttons, batch_size, gap_minutes,
// recipients:[{lead_id, name, product, phone, conv_id}]}
export async function bcjCreate(env, {clientId, createdBy='', input={}, defaultCc='91', now=Date.now()}){
  if(!await bcjEnsure(env)) return {error:'Broadcast storage is not available on the server.', status:503};
  const t=input.template||{};
  const name=String(t.name||'').trim();
  if(!name) return {error:'Choose a template first.', status:400};
  const list=Array.isArray(input.recipients)?input.recipients:[];
  if(!list.length) return {error:'Select at least one lead.', status:400};
  if(list.length>BCJ_MAX_RECIPIENTS) return {error:`At most ${BCJ_MAX_RECIPIENTS} leads per broadcast.`, status:400};
  const batchSize=Math.min(1000, Math.max(25, parseInt(input.batch_size)||BCJ_BATCH_DEFAULT));
  const gapMin=Math.min(120, Math.max(1, parseInt(input.gap_minutes)||BCJ_GAP_MIN_DEFAULT));
  const payload={
    template:{name, language:String(t.language||t.language_code||'en'), category:String(t.category||'MARKETING'), components:Array.isArray(t.components)?t.components:[]},
    rich:!!input.rich, body_text:String(input.body_text||'').slice(0,4000),
    vars:(Array.isArray(input.vars)?input.vars:[]).map(v=>String(v??'').slice(0,1000)).slice(0,20),
    personalize:!!input.personalize, inbox_id:input.inbox_id?String(input.inbox_id):'',
    header_media_url:String(input.header_media_url||''),
    cards:(Array.isArray(input.cards)?input.cards:[]).slice(0,10).map(c=>({media_url:String(c?.media_url||''), vars:(Array.isArray(c?.vars)?c.vars:[]).map(v=>String(v??''))})),
    buttons:(Array.isArray(input.buttons)?input.buttons:[]).map(b=>String(b||'')).slice(0,10),
  };
  // Valid mobiles only, one message per number.
  const seen=new Set(), rows=[];
  let skipped=0;
  for(const r of list){
    const phone=bcMobileNumber(r?.phone, defaultCc);
    const key=phone.slice(-10);
    const status=!phone?'skipped':seen.has(key)?'skipped':'pending';
    const error=!phone?'Not a valid mobile number':status==='skipped'?'Duplicate number':'';
    if(phone) seen.add(key);
    if(status==='skipped') skipped++;
    rows.push([Number(r?.lead_id)||null, String(r?.name||'').slice(0,120), String(r?.product||'').slice(0,120), phone||String(r?.phone||'').slice(0,40), String(r?.conv_id||'').slice(0,40), status, error]);
  }
  const total=rows.length-skipped;
  if(!total) return {error:'None of the selected leads has a valid mobile number.', status:400};
  const ins=await env.DB.prepare(`INSERT INTO bc_jobs (client_id, created_by, template_name, payload, total, skipped, status, batch_size, gap_ms, next_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(Number(clientId), String(createdBy||'').slice(0,200), name, JSON.stringify(payload), total, skipped, 'running', batchSize, gapMin*60000, now, now, now).run();
  const jobId=Number(ins?.meta?.last_row_id);
  const stmt=`INSERT INTO bc_job_items (job_id, lead_id, name, product, phone, conv_id, status, error) VALUES (?,?,?,?,?,?,?,?)`;
  for(let i=0;i<rows.length;i+=100){
    const chunk=rows.slice(i,i+100).map(r=>env.DB.prepare(stmt).bind(jobId, ...r));
    await env.DB.batch(chunk);
  }
  return {job:await bcjGet(env, clientId, jobId)};
}

function jobOut(j){
  if(!j) return null;
  const pending=Math.max(0, Number(j.total)-Number(j.sent)-Number(j.failed));
  let p={}; try{ p=JSON.parse(j.payload||'{}'); }catch(e){}
  return {id:j.id, template_name:j.template_name, status:j.status, total:j.total, sent:j.sent, failed:j.failed, skipped:j.skipped, pending,
    batch_size:j.batch_size, gap_minutes:Math.round(j.gap_ms/60000), batches_done:j.batches_done, batches_total:Math.ceil(Number(j.total)/Math.max(1,Number(j.batch_size))),
    next_at:j.status==='running'?j.next_at:null, sending_now:Number(j.claimed_until)>Date.now(), last_error:j.last_error, created_by:j.created_by,
    created_at:j.created_at, finished_at:j.finished_at, rich:!!p.rich};
}
export async function bcjGet(env, clientId, jobId){
  if(!await bcjEnsure(env)) return null;
  return jobOut(await env.DB.prepare(`SELECT * FROM bc_jobs WHERE id=? AND client_id=?`).bind(Number(jobId), Number(clientId)).first());
}
export async function bcjList(env, clientId, limit=10){
  if(!await bcjEnsure(env)) return [];
  const {results}=await env.DB.prepare(`SELECT * FROM bc_jobs WHERE client_id=? ORDER BY id DESC LIMIT ?`).bind(Number(clientId), limit).all();
  return (results||[]).map(jobOut);
}
export async function bcjProblems(env, clientId, jobId, limit=100){
  const j=await bcjGet(env, clientId, jobId); if(!j) return null;
  const {results}=await env.DB.prepare(`SELECT lead_id, name, phone, status, error FROM bc_job_items WHERE job_id=? AND status IN ('failed','skipped') ORDER BY status, id LIMIT ?`).bind(Number(jobId), limit).all();
  return results||[];
}
export async function bcjSetStatus(env, clientId, jobId, action, now=Date.now()){
  const j=await bcjGet(env, clientId, jobId);
  if(!j) return {error:'Broadcast not found', status:404};
  if(j.status==='done'||j.status==='cancelled') return {error:`This broadcast is already ${j.status==='done'?'finished':'cancelled'}.`, status:400};
  if(action==='pause') await env.DB.prepare(`UPDATE bc_jobs SET status='paused', updated_at=? WHERE id=?`).bind(now, j.id).run();
  else if(action==='resume') await env.DB.prepare(`UPDATE bc_jobs SET status='running', next_at=?, last_error='', updated_at=? WHERE id=?`).bind(now, now, j.id).run();
  else if(action==='cancel') await env.DB.prepare(`UPDATE bc_jobs SET status='cancelled', updated_at=?, finished_at=? WHERE id=?`).bind(now, now, j.id).run();
  else return {error:'Unknown action', status:400};
  return {job:await bcjGet(env, clientId, jobId)};
}

// ── Runner (once-a-minute cron) ──
// deps: getClient(clientId) → client row; makeSender(env, client, payload) → async send(item) →
// {ok, error, fatal}. A fatal error (no WhatsApp credentials, Chatwoot not set up) pauses the job
// with that reason instead of failing every remaining recipient. sleep(ms) spaces sends out.
export async function bcjRunDue(env, deps, {now=Date.now(), maxJobs=3, pauseMs=200}={}){
  const out={jobs:0, sent:0, failed:0};
  if(!await bcjEnsure(env)) return out;
  const {results}=await env.DB.prepare(`SELECT * FROM bc_jobs WHERE status='running' AND next_at<=? AND claimed_until<? ORDER BY next_at LIMIT ?`).bind(now, now, maxJobs).all();
  for(const job of results||[]){
    const claim=await env.DB.prepare(`UPDATE bc_jobs SET claimed_until=? WHERE id=? AND status='running' AND claimed_until<?`).bind(now+CLAIM_MS, job.id, now).run();
    if(!claim?.meta?.changes) continue;
    out.jobs++;
    const r=await runBatch(env, deps, job, pauseMs).catch(e=>({sent:0, failed:0, error:e?.message||String(e)}));
    out.sent+=r.sent; out.failed+=r.failed;
  }
  return out;
}
async function runBatch(env, deps, job, pauseMs){
  let payload={}; try{ payload=JSON.parse(job.payload||'{}'); }catch(e){}
  const {results:items}=await env.DB.prepare(`SELECT * FROM bc_job_items WHERE job_id=? AND status='pending' ORDER BY id LIMIT ?`).bind(job.id, job.batch_size).all();
  const finish=async(fields)=>{
    const t=Date.now();
    const sets=Object.keys(fields).map(k=>`${k}=?`).join(', ');
    await env.DB.prepare(`UPDATE bc_jobs SET ${sets}, claimed_until=0, updated_at=? WHERE id=?`).bind(...Object.values(fields), t, job.id).run();
  };
  if(!items?.length){ await finish({status:'done', finished_at:Date.now()}); return {sent:0, failed:0}; }
  const client=await deps.getClient(job.client_id);
  if(!client){ await finish({status:'paused', last_error:'Account not found'}); return {sent:0, failed:0}; }
  let send;
  try{ send=await deps.makeSender(env, client, payload); }
  catch(e){ await finish({status:'paused', last_error:String(e?.message||e).slice(0,300)}); return {sent:0, failed:0}; }
  let sent=0, failed=0, fatal='';
  for(let i=0;i<items.length;i++){
    // Paused or cancelled from the page mid-batch: stop here; unsent recipients stay pending.
    if(i&&i%25===0){
      const st=await env.DB.prepare(`SELECT status FROM bc_jobs WHERE id=?`).bind(job.id).first();
      if(st?.status!=='running') break;
    }
    const it=items[i];
    let res;
    try{ res=await send(it); }catch(e){ res={ok:false, error:e?.message||String(e)}; }
    if(res?.fatal){ fatal=String(res.error||'Sending stopped').slice(0,300); break; }
    if(res?.ok){ sent++; await env.DB.prepare(`UPDATE bc_job_items SET status='sent', error='', sent_at=? WHERE id=?`).bind(Date.now(), it.id).run(); }
    else{ failed++; await env.DB.prepare(`UPDATE bc_job_items SET status='failed', error=?, sent_at=? WHERE id=?`).bind(String(res?.error||'Failed').slice(0,300), Date.now(), it.id).run(); }
    if(pauseMs&&deps.sleep) await deps.sleep(pauseMs);
  }
  const left=await env.DB.prepare(`SELECT COUNT(*) AS n FROM bc_job_items WHERE job_id=? AND status='pending'`).bind(job.id).first();
  const cur=await env.DB.prepare(`SELECT status FROM bc_jobs WHERE id=?`).bind(job.id).first();
  const base={sent:Number(job.sent)+sent, failed:Number(job.failed)+failed, batches_done:Number(job.batches_done)+1};
  if(fatal) await finish({...base, status:'paused', last_error:fatal});
  else if(!Number(left?.n)) await finish({...base, status:'done', finished_at:Date.now()});
  else if(cur?.status!=='running') await finish(base);
  else await finish({...base, next_at:Date.now()+Number(job.gap_ms)});
  return {sent, failed};
}

// ── HTTP routes: /broadcast/jobs … ──
// deps: json(data, status), defaultCc(client) → country code, getClient(cid).
export async function bcjHandle(request, env, payload, url, deps){
  const p=url.pathname;
  if(!p.startsWith('/broadcast/jobs')) return null;
  const cid=payload.cid;
  if(p==='/broadcast/jobs'&&request.method==='POST'){
    const input=await request.json().catch(()=>({}));
    const c=await deps.getClient(cid);
    const r=await bcjCreate(env, {clientId:cid, createdBy:payload.email||'', input, defaultCc:deps.defaultCc(c)});
    return r.error?deps.json({error:r.error}, r.status||400):deps.json({ok:true, job:r.job});
  }
  if(p==='/broadcast/jobs'&&request.method==='GET') return deps.json({list:await bcjList(env, cid)});
  const m=p.match(/^\/broadcast\/jobs\/(\d+)(?:\/(pause|resume|cancel|problems))?$/);
  if(!m) return deps.json({error:'Not found'}, 404);
  const [, id, action]=m;
  if(!action&&request.method==='GET'){ const j=await bcjGet(env, cid, id); return j?deps.json({job:j}):deps.json({error:'Broadcast not found'}, 404); }
  if(action==='problems'&&request.method==='GET'){ const l=await bcjProblems(env, cid, id); return l?deps.json({list:l}):deps.json({error:'Broadcast not found'}, 404); }
  if(action&&request.method==='POST'){ const r=await bcjSetStatus(env, cid, id, action); return r.error?deps.json({error:r.error}, r.status):deps.json({ok:true, job:r.job}); }
  return deps.json({error:'Not found'}, 404);
}
