import {onceForKey} from './isolate-once.js';
// ── Follow-up V3 ─────────────────────────────────────────────────────────────────────────────────
// A switch-on layer over the Follow-up Engine's 5-step ladder (worker.js FOLLOWUP_LADDER_STEP_SHAPE,
// followup_ladder_steps). Off until the client turns it on (🔁 Follow-ups → Settings →
// "Follow-up V3"); once on it needs no further setup. Ideas borrowed from the market:
//   - Ready-made sequence on day one, templates submitted for approval automatically (WATI,
//     Interakt, AiSensy default flows) — fv3Setup.
//   - Exit goals: stop once the lead books, buys or is won (HubSpot sequences, Klaviyo flow goals).
//   - Send-time optimisation: template steps go out at the hour this lead usually writes
//     (Klaviyo Smart Send Time, Brevo).
//   - Objection-aware nudges: a lead whose last objection matches the Objection Playbook gets a
//     nudge that answers it (Respond.io / Kommo branching).
//   - Re-engagement after long silence, smart retry, Meta frequency-cap aware (AiSensy, Gallabox).
//     Each open pipeline stage has its own re-engage template (fv3PipelineStages / fv3ReengageFor).
//   - Report: replies, conversions and revenue per step, opt-out health, trend, best hour,
//     failures with a fix, industry benchmark, weekly digest (Klaviyo flow analytics).
//   - Per-lead status ("sent / next / why not") on the lead card and in Chats.
//
// What it fixes over the classic cron (classicFollowupProcessClient), for V3 clients only:
//   - Steps are spaced: every step also waits min_gap_hours after the previous send, so a lead who
//     went quiet late at night no longer gets nudge 1 and nudge 2 fifteen minutes apart.
//   - Only nights are blocked (quiet_start→quiet_end), not everything outside an evening window.
//   - A reply credits only the latest follow-up, and only inside attribution_hours.
//   - A template step with no template yet is shown as "waiting for approval", not logged as a
//     failure for every lead on every tick; repeated identical failures are logged once a day.
//   - The bot's/our own outgoing message doesn't count as "your team replied" (agent heuristics).
//
// Isolation: every V3 table is new (migrations/0114_followup_v3.sql, also created lazily here).
// The classic cron and the Smart Follow-ups Durable Object skip a client while V3 is on, so nothing
// is sent twice. Turning V3 off hands the client straight back to the classic engine.
// This file imports nothing from worker.js; worker.js passes helpers in as `deps` (FOLLOWUP_V3_DEPS):
// { json, requireSession, getClientById, ncFetch, ensureLeadsColumns, leadsTable, reportOpsError,
//   ai(env,c,sys,user,opts)→text|null, metaCreds(c, lead?)→{waba_id,wa_phone_id,wa_token}|null,
//   sendStep(env,c,lead,step,stepCfg,opts)→{text,variant,sendId}, sendEmail(env,to,subject,html),
//   orderPhones(env,c)→{digits10:{date,total}}|null, objectionPlaybook(c)→[{category,approved_response}],
//   leadColumns(env)→[column titles of the leads table],
//   proposals(env,cid,leadId?)→{leadId:{at,title}} (latest proposal sent, product-catalog proposals),
//   proposalsOn(c)→bool (submit the proposal templates for this account),
//   meetingStates(env,cid,leadId?)→{leadId:{state,start_at,end_at,outcome}} (meetings module, mtgLeadState),
//   meetingsOn(c, env)→bool (the account schedules meetings from Chats: Meeting Scheduled stage + templates) }

import {rqCleanName} from './reply-quality.js';
import {fbLoadSweep, fbSweepLead, fbSendDue, fbFinishSweep, fbRoute, FB_CUSTOM_STEP} from './followup-v3-builder.js';
import {FP_DEFAULTS, fpAccountHour, fpParseLater, fpScriptLang, fpLeadLanguage, fpLangName, fpTemplateLanguages, fpObjectionFor, FP_OBJECTION_GUIDE,
  fpNbaScore, fpMatchProducts, fpQuoteItem, fpQuoteTotals, fpQuoteNumber, fpQuoteFileName, fpFetchQuoteAssets, fpBuildQuotePdf} from './followup-pro.js';

const H=3600000, D=24*H;

export const FV3_DEFAULTS={
  staff_reply_hours:24,       // resume after our reply; 0 preserves the old indefinite hold
  stage_sequences:{},        // optional per-stage session wording and approved templates
  paused:false,               // emergency stop for this account (sends nothing, keeps the setting)
  include_existing_leads:false, // false = only leads created after V3 was switched on
  quiet_start:21, quiet_end:9,  // no sends between these local hours (night)
  min_gap_hours:3,            // minimum time between two follow-ups to the same lead
  daily_cap:300,              // max V3 sends per account per 24h
  warmup_cap:50, warmup_days:7, // lower cap for the first week after switching on
  lead_cap_30d:8,             // max follow-ups one lead can receive in 30 days
  max_unanswered:10,          // stop outreach to a lead after this many follow-ups with no reply ever (unless they write back)
  smart_send_time:true,       // template steps go out at the hour this lead usually writes
  objection_branching:true,   // nudges 1-2 answer the lead's last objection from the Playbook
  exit_stages:[],             // extra Stages that end the sequence (on top of won/booked/lost)
  exit_on_order:true,         // ecom: placing an order ends the sequence
  reengage_enabled:true, reengage_after_days:30, reengage_max:2,
  auto_templates:true,        // submit + attach the day-1/3/7 and re-engage templates automatically
  ai_variant_b:true,          // AI writes a Variant B for nudges 1-2 so A/B testing starts on day one
  attribution_hours:72,       // a reply within this many hours of a follow-up counts for it
  weekly_digest:true,         // Monday email to the account owner
  proposal_followups:true,    // leads at "Proposal Sent" get the proposal templates (day 1/3/7) instead of the normal ladder
  meeting_followups:true,     // leads at "Meeting Scheduled": nothing before the meeting, then the after-meeting templates (day 1/3)
  advance_stage_on_reply:true, // a reply to a follow-up moves the lead one pipeline stage up (New → Contacted → Qualified …)
  stage_ladder:true,          // each pipeline stage gets its own nudges + day-1/3/7 templates, so the next cycle is worded for the new stage
  // Wording & targeting guards (Couplo fix plan, Nov 2026) — every one off until switched on.
  placeholder_guard:false,    // never send "[Client Name]" / "{name}" / "Hi ," — the name is dropped instead
  wording_guard:false,        // block words that don't fit the business (shops: proposal, project, meeting…)
  blocked_words:[],           // extra words to block (blank = the default list for the industry)
  discussed_rule:false,       // "what we discussed" only after the customer sent at least 2 real messages
  stop_not_interested:false,  // Not Interested / supplier / wholesale / spam / personal stages end the sequence
  send_jitter_minutes:0,      // spread sends over up to N minutes so leads don't all get a message at once
  only_stages:[],             // if set, only leads in these stages get follow-ups
  // On/off switches (Follow-ups → Settings → "Stages & steps"): everything is on until switched off.
  stages_off:[],              // pipeline stages whose follow-ups are switched off (the rest keep running)
  steps_off:[],               // steps switched off for every stage: 1-2 nudges, 3-5 day 1/3/7, 6 re-engage
  reengage_template:null,     // the account's own template for the generic re-engage ("new" and unlisted stages)
  // Pro add-ons (followup-pro.js) — every one off until the account switches it on.
  ...FP_DEFAULTS,
};

// Shop-style vertical words that read wrong to a parent buying a baby set (agency wording).
export const FV3_SHOP_BLOCKED_WORDS=['proposal','project','design ideas','meeting','called','വിളിച്ചതാണ്'];
const SHOP_INDUSTRIES=new Set(['ecommerce','fashion','retail','baby_care']);
export function fv3BlockedWords(cfg, industry){
  const own=(cfg?.blocked_words||[]).map(w=>String(w).trim()).filter(Boolean);
  if(own.length) return own;
  return SHOP_INDUSTRIES.has(String(industry||'').toLowerCase())?FV3_SHOP_BLOCKED_WORDS:[];
}
export const FV3_NOT_INTERESTED_RE=/not[\s_-]*interested|supplier|wholesale|vendor|spam|personal|staff|junk/i;
// Deterministic per-lead offset, so one lead's slot doesn't move between 15-minute sweeps.
export function fv3JitterMs(leadId, minutes){
  const m=Math.max(0, Math.min(240, Number(minutes)||0));
  if(!m) return 0;
  let h=2166136261; for(const ch of String(leadId||'')){ h^=ch.charCodeAt(0); h=Math.imul(h, 16777619); }
  return ((h>>>0)%(m+1))*60000;
}
// Final check on a session nudge's text (after name fill, AI wording and translation).
// Returns {text} (possibly cleaned) or {block:'reason'}.
const DISCUSSED_RE=/\b(?:everything|all|what|the things|things|the details|the design ideas)\s+(?:that\s+)?we\s+(?:discussed|talked about|spoke about|chatted about)\b|\bour\s+(?:last\s+|previous\s+|earlier\s+)?(?:conversation|discussion|chat)\b/gi;
export function fv3GuardText(text, {cfg={}, industry='', realMsgCount=null}={}){
  let t=String(text||'');
  if(cfg.placeholder_guard){
    // Name placeholders are dropped ("Hey [Client Name]!" → "Hey!"); any other unfilled one blocks the send.
    t=t.replace(/[ \t]*(?:\[\s*(?:client|customer|lead|first)?\s*_?name\s*\]|\{\{?\s*(?:client_?|customer_?|first_?)?name\s*\}?\})/gi, '');
    t=t.replace(/\b(Hi|Hey|Hello|Dear|Thanks|Thank you)\s+(?=[,!.?])/gi, '$1').replace(/(ഹായ്|ഹലോ)\s+(?=[,!])/g, '$1').replace(/^\s*[,!]\s*/, '');
    if(/\[[^\]\n]{1,40}\]|\{\{?[^}\n]{1,40}\}?\}/.test(t)) return {block:'Wording guard: unfilled placeholder '+(t.match(/\[[^\]\n]{1,40}\]|\{\{?[^}\n]{1,40}\}?\}/)||[''])[0]};
  }
  if(cfg.discussed_rule && realMsgCount!==null && realMsgCount<2) t=t.replace(DISCUSSED_RE, 'your enquiry');
  if(cfg.wording_guard){
    const low=t.toLowerCase();
    const hit=fv3BlockedWords(cfg, industry).find(w=>{
      const lw=String(w).toLowerCase();
      return /^[a-z0-9 ]+$/.test(lw) ? new RegExp(`\\b${lw.replace(/\s+/g,'\\s+')}s?\\b`, 'i').test(t) : low.includes(lw);
    });
    if(hit) return {block:`Wording guard: "${hit}" doesn't fit this business`};
  }
  return {text:t.replace(/[ \t]{2,}/g, ' ').trim()};
}

