// lead-merge.js + leads-d1.js ldFindByPhoneTail / ldRemoveLead: Chats listed some customers twice
// (2026-12-10). D1 = node:sqlite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { lmPhoneKey, lmPickPrimary, lmGroups, lmMergeFields, lmMergeClient, lmFindDuplicates } from './lead-merge.js';
import { ldFindByPhoneTail, ldRemoveLead, ldIngest, ldCreateLocal, ldEnsure, ldResetCaches } from './leads-d1.js';

function d1(db){
  const prepare=(sql)=>{ let args=[]; const st={
    bind(...a){ args=a.map(v=>v===undefined?null:v); return st; },
    async run(){ const r=db.prepare(sql).run(...args); return {meta:{changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid)}}; },
    async all(){ return {results:db.prepare(sql).all(...args)}; },
    async first(){ return db.prepare(sql).get(...args)||null; } }; return st; };
  return {prepare, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.run()); return out; }};
}

test('phone key, kept lead and groups', ()=>{
  assert.equal(lmPhoneKey('+91 97442 50000'), '9744250000');
  assert.equal(lmPhoneKey('919744250000'), '9744250000');
  assert.equal(lmPhoneKey('ig:17840012345'), '');
  assert.equal(lmPhoneKey('123'), '');
  assert.equal(lmPickPrimary([10000618, 42, 77]), 42, 'the older NocoDB lead');
  assert.equal(lmPickPrimary([10000619, 10000618]), 10000618, 'else the oldest');
  assert.deepEqual(lmGroups([{id:42, phone:'+91 97442 50000'}, {id:10000618, phone:'919744250000'}, {id:42, phone:'919744250000'}, {id:5, phone:'919800000005'}]),
    [{key:'9744250000', primary:42, dups:[10000618]}]);
});

test('merge rules: empty fields filled, tags / notes / calls / history combined, further stage and handover kept', ()=>{
  const p={Id:42, ClientId:'7', Name:'Anakha Hari', Email:'', Owner:'', Stage:'new', Tags:'Price Query', Handover:'No',
    NotesList:JSON.stringify([{text:'a', ts:'2026-12-01T10:00:00Z'}]), CallLog:'', ConvHistory:JSON.stringify([{role:'user', content:'hi', ts:'2026-12-01T10:00:00Z'}])};
  const d={Id:10000618, ClientId:'7', Name:'Anakha', Email:'a@x.com', Owner:'vv@x.com', Stage:'Dates Confirmed', Tags:'Dates Confirmed, price query', Handover:'Yes',
    NotesList:JSON.stringify([{text:'b', ts:'2026-12-09T10:00:00Z'}]), CallLog:JSON.stringify([{outcome:'Answered', at:'2026-12-09T11:00:00Z', by:'vv@x.com'}]),
    ConvHistory:JSON.stringify([{role:'user', content:'hi', ts:'2026-12-01T10:00:30Z'}, {role:'user', content:'4 adults + 2 kids', ts:'2026-12-10T09:58:00Z'}]), Phone:'919744250000'};
  const m=lmMergeFields(p, d);
  assert.equal(m.Name, undefined, 'the kept lead\'s own name stays');
  assert.equal(m.Email, 'a@x.com');
  assert.equal(m.Owner, 'vv@x.com');
  assert.equal(m.Stage, 'Dates Confirmed');
  assert.equal(m.Handover, 'Yes');
  assert.equal(m.Tags, 'Price Query, Dates Confirmed');
  assert.equal(m.Phone, undefined);
  assert.deepEqual(JSON.parse(m.NotesList).map(n=>n.text), ['b', 'a']);
  assert.equal(JSON.parse(m.CallLog).length, 1);
  assert.deepEqual(JSON.parse(m.ConvHistory).map(h=>h.content), ['hi', '4 adults + 2 kids'], 'the same message once');
  assert.deepEqual(lmMergeFields({...p, Stage:'Won'}, d).Stage, undefined, 'a further stage on the kept lead stays');
});

