// ── Follow-up V3 · Campaign builder ─────────────────────────────────────────────────────────────────
// Hand-built drip campaigns that live inside Follow-up V3 (followup-v3.js), tied to pipeline stages.
// A campaign starts when a lead enters its stage (trigger), sends its own steps — waits, approved
// WhatsApp templates, 24h-window messages, branches, A/B splits, stage moves, assignment, staff
// e-mails — and stops when the lead replies (optional), changes stage, books, wins, opts out…
//
// It is a layer of V3, not a second engine:
//   - It runs in V3's 15-minute sweep (fv3ProcessClient), so V3's quiet hours, minimum gap between two
//     messages, daily cap / warm-up cap, 30-day cap per lead, smart send time, send lock and delivery
//     verification all apply to campaign messages too.
//   - A lead in a campaign gets no V3 ladder message at the same time (one sequence per lead).
//   - Every guard V3 has (opt-out, won/booked/closed, handover, Closing Mode, meetings, manual pause)
//     holds or ends a campaign the same way (fbGate).
//   - Sends go through V3's sender (deps.sendStep) and are logged in followup_sends (kind 'custom',
//     step FB_CUSTOM_STEP, seq_id / seq_node), so V3's report, lead card and reply credit see them.
//
// Phone (one vertical list) and desktop (canvas graph + stage map) edit the same JSON:
//   {name, trigger:{stage, filters:[{field, op, value}]}, settings:{on_reply, reentry, after_finish,
//    include_existing}, nodes:[…]}
// Node types (FB_NODE_TYPES): wait {days, hours} · template {template_name, template_language,
//   params?} · session {message, ai?, fallback_template?} · move_stage {stage} · assign {email} ·
//   notify {email?, message} · branch {condition:{type, field?, op?, value?}, yes:[…], no:[…]} ·
//   split {percent_a, a:[…], b:[…]} · end.
// A branch or split continues after itself once its chosen path ends; move_stage ends the campaign
// (the lead is now in another stage, whose own campaign takes over).
//
// Publishing snapshots a version (followup_v3_sequence_versions); enrolments keep their version
// unless "move current leads to this version" is chosen. Tables: migrations/0153_followup_v3_builder.sql,
// also created lazily here (fbEnsureSchema).

import {fv3EnsureSchema, fv3LastCustomerMs, fv3NextAllowedMs, fv3AlignToHour, fv3JitterMs, fv3FmtLocal, fv3TemplateParams, fv3InterestFallback,
  fv3ErrorAction, fv3FailureHint, fv3GuardText, pollTemplate, fv3PipelineStages, FV3_PENDING_STATUSES, fv3VerifyTemplate,
  FV3_WON_STAGES, FV3_BOOKED_STAGES, FV3_CLOSED_STAGES, FV3_NOT_INTERESTED_RE} from './followup-v3.js';
import {chatsV2Board, chatsV2BoardStage} from './chats-v2.js';

const H=3600000, D=24*H;
const ms=v=>{ const t=Date.parse(v||''); return Number.isFinite(t)?t:null; };
const iso=t=>new Date(t).toISOString();
const str=(v, n)=>String(v??'').replace(/\s+/g, ' ').trim().slice(0, n);

export const FB_CUSTOM_STEP=50;            // followup_sends.step / followup_v3_leads.next_step for campaign messages
export const FB_MAX_NODES=60;              // per campaign, every branch included
export const FB_MAX_SEQUENCES=40;          // per account (archived ones not counted)
export const FB_MAX_DEPTH=4;               // branch inside branch …
const SESSION_WINDOW_MARGIN=10*60000;
export const FB_NODE_TYPES=['wait', 'template', 'session', 'move_stage', 'assign', 'notify', 'branch', 'split', 'end'];
export const FB_MESSAGE_TYPES=new Set(['template', 'session']);
export const FB_ACTION_TYPES=new Set(['move_stage', 'assign', 'notify']);
export const FB_CONDITIONS=['replied', 'read', 'field'];
export const FB_FIELD_OPS=['contains', 'not_contains', 'equals', 'not_equals', 'is_empty', 'not_empty'];
// Lead columns a trigger filter or a branch may test (only those the leads table has are offered).
export const FB_FILTER_FIELDS=['Source', 'Name', 'Phone', 'InterestedProduct', 'Destination', 'Tags', 'Language', 'Owner', 'AdName', 'Campaign', 'City', 'Notes', 'ProductCategory', 'Brand', 'Status'];
export const FB_DEFAULT_SETTINGS={
  on_reply:'exit',            // exit | continue — a customer message ends the campaign, or it carries on (use branches)
  reentry:'never',            // never | restart — a lead that leaves the stage and comes back starts again or not
  after_finish:'stop',        // stop | v3 — once finished, no more automatic messages at this stage, or V3's ladder takes over
  include_existing:false,     // also enrol leads already at the stage when the campaign is published
};

// ── Sequence JSON: clean, number, validate ────────────────────────────────────────────────────────
const clampInt=(v, min, max, d)=>{ const n=parseInt(v, 10); return Number.isFinite(n)?Math.min(max, Math.max(min, n)):d; };
const tplName=v=>String(v||'').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 512);
function cleanCondition(c){
  const type=FB_CONDITIONS.includes(c?.type)?c.type:'replied';
  if(type!=='field') return {type};
  return {type, field:str(c.field, 60), op:FB_FIELD_OPS.includes(c.op)?c.op:'contains', value:str(c.value, 200)};
}
export function fbCleanFilters(list){
  return (Array.isArray(list)?list:[]).slice(0, 8).map(f=>({field:str(f?.field, 60), op:FB_FIELD_OPS.includes(f?.op)?f.op:'contains', value:str(f?.value, 200)}))
    .filter(f=>f.field && (f.value || ['is_empty', 'not_empty'].includes(f.op)));
}
// Gives every node an id (n1, n2 …) once, and keeps existing ids so enrolments still find their place.
export function fbNormalize(raw){
  let o=raw; if(typeof o==='string'){ try{ o=JSON.parse(o||'{}'); }catch(e){ o={}; } }
  o=o&&typeof o==='object'?o:{};
  const settings={...FB_DEFAULT_SETTINGS};
  const s=o.settings||{};
  if(['exit', 'continue'].includes(s.on_reply)) settings.on_reply=s.on_reply;
  if(['never', 'restart'].includes(s.reentry)) settings.reentry=s.reentry;
  if(['stop', 'v3'].includes(s.after_finish)) settings.after_finish=s.after_finish;
  if(typeof s.include_existing==='boolean') settings.include_existing=s.include_existing;
  const trigger={stage:str(o.trigger?.stage, 60), filters:fbCleanFilters(o.trigger?.filters)};
  const used=new Set(); let count=0, maxN=0;
  const collect=list=>{ for(const n of Array.isArray(list)?list:[]){ const m=/^n(\d+)$/.exec(String(n?.id||'')); if(m) maxN=Math.max(maxN, Number(m[1])); collect(n?.yes); collect(n?.no); collect(n?.a); collect(n?.b); } };
  collect(o.nodes);
  const cleanList=(list, depth)=>{
    const out=[];
    for(const n of Array.isArray(list)?list:[]){
      if(!n || !FB_NODE_TYPES.includes(n.type) || count>=FB_MAX_NODES) continue;
      count++;
      let id=String(n.id||'');
      if(!/^n\d+$/.test(id) || used.has(id)) id='n'+(++maxN);
      used.add(id);
      const x={id, type:n.type};
      if(n.type==='wait'){ x.hours=clampInt(n.hours, 0, 23, 0); x.days=clampInt(n.days, 0, 365, x.hours?0:1); if(!x.days && !x.hours) x.hours=1; }
      else if(n.type==='template'){
        x.template_name=tplName(n.template_name); x.template_language=str(n.template_language||'en', 20)||'en';
        if(Array.isArray(n.params)) x.params=n.params.map(p=>String(p)).filter(p=>['name', 'business', 'interest', 'proposal'].includes(p)).slice(0, 10);
      }
      else if(n.type==='session'){
        x.message=String(n.message||'').slice(0, 2000); x.ai=!!n.ai;
        const fb=tplName(n.fallback_template); if(fb){ x.fallback_template=fb; x.fallback_language=str(n.fallback_language||'en', 20)||'en'; }
      }
      else if(n.type==='move_stage') x.stage=str(n.stage, 60);
      else if(n.type==='assign') x.email=str(n.email, 120).toLowerCase();
      else if(n.type==='notify'){ x.email=str(n.email, 120).toLowerCase(); x.message=String(n.message||'').slice(0, 1000); }
      else if(n.type==='branch'){
        x.condition=cleanCondition(n.condition);
        x.yes=depth<FB_MAX_DEPTH?cleanList(n.yes, depth+1):[]; x.no=depth<FB_MAX_DEPTH?cleanList(n.no, depth+1):[];
      }
      else if(n.type==='split'){
        x.percent_a=clampInt(n.percent_a, 1, 99, 50);
        x.a=depth<FB_MAX_DEPTH?cleanList(n.a, depth+1):[]; x.b=depth<FB_MAX_DEPTH?cleanList(n.b, depth+1):[];
      }
      if(n.label) x.label=str(n.label, 60);
      out.push(x);
      if(n.type==='end') break; // nothing after an end node can run
    }
    return out;
  };
  const nodes=cleanList(o.nodes, 0);
  return {name:str(o.name, 80)||'Untitled campaign', trigger, settings, nodes};
}
const childLists=n=>n.type==='branch'?[['yes', n.yes||[]], ['no', n.no||[]]]:n.type==='split'?[['a', n.a||[]], ['b', n.b||[]]]:[];
export function fbWalk(nodes, fn, path=[]){
  (nodes||[]).forEach((n, i)=>{ fn(n, [...path, i]); for(const [k, list] of childLists(n)) fbWalk(list, fn, [...path, i, k]); });
}
export function fbAllNodes(nodes){ const out=[]; fbWalk(nodes, n=>out.push(n)); return out; }
// Where a node sits: the list holding it, its index, and the chain of ancestors [{list, index}] above.
export function fbLocate(nodes, id, chain=[]){
  for(let i=0; i<(nodes||[]).length; i++){
    const n=nodes[i];
    if(n.id===id) return {node:n, list:nodes, index:i, chain};
    for(const [, list] of childLists(n)){
      const hit=fbLocate(list, id, [...chain, {list:nodes, index:i}]);
      if(hit) return hit;
    }
  }
  return null;
}
// The node that runs after `id` finishes: its next sibling, else the next sibling of the branch that holds it…
export function fbNextAfter(nodes, id){
  const at=fbLocate(nodes, id); if(!at) return null;
  if(at.index+1<at.list.length) return at.list[at.index+1].id;
  for(let i=at.chain.length-1; i>=0; i--){
    const {list, index}=at.chain[i];
    if(index+1<list.length) return list[index+1].id;
  }
  return null;
}
export function fbFirstId(nodes){ return nodes?.[0]?.id||null; }

