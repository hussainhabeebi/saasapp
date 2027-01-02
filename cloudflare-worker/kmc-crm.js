/* ── 🏔️ KMC CRM: automation rules, reminders, document history, traveller IDs ────────────────────
   For accounts whose dashboard is KMC's (clients.custom_dashboard = 'kmc'). Works on the travel
   stages (LEADS.TravelStatus, by key), next to the Drip Builder, which sends the stage messages.

   Rules (kmc_rules): "when … and … → do …". A rule runs either when a customer message comes in
   (trigger 'reply') or on the 15-minute check (trigger 'timer'). Every condition must match. Lower
   priority number = runs first and wins: for each kind of action only the first matching rule acts.
   What keeps rules safe (kmcPlan):
     • a stage a PERSON set is left alone until the customer does something new, or the cool-down in
       KMC → Automation passes (kmcManualHold);
     • no back-and-forth: a rule can't move a lead back to a stage automation already took it out of
       since the last customer message or manual move;
     • won / lost enquiries move only by a rule that names that stage;
     • each rule acts once per lead per event (UNIQUE client+rule+lead+event in kmc_rule_runs).
   Every run is kept there with its result; a failed one can be retried and the admin is told.

   Documents (kmc_doc_sends): one row per itinerary / quotation / receipt sent. UNIQUE
   client+lead+kind+document+attempt, claimed BEFORE sending, so a double tap or two people at once
   send it once. Sending again needs `resend` = the attempt the person was shown.

   Traveller IDs (kmc_travellers): one permanent number per customer (phone + name), never reused.
   Pure logic + injected deps; schema also in migrations/0158_kmc_crm.sql.                       ── */

import {chatsV2Board, chatsV2IsKmc} from './chats-v2.js';

export const KMC_NO_RESPONSE='c_no_response';
export const KMC_QUALIFIED='c_qualified';
const H=36e5;
const lc=s=>String(s||'').trim().toLowerCase();
const ms=v=>{ const t=Date.parse(v||''); return Number.isFinite(t)?t:0; };
const clip=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const parse=(v,fb)=>{ try{ const x=typeof v==='string'?JSON.parse(v||'null'):v; return x??fb; }catch(e){ return fb; } };
const arr=v=>Array.isArray(v)?v:[];
const err=(status,message,code,extra)=>Object.assign(new Error(message),{status,code,extra});
export const kmcOn=c=>chatsV2IsKmc(c);

/* ── Schema ── */
const DDL=[
  `CREATE TABLE IF NOT EXISTS kmc_rules (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 50, trigger_on TEXT NOT NULL, conditions TEXT NOT NULL DEFAULT '[]', actions TEXT NOT NULL DEFAULT '[]', builtin TEXT, updated_at TEXT, updated_by TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_rules_builtin ON kmc_rules (client_id, builtin)`,
  `CREATE TABLE IF NOT EXISTS kmc_rule_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, rule_id INTEGER NOT NULL, rule_name TEXT NOT NULL DEFAULT '', lead_id INTEGER NOT NULL, lead_name TEXT NOT NULL DEFAULT '', event_key TEXT NOT NULL, actions TEXT NOT NULL DEFAULT '[]', from_stage TEXT, to_stage TEXT, status TEXT NOT NULL DEFAULT 'pending', error TEXT, at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_rule_runs_once ON kmc_rule_runs (client_id, rule_id, lead_id, event_key)`,
  `CREATE INDEX IF NOT EXISTS kmc_rule_runs_at ON kmc_rule_runs (client_id, at)`,
  `CREATE TABLE IF NOT EXISTS kmc_holds (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, until TEXT, by TEXT, at TEXT, PRIMARY KEY (client_id, lead_id))`,
  `CREATE TABLE IF NOT EXISTS kmc_reminders (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, due TEXT NOT NULL, sent_to TEXT, at TEXT, PRIMARY KEY (client_id, lead_id, due))`,
  `CREATE TABLE IF NOT EXISTS kmc_doc_sends (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, doc_key TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, title TEXT, recipient TEXT, traveller_no TEXT, status TEXT NOT NULL DEFAULT 'sending', error TEXT, sent_by TEXT, at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_doc_sends_once ON kmc_doc_sends (client_id, lead_id, kind, doc_key, attempt)`,
  // Quotations sent from the Inbox, kept whole: picked again later, and the next one starts from it (kmc-docs.js).
  `CREATE TABLE IF NOT EXISTS kmc_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, quote_no TEXT NOT NULL, doc_key TEXT NOT NULL, fields TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', via TEXT NOT NULL DEFAULT '', filed INTEGER NOT NULL DEFAULT 0, sent_by TEXT, at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS kmc_quotes_lead ON kmc_quotes (client_id, lead_id, id)`,
  `CREATE TABLE IF NOT EXISTS kmc_travellers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, traveller_no TEXT NOT NULL, phone_key TEXT NOT NULL, name_key TEXT NOT NULL DEFAULT '', name TEXT, lead_id INTEGER, booked INTEGER NOT NULL DEFAULT 0, created_at TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_travellers_no ON kmc_travellers (client_id, traveller_no)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kmc_travellers_who ON kmc_travellers (client_id, phone_key, name_key)`,
  `CREATE TABLE IF NOT EXISTS kmc_passenger_traveller (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, traveller_no TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS kmc_seq (client_id INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, kind))`,
];
const _ready=new WeakMap();
export function kmcCrmSchema(env){
  const k=env.DB; if(_ready.get(k)) return _ready.get(k);
  const p=(async()=>{ for(const s of DDL) await env.DB.prepare(s).run(); })().catch(e=>{ _ready.delete(k); throw e; });
  _ready.set(k,p); return p;
}

