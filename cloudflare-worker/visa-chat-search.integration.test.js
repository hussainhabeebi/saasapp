// Typed visa questions in a travel agency's WhatsApp chat ("Dubai visa", "visa 60 days price")
// are answered with the Visa Catalogue — the same rows the menu's 🛂 Visa Services lists — and a
// tap shows that visa's details. In-memory D1, NocoDB / Meta / Chatwoot stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineHandleTravelMenu } from './worker.js';
import { ltVisaAsk, ltVisaMatchRows } from './live-travel-wa-menu.js';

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

test('which messages are visa questions, and which visas they ask for', ()=>{
  assert.equal(ltVisaAsk('Dubai visa'), true);
  assert.equal(ltVisaAsk('visit visa 60 days price?'), true);
  assert.equal(ltVisaAsk('വിസ ഉണ്ടോ'), true);
  assert.equal(ltVisaAsk('visa with flight ticket'), false, 'a ticket question stays with the flight search');
  assert.equal(ltVisaAsk('hello'), false);
  const rows=[{id:'1',title:'DUBAI Single Entry Visa',description:'60 Days · AED 460'},{id:'2',title:'DUBAI Single Entry Visa',description:'30 Days · AED 350'},
    {id:'3',title:'SALAM AIR SHARJAH Single Entry Visa',description:'30 Days · AED 1,550'}];
  assert.deepEqual(ltVisaMatchRows(rows,'Dubai visa').rows.map(r=>r.id), ['1','2']);
  assert.deepEqual(ltVisaMatchRows(rows,'dubai visa 60 days price').rows.map(r=>r.id), ['1']);
  assert.deepEqual(ltVisaMatchRows(rows,'sharjah visa').rows.map(r=>r.id), ['3']);
  assert.deepEqual(ltVisaMatchRows(rows,'visa').rows.map(r=>r.id), ['1','2','3']);
  const none=ltVisaMatchRows(rows,'oman visa');
  assert.equal(none.matched, false);
  assert.equal(none.rows.length, 3, 'nothing matched → everything we offer');
  // Words that aren't places are no visa name: a general visa question → every visa.
  const general=ltVisaMatchRows(rows,'I need visa for my mother in law');
  assert.equal(general.matched, true);
  assert.deepEqual(general.rows.map(r=>r.id), ['1','2','3']);
  assert.equal(ltVisaMatchRows(rows,'visa for my wife 2 months').matched, true);
  assert.equal(ltVisaMatchRows(rows,'UK visa for my mother').matched, false, 'a real place we don\'t list');
  assert.equal(ltVisaMatchRows(rows,'saudi arabia visa').matched, false);
});

