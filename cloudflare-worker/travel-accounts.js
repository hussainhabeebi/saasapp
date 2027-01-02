/* ═══════════════════════════════════════════════════════════════════════════════════════════════
   💼 TRAVEL ACCOUNTS — the money side of Travel Agency → Trips (routes in travel-accounts-routes.js).
   Only for travel-agency accounts (CLIENTS.ta_enabled = 'Yes').

   Per trip (a row of the NocoDB Trips table, copied here as a snapshot in tf_trips):
     • sale lines and cost lines — each line is either
         principal: we sell the trip as our own → full sale is revenue, the supplier cost is our cost
         agent:     we only arrange it (airline ticket, hotel booked for the customer) → only the
                    margin (sale − cost) is our revenue ("commission"); the cost is owed straight on
     • receipts and refunds (numbered in order, never deleted — cancelled with a reason)
     • supplier payments, against a supplier account (tf_suppliers) with a running balance
   Approvals: a discount over the limit, a refund over the limit or a supplier payment over the limit
   waits for a manager. Closed trips and locked months can't be changed.

   Books (when Settings → Post to the books is on), derived on every ledger sync like Umrah:
     • receipt before travel          Dr Cash/Bank            Cr Customer Deposits — Trips
     • receipt on/after travel        Dr Cash/Bank            Cr Accounts Receivable
     • travel date (live trip)        Dr AR (full sale)       Cr Tour / Visa revenue (principal)
                                                              Cr Accounts Payable (agent lines' cost)
                                                              Cr Commission & Service Fees (agent margin)
                                                              Cr VAT Payable (when VAT is set)
                                      Dr Customer Deposits    Cr AR  (deposits applied)
     • principal cost before travel   Dr Prepaid Trip Costs   Cr AP → moved to Tour Costs on the travel date
     • principal cost after travel    Dr Tour / Visa Costs    Cr AP
     • supplier payment               Dr AP                   Cr Cash/Bank
     • cancelled trip                 money kept → Cancellation Charges Retained; prepaid costs → costs
     • day-close cash difference      Cash ↔ Cash Over / Short
     • refund kept as customer credit Dr Deposits / AR        Cr Customer Credit (wallet) — used later as a receipt method
     • office expense                 Dr Rent / Salaries / …   Cr Cash/Bank
     • unused block advance written off Dr Tour Costs          Cr AP (the supplier)
     • foreign-currency supplier settled Dr AP                 Cr Exchange Gain/Loss (a loss posts the other way)
     • staff commission marked paid   Dr Staff Commission      Cr Staff Commission Payable
   Reports, plans, agents, blocks, BSP and the rest of the professional features: travel-accounts-pro.js.
   ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import {newEntry, dr, cr} from './accounting-core.js';
import {UMRAH_COA} from './umrah-accounting-types.js';

export const J=(s,d)=>{ try{ return s?JSON.parse(s):d; }catch(e){ return d; } };
export const m2=n=>Math.round((Number(n)||0)*100)/100;
export const day=s=>{ const d=String(s||'').slice(0,10); return /^\d{4}-\d{2}-\d{2}$/.test(d)?d:''; };
export const todayIso=()=>new Date().toISOString().slice(0,10);
const clip=(v,n=200)=>String(v??'').replace(/[\r\n]+/g,' ').trim().slice(0,n);
const yes=v=>/^(yes|true|1)$/i.test(String(v??'').trim());
export const addDays=(d,n)=>{ const t=new Date(d+'T00:00:00Z'); t.setUTCDate(t.getUTCDate()+n); return t.toISOString().slice(0,10); };
export const daysBetween=(a,b)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);
const monthEnd=m=>{ const [y,mo]=m.split('-').map(Number); return new Date(Date.UTC(y,mo,0)).toISOString().slice(0,10); };

export function tfOn(c){ return yes(c?.ta_enabled); }

/* ── chart of accounts added when "Post to the books" is switched on ── */
export const TF_COA=[...UMRAH_COA,
  ['4330','Commission & Service Fees — Travel','income','operating','TRAVEL_COMMISSION'],
  ['2530','VAT Payable — Travel','liability','current','TRAVEL_VAT'],
  ['2540','Customer Credit — Travel (wallet)','liability','current','TRAVEL_CREDIT'],
  ['2550','Staff Commission Payable — Travel','liability','current','TRAVEL_COMM_PAYABLE'],
  ['6115','Staff Commission — Travel','expense','sales_marketing','TRAVEL_STAFF_COMM'],
  // Revenue and cost per product line, so the P&L reads like a travel agency's.
  ['4302','Air Ticket Revenue','income','operating','TRAVEL_REV_FLIGHT'],
  ['4304','Hotel Revenue','income','operating','TRAVEL_REV_HOTEL'],
  ['4306','Transport & Car Rental Revenue','income','operating','TRAVEL_REV_TRANSPORT'],
  ['4308','Travel Insurance Revenue','income','operating','TRAVEL_REV_INS'],
  ['5302','Air Ticket Costs','expense','cogs','TRAVEL_COST_FLIGHT'],
  ['5304','Hotel Costs','expense','cogs','TRAVEL_COST_HOTEL'],
  ['5306','Transport & Car Rental Costs','expense','cogs','TRAVEL_COST_TRANSPORT'],
  ['5308','Travel Insurance Costs','expense','cogs','TRAVEL_COST_INS'],
];
// Which account a product line posts to (principal lines; agent lines only post their margin).
const TF_PRODUCT_KEYS={flight:'FLIGHT', hotel:'HOTEL', transport:'TRANSPORT', car:'TRANSPORT', insurance:'INS'};
export const tfRevKey=p=>p==='visa'?'VISA_REV':TF_PRODUCT_KEYS[p]?'TRAVEL_REV_'+TF_PRODUCT_KEYS[p]:'TOUR_REV';
export const tfCostKey=p=>p==='visa'?'VISA_COST':TF_PRODUCT_KEYS[p]?'TRAVEL_COST_'+TF_PRODUCT_KEYS[p]:'TOUR_COST';
export {TF_SOURCE_TYPES,TF_SOURCE_LABELS} from './travel-accounts-types.js';

/* ── roles ── */
// Owner and CRM admins / general managers = manager; then Settings → Roles; everyone else = sales.
export const TF_CAN={
  view:['manager','accounts','sales'],
  sale_lines:['manager','accounts','sales'],
  receipts:['manager','accounts','sales'],
  refunds:['manager','accounts'],
  costs:['manager','accounts'],
  supplier_payments:['manager','accounts'],
  suppliers:['manager','accounts'],
  cancel:['manager','accounts'],
  reports:['manager','accounts'],
  dayclose:['manager','accounts'],
  bank:['manager','accounts'],
  approve:['manager'],
  close_trip:['manager','accounts'],
  reopen_trip:['manager'],
  month_close:['manager'],
  settings:['manager'],
  plans:['manager','accounts','sales'],
  files:['manager','accounts','sales'],
  agents:['manager','accounts'],
  expenses:['manager','accounts'],
  blocks:['manager','accounts'],
  bsp:['manager','accounts'],
  commission:['manager'],
  approve_bills:['manager','accounts'],
  chat_tx:['manager','accounts','sales'],
};
export function tfRoleFor(c,email,settings){
  const e=String(email||'').trim().toLowerCase();
  if(!e||e===String(c?.authentik_email||'').trim().toLowerCase()) return 'manager';
  const own=settings?.roles?.[e]; if(['manager','accounts','sales'].includes(own)) return own;
  const perms=J(c?.team_permissions,{})||{}; const k=Object.keys(perms).find(x=>x.trim().toLowerCase()===e);
  return ['admin','general_manager'].includes(k?perms[k]?.role:'')?'manager':'sales';
}
export const tfCan=(role,cap)=>!!TF_CAN[cap]?.includes(role);
export const tfCanMap=role=>Object.fromEntries(Object.keys(TF_CAN).map(k=>[k,tfCan(role,k)]));

/* ── settings ── */
export const TF_METHODS=['Cash','Card','Bank transfer','Cheque','Online link'];
// Not money in the till: a refund kept as credit for the customer's next trip, or that credit used.
export const TF_CREDIT='Customer credit';
export const TF_EXPENSE_CATS=[['rent','Rent','RENT'],['salaries','Salaries','SALARY_EXP'],['utilities','Utilities & internet','UTILITIES'],['marketing','Marketing','MARKETING'],
  ['govt','Visa & government fees','GENERAL_EXP'],['bank','Bank charges','BANK_CHARGES'],['office','Office supplies','GENERAL_EXP'],['transport','Staff transport','TRAVEL'],['other','Other','GENERAL_EXP']];
export const TF_PRODUCTS=['package','flight','hotel','visa','transport','insurance','car','other'];
/* ── 🧭 first-time Finance setup: country presets for tax, currency and the financial year ──
   Suggested starting points only — every value can be changed on the setup screen and in Settings.
   rules: tax per product line ({rate, on}); on = 'full' (price includes tax), 'margin' (tax on our
   margin / commission only) or 'none'. */