/* ── Rules: shape ── */
// Built-in rules, added once per account; the admin may edit or switch them off.
export const KMC_BUILTIN_RULES=[
  {builtin:'reply_qualified', name:'Customer replied → Qualified', priority:10, trigger_on:'reply',
    conditions:[{k:'stage_in',v:['not_reachable','follow_up_pending',KMC_NO_RESPONSE]}], actions:[{k:'move',v:KMC_QUALIFIED}]},
  {builtin:'followups_no_response', name:'No reply after all follow-ups → No Response', priority:20, trigger_on:'timer',
    conditions:[{k:'stage_in',v:['new','first_call','not_reachable',KMC_QUALIFIED,'follow_up_pending','quote_sent']},{k:'followups_done',v:true},{k:'no_reply_hours',v:24}], actions:[{k:'move',v:KMC_NO_RESPONSE}]},
];
const COND={
  stage_in:v=>{ const a=arr(v).map(String).filter(k=>/^[a-z0-9_]{1,48}$/.test(k)).slice(0,40); return a.length?a:null; },
  no_reply_hours:v=>num(v,1,8760), in_stage_hours:v=>num(v,1,8760), calls_at_least:v=>num(v,1,50),
  followups_done:v=>v?true:null, no_followup:v=>v?true:null,
  message_has:v=>clip(v,200)||null, source_has:v=>clip(v,80)||null,
  call_outcome_in:v=>{ const a=arr(v).map(x=>clip(x,40)).filter(Boolean).slice(0,10); return a.length?a:null; },
  owner:v=>['none','set'].includes(v)?v:null,
};
const ACT={
  move:v=>/^[a-z0-9_]{1,48}$/.test(String(v||''))?String(v):null,
  assign:v=>v==='round_robin'?v:/^\S+@\S+\.\S+$/.test(lc(v))?lc(v).slice(0,140):null,
  followup:v=>num(v,1,2160), notify:v=>['agent','admin'].includes(v)?v:null, pause:v=>num(v,1,365),
};
function num(v,lo,hi){ const n=Math.round(Number(v)); return Number.isFinite(n)&&n>=lo&&n<=hi?n:null; }
const list=(raw,spec)=>arr(parse(raw,[])).map(x=>{ const v=spec[x?.k]?.(x.v); return v==null?null:{k:x.k,v}; }).filter(Boolean);
export function kmcRule(r){
  return {id:Number(r?.id)||0, builtin:r?.builtin||null, name:clip(r?.name,80), enabled:r?.enabled!==false&&r?.enabled!==0, priority:num(r?.priority,1,999)??50,
    trigger_on:r?.trigger_on==='reply'?'reply':'timer', conditions:list(r?.conditions,COND), actions:list(r?.actions,ACT)};
}
// What a person saved, checked: throws a readable error instead of dropping half a rule silently.
export function kmcRuleCheck(body, board){
  const r=kmcRule(body);
  if(!r.name) throw err(400,'Give the rule a name.');
  if(r.conditions.length!==arr(body?.conditions).length) throw err(400,'One of the conditions is not filled in.');
  if(!r.actions.length||r.actions.length!==arr(body?.actions).length) throw err(400,'Add at least one action, and fill in each one.');
  if(!r.conditions.length) throw err(400,'Add at least one condition — a rule with none would act on every enquiry.');
  if(r.trigger_on==='timer'&&r.conditions.some(x=>x.k==='message_has')) throw err(400,'"Message contains" only works when a customer message comes in.');
  for(const k of [...(r.conditions.find(x=>x.k==='stage_in')?.v||[]), ...r.actions.filter(a=>a.k==='move').map(a=>a.v)])
    if(!board.byKey[k]) throw err(400,`Stage "${k}" does not exist on this account.`);
  return r;
}

/* ── Rules: deciding ── */
export function kmcStageOf(lead, board){
  const ts=String(lead?.TravelStatus||''), st=String(lead?.Stage||'');
  if((st==='won'||st==='converted')&&!board.won.includes(ts)) return 'booking_closed';
  if(st==='lost'&&!board.lost.includes(ts)) return 'lost';
  return board.byKey[ts]?ts:'new';
}
const isPerson=by=>String(by||'').includes('@');
// A person set this stage: automation waits for the customer's next message or the cool-down.
export function kmcManualHold(lead, {now=Date.now(), coolHours=72, lastIn=0}={}){
  if(!isPerson(lead?.TravelStatusBy)) return false;
  const at=ms(lead?.TravelStatusAt); if(!at) return false;
  return Math.max(ms(lead?.LastCustomerMsgAt), lastIn)<=at && now-at<coolHours*H;
}
function log(lead){ return arr(parse(lead?.TravelStatusLog,[])); }
// Has automation already taken this lead OUT of `to` since the last customer message / manual move?
export function kmcWouldLoop(lead, to){
  const since=ms(lead?.LastCustomerMsgAt);
  for(const x of log(lead)){ if(isPerson(x?.by)||ms(x?.at)<=since) return false; if(x?.from===to) return true; }
  return false;
}
export function kmcCalls(lead){ return arr(parse(lead?.CallLog,[])); }
const lastOutcome=lead=>String(kmcCalls(lead).find(x=>x?.outcome&&x.outcome!=='Attempted')?.outcome||'');
// "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" (the account's local time), whichever the lead is waiting on.
export function kmcNextFollowUp(lead){
  const f=v=>{ const s=String(v||'').replace(' ','T').slice(0,16); return /^\d{4}-\d{2}-\d{2}/.test(s)?s:''; };
  return (lead?.TravelStatus==='follow_up_pending'&&f(lead?.TravelFollowUpAt))||f(lead?.ReminderDate);
}
export function kmcMatches(rule, x){
  const {lead,stage,now}=x, lastIn=ms(lead.LastCustomerMsgAt);
  return rule.conditions.every(({k,v})=>{
    if(k==='stage_in') return v.includes(stage);
    // Our last message is newer than the customer's, and that long ago (LastMsgAt = last message either way).
    if(k==='no_reply_hours'){ const out=Math.max(ms(lead.LastMsgAt), ms(x.followupsDoneAt)); return out>lastIn&&now-out>=v*H; }
    if(k==='in_stage_hours'){ const at=ms(lead.TravelStatusAt)||ms(lead.Date||lead.CreatedAt); return !!at&&now-at>=v*H; }
    if(k==='followups_done'){ const at=ms(x.followupsDoneAt); return !!at&&at>lastIn&&at>=ms(lead.TravelStatusAt); }
    if(k==='message_has'){ const t=lc(x.text); return !!t&&v.split(',').map(lc).filter(Boolean).some(w=>t.includes(w)); }
    if(k==='call_outcome_in') return v.includes(lastOutcome(lead));
    if(k==='calls_at_least') return kmcCalls(lead).length>=v;
    if(k==='owner') return (v==='none')===!String(lead.Owner||'').trim();
    if(k==='no_followup') return !kmcNextFollowUp(lead);
    if(k==='source_has') return lc([lead.Source,lead.LeadSource,lead.AdCampaign,lead.CreatedVia].join(' ')).includes(lc(v));
    return false;
  });
}
/* Which rules act on this lead now → [{rule, actions:[…], skipped:[…]}], conflicts already settled. */
export function kmcPlan(rules, x, {coolHours=72}={}){
  const taken=new Set(), out=[], closed=x.board.byKey[x.stage]?.outcome!=='open';
  const live=rules.filter(r=>r.enabled&&r.trigger_on===x.trigger).sort((a,b)=>a.priority-b.priority||a.id-b.id);
  for(const rule of live){
    if(closed&&!rule.conditions.some(q=>q.k==='stage_in'&&q.v.includes(x.stage))) continue;
    if(!kmcMatches(rule,x)) continue;
    const actions=[], skipped=[];
    for(const a of rule.actions){
      if(taken.has(a.k)){ skipped.push(`${a.k}: a higher-priority rule already did this`); continue; }
      if(a.k==='move'){
        if(!x.board.byKey[a.v]){ skipped.push('move: that stage no longer exists'); continue; }
        if(a.v===x.stage) continue;
        if(kmcManualHold(x.lead,{now:x.now,coolHours})){ skipped.push('move: a teammate set this stage'); continue; }
        if(kmcWouldLoop(x.lead,a.v)){ skipped.push('move: automation already moved it out of there'); continue; }
      }
      taken.add(a.k); actions.push(a);
    }
    if(actions.length) out.push({rule,actions,skipped});
  }
  return out;
}
export function kmcEventKey(lead, trigger, now){
  return trigger==='reply'?`in:${Math.floor(now/6e4)}`:`t:${String(lead.TravelStatusAt||'')}|${String(lead.LastCustomerMsgAt||'')}|${kmcCalls(lead).length}`;
}
// The LEADS fields of an automatic stage change (same fields as a manual one, plus the rule's name).
export function kmcMovePatch(lead, to, board, {rule='', now=Date.now(), note=''}={}){
  const at=new Date(now).toISOString(), from=kmcStageOf(lead,board), out=board.byKey[to]?.outcome, st=String(lead.Stage||'');
  const p={Id:Number(lead.Id), TravelStatus:to, TravelStatusAt:at, TravelStatusBy:'auto',
    TravelStatusLog:JSON.stringify([{at,by:'auto',from,to,...(rule?{rule}:{}),...(note?{note}:{})}, ...log(lead)].slice(0,200))};
  // A follow-up date kept with the stage must not be lost when the stage changes.
  if(from==='follow_up_pending'&&lead.TravelFollowUpAt&&!lead.ReminderDate) p.ReminderDate=lead.TravelFollowUpAt;
  if(out==='won'&&st!=='won'&&st!=='converted') p.Stage='won';
  else if(out==='lost'&&st!=='lost') p.Stage='lost';
  else if(out==='open'&&['won','converted','lost'].includes(st)) p.Stage='new';
  return p;
}

