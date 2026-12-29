// A long bot message (an itinerary) shows once and goes out once. Real case, KMC, Dec 2026: the send log
// was cut at 2000 characters, so the itinerary came back as a teammate's message ("Leadvyne") next to
// the bot's own reply.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chatsV2Ready} from './chats-v2.js';
import {sqliteD1} from './umrah-test-env.js';
import {engineSendChatwootReply,engineRecordStaffReply,engineDropBotPartRows,chatsDropBotPartDuplicates,engineIsBotEcho,engineHandleMountaineers} from './worker.js';

const ITIN='*Kashmir*\n\n❄️🏔️ കാശ്മീർ – KERALA TO KERALA\n'+Array.from({length:11},(_,i)=>`ദിവസം ${i+1}: ${'ശ്രീനഗർ ഗുൽമാർഗ് പഹൽഗാം കാഴ്ചകൾ '.repeat(8)}`).join('\n');
const SUMMARY='നിങ്ങളുടെ വിവരങ്ങൾ രേഖപ്പെടുത്തി. 📅 Travel Date: March 14';
const C={Id:9,client_name:'KMC',chatwoot_base:'https://cw.test',chatwoot_account_id:'1',chatwoot_token:'t'};
const SCHEMA=readFileSync(new URL('./migrations/0076_lead_messages.sql',import.meta.url),'utf8').replace(/--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean);
const OLD=(env,text,at=Date.now())=>env.DB.prepare(`INSERT INTO bot_reply_log (client_id,conv_id,reply,kind,ok,created_at) VALUES (9,?,?,'text',1,?)`).bind('77',text.slice(0,2000),new Date(at).toISOString()).run();
async function setup(t){
  const env={DB:sqliteD1(),NOCODB_BASE:'https://nc.test'}, sent=[], real=globalThis.fetch;
  for(const q of SCHEMA) await env.DB.prepare(q).run();
  await chatsV2Ready(env);
  await env.DB.prepare(`CREATE TABLE bot_reply_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, phone TEXT, conv_id TEXT, user_text TEXT, route TEXT, reply TEXT, kind TEXT, ok INTEGER, steps_json TEXT, created_at TEXT NOT NULL)`).run();
  let refuse=false;
  globalThis.fetch=async(u,o={})=>{
    u=String(u);
    if(u.startsWith('https://cw.test/')&&o.body?.get){ if(refuse) return new Response('no',{status:422}); sent.push(o.body.get('content')); return new Response('{"id":1}'); }
    if(u.startsWith('https://nc.test/')) return Response.json({list:[{Id:5,ConvHistory:'[]'}]});
    return new Response('{}',{status:404});
  };
  t.after(()=>{ globalThis.fetch=real; });
  const add=(content,sender_type,ms=0,sender_name='')=>env.DB.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type,sender_name) VALUES (5,9,'assistant',?,?,?,?)`).bind(content,new Date(Date.now()+ms).toISOString(),sender_type,sender_name).run();
  const rows=async()=>(await env.DB.prepare(`SELECT content,sender_type,sender_name FROM lead_messages ORDER BY ts`).all()).results;
  return {env,sent,add,rows,refuse:v=>{ refuse=v; }};
}

test('the whole message is in the send log, so its echo is the bot\'s', async t=>{
  const s=await setup(t); assert.ok(ITIN.length>2000&&ITIN.length<3500);
  assert.equal(await engineSendChatwootReply(s.env,C,9,'77',ITIN),true);
  const {reply}=await s.env.DB.prepare('SELECT reply FROM bot_reply_log').first();
  assert.equal(reply,s.sent[0]); assert.equal(engineIsBotEcho(s.sent[0],[reply]),true);
});

test('log rows cut at 2000 characters: recognised by their start, a different message is not', ()=>{
  const cut=ITIN.slice(0,2000);
  assert.equal(engineIsBotEcho(ITIN,[cut]),true);
  assert.equal(engineIsBotEcho('Hi, '+ITIN,[cut]),false);
  assert.equal(engineIsBotEcho(ITIN,[ITIN.slice(0,500)]),false,'a short message that starts the same is not enough');
});

test('echo before the turn ends: shown as the bot, then replaced by the full reply', async t=>{
  const s=await setup(t); await OLD(s.env,ITIN);
  const since=new Date(Date.now()-5000).toISOString();
  await engineRecordStaffReply(s.env,C,9,{id:901,message_type:'outgoing',content:ITIN,conversation:{id:77},sender:{type:'user',name:'Leadvyne'}});
  assert.deepEqual((await s.rows()).map(r=>r.sender_type),['bot'],'never "Leadvyne"');
  assert.equal(await engineDropBotPartRows(s.env,5,`${SUMMARY}\n\n${ITIN}`,since,{clientId:9,convId:'77'}),1);
});

test('chats already showing it twice are put right when opened; what a teammate typed stays', async t=>{
  const s=await setup(t); await OLD(s.env,ITIN);
  await s.add(ITIN,'agent',0,'Leadvyne'); await s.add('നമസ്കാരം, ഞാൻ KMC ടീമിൽ നിന്നാണ്','agent',5,'Asha'); await s.add(`${SUMMARY}\n\n${ITIN}`,'bot',2000);
  assert.equal(await chatsDropBotPartDuplicates(s.env,5,9),1);
  assert.deepEqual((await s.rows()).map(r=>r.sender_name||r.sender_type),['Asha','bot']);
});

test('the same long message is not sent twice within 2 minutes; short ones and other chats are not held', async t=>{
  const s=await setup(t), send=(x,conv='77')=>engineSendChatwootReply(s.env,C,9,conv,x);
  s.refuse(true); assert.equal(await send(ITIN),false); s.refuse(false);
  assert.equal(await send(ITIN),true,'a failed send can be tried again');
  await Promise.all([send(ITIN),send(ITIN)]); assert.equal(s.sent.length,1);
  await send(ITIN,'78'); await send('Ok 👍'); await send('Ok 👍'); assert.equal(s.sent.length,4);
});

test('final summary: no itinerary when a teammate has just sent it, or it is in the chat as a PDF', async t=>{
  const c={...C,industry:'travel',language:'en',lt_chat_style:'mountaineers',lt_flyindo_ai:false,lt_mtn_builtin_kb:false,lt_mtn_kmc:{},ta_table_ids:JSON.stringify({packages:'tp',itineraries:'ti'}),lt_mtn_itineraries:[{name:'Kashmir',text:ITIN.replace('*Kashmir*\n\n','')}]};
  const run=async(seed)=>{
    const s=await setup(t), inner=globalThis.fetch;
    globalThis.fetch=async(u,o)=>String(u).includes('/tables/tp/')?Response.json({list:[{Id:3,name:'Kashmir',destination:'Kashmir',nights:10,price_per_person:24500,currency:'INR'}]}):String(u).includes('/tables/ti/')?Response.json({list:[]}):inner(u,o);
    await seed(s);
    const state={convId:'77',stage:'new',lead:{Id:5,Name:'Asha'},leadId:5}; let r;
    for(const m of ['hi','kashmir','March 14','2 adults','0','double','no','kochi']){ r=await engineHandleMountaineers(s.env,c,9,state,'+919800000777',m,'text'); if(r?.turn?.route==='human') return r.turn.text; }
    throw new Error('never reached the summary: '+r?.turn?.text);
  };
  assert.match(await run(async()=>{}),/ദിവസം 11/,'sent once normally');
  assert.doesNotMatch(await run(s=>s.add(ITIN,'agent',0,'Asha')),/ദിവസം 11/);
  assert.doesNotMatch(await run(s=>s.env.DB.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type,attachment) VALUES (5,9,'assistant','',?,'agent',?)`).bind(new Date().toISOString(),JSON.stringify({kind:'file',name:'Itinerary-Kashmir.pdf'})).run()),/ദിവസം 11/);
});