const R=(rate,on)=>({rate,on});
export const TF_TAX_PRESETS={
  QA:{name:'Qatar', flag:'🇶🇦', currency:'QAR', fy:1, tax:'VAT', rate:0, on:'none', reg:'Tax card / CR no.', rules:{},
    note:'Qatar does not charge VAT yet. Leave tax off; switch it on here when it starts.'},
  AE:{name:'United Arab Emirates', flag:'🇦🇪', currency:'AED', fy:1, tax:'VAT', rate:5, on:'margin', reg:'TRN', rules:{},
    note:'VAT 5%. As an agent you charge VAT on your commission / margin. International flights and travel outside the UAE are zero-rated — set those lines to 0% if you sell them as principal.'},
  SA:{name:'Saudi Arabia', flag:'🇸🇦', currency:'SAR', fy:1, tax:'VAT', rate:15, on:'margin', reg:'VAT no.', rules:{},
    note:'VAT 15% on your margin / service fee as an agent. International transport is zero-rated. Hotel bills in Makkah / Madinah include Saudi VAT — enter it on the cost line.'},
  BH:{name:'Bahrain', flag:'🇧🇭', currency:'BHD', fy:1, tax:'VAT', rate:10, on:'margin', reg:'VAT account no.', rules:{},
    note:'VAT 10% on your margin / service fee. International transport is zero-rated.'},
  OM:{name:'Oman', flag:'🇴🇲', currency:'OMR', fy:1, tax:'VAT', rate:5, on:'margin', reg:'VATIN', rules:{},
    note:'VAT 5% on your margin / service fee. International transport is zero-rated.'},
  KW:{name:'Kuwait', flag:'🇰🇼', currency:'KWD', fy:1, tax:'VAT', rate:0, on:'none', reg:'Commercial licence no.', rules:{},
    note:'Kuwait does not charge VAT. Leave tax off.'},
  IN:{name:'India', flag:'🇮🇳', currency:'INR', fy:4, tax:'GST', rate:18, on:'margin', reg:'GSTIN',
    rules:{package:R(5,'full'), 'package:agent':R(18,'margin'), flight:R(18,'margin'), hotel:R(18,'margin'), 'hotel:principal':R(12,'full'), visa:R(18,'margin'),
      transport:R(5,'full'), 'transport:agent':R(18,'margin'), car:R(5,'full'), insurance:R(18,'margin'), other:R(18,'margin'), 'other:principal':R(5,'full')},
    note:'GST: tour packages sold as principal 5% on the full value (no input credit); anything you only arrange as an agent (tickets, hotels, visas, packages of another operator) 18% on your commission / service fee; hotel stays you resell as principal 12% (tariff up to ₹7,500); rent-a-cab 5%. TCS on overseas packages is collected separately. Starting points only — have your CA confirm them.'},
  XX:{name:'Other country', flag:'🌍', currency:'', fy:1, tax:'VAT', rate:0, on:'none', reg:'Tax no.', rules:{}, note:'Set your own currency and tax.'},
};
export const TF_CURRENCIES=['QAR','AED','SAR','BHD','OMR','KWD','INR','USD','EUR','GBP','PKR','BDT','LKR','NPR','EGP','JOD','MYR','IDR','TRY'];
export function tfSettings(raw){
  const r=raw&&typeof raw==='object'?raw:{};
  const n=(v,d,min=0,max=1e9)=>{ const x=Number(v); return Number.isFinite(x)?Math.min(max,Math.max(min,x)):d; };
  const days=(Array.isArray(r.reminders?.days)?r.reminders.days:[30,14,7]).map(x=>Math.floor(Number(x))).filter(x=>x>=0&&x<=120);
  return {
    ledger:r.ledger===true, since:day(r.since),
    methods:Object.fromEntries(Object.entries(r.methods||{}).filter(([,v])=>Number(v)>0).map(([k,v])=>[clip(k,30),Number(v)])),
    vat_rate:n(r.vat_rate,0,0,50), vat_name:clip(r.vat_name||'VAT',20)||'VAT', vat_on:['none','full','margin'].includes(r.vat_on)?r.vat_on:'none',
    reminders:{on:r.reminders?.on!==false, days:[...new Set(days.length?days:[30,14,7])].sort((a,b)=>b-a),
      text:clip(r.reminders?.text||'Dear {name}, your trip {package} on {date} has a balance of {balance}. Kindly settle it before travel. — {agency}',600),
      template:clip(r.reminders?.template,80), language:clip(r.reminders?.language||'en',10)||'en', params:clip(r.reminders?.params,300),
      // After an advance: remind of the balance every N days from the last payment (0 = off).
      after_days:Math.floor(n(r.reminders?.after_days,0,0,60)),
      after_text:clip(r.reminders?.after_text||'Dear {name}, thank you for your advance for {package} ({date}). A balance of {balance} is still pending — kindly settle it at your convenience. — {agency}',600)},
    supplier_alert:{on:r.supplier_alert?.on!==false, days:n(r.supplier_alert?.days,7,0,60), phone:clip(r.supplier_alert?.phone,30)},
    approvals:{discount_pct:n(r.approvals?.discount_pct,10,0,100), refund_over:n(r.approvals?.refund_over,0), supplier_pay_over:n(r.approvals?.supplier_pay_over,0)},
    auto_close:{on:r.auto_close?.on!==false, days:n(r.auto_close?.days,3,0,90)},
    branches:(Array.isArray(r.branches)?r.branches:[]).map(b=>clip(b,40)).filter(Boolean).slice(0,30),
    roles:Object.fromEntries(Object.entries(r.roles||{}).filter(([e,v])=>/@/.test(e)&&['manager','accounts','sales'].includes(v)).map(([e,v])=>[e.trim().toLowerCase(),v])),
    min_margin_pct:n(r.min_margin_pct,0,0,100), bill_tolerance_pct:n(r.bill_tolerance_pct,2,0,100), expense_over:n(r.expense_over,0),
    commission:{on:r.commission?.on===true, pct:n(r.commission?.pct,0,0,100),
      rates:Object.fromEntries(Object.entries(r.commission?.rates||{}).filter(([e,v])=>/@/.test(e)&&Number(v)>=0&&Number(v)<=100).map(([e,v])=>[e.trim().toLowerCase(),Number(v)]))},
    plan_reminders:{on:r.plan_reminders?.on!==false, before:n(r.plan_reminders?.before,3,0,30)},
    pay_link:{template:clip(r.pay_link?.template,400), secret:/^[a-f0-9]{24,64}$/.test(String(r.pay_link?.secret||''))?r.pay_link.secret:''},
    owner_summary:{on:r.owner_summary?.on===true, phone:clip(r.owner_summary?.phone,30)},
    chat_scan:{on:r.chat_scan?.on!==false, min_confidence:n(r.chat_scan?.min_confidence,0.5,0,1)},
    books_setup:day(r.books_setup),
    // 🧾 The tax rules are a starting point: an accountant / CA confirms them once (who, when). Changing a rule clears it.
    tax_confirmed:r.tax_confirmed&&day(r.tax_confirmed.at)?{by:clip(r.tax_confirmed.by,120), at:day(r.tax_confirmed.at), note:clip(r.tax_confirmed.note,200)}:null,
    // 🤝 B2B sub-agents: hard = a sale that takes an agent over the credit limit is refused (not sent for approval).
    agent_credit:{hard:r.agent_credit?.hard===true},
    // 🧭 first-time setup
    setup_done:day(r.setup_done), country:/^[A-Z]{2}$/.test(String(r.country||''))?r.country:'',
    currency:/^[A-Z]{3}$/.test(String(r.currency||'').toUpperCase())?String(r.currency).toUpperCase():'',
    tax_reg_no:clip(r.tax_reg_no,30), coa:r.coa==='simple'?'simple':'detailed',
    tax_rules:Object.fromEntries(Object.entries(r.tax_rules&&typeof r.tax_rules==='object'?r.tax_rules:{}).filter(([k])=>tfTaxKeyOk(k))
      .map(([k,v])=>[k,{rate:n(v?.rate,0,0,50), on:['none','full','margin'].includes(v?.on)?v.on:'none'}])),
  };
}

