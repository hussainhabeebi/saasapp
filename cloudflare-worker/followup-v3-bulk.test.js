// Follow-up V3 · Leads page controls (followup-v3.js fv3BulkPlan / fv3Bulk / fv3CleanRestore and the
// manual pause / stop / start / send-now rules inside fv3Decide).
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fv3Config, fv3Decide, fv3BulkPlan, fv3Bulk, fv3CleanRestore, fv3SaveSettings, fv3GetSettings, fv3EnsureSchema } from './followup-v3.js';

const H=3600000, D=24*H;
const T=(iso)=>Date.parse(iso);
const iso=(ms)=>new Date(ms).toISOString();
const steps={
  1:{step:1, type:'session', hours:1, message:'Hi {name}, A1'},
  2:{step:2, type:'session', hours:6, message:'Hi {name}, A2'},
  3:{step:3, type:'template', template_name:'tpl3', template_body_vars:1},
  4:{step:4, type:'template', template_name:'tpl4', template_body_vars:1},
  5:{step:5, type:'template', template_name:'tpl5', template_body_vars:1},
};
const cfg=fv3Config({quiet_start:0, quiet_end:0});
const ENABLED='2026-10-01T00:00:00Z';
const lead=(o={})=>({Id:7, Name:'Asha K', Phone:'919876543210', Stage:'new', CreatedAt:'2026-10-05T10:00:00Z', LastCustomerMsgAt:'2026-10-10T10:00:00Z', ...o});
const decide=(o={})=>fv3Decide({lead:lead(o.lead), steps, cfg:o.cfg||cfg, state:o.state||null, sends:o.sends||[], enabledAt:ENABLED, now:o.now, tz:'UTC'});

describe('manual controls in fv3Decide', ()=>{
  const now=T('2026-10-10T10:30:00Z');
  test('stopped by the team: no more follow-ups, with the reason', ()=>{
    const d=decide({now, state:{manual:'stopped', manual_reason:'wrong_number'}});
    assert.equal(d.status, 'stopped'); assert.equal(d.reason, 'manual_stop'); assert.match(d.text, /wrong number/);
  });
  test('paused until a date holds, then resumes on its own', ()=>{
    const state={manual:'paused', manual_until:'2026-10-10T12:00:00Z'};
    const d=decide({now, state});
    assert.equal(d.status, 'paused'); assert.equal(d.reason, 'manual_pause'); assert.equal(d.paused_until, '2026-10-10T12:00:00.000Z');
    assert.equal(decide({now:T('2026-10-10T12:05:00Z'), state}).status, 'due');
    assert.equal(decide({now, state:{manual:'paused'}}).text, 'Paused by your team until someone resumes it.');
  });
  test('opt-out still wins over a manual start', ()=>{
    assert.equal(decide({now, lead:{OptOut:'Yes'}, state:{manual:'enrolled'}}).reason, 'opted_out');
  });
  test('started by hand: a lead from before V3, or outside the followed stages, is enrolled', ()=>{
    const old={CreatedAt:'2026-09-01T00:00:00Z'};
    assert.equal(decide({now, lead:old}).reason, 'existing_lead');
    assert.equal(decide({now, lead:old, state:{manual:'enrolled', manual_at:iso(now)}}).status, 'scheduled');
    const only=fv3Config({quiet_start:0, quiet_end:0, only_stages:['hot']});
    assert.equal(decide({now, cfg:only}).reason, 'stage_not_followed');
    assert.equal(decide({now, cfg:only, state:{manual:'enrolled'}}).status, 'scheduled');
  });
  test('send now: skips the wait for the next step, once', ()=>{
    // Nudge 1 would wait until 11:00; asked at 10:30 → due now.
    const d=decide({now, state:{send_now_at:iso(now-60000)}});
    assert.equal(d.status, 'due'); assert.equal(d.next.step, 1);
    // Something went out after the request → spent; nudge 2 keeps its own timing.
    const sends=[{step:1, kind:'ladder', sent_at:iso(now-30000)}];
    const d2=decide({now, state:{send_now_at:iso(now-60000)}, sends});
    assert.equal(d2.status, 'scheduled'); assert.equal(d2.next.step, 2);
    // Older than a day → ignored.
    assert.equal(decide({now, state:{send_now_at:iso(now-2*D)}}).status, 'scheduled');
  });
  test('send now still respects quiet hours', ()=>{
    const quiet=fv3Config({quiet_start:21, quiet_end:9});
    const night=T('2026-10-10T22:00:00Z');
    const d=decide({now:night, cfg:quiet, lead:{LastCustomerMsgAt:'2026-10-10T21:30:00Z'}, state:{send_now_at:iso(night)}});
    assert.equal(d.status, 'scheduled'); assert.equal(d.next.due_at, '2026-10-11T09:00:00.000Z');
  });
});