function setup(){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversations (lead_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', conv_id TEXT NOT NULL DEFAULT '',
      inbox_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', handover TEXT NOT NULL DEFAULT 'No', handover_by TEXT NOT NULL DEFAULT '', assignee_email TEXT NOT NULL DEFAULT '',
      unread_count INTEGER NOT NULL DEFAULT 0, last_read_at TEXT, last_message_id INTEGER, last_message_at TEXT NOT NULL, last_message_preview TEXT NOT NULL DEFAULT '',
      last_message_dir TEXT NOT NULL DEFAULT 'in', last_customer_at TEXT, waiting_since TEXT, updated_at TEXT NOT NULL);
    CREATE TABLE lead_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, client_id INTEGER, role TEXT, content TEXT, ts TEXT, UNIQUE(lead_id, role, ts));
    CREATE TABLE lead_create_claims (client_id INTEGER, phone TEXT, lead_id INTEGER, at INTEGER, PRIMARY KEY (client_id, phone));
    CREATE TABLE chat_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, text TEXT);`);
  return {db, env:{DB:d1(db)}};
}

test('two chat rows for one customer become one: messages, notes and fields on the kept lead, the other saved and removed', async ()=>{
  const {db, env}=setup();
  const leads=new Map([
    [42, {Id:42, ClientId:'7', Name:'Anakha Hari', Phone:'+91 97442 50000', Stage:'new', Tags:'Price Query'}],
    [10000618, {Id:10000618, ClientId:'7', Name:'Anakha Hari', Phone:'919744250000', Stage:'Dates Confirmed', Tags:'Dates Confirmed', Owner:'vv@x.com'}],
    [5, {Id:5, ClientId:'7', Name:'Other', Phone:'919800000005'}],
  ]);
  db.exec(`INSERT INTO conversations (lead_id, client_id, name, phone, conv_id, last_message_at, last_message_preview, updated_at, handover) VALUES
    (42, 7, 'Anakha Hari', '+91 97442 50000', '', '2026-12-10T09:50:00Z', 'old', 'x', 'No'),
    (10000618, 7, 'Anakha Hari', '919744250000', '555', '2026-12-10T09:58:00Z', '4adults', 'x', 'Yes'),
    (5, 7, 'Other', '919800000005', '', '2026-12-10T08:00:00Z', 'hey', 'x', 'No')`);
  db.exec(`INSERT INTO lead_messages (lead_id, client_id, role, content, ts) VALUES
    (42, 7, 'user', 'hi', '2026-12-10T09:00:00Z'), (42, 7, 'assistant', 'Hello!', '2026-12-10T09:00:05Z'),
    (10000618, 7, 'user', 'hi', '2026-12-10T09:00:20Z'),
    (10000618, 7, 'user', '4adults+2kids(4 & 7)', '2026-12-10T09:58:00Z'),
    (5, 7, 'user', 'hey', '2026-12-10T08:00:00Z')`);
  db.exec(`INSERT INTO chat_notes (lead_id, text) VALUES (10000618, 'call at 5')`);
  db.exec(`INSERT INTO lead_create_claims VALUES (7, '919744250000', 10000618, 1)`);
  const removed=[], events=[];
  const deps={
    getLead:async id=>leads.get(Number(id))||null,
    patchLead:async (id, f)=>Object.assign(leads.get(id), f),
    removeLead:async (id, keep)=>{ removed.push([id, keep]); leads.delete(id); },
    preview:m=>m.content, broadcast:async (cid, ev)=>events.push(ev),
  };
  assert.deepEqual(await lmFindDuplicates(env, 7), [{key:'9744250000', primary:42, dups:[10000618]}]);
  const r=await lmMergeClient(env, deps, 7);
  assert.deepEqual(r, {groups:1, merged:1, errors:[]});

  const rows=db.prepare(`SELECT lead_id, conv_id, handover, last_message_preview, last_message_at FROM conversations WHERE client_id=7 ORDER BY lead_id`).all();
  assert.deepEqual(rows.map(x=>x.lead_id), [5, 42], 'one chat row for Anakha');
  const a=rows.find(x=>x.lead_id===42);
  assert.equal(a.conv_id, '555'); assert.equal(a.handover, 'Yes');
  assert.equal(a.last_message_preview, '4adults+2kids(4 & 7)'); assert.equal(a.last_message_at, '2026-12-10T09:58:00Z');
  const msgs=db.prepare(`SELECT content FROM lead_messages WHERE lead_id=42 ORDER BY ts`).all().map(x=>x.content);
  assert.deepEqual(msgs, ['hi', 'Hello!', '4adults+2kids(4 & 7)'], 'the same "hi" once');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM lead_messages WHERE lead_id=10000618`).get().n, 0);
  assert.equal(db.prepare(`SELECT lead_id FROM chat_notes`).get().lead_id, 42);
  assert.equal(db.prepare(`SELECT lead_id FROM lead_create_claims`).get().lead_id, 42);
  assert.equal(leads.get(42).Stage, 'Dates Confirmed'); assert.equal(leads.get(42).Owner, 'vv@x.com');
  assert.equal(leads.get(42).Tags, 'Price Query, Dates Confirmed');
  assert.deepEqual(removed, [[10000618, [42, 0]]]);
  const saved=db.prepare(`SELECT primary_id, merged_id, merged_json, by FROM lead_merges`).get();
  assert.equal(saved.merged_id, 10000618); assert.equal(JSON.parse(saved.merged_json).Tags, 'Dates Confirmed'); assert.equal(saved.by, 'auto');
  assert.deepEqual(events, [{type:'leads_merged', primary:42, merged:[10000618]}]);
  // Nothing left; running again changes nothing.
  assert.deepEqual(await lmMergeClient(env, deps, 7), {groups:0, merged:0, errors:[]});
});

