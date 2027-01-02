/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   📒 ONE SET OF BOOKS, ONE CURRENCY for the whole account.
   Trip Accounts (travel-accounts*.js), Umrah & Visa Ops / Umrah Finance (umrah-accounting.js) and the
   general Finance / Accounting module (accounting-core.js) all post to the same ledger (acc_journals),
   so the books, the P&L and the balance sheet show every transaction once.

   Currency: the account has one. Once the books hold entries, their currency is it (every amount in
   them is in it); before that it is the CRM's deal currency, which Umrah and the CRM already use, and
   Finance setup changes it for everyone. A module never keeps a currency of its own.

   Umrah follows the travel books: once Trip Accounts posts to the books (travel chart set up), Umrah's
   accounting link is on unless someone switched it off on purpose.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */
const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
const m2=n=>Math.round((Number(n)||0)*100)/100;
const cur3=v=>{ const c=String(v||'').trim().toUpperCase(); return /^[A-Z]{3}$/.test(c)?c:''; };

// The books: their currency and how many entries they hold ('' / 0 when there are none yet).
export async function booksInfo(env,cid){
  try{
    const a=await env.DB.prepare(`SELECT base_currency FROM acc_settings WHERE client_id=?`).bind(cid).first();
    const n=a?await env.DB.prepare(`SELECT COUNT(*) n FROM acc_journals WHERE client_id=? AND status='posted'`).bind(cid).first():null;
    return {currency:cur3(a?.base_currency), journals:Number(n?.n)||0};
  }catch(e){ return {currency:'', journals:0}; }
}
// The CRM's currency (deal_currency), then what a module stored before this rule, then Umrah's.
export function crmCurrency(c,fallback=''){
  let cur=cur3(c?.deal_currency); if(cur) return cur;
  cur=cur3(fallback); if(cur) return cur;
  return cur3(J(c?.umrah_ops_config,{}).currency)||'QAR';
}
// The account's one currency, and whether the CRM's says something else (shown as a warning).
export async function accountCurrency(env,cid,c,fallback=''){
  const b=await booksInfo(env,cid), crm=crmCurrency(c,fallback);
  const currency=b.journals&&b.currency?b.currency:crm;
  return {currency, books:b.currency, journals:b.journals, crm:cur3(c?.deal_currency), differs:!!(b.journals&&b.currency&&cur3(c?.deal_currency)&&b.currency!==cur3(c.deal_currency))};
}

// Do the travel books exist (Trip Accounts posts to the ledger and its chart is set up)?
export async function travelBooksOn(env,cid){
  try{
    const r=await env.DB.prepare(`SELECT data_json FROM tf_settings WHERE client_id=?`).bind(cid).first();
    const s=J(r?.data_json,null); return !!(s&&s.ledger!==false&&s.books_setup);
  }catch(e){ return false; }
}

// Office / general expenses in the books that are not Trip Accounts' or Umrah's own (those reports
// already list them): general Finance expenses, vendor bills, payroll, depreciation, manual journals.
// From the posted ledger, so the travel reports show the same figures as Accounting → P&L.
export const BOOKS_OWN_PREFIX=['trip_','umrah_','tf_'];
export async function booksOtherExpenses(env,cid,{from='',to=''}={}){
  try{
    const rows=((await env.DB.prepare(`SELECT j.id, j.entry_date, j.memo, j.source_type, j.source_ref, j.branch, a.name AS account, a.code, a.subtype, l.debit, l.credit, l.party_name
      FROM acc_journal_lines l JOIN acc_journals j ON j.id=l.journal_id JOIN acc_accounts a ON a.id=l.account_id
      WHERE l.client_id=? AND j.status='posted' AND a.type='expense' AND COALESCE(a.subtype,'')<>'cogs' AND j.source_type<>'year_close'`).bind(cid).all()).results)||[];
    const out=new Map();
    for(const r of rows){
      const st=String(r.source_type||'');
      if(BOOKS_OWN_PREFIX.some(p=>st.startsWith(p))) continue;
      const d=String(r.entry_date||'').slice(0,10); if((from&&d<from)||(to&&d>to)) continue;
      const k=`${r.id}|${r.account}`, x=out.get(k)||{date:d, amount:0, category:r.account, payee:r.party_name||'', note:r.memo||'', branch:r.branch||'', source:st, ref:`J${r.id}`};
      x.amount=m2(x.amount+(Number(r.debit)||0)-(Number(r.credit)||0)); out.set(k,x);
    }
    return [...out.values()].filter(x=>Math.abs(x.amount)>0.004).sort((a,b)=>a.date.localeCompare(b.date));
  }catch(e){ return []; }
}
