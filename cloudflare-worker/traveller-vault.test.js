// 🧳 Traveller Vault: pure rules (traveller-vault.js) and the routes / background jobs
// (traveller-vault-routes.js) against a real SQLite database standing in for D1. WhatsApp sends,
// the AI reading and NocoDB leads are fakes, so what is tested is the matching, the SQL and the flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  tvOn,tvCleanReading,tvMatchTraveller,tvReadiness,tvTripFromLead,tvChaseMessage,tvMatchAnswer,tvAskOptions,tvCleanSuggestions,
  tvMaskNationalId,tvSuggestionPatch,tvMismatches,tvSettings,TV_SUGGEST_RE,
} from './traveller-vault.js';
import {handleTravellers,tvAfterInbound,tvBeforeEngine} from './traveller-vault-routes.js';
import {mrzCheckDigit} from './umrah-pro.js';
import {sqliteD1} from './umrah-test-env.js';

const TODAY=new Date().toISOString().slice(0,10);
const addDays=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10);
const yymmdd=iso=>iso.slice(2,4)+iso.slice(5,7)+iso.slice(8,10);
// A real TD3 passport MRZ with correct check digits.
function mrz({surname,given,number,nat='IND',dob,sex='F',exp}){
  const l1=('P<'+nat+surname.toUpperCase()+'<<'+given.toUpperCase().replace(/ /g,'<')).padEnd(44,'<').slice(0,44);
  const pno=number.padEnd(9,'<'), d=yymmdd(dob), e=yymmdd(exp);
  const body=pno+mrzCheckDigit(pno)+nat+d+mrzCheckDigit(d)+sex+e+mrzCheckDigit(e)+'<'.repeat(14)+mrzCheckDigit('<'.repeat(14));
  const comp=body.slice(0,10)+body.slice(13,20)+body.slice(21,43);
  return [l1, body+mrzCheckDigit(comp)];
}
const passportAi=({surname,given,number,dob,exp,quality={readable:true,issues:[]}})=>{
  const [a,b]=mrz({surname,given,number,dob,exp});
  return {doc_type:'passport', quality, fields:{full_name:`${given} ${surname}`, document_number:number, date_of_birth:dob, expiry_date:exp, nationality:'Indian'}, mrz_line1:a, mrz_line2:b};
};

/* ── pure rules ── */
test('only travel agencies', ()=>{
  assert.equal(tvOn({industry:'travel'}),true);
  assert.equal(tvOn({ta_enabled:'Yes'}),true);
  assert.equal(tvOn({industry:'hospitality'}),false);
});

test('passport reading: MRZ-verified fields win, names title-cased, Aadhaar masked', ()=>{
  const ai=passportAi({surname:'Rahman',given:'Fathima',number:'X1234567',dob:'1990-05-02',exp:'2031-01-01'});
  ai.fields.document_number='X1234561';   // AI misread one digit — the MRZ check digits fix it
  const r=tvCleanReading(ai,TODAY);
  assert.equal(r.mrz_valid,true);
  assert.equal(r.fields.number,'X1234567');
  assert.equal(r.fields.first_name,'Fathima');
  assert.equal(r.fields.last_name,'Rahman');
  assert.equal(r.fields.gender,'female');
  assert.equal(tvMaskNationalId('1234 5678 9012'),'XXXXXXXX9012');
  const id=tvCleanReading({doc_type:'national_id',fields:{full_name:'A B',document_number:'123456789012'}},TODAY);
  assert.equal(id.fields.number,'XXXXXXXX9012');
  const bad=tvCleanReading({doc_type:'passport',quality:{readable:true,issues:['blurry']},fields:{}},TODAY);
  assert.equal(bad.quality_ok,false);
});