// Mirrors worker.js PIPELINE_TERMINAL_STAGES — a closed lead never gets another follow-up.
export const FV3_WON_STAGES=new Set(['won','converted','Converted']);
export const FV3_BOOKED_STAGES=new Set(['consultation_booked','visit_booked','appt_booked']);
export const FV3_CLOSED_STAGES=new Set(['lost','Lost','Closed','Opt Out']);
const SESSION_THRESHOLD_DEFAULT={1:1, 2:6};
const TEMPLATE_THRESHOLD={3:25, 4:72, 5:168};
const STALE_TEMPLATE_HOURS=72; // a template step more than 3 days overdue is dropped, not sent late
const SESSION_WINDOW_MARGIN=10*60000;
const REENGAGE_STEP=6;
// Proposal track: a lead at the "Proposal Sent" stage (Chats → 📑 AI Proposal sets it) gets its own
// approved templates — day 1 / 3 / 7 after the proposal, or after the customer's last reply since —
// and never the normal ladder or re-engage. Steps 7-9 in followup_sends (kind 'proposal').
export const FV3_PROPOSAL_STAGE='proposal_sent';
export const FV3_PROPOSAL_STEPS={7:{kind:'p1', hours:24, label:'Proposal · day 1'}, 8:{kind:'p2', hours:72, label:'Proposal · day 3'}, 9:{kind:'p3', hours:168, label:'Proposal · day 7'}};
export const FV3_PROPOSAL_KINDS=Object.values(FV3_PROPOSAL_STEPS).map(x=>x.kind);
// Meeting track: a lead at "Meeting Scheduled" (Chats → 📅 Meeting, or a Cal.com booking) gets nothing
// while the meeting is ahead (the meetings module sends the confirmation and reminders), then — from
// the meeting's end, or the customer's reply since — the after-meeting templates on day 1 / 3. Steps
// 10-11 (kind 'meeting'). A "not interested" outcome ends it.
export const FV3_MEETING_STAGE='meeting_scheduled';
export const FV3_MEETING_STEPS={10:{kind:'m1', hours:24, label:'After meeting · day 1'}, 11:{kind:'m2', hours:72, label:'After meeting · day 3'}};
export const FV3_MEETING_KINDS=Object.values(FV3_MEETING_STEPS).map(x=>x.kind);
// Stage tracks: these stages never get the normal ladder — only their own templates, then the
// stage's re-engage. `reason` prefixes the status reasons (…_off, …_template_pending, …_done).
export const FV3_STAGE_TRACKS={
  [FV3_PROPOSAL_STAGE]:{steps:FV3_PROPOSAL_STEPS, kind:'proposal', cfgKey:'proposal_followups', reason:'proposal', name:'proposal follow-up', label:'Proposal'},
  [FV3_MEETING_STAGE]:{steps:FV3_MEETING_STEPS, kind:'meeting', cfgKey:'meeting_followups', reason:'after_meeting', name:'after-meeting follow-up', label:'Meeting Scheduled'},
};
const TRACK_STEP_BY_KIND=Object.fromEntries([...Object.entries(FV3_PROPOSAL_STEPS), ...Object.entries(FV3_MEETING_STEPS)].map(([s, x])=>[x.kind, Number(s)]));
export const fv3TrackStep=step=>FV3_PROPOSAL_STEPS[step]||FV3_MEETING_STEPS[step]||null;
// ── Re-engage per stage ──────────────────────────────────────────────────────────────────────────
// Every open pipeline stage has its own re-engage template (kind re_<stage>, lv_followup_re_<stage>)
// worded for that stage; "new" and stages outside the pipeline (bot flow steps) keep the generic
// 'reengage' one. A stage waits for its own template — it never falls back to another stage's.
// Same defaults as dashboard.html DEFAULT_PIPELINE_STAGES (keep in step); a customised pipeline is
// flow_json.pipeline. Travel (status board) and General have no default pipeline.
const FV3_PIPELINE_DEFAULTS={
  _default:[['contacted','Contacted'],['qualified','Qualified'],['proposal_sent','Proposal Sent'],['negotiation','Negotiation']],
  insurance:[['contacted','Contacted'],['needs_analysis','Needs Analysis'],['quote_sent','Quote Sent'],['follow_up','Follow Up']],
  real_estate:[['contacted','Contacted'],['site_visit','Site Visit'],['negotiation','Negotiation'],['booking','Booking']],
  healthcare:[['contacted','Contacted'],['follow_up','Follow Up']],
  education:[['contacted','Contacted'],['counselling','Counselling'],['application','Application'],['fee_pending','Fee Pending']],
  automotive:[['contacted','Contacted'],['test_drive','Test Drive'],['quotation','Quotation'],['finance','Finance']],
  ecommerce:[['contacted','Contacted'],['interested','Interested'],['cart','Cart / Checkout']],
  consultancy:[['contacted','Contacted'],['screening','Screening'],['interview','Interview'],['offer','Offer Sent']],
  b2b:[['contacted','Contacted'],['quote_sent','Quote Sent'],['sample','Sample Sent'],['negotiation','Negotiation']],
  hospitality:[['contacted','Contacted'],['quote_sent','Quote Sent'],['dates_confirmed','Dates Confirmed'],['advance_pending','Advance Pending']],
  saas_digital_marketing:[['contacted','Contacted'],['demo','Demo'],['proposal_sent','Proposal Sent'],['negotiation','Negotiation']],
  business_services:[['contacted','Contacted'],['documents_pending','Documents Pending'],['processing','Processing']],
  matrimonial:[['contacted','Contacted'],['profile_sent','Profile Sent'],['meeting','Meeting Arranged']],
  ev_charging:[['contacted','Contacted'],['site_survey','Site Survey'],['quote_sent','Quote Sent'],['installation','Installation']],
  cleaning:[['contacted','Contacted'],['site_visit','Site Visit'],['quote_sent','Quote Sent'],['contract_signed','Contract Signed']],
};
const FV3_NO_DEFAULT_PIPELINE=new Set(['travel','general']);
// Stages that never get a re-engage of their own: new (generic), handover and closed/booked ones.
const FV3_NOT_REENGAGE_STAGES=new Set(['new','human_handover','won','converted','Converted','lost','Lost','Closed','Opt Out','consultation_booked','visit_booked','appt_booked']);
export const FV3_MAX_STAGE_REENGAGE=12;
const titleCase=id=>String(id||'').replace(/_/g,' ').replace(/\b\w/g,ch=>ch.toUpperCase());
export function fv3StageSlug(id){ return String(id||'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,40); }
export function fv3ReengageKind(stage){ const slug=fv3StageSlug(stage); return slug?'re_'+slug:null; }
// The account's open pipeline stages [{id,label}] that get their own re-engage template.
// `proposals`: the account sends proposals (Chats → AI Proposal), so "Proposal Sent" is one of them;
// `meetings`: it schedules meetings from Chats, so "Meeting Scheduled" is too.
// The account's pipeline in order, as [[id, label]] (flow_json.pipeline, else the industry default).
function pipelineList(c){
  let flow={}; try{ flow=JSON.parse(c?.flow_json||'{}')||{}; }catch(e){}
  const industry=String(c?.industry||'general').toLowerCase();
  const labels=flow.labels&&typeof flow.labels==='object'?flow.labels:{};
  const list=Array.isArray(flow.pipeline)
    ? flow.pipeline.filter(x=>x&&x.id).map(x=>[String(x.id), String(x.label||'')])
    : FV3_NO_DEFAULT_PIPELINE.has(industry)?[]:(FV3_PIPELINE_DEFAULTS[industry]||FV3_PIPELINE_DEFAULTS._default);
  return {list, labels};
}
export function fv3PipelineStages(c,{proposals=false, meetings=false}={}){
  const {list, labels}=pipelineList(c);
  const out=[];const seen=new Set();
  const add=(id,label)=>{
    if(!id||FV3_NOT_REENGAGE_STAGES.has(id)||seen.has(id)||!fv3StageSlug(id)) return;
    seen.add(id); out.push({id, label:String(labels[id]||label||titleCase(id)).replace(/\s+/g,' ').trim().slice(0,40)});
  };
  list.forEach(([id,label])=>add(id,label));
  if(meetings) add(FV3_MEETING_STAGE,'Meeting Scheduled');
  if(proposals) add(FV3_PROPOSAL_STAGE,'Proposal Sent');
  return out.slice(0,FV3_MAX_STAGE_REENGAGE);
}
// Which optional stages this account has (for fv3PipelineStages).
const stageOpts=async(deps, c, env)=>({proposals:!!(await deps.proposalsOn?.(c)), meetings:!!(await deps.meetingsOn?.(c, env))});
// Which re-engage template a lead at `stage` gets: the merchant's own for the stage, else the
// stage's automatic one (null while not approved), else — "new"/unlisted stages — the generic one.
// → {template:{name,language,params?,own?}|null, kind, stageLabel}
export function fv3ReengageFor(stage, {templates=[], cfg={}, stages=[]}={}){
  const st=String(stage||'');
  const own=cfg.stage_sequences?.[st]?.reengage;
  const def=stages.find(x=>x.id===st);
  if(own?.template_name) return {template:{name:own.template_name, language:own.template_language||'en', own:true}, kind:'own', stageLabel:def?.label||titleCase(st)};
  if(def){
    const kind=fv3ReengageKind(st);
    const t=templates.find(x=>x.kind===kind && x.status==='APPROVED')||null;
    return {template:t, kind, stageLabel:def.label};
  }
  if(cfg.reengage_template?.template_name) return {template:{name:cfg.reengage_template.template_name, language:cfg.reengage_template.template_language||'en', own:true}, kind:'own', stageLabel:''};
  return {template:templates.find(x=>x.kind==='reengage' && x.status==='APPROVED')||null, kind:'reengage', stageLabel:''};
}

// Approved stage-track templates by step ({7:row, …, 10:row, …}) from followup_v3_templates rows.
export function fv3TrackTemplates(templates){
  const out={};
  for(const t of templates||[]) if(TRACK_STEP_BY_KIND[t.kind] && t.status==='APPROVED') out[TRACK_STEP_BY_KIND[t.kind]]=t;
  return out;
}
export const fv3ProposalTemplates=fv3TrackTemplates;

// ── Stage ladder: "next level" after a reply ─────────────────────────────────────────────────────
// A customer who answers a follow-up has moved forward, so (advance_stage_on_reply) the lead goes one
// pipeline stage up — New → Contacted → Qualified … — and the next silence gets that stage's own
// follow-ups (stage_ladder): nudges 1-2 worded for the stage and day-1/3/7 templates of its own
// (kinds s3_<stage>/s4_<stage>/s5_<stage>, lv_followup_s3_<stage> …), plus the stage's re-engage above.
// A lead is never moved into a stage that needs a real action (Proposal Sent, Meeting Scheduled),
// into a closed stage, or out of a bot-flow step that isn't a pipeline stage.
export const FV3_STAGE_LADDER_STEPS=[3, 4, 5];
export function fv3StageLadderKind(stage, step){ const slug=fv3StageSlug(stage); return slug?`s${step}_${slug}`:null; }
// Stages that get their own ladder: the open pipeline stages, minus the stage tracks (they have their own).
export function fv3LadderStages(c){ return fv3PipelineStages(c).filter(st=>!FV3_STAGE_TRACKS[st.id]); }
// The stage a lead at `stage` moves to after replying to a follow-up → {id, label} | null.
export function fv3NextStage(c, stage){
  const st=String(stage||'').trim();
  const {list, labels}=pipelineList(c);
  const open=list.filter(([id])=>id && id!=='new' && !FV3_NOT_REENGAGE_STAGES.has(id) && !PIPELINE_TERMINAL.has(id));
  let i;
  if(!st || st==='new') i=0;
  else { const at=open.findIndex(([id])=>id===st); if(at<0) return null; i=at+1; }
  const nx=open[i];
  if(!nx || FV3_STAGE_TRACKS[nx[0]]) return null;
  return {id:nx[0], label:String(labels[nx[0]]||nx[1]||titleCase(nx[0])).replace(/\s+/g,' ').trim().slice(0,40)};
}
const PIPELINE_TERMINAL=new Set(['won','converted','lost','human_handover','consultation_booked','visit_booked','appt_booked','Converted','Lost','Closed','Opt Out']);
// Wording per kind of stage: [match, day1, day3, day7, nudge1, nudge2]. Templates: {{1}} name,
// {{2}} business, {{3}} what they asked about; the stage name is written in, so two stages never
// share a body. Nudges use the ladder's {name} / {product} placeholders (no approval needed).
const STAGE_LADDER=[
  [/quot|estimate|offer|pricing|price/i,
    l=>`Hi {{1}}, this is {{2}}. Did you get a chance to review the ${l} for {{3}}? We are happy to explain any item or adjust it for you. Reply STOP to opt out.`,
    l=>`Hello {{1}}, {{2}} here. If anything in the ${l} for {{3}} needs a change, reply here and we will send you an updated one. Reply STOP to opt out.`,
    l=>`Hi {{1}}, a final reminder from {{2}} about the ${l} for {{3}}. Reply YES to go ahead and our team will confirm the next steps today. Reply STOP to opt out.`,
    l=>`Hi {name}, did the ${l} for {product} look okay? Happy to adjust anything for you.`,
    l=>`Hi {name}, shall I update the ${l} for {product}, or would you like to go ahead with it?`],
  [/demo|visit|survey|drive|viewing|meeting|interview|appointment|consult|counsel/i,
    l=>`Hi {{1}}, this is {{2}}. Shall we fix a convenient time for the ${l} for {{3}}? Reply with a day and time that suits you. Reply STOP to opt out.`,
    l=>`Hello {{1}}, {{2}} here. Your ${l} for {{3}} is still open. Would sometime this week work for you? Just reply to this message. Reply STOP to opt out.`,
    l=>`Hi {{1}}, one last note from {{2}}. If you still want the ${l} for {{3}}, reply YES and we will arrange it today. Reply STOP to opt out.`,
    l=>`Hi {name}, shall we fix a time for the ${l}? Just tell me a day and time that suits you.`,
    l=>`Hi {name}, would tomorrow or later this week work for the ${l} for {product}?`],
  [/negotiat|payment|fee|advance|cart|checkout|finance|booking|deposit/i,
    l=>`Hi {{1}}, this is {{2}}. Your ${l} for {{3}} is almost done. Is there anything we can clarify so you can go ahead? Reply here. Reply STOP to opt out.`,
    l=>`Hello {{1}}, {{2}} here. We would love to help you finish the ${l} for {{3}}. Reply to this message and we will sort it out with you. Reply STOP to opt out.`,
    l=>`Hi {{1}}, a final reminder from {{2}} that your ${l} for {{3}} is still open. Reply YES and we will complete it with you today. Reply STOP to opt out.`,
    l=>`Hi {name}, you're nearly there with {product} — anything I can clarify so we can finish the ${l}?`,
    l=>`Hi {name}, shall I help you complete the ${l} for {product} now?`],
  [/document|application|processing|sample|install|dates|profile|kyc/i,
    l=>`Hi {{1}}, this is {{2}}. Your request for {{3}} is at the ${l} step. Do you need any help with what is required? Reply here. Reply STOP to opt out.`,
    l=>`Hello {{1}}, {{2}} here. We can move your request for {{3}} past the ${l} step as soon as we hear from you. Just reply to this message. Reply STOP to opt out.`,
    l=>`Hi {{1}}, one last note from {{2}} about the ${l} step for {{3}}. Reply YES and our team will help you finish it today. Reply STOP to opt out.`,
    l=>`Hi {name}, need any help with the ${l} step for {product}?`,
    l=>`Hi {name}, once you share what's needed for the ${l} step, we'll move ahead right away.`],
];
const STAGE_LADDER_DEFAULT=[null,
  l=>`Hi {{1}}, thanks for your reply to {{2}}. Your enquiry about {{3}} is now at the ${l} stage. Do you have any questions before we move ahead? Reply here anytime. Reply STOP to opt out.`,
  l=>`Hello {{1}}, {{2}} here about {{3}}. We have a few options at the ${l} stage that may suit you. Would you like us to share them? Just reply to this message. Reply STOP to opt out.`,
  l=>`Hi {{1}}, a quick last note from {{2}} on {{3}} at the ${l} stage. If you are ready to continue, reply YES and our team will help you today. Reply STOP to opt out.`,
  ()=>`Thanks {name}! Shall we take the next step on {product}? Tell me what you'd like to know and I'll help right away.`,
  ()=>`Hi {name}, happy to share the best options for {product} — would you like me to send them over?`];
const stageWording=(stage, label)=>{
  const l=String(label||titleCase(stage)).replace(/[^A-Za-z0-9 &/-]+/g,' ').replace(/\s+/g,' ').trim().toLowerCase().slice(0,30)||'next';
  return {l, row:STAGE_LADDER.find(([re])=>re.test(`${stage} ${label}`))||STAGE_LADDER_DEFAULT};
};
export function fv3StageLadderPreset(stage, label, step, {industry='', businessName='Our team'}={}){
  const {l, row}=stageWording(stage, label);
  const body=row[{3:1, 4:2, 5:3}[step]]; if(!body) return null;
  const params=['name', 'business', 'interest'];
  const sample={name:'Asha', business:String(businessName||'Our team').slice(0, 40), interest:fv3InterestFallback(industry)};
  return {kind:fv3StageLadderKind(stage, step), body:body(l), params, category:'MARKETING', language:'en', example:params.map(p=>sample[p]), stage, label, step};
}
export function fv3StageNudge(stage, label, step){ const {l, row}=stageWording(stage, label); return row[step===1?4:5](l); }
// The ladder steps for a lead at a pipeline stage: that stage's nudge wording and its own approved
// day-1/3/7 templates. A merchant's own stage sequence (stage_sequences) always wins, an AI-written
// nudge stays AI-written, and a day-N template not approved yet keeps the generic one meanwhile.
export function fv3StageLadderSteps(steps, cfg, lead, {templates=[], stages=[]}={}){
  const stage=String(lead?.Stage||'');
  const def=cfg?.stage_ladder?stages.find(x=>x.id===stage):null;
  if(!def) return steps;
  const own=cfg.stage_sequences?.[stage]||{};
  const out={...steps};
  for(const s of [1, 2]){
    const row=steps[s];
    if(!row || own[s] || row.ai_mode || !String(row.message||'').trim()) continue;
    out[s]={...row, step:s, message:fv3StageNudge(stage, def.label, s), message_b:'', stage_ladder:stage};
  }
  for(const s of FV3_STAGE_LADDER_STEPS){
    if(own[s]?.template_name) continue;
    const t=templates.find(x=>x.kind===fv3StageLadderKind(stage, s) && x.status==='APPROVED');
    if(!t) continue;
    let params=[]; try{ params=JSON.parse(t.params||'[]'); }catch(e){}
    out[s]={...(steps[s]||{}), step:s, type:'template', template_name:t.name, template_language:t.language, template_category:'MARKETING', template_body_vars:params.length,
      template_name_b:'', message_b:'', stage_ladder:stage};
  }
  return out;
}
const CONVERSION_WINDOW_DAYS=14;

// Steps a switch can turn off: 1-2 nudges, 3-5 day 1/3/7, 6 re-engage, 7-9 proposal, 10-11 after-meeting.
export const FV3_SWITCH_STEPS=[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
export function fv3StepList(v){ return Array.isArray(v)?[...new Set(v.map(Number).filter(n=>FV3_SWITCH_STEPS.includes(n)))].sort((a, b)=>a-b):[]; }
function ownTpl(v){
  if(!v || typeof v!=='object' || !String(v.template_name||'').trim()) return null;
  return {template_name:String(v.template_name).trim().slice(0, 512), template_language:String(v.template_language||'en').trim().slice(0, 20)||'en'};
}
function clampInt(v, min, max, dflt){ const n=parseInt(v, 10); return Number.isFinite(n)?Math.min(max, Math.max(min, n)):dflt; }
export function fv3Config(raw){
  let o=raw; if(typeof o==='string'){ try{ o=JSON.parse(o||'{}'); }catch(e){ o={}; } }
  o=o&&typeof o==='object'?o:{};
  const d=FV3_DEFAULTS, b=(k)=>typeof o[k]==='boolean'?o[k]:d[k];
  return {
    staff_reply_hours:clampInt(o.staff_reply_hours, 0, 336, d.staff_reply_hours),
    stage_sequences:fv3StageConfig(o.stage_sequences),
    paused:b('paused'), include_existing_leads:b('include_existing_leads'),
    quiet_start:clampInt(o.quiet_start, 0, 23, d.quiet_start), quiet_end:clampInt(o.quiet_end, 0, 23, d.quiet_end),
    min_gap_hours:clampInt(o.min_gap_hours, 1, 48, d.min_gap_hours),
    daily_cap:clampInt(o.daily_cap, 1, 5000, d.daily_cap),
    warmup_cap:clampInt(o.warmup_cap, 1, 5000, d.warmup_cap), warmup_days:clampInt(o.warmup_days, 0, 30, d.warmup_days),
    lead_cap_30d:clampInt(o.lead_cap_30d, 1, 30, d.lead_cap_30d),
    max_unanswered:clampInt(o.max_unanswered, 3, 50, d.max_unanswered),
    smart_send_time:b('smart_send_time'), objection_branching:b('objection_branching'),
    exit_stages:Array.isArray(o.exit_stages)?o.exit_stages.map(s=>String(s).trim()).filter(Boolean).slice(0, 20):[],
    exit_on_order:b('exit_on_order'),
    reengage_enabled:b('reengage_enabled'), reengage_after_days:clampInt(o.reengage_after_days, 7, 180, d.reengage_after_days),
    reengage_max:clampInt(o.reengage_max, 1, 6, d.reengage_max),
    auto_templates:b('auto_templates'), ai_variant_b:b('ai_variant_b'),
    attribution_hours:clampInt(o.attribution_hours, 1, 336, d.attribution_hours),
    weekly_digest:b('weekly_digest'), proposal_followups:b('proposal_followups'), meeting_followups:b('meeting_followups'),
    advance_stage_on_reply:b('advance_stage_on_reply'), stage_ladder:b('stage_ladder'),
    pro_smart_send:b('pro_smart_send'), pro_nba_home:b('pro_nba_home'), pro_objections:b('pro_objections'),
    pro_quote_pdf:b('pro_quote_pdf'), pro_auto_language:b('pro_auto_language'),
    pro_quote_valid_days:clampInt(o.pro_quote_valid_days, 1, 90, d.pro_quote_valid_days),
    pro_quote_note:String(o.pro_quote_note||'').slice(0, 500),
    placeholder_guard:b('placeholder_guard'), wording_guard:b('wording_guard'), discussed_rule:b('discussed_rule'), stop_not_interested:b('stop_not_interested'),
    blocked_words:Array.isArray(o.blocked_words)?o.blocked_words.map(w=>String(w).trim()).filter(Boolean).slice(0, 30):[],
    send_jitter_minutes:clampInt(o.send_jitter_minutes, 0, 240, d.send_jitter_minutes),
    only_stages:Array.isArray(o.only_stages)?o.only_stages.map(x=>String(x).trim()).filter(Boolean).slice(0, 20):[],
    stages_off:Array.isArray(o.stages_off)?[...new Set(o.stages_off.map(x=>String(x).trim()).filter(Boolean))].slice(0, 30):[],
    steps_off:fv3StepList(o.steps_off),
    reengage_template:ownTpl(o.reengage_template),
  };
}

// Stage overrides change wording/templates, never bypass exit goals or WhatsApp windows.
export function fv3StageConfig(raw){
  const out={};
  if(!raw || typeof raw!=='object' || Array.isArray(raw)) return out;
  for(const [stage, value] of Object.entries(raw).slice(0,20)){
    if(!stage.trim() || !value || typeof value!=='object') continue;
    const steps={};
    for(let i=1;i<=5;i++){
      const v=value[i]; if(!v || typeof v!=='object') continue;
      steps[i]=i<=2 ? {message:String(v.message||'').slice(0,2000), hours:clampInt(v.hours,1,23,SESSION_THRESHOLD_DEFAULT[i])}
        : {template_name:String(v.template_name||'').slice(0,512), template_language:String(v.template_language||'en').slice(0,20)};
    }
    // Re-engage: the merchant's own approved template for this stage (blank = the automatic one).
    const re=ownTpl(value.reengage);
    if(re) steps.reengage=re;
    // Steps switched off for this stage only (on top of the account-wide steps_off).
    const off=fv3StepList(value.steps_off);
    if(off.length) steps.steps_off=off;
    out[stage.trim()]=steps;
  }
  return out;
}
// Is follow-up switched off for this stage (Settings → Stages & steps)? Case-insensitive, like only_stages.
export function fv3StageOff(cfg, stage){
  const st=String(stage||'new').trim().toLowerCase()||'new';
  return (cfg?.stages_off||[]).some(x=>String(x).toLowerCase()===st);
}
// The steps switched off for a lead at `stage`: account-wide ones plus that stage's own.
export function fv3StepsOff(cfg, stage){
  const st=String(stage||'').trim()||'new';
  return new Set([...(cfg?.steps_off||[]), ...(cfg?.stage_sequences?.[st]?.steps_off||[])].map(Number));
}
export function fv3StepsForLead(steps,cfg,lead){
  const overrides=cfg.stage_sequences?.[String(lead.Stage||'')];
  if(!overrides) return steps;
  const out={...steps};
  for(const [i,v] of Object.entries(overrides)) if(/^[1-5]$/.test(i)) out[i]={...steps[i],...v, step:Number(i), type:Number(i)<=2?'session':'template', message_b:'', template_name_b:'', ai_mode:0};
  return out;
}

// ── Time helpers (client's own timezone, bot_config.timezone) ──────────────────────────────────
const dtfCache=new Map();
function dtf(tz){
  let f=dtfCache.get(tz);
  if(!f){
    try{ f=new Intl.DateTimeFormat('en-US', {timeZone:tz, hour:'numeric', hourCycle:'h23', weekday:'short'}); }
    catch(e){ f=new Intl.DateTimeFormat('en-US', {timeZone:'Asia/Kolkata', hour:'numeric', hourCycle:'h23', weekday:'short'}); }
    dtfCache.set(tz, f);
  }
  return f;
}
const DOW={Sun:0, Mon:1, Tue:2, Wed:3, Thu:4, Fri:5, Sat:6};
export function fv3LocalParts(ms, tz){
  const parts=dtf(tz||'Asia/Kolkata').formatToParts(new Date(ms));
  const hour=Number(parts.find(p=>p.type==='hour')?.value)%24;
  const dow=DOW[parts.find(p=>p.type==='weekday')?.value]??0;
  return {hour, dow};
}
export function fv3IsQuiet(hour, start, end){
  if(start===end) return false;
  return start>end ? (hour>=start || hour<end) : (hour>=start && hour<end);
}
// First moment at/after `ms` outside quiet hours (15-minute resolution).
export function fv3NextAllowedMs(ms, tz, start, end){
  let t=ms;
  for(let i=0; i<100 && fv3IsQuiet(fv3LocalParts(t, tz).hour, start, end); i++) t=Math.ceil((t+1)/(15*60000))*15*60000;
  return t;
}
// First moment at/after `ms` that falls in local hour `hour`, within the next 24h (else `ms`).
export function fv3AlignToHour(ms, tz, hour){
  if(hour===null||hour===undefined) return ms;
  let t=ms;
  for(let i=0; i<=96; i++){
    if(fv3LocalParts(t, tz).hour===hour) return t;
    t=Math.ceil((t+1)/(15*60000))*15*60000;
  }
  return ms;
}
// The lead's usual writing hour, once there's enough signal: at least 3 messages, and the busiest
// hour holding at least 2 of them.
export function fv3PreferredHour(hoursJson){
  let h=hoursJson; if(typeof h==='string'){ try{ h=JSON.parse(h||'{}'); }catch(e){ h={}; } }
  if(!h||typeof h!=='object') return null;
  let total=0, best=null, bestN=0;
  for(const [k, v] of Object.entries(h)){
    const n=Number(v)||0; total+=n;
    if(n>bestN){ bestN=n; best=Number(k); }
  }
  return total>=3 && bestN>=2 && Number.isInteger(best) && best>=0 && best<24 ? best : null;
}

const ms=(v)=>{ const t=Date.parse(v||''); return Number.isFinite(t)?t:null; };
export function fv3LastCustomerMs(lead){ return ms(lead?.LastCustomerMsgAt)||ms(lead?.LastMsgAt)||ms(lead?.Date)||ms(lead?.CreatedAt); }

export function fv3StepLabel(step, cfg){
  if(step===1||step===2) return `Nudge ${step} · after ${cfg?.hours||SESSION_THRESHOLD_DEFAULT[step]}h`;
  if(step===3) return 'Template · day 1';
  if(step===4) return 'Template · day 3';
  if(step===5) return 'Template · day 7';
  if(fv3TrackStep(step)) return fv3TrackStep(step).label;
  if(step===FB_CUSTOM_STEP) return 'Campaign message';
  return 'Re-engage';
}

export function fv3FmtLocal(t, tz){
  try{ return new Date(t).toLocaleString('en-GB', {timeZone:tz, weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}); }
  catch(e){ return new Date(t).toISOString().slice(0, 16).replace('T', ' ')+' UTC'; }
}
function parseSkip(state){ try{ const s=JSON.parse(state?.skip_json||'{}'); return s&&typeof s==='object'?s:{}; }catch(e){ return {}; } }

// The whole "what happens to this lead next, and why" decision — pure, so the sweep, the lead
// status card and the tests all share one answer.
// in: {lead, steps:{1..5: followup_ladder_steps row}, cfg, state, sends:[{step,kind,sent_at,replied_at,variant}],
//      enabledAt, now, tz, hasOrder, reengageReady, terminalStages?}
export function fv3Decide(input){
  const {lead, steps:baseSteps={}, cfg=fv3Config({}), state=null, sends=[], enabledAt=null, now=Date.now(), tz='Asia/Kolkata', hasOrder=false, reengageReady=false, hasMeeting=false,
    proposal=null, meeting=null}=input;
  const trackTemplates=input.trackTemplates||input.proposalTemplates||{};
  const steps=fv3StepsForLead(baseSteps,cfg,lead);
  const stage=String(lead?.Stage||'');
  const lastCust=fv3LastCustomerMs(lead);
  // Stage tracks (Proposal Sent, Meeting Scheduled) replace the normal ladder. The proposal track is
  // timed from the proposal, the meeting track from the meeting's end — or from the customer's reply
  // since, whichever is later.
  const track=FV3_STAGE_TRACKS[stage]||null;
  const proposalTrack=!!track;
  const meetingTrack=stage===FV3_MEETING_STAGE;
  const meetingEnd=meeting?(ms(meeting.end_at)||(ms(meeting.start_at)?ms(meeting.start_at)+H:0)):0;
  const trackFrom=meetingTrack?meetingEnd:(stage===FV3_PROPOSAL_STAGE?ms(proposal?.at):0);
  const anchor=track?Math.max(trackFrom||0, lastCust||0)||null:lastCust;
  const out=(status, reason, text, extra={})=>({status, reason, text, next:null, steps:track?proposalRows(null):stepRows(null), cycle:anchor?new Date(anchor).toISOString():null, ...extra});
  const sorted=[...sends].sort((a, b)=>(ms(a.sent_at)||0)-(ms(b.sent_at)||0));
  const cycleSends=lastCust?sorted.filter(s=>(ms(s.sent_at)||0)>lastCust):[];
  const ladderSent=new Map(); cycleSends.filter(s=>(s.kind||'ladder')!=='reengage' && s.step<=5).forEach(s=>ladderSent.set(Number(s.step), s));
  const skip=parseSkip(state);
  const skipped=new Set(anchor && skip.cycle===new Date(anchor).toISOString() ? (skip.steps||[]).map(Number) : []);
  const proposalSent=new Map(); if(track) sorted.filter(s=>s.kind===track.kind && (ms(s.sent_at)||0)>anchor).forEach(s=>proposalSent.set(Number(s.step), s));
  const stepState={};
  function stepRows(nextStep){
    const rows=[];
    for(let s=1; s<=5; s++){
      const sent=ladderSent.get(s);
      rows.push({step:s, type:s<=2?'session':'template', label:fv3StepLabel(s, steps[s]),
        state:sent?'sent':(stepState[s]||(nextStep===s?'next':'upcoming')),
        sent_at:sent?.sent_at||null, replied_at:sent?.replied_at||null, variant:sent?.variant||null,
        due_at:stepState['due'+s]||null});
    }
    return rows;
  }
  function proposalRows(nextStep){
    return Object.entries(track.steps).map(([k, def])=>{
      const s=Number(k), sent=proposalSent.get(s);
      return {step:s, type:'template', label:def.label, state:sent?'sent':(stepState[s]||(nextStep===s?'next':'upcoming')),
        sent_at:sent?.sent_at||null, replied_at:sent?.replied_at||null, variant:sent?.variant||null, due_at:stepState['due'+s]||null};
    });
  }
  if(state?.delivery_hold) return out('paused','delivery_unknown','An earlier send needs delivery verification before any retry.');
  if(cfg.paused) return out('paused', 'account_paused', 'Follow-ups are paused for your account.');
  if(lead?.OptOut==='Yes') return out('stopped', 'opted_out', 'The customer opted out — no more follow-ups.');
  if(FV3_WON_STAGES.has(stage) || (hasOrder && cfg.exit_on_order)) return out('goal_reached', hasOrder&&!FV3_WON_STAGES.has(stage)?'ordered':'won', hasOrder&&!FV3_WON_STAGES.has(stage)?'Customer placed an order — sequence finished.':'Lead is won — sequence finished.');
  if(FV3_BOOKED_STAGES.has(stage)) return out('goal_reached', 'booked', 'Lead booked — sequence finished.');
  if(cfg.exit_stages.includes(stage)) return out('goal_reached', 'exit_stage', `Lead reached "${stage}" — sequence finished.`);
  // The team's own controls from the Leads page (POST /bulk).
  const manual=String(state?.manual||'');
  if(manual==='stopped') return out('stopped', 'manual_stop', `Stopped by your team${state?.manual_reason?` (${String(state.manual_reason).replace(/_/g, ' ')})`:''} — no more follow-ups.`);
  const pauseUntil=ms(state?.manual_until);
  if(manual==='paused' && (!pauseUntil || pauseUntil>now)) return out('paused', 'manual_pause', pauseUntil?`Paused by your team until ${fv3FmtLocal(pauseUntil, tz)}.`:'Paused by your team until someone resumes it.', pauseUntil?{paused_until:new Date(pauseUntil).toISOString()}:{});
  const enrolled=manual==='enrolled';
  if(lead?.Handover==='Yes' || stage==='human_handover') return out('human', 'human_handling', 'A person from your team is handling this chat — follow-ups are on hold.');
  // 🎯 Closing Mode (closing-mode.js) owns every follow-up of a lead with a quote in front of it, so
  // the lead never gets two sequences at once. The leads-table mirror says so; V3 resumes when it closes.
  if(['full','soft'].includes(String(lead?.ClosingMode||'').toLowerCase())) return out('paused', 'closing_mode', 'Closing Mode is following up this lead (it has a quote) — these follow-ups wait until it closes.');
  // Hospitality Pro's abandoned-inquiry recovery is already nudging this guest about their quote:
  // one sequence at a time, or the guest gets four nudges on day one (hospitality audit, Dec 2026).
  if(input.hospRecovery) return out('paused', 'hospitality_recovery', 'Hospitality Pro is following up this guest\'s quote — these follow-ups wait until it finishes.');
  // Meeting Scheduled: held only until the meeting has happened; then the after-meeting track runs.
  if(meetingTrack && meeting){
    if(meeting.outcome==='not_interested') return out('stopped', 'closed', 'Meeting outcome: not interested — no more follow-ups.');
    if(meeting.state==='pending' || (meeting.state==='scheduled' && (!meetingEnd || now<meetingEnd+30*60000)))
      return out('meeting', 'meeting_booked', 'A meeting is scheduled with this lead — the after-meeting follow-ups start once it has happened (meeting reminders still go out).');
  } else if(hasMeeting) return out('meeting', 'meeting_booked', 'A meeting is booked or agreed with this lead — follow-ups are on hold until its outcome is logged (meeting reminders still go out).');
  if(FV3_CLOSED_STAGES.has(stage) || input.terminalStages?.has?.(stage)) return out('stopped', 'closed', 'Lead is closed — no more follow-ups.');
  if(cfg.stop_not_interested && (FV3_NOT_INTERESTED_RE.test(stage) || FV3_NOT_INTERESTED_RE.test(String(lead?.Status||lead?.Disposition||''))))
    return out('stopped', 'not_interested', `Lead is marked "${stage||lead?.Status||lead?.Disposition}" — no more follow-ups.`);
  if(cfg.only_stages?.length && !track && !enrolled && !cfg.only_stages.some(x=>x.toLowerCase()===stage.toLowerCase()))
    return out('not_enrolled', 'stage_not_followed', `Follow-ups only go to leads at: ${cfg.only_stages.join(', ')}.`);
  // Settings → Stages & steps: this stage's follow-ups are switched off (a lead your team started by hand still gets them).
  if(!enrolled && fv3StageOff(cfg, stage)) return out('not_enrolled', 'stage_off', `Follow-ups are switched off for leads at "${stage||'new'}".`);
  const offSteps=fv3StepsOff(cfg, stage);
  const reengageOn=cfg.reengage_enabled && !offSteps.has(REENGAGE_STEP);
  const ownSteps=track?Object.keys(track.steps).map(Number):[1, 2, 3, 4, 5];
  if(!enrolled && ownSteps.every(s=>offSteps.has(s)) && !reengageOn)
    return out('not_enrolled', 'steps_off', `Every follow-up step is switched off${stage?` for "${stage}"`:''}.`);
  const created=ms(lead?.CreatedAt)||ms(lead?.Date);
  // A proposal sent by the team enrols the lead, whenever it came in — it is a deliberate ask for follow-ups.
  if(track && !cfg[track.cfgKey]) return out('stopped', track.reason+'_off', meetingTrack
    ? 'Meeting scheduled — after-meeting follow-ups are switched off, and normal follow-ups don\'t go to leads at this stage.'
    : 'Proposal sent — proposal follow-ups are switched off, and normal follow-ups don\'t go to leads with a proposal.');
  if(!proposalTrack && !enrolled && !cfg.include_existing_leads && ms(enabledAt) && (!created || created<ms(enabledAt))) return out('not_enrolled', 'existing_lead', 'Lead came in before Follow-up V3 was switched on, so it isn\'t enrolled.');
  if(!anchor) return out('not_enrolled', 'no_message', 'Waiting for the customer\'s first message.');
  const agentAt=ms(lead?.LastAgentMsgAt);
  let staffFloor=0;
  // The proposal itself is the team's last message — only a later one counts as "your team replied".
  if(agentAt && agentAt>anchor+(proposalTrack?10*60000:90000) && !sorted.some(s=>{ const t=ms(s.sent_at)||0; return agentAt>=t-60000 && agentAt<=t+5*60000; })){
    if(!cfg.staff_reply_hours) return out('agent_replied', 'agent_replied', 'Your team replied last — waiting for the customer.');
    staffFloor=agentAt+cfg.staff_reply_hours*H;
  }
  const sent30=sorted.filter(s=>(ms(s.sent_at)||0)>now-30*D).length;
  if(sent30>=cfg.lead_cap_30d) return out('capped', 'lead_cap', `This lead already got ${sent30} follow-ups in 30 days — taking a break.`);

  const lastSent=sorted.length?ms(sorted[sorted.length-1].sent_at):null;
  // "Send next step now" from the Leads page: the next step's waiting time is skipped (quiet hours,
  // the gap after the last send, the 24h session window and the 30-day cap still apply). Spent once
  // anything is sent after it, or after a day.
  const sendNowAt=ms(state?.send_now_at);
  const forceAt=sendNowAt && now-sendNowAt<D && !(lastSent && lastSent>=sendNowAt) ? sendNowAt : null;
  // Started by hand after the last send: one more round even if earlier ones went unanswered.
  const restarted=enrolled && ms(state?.manual_at) && (!lastSent || ms(state.manual_at)>lastSent);
  // Stop nagging a lead who never engages: once they've had max_unanswered follow-ups and have never
  // once replied to any of them, stop — unless they've since written back on their own (lastCust past
  // the last send), which is a fresh signal and resets the ladder above.
  if(cfg.max_unanswered && !restarted && !forceAt && sorted.length>=cfg.max_unanswered && !sorted.some(s=>s.replied_at) && !(lastSent && lastCust>lastSent))
    return out('stopped', 'no_engagement', `No reply to ${sorted.length} follow-ups — pausing outreach to this lead until they write back.`);

  const jitter=fv3JitterMs(lead?.Id, cfg.send_jitter_minutes);
  const gapFloor=(t)=>(lastSent?Math.max(t, lastSent+cfg.min_gap_hours*H):t)+jitter;
  // Pro objections: "talk to me next week" (fv3OnInbound → snooze_until) holds the sequence until then.
  const snoozeAt=cfg.pro_objections?ms(state?.snooze_until):null;
  const snooze=snoozeAt && lastCust && snoozeAt>lastCust ? snoozeAt : null;
  const deferUntil=Math.max(ms(state?.defer_until)||0, snooze||0)||null;
  const snoozeInfo=snooze && snooze>now ? {snooze_until:new Date(snooze).toISOString()} : {};
  // Smart send time: the lead's own usual hour; Pro falls back to the account's busiest hour.
  let prefHour=(cfg.smart_send_time||cfg.pro_smart_send)?fv3PreferredHour(state?.hours_json):null;
  if(prefHour===null && cfg.pro_smart_send && Number.isInteger(input.accountHour)) prefHour=input.accountHour;
  let pendingTemplate=null;
  if(track){
    const cycle=new Date(anchor).toISOString();
    for(const [k, def] of Object.entries(track.steps)){
      const s=Number(k);
      if(proposalSent.has(s)) continue;
      if(offSteps.has(s)){ stepState[s]='off'; continue; }
      if(skipped.has(s)){ stepState[s]='skipped'; continue; }
      if(!trackTemplates?.[s]){ stepState[s]='pending_template'; if(!pendingTemplate) pendingTemplate=s; continue; }
      const base=forceAt??(anchor+def.hours*H);
      if(!forceAt && now>base+STALE_TEMPLATE_HOURS*H){ stepState[s]='expired'; continue; }
      let due=fv3NextAllowedMs(Math.max(gapFloor(base), staffFloor), tz, cfg.quiet_start, cfg.quiet_end);
      if(prefHour!==null && !forceAt) due=fv3NextAllowedMs(fv3AlignToHour(due, tz, prefHour), tz, cfg.quiet_start, cfg.quiet_end);
      if(deferUntil && deferUntil>due) due=fv3NextAllowedMs(deferUntil, tz, cfg.quiet_start, cfg.quiet_end);
      stepState['due'+s]=new Date(due).toISOString();
      const next={step:s, kind:track.kind, type:'template', label:def.label, due_at:new Date(due).toISOString()};
      const isDue=due<=now;
      const nm=track.name.charAt(0).toUpperCase()+track.name.slice(1);
      return {status:isDue?'due':'scheduled', reason:isDue?'due':'scheduled',
        text:isDue?`${nm} (${def.label}) is going out now.`:`Next: ${def.label} — ${track.name}.`, next, steps:proposalRows(s), cycle, ...snoozeInfo};
    }
    if(pendingTemplate) return out('waiting_template', track.reason+'_template_pending', `${track.steps[pendingTemplate].label} is waiting for its WhatsApp template to be approved.`);
    // Proposal templates done — the Proposal Sent stage's own re-engage follows (below).
  }
  if(!proposalTrack) for(let s=1; s<=5; s++){
    const row=steps[s];
    if(ladderSent.has(s)) continue;
    if(offSteps.has(s)){ stepState[s]='off'; continue; }
    if(skipped.has(s)){ stepState[s]='skipped'; continue; }
    if(!row){ stepState[s]='not_set'; continue; }
    const isSession=s<=2;
    if(isSession && !String(row.message||'').trim() && !row.ai_mode){ stepState[s]='not_set'; continue; }
    if(!isSession && !String(row.template_name||'').trim()){ stepState[s]='pending_template'; if(!pendingTemplate) pendingTemplate=s; continue; }
    const thr=isSession?(Number(row.hours)||SESSION_THRESHOLD_DEFAULT[s]):TEMPLATE_THRESHOLD[s];
    let base=forceAt??(lastCust+thr*H);
    // A snooze past the day-1 template moves the whole day 1 / 3 / 7 run to start on that date.
    if(!isSession && snooze && !forceAt){ const firstTpl=lastCust+TEMPLATE_THRESHOLD[3]*H; if(snooze>firstTpl) base+=snooze-firstTpl; }
    let due=fv3NextAllowedMs(Math.max(gapFloor(base),staffFloor), tz, cfg.quiet_start, cfg.quiet_end);
    if(isSession){
      if(deferUntil && deferUntil>due) due=fv3NextAllowedMs(deferUntil, tz, cfg.quiet_start, cfg.quiet_end);
      // Smart send time+: nudge 2 also waits for the usual hour, when that still fits the 24h window.
      if(cfg.pro_smart_send && s===2 && prefHour!==null && !forceAt){
        const t=fv3NextAllowedMs(fv3AlignToHour(due, tz, prefHour), tz, cfg.quiet_start, cfg.quiet_end);
        if(t<lastCust+D-SESSION_WINDOW_MARGIN-30*60000) due=t;
      }
      if(due>=lastCust+D-SESSION_WINDOW_MARGIN || now>=lastCust+D-SESSION_WINDOW_MARGIN){ stepState[s]='expired'; continue; }
    } else {
      if(!forceAt && now>base+STALE_TEMPLATE_HOURS*H){ stepState[s]='expired'; continue; }
      if(prefHour!==null && !forceAt) due=fv3NextAllowedMs(fv3AlignToHour(due, tz, prefHour), tz, cfg.quiet_start, cfg.quiet_end);
      if(deferUntil && deferUntil>due) due=fv3NextAllowedMs(deferUntil, tz, cfg.quiet_start, cfg.quiet_end);
    }
    stepState['due'+s]=new Date(due).toISOString();
    const next={step:s, kind:'ladder', type:isSession?'session':'template', label:fv3StepLabel(s, row), due_at:new Date(due).toISOString()};
    const isDue=due<=now;
    return {status:isDue?'due':'scheduled', reason:isDue?'due':'scheduled',
      text:isDue?`Follow-up ${s} (${next.label}) is going out now.`:snoozeInfo.snooze_until?`Customer asked to talk later — next: follow-up ${s} (${next.label}).`:`Next: follow-up ${s} (${next.label}).`,
      next, steps:stepRows(s), cycle:new Date(lastCust).toISOString(), ...snoozeInfo};
  }
  // Ladder (or proposal templates) done for this silence — the stage's re-engage, if switched on.
  const doneReason=track?track.reason+'_done':'ladder_done';
  const doneText=track?`All ${track.name}s sent — no reply yet.`:'All follow-ups sent — no reply yet.';
  const reSends=sorted.filter(s=>s.kind==='reengage');
  const reAfterLast=reSends.filter(s=>(ms(s.sent_at)||0)>anchor);
  const stageNote=input.reengageStage?` for "${input.reengageStage}"`:'';
  if(reengageOn && reAfterLast.length<cfg.reengage_max){
    if(!reengageReady) return out(pendingTemplate?'waiting_template':'completed', pendingTemplate?'template_pending':doneReason,
      pendingTemplate?`Follow-up ${pendingTemplate} is waiting for its WhatsApp template to be approved.`:`${doneText.replace(/ — no reply yet\.$/,'')} — re-engage${stageNote} starts once its template is approved.`);
    const lastRe=reAfterLast.length?ms(reAfterLast[reAfterLast.length-1].sent_at):null;
    let due=forceAt??Math.max(anchor+cfg.reengage_after_days*D, lastRe?lastRe+cfg.reengage_after_days*D:0);
    due=Math.max(gapFloor(due),staffFloor);
    if(prefHour!==null && !forceAt) due=fv3AlignToHour(due, tz, prefHour);
    due=fv3NextAllowedMs(due, tz, cfg.quiet_start, cfg.quiet_end);
    if(deferUntil && deferUntil>due) due=fv3NextAllowedMs(deferUntil, tz, cfg.quiet_start, cfg.quiet_end);
    const next={step:REENGAGE_STEP, kind:'reengage', type:'template', label:input.reengageStage?`Re-engage · ${input.reengageStage}`:'Re-engage', due_at:new Date(due).toISOString()};
    const isDue=due<=now;
    return {status:isDue?'due':'scheduled', reason:isDue?'due':'reengage',
      text:isDue?`Re-engage message${stageNote} is going out now.`:`${track?`All ${track.name}s`:'All follow-ups'} sent with no reply — re-engage message${stageNote} ${reAfterLast.length+1} of ${cfg.reengage_max} is scheduled.`,
      next, steps:proposalTrack?proposalRows(null):stepRows(null), cycle:new Date(anchor).toISOString(), ...snoozeInfo};
  }
  if(pendingTemplate) return out('waiting_template', 'template_pending', `Follow-up ${pendingTemplate} is waiting for its WhatsApp template to be approved.`);
  if(track) return out('completed', doneReason, proposalSent.size?doneText:`No ${track.name} could go out in time (${meetingTrack?'the meeting was':'sent'} too long ago).`);
  return out('completed', 'ladder_done', ladderSent.size?doneText:'No follow-up could go out in this silence window (24h session closed or steps not set).');
}

// Plain-language reason + what to do about it, for the report's "Who isn't getting follow-ups".
export const FV3_REASON_INFO={
  due:{label:'Being followed up now', ok:true},
  scheduled:{label:'Next follow-up scheduled', ok:true},
  reengage:{label:'Re-engage message scheduled', ok:true},
  existing_lead:{label:'Came in before Follow-up V3 was switched on', fix:'Turn on "Also follow up leads from before V3" in Settings below.', setting:'include_existing_leads'},
  template_pending:{label:'Waiting for a WhatsApp template to be approved', fix:'Day 1/3/7 follow-ups need approved templates — use "Re-check templates" below, or pick an approved template for each step.'},
  ladder_done:{label:'All follow-ups sent, or the 24-hour chat window closed before one could go', fix:'Leads silent for more than 24 hours can only get template follow-ups — make sure the Day 1/3/7 templates are approved.'},
  meeting_booked:{label:'Meeting booked or agreed', ok:true},
  human_handling:{label:'Handed to your team (handover)', fix:'Follow-ups pause while a person handles the chat. Close the handover (or resolve the chat) when your team is done so follow-ups resume.'},
  agent_replied:{label:'Your team replied last', fix:'Follow-ups wait until the customer writes again — expected.'},
  ordered:{label:'Customer placed an order', ok:true},
  won:{label:'Lead is won', ok:true}, booked:{label:'Lead booked', ok:true}, exit_stage:{label:'Reached an exit stage', ok:true},
  closed:{label:'Lead is closed / lost', ok:true}, opted_out:{label:'Opted out', ok:true},
  no_engagement:{label:'Never replied to any follow-up', fix:'Outreach is paused for this lead until they message you. Raise "Stop after N unanswered follow-ups" in Settings to allow more.', setting:'max_unanswered'},
  not_interested:{label:'Marked not interested / supplier / personal', ok:true},
  stage_not_followed:{label:'Stage is not in "Only follow up these stages"', fix:'Add the stage in Settings below, or clear the list to follow up every stage.'},
  stage_off:{label:'Follow-ups are switched off for the lead\'s stage', fix:'Switch the stage back on in Settings → Stages & steps.'},
  steps_off:{label:'Every follow-up step is switched off for the lead\'s stage', fix:'Switch at least one step back on in Settings → Stages & steps.'},
  lead_cap:{label:'Already got the maximum follow-ups for 30 days', fix:'Raise "Max follow-ups per lead in 30 days" in Settings if you want more.'},
  no_message:{label:'Never messaged you', fix:'Follow-ups start after the customer\'s first message.'},
  account_paused:{label:'Follow-ups are paused', fix:'Press ▶ Resume.'},
  proposal_done:{label:'Proposal sent — all proposal follow-ups done', ok:true},
  proposal_template_pending:{label:'Proposal sent — waiting for a proposal template to be approved', fix:'The proposal day 1/3/7 templates are submitted automatically — use "Re-check templates" below.'},
  proposal_off:{label:'Proposal sent — proposal follow-ups are off', fix:'Turn on "Follow up sent proposals" in Settings below.', setting:'proposal_followups'},
  after_meeting_done:{label:'Meeting held — all after-meeting follow-ups done', ok:true},
  after_meeting_template_pending:{label:'Meeting held — waiting for an after-meeting template to be approved', fix:'The after-meeting day 1/3 templates are submitted automatically — use "Re-check templates" below.'},
  after_meeting_off:{label:'Meeting scheduled — after-meeting follow-ups are off', fix:'Turn on "Follow up after meetings" in Settings below.', setting:'meeting_followups'},
  manual_pause:{label:'Paused by your team', ok:true},
  manual_stop:{label:'Stopped by your team', ok:true},
  // Campaign builder (followup-v3-builder.js).
  custom_wait:{label:'In a campaign — waiting for the next step', ok:true},
  custom_scheduled:{label:'In a campaign — next message scheduled', ok:true},
  custom_action:{label:'In a campaign — running a step', ok:true},
  custom_action_done:{label:'In a campaign — step done', ok:true},
  custom_done:{label:'Campaign finished at this stage', ok:true},
  custom_replied:{label:'Replied during a campaign', ok:true},
  campaign_paused:{label:'Campaign paused', fix:'Resume the campaign (or the lead) in Follow-ups → Campaigns.'},
  custom_loop:{label:'Campaign has steps that can\'t run', fix:'Open the campaign in Follow-ups → Campaigns and add a wait between steps.'},
  closing_mode:{label:'Closing Mode is following up', ok:true},
  hospitality_recovery:{label:'Hospitality Pro is following up the quote', ok:true},
  delivery_unknown:{label:'Delivery needs verification',fix:'Check send attempts below. Verify the provider conversation before allowing a retry.'},
  unknown:{label:'Not checked yet', fix:'The 15-minute sweep hasn\'t evaluated these leads yet. If this stays for more than an hour, check Settings → Logs for "followup v3 sweep".'},
};
export function fv3CoverageRows(reasonRows, cfg={}){
  return (reasonRows||[]).map(r=>{
    const key=String(r.reason||'unknown'), info=FV3_REASON_INFO[key]||{label:key};
    const fixable=!info.ok && !(info.setting && cfg?.[info.setting]===true);
    return {reason:key, n:Number(r.n)||0, label:info.label, ok:!!info.ok, fix:fixable?(info.fix||''):'', setting:fixable?(info.setting||''):''};
  }).sort((a, b)=>(a.ok-b.ok)||(b.n-a.n));
}

// Which follow-up a reply counts for: only the most recent one, and only within the window.
export function fv3AttributeReply(sends, nowMs, attributionHours){
  if(!sends?.length) return null;
  const latest=[...sends].sort((a, b)=>(ms(b.sent_at)||0)-(ms(a.sent_at)||0))[0];
  if(latest.replied_at) return null;
  if(nowMs-(ms(latest.sent_at)||0)>attributionHours*H) return null;
  return latest;
}

// Meta / send error → what to do. Codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
export function fv3ErrorAction(code, message=''){
  const c=Number(code)||0, m=String(message||'');
  if(c===131049) return {kind:'defer', hours:24};                     // Meta held a marketing message (frequency cap)
  if(c===131047) return {kind:'skip'};                                // 24h window closed for a session message
  if(c===131050) return {kind:'stop_marketing'};                      // customer stopped marketing messages
  if(c===131026 || c===131021) return {kind:'skip'};                  // undeliverable / not on WhatsApp
  if(c===190 || c===10 || c===200 || c===131031 || c===132000 || c===132001 || c===132015 || c===132016 || /not configured|not connected/i.test(m)) return {kind:'client_error', hours:6};
  if(/no conversation yet|no phone number/i.test(m)) return {kind:'skip'};
  if(/wording guard/i.test(m)) return {kind:'skip'};
  return {kind:'retry'};
}
export function fv3FailureHint(code, message=''){
  const c=Number(code)||0, m=String(message||'');
  if(c===190) return {hint:'WhatsApp access token expired.', fix:'Reconnect WhatsApp in Settings → Channels.'};
  if(c===131049) return {hint:'Meta held the message to protect the customer\'s experience (marketing frequency limit).', fix:'Nothing to do — V3 retries a day later.'};
  if(c===132001 || c===132000) return {hint:'Template missing or its variables don\'t match.', fix:'Open Follow-up V3 → "Re-check templates", or pick another template for that step.'};
  if(c===131031 || c===132015 || c===132016) return {hint:'Template paused, disabled or the account is restricted.', fix:'Check WhatsApp Manager → Message templates and account quality.'};
  if(c===131050) return {hint:'Customer turned off marketing messages from your business.', fix:'Nothing to do — this lead won\'t get template follow-ups.'};
  if(c===131026) return {hint:'Message undeliverable (number not on WhatsApp or app outdated).', fix:'Check the number or reach the lead another way.'};
  if(c===131047) return {hint:'The 24-hour WhatsApp window closed before the message went out.', fix:'Nothing to do — the template steps take over.'};
  if(/not configured|not connected/i.test(m)) return {hint:'WhatsApp / Chatwoot connection missing.', fix:'Connect it in Settings → Channels.'};
  if(/no conversation yet/i.test(m)) return {hint:'Lead has no chat conversation yet.', fix:'Nothing to do.'};
  if(/wording guard/i.test(m)) return {hint:'Not sent: '+m.replace(/^.*?wording guard:\s*/i, ''), fix:'Edit the nudge wording in the Follow-up Engine (or turn the guard off in Follow-up V3 settings). The step is skipped for this lead.'};
  return {hint:'Send failed.', fix:'V3 retries automatically; if it keeps failing, check Settings → Channels.'};
}

// ── Template presets ─────────────────────────────────────────────────────────────────────────────
// One English set for every industry (wording stays generic so Meta approves it quickly); only the
// "interest" fallback changes per industry. Variables are never first or last in the body (Meta
// rejects that), and each ends with a STOP line the engine already understands (ENGINE_OPT_OUT_WORDS).
const INTEREST_FALLBACK={ecommerce:'the products you looked at', fashion:'the products you looked at', real_estate:'the property you asked about',
  travel:'your trip plans', hospitality:'your stay', education:'the course you asked about', higher_education:'the course you asked about',
  healthcare:'your appointment', ev_charging:'your EV charging enquiry', cleaning:'your cleaning enquiry'};
export function fv3InterestFallback(industry){ return INTEREST_FALLBACK[industry]||'your enquiry'; }
export const FV3_TEMPLATE_KINDS=['s3', 's4', 's5', 'reengage'];
const TEMPLATE_BODIES={
  s3:'Hi {{1}}, this is {{2}}. Just checking in about {{3}} — do you have any questions we can help with? Reply here and we will get back to you right away. Reply STOP to opt out.',
  s4:'Hello {{1}}, your request about {{3}} is still open with {{2}}. Would you like us to share the latest details or options? Just reply to this message. Reply STOP to opt out.',
  s5:'Hi {{1}}, one last note from {{2}}. If {{3}} is still on your mind, reply YES and our team will help you today. If now is not a good time, no worries at all. Reply STOP to opt out.',
  reengage:'Hi {{1}}, it has been a while since we last spoke at {{2}}. We have some new updates you may like. Reply to this message and we will share them with you. Reply STOP to opt out.',
  p1:'Hi {{1}}, this is {{2}}. Did you get a chance to go through {{3}} we shared with you? Happy to answer any questions or adjust anything you need. Reply STOP to opt out.',
  p2:'Hello {{1}}, just following up on {{2}} from {{3}}. If you would like changes to the items, quantities or terms, reply here and we will update it for you. Reply STOP to opt out.',
  p3:'Hi {{1}}, a final reminder from {{2}} about {{3}}. If you are ready to go ahead, reply YES and our team will confirm the next steps today. Reply STOP to opt out.',
  m1:'Hi {{1}}, thank you for your time with {{2}}. Do you have any questions about {{3}}, or shall we go ahead with the next step? Just reply to this message. Reply STOP to opt out.',
  m2:'Hello {{1}}, following up on your meeting with {{2}} about {{3}}. If anything is unclear or you would like another call, reply here and we will set it up. Reply STOP to opt out.',
};
const TEMPLATE_PARAMS={s3:['name', 'business', 'interest'], s4:['name', 'interest', 'business'], s5:['name', 'business', 'interest'], reengage:['name', 'business'],
  p1:['name', 'business', 'proposal'], p2:['name', 'proposal', 'business'], p3:['name', 'business', 'proposal'],
  m1:['name', 'business', 'interest'], m2:['name', 'business', 'interest']};
// A stage's re-engage wording, picked by what the stage is about (quote, proposal, visit/demo,
// payment, paperwork, qualifying); anything else names the stage. Placeholders: {{1}} name,
// {{2}} business, {{3}} what they asked about (or the proposal, for a proposal stage).
const STAGE_REENGAGE=[
  [/proposal/i, ['name','business','proposal'], ()=>'Hi {{1}}, this is {{2}}. It has been a while since we shared {{3}} with you. If your plans have changed, we can update it for you, just reply to this message. Reply STOP to opt out.'],
  [/meeting.?scheduled|meeting held|met\b/i, ['name','business','interest'], ()=>'Hi {{1}}, thank you again for your time with {{2}}. It has been a while since we met about {{3}}. If you would like to continue, reply here and we will pick up where we left off. Reply STOP to opt out.'],
  [/quot|estimate|offer|pricing|price/i, ['name','business','interest'], ()=>'Hi {{1}}, it has been a while since {{2}} sent you a quotation for {{3}}. Prices and availability may have changed, so reply here and we will share an updated one. Reply STOP to opt out.'],
  [/demo|visit|survey|drive|viewing|meeting|interview|appointment|consult|counsel/i, ['name','business','interest'], l=>`Hello {{1}}, {{2}} here. We never got to complete the ${l} for {{3}}. Would you like to pick a new time? Reply to this message and we will arrange it. Reply STOP to opt out.`],
  [/negotiat|payment|fee|advance|cart|checkout|finance|booking|deposit/i, ['name','business','interest'], l=>`Hi {{1}}, your ${l} with {{2}} for {{3}} is still open. If you would like to go ahead, reply here and we will help you finish it today. Reply STOP to opt out.`],
  [/document|application|processing|sample|install|dates|profile|kyc/i, ['name','business','interest'], l=>`Hello {{1}}, this is {{2}}. Your request for {{3}} is still at the ${l} step. Reply to this message and we will help you with what is needed to move ahead. Reply STOP to opt out.`],
  [/qualif|needs|interest|screen|contact|follow/i, ['name','business','interest'], ()=>'Hi {{1}}, it has been a while since you spoke to {{2}} about {{3}}. We have new options that may suit you, so reply here and we will share them. Reply STOP to opt out.'],
];
export function fv3StageReengagePreset(stage, label, {industry='', businessName='Our team'}={}){
  const l=String(label||titleCase(stage)).replace(/[^A-Za-z0-9 &/-]+/g,' ').replace(/\s+/g,' ').trim().toLowerCase().slice(0,30)||'next';
  const hit=STAGE_REENGAGE.find(([re])=>re.test(`${stage} ${label}`));
  const [, params, body]=hit||[null, ['name','business','interest'], x=>`Hi {{1}}, this is {{2}}. Your enquiry about {{3}} is still at the ${x} step with us. Reply to this message whenever you are ready and we will help you take the next step. Reply STOP to opt out.`];
  const sample={name:'Asha', business:String(businessName||'Our team').slice(0, 40), interest:fv3InterestFallback(industry), proposal:'the proposal'};
  return {kind:fv3ReengageKind(stage), body:body(l), params, category:'MARKETING', language:'en', example:params.map(p=>sample[p]), stage, label};
}
export function fv3TemplatePreset(kind, {industry='', businessName='Our team'}={}){
  const body=TEMPLATE_BODIES[kind]; if(!body) return null;
  const params=TEMPLATE_PARAMS[kind];
  const sample={name:'Asha', business:String(businessName||'Our team').slice(0, 40), interest:fv3InterestFallback(industry), proposal:'the proposal'};
  return {kind, body, params, category:'MARKETING', language:'en', example:params.map(p=>sample[p])};
}
// ── The merchant's own templates (Follow-ups → Settings → My templates) ──────────────────────────
// Written in the app, submitted to WhatsApp for approval on the client's WABA (kind custom_<slug>,
// name lv_<slug>), then picked for any step: day 1/3/7 or re-engage, for every stage or one stage.
// {{1}}…{{5}} are filled at send time from the lead: name, business, interest or proposal.
export const FV3_CUSTOM_MAX=30;
export const FV3_PARAM_VALUES=['name', 'business', 'interest', 'proposal'];
export const FV3_PENDING_STATUSES=new Set(['PENDING', 'IN_APPEAL', 'NOT_FOUND', 'UNKNOWN']);
// KMC's Message Library messages (kmc-templates.js) don't count towards the limit.
const isLibraryKind=k=>/^custom_kmc_[a-z_]+_\d+_(en|ml)$/.test(k);
export const fv3IsCustomKind=k=>/^custom_[a-z0-9_]+$/.test(String(k||''));
export function fv3CustomTemplate(input, {industry='', businessName='Our team'}={}){
  const label=String(input?.label||'').replace(/\s+/g, ' ').trim().slice(0, 60);
  if(!label) return {error:'Give the template a name.'};
  const slug=fv3StageSlug(input?.name||label).slice(0, 40).replace(/_+$/, '');
  if(!slug || !/[a-z]/.test(slug)) return {error:'The name needs at least one letter (a-z).'};
  const body=String(input?.body||'').replace(/\r\n?/g, '\n').trim();
  if(body.length<10) return {error:'Write the message (at least 10 characters).'};
  if(body.length>1024) return {error:'WhatsApp allows at most 1024 characters in a template message.'};
  if(/\{\{(?!\s*\d+\s*\}\})[^}]*\}\}/.test(body)) return {error:'Use numbered variables like {{1}}, not words inside {{ }}.'};
  if(/\n{3,}/.test(body)) return {error:'WhatsApp rejects more than one empty line in a row.'};
  const nums=[...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(m=>Number(m[1]));
  const n=nums.length?Math.max(...nums):0;
  if(n>5) return {error:'Use at most 5 variables ({{1}} to {{5}}).'};
  for(let i=1; i<=n; i++) if(!nums.includes(i)) return {error:`Variables must be numbered in order: {{${i}}} is missing.`};
  if(/^\{\{\s*\d+\s*\}\}/.test(body) || /\{\{\s*\d+\s*\}\}[\s.!?]*$/.test(body)) return {error:'WhatsApp rejects a message that starts or ends with a variable: add words before and after it.'};
  const raw=Array.isArray(input?.params)?input.params:[];
  const params=Array.from({length:n}, (_, i)=>FV3_PARAM_VALUES.includes(raw[i])?raw[i]:(['name', 'business', 'interest'][i]||'interest'));
  const category=String(input?.category||'').toUpperCase()==='UTILITY'?'UTILITY':'MARKETING';
  const language=String(input?.language||'en').trim()||'en';
  if(!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) return {error:'Language must be a WhatsApp language code such as en, en_US, hi or ml.'};
  const sample={name:'Asha', business:String(businessName||'Our team').slice(0, 40), interest:fv3InterestFallback(industry), proposal:'the proposal'};
  return {kind:'custom_'+slug, name:'lv_'+slug, label, body:body.replace(/\{\{\s*(\d+)\s*\}\}/g, '{{$1}}'), params, category, language, example:params.map(p=>sample[p]), custom:true};
}
// Where a template is used: global steps 3-5 (the ladder), the generic re-engage, stage sequences.
export function fv3TemplateUses(name, {cfg={}, steps={}}={}){
  const out=[];
  if(!name) return out;
  for(const s of [3, 4, 5]){
    if(steps[s]?.template_name===name) out.push({stage:'', step:s});
    if(steps[s]?.template_name_b===name) out.push({stage:'', step:s, variant:'B'});
  }
  if(cfg.reengage_template?.template_name===name) out.push({stage:'', step:REENGAGE_STEP});
  for(const [stage, seq] of Object.entries(cfg.stage_sequences||{})){
    for(const s of [3, 4, 5]) if(seq?.[s]?.template_name===name) out.push({stage, step:s});
    if(seq?.reengage?.template_name===name) out.push({stage, step:REENGAGE_STEP});
  }
  return out;
}
export function fv3TemplateName(kind, attempt=1){ return `lv_followup_${kind}`+(attempt>1?`_v${attempt}`:''); }
function cleanParam(v, fallback){ const t=String(v||'').replace(/\s+/g, ' ').trim().slice(0, 60); return t||fallback; }
export function fv3TemplateParams(params, lead, c, industry){
  const first=String(lead?.Name||'').trim().split(/\s+/)[0];
  const values={name:cleanParam(first, 'there'), business:cleanParam(c?.client_name, 'our team'), interest:cleanParam(lead?.InterestedProduct, fv3InterestFallback(industry)),
    proposal:lead?.ProposalTitle?cleanParam(`our proposal "${String(lead.ProposalTitle).replace(/["{}]/g, '')}"`, 'the proposal'):'the proposal'};
  return (params||[]).map(p=>values[p]??'');
}

// Session-step presets (nudges 1-2), {name}/{product}/{business} filled at send time.
export const FV3_SESSION_PRESETS={
  1:{a:'Hi {name}, just checking in — did you get everything you needed? Happy to help with any questions 😊',
     b:'Hi {name}, anything else you\'d like to know about {product}? Just reply here and I\'ll help right away.'},
  2:{a:'Hi {name}, quick follow-up on {product}. Would you like me to share more details or the next steps?',
     b:'Hi {name}, still thinking it over? Tell me what matters most to you and I\'ll point you to the best option.'},
};
// Hospitality (industry 'hospitality' or the Hospitality module on): about the stay, not "the product"
// — the guest already gave dates and guest counts, so the nudge offers the next step instead of
// asking again (hospitality audit, Dec 2026). Templates (steps 3-5) stay the generic approved ones.
export const FV3_SESSION_PRESETS_HOSPITALITY={
  1:{a:'Hi {name}! 🌿 Just checking in — shall we go ahead and check availability for your dates, or would you like the room and package details again?',
     b:'Hi {name}, any questions about your stay with {business}? Reply here and we\'ll help right away 😊'},
  2:{a:'Hi {name}, rooms for your dates are still open but weekends fill up fast. Would you like us to hold one for you? Just reply YES.',
     b:'Hi {name}, still planning your stay? Tell us what matters most — view, pool, budget — and we\'ll suggest the best room.'},
};
export function fv3SessionPresets(c){
  return c && (c.industry==='hospitality' || c.hospitality_enabled==='Yes') ? FV3_SESSION_PRESETS_HOSPITALITY : FV3_SESSION_PRESETS;
}

// ── Report (pure) ───────────────────────────────────────────────────────────────────────────────
const pct=(a, b)=>b?Math.round(a/b*1000)/10:0;
export function fv3BuildReport(rows, {tz='Asia/Kolkata', now=Date.now(), weeks=8, ladder={}}={}){
  const totals={sent:0, replied:0, converted:0, revenue:0, opted_out:0, leads:new Set(), reengaged:new Set()};
  const steps={};
  const heat=Array.from({length:7}, ()=>Array(24).fill(0));
  const weekStart=(t)=>{ const d=new Date(t); const day=(d.getUTCDay()+6)%7; return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()-day); };
  const thisWeek=weekStart(now);
  const trend=[]; for(let i=weeks-1; i>=0; i--) trend.push({week_start:new Date(thisWeek-i*7*D).toISOString().slice(0, 10), sent:0, replied:0, converted:0});
  for(const r of rows||[]){
    const sentMs=ms(r.sent_at); if(!sentMs) continue;
    const st=Number(r.step), key=(r.kind==='reengage'||st===REENGAGE_STEP)?REENGAGE_STEP:st;
    const s=steps[key]||(steps[key]={step:key, label:fv3StepLabel(key, ladder[key]), sent:0, replied:0, converted:0, revenue:0, opted_out:0, variants:{}});
    const v=s.variants[r.variant||'A']||(s.variants[r.variant||'A']={variant:r.variant||'A', sent:0, replied:0});
    s.sent++; v.sent++; totals.sent++; totals.leads.add(r.lead_id);
    if(r.replied_at){ s.replied++; v.replied++; totals.replied++; totals.reengaged.add(r.lead_id);
      const rp=fv3LocalParts(ms(r.replied_at)||sentMs, tz); heat[rp.dow][rp.hour]++; }
    if(r.converted_at){ s.converted++; totals.converted++; const rev=Number(r.revenue)||0; s.revenue+=rev; totals.revenue+=rev; }
    if(r.opted_out_at){ s.opted_out++; totals.opted_out++; }
    const w=trend.find(x=>x.week_start===new Date(weekStart(sentMs)).toISOString().slice(0, 10));
    if(w){ w.sent++; if(r.replied_at) w.replied++; if(r.converted_at) w.converted++; }
  }
  const stepList=Object.values(steps).sort((a, b)=>a.step-b.step).map(s=>{
    const optRate=pct(s.opted_out, s.sent);
    return {...s, reply_rate:pct(s.replied, s.sent), conversion_rate:pct(s.converted, s.sent), opt_out_rate:optRate,
      health:s.sent<10?'new':optRate>5?'bad':optRate>2?'watch':'good',
      variants:Object.values(s.variants).map(v=>({...v, reply_rate:pct(v.replied, v.sent)})).sort((a, b)=>a.variant.localeCompare(b.variant))};
  });
  let best=null; heat.forEach((row, d)=>row.forEach((n, h)=>{ if(n>0 && (!best || n>best.replies)) best={dow:d, hour:h, replies:n}; }));
  return {
    totals:{sent:totals.sent, replied:totals.replied, reply_rate:pct(totals.replied, totals.sent), converted:totals.converted,
      revenue:Math.round(totals.revenue*100)/100, opted_out:totals.opted_out, opt_out_rate:pct(totals.opted_out, totals.sent),
      leads_contacted:totals.leads.size, leads_reengaged:totals.reengaged.size},
    steps:stepList, trend, heatmap:heat, best_slot:best,
  };
}

