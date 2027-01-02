// WhatsApp menu → guided flight search on the live API → flight details → Proceed → booking form →
// booking-site link, end to end on an in-memory D1 with POOMAS, Meta and Chatwoot stubbed.
import { mock, test } from 'node:test';
import { FLYINDO_DEFAULT_DESTINATIONS as FLY_DEFAULTS } from './flyindo-flow.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineHandleTravelMenu, engineHandleLiveTicketingChat, engineHandleLiveTicketCheckoutChat, ltChatFlightIntent, ltChatFlightAsk, ltTravelFlowOn } from './worker.js';
import { ltMenuDateRows } from './live-travel-wa-menu.js';

// The tests use fixed travel dates (Dec 2026 – Feb 2027), so "today" is fixed too: a date without a
// year, like "27 Dec", would otherwise roll to the next year once it has passed.
mock.timers.enable({apis:['Date'],now:new Date('2026-11-01T08:00:00Z')});

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database {
  constructor(){this.db=new DatabaseSync(':memory:');for(const f of ['0069_live_travel_agency','0070_live_travel_client_credentials','0074_live_travel_credentials_reapply','0080_live_travel_poomas'])this.db.exec(readFileSync(new URL(`./migrations/${f}.sql`,import.meta.url),'utf8'));}
  prepare(sql){return new D1Statement(this.db,sql);}
  async batch(statements){return Promise.all(statements.map(statement=>statement.run()));}
}
async function token(secret,cid=7,email='agent@example.com'){
  const body=btoa(JSON.stringify({cid:String(cid),email,exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function call(env,session,path,method='GET',body){
  const r=await worker.fetch(new Request(`https://worker.test${path}`,{method,headers:{Authorization:`Bearer ${session}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),env,{});
  return {status:r.status,data:await r.json()};
}

test('WhatsApp menu: settings API, menu taps and the full flight booking flow',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc'},session=await token(env.SESSION_SIGNING_KEY);
  DB.db.exec(`CREATE TABLE attest_services (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, service_type TEXT, country TEXT, fee REAL, currency TEXT, turnaround_time TEXT, required_docs TEXT, status TEXT)`);
  // Travel Portal: this agency lists one package and one visa; its Umrah table is empty.
  const portal={tpk:[{Id:1,client_id:'7',name:'Baku 4N/5D',destination:'Baku',nights:4,currency:'AED',sell_price:1999,inclusions:'["Flights","Hotel"]'}],
    tvi:[{Id:5,client_id:'7',visa_country:'UAE',visa_type:'Visit Visa',duration:'30 days',adult_price:350,currency:'AED',processing_time:'3 days',required_documents:'Passport\nPhoto',status:'active'}],tum:[]};
  const realFetch=globalThis.fetch,meta=[],chatwoot=[],poomas=[];
  const day=ltMenuDateRows()[2];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search'){
      poomas.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({fares:[
        {id:'FARE-1',isBookable:true,supplier:'DUFFEL',displayPrice:650,totalFare:650,currency:'AED',airline:'AI',airlineName:'Air India',flightNumber:'AI 6509',origin:'SHJ',destination:'CCJ',departureTime:`${day.value}T20:00:00`,arrivalTime:`${day.value}T23:59:00`,duration:240,stops:0,baggage:{cabin:'7kg',checked:'30kg'},seatsLeft:4},
        {id:'FARE-2',isBookable:true,supplier:'DUFFEL',displayPrice:720,totalFare:720,currency:'AED',airline:'G9',airlineName:'Air Arabia',flightNumber:'G9 452',origin:'SHJ',destination:'CCJ',departureTime:`${day.value}T09:00:00`,arrivalTime:`${day.value}T14:30:00`,duration:240,stops:0},
      ]}));
    }
    if(u.startsWith('https://nc.test/api/v2/tables/')){const t=u.split('/tables/')[1].split('/')[0];return portal[t]?new Response(JSON.stringify({list:portal[t]})):new Response('{}',{status:404});}
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){
      const fd=opts.body;chatwoot.push({content:fd.get?.('content'),items:fd.get?.('content_attributes')?JSON.parse(fd.get('content_attributes')).items:null});
      return new Response('{"id":1}');
    }
    return new Response('{}',{status:404});
  };
  try{
    // ── Settings API ──
    let r=await call(env,session,'/live-travel/whatsapp-menu');
    assert.equal(r.status,200);
    assert.equal(r.data.menu.enabled,false,'off until the agency turns it on');
    assert.ok(r.data.categories.includes('Visa'));
    assert.ok('packages' in r.data.portal_counts);
    const tooMany={...r.data.menu,enabled:true,items:Array.from({length:11},(_,i)=>({title:`Opt ${i}`}))};
    assert.equal((await call(env,session,'/live-travel/whatsapp-menu','PUT',{menu:tooMany})).status,400);
    r=await call(env,session,'/live-travel/whatsapp-menu','PUT',{menu:{...r.data.menu,enabled:true,popular_routes:[['SHJ','CCJ']]}});
    assert.equal(r.status,200,JSON.stringify(r.data));
    assert.equal(r.data.menu.enabled,true);
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);

    const c={Id:7,travel_flow_enabled:'Yes',ta_table_ids:JSON.stringify({packages:'tpk',visas:'tvi',umrah_groups:'tum'}),industry:'travel',client_name:'Al Noor Travels',language:'en',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const phone='+971500000001',state={convId:'55',stage:'new',name:'Hussain Aparambil',leadId:'91'};

    // Other agencies / ordinary messages are untouched.
    assert.equal(await engineHandleTravelMenu(env,{...c,Id:8},8,state,phone,'','hi','text',true),null);
    assert.equal(await engineHandleTravelMenu(env,c,7,state,phone,'','what is the baggage on air india?','text',false),null);

    // ── "hi" → the menu as a WhatsApp list ──
    let turn=await engineHandleTravelMenu(env,c,7,state,phone,'','hi','text',true);
    assert.match(turn.turn.text,/Hi Hussain, welcome to \*Al Noor Travels\*/);
    const offered=await turn.turn.deliver();
    const list=meta.pop();
    assert.equal(list.interactive.type,'list');
    assert.equal(list.interactive.action.button,'Menu');
    // Only Live Flights (API connected) and the Travel Portal sections with listings are offered.
    assert.deepEqual(list.interactive.action.sections.map(s=>[s.title,s.rows.map(r=>r.title)]),[
      ['Book',['✈️ Live Flights','🏝️ Holiday Packages']],['Documents',['🛂 Visa Services']],['My Trip',['🎫 My Bookings']],['Help',['👤 Talk to an Agent']]]);
    assert.ok(offered.some(o=>o.title==='🛂 Visa Services'&&o.value==='TMENU:visas'),'options are kept for the tap resolution');

    // ── Visa Services: the visas listed in the Travel Portal ──
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','TMENU:visas','text',false);
    assert.equal(turn.turn.serviceCategory,'Visa');
    assert.equal(turn.turn.historyUserText,'🛂 Visa Services');
    assert.match(turn.turn.text,/We have 1 visa available/);
    assert.deepEqual(await turn.turn.deliver(),[{title:'UAE Visit Visa',value:'TPORTAL:visas:5'}]);
    const visaList=meta.pop();
    assert.equal(visaList.interactive.action.button,'View list');
    assert.deepEqual(visaList.interactive.action.sections[0].rows,[{id:'TPORTAL:visas:5',title:'UAE Visit Visa',description:'30 days · AED 350 · 3 days'}]);
    // Tap → the visa's details
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','TPORTAL:visas:5','text',false);
    assert.match(turn.turn.text,/🛂 \*UAE Visit Visa visa\*|🛂 \*UAE Visit Visa\*/);
    assert.match(turn.turn.text,/Documents needed\*\n• Passport\n• Photo/);
    assert.deepEqual(turn.turn.buttons.map(b=>b.value),['TENQUIRE:visas:5','menu','talk to agent']);
    // Enquire → a hot booking enquiry, filed under Visa
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','TENQUIRE:visas:5','text',false);
    assert.equal(turn.turn.intent,'BOOKING');
    assert.equal(turn.turn.serviceCategory,'Visa');
    assert.match(turn.turn.text,/UAE Visit Visa[\s\S]*travel date/);
    // A listing taken down since the list was sent
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','TPORTAL:visas:99','text',false);
    assert.match(turn.turn.text,/no longer available/);
    // Packages list
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','🏝️ Holiday Packages','text',false);
    assert.deepEqual(await turn.turn.deliver(),[{title:'Baku 4N/5D',value:'TPORTAL:packages:1'}]);
    assert.match(meta.pop().interactive.action.sections[0].rows[0].description,/Baku · 4N · from AED 1,999/);
    // Both International and Domestic packages listed → the customer is asked which kind first.
    portal.tpk.push({Id:2,client_id:'7',name:'DOMESTIC TOUR',destination:'Munnar',nights:2,currency:'AED',sell_price:500},{Id:3,client_id:'7',name:'Bali Escape',region:'international',destination:'Bali',nights:5,currency:'AED',sell_price:2500});
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','🏝️ Holiday Packages','text',false);
    assert.match(turn.turn.text,/Which kind of trip are you planning\?\n\n🌍 \*International\* — 1 package\n🏠 \*Domestic\* — 1 package/);
    assert.deepEqual((await turn.turn.deliver()).map(o=>o.value),['TPKGREG:international','TPKGREG:domestic','TPKGREG:all']);
    portal.tpk.splice(1);
    // Umrah has nothing listed → not offered; typed anyway → no fake list
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','TMENU:umrah','text',false);
    assert.match(turn.turn.text,/no umrah groups listed right now/i);
    // ── Talk to an Agent → the normal handover ──
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','👤 Talk to an Agent','text',false);
    assert.equal(turn.introAction.intent,'WANTS_HUMAN');
    // ── My Bookings with none on file ──
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','TMENU:bookings','text',false);
    assert.match(turn.turn.text,/couldn't find a booking/);

    // ── Flights: route picker (agency pinned route offered) ──
    turn=await engineHandleTravelMenu(env,c,7,state,phone,'','✈️ Live Flights','text',false);
    assert.equal(turn.turn.serviceCategory,'Air Ticket');
    assert.match(turn.turn.text,/Where are you flying from and to/);
    const routes=await turn.turn.deliver();
    assert.deepEqual(routes,[{title:'SHJ → CCJ',value:'SHJ to CCJ'}]);
    assert.deepEqual(chatwoot.pop().items.map(i=>i.title),['SHJ → CCJ'],'one route → a reply button through Chatwoot');

    // Route → date picker
    let step=await engineHandleLiveTicketingChat(env,c,7,'SHJ to CCJ',[],phone);
    assert.match(step.reply,/^(?:Got it|Great|Perfect|Noted) .*\*Sharjah → Calicut\*\n\n📅 When would you like to fly\?/);
    assert.equal(step.buttons.length,9);
    assert.equal(step.picker.button,'Choose date');
    // The tapped date comes back as its title → one way or round trip
    step=await engineHandleLiveTicketingChat(env,c,7,day.title,[],phone);
    // The opener (Got it 👍 / Great 👍 / Perfect 👍 / Noted ✅) follows the tapped date's text, so it changes with today's date.
    assert.match(step.reply,/^(?:Got it 👍|Great 👍|Perfect 👍|Noted ✅) \w{3}, \d{1,2} \w{3}\n\n🔁 One way, or a round trip\?/);
    assert.deepEqual(step.buttons.map(b=>b.title),['➡️ One way','🔁 Round trip']);
    // One way → passengers
    step=await engineHandleLiveTicketingChat(env,c,7,'one way',[],phone);
    assert.match(step.reply,/How many passengers/);
    assert.deepEqual(step.buttons.map(b=>b.title),['1 Adult','2 Adults','3 Adults']);
    assert.equal(poomas.length,0,'no search until the passengers are known');
    // Passengers → live search on the connected API
    step=await engineHandleLiveTicketingChat(env,c,7,'2 Adults',[],phone);
    assert.equal(poomas.length,1);
    assert.match(step.reply,/Option 1: Air India AI 6509/);
    assert.deepEqual(step.buttons.map(b=>b.title),['Book Option 1','Book Option 2']);

    // ── Pick → full flight details, no booking link yet ──
    let co=await engineHandleLiveTicketCheckoutChat(env,c,7,'55',phone,'Book Option 1','text','','91');
    assert.equal(co.step,'confirm');
    let msg=chatwoot.pop();
    assert.match(msg.content,/Flight details/);
    assert.match(msg.content,/Depart: SHJ/);
    assert.match(msg.content,/Total: AED 650/);
    assert.deepEqual(msg.items.map(i=>i.title),['✅ Proceed to Book','🔁 Other Flights','🆕 New Search']);
    assert.equal(meta.length,0,'the booking site is only offered after Proceed');

    // ── Proceed → booking form ──
    co=await engineHandleLiveTicketCheckoutChat(env,c,7,'55',phone,'✅ Proceed to Book','text','','91');
    msg=chatwoot.pop();
    assert.match(msg.content,/Booking form/);
    assert.match(msg.content,/other 1 passenger/);
    // A question mid-form goes back to the normal reply path
    assert.equal(await engineHandleLiveTicketCheckoutChat(env,c,7,'55',phone,'is baggage included?','text','','91'),null);
    // Name first, then email
    await engineHandleLiveTicketCheckoutChat(env,c,7,'55',phone,'Hussain Aparambil','text','','91');
    assert.match(chatwoot.pop().content,/email address/);
    co=await engineHandleLiveTicketCheckoutChat(env,c,7,'55',phone,'hussain@example.com','text','','91');
    assert.equal(co.step,'checkout_ready');

    // ── Booking site button, prefilled ──
    const cta=meta.pop();
    assert.equal(cta.interactive.type,'cta_url');
    assert.equal(cta.interactive.action.parameters.display_text,'Complete Booking');
    assert.match(cta.interactive.body.text,/Thanks Hussain/);
    const url=new URL(cta.interactive.action.parameters.url);
    assert.equal(url.searchParams.get('fareId'),'FARE-1');
    assert.equal(url.searchParams.get('first_name'),'Hussain');
    assert.equal(url.searchParams.get('email'),'hussain@example.com');
    assert.equal(url.searchParams.get('adults'),'2');
    // The completed form lands in Live Agency → Quotes for the team
    const quote=DB.db.prepare(`SELECT * FROM live_travel_quotes WHERE client_id=7`).get();
    assert.equal(quote.customer_name,'Hussain Aparambil');
    assert.equal(quote.customer_email,'hussain@example.com');
    assert.equal(quote.total_amount,650);
    assert.match(quote.notes,/WhatsApp booking form · Air India AI 6509 · SHJ → CCJ/);
    // "checkout" later resends the same link
    await engineHandleLiveTicketCheckoutChat(env,c,7,'55',phone,'checkout','text','','91');
    assert.equal(new URL(meta.pop().interactive.action.parameters.url).searchParams.get('email'),'hussain@example.com');

    // ── A visa tap after a half-finished flight search does not continue the flight draft ──
    await engineHandleTravelMenu(env,c,7,state,phone,'','TMENU:flights','text',false);
    await engineHandleTravelMenu(env,c,7,state,phone,'','TMENU:visas','text',false);
    assert.equal(DB.db.prepare(`SELECT COUNT(*) n FROM live_travel_chat_search_state WHERE client_id=7`).get().n,0);

    // ── An agency without the live API: no Live Flights row ──
    const s9=await token(env.SESSION_SIGNING_KEY,9);
    r=await call(env,s9,'/live-travel/whatsapp-menu');
    assert.equal((await call(env,s9,'/live-travel/whatsapp-menu','PUT',{menu:{...r.data.menu,enabled:true}})).status,200);
    turn=await engineHandleTravelMenu(env,{...c,Id:9},9,state,phone,'','hi','text',true);
    await turn.turn.deliver();
    assert.ok(!meta.pop().interactive.action.sections.flatMap(s=>s.rows).some(r=>r.title.includes('Live Flights')));
  }finally{globalThis.fetch=realFetch;}
});

test('with Travel Flow on, asking for flights in any common way opens the live search',()=>{
  for(const t of ['flights?','Flight','live flights','air ticket','flight details','flight prices pls','show me flights','any flights','need flight booking','cheapest flights','Dubai to Kochi on 20 Nov'])
    assert.ok(ltChatFlightAsk(t),t);
  for(const t of ['my flight details','flight status','what is the visa price','hi'])
    assert.ok(!ltChatFlightAsk(t),t);
  // The everyday detector other agencies use is unchanged.
  assert.equal(ltChatFlightIntent('flights?'),false);
  assert.equal(ltChatFlightIntent('live flights'),false);
});

test('Travel Flow is optional and off by default',()=>{
  assert.equal(ltTravelFlowOn({industry:'travel'}),false);
  assert.equal(ltTravelFlowOn({industry:'travel',travel_flow_enabled:'No'}),false);
  assert.equal(ltTravelFlowOn({industry:'travel',travel_flow_enabled:'Yes'}),true);
  assert.equal(ltTravelFlowOn({industry:'ecommerce',travel_flow_enabled:'Yes'}),false,'only travel agencies');
});

test('agencies without Travel Flow keep the original bot: no menu, no buttons, booking link on pick',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,meta=[],chatwoot=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search')return new Response(JSON.stringify({fares:[{id:'FARE-1',isBookable:true,supplier:'DUFFEL',displayPrice:650,totalFare:650,currency:'AED',airline:'AI',airlineName:'Air India',flightNumber:'AI 6509',origin:'SHJ',destination:'CCJ',departureTime:'2026-12-01T20:00:00',arrivalTime:'2026-12-01T23:59:00',duration:240,stops:0}]}));
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){chatwoot.push({content:opts.body.get?.('content'),items:opts.body.get?.('content_attributes')?JSON.parse(opts.body.get('content_attributes')).items:null});return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    // Even with a saved menu, nothing changes until Travel Flow is switched on.
    let r=await call(env,session,'/live-travel/whatsapp-menu');
    assert.equal(r.data.travel_flow,false);
    assert.equal((await call(env,session,'/live-travel/whatsapp-menu','PUT',{menu:{...r.data.menu,enabled:true}})).status,200);
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',language:'en',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const phone='+971500000002',state={convId:'56',stage:'new',name:'Asha'};
    assert.equal(await engineHandleTravelMenu(env,c,7,state,phone,'','hi','text',true),null);
    assert.equal(await engineHandleTravelMenu(env,c,7,state,phone,'','TMENU:flights','text',false),null);
    // "flights?" is not picked up by the live search for these agencies (unchanged behaviour)
    assert.equal(await engineHandleLiveTicketingChat(env,c,7,'flights?',[],phone),null);
    // Missing details: the original text-only reply, no pickers
    let step=await engineHandleLiveTicketingChat(env,c,7,'flight from SHJ to CCJ',[],phone);
    assert.match(step.reply,/I saved the details received so far/);
    assert.equal(step.buttons,undefined);
    // Full request: live fares as before
    step=await engineHandleLiveTicketingChat(env,c,7,'SHJ to CCJ on 2026-12-01, 1 adult',[],phone);
    assert.deepEqual(step.buttons.map(b=>b.title),['Book Option 1']);
    // Pick: the original selected-flight message and the POOMAS "Book Now" link straight away
    const co=await engineHandleLiveTicketCheckoutChat(env,c,7,'56',phone,'Book Option 1','text','');
    assert.equal(co.step,'checkout_ready');
    const msg=chatwoot.pop();
    assert.match(msg.content,/^Selected flight:/);
    assert.deepEqual(msg.items.map(i=>i.title),['Book Now','New Search','Continue Previous']);
    const cta=meta.pop();
    assert.equal(cta.interactive.action.parameters.display_text,'Book Now');
    assert.equal(cta.interactive.action.parameters.url,'https://flypoomas.com/book?fareId=FARE-1&supplier=DUFFEL&source=leadvyne&client=7');
  }finally{globalThis.fetch=realFetch;}
});

test('Travel Flow: a new flight request starts the buttons instead of re-running an old route',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,searches=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search'){searches.push(JSON.parse(opts.body));return new Response(JSON.stringify({fares:[{id:'F1',isBookable:true,supplier:'DUFFEL',displayPrice:650,totalFare:650,currency:'AED',airline:'AI',airlineName:'Air India',flightNumber:'AI 6509',origin:'CCJ',destination:'AUH',departureTime:'2026-11-17T20:00:00',arrivalTime:'2026-11-17T22:30:00',duration:240,stops:0}]}));}
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',travel_flow_enabled:'Yes',language:'en'};
    const phone='+971500000003';
    // The chat from the screenshot: an earlier DXB → CCJ request, then "looking for flight ticket".
    const history=[{role:'user',content:'DXB to CCJ 01 Nov'},{role:'assistant',content:'✈️ I found 3 flights from DXB to CCJ'},{role:'user',content:'Hi'}];
    let step=await engineHandleLiveTicketingChat(env,c,7,'looking for flight ticket',history,phone);
    assert.equal(searches.length,0,'no search on an old route');
    assert.match(step.reply,/Where are you flying from and to/);
    assert.equal(step.picker.button,'Choose route');
    // Air India style answer in one message: route, date and "Adult 1" → straight to live fares.
    step=await engineHandleLiveTicketingChat(env,c,7,'CCJ to AUH\n17-11-2026\nAdult 1',history,phone);
    assert.equal(searches.length,1);
    assert.equal(searches[0].adults??searches[0].passengers?.adults??1,1);
    assert.match(step.reply,/Option 1: Air India AI 6509/);
    // Without a passenger count the steps ask for it before searching.
    step=await engineHandleLiveTicketingChat(env,c,7,'flight ticket SHJ to CCJ 2026-11-20',history,'+971500000004');
    assert.match(step.reply,/One way, or a round trip\?/);
    step=await engineHandleLiveTicketingChat(env,c,7,'one way',history,'+971500000004');
    assert.match(step.reply,/How many passengers/);
    assert.equal(searches.length,1);
  }finally{globalThis.fetch=realFetch;}
});

test('the Travel Flow switch saves even when NocoDB cannot take the new column yet',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch;
  // NocoDB rejects every write, like a just-created column still missing from its schema cache.
  globalThis.fetch=async()=>new Response('{"msg":"Field travel_flow_enabled not found"}',{status:400});
  try{
    let r=await call(env,session,'/live-travel/travel-flow');
    assert.deepEqual(r.data,{enabled:false});
    r=await call(env,session,'/live-travel/travel-flow','PUT',{enabled:true});
    assert.equal(r.status,200,JSON.stringify(r.data));
    assert.deepEqual((await call(env,session,'/live-travel/travel-flow')).data,{enabled:true});
    // The WhatsApp Menu page sees the same switch, and saving the menu keeps it.
    r=await call(env,session,'/live-travel/whatsapp-menu');
    assert.equal(r.data.travel_flow,true);
    assert.equal((await call(env,session,'/live-travel/whatsapp-menu','PUT',{menu:r.data.menu})).status,200);
    assert.equal((await call(env,session,'/live-travel/whatsapp-menu')).data.travel_flow,true);
    r=await call(env,session,'/live-travel/travel-flow','PUT',{enabled:false});
    assert.deepEqual((await call(env,session,'/live-travel/travel-flow')).data,{enabled:false});
    assert.equal((await call(env,session,'/live-travel/travel-flow','PUT',{enabled:'yes'})).status,400);
  }finally{globalThis.fetch=realFetch;}
});

test('Travel Settings save to D1, keep unsent fields and reject out-of-range values',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response('{"msg":"Field lt_fare_options not found"}',{status:400});
  try{
    let r=await call(env,session,'/live-travel/travel-settings');
    assert.deepEqual(r.data,{itin_share_pdf:false,itin_auto_images:true,lt_show_fares:true,lt_fare_options:3,lt_fare_style:'classic',lt_online_booking:true,lt_pay_qr_1_url:'',lt_pay_qr_1_label:'',lt_pay_qr_2_url:'',lt_pay_qr_2_label:'',lt_chat_style:'',lt_flyindo_destinations:FLY_DEFAULTS,lt_flyindo_agency_name:'',lt_flyindo_child_ages:true,lt_flyindo_ai:true,lt_mtn_builtin_kb:true,lt_mtn_itineraries:[],lt_mtn_kmc:{rules:'',packages:null,upgrades:null,handover:{}},lt_b2b:{},lt_flyindo_greeting_text:'',lt_airindia_portal_url:'',lt_airindia_bot_name:'',lt_airindia_handover_text:'',lt_airindia_followups:true,lt_airindia_visa_offer:true,lt_airindia_price_alerts:true,lt_airindia_cross_sell:true,lt_airindia_hot_alerts:true,lt_airindia_office_hours:true,lt_airindia_repeat:true,lt_airindia_match_language:true,lt_airindia_trip_messages:true,lt_airindia_staff_quiet:true,lt_airindia_partners:true,lt_airindia_see_more:true,lt_airindia_flight_check:true,lt_airindia_learn:true,lt_airindia_smart_options:true,lt_airindia_pax_form:'manual',lt_airindia_office_start:9,lt_airindia_office_end:21,lt_airindia_template:'',lt_airindia_template_lang:'en',lt_airindia_staff_quiet_hours:2,lt_contextual_answers:true,lt_flows_enabled:true,lt_direct_list:false,lt_date_picker:false,lt_passport_details:false,lt_direct_only:false,lt_min_markup_pax:0,lt_min_markup_currency:'',lt_airline_variety:true,lt_one_fare_per_flight:true});
    r=await call(env,session,'/live-travel/travel-settings','PUT',{itin_share_pdf:true,lt_fare_options:5});
    assert.equal(r.status,200,JSON.stringify(r.data));
    r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_show_fares:false});
    assert.deepEqual(r.data,{itin_share_pdf:true,itin_auto_images:true,lt_show_fares:false,lt_fare_options:5,lt_fare_style:'classic',lt_online_booking:true,lt_pay_qr_1_url:'',lt_pay_qr_1_label:'',lt_pay_qr_2_url:'',lt_pay_qr_2_label:'',lt_chat_style:'',lt_flyindo_destinations:FLY_DEFAULTS,lt_flyindo_agency_name:'',lt_flyindo_child_ages:true,lt_flyindo_ai:true,lt_mtn_builtin_kb:true,lt_mtn_itineraries:[],lt_mtn_kmc:{rules:'',packages:null,upgrades:null,handover:{}},lt_b2b:{},lt_flyindo_greeting_text:'',lt_airindia_portal_url:'',lt_airindia_bot_name:'',lt_airindia_handover_text:'',lt_airindia_followups:true,lt_airindia_visa_offer:true,lt_airindia_price_alerts:true,lt_airindia_cross_sell:true,lt_airindia_hot_alerts:true,lt_airindia_office_hours:true,lt_airindia_repeat:true,lt_airindia_match_language:true,lt_airindia_trip_messages:true,lt_airindia_staff_quiet:true,lt_airindia_partners:true,lt_airindia_see_more:true,lt_airindia_flight_check:true,lt_airindia_learn:true,lt_airindia_smart_options:true,lt_airindia_pax_form:'manual',lt_airindia_office_start:9,lt_airindia_office_end:21,lt_airindia_template:'',lt_airindia_template_lang:'en',lt_airindia_staff_quiet_hours:2,lt_contextual_answers:true,lt_flows_enabled:true,lt_direct_list:false,lt_date_picker:false,lt_passport_details:false,lt_direct_only:false,lt_min_markup_pax:0,lt_min_markup_currency:'',lt_airline_variety:true,lt_one_fare_per_flight:true});
    r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_fare_style:'highlighted'});
    assert.deepEqual(r.data,{itin_share_pdf:true,itin_auto_images:true,lt_show_fares:false,lt_fare_options:5,lt_fare_style:'highlighted',lt_online_booking:true,lt_pay_qr_1_url:'',lt_pay_qr_1_label:'',lt_pay_qr_2_url:'',lt_pay_qr_2_label:'',lt_chat_style:'',lt_flyindo_destinations:FLY_DEFAULTS,lt_flyindo_agency_name:'',lt_flyindo_child_ages:true,lt_flyindo_ai:true,lt_mtn_builtin_kb:true,lt_mtn_itineraries:[],lt_mtn_kmc:{rules:'',packages:null,upgrades:null,handover:{}},lt_b2b:{},lt_flyindo_greeting_text:'',lt_airindia_portal_url:'',lt_airindia_bot_name:'',lt_airindia_handover_text:'',lt_airindia_followups:true,lt_airindia_visa_offer:true,lt_airindia_price_alerts:true,lt_airindia_cross_sell:true,lt_airindia_hot_alerts:true,lt_airindia_office_hours:true,lt_airindia_repeat:true,lt_airindia_match_language:true,lt_airindia_trip_messages:true,lt_airindia_staff_quiet:true,lt_airindia_partners:true,lt_airindia_see_more:true,lt_airindia_flight_check:true,lt_airindia_learn:true,lt_airindia_smart_options:true,lt_airindia_pax_form:'manual',lt_airindia_office_start:9,lt_airindia_office_end:21,lt_airindia_template:'',lt_airindia_template_lang:'en',lt_airindia_staff_quiet_hours:2,lt_contextual_answers:true,lt_flows_enabled:true,lt_direct_list:false,lt_date_picker:false,lt_passport_details:false,lt_direct_only:false,lt_min_markup_pax:0,lt_min_markup_currency:'',lt_airline_variety:true,lt_one_fare_per_flight:true},'only the style changes');
    assert.deepEqual((await call(env,session,'/live-travel/travel-settings')).data,r.data);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_fare_options:6})).status,400);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_fare_options:0})).status,400);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_show_fares:'no'})).status,400);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_fare_style:'fancy'})).status,400);
  }finally{globalThis.fetch=realFetch;}
});

test('Mountaineers: the KMC style is edited from the CRM — defaults to start from, saved and checked',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response('{}',{status:400});
  try{
    let r=await call(env,session,'/live-travel/mountaineers-defaults');
    assert.equal(r.status,200);
    assert.match(r.data.rules,/KMC RULES/);
    assert.deepEqual(r.data.packages.map(p=>p.id),['kmc_kashmir','kmc_kad']);
    assert.deepEqual(r.data.packages[0].fares.kerala,{Double:26499,Triple:25499,Quad:25499});
    assert.equal(r.data.packages[0].advance,2000);
    assert.deepEqual(r.data.upgrades,{delhi:2600,full:3400});
    assert.match(r.data.handover.signoff,/Team \{team\}/);
    assert.equal((await call(env,'bad-session','/live-travel/mountaineers-defaults')).status,401);

    const kmc={rules:'KMC RULES (edited)',packages:[{...r.data.packages[0],fares:{kerala:{Double:27999,Triple:26999,Quad:26999}},advance:3000},
      {name:'Ladakh Bike Expedition',destination:'Ladakh',nights:8,sharing:'Double, Triple',fares:{kerala:{Double:45000,Triple:42000}},kb:'Ladakh facts'}],
      upgrades:{delhi:2800},handover:{signoff:'Team KMC 🏔️'}};
    r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_mtn_kmc:kmc});
    assert.equal(r.status,200,JSON.stringify(r.data));
    assert.equal(r.data.lt_mtn_kmc.rules,'KMC RULES (edited)');
    assert.deepEqual(r.data.lt_mtn_kmc.packages.map(p=>[p.id,p.name,p.sharing.join('/'),p.advance]),
      [['kmc_kashmir','Kashmir Group Tour 2027','Double/Triple/Quad',3000],['kmc_ladakh_bike_expedition','Ladakh Bike Expedition','Double/Triple',0]]);
    assert.deepEqual(r.data.lt_mtn_kmc.upgrades,{delhi:2800});
    assert.deepEqual(r.data.lt_mtn_kmc.handover,{signoff:'Team KMC 🏔️'});
    assert.deepEqual((await call(env,session,'/live-travel/travel-settings')).data.lt_mtn_kmc,r.data.lt_mtn_kmc,'kept');
    r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_show_fares:false});
    assert.equal(r.data.lt_mtn_kmc.rules,'KMC RULES (edited)','other saves keep it');
    for(const bad of [[],'x',{rules:5},{packages:{}},{packages:[{name:''}]},{packages:Array.from({length:9},(_,i)=>({name:`P${i}`}))},{handover:[]}])
      assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_mtn_kmc:bad})).status,400,JSON.stringify(bad));
    r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_mtn_kmc:{rules:'',packages:null,upgrades:null,handover:{}}});
    assert.deepEqual(r.data.lt_mtn_kmc,{rules:'',packages:null,upgrades:null,handover:{}},'reset to the built-in style');
  }finally{globalThis.fetch=realFetch;}
});

test('Only direct flights + minimum markup per passenger: connecting flights are hidden and every fare carries the markup',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY,12);
  const realFetch=globalThis.fetch;
  let fares=[];
  const fare=(id,no,price,stops)=>({id,isBookable:true,supplier:'DUFFEL',displayPrice:price,totalFare:price,currency:'AED',airline:no.slice(0,2),airlineName:no.slice(0,2)==='EK'?'Emirates':'Air India',flightNumber:no,origin:'DXB',destination:'COK',departureTime:'2027-02-01T10:00:00',arrivalTime:'2027-02-01T18:00:00',duration:stops?480:240,stops});
  globalThis.fetch=async(url)=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search')return new Response(JSON.stringify({fares}));
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_min_markup_pax:-1})).status,400);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_min_markup_pax:'50'})).status,400);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_min_markup_currency:'XYZ'})).status,400);
    const r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_direct_only:true,lt_min_markup_pax:50,lt_min_markup_currency:'AED'});
    assert.equal(r.status,200,JSON.stringify(r.data));
    assert.equal(r.data.lt_direct_only,true);
    assert.equal(r.data.lt_min_markup_pax,50);
    const c={Id:12,industry:'travel',language:'en',...r.data},phone='+971500000012';

    // A cheaper connecting flight is never shown; the direct one costs 600 + 50 × 2 passengers.
    fares=[fare('F-1','EK 530',600,0),fare('F-2','AI 934',400,1)];
    let step=await engineHandleLiveTicketingChat(env,c,12,'DXB to COK on 2027-02-01, 2 adults',[],phone);
    assert.match(step.reply,/Emirates EK 530/);
    assert.doesNotMatch(step.reply,/AI 934|Connecting/);
    assert.match(step.reply,/AED\s?700\b/);
    assert.deepEqual(step.buttons.map(b=>b.title),['Book Option 1']);

    // Only connecting flights that day: say so instead of showing them.
    fares=[fare('F-3','AI 934',400,1)];
    step=await engineHandleLiveTicketingChat(env,c,12,'DXB to COK on 2027-02-02, 1 adult',[],phone);
    assert.match(step.reply,/no direct flights from DXB to COK on 2027-02-02/);
    // No Book buttons; instead nearby dates and airports, each a full request that searches again.
    assert.ok(!step.buttons.some(b=>/^Book Option/.test(b.title)));
    assert.equal(step.picker.button,'Try other options');
    assert.ok(step.buttons.some(b=>b.value==='flight DXB to COK 2027-02-03 one way, 1 adult'));
    assert.ok(step.buttons.some(b=>b.value==='flight SHJ to COK 2027-02-02 one way, 1 adult'));
  }finally{globalThis.fetch=realFetch;}
});

test('Custom API connector: live fares in chat in its own currency, booking link from its checkout session',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret'},session=await token(env.SESSION_SIGNING_KEY,9);
  const realFetch=globalThis.fetch,meta=[],chatwoot=[],searches=[];
  let sessionUp=true;
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.tripcod.com/api/search'){
      searches.push({key:opts.headers['X-API-Key'],body:JSON.parse(opts.body)});
      return new Response(JSON.stringify({fares:[{id:'TC-1',isBookable:true,supplier:'DUFFEL',displayPrice:14250,currency:'INR',airline:'6E',airlineName:'IndiGo',flightNumber:'6E 1402',origin:'DXB',destination:'COK',departureTime:'2026-12-01T10:00:00',arrivalTime:'2026-12-01T15:30:00',duration:240,stops:0}]}));
    }
    if(u==='https://api.tripcod.com/api/checkout/session')return sessionUp?new Response(JSON.stringify({token:'t1',checkoutUrl:'https://tripcod.com/checkout/t1'})):new Response('{"error":"down"}',{status:503});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){chatwoot.push({content:opts.body.get?.('content')});return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    const c={Id:9,industry:'travel',language:'en',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const phone='+971500000009';
    // Not saved yet: the bot does not offer live fares.
    assert.equal((await engineHandleLiveTicketingChat(env,c,9,'DXB to COK on 2026-12-01, 1 adult flight',[],phone))?.reply,'Live flight search is not enabled for this travel agency yet. Please share your route and preferred dates, and our team will assist you.');
    const r=await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'custom',enabled:true,priority:50,credentials:{api_key:'pmsk_chat'},endpoints:{name:'TripCod',search:'https://api.tripcod.com/api/search',checkout:'https://tripcod.com',checkout_session:'https://api.tripcod.com/api/checkout/session',currency:'INR'}});
    assert.equal(r.status,200);

    const step=await engineHandleLiveTicketingChat(env,c,9,'DXB to COK on 2026-12-01, 1 adult flight',[],phone);
    assert.equal(searches.length,1);
    assert.equal(searches[0].key,'pmsk_chat');
    assert.equal(searches[0].body.currency,'INR');
    assert.match(step.reply,/IndiGo 6E 1402/);
    assert.match(step.reply,/INR\s?14,250/,'fare shown in the connector currency, unconverted');
    assert.deepEqual(step.buttons.map(b=>b.title),['Book Option 1']);

    let co=await engineHandleLiveTicketCheckoutChat(env,c,9,'56',phone,'Book Option 1','text','');
    assert.equal(co.step,'checkout_ready');
    assert.match(chatwoot.pop().content,/Continue securely on our booking site\./);
    assert.equal(meta.pop().interactive.action.parameters.url,'https://tripcod.com/checkout/t1');

    // Checkout session API down: the customer still gets the checkout link.
    sessionUp=false;
    co=await engineHandleLiveTicketCheckoutChat(env,c,9,'56',phone,'Book Option 1','text','');
    assert.equal(meta.pop().interactive.action.parameters.url,'https://tripcod.com/book?fareId=TC-1&supplier=DUFFEL&source=leadvyne&client=9');
  }finally{globalThis.fetch=realFetch;}
});

test('Online booking off: no booking link for any supplier, the details become a manual request for the team',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY,11);
  const realFetch=globalThis.fetch,meta=[],chatwoot=[],notes=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search')return new Response(JSON.stringify({fares:[{id:'FARE-1',isBookable:true,supplier:'DUFFEL',displayPrice:650,totalFare:650,currency:'AED',airline:'AI',airlineName:'Air India',flightNumber:'AI 6509',origin:'SHJ',destination:'CCJ',departureTime:'2026-12-01T20:00:00',arrivalTime:'2026-12-01T23:59:00',duration:240,stops:0}]}));
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){
      if(typeof opts.body==='string'){const b=JSON.parse(opts.body);if(b.private)notes.push(b.content);else chatwoot.push({content:b.content});}
      else chatwoot.push({content:opts.body.get?.('content'),items:opts.body.get?.('content_attributes')?JSON.parse(opts.body.get('content_attributes')).items:null});
      return new Response('{"id":1}');
    }
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    let r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_online_booking:false});
    assert.equal(r.status,200);
    assert.equal(r.data.lt_online_booking,false);
    // The webhook loads the saved settings onto the client record (ltTravelSettingsStored).
    const c={Id:11,industry:'travel',language:'en',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN',...r.data};
    const phone='+971500000011',ctaUrls=()=>meta.filter(m=>m.interactive?.type==='cta_url');

    // Travel Flow is off for this agency: previously a pick sent the booking link straight away.
    const step=await engineHandleLiveTicketingChat(env,c,11,'SHJ to CCJ on 2026-12-01, 2 adults',[],phone);
    assert.deepEqual(step.buttons.map(b=>b.title),['Book Option 1']);
    let co=await engineHandleLiveTicketCheckoutChat(env,c,11,'60',phone,'Book Option 1','text','');
    assert.equal(co.step,'confirm');
    assert.deepEqual(chatwoot.pop().items.map(i=>i.title),['✅ Proceed to Book','🔁 Other Flights','🆕 New Search']);
    co=await engineHandleLiveTicketCheckoutChat(env,c,11,'60',phone,'proceed to book','text','');
    let msg=chatwoot.pop();
    assert.match(msg.content,/Booking request/);
    assert.match(msg.content,/other 1 passenger will be collected by our team/);
    assert.deepEqual(msg.items.map(i=>i.title),['🔁 Other Flights'],'no Skip form when the team books');
    // "skip form" can't jump to a link.
    await engineHandleLiveTicketCheckoutChat(env,c,11,'60',phone,'skip form','text','');
    assert.match(chatwoot.pop().content,/Booking request/);
    co=await engineHandleLiveTicketCheckoutChat(env,c,11,'60',phone,'Asha Nair\nasha@example.com','text','');
    msg=chatwoot.pop();
    assert.match(msg.content,/Thanks Asha! Your booking request is received/);
    assert.match(msg.content,/Air India AI 6509 · SHJ → CCJ/);
    assert.match(notes.pop(),/Manual flight booking request[\s\S]*Asha Nair · asha@example\.com[\s\S]*2 adults/);
    const quote=DB.db.prepare(`SELECT * FROM live_travel_quotes WHERE client_id=11`).get();
    assert.match(quote.notes,/^MANUAL BOOKING REQUEST/);
    assert.equal(quote.customer_email,'asha@example.com');
    // Asking for the link afterwards still gets none.
    await engineHandleLiveTicketCheckoutChat(env,c,11,'60',phone,'open checkout','text','');
    assert.match(chatwoot.pop().content,/is with our team/);
    assert.equal(ctaUrls().length,0,'no booking link was ever sent');
    assert.equal(chatwoot.some(m=>/https?:\/\//.test(m.content||'')),false);
  }finally{globalThis.fetch=realFetch;}
});

test('Online booking off: payment QR codes go out as images after the booking request',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY,12);
  const realFetch=globalThis.fetch,chatwoot=[],fetched=[];
  const JPEG=new Uint8Array([0xFF,0xD8,0xFF,0xE0,0,0x10,0x4A,0x46,0x49,0x46]);
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search')return new Response(JSON.stringify({fares:[{id:'FARE-1',isBookable:true,supplier:'DUFFEL',displayPrice:650,totalFare:650,currency:'AED',airline:'AI',airlineName:'Air India',flightNumber:'AI 6509',origin:'SHJ',destination:'CCJ',departureTime:'2026-12-01T20:00:00',arrivalTime:'2026-12-01T23:59:00',duration:240,stops:0}]}));
    if(u.startsWith('https://drive.google.com/thumbnail?id=QRDRIVE1234')){fetched.push(u);return new Response(JPEG,{headers:{'content-type':'image/jpeg'}});}
    if(u==='https://pay.example.com/bank-qr.png'){fetched.push(u);return new Response('gone',{status:404});}
    if(u.startsWith('https://graph.facebook.com/'))return new Response('{}');
    if(u.startsWith('https://cw.test/')){
      if(typeof opts.body==='string'){const b=JSON.parse(opts.body);if(!b.private)chatwoot.push({content:b.content});}
      else chatwoot.push({content:opts.body.get?.('content'),file:opts.body.get?.('attachments[]')||null,items:opts.body.get?.('content_attributes')?JSON.parse(opts.body.get('content_attributes')).items:null});
      return new Response('{"id":1}');
    }
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_pay_qr_1_url:'http://not-https.example.com/qr.png'})).status,400);
    let r=await call(env,session,'/live-travel/travel-settings','PUT',{lt_online_booking:false,lt_pay_qr_1_label:'UPI',lt_pay_qr_1_url:'https://drive.google.com/file/d/QRDRIVE1234/view?usp=sharing',lt_pay_qr_2_url:'https://pay.example.com/bank-qr.png'});
    assert.equal(r.status,200,JSON.stringify(r.data));
    assert.equal(r.data.lt_pay_qr_2_label,'');
    const c={Id:12,industry:'travel',language:'en',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN',...r.data};
    const phone='+971500000012';
    await engineHandleLiveTicketingChat(env,c,12,'SHJ to CCJ on 2026-12-01, 1 adult',[],phone);
    await engineHandleLiveTicketCheckoutChat(env,c,12,'61',phone,'Book Option 1','text','');
    await engineHandleLiveTicketCheckoutChat(env,c,12,'61',phone,'proceed to book','text','');
    chatwoot.length=0;
    await engineHandleLiveTicketCheckoutChat(env,c,12,'61',phone,'Asha Nair\nasha@example.com','text','');
    // Only real messages (other Chatwoot calls, e.g. labels, carry no content).
    for(let i=chatwoot.length-1;i>=0;i--)if(chatwoot[i].content==null)chatwoot.splice(i,1);
    assert.equal(chatwoot.length,3,JSON.stringify(chatwoot.map(m=>m.content)));
    assert.match(chatwoot[0].content,/booking request is received[\s\S]*payment QR code is below/);
    // QR 1: the Drive image itself, as an image attachment with its name.
    assert.ok(chatwoot[1].file,'QR 1 is sent as an attachment');
    assert.equal(chatwoot[1].file.type,'image/jpeg');
    assert.match(chatwoot[1].content,/\*UPI\*[\s\S]*Scan to pay/);
    // QR 2: its image couldn't be fetched, so the link goes out with the caption instead.
    assert.equal(chatwoot[2].file||null,null);
    assert.match(chatwoot[2].content,/\*Payment QR 2\*[\s\S]*https:\/\/pay\.example\.com\/bank-qr\.png/);
    assert.equal(fetched.length,2);
  }finally{globalThis.fetch=realFetch;}
});

test('Contextual answers: a flight question after a package is answered from that package, then asks only the departure city',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,searches=[];
  const kashmir={Id:11,client_id:7,name:'KASHMIR TRIP',destination:'Kashmir, India',nights:5,inclusions:JSON.stringify(['Hotel stay','Breakfast & dinner','Airport transfers','Shikara ride']),exclusions:JSON.stringify(['Air tickets','Personal expenses'])};
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('/api/v2/tables/tpk/records'))return new Response(JSON.stringify({list:[kashmir]}));
    if(u==='https://api.flypoomas.com/api/search'){searches.push(JSON.parse(opts.body));return new Response(JSON.stringify({fares:[]}));}
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',travel_flow_enabled:'Yes',language:'en',ta_table_ids:JSON.stringify({packages:'tpk'})};
    const phone='+971500000009';
    const history=[{role:'user',content:'PDF itinerary: KASHMIR TRIP'},{role:'assistant',content:'📄 Itinerary PDF — KASHMIR TRIP\n\nWould you like to book *KASHMIR TRIP*?'}];
    let step=await engineHandleLiveTicketingChat(env,c,7,'Is it including flight ticket ?',history,phone);
    assert.match(step.reply,/No — flight tickets are not included in \*KASHMIR TRIP\* \(Air tickets\)/);
    assert.match(step.reply,/Where will you be flying from\?/);
    assert.doesNotMatch(step.reply,/flying from and to/);
    assert.equal(searches.length,0);
    // "Dubai" is now the departure city; Kashmir (SXR) stays the destination → the date is asked.
    step=await engineHandleLiveTicketingChat(env,c,7,'Dubai',[...history,{role:'user',content:'Is it including flight ticket ?'},{role:'assistant',content:step.reply}],phone);
    assert.match(step.reply,/\*Dubai → Srinagar\*\n\n📅 When would you like to fly\?/);
    // Switched off in Travel Settings → the normal route question comes back.
    assert.equal((await call(env,session,'/live-travel/travel-settings','PUT',{lt_contextual_answers:false})).status,200);
    step=await engineHandleLiveTicketingChat(env,c,7,'Is it including flight ticket ?',history,'+971500000010');
    assert.match(step.reply,/Where are you flying from and to/);
  }finally{globalThis.fetch=realFetch;}
});

test('WhatsApp search shows fares from every enabled supplier: POOMAS and SerpApi together; SerpApi fares are booked by the team',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',LIVE_TRAVEL_CREDENTIALS_KEY:'creds-key',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,hits=[];
  const leg=(no,dep,arr)=>({departure_airport:{id:'SIN',time:dep},arrival_airport:{id:'TRZ',time:arr},airline:no.startsWith('SQ')?'Singapore Airlines':'IndiGo',flight_number:no,travel_class:'Economy',duration:240});
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search'){hits.push('poomas');return new Response(JSON.stringify({fares:[
      {id:'P1',isBookable:true,supplier:'DUFFEL',displayPrice:900,totalFare:900,currency:'AED',airline:'6E',airlineName:'IndiGo',flightNumber:'6E 1032',origin:'SIN',destination:'TRZ',departureTime:'2026-12-24T22:10:00',arrivalTime:'2026-12-25T00:05:00',duration:265,stops:0}]}));}
    if(u.startsWith('https://serpapi.com/search.json?')){hits.push('serpapi');assert.match(u,/departure_id=SIN&arrival_id=TRZ&outbound_date=2026-12-24/);return new Response(JSON.stringify({
      best_flights:[{flights:[leg('SQ 528','2026-12-24 08:55','2026-12-24 10:30')],total_duration:245,price:700,booking_token:'SERP-TOKEN-1'}],
      // The same IndiGo flight POOMAS sells: shown once, from POOMAS (bookable online).
      other_flights:[{flights:[leg('6E 1032','2026-12-24 22:10','2026-12-25 00:05')],total_duration:265,price:650,booking_token:'SERP-TOKEN-2'}]}));}
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const r=await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'serpapi',enabled:true,mode:'production',priority:20,credentials:{api_key:'serp-key'},endpoints:{search:'https://serpapi.com/search.json'}});
    assert.equal(r.status,200,JSON.stringify(r.data));
    const c={Id:7,industry:'travel',language:'en'},phone='+6590000001';
    const step=await engineHandleLiveTicketingChat(env,c,7,'SIN to TRZ on 2026-12-24, 1 adult',[],phone);
    assert.deepEqual(hits.sort(),['poomas','serpapi']);
    assert.match(step.reply,/Singapore Airlines/);
    assert.match(step.reply,/IndiGo/);
    const stored=JSON.parse((await DB.prepare('SELECT offers_json FROM live_travel_chat_checkout_state WHERE client_id=7').first()).offers_json);
    assert.equal(stored.length,2,'the IndiGo flight is listed once');
    const sq=stored.find(o=>/SQ/.test(o.flightNumber)),indigo=stored.find(o=>/6E/.test(o.flightNumber));
    assert.equal(sq.manual,true);assert.equal(sq.supplier,'SERPAPI');assert.equal(sq.fareId,'SERP-TOKEN-1');assert.equal(sq.origin,'SIN');assert.equal(sq.departureTime,'2026-12-24T08:55:00');
    assert.equal(indigo.manual,undefined);assert.equal(indigo.fareId,'P1');
  }finally{globalThis.fetch=realFetch;}
});

test('a country or a town without an airport: the airports there are listed and the pick fills the route',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response('{}',{status:404});
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',travel_flow_enabled:'Yes',language:'en'};
    // The chat from the screenshot: "I need to book flight to malaysia", then "trichy to malaysia".
    let phone='+919080600001';
    let step=await engineHandleLiveTicketingChat(env,c,7,'Hi\nI need to book flight to malaysia\nany options',[],phone);
    assert.match(step.reply,/Flying to \*Malaysia\* — which airport\?/);
    step=await engineHandleLiveTicketingChat(env,c,7,'trichy to malaysia',[],phone);
    assert.doesNotMatch(step.reply,/couldn't find the airport/);
    assert.match(step.reply,/Flying to \*Malaysia\* from \*Trichy\* — which airport\?/);
    assert.match(step.reply,/Kuala Lumpur \(KUL\)/);
    assert.match(step.reply,/Penang \(PEN\)/);
    assert.equal(step.picker.button,'Choose airport');
    assert.deepEqual(step.buttons[0],{title:'Kuala Lumpur (KUL)',value:'KUL'});
    step=await engineHandleLiveTicketingChat(env,c,7,'KUL',[],phone);
    assert.match(step.reply,/\*Trichy → Kuala Lumpur\*\n\n📅 When would you like to fly\?/);
    // A typed city name works as well as the code.
    phone='+919080600002';
    await engineHandleLiveTicketingChat(env,c,7,'flight from UAE to kochi',[],phone);
    step=await engineHandleLiveTicketingChat(env,c,7,'Sharjah',[],phone);
    assert.match(step.reply,/\*Sharjah → Kochi\*\n\n📅 When would you like to fly\?/);
    // Nearest airports for a town without one.
    phone='+919080600003';
    step=await engineHandleLiveTicketingChat(env,c,7,'flight salem to dubai',[],phone);
    assert.match(step.reply,/Flying from \*Salem\* to \*Dubai\* — which airport\?/);
    assert.deepEqual(step.buttons.map(b=>b.value),['CJB','TRZ','BLR']);
    // A one-airport country is read straight away.
    phone='+919080600004';
    step=await engineHandleLiveTicketingChat(env,c,7,'kochi to qatar flight',[],phone);
    assert.match(step.reply,/\*Kochi → Doha\*/);
  }finally{globalThis.fetch=realFetch;}
});

test('round trips: picked in the guided steps, typed in one message, or asked for after one-way fares',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,searches=[];
  globalThis.fetch=async(url,opts={})=>{
    if(String(url)==='https://api.flypoomas.com/api/search'){
      const body=JSON.parse(opts.body);searches.push(body);
      const fare={id:'F1',isBookable:true,supplier:'DUFFEL',displayPrice:1200,totalFare:1200,currency:'AED',airline:'AI',airlineName:'Air India',flightNumber:'AI 6509',origin:'SHJ',destination:'CCJ',departureTime:`${body.departureDate}T20:00:00`,arrivalTime:`${body.departureDate}T23:59:00`,duration:240,stops:0};
      if(body.returnDate)fare.returnFlight={flightNumber:'AI 6510',departureTime:`${body.returnDate}T09:00:00`,arrivalTime:`${body.returnDate}T11:30:00`,stops:0};
      return new Response(JSON.stringify({fares:[fare]}));
    }
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',travel_flow_enabled:'Yes',language:'en'};
    // Guided: route + date → round trip → return date picker → passengers → round-trip search.
    let phone='+971500000101';
    let step=await engineHandleLiveTicketingChat(env,c,7,'flight SHJ to CCJ 2026-12-20',[],phone);
    assert.match(step.reply,/One way, or a round trip\?/);
    step=await engineHandleLiveTicketingChat(env,c,7,'🔁 Round trip',[],phone);
    assert.match(step.reply,/👍 round trip\n\n🔁 And when are you coming back\?/);
    assert.equal(step.picker.button,'📅 Return date');
    assert.equal(step.buttons[0].value,'2026-12-21','return dates start the day after departure');
    step=await engineHandleLiveTicketingChat(env,c,7,'2026-12-27',[],phone);
    assert.match(step.reply,/👍 back Sun, 27 Dec\n\n👥 How many people are travelling\?/);
    step=await engineHandleLiveTicketingChat(env,c,7,'2 adults',[],phone);
    assert.equal(searches.length,1);
    assert.equal(searches[0].tripType,'ROUNDTRIP');
    assert.equal(searches[0].departureDate,'2026-12-20');
    assert.equal(searches[0].returnDate,'2026-12-27');
    assert.match(step.reply,/round trip, returning 27 Dec 2026/);
    assert.match(step.reply,/🔁 \*Return:\* .*AI 6510/);
    assert.doesNotMatch(step.reply,/Need a return ticket/);
    // A return before the departure is asked again.
    phone='+971500000102';
    await engineHandleLiveTicketingChat(env,c,7,'flight SHJ to CCJ 2026-12-20 round trip',[],phone);
    step=await engineHandleLiveTicketingChat(env,c,7,'2026-12-10',[],phone);
    assert.match(step.reply,/return date must be after/);
    // One message with both dates and passengers: searched straight away.
    phone='+971500000103';
    step=await engineHandleLiveTicketingChat(env,c,7,'SHJ to CCJ 2026-12-20 return 2026-12-30, 1 adult',[],phone);
    assert.equal(searches.length,2);
    assert.equal(searches[1].tripType,'ROUNDTRIP');
    assert.equal(searches[1].returnDate,'2026-12-30');
    // One-way fares say how to get a return; "round trip" re-runs the same search with a return date.
    phone='+971500000104';
    step=await engineHandleLiveTicketingChat(env,c,7,'SHJ to CCJ 2026-12-20, 1 adult',[],phone);
    assert.equal(searches[2].tripType,'ONEWAY');
    assert.match(step.reply,/Need a return ticket too\? Reply \*round trip\*/);
    step=await engineHandleLiveTicketingChat(env,c,7,'round trip',[],phone);
    assert.match(step.reply,/When are you returning \*CCJ → SHJ\*/);
    step=await engineHandleLiveTicketingChat(env,c,7,'27 Dec',[],phone);
    assert.equal(searches.length,4);
    assert.equal(searches[3].tripType,'ROUNDTRIP');
    assert.equal(searches[3].departureDate,'2026-12-20');
    assert.equal(searches[3].returnDate,'2026-12-27');
  }finally{globalThis.fetch=realFetch;}
});

test('misspelt places: "Trichy To Malasiya" + both dates lists the Malaysia airports, then searches the round trip',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,searches=[];
  globalThis.fetch=async(url,opts={})=>{
    if(String(url)==='https://api.flypoomas.com/api/search'){searches.push(JSON.parse(opts.body));return new Response(JSON.stringify({fares:[]}));}
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',travel_flow_enabled:'Yes',language:'en'};
    const phone='+919080600010';
    let step=await engineHandleLiveTicketingChat(env,c,7,'looking for flight ticket',[],phone);
    assert.match(step.reply,/Where are you flying from and to/);
    // The chat from the screenshot.
    step=await engineHandleLiveTicketingChat(env,c,7,'Trichy To Malasiya\n\n29 Dec 2026\n\nReturn 30 Jan 2027',[],phone);
    assert.doesNotMatch(step.reply,/couldn't find the airport/);
    assert.match(step.reply,/Flying to \*Malaysia\* from \*Trichy\* — which airport\?/);
    step=await engineHandleLiveTicketingChat(env,c,7,'KUL',[],phone);
    assert.match(step.reply,/\*Trichy → Kuala Lumpur\* · Tue, 29 Dec · back Sat, 30 Jan\n\n👥 How many people are travelling\?/);
    await engineHandleLiveTicketingChat(env,c,7,'1 adult',[],phone);
    assert.equal(searches.length,1);
    assert.deepEqual([searches[0].origin,searches[0].destination,searches[0].departureDate,searches[0].returnDate,searches[0].tripType],['TRZ','KUL','2026-12-29','2027-01-30','ROUNDTRIP']);
    // Misspelt cities on a route are read too.
    step=await engineHandleLiveTicketingChat(env,c,7,'flight trichi to dubay 2026-12-20, 1 adult one way',[],'+919080600011');
    assert.equal(searches[1].origin,'TRZ');
    assert.equal(searches[1].destination,'DXB');
  }finally{globalThis.fetch=realFetch;}
});

test('better flight suggestions: did-you-mean airports, nearby dates and airports when no fares',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,searches=[];
  globalThis.fetch=async(url,opts={})=>{
    if(String(url)==='https://api.flypoomas.com/api/search'){searches.push(JSON.parse(opts.body));return new Response(JSON.stringify({fares:[]}));}
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',travel_flow_enabled:'Yes',language:'en'};
    // Unknown city → "Did you mean" rows that complete the route.
    let phone='+919080600020';
    await engineHandleLiveTicketingChat(env,c,7,'looking for flight ticket',[],phone);
    let step=await engineHandleLiveTicketingChat(env,c,7,'Madhuri to Dubai',[],phone);
    assert.match(step.reply,/Did you mean \*Madurai \(IXM\)\*/);
    assert.equal(step.picker.button,'Did you mean');
    assert.deepEqual(step.buttons[0],{title:'Madurai (IXM)',value:'IXM to DXB'});
    // No fares → nearby dates and airports, one tap to search again.
    phone='+919080600022';
    step=await engineHandleLiveTicketingChat(env,c,7,'TRZ to KUL 2026-12-29 return 2027-01-30, 2 adults',[],phone);
    assert.equal(searches.length,1);
    assert.match(step.reply,/No fares were found from \*Trichy\* to \*Kuala Lumpur\* on 2026-12-29 \(return 2027-01-30\)/);
    assert.equal(step.picker.button,'Try other options');
    assert.ok(step.buttons.some(b=>b.value==='flight TRZ to KUL 2026-12-30 return 2027-01-31, 2 adults'));
    assert.ok(step.buttons.some(b=>b.value==='flight MAA to KUL 2026-12-29 return 2027-01-30, 2 adults'));
    // Tapping one searches straight away with the same passengers and trip type.
    const tap=step.buttons.find(b=>b.value.startsWith('flight MAA'));
    await engineHandleLiveTicketingChat(env,c,7,tap.value,[],phone);
    assert.equal(searches.length,2);
    assert.deepEqual([searches[1].origin,searches[1].destination,searches[1].departureDate,searches[1].returnDate,searches[1].adults],['MAA','KUL','2026-12-29','2027-01-30',2]);
  }finally{globalThis.fetch=realFetch;}
});

test('human-like chat: acknowledges, natural dates, side questions keep the search, remembers past trips, family from Profiles, one recommended fare',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc'},session=await token(env.SESSION_SIGNING_KEY);
  DB.db.exec(`CREATE TABLE pp_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone_key TEXT NOT NULL DEFAULT '', lead_id INTEGER, date_of_birth TEXT NOT NULL DEFAULT '', anniversary TEXT NOT NULL DEFAULT '', family_group TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL)`);
  const now=new Date().toISOString();
  const kid=new Date(Date.now()-6*365*86400000).toISOString().slice(0,10);
  DB.db.prepare(`INSERT INTO pp_profiles (client_id,name,phone_key,date_of_birth,family_group,data_json,created_at,updated_at) VALUES (7,'Nanthana K','080652376','1988-04-02','K family','{"first_name":"Nanthana"}',?,?),(7,'Ravi K','','1985-01-10','K family','{"first_name":"Ravi"}',?,?),(7,'Anu K','',?, 'K family','{"first_name":"Anu"}',?,?)`).run(now,now,now,now,kid,now,now);
  const realFetch=globalThis.fetch,searches=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search'){
      const b=JSON.parse(opts.body);searches.push(b);
      const f=(id,no,price,stops,hour)=>({id,isBookable:true,supplier:'DUFFEL',displayPrice:price,totalFare:price,currency:'AED',airline:'AI',airlineName:'Air India',flightNumber:no,origin:b.origin,destination:b.destination,departureTime:`${b.departureDate}T${hour}:00:00`,arrivalTime:`${b.departureDate}T23:00:00`,duration:stops?600:240,stops});
      return new Response(JSON.stringify({fares:[f('F1','AI 1',500,1,'06'),f('F2','AI 2',540,0,'21'),f('F3','AI 3',900,0,'10')]}));
    }
    // Trips (Travel Agency → Trips): one earlier trip on this number.
    if(u.startsWith('https://nc.test/api/v2/tables/tb/records'))return new Response(JSON.stringify({list:[{Id:1,departure_city:'Trichy',destination:'Singapore',adults:'2',children:'1',client_phone:'919080652376'}]}));
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',travel_flow_enabled:'Yes',language:'en',ta_table_ids:JSON.stringify({bookings:'tb'})};
    const phone='+919080652376';
    // Returning customer: welcome back by name, the Trips route offered first.
    let step=await engineHandleLiveTicketingChat(env,c,7,'looking for flight ticket',[],phone);
    assert.match(step.reply,/👋 Welcome back, Nanthana! Flying \*Trichy → Singapore\* again, or somewhere new\?/);
    assert.deepEqual(step.buttons[0],{title:'🕘 Trichy → Singapore',value:'TRZ to SIN',description:'You searched this before'});
    // Route + natural date: said back with the day, and the phrase the customer used.
    step=await engineHandleLiveTicketingChat(env,c,7,'TRZ to SIN next friday',[],phone);
    assert.match(step.reply,/(?:👍|✅) \*Trichy → Singapore\* · \w{3}, \d{1,2} \w{3} \(next friday\)\n_Tell me if you meant a different day._/);
    assert.match(step.reply,/One way, or a round trip\?/);
    // A side question mid-search goes to the AI; the search stays open at the same step.
    assert.equal(await engineHandleLiveTicketingChat(env,c,7,'is baggage included in the fare?',[],phone),null);
    step=await engineHandleLiveTicketingChat(env,c,7,'one way',[],phone);
    assert.match(step.reply,/👍 one way|👥 How many/);
    // Passengers: the family from Profiles (2 adults + 1 child), and the last Trips head-count.
    assert.match(step.reply,/Travelling with Nanthana, Ravi, Anu again\? Tap \*Family\*/);
    assert.deepEqual(step.buttons[0],{title:'👨‍👩‍👧 Family (3)',value:'2 adults 1 child',description:'2 adults, 1 child'});
    assert.equal(step.picker.button,'Passengers');
    step=await engineHandleLiveTicketingChat(env,c,7,'2 adults 1 child',[],phone);
    assert.equal(searches.length,1);
    assert.deepEqual([searches[0].adults,searches[0].children],[2,1]);
    // One recommended fare: the direct one at only AED 40 more than the cheapest connecting one.
    assert.match(step.reply,/⭐ \*My pick: Option 1\* — Air India AI 2, departs 21:00\. It's direct, no stopover — only AED 40 more than the cheapest\./);
    // The search is remembered for next time.
    step=await engineHandleLiveTicketingChat(env,c,7,'looking for flight ticket',[],'+919080652376');
    assert.ok(step.buttons.some(b=>b.value==='TRZ to SIN'));
  }finally{globalThis.fetch=realFetch;}
});

test('round trip with one-way fares: every option is both ways — its own return flight and fare, and the total',async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,searches=[],meta=[],chatwoot=[];
  let returnFares=true;
  const fare=(id,o,d,date,airline,code,flight,dep,arr,price)=>({id,isBookable:true,supplier:'DUFFEL',displayPrice:price,totalFare:price,currency:'INR',airline:code,airlineName:airline,flightNumber:flight,origin:o,destination:d,departureTime:`${date}T${dep}:00`,arrivalTime:`${date}T${arr}:00`,duration:260,stops:0,baggage:{checked:'30 Kg',cabin:'7 Kg'}});
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search'){
      const body=JSON.parse(opts.body);searches.push(body);
      // Like the live POOMAS answer: onward fares only, with no return flight.
      if(body.origin==='SIN')return new Response(JSON.stringify({fares:[
        fare('OUT-1','SIN','TRZ','2026-12-15','IndiGo','6E','6E 1008','02:45','04:25',29616),
        fare('OUT-2','SIN','TRZ','2026-12-15','AI Express','IX','IX 657','00:25','02:15',29940),
        fare('OUT-3','SIN','TRZ','2026-12-15','Scoot','TR','TR 566','06:10','07:50',31200)]}));
      if(body.origin==='TRZ'&&returnFares)return new Response(JSON.stringify({fares:[
        fare('BACK-1','TRZ','SIN','2027-01-15','IndiGo','6E','6E 1007','05:30','12:20',12250),
        fare('BACK-2','TRZ','SIN','2027-01-15','AI Express','IX','IX 682','23:55','06:40',13480),
        fare('BACK-3','TRZ','SIN','2027-01-15','Scoot','TR','TR 567','10:15','17:05',14920)]}));
      return new Response(JSON.stringify({fares:[]}));
    }
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){chatwoot.push({content:opts.body?.get?.('content')??JSON.parse(opts.body||'{}').content});return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    assert.equal((await call(env,session,'/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
    const c={Id:7,industry:'travel',language:'en',currency:'INR',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN',lt_fare_options:5};
    let phone='+6590000001';
    let step=await engineHandleLiveTicketingChat(env,c,7,'SIN to TRZ 2026-12-15 return 2027-01-15, 1 adult',[],phone);
    assert.equal(searches.length,2,'the onward round-trip search, then the way back on its own');
    assert.equal(searches[0].tripType,'ROUNDTRIP');
    assert.deepEqual([searches[1].origin,searches[1].destination,searches[1].departureDate,searches[1].tripType],['TRZ','SIN','2027-01-15','ONEWAY']);
    assert.doesNotMatch(step.reply,/included in this fare/);
    // Each option: the onward flight, its OWN return flight (TRZ → SIN) and fare, and the total.
    assert.match(step.reply,/IndiGo 6E 1008[\s\S]*🔁 \*Return: IndiGo 6E 1007\* \(Non-stop\)\nTRZ → SIN · 15 Jan 2027 05:30 → 12:20 · 4h 20m\nBaggage: Cabin 7 Kg · Check-in 30 Kg\n💰 Onward INR 29,616 \+ Return INR 12,250 = \*INR 41,866\* \(both ways\)/);
    assert.match(step.reply,/IX 657[\s\S]*🔁 \*Return: AI Express IX 682\*[\s\S]*Onward INR 29,940 \+ Return INR 13,480 = \*INR 43,420\*/);
    assert.match(step.reply,/TR 566[\s\S]*🔁 \*Return: Scoot TR 567\*[\s\S]*Onward INR 31,200 \+ Return INR 14,920 = \*INR 46,120\*/);
    assert.equal(step.reply.match(/Return INR 12,250/g).length,1,'the cheapest return fare is not repeated on every option');
    // Book Option 2: that option's onward and return flights, each fare and the total.
    const co=await engineHandleLiveTicketCheckoutChat(env,c,7,'56',phone,'Book Option 2','text','');
    assert.equal(co.step,'checkout_ready');
    const details=chatwoot.map(m=>m.content).find(t=>/^Selected flight:/.test(t||''));
    assert.match(details,/AI Express · IX 657\nSIN → TRZ/);
    assert.match(details,/Return: AI Express IX 682 · TRZ → SIN/);
    assert.match(details,/Fare: INR 29,940 onward \+ INR 13,480 return = INR 43,420/);
    const ctas=meta.filter(m=>m.type==='interactive').map(m=>m.interactive.action.parameters);
    assert.deepEqual(ctas.map(p=>p.display_text),['Book Now','Book Return']);
    assert.match(ctas[0].url,/fareId=OUT-2/);
    assert.match(ctas[1].url,/fareId=BACK-2/);
    // "FLIGHT DETAILS — OPTION N" card style: each option shows both flights in full.
    const nt={...c,lt_fare_style:'nanthana'};phone='+6590000004';
    step=await engineHandleLiveTicketingChat(env,nt,7,'SIN to TRZ 2026-12-15 return 2027-01-15, 1 adult',[],phone);
    assert.match(step.reply,/📍 \*Route:\* SIN ⇄ TRZ/);
    assert.match(step.reply,/✈️ \*FLIGHT DETAILS — OPTION 1\* \(Round trip\)\n\n🛫 \*ONWARD FLIGHT\*\n✈️ IndiGo 6E 1008\n\n🛫 \*From:\* Singapore \(SIN\)[\s\S]*?🔁 \*RETURN FLIGHT\*\n✈️ IndiGo 6E 1007\n\n🛫 \*From:\* Trichy \(TRZ\)\n2027-01-15 05:30 AM\n🛬 \*To:\* Singapore \(SIN\)[\s\S]*?💳 \*Onward fare:\* INR 29,616\n💳 \*Return fare:\* INR 12,250\n💰 \*Total \(both ways\):\* INR 41,866/);
    assert.match(step.reply,/OPTION 3\* \(Round trip\)[\s\S]*?RETURN FLIGHT\*\n✈️ Scoot TR 567[\s\S]*?Return fare:\* INR 14,920/);
    // Travel Flow (Flight details → Proceed to Book): both flights and the round-trip total, then a
    // booking button for each flight.
    const tf={...c,travel_flow_enabled:'Yes'};phone='+6590000003';meta.length=0;
    await engineHandleLiveTicketingChat(env,tf,7,'SIN to TRZ 2026-12-15 return 2027-01-15, 1 adult',[],phone);
    assert.equal((await engineHandleLiveTicketCheckoutChat(env,tf,7,'57',phone,'Book Option 3','text','')).step,'confirm');
    const shown=chatwoot.map(m=>m.content).filter(Boolean).pop();
    assert.match(shown,/🔁 \*Return: Scoot TR 567\*/);
    assert.match(shown,/Onward: INR 31,200\nReturn: INR 14,920\n💰 \*Round-trip total: INR 46,120\*/);
    await engineHandleLiveTicketCheckoutChat(env,tf,7,'57',phone,'✅ Proceed to Book','text','');
    await engineHandleLiveTicketCheckoutChat(env,tf,7,'57',phone,'skip form','text','');
    assert.deepEqual(meta.filter(m=>m.type==='interactive').map(m=>m.interactive.action.parameters.display_text),['Complete Booking','Book Return']);
    // No return fare found: the onward fare is labelled as such, not as a round-trip price.
    returnFares=false;phone='+6590000002';
    step=await engineHandleLiveTicketingChat(env,c,7,'SIN to TRZ 2026-12-15 return 2027-01-15, 1 adult',[],phone);
    assert.doesNotMatch(step.reply,/included in this fare/);
    assert.match(step.reply,/🔁 \*Return 15 Jan 2027:\* not included — this is the onward fare only/);
  }finally{globalThis.fetch=realFetch;}
});