// errors block publishing; warnings are shown but allowed.
export function fbValidate(seq, {approved=null, pending=null, stages=null, team=null}={}){
  const errors=[], warnings=[];
  const all=fbAllNodes(seq.nodes);
  const label=n=>`Step ${n.label?`"${n.label}"`:n.id}`;
  if(!seq.trigger?.stage) errors.push('Choose the stage that starts this campaign.');
  else if(Array.isArray(stages) && !stages.some(s=>s.id===seq.trigger.stage)) warnings.push(`Stage "${seq.trigger.stage}" is not in your pipeline — the campaign only starts if a lead gets that exact stage.`);
  if(!all.some(n=>FB_MESSAGE_TYPES.has(n.type))) errors.push('Add at least one WhatsApp message (template or chat message).');
  const approvedSet=approved?new Set(approved.map(t=>typeof t==='string'?t:t.name)):null;
  const pendingSet=pending?new Set(pending.map(t=>typeof t==='string'?t:t.name)):null;
  for(const n of all){
    if(n.type==='template'){
      if(!n.template_name) errors.push(`${label(n)}: pick or write a WhatsApp template.`);
      else if(pendingSet?.has(n.template_name)) warnings.push(`${label(n)}: "${n.template_name}" is waiting for WhatsApp approval — leads wait at this step until it is approved.`);
      else if(approvedSet && !approvedSet.has(n.template_name)) warnings.push(`${label(n)}: "${n.template_name}" is not in your approved templates list — it is checked with WhatsApp before every send and skipped if not approved.`);
    }
    if(n.type==='session' && !n.message.trim() && !n.ai) errors.push(`${label(n)}: write the message (or let AI write it).`);
    if(n.type==='session' && !n.fallback_template) warnings.push(`${label(n)}: a chat message only goes out within 24 hours of the customer's last message — add a fallback template, or it is skipped for leads who have been quiet longer.`);
    if(n.type==='move_stage'){
      if(!n.stage) errors.push(`${label(n)}: choose the stage to move the lead to.`);
      else if(n.stage===seq.trigger.stage) errors.push(`${label(n)}: moving the lead to the stage that starts this campaign would start it again.`);
      const at=fbLocate(seq.nodes, n.id);
      if(at && at.index<at.list.length-1) warnings.push(`${label(n)}: moving the lead ends this campaign — the steps after it never run.`);
    }
    if(n.type==='assign'){
      if(!n.email) errors.push(`${label(n)}: choose a team member.`);
      else if(Array.isArray(team) && !team.includes(n.email)) warnings.push(`${label(n)}: ${n.email} is not on your team list.`);
    }
    if(n.type==='notify' && !n.message.trim()) errors.push(`${label(n)}: write the note for your team.`);
    if(n.type==='branch' && n.condition.type==='field' && !n.condition.field) errors.push(`${label(n)}: choose the lead field to check.`);
    if(n.type==='branch' && n.condition.type==='replied' && seq.settings.on_reply==='exit')
      warnings.push(`${label(n)}: "Stop when the customer replies" is on, so a lead who replied has already left — the "Yes" path never runs. Set "When the customer replies" to "Keep going".`);
    if((n.type==='branch' || n.type==='split') && !childLists(n).some(([, l])=>l.length)) warnings.push(`${label(n)}: both paths are empty.`);
  }
  // Two messages back to back with no wait go out min_gap_hours apart, not together.
  const lists=[seq.nodes]; fbWalk(seq.nodes, n=>childLists(n).forEach(([, l])=>lists.push(l)));
  for(const list of lists) for(let i=1; i<list.length; i++)
    if(FB_MESSAGE_TYPES.has(list[i].type) && FB_MESSAGE_TYPES.has(list[i-1].type)) { warnings.push(`${label(list[i])} has no wait before it — it goes out after your minimum gap between follow-ups.`); break; }
  if(all.length>=FB_MAX_NODES) warnings.push(`A campaign holds at most ${FB_MAX_NODES} steps.`);
  return {errors, warnings};
}

// Day each message goes out on the main path ("Day 1 → Day 3 → …"), from the moment the lead enters
// the stage. Branches show their own days. → {nodeId: {day, hours}} (hours from start).
export function fbTimeline(nodes){
  const out={};
  const run=(list, startH)=>{
    let h=startH;
    for(const n of list||[]){
      if(n.type==='wait') h+=n.days*24+n.hours;
      out[n.id]={hours:h, day:Math.floor(h/24)+1};
      for(const [, l] of childLists(n)) run(l, h);
    }
    return h;
  };
  run(nodes, 0);
  return out;
}

// ── Matching ──────────────────────────────────────────────────────────────────────────────────────
const fieldVal=(lead, f)=>{ const v=lead?.[f]; return Array.isArray(v)?v.join(', '):String(v??''); };
export function fbFieldTest(lead, {field, op, value}){
  const v=fieldVal(lead, field).trim().toLowerCase(), want=String(value||'').trim().toLowerCase();
  if(op==='is_empty') return !v;
  if(op==='not_empty') return !!v;
  if(op==='equals') return v===want;
  if(op==='not_equals') return v!==want;
  if(op==='not_contains') return !v.includes(want);
  return v.includes(want);
}
const sameStage=(a, b)=>String(a||'').trim().toLowerCase()===String(b||'').trim().toLowerCase();
// Travel accounts: a campaign's stages are the 📌 Status Board's (LEADS.TravelStatus, the account's
// flow_json.travelStages), the same list and rules as the board and the inbox (chats-v2.js).
// fbTagStage puts a lead's board status on it; anyone else's stage is the pipeline Stage.
export const fbBoard=c=>chatsV2Board(c);
export function fbTagStage(lead, board){
  if(lead && board) lead.__fbStage=chatsV2BoardStage({travel_status:lead.TravelStatus, stage:lead.Stage}, board);
  return lead;
}
const leadStage=lead=>lead?.__fbStage||String(lead?.Stage||'').trim()||'new';
// "Move to stage" on a travel account: the board status with its history entry, and the pipeline
// Stage kept in step the way the board does it (travel-status.js tsStageFor): a won / lost status
// marks the lead Won / Lost, an open one reopens a won / lost lead.
export function fbTravelStatusPatch(lead, to, board, now=new Date()){
  const at=now.toISOString(), st=String(lead?.Stage||'');
  const outcome=board?.byKey?.[to]?.outcome||'open';
  let log=[]; try{ log=JSON.parse(lead?.TravelStatusLog||'[]'); if(!Array.isArray(log)) log=[]; }catch(e){}
  const patch={Id:Number(lead.Id), TravelStatus:to, TravelStatusAt:at, TravelStatusBy:'campaign',
    TravelStatusLog:JSON.stringify([{at, by:'campaign', from:String(lead?.TravelStatus||''), to, note:'Campaign step'}, ...log].slice(0, 50))};
  if(outcome==='won'){ if(!['won', 'converted'].includes(st)) patch.Stage='won'; }
  else if(outcome==='lost'){ if(st!=='lost') patch.Stage='lost'; }
  else if(['won', 'converted', 'lost'].includes(st)) patch.Stage='new';
  return patch;
}
export function fbMatches(trigger, lead){
  if(!trigger?.stage || !sameStage(leadStage(lead), trigger.stage)) return false;
  return (trigger.filters||[]).every(f=>fbFieldTest(lead, f));
}
// Campaigns that could catch the same lead (same stage, filters that don't exclude each other).
export function fbOverlaps(seqs){
  const out=[];
  const live=seqs.filter(s=>s.status==='published' || s.status==='paused');
  for(let i=0; i<live.length; i++) for(let j=i+1; j<live.length; j++){
    const a=live[i], b=live[j];
    if(!sameStage(a.trigger?.stage, b.trigger?.stage)) continue;
    const excl=(a.trigger.filters||[]).some(fa=>(b.trigger.filters||[]).some(fb=>fa.field===fb.field && fa.op==='equals' && fb.op==='equals' && fa.value.toLowerCase()!==fb.value.toLowerCase()));
    if(!excl) out.push({a:a.id, b:b.id, stage:a.trigger.stage, text:`"${a.name}" and "${b.name}" both start at "${a.trigger.stage}". A lead only ever runs one campaign at a time — the one higher in your list wins.`});
  }
  return out;
}
// Deterministic A/B: the same lead always gets the same path of the same split.
export function fbSplitA(leadId, nodeId, percentA){
  let h=2166136261; for(const ch of `${leadId}:${nodeId}`){ h^=ch.charCodeAt(0); h=Math.imul(h, 16777619); }
  return ((h>>>0)%100)<percentA;
}

// ── V3's guards, for campaign leads ───────────────────────────────────────────────────────────────
// Mirrors the stop/hold checks at the top of fv3Decide. `end` = the campaign ends for good.
export function fbGate({lead, cfg, state, hasOrder=false, hasMeeting=false, hospRecovery=false, terminalStages=null}){
  const stage=leadStage(lead);
  const hold=(reason, text)=>({status:'paused', reason, text, end:false});
  const stop=(status, reason, text)=>({status, reason, text, end:true});
  if(state?.delivery_hold) return hold('delivery_unknown', 'An earlier send needs delivery verification before any retry.');
  if(cfg.paused) return hold('account_paused', 'Follow-ups are paused for your account.');
  if(lead?.OptOut==='Yes') return stop('stopped', 'opted_out', 'The customer opted out — no more messages.');
  if(FV3_WON_STAGES.has(stage)) return stop('goal_reached', 'won', 'Lead is won — campaign finished.');
  if(hasOrder && cfg.exit_on_order) return stop('goal_reached', 'ordered', 'Customer placed an order — campaign finished.');
  if(FV3_BOOKED_STAGES.has(stage)) return stop('goal_reached', 'booked', 'Lead booked — campaign finished.');
  if((cfg.exit_stages||[]).includes(stage)) return stop('goal_reached', 'exit_stage', `Lead reached "${stage}" — campaign finished.`);
  if(String(state?.manual||'')==='stopped') return stop('stopped', 'manual_stop', 'Stopped by your team — no more messages.');
  const pauseUntil=ms(state?.manual_until);
  if(String(state?.manual||'')==='paused' && (!pauseUntil || pauseUntil>Date.now())) return hold('manual_pause', 'Paused by your team.');
  if(lead?.Handover==='Yes' || stage==='human_handover') return hold('human_handling', 'A person from your team is handling this chat — the campaign waits.');
  if(['full', 'soft'].includes(String(lead?.ClosingMode||'').toLowerCase())) return hold('closing_mode', 'Closing Mode is following up this lead (it has a quote) — the campaign waits until it closes.');
  if(hospRecovery) return hold('hospitality_recovery', 'Hospitality Pro is following up this guest\'s quote — the campaign waits.');
  if(hasMeeting) return hold('meeting_booked', 'A meeting is booked with this lead — the campaign waits for its outcome.');
  if(FV3_CLOSED_STAGES.has(stage) || terminalStages?.has?.(stage)) return stop('stopped', 'closed', 'Lead is closed — no more messages.');
  if(cfg.stop_not_interested && (FV3_NOT_INTERESTED_RE.test(stage) || FV3_NOT_INTERESTED_RE.test(String(lead?.Status||lead?.Disposition||''))))
    return stop('stopped', 'not_interested', `Lead is marked "${stage}" — no more messages.`);
  return null;
}

