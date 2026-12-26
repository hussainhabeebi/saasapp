// Chats v2 (chats-v2.js) — formatting/preview helpers, the message-write hook that keeps the
// conversations list row in step, list paging/views/staff scoping, counts, thread paging, inbox
// actions and the query plans the list relies on. Runs against the real lead_messages migration plus
// the module's own schema, through node:sqlite and the same tiny D1 shim the other module tests use.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  toWhatsApp, chatsV2Preview, chatsV2Kind, chatsV2LabelsKey, chatsV2FieldsFromLead, chatsV2Access, chatsV2CreatedVia,
  chatsV2Ready, chatsV2AfterInsert, chatsV2ApplyLeadPatch, chatsV2List, chatsV2Counts, chatsV2Thread,
  chatsV2Act, chatsV2Backfill, chatsV2Reconcile, chatsV2HandleRoute, chatsV2Ai, chatsV2CompileFilter, chatsV2RunScheduled,
  chatsV2NextStatus, chatsV2MessageStatus, chatsV2StageSync, chatsV2Board, chatsV2BoardStage, chatsV2WithBoard, chatsV2PollStatuses, chatsV2NotesSorted, INBOXES_WAIT_MS,
} from './chats-v2.js';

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

const CID=7, OWNER='boss@acme.com', SHAFNA='shafna@acme.com', RAHUL='rahul@acme.com';
const CLIENT={Id:CID, authentik_email:OWNER, team_emails:`${SHAFNA},${RAHUL}`, team_names:JSON.stringify({[SHAFNA]:'Shafna', [RAHUL]:'Rahul'}),
  team_permissions:JSON.stringify({[SHAFNA]:{role:'admin'}})};

