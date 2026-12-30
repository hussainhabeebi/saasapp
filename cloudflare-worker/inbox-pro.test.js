// Inbox Pro (inbox-pro.js) — direct WhatsApp (Meta webhook → engine body, Chatwoot-API emulation →
// Cloud API, delivery ticks, connect / revert), and the pro inbox features (auto-assign, business
// hours, rules, CSAT, push, reports). D1 is node:sqlite behind the same tiny shim other tests use.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  IP_CONV_BASE, IP_MSG_BASE, ipConfig, ipSanitizeConfig, ipInterceptTarget, ipChatwootToGraph, ipMetaToChatwootBody, ipMetaMessageText,
  ipInHours, ipRuleMatches, ipPickAgent, ipCsatScore, ipNextStatus, ipReportCompute, ipVapidJwt, b64url, ipSanitizeRule,
  ipInstallFetch, ipBind, ipEnsure, ipState, ipStateForget, ipConvFor, ipProcessWebhook, ipHandleRoute, ipAfterMessage, ipBeforeEngine, ipAfterAct,
  ipIsDirectConvId, ipReadiness, ipCron, ipPrimaryChanging, ipDirectConvFor, ipAppSecrets, ipCredsForget, ipNoteChatwootDelivery, ipChannels, IP_OVERRIDE_RETRY, ipDrainMirror, ipReplayDelivery, IP_MIRROR_DELAY_MS, ipDirectRecent,
  ipNoteSendHealth, ipSendAlert, ipSendFailSweep, ipCredsStale, IP_SENDFAIL_RECHECK_MS,
} from './inbox-pro.js';
import { engineParseChatwootPayload, chatSendWithRecovery, chatSendFileWithRecovery, chatDirectConvId } from './worker.js';

function d1(db){
  const prep=sql=>{
    let args=[];
    const st={
      bind(...a){ args=a.map(v=>v===undefined?null:(typeof v==='boolean'?(v?1:0):v)); return st; },
      async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
      async all(){ return {results:db.prepare(sql).all(...args)}; },
      async first(){ return db.prepare(sql).get(...args)||null; },
    };
    return st;
  };
  return {prepare:prep, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}

const CID=7, OWNER='boss@acme.com', SHAFNA='shafna@acme.com', RAHUL='rahul@acme.com';
const CLIENT={Id:CID, authentik_email:OWNER, team_emails:`${SHAFNA},${RAHUL}`, engine_webhook_secret:'sec',
  chatwoot_base:'https://cw.example.com', chatwoot_account_id:'3', chatwoot_inbox_id:'11', chatwoot_token:'cwtok'};
const CREDS={wa_phone_id:'PHONE1', wa_token:'TOKEN', waba_id:'WABA1', display_phone:'+91 98470 00000'};

// Network: every call is recorded; Graph answers from `graph`, anything else from `other`.
let calls=[], graph, other;
const netFetch=async (input, init={})=>{
  const url=typeof input==='string'?input:input.url;
  calls.push({url, init});
  if(url.startsWith('https://graph.facebook.com/')) return graph(url, init);
  return other(url, init);
};
globalThis.fetch=netFetch;
ipInstallFetch();

let db, env, deps, delivered, echoes, acts, texts, quicks, statuses, notes;
function makeDeps(client=CLIENT){
  delivered=[]; echoes=[]; acts=[]; texts=[]; quicks=[]; statuses=[]; notes=[];
  return {
    json:(o, s=200)=>new Response(JSON.stringify(o), {status:s, headers:{'Content-Type':'application/json'}}),
    requireSession:async req=>{ const t=(req.headers.get('Authorization')||'').slice(7); return t?{cid:CID, email:t}:null; },
    getClientById:async (env, id)=>Number(id)===CID?{...client}:null,
    access:(c, email)=>({me:email, staff:email!==OWNER&&email!==SHAFNA}),
    agents:()=>[{email:OWNER, name:'Boss'}, {email:SHAFNA, name:'Shafna'}, {email:RAHUL, name:'Rahul'}],
    creds:async ()=>CREDS,
    clientForPhoneNumberId:async (env, pid)=>pid==='PHONE1'?{...client}:null,
    verifySig:async ()=>true,
    deliverInbound:async (env, c, body)=>{ delivered.push(body); },
    deliverEcho:async (env, c, body)=>{ echoes.push(body); },
    status:async (env, cid, info)=>{ statuses.push(info); },
    act:async (env, c, ids, op, args, actorName)=>{
      acts.push({ids, op, args, actorName});
      if(op==='assign') for(const id of ids) await env.DB.prepare('UPDATE conversations SET assignee_email=? WHERE lead_id=?').bind(args.email, id).run();
      if(op==='label_add') for(const id of ids) await env.DB.prepare('UPDATE conversations SET labels=? WHERE lead_id=?').bind(args.labels.join(', '), id).run();
    },
    broadcast:async ()=>{},
    sendText:async (c, convId, text)=>{ texts.push({convId, text}); return {ok:true}; },
    sendQuick:async (env, c, convId, text, items)=>{ quicks.push({convId, text, items}); return null; },
    addNote:async (env, c, convId, text)=>{ notes.push({convId, text}); },
  };
}
async function fresh(client=CLIENT){
  const raw=new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER, channel TEXT DEFAULT 'whatsapp', name TEXT DEFAULT '', phone TEXT DEFAULT '',
    conv_id TEXT DEFAULT '', status TEXT DEFAULT 'open', handover TEXT DEFAULT 'No', assignee_email TEXT DEFAULT '', priority INTEGER DEFAULT 0, labels TEXT DEFAULT '',
    last_customer_at TEXT, waiting_since TEXT, updated_at TEXT, last_message_at TEXT);
    CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT, sender_type TEXT DEFAULT '', sender_email TEXT DEFAULT '');`);
  db=raw; env={DB:d1(raw), META_APP_SECRET:'x', SESSION_SIGNING_KEY:'k'};
  deps=makeDeps(client);
  ipBind(env, deps);
  ipStateForget(CID);
  ipCredsForget(CID);
  assert.equal(await ipEnsure(env), true);
  calls=[];
  graph=async (url, init)=>{
    if(url.includes('/messages')) return Response.json({messages:[{id:'wamid.OUT'+calls.length}]});
    if(url.includes('fields=display_phone_number')) return Response.json({display_phone_number:'+91 98470 00000', webhook_configuration:{application:'https://cw.example.com/webhooks/whatsapp/+919847000000'}});
    return Response.json({success:true});
  };
  other=async ()=>new Response('{}', {status:200});
}
async function enable(config={}){
  db.prepare(`INSERT INTO ip_settings (client_id, enabled, config, direct_status, wa_phone_id, hook_key, verify_token) VALUES (?,?,?,?,?,?,?)`)
    .run(CID, 1, JSON.stringify(config), 'on', 'PHONE1', 'HOOK', 'VT');
  ipStateForget(CID);
}
const metaBody=(messages, statuses)=>({object:'whatsapp_business_account', entry:[{id:'WABA1', changes:[{field:'messages', value:{
  messaging_product:'whatsapp', metadata:{phone_number_id:'PHONE1', display_phone_number:'919847000000'},
  contacts:[{wa_id:'919999988888', profile:{name:'Asha'}}], ...(messages?{messages}:{}), ...(statuses?{statuses}:{})}}]}]});
const req=(path, {method='GET', body, who=OWNER}={})=>new Request('https://api.example.com'+path, {method, headers:{Authorization:'Bearer '+who, 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})});

describe('config', ()=>{
  test('defaults fill every section and sanitising drops bad values', ()=>{
    const c=ipConfig('{"hours":{"on":true,"days":{"sun":"10:00-12:00"}}}');
    assert.equal(c.hours.on, true);
    assert.equal(c.hours.days.sun, '10:00-12:00');
    assert.equal(c.hours.days.mon, '09:00-18:00');
    assert.equal(c.auto_assign.on, false);
    const s=ipSanitizeConfig({auto_assign:{on:true, when:'nope', max_open:-4}, hours:{tz:'Not/AZone', days:{mon:'9-5, 10:00-12:00'}}, notify:{inbound:'loud'}});
    assert.equal(s.auto_assign.when, 'handover');
    assert.equal(s.auto_assign.max_open, 0);
    assert.equal(s.hours.tz, 'Asia/Kolkata');
    assert.equal(s.hours.days.mon, '10:00-12:00');
    assert.equal(s.notify.inbound, 'assigned');
  });
});

describe('interceptor', ()=>{
  test('only Leadvyne-direct conversation ids and media links are taken over', ()=>{
    const id=IP_CONV_BASE+5;
    assert.deepEqual(ipInterceptTarget(`https://cw.x/api/v1/accounts/3/conversations/${id}/messages?before=9`)?.sub, '/messages');
    assert.equal(ipInterceptTarget(`https://cw.x/api/v1/accounts/3/conversations/${id}`)?.convId, id);
    assert.equal(ipInterceptTarget('https://cw.x/api/v1/accounts/3/conversations/1234/messages'), null);
    assert.equal(ipInterceptTarget('https://cw.x/api/v1/accounts/3/conversations'), null);
    assert.equal(ipInterceptTarget('https://api.x/inbox-pro/media/7.123.abc')?.kind, 'media');
    assert.equal(ipIsDirectConvId(12345), false);
  });
  test('a normal Chatwoot call still reaches the network', async ()=>{
    await fresh();
    await fetch('https://cw.example.com/api/v1/accounts/3/conversations/42/messages', {method:'POST', body:'{}'});
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://cw.example.com/api/v1/accounts/3/conversations/42/messages');
  });
});

