/* ── 💬 Travel accounts — money spotted in WhatsApp chats, waiting for a person to approve ──
   Every 15 minutes (and when someone presses "Check chats now") new chat messages of a travel agency
   are read from lead_messages. A message that talks about money — "I transferred 2,000 QAR", a bank
   slip after "payment done", our staff writing "received 1500 thanks", a supplier sending "invoice
   4,800 due Friday" — becomes a suggestion in tf_chat_tx, matched to the customer's trip (or the
   supplier) by phone. NOTHING is recorded until someone approves it in Trip Accounts → From chats;
   approving runs the normal receipt / refund / supplier-cost rules (limits, approvals, locked months).
   Rules first (fast, free, multilingual keywords); an optional AI read (deps.aiExtract) fills gaps. */
import {m2,day,todayIso,addDays,tfLoad,tfSummaries,tfCancelled,tfDate,tfEnsureSchema,J} from './travel-accounts.js';

const AR_DIGITS=s=>String(s||'').replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g,d=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
const CUR_RE='QAR|SAR|AED|KWD|BHD|OMR|INR|USD|EUR|GBP|PKR|EGP|QR|SR|Rs\\.?|₹|\\$|ر\\.?\\s?ق|ريال|درهم|دينار|dhs?|riyals?|dirhams?|rupees?';
const CUR_NORM=c=>{ const x=String(c||'').toLowerCase().replace(/\s/g,''); if(!x) return '';
  if(/^(qar|qr|ر\.?ق|riyals?|ريال)$/.test(x)) return 'QAR'; if(/^(sar|sr)$/.test(x)) return 'SAR'; if(/^(aed|dhs?|dirhams?|درهم)$/.test(x)) return 'AED';
  if(/^(inr|rs\.?|₹|rupees?)$/.test(x)) return 'INR'; if(x==='$'||x==='usd') return 'USD'; if(x==='دينار') return 'KWD'; return x.toUpperCase().slice(0,3); };

const PAID=/\b(paid|i\s*pay(ed)?|transferr?ed|transfer(red)?\s*(done|completed|made)|sent\s*(you|the|it|money|amount|payment)?|deposited|payment\s*(done|made|sent|completed)|advance\s*(paid|sent|done)|settled|remitted|gpay(ed)?|paid\s*via|fawran|benefit\s*pay|bank\s*slip|payment\s*slip|screenshot\s*of\s*(the\s*)?payment)\b|حولت|حوّلت|تم\s*التحويل|دفعت|ارسلت\s*المبلغ|أرسلت\s*المبلغ|سددت|ട്രാൻസ്ഫർ\s*ചെയ്തു|അയച്ചു|പണം\s*അടച്ചു|पैसे\s*भेज|भुगतान\s*कर\s*दिया|ادا\s*کر\s*دی/i;
const REFUND=/\b(refund|money\s*back|return\s*(my|the)\s*(money|amount|payment)|reimburse|cancel\s*and\s*refund)\b|استرجاع|استرداد|ارجاع\s*المبلغ|رجع\s*فلوس|റീഫണ്ട്|वापस\s*कर/i;
const STAFF_GOT=/\b(received\s*(your|the)?\s*(payment|amount|money|transfer)?|we\s*(have\s*)?received|got\s*your\s*(payment|transfer)|payment\s*received|amount\s*received)\b|استلمنا|تم\s*الاستلام|وصل\s*المبلغ/i;
const STAFF_REFUNDED=/\b(refunded|refund\s*(has\s*been\s*)?(sent|processed|done|transferred))\b|تم\s*استرجاع|تم\s*الاسترداد/i;
const BILL=/\b(invoice|bill|amount\s*due|balance\s*due|please\s*(pay|transfer|settle)|payable|due\s*(on|by|date))\b|فاتورة|المبلغ\s*المستحق/i;
const NOT_AMOUNT=/^\s*(pax|people|persons|adults?|kids?|children|nights?|days?|rooms?|%|kg|km|seats?|tickets?|hours?|hrs|mins?|am|pm|th|st|nd|rd)\b/i;