let db, env, sent, ncPatches, ncLeads;
async function fresh(client=CLIENT){
  const raw=new DatabaseSync(':memory:');
  raw.exec(readFileSync(new URL('./migrations/0076_lead_messages.sql', import.meta.url), 'utf8'));
  db=raw; env={DB:d1(raw)};
  assert.equal(await chatsV2Ready(env), true);
  sent=[]; ncPatches=[]; ncLeads=[];
  return client;
}
function deps(client=CLIENT){
  return {
    json:(data, status)=>new Response(JSON.stringify(data), {status:status||200, headers:{'Content-Type':'application/json'}}),
    requireSession:async req=>{
      const a=req.headers.get('Authorization')||'';
      return a==='Bearer owner'?{cid:String(CID), email:OWNER}:a==='Bearer rahul'?{cid:String(CID), email:RAHUL}:null;
    },
    getClientById:async()=>client,
    leadsTable:'leads',
    ncFetch:async(env, path, opts={})=>{
      if(opts.method==='PATCH'){ ncPatches.push(...[].concat(opts.body)); return new Response('{}'); }
      return new Response(JSON.stringify({list:ncLeads, pageInfo:{isLastPage:true}}));
    },
    ensureLeadsColumns:async()=>{},
    broadcast:async(env, cid, obj)=>{ sent.push(obj); },
    handover:async(env, payload, id, takeover)=>takeover?{Handover:'Yes', HandoverBy:payload.email}:{Handover:'No', HandoverBy:''},
    seedLead:async()=>null,
  };
}
async function insertMsg(leadId, msg, opts={}){
  const ts=msg.ts||new Date().toISOString();
  const r=db.prepare(`INSERT OR IGNORE INTO lead_messages (lead_id, client_id, role, content, attachment, reply_to, ts, sender_type, kind) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(leadId, CID, msg.role, msg.content||'', JSON.stringify(msg.attachment||{}), '{}', ts, msg.sender_type||'', chatsV2Kind(msg));
  if(!r.changes) return null;
  return chatsV2AfterInsert(env, leadId, CID, {...msg, ts}, Number(r.lastInsertRowid), {broadcast:deps().broadcast, ...opts});
}
const row=id=>db.prepare('SELECT * FROM conversations WHERE lead_id=?').get(id);
const T=(m)=>`2026-10-10T${m}:00.000Z`;

describe('formatting and preview', ()=>{
  test('toWhatsApp converts Markdown the LLM or an agent writes', ()=>{
    assert.equal(toWhatsApp('**Price:** AED 375'), '*Price:* AED 375');
    assert.equal(toWhatsApp('## Visa options'), '*Visa options*');
    assert.equal(toWhatsApp('~~old~~ new __soft__'), '~old~ new _soft_');
    assert.equal(toWhatsApp('*   one\n* two'), '• one\n• two');
    assert.equal(toWhatsApp('[Pay here](https://pay.example/x)'), 'Pay here: https://pay.example/x');
    assert.equal(toWhatsApp('*bold* _it_ stay'), '*bold* _it_ stay');
    assert.equal(toWhatsApp('```**keep**```'), '```**keep**```');
    assert.equal(toWhatsApp('2 ** 3 and a*b'), '2 ** 3 and a*b');
  });
  test('previews are never blank and label media', ()=>{
    assert.equal(chatsV2Preview({role:'user', content:'  hello\n there '}), 'hello there');
    assert.equal(chatsV2Preview({role:'user', content:'', attachment:{kind:'voice', duration:12}}), '🎤 Voice note 0:12');
    assert.equal(chatsV2Preview({role:'user', content:'a cat on a sofa', attachment:{kind:'image', ai_text:true, caption:''}}), '📷 Photo');
    assert.equal(chatsV2Preview({role:'user', content:'x', attachment:{kind:'image', ai_text:true, caption:'is this in stock?'}}), '📷 is this in stock?');
    assert.equal(chatsV2Preview({role:'assistant', content:'Hi {{1}}', attachment:{kind:'template', name:'welcome'}}), '📋 welcome');
    assert.equal(chatsV2Preview({role:'assistant', content:'', attachment:{name:'quote.pdf'}}), '📄 quote.pdf');
    assert.equal(chatsV2Preview({role:'user', content:''}), 'Message');
  });
  test('labels key and lead field mapping', ()=>{
    assert.equal(chatsV2LabelsKey('Hot, Kerala ,hot'), ',hot,kerala,');
    assert.equal(chatsV2LabelsKey(''), ',');
    const f=chatsV2FieldsFromLead({Name:'Asha', Owner:' Shafna@Acme.com ', Tags:'Hot, Kerala', Handover:'Yes', ConvResolved:'No', ConversationID:44}, {status:'snoozed'});
    assert.equal(f.assignee_email, SHAFNA);
    assert.equal(f.labels, 'Hot, Kerala');
    assert.equal(f.status, 'snoozed');
    assert.equal(f.conv_id, '44');
    assert.equal(chatsV2FieldsFromLead({ConvResolved:'Yes'}, {status:'snoozed'}).status, 'resolved');
    assert.equal(chatsV2FieldsFromLead({ConvResolved:'No'}, {status:'resolved'}).status, 'open');
  });
  test('access mirrors the v1 staff rules', ()=>{
    assert.deepEqual(chatsV2Access(CLIENT, OWNER), {me:OWNER, staff:false, locked:false, hidden:[]});
    assert.deepEqual(chatsV2Access(CLIENT, SHAFNA), {me:SHAFNA, staff:false, locked:false, hidden:[]});
    assert.deepEqual(chatsV2Access(CLIENT, RAHUL), {me:RAHUL, staff:true, locked:false, hidden:[]});
    assert.deepEqual(chatsV2Access(CLIENT, RAHUL, [11, '11', 22]).hidden, ['11', '22']);
    assert.equal(chatsV2Access({...CLIENT, lead_routing:'{"enabled":true}'}, RAHUL).locked, true);
  });
  test('a full-access role saved with a capitalised email still sees everything', ()=>{
    const perms=JSON.parse(CLIENT.team_permissions||'{}');
    const mixed={...CLIENT, team_permissions:JSON.stringify(Object.fromEntries(Object.entries(perms).map(([k,v])=>[k.toUpperCase(), v])))};
    assert.equal(chatsV2Access(mixed, SHAFNA).staff, false);
    assert.equal(chatsV2Access(mixed, RAHUL).staff, true);
  });
});

describe('message write hook', ()=>{
  beforeEach(()=>fresh());
  test('an inbound message creates the row unread and waiting, and pushes a delta', async()=>{
    await insertMsg(1, {role:'user', content:'hi', ts:T('10:00')});
    const r=row(1);
    assert.equal(r.unread_count, 1);
    assert.equal(r.waiting_since, T('10:00'));
    assert.equal(r.last_message_preview, 'hi');
    assert.equal(r.last_customer_at, T('10:00'));
    assert.equal(r.synced, 0);
    assert.deepEqual(sent.at(-1), {type:'conv', lead_ids:[1], dir:'in'});
  });
  test('a bot reply clears waiting but not unread; an agent reply reads the chat', async()=>{
    await insertMsg(1, {role:'user', content:'hi', ts:T('10:00')});
    await insertMsg(1, {role:'user', content:'price?', ts:T('10:01')});
    assert.equal(row(1).unread_count, 2);
    await insertMsg(1, {role:'assistant', sender_type:'bot', content:'**AED 375**', ts:T('10:02')});
    assert.equal(row(1).waiting_since, null);
    assert.equal(row(1).unread_count, 2);
    assert.equal(row(1).last_sender, 'bot');
    await insertMsg(1, {role:'user', content:'ok', ts:T('10:05')});
    assert.equal(row(1).waiting_since, T('10:05'));
    await insertMsg(1, {role:'assistant', sender_type:'agent', content:'Sure', ts:T('10:06')});
    assert.equal(row(1).unread_count, 0);
    assert.equal(row(1).last_read_at, T('10:06'));
  });
  test('a late, older message does not replace the preview', async()=>{
    await insertMsg(1, {role:'user', content:'newest', ts:T('10:05')});
    await insertMsg(1, {role:'assistant', content:'', attachment:{kind:'image', url:'x'}, ts:T('10:01')});
    assert.equal(row(1).last_message_preview, 'newest');
    assert.equal(row(1).last_message_at, T('10:05'));
  });
  test('a customer message reopens a resolved or snoozed chat; seeding history does not', async()=>{
    await insertMsg(1, {role:'user', content:'hi', ts:T('10:00')});
    db.prepare(`UPDATE conversations SET status='resolved' WHERE lead_id=1`).run();
    await insertMsg(1, {role:'user', content:'back', ts:T('11:00')}, {seed:true});
    assert.equal(row(1).status, 'resolved');
    await insertMsg(1, {role:'user', content:'again', ts:T('12:00')});
    assert.equal(row(1).status, 'open');
    db.prepare(`UPDATE conversations SET status='snoozed', snoozed_until='2099-01-01' WHERE lead_id=1`).run();
    await insertMsg(1, {role:'user', content:'?', ts:T('12:30')});
    assert.equal(row(1).status, 'open');
    assert.equal(row(1).snoozed_until, null);
  });
  test('seeded history starts read', async()=>{
    await insertMsg(2, {role:'user', content:'old', ts:T('09:00')}, {seed:true});
    assert.equal(row(2).unread_count, 0);
  });
  test('lead patches from elsewhere mirror onto an existing row only', async()=>{
    await insertMsg(1, {role:'user', content:'hi', ts:T('10:00')});
    await chatsV2ApplyLeadPatch(env, 1, {Owner:'Rahul@acme.com', Tags:'Hot', ConvResolved:'Yes', Handover:'Yes'}, {broadcast:deps().broadcast});
    const r=row(1);
    assert.equal(r.assignee_email, RAHUL);
    assert.equal(r.labels_key, ',hot,');
    assert.equal(r.status, 'resolved');
    assert.equal(r.handover, 'Yes');
    assert.deepEqual(sent.at(-1), {type:'conv', lead_ids:[1]});
    assert.equal(await chatsV2ApplyLeadPatch(env, 99, {Owner:'x'}, {}), null);
    assert.equal(row(99), undefined);
  });
});

describe('delivery ticks', ()=>{
  beforeEach(()=>fresh());
  test('status only moves forward; failed never hides a delivered or read message', ()=>{
    assert.equal(chatsV2NextStatus('', 'sent'), 'sent');
    assert.equal(chatsV2NextStatus('sent', 'read'), 'read');
    assert.equal(chatsV2NextStatus('read', 'delivered'), null);
    assert.equal(chatsV2NextStatus('delivered', 'failed'), null);
    assert.equal(chatsV2NextStatus('sent', 'failed'), 'failed');
    assert.equal(chatsV2NextStatus('sent', 'bogus'), null);
  });
  test('a receipt finds the message by Chatwoot id and updates the thread and the list row', async()=>{
    await insertMsg(51, {role:'user', content:'hi', ts:T('10:00')});
    const r=db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, attachment, reply_to, ts, sender_type, kind, cw_id, status) VALUES (51,?,'assistant','Hello!','{}','{}',?,'agent','text',900,'sent')`).run(CID, T('10:01'));
    await chatsV2AfterInsert(env, 51, CID, {role:'assistant', sender_type:'agent', content:'Hello!', ts:T('10:01')}, Number(r.lastInsertRowid), {broadcast:deps().broadcast});
    assert.equal(row(51).last_message_status, 'sent');
    sent=[];
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:900, status:'delivered'}, {broadcast:deps().broadcast}), 51);
    assert.equal(row(51).last_message_status, 'delivered');
    assert.deepEqual(sent, [{type:'conv', lead_ids:[51], dir:''}]);
    await chatsV2MessageStatus(env, CID, {cwId:900, status:'read'});
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:900, status:'delivered'}), null);
    assert.equal(row(51).last_message_status, 'read');
    const t=await chatsV2Thread(env, 51, {});
    assert.equal(t.messages.at(-1).status, 'read');
    assert.equal(t.messages[0].status, undefined);
  });
  test('a failed receipt keeps WhatsApp\'s reason; the thread explains it; a later delivery clears it', async()=>{
    await insertMsg(54, {role:'user', content:'hi', ts:T('10:00')});
    const r=db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, attachment, reply_to, ts, sender_type, kind, cw_id, status) VALUES (54,?,'assistant','Late reply','{}','{}',?,'agent','text',960,'sent')`).run(CID, T('10:01'));
    await chatsV2AfterInsert(env, 54, CID, {role:'assistant', sender_type:'agent', content:'Late reply', ts:T('10:01')}, Number(r.lastInsertRowid));
    // The ⚠ arrives first without a reason: the bubble still says something useful.
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:960, status:'failed'}), 54);
    let m=(await chatsV2Thread(env, 54, {})).messages.at(-1);
    assert.equal(m.status, 'failed'); assert.equal(m.error, '');
    assert.equal(m.error_detail.title, 'WhatsApp did not say why');
    // The reason comes in on a second receipt (status unchanged): saved, and the chat is refreshed.
    sent=[];
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:960, status:'failed', error:'Re-engagement message (#131047)'}, {broadcast:deps().broadcast}), 54);
    assert.equal(sent.length, 1);
    m=(await chatsV2Thread(env, 54, {})).messages.at(-1);
    assert.equal(m.error, 'Re-engagement message (#131047)');
    assert.equal(m.error_detail.title, '24-hour window closed');
    assert.equal(m.error_detail.action, 'template');
    // Same receipt again: nothing new.
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:960, status:'failed', error:'Re-engagement message (#131047)'}), null);
    // Delivered after all (Meta retried): the reason goes with the ⚠.
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:960, status:'delivered'}), 54);
    m=(await chatsV2Thread(env, 54, {})).messages.at(-1);
    assert.equal(m.status, 'delivered'); assert.equal(m.error, undefined); assert.equal(m.error_detail, undefined);
    assert.equal(db.prepare(`SELECT error FROM lead_messages WHERE cw_id=960`).get().error, '');
  });
  test('the poll picks up Chatwoot\'s external_error for a failed reply', async()=>{
    const now=Date.now(), iso=ms=>new Date(ms).toISOString();
    await insertMsg(55, {role:'user', content:'hi', ts:iso(now-120e3)});
    db.prepare(`UPDATE conversations SET conv_id='89' WHERE lead_id=55`).run();
    db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, attachment, reply_to, ts, sender_type, kind, cw_id, status) VALUES (55,?,'assistant','Voice','{}','{}',?,'agent','text',970,'sent')`).run(CID, iso(now-60e3));
    const d={cwMessages:async()=>[{id:970, message_type:1, content:'Voice', status:'failed', content_attributes:{external_error:'131053: Media upload error'}}]};
    assert.equal(await chatsV2PollStatuses(env, d, CLIENT, CID, row(55), now), 1);
    const m=(await chatsV2Thread(env, 55, {})).messages.at(-1);
    assert.equal(m.error, 'Media upload error (#131053)');
    assert.equal(m.error_detail.title, 'File could not be uploaded');
  });
  test('a bot reply saved before its id was known is linked by conversation and text', async()=>{
    await insertMsg(52, {role:'user', content:'price?', ts:new Date(Date.now()-60e3).toISOString()});
    db.prepare(`UPDATE conversations SET conv_id='77' WHERE lead_id=52`).run();
    await insertMsg(52, {role:'assistant', sender_type:'bot', content:'It is 99', ts:new Date().toISOString()});
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:901, convId:77, content:'It is 99', status:'read'}), 52);
    assert.equal(db.prepare(`SELECT cw_id, status FROM lead_messages WHERE lead_id=52 AND role='assistant'`).get().status, 'read');
    assert.equal(await chatsV2MessageStatus(env, CID, {cwId:902, convId:77, content:'Something else', status:'read'}), null);
  });
  test('an open chat polls Chatwoot for receipts the webhook never delivered, at most every 20s', async()=>{
    const now=Date.now(), iso=ms=>new Date(ms).toISOString();
    await insertMsg(53, {role:'user', content:'hi', ts:iso(now-120e3)});
    db.prepare(`UPDATE conversations SET conv_id='88' WHERE lead_id=53`).run();
    const r=db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, attachment, reply_to, ts, sender_type, kind, cw_id, status) VALUES (53,?,'assistant','Agent text','{}','{}',?,'agent','text',950,'sent')`).run(CID, iso(now-60e3));
    await chatsV2AfterInsert(env, 53, CID, {role:'assistant', sender_type:'agent', content:'Agent text', ts:iso(now-60e3)}, Number(r.lastInsertRowid));
    await insertMsg(53, {role:'assistant', sender_type:'bot', content:'Bot text', ts:iso(now-30e3)});
    let calls=0;
    const d={cwMessages:async(env, c, conv)=>{ calls++; assert.equal(String(conv), '88');
      return [{id:949, message_type:0, content:'hi', status:'sent'}, {id:950, message_type:1, content:'Agent text', status:'read'},
        {id:951, message_type:1, content:'Bot text', status:'delivered'}, {id:952, message_type:1, private:true, content:'note', status:'sent'}]; }};
    const conv=row(53);
    assert.equal(await chatsV2PollStatuses(env, d, CLIENT, CID, conv, now), 2);
    const st=Object.fromEntries(db.prepare(`SELECT content, status FROM lead_messages WHERE lead_id=53 AND role='assistant'`).all().map(x=>[x.content, x.status]));
    assert.deepEqual(st, {'Agent text':'read', 'Bot text':'delivered'});
    assert.equal(row(53).last_message_status, 'delivered');
    assert.equal(await chatsV2PollStatuses(env, d, CLIENT, CID, conv, now+5e3), 0);
    assert.equal(calls, 1);
    db.prepare(`UPDATE lead_messages SET status='read' WHERE lead_id=53`).run();
    assert.equal(await chatsV2PollStatuses(env, d, CLIENT, CID, conv, now+25e3), 0);
    assert.equal(calls, 1, 'nothing pending, so Chatwoot is not asked');
  });
});

describe('list, counts, thread', ()=>{
  beforeEach(async()=>{
    await fresh();
    for(let i=1;i<=7;i++) await insertMsg(i, {role:'user', content:'m'+i, ts:T(`10:0${i}`)});
    db.prepare(`UPDATE conversations SET synced=1`).run();
    db.prepare(`UPDATE conversations SET assignee_email=? WHERE lead_id IN (1,2)`).run(RAHUL);
    db.prepare(`UPDATE conversations SET assignee_email=? WHERE lead_id=3`).run(SHAFNA);
    db.prepare(`UPDATE conversations SET status='resolved', unread_count=0 WHERE lead_id=4`).run();
    db.prepare(`UPDATE conversations SET handover='Yes' WHERE lead_id=5`).run();
    db.prepare(`UPDATE conversations SET pinned=1 WHERE lead_id=1`).run();
    db.prepare(`UPDATE conversations SET labels='Hot', labels_key=',hot,' WHERE lead_id IN (6,2)`).run();
  });
  const owner=chatsV2Access(CLIENT, OWNER), rahul=chatsV2Access(CLIENT, RAHUL);
  test('newest first with pinned on top, keyset paging with no gaps or repeats', async()=>{
    const p1=await chatsV2List(env, CID, owner, {view:'all', limit:3});
    assert.deepEqual(p1.rows.map(r=>r.lead_id), [1, 7, 6, 5]);
    assert.ok(p1.cursor);
    const p2=await chatsV2List(env, CID, owner, {view:'all', limit:3, cursor:p1.cursor});
    assert.deepEqual(p2.rows.map(r=>r.lead_id), [4, 3, 2]);
    assert.equal(p2.cursor, null);
  });
  test('views and filters', async()=>{
    const ids=async q=>(await chatsV2List(env, CID, owner, q)).rows.map(r=>r.lead_id);
    assert.deepEqual(await ids({view:'mine'}), []);
    assert.deepEqual(await ids({view:'unassigned'}), [7, 6, 5]);
    assert.deepEqual(await ids({view:'resolved'}), [4]);
    assert.deepEqual(await ids({view:'needs'}), [5]);
    assert.deepEqual(await ids({view:'all', handler:'human'}), [5]);
    assert.deepEqual(await ids({view:'all', labels:'hot'}), [6, 2]);
    assert.deepEqual(await ids({view:'all', sort:'waiting'}), [1, 2, 3, 5, 6, 7]);
    assert.deepEqual(await ids({view:'unread'}), [1, 7, 6, 5, 3, 2]);
  });
  test('staff see their own and unassigned chats; locked routing hides unassigned', async()=>{
    const ids=async acc=>(await chatsV2List(env, CID, acc, {view:'all'})).rows.map(r=>r.lead_id);
    assert.deepEqual(await ids(rahul), [1, 7, 6, 5, 4, 2]);
    assert.deepEqual(await ids(chatsV2Access({...CLIENT, lead_routing:'{"enabled":true}'}, RAHUL)), [1, 2]);
  });
  test("a chat assigned to you stays visible even on someone else's (Strict) channel", async()=>{
    const before=db.prepare(`SELECT lead_id, inbox_id FROM conversations WHERE lead_id IN (2,5)`).all();
    db.prepare(`UPDATE conversations SET inbox_id='55' WHERE lead_id IN (2,5)`).run();
    try{
      const ids=async (acc, q={view:'all'})=>(await chatsV2List(env, CID, acc, q)).rows.map(r=>r.lead_id);
      // Channel 55 is someone else's: its unassigned chat 5 is hidden, Rahul's own chat 2 is not.
      assert.deepEqual(await ids(chatsV2Access(CLIENT, RAHUL, ['55'])), [1, 7, 6, 4, 2]);
      const shafna=chatsV2Access(CLIENT, SHAFNA, ['55']);
      assert.ok(!(await ids(shafna)).includes(2));
      assert.ok((await ids(chatsV2Access(CLIENT, RAHUL, ['55']), {view:'all', inbox:'55'})).includes(2));
    }finally{ for(const r of before) db.prepare(`UPDATE conversations SET inbox_id=? WHERE lead_id=?`).run(r.inbox_id, r.lead_id); }
  });
  test('counts in one query, scoped like the list', async()=>{
    const c=await chatsV2Counts(env, CID, owner);
    assert.deepEqual({all:c.all, unread:c.unread, needs:c.needs, mine:c.mine, unassigned:c.unassigned, resolved:c.resolved},
      {all:7, unread:6, needs:1, mine:0, unassigned:3, resolved:1});
    const r=await chatsV2Counts(env, CID, rahul);
    assert.equal(r.all, 6);
    assert.equal(r.mine, 2);
  });
  test('travel: category filter, per-category counts, and a category-restricted teammate', async()=>{
    db.prepare(`UPDATE conversations SET service_category='Visa' WHERE lead_id IN (1,6)`).run();
    db.prepare(`UPDATE conversations SET service_category='Air Ticket' WHERE lead_id=2`).run();
    const ids=async (acc, q)=>(await chatsV2List(env, CID, acc, {view:'all', ...q})).rows.map(r=>r.lead_id);
    assert.deepEqual(await ids(owner, {category:'Visa'}), [1, 6]);
    assert.deepEqual(await ids(owner, {category:'__none'}), [7, 5, 4, 3]);
    const c=await chatsV2Counts(env, CID, owner);
    assert.deepEqual(c.by_category, {'Visa':{whatsapp:2, instagram:0}, 'Air Ticket':{whatsapp:1, instagram:0}, '':{whatsapp:3, instagram:0}});
    const travel={...CLIENT, industry:'travel', team_permissions:JSON.stringify({[RAHUL]:{role:'staff', leadCategories:['Visa']}})};
    const visaOnly=chatsV2Access(travel, RAHUL);
    assert.deepEqual(visaOnly.categories, ['Visa']);
    // Visa chats, plus his own chat 2 whatever its category.
    assert.deepEqual(await ids(visaOnly, {}), [1, 6, 2]);
    assert.deepEqual(await ids(chatsV2Access({...travel, team_permissions:JSON.stringify({[RAHUL]:{leadCategories:[]}})}, RAHUL), {}), [1, 2]);
    // Not travel, or no restriction saved: no category scope at all.
    assert.equal(chatsV2Access(CLIENT, RAHUL).categories, undefined);
    assert.equal(chatsV2Access({...travel, team_permissions:'{}'}, RAHUL).categories, undefined);
  });
  test('lead origin: source filter, per-source counts, patch and fallback', async()=>{
    db.prepare(`UPDATE conversations SET created_via='chatwoot'`).run();
    db.prepare(`UPDATE conversations SET created_via='manual' WHERE lead_id IN (2,6)`).run();
    const ids=async q=>(await chatsV2List(env, CID, owner, {view:'all', ...q})).rows.map(r=>r.lead_id);
    assert.deepEqual(await ids({source:'manual'}), [6, 2]);
    const c=await chatsV2Counts(env, CID, owner);
    assert.deepEqual(c.by_source, {chatwoot:{whatsapp:4, instagram:0}, manual:{whatsapp:2, instagram:0}});
    await chatsV2ApplyLeadPatch(env, 3, {CreatedVia:'Lead_Ad'});
    assert.equal(db.prepare('SELECT created_via FROM conversations WHERE lead_id=3').get().created_via, 'lead_ad');
    assert.equal(chatsV2CreatedVia({CreatedVia:'manual', ConversationID:'9'}), 'manual');
    assert.equal(chatsV2CreatedVia({ConversationID:'9'}), 'chatwoot');
    assert.equal(chatsV2CreatedVia({}), '');
  });
  test('lead stage: patch, stage filter and per-stage counts', async()=>{
    await chatsV2ApplyLeadPatch(env, 3, {Stage:'proposal_sent'});
    await chatsV2ApplyLeadPatch(env, 6, {Stage:' lost '});
    assert.equal(db.prepare('SELECT stage FROM conversations WHERE lead_id=3').get().stage, 'proposal_sent');
    const ids=async q=>(await chatsV2List(env, CID, owner, {view:'all', ...q})).rows.map(r=>r.lead_id);
    assert.deepEqual(await ids({stage:'lost'}), [6]);
    assert.equal((await ids({stage:'__none'})).includes(3), false);
    const c=await chatsV2Counts(env, CID, owner);
    assert.equal(c.by_stage.proposal_sent.whatsapp, 1);
    assert.equal(c.by_stage.lost.whatsapp, 1);
    assert.equal(chatsV2FieldsFromLead({Stage:'won'}, null).stage, 'won');
    assert.equal('stage' in chatsV2FieldsFromLead({}, null), false);
    assert.equal(chatsV2FieldsFromLead({Stage:null}, null).stage, 'new'); // no Stage = new, as in the CRM
  });
  test('stage sync copies every chat lead\'s Stage once', async()=>{
    ncLeads=[{Id:1, Stage:'won'}, {Id:2, Stage:'contacted'}, {Id:3, Stage:null}, {Id:999, Stage:'lost'}];
    const n=await chatsV2StageSync(env, deps(), CID);
    assert.equal(n, 3);
    assert.equal(db.prepare('SELECT stage FROM conversations WHERE lead_id=3').get().stage, 'new');
    assert.equal(db.prepare('SELECT stage FROM conversations WHERE lead_id=1').get().stage, 'won');
    assert.equal(db.prepare('SELECT stage FROM conversations WHERE lead_id=2').get().stage, 'contacted');
    assert.ok(db.prepare('SELECT stage_at FROM chat_sync_state WHERE client_id=?').get(CID).stage_at);
    assert.deepEqual(sent.at(-1), {type:'conv', lead_ids:[]});
    assert.equal(await chatsV2StageSync(env, deps(), CID), 0); // nothing changed the second time
  });
  test('travel: the inbox stage is the Status Board status', async()=>{
    assert.equal(chatsV2Board(CLIENT), null);
    const travel={...CLIENT, industry:'travel', flow_json:JSON.stringify({travelStages:[{key:'quote_sent', label:'Quoted', grp:'amber'}, {key:'c_visa', label:'Visa check', grp:'blue'}]})};
    const board=chatsV2Board(travel);
    assert.equal(board.byKey.quote_sent.label, 'Quoted');
    assert.ok(board.byKey.c_visa && board.byKey.booking_closed); // custom stage + defaults kept
    assert.equal(chatsV2BoardStage({stage:'new', travel_status:''}, board), 'new');
    assert.equal(chatsV2BoardStage({stage:'new', travel_status:'c_visa'}, board), 'c_visa');
    assert.equal(chatsV2BoardStage({stage:'won', travel_status:'quote_sent'}, board), 'booking_closed');
    assert.equal(chatsV2BoardStage({stage:'won', travel_status:'travelled'}, board), 'travelled');
    assert.equal(chatsV2BoardStage({stage:'lost', travel_status:''}, board), 'booking_not_done');
    assert.equal(chatsV2BoardStage({stage:'new', travel_status:'gone_key'}, board), 'new');
    const [r]=chatsV2WithBoard([{stage:'new', travel_status:'quote_sent'}], board);
    assert.deepEqual([r.board_stage, r.board_stage_label, r.board_stage_grp], ['quote_sent', 'Quoted', 'amber']);
    // Filter + counts use the same rule, in SQL.
    await chatsV2ApplyLeadPatch(env, 1, {TravelStatus:'quote_sent'});
    await chatsV2ApplyLeadPatch(env, 2, {Stage:'won'});
    const acc={...owner, board};
    const ids=async st=>(await chatsV2List(env, CID, acc, {view:'all', stage:st})).rows.map(r=>r.lead_id);
    assert.deepEqual(await ids('quote_sent'), [1]);
    assert.deepEqual(await ids('booking_closed'), [2]);
    const c=await chatsV2Counts(env, CID, acc);
    assert.equal(c.by_stage.quote_sent.whatsapp, 1);
    assert.equal(c.by_stage.booking_closed.whatsapp, 1);
    assert.ok(c.by_stage.new.whatsapp>=1);
  });
  test('a lead patch carries its category into the inbox', async()=>{
    await chatsV2ApplyLeadPatch(env, 3, {ServiceCategory:'Umrah and Hajj'});
    assert.equal(db.prepare('SELECT service_category FROM conversations WHERE lead_id=3').get().service_category, 'Umrah and Hajj');
    assert.equal(chatsV2FieldsFromLead({ServiceCategory:' Visa '}, null).service_category, 'Visa');
  });
  test('thread pages newest-first and returns oldest → newest', async()=>{
    for(let i=0;i<5;i++) await insertMsg(1, {role:i%2?'assistant':'user', content:'t'+i, ts:T(`11:0${i}`)});
    const a=await chatsV2Thread(env, 1, {limit:4});
    assert.deepEqual(a.messages.map(m=>m.content), ['t1', 't2', 't3', 't4']);
    assert.equal(a.has_more, true);
    const b=await chatsV2Thread(env, 1, {limit:4, before:a.before});
    assert.deepEqual(b.messages.map(m=>m.content), ['m1', 't0']);
    assert.equal(b.has_more, false);
    const c=await chatsV2Thread(env, 1, {after:T('11:02')});
    assert.deepEqual(c.messages.map(m=>m.content), ['t3', 't4']);
  });
  test('the list queries use an index and need no sort pass', ()=>{
    const plan=sql=>db.prepare('EXPLAIN QUERY PLAN '+sql).all(CID).map(r=>r.detail).join(' | ');
    const p=plan(`SELECT * FROM conversations WHERE client_id=? AND pinned=0 AND status<>'snoozed' ORDER BY last_message_at DESC, lead_id DESC LIMIT 31`);
    assert.match(p, /USING INDEX ix_conv_recent/);
    assert.doesNotMatch(p, /TEMP B-TREE/);
    const t=db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM lead_messages WHERE lead_id=? ORDER BY ts DESC, id DESC LIMIT 31`).all(1).map(r=>r.detail).join(' | ');
    assert.match(t, /idx_lm_(lead_ts|dedup)/);
  });
});