// ── The step function (pure) ──────────────────────────────────────────────────────────────────────
// in: {seq:{id, version, name, settings, nodes}, enr:{path, anchor_at, entered_at, last_send_at, defer_until},
//      lead, sends (this lead's followup_sends rows), cfg (V3 config), now, tz, prefHour}
// out: {cursor:{path, anchor_at, done?, exit?}, changed, history:[…], decision:{status, reason, text, next}, action?:node}
export function fbNodeLabel(n){
  if(!n) return '';
  if(n.label) return n.label;
  if(n.type==='wait') return `Wait ${n.days?`${n.days} day${n.days===1?'':'s'}`:''}${n.days&&n.hours?' ':''}${n.hours?`${n.hours}h`:''}`;
  if(n.type==='template') return `Template · ${n.template_name||'—'}`;
  if(n.type==='session') return n.ai?'AI chat message':'Chat message';
  if(n.type==='move_stage') return `Move to ${n.stage}`;
  if(n.type==='assign') return `Assign to ${n.email}`;
  if(n.type==='notify') return 'Notify team';
  if(n.type==='branch') return n.condition?.type==='read'?'If they read it':n.condition?.type==='field'?`If ${n.condition.field} ${n.condition.op.replace('_', ' ')} ${n.condition.value||''}`.trim():'If they replied';
  if(n.type==='split') return `A/B split ${n.percent_a}/${100-n.percent_a}`;
  return 'End';
}
export function fbStep({seq, enr, lead, sends=[], cfg, now=Date.now(), tz='Asia/Kolkata', prefHour=null}){
  const nodes=seq.nodes||[];
  const history=[];
  let path=enr.path===undefined?fbFirstId(nodes):enr.path;
  let anchor=ms(enr.anchor_at)||ms(enr.entered_at)||now;
  const entered=ms(enr.entered_at)||anchor;
  const sorted=[...sends].sort((a, b)=>(ms(a.sent_at)||0)-(ms(b.sent_at)||0));
  const mine=sorted.filter(s=>Number(s.seq_id)===Number(seq.id) && (ms(s.sent_at)||0)>=entered-60000);
  const lastMine=mine.length?mine[mine.length-1]:null;
  const lastSent=sorted.length?ms(sorted[sorted.length-1].sent_at):null;
  const lastCust=fv3LastCustomerMs(lead)||0;
  const replyRef=lastMine?ms(lastMine.sent_at):entered;
  const replied=lastCust>replyRef+30000;
  const base={cursor:{path, anchor_at:iso(anchor)}, changed:false, history};
  const out=(status, reason, text, extra={})=>({...base, cursor:{path, anchor_at:iso(anchor), ...(extra.cursor||{})}, changed:base.changed||extra.changed||false,
    decision:{status, reason, text, next:extra.next||null, campaign:{id:seq.id, name:seq.name, node:path}}, action:extra.action||null});
  if(seq.settings?.on_reply==='exit' && replied){
    return out('completed', 'custom_replied', `Customer replied — "${seq.name}" stopped.`, {cursor:{done:true, exit:'replied'}, changed:true});
  }
  for(let guard=0; guard<FB_MAX_NODES*3; guard++){
    if(!path){ base.changed=true; return out('completed', 'custom_done', `All steps of "${seq.name}" are done.`, {cursor:{path:'', done:true, exit:'finished'}, changed:true}); }
    const at=fbLocate(nodes, path);
    if(!at){ return out('completed', 'custom_done', `"${seq.name}" changed and this lead's step no longer exists — finished.`, {cursor:{path:'', done:true, exit:'step_removed'}, changed:true}); }
    const n=at.node;
    const advance=()=>{ path=fbNextAfter(nodes, n.id)||''; base.changed=true; };
    if(n.type==='wait'){
      const due=anchor+n.days*D+n.hours*H;
      if(due>now) return out('scheduled', 'custom_wait', `"${seq.name}": waiting — ${fbNodeLabel(n).toLowerCase()} (until ${fv3FmtLocal(due, tz)}).`,
        {next:{step:FB_CUSTOM_STEP, kind:'custom', type:'wait', node_id:n.id, label:fbNodeLabel(n), due_at:iso(due)}});
      anchor=due; advance(); continue;
    }
    if(n.type==='end'){ path=''; base.changed=true; continue; }
    if(n.type==='branch'){
      const c=n.condition||{type:'replied'};
      const yes=c.type==='read'?!!lastMine?.read_at:c.type==='field'?fbFieldTest(lead, c):replied;
      const list=yes?n.yes:n.no;
      history.push({node:n.id, at:iso(now), what:`${fbNodeLabel(n)} → ${yes?'Yes':'No'}`});
      path=list?.length?list[0].id:(fbNextAfter(nodes, n.id)||''); base.changed=true; continue;
    }
    if(n.type==='split'){
      const a=fbSplitA(lead?.Id, n.id, n.percent_a);
      history.push({node:n.id, at:iso(now), what:`${fbNodeLabel(n)} → ${a?'A':'B'}`});
      const list=a?n.a:n.b;
      path=list?.length?list[0].id:(fbNextAfter(nodes, n.id)||''); base.changed=true; continue;
    }
    if(FB_ACTION_TYPES.has(n.type)){
      return out('due', 'custom_action', `"${seq.name}": ${fbNodeLabel(n)}.`, {action:n, next:{step:FB_CUSTOM_STEP, kind:'custom', type:'action', node_id:n.id, label:fbNodeLabel(n), due_at:iso(now)}});
    }
    // Messages.
    let type=n.type, template=n.type==='template'?{name:n.template_name, language:n.template_language, params:n.params}:null;
    const windowEnd=lastCust?lastCust+D-SESSION_WINDOW_MARGIN:0;
    const sent30=sorted.filter(s=>(ms(s.sent_at)||0)>now-30*D).length;
    if(sent30>=cfg.lead_cap_30d) return out('capped', 'lead_cap', `This lead already got ${sent30} follow-ups in 30 days — "${seq.name}" waits.`);
    let due=Math.max(anchor, lastSent?lastSent+cfg.min_gap_hours*H:0)+fv3JitterMs(lead?.Id, cfg.send_jitter_minutes);
    due=fv3NextAllowedMs(due, tz, cfg.quiet_start, cfg.quiet_end);
    if(type==='session' && (now>=windowEnd || due>=windowEnd)){
      if(n.fallback_template){ type='template'; template={name:n.fallback_template, language:n.fallback_language||'en'}; }
      else { history.push({node:n.id, at:iso(now), what:'Chat message skipped — the 24-hour WhatsApp window had closed'}); advance(); continue; }
    }
    if(type==='template' && prefHour!==null) due=fv3NextAllowedMs(fv3AlignToHour(due, tz, prefHour), tz, cfg.quiet_start, cfg.quiet_end);
    const defer=ms(enr.defer_until);
    if(defer && defer>due) due=fv3NextAllowedMs(defer, tz, cfg.quiet_start, cfg.quiet_end);
    const isDue=due<=now;
    const label=type==='template'?`Template · ${template.name}`:fbNodeLabel(n);
    return out(isDue?'due':'scheduled', isDue?'due':'custom_scheduled', isDue?`"${seq.name}": ${label} is going out now.`:`"${seq.name}": next — ${label} (${fv3FmtLocal(due, tz)}).`,
      {next:{step:FB_CUSTOM_STEP, kind:'custom', type, node_id:n.id, label, due_at:iso(due), template, fallback:type!==n.type}});
  }
  return out('stopped', 'custom_loop', `"${seq.name}" has too many steps in a row without a wait — check the campaign.`);
}

// ── Storage ───────────────────────────────────────────────────────────────────────────────────────
const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS followup_v3_sequences (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
    priority INTEGER NOT NULL DEFAULT 100, trigger_json TEXT NOT NULL DEFAULT '{}', settings_json TEXT NOT NULL DEFAULT '{}', nodes_json TEXT NOT NULL DEFAULT '[]', version INTEGER NOT NULL DEFAULT 0,
    published_at TEXT, baseline_at TEXT, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_fv3_sequences_client ON followup_v3_sequences(client_id, status)`,
  `CREATE TABLE IF NOT EXISTS followup_v3_sequence_versions (sequence_id INTEGER NOT NULL, version INTEGER NOT NULL, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', trigger_json TEXT NOT NULL,
    settings_json TEXT NOT NULL, nodes_json TEXT NOT NULL, published_by TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL, PRIMARY KEY(sequence_id, version))`,
  `CREATE TABLE IF NOT EXISTS followup_v3_enrollments (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, sequence_id INTEGER NOT NULL, version INTEGER NOT NULL,
    stage TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', path TEXT, anchor_at TEXT, entered_at TEXT NOT NULL, left_at TEXT, next_due_at TEXT, next_label TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '', exit_reason TEXT NOT NULL DEFAULT '', last_send_at TEXT, sends INTEGER NOT NULL DEFAULT 0, retries INTEGER NOT NULL DEFAULT 0, defer_until TEXT,
    history_json TEXT NOT NULL DEFAULT '[]', lead_name TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'stage', by_email TEXT NOT NULL DEFAULT '', ended_at TEXT, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_fv3_enrollments_client ON followup_v3_enrollments(client_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_fv3_enrollments_lead ON followup_v3_enrollments(client_id, lead_id, sequence_id)`,
  `CREATE INDEX IF NOT EXISTS idx_fv3_enrollments_seq ON followup_v3_enrollments(sequence_id, status)`,
];
const COLUMNS=[
  `ALTER TABLE followup_sends ADD COLUMN seq_id INTEGER`,
  `ALTER TABLE followup_sends ADD COLUMN seq_node TEXT`,
];
const ready=new WeakMap();
export async function fbEnsureSchema(env){
  if(!env?.DB) return false;
  if(!await fv3EnsureSchema(env)) return false;
  let p=ready.get(env.DB);
  if(!p){
    p=(async()=>{
      for(const sql of SCHEMA) await env.DB.prepare(sql).run();
      for(const sql of COLUMNS){ try{ await env.DB.prepare(sql).run(); }catch(e){ if(!/duplicate column/i.test(String(e?.message))) throw e; } }
      await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_followup_sends_seq ON followup_sends(seq_id, seq_node)`).run();
      return true;
    })().catch(()=>{ ready.delete(env.DB); return false; });
    ready.set(env.DB, p);
  }
  return p;
}
const parse=(s, d)=>{ try{ const v=JSON.parse(s||''); return v??d; }catch(e){ return d; } };
export function fbRowOut(r){
  if(!r) return null;
  const seq=fbNormalize({name:r.name, trigger:parse(r.trigger_json, {}), settings:parse(r.settings_json, {}), nodes:parse(r.nodes_json, [])});
  return {id:r.id, status:r.status, priority:r.priority, version:r.version, published_at:r.published_at, created_by:r.created_by, created_at:r.created_at, updated_at:r.updated_at, ...seq};
}
function versionOut(r){
  if(!r) return null;
  return {id:r.sequence_id, version:r.version, ...fbNormalize({name:r.name, trigger:parse(r.trigger_json, {}), settings:parse(r.settings_json, {}), nodes:parse(r.nodes_json, [])})};
}
async function seqRow(env, cid, id){ return env.DB.prepare(`SELECT * FROM followup_v3_sequences WHERE client_id=? AND id=?`).bind(cid, Number(id)).first(); }
async function seqList(env, cid){
  const {results}=await env.DB.prepare(`SELECT * FROM followup_v3_sequences WHERE client_id=? AND status!='deleted' ORDER BY priority, id`).bind(cid).all();
  return (results||[]).map(fbRowOut);
}
const histAdd=(json, items)=>{ const h=parse(json, []); return JSON.stringify([...(Array.isArray(h)?h:[]), ...items].slice(-40)); };

