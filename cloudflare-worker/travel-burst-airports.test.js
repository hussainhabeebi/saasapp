// Consecutive customer messages are answered once, together, and the live travel route reader
// knows the airports customers actually type (Singapore, Trichy, …).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ltParseFlightRoute, ltChatFlightIntent, ltUnknownRouteCities, engineCoalesceBurst, engineBurstWaitMs, engineJoinBurstTexts, TRAVEL_CRM_PARSERS, ltChatRouteAttempt, ltSerpApiChatFare, ltChatOfferFromSupplier, ltRoutePlaceChoice, ltPlaceAirportRows, ltParseChatTripType, ltChatTripSwitch, ltExactRouteOffers, ltOfferReturnLeg, ltFuzzyPlace, ltSuggestPlaces, ltSuggestRouteRows, ltNoFareSuggestionRows } from './worker.js';

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database {
  constructor(){this.db=new DatabaseSync(':memory:');}
  prepare(sql){return new D1Statement(this.db,sql);}
}

test('new airports: Singapore to Trichy and other common routes are read',()=>{
  assert.deepEqual(ltParseFlightRoute('Singapore To Trichy'),{origin:'SIN',destination:'TRZ'});
  assert.deepEqual(ltParseFlightRoute('Singapore To Trichy\n08 Nov 2026'),{origin:'SIN',destination:'TRZ'});
  assert.deepEqual(ltParseFlightRoute('kuala lumpur to madurai'),{origin:'KUL',destination:'IXM'});
  assert.deepEqual(ltParseFlightRoute('Colombo to Coimbatore'),{origin:'CMB',destination:'CJB'});
  assert.deepEqual(ltParseFlightRoute('Kuwait to Kochi'),{origin:'KWI',destination:'COK'});
  assert.deepEqual(ltParseFlightRoute('trichy singapore ticket'),{origin:'TRZ',destination:'SIN'});
  assert.deepEqual(ltParseFlightRoute('London to Delhi'),{origin:'LHR',destination:'DEL'});
  assert.equal(ltChatFlightIntent('Singapore to Trichy 08 Nov 2026'),true);
  // Existing aliases keep working.
  assert.deepEqual(ltParseFlightRoute('Dubai to Kochi'),{origin:'DXB',destination:'COK'});
  assert.deepEqual(ltParseFlightRoute('sharjah ninnu calicut'),{origin:'SHJ',destination:'CCJ'});
});

test('unknown route cities are named instead of re-asking the same question',()=>{
  assert.deepEqual(ltUnknownRouteCities('Salem to Trichy',{destination:'TRZ'}),['Salem']);
  assert.deepEqual(ltUnknownRouteCities('foo town to bar city\n08 Nov',{}),['Foo Town','Bar City']);
  assert.deepEqual(ltUnknownRouteCities('Singapore To Trichy',{origin:'SIN',destination:'TRZ'}),[]);
  assert.deepEqual(ltUnknownRouteCities('08 Nov 2026',{}),[]);
});

test('burst wait setting: default on, 0 turns it off, clamped',()=>{
  assert.equal(engineBurstWaitMs({}),2500);
  assert.equal(engineBurstWaitMs({burst_wait_ms:0}),0);
  assert.equal(engineBurstWaitMs({burst_wait_ms:'99999'}),8000);
  assert.equal(engineJoinBurstTexts(['Singapore To Trichy','Singapore To Trichy',' 08 Nov 2026 ']),'Singapore To Trichy\n08 Nov 2026');
});