test('never across accounts, and a failed removal is finished on the next run', async ()=>{
  const {db, env}=setup();
  const leads=new Map([[42, {Id:42, ClientId:'7', Phone:'919744250000'}], [43, {Id:43, ClientId:'8', Phone:'919744250000'}]]);
  db.exec(`INSERT INTO conversations (lead_id, client_id, phone, last_message_at, updated_at) VALUES (42, 7, '919744250000', 'a', 'x'), (43, 7, '919744250000', 'b', 'x')`);
  const deps={getLead:async id=>leads.get(id)||null, patchLead:async ()=>{}, removeLead:async ()=>{ throw new Error('down'); }};
  const r=await lmMergeClient(env, deps, 7);
  assert.equal(r.merged, 0); assert.match(r.errors[0], /another account/);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM conversations`).get().n, 2, 'nothing touched');
});

test('the bot finds the customer whatever the phone format, preferring the older NocoDB lead', async ()=>{
  ldResetCaches();
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)};
  await ldEnsure(env);
  db.prepare(`INSERT INTO leads_d1_clients (client_id, enabled_at, backfill_done_at) VALUES (7, 'now', 'now')`).run();
  ldResetCaches();
  await ldIngest(env, [{Id:42, ClientId:7, Phone:'+91 97442-50000', Name:'Anakha'}]);
  await ldCreateLocal(env, {ClientId:'7', Phone:'919744250000', Name:'Anakha (dup)'});
  assert.equal((await ldFindByPhoneTail(env, 7, '919744250000')).Id, 42);
  assert.equal((await ldFindByPhoneTail(env, 7, '09744250000')).Id, 42);
  assert.equal(await ldFindByPhoneTail(env, 8, '919744250000'), null, 'another account');
  assert.equal(await ldFindByPhoneTail(env, 7, 'ig:1784'), null);
});

test('removing a merged lead: a D1 lead linked to the kept lead\'s NocoDB record leaves that record alone', async ()=>{
  ldResetCaches();
  const db=new DatabaseSync(':memory:'); const env={DB:d1(db)};
  const calls=[]; const deps={leadsTable:'T', rawFetch:async (e, path, init={})=>{ calls.push([init.method, JSON.stringify(init.body)]); return new Response('{}'); }};
  const a=await ldCreateLocal(env, {ClientId:'7', Phone:'919744250000'});
  db.prepare(`UPDATE leads_d1 SET nc_id=42, pushed_at='now' WHERE id=?`).run(a.Id);
  await ldRemoveLead(env, deps, a.Id, [42]);
  assert.equal(calls.length, 0, 'NocoDB lead 42 (the kept one) not deleted');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM leads_d1 WHERE id=?`).get(a.Id).n, 0);
  // A NocoDB lead merged away is removed there too.
  await ldRemoveLead(env, deps, 77, [42]);
  assert.deepEqual(calls, [['DELETE', '[{"Id":77}]']]);
});
