// Fazil Desk: storage and the /fazil/* routes (rules are in fazil.js).
//
// The dashboard is private to the accounts Leadvyne Admin gave it to (fd_settings.enabled = 1). Every
// route checks that here; hiding a menu item in the browser is not enough. New data goes in fd_* tables
// only, so no other account's data or dashboard changes.
//
//   GET /fazil/session   {role, sees_money}            may this login use Fazil Desk, and as what
//   GET /fazil/home      {to_confirm, quotes, money?}  money is sent only to a role allowed to see it
//
//   the rest             documents, policies, packages: fazil-library.js; fares: fazil-fares.js; hotels and
//                          contracts: fazil-contracts.js; quotations: fazil-quotes.js; Umrah packages: fazil-umrah.js
//
// Only an accepted quotation (fazil-quotes.js) and the daily Travelled job (fazil-trips.js) write to trips.
import {onceForKey} from './isolate-once.js';
import {tfOn, tfLoad, tfLoadSettings, tfSnapFromTrip, todayIso} from './travel-accounts.js';
import {tpEnsureSchema} from './trip-file.js';
import {accountCurrency} from './books-link.js';
import {FD_SKIN, fdRole, fdSeesMoney, fdMoney, fdToConfirm, fdCanLibrary} from './fazil.js';
import {flHandle, flShare, flSharedBlob} from './fazil-library.js';
import {ffHandle, fdFaresTick} from './fazil-fares.js';
import {fcHandle, fdContractsTick} from './fazil-contracts.js';
import {fqHandle, fqCounts} from './fazil-quotes.js';
import {fuHandle, fdUmrahTick} from './fazil-umrah.js';
import {fdTravelledTick} from './fazil-trips.js';

export {flSharedBlob as fdSharedBlob, fdFaresTick, fdContractsTick, fdUmrahTick, fdTravelledTick};

export {FD_SKIN};
// Same as migrations/0163_fazil_desk.sql.
export const FD_SCHEMA=[`CREATE TABLE IF NOT EXISTS fd_settings (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '')`];
const _ready=new WeakMap();
export const fdEnsure=env=>onceForKey(_ready, env.DB, async()=>{ for(const s of FD_SCHEMA) await env.DB.prepare(s).run(); return true; });

// Leadvyne Admin chose this account's dashboard: Fazil Desk switches its access on, any other choice off.
// A problem here never stops Admin from saving another client's dashboard.
export async function fdAdminChose(env, cid, dashboard){
  const at=new Date().toISOString();
  if(dashboard===FD_SKIN){ await fdEnsure(env); await env.DB.prepare(`INSERT INTO fd_settings (client_id, enabled, updated_at, updated_by) VALUES (?,1,?,'admin')
    ON CONFLICT(client_id) DO UPDATE SET enabled=1, updated_at=excluded.updated_at, updated_by=excluded.updated_by`).bind(Number(cid), at).run(); return; }
  try{ await fdEnsure(env); await env.DB.prepare(`UPDATE fd_settings SET enabled=0, updated_at=?, updated_by='admin' WHERE client_id=? AND enabled=1`).bind(at, Number(cid)).run(); }
  catch(e){ console.error('[fazil] access not switched off', e.message); }
}
// Refuses when it cannot be read: an unknown answer must not open the dashboard.
export async function fdEnabled(env, cid){
  if(!env?.DB||!Number(cid)) return false;
  await fdEnsure(env);
  return Number((await env.DB.prepare(`SELECT enabled FROM fd_settings WHERE client_id=?`).bind(Number(cid)).first())?.enabled)===1;
}

export async function fdHandleRoute(request, env, deps, url){
  const {json, requireSession, getClient, nccLatest}=deps, path=url.pathname, get=request.method==='GET';
  let cid=0;
  try{
    if(!env.DB) return json({error:'Unavailable'}, 503);
    if(path.startsWith('/fazil/share/')&&get) return flShare(env, url.pathname);     // a customer opens it: no login
    const sess=await requireSession(request, env); if(!sess) return json({error:'Invalid or expired session'}, 401);
    cid=Number(sess.cid);
    if(!await fdEnabled(env, cid)) return json({error:'This dashboard is not available for your account.', code:'fd_not_enabled'}, 403);
    const c=await getClient(env, cid); if(!c) return json({error:'Account not found'}, 404);
    const settings=await tfLoadSettings(env, cid), role=fdRole(c, sess.email||'-', settings), sees_money=fdSeesMoney(role);
    if(path==='/fazil/session'&&get) return json({ok:true, role, sees_money});
    if(path==='/fazil/home'&&get){
      if(!tfOn(c)) return json({ok:true, role, to_confirm:{hotel:0, houseboat:0, other:0}, quotes:await fqCounts(env, cid)});
      await tpEnsureSchema(env);
      const data=await tfLoad(env, cid);
      // Trip Accounts keeps its own copy of each trip, refreshed when it is opened. Use the newer Trips read for this answer.
      const table=(()=>{ try{ return JSON.parse(c.ta_table_ids||'{}').bookings; }catch(e){ return ''; } })();
      const copy=table?await nccLatest(env, cid, `api/v2/tables/${table}/records?`):null;
      let list=[]; try{ list=JSON.parse(copy?.text||'{}').list||[]; }catch(e){}
      const by=new Map(data.trips.map(t=>[Number(t.trip_id), t]));
      for(const s of list.map(tfSnapFromTrip)) if(s) by.set(s.trip_id, {...by.get(s.trip_id), ...s});
      data.trips=[...by.values()];
      const services=(await env.DB.prepare(`SELECT trip_id, type, confirm_status FROM tp_services WHERE client_id=? AND status='active'`).bind(cid).all()).results||[];
      const out={ok:true, role, to_confirm:fdToConfirm(services, data.trips), quotes:await fqCounts(env, cid)};
      if(sees_money) out.money=fdMoney(data, settings, {currency:(await accountCurrency(env, cid, c, settings.currency)).currency, today:todayIso()});
      return json(out);
    }
    if(/^\/fazil\/(files|policies|packages|fares|stays|contracts|quotes|umrah)(\/|$)/.test(path)){
      if(!fdCanLibrary(c, sess.email)) return json({error:'Your login has no access to packages, fares, hotels and documents. Ask the account owner.'}, 403);
      const who={cid, c, role, sees_money, email:String(sess.email||'').trim().toLowerCase()}, r=await ({fares:ffHandle, stays:fcHandle, contracts:fcHandle, quotes:fqHandle, umrah:fuHandle}[path.split('/')[2]]||flHandle)(request, env, deps, url, who); if(r) return r;
    }
    return json({error:'Not found'}, 404);
  }catch(e){
    if(e.plain) return json({error:e.message, ...(e.code?{code:e.code}:{}), ...(e.by?{by:e.by}:{}), ...(e.field?{field:e.field}:{}), ...(e.row?{row:e.row, part:e.part}:{})}, e.status);   // written for the person using it
    await Promise.resolve(deps.report?.(env, 'Fazil Desk', e, {clientId:cid})).catch(()=>{});
    return json({error:'Something went wrong. Try again in a minute.'}, e.status||500);
  }
}
