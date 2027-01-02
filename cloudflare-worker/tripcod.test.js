// Tripcod (tripcod.js): Desert Safari / Farm Stay details by text, voice and menu, every time; the bot
// answers again after "Hand back to bot". Other accounts on the Airindia flow are unchanged.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineHandleAirIndia, engineHandoverSilenceTurn, airTrackStaffOutgoing, engineTranscribeVoiceNote } from './worker.js';
import { tcOn, tcKindIn, tcBareKind, tcListPick, tcListRows, tcListText, tcRowKind, tcVideoType, tcHeard, tcAdOpener, tcAdMatch } from './tripcod.js';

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
    if(u.startsWith('https://files.test/v'))return new Response('\0\0\0\x18ftypisom-video',{headers:{'content-type':'application/octet-stream'}});
    if(u==='https://files.test/note.ogg')return new Response(new Uint8Array(4000),{headers:{'content-type':'audio/ogg; codecs=opus'}});
    if(u.includes('generativelanguage')&&String(opts.body).includes('inline_data'))return h.gemini===undefined?new Response('{"error":{"message":"quota"}}',{status:400}):Response.json({candidates:[{content:{parts:[{text:h.gemini}]}}]});
    if(u.includes('generativelanguage.googleapis.com')){
      if(/Translate the following/.test(String(opts.body)))return Response.json({candidates:[{content:{parts:[{text:'[ML] short'}]}}]});
      return Response.json({candidates:[{content:{parts:[{text:'{"known":false,"answer":"","topic":"","kind":"business","book":false,"agent":false}'}]}}]});
    }
    if(u.includes('/tables/tpk/')){if(h.failReads>0){h.failReads--;return new Response('busy',{status:500});}return Response.json({list:packages});}
    if(u.startsWith('https://graph.facebook.com/')){h.meta.push(JSON.parse(opts.body));return new Response('{"messages":[{"id":"w"}]}');}
    if(u.startsWith('https://cw.test/')&&opts.method==='POST'){const b=opts.body;if(b?.get)h.sent.push({text:String(b.get('content')||''),file:b.get('attachments[]')?.name||''});return new Response('{"id":1}');}
    if(u.startsWith('https://cw.test/'))return Response.json({payload:[]});
    if(/\/records\/7(\?|$)/.test(u))return Response.json(h.c);
    if(u.includes('engine_webhook_secret'))return Response.json({list:[h.c]});
    if(/\/records\/501(\?|$)/.test(u))return Response.json(h.lead);
    if(u.startsWith('https://nc.test/')){if(opts.method==='PATCH'){const b=JSON.parse(opts.body);for(const x of [].concat(b))if(Number(x.Id)===501)Object.assign(h.lead,x);return Response.json({Id:501});}return Response.json({list:[h.lead],pageInfo:{isLastPage:true}});}
    return new Response('{}',{status:404});
  };
  h.done=()=>{globalThis.fetch=real;};
  // One customer message, as the webhook runs it; returns what went out.
  h.say=async(text,media='text',adRef=null)=>{
    const n=h.sent.length,m=h.meta.length;
    const state={convId:'88',leadId:501,stage:h.lead.Stage,lead:{...h.lead},history:[],activeHistory:[],...(adRef?{adRef}:{})};
    const r=await engineHandleAirIndia(env,h.c,7,state,h.lead.Phone,'',text,media);
    if(r?.turn?.deliver)await r.turn.deliver();
    if(r?.turn?.next==='human_handover')Object.assign(h.lead,{Stage:'human_handover',Handover:'Yes'});
    return {...r,texts:h.sent.slice(n).map(x=>x.text),files:h.sent.slice(n).map(x=>x.file).filter(Boolean),lists:h.meta.slice(m).map(x=>x.interactive)};
  };
  // A recording through the whole webhook, as Chatwoot sends it.
  h.voice=async n=>{
    const k=h.sent.length,m=h.meta.length,sender={id:5,name:'Asha',phone_number:h.lead.Phone,type:'contact'};
    const r=await worker.fetch(new Request('https://w.test/engine/webhook/sec',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:'message_created',id:n,source_id:'wamid.'+n,message_type:'incoming',private:false,content:'',
      attachments:[{id:n,file_type:'audio',data_url:'https://files.test/note.ogg'}],sender,account:{id:1},inbox:{id:3},conversation:{id:88,inbox_id:3,channel:'Channel::Whatsapp',meta:{sender}}})}),env,{waitUntil(){}});
    return {out:await r.json(),texts:h.sent.slice(k).map(x=>x.text),lists:h.meta.slice(m).map(x=>x.interactive).filter(Boolean)};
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
    for(const x of ['option 2','farm 2','the second one','2nd','number two please'])assert.equal(tcListPick(rows,x)?.value,'2',x);
    assert.equal(tcListPick(rows,'2',{numbers:false}),null);
    assert.equal(tcListText([{title:'A',description:'AED 5',detail:'secret'}],9),'*10. A*\nAED 5');
    const r=tcListRows(['Farm Stay Al Awir Premium Villa A','Farm Stay Al Awir Premium Villa B'].map(title=>({title})));
    assert.deepEqual(r.map(x=>x.title),['1. A','2. B']);
    assert.ok(tcListRows(['Al Awir very long farm name A','Al Ain very long farm name'].map(title=>({title}))).every(x=>x.title.length<=24));
  });
  test('a farm with another activity in its name is still a farm stay', ()=>{
    for(const title of ['Farm Stay + Desert Safari','Farmhouses in Hatta'])assert.equal(tcRowKind({kind:'other',title}),'farm',title);
    assert.equal(tcRowKind({kind:'other',title:'Baku 4N'}),'other');assert.equal(tcRowKind({kind:'safari',title:'Farm safari'}),'safari');
  });
  test('a video is known by its own header', async()=>{
    const v=b=>tcVideoType(new Blob(['\0\0\0\x18ftyp'+b]));
    assert.deepEqual([await v('isom'),await v('3gp4'),await v('qt  '),await tcVideoType(new Blob(['<html>']))],['video/mp4','video/3gpp','','']);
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

describe('Farm Stay', ()=>{
  // Names that are the same once WhatsApp cuts them to 24 characters.
  const NAMES=['Farm Stay Al Awir Premium Villa A','Farm Stay Al Awir Premium Villa B','Farm Stay Khawaneej with Private Pool','Farm Stay Hatta and Desert Safari'];
  const REAL=NAMES.map((name,i)=>({Id:40+i,client_id:'7',name,currency:'AED',sell_price:500+i,notes:`Farm notes ${i}. `+'Pool and BBQ area. '.repeat(60)+`End ${i}.`,video_url:`https://files.test/v${i}a.mp4 https://files.test/v${i}b.mp4`}));
  const opened=(r,i)=>{
    assert.ok(r.texts.some(t=>t.startsWith(`🏝️ *${NAMES[i]}*`)&&t.includes(`End ${i}.`)),`${i}: ${JSON.stringify(r).slice(0,300)}`);
    assert.deepEqual(r.files,['video.mp4','video.mp4']);
    for(const [j,n] of NAMES.entries())if(j!==i)assert.ok(!r.texts.join('\n').includes(n),`only the chosen one, not ${n}`);
  };
  test('the list names every option, without their details', async()=>{
    const h=await harness({packages:[SAFARI,...REAL,MIX]});
    try{
      for(const t of ['Farm stay','tell me about the farm stay please','TPORTAL:packages:kind-farm']){
        const r=await h.say(t),body=r.lists[0].body.text,rows=r.lists[0].action.sections[0].rows;
        assert.equal(r.texts.length,0);assert.deepEqual(r.files,[]);
        for(const [i,n] of NAMES.entries())assert.ok(body.includes(`*${i+1}. ${n}*`));
        assert.ok(!body.includes('Farm notes'));assert.match(body,/We have 4 farm stays/);
        assert.equal(new Set(rows.map(x=>x.title)).size,4);assert.ok(rows.every(x=>x.title.length<=24&&x.description.length<=72));
      }
    }finally{h.done();}
  });
  test('each one tapped, numbered or named, one after the other → its own details and videos', async()=>{
    const h=await harness({packages:[SAFARI,...REAL,MIX]});
    try{
      const rows=(await h.say('Farm stay')).lists[0].action.sections[0].rows;
      for(const [i,x] of rows.entries())opened(await h.say(x.title),i);        // the tap, as WhatsApp sends it
      for(const [i,x] of rows.entries())opened(await h.say(x.id),i);           // the tap, resolved from the chat
      for(const i of [1,0,3,2])opened(await h.say(String(i+1)),i);
      opened(await h.say('the second one','voice'),1);
      opened(await h.say(NAMES[2]),2);
      await airTrackStaffOutgoing(h.env,h.c,7,{message_type:'outgoing',private:false,conversation:{id:88},content:'Hi'});
      opened(await h.say(rows[3].title),3);
    }finally{h.done();}
  });
  test('a number while booking is a booking detail, not a pick', async()=>{
    const h=await harness({packages:[SAFARI,...REAL,MIX]});
    try{
      await h.say('Farm stay');await h.say('1');await h.say('TENQUIRE:packages:40');
      assert.deepEqual((await h.say('2')).files,[]);
    }finally{h.done();}
  });
  test('more than 10: the numbers go on after "More"', async()=>{
    const many=Array.from({length:12},(_,i)=>({...REAL[0],Id:60+i,name:`Farm Stay number ${String.fromCharCode(65+i)} with a fairly long name`}));
    const h=await harness({packages:many});
    try{
      const r=await h.say('Farm stay'),rows=r.lists[0].action.sections[0].rows;
      assert.equal(rows.length,10);
      const r2=await h.say(rows[9].id);
      assert.match(r2.lists[0].action.sections[0].rows[0].title,/^10\. /);
      assert.ok((await h.say('11')).texts.some(t=>t.includes('number K')));
    }finally{h.done();}
  });
});

describe('voice notes', ()=>{
  const FAILED='(SYSTEM NOTE — NOT THE CUSTOMER\'S WORDS: the customer sent a voice note but transcription failed due to a technical issue.)';
  test('names as speech-to-text writes them', async()=>{
    for(const x of ['form stay details',"Farm's day",'farm state'])assert.equal(tcKindIn(tcHeard(x)),'farm',x);
    for(const x of ['dessert safari','desert suffering'])assert.equal(tcKindIn(tcHeard(x)),'safari',x);
    assert.equal(tcHeard('fill the form today'),'fill the form today');
    const h=await harness();
    try{ assert.equal((await h.say('tell me about form stay','voice')).lists.length,1);fullSafari(await h.say('dessert safari details','voice')); }finally{h.done();}
  });
  test('not heard, or not understood → a reply with the Menu, never silence', async()=>{
    const h=await harness();
    try{
      for(const _ of [1,2]){const r=await h.say(FAILED,'voice');assert.match(r.turn?.text||'',/couldn't hear that voice note/);assert.equal(r.turn.historyUserText,'🎤 Voice note');assert.ok(r.texts.length+r.lists.length);}
      for(const x of ['blue elephants sing loudly','the moon is made of cheese','blue elephants sing loudly'])assert.ok((await h.say(x,'voice')).turn,x);
    }finally{h.done();}
  });
  test('still silent: the team has the chat, a teammate just wrote, another account with options off', async()=>{
    let h=await harness({lead:{Stage:'human_handover',Handover:'Yes'}});
    try{ assert.ok((await h.say(FAILED,'voice')).silent); }finally{h.done();}
    h=await harness();
    try{
      await airTrackStaffOutgoing(h.env,h.c,7,{message_type:'outgoing',private:false,conversation:{id:88},content:'Hi'});
      assert.ok((await h.say(FAILED,'voice')).silent);
    }finally{h.done();}
    h=await harness({name:'ABC Travels'});
    try{ assert.match((await h.say(FAILED,'voice')).turn.text,/Our team will listen/,'other accounts: their own reply (airindia-intel.js)'); }finally{h.done();}
    h=await harness({name:'ABC Travels'});h.c.lt_airindia_smart_options=false;
    try{ assert.equal((await h.say(FAILED,'voice')).reason,'unreadable'); }finally{h.done();}
  });
  test('Sarvam and Gemini both fail → Workers AI listens, for this account only', async()=>{
    let n=0;const env={AI:{run:async(m,x)=>{n++;assert.match(m,/whisper/);assert.equal(x.audio,'QQ==');return {text:' farm stay '};}}},none=async()=>null,o={sarvamFn:none,geminiFn:none},audio={base64:'QQ==',mimeType:'audio/ogg'};
    assert.deepEqual(await engineTranscribeVoiceNote(env,{client_name:'Tripcod Travels and Solutions'},7,audio,o),{text:'farm stay',lang:'',by:'Workers AI'});
    assert.equal(await engineTranscribeVoiceNote(env,{client_name:'ABC Travels'},8,audio,o),null);assert.equal(n,1);
    assert.equal((await engineTranscribeVoiceNote(env,{client_name:'Tripcod Travels'},7,audio,{...o,geminiFn:async()=>'hi'})).by,'Gemini');assert.equal(n,1);
  });
});

test('a recording through the whole webhook: heard by Gemini, by the last listener, or by nobody', async()=>{
  const h=await harness({client:{active:'Yes',engine_webhook_secret:'sec'}});
  h.env.DB.db.exec(`CREATE TABLE fp_config (client_id INTEGER, admin_phone_numbers TEXT);`+readFileSync(new URL('./migrations/0011_engine_message_dedup.sql',import.meta.url),'utf8'));
  try{
    h.gemini='Tell me about farm stay';
    let r=await h.voice(9001);assert.match(r.lists[0]?.body.text||JSON.stringify(r),/4 farm stays/);
    h.gemini=undefined;h.env.AI={run:async()=>({text:'desert safari details'})};
    r=await h.voice(9002);fullSafari(r);
    h.env.AI={run:async()=>{throw new Error('down');}};
    r=await h.voice(9003);assert.match(JSON.stringify(r),/couldn't hear that voice note/);
  }finally{h.done();}
});

test('weekday / weekend fares: both in the list and the details, this account only', async()=>{
  const packages=[{...FARMS[0],weekday_price:800,weekend_price:1200},{...FARMS[1],sell_price:0,weekday_price:500},{...FARMS[2],weekend_price:900},FARMS[3]];
  for(const [name,on] of [['Tripcod Travels and Solutions',true],['ABC Travels',false]]){
    const h=await harness({name,packages});
    try{
      const r=await h.say('Farm Stay'),list=[...r.texts,JSON.stringify(r.lists)].join('\n');
      assert.equal(/Weekday AED 800 · Weekend AED 1,200/.test(list),on,list);
      if(!on){assert.doesNotMatch(list,/Weekend/);continue;}
      const a=(await h.say('1')).texts.join('\n');
      assert.match(a,/Weekday: \*AED 800\* per person\n💰 Weekend: \*AED 1,200\* per person/);
      assert.doesNotMatch(a,/AED 200/);
      const b=(await h.say('2')).texts.join('\n');
      assert.match(b,/Weekday: \*AED 500\*/);assert.doesNotMatch(b,/Weekend/);
      assert.match((await h.say('3')).texts.join('\n'),/Weekday: \*AED 300\* per person\n💰 Weekend: \*AED 900\*/);
      assert.match((await h.say('4')).texts.join('\n'),/💰 \*AED 350\* per person/);
    }finally{h.done();}
  }
});

describe('a customer from an ad', ()=>{
  const KAZ={Id:31,client_id:'7',name:'Kazakastan 4N/5D',destination:'Almaty',nights:4,currency:'AED',sell_price:1500,notes:'Shymbulak, Medeu, city tour',pdf_url:'https://files.test/safari.pdf'};
  const packages=[SAFARI,...FARMS,MIX,KAZ],ASK='Hello! Can I get more info on this?';
  const AD={source_type:'ad',source_id:'120200000000001',ctwa_clid:'clid1',headline:'Chat with us',welcome_message:{text:'Hi ! Thanks for checking out Tripcod’s Kazakhstan (Almaty) trip from UAE (Jan 14–18) starting at 1,500 AED. How can we help?'}};
  test('what counts as asking about the ad', ()=>{
    for(const x of [ASK,'Can I get more info on this?','more details please','Details','I am interested','price?','How much is this','I want to know more about this','send me the details','مرحبًا! هل يمكنني الحصول على مزيد من المعلومات حول هذا؟'])assert.ok(tcAdOpener(x),x);
    for(const x of ['Dubai to Kochi flight','visa price for Georgia','Desert Safari details','I want farm stay','ok thanks','my booking status'])assert.ok(!tcAdOpener(x),x);
  });
  test('the ad text finds its package, misspelt or not', ()=>{
    const rows=[{title:'Kazakastan 4N/5D',terms:['Kazakastan 4N/5D']},{title:'Baku 4N/5D',terms:['Baku 4N/5D','Baku']},{title:'Dubai City Tour',terms:['Dubai City Tour','Dubai']}];
    assert.deepEqual(tcAdMatch(['Kazakhstan trip from Dubai'],rows).rows.map(r=>r.title),['Kazakastan 4N/5D']);
    assert.deepEqual(tcAdMatch(['Chat with us','Explore Baku with us'],rows).rows.map(r=>r.title),['Baku 4N/5D']);
    assert.equal(tcAdMatch(['Farm Stay from AED 200'],rows).kind,'farm');
    assert.equal(tcAdMatch(['Chat with us'],rows),null);
  });
  for(const [what,ref,msg] of [['its greeting',AD,ASK],['its headline',{...AD,welcome_message:undefined,headline:'Kazakhstan Trip'},ASK],['a plain hi',AD,'Hi'],['its body text',{source_id:'9',body:'❄️ Almaty winter trip, Jan 14-18. Limited seats'},'I am interested']])
    test(`the package's details and file are sent (${what})`, async()=>{
      const h=await harness({packages});
      try{
        const r=await h.say(msg,'text',ref);
        assert.match(r.texts.join('\n'),/Kazakastan 4N\/5D[\s\S]*Shymbulak/);
        assert.equal(r.files.length,1);
        assert.doesNotMatch(JSON.stringify(r.lists),/Which of these/);
      }finally{h.done();}
    });
  test('only the ad id: its name from the ads report', async()=>{
    const h=await harness({packages});
    try{
      h.env.DB.db.exec(`CREATE TABLE meta_ads_daily (client_id INTEGER,day TEXT,ad_id TEXT,ad_name TEXT,adset_name TEXT,campaign_name TEXT);INSERT INTO meta_ads_daily VALUES (7,'2027-01-01','55','Kazakhstan reel','UAE','Jan')`);
      assert.match((await h.say(ASK,'text',{source_id:'55'})).texts.join('\n'),/Shymbulak/);
    }finally{h.done();}
  });
  test('a farm stay ad: the farm list', async()=>{
    const h=await harness({packages});
    try{assert.match(JSON.stringify((await h.say(ASK,'text',{headline:'Farm Stay offers'})).lists),/4 farm stays/);}finally{h.done();}
  });
  test('no ad text at all: the packages to choose from, not the general options', async()=>{
    const h=await harness({packages});
    try{
      const l=JSON.stringify((await h.say(ASK)).lists);
      assert.match(l,/Which package would you like/);assert.match(l,/Kazakastan/);
    }finally{h.done();}
  });
  test('later in the chat "price?" is about the item being discussed; a named package wins over the ad', async()=>{
    const h=await harness({packages});
    try{
      await h.say(ASK,'text',AD);
      const a=await h.say('Desert Safari','text',AD);
      assert.match(a.texts.join('\n'),/Dune bashing/);
      const b=await h.say('price?','text',AD);
      assert.doesNotMatch((b.texts||[]).join('\n'),/Shymbulak/);
    }finally{h.done();}
  });
  test('through the whole webhook: the ad on the conversation, as Chatwoot sends it', async()=>{
    const h=await harness({packages,client:{active:'Yes',engine_webhook_secret:'sec'}});
    h.env.DB.db.exec(`CREATE TABLE fp_config (client_id INTEGER, admin_phone_numbers TEXT);`+readFileSync(new URL('./migrations/0011_engine_message_dedup.sql',import.meta.url),'utf8'));
    try{
      const sender={id:5,name:'Asha',phone_number:h.lead.Phone,type:'contact'};
      await worker.fetch(new Request('https://w.test/engine/webhook/sec',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:'message_created',id:901,source_id:'wamid.901',message_type:'incoming',private:false,content:ASK,
        sender,account:{id:1},inbox:{id:3},conversation:{id:88,inbox_id:3,channel:'Channel::Whatsapp',meta:{sender},additional_attributes:{referral:AD}}})}),h.env,{waitUntil(){}});
      assert.match(h.sent.map(x=>x.text).join('\n'),/Shymbulak/);
    }finally{h.done();}
  });
  test('another account is unchanged', async()=>{
    const h=await harness({name:'ABC Travels',packages});
    try{const r=await h.say(ASK,'text',AD);assert.doesNotMatch((r.texts||[]).join('\n')+JSON.stringify(r.lists),/Shymbulak|Which package would you like/);}finally{h.done();}
  });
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
