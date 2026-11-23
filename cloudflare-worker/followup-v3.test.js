// Follow-up V3 (followup-v3.js) — the per-lead decision, reply credit, error handling, templates,
// report, and a sweep/inbound/setup run against node:sqlite through a tiny D1 shim.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  fv3Config, fv3Decide, fv3AttributeReply, fv3ErrorAction, fv3TemplatePreset, fv3TemplateParams,
  fv3Health, fv3DeliveryStatus, fv3StepsForLead, fv3BuildReport, fv3PreferredHour, fv3NextAllowedMs, fv3OrderCounts, fv3OnInbound, fv3ProcessClient,
  fv3Setup, fv3SaveSettings, fv3GetSettings, fv3IsEnabled, fv3EnsureSchema, fv3LeadFields, fv3RunClient,
} from './followup-v3.js';

const H=3600000, D=24*H;
const T=(iso)=>Date.parse(iso);
const iso=(ms)=>new Date(ms).toISOString();
const steps={
  1:{step:1, type:'session', hours:1, message:'Hi {name}, A1', message_b:''},
  2:{step:2, type:'session', hours:6, message:'Hi {name}, A2', message_b:''},
  3:{step:3, type:'template', template_name:'tpl3', template_body_vars:1},
  4:{step:4, type:'template', template_name:'tpl4', template_body_vars:1},
  5:{step:5, type:'template', template_name:'tpl5', template_body_vars:1},
};
const cfg=fv3Config({});
const ENABLED='2026-10-01T00:00:00Z';
const lead=(o={})=>({Id:7, Name:'Asha K', Phone:'919876543210', Stage:'new', CreatedAt:'2026-10-05T10:00:00Z', LastCustomerMsgAt:'2026-10-10T10:00:00Z', ...o});
const decide=(o={})=>fv3Decide({lead:lead(o.lead), steps:o.steps||steps, cfg:o.cfg||cfg, state:o.state||null, sends:o.sends||[], enabledAt:ENABLED, now:o.now, tz:'UTC', hasOrder:!!o.hasOrder, reengageReady:!!o.reengageReady});

describe('fv3Decide', ()=>{
  test('nudge 1 is scheduled after its hours, then due', ()=>{
    let d=decide({now:T('2026-10-10T10:30:00Z')});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.step, 1); assert.equal(d.next.due_at, '2026-10-10T11:00:00.000Z');
    d=decide({now:T('2026-10-10T11:05:00Z')});
    assert.equal(d.status, 'due'); assert.equal(d.next.step, 1);
  });

  test('no back-to-back nudges: a lead who went quiet at night gets nudge 2 a gap after nudge 1', ()=>{
    const l={LastCustomerMsgAt:'2026-10-10T22:30:00Z'};
    // Nudge 1 waits for the morning (quiet 21-9), not 23:30.
    let d=decide({lead:l, now:T('2026-10-10T23:30:00Z')});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.due_at, '2026-10-11T09:00:00.000Z');
    // It went out at 09:00; at 09:15 nudge 2 (6h after the message) must wait min_gap_hours (3h).
    const sends=[{step:1, kind:'ladder', variant:'A', sent_at:'2026-10-11T09:00:00Z'}];
    d=decide({lead:l, sends, now:T('2026-10-11T09:15:00Z')});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.step, 2); assert.equal(d.next.due_at, '2026-10-11T12:00:00.000Z');
    assert.equal(d.steps[0].state, 'sent');
  });

  test('a session nudge that can no longer go out inside 24h is skipped and the template step takes over', ()=>{
    const d=decide({now:T('2026-10-11T10:30:00Z'), sends:[{step:1, kind:'ladder', sent_at:'2026-10-10T11:00:00Z'}]});
    assert.equal(d.steps[1].state, 'expired');
    assert.equal(d.next.step, 3); assert.equal(d.next.due_at, '2026-10-11T11:00:00.000Z');
  });

  test('template step waits for the lead\'s usual hour when smart send time knows it', ()=>{
    const d=decide({now:T('2026-10-11T10:30:00Z'), sends:[{step:1, sent_at:'2026-10-10T11:00:00Z'}, {step:2, sent_at:'2026-10-10T16:00:00Z'}],
      state:{hours_json:JSON.stringify({19:3, 8:1})}});
    assert.equal(d.next.step, 3); assert.equal(d.next.due_at, '2026-10-11T19:00:00.000Z');
  });

  test('stop reasons', ()=>{
    const now=T('2026-10-10T12:00:00Z');
    assert.equal(decide({now, lead:{OptOut:'Yes'}}).status, 'stopped');
    assert.equal(decide({now, lead:{Handover:'Yes'}}).status, 'human');
    assert.equal(decide({now, lead:{Stage:'won'}}).status, 'goal_reached');
    assert.equal(decide({now, lead:{Stage:'visit_booked'}}).reason, 'booked');
    assert.equal(decide({now, hasOrder:true}).reason, 'ordered');
    assert.equal(decide({now, lead:{Stage:'lost'}}).status, 'stopped');
    assert.equal(decide({now, lead:{Stage:'quote_sent'}, cfg:fv3Config({exit_stages:['quote_sent']})}).reason, 'exit_stage');
    assert.equal(decide({now, cfg:fv3Config({paused:true})}).status, 'paused');
    assert.equal(decide({now, lead:{CreatedAt:'2026-09-01T00:00:00Z'}}).status, 'not_enrolled');
    assert.equal(decide({now, lead:{CreatedAt:'2026-09-01T00:00:00Z'}, cfg:fv3Config({include_existing_leads:true})}).status, 'due');
  });

  test('your team replying pauses it, but our own follow-up message does not count as a team reply', ()=>{
    const now=T('2026-10-10T18:00:00Z');
    assert.equal(decide({now, cfg:fv3Config({staff_reply_hours:0}), lead:{LastAgentMsgAt:'2026-10-10T12:00:00Z'}}).status, 'agent_replied');
    const resumed=decide({now,lead:{LastAgentMsgAt:'2026-10-10T12:00:00Z'}});
    assert.equal(resumed.status,'scheduled'); assert.ok(Date.parse(resumed.next.due_at)>=T('2026-10-11T12:00:00Z'));
    const sends=[{step:1, sent_at:'2026-10-10T11:00:00Z'}];
    assert.notEqual(decide({now, sends, lead:{LastAgentMsgAt:'2026-10-10T11:00:02Z'}}).status, 'agent_replied');
    // The bot's own instant answer (within 90s of the customer) isn't a human reply either.
    assert.notEqual(decide({now, lead:{LastAgentMsgAt:'2026-10-10T10:00:30Z'}}).status, 'agent_replied');
  });

  test('missing template shows as waiting for approval; skipped steps are passed over', ()=>{
    const noTpl={...steps, 3:{step:3, type:'template', template_name:''}, 4:{step:4, type:'template', template_name:''}, 5:{step:5, type:'template', template_name:''}};
    const sends=[{step:1, sent_at:'2026-10-10T11:00:00Z'}, {step:2, sent_at:'2026-10-10T16:00:00Z'}];
    const d=decide({steps:noTpl, sends, now:T('2026-10-11T12:00:00Z')});
    assert.equal(d.status, 'waiting_template'); assert.equal(d.steps[2].state, 'pending_template');
    const skipped=decide({now:T('2026-10-10T11:05:00Z'), state:{skip_json:JSON.stringify({cycle:'2026-10-10T10:00:00.000Z', steps:[1]})}});
    assert.equal(skipped.steps[0].state, 'skipped'); assert.equal(skipped.next.step, 2);
  });

  test('an old silence never gets a late template blast; re-engage takes over when ready', ()=>{
    const old={LastCustomerMsgAt:'2026-08-01T10:00:00Z', CreatedAt:'2026-08-01T09:00:00Z'};
    const now=T('2026-10-10T12:00:00Z');
    const d=decide({lead:old, now, cfg:fv3Config({include_existing_leads:true})});
    assert.equal(d.next, null); assert.ok(d.steps.slice(2).every(s=>s.state==='expired'));
    const r=decide({lead:old, now, cfg:fv3Config({include_existing_leads:true}), reengageReady:true});
    assert.equal(r.status, 'due'); assert.equal(r.next.kind, 'reengage'); assert.equal(r.next.step, 6);
    const twice=[{step:6, kind:'reengage', sent_at:'2026-08-31T12:00:00Z'}, {step:6, kind:'reengage', sent_at:'2026-09-30T12:00:00Z'}];
    assert.equal(decide({lead:old, now, cfg:fv3Config({include_existing_leads:true}), reengageReady:true, sends:twice}).status, 'completed');
  });

  test('per-lead 30-day cap', ()=>{
    const sends=Array.from({length:8}, (_, i)=>({step:6, kind:'reengage', sent_at:iso(T('2026-10-01T00:00:00Z')+i*D)}));
    assert.equal(decide({now:T('2026-10-10T12:00:00Z'), sends}).status, 'capped');
  });

  test('stop nagging a lead who never replies, but keep going the moment they write back', ()=>{
    const now=T('2027-01-10T12:00:00Z');
    // 10 follow-ups spread over months, none ever replied to → suppressed as no_engagement.
    const cust='2026-10-10T10:00:00Z';
    const many=Array.from({length:10}, (_, i)=>({step:6, kind:'reengage', variant:'A', sent_at:iso(T('2026-10-12T10:00:00Z')+i*7*D), replied_at:null}));
    const d=decide({lead:{LastCustomerMsgAt:cust}, now, sends:many, cfg:fv3Config({include_existing_leads:true, reengage_max:20})});
    assert.equal(d.status, 'stopped'); assert.equal(d.reason, 'no_engagement');
    // One reply anywhere in the history keeps outreach alive (falls through to the normal 30-day cap here).
    const withReply=many.map((s, i)=>i===0?{...s, replied_at:iso(T('2026-10-12T11:00:00Z'))}:s);
    assert.notEqual(decide({lead:{LastCustomerMsgAt:cust}, now, sends:withReply, cfg:fv3Config({include_existing_leads:true, reengage_max:20})}).reason, 'no_engagement');
    // If the customer writes back after the last send, it's a fresh signal — ladder resumes, not suppressed.
    const resumed=decide({lead:{LastCustomerMsgAt:'2027-01-09T10:00:00Z', CreatedAt:cust}, now, sends:many, cfg:fv3Config({include_existing_leads:true, reengage_max:20})});
    assert.notEqual(resumed.reason, 'no_engagement');
  });

  test('max_unanswered is configurable and off below its floor of history', ()=>{
    const now=T('2026-10-20T12:00:00Z');
    const cust='2026-10-10T10:00:00Z';
    const five=Array.from({length:5}, (_, i)=>({step:6, kind:'reengage', sent_at:iso(T('2026-10-11T10:00:00Z')+i*D), replied_at:null}));
    // Default 10 → five unanswered sends is not yet suppressed.
    assert.notEqual(decide({lead:{LastCustomerMsgAt:cust}, now, sends:five, cfg:fv3Config({include_existing_leads:true, lead_cap_30d:30})}).reason, 'no_engagement');
    // Tighten to 5 → suppressed.
    assert.equal(decide({lead:{LastCustomerMsgAt:cust}, now, sends:five, cfg:fv3Config({include_existing_leads:true, lead_cap_30d:30, max_unanswered:5})}).reason, 'no_engagement');
  });
});

