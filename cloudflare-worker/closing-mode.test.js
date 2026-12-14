// Closing Mode (closing-mode.js) — pure core: price/quote detection, entry, the stage machine on a
// customer message, the follow-up decision, the prompt section and the below-floor reply guard.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  cmConfig, cmFindPrices, cmDetectReplyQuote, cmDetectIntent, cmEntryFor, cmOnCustomerMessage, cmDecide,
  cmPromptSection, cmGuardReply, cmFloorAmount, cmShouldAlert, cmLeadOutcome, cmFixedMessage, cmCheckFollowup, cmOutOfQuiet,
} from './closing-mode.js';

const H=3600000, D=24*H;
const T=(iso)=>Date.parse(iso);
const on=(o={})=>cmConfig({enabled:true, quiet_start:21, quiet_end:9, ...o});

describe('cmConfig', ()=>{
  test('off by default, sane defaults, clamps', ()=>{
    const c=cmConfig(undefined);
    assert.equal(c.enabled, false);
    assert.deepEqual(c.ladder_hours, [3, 24, 72, 120, 216]);
    assert.equal(c.max_discount_pct, 0);
    const d=cmConfig({enabled:true, max_discount_pct:200, approval_above_pct:150, max_messages:99, ladder_hours:'2, 30,x'});
    assert.equal(d.max_discount_pct, 90);
    assert.equal(d.approval_above_pct, 90);
    assert.equal(d.max_messages, 12);
    assert.deepEqual(d.ladder_hours, [2, 30]);
  });
  test('accepts a JSON string', ()=>{
    assert.equal(cmConfig('{"enabled":true,"max_discount_pct":5}').max_discount_pct, 5);
    assert.equal(cmConfig('not json').enabled, false);
  });
});

describe('price detection', ()=>{
  test('finds Indian and Gulf formats', ()=>{
    assert.deepEqual(cmFindPrices('Total ₹1,25,000 only').map(p=>p.amount), [125000]);
    assert.deepEqual(cmFindPrices('Rs. 4500/- per person').map(p=>p.amount), [4500]);
    assert.deepEqual(cmFindPrices('INR 1.2 lakh').map(p=>p.amount), [120000]);
    assert.deepEqual(cmFindPrices('AED 3,400 and SAR 900').map(p=>p.amount), [3400, 900]);
    assert.deepEqual(cmFindPrices('12,500/- all inclusive').map(p=>p.amount), [12500]);
    assert.deepEqual(cmFindPrices('15k rupees').map(p=>p.amount), [15000]);
  });
  test('ignores plain numbers, dates and phone numbers', ()=>{
    assert.deepEqual(cmFindPrices('We have 4 rooms on 14 March, call 9876543210'), []);
  });
  test('full vs soft quote', ()=>{
    assert.equal(cmDetectReplyQuote('The total for 4 people is ₹1,20,000 including taxes.').mode, 'full');
    assert.equal(cmDetectReplyQuote('The 5-day package is ₹45,000 per person.').mode, 'full');
    assert.equal(cmDetectReplyQuote('Packages start from ₹38,000.').mode, 'soft');
    assert.equal(cmDetectReplyQuote('Rooms are around ₹3,000 - ₹5,000 per night.').mode, 'soft');
    assert.equal(cmDetectReplyQuote('Shirts ₹499, jeans ₹999, shoes ₹1,499').mode, 'soft');
    assert.equal(cmDetectReplyQuote('Sure, we are open till 9pm.'), null);
    assert.equal(cmDetectReplyQuote('Blue cotton shirt — ₹499').mode, 'soft'); // a bare item price
    assert.equal(cmDetectReplyQuote('Your package for 3 nights comes to ₹42,000').mode, 'full');
  });
  test('the full quote amount is the largest figure', ()=>{
    assert.equal(cmDetectReplyQuote('₹30,000 per person, total ₹1,20,000 for 4').amount, 120000);
  });
  test('customer intent', ()=>{
    assert.equal(cmDetectIntent('How do I pay?'), 'pay');
    assert.equal(cmDetectIntent('send the payment link'), 'pay');
    assert.equal(cmDetectIntent('ok book it'), 'pay');
    assert.equal(cmDetectIntent('what is the final price?'), 'negotiate');
    assert.equal(cmDetectIntent('any discount?'), 'negotiate');
    assert.equal(cmDetectIntent('thoda kam karo'), 'negotiate');
    assert.equal(cmDetectIntent('what time do you open'), null);
  });
});

