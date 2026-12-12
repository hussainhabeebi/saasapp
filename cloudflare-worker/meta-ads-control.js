// ── Insights → 🎯 Meta Ads (frontend/meta-ads-control.js) ──────────────────────────────────────────
// Running Meta ads from LeadVyne instead of only reading them. Builds on the Ads ROI module
// (meta-ads-report.js): same token (meta_capi_token, needs ads_management for writes), same action
// log (meta_ads_actions, every change undoable), same sales-based rules (its config.rules).
//
//   1. Controls  — live campaign → ad set → ad tree from Meta; pause / resume, exact daily budget,
//                  ± %, "scale a winner" (copy an ad set with its ads, new budget), bulk changes.
//                  Changes bigger than max_change_pct need an explicit confirm; the budget floor holds.
//   2. Rules     — the Ads ROI rules can apply themselves: once a day, at most N changes, a cooldown
//                  per target, and a review after D days that undoes a budget change whose metric got
//                  worse by W%. Evaluated here from synced spend + CRM leads matched by ad id / code /
//                  campaign (no time-window estimates — auto mode only acts on firm matches).
//   3. Schedule  — dayparting: a 7×24 grid in the ad account's timezone plus holidays. Off hours pause
//                  the chosen campaigns (click-to-WhatsApp, all, or picked ones); LeadVyne resumes only
//                  what it paused (meta_ads_holds).
//   4. Budget    — a monthly limit: month-to-date spend read live from Meta every hour, pacing
//                  (expected vs projected), a warning at X%, pause everything at the limit and resume on
//                  the 1st; pacing can cut budgets automatically when the month is running hot.
//   5. Audiences — custom segments from CRM leads (stage, score, labels, interest text, age, buyers),
//                  refreshed daily like the stock CRM audiences, include / exclude any audience on ad
//                  sets, and "always exclude customers" on every prospecting ad set.
//
// Cron: mcRunDue on the 15-minute tick, only accounts with something switched on (active=1).
// deps: the same object worker.js passes to meta-ads-report.js (META_ADS_REPORT_DEPS).

import {GRAPH, getState, ensureState, patchState, acctPath, graphGet, graphErr, graphWrite, writeErr, marConnected, marEnsureSchema, marSettings,
  marAdIndex, marMatchLead, marIsWon, marIsJunk, marIsQualified, marLeadArrivedMs, marDay, marAddDays, marMoney, marRecentLeads, marAllLeads,
  marHashContact, marReplaceAudience, marUndoAction, marHasPurchaseLabel, MAR_AUDIENCES} from './meta-ads-report.js';

const H=3600000, D=24*H;
const MC_PER_TICK=10;
const MC_TICK_GAP_MS=10*60000;
const ID_RE=/^\d{5,25}$/;
const DAY_RE=/^\d{4}-\d{2}-\d{2}$/;

export const MC_DEFAULTS={
  auto:{enabled:false, max_changes_per_day:3, cooldown_hours:72, review_days:3, auto_undo:true, worse_pct:20, run_hour:8},
  notify:{staff:[], emails:[]},
  schedule:{enabled:false, scope:'ctwa', campaign_ids:[], grid:Array(7).fill('1'.repeat(24)), holidays:[]},
  budget:{enabled:false, monthly_cap:0, warn_pct:80, pause_at_cap:true, resume_next_month:true, pacing:'suggest'},
  segments:[],
  auto_exclude:{enabled:false},
};

/* ── Settings ── */
const clampInt=(v, lo, hi, dflt)=>{ const n=Math.round(Number(v)); return Number.isFinite(n)?Math.max(lo, Math.min(hi, n)):dflt; };
const emails=(v)=>[...new Set((Array.isArray(v)?v:String(v||'').split(/[,\s]+/)).map(x=>String(x).trim().toLowerCase()).filter(x=>/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))].slice(0,20);
export function mcSegment(r, i=0){
  if(!r || typeof r!=='object') return null;
  const list=(v, n=20)=>[...new Set((Array.isArray(v)?v:String(v||'').split(',')).map(x=>String(x).trim()).filter(Boolean).map(x=>x.slice(0,60)))].slice(0,n);
  const name=String(r.name||'').replace(/[\r\n]+/g,' ').trim().slice(0,60);
  if(!name) return null;
  return {id:String(r.id||'s'+(i+1)).replace(/[^\w-]/g,'').slice(0,20)||'s'+(i+1), name, enabled:r.enabled!==false,
    stages:list(r.stages), scores:list(r.scores).filter(s=>['Hot','Warm','Cold'].includes(s)), tags:list(r.tags), text:String(r.text||'').trim().slice(0,80),
    days:[0,7,14,30,60,90,180,365].includes(Number(r.days))?Number(r.days):90,
    buyers:['only','exclude'].includes(r.buyers)?r.buyers:'any', lookalike:r.lookalike===true};
}
export function mcSettings(raw){
  let s=raw; if(typeof s==='string'){ try{ s=JSON.parse(s||'{}'); }catch(e){ s={}; } }
  s=s&&typeof s==='object'?s:{};
  const a=s.auto||{}, sc=s.schedule||{}, b=s.budget||{};
  const grid=Array.from({length:7}, (_, d)=>{ const g=String((Array.isArray(sc.grid)?sc.grid[d]:'')||''); return /^[01]{24}$/.test(g)?g:'1'.repeat(24); });
  return {
    auto:{enabled:a.enabled===true, max_changes_per_day:clampInt(a.max_changes_per_day, 1, 20, 3), cooldown_hours:clampInt(a.cooldown_hours, 12, 336, 72),
      review_days:clampInt(a.review_days, 1, 14, 3), auto_undo:a.auto_undo!==false, worse_pct:clampInt(a.worse_pct, 5, 100, 20), run_hour:clampInt(a.run_hour, 0, 23, 8)},
    notify:{staff:emails(s.notify?.staff).filter(x=>x), emails:emails(s.notify?.emails)},
    schedule:{enabled:sc.enabled===true, scope:['all','selected'].includes(sc.scope)?sc.scope:'ctwa',
      campaign_ids:[...new Set((Array.isArray(sc.campaign_ids)?sc.campaign_ids:[]).map(String).filter(x=>ID_RE.test(x)))].slice(0,200), grid,
      holidays:[...new Set((Array.isArray(sc.holidays)?sc.holidays:[]).map(String).filter(x=>DAY_RE.test(x)))].sort().slice(-100)},
    budget:{enabled:b.enabled===true, monthly_cap:Math.max(0, Math.min(1e10, Number(b.monthly_cap)||0)), warn_pct:clampInt(b.warn_pct, 10, 100, 80),
      pause_at_cap:b.pause_at_cap!==false, resume_next_month:b.resume_next_month!==false, pacing:['off','auto'].includes(b.pacing)?b.pacing:'suggest'},
    segments:(Array.isArray(s.segments)?s.segments:[]).map(mcSegment).filter(Boolean).filter((x,i,arr)=>arr.findIndex(y=>y.id===x.id)===i).slice(0,15),
    auto_exclude:{enabled:s.auto_exclude?.enabled===true},
  };
}
export function mcActive(cfg){
  return cfg.auto.enabled || cfg.schedule.enabled || (cfg.budget.enabled && cfg.budget.monthly_cap>0) || cfg.segments.some(x=>x.enabled) || cfg.auto_exclude.enabled;
}