test('matching: same number, name + date of birth, two equal matches never auto-picked, dob conflict excluded', ()=>{
  const reading=tvCleanReading(passportAi({surname:'Rahman',given:'Fathima',number:'X1234567',dob:'1990-05-02',exp:'2031-01-01'}),TODAY);
  const fathima={id:1,first_name:'Fathima',last_name:'Rahman',linked:true,docs:[]};
  const ayaan={id:2,first_name:'Ayaan',last_name:'Rahman',linked:true,docs:[]};
  assert.deepEqual([tvMatchTraveller(reading,[ayaan,fathima]).profile_id,tvMatchTraveller(reading,[ayaan,fathima]).level],[1,'certain']);
  assert.equal(tvMatchTraveller(reading,[{id:9,first_name:'Someone',docs:[{type:'passport',number:'X1234567'}]}]).profile_id,9);
  assert.equal(tvMatchTraveller(reading,[{...fathima,date_of_birth:'1991-01-01'}]).level,'none');
  const twins=tvMatchTraveller(reading,[{...fathima,id:3},{...fathima,id:4}]);
  assert.equal(twins.profile_id,null); assert.equal(twins.level,'likely');
  const photo=tvCleanReading({doc_type:'photo',quality:{readable:true},fields:{}},TODAY);
  assert.deepEqual([tvMatchTraveller(photo,[fathima]).profile_id,tvMatchTraveller(photo,[fathima]).level],[1,'likely']);
  assert.equal(tvMatchTraveller(photo,[fathima,ayaan]).profile_id,null);
  assert.equal(tvMismatches(reading,{first_name:'Fathimah',last_name:'R',date_of_birth:'1990-05-03'}).map(m=>m.code).join(),'name_mismatch,dob_mismatch');
});

test('readiness: Umrah needs vaccination, 6-month rule, minor without an adult; chase message lists it', ()=>{
  const trip=tvTripFromLead({TravelTrips:JSON.stringify([{route:'Calicut → Jeddah',depart:addDays(30),ret:addDays(44)}]),Destination:'Umrah'},TODAY);
  assert.equal(trip.depart,addDays(30));
  const kid={id:1,first_name:'Ayaan',date_of_birth:addDays(-365*8),docs:[{type:'passport',number:'P1',expiry_date:addDays(100)},{type:'photo'}]};
  const rd=tvReadiness([kid],trip,{},{} ,TODAY);
  assert.deepEqual(rd.required,['passport','photo','vaccination']);
  const t=rd.travellers[0];
  assert.deepEqual(t.missing,['passport','vaccination']);   // expires inside 6 months: asked for again
  assert.ok(t.issues.some(i=>i.code==='six_months'));
  assert.ok(t.issues.some(i=>i.code==='minor_alone'));
  assert.equal(t.ready,false);
  const msg=tvChaseMessage(rd,{bookerName:'Rashid K',business:'Tripcod',trip});
  assert.match(msg,/^Hi Rashid,/); assert.match(msg,/Ayaan: passport \(photo page\) — the one we have expires soon, vaccination certificate/); assert.match(msg,/Tripcod/);
  assert.equal(tvChaseMessage(tvReadiness([{id:2,first_name:'A',docs:[{type:'passport',number:'P',expiry_date:addDays(900)},{type:'photo'}]}],{},{},{},TODAY)),'');
  assert.deepEqual(tvSettings({required:['passport','bogus'],capture:false}).required,['passport']);
});

test('answers and suggestions', ()=>{
  const opts=tvAskOptions([{id:1,first_name:'Fathima',last_name:'Rahman'},{id:2,first_name:'Fathima',last_name:'Rahman'}]);
  assert.notEqual(opts[0].title,opts[1].title);
  assert.equal(opts.at(-1).profile_id,'new');
  assert.equal(tvMatchAnswer('fathima rahman',opts).profile_id,1);
  assert.equal(tvMatchAnswer('3',opts).profile_id,'new');
  assert.equal(tvMatchAnswer('what is the price?',opts),null);
  const ts=[{id:5,first_name:'Khadeeja',relation:'parent'},{id:6,first_name:'Rashid',relation:'self'}];
  const s=tvCleanSuggestions({updates:[
    {traveller:'my mother',field:'special_needs',value:'Needs a wheelchair',quote:'umma needs wheelchair'},
    {traveller:'Rashid',field:'meal',value:'Vegetarian'},
    {traveller:'my son Ayaan',relation:'child',field:'new_traveller',value:'Ayaan'},
    {traveller:'Khadeeja',field:'new_traveller',value:'Khadeeja'},     // already on file
    {traveller:'me',field:'date_of_birth',value:'not a date'},
    {traveller:'x',field:'price',value:'100'},
  ]},ts);
  assert.deepEqual(s.map(x=>[x.profile_id,x.field,x.low_risk]),[[5,'special_needs',true],[6,'meal',true],[null,'new_traveller',false]]);
  assert.deepEqual(tvSuggestionPatch(s[0],{notes:'VIP'}),{notes:'VIP\n♿ Needs a wheelchair'});
  assert.ok(TV_SUGGEST_RE.test('my mother needs a wheelchair'));
  assert.ok(!TV_SUGGEST_RE.test('ok thanks'));
});