describe('cmEntryFor', ()=>{
  const now=T('2026-12-01T10:00:00Z');
  test('off → nothing', ()=>{
    assert.equal(cmEntryFor({cfg:cmConfig({}), event:{kind:'proposal'}, now}), null);
  });
  test('proposal starts full closing with an expiry', ()=>{
    const e=cmEntryFor({cfg:on(), event:{kind:'proposal', title:'Umrah Premium'}, now});
    assert.equal(e.mode, 'full'); assert.equal(e.stage, 'quoted'); assert.equal(e.quoted_item, 'Umrah Premium');
    assert.equal(e.quote_expires_at, '2026-12-08T10:00:00.000Z');
    assert.equal(e.alert_due, 1);
  });
  test('soft quote only when soft mode is on', ()=>{
    assert.equal(cmEntryFor({cfg:on(), event:{kind:'reply', mode:'soft', amount:38000}, now}).mode, 'soft');
    assert.equal(cmEntryFor({cfg:on({soft_mode:false}), event:{kind:'reply', mode:'soft', amount:38000}, now}), null);
  });
  test('soft → full upgrade, never full → soft', ()=>{
    const soft={stage:'checkin', mode:'soft', quoted_amount:38000, quoted_at:'2026-11-30T10:00:00Z', followups_sent:1};
    const up=cmEntryFor({cfg:on(), state:soft, event:{kind:'reply', mode:'full', amount:152000}, now});
    assert.equal(up.mode, 'full'); assert.equal(up.stage, 'quoted'); assert.equal(up.followups_sent, 0);
    const full={...soft, mode:'full', quoted_amount:152000};
    const down=cmEntryFor({cfg:on(), state:full, event:{kind:'reply', mode:'soft', amount:38000}, now});
    assert.equal(down.mode, 'full');
  });
  test('the same quote repeated does not restart the ladder', ()=>{
    const s={stage:'checkin', mode:'full', quoted_amount:120000, followups_sent:2};
    assert.equal(cmEntryFor({cfg:on(), state:s, event:{kind:'reply', mode:'full', amount:120000}, now}), null);
  });
  test('buying intent starts full closing at commit / negotiate', ()=>{
    assert.equal(cmEntryFor({cfg:on(), event:{kind:'intent', intent:'pay'}, now}).stage, 'commit');
    const n=cmEntryFor({cfg:on(), event:{kind:'intent', intent:'negotiate'}, now});
    assert.equal(n.stage, 'negotiate'); assert.equal(n.blocker, 'price');
    assert.equal(cmEntryFor({cfg:on({intent_trigger:false}), event:{kind:'intent', intent:'pay'}, now}), null);
  });
  test('no entry for handed-over, won or opted-out leads', ()=>{
    assert.equal(cmEntryFor({cfg:on(), event:{kind:'proposal'}, lead:{Handover:'Yes'}, now}), null);
    assert.equal(cmEntryFor({cfg:on(), event:{kind:'proposal'}, lead:{Stage:'Converted'}, now}), null);
    assert.equal(cmEntryFor({cfg:on(), event:{kind:'proposal'}, lead:{OptOut:'Yes'}, now}), null);
  });
});

describe('cmOnCustomerMessage', ()=>{
  const base={stage:'quoted', mode:'full', quoted_amount:100000};
  const now=T('2026-12-01T10:00:00Z');
  const on_=(text, extra={})=>cmOnCustomerMessage({state:{...base, ...extra.state}, text, now, objection:extra.objection, sentiment:extra.sentiment});
  test('positive reply moves to commit', ()=>assert.equal(on_('Yes looks good').stage, 'commit'));
  test('a question moves to check-in', ()=>assert.equal(on_('Is breakfast included?').stage, 'checkin'));
  test('price push → negotiate', ()=>{ const p=on_('too expensive'); assert.equal(p.stage, 'negotiate'); assert.equal(p.blocker, 'price'); });
  test('classifier objection → blocker', ()=>{ const p=on_('hmm not sure about you guys', {objection:'trust'}); assert.equal(p.stage, 'blocker'); assert.equal(p.blocker, 'trust'); });
  test('ask family → parked with decision_maker and a date', ()=>{
    const p=on_('I will ask my husband and tell you tomorrow');
    assert.equal(p.stage, 'parked'); assert.equal(p.blocker, 'decision_maker');
    assert.ok(Date.parse(p.parked_until)>now);
  });
  test('no → lost', ()=>{ const p=on_('Not interested, thanks'); assert.equal(p.stage, 'lost'); assert.equal(p.closed_reason, 'customer_declined'); });
  test('pay intent → commit, or pay when a link exists', ()=>{
    assert.equal(on_('how to pay?').stage, 'commit');
    assert.equal(on_('how to pay?', {state:{pay_link_url:'https://rzp.io/x'}}).stage, 'pay');
  });
  test('any reply resets the ladder counter', ()=>assert.equal(on_('ok').followups_since_reply, 0));
  test('closed states are not moved', ()=>assert.equal(cmOnCustomerMessage({state:{stage:'won'}, text:'hi'}), null));
});