test('consecutive messages: the older turn stands down, the newest answers both together',async()=>{
  const env={DB:new D1Database()};
  let release;const gate=new Promise(r=>{release=r;});
  // First message waits until the second has been recorded.
  const first=engineCoalesceBurst(env,7,'+6591234567','m1','Singapore To Trichy','text',{},()=>gate);
  await new Promise(r=>setTimeout(r,10));
  const second=engineCoalesceBurst(env,7,'+6591234567','m2','08 Nov 2026','text',{},async()=>{release();});
  const [a,b]=await Promise.all([first,second]);
  assert.equal(a.superseded,true);
  assert.equal(b.coalesced,true);
  assert.equal(b.text,'Singapore To Trichy\n08 Nov 2026');
  assert.deepEqual(ltParseFlightRoute(b.text),{origin:'SIN',destination:'TRZ'});

  // A redelivery of an already-answered message is not answered again.
  const again=await engineCoalesceBurst(env,7,'+6591234567','m1','Singapore To Trichy','text',{},async()=>{});
  assert.equal(again.superseded,true);

  // A later, separate message is answered on its own.
  const later=await engineCoalesceBurst(env,7,'+6591234567','m3','1 adult','text',{},async()=>{});
  assert.deepEqual(later,{text:'1 adult',coalesced:false});

  // Other customers are never mixed in; media and the off switch skip coalescing entirely.
  const other=await engineCoalesceBurst(env,7,'+6599999999','x1','hi','text',{},async()=>{});
  assert.equal(other.coalesced,false);
  assert.deepEqual(await engineCoalesceBurst(env,7,'+6591234567','m4','','image',{},async()=>{throw new Error('no wait');}),{text:'',coalesced:false});
  assert.deepEqual(await engineCoalesceBurst(env,7,'+6591234567','m5','hi','text',{burst_wait_ms:0},async()=>{throw new Error('no wait');}),{text:'hi',coalesced:false});
});

test('burst coalescing fails open when D1 errors',async()=>{
  const env={DB:{prepare(){throw new Error('d1 down');}}};
  assert.deepEqual(await engineCoalesceBurst(env,7,'+1','m1','hello','text',{},async()=>{}),{text:'hello',coalesced:false});
});

test('"sin - trichy flight 24 dec": dash routes, lower-case codes and the date after "flight 24"', () => {
  assert.deepEqual(ltParseFlightRoute('sin - trichy flight 24 dec'), { origin: 'SIN', destination: 'TRZ' });
  assert.deepEqual(ltParseFlightRoute('need sin - trichy flight 24 dec'), { origin: 'SIN', destination: 'TRZ' });
  assert.deepEqual(ltParseFlightRoute('SIN-TRZ'), { origin: 'SIN', destination: 'TRZ' });
  assert.equal(ltParseFlightRoute('2 adults - 1 child'), null);
  assert.equal(ltParseFlightRoute('the - and'), null);
  const now = new Date('2026-11-13T00:00:00Z');
  assert.equal(TRAVEL_CRM_PARSERS.parseDate('sin - trichy flight 24 dec', now), '2026-12-24');
  assert.equal(TRAVEL_CRM_PARSERS.parseDate('flight on dec 24', now), '2026-12-24');
});

test('a typed route that cannot be read is never replaced by an older route from the chat', () => {
  for (const t of ['sin - trichy flight 24 dec', 'Salem to Trichy', 'SIN-TRZ', 'abc → xyz']) assert.equal(ltChatRouteAttempt(t), true, t);
  for (const t of ['I want to book a flight', 'need to travel on 24 dec', 'hi', '2 adults']) assert.equal(ltChatRouteAttempt(t), false, t);
  assert.deepEqual(ltUnknownRouteCities('salem - trichy', { destination: 'TRZ' }), ['Salem']);
});

test('SerpApi Google Flights results become chat fares the team books', () => {
  const fare = ltSerpApiChatFare({ flights: [
    { departure_airport: { id: 'SIN', time: '2026-12-24 08:55' }, arrival_airport: { id: 'MAA', time: '2026-12-24 10:30' }, airline: 'Singapore Airlines', flight_number: 'SQ 528', travel_class: 'Economy' },
    { departure_airport: { id: 'MAA', time: '2026-12-24 13:00' }, arrival_airport: { id: 'TRZ', time: '2026-12-24 14:00' }, airline: 'IndiGo', flight_number: '6E 7001' }],
    total_duration: 365, price: 820, booking_token: 'T1' });
  assert.deepEqual(fare.itinerary, [{ origin: 'SIN', destination: 'TRZ', departureTime: '2026-12-24T08:55:00', arrivalTime: '2026-12-24T14:00:00', duration: 365, stops: 1 }]);
  assert.equal(fare.airline_code, 'SQ');
  const offer = ltChatOfferFromSupplier('serpapi', { flights: fare && [{ departure_airport: { id: 'SIN', time: '2026-12-24 08:55' }, arrival_airport: { id: 'TRZ', time: '2026-12-24 12:55' }, airline: 'Scoot', flight_number: 'TR 568' }], price: 500 }, { currency: 'SGD', markup_type: 'fixed', markup_value: 20 });
  assert.equal(offer.manual, true);
  assert.equal(offer.bookable, true);
  assert.equal(offer.total_amount, 520);
  assert.match(offer.supplier_offer_id, /^serp:TR568:/);
});