test('chat: "Dubai visa" lists the Visa Catalogue\'s Dubai visas; a tap shows the details', async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc'},session=await token(env.SESSION_SIGNING_KEY);
  DB.db.exec(`CREATE TABLE attest_services (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, service_type TEXT, country TEXT, fee REAL, currency TEXT, turnaround_time TEXT, required_docs TEXT, status TEXT)`);
  const visas=[
    {Id:1,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'60_days',adult_price:460,currency:'AED',processing_time:'1-3 Working Days',entry_type:'VISIT VISA',required_documents:'Passport\nPhoto',status:'active'},
    {Id:2,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'30_days',adult_price:350,currency:'AED',processing_time:'1-3 Working Days',entry_type:'VISIT VISA',status:'active'},
    {Id:3,client_id:'7',visa_country:'SALAM AIR SHARJAH',visa_type:'single_entry',duration:'30_days',adult_price:1550,currency:'AED',entry_type:'Visit Visa Change By Flight',status:'active'},
    {Id:4,client_id:'7',visa_country:'OLD OMAN',visa_type:'single_entry',duration:'30_days',adult_price:99,currency:'AED',status:'inactive'},
  ];
  const realFetch=globalThis.fetch,meta=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.startsWith('https://nc.test/api/v2/tables/tvi/'))return Response.json({list:visas});
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[]});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/'))return new Response('{"id":1}');
    return new Response('{}',{status:404});
  };
  try{
    const call=(path,method,body)=>worker.fetch(new Request(`https://worker.test${path}`,{method,headers:{Authorization:`Bearer ${session}`,'Content-Type':'application/json'},body:body&&JSON.stringify(body)}),env,{}).then(r=>r.json());
    const cur=await call('/live-travel/whatsapp-menu','GET');
    await call('/live-travel/whatsapp-menu','PUT',{menu:{...cur.menu,enabled:true}});
    const c={Id:7,travel_flow_enabled:'Yes',ta_table_ids:JSON.stringify({packages:'tpk',visas:'tvi',umrah_groups:'tum'}),industry:'travel',client_name:'Tripcod',language:'en',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const phone='+919778488122',state={convId:'55',stage:'new'};

    let r=await engineHandleTravelMenu(env,c,7,state,phone,'','Dubai visa price?','text',false);
    assert.equal(r.turn.text,'🛂 We have 2 Dubai visas 👇\nTap *View list* for details.');
    assert.equal(r.turn.serviceCategory,'Visa');
    await r.turn.deliver();
    const list=meta.at(-1).interactive;
    assert.equal(list.type,'list');
    const ids=list.action.sections[0].rows.map(x=>x.id);
    assert.deepEqual(ids,['TPORTAL:visas:1','TPORTAL:visas:2']);
    assert.match(list.action.sections[0].rows[0].description,/60 days/i);

    // The tap → that visa's details, exactly as from the menu.
    r=await engineHandleTravelMenu(env,c,7,state,phone,'',ids[0],'text',false);
    assert.match(r.turn.text,/🛂 \*DUBAI Single Entry visa\*/);
    assert.match(r.turn.text,/AED 460/);

    // Nothing specific → every active visa (never an inactive one).
    r=await engineHandleTravelMenu(env,c,7,state,phone,'','visa','text',false);
    assert.equal(r.turn.text,'🛂 We have 3 visas 👇\nTap *View list* for details.');
    // A place we don't list → what we do offer.
    r=await engineHandleTravelMenu(env,c,7,state,phone,'','Japan visa','text',false);
    assert.match(r.turn.text,/^We don't have that visa listed/);
  }finally{ globalThis.fetch=realFetch; }
});