/* ── A call's outcome moves the stage, so every stage tag (Inbox, Leads, KMC) follows the call ──
   No Answer / Voicemail / Busy / Switched Off → Not Reachable · Call back → Follow-up Pending ·
   Answered → First call done (from a stage that means "not reached yet") · Interested → Qualified ·
   Not Interested → Lost (the phone app asks for the stage itself and sends it). Quotation Sent and later,
   Confirmed and Lost never move back, and a stage set after the call is left alone. */
const NOT_REACHED=new Set(['No Answer','Voicemail','Busy','Switched Off']);
const callAt=e=>ms(e?.outcomeAt)||ms(e?.at);
export function kmcCallPatch(lead, board, {now=Date.now()}={}){
  const e=kmcCalls(lead)[0], at=Math.min(callAt(e),now), from=kmcStageOf(lead,board), early=['new','first_call','not_reachable',KMC_NO_RESPONSE];
  if(!at||at<=ms(lead?.TravelStatusAt)) return null;
  let to='';
  if(NOT_REACHED.has(e.outcome)&&[...early,KMC_QUALIFIED,'follow_up_pending'].includes(from)) to='not_reachable';
  else if(e.outcome==='Callback Requested'&&[...early,KMC_QUALIFIED].includes(from)) to='follow_up_pending';
  else if(e.outcome==='Answered'&&(early.includes(from)||(from==='follow_up_pending'&&!kmcNextFollowUp(lead)))) to='first_call';
  else if(e.outcome==='Interested'&&[...early,'follow_up_pending'].includes(from)) to=KMC_QUALIFIED;
  else if(e.outcome==='Not Interested'&&board.byKey[from]?.outcome==='open') to='lost';
  if(!to||to===from||!board.byKey[to]) return null;
  // Reached: a follow-up that was due is done; none is owed to someone who said no.
  const f=kmcNextFollowUp(lead), done=to==='lost'||(to===KMC_QUALIFIED&&f&&f.slice(0,10)<=kmcLocal(at).slice(0,10));
  return {...kmcMovePatch(lead,to,board,{rule:`Call: ${e.outcome}`,now:at}), ...(to==='follow_up_pending'?{TravelFollowUpAt:String(e.callback||'')}:{}), ...(done?{ReminderDate:'',TravelFollowUpAt:''}:{}), ...(to==='lost'?{TravelLostReason:'Not interested'}:{})};
}
// A quotation has gone out: an enquiry that was still before that point is now at Quotation Sent.
const BEFORE_QUOTE=['new','first_call','not_reachable','follow_up_pending','follow_up_done',KMC_QUALIFIED,KMC_NO_RESPONSE];
export async function kmcOnQuoteSent(env,c,lead,quote_no,deps,now=Date.now()){
  const board=chatsV2Board(c), from=board&&kmcStageOf(lead,board);
  if(!board?.byKey.quote_sent||!BEFORE_QUOTE.includes(from)) return null;
  const p=kmcMovePatch(lead,'quote_sent',board,{rule:`Quotation ${quote_no} sent`,now});
  await deps.patchLeads(env,[p]); await kmcTold(env,c,[p],deps,now);
  return {patch:p,label:board.byKey.quote_sent.label,icon:board.byKey.quote_sent.icon,grp:board.byKey.quote_sent.grp};
}
// Calls were just saved on these leads (worker, after the LEADS write).
export async function kmcOnCallSaved(env,c,ids,deps,now=Date.now()){
  const board=kmcOn(c)?chatsV2Board(c):null; if(!board) return [];
  const rows=[];
  for(const id of [...new Set(ids.map(Number).filter(Boolean))].slice(0,20)){
    const lead=await deps.getLead(env,Number(c.Id),id), p=lead&&kmcCallPatch(lead,board,{now}); if(p) rows.push(p);
  }
  if(rows.length){ await deps.patchLeads(env,rows); await kmcTold(env,c,rows,deps,now); }
  return rows;
}
// A person put these leads at an open stage, but the save left the pipeline Stage at Lost (a phone with an
// older copy of the lead, or an app page from before the fix): Lost would win on every screen, so clear it.
export async function kmcReopenLost(env,c,patches,deps){
  const board=kmcOn(c)?chatsV2Board(c):null; if(!board) return [];
  const rows=[];
  for(const p of patches.filter(p=>!('Stage' in p)&&board.byKey[p.TravelStatus]?.outcome==='open').slice(0,20)){
    const lead=await deps.getLead(env,Number(c.Id),Number(p.Id));
    if(lead?.Stage==='lost'&&lead.TravelStatus===p.TravelStatus) rows.push({Id:Number(p.Id),Stage:'new'});
  }
  if(rows.length) await deps.patchLeads(env,rows);
  return rows;
}
/* ── A tag with a call outcome's name moves the stage the same way, the moment it is added ──
   No Answer → Not Reachable · Interested → Qualified · Not Interested → Lost · Answered → First call done.
   Same limits as a call, except that "Interested" also reopens a Lost enquiry: a person asked for it now. */