test('countries and towns without an airport: one-airport countries are read, the rest list their airports',()=>{
  assert.equal(ltParseFlightRoute('trichy to malaysia'),null,'several airports: the customer picks');
  assert.deepEqual(ltRoutePlaceChoice('trichy to malaysia'),{side:'destination',place:'Malaysia',codes:['KUL','PEN','BKI','LGK','KCH'],other:'TRZ'});
  assert.deepEqual(ltRoutePlaceChoice('TRZ to Malaysia').other,'TRZ');
  assert.equal(ltRoutePlaceChoice('trichy malaysia ticket').side,'destination');
  assert.equal(ltRoutePlaceChoice('from salem').side,'origin');
  assert.equal(ltRoutePlaceChoice('UAE to Kochi').side,'origin');
  assert.equal(ltRoutePlaceChoice('Malaysia',{origin:'TRZ'}).side,'destination');
  assert.equal(ltRoutePlaceChoice('Malaysia',{destination:'TRZ'}).side,'origin');
  assert.equal(ltRoutePlaceChoice('dubai to kochi'),null);
  assert.deepEqual(ltPlaceAirportRows(['KUL','PEN']),[{title:'Kuala Lumpur (KUL)',value:'KUL'},{title:'Penang (PEN)',value:'PEN'}]);
  assert.deepEqual(ltParseFlightRoute('Kochi to Qatar'),{origin:'COK',destination:'DOH'});
  assert.deepEqual(ltParseFlightRoute('erode to dubai'),{origin:'CJB',destination:'DXB'});
  // Airline names are not countries; a city named with its country keeps the city.
  assert.deepEqual(ltParseFlightRoute('muscat to calicut by oman air'),{origin:'MCT',destination:'CCJ'});
  assert.equal(ltRoutePlaceChoice('penang malaysia to chennai'),null);
  // CRM labels take the country's main airport.
  assert.equal(TRAVEL_CRM_PARSERS.routeOf('trichy to malaysia'),'Trichy → Kuala Lumpur');
});

test('round trip wording: trip type and return date are read from what the customer types',()=>{
  const now=new Date('2026-11-24T00:00:00Z');
  assert.equal(ltParseChatTripType('round trip',now).trip_type,'round_trip');
  assert.equal(ltParseChatTripType('one way only',now).trip_type,'one_way');
  assert.equal(ltParseChatTripType('return ticket also',now).trip_type,'round_trip');
  assert.equal(ltParseChatTripType('up and down ticket',now).trip_type,'round_trip');
  assert.deepEqual(ltParseChatTripType('dubai to kochi 20 dec return 27 dec',now),{departure_text:'dubai to kochi 20 dec ',trip_type:'round_trip',return_date:'2026-12-27'});
  assert.equal(ltParseChatTripType('dubai to kochi 20 Dec to 27 Dec',now).return_date,'2026-12-27');
  assert.equal(ltParseChatTripType('dubai to kochi 20 dec',now).trip_type,undefined);
  assert.equal(ltParseChatTripType('flight back home',now).trip_type,undefined);
  // Short follow-ups after fares switch the trip type; full new requests do not.
  assert.equal(ltChatTripSwitch('round trip').trip_type,'round_trip');
  assert.equal(ltChatTripSwitch('need return on 5 jan').trip_type,'round_trip');
  assert.equal(ltChatTripSwitch('dubai to kochi 20 dec return 27 dec'),null);
});