describe('cmDecide', ()=>{
  const cfg=on();
  const q='2026-12-01T05:00:00Z'; // 10:30 IST
  const st=(o={})=>({stage:'quoted', mode:'full', quoted_at:q, quoted_amount:100000, followups_sent:0, followups_since_reply:0, ...o});
  test('first follow-up 3h after the quote', ()=>{
    let d=cmDecide({state:st(), cfg, now:T('2026-12-01T06:00:00Z')});
    assert.equal(d.status, 'waiting'); assert.equal(d.kind, 'ladder'); assert.equal(d.step, 1); assert.equal(d.purpose, 'reaction');
    assert.equal(d.due_at, '2026-12-01T08:00:00.000Z');
    d=cmDecide({state:st(), cfg, now:T('2026-12-01T08:01:00Z')});
    assert.equal(d.status, 'due');
  });
  test('later steps are spaced from the previous send', ()=>{
    const d=cmDecide({state:st({followups_sent:1, followups_since_reply:1, last_followup_at:'2026-12-01T08:00:00Z'}), cfg, now:T('2026-12-01T09:00:00Z')});
    assert.equal(d.step, 2); assert.equal(d.purpose, 'value');
    assert.equal(d.due_at, '2026-12-02T05:00:00.000Z'); // +21h (24-3)
  });
  test('quiet hours push a due time to the morning', ()=>{
    // Quote at 20:00 IST → +3h = 23:00 IST is quiet → 09:00 IST next day
    const d=cmDecide({state:st({quoted_at:'2026-12-01T14:30:00Z'}), cfg, now:T('2026-12-01T15:00:00Z')});
    assert.equal(d.due_at, '2026-12-02T03:30:00.000Z');
  });
  test('ladder exhausted → done; cap → done', ()=>{
    assert.equal(cmDecide({state:st({followups_since_reply:5, followups_sent:5}), cfg}).status, 'done');
    assert.equal(cmDecide({state:st({followups_sent:6}), cfg}).reason, 'cap_reached');
  });
  test('soft closing uses the soft ladder', ()=>{
    const d=cmDecide({state:st({mode:'soft'}), cfg, now:T('2026-12-01T06:00:00Z')});
    assert.equal(d.purpose, 'qualify'); assert.equal(d.due_at, '2026-12-01T11:00:00.000Z');
    assert.equal(cmDecide({state:st({mode:'soft', followups_since_reply:2}), cfg}).close, 'expired');
  });
  test('opened-but-unpaid link beats the ladder', ()=>{
    const d=cmDecide({state:st({stage:'pay', pay_link_url:'u', pay_link_at:'2026-12-01T05:10:00Z', pay_link_opened_at:'2026-12-01T05:20:00Z'}), cfg, now:T('2026-12-01T06:10:00Z')});
    assert.equal(d.kind, 'unpaid_link'); assert.equal(d.status, 'due'); assert.equal(d.due_at, '2026-12-01T06:05:00.000Z');
  });
  test('unopened link resent once after 24h', ()=>{
    const s=st({stage:'pay', pay_link_url:'u', pay_link_at:'2026-12-01T05:10:00Z', last_customer_at:'2026-12-01T05:00:00Z'});
    const d=cmDecide({state:s, cfg, now:T('2026-12-02T05:11:00Z')});
    assert.equal(d.kind, 'link_resend'); assert.equal(d.status, 'due');
    const after=cmDecide({state:{...s, link_resent_at:'2026-12-02T05:11:00Z', last_followup_at:'2026-12-02T05:11:00Z'}, cfg, now:T('2026-12-02T06:00:00Z')});
    assert.equal(after.kind, 'ladder');
  });
  test('paid link → no payment nudges', ()=>{
    const d=cmDecide({state:st({pay_link_url:'u', pay_link_opened_at:q, pay_paid_at:q}), cfg, now:T('2026-12-01T06:00:00Z')});
    assert.equal(d.kind, 'ladder');
  });
  test('parked waits until the promised date', ()=>{
    const d=cmDecide({state:st({stage:'parked', parked_until:'2026-12-05T04:30:00Z'}), cfg, now:T('2026-12-02T06:00:00Z')});
    assert.equal(d.kind, 'parked'); assert.equal(d.status, 'waiting'); assert.equal(d.due_at, '2026-12-05T04:30:00.000Z');
  });
  test('stops for handover, closes on won/lost lead stage, off when disabled', ()=>{
    assert.equal(cmDecide({state:st(), cfg, lead:{Handover:'Yes'}}).status, 'human');
    const w=cmDecide({state:st(), cfg, lead:{Stage:'Converted'}}); assert.equal(w.status, 'closed'); assert.equal(w.close, 'won');
    assert.equal(cmDecide({state:st(), cfg, lead:{Stage:'Lost'}}).close, 'lost');
    assert.equal(cmDecide({state:st(), cfg:cmConfig({})}).status, 'stopped');
    assert.equal(cmDecide({state:st({stage:'won'}), cfg}).status, 'closed');
  });
});

