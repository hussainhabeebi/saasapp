// Fazil Desk: Quotations (rules are in fazil.js). Called by fazil-routes.js after it has checked the account.
//
//   GET  /fazil/quotes                    all quotations, one line each
//   GET  /fazil/quotes/one?id=            one with its lines and older versions; &no= gives an older version
//   GET  /fazil/quotes/rate?from=&to=     today's exchange rate, or null
//   POST /fazil/quotes/find               hotels with a contract rate for the dates; costs only for roles that may see them
//   POST /fazil/quotes/save | sent | remove
//   POST /fazil/quotes/answer             {id, part:'hotel'|'tour'|'all', answer, trip_id?, trip_status?, reason?}
//
// A sales login never receives cost, supplier, exchange rate or margin, and what it sends about them is ignored: the
// server keeps the costs that are already on the line, and reads a contract's cost itself.
// A contract rate is copied into the line. Changing the contract later changes no quotation.
// Accepting a part puts its lines in the trip as Trip File services. trip_id and service_id are kept, so accepting
// twice, two people accepting at once, or trying again after a broken connection still gives one trip.
import {onceForKey} from './isolate-once.js';
import {m2, tfLoadSettings, tfSnapFromTrip, tfUpsertSnaps, todayIso} from './travel-accounts.js';
import {tpEnsureSchema, tpClean, TP_TYPE_LABEL} from './trip-file.js';
import {tsSyncTrip} from './trip-sync.js';
import {accountCurrency} from './books-link.js';
import {ltFxRates, ltFxRate} from './live-travel-fx.js';
import {fcFind, fcReady} from './fazil-contracts.js';
import {fuEnsure} from './fazil-umrah.js';
import {fdCleanQuote, fdQuoteParts, fdQuoteState, fdQuoteTotals, fdQuoteWaits, fdLineMoney, fdAddDays} from './fazil.js';

// Same as the first three tables of migrations/0167_fazil_quotes.sql.
export const FQ_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS fd_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no INTEGER NOT NULL, lead_id INTEGER NOT NULL DEFAULT 0, trip_id INTEGER NOT NULL DEFAULT 0, trip_made INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', type TEXT NOT NULL, quote_version INTEGER NOT NULL DEFAULT 1, currency TEXT NOT NULL, start_date TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '', valid_until TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '', hotel_answer TEXT NOT NULL DEFAULT '', tour_answer TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', busy_at TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, stamp TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', removed_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, no))`,
  `CREATE TABLE IF NOT EXISTS fd_quote_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, quote_id INTEGER NOT NULL, key TEXT NOT NULL, pos INTEGER NOT NULL DEFAULT 0, part TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '', qty REAL NOT NULL DEFAULT 1, sell REAL NOT NULL DEFAULT 0, cost REAL, cost_currency TEXT NOT NULL DEFAULT '', rate REAL, supplier TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'manual', rate_json TEXT NOT NULL DEFAULT '', service_id INTEGER NOT NULL DEFAULT 0, UNIQUE(quote_id, key))`,
  `CREATE TABLE IF NOT EXISTS fd_quote_versions (quote_id INTEGER NOT NULL, no INTEGER NOT NULL, client_id INTEGER NOT NULL, data_json TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT '', by TEXT NOT NULL DEFAULT '', PRIMARY KEY(quote_id, no))`,
];
const _ready=new WeakMap();
const ensure=env=>onceForKey(_ready, env.DB, async()=>{ for(const s of FQ_SCHEMA) await env.DB.prepare(s).run(); return true; });

const bad=(status, message, x={})=>Object.assign(new Error(message), {status, plain:true, ...x});
const parse=(s, d)=>{ try{ return JSON.parse(s)||d; }catch(e){ return d; } };
const clip=(v, n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n), rnd=()=>crypto.randomUUID(), ref=q=>`Q-${q.no}`;
const recs=t=>`api/v2/tables/${encodeURIComponent(t)}/records`, tripsOf=c=>parse(c?.ta_table_ids||'{}', {}).bookings||'';
const PARTNAME={hotel:'The hotel', tour:'The tour'};
const TRIP_COLS={lead_id:'SingleLineText', return_date:'SingleLineText', destination:'SingleLineText', adults:'SingleLineText', children:'SingleLineText', source:'SingleLineText', assigned_to:'SingleLineText', status_changed_at:'SingleLineText', created_at:'SingleLineText', quote_ref:'SingleLineText'};

