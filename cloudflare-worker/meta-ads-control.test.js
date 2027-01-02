// Insights → 🎯 Meta Ads (meta-ads-control.js): direct controls with safety limits, self-applying rules
// with a daily cap / cooldown / review-and-undo, dayparting holds, the monthly limit and pacing, and
// audience segments / attach. Real migrations (node:sqlite D1 shim); Graph API and NocoDB stubbed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { marUndoAction, marSettings } from './meta-ads-report.js';
import { mcSettings, mcScheduleOn, mcNextSwitch, mcPacing, mcPaceCutPct, mcRuleRows, mcProposals, mcWorse, mcSegmentMembers, mcTargetingWith,
  mcApply, mcRunSchedule, mcRunBudget, mcRunAuto, mcRunReviews, mcAttach, mcHandleRoute, mcRunningBudgets, mcActive } from './meta-ads-control.js';
import { marAdIndex } from './meta-ads-report.js';

const LEADS='mvg6rcw0ia5qqrx';
function d1(db){
  const mk=(sql)=>{ let args=[]; const st={ bind(...a){ args=a; return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; }, async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare:mk, async batch(list){ const out=[]; for(const st of list) out.push(await st.run()); return out; }};
}
function freshDb(){
  const db=new DatabaseSync(':memory:');
  for(const f of ['0003_meta_capi_log.sql','0118_meta_ads_report.sql','0120_meta_ads_running.sql','0122_meta_ads_growth.sql','0151_meta_ads_control.sql'])
    db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  db.exec('ALTER TABLE meta_ads_ads ADD COLUMN adset_budget REAL'); db.exec('ALTER TABLE meta_ads_ads ADD COLUMN campaign_budget REAL');
  return db;
}
const c={Id:7, meta_capi_token:'EAAGood', meta_ad_account_id:'555', authentik_email:'boss@biz.com'};
const rcfg=marSettings({max_change_pct:30, min_daily_budget:500});
const ts=s=>Date.parse(s);

describe('pure helpers', ()=>{
  test('settings: grid / holidays / segments cleaned, defaults filled', ()=>{
    const s=mcSettings({schedule:{enabled:true, grid:['0'.repeat(24), 'bad'], holidays:['2026-12-25', 'x'], campaign_ids:['123456', 'abc']},
      auto:{max_changes_per_day:99, cooldown_hours:1}, budget:{monthly_cap:'50000', pacing:'auto'},
      segments:[{name:'Dubai lovers', text:'Dubai', scores:['Hot','Nope'], days:45}, {name:''}]});
    assert.equal(s.schedule.grid[0], '0'.repeat(24));
    assert.equal(s.schedule.grid[1], '1'.repeat(24));
    assert.deepEqual(s.schedule.holidays, ['2026-12-25']);
    assert.deepEqual(s.schedule.campaign_ids, ['123456']);
    assert.deepEqual([s.auto.max_changes_per_day, s.auto.cooldown_hours], [20, 12]);
    assert.deepEqual([s.budget.monthly_cap, s.budget.pacing], [50000, 'auto']);
    assert.equal(s.segments.length, 1);
    assert.deepEqual([s.segments[0].scores, s.segments[0].days], [['Hot'], 90]);
    assert.equal(mcActive(s), true);
    assert.equal(mcActive(mcSettings({})), false);
  });
  test('schedule: account timezone, holidays, next switch', ()=>{
    const grid=Array(7).fill('0'.repeat(9)+'1'.repeat(10)+'0'.repeat(5)); // 09:00–19:00
    const sched={grid, holidays:['2026-12-25']};
    const ist=330;
    assert.equal(mcScheduleOn(sched, ts('2026-12-14T04:00:00Z'), ist), true);   // 09:30 IST Monday
    assert.equal(mcScheduleOn(sched, ts('2026-12-14T03:00:00Z'), ist), false);  // 08:30 IST
    assert.equal(mcScheduleOn(sched, ts('2026-12-25T06:00:00Z'), ist), false);  // holiday
    const nx=mcNextSwitch(sched, ts('2026-12-14T04:00:00Z'), ist);
    assert.equal(nx.on, false);
    assert.equal(nx.at, '2026-12-14T13:30:00.000Z'); // 19:00 IST
  });
  test('pacing: projected vs limit and the cut that lands the month', ()=>{
    const p=mcPacing(31000, 15000, ts('2026-12-11T00:00:00Z'), 0); // 10 days gone of 31
    assert.equal(p.status, 'over');
    assert.equal(Math.round(p.projected), 46500);
    assert.equal(Math.round(p.neededDaily), Math.round(16000/21));
    assert.equal(mcPaceCutPct(p.neededDaily, 1500, 30), 30, 'capped at the safety limit');
    assert.equal(mcPaceCutPct(700, 800, 30), 13);
    assert.equal(mcPaceCutPct(900, 800, 30), 0);
    assert.equal(mcPacing(31000, 31000, ts('2026-12-20T00:00:00Z')).status, 'capped');
  });
  test('rule rows and proposals: firm matches only, CBO budget goes to the campaign, paused skipped', ()=>{
    const meta=[
      {ad_id:'1', adset_id:'11', campaign_id:'100', adset_name:'Set A', campaign_name:'Camp', adset_status:'ACTIVE', campaign_status:'ACTIVE', adset_budget:0, campaign_budget:2000},
      {ad_id:'2', adset_id:'12', campaign_id:'100', adset_name:'Set B', campaign_name:'Camp', adset_status:'PAUSED', campaign_status:'ACTIVE', adset_budget:0, campaign_budget:2000},
    ];
    const index=marAdIndex(meta);
    const ads=[{ad_id:'1', adset_id:'11', campaign_id:'100', spend:5000}, {ad_id:'2', adset_id:'12', campaign_id:'100', spend:6000}];
    const leads=[
      {Id:1, AdId:'1', CreatedAt:'2026-12-10T05:00:00Z', Stage:'won', DealValue:'2000'},
      {Id:2, AdId:'1', CreatedAt:'2026-12-10T05:00:00Z', Score:'Hot'},
      {Id:3, AdId:'1', CreatedAt:'2026-11-01T05:00:00Z', Stage:'won'}, // before the window
      {Id:4, LeadSource:'Meta lead ad', CreatedAt:'2026-12-10T05:00:00Z'}, // no ids: not matched
    ];
    const rows=mcRuleRows({ads, index, leads, from:'2026-12-06', to:'2026-12-12', level:'adset'});
    const a=rows.find(r=>r.key==='11');
    assert.deepEqual([a.spend, a.leads, a.qualified, a.won, a.revenue], [5000, 2, 2, 1, 2000]);
    const rules=[marSettings({rules:[{metric:'cost_per_sale', op:'above', value:3000, days:7, min_spend:1000, level:'adset', action:'budget_down', pct:20}]}).rules[0]];
    const props=mcProposals(rules, {7:{rows:{adset:rows}}}, meta);
    assert.equal(props.length, 1, 'set B is paused, set A is the only one');
    assert.deepEqual([props[0].target.type, props[0].target.id, props[0].target.budget], ['campaign', '100', 2000]);
    assert.equal(props[0].value, 5000);
  });
  test('worse: lower-is-better and ROAS; unknowns keep the change', ()=>{
    assert.equal(mcWorse('cost_per_sale', 2000, 2600, 20), true);
    assert.equal(mcWorse('cost_per_sale', 2000, 2300, 20), false);
    assert.equal(mcWorse('cost_per_sale', 2000, Infinity, 20), true);
    assert.equal(mcWorse('cost_per_sale', null, 9000, 20), false);
    assert.equal(mcWorse('roas', 3, 2, 20), true);
    assert.equal(mcWorse('roas', 3, null, 20), false);
  });
  test('segments: filters, buyers, never junk or opted out', ()=>{
    const now=ts('2026-12-12T00:00:00Z');
    const leads=[
      {Id:1, Phone:'91999', Score:'Hot', Destination:'Dubai', CreatedAt:'2026-12-01'},
      {Id:2, Phone:'91998', Score:'Hot', Destination:'Bali', CreatedAt:'2026-12-01'},
      {Id:3, Phone:'91997', Score:'Hot', Destination:'Dubai trip', CreatedAt:'2026-12-01', HandoverOutcome:'Spam'},
      {Id:4, Phone:'91996', Score:'Hot', Destination:'Dubai', CreatedAt:'2026-12-01', Stage:'won'},
      {Id:5, Phone:'91995', Score:'Hot', Destination:'Dubai', CreatedAt:'2025-01-01'},
      {Id:6, Score:'Hot', Destination:'Dubai', CreatedAt:'2026-12-01'}, // nothing to match on
    ];
    const seg=mcSettings({segments:[{name:'Dubai hot', text:'dubai', scores:['Hot'], days:90, buyers:'exclude'}]}).segments[0];
    assert.deepEqual(mcSegmentMembers(leads, seg, [], now).map(l=>l.Id), [1]);
    assert.deepEqual(mcSegmentMembers(leads, {...seg, buyers:'only'}, [], now).map(l=>l.Id), [4]);
  });
  test('targeting: include / exclude / remove swap lists cleanly', ()=>{
    const t0={geo_locations:{countries:['IN']}, custom_audiences:[{id:'9'}]};
    const t1=mcTargetingWith(t0, {id:'5', name:'Ex'}, 'exclude');
    assert.deepEqual(t1.excluded_custom_audiences, [{id:'5', name:'Ex'}]);
    assert.deepEqual(t1.geo_locations, {countries:['IN']});
    const t2=mcTargetingWith(t1, {id:'5'}, 'include');
    assert.equal(t2.excluded_custom_audiences, undefined);
    assert.equal(t2.custom_audiences.length, 2);
    assert.deepEqual(mcTargetingWith(t2, {id:'5'}, 'remove').custom_audiences, [{id:'9'}]);
    assert.deepEqual(t0.custom_audiences, [{id:'9'}], 'input untouched');
  });
});

describe('D1 + Graph stub', ()=>{
  let db, env, origFetch, objs, posts, leads, spendMtd;
  const camp=(id, extra)=>({id, name:'Camp '+id, status:'ACTIVE', effective_status:'ACTIVE', ...extra});
  beforeEach(()=>{
    db=freshDb();
    env={DB:d1(db)};
    posts=[]; spendMtd=0; leads=[];
    objs={
      '110001':camp('110001', {daily_budget:'100000'}), '110002':camp('110002'), '110003':camp('110003', {status:'PAUSED', effective_status:'PAUSED'}),
      '220001':{id:'220001', name:'Chat set', campaign_id:'110002', status:'ACTIVE', effective_status:'ACTIVE', daily_budget:'50000', destination_type:'WHATSAPP', targeting:{geo_locations:{countries:['IN']}}},
      '220002':{id:'220002', name:'Form set', campaign_id:'110001', status:'ACTIVE', effective_status:'ACTIVE', destination_type:'ON_AD', targeting:{geo_locations:{countries:['IN']}}},
      '330001':{id:'330001', name:'Ad 1', adset_id:'220001', campaign_id:'110002', status:'ACTIVE', effective_status:'ACTIVE'},
    };
    origFetch=globalThis.fetch;
    globalThis.fetch=async (url, opts={})=>{
      const u=String(url);
      if(u.startsWith('https://graph.facebook.com/')){
        const method=opts.method||'GET';
        const path=u.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//,'').split('?')[0];
        if(method==='POST'){
          const body=typeof opts.body==='string'&&opts.body.startsWith('{')?JSON.parse(opts.body):Object.fromEntries(new URLSearchParams(opts.body||''));
          posts.push({path, body});
          const copy=path.match(/^(\d+)\/copies$/);
          if(copy){ const id='229999'; objs[id]={...objs[copy[1]], id, name:objs[copy[1]].name+' — copy', status:body.status_option}; return Response.json({copied_adset_id:id}); }
          if(objs[path]){ Object.assign(objs[path], body); return Response.json({success:true}); }
          return Response.json({id:'AUD1'});
        }
        if(path==='act_555/campaigns') return Response.json({data:Object.values(objs).filter(o=>/^1100/.test(o.id))});
        if(path==='act_555/adsets') return Response.json({data:Object.values(objs).filter(o=>/^22\d{4}$/.test(o.id))});
        if(path==='act_555/ads') return Response.json({data:Object.values(objs).filter(o=>/^3300/.test(o.id))});
        if(path==='act_555/insights') return Response.json({data:[{spend:String(spendMtd), account_currency:'INR'}]});
        if(objs[path]) return Response.json(objs[path]);
        return Response.json({error:{message:'not found'}}, {status:404});
      }
      if(u.includes(`/tables/${LEADS}/records`)) return Response.json({list:leads});
      return Response.json({list:[]});
    };
  });
  afterEach(()=>{ globalThis.fetch=origFetch; db.close(); });
  const deps={ncFetch:(env, path)=>fetch('https://nc.test/'+path), leadsTable:LEADS, parseTeamWhatsapp:()=>({}), metaCreds:()=>null, sendEmail:async()=>{}, ensureLeadsColumns:async()=>{}};
  const ctx=(cfg, state={})=>({cfg:mcSettings(cfg), state, tzMin:0, currency:'INR', rcfg});

  test('direct controls: exact budget needs confirm past the limit, floor holds, resume, ad pause; every one undoable', async ()=>{
    await assert.rejects(mcApply(env, c, 'boss', {target_type:'campaign', target_id:'110001', action:'set_budget', value:2000}, rcfg), e=>e.code==='confirm' && e.change_pct===100);
    const r=await mcApply(env, c, 'boss', {target_type:'campaign', target_id:'110001', action:'set_budget', value:2000, confirm:true}, rcfg);
    assert.equal(objs['110001'].daily_budget, 200000);
    await marUndoAction(env, c, 'boss', r.id);
    assert.equal(objs['110001'].daily_budget, 100000);
    const down=await mcApply(env, c, 'boss', {target_type:'campaign', target_id:'110001', action:'set_budget', value:100, confirm:true}, rcfg);
    assert.equal(down.after.daily_budget, 50000, 'never below the 500 floor');
    await assert.rejects(mcApply(env, c, 'boss', {target_type:'campaign', target_id:'110002', action:'budget_up', pct:10}, rcfg), /no daily budget/);
    const res=await mcApply(env, c, 'boss', {target_type:'campaign', target_id:'110003', action:'resume'}, rcfg);
    assert.equal(objs['110003'].status, 'ACTIVE');
    await marUndoAction(env, c, 'boss', res.id);
    assert.equal(objs['110003'].status, 'PAUSED');
    await mcApply(env, c, 'boss', {target_type:'ad', target_id:'330001', action:'pause'}, rcfg);
    assert.equal(objs['330001'].status, 'PAUSED');
    await assert.rejects(mcApply(env, c, 'boss', {target_type:'ad', target_id:'330001', action:'budget_up', pct:5}, rcfg), /no budget of their own/);
  });

  test('scale a winner: copies the ad set with its ads, sets the new budget; Undo pauses the copy', async ()=>{
    const r=await mcApply(env, c, 'boss', {target_type:'adset', target_id:'220001', action:'duplicate', value:800, status_option:'ACTIVE'}, rcfg);
    assert.equal(r.after.copy_id, '229999');
    const copyPost=posts.find(p=>p.path==='220001/copies');
    assert.equal(copyPost.body.deep_copy, 'true');
    assert.equal(objs['229999'].daily_budget, 80000);
    assert.equal(objs['229999'].status, 'ACTIVE');
    await marUndoAction(env, c, 'boss', r.id);
    assert.equal(objs['229999'].status, 'PAUSED');
    assert.equal(objs['220001'].status, 'ACTIVE', 'the original is untouched');
  });

  test('schedule: off hours pause only chat campaigns; back on resumes only what LeadVyne paused', async ()=>{
    const grid=Array(7).fill('0'.repeat(9)+'1'.repeat(10)+'0'.repeat(5));
    const k=ctx({schedule:{enabled:true, grid}});
    let r=await mcRunSchedule(env, deps, c, k, ts('2026-12-14T21:00:00Z'));
    assert.equal(r.paused, 1);
    assert.equal(objs['110002'].status, 'PAUSED');
    assert.equal(objs['110001'].status, 'ACTIVE', 'lead-form campaign left alone in "click-to-WhatsApp" scope');
    r=await mcRunSchedule(env, deps, c, k, ts('2026-12-14T22:00:00Z'));
    assert.equal(r.changed, false, 'no repeat while still off');
    objs['110003'].status='PAUSED';
    r=await mcRunSchedule(env, deps, c, k, ts('2026-12-15T10:00:00Z'));
    assert.equal(r.resumed, 1);
    assert.equal(objs['110002'].status, 'ACTIVE');
    assert.equal(objs['110003'].status, 'PAUSED', 'a campaign someone else paused stays paused');
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM meta_ads_holds WHERE released_at IS NULL`).get().n, 0);
  });

  test('monthly limit: warn, pause everything at the cap, schedule cannot resume it, new month resumes', async ()=>{
    const state={};
    const k=ctx({budget:{enabled:true, monthly_cap:10000, warn_pct:80}, schedule:{enabled:true, grid:Array(7).fill('0'.repeat(9)+'1'.repeat(15))}}, state);
    spendMtd=8500;
    let r=await mcRunBudget(env, deps, c, k, ts('2026-12-20T10:00:00Z'));
    assert.equal(r.warned, true);
    assert.equal(objs['110001'].status, 'ACTIVE');
    // Off hours first: schedule holds the chat campaign too.
    await mcRunSchedule(env, deps, c, k, ts('2026-12-20T02:00:00Z'));
    spendMtd=10100;
    r=await mcRunBudget(env, deps, c, k, ts('2026-12-20T11:30:00Z'));
    assert.equal(r.capped, 1, 'the one still running');
    assert.equal(objs['110001'].status, 'PAUSED');
    await mcRunSchedule(env, deps, c, k, ts('2026-12-20T12:00:00Z'));
    assert.equal(objs['110002'].status, 'PAUSED', 'back on hours, but the month is capped');
    assert.equal(objs['110001'].status, 'PAUSED');
    spendMtd=0;
    r=await mcRunBudget(env, deps, c, k, ts('2027-01-01T10:00:00Z'));
    assert.equal(r.resumed, 2, 'both: the cap\'s own and the one it took over from the schedule');
    assert.equal(objs['110001'].status, 'ACTIVE');
    assert.equal(objs['110002'].status, 'ACTIVE');
    assert.equal(state.cap_month, '');
  });

  test('running budgets: campaign budget wins, else each running ad set', ()=>{
    const tree=[{id:'1', name:'A', status:'ACTIVE', daily_budget:1000, adsets:[{id:'11', status:'ACTIVE', daily_budget:0}]},
      {id:'2', name:'B', status:'ACTIVE', daily_budget:0, adsets:[{id:'21', name:'x', status:'ACTIVE', daily_budget:300}, {id:'22', status:'PAUSED', daily_budget:300}]},
      {id:'3', status:'PAUSED', daily_budget:900, adsets:[]}];
    assert.deepEqual(mcRunningBudgets(tree).map(r=>[r.type, r.id, r.budget]), [['campaign','1',1000], ['adset','21',300]]);
  });

  test('auto rules: daily limit and cooldown; review undoes a change that made things worse', async ()=>{
    const now=ts('2026-12-12T09:00:00Z');
    db.prepare(`INSERT INTO meta_ads_ads (client_id, ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name, status, adset_status, campaign_status, adset_budget, campaign_budget) VALUES (7,'330001','Ad 1','220001','Chat set','110002','Camp 110002','ACTIVE','ACTIVE','ACTIVE',500,0)`).run();
    for(const day of ['2026-12-10','2026-12-11']) db.prepare(`INSERT INTO meta_ads_daily (client_id, day, ad_id, adset_id, campaign_id, adset_name, campaign_name, spend) VALUES (7,?,'330001','220001','110002','Chat set','Camp 110002',3000)`).run(day);
    leads=[{Id:1, ClientId:'7', AdId:'330001', CreatedAt:'2026-12-10T05:00:00Z', Stage:'won', DealValue:'20000'}];
    const r2=marSettings({max_change_pct:30, rules:[{metric:'roas', op:'above', value:2, days:7, min_spend:1000, level:'adset', action:'budget_up', pct:20}]});
    const state={};
    const k={...ctx({auto:{enabled:true, max_changes_per_day:1, run_hour:8, review_days:3, worse_pct:20}}, state), rcfg:r2};
    let r=await mcRunAuto(env, deps, c, k, now);
    assert.equal(r.applied.length, 1);
    assert.equal(objs['220001'].daily_budget, 60000);
    r=await mcRunAuto(env, deps, c, k, now+H());
    assert.equal(r.skipped, 'not due', 'once a day');
    state.auto_day='';
    r=await mcRunAuto(env, deps, c, k, now+3600000);
    assert.equal(r.applied.length, 0);
    assert.ok(r.skipped.some(s=>/daily limit|cooldown/.test(s.why)));
    // Three days on: lots more spend, no new sale — ROAS fell, so the raise is undone.
    for(const day of ['2026-12-13','2026-12-14','2026-12-15']) db.prepare(`INSERT INTO meta_ads_daily (client_id, day, ad_id, adset_id, campaign_id, spend) VALUES (7,?,'330001','220001','110002',9000)`).run(day);
    leads=[];
    // The change is logged with the real clock; put it on the simulated day so the review compares
    // 12–15 Dec whatever today's date is.
    db.prepare(`UPDATE meta_ads_actions SET at=? WHERE client_id=7`).run(new Date(now).toISOString());
    const rev=await mcRunReviews(env, deps, c, k, now+3.1*86400000);
    assert.equal(rev[0].outcome, 'undone — got worse');
    assert.equal(objs['220001'].daily_budget, 50000);
  });

  test('audience attach: exclude on chosen ad sets, Undo restores targeting', async ()=>{
    const res=await mcAttach(env, c, 'boss', {audience_id:'77777', audience_name:'Exclude', adset_ids:['220001','220002'], mode:'exclude'});
    assert.deepEqual(res.map(r=>r.ok), [true, true]);
    assert.deepEqual(objs['220001'].targeting.excluded_custom_audiences, [{id:'77777', name:'Exclude'}]);
    const again=await mcAttach(env, c, 'boss', {audience_id:'77777', audience_name:'Exclude', adset_ids:['220001'], mode:'exclude'});
    assert.equal(again[0].unchanged, true);
    await marUndoAction(env, c, 'boss', res[0].action_id);
    const t=objs['220001'].targeting; const tg=typeof t==='string'?JSON.parse(t):t;
    assert.deepEqual(tg, {geo_locations:{countries:['IN']}});
  });

  test('routes: owner-only writes, state and config switch the cron on', async ()=>{
    const mk=email=>({json:(b, s=200)=>Response.json(b, {status:s}), requireSession:async()=>({cid:'7', email}), getClientById:async()=>c,
      isClientOwner:(cl, e)=>e==='boss@biz.com', ...deps});
    const req=(email, path, method='GET', body)=>mcHandleRoute(new Request('https://w.test'+path, {method, body:body?JSON.stringify(body):undefined}), env, mk(email), new URL('https://w.test'+path));
    assert.equal((await req('rep@biz.com', '/meta/ads-control/action', 'POST', {})).status, 403);
    assert.equal((await req('rep@biz.com', '/meta/ads-control/config', 'POST', {config:{}})).status, 403);
    const s=await (await req('rep@biz.com', '/meta/ads-control/state')).json();
    assert.equal(s.can_edit, false);
    assert.equal(s.config.schedule.enabled, false);
    assert.ok(s.audiences.some(a=>a.key==='exclude'));
    const saved=await (await req('boss@biz.com', '/meta/ads-control/config', 'POST', {config:{schedule:{enabled:true}}, report:{max_change_pct:25, summary_enabled:true}})).json();
    assert.equal(saved.config.schedule.enabled, true);
    assert.equal(saved.report.max_change_pct, 25);
    assert.equal(saved.report.summary_enabled, false, 'only control fields are taken');
    assert.equal(db.prepare(`SELECT active FROM meta_ads_control WHERE client_id=7`).get().active, 1);
    const tree=await (await req('rep@biz.com', '/meta/ads-control/tree')).json();
    assert.equal(tree.campaigns.find(x=>x.id==='110002').chat, true);
    assert.equal(tree.campaigns.find(x=>x.id==='110002').adsets[0].ads.length, 1);
    const conf=await req('boss@biz.com', '/meta/ads-control/action', 'POST', {target_type:'campaign', target_id:'110001', action:'set_budget', value:5000});
    assert.equal(conf.status, 409);
    assert.equal((await conf.json()).code, 'confirm');
  });
});
function H(){ return 3600000; }
