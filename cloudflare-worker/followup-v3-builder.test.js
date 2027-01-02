// Follow-up V3 · Campaign builder (followup-v3-builder.js): sequence JSON, the step function, and the
// sweep — enrol on entering a stage, wait, send through V3, branch, move stage, exit.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {fbNormalize, fbValidate, fbNextAfter, fbFirstId, fbTimeline, fbStep, fbGate, fbMatches, fbOverlaps, fbSplitA, fbBuildStats, fbRoute, fbTeamEmails,
  FB_CUSTOM_STEP, fbBoard, fbTagStage, fbTravelStatusPatch} from './followup-v3-builder.js';
import {fv3Config, fv3EnsureSchema, fv3SaveSettings, fv3GetSettings, fv3ProcessClient, fv3StepLabel} from './followup-v3.js';

const H=3600000, D=24*H, iso=t=>new Date(t).toISOString();
const cfg=fv3Config({quiet_start:0, quiet_end:0, min_gap_hours:3});

const drip=()=>fbNormalize({name:'After Contacted · Kashmir', trigger:{stage:'contacted', filters:[{field:'Destination', op:'contains', value:'kashmir'}]},
  nodes:[
    {type:'wait', days:1},
    {type:'template', template_name:'after_contact_day_1'},
    {type:'wait', days:2},
    {type:'branch', condition:{type:'read'}, yes:[{type:'template', template_name:'read_yes'}], no:[{type:'session', message:'Hi {name}', fallback_template:'nudge_tpl'}]},
    {type:'wait', days:4},
    {type:'move_stage', stage:'no_response'},
  ]});

describe('sequence JSON', ()=>{
  test('numbers every step once, keeps ids, and drops junk', ()=>{
    const s=drip();
    assert.deepEqual(s.nodes.map(n=>n.id), ['n1', 'n2', 'n3', 'n4', 'n7', 'n8']);
    assert.equal(s.nodes[3].yes[0].id, 'n5'); assert.equal(s.nodes[3].no[0].id, 'n6');
    const again=fbNormalize({...s, nodes:[...s.nodes, {type:'bogus'}, {type:'wait', days:0, hours:0}]});
    assert.deepEqual(again.nodes.map(n=>n.id), ['n1', 'n2', 'n3', 'n4', 'n7', 'n8', 'n9']);
    assert.equal(again.nodes[6].hours, 1, 'a zero wait becomes one hour');
    assert.equal(fbNormalize({nodes:[{type:'template', template_name:'Bad Name!'}]}).nodes[0].template_name, 'badname');
    assert.deepEqual(fbNormalize({}).settings, {on_reply:'exit', reentry:'never', after_finish:'stop', include_existing:false});
  });

  test('next step: siblings, then out of a branch to the step after it', ()=>{
    const s=drip();
    assert.equal(fbFirstId(s.nodes), 'n1');
    assert.equal(fbNextAfter(s.nodes, 'n2'), 'n3');
    assert.equal(fbNextAfter(s.nodes, 'n5'), 'n7', 'the end of the Yes path continues after the branch');
    assert.equal(fbNextAfter(s.nodes, 'n6'), 'n7');
    assert.equal(fbNextAfter(s.nodes, 'n8'), null);
  });

  test('validation: blocking errors and warnings', ()=>{
    const s=drip();
    const ok=fbValidate(s, {approved:['after_contact_day_1', 'read_yes', 'nudge_tpl'], stages:[{id:'contacted'}, {id:'no_response'}]});
    assert.deepEqual(ok.errors, []);
    const bad=fbValidate(fbNormalize({trigger:{stage:''}, nodes:[{type:'wait', days:1}, {type:'move_stage', stage:''}, {type:'template'}]}));
    assert.ok(bad.errors.some(e=>/stage that starts/.test(e)));
    assert.ok(bad.errors.some(e=>/pick or write a WhatsApp template/.test(e)));
    assert.ok(bad.errors.some(e=>/choose the stage to move/.test(e)));
    const w=fbValidate(fbNormalize({trigger:{stage:'contacted'}, nodes:[{type:'template', template_name:'x'}, {type:'template', template_name:'y'}, {type:'branch', condition:{type:'replied'}}]}), {approved:['x']});
    assert.ok(w.warnings.some(x=>/"y" is not in your approved/.test(x)));
    assert.ok(w.warnings.some(x=>/no wait before it/.test(x)));
    assert.ok(w.warnings.some(x=>/"Yes" path never runs/.test(x)));
    assert.ok(fbValidate(fbNormalize({trigger:{stage:'a'}, nodes:[{type:'template', template_name:'x'}, {type:'move_stage', stage:'a'}]})).errors.some(e=>/start it again/.test(e)));
  });

  test('timeline: the day each step goes out', ()=>{
    const t=fbTimeline(drip().nodes);
    assert.equal(t.n2.day, 2); assert.equal(t.n5.day, 4); assert.equal(t.n8.day, 8);
  });

  test('trigger matching and overlaps', ()=>{
    const s=drip();
    assert.ok(fbMatches(s.trigger, {Stage:'Contacted', Destination:'Kashmir & Ladakh'}));
    assert.ok(!fbMatches(s.trigger, {Stage:'contacted', Destination:'Goa'}));
    assert.ok(!fbMatches(s.trigger, {Stage:'qualified', Destination:'Kashmir'}));
    assert.ok(fbMatches({stage:'new', filters:[]}, {Stage:''}), 'no stage = new');
    const a={id:1, name:'A', status:'published', trigger:{stage:'contacted', filters:[]}}, b={id:2, name:'B', status:'paused', trigger:{stage:'contacted', filters:[]}};
    assert.equal(fbOverlaps([a, b]).length, 1);
    const g={id:3, name:'G', status:'published', trigger:{stage:'contacted', filters:[{field:'Destination', op:'equals', value:'goa'}]}};
    const k={id:4, name:'K', status:'published', trigger:{stage:'contacted', filters:[{field:'Destination', op:'equals', value:'kashmir'}]}};
    assert.equal(fbOverlaps([g, k]).length, 0, 'filters that exclude each other');
  });

  test('A/B split is stable per lead', ()=>{
    assert.equal(fbSplitA(7, 'n3', 50), fbSplitA(7, 'n3', 50));
    let a=0; for(let i=0; i<1000; i++) if(fbSplitA(i, 'n3', 30)) a++;
    assert.ok(a>230 && a<370, `about 30% (${a})`);
  });

  test('team e-mails: owner and team', ()=>{
    assert.deepEqual(fbTeamEmails({authentik_email:'Owner@x.com', team_emails:'a@x.com, bad, b@x.com'}), ['owner@x.com', 'a@x.com', 'b@x.com']);
  });
});

