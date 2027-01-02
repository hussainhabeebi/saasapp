// Fazil Desk: Umrah packages (rules are in fazil.js). Called by fazil-routes.js after it has checked the account.
//
//   GET  /fazil/umrah                 all packages with their next departure, price and seats
//   GET  /fazil/umrah/one?id=         one with all departures and prices; costs only for roles that may see them
//   POST /fazil/umrah/total           {id, date, adults, children, infants} what a family pays, for each kind of room
//   POST /fazil/umrah/save | pdf | unlink | remove      managers and accounts only
//
// The package stays in the account's own Umrah table, which the WhatsApp bot reads: name, hotels, the next departure,
// its free seats and the lowest price. All departures and prices are kept here. rec_json holds a change until it has
// reached that record; due_at is when the record must be looked at again (a departure has passed, or a copy failed).
//
// Seats are counted in one place only: in Umrah & Visa Ops when the departure is linked to one there, else as typed.
// The bot takes the pilgrims listed on the record off "seats" itself, so they are added back for a linked departure.
import {onceForKey} from './isolate-once.js';
import {todayIso} from './travel-accounts.js';
import {uoOn} from './umrah-ops.js';
import {FD_SHARING, FD_UMODES, fdAddDays, fdCleanUmrah, fdNextDate, fdUmrahFrom, fdUmrahTotal} from './fazil.js';
import {flEnsure, flLink} from './fazil-library.js';