// Amount in a message: one with a currency wins; otherwise the largest sensible number.
export function tfChatAmount(text){
  const t=AR_DIGITS(text);
  const withCur=[...t.matchAll(new RegExp(`(?:(${CUR_RE})\\s*([\\d][\\d,]*(?:\\.\\d{1,2})?\\s*k?)|([\\d][\\d,]*(?:\\.\\d{1,2})?\\s*k?)\\s*(${CUR_RE}))`,'gi'))]
    .map(m=>({raw:m[2]||m[3], cur:CUR_NORM(m[1]||m[4])}));
  const val=raw=>{ const k=/k\s*$/i.test(raw); const n=Number(String(raw).replace(/k\s*$/i,'').replace(/,/g,'')); return Number.isFinite(n)?(k?n*1000:n):0; };
  const good=withCur.map(x=>({amount:val(x.raw), currency:x.cur})).filter(x=>x.amount>=1&&x.amount<10_000_000);
  if(good.length) return good.sort((a,b)=>b.amount-a.amount)[0];
  const plain=[]; const re=/(?<![\d\/.:-])(\d{1,3}(?:,\d{3})+|\d{1,7})(?:\.\d{1,2})?(\s*k\b)?(?![\d\/:-])/gi; let m;
  while((m=re.exec(t))){ const after=t.slice(m.index+m[0].length, m.index+m[0].length+12); if(NOT_AMOUNT.test(after)) continue;
    const n=val(m[0]); if(n>=50&&n<10_000_000) plain.push(n); }
  return plain.length?{amount:Math.max(...plain), currency:''}:null;
}
export function tfChatMethod(text){
  const t=String(text||'');
  if(/bank|transfer|iban|wire|حوال|تحويل|fawran|benefit/i.test(t)) return 'Bank transfer';
  if(/\bcard\b|visa\s*card|master\s*card|بطاقة/i.test(t)) return 'Card';
  if(/\bcash\b|كاش|نقد/i.test(t)) return 'Cash';
  if(/cheque|\bcheck\b|شيك/i.test(t)) return 'Cheque';
  if(/link|online|gpay|apple\s*pay|google\s*pay|upi/i.test(t)) return 'Online link';
  return '';
}
const REF_RE=/\b(?:ref(?:erence)?|txn|transaction|utr|trx)\s*(?:no\.?|number|id|#|:)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{4,30})/i;

/* What a single message says about money (null = nothing).
   who: 'customer' | 'staff' | 'supplier'. hasSlip: the message is a photo / PDF (a bank slip?). */
export function tfChatDetect(text,{who='customer', hasSlip=false, prevText=''}={}){
  const t=String(text||'').trim(); if(!t&&!hasSlip) return null;
  let kind='', conf=0.5;
  if(who==='supplier'){ if(BILL.test(t)) kind='supplier_bill'; else if(PAID.test(t)&&/receiv|got|استلم/i.test(t)) return null; }
  else if(who==='staff'){ if(STAFF_REFUNDED.test(t)) { kind='refund'; conf=0.75; } else if(STAFF_GOT.test(t)){ kind='receipt'; conf=0.75; } }
  else { if(REFUND.test(t)) { kind='refund'; conf=0.5; } else if(PAID.test(t)) kind='receipt'; else if(hasSlip&&PAID.test(prevText)) { kind='receipt'; conf=0.45; } }
  if(!kind) return null;
  const amt=tfChatAmount(t)||(hasSlip?tfChatAmount(prevText):null);
  if(amt?.currency) conf+=0.15;
  const ref=(AR_DIGITS(t).match(REF_RE)||[])[1]||'';
  if(ref) conf+=0.1;
  if(hasSlip) conf+=0.05;
  if(!amt) conf-=0.15;
  return {kind, amount:amt?m2(amt.amount):null, currency:amt?.currency||'', method:tfChatMethod(t+' '+prevText), ref, confidence:Math.max(0.05,Math.min(0.95,m2(conf)))};
}

const phoneKey=p=>{ const d=String(p||'').replace(/\D/g,''); return d.length>=6?d.slice(-8):''; };
// The trip a message most likely belongs to: same phone; a refund → a cancelled trip that still holds
// money (or any trip with money); a payment → the open trip with a balance travelling soonest.
export function tfChatMatchTrip(data,settings,phone,kind,today=todayIso()){
  const k=phoneKey(phone); if(!k) return null;
  const S=tfSummaries(data,settings);
  const mine=data.trips.filter(t=>phoneKey(t.phone)===k&&!t.closed_at).map(t=>({t,s:S.get(Number(t.trip_id))}));
  if(!mine.length) return null;
  const by=(a,b)=>(tfDate(a.t)||'9999').localeCompare(tfDate(b.t)||'9999');
  if(kind==='refund') return (mine.filter(x=>tfCancelled(x.t)&&x.s.received>0)[0]||mine.filter(x=>x.s.received>0).sort(by)[0]||mine.filter(x=>tfCancelled(x.t))[0]||null)?.t||null;
  const open=mine.filter(x=>!tfCancelled(x.t)&&x.s.balance>0.004);
  return (open.filter(x=>!tfDate(x.t)||tfDate(x.t)>=addDays(today,-30)).sort(by)[0]||open.sort(by)[0]||mine.filter(x=>!tfCancelled(x.t)).sort(by).pop()||null)?.t||null;
}

/* Read new messages since the last scan and queue what they say about money. */
export async function tfChatScan(env,cid,settings,{aiExtract=null, limit=800, today=todayIso()}={}){
  await tfEnsureSchema(env);
  if(settings&&settings.chat_scan&&settings.chat_scan.on===false) return {scanned:0, found:0, off:true};
  const cur=await env.DB.prepare(`SELECT n FROM tf_seq WHERE client_id=? AND kind='chatscan'`).bind(cid).first();
  let since=Number(cur?.n)||0, rows=[];
  // From the last message read (a day of overlap on time; the id keeps it exact), or the last 14 days.
  // Goes through conversations (indexed by account) and each chat's (lead_id, ts) index — never a scan
  // of every account's messages.
  let from=addDays(today,-14);
  if(since){ try{ const r=await env.DB.prepare(`SELECT ts FROM lead_messages WHERE id=?`).bind(since).first(); if(r?.ts) from=addDays(day(r.ts)||today,-1); }catch(e){} }
  const cols=withSender=>`m.id, m.lead_id, m.role, m.content, m.attachment, m.ts${withSender?', m.sender_type':''}, c.phone, c.name`;
  const viaConv=withSender=>env.DB.prepare(`SELECT ${cols(withSender)} FROM conversations c JOIN lead_messages m ON m.lead_id=c.lead_id
    WHERE c.client_id=? AND c.last_message_at>=? AND m.ts>=? AND m.id>? ORDER BY m.id LIMIT ?`).bind(cid,from,from,since,limit);
  const direct=withSender=>env.DB.prepare(`SELECT ${cols(withSender)} FROM lead_messages m LEFT JOIN conversations c ON c.lead_id=m.lead_id
    WHERE m.client_id=? AND m.id>? AND m.ts>=? ORDER BY m.id LIMIT ?`).bind(cid,since,from,limit);
  const tryAll=async(...qs)=>{ let last; for(const q of qs){ try{ return ((await q().all()).results)||[]; }catch(e){ last=e; } } throw last; };
  try{ rows=await tryAll(()=>viaConv(true),()=>viaConv(false),()=>direct(false)); }catch(e){ return {scanned:0, found:0, note:'No chats yet.'}; }
  // Accounts still on the older chat list (no conversations rows): read the messages directly.
  if(!rows.length){ const any=await env.DB.prepare(`SELECT 1 x FROM conversations WHERE client_id=? LIMIT 1`).bind(cid).first().catch(()=>null);
    if(!any){ try{ rows=await tryAll(()=>direct(true),()=>direct(false)); }catch(e){} } }
  if(!rows.length) return {scanned:0, found:0};
  const data=await tfLoad(env,cid);
  const supByPhone=new Map(data.suppliers.filter(s=>phoneKey(s.phone)).map(s=>[phoneKey(s.phone),s]));
  const lastText=new Map(); let found=0, aiLeft=20; const now=new Date().toISOString();
  for(const r of rows){
    const text=String(r.content||'').slice(0,1500), att=J(r.attachment,{}), hasSlip=!!(att&&['image','document'].includes(att.kind));
    const sup=supByPhone.get(phoneKey(r.phone));
    const who=r.role==='system'||att.kind==='template'?'bot':sup?'supplier':r.role==='user'?'customer':(r.sender_type==='bot'||(!r.sender_type&&r.role==='assistant')?'bot':'staff');
    const prev=lastText.get(r.lead_id)||''; if(r.role==='user'&&text) lastText.set(r.lead_id,text);
    if(who==='bot') continue;
    let d=tfChatDetect(text,{who, hasSlip, prevText:prev});
    // An AI read for messages that talk about money but whose amount the rules could not find.
    if(d&&d.amount==null&&aiExtract&&aiLeft-->0){ try{ const x=await aiExtract(text||prev); if(x&&Number(x.amount)>0){ d={...d, amount:m2(x.amount), currency:x.currency||d.currency, method:x.method||d.method, confidence:Math.min(0.9,d.confidence+0.2), source:'ai'}; } }catch(e){} }
    if(!d||d.confidence<(settings?.chat_scan?.min_confidence??0.5)-0.15) continue;
    const trip=who==='supplier'?null:tfChatMatchTrip(data,settings,r.phone,d.kind,today);
    // The same amount from the same chat in the last 3 days is the same payment (text, then the slip).
    if(d.amount!=null){ const dup=await env.DB.prepare(`SELECT id FROM tf_chat_tx WHERE client_id=? AND lead_id=? AND kind=? AND amount=? AND msg_date>=?`).bind(cid,r.lead_id,d.kind,d.amount,addDays(day(r.ts)||today,-3)).first(); if(dup) continue; }
    const ins=await env.DB.prepare(`INSERT OR IGNORE INTO tf_chat_tx (client_id, msg_id, lead_id, phone, name, who, text, kind, amount, currency, method, ref, msg_date, trip_id, supplier_id, confidence, source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(cid,r.id,r.lead_id,String(r.phone||''),String(r.name||''),who,(text||(hasSlip?'📎 '+(att.name||'attachment'):'')).slice(0,600),d.kind,d.amount,d.currency,d.method,d.ref,day(r.ts)||today,trip?Number(trip.trip_id):null,sup?Number(sup.id):null,d.confidence,d.source||'rules',now).run();
    if(ins.meta?.changes) found++;
  }
  const last=rows[rows.length-1].id;
  await env.DB.prepare(`INSERT INTO tf_seq (client_id, kind, n) VALUES (?,'chatscan',?) ON CONFLICT(client_id, kind) DO UPDATE SET n=excluded.n`).bind(cid,last).run();
  return {scanned:rows.length, found, more:rows.length>=limit};
}

export const TF_CHAT_AI_PROMPT=`You read one WhatsApp message to a travel agency. If it states a payment made, received or refunded, reply with ONLY JSON {"amount":number,"currency":"3-letter code or empty","method":"Cash|Card|Bank transfer|Cheque|Online link or empty"}. If no amount is stated, reply {"amount":0}.`;
