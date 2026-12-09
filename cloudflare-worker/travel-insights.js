/* ── Travel Insights (travel agency accounts) — D1 only ────────────────────────────────────────────
   One D1 row per enquiry (travel_enquiries) so the travel CRM can show, without a NocoDB round trip:
     • a customer code per customer (LV-UAE-00012: account-wide running number + phone country)
     • the phone's country from its dialling code, and whether the number is a saved contact
     • route (origin → destination) with the destination country worked out from the airport
     • travel date (a range "5th to 10th" → the 5th; the end is kept as return date)
     • lowest fare shared with the customer
     • when the customer last wrote on WhatsApp and when the team last replied (+ first reply time)
     • staff follow-ups with a date & time (travel_followups) and reminders when they fall due
   and the country-wise dashboard (by phone country or destination country, per day, date filters).
   All analytics are read from D1 (travel_enquiries + travel_enquiry_days); nothing here reads or
   writes NocoDB. Pure helpers first (unit-tested in travel-insights.test.js), then D1 access. ── */

/* ── Phone → country ─────────────────────────────────────────────────────────────────────────── */
// Longest prefix wins (+1 is USA/Canada; +1 284 etc. are rare for this customer base).
export const TI_DIAL=[
  ['971','AE','UAE','🇦🇪'],['966','SA','Saudi Arabia','🇸🇦'],['91','IN','India','🇮🇳'],['974','QA','Qatar','🇶🇦'],
  ['968','OM','Oman','🇴🇲'],['965','KW','Kuwait','🇰🇼'],['973','BH','Bahrain','🇧🇭'],['92','PK','Pakistan','🇵🇰'],
  ['880','BD','Bangladesh','🇧🇩'],['94','LK','Sri Lanka','🇱🇰'],['977','NP','Nepal','🇳🇵'],['960','MV','Maldives','🇲🇻'],
  ['60','MY','Malaysia','🇲🇾'],['65','SG','Singapore','🇸🇬'],['66','TH','Thailand','🇹🇭'],['62','ID','Indonesia','🇮🇩'],
  ['63','PH','Philippines','🇵🇭'],['84','VN','Vietnam','🇻🇳'],['86','CN','China','🇨🇳'],['852','HK','Hong Kong','🇭🇰'],
  ['81','JP','Japan','🇯🇵'],['82','KR','South Korea','🇰🇷'],['44','GB','UK','🇬🇧'],['1','US','USA / Canada','🇺🇸'],
  ['61','AU','Australia','🇦🇺'],['64','NZ','New Zealand','🇳🇿'],['49','DE','Germany','🇩🇪'],['33','FR','France','🇫🇷'],
  ['39','IT','Italy','🇮🇹'],['34','ES','Spain','🇪🇸'],['31','NL','Netherlands','🇳🇱'],['41','CH','Switzerland','🇨🇭'],
  ['43','AT','Austria','🇦🇹'],['7','RU','Russia','🇷🇺'],['90','TR','Turkey','🇹🇷'],['20','EG','Egypt','🇪🇬'],
  ['962','JO','Jordan','🇯🇴'],['961','LB','Lebanon','🇱🇧'],['964','IQ','Iraq','🇮🇶'],['98','IR','Iran','🇮🇷'],
  ['967','YE','Yemen','🇾🇪'],['249','SD','Sudan','🇸🇩'],['254','KE','Kenya','🇰🇪'],['251','ET','Ethiopia','🇪🇹'],
  ['27','ZA','South Africa','🇿🇦'],['212','MA','Morocco','🇲🇦'],['994','AZ','Azerbaijan','🇦🇿'],['995','GE','Georgia','🇬🇪'],
  ['374','AM','Armenia','🇦🇲'],['998','UZ','Uzbekistan','🇺🇿'],['353','IE','Ireland','🇮🇪'],
].sort((a,b)=>b[0].length-a[0].length);
const TI_BY_ISO=new Map(TI_DIAL.map(([d,iso,name,flag])=>[iso,{dial:d,iso,name,flag}]));
TI_BY_ISO.set('CA',{dial:'1',iso:'CA',name:'Canada',flag:'🇨🇦'});
TI_BY_ISO.set('KZ',{dial:'7',iso:'KZ',name:'Kazakhstan',flag:'🇰🇿'});