describe('actions', ()=>{
  beforeEach(async()=>{
    await fresh();
    for(let i=1;i<=3;i++) await insertMsg(i, {role:'user', content:'m'+i, ts:T(`10:0${i}`)});
    sent=[];
  });
  const P={cid:String(CID), email:OWNER};
  test('bulk resolve: NocoDB first, one event per chat, one broadcast', async()=>{
    const out=await chatsV2Act(env, deps(), P, CLIENT, chatsV2Access(CLIENT, OWNER), {op:'resolve', ids:[1,2]});
    assert.deepEqual(ncPatches, [{Id:1, ConvResolved:'Yes'}, {Id:2, ConvResolved:'Yes'}]);
    assert.equal(row(1).status, 'resolved');
    assert.equal(row(3).status, 'open');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].lead_ids, [1, 2]);
    const ev=db.prepare(`SELECT * FROM lead_messages WHERE lead_id=1 AND kind='event'`).get();
    assert.equal(ev.content, 'Resolved by boss');
    assert.equal(out.events[1].meta.type, 'resolved');
    // events don't count as unread or move the preview
    assert.equal(row(1).last_message_preview, 'm1');
  });
  test('assign writes Owner and checks the teammate; staff can only take a chat themselves', async()=>{
    const told=[];
    await chatsV2Act(env, {...deps(), onAssigned:async(env, c, cid, items, by)=>{ told.push({cid, items, by}); }}, P, CLIENT, chatsV2Access(CLIENT, OWNER), {op:'assign', ids:[1], args:{email:'Shafna@acme.com'}});
    assert.equal(row(1).assignee_email, SHAFNA);
    // The new owner is told (live alert + email), once, with who gave it to them.
    assert.equal(told.length, 1);
    assert.equal(told[0].by, OWNER);
    assert.deepEqual(told[0].items.map(i=>[i.lead_id, i.to]), [[1, SHAFNA]]);
    await chatsV2Act(env, {...deps(), onAssigned:async()=>{ told.push('again'); }}, P, CLIENT, chatsV2Access(CLIENT, OWNER), {op:'assign', ids:[1], args:{email:SHAFNA}});
    assert.equal(told.length, 1, 'no alert when the owner did not change');
    assert.deepEqual(ncPatches.at(-1), {Id:1, Owner:SHAFNA});
    assert.match(db.prepare(`SELECT content FROM lead_messages WHERE kind='event'`).get().content, /Assigned to Shafna by boss/);
    await assert.rejects(chatsV2Act(env, deps(), P, CLIENT, chatsV2Access(CLIENT, OWNER), {op:'assign', ids:[1], args:{email:'stranger@x.com'}}), /Not a teammate/);
    const rahul=chatsV2Access(CLIENT, RAHUL);
    await assert.rejects(chatsV2Act(env, deps(), {cid:String(CID), email:RAHUL}, CLIENT, rahul, {op:'assign', ids:[2], args:{email:SHAFNA}}), /Only an admin/);
    await chatsV2Act(env, deps(), {cid:String(CID), email:RAHUL}, CLIENT, rahul, {op:'assign', ids:[2], args:{email:RAHUL}});
    assert.equal(row(2).assignee_email, RAHUL);
    // chat 1 is Shafna's now: invisible to Rahul
    await assert.rejects(chatsV2Act(env, deps(), {cid:String(CID), email:RAHUL}, CLIENT, rahul, {op:'resolve', ids:[1]}), /not found/);
  });
  test('snooze needs a future time; labels add/remove; handler goes through the handover hook', async()=>{
    const owner=chatsV2Access(CLIENT, OWNER);
    await assert.rejects(chatsV2Act(env, deps(), P, CLIENT, owner, {op:'snooze', ids:[1], args:{until:'2000-01-01'}}), /future/);
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'snooze', ids:[1], args:{until:'2099-01-01T09:00:00Z'}});
    assert.equal(row(1).status, 'snoozed');
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'label_add', ids:[2], args:{label:'Hot'}});
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'label_add', ids:[2], args:{label:'hot'}});
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'label_add', ids:[2], args:{label:'Kerala'}});
    assert.equal(row(2).labels, 'Hot, Kerala');
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'label_remove', ids:[2], args:{label:'HOT'}});
    assert.equal(row(2).labels, 'Kerala');
    assert.deepEqual(ncPatches.at(-1), {Id:2, Tags:'Kerala'});
    // A label change reaches the purchase-label hook (worker.js capiPurchaseFromLabels) with the new Tags.
    const seen=[];
    await chatsV2Act(env, {...deps(), afterLeadPatches:async(e, cid, patches)=>{ seen.push([cid, patches]); }}, P, CLIENT, owner, {op:'label_add', ids:[2], args:{label:'Order placed'}});
    assert.deepEqual(seen, [[CID, [{Id:2, Tags:'Kerala, Order placed'}]]]);
    // …and only the tags that are new reach the KMC stage hook; its failure never fails the tag.
    const added=[], tag=(op, args)=>chatsV2Act(env, {...deps(), afterTagsAdded:async(e, c, r)=>{ added.push(...r); throw new Error('stage'); }}, P, CLIENT, owner, {op, ids:[2], args});
    await tag('label_add', {label:'No Answer'}); await tag('label_add', {label:'no answer'}); await tag('labels', {labels:['Kerala','Order placed','No Answer','Interested']}); await tag('label_remove', {label:'Interested'}); await tag('label_remove', {label:'No Answer'});
    assert.deepEqual(added, [{id:2, added:['No Answer']}, {id:2, added:['Interested']}]); assert.equal(row(2).labels, 'Kerala, Order placed');
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'handler', ids:[3], args:{mode:'human'}});
    assert.equal(row(3).handover, 'Yes');
    assert.equal(row(3).handover_by, OWNER);
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'mark_read', ids:[3]});
    assert.equal(row(3).unread_count, 0);
    await chatsV2Act(env, deps(), P, CLIENT, owner, {op:'mark_unread', ids:[3]});
    assert.equal(row(3).unread_count, 1);
  });
});

