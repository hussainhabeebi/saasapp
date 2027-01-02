// Tripcod (tripcod.js): Desert Safari / Farm Stay details by text, voice and menu, every time; the bot
// answers again after "Hand back to bot". Other accounts on the Airindia flow are unchanged.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineHandleAirIndia, engineHandoverSilenceTurn, airTrackStaffOutgoing } from './worker.js';
import { tcOn, tcKindIn, tcBareKind, tcListPick, tcOptionsText } from './tripcod.js';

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
  async batch(statements){return Promise.all(statements.map(s=>s.run()));}
}
async function token(secret){
  const body=btoa(JSON.stringify({cid:'7',email:'manager@example.com',exp:Math.floor(Date.now()/1000)+3600}));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body));
  return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
const NOTES='Pickup 3 PM from Dubai hotels. Dune bashing, camel ride, sand boarding, henna, BBQ dinner, tanoura and fire show. '.repeat(4)+'Drop back 9:30 PM.';
const SAFARI={Id:10,client_id:'7',name:'Desert Safari',destination:'Dubai',currency:'AED',sell_price:150,keywords:'desert safari',notes:NOTES,pdf_url:'https://files.test/safari.pdf'};
const FARMS=['Al Ain','Kalba','Hatta','Masafi'].map((p,i)=>({Id:20+i,client_id:'7',name:`${p} Farm Stay`,destination:p,nights:1,currency:'AED',sell_price:200+i*50,inclusions:'Pool;BBQ grill',notes:`${p} farm notes`}));
const MIX={Id:30,client_id:'7',name:'Baku 4N/5D',destination:'Baku',nights:4,currency:'AED',sell_price:1999};
async function harness({name='Tripcod Travels and Solutions',packages=[SAFARI,...FARMS,MIX],lead={},client={}}={}){
  const env={DB:new D1Database(),SESSION_SIGNING_KEY:'s',NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'nc',GEMINI_API_KEY:'k',AIRINDIA_EXTRA_GAP_MS:0,AIRINDIA_FLOW_DELAY_MS:0,AIRINDIA_MEDIA_GAP_MS:0,AIRINDIA_ECHO_WAIT_MS:0};
  const h={env,meta:[],sent:[],failReads:0};
  h.lead={Id:501,ClientId:'7',Phone:'+971500000001',Name:'Asha',Stage:'new',ConversationID:'88',...lead};
  h.c={Id:7,industry:'travel',client_name:name,language:'en',lt_chat_style:'airindia',lt_airindia_office_hours:false,ta_table_ids:JSON.stringify({packages:'tpk'}),
    chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN',...client};
  const real=globalThis.fetch;
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://files.test/safari.pdf')return new Response('%PDF-1.4 x',{headers:{'content-type':'application/pdf'}});
    if(u.includes('generativelanguage.googleapis.com')){
      if(/Translate the following/.test(String(opts.body)))return Response.json({candidates:[{content:{parts:[{text:'[ML] short'}]}}]});
      return Response.json({candidates:[{content:{parts:[{text:'{"known":false,"answer":"","topic":"","kind":"business","book":false,"agent":false}'}]}}]});
    }
    if(u.includes('/tables/tpk/')){if(h.failReads>0){h.failReads--;return new Response('busy',{status:500});}return Response.json({list:packages});}
    if(u.startsWith('https://graph.facebook.com/')){h.meta.push(JSON.parse(opts.body));return new Response('{"messages":[{"id":"w"}]}');}
    if(u.startsWith('https://cw.test/')&&opts.method==='POST'){const b=opts.body;if(b?.get)h.sent.push({text:String(b.get('content')||''),file:b.get('attachments[]')?.name||''});return new Response('{"id":1}');}
    if(u.startsWith('https://cw.test/'))return Response.json({payload:[]});
    if(/\/records\/7(\?|$)/.test(u))return Response.json(h.c);
    if(/\/records\/501(\?|$)/.test(u))return Response.json(h.lead);
    if(u.startsWith('https://nc.test/')){if(opts.method==='PATCH'){const b=JSON.parse(opts.body);for(const x of [].concat(b))if(Number(x.Id)===501)Object.assign(h.lead,x);return Response.json({Id:501});}return Response.json({list:[h.lead],pageInfo:{isLastPage:true}});}
    return new Response('{}',{status:404});
  };
  h.done=()=>{globalThis.fetch=real;};
  // One customer message, as the webhook runs it; returns what went out.
  h.say=async(text,media='text')=>{
    const n=h.sent.length,m=h.meta.length;
    const state={convId:'88',leadId:501,stage:h.lead.Stage,lead:{...h.lead},history:[],activeHistory:[]};
    const r=await engineHandleAirIndia(env,h.c,7,state,h.lead.Phone,'',text,media);
    if(r?.turn?.deliver)await r.turn.deliver();
    if(r?.turn?.next==='human_handover')Object.assign(h.lead,{Stage:'human_handover',Handover:'Yes'});
    return {...r,texts:h.sent.slice(n).map(x=>x.text),files:h.sent.slice(n).map(x=>x.file).filter(Boolean),lists:h.meta.slice(m).map(x=>x.interactive)};
  };
  const session=await token('s');
  h.handover=async takeover=>{const r=await worker.fetch(new Request('https://w.test/chat/handover',{method:'POST',headers:{Authorization:`Bearer ${session}`,'Content-Type':'application/json'},body:JSON.stringify({lead_id:501,takeover})}),env,{waitUntil(){}});assert.equal(r.status,200);};
  return h;
}
const fullSafari=r=>assert.ok(r.texts.some(t=>t.startsWith('🏝️ *Desert Safari*')&&t.includes('AED 150')&&t.includes('Drop back 9:30 PM.')),JSON.stringify(r).slice(0,400));

