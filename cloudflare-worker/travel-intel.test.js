import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { xiOn, xiConfig, xiSettingsPatch, xiReadMessage, xiMergeSignals, xiFacts, xiScore, xiStall, xiAlternatives, xiMessage, xiBand, xiVerdict, xiRadar, xiGroups,
  xiNextTrips, xiLearn, xiCleanOptions, xiTotal, xiVisaNote, xiOutcome, xiMask, xiExample, xiCleanContext } from './travel-intel.js';
import { xiHandleRoute, xiRefresh, xiRunAll } from './travel-intel-routes.js';
import { XI_DEPS } from './worker.js';

const NOW=Date.now(), TODAY=new Date(NOW).toISOString().slice(0,10), iso=h=>new Date(NOW+h*36e5).toISOString(), dplus=n=>new Date(NOW+n*864e5).toISOString().slice(0,10);
const F=o=>({id:1,name:'Asha Nair',phone:'971501234567',owner:'',ts:'quote_sent',ts_at:iso(-80),due:'',created:iso(-100),type:'',route:'Kochi → Dubai',from:'COK',to:'DXB',iso:'AE',label:'Dubai',depart:dplus(12),ret:'',out:'open',opt:false,in_at:iso(-80),msg_at:iso(-75),...o});

test('settings: off unless a travel account says Yes; other accounts cannot switch it on',()=>{
  assert.equal(xiOn({industry:'travel'}),false);
  assert.equal(xiOn({industry:'travel',travel_intel_enabled:'Yes'}),true);
  assert.equal(xiOn({industry:'jewellery',travel_intel_enabled:'Yes'}),false);
  assert.ok(xiSettingsPatch({enabled:true},{industry:'jewellery'}).error);
  const p=xiSettingsPatch({enabled:true,config:{stall_days:99,features:{radar:false}}},{industry:'travel'}).fields, c=xiConfig(p);
  assert.equal(p.travel_intel_enabled,'Yes'); assert.equal(c.stall_days,30); assert.equal(c.features.radar,false); assert.equal(c.features.rescue,true);
  assert.ok(xiSettingsPatch({config:{template:'Bad Name'}},{industry:'travel'}).error);
  assert.equal(xiConfig({travel_intel_config:'not json'}).stall_days,2);
  assert.equal(xiVisaNote({visa_notes:'UAE: 30 day visa\nSaudi Arabia: e-visa'},'AE','uae'),'30 day visa');
});

test('reading a customer message',()=>{
  assert.equal(xiReadMessage('This is too expensive').obj,'price');
  assert.equal(xiReadMessage('I got a better price from other agency').obj,'competitor');
  assert.equal(xiReadMessage('makemytrip is showing the same').obj,'competitor');
  assert.equal(xiReadMessage('I will discuss with my wife').obj,'family');
  assert.equal(xiReadMessage('is visa included?').obj,'documents');
  assert.equal(xiReadMessage('my leave is not approved').obj,'dates');
  assert.equal(xiReadMessage('ok thank you').obj,undefined);
  const b=xiReadMessage('budget is AED 2,500 per person for 2 adults and 1 child'); assert.deepEqual([b.budget,b.budget_cur,b.budget_pp,b.pax],[2500,'AED',true,3]);
  assert.equal(xiReadMessage('budget around 1.5 lakh rupees').budget,150000);
  assert.equal(xiReadMessage('under 30 days').budget,undefined);
  assert.equal(xiReadMessage('budget is 5 to 6 days').budget,undefined);
  const s=xiMergeSignals(xiMergeSignals({},'too costly',iso(-5)),'ok 4 pax',iso(-1)); assert.equal(s.obj,'price'); assert.equal(s.pax,4);
});

test('score: reasons add up, and a passed date or silence takes away',()=>{
  const hot=xiScore(F({depart:dplus(3),in_at:iso(-6),msg_at:iso(-20),ts:'negotiating'}),{now:NOW,today:TODAY,sig:{ask:'is it available?',pax:5}});
  assert.equal(hot.level,'hot'); assert.match(hot.why.map(w=>w.t).join('|'),/Waiting for our reply for 6 h: “is it available\?”/);
  const cold=xiScore(F({depart:dplus(-3),ts:'',in_at:iso(-900),msg_at:iso(-890)}),{now:NOW,today:TODAY}); assert.equal(cold.level,'cool');
  assert.ok(xiScore(F(),{now:NOW,today:TODAY,link:{choice:'o1',choice_title:'A'}}).score>xiScore(F(),{now:NOW,today:TODAY}).score);
});

test('stall reason',()=>{
  const x={now:NOW,today:TODAY,stall_days:2};
  assert.equal(xiStall(F(),x).reason,'silent');
  assert.equal(xiStall(F(),{...x,sig:{obj:'price',obj_at:iso(-80),quote:'too much'}}).reason,'price');
  assert.equal(xiStall(F({in_at:iso(-70)}),x).reason,'we_owe');
  assert.equal(xiStall(F({ts:'payment_pending'}),x).reason,'payment');
  assert.equal(xiStall(F({depart:''}),x).reason,'details');
  assert.equal(xiStall(F({msg_at:iso(-10)}),x),null);
  assert.equal(xiStall(F({out:'won'}),x),null); assert.equal(xiStall(F({opt:true}),x),null); assert.equal(xiStall(F({depart:dplus(-1)}),x),null);
});