/* ── routes and background jobs against SQLite ── */
function setup(clientExtra={}){
  const DB=sqliteD1();
  DB.raw.exec(readFileSync(new URL('./migrations/0136_passenger_profiles.sql',import.meta.url),'utf8'));
  DB.raw.exec(`CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, attachment TEXT DEFAULT '{}', ts TEXT);
    CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER, conv_id TEXT, last_customer_at TEXT);`);
  const env={DB};
  const client={Id:7, industry:'travel', business_name:'Tripcod', ...clientExtra};
  const leads=new Map([[101,{Id:101, ClientId:7, Name:'Rashid K', Phone:'+919800000001', ConversationID:'55', Destination:'Umrah',
    TravelTrips:JSON.stringify([{route:'Calicut → Jeddah',depart:addDays(40),ret:addDays(54)}])}]]);
  const docs=new Map(), sent=[], buttons=[], recorded=[];
  const deps={
    json:(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{'Content-Type':'application/json'}}),
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:'7', email:t}:null; },
    getClient:async()=>client,
    leadOf:async(e,cid,id)=>leads.get(Number(id))||null,
    leadsByIds:async(e,cid,ids)=>ids.map(i=>leads.get(Number(i))).filter(Boolean),
    leadForBody:async()=>leads.get(101),
    readDoc:async(e,mime,b64)=>JSON.stringify(docs.get(b64)),
    generate:async()=>deps._ai,
    fetchMedia:async url=>({mime:'image/jpeg', base64:url}),
    sendText:async(e,c,cid,conv,text)=>{ sent.push({conv,text}); return true; },
    sendButtons:async(e,c,cid,conv,text,items)=>{ buttons.push({conv,text,items}); return items; },
    recordUser:async(e,leadId,cid,msg)=>{ recorded.push({leadId,msg}); },
    sleep:async()=>{},
  };
  const call=async(method,path,body)=>{
    const init={method,headers:{Authorization:'Bearer staff@x.com','Content-Type':'application/json'}};
    if(body!==undefined) init.body=JSON.stringify(body);
    const res=await handleTravellers(new Request('https://w.test'+path,init),env,deps);
    return {status:res.status, body:await res.json().catch(()=>null)};
  };
  let n=0;
  const inbound=async(url,ai,extra={})=>{ docs.set(url,ai); n++; return tvAfterInbound(env,deps,client,7,{body:{id:1000+n,conversation:{id:55}},parsed:{phone:'919800000001',convId:55,mediaType:'image',mediaUrl:url,text:''},wait:0,...extra}); };
  return {env,deps,client,leads,call,inbound,sent,buttons,recorded,DB};
}