describe('fv3BulkPlan', ()=>{
  const sched={status:'scheduled', reason:'scheduled', next:{step:2}, cycle:'2026-10-10T10:00:00.000Z'};
  test('enroll skips opted-out, won, no-message and already-active leads', ()=>{
    assert.equal(fv3BulkPlan('enroll', {status:'stopped', reason:'opted_out'}).code, 'opted_out');
    assert.equal(fv3BulkPlan('enroll', {status:'goal_reached', reason:'won'}).code, 'goal_reached');
    assert.equal(fv3BulkPlan('enroll', {status:'not_enrolled', reason:'no_message'}).code, 'no_message');
    assert.equal(fv3BulkPlan('enroll', sched).code, 'already');
    assert.deepEqual(fv3BulkPlan('enroll', {status:'not_enrolled', reason:'existing_lead'}).patch, {manual:'enrolled', manual_until:null, manual_reason:null});
    // A paused lead can be started again.
    assert.equal(fv3BulkPlan('enroll', {status:'paused', reason:'manual_pause'}, {manual:'paused'}).ok, true);
  });
  test('pause, resume, stop', ()=>{
    assert.equal(fv3BulkPlan('pause', {status:'not_enrolled', reason:'existing_lead'}).code, 'not_in_sequence');
    assert.equal(fv3BulkPlan('pause', sched, null, {until:'2026-10-13T00:00:00.000Z'}).patch.manual_until, '2026-10-13T00:00:00.000Z');
    assert.equal(fv3BulkPlan('resume', sched, null).code, 'not_paused');
    assert.equal(fv3BulkPlan('resume', {status:'paused'}, {manual:'paused'}).patch.manual, null);
    assert.equal(fv3BulkPlan('stop', {status:'stopped', reason:'manual_stop'}).code, 'stopped');
    assert.equal(fv3BulkPlan('stop', sched, null, {reason:'lost'}).patch.manual_reason, 'lost');
  });
  test('skip next adds the step to this silence only; send now needs something scheduled', ()=>{
    const p=fv3BulkPlan('skip_next', sched, {skip_json:JSON.stringify({cycle:'old', steps:[1]})});
    assert.deepEqual(JSON.parse(p.patch.skip_json), {cycle:'2026-10-10T10:00:00.000Z', steps:[2]});
    assert.equal(fv3BulkPlan('skip_next', {status:'completed'}).code, 'nothing_next');
    assert.equal(fv3BulkPlan('send_now', {status:'due', next:{step:1}}).code, 'already_due');
    assert.ok(fv3BulkPlan('send_now', sched, null, {now:T('2026-10-10T10:00:00Z')}).patch.send_now_at);
  });
  test('undo rows are cleaned to known columns and values', ()=>{
    assert.equal(fv3CleanRestore({manual:'admin'}), null);
    assert.equal(fv3CleanRestore({manual:null, manual_reason:'drop table'}), null);
    assert.deepEqual(fv3CleanRestore({manual:'paused', manual_until:'2026-10-12T00:00:00Z', skip_json:'{}', extra:'x'}),
      {manual:'paused', manual_until:'2026-10-12T00:00:00.000Z', send_now_at:null, manual_reason:null, skip_json:'{}'});
  });
});

// ── fv3Bulk against node:sqlite ──
function d1(db){
  return {prepare(sql){
    let args=[];
    const st={
      bind(...a){ args=a; return st; },
      async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes)}}; },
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