// ── Storage ──────────────────────────────────────────────────────────────────────────────────────
const SCHEMA=[
  `CREATE TABLE IF NOT EXISTS followup_v3_jobs (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, cycle TEXT NOT NULL, step INTEGER NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(client_id,lead_id,cycle,step))`,
  `CREATE TABLE IF NOT EXISTS followup_v3_settings (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, enabled_at TEXT, config TEXT NOT NULL DEFAULT '{}', industry TEXT NOT NULL DEFAULT '', maint_at TEXT, last_digest_at TEXT, last_setup TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS followup_v3_leads (lead_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', next_step INTEGER, next_due_at TEXT, lead_name TEXT NOT NULL DEFAULT '', skip_json TEXT NOT NULL DEFAULT '{}', defer_until TEXT, retries INTEGER NOT NULL DEFAULT 0, hours_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_followup_v3_leads_client ON followup_v3_leads(client_id, next_due_at)`,
  `CREATE TABLE IF NOT EXISTS followup_v3_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'en', status TEXT NOT NULL DEFAULT 'PENDING', params TEXT NOT NULL DEFAULT '[]', attempt INTEGER NOT NULL DEFAULT 1, error TEXT NOT NULL DEFAULT '', submitted_at TEXT NOT NULL, checked_at TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_followup_v3_templates_kind ON followup_v3_templates(client_id, kind)`,
  `CREATE TABLE IF NOT EXISTS followup_sends (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, step INTEGER NOT NULL, variant TEXT NOT NULL, sent_at TEXT NOT NULL, replied_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS followup_send_failures (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, step INTEGER NOT NULL, error_message TEXT NOT NULL DEFAULT '', error_code INTEGER, source TEXT NOT NULL DEFAULT 'cron', failed_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS followup_v3_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, quote_no TEXT NOT NULL, items_json TEXT NOT NULL DEFAULT '[]', total REAL, currency TEXT NOT NULL DEFAULT '', via TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_followup_v3_quotes_lead ON followup_v3_quotes(client_id, lead_id, created_at)`,
  // Who did what from the Leads page (shown on the lead's timeline).
  `CREATE TABLE IF NOT EXISTS followup_v3_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', by_email TEXT NOT NULL DEFAULT '', at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_followup_v3_actions_lead ON followup_v3_actions(client_id, lead_id, at)`,
];
const SEND_COLUMNS=[
  `ALTER TABLE followup_sends ADD COLUMN v3 INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE followup_sends ADD COLUMN kind TEXT NOT NULL DEFAULT 'ladder'`,
  `ALTER TABLE followup_sends ADD COLUMN lead_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE followup_sends ADD COLUMN converted_at TEXT`,
  `ALTER TABLE followup_sends ADD COLUMN revenue REAL`,
  `ALTER TABLE followup_sends ADD COLUMN opted_out_at TEXT`,
  `ALTER TABLE followup_v3_settings ADD COLUMN sweep_lock_until TEXT`,
  `ALTER TABLE followup_v3_settings ADD COLUMN last_run_at TEXT`,
  `ALTER TABLE followup_v3_settings ADD COLUMN last_success_at TEXT`,
  `ALTER TABLE followup_v3_settings ADD COLUMN last_check_at TEXT`,
  `ALTER TABLE followup_v3_settings ADD COLUMN last_error TEXT`,
  `ALTER TABLE followup_v3_settings ADD COLUMN last_result TEXT`,
  `ALTER TABLE followup_sends ADD COLUMN provider_message_id TEXT`,
  `ALTER TABLE followup_sends ADD COLUMN delivery_status TEXT DEFAULT 'accepted'`,
  `ALTER TABLE followup_sends ADD COLUMN delivered_at TEXT`,
  `ALTER TABLE followup_sends ADD COLUMN read_at TEXT`,
  `ALTER TABLE followup_sends ADD COLUMN delivery_error TEXT`,
  // Pro add-ons: the latest customer message (objection / snooze / language) and a snooze date.
  `ALTER TABLE followup_v3_leads ADD COLUMN last_text TEXT`,
  `ALTER TABLE followup_v3_leads ADD COLUMN last_lang TEXT`,
  `ALTER TABLE followup_v3_leads ADD COLUMN snooze_until TEXT`,
  // Leads page controls (POST /bulk): the team's own pause / stop / start, and "send next step now".
  `ALTER TABLE followup_v3_leads ADD COLUMN manual TEXT`,
  `ALTER TABLE followup_v3_leads ADD COLUMN manual_until TEXT`,
  `ALTER TABLE followup_v3_leads ADD COLUMN manual_reason TEXT`,
  `ALTER TABLE followup_v3_leads ADD COLUMN manual_by TEXT`,
  `ALTER TABLE followup_v3_leads ADD COLUMN manual_at TEXT`,
  `ALTER TABLE followup_v3_leads ADD COLUMN send_now_at TEXT`,
  // My templates: the wording the merchant wrote (and our own presets), shown and edited in Settings.
  `ALTER TABLE followup_v3_templates ADD COLUMN body TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE followup_v3_templates ADD COLUMN label TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE followup_v3_templates ADD COLUMN category TEXT NOT NULL DEFAULT 'MARKETING'`,
];
const schemaReady=new WeakMap();
export async function fv3EnsureSchema(env){
  if(!env?.DB) return false;
  const p=onceForKey(schemaReady, env.DB, ()=>(async()=>{
      for(const sql of SCHEMA) await env.DB.prepare(sql).run();
      for(const sql of SEND_COLUMNS){ try{ await env.DB.prepare(sql).run(); }catch(e){ if(!/duplicate column/i.test(String(e?.message))) throw e; } }
      await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_followup_sends_client_sent ON followup_sends(client_id, sent_at)`).run();
      await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_followup_sends_provider ON followup_sends(provider_message_id)`).run();
      await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_followup_v3_jobs_status ON followup_v3_jobs(client_id,status)`).run();
      return true;
    })().catch(()=>{ schemaReady.delete(env.DB); return false; }));
  return p;
}

export async function fv3GetSettings(env, clientId){
  if(!await fv3EnsureSchema(env)) return null;
  const row=await env.DB.prepare(`SELECT * FROM followup_v3_settings WHERE client_id=?`).bind(Number(clientId)).first().catch(()=>null);
  if(!row) return {client_id:Number(clientId), enabled:false, enabled_at:null, cfg:fv3Config({}), industry:'', row:null};
  let lastSetup={}; try{ lastSetup=JSON.parse(row.last_setup||'{}'); }catch(e){}
  return {client_id:row.client_id, enabled:!!row.enabled, enabled_at:row.enabled_at, cfg:fv3Config(row.config), industry:row.industry||'', last_setup:lastSetup, row};
}
// Cheap check used by the classic cron, the Durable Object and the engine webhook.
export async function fv3IsEnabled(env, clientId){
  try{
    if(!env?.DB || !Number(clientId)) return false;
    const row=await env.DB.prepare(`SELECT enabled FROM followup_v3_settings WHERE client_id=?`).bind(Number(clientId)).first();
    return !!row?.enabled;
  }catch(e){ return false; } // table not created yet → V3 has never been switched on
}
export async function fv3SaveSettings(env, clientId, {enabled, config, industry}={}){
  await fv3EnsureSchema(env);
  const cur=await fv3GetSettings(env, clientId);
  const now=new Date().toISOString();
  const nextEnabled=enabled===undefined?cur.enabled:!!enabled;
  const nextCfg=config===undefined?cur.cfg:fv3Config({...cur.cfg, ...config});
  const enabledAt=cur.enabled_at||(nextEnabled?now:null);
  await env.DB.prepare(`INSERT INTO followup_v3_settings (client_id, enabled, enabled_at, config, industry, updated_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(client_id) DO UPDATE SET enabled=excluded.enabled, enabled_at=excluded.enabled_at, config=excluded.config, industry=excluded.industry, updated_at=excluded.updated_at`)
    .bind(Number(clientId), nextEnabled?1:0, enabledAt, JSON.stringify(nextCfg), String(industry??cur.industry??''), now).run();
  return {...cur, enabled:nextEnabled, enabled_at:enabledAt, cfg:nextCfg, industry:String(industry??cur.industry??'')};
}

function clientTz(c){
  try{ const b=typeof c?.bot_config==='string'?JSON.parse(c.bot_config||'{}'):(c?.bot_config||{}); return b?.timezone||'Asia/Kolkata'; }
  catch(e){ return 'Asia/Kolkata'; }
}
async function ladderRows(env, clientId){
  const {results}=await env.DB.prepare(`SELECT * FROM followup_ladder_steps WHERE client_id=?`).bind(Number(clientId)).all().catch(()=>({results:[]}));
  const steps={}; (results||[]).forEach(r=>{ steps[r.step]=r; });
  return steps;
}
async function templateRows(env, clientId){
  const {results}=await env.DB.prepare(`SELECT * FROM followup_v3_templates WHERE client_id=?`).bind(Number(clientId)).all().catch(()=>({results:[]}));
  return results||[];
}
// Approved template names (ours and My templates) — suggestions for the stage editors' template fields.
async function approvedNames(env, clientId){ return (await templateRows(env, clientId)).filter(t=>t.status==='APPROVED').map(t=>t.name).sort(); }
function reengageTemplate(templates){ return templates.find(t=>t.kind==='reengage' && t.status==='APPROVED')||null; }

// ── Setup: seed the ladder, submit / poll / attach templates ─────────────────────────────────────
async function ensureLadderTable(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS followup_ladder_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, step INTEGER NOT NULL, type TEXT NOT NULL, hours INTEGER, days INTEGER, message TEXT NOT NULL DEFAULT '', template_name TEXT NOT NULL DEFAULT '', template_language TEXT NOT NULL DEFAULT 'en_US', template_category TEXT NOT NULL DEFAULT 'MARKETING', template_body_vars INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`).run();
  await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_followup_ladder_steps_unique ON followup_ladder_steps(client_id, step)`).run();
  for(const sql of [
    `ALTER TABLE followup_ladder_steps ADD COLUMN message_b TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE followup_ladder_steps ADD COLUMN template_name_b TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE followup_ladder_steps ADD COLUMN template_language_b TEXT NOT NULL DEFAULT 'en_US'`,
    `ALTER TABLE followup_ladder_steps ADD COLUMN template_category_b TEXT NOT NULL DEFAULT 'MARKETING'`,
    `ALTER TABLE followup_ladder_steps ADD COLUMN template_body_vars_b INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE followup_ladder_steps ADD COLUMN ai_mode INTEGER NOT NULL DEFAULT 0`,
  ]) await env.DB.prepare(sql).run().catch(()=>null);
}
async function aiVariantB(env, deps, c, messageA){
  if(!deps.ai) return null;
  const sys=`You write WhatsApp follow-up messages for "${c?.client_name||'a business'}". Rewrite the message below with a different angle (e.g. a helpful question instead of a check-in). Keep it to 1-2 short, friendly sentences, keep the {name} placeholder exactly as written, no quotes, no greeting like "Dear".`;
  const out=await deps.ai(env, c, sys, messageA, {temperature:0.8, maxOutputTokens:120, caller:'followup-v3-variant'}).catch(()=>null);
  const t=String(out||'').trim().replace(/^["']|["']$/g, '');
  return t && t.length<=400 && /\{name\}/i.test(t) ? t : null;
}
async function graph(url, opts){
  const r=await fetch(url, opts);
  const data=await r.json().catch(()=>({}));
  return {ok:r.ok, status:r.status, data};
}
export {submitTemplate as fv3SubmitTemplate, templateRows as fv3TemplateRows};
async function submitTemplate(env, creds, clientId, kind, preset, attempt){
  const name=preset.name?(attempt>1?`${preset.name}_v${attempt}`:preset.name):fv3TemplateName(kind, attempt);
  const now=new Date().toISOString();
  const res=await graph(`https://graph.facebook.com/v21.0/${creds.waba_id}/message_templates`, {
    method:'POST', headers:{Authorization:`Bearer ${creds.wa_token}`, 'Content-Type':'application/json'},
    body:JSON.stringify({name, category:preset.category, language:preset.language,
      components:[{type:'BODY', text:preset.body, ...(preset.params?.length?{example:{body_text:[preset.example]}}:{})}]}),
  });
  // "Already exists" means our own earlier submit for the automatic templates; for the merchant's own
  // template it's someone else's template of that name, so it's an error they fix by renaming.
  const exists=/already exists|2388023|2388024/i.test(JSON.stringify(res.data?.error||{}));
  const ours=exists && !preset.custom;
  const status=res.ok?String(res.data?.status||'PENDING').toUpperCase():(ours?'PENDING':'ERROR');
  const error=res.ok||ours?'':exists?'A template with this name already exists in your WhatsApp account. Pick another name.'
    :String(res.data?.error?.error_user_msg||res.data?.error?.message||('HTTP '+res.status)).slice(0, 300);
  await env.DB.prepare(`INSERT INTO followup_v3_templates (client_id, kind, name, language, status, params, attempt, error, submitted_at, checked_at, body, label, category) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(client_id, kind) DO UPDATE SET name=excluded.name, language=excluded.language, status=excluded.status, params=excluded.params, attempt=excluded.attempt, error=excluded.error, submitted_at=excluded.submitted_at, checked_at=excluded.checked_at,
      body=excluded.body, label=excluded.label, category=excluded.category`)
    .bind(Number(clientId), kind, name, preset.language, status, JSON.stringify(preset.params), attempt, error, now, now, String(preset.body||''), String(preset.label||''), String(preset.category||'MARKETING')).run();
  return {kind, name, status, error};
}
export async function pollTemplate(env, creds, t){
  const res=await graph(`https://graph.facebook.com/v21.0/${creds.waba_id}/message_templates?name=${encodeURIComponent(t.name)}&fields=name,status,language,rejected_reason,components&limit=20`, {headers:{Authorization:`Bearer ${creds.wa_token}`}});
  if(!res.ok) throw new Error('Template verification failed: HTTP '+res.status);
  const hit=(res.data?.data||[]).find(x=>x.name===t.name && (!x.language || x.language===t.language));
  if(!hit) return {...t,status:'NOT_FOUND',error:'Template not found for this WhatsApp account/language'};
  const status=String(hit.status||t.status).toUpperCase();
  const error=status==='REJECTED'?String(hit.rejected_reason||'Rejected by Meta').slice(0, 300):'';
  if(t.id) await env.DB.prepare(`UPDATE followup_v3_templates SET status=?, error=?, checked_at=? WHERE id=?`).bind(status, error, new Date().toISOString(), t.id).run();
  // How many {{n}} the approved BODY has — a merchant's own template is sent with exactly that many.
  const bodyText=String((hit.components||[]).find(x=>String(x?.type||'').toUpperCase()==='BODY')?.text||'');
  const vars=Math.max(0, ...[...bodyText.matchAll(/\{\{(\d+)\}\}/g)].map(m=>Number(m[1])));
  return {...t, status, error, vars};
}
// A template's approval status. Meta first (pollTemplate, with the account's stored business
// account ID); when Meta refuses that lookup — a wrong or unauthorised ID, the "Unsupported post
// request. Object with ID … does not exist" error — the WhatsApp inbox's own synced template list
// (Chatwoot, the list on the Templates page; deps.inboxTemplates) answers instead.
// → {status, vars, via:'meta'|'inbox'}; throws only when neither source can answer.
export async function fv3VerifyTemplate(env, deps, c, creds, {name, language='en', inboxId=''}, cache=null){
  let metaErr=null;
  if(creds?.waba_id && creds?.wa_token){
    try{ const t=await pollTemplate(env, creds, {name, language, status:'UNKNOWN'}); return {status:t.status, vars:t.vars, error:t.error||'', via:'meta'}; }
    catch(e){ metaErr=e; }
  }
  if(!deps?.inboxTemplates) throw metaErr||new Error('WhatsApp API credentials missing');
  const key='inbox:'+(inboxId||'');
  let list=cache?.get(key);
  if(!list){ list=deps.inboxTemplates(c, inboxId).catch(()=>null); cache?.set(key, list); }
  list=await list;
  if(!Array.isArray(list)) throw metaErr||new Error('Template verification failed');
  const same=list.filter(x=>x?.name===name);
  const hit=same.find(x=>!x.language || x.language===language);
  if(!hit) return {status:'NOT_FOUND', vars:0, error:same.length?`Approved in ${same.map(x=>x.language).join(', ')}, not ${language}`:'Template not found for this WhatsApp account/language', via:'inbox'};
  const body=String((hit.components||[]).find(x=>String(x?.type||'').toUpperCase()==='BODY')?.text||'');
  const vars=Math.max(0, ...[...body.matchAll(/\{\{(\d+)\}\}/g)].map(m=>Number(m[1])));
  return {status:String(hit.status||'UNKNOWN').toUpperCase(), vars, error:String(hit.rejected_reason||''), via:'inbox'};
}
async function attachTemplate(env, clientId, step, t){
  const params=(()=>{ try{ return JSON.parse(t.params||'[]'); }catch(e){ return []; } })();
  const now=new Date().toISOString();
  const row=await env.DB.prepare(`SELECT template_name FROM followup_ladder_steps WHERE client_id=? AND step=?`).bind(Number(clientId), step).first();
  if(!row){
    await env.DB.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, days, message, template_name, template_language, template_category, template_body_vars, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(Number(clientId), step, 'template', TEMPLATE_THRESHOLD[step], null, '', t.name, t.language, 'MARKETING', params.length, now).run();
    return true;
  }
  if(String(row.template_name||'').trim()) return false; // the merchant picked their own — keep it
  await env.DB.prepare(`UPDATE followup_ladder_steps SET template_name=?, template_language=?, template_category='MARKETING', template_body_vars=?, updated_at=? WHERE client_id=? AND step=?`)
    .bind(t.name, t.language, params.length, now, Number(clientId), step).run();
  return true;
}