test('a passport sent in chat makes the traveller, links them and saves the document; a second person gets their own profile', async ()=>{
  const t=setup();
  assert.equal(await t.inbound('https://cw/p1.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000)})),'applied');
  assert.equal(await t.inbound('https://cw/p2.jpg',passportAi({surname:'Rahman',given:'Fathima',number:'X1234567',dob:'1990-05-02',exp:addDays(2000)})),'applied');
  const {body}=await t.call('GET','/travellers/lead?lead_id=101');
  assert.deepEqual(body.travellers.map(x=>[x.name,x.relation]),[['Rashid K','self'],['Fathima Rahman','']]);
  const pp=body.travellers[1].docs.find(d=>d.type==='passport');
  assert.equal(pp.number_masked,'•••••567'); assert.equal(pp.verified,true); assert.equal(pp.source,'whatsapp');
  assert.deepEqual(body.readiness.required,['passport','photo','vaccination']);
  assert.equal(body.readiness.ready,0);
  // The same passport sent again only updates it (no second profile, no second document).
  await t.inbound('https://cw/p3.jpg',passportAi({surname:'Rahman',given:'Fathima',number:'X1234567',dob:'1990-05-02',exp:addDays(2000)}));
  assert.equal(t.DB.raw.prepare(`SELECT COUNT(*) n FROM pp_profiles`).get().n,2);
  assert.equal(t.DB.raw.prepare(`SELECT COUNT(*) n FROM pp_documents WHERE type='passport'`).get().n,2);
  assert.equal(t.sent.length+t.buttons.length,0);   // nothing was asked: every match was certain
});

test('unsure → the customer is asked with buttons; their tap saves it and the bot stays quiet', async ()=>{
  const t=setup();
  await t.inbound('https://cw/p1.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000)}));
  await t.inbound('https://cw/p2.jpg',passportAi({surname:'Rahman',given:'Fathima',number:'X1234567',dob:'1990-05-02',exp:addDays(2000)}));
  assert.equal(await t.inbound('https://cw/photo.jpg',{doc_type:'photo',quality:{readable:true,issues:[]},fields:{}}),'asked');
  assert.deepEqual(t.buttons[0].items.map(i=>i.title),['Rashid K','Fathima Rahman','Someone new']);
  // A second unsure document while the question is open is left for staff, not asked again.
  assert.equal(await t.inbound('https://cw/photo2.jpg',{doc_type:'photo',quality:{readable:true,issues:[]},fields:{}}),'pending');
  assert.equal(await tvBeforeEngine(t.env,t.deps,t.client,7,{phone:'919800000001',convId:55,mediaType:'text',text:'Price?'}),null);
  assert.equal(await tvBeforeEngine(t.env,t.deps,t.client,7,{phone:'919800000001',convId:55,mediaType:'text',text:'Fathima Rahman'}),'answered');
  assert.match(t.sent.at(-1).text,/Saved to Fathima Rahman's profile/);
  assert.equal(t.recorded[0].msg.content,'Fathima Rahman');
  const {body}=await t.call('GET','/travellers/lead?lead_id=101');
  assert.ok(body.travellers.find(x=>x.name==='Fathima Rahman').docs.some(d=>d.type==='photo'));
  // Staff pick for the one left pending, then move it to another traveller.
  const pending=body.captures.find(c=>c.status==='pending');
  const rashid=body.travellers.find(x=>x.name==='Rashid K').id, fathima=body.travellers.find(x=>x.name==='Fathima Rahman').id;
  assert.equal((await t.call('POST','/travellers/capture',{id:pending.id,profile_id:fathima})).status,200);
  assert.equal((await t.call('POST','/travellers/capture',{id:pending.id,profile_id:rashid})).status,200);
  const after=(await t.call('GET','/travellers/lead?lead_id=101')).body;
  assert.equal(after.travellers.find(x=>x.id===rashid).docs.filter(d=>d.type==='photo').length,1);
});

test('bot off for this chat → nothing is asked in chat; the document waits for staff instead', async ()=>{
  const t=setup();
  const off={botReplies:Promise.resolve(false)};
  await t.inbound('https://cw/p1.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000)}),off);
  await t.inbound('https://cw/p2.jpg',passportAi({surname:'Rahman',given:'Fathima',number:'X1234567',dob:'1990-05-02',exp:addDays(2000)}),off);
  assert.equal(await t.inbound('https://cw/photo.jpg',{doc_type:'photo',quality:{readable:true,issues:[]},fields:{}},off),'pending');
  assert.equal(await t.inbound('https://cw/b.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000),quality:{readable:true,issues:['blurry']}}),off),'pending');
  assert.equal(t.sent.length+t.buttons.length,0);
  // The bot replying → asked as before.
  assert.equal(await t.inbound('https://cw/photo3.jpg',{doc_type:'photo',quality:{readable:true,issues:[]},fields:{}},{botReplies:Promise.resolve(true)}),'asked');
});

test('a blurry passport gets a "please resend" message; non-documents are ignored', async ()=>{
  const t=setup();
  assert.equal(await t.inbound('https://cw/b.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000),quality:{readable:true,issues:['blurry','glare']}})),'resend');
  assert.match(t.sent[0].text,/passport photo is blurry and has glare or reflections/);
  assert.equal(await t.inbound('https://cw/selfie.jpg',{doc_type:'not_document'}),'ignored');
  assert.equal(t.DB.raw.prepare(`SELECT COUNT(*) n FROM pp_profiles`).get().n,0);
});

test('suggestions from chat: low-risk saved automatically, others wait; new traveller added on accept', async ()=>{
  const t=setup();
  await t.inbound('https://cw/p1.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000)}));
  await t.call('POST','/travellers/add',{lead_id:101,first_name:'Khadeeja',relation:'parent'});
  t.deps._ai=JSON.stringify({updates:[{traveller:'my mother',field:'special_needs',value:'Needs a wheelchair',quote:'umma needs wheelchair'},
    {traveller:'my son',relation:'child',field:'new_traveller',value:'Ayaan'},{traveller:'me',field:'email',value:'rashid@example.com'}]});
  const made=await tvAfterInbound(t.env,t.deps,t.client,7,{body:{id:5},parsed:{phone:'919800000001',convId:55,mediaType:'text',text:'my umma needs a wheelchair and my son Ayaan is also coming'},wait:0});
  assert.equal(made,3);
  let {body}=await t.call('GET','/travellers/lead?lead_id=101');
  assert.match(body.travellers.find(x=>x.name==='Khadeeja').notes,/♿ Needs a wheelchair/);
  const newT=body.suggestions.find(s=>s.field==='new_traveller'), email=body.suggestions.find(s=>s.field==='email');
  assert.equal(newT.status,'pending'); assert.equal(email.status,'pending');
  assert.equal((await t.call('POST','/travellers/suggestion',{id:newT.id,action:'accept'})).status,200);
  assert.equal((await t.call('POST','/travellers/suggestion',{id:email.id,action:'dismiss'})).status,200);
  ({body}=await t.call('GET','/travellers/lead?lead_id=101'));
  assert.deepEqual(body.travellers.map(x=>[x.name,x.relation]),[['Rashid K','self'],['Khadeeja','parent'],['Ayaan','child']]);
  // Facts already saved, and ones staff dismissed, are never suggested again.
  assert.equal(await tvAfterInbound(t.env,t.deps,t.client,7,{body:{id:6},parsed:{phone:'919800000001',convId:55,mediaType:'text',text:'umma needs a wheelchair'},wait:0}),0);
});

test('documents due + chase: sent inside the 24-hour window, a WhatsApp link outside it', async ()=>{
  const t=setup();
  await t.inbound('https://cw/p1.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000)}));
  const due=(await t.call('GET','/travellers/due?days=90')).body;
  assert.equal(due.rows.length,1); assert.deepEqual(due.rows[0].travellers[0].missing,['photo','vaccination']);
  let r=(await t.call('POST','/travellers/chase',{lead_ids:[101]})).body.results[0];
  assert.equal(r.status,'window_closed'); assert.match(r.wa_link,/^https:\/\/wa\.me\/919800000001\?text=/);
  t.DB.raw.prepare(`INSERT INTO conversations (lead_id, client_id, conv_id, last_customer_at) VALUES (101,7,'55',?)`).run(new Date().toISOString());
  r=(await t.call('POST','/travellers/chase',{lead_ids:[101]})).body.results[0];
  assert.equal(r.status,'sent');
  assert.match(t.sent.at(-1).text,/Rashid K: passport-size photo, vaccination certificate/);
});

test('a traveller removed from a chat stays removed; other accounts are refused', async ()=>{
  const t=setup();
  await t.inbound('https://cw/p1.jpg',passportAi({surname:'K',given:'Rashid',number:'R7654321',dob:'1980-01-01',exp:addDays(2000)}));
  const id=(await t.call('GET','/travellers/lead?lead_id=101')).body.travellers[0].id;
  assert.equal((await t.call('POST','/travellers/unlink',{lead_id:101,profile_id:id})).status,200);
  assert.equal((await t.call('GET','/travellers/lead?lead_id=101')).body.travellers.length,0);   // same phone, still not back
  assert.equal((await t.call('POST','/travellers/link',{lead_id:101,profile_id:id,relation:'self'})).status,200);
  assert.equal((await t.call('GET','/travellers/lead?lead_id=101')).body.travellers.length,1);
  assert.equal((await t.call('GET','/travellers/lead?lead_id=999')).status,404);
  const other=setup({industry:'hospitality', ta_enabled:'No'});
  assert.equal((await other.call('GET','/travellers/lead?lead_id=101')).status,403);
});

test('profile page: the traveller\'s chats with their trips and quotes; link, suggested chats, unlink', async ()=>{
  const t=setup();
  t.leads.set(102,{Id:102, ClientId:7, Name:'Sara M', Phone:'+919800000077', Stage:'Quoted'});
  t.deps.tripsForLeads=async(e,c,cid,ids)=>[{Id:9, lead_id:'101', package_name:'Umrah 14N', status:'quoted', currency:'INR', sell_price:85000, departure_date:addDays(40)}].filter(b=>ids.includes(Number(b.lead_id)));
  t.deps.quotesForLeads=async(e,cid,ids)=>ids.includes(102)?[{id:3, quote_ref:'Q-3', lead_id:'102', status:'sent', currency:'AED', total_amount:1200}]:[];
  t.deps.searchLeads=async(e,cid,q)=>[...t.leads.values()].filter(l=>(/\d{5}/.test(q)&&l.Phone.replace(/\D/g,'').includes(q.replace(/\D/g,'')))||l.Name.toLowerCase().includes(q.toLowerCase()));
  const add=await t.call('POST','/travellers/add',{lead_id:101, first_name:'Fathima', last_name:'Rahman', relation:'spouse', whatsapp:'+919800000077'});
  const pid=add.body.profile_id;
  let {body}=await t.call('GET','/travellers/profile?profile_id='+pid);
  assert.deepEqual(body.leads.map(l=>[l.id,l.name,l.relation]),[[101,'Rashid K','spouse']]);
  assert.deepEqual(body.trips.map(x=>[x.id,x.lead_id,x.status,x.sell_price]),[[9,101,'quoted',85000]]);
  assert.deepEqual(body.suggested.map(l=>l.id),[102]);   // a chat on her own number, not linked yet
  // Find and link a second chat: its quotes come along.
  assert.deepEqual((await t.call('GET','/travellers/leads?q=Sara')).body.leads.map(l=>l.id),[102]);
  assert.equal((await t.call('POST','/travellers/link',{lead_id:102, profile_id:pid})).status,200);
  body=(await t.call('GET','/travellers/profile?profile_id='+pid)).body;
  assert.deepEqual(body.leads.map(l=>l.id).sort(),[101,102]);
  assert.deepEqual(body.quotes.map(q=>[q.ref,q.lead_id,q.total]),[['Q-3',102,1200]]);
  assert.deepEqual(body.suggested,[]);
  // Unlinked chats stay gone (not offered again either).
  assert.equal((await t.call('POST','/travellers/unlink',{lead_id:102, profile_id:pid})).status,200);
  body=(await t.call('GET','/travellers/profile?profile_id='+pid)).body;
  assert.deepEqual(body.leads.map(l=>l.id),[101]);
  assert.deepEqual(body.suggested,[]);
  assert.equal((await t.call('GET','/travellers/profile?profile_id=999')).status,404);
});