/* ── schema ── */
export const TF_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS tf_settings (client_id INTEGER PRIMARY KEY, data_json TEXT NOT NULL DEFAULT '{}', updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS tf_trips (client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', package TEXT NOT NULL DEFAULT '', depart_date TEXT NOT NULL DEFAULT '', return_date TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', status_at TEXT NOT NULL DEFAULT '', assigned_to TEXT NOT NULL DEFAULT '', pax INTEGER NOT NULL DEFAULT 1, currency TEXT NOT NULL DEFAULT '', quote_sell REAL NOT NULL DEFAULT 0, quote_cost REAL NOT NULL DEFAULT 0, quote_deposit REAL NOT NULL DEFAULT 0, agent TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '', invoice_no TEXT NOT NULL DEFAULT '', invoice_date TEXT NOT NULL DEFAULT '', closed_at TEXT NOT NULL DEFAULT '', closed_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, trip_id))`,
  `CREATE TABLE IF NOT EXISTS tf_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, kind TEXT NOT NULL, product TEXT NOT NULL DEFAULT 'package', mode TEXT NOT NULL DEFAULT 'principal', description TEXT NOT NULL DEFAULT '', supplier_id INTEGER, amount REAL NOT NULL DEFAULT 0, list_amount REAL NOT NULL DEFAULT 0, foreign_vat REAL NOT NULL DEFAULT 0, line_date TEXT NOT NULL DEFAULT '', due_date TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', decided_by TEXT NOT NULL DEFAULT '', decided_at TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_tf_lines_trip ON tf_lines(client_id, trip_id)`,
  `CREATE TABLE IF NOT EXISTS tf_money (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no TEXT NOT NULL, kind TEXT NOT NULL, trip_id INTEGER, supplier_id INTEGER, amount REAL NOT NULL, method TEXT NOT NULL DEFAULT 'Cash', date TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'posted', bank_line_id INTEGER, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', decided_by TEXT NOT NULL DEFAULT '', decided_at TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', UNIQUE(client_id, no))`,
  `CREATE INDEX IF NOT EXISTS idx_tf_money_trip ON tf_money(client_id, trip_id)`,
  `CREATE TABLE IF NOT EXISTS tf_suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'other', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', terms_days INTEGER NOT NULL DEFAULT 0, opening_balance REAL NOT NULL DEFAULT 0, opening_date TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, name))`,
  `CREATE TABLE IF NOT EXISTS tf_seq (client_id INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(client_id, kind))`,
  `CREATE TABLE IF NOT EXISTS tf_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, trip_id INTEGER, entity TEXT NOT NULL, entity_id INTEGER, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_tf_audit_trip ON tf_audit(client_id, trip_id)`,
  `CREATE TABLE IF NOT EXISTS tf_reminders (client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, stage TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', detail TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, PRIMARY KEY(client_id, trip_id, stage))`,
  `CREATE TABLE IF NOT EXISTS tf_dayclose (client_id INTEGER NOT NULL, date TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '', data_json TEXT NOT NULL DEFAULT '{}', by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, PRIMARY KEY(client_id, date, branch))`,
  `CREATE TABLE IF NOT EXISTS tf_month_close (client_id INTEGER NOT NULL, month TEXT NOT NULL, data_json TEXT NOT NULL DEFAULT '{}', by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, PRIMARY KEY(client_id, month))`,
  `CREATE TABLE IF NOT EXISTS tf_plans (client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, data_json TEXT NOT NULL DEFAULT '[]', by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, trip_id))`,
  `CREATE TABLE IF NOT EXISTS tf_agents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', credit_limit REAL NOT NULL DEFAULT 0, terms_days INTEGER NOT NULL DEFAULT 0, commission_pct REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, name))`,
  `CREATE TABLE IF NOT EXISTS tf_blocks (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL, name TEXT NOT NULL, package TEXT NOT NULL DEFAULT '', depart_date TEXT NOT NULL DEFAULT '', release_date TEXT NOT NULL DEFAULT '', units INTEGER NOT NULL DEFAULT 0, unit_cost REAL NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', writeoff REAL NOT NULL DEFAULT 0, writeoff_date TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS tf_expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no TEXT NOT NULL, date TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'other', amount REAL NOT NULL, method TEXT NOT NULL DEFAULT 'Cash', payee TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'posted', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', decided_by TEXT NOT NULL DEFAULT '', decided_at TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', UNIQUE(client_id, no))`,
  `CREATE TABLE IF NOT EXISTS tf_bsp (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, ticket TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'sale', date TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, pax TEXT NOT NULL DEFAULT '', airline TEXT NOT NULL DEFAULT '', imported_by TEXT NOT NULL DEFAULT '', imported_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, ticket, kind))`,
  `CREATE TABLE IF NOT EXISTS tf_files (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, entity TEXT NOT NULL, entity_id INTEGER NOT NULL, trip_id INTEGER, r2_key TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_tf_files_ent ON tf_files(client_id, entity, entity_id)`,
  `CREATE TABLE IF NOT EXISTS tf_comm (client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, email TEXT NOT NULL, amount REAL NOT NULL, month TEXT NOT NULL, by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, trip_id))`,
  `CREATE TABLE IF NOT EXISTS tf_chat_tx (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, msg_id INTEGER NOT NULL, lead_id INTEGER, phone TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', who TEXT NOT NULL DEFAULT 'customer', text TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, amount REAL, currency TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', msg_date TEXT NOT NULL DEFAULT '', trip_id INTEGER, supplier_id INTEGER, confidence REAL NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'rules', status TEXT NOT NULL DEFAULT 'pending', money_id INTEGER, line_id INTEGER, decided_by TEXT NOT NULL DEFAULT '', decided_at TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE(client_id, msg_id))`,
  `CREATE INDEX IF NOT EXISTS idx_tf_chat_tx ON tf_chat_tx(client_id, status)`,
  `CREATE TABLE IF NOT EXISTS tf_credit_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no TEXT NOT NULL, trip_id INTEGER NOT NULL, service_id INTEGER, amount REAL NOT NULL, reason TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, no))`,
  `CREATE TABLE IF NOT EXISTS tf_pay_events (client_id INTEGER NOT NULL, txn TEXT NOT NULL, trip_id INTEGER, amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '', money_id INTEGER, at TEXT NOT NULL, PRIMARY KEY(client_id, txn))`,
];
// Columns added after the first release (an ALTER fails harmlessly when the column is already there).
export const TF_ALTERS=[
  `ALTER TABLE tf_lines ADD COLUMN expected REAL NOT NULL DEFAULT 0`, `ALTER TABLE tf_lines ADD COLUMN bill_no TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tf_lines ADD COLUMN bill_ok INTEGER NOT NULL DEFAULT 1`, `ALTER TABLE tf_lines ADD COLUMN fc_currency TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tf_lines ADD COLUMN fc_amount REAL NOT NULL DEFAULT 0`, `ALTER TABLE tf_lines ADD COLUMN fx_rate REAL NOT NULL DEFAULT 1`,
  `ALTER TABLE tf_lines ADD COLUMN block_id INTEGER`,
  `ALTER TABLE tf_money ADD COLUMN fc_currency TEXT NOT NULL DEFAULT ''`, `ALTER TABLE tf_money ADD COLUMN fc_amount REAL NOT NULL DEFAULT 0`,
  `ALTER TABLE tf_money ADD COLUMN fx_rate REAL NOT NULL DEFAULT 1`, `ALTER TABLE tf_money ADD COLUMN block_id INTEGER`,
  `ALTER TABLE tf_suppliers ADD COLUMN currency TEXT NOT NULL DEFAULT ''`,
  // 🧳 a line made from a Trip file service, and a changed line waiting to replace the active one
  `ALTER TABLE tf_lines ADD COLUMN service_id INTEGER`, `ALTER TABLE tf_lines ADD COLUMN replaces_id INTEGER`,
];
const _ready=new WeakSet();
export async function tfEnsureSchema(env){
  if(_ready.has(env.DB)) return;
  // One probe tells whether the tables and the later columns are already there (the normal case).
  let ready=false; try{ await env.DB.prepare(`SELECT block_id, fc_amount FROM tf_lines LIMIT 0`).all(); await env.DB.prepare(`SELECT id FROM tf_chat_tx LIMIT 0`).all(); await env.DB.prepare(`SELECT currency FROM tf_suppliers LIMIT 0`).all(); await env.DB.prepare(`SELECT service_id, replaces_id FROM tf_lines LIMIT 0`).all(); await env.DB.prepare(`SELECT id FROM tf_credit_notes LIMIT 0`).all(); ready=true; }catch(e){}
  if(!ready){
    await env.DB.batch(TF_SCHEMA.map(s=>env.DB.prepare(s)));
    for(const a of TF_ALTERS){ try{ await env.DB.prepare(a).run(); }catch(e){} }
  }
  _ready.add(env.DB);
}
export async function tfLoadSettings(env,cid){
  await tfEnsureSchema(env);
  const r=await env.DB.prepare(`SELECT data_json FROM tf_settings WHERE client_id=?`).bind(cid).first();
  return tfSettings(J(r?.data_json,{}));
}

/* ── trip snapshot from a Trips (NocoDB) row ── */
export function tfSnapFromTrip(b){
  const id=Number(b?.Id??b?.id); if(!(id>0)) return null;
  return {trip_id:id, name:clip(b.client_name||b.customer_name||b.name,120), phone:clip(b.client_phone||b.customer_phone,30),
    package:clip(b.package_name||b.destination||b.service||b.car_name||'',140), depart_date:day(b.departure_date)||day(b.pickup_date),
    return_date:day(b.return_date)||day(b.dropoff_date), status:clip(b.status||'quoted',30), status_at:clip(b.status_changed_at,30),
    assigned_to:clip(b.assigned_to,120).toLowerCase(), pax:Math.max(1,Math.floor(Number(b.pax||(Number(b.adults||0)+Number(b.children||0))||1))),
    currency:clip(b.currency,6).toUpperCase(), quote_sell:m2(b.sell_price||b.total_amount), quote_cost:m2(b.cost_price), quote_deposit:m2(b.deposit)};
}
const SNAP_COLS=['name','phone','package','depart_date','return_date','status','status_at','assigned_to','pax','currency','quote_sell','quote_cost','quote_deposit'];
export async function tfUpsertSnaps(env,cid,snaps){
  const list=snaps.filter(Boolean); if(!list.length) return 0;
  const have=new Map((((await env.DB.prepare(`SELECT trip_id, ${SNAP_COLS.join(', ')} FROM tf_trips WHERE client_id=?`).bind(cid).all()).results)||[]).map(r=>[Number(r.trip_id),r]));
  const now=new Date().toISOString(), stmts=[];
  for(const s of list){
    const h=have.get(s.trip_id);
    if(h&&SNAP_COLS.every(k=>String(h[k]??'')===String(s[k]??''))) continue;
    stmts.push(env.DB.prepare(`INSERT INTO tf_trips (client_id, trip_id, ${SNAP_COLS.join(', ')}, updated_at) VALUES (?,?,${SNAP_COLS.map(()=>'?').join(',')},?)
      ON CONFLICT(client_id, trip_id) DO UPDATE SET ${SNAP_COLS.map(k=>`${k}=excluded.${k}`).join(', ')}, updated_at=excluded.updated_at`).bind(cid,s.trip_id,...SNAP_COLS.map(k=>s[k]),now));
  }
  for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i,i+50));
  return stmts.length;
}

/* ── load everything for one account ── */
export async function tfLoad(env,cid){
  await tfEnsureSchema(env);
  // One round trip to the database for everything.
  const sqls=[`SELECT * FROM tf_trips WHERE client_id=?`, `SELECT * FROM tf_lines WHERE client_id=?`, `SELECT * FROM tf_money WHERE client_id=?`,
    `SELECT * FROM tf_suppliers WHERE client_id=?`, `SELECT * FROM tf_dayclose WHERE client_id=?`, `SELECT month, data_json, by, at FROM tf_month_close WHERE client_id=?`,
    `SELECT trip_id, data_json FROM tf_plans WHERE client_id=?`, `SELECT * FROM tf_agents WHERE client_id=?`, `SELECT * FROM tf_blocks WHERE client_id=?`,
    `SELECT * FROM tf_expenses WHERE client_id=?`, `SELECT * FROM tf_comm WHERE client_id=?`];
  let res; try{ res=(await env.DB.batch(sqls.map(q=>env.DB.prepare(q).bind(cid)))).map(r=>r?.results||[]); }
  catch(e){ res=await Promise.all(sqls.map(async q=>((await env.DB.prepare(q).bind(cid).all()).results)||[])); }
  const [trips, lines, money, suppliers, daycloses, monthCloses, plans, agents, blocks, expenses, comm]=res;
  return {trips, lines, money, suppliers, daycloses, monthCloses, plans:plans.map(p=>({trip_id:Number(p.trip_id), items:J(p.data_json,[])})), agents, blocks, expenses, comm};
}

