// Mountaineers chat style (Travel Settings → 🧭 Chat Style): human-like short messages, no buttons,
// package photos & video. Pure helpers, then the worker handler end to end on an in-memory D1 with
// the AI, NocoDB packages and Chatwoot stubbed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { engineHandleMountaineers, ltTravelSettingsNormalize } from './worker.js';
import { mtnIsStyle, mtnStart, mtnMissing, mtnSplitMessages, mtnPauses, mtnMatchPackage, mtnMediaItems, mtnReadPlain, mtnApply,
  mtnBuildAiPrompt, mtnParseAiReply, mtnPlan, mtnGreeting, mtnDoneMessages, mtnWantsMedia, mtnWantsHuman, mtnIsRestart,
  MTN_MAX_TURN_PAUSE_MS } from './mountaineers-flow.js';

const PKGS=[
  {Id:1,name:'Manali Snow Trip',destination:'Manali',nights:4,price:14999,currency:'INR',image_url:'https://img.test/m1.jpg',image_url_2:'https://img.test/m2.jpg',video_url:'https://img.test/m.mp4'},
  {Id:2,name:'Spiti Valley Expedition',destination:'Spiti',nights:7,price:24999,currency:'INR'},
  {Id:3,name:'Kedarkantha Winter Trek',destination:'Uttarakhand',nights:5,image_url:'https://img.test/k.jpg'},
];

describe('pure', ()=>{
  test('style switch', ()=>{
    assert.equal(mtnIsStyle({lt_chat_style:'mountaineers'}), true);
    assert.equal(mtnIsStyle({lt_chat_style:'flyindo'}), false);
    assert.equal(mtnIsStyle(null), false);
    assert.equal(ltTravelSettingsNormalize({lt_chat_style:'Mountaineers'}).lt_chat_style, 'mountaineers');
  });
  test('long text becomes short separate messages, no bullets or bold', ()=>{
    const out=mtnSplitMessages('Hey!\n\n- **Manali** is amazing in Jan. Snow everywhere. You will love the Solang valley day and the cafes in old Manali, honestly one of our favourite trips. It runs every weekend.\n2) When are you going?');
    assert.equal(out[0], 'Hey!');
    assert.ok(out.every(m=>m.length<=200), 'each message short');
    assert.ok(out.every(m=>!/^[-*•]|\*\*/.test(m)), 'no bullets / markdown bold');
    assert.equal(out.at(-1), 'When are you going?');
    assert.equal(mtnSplitMessages(['a','b','c','d','e','f','g']).length, 5, 'capped');
    assert.equal(mtnSplitMessages(['a','b','c','d','e','f','g']).at(-1), 'e f g');
  });
  test('typing pauses grow with length and stay under the cap', ()=>{
    const p=mtnPauses(['hi','a much longer message that takes a while to type out','ok']);
    assert.equal(p[0], 0);
    assert.ok(p[1]>p[2]);
    const many=mtnPauses(Array.from({length:5},()=>'x'.repeat(200)));
    assert.ok(many.reduce((a,b)=>a+b,0)<=MTN_MAX_TURN_PAUSE_MS);
    assert.deepEqual(mtnPauses(['a','b'],{fixed:0}), [0,0]);
  });
  test('packages match by destination or name, media = photos then video', ()=>{
    assert.equal(mtnMatchPackage(PKGS,'planning manali in jan')?.Id, 1);
    assert.equal(mtnMatchPackage(PKGS,'that kedarkantha trek?')?.Id, 3);
    assert.equal(mtnMatchPackage(PKGS,'any trip?'), null, 'generic words do not match');
    assert.deepEqual(mtnMediaItems(PKGS[0]).map(i=>i.kind), ['image','image','video']);
    assert.deepEqual(mtnMediaItems(PKGS[1]), []);
  });
  test('plain reading of details', ()=>{
    assert.deepEqual(mtnReadPlain('we are 4 people, 2 kids',{}), {adults:4,kids:2});
    assert.equal(mtnReadPlain('5',{step:'travellers'}).adults, 5);
    assert.equal(mtnReadPlain('just me',{}).adults, 1);
    assert.equal(mtnReadPlain('15 jan',{step:'date'}).date, '15 jan');
    assert.equal(mtnReadPlain('march maybe',{step:'date'}).date, 'march');
    assert.equal(mtnReadPlain('Rahul',{step:'name'}).name, 'Rahul');
    assert.equal(mtnReadPlain('my name is anu',{}).name, 'Anu');
    assert.equal(mtnReadPlain('manali',{packages:PKGS,step:'destination'}).pkgId, '1');
    assert.equal(mtnReadPlain('ladakh',{packages:PKGS,step:'destination'}).destination, 'Ladakh', 'a place without a package still counts');
    assert.equal(mtnReadPlain('how much is it?',{packages:PKGS,step:'destination'}).destination, undefined);
  });
  test('apply + missing order', ()=>{
    let s=mtnStart();
    assert.deepEqual(mtnMissing(s), ['destination','date','travellers','name']);
    assert.deepEqual(mtnMissing(s,{knownName:'Anu'}), ['destination','date','travellers']);
    let r=mtnApply(s,{destination:'manali'},{packages:PKGS});
    assert.equal(r.state.destination, 'Manali'); assert.equal(r.state.pkgId, '1'); assert.equal(r.newDestination, true);
    r=mtnApply(r.state,{date:'Jan',adults:3},{packages:PKGS});
    assert.equal(r.newDestination, false);
    assert.deepEqual(mtnMissing(r.state), ['name']);
  });
  test('AI prompt and reply parsing', ()=>{
    const p=mtnBuildAiPrompt(mtnApply(mtnStart(),{destination:'Manali'},{packages:PKGS}).state,{text:'price?',agency:'Mountaineers',packages:PKGS,kb:'Manali from 14999',
      history:[{role:'assistant',content:'Where are you planning to go?'}]});
    assert.match(p.system, /travel consultant at Mountaineers/);
    assert.match(p.system, /No bullet points/);
    assert.match(p.system, /Still missing: date, travellers, name/);
    assert.match(p.system, /id 1: Manali Snow Trip \(Manali\), 4N\/5D, from INR 14999, has photos\/video/);
    assert.match(p.user, /You: Where are you planning to go\?/);
    const a=mtnParseAiReply('```json\n{"messages":["ooh manali 😍","starts at 14,999 pp","when are you planning?"],"destination":"Manali","adults":"2","send_media":true}\n```');
    assert.deepEqual(a.messages, ['ooh manali 😍','starts at 14,999 pp','when are you planning?']);
    assert.equal(a.adults, 2); assert.equal(a.sendMedia, true); assert.equal(a.handover, false);
    assert.equal(mtnParseAiReply('nope'), null);
    assert.equal(mtnParseAiReply('{"messages":[]}'), null);
  });
  test('reply plan: the question moves after the photos', ()=>{
    const plan=mtnPlan(['ooh manali 😍','snow is great right now','when are you planning?'],{media:[{kind:'image',url:'x'}],destination:'Manali'});
    assert.deepEqual(plan.before, ['ooh manali 😍','snow is great right now','Check these out from our Manali trips 📸']);
    assert.deepEqual(plan.after, ['when are you planning?']);
    assert.deepEqual(mtnPlan(['hi']), {before:['hi'],media:[],after:[]});
  });
  test('scripted lines sound human', ()=>{
    assert.deepEqual(mtnGreeting('Mountaineers'), ['Hey 👋','This is Mountaineers','Where are you planning to go?']);
    assert.equal(mtnGreeting('Mountaineers',{name:'Anu Mathew'})[0], 'Hey Anu 👋');
    const d=mtnDoneMessages({destination:'Manali',date:'Jan',adults:2,kids:1,name:'Anu'});
    assert.equal(d[1], 'Manali · Jan · 2 adults, 1 kid');
    assert.ok(mtnWantsMedia('can u send pics')); assert.ok(!mtnWantsMedia('price?'));
    assert.ok(mtnWantsHuman('can I talk to someone')); assert.ok(mtnWantsHuman('pls call me')); assert.ok(!mtnWantsHuman('talk soon'));
    assert.ok(mtnIsRestart('Hii')); assert.ok(!mtnIsRestart('hi, manali price?'));
  });
});

