// Follow-up V3: stages & steps on/off switches, and My templates (write, submit, use for a step).
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {fv3Config, fv3Decide, fv3StageConfig, fv3StepList, fv3StageOff, fv3StepsOff, fv3ReengageFor, fv3CustomTemplate, fv3TemplateUses,
  fv3TemplatesRoute, fv3SaveSettings, fv3GetSettings, fv3EnsureSchema, fv3Setup, FV3_DEFAULTS, fv3VerifyTemplate, fv3Checklist} from './followup-v3.js';

const H=3600000, D=24*H, T=iso=>Date.parse(iso);
const steps={
  1:{step:1, type:'session', hours:1, message:'Hi {name}, A1'},
  2:{step:2, type:'session', hours:6, message:'Hi {name}, A2'},
  3:{step:3, type:'template', template_name:'tpl3', template_body_vars:1},
  4:{step:4, type:'template', template_name:'tpl4', template_body_vars:1},
  5:{step:5, type:'template', template_name:'tpl5', template_body_vars:1},
};
const lead=(o={})=>({Id:7, Name:'Asha', Stage:'new', CreatedAt:'2026-10-05T10:00:00Z', LastCustomerMsgAt:'2026-10-10T10:00:00Z', ...o});
const decide=(cfg, l={}, o={})=>fv3Decide({lead:lead(l), steps, cfg:fv3Config(cfg), enabledAt:'2026-10-01T00:00:00Z', now:o.now??T('2026-10-10T12:00:00Z'), tz:'UTC',
  reengageReady:!!o.reengageReady, state:o.state||null, sends:o.sends||[]});

describe('stages & steps on/off', ()=>{
  test('everything is on by default', ()=>{
    assert.deepEqual(FV3_DEFAULTS.stages_off, []); assert.deepEqual(FV3_DEFAULTS.steps_off, []);
    assert.equal(decide({}).status, 'due');
  });

  test('config keeps only real steps and stage ids', ()=>{
    assert.deepEqual(fv3StepList([3, '1', 99, 'x', 3, 6]), [1, 3, 6]);
    const cfg=fv3Config({stages_off:[' contacted ', '', 'contacted'], steps_off:[0, 2, 12]});
    assert.deepEqual(cfg.stages_off, ['contacted']); assert.deepEqual(cfg.steps_off, [2]);
    assert.deepEqual(fv3StageConfig({quote_sent:{steps_off:[1, 5, 50]}}).quote_sent, {steps_off:[1, 5]});
  });

  test('a stage switched off gets no follow-ups (case-insensitive); other stages keep going', ()=>{
    const cfg={stages_off:['Contacted']};
    const d=decide(cfg, {Stage:'contacted'});
    assert.equal(d.status, 'not_enrolled'); assert.equal(d.reason, 'stage_off');
    assert.equal(decide(cfg, {Stage:'qualified'}).status, 'due');
    // "new" covers leads with no stage at all.
    assert.equal(decide({stages_off:['new']}, {Stage:''}).reason, 'stage_off');
    assert.ok(fv3StageOff(fv3Config({stages_off:['new']}), ''));
  });

  test('a lead your team started by hand still gets follow-ups at a switched-off stage', ()=>{
    const d=decide({stages_off:['new']}, {}, {state:{manual:'enrolled', manual_at:'2026-10-10T10:30:00Z'}});
    assert.equal(d.status, 'due');
  });

  test('a step switched off for every stage is passed over: the next step takes its place', ()=>{
    const d=decide({steps_off:[1]});
    assert.equal(d.next.step, 2);
    assert.equal(d.steps[0].state, 'off');
  });

  test('a step switched off for one stage only', ()=>{
    const cfg={stage_sequences:{contacted:{steps_off:[1, 2]}}};
    const d=decide(cfg, {Stage:'contacted'}, {now:T('2026-10-11T11:30:00Z')});
    assert.equal(d.next.step, 3);
    assert.deepEqual(d.steps.slice(0, 2).map(s=>s.state), ['off', 'off']);
    assert.equal(decide(cfg, {Stage:'new'}).next.step, 1);
    assert.deepEqual([...fv3StepsOff(fv3Config({steps_off:[4], ...cfg}), 'contacted')].sort(), [1, 2, 4]);
  });

  test('every step off → not enrolled, with its own reason', ()=>{
    const d=decide({steps_off:[1, 2, 3, 4, 5, 6]});
    assert.equal(d.reason, 'steps_off');
    // Re-engage still on → the lead waits for it rather than being dropped.
    assert.notEqual(decide({steps_off:[1, 2, 3, 4, 5]}, {}, {reengageReady:true}).reason, 'steps_off');
  });

  test('re-engage (step 6) can be switched off without touching the re-engage setting', ()=>{
    const sends=[1, 2, 3, 4, 5].map(s=>({step:s, kind:'ladder', sent_at:'2026-10-10T1'+s+':00:00Z'}));
    const now=T('2026-11-20T12:00:00Z');
    assert.equal(decide({}, {}, {reengageReady:true, sends, now}).next.step, 6);
    const off=decide({steps_off:[6]}, {}, {reengageReady:true, sends, now});
    assert.equal(off.status, 'completed'); assert.equal(off.next, null);
  });

  test('proposal stage: its own steps can be switched off one by one', ()=>{
    const d=fv3Decide({lead:lead({Stage:'proposal_sent', LastCustomerMsgAt:'2026-10-09T08:00:00Z'}), steps, cfg:fv3Config({steps_off:[], stage_sequences:{proposal_sent:{steps_off:[7]}}}),
      enabledAt:'2026-10-01T00:00:00Z', now:T('2026-10-13T12:00:00Z'), tz:'UTC', proposal:{at:'2026-10-09T09:00:00Z'}, trackTemplates:{7:{name:'p1'}, 8:{name:'p2'}, 9:{name:'p3'}}});
    assert.equal(d.next.step, 8);
  });
});