/* ── per-trip money ── */
// Summaries and supplier ledgers are worked out once per loaded data set (a request), not per report.
const _sumMemo=new WeakMap(), _supMemo=new WeakMap();
export function tfSummaries(data,settings={}){
  let m=_sumMemo.get(data); if(m&&m.settings===settings) return m.map;
  const map=new Map(data.trips.map(t=>[Number(t.trip_id),tfTripSummary(t,data.lines,data.money,settings)]));
  _sumMemo.set(data,{settings,map}); return map;
}
export const tfDate=t=>day(t.depart_date)||'';
export const tfCancelled=t=>String(t.status||'')==='cancelled';
export const tfLive=t=>['advance_paid','confirmed','completed'].includes(String(t.status||''));
export function tfVat(settings,principalSale,principalCost,agentMargin){
  const r=Number(settings?.vat_rate)||0; if(!r||settings.vat_on==='none') return 0;
  const incl=x=>m2(Math.max(0,x)*r/(100+r));
  return settings.vat_on==='full'?m2(incl(principalSale)+incl(agentMargin)):m2(incl(principalSale-principalCost)+incl(agentMargin));
}
// Tax rule keys: a product ('hotel') or a product sold one way ('hotel:agent', 'package:principal').
// The mode-specific rule wins: as an agent you pay tax on your fee, as principal on the full value.
export const tfTaxKeyOk=k=>{ const [p,m,x]=String(k).split(':'); return TF_PRODUCTS.includes(p)&&x===undefined&&(m===undefined||m==='agent'||m==='principal'); };
export function tfTaxRuleFor(settings,product,mode){
  const rules=settings?.tax_rules||{}, p=TF_PRODUCTS.includes(product)?product:'other', m=mode==='agent'?'agent':'principal';
  const r=rules[`${p}:${m}`]||rules[p];
  return r?{rate:Number(r.rate)||0, on:r.on||'none', key:rules[`${p}:${m}`]?`${p}:${m}`:p}:{rate:Number(settings?.vat_rate)||0, on:settings?.vat_on||'none', key:''};
}
// Tax for a set of trip lines: one rate for everything, or per product line when tax_rules are set
// (India: packages 5% on the full value, tickets / hotels 18% on the commission…).
const _vparts=(ls)=>{ const sm=a=>m2(a.reduce((s,x)=>s+m2(x.amount),0)); const s=ls.filter(l=>l.kind==='sale'), c=ls.filter(l=>l.kind==='cost');
  return [sm(s.filter(l=>l.mode!=='agent')), sm(c.filter(l=>l.mode!=='agent')), m2(sm(s.filter(l=>l.mode==='agent'))-sm(c.filter(l=>l.mode==='agent')))]; };
export function tfVatLines(settings,L){
  const rules=settings?.tax_rules||{};
  if(!Object.keys(rules).length) return tfVat(settings,..._vparts(L));
  let v=0;
  for(const g of new Set(L.map(l=>`${l.product||'other'}|${l.mode==='agent'?'agent':'principal'}`))){
    const [p,m]=g.split('|'), r=tfTaxRuleFor(settings,p,m);
    v+=tfVat({vat_rate:r.rate,vat_on:r.on},..._vparts(L.filter(l=>(l.product||'other')===p&&(l.mode==='agent'?'agent':'principal')===m)));
  }
  return m2(v);
}
export function tfTripSummary(t,lines,money,settings={}){
  const L=lines.filter(l=>Number(l.trip_id)===Number(t.trip_id)&&l.status==='active');
  const M=money.filter(m=>Number(m.trip_id)===Number(t.trip_id)&&m.status==='posted');
  const sum=a=>m2(a.reduce((s,x)=>s+m2(x.amount),0));
  const sale=L.filter(l=>l.kind==='sale'), cost=L.filter(l=>l.kind==='cost');
  const saleP=sum(sale.filter(l=>l.mode!=='agent')), saleA=sum(sale.filter(l=>l.mode==='agent'));
  const costP=sum(cost.filter(l=>l.mode!=='agent')), costA=sum(cost.filter(l=>l.mode==='agent'));
  const receipts=sum(M.filter(m=>m.kind==='receipt')), refunds=sum(M.filter(m=>m.kind==='refund'));
  const received=m2(receipts-refunds), cancelled=tfCancelled(t);
  const sales=m2(saleP+saleA), costs=m2(costP+costA);
  const vat=cancelled?0:tfVatLines(settings,L);
  const revenue=cancelled?received:m2(saleP+(saleA-costA)-vat);       // what the books count as income
  // 💱 Billed and paid in the customer's own currency (AED customer, INR books): once nothing is owed
  // in that currency, what is left in our currency is the exchange difference (loss > 0, gain < 0).
  const fx=cancelled?{diff:0,currency:'',fc_balance:0}:tfTripFx(sale,M);
  const profit=cancelled?m2(received-costP):m2(sales-costs-vat-fx.diff);
  const balance=cancelled?0:m2(sales-received-fx.diff);
  const recorded=L.length>0;
  return {trip_id:Number(t.trip_id), sales, costs, sale_principal:saleP, sale_agent:saleA, cost_principal:costP, cost_agent:costA, vat, revenue, profit,
    margin_pct:sales>0?m2(profit/sales*100):0, per_pax:m2(profit/Math.max(1,Number(t.pax)||1)), receipts, refunds, received, balance, cancelled, kept:cancelled?received:0,
    fx_diff:fx.diff, fc_currency:fx.currency, fc_balance:fx.fc_balance, fc_sales:fx.fc_sales||0,
    foreign_vat:m2(cost.reduce((s,l)=>s+m2(l.foreign_vat),0)), recorded,
    estimate:!recorded&&(m2(t.quote_sell)||m2(t.quote_cost))?{sales:m2(t.quote_sell), costs:m2(t.quote_cost), profit:m2(m2(t.quote_sell)-m2(t.quote_cost))}:null};
}

export function tfTripFx(sale,M){
  const c=String(sale[0]?.fc_currency||''), mon=M.filter(m=>m.kind==='receipt'||m.kind==='refund');
  if(!c||sale.some(l=>l.fc_currency!==c)) return {diff:0, currency:'', fc_balance:0};
  const fcSale=m2(sale.reduce((a,l)=>a+m2(l.fc_amount),0));
  if(mon.some(m=>m.fc_currency!==c)) return {diff:0, currency:c, fc_balance:0, fc_sales:fcSale, mixed:true};
  const fcPaid=m2(mon.reduce((a,m)=>a+(m.kind==='refund'?-1:1)*m2(m.fc_amount),0)), fcBal=m2(fcSale-fcPaid);
  if(Math.abs(fcBal)>0.004||!mon.length) return {diff:0, currency:c, fc_balance:fcBal, fc_sales:fcSale};
  const base=m2(sale.reduce((a,l)=>a+m2(l.amount),0)-mon.reduce((a,m)=>a+(m.kind==='refund'?-1:1)*m2(m.amount),0));
  return {diff:base, currency:c, fc_balance:0, fc_sales:fcSale, date:mon.map(m=>m.date).sort().pop()};
}

/* ── suppliers: balances and what is due (payments settle the oldest bills first) ── */
export function tfSupplierLedger(s,data){
  let memo=_supMemo.get(data); if(!memo){ memo=new Map(); _supMemo.set(data,memo); }
  const hit=memo.get(s); if(hit) return hit;
  const out=tfSupplierLedgerRaw(s,data); memo.set(s,out); return out;
}
function tfSupplierLedgerRaw(s,data){
  const trips=new Map(data.trips.map(t=>[Number(t.trip_id),t]));
  const bills=data.lines.filter(l=>l.kind==='cost'&&l.status==='active'&&Number(l.supplier_id)===Number(s.id))
    .filter(l=>{ const t=trips.get(Number(l.trip_id)); return !(t&&tfCancelled(t)&&l.mode==='agent'); })
    .map(l=>{ const t=trips.get(Number(l.trip_id))||{}; return {id:l.id, trip_id:l.trip_id, date:day(l.line_date)||day(l.created_at), due:day(l.due_date)||tfDate(t)||day(l.line_date), amount:m2(l.amount), text:`${l.description||l.product} — ${t.name||'Trip #'+l.trip_id}${t.package?' · '+t.package:''}`, ref:l.ref}; });
  if(m2(s.opening_balance)) bills.unshift({id:0, trip_id:null, date:day(s.opening_date)||'', due:day(s.opening_date)||'', amount:m2(s.opening_balance), text:'Opening balance'});
  for(const b of (data.blocks||[]).filter(b=>Number(b.supplier_id)===Number(s.id)&&m2(b.writeoff)>0))
    bills.push({id:-b.id, trip_id:null, date:day(b.writeoff_date), due:day(b.writeoff_date), amount:m2(b.writeoff), text:`Unused advance written off — ${b.name}`});
  const pays=data.money.filter(m=>m.kind==='supplier_payment'&&m.status==='posted'&&Number(m.supplier_id)===Number(s.id));
  // 💸 Money the supplier paid back (a cancelled booking's refund): it undoes part of what we paid them.
  const refs=data.money.filter(m=>m.kind==='supplier_refund'&&m.status==='posted'&&Number(m.supplier_id)===Number(s.id)), refTotal=m2(refs.reduce((a,p)=>a+m2(p.amount),0));
  const fx=tfSupplierFx(s,data,bills,pays);
  let paid=m2(pays.reduce((a,p)=>a+m2(p.amount),0)-refTotal+fx.diff);
  const open=[...bills].sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999')).map(b=>{ const take=Math.min(paid,b.amount); paid=m2(paid-take); return {...b, open:m2(b.amount-take)}; }).filter(b=>b.open>0.004);
  const billed=m2(bills.reduce((a,b)=>a+b.amount,0)), payTotal=m2(pays.reduce((a,p)=>a+m2(p.amount),0)-refTotal);
  const rows=[...bills.map(b=>({date:b.date, text:b.text, ref:b.ref||'', bill:b.amount, paid:0})), ...pays.map(p=>({date:p.date, text:`Payment ${p.no} (${p.method})${p.fc_currency?` ${p.fc_currency} ${m2(p.fc_amount)} @ ${p.fx_rate}`:''}`, ref:p.ref||'', bill:0, paid:m2(p.amount)})),
    ...refs.map(p=>({date:p.date, text:`Refund received ${p.no} (${p.method})${p.note?' — '+p.note:''}`, ref:p.ref||'', bill:m2(p.amount), paid:0})),
    ...(fx.diff?[{date:fx.date, text:`Exchange ${fx.diff>0?'gain':'loss'} (${s.currency} settled)`, ref:'', bill:0, paid:fx.diff}]:[])]
    .sort((a,b)=>(a.date||'').localeCompare(b.date||''));
  let run=0; for(const r of rows){ run=m2(run+r.bill-r.paid); r.balance=run; }
  return {supplier:{id:s.id, name:s.name, type:s.type, phone:s.phone, currency:s.currency||''}, billed, paid:payTotal, fx_diff:fx.diff, fc_balance:fx.fc_balance, balance:m2(billed-payTotal-fx.diff), credit:paid>0?paid:0, open, statement:rows};
}
// A supplier billed and paid in their own currency: once nothing is owed in that currency, whatever is
// left in our currency is the exchange gain (+) or loss (−) on the rates used.
export function tfSupplierFx(s,data,bills,pays){
  const c=String(s.currency||''); if(!c) return {diff:0, fc_balance:0};
  const fcLines=data.lines.filter(l=>l.kind==='cost'&&l.status==='active'&&Number(l.supplier_id)===Number(s.id));
  if(!fcLines.length||fcLines.some(l=>l.fc_currency!==c)||pays.some(p=>p.fc_currency!==c)) return {diff:0, fc_balance:0};
  const fcBal=m2(fcLines.reduce((a,l)=>a+m2(l.fc_amount),0)-pays.reduce((a,p)=>a+m2(p.fc_amount),0));
  const base=m2(bills.reduce((a,b)=>a+b.amount,0)-pays.reduce((a,p)=>a+m2(p.amount),0));
  if(Math.abs(fcBal)>0.004||!pays.length) return {diff:0, fc_balance:fcBal};
  return {diff:base, fc_balance:0, date:pays.map(p=>p.date).sort().pop()};
}