export function tiDigits(phone){ return String(phone||'').replace(/[^\d]/g,'').replace(/^00/,''); }
// '+971 50 123 4567' / '971501234567' → {dial:'971', iso:'AE', name:'UAE', flag:'🇦🇪'}; unknown → iso ''.
export function tiPhoneCountry(phone){
  const d=tiDigits(phone);
  if(d.length<8) return {dial:'',iso:'',name:'Unknown',flag:'🏳️'};
  for(const [dial,iso,name,flag] of TI_DIAL) if(d.startsWith(dial)) return {dial,iso,name,flag};
  return {dial:'',iso:'',name:'Unknown',flag:'🏳️'};
}
export function tiCountryInfo(iso){ return TI_BY_ISO.get(String(iso||'').toUpperCase())||{dial:'',iso:String(iso||'').toUpperCase(),name:String(iso||'')||'Unknown',flag:'🏳️'}; }
// '+971 50 123 4567': dialling code, then the rest in groups (3-3-4 for 10 digits, else 2-3-4 / 3s).
export function tiFormatPhone(phone){
  const d=tiDigits(phone); if(!d) return '';
  const c=tiPhoneCountry(d); if(!c.dial) return '+'+d;
  const rest=d.slice(c.dial.length);
  let g;
  if(rest.length===10) g=[rest.slice(0,5),rest.slice(5)];                  // India 98765 43210
  else if(rest.length===9) g=[rest.slice(0,2),rest.slice(2,5),rest.slice(5)]; // Gulf 50 123 4567
  else g=rest.match(/.{1,4}/g)||[rest];
  return `+${c.dial} ${g.join(' ')}`;
}

/* ── Airport → country ───────────────────────────────────────────────────────────────────────── */
// Every code the chat route reader (worker.js LT_AIRPORT_ALIASES / LT_PLACE_AIRPORTS) can produce.
const TI_AIRPORT_ISO={
  AE:'DXB AUH SHJ RKT DWC AAN', SA:'JED RUH DMM MED TIF AHB TUU ELQ', IN:'CCJ COK CNN TRV BOM DEL MAA HYD BLR TRZ IXM CJB TCR IXE GOI GOX VTZ VGA TIR PNY MYQ CCU AMD PNQ LKO JAI ATQ VNS GAU BBI IXC NAG IDR PAT SXR STV BDQ IXB',
  QA:'DOH', OM:'MCT SLL', KW:'KWI', BH:'BAH', JO:'AMM', LB:'BEY', EG:'CAI HRG SSH', TR:'IST AYT', IQ:'BGW', IR:'IKA',
  SG:'SIN', MY:'KUL PEN BKI LGK KCH', TH:'BKK HKT CNX KBV', ID:'DPS CGK SUB', PH:'MNL CEB', VN:'SGN HAN DAD', HK:'HKG',
  JP:'NRT KIX', KR:'ICN', CN:'PEK PVG CAN', LK:'CMB', MV:'MLE', NP:'KTM', BD:'DAC CGP', PK:'KHI LHE ISB PEW',
  AZ:'GYD', GE:'TBS', AM:'EVN', KZ:'ALA', UZ:'TAS', RU:'SVO', GB:'LHR MAN BHX', FR:'CDG', DE:'FRA', NL:'AMS', IT:'FCO MXP',
  ES:'MAD BCN', CH:'ZRH', AT:'VIE', KE:'NBO', ET:'ADD', ZA:'JNB', MA:'CMN', US:'JFK ORD IAD SFO LAX', CA:'YYZ YVR',
  AU:'SYD MEL PER BNE', NZ:'AKL',
};
const TI_EXTRA_NAMES={KZ:['Kazakhstan','🇰🇿'],CA:['Canada','🇨🇦']};
const TI_AIRPORT=new Map();
for(const [iso,codes] of Object.entries(TI_AIRPORT_ISO)) for(const c of codes.split(' ')) TI_AIRPORT.set(c,iso);
export function tiAirportCountry(code){
  const iso=TI_AIRPORT.get(String(code||'').trim().toUpperCase())||'';
  if(!iso) return {iso:'',name:'',flag:''};
  if(TI_EXTRA_NAMES[iso]) return {iso,name:TI_EXTRA_NAMES[iso][0],flag:TI_EXTRA_NAMES[iso][1]};
  const c=TI_BY_ISO.get(iso); return {iso,name:c?.name||iso,flag:c?.flag||''};
}

/* ── Customer code ───────────────────────────────────────────────────────────────────────────── */
// LV-AE-00012 → shown as "LV-UAE-00012"? Keep it short and readable: prefix-ISO-number.
export function tiCustomerCode(seq, iso, prefix='LV'){
  const p=String(prefix||'LV').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6)||'LV';
  const c=String(iso||'').toUpperCase().replace(/[^A-Z]/g,'').slice(0,2)||'XX';
  return `${p}-${c}-${String(Math.max(1,Number(seq)||1)).padStart(5,'0')}`;
}