describe('step function', ()=>{
  const now=Date.parse('2026-12-10T10:00:00Z');
  const seq={...drip(), id:9, version:1};
  const lead=(o={})=>({Id:7, Name:'Asha', Stage:'contacted', Destination:'Kashmir', LastCustomerMsgAt:iso(now-5*D), ...o});
  const run=(enr, o={})=>fbStep({seq:o.seq||seq, enr:{entered_at:iso(now-1*H), path:'n1', anchor_at:iso(now-1*H), ...enr}, lead:lead(o.lead), sends:o.sends||[], cfg:o.cfg||cfg, now:o.now??now, tz:'UTC'});

  test('a wait that has not passed schedules; a passed one moves on to the message', ()=>{
    const r=run({});
    assert.equal(r.decision.status, 'scheduled'); assert.equal(r.decision.next.type, 'wait');
    assert.equal(r.decision.next.due_at, iso(now+23*H));
    const r2=run({anchor_at:iso(now-25*H), entered_at:iso(now-25*H)});
    assert.equal(r2.decision.status, 'due');
    assert.equal(r2.decision.next.node_id, 'n2'); assert.equal(r2.decision.next.template.name, 'after_contact_day_1');
    assert.equal(r2.cursor.path, 'n2'); assert.equal(r2.cursor.anchor_at, iso(now-1*H), 'the wait ends on time, not at the sweep');
  });

  test('min gap after the last follow-up, and the 30-day cap', ()=>{
    const r=run({path:'n2', anchor_at:iso(now-1*H)}, {sends:[{sent_at:iso(now-1*H), step:3}]});
    assert.equal(r.decision.status, 'scheduled'); assert.equal(r.decision.next.due_at, iso(now+2*H));
    const many=Array.from({length:8}, (_, i)=>({sent_at:iso(now-(i+1)*D), step:3}));
    assert.equal(run({path:'n2'}, {sends:many}).decision.reason, 'lead_cap');
  });

  test('branch on "read": Yes path when the last campaign message was read', ()=>{
    const sends=[{sent_at:iso(now-3*D), seq_id:9, seq_node:'n2', read_at:iso(now-3*D+H)}];
    const r=run({path:'n3', anchor_at:iso(now-3*D), entered_at:iso(now-4*D)}, {sends});
    assert.equal(r.decision.next.node_id, 'n5');
    assert.ok(r.history.some(h=>/→ Yes/.test(h.what)));
    const r2=run({path:'n3', anchor_at:iso(now-3*D), entered_at:iso(now-4*D)}, {sends:[{...sends[0], read_at:null}]});
    assert.equal(r2.decision.next.node_id, 'n6');
  });

  test('chat message: inside 24h it is a session message; after, its fallback template; with no fallback it is skipped', ()=>{
    const r=run({path:'n6', anchor_at:iso(now-1*H)}, {lead:{LastCustomerMsgAt:iso(now-2*H)}});
    assert.equal(r.decision.next.type, 'session');
    const r2=run({path:'n6', anchor_at:iso(now-1*H)});
    assert.equal(r2.decision.next.type, 'template'); assert.equal(r2.decision.next.template.name, 'nudge_tpl'); assert.ok(r2.decision.next.fallback);
    const noFb={...seq, nodes:fbNormalize({nodes:[{type:'session', message:'Hi'}, {type:'wait', days:1}]}).nodes};
    const r3=run({path:'n1'}, {seq:noFb});
    assert.equal(r3.decision.next.type, 'wait'); assert.ok(r3.history.some(h=>/24-hour/.test(h.what)));
  });

  test('stop when the customer replies (default), or keep going', ()=>{
    const r=run({path:'n3', anchor_at:iso(now-2*D), entered_at:iso(now-3*D)}, {lead:{LastCustomerMsgAt:iso(now-1*H)}});
    assert.equal(r.decision.reason, 'custom_replied'); assert.ok(r.cursor.done);
    const cont={...seq, settings:{...seq.settings, on_reply:'continue'}};
    assert.notEqual(run({path:'n3', anchor_at:iso(now-2*D), entered_at:iso(now-3*D)}, {seq:cont, lead:{LastCustomerMsgAt:iso(now-1*H)}}).decision.reason, 'custom_replied');
  });

  test('action steps are returned to run; the end finishes', ()=>{
    const r=run({path:'n8', anchor_at:iso(now)});
    assert.equal(r.action.type, 'move_stage');
    const r2=run({path:''});
    assert.equal(r2.decision.reason, 'custom_done'); assert.equal(r2.cursor.exit, 'finished');
  });

  test('V3 guards hold or end a campaign', ()=>{
    assert.equal(fbGate({lead:{OptOut:'Yes'}, cfg}).end, true);
    assert.equal(fbGate({lead:{Stage:'won'}, cfg}).reason, 'won');
    const h=fbGate({lead:{Handover:'Yes'}, cfg});
    assert.equal(h.reason, 'human_handling'); assert.equal(h.end, false);
    assert.equal(fbGate({lead:{Stage:'contacted'}, cfg}), null);
    assert.equal(fbGate({lead:{}, cfg:fv3Config({paused:true})}).reason, 'account_paused');
  });

  test('stats per step', ()=>{
    const s=fbBuildStats([{seq_node:'n2', read_at:'x', replied_at:'x'}, {seq_node:'n2'}], [{status:'active', path:'n3'}, {status:'completed', exit_reason:'moved_stage'}, {status:'skipped'}]);
    assert.deepEqual([s.nodes.n2.sent, s.nodes.n2.read_rate, s.nodes.n2.reply_rate], [2, 50, 50]);
    assert.equal(s.enrollments.total, 2); assert.equal(s.enrollments.moved_stage, 1); assert.equal(s.enrollments.at_node.n3, 1);
    assert.equal(fv3StepLabel(FB_CUSTOM_STEP), 'Campaign message');
  });
});

