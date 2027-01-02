// 📦 Travel Packages Pro — pure rules (packages-pro.js) and the routes on SQLite
// (packages-pro-routes.js), including how the 16 features feed each other once activated.
import test from 'node:test';
import assert from 'node:assert/strict';
import {tppResolveFeatures,tppNeedsAll,tppDependants,TPP_KEYS,tppSettingsPatch,tppConfig,tppPrice,tppParseRequest,tppBuildOptions,
  tppAllotmentStats,tppInterestScore,tppCapiEvent,tppMatchVisa,tppInstalmentPlan,tppInstalmentStatus,tppTripSchedule,tppParseDays,
  tppRating,tppReviewFromText,tppRepeatCandidates,tppFunnel,tppPnl,tppPhone,tppWaMessage,tppOn} from './packages-pro.js';
import {handlePackagesPro,tppRunDaily,tppMaybeCaptureReview,tppBotBuild,tppPackageAvailability,tppRecordEvent} from './packages-pro-routes.js';
import {sqliteD1} from './umrah-test-env.js';

const PKGS=[
  {Id:11, name:'Malaysia Delight', destination:'Kuala Lumpur, Genting', nights:4, sell_price:42000, child_price:30000, region:'international', currency:'INR'},
  {Id:12, name:'Bali Escape', destination:'Bali', nights:5, sell_price:55000, region:'international', currency:'INR'},
  {Id:13, name:'Kerala Backwaters', destination:'Alleppey', nights:3, sell_price:18000, region:'domestic', currency:'INR'},
];
const VISAS=[{Id:5, visa_country:'Malaysia', visa_type:'eVisa', processing_time:'3 days', status:'active'},{Id:6, visa_country:'Indonesia', visa_type:'VOA'}];
const ITINS=[{Id:1, title:'Malaysia Delight', days:JSON.stringify([{day_no:1,title:'Arrive KL',items:[{type:'transfer',description:'Airport pickup'}]},{day_no:2,title:'Genting',items:[{type:'activity',time:'09:00',description:'Cable car'}]}])}];

