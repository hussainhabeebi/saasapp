// Airindia chat style with live flights: "Yes, check" searches the agency's suppliers (POOMAS stubbed),
// lists the fares the Air India way, and the chosen flight gets its own checkout link.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { engineHandleAirIndia } from './worker.js';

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

test('Airindia: Yes, check → short flight list (non-stop first) → choose → Continue booking', async()=>{
  const DB=new D1Database(),env={DB,SESSION_SIGNING_KEY:'integration-secret',POOMAS_API_KEY:'poomas-test-key'},session=await token(env.SESSION_SIGNING_KEY);
  const realFetch=globalThis.fetch,meta=[],searches=[];
  const date=new Date(Date.now()+20*86400000).toISOString().slice(0,10);
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://api.flypoomas.com/api/search'){
      searches.push(JSON.parse(opts.body));
      return Response.json({fares:[
        {id:'FARE-C',isBookable:true,supplier:'DUFFEL',displayPrice:21000,totalFare:21000,currency:'INR',airline:'EK',airlineName:'Emirates',flightNumber:'EK 533',origin:'CCJ',destination:'DXB',departureTime:`${date}T04:00:00`,arrivalTime:`${date}T11:00:00`,duration:420,stops:1},
        {id:'FARE-1',isBookable:true,supplier:'DUFFEL',displayPrice:25893,totalFare:25893,currency:'INR',airline:'AI',airlineName:'Air India',flightNumber:'AI 6537',origin:'CCJ',destination:'DXB',departureTime:`${date}T08:50:00`,arrivalTime:`${date}T11:35:00`,duration:255,stops:0},
      ]});
    }
    if(u.startsWith('https://graph.facebook.com/')){meta.push(JSON.parse(opts.body));return new Response('{}');}
    if(u.startsWith('https://cw.test/'))return new Response('{"id":1}');
    return new Response('{}',{status:404});
  };
  try{
    const r0=await worker.fetch(new Request('https://worker.test/live-travel/suppliers',{method:'PATCH',headers:{Authorization:`Bearer ${session}`,'Content-Type':'application/json'},body:JSON.stringify({supplier:'poomas',enabled:true,priority:10})}),env,{});
    assert.equal(r0.status,200);
    const c={Id:7,industry:'travel',client_name:'ABC Travels',language:'en',lt_chat_style:'airindia',lt_fare_options:5,
      chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',wa_phone_id:'PHONE',wa_token:'TOKEN'};
    const phone='+919800000010',state={convId:'88',stage:'new'};
    await engineHandleAirIndia(env,c,7,state,phone,'','AIR:book','text');
    let r=await engineHandleAirIndia(env,c,7,state,phone,'',`CCJ to DXB, ${date}, 1 adult`,'text');
    await r.turn.deliver();
    assert.equal(meta.at(-1).interactive.header.text,'✈️ Your trip');

    r=await engineHandleAirIndia(env,c,7,state,phone,'','AIR:proceed','text');
    assert.equal(searches.length,1);
    assert.equal(searches[0].origin,'CCJ');
    assert.equal(searches[0].destination,'DXB');
    const day=new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});
    // Short, one line per flight, non-stop first, in one message with the pick list.
    assert.equal(r.turn.text,`2 flights for ${day}, CCJ → DXB 👇\n\n1. AI 6537 · 08:50–11:35 · Non-stop · INR 25,893\n2. EK 533 · 04:00–11:00 · 1 stop · INR 21,000\n\nWhich one should I book?`);
    const before=meta.length;
    await r.turn.deliver();
    assert.equal(meta.length-before,1,'a single message');
    const list=meta.at(-1).interactive;
    assert.equal(list.type,'list');
    assert.equal(list.body.text,r.turn.text);
    assert.deepEqual(list.action.sections[0].rows.map(x=>x.title),['1. AI 6537 · 08:50','2. EK 533 · 04:00']);

    r=await engineHandleAirIndia(env,c,7,state,phone,'','AIR:fare:0','text');
    assert.equal(r.turn.text,`Great choice 👍 AI 6537, 08:50–11:35 on ${day}, INR 25,893.\nTap *Continue booking* to add passenger details and pay.`);
    await r.turn.deliver();
    const cta=meta.at(-1).interactive;
    assert.equal(cta.type,'cta_url');
    assert.equal(cta.action.parameters.display_text,'Continue booking');
    assert.match(cta.action.parameters.url,/fareId=FARE-1/);

    // Out of scope after choosing a flight: the team note at once, then — 10 seconds later — the
    // chosen flight's "Continue booking" again (not the flight list).
    const ai={known:false,answer:'',topic:'Canton Fair details',book:false,agent:false};
    const realF=globalThis.fetch;
    globalThis.fetch=async(url,opts)=>String(url).includes('generativelanguage.googleapis.com')?Response.json({candidates:[{content:{parts:[{text:JSON.stringify(ai)}]}}]}):realF(url,opts);
    r=await engineHandleAirIndia({...env,GEMINI_API_KEY:'k',AIRINDIA_HUMAN_DELAY_MS:5},c,7,state,phone,'','Cantan fair details ayakkumo','text');
    globalThis.fetch=realF;
    assert.equal(r.turn.text,'Our team will connect with you about *Canton Fair details* shortly 🙏');
    const m0=meta.length;
    await r.turn.deliver();
    const again=meta.slice(m0).map(x=>x.interactive).filter(Boolean);
    assert.equal(again.length,1);
    assert.equal(again[0].type,'cta_url');
    assert.equal(again[0].body.text,`Your AI 6537 on ${day} is ready 👍\nTap *Continue booking* to add passenger details and pay.`);
    assert.match(again[0].action.parameters.url,/fareId=FARE-1/);

    // A typed flight number works too.
    r=await engineHandleAirIndia(env,c,7,state,phone,'','EK533','text');
    assert.match(r.turn.text,/^Great choice 👍 EK 533, 04:00–11:00/);
  }finally{ globalThis.fetch=realFetch; }
});