// Everything the sweep needs for one account: live campaigns (their published versions), and each
// lead's enrolments. → null when the account has no published or paused campaign.
export async function fbLoadSweep(env, cid){
  if(!await fbEnsureSchema(env)) return null;
  const {results:rows}=await env.DB.prepare(`SELECT * FROM followup_v3_sequences WHERE client_id=? AND status IN ('published','paused') ORDER BY priority, id`).bind(cid).all();
  const {results:actRows}=await env.DB.prepare(`SELECT * FROM followup_v3_enrollments WHERE client_id=? AND (status IN ('active','paused') OR left_at IS NULL)`).bind(cid).all();
  if(!(rows||[]).length && !(actRows||[]).some(e=>['active', 'paused'].includes(e.status))) return null;
  const live=(rows||[]).map(r=>({row:r, status:r.status, id:r.id, version:r.version, priority:r.priority, baseline_at:r.baseline_at, published_at:r.published_at}));
  const versions=new Map();
  const needed=new Set([...live.map(s=>`${s.id}:${s.version}`), ...(actRows||[]).filter(e=>['active', 'paused'].includes(e.status)).map(e=>`${e.sequence_id}:${e.version}`)]);
  for(const key of needed){
    const [sid, v]=key.split(':').map(Number);
    const vr=await env.DB.prepare(`SELECT * FROM followup_v3_sequence_versions WHERE sequence_id=? AND version=? AND client_id=?`).bind(sid, v, cid).first();
    if(vr) versions.set(key, versionOut(vr));
  }
  const statusById=new Map((rows||[]).map(r=>[r.id, r.status]));
  const byLead=new Map();
  for(const e of actRows||[]) (byLead.get(e.lead_id)||byLead.set(e.lead_id, []).get(e.lead_id)).push(e);
  // Past enrolments are only needed for "never enter twice" — loaded lazily per lead/sequence.
  return fbMarkBaseline({cid, live, versions, statusById, byLead});
}
async function everEnrolled(env, cid, leadId, seqId){
  const r=await env.DB.prepare(`SELECT id FROM followup_v3_enrollments WHERE client_id=? AND lead_id=? AND sequence_id=? AND status!='skipped' LIMIT 1`).bind(cid, Number(leadId), Number(seqId)).first();
  return !!r;
}