describe('prompt + guard', ()=>{
  const state={stage:'negotiate', mode:'full', quoted_amount:100000, quoted_item:'Umrah Premium', quote_expires_at:'2026-12-08T10:00:00Z', blocker:'price', concessions_json:'[]'};
  test('no discount allowed by default', ()=>{
    const p=cmPromptSection(state, on(), {currency:'₹'});
    assert.match(p, /CLOSING MODE/);
    assert.match(p, /Umrah Premium — ₹ 1,00,000/);
    assert.match(p, /Never offer a cash discount/);
    assert.match(p, /valid until 2026-12-08/);
    assert.match(p, /exactly ONE question or next step/);
  });
  test('floor shown when a discount is allowed', ()=>{
    const cfg=on({max_discount_pct:5});
    assert.equal(cmFloorAmount(state, cfg), 95000);
    assert.match(cmPromptSection(state, cfg, {currency:'₹'}), /Lowest price you may ever state: ₹ 95,000/);
  });
  test('soft closing asks for facts, not payment', ()=>{
    assert.match(cmPromptSection({...state, mode:'soft', stage:'quoted'}, on()), /SOFT CLOSING/);
  });
  test('closed state → no section', ()=>assert.equal(cmPromptSection({...state, stage:'won'}, on()), ''));
  test('guard blocks a price below the floor, allows deposits and the quote', ()=>{
    const cfg=on({max_discount_pct:5});
    assert.equal(cmGuardReply('Ok, final price ₹90,000 for you', state, cfg).ok, false);
    assert.equal(cmGuardReply('Best I can do is ₹95,000', state, cfg).ok, true);
    assert.equal(cmGuardReply('Pay ₹5,000 deposit to block, balance later. Total ₹1,00,000', state, cfg).ok, true);
    assert.equal(cmGuardReply('For you I can do ₹99,000', state, on()).ok, false); // no discount allowed
    // Naming a cheaper alternative is not a discount.
    assert.equal(cmGuardReply('Our Standard package is ₹80,000 if you prefer a simpler hotel.', state, cfg).ok, true);
    assert.equal(cmGuardReply('Our Standard package is ₹80,000. For you, best price ₹90,000.', state, cfg).ok, false);
    assert.equal(cmGuardReply('₹90,000', {...state, stage:'won'}, cfg).ok, true);
  });
  test('follow-ups are checked against the floor and keep the link', ()=>{
    const cfg=on();
    assert.equal(cmCheckFollowup('Special price ₹80,000 today!', 'urgency', state, cfg), false);
    assert.equal(cmCheckFollowup('Here you go', 'payment_resend', {...state, pay_link_url:'https://rzp.io/a'}, cfg), false);
    assert.equal(cmCheckFollowup('Here you go https://rzp.io/a', 'payment_resend', {...state, pay_link_url:'https://rzp.io/a'}, cfg), true);
  });
});

describe('misc', ()=>{
  test('alert threshold', ()=>{
    assert.equal(cmShouldAlert(on(), {mode:'full', quoted_amount:900000}), false);
    assert.equal(cmShouldAlert(on({hot_alert_amount:500000}), {mode:'full', quoted_amount:900000}), true);
    assert.equal(cmShouldAlert(on({hot_alert_amount:500000}), {mode:'soft', quoted_amount:900000}), false);
    assert.equal(cmShouldAlert(on({hot_alert_always:true}), {mode:'full', alerted_at:'x'}), false);
  });
  test('lead outcome', ()=>{
    assert.equal(cmLeadOutcome({Stage:'Converted'}).stage, 'won');
    assert.equal(cmLeadOutcome({Stage:'Closed Lost'}).stage, 'lost');
    assert.equal(cmLeadOutcome({Stage:'Qualified'}), null);
  });
  test('fixed wording fills placeholders; urgency without an expiry falls back', ()=>{
    const s={quoted_item:'Umrah Premium', quote_expires_at:'2026-12-08T00:00:00Z'};
    assert.equal(cmFixedMessage('urgency', s, {Name:'Asha K'}, on()), 'Hi Asha, just a heads-up: the price I shared is valid until 2026-12-08. Shall I hold it for you?');
    assert.match(cmFixedMessage('urgency', {quoted_item:'x'}, {}, on()), /^Hi, is it the dates/);
    assert.equal(cmFixedMessage('reaction', s, {Name:'Asha'}, on({messages:{1:'Custom {name}'}}), 1), 'Custom Asha');
  });
  test('quiet window wraps midnight', ()=>{
    const cfg=on();
    assert.equal(new Date(cmOutOfQuiet(T('2026-12-01T18:00:00Z'), cfg, 'Asia/Kolkata')).toISOString(), '2026-12-02T03:30:00.000Z');
    assert.equal(cmOutOfQuiet(T('2026-12-01T06:00:00Z'), cfg, 'Asia/Kolkata'), T('2026-12-01T06:00:00Z'));
  });
});