/* ── Travel date ─────────────────────────────────────────────────────────────────────────────── */
// A trip {depart, ret} or a range → the travel date is the start ("5th to 10th" → the 5th).
const ISO=/^\d{4}-\d{2}-\d{2}$/;
export function tiTravelDate(trip){
  const a=String(trip?.depart||'').slice(0,10), b=String(trip?.ret||'').slice(0,10);
  const s=[a,b].filter(x=>ISO.test(x)).sort();
  return {travel_date:s[0]||'', return_date:s.length>1?s[s.length-1]:''};
}
// "5th to 10th", "5-10 Jan", "5 to 10 January 2027", "from 5th until 10th" → {from, to} as ISO dates.
// A month-less range takes the month that makes the start date today or later.
const TI_MONTHS={jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,sept:8,oct:9,nov:10,dec:11};
export function tiParseDayRange(text, now=new Date()){
  const s=String(text||'').toLowerCase();
  const m=/\b(?:from\s+)?(\d{1,2})(?:st|nd|rd|th)?\s*(?:(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s*)?(?:to|till|until|-|–|—)\s*(\d{1,2})(?:st|nd|rd|th)?\b(?:\s*(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?)?(?:\s*,?\s*(20\d\d))?/.exec(s);
  if(!m) return null;
  const d1=Number(m[1]), d2=Number(m[3]);
  if(d1<1||d1>31||d2<1||d2>31) return null;
  const mon1=m[2]!=null?TI_MONTHS[m[2]]:m[4]!=null?TI_MONTHS[m[4]]:null;
  const mon2=m[4]!=null?TI_MONTHS[m[4]]:mon1;
  const today=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
  let y=m[5]?Number(m[5]):today.getUTCFullYear(), mo=mon1!=null?mon1:today.getUTCMonth();
  let start=new Date(Date.UTC(y,mo,d1));
  if(!m[5]&&start<today){ if(mon1==null) start=new Date(Date.UTC(y,mo+1,d1)); else start=new Date(Date.UTC(y+1,mo,d1)); }
  if(start.getUTCDate()!==d1) return null;                         // 31st of a 30-day month
  const endMonthGiven=m[4]!=null;
  let end=new Date(Date.UTC(start.getUTCFullYear(), endMonthGiven?mon2:start.getUTCMonth(), d2));
  if(end<start) end=endMonthGiven?new Date(Date.UTC(end.getUTCFullYear()+1, mon2, d2)):new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth()+1, d2));
  const iso=d=>d.toISOString().slice(0,10);
  return {from:iso(start), to:iso(end)};
}

/* ── Message times ───────────────────────────────────────────────────────────────────────────── */
// The enquiry row after one more message: dir 'in' = customer, 'out' = team. first_reply_secs is
// the gap between the customer's first message and the team's first reply after it.
export function tiApplyMessage(row, dir, at, {agent=false, agentName=''}={}){
  const r={...row}; const t=String(at||new Date().toISOString());
  if(dir==='out'&&agent&&(!r.last_agent_at||t>r.last_agent_at)){ r.last_agent_at=t; if(agentName) r.last_agent_name=String(agentName).slice(0,80); }
  if(dir==='in'){
    if(!r.first_in_at) r.first_in_at=t;
    if(!r.last_in_at||t>r.last_in_at) r.last_in_at=t;
    r.msgs_in=(Number(r.msgs_in)||0)+1;
  }else{
    if(!r.last_out_at||t>r.last_out_at) r.last_out_at=t;
    r.msgs_out=(Number(r.msgs_out)||0)+1;
    if(!r.first_reply_at&&r.first_in_at&&t>=r.first_in_at){
      r.first_reply_at=t;
      r.first_reply_secs=Math.max(0,Math.round((Date.parse(t)-Date.parse(r.first_in_at))/1000));
    }
  }
  return r;
}
// "Waiting for reply" = the customer wrote after the team's last reply.
export function tiAwaitingReply(row){ return !!row?.last_in_at && (!row.last_out_at || row.last_in_at>row.last_out_at); }

/* ── Follow-ups ──────────────────────────────────────────────────────────────────────────────── */
export function tiValidFollowup(b){
  const due=String(b?.due_at||'').trim();
  const t=Date.parse(due);
  if(!due||!Number.isFinite(t)) return {error:'Pick a follow-up date and time'};
  return {due_at:new Date(t).toISOString(), note:String(b?.note||'').trim().slice(0,500), assignee:String(b?.assignee||'').trim().slice(0,120)};
}