describe('fv3Bulk', ()=>{
  let db, env, deps, leads, now;
  const client={Id:42, client_name:'Acme', industry:'travel', bot_config:JSON.stringify({timezone:'UTC'})};
  beforeEach(async ()=>{
    db=freshDb(); env={DB:d1(db)}; now=Date.now();
    await fv3EnsureSchema(env);
    await fv3SaveSettings(env, 42, {enabled:true, industry:'travel', config:{quiet_start:0, quiet_end:0}});
    db.prepare(`UPDATE followup_v3_settings SET enabled_at=? WHERE client_id=42`).run(iso(now-5*D));
    const ins=db.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, message, template_name, template_body_vars, updated_at) VALUES (42,?,?,?,?,?,?,?)`);
    ins.run(1, 'session', 1, 'Hi {name}', '', 0, iso(now));
    ins.run(2, 'session', 6, 'Hi again {name}', '', 0, iso(now));
    leads=[
      {Id:1, Name:'Asha', Phone:'91900', Stage:'new', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-30*60000), Owner:'rita@x.test'}, // scheduled
      {Id:2, Name:'Old', Phone:'91901', Stage:'new', CreatedAt:iso(now-40*D), LastCustomerMsgAt:iso(now-30*60000), Owner:'sam@x.test'},  // before V3
      {Id:3, Name:'Opt', Phone:'91902', Stage:'new', CreatedAt:iso(now-3*D), LastCustomerMsgAt:iso(now-30*60000), OptOut:'Yes'},
    ];
    deps={leadsTable:'L', leadColumns:async()=>['Id', 'Name', 'Phone', 'Stage', 'OptOut', 'CreatedAt', 'LastCustomerMsgAt', 'Owner'],
      ncFetch:async(e, path)=>{
        const ids=(decodeURIComponent(path).match(/\(Id,in,([\d,]+)\)/)||[])[1]?.split(',').map(Number)||[];
        return new Response(JSON.stringify({list:leads.filter(l=>ids.includes(l.Id))}));
      },
      seesAllLeads:(c, email)=>email==='boss@x.test'};
  });
  const run=async(body, email='boss@x.test')=>fv3Bulk(env, deps, client, await fv3GetSettings(env, 42), body, {email, now});

  test('dry run says who would be enrolled and why the others are skipped, changing nothing', async ()=>{
    const r=await run({action:'enroll', lead_ids:[1, 2, 3, 99], dry_run:true});
    assert.deepEqual(r.done.map(x=>x.lead_id), [2]);
    assert.equal(r.done[0].status, 'scheduled');
    assert.deepEqual(Object.fromEntries(r.skipped.map(x=>[x.lead_id, x.code])), {1:'already', 3:'opted_out', 99:'not_found'});
    assert.equal(r.undo, null);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_v3_leads`).get().n, 0);
  });

  test('apply writes the new state, logs who did it, and undo puts it back', async ()=>{
    const r=await run({action:'pause', lead_ids:[1], until:iso(now+3*D)});
    assert.equal(r.done.length, 1);
    let row=db.prepare(`SELECT manual, manual_until, manual_by, status, reason FROM followup_v3_leads WHERE lead_id=1`).get();
    assert.equal(row.manual, 'paused'); assert.equal(row.manual_by, 'boss@x.test'); assert.equal(row.reason, 'manual_pause');
    const log=db.prepare(`SELECT action, by_email, detail FROM followup_v3_actions WHERE lead_id=1`).all();
    assert.equal(log[0].action, 'pause'); assert.match(log[0].detail, /^until /);
    const u=await run({action:'restore', restore:r.undo});
    assert.equal(u.done.length, 1);
    row=db.prepare(`SELECT manual, manual_until, status FROM followup_v3_leads WHERE lead_id=1`).get();
    assert.equal(row.manual, null); assert.equal(row.manual_until, null); assert.equal(row.status, 'scheduled');
  });

  test('a teammate can only change their own leads', async ()=>{
    const r=await run({action:'stop', reason:'lost', lead_ids:[1, 2]}, 'rita@x.test');
    assert.deepEqual(r.done.map(x=>x.lead_id), [1]);
    assert.equal(r.skipped[0].code, 'not_yours');
  });

  test('send now makes the next step due right away and offers no undo', async ()=>{
    const r=await run({action:'send_now', lead_ids:[1]});
    assert.equal(r.done[0].status, 'due'); assert.equal(r.undo, null);
    assert.ok(db.prepare(`SELECT send_now_at FROM followup_v3_leads WHERE lead_id=1`).get().send_now_at);
  });

  test('bad input is refused', async ()=>{
    assert.equal((await run({action:'nuke', lead_ids:[1]})).status, 400);
    assert.equal((await run({action:'stop', lead_ids:[1]})).status, 400, 'stop needs a reason');
    assert.equal((await run({action:'pause', lead_ids:[1], until:iso(now-H)})).status, 400);
    assert.equal((await run({action:'enroll', lead_ids:Array.from({length:501}, (_, i)=>i+1)})).status, 400);
  });
});
