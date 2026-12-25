/* ── 🏔️ KMC → Message Library: WhatsApp templates, edited and sent for approval from the library ──
   A library message goes to WhatsApp as lv_kmc_<stage>_<n>_<en|ml> and is kept with Follow-up V3's own
   templates (followup_v3_templates), so once approved the Drip Builder offers it.
   An existing template is changed in place (same name), so a campaign that uses it keeps working.

     GET  /kmc/templates                                   → {connected, list, error}
     POST /kmc/templates/submit {key, label, body, category} → a new template (admin)
     POST /kmc/templates/edit   {id, name, body, category}   → change and resubmit (admin) */
import {fv3CustomTemplate, fv3EnsureSchema, fv3SubmitTemplate, fv3TemplateRows} from './followup-v3.js';

const err=(status,message)=>Object.assign(new Error(message),{status});
const GRAPH='https://graph.facebook.com/v21.0/';
const FIELDS='id,name,status,language,category,components,rejected_reason';
const KEY=/^kmc_[a-z_]+_\d{1,2}_(en|ml)$/;
const EDITABLE=['APPROVED','REJECTED','PAUSED'];   // the only ones WhatsApp lets be changed
const part=(t,type)=>(t.components||[]).find(x=>String(x?.type||'').toUpperCase()===type);
const vars=s=>Math.max(0,...[...String(s||'').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(m=>Number(m[1])));
const NOT_CONNECTED='Connect the WhatsApp Cloud API in Settings → Channels first: templates are sent to your WhatsApp account.';

// Why it can't be changed here ('' = it can).
export function kmcTemplateLocked(t){
  const st=String(t.status||'').toUpperCase();
  if(!EDITABLE.includes(st)) return /PENDING|APPEAL/.test(st)?'WhatsApp is still reviewing it. You can change it once they answer.':'WhatsApp does not allow changes to it now.';
  const head=part(t,'HEADER');
  if((head&&String(head.format||'TEXT').toUpperCase()!=='TEXT')||part(t,'CAROUSEL')||String(t.category).toUpperCase()==='AUTHENTICATION'||!part(t,'BODY')) return 'It has a picture, file or special layout: change it in WhatsApp Manager.';
  return t.id?'':'Change it in WhatsApp Manager.';
}
const reason=t=>{ const r=String(t.rejected_reason||''); return String(t.status).toUpperCase()==='REJECTED'?(r&&r!=='NONE'?r.replace(/_/g,' ').toLowerCase():'WhatsApp gave no reason'):''; };
const out=t=>({id:String(t.id||''),name:t.name,language:t.language,category:t.category||'',status:String(t.status||'UNKNOWN').toUpperCase(),
  body:String(part(t,'BODY')?.text||''),error:reason(t),locked:kmcTemplateLocked(t)});

async function graph(creds,path,body){
  const r=await fetch(GRAPH+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${creds.wa_token}`,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}).catch(()=>null);
  const d=await r?.json().catch(()=>({}))||{};
  if(!r?.ok) throw err(502,String(d.error?.error_user_msg||d.error?.message||'WhatsApp did not answer. Try again in a minute.').slice(0,300));
  return d;
}
async function all(creds){
  const list=[]; let after='';
  for(let i=0;i<5;i++){
    const d=await graph(creds,`${creds.waba_id}/message_templates?fields=${FIELDS}&limit=200${after?'&after='+encodeURIComponent(after):''}`);
    list.push(...(d.data||[]));
    after=d.paging?.next?d.paging?.cursors?.after||'':'';
    if(!after) break;
  }
  return list;
}
const named=async(creds,name)=>((await graph(creds,`${creds.waba_id}/message_templates?name=${encodeURIComponent(name)}&fields=${FIELDS}&limit=50`)).data||[]).filter(t=>t.name===name);

// null = not one of these routes.
export async function kmcTemplatesRoute({env,c,cid,path,method,body,need,json,deps}){
  if(!path.startsWith('/templates')||!deps?.templateCreds) return null;
  const creds=await deps.templateCreds(env,c), connected=!!(creds?.waba_id&&creds?.wa_token);
  await fv3EnsureSchema(env);

  if(path==='/templates'&&method==='GET'){
    const rows=(await fv3TemplateRows(env,cid)).filter(r=>/^custom_/.test(r.kind));
    // Never reached WhatsApp: only we know about it.
    const failed=rows.filter(r=>r.status==='ERROR').map(r=>({id:'',kind:r.kind,name:r.name,label:r.label||'',language:r.language,category:r.category,status:'ERROR',body:r.body||'',error:r.error||'',locked:''}));
    if(!connected) return json({connected:false,list:failed,error:NOT_CONNECTED});
    let live,error='';
    try{ live=await all(creds); }
    catch(e){ error=e.message; live=await deps.inboxTemplates?.(c).catch(()=>null)||null; }
    if(!live) return json({connected:true,list:failed,error});
    // Bring the kept copies up to date, so the Drip Builder shows the same status.
    for(const r of rows){
      const t=live.find(x=>x.name===r.name&&x.language===r.language), o=t&&out(t);
      if(o&&r.status!==o.status) await env.DB.prepare(`UPDATE followup_v3_templates SET status=?, error=?, checked_at=? WHERE id=? AND client_id=?`).bind(o.status,o.error,new Date().toISOString(),r.id,cid).run();
    }
    return json({connected:true,list:[...failed.filter(f=>!live.some(t=>t.name===f.name&&t.language===f.language)),...live.map(out)],error});
  }

  if(method!=='POST') return null;
  need('settings');
  if(!connected) throw err(400,NOT_CONNECTED);
  const opts={industry:c.industry,businessName:c.client_name};

  if(path==='/templates/submit'){
    // A library message (key), or one that failed before it reached WhatsApp (kind).
    const row=(await fv3TemplateRows(env,cid)).find(r=>r.kind===String(body.kind||'custom_'+body.key));
    const key=String(body.key||'');
    if(body.kind?!(row&&row.status==='ERROR'&&/^custom_/.test(row.kind)):!KEY.test(key)) throw err(404,'Message not found.');
    let params; try{ params=JSON.parse(row?.params||'[]'); }catch(e){}
    const p=fv3CustomTemplate({name:body.kind?row.kind.slice(7):key,label:body.label||row?.label||key,body:body.body,category:body.category,language:body.kind?row.language:key.slice(-2),params},opts);
    if(p.error) throw err(400,p.error);
    if(row&&(await named(creds,row.name)).some(t=>t.language===p.language)) throw err(409,'This message is already on WhatsApp. Press ↻ Check approval, then edit it.');
    let n=row?.attempt||1, r=await fv3SubmitTemplate(env,creds,cid,p.kind,p,n);
    // The name is taken (one deleted in WhatsApp keeps its name for weeks): use the next.
    if(r.status==='ERROR'&&/already exists/i.test(r.error)) r=await fv3SubmitTemplate(env,creds,cid,p.kind,p,n+1);
    if(r.status==='ERROR') throw err(502,r.error||'WhatsApp did not accept the template.');
    return json({ok:true,name:r.name,status:r.status});
  }

  if(path==='/templates/edit'){
    const t=(await named(creds,String(body.name||''))).find(x=>String(x.id)===String(body.id||''));
    if(!t) throw err(404,'This template is no longer on WhatsApp. Press ↻ Check approval.');
    const locked=kmcTemplateLocked(t); if(locked) throw err(409,locked);
    const p=fv3CustomTemplate({name:'x',label:t.name,body:body.body,category:body.category,language:'en'},opts);
    if(p.error) throw err(400,p.error);
    const old=part(t,'BODY'), live=String(t.status).toUpperCase()!=='REJECTED', sameCat=!body.category||p.category===String(t.category).toUpperCase();
    if(live&&p.body===String(old.text||'').trim()) throw err(400,'Nothing has changed.');
    if(live&&vars(p.body)!==vars(old.text)) throw err(400,'Keep the same {{1}}, {{2}} … as before: campaigns that use this template fill exactly those.');
    const n=vars(p.body), ex=old.example?.body_text?.[0]?.length===n?old.example.body_text[0]:p.example;
    await graph(creds,String(t.id),{...(live||sameCat?{}:{category:p.category}),
      components:t.components.map(x=>x===old?{type:'BODY',text:p.body,...(n?{example:{body_text:[ex]}}:{})}:x)});
    await env.DB.prepare(`UPDATE followup_v3_templates SET body=?, status='PENDING', error='', submitted_at=?, params=CASE WHEN ? THEN params ELSE ? END, category=? WHERE client_id=? AND name=? AND language=?`)
      .bind(p.body,new Date().toISOString(),live?1:0,JSON.stringify(p.params),live||sameCat?String(t.category||'MARKETING'):p.category,cid,t.name,t.language).run();
    return json({ok:true,name:t.name,status:'PENDING'});
  }
  return null;
}
