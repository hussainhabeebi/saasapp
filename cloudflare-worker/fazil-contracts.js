// Fazil Desk: Hotels & Houseboats, and Contracts & Rates (rules are in fazil.js).
// Called by fazil-routes.js after it has checked that the account may use Fazil Desk.
//
//   GET  /fazil/stays                     hotels and houseboats with supplier, photos and dates; no costs
//   POST /fazil/stays/save                {id?, version, name, property_type, …, supplier, photos:[doc_id]}
//   POST /fazil/stays/date                {id, from_date, to_date, blackout, units, reason} adds, {id, remove} removes
//   POST /fazil/stays/remove {id}
//   GET  /fazil/contracts                 all contracts, without rates          ┐ only roles that may see costs;
//   GET  /fazil/contracts/one?id=         one with its rates and dates          │ changing: managers only
//   POST /fazil/contracts/find            the cost for given nights             │
//   POST /fazil/contracts/save | remove | settings {weekend:[0-6]}              ┘
//
// The hotel record stays in ta_properties, which the WhatsApp bot reads; costs are never written there. A contract
// PDF is an internal file: fazil-library.js gives it no link and hides it from roles that may not see costs.
import {onceForKey} from './isolate-once.js';
import {taPropertyClean} from './ta-properties.js';
import {tfLoadSettings, todayIso} from './travel-accounts.js';
import {FD_WEEKEND, fdRole, fdAddDays, fdDaysLeft, fdStayNights, fdStayTotal, fdCleanContract, fdCleanDate, fdCleanStay} from './fazil.js';
import {flEnsure, flLink} from './fazil-library.js';

// Same as migrations/0166_fazil_contracts.sql.
export const FC_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS fd_stays (client_id INTEGER NOT NULL, property_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 0, stamp TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, property_id))`,
  `CREATE TABLE IF NOT EXISTS fd_contracts (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, stay_id INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL, end_date TEXT NOT NULL, currency TEXT NOT NULL, terms TEXT NOT NULL DEFAULT '', child_terms TEXT NOT NULL DEFAULT '', doc_id TEXT NOT NULL DEFAULT '', alert_at TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, stamp TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', removed_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, stamp))`,
  `CREATE INDEX IF NOT EXISTS idx_fd_contracts_stay ON fd_contracts(client_id, stay_id)`,
  `CREATE INDEX IF NOT EXISTS idx_fd_contracts_alert ON fd_contracts(alert_at) WHERE alert_at<>''`,
  `CREATE TABLE IF NOT EXISTS fd_rates (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, contract_id INTEGER NOT NULL, room TEXT NOT NULL, meal TEXT NOT NULL DEFAULT '', trip TEXT NOT NULL DEFAULT 'night', season TEXT NOT NULL DEFAULT '', from_date TEXT NOT NULL, to_date TEXT NOT NULL, day_type TEXT NOT NULL DEFAULT 'all', cost REAL NOT NULL, extra_bed REAL, child_bed REAL, child_nobed REAL)`,
  `CREATE INDEX IF NOT EXISTS idx_fd_rates ON fd_rates(client_id, contract_id)`,
  `CREATE TABLE IF NOT EXISTS fd_stay_dates (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, stay_id INTEGER NOT NULL, contract_id INTEGER NOT NULL DEFAULT 0, from_date TEXT NOT NULL, to_date TEXT NOT NULL, blackout INTEGER NOT NULL DEFAULT 1, units INTEGER, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_fd_stay_dates ON fd_stay_dates(client_id, stay_id)`,
];
const _ready=new WeakMap();
const ensure=env=>onceForKey(_ready, env.DB, async()=>{ for(const s of FC_SCHEMA) await env.DB.prepare(s).run(); return true; });

