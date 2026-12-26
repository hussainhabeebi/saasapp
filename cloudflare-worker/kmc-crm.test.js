// 🏔️ KMC CRM: rules, manual-move protection, reminders, sent documents, traveller IDs — on real SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {chatsV2Board, chatsV2BoardStage} from './chats-v2.js';
import {kmcRule, kmcRuleCheck, kmcPlan, kmcManualHold, kmcWouldLoop, kmcStageOf, kmcMovePatch, kmcLocal, kmcNextFollowUp, kmcOnCustomerMessage, kmcCallPatch, kmcTagPatch, kmcOnTagsAdded, kmcTick, kmcRules, kmcHoldSet,
  kmcTraveller, kmcDocClaim, kmcDocDone, kmcAlreadySent, kmcReceiptPdf, KMC_BUILTIN_RULES} from './kmc-crm.js';
import {handleKmc} from './kmc-trips.js';
import {fuaConfig, fuaOnCustomerMessage} from './travel-followup-auto.js';
import {travelStaleProcessClient} from './travel-status-auto.js';

const C={Id:9, industry:'travel', custom_dashboard:'kmc', authentik_email:'boss@kmc.org', team_emails:'a@kmc.org,b@kmc.org'};
const NOW=Date.parse('2026-12-23T06:30:00Z'), H=36e5, iso=t=>new Date(t).toISOString(), ago=h=>iso(NOW-h*H);
function setup(leads){
  const env={DB:sqliteD1()}, notes=[], sends=[], casts=[]; let failPatch=false;
  env.DB.raw.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY, client_id INTEGER, lead_id INTEGER, role TEXT, content TEXT, ts TEXT, status TEXT DEFAULT '', error TEXT DEFAULT '', sender_type TEXT, sender_name TEXT);
    CREATE TABLE followup_v3_enrollments (client_id INTEGER, lead_id INTEGER, status TEXT, sends INTEGER, ended_at TEXT)`);
  const deps={listLeads:async()=>leads, getLead:async(e,cid,id)=>leads.find(l=>l.Id===Number(id))||null, leadByPhone:async()=>null,
    patchLeads:async(e,rows)=>{ if(failPatch) throw new Error('NocoDB 500'); for(const p of rows) Object.assign(leads.find(l=>l.Id===p.Id),p); },
    broadcast:async(e,c,m)=>casts.push(m), notify:async(e,c,to,m)=>notes.push({to,...m}), autoMax:()=>Infinity, nextAgent:async()=>'b@kmc.org',
    sendDocument:async(e,c,p,d)=>{ sends.push(d); return {ok:true,via:'chat'}; }};
  const call=async(who,method,path,body)=>{ const r=await handleKmc(new Request('https://w.test/kmc'+path,{method,headers:{Authorization:'Bearer '+who},...(body?{body:JSON.stringify(body)}:{})}),env,
    {requireSession:async q=>({cid:'9',email:q.headers.get('Authorization').slice(7)}),getClient:async()=>C,json:(d,s=200)=>new Response(JSON.stringify(d),{status:s}),crm:deps}); return {status:r.status,body:await r.json()}; };
  return {env,deps,notes,sends,casts,call,fail:v=>{ failPatch=v; }};
}
const board=chatsV2Board(C);

test('board: Confirmed by key, colours, No Response always there; other accounts unchanged', ()=>{
  assert.equal(board.byKey.booking_closed.label,'Confirmed');
  assert.equal(board.byKey.c_no_response.label,'No Response');
  assert.equal(new Set(board.list.map(s=>s.color)).size, board.list.length, 'every stage has its own colour');
  const own=chatsV2Board({...C,flow_json:JSON.stringify({travelStages:[{key:'booking_closed',label:'Booking closed',color:'#123abc'},{key:'c_x',label:'Mine',color:'red'}]})});
  assert.equal(own.byKey.booking_closed.label,'Confirmed'); assert.equal(own.byKey.booking_closed.color,'#123ABC'); assert.equal(own.byKey.c_x.color,'');
  const other=chatsV2Board({industry:'travel'});
  assert.equal(other.byKey.booking_closed.label,'Booking closed'); assert.equal(other.byKey.c_no_response,undefined); assert.equal(other.byKey.new.color,undefined);
});

test('a person\'s move is protected until the customer does something or the cool-down passes', ()=>{
  const l={TravelStatusBy:'a@kmc.org',TravelStatusAt:ago(5),LastCustomerMsgAt:ago(9)};
  assert.equal(kmcManualHold(l,{now:NOW}),true);
  assert.equal(kmcManualHold({...l,LastCustomerMsgAt:ago(1)},{now:NOW}),false);
  assert.equal(kmcManualHold(l,{now:NOW,coolHours:4}),false);
  assert.equal(kmcManualHold({...l,TravelStatusBy:'auto'},{now:NOW}),false);
});

test('plan: priority settles conflicts, no back-and-forth, closed enquiries stay put', ()=>{
  const R=(id,priority,move,extra={})=>({...kmcRule({id,name:'r'+id,priority,trigger_on:'timer',conditions:[{k:'in_stage_hours',v:1}],actions:[{k:'move',v:move}],...extra})});
  const lead={Id:1,TravelStatus:'c_qualified',TravelStatusBy:'auto',TravelStatusAt:ago(48),LastCustomerMsgAt:ago(60)};
  const x={lead,stage:'c_qualified',board,trigger:'timer',now:NOW};
  let p=kmcPlan([R(1,50,'quote_sent'),R(2,5,'c_no_response')],x);
  assert.deepEqual(p.map(a=>a.actions),[[{k:'move',v:'c_no_response'}]]);
  const looped={...lead,TravelStatusLog:JSON.stringify([{at:ago(48),by:'auto',from:'c_no_response',to:'c_qualified'}])};
  assert.equal(kmcWouldLoop(looped,'c_no_response'),true);
  assert.equal(kmcPlan([R(2,5,'c_no_response')],{...x,lead:looped}).length,0);
  assert.equal(kmcPlan([R(1,5,'c_qualified')],{...x,stage:'lost'}).length,0);
  assert.equal(kmcPlan([R(1,5,'c_qualified',{enabled:false})],{...x,stage:'new'}).length,0);
});

test('rule check: readable errors, unknown stage refused', ()=>{
  const ok={name:'x',trigger_on:'timer',conditions:[{k:'no_reply_hours',v:24}],actions:[{k:'move',v:'lost'}]};
  assert.equal(kmcRuleCheck(ok,board).actions.length,1);
  assert.throws(()=>kmcRuleCheck({...ok,conditions:[]},board),/at least one condition/);
  assert.throws(()=>kmcRuleCheck({...ok,actions:[{k:'move',v:'c_gone'}]},board),/does not exist/);
  assert.throws(()=>kmcRuleCheck({...ok,conditions:[{k:'message_has',v:'hi'}]},board),/customer message/);
  assert.throws(()=>kmcRuleCheck({...ok,conditions:[{k:'no_reply_hours',v:''}]},board),/not filled in/);
});

test('reply: No Response → Qualified once per event; a hold or opt-out stops it', async()=>{
  const leads=[{Id:1,Name:'Asha',TravelStatus:'c_no_response',TravelStatusBy:'a@kmc.org',TravelStatusAt:ago(2)},{Id:2,TravelStatus:'c_no_response'},{Id:3,TravelStatus:'c_no_response',OptOut:'Yes'},{Id:4,TravelStatus:'quote_sent'}];
  const t=setup(leads); await kmcHoldSet(t.env,9,2,{by:'a@kmc.org',now:NOW});
  for(const l of leads) await kmcOnCustomerMessage(t.env,C,l,'hi',t.deps,NOW);
  assert.deepEqual(leads.map(l=>l.TravelStatus),['c_qualified','c_no_response','c_no_response','quote_sent']);
  const log=JSON.parse(leads[0].TravelStatusLog)[0];
  assert.equal(log.rule,'Customer replied → Qualified'); assert.equal(log.from,'c_no_response'); assert.equal(log.by,'auto');
  leads[0].TravelStatus='c_no_response';
  assert.deepEqual(await kmcOnCustomerMessage(t.env,C,leads[0],'hi',t.deps,NOW+1000),[],'same event, not twice');
  assert.deepEqual(await kmcOnCustomerMessage(t.env,{...C,custom_dashboard:''},leads[0],'hi',t.deps,NOW+9e6),[],'other dashboards untouched');
});

test('timer: all follow-ups sent and no reply → No Response, but never over a teammate\'s move', async()=>{
  const base={TravelStatus:'quote_sent',TravelStatusBy:'auto',TravelStatusAt:ago(200),LastCustomerMsgAt:ago(210),LastMsgAt:ago(30)};
  const leads=[{Id:1,...base},{Id:2,...base,TravelStatusBy:'a@kmc.org',TravelStatusAt:ago(40)},{Id:3,...base,LastCustomerMsgAt:ago(10)},{Id:4,...base}];
  const t=setup(leads);
  for(const id of [1,2,3]) t.env.DB.raw.exec(`INSERT INTO followup_v3_enrollments VALUES (9,${id},'completed',3,'${ago(30)}')`);
  await kmcTick(t.env,C,t.deps,NOW);
  assert.deepEqual(leads.map(l=>l.TravelStatus),['c_no_response','quote_sent','quote_sent','quote_sent']);
  assert.equal((await kmcTick(t.env,C,t.deps,NOW)).ruled,0);
});

test('a failed action is recorded, told to the admin and can be retried once', async()=>{
  const leads=[{Id:1,Name:'Asha',TravelStatus:'c_no_response'}], t=setup(leads);
  t.fail(true); await kmcOnCustomerMessage(t.env,C,leads[0],'hi',t.deps,NOW);
  assert.match(t.notes[0].title,/Automation failed/); assert.match(t.notes[0].body,/NocoDB 500/);
  const run=(await t.call('boss@kmc.org','GET','/activity?status=failed')).body.runs[0]; assert.equal(run.status,'failed');
  t.fail(false);
  assert.equal((await t.call('a@kmc.org','POST','/automation/retry',{id:run.id})).status,403);
  assert.equal((await t.call('boss@kmc.org','POST','/automation/retry',{id:run.id})).status,200);
  assert.equal(leads[0].TravelStatus,'c_qualified');
  assert.equal((await t.call('boss@kmc.org','POST','/automation/retry',{id:run.id})).status,400);
});

test('reminders: the assigned agent, once per due time, in the account\'s time', async()=>{
  assert.equal(kmcLocal(NOW,'Asia/Kolkata'),'2026-12-23T12:00');
  const leads=[{Id:1,Name:'Asha',Owner:'A@kmc.org',ReminderDate:'2026-12-23T11:45',CallLog:JSON.stringify([{outcome:'Callback Requested'}])},{Id:2,ReminderDate:'2026-12-23T12:30'},{Id:3,ReminderDate:'2026-11-01'},{Id:4,ReminderDate:'2026-12-23'}];
  const t=setup(leads); await kmcTick(t.env,C,t.deps,NOW); await kmcTick(t.env,C,t.deps,NOW);
  assert.deepEqual(t.notes.map(n=>[n.to[0],n.lead_id]),[['a@kmc.org',1],['boss@kmc.org',4]]);
  assert.match(t.notes[0].title,/Call back: Asha/);
  leads[0].ReminderDate='2026-12-23T12:15'; await kmcTick(t.env,C,t.deps,NOW+H);
  assert.equal(t.notes.filter(n=>n.lead_id===1).length,2,'rescheduled → a new reminder');
});

test('a follow-up date survives an automatic stage change', ()=>{
  const l={Id:1,TravelStatus:'follow_up_pending',TravelFollowUpAt:'2026-12-25T10:00'};
  const p=kmcMovePatch(l,'c_qualified',board,{now:NOW});
  assert.equal(kmcNextFollowUp({...l,...p}),'2026-12-25T10:00');
  assert.equal(kmcMovePatch({Id:1,Stage:'won',TravelStatus:'booking_closed'},'c_qualified',board).Stage,'new');
  assert.equal(kmcStageOf({Stage:'won',TravelStatus:'new'},board),'booking_closed');
});

test('messages WhatsApp refused are told to the admin once', async()=>{
  const t=setup([]); t.env.DB.raw.exec(`INSERT INTO lead_messages (client_id,lead_id,role,ts,status,error) VALUES (9,1,'assistant','${ago(1)}','failed','131047 window')`);
  assert.equal((await kmcTick(t.env,C,t.deps,NOW)).failed,1); assert.equal((await kmcTick(t.env,C,t.deps,NOW)).failed,0);
  assert.equal(t.notes.length,1);
});

test('documents: two at once send once; resend needs the shown attempt; a failure can be sent again', async()=>{
  const {env}=setup([]), d={lead_id:5,kind:'itinerary',doc_key:'pkg:1',title:'Hampta',recipient:'9198',by:'A@kmc.org'};
  const two=await Promise.all([kmcDocClaim(env,9,d),kmcDocClaim(env,9,d)]);
  assert.deepEqual(two.map(x=>x.ok).sort(),[false,true]);
  await kmcDocDone(env,two.find(x=>x.ok).id);
  const again=await kmcDocClaim(env,9,d); assert.equal(again.ok,false); assert.equal(again.last.sent_by,'a@kmc.org');
  const re=await Promise.all([kmcDocClaim(env,9,{...d,resend:1}),kmcDocClaim(env,9,{...d,resend:1})]);
  assert.equal(re.filter(x=>x.ok).length,1);
  await kmcDocDone(env,re.find(x=>x.ok).id,'HTTP 500');
  assert.equal((await kmcDocClaim(env,9,d)).ok,true);
  assert.equal((await kmcDocClaim(env,8,d)).ok,true,'another account');
  const cut={status:'sending',kind:'itinerary',attempt:1,at:ago(1)};
  assert.equal(kmcAlreadySent(cut,NOW).last.status,'unknown','a send cut off midway can be repeated'); assert.equal(kmcAlreadySent({...cut,at:iso(NOW)},NOW).last.status,'sending');
});

test('traveller ID: same person keeps it, a family member on the same phone gets their own', async()=>{
  const {env}=setup([]), T=x=>kmcTraveller(env,9,x);
  const a=await T({phone:'+91 98470 00001',name:'Esha 🌸'}); assert.equal(a,'KMC-T-00001');
  assert.equal(await T({phone:'9847000001',name:'Esha K',booking:true}),a);
  assert.equal(await T({phone:'9847000001',name:'esha k',booking:true}),a);
  assert.equal(await T({phone:'9847000001',name:'Ravi',booking:true}),'KMC-T-00002');
  assert.equal(await T({phone:'9847000001',name:'Whatever'}),a);
  assert.equal(await T({phone:'',name:'x'}),'');
});

test('receipt on WhatsApp: previous payments, balance, personal message, no double send', async()=>{
  const leads=[{Id:7,Name:'Asha',Phone:'919847000001'}], t=setup(leads), B='boss@kmc.org';
  const trip=(await t.call(B,'POST','/trips',{name:'Hampta Pass'})).body.id;
  const dep=(await t.call(B,'POST','/departures',{trip_id:trip,code:'H1',depart_date:'2027-05-10'})).body.id;
  const px=(await t.call(B,'POST','/passengers',{departure_id:dep,name:'Asha',phone:'9847000001',package_cost:30000,lead_id:7})).body; assert.match(px.traveller_no,/^KMC-T-/);
  const pay=async amount=>(await t.call(B,'POST','/payments',{passenger_id:px.id,instalment:'advance',amount,paid_on:'2026-12-01',method:'Cash',verify:true,confirm_duplicate:true})).body;
  await pay(5000); const p2=await pay(7000);
  const r=(await t.call(B,'GET','/receipt?id='+p2.id)).body.receipt;
  assert.deepEqual([r.package_cost,r.previous_total,r.amount,r.balance,r.previous.length,r.traveller_no],[30000,5000,7000,18000,1,px.traveller_no]);
  assert.equal((await t.call('a@kmc.org','POST','/receipt/send',{id:p2.id})).status,403,'coordinators do not see money');
  assert.equal((await t.call(B,'POST','/receipt/send',{id:p2.id,message:'See you on the trail!'})).status,200);
  assert.equal(t.sends[0].message,'See you on the trail!');
  const pdf=new TextDecoder().decode(t.sends[0].bytes);
  for(const s of ['Rs. 30,000','Rs. 5,000','Rs. 7,000','Rs. 18,000',r.receipt_no,px.traveller_no]) assert.ok(pdf.includes(s),s);
  const twice=await t.call(B,'POST','/receipt/send',{id:p2.id}); assert.equal(twice.status,409); assert.equal(twice.body.last.attempt,1);
  assert.equal((await t.call(B,'POST','/receipt/send',{id:p2.id,resend:1})).status,200);
  assert.equal((await t.call(B,'GET','/docs?lead_id=7')).body.docs.length,2);
  await t.call(B,'POST','/passengers',{id:px.id,departure_id:dep,name:'Asha Menon',phone:'9000000000',package_cost:30000});
  assert.equal((await t.call(B,'GET','/data')).body.passengers[0].traveller_no,px.traveller_no,'a corrected name keeps the ID');
});

test('receipt PDF: brackets and rupee are safe', ()=>{
  const pdf=new TextDecoder().decode(kmcReceiptPdf({receipt:{receipt_no:'R(1)',passenger:{name:'A (B) \\ ₹',booking_no:'B'},payment:{},previous:[],previous_total:0,amount:1,cumulative:1,package_cost:1,balance:0},settings:{currency:'INR',org_name:'K'}}));
  assert.ok(pdf.includes('A \\(B\\) \\\\ Rs.')); assert.ok(pdf.endsWith('%%EOF\n'));
  const off=Number(/startxref\n(\d+)/.exec(pdf)[1]); assert.equal(pdf.slice(off,off+4),'xref');
});

test('admin routes: rules are saved, switched, and a deleted built-in stays deleted', async()=>{
  const t=setup([]), B='boss@kmc.org';
  let a=(await t.call(B,'GET','/automation')).body; assert.equal(a.rules.length,KMC_BUILTIN_RULES.length);
  assert.equal((await t.call('a@kmc.org','POST','/automation/rule',{id:a.rules[0].id,enabled:false})).status,403);
  await t.call(B,'POST','/automation/rule',{id:a.rules[0].id,enabled:false});
  await t.call(B,'POST','/automation/rule',{id:a.rules[1].id,delete:true});
  const n=await t.call(B,'POST','/automation/rule',{name:'Hot',priority:3,trigger_on:'reply',conditions:[{k:'message_has',v:'book, pay'}],actions:[{k:'assign',v:'round_robin'},{k:'notify',v:'agent'}]}); assert.equal(n.status,200);
  a=(await t.call(B,'GET','/automation')).body;
  assert.deepEqual(a.rules.map(r=>[r.name,r.enabled]),[['Hot',true],['Customer replied → Qualified',false]]);
  const lead={Id:1,Name:'Z',TravelStatus:'new'}; const t2lead=t; t2lead.deps.getLead=async()=>lead; t2lead.deps.patchLeads=async(e,[p])=>Object.assign(lead,p);
  await kmcOnCustomerMessage(t.env,C,lead,'I want to BOOK',t.deps,NOW); assert.equal(lead.Owner,'b@kmc.org'); assert.deepEqual(t.notes.at(-1).to,['b@kmc.org']);
  await t.call(B,'POST','/settings',{settings:{rules_paused:true}}); lead.Owner='';
  await kmcOnCustomerMessage(t.env,C,lead,'book',t.deps,NOW+H); assert.equal(lead.Owner,'');
});

test('older automations leave KMC stages alone', async()=>{
  const on=JSON.stringify({enabled:true});
  assert.equal(fuaConfig({...C,travel_followup_auto:on}).lost_after,false); assert.equal(fuaConfig({industry:'travel',travel_followup_auto:on}).lost_after,true);
  const p=await fuaOnCustomerMessage({...C,travel_followup_auto:on},{Id:1,TravelStatus:'quote_sent',TravelStatusAt:ago(99),TravelAutoFuCount:1,TravelAutoFuLastAt:ago(9)},{patch:async()=>{},broadcast:async()=>{}},new Date(NOW));
  assert.deepEqual(p,{Id:1,TravelAutoFuCount:0,TravelAutoFuLastAt:''});
  const rows=[], deps={listLeads:async()=>[{Id:1,TravelStatus:'quote_sent',TravelStatusAt:ago(99)},{Id:2,TravelStatus:'quote_sent',TravelStatusAt:ago(99),ReminderDate:'2026-12-30'}],patch:async r=>rows.push(...r),email:async()=>{},broadcast:async()=>{}};
  await travelStaleProcessClient(C,deps,new Date(NOW));
  assert.deepEqual(rows,[{Id:1,TravelFollowUpAt:'2026-12-23',ReminderDate:'2026-12-23'}]);
});

const callOf=(outcome,h=0,x={})=>JSON.stringify([{outcome,at:ago(h),by:'a@kmc.org',...x}]);
test('a call outcome picks the stage; later stages and newer choices are never undone', ()=>{
  const to=(l,o,x)=>kmcCallPatch({Id:1,CallLog:callOf(o,1,x),...l},board,{now:NOW})?.TravelStatus||null;
  for(const o of ['No Answer','Voicemail','Busy','Switched Off']) assert.equal(to({},o),'not_reachable',o);
  for(const s of ['first_call','c_qualified','follow_up_pending','c_no_response']) assert.equal(to({TravelStatus:s},'No Answer'),'not_reachable',s);
  assert.equal(to({Stage:'human_handover'},'No Answer'),'not_reachable');
  assert.equal(to({TravelStatus:'not_reachable'},'Answered'),'first_call');
  assert.equal(to({TravelStatus:'c_qualified'},'Answered'),null);
  for(const x of ['','not_reachable','follow_up_pending','first_call']) assert.equal(to({TravelStatus:x},'Interested'),'c_qualified',x);
  assert.equal(to({TravelStatus:'quote_sent'},'Interested'),null); assert.equal(to({Stage:'won'},'Not Interested'),null);
  const no=kmcCallPatch({Id:1,TravelStatus:'quote_sent',ReminderDate:'2026-12-30',CallLog:callOf('Not Interested')},board,{now:NOW});
  assert.deepEqual([no.TravelStatus,no.Stage,no.TravelLostReason,no.ReminderDate],['lost','lost','Not interested','']);
  assert.equal(to({},'Attempted'),null); assert.equal(to({},'Moved to WhatsApp'),null); assert.equal(kmcCallPatch({Id:1},board),null);
  for(const l of [{TravelStatus:'quote_sent'},{TravelStatus:'payment_pending'},{Stage:'won'},{Stage:'lost'}]) for(const o of ['No Answer','Callback Requested','Answered']) assert.equal(to(l,o),null);
  assert.equal(to({TravelStatus:'new',TravelStatusBy:'a@kmc.org',TravelStatusAt:ago(0.5)},'No Answer'),null,'moved by hand after the call');
  const p=kmcCallPatch({Id:1,CallLog:callOf('Callback Requested',1,{callback:'2026-12-24T15:00'})},board,{now:NOW});
  assert.equal(p.TravelStatus,'follow_up_pending'); assert.equal(p.TravelFollowUpAt,'2026-12-24T15:00');
  assert.equal(kmcCallPatch({Id:1,TravelStatus:'follow_up_pending',TravelFollowUpAt:'2026-12-24T15:00',CallLog:callOf('No Answer')},board,{now:NOW}).ReminderDate,'2026-12-24T15:00','the promised time is kept');
});
test('a tag moves the stage: the four tags, however typed; bookings and quotations are kept', async()=>{
  const to=(t,l={})=>kmcTagPatch({Id:1,...l},[].concat(t),board,{now:NOW});
  for(const [t,s] of [['No Answer','not_reachable'],['Interested','c_qualified'],['Not Interested','lost'],['Answered','first_call'],['❌ not-interested','lost'],['NO ANSWER','not_reachable']]) assert.equal(to(t)?.TravelStatus,s,t);
  assert.equal(to('Hot'),null); assert.equal(to('Interested in Kashmir'),null);
  assert.equal(JSON.parse(to('Answered').TravelStatusLog)[0].rule,'Tag: Answered');
  assert.equal(to('Interested',{TravelStatus:'new',TravelStatusBy:'a@kmc.org',TravelStatusAt:iso(NOW+60e3)}).TravelStatus,'c_qualified','a stage set by hand before the tag, on a phone whose clock runs ahead');
  const back=to('Interested',{TravelStatus:'lost',Stage:'lost',TravelLostReason:'Not interested'}); assert.deepEqual([back.TravelStatus,back.Stage,back.TravelLostReason],['c_qualified','new','']);
  for(const s of ['quote_sent','payment_pending']) for(const t of ['No Answer','Interested','Answered']) assert.equal(to(t,{TravelStatus:s}),null,s+t);
  for(const t of ['No Answer','Interested','Not Interested','Answered']) assert.equal(to(t,{TravelStatus:'booking_closed',Stage:'won'}),null,t);
  const leads=[{Id:1},{Id:2},{Id:3}], {env,deps,casts}=setup(leads);
  await kmcOnTagsAdded(env,C,[{id:1,added:['Hot','No Answer']},{id:2,added:['Hot']}],deps,NOW);
  assert.deepEqual(leads.map(l=>l.TravelStatus||''),['not_reachable','','']); assert.deepEqual(casts.map(m=>m.lead_ids),[[1]]);
  await kmcOnTagsAdded(env,{...C,custom_dashboard:''},[{id:3,added:['No Answer']}],deps,NOW); assert.equal(leads[2].TravelStatus,undefined,'KMC only');
});
test('the 15-minute run catches up recent calls only, once, and not over a customer reply', async()=>{
  const leads=[{Id:1,CallLog:callOf('No Answer',5)},{Id:2,CallLog:callOf('No Answer',5),LastCustomerMsgAt:ago(1)},{Id:3,CallLog:callOf('No Answer',24*20)},{Id:4,CallLog:callOf('No Answer',5),OptOut:'Yes'},{Id:5,TravelStatus:'follow_up_pending',TravelStatusAt:ago(5.01),CallLog:callOf('Not Interested',5)}];
  const {env,deps,casts}=setup(leads); await kmcTick(env,C,deps,NOW);
  assert.deepEqual(leads.map(l=>l.TravelStatus||''),['not_reachable','','','','follow_up_pending']); assert.equal(casts.filter(m=>m.type==='lead_updated').length,1);
  const at=leads[0].TravelStatusLog; await kmcTick(env,C,deps,NOW+9e5); assert.equal(leads[0].TravelStatusLog,at);
});
test('KMC uses its own stages in the Inbox whatever its industry says', ()=>{
  const b=chatsV2Board({...C,industry:'tourism'});
  assert.equal(chatsV2BoardStage({stage:'human_handover',travel_status:'not_reachable'},b),'not_reachable');
  assert.equal(chatsV2BoardStage({stage:'lost',travel_status:''},b),'lost'); assert.equal(chatsV2Board({industry:'tourism'}),null);
});