describe('helpers', ()=>{
  test('only this account', ()=>{
    assert.ok(tcOn({client_name:'Tripcod Travels and Solutions'}));
    for(const n of ['Tripcod','Tripcode Travels LLC','ABC Travels',''])assert.ok(!tcOn({client_name:n}),n);
  });
  test('the group named in a sentence, any language', ()=>{
    for(const t of ['Desert Safari','i want to know about the desert safari for tomorrow please','ഡെസേർട്ട് സഫാരിയുടെ വിവരങ്ങൾ അയച്ചു തരാമോ','मुझे डेजर्ट सफारी के बारे में बताओ','أريد معلومات عن سفاري الصحراء'])assert.equal(tcKindIn(t),'safari',t);
    for(const t of ['Farm stay','ഫാം സ്റ്റേ ഉണ്ടോ'])assert.equal(tcKindIn(t),'farm',t);
    for(const t of ['Dubai 4 nights with desert safari','safari and farm stay','flight ticket','hello',''])assert.equal(tcKindIn(t),'',t);
    assert.equal(tcBareKind('desert safari 12 Dec 2 adults'),'');
  });
  test('a pick: number or name', ()=>{
    const rows=[{title:'A farm',value:'1'},{title:'B farm',value:'2'}];
    assert.equal(tcListPick(rows,'2').value,'2');assert.equal(tcListPick(rows,'a farm').value,'1');
    for(const t of ['3','farm','2 adults',''])assert.equal(tcListPick(rows,t),null,t);
    assert.equal(tcListPick(undefined,'1'),null);
    assert.match(tcOptionsText([{title:'A',detail:'x\n💰 5'}]),/^\*1\. A\*\n💰 5$/);
  });
});

describe('Desert Safari', ()=>{
  for(const phone of ['+971500000001','+971500000002'])
    test(`typed, typed again, voice, menu → the full details each time (${phone})`, async()=>{
      const h=await harness({lead:{Phone:phone}});
      try{
        for(const [t,m] of [['Desert Safari','text'],['Desert Safari','text'],['i want to know about the desert safari for tomorrow','voice'],['ഡെസേർട്ട് സഫാരിയുടെ മുഴുവൻ വിവരങ്ങൾ അയച്ചു തരാമോ പ്ലീസ്','voice'],['TPORTAL:packages:kind-safari','text'],['🐪 Desert Safari','text']]){
          const r=await h.say(t,m);fullSafari(r);
          assert.deepEqual(r.files,['Desert-Safari.pdf']);
          assert.equal(r.texts.filter(x=>x.includes('Drop back 9:30')).length,1,'once per ask');
        }
      }finally{h.done();}
    });
  test('after the manager wrote by hand, and after the bot itself passed the chat to the team', async()=>{
    const h=await harness();
    try{
      await airTrackStaffOutgoing(h.env,h.c,7,{message_type:'outgoing',private:false,conversation:{id:88},content:'Details above'});
      fullSafari(await h.say('Desert Safari'));
      fullSafari(await h.say('can you tell me about desert safari','voice'));
      fullSafari(await h.say('TPORTAL:packages:kind-safari'));
      assert.deepEqual((await h.say('is it fun?')).reason,'staff-active','anything else stays with the teammate');
      h.env.DB.db.exec('DELETE FROM lt_airindia_staff');
      await h.say('talk to agent');
      assert.equal(h.lead.Handover,'Yes');
      fullSafari(await h.say('Desert Safari'));
      assert.ok((await h.say('12 Dec')).silent);
      const state={stage:'human_handover',lead:{...h.lead}};
      assert.equal(await engineHandoverSilenceTurn(h.env,{...h.c,handover_silence_enabled:'Yes'},7,{},state,{},'Desert Safari'),null,'left to the flow');
    }finally{h.done();}
  });
  test('asked while booking another item: not taken as booking details', async()=>{
    const h=await harness();
    try{
      await h.say('menu');await h.say('TENQUIRE:packages:20');
      fullSafari(await h.say('Desert Safari'));
      await h.say('TENQUIRE:packages:10');
      assert.match((await h.say('safari 12 Dec, 2 adults, Farhan')).turn.text,/Our team will confirm/);
    }finally{h.done();}
  });
  test('one failed catalogue read is tried again', async()=>{
    const h=await harness();
    try{ h.failReads=1; fullSafari(await h.say('Desert Safari')); }finally{h.done();}
  });
});