describe('Chatwoot message → Cloud API', ()=>{
  test('text, quoted reply, buttons, list and template', ()=>{
    assert.deepEqual(ipChatwootToGraph({content:'Hi'}), {type:'text', text:{body:'Hi', preview_url:false}});
    assert.equal(ipChatwootToGraph({content:'Hi'}, {replyToWamid:'wamid.A'}).context.message_id, 'wamid.A');
    const b=ipChatwootToGraph({content:'Pick', content_type:'input_select', content_attributes:{items:[{title:'Yes', value:'yes'}, {title:'No', value:'no'}]}});
    assert.equal(b.interactive.type, 'button');
    assert.deepEqual(b.interactive.action.buttons.map(x=>x.reply.id), ['yes', 'no']);
    const l=ipChatwootToGraph({content:'Pick', content_type:'input_select', content_attributes:{items:[1,2,3,4].map(n=>({title:'Option number '+n+' is long', value:'v'+n}))}});
    assert.equal(l.interactive.type, 'list');
    assert.equal(l.interactive.action.sections[0].rows.length, 4);
    assert.ok(l.interactive.action.sections[0].rows[0].title.length<=24);
    const t=ipChatwootToGraph({content:'x', template_params:{name:'welcome', language:'en_US', processed_params:{1:'Asha', 2:'Goa'}}});
    assert.equal(t.template.name, 'welcome');
    assert.deepEqual(t.template.components[0].parameters.map(p=>p.text), ['Asha', 'Goa']);
    assert.equal(ipChatwootToGraph({content:'  '}), null);
  });
});

describe('Meta message → engine body', ()=>{
  test('the engine parses it exactly like a Chatwoot delivery', async ()=>{
    const conv={conv_id:IP_CONV_BASE+1, name:'Asha', phone:'919999988888'};
    const body=ipMetaToChatwootBody({c:CLIENT, conv, msg:{from:'919999988888', id:'wamid.IN', type:'text', text:{body:'Hello'}, timestamp:'1700000000',
      referral:{source_id:'1234567', source_type:'ad', ctwa_clid:'clid'}}, msgId:IP_MSG_BASE+1, contactName:'Asha'});
    const p=engineParseChatwootPayload(body);
    assert.equal(p.phone, '919999988888');
    assert.equal(p.text, 'Hello');
    assert.equal(p.convId, IP_CONV_BASE+1);
    assert.equal(p.channel, 'whatsapp');
    assert.equal(body.content_attributes.referral.ctwa_clid, 'clid');
    const img=ipMetaToChatwootBody({c:CLIENT, conv, msg:{from:'919999988888', id:'w2', type:'image', image:{id:'M1', caption:'look'}}, msgId:IP_MSG_BASE+2, mediaUrl:'https://api/inbox-pro/media/x'});
    const pi=engineParseChatwootPayload(img);
    assert.equal(pi.mediaType, 'image');
    assert.equal(pi.mediaUrl, 'https://api/inbox-pro/media/x');
    assert.equal(ipMetaMessageText({type:'interactive', interactive:{button_reply:{title:'😀 Great', id:'x'}}}), '😀 Great');
    assert.match(ipMetaMessageText({type:'location', location:{latitude:1, longitude:2, name:'Office'}}), /maps\.google\.com\/\?q=1,2/);
  });
});

