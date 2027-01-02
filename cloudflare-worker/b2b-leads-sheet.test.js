// B2B Leads → Google Sheet: one row per customer (by WhatsApp number), written after every answer,
// so a customer who stops halfway is still in the sheet. Pure helpers, then the worker handler on
// an in-memory D1 with Google (token + Sheets API) and Chatwoot stubbed.
import './fixed-clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { engineHandleB2bLeads, b2bSheetWrite } from './worker.js';
import { b2bNormalizeConfig, b2bConfigForSave, b2bSheetUrl, b2bSheetHeader, b2bSheetRow, b2bSheetFindRow, b2bSheetTime } from './b2b-leads-flow.js';

const SHEET='https://docs.google.com/spreadsheets/d/18F2lk287frMCOF9XuK6lI-iBoN-Sv9wXLNniUZ8Rde8/edit?gid=0#gid=0';

test('sheet link: kept only when it is a Google Sheets link, saved only when set', ()=>{
  assert.equal(b2bSheetUrl(` ${SHEET} `), SHEET);
  assert.equal(b2bSheetUrl('https://example.com/spreadsheets/d/abcdefghijkl'), '');
  assert.equal(b2bNormalizeConfig({}).sheet_url, '');
  assert.equal(b2bNormalizeConfig({sheet_url:SHEET}).sheet_url, SHEET);
  assert.deepEqual(b2bConfigForSave({}), {});
  assert.deepEqual(b2bConfigForSave({sheet_url:SHEET}), {sheet_url:SHEET});
});

test('sheet header and row: date, name, WhatsApp, city, one column per question, then contact, priority, status', ()=>{
  const cfg=b2bNormalizeConfig({});
  const head=b2bSheetHeader(cfg,{agency:'Tripeeto International'});
  assert.deepEqual(head.slice(0,4), ['Date / Time','Full Name','WhatsApp Number','City']);
  assert.equal(head[4], '1/7 What type of travel leads are you looking for?');
  assert.equal(head[9], '6/7 What type of B2B support are you looking for from Tripeeto International?');
  assert.equal(head[10], '7/7 When are you planning to start working with us?');
  assert.deepEqual(head.slice(11), ['Contact Number','Follow-up Priority','Status','Last Updated']);
  const now=new Date('2026-12-22T05:00:00Z');
  const half=b2bSheetRow({name:'Rahul Nair',startedAt:'2026-12-22T04:45:00Z',answers:['International Travel Leads']},cfg,{waPhone:'919876543210',now});
  assert.equal(half.length, head.length);
  assert.deepEqual(half.slice(0,6), ['22 Dec 2026, 10:15 am','Rahul Nair','+919876543210','','International Travel Leads','']);
  assert.equal(half[13], 'In progress');
  assert.equal(half[14], '22 Dec 2026, 10:30 am');
  const full=b2bSheetRow({name:'A',phone:'+919800000000',city:'Kochi',answers:['x','y','z','t','Asia','Visa Assistance','Immediately']},cfg,{waPhone:'+91 98765 43210',status:'done',now});
  assert.deepEqual(full.slice(10), ['Immediately','+919800000000','High','Completed','22 Dec 2026, 10:30 am']);
  assert.equal(b2bSheetTime('2026-12-22T04:45:00Z','Asia/Dubai'), '22 Dec 2026, 08:45 am');
});

test('sheet row lookup by WhatsApp number skips the header and ignores formatting', ()=>{
  const col=[['WhatsApp Number'],['+919800000001'],[],['91 98765 43210']];
  assert.equal(b2bSheetFindRow(col,'+919876543210'), 4);
  assert.equal(b2bSheetFindRow(col,'919800000001'), 2);
  assert.equal(b2bSheetFindRow(col,'+910000'), 0);
  assert.equal(b2bSheetFindRow([['919876543210']],'919876543210'), 0, 'row 1 is the header');
});

// ── Worker, end to end ──
class D1Statement {
  constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...args){return new D1Statement(this.db,this.sql,args);}
  async run(){const r=this.db.prepare(this.sql).run(...this.args);return {success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:r.changes}};}
  async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};}
}
class D1Database { constructor(){this.db=new DatabaseSync(':memory:');} prepare(sql){return new D1Statement(this.db,sql);} }

const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const SA=JSON.stringify({client_email:'sync@test.iam.gserviceaccount.com',private_key:privateKey.export({type:'pkcs8',format:'pem'})});

// A one-tab sheet in memory behind a stubbed Sheets API; deny=true answers 403 like an unshared sheet.
function google({deny=false}={}){
  const grid=[],calls=[];
  const realFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts={})=>{
    const u=decodeURIComponent(String(url));
    if(u.startsWith('https://oauth2.googleapis.com/token'))return Response.json({access_token:'tok',expires_in:3600});
    if(u.startsWith('https://sheets.googleapis.com/v4/spreadsheets/')){
      calls.push(`${opts.method||'GET'} ${u.split('/spreadsheets/')[1].split('?')[0]}`);
      if(deny)return Response.json({error:{message:'denied'}},{status:403});
      const body=opts.body?JSON.parse(opts.body):null;
      if(u.includes('?fields=sheets'))return Response.json({sheets:[{properties:{sheetId:0,title:'Leads'}}]});
      if(u.includes('values:batchGet'))return Response.json({valueRanges:[{values:grid.length?[grid[0]]:undefined},{values:grid.map(r=>r?[r[2]]:[])}]});
      if(u.includes('values:batchUpdate')){for(const d of body.data){const n=Number(d.range.match(/!A(\d+)$/)[1]);grid[n-1]=d.values[0];}return Response.json({});}
      if(u.includes(':append')){grid.push(body.values[0]);return Response.json({updates:{updatedRange:`'Leads'!A${grid.length}:O${grid.length}`}});}
      return Response.json({error:{message:'?'}},{status:400});
    }
    if(u.startsWith('https://cw.test/'))return new Response('{"id":1}');
    return new Response('{}',{status:404});
  };
  return {grid,calls,restore:()=>{globalThis.fetch=realFetch;}};
}
const client=(o={})=>({Id:9,industry:'travel',client_name:'Tripeeto International',language:'en',lt_chat_style:'b2b_leads',
  lt_b2b:{sheet_url:SHEET,ai:false},chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'cw',...o});