test('Airindia chat style: catalogue questions get the catalogue, never "our team will connect"', async()=>{
  const { engineHandleAirIndia } = await import('./worker.js');
  const DB=new D1Database(),env={DB,NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',GEMINI_API_KEY:'k',AIRINDIA_FLOW_DELAY_MS:5,AIRINDIA_MEDIA_GAP_MS:0};
  const visas=[
    {Id:1,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'60_days',adult_price:460,currency:'AED',processing_time:'1-3 Working Days',entry_type:'VISIT VISA',required_documents:'Passport\nPhoto',status:'active',
      image_url:'https://files.test/dubai.jpg',video_url:'https://files.test/dubai.mp4',pdf_url:'https://files.test/dubai.pdf'},
    {Id:2,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'30_days',adult_price:350,currency:'AED',entry_type:'VISIT VISA',status:'active'},
    {Id:3,client_id:'7',visa_country:'SALAM AIR SHARJAH',visa_type:'single_entry',duration:'30_days',adult_price:1550,currency:'AED',status:'active'},
  ];
  const files={'https://files.test/dubai.jpg':['image/jpeg','JPEGDATA'],'https://files.test/dubai.mp4':['video/mp4','MP4DATA'],'https://files.test/dubai.pdf':['application/pdf','%PDF-1.4 x']};
  const attachments=[];
  const packages=[{Id:9,client_id:'7',name:'Baku 4N/5D',destination:'Baku',nights:4,currency:'AED',sell_price:1999,keywords:'baku, azerbaijan',inclusions:'["Flights","Hotel"]'}];
  const realFetch=globalThis.fetch,meta=[],chatwoot=[],prompts=[];
  let aiReply={known:false,answer:'',topic:'',book:false,agent:false};
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com')){prompts.push(String(opts.body||''));return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(aiReply)}]}}]});}
    if(u.startsWith('https://nc.test/api/v2/tables/tvi/'))return Response.json({list:visas});
    if(u.startsWith('https://nc.test/api/v2/tables/tpk/'))return Response.json({list:packages});
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[]});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(files[u])return new Response(files[u][1],{headers:{'content-type':files[u][0]}});
    if(u.startsWith('https://cw.test/')){const b=opts.body;const f=b?.get?.('attachments[]');if(f)attachments.push({name:f.name,type:f.type});chatwoot.push(typeof b==='string'?b:(b?.get?String(b.get('content')||''):''));return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    const c={Id:7,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_smart_options:false,lt_airindia_office_hours:false,ta_table_ids:JSON.stringify({packages:'tpk',visas:'tvi',umrah_groups:'tum'}),
      chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const phone='+919778400001',state={convId:'61',stage:'new'};

    // The screenshot: the very first message is a visa question → the Dubai visas, not a bare welcome.
    let r=await engineHandleAirIndia(env,c,7,state,phone,'','Dubai visa details pls','text');
    assert.equal(r.turn.text,'🛂 We have 2 Dubai visas 👇\nTap *View list* for details.');
    assert.equal(prompts.length,0,'answered from the catalogue, no AI call');
    await r.turn.deliver();
    const rows=meta.at(-1).interactive.action.sections[0].rows;
    assert.deepEqual(rows.map(x=>x.id),['TPORTAL:visas:1','TPORTAL:visas:2']);

    // The tap → that visa's details now, the menu 5 seconds later.
    r=await engineHandleAirIndia(env,c,7,state,phone,'',rows[0].id,'text');
    assert.match(r.turn.text,/🛂 \*DUBAI Single Entry visa\*/);
    assert.match(r.turn.text,/AED 460/);
    const cw=chatwoot.length;
    await r.turn.deliver();
    // The visa's photo, video and PDF go first, then its details.
    assert.deepEqual(attachments.map(a=>a.type),['image/jpeg','video/mp4','application/pdf']);
    assert.deepEqual(attachments.map(a=>a.name),['photo.jpg','video.mp4','DUBAI-Single-Entry-Visa.pdf']);
    const sentNow=chatwoot.slice(cw);
    assert.equal(sentNow[0],'*DUBAI Single Entry Visa*','the first file carries the name');
    // The details ride as the PDF's caption — they arrive with the file, not as a separate message.
    assert.match(sentNow[2],/^🛂 \*DUBAI Single Entry visa\*[\s\S]*AED 460/);
    assert.equal(sentNow.filter(b=>b.includes('AED 460')).length,1,'sent once');
    assert.equal(sentNow.at(-1),'Would you like to book this? 👇','the booking question comes last');

    // The screenshot: "I need visa for my mother in law" is a general visa question → every visa
    // we have, never "We don't have that listed".
    {
      const g=await engineHandleAirIndia(env,c,7,{convId:'63',stage:'new'},'+919778400003','','I need visa for my mother in law','text');
      assert.equal(g.turn.text,'🛂 We have 3 visas 👇\nTap *View list* for details.');
    }
    // A visa that isn't in the Visa Catalogue → "Our team will assist you soon" and the chat goes
    // to the team — no "We don't have that listed" list.
    {
      const st2={convId:'62',stage:'new'},m=meta.length;
      const h=await engineHandleAirIndia(env,c,7,st2,'+919778400002','','I need UK visa for my mother in law','text');
      assert.equal(h.turn.text,'Our team will assist you soon 🙏');
      assert.equal(h.turn.route,'human');
      assert.equal(h.turn.next,'human_handover');
      await h.turn.deliver();
      assert.ok(!meta.slice(m).some(x=>x.interactive),'no list sent');
      assert.ok(!chatwoot.some(b=>/have that listed/.test(b)));
    }

    // A package named by its keywords → that package.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','baku trip price?','text');
    assert.match(r.turn.text,/^🏝️ \*Baku 4N\/5D\*/,'one clear match opens the package itself');

    // Anything else goes to the AI with the whole catalogue in its instructions.
    aiReply={known:true,answer:'Our Baku 4N/5D is AED 1,999 per person.',topic:'Baku price',book:false,agent:false};
    r=await engineHandleAirIndia(env,c,7,state,phone,'','do you give student discounts?','text');
    assert.match(prompts.at(-1),/Our products/);
    assert.match(prompts.at(-1),/DUBAI/);

    // Out of scope → no reply; the bot waits for the next question.
    aiReply={known:false,answer:'',topic:'',book:false,agent:false};
    r=await engineHandleAirIndia(env,c,7,state,phone,'','canton fair details pls','text');
    assert.deepEqual(r,{silent:true,reason:'not-in-scope'});
  }finally{ globalThis.fetch=realFetch; }
});

