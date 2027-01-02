// ⚡ Fast Leads must not change what lead routing does. Every automatic owner change (new-lead
// routing, "Auto-assign unassigned leads to the pool", hot / cold / not-called / unopened / on-leave
// reassignment, departed-staff reassignment) is run twice on the same leads: once for a client on
// plain NocoDB, once for the same client with Fast Leads on (D1 answers the reads). Who owns each
// lead afterwards must be identical. Then the cases only Fast Leads has: edits that are in D1 but
// not yet in NocoDB (NocoDB slow or down), and lead queries D1 can't answer itself.
// D1 = node:sqlite with every migration applied; NocoDB = an in-memory fake behind globalThis.fetch.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { assignUnassignedProcessClient, coldReallocProcessClient, hotReallocProcessClient, idleReallocProcessClient,
  unattendedReallocProcessClient, departedReassignProcessClient, engineResolveLeadOwner } from './worker.js';
import { ldEnable, ldBackfillStep, ldResetCaches, ldParseWhere, ldDrain } from './leads-d1.js';

const LEADS='mvg6rcw0ia5qqrx';
const NOW=new Date('2026-11-28T12:00:00Z');
const H=3600000, D=24*H;
const ago=ms=>new Date(NOW.getTime()-ms).toISOString();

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
  return {prepare:prep, async batch(stmts){ const out=[]; for(const s of stmts) out.push(await s.all()); return out; }};
}
function freshDb(){
  const db=new DatabaseSync(':memory:');
  for(const f of fs.readdirSync(new URL('./migrations/', import.meta.url)).filter(f=>f.endsWith('.sql')).sort())
    db.exec(fs.readFileSync(new URL('./migrations/'+f, import.meta.url), 'utf8'));
  return db;
}

// Leads columns as NocoDB reports them. `types` overrides let a test make D1 unable to answer.
const BASE_COLS={Id:'ID', ClientId:'Number', Name:'SingleLineText', Phone:'PhoneNumber', ConversationID:'SingleLineText',
  InboxId:'Number', Stage:'SingleLineText', Owner:'SingleLineText', Score:'SingleLineText', OptOut:'SingleLineText',
  Handover:'SingleLineText', HandoverOutcome:'SingleLineText', Tags:'SingleLineText', CallLog:'LongText', NotesList:'LongText',
  Date:'SingleLineText', LastMsgAt:'SingleLineText', CreatedAt:'CreatedTime', UpdatedAt:'LastModifiedTime'};
const SYSTEM=new Set(['CreatedAt', 'UpdatedAt']);

// NocoDB's filter meaning: neq/nlike also match empty values, blank = null or ''.
function ncMatch(row, n){
  if(!n) return true;
  if(n.t==='and') return n.items.every(x=>ncMatch(row, x));
  if(n.t==='or') return n.items.some(x=>ncMatch(row, x));
  const v=row[n.f]; const s=v===null||v===undefined?'':String(v);
  switch(n.op){
    case 'eq': return s!=='' && s===String(n.v);
    case 'neq': return s!==String(n.v);
    case 'blank': return s==='';
    case 'notblank': return s!=='';
    case 'like': return s.includes(String(n.v).replace(/^%|%$/g, ''));
    case 'gt': return s!=='' && Number(s)>Number(n.v);
    default: throw new Error('fake NocoDB: op '+n.op);
  }
}
function fakeNoco(types={}){
  const nc={rows:[], down:false, reads:0, cols:{...BASE_COLS, ...types}};
  const ok=(d, s=200)=>new Response(JSON.stringify(d), {status:s, headers:{'Content-Type':'application/json'}});
  nc.handle=async(u, init)=>{
    const method=String(init.method||'GET').toUpperCase();
    if(u.pathname.includes('/meta/tables/')) return ok({columns:Object.entries(nc.cols).map(([title, uidt])=>({title, uidt, system:SYSTEM.has(title)}))});
    if(!u.pathname.includes(`/tables/${LEADS}/records`)) return ok({list:[], pageInfo:{isLastPage:true}});
    if(nc.down) return ok({msg:'NocoDB did not answer'}, 504);
    const one=/\/records\/(\d+)$/.exec(u.pathname);
    if(one){
      const r=nc.rows.find(x=>x.Id===Number(one[1]));
      if(!r) return ok({msg:'not found'}, 404);
      const f=u.searchParams.get('fields');
      return ok(f?Object.fromEntries(f.split(',').map(k=>[k, r[k]??null])):{...r});
    }
    if(method==='PATCH'){
      for(const x of [].concat(JSON.parse(init.body))){ const r=nc.rows.find(y=>y.Id===x.Id); if(!r) return ok({msg:'missing'}, 404); Object.assign(r, x, {UpdatedAt:new Date().toISOString()}); }
      return ok({});
    }
    if(method==='POST') throw new Error('fake NocoDB: POST not expected');
    nc.reads++;
    const ast=ldParseWhere(u.searchParams.get('where')||'');
    let list=nc.rows.filter(r=>ncMatch(r, ast));
    const sort=u.searchParams.get('sort')||'';
    if(sort){ const desc=sort.startsWith('-'), k=sort.replace(/^[-+]/, ''); list.sort((a, b)=>{ const x=a[k]??'', y=b[k]??''; return (x<y?-1:x>y?1:0)*(desc?-1:1)||a.Id-b.Id; }); }
    const off=Number(u.searchParams.get('offset')||0), lim=Number(u.searchParams.get('limit')||25);
    const f=u.searchParams.get('fields');
    const page=list.slice(off, off+lim).map(r=>f?Object.fromEntries(f.split(',').map(k=>[k, r[k]??null])):{...r});
    return ok({list:page, pageInfo:{totalRows:list.length, isLastPage:off+lim>=list.length}});
  };
  return nc;
}

