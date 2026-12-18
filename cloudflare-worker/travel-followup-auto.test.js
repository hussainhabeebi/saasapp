import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fuaConfig, fuaOn, fuaDecide, fuaText, fuaState, fuaProcessClient, fuaOnCustomerMessage, FUA_BY } from './travel-followup-auto.js';

const NOW=new Date('2026-12-15T02:00:00.000Z');
const ago=d=>new Date(NOW.getTime()-d*864e5).toISOString();
const CFG={enabled:true, after_days:2, max_followups:2, statuses:['quote_sent','follow_up_pending','not_reachable'], message:'Hi {name}, any news on {destination}?', template:'travel_checkin', template_lang:'en'};
const CLIENT={Id:7, industry:'travel', client_name:'Sky Tours', travel_followup_auto:JSON.stringify(CFG)};

test('config: off by default, cleaned, only for travel accounts', ()=>{
  assert.equal(fuaConfig({}).enabled, false);
  assert.equal(fuaOn({industry:'travel'}), false);
  assert.equal(fuaOn(CLIENT), true);
  assert.equal(fuaOn({...CLIENT, industry:'retail'}), false);
  const c=fuaConfig({travel_followup_auto:'{"enabled":true,"after_days":99,"max_followups":0,"statuses":["quote_sent","lost","bad key!"]}'});
  assert.equal(c.after_days, 2); assert.equal(c.max_followups, 3);
  assert.deepEqual(c.statuses, ['quote_sent']);
  assert.equal(fuaConfig({travel_followup_auto:'not json'}).enabled, false);
});

test('message fills name, destination and business', ()=>{
  assert.equal(fuaText(fuaConfig(CLIENT), {Name:'Asha Rao', Destination:'Bali'}, CLIENT), 'Hi Asha, any news on Bali?');
  assert.equal(fuaText({message:'Hi {name} from {business}'}, {Name:'9876'}, CLIENT), 'Hi there from Sky Tours');
});

test('decide: waits N days, sends up to the max, then Lost', ()=>{
  const cfg=fuaConfig(CLIENT), n=NOW.getTime();
  const base={Id:1, TravelStatus:'quote_sent', TravelStatusAt:ago(3), TravelStatusBy:'a@x.com', LastCustomerMsgAt:ago(5)};
  assert.deepEqual(fuaDecide({...base, TravelStatusAt:ago(1)}, cfg, n), {kind:'none'});
  const d=fuaDecide(base, cfg, n);
  assert.equal(d.kind, 'send'); assert.equal(d.n, 1); assert.equal(d.session, false);
  // Customer wrote 3 days ago and the stage was set 3 days ago: still due, inside 24h no.
  assert.equal(fuaDecide({...base, LastCustomerMsgAt:ago(0.5), TravelStatusAt:ago(3)}, {...cfg, move_on_reply:false}, n).kind, 'none');
  // …and with move_on_reply (the default) that reply moves the enquiry on.
  assert.deepEqual(fuaDecide({...base, LastCustomerMsgAt:ago(0.5), TravelStatusAt:ago(3)}, cfg, n), {kind:'reply', to:'negotiating'});
  // After the first follow-up, the next waits N days from it.
  const one={...base, TravelAutoFuCount:1, TravelAutoFuLastAt:ago(1)};
  assert.equal(fuaDecide(one, cfg, n).kind, 'none');
  assert.equal(fuaDecide({...one, TravelAutoFuLastAt:ago(2)}, cfg, n).n, 2);
  // Max sent, no reply N days later → Lost (or nothing when lost_after is off).
  const two={...base, TravelAutoFuCount:2, TravelAutoFuLastAt:ago(2)};
  assert.equal(fuaDecide(two, cfg, n).kind, 'lost');
  assert.equal(fuaDecide(two, {...cfg, lost_after:false}, n).kind, 'none');
  // Not a chosen stage, won, opted out, or a future follow-up date → nothing.
  assert.equal(fuaDecide({...base, TravelStatus:'negotiating'}, cfg, n).kind, 'none');
  assert.equal(fuaDecide({...base, Stage:'won'}, cfg, n).kind, 'none');
  assert.equal(fuaDecide({...base, OptOut:'Yes'}, cfg, n).kind, 'none');
  assert.equal(fuaDecide({...base, TravelStatus:'follow_up_pending', TravelFollowUpAt:'2026-12-20T10:00'}, cfg, n).kind, 'none');
  assert.equal(fuaDecide({...base, TravelStatus:'follow_up_pending', TravelFollowUpAt:'2026-12-12'}, cfg, n).kind, 'send');
});