// One lead in the sweep. Returns null when no campaign concerns this lead (V3's own ladder decides),
// else {d} — a decision shaped like fv3Decide's — after enrolling / exiting / advancing as needed.
// Instant actions (move stage, assign, notify) run here; messages are returned as due for the send loop.
export async function fbSweepLead(env, deps, c, ctx, {lead, sends, state, cfg, now, tz, prefHour=null, hasOrder=false, hasMeeting=false, hospRecovery=false, preview=false}){
  if(ctx.board===undefined) ctx.board=fbBoard(c);
  fbTagStage(lead, ctx.board);
  const cid=ctx.cid, nowIso=iso(now), stage=leadStage(lead);
  const rows=ctx.byLead.get(Number(lead.Id))||[];
  const writes=[];
  const upd=(e, set)=>{
    if(preview) return;
    const keys=Object.keys(set);
    writes.push(env.DB.prepare(`UPDATE followup_v3_enrollments SET ${keys.map(k=>k+'=?').join(', ')}, updated_at=? WHERE id=?`).bind(...keys.map(k=>set[k]), nowIso, e.id).run());
    Object.assign(e, set);
  };
  // 1. Stage visits that ended: an enrolment (or a "was already here" marker) whose lead left its stage.
  for(const e of rows){
    if(e.left_at || sameStage(e.stage, stage)) continue;
    if(['active', 'paused'].includes(e.status)) upd(e, {left_at:nowIso, status:'exited', exit_reason:e.exit_reason||'stage_changed', reason:'stage_changed', ended_at:nowIso, next_due_at:null});
    else upd(e, {left_at:nowIso});
  }
  let enr=rows.find(e=>['active', 'paused'].includes(e.status))||null;
  // 2. Enrol: the first live campaign (by list order) whose trigger matches, if this stage visit isn't already one of its.
  if(!enr){
    for(const s of ctx.live){
      if(s.status!=='published') continue;
      const v=ctx.versions.get(`${s.id}:${s.version}`); if(!v || !fbMatches(v.trigger, lead)) continue;
      const visit=rows.find(e=>e.sequence_id===s.id && !e.left_at);
      if(visit) continue; // this stage visit already had (or skipped) this campaign
      // Leads already at the stage when the campaign went live (include_existing off) are marked, not enrolled.
      const before=!v.settings.include_existing && !s.baseline_done;
      if(v.settings.reentry==='never' && !before && await everEnrolled(env, cid, lead.Id, s.id)) continue;
      const row={client_id:cid, lead_id:Number(lead.Id), sequence_id:s.id, version:s.version, stage, status:before?'skipped':'active', path:fbFirstId(v.nodes), anchor_at:nowIso, entered_at:nowIso,
        reason:before?'already_in_stage':'enrolled', lead_name:str(lead.Name, 120), source:'stage', updated_at:nowIso, history_json:JSON.stringify([{at:nowIso, what:before?'Already at the stage when the campaign went live — not enrolled':`Entered "${stage}" — campaign started (v${s.version})`}])};
      if(!preview){
        const r=await env.DB.prepare(`INSERT INTO followup_v3_enrollments (client_id, lead_id, sequence_id, version, stage, status, path, anchor_at, entered_at, reason, lead_name, source, updated_at, history_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(row.client_id, row.lead_id, row.sequence_id, row.version, row.stage, row.status, row.path, row.anchor_at, row.entered_at, row.reason, row.lead_name, row.source, row.updated_at, row.history_json).run();
        row.id=r?.meta?.last_row_id??null;
      }
      rows.push(row); ctx.byLead.set(Number(lead.Id), rows);
      if(before){ if(!ctx.newlyBaselined) ctx.newlyBaselined=new Set(); ctx.newlyBaselined.add(s.id); continue; }
      enr=row; break;
    }
  }
  // 3. No running campaign: a finished one at this stage keeps V3's ladder away ("after it finishes: stop").
  if(!enr){
    const done=rows.find(e=>!e.left_at && ['completed', 'exited'].includes(e.status) && sameStage(e.stage, stage));
    await Promise.all(writes);
    if(!done) return null;
    const v=ctx.versions.get(`${done.sequence_id}:${done.version}`)||(await loadVersion(env, cid, done.sequence_id, done.version, ctx));
    if(!v || v.settings.after_finish==='v3') return null;
    return {d:{status:'completed', reason:'custom_done', text:`"${v.name}" finished for this stage — no more automatic messages until the lead moves on.`, next:null, campaign:{id:done.sequence_id, name:v.name}}};
  }
  const v=ctx.versions.get(`${enr.sequence_id}:${enr.version}`)||(await loadVersion(env, cid, enr.sequence_id, enr.version, ctx));
  if(!v){ upd(enr, {status:'exited', exit_reason:'campaign_missing', ended_at:nowIso, next_due_at:null}); await Promise.all(writes); return null; }
  const seqStatus=ctx.statusById.get(enr.sequence_id);
  const camp={id:v.id, name:v.name};
  if(seqStatus==='archived' || seqStatus==='deleted' || !seqStatus){
    upd(enr, {status:'exited', exit_reason:'campaign_archived', reason:'campaign_archived', ended_at:nowIso, next_due_at:null});
    await Promise.all(writes); return null;
  }
  // 4. V3's guards.
  const g=fbGate({lead, cfg, state, hasOrder, hasMeeting, hospRecovery});
  if(g){
    if(g.end) upd(enr, {status:'exited', exit_reason:g.reason, reason:g.reason, ended_at:nowIso, next_due_at:null, history_json:histAdd(enr.history_json, [{at:nowIso, what:g.text}])});
    else if(enr.reason!==g.reason) upd(enr, {reason:g.reason});
    await Promise.all(writes);
    return {d:{status:g.status, reason:g.reason, text:g.text, next:null, campaign:camp}};
  }
  if(seqStatus==='paused' || enr.status==='paused'){
    if(enr.reason!=='campaign_paused') upd(enr, {reason:'campaign_paused'});
    await Promise.all(writes);
    return {d:{status:'paused', reason:'campaign_paused', text:enr.status==='paused'?`"${v.name}" is paused for this lead.`:`"${v.name}" is paused.`, next:null, campaign:camp}};
  }
  // 5. Step through the campaign.
  const step=fbStep({seq:v, enr, lead, sends, cfg, now, tz, prefHour});
  const set={};
  if(step.changed){ set.path=step.cursor.path||''; set.anchor_at=step.cursor.anchor_at; }
  if(step.history.length) set.history_json=histAdd(enr.history_json, step.history);
  if(step.cursor.done){
    Object.assign(set, {status:step.cursor.exit==='finished'||step.cursor.exit==='step_removed'?'completed':'exited', exit_reason:step.cursor.exit, ended_at:nowIso, next_due_at:null, next_label:''});
    set.history_json=histAdd(set.history_json||enr.history_json, [{at:nowIso, what:step.decision.text}]);
  } else {
    set.next_due_at=step.decision.next?.due_at||null; set.next_label=step.decision.next?.label||'';
  }
  set.reason=step.decision.reason;
  const diff=Object.fromEntries(Object.entries(set).filter(([k, val])=>enr[k]!==val));
  if(Object.keys(diff).length) upd(enr, diff);
  let d=step.decision;
  // 6. Instant actions run now (not in preview), then the lead's next step is worked out on the next sweep.
  if(step.action && !preview){
    const res=await fbRunAction(env, deps, c, lead, enr, v, step.action, now).catch(e=>({error:String(e?.message||e)}));
    const what=res.error?`${fbNodeLabel(step.action)} failed: ${res.error}`:res.text;
    const after={history_json:histAdd(enr.history_json, [{node:step.action.id, at:iso(now), what}])};
    if(step.action.type==='move_stage' && !res.error) Object.assign(after, {status:'completed', exit_reason:'moved_stage', reason:'moved_stage', ended_at:iso(now), next_due_at:null, path:'', left_at:iso(now)});
    else Object.assign(after, {path:fbNextAfter(v.nodes, step.action.id)||'', anchor_at:iso(now)});
    upd(enr, after);
    d={...d, status:'scheduled', reason:'custom_action_done', text:what};
  }
  await Promise.all(writes);
  return {d, enr, seq:v};
}
async function loadVersion(env, cid, sid, version, ctx){
  const vr=await env.DB.prepare(`SELECT * FROM followup_v3_sequence_versions WHERE sequence_id=? AND version=? AND client_id=?`).bind(Number(sid), Number(version), cid).first().catch(()=>null);
  const v=versionOut(vr);
  if(v && ctx) ctx.versions.set(`${sid}:${version}`, v);
  return v;
}
// Leads already at a stage when a campaign (include_existing off) went live are marked in the first
// sweep after publishing; this records that the marking is done, so later arrivals are enrolled.
export async function fbFinishSweep(env, ctx, {complete=true}={}){
  if(!ctx || !complete) return;
  const now=new Date().toISOString();
  for(const s of ctx.live) if(s.status==='published' && !s.baseline_done)
    await env.DB.prepare(`UPDATE followup_v3_sequences SET baseline_at=? WHERE id=? AND baseline_at IS NULL`).bind(now, s.id).run().catch(()=>null);
}
// Is the first full sweep after publishing still to come? (set on the ctx entries)
export function fbMarkBaseline(ctx){
  for(const s of ctx?.live||[]) s.baseline_done=!!s.baseline_at;
  return ctx;
}

// Move stage / assign / notify.
export async function fbRunAction(env, deps, c, lead, enr, seq, node, now=Date.now()){
  const cid=Number(c.Id);
  if(node.type==='move_stage'){
    if(!deps.setLeadStage) throw new Error('Stage update not available');
    await deps.setLeadStage(env, c, lead, node.stage);
    return {text:`Moved to "${node.stage}" — campaign finished.`};
  }
  if(node.type==='assign'){
    if(!deps.ncFetch || !deps.leadsTable) throw new Error('Lead update not available');
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:{Id:Number(lead.Id), Owner:node.email}});
    if(!r.ok) throw new Error('assign failed: HTTP '+r.status);
    await deps.onLeadUpdated?.(env, cid, lead.Id, ['Owner']).catch(()=>null);
    return {text:`Assigned to ${node.email}.`};
  }
  if(node.type==='notify'){
    const to=node.email||String(c.authentik_email||c.email||'').trim().toLowerCase();
    if(!to) throw new Error('No e-mail address to notify');
    if(!deps.sendEmail) throw new Error('E-mail not available');
    const fill=s=>String(s||'').replace(/\{name\}/gi, lead.Name||'the lead').replace(/\{phone\}/gi, lead.Phone||'').replace(/\{stage\}/gi, leadStage(lead));
    const esc=s=>String(s??'').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    await deps.sendEmail(env, to, `${seq.name}: ${lead.Name||'a lead'} needs you`,
      `<p>${esc(fill(node.message))}</p><p style="color:#666;font-size:13px">Lead: <b>${esc(lead.Name||'')}</b> ${esc(lead.Phone||'')} · Stage: ${esc(leadStage(lead))}<br>Campaign: ${esc(seq.name)}</p>`);
    return {text:`Team notified (${to}).`};
  }
  return {text:''};
}

// ── Sending (called from fv3ProcessClient's send loop for d.next.kind==='custom') ────────────────
// Re-reads the enrolment, re-checks that the same step is still due, claims the job, sends through
// V3's sender and moves the lead to its next step. → {sent, failed, clientBroken}
export async function fbSendDue(env, deps, c, settings, {lead, d, state, sends, now=Date.now(), tz, prefHour=null, hasOrder=false, hasMeeting=false}){
  const cid=Number(c.Id);
  fbTagStage(lead, fbBoard(c));
  const enrId=d.enrollment_id;
  const e=await env.DB.prepare(`SELECT * FROM followup_v3_enrollments WHERE id=? AND client_id=?`).bind(Number(enrId), cid).first();
  if(!e || e.status!=='active') return {};
  const vr=await env.DB.prepare(`SELECT * FROM followup_v3_sequence_versions WHERE sequence_id=? AND version=? AND client_id=?`).bind(e.sequence_id, e.version, cid).first();
  const seq=versionOut(vr); if(!seq) return {};
  const sRow=await env.DB.prepare(`SELECT status FROM followup_v3_sequences WHERE id=?`).bind(e.sequence_id).first();
  if(sRow?.status!=='published') return {};
  if(!sameStage(e.stage, leadStage(lead))) return {};
  const cfg=settings.cfg;
  if(fbGate({lead, cfg, state, hasOrder, hasMeeting})) return {};
  const fresh=fbStep({seq, enr:e, lead, sends, cfg, now:Date.now(), tz, prefHour});
  const nx=fresh.decision.next;
  if(fresh.decision.status!=='due' || !nx || nx.node_id!==d.next.node_id || fresh.cursor.done) return {};
  const node=fbLocate(seq.nodes, nx.node_id)?.node; if(!node) return {};
  const creds=deps.metaCreds?.(c, lead)||null;
  const industry=c.industry||settings.industry;
  const opts={selectedVariant:'A', v3:true, kind:'custom', leadName:str(lead.Name, 120), creds};
  let stepCfg;
  if(nx.type==='template'){
    stepCfg={step:FB_CUSTOM_STEP, type:'template', template_name:nx.template.name, template_language:nx.template.language||'en', template_category:'MARKETING', template_body_vars:0};
  } else {
    stepCfg={step:FB_CUSTOM_STEP, type:'session', message:node.message||'', ai_mode:node.ai?1:0};
    opts.fill={product:String(lead.InterestedProduct||'').trim()||fv3InterestFallback(industry), business:c.client_name||'us'};
    if(cfg.placeholder_guard || cfg.wording_guard){
      opts.guard=txt=>fv3GuardText(txt, {cfg, industry, realMsgCount:null});
    }
  }
  const cycle=`seq:${e.id}:${node.id}`;
  let claimed=false;
  try{
    if(stepCfg.type==='template'){
      const verified=await fv3VerifyTemplate(env, deps, c, creds, {name:stepCfg.template_name, language:stepCfg.template_language, inboxId:lead.InboxId||''});
      // Still with WhatsApp for review (e.g. written in the builder a moment ago): wait at this step.
      if(FV3_PENDING_STATUSES.has(verified.status) && verified.status!=='NOT_FOUND'){ const err=new Error(`Template "${stepCfg.template_name}" is waiting for WhatsApp approval`); err.pendingApproval=true; err.definiteFailure=true; throw err; }
      if(verified.status!=='APPROVED'){ const err=new Error(`Template "${stepCfg.template_name}" is ${verified.status==='NOT_FOUND'?'not found for this language':String(verified.status).toLowerCase()}`); err.notApproved=true; err.definiteFailure=true; throw err; }
      const n=Number(verified.vars)||0;
      const keys=Array.isArray(nx.template.params) && nx.template.params.length===n ? nx.template.params : Array.from({length:n}, (_, i)=>['name', 'business', 'interest'][i]||'name');
      stepCfg.template_body_vars=n;
      opts.templateParams=fv3TemplateParams(keys, lead, c, industry);
    }
    const claim=await env.DB.prepare(`INSERT INTO followup_v3_jobs (client_id,lead_id,cycle,step,status,updated_at) VALUES (?,?,?,?,'sending',?) ON CONFLICT(client_id,lead_id,cycle,step) DO UPDATE SET status='sending',updated_at=excluded.updated_at WHERE followup_v3_jobs.status='retry'`)
      .bind(cid, Number(lead.Id), cycle, FB_CUSTOM_STEP, iso(Date.now())).run();
    if(!claim?.meta?.changes) return {};
    claimed=true;
    const res=await deps.sendStep(env, c, lead, FB_CUSTOM_STEP, stepCfg, opts);
    const at=iso(Date.now());
    await env.DB.prepare(`UPDATE followup_v3_jobs SET status='accepted',updated_at=? WHERE client_id=? AND lead_id=? AND cycle=? AND step=?`).bind(at, cid, Number(lead.Id), cycle, FB_CUSTOM_STEP).run();
    if(res?.sendId) await env.DB.prepare(`UPDATE followup_sends SET seq_id=?, seq_node=? WHERE id=?`).bind(e.sequence_id, node.id, res.sendId).run().catch(()=>null);
    const what=`${nx.label}${nx.fallback?' (fallback template — 24h window had closed)':''} sent`;
    await env.DB.prepare(`UPDATE followup_v3_enrollments SET path=?, anchor_at=?, last_send_at=?, sends=sends+1, retries=0, defer_until=NULL, next_due_at=NULL, next_label='', reason='sent', history_json=?, updated_at=? WHERE id=?`)
      .bind(fbNextAfter(seq.nodes, node.id)||'', at, at, histAdd(e.history_json, [{node:node.id, at, what}]), at, e.id).run();
    return {sent:true};
  }catch(err){
    if(err?.pendingApproval){
      // Checked again in 2 hours; after a week of waiting the step is passed over.
      const waited=(Number(e.retries)||0)+1, at=iso(Date.now());
      const set=waited>=FB_PENDING_MAX_CHECKS
        ? {path:fbNextAfter(seq.nodes, node.id)||'', anchor_at:at, retries:0, defer_until:null, next_label:'', reason:'step_failed', history_json:histAdd(e.history_json, [{node:node.id, at, what:`${nx.label} not sent — WhatsApp had not approved "${stepCfg.template_name}" after 7 days — skipped`}])}
        : {retries:waited, defer_until:iso(Date.now()+2*H), next_label:`Waiting for WhatsApp to approve ${stepCfg.template_name}`, reason:'template_pending'};
      const keys=Object.keys(set);
      await env.DB.prepare(`UPDATE followup_v3_enrollments SET ${keys.map(k=>k+'=?').join(', ')}, updated_at=? WHERE id=?`).bind(...keys.map(k=>set[k]), at, e.id).run().catch(()=>null);
      return {deferred:true};
    }
    const code=Number(err?.code)||Number(String(err?.message||'').match(/\b(1\d{5}|190|100)\b/)?.[0])||null;
    await env.DB.prepare(`INSERT INTO followup_send_failures (client_id, lead_id, step, error_message, error_code, source, failed_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(cid, Number(lead.Id), FB_CUSTOM_STEP, str(`[${seq.name}] ${err?.message||err}`, 500), code, 'v3', iso(Date.now())).run().catch(()=>null);
    if(claimed) await env.DB.prepare(`UPDATE followup_v3_jobs SET status=?,updated_at=? WHERE client_id=? AND lead_id=? AND cycle=? AND step=?`)
      .bind(err?.definiteFailure?'retry':'uncertain', iso(Date.now()), cid, Number(lead.Id), cycle, FB_CUSTOM_STEP).run();
    const act=err?.notApproved?{kind:'skip'}:fv3ErrorAction(code, err?.message);
    const retries=(Number(e.retries)||0)+1;
    const at=iso(Date.now());
    const hint=fv3FailureHint(code, err?.message).hint;
    let set;
    if(act.kind==='skip' || (act.kind==='retry' && retries>=3))
      set={path:fbNextAfter(seq.nodes, node.id)||'', anchor_at:at, retries:0, defer_until:null, reason:'step_failed', history_json:histAdd(e.history_json, [{node:node.id, at, what:`${nx.label} not sent (${str(err?.message||hint, 160)}) — skipped`}])};
    else if(act.kind==='stop_marketing') set={retries:0, defer_until:iso(Date.now()+30*D), reason:'marketing_off', history_json:histAdd(e.history_json, [{node:node.id, at, what:'Customer turned off marketing messages — waiting 30 days'}])};
    else set={retries, defer_until:iso(Date.now()+(act.kind==='defer'||act.kind==='client_error'?act.hours*H:15*60000*Math.pow(2, retries))), reason:'retrying'};
    const keys=Object.keys(set);
    await env.DB.prepare(`UPDATE followup_v3_enrollments SET ${keys.map(k=>k+'=?').join(', ')}, updated_at=? WHERE id=?`).bind(...keys.map(k=>set[k]), at, e.id).run().catch(()=>null);
    return {failed:true, clientBroken:act.kind==='client_error'};
  }
}

// ── Stats ─────────────────────────────────────────────────────────────────────────────────────────
export function fbBuildStats(sendRows, enrRows){
  const nodes={};
  for(const s of sendRows||[]){
    const k=s.seq_node||'?';
    const x=nodes[k]||(nodes[k]={node:k, sent:0, read:0, replied:0, converted:0, revenue:0, opted_out:0, failed:0});
    x.sent++; if(s.read_at) x.read++; if(s.replied_at) x.replied++; if(s.converted_at){ x.converted++; x.revenue+=Number(s.revenue)||0; } if(s.opted_out_at) x.opted_out++;
  }
  const pct=(a, b)=>b?Math.round(a*1000/b)/10:0;
  Object.values(nodes).forEach(x=>{ x.read_rate=pct(x.read, x.sent); x.reply_rate=pct(x.replied, x.sent); x.revenue=Math.round(x.revenue*100)/100; });
  const enr={total:0, active:0, paused:0, completed:0, exited:0, moved_stage:0, replied:0, by_exit:{}, at_node:{}};
  for(const e of enrRows||[]){
    if(e.status==='skipped') continue;
    enr.total++;
    if(enr[e.status]!==undefined) enr[e.status]++;
    if(e.exit_reason){ enr.by_exit[e.exit_reason]=(enr.by_exit[e.exit_reason]||0)+1; }
    if(e.exit_reason==='moved_stage') enr.moved_stage++;
    if(e.exit_reason==='replied') enr.replied++;
    if(['active', 'paused'].includes(e.status) && e.path) enr.at_node[e.path]=(enr.at_node[e.path]||0)+1;
  }
  const sent=Object.values(nodes).reduce((a, x)=>a+x.sent, 0), replied=Object.values(nodes).reduce((a, x)=>a+x.replied, 0);
  return {nodes, enrollments:enr, totals:{sent, replied, reply_rate:pct(replied, sent), converted:Object.values(nodes).reduce((a, x)=>a+x.converted, 0)}};
}

// ── Routes: /followups/v3/builder/* (fv3HandleRoute hands these over) ────────────────────────────
const EXIT_TEXT={finished:'Finished every step', replied:'Customer replied', stage_changed:'Lead changed stage', moved_stage:'Moved to the next stage', opted_out:'Opted out',
  won:'Won', ordered:'Placed an order', booked:'Booked', exit_stage:'Reached an exit stage', closed:'Closed / lost', not_interested:'Not interested', manual_stop:'Stopped by your team',
  removed:'Removed by your team', campaign_archived:'Campaign archived', step_removed:'Step removed in a new version', campaign_missing:'Campaign deleted'};
export const FB_EXIT_TEXT=EXIT_TEXT;
function enrOut(e){
  return {id:e.id, lead_id:e.lead_id, lead_name:e.lead_name, sequence_id:e.sequence_id, version:e.version, stage:e.stage, status:e.status, node:e.path||'', next_due_at:e.next_due_at, next_label:e.next_label,
    reason:e.reason, exit_reason:e.exit_reason, exit_text:EXIT_TEXT[e.exit_reason]||e.exit_reason||'', entered_at:e.entered_at, ended_at:e.ended_at, last_send_at:e.last_send_at, sends:e.sends,
    source:e.source, by:e.by_email, defer_until:e.defer_until, history:parse(e.history_json, [])};
}
const FB_PENDING_MAX_CHECKS=84; // 2-hourly checks: 7 days
// Templates written in Leadvyne (My templates / the builder) that WhatsApp is still reviewing or turned down.
async function ownPendingTemplates(env, c){
  const {results}=await env.DB.prepare(`SELECT * FROM followup_v3_templates WHERE client_id=?`).bind(Number(c.Id)).all().catch(()=>({results:[]}));
  return (results||[]).filter(t=>/^custom_/.test(String(t.kind||'')) && t.status!=='APPROVED' && t.status!=='ERROR')
    .map(t=>({name:t.name, language:t.language, params:parse(t.params, []), body:t.body||'', label:t.label||'', ours:true, status:FV3_PENDING_STATUSES.has(t.status)?'PENDING':t.status, error:t.error||''}));
}
async function approvedTemplates(env, deps, c){
  const {results}=await env.DB.prepare(`SELECT name, language, params, body, label, status, kind FROM followup_v3_templates WHERE client_id=?`).bind(Number(c.Id)).all().catch(()=>({results:[]}));
  const out=(results||[]).filter(t=>t.status==='APPROVED').map(t=>({name:t.name, language:t.language, params:parse(t.params, []), body:t.body||'', label:t.label||'', ours:true}));
  // Every approved template on the WhatsApp account, not only the ones written in Follow-up V3.
  const creds=deps.metaCreds?.(c, null);
  if(creds?.waba_id && creds?.wa_token){
    try{
      const r=await fetch(`https://graph.facebook.com/v21.0/${creds.waba_id}/message_templates?fields=name,status,language,components,category&limit=200`, {headers:{Authorization:`Bearer ${creds.wa_token}`}});
      const data=await r.json().catch(()=>({}));
      // Meta refused the stored business account ID → the inbox's synced list (the Templates page's).
      const rows=r.ok?data?.data||[]:(await deps.inboxTemplates?.(c).catch(()=>null))||[];
      for(const t of rows){
        if(String(t.status).toUpperCase()!=='APPROVED' || out.some(x=>x.name===t.name && x.language===t.language)) continue;
        const body=String((t.components||[]).find(x=>String(x?.type||'').toUpperCase()==='BODY')?.text||'');
        const vars=Math.max(0, ...[...body.matchAll(/\{\{(\d+)\}\}/g)].map(m=>Number(m[1])));
        out.push({name:t.name, language:t.language, params:null, vars, body:body.slice(0, 1024), category:t.category||'', ours:false});
      }
    }catch(e){ /* the V3 list alone */ }
  }
  return out.sort((a, b)=>a.name.localeCompare(b.name));
}
// Owner (authentik_email) and team (team_emails) — the people an "Assign" or "Notify" step can name.
export function fbTeamEmails(c){
  const out=new Set();
  for(const e of [c?.authentik_email, ...String(c?.team_emails||'').split(',')]){ const v=String(e||'').trim().toLowerCase(); if(/^[^@\s]+@[^@\s]+$/.test(v)) out.add(v); }
  return [...out];
}
const teamEmails=fbTeamEmails;
async function nodeStats(env, cid, seqId){
  const {results:sendRows}=await env.DB.prepare(`SELECT seq_node, read_at, replied_at, converted_at, revenue, opted_out_at FROM followup_sends WHERE client_id=? AND seq_id=?`).bind(cid, Number(seqId)).all().catch(()=>({results:[]}));
  const {results:enrRows}=await env.DB.prepare(`SELECT status, exit_reason, path FROM followup_v3_enrollments WHERE client_id=? AND sequence_id=?`).bind(cid, Number(seqId)).all().catch(()=>({results:[]}));
  return fbBuildStats(sendRows, enrRows);
}

async function readLeads(env, deps, cid, ids){
  const out=[];
  for(const id of ids){
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${Number(id)}`).catch(()=>null);
    if(!r?.ok) continue;
    const l=await r.json().catch(()=>null);
    if(l && String(l.ClientId)===String(cid)) out.push(l);
  }
  return out;
}
// "Add by phone number": the last 10 digits, matched against the account's leads.
async function leadsByPhones(env, deps, cid, phones){
  const out=[], seen=new Set();
  for(const raw of phones){
    const d=String(raw||'').replace(/\D/g, '').slice(-10);
    if(d.length<6) continue;
    const where=`(ClientId,eq,${cid})~and(Phone,like,%${d})`;
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(where)}&limit=5`).catch(()=>null);
    if(!r?.ok) continue;
    for(const l of (await r.json().catch(()=>({})))?.list||[]) if(!seen.has(l.Id) && String(l.ClientId)===String(cid)){ seen.add(l.Id); out.push(l); break; }
  }
  return out;
}
async function leadsAtStage(env, deps, cid, trigger, limit=2000, board=null){
  // Travel: the board status is worked out per lead (no status = New inquiry, Won/Lost map to a
  // won/lost status), so every lead is read and tagged; anyone else filters on Stage.
  const where=board?`(ClientId,eq,${cid})`:`(ClientId,eq,${cid})~and(Stage,eq,${String(trigger.stage).replace(/[(),~]/g, '')})`;
  const out=[];
  for(let page=1; page<=Math.ceil(limit/200); page++){
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(where)}&limit=200&offset=${(page-1)*200}`).catch(()=>null);
    if(!r?.ok) break;
    const list=(await r.json().catch(()=>({})))?.list||[];
    out.push(...list.map(l=>fbTagStage(l, board)).filter(l=>fbMatches(trigger, l)));
    if(list.length<200) break;
  }
  return out;
}

export async function fbRoute(env, deps, c, path, method, body, {email='', url=null}={}){
  if(!await fbEnsureSchema(env)) return {error:'Storage unavailable', status:503};
  const cid=Number(c.Id), now=iso(Date.now());
  const q=k=>url?.searchParams?.get(k)||'';
  const opts={proposals:!!(await Promise.resolve(deps.proposalsOn?.(c)).catch(()=>false)), meetings:!!(await Promise.resolve(deps.meetingsOn?.(c, env)).catch(()=>false))};
  const board=fbBoard(c);
  const stagesList=()=>board?board.list.filter(x=>!x.hidden).map(x=>({id:x.key, label:`${x.icon} ${x.label}`, outcome:x.outcome}))
    :[{id:'new', label:'New'}, ...fv3PipelineStages(c, opts).filter(s=>s.id!=='new')];
  const own=async id=>{ const r=await seqRow(env, cid, id); return r && r.status!=='deleted' ? r : null; };

  if(path==='/builder' && method==='GET'){
    const seqs=await seqList(env, cid);
    const {results:counts}=await env.DB.prepare(`SELECT sequence_id, status, COUNT(*) n FROM followup_v3_enrollments WHERE client_id=? GROUP BY sequence_id, status`).bind(cid).all().catch(()=>({results:[]}));
    const {results:sentRows}=await env.DB.prepare(`SELECT seq_id, COUNT(*) sent, SUM(CASE WHEN replied_at IS NOT NULL THEN 1 ELSE 0 END) replied FROM followup_sends WHERE client_id=? AND seq_id IS NOT NULL GROUP BY seq_id`).bind(cid).all().catch(()=>({results:[]}));
    const v3=await env.DB.prepare(`SELECT enabled FROM followup_v3_settings WHERE client_id=?`).bind(cid).first().catch(()=>null);
    let fields=FB_FILTER_FIELDS;
    try{ const cols=await deps.leadColumns?.(env); if(Array.isArray(cols)&&cols.length){ const have=new Set(cols); fields=[...new Set([...FB_FILTER_FIELDS.filter(f=>have.has(f)), ...cols.filter(f=>/^[A-Z]/.test(f) && !/^(Id|ClientId|Follow up \d|CreatedAt|UpdatedAt|nc_)/.test(f))])].slice(0, 60); } }catch(e){}
    return {v3_enabled:!!v3?.enabled, stages:stagesList(), stage_source:board?'status_board':'pipeline', fields, team:teamEmails(c), limits:{nodes:FB_MAX_NODES, sequences:FB_MAX_SEQUENCES},
      overlaps:fbOverlaps(seqs),
      sequences:seqs.map(s=>{
        const n=st=>(counts||[]).filter(r=>r.sequence_id===s.id && r.status===st).reduce((a, r)=>a+r.n, 0);
        const sr=(sentRows||[]).find(r=>r.seq_id===s.id)||{};
        return {...s, counts:{active:n('active'), paused:n('paused'), completed:n('completed'), exited:n('exited')}, sent:sr.sent||0, replied:sr.replied||0,
          timeline:fbTimeline(s.nodes), messages:fbAllNodes(s.nodes).filter(x=>FB_MESSAGE_TYPES.has(x.type)).length};
      })};
  }
  if(path==='/builder/templates' && method==='GET'){
    const ok=(await approvedTemplates(env, deps, c)).map(t=>({...t, status:'APPROVED'}));
    const waiting=(await ownPendingTemplates(env, c)).filter(t=>!ok.some(x=>x.name===t.name));
    return {templates:[...ok, ...waiting]};
  }
  if(path==='/builder/seq' && method==='GET'){
    const r=await own(q('id')); if(!r) return {error:'Campaign not found', status:404};
    const {results:vs}=await env.DB.prepare(`SELECT version, published_at, published_by FROM followup_v3_sequence_versions WHERE sequence_id=? ORDER BY version DESC LIMIT 20`).bind(r.id).all();
    const seq=fbRowOut(r);
    return {sequence:seq, versions:vs||[], stats:await nodeStats(env, cid, r.id), timeline:fbTimeline(seq.nodes),
      check:fbValidate(seq, {stages:stagesList(), team:teamEmails(c)})};
  }
  if(path==='/builder/save' && method==='POST'){
    const seq=fbNormalize(body);
    let id=Number(body?.id)||0;
    if(id){
      const r=await own(id); if(!r) return {error:'Campaign not found', status:404};
      await env.DB.prepare(`UPDATE followup_v3_sequences SET name=?, trigger_json=?, settings_json=?, nodes_json=?, updated_at=? WHERE id=?`)
        .bind(seq.name, JSON.stringify(seq.trigger), JSON.stringify(seq.settings), JSON.stringify(seq.nodes), now, id).run();
    } else {
      const n=(await env.DB.prepare(`SELECT COUNT(*) n FROM followup_v3_sequences WHERE client_id=? AND status NOT IN ('archived','deleted')`).bind(cid).first())?.n||0;
      if(n>=FB_MAX_SEQUENCES) return {error:`You can have up to ${FB_MAX_SEQUENCES} campaigns — archive one first.`, status:400};
      const pr=(await env.DB.prepare(`SELECT MAX(priority) p FROM followup_v3_sequences WHERE client_id=?`).bind(cid).first())?.p;
      const r=await env.DB.prepare(`INSERT INTO followup_v3_sequences (client_id, name, status, priority, trigger_json, settings_json, nodes_json, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .bind(cid, seq.name, 'draft', (Number(pr)||0)+10, JSON.stringify(seq.trigger), JSON.stringify(seq.settings), JSON.stringify(seq.nodes), str(email, 120), now, now).run();
      id=r?.meta?.last_row_id;
    }
    const saved=fbRowOut(await seqRow(env, cid, id));
    return {ok:true, sequence:saved, timeline:fbTimeline(saved.nodes), check:fbValidate(saved, {stages:stagesList(), team:teamEmails(c)})};
  }
  if(path==='/builder/publish' && method==='POST'){
    const r=await own(body?.id); if(!r) return {error:'Campaign not found', status:404};
    const seq=fbRowOut(r);
    const approved=(await approvedTemplates(env, deps, c)).map(t=>t.name);
    const pending=(await ownPendingTemplates(env, c)).filter(t=>t.status==='PENDING').map(t=>t.name);
    const check=fbValidate(seq, {approved, pending, stages:stagesList(), team:teamEmails(c)});
    if(check.errors.length) return {error:'Fix these first: '+check.errors.join(' '), check, status:400};
    const version=(Number(r.version)||0)+1;
    await env.DB.prepare(`INSERT INTO followup_v3_sequence_versions (sequence_id, version, client_id, name, trigger_json, settings_json, nodes_json, published_by, published_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(r.id, version, cid, seq.name, JSON.stringify(seq.trigger), JSON.stringify(seq.settings), JSON.stringify(seq.nodes), str(email, 120), now).run();
    // The first version marks who is already at the stage (include_existing off); later versions keep that.
    await env.DB.prepare(`UPDATE followup_v3_sequences SET status='published', version=?, published_at=?, baseline_at=CASE WHEN ?=1 THEN NULL ELSE baseline_at END, updated_at=? WHERE id=?`)
      .bind(version, now, version===1?1:0, now, r.id).run();
    let moved=0;
    if(body?.migrate && version>1){
      const {results:act}=await env.DB.prepare(`SELECT id, path FROM followup_v3_enrollments WHERE sequence_id=? AND status IN ('active','paused')`).bind(r.id).all();
      for(const e of act||[]){
        const keep=e.path && fbLocate(seq.nodes, e.path);
        const h=await env.DB.prepare(`SELECT history_json FROM followup_v3_enrollments WHERE id=?`).bind(e.id).first();
        await env.DB.prepare(`UPDATE followup_v3_enrollments SET version=?, path=?, history_json=?, updated_at=? WHERE id=?`)
          .bind(version, keep?e.path:'', histAdd(h?.history_json, [{at:now, what:keep?`Moved to version ${version}`:`Moved to version ${version} — its step was removed, so the campaign finishes`}]), now, e.id).run();
        moved++;
      }
    }
    await deps.schedule?.(env, cid).catch(()=>null);
    return {ok:true, version, moved, check};
  }
  if(path==='/builder/status' && method==='POST'){
    const r=await own(body?.id); if(!r) return {error:'Campaign not found', status:404};
    const st=String(body?.status||'');
    if(!['published', 'paused', 'archived', 'draft'].includes(st)) return {error:'Unknown status', status:400};
    if(st==='published' && !r.version) return {error:'Publish the campaign first.', status:400};
    if(st==='draft' && r.version) return {error:'A published campaign can be paused or archived, not turned back into a draft.', status:400};
    await env.DB.prepare(`UPDATE followup_v3_sequences SET status=?, updated_at=? WHERE id=?`).bind(st, now, r.id).run();
    if(st==='archived') await env.DB.prepare(`UPDATE followup_v3_enrollments SET status='exited', exit_reason='campaign_archived', reason='campaign_archived', ended_at=?, next_due_at=NULL, updated_at=? WHERE sequence_id=? AND status IN ('active','paused')`).bind(now, now, r.id).run();
    await deps.schedule?.(env, cid).catch(()=>null);
    return {ok:true, status:st};
  }
  if(path==='/builder/order' && method==='POST'){
    const ids=(Array.isArray(body?.ids)?body.ids:[]).map(Number).filter(Boolean).slice(0, 200);
    for(let i=0; i<ids.length; i++) await env.DB.prepare(`UPDATE followup_v3_sequences SET priority=? WHERE id=? AND client_id=?`).bind((i+1)*10, ids[i], cid).run();
    return {ok:true};
  }
  if(path==='/builder/duplicate' && method==='POST'){
    const r=await own(body?.id); if(!r) return {error:'Campaign not found', status:404};
    const seq=fbRowOut(r);
    const name=str(body?.name, 80)||`${seq.name} (copy)`;
    const trigger={...seq.trigger, ...(body?.stage?{stage:str(body.stage, 60)}:{})};
    return fbRoute(env, deps, c, '/builder/save', 'POST', {name, trigger, settings:seq.settings, nodes:seq.nodes}, {email, url});
  }
  if(path==='/builder/delete' && method==='POST'){
    const r=await own(body?.id); if(!r) return {error:'Campaign not found', status:404};
    const act=(await env.DB.prepare(`SELECT COUNT(*) n FROM followup_v3_enrollments WHERE sequence_id=? AND status IN ('active','paused')`).bind(r.id).first())?.n||0;
    if(act) return {error:`${act} lead${act===1?' is':'s are'} in this campaign — archive it instead (that stops it for them).`, status:400};
    await env.DB.prepare(`UPDATE followup_v3_sequences SET status='deleted', updated_at=? WHERE id=?`).bind(now, r.id).run();
    return {ok:true};
  }
  if(path==='/builder/export' && method==='GET'){
    const r=await own(q('id')); if(!r) return {error:'Campaign not found', status:404};
    const s=fbRowOut(r);
    return {format:'leadvyne-campaign', v:1, exported_at:now, campaign:{name:s.name, trigger:s.trigger, settings:s.settings, nodes:s.nodes}};
  }
  if(path==='/builder/import' && method==='POST'){
    const src=body?.campaign||body?.json?.campaign||body?.json||{};
    if(!Array.isArray(src.nodes)) return {error:'That file is not a campaign export.', status:400};
    return fbRoute(env, deps, c, '/builder/save', 'POST', {name:src.name, trigger:src.trigger, settings:src.settings, nodes:src.nodes}, {email, url});
  }
  if(path==='/builder/preview' && method==='GET'){
    const r=await own(q('id')); if(!r) return {error:'Campaign not found', status:404};
    const s=fbRowOut(r);
    if(!s.trigger.stage) return {matching:0, sample:[]};
    const leads=await leadsAtStage(env, deps, cid, s.trigger, 1000, board);
    return {matching:leads.length, sample:leads.slice(0, 10).map(l=>({id:l.Id, name:l.Name, phone:l.Phone})), include_existing:s.settings.include_existing};
  }
  if(path==='/builder/enrollments' && method==='GET'){
    const st=q('status'), sid=Number(q('id'))||0, leadId=Number(q('lead_id'))||0;
    const where=['client_id=?'], args=[cid];
    if(sid){ where.push('sequence_id=?'); args.push(sid); }
    if(leadId){ where.push('lead_id=?'); args.push(leadId); }
    if(st && st!=='all'){ where.push('status=?'); args.push(st); } else where.push(`status!='skipped'`);
    const {results}=await env.DB.prepare(`SELECT * FROM followup_v3_enrollments WHERE ${where.join(' AND ')} ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, COALESCE(next_due_at, updated_at) LIMIT 500`).bind(...args).all();
    return {list:(results||[]).map(enrOut)};
  }
  if(path==='/builder/enroll' && method==='POST'){
    const r=await own(body?.id); if(!r) return {error:'Campaign not found', status:404};
    if(r.status!=='published') return {error:'Publish the campaign before adding leads.', status:400};
    const v=versionOut(await env.DB.prepare(`SELECT * FROM followup_v3_sequence_versions WHERE sequence_id=? AND version=?`).bind(r.id, r.version).first());
    let leads;
    if(body?.all_at_stage) leads=(await leadsAtStage(env, deps, cid, v.trigger, 2000, board)).slice(0, 2000);
    else if(Array.isArray(body?.phones) && body.phones.length) leads=(await leadsByPhones(env, deps, cid, body.phones.slice(0, 200))).map(l=>fbTagStage(l, board));
    else {
      const ids=(Array.isArray(body?.lead_ids)?body.lead_ids:[]).map(Number).filter(Boolean).slice(0, 500);
      if(!ids.length) return {error:'Choose leads to add.', status:400};
      leads=(await readLeads(env, deps, cid, ids)).map(l=>fbTagStage(l, board));
    }
    if(!leads.length) return {error:body?.all_at_stage?'No lead is at this stage right now.':'None of those leads were found.', status:400};
    const done=[], skipped=[];
    for(const l of leads){
      const id=Number(l.Id);
      const busy=await env.DB.prepare(`SELECT e.id, s.name FROM followup_v3_enrollments e LEFT JOIN followup_v3_sequences s ON s.id=e.sequence_id WHERE e.client_id=? AND e.lead_id=? AND e.status IN ('active','paused') LIMIT 1`).bind(cid, id).first();
      if(busy){ skipped.push({lead_id:id, name:l.Name||'', why:`already in "${busy.name||'a campaign'}"`}); continue; }
      if(body?.dry_run){ done.push(id); continue; }
      const stage=leadStage(l);
      await env.DB.prepare(`UPDATE followup_v3_enrollments SET left_at=? WHERE client_id=? AND lead_id=? AND sequence_id=? AND left_at IS NULL`).bind(now, cid, id, r.id).run();
      await env.DB.prepare(`INSERT INTO followup_v3_enrollments (client_id, lead_id, sequence_id, version, stage, status, path, anchor_at, entered_at, reason, lead_name, source, by_email, updated_at, history_json) VALUES (?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?)`)
        .bind(cid, id, r.id, r.version, stage, fbFirstId(v.nodes), now, now, 'enrolled', str(l.Name, 120), 'manual', str(email, 120), now, JSON.stringify([{at:now, what:`Added by ${email||'your team'} (at stage "${stage}")`}])).run();
      done.push(id);
    }
    await deps.schedule?.(env, cid).catch(()=>null);
    return {ok:true, done:done.length, skipped, dry_run:!!body?.dry_run};
  }
  if(path==='/builder/enrollment' && method==='POST'){
    const action=String(body?.action||'');
    const ids=(Array.isArray(body?.ids)?body.ids:[body?.id]).map(Number).filter(Boolean).slice(0, 500);
    if(!['remove', 'pause', 'resume', 'skip_to', 'restart'].includes(action) || !ids.length) return {error:'Unknown action', status:400};
    let n=0;
    for(const id of ids){
      const e=await env.DB.prepare(`SELECT * FROM followup_v3_enrollments WHERE id=? AND client_id=?`).bind(id, cid).first();
      if(!e) continue;
      const who=email||'your team';
      let set=null;
      if(action==='remove' && ['active', 'paused'].includes(e.status)) set={status:'exited', exit_reason:'removed', reason:'removed', ended_at:now, next_due_at:null, what:`Removed by ${who}`};
      if(action==='pause' && e.status==='active') set={status:'paused', reason:'campaign_paused', what:`Paused by ${who}`};
      if(action==='resume' && e.status==='paused') set={status:'active', reason:'resumed', what:`Resumed by ${who}`};
      if(action==='skip_to' && ['active', 'paused'].includes(e.status)){
        const v=versionOut(await env.DB.prepare(`SELECT * FROM followup_v3_sequence_versions WHERE sequence_id=? AND version=?`).bind(e.sequence_id, e.version).first());
        const node=v && fbLocate(v.nodes, String(body?.node_id||''))?.node;
        if(!node) return {error:'That step is not in the version this lead runs.', status:400};
        set={path:node.id, anchor_at:now, retries:0, defer_until:null, next_due_at:null, reason:'skipped_to', what:`${who} moved the lead to "${fbNodeLabel(node)}"`};
      }
      if(action==='restart' && ['active', 'paused', 'completed', 'exited'].includes(e.status)){
        const v=versionOut(await env.DB.prepare(`SELECT * FROM followup_v3_sequence_versions WHERE sequence_id=? AND version=?`).bind(e.sequence_id, e.version).first());
        const busy=await env.DB.prepare(`SELECT id FROM followup_v3_enrollments WHERE client_id=? AND lead_id=? AND status IN ('active','paused') AND id!=? LIMIT 1`).bind(cid, e.lead_id, e.id).first();
        if(!v || busy) continue;
        set={status:'active', path:fbFirstId(v.nodes), anchor_at:now, entered_at:now, ended_at:null, exit_reason:'', retries:0, defer_until:null, next_due_at:null, reason:'restarted', what:`Restarted by ${who}`};
      }
      if(!set) continue;
      const what=set.what; delete set.what;
      set.history_json=histAdd(e.history_json, [{at:now, what}]);
      const keys=Object.keys(set);
      await env.DB.prepare(`UPDATE followup_v3_enrollments SET ${keys.map(k=>k+'=?').join(', ')}, by_email=?, updated_at=? WHERE id=?`).bind(...keys.map(k=>set[k]), str(email, 120), now, id).run();
      n++;
    }
    await deps.schedule?.(env, cid).catch(()=>null);
    return {ok:true, done:n};
  }
  if(path==='/builder/test' && method==='POST'){
    const r=await own(body?.id); if(!r) return {error:'Campaign not found', status:404};
    const seq=fbRowOut(r);
    const node=fbLocate(seq.nodes, String(body?.node_id||''))?.node;
    if(!node) return {error:'Step not found — save the campaign first.', status:400};
    const phone=String(body?.phone||'').replace(/\D/g, '');
    if(phone.length<8) return {error:'Enter your WhatsApp number with country code.', status:400};
    const creds=deps.metaCreds?.(c, null);
    if(!creds?.wa_phone_id || !creds?.wa_token) return {error:'WhatsApp Business API is not connected for this account.', status:400};
    const sample={Id:0, Name:str(body?.name, 40)||'Asha', Phone:phone, InterestedProduct:''};
    let payload;
    if(node.type==='template' || (node.type==='session' && node.fallback_template)){
      const name=node.type==='template'?node.template_name:node.fallback_template, language=node.type==='template'?node.template_language:node.fallback_language;
      const verified=await pollTemplate(env, creds, {name, language, status:'UNKNOWN'}).catch(e=>({status:'ERROR', error:e.message}));
      if(verified.status!=='APPROVED') return {error:`Template "${name}" is ${String(verified.status).toLowerCase().replace('_', ' ')}${verified.error?` (${verified.error})`:''}.`, status:400};
      const n=Number(verified.vars)||0;
      const keys=Array.isArray(node.params)&&node.params.length===n?node.params:Array.from({length:n}, (_, i)=>['name', 'business', 'interest'][i]||'name');
      const params=fv3TemplateParams(keys, sample, c, c.industry);
      payload={messaging_product:'whatsapp', to:phone, type:'template', template:{name, language:{code:language||'en'}, components:n?[{type:'body', parameters:params.map(t=>({type:'text', text:t}))}]:[]}};
    } else if(node.type==='session'){
      // A chat message to a number that hasn't written in 24h is refused by WhatsApp — say so plainly.
      const text=String(node.message||'').replace(/\{name\}/gi, sample.Name).replace(/\{product\}/gi, fv3InterestFallback(c.industry)).replace(/\{business\}/gi, c.client_name||'us');
      payload={messaging_product:'whatsapp', to:phone, type:'text', text:{body:node.ai?`[AI writes this message for each lead] ${text}`.trim():text}};
    } else return {error:'Only message steps can be test-sent.', status:400};
    const res=await fetch(`https://graph.facebook.com/v21.0/${creds.wa_phone_id}/messages`, {method:'POST', headers:{Authorization:`Bearer ${creds.wa_token}`, 'Content-Type':'application/json'}, body:JSON.stringify(payload)});
    const data=await res.json().catch(()=>({}));
    if(!res.ok){
      const m=String(data?.error?.message||('HTTP '+res.status));
      return {error:node.type==='session'&&!node.fallback_template?`${m} — a chat message only reaches a number that wrote to you in the last 24 hours. Message your business number first, then test again.`:m, status:400};
    }
    return {ok:true, message_id:data?.messages?.[0]?.id||null};
  }
  if(path==='/builder/lead' && method==='GET'){
    const leadId=Number(q('lead_id'));
    const {results}=await env.DB.prepare(`SELECT e.*, s.name seq_name FROM followup_v3_enrollments e LEFT JOIN followup_v3_sequences s ON s.id=e.sequence_id WHERE e.client_id=? AND e.lead_id=? AND e.status!='skipped' ORDER BY e.entered_at DESC LIMIT 10`).bind(cid, leadId).all();
    const {results:seqs}=await env.DB.prepare(`SELECT id, name FROM followup_v3_sequences WHERE client_id=? AND status='published' ORDER BY priority, id`).bind(cid).all();
    return {list:(results||[]).map(e=>({...enrOut(e), sequence_name:e.seq_name})), campaigns:seqs||[]};
  }
  return {error:'Not found', status:404};
}