const O=o=>({src:'group_fares',id:'1',title:'Kochi → Dubai',label:'Dubai',from:'COK',to:'DXB',iso:'AE',date:dplus(13),price:800,currency:'AED',seats:10,...o});
test('alternatives: only real, comparable offers',()=>{
  const last={per_person:1000,currency:'AED',kind:'fare'};
  const a=xiAlternatives(F(),[O(),O({id:'2',to:'JED',label:'Jeddah',iso:'SA'}),O({id:'3',date:dplus(40)}),O({id:'4',seats:0}),O({id:'5',from:'DXB'}),O({id:'6',from:'CCJ',price:700}),O({id:'7',currency:'INR',price:9000}),
    O({id:'8',src:'package',title:'Dubai 4N',from:'',date:'',price:900})],{last,today:TODAY,sig:{pax:2}});
  assert.deepEqual(new Set(a.map(x=>x.id)),new Set(['1','6','7','8']));
  assert.equal(a.find(x=>x.id==='1').save,200); assert.equal(a.find(x=>x.id==='7').save,0); assert.equal(a.find(x=>x.id==='8').save,0);
  assert.match(a.find(x=>x.id==='6').why,/from CCJ instead of COK/);
  // Two places in one country are different trips; a country-only enquiry matches any place in it.
  assert.equal(xiAlternatives(F({to:'',iso:'IN',label:'Kashmir'}),[O({to:'',iso:'IN',label:'Kerala',title:'Kerala 3N'})],{today:TODAY}).length,0);
  assert.equal(xiAlternatives(F({to:'',iso:'IN',label:'India',from:''}),[O({to:'',iso:'IN',label:'Kerala',title:'Kerala 3N'})],{today:TODAY}).length,1);
});

test('messages never say a price is lower when it is not',()=>{
  const alts=[{...O(),save:200}];
  assert.match(xiMessage(F(),'price',{alts}),/AED 800 per person, AED 200 less than the earlier quote/);
  assert.doesNotMatch(xiMessage(F(),'price',{alts:[{...O(),save:0}]}),/AED/);
  assert.match(xiMessage(F({name:'971501234567'}),'silent',{}),/^Hi there, /);
  assert.match(xiMessage(F({depart:''}),'details',{}),/travel date and number of travellers\./);
  assert.match(xiMessage(F(),'details',{}),/share your number of travellers\./);
});

test('fare band says nothing until it has enough prices',()=>{
  const rows=n=>Array.from({length:n},(_,i)=>({per_person:100+i*10,currency:'AED',won:i%2}));
  assert.equal(xiVerdict(50,xiBand(rows(7)),'AED'),null);
  const b=xiBand(rows(9)); assert.equal(b.mid,140); assert.equal(xiVerdict(100,b,'AED').level,'low'); assert.equal(xiVerdict(140,b,'AED').level,'usual'); assert.equal(xiVerdict(200,b,'AED').level,'high'); assert.equal(xiVerdict(100,b,'INR'),null);
});

test('radar and groups',()=>{
  const facts=[1,2,3].map(i=>F({id:i,phone:'97150000000'+i,created:iso(-24*i),depart:dplus(10+i)}));
  const r=xiRadar(facts,[],TODAY); assert.equal(r[0].now,3); assert.match(r[0].note,/nothing on offer/); assert.equal(xiRadar(facts,[O()],TODAY)[0].offers,1);
  assert.equal(xiGroups(facts,new Map([[1,{pax:2}]]),4,TODAY)[0].pax,4); assert.equal(xiGroups(facts,new Map(),4,TODAY).length,0);
  assert.equal(xiGroups(facts.map(f=>({...f,phone:'971500000001'})),new Map([[1,{pax:9}]]),4,TODAY).length,0);
});

test('next trip: a year after the last one, not while an enquiry is open',()=>{
  const t=[{phone:'+971 50 123 4567',lead_id:5,name:'A',label:'Kochi',depart:dplus(-345)}];
  assert.equal(xiNextTrips(t,new Set(),45,TODAY)[0].days,20); assert.equal(xiNextTrips(t,new Set(['1501234567']),45,TODAY).length,0);
  const q=[-270,-180,-90].map(d=>({...t[0],depart:dplus(d)})); assert.equal(xiNextTrips(q,new Set(),45,TODAY)[0].days,0);
  assert.equal(xiNextTrips([...t,{...t[0],depart:dplus(5)}],new Set(),45,TODAY).length,0);
});

test('learning needs at least five closed enquiries',()=>{
  const mk=(n,out,o)=>Array.from({length:n},(_,i)=>F({id:i+(out==='won'?100:0),out,owner:'a@x.com',...o}));
  const l=xiLearn([...mk(3,'won',{ts_at:dplus(0)}),...mk(3,'lost',{why:'Price too high'})],new Map()); assert.deepEqual([l.won,l.lost,l.reasons[0].label,l.agents[0].rate],[3,3,'Price too high',50]);
  assert.equal(xiLearn(mk(4,'won'),new Map()).agents.length,0); assert.equal(xiOutcome({TravelStatus:'ticket_issued'}),'won'); assert.equal(xiOutcome({Stage:'lost'}),'lost');
});

