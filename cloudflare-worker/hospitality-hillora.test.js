// Hospitality style "Hillora" (hospitality-hillora.js): intro with the stay questions → details →
// property buttons → photos & details → auto handover, with AI answers in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HILLORA_NAV, HILLORA_HANDOVER_MS, HILLORA_INTRO_DEFAULT, hilloraIsStyle, hilloraDecide, hilloraUnitPage, hilloraMoreTap,
  hilloraUnitDetailsText, hilloraCleanDetails, hilloraParseDetails, hilloraIsDetailsReply, hilloraStaffLink, hilloraQual,
  hilloraSummaryLines, hilloraHandoverExpired, hilloraHandoverLiftable, hilloraReleasePatch, hilloraIntroText, hilloraMissing,
  hilloraAskMissingText, hilloraMergeDetails, hilloraDetailsFromQual, hilloraRankUnits, hilloraUnitsPromptText,
  hilloraUnitQuestionsText } from './hospitality-hillora.js';

const U=(id, name, extra={})=>({id, name, capacity_adults:2, capacity_children:1, unit_type:'Villa', ...extra});
const units=[U(1, 'Pool Villa', {amenities:'Private pool\nWi-Fi', description:'Hill view villa.', image_url_1:'https://x/1.jpg'}), U(2, 'Garden Cottage'), U(3, 'Tree House', {capacity_children:0})];
const today=new Date('2026-11-21T00:00:00Z');
const decide=(text, o={})=>hilloraDecide({text, units, ctx:{}, ...o});

test('Hillora needs Hospitality on and the style', ()=>{
  assert.equal(hilloraIsStyle({hospitality_enabled:'Yes', hospitality_style:'hillora'}), true);
  assert.equal(hilloraIsStyle({hospitality_enabled:'No', hospitality_style:'hillora'}), false);
  for(const s of ['h3', 'resorts_v1', 'resort', 'hotel', '']) assert.equal(hilloraIsStyle({hospitality_enabled:'Yes', hospitality_style:s}), false);
});

test('the intro is the Hillora greeting with the stay questions; Settings can replace it', ()=>{
  const t=hilloraIntroText({});
  assert.equal(t, HILLORA_INTRO_DEFAULT);
  assert.match(t, /^Greetings From \*Hillora Tales {2}Vagamon\* 🌲/);
  for(const q of ['Name :', 'Check in date :', 'Checkout date :', 'How many rooms :', 'Requirements : Resort type, with pool / without pool homestay?',
    'Adults ( Above 12 years ) :', 'Age 6 to 12 :', 'Below 6 years :']) assert.ok(t.includes(q), q);
  assert.equal(hilloraIntroText({hillora_intro:'  Hello from us!  '}), 'Hello from us!');
  // A property picked first: the questions follow without the greeting.
  const q=hilloraUnitQuestionsText('Pool Villa', {});
  assert.match(q, /^🏡 \*Pool Villa\*/);
  assert.match(q, /Please provide us the following details/);
  assert.doesNotMatch(q, /Greetings From/);
});

test('a greeting or a new guest gets the intro', ()=>{
  assert.deepEqual(decide('hi'), {type:'intro'});
  assert.deepEqual(decide('Hello there!'), {type:'intro'});
  assert.deepEqual(decide('ok', {isNewLead:true}), {type:'intro'});
  assert.deepEqual(decide('rates', {}), {type:'intro'});
  // No units set up → the normal bot answers.
  assert.equal(hilloraDecide({text:'hi', units:[]}), null);
});

test('AI in between: a question is answered by the AI, then the flow picks up where it was', ()=>{
  const q='is breakfast included in the stay?';
  assert.deepEqual(decide(q, {isNewLead:true}), {type:'intro', aiFirst:true});
  assert.deepEqual(decide(q, {ctx:{form:'sent'}}), {type:'nudge', aiFirst:true});
  assert.deepEqual(decide(q, {ctx:{form:'asked'}}), {type:'nudge', aiFirst:true});
  assert.deepEqual(decide(q, {ctx:{form:'details'}}), {type:'units', page:1, aiFirst:true});
  // Anything else while the details are awaited is the AI's (no flow step).
  assert.equal(decide('ok thanks', {ctx:{form:'sent'}}), null);
});