describe('direct WhatsApp end to end', ()=>{
  beforeEach(()=>fresh());
  test('inbound message reaches the engine once, with a Leadvyne conversation id', async ()=>{
    await enable();
    const body=metaBody([{from:'919999988888', id:'wamid.IN1', type:'text', text:{body:'Price?'}, timestamp:'1700000000'}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null); // Meta redelivery
    assert.equal(delivered.length, 1);
    assert.ok(ipIsDirectConvId(delivered[0].conversation.id));
    assert.equal(delivered[0].content, 'Price?');
    assert.equal(delivered[0].source_id, 'wamid.IN1');
    assert.equal(delivered[0].sender.name, 'Asha');
  });
  test('a number not in direct mode is forwarded to Chatwoot untouched', async ()=>{
    db.prepare(`INSERT INTO ip_settings (client_id, enabled, config, direct_status, wa_phone_id) VALUES (?,?,?,?,?)`).run(CID, 1, '{}', 'off', 'PHONE1');
    ipStateForget(CID);
    const body=metaBody([{from:'919999988888', id:'wamid.IN2', type:'text', text:{body:'Hi'}}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), 'sha256=abc', 'https://api.example.com', null);
    assert.equal(delivered.length, 0);
    const fw=calls.find(c=>c.url==='https://cw.example.com/webhooks/whatsapp/+919847000000');
    assert.ok(fw);
    assert.equal(fw.init.body, JSON.stringify(body));
    assert.equal(fw.init.headers['X-Hub-Signature-256'], 'sha256=abc');
  });
  test('replies go to the Cloud API, ticks move forward only, history reads back in Chatwoot shape', async ()=>{
    await enable();
    const conv=await ipConvFor(env, CID, '919999988888', 'Asha');
    const base=`https://cw.example.com/api/v1/accounts/3/conversations/${conv.conv_id}`;
    const fd=new FormData(); fd.append('content', 'Our price is ₹999'); fd.append('message_type', 'outgoing'); fd.append('private', 'false');
    const r=await fetch(`${base}/messages`, {method:'POST', headers:{api_access_token:'cwtok'}, body:fd});
    assert.equal(r.status, 200);
    const sent=await r.json();
    assert.ok(sent.id>=IP_MSG_BASE);
    const g=calls.find(c=>c.url==='https://graph.facebook.com/v24.0/PHONE1/messages');
    const payload=JSON.parse(g.init.body);
    assert.equal(payload.to, '919999988888');
    assert.equal(payload.text.body, 'Our price is ₹999');
    assert.equal(calls.filter(c=>c.url.startsWith('https://cw.example.com')).length, 0, 'Chatwoot is never called');
    // delivery ticks
    const wamid=sent.source_id;
    for(const s of ['delivered', 'sent', 'read', 'failed']){
      const b=metaBody(null, [{id:wamid, status:s}]);
      await ipProcessWebhook(env, deps, b, JSON.stringify(b), '', 'https://api.example.com', null);
    }
    assert.deepEqual(statuses.map(s=>s.status), ['delivered', 'read']);
    assert.equal(db.prepare('SELECT status FROM ip_msgs WHERE wamid=?').get(wamid).status, 'read');
    // history
    const h=await (await fetch(`${base}/messages`)).json();
    assert.equal(h.payload.length, 1);
    assert.equal(h.payload[0].message_type, 1);
    assert.equal(h.payload[0].status, 'read');
    // the engine hears about it like a Chatwoot echo
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ip_echo_queue').get().n, 1);
  });
  test('quick-reply buttons and the 24-hour window error', async ()=>{
    await enable();
    const conv=await ipConvFor(env, CID, '919999988888');
    const base=`https://cw.example.com/api/v1/accounts/3/conversations/${conv.conv_id}/messages`;
    const fd=new FormData(); fd.append('content', 'Choose'); fd.append('content_type', 'input_select');
    fd.append('content_attributes', JSON.stringify({items:[{title:'A', value:'a'}, {title:'B', value:'b'}]}));
    await fetch(base, {method:'POST', body:fd});
    assert.equal(JSON.parse(calls.at(-1).init.body).interactive.type, 'button');
    graph=async ()=>Response.json({error:{code:131047, message:'Re-engagement message'}}, {status:400});
    const r=await fetch(base, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({content:'late', message_type:'outgoing'})});
    assert.equal(r.status, 422);
    assert.match((await r.json()).error, /24-hour/);
  });
  test('private notes become Chats notes and never reach WhatsApp', async ()=>{
    await enable();
    const conv=await ipConvFor(env, CID, '919999988888');
    await fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${conv.conv_id}/messages`, {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({content:'Handover: wants refund', message_type:'outgoing', private:true})});
    assert.deepEqual(notes, [{convId:conv.conv_id, text:'Handover: wants refund'}]);
    assert.equal(calls.filter(c=>c.url.includes('graph.facebook.com')).length, 0);
  });
});

describe('direct messages reach the Chats thread', ()=>{
  beforeEach(()=>fresh());
  test('each direct message is handed to the thread after the bot turn, and the reply time is logged', async ()=>{
    await enable();
    const mirrored=[], logs=[];
    deps.mirrorMessage=async (env, c, m, {dry=false}={})=>{ if(dry) return {lead_id:5, seen:mirrored.some(x=>x.msg_id===m.msg_id), added:false}; mirrored.push(m); return {lead_id:5, seen:false, added:true}; };
    deps.logRoute=async (env, cid, phone, convId, reason, detail)=>{ logs.push({reason, detail}); };
    deps.earlyInbound=async ()=>true;
    deps.burstWaitMs=async ()=>20000;
    const t=Math.floor(Date.now()/1000);
    const body=metaBody([{from:'919999988888', id:'wamid.M1', type:'text', text:{body:'Option 1'}, timestamp:String(t)}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    const convId=delivered[0].conversation.id;
    await fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${convId}/messages`, {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({content:'Flight details', content_type:'input_select', content_attributes:{items:[{title:'Proceed to Book', value:'proceed'}, {title:'New Search', value:'new'}]}, message_type:'outgoing'})});
    assert.equal(await ipDrainMirror(env, deps), 0); // not before the bot's turn has had time to write it
    assert.equal(await ipDrainMirror(env, deps, {now:Date.now()+IP_MIRROR_DELAY_MS+1000}), 2);
    assert.deepEqual(mirrored.map(m=>[m.dir, m.content, m.phone]), [['in', 'Option 1', '919999988888'], ['out', 'Flight details', '919999988888']]);
    assert.deepEqual(mirrored[1].options, ['Proceed to Book', 'New Search']);
    const rt=logs.find(l=>l.reason==='inbox-pro-reply-time');
    assert.match(rt.detail, /First reply \d+ s after .*up to 20 s waiting/);
    assert.equal(await ipDrainMirror(env, deps, {now:Date.now()+IP_MIRROR_DELAY_MS+1000}), 0); // once only
    assert.match(rt.detail, /WhatsApp → Leadvyne \d+ s · Leadvyne → bot \d+ s · bot \d+ s/);
    // Settings → Recent direct messages: both shown as in Chats, the customer's with its timing.
    const recent=await ipDirectRecent(env, deps, CLIENT);
    assert.deepEqual(recent.messages.map(m=>[m.dir, m.in_chats, m.lead_id]), [['out', true, 5], ['in', true, 5]]);
    assert.match(recent.messages[1].timing, /^In Chats \d+ s after the customer's message · First reply/);
    assert.equal(recent.burst_wait_s, 20);
  });
  test('a customer photo is copied to storage on arrival, so it still opens after Meta drops it', async ()=>{
    await enable();
    const stored=new Map();
    env.INBOX_PRO_MEDIA={get:async k=>stored.has(k)?{body:stored.get(k), httpMetadata:{contentType:'image/jpeg'}}:null, put:async (k, v)=>{ stored.set(k, v); }};
    graph=async url=>{
      if(url.endsWith('/MEDIA1')) return Response.json({url:'https://lookaside.example.com/file', mime_type:'image/jpeg'});
      return Response.json({success:true});
    };
    other=async url=>url==='https://lookaside.example.com/file'?new Response('JPEGDATA'):new Response('{}');
    const body=metaBody([{from:'919999988888', id:'wamid.P1', type:'image', image:{id:'MEDIA1', mime_type:'image/jpeg'}, timestamp:String(Math.floor(Date.now()/1000))}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    assert.ok(stored.has(`inbox-pro/${CID}/MEDIA1`));
    delete env.INBOX_PRO_MEDIA;
  });
  test('a message that could not be put in the thread is tried again, not dropped', async ()=>{
    await enable();
    let ok=false, n=0;
    deps.mirrorMessage=async ()=>{ n++; return ok?{lead_id:5, seen:false, added:true}:{lead_id:null, seen:false, added:false, error:'No lead with this phone number yet'}; };
    const body=metaBody([{from:'919999988888', id:'wamid.R1', type:'text', text:{body:'Hi'}, timestamp:String(Math.floor(Date.now()/1000))}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    const at=Date.now()+IP_MIRROR_DELAY_MS+1000;
    assert.equal(await ipDrainMirror(env, deps, {now:at}), 0);
    ok=true;
    assert.equal(await ipDrainMirror(env, deps, {now:at+IP_MIRROR_DELAY_MS+1000}), 1);
    assert.equal(await ipDrainMirror(env, deps, {now:at+10*IP_MIRROR_DELAY_MS}), 0);
    assert.equal(n, 2);
  });
  test('a type WhatsApp does not share is shown to the team but not sent to the bot', async ()=>{
    await enable();
    const mirrored=[];
    deps.mirrorMessage=async (env, c, m)=>{ mirrored.push(m.content); return {lead_id:5, seen:false, added:true}; };
    const body=metaBody([{from:'919999988888', id:'wamid.U1', type:'unsupported', errors:[{code:131051}], timestamp:String(Math.floor(Date.now()/1000))}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    assert.equal(delivered.length, 0);
    await ipDrainMirror(env, deps, {now:Date.now()+IP_MIRROR_DELAY_MS+1000});
    assert.match(mirrored[0], /Open WhatsApp on the phone/);
  });
  test('a delivery that fails half-way is held and gets through on the replay', async ()=>{
    await enable();
    const body=metaBody([{from:'919999988888', id:'wamid.H1', type:'text', text:{body:'Hi'}, timestamp:String(Math.floor(Date.now()/1000))}]);
    const post=()=>ipHandleRoute(new Request('https://api.example.com/inbox-pro/wa/webhook/HOOK', {method:'POST', body:JSON.stringify(body)}), env, deps, new URL('https://api.example.com/inbox-pro/wa/webhook/HOOK'), null);
    const prepare=env.DB.prepare; // storing the message fails once
    env.DB.prepare=sql=>{ if(sql.includes('INTO ip_msgs')) throw new Error('D1 busy'); return prepare(sql); };
    assert.equal((await post()).status, 200);
    assert.equal(delivered.length, 0);
    env.DB.prepare=prepare;
    const held=db.prepare('SELECT * FROM wa_message_guard').get();
    assert.match(held.reason, /D1 busy/);
    assert.deepEqual(await ipReplayDelivery(env, deps, JSON.parse(held.payload), null), {ok:true});
    assert.equal(delivered[0].content, 'Hi');
    await ipReplayDelivery(env, deps, JSON.parse(held.payload), null);
    assert.equal(delivered.length, 1, 'the bot is asked once');
  });
  test('"Add missing to Chats" adds messages the queue never covered', async ()=>{
    await enable();
    const mirrored=[];
    deps.mirrorMessage=async (env, c, m, {dry=false}={})=>{ if(dry) return {lead_id:9, seen:mirrored.some(x=>x.msg_id===m.msg_id), added:false}; mirrored.push(m); return {lead_id:9, seen:false, added:true}; };
    const old=Math.floor(Date.now()/1000)-600;
    const body=metaBody([{from:'919999988888', id:'wamid.OLD', type:'text', text:{body:'Earlier message'}, timestamp:String(old)}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    db.prepare('DELETE FROM ip_mirror_queue').run();
    let r=await ipDirectRecent(env, deps, CLIENT);
    assert.equal(r.messages[0].in_chats, false);
    r=await ipDirectRecent(env, deps, CLIENT, {sync:true});
    assert.equal(r.added, 1);
    assert.equal(r.messages[0].in_chats, true);
  });
  test('a chat\'s "Load the photo/file" restores only that customer\'s messages', async ()=>{
    await enable();
    const mirrored=[];
    deps.mirrorMessage=async (env, c, m, {dry=false}={})=>{ if(dry) return {lead_id:9, seen:mirrored.some(x=>x.msg_id===m.msg_id), added:false}; mirrored.push(m); return {lead_id:9, seen:false, added:true}; };
    const old=Math.floor(Date.now()/1000)-600;
    for(const [from,id] of [['919999988888','wamid.A'],['919111122222','wamid.B']]){
      const body=metaBody([{from, id, type:'text', text:{body:'hi '+id}, timestamp:String(old)}]);
      await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    }
    db.prepare('DELETE FROM ip_mirror_queue').run();
    const path='/inbox-pro/direct/restore-lead';
    let d=await (await ipHandleRoute(req(path, {method:'POST', body:{phone:'+91 99999 88888'}}), env, deps, new URL('https://api.example.com'+path))).json();
    assert.equal(d.phone_found, true);
    assert.equal(d.stats.added, 1);
    assert.deepEqual(mirrored.map(m=>m.content), ['hi wamid.A']);
    assert.equal(d.messages, undefined);
    d=await (await ipHandleRoute(req(path, {method:'POST', body:{phone:'971500000000'}}), env, deps, new URL('https://api.example.com'+path))).json();
    assert.equal(d.phone_found, false);
  });
});

describe('settings: switching on and reverting', ()=>{
  beforeEach(()=>fresh());
  test('turning Inbox Pro on points the number at Leadvyne; off restores the previous webhook', async ()=>{
    let r=await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'));
    let d=await r.json();
    assert.equal(d.direct.status, 'on');
    const set=calls.find(c=>c.url==='https://graph.facebook.com/v24.0/PHONE1'&&c.init.method==='POST');
    const hook=JSON.parse(set.init.body).webhook_configuration;
    assert.match(hook.override_callback_uri, /^https:\/\/api\.example\.com\/inbox-pro\/wa\/webhook\/[\w-]+$/);
    // Meta's verification call succeeds with the stored token
    const key=hook.override_callback_uri.split('/').pop();
    const v=await ipHandleRoute(new Request(`https://api.example.com/inbox-pro/wa/webhook/${key}?hub.mode=subscribe&hub.verify_token=${hook.verify_token}&hub.challenge=42`), env, deps, new URL(`https://api.example.com/inbox-pro/wa/webhook/${key}?hub.mode=subscribe&hub.verify_token=${hook.verify_token}&hub.challenge=42`));
    assert.equal(await v.text(), '42');
    calls=[];
    r=await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:false}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'));
    d=await r.json();
    assert.equal(d.enabled, false);
    assert.equal(d.direct.status, 'off');
    const back=calls.find(c=>c.url==='https://graph.facebook.com/v24.0/PHONE1'&&c.init.method==='POST');
    assert.equal(JSON.parse(back.init.body).webhook_configuration.override_callback_uri, '');
    const log=db.prepare('SELECT action FROM ip_audit ORDER BY id').all().map(x=>x.action);
    assert.ok(log.includes('inbox_pro.on')&&log.includes('direct.on')&&log.includes('direct.off'));
  });
  test('Meta refusing the change leaves manual instructions, staff cannot change settings', async ()=>{
    graph=async (url, init)=>init?.method==='POST'&&url.endsWith('/PHONE1')?Response.json({error:{message:'(#200) Permissions error'}}, {status:403}):Response.json({});
    const r=await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'));
    const d=await r.json();
    assert.equal(d.direct.status, 'manual');
    assert.match(d.direct.error, /Permissions/);
    const s=await (await ipHandleRoute(req('/inbox-pro/settings'), env, deps, new URL('https://api.example.com/inbox-pro/settings'))).json();
    assert.ok(s.direct.hook_url&&s.direct.verify_token);
    const staff=await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:false}, who:RAHUL}), env, deps, new URL('https://api.example.com/inbox-pro/settings'));
    assert.equal(staff.status, 403);
  });
  test('a timed-out Meta URL check (#2200) is retried until Meta accepts', async ()=>{
    IP_OVERRIDE_RETRY.waitMs=1;
    let n=0;
    graph=async (url, init)=>{
      if(init?.method==='POST'&&url.endsWith('/PHONE1')){ n++; return n<2?Response.json({error:{code:2200, message:'(#2200) Callback verification failed with the following errors: curl_errno = 28'}}, {status:400}):Response.json({success:true}); }
      return Response.json({});
    };
    const d=await (await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'))).json();
    assert.ok(n>=2);
    assert.equal(d.direct.status, 'on');
    IP_OVERRIDE_RETRY.waitMs=2000;
  });
  test('#100 "app must be subscribed": the app is subscribed to the business account, then the link is set', async ()=>{
    IP_OVERRIDE_RETRY.waitMs=1;
    let subscribed=false, subs=0;
    const NOT_SUB={error:{code:100, message:'(#100) Before override the current callback uri, your app must be subscribed to receive messages for WhatsApp Business Account'}};
    graph=async (url, init)=>{
      if(init?.method==='POST'&&url.endsWith('/WABA1/subscribed_apps')){ subs++; subscribed=true; return Response.json({success:true}); }
      if(init?.method==='POST'&&url.endsWith('/PHONE1')) return subscribed?Response.json({success:true}):Response.json(NOT_SUB, {status:400});
      return Response.json({});
    };
    const d=await (await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'))).json();
    assert.equal(d.direct.status, 'on');
    assert.ok(subs>=1);
    IP_OVERRIDE_RETRY.waitMs=2000;
  });
  test('#100 and Meta refuses the subscription too: the error says why, in plain words', async ()=>{
    IP_OVERRIDE_RETRY.waitMs=1;
    const NOT_SUB={error:{code:100, message:'(#100) Before override the current callback uri, your app must be subscribed to receive messages for WhatsApp Business Account'}};
    graph=async (url, init)=>{
      if(init?.method==='POST'&&url.endsWith('/WABA1/subscribed_apps')) return Response.json({error:{code:200, message:'(#200) Permissions error'}}, {status:403});
      if(init?.method==='POST'&&url.endsWith('/PHONE1')) return Response.json(NOT_SUB, {status:400});
      return Response.json({});
    };
    const d=await (await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'))).json();
    assert.equal(d.direct.status, 'manual');
    assert.match(d.direct.error, /not subscribed to its WhatsApp Business Account \(WABA1\) and refused to subscribe it: \(#200\) Permissions error/);
    IP_OVERRIDE_RETRY.waitMs=2000;
  });
  test('the URL check is answered from the channel row', async ()=>{
    await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'));
    const ch=db.prepare('SELECT hook_key, verify_token FROM ip_channels LIMIT 1').get();
    const u=`https://api.example.com/inbox-pro/wa/webhook/${ch.hook_key}?hub.mode=subscribe&hub.verify_token=${ch.verify_token}&hub.challenge=777`;
    assert.equal(await (await ipHandleRoute(new Request(u), env, deps, new URL(u))).text(), '777');
    const bad=u.replace(ch.verify_token, 'nope');
    assert.equal((await ipHandleRoute(new Request(bad), env, deps, new URL(bad))).status, 403);
  });
});

describe('pro inbox features', ()=>{
  beforeEach(()=>fresh());
  test('auto-assign picks the least busy online agent, round robin on ties', ()=>{
    const now=Date.now();
    const states=new Map([[SHAFNA, {status:'online', seen_at:now}], [RAHUL, {status:'online', seen_at:now}], [OWNER, {status:'online', seen_at:now-10*60*1000}]]);
    assert.equal(ipPickAgent([OWNER, SHAFNA, RAHUL], {states, now}), RAHUL);
    assert.equal(ipPickAgent([OWNER, SHAFNA, RAHUL], {states, last:RAHUL, now}), SHAFNA);
    assert.equal(ipPickAgent([SHAFNA, RAHUL], {states, loads:new Map([[RAHUL, 3]]), now}), SHAFNA);
    assert.equal(ipPickAgent([SHAFNA], {states, loads:new Map([[SHAFNA, 2]]), maxOpen:2, now}), '');
    assert.equal(ipPickAgent([OWNER], {states, now}), '', 'stale heartbeat is offline');
  });
  test('new message: rules run, then auto-assign on handover, then the away reply', async ()=>{
    await enable({auto_assign:{on:true, when:'handover'}, hours:{on:true, tz:'UTC', days:{sun:'', mon:'', tue:'', wed:'', thu:'', fri:'', sat:''}, away_on:true}});
    db.prepare(`INSERT INTO ip_agents (client_id, email, status, seen_at) VALUES (?,?,?,?)`).run(CID, SHAFNA, 'online', Date.now());
    db.prepare(`INSERT INTO ip_rules (client_id, name, event, conditions, actions, created_at) VALUES (?,?,?,?,?,?)`)
      .run(CID, 'Refunds', 'message', JSON.stringify([{field:'text', op:'contains', value:'refund, money back'}]), JSON.stringify([{type:'label', value:'Refund'}, {type:'priority', value:'3'}]), 'now');
    db.prepare(`INSERT INTO conversations (lead_id, client_id, phone, conv_id, handover, status) VALUES (1, ?, '919999988888', '42', 'Yes', 'open')`).run(CID);
    db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (1, ?, 'user', 'I want a refund', ?)`).run(CID, new Date().toISOString());
    await ipAfterMessage(env, deps, CID, 1, {role:'user', content:'I want a refund'});
    assert.deepEqual(acts.map(a=>a.op), ['label_add', 'priority', 'assign']);
    assert.equal(acts[2].args.email, SHAFNA);
    assert.equal(acts[2].actorName, '⚡ Auto-assign');
    assert.equal(texts.length, 1, 'away reply sent once');
    await ipAfterMessage(env, deps, CID, 1, {role:'user', content:'hello?'});
    assert.equal(texts.length, 1, 'not again within away_every_h');
  });
  test('nothing runs for an account without Inbox Pro', async ()=>{
    db.prepare(`INSERT INTO conversations (lead_id, client_id, phone, handover) VALUES (1, ?, '91', 'Yes')`).run(CID);
    await ipAfterMessage(env, deps, CID, 1, {role:'user', content:'refund'});
    await ipAfterAct(env, deps, CLIENT, CID, 'resolve', {}, [{lead_id:1}], OWNER);
    assert.equal(acts.length+texts.length+quicks.length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ip_audit').get().n, 0);
  });
  test('rules: any/all, labels, hours, starts_with', ()=>{
    const ctx={text:'Need VISA for Dubai', labels:'VIP, Visa', inHours:false, handover:'Yes', phone:'+971 50'};
    assert.equal(ipRuleMatches({conditions:[{field:'text', op:'contains', value:'visa'}, {field:'hours', op:'is', value:'closed'}]}, ctx), true);
    assert.equal(ipRuleMatches({conditions:[{field:'label', op:'is', value:'vip'}]}, ctx), true);
    assert.equal(ipRuleMatches({conditions:[{field:'label', op:'is_not', value:'vip'}]}, ctx), false);
    assert.equal(ipRuleMatches({match:'any', conditions:[{field:'text', op:'contains', value:'zzz'}, {field:'phone', op:'starts_with', value:'971'}]}, ctx), true);
    assert.equal(ipRuleMatches({conditions:[{field:'handover', op:'is', value:'bot'}]}, ctx), false);
    const r=ipSanitizeRule({name:'', conditions:[{field:'evil', op:'drop', value:'x'}], actions:[{type:'label'}, {type:'resolve'}]});
    assert.equal(r.conditions[0].field, 'text');
    assert.deepEqual(r.actions, [{type:'resolve', value:''}]);
  });
  test('business hours in the account time zone, including overnight ranges', ()=>{
    const h={on:true, tz:'Asia/Kolkata', days:{mon:'09:00-18:00', tue:'22:00-02:00', wed:'', thu:'', fri:'', sat:'', sun:''}};
    assert.equal(ipInHours(h, new Date('2026-11-30T05:00:00Z')), true);   // Mon 10:30 IST
    assert.equal(ipInHours(h, new Date('2026-11-30T13:00:00Z')), false);  // Mon 18:30 IST
    assert.equal(ipInHours(h, new Date('2026-12-01T17:00:00Z')), true);   // Tue 22:30 IST
    assert.equal(ipInHours({on:false}, new Date()), true);
  });
  test('CSAT: asked on resolve, the tap is recorded and the bot stays quiet', async ()=>{
    await enable({csat:{on:true}});
    const row={lead_id:1, conv_id:'42', phone:'919999988888', channel:'whatsapp', assignee_email:SHAFNA, last_customer_at:new Date().toISOString()};
    await ipAfterAct(env, deps, CLIENT, CID, 'resolve', {}, [row], SHAFNA);
    assert.equal(quicks.length, 1);
    assert.equal(quicks[0].items.length, 3);
    assert.equal(await ipBeforeEngine(env, deps, CLIENT, {phone:'919999988888', text:'🙂 Okay', convId:'42'}), 'csat');
    assert.equal(db.prepare('SELECT score FROM ip_csat').get().score, 3);
    assert.equal(await ipBeforeEngine(env, deps, CLIENT, {phone:'919999988888', text:'😀 Great', convId:'42'}), null, 'only one answer per ask');
    assert.equal(ipCsatScore('5'), 5);
    assert.equal(ipCsatScore('hello'), 0);
    await ipAfterAct(env, deps, CLIENT, CID, 'resolve', {}, [row], SHAFNA);
    assert.equal(quicks.length, 1, 'not asked twice within a day');
  });
  test('delivery status never moves backwards', ()=>{
    assert.equal(ipNextStatus('', 'sent'), 'sent');
    assert.equal(ipNextStatus('read', 'delivered'), null);
    assert.equal(ipNextStatus('delivered', 'failed'), null);
    assert.equal(ipNextStatus('sent', 'failed'), 'failed');
    assert.equal(ipNextStatus('failed', 'delivered'), 'delivered');
  });
  test('reports: first response excludes bot replies; resolution and CSAT', ()=>{
    const t=m=>new Date(Date.UTC(2026, 10, 2, 10, m)).toISOString();
    const out=ipReportCompute({
      from:t(0), to:t(600), tz:'UTC', agents:[{email:SHAFNA, name:'Shafna'}],
      msgs:[
        {lead_id:1, role:'user', ts:t(1)}, {lead_id:1, role:'assistant', sender_type:'bot', ts:t(2)},
        {lead_id:1, role:'assistant', sender_type:'agent', sender_email:SHAFNA, ts:t(6)},
        {lead_id:2, role:'user', ts:t(10)}, {lead_id:2, role:'assistant', sender_type:'agent', sender_email:SHAFNA, ts:t(12)},
      ],
      audits:[{action:'chat.resolve', actor:SHAFNA, lead_id:1, at:t(30)}],
      csat:[{agent_email:SHAFNA, score:5, asked_at:t(31), answered_at:t(32)}, {agent_email:SHAFNA, score:3, asked_at:t(40), answered_at:t(41)}],
      convs:[{lead_id:1, status:'resolved', labels:'Visa'}, {lead_id:2, status:'open', assignee_email:'', labels:'Visa, VIP'}],
    });
    assert.equal(out.totals.inbound, 2);
    assert.equal(out.totals.bot_replies, 1);
    assert.equal(out.totals.agent_replies, 2);
    assert.equal(out.totals.first_response_avg_s, 210); // (300 + 120) / 2
    assert.equal(out.totals.resolution_avg_s, 29*60);
    assert.equal(out.totals.csat_avg, 4);
    assert.equal(out.totals.unassigned_now, 1);
    assert.equal(out.agents[0].email, SHAFNA);
    assert.equal(out.agents[0].resolved, 1);
    assert.deepEqual(out.labels[0], {label:'Visa', count:2});
    assert.equal(out.heatmap[1][10], 2); // Monday 10:00 UTC
  });
  test('VAPID JWT is a valid ES256 signature', async ()=>{
    const pair=await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign', 'verify']);
    const jwk=await crypto.subtle.exportKey('jwk', pair.privateKey);
    const jwt=await ipVapidJwt(jwk, 'https://fcm.googleapis.com', 'mailto:a@b.c', 1000);
    const [h, p, s]=jwt.split('.');
    const dec=x=>Uint8Array.from(atob(x.replace(/-/g,'+').replace(/_/g,'/')), ch=>ch.charCodeAt(0));
    assert.equal(JSON.parse(new TextDecoder().decode(dec(p))).aud, 'https://fcm.googleapis.com');
    assert.equal(await crypto.subtle.verify({name:'ECDSA', hash:'SHA-256'}, pair.publicKey, dec(s), new TextEncoder().encode(`${h}.${p}`)), true);
    assert.equal(b64url(new Uint8Array([251, 255])), '-_8');
  });
  test('push: subscribe, an assignment queues a notification, the service worker collects it', async ()=>{
    await enable();
    const u=p=>new URL('https://api.example.com'+p);
    await ipHandleRoute(req('/inbox-pro/push/subscribe', {method:'POST', body:{endpoint:'https://push.example/abc'}, who:SHAFNA}), env, deps, u('/inbox-pro/push/subscribe'));
    other=async ()=>new Response('', {status:201});
    await ipAfterAct(env, deps, CLIENT, CID, 'assign', {email:SHAFNA}, [{lead_id:5, name:'Asha'}], OWNER);
    const push=calls.find(c=>c.url==='https://push.example/abc');
    assert.match(push.init.headers.Authorization, /^vapid t=.+, k=.+/);
    const got=await (await ipHandleRoute(new Request('https://api.example.com/inbox-pro/push/pending', {method:'POST', body:JSON.stringify({endpoint:'https://push.example/abc'})}), env, deps, u('/inbox-pro/push/pending'))).json();
    assert.equal(got.items.length, 1);
    assert.equal(got.items[0].lead_id, 5);
    const again=await (await ipHandleRoute(new Request('https://api.example.com/inbox-pro/push/pending', {method:'POST', body:JSON.stringify({endpoint:'https://push.example/abc'})}), env, deps, u('/inbox-pro/push/pending'))).json();
    assert.equal(again.items.length, 0);
  });
  test('availability: heartbeat keeps an agent online, busy is respected', async ()=>{
    await enable();
    const u=new URL('https://api.example.com/inbox-pro/me/status');
    await ipHandleRoute(req('/inbox-pro/me/status', {method:'POST', body:{status:'busy'}, who:SHAFNA}), env, deps, u);
    const hb=await (await ipHandleRoute(req('/inbox-pro/me/status', {method:'POST', body:{heartbeat:true}, who:SHAFNA}), env, deps, u)).json();
    assert.equal(hb.status, 'busy');
    const ag=await (await ipHandleRoute(req('/inbox-pro/agents', {who:SHAFNA}), env, deps, new URL('https://api.example.com/inbox-pro/agents'))).json();
    assert.equal(ag.agents.find(a=>a.email===SHAFNA).status, 'busy');
    assert.equal(ag.agents.find(a=>a.email===RAHUL).status, 'offline');
  });
});

describe('smooth switch-on: secrets, webhook and credentials', ()=>{
  beforeEach(()=>fresh());
  const hookReq=(key, body, sig='')=>{
    const u=`https://api.example.com/inbox-pro/wa/webhook/${key}`;
    return ipHandleRoute(new Request(u, {method:'POST', headers:{'Content-Type':'application/json', ...(sig?{'x-hub-signature-256':sig}:{})}, body:JSON.stringify(body)}), env, deps, new URL(u));
  };
  test('deliveries signed by another Meta app are accepted through the private link, only for its own number', async ()=>{
    deps.verifySig=async ()=>false; // signed with an app secret Leadvyne does not have
    db.prepare(`INSERT INTO ip_settings (client_id, enabled, config, direct_status, wa_phone_id, hook_key, verify_token) VALUES (?,?,?,?,?,?,?)`)
      .run(CID, 1, '{}', 'on', 'PHONE1', 'K'.repeat(24), 'VT');
    ipStateForget(CID);
    const ok=metaBody([{from:'919999988888', id:'wamid.K1', type:'text', text:{body:'Hello'}}]);
    let r=await hookReq('K'.repeat(24), ok, 'sha256=other');
    assert.equal(r.status, 200);
    assert.equal(delivered.length, 1);
    const last=JSON.parse(db.prepare(`SELECT v FROM ip_kv WHERE k='hook:${CID}'`).get().v);
    assert.equal(last.signed, false);
    // another number through this link, a wrong key, or no key: refused
    const wrong=JSON.parse(JSON.stringify(ok)); wrong.entry[0].changes[0].value.metadata.phone_number_id='PHONE9';
    assert.equal((await hookReq('K'.repeat(24), wrong, 'sha256=x')).status, 403);
    assert.equal((await hookReq('Z'.repeat(24), ok, 'sha256=x')).status, 403);
    assert.equal(delivered.length, 1);
  });
  test('extra app secrets are tried in turn', ()=>{
    assert.deepEqual(ipAppSecrets({META_APP_SECRET:'a', INBOX_PRO_APP_SECRETS:' b ,a,,c'}), ['a', 'b', 'c']);
  });
  test('an expired token is refreshed from the channel and the reply still goes out', async ()=>{
    await enable();
    let token='OLD';
    deps.creds=async ()=>({...CREDS, wa_token:token});
    deps.refreshCreds=async ()=>{ token='NEW'; return {...CREDS, wa_token:'NEW'}; };
    graph=async (url, init)=>{
      if(init?.headers?.Authorization==='Bearer OLD') return Response.json({error:{message:'Session has expired', code:190}}, {status:401});
      return Response.json({messages:[{id:'wamid.R1'}]});
    };
    const conv=await ipConvFor(env, CID, '919999988888', 'Asha');
    const r=await fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${conv.conv_id}/messages`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({content:'Hi', message_type:'outgoing'})});
    assert.equal(r.status, 200);
    const sends=calls.filter(c=>c.url.endsWith('/PHONE1/messages'));
    assert.deepEqual(sends.map(c=>c.init.headers.Authorization), ['Bearer OLD', 'Bearer NEW']);
  });
  test('switching on creates the bot routing secret when missing; an n8n account is stopped with a clear reason', async ()=>{
    let made=0;
    deps.ensureEngine=async (env, c)=>{ if(c.webhook_url) return false; made++; return true; };
    let d=await (await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'))).json();
    assert.equal(d.direct.status, 'on');
    assert.ok(made>=1);
    assert.ok(d.health&&Array.isArray(d.health.checks));
    await fresh({...CLIENT, engine_webhook_secret:'', webhook_url:'https://n8n.example.com/hook'});
    deps.ensureEngine=async (env, c)=>!c.webhook_url;
    d=await (await ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body:{enabled:true}}), env, deps, new URL('https://api.example.com/inbox-pro/settings'))).json();
    assert.equal(d.direct.status, 'error');
    assert.match(d.direct.error, /n8n/);
    assert.equal(calls.filter(c=>c.url==='https://graph.facebook.com/v24.0/PHONE1'&&c.init.method==='POST').length, 0, 'Meta is not touched');
  });
  test('readiness repairs a webhook that drifted away and subscribes the app; the hourly sweep alerts once', async ()=>{
    await enable();
    let pointed='https://cw.example.com/webhooks/whatsapp/+919847000000', subscribed=false;
    graph=async (url, init)=>{
      if(url.includes('fields=display_phone_number')) return Response.json({display_phone_number:'+91 98470 00000', verified_name:'Acme', quality_rating:'GREEN', webhook_configuration:{phone_number:pointed}});
      if(url.endsWith('/WABA1/subscribed_apps')){ if(init?.method==='POST'){ subscribed=true; return Response.json({success:true}); } return Response.json({data:subscribed?[{id:'1'}]:[]}); }
      if(url.endsWith('/PHONE1')&&init?.method==='POST'){ pointed=JSON.parse(init.body).webhook_configuration.override_callback_uri; return Response.json({success:true}); }
      return Response.json({});
    };
    const h=await ipReadiness(env, deps, {...CLIENT}, 'https://api.example.com', {repair:true});
    assert.equal(h.checks.find(x=>x.key==='webhook').level, 'ok');
    assert.equal(pointed, 'https://api.example.com/inbox-pro/wa/webhook/HOOK');
    assert.equal(subscribed, true);
    assert.equal(db.prepare('SELECT prev_override FROM ip_channels').get().prev_override, 'https://cw.example.com/webhooks/whatsapp/+919847000000');
    assert.equal(h.checks.find(x=>x.key==='wa_creds').detail, '+91 98470 00000 · Acme · quality green');
    // token revoked: the sweep flags an error and audits one alert, not one per run
    graph=async ()=>Response.json({error:{message:'expired', code:190}}, {status:401});
    db.prepare(`DELETE FROM ip_kv WHERE k='health:${CID}'`).run();
    await ipCron(env, deps, null);
    db.prepare(`UPDATE ip_kv SET at=0 WHERE k='health:${CID}'`).run();
    await ipCron(env, deps, null);
    const alerts=db.prepare(`SELECT detail FROM ip_audit WHERE action='health.alert'`).all();
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].detail, /Number and token/);
  });
});

describe('which road a WhatsApp message took', ()=>{
  beforeEach(()=>fresh());
  const cwBody=(extra={})=>({message_type:'incoming', source_id:'wamid.CW1', conversation:{id:530, channel:'Channel::Whatsapp'}, inbox:{id:11}, ...extra});
  const parsed={phone:'919999988888', convId:530, text:'Live Flights'};
  test('Inbox Pro on but Meta still sends to Chatwoot: answered as before, marked in the logs, repair started', async ()=>{
    db.prepare(`INSERT INTO ip_settings (client_id, enabled, config, direct_status, wa_phone_id, hook_key, verify_token) VALUES (?,?,?,?,?,?,?)`).run(CID, 1, '{}', 'manual', 'PHONE1', 'HOOK', 'VT');
    ipStateForget(CID);
    const logs=[]; deps.logRoute=async (env, cid, phone, convId, reason, detail)=>{ logs.push({phone, convId, reason, detail}); };
    const waits=[]; const ctx={waitUntil:p=>waits.push(p)};
    assert.equal(await ipNoteChatwootDelivery(env, deps, {...CLIENT}, cwBody(), parsed, ctx), 'chatwoot');
    await Promise.all(waits);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].reason, 'inbox-pro-via-chatwoot');
    assert.match(logs[0].detail, /set in Meta by hand/);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ip_audit WHERE action='route.chatwoot'`).get().n, 1);
    assert.equal(waits.length, 1, 'webhook repair started');
    // next message: still marked in the logs, but no second audit / repair within 10 minutes
    await ipNoteChatwootDelivery(env, deps, {...CLIENT}, cwBody({source_id:'wamid.CW2'}), parsed, ctx);
    assert.equal(logs.length, 2);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ip_audit WHERE action='route.chatwoot'`).get().n, 1);
  });
  test('a Chatwoot copy of a message already answered directly is dropped (one reply, not two)', async ()=>{
    await enable();
    const body=metaBody([{from:'919999988888', id:'wamid.CW1', type:'text', text:{body:'Live Flights'}}]);
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    const logs=[]; deps.logRoute=async (env, cid, phone, convId, reason)=>{ logs.push(reason); };
    assert.equal(await ipNoteChatwootDelivery(env, deps, {...CLIENT}, cwBody(), parsed, null, {waitMs:0}), 'duplicate');
    assert.deepEqual(logs, ['inbox-pro-duplicate']);
    // a message the direct path never saw is answered through Chatwoot rather than lost
    assert.equal(await ipNoteChatwootDelivery(env, deps, {...CLIENT}, cwBody({source_id:'wamid.ONLYCW'}), parsed, null, {waitMs:20, pollMs:5}), 'chatwoot');
  });
  test('Instagram, direct conversations and accounts without Inbox Pro are left alone', async ()=>{
    assert.equal(await ipNoteChatwootDelivery(env, deps, {...CLIENT}, cwBody(), parsed, null), null); // Inbox Pro off
    await enable();
    assert.equal(await ipNoteChatwootDelivery(env, deps, {...CLIENT}, cwBody({conversation:{id:531, channel:'Channel::Instagram'}}), parsed, null), null);
    assert.equal(await ipNoteChatwootDelivery(env, deps, {...CLIENT}, cwBody(), {...parsed, convId:IP_CONV_BASE+1}, null), null);
  });
});

describe('each WhatsApp number on its own', ()=>{
  // Three numbers like a real travel account: main (11), Travel Days (12), Travel Days WhatsApp (13).
  const NUMS={'11':{wa_phone_id:'PHONE1', display_phone:'+971568066069', name:'Poomas'}, '12':{wa_phone_id:'PHONE2', display_phone:'+971551600630', name:'Poomas Travel Days'},
    '13':{wa_phone_id:'PHONE3', display_phone:'+971581301595', name:'Poomas Travel Days WhatsApp'}};
  let webhooks;
  beforeEach(async ()=>{
    await fresh();
    deps.channels=async ()=>Object.entries(NUMS).map(([inbox_id, n])=>({inbox_id, name:n.name, display_phone:n.display_phone}));
    deps.creds=async (env, c, inbox)=>NUMS[inbox]?{inbox_id:inbox, wa_phone_id:NUMS[inbox].wa_phone_id, wa_token:'TOK'+inbox, waba_id:'WABA1', display_phone:NUMS[inbox].display_phone}:null;
    deps.clientForPhoneNumberId=async (env, pid)=>Object.values(NUMS).some(n=>n.wa_phone_id===pid)?{...CLIENT}:null;
    webhooks={};
    graph=async (url, init)=>{
      const pid=url.split('/v24.0/')[1].split(/[/?]/)[0];
      if(url.includes('fields=display_phone_number')) return Response.json({display_phone_number:Object.values(NUMS).find(n=>n.wa_phone_id===pid)?.display_phone, webhook_configuration:{phone_number:webhooks[pid]||`https://cw.example.com/webhooks/whatsapp/${pid}`}});
      if(init?.method==='POST'&&/^PHONE\d$/.test(pid)&&url.endsWith(pid)){ webhooks[pid]=JSON.parse(init.body).webhook_configuration.override_callback_uri; return Response.json({success:true}); }
      if(url.includes('/messages')) return Response.json({messages:[{id:'wamid.OUT'+calls.length}]});
      if(url.includes('subscribed_apps')) return Response.json({data:[{id:'1'}]});
      return Response.json({});
    };
  });
  const put=body=>ipHandleRoute(req('/inbox-pro/settings', {method:'PUT', body}), env, deps, new URL('https://api.example.com/inbox-pro/settings')).then(r=>r.json());
  const metaFor=(pid, display, id, text)=>({object:'whatsapp_business_account', entry:[{id:'WABA1', changes:[{field:'messages', value:{messaging_product:'whatsapp',
    metadata:{phone_number_id:pid, display_phone_number:display}, contacts:[{wa_id:'919999988888', profile:{name:'Aiingo'}}], messages:[{from:'919999988888', id, type:'text', text:{body:text}}]}}]}]});

  test('an old inbox whose number moved to a new inbox is not listed again', async ()=>{
    // Inbox 9 was +971568066069 before it was reconnected in Chatwoot as inbox 11; 8 was removed but still points at Leadvyne.
    db.prepare(`INSERT INTO ip_channels (client_id, inbox_id, want, status, error, display_phone) VALUES (?,?,?,?,?,?)`).run(CID, '9', 1, 'error', 'taken', '+971 56 806 6069');
    db.prepare(`INSERT INTO ip_channels (client_id, inbox_id, want, status, display_phone, wa_phone_id) VALUES (?,?,?,?,?,?)`).run(CID, '8', 1, 'on', '+971509702650', 'PHONE8');
    // 7 failed to connect before its phone was known: nothing at Meta to give back.
    db.prepare(`INSERT INTO ip_channels (client_id, inbox_id, want, status, error) VALUES (?,?,?,?,?)`).run(CID, '7', 1, 'error', 'taken');
    const list=await ipChannels(env, deps, {...CLIENT});
    assert.deepEqual(list.map(x=>[x.inbox_id, x.listed]), [['11', true], ['12', true], ['13', true], ['8', false]]);
    assert.deepEqual(db.prepare(`SELECT inbox_id, status FROM ip_channels WHERE inbox_id IN ('7','9') ORDER BY inbox_id`).all().map(r=>[r.inbox_id, r.status]), [['7', 'off'], ['9', 'off']]);
  });

  test('switching on takes over every number, each with its own webhook link', async ()=>{
    const d=await put({enabled:true});
    assert.deepEqual(d.channels.map(x=>[x.inbox_id, x.status]), [['11', 'on'], ['12', 'on'], ['13', 'on']]);
    const keys=Object.values(webhooks).map(u=>u.split('/').pop());
    assert.equal(new Set(keys).size, 3);
    assert.match(webhooks.PHONE3, /\/inbox-pro\/wa\/webhook\//);
  });
  test('a chat kept under the main number moves onto that number, so a later change of main number does not change who replies', async ()=>{
    await put({enabled:true});
    db.prepare(`INSERT INTO ip_convs (client_id, inbox_id, phone, name, created_at) VALUES (?,?,?,?,?)`).run(CID, '', '919999988888', 'Aiingo', 'x');
    const before=db.prepare(`SELECT id FROM ip_convs WHERE inbox_id=''`).get().id;
    const main=metaFor('PHONE1', '971568066069', 'wamid.M2', 'Hi again');
    await ipProcessWebhook(env, deps, main, JSON.stringify(main), '', 'https://api.example.com', null);
    const rows=db.prepare(`SELECT id, inbox_id FROM ip_convs WHERE phone='919999988888'`).all();
    assert.deepEqual(rows.map(r=>[r.id, r.inbox_id]), [[before, '11']], 'same thread, now tied to the main number itself');
    calls=[];
    await fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${delivered[0].conversation.id}/messages`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({content:'ok', message_type:'outgoing'})});
    assert.ok(calls.find(c=>c.url.endsWith('/messages')).url.includes('/PHONE1/'));
  });
  test('changing the primary number keeps old chats on the old number, and the new one gets no copy of its setup', async ()=>{
    await enable({wa_direct:true});
    await put({enabled:true});
    db.prepare(`INSERT INTO ip_convs (client_id, inbox_id, phone, name, created_at) VALUES (?,?,?,?,?)`).run(CID, '', '919999911111', 'Old', 'x');
    await ipPrimaryChanging(env, deps, {...CLIENT});
    assert.equal(db.prepare(`SELECT inbox_id FROM ip_convs WHERE phone='919999911111'`).get().inbox_id, '11');
    db.prepare(`DELETE FROM ip_channels WHERE inbox_id='12'`).run();
    const list=await ipChannels(env, deps, {...CLIENT, chatwoot_inbox_id:'12'});
    assert.equal(list.find(x=>x.inbox_id==='12').hook_key, '', 'new primary does not inherit the old setup');
    // a reply from number 13 to this customer: its own direct conversation
    const conv=await ipDirectConvFor(env, {...CLIENT}, '919999911111', '13');
    assert.ok(ipIsDirectConvId(conv));
    assert.equal(db.prepare(`SELECT inbox_id FROM ip_convs WHERE id=?`).get(conv-IP_CONV_BASE).inbox_id, '13');
  });
  test('a message to the third number reaches the bot as that number, and the reply goes out from it', async ()=>{
    await put({enabled:true});
    const body=metaFor('PHONE3', '971581301595', 'wamid.T1', 'Live Flights');
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].inbox.id, 13, 'per-channel settings like AI Reply apply');
    assert.equal(delivered[0].conversation.inbox_id, 13);
    // same customer on the main number is a separate conversation
    const main=metaFor('PHONE1', '971568066069', 'wamid.M1', 'Hi');
    await ipProcessWebhook(env, deps, main, JSON.stringify(main), '', 'https://api.example.com', null);
    assert.notEqual(delivered[1].conversation.id, delivered[0].conversation.id);
    assert.equal(delivered[1].inbox.id, 11);
    calls=[];
    await fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${delivered[0].conversation.id}/messages`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({content:'Where are you flying from?', message_type:'outgoing'})});
    const sent=calls.find(c=>c.url.endsWith('/messages'));
    assert.match(sent.url, /\/PHONE3\/messages$/);
    assert.equal(sent.init.headers.Authorization, 'Bearer TOK13');
  });
  test('a chat still pointing at its old Chatwoot conversation: photo and text go out directly, never through Chatwoot', async ()=>{
    await put({enabled:true});
    db.exec(`ALTER TABLE lead_messages ADD COLUMN meta TEXT DEFAULT '{}'`);
    db.exec(`ALTER TABLE conversations ADD COLUMN inbox_id TEXT DEFAULT ''`);
    db.prepare(`INSERT INTO conversations (lead_id, client_id, phone, conv_id, inbox_id) VALUES (55, ?, '919999988888', '100', '13')`).run(CID);
    db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts, meta) VALUES (55, ?, 'user', 'hi', ?, '{"inbox":"13"}')`).run(CID, new Date().toISOString());
    const g=graph; graph=async (u, i)=>u.endsWith('/media')?Response.json({id:'M1'}):g(u, i);
    calls=[];
    const c={...CLIENT};
    const f=await chatSendFileWithRecovery(env, c, CID, {convId:'100', leadId:55, file:new File(['x'], 'p.png', {type:'image/png'})});
    assert.equal(f.ok, true); assert.equal(f.via, 'whatsapp');
    const t=await chatSendWithRecovery(env, c, CID, {convId:'100', leadId:55, outText:'hi'});
    assert.ok(ipIsDirectConvId(t.conv_id));
    const sent=calls.filter(x=>x.url.endsWith('/messages'));
    assert.deepEqual(sent.map(x=>[/PHONE3/.test(x.url), JSON.parse(x.init.body).type]), [[true, 'image'], [true, 'text']]);
    assert.ok(!calls.some(x=>/cw\.example\.com.*conversations/.test(x.url)));
    // Database overloaded: "unknown" is never taken as "not direct" — nothing goes to Chatwoot.
    const busy=new Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window');
    const failing=re=>({...env, DB:{...env.DB, prepare:q=>{ if(!re.test(q)) return env.DB.prepare(q); const st={bind:()=>st}; for(const k of ['run','all','first']) st[k]=async()=>{ throw busy; }; return st; }}});
    calls=[];
    await assert.rejects(chatSendWithRecovery(failing(/ip_channels/), c, CID, {convId:'100', leadId:55, outText:'hi'}), e=>e.status===503&&e.detail.action==='retry');
    const bf=await chatSendFileWithRecovery(failing(/ip_channels/), c, CID, {convId:'100', leadId:55, file:new File(['x'], 'p.png', {type:'image/png'})});
    assert.equal(bf.ok, false); assert.equal(bf.error.status, 503);
    ipStateForget(CID);
    await assert.rejects(chatSendWithRecovery(failing(/ip_settings/), c, CID, {convId:'100', leadId:55, outText:'hi'}), e=>e.status===503);
    assert.equal(calls.length, 0, 'not sent anywhere, so Retry is safe');
    // A busy read keeps the last known answer instead of switching the account to "off".
    ipStateForget(CID); await ipState(env, CID);
    const now=Date.now; Date.now=()=>now()+40e3;
    try{ assert.equal((await ipState(failing(/ip_settings/), CID)).enabled, true); } finally{ Date.now=now; }
    ipStateForget(CID);
    // A number left on Chatwoot is not touched.
    await put({channels:{'13':false}});
    assert.equal(await chatDirectConvId(env, c, CID, 55, '100'), '');
  });
  test('one number switched off stays on Chatwoot; the others stay direct', async ()=>{
    await put({enabled:true});
    const d=await put({channels:{'12':false}});
    assert.equal(d.channels.find(x=>x.inbox_id==='12').status, 'off');
    assert.equal(d.channels.find(x=>x.inbox_id==='12').want, false);
    assert.equal(webhooks.PHONE2, 'https://cw.example.com/webhooks/whatsapp/PHONE2', 'its old webhook is restored');
    const body=metaFor('PHONE2', '971551600630', 'wamid.X', 'Hello');
    await ipProcessWebhook(env, deps, body, JSON.stringify(body), '', 'https://api.example.com', null);
    assert.equal(delivered.length, 0);
    assert.ok(calls.some(c=>c.url==='https://cw.example.com/webhooks/whatsapp/+971551600630'));
    // a Chatwoot delivery on that number is expected there — nothing logged
    const logs=[]; deps.logRoute=async (...a)=>logs.push(a);
    assert.equal(await ipNoteChatwootDelivery(env, deps, {...CLIENT}, {source_id:'wamid.X', conversation:{id:9, channel:'Channel::Whatsapp'}, inbox:{id:12}}, {phone:'919999988888', convId:9}, null), null);
    assert.equal(logs.length, 0);
  });
  test('a number switched on but not connected yet connects itself on its next Chatwoot message', async ()=>{
    // Inbox Pro was switched on when only the main number was set up (first release).
    db.prepare(`INSERT INTO ip_settings (client_id, enabled, config, direct_status, wa_phone_id, hook_key, verify_token) VALUES (?,?,?,?,?,?,?)`).run(CID, 1, '{}', 'on', 'PHONE1', 'H'.repeat(24), 'VT');
    ipStateForget(CID);
    const logs=[]; deps.logRoute=async (env, cid, phone, convId, reason, detail)=>logs.push({reason, detail});
    const waits=[];
    const r=await ipNoteChatwootDelivery(env, deps, {...CLIENT}, {source_id:'wamid.CW13', conversation:{id:530, channel:'Channel::Whatsapp'}, inbox:{id:13}}, {phone:'919999988888', convId:530}, {waitUntil:p=>waits.push(p)});
    assert.equal(r, 'chatwoot');
    assert.match(logs[0].detail, /^Poomas Travel Days WhatsApp: This number is not switched over/);
    await Promise.all(waits);
    assert.match(webhooks.PHONE3, /\/inbox-pro\/wa\/webhook\//);
    const rows=db.prepare('SELECT inbox_id, status, hook_key FROM ip_channels ORDER BY inbox_id').all();
    assert.equal(rows.find(x=>x.inbox_id==='11').hook_key, 'H'.repeat(24), 'the main number keeps its first-release webhook link');
    assert.equal(rows.find(x=>x.inbox_id==='13').status, 'on');
  });
  test('turning Inbox Pro off gives every number back to Chatwoot', async ()=>{
    await put({enabled:true});
    const d=await put({enabled:false});
    assert.ok(d.channels.every(x=>x.status==='off'));
    for(const pid of ['PHONE1', 'PHONE2', 'PHONE3']) assert.equal(webhooks[pid], `https://cw.example.com/webhooks/whatsapp/${pid}`);
  });
  test('first-release conversations move to the per-number table with their ids', async ()=>{
    const raw=new DatabaseSync(':memory:');
    raw.exec(`CREATE TABLE ip_convs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, phone TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
      last_in_wamid TEXT NOT NULL DEFAULT '', last_in_at INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE(client_id, phone));
      INSERT INTO ip_convs (id, client_id, phone, created_at) VALUES (5, 7, '919999988888', 'x');`);
    const e2={DB:d1(raw)};
    assert.equal(await ipEnsure(e2), true);
    const row=raw.prepare('SELECT id, inbox_id, phone FROM ip_convs').get();
    assert.deepEqual({...row}, {id:5, inbox_id:'', phone:'919999988888'});
    const conv=await ipConvFor(e2, 7, '919999988888', '', '');
    assert.equal(conv.conv_id, IP_CONV_BASE+5);
  });
});

// A direct send Meta refuses because of the number's connection: fresh credentials are tried, then
// the customer's Chatwoot conversation; the refusal is explained (`detail`) and raised as an alert.
describe('direct send failures: self-heal, Chatwoot fallback, alert', ()=>{
  beforeEach(()=>fresh());
  const STALE={error:{message:"Unsupported post request. Object with ID 'PHONE1' does not exist, cannot be loaded due to missing permissions, or does not support this operation.", type:'GraphMethodException', code:100, error_subcode:33, fbtrace_id:'TR1'}};
  const send=async (conv, content='Hello')=>fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${conv.conv_id}/messages`,
    {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({content, message_type:'outgoing'})});

  test('which Meta refusals mean "read the credentials again"', ()=>{
    assert.equal(ipCredsStale({code:100, subcode:33}), true);
    assert.equal(ipCredsStale({code:190}), true);
    assert.equal(ipCredsStale({code:200}), true);
    assert.equal(ipCredsStale({code:131047}), false);
    assert.equal(ipCredsStale({code:100, subcode:0, error:'Invalid parameter'}), false);
  });

  test('a stale phone number id is re-detected and the send retried once', async ()=>{
    await enable();
    deps.refreshCreds=async ()=>({...CREDS, wa_phone_id:'PHONE2'});
    graph=async url=>url.includes('/PHONE1/')?Response.json(STALE, {status:400}):Response.json({messages:[{id:'wamid.NEW'}]});
    const conv=await ipConvFor(env, CID, '919999988888');
    const r=await send(conv);
    assert.equal(r.status, 200);
    const d=await r.json();
    assert.equal(d.via, 'whatsapp'); assert.equal(d.source_id, 'wamid.NEW');
    assert.ok(calls.some(c=>c.url.includes('/PHONE2/messages')));
    assert.equal(await ipSendAlert(env, CID), null, 'no alert once it went out');
  });

  test('still refused: sent through the customer\'s Chatwoot conversation, and the alert is raised', async ()=>{
    await enable();
    graph=async ()=>Response.json(STALE, {status:400});
    const fb=[];
    deps.chatwootFallback=async (env, c, args)=>{ fb.push(args); return {ok:true, conv_id:4242, data:{id:9}}; };
    const conv=await ipConvFor(env, CID, '919999988888');
    const r=await send(conv, 'Price is 999');
    assert.equal(r.status, 200);
    const d=await r.json();
    assert.equal(d.via, 'chatwoot_fallback');
    assert.equal(d.fallback_reason.title, 'WhatsApp number disconnected from Leadvyne');
    assert.equal(fb.length, 1); assert.equal(fb[0].phone, '919999988888'); assert.equal(fb[0].body.content, 'Price is 999');
    const row=db.prepare("SELECT status, attrs FROM ip_msgs WHERE dir='out' ORDER BY id DESC").get();
    assert.equal(row.status, 'sent'); assert.equal(JSON.parse(row.attrs).via, 'chatwoot_fallback');
    const alert=await ipSendAlert(env, CID);
    assert.equal(alert.title, 'WhatsApp number disconnected from Leadvyne');
    assert.equal(alert.action, 'reconnect');
    assert.match(alert.raw, /fbtrace_id TR1/);
  });

  test('no fallback either: the full explanation comes back with the error', async ()=>{
    await enable();
    graph=async ()=>Response.json(STALE, {status:400});
    deps.chatwootFallback=async ()=>({ok:false, error:'This customer has no Chatwoot conversation on that number'});
    const conv=await ipConvFor(env, CID, '919999988888');
    const r=await send(conv);
    assert.equal(r.status, 422);
    const d=await r.json();
    assert.equal(d.detail.kind, 'connection'); assert.equal(d.detail.code, 100); assert.equal(d.detail.subcode, 33);
    assert.match(d.detail.raw, /does not support this operation\./, 'never cut short');
    assert.match(d.detail.fallback_error, /no Chatwoot conversation/);
    assert.equal(db.prepare("SELECT status FROM ip_msgs WHERE dir='out' ORDER BY id DESC").get().status, 'failed');
  });

  test('a customer-side refusal (24-hour window) never goes to Chatwoot and raises no alert', async ()=>{
    await enable();
    graph=async ()=>Response.json({error:{code:131047, message:'Re-engagement message'}}, {status:400});
    let tried=0; deps.chatwootFallback=async ()=>{ tried++; return {ok:true}; };
    const conv=await ipConvFor(env, CID, '919999988888');
    const r=await send(conv);
    assert.equal(r.status, 422);
    assert.equal((await r.json()).detail.action, 'template');
    assert.equal(tried, 0);
    assert.equal(await ipSendAlert(env, CID), null);
  });

  test('voice_note marks an Ogg recording as a WhatsApp voice note; without it, or for mp3, it stays an audio file', async ()=>{
    await enable();
    const sent=[];
    graph=async (url, init)=>{ if(/\/messages$/.test(String(url))) sent.push(JSON.parse(init.body)); return Response.json({id:'MEDIA9', messages:[{id:'wamid.v'+sent.length}]}); };
    const conv=await ipConvFor(env, CID, '919999988888');
    const post=async (type, flag)=>{
      const fd=new FormData(); fd.append('message_type', 'outgoing'); fd.append('private', 'false'); fd.append('content', '');
      fd.append('attachments[]', new File([new Uint8Array([1, 2, 3])], 'voice', {type}));
      if(flag) fd.append('voice_note', 'true');
      const r=await fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${conv.conv_id}/messages`, {method:'POST', body:fd});
      assert.equal(r.status, 200);
    };
    await post('audio/ogg', true); await post('audio/ogg; codecs=opus', true); await post('audio/ogg', false); await post('audio/mpeg', true);
    assert.deepEqual(sent.map(x=>x.audio.voice), [true, true, undefined, undefined]);
  });

  test('a voice note whose upload is refused falls back with the file', async ()=>{
    await enable();
    graph=async ()=>Response.json(STALE, {status:400});
    const fb=[];
    deps.chatwootFallback=async (env, c, args)=>{ fb.push(args); return {ok:true, conv_id:4242, data:{id:9, attachments:[{file_type:'audio', data_url:'https://cw/x.ogg'}]}}; };
    const conv=await ipConvFor(env, CID, '919999988888');
    const fd=new FormData(); fd.append('message_type', 'outgoing'); fd.append('private', 'false'); fd.append('content', '');
    fd.append('attachments[]', new File([new Uint8Array([1, 2, 3])], 'voice.ogg', {type:'audio/ogg'}));
    const r=await fetch(`https://cw.example.com/api/v1/accounts/3/conversations/${conv.conv_id}/messages`, {method:'POST', body:fd});
    assert.equal(r.status, 200);
    const d=await r.json();
    assert.equal(d.via, 'chatwoot_fallback');
    assert.equal(d.attachments[0].data_url, 'https://cw/x.ogg');
    assert.equal(fb[0].files.length, 1); assert.equal(fb[0].files[0].name, 'voice.ogg');
  });

  test('the 5-minute re-check clears the alert once the number answers, and alerts the owner once if it doesn\'t', async ()=>{
    await ipNoteSendHealth(env, CID, '11', {kind:'connection', title:'WhatsApp number disconnected from Leadvyne', fix:'f', action:'reconnect', raw:'r', code:100, subcode:33});
    // a customer-side refusal never replaces or raises the alert
    await ipNoteSendHealth(env, CID, '11', {kind:'customer', title:'24-hour window closed'});
    assert.equal((await ipSendAlert(env, CID)).title, 'WhatsApp number disconnected from Leadvyne');
    let ok=false, probes=0;
    const probe=async ()=>{ probes++; return ok?{ok:true}:{ok:false, detail:{kind:'connection', title:'WhatsApp access token expired', fix:'f2', action:'reconnect', raw:'r2', code:190}}; };
    const t0=Date.now();
    await ipSendFailSweep(env, deps, probe, {now:t0});
    assert.equal(probes, 1);
    assert.equal((await ipSendAlert(env, CID)).title, 'WhatsApp access token expired', 'the latest reason is shown');
    await ipSendFailSweep(env, deps, probe, {now:t0+1000});
    assert.equal(probes, 1, 'not again within 5 minutes');
    ok=true;
    await ipSendFailSweep(env, deps, probe, {now:t0+IP_SENDFAIL_RECHECK_MS+1});
    assert.equal(await ipSendAlert(env, CID), null);
  });
});