// Idempotent: safe to run on every switch-on, from the "Re-check" button, and hourly from the cron.
export async function fv3Setup(env, deps, c, settings, {resubmit=false}={}){
  await fv3EnsureSchema(env); await ensureLadderTable(env);
  const cid=Number(c.Id), cfg=settings.cfg, now=new Date().toISOString();
  const report={session:{}, templates:{}, whatsapp:'connected', chatwoot:!!(c.chatwoot_base&&c.chatwoot_account_id&&c.chatwoot_token)};
  const steps=await ladderRows(env, cid);
  // Nudges 1-2: keep whatever the merchant wrote; fill only what's empty.
  for(const s of [1, 2]){
    const row=steps[s], preset=fv3SessionPresets(c)[s];
    if(!row){
      const b=cfg.ai_variant_b?(await aiVariantB(env, deps, c, preset.a))||preset.b:'';
      await env.DB.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, days, message, message_b, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
        .bind(cid, s, 'session', SESSION_THRESHOLD_DEFAULT[s], null, preset.a, b, now).run();
      report.session[s]='created';
    } else {
      const fill={};
      if(!String(row.message||'').trim() && !row.ai_mode) fill.message=preset.a;
      if(cfg.ai_variant_b && !String(row.message_b||'').trim()) fill.message_b=(await aiVariantB(env, deps, c, fill.message||row.message||preset.a))||preset.b;
      const keys=Object.keys(fill);
      if(keys.length){
        await env.DB.prepare(`UPDATE followup_ladder_steps SET ${keys.map(k=>k+'=?').join(', ')}, updated_at=? WHERE client_id=? AND step=?`).bind(...keys.map(k=>fill[k]), now, cid, s).run();
        report.session[s]='filled';
      } else report.session[s]='kept';
    }
  }
  for(const s of [3, 4, 5]) if(!steps[s]){
    await env.DB.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, days, message, updated_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(cid, s, 'template', TEMPLATE_THRESHOLD[s], null, '', now).run().catch(()=>null);
  }
  const fresh=await ladderRows(env, cid);
  const creds=deps.metaCreds?.(c)||null;
  if(!creds?.waba_id || !creds?.wa_token){ report.whatsapp='not_connected'; }
  else if(cfg.auto_templates){
    const existing=await templateRows(env, cid);
    // Proposal templates only for accounts that send proposals (deps.proposalsOn).
    const proposalsOn=!!deps.proposalsOn?.(c);
    // One re-engage template per open pipeline stage (unless the merchant picked their own for it).
    // A stage or step switched off (Settings → Stages & steps) gets no template submitted for it.
    const stepOn=(stage, step)=>!fv3StageOff(cfg, stage) && !fv3StepsOff(cfg, stage).has(step);
    const stagePresets=cfg.reengage_enabled
      ? fv3PipelineStages(c, await stageOpts(deps, c, env)).filter(st=>!cfg.stage_sequences?.[st.id]?.reengage?.template_name && stepOn(st.id, REENGAGE_STEP))
        .map(st=>fv3StageReengagePreset(st.id, st.label, {industry:c.industry||settings.industry, businessName:c.client_name}))
      : [];
    // Stage ladder: each open stage's own day-1/3/7 (unless the merchant picked their own for that step).
    const ladderPresets=cfg.stage_ladder
      ? fv3LadderStages(c).flatMap(st=>FV3_STAGE_LADDER_STEPS.filter(s=>!cfg.stage_sequences?.[st.id]?.[s]?.template_name && stepOn(st.id, s))
        .map(s=>fv3StageLadderPreset(st.id, st.label, s, {industry:c.industry||settings.industry, businessName:c.client_name})))
      : [];
    const presetByKind=Object.fromEntries([...stagePresets, ...ladderPresets].map(p=>[p.kind, p]));
    const globalOff=new Set(cfg.steps_off||[]);
    const baseKinds=FV3_TEMPLATE_KINDS.filter(k=>!globalOff.has(k==='reengage'?REENGAGE_STEP:Number(k.slice(1))) && !(k==='reengage' && cfg.reengage_template?.template_name));
    const kinds=[...baseKinds, ...(cfg.proposal_followups && proposalsOn?FV3_PROPOSAL_KINDS:[]),
      ...(cfg.meeting_followups && await deps.meetingsOn?.(c, env)?FV3_MEETING_KINDS:[]), ...stagePresets.map(p=>p.kind), ...ladderPresets.map(p=>p.kind)];
    for(const kind of kinds){
      const step=/^s\d$/.test(kind)?Number(kind.slice(1)):null;
      let t=existing.find(x=>x.kind===kind);
      const ownTemplate=step && String(fresh[step]?.template_name||'').trim() && (!t || fresh[step].template_name!==t.name);
      if(ownTemplate){ report.templates[kind]={status:'OWN', name:fresh[step].template_name}; continue; }
      const preset=presetByKind[kind]||fv3TemplatePreset(kind, {industry:c.industry||settings.industry, businessName:c.client_name});
      try{
        if(!t){ await submitTemplate(env, creds, cid, kind, preset, 1); t=await env.DB.prepare(`SELECT * FROM followup_v3_templates WHERE client_id=? AND kind=?`).bind(cid, kind).first(); }
        else if((t.status==='REJECTED'||t.status==='ERROR') && resubmit){ await submitTemplate(env, creds, cid, kind, preset, (t.attempt||1)+1); t=await env.DB.prepare(`SELECT * FROM followup_v3_templates WHERE client_id=? AND kind=?`).bind(cid, kind).first(); }
        else if(t.status!=='ERROR' && t.status!=='REJECTED') t=await pollTemplate(env, creds, t);
        if(t.status==='APPROVED' && step) await attachTemplate(env, cid, step, t);
      }catch(e){ deps.reportOpsError?.(env, 'followup v3 template '+kind, e, {clientId:cid}); }
      report.templates[kind]={status:t?.status||'ERROR', name:t?.name||'', error:t?.error||''};
    }
    // The merchant's own templates (Follow-ups → My templates): only their approval status is checked here.
    for(const t of existing.filter(x=>fv3IsCustomKind(x.kind) && FV3_PENDING_STATUSES.has(x.status))){
      try{ const p=await pollTemplate(env, creds, t); report.templates[t.kind]={status:p.status, name:t.name, error:p.error||''}; }
      catch(e){ deps.reportOpsError?.(env, 'followup v3 custom template '+t.kind, e, {clientId:cid}); }
    }
  }
  await env.DB.prepare(`UPDATE followup_v3_settings SET maint_at=?, last_setup=?, industry=? WHERE client_id=?`).bind(now, JSON.stringify(report), String(c.industry||settings.industry||''), cid).run().catch(()=>null);
  return report;
}

