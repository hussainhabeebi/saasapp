// home-summary.js — the analytical Home's summary: tiles, 6 months month by month, sources, stages,
// team and short lists, from compact lead rows; staff see their own leads only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homeBuild, homeMonths, homeOrigin, isWon } from './home-summary.js';

const NOW=Date.parse('2026-12-25T08:00:00Z');   // 12:00 UAE, 25 Dec
const r=(id, o={})=>({id, stage:'new', owner:'sara@x.com', phone:'9715'+id, created_at:'2026-12-25 07:00:00', lead_date:null, via:'', channel:'', conv:'', score:'', hot:'', hot_text:'', name:'Lead '+id, reminder:'', ...o});

test('the 6 months: this one and the 5 before (UAE calendar)', ()=>{
  assert.deepEqual(homeMonths(NOW), ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  assert.deepEqual(homeMonths(Date.parse('2026-12-31T21:00:00Z')), ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01'], 'already January in the UAE');
});

test('origin and won follow the dashboard\'s own rules', ()=>{
  assert.equal(homeOrigin({channel:'Instagram'}), 'instagram');
  assert.equal(homeOrigin({phone:'ig:123'}), 'instagram');
  assert.equal(homeOrigin({via:'lead_ad'}), 'lead_ad');
  assert.equal(homeOrigin({conv:'55'}), 'chatwoot');
  assert.equal(homeOrigin({}), 'unknown');
  assert.equal(isWon('won'), true); assert.equal(isWon('visit_booked'), true); assert.equal(isWon('human_handover'), false);
});

test('tiles, month-by-month, sources, outcomes, team and lists', ()=>{
  const rows=[
    r(1, {stage:'won'}),                                                         // today, won
    r(2, {created_at:'2026-12-24 10:00:00', via:'lead_ad'}),                     // yesterday
    r(3, {lead_date:'2026-12-18', stage:'lost', owner:'anu@x.com'}),             // same day last week, lost
    r(4, {lead_date:'2026-11-03', stage:'won', conv:'9'}),                       // last month, won, auto
    r(5, {lead_date:'2026-07-15', score:'Hot', name:'Rafi'}),                    // oldest month, hot
    r(6, {lead_date:'2026-05-01'}),                                              // before the 6 months
    r(7, {reminder:'2026-12-20', name:'Due lead'}),                              // overdue follow-up
    r(8, {reminder:'2026-12-25', stage:'human_handover'}),                       // handover: no follow-up
  ];
  const s=homeBuild(rows, {now:NOW, waiting:{n:4, oldest:'2026-12-25T06:00:00Z'}});
  assert.equal(s.tiles.total, 8);
  assert.equal(s.tiles.today, 3, 'leads 1, 7 and 8 are dated today');
  assert.equal(s.tiles.yesterday, 1);
  assert.equal(s.tiles.same_day_last_week, 1);
  assert.equal(s.tiles.won_month, 1); assert.equal(s.tiles.won_last_month, 1);
  assert.equal(s.tiles.followups_overdue, 1); assert.equal(s.tiles.followups_due, 0);
  assert.equal(s.tiles.chats_waiting, 4);
  assert.deepEqual(s.monthly.leads, [1, 0, 0, 0, 1, 5]);
  assert.deepEqual(s.monthly.won, [0, 0, 0, 0, 1, 1]);
  assert.deepEqual(s.monthly.lost, [0, 0, 0, 0, 0, 1]);
  assert.deepEqual(s.sources.lead_ad, [0, 0, 0, 0, 0, 1]);
  assert.deepEqual(s.sources.chatwoot, [0, 0, 0, 0, 1, 0]);
  assert.deepEqual(s.outcomes_6m, {won:2, lost:1, open:4});
  assert.equal(s.lists.hot[0].name, 'Rafi');
  assert.equal(s.lists.followups[0].name, 'Due lead'); assert.equal(s.lists.followups[0].overdue, true);
  assert.equal(s.lists.recent.length, 8);
  const sara=s.team.find(t=>t.owner==='sara@x.com'), anu=s.team.find(t=>t.owner==='anu@x.com');
  assert.equal(anu.lost, 1); assert.equal(sara.won, 2);
  assert.ok(JSON.stringify(s).length<20000, 'small');
});

test('staff see only their own leads', ()=>{
  const s=homeBuild([r(1), r(2, {owner:'anu@x.com'}), r(3, {owner:'Anu@X.com '})], {now:NOW, scopeEmail:'anu@x.com'});
  assert.equal(s.scope, 'mine'); assert.equal(s.tiles.total, 2);
});

test('a big account still gives a small summary', ()=>{
  const rows=[]; for(let i=0;i<20000;i++) rows.push(r(i, {lead_date:`2026-${String(7+(i%6)).padStart(2, '0')}-10`, owner:`u${i%30}@x.com`, stage:i%7?'new':'won'}));
  const s=homeBuild(rows, {now:NOW});
  assert.equal(s.tiles.total, 20000);
  assert.ok(JSON.stringify(s).length<20000, `${JSON.stringify(s).length} bytes`);
});

test('GET /home/summary: built once, then the stored summary; not ready → old Home', async()=>{
  const { DatabaseSync }=await import('node:sqlite');
  const { default: worker, _resetNcHealth }=await import('./worker.js');
  const { cmPut, _resetClientsMirror }=await import('./clients-d1.js');
  const { ldEnsure, ldResetCaches }=await import('./leads-d1.js');
  class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
    bind(...a){return new St(this.db,this.sql,a.map(v=>v===undefined?null:v));}
    async run(){const x=this.db.prepare(this.sql).run(...this.args);return {meta:{changes:Number(x.changes)}};}
    async first(){return this.db.prepare(this.sql).get(...this.args)||null;}
    async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
  class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} async batch(s){const o=[];for(const x of s)o.push(await x.all());return o;} }
  _resetClientsMirror(); _resetNcHealth(); ldResetCaches();
  const env={DB:new D1(), SESSION_SIGNING_KEY:'k', NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'t'};
  const realFetch=globalThis.fetch; globalThis.fetch=async()=>new Response('{}', {status:504});
  try{
    await cmPut(env, {Id:7, client_name:'Acme', authentik_email:'boss@x.com', team_roles:JSON.stringify({'anu@x.com':'staff'})});
    await ldEnsure(env);
    const session=async(email)=>{ const body=btoa(JSON.stringify({cid:'7', email, exp:Math.floor(Date.now()/1000)+3600}));
      const key=await crypto.subtle.importKey('raw', new TextEncoder().encode('k'), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
      const sig=await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
      return `${body}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`; };
    const get=async(email, qs='')=>{ const res=await worker.fetch(new Request('https://w.test/home/summary'+qs, {headers:{Authorization:'Bearer '+await session(email)}}), env, {waitUntil(){}}); return {status:res.status, src:res.headers.get('x-home-snapshot'), data:await res.json()}; };
    assert.equal((await get('boss@x.com')).data.ready, false, 'leads not on D1 yet');
    const now=new Date().toISOString();
    env.DB.db.prepare(`INSERT INTO leads_d1_clients (client_id, enabled_at, backfill_done_at) VALUES (7, ?, ?)`).run(now, now);
    const ins=(id, owner, stage)=>env.DB.db.prepare(`INSERT INTO leads_d1 (id, client_id, phone, stage, owner, created_at, lead_date, data_json) VALUES (?,7,?,?,?,?,?,?)`).run(id, '9715'+id, stage, owner, now, now.slice(0, 10), JSON.stringify({Id:id, Name:'L'+id}));
    ins(1, 'boss@x.com', 'won'); ins(2, 'anu@x.com', 'new'); ins(3, 'anu@x.com', 'lost');
    const a=await get('boss@x.com');
    assert.equal(a.status, 200); assert.equal(a.data.ready, true); assert.equal(a.src, 'built');
    assert.equal(a.data.tiles.total, 3); assert.equal(a.data.scope, 'all');
    const b=await get('boss@x.com');
    assert.equal(b.src, 'stored', 'second call: the stored summary');
    assert.equal((await get('boss@x.com', '?refresh=1')).src, 'stored', 'refresh within 10 min still stored');
  }finally{ globalThis.fetch=realFetch; }
});