test('the details reply moves the flow on; a property tap works at any step', ()=>{
  assert.deepEqual(decide('Asha, 20 Dec, 22 Dec, 2 adults', {ctx:{form:'sent'}, gotDetails:true}), {type:'details'});
  // Details in the very first message are read too.
  assert.deepEqual(decide('20 Dec to 22 Dec, 2 adults', {isNewLead:true, gotDetails:true}), {type:'details'});
  assert.deepEqual(decide('Pool Villa'), {type:'unit', unitId:1});
  assert.deepEqual(decide('Pool Villa', {ctx:{form:'sent'}}), {type:'unit', unitId:1});
  assert.deepEqual(decide('pool villa please', {ctx:{form:'details'}}), {type:'unit', unitId:1});
  assert.deepEqual(decide('tree house'), {type:'unit', unitId:3});
  assert.deepEqual(decide('garden'), {type:'unit', unitId:2});
  // A greeting once the properties are out shows them again.
  assert.deepEqual(decide('hi', {ctx:{form:'details'}}), {type:'units', page:1});
});

test('other properties / more pages show the list again', ()=>{
  assert.deepEqual(decide(HILLORA_NAV.otherUnits), {type:'units', page:1});
  assert.deepEqual(decide('↩ Other units'), {type:'units', page:1});
  assert.deepEqual(decide('other properties'), {type:'units', page:1});
  assert.deepEqual(hilloraMoreTap('More units · page 2'), {page:2});
  const many=Array.from({length:14}, (_, i)=>U(i+1, `Unit ${i+1}`));
  const p1=hilloraUnitPage(many, 1);
  assert.equal(p1.rows.length, 10);
  assert.equal(p1.rows[9].title, 'More units · page 2');
  assert.deepEqual(hilloraDecide({text:p1.rows[9].title, units:many}), {type:'units', page:2});
  assert.equal(hilloraUnitPage(many, 2).rows.at(-1).title, 'More units · page 1');
});

test('properties matching the requirement and pool preference come first, none hidden', ()=>{
  const list=[U(1, 'A Cottage', {unit_type:'Resort'}), U(2, 'B Home', {unit_type:'Homestay', amenities:'Private pool'}), U(3, 'C Home', {unit_type:'Homestay'})];
  assert.deepEqual(hilloraRankUnits(list, {}).map(u=>u.id), [1, 2, 3]);
  assert.deepEqual(hilloraRankUnits(list, {requirement:'Homestay', pool:'With Pool'}).map(u=>u.id), [2, 3, 1]);
  assert.deepEqual(hilloraRankUnits(list, {requirement:'Homestay', pool:'Without Pool'}).map(u=>u.id), [3, 2, 1]);
  assert.deepEqual(hilloraRankUnits(list, {requirement:'Resort'}).map(u=>u.id), [1, 2, 3]);
  assert.match(hilloraUnitsPromptText({name:'Asha Nair'}), /^Thank you Asha! 🙏[\s\S]*select a property/);
});

test('unit details: name, guests, type, amenities and description, no price', ()=>{
  const t=hilloraUnitDetailsText({...units[0], base_rate:9000});
  assert.match(t, /\*Pool Villa\*/);
  assert.match(t, /2 adults \+ 1 child · Villa/);
  assert.match(t, /Private pool, Wi-Fi/);
  assert.match(t, /Hill view villa\./);
  assert.doesNotMatch(t, /9000|₹/);
});