/* ── customers: one statement per phone (or name when there is no phone) ── */
export const tfCustomerKey=t=>{ const d=String(t.phone||'').replace(/\D/g,''); return d.length>=6?'p'+d.slice(-8):'n'+String(t.name||'').trim().toLowerCase(); };
export function tfCustomerStatement(key,data){
  const trips=data.trips.filter(t=>tfCustomerKey(t)===key), ids=new Set(trips.map(t=>Number(t.trip_id))), rows=[];
  for(const t of trips){
    const L=data.lines.filter(l=>Number(l.trip_id)===Number(t.trip_id)&&l.kind==='sale'&&l.status==='active');
    if(!tfCancelled(t)) for(const l of L) rows.push({date:day(l.line_date)||day(l.created_at), text:`${l.description||l.product} — ${t.package||'Trip #'+t.trip_id}`, ref:t.invoice_no||'', debit:m2(l.amount), credit:0});
  }
  for(const m of data.money.filter(m=>ids.has(Number(m.trip_id))&&m.status==='posted'&&(m.kind==='receipt'||m.kind==='refund'))){
    const t=trips.find(x=>Number(x.trip_id)===Number(m.trip_id));
    rows.push({date:m.date, text:`${m.kind==='refund'?'Refund':'Receipt'} ${m.no} (${m.method})${t?.package?' — '+t.package:''}`, ref:m.ref||'', debit:m.kind==='refund'?m2(m.amount):0, credit:m.kind==='receipt'?m2(m.amount):0});
  }
  for(const t of trips.filter(tfCancelled)){ const s=tfTripSummary(t,data.lines,data.money); if(s.kept>0) rows.push({date:day(t.status_at)||tfDate(t), text:`Cancellation charge — ${t.package||'Trip #'+t.trip_id}`, ref:'', debit:s.kept, credit:0}); }
  rows.sort((a,b)=>(a.date||'').localeCompare(b.date||''));
  let run=0; for(const r of rows){ run=m2(run+r.debit-r.credit); r.balance=run; }
  return {customer:{name:trips[0]?.name||'', phone:trips[0]?.phone||''}, trips:trips.map(t=>({trip_id:t.trip_id, package:t.package, depart_date:t.depart_date, status:t.status})), rows, balance:run};
}

/* ── reports ── */
const inRange=(d,from,to)=>!!d&&(!from||d>=from)&&(!to||d<=to);
export function tfReport(kind,data,settings,p={},today=todayIso()){
  const S=tfSummaries(data,settings);
  const sup=new Map(data.suppliers.map(s=>[Number(s.id),s]));
  const from=day(p.from), to=day(p.to);
  const tripRow=t=>({trip_id:t.trip_id, name:t.name, phone:t.phone, package:t.package, depart_date:t.depart_date, return_date:t.return_date, status:t.status, assigned_to:t.assigned_to, agent:t.agent, branch:t.branch, pax:t.pax, closed:!!t.closed_at, invoice_no:t.invoice_no, ...S.get(Number(t.trip_id))});
  const withMoney=t=>{ const s=S.get(Number(t.trip_id)); return s.recorded||s.received||s.estimate; };

  if(kind==='trip_pl'){
    const rows=data.trips.filter(withMoney).filter(t=>!from&&!to||inRange(tfDate(t),from,to)).map(tripRow).sort((a,b)=>(b.depart_date||'').localeCompare(a.depart_date||''));
    const tot=k=>m2(rows.filter(r=>r.recorded||r.cancelled).reduce((s,r)=>s+(r[k]||0),0));
    return {rows, totals:{sales:tot('sales'), costs:tot('costs'), vat:tot('vat'), revenue:tot('revenue'), profit:tot('profit'), received:tot('received'), balance:tot('balance')}};
  }
  if(kind==='profit_by'){
    const by=['salesperson','agent','package','month','product','branch'].includes(p.by)?p.by:'salesperson', g=new Map();
    const add=(key,f)=>{ const k=key||'—'; const o=g.get(k)||{key:k, trips:0, pax:0, sales:0, costs:0, revenue:0, profit:0}; f(o); g.set(k,o); };
    for(const t of data.trips){
      const s=S.get(Number(t.trip_id)); if(!(s.recorded||s.cancelled&&s.kept)) continue; if((from||to)&&!inRange(tfDate(t),from,to)) continue;
      if(by==='product'){
        const L=data.lines.filter(l=>Number(l.trip_id)===Number(t.trip_id)&&l.status==='active');
        for(const prod of new Set(L.map(l=>l.product))){ const sa=m2(L.filter(l=>l.product===prod&&l.kind==='sale').reduce((a,l)=>a+m2(l.amount),0)), co=m2(L.filter(l=>l.product===prod&&l.kind==='cost').reduce((a,l)=>a+m2(l.amount),0));
          if(s.cancelled) continue; add(prod,o=>{ o.trips++; o.sales=m2(o.sales+sa); o.costs=m2(o.costs+co); o.profit=m2(o.profit+sa-co); o.revenue=m2(o.revenue+sa-co); }); }
        continue;
      }
      const key=by==='salesperson'?t.assigned_to:by==='agent'?t.agent:by==='package'?t.package:by==='branch'?t.branch:(tfDate(t)||'').slice(0,7);
      add(key,o=>{ o.trips++; o.pax+=Number(t.pax)||1; o.sales=m2(o.sales+s.sales); o.costs=m2(o.costs+s.costs); o.revenue=m2(o.revenue+s.revenue); o.profit=m2(o.profit+s.profit); });
    }
    const rows=[...g.values()].map(o=>({...o, margin_pct:o.sales>0?m2(o.profit/o.sales*100):0})).sort((a,b)=>b.profit-a.profit);
    return {by, rows};
  }
  if(kind==='deposits'){
    // Money held for trips that haven't travelled yet: a liability, not profit.
    const rows=data.trips.filter(t=>!tfCancelled(t)&&(!tfDate(t)||tfDate(t)>today)).map(tripRow).filter(r=>r.received>0.004).sort((a,b)=>(a.depart_date||'9999').localeCompare(b.depart_date||'9999'));
    return {rows, total:m2(rows.reduce((s,r)=>s+r.received,0))};
  }
  if(kind==='suppliers'){
    const rows=data.suppliers.map(s=>tfSupplierLedger(s,data)).map(x=>({...x.supplier, billed:x.billed, paid:x.paid, balance:x.balance,
      due_now:m2(x.open.filter(b=>b.due&&b.due<=today).reduce((a,b)=>a+b.open,0)), due_7:m2(x.open.filter(b=>b.due&&b.due<=addDays(today,7)).reduce((a,b)=>a+b.open,0)), next_due:x.open[0]?.due||''}))
      .sort((a,b)=>b.balance-a.balance);
    return {rows, total:m2(rows.reduce((s,r)=>s+r.balance,0))};
  }
  if(kind==='pay_list'){
    // "Pay this supplier": every open bill due within the window, oldest first.
    const until=addDays(today,Math.max(0,Number(p.days)||7)), rows=[];
    for(const s of data.suppliers){ for(const b of tfSupplierLedger(s,data).open) if(!b.due||b.due<=until) rows.push({supplier_id:s.id, supplier:s.name, phone:s.phone, ...b, overdue:!!b.due&&b.due<today}); }
    rows.sort((a,b)=>(a.due||'').localeCompare(b.due||''));
    return {until, rows, total:m2(rows.reduce((s,r)=>s+r.open,0))};
  }
  if(kind==='cash_needed'){
    // Next 30 / 60 / 90 days: supplier bills falling due vs customer balances expected (trips travelling in the window).
    const out=[30,60,90].map(n=>{ const until=addDays(today,n);
      let pay=0; for(const s of data.suppliers) for(const b of tfSupplierLedger(s,data).open) if(!b.due||b.due<=until) pay+=b.open;
      let get=0; for(const t of data.trips){ const s=S.get(Number(t.trip_id)); if(!s.cancelled&&s.balance>0&&(!tfDate(t)||tfDate(t)<=until)) get+=s.balance; }
      return {days:n, until, supplier_due:m2(pay), customer_due:m2(get), gap:m2(get-pay)}; });
    return {windows:out};
  }
  if(kind==='refunds'){
    const rows=data.money.filter(m=>m.kind==='refund'&&(!from&&!to||inRange(m.date,from,to))).map(m=>{ const t=data.trips.find(x=>Number(x.trip_id)===Number(m.trip_id))||{}; return {no:m.no, date:m.date, amount:m2(m.amount), method:m.method, status:m.status, reason:m.note||m.reason, trip_id:m.trip_id, name:t.name, package:t.package, by:m.created_by, approved_by:m.decided_by}; });
    const cancels=data.trips.filter(tfCancelled).filter(t=>!from&&!to||inRange(day(t.status_at)||tfDate(t),from,to)).map(tripRow).filter(r=>r.receipts>0);
    return {refunds:rows.sort((a,b)=>b.date.localeCompare(a.date)), cancellations:cancels, refunded:m2(rows.filter(r=>r.status==='posted').reduce((s,r)=>s+r.amount,0)), kept:m2(cancels.reduce((s,r)=>s+r.kept,0))};
  }
  if(kind==='cashbook'){
    const d=day(p.date)||today, branch=p.branch??null;
    const br=x=>branch==null||branch===''||x.branch===branch;
    // Customer credit moves no money, so it stays out of the cash book.
    const rows=data.money.filter(m=>m.status==='posted'&&m.date===d&&m.method!==TF_CREDIT&&br(m)).map(m=>{ const t=data.trips.find(x=>Number(x.trip_id)===Number(m.trip_id)); const s=sup.get(Number(m.supplier_id));
      return {no:m.no, kind:m.kind, method:m.method, branch:m.branch, cashier:m.created_by, amount:m2(m.amount), in:m.kind==='receipt'||m.kind==='supplier_refund'?m2(m.amount):0, out:m.kind==='receipt'||m.kind==='supplier_refund'?0:m2(m.amount), who:t?.name||s?.name||'', text:t?.package||m.note||''}; })
      .concat((data.expenses||[]).filter(x=>x.status==='posted'&&x.date===d&&br(x)).map(x=>({no:x.no, kind:'expense', method:x.method, branch:x.branch, cashier:x.created_by, amount:m2(x.amount), in:0, out:m2(x.amount), who:x.payee||'', text:(TF_EXPENSE_CATS.find(c=>c[0]===x.category)||[,'Expense'])[1]+(x.note?' — '+x.note:'')})));
    const byMethod={}; for(const r of rows){ byMethod[r.method]=m2((byMethod[r.method]||0)+r.in-r.out); }
    const byCashier={}; for(const r of rows){ byCashier[r.cashier||'—']=m2((byCashier[r.cashier||'—']||0)+r.in-r.out); }
    const closes=data.daycloses.filter(c=>c.date===d).map(c=>({branch:c.branch, ...J(c.data_json,{}), by:c.by, at:c.at}));
    return {date:d, rows, by_method:byMethod, by_cashier:byCashier, in:m2(rows.reduce((s,r)=>s+r.in,0)), out:m2(rows.reduce((s,r)=>s+r.out,0)), closes};
  }
  if(kind==='exceptions') return {rows:tfExceptions(data,settings,S,today)};
  if(kind==='month_pack'){
    const m=/^\d{4}-\d{2}$/.test(p.month||'')?p.month:today.slice(0,7), f=`${m}-01`, t=monthEnd(m);
    const pl=tfReport('trip_pl',data,settings,{from:f,to:t},today);
    const cash=data.money.filter(x=>x.status==='posted'&&inRange(x.date,f,t));
    return {month:m, from:f, to:t, trip_pl:pl, profit_by_salesperson:tfReport('profit_by',data,settings,{by:'salesperson',from:f,to:t},today).rows,
      deposits:tfReport('deposits',data,settings,{},t>today?today:t), suppliers:tfReport('suppliers',data,settings,{},today), refunds:tfReport('refunds',data,settings,{from:f,to:t},today),
      cash:{receipts:m2(cash.filter(x=>x.kind==='receipt').reduce((s,x)=>s+m2(x.amount),0)), refunds:m2(cash.filter(x=>x.kind==='refund').reduce((s,x)=>s+m2(x.amount),0)), supplier_payments:m2(cash.filter(x=>x.kind==='supplier_payment').reduce((s,x)=>s+m2(x.amount),0)-cash.filter(x=>x.kind==='supplier_refund').reduce((s,x)=>s+m2(x.amount),0))},
      closed_trips:data.trips.filter(x=>day(x.closed_at)&&inRange(day(x.closed_at),f,t)).map(tripRow), checklist:tfMonthChecklist(m,data,settings,today), closed:data.monthCloses.find(x=>x.month===m)||null};
  }
  return {error:'Unknown report'};
}