test('decide: a reply moves to the active stage; a hand-set status restarts the count', ()=>{
  const cfg=fuaConfig(CLIENT), n=NOW.getTime();
  const sent={Id:1, TravelStatus:'quote_sent', TravelStatusAt:ago(6), TravelStatusBy:'a@x.com', TravelAutoFuCount:1, TravelAutoFuLastAt:ago(2), LastCustomerMsgAt:ago(1)};
  assert.deepEqual(fuaDecide(sent, cfg, n), {kind:'reply', to:'negotiating'});
  assert.deepEqual(fuaDecide({...sent, TravelStatus:'not_reachable'}, cfg, n), {kind:'reply', to:'first_call'});
  assert.deepEqual(fuaDecide(sent, {...cfg, reply_stage:'follow_up_done'}, n), {kind:'reply', to:'follow_up_done'});
  // Staff moved it by hand after our follow-up: the count starts again.
  assert.deepEqual(fuaState({...sent, TravelStatusAt:ago(1), LastCustomerMsgAt:ago(9)}), {count:0, last:0});
  assert.equal(fuaState({...sent, TravelStatusAt:ago(1), TravelStatusBy:FUA_BY}).count, 1);
});

test('process: sends, moves repliers, marks Lost, and patches the counts', async ()=>{
  const leads=[
    {Id:1, Name:'Asha', Destination:'Bali', TravelStatus:'quote_sent', TravelStatusAt:ago(3), TravelStatusBy:'a@x.com', LastCustomerMsgAt:ago(0.5)},   // wrote 12 hours after the quote → moves on
    {Id:2, Name:'Ravi', Destination:'Goa', TravelStatus:'quote_sent', TravelStatusAt:ago(4), TravelStatusBy:'a@x.com', LastCustomerMsgAt:ago(5)},
    {Id:3, Name:'Meera', TravelStatus:'not_reachable', TravelStatusAt:ago(9), TravelStatusBy:'a@x.com', TravelAutoFuCount:1, TravelAutoFuLastAt:ago(3), LastCustomerMsgAt:ago(1)},
    {Id:4, Name:'Joy', TravelStatus:'follow_up_pending', TravelStatusAt:ago(9), TravelStatusBy:FUA_BY, TravelAutoFuCount:2, TravelAutoFuLastAt:ago(3), LastCustomerMsgAt:ago(20), TravelStatusLog:'[{"at":"x","to":"quote_sent"}]'},
  ];
  const sends=[], patched=[], casts=[];
  const deps={listLeads:async(cid, st)=>{ assert.equal(cid, 7); assert.deepEqual(st, CFG.statuses); return leads; },
    send:async(c, lead, m)=>{ sends.push({id:lead.Id, ...m}); return {ok:true}; },
    patch:async rows=>{ patched.push(...rows); }, broadcast:async(cid, msg)=>{ casts.push(msg); }};
  const r=await fuaProcessClient(CLIENT, deps, NOW);
  assert.deepEqual(r, {sent:1, replied:2, lost:1, failed:0});
  assert.deepEqual(sends.map(s=>[s.id, s.template, s.session, s.n]), [[2, 'travel_checkin', false, 1]]);
  assert.equal(sends[0].text, 'Hi Ravi, any news on Goa?');
  const by=Object.fromEntries(patched.map(p=>[p.Id, p]));
  assert.equal(by[2].TravelAutoFuCount, 1); assert.equal(by[2].TravelAutoFuLastAt, NOW.toISOString());
  assert.equal(by[3].TravelStatus, 'first_call'); assert.equal(by[3].TravelAutoFuCount, 0); assert.equal(by[3].TravelStatusBy, FUA_BY);
  assert.equal(JSON.parse(by[3].TravelStatusLog)[0].note, 'Customer replied to a follow-up');
  assert.equal(by[4].TravelStatus, 'lost'); assert.equal(by[4].Stage, 'lost'); assert.equal(by[4].TravelLostReason, 'No response');
  assert.equal(JSON.parse(by[4].TravelStatusLog).length, 2);
  assert.equal(by[1].TravelStatus, 'negotiating'); assert.equal(JSON.parse(by[1].TravelStatusLog)[0].note, 'Customer replied');
  assert.deepEqual(casts[0].lead_ids.sort(), [1,3,4]);
  // Turned off → nothing at all.
  const none=await fuaProcessClient({...CLIENT, travel_followup_auto:'{"enabled":false}'}, deps, NOW);
  assert.equal(none.sent+none.replied+none.lost, 0);
});

