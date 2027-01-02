// Airindia ✨ Extras: follow-ups, price alerts, returning customers, passenger form, hot leads,
// office hours, language, funnel report, unanswered questions and travel-day messages.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineHandleAirIndia, airFormSubmitted, airRunDueJobs, ltTravelSettingsNormalize } from './worker.js';
import { airExtrasNormalize, airOfficeState, airClosedLine, airHotReason, airFollowupText, airIsPriceDrop, airVisaWords, airDecide,
  airPaxFlowJson, airPaxClean, airPaxNote, airLastRoute, airFunnelRows, airIsBookedLead, airBestOffer, AIR_EXTRAS_DEFAULTS } from './airindia-flow.js';

describe('extras: pure helpers', ()=>{
  test('settings: every extra on by default; bad values fall back', ()=>{
    const d=airExtrasNormalize({});
    assert.equal(d.lt_airindia_followups,true);
    assert.equal(d.lt_airindia_pax_form,'manual');
    assert.equal(d.lt_airindia_office_start,9);
    const n=airExtrasNormalize({lt_airindia_followups:'No',lt_airindia_pax_form:'sometimes',lt_airindia_office_end:30,lt_airindia_template:' Trip Update-1 '});
    assert.equal(n.lt_airindia_followups,false);
    assert.equal(n.lt_airindia_pax_form,'manual');
    assert.equal(n.lt_airindia_office_end,21);
    assert.equal(n.lt_airindia_template,'tripupdate1');
    assert.equal(ltTravelSettingsNormalize({}).lt_airindia_price_alerts,true);
    assert.deepEqual(Object.keys(AIR_EXTRAS_DEFAULTS).sort(),Object.keys(d).sort());
  });
  test('office hours, overnight hours, and switched off', ()=>{
    assert.deepEqual(airOfficeState({},10),{open:true,back:''});
    assert.deepEqual(airOfficeState({},22),{open:false,back:'9 AM'});
    assert.deepEqual(airOfficeState({lt_airindia_office_start:20,lt_airindia_office_end:4},2),{open:true,back:''});
    assert.deepEqual(airOfficeState({lt_airindia_office_start:20,lt_airindia_office_end:4},12),{open:false,back:'8 PM'});
    assert.deepEqual(airOfficeState({lt_airindia_office_hours:false},3),{open:true,back:''});
    assert.equal(airClosedLine('9 AM'),"Our team is back at 9 AM 🕘 — we'll get back to you then.");
  });
  test('hot lead: soon or 3+ travellers', ()=>{
    const today=new Date('2026-12-06T10:00:00Z');
    assert.equal(airHotReason({origin:'AUH',destination:'TBS',date:'2026-12-09',adults:1,children:0,infants:0},today),'travelling in 3 days — AUH → TBS, 9 Dec');
    assert.equal(airHotReason({origin:'AUH',destination:'TBS',date:'2027-02-09',adults:2,children:1,infants:0},today),'3 travellers — AUH → TBS, 9 Feb');
    assert.equal(airHotReason({origin:'AUH',destination:'TBS',date:'2027-02-09',adults:2,children:0,infants:0},today),'');
  });
  test('follow-up texts are short; a drop says so', ()=>{
    const f={origin:'AUH',destination:'TBS',date:'2026-12-25'};
    assert.equal(airFollowupText(1,f,{price:'AED 720'}),'Still thinking? 🙂 AUH → TBS on 25 Dec is AED 720 right now.\nShall I book it? 👇');
    assert.equal(airFollowupText(2,f,{}),'Hi again 👋 Seats for AUH → TBS on 25 Dec can sell out. Want to go ahead? 👇');
    assert.equal(airFollowupText(1,f,{price:'AED 650',was:'AED 720',dropped:true}),'Good news 🎉 AUH → TBS on 25 Dec dropped to AED 650 (was AED 720).\nShall I book it? 👇');
    assert.equal(airIsPriceDrop(700,720),true);
    assert.equal(airIsPriceDrop(719.5,720),false);
    assert.equal(airBestOffer([{total:900},{total:0},{total:700}]).total,700);
  });
  test('visa words from the destination airport', ()=>{
    assert.equal(airVisaWords('TBS',()=>'Tbilisi'),'georgia tbilisi');
    assert.equal(airVisaWords('Baku'),'baku');
    assert.equal(airVisaWords(''),'');
  });
  test('returning customer: Same route → just the date', ()=>{
    const r=airLastRoute({origin:'CCJ',destination:'DXB',adults:'2',children:'1',infants:'0'});
    assert.deepEqual(r,{origin:'CCJ',destination:'DXB',adults:2,children:1,infants:0});
    assert.equal(airLastRoute({origin:'CCJ'}),null);
    const today=new Date('2026-12-06');
    assert.deepEqual(airDecide({step:'repeat_ask',repeat:r},'AIR:repeat',{today}),{type:'repeat'});
    assert.deepEqual(airDecide({step:'repeat_ask',repeat:r},'AIR:newtrip',{today}),{type:'form',fresh:true});
    const d=airDecide({step:'repeat_date',repeat:r},'25 Dec, return 2 Jan',{today});
    assert.equal(d.type,'details');
    assert.deepEqual([d.details.origin,d.details.destination,d.details.date,d.details.returnDate,d.details.adults,d.details.children],['CCJ','DXB','2026-12-25','2027-01-02',2,1]);
    // A new route typed at "Same route?" is that route.
    assert.equal(airDecide({step:'repeat_ask',repeat:r},'COK to AUH 25 Dec',{today}).details.origin,'COK');
  });
  test('taps: alert, no thanks', ()=>{
    assert.deepEqual(airDecide({step:'flights',details:{origin:'A'},offers:[{total:1}]},'AIR:alert'),{type:'alert'});
    assert.deepEqual(airDecide({step:'menu'},'AIR:alert'),{type:'welcome',resume:true});
    assert.deepEqual(airDecide({step:'flights'},'AIR:nothanks'),{type:'nothanks'});
  });
  test('passenger form: its own screen, posts its kind', ()=>{
    const j=airPaxFlowJson();
    assert.equal(j.data_api_version,'3.0');
    assert.deepEqual(j.routing_model,{PASSENGERS:['SUCCESS'],SUCCESS:[]});
    const footer=j.screens[0].layout.children[0].children.at(-1);
    assert.equal(footer['on-click-action'].payload.form_kind,'passengers');
    const p=airPaxClean({lead_name:'  Asha   K ',lead_dob:'1990-01-01',lead_passport:'p123 45',others:'Ravi K, 1988-02-02, Q1'});
    assert.equal(p.passport,'P123 45');
    assert.match(airPaxNote(p),/Name: Asha K\nDOB: 1990-01-01\nPassport: P123 45\nOther travellers:\nRavi K/);
  });
  test('funnel rows and booked leads', ()=>{
    const rows=airFunnelRows({menu:10,form:6,flights:3});
    assert.deepEqual(rows.slice(0,4).map(r=>[r.step,r.n,r.pct]),[['menu',10,100],['form',6,60],['card',0,0],['flights',3,30]]);
    assert.equal(airIsBookedLead({Stage:'won'}),true);
    assert.equal(airIsBookedLead({Stage:'new',TripStatus:'Ticketed'}),true);
    assert.equal(airIsBookedLead({Stage:'new'}),false);
  });
});