const TEAM=['a@x.com', 'b@x.com', 'c@x.com'];
const ROUTING={enabled:true, modes:['roundrobin'], catchall:'',
  rules:{'a@x.com':{inPool:true}, 'b@x.com':{inPool:true}, 'c@x.com':{inPool:true}},
  assignUnassigned:{enabled:true},
  hotRealloc:{enabled:true, minutes:20, enabledAt:ago(30*D)},
  coldRealloc:{enabled:true, days:7, maxHops:3, enabledAt:ago(30*D)},
  idleRealloc:{enabled:true, hours:24, enabledAt:ago(30*D)},
  unattended:{enabled:true, hours:4, enabledAt:ago(30*D)}};
const client=(o={})=>({Id:7, authentik_email:'boss@x.com', team_emails:['boss@x.com', ...TEAM].join(','), bot_config:JSON.stringify({ecom_communication_style:'baby_care'}),
  lead_routing:JSON.stringify(o.routing||ROUTING), ...o.c});

// A mix of leads that each sweep acts on (or must leave alone).
function seedLeads(){
  const L=(Id, o)=>({Id, ClientId:7, Name:'Lead '+Id, Phone:'91900000'+String(Id).padStart(4, '0'), ConversationID:String(900+Id), InboxId:null,
    Stage:'new', Owner:'', Score:'', OptOut:'', Handover:'', HandoverOutcome:'', Tags:'', CallLog:'', NotesList:'', Date:ago(2*D), LastMsgAt:ago(2*D),
    CreatedAt:ago(2*D), UpdatedAt:ago(2*D), ...o});
  return [
    L(1), L(2), L(3, {Owner:null}),                                     // unassigned → pool
    L(4, {Stage:'lost'}), L(5, {OptOut:'Yes'}), L(6, {HandoverOutcome:'Spam'}), // unassigned but closed / opted out / spam
    L(7, {ClientId:8}),                                                // another client's lead
    L(10, {Owner:'a@x.com', Score:'Hot'}),                             // hot, never called → moves
    L(11, {Owner:'b@x.com', Score:'Cold', CreatedAt:ago(20*D), Date:ago(20*D), LastMsgAt:ago(20*D)}), // cold, no notes for days → moves
    L(12, {Owner:'c@x.com'}),                                          // not called within 24 h → moves
    L(13, {Owner:'a@x.com', CallLog:JSON.stringify([{at:ago(H), outcome:'Connected'}]), LastMsgAt:ago(H)}), // called recently → stays
    L(14, {Owner:'gone@x.com'}),                                       // owner left the team → moves
    L(15, {Owner:'b@x.com', Stage:'won'}),                             // closed → stays
  ];
}
const TRACKED={10:{owner:'a@x.com', since:ago(2*H)}, 11:{owner:'b@x.com', since:ago(20*D)}, 12:{owner:'c@x.com', since:ago(2*D)},
  13:{owner:'a@x.com', since:ago(2*D)}, 15:{owner:'b@x.com', since:ago(2*D)}};
function seedTracking(db){
  for(const [id, t] of Object.entries(TRACKED))
    db.prepare(`INSERT INTO lead_owner_tracking (lead_id, client_id, owner, owner_since, realloc_count, previous_owners, updated_at) VALUES (?, 7, ?, ?, 0, '[]', ?)`).run(Number(id), t.owner, t.since, t.since);
}

