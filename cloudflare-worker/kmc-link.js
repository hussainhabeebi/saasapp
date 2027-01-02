/* ── 🏔️ KMC: a verified ledger payment also becomes a receipt in Trip Accounts (travel-accounts-routes.js) ──
   The passenger's booking there is the open trip with the same phone number and the same departure date.
   Nothing is guessed: no such trip, or several, and the payment stays in the ledger only, with the reason
   given back so the page can say so. A receipt staff already typed in for the same money is linked, never
   added twice. Reversing the payment cancels the receipt this file created (not one typed by hand).
   One way only: money entered in Trip Accounts does not create ledger payments.
   The payment itself is already saved when this runs, so a failure here never loses or undoes it. ── */
import {m2,day,tfOn,tfEnsureSchema,tfLoadSettings} from './travel-accounts.js';
import {nextNo,tfSyncFromCopy} from './travel-accounts-routes.js';
import {accountCurrency} from './books-link.js';

const METHOD={cash:'Cash',card:'Card',cheque:'Cheque','payment link':'Online link'};
const tail=v=>{ const d=String(v||'').replace(/\D/g,''); return d.length>=8?d.slice(-10):''; };
const key=v=>String(v||'').toLowerCase().replace(/[^a-z0-9]/g,'');
const now=()=>new Date().toISOString();
const no=(reason,message)=>({ok:false,reason,message});
async function schema(env){
  await tfEnsureSchema(env);
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS kmc_acc_links (client_id INTEGER NOT NULL, payment_id INTEGER NOT NULL, money_id INTEGER, trip_id INTEGER, own INTEGER NOT NULL DEFAULT 1, at TEXT, PRIMARY KEY (client_id, payment_id))`).run();
}
async function locked(env,cid){ try{ return day((await env.DB.prepare(`SELECT lock_date FROM acc_settings WHERE client_id=?`).bind(cid).first())?.lock_date); }catch(e){ return ''; } }
const note=(env,cid,trip,id,action,detail,by)=>env.DB.prepare(`INSERT INTO tf_audit (client_id, trip_id, entity, entity_id, action, detail, by, at) VALUES (?,?,'money',?,?,?,?,?)`).bind(cid,trip,id,action,detail,by,now()).run();

export async function kmcAccPost(env,c,cid,paymentId,by,{nccLatest,currency,sync=true}={}){
  let claimed=false;
  try{
    if(!tfOn(c)) return no('off','');
    await schema(env);
    const x=await env.DB.prepare(`SELECT y.*, p.name, p.phone, p.booking_no, d.depart_date FROM kmc_payments y JOIN kmc_passengers p ON p.id=y.passenger_id JOIN kmc_departures d ON d.id=p.departure_id WHERE y.client_id=? AND y.id=?`).bind(cid,paymentId).first();
    if(!x||x.status!=='verified') return no('not_verified','');
    const ph=tail(x.phone); if(!ph) return no('no_phone','Not added to Trip Accounts: this passenger has no phone number to find the booking by.');
    if(sync) await tfSyncFromCopy(env,cid,c,nccLatest,{force:true});
    let hits=((await env.DB.prepare(`SELECT trip_id, name, phone, closed_at FROM tf_trips WHERE client_id=? AND depart_date=? AND status<>'cancelled'`).bind(cid,x.depart_date||'-').all()).results||[]).filter(t=>tail(t.phone)===ph);
    if(hits.length>1) hits=hits.filter(t=>key(t.name)===key(x.name));
    if(hits.length!==1) return no('no_trip','Not added to Trip Accounts: no single booking there has this phone number and departure date.');
    const t=hits[0];
    if(t.closed_at) return no('closed','Not added to Trip Accounts: that trip is closed there.');
    const lock=await locked(env,cid); if(lock&&x.paid_on<=lock) return no('locked',`Not added to Trip Accounts: the books are locked up to ${lock}.`);
    const cur=(await accountCurrency(env,cid,c,(await tfLoadSettings(env,cid)).currency)).currency;
    if(currency&&cur&&cur!==currency) return no('currency',`Not added to Trip Accounts: it is kept in ${cur}, the ledger in ${currency}.`);
    // One payment for several passengers (kmc-many.js) that staff already typed in here as one receipt.
    const whole=x.ref_key&&await env.DB.prepare(`SELECT SUM(y.amount) AS total, COUNT(*) AS n FROM kmc_payment_splits a JOIN kmc_payment_splits b ON b.client_id=a.client_id AND b.split_no=a.split_no JOIN kmc_payments y ON y.id=b.payment_id AND y.status<>'reversed' WHERE a.client_id=? AND a.payment_id=?`).bind(cid,x.id).first();
    if(whole?.n>1){
      const typed=((await env.DB.prepare(`SELECT no, ref FROM tf_money WHERE client_id=? AND trip_id=? AND kind='receipt' AND status='posted' AND amount=?`).bind(cid,t.trip_id,m2(whole.total)).all()).results||[]).find(m=>key(m.ref)===key(x.reference));
      if(typed) return no('joint',`Not added to Trip Accounts: receipt ${typed.no} there already holds the whole payment.`);
    }
    // The claim makes sure one payment is posted once, even if two requests arrive together.
    claimed=!!(await env.DB.prepare(`INSERT OR IGNORE INTO kmc_acc_links (client_id, payment_id, trip_id, at) VALUES (?,?,?,?)`).bind(cid,x.id,t.trip_id,now()).run()).meta.changes;
    if(!claimed) return {ok:true,already:true};
    const method=METHOD[String(x.method||'').toLowerCase()]||'Bank transfer';
    const free=(await env.DB.prepare(`SELECT id, no, ref, date, method FROM tf_money m WHERE client_id=? AND trip_id=? AND kind='receipt' AND status='posted' AND amount=? AND NOT EXISTS (SELECT 1 FROM kmc_acc_links l WHERE l.client_id=m.client_id AND l.money_id=m.id)`).bind(cid,t.trip_id,m2(x.amount)).all()).results||[];
    const same=free.find(m=>x.ref_key&&key(m.ref)===key(x.reference))||free.find(m=>m.date===x.paid_on&&(!m.ref||!x.ref_key)&&m.method===method);
    let id=same?.id, number=same?.no;
    if(same) await env.DB.prepare(`UPDATE kmc_acc_links SET money_id=?, own=0 WHERE client_id=? AND payment_id=?`).bind(id,cid,x.id).run();
    else{
      number=await nextNo(env,cid,'receipt');
      // Receipt and link together, so a reversal can always find the receipt again.
      const r=await env.DB.batch([
        env.DB.prepare(`INSERT INTO tf_money (client_id, no, kind, trip_id, amount, method, date, ref, note, status, created_by, created_at) VALUES (?,?,'receipt',?,?,?,?,?,?,'posted',?,?)`)
          .bind(cid,number,t.trip_id,m2(x.amount),method,x.paid_on,String(x.reference||'').slice(0,60),`Passenger Ledger ${x.receipt_no} · ${x.booking_no} ${x.name}`.slice(0,300),by,now()),
        env.DB.prepare(`UPDATE kmc_acc_links SET money_id=last_insert_rowid() WHERE client_id=? AND payment_id=?`).bind(cid,x.id)]);
      id=r[0].meta.last_row_id;
    }
    claimed=false;
    await note(env,cid,t.trip_id,id,same?'link':'receipt',`${number} ${m2(x.amount)} ${same?'matched to':'from'} Passenger Ledger ${x.receipt_no}`,by).catch(()=>{});
    return {ok:true,no:number,trip_id:t.trip_id,linked:!!same};
  }catch(e){
    console.error('[kmc-link] post',e.message);
    if(claimed) await env.DB.prepare(`DELETE FROM kmc_acc_links WHERE client_id=? AND payment_id=? AND money_id IS NULL`).bind(cid,paymentId).run().catch(()=>{});
    return no('error','The payment is saved, but it could not be added to Trip Accounts. Add it there by hand.');
  }
}

export async function kmcAccUndo(env,c,cid,paymentId,by,reason){
  try{
    if(!tfOn(c)) return no('off','');
    await schema(env);
    const m=await env.DB.prepare(`SELECT m.*, l.own, t.closed_at FROM kmc_acc_links l JOIN tf_money m ON m.id=l.money_id AND m.client_id=l.client_id LEFT JOIN tf_trips t ON t.client_id=m.client_id AND t.trip_id=m.trip_id WHERE l.client_id=? AND l.payment_id=?`).bind(cid,paymentId).first();
    if(!m||m.status==='cancelled') return no('none','');
    const lock=await locked(env,cid);
    if(!m.own) return no('by_hand',`Receipt ${m.no} in Trip Accounts was entered by hand — correct it there too.`);
    if(m.closed_at||(lock&&m.date<=lock)) return no('closed',`Receipt ${m.no} in Trip Accounts could not be cancelled: the trip is closed or the books are locked. Correct it there.`);
    await env.DB.prepare(`UPDATE tf_money SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind(`Passenger Ledger: ${reason}`.slice(0,200),by,now(),cid,m.id).run();
    if(m.bank_line_id) await env.DB.prepare(`UPDATE acc_bank_recon_lines SET match_status='unmatched' WHERE client_id=? AND id=?`).bind(cid,m.bank_line_id).run().catch(()=>{});
    await note(env,cid,m.trip_id,m.id,'cancel',`${m.no} ${m.amount} — Passenger Ledger: ${reason}`,by);
    return {ok:true,no:m.no};
  }catch(e){ console.error('[kmc-link] undo',e.message); return no('error','The receipt in Trip Accounts could not be cancelled. Check it there.'); }
}