/* ── D1 ──────────────────────────────────────────────────────────────────────────────────────── */
export const TI_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS travel_enquiries (
    client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, customer_code TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '', phone_iso TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
    saved INTEGER NOT NULL DEFAULT 0, photo_url TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT '', destination TEXT NOT NULL DEFAULT '', dest_iso TEXT NOT NULL DEFAULT '',
    route TEXT NOT NULL DEFAULT '', travel_date TEXT NOT NULL DEFAULT '', return_date TEXT NOT NULL DEFAULT '',
    enquiry_type TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '',
    lowest_fare REAL, fare_currency TEXT NOT NULL DEFAULT '', fare_note TEXT NOT NULL DEFAULT '', fare_at TEXT NOT NULL DEFAULT '',
    first_in_at TEXT NOT NULL DEFAULT '', last_in_at TEXT NOT NULL DEFAULT '', last_out_at TEXT NOT NULL DEFAULT '',
    first_reply_at TEXT NOT NULL DEFAULT '', first_reply_secs INTEGER, msgs_in INTEGER NOT NULL DEFAULT 0, msgs_out INTEGER NOT NULL DEFAULT 0,
    last_agent_at TEXT NOT NULL DEFAULT '', last_agent_name TEXT NOT NULL DEFAULT '',
    created_day TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (client_id, lead_id))`,
  `CREATE INDEX IF NOT EXISTS idx_tenq_phone_country ON travel_enquiries(client_id, phone_iso, created_day)`,
  `CREATE INDEX IF NOT EXISTS idx_tenq_dest_country ON travel_enquiries(client_id, dest_iso, created_day)`,
  `CREATE INDEX IF NOT EXISTS idx_tenq_day ON travel_enquiries(client_id, created_day)`,
  `CREATE INDEX IF NOT EXISTS idx_tenq_phone ON travel_enquiries(client_id, phone)`,
  `CREATE INDEX IF NOT EXISTS idx_tenq_code ON travel_enquiries(client_id, customer_code)`,
  `CREATE TABLE IF NOT EXISTS travel_insights_sync (client_id INTEGER PRIMARY KEY, lead_cursor TEXT NOT NULL DEFAULT '', msg_cursor INTEGER NOT NULL DEFAULT 0, quote_cursor TEXT NOT NULL DEFAULT '', synced_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS travel_customer_seq (client_id INTEGER PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS travel_followups (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL,
    due_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', assignee TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'scheduled', notified_at TEXT, done_at TEXT,
    created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_tfu_due ON travel_followups(status, due_at)`,
  `CREATE INDEX IF NOT EXISTS idx_tfu_lead ON travel_followups(client_id, lead_id, status)`,
];
const _ready=new WeakMap();
export async function tiEnsure(env){
  if(!env?.DB) throw new Error('D1 not bound');
  if(_ready.get(env.DB)) return;
  for(const s of TI_SCHEMA) await env.DB.prepare(s).run();
  _ready.set(env.DB,true);
}
const nowIso=()=>new Date().toISOString();

// Same customer (phone) keeps the same code across enquiries; a new phone gets the next number.
async function tiCodeFor(env, cid, phone, iso, prefix){
  if(phone){
    const r=await env.DB.prepare(`SELECT customer_code FROM travel_enquiries WHERE client_id=? AND phone=? AND customer_code<>'' LIMIT 1`).bind(cid,phone).first();
    if(r?.customer_code) return r.customer_code;
  }
  await env.DB.prepare(`INSERT INTO travel_customer_seq(client_id,n) VALUES(?,1) ON CONFLICT(client_id) DO UPDATE SET n=n+1`).bind(cid).run();
  const s=await env.DB.prepare(`SELECT n FROM travel_customer_seq WHERE client_id=?`).bind(cid).first();
  return tiCustomerCode(s?.n||1, iso, prefix);
}

const TI_COLS=['phone','phone_iso','name','saved','photo_url','origin','destination','dest_iso','route','travel_date','return_date','enquiry_type','stage','owner','lowest_fare','fare_currency','fare_note','fare_at','first_in_at','last_in_at','last_out_at','first_reply_at','first_reply_secs','msgs_in','msgs_out','last_agent_at','last_agent_name'];
export async function tiGet(env, cid, leadId){
  await tiEnsure(env);
  return await env.DB.prepare(`SELECT * FROM travel_enquiries WHERE client_id=? AND lead_id=?`).bind(cid,Number(leadId)).first();
}
// Creates the enquiry row on first sight (code, phone country, created day) and merges `patch`.
export async function tiUpsert(env, cid, leadId, patch={}, {phone='', createdAt='', prefix='LV'}={}){
  await tiEnsure(env);
  leadId=Number(leadId); if(!cid||!leadId) return null;
  let row=await tiGet(env, cid, leadId);
  const t=nowIso();
  if(!row){
    const p=tiDigits(phone||patch.phone||'');
    const pc=tiPhoneCountry(p);
    const code=await tiCodeFor(env, cid, p, pc.iso, prefix);
    const created=String(createdAt||t);
    await env.DB.prepare(`INSERT OR IGNORE INTO travel_enquiries(client_id,lead_id,customer_code,phone,phone_iso,created_day,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`)
      .bind(cid,leadId,code,p,pc.iso,created.slice(0,10),created,t).run();
    row=await tiGet(env, cid, leadId);
  }
  const next={...patch};
  if(next.destination!==undefined&&next.dest_iso===undefined) next.dest_iso=tiAirportCountry(next.destination).iso;
  if(next.origin!==undefined||next.destination!==undefined){
    const o=next.origin!==undefined?next.origin:row.origin, d=next.destination!==undefined?next.destination:row.destination;
    if(next.route===undefined&&o&&d) next.route=`${o} → ${d}`;
  }
  const sets=[], vals=[];
  for(const k of TI_COLS) if(next[k]!==undefined&&next[k]!==row[k]){ sets.push(`${k}=?`); vals.push(next[k]===null?null:typeof next[k]==='number'?next[k]:String(next[k])); }
  if(sets.length){
    await env.DB.prepare(`UPDATE travel_enquiries SET ${sets.join(',')}, updated_at=? WHERE client_id=? AND lead_id=?`).bind(...vals,t,cid,leadId).run();
    row=await tiGet(env, cid, leadId);
  }
  return row;
}
// A WhatsApp message on the lead: keeps first/last in/out times and the first reply time.
const TI_MSG_KEYS=['first_in_at','last_in_at','last_out_at','first_reply_at','first_reply_secs','msgs_in','msgs_out','last_agent_at','last_agent_name'];
export async function tiRecordMessage(env, cid, leadId, dir, at, opts={}){
  const row=await tiUpsert(env, cid, leadId, {}, opts); if(!row) return null;
  const n=tiApplyMessage(row, dir, at, opts);
  const patch={}; for(const k of TI_MSG_KEYS) if(n[k]!==row[k]) patch[k]=n[k];
  return await tiUpsert(env, cid, leadId, patch);
}
// The lowest fare shared: only replaces the stored fare when it is lower (or the currency changed).
export async function tiRecordFare(env, cid, leadId, amount, currency, note='', opts={}){
  const a=Number(amount); if(!(a>0)) return null;
  const row=await tiUpsert(env, cid, leadId, {}, opts); if(!row) return null;
  const cur=String(currency||'').toUpperCase().slice(0,3);
  if(row.lowest_fare!=null && row.fare_currency===cur && Number(row.lowest_fare)<=a) return row;
  return await tiUpsert(env, cid, leadId, {lowest_fare:a, fare_currency:cur, fare_note:String(note||'').slice(0,200), fare_at:nowIso()});
}

/* ── Dashboard queries (D1 only) ─────────────────────────────────────────────────────────────── */
const DAY=/^\d{4}-\d{2}-\d{2}$/;
function tiRange(q){
  const to=DAY.test(q?.to||'')?q.to:nowIso().slice(0,10);
  const from=DAY.test(q?.from||'')?q.from:new Date(Date.parse(to+'T00:00:00Z')-29*864e5).toISOString().slice(0,10);
  return from<=to?{from,to}:{from:to,to:from};
}
const tiBy=q=>q?.by==='destination'?'dest_iso':'phone_iso';
// Country totals + per-day counts for the range; `country` narrows the daily series.
export async function tiCountrySummary(env, cid, q={}){
  await tiEnsure(env);
  const {from,to}=tiRange(q), col=tiBy(q);
  const countries=(await env.DB.prepare(`SELECT ${col} AS iso, COUNT(*) AS enquiries, SUM(CASE WHEN saved=1 THEN 1 ELSE 0 END) AS saved,
      SUM(CASE WHEN lowest_fare IS NOT NULL THEN 1 ELSE 0 END) AS quoted, SUM(CASE WHEN first_reply_at<>'' THEN 1 ELSE 0 END) AS replied,
      AVG(first_reply_secs) AS avg_reply_secs
    FROM travel_enquiries WHERE client_id=? AND created_day BETWEEN ? AND ? GROUP BY ${col} ORDER BY enquiries DESC`).bind(cid,from,to).all()).results||[];
  const iso=String(q?.country||'').toUpperCase();
  const daily=(await env.DB.prepare(`SELECT created_day AS day, COUNT(*) AS enquiries FROM travel_enquiries
    WHERE client_id=? AND created_day BETWEEN ? AND ? ${iso?`AND ${col}=?`:''} GROUP BY created_day ORDER BY created_day`).bind(...[cid,from,to,...(iso?[iso]:[])]).all()).results||[];
  const total=countries.reduce((s,c)=>s+Number(c.enquiries||0),0);
  return {from,to,by:q?.by==='destination'?'destination':'phone', total,
    countries:countries.map(c=>({...tiCountryInfo(c.iso), iso:c.iso||'', name:c.iso?tiCountryInfo(c.iso).name:'Unknown', enquiries:Number(c.enquiries)||0, saved:Number(c.saved)||0, quoted:Number(c.quoted)||0, replied:Number(c.replied)||0, avg_reply_secs:c.avg_reply_secs==null?null:Math.round(c.avg_reply_secs)})),
    daily:daily.map(d=>({day:d.day, enquiries:Number(d.enquiries)||0}))};
}
// The full enquiry list for one country (or all) and a date range; day= narrows to one day.
export async function tiCountryList(env, cid, q={}){
  await tiEnsure(env);
  let {from,to}=tiRange(q); if(DAY.test(q?.day||'')) from=to=q.day;
  const col=tiBy(q), iso=String(q?.country||'').toUpperCase();
  const where=[`client_id=?`,`created_day BETWEEN ? AND ?`], args=[cid,from,to];
  if(q?.country!==undefined&&q.country!==''){ where.push(`${col}=?`); args.push(iso==='UNKNOWN'?'':iso); }
  const limit=Math.min(2000, Math.max(1, Number(q?.limit)||500));
  const rows=(await env.DB.prepare(`SELECT * FROM travel_enquiries WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`).bind(...args,limit).all()).results||[];
  return {from,to,count:rows.length,rows:rows.map(tiDecorate)};
}
export function tiDecorate(r){
  if(!r) return r;
  const pc=tiCountryInfo(r.phone_iso), dc=r.dest_iso?tiCountryInfo(r.dest_iso):tiAirportCountry(r.destination);
  const dn=r.dest_iso==='KZ'?'Kazakhstan':r.dest_iso==='CA'?'Canada':dc.name;
  return {...r, phone_display:tiFormatPhone(r.phone), phone_country:r.phone_iso?pc.name:'Unknown', phone_flag:r.phone_iso?pc.flag:'🏳️',
    dest_country:r.dest_iso||r.destination?dn||'':'', dest_flag:dc.flag||'', awaiting_reply:tiAwaitingReply(r)};
}

/* ── Follow-ups (D1) ─────────────────────────────────────────────────────────────────────────── */
export async function tiAddFollowup(env, cid, leadId, body, by=''){
  await tiEnsure(env);
  const v=tiValidFollowup(body); if(v.error) return v;
  const r=await env.DB.prepare(`INSERT INTO travel_followups(client_id,lead_id,due_at,note,assignee,created_by,created_at) VALUES(?,?,?,?,?,?,?)`)
    .bind(cid,Number(leadId),v.due_at,v.note,v.assignee||by,String(by||''),nowIso()).run();
  return {id:r?.meta?.last_row_id, ...v};
}
export async function tiListFollowups(env, cid, {leadId, status, from, to}={}){
  await tiEnsure(env);
  const where=['client_id=?'], args=[cid];
  if(leadId){ where.push('lead_id=?'); args.push(Number(leadId)); }
  if(status){ where.push('status=?'); args.push(String(status)); }
  if(from){ where.push('due_at>=?'); args.push(String(from)); }
  if(to){ where.push('due_at<=?'); args.push(String(to)); }
  return (await env.DB.prepare(`SELECT * FROM travel_followups WHERE ${where.join(' AND ')} ORDER BY due_at LIMIT 500`).bind(...args).all()).results||[];
}
export async function tiUpdateFollowup(env, cid, id, body){
  await tiEnsure(env);
  const row=await env.DB.prepare(`SELECT * FROM travel_followups WHERE client_id=? AND id=?`).bind(cid,Number(id)).first();
  if(!row) return {error:'Follow-up not found'};
  if(body?.status==='done'||body?.status==='cancelled'){
    await env.DB.prepare(`UPDATE travel_followups SET status=?, done_at=? WHERE id=?`).bind(body.status,nowIso(),row.id).run();
  }else if(body?.due_at){
    const v=tiValidFollowup({...row,...body}); if(v.error) return v;
    await env.DB.prepare(`UPDATE travel_followups SET due_at=?, note=?, assignee=?, status='scheduled', notified_at=NULL WHERE id=?`).bind(v.due_at,v.note,v.assignee||row.assignee,row.id).run();
  }
  return await env.DB.prepare(`SELECT * FROM travel_followups WHERE id=?`).bind(row.id).first();
}
// Every minute: follow-ups that are due and not yet notified → deps.notify(row) (push / WhatsApp to
// the assignee). Marked notified first so a slow notify is never sent twice.
export async function tiRunDueFollowups(env, deps, now=new Date()){
  if(!env?.DB) return {sent:0};
  await tiEnsure(env);
  const due=(await env.DB.prepare(`SELECT * FROM travel_followups WHERE status='scheduled' AND notified_at IS NULL AND due_at<=? ORDER BY due_at LIMIT 50`).bind(now.toISOString()).all()).results||[];
  let sent=0;
  for(const f of due){
    const claim=await env.DB.prepare(`UPDATE travel_followups SET notified_at=? WHERE id=? AND notified_at IS NULL`).bind(now.toISOString(),f.id).run();
    if(!claim?.meta?.changes) continue;
    try{ await deps.notify(f); sent++; }catch(e){}
  }
  return {sent};
}

/* ── Sync: leads_d1 + lead_messages + live_travel_quotes → travel_enquiries (D1 → D1) ─────────── */
// What a lead (Fast Leads copy in leads_d1) says about the enquiry. deps.routeCodes(text) →
// {origin, destination} IATA codes or null (worker.js ltParseFlightRoute).
export function tiFieldsFromLead(lead, deps={}){
  let d={}; try{ d=typeof lead.data_json==='string'?JSON.parse(lead.data_json||'{}'):(lead.data||{}); }catch(e){}
  const out={stage:String(lead.stage||d.Stage||''), owner:String(lead.owner||d.Owner||'')};
  const name=String(d.Name||'').trim(); if(name) out.name=name.slice(0,120);
  if(d.EnquiryType) out.enquiry_type=String(d.EnquiryType).slice(0,60);
  let trips=[]; try{ trips=typeof d.TravelTrips==='string'?JSON.parse(d.TravelTrips||'[]'):(d.TravelTrips||[]); }catch(e){}
  trips=(Array.isArray(trips)?trips:[]).filter(t=>t&&(t.depart||t.ret));
  // The trip still to come first, else the latest one.
  const today=new Date().toISOString().slice(0,10);
  const sorted=trips.map(t=>({...t,...tiTravelDate(t)})).filter(t=>t.travel_date).sort((a,b)=>a.travel_date<b.travel_date?-1:1);
  const trip=sorted.find(t=>t.travel_date>=today)||sorted[sorted.length-1]||null;
  if(trip){ out.travel_date=trip.travel_date; out.return_date=trip.return_date; }
  else{
    const [a,b]=String(d.TravelDates||'').split('→').map(x=>String(x||'').trim().slice(0,10));
    const td=tiTravelDate({depart:a,ret:b}); if(td.travel_date){ out.travel_date=td.travel_date; out.return_date=td.return_date; }
  }
  const routeText=String(trip?.route||d.TravelRoute||'').trim();
  const destText=String(d.Destination||'').trim();
  if(routeText) out.route=routeText.slice(0,80);
  const codes=routeText&&deps.routeCodes?deps.routeCodes(routeText):null;
  if(codes?.origin) out.origin=codes.origin;
  let dest=codes?.destination?codes:null;
  if(!dest&&destText&&deps.routeCodes){ const c2=deps.routeCodes(`x to ${destText}`)||deps.routeCodes(destText); if(c2?.destination) dest=c2; }
  if(dest){
    // A guessed airport (the customer named a country) gives the country, not the airport.
    if(!dest.guessed) out.destination=dest.destination;
    out.dest_iso=tiAirportCountry(dest.destination).iso;
  }
  if(String(d.ContactSaved||'').toLowerCase()==='yes') out.saved=1;
  if(d.PhotoUrl) out.photo_url=String(d.PhotoUrl).slice(0,500);
  return out;
}

async function tiCursor(env, cid){
  return await env.DB.prepare(`SELECT * FROM travel_insights_sync WHERE client_id=?`).bind(cid).first()
    ||{client_id:cid, lead_cursor:'', msg_cursor:0, quote_cursor:''};
}
async function tiSaveCursor(env, cur){
  await env.DB.prepare(`INSERT INTO travel_insights_sync(client_id,lead_cursor,msg_cursor,quote_cursor,synced_at) VALUES(?,?,?,?,?)
    ON CONFLICT(client_id) DO UPDATE SET lead_cursor=excluded.lead_cursor, msg_cursor=excluded.msg_cursor, quote_cursor=excluded.quote_cursor, synced_at=excluded.synced_at`)
    .bind(cur.client_id, cur.lead_cursor||'', Number(cur.msg_cursor)||0, cur.quote_cursor||'', nowIso()).run();
}
const _lmIdx=new WeakMap();
const tableExists=async(env,name)=>!!(await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).bind(name).first().catch(()=>null));

// One pass for one account. Batches are capped so a first run over a big account catches up over a
// few ticks instead of timing out. Returns {leads, messages, fares}.
export async function tiSyncClient(env, cid, deps={}, {leadBatch=300, msgBatch=3000, prefix='LV'}={}){
  await tiEnsure(env);
  cid=Number(cid); const cur=await tiCursor(env, cid);
  const out={leads:0, messages:0, fares:0};
  const leadRow=async id=>env.DB.prepare(`SELECT id,phone,stage,owner,created_at,updated_at,data_json FROM leads_d1 WHERE client_id=? AND id=?`).bind(cid,Number(id)).first().catch(()=>null);
  const hasLeads=await tableExists(env,'leads_d1');
  // 1) Leads changed since the last pass.
  if(hasLeads){
    // By updated_at on its index (idx_leads_d1_updated); a lead with no updated_at is picked up by
    // its messages below instead.
    const leads=(await env.DB.prepare(`SELECT id,phone,stage,owner,created_at,updated_at,data_json FROM leads_d1 WHERE client_id=? AND updated_at>? ORDER BY updated_at LIMIT ?`)
      .bind(cid, cur.lead_cursor||'', leadBatch).all()).results||[];
    for(const l of leads){
      await tiUpsert(env, cid, l.id, tiFieldsFromLead(l, deps), {phone:l.phone, createdAt:l.created_at, prefix});
      cur.lead_cursor=String(l.updated_at||cur.lead_cursor); out.leads++;
    }
  }
  // 2) WhatsApp messages since the last pass, folded per lead, then one write per lead.
  if(await tableExists(env,'lead_messages')){
    // The cursor walks lead_messages by id per account — this index keeps each pass to the new rows.
    if(!_lmIdx.get(env.DB)){ await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_lm_client_rowid ON lead_messages(client_id, id)`).run(); _lmIdx.set(env.DB,true); }
    const cols=new Set(((await env.DB.prepare(`PRAGMA table_info(lead_messages)`).all()).results||[]).map(c=>c.name));
    const extra=`${cols.has('sender_type')?',sender_type':''}${cols.has('sender_name')?',sender_name':''}${cols.has('kind')?',kind':''}`;
    const msgs=(await env.DB.prepare(`SELECT id,lead_id,role,ts${extra} FROM lead_messages WHERE client_id=? AND id>? ORDER BY id LIMIT ?`).bind(cid, Number(cur.msg_cursor)||0, msgBatch).all()).results||[];
    const byLead=new Map();
    for(const m of msgs){ cur.msg_cursor=Math.max(Number(cur.msg_cursor)||0, Number(m.id)); if(!byLead.has(m.lead_id)) byLead.set(m.lead_id,[]); byLead.get(m.lead_id).push(m); }
    for(const [leadId, list] of byLead){
      let row=await tiGet(env, cid, leadId);
      if(!row){
        const l=hasLeads?await leadRow(leadId):null;
        row=await tiUpsert(env, cid, leadId, l?tiFieldsFromLead(l, deps):{}, {phone:l?.phone||'', createdAt:l?.created_at||list[0].ts, prefix});
      }
      if(!row) continue;
      let n=row;
      for(const m of list.sort((a,b)=>a.ts<b.ts?-1:1)){
        if(m.kind==='note'||m.kind==='event'||m.role==='system') continue;
        const dir=m.role==='user'?'in':'out';
        n=tiApplyMessage(n, dir, m.ts, {agent:dir==='out'&&String(m.sender_type||'')==='agent', agentName:m.sender_name||''});
        out.messages++;
      }
      const patch={}; for(const k of TI_MSG_KEYS) if(n[k]!==row[k]) patch[k]=n[k];
      if(Object.keys(patch).length) await tiUpsert(env, cid, leadId, patch);
    }
  }
  // 3) Fares quoted on the Live Agency (live_travel_quotes with a lead) → lowest fare.
  if(await tableExists(env,'live_travel_quotes')){
    const qs=(await env.DB.prepare(`SELECT lead_id,total_amount,currency,quote_ref,updated_at FROM live_travel_quotes WHERE client_id=? AND lead_id<>'' AND updated_at>? AND total_amount>0 ORDER BY updated_at LIMIT 500`)
      .bind(cid, cur.quote_cursor||'').all()).results||[];
    for(const q of qs){
      cur.quote_cursor=String(q.updated_at||cur.quote_cursor);
      if(!Number(q.lead_id)) continue;
      const l=hasLeads&&!(await tiGet(env,cid,q.lead_id))?await leadRow(q.lead_id):null;
      if(await tiRecordFare(env, cid, q.lead_id, q.total_amount, q.currency, `Quote ${q.quote_ref}`, {phone:l?.phone||'', createdAt:l?.created_at||'', prefix})) out.fares++;
    }
  }
  await tiSaveCursor(env, cur);
  return out;
}