test('answers are cleaned; checkout before checkin rolls to the next year', ()=>{
  assert.deepEqual(hilloraCleanDetails({checkin:'2026-12-30', checkout:'2 Jan', rooms:'1', requirement:'Resort', pool:'Without Pool', adults:'2', kids_6_12:'', kids_below_6:'nil'}, today),
    {checkin:'2026-12-30', checkout:'2027-01-02', rooms:'1', requirement:'Resort', pool:'Without Pool', adults:'2', kids_below_6:'0'});
  assert.equal(hilloraCleanDetails({checkin:String(Date.UTC(2026, 11, 20))}, today).checkin, '2026-12-20');
  assert.deepEqual(hilloraCleanDetails({requirement:'Resort / Homestay', pool:'With Pool / Without Pool'}, today), {});
  assert.deepEqual(hilloraCleanDetails({name:'9876543210'}, today), {});
  assert.deepEqual(hilloraCleanDetails({name:' *Asha* '}, today), {name:'Asha'});
});

test('the intro filled in and sent back is read', ()=>{
  const fill={'Name : ':'Name : Hussain', 'Check in date :':'Check in date : 20/12/2026', 'Checkout date :':'Checkout date : 22 Dec',
    'How many rooms :':'How many rooms : 2', 'Requirements : Resort type, with pool / without pool homestay?':'Requirements : Homestay with pool',
    'Adults ( Above 12 years ) :':'Adults ( Above 12 years ) : 4', 'Age 6 to 12 :':'Age 6 to 12 : 1', 'Below 6 years :':'Below 6 years : nil'};
  let t=HILLORA_INTRO_DEFAULT.replace(/Name :\s*/, 'Name : \n');
  for(const [k, v] of Object.entries(fill)) t=t.replace(k, v);
  assert.deepEqual(hilloraParseDetails(t, today), {name:'Hussain', checkin:'2026-12-20', checkout:'2026-12-22', rooms:'2', requirement:'Homestay', pool:'With Pool', adults:'4', kids_6_12:'1', kids_below_6:'0'});
  // Sent back unfilled: nothing (the template's own "with pool / without pool" is not an answer).
  assert.deepEqual(hilloraParseDetails(HILLORA_INTRO_DEFAULT, today), {});
  // Only the lines the guest filled.
  const part=hilloraParseDetails('Name : Asha\nCheck in date : 5 Jan\nRequirements : Resort type, with pool / without pool homestay?\nAdults ( Above 12 years ) : 3', today);
  assert.deepEqual(part, {name:'Asha', checkin:'2027-01-05', adults:'3'});
});

test('typed details: free text and bare answers', ()=>{
  const free=hilloraParseDetails('20 Dec to 22 Dec, 1 room, resort, no pool, 2 adults', today);
  assert.deepEqual(free, {checkin:'2026-12-20', checkout:'2026-12-22', rooms:'1', requirement:'Resort', pool:'Without Pool', adults:'2'});
  assert.deepEqual(hilloraParseDetails('my name is Rahul, 2 adults on 5 jan', today), {name:'Rahul', checkin:'2027-01-05', adults:'2'});
  const bare=hilloraParseDetails('Asha, 20 Dec, 22 Dec, 1, Resort with pool, 2, 1, 0', today);
  assert.deepEqual(bare, {name:'Asha', checkin:'2026-12-20', checkout:'2026-12-22', rooms:'1', requirement:'Resort', pool:'With Pool', adults:'2', kids_6_12:'1', kids_below_6:'0'});
  const noName=hilloraParseDetails('20 Dec, 22 Dec, 1, Homestay, 2, 1, 0', today);
  assert.deepEqual(noName, {checkin:'2026-12-20', checkout:'2026-12-22', rooms:'1', requirement:'Homestay', adults:'2', kids_6_12:'1', kids_below_6:'0'});
  assert.equal(hilloraIsDetailsReply('2 adults', hilloraParseDetails('2 adults', today)), false);
  assert.equal(hilloraIsDetailsReply('20 Dec, 2 adults', hilloraParseDetails('20 Dec, 2 adults', today)), true);
  assert.equal(hilloraIsDetailsReply('is the pool open?', hilloraParseDetails('is the pool open?', today)), false);
  // Once the missing details were asked for, one is enough.
  assert.equal(hilloraIsDetailsReply('2 adults', hilloraParseDetails('2 adults', today), {asked:true}), true);
});