test('worker: every answer lands in the customer\'s own row; a customer who stops halfway stays in the sheet', async()=>{
  const g=google();
  const env={DB:new D1Database(),GOOGLE_SHEETS_SA_JSON:SA};
  try{
    const c=client(),a='+919876543210',b='+919800000202';
    const sa={convId:'77',stage:'new',lead:{}},sb={convId:'78',stage:'new',lead:{}};
    const say=(p,st,t)=>engineHandleB2bLeads(env,c,9,st,p,'',t,'text');

    await say(a,sa,'hi');
    assert.equal(g.grid.length, 2, 'header + a row as soon as the chat starts');
    assert.equal(g.grid[0][2], 'WhatsApp Number');
    assert.deepEqual([g.grid[1][1],g.grid[1][2],g.grid[1][13]], ['','+919876543210','In progress']);
    assert.match(g.grid[1][0], /\d{2} Dec 2026, /);

    await say(a,sa,'Rahul Nair');
    await say(b,sb,'hi');
    await say(b,sb,'Anu Mathew');          // customer B stops here
    assert.equal(g.grid.length, 3, 'one row per customer');
    assert.equal(g.grid[1][1], 'Rahul Nair');
    assert.deepEqual([g.grid[2][1],g.grid[2][2],g.grid[2][13]], ['Anu Mathew','+919800000202','In progress']);

    const writes=g.calls.length;
    await say(a,sa,'hmm');                  // an unclear reply changes nothing → no write
    assert.equal(g.calls.length, writes);

    await say(a,sa,'✅ Yes, use this');
    await say(a,sa,'Kochi');
    for(const t of ['International Travel Leads','Above 3 years','50 leads','Travel Agency','Middle East','Visa Assistance'])await say(a,sa,t);
    assert.equal(g.grid[1][8], 'Middle East');
    assert.equal(g.grid[1][13], 'In progress');
    const r=await say(a,sa,'Immediately');
    assert.equal(r.turn.next, 'human_handover');
    assert.deepEqual(g.grid[1].slice(1,14), ['Rahul Nair','+919876543210','Kochi','International Travel Leads','Above 3 years','50 leads','Travel Agency','Middle East','Visa Assistance','Immediately','+919876543210','High','Completed']);
    assert.equal(g.grid.length, 3);

    // "Talk to agent" mid-way: the row says so.
    await say(b,sb,'talk to agent');
    assert.equal(g.grid[2][13], 'Handed to team');
    const last=await env.DB.prepare('SELECT ok,message FROM lt_b2b_sheet_status WHERE client_id=9').first();
    assert.deepEqual([last.ok,last.message], [1,'Row 3 on “Leads”']);
  }finally{g.restore();}
});

test('worker: no sheet set or no service account → no Google calls; a sheet not shared → the chat goes on and the error is recorded', async()=>{
  let g=google();
  try{
    await engineHandleB2bLeads({DB:new D1Database(),GOOGLE_SHEETS_SA_JSON:SA},client({lt_b2b:{}}),9,{convId:'1',stage:'new',lead:{}},'+919800000001','','hi','text');
    await engineHandleB2bLeads({DB:new D1Database()},client(),9,{convId:'1',stage:'new',lead:{}},'+919800000001','','hi','text');
    assert.equal(g.calls.length, 0);
  }finally{g.restore();}
  g=google({deny:true});
  const env={DB:new D1Database(),GOOGLE_SHEETS_SA_JSON:SA};
  try{
    const r=await engineHandleB2bLeads(env,client({lt_b2b:{sheet_url:SHEET.replace('Rde8','Rde9')}}),9,{convId:'1',stage:'new',lead:{}},'+919800000001','','hi','text');
    assert.equal(r.turn.intent, 'FLOW_ENTRY');
    const last=await env.DB.prepare('SELECT ok,message FROM lt_b2b_sheet_status WHERE client_id=9').first();
    assert.equal(last.ok, 0);
    assert.match(last.message, /share it with sync@test\.iam\.gserviceaccount\.com as Editor/);
  }finally{g.restore();}
});

test('worker: with ctx the write runs after the reply (waitUntil)', async()=>{
  const g=google();
  const env={DB:new D1Database(),GOOGLE_SHEETS_SA_JSON:SA},tasks=[];
  try{
    const r=await engineHandleB2bLeads(env,client(),9,{convId:'1',stage:'new',lead:{}},'+919800000003','','hi','text',{waitUntil:p=>tasks.push(p)});
    assert.equal(r.turn.intent, 'FLOW_ENTRY');
    assert.equal(tasks.length, 1);
    await Promise.all(tasks);
    assert.equal(g.grid[1][2], '+919800000003');
  }finally{g.restore();}
});

test('b2bSheetWrite with no row only writes the header (the Test button)', async()=>{
  const g=google();
  try{
    const r=await b2bSheetWrite({GOOGLE_SHEETS_SA_JSON:SA},{url:SHEET,header:['Date / Time','Full Name','WhatsApp Number']});
    assert.deepEqual(r, {title:'Leads',row:0});
    assert.deepEqual(g.grid, [['Date / Time','Full Name','WhatsApp Number']]);
  }finally{g.restore();}
});