// ── Worker ──────────────────────────────────────────────────────────────────
class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database {
  constructor(){this.db=new DatabaseSync(':memory:');for(const f of ['0069_live_travel_agency','0070_live_travel_client_credentials','0074_live_travel_credentials_reapply','0080_live_travel_poomas','0076_lead_messages'])this.db.exec(readFileSync(new URL(`./migrations/${f}.sql`,import.meta.url),'utf8'));
    for(const col of ['sender_type','sender_email','sender_name'])try{this.db.exec(`ALTER TABLE lead_messages ADD COLUMN ${col} TEXT`);}catch(e){}}
  prepare(sql){return new D1Statement(this.db,sql);}
  async batch(statements){return Promise.all(statements.map(statement=>statement.run()));}
}
async function token(secret,cid=7,email='agent@example.com'){
  const body=btoa(JSON.stringify({cid:String(cid),email,exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
const PHONE='+919800000010';
const futureDate=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
// Fares, a lead, the client row and Chatwoot / Meta capture.
async function harness({lead={},client={},ai=null}={}){
  const DB=new D1Database();
  const env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',GEMINI_API_KEY:'k',AIRINDIA_EXTRA_GAP_MS:0,AIRINDIA_FLOW_DELAY_MS:0};
  const h={env,meta:[],cw:[],gemini:[],date:futureDate(40),fares:null,ai,route:['CCJ','DXB'],searches:[]};
  h.lead={Id:501,ClientId:'7',Phone:PHONE,Name:'Asha K',Stage:'new',ConversationID:'88',...lead};
  h.c={Id:7,industry:'travel',client_name:'ABC Travels',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,lt_fare_options:5,
    chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN',...client};
  const fare=(id,no,price,stops)=>({id,isBookable:true,supplier:'DUFFEL',displayPrice:price,totalFare:price,currency:'INR',airline:no.slice(0,2),airlineName:no.slice(0,2),flightNumber:no,origin:h.route[0],destination:h.route[1],departureTime:`${h.date}T08:00:00`,arrivalTime:`${h.date}T11:00:00`,duration:180,stops});
  h.setFares=(a,b)=>{h.fares=[fare('F-A','AI 6537',a,0),fare('F-B','EK 533',b,1)];};
  h.setRoute=(o,d)=>{h.route=[o,d];h.setFares(25000,21000);};
  h.setFares(25000,21000);
  h.realFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search'){const q=JSON.parse(opts.body||'{}');h.searches.push(q);return Response.json({fares:typeof h.fares==='function'?h.fares(q):h.fares});}
    if(u.includes('generativelanguage.googleapis.com')){
      const body=JSON.parse(opts.body||'{}');const sys=JSON.stringify(body.systemInstruction||body.system_instruction||'');
      h.gemini.push(JSON.stringify(body));
      if(/travel PARTNER, SUPPLIER/.test(sys))return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(h.partnerAi||{partner:false,note:'',entries:[]})}]}}]});
      if(/Translate the following WhatsApp message/.test(sys))return Response.json({candidates:[{content:{parts:[{text:'[ML] translated'}]}}]});
      return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(h.ai||{known:false,answer:'',topic:'',kind:'business',book:false,agent:false})}]}}]});
    }
    if(u.startsWith('https://graph.facebook.com/')){h.meta.push({url:u,body:JSON.parse(opts.body)});return new Response('{"messages":[{"id":"w"}]}');}
    if(u.startsWith('https://cw.test/')){const b=opts.body;let content='';try{content=JSON.parse(b).content||'';}catch(e){content=b?.get?String(b.get('content')||''):'';}h.cw.push(content);return new Response('{"id":1}');}
    if(/\/records\/7(\?|$)/.test(u))return Response.json(h.c);
    if(/\/records\/501(\?|$)/.test(u))return Response.json(h.lead);
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[h.lead],pageInfo:{isLastPage:true}});
    return new Response('{}',{status:404});
  };
  h.done=()=>{globalThis.fetch=h.realFetch;};
  h.session=await token(env.SESSION_SIGNING_KEY);
  h.call=(path,method='GET',body)=>worker.fetch(new Request(`https://worker.test${path}`,{method,headers:{Authorization:`Bearer ${h.session}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env,{});
  assert.equal((await h.call('/live-travel/suppliers','PATCH',{supplier:'poomas',enabled:true,priority:10})).status,200);
  h.state={convId:'88',stage:'new',leadId:501,lead:h.lead,qualAnswers:{}};
  h.say=async(text)=>{const r=await engineHandleAirIndia(env,h.c,7,h.state,PHONE,'',text,'text');if(r?.turn?.deliver)await r.turn.deliver();return r;};
  h.jobs=()=>DB.db.prepare('SELECT kind,due_at,payload_json FROM lt_airindia_jobs ORDER BY kind').all();
  h.dueNow=kind=>DB.db.prepare('UPDATE lt_airindia_jobs SET due_at=? WHERE kind=?').run(Date.now()-1000,kind);
  h.customerWrote=(minsAgo)=>DB.db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts) VALUES (501,7,'user','hi',?)`).run(new Date(Date.now()-minsAgo*60000).toISOString());
  h.toFlights=async()=>{await h.say('AIR:newtrip');return h.say(`CCJ to DXB, ${h.date}, 1 adult`);};
  h.lists=(from=0)=>h.meta.slice(from).map(m=>m.body.interactive).filter(i=>i?.type==='list');
  return h;
}

describe('extras: worker', ()=>{
  test('flights shown → follow-ups and travel-day jobs; 30 min later the fare is checked again and a drop is told', async()=>{
    const h=await harness();
    try{
      await h.toFlights();
      const kinds=h.jobs().map(j=>j.kind);
      for(const k of ['bookcheck','checkin','follow1','follow2','safetrip'])assert.ok(kinds.includes(k),k);
      assert.equal(JSON.parse(h.jobs().find(j=>j.kind==='follow1').payload_json).best,21000);
      // The list carries 🔔 Alert if cheaper.
      const list=h.meta.map(m=>m.body.interactive).filter(i=>i?.type==='list').at(-1);
      assert.equal(list.action.sections[0].rows.at(-1).title,'🔔 Alert if cheaper');
      h.customerWrote(40);
      h.setFares(25000,19000);
      h.dueNow('follow1');
      const m0=h.meta.length,c0=h.cw.length;
      assert.equal(await airRunDueJobs(h.env),1);
      assert.ok(h.cw.slice(c0).some(t=>/^Good news 🎉 CCJ → DXB on .* dropped to INR 19,000 \(was INR 21,000\)\./.test(t)),h.cw.slice(c0).join(' | '));
      assert.equal(h.meta.slice(m0).map(m=>m.body.interactive).filter(i=>i?.type==='list').length,1,'the flights again');
      assert.ok(h.cw.slice(c0).some(t=>/⏰ Follow-up 1 sent/.test(t)));
      assert.ok(!h.jobs().some(j=>j.kind==='follow1'),'once');
    }finally{h.done();}
  });

  test('follow-up waits while the customer is chatting, and stops once they book', async()=>{
    const h=await harness();
    try{
      await h.toFlights();
      h.customerWrote(5);
      h.dueNow('follow1');
      const c0=h.cw.length;
      await airRunDueJobs(h.env);
      assert.equal(h.cw.length,c0,'nothing sent mid-chat');
      assert.ok(h.jobs().find(j=>j.kind==='follow1').due_at>Date.now()+20*60000,'tried again later');
      h.lead.Stage='won';
      h.dueNow('follow1');
      await airRunDueJobs(h.env);
      assert.equal(h.cw.length,c0);
      assert.ok(!h.jobs().some(j=>j.kind==='follow1'));
    }finally{h.done();}
  });

  test('🔔 Alert if cheaper → checked daily; a drop sends the new price and the flights', async()=>{
    const h=await harness({client:{lt_airindia_followups:false}});
    try{
      await h.toFlights();
      const r=await h.say('AIR:alert');
      assert.match(r.turn.text,/^Done 🔔 I'll message you if CCJ → DXB on .* gets cheaper than INR 21,000\.$/);
      assert.ok(h.jobs().some(j=>j.kind==='alert'));
      h.customerWrote(60);
      h.dueNow('alert');
      await airRunDueJobs(h.env);
      assert.ok(h.jobs().find(j=>j.kind==='alert').due_at>Date.now()+3600000,'no drop: checked again tomorrow');
      h.setFares(25000,18000);
      h.dueNow('alert');
      const c0=h.cw.length;
      await airRunDueJobs(h.env);
      assert.ok(h.cw.slice(c0).some(t=>/^🔔 Price drop! CCJ → DXB on .* is now INR 18,000 \(was INR 21,000\)\./.test(t)),h.cw.slice(c0).join(' | '));
      assert.equal(JSON.parse(h.jobs().find(j=>j.kind==='alert').payload_json).best,18000);
    }finally{h.done();}
  });

  test('returning customer: "Same route again?" → the date → the flights for the same travellers', async()=>{
    const h=await harness();
    try{
      h.state.qualAnswers={origin:'CCJ',destination:'DXB',adults:'2',children:'1',infants:'0'};
      let r=await h.say('AIR:book');
      assert.equal(r.turn.text,'Welcome back 👋 Same route again?\nCCJ → DXB · 2 adults, 1 child');
      assert.ok(h.cw.some(t=>/Welcome back 👋 Same route again\?/.test(t)),'sent with its two buttons');
      r=await h.say('AIR:repeat');
      assert.match(r.turn.text,/^Great 👍 When do you travel\?/);
      const d=new Date(`${h.date}T00:00:00Z`).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});
      const m0=h.meta.length;
      await h.say(d);
      assert.match(h.lists(m0)[0]?.body?.text||'',/^2 flights for .*, CCJ → DXB 👇/,'searched straight away — no trip card to confirm');
      assert.ok(!h.meta.slice(m0).some(m=>m.body.interactive?.header?.text==='✈️ Your trip'));
      assert.equal(h.searches.at(-1).adults,2);
      // ✏️ New trip → the normal form, not "Same route?" again.
      r=await h.say('AIR:newtrip');
      assert.doesNotMatch(r.turn.text||'',/Same route/);
    }finally{h.done();}
  });

  test('travel soon / 3+ travellers → 🔥 note for the team', async()=>{
    const h=await harness();
    try{
      await h.say('AIR:newtrip');
      await h.say(`CCJ to DXB, ${futureDate(2)}, 3 adults`);
      assert.ok(h.cw.some(t=>/^🔥 Hot lead — travelling in 2 days · 3 travellers — CCJ → DXB/.test(t)),h.cw.join(' | '));
    }finally{h.done();}
  });

  test('passenger form submitted → note for the team, thank-you to the customer', async()=>{
    const h=await harness();
    try{
      await airFormSubmitted(h.env,h.c,7,{phone:PHONE,convId:'88'},{form_kind:'passengers',lead_name:'Asha K',lead_dob:'1990-01-01',lead_passport:'p1234567',email:'asha@example.com'});
      assert.ok(h.cw.some(t=>/^🧾 Passenger details \(from the WhatsApp form\)\nName: Asha K\nDOB: 1990-01-01\nPassport: P1234567/.test(t)),h.cw.join(' | '));
      assert.ok(h.cw.includes('Thanks 👍 Got the passenger details — our team will send your ticket here.'));
    }finally{h.done();}
  });

  test('passenger form: "always" sends it after the chosen flight; "manual" only when the team tickets', async()=>{
    const h=await harness({client:{lt_airindia_pax_form:'always'}});
    try{
      await h.toFlights();
      await h.say('AIR:fare:0');
      assert.ok(h.meta.some(m=>m.body.interactive?.type==='cta_url'),'Continue booking');
      assert.ok(h.cw.some(t=>/^To issue your ticket, please send for each traveller/.test(t)),'the questions as text (no native form here)');
    }finally{h.done();}
    const m=await harness();
    try{
      await m.toFlights();
      await m.say('AIR:fare:0');
      assert.ok(!m.cw.some(t=>/To issue your ticket/.test(t)),'online checkout: not asked');
    }finally{m.done();}
  });

  test('outside office hours the handover says when the team is back', async()=>{
    const hourNow=Number(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',hour:'numeric',hourCycle:'h23'}).format(new Date()))%24;
    const h=await harness({client:{lt_airindia_office_hours:true,lt_airindia_office_start:(hourNow+2)%24,lt_airindia_office_end:(hourNow+4)%24}});
    try{
      const r=await engineHandleAirIndia(h.env,h.c,7,h.state,PHONE,'','AIR:agent','text');
      assert.match(r.turn.text,/^Sure 👍 Our staff will call you shortly 📞\nOur team is back at .* 🕘/);
    }finally{h.done();}
  });

  test('unanswered questions → report; a saved answer is used by the bot next time', async()=>{
    const h=await harness({client:{lt_airindia_smart_options:false}});
    try{
      await h.say('menu');
      h.ai={known:false,answer:'',topic:'Canton fair',kind:'business',book:false,agent:false};
      const r=await engineHandleAirIndia(h.env,h.c,7,h.state,PHONE,'','Do you arrange Canton fair passes?','text');
      assert.equal(r.silent,true);
      let rep=await (await h.call('/live-travel/airindia/report?days=7')).json();
      assert.equal(rep.funnel[0].step,'menu');
      assert.equal(rep.funnel[0].n,1);
      const q=rep.unanswered.find(x=>x.question==='Do you arrange Canton fair passes?');
      assert.ok(q,JSON.stringify(rep.unanswered));
      assert.equal((await h.call('/live-travel/airindia/unanswered','POST',{id:q.id,answer:''})).status,400);
      assert.equal((await h.call('/live-travel/airindia/unanswered','POST',{id:q.id,answer:'Yes — AED 150 per pass, we arrange it in 2 days.'})).status,200);
      rep=await (await h.call('/live-travel/airindia/report?days=7')).json();
      assert.ok(!rep.unanswered.some(x=>x.id===q.id));
      assert.equal(rep.answered[0].answer,'Yes — AED 150 per pass, we arrange it in 2 days.');
      h.gemini.length=0;
      await engineHandleAirIndia(h.env,h.c,7,h.state,PHONE,'','Canton fair pass price?','text');
      assert.ok(h.gemini.some(b=>b.includes('AED 150 per pass')),'the team answer is in the prompt');
    }finally{h.done();}
  });

  test('booked trip: check-in reminder the day before — outside the 24-hour window it goes to the team, or the template', async()=>{
    const h=await harness();
    try{
      await h.toFlights();
      h.lead.Stage='won';
      h.dueNow('checkin');
      let c0=h.cw.length;
      await airRunDueJobs(h.env);
      assert.ok(h.cw.slice(c0).some(t=>/^⏰ Not sent — the customer is outside WhatsApp's 24-hour window and no template is set/.test(t)&&/Reminder: your flight/.test(t)),h.cw.slice(c0).join(' | '));
      // With the template saved: sent by template.
      h.c.lt_airindia_template='trip_update_v1';
      await h.toFlights();
      h.dueNow('checkin');
      const m0=h.meta.length;
      await airRunDueJobs(h.env);
      const tpl=h.meta.slice(m0).find(m=>m.body.type==='template');
      assert.equal(tpl.body.template.name,'trip_update_v1');
      assert.deepEqual(tpl.body.template.components[0].parameters.map(p=>p.text).slice(0,1),['Asha']);
      assert.match(tpl.body.template.components[0].parameters[1].text,/^✈️ Reminder: your flight CCJ → DXB is tomorrow\./);
    }finally{h.done();}
  });

  test('a customer writing in Malayalam gets the menu in Malayalam', async()=>{
    const h=await harness();
    try{
      await h.say('ഹലോ');
      const menu=h.meta.map(m=>m.body.interactive).filter(Boolean).at(-1);
      assert.equal(menu.body.text,'[ML] translated');
    }finally{h.done();}
  });

  test('an English-typing customer on a Malayalam account stays in English; taps keep the last language', async()=>{
    const h=await harness({client:{language:'ml'}});
    try{
      await h.say('menu');
      assert.notEqual(h.meta.map(m=>m.body.interactive).filter(Boolean).at(-1).body.text,'[ML] translated');
      await h.say('ഹലോ');
      await h.say('AIR:menu');
      assert.equal(h.meta.map(m=>m.body.interactive).filter(Boolean).at(-1).body.text,'[ML] translated');
    }finally{h.done();}
  });

  test('settings: extras save and bad values are refused', async()=>{
    const h=await harness();
    try{
      let r=await h.call('/live-travel/travel-settings','PUT',{lt_airindia_followups:false,lt_airindia_pax_form:'always',lt_airindia_office_start:8});
      const d=await r.json();
      assert.equal(r.status,200,JSON.stringify(d));
      assert.equal(d.lt_airindia_followups,false);
      assert.equal(d.lt_airindia_pax_form,'always');
      assert.equal(d.lt_airindia_office_start,8);
      assert.equal((await h.call('/live-travel/travel-settings','PUT',{lt_airindia_followups:'no'})).status,400);
      assert.equal((await h.call('/live-travel/travel-settings','PUT',{lt_airindia_pax_form:'sometimes'})).status,400);
      assert.equal((await h.call('/live-travel/travel-settings','PUT',{lt_airindia_office_end:25})).status,400);
    }finally{h.done();}
  });
});

// ── Partners, staff active, hand-back, dates ───────────────────────────────
import { airLooksPartnerTalk, airParsePartnerReply, airPartnerNoteText, airLedgerLine, airParseDate, airQuietHours } from './airindia-flow.js';
import { airTrackStaffOutgoing } from './worker.js';
const SIMI_1='Ready payment aanu';
const SIMI_2='GSLA  കുറച്ചു എമൗണ്ട് ഉണ്ടായിരുന്നുള്ളൂ 14300 സംതിങ് 14031 ഞാൻ എടുത്തത്. ഇത് റെഡി പേയ്മെൻറ് ആണ് ഇനി എടുക്കുകയാണെങ്കിൽ റെഡി പേയ്മെൻറ് എടുക്കുള്ളൂ മിനിയാന്ന് ഞാൻ എടുത്ത ടിക്കറ്റിന്റെ ക്യാഷ് ഇന്നലെ വരേണ്ടതായിരുന്നു ബാങ്ക് ട്രാൻസ്ഫർ പറ്റിയില്ല നാളെ തിങ്കളാഴ്ച അല്ലേ ഇൻഷാ അള്ളാ നാളെ ക്യാഷും കിട്ടും ഇന്നലെ മിനിയാന്ന് അഞ്ച് ടിക്കറ്റ് എടുത്ത അഞ്ചിന്റെ കിട്ടും';
const SIMI_AI={partner:true,note:'Bank transfer failed, cash expected Monday for 5 tickets; ready payment only from now',entries:[{item:'5 tickets',tickets:5,amount:14031,currency:'INR',status:'expected',due:'2026-12-07'}]};

describe('partners & staff: pure helpers', ()=>{
  test('payment / settlement talk is spotted; a customer\'s trip is not', ()=>{
    assert.equal(airLooksPartnerTalk(SIMI_1),true);
    assert.equal(airLooksPartnerTalk(SIMI_2),true);
    assert.equal(airLooksPartnerTalk('Bank transfer done for 3 tickets'),true);
    for(const t of ['Dxb to Del , 3 adult , 2 child','10 / 7/ 2027','how much is the ticket to dubai','I will pay by card'])assert.equal(airLooksPartnerTalk(t),false,t);
  });
  test('the AI reply, the team note and a ledger line', ()=>{
    const r=airParsePartnerReply('```json\n'+JSON.stringify({...SIMI_AI,entries:[...SIMI_AI.entries,{item:'',amount:'abc'},{item:'x',status:'weird',due:'Monday'}]})+'\n```');
    assert.equal(r.partner,true);
    assert.equal(r.entries.length,2);
    assert.deepEqual(r.entries[1],{item:'x',tickets:0,amount:0,currency:'',status:'pending',due:''});
    assert.equal(airPartnerNoteText('Simi',r.note),'💰 Payment update from Simi: Bank transfer failed, cash expected Monday for 5 tickets; ready payment only from now');
    assert.match(airPartnerNoteText('Simi','x',{suggested:true}),/\/partner.*\/customer/s);
    assert.equal(airLedgerLine(r.entries[0]),'5 tickets · INR 14,031 · expected Mon 7 Dec');
    assert.equal(airParsePartnerReply('nope'),null);
  });
  test('dates with spaces; quiet hours', ()=>{
    const today=new Date('2026-12-06T10:00:00Z');
    assert.equal(airParseDate('10 / 7/ 2027',today),'2027-07-10');
    assert.equal(airParseDate('10 - 7 - 27',today),'2027-07-10');
    assert.equal(airQuietHours(''),2);assert.equal(airQuietHours(0.5),0.5);assert.equal(airQuietHours(100),2);
  });
  test('only part of the details → the next reply adds to it', ()=>{
    const today=new Date('2026-12-06T10:00:00Z');
    const p=airDecide({step:'form'},'Dxb to Del , 3 adult , 2 child',{today}).details;
    let d=airDecide({step:'form',partial:p},'10 / 7/ 2027',{today});
    assert.deepEqual([d.details.origin,d.details.destination,d.details.date,d.details.adults,d.details.children],['DXB','DEL','2027-07-10',3,2]);
    d=airDecide({step:'form',partial:{...p,date:'2027-07-10',adults:1}},'3 adults',{today});
    assert.equal(d.details.adults,3);assert.equal(d.details.date,'2027-07-10');
    assert.equal(airDecide({step:'form',partial:p},'what is the baggage?',{today}).type,'ai');
  });
});

describe('partners & staff: worker', ()=>{
  test('a supplier\'s payment message → no flow, a note, a ledger entry to approve; quiet until a person decides', async()=>{
    const h=await harness();
    try{
      h.partnerAi=SIMI_AI;
      await h.say('AIR:book');
      const c0=h.cw.length,m0=h.meta.length;
      let r=await h.say(SIMI_1);
      assert.deepEqual(r,{silent:true,reason:'partner'});
      assert.equal(h.meta.length,m0,'nothing sent to them');
      assert.ok(h.cw.slice(c0).some(t=>/^💰 Payment update from Asha K: Bank transfer failed.*\n🤝 Looks like a partner/.test(t)),h.cw.slice(c0).join(' | '));
      r=await h.say(SIMI_2);
      assert.deepEqual(r,{silent:true,reason:'partner'},'still quiet while waiting for a person');
      let list=await (await h.call('/live-travel/airindia/partners')).json();
      assert.deepEqual(list.partners.map(p=>[p.phone,p.status,p.name]),[['919800000010','suggested','Asha K']]);
      assert.equal(list.ledger.length,2);
      assert.deepEqual([list.ledger[0].item,list.ledger[0].amount,list.ledger[0].status,list.ledger[0].review],['5 tickets',14031,'expected','review']);
      // A person approves the entry, then marks it paid; the other is dismissed.
      assert.equal((await h.call('/live-travel/airindia/ledger','POST',{id:list.ledger[0].id,review:'ok'})).status,200);
      assert.equal((await h.call('/live-travel/airindia/ledger','POST',{id:list.ledger[0].id,status:'paid'})).status,200);
      assert.equal((await h.call('/live-travel/airindia/ledger','POST',{id:list.ledger[1].id,review:'dismiss'})).status,200);
      assert.equal((await h.call('/live-travel/airindia/ledger','POST',{id:list.ledger[1].id,status:'later'})).status,400);
      assert.equal((await h.call('/live-travel/airindia/ledger','POST',{phone:PHONE,item:'Visa x2',amount:900,currency:'aed',status:'pending'})).status,200);
      list=await (await h.call('/live-travel/airindia/partners')).json();
      assert.deepEqual(list.ledger.map(e=>[e.item,e.status,e.review]),[['Visa x2','pending','ok'],['5 tickets','paid','ok']]);
      // Not a partner after all → the bot is back.
      assert.equal((await h.call('/live-travel/airindia/partners','POST',{phone:PHONE,status:'customer'})).status,200);
      r=await h.say('menu');
      assert.ok(r.turn,'the bot replies again');
      assert.equal((await (await h.call('/live-travel/airindia/partners')).json()).partners.length,0);
      assert.equal((await h.call('/live-travel/airindia/partners','POST',{phone:'12',status:'partner'})).status,400);
    }finally{h.done();}
  });

  test('a confirmed partner: never the flow, no follow-ups; a plain message costs no AI call', async()=>{
    const h=await harness();
    try{
      await h.toFlights();
      assert.ok(h.jobs().length);
      assert.equal((await h.call('/live-travel/airindia/partners','POST',{phone:PHONE,status:'partner',name:'Simi'})).status,200);
      assert.equal(h.jobs().length,0,'customer jobs cancelled');
      const g0=h.gemini.length,c0=h.cw.length;
      assert.deepEqual(await h.say('ok bro'),{silent:true,reason:'partner'});
      assert.equal(h.gemini.length,g0);
      assert.equal(h.cw.length,c0,'no note for small talk');
      h.partnerAi=SIMI_AI;
      await h.say(SIMI_2);
      assert.ok(h.cw.slice(c0).some(t=>t.startsWith('💰 Payment update from Asha K: Bank transfer failed')));
      assert.ok(!h.cw.slice(c0).some(t=>/Looks like a partner/.test(t)));
    }finally{h.done();}
  });

  test('an ordinary customer message never goes to the partner check', async()=>{
    const h=await harness();
    try{
      h.partnerAi={partner:true,note:'x',entries:[]};
      const r=await h.say('AIR:book');
      assert.ok(r.turn);
      await h.say(`CCJ to DXB, ${h.date}, 1 adult`);
      assert.equal((await (await h.call('/live-travel/airindia/partners')).json()).partners.length,0);
    }finally{h.done();}
  });

  test('staff active: a teammate\'s message (any kind) keeps the bot quiet for the set hours; hand back ends it and answers the waiting message', async()=>{
    const h=await harness({client:{lt_airindia_staff_quiet_hours:2}});
    try{
      await h.say('AIR:book');
      // A voice note from the WhatsApp Business app (no Chatwoot sender).
      await airTrackStaffOutgoing(h.env,h.c,7,{message_type:'outgoing',private:false,conversation:{id:88},content:'',attachments:[{file_type:'audio',data_url:'https://x/v.ogg'}]});
      let r=await h.say('Dxb to Del, 10 july, 3 adult, 2 kid');
      assert.deepEqual(r,{silent:true,reason:'staff-active'});
      // Hand back to bot → the customer's waiting message gets its reply.
      h.env.DB.db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts) VALUES (501,7,'user',?,?)`).run(`CCJ to DXB, ${h.date}, 3 adults, 2 kids`,new Date().toISOString());
      const m0=h.meta.length;
      assert.equal((await h.call('/chat/handover','POST',{lead_id:501,takeover:false})).status,200);
      assert.match(h.lists(m0)[0]?.body?.text||'',/flights for .*CCJ → DXB/,'the fares for the waiting message');
      // Quiet hours switched off: a teammate message changes nothing.
      const h2=await harness({client:{lt_airindia_staff_quiet:false}});
      try{
        h2.env.DB.db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type) VALUES (501,7,'assistant','Saheer here',?,'agent')`).run(new Date().toISOString());
        assert.ok((await h2.say('AIR:book')).turn);
      }finally{h2.done();}
    }finally{h.done();}
  });

  test('staff active: a Chats / typed reply counts; an old one (past the quiet hours) does not; the bot\'s own echo does not', async()=>{
    const h=await harness({client:{lt_airindia_staff_quiet_hours:1}});
    try{
      h.env.DB.db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type) VALUES (501,7,'assistant','Saheer here',?,'agent')`).run(new Date(Date.now()-90*60000).toISOString());
      assert.ok((await h.say('AIR:book')).turn,'90 min ago, quiet hours 1 → the bot replies');
      h.env.DB.db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type) VALUES (501,7,'assistant','Saheer again',?,'agent')`).run(new Date(Date.now()-20*60000).toISOString());
      assert.deepEqual(await h.say('AIR:book'),{silent:true,reason:'staff-active'});
      // The token's own user sending a photo is not counted (it may be the bot's catalogue).
      const h2=await harness();
      try{
        const realF=globalThis.fetch;
        globalThis.fetch=async(u,o)=>String(u).endsWith('/api/v1/profile')?Response.json({id:5}):realF(u,o);
        await airTrackStaffOutgoing(h2.env,h2.c,7,{message_type:'outgoing',private:false,conversation:{id:88},sender:{id:5,type:'user'},content:'',attachments:[{file_type:'image'}]});
        assert.ok((await h2.say('AIR:book')).turn);
        await airTrackStaffOutgoing(h2.env,h2.c,7,{message_type:'outgoing',private:false,conversation:{id:88},sender:{id:9,type:'user'},content:'',attachments:[{file_type:'image'}]});
        assert.deepEqual(await h2.say('AIR:book'),{silent:true,reason:'staff-active'},'another teammate\'s photo counts');
        globalThis.fetch=realF;
      }finally{h2.done();}
    }finally{h.done();}
  });

  test('"DXB to DEL, 3 adults, 2 children" → the date only → the fares; two messages in a row get one nudge', async()=>{
    const h=await harness();
    h.setRoute('DXB','DEL');
    try{
      await h.say('AIR:book');
      let r=await h.say('Dxb to Del , 3 adult , 2 child');
      assert.equal(r.turn.text,"Dubai (DXB) → New Delhi (DEL), nice 👍\nWhich date are you travelling? (and the return date if it's a round trip 🙂)");
      const [y,m,d]=h.date.split('-');
      const m1=h.meta.length;
      r=await h.say(`${+d} / ${+m}/ ${y}`);
      assert.match(h.lists(m1)[0]?.body?.text||'',/flights for .*, DXB → DEL 👇/);
      assert.deepEqual([h.searches.at(-1).adults,h.searches.at(-1).children],[3,2]);
      // At the flight list: two off-topic messages within a minute → one nudge.
      h.ai={known:false,answer:'',topic:'',kind:'personal',book:false,agent:false};
      const m0=h.meta.length,c0=h.cw.length;
      await h.say('AIR:book');await h.say('CCJ to DXB');
      r=await h.say('haha ok');
      r=await h.say('my brother says hi');
      assert.deepEqual(r,{silent:true,reason:'nudged'});
    }finally{h.done();}
  });

  test('settings: quiet hours validated', async()=>{
    const h=await harness();
    try{
      assert.equal((await h.call('/live-travel/travel-settings','PUT',{lt_airindia_staff_quiet_hours:0})).status,400);
      assert.equal((await h.call('/live-travel/travel-settings','PUT',{lt_airindia_staff_quiet_hours:'2'})).status,400);
      const r=await h.call('/live-travel/travel-settings','PUT',{lt_airindia_staff_quiet_hours:4,lt_airindia_partners:false});
      assert.equal(r.status,200);
      const j=await r.json();
      assert.equal((j.data||j).lt_airindia_staff_quiet_hours,4);
    }finally{h.done();}
  });
});