test('option page: totals and checks',()=>{
  assert.ok(xiCleanOptions([]).error); assert.ok(xiCleanOptions([{title:'A',price:0,currency:'AED'}]).error);
  assert.match(xiCleanOptions([{title:'A',price:1,currency:'AED'},{title:'B',price:1,currency:'INR'}]).error,/one currency/);
  const {options}=xiCleanOptions([{title:'A',price:'1,000',currency:'aed',extras:[{label:'Visa',price:350}]}]); assert.equal(xiTotal(options[0],3),4050); assert.equal(xiTotal({...options[0],per:'total'},3),2050);
});

/* ── routes ── */
class St{ constructor(db,sql,a=[]){this.db=db;this.sql=sql;this.a=a;} bind(...a){return new St(this.db,this.sql,a);}
  async run(){const r=this.db.prepare(this.sql).run(...this.a);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}
  async first(){return this.db.prepare(this.sql).get(...this.a)||null;} async all(){return {results:this.db.prepare(this.sql).all(...this.a)};} }
function world(){
  const db=new DatabaseSync(':memory:'), env={DB:{prepare:s=>new St(db,s)}};
  db.exec(`CREATE TABLE lead_messages(id INTEGER PRIMARY KEY, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT, kind TEXT, sender_type TEXT)`);
  const w={db,env,asked:[],notes:'',sent:[],told:[],calls:0,window:true,ai:'',client:{Id:7,industry:'travel',client_name:'Sky Tours',deal_currency:'AED',travel_intel_enabled:'Yes',tables:{}},
    leads:[
      {Id:1,Name:'Asha Nair',Phone:'971501234567',Owner:'a@x.com',Stage:'qualified',Date:TODAY,Destination:'Dubai',TravelRoute:'Kochi → Dubai',TravelDates:dplus(12),TravelStatus:'quote_sent',TravelStatusAt:iso(-90),LastCustomerMsgAt:iso(-80),LastAgentMsgAt:iso(-79)},
      {Id:2,Name:'Ben',Phone:'971502222222',Owner:'b@x.com',Stage:'new',Date:TODAY,TravelRoute:'Kochi → Dubai',TravelDates:dplus(13),LastCustomerMsgAt:iso(-5),LastAgentMsgAt:iso(-9)}],
    trips:[{Id:50,lead_id:9,client_phone:'971509999999',client_name:'Old',destination:'Dubai',departure_date:dplus(-345),adults:2,sell_price:3000,currency:'AED',status:'completed'}],
    offers:[O({price:700})]};
  w.db.prepare(`INSERT INTO lead_messages VALUES(1,1,7,'user','too expensive, we are 2 adults',?,'','')`).run(iso(-80));
  w.deps={...XI_DEPS, json:(d,s=200)=>new Response(JSON.stringify(d),{status:s}),
    requireSession:async r=>{ const e=r.headers.get('x-me'); return e?{cid:7,email:e}:null; }, getClientById:async()=>w.client,
    isAdmin:(c,e)=>e==='boss@x.com', seesAll:(c,e)=>e==='boss@x.com', saveClient:async(e,cid,f)=>Object.assign(w.client,f),
    listLeads:async()=>{ w.calls++; return w.leads; }, listTrips:async()=>w.trips, offers:async()=>w.offers,
    windowOpen:async()=>w.window, send:async(env,c,p,m)=>{ if(w.fail) throw Object.assign(new Error('refused'),{status:502}); w.sent.push(m); return {via:w.window?'chat':'template'}; },
    generate:async(e,c,sys,user)=>{ w.asked.push({sys,user}); return /You read one/.test(sys)?w.notes:w.ai; }, notify:async(env,c,to,m)=>{ w.told.push({to,...m}); }, rateLimit:async()=>true, clientIp:()=>'1.1.1.1', logo:()=>''};
  w.req=async(m,p,b,me='boss@x.com')=>{ const r=await xiHandleRoute(new Request('https://w/travel-intel/'+p,{method:m,headers:me?{'x-me':me}:{},...(b?{body:JSON.stringify(b)}:{})}),env,w.deps,{waitUntil:()=>{}}); return {status:r.status,...await r.json()}; };
  return w;
}
const tables=w=>w.db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'int_%'`).all().length;

test('while off: nothing is read, stored, scheduled or open to the public',async()=>{
  const w=world(); w.client.travel_intel_enabled='';
  for(const [m,p] of [['GET','board'],['GET','lead?lead_id=1'],['POST','send'],['GET','radar'],['POST','refresh']]){ const r=await w.req(m,p,m==='POST'?{lead_id:1,text:'x'}:null); assert.equal(r.status,403,p); assert.equal(r.code,'off'); }
  assert.equal(await xiRunAll(w.env,[w.client,{Id:8}],w.deps),0);
  assert.equal(w.calls,0); assert.equal(tables(w),0); assert.equal(w.sent.length,0);
  const s=await w.req('GET','settings'); assert.equal(s.enabled,false); assert.equal(tables(w),0);
  assert.equal((await w.req('GET','board',null,'')).status,401);
});
test('only admins switch it',async()=>{
  const w=world(); w.client.travel_intel_enabled='';
  assert.equal((await w.req('PUT','settings',{enabled:true},'a@x.com')).status,403);
  assert.equal((await w.req('PUT','settings',{enabled:true})).enabled,true); assert.equal(w.client.travel_intel_enabled,'Yes');
});
test('board: call list, rescue with reason, next trips; agents see only their own',async()=>{
  const w=world(), b=await w.req('GET','board');
  assert.deepEqual(new Set(b.calls.map(x=>x.id)),new Set([1,2])); assert.equal(b.calls[0].id,2);
  assert.deepEqual(b.rescue.map(x=>[x.id,x.reason,x.options]),[[1,'price',1]]);
  assert.equal(b.refresh_note,'');
  const a=await w.req('GET','board',null,'a@x.com'); assert.deepEqual(a.calls.map(x=>x.id),[1]); assert.equal((await w.req('GET','lead?lead_id=2',null,'a@x.com')).status,403);
  assert.equal((await w.req('GET','radar',null,'a@x.com')).status,403);
  assert.equal(w.calls,1,'the second look uses what is stored');
});
test('a switched-off part disappears from the board and its routes refuse',async()=>{
  const w=world(); w.client.travel_intel_config=JSON.stringify({features:{rescue:false,links:false}});
  const b=await w.req('GET','board'); assert.equal(b.rescue,undefined); assert.ok(b.calls);
  assert.equal((await w.req('POST','link',{lead_id:1,options:[{title:'A',price:1,currency:'AED'}]})).code,'feature_off');
});
test('brief and draft; an invented AI price is refused',async()=>{
  const w=world(); await w.req('GET','board');
  await w.req('POST','fares',{lead_id:1,amount:2000,pax:2,currency:'AED'});
  const l=await w.req('GET','lead?lead_id=1'); assert.equal(l.stall.reason,'price'); assert.equal(l.alternatives[0].save,300); assert.equal(l.last_price.per_person,1000);
  const d=await w.req('POST','draft',{lead_id:1}); assert.match(d.text,/AED 700 per person, AED 300 less/); assert.equal(w.sent.length,0);
  w.ai='{"message":"Hi Asha, we can do AED 450 today!"}'; const bad=await w.req('POST','draft',{lead_id:1,ai:true}); assert.equal(bad.ai,false); assert.match(bad.ai_note,/price/);
  w.ai='{"message":"Hi Asha, we have AED 700 per person. Shall I send details?"}'; const ok=await w.req('POST','draft',{lead_id:1,ai:true}); assert.equal(ok.ai,true);
});
test('send once, then it leaves the rescue list and the reply is counted',async()=>{
  const w=world(); await w.req('GET','board');
  w.fail=true; assert.equal((await w.req('POST','send',{lead_id:1,text:'hi',reason:'price'})).status,502); w.fail=false;
  assert.equal((await w.req('POST','send',{lead_id:1,text:'hi',reason:'price'})).ok,true); assert.equal((await w.req('POST','send',{lead_id:1,text:'hi',reason:'price'})).status,409);
  assert.equal(w.sent.length,1); assert.equal((await w.req('GET','board')).rescue.length,0);
  await new Promise(r=>setTimeout(r,5)); w.leads[0]={...w.leads[0],LastCustomerMsgAt:new Date(Date.now()+1000).toISOString(),TravelStatus:'booking_closed',TravelStatusAt:new Date(Date.now()+1000).toISOString()};
  await xiRefresh(w.env,w.client,w.deps,{force:true}); const r=await w.req('GET','results'); assert.deepEqual([r.results.sent,r.results.replied,r.results.won],[1,1,1]);
  w.leads[1].OptOut='Yes'; await xiRefresh(w.env,w.client,w.deps,{force:true}); assert.equal((await w.req('POST','send',{lead_id:2,text:'hi'})).status,400);
});
test('a failed lead read keeps what is stored; a deleted lead goes',async()=>{
  const w=world(); await w.req('GET','board'); const n=()=>w.db.prepare('SELECT COUNT(*) n FROM int_leads').get().n; assert.equal(n(),2);
  const ok=w.deps.listLeads; w.deps.listLeads=async()=>{ throw new Error('HTTP 502'); }; const r=await xiRefresh(w.env,w.client,w.deps,{force:true}); assert.deepEqual(r.failed,['enquiries']); assert.equal(n(),2);
  w.deps.listLeads=ok; w.leads.pop(); await xiRefresh(w.env,w.client,w.deps,{force:true}); assert.equal(n(),1);
});
test('price watch tells the agent once',async()=>{
  const w=world(); await w.req('GET','board'); assert.equal((await w.req('POST','watch',{lead_id:1,target:600,currency:'AED'})).hit,null);
  w.offers=[O({price:590})]; await xiRefresh(w.env,w.client,w.deps,{force:true}); await xiRefresh(w.env,w.client,w.deps,{force:true});
  assert.equal(w.told.length,1); assert.deepEqual(w.told[0].to,['a@x.com']); const b=await w.req('GET','board'); assert.equal(b.watches[0].status,'hit');
  assert.match((await w.req('POST','draft',{lead_id:1,kind:'watch'})).text,/AED 590/);
});
test('option page: open, vote, choose, ask, expire, switch off',async()=>{
  const w=world(); await w.req('GET','board');
  const l=await w.req('POST','link',{lead_id:1,pax:2,options:[{title:'Budget',price:700,currency:'AED'},{title:'Comfort',price:900,currency:'AED'}]}); const t=l.token;
  const p=await w.req('GET','public?t='+t,null,''); assert.equal(p.page.options[0].total,1400); assert.equal(p.page.options[0].cheapest,true); assert.equal(p.page.name,'Asha');
  assert.doesNotMatch(JSON.stringify(p),/971501234567|a@x\.com|Nair/);
  assert.equal(w.db.prepare('SELECT opens FROM int_links').get().opens,0); await w.req('GET','public?seen=1&t='+t,null,''); assert.equal(w.db.prepare('SELECT opens FROM int_links').get().opens,1);
  assert.equal((await w.req('POST','public',{t,action:'vote',option_id:'o2'},'')).status,400);
  await w.req('POST','public',{t,action:'vote',option_id:'o2',name:'Mum'},''); const v=await w.req('POST','public',{t,action:'vote',option_id:'o1',name:'mum'},''); assert.deepEqual(v.page.options.map(o=>o.votes),[['mum'],[]]);
  for(let i=0;i<2;i++) await w.req('POST','public',{t,action:'choose',option_id:'o2'},''); assert.equal(w.told.length,1); assert.match(w.told[0].body,/Comfort/);
  assert.equal((await w.req('GET','board')).chosen[0].choice,'Comfort');
  w.db.exec(`UPDATE int_links SET valid_until='2020-01-01'`); assert.equal((await w.req('POST','public',{t,action:'choose',option_id:'o1'},'')).status,410);
  w.client.travel_intel_enabled='No'; assert.equal((await w.req('GET','public?t='+t,null,'')).status,404); w.client.travel_intel_enabled='Yes';
  await w.req('POST','link/revoke',{token:t}); assert.equal((await w.req('GET','public?t='+t,null,'')).status,404); assert.equal((await w.req('GET',"public?t='x",null,'')).status,404);
});
test('fares by place, radar and guardian',async()=>{
  const w=world(); w.db.exec(`CREATE TABLE tv_links(client_id,lead_id,profile_id); CREATE TABLE pp_profiles(id,client_id,name,date_of_birth,data_json); CREATE TABLE pp_documents(profile_id,client_id,type,number,expiry_date,state,data_json);
    INSERT INTO tv_links VALUES(7,1,3); INSERT INTO pp_profiles VALUES(3,7,'Asha','','{}'); INSERT INTO pp_documents VALUES(3,7,'passport','P1','${dplus(30)}','valid','{}')`);
  const b=await w.req('GET','board'); assert.equal(b.guardian[0].id,1); assert.match(b.guardian[0].issues[0].message,/passport expires/); assert.doesNotMatch(JSON.stringify(b),/"P1"/);
  const f=await w.req('GET','fares?dest=Dubai'); assert.ok(f.rows.length>=2); assert.equal(f.rows.find(r=>r.src==='trip').per_person,1500);
  const r=await w.req('GET','radar'); assert.equal(r.destinations[0].now,2);
});

/* ── the real worker wiring, with NocoDB and Chatwoot answered here ── */
test('worker deps: places, live offers only, and sending',async()=>{
  assert.deepEqual(XI_DEPS.place('Dubai'),{from:'',to:'DXB',iso:'AE'}); assert.deepEqual(XI_DEPS.place('UAE'),{from:'',to:'',iso:'AE'}); assert.equal(XI_DEPS.place('Honeymoon').iso,'');
  assert.equal(XI_DEPS.baseFacts({Destination:'London'}).destination,'LHR');
  const rows={tp:[{Id:1,name:'Dubai 4N',destination:'Dubai',nights:4,sell_price:900,currency:'AED',status:'active'},{Id:2,name:'Old',destination:'Dubai',sell_price:1,status:'inactive'},{Id:3,name:'No price',destination:'Dubai',status:'active'}],
    tg:[{Id:4,sector:'COK-DXB',departure_date:dplus(9),fare_price:700,currency:'AED',available_seats:5,status:'active'},{Id:5,sector:'COK-DXB',departure_date:dplus(-9),fare_price:7,currency:'AED',available_seats:5,status:'active'}]};
  const old=globalThis.fetch, seen=[];
  globalThis.fetch=async u=>{ seen.push(String(u)); const t=/tables\/(\w+)\/records/.exec(String(u))?.[1]; return new Response(JSON.stringify({list:rows[t]||[]}),{status:200}); };
  try{
    const o=await XI_DEPS.offers({NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'x'},{Id:7,deal_currency:'AED',ta_table_ids:JSON.stringify({packages:'tp',group_fares:'tg'})});
    assert.deepEqual(o.map(x=>[x.src,x.id,x.from,x.to,x.price,x.seats]),[['package','1','','DXB',900,null],['group_fares','4','COK','DXB',700,5]]);
    assert.ok(seen.every(u=>u.includes('(client_id,eq,7)')));
  }finally{ globalThis.fetch=old; }
});

test('private numbers, names and links are taken out',()=>{
  assert.equal(xiMask('passport P1234567, call +971501234567, card 4111 1111 1111 1111, a@b.com, price 150000'),'passport [number], call [number], card [number], [email], price 150000');
  assert.equal(xiExample('Hi Asha, Dubai is AED 1,200 on 5/1. See https://x.co/a. Shall I hold it?','Asha Nair'),'Hi [name], Dubai is AED # on # See [link] Shall I hold it?');
  assert.equal(xiExample('ok','A'),'');
});
test('notes are kept only with the customer’s own words',()=>{
  const msgs=[{role:'user',content:'വില കൂടുതലാണ്, 3 പേർ',ts:iso(-3)},{role:'assistant',content:'budget 500?',ts:iso(-2)}];
  const c=xiCleanContext({summary:'Dubai trip',worries:[{type:'price',quote:'വില കൂടുതലാണ്'},{type:'family',quote:'invented words'},{type:'odd',quote:'3 പേർ'}],travellers:{count:3,quote:'3 പേർ'},budget:{amount:500,currency:'AED',quote:'budget 500?'}},msgs);
  assert.deepEqual(c.worries.map(w=>w.type),['price']); assert.equal(c.pax,3); assert.equal(c.budget,undefined); assert.equal(xiCleanContext({},msgs),null);
});
test('learning: notes once per new message, reason in any language, messages from notes and replies that won',async()=>{
  const w=world(), ins=w.db.prepare(`INSERT INTO lead_messages(lead_id,client_id,role,content,ts,kind,sender_type) VALUES(?,?,?,?,?,?,?)`);
  ins.run(2,7,'user','വില കൂടുതലാണ്',iso(-5),'',''); ins.run(2,7,'assistant','secret staff note',iso(-4),'note','agent');
  w.leads.push({Id:3,Name:'Omar Said',Phone:'971503333333',Stage:'won',Date:TODAY,TravelRoute:'Kochi → Dubai'}); ins.run(3,7,'user','too expensive',iso(-50),'',''); ins.run(3,7,'assistant','bot text that must not be learned at all',iso(-49),'','bot'); ins.run(3,7,'assistant','Omar, I can remove the hotel upgrade to save you AED 300. Shall I?',iso(-48),'','agent');
  await w.req('GET','board'); const l=await w.req('GET','lead?lead_id=2'); assert.equal(l.context_stale,true); assert.equal(l.context,null);
  w.notes=JSON.stringify({summary:'Wants Dubai, finds it costly',language:'Malayalam',worries:[{type:'price',quote:'വില കൂടുതലാണ്'}],next_step:'Offer a cheaper date'});
  assert.equal((await w.req('POST','context',{lead_id:2})).context.worries[0].type,'price'); await w.req('POST','context',{lead_id:2}); assert.equal(w.asked.length,1); assert.doesNotMatch(w.asked[0].user,/secret staff note/);
  assert.equal((await w.req('GET','lead?lead_id=2')).context_stale,false);
  w.ai='{"message":"ഹായ് Ben, AED 700 per person ആണ്. വിവരങ്ങൾ അയക്കട്ടെ?"}'; const d=await w.req('POST','draft',{lead_id:2,reason:'price',ai:true}); assert.equal(d.ai,true); assert.equal(d.learned,1);
  const p=w.asked.at(-1).user; assert.match(p,/Offer a cheaper date/); assert.match(p,/\[name\], I can remove the hotel upgrade to save you AED #/); assert.doesNotMatch(p,/Omar|bot text/);
  // A price only the customer named can not back one in our message.
  ins.run(2,7,'user','other agency gave AED 450',iso(-1),'',''); w.notes=''; await xiRefresh(w.env,w.client,w.deps,{force:true}); w.ai='{"message":"Hi Ben, AED 450 is fine!"}'; assert.equal((await w.req('POST','draft',{lead_id:2,ai:true})).ai,false);
  // Notes that name a price nobody wrote are not kept.
  w.notes='{"summary":"Agreed AED 999"}'; assert.notEqual((await w.req('POST','context',{lead_id:2})).context.summary,'Agreed AED 999');
  w.client.travel_intel_config=JSON.stringify({features:{learn:false}}); assert.equal((await w.req('POST','context',{lead_id:2})).code,'feature_off');
});
test('scheduled learning reads quiet quoted chats only, sends nothing',async()=>{
  const w=world(); w.notes='{"summary":"Wants Dubai"}'; await xiRunAll(w.env,[w.client],w.deps);
  assert.equal(w.asked.length,1); assert.equal(w.db.prepare('SELECT lead_id FROM int_context').get().lead_id,1); assert.equal(w.sent.length,0); assert.equal(w.told.length,0);
});
test('client flows stay as they are: reading and learning only write int_* tables and only GET from NocoDB',async()=>{
  const w=world(), wrote=new Set(), prep=w.env.DB.prepare; w.notes='{"summary":"Wants Dubai"}'; w.env.NOCODB_BASE='https://nc.test'; w.env.NOCODB_TOKEN='x';
  const spy=s=>{ const m=/^\s*(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM|ALTER TABLE)\s+(\w+)/i.exec(s); if(m) wrote.add(m[1]); return prep(s); };
  const old=globalThis.fetch, http=[]; globalThis.fetch=async(u,o)=>{ http.push([o?.method||'GET',String(u)]); return new Response(JSON.stringify(/meta\/tables/.test(u)?{columns:['Id','Name','Phone','Stage','TravelRoute'].map(title=>({title}))}:{list:[{Id:1,Name:'Asha',Phone:'971501234567',Stage:'new',TravelRoute:'Kochi → Dubai'}]}),{status:200}); };
  try{
    const lead=await XI_DEPS.listLeads(w.env,7,5000); assert.equal(lead.length,1); // the real reader: columns that are missing are not added
    w.env.DB.prepare=spy; await xiRunAll(w.env,[w.client],w.deps); await w.req('GET','board'); await w.req('GET','lead?lead_id=1'); w.ai='{"message":"Hi Asha, shall I check?"}'; await w.req('POST','draft',{lead_id:1,ai:true}); await w.req('GET','radar'); await w.req('GET','results');
  }finally{ globalThis.fetch=old; }
  assert.ok(http.length>=2); assert.deepEqual(http.filter(([m])=>m!=='GET'),[]);
  assert.ok(http.every(([,u])=>!/fields=[^&]*TravelTrips/.test(u)));
  assert.ok(wrote.size>3); assert.deepEqual([...wrote].filter(t=>!t.startsWith('int_')),[]); assert.equal(w.sent.length,0);
});

/* ── Connected modules ── */
async function modules(w){
  const {uoEnsureSchema}=await import('./umrah-ops-routes.js'), {tpEnsureSchema}=await import('./trip-file.js'), {tfEnsureSchema}=await import('./travel-accounts.js');
  w.client.ta_enabled='Yes'; w.client.umrah_ops_enabled='Yes'; w.client.authentik_email='boss@x.com';
  w.env.DB.batch=async l=>{ const o=[]; for(const x of l) o.push(await x.run()); return o; };
  await uoEnsureSchema(w.env); await tfEnsureSchema(w.env); await tpEnsureSchema(w.env);
  const {tppEnsureSchema}=await import('./packages-pro-routes.js'); await tppEnsureSchema(w.env);
  const run=(q,...a)=>w.db.prepare(q).run(...a), t=iso(0);
  run(`INSERT INTO uo_departures(id,client_id,package,depart_date,return_date,created_at,updated_at) VALUES(1,7,'Gold',?,?,?,?)`,dplus(10),dplus(20),t,t);
  run(`INSERT INTO uo_bookings(id,client_id,ref,departure_id,bus_id,status,pax,total,data_json,created_at,updated_at) VALUES(5,7,'UO-5',1,1,'confirmed',2,1000,?,?,?)`,JSON.stringify({main_name:'Asha Nair',main_phone:'0501234567'}),t,t);
  run(`INSERT INTO uo_bookings(id,client_id,ref,departure_id,bus_id,status,pax,total,data_json,created_at,updated_at) VALUES(6,8,'OTHER',1,1,'confirmed',2,1000,?,?,?)`,JSON.stringify({main_name:'Other agency',main_phone:'0501234567'}),t,t);
  run(`INSERT INTO uo_payments(client_id,receipt_no,kind,target_type,target_id,amount,created_at) VALUES(7,'R1','receipt','booking',5,400,?)`,t);
  run(`INSERT INTO uo_passengers(client_id,booking_id,departure_id,full_name,passport_no,created_at,updated_at) VALUES(7,5,1,'Omar','',?,?)`,t,t);
  run(`INSERT INTO uo_visas(client_id,ref,booking_id,visa_status,full_name,created_at,updated_at) VALUES(7,'V1',5,'received','Asha',?,?)`,t,t);
  run(`INSERT INTO tpp_bookings(client_id,ref,allotment_id,package_id,package_name,depart_date,return_date,name,phone,pax,total,collected,lead_id,data_json,created_at,updated_at) VALUES(7,'PK-1',1,'1','Bali',?,?,'Ben','971502222222',2,2000,500,'2',?,?,?)`,dplus(13),dplus(18),JSON.stringify({trip_id:60}),t,t);
  w.trips.push({Id:60,lead_id:2,client_phone:'971502222222',client_name:'Ben',destination:'Bali',departure_date:dplus(13),sell_price:2000,deposit:0,currency:'AED',status:'confirmed'},
    {Id:61,client_phone:'971507777777',client_name:'Walk In',destination:'Dubai',departure_date:dplus(2),return_date:dplus(6),sell_price:900,deposit:900,currency:'AED',status:'confirmed'});
  run(`INSERT INTO tp_services(client_id,trip_id,type,title,confirm_status) VALUES(7,61,'hotel','Rove Hotel','to_book')`);
}
test('connected: one customer across modules, nothing doubled, other accounts never read',async()=>{
  const w=world(); await modules(w); await w.req('GET','board');
  const a=(await w.req('GET','lead?lead_id=1')).connected; assert.deepEqual(a.records.map(r=>r.ref),['UO-5']);
  const u=a.records[0]; assert.equal(u.due,600); assert.deepEqual(u.issues.map(i=>i.key).sort(),['balance','passport','visa_ready']); assert.equal(JSON.stringify(a).includes('Other agency'),false);
  const b=(await w.req('GET','lead?lead_id=2')).connected; assert.deepEqual(b.records.map(r=>r.ref),['PK-1']); assert.equal(b.records[0].due,1500);
});
test('customer care: board, message, once; a booked trip is not chased',async()=>{
  const w=world(); await modules(w); const b=await w.req('GET','board');
  assert.deepEqual(b.care.map(x=>x.ref).sort(),['#61','PK-1','UO-5']); assert.equal(b.care.find(x=>x.ref==='#61').id,0);
  assert.match(b.care.find(x=>x.ref==='#61').issues.map(i=>i.text).join(' '),/Rove Hotel/);
  assert.ok(!b.calls.some(x=>x.id===2)); assert.ok(!b.rescue.some(x=>x.id===2)); // Ben is booked
  const q={lead_id:1,kind:'care',module:'umrah',record:5,issue:'balance'}, d=await w.req('POST','draft',q); assert.match(d.text,/AED 600 is still to pay/); assert.equal(d.reason,'care_balance');
  w.ai='{"message":"Hi Asha, AED 750 is due"}'; assert.equal((await w.req('POST','draft',{...q,ai:true})).ai,false); // wrong amount refused
  assert.equal((await w.req('POST','draft',{...q,issue:'back'})).status,404);
  await w.req('POST','send',{lead_id:1,kind:'care',reason:d.reason,text:d.text}); assert.equal(w.sent.length,1);
  const after=(await w.req('GET','board')).care.find(x=>x.ref==='UO-5'); assert.ok(!after.issues.some(i=>i.key==='balance'));
});
test('connected: module reminders are not repeated, permissions and switch are kept',async()=>{
  const w=world(); await modules(w); w.db.prepare(`UPDATE tpp_bookings SET data_json=?`).run(JSON.stringify({trip_id:60,wa_consent:true})); await w.req('GET','board');
  const r=(await w.req('GET','lead?lead_id=2')).connected.records[0].issues.find(i=>i.key==='balance'); assert.equal(r.auto,true); assert.equal(r.say,false);
  w.client.team_permissions=JSON.stringify({'a@x.com':{role:'agent',modules:['leads','chats']}});
  assert.equal((await w.req('GET','lead?lead_id=1',null,'a@x.com')).connected,null); assert.equal((await w.req('GET','board',null,'a@x.com')).care,undefined);
  assert.equal((await w.req('POST','remind',{lead_id:1,due_at:iso(24),note:'Call'},'a@x.com')).ok,true); assert.equal(w.db.prepare('SELECT assignee FROM travel_followups').get().assignee,'a@x.com');
  w.client.travel_intel_config=JSON.stringify({features:{connect:false}}); assert.equal((await w.req('GET','lead?lead_id=1')).connected,null); assert.equal((await w.req('GET','board')).care,undefined);
});
test('connected: reading the modules never writes to them',async()=>{
  const w=world(); await modules(w); await w.req('GET','board'); const wrote=new Set(), prep=w.env.DB.prepare;
  w.env.DB.prepare=s=>{ const m=/^\s*(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM|ALTER TABLE)\s+(\w+)/i.exec(s); if(m) wrote.add(m[1]); return prep(s); };
  await xiRefresh(w.env,w.client,w.deps,{force:true}); await w.req('GET','board'); await w.req('GET','lead?lead_id=1'); await w.req('POST','draft',{lead_id:1,kind:'care',module:'umrah',record:5,issue:'passport'});
  assert.ok(wrote.size); assert.deepEqual([...wrote].filter(t=>!t.startsWith('int_')),[]);
});

test('extras: visas and attestation for that country only, cheapest first; not a visa they already have',async()=>{
  const {xcExtras}=await import('./travel-intel-connect.js');
  const list=[{kind:'visa',id:'1',title:'UAE 60',iso:'AE',price:500},{kind:'visa',id:'2',title:'UAE 30',iso:'AE',price:300},{kind:'visa',id:'3',title:'Oman',iso:'OM',price:90},{kind:'car',id:'4',title:'Yaris',iso:'',price:120},{kind:'car',id:'5',title:'Prado',iso:'',price:400}];
  assert.deepEqual(xcExtras(list,{iso:'AE'}).map(x=>x.id),['2','1','4']); assert.deepEqual(xcExtras(list,{iso:'AE'},{visa:false}).map(x=>x.id),['4']);
});
