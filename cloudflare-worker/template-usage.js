// Where is a WhatsApp template still in use? Answered before a template is deleted from Meta, so a
// follow-up, monthly rule, automation, alert or running broadcast never starts failing because the
// template it sends was removed underneath it.
//
// Two sources: the client record (settings stored as JSON or plain fields — automation flows, hot
// lead alerts, lead-ad welcome, meeting reminders, follow-up V3 …) and the D1 tables that keep
// their own template columns. The client-record scan is generic on purpose: a new setting that
// stores a template name is covered without touching this file. A template name only counts as a
// whole token ([a-z0-9_]), so "promo" does not match "promo_2".

// Settings that are about the template itself or are history, not an assignment.
const TU_SKIP_FIELD=/(^|_)(log|logs|history|cache|stats|sends|last_sent|token|secret|password|key)(_|$)/i;

const TU_FIELD_LABELS={
  automation_flows:'Automation flow',
  hot_lead_alert_config:'Hot lead alerts',
  meta_leadgen_config:'Lead ad welcome message',
  meeting_settings:'Meeting reminders',
  mtg_settings:'Meeting reminders',
  followup_v3_templates:'Follow-up V3',
  followup_v3_config:'Follow-up V3',
  bot_config:'Bot settings',
  shopify_notify_config:'Shopify notifications',
  support_resolved_template_name:'Support "resolved" message',
  lt_airindia_template:'Trip update message',
  umrah_ops_config:'Umrah operations',
};

export function tuEscape(s){ return String(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'); }
export function tuMentions(text, name){
  if(!name||text==null) return false;
  return new RegExp(`(^|[^a-z0-9_])${tuEscape(name)}([^a-z0-9_]|$)`,'i').test(String(text));
}
export function tuFieldLabel(field){
  if(TU_FIELD_LABELS[field]) return TU_FIELD_LABELS[field];
  const s=String(field).replace(/_(config|settings|json|name)$/,'').replace(/_/g,' ').trim();
  return s.charAt(0).toUpperCase()+s.slice(1);
}

// Flows get a per-flow line ("Automation flow: Welcome series") since a client can have many.
export function tuClientRecordUses(c, name){
  const uses=[];
  if(!c||!name) return uses;
  for(const [field, val] of Object.entries(c)){
    if(TU_SKIP_FIELD.test(field)||typeof val!=='string'||!val) continue;
    if(!tuMentions(val, name)) continue;
    if(field==='automation_flows'){
      let list=[]; try{ list=JSON.parse(val)||[]; }catch(e){}
      const hits=(Array.isArray(list)?list:[]).filter(f=>(f?.steps||[]).some(s=>s?.type==='send_whatsapp_template'&&String(s.template_name||'').trim()===name));
      for(const f of hits) uses.push(`Automation flow: ${String(f.name||f.id||'untitled')}${f.active?'':' (draft)'}`);
      if(hits.length||Array.isArray(list)) continue;
    }
    uses.push(tuFieldLabel(field));
  }
  return uses;
}

async function tuRows(env, sql, args){
  try{ const {results}=await env.DB.prepare(sql).bind(...args).all(); return results||[]; }
  catch(e){ return []; } // table not created yet for this deployment — nothing assigned there
}

export async function tuTableUses(env, clientId, name){
  const uses=[];
  if(!env?.DB) return uses;
  const cid=Number(clientId);
  const ladder=await tuRows(env, `SELECT step FROM followup_ladder_steps WHERE client_id=? AND (template_name=? OR template_name_b=?)`, [cid, name, name]);
  for(const r of ladder) uses.push(`Follow-up step ${r.step}`);
  const rules=await tuRows(env, `SELECT id, rule_type, match_value, templates_json, active FROM monthly_marketing_rules WHERE client_id=?`, [cid]);
  for(const r of rules){
    let list=[]; try{ list=JSON.parse(r.templates_json||'[]'); }catch(e){}
    const names=(Array.isArray(list)?list:[]).map(t=>typeof t==='string'?t:t?.name);
    if(names.includes(name)) uses.push(`Monthly marketing: ${r.match_value||r.rule_type||'rule #'+r.id}${Number(r.active)?'':' (off)'}`);
  }
  const jobs=await tuRows(env, `SELECT id, status FROM bc_jobs WHERE client_id=? AND template_name=? AND status IN ('running','paused')`, [cid, name]);
  for(const j of jobs) uses.push(`Broadcast #${j.id} (${j.status})`);
  const fp=await tuRows(env, `SELECT 1 FROM fp_config WHERE client_id=? AND reminder_template_name=?`, [cid, name]);
  if(fp.length) uses.push('Payment reminders');
  const hc=await tuRows(env, `SELECT confirmation_template_name AS c, reminder_template_name AS r FROM healthcare_automation_settings WHERE client_id=?`, [cid]);
  for(const r of hc){
    if(r.c===name) uses.push('Appointment confirmation');
    if(r.r===name) uses.push('Appointment reminder');
  }
  return uses;
}

export async function tuFindUses(env, c, clientId, name){
  const all=[...tuClientRecordUses(c, name), ...await tuTableUses(env, clientId, name)];
  return [...new Set(all)];
}