async function fxRate(env, from, to){ if(from===to) return 1; const R=await ltFxRates(env, {allowFetch:false}).catch(()=>null), r=R?ltFxRate(from, to, R.rates):null; return r>0?Math.round(r*1e6)/1e6:null; }
const lineOut=(l, money)=>({key:l.key, part:l.part, type:l.type, title:l.title, details:l.details, start_date:l.start_date, end_date:l.end_date, qty:l.qty, sell:l.sell, locked:l.service_id>0, service_id:l.service_id, source:l.source, has_cost:l.cost!=null,
  ...(money?{cost:l.cost, cost_currency:l.cost_currency, rate:l.rate, supplier:l.supplier, copy:parse(l.rate_json, null)}:{})});
const totals=(lines, cur, money)=>{ const t=fdQuoteTotals(lines, cur); return money?t:Object.fromEntries(Object.entries(t).map(([k, x])=>[k, {lines:x.lines, sell:x.sell}])); };
const headOut=(q, today)=>({id:q.id, ref:ref(q), version:q.version, quote_version:q.quote_version, state:fdQuoteState(q, today), waits:fdQuoteWaits(q, today), to_send:!q.sent_at, type:q.type, name:q.name, phone:q.phone, lead_id:q.lead_id, trip_id:q.trip_id, currency:q.currency, start_date:q.start_date, end_date:q.end_date, valid_until:q.valid_until, sent_at:q.sent_at, hotel_answer:q.hotel_answer, tour_answer:q.tour_answer, reason:q.reason, created_by:q.created_by, updated_at:q.updated_at, updated_by:q.updated_by});

// For Home: sent and not answered, and how many of those end within two days.
export async function fqCounts(env, cid){
  let l; try{ l=(await env.DB.prepare(`SELECT type, sent_at, valid_until, hotel_answer, tour_answer FROM fd_quotes WHERE client_id=? AND removed_at='' AND sent_at<>''`).bind(cid).all()).results||[]; }catch(e){ if(/no such table/i.test(e.message)) return {waiting:0, ending:0}; throw e; }
  const today=todayIso(), w=l.filter(q=>fdQuoteWaits(q, today)); return {waiting:w.length, ending:w.filter(q=>q.valid_until&&q.valid_until<=fdAddDays(today, 2)).length};
}