test('quiet hours push to the morning; preferred hour needs real signal', ()=>{
  assert.equal(iso(fv3NextAllowedMs(T('2026-10-10T23:10:00Z'), 'UTC', 21, 9)), '2026-10-11T09:00:00.000Z');
  assert.equal(iso(fv3NextAllowedMs(T('2026-10-10T12:10:00Z'), 'UTC', 21, 9)), '2026-10-10T12:10:00.000Z');
  assert.equal(fv3PreferredHour({19:3}), 19);
  assert.equal(fv3PreferredHour({19:1, 8:1}), null);
  assert.equal(fv3PreferredHour('{}'), null);
});

test('a reply credits only the latest follow-up, and only inside the window', ()=>{
  const now=T('2026-10-10T12:00:00Z');
  const sends=[{id:1, sent_at:'2026-10-09T10:00:00Z'}, {id:2, sent_at:'2026-10-10T09:00:00Z'}];
  assert.equal(fv3AttributeReply(sends, now, 72).id, 2);
  assert.equal(fv3AttributeReply(sends, now, 2), null);
  assert.equal(fv3AttributeReply([{id:3, sent_at:'2026-10-10T09:00:00Z', replied_at:'2026-10-10T09:30:00Z'}], now, 72), null);
});

test('send errors map to an action', ()=>{
  assert.deepEqual(fv3ErrorAction(131049), {kind:'defer', hours:24});
  assert.equal(fv3ErrorAction(131050).kind, 'stop_marketing');
  assert.equal(fv3ErrorAction(190).kind, 'client_error');
  assert.equal(fv3ErrorAction(null, 'This lead has no conversation yet.').kind, 'skip');
  assert.equal(fv3ErrorAction(null, 'HTTP 502').kind, 'retry');
});

test('order counts only if placed around or after this conversation', ()=>{
  const l=lead();
  assert.equal(fv3OrderCounts({date:'2026-10-10'}, l), true);
  assert.equal(fv3OrderCounts({date:'2026-06-01'}, l), false);
  assert.equal(fv3OrderCounts(null, l), false);
});

test('template presets: variables never first/last, example per variable, params fill from the lead', ()=>{
  for(const kind of ['s3', 's4', 's5', 'reengage']){
    const p=fv3TemplatePreset(kind, {industry:'real_estate', businessName:'Acme Homes'});
    const vars=p.body.match(/\{\{\d\}\}/g);
    assert.equal(vars.length, p.params.length, kind);
    assert.equal(p.example.length, p.params.length, kind);
    assert.ok(!/^\s*\{\{/.test(p.body) && !/\}\}\s*\.?\s*$/.test(p.body), kind);
    assert.match(p.body, /STOP/);
  }
  assert.deepEqual(fv3TemplateParams(['name', 'business', 'interest'], {Name:'Asha K', InterestedProduct:''}, {client_name:'Acme\nHomes'}, 'travel'),
    ['Asha', 'Acme Homes', 'your trip plans']);
});

test('report: totals, per-step health, A/B, heatmap, best slot', ()=>{
  const rows=[];
  for(let i=0; i<20; i++) rows.push({lead_id:i, step:1, variant:i%2?'B':'A', sent_at:'2026-10-06T10:00:00Z', replied_at:i<6?'2026-10-06T19:00:00Z':null, converted_at:i<2?'2026-10-07T00:00:00Z':null, revenue:i<2?500:null, opted_out_at:i===19?'2026-10-06T11:00:00Z':null});
  rows.push({lead_id:99, step:6, kind:'reengage', variant:'A', sent_at:'2026-10-08T10:00:00Z'});
  const r=fv3BuildReport(rows, {tz:'UTC', now:T('2026-10-10T12:00:00Z'), weeks:2});
  assert.equal(r.totals.sent, 21); assert.equal(r.totals.replied, 6); assert.equal(r.totals.converted, 2); assert.equal(r.totals.revenue, 1000);
  assert.equal(r.totals.leads_reengaged, 6);
  const s1=r.steps.find(s=>s.step===1);
  assert.equal(s1.reply_rate, 30); assert.equal(s1.opt_out_rate, 5); assert.equal(s1.health, 'watch');
  assert.deepEqual(s1.variants.map(v=>v.variant), ['A', 'B']);
  assert.ok(r.steps.find(s=>s.step===6));
  assert.deepEqual(r.best_slot, {dow:2, hour:19, replies:6}); // Tuesday 19:00 UTC
  assert.equal(r.trend.reduce((a, w)=>a+w.sent, 0), 21);
});

