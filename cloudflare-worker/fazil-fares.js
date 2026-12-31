// Fazil Desk: Fares. One screen for the account's Group and Special fares (rules are in fazil.js).
// Called by fazil-routes.js after it has checked that the account may use Fazil Desk.
//
//   GET  /fazil/fares                      every fare with its seats, expiry, state and PDF
//   GET  /fazil/fares/seats?source=&id=    who booked or holds seats
//   POST /fazil/fares/save                 {source, id?, version, from, to, price, currency, total, expires_at, expires_day, doc_id?, …}
//   POST /fazil/fares/book                 {source, id, name, lead_id, seats, hold_until?, req}   no hold_until = booked
//   POST /fazil/fares/seat                 {id, action: book | release}   one booking or hold
//   POST /fazil/fares/close {source, id, closed}   ·   POST /fazil/fares/remove {source, id}
//   POST /fazil/fares/unlink {doc_id}      its PDF is about to be removed in Documents
//
// The fare record stays in the account's own fare tables: the bot reads price, seats, status and PDF there.
// Seats and the expiry time are counted here, then copied to that record (sync). When the copy fails, or a
// time passes, due_at brings the fare back every minute (fdFaresTick) until the record is right.
import {onceForKey} from './isolate-once.js';
import {FD_FARE_SOURCES, fdFareState, fdFareStatus, fdCleanFare} from './fazil.js';
import {flEnsure, flLink} from './fazil-library.js';

// Same as migrations/0165_fazil_fares.sql.
export const FF_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS fd_fares (client_id INTEGER NOT NULL, source TEXT NOT NULL, fare_id INTEGER NOT NULL, seats_total INTEGER, expires_at TEXT NOT NULL DEFAULT '', doc_id TEXT NOT NULL DEFAULT '', closed INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, rev INTEGER NOT NULL DEFAULT 1, due_at TEXT NOT NULL DEFAULT '', pending_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, source, fare_id))`,
  `CREATE INDEX IF NOT EXISTS idx_fd_fares_due ON fd_fares(due_at) WHERE due_at<>''`,
  `CREATE TABLE IF NOT EXISTS fd_fare_seats (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, source TEXT NOT NULL, fare_id INTEGER NOT NULL, lead_id INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '', seats INTEGER NOT NULL, status TEXT NOT NULL, hold_until TEXT NOT NULL DEFAULT '', req TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', UNIQUE(client_id, req))`,
  `CREATE INDEX IF NOT EXISTS idx_fd_fare_seats ON fd_fare_seats(client_id, source, fare_id, status)`,
];
const _ready=new WeakMap();
const ensure=env=>onceForKey(_ready, env.DB, async()=>{ for(const s of FF_SCHEMA) await env.DB.prepare(s).run(); return true; });

const bad=(status, message, x={})=>Object.assign(new Error(message), {status, plain:true, ...x});
const parse=(s, d)=>{ try{ return JSON.parse(s)||d; }catch(e){ return d; } };
const tableOf=(c, source)=>parse(c?.ta_table_ids||'{}', {})[source+'_fares']||'';
const recs=t=>`api/v2/tables/${encodeURIComponent(t)}/records`;
const seatsOf=r=>r.available_seats===''||r.available_seats==null?null:Math.max(0, Math.round(Number(r.available_seats)||0));
const shut=r=>/^(closed|expired|full|sold[_ -]?out|cancell?ed|inactive|unavailable|hidden|draft)$/i.test(String(r.status||'').trim());
// Seats taken now. Used inside the statements that book, so checking and booking are one step.
const TAKEN=`COALESCE((SELECT SUM(s.seats) FROM fd_fare_seats s WHERE s.client_id=f.client_id AND s.source=f.source AND s.fare_id=f.fare_id AND (s.status='booked' OR (s.status='held' AND s.hold_until>?))),0)`;
const KEY=`client_id=? AND source=? AND fare_id=?`;
const now=()=>new Date().toISOString();

async function counts(env, cid, at, source, id){
  const r=(await env.DB.prepare(`SELECT source, fare_id, SUM(CASE WHEN status='booked' THEN seats ELSE 0 END) AS booked, SUM(CASE WHEN status='held' AND hold_until>? THEN seats ELSE 0 END) AS held, MIN(CASE WHEN status='held' AND hold_until>? THEN hold_until END) AS next FROM fd_fare_seats WHERE client_id=?${id?' AND source=? AND fare_id=?':''} GROUP BY source, fare_id`).bind(at, at, cid, ...(id?[source, id]:[])).all()).results||[];
  return new Map(r.map(x=>[x.source+x.fare_id, x]));
}
/* Copies what is counted here to the fare's own record. true = the record is right.
   A booking made while the copy was on its way changes rev: then it is copied again, so an older number never stays. */