// ── Checklist shown on the settings card ─────────────────────────────────────────────────────────
export async function fv3Checklist(env, deps, c, settings){ return checklist(env, deps, c, settings); }
async function checklist(env, deps, c, settings){
  const steps=await ladderRows(env, c.Id);
  const templates=await templateRows(env, c.Id);
  const creds=deps.metaCreds?.(c)||null;
  const items=[];
  items.push({key:'chatwoot', ok:!!(c.chatwoot_base&&c.chatwoot_account_id&&c.chatwoot_token), label:'WhatsApp chat connected (nudges 1-2)'});
  items.push({key:'whatsapp_api', ok:!!(creds?.waba_id&&creds?.wa_token), label:'WhatsApp Cloud API connected (templates, day 1/3/7)'});
  for(const s of [1, 2]) items.push({key:'step'+s, ok:!!(steps[s]&&(String(steps[s].message||'').trim()||steps[s].ai_mode)), label:`Nudge ${s} message`+(steps[s]?.message_b?' (A/B)':'')});
  const verifyCache=new Map();
  for(const s of [3, 4, 5]){
    const name=String(steps[s]?.template_name||'').trim();
    const t=templates.find(x=>x.kind==='s'+s);
    let status=name?(t?.name===name?t.status:'UNVERIFIED'):(t?.status||'NOT_SUBMITTED');
    // The merchant's own template: ask WhatsApp (or the inbox's synced list) for its status.
    let ownError='';
    if(status==='UNVERIFIED'){
      try{
        const v=await fv3VerifyTemplate(env, deps, c, creds, {name, language:String(steps[s]?.template_language||'en')}, verifyCache);
        status=v.status==='APPROVED'?'APPROVED':v.status==='NOT_FOUND'?'NOT_FOUND':FV3_PENDING_STATUSES.has(v.status)?'PENDING':v.status;
        ownError=v.status==='APPROVED'?'':v.error||'';
      }catch(e){ /* neither source answered: still checked before every send */ }
    }
    // The error on file belongs to our own automatic template; it says nothing about a template the merchant named.
    const own=!!name && t?.name!==name;
    items.push({key:'step'+s, ok:!!name && status==='APPROVED', status, template:name||t?.name||'', error:own?ownError:t?.error||'', label:`Day ${s===3?1:s===4?3:7} template`});
  }
  const re=templates.find(x=>x.kind==='reengage');
  items.push({key:'reengage', ok:re?.status==='APPROVED', status:re?.status||'NOT_SUBMITTED', template:re?.name||'', error:re?.error||'', label:'Re-engage template', optional:!settings.cfg.reengage_enabled});
  // Each open stage's own re-engage (the generic one above covers "new" and unlisted stages).
  for(const st of fv3PipelineStages(c, await stageOpts(deps, c, env))){
    const own=settings.cfg.stage_sequences?.[st.id]?.reengage;
    const t=own?.template_name?null:templates.find(x=>x.kind===fv3ReengageKind(st.id));
    items.push({key:'reengage_stage', stage:st.id, ok:own?.template_name?true:t?.status==='APPROVED', status:own?.template_name?'OWN':t?.status||'NOT_SUBMITTED',
      template:own?.template_name||t?.name||'', error:t?.error||'', label:`Re-engage · ${st.label}`, optional:!settings.cfg.reengage_enabled});
  }
  // Each stage's own day-1/3/7 (stage ladder) — a lead moves here after replying to a follow-up.
  for(const st of fv3LadderStages(c)) for(const s of FV3_STAGE_LADDER_STEPS){
    const own=settings.cfg.stage_sequences?.[st.id]?.[s];
    const t=own?.template_name?null:templates.find(x=>x.kind===fv3StageLadderKind(st.id, s));
    items.push({key:'stage_ladder', stage:st.id, stage_label:st.label, step:s, ok:own?.template_name?true:t?.status==='APPROVED', status:own?.template_name?'OWN':t?.status||'NOT_SUBMITTED',
      template:own?.template_name||t?.name||'', error:t?.error||'', label:`${st.label} · Day ${s===3?1:s===4?3:7} template`, optional:!settings.cfg.stage_ladder});
  }
  const trackRows=(prefix, stepsDef, cfgKey)=>{ for(const [k, def] of Object.entries(stepsDef)){
    const t=templates.find(x=>x.kind===def.kind);
    items.push({key:prefix+def.kind, step:Number(k), ok:t?.status==='APPROVED', status:t?.status||'NOT_SUBMITTED', template:t?.name||'', error:t?.error||'',
      label:`${def.label} template`, optional:!settings.cfg[cfgKey]});
  } };
  if(deps.proposalsOn?.(c)) trackRows('proposal_', FV3_PROPOSAL_STEPS, 'proposal_followups');
  if(await deps.meetingsOn?.(c, env)) trackRows('meeting_', FV3_MEETING_STEPS, 'meeting_followups');
  return items;
}

// ── Inbound hook (engine webhook) ────────────────────────────────────────────────────────────────
// Returns true when V3 handled reply tracking for this client (so the classic "credit every open
// send" UPDATE is skipped).
// Stage advance: when the message answers a follow-up (the reply is credited to it) and the bot didn't
// already move the lead this turn (`stageChanged`), the lead goes one pipeline stage up via
// `advanceStage(toStage)` (worker.js PATCHes the lead and journals it) — fv3NextStage decides where.
export async function fv3OnInbound(env, c, leadId, {optOut=false, at=Date.now(), text='', lang='', stage=null, stageChanged=false, advanceStage=null}={}){
  if(!leadId || !await fv3IsEnabled(env, c?.Id)) return false;
  const settings=await fv3GetSettings(env, c.Id);
  const nowIso=new Date(at).toISOString();
  try{
    const {results}=await env.DB.prepare(`SELECT id, sent_at, replied_at FROM followup_sends WHERE lead_id=? ORDER BY sent_at DESC LIMIT 1`).bind(Number(leadId)).all();
    const hit=fv3AttributeReply(results||[], at, settings.cfg.attribution_hours);
    if(hit) await env.DB.prepare(`UPDATE followup_sends SET replied_at=? WHERE id=?`).bind(nowIso, hit.id).run();
    if(hit && !optOut && !stageChanged && settings.cfg.advance_stage_on_reply && typeof advanceStage==='function' && stage!==null){
      const nx=fv3NextStage(c, stage);
      if(nx) await advanceStage(nx.id, nx.label).catch(()=>null);
    }
    if(optOut && results?.[0] && at-(ms(results[0].sent_at)||0)<7*D)
      await env.DB.prepare(`UPDATE followup_sends SET opted_out_at=? WHERE id=? AND opted_out_at IS NULL`).bind(nowIso, results[0].id).run();
    const hour=fv3LocalParts(at, clientTz(c)).hour;
    const st=await env.DB.prepare(`SELECT hours_json FROM followup_v3_leads WHERE lead_id=?`).bind(Number(leadId)).first();
    let hours={}; try{ hours=JSON.parse(st?.hours_json||'{}')||{}; }catch(e){}
    hours[hour]=(Number(hours[hour])||0)+1;
    await env.DB.prepare(`INSERT INTO followup_v3_leads (lead_id, client_id, hours_json, retries, defer_until, updated_at) VALUES (?,?,?,0,NULL,?)
      ON CONFLICT(lead_id) DO UPDATE SET hours_json=excluded.hours_json, retries=0, defer_until=NULL, updated_at=excluded.updated_at`)
      .bind(Number(leadId), Number(c.Id), JSON.stringify(hours), nowIso).run();
    // Pro add-ons only: keep the latest message (objection / language) and any "talk later" date.
    const cfg=settings.cfg;
    if(cfg.pro_objections || cfg.pro_auto_language || cfg.pro_nba_home){
      const msg=String(text||'').slice(0, 500);
      const detected=fpScriptLang(msg)||(/^[a-z]{2}$/i.test(String(lang||'').trim())?String(lang).trim().toLowerCase():null);
      const snooze=cfg.pro_objections?fpParseLater(msg, at, clientTz(c)):null;
      await env.DB.prepare(`UPDATE followup_v3_leads SET last_text=?, last_lang=COALESCE(?, last_lang), snooze_until=? WHERE lead_id=?`)
        .bind(msg||null, detected, snooze?new Date(snooze).toISOString():null, Number(leadId)).run();
    }
  }catch(e){ /* best-effort — never break the live reply path */ }
  return true;
}

// Leads Hospitality Pro's recovery is actively nudging (empty when Pro is off or has no table).
export async function fv3HospRecoveryLeadIds(env, c){
  if(!(c?.hospitality_enabled==='Yes' && c?.hospitality_pro_enabled==='Yes') || !env?.DB) return new Set();
  try{
    const {results}=await env.DB.prepare(`SELECT lead_id FROM hosp_pro_recovery WHERE client_id=? AND status='active'`).bind(Number(c.Id)).all();
    return new Set((results||[]).map(r=>Number(r.lead_id)));
  }catch(e){ return new Set(); }
}

// ── Sweep (every 15 min) ─────────────────────────────────────────────────────────────────────────
const LEAD_FIELDS=['Id', 'Name', 'Phone', 'Stage', 'Handover', 'OptOut', 'LastMsgAt', 'LastCustomerMsgAt', 'LastAgentMsgAt', 'Date', 'CreatedAt', 'Language',
  'ConversationID', 'conv_id', 'ConversationId', 'chatwoot_conv_id', 'InboxId', 'InterestedProduct', 'LastObjectionCategory', 'DealValue',
  'Follow up 1', 'Follow up 2', 'Follow up 3', 'Follow up 4', 'Follow up 5',
  // Pro add-ons: quote product matching and the next-best-action score.
  'LastProductSku', 'Brand', 'ProductCategory', 'Sentiment', 'WinProbability', 'Score', 'Owner', 'AssignedTo', 'SharedWith',
  // Closing Mode mirror (closing-mode.js): a lead in closing mode gets no V3 follow-ups.
  'ClosingMode',
  // Travel: the 📌 Status Board status — a campaign's stage there (followup-v3-builder.js fbTagStage).
  'TravelStatus'];
const digits10=(p)=>String(p||'').replace(/\D/g, '').slice(-10);
// NocoDB refuses a whole read when `fields` names a column the table doesn't have, and most of
// LEAD_FIELDS are optional (conv_id, DealValue, LastObjectionCategory… exist only on some bases).
// Couplo, Oct 2026: one missing column made every sweep read fail, so no lead was ever evaluated
// (351 leads "unknown", 0 in a sequence). Ask only for the columns this table has.
export function fv3LeadFields(existing){
  if(!Array.isArray(existing) || !existing.length) return LEAD_FIELDS;
  const have=new Set(existing);
  return LEAD_FIELDS.filter(f=>f==='Id' || have.has(f));
}
// An order ends the sequence only if it was placed around or after this conversation (latest order
// on or after the day before the customer's last message) — an order from months ago doesn't.
export function fv3OrderCounts(order, lead){
  if(!order) return false;
  const placed=ms(order.date), lastCust=fv3LastCustomerMs(lead)||0;
  return placed===null ? true : placed>=lastCust-D;
}

// Classic (objection_branching): only the Playbook's approved answer for the classifier's category.
// Pro (pro_objections): also the keyword fallback + "family", and a built-in approach per objection
// when the Playbook has no answer; `lang` writes it in the lead's language, `quote` mentions the PDF.
async function objectionText(env, deps, c, lead, {pro=false, state=null, lang=null, quote=false, category=null}={}){
  const cat=category||(pro?fpObjectionFor(lead, state):String(lead.LastObjectionCategory||'').trim()); if(!cat) return null;
  const entry=(deps.objectionPlaybook?.(c)||[]).find(o=>String(o.category||'').toLowerCase()===cat.toLowerCase());
  const approved=String(entry?.approved_response||'').trim();
  const guide=approved?`Use this approved answer as the substance: "${approved}".`:(pro?FP_OBJECTION_GUIDE[cat]:'');
  if(!guide) return null;
  const langName=lang&&lang!=='en'?fpLangName(lang):'';
  const langLine=langName?` Write it in ${langName}${state?.last_text&&!fpScriptLang(state.last_text)?' using English letters, the way the customer writes':''}.`:'';
  const quoteLine=quote?' A quotation PDF with the products and prices is attached to this message — mention it briefly.':'';
  const sys=pro
    ?`You write one short WhatsApp follow-up for "${c.client_name||'us'}" to ${lead.Name||'a customer'}, who hesitated because of: ${cat}. ${guide}${quoteLine} 1-2 friendly sentences, end with a light question, no "Dear", no quotes. Never invent prices, offers or policies.${langLine}`
    :`You write one short WhatsApp follow-up for "${c.client_name||'us'}" to ${lead.Name||'a customer'}, who hesitated because of: ${cat}. ${guide} 1-2 friendly sentences, end with a light question, no "Dear", no quotes.${langLine}`;
  const ai=await deps.ai?.(env, c, sys, '(write it now)', {temperature:0.6, maxOutputTokens:pro?160:140, caller:'followup-v3-objection'}).catch(()=>null);
  const t=String(ai||'').trim();
  const text=t || (approved?`Hi ${String(lead.Name||'').split(' ')[0]||'there'}, ${approved}`.slice(0, 600):'');
  return text?{text, category:cat}:null;
}