test('process: no template and the 24h window closed → skipped, not counted; a failed send is not counted', async ()=>{
  const cl={...CLIENT, travel_followup_auto:JSON.stringify({...CFG, template:''})};
  const lead={Id:9, Name:'Ann', TravelStatus:'quote_sent', TravelStatusAt:ago(3), TravelStatusBy:'a@x.com', LastCustomerMsgAt:ago(4)};
  const patched=[];
  let calls=0;
  const deps={listLeads:async()=>[lead], send:async()=>{ calls++; return {ok:true}; }, patch:async rows=>patched.push(...rows), broadcast:async()=>{}};
  assert.equal((await fuaProcessClient(cl, deps, NOW)).sent, 0);
  assert.equal(calls, 0);
  // N days count from the customer's last message too.
  assert.equal(fuaDecide({...lead, LastCustomerMsgAt:new Date(NOW.getTime()-20*36e5).toISOString()}, {...fuaConfig(cl), move_on_reply:false}, NOW.getTime()).kind, 'none');
  const fail={...deps, listLeads:async()=>[lead], send:async()=>{ throw new Error('boom'); }};
  const r=await fuaProcessClient(CLIENT, fail, NOW);
  assert.equal(r.failed, 1); assert.equal(patched.length, 0);
});

test('a customer message moves a followed-up enquiry at once', async ()=>{
  const patched=[];
  const deps={patch:async rows=>patched.push(...rows), broadcast:async()=>{}};
  const lead={Id:5, TravelStatus:'quote_sent', TravelStatusAt:ago(6), TravelStatusBy:'a@x.com', TravelAutoFuCount:1, TravelAutoFuLastAt:ago(2), LastCustomerMsgAt:ago(8)};
  const p=await fuaOnCustomerMessage(CLIENT, lead, deps, NOW);
  assert.equal(p.TravelStatus, 'negotiating'); assert.equal(patched.length, 1);
  // No auto message yet: a reply still moves Quote sent / Not reachable / Follow up pending on…
  const p2=await fuaOnCustomerMessage(CLIENT, {...lead, TravelStatus:'not_reachable', TravelAutoFuCount:0}, deps, NOW);
  assert.equal(p2.TravelStatus, 'first_call'); assert.match(p2.TravelStatusLog, /Customer replied/);
  // …but not other stages, and not with move_on_reply off.
  assert.equal(await fuaOnCustomerMessage(CLIENT, {...lead, TravelStatus:'negotiating', TravelAutoFuCount:0}, deps, NOW), null);
  const off={...CLIENT, travel_followup_auto:JSON.stringify({...CFG, move_on_reply:false})};
  assert.equal(await fuaOnCustomerMessage(off, {...lead, TravelAutoFuCount:0}, deps, NOW), null);
  assert.equal(await fuaOnCustomerMessage({...CLIENT, travel_followup_auto:''}, lead, deps, NOW), null);
});