// ── D1-backed runs ────────────────────────────────────────────────────────────────────────────────
function d1(db){
  return {prepare(sql){
    let args=[];
    const st={
      bind(...a){ args=a; return st; },
      async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
      async all(){ return {results:db.prepare(sql).all(...args)}; },
      async first(){ return db.prepare(sql).get(...args)||null; },
    };
    return st;
  }};
}
function freshDb(){
  const db=new DatabaseSync(':memory:');
  for(const f of ['0007_followup_engine.sql', '0047_followup_ladder.sql', '0048_followup_ladder_variants.sql', '0087_followup_send_failures.sql', '0114_followup_v3.sql'])
    db.exec(readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  return db;
}

describe('with D1', ()=>{
  let db, env, realFetch, graphCalls;
  const client={Id:42, client_name:'Acme', industry:'travel', chatwoot_base:'https://cw.test', chatwoot_account_id:1, chatwoot_token:'t', bot_config:JSON.stringify({timezone:'UTC'})};
  beforeEach(()=>{ db=freshDb(); env={DB:d1(db)}; realFetch=globalThis.fetch; graphCalls=[]; });
  afterEach(()=>{ globalThis.fetch=realFetch; });

  test('off by default; switching on records when, and only the first time', async ()=>{
    assert.equal(await fv3IsEnabled(env, 42), false);
    const s=await fv3SaveSettings(env, 42, {enabled:true, industry:'travel'});
    assert.equal(await fv3IsEnabled(env, 42), true);
    await fv3SaveSettings(env, 42, {enabled:false});
    const again=await fv3SaveSettings(env, 42, {enabled:true});
    assert.equal(again.enabled_at, s.enabled_at);
    const cfg=(await fv3SaveSettings(env, 42, {config:{min_gap_hours:999}})).cfg;
    assert.equal(cfg.min_gap_hours, 48);
  });

  test('inbound: credits only the latest send, marks an opt-out, learns the hour; no-op while V3 is off', async ()=>{
    const now=Date.now();
    db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at) VALUES (42,7,1,'A',?),(42,7,2,'A',?)`).run(iso(now-5*H), iso(now-H));
    assert.equal(await fv3OnInbound(env, client, 7, {}), false);
    await fv3SaveSettings(env, 42, {enabled:true});
    assert.equal(await fv3OnInbound(env, client, 7, {optOut:true, at:now}), true);
    const rows=db.prepare(`SELECT step, replied_at, opted_out_at FROM followup_sends ORDER BY step`).all();
    assert.equal(rows[0].replied_at, null);
    assert.ok(rows[1].replied_at); assert.ok(rows[1].opted_out_at);
    const st=db.prepare(`SELECT hours_json FROM followup_v3_leads WHERE lead_id=7`).get();
    assert.equal(JSON.parse(st.hours_json)[new Date(now).getUTCHours()], 1);
  });

  test('setup fills nudges 1-2, submits templates, attaches them once approved', async ()=>{
    const settings=await fv3SaveSettings(env, 42, {enabled:true, industry:'travel'});
    let approved=false;
    globalThis.fetch=async (url, opts={})=>{
      graphCalls.push({url:String(url), body:opts.body?JSON.parse(opts.body):null});
      if((opts.method||'GET')==='POST') return new Response(JSON.stringify({id:'1', status:'PENDING'}));
      const name=new URL(String(url)).searchParams.get('name');
      return new Response(JSON.stringify({data:[{name, status:approved?'APPROVED':'PENDING', language:'en'}]}));
    };
    const deps={metaCreds:()=>({waba_id:'W', wa_token:'tok', wa_phone_id:'P'}), ai:async()=>'Hey {name}, still keen on your trip?'};
    const rep=await fv3Setup(env, deps, client, settings);
    assert.equal(rep.session[1], 'created');
    const s1=db.prepare(`SELECT message, message_b FROM followup_ladder_steps WHERE client_id=42 AND step=1`).get();
    assert.match(s1.message, /\{name\}/); assert.equal(s1.message_b, 'Hey {name}, still keen on your trip?');
    const posts=graphCalls.filter(c=>c.body);
    assert.deepEqual(posts.map(c=>c.body.name), ['lv_followup_s3', 'lv_followup_s4', 'lv_followup_s5', 'lv_followup_reengage', 'lv_followup_i1', 'lv_followup_i2']);
    assert.equal(posts[0].body.category, 'MARKETING');
    assert.equal(db.prepare(`SELECT template_name FROM followup_ladder_steps WHERE client_id=42 AND step=3`).get().template_name, '');
    approved=true;
    await fv3Setup(env, deps, client, await fv3GetSettings(env, 42));
    const s3=db.prepare(`SELECT template_name, template_body_vars FROM followup_ladder_steps WHERE client_id=42 AND step=3`).get();
    assert.deepEqual({...s3}, {template_name:'lv_followup_s3', template_body_vars:3});
    // A merchant's own template choice is never overwritten.
    db.prepare(`UPDATE followup_ladder_steps SET template_name='my_tpl' WHERE client_id=42 AND step=4`).run();
    await fv3Setup(env, deps, client, await fv3GetSettings(env, 42));
    assert.equal(db.prepare(`SELECT template_name FROM followup_ladder_steps WHERE client_id=42 AND step=4`).get().template_name, 'my_tpl');
  });

  test('sweep: sends what is due, respects the daily cap, records status, defers on a Meta frequency hold', async ()=>{
    await fv3EnsureSchema(env);
    const now=Date.now();
    const settings=await fv3SaveSettings(env, 42, {enabled:true, industry:'travel', config:{quiet_start:0, quiet_end:0, warmup_cap:1, objection_branching:false}});
    db.prepare(`UPDATE followup_v3_settings SET maint_at=?, enabled_at=? WHERE client_id=42`).run(iso(now), iso(now-5*D));
    const ins=db.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, message, template_name, template_body_vars, updated_at) VALUES (42,?,?,?,?,?,?,?)`);
    ins.run(1, 'session', 1, 'Hi {name} about {product}', '', 0, iso(now));
    ins.run(3, 'template', 25, '', 'lv_followup_s3', 3, iso(now));
    db.prepare(`INSERT INTO followup_v3_templates (client_id, kind, name, status, params, submitted_at) VALUES (42,'s3','lv_followup_s3','APPROVED','["name","business","interest"]',?)`).run(iso(now));
    const leads=[
      {Id:1, Name:'Asha', Phone:'91900', Stage:'new', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-2*H)},   // nudge 1 due
      {Id:2, Name:'Ravi', Phone:'91901', Stage:'new', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-27*H)},  // template step 3 due
      {Id:3, Name:'Old', Phone:'91902', Stage:'new', CreatedAt:iso(now-40*D), LastCustomerMsgAt:iso(now-2*H)},   // came in before V3 — not enrolled
    ];
    globalThis.fetch=async url=>new Response(JSON.stringify({data:[{name:new URL(url).searchParams.get('name'),status:'APPROVED',language:'en_US'}]}));
    const sent=[];
    let fail=null;
    const deps={
      leadsTable:'L', ncFetch:async(e,path)=>new Response(JSON.stringify(/records\/\d+$/.test(path)?{...leads.find(l=>l.Id===Number(path.split('/').pop())),ClientId:42}:{list:leads})), ensureLeadsColumns:async()=>{},
      metaCreds:()=>({waba_id:'W', wa_token:'tok', wa_phone_id:'P'}),
      sendStep:async(env2, c, lead, step, stepCfg, opts)=>{
        if(fail){ const e=new Error('held'); e.code=fail; e.definiteFailure=true; throw e; }
        sent.push({lead:lead.Id, step, opts});
        db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at, v3, kind) VALUES (42,?,?,?,?,1,?)`).run(lead.Id, step, 'A', iso(now), opts.kind);
      },
    };
    let r=await fv3ProcessClient(env, deps, client, await fv3GetSettings(env, 42), {now});
    assert.equal(r.due, 2); assert.equal(r.sent, 1, 'warm-up cap of 1/day');
    assert.equal(sent[0].lead, 2, 'the longest-overdue goes first');
    assert.deepEqual(sent[0].opts.templateParams, ['Ravi', 'Acme', 'your trip plans']);
    const st=Object.fromEntries(db.prepare(`SELECT lead_id, status FROM followup_v3_leads`).all().map(x=>[x.lead_id, x.status]));
    assert.equal(st[1], 'due'); assert.equal(st[3], 'not_enrolled');
    // Cap lifted; Meta holds the next one → deferred a day and logged once with its code.
    db.prepare(`UPDATE followup_v3_settings SET config=? WHERE client_id=42`).run(JSON.stringify({...settings.cfg, warmup_cap:50}));
    fail=131049;
    r=await fv3ProcessClient(env, deps, client, await fv3GetSettings(env, 42), {now});
    const defer=db.prepare(`SELECT defer_until FROM followup_v3_leads WHERE lead_id=1`).get().defer_until;
    assert.ok(Date.parse(defer)>now+23*H);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_send_failures WHERE error_code=131049`).get().n, 1);
    fail=null;
    r=await fv3ProcessClient(env, deps, client, await fv3GetSettings(env, 42), {now});
    assert.equal(sent.length, 1, 'deferred lead not retried before its time');
  });
  test('proposal accounts: setup also submits the proposal templates; the sweep sends only the proposal template to a Proposal Sent lead', async ()=>{
    const gen={...client, industry:'general'};
    const settings=await fv3SaveSettings(env, 42, {enabled:true, industry:'general', config:{quiet_start:0, quiet_end:0, objection_branching:false}});
    globalThis.fetch=async (url, opts={})=>{
      graphCalls.push({url:String(url), body:opts.body?JSON.parse(opts.body):null});
      if((opts.method||'GET')==='POST') return new Response(JSON.stringify({id:'1', status:'PENDING'}));
      return new Response(JSON.stringify({data:[{name:new URL(String(url)).searchParams.get('name'), status:'APPROVED', language:'en'}]}));
    };
    const base={metaCreds:()=>({waba_id:'W', wa_token:'tok', wa_phone_id:'P'}), ai:async()=>null};
    await fv3Setup(env, {...base, proposalsOn:()=>false}, gen, settings);
    assert.ok(!graphCalls.some(c=>c.body?.name?.startsWith('lv_followup_p')), 'no proposal templates for accounts that do not send proposals');
    graphCalls=[];
    await fv3Setup(env, {...base, proposalsOn:()=>true}, gen, await fv3GetSettings(env, 42));
    // Proposal templates, plus the Proposal Sent stage's own re-engage (General has no other pipeline stages).
    assert.deepEqual(graphCalls.filter(c=>c.body).map(c=>c.body.name), ['lv_followup_p1', 'lv_followup_p2', 'lv_followup_p3', 'lv_followup_re_proposal_sent']);
    // Proposal templates never get attached to the normal ladder.
    assert.equal(db.prepare(`SELECT template_name FROM followup_ladder_steps WHERE client_id=42 AND step=1`).get().template_name||'', '');
    await fv3Setup(env, {...base, proposalsOn:()=>true}, gen, await fv3GetSettings(env, 42)); // poll → APPROVED
    assert.equal(db.prepare(`SELECT status FROM followup_v3_templates WHERE client_id=42 AND kind='p1'`).get().status, 'APPROVED');

    const now=Date.now();
    db.prepare(`UPDATE followup_v3_settings SET maint_at=?, enabled_at=? WHERE client_id=42`).run(iso(now), iso(now-5*D));
    const leads=[
      // Proposal sent 25h ago; the customer last wrote 2h before it → day-1 proposal template due.
      {Id:1, Name:'Asha K', Phone:'91900', Stage:'proposal_sent', CreatedAt:iso(now-60*D), LastCustomerMsgAt:iso(now-27*H), LastAgentMsgAt:iso(now-25*H)},
      // Same silence, normal stage → the normal ladder (session nudges expired, template step 3).
      {Id:2, Name:'Ravi', Phone:'91901', Stage:'new', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-27*H)},
    ];
    const sent=[];
    const deps={...base, proposalsOn:()=>true, leadsTable:'L', ensureLeadsColumns:async()=>{},
      ncFetch:async(e,path)=>new Response(JSON.stringify(/records\/\d+$/.test(path)?{...leads.find(l=>l.Id===Number(path.split('/').pop())),ClientId:42}:{list:leads})),
      proposals:async(e,cid,leadId)=>({1:{at:iso(now-25*H), title:'Solar Hot Water'}}),
      sendStep:async(env2, c, lead, step, stepCfg, opts)=>{ sent.push({lead:lead.Id, step, stepCfg, opts}); db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at, v3, kind) VALUES (42,?,?,?,?,1,?)`).run(lead.Id, step, 'A', iso(now), opts.kind); },
    };
    await fv3ProcessClient(env, deps, gen, await fv3GetSettings(env, 42), {now});
    const p=sent.find(x=>x.lead===1);
    assert.equal(p.step, 7); assert.equal(p.opts.kind, 'proposal'); assert.equal(p.stepCfg.template_name, 'lv_followup_p1');
    assert.deepEqual(p.opts.templateParams, ['Asha', 'Acme', 'our proposal "Solar Hot Water"']);
    assert.ok(!sent.some(x=>x.lead===1 && x.step<=6), 'no normal follow-up to a Proposal Sent lead');
  });
  test('re-engage per stage: setup submits one template per open stage; the sweep sends each lead its own stage\'s', async ()=>{
    const saas={...client, industry:'saas_digital_marketing'};
    const settings=await fv3SaveSettings(env, 42, {enabled:true, industry:'saas_digital_marketing', config:{quiet_start:0, quiet_end:0, objection_branching:false, include_existing_leads:true,
      stage_sequences:{negotiation:{reengage:{template_name:'my_nego', template_language:'en_US'}}}}});
    globalThis.fetch=async (url, opts={})=>{
      graphCalls.push({url:String(url), body:opts.body?JSON.parse(opts.body):null});
      if((opts.method||'GET')==='POST') return new Response(JSON.stringify({id:'1', status:'PENDING'}));
      const name=new URL(String(url)).searchParams.get('name');
      // my_nego is the merchant's own approved template with two variables.
      return new Response(JSON.stringify({data:[{name, status:'APPROVED', language:name==='my_nego'?'en_US':'en', components:[{type:'BODY', text:name==='my_nego'?'Hi {{1}}, {{2}} here.':'x'}]}]}));
    };
    const base={metaCreds:()=>({waba_id:'W', wa_token:'tok', wa_phone_id:'P'}), ai:async()=>null, proposalsOn:()=>true};
    await fv3Setup(env, base, saas, settings);
    const names=graphCalls.filter(c=>c.body).map(c=>c.body.name);
    assert.deepEqual(names.filter(n=>n.startsWith('lv_followup_re')), ['lv_followup_reengage', 'lv_followup_re_contacted', 'lv_followup_re_demo', 'lv_followup_re_proposal_sent'],
      'one per open stage — negotiation uses the merchant\'s own, so none is submitted for it');
    const demoBody=graphCalls.find(c=>c.body?.name==='lv_followup_re_demo').body.components[0].text;
    assert.match(demoBody, /complete the demo for \{\{3\}\}/);
    await fv3Setup(env, base, saas, await fv3GetSettings(env, 42)); // poll → APPROVED

    const now=Date.now();
    db.prepare(`UPDATE followup_v3_settings SET maint_at=?, enabled_at=? WHERE client_id=42`).run(iso(now), iso(now-90*D));
    // Ladder done long ago (no ladder steps set) → every lead is due its re-engage, 31 days after their last message.
    const old=iso(now-31*D);
    const leads=[
      {Id:1, Name:'Asha', Phone:'91900', Stage:'demo', CreatedAt:old, LastCustomerMsgAt:old},
      {Id:2, Name:'Ravi', Phone:'91901', Stage:'new', CreatedAt:old, LastCustomerMsgAt:old},
      {Id:3, Name:'Meera', Phone:'91902', Stage:'negotiation', CreatedAt:old, LastCustomerMsgAt:old},
    ];
    const sent=[];
    const deps={...base, leadsTable:'L', ensureLeadsColumns:async()=>{},
      ncFetch:async(e,path)=>new Response(JSON.stringify(/records\/\d+$/.test(path)?{...leads.find(l=>l.Id===Number(path.split('/').pop())),ClientId:42}:{list:leads})),
      sendStep:async(env2, c, lead, step, stepCfg, opts)=>{ sent.push({lead:lead.Id, step, stepCfg, opts}); db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at, v3, kind) VALUES (42,?,?,?,?,1,?)`).run(lead.Id, step, 'A', iso(now), opts.kind); },
    };
    await fv3ProcessClient(env, deps, saas, await fv3GetSettings(env, 42), {now});
    const by=Object.fromEntries(sent.map(x=>[x.lead, x]));
    assert.equal(by[1].step, 6); assert.equal(by[1].stepCfg.template_name, 'lv_followup_re_demo');
    assert.deepEqual(by[1].opts.templateParams, ['Asha', 'Acme', 'your enquiry']);
    assert.equal(by[2].stepCfg.template_name, 'lv_followup_reengage', '"new" keeps the generic re-engage');
    assert.equal(by[3].stepCfg.template_name, 'my_nego');
    assert.equal(by[3].stepCfg.template_language, 'en_US');
    assert.deepEqual(by[3].opts.templateParams, ['Meera', 'Acme'], 'own template sent with exactly its two variables');
  });
  test('sweep asks NocoDB only for columns the leads table has (an unknown field fails the whole read)', async ()=>{
    await fv3EnsureSchema(env);
    const now=Date.now();
    await fv3SaveSettings(env, 42, {enabled:true, config:{quiet_start:0, quiet_end:0, objection_branching:false}});
    db.prepare(`UPDATE followup_v3_settings SET maint_at=?, enabled_at=? WHERE client_id=42`).run(iso(now), iso(now-5*D));
    db.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, message, updated_at) VALUES (42,1,'session',1,'Hi {name}',?)`).run(iso(now));
    const columns=['Id', 'Name', 'Phone', 'Stage', 'OptOut', 'ClientId', 'CreatedAt', 'LastCustomerMsgAt', 'ConversationID'];
    const leads=[{Id:7, Name:'Mia', Stage:'new', CreatedAt:iso(now-D), LastCustomerMsgAt:iso(now-2*H)}];
    const deps={
      leadsTable:'L', ensureLeadsColumns:async()=>{}, leadColumns:async()=>columns,
      ncFetch:async(env2, path)=>{
        if(/records\/\d+$/.test(path)) return new Response(JSON.stringify({...leads[0],ClientId:42}));
        const fields=decodeURIComponent(new URL('http://x/'+path).searchParams.get('fields')||'').split(',');
        if(fields.some(f=>!columns.includes(f))) return new Response('{"msg":"Field not found"}', {status:404});
        return new Response(JSON.stringify({list:leads}));
      },
      sendStep:async()=>{},
    };
    const r=await fv3ProcessClient(env, deps, client, await fv3GetSettings(env, 42), {now});
    assert.equal(r.sent, 1);
    assert.equal(db.prepare(`SELECT status FROM followup_v3_leads WHERE lead_id=7`).get().status, 'due');
    // A read that still fails is reported, not silently treated as "no leads".
    deps.leadColumns=async()=>null;
    await assert.rejects(fv3ProcessClient(env, deps, client, await fv3GetSettings(env, 42), {now}), /NocoDB 404/);
    assert.deepEqual(fv3LeadFields(['Name']), ['Id', 'Name']);
  });
  test('run now (Leads opened): sends what is due, at most once per 2 minutes, never alongside another sweep', async ()=>{
    await fv3EnsureSchema(env);
    const now=Date.now();
    await fv3SaveSettings(env, 42, {enabled:true, config:{quiet_start:0, quiet_end:0, objection_branching:false}});
    db.prepare(`UPDATE followup_v3_settings SET maint_at=?, enabled_at=? WHERE client_id=42`).run(iso(now), iso(now-5*D));
    db.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, message, updated_at) VALUES (42,1,'session',1,'Hi {name}',?)`).run(iso(now));
    const leads=[{Id:8, Name:'Zed', Stage:'new', CreatedAt:iso(now-D), LastCustomerMsgAt:iso(now-2*H)}];
    let sends=0;
    const deps={leadsTable:'L', ensureLeadsColumns:async()=>{}, ncFetch:async(e,path)=>new Response(JSON.stringify(/records\/\d+$/.test(path)?{...leads.find(l=>l.Id===Number(path.split('/').pop())),ClientId:42}:{list:leads})),
      sendStep:async(e, c, lead, step)=>{ sends++; db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at, v3) VALUES (42,?,?,'A',?,1)`).run(lead.Id, step, iso(now)); }};
    const s=await fv3GetSettings(env, 42);
    assert.equal((await fv3RunClient(env, deps, client, s, {now, minGapMs:120000})).sent, 1);
    assert.equal((await fv3RunClient(env, deps, client, s, {now:now+60000, minGapMs:120000})).skipped, 'recent');
    // A sweep still holding the lock blocks a second one, even past the gap.
    db.prepare(`UPDATE followup_v3_settings SET sweep_lock_until=? WHERE client_id=42`).run(iso(now+10*60000));
    assert.equal((await fv3RunClient(env, deps, client, s, {now:now+3*60000})).skipped, 'recent');
    db.prepare(`UPDATE followup_v3_settings SET sweep_lock_until=NULL WHERE client_id=42`).run();
    await fv3RunClient(env, deps, client, s, {now:now+3*60000});
    assert.equal(sends, 1, 'nothing new was due');
    assert.equal(db.prepare(`SELECT sweep_lock_until FROM followup_v3_settings WHERE client_id=42`).get().sweep_lock_until, null, 'lock released');
  });
  async function fixture(){
    const now=Date.now();
    await fv3SaveSettings(env,42,{enabled:true,config:{quiet_start:0,quiet_end:0,objection_branching:false,weekly_digest:false}});
    db.prepare(`UPDATE followup_v3_settings SET maint_at=?,enabled_at=? WHERE client_id=42`).run(iso(now),iso(now-5*D));
    db.prepare(`INSERT INTO followup_ladder_steps (client_id,step,type,hours,message,updated_at) VALUES (42,1,'session',1,'Hello {name}',?)`).run(iso(now));
    const l={Id:7,ClientId:42,Name:'Test',Stage:'new',CreatedAt:iso(now-D),LastCustomerMsgAt:iso(now-2*H)};
    let count=0;
    const deps={leadsTable:'L',ncFetch:async(e,path)=>new Response(JSON.stringify(/records\/\d+$/.test(path)?l:{list:[l]})),sendStep:async()=>{count++;}};
    return {now,l,deps,count:()=>count,settings:()=>fv3GetSettings(env,42)};
  }
  test('preview evaluates leads with no sends, template setup, state writes, or send claims',async()=>{
    const f=await fixture();
    f.deps.ai=()=>{throw new Error('Preview must not generate messages');};
    const before=db.prepare(`SELECT COUNT(*) n FROM followup_v3_leads`).get().n;
    const r=await fv3ProcessClient(env,f.deps,client,await f.settings(),{preview:true});
    assert.equal(r.checked,1);assert.equal(r.due,1);assert.equal(r.sent,0);assert.equal(f.count(),0);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_v3_leads`).get().n,before);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_v3_jobs`).get().n,0);
  });
  test('fresh customer reply or opt-out between evaluation and sending cancels the send',async()=>{
    const f=await fixture();const get=f.deps.ncFetch;
    f.deps.ncFetch=async(e,path)=>/records\/\d+$/.test(path)?new Response(JSON.stringify({...f.l,OptOut:'Yes'})):get(e,path);
    await fv3ProcessClient(env,f.deps,client,await f.settings());assert.equal(f.count(),0);
    f.deps.ncFetch=async(e,path)=>/records\/\d+$/.test(path)?new Response(JSON.stringify({...f.l,LastCustomerMsgAt:iso(Date.now())})):get(e,path);
    await fv3ProcessClient(env,f.deps,client,await f.settings());assert.equal(f.count(),0);
  });
  test('atomic claim prevents duplicate send even when send-history persistence was lost',async()=>{
    const f=await fixture();
    await fv3ProcessClient(env,f.deps,client,await f.settings());
    await fv3ProcessClient(env,f.deps,client,await f.settings());assert.equal(f.count(),1);
  });
  test('ambiguous timeout holds the lead instead of automatically sending again',async()=>{
    const f=await fixture();let attempts=0;
    f.deps.sendStep=async()=>{attempts++;throw new Error('Connection timed out');};
    await fv3ProcessClient(env,f.deps,client,await f.settings());
    const r=await fv3ProcessClient(env,f.deps,client,await f.settings());
    assert.equal(attempts,1);assert.equal(r.reasons.delivery_unknown,1);
    assert.equal(db.prepare(`SELECT status FROM followup_v3_jobs`).get().status,'uncertain');
  });
  test('failed lead reads are visible in health and never reported as successful runs',async()=>{
    const f=await fixture();f.deps.ncFetch=async()=>new Response('Unavailable',{status:503});
    await assert.rejects(fv3RunClient(env,f.deps,client,await f.settings()),/NocoDB 503/);
    let h=fv3Health(await f.settings());assert.equal(h.status,'failed');assert.match(h.error,/503/);assert.equal(h.last_success_at,null);
    f.deps.ncFetch=async()=>new Response(JSON.stringify({list:[]}));
    await fv3RunClient(env,f.deps,client,await f.settings(),{now:Date.now()+1});h=fv3Health(await f.settings());
    assert.equal(h.status,'healthy');assert.equal(h.error,null);assert.ok(h.last_success_at);
    assert.equal(fv3Health(await f.settings(),Date.now()+31*60000).status,'delayed');
  });
  test('delivery callbacks are idempotent and cannot downgrade read receipts',async()=>{
    await fv3EnsureSchema(env);
    db.prepare(`INSERT INTO followup_sends (client_id,lead_id,step,variant,sent_at,provider_message_id) VALUES (42,7,1,'A',?,'wamid.123')`).run(iso(Date.now()));
    const event=status=>({entry:[{changes:[{value:{statuses:[{id:'wamid.123',status,timestamp:String(Math.floor(Date.now()/1000))}]}}]}]});
    await fv3DeliveryStatus(env,event('read'));await fv3DeliveryStatus(env,event('sent'));await fv3DeliveryStatus(env,event('delivered'));
    const row=db.prepare(`SELECT * FROM followup_sends`).get();assert.equal(row.delivery_status,'read');assert.ok(row.read_at);assert.ok(row.delivered_at);
    await fv3DeliveryStatus(env,{entry:[{changes:[{value:{statuses:[{id:'unknown',status:'failed',timestamp:'1'}]}}]}]});
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_sends`).get().n,1);
  });
  test('status write failure aborts the run before any send',async()=>{
    const f=await fixture();const original=env.DB.prepare;
    env.DB.prepare=function(sql){if(sql.startsWith('INSERT INTO followup_v3_leads')) return {bind(){return this;},async run(){throw new Error('D1 write failed');}};return original.call(this,sql);};
    await assert.rejects(fv3RunClient(env,f.deps,client,await f.settings()),/D1 write failed/);assert.equal(f.count(),0);
    assert.equal(fv3Health(await f.settings()).status,'failed');
  });

});