describe('My templates', ()=>{
  test('validates the wording the way WhatsApp does', ()=>{
    const ok=fv3CustomTemplate({label:'Diwali Offer!', body:'Hi {{1}}, {{2}} has a Diwali offer on {{3}}. Reply STOP to opt out.', params:['name', 'business', 'interest']}, {businessName:'Acme'});
    assert.equal(ok.kind, 'custom_diwali_offer'); assert.equal(ok.name, 'lv_diwali_offer');
    assert.deepEqual(ok.example, ['Asha', 'Acme', 'your enquiry']); assert.equal(ok.category, 'MARKETING');
    assert.match(fv3CustomTemplate({label:'', body:'Hello there friend'}).error, /name/);
    assert.match(fv3CustomTemplate({label:'x', body:'Hi {{1}}, a note {{3}} here'}).error, /\{\{2\}\} is missing/);
    assert.match(fv3CustomTemplate({label:'x', body:'{{1}}, your order is ready to go'}).error, /starts or ends/);
    assert.match(fv3CustomTemplate({label:'x', body:'Your order is ready, {{1}}.'}).error, /starts or ends/);
    assert.match(fv3CustomTemplate({label:'x', body:'Hi {{name}}, your order is ready'}).error, /numbered/);
    assert.match(fv3CustomTemplate({label:'x', body:'Hi there,\n\n\nyour order'}).error, /empty line/);
    assert.match(fv3CustomTemplate({label:'x', body:'Hello friend, how are you', language:'English'}).error, /language/i);
    // No variables at all is fine; params default by position.
    assert.deepEqual(fv3CustomTemplate({label:'Plain', body:'Hello, your order is on its way.'}).params, []);
    assert.deepEqual(fv3CustomTemplate({label:'x', body:'Hi {{1}}, from {{2}} ok'}).params, ['name', 'business']);
    assert.equal(fv3CustomTemplate({label:'x', body:'Hi {{ 1 }}, from us ok', category:'utility'}).body, 'Hi {{1}}, from us ok');
  });

  test('finds every step a template is used for', ()=>{
    const cfg=fv3Config({reengage_template:{template_name:'lv_a'}, stage_sequences:{contacted:{3:{template_name:'lv_a'}, reengage:{template_name:'lv_a'}}}});
    assert.deepEqual(fv3TemplateUses('lv_a', {cfg, steps:{4:{template_name:'lv_a'}}}),
      [{stage:'', step:4}, {stage:'', step:6}, {stage:'contacted', step:3}, {stage:'contacted', step:6}]);
  });

  test('the account\'s own generic re-engage template wins over the automatic one', ()=>{
    const templates=[{kind:'reengage', status:'APPROVED', name:'lv_followup_reengage'}];
    assert.equal(fv3ReengageFor('new', {templates, cfg:fv3Config({})}).template.name, 'lv_followup_reengage');
    const own=fv3ReengageFor('new', {templates, cfg:fv3Config({reengage_template:{template_name:'lv_mine', template_language:'ml'}})});
    assert.deepEqual(own.template, {name:'lv_mine', language:'ml', own:true});
  });
});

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