/* ── exceptions: what needs a look ── */
export function tfExceptions(data,settings,S=null,today=todayIso()){
  S=S||tfSummaries(data,settings);
  const out=[], T=t=>({trip_id:t.trip_id, name:t.name, package:t.package, depart_date:t.depart_date});
  for(const t of data.trips){
    const s=S.get(Number(t.trip_id));
    if(s.recorded&&!s.cancelled&&s.sales>0&&s.profit<0) out.push({level:'high', kind:'negative_margin', text:`Loss on this trip: ${s.profit}`, ...T(t)});
    if(!s.cancelled&&tfLive(t)&&tfDate(t)&&tfDate(t)<=today&&s.balance>0.004) out.push({level:'high', kind:'travelled_unpaid', text:`Travelled with ${s.balance} still due`, ...T(t)});
    if(!s.cancelled&&s.sale_principal>0&&s.cost_principal===0&&tfDate(t)&&tfDate(t)<=today) out.push({level:'medium', kind:'no_costs', text:'Travelled but no supplier cost recorded', ...T(t)});
    if(!s.recorded&&!s.cancelled&&s.received>0) out.push({level:'medium', kind:'money_no_sale', text:`Money received (${s.received}) but no sale recorded`, ...T(t)});
  }
  const lim=Number(settings?.approvals?.discount_pct)||0;
  for(const l of data.lines.filter(l=>l.kind==='sale'&&l.status==='active'&&m2(l.list_amount)>m2(l.amount))){
    const pct=m2((m2(l.list_amount)-m2(l.amount))/m2(l.list_amount)*100); const t=data.trips.find(x=>Number(x.trip_id)===Number(l.trip_id))||{trip_id:l.trip_id};
    if(lim&&pct>lim) out.push({level:'medium', kind:'big_discount', text:`Discount ${pct}% (approved by ${l.decided_by||'—'})`, ...T(t)});
  }
  for(const m of data.money.filter(m=>m.status==='pending')){ const t=data.trips.find(x=>Number(x.trip_id)===Number(m.trip_id))||{trip_id:m.trip_id}; out.push({level:'medium', kind:'pending', text:`${m.kind==='refund'?'Refund':'Supplier payment'} ${m.no} waiting for approval`, ...T(t)}); }
  for(const l of data.lines.filter(l=>l.status==='pending')){ const t=data.trips.find(x=>Number(x.trip_id)===Number(l.trip_id))||{trip_id:l.trip_id}; out.push({level:'medium', kind:'pending', text:`Discounted sale waiting for approval`, ...T(t)}); }
  const minM=Number(settings?.min_margin_pct)||0;
  if(minM) for(const t of data.trips){ const s=S.get(Number(t.trip_id)); if(s.recorded&&!s.cancelled&&s.sales>0&&s.profit>=0&&s.margin_pct<minM) out.push({level:'medium', kind:'low_margin', text:`Margin ${s.margin_pct}% is below your ${minM}% minimum`, ...T(t)}); }
  const sup=new Map(data.suppliers.map(x=>[Number(x.id),x.name]));
  for(const l of data.lines.filter(l=>l.kind==='cost'&&l.status==='active'&&Number(l.bill_ok)===0)){ const t=data.trips.find(x=>Number(x.trip_id)===Number(l.trip_id))||{trip_id:l.trip_id};
    out.push({level:'high', kind:'bill_diff', text:`${sup.get(Number(l.supplier_id))||'Supplier'} bill ${l.bill_no||''} is ${m2(l.amount)}, expected ${m2(l.expected)} — check before paying`, ...T(t)}); }
  for(const b of (data.blocks||[]).filter(b=>b.status==='open'&&day(b.release_date))){
    const u=tfBlockUse(b,data); if(u.units_left>0&&b.release_date>=today&&b.release_date<=addDays(today,7)) out.push({level:'high', kind:'block_release', text:`${b.name}: ${u.units_left} unsold — release by ${b.release_date} or the advance is lost`});
    if(u.advance_left>0.004&&b.release_date<today) out.push({level:'medium', kind:'block_unused', text:`${b.name}: ${m2(u.advance_left)} advance unused after the release date — use or write it off`});
  }
  for(const pl of (data.plans||[])){ const t=data.trips.find(x=>Number(x.trip_id)===pl.trip_id); if(!t||tfCancelled(t)) continue;
    const late=tfPlanStatus(pl.items,S.get(pl.trip_id)?.received||0,today).filter(i=>i.overdue_days>0); if(late.length) out.push({level:'high', kind:'instalment_late', text:`${late.length} instalment${late.length>1?'s':''} overdue (${m2(late.reduce((a,i)=>a+i.open,0))})`, ...T(t)}); }
  for(const a of (data.agents||[]).filter(a=>m2(a.credit_limit)>0)){ const ex=tfAgentExposure(a.name,data,S); if(ex>m2(a.credit_limit)) out.push({level:'high', kind:'agent_limit', text:`B2B agent ${a.name} owes ${ex}, over the ${m2(a.credit_limit)} limit`}); }
  for(const x of (data.expenses||[]).filter(x=>x.status==='pending')) out.push({level:'medium', kind:'pending', text:`Expense ${x.no} (${m2(x.amount)}) waiting for approval`});
  for(const c of data.daycloses){ const v=J(c.data_json,{}).variance||{}; const off=Object.entries(v).filter(([,x])=>Math.abs(m2(x))>0.004); if(off.length&&c.date>=addDays(today,-30)) out.push({level:'medium', kind:'cash_short', text:`Day close ${c.date}${c.branch?' ('+c.branch+')':''}: ${off.map(([k,x])=>`${k} ${x>0?'+':''}${x}`).join(', ')}`}); }
  const rank={high:0,medium:1,low:2}; return out.sort((a,b)=>rank[a.level]-rank[b.level]);
}