test('missing dates / adults are asked for once; answers merge over earlier ones', ()=>{
  assert.deepEqual(hilloraMissing({name:'Asha', checkin:'2026-12-20'}), ['checkout', 'adults']);
  assert.deepEqual(hilloraMissing({checkin:'a', checkout:'b', adults:'2'}), []);
  const ask=hilloraAskMissingText({name:'Asha', checkin:'2026-12-20'});
  assert.match(ask, /^Thank you Asha! 🙏 Please also share:/);
  assert.match(ask, /Checkout date :[\s\S]*Adults \( Above 12 years \) :/);
  assert.doesNotMatch(ask, /Check in date/);
  assert.deepEqual(hilloraMergeDetails({name:'Asha', adults:'2'}, {adults:'3', checkin:'2026-12-20'}), {name:'Asha', adults:'3', checkin:'2026-12-20'});
  const q=hilloraQual({name:'Asha', adults:'2'}, '');
  assert.deepEqual(hilloraDetailsFromQual(q), {name:'Asha', adults:'2'});
});

test('staff chat link names the property and dates', ()=>{
  const link=hilloraStaffLink('+91 98765 43210', {unit:'Pool Villa', f:{checkin:'2026-12-20', checkout:'2026-12-22'}});
  assert.equal(link, 'https://wa.me/919876543210?text='+encodeURIComponent("Hi, I'd like to book Pool Villa (2026-12-20 to 2026-12-22)."));
  assert.equal(hilloraStaffLink(''), '');
  assert.equal(hilloraStaffLink('123'), '');
});

test('details become qual answers and a summary for the team', ()=>{
  const f={name:'Asha', checkin:'2026-12-20', rooms:'1', adults:'2'};
  const q=hilloraQual(f, 'Pool Villa');
  assert.equal(q.hillora_unit, 'Pool Villa');
  assert.equal(q.hillora_name, 'Asha');
  assert.equal(q.hillora_checkin, '2026-12-20');
  assert.equal(q.travel_month, '2026-12');
  const lines=hilloraSummaryLines(f, 'Pool Villa');
  assert.equal(lines[0], 'Property: Pool Villa');
  assert.ok(lines.includes('Name: Asha'));
  assert.ok(lines.includes('Check-out Date: —'));
  assert.ok(lines.includes('Adults (Above 12 years): 2'));
});

test('the handover lifts after 2 days; a teammate\'s manual takeover does not', ()=>{
  const now=Date.parse('2026-11-21T12:00:00Z');
  const at=iso=>({Handover:'Yes', HandoverAt:iso, Stage:'human_handover'});
  assert.equal(hilloraHandoverExpired(at(new Date(now-HILLORA_HANDOVER_MS+60000).toISOString()), now), false);
  assert.equal(hilloraHandoverExpired(at(new Date(now-HILLORA_HANDOVER_MS).toISOString()), now), true);
  assert.equal(hilloraHandoverExpired({Handover:'No', HandoverAt:'2026-01-01'}, now), false);
  assert.equal(hilloraHandoverExpired({Handover:'Yes', HandoverAt:''}, now), false);
  assert.equal(hilloraHandoverLiftable({...at('2026-11-01T00:00:00Z'), HandoverBy:'staff@x.com'}, now), false);
  assert.equal(hilloraHandoverLiftable(at('2026-11-01T00:00:00Z'), now), true);
});

test('lifting marks the lead new, unless the team moved its stage on', ()=>{
  assert.deepEqual(hilloraReleasePatch({Stage:'human_handover'}), {Handover:'No', HandoverBy:'', HandoverAt:'', SlaAlerted:'No', Stage:'new'});
  assert.equal(hilloraReleasePatch({Stage:'booked'}).Stage, undefined);
  assert.equal(hilloraReleasePatch({Stage:'booked'}).Handover, 'No');
});