describe('My templates routes (D1)', ()=>{
  let db, env, realFetch, posts, status;
  const client={Id:42, client_name:'Acme', industry:'travel', bot_config:JSON.stringify({timezone:'UTC'})};
  const deps={metaCreds:()=>({waba_id:'W', wa_token:'tok'})};
  beforeEach(async ()=>{
    db=freshDb(); env={DB:d1(db)}; realFetch=globalThis.fetch; posts=[]; status='PENDING';
    await fv3EnsureSchema(env);
    globalThis.fetch=async (url, opts={})=>{
      if((opts.method||'GET')==='POST'){
        const body=JSON.parse(opts.body); posts.push(body);
        if(body.name==='lv_taken') return new Response(JSON.stringify({error:{message:'Template name already exists', code:2388023}}), {status:400});
        return new Response(JSON.stringify({id:'1', status:'PENDING'}));
      }
      const name=new URL(String(url)).searchParams.get('name');
      return new Response(JSON.stringify({data:[{name, status, language:'en', components:[{type:'BODY', text:'Hi {{1}} from {{2}} ok'}]}]}));
    };
  });
  afterEach(()=>{ globalThis.fetch=realFetch; });
  const route=(path, method='POST', body={})=>fv3TemplatesRoute(env, deps, client, path, method, body);

  test('create → submitted with its example; approved → used for a stage step; delete refused while used', async ()=>{
    await fv3SaveSettings(env, 42, {enabled:true});
    let r=await route('/templates', 'POST', {label:'Weekend offer', body:'Hi {{1}}, {{2}} has a weekend offer for you. Reply STOP to opt out.', params:['name', 'business']});
    assert.ok(r.ok, r.error);
    assert.equal(posts[0].name, 'lv_weekend_offer');
    assert.deepEqual(posts[0].components[0].example, {body_text:[['Asha', 'Acme']]});
    assert.equal(r.template.status, 'PENDING'); assert.equal(r.template.custom, true);
    assert.equal(r.template.body, 'Hi {{1}}, {{2}} has a weekend offer for you. Reply STOP to opt out.');

    // Pending can't be used yet.
    r=await route('/templates/assign', 'POST', {kind:'custom_weekend_offer', stage:'contacted', step:4});
    assert.equal(r.status, 409);
    // Same name again while pending → refused.
    assert.equal((await route('/templates', 'POST', {label:'Weekend offer', body:'Hello {{1}}, something else here.'})).status, 409);

    status='APPROVED';
    r=await route('/templates/check');
    assert.equal(r.list.find(t=>t.kind==='custom_weekend_offer').status, 'APPROVED');
    r=await route('/templates/assign', 'POST', {kind:'custom_weekend_offer', stage:'contacted', step:4});
    assert.ok(r.ok, r.error);
    let cfg=(await fv3GetSettings(env, 42)).cfg;
    assert.deepEqual(cfg.stage_sequences.contacted[4], {template_name:'lv_weekend_offer', template_language:'en'});
    assert.deepEqual(r.list.find(t=>t.kind==='custom_weekend_offer').uses, [{stage:'contacted', step:4}]);

    // Every stage, day 1 → the ladder row, sized for its 2 variables.
    await route('/templates/assign', 'POST', {kind:'custom_weekend_offer', stage:'', step:3});
    const row=db.prepare(`SELECT template_name, template_body_vars FROM followup_ladder_steps WHERE client_id=42 AND step=3`).get();
    assert.deepEqual({...row}, {template_name:'lv_weekend_offer', template_body_vars:2});
    // Generic re-engage.
    await route('/templates/assign', 'POST', {kind:'custom_weekend_offer', stage:'', step:6});
    assert.equal((await fv3GetSettings(env, 42)).cfg.reengage_template.template_name, 'lv_weekend_offer');

    r=await route('/templates/delete', 'POST', {kind:'custom_weekend_offer'});
    assert.equal(r.status, 409); assert.equal(r.uses.length, 3);
    for(const [stage, step] of [['contacted', 4], ['', 3], ['', 6]]) await route('/templates/assign', 'POST', {kind:'', stage, step});
    cfg=(await fv3GetSettings(env, 42)).cfg;
    assert.equal(cfg.stage_sequences.contacted, undefined); assert.equal(cfg.reengage_template, null);
    r=await route('/templates/delete', 'POST', {kind:'custom_weekend_offer'});
    assert.ok(r.ok); assert.equal(r.list.filter(t=>t.custom).length, 0);
  });

  test('↻ Recreate: a failed automatic template goes again under its own name, a rejected one as _v2, an approved one is refused', async ()=>{
    const now=new Date().toISOString();
    db.prepare(`INSERT INTO followup_v3_templates (client_id, kind, name, language, status, params, attempt, error, submitted_at, checked_at, body, label, category) VALUES (42,'s3','lv_followup_s3','en','ERROR','["name","business","interest"]',1,'Unsupported post request',?,?,'Hi {{1}}, {{2}} here about {{3}}. Reply STOP to opt out.','','MARKETING')`).run(now, now);
    let r=await route('/templates/recreate', 'POST', {kind:'s3'});
    assert.ok(r.ok, r.error);
    assert.equal(posts[0].name, 'lv_followup_s3');
    assert.equal(posts[0].components[0].text, 'Hi {{1}}, {{2}} here about {{3}}. Reply STOP to opt out.');
    assert.equal(posts[0].components[0].example.body_text[0].length, 3);
    let t=r.list.find(x=>x.kind==='s3'); assert.equal(t.status, 'PENDING'); assert.equal(t.error, '');
    // Approved / pending → refused.
    assert.equal((await route('/templates/recreate', 'POST', {kind:'s3'})).status, 409);
    // A rejected template of the merchant's → _v2 with the same wording.
    db.prepare(`INSERT INTO followup_v3_templates (client_id, kind, name, language, status, params, attempt, error, submitted_at, checked_at, body, label, category) VALUES (42,'custom_offer','lv_offer','en','REJECTED','["name"]',1,'',?,?,'Hello {{1}}, our offer is open this week.','Offer','UTILITY')`).run(now, now);
    r=await route('/templates/recreate', 'POST', {kind:'custom_offer'});
    assert.ok(r.ok, r.error);
    assert.equal(posts[1].name, 'lv_offer_v2'); assert.equal(posts[1].category, 'UTILITY');
    // Still failing at WhatsApp → the error comes back with the list.
    db.prepare(`UPDATE followup_v3_templates SET status='ERROR' WHERE kind='s3'`).run();
    globalThis.fetch=async ()=>new Response(JSON.stringify({error:{message:'Unsupported post request. Object with ID 981 does not exist'}}), {status:400});
    r=await route('/templates/recreate', 'POST', {kind:'s3'});
    assert.equal(r.status, 502); assert.match(r.error, /Unsupported post request/);
    assert.equal(r.list.find(x=>x.kind==='s3').status, 'ERROR');
  });

  test('template check: Meta first; when Meta refuses the business account ID, the inbox\'s synced list answers', async ()=>{
    const inbox=[{name:'no_reply_25_hrs', language:'ml', status:'APPROVED', components:[{type:'BODY', text:'Hi {{1}}, നമസ്കാരം {{2}}'}]}, {name:'no_replay_after_3days', language:'en', status:'APPROVED', components:[]}];
    const d={inboxTemplates:async()=>inbox};
    status='APPROVED';
    let v=await fv3VerifyTemplate(env, d, client, {waba_id:'W', wa_token:'t'}, {name:'x', language:'en'});
    assert.equal(v.via, 'meta'); assert.equal(v.status, 'APPROVED');
    globalThis.fetch=async ()=>new Response(JSON.stringify({error:{message:'Unsupported post request. Object with ID 981 does not exist'}}), {status:400});
    v=await fv3VerifyTemplate(env, d, client, {waba_id:'981', wa_token:'t'}, {name:'no_reply_25_hrs', language:'ml'});
    assert.deepEqual({status:v.status, vars:v.vars, via:v.via}, {status:'APPROVED', vars:2, via:'inbox'});
    v=await fv3VerifyTemplate(env, d, client, {waba_id:'981', wa_token:'t'}, {name:'no_replay_after_3days', language:'ml'});
    assert.equal(v.status, 'NOT_FOUND'); assert.match(v.error, /Approved in en/);
    await assert.rejects(fv3VerifyTemplate(env, {inboxTemplates:async()=>null}, client, {waba_id:'981', wa_token:'t'}, {name:'x', language:'en'}), /verification failed/);
    // The setup checklist shows the real status of the merchant's own day 1/3/7 templates.
    await fv3SaveSettings(env, 42, {enabled:true});
    const now=new Date().toISOString();
    for(const [step, name] of [[3, 'no_reply_25_hrs'], [4, 'no_replay_after_3days'], [5, 'no_reply_followup_final']])
      db.prepare(`INSERT INTO followup_ladder_steps (client_id, step, type, hours, message, template_name, template_language, updated_at) VALUES (42,?,'template',24,'',?,'ml',?)`).run(step, name, now);
    const items=await fv3Checklist(env, {...d, metaCreds:()=>({waba_id:'981', wa_token:'t'})}, client, await fv3GetSettings(env, 42));
    const by=k=>items.find(i=>i.key===k);
    assert.equal(by('step3').status, 'APPROVED'); assert.equal(by('step3').ok, true);
    assert.equal(by('step4').status, 'NOT_FOUND'); assert.match(by('step4').error, /Approved in en/);
    assert.equal(by('step5').status, 'NOT_FOUND');
  });

  test('a name taken in WhatsApp Manager is an error to fix, and a rejected one can be resubmitted as _v2', async ()=>{
    let r=await route('/templates', 'POST', {label:'taken', body:'Hello {{1}}, this is a note.'});
    assert.equal(r.status, 502); assert.match(r.error, /already exists/);
    r=await route('/templates', 'POST', {label:'Promo', body:'Hello {{1}}, this is a promo.'});
    db.prepare(`UPDATE followup_v3_templates SET status='REJECTED' WHERE kind='custom_promo'`).run();
    r=await route('/templates', 'POST', {label:'Promo', body:'Hello {{1}}, this is our better promo.'});
    assert.ok(r.ok, r.error); assert.equal(posts.at(-1).name, 'lv_promo_v2');
  });

  test('no WhatsApp API → clear error; delete only removes your own templates', async ()=>{
    const r=await fv3TemplatesRoute(env, {metaCreds:()=>null}, client, '/templates', 'POST', {label:'x', body:'Hello {{1}}, a note.'});
    assert.equal(r.status, 400); assert.match(r.error, /WhatsApp Cloud API/);
    assert.equal((await route('/templates/delete', 'POST', {kind:'s3'})).status, 400);
  });

  test('setup submits nothing for steps and stages that are switched off', async ()=>{
    const s=await fv3SaveSettings(env, 42, {enabled:true, industry:'travel', config:{steps_off:[4, 6]}});
    await fv3Setup(env, {...deps, ai:async()=>null}, client, s);
    assert.deepEqual(posts.map(p=>p.name), ['lv_followup_s3', 'lv_followup_s5']);
  });
});