const bad=(status, message, x={})=>Object.assign(new Error(message), {status, plain:true, ...x});
const parse=(s, d)=>{ try{ return JSON.parse(s)||d; }catch(e){ return d; } };
const rnd=()=>crypto.randomUUID(), clip=(v, n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const PROPERTY=['name','property_type','location','star_rating','room_types','price_from','currency','price_unit','amenities','description','status'], IMAGES=['image_url','image_url_2','image_url_3'];
// Another contract of the same stay carries on after this one.
const renewed=(c, all)=>all.some(o=>o.id!==c.id&&o.stay_id===c.stay_id&&o.end_date>c.end_date&&o.start_date<=fdAddDays(c.end_date, 1));
async function weekendOf(env, cid){ const w=parse((await env.DB.prepare(`SELECT data_json FROM fd_settings WHERE client_id=?`).bind(cid).first())?.data_json, {}).weekend; return Array.isArray(w)?w:FD_WEEKEND; }

/* 60 and 30 days before a contract ends, managers get one email each time. alert_at is the next day to write;
   it moves on before the email goes out, so two runs at once never send it twice. */
export async function fdContractsTick(env, deps, {now=new Date(), limit=40}={}){
  if(!env.DB||now.getUTCHours()<5) return 0;                                      // morning in the Gulf and India
  const today=now.toISOString().slice(0,10); let list, sent=0;
  try{ list=(await env.DB.prepare(`SELECT c.*, p.name AS stay FROM fd_contracts c JOIN fd_settings s ON s.client_id=c.client_id AND s.enabled=1 LEFT JOIN ta_properties p ON p.id=c.stay_id AND p.client_id=CAST(c.client_id AS TEXT) WHERE c.alert_at<>'' AND c.alert_at<=? AND c.removed_at='' ORDER BY c.alert_at LIMIT ?`).bind(today, limit).all()).results||[]; }
  catch(e){ if(/no such table/i.test(e.message)) return 0; throw e; }              // nobody uses contracts yet
  for(const c of list){
    const client=await deps.getClient(env, c.client_id); if(!client) continue;
    const left=fdDaysLeft(c.end_date, today), next=left>30?fdAddDays(c.end_date, -30):'';
    const mine=await env.DB.prepare(`UPDATE fd_contracts SET alert_at=? WHERE id=? AND alert_at=?`).bind(next, c.id, c.alert_at).run(); if(!mine.meta.changes||left<0) continue;
    const others=(await env.DB.prepare(`SELECT id, stay_id, start_date, end_date FROM fd_contracts WHERE client_id=? AND stay_id=? AND removed_at=''`).bind(c.client_id, c.stay_id).all()).results||[]; if(renewed(c, others)) continue;
    const settings=await tfLoadSettings(env, c.client_id), team=[client.authentik_email, ...Object.keys(parse(client.team_permissions, {}))].map(e=>String(e||'').trim().toLowerCase()).filter(e=>e.includes('@')), when=left===0?'today':`in ${left} ${left===1?'day':'days'}`, esc=s=>String(s).replace(/[&<>"]/g, x=>`&#${x.charCodeAt(0)};`), name=c.stay||'a hotel';
    for(const to of new Set(team)) if(fdRole(client, to, settings)==='manager') await deps.mail(env, to, `Contract with ${clip(name, 80)} ends ${when}`, `<p>The contract with <b>${esc(name)}</b>${c.ref?` (${esc(c.ref)})`:''} ends ${when}, on ${c.end_date}.</p><p>After that day its rates are not used for new quotations. Open Contracts &amp; Rates in Fazil Desk to renew it.</p>`);
    sent++;
  }
  return sent;
}

export async function fcHandle(request, env, deps, url, {cid, email, role, sees_money}){
  const path=url.pathname.slice('/fazil/'.length), get=request.method==='GET', json=x=>deps.json({ok:true, ...x}), at=new Date().toISOString(), today=todayIso(), db=(s, ...a)=>env.DB.prepare(s).bind(...a), all=async(s, ...a)=>(await db(s, ...a).all()).results||[], own=String(cid);
  const money=path.startsWith('contracts');
  if(money&&!sees_money) throw bad(403, 'Your login cannot see supplier costs. Ask the account owner.');
  if(money&&!get&&path!=='contracts/find'&&role!=='manager') throw bad(403, 'Only a manager can change contracts and rates.');
  await deps.properties(env); await ensure(env); await flEnsure(env);
  const body=get?{}:await request.json().catch(()=>({})), id=Number(get?url.searchParams.get('id'):body.id)||0;
  const property=async i=>{ const p=i&&await db(`SELECT * FROM ta_properties WHERE id=? AND client_id=?`, i, own).first(); if(!p) throw bad(404, 'This hotel or houseboat was not found. It may have been deleted.'); return p; };
  const contracts=()=>all(`SELECT * FROM fd_contracts WHERE client_id=? AND removed_at='' ORDER BY end_date DESC, id DESC`, cid);

  if(path==='stays'&&get){
    const [props, extra, dates, sup, files, deals]=await Promise.all([all(`SELECT * FROM ta_properties WHERE client_id=? ORDER BY name COLLATE NOCASE`, own), all(`SELECT * FROM fd_stays WHERE client_id=?`, cid), all(`SELECT id, stay_id, from_date, to_date, blackout, units, reason FROM fd_stay_dates WHERE client_id=? AND contract_id=0 AND to_date>=? ORDER BY from_date, id`, cid, today),
      all(`SELECT id, name, active FROM tf_suppliers WHERE client_id=? ORDER BY name`, cid), all(`SELECT id, doc_id FROM fd_files WHERE client_id=? AND kind='cover' AND is_current=1 AND removed_at=''`, cid), sees_money?contracts():[]]);
    const by=new Map(extra.map(x=>[x.property_id, x])), names=new Map(sup.map(s=>[s.id, s.name])), file=new Map(files.map(f=>[f.doc_id, f.id]));
    return json({suppliers:sup.filter(s=>s.active).map(s=>s.name), list:props.map(p=>{
      const x=by.get(p.id), d=parse(x?.data_json, {}), last=deals.filter(c=>c.stay_id===p.id&&c.end_date>=today)[0];
      return {id:p.id, version:x?.version||0, ...Object.fromEntries([...PROPERTY, ...IMAGES].map(k=>[k, p[k]??''])), ...fdCleanStay(d), supplier:names.get(x?.supplier_id)||'', photos:(d.photos||[]).filter(k=>file.has(k)).map(k=>({doc_id:k, id:file.get(k)})), dates:dates.filter(q=>q.stay_id===p.id),
        ...(sees_money?{contract:last?{id:last.id, end:last.end_date, days:fdDaysLeft(last.end_date, today)}:null}:{})};
    })});
  }
  if(path==='stays/save'&&!get){
    const old=id?await property(id):null, send=Object.fromEntries(PROPERTY.filter(k=>k in body).map(k=>[k, body[k]])), {values, error}=taPropertyClean(send, true);
    if(error||(!id&&!values.name)) throw bad(400, 'Enter the name.', {field:'name'});
    let sid=0; const sname=clip(body.supplier, 120);
    if(sname){
      const find=()=>db(`SELECT id FROM tf_suppliers WHERE client_id=? AND name=? COLLATE NOCASE ORDER BY active DESC LIMIT 1`, cid, sname).first();
      if(!await find()){ if(!sees_money) throw bad(403, 'This supplier is not in the list. Ask a manager to add it.', {field:'supplier'}); await db(`INSERT OR IGNORE INTO tf_suppliers (client_id, name, type, created_at) VALUES (?,?,'hotel',?)`, cid, sname, at).run(); }
      sid=(await find()).id;
    }
    const x=id?await db(`SELECT * FROM fd_stays WHERE client_id=? AND property_id=?`, cid, id).first():null, was=parse(x?.data_json, {}).photos||[], photos=Array.isArray(body.photos)?[...new Set(body.photos.map(String))].slice(0,12):was;
    if(photos.length||was.length){
      const links=await Promise.all(photos.map(k=>flLink(env, url, cid, k, 'cover'))); if(Array.isArray(body.photos)&&links.some(l=>!l)) throw bad(400, 'One of the photos is no longer available. Remove it and save again.');
      IMAGES.forEach((k, i)=>{ values[k]=links[i]||''; });                          // the first three go to customers
    }
    const data=JSON.stringify({...fdCleanStay(body), photos}), stamp=rnd(), keys=Object.keys(values);
    if(!id){
      const made=(await db(`INSERT INTO ta_properties (client_id, ${keys.join(', ')}) VALUES (?${',?'.repeat(keys.length)})`, own, ...Object.values(values)).run()).meta.last_row_id;
      try{ await db(`INSERT INTO fd_stays (client_id, property_id, supplier_id, data_json, version, stamp, updated_at, updated_by) VALUES (?,?,?,?,1,?,?,?)`, cid, made, sid, data, stamp, at, email).run(); }
      catch(e){ await db(`DELETE FROM ta_properties WHERE id=? AND client_id=?`, made, own).run(); throw e; }
      return json({id:made});
    }
    // One step: when a teammate saved first, neither part is changed.
    const r=await env.DB.batch([db(`INSERT INTO fd_stays (client_id, property_id) VALUES (?,?) ON CONFLICT DO NOTHING`, cid, id),
      db(`UPDATE fd_stays SET supplier_id=?, data_json=?, version=version+1, stamp=?, updated_at=?, updated_by=? WHERE client_id=? AND property_id=? AND version=?`, sid, data, stamp, at, email, cid, id, Number(body.version)||0),
      db(`UPDATE ta_properties SET ${keys.map(k=>`${k}=?`).join(', ')}, updated_at=datetime('now') WHERE id=? AND client_id=? AND EXISTS (SELECT 1 FROM fd_stays WHERE client_id=? AND property_id=? AND stamp=?)`, ...Object.values(values), old.id, own, cid, id, stamp)]);
    if(!r[1].meta.changes) throw bad(409, 'A teammate changed this while you were editing it. Close this window and open it again.', {code:'changed'});
    return json({id});
  }
  if(path==='stays/date'&&!get){
    await property(id);
    if(body.remove){ await db(`DELETE FROM fd_stay_dates WHERE client_id=? AND stay_id=? AND contract_id=0 AND id=?`, cid, id, Number(body.remove)||0).run(); return json({}); }
    const x=fdCleanDate(body); if(x.error) throw bad(400, x.error, {field:x.field});
    await db(`INSERT INTO fd_stay_dates (client_id, stay_id, from_date, to_date, blackout, units, reason, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?)`, cid, id, x.from_date, x.to_date, x.blackout, x.units, x.reason, at, email).run(); return json({});
  }
  if(path==='stays/remove'&&!get){
    await property(id);
    const r=await db(`DELETE FROM ta_properties WHERE id=? AND client_id=? AND NOT EXISTS (SELECT 1 FROM fd_contracts WHERE client_id=? AND stay_id=? AND removed_at='')`, id, own, cid, id).run();
    if(!r.meta.changes) throw bad(409, 'It has a contract. A manager must remove the contract first.');
    await env.DB.batch([db(`DELETE FROM fd_stays WHERE client_id=? AND property_id=?`, cid, id), db(`DELETE FROM fd_stay_dates WHERE client_id=? AND stay_id=?`, cid, id)]); return json({});
  }

  if(path==='contracts'&&get){
    const [list, props, n, docs, weekend]=await Promise.all([contracts(), all(`SELECT id, name, property_type, location FROM ta_properties WHERE client_id=?`, own), all(`SELECT contract_id, COUNT(*) AS n FROM fd_rates WHERE client_id=? GROUP BY contract_id`, cid), all(`SELECT id, doc_id, version FROM fd_files WHERE client_id=? AND kind='contract' AND is_current=1 AND removed_at=''`, cid), weekendOf(env, cid)]);
    const p=new Map(props.map(x=>[x.id, x])), rates=new Map(n.map(x=>[x.contract_id, x.n])), doc=new Map(docs.map(x=>[x.doc_id, x]));
    return json({weekend, can_edit:role==='manager', list:list.map(c=>({id:c.id, stay_id:c.stay_id, stay:p.get(c.stay_id)?.name||'Deleted hotel', kind:p.get(c.stay_id)?.property_type||'', location:p.get(c.stay_id)?.location||'', ref:c.ref, start_date:c.start_date, end_date:c.end_date, currency:c.currency, rates:rates.get(c.id)||0, days:fdDaysLeft(c.end_date, today),
      state:c.end_date<today?'ended':c.start_date>today?'later':'active', renewed:renewed(c, list), file:doc.get(c.doc_id)||null}))});
  }
  if(path==='contracts/one'&&get){
    const c=await db(`SELECT * FROM fd_contracts WHERE client_id=? AND id=? AND removed_at=''`, cid, id).first(); if(!c) throw bad(404, 'This contract was not found. It may have been removed.');
    const [rates, dates, file]=await Promise.all([all(`SELECT room, meal, trip, season, from_date, to_date, day_type, cost, extra_bed, child_bed, child_nobed FROM fd_rates WHERE client_id=? AND contract_id=? ORDER BY id`, cid, id), all(`SELECT from_date, to_date, reason FROM fd_stay_dates WHERE client_id=? AND contract_id=? ORDER BY from_date, id`, cid, id), db(`SELECT id, doc_id, name, version FROM fd_files WHERE client_id=? AND doc_id=? AND is_current=1 AND removed_at=''`, cid, c.doc_id).first()]);
    return json({id, version:c.version, data:{...Object.fromEntries(['stay_id','ref','start_date','end_date','currency','terms','child_terms'].map(k=>[k, c[k]])), rates, dates}, file:file||null});
  }
  if(get) return null;
  if(path==='contracts/save'){
    const x=fdCleanContract(body); if(x.error) throw bad(400, x.error, {field:x.field, row:x.row, part:x.part});
    const stay=(await property(Number(body.stay_id)||0)).id, doc=String(body.doc_id||'');
    if(doc&&!await db(`SELECT 1 FROM fd_files WHERE client_id=? AND doc_id=? AND kind='contract' AND is_current=1 AND removed_at=''`, cid, doc).first()) throw bad(400, 'The contract PDF was not found. Add it again.');
    // req: the same new contract sent twice (a slow connection) stays one contract.
    const req=/^[\w-]{8,60}$/.test(body.req||'')?body.req:rnd(), twin=id?null:await db(`SELECT id, version FROM fd_contracts WHERE client_id=? AND stamp=? AND removed_at=''`, cid, req).first(), use=id||twin?.id||0, v=twin?.version||Number(body.version)||0, stamp=use?rnd():req, alert=x.end_date>=today?fdAddDays(x.end_date, -60):'';
    const f=[stay, x.ref, x.start_date, x.end_date, x.currency, x.terms, x.child_terms], mine=`FROM fd_contracts c, json_each(?) j WHERE c.client_id=? AND c.stamp=?`, k=n=>`json_extract(j.value,'$.${n}')`, RATE=['room','meal','trip','season','from_date','to_date','day_type','cost','extra_bed','child_bed','child_nobed'];
    // One step. The rows below belong to this save only (stamp), so nothing changes when a teammate saved first.
    const r=await env.DB.batch([use?db(`UPDATE fd_contracts SET alert_at=CASE WHEN end_date=? THEN alert_at ELSE ? END, stay_id=?, ref=?, start_date=?, end_date=?, currency=?, terms=?, child_terms=?, doc_id=CASE WHEN ?='' THEN doc_id ELSE ? END, version=version+1, stamp=?, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND version=? AND removed_at=''`, x.end_date, alert, ...f, doc, doc, stamp, at, email, cid, use, v)
        :db(`INSERT INTO fd_contracts (client_id, stay_id, ref, start_date, end_date, currency, terms, child_terms, doc_id, alert_at, stamp, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, cid, ...f, doc, alert, stamp, at, email),
      ...['fd_rates','fd_stay_dates'].map(t=>db(`DELETE FROM ${t} WHERE client_id=? AND contract_id=(SELECT id FROM fd_contracts WHERE client_id=? AND stamp=?)`, cid, cid, stamp)),
      db(`INSERT INTO fd_rates (client_id, contract_id, ${RATE.join(', ')}) SELECT c.client_id, c.id, ${RATE.map(k).join(', ')} ${mine} ORDER BY j.key`, JSON.stringify(x.rates), cid, stamp),
      db(`INSERT INTO fd_stay_dates (client_id, stay_id, contract_id, from_date, to_date, blackout, reason, created_at, created_by) SELECT c.client_id, c.stay_id, c.id, ${k('from_date')}, ${k('to_date')}, 1, ${k('reason')}, c.updated_at, c.updated_by ${mine} ORDER BY j.key`, JSON.stringify(x.dates), cid, stamp)]);
    if(!r[0].meta.changes) throw bad(409, 'A teammate saved this contract while you were editing it.', {code:'changed', by:(await db(`SELECT updated_by FROM fd_contracts WHERE client_id=? AND id=?`, cid, use).first())?.updated_by||''});
    return json(await db(`SELECT id, version FROM fd_contracts WHERE client_id=? AND stamp=?`, cid, stamp).first());
  }
  if(path==='contracts/remove'){
    const c=await db(`SELECT doc_id FROM fd_contracts WHERE client_id=? AND id=? AND removed_at=''`, cid, id).first(); if(!c) return json({});
    await env.DB.batch([db(`UPDATE fd_contracts SET removed_at=?, alert_at='', updated_by=? WHERE client_id=? AND id=?`, at, email, cid, id), db(`DELETE FROM fd_stay_dates WHERE client_id=? AND contract_id=?`, cid, id), db(`UPDATE fd_files SET removed_at=? WHERE client_id=? AND doc_id=? AND kind='contract' AND removed_at=''`, at, cid, c.doc_id)]); return json({});
  }
  if(path==='contracts/settings'){
    const w=[...new Set((Array.isArray(body.weekend)?body.weekend:[]).map(Number))].filter(n=>Number.isInteger(n)&&n>=0&&n<=6).sort();
    await db(`UPDATE fd_settings SET data_json=json_set(data_json,'$.weekend',json(?)), updated_at=?, updated_by=? WHERE client_id=?`, JSON.stringify(w), at, email, cid).run(); return json({weekend:w});
  }
  if(path==='contracts/find') return json(await fcFind(env, cid, body));
  return null;
}

/* The cost of the given nights in every contract that has a rate for them. Also used for quotations (fazil-quotes.js),
   which copies the answer into the line. → {list, more} with costs: the caller decides who may see them. */
export async function fcReady(env, deps){ await deps.properties(env); await ensure(env); }
export async function fcFind(env, cid, body){
  const db=(q, ...a)=>env.DB.prepare(q).bind(...a), all=async(q, ...a)=>(await db(q, ...a).all()).results||[], own=String(cid);
  const trip=body.trip==='day'?'day':'night', from=clip(body.from, 10), to=trip==='day'?from:clip(body.to, 10), ok=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&!isNaN(Date.parse(d)), n=(k, d=0)=>Math.max(d, Math.min(99, Math.floor(Number(body[k])||0))), stay=Number(body.stay_id)||0, q=clip(body.q, 80).toLowerCase();
  if(!ok(from)) throw bad(400, 'Enter the first day.', {field:'from'}); if(trip==='night'&&(!ok(to)||to<=from)) throw bad(400, 'The last day must be after the first day.', {field:'to'}); if(fdDaysLeft(to, from)>90) throw bad(400, 'Choose 90 nights or fewer.', {field:'to'});
  const last=trip==='day'?from:fdAddDays(to, -1), need={rooms:n('rooms', 1), extra_bed:n('extra_bed'), child_bed:n('child_bed'), child_nobed:n('child_nobed')};
  const [props, deals, rates, dates, weekend]=await Promise.all([all(`SELECT id, name, property_type, location FROM ta_properties WHERE client_id=?`, own), all(`SELECT * FROM fd_contracts WHERE client_id=? AND removed_at='' AND start_date<=? AND end_date>=?`, cid, last, from),
    all(`SELECT r.* FROM fd_rates r JOIN fd_contracts c ON c.id=r.contract_id AND c.client_id=r.client_id WHERE r.client_id=? AND c.removed_at='' AND r.trip=? AND r.from_date<=? AND r.to_date>=?`, cid, trip, last, from), all(`SELECT * FROM fd_stay_dates WHERE client_id=? AND from_date<=? AND to_date>=? ORDER BY id`, cid, last, from), weekendOf(env, cid)]);
  const list=[];
  for(const p of props){
    if(stay?p.id!==stay:q&&!`${p.name} ${p.location||''}`.toLowerCase().includes(q)) continue;
    const cs=deals.filter(c=>c.stay_id===p.id).map(c=>({...c, rates:rates.filter(r=>r.contract_id===c.id)})), kinds=new Map(cs.flatMap(c=>c.rates).map(r=>[r.room.trim().toLowerCase()+'|'+r.meal, r]));
    for(const r of kinds.values()){ const nights=fdStayNights({contracts:cs, dates:dates.filter(d=>d.stay_id===p.id), room:r.room, meal:r.meal, trip, from, to, weekend}); list.push({stay_id:p.id, stay:p.name, kind:p.property_type, location:p.location||'', room:r.room, meal:r.meal, trip, nights, ...fdStayTotal(nights, need)}); }
  }
  const rank={ok:0, part:1, full:2, blackout:3}, sum=x=>Object.values(x.total)[0]||0, cur=x=>Object.keys(x.total)[0]||'~';
  return {list:list.sort((a, b)=>rank[a.status]-rank[b.status]||cur(a).localeCompare(cur(b))||sum(a)-sum(b)).slice(0,100), more:list.length>100};
}
