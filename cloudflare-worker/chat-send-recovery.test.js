// Chats replies survive a dead Chatwoot conversation (404) and a Chatwoot outage: the contact's
// current conversation is found and saved, else the reply goes straight to WhatsApp's Cloud API.
// New signups survive a failed NocoDB create: the real reason is logged, a retry never duplicates.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { waVoiceNote, chatSendWithRecovery, chatSendFileWithRecovery, provisionNewClientRecord, _resetNcHealth } from './worker.js';

const env={NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'nc'};
const c={Id:7, chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok',
  chatwoot_inbox_id:'3', wa_phone_id:'PH1', wa_token:'WAT', waba_id:'WB1'};
const lead={Id:55, ClientId:7, Phone:'+919876543210', InboxId:'3', ConversationID:'100'};
const realFetch=globalThis.fetch;
let calls, cw, meta, nc;
const ok=(d, status=200)=>new Response(JSON.stringify(d), {status});
beforeEach(()=>{
  _resetNcHealth();
  calls=[]; cw={dead:new Set(['100']), down:false, convs:[{id:100, inbox_id:3, last_activity_at:5}, {id:140, inbox_id:9, last_activity_at:9}, {id:130, inbox_id:3, last_activity_at:8}]};
  meta={fail:null}; nc={createFails:[], created:null, findAfterCreate:false};
  globalThis.fetch=async(url, init={})=>{
    url=String(url); const method=init.method||'GET';
    calls.push({url, method, body:init.body});
    if(url.startsWith('https://cw.test')){
      if(cw.down) return ok({error:'bad gateway'}, 502);
      const m=url.match(/conversations\/(\d+)\/messages$/);
      if(m&&method==='POST') return cw.dead.has(m[1])?ok({error:'Resource could not be found'}, 404):ok({id:777});
      if(url.includes('/contacts/search')) return ok({payload:[{id:1, phone_number:'+919876543210'}]});
      if(url.includes('/contacts/1/conversations')) return ok({payload:cw.convs});
      if(/\/inboxes\/3$/.test(url)&&cw.inbox) return ok(cw.inbox);
      return ok({});
    }
    if(url.startsWith('https://graph.facebook.com')){
      if(meta.failFor&&url.includes(`/${meta.failFor}/`)) return ok({error:meta.failErr}, 400);
      if(url.endsWith('/media')) return ok({id:'MEDIA1'});
      return meta.fail?ok({error:meta.fail}, 400):ok({messages:[{id:'wamid.X'}]});
    }
    if(url.startsWith('https://nc.test')){
      if(url.includes('/records/55')) return ok(lead);
      if(url.includes('/meta/')) return ok({columns:[{title:'signup_flow'}]});
      if(method==='POST'&&url.includes('/records')){
        const f=nc.createFails.shift();
        if(f){ if(f.persist) nc.findAfterCreate=true; return ok({msg:f.msg}, f.status); }
        nc.created=JSON.parse(init.body); return ok({Id:9, ...nc.created});
      }
      if(method==='GET'&&url.includes('authentik_email')) return ok({list:nc.findAfterCreate?[{Id:12, authentik_email:'new@x.com'}]:[]});
      return ok({list:[]});
    }
    return ok({});
  };
});
afterEach(()=>{ globalThis.fetch=realFetch; });

test('a live conversation is sent to as before', async()=>{
  cw.dead.clear();
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'hi'});
  assert.equal(r.via, 'chatwoot'); assert.equal(r.conv_id, '100');
});

test('a 404 conversation: the contact\'s current one in the same inbox is used and saved on the lead', async()=>{
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'2 nights'});
  assert.equal(r.via, 'chatwoot'); assert.equal(r.conv_id, '130');
  const patch=calls.find(x=>x.url.startsWith('https://nc.test')&&x.method==='PATCH');
  assert.deepEqual(JSON.parse(patch.body), {Id:55, ConversationID:'130'});
  assert.ok(!calls.some(x=>x.url.startsWith('https://graph.facebook.com')));
});

test('no other conversation: sent straight through WhatsApp Cloud API', async()=>{
  cw.convs=[{id:100, inbox_id:3}];
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'How much'});
  assert.equal(r.via, 'whatsapp');
  const m=calls.find(x=>x.url.startsWith('https://graph.facebook.com'));
  assert.ok(m.url.includes('/PH1/messages'));
  assert.deepEqual(JSON.parse(m.body), {messaging_product:'whatsapp', to:'919876543210', type:'text', text:{body:'How much'}});
});

test('Chatwoot down: sent straight through WhatsApp Cloud API', async()=>{
  cw.down=true;
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'});
  assert.equal(r.via, 'whatsapp');
});