test('Airindia: a package books through its booking link when it has one, else manually through the team', async()=>{
  const { engineHandleAirIndia } = await import('./worker.js');
  const DB=new D1Database(),env={DB,NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',GEMINI_API_KEY:'k',AIRINDIA_FLOW_DELAY_MS:5,AIRINDIA_MEDIA_GAP_MS:0};
  const packages=[
    {Id:9,client_id:'7',name:'Baku 4N/5D',destination:'Baku',nights:4,currency:'AED',sell_price:1999,keywords:'baku',booking_url:'https://book.tripcod.test/baku'},
    {Id:10,client_id:'7',name:'Desert Safari',destination:'Dubai',nights:0,currency:'AED',sell_price:150,keywords:'desert safari, safari',
      notes:'Pickup 3 PM from Dubai hotels. Dune bashing, camel ride, BBQ dinner and tanoura show.',pdf_url:'https://files.test/safari.pdf'},
  ];
  const realFetch=globalThis.fetch,meta=[],chatwoot=[],files=[],asked=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://files.test/safari.pdf')return new Response('%PDF-1.4 safari',{headers:{'content-type':'application/pdf'}});
    if(u.includes('generativelanguage.googleapis.com')){asked.push(String(opts.body||''));}
    if(u.includes('generativelanguage.googleapis.com'))return Response.json({candidates:[{content:{parts:[{text:'{"known":false,"answer":"","book":false,"agent":false}'}]}}]});
    if(u.startsWith('https://nc.test/api/v2/tables/tpk/'))return Response.json({list:packages});
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[]});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){const b=opts.body;const f=b?.get?.('attachments[]');if(f)files.push({name:f.name,caption:String(b.get('content')||'')});chatwoot.push(typeof b==='string'?b:(b?.get?String(b.get('content')||''):''));return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    const c={Id:7,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,ta_table_ids:JSON.stringify({packages:'tpk',visas:'tvi',umrah_groups:'tum'}),
      chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const state={convId:'61',stage:'new'};

    // With a booking link: the package details, then a Book Now button that opens the link.
    let phone='+919778400101';
    await engineHandleAirIndia(env,c,7,state,phone,'','menu','text');
    let r=await engineHandleAirIndia(env,c,7,state,phone,'','TPORTAL:packages:9','text');
    await r.turn.deliver();
    let cta=meta.at(-1).interactive;
    assert.equal(cta.type,'cta_url');
    assert.equal(cta.action.parameters.display_text,'Book Now');
    assert.equal(cta.action.parameters.url,'https://book.tripcod.test/baku');
    // "I want to book" right after → the same link.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','I want to book','text');
    assert.equal(r.turn.intent,'BOOKING');
    await r.turn.deliver();
    assert.equal(meta.at(-1).interactive.action.parameters.url,'https://book.tripcod.test/baku');

    // Without a link: ✅ Book Now → the booking details → the team (handover + trip + note).
    phone='+919778400102';
    await engineHandleAirIndia(env,c,7,state,phone,'','menu','text');
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TPORTAL:packages:10','text');
    const m0=meta.length,c0=chatwoot.length;
    await r.turn.deliver();
    assert.equal(meta.slice(m0).filter(m=>m.interactive?.type==='cta_url').length,0,'no booking link to open');
    // ✅ Book Now / 📋 Menu go out as quick-reply buttons under the question.
    assert.ok(chatwoot.slice(c0).includes('Would you like to book this? 👇'));
    // The package's description (Notes) goes with the PDF, as its caption.
    assert.equal(files.length,1);
    assert.equal(files[0].name,'Desert-Safari.pdf');
    assert.match(files[0].caption,/^🏝️ \*Desert Safari\*[\s\S]*Pickup 3 PM from Dubai hotels\. Dune bashing, camel ride, BBQ dinner and tanoura show\./);
    assert.equal(chatwoot.slice(c0).filter(b=>b.includes('Dune bashing')).length,1,'not sent twice');
    // A follow-up about the item just sent ("the trip") is read against it: no "Which one do you
    // mean?", and the AI gets the item's full details.
    const a0=asked.length;
    r=await engineHandleAirIndia(env,c,7,state,phone,'','This shows 30 December as the date for the trip','text');
    assert.ok(!r?.turn||!/Which one do you mean/.test(r.turn.text),'no doubtful buttons');
    assert.ok(asked.length>a0,'the AI reads it');
    assert.match(asked[a0],/What we just sent this customer/);
    assert.match(asked[a0],/Dune bashing, camel ride/);
    const bookId='TENQUIRE:packages:10';
    r=await engineHandleAirIndia(env,c,7,state,phone,'',bookId,'text');
    assert.equal(r.turn.text,'👍 Great choice — *Desert Safari*.\nPlease send your travel date, number of travellers (adults / children) and your full name.');
    r=await engineHandleAirIndia(env,c,7,state,phone,'','12 Dec, 2 adults 1 child, Farhan','text');
    assert.equal(r.turn.text,'Thanks 👍 Our team will confirm availability and the final price for *Desert Safari* here shortly.');
    assert.equal(r.turn.next,'human_handover');
    assert.equal(r.turn.qualAnswers.booking_item,'Desert Safari');
    assert.equal(r.turn.qualAnswers.destination,'Dubai');
    assert.ok(r.turn.tripRequest,'filed as a trip request');
    const cw=chatwoot.length;
    await r.turn.deliver();
    assert.ok(chatwoot.slice(cw).some(b=>/Booking request — Desert Safari[\s\S]*Farhan/.test(b)),'private note for the team');
  }finally{ globalThis.fetch=realFetch; }
});