// ── D1-backed flows (node:sqlite through a tiny D1 shim) ─────────────────────────────────────────
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  cmSaveSettings, cmGetSettings, cmGetLeadState, cmEngineLoad, cmEngineCustomerTurn, cmEngineGuard, cmEngineAfterTurn, cmEnginePromptBlock,
  cmOnProposal, cmProcessClient, cmHandlePayRedirect, cmOnPaymentPaid, cmEnsurePayLink, cmHandleRoute, cmActiveLeadIds, cmLeadInClosing, cmPipelineSummary,
} from './closing-mode.js';

function d1(db){ return {prepare(sql){ let args=[]; const st={ bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
  async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
  async all(){ return {results:db.prepare(sql).all(...args)}; },
  async first(){ return db.prepare(sql).get(...args)||null; } }; return st; }}; }
function freshEnv(){
  const db=new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./migrations/0150_closing_mode.sql', import.meta.url), 'utf8'));
  db.exec(`CREATE TABLE fp_config (client_id INTEGER PRIMARY KEY, razorpay_key_id TEXT, razorpay_key_secret TEXT)`);
  return {DB:d1(db), raw:db};
}
function fakeDeps(leads={}){
  const sent=[], patches=[], alerts=[], templates=[], won=[];
  const deps={
    json:(b, status=200)=>new Response(JSON.stringify(b), {status, headers:{'Content-Type':'application/json'}}),
    requireSession:async()=>({cid:5, email:'owner@x.test'}),
    getClientById:async(env, id)=>({Id:Number(id), client_name:'Zam Travels', deal_currency:'₹'}),
    reportOpsError:async(env, what, e)=>{ throw e; },
    publicBase:()=>'https://w.test',
    getLead:async(env, id)=>leads[id]?{...leads[id]}:null,
    patchLead:async(env, id, f)=>{ patches.push({id, ...f}); if(leads[id]) Object.assign(leads[id], f); },
    leadNames:async(env, ids)=>Object.fromEntries(ids.map(i=>[i, leads[i]?.Name||''])),
    sendText:async(c, conv, text)=>{ sent.push({conv, text}); return {ok:true}; },
    sendTemplate:async(env, c, lead, t)=>{ templates.push({lead:lead.Id, ...t}); return {ok:true}; },
    ai:null,
    alert:async(env, c, leadId, lead, reason, detail)=>{ alerts.push({leadId, reason, detail}); return {ok:true}; },
    markWon:async(env, cid, lead, o)=>{ won.push({id:lead.Id, ...o}); },
  };
  return {deps, sent, patches, alerts, templates, won};
}
const NOW=T('2026-12-01T05:00:00Z'); // 10:30 IST