test('WhatsApp\'s own refusal is the error shown', async()=>{
  cw.down=true; meta.fail={message:'Re-engagement message', code:131047};
  await assert.rejects(chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'}), /WhatsApp: Re-engagement message \(#131047\)/);
});

test('a token problem (401) is reported, not worked around', async()=>{
  globalThis.fetch=async()=>ok({error:'You are not authorized'}, 401);
  await assert.rejects(chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'}), /Chatwoot HTTP 401/);
});

test('a 404 conversation: one on another of the account\'s numbers is never used — the reply goes from the customer\'s own number', async()=>{
  cw.convs=[{id:100, inbox_id:3, last_activity_at:5}, {id:140, inbox_id:9, last_activity_at:9}];
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'});
  assert.equal(r.via, 'whatsapp');
  assert.ok(!calls.some(x=>x.url.includes('/conversations/140/')));
  assert.ok(calls.find(x=>x.url.startsWith('https://graph.facebook.com')).url.includes('/PH1/messages'));
});

test('several numbers and no record of which one the customer wrote to: not sent from the main number', async()=>{
  const two={...c, meta_channel_credentials:JSON.stringify([{inbox_id:'3', wa_phone_id:'PH1', wa_token:'A', waba_id:'W'}, {inbox_id:'9', wa_phone_id:'PH9', wa_token:'B', waba_id:'W'}])};
  const blank={...lead, InboxId:''};
  const prev=globalThis.fetch;
  globalThis.fetch=async(url, init)=>String(url).includes('/records/55')?ok(blank):prev(url, init);
  cw.down=true;
  await assert.rejects(chatSendWithRecovery(env, two, 7, {convId:'100', leadId:55, outText:'x'}));
  assert.ok(!calls.some(x=>x.url.startsWith('https://graph.facebook.com')));
});

test('replying from another number the customer wrote to goes through that number\'s conversation', async()=>{
  cw.dead.clear();
  const db={prepare:()=>({bind:()=>({all:async()=>({results:[{inbox:'9', at:'2026-12-05'}, {inbox:'3', at:'2026-12-04'}]}), first:async()=>null, run:async()=>({})})})};
  const r=await chatSendWithRecovery({...env, DB:db}, c, 7, {convId:'100', leadId:55, outText:'from the other number', inboxId:'9'});
  assert.equal(r.conv_id, '140'); assert.equal(r.inbox_id, '9');
  assert.ok(calls.some(x=>x.method==='POST'&&x.url.includes('/conversations/140/messages')));
  assert.ok(!calls.some(x=>x.method==='POST'&&x.url.includes('/conversations/100/messages')));
});

test('a number the customer never wrote to is refused', async()=>{
  await assert.rejects(chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x', inboxId:'9'}), /has not written to that number/);
  assert.ok(!calls.some(x=>x.method==='POST'&&/messages$/.test(x.url)));
});

test('choosing the number the customer wrote to last is the normal reply', async()=>{
  cw.dead.clear();
  const r=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x', inboxId:'3'});
  assert.equal(r.conv_id, '100'); assert.equal(r.inbox_id, '3');
});

test('signup: a refused create (unknown column) is retried with the core fields', async()=>{
  nc.createFails=[{status:400, msg:'Field bot_reply_disabled not found'}];
  const {rec, error}=await provisionNewClientRecord(env, 'new@x.com');
  assert.ok(!error); assert.equal(rec.Id, 9);
  assert.deepEqual(nc.created, {client_name:'New', authentik_email:'new@x.com'});
  assert.equal(rec.signup_flow, 'v2'); assert.equal(rec.bot_reply_disabled, 'Yes');
});

test('signup: a timed-out create that did go through is not made twice', async()=>{
  nc.createFails=[{status:504, msg:'timeout', persist:true}];
  const {rec}=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(rec.Id, 12);
  assert.equal(calls.filter(x=>x.method==='POST'&&x.url.includes('/records')&&!x.url.includes('/meta/')).length, 1);
});

test('signup: a 5xx is tried once more, then fails with the friendly message', async()=>{
  nc.createFails=[{status:502, msg:'a'}, {status:502, msg:'b'}];
  const r=await provisionNewClientRecord(env, 'new@x.com');
  assert.match(r.error, /Could not create your account/);
  nc.createFails=[{status:502, msg:'a'}];
  const r2=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(r2.rec.Id, 9);
});

test('signup and login never call the external n8n onboarding webhook', async()=>{
  const {rec}=await provisionNewClientRecord(env, 'new@x.com');
  assert.equal(rec.Id, 9);
  assert.ok(!calls.some(x=>/leadvyne-onboard|n8n/.test(x.url)));
  const src=await import('node:fs').then(fs=>fs.readFileSync(new URL('./worker.js', import.meta.url), 'utf8'));
  assert.ok(!src.includes('leadvyne-onboard'));
});

const STALE={message:"Unsupported post request. Object with ID 'PH1' does not exist, cannot be loaded due to missing permissions, or does not support this operation.", type:'GraphMethodException', code:100, error_subcode:33, fbtrace_id:'FT9'};

test('a refusal carries the full explanation, not a cut-short line', async()=>{
  cw.down=true; meta.fail=STALE;
  const e=await chatSendWithRecovery(env, c, 7, {convId:'100', leadId:55, outText:'x'}).catch(e=>e);
  assert.match(e.message, /^WhatsApp: Unsupported post request/);
  assert.equal(e.detail.kind, 'connection');
  assert.equal(e.detail.title, 'WhatsApp number disconnected from Leadvyne');
  assert.equal(e.detail.chatwoot_error, 'Chatwoot HTTP 502 — bad gateway');
  assert.match(e.detail.raw, /fbtrace_id FT9/);
});

test('a stale phone number id: the number is read again from its Chatwoot inbox and the reply goes out', async()=>{
  cw.down=false; cw.convs=[{id:100, inbox_id:3}];
  meta.failFor='PH1'; meta.failErr=STALE;
  cw.inbox={id:3, phone_number:'+971500000000', provider_config:{phone_number_id:'PH2', api_key:'WAT', business_account_id:'WB1'}};
  const r=await chatSendWithRecovery(env, {...c}, 7, {convId:'100', leadId:55, outText:'Hi'});
  assert.equal(r.via, 'whatsapp');
  const sends=calls.filter(x=>x.url.startsWith('https://graph.facebook.com')&&x.url.endsWith('/messages'));
  assert.deepEqual(sends.map(x=>x.url.split('/')[4]), ['PH1', 'PH2']);
  assert.equal(r.fallback_reason.title, 'Chatwoot conversation no longer exists');
});

test('a voice note: Chatwoot conversation gone, none other → uploaded and sent straight to WhatsApp', async()=>{
  cw.convs=[{id:100, inbox_id:3}];
  const file=new File([new Uint8Array([1,2,3])], 'voice.ogg', {type:'audio/ogg'});
  const r=await chatSendFileWithRecovery(env, c, 7, {convId:'100', leadId:55, file, voice:true});
  assert.equal(r.ok, true); assert.equal(r.via, 'whatsapp');
  assert.ok(calls.some(x=>x.url==='https://graph.facebook.com/v18.0/PH1/media'));
  const m=calls.find(x=>x.url.endsWith('/PH1/messages'));
  assert.deepEqual(JSON.parse(m.body), {messaging_product:'whatsapp', to:'919876543210', type:'audio', audio:{id:'MEDIA1', voice:true}});
});

test('voice notes are WhatsApp ones only with the switch on, and only for Ogg', ()=>{
  const on={bot_config:JSON.stringify({vx_wa_voice_note:true})};
  assert.equal(waVoiceNote(on, 'audio/ogg'), true);
  assert.equal(waVoiceNote(on, 'audio/mpeg'), false);
  assert.equal(waVoiceNote({}, 'audio/ogg'), false);
});

test('a file to a live conversation goes through Chatwoot as before', async()=>{
  cw.dead.clear();
  const file=new File([new Uint8Array([1])], 'q.pdf', {type:'application/pdf'});
  const r=await chatSendFileWithRecovery(env, c, 7, {convId:'100', leadId:55, file, caption:'Quote'});
  assert.equal(r.ok, true); assert.equal(r.via, 'chatwoot');
  assert.ok(!calls.some(x=>x.url.startsWith('https://graph.facebook.com')));
});

test('a file refused everywhere: Chatwoot\'s and WhatsApp\'s reasons both come back (no bare "HTTP 404")', async()=>{
  cw.convs=[{id:100, inbox_id:3}]; meta.fail=STALE;
  const file=new File([new Uint8Array([1])], 'voice.ogg', {type:'audio/ogg'});
  const r=await chatSendFileWithRecovery(env, c, 7, {convId:'100', leadId:55, file, voice:true});
  assert.equal(r.ok, false);
  assert.notEqual(r.error.message, 'HTTP 404');
  assert.equal(r.error.detail.title, 'WhatsApp number disconnected from Leadvyne');
  assert.match(r.error.detail.chatwoot_error, /Chatwoot HTTP 404/);
});

// WhatsApp's 24-hour window is per business number: the customer wrote last to the account's other
// number (inbox 9) while the lead still records inbox 3. A reply that names no number must go out
// from inbox 9 — through that number's conversation with them — not from 3, which WhatsApp refuses.
function dbLastWroteTo(inbox, convInbox='3'){
  const st=sql=>({ bind(){ return this; },
    async first(){ if(/FROM lead_messages/.test(sql)) return {inbox}; if(/FROM conversations/.test(sql)) return {inbox_id:convInbox}; return null; },
    async all(){ return {results:/FROM lead_messages/.test(sql)?[{inbox, at:'2026-12-09T11:12:00Z'}]:[]}; },
    async run(){ return {meta:{}}; } });
  return {prepare:st};
}
test('no number picked: a text reply goes from the number the customer last wrote to', async()=>{
  cw.dead.clear();
  const r=await chatSendWithRecovery({...env, DB:dbLastWroteTo('9')}, c, 7, {convId:'100', leadId:55, outText:'hi'});
  assert.equal(r.conv_id, '140'); assert.equal(r.inbox_id, '9');
  assert.ok(calls.some(x=>x.method==='POST'&&x.url.endsWith('/conversations/140/messages')));
  assert.ok(!calls.some(x=>x.method==='POST'&&x.url.endsWith('/conversations/100/messages')));
});
test('no number picked: a voice note goes from the number the customer last wrote to', async()=>{
  cw.dead.clear();
  const file=new File([new Uint8Array([1,2,3])], 'voice.ogg', {type:'audio/ogg'});
  const r=await chatSendFileWithRecovery({...env, DB:dbLastWroteTo('9')}, c, 7, {convId:'100', leadId:55, file, voice:true});
  assert.equal(r.ok, true);
  assert.ok(calls.some(x=>x.method==='POST'&&x.url.endsWith('/conversations/140/messages')));
  assert.ok(!calls.some(x=>x.method==='POST'&&x.url.endsWith('/conversations/100/messages')));
});
test('the customer last wrote to the lead\'s own number: its conversation is used as before', async()=>{
  cw.dead.clear();
  const r=await chatSendWithRecovery({...env, DB:dbLastWroteTo('3')}, c, 7, {convId:'100', leadId:55, outText:'hi'});
  assert.equal(r.conv_id, '100');
  assert.ok(!calls.some(x=>x.url.startsWith('https://nc.test')), 'no lead lookup needed');
});

// ── An out-of-date conversation is spotted BEFORE sending (chatOpenRoute) ──
// The customer wrote `ago` ms ago on inbox 3; Chatwoot says whether conversation 100 can be replied to.
function openRouteSetup({ago=60e3, canReply=false, convs}={}){
  cw.dead.clear();
  if(convs) cw.convs=convs;
  const prev=globalThis.fetch;
  globalThis.fetch=async(url, init={})=>/\/conversations\/100$/.test(String(url))?(calls.push({url:String(url), method:'GET'}), ok({id:100, can_reply:canReply})):prev(url, init);
  const ts=new Date(Date.now()-ago).toISOString();
  const st=sql=>({bind:()=>st(sql), run:async()=>({meta:{changes:1}}), all:async()=>({results:[]}),
    first:async()=>/role='user'/.test(sql)?{ts, inbox:'3'}:/SELECT inbox_id FROM conversations/.test(sql)?{inbox_id:'3'}:null});
  return {...env, DB:{prepare:st, batch:async()=>[]}};
}
const posts=()=>calls.filter(x=>x.method==='POST'&&/\/messages$/.test(x.url)).map(x=>x.url.replace(/^.*(conversations\/\d+|PH1)\/messages$/, '$1'));
const img=()=>new File(['x'], 'p.png', {type:'image/png'});

test('window open but Chatwoot counts the conversation as closed: a photo goes to the current one, never the dead one', async()=>{
  const e=openRouteSetup();
  const r=await chatSendFileWithRecovery(e, c, 7, {convId:'100', leadId:55, file:img()});
  assert.equal(r.ok, true);
  assert.deepEqual(posts(), ['conversations/130']);
  assert.ok(calls.some(x=>x.method==='PATCH'&&/"ConversationID":"130"/.test(x.body)), 'the chat now points there');
});
test('no usable conversation: photo and text go straight to WhatsApp', async()=>{
  const e=openRouteSetup({convs:[{id:100, inbox_id:3}, {id:130, inbox_id:3, can_reply:false}]});
  assert.equal((await chatSendFileWithRecovery(e, c, 7, {convId:'100', leadId:55, file:img()})).via, 'whatsapp');
  assert.equal((await chatSendWithRecovery(e, c, 7, {convId:'100', leadId:55, outText:'hi'})).via, 'whatsapp');
  assert.deepEqual([...new Set(posts())], ['PH1']);
});
test('a healthy conversation, or a window that really closed, is sent as before', async()=>{
  await chatSendWithRecovery(openRouteSetup({canReply:true}), c, 7, {convId:'100', leadId:55, outText:'hi'});
  assert.deepEqual(posts(), ['conversations/100']);
  calls.length=0;
  await chatSendWithRecovery(openRouteSetup({ago:3*864e5}), c, 7, {convId:'100', leadId:55, outText:'hi'});
  assert.deepEqual(posts(), ['conversations/100']);
});