async function sync(env, deps, c, source, id){
  const cid=Number(c.Id), t=tableOf(c, source); if(!t) return false;
  for(let i=0; i<4; i++){
    const at=now(), f=await env.DB.prepare(`SELECT * FROM fd_fares WHERE ${KEY}`).bind(cid, source, id).first(); if(!f) return true;
    const n=(await counts(env, cid, at, source, id)).get(source+id)||{booked:0, held:0}, {left, state}=fdFareState({total:f.seats_total, ...n, expires_at:f.expires_at, closed:!!f.closed}, at);
    let r; try{ r=await deps.nc(env, recs(t), {method:'PATCH', body:{Id:id, ...parse(f.pending_json, {}), ...(left==null?{}:{available_seats:left}), status:fdFareStatus(state)}}); }catch(e){ r={ok:false}; }
    // The record was deleted elsewhere: nothing to keep right. Anything else is tried again soon.
    if(!r.ok){ await env.DB.prepare(`UPDATE fd_fares SET due_at=? WHERE ${KEY} AND rev=?`).bind(r.status===404?'':new Date(Date.now()+60000).toISOString(), cid, source, id, f.rev).run(); return false; }
    const next=[f.expires_at>at&&f.expires_at, n.next].filter(Boolean).sort()[0]||'';
    if((await env.DB.prepare(`UPDATE fd_fares SET pending_json='{}', due_at=? WHERE ${KEY} AND rev=?`).bind(next, cid, source, id, f.rev).run()).meta.changes) return true;
  }
  return false;
}
// Every minute: fares whose expiry time or a hold has passed, and copies that did not arrive.
export async function fdFaresTick(env, deps, {limit=60}={}){
  if(!env.DB) return 0;
  let list; try{ list=(await env.DB.prepare(`SELECT f.client_id, f.source, f.fare_id FROM fd_fares f JOIN fd_settings s ON s.client_id=f.client_id AND s.enabled=1 WHERE f.due_at<>'' AND f.due_at<=? ORDER BY f.due_at LIMIT ?`).bind(now(), limit).all()).results||[]; }
  catch(e){ if(/no such table/i.test(e.message)) return 0; throw e; }        // nobody uses Fares yet
  const by=new Map();
  for(let i=0; i<list.length; i+=6) await Promise.all(list.slice(i, i+6).map(async f=>{ if(!by.has(f.client_id)) by.set(f.client_id, deps.getClient(env, f.client_id)); const c=await by.get(f.client_id); if(c) await sync(env, deps, c, f.source, f.fare_id); }));
  return list.length;
}

async function readAll(env, deps, t, cid){
  const out=[];
  for(let off=0; off<2000; off+=200){
    const r=await deps.nc(env, `${recs(t)}?where=(client_id,eq,${cid})&sort=-Id&limit=200&offset=${off}`).catch(()=>null);
    if(!r?.ok) throw bad(502, 'Fares could not be loaded right now. Try again in a minute.');
    const l=(await r.json().catch(()=>({}))).list||[]; out.push(...l); if(l.length<200) break;
  }
  return out;
}
const COLS={from_city:'SingleLineText', to_city:'SingleLineText', return_date:'Date', departure_time:'SingleLineText', arrival_time:'SingleLineText', pdf_url:'LongText'};

