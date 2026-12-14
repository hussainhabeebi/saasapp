/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   🔁 TRIP FILE → TRIP ACCOUNTS: every service's price and cost become the trip's sale and cost lines,
   so nobody types a booking twice and the trip's profit is always the books' profit.

   One sale line and one cost line per service (tf_lines.service_id). On every change of the trip file:
     • same money (amount, agent / principal, product, supplier) → the line stays; its text, ref and
       due date follow the service
     • different money → a new line; the old one is cancelled ("Changed in the trip file")
     • someone who may not post supplier costs (sales) → the new cost waits for accounts / a manager
       (status 'pending', replaces_id = the line it replaces); approving it cancels the old line
     • a sale that takes a B2B agent over the credit limit → waits for a manager, or is refused when
       Settings → hard credit control is on
     • a removed service → its lines are cancelled (or, without the right, left for accounts to cancel)
   Not touched: a trip whose money was entered by hand in Trip Accounts (lines not made from a
   service) — the trip file says so and a manager / accounts can hand the trip over to the services
   (tsAdopt cancels the hand-made lines); a closed trip.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import {m2,day,todayIso,tfCan,tfLoad} from './travel-accounts.js';
import {tfAgentCreditCheck} from './travel-accounts-pro.js';

export const TS_PRODUCT={flight:'flight',hotel:'hotel',houseboat:'hotel',transfer:'transport',excursion:'package',visa:'visa',insurance:'insurance',car:'car',package:'package',other:'other'};
const nowIso=()=>new Date().toISOString();

// What the books should hold for one service (amounts in our currency).
export function tsWanted(s,label){
  const gone=s.status!=='active';
  const cancelled=s.confirm_status==='cancelled';
  const product=TS_PRODUCT[s.type]||'other', mode=s.mode==='agent'?'agent':'principal';
  const title=`${label}: ${s.title}`.slice(0,190);
  const fc=(cur,rate,amt)=>cur?{fc_currency:cur, fc_amount:m2(amt), fx_rate:Number(rate)||1}:{fc_currency:'', fc_amount:0, fx_rate:1};
  return {
    sale:{amount:gone?0:m2(s.sell_base??s.sell), product:cancelled?'other':product, mode:cancelled?'principal':mode,
      description:cancelled?`Cancellation charge — ${s.title}`.slice(0,200):title, ref:s.ref||'', ...fc(s.sell_currency,s.sell_rate,s.sell)},
    cost:{amount:gone?0:m2(s.cost_base??s.cost), product, mode:cancelled?'principal':mode, supplier_id:s.supplier_id||null,
      description:cancelled?`Cancellation penalty — ${s.title}`.slice(0,200):title, ref:s.ref||'', due_date:day(s.supplier_due), ...fc(s.cost_currency,s.cost_rate,s.cost)},
  };
}
// Lines that would change the books if replaced (text, ref and due date are updated in place).
export const tsSameMoney=(l,w,kind)=>m2(l.amount)===m2(w.amount)&&(l.mode||'principal')===w.mode&&(l.product||'other')===w.product
  &&(kind!=='cost'||Number(l.supplier_id||0)===Number(w.supplier_id||0))&&String(l.fc_currency||'')===String(w.fc_currency||'');

export async function tsLines(env,cid,tripId){
  return ((await env.DB.prepare(`SELECT * FROM tf_lines WHERE client_id=? AND trip_id=?`).bind(cid,Number(tripId)).all()).results)||[];
}
// Hand-made lines (Trip Accounts, "from the quote") that the trip file does not own.
export const tsHandMade=lines=>lines.filter(l=>['active','pending'].includes(l.status)&&!l.service_id);