// ── worker.js: silence while handed over, and the 2-day lift ──
import { afterEach } from 'node:test';
import { engineHandoverSilenceTurn, hilloraReleaseProcessClient } from './worker.js';
const realFetch=globalThis.fetch;
afterEach(()=>{ globalThis.fetch=realFetch; });
function fakeDb(){
  const sql=[];
  const stmt=q=>({ bind(...a){ return {...stmt(q), args:a}; }, async run(){ sql.push(q); return {meta:{changes:1,last_row_id:1}}; }, async first(){ sql.push(q); return null; }, async all(){ sql.push(q); return {results:[]}; } });
  return { sql, prepare:q=>stmt(q), async batch(list){ return Promise.all(list.map(s=>s.run())); } };
}
function setup(lead, listLeads=[]){
  const nc=[], chatwoot=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url),method=opts.method||'GET';
    if(u.startsWith('https://nc.test')){ nc.push({u,method,body:opts.body?JSON.parse(opts.body):null}); return Response.json(method==='GET'?{list:/Handover,eq,Yes/.test(decodeURIComponent(u))?listLeads:[],columns:[]}:{Id:lead?.Id||1}); }
    if(u.startsWith('https://cw.test')){ chatwoot.push({u, body:opts.body}); return Response.json({}); }
    return Response.json({});
  };
  const env={DB:fakeDb(),NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'t'};
  const state={lead, leadId:lead?.Id||null, stage:lead?.Stage||'new', history:[], phone:'+919800000001', inboxId:'5'};
  const parsed={phone:'+919800000001',name:'Asha',convId:'77',mediaType:'text',mediaUrl:'',channel:'whatsapp'};
  return {env,state,parsed,nc,chatwoot};
}
const hc={Id:7, hospitality_enabled:'Yes', hospitality_style:'hillora', industry:'hospitality', chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'x'};

test('Hillora: handed over less than 2 days ago → silent (message saved, no reply)', async()=>{
  const lead={Id:42, Stage:'human_handover', Handover:'Yes', HandoverAt:new Date(Date.now()-3600e3).toISOString()};
  const {env,state,parsed}=setup(lead);
  const r=await engineHandoverSilenceTurn(env, hc, '7', {id:'m1'}, state, parsed, 'any update?');
  assert.equal((await r.json()).skipped, 'hillora-handover');
});

test('Hillora: after 2 days the handover lifts on the next message, the lead is new and the bot answers', async()=>{
  const lead={Id:42, Stage:'human_handover', Handover:'Yes', HandoverAt:new Date(Date.now()-HILLORA_HANDOVER_MS-60e3).toISOString(), ConversationID:'77'};
  const {env,state,parsed,nc}=setup(lead);
  const r=await engineHandoverSilenceTurn(env, hc, '7', {id:'m1'}, state, parsed, 'hi');
  assert.equal(r, null);
  const patch=nc.find(x=>x.method==='PATCH' && x.body?.Handover==='No');
  assert.ok(patch);
  assert.equal(patch.body.Stage, 'new');
  assert.equal(state.stage, 'new');
  assert.equal(state.hilloraFresh, true);
});

test('Hillora cron: lifts only expired bot handovers', async()=>{
  const old=new Date(Date.now()-HILLORA_HANDOVER_MS-60e3).toISOString();
  const leads=[
    {Id:1, Stage:'human_handover', Handover:'Yes', HandoverAt:old, ConversationID:'11'},
    {Id:2, Stage:'human_handover', Handover:'Yes', HandoverAt:new Date().toISOString()},
    {Id:3, Stage:'human_handover', Handover:'Yes', HandoverAt:old, HandoverBy:'staff@x.com'},
    {Id:4, Stage:'booked', Handover:'Yes', HandoverAt:old},
  ];
  const {env,nc}=setup(null, leads);
  const out=await hilloraReleaseProcessClient(env, hc);
  assert.equal(out.released, 2);
  const patched=nc.filter(x=>x.method==='PATCH' && x.body?.Handover==='No');
  assert.deepEqual(patched.map(x=>x.body.Id).sort(), [1, 4]);
  assert.equal(patched.find(x=>x.body.Id===1).body.Stage, 'new');
  assert.equal(patched.find(x=>x.body.Id===4).body.Stage, undefined);
  // Not a Hillora client → nothing.
  assert.deepEqual(await hilloraReleaseProcessClient(env, {...hc, hospitality_style:'h3'}), {released:0});
});