test('Airindia: near keywords, destinations and misspellings find catalogue items; doubtful → a list with place and price', async()=>{
  const { engineHandleAirIndia } = await import('./worker.js');
  const DB=new D1Database(),env={DB,NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',GEMINI_API_KEY:'k',AIRINDIA_FLOW_DELAY_MS:5,AIRINDIA_MEDIA_GAP_MS:0};
  const packages=[
    {Id:21,client_id:'7',name:'DESERT SAFARI BUDGET',destination:'DUBAI',currency:'AED',sell_price:35},
    {Id:22,client_id:'7',name:'DESERT SAFARI PREMIUM',destination:'DUBAI',currency:'AED',sell_price:120},
    {Id:23,client_id:'7',name:'AIR TOMB KALBA FARM',destination:'SHARJAH',currency:'AED',sell_price:250,keywords:'kalba, farm stay'},
  ];
  const visas=[{Id:31,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'30_days',adult_price:350,currency:'AED',status:'active'}];
  const realFetch=globalThis.fetch,meta=[],quick=[],prompts=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com')){prompts.push(1);return Response.json({candidates:[{content:{parts:[{text:'{"known":false,"answer":"","book":false,"agent":false}'}]}}]});}
    if(u.startsWith('https://nc.test/api/v2/tables/tpk/'))return Response.json({list:packages});
    if(u.startsWith('https://nc.test/api/v2/tables/tvi/'))return Response.json({list:visas});
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[]});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){const b=opts.body;const ca=b?.get?.('content_attributes');if(ca){const j=JSON.parse(ca);if(j.items)quick.push({text:String(b.get('content')),items:j.items.map(i=>i.value)});}return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    const c={Id:7,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_smart_options:false,lt_airindia_office_hours:false,ta_table_ids:JSON.stringify({packages:'tpk',visas:'tvi',umrah_groups:'tum'}),
      chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const state={convId:'71',stage:'new'};
    let n=0;const fresh=()=>'+91977850'+String(++n).padStart(4,'0');

    // The screenshot's first message: two safari packages fit → buttons to choose, not a bare welcome.
    let phone=fresh();
    let r=await engineHandleAirIndia(env,c,7,state,phone,'','DESERT SAFARI','text');
    assert.equal(r.turn.text,'Which one do you mean? 👇');
    await r.turn.deliver();
    assert.deepEqual(meta.at(-1).interactive.action.sections[0].rows.map(x=>x.id),['TPORTAL:packages:21','TPORTAL:packages:22']);
    assert.match(meta.at(-1).interactive.action.sections[0].rows[0].description,/DUBAI · from AED 35/);
    // Tapping one opens it.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TPORTAL:packages:22','text');
    assert.match(r.turn.text,/^🏝️ \*DESERT SAFARI PREMIUM\*/);

    // Clear (even misspelt) matches open the item directly.
    phone=fresh();await engineHandleAirIndia(env,c,7,state,phone,'','menu','text');
    r=await engineHandleAirIndia(env,c,7,state,phone,'','Air Tomb Kalba Farm details please','text');
    assert.match(r.turn.text,/^🏝️ \*AIR TOMB KALBA FARM\*/);
    r=await engineHandleAirIndia(env,c,7,state,phone,'','premium dezert safari price?','text');
    assert.match(r.turn.text,/^🏝️ \*DESERT SAFARI PREMIUM\*/);
    r=await engineHandleAirIndia(env,c,7,state,phone,'','kalba farm stay?','text');
    assert.match(r.turn.text,/^🏝️ \*AIR TOMB KALBA FARM\*/);

    // A teammate replied ("Yes" from the WhatsApp Business app): the bot stays quiet — except for a
    // package the customer clearly names, which is still sent.
    {
      const { airTrackStaffOutgoing } = await import('./worker.js');
      const sp=fresh();
      await airTrackStaffOutgoing(env,c,7,{message_type:'outgoing',private:false,conversation:{id:Number(state.convId)},content:'Yes'});
      assert.deepEqual(await engineHandleAirIndia(env,c,7,state,sp,'','is it fun?','text'),{silent:true,reason:'staff-active'});
      const named=await engineHandleAirIndia(env,c,7,state,sp,'','air tomb kalba farm','text');
      assert.match(named.turn.text,/^🏝️ \*AIR TOMB KALBA FARM\*/,'a named package still goes out');
      assert.deepEqual(await engineHandleAirIndia(env,c,7,state,sp,'','what do you have in Dubai?','text'),{silent:true,reason:'staff-active'},'doubtful → quiet');
      await env.DB.prepare(`DELETE FROM lt_airindia_staff`).run();
    }

    // A destination several items share → choose among them (a list with details).
    r=await engineHandleAirIndia(env,c,7,state,phone,'','what do you have in Dubai?','text');
    assert.equal(r.turn.text,'Which one do you mean? 👇');
    await r.turn.deliver();
    assert.deepEqual(meta.at(-1).interactive.action.sections[0].rows.map(x=>x.id),['TPORTAL:packages:21','TPORTAL:packages:22','TPORTAL:visas:31']);
    assert.match(meta.at(-1).interactive.action.sections[0].rows[0].description,/DUBAI · from AED 35/);

    // A lone misspelling → "Did you mean …?"
    r=await engineHandleAirIndia(env,c,7,state,phone,'','kalbaa','text');
    assert.equal(r.turn.text,'Did you mean *AIR TOMB KALBA FARM*? 👇');

    // Nothing in the catalogues → the AI (and silence when it doesn't know).
    const p0=prompts.length;
    r=await engineHandleAirIndia(env,c,7,state,phone,'','what is the weather tomorrow','text');
    assert.equal(prompts.length,p0+1);
    assert.deepEqual(r,{silent:true,reason:'not-in-scope'});
    // A flight question isn't taken for a destination's packages.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','Dubai flight ticket price','text');
    assert.notEqual(r?.turn?.text,'Which one do you mean? 👇');
  }finally{ globalThis.fetch=realFetch; }
});