let db, env, nc, origFetch, sent;
async function setup({fastLeads, types}={}){
  ldResetCaches();
  db=freshDb(); seedTracking(db);
  nc=fakeNoco(types); nc.rows=seedLeads();
  env={DB:d1(db), NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t', RESEND_API_KEY:'k'};
  sent=[];
  globalThis.fetch=async(url, init={})=>{
    const u=new URL(String(url));
    if(u.origin==='https://nc.test') return nc.handle(u, init);
    sent.push(u.origin);
    return new Response('{}', {status:200, headers:{'Content-Type':'application/json'}});
  };
  if(fastLeads){
    await ldEnable(env, 7, 'boss@x.com');
    assert.equal((await ldBackfillStep(env, {leadsTable:LEADS, rawFetch:(e, p, o={})=>fetch(`https://nc.test/${p}`, {method:o.method||'GET', body:o.body?JSON.stringify(o.body):undefined})}, 7)).done, true);
  }
}
// Who owns each lead as the app sees it (D1 for a Fast Leads client, NocoDB otherwise).
function owners({fastLeads}){
  const out={};
  if(fastLeads){ for(const r of db.prepare(`SELECT id, owner FROM leads_d1 WHERE client_id=7 ORDER BY id`).all()) out[r.id]=r.owner||''; }
  else for(const r of nc.rows.filter(x=>x.ClientId===7).sort((a, b)=>a.Id-b.Id)) out[r.Id]=r.Owner||'';
  return out;
}
const DEPS={leadsTable:LEADS, rawFetch:(e, p, o={})=>fetch(`https://nc.test/${p}`, {method:o.method||'GET', body:o.body?JSON.stringify(o.body):undefined})};

beforeEach(()=>{ origFetch=globalThis.fetch; });
afterEach(()=>{ globalThis.fetch=origFetch; try{ db?.close(); }catch(e){} ldResetCaches(); });

const SWEEPS={
  'auto-assign unassigned leads':  c=>assignUnassignedProcessClient(env, c, NOW),
  'hot lead not called in time':   c=>hotReallocProcessClient(env, c, NOW),
  'cold lead with no notes':       c=>coldReallocProcessClient(env, c, NOW),
  'not called / unanswered':       c=>idleReallocProcessClient(env, c, NOW),
  'unopened / owner on leave':     ()=>unattendedReallocProcessClient(env, client({routing:{...ROUTING, rules:{...ROUTING.rules, 'c@x.com':{inPool:true, onLeave:true}}}}), NOW),
  'departed staff':                c=>departedReassignProcessClient(env, c, {now:NOW}),
};

describe('every routing sweep gives the same result with Fast Leads on', ()=>{
  for(const [name, run] of Object.entries(SWEEPS)){
    test(name, async()=>{
      await setup({fastLeads:false});
      const before=owners({fastLeads:false});
      const plain=await run(client());
      const want=owners({fastLeads:false});
      db.close();
      await setup({fastLeads:true});
      const fast=await run(client());
      assert.deepEqual(fast, plain, 'same counts');
      assert.deepEqual(owners({fastLeads:true}), want, 'same owners');
      assert.notDeepEqual(want, before, 'the sweep did change something (otherwise this test proves nothing)');
      // …and NocoDB ends up with the same owners once the outbox is pushed.
      await ldDrain(env, DEPS);
      assert.deepEqual(owners({fastLeads:false}), want, 'NocoDB backup matches');
    });
  }
});

describe('new-lead routing with Fast Leads on', ()=>{
  test('round robin across the pool, same as on NocoDB', async()=>{
    const pick=async fast=>{
      await setup({fastLeads:fast});
      const got=[];
      for(let i=0;i<4;i++){ const body={}; await engineResolveLeadOwner(env, client(), 7, body, {phone:'9190000'+i, lead:{}}, true); got.push(body.Owner); }
      db.close();
      return got;
    };
    const plain=await pick(false);
    assert.deepEqual(await pick(true), plain);
    assert.deepEqual(new Set(plain), new Set(TEAM));
  });
});

describe('edits in D1 that NocoDB does not have yet (NocoDB slow or down)', ()=>{
  test('auto-assign keeps working while NocoDB is down, and never assigns the same lead twice', async()=>{
    await setup({fastLeads:true});
    nc.down=true;
    const r1=await assignUnassignedProcessClient(env, client(), NOW);
    assert.equal(r1.assigned, 3, 'assigned from D1 with NocoDB down');
    const after1=owners({fastLeads:true});
    assert.deepEqual(await assignUnassignedProcessClient(env, client(), NOW), {assigned:0}, 'second tick finds nothing');
    assert.deepEqual(owners({fastLeads:true}), after1);
    nc.down=false;
    await ldDrain(env, DEPS);
    assert.deepEqual(owners({fastLeads:false}), after1, 'NocoDB catches up when it answers again');
  });

  // A lead query D1 can't answer itself (here: OptOut is a Checkbox column) goes to NocoDB. With an
  // owner change still waiting in the outbox, NocoDB's copy is out of date — the sweep must still
  // see the lead as assigned, not hand it out a second time.
  test('a query D1 hands to NocoDB still sees owners NocoDB has not got yet', async()=>{
    await setup({fastLeads:true, types:{OptOut:'Checkbox'}});
    for(const r of nc.rows) if(r.OptOut==='') r.OptOut=null;
    const realHandle=nc.handle;
    let patchesRefused=true;
    nc.handle=async(u, init)=>(patchesRefused && String(init.method).toUpperCase()==='PATCH') ? new Response('{}', {status:503}) : realHandle(u, init);
    // first tick: owners are written to D1 (PATCH goes to D1 + outbox; NocoDB is refusing writes)
    const r1=await assignUnassignedProcessClient(env, client(), NOW);
    assert.equal(r1.assigned, 3);
    const after1=owners({fastLeads:true});
    await ldDrain(env, DEPS);                      // NocoDB still refusing: the edits stay queued
    assert.equal(nc.rows.find(x=>x.Id===1).Owner, '', 'NocoDB really is behind');
    const r2=await assignUnassignedProcessClient(env, client(), NOW);
    assert.equal(r2.assigned, 0, 'nothing handed out twice');
    assert.deepEqual(owners({fastLeads:true}), after1, 'nobody lost their lead');
    patchesRefused=false;
  });

  test('a reassign sweep answered by NocoDB acts on the D1 owner, not the stale one', async()=>{
    await setup({fastLeads:true, types:{OptOut:'Checkbox'}});
    for(const r of nc.rows) if(r.OptOut==='') r.OptOut=null;
    const realHandle=nc.handle;
    nc.handle=async(u, init)=>String(init.method).toUpperCase()==='PATCH' ? new Response('{}', {status:503}) : realHandle(u, init);
    // lead 1 is assigned (D1 only so far); departed-staff must not treat it as unowned or as someone else's
    await assignUnassignedProcessClient(env, client(), NOW);
    const ownerOf1=owners({fastLeads:true})[1];
    assert.ok(TEAM.includes(ownerOf1));
    await departedReassignProcessClient(env, client(), {now:NOW});
    assert.equal(owners({fastLeads:true})[1], ownerOf1);
  });
});

describe('⚡ Fast Ecom: orders follow their lead', ()=>{
  test('owner on leave → the lead and its open order (held only in D1) move to the same teammate', async()=>{
    const { ecEnable, ecServe, _resetFastEcom } = await import('./ecom-d1.js');
    _resetFastEcom();
    const ORDERS='mjqaeatoe88gay6';
    const c=client({routing:{...ROUTING, rules:{...ROUTING.rules, 'c@x.com':{inPool:true, onLeave:true}}}});
    await setup({fastLeads:true});
    const realHandle=nc.handle;
    nc.handle=async(u, init)=>{
      if(u.pathname.endsWith('/tables/mxl33bg4wi70fqj/records/7')) return new Response(JSON.stringify(c), {headers:{'Content-Type':'application/json'}});
      if(u.pathname.includes(`/tables/${ORDERS}/`)) return new Response('{"msg":"NocoDB orders table down"}', {status:504});
      return realHandle(u, init);
    };
    const ecDeps={rawFetch:(e, p, o={})=>fetch(`https://nc.test/${p}`, {method:o.method||'GET', body:o.body?JSON.stringify(o.body):undefined})};
    assert.equal((await ecEnable(env, ecDeps, 7, 'orders', ORDERS, {newClient:true})).ok, true);
    const lead12=nc.rows.find(x=>x.Id===12);
    const made=await ecServe(env, ecDeps, `api/v2/tables/${ORDERS}/records`, 'POST', JSON.stringify({client_id:7, customer_phone:lead12.Phone, status:'pending', assigned_to:'c@x.com'}));
    const orderId=(await made.json()).Id;
    assert.ok(orderId>=1_000_000_000, 'order exists only in D1');
    const r=await unattendedReallocProcessClient(env, c, NOW);
    assert.ok(r.moved>=1);
    const newOwner=owners({fastLeads:true})[12];
    assert.ok(newOwner && newOwner!=='c@x.com');
    const o=await (await ecServe(env, ecDeps, `api/v2/tables/${ORDERS}/records/${orderId}`, 'GET')).json();
    assert.equal(o.assigned_to, newOwner);
    _resetFastEcom();
  });
});