// KMC, Dec 2026: the itinerary was typed with "- " and **bold**; it went out once, as "• " and *bold*, and
// the copy that came back no longer matched: a second bubble under the reply.
const TYPED='**Kashmir**\n\n- മാർച്ച്: 14, 18, 23\n- ഏപ്രിൽ: 01, 04\n[Map](https://maps.test/k)\n'+'ശ്രീനഗർ ഗുൽമാർഗ് പഹൽഗാം '.repeat(30);
const echo=(s,content,id=901)=>engineRecordStaffReply(s.env,C,9,{id,message_type:'outgoing',content,conversation:{id:77},sender:{type:'user',name:'Leadvyne'}});
test('a reply changed by WhatsApp formatting still shows once, whichever comes first', async t=>{
  const s=await setup(t), full=`${SUMMARY}\n\n${TYPED}`; await engineSendChatwootReply(s.env,C,9,'77',TYPED); const out=s.sent[0]; assert.notEqual(out,TYPED);
  await s.add(full,'bot'); assert.equal(await echo(s,out),false); assert.equal((await s.rows()).length,1);
  const u=await setup(t); await engineSendChatwootReply(u.env,C,9,'77',TYPED);
  await echo(u,out); assert.equal((await u.rows()).length,1); assert.equal(await engineDropBotPartRows(u.env,5,full,new Date(Date.now()-5000).toISOString(),{clientId:9,convId:'77'}),1);
});
test('old chats: the copy that came back goes, the reply and real separate messages stay', async t=>{
  const s=await setup(t), full=`${SUMMARY}\n\n${TYPED}`; await engineSendChatwootReply(s.env,C,9,'77',TYPED);
  await s.add('ഏത് package ആണ് നോക്കുന്നത്?','bot',-9000); await s.add(full,'bot'); const out=s.sent[0];
  const put=(content,cw,ms)=>s.env.DB.prepare(`INSERT INTO lead_messages (lead_id,client_id,role,content,ts,sender_type,cw_id) VALUES (5,9,'assistant',?,?,'bot',?)`).bind(content,new Date(Date.now()+ms).toISOString(),cw).run();
  // The itinerary really sent on its own, then again inside a summary that went out whole: both stay.
  await put(out,900,5000); await OLD(s.env,full); assert.equal(await chatsDropBotPartDuplicates(s.env,5,9),0); await s.env.DB.prepare(`DELETE FROM lead_messages WHERE cw_id=900`).run(); await s.env.DB.prepare(`DELETE FROM bot_reply_log WHERE id>1`).run();
  await put(out,901,5000); await put('Contact card: Asha, our travel expert',902,6000);
  assert.equal(await chatsDropBotPartDuplicates(s.env,5,9),1); const left=(await s.rows()).map(r=>r.content); assert.equal(left.length,3); assert.ok(left.includes(full)&&left.some(x=>x.startsWith('Contact card')));
});