test('round-trip fares that list the way back still match the route, and the return leg is read',()=>{
  const fare={itinerary:[{origin:'SHJ',destination:'CCJ',departureTime:'2026-12-20T20:00'},{origin:'CCJ',destination:'SHJ',departureTime:'2026-12-27T09:00',arrivalTime:'2026-12-27T11:30',flightNumber:'G9 455'}]};
  assert.equal(ltExactRouteOffers([fare],'SHJ','CCJ').length,0,'one way: must end at the destination');
  assert.equal(ltExactRouteOffers([fare],'SHJ','CCJ','round_trip').length,1);
  assert.deepEqual(ltOfferReturnLeg(fare,'CCJ'),{departureTime:'2026-12-27T09:00',arrivalTime:'2026-12-27T11:30',flightNumber:'G9 455',airline:'',stops:0,duration:0});
  assert.equal(ltOfferReturnLeg({raw:{returnFlight:{flightNumber:'AI 6510',departureTime:'2026-12-27T09:00'}}}).flightNumber,'AI 6510');
  assert.equal(ltOfferReturnLeg({itinerary:[fare.itinerary[0]]},'CCJ'),null);
});

test('misspelt places are matched to the right airport or country, everyday words are not',()=>{
  assert.equal(ltFuzzyPlace('Malasiya').place,'Malaysia');
  assert.equal(ltFuzzyPlace('Malasia').place,'Malaysia');
  assert.equal(ltFuzzyPlace('thailnd').place,'Thailand');
  assert.equal(ltFuzzyPlace('coimbator').code,'CJB');
  assert.equal(ltFuzzyPlace('singapur').code,'SIN');
  assert.equal(ltFuzzyPlace('abu dabi').code,'AUH');
  for(const w of ['return','flight','salam','hello','ticket','tomorrow'])assert.equal(ltFuzzyPlace(w),null,w);
  assert.deepEqual(ltParseFlightRoute('trichi to dubay'),{origin:'TRZ',destination:'DXB'});
  assert.equal(ltRoutePlaceChoice('Trichy To Malasiya\n\n29 Dec 2026\n\nReturn 30 Jan 2027').place,'Malaysia');
  assert.equal(ltRoutePlaceChoice('I need to book flight to Malasiya').place,'Malaysia');
});

test('flight suggestions: closest places, routes from a known airport, nearby dates and airports',()=>{
  assert.equal(ltSuggestPlaces('Madhuri')[0].code,'IXM');
  assert.equal(ltSuggestPlaces('Kolkatta')[0].code,'CCU');
  assert.equal(ltSuggestPlaces('Salm')[0].place,'Salem');
  assert.deepEqual(ltSuggestPlaces('xyzabc'),[]);
  const own=ltSuggestRouteRows('TRZ','destination',[{value:'TRZ to SIN'},{value:'DXB to COK'}]);
  assert.deepEqual(own[0],{title:'Trichy → Singapore',value:'TRZ to SIN'},'the agency\'s own route first');
  assert.ok(own.every(r=>r.value.startsWith('TRZ to ')));
  assert.ok(ltSuggestRouteRows('DXB','origin').every(r=>r.value.endsWith(' to DXB')));
  const rows=ltNoFareSuggestionRows({origin:'DXB',destination:'CCJ',departure_date:'2026-11-25',trip_type:'one_way',adults:1},new Date('2026-11-24T00:00:00Z'));
  assert.ok(!rows.some(r=>r.value.includes('2026-11-24')),'never today or a past date');
  assert.ok(rows.some(r=>r.value==='flight DXB to CCJ 2026-11-26 one way, 1 adult'));
  assert.ok(rows.some(r=>r.value==='flight SHJ to CCJ 2026-11-25 one way, 1 adult'));
  assert.ok(rows.some(r=>r.value==='flight DXB to CNN 2026-11-25 one way, 1 adult'));
  assert.ok(rows.length<=9);
});