// ── Remembering what was said; answering about the flights shown ────────────
import { airParseSlots, airAskFor, airOffersAnswer } from './airindia-flow.js';
describe('memory: pure helpers', ()=>{
  const today=new Date('2026-12-06T10:00:00Z');
  const isPlace=v=>/^(georgia|dubai|kochi|abu dhabi|uae|tbilisi|kutaisi)$/i.test(v);
  test('one side of a trip, dates and travellers are read; ordinary words are not places', ()=>{
    assert.deepEqual(airParseSlots('Can you please book me a ticket for the Georgia',today,isPlace),{destination:'Georgia'});
    assert.deepEqual(airParseSlots('from Abu Dhabi on 25 dec, 2 adults',today,isPlace),{origin:'Abu Dhabi',date:'2026-12-25',adults:2});
    assert.deepEqual(airParseSlots('ticket for my son',today,isPlace),{});
    assert.deepEqual(airParseSlots('AUH to KUT please',today,isPlace),{origin:'AUH',destination:'KUT'});
  });
  test('the reply builds on what is known', ()=>{
    let d=airDecide({step:'menu'},'Can you please book me a ticket for the Georgia',{today,isPlace});
    assert.deepEqual(d,{type:'slots',partial:{destination:'Georgia'}});
    d=airDecide(null,'Can you please book me a ticket for the Georgia',{today,isPlace});
    assert.deepEqual(d,{type:'slots',partial:{destination:'Georgia'}},'a brand-new chat too');
    d=airDecide({step:'form',partial:{destination:'Georgia'}},'Abu Dhabi',{today,isPlace});
    assert.deepEqual(d,{type:'details',details:{adults:1,children:0,infants:0,destination:'Georgia',origin:'Abu Dhabi'}});
    d=airDecide({step:'form',partial:{destination:'UAE',origin:'COK'}},'Dubai',{today,isPlace,isCountry:v=>v==='UAE'});
    assert.equal(d.details.destination,'Dubai');
  });
  test('human questions: only what is missing', ()=>{
    assert.equal(airAskFor({destination:'Georgia'},{label:v=>v+' (Tbilisi)'}),"Sure ✈️ Georgia (Tbilisi) it is!\nWhere are you flying from, and on which date? (and the return date if it's a round trip 🙂)");
    assert.equal(airAskFor({origin:'AUH',destination:'TBS',date:''}),"AUH → TBS, nice 👍\nWhich date are you travelling? (and the return date if it's a round trip 🙂)");
    assert.equal(airAskFor({origin:'COK',destination:'UAE',date:'2026-12-25'},{pick:{side:'destination',name:'UAE',cities:['Dubai','Abu Dhabi','Sharjah']}}),'Sure ✈️ From COK on 25 Dec.\nWhich city in UAE — Dubai, Abu Dhabi or Sharjah?');
    assert.equal(airAskFor({date:'2026-12-25'}),"Got it — 25 Dec 👍\nWhere from and where to?");
  });
  test('questions about the flights shown', ()=>{
    const offers=[{flightNumber:'Air Arabia Abu Dhabi 714',departureTime:'2026-12-25T09:05:00',total:10192,currency:'AED',stops:0,duration:240},{flightNumber:'Pegasus 407',departureTime:'2026-12-25T03:55:00',total:11918,currency:'AED',stops:1,duration:620}];
    const f={origin:'AUH',destination:'TBS',date:'2026-12-25'},money=(n,c)=>`${c} ${n.toLocaleString('en-IN')}`;
    const st={step:'flights',details:{...f,adults:1,children:0,infants:0},offers};
    assert.deepEqual(airDecide(st,'There’s no cheapest flight?',{today}),{type:'refine',mode:'cheaper'});
    assert.deepEqual(airDecide(st,'non-stop?',{today}),{type:'offers_q'});
    assert.equal(airOffersAnswer(offers,f,'There’s no cheapest flight?',{money}),"The cheapest for 25 Dec is no. 1 — Air Arabia Abu Dhabi 714 at 09:05, AED 10,192, and it's non-stop too 👍\nI can't go lower than that for this date — send me another date to compare, or tap 🔔 to get a message if it drops.");
    assert.match(airOffersAnswer(offers,f,'any morning flight?',{money}),/^The earliest is no\. 2 — Pegasus 407 at 03:55/);
    assert.match(airOffersAnswer(offers,f,'direct flight?',{money}),/^Yes 👍 no\. 1 — Air Arabia Abu Dhabi 714 at 09:05, AED 10,192 is non-stop\./);
    assert.match(airOffersAnswer(offers,f,'what is the quickest',{money}),/^The quickest is no\. 1 .* \(4h 0m\)\./);
    // A new date for the same trip → searched again; "2 adults" → the same trip for 2.
    assert.deepEqual(airDecide(st,'26 dec?',{today}).details,{...st.details,date:'2026-12-26'});
    assert.equal(airDecide(st,'2 adults',{today}).details.adults,2);
  });
});
describe('memory: worker', ()=>{
  test('"a ticket for the Georgia" → asks only where from and when; "Abu Dhabi, 25 Dec" → the fares', async()=>{
    const h=await harness();
    h.setRoute('AUH','TBS');
    try{
      let r=await h.say('Can you please book me a ticket for the Georgia');
      assert.equal(r.turn.text,"Sure ✈️ Georgia (Tbilisi) it is!\nWhere are you flying from, and on which date? (and the return date if it's a round trip 🙂)");
      const m0=h.meta.length;
      r=await h.say(`Abu Dhabi, ${h.date.split('-').reverse().join('/')}`);
      assert.match(h.lists(m0)[0]?.body?.text||'',/flights for .*, AUH → TBS 👇/);
    }finally{h.done();}
  });
  test('"There\'s no cheapest flight?" at the flight list → the answer and the list again, never the details question', async()=>{
    const h=await harness();
    try{
      await h.toFlights();
      const m0=h.meta.length;
      const r=await h.say('There’s no cheapest flight?');
      assert.match(r.turn.text,/^The lowest for .* is EK 533 at 08:00 — INR 21,000\.\n\nNearby dates aren't cheaper either/);
      const list=h.lists(m0);
      assert.equal(list.length,1);
      assert.equal(list[0].body.text,r.turn.text);
      // A different date → the same trip searched again.
      const d2=futureDate(41);
      const m1=h.meta.length;
      await h.say(d2.split('-').reverse().join('/'));
      assert.match(h.lists(m1)[0]?.body?.text||'',new RegExp(`flights for ${Number(d2.slice(8))} `));
    }finally{h.done();}
  });
  test('a country with several airports → which city', async()=>{
    const h=await harness();
    h.setRoute('COK','DXB');
    try{
      let r=await h.say(`Kochi to UAE ${h.date.split('-').reverse().join('/')}`);
      assert.match(r.turn.text,/^Sure ✈️ From Kochi(?: \(COK\))? on .*\.\nWhich city in UAE — Dubai, Abu Dhabi, Sharjah or /);
      const m0=h.meta.length;
      await h.say('Dubai');
      assert.match(h.lists(m0)[0]?.body?.text||'',/COK → DXB 👇/);
    }finally{h.done();}
  });
});

describe('see more flights', ()=>{
  test('under the fares: a "See more flights" button to the booking portal with the same search; off → none', async()=>{
    const h=await harness({client:{lt_airindia_portal_url:'https://book.abc.test/flights'}});
    try{
      const m0=h.meta.length;
      await h.toFlights();
      const sent=h.meta.slice(m0).map(m=>m.body.interactive).filter(Boolean);
      const li=sent.findIndex(i=>i.type==='list'),more=sent.findIndex(i=>i.type==='cta_url'&&i.action.parameters.display_text==='See more flights');
      assert.ok(li>=0&&more===li+1,'right under the fares');
      assert.equal(sent[more].action.parameters.url,`https://book.abc.test/flights?origin=CCJ&destination=DXB&date=${h.date}&adults=1&children=0&infants=0&source=whatsapp`);
      assert.match(sent[more].body.text,/^Want to see all flights for CCJ → DXB on .*\? Tap below 👇$/);
    }finally{h.done();}
    const h2=await harness({client:{lt_airindia_portal_url:'https://book.abc.test/flights',lt_airindia_see_more:false}});
    try{
      const m0=h2.meta.length;
      await h2.toFlights();
      assert.ok(!h2.meta.slice(m0).some(m=>m.body.interactive?.action?.parameters?.display_text==='See more flights'));
    }finally{h2.done();}
  });
});

// ── After the fares: "cheaper?", "other dates?", "another airline?" — the same trip searched again ──
import { airRefineAsk, airRefineText, airShiftTrip, airNearDates, airAirlineIn } from './airindia-flow.js';
describe('refine: pure helpers', ()=>{
  const today=new Date('2026-12-06T10:00:00Z');
  const f={origin:'COK',destination:'DXB',date:'2026-12-25',returnDate:'2027-01-02',adults:2,children:1,infants:0};
  test('what the customer wants changed', ()=>{
    assert.deepEqual(airRefineAsk('any cheaper option?'),{mode:'cheaper'});
    assert.deepEqual(airRefineAsk('price is too high'),{mode:'cheaper'});
    assert.deepEqual(airRefineAsk('is there any other dates'),{mode:'dates'});
    assert.deepEqual(airRefineAsk('I am flexible'),{mode:'dates'});
    assert.deepEqual(airRefineAsk('another airline?'),{mode:'more',otherAirline:true});
    assert.deepEqual(airRefineAsk('different provider pls'),{mode:'more',otherAirline:true});
    assert.deepEqual(airRefineAsk('any other flights'),{mode:'more',otherAirline:false});
    assert.deepEqual(airRefineAsk('Indigo available?'),{mode:'airline',airline:{name:'Indigo',code:'6E'}});
    assert.equal(airAirlineIn('air india express?').code,'IX');
    assert.deepEqual(airRefineAsk('what about next day'),{mode:'shift',days:1});
    assert.deepEqual(airRefineAsk('one day before?'),{mode:'shift',days:-1});
    assert.equal(airRefineAsk('ok thanks'),null);
  });
  test('at the flight list: never the route or travellers asked again', ()=>{
    const st={step:'flights',details:f,offers:[{flightNumber:'EK 533',total:900,currency:'AED'}]};
    assert.deepEqual(airDecide(st,'any cheaper?',{today}),{type:'refine',mode:'cheaper'});
    assert.deepEqual(airDecide(st,'other dates?',{today}),{type:'refine',mode:'dates'});
    assert.deepEqual(airDecide(st,'flydubai?',{today}),{type:'refine',mode:'airline',airline:{name:'Flydubai',code:'FZ'}});
    // The day after: the return moves too (same trip length); travellers kept.
    assert.deepEqual(airDecide(st,'next day?',{today}),{type:'details',details:{...f,date:'2026-12-26',returnDate:'2027-01-03'}});
    assert.deepEqual(airDecide(st,'AIR:date:2026-12-23',{today}),{type:'details',details:airShiftTrip(f,-2)});
    assert.deepEqual(airNearDates({date:'2026-12-07'},today,2),['2026-12-06','2026-12-08','2026-12-09'],'never a past date');
  });
  test('the replies', ()=>{
    const money=(n,c)=>`${c} ${n}`,o=(no,total)=>({flightNumber:no,departureTime:'2026-12-25T09:00:00',arrivalTime:'2026-12-25T12:00:00',total,currency:'AED',stops:0});
    const shown=[o('EK 533',900)];
    assert.equal(airRefineText({mode:'cheaper',offers:[o('FZ 432',700)],days:[]},f,shown,{money}),'Found cheaper ones for 25 Dec 👇\n\n1. FZ 432 · 09:00–12:00 · Non-stop · AED 700\n\nWhich one should I book?');
    assert.equal(airRefineText({mode:'cheaper',offers:shown,same:true,days:[{date:'2026-12-24',count:3,best:o('G9 1',650)},{date:'2026-12-26',count:2,best:o('EK 1',950)}]},f,shown,{money}),
      'The lowest for 25 Dec is EK 533 at 09:00 — AED 900, non-stop.\n\n💡 Cheaper on other days:\n• Thu 24 Dec — from AED 650\n\nTap a date to see its flights 👇');
    assert.match(airRefineText({mode:'airline',airline:{name:'Indigo',code:'6E'},offers:[],same:true,days:[]},f,shown,{money}),/^No Indigo flights on 25 Dec for COK → DXB, sorry 🙏/);
    assert.match(airRefineText({mode:'more',otherAirline:true,offers:[o('FZ 432',950)],days:[]},f,shown,{money}),/^Other airlines for 25 Dec, COK → DXB 👇\n\n1\. FZ 432/);
    assert.match(airRefineText({mode:'dates',offers:shown,same:true,days:[{date:'2026-12-27',count:1,best:o('X',800)}]},f,shown,{money}),/^Fares around 25 Dec for COK → DXB 👇\n\(25 Dec is from AED 900\)\n• Sun 27 Dec — from AED 800\n\nTap a date/);
  });
});
describe('refine: worker', ()=>{
  // Fares that depend on the date asked: a cheaper flydubai the day before, Emirates every day.
  const byDate=h=>q=>{
    const date=q.departureDate||h.date,cheap=date<h.date;
    const mk=(id,no,price,stops)=>({id:`${id}-${date}`,isBookable:true,supplier:'DUFFEL',displayPrice:price,totalFare:price,currency:'INR',airline:no.slice(0,2),airlineName:no.slice(0,2),flightNumber:no,origin:'CCJ',destination:'DXB',departureTime:`${date}T08:00:00`,arrivalTime:`${date}T11:00:00`,duration:180,stops});
    return [mk('A','AI 6537',25000,0),mk('B','EK 533',21000,1),mk('C','6E 1401',30000,0),...(cheap?[mk('D','FZ 432',15000,0)]:[])];
  };
  test('"any cheaper?" → the lowest today and the cheaper days to tap; the route and travellers are never asked', async()=>{
    const h=await harness({client:{lt_fare_options:2}});
    try{
      h.fares=byDate(h);
      await h.toFlights();
      const n0=h.searches.length,m0=h.meta.length;
      const r=await h.say('any cheaper?');
      assert.ok(h.searches.length>n0+1,'today and nearby days searched');
      assert.ok(h.searches.slice(n0).every(q=>q.origin==='CCJ'&&q.destination==='DXB'&&q.adults===1),'same trip');
      // Shown: AI 6537 and 6E 1401 (two, one per airline) → the cheaper Emirates that day, and cheaper days.
      assert.match(r.turn.text,/^Found cheaper ones for .* 👇\n\n1\. EK 533 · 08:00–11:00 · 1 stop · INR 21,000\n\n💡 Cheaper on other days:\n• .* — from INR 15,000/);
      assert.match(r.turn.text,/Which one should I book\? Or tap a date 👇$/);
      assert.doesNotMatch(r.turn.text,/Where are you flying from|which date/i);
      const list=h.lists(m0)[0];
      assert.deepEqual(list.action.sections.map(s=>s.title),['Flights','Other dates']);
      const tap=list.action.sections[1].rows[0].id;
      assert.match(tap,/^AIR:date:\d{4}-\d{2}-\d{2}$/);
      // Tapping a day → that day's flights at once (flydubai is cheaper there).
      const m1=h.meta.length;
      await h.say(tap);
      assert.match(h.lists(m1)[0].body.text,/FZ 432 .* INR 15,000/);
    }finally{h.done();}
  });
  test('"another airline?" → flights not shown yet; "Indigo?" → Indigo only; "other dates?" → a date list', async()=>{
    const h=await harness({client:{lt_fare_options:2}});
    try{
      h.fares=byDate(h);
      await h.toFlights();
      let r=await h.say('any other airline?');
      assert.match(r.turn.text,/^Other airlines for .*, CCJ → DXB 👇\n\n1\. EK 533 /);
      r=await h.say('indigo?');
      assert.match(r.turn.text,/^Indigo on .*\n\n1\. 6E 1401 /);
      r=await h.say('Emirates?');
      assert.match(r.turn.text,/^Emirates on .*\n\n1\. EK 533 /);
      r=await h.say('air india express?');
      assert.match(r.turn.text,/^No Air India Express flights on /);
      const m0=h.meta.length;
      r=await h.say('other dates?');
      assert.match(r.turn.text,/^Fares around .* for CCJ → DXB 👇/);
      assert.ok(h.lists(m0)[0].action.sections.some(s=>s.title==='Other dates'));
      // A flight from the latest list is still bookable by tap.
      r=await h.say('AIR:fare:0');
      assert.match(r.turn.text,/^Great choice 👍/);
    }finally{h.done();}
  });
});

// ── Flight messages are never missed ────────────────────────────────────────
describe('flight queries without the word flight, misspelt or in Manglish', ()=>{
  // Each in a chat that is already open (it saw the menu), with an AI that has no answer.
  const reads=async(list,{open=true}={})=>{
    const h=await harness(),out={};
    try{
      for(const text of list){
        h.env.DB.db.exec('DROP TABLE IF EXISTS lt_airindia_state');
        if(open) await h.say('menu');
        const r=await h.say(text);
        const row=h.env.DB.db.prepare('SELECT state_json FROM lt_airindia_state').get();
        const st=JSON.parse(row?.state_json||'{}'),f=st.details||st.partial||{};
        out[text]={reply:r?.turn?.text||'',silent:!!r?.silent,trip:`${f.origin||'?'}>${f.destination||'?'}`,date:f.date||'',step:st.step};
      }
    }finally{h.done();}
    return out;
  };
  test('a route is read whatever way it is typed', async()=>{
    const want={'Dubai to Kochi':'Dubai>Kochi','Dubai to kochi rate?':'Dubai>Kochi','Dubai to Kochi how much':'Dubai>Kochi','kochi dubai ticket':'Kochi>Dubai','kochi dubai rate':'Kochi>Dubai',
      'one way kochi dubai':'Kochi>Dubai','calicut il ninnu dubai lekku':'Calicut>Dubai','abu dhabi ninnu kochi ticket ethra':'Abu Dhabi>Kochi','to Dubai from Kochi ticket':'Kochi>Dubai',
      'cok to dxb tkt rate':'COK>DXB','I NEED TICKET FOR KOCHI TO DUBAI':'KOCHI>DUBAI'};
    const got=await reads(Object.keys(want));
    for(const [t,trip] of Object.entries(want)){
      assert.equal(got[t].silent,false,t);assert.equal(got[t].trip.toLowerCase(),trip.toLowerCase(),t);assert.match(got[t].reply,/Which date/,t);
    }
  });
  test('route and date → searched straight away', async()=>{
    const d=futureDate(40).split('-').reverse().join('/');
    const tom=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(Date.now()+86400000));
    const want=[[`Kochi Dubai ${d}`,'COK','DXB',futureDate(40)],[`COK DXB ${d}`,'COK','DXB',futureDate(40)],[`cok-dxb ${d} 2 pax`,'COK','DXB',futureDate(40)],
      [`seat available ${d} calicut to dubai?`,'CCJ','DXB',futureDate(40)],['dubai to kochi tomorrow','DXB','COK',tom]];
    const h=await harness();
    try{
      for(const [t,o,dest,date] of want){
        h.env.DB.db.exec('DROP TABLE IF EXISTS lt_airindia_state');h.searches.length=0;
        await h.say('menu');await h.say(t);
        const q=h.searches[0]||{};
        assert.equal(q.origin,o,t);assert.equal(q.destination,dest,t);assert.ok(JSON.stringify(q).includes(date),`${t}: ${JSON.stringify(q)}`);
      }
    }finally{h.done();}
  });
  test('one place: the rest is asked, in an open chat and as the first message', async()=>{
    const list=['I want to go to Dubai','Dubai rate','how much to dubai','any seat to Dubai','tkt to dubai','flght to dubai','Fly to Dubai','dubaiyilekk ticket ethraya','ദുബായ് ടിക്കറ്റ് എത്ര'];
    for(const open of [true,false]){
      const got=await reads(list,{open});
      for(const t of list){
        assert.match(got[t].reply,/[\u0D00-\u0D7F]/.test(t)?/^\[ML\] translated/:/Where are you flying from/,`${t} (open: ${open}) ${JSON.stringify(got[t])}`);
        assert.match(got[t].trip,/^\?>Dubai$/i,t);
      }
    }
  });
  test('other messages are not turned into a flight search', async()=>{
    const got=await reads(['Dubai office address?','baggage Kochi to Dubai?','Dubai UAE','I will call you tomorrow','my cousin lives in Dubai','can you send the documents','Dubai and Sharjah are hot']);
    for(const [t,g] of Object.entries(got)) assert.equal(g.trip,'?>?',`${t}: ${JSON.stringify(g)}`);
  });
  test('"tomorrow" in chat talk never changes the trip on screen', async()=>{
    const h=await harness();
    try{
      await h.toFlights();const n=h.searches.length;
      await h.say('I will ask my wife and tell you tomorrow');
      assert.equal(h.searches.length,n);
    }finally{h.done();}
  });
});