test('Airindia: the menu shows the agency\'s WhatsApp Menu rows (Travel Settings) and each row does its job', async()=>{
  const { engineHandleAirIndia } = await import('./worker.js');
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',GEMINI_API_KEY:'k',AIRINDIA_FLOW_DELAY_MS:5,AIRINDIA_MEDIA_GAP_MS:0},session=await token(env.SESSION_SIGNING_KEY);
  DB.db.exec(`CREATE TABLE attest_services (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, service_type TEXT, country TEXT, fee REAL, currency TEXT, turnaround_time TEXT, required_docs TEXT, status TEXT)`);
  const visas=[{Id:41,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'30_days',adult_price:350,currency:'AED',status:'active'},
    {Id:42,client_id:'7',visa_country:'OMAN',visa_type:'single_entry',duration:'30_days',adult_price:300,currency:'AED',status:'active'}];
  const packages=[{Id:51,client_id:'7',name:'Baku 4N/5D',destination:'Baku',currency:'AED',sell_price:1999}];
  const realFetch=globalThis.fetch,meta=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.startsWith('https://nc.test/api/v2/tables/tvi/'))return Response.json({list:visas});
    if(u.startsWith('https://nc.test/api/v2/tables/tpk/'))return Response.json({list:packages});
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[]});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/'))return new Response('{"id":1}');
    return new Response('{}',{status:404});
  };
  try{
    const call=(path,method,body)=>worker.fetch(new Request(`https://worker.test${path}`,{method,headers:{Authorization:`Bearer ${session}`,'Content-Type':'application/json'},body:body&&JSON.stringify(body)}),env,{}).then(r=>r.json());
    const c={Id:7,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,ta_table_ids:JSON.stringify({packages:'tpk',visas:'tvi',umrah_groups:'tum'}),
      chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const state={convId:'81',stage:'new'};

    // WhatsApp Menu off → the built-in topics.
    let r=await engineHandleAirIndia(env,c,7,state,'+919778600001','','menu','text');
    await r.turn.deliver();
    assert.ok(meta.at(-1).interactive.action.sections[0].rows.some(x=>x.id==='AIR:booking'));

    // On → the agency's rows (only what it can serve: no Live Flights without the API, no empty lists).
    const cur=await call('/live-travel/whatsapp-menu','GET');
    await call('/live-travel/whatsapp-menu','PUT',{menu:{...cur.menu,enabled:true,button_label:'Our services'}});
    const phone='+919778600002';
    r=await engineHandleAirIndia(env,c,7,state,phone,'','menu','text');
    assert.match(r.turn.text,/^Hi 👋 Welcome to \*Tripcod\*/);
    await r.turn.deliver();
    const list=meta.at(-1).interactive;
    assert.equal(list.action.button,'Our services');
    const ids=list.action.sections.flatMap(sec=>sec.rows.map(x=>x.id));
    assert.ok(ids.includes('TMENU:packages')&&ids.includes('TMENU:visas')&&ids.includes('TMENU:agent'),ids.join(','));
    assert.ok(ids.includes('TMENU:flights'),'Live Flights opens the Travel Details form here, API or not');
    assert.ok(!ids.includes('TMENU:umrah'),'nothing listed → not shown');

    // Visa Services → every visa.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TMENU:visas','text');
    assert.equal(r.turn.text,'🛂 We have 2 visas 👇\nTap *View list* for details.');
    await r.turn.deliver();
    assert.deepEqual(meta.at(-1).interactive.action.sections[0].rows.map(x=>x.id),['TPORTAL:visas:41','TPORTAL:visas:42']);
    // Holiday Packages (typed title works too) → the packages.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','🏝️ Holiday Packages','text');
    assert.match(r.turn.text,/We have 1 package/);
    // Live Flights → the Travel Details form (sent as text here: no form keys in this test).
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TMENU:flights','text');
    await r.turn.deliver();
    assert.match(r.turn.text,/where from, where to/);
    // Talk to an Agent → "our staff will call you".
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TMENU:agent','text');
    assert.equal(r.turn.next,'human_handover');
    assert.equal(r.turn.text,'Sure 👍 Our staff will call you shortly 📞');
  }finally{ globalThis.fetch=realFetch; }
});