/* ── payment plans: receipts settle the earliest instalment first ── */
export function tfPlanStatus(items,received,today=todayIso()){
  let left=m2(received);
  return [...(items||[])].sort((a,b)=>String(a.due).localeCompare(String(b.due))).map((i,n)=>{ const amt=m2(i.amount), take=Math.max(0,Math.min(left,amt)); left=m2(left-take);
    const open=m2(amt-take); return {n:n+1, due:day(i.due), amount:amt, label:i.label||'', paid:m2(take), open, status:open<=0.004?'paid':take>0?'part':'open', overdue_days:open>0.004&&day(i.due)&&day(i.due)<today?daysBetween(day(i.due),today):0}; });
}
/* ── B2B agents: what an agent's customers still owe us ── */
export function tfAgentExposure(name,data,S=null){
  const k=String(name||'').trim().toLowerCase(); if(!k) return 0;
  return m2(data.trips.filter(t=>String(t.agent||'').trim().toLowerCase()===k&&!tfCancelled(t)).reduce((a,t)=>a+((S?S.get(Number(t.trip_id)):tfTripSummary(t,data.lines,data.money))?.balance||0),0));
}
/* ── supplier blocks / advances ── */
export function tfBlockUse(b,data){
  const adv=m2(data.money.filter(m=>m.kind==='supplier_payment'&&m.status==='posted'&&Number(m.block_id)===Number(b.id)).reduce((a,m)=>a+m2(m.amount),0));
  const used=data.lines.filter(l=>l.kind==='cost'&&l.status==='active'&&Number(l.block_id)===Number(b.id));
  const usedAmt=m2(used.reduce((a,l)=>a+m2(l.amount),0)), unitsUsed=used.length;
  return {advance:adv, used:usedAmt, advance_left:m2(Math.max(0,adv-usedAmt-m2(b.writeoff))), units:Number(b.units)||0, units_used:unitsUsed, units_left:Math.max(0,(Number(b.units)||0)-unitsUsed)};
}

/* ── month-end checklist ── */
export function tfMonthChecklist(m,data,settings,today=todayIso()){
  const f=`${m}-01`, t=monthEnd(m), S=new Map(data.trips.map(x=>[Number(x.trip_id),tfTripSummary(x,data.lines,data.money,settings)]));
  const cashDays=[...new Set(data.money.filter(x=>x.status==='posted'&&x.method==='Cash'&&inRange(x.date,f,t)).map(x=>x.date))];
  const closedDays=new Set(data.daycloses.map(c=>c.date));
  const pend=data.money.filter(x=>x.status==='pending').length+data.lines.filter(x=>x.status==='pending').length+(data.expenses||[]).filter(x=>x.status==='pending').length;
  const billDiff=data.lines.filter(x=>x.kind==='cost'&&x.status==='active'&&Number(x.bill_ok)===0).length;
  const noCost=data.trips.filter(x=>{ const s=S.get(Number(x.trip_id)); return !s.cancelled&&s.sale_principal>0&&s.cost_principal===0&&inRange(tfDate(x),f,t); });
  const noSale=data.trips.filter(x=>{ const s=S.get(Number(x.trip_id)); return !s.recorded&&!s.cancelled&&s.received>0; });
  const bankLeft=data.money.filter(x=>x.status==='posted'&&x.method!=='Cash'&&inRange(x.date,f,t)&&!x.bank_line_id).length;
  return [
    {key:'days', ok:cashDays.every(d=>closedDays.has(d)), text:'Every day with cash takings has a day close', detail:cashDays.filter(d=>!closedDays.has(d)).join(', ')},
    {key:'approvals', ok:pend===0, text:'No approvals waiting', detail:pend?`${pend} waiting`:''},
    {key:'costs', ok:noCost.length===0, text:'Every trip that travelled this month has its supplier costs', detail:noCost.map(x=>x.name||'#'+x.trip_id).slice(0,10).join(', ')},
    {key:'sales', ok:noSale.length===0, text:'Every trip with money received has its sale recorded', detail:noSale.map(x=>x.name||'#'+x.trip_id).slice(0,10).join(', ')},
    {key:'bank', ok:bankLeft===0, text:'Card / bank / cheque money matched to the bank statement', detail:bankLeft?`${bankLeft} not matched yet`:'', soft:true},
    {key:'bills', ok:billDiff===0, text:'Supplier bills that differ from the expected cost have been checked', detail:billDiff?`${billDiff} to check`:'', soft:true},
  ];
}

/* ── automation: balance reminders and trips ready to close ── */
// The reminder stage due today for a trip: the smallest "days before travel" step it has reached.
export function tfReminderStage(t,s,settings,today=todayIso()){
  const D=tfDate(t); if(!D||s.cancelled||!(s.balance>0.004)||!s.recorded) return null;
  const left=daysBetween(today,D); if(left<0) return null;
  const steps=settings.reminders.days.filter(n=>left<=n); if(!steps.length) return null;
  return {stage:`d${Math.min(...steps)}`, days_left:left};
}
// After an advance: every `after_days` days since the customer's last payment, while a balance is
// pending and the trip hasn't travelled yet. Stage a<last payment date>#<n>, so each one goes once
// and a new payment starts the count again.
export function tfAdvanceReminderStage(t,s,money,settings,today=todayIso()){
  const N=Number(settings.reminders?.after_days)||0;
  if(!(N>0)||!s||s.cancelled||!s.recorded||!(s.balance>0.004)||!(s.received>0.004)||t.closed_at) return null;
  const D=tfDate(t); if(D&&daysBetween(today,D)<0) return null;
  const last=(money||[]).filter(m=>Number(m.trip_id)===Number(t.trip_id)&&m.kind==='receipt'&&m.status==='posted').map(m=>day(m.date)).filter(Boolean).sort().pop();
  if(!last) return null;
  const since=daysBetween(last,today), k=Math.floor(since/N); if(k<1) return null;
  return {stage:`a${last}#${k}`, days_left:D?daysBetween(today,D):999, after:true, since};
}
export function tfReadyToClose(t,s,data,settings,today=todayIso()){
  if(t.closed_at||s.cancelled&&s.kept===0&&!s.recorded) return false;
  const end=day(t.return_date)||tfDate(t); if(!end||addDays(end,Number(settings.auto_close.days)||0)>today) return false;
  if(!s.recorded&&!s.cancelled) return false;
  if(s.balance>0.004) return false;
  if(data.money.some(m=>Number(m.trip_id)===Number(t.trip_id)&&m.status==='pending')||data.lines.some(l=>Number(l.trip_id)===Number(t.trip_id)&&l.status==='pending')) return false;
  // Nothing still owed to a supplier for this trip.
  const supIds=new Set(data.lines.filter(l=>Number(l.trip_id)===Number(t.trip_id)&&l.kind==='cost'&&l.status==='active'&&l.supplier_id).map(l=>Number(l.supplier_id)));
  for(const id of supIds){ const s2=data.suppliers.find(x=>Number(x.id)===id); if(s2&&tfSupplierLedger(s2,data).open.some(b=>Number(b.trip_id)===Number(t.trip_id))) return false; }
  return true;
}