function env(clientExtra={},depsExtra={}){
  const client={Id:7, ta_enabled:'Yes', authentik_email:'boss@x.com', team_emails:'boss@x.com,sales@x.com', client_name:'Sky Travels', ...clientExtra};
  const sent=[], capi=[];
  const e={DB:sqliteD1()};
  const deps={
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClientById:async()=>client,
    ensureClientColumns:async()=>{},
    patchClientFields:async(_e,_id,f)=>Object.assign(client,f),
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    readTa:async(_e,_c,_id,kind)=>({packages:PKGS,visas:VISAS,itineraries:ITINS}[kind]||[]),
    liveFare:async(_e,_id,s)=>({adult:12000, child:9000, infant:2000, currency:'INR', airline:'MH', search:s}),
    waSend:async(_e,_c,_id,body)=>{ sent.push(body); return 'wamid.'+sent.length; },
    capi:async(_e,_c,key,who,extra)=>{ capi.push({key,who,extra}); return {ok:true}; },
    ...depsExtra,
  };
  const call=async(who,method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer '+who,'Content-Type':'application/json'}};
    if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handlePackagesPro(new Request('https://w.test'+path,init),e,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  return {client,env:e,deps,call,sent,capi};
}

test('features: needs pull in, dependants drop out, all 16 on by default', ()=>{
  assert.equal(TPP_KEYS.length,16);
  const all=tppResolveFeatures({});
  assert.ok(TPP_KEYS.every(k=>all[k]));
  assert.deepEqual([...tppNeedsAll('instalments')].sort(),['live_price','pnl']);
  assert.ok(tppDependants('booking_ops').includes('reviews')); // reviews → trip_messages → booking_ops
  const noAllot=tppResolveFeatures(all,{allotment:false});
  for(const k of ['allotment','release_alerts','booking_ops','visa_attach','trip_messages','broadcast','reviews','repeat']) assert.equal(noAllot[k],false,k);
  assert.equal(noAllot.interest,true);
  const back=tppResolveFeatures(noAllot,{reviews:true});
  for(const k of ['reviews','trip_messages','booking_ops','allotment']) assert.equal(back[k],true,k);
});

test('settings: needs Travel Agency, first activation turns the whole chain on, off keeps choices', ()=>{
  assert.match(tppSettingsPatch({enabled:true},{ta_enabled:'No'}).error,/Travel Agency/);
  const on=tppSettingsPatch({enabled:true},{ta_enabled:'Yes'}).fields;
  assert.equal(on.pkg_pro_enabled,'Yes');
  assert.ok(Object.values(JSON.parse(on.pkg_pro_config).features).every(Boolean));
  const c={ta_enabled:'Yes',...on};
  const less=tppSettingsPatch({features:{pnl:false}},c).fields;
  const f=JSON.parse(less.pkg_pro_config).features;
  assert.equal(f.pnl,false); assert.equal(f.instalments,false); assert.equal(f.subagents,false); assert.equal(f.live_price,true);
  const offF=tppSettingsPatch({enabled:false},{ta_enabled:'Yes',...less}).fields;
  assert.equal(offF.pkg_pro_enabled,'No');
  const again=tppSettingsPatch({enabled:true},{ta_enabled:'Yes',...offF}).fields;
  assert.equal(JSON.parse(again.pkg_pro_config).features.pnl,false, 'reactivating keeps the saved switches');
  assert.equal(tppOn({ta_enabled:'No',pkg_pro_enabled:'Yes'}),false);
  // On by default for travel accounts; an explicit No turns it off; other industries opt in.
  assert.equal(tppOn({ta_enabled:'Yes',industry:'travel'}),true);
  assert.equal(tppOn({ta_enabled:'Yes',industry:'travel',pkg_pro_enabled:'No'}),false);
  assert.equal(tppOn({ta_enabled:'Yes',industry:'education'}),false);
  assert.equal(tppOn({ta_enabled:'Yes',industry:'education',pkg_pro_enabled:'Yes'}),true);
});

test('pricing: package price, fixed breakdown, live fare and margin', ()=>{
  const p=PKGS[0];
  const plain=tppPrice(p,null,{adults:2,children:1});
  assert.equal(plain.total,114000); assert.equal(plain.source,'package');
  const pricing={land_adult:20000,land_child:12000,flight_mode:'live',flight_adult:15000,origin:'COK',destination:'KUL',margin_type:'pct',margin_value:10};
  const fixed=tppPrice(p,pricing,{adults:2},{cfg:tppConfig({})});
  assert.equal(fixed.cost,70000); assert.equal(fixed.total,77000); assert.equal(fixed.fare_used,false);
  const live=tppPrice(p,pricing,{adults:2,children:1},{fare:{adult:12000,child:9000},cfg:tppConfig({})});
  assert.equal(live.cost,20000*2+12000+12000*2+9000); assert.equal(live.total,tppPrice(p,pricing,{adults:2,children:1},{fare:{adult:12000,child:9000}}).total);
  assert.equal(live.fare_used,true);
  const flat=tppPrice(p,{...pricing,margin_type:'fixed',margin_value:3000},{adults:2},{fare:{adult:12000}});
  assert.equal(flat.margin,6000);
});

test('chat builder: one sentence → matching priced options', ()=>{
  const r=tppParseRequest('5 days Malaysia, 2 adults 1 kid, budget 1.2L');
  assert.deepEqual([r.nights,r.adults,r.children,r.budget],[4,2,1,120000]);
  assert.deepEqual(r.words,['malaysia']);
  const opts=tppBuildOptions(r,PKGS,p=>tppPrice(p,null,r));
  assert.equal(opts.length,1); assert.equal(opts[0].pkg.Id,11);
  assert.equal(tppParseRequest('honeymoon bali for a couple').adults,2);
});

test('allotment, interest score, capi, visa, instalments, trip, reviews, repeat, funnel, p&l', ()=>{
  const st=tppAllotmentStats({seats_total:20,rooms_total:10,depart_date:'2026-12-20',release_date:'2026-12-05'},{pax:17,rooms:8},'2026-12-01');
  assert.deepEqual([st.seats_left,st.rooms_left,st.release_warn,st.scarcity],[3,2,true,true]);
  const now=Date.parse('2026-12-01T00:00:00Z');
  assert.equal(tppInterestScore([{kind:'enquire',at:'2026-11-30T12:00:00Z'},{kind:'pdf',at:'2026-11-30T12:00:00Z'},{kind:'details',at:'2026-11-30T12:00:00Z'}],now).stage,'hot');
  assert.equal(tppInterestScore([{kind:'details',at:'2026-09-01T00:00:00Z'}],now).stage,'cold');
  assert.equal(tppCapiEvent('booked',11,5000,'INR').extra.eventName,'Purchase');
  assert.equal(tppCapiEvent('asked',11),null);
  assert.equal(tppMatchVisa(PKGS[0],VISAS).Id,5);
  assert.equal(tppMatchVisa(PKGS[1],VISAS).Id,6);  // Bali → Indonesia
  assert.equal(tppMatchVisa(PKGS[2],VISAS),null);  // domestic
  const plan=tppInstalmentPlan({total:100000,depart_date:'2027-02-01',start:'2026-12-01',deposit_pct:25,months:3,last_due_days_before:14});
  assert.equal(plan.rows.reduce((s,r)=>s+r.amount,0),100000);
  assert.ok(plan.rows.every(r=>r.due_on<='2027-01-18'));
  assert.equal(plan.rows[0].label,'Deposit');
  const stt=tppInstalmentStatus([{amount:100,paid_amount:0,due_on:'2026-11-20'},{amount:100,paid_amount:100,due_on:'2026-11-20'}],'2026-12-01');
  assert.deepEqual(stt.map(x=>x.state),['overdue','paid']);
  const sch=tppTripSchedule(tppParseDays(ITINS[0].days),{depart_date:'2026-12-20',guide_name:'Ali'},{agency:'Sky'});
  assert.equal(sch[1].date,'2026-12-21'); assert.match(sch[1].text,/Cable car/); assert.match(sch[1].text,/Ali/);
  assert.deepEqual(tppReviewFromText('5 lovely trip'),{rating:5,comment:'lovely trip'});
  assert.equal(tppReviewFromText('⭐⭐⭐⭐').rating,4);
  assert.equal(tppReviewFromText('when is my flight'),null);
  assert.equal(tppRating([{rating:5},{rating:4}]).avg,4.5);
  const rep=tppRepeatCandidates([{phone:'9199',name:'A',package_id:11,package_name:'Malaysia Delight',depart_date:'2026-01-01',return_date:'2026-01-05',status:'completed'}],
    PKGS,[{id:9,package_id:12,package_name:'Bali Escape',depart_date:'2027-01-10',seats_left:4}],{today:'2026-12-01',afterDays:180});
  assert.equal(rep.length,1); assert.equal(rep[0].offer.package_id,12);
  const fun=tppFunnel([{package_id:11,phone:'1',kind:'details'},{package_id:11,phone:'2',kind:'quoted'}],[{package_id:11,pax:2,total:84000,status:'confirmed'}],PKGS);
  assert.equal(fun[0].leads,2); assert.equal(fun[0].booked,1); assert.equal(fun[0].conversion_pct,50);
  const pnl=tppPnl([{package_id:11,depart_date:'2026-12-20',total:100,cost:70,commission:5,collected:40,pax:2,status:'confirmed'},{package_id:11,depart_date:'2026-12-20',total:50,cost:30,pax:1,status:'cancelled'}]);
  assert.deepEqual([pnl.totals.sold,pnl.totals.profit,pnl.totals.due],[100,25,60]);
  assert.equal(tppPhone('050 123 4567','971'),'971501234567');
  assert.equal(tppWaMessage({templates:{trip_day:{name:'trip_update',lang:'en'}}},'trip_day','971501234567','hi').type,'template');
});

test('routes: off until activated; owner-only switch; the chain runs end to end', async()=>{
  const t=env();
  assert.equal((await t.call('boss@x.com','GET','/packages-pro/overview')).status,403);
  assert.equal((await t.call('sales@x.com','PUT','/packages-pro/settings',{enabled:true})).status,403);
  const on=await t.call('boss@x.com','PUT','/packages-pro/settings',{enabled:true});
  assert.equal(on.status,200); assert.equal(on.body.enabled,true);
  assert.ok(Object.values(on.body.features).every(Boolean));

  // 1 · pricing with a live route, then a quote that pulls today's fare.
  assert.equal((await t.call('sales@x.com','PUT','/packages-pro/pricing',{package_id:'11',land_adult:20000})).status,403);
  const pr=await t.call('boss@x.com','PUT','/packages-pro/pricing',{package_id:'11',land_adult:20000,land_child:12000,flight_mode:'live',origin:'cok',destination:'kul',margin_type:'pct',margin_value:10});
  assert.equal(pr.status,200); assert.equal(pr.body.pricing.origin,'COK');
  const qt=await t.call('sales@x.com','POST','/packages-pro/quote',{package_id:'11',adults:2,live:true,depart_date:'2027-01-10',phone:'+971501112222'});
  assert.equal(qt.status,200); assert.equal(qt.body.price.total,(20000*2+12000*2)*1.1);
  assert.equal(qt.body.price.cost,undefined,'staff never see cost');
  assert.ok(t.capi.some(x=>x.extra.eventName==='AddToCart'));

  // 3 · allotment, booking blocks seats; overbooking is refused.
  const al=await t.call('boss@x.com','POST','/packages-pro/allotments',{package_id:'11',package_name:'Malaysia Delight',depart_date:'2027-01-10',return_date:'2027-01-14',release_date:'2026-12-31',seats_total:4,rooms_total:2,guide_name:'Ali'});
  assert.equal(al.status,200); const aid=al.body.allotment.id;
  const bk=await t.call('sales@x.com','POST','/packages-pro/bookings',{allotment_id:aid,name:'Aisha',phone:'+971501112222',adults:2,children:1,rooms:1,wa_consent:true});
  assert.equal(bk.status,200,JSON.stringify(bk.body));
  assert.equal(bk.body.booking.pax,3); assert.equal(bk.body.booking.cost,undefined);
  // 7 · ops tasks with 8 · the visa pack, 10 · instalments, 11 · trip messages count.
  const keys=bk.body.tasks.map(x=>x.key);
  for(const k of ['passports','rooming','visa','instalments','trip_messages','ticket']) assert.ok(keys.includes(k),k);
  assert.equal(bk.body.visa.country,'Malaysia');
  assert.equal(bk.body.instalments.reduce((s,r)=>s+r.amount,0),bk.body.booking.total);
  assert.ok(t.sent.some(m=>/Booking confirmed/.test(m.text?.body||'')));
  assert.ok(t.capi.some(x=>x.extra.eventName==='Purchase'&&x.extra.value===bk.body.booking.total));
  const full=await t.call('sales@x.com','POST','/packages-pro/bookings',{allotment_id:aid,name:'Omar',adults:2,rooms:1});
  assert.equal(full.status,409); assert.equal(full.body.full,true);

  // 9 · P&L (manager only), payments flow into instalments and collected.
  assert.equal((await t.call('sales@x.com','GET','/packages-pro/pnl')).status,403);
  const pay=await t.call('sales@x.com','POST','/packages-pro/bookings/pay',{id:bk.body.booking.id,amount:bk.body.instalments[0].amount});
  assert.equal(pay.status,200);
  const pnl=await t.call('boss@x.com','GET','/packages-pro/pnl');
  assert.equal(pnl.body.totals.collected,bk.body.instalments[0].amount);
  assert.ok(pnl.body.totals.profit>0);
  const due=await t.call('boss@x.com','GET','/packages-pro/instalments?booking_id='+bk.body.booking.id);
  assert.equal(due.body.instalments[0].state,'paid');

  // 12 · broadcast to the group (consent only).
  const bc=await t.call('boss@x.com','POST','/packages-pro/broadcast',{allotment_id:aid,text:'Bus at 6am'});
  assert.deepEqual([bc.body.sent,bc.body.skipped],[1,0]);
  // 11 · the day-by-day schedule comes from the matching itinerary.
  const trip=await t.call('boss@x.com','GET','/packages-pro/trip?allotment_id='+aid);
  assert.equal(trip.body.schedule.length,2); assert.equal(trip.body.schedule[0].date,'2027-01-10');

  // 5 · interest → leads; 15 · analytics.
  await t.call('sales@x.com','POST','/packages-pro/events',{package_id:'12',phone:'+971509998888',kind:'enquire'});
  await t.call('sales@x.com','POST','/packages-pro/events',{package_id:'12',phone:'+971509998888',kind:'pdf'});
  await t.call('sales@x.com','POST','/packages-pro/events',{package_id:'12',phone:'+971509998888',kind:'details'});
  const leads=await t.call('sales@x.com','GET','/packages-pro/leads');
  assert.equal(leads.body.leads.find(l=>l.phone==='971509998888').stage,'hot');
  const an=await t.call('boss@x.com','GET','/packages-pro/analytics');
  assert.ok(an.body.funnel.find(r=>r.package_id==='11').booked===1);

  // 16 · sub-agent commission lands on the booking and in P&L.
  await t.call('boss@x.com','POST','/packages-pro/subagents',{name:'Ravi Tours',code:'RAVI',commission_pct:5});
  const al2=await t.call('boss@x.com','POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:'2027-03-01',seats_total:10});
  const sb=await t.call('boss@x.com','POST','/packages-pro/bookings',{allotment_id:al2.body.allotment.id,name:'Sam',adults:1,subagent_code:'ravi'});
  assert.equal(sb.body.booking.commission,tppPrice(PKGS[1],null,{adults:1}).total*0.05);

  // Switching a feature off closes its routes and its dependants.
  const less=await t.call('boss@x.com','PUT','/packages-pro/settings',{features:{allotment:false}});
  assert.equal(less.body.features.booking_ops,false);
  assert.equal((await t.call('boss@x.com','GET','/packages-pro/allotments')).status,403);
  assert.equal((await t.call('boss@x.com','GET','/packages-pro/tasks')).status,403);
  // Deactivating hides it; the data stays.
  await t.call('boss@x.com','PUT','/packages-pro/settings',{features:{allotment:true}});
  await t.call('boss@x.com','PUT','/packages-pro/settings',{enabled:false});
  assert.equal((await t.call('boss@x.com','GET','/packages-pro/overview')).status,403);
  await t.call('boss@x.com','PUT','/packages-pro/settings',{enabled:true});
  assert.equal((await t.call('boss@x.com','GET','/packages-pro/bookings')).body.bookings.length,2);
});

test('daily run: trip day messages, release alerts, reviews captured from chat, repeat offers', async()=>{
  const t=env();
  await t.call('boss@x.com','PUT','/packages-pro/settings',{enabled:true});
  const today=new Date().toISOString().slice(0,10), add=(n)=>{ const d=new Date(today+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
  // A trip that started yesterday (day 2 today) and one whose release date is close.
  const run=await t.call('boss@x.com','POST','/packages-pro/allotments',{package_id:'11',package_name:'Malaysia Delight',depart_date:add(-1),return_date:add(3),seats_total:10});
  const b=await t.call('boss@x.com','POST','/packages-pro/bookings',{allotment_id:run.body.allotment.id,name:'Aisha',phone:'+971501112222',adults:1,wa_consent:true,instalments:false});
  assert.equal(b.status,200,JSON.stringify(b.body));
  await t.call('boss@x.com','POST','/packages-pro/allotments',{package_id:'12',package_name:'Bali Escape',depart_date:add(20),release_date:add(3),seats_total:10});
  await tppRecordEvent(t.env,t.client,7,{package_id:'12',phone:'+971509998888',kind:'enquire'});
  await tppRecordEvent(t.env,t.client,7,{package_id:'12',phone:'+971509998888',kind:'pdf'});
  const out=await tppRunDaily(t.env,t.client,7,t.deps);
  assert.equal(out.trip_messages,1); assert.equal(out.release_alerts,1);
  assert.ok(t.sent.some(m=>/Cable car/.test(m.text?.body||'')));
  assert.ok(t.sent.some(m=>/Only \*10 seats\*/.test(m.text?.body||'')));
  const again=await tppRunDaily(t.env,t.client,7,t.deps);
  assert.equal(again.trip_messages+again.release_alerts,0,'never sent twice');
  // Bot: seats left for the package's next departure.
  const avail=await tppPackageAvailability(t.env,t.client,7,'12');
  assert.equal(avail.seats_left,10);
  // A review request goes out after the trip; the customer's "5 …" reply becomes the rating.
  await t.env.DB.prepare(`UPDATE tpp_bookings SET return_date=?, status='completed'`).bind(add(-3)).run();
  const rv=await tppRunDaily(t.env,t.client,7,t.deps);
  assert.equal(rv.review_requests,1);
  const cap=await tppMaybeCaptureReview(t.env,t.client,7,'971501112222','5 amazing trip');
  assert.equal(cap.rating,5);
  const ov=await t.call('boss@x.com','GET','/packages-pro/overview');
  assert.equal(ov.body.packages.find(p=>p.package_id==='11').rating.avg,5);
  // Bot builder.
  const built=await tppBotBuild(t.env,t.client,7,'4 nights bali 2 adults',PKGS);
  assert.equal(built.options[0].pkg.Id,12);
  assert.equal(await tppBotBuild({...t.env},{...t.client,pkg_pro_enabled:'No'},7,'4 nights bali 2 adults',PKGS),null);
});