test('stage sequences override wording while preserving exit rules and session expiry',()=>{
  const custom=fv3Config({stage_sequences:{quote_sent:{1:{message:'Questions about the quote?',hours:3},3:{template_name:'quote_day1',template_language:'en_US'}}}});
  const l=lead({Stage:'quote_sent'}),effective=fv3StepsForLead(steps,custom,l);
  assert.equal(effective[1].message,'Questions about the quote?');assert.equal(effective[1].message_b,'');assert.equal(effective[3].template_name,'quote_day1');
  const d=fv3Decide({lead:l,steps,cfg:custom,now:T('2026-10-11T12:00:00Z'),tz:'UTC'});
  assert.equal(d.steps[0].state,'expired');assert.equal(d.next.step,3);
  assert.equal(fv3Decide({lead:{...l,Handover:'Yes'},steps,cfg:custom,now:T('2026-10-11T12:00:00Z')}).status,'human');
});

// Proposal track: a lead at "Proposal Sent" gets only the proposal templates (day 1/3/7 after the
// proposal), never the normal ladder or re-engage.
import {FV3_PROPOSAL_STAGE, FV3_PROPOSAL_STEPS, fv3ProposalTemplates} from './followup-v3.js';
describe('proposal follow-ups', ()=>{
  const TPL={7:{name:'lv_followup_p1', language:'en', params:'["name","business","proposal"]'}, 8:{name:'lv_followup_p2', language:'en'}, 9:{name:'lv_followup_p3', language:'en'}};
  const PROP={at:'2026-10-12T10:00:00Z', title:'Solar Hot Water'};
  // Customer last wrote on the 10th; the team sent the proposal on the 12th (LastAgentMsgAt = then).
  const pLead={Stage:FV3_PROPOSAL_STAGE, LastAgentMsgAt:'2026-10-12T10:00:30Z'};
  const pd=(o={})=>fv3Decide({lead:lead({...pLead, ...o.lead}), steps, cfg:o.cfg||cfg, state:null, sends:o.sends||[], enabledAt:ENABLED, now:o.now, tz:'UTC',
    reengageReady:o.reengageReady??true, reengageStage:'Proposal Sent', proposal:o.proposal===undefined?PROP:o.proposal, proposalTemplates:o.tpl||TPL});

  test('day 1 after the proposal, not the normal nudges — the proposal itself is not "your team replied"', ()=>{
    let d=pd({now:T('2026-10-12T12:00:00Z')});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.step, 7); assert.equal(d.next.kind, 'proposal');
    assert.equal(d.next.due_at, '2026-10-13T10:00:00.000Z');
    assert.deepEqual(d.steps.map(s=>s.step), [7, 8, 9]);
    d=pd({now:T('2026-10-13T10:05:00Z')});
    assert.equal(d.status, 'due'); assert.equal(d.next.step, 7); assert.equal(d.cycle, '2026-10-12T10:00:00.000Z');
  });

  test('day 3 and day 7 follow; then the Proposal Sent stage\'s own re-engage', ()=>{
    const s7={step:7, kind:'proposal', sent_at:'2026-10-13T10:05:00Z'};
    let d=pd({sends:[s7], now:T('2026-10-14T10:00:00Z')});
    assert.equal(d.next.step, 8); assert.equal(d.next.due_at, '2026-10-15T10:00:00.000Z');
    const s8={step:8, kind:'proposal', sent_at:'2026-10-15T10:00:00Z'};
    d=pd({sends:[s7, s8], now:T('2026-10-18T10:00:00Z')});
    assert.equal(d.next.step, 9); assert.equal(d.next.due_at, '2026-10-19T10:00:00.000Z');
    const s9={step:9, kind:'proposal', sent_at:'2026-10-19T10:00:00Z'};
    // 30 days (reengage_after_days) after the proposal: the stage's re-engage, never the normal ladder.
    d=pd({sends:[s7, s8, s9], now:T('2026-11-11T11:00:00Z')});
    assert.equal(d.status, 'due'); assert.equal(d.next.step, 6); assert.equal(d.next.kind, 'reengage');
    assert.equal(d.next.label, 'Re-engage · Proposal Sent'); assert.equal(d.next.due_at, '2026-11-11T10:00:00.000Z');
    assert.match(d.text, /re-engage message for "Proposal Sent"/i);
    assert.deepEqual(d.steps.map(x=>x.step), [7, 8, 9]);
    // Its template not approved yet → waits (no other stage's template is used).
    d=pd({sends:[s7, s8, s9], now:T('2026-11-30T10:00:00Z'), reengageReady:false});
    assert.equal(d.status, 'completed'); assert.equal(d.reason, 'proposal_done');
    assert.match(d.text, /re-engage for "Proposal Sent" starts once its template is approved/);
    // Both re-engages used → done.
    const re=[{step:6, kind:'reengage', sent_at:'2026-11-11T10:00:00Z'}, {step:6, kind:'reengage', sent_at:'2026-12-11T10:00:00Z'}];
    d=pd({sends:[s7, s8, s9, ...re], now:T('2027-02-01T10:00:00Z')});
    assert.equal(d.reason, 'proposal_done');
  });

  test('a customer reply after the proposal restarts the proposal track from that reply', ()=>{
    const d=pd({lead:{LastCustomerMsgAt:'2026-10-13T08:00:00Z'}, sends:[{step:7, kind:'proposal', sent_at:'2026-10-13T07:00:00Z'}], now:T('2026-10-13T09:00:00Z')});
    assert.equal(d.next.step, 7); assert.equal(d.next.due_at, '2026-10-14T09:00:00.000Z'); // 08:00 is inside quiet hours
  });

  test('waits for its template; can be switched off; leads from before V3 are still enrolled', ()=>{
    let d=pd({tpl:{}, now:T('2026-10-13T11:00:00Z')});
    assert.equal(d.status, 'waiting_template'); assert.equal(d.reason, 'proposal_template_pending');
    d=pd({cfg:fv3Config({proposal_followups:false}), now:T('2026-10-13T11:00:00Z')});
    assert.equal(d.status, 'stopped'); assert.equal(d.reason, 'proposal_off');
    d=pd({lead:{CreatedAt:'2026-09-01T00:00:00Z'}, now:T('2026-10-13T11:00:00Z')});
    assert.equal(d.status, 'due');
  });

  test('a team message after the proposal still holds it; won still ends it', ()=>{
    let d=pd({lead:{LastAgentMsgAt:'2026-10-12T15:00:00Z'}, now:T('2026-10-13T11:00:00Z')});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.due_at, '2026-10-13T15:00:00.000Z');
    d=pd({lead:{Stage:'won'}, now:T('2026-10-13T11:00:00Z')});
    assert.equal(d.reason, 'won');
  });

  test('proposal templates: bodies, params with the proposal title, approved ones by step', ()=>{
    const p=fv3TemplatePreset('p1', {businessName:'Sunrise Solar'});
    assert.match(p.body, /Did you get a chance to go through \{\{3\}\}/);
    assert.deepEqual(p.params, ['name', 'business', 'proposal']);
    assert.match(p.body, /Reply STOP to opt out\.$/);
    assert.deepEqual(fv3TemplateParams(p.params, {Name:'Asha K', ProposalTitle:'Solar Hot Water'}, {client_name:'Sunrise Solar'}, 'general'),
      ['Asha', 'Sunrise Solar', 'our proposal "Solar Hot Water"']);
    assert.deepEqual(fv3TemplateParams(p.params, {Name:''}, {}, 'general'), ['there', 'our team', 'the proposal']);
    assert.deepEqual(Object.keys(fv3ProposalTemplates([{kind:'p1', status:'APPROVED'}, {kind:'p2', status:'PENDING'}, {kind:'s3', status:'APPROVED'}])), ['7']);
    assert.equal(FV3_PROPOSAL_STEPS[9].label, 'Proposal · day 7');
  });
});