export const KMC_CALL_TAGS=['No Answer','Interested','Not Interested','Answered'];
const TAG_OUTCOME={noanswer:'No Answer',notanswered:'No Answer',interested:'Interested',notinterested:'Not Interested',answered:'Answered'};
export const kmcTagOutcome=t=>TAG_OUTCOME[String(t||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')]||'';
export function kmcTagPatch(lead, added, board, {now=Date.now()}={}){
  const outcome=arr(added).map(kmcTagOutcome).filter(Boolean).pop(); if(!outcome) return null;
  const rule=`Tag: ${outcome}`;
  if(outcome==='Interested'&&kmcStageOf(lead,board)==='lost'&&board.byKey[KMC_QUALIFIED]) return {...kmcMovePatch(lead,KMC_QUALIFIED,board,{rule,now}), TravelLostReason:''};
  const p=kmcCallPatch({...lead, TravelStatusAt:'', CallLog:JSON.stringify([{outcome,at:new Date(now).toISOString()}])},board,{now});
  if(p) p.TravelStatusLog=p.TravelStatusLog.replace(`"rule":"Call: ${outcome}"`,`"rule":"${rule}"`);
  return p;
}
// rows = [{id, added:[tag…]}] — the tags just added to each lead.
export async function kmcOnTagsAdded(env,c,rows,deps,now=Date.now()){
  const board=kmcOn(c)?chatsV2Board(c):null, hit=board?arr(rows).filter(r=>r?.id&&arr(r.added).some(kmcTagOutcome)).slice(0,100):[], out=[];
  for(let i=0;i<hit.length;i+=10) out.push(...(await Promise.all(hit.slice(i,i+10).map(async r=>{
    const lead=await deps.getLead(env,Number(c.Id),r.id); return lead&&kmcTagPatch(lead,r.added,board,{now});
  }))).filter(Boolean));
  if(out.length){ await deps.patchLeads(env,out); await kmcTold(env,c,out,deps,now); }
  return out;
}
const kmcTold=(env,c,rows,deps,now)=>deps.broadcast(env,Number(c.Id),{type:'lead_updated',lead_ids:rows.map(r=>r.Id),fields:['TravelStatus','TravelFollowUpAt','Stage'],by:'auto',at:new Date(now).toISOString()}).catch(()=>{});

/* ── Time in the account's zone ── */
export function kmcLocal(now, tz){
  const f=z=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:z,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(p=>[p.type,p.value]));
  let p; try{ p=f(tz||'Asia/Kolkata'); }catch(e){ p=f('Asia/Kolkata'); }
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
const tzOf=c=>parse(c?.bot_config,{})?.timezone||c?.timezone||'Asia/Kolkata';
// A follow-up with only a date is due at 9 in the morning.
export const kmcDueAt=fu=>fu?(fu.length>10?fu:`${fu}T09:00`):'';

/* ── Settings kept with the KMC settings (kmc-trips.js) ── */
export async function kmcCrmSettings(env,cid){
  const r=await env.DB.prepare(`SELECT json FROM kmc_settings WHERE client_id=?`).bind(Number(cid)).first().catch(()=>null);
  const s=parse(r?.json,{})||{};
  return {cooldown_hours:num(s.cooldown_hours,0,2160)??72, rules_paused:!!s.rules_paused};
}
export async function kmcRules(env,cid){
  await kmcCrmSchema(env);
  const q=()=>env.DB.prepare(`SELECT * FROM kmc_rules WHERE client_id=? ORDER BY priority, id`).bind(cid).all();
  let rows=(await q()).results||[];
  // Seeded once: a deleted built-in stays deleted (its row is kept, switched off, with builtin set).
  const missing=KMC_BUILTIN_RULES.filter(b=>!rows.some(r=>r.builtin===b.builtin));
  if(missing.length){
    for(const b of missing) await env.DB.prepare(`INSERT OR IGNORE INTO kmc_rules (client_id,name,enabled,priority,trigger_on,conditions,actions,builtin,updated_at,updated_by) VALUES (?,?,1,?,?,?,?,?,?,'')`)
      .bind(cid,b.name,b.priority,b.trigger_on,JSON.stringify(b.conditions),JSON.stringify(b.actions),b.builtin,new Date().toISOString()).run();
    rows=(await q()).results||[];
  }
  return rows.map(kmcRule);
}
export async function kmcHeld(env,cid,now=Date.now()){
  await kmcCrmSchema(env);
  const {results}=await env.DB.prepare(`SELECT lead_id, until, by, at FROM kmc_holds WHERE client_id=?`).bind(cid).all();
  return new Map((results||[]).filter(h=>!h.until||ms(h.until)>now).map(h=>[Number(h.lead_id),h]));
}

/* ── Rules: running ── */
async function applyActions(env,c,lead,actions,deps,{rule,board,now}){
  const cid=Number(c.Id), patch={Id:Number(lead.Id)}, notes=[];
  let to='';
  for(const a of actions){
    if(a.k==='move'){ to=a.v; Object.assign(patch, kmcMovePatch(lead,a.v,board,{rule:rule.name,now})); }
    else if(a.k==='assign'){ const who=a.v==='round_robin'?await deps.nextAgent(env,c,lead):a.v; if(!who) throw new Error('No agent is available to assign.'); patch.Owner=who; }
    else if(a.k==='followup'){ const at=kmcLocal(now+a.v*H,tzOf(c)); patch.ReminderDate=at; patch.TravelFollowUpAt=at; }
    else if(a.k==='pause') await kmcHoldSet(env,cid,lead.Id,{days:a.v,by:'auto',now});
    else if(a.k==='notify') notes.push(a.v);
  }
  if(Object.keys(patch).length>1){
    await deps.patchLeads(env,[patch]);
    await deps.broadcast(env,cid,{type:'lead_updated',lead_ids:[Number(lead.Id)],fields:Object.keys(patch).filter(k=>k!=='Id'),by:'auto',at:new Date(now).toISOString()}).catch(()=>{});
  }
  for(const w of notes){
    const mail=w==='agent'?lc(patch.Owner||lead.Owner)||lc(c.authentik_email):lc(c.authentik_email);
    await deps.notify(env,c,[mail],{title:`⚙️ ${rule.name}`,body:`${lead.Name||lead.Phone||'An enquiry'}${to?` moved to ${board.byKey[to].label}`:''}`,lead_id:lead.Id}).catch(()=>{});
  }
  Object.assign(lead,patch);
  return {to};
}
export async function kmcRunRules(env,c,lead,deps,{trigger,text='',rules,settings,board,followupsDoneAt='',now=Date.now()}){
  const cid=Number(c.Id), stage=kmcStageOf(lead,board), done=[];
  const plan=kmcPlan(rules,{lead,stage,board,trigger,text,followupsDoneAt,now},{coolHours:settings.cooldown_hours});
  const key=kmcEventKey(lead,trigger,now);
  for(const {rule,actions} of plan){
    const from=kmcStageOf(lead,board);
    const r=await env.DB.prepare(`INSERT OR IGNORE INTO kmc_rule_runs (client_id,rule_id,rule_name,lead_id,lead_name,event_key,actions,from_stage,status,at) VALUES (?,?,?,?,?,?,?,?,'pending',?)`)
      .bind(cid,rule.id,rule.name,Number(lead.Id),clip(lead.Name||lead.Phone,120),key,JSON.stringify(actions),from,new Date(now).toISOString()).run();
    if(!r?.meta?.changes) continue; // this rule already acted on this event
    const id=r.meta.last_row_id;
    try{
      const {to}=await applyActions(env,c,lead,actions,deps,{rule,board,now});
      await env.DB.prepare(`UPDATE kmc_rule_runs SET status='done', to_stage=? WHERE id=?`).bind(to||null,id).run();
      done.push({rule:rule.id,to});
    }catch(e){
      const why=clip(e?.message||e,300);
      await env.DB.prepare(`UPDATE kmc_rule_runs SET status='failed', error=? WHERE id=?`).bind(why,id).run();
      await deps.notify(env,c,[lc(c.authentik_email)],{title:`⚠️ Automation failed: ${rule.name}`,body:`${lead.Name||lead.Phone||'An enquiry'} — ${why}. Retry it in KMC → Automation → Activity.`,lead_id:lead.Id,urgent:true}).catch(()=>{});
    }
  }
  return done;
}
// A customer message just came in (worker, after the lead is known).
export async function kmcOnCustomerMessage(env,c,lead,text,deps,now=Date.now()){
  if(!kmcOn(c)||!lead?.Id||!env.DB) return [];
  await kmcCrmSchema(env);
  const cid=Number(c.Id), [settings,held]=await Promise.all([kmcCrmSettings(env,cid),kmcHeld(env,cid,now)]);
  if(settings.rules_paused||held.has(Number(lead.Id))) return [];
  const fresh=await deps.getLead(env,cid,lead.Id).catch(()=>null)||lead;
  if(fresh.OptOut==='Yes'||fresh.OffPipeline==='Yes') return [];
  return kmcRunRules(env,c,{...fresh,LastCustomerMsgAt:new Date(now).toISOString()},deps,{trigger:'reply',text,rules:await kmcRules(env,cid),settings,board:chatsV2Board(c),now});
}
// Every 15 minutes: timer rules, due callbacks / follow-ups, and messages WhatsApp refused.
export async function kmcTick(env,c,deps,now=Date.now()){
  const out={ruled:0,reminded:0,failed:0};
  if(!kmcOn(c)||!env.DB) return out;
  await kmcCrmSchema(env);
  const cid=Number(c.Id), board=chatsV2Board(c); if(!board) return out;
  const [settings,held,rules,leads]=await Promise.all([kmcCrmSettings(env,cid),kmcHeld(env,cid,now),kmcRules(env,cid),deps.listLeads(env,cid)]);
  const open=leads.filter(l=>l.OptOut!=='Yes'&&l.HandoverOutcome!=='Spam'&&l.OffPipeline!=='Yes');
  // Recent calls whose stage never followed (saved before that existed, or the write failed). A customer
  // who has written since the call is left to the reply rule; an Interested / Not Interested call to the
  // stage chosen with it.
  const late=open.map(l=>{ const e=kmcCalls(l)[0], at=callAt(e); return !/Interested$/.test(e?.outcome||'')&&at>now-14*24*H&&at>ms(l.LastCustomerMsgAt)?kmcCallPatch(l,board,{now}):null; }).filter(Boolean).slice(0,100);
  if(late.length){
    try{ await deps.patchLeads(env,late); for(const p of late) Object.assign(open.find(l=>Number(l.Id)===p.Id),p); await kmcTold(env,c,late,deps,now); }
    catch(e){ console.error('[kmc-crm] call stages', e.message); }
  }
  if(!settings.rules_paused){
    const timers=rules.filter(r=>r.enabled&&r.trigger_on==='timer');
    const done=timers.some(r=>r.conditions.some(q=>q.k==='followups_done'))?await kmcFollowupsDone(env,cid):new Map();
    if(timers.length) for(const l of open){
      if(held.has(Number(l.Id))) continue;
      const auto=Number(l.TravelAutoFuCount)>=deps.autoMax(c)?l.TravelAutoFuLastAt:'';
      out.ruled+=(await kmcRunRules(env,c,l,deps,{trigger:'timer',rules:timers,settings,board,now,followupsDoneAt:[done.get(Number(l.Id))||'',auto||''].sort().pop()})).length;
    }
  }
  // Reminders go out even while automation is paused: they are the agent's own promises.
  const nowL=kmcLocal(now,tzOf(c)), old=kmcLocal(now-48*H,tzOf(c));
  for(const l of leads){
    if(board.byKey[kmcStageOf(l,board)]?.outcome==='lost'||l.OptOut==='Yes'||l.OffPipeline==='Yes') continue;
    const fu=kmcNextFollowUp(l), due=kmcDueAt(fu); if(!due||due>nowL||due<old) continue;
    const to=lc(l.Owner)||lc(c.authentik_email); if(!to) continue;
    const r=await env.DB.prepare(`INSERT OR IGNORE INTO kmc_reminders (client_id,lead_id,due,sent_to,at) VALUES (?,?,?,?,?)`).bind(cid,Number(l.Id),fu,to,new Date(now).toISOString()).run();
    if(!r?.meta?.changes) continue;
    const back=kmcCalls(l)[0]?.outcome==='Callback Requested', at=due.slice(11,16);
    await deps.notify(env,c,[to],{title:`${back?'📞 Call back':'⏰ Follow up'}: ${l.Name||l.Phone||'an enquiry'}`,body:`${fu.length>10?`Due at ${at}`:'Due today'}${l.Phone?` · ${l.Phone}`:''}${l.Destination?` · ${l.Destination}`:''}${lc(l.Owner)?'':' · nobody is assigned'}`,lead_id:l.Id,urgent:true}).catch(()=>{});
    out.reminded++;
  }
  out.failed=await kmcTellFailedMessages(env,c,deps,now);
  return out;
}
// lead → when its last campaign finished with every step sent.
async function kmcFollowupsDone(env,cid){
  const {results}=await env.DB.prepare(`SELECT lead_id, MAX(ended_at) AS at FROM followup_v3_enrollments WHERE client_id=? AND status='completed' AND sends>0 GROUP BY lead_id`).bind(cid).all().catch(()=>({results:[]}));
  return new Map((results||[]).map(r=>[Number(r.lead_id),r.at||'']));
}
// Messages WhatsApp refused since the last look → one notice to the admin.
async function kmcTellFailedMessages(env,c,deps,now){
  const cid=Number(c.Id);
  const {results}=await env.DB.prepare(`SELECT id, lead_id, error FROM lead_messages WHERE client_id=? AND status='failed' AND role='assistant' AND ts>=? AND NOT EXISTS
    (SELECT 1 FROM kmc_reminders r WHERE r.client_id=lead_messages.client_id AND r.lead_id=lead_messages.lead_id AND r.due='failed:'||lead_messages.id) LIMIT 50`)
    .bind(cid,new Date(now-24*H).toISOString()).all().catch(()=>({results:[]}));
  const n=results?.length||0; if(!n) return 0;
  for(const m of results) await env.DB.prepare(`INSERT OR IGNORE INTO kmc_reminders (client_id,lead_id,due,sent_to,at) VALUES (?,?,?,?,?)`).bind(cid,m.lead_id,'failed:'+m.id,'',new Date(now).toISOString()).run();
  await deps.notify(env,c,[lc(c.authentik_email)],{title:`⚠️ ${n} WhatsApp message${n===1?' was':'s were'} not delivered`,body:`${clip(results[0].error,140)||'WhatsApp refused it'}. See KMC → Automation → Activity.`,urgent:true}).catch(()=>{});
  return n;
}

/* ── Pause automation for one customer (rules, and the Drip Builder's messages) ── */
export async function kmcHoldSet(env,cid,leadId,{days=0,by='',off=false,now=Date.now()}={}){
  await kmcCrmSchema(env);
  const id=Number(leadId), at=new Date(now).toISOString(), until=days?new Date(now+days*24*H).toISOString():null;
  const v3=(sql,...a)=>env.DB.prepare(sql).bind(...a).run().catch(()=>{}); // no follow-up tables yet: nothing to pause there
  if(off){
    await env.DB.prepare(`DELETE FROM kmc_holds WHERE client_id=? AND lead_id=?`).bind(cid,id).run();
    await v3(`UPDATE followup_v3_leads SET manual=NULL, manual_until=NULL WHERE client_id=? AND lead_id=? AND manual='paused'`,cid,id);
    return null;
  }
  await env.DB.prepare(`INSERT INTO kmc_holds (client_id,lead_id,until,by,at) VALUES (?,?,?,?,?) ON CONFLICT(client_id,lead_id) DO UPDATE SET until=excluded.until, by=excluded.by, at=excluded.at`).bind(cid,id,until,by,at).run();
  await v3(`INSERT INTO followup_v3_leads (lead_id,client_id,manual,manual_until,updated_at) VALUES (?,?,'paused',?,?) ON CONFLICT(lead_id) DO UPDATE SET manual=CASE WHEN manual='stopped' THEN manual ELSE 'paused' END, manual_until=excluded.manual_until`,id,cid,until,at);
  return {lead_id:id,until,by,at};
}

/* ── Traveller IDs ── */
const phoneKey=p=>/^(ig|pax):/.test(String(p||''))?String(p):String(p||'').replace(/\D/g,'').slice(-10);
const nameKey=n=>lc(n).normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu,'').slice(0,60);
/* The customer's permanent ID; made on first use. A family can share one phone, so the name counts
   too — but an ID given to an enquiry (its WhatsApp name) is kept by the first passenger booked on
   that phone. */
export async function kmcTraveller(env,cid,{phone='',name='',lead_id=null,booking=false}={}){
  await kmcCrmSchema(env);
  const pk=phoneKey(phone)||(lead_id?`lead:${lead_id}`:''), nk=nameKey(name); if(!pk) return '';
  const {results}=await env.DB.prepare(`SELECT * FROM kmc_travellers WHERE client_id=? AND phone_key=? ORDER BY id`).bind(cid,pk).all();
  const rows=results||[], same=rows.find(r=>r.name_key===nk);
  let hit=same||(booking?rows.find(r=>!r.booked):rows[0]);
  if(hit){
    if(booking&&!hit.booked) await env.DB.prepare(`UPDATE kmc_travellers SET booked=1, name=?, name_key=? WHERE id=?`).bind(clip(name,120),nk,hit.id).run();
    return hit.traveller_no;
  }
  const n=await env.DB.prepare(`INSERT INTO kmc_seq (client_id,kind,n) VALUES (?,'traveller',1) ON CONFLICT(client_id,kind) DO UPDATE SET n=n+1 RETURNING n`).bind(cid).first();
  const no=`KMC-T-${String(n.n).padStart(5,'0')}`;
  await env.DB.prepare(`INSERT OR IGNORE INTO kmc_travellers (client_id,traveller_no,phone_key,name_key,name,lead_id,booked,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(cid,no,pk,nk,clip(name,120),Number(lead_id)||null,booking?1:0,new Date().toISOString()).run();
  // Two people asked at the same moment: both get the row that was saved.
  hit=await env.DB.prepare(`SELECT traveller_no FROM kmc_travellers WHERE client_id=? AND phone_key=? AND name_key=?`).bind(cid,pk,nk).first();
  return hit?.traveller_no||no;
}

// The number a booked passenger carries on every document: fixed at the first look, so correcting a
// name or phone later never changes it.
export async function kmcPassengerTraveller(env,cid,p){
  await kmcCrmSchema(env);
  const q=()=>env.DB.prepare(`SELECT traveller_no FROM kmc_passenger_traveller WHERE passenger_id=? AND client_id=?`).bind(p.id,cid).first();
  const had=await q(); if(had) return had.traveller_no;
  const no=await kmcTraveller(env,cid,{phone:p.phone||`pax:${p.id}`,name:p.name,lead_id:p.lead_id,booking:true});
  await env.DB.prepare(`INSERT OR IGNORE INTO kmc_passenger_traveller (passenger_id,client_id,traveller_no) VALUES (?,?,?)`).bind(p.id,cid,no).run();
  return (await q()).traveller_no;
}

// A corrected passenger name shows on the traveller record too; the ID stays.
export const kmcTravellerRename=(env,cid,passengerId,name)=>env.DB.prepare(`UPDATE OR IGNORE kmc_travellers SET name=?, name_key=? WHERE client_id=? AND traveller_no=(SELECT traveller_no FROM kmc_passenger_traveller WHERE passenger_id=? AND client_id=?)`)
  .bind(clip(name,120),nameKey(name),cid,Number(passengerId),cid).run();

/* ── Documents: claim before sending ── */
export async function kmcDocClaim(env,cid,{lead_id=0,kind,doc_key,title='',recipient='',by='',resend=0,traveller_no=''}){
  await kmcCrmSchema(env);
  const key=clip(doc_key,200), lid=Number(lead_id)||0;
  const last=()=>env.DB.prepare(`SELECT * FROM kmc_doc_sends WHERE client_id=? AND lead_id=? AND kind=? AND doc_key=? ORDER BY attempt DESC LIMIT 1`).bind(cid,lid,kind,key).first();
  const prev=await last();
  if(prev&&prev.status!=='failed'&&Number(resend)!==Number(prev.attempt)) return {ok:false,last:prev};
  const r=await env.DB.prepare(`INSERT OR IGNORE INTO kmc_doc_sends (client_id,lead_id,kind,doc_key,attempt,title,recipient,traveller_no,status,sent_by,at) VALUES (?,?,?,?,?,?,?,?,'sending',?,?)`)
    .bind(cid,lid,kind,key,(Number(prev?.attempt)||0)+1,clip(title,160),clip(recipient,60),traveller_no,lc(by),new Date().toISOString()).run();
  if(!r?.meta?.changes) return {ok:false,last:await last()};
  return {ok:true,id:r.meta.last_row_id};
}
export const kmcDocDone=(env,id,error='')=>env.DB.prepare(`UPDATE kmc_doc_sends SET status=?, error=? WHERE id=?`).bind(error?'failed':'sent',error?clip(error,300):null,Number(id)).run();
const DOC_WORD={itinerary:'itinerary',quotation:'quotation',receipt:'receipt'};
// The refusal a screen turns into "Send again?".
export function kmcAlreadySent(row, now=Date.now()){
  // A send cut off midway never got its result: after 3 minutes it may be sent again like any other.
  const last=row.status==='sending'&&now-ms(row.at)>18e4?{...row,status:'unknown'}:row;
  return {error:last.status==='sending'?`This ${DOC_WORD[last.kind]||'document'} is being sent right now.`:`This ${DOC_WORD[last.kind]||'document'} was already sent.`, code:'already_sent',
    last:{attempt:Number(last.attempt),at:last.at,sent_by:last.sent_by,recipient:last.recipient,title:last.title,status:last.status}};
}

/* ── Routes (from handleKmc: role and account already checked). null = not one of these. ── */
export async function kmcCrmRoute({env,c,cid,path,method,body,url,email,role,json,deps}){
  const admin=()=>{ if(role!=='admin') throw err(403,'Only an admin can change automation.'); };
  await kmcCrmSchema(env);
  const board=()=>{ return chatsV2Board({...c,industry:'travel'}); };
  if(path==='/stages'&&method==='GET') return json({stages:board().list.map(s=>({key:s.key,label:s.label,icon:s.icon,color:s.color,outcome:s.outcome}))});
  if(path==='/automation'&&method==='GET'){
    const [rules,held,settings]=await Promise.all([kmcRules(env,cid),kmcHeld(env,cid),kmcCrmSettings(env,cid)]);
    const fails=await env.DB.prepare(`SELECT COUNT(*) AS n FROM kmc_rule_runs WHERE client_id=? AND status='failed'`).bind(cid).first();
    return json({rules:rules.filter(r=>r.name),holds:[...held.values()],settings,failed:Number(fails?.n)||0});
  }
  if(path==='/automation/rule'&&method==='POST'){
    admin();
    const at=new Date().toISOString();
    if(body.delete){
      // A built-in keeps an empty row, so it is not added back.
      await env.DB.prepare(`UPDATE kmc_rules SET name='', enabled=0, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND builtin IS NOT NULL`).bind(at,email,cid,Number(body.id)).run();
      await env.DB.prepare(`DELETE FROM kmc_rules WHERE client_id=? AND id=? AND builtin IS NULL`).bind(cid,Number(body.id)).run();
      return json({ok:true});
    }
    if(body.id&&Object.keys(body).every(k=>['id','enabled'].includes(k))){
      await env.DB.prepare(`UPDATE kmc_rules SET enabled=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`).bind(body.enabled?1:0,at,email,cid,Number(body.id)).run();
      return json({ok:true});
    }
    const r=kmcRuleCheck(body,board()), v=[r.name,r.enabled?1:0,r.priority,r.trigger_on,JSON.stringify(r.conditions),JSON.stringify(r.actions),at,email];
    if(r.id){
      const u=await env.DB.prepare(`UPDATE kmc_rules SET name=?, enabled=?, priority=?, trigger_on=?, conditions=?, actions=?, updated_at=?, updated_by=? WHERE client_id=? AND id=?`).bind(...v,cid,r.id).run();
      if(!u?.meta?.changes) throw err(404,'Rule not found');
      return json({ok:true,id:r.id});
    }
    const ins=await env.DB.prepare(`INSERT INTO kmc_rules (name,enabled,priority,trigger_on,conditions,actions,updated_at,updated_by,client_id) VALUES (?,?,?,?,?,?,?,?,?)`).bind(...v,cid).run();
    return json({ok:true,id:ins.meta.last_row_id});
  }
  if(path==='/automation/retry'&&method==='POST'){
    admin();
    const run=await env.DB.prepare(`SELECT * FROM kmc_rule_runs WHERE client_id=? AND id=?`).bind(cid,Number(body.id)).first();
    if(!run||run.status!=='failed') throw err(400,'That run is not waiting for a retry.');
    const lead=await deps.getLead(env,cid,run.lead_id); if(!lead) throw err(404,'The enquiry no longer exists.');
    const b=board(), actions=list(run.actions,ACT);
    // The enquiry has moved on since: the old move no longer applies.
    if(actions.some(a=>a.k==='move')&&kmcStageOf(lead,b)!==run.from_stage) throw err(409,`The enquiry is at "${b.byKey[kmcStageOf(lead,b)]?.label}" now, so this move no longer applies.`);
    const lock=await env.DB.prepare(`UPDATE kmc_rule_runs SET status='pending' WHERE id=? AND status='failed'`).bind(run.id).run();
    if(!lock?.meta?.changes) throw err(409,'It is already being retried.');
    try{
      const {to}=await applyActions(env,c,lead,actions,deps,{rule:{name:run.rule_name},board:b,now:Date.now()});
      await env.DB.prepare(`UPDATE kmc_rule_runs SET status='done', to_stage=?, error=NULL WHERE id=?`).bind(to||null,run.id).run();
      return json({ok:true});
    }catch(e){ await env.DB.prepare(`UPDATE kmc_rule_runs SET status='failed', error=? WHERE id=?`).bind(clip(e.message,300),run.id).run(); throw err(502,'Still failing: '+e.message); }
  }
  if(path==='/automation/hold'&&method==='POST'){
    const lead=await deps.getLead(env,cid,body.lead_id); if(!lead) throw err(404,'Enquiry not found');
    return json({ok:true,hold:await kmcHoldSet(env,cid,lead.Id,{days:num(body.days,1,365)||0,off:!!body.off,by:email})});
  }
  if(path==='/activity'&&method==='GET'){
    const lead=Number(url.searchParams.get('lead_id'))||0; if(!lead&&role!=='admin') throw err(403,'Only an admin can review all activity.');
    if(lead&&!await deps.getLead(env,cid,lead)) throw err(404,'Enquiry not found');
    const only=url.searchParams.get('status')==='failed', w=lead?' AND lead_id=?':'', a=lead?[cid,lead]:[cid], f=only?` AND status='failed'`:'';
    const q=async(sql)=>(await env.DB.prepare(sql).bind(...a).all().catch(()=>({results:[]}))).results||[];
    const [runs,docs,msgs,rem]=await Promise.all([
      q(`SELECT * FROM kmc_rule_runs WHERE client_id=?${w}${f} ORDER BY id DESC LIMIT 200`),
      q(`SELECT * FROM kmc_doc_sends WHERE client_id=?${w}${f} ORDER BY id DESC LIMIT 200`),
      q(`SELECT id, lead_id, content, status, error, sender_type, sender_name, ts AS at FROM lead_messages WHERE client_id=?${w}${f} AND role='assistant' ORDER BY ts DESC LIMIT 200`),
      only?[]:q(`SELECT * FROM kmc_reminders WHERE client_id=?${w} AND due NOT LIKE 'failed:%' ORDER BY at DESC LIMIT 100`),
    ]);
    return json({runs,docs,messages:msgs.map(m=>({...m,content:clip(m.content,140)})),reminders:rem});
  }
  if(path==='/docs'&&method==='GET'){
    const lead=Number(url.searchParams.get('lead_id'))||0;
    const {results}=await env.DB.prepare(`SELECT * FROM kmc_doc_sends WHERE client_id=? AND lead_id=? ORDER BY id DESC LIMIT 100`).bind(cid,lead).all();
    return json({docs:results||[]});
  }
  if(path==='/traveller'&&method==='GET'){
    const lead=await deps.getLead(env,cid,url.searchParams.get('lead_id')); if(!lead) throw err(404,'Enquiry not found');
    return json({traveller_no:await kmcTraveller(env,cid,{phone:lead.Phone,name:lead.Name,lead_id:lead.Id})});
  }
  return null;
}

/* ── The PDFs (A4; Helvetica, so text is Latin-1). A receipt is one page; a quotation may run on ── */
const enc=new TextEncoder();
export const kmcPdfText=s=>String(s??'').replace(/₹/g,'Rs. ').replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[–—−]/g,'-').replace(/·/g,'|').normalize('NFC').replace(/[^\x20-\x7E]/g,'').replace(/ +/g,' ').trim();
// draw({t(x,y,text,size,bold,rgb), box(x,y,w,h,rgb), page()}) → the PDF's bytes. page() starts the next page.
export function kmcPdfFile(draw){
  const pages=[[]], ops={push:s=>pages.at(-1).push(s)}, q=t=>kmcPdfText(t).replace(/[\\()]/g,'\\$&');
  draw({t:(x,y,str,size=10,bold=false,rgb='0.13 0.15 0.19')=>ops.push(`BT ${rgb} rg /${bold?'F2':'F1'} ${size} Tf ${x} ${y} Td (${q(str)}) Tj ET`),
    box:(x,y,w,h,rgb)=>ops.push(`${rgb} rg ${x} ${y} ${w} ${h} re f`), page:()=>pages.push([])});
  // Objects: 1 catalogue, 2 page list, 3-4 fonts, then each page and its content.
  const objs=['<</Type /Catalog /Pages 2 0 R>>',`<</Type /Pages /Kids [${pages.map((_,i)=>`${5+i*2} 0 R`).join(' ')}] /Count ${pages.length}>>`,
    '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding>>','<</Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding>>',
    ...pages.flatMap((p,i)=>{ const content=p.join('\n'); return [`<</Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${6+i*2} 0 R /Resources <</Font <</F1 3 0 R /F2 4 0 R>>>>>>`,`<</Length ${content.length}>>\nstream\n${content}\nendstream`]; })];
  let pdf='%PDF-1.4\n'; const offs=[]; objs.forEach((o,i)=>{ offs.push(pdf.length); pdf+=`${i+1} 0 obj\n${o}\nendobj\n`; });
  const xref=pdf.length;
  return enc.encode(pdf+`xref\n0 ${objs.length+1}\n0000000000 65535 f \n${offs.map(o=>`${String(o).padStart(10,'0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length+1} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
}
// The same drawing as a picture, for a preview inside the page: phones can't show a PDF there. Pages follow each other.
export function kmcPageSvg(draw){
  let top=0; const out=[], x=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'), rgb=c=>`rgb(${c.split(' ').map(n=>Math.round(n*255)).join(',')})`;
  draw({t:(l,y,str,size=10,bold=false,c='0.13 0.15 0.19')=>out.push(`<text x="${l}" y="${top+842-y}" font-size="${size}"${bold?' font-weight="700"':''} fill="${rgb(c)}">${x(kmcPdfText(str))}</text>`),
    box:(l,y,w,h,c)=>out.push(`<rect x="${l}" y="${top+842-y-h}" width="${w}" height="${h}" fill="${rgb(c)}"/>`),
    page:()=>{ top+=842; out.push(`<rect x="0" y="${top-1}" width="595" height="2" fill="#c9d3ce"/>`); }});
  const h=top+842;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595 ${h}" width="1190" height="${h*2}" font-family="Helvetica,Arial,sans-serif"><rect width="595" height="${h}" fill="#fff"/>${out.join('')}</svg>`;
}
// Lines of at most n characters, broken between words.
export const kmcPdfWrap=(s,n)=>kmcPdfText(s).split(' ').reduce((a,w)=>{ const l=a.length-1; if(l>=0&&(a[l]+' '+w).length<=n) a[l]+=' '+w; else a.push(w.slice(0,n)); return a; },[]);
// Lines that fit w points at this size, by Helvetica's own letter widths; a word longer than a line is split, never cut.
const HELV=[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
export function kmcPdfFit(s,w,size){
  const len=t=>[...t].reduce((n,ch)=>n+(HELV[ch.charCodeAt(0)-32]||556),0)*size/1000, out=[]; let line='';
  for(let word of kmcPdfText(s).split(' ')){
    if(line&&len(line+' '+word)<=w){ line+=' '+word; continue; }
    if(line) out.push(line);
    while(len(word)>w){ let n=word.length; while(len(word.slice(0,n))>w) n--; out.push(word.slice(0,n)); word=word.slice(n); }
    line=word;
  }
  if(line) out.push(line);
  return out;
}
export function kmcReceiptPdf({receipt:r,settings:s}){
  const cur=s.currency==='INR'?'Rs. ':`${s.currency} `, money=n=>cur+(Number(n)||0).toLocaleString('en-IN',{maximumFractionDigits:2});
  const day=v=>{ const d=new Date(String(v||'').slice(0,10)+'T12:00:00Z'); return isNaN(d)?'':d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}); };
  return kmcPdfFile(({t,box})=>{
  const white='1 1 1', soft='0.85 0.93 0.89';
  box(0,752,595,90,'0.12 0.36 0.28');
  t(44,806,clip(s.org_name,48),18,true,white);
  t(44,788,clip([s.phone,s.email,s.website].filter(Boolean).join(' | '),95),9,false,soft);
  t(44,774,clip(s.address,100),9,false,soft);
  if(s.tax_enabled&&s.tax_id) t(44,760,`${s.tax_label}: ${s.tax_id}`,8,false,soft);
  t(44,724,'PAYMENT RECEIPT',16,true);
  t(370,728,`Receipt no: ${r.receipt_no}`,11,true); t(370,713,`Issued: ${day(r.issued_at)}`,9);
  let y=690;
  const row=(k,v,bold)=>{ t(44,y,k,9.5,false,'0.42 0.46 0.5'); t(220,y,clip(v,68),10,bold); y-=18; };
  row('Traveller',r.passenger.name,true); row('Traveller ID',r.traveller_no||'',true); row('Phone',r.passenger.phone||'-'); row('Booking ID',r.passenger.booking_no);
  if(r.room) row('Room sharing',r.room,true);
  if(r.joint) row('Paid together',`${r.joint.no} | ${r.joint.pax} passengers${r.joint.paid_by?` | paid by ${r.joint.paid_by}`:''}`,true);
  if(r.group) row('Group booking',`${r.group.group_no} | ${r.group.pax} passengers${r.group.each?` | ${money(r.group.each)} each from this payment`:''}`,true);
  row('Trip',`${r.trip?.name||''}${r.passenger.plan?` - ${r.passenger.plan}`:''}`); row('Departure',`${day(r.departure?.depart_date)}  ${r.departure?.code||''}`);
  row('Payment',`${r.instalment_label} | ${r.payment.method||''}${r.payment.reference?` | ${r.payment.reference}`:''}`); row('Paid on',day(r.payment.paid_on));
  y-=8; box(44,y-6,507,22,'0.93 0.96 0.94'); t(54,y,'Previous payments',10,true); t(420,y,money(r.previous_total),10,true); y-=22;
  if(!r.previous.length){ t(54,y,'None',9.5,false,'0.42 0.46 0.5'); y-=16; }
  const shown=r.previous.slice(-10), more=r.previous.length-shown.length;
  if(more>0){ t(54,y,`${more} earlier payment${more===1?'':'s'} included in the total`,9,false,'0.42 0.46 0.5'); y-=16; }
  for(const p of shown){ t(54,y,`${day(p.paid_on)}   ${p.receipt_no||''}   ${p.label||''}`,9.5); t(420,y,money(p.amount),9.5); y-=16; }
  y-=12;
  const sum=(k,v,rgb,bold)=>{ box(44,y-8,507,26,rgb); t(54,y,k,11,bold); t(420,y,v,12,true); y-=30; };
  sum(r.group?`Group package amount (${r.group.pax} passengers)`:'Total package amount',money(r.package_cost),'0.97 0.97 0.97'); sum('This payment',money(r.amount),'0.86 0.95 0.89',true);
  sum('Total paid to date',money(r.cumulative),'0.97 0.97 0.97'); sum('Remaining balance',money(r.balance),'0.99 0.93 0.86',true);
  if(r.overpaid) { t(54,y,`Overpaid by ${money(r.overpaid)}`,9.5); y-=16; }
  if(s.tax_enabled&&s.tax_rate){ t(54,y,`Includes ${s.tax_label} @ ${s.tax_rate}%: ${money(Math.round(r.amount*s.tax_rate/(100+s.tax_rate)*100)/100)}`,9); y-=14; }
  if(s.tax_enabled&&s.tax_note) t(54,y,clip(s.tax_note,105),8.5);
  t(400,78,clip(s.signatory,30),9.5,true); t(400,65,clip(s.org_name,34),8.5); t(44,40,clip(s.receipt_footer,115),8.5,false,'0.42 0.46 0.5');
  });
}