// Pro auto-language: the nudge in the lead's language (null = leave it as written).
async function translateTo(env, deps, c, text, lang, sample=''){
  const t=String(text||'').trim(), name=fpLangName(lang);
  if(!t || !name || !deps.ai) return null;
  const script=fpScriptLang(t);
  if(script===lang || (lang==='en' && !script)) return null;
  const latinSample=lang!=='en' && sample && !fpScriptLang(sample) && /[a-z]/i.test(sample);
  const sys=`Translate the WhatsApp follow-up below into ${name}. Keep it short, warm and natural, the way a local salesperson writes on WhatsApp. Keep names, product names, prices, numbers, links and emojis exactly as they are.${latinSample?` The customer writes ${name} in English letters, so write ${name} in English letters too (no ${name} script).`:''} Reply with only the translated message.`;
  const user=`${latinSample?`Customer's last message, for style only: «${String(sample).slice(0, 160)}»\n\n`:''}Message to translate:\n${t}`;
  const out=await deps.ai(env, c, sys, user, {temperature:0.3, maxOutputTokens:320, caller:'followup-v3-translate'}).catch(()=>null);
  const clean=String(out||'').trim().replace(/^["'“«]+|["'”»]+$/g, '');
  return clean && clean.length<=t.length*4+200 ? clean : null;
}

// Pro auto-language for template steps: the same template name approved in the lead's language.
async function templateInLanguage(env, creds, name, current, lang, cache){
  if(!creds?.waba_id || !creds?.wa_token || !name) return null;
  for(const code of fpTemplateLanguages(lang, current)){
    const key=name+'|'+code;
    if(!cache.has(key)) cache.set(key, pollTemplate(env, creds, {name, language:code, status:'UNKNOWN'}).then(t=>t.status==='APPROVED').catch(()=>false));
    if(await cache.get(key)) return code;
  }
  return null;
}

// ── Quote PDF (pro_quote_pdf) ────────────────────────────────────────────────────────────────────
// Catalog rows from deps.quoteProducts (ecom products / travel packages), normalised.
async function quoteCatalog(env, deps, c){
  const rows=await Promise.resolve(deps.quoteProducts?.(env, c)).catch(()=>[])||[];
  return rows.map(p=>({...fpQuoteItem(p, {currency:c.deal_currency||''}), category:p.category||p.destination||'', key:String(p.id??p.Id??p.name)}));
}
// Builds the PDF for `items` (fpQuoteItem shape). Returns {bytes, name, quote_no, totals, items}.
export async function fv3BuildLeadQuote(env, deps, c, lead, items, {discount=0, note='', validDays=7, fetchImpl=globalThis.fetch, now=Date.now()}={}){
  const quoteNo=fpQuoteNumber(lead.Id, now);
  const assets=await fpFetchQuoteAssets(items, {logoUrl:c.logo_url||c.brand_logo_url||'', fetchImpl}).catch(()=>({}));
  const bytes=fpBuildQuotePdf({items, business:c.client_name||'', phone:c.business_phone||c.contact_phone||c.wa_display_phone||'', email:c.business_email||'',
    address:c.business_address||'', leadName:lead.Name||'', leadPhone:lead.Phone||'', quoteNo, date:now, validDays, currency:c.deal_currency||'', discount, note,
    accent:c.brand_color||'#0F7377', assets});
  return {bytes, name:fpQuoteFileName(quoteNo), quote_no:quoteNo, totals:fpQuoteTotals(items, discount), items};
}
async function logQuote(env, cid, leadId, q, via){
  await env.DB.prepare(`INSERT INTO followup_v3_quotes (client_id, lead_id, quote_no, items_json, total, currency, via, created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(Number(cid), Number(leadId), q.quote_no, JSON.stringify(q.items.map(i=>({id:i.id, name:i.name, qty:i.qty, price:i.price}))), q.totals.total, q.items[0]?.currency||'', via, new Date().toISOString()).run().catch(()=>null);
}
// Auto-attach for a price / family follow-up: the lead's matched products, at most one quote per
// lead every 3 days so the same PDF isn't sent on every nudge.
async function followupQuote(env, deps, c, lead, cfg){
  const recent=await env.DB.prepare(`SELECT id FROM followup_v3_quotes WHERE client_id=? AND lead_id=? AND created_at>=? LIMIT 1`)
    .bind(Number(c.Id), Number(lead.Id), new Date(Date.now()-3*D).toISOString()).first().catch(()=>null);
  if(recent) return null;
  const items=fpMatchProducts(await quoteCatalog(env, deps, c), lead, 3);
  if(!items.length) return null;
  return fv3BuildLeadQuote(env, deps, c, lead, items, {validDays:cfg.pro_quote_valid_days, note:cfg.pro_quote_note});
}

// Customer messages with some substance (not "ok" / an emoji / a button tap) — for the "what we discussed" rule.
async function realCustomerMessageCount(env, leadId){
  const r=await env.DB.prepare(`SELECT content FROM lead_messages WHERE lead_id=? AND role='user' ORDER BY ts DESC LIMIT 20`).bind(Number(leadId)).all().catch(()=>null);
  if(!r) return null;
  return (r.results||[]).filter(x=>{ const t=String(x.content||'').trim(); return t.length>=4 && /[\p{L}\p{N}]{3}/u.test(t) && !/^(ok+|okay|thanks?|thank you|hi+|hello|yes|no)\W*$/i.test(t); }).length;
}
async function logFailure(env, cid, leadId, step, e){
  const code=Number(e?.code)||Number(String(e?.message||'').match(/\b(1\d{5}|190|100)\b/)?.[0])||null;
  const msg=String(e?.message||e||'').slice(0, 500);
  const dup=await env.DB.prepare(`SELECT id FROM followup_send_failures WHERE client_id=? AND lead_id=? AND step=? AND source='v3' AND COALESCE(error_code,0)=? AND failed_at>=? LIMIT 1`)
    .bind(cid, Number(leadId), step, code||0, new Date(Date.now()-D).toISOString()).first().catch(()=>null);
  if(dup) return code;
  await env.DB.prepare(`INSERT INTO followup_send_failures (client_id, lead_id, step, error_message, error_code, source, failed_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(cid, Number(leadId), step, msg, code, 'v3', new Date().toISOString()).run().catch(()=>null);
  return code;
}

export async function fv3ProcessClient(env, deps, c, settings, {now=Date.now(), preview=false}={}){
  const cid=Number(c.Id), cfg=settings.cfg, tz=clientTz(c);
  if(!preview && (!settings.row?.maint_at || now-(ms(settings.row.maint_at)||0)>H)) await fv3Setup(env, deps, c, settings).catch(e=>deps.reportOpsError?.(env, 'followup v3 setup', e, {clientId:cid}));
  if(!preview && cfg.weekly_digest) await fv3MaybeDigest(env, deps, c, settings, now).catch(()=>null);
  if(cfg.paused && !preview) return {sent:0, checked:0, paused:true};
  // Human-like chat (bot-persona.js): no follow-ups outside 9 AM – 8 PM local time or on Sunday.
  if(!preview && deps.humanHoursHold?.(c, now)) return {sent:0, checked:0, held:'human_hours'};
  const backOff=!!deps.backOffOn?.(c);
  const steps=await ladderRows(env, cid);
  const templates=await templateRows(env, cid);
  const tplByName={}; templates.forEach(t=>{ tplByName[t.name]=t; });
  const proposalTemplates=fv3TrackTemplates(templates);
  const reStages=fv3PipelineStages(c, await stageOpts(deps, c, env));
  const reFor=(lead, cfgNow)=>fv3ReengageFor(lead?.Stage, {templates, cfg:cfgNow, stages:reStages});
  const ladderStages=fv3LadderStages(c);
  const stepsFor=(lead, cfgNow)=>fv3StageLadderSteps(steps, cfgNow, lead, {templates, stages:ladderStages});
  const proposals=await deps.proposals?.(env, cid).catch(()=>null)||{};
  const meetings=await deps.meetingStates?.(env, cid).catch(()=>null)||{};
  const {results:sendRows}=await env.DB.prepare(`SELECT id, lead_id, step, kind, variant, sent_at, replied_at, converted_at, read_at FROM followup_sends WHERE client_id=? AND sent_at>=?`)
    .bind(cid, new Date(now-200*D).toISOString()).all();
  const sendsByLead={}; (sendRows||[]).forEach(r=>{ (sendsByLead[r.lead_id]||(sendsByLead[r.lead_id]=[])).push(r); });
  const {results:stateRows}=await env.DB.prepare(`SELECT * FROM followup_v3_leads WHERE client_id=?`).bind(cid).all();
  const stateByLead={}; (stateRows||[]).forEach(r=>{ stateByLead[r.lead_id]=r; });
  const {results:held}=await env.DB.prepare(`SELECT lead_id FROM followup_v3_jobs WHERE client_id=? AND status IN ('sending','uncertain')`).bind(cid).all();
  for(const r of held||[]) stateByLead[r.lead_id]={...stateByLead[r.lead_id],delivery_hold:true};
  const accountHour=cfg.pro_smart_send?fpAccountHour(stateRows):null;
  const tplLangCache=new Map();
  let orders=null, ordersLoaded=false;
  const getOrders=async()=>{ if(!ordersLoaded){ ordersLoaded=true; orders=cfg.exit_on_order&&deps.orderPhones?await deps.orderPhones(env, c):null; } return orders; };
  if(!preview) await deps.ensureLeadsColumns?.(env, ['LastCustomerMsgAt', 'LastAgentMsgAt', 'InterestedProduct', 'Follow up 4', 'Follow up 5']).catch(()=>null);
  const where=`(ClientId,eq,${cid})`;
  const fields=fv3LeadFields(await deps.leadColumns?.(env).catch(()=>null));
  const meetingLeads=await deps.meetingLeadIds?.(env, cid)||new Set();
  const hospRecoveryLeads=await fv3HospRecoveryLeadIds(env, c);
  // Campaign builder (followup-v3-builder.js): leads in a hand-built campaign get its steps, not the ladder.
  const fb=await fbLoadSweep(env, cid).catch(e=>{ deps.reportOpsError?.(env, 'followup v3 builder load', e, {clientId:cid}); return null; });
  const fbDeps={...deps, schedule:fv3Schedule};
  const due=[];
  const stateWrites=[]; let checked=0; const reasons={}; const sample=[];
  for(let page=1; page<=30; page++){
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(where)}&limit=200&offset=${(page-1)*200}&fields=${encodeURIComponent(fields.join(','))}`);
    if(!r.ok){
      const detail=await r.text().catch(()=>'');
      throw new Error(`leads read failed (NocoDB ${r.status}) ${detail.slice(0, 300)}`);
    }
    const data=await r.json();
    if(!Array.isArray(data?.list)) throw new Error('Invalid leads response: list missing');
    const list=data.list;
    for(const lead of list){
      const sends=sendsByLead[lead.Id]||[];
      const state=stateByLead[lead.Id]||null;
      // Only look up orders for leads it can matter for (ecom, and either due or recently followed up).
      const recent=sends.some(s=>(ms(s.sent_at)||0)>now-CONVERSION_WINDOW_DAYS*D);
      const hasOrder=lead.Phone?fv3OrderCounts((await getOrders())?.[digits10(lead.Phone)], lead):false;
      const fbHit=fb?await fbSweepLead(env, fbDeps, c, fb, {lead, sends, state, cfg, now, tz, preview, hasOrder, hasMeeting:meetingLeads.has(Number(lead.Id)), hospRecovery:hospRecoveryLeads.has(Number(lead.Id)),
        prefHour:(cfg.smart_send_time||cfg.pro_smart_send)?(fv3PreferredHour(state?.hours_json)??(cfg.pro_smart_send&&Number.isInteger(accountHour)?accountHour:null)):null}):null;
      const re=fbHit?null:reFor(lead, cfg);
      const d=fbHit?{...fbHit.d, steps:[], cycle:null, ...(fbHit.enr?{enrollment_id:fbHit.enr.id}:{})}
        :fv3Decide({lead, steps:stepsFor(lead, cfg), cfg, state, sends, enabledAt:settings.enabled_at, now, tz, hasOrder, reengageReady:!!re.template, reengageStage:re.stageLabel, hasMeeting:meetingLeads.has(Number(lead.Id)), hospRecovery:hospRecoveryLeads.has(Number(lead.Id)), accountHour,
        proposal:proposals[lead.Id]||null, meeting:meetings[lead.Id]||null, proposalTemplates});
      checked++; reasons[d.reason]=(reasons[d.reason]||0)+1;
      if(sample.length<100) sample.push({lead_id:lead.Id,name:lead.Name,status:d.status,reason:d.reason,next:d.next});
      if(!preview && d.status==='goal_reached' && recent) stateWrites.push(markConversion(env, cid, lead, sends, now, hasOrder?orders?.[digits10(lead.Phone)]:null));
      const nextStep=d.next?.step??null, nextDue=d.next?.due_at??null;
      if(!preview && (!state || state.status!==d.status || state.reason!==d.reason || (state.next_step??null)!==nextStep || (state.next_due_at??null)!==nextDue || (state.lead_name||'')!==String(lead.Name||''))){
        stateWrites.push(env.DB.prepare(`INSERT INTO followup_v3_leads (lead_id, client_id, status, reason, next_step, next_due_at, lead_name, updated_at) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT(lead_id) DO UPDATE SET status=excluded.status, reason=excluded.reason, next_step=excluded.next_step, next_due_at=excluded.next_due_at, lead_name=excluded.lead_name, updated_at=excluded.updated_at`)
          .bind(Number(lead.Id), cid, d.status, d.reason, nextStep, nextDue, String(lead.Name||'').slice(0, 120), new Date(now).toISOString()).run());
      }
      // Human-like chat → back off: the last follow-up was seen (blue ticks) but not answered — wait 48 h.
      if(d.status==='due' && !(backOff && deps.backOffHold?.(sends, now))) due.push({lead, d, state});
    }
    const writes=await Promise.allSettled(stateWrites.splice(0));
    const failedWrite=writes.find(r=>r.status==='rejected');
    if(failedWrite) throw failedWrite.reason;
    if(list.length<200) break;
    if(page===30) throw new Error('Lead scan exceeds 6000 records; split this account into batches before sending');
  }
  await Promise.all(stateWrites);
  // Every lead was read: leads already at a new campaign's stage are now marked, later arrivals enrol.
  if(fb && !preview) await fbFinishSweep(env, fb).catch(()=>null);
  const summary={checked,due:due.length,reasons,sample};
  if(preview) return {sent:0,preview:true,...summary};
  if(!due.length) return {sent:0,...summary};
  // Daily cap (lower during the warm-up week).
  const warm=settings.enabled_at && now-(ms(settings.enabled_at)||0)<cfg.warmup_days*D;
  const cap=warm?Math.min(cfg.warmup_cap, cfg.daily_cap):cfg.daily_cap;
  const sent24=(await env.DB.prepare(`SELECT COUNT(*) n FROM followup_sends WHERE client_id=? AND v3=1 AND sent_at>=?`).bind(cid, new Date(now-D).toISOString()).first())?.n||0;
  let budget=Math.max(0, cap-sent24);
  due.sort((a, b)=>(ms(a.d.next.due_at)||0)-(ms(b.d.next.due_at)||0));
  let sent=0, failed=0, clientBroken=false;
  const tplVerifyCache=new Map(); // the inbox template list, read once per sweep (fv3VerifyTemplate)
  const batch=due.slice(0, Math.min(budget,50));
  for(let i=0; i<batch.length && !clientBroken; i+=5){
    const outcomes=await Promise.allSettled(batch.slice(i, i+5).map(async ({lead, d, state})=>{
      if(clientBroken) return;
      if(d.next.kind==='custom'){
        const liveR=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${Number(lead.Id)}`);
        if(!liveR.ok) throw new Error('Pre-send lead refresh failed: '+liveR.status);
        const live=await liveR.json();
        if(String(live.ClientId)!==String(cid)) throw new Error('Pre-send lead ownership mismatch');
        const latestSettings=await fv3GetSettings(env,cid);
        if(!latestSettings?.enabled || latestSettings.cfg.paused) return;
        const r=await fbSendDue(env, deps, c, latestSettings, {lead:live, d, state, sends:sendsByLead[lead.Id]||[], tz,
          prefHour:(cfg.smart_send_time||cfg.pro_smart_send)?(fv3PreferredHour(state?.hours_json)??(cfg.pro_smart_send&&Number.isInteger(accountHour)?accountHour:null)):null,
          hasOrder:cfg.exit_on_order&&deps.orderPhones?fv3OrderCounts((await deps.orderPhones(env,c,{fresh:true}))?.[digits10(live.Phone)],live):false,
          hasMeeting:!!(await deps.leadHasMeeting?.(env,cid,lead.Id))});
        if(r.sent) sent++;
        if(r.failed) failed++;
        if(r.clientBroken) clientBroken=true;
        return;
      }
      const step=d.next.step;
      const liveR=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${Number(lead.Id)}`);
      if(!liveR.ok) throw new Error('Pre-send lead refresh failed: '+liveR.status);
      const live=await liveR.json();
      if(String(live.ClientId)!==String(cid)) throw new Error('Pre-send lead ownership mismatch');
      const latestSettings=await fv3GetSettings(env,cid);
      if(!latestSettings?.enabled || latestSettings.cfg.paused) return;
      const latest=fv3Decide({lead:live,steps:stepsFor(live, latestSettings.cfg),cfg:latestSettings.cfg,state,sends:sendsByLead[lead.Id]||[],enabledAt:settings.enabled_at,now:Date.now(),tz,hasOrder:cfg.exit_on_order&&deps.orderPhones?fv3OrderCounts((await deps.orderPhones(env,c,{fresh:true}))?.[digits10(live.Phone)],live):false,hasMeeting:!!(await deps.leadHasMeeting?.(env,cid,lead.Id)),reengageReady:!!reFor(live, latestSettings.cfg).template,reengageStage:reFor(live, latestSettings.cfg).stageLabel,accountHour,proposal:proposals[lead.Id]||null,meeting:(await deps.meetingStates?.(env,cid,lead.Id).catch(()=>null)||{})[lead.Id]||null,proposalTemplates});
      if(latest.status!=='due' || latest.cycle!==d.cycle || latest.next.step!==step) return;
      lead={...live, ProposalTitle:proposals[lead.Id]?.title||''};
      const leadSteps=fv3StepsForLead(stepsFor(lead, latestSettings.cfg),latestSettings.cfg,lead);
      const tplStep=t=>({step, type:'template', template_name:t.name, template_language:t.language, template_category:'MARKETING', template_body_vars:JSON.parse(t.params||'[]').length});
      const reTpl=step===REENGAGE_STEP?reFor(lead, latestSettings.cfg).template:null;
      if(step===REENGAGE_STEP && !reTpl) return;
      // A merchant's own re-engage template carries no stored params — sized from Meta at send time.
      // …unless it's one written in My templates: those carry their params.
      const stepCfg=step===REENGAGE_STEP?(reTpl.own&&!tplByName[reTpl.name]?{step, type:'template', template_name:reTpl.name, template_language:reTpl.language, template_category:'MARKETING', template_body_vars:1, own:true}:tplStep(tplByName[reTpl.name]||reTpl))
        :fv3TrackStep(step)?tplStep(proposalTemplates[step]):leadSteps[step];
      const selectedVariant=fv3TrackStep(step)?'A':stepCfg.type==='template'&&deps.chooseVariant?await deps.chooseVariant(env,c.Id,step,stepCfg):'A';
      const selectedTemplate=selectedVariant==='B'&&stepCfg.template_name_b?{name:stepCfg.template_name_b,language:stepCfg.template_language_b||stepCfg.template_language}:{name:stepCfg.template_name,language:stepCfg.template_language};
      const opts={selectedVariant:stepCfg.type==='template'?selectedVariant:undefined,v3:true, kind:d.next.kind, leadName:String(lead.Name||'').slice(0, 120), creds:deps.metaCreds?.(c, lead)||null};
      const pro=latestSettings.cfg;
      const lang=pro.pro_auto_language?fpLeadLanguage(lead, state, c):null;
      let stepToSend=stepCfg;
      if(stepCfg.type==='template'){
        const t=tplByName[selectedTemplate.name];
        const isB=selectedVariant==='B'&&stepCfg.template_name_b;
        // Our own and My-templates rows know their params, so the {{n}} count comes from them, not from
        // whichever template the step row was sized for (a stage's own template can differ).
        if(t){ let params=[]; try{ params=JSON.parse(t.params||'[]'); }catch(e){} opts.templateParams=fv3TemplateParams(params, lead, c, c.industry||settings.industry);
          stepToSend={...stepToSend, [isB?'template_body_vars_b':'template_body_vars']:params.length}; }
        // Pro auto-language: the same template approved in the lead's language, when WhatsApp has one.
        if(lang){
          const alt=await templateInLanguage(env, opts.creds, selectedTemplate.name, selectedTemplate.language, lang, tplLangCache);
          if(alt){ selectedTemplate.language=alt; stepToSend={...stepToSend, [isB?'template_language_b':'template_language']:alt}; }
        }
      } else {
        opts.fill={product:String(lead.InterestedProduct||'').trim()||fv3InterestFallback(c.industry||settings.industry), business:c.client_name||'us'};
        if(cfg.objection_branching || pro.pro_objections){
          const cat=pro.pro_objections?fpObjectionFor(lead, state):null;
          const quote=pro.pro_objections && pro.pro_quote_pdf && (cat==='price'||cat==='family') ? await followupQuote(env, deps, c, lead, pro).catch(()=>null) : null;
          const o=await objectionText(env, deps, c, lead, {pro:pro.pro_objections, state, lang, quote:!!quote, category:cat}).catch(()=>null);
          if(o){
            opts.overrideText=o.text; opts.variant='OBJ'; opts.kind='objection';
            if(quote){ opts.attachment={bytes:quote.bytes, name:quote.name, type:'application/pdf'}; opts.quote=quote; }
          }
        }
        if(lang){ opts.lang=lang; if(!opts.overrideText) opts.translate=txt=>translateTo(env, deps, c, txt, lang, state?.last_text||''); }
        // Wording guards: checked on the final text (after name fill, AI wording and translation).
        if(pro.placeholder_guard || pro.wording_guard || pro.discussed_rule){
          if(pro.placeholder_guard) opts.cleanName=rqCleanName(lead.Name);
          const realMsgCount=pro.discussed_rule?await realCustomerMessageCount(env, lead.Id):null;
          opts.guard=txt=>fv3GuardText(txt, {cfg:pro, industry:c.industry||settings.industry, realMsgCount});
        }
      }
      let claimed=false;
      const jobCycle=step===REENGAGE_STEP?d.next.due_at:d.cycle;
      try{
        if(stepCfg.type==='template'){
          const creds=opts.creds;
          const verified=await fv3VerifyTemplate(env, deps, c, creds, {name:selectedTemplate.name, language:selectedTemplate.language||'en_US', inboxId:lead.InboxId||''}, tplVerifyCache);
          if(verified.status!=='APPROVED') throw new Error('Template not approved: '+verified.status);
          if(stepCfg.own){
            const n=Number(verified.vars)||0;
            stepToSend={...stepToSend, template_body_vars:n};
            opts.templateParams=fv3TemplateParams(Array.from({length:n}, (_, i)=>['name', 'business', 'interest'][i]||'name'), lead, c, c.industry||settings.industry);
          }
        }
        const claim=await env.DB.prepare(`INSERT INTO followup_v3_jobs (client_id,lead_id,cycle,step,status,updated_at) VALUES (?,?,?,?,'sending',?) ON CONFLICT(client_id,lead_id,cycle,step) DO UPDATE SET status='sending',updated_at=excluded.updated_at WHERE followup_v3_jobs.status='retry'`)
          .bind(cid,Number(lead.Id),jobCycle,step,new Date().toISOString()).run();
        if(!claim?.meta?.changes) return;
        claimed=true;
        await deps.sendStep(env, c, lead, step, stepToSend, opts);
        if(opts.quote) await logQuote(env, cid, lead.Id, opts.quote, 'followup');
        await env.DB.prepare(`UPDATE followup_v3_jobs SET status='accepted',updated_at=? WHERE client_id=? AND lead_id=? AND cycle=? AND step=?`).bind(new Date().toISOString(),cid,Number(lead.Id),jobCycle,step).run();
        sent++;
        if(state?.retries || state?.defer_until) await env.DB.prepare(`UPDATE followup_v3_leads SET retries=0, defer_until=NULL WHERE lead_id=?`).bind(Number(lead.Id)).run().catch(()=>null);
      }catch(e){
        failed++;
        const code=await logFailure(env, cid, lead.Id, step, e);
        const act=fv3ErrorAction(code, e?.message);
        // A timeout may mean the provider accepted it. Never retry an ambiguous send automatically.
        if(claimed) await env.DB.prepare(`UPDATE followup_v3_jobs SET status=?,updated_at=? WHERE client_id=? AND lead_id=? AND cycle=? AND step=?`)
          .bind(e?.definiteFailure?'retry':'uncertain',new Date().toISOString(),cid,Number(lead.Id),jobCycle,step).run();
        const retries=(Number(state?.retries)||0)+1;
        const skip=parseSkip(state); const cycle=d.cycle;
        const addSkip=(...ss)=>{ const base=skip.cycle===cycle?(skip.steps||[]):[]; return JSON.stringify({cycle, steps:[...new Set([...base, ...ss])]}); };
        let deferUntil=null, skipJson=null, newRetries=retries;
        if(act.kind==='defer') deferUntil=new Date(now+act.hours*H).toISOString();
        else if(act.kind==='skip') { skipJson=addSkip(step); newRetries=0; }
        else if(act.kind==='stop_marketing') { skipJson=addSkip(3, 4, 5, REENGAGE_STEP); newRetries=0; deferUntil=new Date(now+30*D).toISOString(); }
        else if(act.kind==='client_error'){ clientBroken=true; deferUntil=new Date(now+act.hours*H).toISOString(); }
        else if(retries>=3){ skipJson=addSkip(step); newRetries=0; }
        else deferUntil=new Date(now+15*60000*Math.pow(2, retries)).toISOString();
        await env.DB.prepare(`UPDATE followup_v3_leads SET retries=?, defer_until=?, skip_json=COALESCE(?, skip_json), updated_at=? WHERE lead_id=?`)
          .bind(newRetries, deferUntil, skipJson, new Date(now).toISOString(), Number(lead.Id)).run().catch(()=>null);
      }
    }));
    const rejected=outcomes.find(r=>r.status==='rejected');
    if(rejected) throw rejected.reason;
  }
  return {sent,failed,...summary,budget};
}

async function markConversion(env, cid, lead, sends, now, order){
  if(sends.some(s=>s.converted_at && (ms(s.converted_at)||0)>now-30*D)) return;
  const credit=[...sends].filter(s=>s.replied_at && (ms(s.sent_at)||0)>now-CONVERSION_WINDOW_DAYS*D).sort((a, b)=>(ms(b.sent_at)||0)-(ms(a.sent_at)||0))[0];
  if(!credit) return;
  const revenue=Number(lead.DealValue)||Number(order?.total)||null;
  await env.DB.prepare(`UPDATE followup_sends SET converted_at=?, revenue=? WHERE id=? AND converted_at IS NULL`).bind(new Date(now).toISOString(), revenue, credit.id).run().catch(()=>null);
}

// One sweep per account at a time: the 15-minute cron and "run now" (someone opened Leads) would
// otherwise read the same due list and send a lead the same follow-up twice. The lock frees itself
// after SWEEP_LOCK_MS if a run dies; `minGapMs` keeps repeated Leads opens from re-running it.
const SWEEP_LOCK_MS=10*60000;
export const FV3_RUN_NOW_GAP_MS=2*60000;
export async function fv3RunClient(env, deps, c, settings, {now=Date.now(), minGapMs=0}={}){
  const cid=Number(c.Id), iso=(t)=>new Date(t).toISOString();
  const got=await env.DB.prepare(`UPDATE followup_v3_settings SET sweep_lock_until=?, last_run_at=? WHERE client_id=? AND enabled=1
    AND (sweep_lock_until IS NULL OR sweep_lock_until<?) AND (last_run_at IS NULL OR last_run_at<?)`)
    .bind(iso(now+SWEEP_LOCK_MS), iso(now), cid, iso(now), iso(now-minGapMs)).run();
  if(!(got?.meta?.changes>0)) return {sent:0, skipped:'recent'};
  try{
    const result=await fv3ProcessClient(env,deps,c,settings,{now});
    await env.DB.prepare(`UPDATE followup_v3_settings SET last_success_at=?,last_error=NULL,last_result=? WHERE client_id=?`).bind(new Date().toISOString(),JSON.stringify({...result,sample:undefined}),cid).run();
    return result;
  }catch(e){
    await env.DB.prepare(`UPDATE followup_v3_settings SET last_error=? WHERE client_id=?`).bind(String(e.message||e).slice(0,1000),cid).run();
    throw e;
  }
  finally{
    await env.DB.prepare(`UPDATE followup_v3_settings SET sweep_lock_until=NULL WHERE client_id=? AND sweep_lock_until=?`).bind(cid,iso(now+SWEEP_LOCK_MS)).run();
    await fv3Schedule(env,cid);
  }
}

export async function fv3RunForAllClients(env, deps){
  if(!await fv3EnsureSchema(env)) return;
  const {results}=await env.DB.prepare(`SELECT client_id FROM followup_v3_settings WHERE enabled=1`).all().catch(()=>({results:[]}));
  for(const row of results||[]){
    try{
      const c=await deps.getClientById(env, row.client_id);
      if(!c || c.active==='No') continue;
      const settings=await fv3GetSettings(env, row.client_id);
      if(!settings?.enabled) continue;
      if(env.FOLLOWUP_SCHEDULER) await fv3Schedule(env,row.client_id);
      else await fv3RunClient(env, deps, c, settings);
    }catch(e){ await deps.reportOpsError?.(env, 'followup v3 sweep', e, {clientId:row.client_id}); }
  }
}

// ── Weekly digest (Monday morning, client's own timezone) ────────────────────────────────────────
async function fv3MaybeDigest(env, deps, c, settings, now){
  const tz=clientTz(c); const {hour, dow}=fv3LocalParts(now, tz);
  if(dow!==1 || hour<9 || hour>=12) return;
  if(settings.row?.last_digest_at && now-(ms(settings.row.last_digest_at)||0)<6*D) return;
  await env.DB.prepare(`UPDATE followup_v3_settings SET last_digest_at=? WHERE client_id=?`).bind(new Date(now).toISOString(), Number(c.Id)).run();
  const to=String(c.authentik_email||'').trim(); if(!to || !deps.sendEmail) return;
  const {results}=await env.DB.prepare(`SELECT * FROM followup_sends WHERE client_id=? AND sent_at>=?`).bind(Number(c.Id), new Date(now-7*D).toISOString()).all();
  const rep=fv3BuildReport(results||[], {tz, now, weeks:1});
  if(!rep.totals.sent) return;
  const t=rep.totals, cur=c.deal_currency||'';
  const best=rep.steps.filter(s=>s.sent>=5).sort((a, b)=>b.reply_rate-a.reply_rate)[0];
  const html=`<div style="font-family:system-ui,sans-serif;max-width:520px">
    <h2 style="margin:0 0 6px">Your follow-ups this week</h2>
    <p style="color:#555;margin:0 0 14px">${esc(c.client_name||'')} · Follow-up V3</p>
    <p style="font-size:16px;line-height:1.5">Follow-ups re-engaged <b>${t.leads_reengaged}</b> lead${t.leads_reengaged===1?'':'s'}
      (${t.reply_rate}% reply rate on ${t.sent} messages)${t.converted?`, and <b>${t.converted}</b> of them converted${t.revenue?` — <b>${esc(cur)} ${t.revenue.toLocaleString('en-IN')}</b> recovered`:''}`:''}.</p>
    ${best?`<p>Best step: <b>${esc(best.label)}</b> at ${best.reply_rate}% replies.</p>`:''}
    ${t.opt_out_rate>2?`<p style="color:#b45309">Opt-outs are at ${t.opt_out_rate}% — consider softer wording on the steps marked "watch".</p>`:''}
    <p style="color:#777;font-size:12px">Full report: 🔁 Follow-ups → Overview in Leadvyne. Turn this email off in the same place.</p></div>`;
  await deps.sendEmail(env, to, `Follow-ups re-engaged ${t.leads_reengaged} lead${t.leads_reengaged===1?'':'s'} this week`, html).catch(()=>null);
}
function esc(s){ return String(s??'').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

// ── Lead status (lead card + Chats) ──────────────────────────────────────────────────────────────
export async function fv3LeadStatus(env, deps, c, lead, {now=Date.now()}={}){
  const settings=await fv3GetSettings(env, c.Id);
  if(!settings?.enabled) return {enabled:false};
  const steps=await ladderRows(env, c.Id);
  const templates=await templateRows(env, c.Id);
  const {results:sends}=await env.DB.prepare(`SELECT id, step, kind, variant, sent_at, replied_at, converted_at, opted_out_at, delivery_status, delivered_at, read_at, delivery_error FROM followup_sends WHERE lead_id=? ORDER BY sent_at DESC LIMIT 50`).bind(Number(lead.Id)).all();
  let state=await env.DB.prepare(`SELECT * FROM followup_v3_leads WHERE lead_id=? AND client_id=?`).bind(Number(lead.Id),Number(c.Id)).first();
  const held=await env.DB.prepare(`SELECT lead_id FROM followup_v3_jobs WHERE client_id=? AND lead_id=? AND status IN ('sending','uncertain') LIMIT 1`).bind(Number(c.Id),Number(lead.Id)).first();
  if(held) state={...state,delivery_hold:true};
  let hasOrder=false;
  if(settings.cfg.exit_on_order && deps.orderPhones && lead.Phone){
    const o=await deps.orderPhones(env, c);
    hasOrder=fv3OrderCounts(o?.[digits10(lead.Phone)], lead);
  }
  const hasMeeting=!!(await deps.leadHasMeeting?.(env, c.Id, lead.Id).catch(()=>false));
  const cfg=settings.cfg;
  let accountHour=null;
  if(cfg.pro_smart_send){ const {results:hr}=await env.DB.prepare(`SELECT hours_json FROM followup_v3_leads WHERE client_id=?`).bind(Number(c.Id)).all(); accountHour=fpAccountHour(hr||[]); }
  const proposal=(await deps.proposals?.(env, c.Id, lead.Id).catch(()=>null)||{})[lead.Id]||null;
  const meeting=(await deps.meetingStates?.(env, c.Id, lead.Id).catch(()=>null)||{})[lead.Id]||null;
  const re=fv3ReengageFor(lead.Stage, {templates, cfg, stages:fv3PipelineStages(c, await stageOpts(deps, c, env))});
  const fbCtx=await fbLoadSweep(env, Number(c.Id)).catch(()=>null);
  const fbHit=fbCtx?await fbSweepLead(env, deps, c, fbCtx, {lead, sends:sends||[], state, cfg, now, tz:clientTz(c), preview:true, hasOrder, hasMeeting,
    prefHour:(cfg.smart_send_time||cfg.pro_smart_send)?(fv3PreferredHour(state?.hours_json)??(cfg.pro_smart_send&&Number.isInteger(accountHour)?accountHour:null)):null}).catch(()=>null):null;
  const d=fbHit?{...fbHit.d, steps:[], cycle:null}:fv3Decide({lead, steps:fv3StageLadderSteps(steps, cfg, lead, {templates, stages:fv3LadderStages(c)}), cfg, state, sends:sends||[], enabledAt:settings.enabled_at, now, tz:clientTz(c), hasOrder, reengageReady:!!re.template, reengageStage:re.stageLabel, hasMeeting, accountHour,
    proposal, meeting, proposalTemplates:fv3TrackTemplates(templates)});
  const lastFail=await env.DB.prepare(`SELECT error_message, error_code, failed_at, step FROM followup_send_failures WHERE lead_id=? AND failed_at>=? ORDER BY failed_at DESC LIMIT 1`)
    .bind(Number(lead.Id), new Date(now-3*D).toISOString()).first().catch(()=>null);
  // Pro add-ons on the lead card — only the parts the account switched on.
  const pro={};
  if(cfg.pro_auto_language){ const l=fpLeadLanguage(lead, state, c); pro.language=l; pro.language_name=fpLangName(l)||l; }
  if(cfg.pro_objections){ pro.objection=fpObjectionFor(lead, state); const sz=ms(state?.snooze_until); if(sz && sz>now) pro.snooze_until=new Date(sz).toISOString(); }
  if(cfg.pro_nba_home) pro.nba=fpNbaScore({lead, state, sends:sends||[], now});
  if(cfg.pro_quote_pdf){
    pro.quote_pdf=true;
    const q=await env.DB.prepare(`SELECT quote_no, total, currency, via, created_at FROM followup_v3_quotes WHERE client_id=? AND lead_id=? ORDER BY created_at DESC LIMIT 1`).bind(Number(c.Id), Number(lead.Id)).first().catch(()=>null);
    pro.last_quote=q||null;
  }
  const {results:actions}=await env.DB.prepare(`SELECT action, detail, by_email, at FROM followup_v3_actions WHERE client_id=? AND lead_id=? ORDER BY at DESC LIMIT 20`).bind(Number(c.Id), Number(lead.Id)).all().catch(()=>({results:[]}));
  return {enabled:true, ...d,
    pro,
    manual:state?.manual?{state:state.manual, until:state.manual_until||null, reason:state.manual_reason||null, by:state.manual_by||null, at:state.manual_at||null}:null,
    actions:(actions||[]).map(a=>({...a, label:FV3_ACTION_TEXT[a.action]||a.action})),
    paused:cfg.paused,
    defer_until:state?.defer_until||null,
    last_failure:lastFail?{...lastFail, ...fv3FailureHint(lastFail.error_code, lastFail.error_message)}:null,
    history:(sends||[]).slice(0, 12).map(s=>({step:s.step, kind:s.kind||'ladder', label:fv3StepLabel(Number(s.step)), variant:s.variant, sent_at:s.sent_at, replied_at:s.replied_at, converted_at:s.converted_at, opted_out_at:s.opted_out_at,delivery_status:s.delivery_status,delivered_at:s.delivered_at,read_at:s.read_at,delivery_error:s.delivery_error}))};
}

// One alarm owner per tenant; D1 holds each lead's next action. Cron only repairs missing alarms.
export async function fv3Schedule(env,cid){
  if(!env.FOLLOWUP_SCHEDULER) return;
  const stub=env.FOLLOWUP_SCHEDULER.get(env.FOLLOWUP_SCHEDULER.idFromName(String(cid)));
  const response=await stub.fetch('https://followups.internal/schedule',{method:'POST',body:JSON.stringify({cid:Number(cid)})});
  if(!response.ok) throw new Error('Follow-up alarm scheduling failed');
}

export function fv3Health(settings, now=Date.now()){
  const row=settings.row||{};
  let result={}; try{ result=JSON.parse(row.last_result||'{}'); }catch{}
  const status=!settings.enabled?'disabled':settings.cfg.paused?'paused':row.last_error||result.failed?'failed':!row.last_success_at||now-(ms(row.last_success_at)||0)>30*60000?'delayed':'healthy';
  return {status,last_attempt_at:row.last_run_at||null,last_success_at:row.last_success_at||null,last_check_at:row.last_check_at||null,error:row.last_error||(result.failed?result.failed+' send attempts failed; see send problems below':null),checked:result.checked||0,due:result.due||0,sent:result.sent||0,budget:result.budget??null};
}

// Signed Meta delivery callbacks are routed before the authenticated dashboard API.
export async function fv3DeliveryStatus(env, body){
  if(!await fv3EnsureSchema(env)) throw new Error('Follow-up storage unavailable');
  for(const entry of body.entry||[]) for(const change of entry.changes||[]) for(const st of change.value?.statuses||[]){
    if(!['sent','delivered','read','failed'].includes(st.status)||!st.id) continue;
    const at=new Date(Number(st.timestamp)*1000); if(!Number.isFinite(at.getTime())) continue;
    const status=st.status==='sent'?'accepted':st.status;
    await env.DB.prepare(`UPDATE followup_sends SET delivery_status=CASE WHEN delivery_status='read' THEN 'read' WHEN delivery_status='delivered' AND ?='accepted' THEN 'delivered' ELSE ? END, delivered_at=CASE WHEN ? IN ('delivered','read') THEN COALESCE(delivered_at,?) ELSE delivered_at END,read_at=CASE WHEN ?='read' THEN COALESCE(read_at,?) ELSE read_at END,delivery_error=CASE WHEN ?='failed' THEN ? ELSE delivery_error END WHERE provider_message_id=?`)
      .bind(status,status,status,at.toISOString(),status,at.toISOString(),status,JSON.stringify(st.errors||[]).slice(0,1000),st.id).run();
  }
}

// ── Leads page: bulk follow-up controls (POST /followups/v3/bulk) ───────────────────────────────
// One action for many leads, from the Leads table's selection. Always answers per lead: done, or
// skipped with the reason, so the confirm dialog can say "9 will be enrolled, 3 skipped" before
// anything changes (dry_run), and Undo can put back exactly what was there.
export const FV3_BULK_ACTIONS=['enroll', 'pause', 'resume', 'stop', 'skip_next', 'send_now', 'restore'];
export const FV3_STOP_REASONS=['won', 'lost', 'not_interested', 'wrong_number', 'other'];
export const FV3_BULK_MAX=500;
const FV3_ACTIVE=new Set(['due', 'scheduled', 'waiting_template']);
// What the action would change for one lead, or why it's skipped. d0 = fv3Decide before the action.
export function fv3BulkPlan(action, d0, state, {now=Date.now(), until=null, reason=''}={}){
  const manual=String(state?.manual||'');
  const skip=(code, text)=>({ok:false, code, text});
  if(!d0) return skip('unknown', 'Could not check this lead');
  if(action==='resume'){
    if(manual!=='paused' && manual!=='stopped') return skip('not_paused', 'Not paused or stopped by your team');
    return {ok:true, patch:{manual:null, manual_until:null, manual_reason:null}};
  }
  if(d0.reason==='opted_out') return skip('opted_out', 'Opted out of messages');
  if(d0.status==='goal_reached') return skip('goal_reached', 'Already won, booked or ordered');
  if(action==='enroll'){
    if(d0.reason==='closed' || d0.reason==='not_interested') return skip('closed', 'Lead is closed or not interested');
    if(d0.reason==='no_message') return skip('no_message', 'Never messaged you — a sequence starts after their first message');
    if(d0.status==='human') return skip('human', 'Your team is handling this chat (handover)');
    if(d0.status==='meeting') return skip('meeting', 'A meeting is booked — follow-ups resume after it');
    if(manual!=='paused' && manual!=='stopped' && FV3_ACTIVE.has(d0.status)) return skip('already', 'Already in a sequence');
    return {ok:true, patch:{manual:'enrolled', manual_until:null, manual_reason:null}};
  }
  if(action==='pause'){
    if(d0.status==='stopped') return skip('stopped', 'Already stopped');
    if(d0.status==='not_enrolled' || d0.status==='completed') return skip('not_in_sequence', 'Not in a sequence — nothing to pause');
    return {ok:true, patch:{manual:'paused', manual_until:until||null, manual_reason:null, send_now_at:null}};
  }
  if(action==='stop'){
    if(d0.status==='stopped') return skip('stopped', 'Already stopped');
    return {ok:true, patch:{manual:'stopped', manual_until:null, manual_reason:FV3_STOP_REASONS.includes(reason)?reason:'other', send_now_at:null}};
  }
  if(action==='skip_next'){
    if(!d0.next || !(d0.status==='due' || d0.status==='scheduled')) return skip('nothing_next', 'Nothing scheduled to skip');
    const sk=parseSkip(state);
    const steps=[...new Set([...(sk.cycle===d0.cycle?(sk.steps||[]):[]), Number(d0.next.step)])];
    return {ok:true, patch:{skip_json:JSON.stringify({cycle:d0.cycle, steps})}, skipped_step:Number(d0.next.step)};
  }
  if(action==='send_now'){
    if(d0.status==='due') return skip('already_due', 'Already going out now');
    if(d0.status!=='scheduled' || !d0.next) return skip('nothing_next', 'Nothing scheduled to send');
    return {ok:true, patch:{send_now_at:new Date(now).toISOString()}};
  }
  return skip('bad_action', 'Unknown action');
}
// Undo: only these columns, only these shapes.
const FV3_RESTORE_COLS=['manual', 'manual_until', 'manual_reason', 'send_now_at', 'skip_json'];
export function fv3CleanRestore(row){
  if(!row || typeof row!=='object') return null;
  const out={};
  const m=row.manual==null?null:String(row.manual);
  if(m!==null && !['paused', 'stopped', 'enrolled'].includes(m)) return null;
  out.manual=m;
  for(const k of ['manual_until', 'send_now_at']){ const v=row[k]; if(v==null || v===''){ out[k]=null; continue; } if(!ms(v)) return null; out[k]=new Date(ms(v)).toISOString(); }
  const r=row.manual_reason==null?null:String(row.manual_reason);
  if(r!==null && !FV3_STOP_REASONS.includes(r)) return null;
  out.manual_reason=r;
  let sk={}; try{ sk=JSON.parse(row.skip_json||'{}'); }catch(e){ return null; }
  if(!sk || typeof sk!=='object' || (sk.steps && !Array.isArray(sk.steps))) return null;
  out.skip_json=JSON.stringify(sk.cycle?{cycle:String(sk.cycle).slice(0, 40), steps:(sk.steps||[]).map(Number).filter(n=>n>=1 && n<=20).slice(0, 20)}:{});
  return out;
}
const FV3_ACTION_TEXT={enroll:'Started follow-ups', pause:'Paused follow-ups', resume:'Resumed follow-ups', stop:'Stopped follow-ups', skip_next:'Skipped the next follow-up', send_now:'Asked to send the next follow-up now', restore:'Undid the last follow-up change'};

// Everything fv3Decide needs for many leads, loaded once (mirrors fv3ProcessClient's loading).
async function decideContext(env, deps, c, settings, now){
  const cid=Number(c.Id), cfg=settings.cfg, tz=clientTz(c);
  const steps=await ladderRows(env, cid);
  const templates=await templateRows(env, cid);
  const proposalTemplates=fv3TrackTemplates(templates);
  const reStages=fv3PipelineStages(c, await stageOpts(deps, c, env));
  const ladderStages=fv3LadderStages(c);
  const proposals=await deps.proposals?.(env, cid).catch(()=>null)||{};
  const meetings=await deps.meetingStates?.(env, cid).catch(()=>null)||{};
  const meetingLeads=await deps.meetingLeadIds?.(env, cid).catch(()=>null)||new Set();
  const {results:sendRows}=await env.DB.prepare(`SELECT id, lead_id, step, kind, variant, sent_at, replied_at, converted_at, read_at FROM followup_sends WHERE client_id=? AND sent_at>=?`)
    .bind(cid, new Date(now-200*D).toISOString()).all();
  const sendsByLead={}; (sendRows||[]).forEach(r=>{ (sendsByLead[r.lead_id]||(sendsByLead[r.lead_id]=[])).push(r); });
  const {results:stateRows}=await env.DB.prepare(`SELECT * FROM followup_v3_leads WHERE client_id=?`).bind(cid).all();
  const stateByLead={}; (stateRows||[]).forEach(r=>{ stateByLead[r.lead_id]=r; });
  const {results:held}=await env.DB.prepare(`SELECT lead_id FROM followup_v3_jobs WHERE client_id=? AND status IN ('sending','uncertain')`).bind(cid).all();
  const heldSet=new Set((held||[]).map(r=>Number(r.lead_id)));
  const accountHour=cfg.pro_smart_send?fpAccountHour(stateRows||[]):null;
  const orders=cfg.exit_on_order && deps.orderPhones?await deps.orderPhones(env, c).catch(()=>null):null;
  const decide=(lead, state)=>{
    const st=heldSet.has(Number(lead.Id))?{...state, delivery_hold:true}:state;
    const re=fv3ReengageFor(lead?.Stage, {templates, cfg, stages:reStages});
    return fv3Decide({lead, steps:fv3StageLadderSteps(steps, cfg, lead, {templates, stages:ladderStages}), cfg, state:st, sends:sendsByLead[lead.Id]||[], enabledAt:settings.enabled_at, now, tz,
      hasOrder:lead.Phone?fv3OrderCounts(orders?.[digits10(lead.Phone)], lead):false, reengageReady:!!re.template, reengageStage:re.stageLabel,
      hasMeeting:meetingLeads.has(Number(lead.Id)), accountHour, proposal:proposals[lead.Id]||null, meeting:meetings[lead.Id]||null, proposalTemplates});
  };
  return {decide, stateByLead, tz};
}
async function leadsByIds(env, deps, cid, ids){
  const cols=await deps.leadColumns?.(env).catch(()=>null);
  const have=Array.isArray(cols) && cols.length?new Set(cols):null;
  // Owner / sharing decide whether a teammate may change this lead.
  const want=[...new Set([...fv3LeadFields(cols), ...['Owner', 'AssignedTo', 'SharedWith'].filter(f=>!have || have.has(f))])];
  const out=[];
  for(let i=0; i<ids.length; i+=100){
    const chunk=ids.slice(i, i+100);
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(`(ClientId,eq,${cid})~and(Id,in,${chunk.join(',')})`)}&limit=${chunk.length}&fields=${encodeURIComponent(want.join(','))}`);
    if(!r.ok) throw new Error('Could not read leads (NocoDB '+r.status+')');
    out.push(...((await r.json().catch(()=>({})))?.list||[]));
  }
  return out;
}
function leadVisibleTo(deps, c, email){
  const full=deps.seesAllLeads?deps.seesAllLeads(c, email):true;
  const me=String(email||'').trim().toLowerCase();
  return l=>full || (!!me && ([l.Owner, l.AssignedTo].some(v=>String(v||'').trim().toLowerCase()===me) || String(l.SharedWith||'').toLowerCase().includes(','+me+',')));
}
export async function fv3Bulk(env, deps, c, settings, body, {email='', now=Date.now()}={}){
  const cid=Number(c.Id);
  const action=String(body?.action||'');
  if(!FV3_BULK_ACTIONS.includes(action)) return {error:'Unknown action', status:400};
  const restoreRows=action==='restore'?(Array.isArray(body.restore)?body.restore:[]):null;
  const rawIds=action==='restore'?restoreRows.map(r=>r?.lead_id):(Array.isArray(body?.lead_ids)?body.lead_ids:[]);
  const ids=[...new Set(rawIds.map(Number).filter(n=>Number.isInteger(n) && n>0))];
  if(!ids.length) return {error:'Pick at least one lead.', status:400};
  if(ids.length>FV3_BULK_MAX) return {error:`At most ${FV3_BULK_MAX} leads at a time.`, status:400};
  let until=null;
  if(action==='pause' && body.until){
    const t=ms(body.until);
    if(!t || t<=now) return {error:'Pick a date in the future to pause until.', status:400};
    if(t>now+365*D) return {error:'Pause for at most a year.', status:400};
    until=new Date(t).toISOString();
  }
  const reason=String(body?.reason||'');
  if(action==='stop' && !FV3_STOP_REASONS.includes(reason)) return {error:'Pick why follow-ups should stop.', status:400};
  const dry=!!body?.dry_run;
  const leads=await leadsByIds(env, deps, cid, ids);
  const byId=new Map(leads.map(l=>[Number(l.Id), l]));
  const visible=leadVisibleTo(deps, c, email);
  const ctx=await decideContext(env, deps, c, settings, now);
  const restoreBy=new Map((restoreRows||[]).map(r=>[Number(r?.lead_id), r]));
  const done=[], skipped=[], writes=[];
  for(const id of ids){
    const lead=byId.get(id);
    if(!lead){ skipped.push({lead_id:id, code:'not_found', text:'Lead not found'}); continue; }
    const name=String(lead.Name||lead.Phone||('Lead '+id)).slice(0, 80);
    if(!visible(lead)){ skipped.push({lead_id:id, name, code:'not_yours', text:'Not one of your leads'}); continue; }
    const state=ctx.stateByLead[id]||null;
    const d0=ctx.decide(lead, state);
    let plan;
    if(action==='restore'){ const clean=fv3CleanRestore(restoreBy.get(id)); plan=clean?{ok:true, patch:clean}:{ok:false, code:'bad_restore', text:'Nothing to undo'}; }
    else plan=fv3BulkPlan(action, d0, state, {now, until, reason});
    if(!plan.ok){ skipped.push({lead_id:id, name, code:plan.code, text:plan.text}); continue; }
    const after={...(state||{}), ...plan.patch};
    if(action==='enroll' || action==='restore' || action==='resume') after.manual_at=new Date(now).toISOString();
    const d1=ctx.decide(lead, after);
    if(action==='enroll' && !FV3_ACTIVE.has(d1.status)){ skipped.push({lead_id:id, name, code:'nothing_to_send', text:'Nothing left to send — '+String(d1.text||'').replace(/\.$/, '')}); continue; }
    const before={lead_id:id}; FV3_RESTORE_COLS.forEach(k=>{ before[k]=state?.[k]??null; });
    done.push({lead_id:id, name, before, status:d1.status, reason:d1.reason, text:d1.text, next:d1.next||null});
    if(dry) continue;
    const cols={...plan.patch, manual_by:String(email||'').slice(0, 120), manual_at:new Date(now).toISOString()};
    const keys=Object.keys(cols);
    writes.push(env.DB.prepare(`INSERT INTO followup_v3_leads (lead_id, client_id, lead_name, status, reason, next_step, next_due_at, updated_at, ${keys.join(', ')}) VALUES (?,?,?,?,?,?,?,?${',?'.repeat(keys.length)})
      ON CONFLICT(lead_id) DO UPDATE SET status=excluded.status, reason=excluded.reason, next_step=excluded.next_step, next_due_at=excluded.next_due_at, updated_at=excluded.updated_at, ${keys.map(k=>`${k}=excluded.${k}`).join(', ')}`)
      .bind(id, cid, String(lead.Name||'').slice(0, 120), d1.status, d1.reason, d1.next?.step??null, d1.next?.due_at??null, new Date(now).toISOString(), ...keys.map(k=>cols[k])));
    const detail=action==='pause'?(until?'until '+fv3FmtLocal(ms(until), ctx.tz):'until resumed'):action==='stop'?reason.replace(/_/g, ' '):action==='skip_next'?fv3StepLabel(plan.skipped_step):'';
    writes.push(env.DB.prepare(`INSERT INTO followup_v3_actions (client_id, lead_id, action, detail, by_email, at) VALUES (?,?,?,?,?,?)`)
      .bind(cid, id, action, detail, String(email||'').slice(0, 120), new Date(now).toISOString()));
  }
  if(writes.length){
    if(env.DB.batch) for(let i=0; i<writes.length; i+=50) await env.DB.batch(writes.slice(i, i+50));
    else for(const w of writes) await w.run();
  }
  // "Send now" goes out on the next alarm (about a second); the rest wait for the regular sweep,
  // which leaves time to Undo.
  if(!dry && action==='send_now' && done.length) await fv3Schedule(env, cid).catch(e=>deps.reportOpsError?.(env, 'followup v3 bulk schedule', e, {clientId:cid}));
  const reasons={}; skipped.forEach(x=>{ (reasons[x.code]||(reasons[x.code]={code:x.code, text:x.text, n:0})).n++; });
  return {ok:true, action, dry_run:dry, done, skipped, skip_reasons:Object.values(reasons).sort((a, b)=>b.n-a.n),
    undo:!dry && action!=='send_now' && action!=='restore' && done.length?done.map(x=>x.before):null};
}