test('Airindia: the menu splits visas into 🛂 Visa Services and 🔄 Visa Change; each lists only its own', async()=>{
  const { engineHandleAirIndia } = await import('./worker.js');
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',GEMINI_API_KEY:'k',AIRINDIA_FLOW_DELAY_MS:5,AIRINDIA_MEDIA_GAP_MS:0},session=await token(env.SESSION_SIGNING_KEY);
  DB.db.exec(`CREATE TABLE attest_services (id INTEGER PRIMARY KEY, client_id INTEGER, name TEXT, service_type TEXT, country TEXT, fee REAL, currency TEXT, turnaround_time TEXT, required_docs TEXT, status TEXT)`);
  const visas=[{Id:41,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'30_days',adult_price:350,currency:'AED',entry_type:'VISIT VISA',status:'active'},
    {Id:42,client_id:'7',visa_country:'DUBAI',visa_type:'single_entry',duration:'60_days',adult_price:460,currency:'AED',entry_type:'VISIT VISA',status:'active'},
    {Id:43,client_id:'7',visa_country:'SALAM AIR SHARJAH',visa_type:'single_entry',duration:'30_days',adult_price:1550,currency:'AED',entry_type:'Visit Visa Change By Flight',status:'active'},
    {Id:44,client_id:'7',visa_country:'Visa Change by Bus',visa_type:'single_entry',duration:'30_days',adult_price:900,currency:'AED',status:'active'}];
  const realFetch=globalThis.fetch,meta=[],sent=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.startsWith('https://nc.test/api/v2/tables/tvi/'))return Response.json({list:visas});
    if(u.startsWith('https://nc.test/api/v2/tables/'))return Response.json({list:[]});
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/')){const b=opts.body;sent.push(b?.entries?JSON.stringify([...b.entries()].map(([k,v])=>[k,String(v)])):String(b||''));return new Response('{"id":1}');}
    return new Response('{}',{status:404});
  };
  try{
    const call=(path,method,body)=>worker.fetch(new Request(`https://worker.test${path}`,{method,headers:{Authorization:`Bearer ${session}`,'Content-Type':'application/json'},body:body&&JSON.stringify(body)}),env,{}).then(r=>r.json());
    const c={Id:7,industry:'travel',client_name:'Tripcod',language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,ta_table_ids:JSON.stringify({visas:'tvi'}),
      chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const cur=await call('/live-travel/whatsapp-menu','GET');
    await call('/live-travel/whatsapp-menu','PUT',{menu:{...cur.menu,enabled:true}});
    const phone='+919778600009',state={convId:'91',stage:'new'};

    // The menu: 🛂 Visa Services holds the visit visas, 🔄 Visa Change has its own row.
    let r=await engineHandleAirIndia(env,c,7,state,phone,'','menu','text');
    await r.turn.deliver();
    const rows=meta.at(-1).interactive.action.sections.flatMap(sec=>sec.rows);
    const visa=rows.filter(x=>x.id.startsWith('TMENU:visas'));
    assert.deepEqual(visa.map(x=>[x.id,x.title,x.description]),[['TMENU:visas~visit','🛂 Visa Services','2 options'],['TMENU:visas~change','🔄 Visa Change','2 options']]);

    // 🛂 Visit Visa → only the visit visas.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TMENU:visas~visit','text');
    assert.equal(r.turn.text,'🛂 We have 2 visit visas 👇\nTap *View list* for details.');
    await r.turn.deliver();
    let list=meta.at(-1).interactive.action.sections[0];
    assert.equal(list.title,'Visit Visa');
    assert.deepEqual(list.rows.map(x=>x.id),['TPORTAL:visas:41','TPORTAL:visas:42']);

    // 🔄 Visa Change → only the visa change services (by flight, by bus).
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TMENU:visas~change','text');
    assert.equal(r.turn.text,'🔄 We have 2 visa change options 👇\nTap *View list* for details.');
    await r.turn.deliver();
    list=meta.at(-1).interactive.action.sections[0];
    assert.equal(list.title,'Visa Change');
    assert.deepEqual(list.rows.map(x=>x.id),['TPORTAL:visas:43','TPORTAL:visas:44']);

    // The single Visa Services row (an older menu message) → which of the two.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','TMENU:visas','text');
    assert.equal(r.turn.text,'Which visa service do you need? 👇');
    const m0=meta.length,s0=sent.length;
    await r.turn.deliver();
    const btns=JSON.stringify([...meta.slice(m0),...sent.slice(s0)]);
    assert.match(btns,/TMENU:visas~visit/);assert.match(btns,/TMENU:visas~change/);

    // Typed: "visa change by flight price" → the visa change options, not the flight search.
    r=await engineHandleAirIndia(env,c,7,{convId:'92',stage:'new'},'+919778600010','','visa change by flight price','text');
    assert.match(r.turn.text,/^🔄 We have 2 visa change options/);
  }finally{ globalThis.fetch=realFetch; }
});