/* ── Pure helpers (exported for tests) ── */
// Local clock of the ad account (tzMin east of UTC).
export function mcLocal(ms, tzMin=0){
  const d=new Date(ms+tzMin*60000);
  return {day:d.toISOString().slice(0,10), month:d.toISOString().slice(0,7), dow:d.getUTCDay(), hour:d.getUTCHours(), minute:d.getUTCMinutes(), date:d.getUTCDate(),
    daysInMonth:new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)).getUTCDate()};
}
// Should ads run at this moment? Holidays are off all day.
export function mcScheduleOn(sched, ms, tzMin=0){
  const t=mcLocal(ms, tzMin);
  if((sched.holidays||[]).includes(t.day)) return false;
  return String(sched.grid?.[t.dow]||'1'.repeat(24))[t.hour]!=='0';
}
// The next moment the schedule flips, within a week (null if it never does).
export function mcNextSwitch(sched, ms, tzMin=0){
  const now=mcScheduleOn(sched, ms, tzMin);
  const start=Math.floor((ms+tzMin*60000)/H)*H-tzMin*60000; // local hour boundaries (IST is :30 in UTC)
  for(let i=1;i<=24*8;i++){ const t=start+i*H; if(mcScheduleOn(sched, t, tzMin)!==now) return {at:new Date(t).toISOString(), on:!now}; }
  return null;
}
// Month pacing: spend so far against a straight line to the monthly limit.
export function mcPacing(cap, mtd, ms, tzMin=0){
  const t=mcLocal(ms, tzMin);
  const elapsed=Math.max(0.25, (t.date-1)+(t.hour+t.minute/60)/24);
  const expected=cap*elapsed/t.daysInMonth;
  const projected=mtd/elapsed*t.daysInMonth;
  const remainingDays=Math.max(0.25, t.daysInMonth-elapsed);
  const neededDaily=Math.max(0, cap-mtd)/remainingDays;
  const status=!cap?'none':mtd>=cap?'capped':projected>cap*1.1?'over':projected<cap*0.8?'under':'on';
  return {month:t.month, elapsed:Math.round(elapsed*100)/100, days:t.daysInMonth, expected, projected, neededDaily, status, pct:cap?mtd/cap*100:0};
}
// How much to cut every running daily budget so the month lands on the limit (5..maxPct, 0 = no cut).
export function mcPaceCutPct(neededDaily, currentDaily, maxPct){
  if(!(currentDaily>0) || neededDaily>=currentDaily) return 0;
  return Math.max(5, Math.min(maxPct, Math.round((1-neededDaily/currentDaily)*100)));
}

// Rows for a rule at one level from synced spend (meta_ads_daily per ad) and firmly matched CRM leads.
// ads: [{ad_id, adset_id, campaign_id, ad_name, adset_name, campaign_name, spend}] over the window.
export function mcRuleRows({ads, index, leads, from, to, level, tzMin=0}){
  const rows=new Map(), setInfo=new Map();
  for(const a of index.byAd.values()) if(a.adset_id && !setInfo.has(String(a.adset_id))) setInfo.set(String(a.adset_id), a);
  const key=a=>String((level==='campaign'?a.campaign_id:a.adset_id)||'');
  const row=(k, a)=>{ if(!rows.has(k)) rows.set(k, {key:k, name:(level==='campaign'?a?.campaign_name:a?.adset_name)||k, spend:0, leads:0, qualified:0, junk:0, won:0, revenue:0}); return rows.get(k); };
  for(const a of ads||[]){ const k=key(a); if(!k) continue; row(k, a).spend+=Number(a.spend)||0; }
  for(const l of leads||[]){
    const m=marMatchLead(l, index); if(!m) continue;
    const k=String((level==='campaign'?m.campaign_id:m.adset_id)||''); if(!k) continue;
    const day=marDay(marLeadArrivedMs(l), tzMin); if(!day || day<from || day>to) continue;
    const a=level==='campaign'?index.byCampaign.get(k):setInfo.get(k);
    const r=row(k, a);
    r.leads++; if(marIsQualified(l)) r.qualified++; if(marIsJunk(l)) r.junk++;
    if(marIsWon(l)){ r.won++; r.revenue+=Number(String(l.DealValue??'').replace(/[^0-9.]/g,''))||0; }
  }
  return [...rows.values()];
}
// Same definitions as frontend/ads-report.js adsRuleMetric — keep them in step.
export function mcRuleMetric(metric, r){
  const per=n=>n>0?r.spend/n:(r.spend>0?Infinity:null);
  if(metric==='cost_per_sale') return per(r.won);
  if(metric==='cost_per_qualified') return per(r.qualified);
  if(metric==='cost_per_lead') return per(r.leads);
  if(metric==='roas') return r.spend>0?r.revenue/r.spend:null;
  if(metric==='junk_pct') return r.leads>=5?r.junk/r.leads*100:null;
  if(metric==='no_sales_spend') return r.won<0.5?r.spend:null;
  return null;
}
export const mcHigherIsBetter=metric=>metric==='roas';
// Rule proposals: windows[days] = {rows:{campaign:[...], adset:[...]}}; meta = meta_ads_ads rows.
export function mcProposals(rules, windows, meta){
  const byAdset=new Map(), byCampaign=new Map();
  for(const m of meta||[]){ if(m.adset_id && !byAdset.has(String(m.adset_id))) byAdset.set(String(m.adset_id), m); if(m.campaign_id && !byCampaign.has(String(m.campaign_id))) byCampaign.set(String(m.campaign_id), m); }
  const out=[], seen=new Set();
  for(const rule of (rules||[]).filter(r=>r.enabled)){
    for(const r of windows[rule.days]?.rows?.[rule.level]||[]){
      if(r.spend<rule.min_spend) continue;
      const v=mcRuleMetric(rule.metric, r); if(v==null) continue;
      if(!(rule.op==='above'?v>rule.value:v<rule.value)) continue;
      const a=rule.level==='campaign'?byCampaign.get(r.key):byAdset.get(r.key);
      const st=rule.level==='campaign'?a?.campaign_status:a?.adset_status;
      if(!a || (st && st!=='ACTIVE')) continue;
      let target={type:rule.level, id:r.key, name:r.name, budget:Number(rule.level==='campaign'?a.campaign_budget:a.adset_budget)||0};
      if(rule.action!=='pause' && rule.level==='adset' && !(Number(a.adset_budget)>0) && Number(a.campaign_budget)>0)
        target={type:'campaign', id:String(a.campaign_id), name:(a.campaign_name||'Campaign')+' (campaign budget)', budget:Number(a.campaign_budget)};
      const k=target.type+'|'+target.id; if(seen.has(k)) continue; seen.add(k);
      out.push({rule, target, value:v, row:r});
    }
  }
  return out;
}
// Did the metric get worse by more than pct after the change? Unknown → false (keep the change).
export function mcWorse(metric, baseline, after, pct){
  if(after==null || baseline==null || !Number.isFinite(baseline)) return false;
  if(mcHigherIsBetter(metric)) return after<baseline*(1-pct/100);
  if(after===Infinity) return true;
  return after>baseline*(1+pct/100);
}
// Who is in a custom segment. Junk and opted-out leads are never in one.
export function mcSegmentMembers(leads, seg, labels, nowMs=Date.now()){
  const stages=new Set(seg.stages.map(s=>s.toLowerCase())), scores=new Set(seg.scores), tags=seg.tags.map(t=>t.toLowerCase());
  const text=seg.text.toLowerCase();
  const out=[];
  for(const l of leads||[]){
    if(!String(l.Phone||'').replace(/\D/g,'') && !String(l.Email||'').includes('@')) continue;
    if(marIsJunk(l) || String(l.OptOut||'')==='Yes') continue;
    const won=marIsWon(l)||marHasPurchaseLabel(l.Tags, labels);
    if(seg.buyers==='only' && !won) continue;
    if(seg.buyers==='exclude' && won) continue;
    if(stages.size && !stages.has(String(l.Stage||'').toLowerCase())) continue;
    if(scores.size && !scores.has(String(l.Score||''))) continue;
    if(tags.length){ const have=String(l.Tags||'').toLowerCase().split(',').map(x=>x.trim()); if(!tags.some(t=>have.includes(t))) continue; }
    if(text && ![l.Destination, l.InterestedProduct, l.ServiceCategory, l.ProductCategory, l.Notes].some(v=>String(v||'').toLowerCase().includes(text))) continue;
    if(seg.days){ const at=marLeadArrivedMs(l); if(!Number.isFinite(at) || at<nowMs-seg.days*D) continue; }
    out.push(l);
  }
  return out;
}
// A click-to-message campaign: one of its ad sets sends people to WhatsApp / Messenger / IG Direct.
export function mcIsChatAdset(as){ return /WHATSAPP|MESSENGER|MESSAGING|INSTAGRAM_DIRECT/i.test(String(as?.destination_type||'')) || /CONVERSATIONS/i.test(String(as?.optimization_goal||'')); }