describe('sync and routes', ()=>{
  beforeEach(()=>fresh());
  test('backfill creates rows from NocoDB leads, preview from D1 or ConvHistory', async()=>{
    db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (11, ?, 'user', 'from d1', ?)`).run(CID, T('09:00'));
    ncLeads=[
      {Id:11, Name:'Asha', Phone:'919', Owner:RAHUL, LastMsgAt:T('09:00'), ConvHistory:'[]'},
      {Id:12, Name:'Binu', LastMsgAt:T('08:00'), ConvHistory:JSON.stringify([{role:'assistant', content:'**Hi** there'}]), ConvResolved:'Yes'},
      {Id:13, Name:'No chat', LastMsgAt:T('07:00'), ConvHistory:'[]'},
    ];
    assert.equal(await chatsV2Backfill(env, deps(), CID), 2);
    assert.equal(row(11).last_message_preview, 'from d1');
    assert.equal(row(11).assignee_email, RAHUL);
    assert.equal(row(11).unread_count, 0);
    assert.equal(row(12).last_message_preview, '**Hi** there');
    assert.equal(row(12).status, 'resolved');
    assert.equal(row(13), undefined);
  });
  test('reconcile fixes drifted rows and pushes them', async()=>{
    await insertMsg(21, {role:'user', content:'hi', ts:T('10:00')});
    sent=[];
    ncLeads=[{Id:21, Name:'Chitra', Owner:SHAFNA, Handover:'Yes', LastMsgAt:T('10:00')}];
    assert.equal(await chatsV2Reconcile(env, deps(), CID), 1);
    assert.equal(row(21).name, 'Chitra');
    assert.equal(row(21).synced, 1);
    assert.deepEqual(sent[0], {type:'conv', lead_ids:[21]});
    assert.equal(await chatsV2Reconcile(env, deps(), CID), 0);
  });
  test('thread answers with D1 messages at once; the Chatwoot history import runs behind it', async()=>{
    await insertMsg(41, {role:'user', content:'old hello', ts:T('09:00')});
    let release, imported=false;
    const gate=new Promise(r=>{ release=r; });
    const waits=[];
    const ctx={waitUntil:p=>{ waits.push(p); }};
    const d={...deps(), historyWaitMs:50, importHistory:async(env, c, cid, lead, cx, opts)=>{
      assert.equal(opts?.wait, 0);
      await gate;
      db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (41, ?, 'user', 'from chatwoot', ?)`).run(CID, T('08:00'));
      imported=true; return {added:1};
    }};
    sent=[];
    const req=new Request('https://w/chats/v2/thread?lead_id=41', {headers:{Authorization:'Bearer owner'}});
    const t0=Date.now();
    const r=await chatsV2HandleRoute(req, env, d, new URL(req.url), ctx);
    const data=await r.json();
    assert.ok(Date.now()-t0<1000, 'did not wait for the import');
    assert.equal(imported, false);
    assert.deepEqual(data.messages.map(m=>m.content), ['old hello']);
    release(); await Promise.all(waits);
    assert.equal(imported, true);
    assert.deepEqual(sent.at(-1), {type:'conv', lead_ids:[41]});
  });
  test('a thread with nothing in D1 yet waits a little for the history import', async()=>{
    db.prepare(`INSERT INTO conversations (lead_id, client_id, status, synced, last_message_at, updated_at) VALUES (42, ?, 'open', 1, ?, ?)`).run(CID, T('08:00'), T('08:00'));
    const ctx={waitUntil:()=>{}};
    const d={...deps(), historyWaitMs:2000, importHistory:async()=>{
      db.prepare(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES (42, ?, 'user', 'first ever', ?)`).run(CID, T('08:00'));
      return {added:1};
    }};
    const req=new Request('https://w/chats/v2/thread?lead_id=42', {headers:{Authorization:'Bearer owner'}});
    const data=await (await chatsV2HandleRoute(req, env, d, new URL(req.url), ctx)).json();
    assert.deepEqual(data.messages.map(m=>m.content), ['first ever']);
  });
  test('a list call fills in the stage of the chats it returns', async()=>{
    await insertMsg(51, {role:'user', content:'hi', ts:T('10:00')});
    await insertMsg(52, {role:'user', content:'hi', ts:T('10:01')});
    db.prepare(`UPDATE conversations SET synced=1`).run();
    db.prepare(`INSERT INTO chat_sync_state (client_id, backfilled_at, reconciled_at, stage_ver) VALUES (?,?,?,'3') ON CONFLICT(client_id) DO UPDATE SET backfilled_at=excluded.backfilled_at, reconciled_at=excluded.reconciled_at, stage_ver='3', stage_offset=NULL`).run(CID, T('10:00'), new Date().toISOString());
    ncLeads=[{Id:51, Stage:'proposal_sent', TravelStatus:'quote_sent'}, {Id:52, Stage:null}];
    const list=async(client=CLIENT)=>{ const req=new Request('https://w/chats/v2/list?view=all', {headers:{Authorization:'Bearer owner'}}); return (await (await chatsV2HandleRoute(req, env, deps(client), new URL(req.url))).json()).rows; };
    const rows=await list();
    const by=id=>rows.find(r=>r.lead_id===id);
    assert.equal(by(51).stage, 'proposal_sent');
    assert.equal(by(52).stage, 'new');
    assert.equal(db.prepare('SELECT stage FROM conversations WHERE lead_id=52').get().stage, 'new');
    // Travel account: the board status rides on each row.
    db.prepare(`UPDATE conversations SET stage='' WHERE lead_id=51`).run();
    const trows=await list({...CLIENT, industry:'travel'});
    const t51=trows.find(r=>r.lead_id===51);
    assert.deepEqual([t51.travel_status, t51.board_stage, t51.board_stage_label], ['quote_sent', 'quote_sent', 'Quote sent']);
  });
  test('the stage pass runs in resumable steps', async()=>{
    const page=n=>Array.from({length:100}, (_, i)=>({Id:1000+n*100+i, Stage:'won'}));
    let calls=0;
    const d={...deps(), ncFetch:async(env, path)=>{ const off=Number(new URL('https://x/'+path).searchParams.get('offset')); calls++;
      return new Response(JSON.stringify({list:off<500?page(off/100):[], pageInfo:{isLastPage:off>=400}})); }};
    await chatsV2StageSync(env, d, CID);
    assert.equal(db.prepare('SELECT stage_offset FROM chat_sync_state WHERE client_id=?').get(CID).stage_offset, 200);
    await chatsV2StageSync(env, d, CID); await chatsV2StageSync(env, d, CID);
    const st=db.prepare('SELECT stage_offset, stage_ver, stage_at FROM chat_sync_state WHERE client_id=?').get(CID);
    assert.equal(st.stage_offset, null); assert.equal(st.stage_ver, '3'); assert.ok(st.stage_at);
    assert.equal(calls, 5);
    assert.equal(await chatsV2StageSync(env, d, CID), 0); assert.equal(calls, 5); // finished: no more NocoDB calls
  });
  test('routes: auth, bootstrap version, list, thread scoping, canned', async()=>{
    ncLeads=[];
    const call=async(path, {method='GET', who='owner', body}={})=>{
      const req=new Request('https://w'+path, {method, headers:{Authorization:'Bearer '+who, 'Content-Type':'application/json'}, body:body?JSON.stringify(body):undefined});
      const r=await chatsV2HandleRoute(req, env, deps(), new URL(req.url));
      return {status:r.status, data:await r.json()};
    };
    assert.equal((await call('/chats/v2/list', {who:'nobody'})).status, 401);
    await insertMsg(31, {role:'user', content:'hello', ts:T('10:00')});
    await insertMsg(32, {role:'user', content:'yo', ts:T('10:01')});
    db.prepare(`UPDATE conversations SET synced=1, assignee_email=? WHERE lead_id=32`).run(SHAFNA);
    const b=await call('/chats/v2/bootstrap');
    assert.equal(b.data.agents.length, 3);
    assert.equal(b.data.settings.sla_warn_min, 15);
    assert.equal((await call('/chats/v2/bootstrap?v='+b.data.version)).data.unchanged, true);
    const l=await call('/chats/v2/list?view=all');
    assert.deepEqual(l.data.rows.map(r=>r.lead_id), [32, 31]);
    assert.equal((await call('/chats/v2/thread?lead_id=32', {who:'rahul'})).status, 404);
    const t=await call('/chats/v2/thread?lead_id=31', {who:'rahul'});
    assert.equal(t.data.messages[0].content, 'hello');
    assert.equal((await call('/chats/v2/canned', {method:'POST', body:{shortcut:'/Price List', body:'Hi {{name}}'}})).status, 200);
    const b2=await call('/chats/v2/bootstrap');
    assert.deepEqual(b2.data.canned.map(x=>x.shortcut), ['price-list']);
    assert.notEqual(b2.data.version, b.data.version);
    assert.equal(b2.data.travel, false);
    assert.deepEqual(b2.data.categories_custom, []);
    // Travel: the account's custom Service Categories ride along with the bootstrap.
    const travel={...CLIENT, industry:'travel', lead_categories_custom:JSON.stringify([' Cruise ', 'Cruise', '', 'Holiday Homes'])};
    const req=new Request('https://w/chats/v2/bootstrap', {headers:{Authorization:'Bearer owner'}});
    const tb=await (await chatsV2HandleRoute(req, env, deps(travel), new URL(req.url))).json();
    assert.equal(tb.travel, true);
    assert.deepEqual(tb.categories_custom, ['Cruise', 'Holiday Homes']);
    const s=await call('/chats/v2/search?q=yo', {who:'rahul'});
    assert.deepEqual(s.data.rows.map(r=>r.lead_id), []);
    assert.deepEqual((await call('/chats/v2/search?q=hel')).data.rows.map(r=>r.lead_id), [31]);
  });
  test('bootstrap never waits long on a slow Chatwoot: stored numbers now, the live call in the background', async()=>{
    const waits=[], ctx={waitUntil:p=>waits.push(p)};
    let release; const slow=new Promise(r=>{ release=r; });
    const d={...deps(), inboxes:()=>slow.then(()=>[{id:'9', name:'Main', phone_number:'+971500000000'}]),
      // async, from the last saved Chatwoot directory: a removed number keeps active:false.
      inboxesQuick:async()=>[{id:'9', name:'', phone_number:'+971500000000', active:true}, {id:'5', name:'', phone_number:'+971500000005', active:false}]};
    const req=new Request('https://w/chats/v2/bootstrap', {headers:{Authorization:'Bearer owner'}});
    const t0=Date.now();
    const data=await (await chatsV2HandleRoute(req, env, d, new URL(req.url), ctx)).json();
    assert.ok(Date.now()-t0<INBOXES_WAIT_MS+800, 'answered without waiting for Chatwoot');
    assert.deepEqual(data.inboxes.map(i=>[i.id, i.active]), [['9', true], ['5', false]]);
    assert.ok(waits.length>=1, 'the live call keeps running in the background');
    release(); await Promise.all(waits);
    // A quick Chatwoot is used as before.
    const fast={...deps(), inboxes:async()=>[{id:'9', name:'Main', phone_number:'+971500000000'}]};
    const req2=new Request('https://w/chats/v2/bootstrap', {headers:{Authorization:'Bearer owner'}});
    const data2=await (await chatsV2HandleRoute(req2, env, fast, new URL(req2.url), ctx)).json();
    assert.equal(data2.inboxes[0].name, 'Main');
  });
});

describe('AI assist', ()=>{
  beforeEach(()=>fresh());
  const aiDeps=(answers)=>{ const log=[]; return {...deps(), log, ai:async(env, c, sys, user)=>{ log.push({sys, user}); return answers.shift()??null; }}; };
  const owner=chatsV2Access(CLIENT, OWNER);
  test('rewrite keeps WhatsApp formatting and refuses empty text', async()=>{
    const d=aiDeps(['"**Sure!** We can deliver tomorrow."']);
    assert.deepEqual(await chatsV2Ai(env, d, CLIENT, owner, {op:'rewrite', mode:'friendlier', text:'we deliver tomorrow'}), {text:'*Sure!* We can deliver tomorrow.'});
    assert.match(d.log[0].sys, /warmer and friendlier/);
    await assert.rejects(chatsV2Ai(env, d, CLIENT, owner, {op:'rewrite', text:'  '}), /Nothing to rewrite/);
  });
  test('suggestions read the transcript, parse JSON or lines, and are cached per last message', async()=>{
    await insertMsg(1, {role:'user', content:'Do you deliver to Kochi?', ts:T('10:00')});
    const d=aiDeps(['["Yes, we deliver to Kochi.","Could you share your pincode?","Delivery takes 2 days."]']);
    const a=await chatsV2Ai(env, d, CLIENT, owner, {op:'suggest', lead_id:1});
    assert.equal(a.suggestions.length, 3);
    assert.match(d.log[0].user, /Customer: Do you deliver to Kochi\?/);
    const b=await chatsV2Ai(env, d, CLIENT, owner, {op:'suggest', lead_id:1});
    assert.deepEqual(b, a);
    assert.equal(d.log.length, 1);
    await insertMsg(1, {role:'user', content:'?', ts:T('10:05')});
    d.ai=async()=>'1. Yes\n2. Sure thing\n- Let me check';
    assert.deepEqual((await chatsV2Ai(env, d, CLIENT, owner, {op:'suggest', lead_id:1})).suggestions, ['Yes', 'Sure thing', 'Let me check']);
    const rahul=chatsV2Access(CLIENT, RAHUL);
    db.prepare(`UPDATE conversations SET assignee_email=? WHERE lead_id=1`).run(SHAFNA);
    await assert.rejects(chatsV2Ai(env, d, CLIENT, rahul, {op:'suggest', lead_id:1}), /not found/);
  });
  test('translate caches by message id', async()=>{
    const d=aiDeps(['Is it available?']);
    assert.deepEqual(await chatsV2Ai(env, d, CLIENT, owner, {op:'translate', target:'en', text:'ithu available aano?', message_id:5}), {text:'Is it available?'});
    assert.deepEqual(await chatsV2Ai(env, d, CLIENT, owner, {op:'translate', target:'en', text:'ithu available aano?', message_id:5}), {text:'Is it available?'});
    assert.equal(d.log.length, 1);
  });
});

describe('advanced filters, scheduling, block, transcript, macros', ()=>{
  beforeEach(()=>fresh());
  const owner=chatsV2Access(CLIENT, OWNER);
  const call=async(d, path, {method='GET', body, who='owner'}={})=>{
    const req=new Request('https://w'+path, {method, headers:{Authorization:'Bearer '+who, 'Content-Type':'application/json'}, body:body?JSON.stringify(body):undefined});
    const r=await chatsV2HandleRoute(req, env, d, new URL(req.url));
    return {status:r.status, data:await r.json()};
  };
  test('filters compile from a whitelist and narrow the list', async()=>{
    assert.throws(()=>chatsV2CompileFilter({all:[{f:'name; DROP TABLE x', op:'eq', v:1}]}, owner), /Unsupported/);
    const now=Date.parse(T('12:00'));
    // 1: hot, Shafna, 30 min old · 2: hot, Shafna, 4h old · 3: not hot, 4h old
    await insertMsg(1, {role:'user', content:'x', ts:T('11:30')});
    await insertMsg(2, {role:'user', content:'x', ts:T('08:00')});
    await insertMsg(3, {role:'user', content:'x', ts:T('08:00')});
    db.prepare(`UPDATE conversations SET synced=1`).run();
    db.prepare(`UPDATE conversations SET labels_key=',hot,', assignee_email=? WHERE lead_id IN (1,2)`).run(SHAFNA);
    const f={all:[{f:'label', op:'has', v:'Hot'}, {f:'assignee', op:'eq', v:SHAFNA}, {f:'last_message_age', op:'gt', v:2}]};
    const c=chatsV2CompileFilter(f, owner, now);
    const ids=db.prepare(`SELECT lead_id FROM conversations WHERE client_id=?${c.sql} ORDER BY lead_id`).all(CID, ...c.vals).map(r=>r.lead_id);
    assert.deepEqual(ids, [2]);
    const l=await chatsV2List(env, CID, owner, {view:'all', filter:JSON.stringify({all:[{f:'label', op:'has', v:'hot'}]})});
    assert.deepEqual(l.rows.map(r=>r.lead_id).sort(), [1, 2]);
  });
  test('saved views and macros come back in bootstrap; bad macros are rejected', async()=>{
    const d=deps();
    assert.equal((await call(d, '/chats/v2/views', {method:'POST', body:{name:'Hot leads Kerala', filter:{all:[{f:'label', op:'has', v:'Hot'}]}, shared:true}})).status, 200);
    assert.equal((await call(d, '/chats/v2/views', {method:'POST', body:{name:'x', filter:{all:[{f:'evil', op:'eq'}]}}})).status, 400);
    assert.equal((await call(d, '/chats/v2/macros', {method:'POST', body:{name:'Hot lead', ops:[{op:'label_add', args:{label:'Hot'}}, {op:'assign', args:{email:SHAFNA}}, {op:'drop_db'}]}})).status, 200);
    assert.equal((await call(d, '/chats/v2/macros', {method:'POST', body:{name:'Empty', ops:[{op:'nope'}]}})).status, 400);
    const b=(await call(d, '/chats/v2/bootstrap')).data;
    assert.equal(b.views[0].name, 'Hot leads Kerala');
    assert.deepEqual(b.macros[0].ops.map(o=>o.op), ['label_add', 'assign']);
    const rahulView=(await call(d, '/chats/v2/bootstrap', {who:'rahul'})).data.views;
    assert.equal(rahulView.length, 1); // shared
  });
  test('scheduled messages send when due, or fail with a reason outside the 24h window', async()=>{
    const sentTexts=[];
    const d={...deps(), sendText:async(env, c, payload, body)=>{ sentTexts.push(body); }};
    const now=Date.now();
    await insertMsg(1, {role:'user', content:'hi', ts:new Date(now-3600e3).toISOString()});
    await insertMsg(2, {role:'user', content:'old', ts:new Date(now-30*3600e3).toISOString()});
    db.prepare(`UPDATE conversations SET conv_id='55', channel='whatsapp'`).run();
    assert.equal((await call(d, '/chats/v2/schedule', {method:'POST', body:{lead_id:1, text:'See you at 9', send_at:new Date(now+10*60e3).toISOString()}})).status, 200);
    assert.equal((await call(d, '/chats/v2/schedule', {method:'POST', body:{lead_id:1, text:'x', send_at:new Date(now-60e3).toISOString()}})).status, 400);
    await call(d, '/chats/v2/schedule', {method:'POST', body:{lead_id:2, text:'Following up', send_at:new Date(now+5*60e3).toISOString()}});
    assert.equal(await chatsV2RunScheduled(env, d, now), 0); // nothing due yet
    assert.equal(await chatsV2RunScheduled(env, d, now+20*60e3), 1);
    assert.deepEqual(sentTexts.map(x=>x.text), ['See you at 9']);
    const failed=db.prepare(`SELECT status, error FROM chat_scheduled WHERE lead_id=2`).get();
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /24-hour window/);
    assert.match(db.prepare(`SELECT content FROM lead_messages WHERE lead_id=2 AND kind='event'`).get().content, /not sent/);
    assert.equal(await chatsV2RunScheduled(env, d, now+40*60e3), 0); // never twice
  });
  test('block goes to Meta first, then marks the lead; transcript email needs an address', async()=>{
    await insertMsg(1, {role:'user', content:'spam', ts:T('10:00')});
    db.prepare(`UPDATE conversations SET phone='919800000001'`).run();
    const blocked=[];
    const d={...deps(), waBlock:async(env, c, phone, inbox, block)=>{ blocked.push([phone, block]); return {ok:true}; },
      sendEmail:async(env, to, subject, html)=>{ blocked.push([to, subject, html]); return {ok:true}; }};
    assert.equal((await call(d, '/chats/v2/block', {method:'POST', body:{lead_id:1}})).status, 200);
    assert.deepEqual(blocked[0], ['919800000001', true]);
    assert.deepEqual(ncPatches.at(-1), {Id:1, Blocked:'Yes', OptOut:'Yes'});
    const fail={...d, waBlock:async()=>({ok:false, error:'no creds'})};
    assert.equal((await call(fail, '/chats/v2/block', {method:'POST', body:{lead_id:1}})).data.error, 'no creds');
    assert.equal((await call(d, '/chats/v2/email-transcript', {method:'POST', body:{lead_id:1, to:'nope'}})).status, 400);
    assert.equal((await call(d, '/chats/v2/email-transcript', {method:'POST', body:{lead_id:1, to:'boss@acme.com'}})).status, 200);
    assert.match(blocked.at(-1)[2], /spam/);
  });
});

describe('internal notes', ()=>{
  beforeEach(()=>fresh());
  // A NocoDB stand-in holding one lead record, changed by PATCH like the real table.
  function notesDeps(lead){
    const store={...lead};
    return {store, deps:{...deps(), ncFetch:async(env, path, opts={})=>{
      if(opts.method==='PATCH'){ for(const x of [].concat(opts.body)) if(Number(x.Id)===Number(store.Id)) Object.assign(store, x); ncPatches.push(...[].concat(opts.body)); return new Response('{}'); }
      if(new RegExp(`/records/${store.Id}(\\?|$)`).test(path)) return new Response(JSON.stringify(store));
      return new Response('{}', {status:404});
    }}};
  }
  const call=async(d, path, {method='GET', who='owner', body}={})=>{
    const req=new Request('https://w'+path, {method, headers:{Authorization:'Bearer '+who, 'Content-Type':'application/json'}, body:body?JSON.stringify(body):undefined});
    const r=await chatsV2HandleRoute(req, env, d, new URL(req.url));
    return {status:r.status, data:await r.json()};
  };
  test('a note is added to the stored list (a teammate\'s newer note is kept) and pushed to open pages', async()=>{
    const {store, deps:d}=notesDeps({Id:51, ClientId:String(CID), Owner:'', NotesList:'[]'});
    // Since this browser loaded the chat, a teammate added a note from the CRM.
    store.NotesList=JSON.stringify([{text:'Prefers calls after 6pm', ts:'2026-11-06T09:00:00.000Z', author:SHAFNA}]);
    sent=[];
    const r=await call(d, '/chats/v2/note', {method:'POST', body:{lead_id:51, text:'Quoted AED 3,200 for Baku'}});
    assert.equal(r.status, 200);
    const saved=JSON.parse(store.NotesList);
    assert.deepEqual(saved.map(n=>n.text), ['Quoted AED 3,200 for Baku', 'Prefers calls after 6pm']);
    assert.equal(saved[0].author, OWNER);
    assert.deepEqual(r.data.notes.map(n=>n.text), ['Prefers calls after 6pm', 'Quoted AED 3,200 for Baku']); // oldest → newest
    assert.equal(sent.at(-1).type, 'note');
    assert.equal(sent.at(-1).lead_id, 51);
    assert.equal(sent.at(-1).note.text, 'Quoted AED 3,200 for Baku');
    const g=await call(d, '/chats/v2/notes?lead_id=51');
    assert.equal(g.data.notes.length, 2);
  });
  test('a staff member can add a note to a chat they can see, not to someone else\'s', async()=>{
    const mine=notesDeps({Id:52, ClientId:String(CID), Owner:RAHUL, NotesList:''});
    assert.equal((await call(mine.deps, '/chats/v2/note', {method:'POST', who:'rahul', body:{lead_id:52, text:'Called, no answer'}})).status, 200);
    assert.equal(JSON.parse(mine.store.NotesList)[0].author, RAHUL);
    const theirs=notesDeps({Id:53, ClientId:String(CID), Owner:SHAFNA, NotesList:''});
    assert.equal((await call(theirs.deps, '/chats/v2/note', {method:'POST', who:'rahul', body:{lead_id:53, text:'x'}})).status, 404);
    assert.equal((await call(theirs.deps, '/chats/v2/notes?lead_id=53', {who:'rahul'})).status, 404);
    const other=notesDeps({Id:54, ClientId:'999', Owner:'', NotesList:''});
    assert.equal((await call(other.deps, '/chats/v2/note', {method:'POST', body:{lead_id:54, text:'x'}})).status, 404);
  });
  test('a note that does not stick is reported, and an empty note is refused', async()=>{
    const {deps:d}=notesDeps({Id:55, ClientId:String(CID), Owner:'', NotesList:'[]'});
    const broken={...d, ncFetch:async(env, path, opts={})=>opts.method==='PATCH'?new Response('{}'):d.ncFetch(env, path, opts)};
    const r=await call(broken, '/chats/v2/note', {method:'POST', body:{lead_id:55, text:'lost?'}});
    assert.equal(r.status, 502);
    assert.match(r.data.error, /could not be saved/);
    assert.equal((await call(d, '/chats/v2/note', {method:'POST', body:{lead_id:55, text:'   '}})).status, 400);
  });
  test('two notes saved at once: the one overwritten by the other is merged back in, not lost', async()=>{
    const {store, deps:d}=notesDeps({Id:57, ClientId:String(CID), Owner:'', NotesList:'[]'});
    let raced=false;
    // The first write lands, then a teammate's save (made from the old list) overwrites it.
    const racing={...d, ncFetch:async(env, path, opts={})=>{
      const r=await d.ncFetch(env, path, opts);
      if(opts.method==='PATCH'&&!raced){ raced=true; store.NotesList=JSON.stringify([{text:'teammate note', ts:'2026-11-06T09:00:00.000Z'}]); }
      return r;
    }};
    const r=await call(racing, '/chats/v2/note', {method:'POST', body:{lead_id:57, text:'my note'}});
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(store.NotesList).map(n=>n.text), ['my note', 'teammate note']);
  });
  test('the lead\'s owner can note on it even when the chat row still shows someone else', async()=>{
    db.prepare(`INSERT INTO conversations (lead_id, client_id, status, synced, assignee_email, last_message_at, updated_at) VALUES (58, ?, 'open', 1, ?, ?, ?)`).run(CID, SHAFNA, T('08:00'), T('08:00'));
    const {store, deps:d}=notesDeps({Id:58, ClientId:String(CID), Owner:RAHUL, NotesList:''});
    assert.equal((await call(d, '/chats/v2/note', {method:'POST', who:'rahul', body:{lead_id:58, text:'Claimed and called'}})).status, 200);
    assert.equal(JSON.parse(store.NotesList)[0].text, 'Claimed and called');
  });
  test('old free-text notes are kept when a new note is added', async()=>{
    const {store, deps:d}=notesDeps({Id:59, ClientId:String(CID), Owner:'', NotesList:'met at expo\n---\n[{"text":"x"}]'});
    assert.equal((await call(d, '/chats/v2/note', {method:'POST', body:{lead_id:59, text:'follow up'}})).status, 200);
    const saved=JSON.parse(store.NotesList);
    assert.equal(saved[0].text, 'follow up');
    assert.match(saved[1].text, /met at expo/);
  });
  test('notes written newest-first (CRM) or oldest-first (old Chats) read back in time order', ()=>{
    const mixed=JSON.stringify([{text:'c', ts:'2026-11-03'}, {text:'a', ts:'2026-11-01'}, 'plain old note', {text:'b', ts:'2026-11-02'}]);
    assert.deepEqual(chatsV2NotesSorted(mixed).map(n=>n.text), ['plain old note', 'a', 'b', 'c']);
    assert.deepEqual(chatsV2NotesSorted('not json'), []);
  });
});
