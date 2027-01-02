import test from 'node:test';
import assert from 'node:assert/strict';
import {taGivenPlan,taGroundDays} from './travel-given-plan.js';
import {taAiItinerary} from './travel-ai-itinerary.js';
import {taChatDraftItin} from './worker.js';

const EBC=`Everest Base Camp trek with KMC

*Day 1: Arrival in Kathmandu (1,400m)*
• Airport pickup, transfer to Thamel
• Dinner and briefing
Day 2 - Fly to Lukla, trek to Phakding
Flight at 6:30 AM. Trek 8 km
Meals: B, L, D
Day 3-4: Namche Bazaar & acclimatisation
Hike to Everest View Hotel
Day 5 Trek to Tengboche

Inclusions:
- Permits
- Porter`;
const flat=p=>p.days.map(d=>[d.day_no,d.title,...d.items.map(i=>i.description)]);

test('a plan with day headings is kept word for word, day for day', ()=>{
  const p=taGivenPlan(EBC);
  assert.deepEqual(flat(p),[
    [1,'Arrival in Kathmandu (1,400m)','Airport pickup, transfer to Thamel','Dinner and briefing'],
    [2,'Fly to Lukla, trek to Phakding','Flight at 6:30 AM. Trek 8 km','Meals: B, L, D'],
    [3,'Namche Bazaar & acclimatisation','Hike to Everest View Hotel'],[4,'Namche Bazaar & acclimatisation'],
    [5,'Trek to Tengboche'],
  ]);
  assert.equal(p.notes,'Everest Base Camp trek with KMC\nInclusions:\nPermits\nPorter');
});
test('headings on one line, Day 0, gaps, and mentions of a day inside a sentence', ()=>{
  assert.deepEqual(flat(taGivenPlan('DAY 01 - Golconda Fort, Seven Tombs. DAY 02 - Salar Jung Museum')),[[1,'Golconda Fort, Seven Tombs.'],[2,'Salar Jung Museum']]);
  assert.deepEqual(flat(taGivenPlan('Day 0: Report at Kozhikode\nDay 1: Bus to Manali\nSame hotel as on Day 0 - near the bus stand\nDay 3: Trek')),
    [[0,'Report at Kozhikode'],[1,'Bus to Manali','Same hotel as on Day 0 - near the bus stand'],[3,'Trek']]);
  assert.equal(taGivenPlan('5 nights in Bali with breakfast'),null);
  assert.equal(taGivenPlan('Full day sightseeing. Holiday 5: no'),null);
});
test('long days lose nothing, and an "Includes" line in the middle stays in its day', ()=>{
  const long=Array.from({length:60},(_,i)=>`Stop number ${i+1} on the way.`).join(' ');
  const p=taGivenPlan(`Day 1: Drive\n${long}\nIncludes: lunch\nDay 2: Home`);
  assert.equal(p.days[0].items.map(i=>i.description).join(' '),long+' Includes: lunch');
  assert.ok(p.days[0].items.every(i=>i.description.length<=450)); assert.equal(p.notes,'');
  assert.deepEqual(taChatDraftItin({name:'X'},p.days).days[0].items.map(i=>i.description),p.days[0].items.map(i=>i.description));
  assert.deepEqual(taChatDraftItin({name:'X'},taGivenPlan('Day 0: A\nDay 1: B').days).days.map(d=>d.day_no),[0,1]);
});
test('the AI is not called for a day-wise plan, whatever the nights say', async ()=>{
  const never=async()=>{ throw new Error('AI called'); };
  const a=await taAiItinerary({name:'EBC',nights:1,notes:EBC},never); assert.equal(a.source,'given'); assert.equal(a.days.length,5);
  const b=await taAiItinerary({name:'EBC',notes:'Day 1: old plan'},never,{plan:'Day 1: New plan\nDay 2: Return'});
  assert.deepEqual(b.days.map(d=>d.title),['New plan','Return']);
});
test('without day headings the AI may only split: invented lines are dropped, omissions reported', async ()=>{
  const text='We reach Manali by bus and rest. Next day trek to Jobra, camp there. Return to Manali on the last day.';
  const reply={days:[{title:'Manali',items:['We reach Manali by bus and rest.','Visit Hadimba Temple']},{title:'Solang Valley',items:['Next day trek to Jobra, camp there.']}]};
  let temp; const out=await taAiItinerary({name:'Hampta',nights:2},async(s,u,o)=>{ temp=o?.temperature; return JSON.stringify(reply); },{plan:text});
  assert.equal(temp,0);
  assert.deepEqual(flat(out),[[1,'Manali','We reach Manali by bus and rest.'],[2,'','Next day trek to Jobra, camp there.']]);
  assert.deepEqual(out.missing,['Return to Manali on the last day.']);
  assert.equal(taGroundDays(JSON.stringify({days:[{title:'Paris',items:['Eiffel Tower']}]}),text),null);
  assert.match((await taAiItinerary({name:'H'},async()=>'{"days":[{"title":"Paris","items":["Louvre"]}]}',{plan:text})).error,/Write "Day 1"/);
});

test('other ways to write a day heading, and several days on one line', ()=>{
  const T=t=>taGivenPlan(t)?.days.map(d=>[d.day_no,d.title,...d.items.map(i=>i.description)]);
  for(const [a,b] of [['1st Day: Manali','2nd Day: Chika'],['D1 Manali','D2 Chika'],['D-1: Manali','D-2: Chika'],['Day One: Manali','Day Two - Chika'],['*DAY 01* Manali','*DAY 02* Chika']]) assert.deepEqual(T(a+'\n'+b),[[1,'Manali'],[2,'Chika']],a);
  assert.deepEqual(T('Day 1 Manali arrival, Day 2 Chika trek, Day 3 Balu ka Ghera'),[[1,'Manali arrival'],[2,'Chika trek'],[3,'Balu ka Ghera']]);
  assert.deepEqual(T('Day 1: Manali\nRest, as on the day 2 of last year\nDay off for shopping\nDay 2: Chika'),[[1,'Manali','Rest, as on the day 2 of last year','Day off for shopping'],[2,'Chika']]);
  for(const t of ['Full day tour\nDay trip to Agra','D.S.P. Road hotel','2nd day free for guests over 60? ask']) assert.equal(T(t)?.length>1,false,t);
});