/* ── Storage ── */
let _mcSchemaOk=false;
export async function mcEnsureSchema(env){
  if(_mcSchemaOk) return true;
  if(!await marEnsureSchema(env)) return false;
  try{
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS meta_ads_control (client_id INTEGER PRIMARY KEY, config_json TEXT NOT NULL DEFAULT '{}', state_json TEXT NOT NULL DEFAULT '{}', active INTEGER NOT NULL DEFAULT 0, last_tick_at TEXT, updated_at TEXT)`),
      env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_meta_ads_control_active ON meta_ads_control(active, last_tick_at)`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS meta_ads_holds (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, kind TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, target_name TEXT, action_id INTEGER, held_at TEXT NOT NULL, released_at TEXT, note TEXT)`),
      env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_meta_ads_holds_client ON meta_ads_holds(client_id, kind, released_at)`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS meta_ads_reviews (action_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, target_name TEXT, metric TEXT NOT NULL, op TEXT, baseline REAL, after_value REAL, days INTEGER NOT NULL DEFAULT 7, review_at TEXT NOT NULL, done_at TEXT, outcome TEXT)`),
      env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_meta_ads_reviews_due ON meta_ads_reviews(client_id, done_at, review_at)`),
    ]);
    _mcSchemaOk=true;
  }catch(e){ console.error('[ads-control] schema', e.message); }
  return _mcSchemaOk;
}
async function mcRow(env, cid){
  await env.DB.prepare(`INSERT OR IGNORE INTO meta_ads_control (client_id, updated_at) VALUES (?, ?)`).bind(Number(cid), new Date().toISOString()).run();
  const r=await env.DB.prepare(`SELECT * FROM meta_ads_control WHERE client_id=?`).bind(Number(cid)).first();
  let state={}; try{ state=JSON.parse(r?.state_json||'{}')||{}; }catch(e){}
  return {cfg:mcSettings(r?.config_json), state, row:r};
}
async function mcSaveState(env, cid, state){
  await env.DB.prepare(`UPDATE meta_ads_control SET state_json=?, updated_at=? WHERE client_id=?`).bind(JSON.stringify(state), new Date().toISOString(), Number(cid)).run();
}

/* ── Meta reads ── */
async function mcPages(url, what, max=10){
  const out=[];
  for(let i=0; url && i<max; i++){
    const r=await graphGet(url);
    if(!r.ok) throw graphErr(r, what);
    out.push(...(r.data?.data||[]));
    url=r.data?.paging?.next||'';
  }
  return out;
}
const minor=v=>Number(v)>0?Number(v)/100:0;
// Campaigns, ad sets and ads as they are in Meta right now (archived / deleted left out).
export async function mcTree(c, {withAds=true, withTargeting=false}={}){
  const t=encodeURIComponent(c.meta_capi_token);
  const filt=encodeURIComponent(JSON.stringify([{field:'effective_status', operator:'NOT_IN', value:['ARCHIVED','DELETED']}]));
  const base=`${GRAPH}/${acctPath(c)}`;
  const [camps, sets, ads]=await Promise.all([
    mcPages(`${base}/campaigns?limit=200&filtering=${filt}&fields=id,name,status,effective_status,objective,daily_budget,lifetime_budget,bid_strategy,start_time,stop_time&access_token=${t}`, 'Meta rejected the campaign list'),
    mcPages(`${base}/adsets?limit=200&filtering=${filt}&fields=id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,optimization_goal,destination_type${withTargeting?',targeting':''}&access_token=${t}`, 'Meta rejected the ad set list'),
    withAds?mcPages(`${base}/ads?limit=300&filtering=${filt}&fields=id,name,adset_id,campaign_id,status,effective_status&access_token=${t}`, 'Meta rejected the ad list', 15):Promise.resolve([]),
  ]);
  const adsBySet=new Map();
  for(const a of ads){ const k=String(a.adset_id||''); if(!adsBySet.has(k)) adsBySet.set(k, []); adsBySet.get(k).push({id:String(a.id), name:a.name||'', status:a.status||'', effective_status:a.effective_status||''}); }
  const setsByCamp=new Map();
  for(const s of sets){
    const k=String(s.campaign_id||''); if(!setsByCamp.has(k)) setsByCamp.set(k, []);
    const tg=s.targeting||{};
    setsByCamp.get(k).push({id:String(s.id), name:s.name||'', campaign_id:k, status:s.status||'', effective_status:s.effective_status||'',
      daily_budget:minor(s.daily_budget), lifetime_budget:minor(s.lifetime_budget), optimization_goal:s.optimization_goal||'', destination_type:s.destination_type||'',
      chat:mcIsChatAdset(s), ...(withTargeting?{custom_audiences:(tg.custom_audiences||[]).map(x=>({id:String(x.id), name:x.name||''})), excluded_custom_audiences:(tg.excluded_custom_audiences||[]).map(x=>({id:String(x.id), name:x.name||''}))}:{}),
      ads:adsBySet.get(String(s.id))||[]});
  }
  return camps.map(cp=>{ const as=setsByCamp.get(String(cp.id))||[];
    return {id:String(cp.id), name:cp.name||'', status:cp.status||'', effective_status:cp.effective_status||'', objective:cp.objective||'', bid_strategy:cp.bid_strategy||'',
      daily_budget:minor(cp.daily_budget), lifetime_budget:minor(cp.lifetime_budget), start_time:cp.start_time||'', stop_time:cp.stop_time||'', chat:as.some(x=>x.chat), adsets:as}; });
}

/* ── Writes (logged in meta_ads_actions; Undo via marUndoAction) ── */
export const MC_ACTIONS=['pause','resume','set_budget','budget_up','budget_down','duplicate'];
async function logAction(env, cid, {actor, type, id, name, action, before, after, reason, ok, error}){
  const ins=await env.DB.prepare(`INSERT INTO meta_ads_actions (client_id, at, actor, target_type, target_id, target_name, action, before_json, after_json, reason, status, error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(Number(cid), new Date().toISOString(), actor||null, type, String(id), String(name||'').slice(0,300), action, JSON.stringify(before||{}), JSON.stringify(after||{}),
      String(reason||'').slice(0,500), ok?'ok':'error', ok?null:String(error||'').slice(0,300)).run();
  return ins.meta?.last_row_id;
}
const fail=(msg, status=409, extra={})=>Object.assign(new Error(msg), {status, ...extra});
// body: {target_type, target_id, action, value (exact daily budget, major units), pct, status_option, reason, confirm}
// rcfg: Ads ROI settings (max_change_pct, min_daily_budget).
export async function mcApply(env, c, actor, body, rcfg){
  const cid=Number(c.Id);
  const type=['campaign','adset','ad'].includes(body.target_type)?body.target_type:'';
  const id=String(body.target_id||''), action=String(body.action||'');
  if(!type || !ID_RE.test(id) || !MC_ACTIONS.includes(action)) throw fail('Unknown change', 400);
  const budgetAction=['set_budget','budget_up','budget_down'].includes(action);
  if(type==='ad' && (budgetAction||action==='duplicate')) throw fail('Ads have no budget of their own — change the ad set or campaign.', 400);
  if(action==='duplicate' && type!=='adset') throw fail('Only an ad set can be copied here.', 400);
  const fields=type==='ad'?'name,status,effective_status':'name,status,effective_status,daily_budget,lifetime_budget';
  const cur=await graphGet(`${GRAPH}/${id}?fields=${fields}&access_token=${encodeURIComponent(c.meta_capi_token)}`);
  if(!cur.ok) throw graphErr(cur, 'Meta could not find that '+(type==='adset'?'ad set':type));
  const name=String(cur.data.name||'');
  const before={status:cur.data.status||'', daily_budget:Number(cur.data.daily_budget)||0};
  let update, after;
  if(action==='pause'){
    if(before.status==='PAUSED') throw fail('It is already paused.');
    update={status:'PAUSED'}; after={...before, status:'PAUSED'};
  }else if(action==='resume'){
    if(before.status==='ACTIVE') throw fail('It is already on.');
    update={status:'ACTIVE'}; after={...before, status:'ACTIVE'};
  }else if(budgetAction){
    if(!before.daily_budget){
      if(Number(cur.data.lifetime_budget)>0) throw fail('This one has a lifetime budget — change it in Ads Manager.');
      throw fail(type==='adset'?'This ad set has no daily budget of its own — its campaign holds the budget (Advantage campaign budget).':'This campaign has no daily budget — the budget is on its ad sets.');
    }
    const maxPct=Number(rcfg?.max_change_pct)||30;
    const floor=Math.round((Number(rcfg?.min_daily_budget)||0)*100);
    let next;
    if(action==='set_budget'){
      next=Math.round((Number(body.value)||0)*100);
      if(!(next>0)) throw fail('Enter the new daily budget.', 400);
    }else{
      const pct=Math.max(1, Math.min(maxPct, Number(body.pct)||0));
      next=Math.round(before.daily_budget*(action==='budget_up'?1+pct/100:1-pct/100));
    }
    if(next<before.daily_budget && floor && next<floor) next=Math.min(before.daily_budget, floor);
    if(next===before.daily_budget) throw fail(floor && next===floor?'The budget is already at the floor you set.':'That is the budget it already has.');
    const changePct=Math.abs(next-before.daily_budget)/before.daily_budget*100;
    if(action==='set_budget' && changePct>maxPct+0.5 && body.confirm!==true)
      throw fail(`That moves the budget ${Math.round(changePct)}% — more than your ${maxPct}% safety limit. Big jumps restart Meta's learning phase. Confirm to go ahead.`, 409, {code:'confirm', change_pct:Math.round(changePct)});
    update={daily_budget:next}; after={...before, daily_budget:next};
  }else{ // duplicate
    const status=body.status_option==='ACTIVE'?'ACTIVE':'PAUSED';
    const res=await graphWrite(c, `${id}/copies`, {deep_copy:'true', status_option:status, rename_options:JSON.stringify({rename_strategy:'DEEP_RENAME', rename_suffix:' — copy'})}, {form:true});
    const copyId=String(res.data?.copied_adset_id||res.data?.ad_object_ids?.[0]?.copied_id||'');
    if(!res.ok || !copyId){
      await logAction(env, cid, {actor, type, id, name, action, before, after:{}, reason:body.reason, ok:false, error:res.data?.error?.message||'no copy id'});
      const m=String(res.data?.error?.error_user_msg||res.data?.error?.message||'');
      if(/async|too many|limit/i.test(m)) throw fail(`Meta can only copy small ad sets directly (${m}). Copy it in Ads Manager instead.`, 502);
      throw writeErr(res, 'Meta refused the copy');
    }
    let budget=0, note='';
    const want=Math.round((Number(body.value)||0)*100);
    if(want>0 && before.daily_budget){
      const b=await graphWrite(c, copyId, {daily_budget:want});
      if(b.ok) budget=want; else note='Copied, but the new budget was refused: '+(b.data?.error?.message||'HTTP '+b.status);
    }
    after={copy_id:copyId, status, daily_budget:budget||before.daily_budget};
    const actionId=await logAction(env, cid, {actor, type, id, name, action, before, after, reason:body.reason||'Scale a winner', ok:true});
    return {id:actionId, name, before, after, note};
  }
  const res=await graphWrite(c, id, update);
  const actionId=await logAction(env, cid, {actor, type, id, name, action, before, after, reason:body.reason, ok:res.ok, error:res.data?.error?.message||'HTTP '+res.status});
  if(!res.ok) throw writeErr(res, 'Meta refused the change');
  return {id:actionId, name, before, after};
}

