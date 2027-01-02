// A reply refused as "24-hour window closed" while the customer had just written (an out-of-date
// Chatwoot conversation) is sent again to the right place, not shown as "send a template".
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chatsV2Ready, chatsV2MessageStatus } from './chats-v2.js';
import { waWindowGuard, waIsWindowRefusal, waWindowOpenAt, waConvIsStale } from './wa-window-guard.js';
import { waExplain } from './wa-errors.js';

function d1(db){
  const prep=sql=>{
    let args=[];
    const st={
      bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
      async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
      async all(){ return {results:db.prepare(sql).all(...args)}; },
      async first(){ return db.prepare(sql).get(...args)||null; },
    };
    return st;
  };
  return {prepare:prep, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}

const CHATWOOT_ERR='Message not sent because the WhatsApp 24-hour customer service window is closed and no template parameters were provided. Send an approved template message instead.';
const C={Id:7};
const LEAD={Id:11, ClientId:7, Phone:'919744250000', InboxId:'3', ConversationID:'100'};
let raw, env, calls;
const iso=ms=>new Date(Date.now()-ms).toISOString();
function put(role, content, agoMs, extra={}){
  raw.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts, kind, meta, cw_id, status) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(11, 7, role, content, iso(agoMs), extra.kind||'text', extra.meta||'{}', extra.cw_id??null, extra.status||'');
}
function deps(over={}){
  return {
    loadLead:async()=>LEAD,
    currentConv:async(c, lead, dead)=>{ calls.push(['currentConv', lead.InboxId, dead]); return over.conv??200; },
    postText:async(c, conv, text)=>{ calls.push(['post', conv, text]); return over.postOk===false?new Response('{}', {status:500}):new Response(JSON.stringify({id:555})); },
    metaSend:async(env, c, cid, inbox, phone, msg)=>{ calls.push(['meta', inbox, phone, msg.text.body]); return {ok:over.metaOk!==false, wamid:'wamid.x'}; },
    isInstagram:()=>false,
    saveConv:async(env, leadId, conv)=>{ calls.push(['save', leadId, conv]); },
    broadcast:async()=>{},
  };
}
const row=()=>({...raw.prepare(`SELECT cw_id, status, error FROM lead_messages WHERE role='assistant' ORDER BY id DESC LIMIT 1`).get()});

beforeEach(async()=>{
  raw=new DatabaseSync(':memory:');
  raw.exec(readFileSync(new URL('./migrations/0076_lead_messages.sql', import.meta.url), 'utf8'));
  env={DB:d1(raw)};
  assert.equal(await chatsV2Ready(env), true);
  calls=[];
});

test('recognises Chatwoot\'s and Meta\'s window refusals', ()=>{
  assert.equal(waIsWindowRefusal(CHATWOOT_ERR), true);
  assert.equal(waIsWindowRefusal('Re-engagement message (#131047)'), true);
  assert.equal(waIsWindowRefusal('number not on WhatsApp (#131026)'), false);
});

test('customer wrote a minute before: the reply is resent to their current conversation and shows as sent', async()=>{
  put('user', 'Hi', 60e3, {meta:'{"inbox":"3"}'});
  put('assistant', 'hi', 30e3, {cw_id:901, status:'failed', error:CHATWOOT_ERR});
  const r=await waWindowGuard(env, deps(), C, {cwId:901, convId:100, error:CHATWOOT_ERR});
  assert.deepEqual({stale:r.stale, resent:r.resent, via:r.via}, {stale:true, resent:true, via:'chatwoot'});
  assert.deepEqual(calls[0], ['currentConv', '3', 100]);
  assert.deepEqual(calls[1], ['post', 200, 'hi']);
  assert.deepEqual(calls[2], ['save', 11, '200']);
  assert.deepEqual(row(), {cw_id:555, status:'sent', error:''});
  // Only once: a repeated receipt for the same message does nothing more.
  calls=[];
  await waWindowGuard(env, deps(), C, {cwId:901, convId:100, error:CHATWOOT_ERR});
  assert.equal(calls.length, 0);
});

test('no other conversation: sent straight to WhatsApp from the number the customer wrote to', async()=>{
  put('user', 'Hi', 60e3, {meta:'{"inbox":"3"}'});
  put('assistant', 'hi', 30e3, {cw_id:902, status:'failed', error:CHATWOOT_ERR});
  const r=await waWindowGuard(env, deps({conv:0}), C, {cwId:902, convId:100, error:CHATWOOT_ERR});
  assert.equal(r.via, 'whatsapp');
  assert.deepEqual(calls.at(-1), ['meta', '3', '919744250000', 'hi']);
  assert.deepEqual(row(), {cw_id:-902, status:'sent', error:''});
});