// Re-engage per stage: every open pipeline stage has its own re-engage template.
import {fv3PipelineStages, fv3StageReengagePreset, fv3ReengageFor, fv3ReengageKind, fv3StageConfig} from './followup-v3.js';
describe('re-engage per stage', ()=>{
  test('the account\'s open stages: industry defaults, a customised pipeline, Proposal Sent for proposal accounts', ()=>{
    assert.deepEqual(fv3PipelineStages({industry:'real_estate'}).map(s=>s.id), ['contacted', 'site_visit', 'negotiation', 'booking']);
    assert.deepEqual(fv3PipelineStages({industry:'general'}), []);
    assert.deepEqual(fv3PipelineStages({industry:'general'}, {proposals:true}), [{id:'proposal_sent', label:'Proposal Sent'}]);
    const custom={industry:'general', flow_json:JSON.stringify({pipeline:[{id:'new', label:'New'}, {id:'site_visit', label:'Showroom Visit'}, {id:'won', label:'Won'}, {id:'kyc docs', label:''}], labels:{site_visit:'Showroom visit'}})};
    assert.deepEqual(fv3PipelineStages(custom, {proposals:true}), [{id:'site_visit', label:'Showroom visit'}, {id:'kyc docs', label:'Kyc Docs'}, {id:'proposal_sent', label:'Proposal Sent'}]);
    assert.equal(fv3ReengageKind('kyc docs'), 're_kyc_docs');
  });

  test('each stage gets its own wording; all are valid Meta template bodies', ()=>{
    const stages=[['contacted', 'Contacted'], ['quote_sent', 'Quote Sent'], ['proposal_sent', 'Proposal Sent'], ['site_visit', 'Site Visit'], ['test_drive', 'Test Drive'],
      ['negotiation', 'Negotiation'], ['fee_pending', 'Fee Pending'], ['documents_pending', 'Documents Pending'], ['custom_x', 'Waiting On Board']];
    const presets=stages.map(([id, l])=>fv3StageReengagePreset(id, l, {businessName:'Acme'}));
    assert.equal(new Set(presets.map(p=>p.body)).size, stages.length, 'no two stages share a body');
    for(const p of presets){
      assert.match(p.body, /^Hi |^Hello /); assert.match(p.body, /Reply STOP to opt out\.$/);
      assert.equal(p.params.length, 3); assert.equal(p.example.length, 3);
      assert.match(p.body, /\{\{1\}\}.*\{\{2\}\}.*\{\{3\}\}/s);
    }
    assert.match(presets[1].body, /sent you a quotation for \{\{3\}\}/);
    assert.deepEqual(presets[2].params, ['name', 'business', 'proposal']);
    assert.match(presets[3].body, /complete the site visit for/);
    assert.match(presets[4].body, /complete the test drive for/);
    assert.match(presets[6].body, /your fee pending with/);
    assert.match(presets[8].body, /still at the waiting on board step/);
    assert.equal(presets[1].kind, 're_quote_sent');
  });

  test('which template a lead gets: own pick, else its stage\'s (waits if not approved), else generic for new / unlisted stages', ()=>{
    const stages=[{id:'quote_sent', label:'Quote Sent'}, {id:'negotiation', label:'Negotiation'}];
    const templates=[{kind:'reengage', name:'lv_followup_reengage', status:'APPROVED'}, {kind:'re_quote_sent', name:'lv_followup_re_quote_sent', status:'APPROVED'},
      {kind:'re_negotiation', name:'lv_followup_re_negotiation', status:'PENDING'}];
    const cfg2=fv3Config({stage_sequences:{negotiation:{reengage:{template_name:'my_nego', template_language:'en_US'}}}});
    assert.equal(fv3ReengageFor('quote_sent', {templates, cfg, stages}).template.name, 'lv_followup_re_quote_sent');
    assert.equal(fv3ReengageFor('negotiation', {templates, cfg, stages}).template, null, 'never another stage\'s template');
    assert.equal(fv3ReengageFor('negotiation', {templates, cfg, stages}).stageLabel, 'Negotiation');
    assert.deepEqual(fv3ReengageFor('negotiation', {templates, cfg:cfg2, stages}).template, {name:'my_nego', language:'en_US', own:true});
    assert.equal(fv3ReengageFor('new', {templates, cfg, stages}).template.name, 'lv_followup_reengage');
    assert.equal(fv3ReengageFor('qual_2', {templates, cfg, stages}).template.name, 'lv_followup_reengage');
    // The stage editor's re-engage pick survives config cleaning; blank means automatic.
    assert.deepEqual(fv3StageConfig({negotiation:{reengage:{template_name:' my_nego '}}, quote_sent:{reengage:{template_name:''}}}),
      {negotiation:{reengage:{template_name:'my_nego', template_language:'en'}}, quote_sent:{}});
  });
});

