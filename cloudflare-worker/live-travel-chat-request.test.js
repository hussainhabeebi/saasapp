// A customer who writes the route and the date in one message ("Bahrain to Calicut on January 18")
// gets the live fares straight back, however they type the date or the city.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { engineHandleLiveTicketingChat, ltChatCompleteFlightAsk, ltParseFlightRoute, travelCrmDetectText, TRAVEL_CRM_PARSERS } from './worker.js';

const NOW=new Date('2026-12-26T15:00:00Z');
const day=t=>TRAVEL_CRM_PARSERS.parseDate(t,NOW);

test('route + date in one message is read however it is typed, for the bot and for the lead',()=>{
  for(const t of ['Flight details from Bahrain to Calicut on January 18','Bahrain to Calicut 18 th January','bahrain to calicut 18jan','bahrain to calicut Jan18',
    'Bahrain to Calicut 18th of January','BAH to CCJ 18.01.2027','BAH-CCJ 18-Jan-2027','BAH CCJ 18 jan','manama to karipur 18 jan','ബഹ്റൈനിൽ നിന്ന് കോഴിക്കോട് ജനുവരി 18']){
    assert.equal(ltChatCompleteFlightAsk(t),true,t);
    assert.deepEqual(ltParseFlightRoute(t),{origin:'BAH',destination:'CCJ'},t);
    assert.equal(day(t),'2027-01-18',t);
    assert.deepEqual(travelCrmDetectText(t,NOW),{route:'Bahrain → Calicut',depart:'2027-01-18'},t);
  }
});

test('a number after the date is not taken as the day',()=>{
  assert.equal(day('bahrain to calicut 18 jan 2 adults'),'2027-01-18');
  assert.equal(day('bahrain to calicut 18-jan, 2 pax'),'2027-01-18');
  assert.equal(day('jan 18 2 adults'),'2027-01-18');
});

test('messages that are not a whole flight request are left alone',()=>{
  for(const t of ['Bahrain to Calicut','18 january','hi','price is 18.1','I CAN MAN the desk on 18 jan','flight status PNR ABC123 bahrain to calicut 18 jan'])
    assert.equal(ltChatCompleteFlightAsk(t),false,t);
});

class Stmt{constructor(db,sql,a=[]){Object.assign(this,{db,sql,a});}
  bind(...a){return new Stmt(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.a);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.a)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.a)};}}

test('the client\'s message is answered with fares, Travel Flow off and the AI failing',async()=>{
  const db=new DatabaseSync(':memory:');
  for(const f of ['0069_live_travel_agency','0070_live_travel_client_credentials','0074_live_travel_credentials_reapply','0080_live_travel_poomas'])db.exec(readFileSync(new URL(`./migrations/${f}.sql`,import.meta.url),'utf8'));
  const env={DB:{prepare:q=>new Stmt(db,q),batch:l=>Promise.all(l.map(s=>s.run()))},POOMAS_API_KEY:'k',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'t',
    get GEMINI_API_KEY(){throw new Error('AI is down');}};
  const c={Id:7,industry:'travel',client_name:'Agency',language:'en'};
  const searches=[],real=globalThis.fetch;
  globalThis.fetch=async(url,o={})=>{
    if(String(url)!=='https://api.flypoomas.com/api/search')return new Response('{}',{status:404});
    const q=JSON.parse(o.body);searches.push(q);
    return new Response(JSON.stringify({fares:[{id:'F1',isBookable:true,supplier:'DUFFEL',displayPrice:75,totalFare:75,currency:'AED',airline:'IX',airlineName:'Air India Express',flightNumber:'IX 474',
      origin:q.origin,destination:q.destination,departureTime:`${q.departureDate}T10:00:00`,arrivalTime:`${q.departureDate}T17:00:00`,duration:270,stops:0}]}));
  };
  try{
    // First call creates and seeds the supplier rows (nothing connected yet).
    await engineHandleLiveTicketingChat(env,c,7,'Bahrain to Calicut on January 18',[],'97300000001');
    db.exec(`UPDATE live_travel_suppliers SET enabled=1 WHERE client_id=7 AND supplier='poomas'`);
    const r=await engineHandleLiveTicketingChat(env,c,7,'Bahrain to Calicut on January 18',[],'97300000002');
    assert.equal(searches.length,1);
    assert.equal(searches[0].origin,'BAH');assert.equal(searches[0].destination,'CCJ');assert.match(searches[0].departureDate,/^20\d\d-01-18$/);
    assert.equal(r.handled,true);
    assert.match(r.reply,/Air India Express/);assert.match(r.reply,/Fare: \*BHD [\d.]+\*/);
    assert.deepEqual(r.buttons.map(b=>b.title),['Book Option 1']);
  }finally{globalThis.fetch=real;}
});

test('Travel Flow off: a whole request reaches the live search before the account\'s own flows',()=>{
  const src=readFileSync(new URL('./worker.js',import.meta.url),'utf8');
  const gate=src.indexOf('ltTravelFlowOn(c)||(ltLiveAgencyEnabled(c)&&ltChatCompleteFlightAsk(userText))');
  assert.ok(gate>0&&gate<src.indexOf('if(env.FLOWVYNE && mediaType===')&&gate<src.indexOf('const industryFlowTurn=engineResolveIndustryFlowTurn('));
});