// Same as the last tables of migrations/0167_fazil_quotes.sql.
export const FU_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS fd_umrah (client_id INTEGER NOT NULL, group_id INTEGER NOT NULL, data_json TEXT NOT NULL DEFAULT '{}', rec_json TEXT NOT NULL DEFAULT '{}', doc_id TEXT NOT NULL DEFAULT '', due_at TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, stamp TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, group_id))`,
  `CREATE INDEX IF NOT EXISTS idx_fd_umrah_due ON fd_umrah(due_at) WHERE due_at<>''`,
  `CREATE TABLE IF NOT EXISTS fd_umrah_prices (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, group_id INTEGER NOT NULL, date TEXT NOT NULL, mode TEXT NOT NULL, sharing TEXT NOT NULL DEFAULT '', pax TEXT NOT NULL, price REAL NOT NULL, cost REAL, UNIQUE(client_id, group_id, date, mode, sharing, pax))`,
];
const _ready=new WeakMap();
export const fuEnsure=env=>onceForKey(_ready, env.DB, async()=>{ for(const s of FU_SCHEMA) await env.DB.prepare(s).run(); return true; });

const bad=(status, message, x={})=>Object.assign(new Error(message), {status, plain:true, ...x});
const parse=(s, d)=>{ try{ return JSON.parse(s)||d; }catch(e){ return d; } }, now=()=>new Date().toISOString(), later=ms=>new Date(Date.now()+ms).toISOString();
const tableOf=c=>parse(c?.ta_table_ids||'{}', {}).umrah_groups||'', recs=t=>`api/v2/tables/${encodeURIComponent(t)}/records`, day=v=>String(v||'').slice(0,10);
const pilgrims=r=>{ const p=typeof r?.pilgrims==='string'?parse(r.pilgrims, []):r?.pilgrims; return Array.isArray(p)?p.length:0; };
const REC=['name','currency','makkah_hotel','madinah_hotel','makkah_nights','madinah_nights','transport','notes'], KEY='client_id=? AND group_id=?';

// Departures of Umrah & Visa Ops with their free seats: confirmed bookings and holds that are still running are taken.
async function opsDepartures(env, c, cid){
  if(!uoOn(c)) return [];
  try{
    const r=(await env.DB.prepare(`SELECT d.id, d.code, d.package, d.depart_date, d.return_date, d.status, COALESCE(SUM(b.allocated),0) AS total, COALESCE(SUM(MAX(0, b.allocated-(SELECT COALESCE(SUM(k.seats),0) FROM uo_bookings k WHERE k.client_id=b.client_id AND k.bus_id=b.id AND (k.status='confirmed' OR (k.status='hold' AND k.hold_expires_at>?))))),0) AS left
      FROM uo_departures d LEFT JOIN uo_buses b ON b.departure_id=d.id AND b.client_id=d.client_id WHERE d.client_id=? AND d.depart_date>=? GROUP BY d.id ORDER BY d.depart_date`).bind(now(), cid, todayIso()).all()).results||[];
    return r.filter(d=>!/^cancel/i.test(d.status||''));
  }catch(e){ if(/no such table/i.test(e.message)) return []; throw e; }
}
// Free seats of one departure → {left, total, ops}; left null = nobody entered the seats.
function seatsOf(d, ops, taken, first){
  const o=d.departure_id&&ops.find(x=>x.id===d.departure_id); if(o) return {left:o.left, total:o.total, ops:true};
  return d.seats==null?{left:null, total:null, ops:false}:{left:Math.max(0, d.seats-(first?taken:0)), total:d.seats, ops:false};
}
async function readOne(env, deps, t, cid, id){ const r=await deps.nc(env, `${recs(t)}?where=(Id,eq,${id})~and(client_id,eq,${cid})&limit=1`).catch(()=>null); if(!r?.ok) throw bad(502, 'The package could not be read right now. Try again in a minute.'); return ((await r.json().catch(()=>({}))).list||[])[0]||null; }

/* Copies the package, its next departure, free seats and lowest price to the record. true = the record is right. */
async function publish(env, deps, c, id){
  const cid=Number(c.Id), t=tableOf(c); if(!t) return false; const x=await env.DB.prepare(`SELECT * FROM fd_umrah WHERE ${KEY}`).bind(cid, id).first(); if(!x) return true;
  let ok=false, gone=false, next=null;
  try{
    const row=await readOne(env, deps, t, cid, id); if(!row) gone=true;
    else{
      const data=parse(x.data_json, {}), rec=parse(x.rec_json, {}), prices=(await env.DB.prepare(`SELECT * FROM fd_umrah_prices WHERE ${KEY}`).bind(cid, id).all()).results||[]; next=fdNextDate(data.dates||[], todayIso());
      const set={...(rec.pending?Object.fromEntries(REC.map(k=>[k, rec[k]??''])):{}), ...(rec.pdf!=null?{pdf_url:rec.pdf}:{})};
      if(next){ const s=seatsOf(next, next.departure_id?await opsDepartures(env, c, cid):[], 0, false), n=pilgrims(row); Object.assign(set, {departure_date:next.date, return_date:next.return_date||null, price_per_pax:fdUmrahFrom(prices, next.date), ...(s.left==null?{}:{seats:s.ops?s.left+n:s.left})}); }
      else if((data.dates||[]).length) set.seats=0;                                  // every departure has passed
      const same=Object.entries(set).every(([k, v])=>k.endsWith('_date')?day(row[k])===day(v):String(row[k]??'')===String(v??''));
      ok=same||!!(await deps.nc(env, recs(t), {method:'PATCH', body:{Id:id, ...set}}))?.ok;
    }
  }catch(e){ ok=false; }
  // A linked departure is looked at every 15 minutes: seats are sold in Umrah & Visa Ops.
  const due=gone?'':!ok?later(120000):next?next.departure_id?later(900000):fdAddDays(next.date, 1)+'T00:01:00.000Z':'', rec=parse(x.rec_json, {});
  await env.DB.prepare(`UPDATE fd_umrah SET due_at=?${ok?', rec_json=?':''} WHERE ${KEY} AND stamp=?`).bind(due, ...(ok?[JSON.stringify({currency:rec.currency})]:[]), cid, id, x.stamp).run();
  return ok;
}
// Every minute: packages whose departure has passed, that are linked to Umrah & Visa Ops, or that were not copied yet.
export async function fdUmrahTick(env, deps, {limit=30}={}){
  if(!env.DB) return 0; let l; try{ l=(await env.DB.prepare(`SELECT u.client_id, u.group_id FROM fd_umrah u JOIN fd_settings s ON s.client_id=u.client_id AND s.enabled=1 WHERE u.due_at<>'' AND u.due_at<=? ORDER BY u.due_at LIMIT ?`).bind(now(), limit).all()).results||[]; }catch(e){ if(/no such table/i.test(e.message)) return 0; throw e; }
  for(const u of l){ const c=await deps.getClient(env, u.client_id); if(c) await publish(env, deps, c, u.group_id); } return l.length;
}

export async function fuHandle(request, env, deps, url, {cid, c, email, sees_money}){
  const path=url.pathname.slice('/fazil/umrah'.length).replace(/^\//,''), get=request.method==='GET', json=x=>deps.json({ok:true, ...x}), at=now(), today=todayIso(), db=(s, ...a)=>env.DB.prepare(s).bind(...a), all=async(s, ...a)=>(await db(s, ...a).all()).results||[], t=tableOf(c);
  await fuEnsure(env); await flEnsure(env); if(!t) throw bad(409, 'Umrah packages are not set up yet.', {code:'no_table'});
  const body=get?{}:await request.json().catch(()=>({})), id=Number(get?url.searchParams.get('id'):body.id)||0;
  const cost=p=>sees_money?p:{date:p.date, mode:p.mode, sharing:p.sharing, pax:p.pax, price:p.price}, file=doc=>doc?db(`SELECT id, doc_id, version, uploaded_at AS at FROM fd_files WHERE client_id=? AND doc_id=? AND is_current=1 AND removed_at=''`, cid, doc).first():null;
  // A package made before Fazil Desk has its one departure and price on the record itself.
  const dataOf=(x, r)=>{ const d=parse(x?.data_json, {}); return {...d, dates:x?d.dates||[]:day(r.departure_date)?[{date:day(r.departure_date), return_date:day(r.return_date), seats:r.seats===''||r.seats==null?null:Number(r.seats), departure_id:0}]:[]}; };
  const recOf=(x, r)=>{ const w=parse(x?.rec_json, {}); return Object.fromEntries(REC.map(k=>[k, (w.pending?w[k]:r[k]??(k==='currency'?w[k]:''))??''])); };

  if(!path&&get){
    const out=[]; for(let off=0; off<1000; off+=200){ const r=await deps.nc(env, `${recs(t)}?where=(client_id,eq,${cid})&sort=-Id&limit=200&offset=${off}`).catch(()=>null); if(!r?.ok) throw bad(502, 'Umrah packages could not be loaded right now. Try again in a minute.'); const l=(await r.json().catch(()=>({}))).list||[]; out.push(...l); if(l.length<200) break; }
    const [X, P, D, ops]=await Promise.all([all(`SELECT * FROM fd_umrah WHERE client_id=?`, cid), all(`SELECT * FROM fd_umrah_prices WHERE client_id=?`, cid), all(`SELECT id, doc_id, version FROM fd_files WHERE client_id=? AND kind='umrah' AND is_current=1 AND removed_at=''`, cid), opsDepartures(env, c, cid)]);
    const by=new Map(X.map(x=>[x.group_id, x])), doc=new Map(D.map(f=>[f.doc_id, f]));
    return json({can_edit:sees_money, list:out.map(r=>{
      const gid=Number(r.Id), x=by.get(gid), d=dataOf(x, r), rec=recOf(x, r), next=fdNextDate(d.dates, today), prices=P.filter(p=>p.group_id===gid);
      return {id:gid, ...rec, next:next?.date||'', return_date:next?.return_date||'', dates:d.dates.filter(q=>q.date>=today).length, from:next&&x?fdUmrahFrom(prices, next.date):Number(r.price_per_pax)||0, seats:next?seatsOf(next, ops, pilgrims(r), true):null, waiting:!!x&&parse(x.rec_json, {}).pending===1, file:doc.get(x?.doc_id)||null, pdf:String(r.pdf_url||'')};
    })});
  }
  const load=async()=>{
    const [r, x, prices, ops]=await Promise.all([readOne(env, deps, t, cid, id), db(`SELECT * FROM fd_umrah WHERE ${KEY}`, cid, id).first(), all(`SELECT date, mode, sharing, pax, price, cost FROM fd_umrah_prices WHERE ${KEY} ORDER BY id`, cid, id), opsDepartures(env, c, cid)]);
    if(!r) throw bad(404, 'This Umrah package was not found. It may have been deleted.');
    const d=dataOf(x, r), next=fdNextDate(d.dates, today), old=!x&&d.dates[0]&&Number(r.price_per_pax)>0?[{date:d.dates[0].date, mode:'flight', sharing:'quad', pax:'adult', price:Number(r.price_per_pax), cost:null}]:[];
    return {r, x, prices:x?prices:old, ops, d:{...d, dates:d.dates.map(q=>({...q, free:seatsOf(q, ops, pilgrims(r), q===next)}))}};
  };
  const OPS=o=>o.map(d=>({id:d.id, date:d.depart_date, return_date:d.return_date, name:[d.code, d.package].filter(Boolean).join(' · '), left:d.left, total:d.total}));
  if(path==='one'&&get){
    if(!id) return json({id:0, version:0, can_edit:sees_money, ops:OPS(await opsDepartures(env, c, cid)), data:{dates:[]}, prices:[]});
    const {r, x, prices, ops, d}=await load(); return json({id, version:x?.version||0, can_edit:sees_money, ops:OPS(ops), ops_on:uoOn(c), data:{...d, ...recOf(x, r)}, prices:prices.map(cost), pilgrims:pilgrims(r), file:await file(x?.doc_id), pdf:String(r.pdf_url||'')});
  }
  if(path==='total'&&!get){
    const {prices, d}=await load(), date=day(body.date), q=d.dates.find(v=>v.date===date); if(!q) throw bad(400, 'Choose a departure date.', {field:'date'});
    const n={adults:body.adults, children:body.children, infants:body.infants}, list=[];
    for(const mode of FD_UMODES) for(const sharing of FD_SHARING) if(prices.some(p=>p.date===date&&p.mode===mode&&p.sharing===sharing&&p.pax==='adult')){ const {cost:k, rows, ...x}=fdUmrahTotal(prices, {date, mode, sharing, ...n}); list.push({mode, sharing, ...x, rows:rows.map(({cost:z, ...y})=>sees_money?{...y, cost:z}:y), ...(sees_money?{cost:k, margin:k==null?null:Math.round((x.total-k)*100)/100}:{})}); }
    return json({list, free:q.free});
  }
  if(get) return null;
  if(!sees_money) throw bad(403, 'Only a manager or accounts can change Umrah packages and prices.');
  if(path==='save'){
    const x=fdCleanUmrah(body); if(x.error) throw bad(400, x.error, {field:x.field, row:x.row, part:'dates'}); if(!x.data.dates.length) throw bad(400, 'Add at least one departure date.', {field:'dates'});
    await deps.columns(env, t, {currency:'SingleLineText', pdf_url:'LongText'}).catch(()=>{});
    let gid=id, made=0; const stamp=crypto.randomUUID(), rec=JSON.stringify({...x.rec, pending:1}), data=JSON.stringify(x.data);
    if(!gid){
      const next=fdNextDate(x.data.dates, today), r=await deps.nc(env, recs(t), {method:'POST', body:{client_id:String(cid), ...x.rec, departure_date:next?.date||null, return_date:next?.return_date||null, seats:0, price_per_pax:next?fdUmrahFrom(x.prices, next.date):0, pilgrims:'[]', created_at:today}}).catch(()=>null), d=r?.ok?await r.json().catch(()=>null):null;
      gid=made=Number((Array.isArray(d)?d[0]:d)?.Id)||0; if(!made) throw bad(502, 'The package was not saved. Look at the list before you try again.');
    }else if(!await readOne(env, deps, t, cid, gid)) throw bad(404, 'This Umrah package was not found. It may have been deleted.');
    try{
      const v=Number(body.version)||0, mine=`EXISTS (SELECT 1 FROM fd_umrah WHERE ${KEY} AND stamp=?)`;
      const r=await env.DB.batch([v?db(`UPDATE fd_umrah SET data_json=?, rec_json=json_patch(rec_json, ?), due_at=?, version=version+1, stamp=?, updated_at=?, updated_by=? WHERE ${KEY} AND version=?`, data, rec, at, stamp, at, email, cid, gid, v)
          :db(`INSERT INTO fd_umrah (client_id, group_id, data_json, rec_json, due_at, stamp, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, cid, gid, data, rec, at, stamp, at, email),
        db(`DELETE FROM fd_umrah_prices WHERE ${KEY} AND ${mine}`, cid, gid, cid, gid, stamp),
        db(`INSERT INTO fd_umrah_prices (client_id, group_id, date, mode, sharing, pax, price, cost) SELECT ?, ?, ${['date','mode','sharing','pax','price','cost'].map(k=>`json_extract(j.value,'$.${k}')`).join(', ')} FROM json_each(?) j WHERE ${mine} ORDER BY j.key`, cid, gid, JSON.stringify(x.prices), cid, gid, stamp)]);
      if(!r[0].meta.changes) throw bad(409, 'A teammate saved this package while you were editing it.', {code:'changed', by:(await db(`SELECT updated_by FROM fd_umrah WHERE ${KEY}`, cid, gid).first())?.updated_by||''});
    }catch(e){ if(made) await deps.nc(env, recs(t), {method:'DELETE', body:{Id:made}}).catch(()=>{}); throw e; }
    const synced=await publish(env, deps, c, gid); return json({id:gid, version:(await db(`SELECT version FROM fd_umrah WHERE ${KEY}`, cid, gid).first()).version, synced});
  }
  if(path==='pdf'){
    const link=await flLink(env, url, cid, String(body.doc_id||''), 'umrah'); if(!link) throw bad(400, 'The PDF was not found. Add it again.');
    const r=await db(`UPDATE fd_umrah SET doc_id=?, rec_json=json_set(rec_json,'$.pdf',?), stamp=?, due_at=? WHERE ${KEY}`, body.doc_id, link, crypto.randomUUID(), at, cid, id).run(); if(!r.meta.changes) throw bad(400, 'Save the package first.');
    return json({synced:await publish(env, deps, c, id), file:await file(body.doc_id)});
  }
  // The PDF is taken away under Documents: the bot must not send a link that no longer opens.
  if(path==='unlink'){
    const doc=String(body.doc_id||''), l=doc?await all(`SELECT group_id FROM fd_umrah WHERE client_id=? AND doc_id=?`, cid, doc):[];
    for(const u of l){ await db(`UPDATE fd_umrah SET doc_id='', rec_json=json_set(rec_json,'$.pdf',''), stamp=?, due_at=? WHERE ${KEY}`, crypto.randomUUID(), at, cid, u.group_id).run(); await publish(env, deps, c, u.group_id); } return json({});
  }
  if(path==='remove'){
    const {r, x}=await load(); if(pilgrims(r)) throw bad(409, 'This package has pilgrims in its list. Take them out first, in Pilgrims and photos.');
    const d=await deps.nc(env, recs(t), {method:'DELETE', body:{Id:id}}).catch(()=>null); if(!d?.ok&&d?.status!==404) throw bad(502, 'The package was not deleted. Try again in a minute.');
    await env.DB.batch([db(`DELETE FROM fd_umrah WHERE ${KEY}`, cid, id), db(`DELETE FROM fd_umrah_prices WHERE ${KEY}`, cid, id), ...(x?.doc_id?[db(`UPDATE fd_files SET removed_at=? WHERE client_id=? AND doc_id=? AND removed_at=''`, at, cid, x.doc_id)]:[])]); return json({});
  }
  return null;
}