// Meeting track: a lead at "Meeting Scheduled" gets nothing before the meeting, then the after-meeting
// templates (day 1/3 after it), then its stage's re-engage — never the normal ladder.
import {FV3_MEETING_STAGE, FV3_MEETING_STEPS, fv3TrackTemplates} from './followup-v3.js';
describe('meeting follow-ups', ()=>{
  const TPL={10:{name:'lv_followup_m1', language:'en'}, 11:{name:'lv_followup_m2', language:'en'}};
  const MTG={state:'scheduled', start_at:'2026-10-14T10:00:00Z', end_at:'2026-10-14T10:30:00Z', outcome:null};
  // Customer last wrote on the 10th; the agent shared the meeting on the 12th.
  const mLead={Stage:FV3_MEETING_STAGE, LastAgentMsgAt:'2026-10-12T09:00:00Z'};
  const md=(o={})=>fv3Decide({lead:lead({...mLead, ...o.lead}), steps, cfg:o.cfg||cfg, state:null, sends:o.sends||[], enabledAt:ENABLED, now:o.now, tz:'UTC',
    reengageReady:o.reengageReady??true, reengageStage:'Meeting Scheduled', meeting:o.meeting===undefined?MTG:o.meeting, trackTemplates:o.tpl||TPL, hasMeeting:o.hasMeeting??true});

  test('nothing before the meeting (reminders come from the meetings module), no normal nudges', ()=>{
    for(const now of ['2026-10-12T12:00:00Z', '2026-10-14T10:45:00Z']){
      const d=md({now:T(now)});
      assert.equal(d.status, 'meeting'); assert.equal(d.reason, 'meeting_booked');
      assert.deepEqual(d.steps.map(s=>s.step), [10, 11]);
    }
  });

  test('day 1 and day 3 after the meeting, then the stage re-engage', ()=>{
    // "Completed" by the cron, no outcome logged yet — the after-meeting track runs.
    const held={...MTG, state:'awaiting_outcome'};
    let d=md({meeting:held, now:T('2026-10-15T09:00:00Z')});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.step, 10); assert.equal(d.next.kind, 'meeting');
    assert.equal(d.next.due_at, '2026-10-15T10:30:00.000Z');
    d=md({meeting:held, now:T('2026-10-15T10:31:00Z')});
    assert.equal(d.status, 'due'); assert.equal(d.cycle, '2026-10-14T10:30:00.000Z');
    const s10={step:10, kind:'meeting', sent_at:'2026-10-15T10:31:00Z'};
    d=md({meeting:held, sends:[s10], now:T('2026-10-16T10:00:00Z')});
    assert.equal(d.next.step, 11); assert.equal(d.next.due_at, '2026-10-17T10:30:00.000Z');
    const s11={step:11, kind:'meeting', sent_at:'2026-10-17T10:30:00Z'};
    d=md({meeting:held, sends:[s10, s11], now:T('2026-11-14T11:00:00Z')});
    assert.equal(d.next.kind, 'reengage'); assert.equal(d.next.label, 'Re-engage · Meeting Scheduled');
    d=md({meeting:held, sends:[s10, s11], now:T('2026-11-14T11:00:00Z'), reengageReady:false});
    assert.equal(d.reason, 'after_meeting_done');
  });

  test('a customer reply after the meeting restarts it; not interested ends it; it can be switched off', ()=>{
    const held={...MTG, state:'awaiting_outcome'};
    let d=md({meeting:held, lead:{LastCustomerMsgAt:'2026-10-15T12:00:00Z'}, now:T('2026-10-15T13:00:00Z')});
    assert.equal(d.next.due_at, '2026-10-16T12:00:00.000Z');
    d=md({meeting:{...held, state:'done', outcome:'not_interested'}, now:T('2026-10-16T13:00:00Z')});
    assert.equal(d.status, 'stopped'); assert.equal(d.reason, 'closed');
    d=md({meeting:held, cfg:fv3Config({meeting_followups:false}), now:T('2026-10-16T13:00:00Z')});
    assert.equal(d.reason, 'after_meeting_off');
    d=md({meeting:held, tpl:{}, now:T('2026-10-16T13:00:00Z')});
    assert.equal(d.reason, 'after_meeting_template_pending');
  });

  test('a time agreed but not fixed yet still holds; other stages keep the old meeting hold', ()=>{
    assert.equal(md({meeting:{state:'pending'}, now:T('2026-10-20T13:00:00Z')}).reason, 'meeting_booked');
    const d=fv3Decide({lead:lead({Stage:'qualified'}), steps, cfg, sends:[], enabledAt:ENABLED, now:T('2026-10-10T12:00:00Z'), tz:'UTC', hasMeeting:true});
    assert.equal(d.reason, 'meeting_booked');
  });

  test('after-meeting templates and the stage list', ()=>{
    const p=fv3TemplatePreset('m1', {businessName:'Acme'});
    assert.match(p.body, /thank you for your time with \{\{2\}\}/); assert.match(p.body, /Reply STOP to opt out\.$/);
    assert.deepEqual(Object.keys(fv3TrackTemplates([{kind:'m1', status:'APPROVED'}, {kind:'p1', status:'APPROVED'}, {kind:'m2', status:'PENDING'}])), ['7', '10']);
    assert.deepEqual(fv3PipelineStages({industry:'general'}, {proposals:true, meetings:true}).map(s=>s.id), ['meeting_scheduled', 'proposal_sent']);
    assert.match(fv3StageReengagePreset('meeting_scheduled', 'Meeting Scheduled').body, /thank you again for your time/);
    assert.equal(FV3_MEETING_STEPS[11].label, 'After meeting · day 3');
  });
});