// ── 📚 Learned answers, team tone, AI flight label ──────────────────────────
import { airCleanAnswer, airAnswerSensitive, airParseLearned, airRankAnswers, airCleanStyle } from './airindia-learn.js';
import { airTripSlots, airParseAiReply } from './airindia-flow.js';
import { airStyleRefreshAll } from './worker.js';
describe('learned answers: pure helpers', ()=>{
  test('personal details never enter the library', ()=>{
    assert.equal(airCleanAnswer('Hi Asha, 30 kg check-in 👍',{customerName:'Asha K'}),'Hi 30 kg check-in 👍');
    for(const t of ['Call me on +91 98765 43210','mail me at a@b.com','Your PNR is ABC123','passport M1234567 ok']) assert.equal(airCleanAnswer(t),'',t);
    assert.equal(airCleanAnswer('Valid from 01/02/2027 to 01/03/2027'),'Valid from 01/02/2027 to 01/03/2027','dates are not phone numbers');
  });
  test('prices, seats and offers are marked', ()=>{
    for(const t of ['AED 150 per pass','only 3 seats left','10% off','₹500']) assert.ok(airAnswerSensitive(t),t);
    for(const t of ['30 kg check-in, 7 kg cabin','Yes, we do attestation']) assert.ok(!airAnswerSensitive(t),t);
  });
  test('the AI can only point at questions and entries it was given', ()=>{
    const raw=JSON.stringify({pairs:[{q:1,question:'Baggage?',answer:'30 kg',reusable:true,lang:'xx',same_as:99,same_answer:true},{q:7,question:'x',answer:'yy',reusable:true},{q:2,question:'My PNR?',answer:'It is confirmed',reusable:false}]});
    const r=airParseLearned(raw,{questions:[{id:5},{id:6}],known:[{id:1}]});
    assert.equal(r.length,1);assert.equal(r[0].srcId,5);assert.equal(r[0].sameAs,0);assert.equal(r[0].sameAnswer,false);assert.equal(r[0].lang,'en');
    assert.equal(airParseLearned('nope'),null);assert.deepEqual(airParseLearned('{"pairs":[]}'),[]);
  });
  test('ranking, tone and trip clean-up', ()=>{
    assert.equal(airRankAnswers([{id:1,question:'Office timing?'},{id:2,question:'Baggage allowance?'}],'how much baggage')[0].id,2);
    assert.equal(airCleanStyle('Short and warm\nCall 9876543210\nUses 👍'),'Short and warm\nUses 👍');
    const today=new Date('2026-12-06T10:00:00Z'),isPlace=v=>/^(dubai|kochi)$/i.test(v);
    assert.deepEqual(airTripSlots({origin:'Kochi',destination:'Narnia',date:'2020-01-01',adults:2},isPlace,today),{origin:'Kochi',adults:2});
  });
});
describe('learned answers: worker', ()=>{
  const setup=async(client)=>{
    const h=await harness({client:{main_prompt:'Travel agency',...client}}),db=h.env.DB.db;
    h.env.AIRINDIA_LEARN_QUIET_MS=0;h.env.AIRINDIA_STAFF_WAIT_MS=0;h.learned=null;h.learnPrompts=[];
    const inner=globalThis.fetch;
    globalThis.fetch=async(url,opts={})=>{
      if(String(url).includes('generativelanguage.googleapis.com')){
        const b=String(opts.body||'');
        if(/answer library/.test(b)){h.learnPrompts.push(b);return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(h.learned)}]}}]});}
        if(/how a travel agency's staff write/.test(b))return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({style:'Short, warm, uses 👍'})}]}}]});
      }
      return inner(url,opts);
    };
    h.staff=(text,plusMs=20)=>db.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type,sender_name) VALUES (501,7,'assistant',?,?,'agent','Saheer')`).run(text,new Date(Date.now()+plusMs).toISOString());
    h.ask=async(q)=>{h.ai={known:false,answer:'',topic:'baggage rule',kind:'business',book:false,agent:false};return engineHandleAirIndia(h.env,h.c,7,h.state,PHONE,'',q,'text');};
    h.learn=async()=>{h.dueNow('learn');await new Promise(r=>setTimeout(r,40));await airRunDueJobs(h.env);};
    h.answers=async()=>(await h.call('/live-travel/airindia/answers')).json();
    h.act=async(b)=>{const r=await h.call('/live-travel/airindia/answers','POST',b);return {status:r.status,data:await r.json()};};
    return h;
  };
  const pair=(x={})=>({pairs:[{q:1,question:'How many kg can I carry?',answer:'30 kg check-in, 7 kg cabin 👍',topic:'allowance',lang:'en',reusable:true,sensitive:false,same_as:0,same_answer:false,...x}]});
  test('staff answer → waits for approval → used by the bot → pause stops it', async()=>{
    const h=await setup({lt_airindia_staff_quiet:false});
    try{
      await h.ask('How many kg can I carry?');
      // Nobody answered yet: nothing is learned, the job keeps waiting.
      await h.learn();assert.equal(h.learnPrompts.length,0);assert.ok(h.jobs().some(j=>j.kind==='learn'));
      h.staff('30 kg check-in');h.staff('7 kg cabin 👍',25);h.learned=pair();
      await h.learn();
      assert.equal(h.learnPrompts.length,1);assert.match(h.learnPrompts[0],/Staff: 7 kg cabin/);
      assert.ok(!h.jobs().some(j=>j.kind==='learn'),'done');
      let d=await h.answers();
      assert.equal(d.enabled,true);assert.equal(d.answers.length,1);
      const a=d.answers[0];assert.equal(a.status,'new');assert.equal(a.staff_name,'Saheer');
      h.gemini.length=0;await h.ask('how many kg allowed?');
      assert.ok(!h.gemini.some(b=>b.includes('7 kg cabin 👍')&&b.includes('[#')),'not before approval');
      assert.equal((await h.act({action:'approve',id:a.id})).data.answers[0].status,'approved');
      h.gemini.length=0;h.ai={known:true,answer:'30 kg check-in, 7 kg cabin 👍',topic:'x',kind:'business',book:false,agent:false,used:[a.id,999]};
      const r=await engineHandleAirIndia(h.env,h.c,7,h.state,PHONE,'','kg limit?','text');
      assert.match(r.turn.text,/30 kg/);assert.ok(h.gemini.some(b=>b.includes(`[#${a.id}]`)));
      assert.equal((await h.answers()).answers[0].uses,1);
      await h.act({action:'pause',id:a.id});
      h.gemini.length=0;await h.ask('kg limit please?');
      assert.ok(!h.gemini.some(b=>b.includes(`[#${a.id}]`)));
    }finally{h.done();}
  });
  test('another language → a wording to approve; different facts → old stays until staff choose; a price expires', async()=>{
    const h=await setup({lt_airindia_staff_quiet:false});
    try{
      await h.ask('How many kg can I carry?');h.staff('30 kg');h.learned=pair();await h.learn();
      const id=(await h.answers()).answers[0].id;await h.act({action:'approve',id});
      await h.ask('baggage ethra kg?');h.staff('30 kg kondupokam 👍');h.learned=pair({question:'baggage ethra kg?',answer:'30 kg kondupokam 👍',lang:'manglish',same_as:id,same_answer:true});await h.learn();
      let d=await h.answers();const w=d.answers.find(x=>x.kind==='wording');
      assert.ok(w);assert.deepEqual(d.answers.find(x=>x.id===id).wordings,{});assert.ok(d.answers.find(x=>x.id===id).questions.includes('baggage ethra kg?'));
      d=(await h.act({action:'approve',id:w.id})).data;
      assert.equal(d.answers.length,1);assert.equal(d.answers[0].wordings.manglish,'30 kg kondupokam 👍');
      await h.ask('kg allowed now?');h.staff('Now AED 50 for 25 kg');h.learned=pair({question:'kg allowed now?',answer:'Now AED 50 for 25 kg',same_as:id,same_answer:false});await h.learn();
      d=await h.answers();const x=d.answers.find(y=>y.kind==='conflict');
      assert.equal(x.current,'30 kg check-in, 7 kg cabin 👍');assert.equal(d.answers.find(y=>y.id===id).answer,'30 kg check-in, 7 kg cabin 👍');
      d=(await h.act({action:'approve',id:x.id})).data;
      assert.equal(d.answers.length,1);assert.equal(d.answers[0].answer,'Now AED 50 for 25 kg');assert.deepEqual(d.answers[0].wordings,{});assert.ok(d.answers[0].expires_at);
      h.env.DB.db.prepare('UPDATE lt_air_answers SET expires_at=? WHERE id=?').run('2020-01-01T00:00:00Z',id);
      assert.equal((await h.answers()).answers[0].status,'expired');
      h.gemini.length=0;await h.ask('kg allowed today?');assert.ok(!h.gemini.some(b=>b.includes(`[#${id}]`)),'an expired answer is not used');
    }finally{h.done();}
  });
  test('switch off, another account, other chat styles', async()=>{
    const h=await setup({lt_airindia_staff_quiet:false,lt_airindia_learn:false});
    try{
      await h.ask('How many kg can I carry?');h.staff('30 kg');h.learned=pair();await h.learn();
      assert.equal(h.learnPrompts.length,0);
      const add=await h.act({action:'add',question:'Q?',answer:'A yes'});assert.equal(add.data.answers[0].status,'approved');
      h.env.DB.db.prepare('UPDATE lt_air_answers SET client_id=8').run();
      assert.equal((await h.act({action:'delete',id:add.data.answers[0].id})).status,404);
      h.c.lt_chat_style='';
      assert.equal((await h.answers()).enabled,false);
    }finally{h.done();}
  });
  test('team tone: built from staff messages, off until switched on, an edited one is kept', async()=>{
    const h=await setup({lt_airindia_staff_quiet:false});
    try{
      await h.say('menu');
      assert.equal((await h.act({action:'style_rebuild'})).status,400,'too few messages');
      for(let i=0;i<12;i++)h.staff('sure 👍 '+i,-i*1000);
      let d=(await h.act({action:'style_rebuild'})).data;
      assert.equal(d.style.text,'Short, warm, uses 👍');assert.equal(d.style.enabled,false);
      h.gemini.length=0;await h.ask('lounge open?');assert.ok(!h.gemini.some(b=>b.includes('How our team writes')));
      d=(await h.act({action:'style',style:'Very short. Manglish ok.',enabled:true})).data;assert.equal(d.style.edited,true);
      h.gemini.length=0;await h.ask('lounge timings?');assert.ok(h.gemini.some(b=>b.includes('How our team writes')&&b.includes('Manglish ok.')));
      await airStyleRefreshAll(h.env);
      assert.equal((await h.answers()).style.text,'Very short. Manglish ok.');
    }finally{h.done();}
  });
});
describe('AI flight label', ()=>{
  const quick=async(o)=>{const h=await harness(o);h.env.AIRINDIA_STAFF_WAIT_MS=0;return h;};
  const ai=x=>({known:false,answer:'',topic:'',kind:'business',book:false,agent:false,...x});
  test('an enquiry over several messages is put together by the AI; invented places are dropped', async()=>{
    const h=await quick();
    try{
      await h.say('menu');h.ai=ai({flight:'search',trip:{origin:'Kochi',destination:'Dubai',date:h.date,adults:2}});h.searches.length=0;
      await h.say('we are planning for the family');
      assert.equal(h.searches[0].origin,'COK');assert.equal(h.searches[0].destination,'DXB');assert.ok(JSON.stringify(h.searches[0]).includes(h.date));
      h.env.DB.db.exec('DROP TABLE lt_airindia_state');await h.say('menu');h.ai=ai({flight:'search',trip:{origin:'Narnia'}});
      assert.match((await h.say('we are planning for the family')).turn.text,/Where from, where to/);
    }finally{h.done();}
  });
  const ASK='How can we help you? 🙂';
  test('the AI can\'t tell → a neutral question once, never "a flight?"; "ok" never triggers it', async()=>{
    const h=await quick({client:{lt_airindia_smart_options:false,lt_airindia_repeat:false}});
    try{
      await h.say('menu');h.ai=ai({flight:'maybe'});
      assert.equal((await h.say('ok')).silent,true);
      assert.equal((await h.say('is anything possible next month')).turn.text,ASK);
      assert.equal((await h.say('hello anyone there please')).silent,true,'asked once');
      assert.match((await h.say('✈️ Flight')).turn.text,/where from/i);
    }finally{h.done();}
    const off=await quick({client:{lt_airindia_smart_options:false,lt_airindia_flight_check:false}});
    try{await off.say('menu');off.ai=ai({flight:'maybe'});assert.equal((await off.say('is anything possible next month')).silent,true);}finally{off.done();}
  });
  test('the real chat "Any stays available today / Camping": the AI reads it as a stay → matching items, or the team', async()=>{
    const FARM=[...PK,{Id:4,client_id:7,name:'YEAR END FARM TRIP',destination:'Khorfakkan',status:'active',sell_price:200},{Id:5,client_id:7,name:'Desert Night Tents',destination:'Hatta',status:'active',sell_price:300}];
    const h=await withPackages(FARM);
    try{
      await h.say('Hi');h.ai=ai({product:'stays',topic:'camping stay',items:['Year End Farm Trip','DESERT NIGHT TENTS','Invented Resort']});
      const r=await h.say('Any stays available today\nCamping');
      assert.equal(r.turn.text,"Here's what we have 👇\nTap *View list* for details.");
      assert.equal(r.turn.sentText,"Here's what we have 👇\nTap *View list* for details.",'Chats keeps the text that was sent');
      assert.ok(!h.cw.some(x=>/Invented/.test(x)));
    }finally{h.done();}
    const n=await quick({client:{lt_airindia_smart_options:false}});
    try{
      await n.say('Hi');n.ai=ai({product:'stays',topic:'camping stay',flight:'maybe'});
      assert.match((await n.say('Any stays available today\nCamping')).turn.text,/Our team will connect with you about \*camping stay\* shortly/);
      // Named with a place and a price word: still a stay, never a flight form.
      n.ai=ai({product:'stays',topic:'Dubai stay'});
      assert.doesNotMatch((await n.say('dubai room price tomorrow')).turn?.text||'',/where from|when/i);
    }finally{n.done();}
  });
  test('the AI fails: a short second try reads the words; twice down → the team, no guess', async()=>{
    const h=await quick({client:{lt_airindia_smart_options:false}});const inner=globalThis.fetch;let second='';
    globalThis.fetch=async(url,o={})=>{
      if(String(url).includes('generativelanguage')&&/You read WhatsApp messages sent to/.test(String(o.body||'')))return second?Response.json({candidates:[{content:{parts:[{text:second}]}}]}):new Response('busy',{status:503});
      return inner(url,o);
    };
    try{
      await h.say('menu');h.ai='not json';second=JSON.stringify({topic:'camping stay',kind:'business',flight:'none',product:'stays'});
      assert.match((await h.say('Any stays available today\nCamping')).turn.text,/about \*camping stay\* shortly/);
      h.env.DB.db.exec('DELETE FROM lt_airindia_state');await h.say('menu');second='';
      assert.match((await h.say('Any stays available today\nCamping')).turn.text,/^Our team will connect with you about this shortly/);
    }finally{h.done();}
  });
  test('a cut-off or multi-line AI reply is still understood, without a half answer', ()=>{
    const r=airParseAiReply('{"known":true,"answer":"We have a fa","topic":"farm stay","kind":"business","flight":"none","product":"stays","items":["Yea');
    assert.equal(r.known,false);assert.equal(r.answer,'');assert.equal(r.product,'stays');assert.equal(r.topic,'farm stay');
    assert.equal(airParseAiReply('{"known":true,"answer":"Yes\nwe do","topic":"x","kind":"business"}').known,true);
    assert.equal(airParseAiReply('sorry'),null);
  });
  test('a change or status question is never met with silence', async()=>{
    const h=await quick({client:{lt_airindia_smart_options:false}});
    try{await h.say('menu');h.ai=ai({flight:'change',topic:'ticket date change'});
      const r=await h.say('need to move my ticket to another date');
      assert.equal(r.turn.text,'Our team will connect with you about *ticket date change* shortly 🙏');
      assert.ok(h.cw.some(x=>/Flight enquiry/.test(x)));
    }finally{h.done();}
  });
  // The real chat: a Malayalam voice note asking for packages, then "Ajman" → "Are you looking for a flight?"
  const VOICE='നിങ്ങൾക്ക് ഏതൊക്കെയാണ് കൺട്രീസിലാണ് പാക്കേജ് ഉള്ളത്? അസർബൈജാൻ, സ്വിറ്റ്സർലാൻഡ് അങ്ങനത്തെ സ്ഥലത്തൊക്കെ പാക്കേജുകൾ ഉണ്ടെങ്കിൽ ഒന്ന് പറഞ്ഞു തരുമോ? എത്ര ഡേയ്സ് ഉണ്ട് എന്നൊക്കെ ഒന്ന് പറഞ്ഞു തരുമോ? നമ്മൾ ദുബായിലാണ്.';
  const withPackages=async(list)=>{
    const h=await quick({client:{ta_table_ids:'{"packages":"PKG"}',lt_airindia_match_language:false}}),inner=globalThis.fetch;
    globalThis.fetch=async(url,o)=>/\/tables\/[^/]+\/records\?where=\(client_id,eq,7\)&limit=\d+$/.test(String(url))?Response.json({list}):inner(url,o);
    h.voice=async t=>{const r=await engineHandleAirIndia(h.env,h.c,7,h.state,PHONE,'',t,'voice');if(r?.turn?.deliver)await r.turn.deliver();return r;};
    return h;
  };
  const PK=[{Id:1,client_id:7,name:'Baku 4N/5D',destination:'Azerbaijan',keywords:'azerbaijan, baku',status:'active',price:1500},{Id:2,client_id:7,name:'Swiss Alps 6N',destination:'Switzerland',keywords:'switzerland',status:'active',price:5000},{Id:3,client_id:7,name:'Kashmir 5N',destination:'Kashmir',keywords:'kashmir',status:'active',price:900}];
  test('Malayalam package question → the packages, in one message with "Ajman" or two; never the flight question', async()=>{
    for(const down of [false,true])for(const split of [false,true]){
      const h=await withPackages(PK);
      try{
        h.ai=down?'not json':ai({flight:'maybe'});
        await h.say('Hello');const m0=h.meta.length;
        const r=await h.voice(split?VOICE:VOICE+'\nAjman');
        assert.match(r.turn.text,/We have 2 packages/);
        const rows=JSON.stringify(h.lists(m0));assert.match(rows,/Baku/);assert.match(rows,/Swiss/);assert.doesNotMatch(rows,/Kashmir/);
        if(split){const r2=await h.say('Ajman');assert.notEqual(r2.turn?.text,'How can we help you? 🙂');assert.doesNotMatch(r2.turn?.text||'',/where from/i);}
      }finally{h.done();}
    }
  });
  test('the video: "Farms" → every farm in the catalogue, with place, nights and price', async()=>{
    const P=[['DESERT SAFARI-35 AED','DUBAI',35],['Ajman Farm Helio','Ajman',150,1,'farm'],['MASAFI FARM STAY','MASAFI',150,1],['SALALAH NEW YEAR TRIP','SALALAH',999,4]]
      .map(([name,destination,sell_price,nights,keywords],i)=>({Id:i+1,client_id:7,name,destination,sell_price,nights,keywords,currency:'AED',status:'active'}));
    const h=await withPackages(P);
    try{
      await h.say('menu');
      for(const t of ['Farms','farm','Farm house?','Farms available today?']){
        const m0=h.meta.length;await h.say(t);
        const rows=h.lists(m0)[0].action.sections[0].rows;
        assert.deepEqual(rows.map(r=>r.title),['Ajman Farm Helio','MASAFI FARM STAY'],t);
        assert.match(rows[1].description,/MASAFI · 1N · from AED 150/);
      }
      // Named exactly → that one's details straight away.
      assert.match(JSON.stringify([(await h.say('Masafi farm stay')).turn.text,h.cw,h.meta]),/MASAFI FARM STAY/);
    }finally{h.done();}
  });
  test('what was asked narrows the package list; nothing is hidden or mislabelled', async()=>{
    const P=[['DESERT SAFARI-35 AED','DUBAI',35,0,'domestic'],['DESERT SAFARI-100 AED','DUBAI',100,0,'domestic'],['DESERT SAFARI-110 AED','',110,0,'domestic'],['MASAFI FARM STAY','MASAFI',150,1,'domestic'],
      ['SALALAH NEW YEAR TRIP','SALALAH',999,4,'international'],['Baku 4N/5D','Azerbaijan',1500,4,'international'],...Array.from({length:8},(_,i)=>['Extra '+i,'Oman',500+i,2,'international'])]
      .map(([name,destination,sell_price,nights,region],i)=>({Id:i+1,client_id:7,name,destination,sell_price,nights,region,currency:'AED',status:'active'}));
    P.push({Id:90,client_id:7,name:'Hidden Island',destination:'Maldives',sell_price:10,status:'inactive'});
    const h=await withPackages(P);
    try{
      await h.say('menu');
      const ask=async t=>{const m0=h.meta.length,r=await h.say(t);return {text:r.turn?.text||'',rows:h.lists(m0)[0]?.action.sections[0].rows||[]};};
      const names=async t=>(await ask(t)).rows.map(r=>r.title);
      assert.deepEqual(await names('packages under 120'),['DESERT SAFARI-35 AED','DESERT SAFARI-100 AED','DESERT SAFARI-110 AED']);
      assert.deepEqual(await names('safari under 100'),['DESERT SAFARI-35 AED','DESERT SAFARI-100 AED']);
      assert.deepEqual(await names('domestic packages'),['DESERT SAFARI-35 AED','DESERT SAFARI-100 AED','DESERT SAFARI-110 AED','MASAFI FARM STAY']);
      assert.deepEqual(await names('1 night package'),['MASAFI FARM STAY']);
      assert.match((await ask('new year trip')).text,/SALALAH NEW YEAR TRIP/);
      assert.match((await ask('Kerala package')).text,/We don't have \*Kerala\* packages right now/);
      // More than 10: the rest behind "More", in the same order.
      const first=await ask('cheapest package');
      assert.match(first.text,/14 packages, lowest price first/);
      assert.equal(first.rows.length,10);
      assert.equal(first.rows[9].title,'➡️ More (5)');
      const rest=await ask(first.rows[9].id);
      assert.deepEqual(rest.rows.map(r=>r.title),['Extra 5','Extra 6','Extra 7','SALALAH NEW YEAR TRIP','Baku 4N/5D']);
      // Items not on sale never reach the AI.
      const g0=h.gemini.length;await h.say('do you do anything with boats and fishing');
      assert.ok(h.gemini.length>g0);
      assert.ok(!JSON.stringify(h.gemini.slice(g0)).includes('Hidden Island'));
    }finally{h.done();}
  });
  test('menu: Farm Stays, Desert Safari and Dhow Cruise are their own rows, not one packages list', async()=>{
    const {ltMenuLoad}=await import('./worker.js');
    const P=[['DESERT SAFARI-35 AED','DUBAI',35],['FUJAIRAH DIBBA DHOW','DIBBA',110],['Ajman Farm Helio','Ajman',150,1],['MASAFI FARM STAY','MASAFI',150,1],['DESERT SAFARI-100 AED','DUBAI',100],['SALALAH NEW YEAR TRIP','SALALAH',999,4],['Dubai 4N with desert safari and dhow cruise','DUBAI',1500,4]]
      .map(([name,destination,sell_price,nights],i)=>({Id:i+1,client_id:7,name,destination,sell_price,nights,currency:'AED',status:'active'}));
    const h=await withPackages(P);
    try{
      await ltMenuLoad(h.env,7);
      const save=items=>h.env.DB.prepare(`INSERT INTO live_travel_wa_menu (client_id,menu_json,updated_by,updated_at) VALUES (7,?,'t','t') ON CONFLICT(client_id) DO UPDATE SET menu_json=excluded.menu_json`).bind(JSON.stringify({enabled:true,items})).run();
      const items=[{id:'flights',emoji:'✈️',title:'Live Flights',action:'flight_search'},{id:'packages',emoji:'🏝️',title:'Holiday Packages',action:'portal',source:'packages'},{id:'agent',emoji:'👤',title:'Talk to an Agent',action:'handover'}];
      await save(items);
      const rowsOf=async t=>{const m0=h.meta.length,r=await h.say(t);return {text:r.turn?.text||'',rows:h.lists(m0).flatMap(x=>x.action.sections.flatMap(q=>q.rows))};};
      let m=await rowsOf('menu');
      const pk=m.rows.filter(r=>r.id.startsWith('TMENU:packages'));
      assert.deepEqual(pk.map(r=>[r.id,r.title,r.description]),[['TMENU:packages~farm','🏡 Farm Stays','2 options'],['TMENU:packages~safari','🐪 Desert Safari','2 options'],['TMENU:packages~dhow','⛵ Dhow Cruise','1 option'],['TMENU:packages~other','🏝️ Holiday Packages','2 options']]);
      m=await rowsOf('TMENU:packages~farm');
      assert.match(m.text,/^🏡 We have 2 farm stays/);
      assert.deepEqual(m.rows.map(r=>r.title),['Ajman Farm Helio','MASAFI FARM STAY']);
      assert.deepEqual((await rowsOf('TMENU:packages~safari')).rows.map(r=>r.title),['DESERT SAFARI-35 AED','DESERT SAFARI-100 AED']);
      assert.match((await rowsOf('TMENU:packages~dhow')).text,/FUJAIRAH DIBBA DHOW/,'only one → its details');
      // A multi-day holiday that includes a safari stays under Holiday Packages.
      assert.deepEqual((await rowsOf('TMENU:packages~other')).rows.map(r=>r.id),['TPORTAL:packages:6','TPORTAL:packages:7']);
      // Typed.
      assert.match((await rowsOf('dhow cruise')).text,/FUJAIRAH DIBBA DHOW/);
      assert.match((await rowsOf('packages')).text,/What are you looking for/);
      // No room for three more rows (WhatsApp shows 10) → one row; its tap asks which.
      await save([...items,...Array.from({length:6},(_,i)=>({id:`x${i}`,title:`Extra ${i}`,action:'ask'}))]);
      m=await rowsOf('menu');
      assert.equal(m.rows.length,9);
      assert.ok(m.rows.some(r=>r.id==='TMENU:packages'));
      m=await rowsOf('TMENU:packages');
      assert.deepEqual(m.rows.map(r=>r.id),['farm','safari','dhow','other'].map(k=>`TPORTAL:packages:kind-${k}`));
      assert.match((await rowsOf('TPORTAL:packages:kind-farm')).text,/2 farm stays/);
    }finally{h.done();}
  });
  test('group and special fares: in the flight search and when typed', async()=>{
    const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
    const h=await quick({client:{ta_table_ids:'{"group_fares":"GF","special_fares":"SF"}',lt_airindia_match_language:false}}),inner=globalThis.fetch;
    const T={GF:[{Id:1,sector:'CCJ-DXB',airline:'IX',flight_number:'343',departure_date:h.date,fare_price:450,currency:'AED',available_seats:9,status:'available'},
        {Id:2,sector:'COK → DXB',airline:'EK',departure_date:day(20),fare_price:600,currency:'AED',available_seats:20,status:'available'},
        {Id:3,sector:'CCJ-DXB',departure_date:h.date,fare_price:300,currency:'AED',available_seats:0,status:'available'}],
      SF:[{Id:7,sector:'Offer',from_city:'Kozhikode',to_city:'Dubai',airline:'6E',departure_date:day(42),fare_price:399,currency:'AED',status:'available'},
        {Id:8,sector:'Kochi - Doha',departure_date:day(30),fare_price:700,currency:'AED',status:'closed'}]};
    globalThis.fetch=async(u,o)=>{const m=/tables\/(GF|SF)\/records/.exec(String(u));return m?Response.json({list:T[m[1]]}):inner(u,o);};
    try{
      await h.say('menu');
      const ask=async t=>{const m0=h.meta.length,r=await h.say(t),l=h.lists(m0);return {text:r.turn?.text||'',route:r.turn?.route,lists:l,ids:l.flatMap(x=>x.action.sections.flatMap(q=>q.rows.map(y=>y.id)))};};
      // Search with live fares: ours follow, the day asked first; sold out is left out.
      let r=await ask(`CCJ to DXB ${h.date} 2 adults`);
      assert.match(r.text,/2 flights/);
      assert.deepEqual(r.ids.filter(x=>x.startsWith('TPORTAL')),['TPORTAL:group_fares:1','TPORTAL:special_fares:7']);
      const own=h.meta.map(x=>x.body.interactive?.body?.text||'').find(x=>/also have/.test(x));
      assert.match(own,/We also have 2 group & special fares for CCJ → DXB/);
      assert.match(own,/IX 343 · AED 450 · 9 seats/);
      // Tapped, by id or by title → its details.
      assert.match((await ask('TPORTAL:group_fares:1')).text,/👥 \*CCJ-DXB\*[\s\S]*AED 450/);
      // More travellers than seats → not offered.
      r=await ask(`CCJ to DXB ${h.date} 9 adults 3 children`);
      assert.ok(!r.ids.includes('TPORTAL:group_fares:1'));
      // No live flights → ours alone, and the chat stays with the bot.
      h.fares=[];
      r=await ask(`CCJ to DXB ${h.date} 2 adults`);
      assert.match(r.text,/We have 2 group & special fares/);
      assert.notEqual(r.route,'human');
      // Typed.
      assert.match((await ask('any group fare from Kochi to Dubai?')).text,/COK → DXB/);
      assert.match((await ask('series fare calicut to dubai')).text,/Kozhikode|Offer/);
    }finally{h.done();}
    const g=await quick({client:{ta_table_ids:'{"group_fares":"GF","special_fares":"SF"}',lt_airindia_match_language:false}}),inner2=globalThis.fetch;
    globalThis.fetch=async(u,o)=>{const m=/tables\/(GF|SF)\/records/.exec(String(u));return m?Response.json({list:T[m[1]]}):inner2(u,o);};
    try{
      await g.say('menu');
      const m0=g.meta.length,r=await g.say('group fares');
      assert.deepEqual(g.lists(m0)[0].action.sections[0].rows.map(x=>x.id),['TPORTAL:group_fares:1','TPORTAL:group_fares:2']);
      assert.match(r.turn.text,/2 group fares/);
      // A route we have nothing for → the normal flight steps.
      assert.match((await g.say('group fare delhi to london')).turn.text,/date/i);
      const c0=g.gemini.length;await g.say('do you have something nice for my parents to travel');
      assert.ok(g.gemini.length>c0&&/Group Fares/.test(g.gemini.at(-1)),'the AI knows them too');
    }finally{g.done();}
  });
  test('Live Agency → Flight Search returns our own fares on the route', async()=>{
    const h=await quick({client:{ta_table_ids:'{"group_fares":"GF"}'}}),inner=globalThis.fetch;
    globalThis.fetch=async(u,o)=>{
      if(/tables\/GF\/records/.test(String(u)))return Response.json({list:[{Id:1,sector:'CCJ-DXB',airline:'IX',departure_date:h.date,fare_price:450,currency:'AED',status:'available'},{Id:2,sector:'COK-DXB',departure_date:h.date,fare_price:1,currency:'AED'}]});
      return inner(u,o);
    };
    h.fares=[]; // the suppliers have nothing: ours still show
    try{
      const r=await worker.fetch(new Request('https://worker.test/live-travel/search',{method:'POST',headers:{Authorization:`Bearer ${await token(h.env.SESSION_SIGNING_KEY)}`,'Content-Type':'application/json'},
        body:JSON.stringify({trip_type:'one_way',origin:'CCJ',destination:'DXB',departure_date:h.date,adults:1,cabin:'economy'})}),h.env,{waitUntil(){}});
      const d=await r.json();
      assert.equal(r.status,200,JSON.stringify(d));
      assert.deepEqual(d.own_fares.map(f=>[f.source,f.id,f.description]),[['group_fares','1','IX · AED 450']]);
    }finally{h.done();}
  });
  test('nothing listed → "our team will connect with you", not silence and not the flight question', async()=>{
    const h=await quick({client:{lt_airindia_smart_options:false,lt_airindia_match_language:false}});
    try{
      await h.say('Hello');h.ai=ai({flight:'maybe',topic:'package countries',product:'packages'});
      const r=await engineHandleAirIndia(h.env,h.c,7,h.state,PHONE,'',VOICE,'voice');
      assert.match(r.turn.text,/Our team will connect with you about \*package countries\* shortly/);
      h.ai=ai({flight:'maybe'});
      assert.notEqual((await h.say('Ajman')).turn?.text,'How can we help you? 🙂');
    }finally{h.done();}
  });
  test('the AI names the product when no known word is used; a real flight request still searches', async()=>{
    const h=await withPackages(PK);
    try{
      await h.say('menu');h.ai=ai({product:'packages'});
      assert.match((await h.say('somewhere cold with kids for one week please')).turn.text,/We have 3 packages/);
      h.ai=ai();h.searches.length=0;
      await h.say(`CCJ to DXB flight ${h.date}, 1 adult`);assert.equal(h.searches.length,1);
    }finally{h.done();}
  });
});