test('both routes fail: the bubble says the conversation was out of date, not "send a template"', async()=>{
  put('user', 'Hi', 60e3);
  put('assistant', 'hi', 30e3, {cw_id:903, status:'failed', error:CHATWOOT_ERR});
  const r=await waWindowGuard(env, deps({postOk:false, metaOk:false}), C, {cwId:903, convId:100, error:CHATWOOT_ERR});
  assert.equal(r.resent, false);
  const e=row();
  assert.equal(e.status, 'failed');
  assert.match(e.error, /^Stale window:/);
  const d=waExplain(e.error);
  assert.equal(d.title, 'Sent to an out-of-date conversation');
  assert.equal(d.action, 'retry');
  // A repeated receipt doesn't put the misleading text back.
  await chatsV2MessageStatus(env, 7, {cwId:903, status:'failed', error:CHATWOOT_ERR});
  assert.match(row().error, /^Stale window:/);
});

test('the window really was closed (customer last wrote 2 days ago): left alone, template advice stands', async()=>{
  put('user', 'Hi', 2*864e5);
  put('assistant', 'hi', 30e3, {cw_id:904, status:'failed', error:CHATWOOT_ERR});
  assert.equal(await waWindowGuard(env, deps(), C, {cwId:904, convId:100, error:CHATWOOT_ERR}), null);
  assert.equal(calls.length, 0);
  assert.equal(waExplain(CHATWOOT_ERR).title, '24-hour window closed');
  assert.equal((await waWindowOpenAt(env, 11, new Date().toISOString())).open, false);
});

test('other failures (not a window refusal) are not touched', async()=>{
  put('user', 'Hi', 60e3);
  put('assistant', 'hi', 30e3, {cw_id:905, status:'failed'});
  assert.equal(await waWindowGuard(env, deps(), C, {cwId:905, convId:100, error:'number not on WhatsApp (#131026)'}), null);
});

test('chatsV2MessageStatus hands a fresh failure to the guard hook', async()=>{
  put('user', 'Hi', 60e3);
  put('assistant', 'hi', 30e3, {cw_id:906, status:'sent'});
  const seen=[];
  await chatsV2MessageStatus(env, 7, {cwId:906, status:'failed', error:CHATWOOT_ERR}, {afterFail:f=>seen.push(f)});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].cwId, 906);
});

const photo=(cw, ago=0)=>{ put('user', 'hi', 120e3+ago, {meta:'{"inbox":"3"}'}); put('assistant', 'Happy birthday', 30e3+ago, {cw_id:cw, kind:'image', status:'failed'});
  raw.prepare(`UPDATE lead_messages SET attachment=? WHERE cw_id=?`).run(JSON.stringify({kind:'image', url:'https://cw/p.png', name:'p.png', cw_id:cw}), cw); };
const fileDeps=(over={})=>({...deps(over), loadFile:async a=>{ calls.push(['load', a.url]); return over.noFile?null:{name:a.name}; },
  postFile:async(c, conv, f, cap)=>{ calls.push(['postFile', conv, f.name, cap]); return new Response(JSON.stringify({id:556}), {status:over.fileStatus||200}); },
  metaSendFile:async(env, c, cid, inbox, phone, f, o)=>{ calls.push(['metaFile', inbox, f.name, o.caption]); return {ok:true, wamid:'w'}; }});
const run=(cw, d)=>waWindowGuard(env, d, C, {cwId:cw, convId:100, error:CHATWOOT_ERR});

test('a photo is resent too, keeps one bubble, and the dead conversation is remembered', async()=>{
  photo(910);
  // The webhook of the new copy got there first.
  raw.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts, kind, attachment, cw_id) VALUES (11,7,'assistant','',?,'image','{"kind":"image","cw_id":556}',556)`).run(iso(0));
  const r=await run(910, fileDeps());
  assert.equal(r.resent, true);
  assert.deepEqual(calls.find(x=>x[0]==='postFile'), ['postFile', 200, 'p.png', 'Happy birthday']);
  assert.deepEqual(row(), {cw_id:556, status:'sent', error:''});
  assert.equal(raw.prepare(`SELECT COUNT(*) n FROM lead_messages WHERE role='assistant'`).get().n, 1);
  assert.equal(await waConvIsStale(env, 7, 100), true);
  assert.equal(await waConvIsStale(env, 7, 200), false);
});
test('a photo with no other conversation goes straight to WhatsApp; after a timeout it is not sent twice', async()=>{
  photo(911);
  assert.equal((await run(911, fileDeps({conv:0}))).via, 'whatsapp');
  assert.deepEqual(calls.at(-1), ['metaFile', '3', 'p.png', 'Happy birthday']);
  calls=[]; photo(912, 5e3);
  assert.equal((await run(912, fileDeps({fileStatus:504}))).resent, false);
  assert.ok(!calls.some(x=>x[0]==='metaFile'));
});
test('a photo that cannot be fetched back stays marked not delivered', async()=>{
  photo(913);
  assert.equal((await run(913, fileDeps({noFile:true}))).resent, false);
  assert.equal(row().status, 'failed');
});
test('refused before its row was written: the guard waits for it', async()=>{
  const d={...deps(), wait:async()=>{ put('user', 'Hi', 60e3, {meta:'{"inbox":"3"}'}); put('assistant', 'hi', 30e3, {cw_id:914}); }};
  assert.equal((await run(914, d)).resent, true);
});