// ── Stage ladder: a reply to a follow-up moves the lead up a stage, and the next cycle is that stage's ──
import {fv3NextStage, fv3StageLadderPreset, fv3StageLadderSteps, fv3LadderStages, fv3StageLadderKind} from './followup-v3.js';
describe('stage ladder', ()=>{
  const saas={Id:42, client_name:'Acme', industry:'saas_digital_marketing', bot_config:JSON.stringify({timezone:'UTC'})};
  test('next stage: one step up the pipeline, never into a stage track, a closed stage or out of a bot-flow step', ()=>{
    assert.deepEqual(fv3NextStage(saas, 'new'), {id:'contacted', label:'Contacted'});
    assert.deepEqual(fv3NextStage(saas, ''), {id:'contacted', label:'Contacted'});
    assert.deepEqual(fv3NextStage(saas, 'contacted'), {id:'demo', label:'Demo'});
    assert.equal(fv3NextStage(saas, 'demo'), null, 'Proposal Sent needs a real proposal');
    assert.deepEqual(fv3NextStage(saas, 'proposal_sent'), {id:'negotiation', label:'Negotiation'});
    assert.equal(fv3NextStage(saas, 'negotiation'), null, 'last open stage');
    assert.equal(fv3NextStage(saas, 'won'), null);
    assert.equal(fv3NextStage(saas, 'human_handover'), null);
    assert.equal(fv3NextStage(saas, 'ask_budget'), null, 'bot-flow step is left alone');
    assert.equal(fv3NextStage({industry:'travel'}, 'new'), null, 'no pipeline, no move');
    const custom={flow_json:JSON.stringify({pipeline:[{id:'new'}, {id:'warm', label:'Warm lead'}, {id:'hot'}, {id:'won'}]})};
    assert.deepEqual(fv3NextStage(custom, 'new'), {id:'warm', label:'Warm lead'});
    assert.deepEqual(fv3NextStage(custom, 'warm'), {id:'hot', label:'Hot'});
    assert.equal(fv3NextStage(custom, 'hot'), null);
  });
  test('presets: one per stage and day, Meta-safe, worded for the stage', ()=>{
    const stages=fv3LadderStages(saas);
    assert.deepEqual(stages.map(s=>s.id), ['contacted', 'demo', 'negotiation']);
    const all=stages.flatMap(st=>[3, 4, 5].map(s=>fv3StageLadderPreset(st.id, st.label, s, {businessName:'Acme'})));
    assert.equal(new Set(all.map(p=>p.body)).size, all.length, 'no two bodies alike');
    for(const p of all){
      assert.match(p.kind, /^s[345]_/);
      assert.ok(!p.body.trim().startsWith('{{') && !p.body.trim().endsWith('}}'));
      assert.match(p.body, /Reply STOP to opt out\.$/);
      assert.deepEqual(p.params, ['name', 'business', 'interest']);
    }
    assert.match(fv3StageLadderPreset('demo', 'Demo', 3).body, /time for the demo for \{\{3\}\}/);
    assert.match(fv3StageLadderPreset('contacted', 'Contacted', 3).body, /now at the contacted stage/);
  });
  test('steps: stage template once approved, generic until then; nudges reworded; merchant overrides win', ()=>{
    const cfg2=fv3Config({});
    const stages=fv3LadderStages(saas);
    const templates=[{kind:fv3StageLadderKind('demo', 3), name:'lv_followup_s3_demo', language:'en', status:'APPROVED', params:'["name","business","interest"]'},
      {kind:fv3StageLadderKind('demo', 4), name:'lv_followup_s4_demo', language:'en', status:'PENDING', params:'[]'}];
    const out=fv3StageLadderSteps(steps, cfg2, {Stage:'demo'}, {templates, stages});
    assert.equal(out[3].template_name, 'lv_followup_s3_demo'); assert.equal(out[3].template_body_vars, 3);
    assert.equal(out[4].template_name, 'tpl4', 'pending → generic meanwhile');
    assert.match(out[1].message, /time for the demo/); assert.equal(out[1].message_b, '');
    assert.equal(fv3StageLadderSteps(steps, cfg2, {Stage:'new'}, {templates, stages}), steps, 'new keeps the generic ladder');
    assert.equal(fv3StageLadderSteps(steps, fv3Config({stage_ladder:false}), {Stage:'demo'}, {templates, stages}), steps);
    const own=fv3Config({stage_sequences:{demo:{1:{message:'Mine {name}', hours:2}, 3:{template_name:'my3'}}}});
    const o2=fv3StageLadderSteps(steps, own, {Stage:'demo'}, {templates, stages});
    assert.equal(o2[1].message, 'Hi {name}, A1', 'left for fv3StepsForLead to apply the merchant\'s own');
    assert.equal(o2[3].template_name, 'tpl3');
  });
  test('inbound: a reply to a follow-up moves the lead up once; not when the bot already moved it or on STOP', async ()=>{
    const db=freshDb(); const env={DB:d1(db)};
    await fv3SaveSettings(env, 42, {enabled:true});
    const now=Date.now();
    db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at) VALUES (42,7,1,'A',?)`).run(iso(now-H));
    const moves=[];
    const advanceStage=async to=>{ moves.push(to); };
    await fv3OnInbound(env, saas, 7, {at:now, stage:'new', stageChanged:true, advanceStage});
    assert.deepEqual(moves, [], 'bot changed the stage this turn');
    db.prepare(`UPDATE followup_sends SET replied_at=NULL`).run();
    await fv3OnInbound(env, saas, 7, {at:now, stage:'new', optOut:true, advanceStage});
    assert.deepEqual(moves, []);
    db.prepare(`UPDATE followup_sends SET replied_at=NULL`).run();
    await fv3OnInbound(env, saas, 7, {at:now, stage:'new', advanceStage});
    assert.deepEqual(moves, ['contacted']);
    await fv3OnInbound(env, saas, 7, {at:now+60000, stage:'contacted', advanceStage});
    assert.deepEqual(moves, ['contacted'], 'a second message is not another reply to that follow-up');
    db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at) VALUES (42,7,3,'A',?)`).run(iso(now+2*H));
    await fv3SaveSettings(env, 42, {config:{advance_stage_on_reply:false}});
    await fv3OnInbound(env, saas, 7, {at:now+3*H, stage:'contacted', advanceStage});
    assert.deepEqual(moves, ['contacted'], 'switched off');
  });
  test('sweep: a lead at a stage gets that stage\'s day-1 template and nudge wording', async ()=>{
    const db=freshDb(); const env={DB:d1(db)}; const realFetch=globalThis.fetch;
    globalThis.fetch=async url=>new Response(JSON.stringify({data:[{name:new URL(url).searchParams.get('name'), status:'APPROVED'}]}));
    try{
      const now=Date.now();
      await fv3SaveSettings(env, 42, {enabled:true, industry:'saas_digital_marketing', config:{quiet_start:0, quiet_end:0, objection_branching:false, ai_variant_b:false}});
      db.prepare(`UPDATE followup_v3_settings SET maint_at=?, enabled_at=? WHERE client_id=42`).run(iso(now), iso(now-5*D));
      const ins=db.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, message, template_name, template_body_vars, updated_at) VALUES (42,?,?,?,?,?,?,?)`);
      ins.run(1, 'session', 1, 'Hi {name} generic', '', 0, iso(now));
      ins.run(3, 'template', 25, '', 'lv_followup_s3', 3, iso(now));
      const tpl=db.prepare(`INSERT INTO followup_v3_templates (client_id, kind, name, status, params, submitted_at) VALUES (42,?,?,'APPROVED','["name","business","interest"]',?)`);
      tpl.run('s3', 'lv_followup_s3', iso(now)); tpl.run('s3_demo', 'lv_followup_s3_demo', iso(now));
      const leads=[
        {Id:1, Name:'Asha', Phone:'91900', Stage:'demo', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-27*H)},
        {Id:2, Name:'Ravi', Phone:'91901', Stage:'new', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-27*H)},
        {Id:3, Name:'Mini', Phone:'91902', Stage:'contacted', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-2*H), ConversationID:5},
      ];
      const sent=[];
      const deps={leadsTable:'L', ensureLeadsColumns:async()=>{}, metaCreds:()=>({waba_id:'W', wa_token:'tok', wa_phone_id:'P'}),
        ncFetch:async(e,path)=>new Response(JSON.stringify(/records\/\d+$/.test(path)?{...leads.find(l=>l.Id===Number(path.split('/').pop())),ClientId:42}:{list:leads})),
        sendStep:async(env2, c, lead, step, stepCfg, opts)=>{ sent.push({lead:lead.Id, step, stepCfg, opts}); }};
      await fv3ProcessClient(env, deps, saas, await fv3GetSettings(env, 42), {now});
      const by=Object.fromEntries(sent.map(x=>[x.lead, x]));
      assert.equal(by[1].stepCfg.template_name, 'lv_followup_s3_demo');
      assert.deepEqual(by[1].opts.templateParams, ['Asha', 'Acme', 'your enquiry']);
      assert.equal(by[2].stepCfg.template_name, 'lv_followup_s3', 'New keeps the generic day-1');
      assert.equal(by[3].step, 1); assert.match(by[3].stepCfg.message, /next step on \{product\}/);
    } finally { globalThis.fetch=realFetch; }
  });
  test('setup submits each stage\'s own day-1/3/7 templates', async ()=>{
    const db=freshDb(); const env={DB:d1(db)}; const realFetch=globalThis.fetch; const posts=[];
    globalThis.fetch=async (url, opts={})=>{
      if((opts.method||'GET')==='POST'){ posts.push(JSON.parse(opts.body).name); return new Response(JSON.stringify({id:'1', status:'PENDING'})); }
      return new Response(JSON.stringify({data:[{name:new URL(String(url)).searchParams.get('name'), status:'PENDING', language:'en'}]}));
    };
    try{
      const settings=await fv3SaveSettings(env, 42, {enabled:true, industry:'saas_digital_marketing', config:{stage_sequences:{demo:{4:{template_name:'my_demo_d3'}}}}});
      await fv3Setup(env, {metaCreds:()=>({waba_id:'W', wa_token:'tok', wa_phone_id:'P'}), ai:async()=>null}, saas, settings);
      assert.deepEqual(posts.filter(n=>/^lv_followup_s\d_/.test(n)), ['lv_followup_s3_contacted', 'lv_followup_s4_contacted', 'lv_followup_s5_contacted',
        'lv_followup_s3_demo', 'lv_followup_s5_demo', 'lv_followup_s3_negotiation', 'lv_followup_s4_negotiation', 'lv_followup_s5_negotiation']);
      assert.equal(db.prepare(`SELECT template_name FROM followup_ladder_steps WHERE client_id=42 AND step=3`).get().template_name, '', 'stage templates never attach to the generic ladder');
    } finally { globalThis.fetch=realFetch; }
  });
});

// Itinerary track (travel): an itinerary sent → status "Quote sent" → only day 1 / day 4 templates.
import {FV3_ITINERARY_STEPS, fv3ItineraryApplies, fv3ItinerariesOn} from './followup-v3.js';
describe('itinerary follow-ups (travel)', ()=>{
  const TPL=fv3TrackTemplates([{kind:'i1', status:'APPROVED', name:'lv_followup_i1', language:'en'}, {kind:'i2', status:'APPROVED', name:'lv_followup_i2', language:'en'}]);
  const ITIN={at:'2026-10-10T12:12:30Z', title:'INTERNATIONAL TOUR'};
  // The customer tapped "📄 PDF Itinerary" at 12:12; the bot sent the PDF right after.
  const iLead={Stage:'new', TravelStatus:'quote_sent', LastCustomerMsgAt:'2026-10-10T12:12:00Z'};
  const id=(o={})=>fv3Decide({lead:lead({...iLead, ...o.lead}), steps, cfg:o.cfg||cfg, state:null, sends:o.sends||[], enabledAt:ENABLED, now:o.now, tz:'UTC',
    reengageReady:true, itinerary:o.itinerary===undefined?ITIN:o.itinerary, proposalTemplates:o.tpl||TPL});

  test('no nudges after the itinerary — the first follow-up is the day-1 template', ()=>{
    let d=id({now:T('2026-10-10T13:15:00Z')});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.step, 12); assert.equal(d.next.kind, 'itinerary');
    assert.equal(d.next.due_at, '2026-10-11T12:12:30.000Z');
    assert.deepEqual(d.steps.map(s=>s.step), [12, 13]);
    // Without the itinerary the normal ladder (nudge 1 after 1h) would have gone.
    assert.equal(id({itinerary:null, now:T('2026-10-10T13:15:00Z')}).next.step, 1);
  });

  test('day 4 next, then done — no re-engage', ()=>{
    const s12={step:12, kind:'itinerary', sent_at:'2026-10-11T12:12:30Z'};
    let d=id({sends:[s12], now:T('2026-10-12T10:00:00Z')});
    assert.equal(d.next.step, 13); assert.equal(d.next.due_at, '2026-10-14T12:12:30.000Z');
    const s13={step:13, kind:'itinerary', sent_at:'2026-10-14T12:12:30Z'};
    d=id({sends:[s12, s13], now:T('2026-11-20T10:00:00Z')});
    assert.equal(d.status, 'completed'); assert.equal(d.reason, 'itinerary_done');
  });

  test('status drives it: later statuses get normal follow-ups, booked ends, lost stops', ()=>{
    assert.equal(id({lead:{TravelStatus:'follow_up_pending'}, now:T('2026-10-10T13:15:00Z')}).next.step, 12);
    assert.equal(id({lead:{TravelStatus:'negotiating'}, now:T('2026-10-10T13:15:00Z')}).next.step, 1);
    let d=id({lead:{TravelStatus:'booking_closed'}, now:T('2026-10-10T13:15:00Z')});
    assert.equal(d.status, 'goal_reached'); assert.equal(d.reason, 'booked');
    d=id({lead:{TravelStatus:'cancelled'}, now:T('2026-10-10T13:15:00Z')});
    assert.equal(d.status, 'stopped'); assert.equal(d.reason, 'closed');
  });

  test('waits for its templates; can be switched off; an old itinerary no longer counts', ()=>{
    assert.equal(id({tpl:{}, now:T('2026-10-11T13:00:00Z')}).reason, 'itinerary_template_pending');
    const d=id({cfg:fv3Config({itinerary_followups:false}), now:T('2026-10-11T13:00:00Z')});
    assert.equal(d.status, 'stopped'); assert.equal(d.reason, 'itinerary_off');
    assert.equal(fv3ItineraryApplies({TravelStatus:'quote_sent', LastCustomerMsgAt:'2026-12-20T00:00:00Z'}, ITIN), false);
    assert.equal(fv3ItineraryApplies({TravelStatus:'quote_sent'}, null), false);
    assert.equal(fv3ItinerariesOn({industry:'travel'}), true); assert.equal(fv3ItinerariesOn({industry:'ecommerce'}), false);
  });

  test('templates name the itinerary', ()=>{
    const p=fv3TemplatePreset('i1', {businessName:'Nanthana Air Travels'});
    assert.deepEqual(p.params, ['name', 'business', 'itinerary']);
    assert.match(p.body, /Reply STOP to opt out\.$/);
    assert.deepEqual(fv3TemplateParams(p.params, {Name:'Jacob', ItineraryTitle:'*INTERNATIONAL TOUR*'}, {client_name:'Nanthana Air Travels'}, 'travel'),
      ['Jacob', 'Nanthana Air Travels', 'the INTERNATIONAL TOUR itinerary']);
    assert.equal(FV3_ITINERARY_STEPS[13].label, 'Itinerary · day 4');
  });
});