// ── Sweep, with D1 (node:sqlite) ────────────────────────────────────────────────────────────────────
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

describe('sweep (D1)', ()=>{
  let db, env, realFetch, leads, sent, stageMoves;
  const client={Id:42, client_name:'Acme', industry:'real_estate', authentik_email:'owner@acme.com', bot_config:JSON.stringify({timezone:'UTC'})};
  const deps=()=>({
    leadsTable:'L',
    ncFetch:async(e, path, opts)=>{
      if(opts?.method==='PATCH'){ const l=leads.find(x=>x.Id===opts.body.Id); Object.assign(l, opts.body); return new Response('{}'); }
      if(/records\/\d+$/.test(path)) return new Response(JSON.stringify({...leads.find(l=>l.Id===Number(path.split('/').pop())), ClientId:42}));
      return new Response(JSON.stringify({list:leads.map(l=>({...l, ClientId:42}))}));
    },
    ensureLeadsColumns:async()=>{},
    metaCreds:()=>({waba_id:'W', wa_token:'tok', wa_phone_id:'P'}),
    sendStep:async(env2, c, lead, step, stepCfg, opts)=>{
      sent.push({lead:lead.Id, step, stepCfg, opts});
      const r=db.prepare(`INSERT INTO followup_sends (client_id, lead_id, step, variant, sent_at, v3, kind) VALUES (42,?,?,?,?,1,?)`).run(lead.Id, step, 'A', iso(Date.now()), opts.kind);
      return {sendId:Number(r.lastInsertRowid)};
    },
    setLeadStage:async(env2, c, lead, to)=>{ stageMoves.push({lead:lead.Id, to}); leads.find(x=>x.Id===lead.Id).Stage=to; },
  });
  beforeEach(async ()=>{
    db=freshDb(); env={DB:d1(db)}; realFetch=globalThis.fetch; sent=[]; stageMoves=[];
    globalThis.fetch=async url=>new Response(JSON.stringify({data:[{name:new URL(String(url)).searchParams.get('name')||'x', status:'APPROVED', language:'en', components:[{type:'BODY', text:'Hi {{1}}'}]}]}));
    await fv3EnsureSchema(env);
    await fv3SaveSettings(env, 42, {enabled:true, industry:'travel', config:{quiet_start:0, quiet_end:0, objection_branching:false, smart_send_time:false, include_existing_leads:true}});
    db.prepare(`UPDATE followup_v3_settings SET maint_at=?, enabled_at=? WHERE client_id=42`).run(iso(Date.now()), iso(Date.now()-30*D));
  });
  afterEach(()=>{ globalThis.fetch=realFetch; });
  const sweep=async()=>fv3ProcessClient(env, deps(), client, await fv3GetSettings(env, 42), {now:Date.now()});
  const route=(path, method='GET', body=null, url=null)=>fbRoute(env, {...deps(), schedule:async()=>{}}, client, path, method, body, {email:'owner@acme.com', url:url?new URL('https://x'+url):null});

  test('publish → leads already at the stage are left alone, a lead who enters later starts, waits, gets the template, then moves on', async ()=>{
    const now=Date.now();
    leads=[
      {Id:1, Name:'Old Timer', Phone:'91900', Stage:'contacted', CreatedAt:iso(now-20*D), LastCustomerMsgAt:iso(now-10*D)},
      {Id:2, Name:'Asha', Phone:'91901', Stage:'new', CreatedAt:iso(now-2*D), LastCustomerMsgAt:iso(now-3*D)},
    ];
    const saved=await route('/builder/save', 'POST', {name:'After contacted', trigger:{stage:'contacted'}, nodes:[{type:'wait', hours:1}, {type:'template', template_name:'after_contact_day_1'}, {type:'wait', days:1}, {type:'move_stage', stage:'no_response'}]});
    assert.ok(saved.ok); assert.equal(saved.sequence.status, 'draft');
    const pub=await route('/builder/publish', 'POST', {id:saved.sequence.id});
    assert.equal(pub.version, 1, JSON.stringify(pub));
    await sweep();
    assert.equal(db.prepare(`SELECT status FROM followup_v3_enrollments WHERE lead_id=1`).get().status, 'skipped');
    assert.equal(sent.length, 0);
    // Asha enters "contacted".
    leads[1].Stage='contacted';
    await sweep();
    let e=db.prepare(`SELECT * FROM followup_v3_enrollments WHERE lead_id=2`).get();
    assert.equal(e.status, 'active'); assert.equal(e.path, 'n1');
    assert.equal(sent.length, 0, 'the V3 ladder does not message a lead in a campaign');
    assert.equal(db.prepare(`SELECT reason FROM followup_v3_leads WHERE lead_id=2`).get().reason, 'custom_wait');
    // An hour later the template is due.
    db.prepare(`UPDATE followup_v3_enrollments SET anchor_at=?, entered_at=? WHERE id=?`).run(iso(now-2*H), iso(now-2*H), e.id);
    await sweep();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].step, FB_CUSTOM_STEP); assert.equal(sent[0].opts.kind, 'custom');
    assert.equal(sent[0].stepCfg.template_name, 'after_contact_day_1');
    assert.deepEqual(sent[0].opts.templateParams, ['Asha']);
    const s=db.prepare(`SELECT seq_id, seq_node FROM followup_sends WHERE lead_id=2`).get();
    assert.deepEqual({...s}, {seq_id:saved.sequence.id, seq_node:'n2'});
    e=db.prepare(`SELECT * FROM followup_v3_enrollments WHERE lead_id=2`).get();
    assert.equal(e.path, 'n3'); assert.equal(e.sends, 1);
    // Not sent twice.
    await sweep();
    assert.equal(sent.length, 1);
    // A day later: "move to No response" runs and the campaign is finished.
    db.prepare(`UPDATE followup_v3_enrollments SET anchor_at=? WHERE id=?`).run(iso(now-25*H), e.id);
    await sweep();
    assert.deepEqual(stageMoves, [{lead:2, to:'no_response'}]);
    e=db.prepare(`SELECT * FROM followup_v3_enrollments WHERE lead_id=2`).get();
    assert.equal(e.status, 'completed'); assert.equal(e.exit_reason, 'moved_stage');
    const stats=await route('/builder/seq', 'GET', null, `/builder/seq?id=${saved.sequence.id}`);
    assert.equal(stats.stats.nodes.n2.sent, 1); assert.equal(stats.stats.enrollments.moved_stage, 1);
  });

  test('a template still waiting for WhatsApp approval: listed, a publish warning, leads wait at the step and get it once approved', async ()=>{
    const now=Date.now();
    leads=[{Id:3, Name:'Binu', Phone:'91903', Stage:'new', CreatedAt:iso(now-2*D), LastCustomerMsgAt:iso(now-3*D)}];
    db.prepare(`INSERT INTO followup_v3_templates (client_id, kind, name, language, status, params, attempt, error, submitted_at, checked_at, body, label, category) VALUES (42,'custom_kashmir_drip','lv_kashmir_drip','en','PENDING','["name"]',1,'',?,?,'Hi {{1}}, still thinking about Kashmir?','Kashmir drip','MARKETING')`).run(iso(now), iso(now));
    let status='PENDING';
    globalThis.fetch=async url=>{
      if(!/message_templates/.test(String(url))) return new Response('{}');
      const name=new URL(String(url)).searchParams.get('name');
      return new Response(JSON.stringify({data:name?[{name, status, language:'en', components:[{type:'BODY', text:'Hi {{1}}, still thinking about Kashmir?'}]}]:[]}));
    };
    const list=await route('/builder/templates');
    const mine=list.templates.find(x=>x.name==='lv_kashmir_drip');
    assert.equal(mine.status, 'PENDING'); assert.equal(mine.label, 'Kashmir drip');
    const saved=await route('/builder/save', 'POST', {name:'Kashmir', trigger:{stage:'contacted'}, nodes:[{type:'template', template_name:'lv_kashmir_drip', params:['name']}]});
    const pub=await route('/builder/publish', 'POST', {id:saved.sequence.id});
    assert.equal(pub.version, 1, JSON.stringify(pub));
    assert.ok((pub.check?.warnings||[]).some(w=>/waiting for WhatsApp approval/.test(w)), JSON.stringify(pub.check));
    await sweep();
    leads[0].Stage='contacted';
    await sweep();
    let e=db.prepare(`SELECT * FROM followup_v3_enrollments WHERE lead_id=3`).get();
    assert.equal(sent.length, 0);
    assert.equal(e.path, 'n1', 'still at the step'); assert.equal(e.reason, 'template_pending');
    assert.ok(Date.parse(e.defer_until)>now+H);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_send_failures`).get().n, 0, 'waiting is not a failure');
    // Approved: the next check sends it.
    status='APPROVED';
    db.prepare(`UPDATE followup_v3_enrollments SET defer_until=? WHERE id=?`).run(iso(now-60000), e.id);
    await sweep();
    assert.equal(sent.length, 1); assert.equal(sent[0].stepCfg.template_name, 'lv_kashmir_drip');
    assert.deepEqual(sent[0].opts.templateParams, ['Binu']);
  });

  test('Meta refuses the business account ID: the inbox\'s synced list confirms the template and it is sent', async ()=>{
    const now=Date.now();
    leads=[{Id:7, Name:'Lalla Kumar', Phone:'91907', Stage:'new', CreatedAt:iso(now-2*D), LastCustomerMsgAt:iso(now-3*D)}];
    globalThis.fetch=async ()=>new Response(JSON.stringify({error:{message:'Unsupported post request. Object with ID 981900054974531 does not exist'}}), {status:400});
    const inbox=[{name:'no_reply_25_hrs', language:'ml', status:'APPROVED', components:[{type:'BODY', text:'Hi {{1}}, ഒരു ചെറിയ അപ്ഡേറ്റ്'}]}];
    const d=()=>({...deps(), inboxTemplates:async()=>inbox});
    const r2=(path, method='GET', body=null)=>fbRoute(env, {...d(), schedule:async()=>{}}, client, path, method, body, {email:'owner@acme.com', url:null});
    assert.ok((await r2('/builder/templates')).templates.some(t=>t.name==='no_reply_25_hrs' && t.status==='APPROVED'), 'the picker lists the inbox\'s templates');
    const saved=await r2('/builder/save', 'POST', {name:'No reply', trigger:{stage:'contacted'}, nodes:[{type:'template', template_name:'no_reply_25_hrs', template_language:'ml'}]});
    assert.equal((await r2('/builder/publish', 'POST', {id:saved.sequence.id})).version, 1);
    const sw=async()=>fv3ProcessClient(env, d(), client, await fv3GetSettings(env, 42), {now:Date.now()});
    await sw();
    leads[0].Stage='contacted';
    await sw();
    assert.equal(sent.length, 1, JSON.stringify(db.prepare(`SELECT * FROM followup_v3_enrollments`).all()));
    assert.equal(sent[0].stepCfg.template_name, 'no_reply_25_hrs'); assert.deepEqual(sent[0].opts.templateParams, ['Lalla']);
  });

  test('a lead who changes stage leaves the campaign; "never" keeps it from starting twice; manual add, pause and skip', async ()=>{
    const now=Date.now();
    leads=[{Id:5, Name:'Ravi', Phone:'91905', Stage:'new', CreatedAt:iso(now-2*D), LastCustomerMsgAt:iso(now-3*D)}];
    const saved=await route('/builder/save', 'POST', {name:'C', trigger:{stage:'contacted'}, nodes:[{type:'wait', days:2}, {type:'template', template_name:'t1'}, {type:'wait', days:2}, {type:'template', template_name:'t2'}]});
    await route('/builder/publish', 'POST', {id:saved.sequence.id});
    await sweep(); // baseline: nobody at the stage yet
    leads[0].Stage='contacted';
    await sweep();
    assert.equal(db.prepare(`SELECT status FROM followup_v3_enrollments WHERE lead_id=5`).get().status, 'active');
    leads[0].Stage='qualified';
    await sweep();
    const ex=db.prepare(`SELECT status, exit_reason, left_at FROM followup_v3_enrollments WHERE lead_id=5`).get();
    assert.equal(ex.status, 'exited'); assert.equal(ex.exit_reason, 'stage_changed'); assert.ok(ex.left_at);
    leads[0].Stage='contacted';
    await sweep();
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_v3_enrollments WHERE lead_id=5`).get().n, 1, 're-entry "never"');
    // Added by hand, then paused, resumed and moved to the second template.
    const add=await route('/builder/enroll', 'POST', {id:saved.sequence.id, lead_ids:[5]});
    assert.equal(add.done, 1);
    const list=await route('/builder/enrollments', 'GET', null, `/builder/enrollments?id=${saved.sequence.id}&status=active`);
    assert.equal(list.list.length, 1); assert.equal(list.list[0].source, 'manual');
    const id=list.list[0].id;
    assert.equal((await route('/builder/enroll', 'POST', {id:saved.sequence.id, lead_ids:[5]})).skipped.length, 1, 'one campaign at a time');
    await route('/builder/enrollment', 'POST', {action:'pause', ids:[id]});
    await sweep();
    assert.equal(db.prepare(`SELECT reason FROM followup_v3_leads WHERE lead_id=5`).get().reason, 'campaign_paused');
    await route('/builder/enrollment', 'POST', {action:'resume', ids:[id]});
    await route('/builder/enrollment', 'POST', {action:'skip_to', ids:[id], node_id:'n4'});
    await sweep();
    assert.equal(sent.length, 1); assert.equal(sent[0].stepCfg.template_name, 't2');
    assert.equal(db.prepare(`SELECT status FROM followup_v3_enrollments WHERE id=?`).get(id).status, 'active');
    await sweep();
    assert.equal(db.prepare(`SELECT status, exit_reason FROM followup_v3_enrollments WHERE id=?`).get(id).exit_reason, 'finished');
  });

  test('versions, duplicate, export / import, archive, delete', async ()=>{
    leads=[];
    const saved=await route('/builder/save', 'POST', {name:'Goa', trigger:{stage:'contacted'}, nodes:[{type:'wait', days:1}, {type:'template', template_name:'t1'}]});
    const id=saved.sequence.id;
    assert.equal((await route('/builder/publish', 'POST', {id})).version, 1);
    await route('/builder/save', 'POST', {id, name:'Goa', trigger:{stage:'contacted'}, nodes:[...saved.sequence.nodes, {type:'wait', days:2}, {type:'template', template_name:'t2'}]});
    assert.equal((await route('/builder/publish', 'POST', {id})).version, 2);
    const dup=await route('/builder/duplicate', 'POST', {id, name:'Kashmir', stage:'qualified'});
    assert.equal(dup.sequence.name, 'Kashmir'); assert.equal(dup.sequence.trigger.stage, 'qualified'); assert.equal(dup.sequence.nodes.length, 4);
    const exp=await route('/builder/export', 'GET', null, `/builder/export?id=${id}`);
    assert.equal(exp.format, 'leadvyne-campaign');
    const imp=await route('/builder/import', 'POST', {json:exp});
    assert.equal(imp.sequence.nodes.length, 4); assert.equal(imp.sequence.status, 'draft');
    assert.equal((await route('/builder/publish', 'POST', {id:(await route('/builder/save', 'POST', {name:'bad', trigger:{stage:''}, nodes:[]})).sequence.id})).status, 400);
    const all=await route('/builder');
    assert.equal(all.sequences.length, 4); assert.equal(all.overlaps.length, 0, 'only one live campaign at "contacted"');
    await route('/builder/status', 'POST', {id, status:'archived'});
    assert.equal((await route('/builder/delete', 'POST', {id})).ok, true);
    assert.equal((await route('/builder')).sequences.length, 3);
  });
  test('travel: campaigns use the 📌 Status Board stages — the account\'s own list, each lead\'s board status, and a move sets the status', async ()=>{
    const now=Date.now();
    const travel={...client, industry:'travel', flow_json:JSON.stringify({travelStages:[
      {key:'new', label:'New inquiry'}, {key:'first_call', label:'First call done'}, {key:'quote_sent', label:'Quote', hidden:true},
      {key:'c_interested', label:'Interested - decision pending', icon:'✅', grp:'blue', outcome:'open'}]})};
    const troute=(path, method='GET', body=null, url=null)=>fbRoute(env, {...deps(), schedule:async()=>{}}, travel, path, method, body, {email:'owner@acme.com', url:url?new URL('https://x'+url):null});
    const tsweep=async()=>fv3ProcessClient(env, deps(), travel, await fv3GetSettings(env, 42), {now:Date.now()});
    const home=await troute('/builder');
    assert.equal(home.stage_source, 'status_board');
    const ids=home.stages.map(x=>x.id);
    assert.ok(ids.includes('first_call') && ids.includes('c_interested') && ids.includes('booking_closed'));
    assert.ok(!ids.includes('quote_sent'), 'a hidden stage is not offered');
    assert.ok(!ids.includes('contacted'), 'no pipeline stages');
    assert.equal(home.stages.find(x=>x.id==='c_interested').label, '✅ Interested - decision pending');
    leads=[
      {Id:5, Name:'Fathima', Phone:'91905', Stage:'new', TravelStatus:'', CreatedAt:iso(now-2*D), LastCustomerMsgAt:iso(now-3*D)},
      {Id:6, Name:'Joseph', Phone:'91906', Stage:'won', TravelStatus:'', CreatedAt:iso(now-2*D), LastCustomerMsgAt:iso(now-3*D)},
    ];
    const saved=await troute('/builder/save', 'POST', {name:'Interested drip', trigger:{stage:'c_interested'}, nodes:[{type:'template', template_name:'interested_day_1'}, {type:'wait', days:2}, {type:'move_stage', stage:'first_call'}]});
    assert.deepEqual(saved.check.errors, [], JSON.stringify(saved.check));
    assert.equal((await troute('/builder/publish', 'POST', {id:saved.sequence.id})).version, 1);
    await tsweep();
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM followup_v3_enrollments WHERE status!='skipped'`).get().n, 0);
    // Marked "Interested" on the Status Board (TravelStatus) — the pipeline Stage is unchanged.
    leads[0].TravelStatus='c_interested';
    assert.equal((await troute('/builder/preview', 'GET', null, `/builder/preview?id=${saved.sequence.id}`)).matching, 1);
    await tsweep();
    const e=db.prepare(`SELECT * FROM followup_v3_enrollments WHERE lead_id=5`).get();
    assert.equal(e.status, 'active'); assert.equal(e.stage, 'c_interested');
    assert.equal(sent.length, 1); assert.equal(sent[0].stepCfg.template_name, 'interested_day_1');
    // Two days on: the move step runs with the board key.
    db.prepare(`UPDATE followup_v3_enrollments SET anchor_at=? WHERE id=?`).run(iso(now-49*H), e.id);
    await tsweep();
    assert.deepEqual(stageMoves, [{lead:5, to:'first_call'}]);
    // A won lead with no status reads as Booking closed.
    assert.equal(fbTagStage({...leads[1]}, fbBoard(travel)).__fbStage, 'booking_closed');
  });

  test('travel: a status move writes the board fields and keeps Stage in step', ()=>{
    const board=fbBoard({industry:'travel', flow_json:'{}'});
    const at=new Date('2026-12-19T10:00:00Z');
    let p=fbTravelStatusPatch({Id:5, Stage:'new', TravelStatus:'first_call', TravelStatusLog:'[{"to":"first_call"}]'}, 'follow_up_pending', board, at);
    assert.equal(p.TravelStatus, 'follow_up_pending'); assert.equal(p.TravelStatusBy, 'campaign'); assert.equal(p.TravelStatusAt, at.toISOString());
    assert.equal(p.Stage, undefined, 'an open status leaves an open lead\'s Stage alone');
    const log=JSON.parse(p.TravelStatusLog);
    assert.deepEqual(log[0], {at:at.toISOString(), by:'campaign', from:'first_call', to:'follow_up_pending', note:'Campaign step'}); assert.equal(log.length, 2);
    assert.equal(fbTravelStatusPatch({Id:5, Stage:'new'}, 'lost', board, at).Stage, 'lost');
    assert.equal(fbTravelStatusPatch({Id:5, Stage:'new'}, 'booking_closed', board, at).Stage, 'won');
    assert.equal(fbTravelStatusPatch({Id:5, Stage:'won'}, 'first_call', board, at).Stage, 'new', 'an open status reopens a won lead');
    assert.equal(fbBoard({industry:'real_estate'}), null);
  });
});