export async function ffHandle(request, env, deps, url, {cid, c, email}){
  const path=url.pathname.slice('/fazil/fares'.length).replace(/^\//,''), get=request.method==='GET', json=x=>deps.json({ok:true, ...x}), at=now(), db=(s, ...a)=>env.DB.prepare(s).bind(...a);
  await ensure(env); await flEnsure(env);

  if(!path&&get){
    const tables=FD_FARE_SOURCES.filter(s=>tableOf(c, s)); if(!tables.length) throw bad(409, 'Fares are not set up yet.', {code:'no_table'});
    const [rows, own, n, docs]=await Promise.all([Promise.all(tables.map(async s=>(await readAll(env, deps, tableOf(c, s), cid)).map(r=>[s, r]))),
      db(`SELECT * FROM fd_fares WHERE client_id=?`, cid).all(), counts(env, cid, at), db(`SELECT id, doc_id, version, uploaded_at FROM fd_files WHERE client_id=? AND kind='fare' AND is_current=1 AND removed_at=''`, cid).all()]);
    const mine=new Map((own.results||[]).map(f=>[f.source+f.fare_id, f])), doc=new Map((docs.results||[]).map(d=>[d.doc_id, d]));
    const list=rows.flat().map(([source, raw])=>{
      const id=Number(raw.Id), f=mine.get(source+id), r={...raw, ...parse(f?.pending_json, {})}, k=n.get(source+id)||{booked:0, held:0}, total=f?f.seats_total:seatsOf(r), way=String(r.sector||'').split(/\s*(?:→|>|–|—|-|\/|\bto\b)\s*/i), day=v=>String(v||'').slice(0,10);
      const s=fdFareState({total, booked:k.booked, held:k.held, expires_at:f?.expires_at||'', deadline:[day(r.booking_deadline), source==='special'&&!f?.expires_at?day(r.fare_valid_until):''].filter(Boolean).sort()[0]||'', departure:day(r.departure_date), closed:f?!!f.closed:shut(r)}, at), d=doc.get(f?.doc_id);
      return {source, id, version:f?.version||0, from:String(r.from_city||way[0]||'').trim(), to:String(r.to_city||way[1]||'').trim(), price:Number(r.fare_price)||0, currency:String(r.currency||''), total, booked:k.booked, held:k.held, ...s, expires_at:f?.expires_at||'', deadline:day(r.booking_deadline), closed:f?!!f.closed:shut(r), waiting:!!f&&f.pending_json!=='{}',
        ...Object.fromEntries(['airline','flight_number','departure_time','arrival_time','baggage_allowance','cabin_class','fare_type','remarks'].map(x=>[x, String(r[x]??'')])), departure_date:day(r.departure_date), return_date:day(r.return_date), pdf:String(r.pdf_url||''), file:d?{id:d.id, doc_id:d.doc_id, version:d.version, at:d.uploaded_at}:null};
    });
    return json({list});
  }
  const body=get?{}:await request.json().catch(()=>({})), source=get?url.searchParams.get('source'):String(body.source||''), id=Number(get?url.searchParams.get('id'):body.id)||0;
  const mustSource=()=>{ if(!FD_FARE_SOURCES.includes(source)) throw bad(400, 'Choose Group or Special.'); const t=tableOf(c, source); if(!t) throw bad(409, 'Fares are not set up yet.', {code:'no_table'}); return t; };
  // Marks the fare as changed in the same step, so the every-minute check also covers a copy that never starts.
  const touch=(s, i)=>db(`UPDATE fd_fares SET rev=rev+1, due_at=? WHERE ${KEY}`, at, cid, s, i);
  // A fare made before Fazil Desk: its record belongs to this account, and its typed seats become the total.
  const adopt=async()=>{
    const t=mustSource(), f=id&&await db(`SELECT * FROM fd_fares WHERE ${KEY}`, cid, source, id).first(); if(f) return f;
    const r=id?await deps.nc(env, `${recs(t)}?where=(Id,eq,${id})~and(client_id,eq,${cid})&limit=1`).catch(()=>null):{ok:true, json:async()=>({})}; if(!r?.ok) throw bad(502, 'The fare could not be read right now. Try again in a minute.');
    const row=((await r.json().catch(()=>({}))).list||[])[0]; if(!row) throw bad(404, 'This fare was not found. It may have been deleted.');
    await db(`INSERT INTO fd_fares (client_id, source, fare_id, seats_total, closed, updated_at, updated_by) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, cid, source, id, seatsOf(row), shut(row)?1:0, at, email).run();
    return db(`SELECT * FROM fd_fares WHERE ${KEY}`, cid, source, id).first();
  };

  if(path==='seats'&&get){ mustSource(); return json({list:(await db(`SELECT id, lead_id, name, seats, status, hold_until, created_at, created_by FROM fd_fare_seats WHERE ${KEY} AND (status='booked' OR (status='held' AND hold_until>?)) ORDER BY id DESC`, cid, source, id, at).all()).results||[]}); }
  if(get) return null;

  if(path==='save'){
    const t=mustSource(), x=fdCleanFare(body); if(x.error) throw bad(400, x.error, {field:x.field});
    if(!id&&x.expires_at&&x.expires_at<=at) throw bad(400, 'This time has already passed.', {field:'expires_day'});
    if(source==='special') x.fields.fare_valid_until=x.fields.booking_deadline;      // the bot checks both dates
    const doc=String(body.doc_id||''); if(doc){ x.fields.pdf_url=await flLink(env, url, cid, doc, 'fare'); if(!x.fields.pdf_url) throw bad(400, 'The PDF was not found. Add it again.'); }
    await deps.columns(env, t, COLS).catch(()=>{});
    if(!id){
      const s=fdFareState({total:x.total, expires_at:x.expires_at, departure:x.fields.departure_date||''}, at);
      const r=await deps.nc(env, recs(t), {method:'POST', body:{client_id:String(cid), ...x.fields, available_seats:x.total, status:fdFareStatus(s.state)}}).catch(()=>null), d=r?.ok?await r.json().catch(()=>null):null, made=Number((Array.isArray(d)?d[0]:d)?.Id)||0;
      if(!made) throw bad(502, 'The fare was not saved. Look at the list before you try again.');
      try{ await db(`INSERT INTO fd_fares (client_id, source, fare_id, seats_total, expires_at, doc_id, due_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)`, cid, source, made, x.total, x.expires_at, doc, x.expires_at, at, email).run(); }
      catch(e){ await deps.nc(env, recs(t), {method:'DELETE', body:{Id:made}}).catch(()=>{}); throw e; }
      return json({id:made, synced:true});
    }
    const f=await adopt(), v=Number(body.version)||0;
    // v 0: the fare was first counted here after this person opened it; only a version made by a save is newer.
    const r=await db(`UPDATE fd_fares AS f SET seats_total=?, expires_at=?, doc_id=?, pending_json=?, version=version+1, rev=rev+1, due_at=?, updated_at=?, updated_by=? WHERE client_id=? AND source=? AND fare_id=? AND version=? AND ((? IS NULL AND ${TAKEN}=0) OR ?>=${TAKEN})`,
      x.total, x.expires_at, doc||f.doc_id, JSON.stringify({...parse(f.pending_json, {}), ...x.fields}), at, at, email, cid, source, id, v||1, x.total, at, x.total, at).run();
    if(!r.meta.changes){
      const g=await db(`SELECT version, updated_by FROM fd_fares WHERE ${KEY}`, cid, source, id).first();
      if(g?.version!==(v||1)) throw bad(409, 'A teammate changed this fare while you were editing it. Close this window and open the fare again.', {code:'changed', by:g?.updated_by||''});
      const k=(await counts(env, cid, at, source, id)).get(source+id); throw bad(409, `${k.booked+k.held} seats are already booked or on hold. The total cannot be lower.`, {field:'total'});
    }
    return json({id, synced:await sync(env, deps, c, source, id)});
  }
  if(path==='book'){
    const f=await adopt(), n=Number(body.seats), name=String(body.name||'').replace(/\s+/g,' ').trim().slice(0,120), req=String(body.req||'').slice(0,60), hold=body.hold_until?new Date(body.hold_until):null;
    if(!name) throw bad(400, 'Enter the customer.', {field:'name'}); if(!(Number.isInteger(n)&&n>0)) throw bad(400, 'Enter how many seats.', {field:'seats'}); if(!req) throw bad(400, 'Try again.');
    if(hold&&!(hold.getTime()>Date.now())) throw bad(400, 'The hold must end later than now.', {field:'hold'});
    if(f.seats_total==null) throw bad(409, 'Enter the total number of seats of this fare first.', {field:'seats'});
    const res=await env.DB.batch([db(`INSERT INTO fd_fare_seats (client_id, source, fare_id, lead_id, name, seats, status, hold_until, req, created_at, created_by, updated_at, updated_by)
      SELECT f.client_id, f.source, f.fare_id, ?,?,?,?,?,?,?,?,?,? FROM fd_fares f WHERE f.client_id=? AND f.source=? AND f.fare_id=? AND f.closed=0 AND (f.expires_at='' OR f.expires_at>?) AND f.seats_total-${TAKEN}>=? ON CONFLICT(client_id, req) DO NOTHING`,
      Number(body.lead_id)||0, name, n, hold?'held':'booked', hold?hold.toISOString():'', req, at, email, at, email, cid, source, id, at, at, n), touch(source, id)]);
    // The same press sent twice (a slow connection) is one booking.
    if(!res[0].meta.changes&&!await db(`SELECT id FROM fd_fare_seats WHERE client_id=? AND req=? AND source=? AND fare_id=?`, cid, req, source, id).first()){
      const g=await db(`SELECT * FROM fd_fares WHERE ${KEY}`, cid, source, id).first(), k=(await counts(env, cid, at, source, id)).get(source+id)||{}, s=fdFareState({total:g.seats_total, ...k, expires_at:g.expires_at, closed:!!g.closed}, at);
      await sync(env, deps, c, source, id);
      throw bad(409, s.state==='closed'?'This fare is closed. Open it again first.':s.state==='expired'?'This fare has expired.':s.left?`Only ${s.left} ${s.left===1?'seat is':'seats are'} left.`:'No seats are left. A teammate may have booked the last ones.', {code:'seats', field:'seats'});
    }
    return json({synced:await sync(env, deps, c, source, id)});
  }
  if(path==='seat'){
    const s=await db(`SELECT * FROM fd_fare_seats WHERE client_id=? AND id=?`, cid, id).first(); if(!s) throw bad(404, 'This booking was not found.');
    if(!['book','release'].includes(body.action)) throw bad(400, 'Choose what to do.');
    const st=body.action==='release'?db(`UPDATE fd_fare_seats SET status='cancelled', updated_at=?, updated_by=? WHERE client_id=? AND id=? AND status IN ('held','booked')`, at, email, cid, id)
      // A hold that is still running already has its seats. One that ran out needs free seats again.
      :db(`UPDATE fd_fare_seats SET status='booked', hold_until='', updated_at=?, updated_by=? WHERE client_id=? AND id=? AND status='held' AND (hold_until>? OR EXISTS (SELECT 1 FROM fd_fares f WHERE f.client_id=? AND f.source=? AND f.fare_id=? AND f.closed=0 AND (f.expires_at='' OR f.expires_at>?) AND f.seats_total-${TAKEN}>=?))`, at, email, cid, id, at, cid, s.source, s.fare_id, at, at, s.seats);
    const r=await env.DB.batch([st, touch(s.source, s.fare_id)]), synced=await sync(env, deps, c, s.source, s.fare_id);
    if(!r[0].meta.changes&&body.action==='book'&&(await db(`SELECT status FROM fd_fare_seats WHERE client_id=? AND id=?`, cid, id).first()).status!=='booked') throw bad(409, 'This hold ran out and its seats are no longer free.', {code:'seats'});
    return json({synced});
  }
  if(path==='close'){
    await adopt();
    await db(`UPDATE fd_fares SET closed=?, rev=rev+1, due_at=?, updated_at=?, updated_by=? WHERE ${KEY}`, body.closed?1:0, at, at, email, cid, source, id).run();
    return json({synced:await sync(env, deps, c, source, id)});
  }
  if(path==='remove'){
    const t=mustSource(), f=await adopt();
    // Closed first, in one step with the check: nobody can book while the fare is being deleted.
    const r=await db(`UPDATE fd_fares SET closed=1, rev=rev+1 WHERE ${KEY} AND NOT EXISTS (SELECT 1 FROM fd_fare_seats s WHERE s.client_id=? AND s.source=? AND s.fare_id=? AND (s.status='booked' OR (s.status='held' AND s.hold_until>?)))`, cid, source, id, cid, source, id, at).run();
    if(!r.meta.changes) throw bad(409, 'Customers have seats on this fare. Release their seats first, or close the fare.');
    const x=await deps.nc(env, recs(t), {method:'DELETE', body:{Id:id}}).catch(()=>null);
    if(!x?.ok&&x?.status!==404){ await db(`UPDATE fd_fares SET closed=?, rev=rev+1 WHERE ${KEY}`, f.closed, cid, source, id).run(); throw bad(502, 'The fare was not deleted. Try again in a minute.'); }
    await env.DB.batch([db(`DELETE FROM fd_fares WHERE ${KEY}`, cid, source, id), db(`DELETE FROM fd_fare_seats WHERE ${KEY}`, cid, source, id), ...(f.doc_id?[db(`UPDATE fd_files SET removed_at=? WHERE client_id=? AND doc_id=? AND removed_at=''`, at, cid, f.doc_id)]:[])]);
    return json({});
  }
  if(path==='unlink'){
    const doc=String(body.doc_id||''), L=doc?(await db(`SELECT * FROM fd_fares WHERE client_id=? AND doc_id=?`, cid, doc).all()).results||[]:[];
    for(const f of L){ await db(`UPDATE fd_fares SET doc_id='', pending_json=?, rev=rev+1, due_at=? WHERE ${KEY}`, JSON.stringify({...parse(f.pending_json, {}), pdf_url:''}), at, cid, f.source, f.fare_id).run(); await sync(env, deps, c, f.source, f.fare_id); }
    return json({fares:L.length});
  }
  return null;
}