/* ── Notifications (staff WhatsApp from User Management, plus email) ── */
async function mcNotify(env, deps, c, cfg, subject, text){
  const out=[];
  const phones=deps.parseTeamWhatsapp?.(c)||{};
  const creds=deps.metaCreds?.(c);
  for(const em of cfg.notify.staff){
    const to=phones[em]; if(!to || !creds?.wa_token) continue;
    try{
      const r=await fetch(`https://graph.facebook.com/v18.0/${creds.wa_phone_id}/messages`, {method:'POST', headers:{Authorization:`Bearer ${creds.wa_token}`, 'Content-Type':'application/json'},
        body:JSON.stringify({messaging_product:'whatsapp', to, type:'text', text:{body:`${subject}\n${text}`.slice(0,4000)}})});
      out.push({to:em, ok:r.ok});
    }catch(e){ out.push({to:em, ok:false}); }
  }
  for(const em of cfg.notify.emails){
    try{ await deps.sendEmail?.(env, em, subject, `<div style="font-family:sans-serif;white-space:pre-wrap">${String(text).replace(/[<>&]/g, ch=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[ch]))}</div>`); out.push({to:em, ok:true}); }
    catch(e){ out.push({to:em, ok:false}); }
  }
  try{
    await env.DB.prepare(`INSERT INTO meta_ads_report_sends (client_id, kind, day, recipient, status, detail, created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(Number(c.Id), 'control', new Date().toISOString().slice(0,10), out.map(x=>x.to).join(', ')||null, out.some(x=>x.ok)||!out.length?'sent':'failed', String(subject+' — '+text).slice(0,300), new Date().toISOString()).run();
  }catch(e){}
  return out;
}

/* ── Holds: pauses LeadVyne makes for a reason (schedule, budget cap) and takes back itself ── */
async function mcHold(env, c, kind, targets, reason, rcfg){
  const cid=Number(c.Id), now=new Date().toISOString();
  const done=[];
  for(const t of targets){
    try{
      const r=await mcApply(env, c, kind, {target_type:t.type, target_id:t.id, action:'pause', reason}, rcfg);
      await env.DB.prepare(`INSERT INTO meta_ads_holds (client_id, kind, target_type, target_id, target_name, action_id, held_at) VALUES (?,?,?,?,?,?,?)`).bind(cid, kind, t.type, t.id, r.name||t.name||'', r.id||null, now).run();
      done.push(t.id);
    }catch(e){ if(e.status!==409) throw e; }
  }
  return done;
}
async function mcRelease(env, c, kind, reason){
  const cid=Number(c.Id), now=new Date().toISOString();
  const {results}=await env.DB.prepare(`SELECT * FROM meta_ads_holds WHERE client_id=? AND kind=? AND released_at IS NULL`).bind(cid, kind).all();
  const {results:other}=await env.DB.prepare(`SELECT target_id FROM meta_ads_holds WHERE client_id=? AND kind<>? AND released_at IS NULL`).bind(cid, kind).all();
  const stillHeld=new Set((other||[]).map(r=>String(r.target_id)));
  let resumed=0;
  for(const h of results||[]){
    let note='';
    if(stillHeld.has(String(h.target_id))) note='kept paused (another hold)';
    else{
      try{
        // Only what is still paused — if someone switched it back on (or off for good, archived), leave it.
        await mcApply(env, c, kind, {target_type:h.target_type, target_id:h.target_id, action:'resume', reason}, {});
        resumed++;
      }catch(e){ note=e.status===409?'already on':String(e.message).slice(0,200); }
    }
    await env.DB.prepare(`UPDATE meta_ads_holds SET released_at=?, note=? WHERE id=?`).bind(now, note||null, h.id).run();
  }
  return resumed;
}

/* ── 3. Schedule ── */
export function mcScheduleTargets(tree, sched){
  return tree.filter(cp=>cp.status==='ACTIVE' && (sched.scope==='all' || (sched.scope==='selected'?sched.campaign_ids.includes(cp.id):cp.chat)))
    .map(cp=>({type:'campaign', id:cp.id, name:cp.name}));
}
export async function mcRunSchedule(env, deps, c, ctx, nowMs=Date.now()){
  const {cfg, state, tzMin, rcfg}=ctx;
  const on=!cfg.schedule.enabled || mcScheduleOn(cfg.schedule, nowMs, tzMin);
  if(!on && state.sched!=='off'){
    const tree=await mcTree(c, {withAds:false});
    const held=await mcHold(env, c, 'schedule', mcScheduleTargets(tree, cfg.schedule), 'Schedule: off hours', rcfg);
    state.sched='off'; state.sched_at=new Date(nowMs).toISOString(); state.sched_count=held.length;
    return {changed:true, paused:held.length};
  }
  if(on && state.sched==='off'){
    const n=await mcRelease(env, c, 'schedule', 'Schedule: back on');
    state.sched='on'; state.sched_at=new Date(nowMs).toISOString(); state.sched_count=n;
    return {changed:true, resumed:n};
  }
  return {changed:false};
}

/* ── 4. Monthly budget ── */
async function mcMonthSpend(c){
  const r=await graphGet(`${GRAPH}/${acctPath(c)}/insights?fields=spend,account_currency&date_preset=this_month&access_token=${encodeURIComponent(c.meta_capi_token)}`);
  if(!r.ok) throw graphErr(r, 'Meta rejected the month\'s spend');
  const row=r.data?.data?.[0]||{};
  return {spend:Number(row.spend)||0, currency:row.account_currency||''};
}
// Running daily budgets: the campaign's when it holds one, else each running ad set's.
export function mcRunningBudgets(tree){
  const out=[];
  for(const cp of tree){
    if(cp.status!=='ACTIVE') continue;
    if(cp.daily_budget>0){ out.push({type:'campaign', id:cp.id, name:cp.name, budget:cp.daily_budget}); continue; }
    for(const s of cp.adsets) if(s.status==='ACTIVE' && s.daily_budget>0) out.push({type:'adset', id:s.id, name:s.name, budget:s.daily_budget});
  }
  return out;
}
export async function mcRunBudget(env, deps, c, ctx, nowMs=Date.now(), {force=false}={}){
  const {cfg, state, tzMin, rcfg, currency}=ctx;
  const b=cfg.budget;
  const t=mcLocal(nowMs, tzMin);
  const out={};
  if(force || !state.mtd || state.mtd.month!==t.month || nowMs-Date.parse(state.mtd.at||0)>55*60000){
    const m=await mcMonthSpend(c);
    state.mtd={month:t.month, spend:m.spend, at:new Date(nowMs).toISOString()};
    out.read=true;
  }
  // A new month: take back last month's cap pause.
  if(state.cap_month && state.cap_month!==t.month){
    if(b.resume_next_month) out.resumed=await mcRelease(env, c, 'budget-cap', 'Monthly limit: new month');
    state.cap_month='';
  }
  if(!b.enabled || !(b.monthly_cap>0)) return out;
  const spend=state.mtd.spend, cap=b.monthly_cap, money=n=>marMoney(n, currency);
  const pace=mcPacing(cap, spend, nowMs, tzMin);
  if(spend>=cap*b.warn_pct/100 && spend<cap && state.warn_month!==t.month){
    state.warn_month=t.month;
    await mcNotify(env, deps, c, cfg, `Meta Ads: ${Math.round(pace.pct)}% of this month's limit spent`, `${money(spend)} of ${money(cap)} by day ${t.date}. On this pace the month ends at ${money(pace.projected)}.`);
    out.warned=true;
  }
  if(spend>=cap && b.pause_at_cap && state.cap_month!==t.month){
    const tree=await mcTree(c, {withAds:false});
    const held=await mcHold(env, c, 'budget-cap', tree.filter(cp=>cp.status==='ACTIVE').map(cp=>({type:'campaign', id:cp.id, name:cp.name})), `Monthly limit ${money(cap)} reached`, rcfg);
    // Campaigns the schedule already paused stay paused until the new month too.
    const {results:sched}=await env.DB.prepare(`SELECT DISTINCT target_type, target_id, target_name FROM meta_ads_holds WHERE client_id=? AND kind<>'budget-cap' AND released_at IS NULL`).bind(Number(c.Id)).all();
    for(const h of sched||[]) await env.DB.prepare(`INSERT INTO meta_ads_holds (client_id, kind, target_type, target_id, target_name, held_at, note) VALUES (?,?,?,?,?,?,?)`)
      .bind(Number(c.Id), 'budget-cap', h.target_type, h.target_id, h.target_name, new Date(nowMs).toISOString(), 'already paused by schedule').run();
    state.cap_month=t.month;
    await mcNotify(env, deps, c, cfg, 'Meta Ads paused: monthly limit reached', `${money(spend)} spent of ${money(cap)}. ${held.length} campaign${held.length===1?'':'s'} paused${b.resume_next_month?' until the 1st':''}.`);
    out.capped=held.length;
    return out;
  }
  if(b.pacing==='auto' && pace.status==='over' && t.date>=3 && state.pace_day!==t.day){
    state.pace_day=t.day;
    const tree=await mcTree(c, {withAds:false});
    const running=mcRunningBudgets(tree);
    const pct=mcPaceCutPct(pace.neededDaily, running.reduce((s,r)=>s+r.budget, 0), Number(rcfg.max_change_pct)||30);
    if(pct){
      let n=0;
      for(const r of running){ try{ await mcApply(env, c, 'budget-pacing', {target_type:r.type, target_id:r.id, action:'budget_down', pct, reason:`Pacing: month heading to ${money(pace.projected)} vs limit ${money(cap)}`}, rcfg); n++; }catch(e){} }
      await mcNotify(env, deps, c, cfg, `Meta Ads: budgets cut ${pct}% to stay within the monthly limit`, `Spent ${money(spend)} of ${money(cap)}; on pace for ${money(pace.projected)}. ${n} budget${n===1?'':'s'} cut — undo in LeadVyne → Insights → Meta Ads.`);
      out.paced={pct, n};
    }
  }
  return out;
}

/* ── 2. Rules that apply themselves ── */
async function mcRuleWindows(env, deps, c, rules, tzMin, nowMs){
  const cid=Number(c.Id);
  const today=marDay(nowMs, tzMin);
  const daysList=[...new Set(rules.filter(r=>r.enabled).map(r=>r.days))];
  if(!daysList.length) return {windows:{}, meta:[]};
  const maxDays=Math.max(...daysList);
  const {results:meta}=await env.DB.prepare(`SELECT ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name, status, adset_status, campaign_status, adset_budget, campaign_budget FROM meta_ads_ads WHERE client_id=?`).bind(cid).all();
  const index=marAdIndex(meta||[]);
  const leads=await marRecentLeads(env, deps, cid, Date.parse(marAddDays(today, -maxDays)+'T00:00:00Z'));
  const windows={};
  for(const n of daysList){
    const from=marAddDays(today, -(n-1));
    const {results:ads}=await env.DB.prepare(`SELECT ad_id, MAX(adset_id) adset_id, MAX(campaign_id) campaign_id, MAX(adset_name) adset_name, MAX(campaign_name) campaign_name, SUM(spend) spend FROM meta_ads_daily WHERE client_id=? AND day>=? AND day<=? GROUP BY ad_id`).bind(cid, from, today).all();
    windows[n]={from, to:today, rows:{campaign:mcRuleRows({ads, index, leads, from, to:today, level:'campaign', tzMin}), adset:mcRuleRows({ads, index, leads, from, to:today, level:'adset', tzMin})}};
  }
  return {windows, meta:meta||[], leads, index};
}
export async function mcRunAuto(env, deps, c, ctx, nowMs=Date.now(), {force=false}={}){
  const {cfg, state, tzMin, rcfg, currency}=ctx;
  const t=mcLocal(nowMs, tzMin);
  if(!cfg.auto.enabled && !force) return {skipped:'off'};
  if(!force && (state.auto_day===t.day || t.hour<cfg.auto.run_hour)) return {skipped:'not due'};
  state.auto_day=t.day;
  const cid=Number(c.Id);
  const {windows, meta}=await mcRuleWindows(env, deps, c, rcfg.rules||[], tzMin, nowMs);
  const proposals=mcProposals(rcfg.rules||[], windows, meta);
  const dayStart=new Date(nowMs-((t.hour*60+t.minute)*60000)).toISOString();
  const done=Number((await env.DB.prepare(`SELECT COUNT(*) n FROM meta_ads_actions WHERE client_id=? AND actor='auto-rule' AND status IN ('ok','undone') AND at>=?`).bind(cid, dayStart).first())?.n)||0;
  let room=cfg.auto.max_changes_per_day-done;
  const {results:recent}=await env.DB.prepare(`SELECT DISTINCT target_id FROM meta_ads_actions WHERE client_id=? AND status IN ('ok','undone') AND action<>'undo' AND at>=?`).bind(cid, new Date(nowMs-cfg.auto.cooldown_hours*H).toISOString()).all();
  const cooling=new Set((recent||[]).map(r=>String(r.target_id)));
  const applied=[], skipped=[];
  for(const p of proposals){
    if(room<=0){ skipped.push({target:p.target.name, why:'daily limit'}); continue; }
    if(cooling.has(p.target.id)){ skipped.push({target:p.target.name, why:'cooldown'}); continue; }
    const fmt=v=>v===Infinity?'no sale yet':p.rule.metric==='roas'?v.toFixed(1)+'×':p.rule.metric==='junk_pct'?Math.round(v)+'%':marMoney(v, currency);
    const reason=`Auto rule ${p.rule.id}: ${p.rule.metric.replace(/_/g,' ')} ${fmt(p.value)} ${p.rule.op} ${fmt(p.rule.value)} (${p.rule.days} days)`;
    try{
      const r=await mcApply(env, c, 'auto-rule', {target_type:p.target.type, target_id:p.target.id, action:p.rule.action, pct:p.rule.pct, reason}, rcfg);
      applied.push({name:r.name||p.target.name, action:p.rule.action, reason, before:r.before, after:r.after});
      cooling.add(p.target.id); room--;
      if(p.rule.action!=='pause')
        await env.DB.prepare(`INSERT OR REPLACE INTO meta_ads_reviews (action_id, client_id, target_type, target_id, target_name, metric, op, baseline, days, review_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .bind(r.id, cid, p.target.type, p.target.id, r.name||p.target.name, p.rule.metric, p.rule.op, Number.isFinite(p.value)?p.value:null, p.rule.days, new Date(nowMs+cfg.auto.review_days*D).toISOString()).run();
    }catch(e){ skipped.push({target:p.target.name, why:e.message}); }
  }
  if(applied.length) await mcNotify(env, deps, c, cfg, `Meta Ads: ${applied.length} automatic change${applied.length===1?'':'s'}`,
    applied.map(a=>`• ${a.name}: ${a.action==='pause'?'paused':`budget ${marMoney(a.before.daily_budget/100, currency)} → ${marMoney(a.after.daily_budget/100, currency)}`} — ${a.reason}`).join('\n')+'\nUndo any of them in LeadVyne → Insights → Meta Ads.');
  state.auto_last={at:new Date(nowMs).toISOString(), proposals:proposals.length, applied:applied.length, skipped:skipped.slice(0,10)};
  return {proposals:proposals.length, applied, skipped};
}
// After review_days: compare the rule's metric since the change with what triggered it.
export async function mcRunReviews(env, deps, c, ctx, nowMs=Date.now()){
  const {cfg, tzMin, rcfg}=ctx;
  const cid=Number(c.Id);
  const {results:due}=await env.DB.prepare(`SELECT r.*, a.status astatus, a.at aat FROM meta_ads_reviews r LEFT JOIN meta_ads_actions a ON a.id=r.action_id WHERE r.client_id=? AND r.done_at IS NULL AND r.review_at<=? LIMIT 10`).bind(cid, new Date(nowMs).toISOString()).all();
  const out=[];
  for(const r of due||[]){
    const now=new Date(nowMs).toISOString();
    if(r.astatus!=='ok'){ await env.DB.prepare(`UPDATE meta_ads_reviews SET done_at=?, outcome=? WHERE action_id=?`).bind(now, 'already undone', r.action_id).run(); continue; }
    const today=marDay(nowMs, tzMin), from=marDay(Date.parse(r.aat), tzMin);
    const {results:meta}=await env.DB.prepare(`SELECT ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name FROM meta_ads_ads WHERE client_id=?`).bind(cid).all();
    const index=marAdIndex(meta||[]);
    const {results:ads}=await env.DB.prepare(`SELECT ad_id, MAX(adset_id) adset_id, MAX(campaign_id) campaign_id, SUM(spend) spend FROM meta_ads_daily WHERE client_id=? AND day>=? AND day<=? GROUP BY ad_id`).bind(cid, from, today).all();
    const leads=await marRecentLeads(env, deps, cid, Date.parse(from+'T00:00:00Z')-D);
    const level=r.target_type==='campaign'?'campaign':'adset';
    const row=mcRuleRows({ads, index, leads, from, to:today, level, tzMin}).find(x=>x.key===String(r.target_id));
    const after=row?mcRuleMetric(r.metric, row):null;
    let outcome='kept';
    if(cfg.auto.auto_undo && mcWorse(r.metric, r.baseline, after, cfg.auto.worse_pct)){
      try{ await marUndoAction(env, c, 'auto-undo', r.action_id); outcome='undone — got worse'; }
      catch(e){ outcome='undo failed: '+String(e.message).slice(0,150); }
    }else if(after==null) outcome='kept — not enough data';
    await env.DB.prepare(`UPDATE meta_ads_reviews SET done_at=?, outcome=?, after_value=? WHERE action_id=?`).bind(now, outcome, Number.isFinite(after)?after:null, r.action_id).run();
    out.push({name:r.target_name, outcome});
  }
  const undone=out.filter(x=>x.outcome.startsWith('undone'));
  if(undone.length) await mcNotify(env, deps, c, cfg, `Meta Ads: ${undone.length} automatic change${undone.length===1?'':'s'} reversed`, undone.map(x=>`• ${x.name}: results got worse after the change, so it was undone.`).join('\n'));
  return out;
}

/* ── 5. Audiences ── */
const SEG_FIELDS='Id,Email,Phone,Stage,Score,Tags,DealValue,HandoverOutcome,OptOut,ClosedAt,CreatedAt,Date,Destination,InterestedProduct,ServiceCategory,ProductCategory';
export async function mcRefreshSegments(env, deps, c, cfg, rcfg, {only}={}){
  const cid=Number(c.Id);
  const segs=cfg.segments.filter(s=>s.enabled && (!only || s.id===only));
  if(!segs.length) return [];
  const leads=await marAllLeads(env, deps, cid, SEG_FIELDS);
  const {results}=await env.DB.prepare(`SELECT * FROM meta_ads_audiences WHERE client_id=? AND key LIKE 'seg:%'`).bind(cid).all();
  const have=new Map((results||[]).map(r=>[r.key, r]));
  const out=[];
  for(const seg of segs){
    const key='seg:'+seg.id, row=have.get(key)||{}, now=new Date().toISOString();
    try{
      const rows=[];
      for(const l of mcSegmentMembers(leads, seg, rcfg.purchase_labels)){ const h=await marHashContact(l); if(h.em||h.ph) rows.push([h.em, h.ph]); }
      let audienceId=row.audience_id||'';
      if(!audienceId){
        const res=await graphWrite(c, `${acctPath(c)}/customaudiences`, {name:'LeadVyne — '+seg.name, description:'Custom segment from LeadVyne leads. Auto-managed by LeadVyne — do not edit.', subtype:'CUSTOM', customer_file_source:'USER_PROVIDED_ONLY'});
        if(!res.ok || !res.data?.id) throw writeErr(res, 'Meta refused to create the audience');
        audienceId=String(res.data.id);
      }
      if(rows.length) await marReplaceAudience(c, audienceId, rows, ['EMAIL','PHONE']);
      let lookalikeId=row.lookalike_id||'', note='';
      if(seg.lookalike && !lookalikeId){
        if(rows.length>=100){
          const res=await graphWrite(c, `${acctPath(c)}/customaudiences`, {name:`LeadVyne — ${seg.name} — Lookalike ${rcfg.audience_ratio}% ${rcfg.audience_country}`, subtype:'LOOKALIKE',
            origin_audience_id:audienceId, lookalike_spec:JSON.stringify({ratio:rcfg.audience_ratio/100, country:rcfg.audience_country})});
          if(res.ok && res.data?.id) lookalikeId=String(res.data.id); else note='Lookalike: '+(res.data?.error?.message||'refused');
        }else note=`Lookalike waits for 100 people (has ${rows.length})`;
      }
      await env.DB.prepare(`INSERT OR REPLACE INTO meta_ads_audiences (client_id, key, audience_id, lookalike_id, size, last_run_at, last_error) VALUES (?,?,?,?,?,?,?)`).bind(cid, key, audienceId, lookalikeId||null, rows.length, now, note||null).run();
      out.push({id:seg.id, ok:true, audience_id:audienceId, size:rows.length, note});
    }catch(e){
      await env.DB.prepare(`INSERT OR REPLACE INTO meta_ads_audiences (client_id, key, audience_id, lookalike_id, size, last_run_at, last_error) VALUES (?,?,?,?,?,?,?)`).bind(cid, key, row.audience_id||null, row.lookalike_id||null, Number(row.size)||0, now, String(e.message).slice(0,300)).run();
      out.push({id:seg.id, ok:false, error:e.message});
      if(/ads_management|terms/i.test(e.message)) break;
    }
  }
  return out;
}
// Include / exclude / remove one audience on ad sets (targeting rewritten; before kept for Undo).
export function mcTargetingWith(targeting, audience, mode){
  const tg=JSON.parse(JSON.stringify(targeting||{}));
  const strip=list=>(list||[]).filter(x=>String(x.id)!==String(audience.id));
  tg.custom_audiences=strip(tg.custom_audiences); tg.excluded_custom_audiences=strip(tg.excluded_custom_audiences);
  if(mode==='include') tg.custom_audiences.push({id:String(audience.id), name:audience.name||''});
  if(mode==='exclude') tg.excluded_custom_audiences.push({id:String(audience.id), name:audience.name||''});
  if(!tg.custom_audiences.length) delete tg.custom_audiences;
  if(!tg.excluded_custom_audiences.length) delete tg.excluded_custom_audiences;
  return tg;
}
export async function mcAttach(env, c, actor, {audience_id, audience_name, adset_ids, mode}){
  if(!ID_RE.test(String(audience_id||'')) || !['include','exclude','remove'].includes(mode)) throw fail('Pick an audience and what to do with it.', 400);
  const ids=[...new Set((adset_ids||[]).map(String).filter(x=>ID_RE.test(x)))].slice(0,50);
  if(!ids.length) throw fail('Pick at least one ad set.', 400);
  const out=[];
  for(const id of ids){
    const cur=await graphGet(`${GRAPH}/${id}?fields=name,targeting&access_token=${encodeURIComponent(c.meta_capi_token)}`);
    if(!cur.ok){ out.push({id, ok:false, error:cur.data?.error?.message||'not found'}); continue; }
    const before=cur.data.targeting||{};
    const next=mcTargetingWith(before, {id:audience_id, name:audience_name}, mode);
    if(JSON.stringify(next)===JSON.stringify(before)){ out.push({id, ok:true, unchanged:true}); continue; }
    const res=await graphWrite(c, id, {targeting:next});
    const actionId=await logAction(env, c.Id, {actor, type:'adset', id, name:cur.data.name, action:'audience_'+mode, before:{targeting:before}, after:{targeting:next},
      reason:`${mode==='include'?'Target':mode==='exclude'?'Exclude':'Remove'} audience ${audience_name||audience_id}`, ok:res.ok, error:res.data?.error?.message});
    out.push(res.ok?{id, ok:true, action_id:actionId}:{id, ok:false, error:res.data?.error?.error_user_msg||res.data?.error?.message||'refused'});
  }
  return out;
}
// Every running prospecting ad set (one that doesn't target a LeadVyne retargeting audience) gets
// the "Exclude: customers, junk, opted out" audience.
export async function mcRunAutoExclude(env, c){
  const cid=Number(c.Id);
  const ex=await env.DB.prepare(`SELECT audience_id FROM meta_ads_audiences WHERE client_id=? AND key='exclude'`).bind(cid).first();
  if(!ex?.audience_id) return {skipped:'Exclude audience not created yet — switch on CRM audiences in Reports → Ads ROI and refresh once.'};
  const {results:ours}=await env.DB.prepare(`SELECT audience_id FROM meta_ads_audiences WHERE client_id=? AND key<>'exclude' AND audience_id IS NOT NULL AND key NOT IN ('buyers','high_value')`).bind(cid).all();
  const retarget=new Set((ours||[]).map(r=>String(r.audience_id)));
  const tree=await mcTree(c, {withAds:false, withTargeting:true});
  const ids=[];
  for(const cp of tree) for(const s of cp.adsets){
    if(s.status!=='ACTIVE' || cp.status!=='ACTIVE') continue;
    if((s.custom_audiences||[]).some(a=>retarget.has(a.id))) continue;
    if((s.excluded_custom_audiences||[]).some(a=>a.id===String(ex.audience_id))) continue;
    ids.push(s.id);
  }
  if(!ids.length) return {added:0};
  const res=await mcAttach(env, c, 'auto-exclude', {audience_id:ex.audience_id, audience_name:MAR_AUDIENCES.find(a=>a.key==='exclude').name, adset_ids:ids, mode:'exclude'});
  return {added:res.filter(r=>r.ok && !r.unchanged).length, failed:res.filter(r=>!r.ok).length};
}

/* ── Cron ── */
async function mcContext(env, c, cfg, state){
  const st=await ensureState(env, c.Id);
  return {cfg, state, tzMin:Number(st?.tz_offset_min)||0, currency:st?.currency||'', rcfg:marSettings(st?.config_json)};
}
export async function mcRunOne(env, deps, c, nowMs=Date.now()){
  const cid=Number(c.Id);
  const {cfg, state}=await mcRow(env, cid);
  if(!marConnected(c)) return {skipped:'not connected'};
  const ctx=await mcContext(env, c, cfg, state);
  const out={};
  const step=async(name, fn)=>{ try{ out[name]=await fn(); }catch(e){ out[name]={error:e.message}; state.errors={...(state.errors||{}), [name]:{at:new Date(nowMs).toISOString(), error:String(e.message).slice(0,300)}}; deps.reportOpsError?.(env, 'meta ads control: '+name, e, {clientId:cid}); } };
  if(cfg.schedule.enabled || state.sched==='off') await step('schedule', ()=>mcRunSchedule(env, deps, c, ctx, nowMs));
  if((cfg.budget.enabled && cfg.budget.monthly_cap>0) || state.cap_month) await step('budget', ()=>mcRunBudget(env, deps, c, ctx, nowMs));
  await step('reviews', ()=>mcRunReviews(env, deps, c, ctx, nowMs));
  if(cfg.auto.enabled) await step('auto', ()=>mcRunAuto(env, deps, c, ctx, nowMs));
  const t=mcLocal(nowMs, ctx.tzMin);
  if(state.daily_day!==t.day && t.hour>=Math.min(cfg.auto.run_hour, 9)){
    state.daily_day=t.day;
    if(cfg.segments.some(s=>s.enabled)) await step('segments', ()=>mcRefreshSegments(env, deps, c, cfg, ctx.rcfg));
    if(cfg.auto_exclude.enabled) await step('exclude', ()=>mcRunAutoExclude(env, c));
  }
  for(const k of Object.keys(out)) if(!out[k]?.error && state.errors?.[k]) delete state.errors[k];
  await mcSaveState(env, cid, state);
  // Nothing on and nothing held any more → off the cron until settings change.
  if(!mcActive(cfg)){
    const open=Number((await env.DB.prepare(`SELECT COUNT(*) n FROM meta_ads_holds WHERE client_id=? AND released_at IS NULL`).bind(cid).first())?.n)||0;
    if(!open && !state.cap_month) await env.DB.prepare(`UPDATE meta_ads_control SET active=0 WHERE client_id=?`).bind(cid).run();
  }
  return out;
}
export async function mcRunDue(env, deps, now=new Date()){
  if(!await mcEnsureSchema(env)) return {ran:0};
  const cutoff=new Date(now.getTime()-MC_TICK_GAP_MS).toISOString();
  const {results}=await env.DB.prepare(`SELECT client_id FROM meta_ads_control WHERE active=1 AND (last_tick_at IS NULL OR last_tick_at<?) ORDER BY COALESCE(last_tick_at,'') LIMIT ?`).bind(cutoff, MC_PER_TICK).all();
  let ran=0;
  for(const r of results||[]){
    const cid=Number(r.client_id);
    await env.DB.prepare(`UPDATE meta_ads_control SET last_tick_at=? WHERE client_id=?`).bind(now.toISOString(), cid).run();
    try{ const c=await deps.getClientById(env, cid); if(c){ await mcRunOne(env, deps, c, now.getTime()); ran++; } }
    catch(e){ deps.reportOpsError?.(env, 'meta ads control tick', e, {clientId:cid}); }
  }
  return {ran};
}

/* ── Routes: /meta/ads-control/* ── */
export async function mcHandleRoute(request, env, deps, url){
  const {json}=deps;
  const payload=await deps.requireSession(request, env);
  if(!payload) return json({error:'Invalid or expired session'}, 401);
  if(!await mcEnsureSchema(env)) return json({error:'Storage unavailable'}, 503);
  const cid=Number(payload.cid);
  const c=await deps.getClientById(env, cid);
  if(!c) return json({error:'Client not found'}, 404);
  const path=url.pathname.replace(/^\/meta\/ads-control/, '');
  const method=request.method;
  const owner=deps.isClientOwner(c, payload.email);
  const connected=marConnected(c);
  const needOwner=()=>owner?null:json({error:'Only the account owner can change ads.'}, 403);
  const needConn=()=>connected?null:json({error:'Add your Ad Account ID and token in Settings → Integrations → Meta Ads first.'}, 400);
  const body=method==='POST'?await request.json().catch(()=>({})):{};
  try{
    if(path==='/state' && method==='GET'){
      const {cfg, state}=await mcRow(env, cid);
      const st=await ensureState(env, cid);
      const tzMin=Number(st?.tz_offset_min)||0, rcfg=marSettings(st?.config_json), nowMs=Date.now();
      const {results:actions}=await env.DB.prepare(`SELECT id, at, actor, target_type, target_id, target_name, action, before_json, after_json, reason, status, error, undone_at FROM meta_ads_actions WHERE client_id=? ORDER BY id DESC LIMIT 60`).bind(cid).all();
      const {results:holds}=await env.DB.prepare(`SELECT kind, target_type, target_id, target_name, held_at, released_at, note FROM meta_ads_holds WHERE client_id=? ORDER BY id DESC LIMIT 40`).bind(cid).all();
      const {results:reviews}=await env.DB.prepare(`SELECT action_id, target_name, metric, op, baseline, after_value, review_at, done_at, outcome FROM meta_ads_reviews WHERE client_id=? ORDER BY action_id DESC LIMIT 20`).bind(cid).all();
      const {results:aud}=await env.DB.prepare(`SELECT key, audience_id, lookalike_id, size, last_run_at, last_error FROM meta_ads_audiences WHERE client_id=?`).bind(cid).all();
      const mtd=state.mtd||null;
      return json({connected, can_edit:owner, account_id:String(c.meta_ad_account_id||'').replace(/^act_/,''), account_name:st?.account_name||'', currency:st?.currency||'', tz_offset_min:tzMin, last_sync_at:st?.last_ok_at||'',
        config:cfg, defaults:MC_DEFAULTS,
        report:{rules:rcfg.rules, max_change_pct:rcfg.max_change_pct, min_daily_budget:rcfg.min_daily_budget, capacity_guard:rcfg.capacity_guard, audiences_enabled:rcfg.audiences_enabled, audience_country:rcfg.audience_country, audience_ratio:rcfg.audience_ratio},
        runtime:{now:new Date(nowMs).toISOString(), schedule_on:mcScheduleOn(cfg.schedule, nowMs, tzMin), next_switch:cfg.schedule.enabled?mcNextSwitch(cfg.schedule, nowMs, tzMin):null,
          sched:state.sched||'on', sched_at:state.sched_at||'', mtd, pacing:mtd&&cfg.budget.monthly_cap>0?mcPacing(cfg.budget.monthly_cap, mtd.spend, nowMs, tzMin):null,
          cap_month:state.cap_month||'', auto_last:state.auto_last||null, errors:state.errors||{}},
        actions:actions||[], holds:holds||[], reviews:reviews||[],
        audiences:[...MAR_AUDIENCES.map(d=>({...d, ...((aud||[]).find(a=>a.key===d.key)||{})})),
          ...cfg.segments.map(s=>({key:'seg:'+s.id, segment:s.id, name:'LeadVyne — '+s.name, ...((aud||[]).find(a=>a.key==='seg:'+s.id)||{})}))]});
    }
    if(path==='/tree' && method==='GET'){
      if(!connected) return json({connected:false, campaigns:[]});
      return json({connected:true, campaigns:await mcTree(c, {withTargeting:url.searchParams.get('targeting')==='1'})});
    }
    if(path==='/config' && method==='POST'){
      const no=needOwner(); if(no) return no;
      const {cfg}=await mcRow(env, cid);
      const next=mcSettings({...cfg, ...(body.config||{})});
      const open=Number((await env.DB.prepare(`SELECT COUNT(*) n FROM meta_ads_holds WHERE client_id=? AND released_at IS NULL`).bind(cid).first())?.n)||0;
      await env.DB.prepare(`UPDATE meta_ads_control SET config_json=?, active=?, updated_at=? WHERE client_id=?`).bind(JSON.stringify(next), mcActive(next)||open?1:0, new Date().toISOString(), cid).run();
      let report=null;
      if(body.report && typeof body.report==='object'){
        const st=await ensureState(env, cid);
        const allowed=['rules','max_change_pct','min_daily_budget','capacity_guard','audiences_enabled','audience_country','audience_ratio'];
        const patch=Object.fromEntries(Object.entries(body.report).filter(([k])=>allowed.includes(k)));
        report=marSettings({...marSettings(st?.config_json), ...patch});
        await patchState(env, cid, {config_json:JSON.stringify(report)});
      }
      return json({ok:true, config:next, report});
    }
    if(path==='/action' && method==='POST'){
      const no=needOwner()||needConn(); if(no) return no;
      const st=await ensureState(env, cid);
      return json({ok:true, ...await mcApply(env, c, payload.email, body, marSettings(st?.config_json))});
    }
    if(path==='/bulk' && method==='POST'){
      const no=needOwner()||needConn(); if(no) return no;
      const st=await ensureState(env, cid), rcfg=marSettings(st?.config_json);
      const results=[];
      for(const it of (Array.isArray(body.items)?body.items:[]).slice(0,50)){
        try{ results.push({target_id:it.target_id, ok:true, ...await mcApply(env, c, payload.email, {...it, confirm:body.confirm===true}, rcfg)}); }
        catch(e){ results.push({target_id:it.target_id, ok:false, error:e.message}); }
      }
      return json({ok:true, results});
    }
    if(path==='/undo' && method==='POST'){
      const no=needOwner()||needConn(); if(no) return no;
      return json(await marUndoAction(env, c, payload.email, body.id));
    }
    if(path==='/run' && method==='POST'){
      const no=needOwner()||needConn(); if(no) return no;
      const {cfg, state}=await mcRow(env, cid);
      const ctx=await mcContext(env, c, cfg, state);
      let res;
      if(body.what==='schedule') res=await mcRunSchedule(env, deps, c, ctx);
      else if(body.what==='budget') res=await mcRunBudget(env, deps, c, ctx, Date.now(), {force:true});
      else if(body.what==='auto') res=await mcRunAuto(env, deps, c, ctx, Date.now(), {force:true});
      else if(body.what==='segments') res=await mcRefreshSegments(env, deps, c, cfg, ctx.rcfg, {only:body.segment||''});
      else if(body.what==='exclude') res=await mcRunAutoExclude(env, c);
      else return json({error:'Unknown run'}, 400);
      await mcSaveState(env, cid, state);
      return json({ok:true, result:res});
    }
    if(path==='/pace' && method==='POST'){
      // "Apply pacing" — cut every running daily budget by the % that lands the month on the limit.
      const no=needOwner()||needConn(); if(no) return no;
      const {cfg, state}=await mcRow(env, cid);
      const ctx=await mcContext(env, c, cfg, state);
      if(!(cfg.budget.monthly_cap>0)) return json({error:'Set a monthly limit first.'}, 400);
      const m=await mcMonthSpend(c);
      state.mtd={month:mcLocal(Date.now(), ctx.tzMin).month, spend:m.spend, at:new Date().toISOString()};
      const pace=mcPacing(cfg.budget.monthly_cap, m.spend, Date.now(), ctx.tzMin);
      const running=mcRunningBudgets(await mcTree(c, {withAds:false}));
      const pct=mcPaceCutPct(pace.neededDaily, running.reduce((s,r)=>s+r.budget, 0), ctx.rcfg.max_change_pct);
      await mcSaveState(env, cid, state);
      if(!pct) return json({ok:true, pct:0, results:[], message:'Budgets already fit the monthly limit.'});
      const results=[];
      for(const r of running){
        try{ results.push({name:r.name, ok:true, ...await mcApply(env, c, payload.email, {target_type:r.type, target_id:r.id, action:'budget_down', pct, reason:`Pacing to the monthly limit ${marMoney(cfg.budget.monthly_cap, ctx.currency)}`}, ctx.rcfg)}); }
        catch(e){ results.push({name:r.name, ok:false, error:e.message}); }
      }
      return json({ok:true, pct, results});
    }
    if(path==='/audiences' && method==='GET'){
      const no=needConn(); if(no) return no;
      const list=await mcPages(`${GRAPH}/${acctPath(c)}/customaudiences?limit=200&fields=id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound,operation_status,time_updated&access_token=${encodeURIComponent(c.meta_capi_token)}`, 'Meta rejected the audience list', 5);
      return json({audiences:list.map(a=>({id:String(a.id), name:a.name||'', subtype:a.subtype||'', size_low:Number(a.approximate_count_lower_bound)||0, size_high:Number(a.approximate_count_upper_bound)||0,
        status:a.operation_status?.description||'', updated:a.time_updated||''}))});
    }
    if(path==='/audiences/attach' && method==='POST'){
      const no=needOwner()||needConn(); if(no) return no;
      return json({ok:true, results:await mcAttach(env, c, payload.email, body)});
    }
  }catch(e){ return json({error:e.message, ...(e.code?{code:e.code, change_pct:e.change_pct}:{})}, e.status||502); }
  return json({error:'Not found'}, 404);
}