export async function fqHandle(request, env, deps, url, {cid, c, email, role, sees_money}){
  const path=url.pathname.slice('/fazil/quotes'.length).replace(/^\//,''), get=request.method==='GET', json=x=>deps.json({ok:true, ...x}), at=new Date().toISOString(), today=todayIso(), db=(s, ...a)=>env.DB.prepare(s).bind(...a), all=async(s, ...a)=>(await db(s, ...a).all()).results||[];
  await ensure(env);
  const body=get?{}:await request.json().catch(()=>({})), id=Number(get?url.searchParams.get('id'):body.id)||0;
  const quote=async()=>{ const q=id&&await db(`SELECT * FROM fd_quotes WHERE client_id=? AND id=? AND removed_at=''`, cid, id).first(); if(!q) throw bad(404, 'This quotation was not found. It may have been deleted.'); return q; };
  const linesOf=i=>all(`SELECT * FROM fd_quote_lines WHERE client_id=? AND quote_id=? ORDER BY pos, id`, cid, i);
  const whole=async i=>{ const q=await db(`SELECT * FROM fd_quotes WHERE client_id=? AND id=?`, cid, i).first(), [L, V]=await Promise.all([linesOf(i), all(`SELECT no, sent_at, by FROM fd_quote_versions WHERE client_id=? AND quote_id=? ORDER BY no DESC`, cid, i)]); return {...headOut(q, today), data:parse(q.data_json, {}), lines:L.map(l=>lineOut(l, sees_money)), totals:totals(L, q.currency, sees_money), versions:V}; };

  if(!path&&get){
    const [Q, L]=await Promise.all([all(`SELECT * FROM fd_quotes WHERE client_id=? AND removed_at='' ORDER BY id DESC LIMIT 1000`, cid), all(`SELECT quote_id, part, qty, sell, cost, cost_currency, rate FROM fd_quote_lines WHERE client_id=?`, cid)]), by=new Map();
    for(const l of L) (by.get(l.quote_id)||by.set(l.quote_id, []).get(l.quote_id)).push(l);
    return json({list:Q.map(q=>{ const d=parse(q.data_json, {}); return {...headOut(q, today), title:d.title||'', destination:d.destination||'', totals:totals(by.get(q.id)||[], q.currency, sees_money)}; })});
  }
  if(path==='one'&&get){
    const no=Number(url.searchParams.get('no'))||0, q=await quote(); if(!no) return json(await whole(q.id));
    const v=await db(`SELECT * FROM fd_quote_versions WHERE client_id=? AND quote_id=? AND no=?`, cid, id, no).first(); if(!v) throw bad(404, 'This version was not found.');
    const x=parse(v.data_json, {}); return json({...headOut({...q, ...x.head, quote_version:no, sent_at:v.sent_at}, today), old:true, data:x.data||{}, lines:(x.lines||[]).map(l=>lineOut(l, sees_money)), totals:totals(x.lines||[], x.head?.currency||q.currency, sees_money)});
  }
  if(path==='rate'&&get){ const k=n=>clip(url.searchParams.get(n), 3).toUpperCase(); return json({rate:await fxRate(env, k('from'), k('to'))}); }
  if(get) return null;

  if(path==='find'){
    await fcReady(env, deps); const r=await fcFind(env, cid, body); if(sees_money) return json(r);
    const rank={ok:0, part:1, full:2, blackout:3};                                  // in an order that says nothing about cost
    return json({more:r.more, list:r.list.map(x=>({...Object.fromEntries(['stay_id','stay','kind','location','room','meal','trip','units','status','missing'].map(k=>[k, x[k]])), nights:x.nights.map(n=>({date:n.date, status:n.status, ...(n.status==='blackout'?{reason:n.reason}:{})}))})).sort((a, b)=>rank[a.status]-rank[b.status]||a.stay.localeCompare(b.stay)||a.room.localeCompare(b.room))});
  }

  // The cost of a line that was just picked, read here and never taken from what a sales login sends.
  const priced=async(p, currency)=>{
    let hit=null;
    if(p.umrah){
      await fuEnsure(env); const pax=clip(p.pax, 10), r=await db(`SELECT cost FROM fd_umrah_prices WHERE client_id=? AND group_id=? AND date=? AND mode=? AND sharing=? AND pax=?`, cid, Number(p.umrah)||0, clip(p.date, 10), clip(p.mode, 10), pax==='infant'?'':clip(p.sharing, 10), pax).first(), g=await db(`SELECT rec_json FROM fd_umrah WHERE client_id=? AND group_id=?`, cid, Number(p.umrah)||0).first();
      hit={cost:r?.cost??null, cost_currency:parse(g?.rec_json, {}).currency||currency, supplier:'', copy:{umrah:Number(p.umrah), date:clip(p.date, 10), mode:clip(p.mode, 10), sharing:clip(p.sharing, 10), pax}};
    }else{
      await fcReady(env, deps); const f={trip:p.trip==='day'?'day':'night', from:clip(p.from, 10), to:clip(p.to, 10), rooms:p.rooms, extra_bed:p.extra_bed, child_bed:p.child_bed, child_nobed:p.child_nobed, stay_id:Number(p.stay_id)||-1};
      const r=(await fcFind(env, cid, f)).list.find(x=>x.room.trim().toLowerCase()===clip(p.room, 80).toLowerCase()&&x.meal===String(p.meal||'')); if(!r) return null;
      const T=Object.entries(r.total), one=r.status!=='part'&&T.length===1&&r.nights.every(n=>n.status==='rate'), s=await db(`SELECT s.name FROM fd_stays y JOIN tf_suppliers s ON s.id=y.supplier_id AND s.client_id=y.client_id WHERE y.client_id=? AND y.property_id=?`, cid, r.stay_id).first();
      hit={cost:one?T[0][1]:null, cost_currency:one?T[0][0]:currency, supplier:s?.name||'', copy:{...f, room:r.room, meal:r.meal, stay:r.stay, status:r.status, missing:r.missing, total:r.total, nights:r.nights, at}};
    }
    return hit;
  };

  if(path==='save'){
    const x=fdCleanQuote(body); if(x.error) throw bad(400, x.error, {field:x.field, row:x.row, part:'lines'});
    const old=id?await quote():null, was=old?await linesOf(id):[], have=new Map(was.map(l=>[l.key, l])), fixed=was.filter(l=>l.service_id>0), h=x.head;
    if(old){
      if(fdQuoteState(old, today)==='accepted') throw bad(409, 'The customer accepted this quotation. Make a copy for a new offer, or change the trip.');
      if(!fdQuoteParts(old.type).every(p=>old[p+'_answer']!=='accepted'||fdQuoteParts(h.type).includes(p))) throw bad(400, 'A part that the customer accepted cannot be taken out.', {field:'type'});
      if(fixed.length&&h.currency!==old.currency) throw bad(400, 'The currency cannot change: part of this quotation is already in a trip.', {field:'currency'});
    }
    const rows=[];
    for(const [pos, l] of x.lines.entries()){
      const o=have.get(l.key); if(o?.service_id>0) continue;                          // already in the trip: changed there
      let {cost, cost_currency, rate, supplier}=l, source=o?.source||'manual', copy=o?.rate_json||'';
      if(!sees_money){ cost=o?.cost??null; cost_currency=o?.cost_currency||h.currency; supplier=o?.supplier||''; rate=o&&old.currency===h.currency?o.rate:await fxRate(env, cost_currency, h.currency); }
      if(l.fresh&&l.pick){
        const f=await priced(l.pick, h.currency); source='manual'; copy='';
        if(f){ copy=JSON.stringify(f.copy); if(!sees_money||cost==null) ({cost, cost_currency}=f); supplier=supplier&&sees_money?supplier:f.supplier; if(f.cost!=null&&cost===f.cost&&cost_currency===f.cost_currency) source='contract'; if(!sees_money||!(rate>0)||cost_currency===h.currency) rate=await fxRate(env, cost_currency, h.currency); }
      }else if(sees_money&&(!o||o.cost!==cost||o.cost_currency!==cost_currency||l.cost_ok)) source='manual';
      if(!(rate>0)) rate=await fxRate(env, cost_currency, h.currency);
      // The dates were changed after the rate was copied: the copied cost may be wrong now.
      const k=parse(copy, {}); if(source==='contract'&&!k.umrah&&(l.start_date!==k.from||l.end_date!==(k.trip==='day'?k.from:k.to))) source='check';
      rows.push({key:l.key, pos, part:l.part, type:l.type, title:l.title, details:l.details, start_date:l.start_date, end_date:l.end_date, qty:l.qty, sell:l.sell, cost, cost_currency, rate, supplier, source, rate_json:copy});
    }
    const COL=['key','pos','part','type','title','details','start_date','end_date','qty','sell','cost','cost_currency','rate','supplier','source','rate_json'], req=/^[\w-]{8,60}$/.test(body.req||'')?body.req:rnd(), twin=id?null:await db(`SELECT id, version FROM fd_quotes WHERE client_id=? AND stamp=? AND removed_at=''`, cid, req).first();
    const use=id||twin?.id||0, v=twin?.version||Number(body.version)||0, stamp=use?rnd():req, f=[h.lead_id, h.name, h.phone, h.type, h.currency, h.start_date, h.end_date, h.valid_until, JSON.stringify(h.data)];
    // Once the customer had it, or gave an answer, a change makes a new version and the old one is kept as it was.
    const next=old&&(old.sent_at||old.hotel_answer==='rejected'||old.tour_answer==='rejected')?1:0, snap=next?JSON.stringify({head:Object.fromEntries(['type','name','phone','currency','start_date','end_date','valid_until'].map(k=>[k, old[k]])), data:parse(old.data_json, {}), lines:was}):'';
    const r=await env.DB.batch([use?db(`UPDATE fd_quotes SET lead_id=?, name=?, phone=?, type=?, currency=?, start_date=?, end_date=?, valid_until=?, data_json=?, quote_version=quote_version+?, sent_at=CASE WHEN ? THEN '' ELSE sent_at END, hotel_answer=CASE WHEN hotel_answer='accepted' THEN hotel_answer ELSE '' END, tour_answer=CASE WHEN tour_answer='accepted' THEN tour_answer ELSE '' END, reason='', version=version+1, stamp=?, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND version=? AND busy_at='' AND removed_at=''`, ...f, next, next, stamp, at, email, cid, use, v)
        :db(`INSERT INTO fd_quotes (client_id, no, lead_id, name, phone, type, currency, start_date, end_date, valid_until, data_json, stamp, created_at, created_by, updated_at, updated_by) SELECT ?, COALESCE(MAX(no),1000)+1, ?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM fd_quotes WHERE client_id=?`, cid, ...f, stamp, at, email, at, email, cid),
      ...(next?[db(`INSERT INTO fd_quote_versions (quote_id, no, client_id, data_json, sent_at, by) SELECT q.id, q.quote_version-1, q.client_id, ?, ?, ? FROM fd_quotes q WHERE q.client_id=? AND q.stamp=? ON CONFLICT DO NOTHING`, snap, old.sent_at, old.updated_by, cid, stamp)]:[]),
      db(`DELETE FROM fd_quote_lines WHERE client_id=? AND service_id=0 AND quote_id=(SELECT id FROM fd_quotes WHERE client_id=? AND stamp=?)`, cid, cid, stamp),
      db(`INSERT INTO fd_quote_lines (client_id, quote_id, ${COL.join(', ')}) SELECT q.client_id, q.id, ${COL.map(k=>`json_extract(j.value,'$.${k}')`).join(', ')} FROM fd_quotes q, json_each(?) j WHERE q.client_id=? AND q.stamp=? ORDER BY j.key`, JSON.stringify(rows), cid, stamp),
      ...fixed.map(l=>db(`UPDATE fd_quote_lines SET pos=? WHERE client_id=? AND id=? AND quote_id=(SELECT id FROM fd_quotes WHERE client_id=? AND stamp=?)`, Math.max(0, x.lines.findIndex(n=>n.key===l.key)), cid, l.id, cid, stamp))]);
    if(!r[0].meta.changes){ const g=await db(`SELECT busy_at, updated_by FROM fd_quotes WHERE client_id=? AND id=?`, cid, use).first(); if(g?.busy_at) throw bad(409, 'The customer\'s answer is being saved right now. Try again in a minute.'); throw bad(409, 'A teammate saved this quotation while you were editing it.', {code:'changed', by:g?.updated_by||''}); }
    return json(await whole((await db(`SELECT id FROM fd_quotes WHERE client_id=? AND stamp=?`, cid, stamp).first()).id));
  }
  if(path==='sent'){
    const q=await quote(), L=await linesOf(id); if(!L.length) throw bad(400, 'Add at least one line first.');
    if(Number(body.version)&&Number(body.version)!==q.version) throw bad(409, 'A teammate changed this quotation. Open it again before you mark it as sent.', {code:'changed', by:q.updated_by});
    if(!q.sent_at) await db(`UPDATE fd_quotes SET sent_at=?, version=version+1, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND version=?`, at, at, email, cid, id, q.version).run();
    return json(await whole(id));
  }
  if(path==='remove'){
    await quote(); const r=await db(`UPDATE fd_quotes SET removed_at=?, updated_by=? WHERE client_id=? AND id=? AND busy_at='' AND trip_id=0 AND NOT EXISTS (SELECT 1 FROM fd_quote_lines WHERE client_id=? AND quote_id=? AND service_id>0)`, at, email, cid, id, cid, id).run();
    if(!r.meta.changes) throw bad(409, 'This quotation is already in a trip, so it stays as a record.'); return json({});
  }
  if(path==='answer'){
    let q=await quote(); const parts=fdQuoteParts(q.type), pick=body.part==='all'?parts:parts.filter(p=>p===body.part), yes=body.answer==='accepted';
    if(!pick.length||!['accepted','rejected',''].includes(body.answer)) throw bad(400, 'Choose the hotel or the tour, and the answer.');
    if(!yes){
      if(pick.some(p=>q[p+'_answer']==='accepted')) throw bad(409, 'This part is already in the trip. Cancel it there.');
      const r=await db(`UPDATE fd_quotes SET ${pick.map(p=>`${p}_answer=?`).join(', ')}, reason=?, version=version+1, updated_at=?, updated_by=? WHERE client_id=? AND id=? AND busy_at='' AND ${pick.map(p=>`${p}_answer<>'accepted'`).join(' AND ')}`, ...pick.map(()=>body.answer), body.answer?clip(body.reason, 200):'', at, email, cid, id).run();
      if(!r.meta.changes) throw bad(409, 'A teammate is saving an answer right now. Try again in a minute.'); return json({...await whole(id), notes:[]});
    }
    const table=tripsOf(c); if(!table) throw bad(409, 'Trips are not set up yet. Open Trips once, then try again.');
    // One at a time: a second press waits, and then finds the part already accepted.
    const lock=at+'|'+rnd(), stale=new Date(Date.now()-120000).toISOString();
    if(!(await db(`UPDATE fd_quotes SET busy_at=? WHERE client_id=? AND id=? AND (busy_at='' OR busy_at<?)`, lock, cid, id, stale).run()).meta.changes) throw bad(409, 'This answer is already being saved. Wait a moment.', {code:'busy'});
    const notes=[];
    try{
      q=await quote(); const todo=pick.filter(p=>q[p+'_answer']!=='accepted'); if(!todo.length) return json({...await whole(id), again:true, notes});
      const L=await linesOf(id); for(const p of todo) if(!L.some(l=>l.part===p)) throw bad(400, `${PARTNAME[p]} has no lines yet.`);
      await tpEnsureSchema(env); const settings=await tfLoadSettings(env, cid), home=(await accountCurrency(env, cid, c, settings.currency)).currency, d=parse(q.data_json, {});
      // The accounts are kept in the account's own currency.
      const k=Number(body.home_rate), toHome=q.currency===home?1:k>0?k:await fxRate(env, q.currency, home); if(!toHome) throw bad(409, `There is no exchange rate from ${q.currency} to ${home}. Enter it.`, {code:'rate', field:'home_rate'});
      const yesLines=L.filter(l=>todo.includes(l.part)||q[l.part+'_answer']==='accepted'), sell=yesLines.reduce((a, l)=>m2(a+fdLineMoney(l, q.currency).sell), 0), live=['advance_paid','confirmed'], want=[...live,'quoted'].includes(body.trip_status)?body.trip_status:'confirmed';
      const read=async w=>{ const r=await deps.nc(env, `${recs(table)}?where=(client_id,eq,${cid})~and(${w})&limit=1`).catch(()=>null); if(!r?.ok) throw bad(502, 'Trips could not be read right now. Nothing was changed. Try again in a minute.'); return ((await r.json().catch(()=>({}))).list||[])[0]||null; };
      let trip=q.trip_id||Number(body.trip_id)||0, row=null, made=q.trip_made;
      if(!trip){
        // A trip that was made before the connection broke is found by the quotation's number.
        await deps.columns(env, table, TRIP_COLS).catch(()=>{}); row=await read(`quote_ref,eq,${ref(q)}`); made=1;
        if(!row){
          const b={client_id:String(cid), client_name:q.name, client_phone:q.phone, package_name:d.title||d.destination||'Trip', destination:d.destination||'', departure_date:q.start_date||null, return_date:q.end_date||'', pax:Math.max(1, (d.adults||0)+(d.children||0)+(d.infants||0)), adults:String(d.adults||''), children:String(d.children||''), currency:q.currency, sell_price:sell, status:want, status_changed_at:at, notes:`From quotation ${ref(q)}`, lead_id:q.lead_id?String(q.lead_id):'', source:'quotation', assigned_to:email, created_at:today, quote_ref:ref(q)};
          const r=await deps.nc(env, recs(table), {method:'POST', body:b}).catch(()=>null), x=r?.ok?await r.json().catch(()=>null):null, made1=Number((Array.isArray(x)?x[0]:x)?.Id)||0;
          if(!made1) throw bad(502, 'The trip could not be created. Nothing was accepted yet. Try again in a minute.'); row={...b, Id:made1};
        }
        trip=Number(row.Id);
      }else{ row=await read(`Id,eq,${trip}`); if(!row) throw bad(404, 'This trip was not found. It may have been deleted.', {code:'no_trip'}); }
      await db(`UPDATE fd_quotes SET trip_id=?, trip_made=? WHERE client_id=? AND id=?`, trip, made, cid, id).run();
      if(['cancelled','completed'].includes(row.status)) throw bad(409, `The trip is already ${row.status==='completed'?'travelled':'cancelled'}. Change it in Trips first.`);
      // The trip's price: all accepted parts when this quotation made the trip; a price that staff entered is left alone.
      const set={}; if((made||!(Number(row.sell_price)>0))&&(!row.currency||row.currency===q.currency)){ if(Number(row.sell_price)!==sell) set.sell_price=sell; if(!row.currency) set.currency=q.currency; } else if(!made) notes.push('Check the selling price of the trip. It was not changed.');
      if(want!=='quoted'&&!live.includes(row.status)){ set.status=want; set.status_changed_at=at; }
      if(Object.keys(set).length){ const r=await deps.nc(env, recs(table), {method:'PATCH', body:{Id:trip, ...set}}).catch(()=>null); if(!r?.ok) throw bad(502, 'The trip could not be updated. The answer was not saved. Try again in a minute.'); row={...row, ...set}; }
      await tfUpsertSnaps(env, cid, [tfSnapFromTrip(row)]);
      if((await db(`SELECT closed_at FROM tf_trips WHERE client_id=? AND trip_id=?`, cid, trip).first())?.closed_at) throw bad(409, 'This trip is closed in Trip Accounts. A manager can open it again.');
      const st=[], KEYS=['type','title','start_date','start_time','end_date','end_time','location','details','ref','confirm_status','mode','cost','sell','supplier_due','guest_visible','guest_note','sell_currency','sell_rate','cost_currency','cost_rate','sell_base','cost_base'];
      for(const l of L.filter(l=>todo.includes(l.part)&&!l.service_id)){
        const name=clip(l.supplier, 120); let sid=null;
        if(name){ const find=()=>db(`SELECT id FROM tf_suppliers WHERE client_id=? AND name=? COLLATE NOCASE ORDER BY active DESC LIMIT 1`, cid, name).first(); if(!await find()) await db(`INSERT OR IGNORE INTO tf_suppliers (client_id, name, type, created_at) VALUES (?,?,?,?)`, cid, name, l.part==='hotel'?'hotel':'other', at).run(); sid=(await find())?.id||null; }
        const cc=l.cost_currency||q.currency, cr=cc===home?1:cc===q.currency?toHome:(Number(l.rate)||0)*toHome, known=l.cost!=null&&cr>0, s=tpClean({type:l.type, title:l.title, start_date:l.start_date, end_date:l.end_date, details:l.details, sell:m2(l.qty*l.sell), sell_currency:q.currency, sell_rate:toHome, cost:known?m2(l.qty*l.cost):0, cost_currency:known?cc:'', cost_rate:cr}, home);
        // Together: a line gets a service only when it has none.
        st.push(db(`INSERT INTO tp_services (client_id, trip_id, ${KEYS.join(', ')}, supplier_id, created_by, created_at, updated_by, updated_at) SELECT ?,?,${KEYS.map(()=>'?').join(',')},?,?,?,?,? FROM fd_quote_lines WHERE id=? AND service_id=0`, cid, trip, ...KEYS.map(n=>s[n]), sid, email, at, email, at, l.id),
          db(`UPDATE fd_quote_lines SET service_id=(SELECT MAX(id) FROM tp_services WHERE client_id=? AND trip_id=?) WHERE id=? AND service_id=0`, cid, trip, l.id));
        if(!known) notes.push(sees_money?`${l.title}: enter the cost in the trip.`:`${l.title}: the cost is not known yet. Tell a manager.`);
      }
      st.push(db(`UPDATE fd_quotes SET ${todo.map(p=>`${p}_answer='accepted'`).join(', ')}, reason='', version=version+1, updated_at=?, updated_by=? WHERE client_id=? AND id=?`, at, email, cid, id),
        db(`INSERT INTO tf_audit (client_id, trip_id, entity, entity_id, action, detail, by, at) VALUES (?,?,'service',NULL,'quote_accept',?,?,?)`, cid, trip, `${ref(q)}: ${todo.join(' and ')} accepted`, email, at));
      await env.DB.batch(st);
      const books=await tsSyncTrip(env, cid, trip, {role, by:email, settings, labels:TP_TYPE_LABEL}).catch(()=>null);
      if(!books) notes.push('Trip Accounts is not updated yet. Open the trip once to update it.'); else if(books.mode==='manual') notes.push('This trip has amounts that were entered by hand in Trip Accounts. Check them there.');
      return json({...await whole(id), trip_live:live.includes(row.status), notes});
    }finally{ await db(`UPDATE fd_quotes SET busy_at='' WHERE client_id=? AND id=? AND busy_at=?`, cid, id, lock).run(); }
  }
  return null;
}