class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database { constructor(){this.db=new DatabaseSync(':memory:');} prepare(sql){return new D1Statement(this.db,sql);} }

function harness(){
  const sent=[],prompts=[];let ai=null;
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url);
    if(u.includes('generativelanguage.googleapis.com')){prompts.push(String(opts.body||''));return Response.json({candidates:[{content:{parts:[{text:typeof ai==='string'?ai:JSON.stringify(ai)}]}}]});}
    if(u.startsWith('https://nc.test/'))return Response.json({list:PKGS});
    if(u.startsWith('https://img.test/'))return new Response(new Blob([new Uint8Array(2048)],{type:u.endsWith('.mp4')?'video/mp4':'image/jpeg'}));
    if(u.startsWith('https://cw.test/')){
      const b=opts.body;
      if(b?.get){const f=b.get('attachments[]');sent.push(f?{media:f.type||f.name}:{text:b.get('content')});}
      else if(typeof b==='string'){const j=JSON.parse(b);sent.push(j.labels?{labels:j.labels}:{text:j.content});}
      return new Response('{"id":1}');
    }
    return new Response('{}',{status:404});
  };
  return {sent,prompts,setAi:v=>{ai=v;},restore:()=>{globalThis.fetch=realFetch;}};
}
const client=(o={})=>({Id:9,industry:'travel',client_name:'Mountaineers',language:'en',lt_chat_style:'mountaineers',
  ta_table_ids:JSON.stringify({packages:'tblPkg'}),chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',...o});

test('worker: greets like a person, sends Manali photos & video, asks one thing at a time, hands over', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',GEMINI_API_KEY:'k',MOUNTAINEERS_GAP_MS:'0'};
  try{
    const c=client(),phone='+919800000101',state={convId:'77',stage:'new'};
    assert.equal(await engineHandleMountaineers(env,{...c,lt_chat_style:''},9,state,phone,'hi','text'), null, 'off by default');
    assert.equal(await engineHandleMountaineers(env,c,9,state,phone,'stop','text'), null, 'opt-out keeps its own path');

    let r=await engineHandleMountaineers(env,c,9,state,phone,'hi','text');
    assert.equal(h.prompts.length, 0, 'greeting needs no AI');
    await r.turn.deliver();
    assert.deepEqual(h.sent.map(x=>x.text), ['Hey 👋','This is Mountaineers','Where are you planning to go?'], 'three short messages');
    assert.ok(!h.sent.some(x=>x.media), 'no buttons, no media yet');

    h.sent.length=0;
    h.setAi({messages:['ooh manali 😍','snow is just starting there','when are you planning to go?'],destination:'Manali',package_id:'1'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'thinking manali','text');
    assert.equal(r.turn.qualAnswers.destination, 'Manali');
    await r.turn.deliver();
    assert.deepEqual(h.sent.map(x=>x.text||x.media), ['ooh manali 😍','snow is just starting there','Check these out from our Manali trips 📸',
      'image/jpeg','image/jpeg','video/mp4','when are you planning to go?']);

    // The same place again doesn't resend the gallery; "send pics" does.
    h.sent.length=0;
    h.setAi({messages:['nice','how many of you?'],date:'January'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'jan end','text');
    await r.turn.deliver();
    assert.ok(!h.sent.some(x=>x.media));
    assert.equal(r.turn.qualAnswers.travel_date, 'January');

    h.sent.length=0;
    h.setAi({messages:['4 of you, great','sending a few more','and your name?'],adults:4,send_media:true});
    r=await engineHandleMountaineers(env,c,9,state,phone,'4 people. can u send some videos','text');
    await r.turn.deliver();
    assert.equal(h.sent.filter(x=>x.media).length, 3);
    assert.equal(h.sent.at(-1).text, 'and your name?');

    h.sent.length=0;
    h.setAi({messages:['thanks Rahul'],name:'Rahul'});
    r=await engineHandleMountaineers(env,c,9,state,phone,'Rahul','text');
    assert.equal(r.turn.route, 'human');
    assert.equal(r.turn.intent, 'BOOKING');
    assert.equal(r.turn.leadFields.Name, 'Rahul');
    assert.match(r.turn.tripRequest.notes, /Destination: Manali\nTravel date: January\nTravellers: 4 adults\nName: Rahul/);
    await r.turn.deliver();
    const texts=h.sent.filter(x=>x.text).map(x=>x.text);
    assert.deepEqual(texts, ['thanks Rahul','Perfect Rahul, noted everything 👍','Manali · January · 4 adults','Let me check availability and the best price for you','Will get back to you here shortly']);
    assert.ok(h.sent.some(x=>x.labels), 'handover label');

    // With the team now: silent, until the customer says hi again.
    const after={...state,stage:'human_handover'};
    assert.equal(await engineHandleMountaineers(env,c,9,after,phone,'ok thanks','text'), null);
    r=await engineHandleMountaineers(env,c,9,after,phone,'hello','text');
    assert.match(r.turn.text, /^Hey 👋/);

    r=await engineHandleMountaineers(env,c,9,state,phone,'can I talk to someone','text');
    assert.equal(r.introAction.intent, 'WANTS_HUMAN');
  }finally{ h.restore(); }
});

test('worker: without the AI the script still sounds human and moves on', async()=>{
  const h=harness();
  const env={DB:new D1Database(),NOCODB_BASE:'https://nc.test',MOUNTAINEERS_GAP_MS:'0'};
  try{
    const c=client({lt_flyindo_ai:false}),phone='+919800000102',state={convId:'78',stage:'new',lead:{Name:'Anu Mathew'}};
    let r=await engineHandleMountaineers(env,c,9,state,phone,'hey','text');
    assert.match(r.turn.text, /^Hey Anu 👋/);
    r=await engineHandleMountaineers(env,c,9,state,phone,'spiti','text');
    assert.deepEqual(r.turn.text.split('\n'), ['Spiti, nice choice 🙌','When are you planning to travel?','Dates or even just the month is fine']);
    r=await engineHandleMountaineers(env,c,9,state,phone,'15 june','text');
    assert.match(r.turn.text, /How many of you are going\?/);
    r=await engineHandleMountaineers(env,c,9,state,phone,'2 adults 1 kid','text');
    assert.equal(r.turn.route, 'human', 'name already known → straight to the team');
    assert.match(r.turn.text, /Spiti · 15 june · 2 adults, 1 kid/);
    assert.equal(h.prompts.length, 0);
  }finally{ h.restore(); }
});