test('Farm Stay: all 4 options with details; a tap, a number or the name opens one', async()=>{
  const h=await harness();
  try{
    for(const t of ['Farm stay','tell me about the farm stay please','TPORTAL:packages:kind-farm']){
      const r=await h.say(t),all=r.texts.join('\n');
      for(const [i,f] of FARMS.entries()){assert.ok(all.includes(`*${i+1}. ${f.name}*`));assert.ok(all.includes(`AED ${f.sell_price}`));assert.ok(all.includes(f.notes));}
      assert.equal(r.lists[0].action.sections[0].rows.length,4);
      assert.match(r.lists[0].body.text,/4 farm stays[\s\S]*reply with the number/);
      assert.ok(!/View list/.test(all)||r.turn.text.includes('Hatta Farm Stay'));
    }
    assert.match((await h.say('3')).turn.text,/^🏝️ \*Hatta Farm Stay\*/);
    assert.ok(!/^🏝️/.test((await h.say('2'))?.turn?.text||''),'a number later on is not a pick');
    await h.say('Farm stay');
    assert.match((await h.say('Kalba Farm Stay')).turn.text,/^🏝️ \*Kalba Farm Stay\*/);
  }finally{h.done();}
});

describe('hand back to bot', ()=>{
  test('the chat went to the team → taken over → handed back: the next messages are answered', async()=>{
    const h=await harness();
    try{
      await h.say('menu');await h.say('talk to agent');
      assert.equal(h.lead.Stage,'human_handover');
      await h.handover(true);
      assert.ok((await h.say('Desert Safari')).silent,'Take over really stops the bot');
      await h.handover(false);
      assert.equal(h.lead.Stage,'contacted');
      assert.ok((await h.say('menu')).turn);
      fullSafari(await h.say('Desert Safari'));
      assert.ok((await h.say('do you have student discount?')).turn,'other enquiries too');
    }finally{h.done();}
  });
  test('a chat already stuck from an earlier hand back works again', async()=>{
    const h=await harness({lead:{Stage:'human_handover',Handover:'No'}});
    try{ const r=await h.say('do you have student discount?');assert.ok(r.turn);assert.equal(r.turn.next,'contacted'); }finally{h.done();}
  });
  test('a "partner?" guess nobody confirmed ends with the hand back', async()=>{
    const h=await harness();
    try{
      await h.say('menu');
      h.env.DB.db.prepare(`INSERT INTO lt_partners (client_id,phone,name,status,note,by_email,created_at,updated_at) VALUES (7,'971500000001','A','suggested','','','x','x')`).run();
      assert.equal((await h.say('hello')).reason,'partner');
      await h.handover(false);
      assert.ok((await h.say('hello')).turn);
    }finally{h.done();}
  });
});

test('other accounts on the same flow are unchanged', async()=>{
  const h=await harness({name:'ABC Travels'});
  try{
    const farm=await h.say('TPORTAL:packages:kind-farm');
    assert.equal(farm.turn.text,'🏡 We have 4 farm stays 👇\nTap *View list* for details.');
    assert.equal(farm.texts.length,0);
    await h.say('talk to agent');
    assert.deepEqual((await h.say('Desert Safari')).silent,true);
    await h.handover(false);
    assert.equal(h.lead.Stage,'human_handover');
  }finally{h.done();}
});