// ── Routes: /followups/v3/* ──────────────────────────────────────────────────────────────────────
export async function fv3HandleRoute(request, env, deps, url){
  const {json}=deps;
  const payload=await deps.requireSession(request, env);
  if(!payload) return json({error:'Invalid or expired session'}, 401);
  if(!await fv3EnsureSchema(env)) return json({error:'Storage unavailable'}, 503);
  const cid=Number(payload.cid);
  const c=await deps.getClientById(env, cid);
  if(!c) return json({error:'Client not found'}, 404);
  const path=url.pathname.replace(/^\/followups\/v3/, '');
  const method=request.method;

  if(path==='/settings' && method==='GET'){
    const s=await fv3GetSettings(env, cid);
    return json({enabled:s.enabled, enabled_at:s.enabled_at, config:s.cfg, health:fv3Health(s), defaults:FV3_DEFAULTS, last_setup:s.last_setup||{}, checklist:s.enabled?await checklist(env, deps, c, s):[],
      stages:fv3PipelineStages(c, await stageOpts(deps, c, env)), approved_templates:await approvedNames(env, cid)});
  }
  if(path==='/settings' && method==='POST'){
    const body=await request.json().catch(()=>({}));
    const before=await fv3GetSettings(env, cid);
    const s=await fv3SaveSettings(env, cid, {enabled:body.enabled, config:body.config, industry:c.industry||''});
    let setup=null;
    if(s.enabled && !before.enabled) setup=await fv3Setup(env, deps, c, s).catch(e=>({error:e.message}));
    // Home reads this flag from the client record, so accounts without the add-on make no extra call.
    const nbaOn=!!(s.enabled && s.cfg.pro_nba_home);
    if(nbaOn!==(c.followup_pro_nba==='Yes')) await deps.setClientFlag?.(env, cid, 'followup_pro_nba', nbaOn?'Yes':'No').catch(e=>deps.reportOpsError?.(env, 'followup v3 nba flag', e, {clientId:cid}));
    await fv3Schedule(env,cid);
    return json({ok:true, health:fv3Health(await fv3GetSettings(env,cid)), enabled:s.enabled, enabled_at:s.enabled_at, config:s.cfg, setup, checklist:s.enabled?await checklist(env, deps, c, s):[], approved_templates:await approvedNames(env, cid)});
  }
  if(path==='/setup' && method==='POST'){
    const s=await fv3GetSettings(env, cid);
    if(!s.enabled) return json({error:'Switch Follow-up V3 on first.'}, 400);
    const body=await request.json().catch(()=>({}));
    const setup=await fv3Setup(env, deps, c, s, {resubmit:!!body.resubmit});
    return json({ok:true, setup, checklist:await checklist(env, deps, c, s)});
  }
  // ── My templates: write a follow-up template, submit it to WhatsApp, use it for any step ──
  // ── Campaign builder (followup-v3-builder.js): hand-built drip campaigns per pipeline stage ──
  if(path==='/builder' || path.startsWith('/builder/')){
    const r=await fbRoute(env, {...deps, schedule:fv3Schedule}, c, path, method, method==='POST'?await request.json().catch(()=>({})):null, {email:payload.email||payload.sub||'', url});
    return json(r, r.error?(r.status||400):200);
  }
  if(path.startsWith('/templates')){
    const r=await fv3TemplatesRoute(env, deps, c, path, method, method==='POST'?await request.json().catch(()=>({})):null);
    return json(r, r.error?(r.status||400):200);
  }
  // Leads page opened → send whatever is already due now instead of waiting for the next
  // 15-minute tick. At most once every FV3_RUN_NOW_GAP_MS per account, never alongside the cron.
  if(path==='/attempts' && method==='GET'){
    const {results}=await env.DB.prepare(`SELECT lead_id,cycle,step,status,updated_at FROM followup_v3_jobs WHERE client_id=? AND status IN ('sending','uncertain') ORDER BY updated_at DESC LIMIT 100`).bind(cid).all();
    return json({list:results||[]});
  }
  if(path==='/attempts/resolve' && method==='POST'){
    const b=await request.json();
    if(!['sent','not_sent'].includes(b.outcome)) return json({error:'Verify whether the provider sent this message first'},400);
    const job=await env.DB.prepare(`SELECT * FROM followup_v3_jobs WHERE client_id=? AND lead_id=? AND cycle=? AND step=?`).bind(cid,Number(b.lead_id),String(b.cycle),Number(b.step)).first();
    if(!job || !['sending','uncertain'].includes(job.status)) return json({error:'Attempt not awaiting verification'},409);
    if(Date.now()-(ms(job.updated_at)||0)<SWEEP_LOCK_MS) return json({error:'Wait 10 minutes for the in-progress send to settle before verifying'},409);
    if(b.outcome==='sent'){
      // Recover the send ledger if the provider accepted a message but persistence failed.
      const logged=await env.DB.prepare(`SELECT id FROM followup_sends WHERE client_id=? AND lead_id=? AND step=? AND sent_at>=? LIMIT 1`).bind(cid,job.lead_id,job.step,new Date((ms(job.updated_at)||0)-5*60000).toISOString()).first();
      if(!logged) await env.DB.prepare(`INSERT INTO followup_sends (client_id,lead_id,step,variant,sent_at,v3,kind,delivery_status) VALUES (?,?,?,'VERIFIED',?,1,?,'accepted')`).bind(cid,job.lead_id,job.step,job.updated_at,job.step===REENGAGE_STEP?'reengage':'ladder').run();
    }
    await env.DB.prepare(`UPDATE followup_v3_leads SET retries=0,defer_until=NULL WHERE client_id=? AND lead_id=?`).bind(cid,job.lead_id).run();
    await env.DB.prepare(`UPDATE followup_v3_jobs SET status=?,updated_at=? WHERE client_id=? AND lead_id=? AND cycle=? AND step=? AND status IN ('sending','uncertain')`).bind(b.outcome==='sent'?'verified_sent':'retry',new Date().toISOString(),cid,job.lead_id,job.cycle,job.step).run();
    await fv3Schedule(env,cid);
    return json({ok:true});
  }
  if(path==='/check' && method==='POST'){
    const s=await fv3GetSettings(env,cid);
    if(!s.enabled) return json({error:'Switch Follow-up V3 on first'},400);
    const result=await fv3ProcessClient(env,deps,c,s,{preview:true});
    await env.DB.prepare(`UPDATE followup_v3_settings SET last_check_at=? WHERE client_id=?`).bind(new Date().toISOString(),cid).run();
    return json(result);
  }
  if(path==='/run' && method==='POST'){
    const s=await fv3GetSettings(env, cid);
    if(!s.enabled) return json({ok:true, enabled:false});
    const r=await fv3RunClient(env, deps, c, s, {minGapMs:FV3_RUN_NOW_GAP_MS})
      .catch(e=>{ deps.reportOpsError?.(env, 'followup v3 run now', e, {clientId:cid}); return {sent:0,error:e.message||'Follow-up run failed'}; });
    return json({ok:!r.error, enabled:true, sent:r.sent||0, due:r.due||0, skipped:r.skipped||null, error:r.error||null},r.error?500:200);
  }
  if(path==='/lead' && method==='GET'){
    const leadId=Number(url.searchParams.get('lead_id'));
    if(!leadId) return json({error:'lead_id required'}, 400);
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${leadId}`);
    if(!r.ok) return json({error:'Lead not found'}, 404);
    const lead=await r.json().catch(()=>null);
    if(!lead || String(lead.ClientId)!==String(cid)) return json({error:'Not your lead'}, 403);
    return json(await fv3LeadStatus(env, deps, c, lead));
  }
  if(path==='/lead/skip' && method==='POST'){
    const {lead_id, step}=await request.json().catch(()=>({}));
    const leadId=Number(lead_id), st=Number(step);
    if(!leadId || !(st>=1 && st<=REENGAGE_STEP)) return json({error:'lead_id and step required'}, 400);
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${leadId}`);
    const lead=r.ok?await r.json().catch(()=>null):null;
    if(!lead || String(lead.ClientId)!==String(cid)) return json({error:'Not your lead'}, 403);
    const lastCust=fv3LastCustomerMs(lead);
    if(!lastCust) return json({error:'Nothing scheduled for this lead.'}, 400);
    const cycle=new Date(lastCust).toISOString();
    const state=await env.DB.prepare(`SELECT skip_json FROM followup_v3_leads WHERE lead_id=?`).bind(leadId).first();
    const skip=parseSkip(state);
    const stepsList=[...new Set([...(skip.cycle===cycle?(skip.steps||[]):[]), st])];
    await env.DB.prepare(`INSERT INTO followup_v3_leads (lead_id, client_id, skip_json, lead_name, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(lead_id) DO UPDATE SET skip_json=excluded.skip_json, updated_at=excluded.updated_at`)
      .bind(leadId, cid, JSON.stringify({cycle, steps:stepsList}), String(lead.Name||'').slice(0, 120), new Date().toISOString()).run();
    return json(await fv3LeadStatus(env, deps, c, lead));
  }
  // Leads page: every lead's follow-up state in one read (the table's Follow-up column + filters).
  if(path==='/leads' && method==='GET'){
    const s=await fv3GetSettings(env, cid);
    if(!s.enabled) return json({enabled:false});
    const {results}=await env.DB.prepare(`SELECT lead_id, status, reason, next_step, next_due_at, manual, manual_until, manual_reason FROM followup_v3_leads WHERE client_id=?`).bind(cid).all();
    const {results:fails}=await env.DB.prepare(`SELECT DISTINCT lead_id FROM followup_send_failures WHERE client_id=? AND failed_at>=?`).bind(cid, new Date(Date.now()-3*D).toISOString()).all().catch(()=>({results:[]}));
    const failed=new Set((fails||[]).map(r=>Number(r.lead_id)));
    return json({enabled:true, paused:!!s.cfg.paused, stop_reasons:FV3_STOP_REASONS, max:FV3_BULK_MAX,
      list:(results||[]).map(r=>({...r, label:r.next_step?fv3StepLabel(Number(r.next_step)):'', failed:failed.has(Number(r.lead_id))}))});
  }
  if(path==='/bulk' && method==='POST'){
    const s=await fv3GetSettings(env, cid);
    if(!s.enabled) return json({error:'Turn on Follow-up V3 first (Follow-ups → Settings).', code:'v3_off'}, 400);
    const body=await request.json().catch(()=>({}));
    const r=await fv3Bulk(env, deps, c, s, body, {email:payload.email||''}).catch(e=>({error:e.message||'Bulk action failed', status:502}));
    return json(r, r.error?(r.status||400):200);
  }
  if(path==='/upcoming' && method==='GET'){
    const {results}=await env.DB.prepare(`SELECT lead_id, lead_name, status, next_step, next_due_at FROM followup_v3_leads WHERE client_id=? AND status IN ('due','scheduled') AND next_due_at IS NOT NULL AND next_due_at<=? ORDER BY next_due_at ASC LIMIT 200`)
      .bind(cid, new Date(Date.now()+D).toISOString()).all();
    return json({list:(results||[]).map(r=>({...r, label:fv3StepLabel(Number(r.next_step))}))});
  }
  if(path==='/report' && method==='GET'){
    const days=clampInt(url.searchParams.get('days'), 7, 180, 30);
    const since=new Date(Date.now()-days*D).toISOString();
    const s=await fv3GetSettings(env, cid);
    const {results:rows}=await env.DB.prepare(`SELECT step, kind, variant, sent_at, replied_at, converted_at, revenue, opted_out_at, lead_id FROM followup_sends WHERE client_id=? AND sent_at>=?`).bind(cid, since).all();
    const rep=fv3BuildReport(rows||[], {tz:clientTz(c), weeks:Math.min(12, Math.ceil(days/7)), ladder:await ladderRows(env, cid)});
    const {results:statusRows}=await env.DB.prepare(`SELECT status, COUNT(*) n FROM followup_v3_leads WHERE client_id=? GROUP BY status`).bind(cid).all();
    const statusCounts={}; (statusRows||[]).forEach(r=>{ statusCounts[r.status||'unknown']=r.n; });
    // Why leads are / aren't in a sequence right now (Couplo, Oct 2026: 97 sends in 30 days for
    // 1,005 leads) — one row per reason with the fix, so the gap is visible instead of silent.
    const {results:reasonRows}=await env.DB.prepare(`SELECT reason, COUNT(*) n FROM followup_v3_leads WHERE client_id=? GROUP BY reason`).bind(cid).all();
    const coverage=fv3CoverageRows(reasonRows||[], s.cfg);
    const {results:fails}=await env.DB.prepare(`SELECT error_code, MAX(error_message) error_message, COUNT(*) n, MAX(failed_at) last_at FROM followup_send_failures WHERE client_id=? AND failed_at>=? GROUP BY error_code ORDER BY n DESC LIMIT 10`).bind(cid, since).all();
    // Industry benchmark: average reply rate per step across other V3 accounts in the same industry
    // (anonymised; needs 3+ accounts with 20+ sends on that step).
    let benchmark=null;
    if(s.industry){
      const {results:b}=await env.DB.prepare(`SELECT fs.client_id, fs.step, COUNT(*) sent, SUM(CASE WHEN fs.replied_at IS NOT NULL THEN 1 ELSE 0 END) replied
        FROM followup_sends fs JOIN followup_v3_settings s ON s.client_id=fs.client_id
        WHERE s.industry=? AND fs.client_id!=? AND fs.v3=1 AND fs.sent_at>=? GROUP BY fs.client_id, fs.step`).bind(s.industry, cid, since).all().catch(()=>({results:[]}));
      const per={};
      (b||[]).filter(r=>r.sent>=20).forEach(r=>{ (per[r.step]||(per[r.step]=[])).push(r.replied/r.sent); });
      const out={}; Object.entries(per).forEach(([st, rates])=>{ if(rates.length>=3) out[st]=Math.round(rates.reduce((a, x)=>a+x, 0)/rates.length*1000)/10; });
      benchmark=Object.keys(out).length?{industry:s.industry, reply_rate_by_step:out}:null;
    }
    const {results:delivery}=await env.DB.prepare(`SELECT delivery_status status,COUNT(*) n FROM followup_sends WHERE client_id=? AND sent_at>=? GROUP BY delivery_status`).bind(cid,since).all();
    const uncertain=(await env.DB.prepare(`SELECT COUNT(*) n FROM followup_v3_jobs WHERE client_id=? AND status IN ('sending','uncertain')`).bind(cid).first())?.n||0;
    return json({health:fv3Health(s),delivery:delivery||[],uncertain,days, ...rep, in_sequence:(statusCounts.due||0)+(statusCounts.scheduled||0), status_counts:statusCounts, coverage,
      failures:(fails||[]).map(f=>({...f, ...fv3FailureHint(f.error_code, f.error_message)})),
      templates:(await templateRows(env, cid)).map(t=>({kind:t.kind, name:t.name, status:t.status, error:t.error})),
      benchmark, currency:c.deal_currency||''});
  }
  if(path==='/report/leads' && method==='GET'){
    const days=clampInt(url.searchParams.get('days'), 7, 180, 30);
    const step=Number(url.searchParams.get('step'));
    const outcome=String(url.searchParams.get('outcome')||'all');
    const cond={replied:'AND replied_at IS NOT NULL', ignored:'AND replied_at IS NULL', converted:'AND converted_at IS NOT NULL', opted_out:'AND opted_out_at IS NOT NULL'}[outcome]||'';
    const stepCond=step===REENGAGE_STEP?`AND (step=${REENGAGE_STEP} OR kind='reengage')`:(step>=1&&step<=5?`AND step=${step} AND kind!='reengage'`:'');
    const {results}=await env.DB.prepare(`SELECT lead_id, lead_name, step, kind, variant, sent_at, replied_at, converted_at, revenue, opted_out_at FROM followup_sends WHERE client_id=? AND sent_at>=? ${stepCond} ${cond} ORDER BY sent_at DESC LIMIT 100`)
      .bind(cid, new Date(Date.now()-days*D).toISOString()).all();
    return json({list:results||[]});
  }

  // ── Pro: next-best-action list for Home ──
  if(path==='/nba' && method==='GET'){
    const s=await fv3GetSettings(env, cid);
    if(!s?.enabled || !s.cfg.pro_nba_home) return json({enabled:false});
    const limit=clampInt(url.searchParams.get('limit'), 1, 50, 12);
    const fields=fv3LeadFields(await deps.leadColumns?.(env).catch(()=>null));
    const leads=[];
    for(let page=1; page<=3; page++){
      const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(`(ClientId,eq,${cid})`)}&sort=-Id&limit=200&offset=${(page-1)*200}&fields=${encodeURIComponent(fields.join(','))}`);
      if(!r.ok) return json({error:'Could not read leads'}, 502);
      const list=(await r.json().catch(()=>({})))?.list||[];
      leads.push(...list);
      if(list.length<200) break;
    }
    // Staff see the leads they own or that are shared with them; owner / admins see everyone's.
    const full=deps.seesAllLeads?deps.seesAllLeads(c, payload.email):true;
    const me=String(payload.email||'').trim().toLowerCase();
    const mine=l=>full || (!!me && ([l.Owner, l.AssignedTo].some(v=>String(v||'').trim().toLowerCase()===me) || String(l.SharedWith||'').toLowerCase().includes(','+me+',')));
    const {results:stateRows}=await env.DB.prepare(`SELECT lead_id, hours_json, last_text, snooze_until FROM followup_v3_leads WHERE client_id=?`).bind(cid).all();
    const stateBy={}; (stateRows||[]).forEach(r=>{ stateBy[r.lead_id]=r; });
    const {results:sendRows}=await env.DB.prepare(`SELECT lead_id, sent_at, replied_at FROM followup_sends WHERE client_id=? AND sent_at>=?`).bind(cid, new Date(Date.now()-30*D).toISOString()).all();
    const sendsBy={}; (sendRows||[]).forEach(r=>{ (sendsBy[r.lead_id]||(sendsBy[r.lead_id]=[])).push(r); });
    const now=Date.now();
    const rows=leads.filter(mine).map(l=>{
      const n=fpNbaScore({lead:l, state:stateBy[l.Id], sends:sendsBy[l.Id]||[], now});
      return n&&{lead_id:l.Id, name:String(l.Name||'').slice(0, 80), phone:l.Phone||'', stage:l.Stage||'', ...n};
    }).filter(Boolean).sort((a, b)=>b.score-a.score);
    const counts={critical:0, warm:0, nurture:0, cold:0};
    rows.forEach(r=>{ counts[r.band]++; });
    const bands=url.searchParams.get('bands')==='1'?Object.fromEntries(rows.map(r=>[r.lead_id, r.band])):undefined;
    return json({enabled:true, counts, list:rows.slice(0, limit), scanned:leads.length, ...(bands?{bands}:{})});
  }

  // ── Pro: quote / proposal PDF ──
  if((path==='/quote/catalog' && method==='GET') || (path==='/quote' && method==='POST')){
    const s=await fv3GetSettings(env, cid);
    if(!s?.enabled || !s.cfg.pro_quote_pdf) return json({error:'Turn on "Quote PDF in one tap" in Follow-ups → Settings → Pro add-ons first.'}, 400);
    const body=method==='POST'?await request.json().catch(()=>({})):{};
    const leadId=Number(method==='POST'?body.lead_id:url.searchParams.get('lead_id'));
    if(!leadId) return json({error:'lead_id required'}, 400);
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${leadId}`);
    const lead=r.ok?await r.json().catch(()=>null):null;
    if(!lead || String(lead.ClientId)!==String(cid)) return json({error:'Not your lead'}, 403);
    const catalog=await quoteCatalog(env, deps, c);
    const lastCust=fv3LastCustomerMs(lead);
    const windowOpen=!!lastCust && Date.now()-lastCust<D-SESSION_WINDOW_MARGIN;
    if(method==='GET'){
      const suggested=fpMatchProducts(catalog, lead, 3).map(p=>p.key);
      return json({catalog:catalog.slice(0, 300).map(p=>({key:p.key, name:p.name, sku:p.sku, price:p.price, currency:p.currency||c.deal_currency||'', image:p.images[0]||'', description:p.description.slice(0, 160), category:p.category})),
        suggested, window_open:windowOpen, lead:{id:lead.Id, name:lead.Name||'', interested:lead.InterestedProduct||''},
        valid_days:s.cfg.pro_quote_valid_days, note:s.cfg.pro_quote_note, currency:c.deal_currency||''});
    }
    const byKey=new Map(catalog.map(p=>[p.key, p]));
    const items=[];
    for(const it of (Array.isArray(body.items)?body.items:[]).slice(0, 20)){
      const qty=Math.max(1, Math.min(999, Math.round(Number(it?.qty)||1)));
      if(it?.key && byKey.has(String(it.key))) items.push({...byKey.get(String(it.key)), qty, ...(Number(it.price)>0?{price:Number(it.price)}:{})});
      else if(String(it?.name||'').trim() && Number(it?.price)>=0) items.push(fpQuoteItem({name:it.name, price:Number(it.price)||0, description:it.description||''}, {qty, currency:c.deal_currency||''}));
    }
    if(!items.length) return json({error:'Pick at least one product for the quote.'}, 400);
    const q=await fv3BuildLeadQuote(env, deps, c, lead, items, {discount:Number(body.discount)||0, note:String(body.note??s.cfg.pro_quote_note??'').slice(0, 500), validDays:clampInt(body.valid_days, 1, 90, s.cfg.pro_quote_valid_days)});
    if(!body.send) return new Response(q.bytes, {status:200, headers:{'Content-Type':'application/pdf', 'Content-Disposition':`inline; filename="${q.name}"`, 'X-Quote-No':q.quote_no, 'Access-Control-Expose-Headers':'X-Quote-No'}});
    if(!windowOpen) return json({error:'The customer\'s 24-hour WhatsApp window is closed, so WhatsApp won\'t deliver a file now. Download the PDF and send it after they write again (or send a template first).', window_open:false}, 409);
    const lang=s.cfg.pro_auto_language?fpLeadLanguage(lead, await env.DB.prepare(`SELECT last_text, last_lang FROM followup_v3_leads WHERE lead_id=?`).bind(leadId).first().catch(()=>null), c):null;
    const first=String(lead.Name||'').trim().split(/\s+/)[0]||'there';
    const until=new Date(Date.now()+clampInt(body.valid_days, 1, 90, s.cfg.pro_quote_valid_days)*D).toLocaleDateString('en-GB', {day:'numeric', month:'short'});
    const total=`${items[0]?.currency||c.deal_currency||''} ${q.totals.total.toLocaleString('en-US', {maximumFractionDigits:2})}`.trim();
    let caption=String(body.message||'').trim().slice(0, 900)||`Hi ${first}, here is your quotation ${q.quote_no} for ${items.map(i=>i.name).slice(0, 3).join(', ')}${items.length>3?' and more':''}. Total: ${total}, valid until ${until}. Reply here with any questions 😊`;
    if(lang && !String(body.message||'').trim()) caption=await translateTo(env, deps, c, caption, lang).catch(()=>null)||caption;
    try{ await sendQuoteToChat(c, lead, q, caption); }
    catch(e){ return json({error:e.message||'Could not send the quote'}, 502); }
    await logQuote(env, cid, leadId, q, 'manual');
    return json({ok:true, sent:true, quote_no:q.quote_no, total:q.totals.total, caption});
  }
  return json({error:'Not found'}, 404);
}