/* ── books: journal entries (called from accounting-core.js buildDesiredEntries) ── */
export async function tfAccSources(env,cid){
  try{
    const r=await env.DB.prepare(`SELECT data_json FROM tf_settings WHERE client_id=?`).bind(cid).first();
    const settings=tfSettings(J(r?.data_json,{})); if(!settings.ledger) return null;
    return {settings, ...(await tfLoad(env,cid))};
  }catch(e){ return null; }
}
export function tfAccEntries(T,ctx,party,warnings,today=todayIso()){
  const K=ctx.byKey, out=[], st=T.settings;
  const need=['TRAVEL_DEPOSITS','TOUR_REV','VISA_REV','CANCEL_INCOME','TOUR_COST','VISA_COST','TRAVEL_PREPAID','TRAVEL_COMMISSION','CASH_SHORT','AR','AP','CASH'].concat((st.vat_on!=='none'&&st.vat_rate)||Object.values(st.tax_rules||{}).some(r=>r.on!=='none'&&r.rate)?['TRAVEL_VAT']:[]);
  const missing=need.filter(k=>!K[k]);
  if(missing.length){ warnings.push({kind:'travel', message:`Trips accounting: accounts missing (${missing.join(', ')}) — open Travel Agency → Accounts → Settings and save to add them.`}); return out; }
  const since=st.since||'0000-00-00', ok=d=>!!d&&d>=since&&d<=today;
  const payAcct=m=>{ if(m===TF_CREDIT) return K.TRAVEL_CREDIT||K.TRAVEL_DEPOSITS; const id=Number(st.methods?.[m]); return id&&ctx.byId[id]?id:(/^cash$/i.test(String(m||''))?K.CASH:(K.UNDEPOSITED||K.CASH)); };
  const post=(type,ref,date,memo,fn)=>{ if(!ok(date)) return; const e=newEntry(type,ref,date,memo); fn(e); if(e.lines.length) out.push(e); };
  const supName=new Map(T.suppliers.map(s=>[Number(s.id),s.name]));
  const revAcct=l=>K[tfRevKey(l.product)]||(l.product==='visa'?K.VISA_REV:K.TOUR_REV), costAcct=l=>K[tfCostKey(l.product)]||(l.product==='visa'?K.VISA_COST:K.TOUR_COST);

  for(const t of T.trips){
    const L=T.lines.filter(l=>Number(l.trip_id)===Number(t.trip_id)&&l.status==='active');
    const M=T.money.filter(m=>Number(m.trip_id)===Number(t.trip_id)&&m.status==='posted'&&(m.kind==='receipt'||m.kind==='refund'));
    if(!L.length&&!M.length) continue;
    const D=tfDate(t)||day(L.map(l=>l.line_date).sort()[0])||'', travelled=!!D&&D<=today, cancelled=tfCancelled(t), live=!cancelled&&(tfLive(t)||L.some(l=>l.kind==='sale'));
    const who=party('customer',t.name||`Trip #${t.trip_id}`), label=`${t.name||''} · ${t.package||'Trip #'+t.trip_id}${D?' '+D:''}`;
    for(const m of M){
      const amt=m.kind==='refund'?-m2(m.amount):m2(m.amount), acct=live&&travelled&&m.date>=D?K.AR:K.TRAVEL_DEPOSITS;
      post('trip_receipt',m.no,m.date,`${m.no}${m.kind==='refund'?' refund':''} — ${label}`,e=>{ dr(e,payAcct(m.method),amt); cr(e,acct,amt,who); });
    }
    const sum=a=>m2(a.reduce((s,x)=>s+m2(x.amount),0));
    if(live&&travelled){
      const sale=L.filter(l=>l.kind==='sale'), cost=L.filter(l=>l.kind==='cost');
      const saleP=sale.filter(l=>l.mode!=='agent'), saleA=sale.filter(l=>l.mode==='agent'), costP=cost.filter(l=>l.mode!=='agent'), costA=cost.filter(l=>l.mode==='agent');
      const total=sum(sale), vat=tfVatLines(st,[...sale,...cost]);
      post('trip_sale',`T${t.trip_id}`,D,`Trip sale ${t.invoice_no||''} — ${label}`,e=>{
        dr(e,K.AR,total,who);
        // principal revenue by account, VAT taken out of it in proportion (VAT-inclusive prices)
        const pTot=sum(saleP), aMargin=m2(sum(saleA)-sum(costA)), base=m2(pTot+Math.max(0,aMargin));
        let vatLeft=vat;
        const byAcct=new Map(); for(const l of saleP) byAcct.set(revAcct(l),m2((byAcct.get(revAcct(l))||0)+m2(l.amount)));
        for(const [acct,amt] of byAcct){ const v=base>0?m2(vat*amt/base):0; vatLeft=m2(vatLeft-v); cr(e,acct,m2(amt-v)); }
        for(const l of costA) cr(e,K.AP,m2(l.amount),party('supplier',supName.get(Number(l.supplier_id))||'Supplier'));
        cr(e,K.TRAVEL_COMMISSION,m2(aMargin-vatLeft));
        if(vat) cr(e,K.TRAVEL_VAT,vat);
      });
      const pre=m2(M.filter(m=>m.date<D).reduce((s,m)=>s+(m.kind==='refund'?-m2(m.amount):m2(m.amount)),0));
      if(pre) post('trip_deposit_apply',`T${t.trip_id}`,D,`Deposits applied — ${label}`,e=>{ dr(e,K.TRAVEL_DEPOSITS,pre,who); cr(e,K.AR,pre,who); });
      const fx=tfTripFx(L.filter(l=>l.kind==='sale'),M);
      if(fx.diff){ const fd=fx.date&&fx.date>D?fx.date:D;
        post('trip_fx',`T${t.trip_id}`,fd,`Exchange difference — ${label} (${fx.currency})`,e=>{ if(fx.diff>0){ dr(e,K.FX_GAIN_LOSS||K.CASH_SHORT,fx.diff); cr(e,K.AR,fx.diff,who); } else { dr(e,K.AR,-fx.diff,who); cr(e,K.FX_GAIN_LOSS||K.CASH_SHORT,-fx.diff); } }); }
    }
    if(cancelled){
      const kept=m2(M.reduce((s,m)=>s+(m.kind==='refund'?-m2(m.amount):m2(m.amount)),0)), cd=day(t.status_at)||D||today;
      if(kept>0) post('trip_cancel',`T${t.trip_id}`,cd>today?today:cd,`Cancellation charges kept — ${label}`,e=>{ dr(e,K.TRAVEL_DEPOSITS,kept,who); cr(e,K.CANCEL_INCOME,kept); });
    }
    /* principal costs (agent costs go through the sale entry) */
    const release=new Map(), endDate=cancelled?(day(t.status_at)||D||today):D;
    for(const l of L.filter(l=>l.kind==='cost'&&l.mode!=='agent')){
      const ld=day(l.line_date)||day(l.created_at), prepaid=!!endDate&&ld<endDate&&!(cancelled&&endDate<=ld), amt=m2(l.amount);
      const sname=supName.get(Number(l.supplier_id))||'Supplier', acct=prepaid?K.TRAVEL_PREPAID:costAcct(l);
      post('trip_cost',`L${l.id}`,ld,`${l.description||l.product} — ${sname} · ${label}${l.ref?' ('+l.ref+')':''}`,e=>{ dr(e,acct,amt); cr(e,K.AP,amt,party('supplier',sname)); });
      if(prepaid&&ld>=since) release.set(costAcct(l),m2((release.get(costAcct(l))||0)+amt));
    }
    if(release.size&&endDate&&endDate<=today) post('trip_cost_release',`T${t.trip_id}`,endDate,`Trip costs released${cancelled?' (cancelled)':''} — ${label}`,e=>{ for(const [acct,amt] of release){ dr(e,acct,amt); cr(e,K.TRAVEL_PREPAID,amt); } });
  }
  /* supplier payments and opening balances */
  for(const m of T.money.filter(m=>m.kind==='supplier_payment'&&m.status==='posted')){
    const sname=supName.get(Number(m.supplier_id))||'Supplier';
    post('trip_supplier_payment',m.no,m.date,`${m.no} — ${sname}${m.ref?' ('+m.ref+')':''}`,e=>{ dr(e,K.AP,m2(m.amount),party('supplier',sname)); cr(e,payAcct(m.method),m2(m.amount)); });
  }
  // 💸 a supplier's refund (cancelled booking): money back in, what they owe us goes down
  for(const m of T.money.filter(m=>m.kind==='supplier_refund'&&m.status==='posted')){
    const sname=supName.get(Number(m.supplier_id))||'Supplier';
    post('trip_supplier_payment',m.no,m.date,`${m.no} refund from ${sname}${m.ref?' ('+m.ref+')':''}`,e=>{ dr(e,payAcct(m.method),m2(m.amount)); cr(e,K.AP,m2(m.amount),party('supplier',sname)); });
  }
  for(const s of T.suppliers.filter(s=>m2(s.opening_balance)&&day(s.opening_date)))
    post('trip_supplier_opening',`S${s.id}`,day(s.opening_date),`Opening balance — ${s.name}`,e=>{ dr(e,K.OPENING_EQUITY||K.TOUR_COST,m2(s.opening_balance)); cr(e,K.AP,m2(s.opening_balance),party('supplier',s.name)); });
  /* office expenses */
  for(const x of (T.expenses||[]).filter(x=>x.status==='posted')){
    const key=(TF_EXPENSE_CATS.find(c=>c[0]===x.category)||[,,'GENERAL_EXP'])[2];
    post('trip_expense',x.no,x.date,`${x.no} — ${(TF_EXPENSE_CATS.find(c=>c[0]===x.category)||[,'Expense'])[1]}${x.payee?' · '+x.payee:''}${x.branch?' ('+x.branch+')':''}`,e=>{ dr(e,K[key]||K.GENERAL_EXP||K.TOUR_COST,m2(x.amount)); cr(e,payAcct(x.method),m2(x.amount)); });
  }
  /* unused supplier advances written off */
  for(const b of (T.blocks||[]).filter(b=>m2(b.writeoff)>0&&day(b.writeoff_date))){
    const sname=supName.get(Number(b.supplier_id))||'Supplier';
    post('trip_block_writeoff',`B${b.id}`,day(b.writeoff_date),`Unused advance written off — ${b.name} (${sname})`,e=>{ dr(e,K.TOUR_COST,m2(b.writeoff)); cr(e,K.AP,m2(b.writeoff),party('supplier',sname)); });
  }
  /* exchange difference on suppliers paid in their own currency */
  for(const s of T.suppliers.filter(s=>s.currency)){
    const L=tfSupplierLedger(s,T); if(!L.fx_diff) continue;
    const dt=T.money.filter(m=>m.kind==='supplier_payment'&&m.status==='posted'&&Number(m.supplier_id)===Number(s.id)).map(m=>m.date).sort().pop();
    post('trip_fx',`S${s.id}`,dt,`Exchange difference — ${s.name} (${s.currency})`,e=>{ dr(e,K.AP,L.fx_diff,party('supplier',s.name)); cr(e,K.FX_GAIN_LOSS||K.CASH_SHORT,L.fx_diff); });
  }
  /* staff commission (marked paid in Reports → Staff commission) */
  const byMonth=new Map(); for(const c of (T.comm||[])) byMonth.set(`${c.month}|${c.email}`,m2((byMonth.get(`${c.month}|${c.email}`)||0)+m2(c.amount)));
  for(const [k,amt] of byMonth){ const [mo,email]=k.split('|'); const end=new Date(Date.UTC(+mo.slice(0,4),+mo.slice(5,7),0)).toISOString().slice(0,10);
    post('trip_staff_comm',`${mo}-${email}`,end>today?today:end,`Staff commission ${mo} — ${email}`,e=>{ dr(e,K.TRAVEL_STAFF_COMM||K.GENERAL_EXP,amt); cr(e,K.TRAVEL_COMM_PAYABLE||K.AP,amt); }); }
  /* day-close cash differences */
  for(const c of T.daycloses){
    const v=J(c.data_json,{}).variance||{}, off=Object.entries(v).filter(([,x])=>Math.abs(m2(x))>0.004);
    if(off.length) post('trip_dayclose',`${c.date}${c.branch?'-'+c.branch:''}`,c.date,`Day close ${c.date}${c.branch?' ('+c.branch+')':''}`,e=>{ for(const [m,x] of off){ dr(e,payAcct(m),m2(x)); cr(e,K.CASH_SHORT,m2(x)); } });
  }
  return out;
}