export async function tsSyncTrip(env,cid,tripId,{role,by,settings,labels={}}){
  const out={mode:'auto', added:0, changed:0, removed:0, pending:0, blocked:[], notes:[]};
  const t=await env.DB.prepare(`SELECT * FROM tf_trips WHERE client_id=? AND trip_id=?`).bind(cid,Number(tripId)).first();
  if(!t) return {...out, mode:'no_trip'};
  if(t.closed_at) return {...out, mode:'closed'};
  const services=((await env.DB.prepare(`SELECT * FROM tp_services WHERE client_id=? AND trip_id=?`).bind(cid,Number(tripId)).all()).results)||[];
  let lines=await tsLines(env,cid,tripId);
  // Services posted with the first trip file (cost_line_id / sale_line_id) own those lines.
  for(const s of services) for(const col of ['cost_line_id','sale_line_id']){
    const l=s[col]&&lines.find(x=>Number(x.id)===Number(s[col]));
    if(l&&!l.service_id){ await env.DB.prepare(`UPDATE tf_lines SET service_id=? WHERE client_id=? AND id=?`).bind(s.id,cid,l.id).run(); l.service_id=s.id; }
  }
  const hand=tsHandMade(lines);
  if(hand.length) return {...out, mode:'manual', hand_made:hand.length};
  const today=todayIso(), stmts=[];
  const cancel=(id,reason)=>stmts.push(env.DB.prepare(`UPDATE tf_lines SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=? AND status IN ('active','pending')`).bind(reason,by,nowIso(),cid,id));
  const insert=(kind,w,s,status,replaces)=>stmts.push(env.DB.prepare(`INSERT INTO tf_lines (client_id, trip_id, kind, product, mode, description, supplier_id, amount, list_amount, line_date, due_date, ref, status, created_by, created_at, service_id, replaces_id, fc_currency, fc_amount, fx_rate) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(cid,t.trip_id,kind,w.product,w.mode,w.description,kind==='cost'?w.supplier_id:null,w.amount,w.amount,today,kind==='cost'?w.due_date:'',w.ref,status,by,nowIso(),s.id,replaces||null,w.fc_currency,w.fc_amount,w.fx_rate));
  let data=null; const credit=async amt=>{ if(!t.agent) return null; data=data||await tfLoad(env,cid); return tfAgentCreditCheck(t,amt,data,settings); };

  for(const s of services){
    const W=tsWanted(s,labels[s.type]||s.type);
    for(const kind of ['sale','cost']){
      const w=W[kind], mine=lines.filter(l=>Number(l.service_id)===Number(s.id)&&l.kind===kind);
      const cur=mine.filter(l=>l.status==='active').sort((a,b)=>b.id-a.id)[0]||null, pend=mine.filter(l=>l.status==='pending').sort((a,b)=>b.id-a.id)[0]||null;
      const may=tfCan(role,kind==='cost'?'costs':'sale_lines');
      if(!(w.amount>0)){
        if(pend) cancel(pend.id,'Removed in the trip file');
        if(cur){ if(may||kind==='sale'){ cancel(cur.id,s.status!=='active'?'Service removed from the trip file':'Price cleared in the trip file'); out.removed++; }
          else out.notes.push(`${s.title}: the supplier cost stays in Trip Accounts until accounts cancel it.`); }
        continue;
      }
      if(cur&&tsSameMoney(cur,w,kind)){
        if(cur.description!==w.description||String(cur.ref||'')!==String(w.ref||'')||(kind==='cost'&&String(cur.due_date||'')!==String(w.due_date||'')))
          stmts.push(env.DB.prepare(`UPDATE tf_lines SET description=?, ref=?, due_date=? WHERE client_id=? AND id=?`).bind(w.description,w.ref,kind==='cost'?w.due_date:cur.due_date,cid,cur.id));
        if(pend) cancel(pend.id,'No longer needed — the trip file matches the books again');
        continue;
      }
      if(pend&&tsSameMoney(pend,w,kind)){ out.pending++; continue; }
      if(pend) cancel(pend.id,'Changed again in the trip file');
      let status=kind==='cost'&&!may?'pending':'active';
      if(kind==='sale'){
        const c=await credit(m2(w.amount-(cur?m2(cur.amount):0)));
        if(c){
          if(settings.agent_credit?.hard&&role!=='manager'){ out.blocked.push({service_id:s.id, title:s.title, ...c}); continue; }
          if(role!=='manager') status='pending';
        }
      }
      if(status==='active'){ if(cur) cancel(cur.id,'Changed in the trip file'); insert(kind,w,s,'active',null); cur?out.changed++:out.added++; }
      else { insert(kind,w,s,'pending',cur?cur.id:null); out.pending++; }
    }
  }
  for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i,i+50));
  return out;
}

// The trip's money was entered by hand (or from the quote): cancel those lines so the services own the books.
export async function tsAdopt(env,cid,tripId,{by}){
  const hand=tsHandMade(await tsLines(env,cid,tripId));
  for(const l of hand) await env.DB.prepare(`UPDATE tf_lines SET status='cancelled', reason=?, decided_by=?, decided_at=? WHERE client_id=? AND id=?`).bind('Replaced by the trip file services',by,nowIso(),cid,l.id).run();
  return hand.length;
}