function templateOut(t, uses=[]){
  let params=[]; try{ params=JSON.parse(t.params||'[]'); }catch(e){}
  return {kind:t.kind, name:t.name, label:t.label||'', body:t.body||'', language:t.language, category:t.category||'MARKETING', status:t.status, error:t.error||'',
    params, custom:fv3IsCustomKind(t.kind), submitted_at:t.submitted_at, checked_at:t.checked_at||null, uses};
}
// Follow-ups → Settings → My templates (/followups/v3/templates…). Returns a JSON body; {error, status} on failure.
export async function fv3TemplatesRoute(env, deps, c, path, method, body){
  const cid=Number(c.Id);
  const s=await fv3GetSettings(env, cid);
  await ensureLadderTable(env);
  const listOut=async()=>{
    const cur=await fv3GetSettings(env, cid), steps=await ladderRows(env, cid);
    const rows=await templateRows(env, cid);
    return {list:rows.map(t=>templateOut(t, fv3TemplateUses(t.name, {cfg:cur.cfg, steps}))).sort((a, b)=>(b.custom-a.custom)||String(b.submitted_at).localeCompare(String(a.submitted_at))),
      param_values:FV3_PARAM_VALUES, max:FV3_CUSTOM_MAX, stages:fv3PipelineStages(c, await stageOpts(deps, c, env))};
  };
  if(path==='/templates' && method==='GET') return listOut();
  const creds=deps.metaCreds?.(c)||null;
  if(path==='/templates/check' && method==='POST'){
    if(!creds?.waba_id || !creds?.wa_token) return {error:'Connect the WhatsApp Cloud API in Settings → Channels first.', status:400};
    for(const t of (await templateRows(env, cid)).filter(x=>fv3IsCustomKind(x.kind) && x.status!=='ERROR'))
      await pollTemplate(env, creds, t).catch(e=>deps.reportOpsError?.(env, 'followup v3 custom template check', e, {clientId:cid}));
    return listOut();
  }
  if(path==='/templates' && method==='POST'){
    if(!creds?.waba_id || !creds?.wa_token) return {error:'Connect the WhatsApp Cloud API in Settings → Channels first: templates are submitted to your WhatsApp account.', status:400};
    const preset=fv3CustomTemplate(body, {industry:c.industry||s.industry, businessName:c.client_name});
    if(preset.error) return {error:preset.error, status:400};
    const rows=await templateRows(env, cid);
    const cur=rows.find(x=>x.kind===preset.kind);
    // Same name again: only a rejected / failed one can be fixed and sent again (as name_v2, _v3 …,
    // because WhatsApp keeps a rejected name). An approved or pending one can't be changed.
    if(cur && !['REJECTED', 'ERROR'].includes(cur.status)) return {error:`You already have a template called "${cur.label||cur.name}" (${String(cur.status).toLowerCase()}). Pick another name.`, status:409};
    if(!cur && rows.filter(x=>fv3IsCustomKind(x.kind)&&!isLibraryKind(x.kind)).length>=FV3_CUSTOM_MAX) return {error:`You can keep up to ${FV3_CUSTOM_MAX} templates of your own. Delete one you no longer use first.`, status:400};
    const attempt=cur?(cur.attempt||1)+(cur.status==='REJECTED'?1:0):1;
    const res=await submitTemplate(env, creds, cid, preset.kind, preset, attempt);
    const out=await listOut();
    return res.status==='ERROR'?{...out, error:res.error||'WhatsApp did not accept the template.', status:502}:{...out, ok:true, template:out.list.find(t=>t.kind===preset.kind)||null};
  }
  // ↻ Recreate: send a failed or rejected template to WhatsApp again with the wording on file
  // (automatic ones fall back to their preset). A rejected name can't be reused, so it goes as _v2, _v3 …
  if(path==='/templates/recreate' && method==='POST'){
    if(!creds?.waba_id || !creds?.wa_token) return {error:'Connect the WhatsApp Cloud API in Settings → Channels first.', status:400};
    const kind=String(body?.kind||'');
    const t=(await templateRows(env, cid)).find(x=>x.kind===kind);
    if(!t) return {error:'Template not found.', status:404};
    if(!['REJECTED', 'ERROR'].includes(t.status)) return {error:`This template is ${String(t.status).toLowerCase()} — only one that failed or was rejected can be recreated.`, status:409};
    const opts={industry:c.industry||s.industry, businessName:c.client_name};
    let params=[]; try{ params=JSON.parse(t.params||'[]'); }catch(e){}
    const fallback=fv3TemplatePreset(kind, opts);
    const text=String(t.body||'').trim()||fallback?.body||'';
    if(!text) return {error:'The wording of this template is not on file. Use "Check again" in Follow-up V3 settings to recreate the automatic templates.', status:409};
    if(!params.length && !t.body && fallback) params=fallback.params;
    const sample={name:'Asha', business:String(c.client_name||'Our team').slice(0, 40), interest:fv3InterestFallback(opts.industry), proposal:'the proposal'};
    const preset={kind, body:text, params, category:t.category||'MARKETING', language:t.language||'en', label:t.label||'', example:params.map(p=>sample[p]||'Asha'),
      ...(fv3IsCustomKind(kind)?{name:String(t.name).replace(/_v\d+$/, ''), custom:true}:{})};
    const attempt=(t.attempt||1)+(t.status==='REJECTED'?1:0);
    const res=await submitTemplate(env, creds, cid, kind, preset, attempt);
    const out=await listOut();
    return res.status==='ERROR'?{...out, error:res.error||'WhatsApp did not accept the template.', status:502}:{...out, ok:true, template:out.list.find(x=>x.kind===kind)||null};
  }
  if(path==='/templates/delete' && method==='POST'){
    const kind=String(body?.kind||'');
    if(!fv3IsCustomKind(kind)) return {error:'Only templates you wrote can be deleted here.', status:400};
    const t=(await templateRows(env, cid)).find(x=>x.kind===kind);
    if(!t) return {error:'Template not found.', status:404};
    const uses=fv3TemplateUses(t.name, {cfg:s.cfg, steps:await ladderRows(env, cid)});
    if(uses.length) return {error:'This template is still used for a follow-up step. Pick another template for that step first.', uses, status:409};
    // Only removed from this list: the template stays in WhatsApp Manager (delete it there if you want).
    await env.DB.prepare(`DELETE FROM followup_v3_templates WHERE client_id=? AND kind=?`).bind(cid, kind).run();
    return {...await listOut(), ok:true};
  }
  if(path==='/templates/assign' && method==='POST'){
    const step=Number(body?.step), stage=String(body?.stage||'').trim().slice(0, 60);
    if(![3, 4, 5, REENGAGE_STEP].includes(step)) return {error:'Pick Day 1, Day 3, Day 7 or Re-engage.', status:400};
    const clear=!body?.kind;
    const t=clear?null:(await templateRows(env, cid)).find(x=>x.kind===String(body.kind));
    if(!clear && !t) return {error:'Template not found.', status:404};
    if(t && t.status!=='APPROVED') return {error:'WhatsApp has not approved this template yet. You can use it once it is approved.', status:409};
    let params=[]; try{ params=JSON.parse(t?.params||'[]'); }catch(e){}
    const own=t?{template_name:t.name, template_language:t.language}:null;
    const now=new Date().toISOString();
    if(!stage && step!==REENGAGE_STEP){
      // Every stage: the ladder's own step row (the same one the Follow-up Engine editor shows).
      await env.DB.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, days, message, template_name, template_language, template_category, template_body_vars, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(client_id, step) DO UPDATE SET template_name=excluded.template_name, template_language=excluded.template_language, template_category=excluded.template_category, template_body_vars=excluded.template_body_vars, updated_at=excluded.updated_at`)
        .bind(cid, step, 'template', TEMPLATE_THRESHOLD[step], null, '', own?.template_name||'', own?.template_language||'en', t?.category||'MARKETING', params.length, now).run();
    } else {
      const cfg=s.cfg, seqs={...(cfg.stage_sequences||{})};
      if(!stage) await fv3SaveSettings(env, cid, {config:{reengage_template:own}});
      else {
        const seq={...(seqs[stage]||{})}, key=step===REENGAGE_STEP?'reengage':String(step);
        if(own) seq[key]=own; else delete seq[key];
        if(Object.keys(seq).length) seqs[stage]=seq; else delete seqs[stage];
        if(Object.keys(seqs).length>20 && !cfg.stage_sequences?.[stage]) return {error:'Up to 20 stages can have their own sequence.', status:400};
        await fv3SaveSettings(env, cid, {config:{stage_sequences:seqs}});
      }
    }
    return {...await listOut(), ok:true, config:(await fv3GetSettings(env, cid)).cfg};
  }
  return {error:'Not found', status:404};
}

// The quote PDF into the lead's chat (Chatwoot → WhatsApp), with a short caption.
async function sendQuoteToChat(c, lead, q, caption){
  if(!c.chatwoot_base || !c.chatwoot_account_id || !c.chatwoot_token) throw new Error('WhatsApp chat is not connected (Settings → Channels).');
  const convId=lead.ConversationID||lead.conv_id||lead.ConversationId||lead.chatwoot_conv_id;
  if(!convId) throw new Error('This lead has no chat conversation yet.');
  const fd=new FormData();
  fd.append('content', caption); fd.append('message_type', 'outgoing'); fd.append('private', 'false');
  fd.append('attachments[]', new Blob([q.bytes], {type:'application/pdf'}), q.name);
  const r=await fetch(`${c.chatwoot_base}/api/v1/accounts/${c.chatwoot_account_id}/conversations/${convId}/messages`, {method:'POST', headers:{api_access_token:c.chatwoot_token}, body:fd});
  if(!r.ok) throw new Error('Chat send failed: HTTP '+r.status);
}