describe('closing mode with D1', ()=>{
  const realFetch=globalThis.fetch;
  test('off by default: the engine sees null and nothing is stored', async()=>{
    const env=freshEnv();
    assert.equal(await cmEngineLoad(env, 5, 7), null);
    assert.deepEqual([...await cmActiveLeadIds(env, 5)], []);
  });

  test('settings save/merge and survive the cache', async()=>{
    const env=freshEnv();
    let s=await cmSaveSettings(env, 5, {enabled:true, config:{max_discount_pct:5}});
    assert.equal(s.enabled, true); assert.equal(s.cfg.max_discount_pct, 5); assert.ok(s.enabled_at);
    s=await cmSaveSettings(env, 5, {config:{hot_alert_amount:100000}});
    assert.equal(s.cfg.max_discount_pct, 5); assert.equal(s.cfg.hot_alert_amount, 100000); assert.equal(s.enabled, true);
    s=await cmSaveSettings(env, 5, {enabled:false});
    assert.equal((await cmGetSettings(env, 5)).enabled, false);
  });

  test('full engine turn: bot quotes → full closing, mirror + alert; customer pushes price → negotiate; guard blocks', async()=>{
    const env=freshEnv();
    await cmSaveSettings(env, 5, {enabled:true, config:{max_discount_pct:5, hot_alert_amount:50000}});
    const leads={7:{Id:7, ClientId:5, Name:'Asha', ConversationID:'91'}};
    const {deps, patches, alerts}=fakeDeps(leads);
    // Turn 1: customer asks, bot quotes the total.
    let ctx=await cmEngineLoad(env, 5, 7);
    cmEngineCustomerTurn(ctx, {text:'How much for 4 people?', cls:{}, lead:leads[7], now:NOW});
    await cmEngineAfterTurn(env, deps, ctx, {c:{Id:5}, leadId:7, lead:leads[7], sentText:'The total for 4 people is ₹1,20,000 including taxes.', now:NOW});
    let st=await cmGetLeadState(env, 5, 7);
    assert.equal(st.mode, 'full'); assert.equal(st.stage, 'quoted'); assert.equal(st.quoted_amount, 120000);
    assert.ok(st.alerted_at);
    assert.equal(alerts.length, 1); assert.equal(alerts[0].reason, 'closing');
    assert.deepEqual(patches.at(-1), {id:7, ClosingMode:'full', ClosingStage:'quoted'});
    assert.equal(cmLeadInClosing(leads[7]), true);
    assert.deepEqual([...await cmActiveLeadIds(env, 5)], [7]);
    // Turn 2: discount ask → negotiate; prompt shows the floor; a below-floor draft is blocked.
    ctx=await cmEngineLoad(env, 5, 7);
    cmEngineCustomerTurn(ctx, {text:'Any discount? too expensive', cls:{objectionCategory:'price'}, lead:leads[7], now:NOW+H});
    assert.equal(ctx.state.stage, 'negotiate');
    assert.match(cmEnginePromptBlock(ctx, {currency:'₹'}), /Lowest price you may ever state: ₹ 1,14,000/);
    const g=cmEngineGuard(ctx, 'Ok special price ₹1,00,000 just for you');
    assert.equal(g.blocked, true);
    await cmEngineAfterTurn(env, deps, ctx, {c:{Id:5}, leadId:7, lead:leads[7], sentText:g.reply, now:NOW+H});
    st=await cmGetLeadState(env, 5, 7);
    assert.equal(st.stage, 'negotiate'); assert.equal(st.blocker, 'price'); assert.equal(st.followups_since_reply, 0);
    assert.equal(alerts.at(-1).reason, 'closing_floor');
    const ev=env.raw.prepare('SELECT kind FROM closing_events WHERE lead_id=7 ORDER BY id').all().map(r=>r.kind);
    assert.ok(ev.includes('enter')); assert.ok(ev.includes('guard_blocked')); assert.ok(ev.includes('stage'));
  });

  test('a proposal starts full closing; won lead stage closes it in the sweep', async()=>{
    const env=freshEnv();
    await cmSaveSettings(env, 5, {enabled:true});
    const leads={8:{Id:8, ClientId:5, Name:'Ravi', ConversationID:'92', LastCustomerMsgAt:'2026-12-01T04:00:00Z'}};
    const {deps}=fakeDeps(leads);
    await cmOnProposal(env, deps, {Id:5}, leads[8], {total:45000, title:'Kerala 5D', currency:'INR'});
    let st=await cmGetLeadState(env, 5, 8);
    assert.equal(st.trigger, 'proposal'); assert.equal(st.quoted_item, 'Kerala 5D'); assert.equal(st.currency, 'INR');
    leads[8].Stage='Converted';
    const r=await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:NOW});
    assert.equal(r.closed, 1);
    st=await cmGetLeadState(env, 5, 8);
    assert.equal(st.stage, 'won'); assert.equal(leads[8].ClosingMode, '');
  });

  test('sweep sends the ladder inside 24h, a template outside it, skips without one', async()=>{
    const env=freshEnv();
    await cmSaveSettings(env, 5, {enabled:true, config:{ai_followups:false}});
    const leads={9:{Id:9, ClientId:5, Name:'Meera K', ConversationID:'93', LastCustomerMsgAt:'2026-12-01T04:00:00Z'}};
    const {deps, sent, templates}=fakeDeps(leads);
    await cmOnProposal(env, deps, {Id:5}, leads[9], {total:80000, title:'Umrah Premium'});
    env.raw.prepare(`UPDATE closing_leads SET quoted_at=? WHERE lead_id=9`).run('2026-12-01T05:00:00.000Z');
    // +3h → step 1 (reaction) as a session message.
    let r=await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:T('2026-12-01T08:05:00Z')});
    assert.equal(r.sent, 1); assert.equal(sent[0].conv, '93'); assert.match(sent[0].text, /^Hi Meera, did you get a chance to look at the Umrah Premium/);
    let st=await cmGetLeadState(env, 5, 9);
    assert.equal(st.followups_sent, 1); assert.equal(st.followups_since_reply, 1);
    // Not due again right away (next_due_at gets set on the next look, then waits).
    r=await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:T('2026-12-01T08:20:00Z')});
    assert.equal(r.sent, 0);
    st=await cmGetLeadState(env, 5, 9);
    assert.equal(st.next_due_at, '2026-12-02T05:05:00.000Z');
    // Day 2, outside 24h with no template → step skipped, ladder moves on.
    r=await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:T('2026-12-02T05:10:00Z')});
    assert.equal(r.skipped, 1); assert.equal(templates.length, 0);
    st=await cmGetLeadState(env, 5, 9);
    assert.equal(st.followups_since_reply, 2); assert.equal(st.followups_sent, 1);
    // With a template configured, the next step goes out as a template.
    await cmSaveSettings(env, 5, {config:{template_name:'closing_checkin'}});
    env.raw.prepare(`UPDATE closing_leads SET next_due_at=NULL WHERE lead_id=9`).run();
    r=await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:T('2026-12-04T05:10:00Z')});
    assert.equal(r.sent, 1); assert.equal(templates[0].template_name, 'closing_checkin');
  });

  test('handover pauses the sweep without sending', async()=>{
    const env=freshEnv();
    await cmSaveSettings(env, 5, {enabled:true});
    const leads={10:{Id:10, ClientId:5, Name:'X', ConversationID:'94', Handover:'Yes'}};
    const {deps, sent}=fakeDeps(leads);
    await cmSaveSettings(env, 5, {enabled:true});
    env.raw.prepare(`INSERT INTO closing_leads (client_id, lead_id, mode, stage, quoted_at, quoted_amount) VALUES (5, 10, 'full', 'quoted', '2026-11-30T00:00:00Z', 1000)`).run();
    const r=await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:NOW});
    assert.equal(r.skipped, 1); assert.equal(sent.length, 0);
    assert.equal((await cmGetLeadState(env, 5, 10)).stage, 'quoted');
  });

  test('a lead of another account is never followed up', async()=>{
    const env=freshEnv();
    await cmSaveSettings(env, 5, {enabled:true});
    const leads={11:{Id:11, ClientId:6, Name:'Other', ConversationID:'95', LastCustomerMsgAt:'2026-12-01T04:00:00Z'}};
    const {deps, sent}=fakeDeps(leads);
    env.raw.prepare(`INSERT INTO closing_leads (client_id, lead_id, mode, stage, quoted_at, quoted_amount) VALUES (5, 11, 'full', 'quoted', '2026-11-30T00:00:00Z', 1000)`).run();
    await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:NOW});
    assert.equal(sent.length, 0);
    assert.equal((await cmGetLeadState(env, 5, 11)).stage, 'lost');
  });

  test('payment link: pay intent sends a tracked link; open is recorded; paid → won', async()=>{
    const env=freshEnv();
    env.raw.prepare(`INSERT INTO fp_config VALUES (5, 'rzp_k', 'rzp_s')`).run();
    // No quiet hours: the unpaid nudge below runs on the real clock (it failed every evening IST).
    await cmSaveSettings(env, 5, {enabled:true, config:{payment_links:true, deposit_pct:20, quiet_start:0, quiet_end:0}});
    const leads={12:{Id:12, ClientId:5, Name:'Asha', Phone:'919876543210', ConversationID:'96'}};
    const {deps, sent, won}=fakeDeps(leads);
    await cmOnProposal(env, deps, {Id:5}, leads[12], {total:100000, title:'Umrah Premium', currency:'INR'});
    let rzpBody=null;
    globalThis.fetch=async(url, init)=>{ rzpBody=JSON.parse(init.body); return new Response(JSON.stringify({id:'plink_1', short_url:'https://rzp.io/i/abc'}), {status:200}); };
    try{
      const ctx=await cmEngineLoad(env, 5, 12);
      cmEngineCustomerTurn(ctx, {text:'ok how do I pay?', cls:{}, lead:leads[12], now:NOW});
      assert.equal(ctx.state.stage, 'commit');
      await cmEngineAfterTurn(env, deps, ctx, {c:{Id:5, client_name:'Zam'}, leadId:12, lead:leads[12], sentText:'Great! Sending the link now.', now:NOW});
    }finally{ globalThis.fetch=realFetch; }
    assert.equal(rzpBody.amount, 2000000); // 20% of ₹1,00,000 in paise
    assert.deepEqual(rzpBody.notes, {cm_lead_id:'12', cm_client_id:'5'});
    let st=await cmGetLeadState(env, 5, 12);
    assert.equal(st.stage, 'pay'); assert.equal(st.pay_amount, 20000); assert.equal(st.pay_token.length, 32);
    assert.equal(sent.length, 1); assert.match(sent[0].text, new RegExp(`https://w.test/c/pay/${st.pay_token}`));
    // Open → redirect + recorded once.
    const res=await cmHandlePayRedirect(env, st.pay_token);
    assert.equal(res.status, 302); assert.equal(res.headers.get('location'), 'https://rzp.io/i/abc');
    assert.ok((await cmGetLeadState(env, 5, 12)).pay_link_opened_at);
    assert.equal((await cmHandlePayRedirect(env, 'deadbeef')).status, 404);
    // Unpaid nudge after 45 min (the customer wrote just now, so it is inside the 24h window).
    leads[12].LastCustomerMsgAt=new Date().toISOString();
    const r=await cmProcessClient(env, deps, {Id:5}, await cmGetSettings(env, 5, {fresh:true}), {now:Date.now()+50*60000});
    assert.equal(r.sent, 1); assert.match(sent.at(-1).text, /payment page was opened/);
    // Webhook with the wrong account is ignored; the right one wins the deal.
    assert.equal(await cmOnPaymentPaid(env, deps, 6, {cm_lead_id:'12', cm_client_id:'5'}), false);
    assert.equal(await cmOnPaymentPaid(env, deps, 5, {cm_lead_id:'12', cm_client_id:'5'}, {amount:20000}), true);
    st=await cmGetLeadState(env, 5, 12);
    assert.equal(st.stage, 'won'); assert.ok(st.pay_paid_at);
    assert.equal(won.length, 1); assert.equal(won[0].amount, 100000);
    assert.equal(leads[12].ClosingMode, '');
  });

  test('payment link needs Razorpay keys', async()=>{
    const env=freshEnv();
    await cmSaveSettings(env, 5, {enabled:true, config:{payment_links:true}});
    const {deps}=fakeDeps({});
    await assert.rejects(cmEnsurePayLink(env, deps, {Id:5}, 1, {}, {quoted_amount:1000}), /Razorpay is not connected/);
  });

  test('routes: settings, pipeline, lead detail, manual start/exit, ownership', async()=>{
    const env=freshEnv();
    const leads={13:{Id:13, ClientId:5, Name:'Nisha', DealValue:'50000'}, 14:{Id:14, ClientId:9, Name:'Not mine'}};
    const {deps}=fakeDeps(leads);
    const call=async(method, path, body)=>{
      const req=new Request('https://w.test'+path, {method, headers:{'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})});
      const r=await cmHandleRoute(req, env, deps, new URL(req.url));
      return {status:r.status, body:await r.json()};
    };
    let r=await call('POST', '/closing/settings', {enabled:true, config:{quote_validity_days:3}});
    assert.equal(r.body.enabled, true); assert.equal(r.body.config.quote_validity_days, 3);
    r=await call('GET', '/closing/settings');
    assert.equal(r.body.razorpay_connected, false); assert.equal(r.body.config.quote_validity_days, 3);
    r=await call('POST', '/closing/lead/13/action', {action:'start', item:'Goa 3N'});
    assert.equal(r.status, 200); assert.equal(r.body.state.quoted_amount, 50000);
    r=await call('GET', '/closing/pipeline');
    assert.equal(r.body.summary.counts.quoted, 1); assert.equal(r.body.leads[0].name, 'Nisha');
    r=await call('GET', '/closing/lead/13');
    assert.equal(r.body.state.stage, 'quoted'); assert.equal(r.body.next.kind, 'ladder');
    r=await call('GET', '/closing/lead/14');
    assert.equal(r.status, 403);
    r=await call('POST', '/closing/lead/13/action', {action:'won'});
    assert.equal(r.body.state.stage, 'won');
    r=await call('GET', '/closing/pipeline');
    assert.equal(r.body.summary.won, 1); assert.equal(r.body.summary.close_rate, 100);
  });

  test('pipeline summary math', ()=>{
    const now=T('2026-12-10T00:00:00Z');
    const s=cmPipelineSummary([
      {stage:'won', quoted_amount:100, quoted_at:'2026-12-01T00:00:00Z', closed_at:'2026-12-02T00:00:00Z'},
      {stage:'lost', closed_at:'2026-12-05T00:00:00Z', blocker:'price'},
      {stage:'negotiate', quoted_amount:50, blocker:'price'},
      {stage:'won', closed_at:'2026-10-01T00:00:00Z'},
      {stage:'lost', mode:'soft', closed_reason:'soft_expired', closed_at:'2026-12-06T00:00:00Z'},
    ], {now});
    assert.equal(s.won, 1); assert.equal(s.lost, 1); // a soft expiry is not a lost deal (below) assert.equal(s.close_rate, 50); assert.equal(s.open, 1);
    assert.equal(s.open_value, 50); assert.equal(s.median_hours_to_pay, 24);
    assert.deepEqual(s.top_blockers, [{blocker:'price', count:2}]);
  });
});
