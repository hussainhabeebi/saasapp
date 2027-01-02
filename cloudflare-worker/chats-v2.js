import {onceForKey, schemaMarked} from './isolate-once.js';
import {tmChannelPerms,tmApplyChannelPerms,tmInboxesAt} from './team-admin.js';
import {waExplain,waStatusErrorText} from './wa-errors.js';
// ── Chats v2 ─────────────────────────────────────────────────────────────────────────────────────
// The inbox read model behind frontend/chats.html (design: docs/chats-v2-design.md). One D1 row per
// conversation (`conversations`) carries everything the chat list shows (preview, assignee, status,
// labels, unread, waiting-since), so the list, its counts and a thread open never touch NocoDB on
// the hot path. NocoDB stays the system of record for leads; this table is kept in step three ways:
//   1. every message write (worker.js d1InsertLeadMessage/d1InsertLeadMessages) calls
//      chatsV2AfterInsert, which updates the row and pushes a `conv` delta to open tabs;
//   2. every inbox action (/chats/v2/act) writes NocoDB's own fields (Owner, Tags, ConvResolved,
//      Pinned, Handover…) first, then the row, so the bot and the Leads tab see the same state;
//   3. chatsV2Reconcile pulls the chat-relevant lead fields from NocoDB (first run: a full backfill,
//      then at most every RECONCILE_MS, in the background) to catch writes made anywhere else.
// Fail-open throughout: if D1 or this module errors, worker.js's message writes still land and the
// page falls back to its v1 endpoints.
//
// This file imports nothing from worker.js; worker.js passes helpers in as `deps` (CHATS_V2_DEPS):
//   { json, requireSession, getClientById, ncFetch, leadsTable, broadcast(env,cid,obj),
//     handover(env,payload,leadId,takeover)→fields, ensureLeadsColumns(env,cols),
//     seedLead(env,cid,leadId)→lead|null, backfillMedia(env,c,cid,lead), importHistory(env,c,cid,lead,ctx) }

export const CHATS_V2_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS conversations (
    lead_id INTEGER PRIMARY KEY,
    client_id INTEGER NOT NULL,
    channel TEXT NOT NULL DEFAULT 'whatsapp',
    name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    conv_id TEXT NOT NULL DEFAULT '',
    inbox_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    snoozed_until TEXT,
    handover TEXT NOT NULL DEFAULT 'No',
    handover_by TEXT NOT NULL DEFAULT '',
    assignee_email TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 0,
    labels TEXT NOT NULL DEFAULT '',
    labels_key TEXT NOT NULL DEFAULT ',',
    pinned INTEGER NOT NULL DEFAULT 0,
    unread_count INTEGER NOT NULL DEFAULT 0,
    last_read_at TEXT,
    last_message_id INTEGER,
    last_message_at TEXT NOT NULL,
    last_message_preview TEXT NOT NULL DEFAULT '',
    last_message_dir TEXT NOT NULL DEFAULT 'in',
    last_sender TEXT NOT NULL DEFAULT '',
    last_customer_at TEXT,
    waiting_since TEXT,
    synced INTEGER NOT NULL DEFAULT 0,
    media_backfilled INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ix_conv_recent ON conversations(client_id, pinned, last_message_at DESC, lead_id DESC)`,
  `CREATE INDEX IF NOT EXISTS ix_conv_status ON conversations(client_id, status, last_message_at DESC)`,
  `CREATE INDEX IF NOT EXISTS ix_conv_assignee ON conversations(client_id, assignee_email, last_message_at DESC)`,
  `CREATE INDEX IF NOT EXISTS ix_conv_waiting ON conversations(client_id, waiting_since) WHERE waiting_since IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS ix_conv_updated ON conversations(client_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS canned_responses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL,
    shortcut TEXT NOT NULL,
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(client_id, shortcut)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_ai_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_scheduled (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL,
    lead_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    send_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled',
    error TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ix_sched_due ON chat_scheduled(status, send_at)`,
  `CREATE INDEX IF NOT EXISTS ix_sched_lead ON chat_scheduled(lead_id, status)`,
  `CREATE TABLE IF NOT EXISTS chat_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL,
    owner_email TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    filter TEXT NOT NULL,
    shared INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_macros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    ops TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_sync_state (
    client_id INTEGER PRIMARY KEY,
    backfilled_at TEXT,
    reconciled_at TEXT
  )`,
];
// Additive columns on the existing lead_messages table (migrations/0076_lead_messages.sql). Run one
// by one: SQLite has no ADD COLUMN IF NOT EXISTS, so "duplicate column" on a re-run is expected.
export const CHATS_V2_MESSAGE_COLUMNS=[
  `ALTER TABLE lead_messages ADD COLUMN sender_type TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE lead_messages ADD COLUMN sender_email TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE lead_messages ADD COLUMN sender_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE lead_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'`,
  `ALTER TABLE lead_messages ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'`,
  // Delivery receipts for messages we send: Chatwoot's message id, and sent → delivered → read
  // (or failed) from its message_updated webhook (chatsV2MessageStatus). '' = not known.
  `ALTER TABLE lead_messages ADD COLUMN cw_id INTEGER`,
  `ALTER TABLE lead_messages ADD COLUMN status TEXT NOT NULL DEFAULT ''`,
  // Why WhatsApp did not deliver a message (status 'failed'), as the receipt said it
  // (wa-errors.js waStatusErrorText). '' = not failed, or no reason given.
  `ALTER TABLE lead_messages ADD COLUMN error TEXT NOT NULL DEFAULT ''`,
];

// Additive columns on conversations, same one-by-one "duplicate column is fine" rule.
//   service_category — the lead's travel ServiceCategory (Visa, Air Ticket…): the inbox category
//   filter and the per-user lead-category restriction (User Management) read it.
//   created_via — where the lead came from (worker.js LEAD_CREATED_VIA: chatwoot, manual, lead_ad…),
//   for the inbox source chips.
export const CHATS_V2_CONV_COLUMNS=[
  `ALTER TABLE conversations ADD COLUMN service_category TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE conversations ADD COLUMN created_via TEXT NOT NULL DEFAULT ''`,
  // The latest message's delivery status, for the chat list's tick.
  `ALTER TABLE conversations ADD COLUMN last_message_status TEXT NOT NULL DEFAULT ''`,
  // Shared access: teammates who work the chat alongside its assignee (LEADS.SharedWith), stored
  // ",a@x.com,b@x.com," so one instr() matches a whole email. '' = not shared (every existing chat).
  `ALTER TABLE conversations ADD COLUMN shared_with TEXT NOT NULL DEFAULT ''`,
  // The lead's pipeline stage (LEADS.Stage: new, contacted, proposal_sent, won, lost…), for the
  // inbox's stage chip, row colour and stage strip. '' = no stage set.
  `ALTER TABLE conversations ADD COLUMN stage TEXT NOT NULL DEFAULT ''`,
  // Travel accounts: the lead's 📌 Status Board status (LEADS.TravelStatus, frontend/travel-status.js).
  `ALTER TABLE conversations ADD COLUMN travel_status TEXT NOT NULL DEFAULT ''`,
  // When every chat's stage was last copied from LEADS (chatsV2StageSync) — NULL = not yet.
  `ALTER TABLE chat_sync_state ADD COLUMN stage_at TEXT`,
  // The stage pass runs in small steps (chatsV2StageSync): which version of it, and where the next
  // step starts (NULL = finished).
  `ALTER TABLE chat_sync_state ADD COLUMN stage_ver TEXT`,
  `ALTER TABLE chat_sync_state ADD COLUMN stage_offset INTEGER`,
];
// Indexes on the additive columns above — only valid once those columns exist.
export const CHATS_V2_COLUMN_INDEXES=[
  `CREATE INDEX IF NOT EXISTS ix_lm_cw ON lead_messages(client_id, cw_id) WHERE cw_id IS NOT NULL`,
  // The inbox counters' change marker (chatsV2Counts): bumped by the database itself whenever a
  // chat's counted fields change, whichever of the many write paths made the change — so counts
  // reused between refreshes are never stale.
  `CREATE TABLE IF NOT EXISTS conv_counts_ver (client_id INTEGER PRIMARY KEY, v INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TRIGGER IF NOT EXISTS trg_conv_counts_ins AFTER INSERT ON conversations BEGIN
    INSERT INTO conv_counts_ver (client_id, v) VALUES (NEW.client_id, 1) ON CONFLICT(client_id) DO UPDATE SET v=v+1; END`,
  `CREATE TRIGGER IF NOT EXISTS trg_conv_counts_del AFTER DELETE ON conversations BEGIN
    INSERT INTO conv_counts_ver (client_id, v) VALUES (OLD.client_id, 1) ON CONFLICT(client_id) DO UPDATE SET v=v+1; END`,
  `CREATE TRIGGER IF NOT EXISTS trg_conv_counts_upd AFTER UPDATE OF client_id, channel, status, handover, assignee_email, shared_with, unread_count, service_category, created_via, stage, travel_status, inbox_id ON conversations BEGIN
    INSERT INTO conv_counts_ver (client_id, v) VALUES (NEW.client_id, 1) ON CONFLICT(client_id) DO UPDATE SET v=v+1;
    INSERT INTO conv_counts_ver (client_id, v) SELECT OLD.client_id, 1 WHERE OLD.client_id<>NEW.client_id ON CONFLICT(client_id) DO UPDATE SET v=v+1; END`,
];
// A lead's origin for the inbox: its CreatedVia, else (an older lead) 'chatwoot' when it has a
// Chatwoot conversation — which every chat lead has.
export function chatsV2CreatedVia(lead){
  const v=String(lead?.CreatedVia||'').trim().toLowerCase().slice(0,20);
  return v||(String(lead?.ConversationID||lead?.ConversationId||'').trim()?'chatwoot':'');
}

const schemaReady=new WeakMap();
// true once the schema is in place for this D1 binding (cached per isolate); false if it couldn't
// be created, in which case callers keep the v1 behaviour.
export async function chatsV2Ready(env){
  if(!env?.DB) return false;
  const p=onceForKey(schemaReady, env.DB, ()=>schemaMarked(env.DB, 'chats-v2', [...CHATS_V2_SCHEMA, ...CHATS_V2_MESSAGE_COLUMNS, ...CHATS_V2_CONV_COLUMNS, ...CHATS_V2_COLUMN_INDEXES], async()=>{
      for(const sql of CHATS_V2_SCHEMA) await env.DB.prepare(sql).run();
      for(const sql of [...CHATS_V2_MESSAGE_COLUMNS, ...CHATS_V2_CONV_COLUMNS]){
        try{ await env.DB.prepare(sql).run(); }
        catch(e){ if(!/duplicate column/i.test(String(e?.message||e))) throw e; }
      }
      for(const sql of CHATS_V2_COLUMN_INDEXES) await env.DB.prepare(sql).run();
      return true;
    }).catch(()=>{ schemaReady.delete(env.DB); return false; }));
  return p;
}

// ── Pure helpers ────────────────────────────────────────────────────────────────────────────────

// Markdown → WhatsApp formatting for anything a person or the bot sends. WhatsApp bolds with a
// single *, so "**x**" reaches the customer as literal asterisks. Code spans/fences are left alone.
export function toWhatsApp(text){
  if(typeof text!=='string'||!text) return text;
  const parts=text.split(/(```[\s\S]*?```)/);
  return parts.map((p,i)=>i%2?p:p
    .replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm,'*$1*')
    .replace(/\*\*(?=\S)([^*\n]+?)\*\*/g,'*$1*')
    .replace(/__(?=\S)([^_\n]+?)__/g,'_$1_')
    .replace(/~~(?=\S)([^~\n]+?)~~/g,'~$1~')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g,(m,label,url)=>label===url?url:`${label}: ${url}`)
    .replace(/^([ \t]*)\*[ \t]+/gm,'$1• ')
  ).join('');
}

export function chatsV2Kind(msg){
  if(msg?.kind&&['note','event'].includes(msg.kind)) return msg.kind;
  const a=msg?.attachment&&typeof msg.attachment==='object'?msg.attachment:null;
  if(a?.kind==='template') return 'template';
  if(a?.kind&&['image','video','voice','audio','document','location','contacts'].includes(a.kind)) return a.kind==='voice'?'audio':a.kind;
  if(a&&Object.keys(a).length) return 'document';
  if(msg?.media?.url) return msg.media.type==='video'?'video':'image';
  return 'text';
}

function fmtDur(s){ s=Math.max(0, Math.round(Number(s)||0)); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
// What the chat list shows under the name — never blank: media becomes a labelled kind.
export function chatsV2Preview(msg){
  const a=msg?.attachment&&typeof msg.attachment==='object'?msg.attachment:{};
  // A customer's photo/voice note is stored with the AI's reading as content; show their caption.
  const raw=a.ai_text?String(a.caption||''):String(msg?.content||'');
  const text=raw.replace(/\s+/g,' ').trim();
  const kind=chatsV2Kind(msg);
  const label=kind==='template'?`📋 ${a.name||'Template'}`
    :kind==='image'?'📷 Photo'
    :kind==='video'?'🎥 Video'
    :kind==='audio'?(a.kind==='voice'?`🎤 Voice note${a.duration?' '+fmtDur(a.duration):''}`:'🎧 Audio')
    :kind==='location'?'📍 Location'
    :kind==='contacts'?'👤 Contact'
    :kind==='document'?`📄 ${a.name||'Document'}`:'';
  if(kind==='template') return label.slice(0,120);
  if(label&&text) return `${label.split(' ')[0]} ${text}`.slice(0,120);
  return (text||label||'Message').slice(0,120);
}

export function chatsV2SenderOf(msg){
  if(msg?.sender_type) return msg.sender_type;
  if(msg?.role==='user') return 'customer';
  if(msg?.role==='system') return 'system';
  return '';
}

const lc=s=>String(s||'').trim().toLowerCase();
export function chatsV2LabelsKey(labels){
  const list=String(labels||'').split(',').map(lc).filter(Boolean);
  return ','+[...new Set(list)].join(',')+(list.length?',':'');
}
function labelsOf(s){ return [...new Set(String(s||'').split(',').map(x=>x.trim()).filter(Boolean))]; }
// LEADS.SharedWith → the stored key (",a@x.com,b@x.com,", or '' when nobody is added). Same format
// worker.js leadSharedValue writes to NocoDB.
export function chatsV2SharedKey(v){
  const list=[...new Set((Array.isArray(v)?v:String(v||'').split(',')).map(lc).filter(e=>e.includes('@')))];
  return list.length?','+list.join(',')+',':'';
}
export function chatsV2SharedList(v){ return String(v||'').split(',').map(lc).filter(Boolean); }
function sharedWithMe(acc, row){ return !!acc?.me&&String(row?.shared_with||'').includes(','+acc.me+','); }

// A lead with no Stage is a new lead — the CRM (dashboard.html, m.html) shows it as 'new' too.
export function chatsV2Stage(v){ return String(v??'').trim().slice(0,60)||'new'; }

// ── Travel: the inbox stage is the 📌 Status Board status ──────────────────────────────────────
// Travel accounts' pipeline IS the Status Board (dashboard.html pipelineUsesStatusBoard), kept in
// LEADS.TravelStatus with the account's own stage list (flow_json.travelStages). Same defaults and
// rules as frontend/travel-status.js (TS_BASE_STATUSES, tsStageList, tsStatusOf): a lead marked
// Won/Lost shows Booking closed / Booking not done unless its status already is a won/lost one; no
// status = New inquiry. Keep the two in step.
const TS_BASE=[
  ['new','New inquiry','🆕','gray'], ['first_call','First call done','📞','blue'], ['not_reachable','Not reachable','📵','amber'],
  ['quote_sent','Quote sent','📤','blue'], ['follow_up_pending','Follow up pending','⏰','amber'], ['follow_up_done','Follow up done','✅','blue'],
  ['negotiating','Negotiating','🤝','blue'], ['docs_pending','Documents pending','📄','amber'], ['payment_pending','Payment pending','💳','amber'],
  ['booking_closed','Booking closed','🎉','green'], ['ticket_issued','Ticket / voucher issued','🎫','green'], ['travelled','Travelled','🧳','green'],
  ['booking_not_done','Booking not done','❌','red'], ['cancelled','Cancelled','🚫','red'], ['lost','Lost','🥀','red'],
];
const TS_WON_BASE=new Set(['booking_closed','ticket_issued','travelled']), TS_LOST_BASE=new Set(['booking_not_done','cancelled','lost']);
const TS_LOCKED_KEYS=new Set(['new','first_call','not_reachable','follow_up_pending','booking_closed','booking_not_done','lost']);
const TS_GRPS=new Set(['gray','blue','amber','green','red']);
// 🏔️ KMC (custom_dashboard 'kmc'): "Booking closed" reads "Confirmed" (the key stays booking_closed —
// every rule goes by the key), its two automation stages are always there, and every stage has a
// colour of its own until an admin picks another (KMC → Settings; saved as travelStages[].color).
export const chatsV2IsKmc=c=>String(c?.custom_dashboard||'').trim().toLowerCase()==='kmc';
export const KMC_STAGE_COLORS={new:'#64748B', not_reachable:'#D97706', c_qualified:'#2563EB', follow_up_pending:'#CA8A04', quote_sent:'#7C3AED', payment_pending:'#EA580C',
  c_no_response:'#BE185D', booking_closed:'#16A34A', c_pax_details:'#0D9488', c_balance_pending:'#0E7490', c_repeat_referral:'#65A30D', lost:'#DC2626',
  first_call:'#0284C7', follow_up_done:'#4F46E5', negotiating:'#9333EA', docs_pending:'#B45309', ticket_issued:'#047857', travelled:'#166534', booking_not_done:'#9F1239', cancelled:'#7F1D1D'};
const KMC_EXTRA=[{key:'c_qualified',label:'Qualified',icon:'✅',grp:'blue',outcome:'open',hidden:false}, {key:'c_no_response',label:'No Response',icon:'🔕',grp:'amber',outcome:'open',hidden:false}];
const stageColor=v=>/^#[0-9a-f]{6}$/i.test(String(v||''))?String(v).toUpperCase():'';
export function chatsV2Board(c){
  // KMC runs on these stages whatever its account's industry says; without this its Inbox showed the
  // general lead stages ("New enquiry", "Needs agent") and never followed a KMC stage change.
  const kmc=chatsV2IsKmc(c);
  if(!kmc&&String(c?.industry||'')!=='travel') return null;
  const base=TS_BASE.map(([key,label,icon,grp])=>({key,label:kmc&&key==='booking_closed'?'Confirmed':label,icon,grp,outcome:TS_WON_BASE.has(key)?'won':TS_LOST_BASE.has(key)?'lost':'open',hidden:false}));
  const cfg=parse(c?.flow_json, {})?.travelStages;
  let list=base;
  if(Array.isArray(cfg)){
    const byBase=Object.fromEntries(base.map(b=>[b.key,b])), seen=new Set(); list=[];
    for(const x of cfg){
      const key=String(x?.key||''); if(!key||seen.has(key)) continue;
      const label=String(x.label||'').trim().slice(0,40), icon=String(x.icon||'').trim().slice(0,4);
      const color=stageColor(x.color), own=label&&!(kmc&&key==='booking_closed'&&/^booking closed$/i.test(label))?label:'';
      if(byBase[key]){ const b=byBase[key]; list.push({...b, ...(color?{color}:{}), label:own||b.label, icon:icon||b.icon, grp:TS_GRPS.has(x.grp)?x.grp:b.grp, hidden:!TS_LOCKED_KEYS.has(key)&&!!x.hidden}); }
      else if(/^c_[a-z0-9_]{1,40}$/.test(key)&&label) list.push({key, label, ...(color?{color}:{}), icon:icon||'📌', grp:TS_GRPS.has(x.grp)?x.grp:'blue', outcome:['won','lost'].includes(x.outcome)?x.outcome:'open', hidden:!!x.hidden});
      else continue;
      seen.add(key);
    }
    base.forEach((b,i)=>{ if(seen.has(b.key)) return; const prev=base.slice(0,i).reverse().find(p=>seen.has(p.key)); list.splice(prev?list.findIndex(o=>o.key===prev.key)+1:0, 0, b); seen.add(b.key); });
  }
  if(kmc){
    list=list.map(x=>({...x, color:x.color||KMC_STAGE_COLORS[x.key]||''}));
    for(const x of KMC_EXTRA){ if(list.some(o=>o.key===x.key)) continue;
      const at=list.findIndex(o=>o.outcome!=='open'); list.splice(at<0?list.length:at, 0, {...x, color:KMC_STAGE_COLORS[x.key]}); }
  }
  // A lead marked Lost with no lost status of its own: KMC's stage for that is Lost (kmc.js stageOf).
  return {list, lostKey:kmc?'lost':'booking_not_done', won:list.filter(x=>x.outcome==='won').map(x=>x.key), lost:list.filter(x=>x.outcome==='lost').map(x=>x.key), byKey:Object.fromEntries(list.map(x=>[x.key,x]))};
}
// The Status Board status of a conversation row (JS twin of boardSql).
export function chatsV2BoardStage(row, board){
  const ts=String(row?.travel_status||''), st=String(row?.stage||'');
  if((st==='won'||st==='converted')&&!board.won.includes(ts)) return 'booking_closed';
  if(st==='lost'&&!board.lost.includes(ts)) return board.lostKey||'booking_not_done';
  return board.byKey[ts]?ts:'new';
}
// The same as SQL, for filters and counts. Travel: the board status; anyone else: the Stage.
function boardSql(board){
  if(!board) return {sql:'stage', vals:[]};
  const ph=a=>a.length?a.map(()=>'?').join(','):"''";
  const known=Object.keys(board.byKey);
  return {sql:`(CASE WHEN stage IN ('won','converted') AND travel_status NOT IN (${ph(board.won)}) THEN 'booking_closed' WHEN stage='lost' AND travel_status NOT IN (${ph(board.lost)}) THEN '${board.lostKey==='lost'?'lost':'booking_not_done'}' WHEN travel_status IN (${ph(known)}) THEN travel_status ELSE 'new' END)`,
    vals:[...board.won, ...board.lost, ...known]};
}
// Rows sent to the inbox carry their board status, label and colour group (travel accounts only).
export function chatsV2WithBoard(rows, board){
  if(!board) return rows;
  for(const r of rows||[]){ const k=chatsV2BoardStage(r, board), b=board.byKey[k]; r.board_stage=k; r.board_stage_label=b?.label||k; r.board_stage_grp=b?.grp||'gray'; if(b?.color) r.board_stage_color=b.color; }
  return rows;
}

// NocoDB lead → the conversation columns it owns. Status: NocoDB only knows resolved or not, so a
// D1-only state (snoozed/pending) survives a reconcile unless NocoDB says resolved.
export function chatsV2FieldsFromLead(lead, existing){
  const resolved=lead.ConvResolved==='Yes';
  const prev=existing?.status||'open';
  const status=resolved?'resolved':(prev==='resolved'?'open':prev);
  const out={
    name:String(lead.Name||'').slice(0,140),
    phone:String(lead.Phone||'').slice(0,40),
    channel:String(lead.Channel||'whatsapp')==='instagram'?'instagram':'whatsapp',
    conv_id:String(lead.ConversationID||lead.ConversationId||lead.chatwoot_conv_id||''),
    inbox_id:String(lead.InboxId||''),
    handover:lead.Handover==='Yes'?'Yes':'No',
    handover_by:String(lead.HandoverBy||'').slice(0,140),
    assignee_email:lc(lead.Owner),
    labels:labelsOf(lead.Tags).join(', '),
    labels_key:chatsV2LabelsKey(lead.Tags),
    pinned:lead.Pinned==='Yes'?1:0,
    service_category:String(lead.ServiceCategory||'').trim().slice(0,80),
    created_via:chatsV2CreatedVia(lead),
    status,
  };
  // Only when the lead row carried the column — an older table without it leaves the chat as is.
  if('SharedWith' in lead) out.shared_with=chatsV2SharedKey(lead.SharedWith);
  if('Stage' in lead) out.stage=chatsV2Stage(lead.Stage);
  if('TravelStatus' in lead) out.travel_status=String(lead.TravelStatus??'').trim().slice(0,60);
  if(status!=='snoozed') out.snoozed_until=null;
  const lca=lead.LastCustomerMsgAt?String(lead.LastCustomerMsgAt):'';
  if(lca&&(!existing?.last_customer_at||lca>existing.last_customer_at)) out.last_customer_at=lca;
  return out;
}

// Leads → 🛟 Recover missed leads (worker.js handleLeadsRecoverMissed): a chat rebuilt from Chatwoot
// history. The list row shows the customer straight away (name, number, conversation, inbox), only
// where it has none yet, without waiting for NocoDB. A chat whose last message is the customer's is
// unanswered: open and unread (history copied in otherwise starts read), so the team sees it.
// The chat's own identity, written from what the bot / Chatwoot just told us — never waiting on
// NocoDB (fillUnsynced) for it. Without conv_id the Chats composer can't reply ("No linked WhatsApp
// conversation"), which is what NocoDB being slow left behind. name / phone / inbox fill blanks
// only; conv_id: blank, or `latestConv` (the conversation the customer is writing in right now).
export async function chatsV2FillIdentity(env, leadId, {name='', phone='', convId='', inboxId='', latestConv=false}={}){
  if(!env?.DB||!Number(leadId)) return false;
  const r=await env.DB.prepare(`UPDATE conversations SET
      name=CASE WHEN COALESCE(name,'')='' AND ?2<>'' THEN ?2 ELSE name END,
      phone=CASE WHEN COALESCE(phone,'')='' AND ?3<>'' THEN ?3 ELSE phone END,
      conv_id=CASE WHEN ?4<>'' AND (COALESCE(conv_id,'')='' OR ?7=1) THEN ?4 ELSE conv_id END,
      inbox_id=CASE WHEN COALESCE(inbox_id,'')='' AND ?5<>'' THEN ?5 ELSE inbox_id END,
      updated_at=?6
    WHERE lead_id=?1 AND (
      (COALESCE(name,'')='' AND ?2<>'') OR (COALESCE(phone,'')='' AND ?3<>'') OR
      (?4<>'' AND COALESCE(conv_id,'')<>?4 AND (COALESCE(conv_id,'')='' OR ?7=1)) OR (COALESCE(inbox_id,'')='' AND ?5<>''))`)
    .bind(Number(leadId), String(name||'').slice(0,140), String(phone||'').slice(0,40), String(convId||''), String(inboxId||''), new Date().toISOString(), latestConv?1:0).run();
  return !!r?.meta?.changes;
}
export async function chatsV2MarkRecovered(env, leadId, {name='', phone='', convId='', inboxId=''}={}){
  if(!env?.DB||!Number(leadId)) return null;
  await chatsV2FillIdentity(env, leadId, {name, phone, convId, inboxId});
  await env.DB.prepare(`UPDATE conversations SET
      last_read_at=NULL,
      status=CASE WHEN status IN ('resolved','snoozed') THEN 'open' ELSE status END,
      snoozed_until=NULL,
      unread_count=(SELECT COUNT(*) FROM lead_messages m WHERE m.lead_id=conversations.lead_id AND m.role='user'
        AND m.ts>COALESCE((SELECT MAX(o.ts) FROM lead_messages o WHERE o.lead_id=conversations.lead_id AND o.role='assistant'),'')),
      waiting_since=(SELECT MIN(m.ts) FROM lead_messages m WHERE m.lead_id=conversations.lead_id AND m.role='user'
        AND m.ts>COALESCE((SELECT MAX(o.ts) FROM lead_messages o WHERE o.lead_id=conversations.lead_id AND o.role='assistant'),''))
    WHERE lead_id=?1 AND last_message_dir='in'`).bind(Number(leadId)).run();
  return convRow(env, leadId);
}

// ── Message write hook ──────────────────────────────────────────────────────────────────────────

async function convRow(env, leadId){
  return env.DB.prepare('SELECT * FROM conversations WHERE lead_id=?').bind(Number(leadId)).first();
}

// After a message row actually landed (INSERT changed a row) — update the list row, then push the
// delta. `seed`: history being copied in (ConvHistory → D1), not a new message: no reopen, and a
// conversation first created by it starts read.
export async function chatsV2AfterInsert(env, leadId, clientId, msg, messageId, {seed=false, broadcast}={}){
  const kind=chatsV2Kind(msg);
  if(kind==='note'||kind==='event') return null;
  const ts=String(msg.ts||new Date().toISOString());
  const dir=msg.role==='user'?'in':'out';
  const sender=chatsV2SenderOf(msg);
  const now=new Date().toISOString();
  const agentRead=dir==='out'&&sender==='agent';
  const reopen=!seed&&dir==='in'?1:0;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO conversations (lead_id, client_id, last_message_id, last_message_at, last_message_preview, last_message_dir, last_sender, last_customer_at, last_read_at, updated_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
      ON CONFLICT(lead_id) DO UPDATE SET
        last_message_id=CASE WHEN excluded.last_message_at>=conversations.last_message_at THEN excluded.last_message_id ELSE conversations.last_message_id END,
        last_message_preview=CASE WHEN excluded.last_message_at>=conversations.last_message_at THEN excluded.last_message_preview ELSE conversations.last_message_preview END,
        last_message_dir=CASE WHEN excluded.last_message_at>=conversations.last_message_at THEN excluded.last_message_dir ELSE conversations.last_message_dir END,
        last_sender=CASE WHEN excluded.last_message_at>=conversations.last_message_at THEN excluded.last_sender ELSE conversations.last_sender END,
        last_message_at=MAX(conversations.last_message_at, excluded.last_message_at),
        last_customer_at=CASE WHEN excluded.last_customer_at IS NOT NULL AND (conversations.last_customer_at IS NULL OR excluded.last_customer_at>conversations.last_customer_at) THEN excluded.last_customer_at ELSE conversations.last_customer_at END,
        status=CASE WHEN ?11=1 AND conversations.status IN ('resolved','snoozed') THEN 'open' ELSE conversations.status END,
        snoozed_until=CASE WHEN ?11=1 THEN NULL ELSE conversations.snoozed_until END,
        updated_at=excluded.updated_at`)
      .bind(Number(leadId), Number(clientId), messageId||null, ts, chatsV2Preview(msg), dir, sender,
        dir==='in'?ts:null, (seed||dir==='out')?ts:null, now, reopen),
    // An agent replying has read the chat.
    env.DB.prepare(`UPDATE conversations SET last_read_at=?2 WHERE lead_id=?1 AND ?3=1 AND (last_read_at IS NULL OR last_read_at<?2)`)
      .bind(Number(leadId), ts, agentRead?1:0),
    // Unread and waiting-since are derived from the messages themselves (indexed on lead_id, ts),
    // so a replayed, reordered or duplicated webhook can't drift them.
    env.DB.prepare(`UPDATE conversations SET
        unread_count=(SELECT COUNT(*) FROM lead_messages m WHERE m.lead_id=conversations.lead_id AND m.role='user' AND m.ts>COALESCE(conversations.last_read_at,'')),
        waiting_since=(SELECT MIN(m.ts) FROM lead_messages m WHERE m.lead_id=conversations.lead_id AND m.role='user'
          AND m.ts>COALESCE((SELECT MAX(o.ts) FROM lead_messages o WHERE o.lead_id=conversations.lead_id AND o.role='assistant'),''))
      WHERE lead_id=?1`).bind(Number(leadId)),
    env.DB.prepare(`UPDATE conversations SET last_message_status=COALESCE((SELECT m.status FROM lead_messages m WHERE m.id=conversations.last_message_id),'') WHERE lead_id=?1`)
      .bind(Number(leadId)),
  ]);
  const row=await convRow(env, leadId);
  // Deltas carry ids only, never names or message text: every tab of the account shares this
  // socket, including teammates who may not see this chat. The page fetches the changed rows
  // through /chats/v2/list?updated_since=…, which applies the same access rules as the list.
  if(broadcast&&row) await broadcast(env, clientId, {type:'conv', lead_ids:[Number(leadId)], dir:seed?'':(dir==='in'?'in':'out')});
  return row;
}

// WhatsApp/Instagram delivery receipt (Chatwoot message_updated) for a message we sent. Finds the
// row by Chatwoot message id; a row saved before its id was known (the bot records its reply
// before sending it) is matched once by conversation + exact text among recent unlinked replies,
// and linked. Status only moves forward (sent → delivered → read); failed never overwrites a
// delivered/read. Returns the lead id when something changed.
const MSG_STATUS_RANK={'':0, sent:1, delivered:2, read:3};
export function chatsV2NextStatus(cur, next){
  cur=String(cur||''); next=String(next||'');
  if(next==='failed') return (MSG_STATUS_RANK[cur]||0)<2&&cur!=='failed'?'failed':null;
  if(!(next in MSG_STATUS_RANK)||!next) return null;
  if(cur==='failed') return next;
  return MSG_STATUS_RANK[next]>(MSG_STATUS_RANK[cur]||0)?next:null;
}
// `error` is the receipt's reason for a failure (waStatusErrorText); it is kept with the message so
// the Chats bubble can say why, and cleared if a later receipt shows it was delivered after all.
// `afterFail`: called once a message turns failed with a reason (worker.js wires the false
// "24-hour window closed" guard, wa-window-guard.js, which may resend it and repaint the bubble).
export async function chatsV2MessageStatus(env, clientId, {cwId, convId, content, status, error}, {broadcast, afterFail}={}){
  cwId=Number(cwId)||0;
  if(!cwId||!['sent','delivered','read','failed'].includes(status)||!await chatsV2Ready(env)) return null;
  let row=await env.DB.prepare(`SELECT id, lead_id, status, error FROM lead_messages WHERE client_id=? AND cw_id=? AND role='assistant' LIMIT 1`)
    .bind(Number(clientId), cwId).first();
  if(!row&&convId&&content){
    const conv=await env.DB.prepare('SELECT lead_id FROM conversations WHERE client_id=? AND conv_id=? LIMIT 1').bind(Number(clientId), String(convId)).first();
    if(conv) row=await env.DB.prepare(`SELECT id, lead_id, status, error FROM lead_messages WHERE lead_id=? AND role='assistant' AND cw_id IS NULL AND content=? AND ts>=? ORDER BY ts DESC, id DESC LIMIT 1`)
      .bind(Number(conv.lead_id), String(content), new Date(Date.now()-2*864e5).toISOString()).first();
  }
  if(!row) return null;
  const next=chatsV2NextStatus(row.status, status);
  const prevErr=String(row.error||''), failedNow=(next||row.status)==='failed';
  // The window guard's truer explanation (wa-window-guard.js) isn't undone by a repeated receipt.
  const err=failedNow?(status==='failed'&&error&&!prevErr.startsWith('Stale window:')?String(error).slice(0, 600):prevErr):'';
  await env.DB.prepare('UPDATE lead_messages SET cw_id=?, status=COALESCE(?, status), error=? WHERE id=?').bind(cwId, next, err, row.id).run();
  // A reason that arrives after the ⚠ (a second receipt, or the poll) still refreshes the bubble.
  if(!next&&err===prevErr) return null;
  const now=new Date().toISOString();
  if(next) await env.DB.prepare('UPDATE conversations SET last_message_status=?, updated_at=? WHERE lead_id=? AND last_message_id=?')
    .bind(next, now, Number(row.lead_id), row.id).run();
  if(broadcast) await broadcast(env, clientId, {type:'conv', lead_ids:[Number(row.lead_id)], dir:''});
  if(afterFail&&next==='failed'&&err) try{ await afterFail({cwId, convId, error:err, leadId:Number(row.lead_id)}); }catch(e){}
  return Number(row.lead_id);
}

// Fallback for receipts that never arrive by webhook (e.g. a Chatwoot webhook still missing its
// message_updated subscription): while a chat is open, read the latest messages' status from
// Chatwoot — only when a recent reply isn't read yet, and at most every 20s per chat.
const statusPolledAt=new Map();
const webhookChecked=new Set();
export async function chatsV2PollStatuses(env, deps, c, cid, row, nowMs=Date.now()){
  if(!deps.cwMessages||!row?.conv_id) return 0;
  const key=String(row.lead_id);
  if(nowMs-(statusPolledAt.get(key)||0)<20e3) return 0;
  statusPolledAt.set(key, nowMs);
  if(statusPolledAt.size>5000) statusPolledAt.delete(statusPolledAt.keys().next().value);
  const pending=await env.DB.prepare(`SELECT 1 AS x FROM lead_messages WHERE lead_id=? AND role='assistant' AND kind NOT IN ('note','event') AND ts>=? AND status NOT IN ('read','failed') LIMIT 1`)
    .bind(Number(row.lead_id), new Date(nowMs-7*864e5).toISOString()).first();
  if(!pending) return 0;
  const msgs=await deps.cwMessages(env, c, row.conv_id);
  let changed=0;
  // Newest first, so a text sent twice pairs its newest copy with the newest unlinked row.
  for(const m of [...(msgs||[])].reverse()){
    if(m?.private||!(m?.message_type===1||m?.message_type==='outgoing')||!m.status) continue;
    if(await chatsV2MessageStatus(env, cid, {cwId:m.id, convId:row.conv_id, content:m.content, status:String(m.status),
      error:waStatusErrorText(m.content_attributes?.external_error)}, {afterFail:deps.windowGuard?f=>deps.windowGuard(env, c, f):null})) changed++;
  }
  return changed;
}

// A NocoDB lead PATCH made by some other path (v1 /chat/* routes, the engine's lead upsert, the
// dashboard's NocoDB passthrough) mirrored onto the conversation row straight away, instead of
// waiting for the next reconcile. Only touches a row that already exists; only fields present.
export async function chatsV2ApplyLeadPatch(env, leadId, patch, {broadcast}={}){
  if(!leadId||!patch||typeof patch!=='object'||!await chatsV2Ready(env)) return null;
  const set=[], vals=[];
  const put=(col, v)=>{ set.push(`${col}=?`); vals.push(v); };
  if('Name' in patch) put('name', String(patch.Name||'').slice(0,140));
  if('Phone' in patch) put('phone', String(patch.Phone||'').slice(0,40));
  if('Channel' in patch) put('channel', String(patch.Channel||'whatsapp')==='instagram'?'instagram':'whatsapp');
  if('Owner' in patch) put('assignee_email', lc(patch.Owner));
  if('SharedWith' in patch) put('shared_with', chatsV2SharedKey(patch.SharedWith));
  if('Handover' in patch) put('handover', patch.Handover==='Yes'?'Yes':'No');
  if('HandoverBy' in patch) put('handover_by', String(patch.HandoverBy||'').slice(0,140));
  if('Pinned' in patch) put('pinned', patch.Pinned==='Yes'?1:0);
  if('Stage' in patch) put('stage', chatsV2Stage(patch.Stage));
  if('TravelStatus' in patch) put('travel_status', String(patch.TravelStatus??'').trim().slice(0,60));
  if('ServiceCategory' in patch) put('service_category', String(patch.ServiceCategory||'').trim().slice(0,80));
  if('CreatedVia' in patch&&patch.CreatedVia) put('created_via', String(patch.CreatedVia).trim().toLowerCase().slice(0,20));
  if('Tags' in patch){ put('labels', labelsOf(patch.Tags).join(', ')); put('labels_key', chatsV2LabelsKey(patch.Tags)); }
  if('ConversationID' in patch&&patch.ConversationID) put('conv_id', String(patch.ConversationID));
  if('InboxId' in patch&&patch.InboxId) put('inbox_id', String(patch.InboxId));
  // A full lead record (has ClientId) carries every field the row needs: mark it filled in.
  if('ClientId' in patch&&'Name' in patch) put('synced', 1);
  if('ConvResolved' in patch){
    set.push(`status=CASE WHEN ?='Yes' THEN 'resolved' WHEN status='resolved' THEN 'open' ELSE status END`); vals.push(patch.ConvResolved==='Yes'?'Yes':'No');
    set.push(`snoozed_until=CASE WHEN ?='Yes' THEN NULL ELSE snoozed_until END`); vals.push(patch.ConvResolved==='Yes'?'Yes':'No');
  }
  if('LastCustomerMsgAt' in patch&&patch.LastCustomerMsgAt){
    set.push(`last_customer_at=CASE WHEN last_customer_at IS NULL OR last_customer_at<? THEN ? ELSE last_customer_at END`);
    vals.push(String(patch.LastCustomerMsgAt), String(patch.LastCustomerMsgAt));
  }
  if(!set.length) return null;
  try{
    const r=await env.DB.prepare(`UPDATE conversations SET ${set.join(', ')}, updated_at=? WHERE lead_id=?`).bind(...vals, new Date().toISOString(), Number(leadId)).run();
    if(!r?.meta?.changes) return null;
    const row=await convRow(env, leadId);
    if(row&&broadcast) await broadcast(env, row.client_id, {type:'conv', lead_ids:[Number(leadId)]});
    return row;
  }catch(e){ return null; }
}

// ── Sync from NocoDB ────────────────────────────────────────────────────────────────────────────

const RECONCILE_MS=120*1000;
const LIST_FIELDS='Id,Name,Phone,Channel,Owner,Handover,HandoverBy,ConvResolved,Pinned,Tags,LastMsgAt,LastCustomerMsgAt,ConversationID,InboxId,ServiceCategory,CreatedVia,Stage';

async function ncList(env, deps, where, {fields=LIST_FIELDS, limit=200, offset=0, timeoutMs}={}){
  // Shared access column: asked for only once it exists, so a table without it keeps the narrow list.
  if(fields&&deps.sharedReady&&await deps.sharedReady(env).catch(()=>false)) fields+=',SharedWith';
  const base=`api/v2/tables/${deps.leadsTable}/records?where=${encodeURIComponent(where)}&limit=${limit}&offset=${offset}&sort=-LastMsgAt`;
  const o=timeoutMs?{timeoutMs}:undefined;
  let r=await deps.ncFetch(env, fields?`${base}&fields=${fields}`:base, o);
  // A self-healing column (Pinned, ConvResolved, HandoverBy) that doesn't exist yet on this table
  // can make NocoDB reject the field list — the unfiltered row is a superset, so retry without it.
  // Not after a timeout / 5xx: that is NocoDB being slow, and a second try only doubles the wait.
  if(!r.ok&&fields&&r.status<500) r=await deps.ncFetch(env, base, o);
  if(!r.ok) throw new Error('NocoDB '+r.status);
  const d=await r.json().catch(()=>({}));
  return {list:d.list||[], more:!(d.pageInfo?.isLastPage??((d.list||[]).length<limit))};
}

function lastHistoryEntry(lead){
  try{ const h=JSON.parse(lead.ConvHistory||'[]'); return Array.isArray(h)&&h.length?h[h.length-1]:null; }catch(e){ return null; }
}

function setClause(fields){
  const keys=Object.keys(fields);
  return {sql:keys.map(k=>`${k}=?`).join(', '), vals:keys.map(k=>fields[k])};
}

// First run per client: every lead with chat activity gets a conversation row (preview from the
// newest D1 message, else the last ConvHistory entry). Unread starts at 0 — the old per-browser
// read map can't be carried over server-side.
export async function chatsV2Backfill(env, deps, cid, {maxPages=20}={}){
  const now=new Date().toISOString();
  let count=0;
  for(let page=0;page<maxPages;page++){
    const {list, more}=await ncList(env, deps, `(ClientId,eq,${cid})~and(LastMsgAt,notblank)`, {fields:'', limit:100, offset:page*100});
    const stmts=[];
    const ids=list.map(l=>Number(l?.Id)).filter(Boolean);
    const latest=new Map();
    if(ids.length){
      const {results}=await env.DB.prepare(`SELECT m.lead_id, m.id, m.role, m.content, m.attachment, m.ts, m.sender_type, m.kind FROM lead_messages m
        WHERE m.lead_id IN (${ids.map(()=>'?').join(',')}) AND m.kind NOT IN ('note','event')
          AND m.ts=(SELECT MAX(x.ts) FROM lead_messages x WHERE x.lead_id=m.lead_id AND x.kind NOT IN ('note','event'))`).bind(...ids).all();
      for(const r of results||[]) if(!latest.has(Number(r.lead_id))||r.id>latest.get(Number(r.lead_id)).id) latest.set(Number(r.lead_id), r);
    }
    for(const lead of list){
      if(!lead?.Id) continue;
      const hasHist=lead.ConvHistory&&lead.ConvHistory!=='[]';
      const lastD1=latest.get(Number(lead.Id))||null;
      if(!hasHist&&!lastD1) continue;
      let last=lastD1?{...lastD1, attachment:safeJson(lastD1.attachment)}:lastHistoryEntry(lead)||{};
      const ts=String(lastD1?.ts||lead.LastMsgAt||now);
      const f=chatsV2FieldsFromLead(lead, null);
      stmts.push(env.DB.prepare(`INSERT INTO conversations (lead_id, client_id, channel, name, phone, conv_id, inbox_id, status, handover, handover_by, assignee_email, labels, labels_key, pinned,
          unread_count, last_read_at, last_message_id, last_message_at, last_message_preview, last_message_dir, last_sender, last_customer_at, synced, updated_at, service_category, created_via, shared_with, stage)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,1,?,?,?,?,?)
        ON CONFLICT(lead_id) DO UPDATE SET channel=excluded.channel, name=excluded.name, phone=excluded.phone, conv_id=excluded.conv_id, inbox_id=excluded.inbox_id,
          handover=excluded.handover, handover_by=excluded.handover_by, assignee_email=excluded.assignee_email, labels=excluded.labels, labels_key=excluded.labels_key,
          pinned=excluded.pinned, service_category=excluded.service_category, created_via=excluded.created_via, shared_with=excluded.shared_with, stage=excluded.stage, status=CASE WHEN excluded.status='resolved' THEN 'resolved' WHEN conversations.status='resolved' THEN 'open' ELSE conversations.status END,
          synced=1, updated_at=excluded.updated_at`)
        .bind(Number(lead.Id), Number(cid), f.channel, f.name, f.phone, f.conv_id, f.inbox_id, f.status, f.handover, f.handover_by, f.assignee_email, f.labels, f.labels_key, f.pinned,
          ts, lastD1?.id||null, ts, chatsV2Preview(last), last.role==='user'?'in':'out', chatsV2SenderOf(last), f.last_customer_at||null, now, f.service_category, f.created_via, f.shared_with??'', f.stage??''));
    }
    for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i, i+50));
    count+=stmts.length;
    if(!more) break;
  }
  await env.DB.prepare(`INSERT INTO chat_sync_state (client_id, backfilled_at, reconciled_at) VALUES (?,?,?)
    ON CONFLICT(client_id) DO UPDATE SET backfilled_at=excluded.backfilled_at, reconciled_at=excluded.reconciled_at`).bind(Number(cid), now, now).run();
  return count;
}

// Pulls the chat-relevant fields of the most recently active leads and fixes any row that drifted
// (an Owner changed in the Leads tab, a handover the engine set, Tags edited elsewhere…). Changed
// rows are pushed to open tabs as one `conv` delta (ids only).
export async function chatsV2Reconcile(env, deps, cid, {travel=false}={}){
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO chat_sync_state (client_id, reconciled_at) VALUES (?,?) ON CONFLICT(client_id) DO UPDATE SET reconciled_at=excluded.reconciled_at`).bind(Number(cid), now).run();
  const {list}=await ncList(env, deps, `(ClientId,eq,${cid})~and(LastMsgAt,notblank)`, {limit:500, fields:LIST_FIELDS+(travel?',TravelStatus':'')});
  if(!list.length) return 0;
  const ids=list.map(l=>Number(l.Id)).filter(Boolean);
  const existing=new Map();
  for(let i=0;i<ids.length;i+=90){
    const chunk=ids.slice(i, i+90);
    const {results}=await env.DB.prepare(`SELECT * FROM conversations WHERE lead_id IN (${chunk.map(()=>'?').join(',')})`).bind(...chunk).all();
    for(const r of results||[]) existing.set(Number(r.lead_id), r);
  }
  const stmts=[], changedIds=[];
  for(const lead of list){
    const row=existing.get(Number(lead.Id));
    if(!row) continue; // never had a D1 message — created by the next message write or backfill
    const f=chatsV2FieldsFromLead(lead, row);
    const diff={};
    for(const [k,v] of Object.entries(f)) if((row[k]??null)!==(v??null)) diff[k]=v;
    if(!row.synced) diff.synced=1;
    if(!Object.keys(diff).length) continue;
    diff.updated_at=now;
    const {sql, vals}=setClause(diff);
    stmts.push(env.DB.prepare(`UPDATE conversations SET ${sql} WHERE lead_id=?`).bind(...vals, Number(lead.Id)));
    changedIds.push(Number(lead.Id));
  }
  for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i, i+50));
  if(changedIds.length&&deps.broadcast) await deps.broadcast(env, cid, {type:'conv', lead_ids:changedIds});
  return changedIds.length;
}

// One pass over every chat lead's Stage (Id + Stage only, 200 a page): reconcile only looks at the
// 500 most recently active leads, so an account's older chats would otherwise never show a stage.
// Runs once per client (chat_sync_state.stage_at), in the background of a list call; claimed before
// it starts so two tabs don't both run it, released again if it fails so the next call retries.
// Small resumable steps: a Worker's background work is cut off ~30 s after the response, and one
// pass over a few thousand leads on a slow NocoDB took longer — it never finished. Each list call
// does at most STAGE_STEP_PAGES pages from where the last step stopped. Bump STAGE_SYNC_VER to run
// the whole pass again for every client.
const STAGE_STEP_PAGES=2, STAGE_PAGE=100;
const STAGE_SYNC_VER='3'; // 3: empty Stage → 'new', + TravelStatus, resumable
export async function chatsV2StageSync(env, deps, cid, {travel=false, steps=STAGE_STEP_PAGES}={}){
  const st=await env.DB.prepare('SELECT stage_ver, stage_offset FROM chat_sync_state WHERE client_id=?').bind(Number(cid)).first().catch(()=>null);
  if(st?.stage_ver===STAGE_SYNC_VER&&st.stage_offset==null) return 0; // finished
  let offset=st?.stage_ver===STAGE_SYNC_VER?Number(st.stage_offset)||0:0, changed=0, done=false;
  const now=new Date().toISOString();
  for(let i=0;i<steps;i++){
    const {list, more}=await ncList(env, deps, `(ClientId,eq,${cid})~and(LastMsgAt,notblank)`, {fields:'Id,Stage'+(travel?',TravelStatus':''), limit:STAGE_PAGE, offset, timeoutMs:12000});
    changed+=await applyStages(env, cid, list, now);
    offset+=STAGE_PAGE;
    if(!more){ done=true; break; }
  }
  await env.DB.prepare(`INSERT INTO chat_sync_state (client_id, stage_ver, stage_offset, stage_at) VALUES (?,?,?,?)
    ON CONFLICT(client_id) DO UPDATE SET stage_ver=excluded.stage_ver, stage_offset=excluded.stage_offset, stage_at=excluded.stage_at`)
    .bind(Number(cid), STAGE_SYNC_VER, done?null:offset, done?now:null).run();
  if(changed&&deps.broadcast) await deps.broadcast(env, cid, {type:'conv', lead_ids:[]}).catch(()=>{});
  return changed;
}
// LEADS rows (Id, Stage, TravelStatus?) → conversations.stage / travel_status. Returns rows changed.
async function applyStages(env, cid, list, now){
  let changed=0;
  const stmts=(list||[]).filter(l=>Number(l?.Id)).map(l=>{
    const st=chatsV2Stage(l.Stage), has='TravelStatus' in l, ts=String(l.TravelStatus??'').trim().slice(0,60);
    return has
      ?env.DB.prepare(`UPDATE conversations SET stage=?, travel_status=?, updated_at=? WHERE lead_id=? AND client_id=? AND (stage<>? OR travel_status<>?)`).bind(st, ts, now, Number(l.Id), Number(cid), st, ts)
      :env.DB.prepare(`UPDATE conversations SET stage=?, updated_at=? WHERE lead_id=? AND client_id=? AND stage<>?`).bind(st, now, Number(l.Id), Number(cid), st);
  });
  for(let i=0;i<stmts.length;i+=50) for(const r of await env.DB.batch(stmts.slice(i, i+50))) changed+=Number(r?.meta?.changes)||0;
  return changed;
}
// The rows about to be sent whose stage was never filled in ('' — the column's default) get it now,
// with one short NocoDB call for the whole page, so the chats on screen show their stage straight
// away instead of waiting for the background pass. Best-effort: a slow NocoDB just leaves them.
async function fillStages(env, deps, cid, rows, {travel=false}={}){
  const ids=(rows||[]).filter(r=>!r.stage).map(r=>Number(r.lead_id)).filter(Boolean).slice(0,100);
  if(!ids.length||deps.ncIsUnhealthy?.()) return rows;
  try{
    const {list}=await ncList(env, deps, `(ClientId,eq,${cid})~and(Id,in,${ids.join(',')})`, {fields:'Id,Stage'+(travel?',TravelStatus':''), limit:ids.length, timeoutMs:4000});
    await applyStages(env, cid, list, new Date().toISOString());
    for(const l of list||[]){
      const r=rows.find(x=>Number(x.lead_id)===Number(l.Id)); if(!r) continue;
      r.stage=chatsV2Stage(l.Stage); if('TravelStatus' in l) r.travel_status=String(l.TravelStatus??'').trim().slice(0,60);
    }
  }catch(e){}
  return rows;
}

async function rowsByIds(env, ids){
  const out=[];
  for(let i=0;i<ids.length;i+=90){
    const chunk=ids.slice(i, i+90);
    const {results}=await env.DB.prepare(`SELECT * FROM conversations WHERE lead_id IN (${chunk.map(()=>'?').join(',')})`).bind(...chunk).all();
    out.push(...(results||[]));
  }
  return out;
}

// Rows created by a message write before their lead details were known (a brand-new lead) get
// Name/Phone/Owner… filled in with one NocoDB call for the whole page.
const FILL_UNSYNCED_MS=5000;
async function fillUnsynced(env, deps, cid, rows){
  let missing=rows.filter(r=>!r.synced).map(r=>Number(r.lead_id));
  if(!missing.length) return rows;
  // Leads D1 holds (every lead created in D1, and Fast Leads copies) first: a new customer's chat
  // showed "Unknown" while NocoDB, which didn't have the lead yet, was asked for its name.
  const local=deps.d1Leads?await deps.d1Leads(env, cid, missing).catch(()=>[]):[];
  const fromNoco=async()=>{
    missing=missing.filter(id=>!local.some(l=>Number(l.Id)===id));
    // Best-effort polish of rows D1 already has: never hold the chat list on a slow NocoDB (it used
    // to wait up to 2×25 s, leaving the phone Home on "Loading…"). The next list call fills them in.
    if(!missing.length || deps.ncIsUnhealthy?.()) return [];
    return (await ncList(env, deps, `(ClientId,eq,${cid})~and(Id,in,${missing.join(',')})`, {limit:missing.length, timeoutMs:FILL_UNSYNCED_MS})).list||[];
  };
  try{
    const list=[...local, ...await fromNoco().catch(()=>[])];
    const now=new Date().toISOString();
    const stmts=[];
    for(const lead of list){
      const row=rows.find(r=>Number(r.lead_id)===Number(lead.Id));
      if(!row) continue;
      const f={...chatsV2FieldsFromLead(lead, row), synced:1, updated_at:now};
      Object.assign(row, f);
      const {sql, vals}=setClause(f);
      stmts.push(env.DB.prepare(`UPDATE conversations SET ${sql} WHERE lead_id=?`).bind(...vals, Number(lead.Id)));
    }
    if(stmts.length) await env.DB.batch(stmts);
  }catch(e){}
  return rows;
}

// ── Access ──────────────────────────────────────────────────────────────────────────────────────

const FULL_ACCESS_ROLES=['admin','general_manager'];
function parse(s, d){ try{ const v=JSON.parse(s||''); return v??d; }catch(e){ return d; } }
function safeJson(s){ return parse(s, {})||{}; }
// Same rule chats.html applied client-side in v1 (isStaff/staffLocked/visibleToMe), now enforced on
// the server: a teammate without a full-access role sees only chats assigned to them, plus
// unassigned ones when Lead Routing is off.
// hiddenInboxes: channels (Chatwoot inbox ids) assigned to someone other than this user — their
// chats are hidden from other staff, same as the Leads list (worker.js's /nocodb passthrough).
// The account owner and admin / general manager roles always see every channel.
// See chatsV2HiddenInboxes.
// categories: a travel teammate restricted to some lead categories (User Management → profile,
// team_permissions[email].leadCategories — the same rule worker.js applies to the Leads list) only
// sees chats in those categories; an empty list means none. null = no restriction.
// The account's own Service Categories (dashboard Settings → 🗂️ Service Categories), on top of the
// built-in list the inbox ships with.
function customCategories(c){
  const v=parse(c?.lead_categories_custom, []);
  return Array.isArray(v)?[...new Set(v.map(x=>String(x||'').trim().slice(0,60)).filter(Boolean))]:[];
}
export function chatsV2Access(c, email, hiddenInboxes=[]){
  const me=lc(email);
  const owner=lc(c?.authentik_email);
  // Case-insensitive, like worker.js's seesAllChannelLeads — team_permissions keys keep the case
  // the email was typed with.
  const perms=parse(c?.team_permissions, {})||{};
  const role=perms[Object.keys(perms).find(k=>lc(k)===me)]?.role;
  const staff=!!me&&me!==owner&&!FULL_ACCESS_ROLES.includes(role);
  const locked=staff&&!!parse(c?.lead_routing, {})?.enabled;
  // Staff get every channel assigned to someone else hidden; admins / GMs only 🔒 Strict ones (the
  // caller passes just those — chatsV2HiddenInboxes fullAccess); the owner never has any hidden.
  // User Management → channel access: Full un-hides a channel, No access hides it, Read only keeps
  // it visible but blocks replies and changes (tmChannelPerms; nothing set = no change).
  const chPerms=me&&me!==owner?tmChannelPerms(c, me):{};
  const hidden=me&&me!==owner?tmApplyChannelPerms([...new Set((hiddenInboxes||[]).map(v=>String(v)).filter(Boolean))], chPerms):[];
  const fullInboxes=tmInboxesAt(chPerms,'full'), readInboxes=tmInboxesAt(chPerms,'read');
  const mine=perms[Object.keys(perms).find(k=>lc(k)===me)];
  const categories=(me&&me!==owner&&c?.industry==='travel'&&Array.isArray(mine?.leadCategories))
    ?[...new Set(mine.leadCategories.map(x=>String(x||'').trim()).filter(Boolean))]:null;
  return {me, staff, locked, hidden, ...(fullInboxes.length?{fullInboxes}:{}), ...(readInboxes.length?{readInboxes}:{}), ...(categories?{categories}:{})};
}
// fullAccess (admin / general manager): only 🔒 Strict channels are hidden from them.
export async function chatsV2HiddenInboxes(env, cid, email, {fullAccess=false}={}){
  const me=lc(email);
  if(!me) return [];
  let results=null;
  try{ ({results}=await env.DB.prepare(`SELECT inbox_id, assigned_email, strict FROM channel_inbox_assignments WHERE client_id=? AND assigned_email<>''`).bind(Number(cid)).all()); }
  catch(e){
    // No strict column yet (migration not applied): nothing is strict.
    try{ ({results}=await env.DB.prepare(`SELECT inbox_id, assigned_email FROM channel_inbox_assignments WHERE client_id=? AND assigned_email<>''`).bind(Number(cid)).all()); }
    catch(e2){ return []; } // table not created yet = no channel assignments
  }
  return (results||[]).filter(r=>lc(r.assigned_email)!==me&&(!fullAccess||Number(r.strict)===1)).map(r=>String(r.inbox_id));
}
// "Assigned to me or shared with me" — a shared teammate gets exactly the assignee's access.
const MINE_SQL='(assignee_email=? OR instr(shared_with, ?)>0)';
function mineVals(acc){ return [acc.me, acc.me?','+acc.me+',':'\u0000']; }
function scopeSql(acc){
  let sql='', vals=[];
  // Category and channel limits never hide a chat assigned to (or shared with) this user.
  if(acc.categories){
    if(!acc.categories.length){ sql+=` AND ${MINE_SQL}`; vals.push(...mineVals(acc)); }
    else { sql+=` AND (service_category IN (${acc.categories.map(()=>'?').join(',')}) OR ${MINE_SQL})`; vals.push(...acc.categories, ...mineVals(acc)); }
  }
  if(acc.hidden?.length){ sql+=` AND (inbox_id NOT IN (${acc.hidden.map(()=>'?').join(',')}) OR ${MINE_SQL})`; vals.push(...acc.hidden, ...mineVals(acc)); }
  if(!acc.staff) return {sql, vals};
  // Full access to a channel: every chat on it, whoever it is assigned to.
  const full=acc.fullInboxes||[];
  const fullSql=full.length?` OR inbox_id IN (${full.map(()=>'?').join(',')})`:'';
  if(acc.locked){ sql+=` AND (${MINE_SQL}${fullSql})`; vals.push(...mineVals(acc), ...full); }
  else { sql+=` AND (assignee_email='' OR ${MINE_SQL}${fullSql})`; vals.push(...mineVals(acc), ...full); }
  return {sql, vals};
}
function canSee(acc, row){
  if(acc.me&&lc(row.assignee_email)===acc.me) return true;
  if(sharedWithMe(acc, row)) return true;
  if(acc.categories&&!acc.categories.includes(String(row.service_category||''))) return false;
  if(acc.hidden?.includes(String(row.inbox_id||''))) return false;
  if(!acc.staff) return true;
  if(acc.fullInboxes?.includes(String(row.inbox_id||''))) return true;
  return row.assignee_email===acc.me||(!acc.locked&&!row.assignee_email);
}

export function chatsV2Agents(c){
  const names=parse(c?.team_names, {})||{};
  const emails=[lc(c?.authentik_email), ...String(c?.team_emails||'').split(',').map(lc)].filter(Boolean);
  return [...new Set(emails)].map(email=>({email, name:String(names[email]||email.split('@')[0]).slice(0,80)}));
}

// ── Views ───────────────────────────────────────────────────────────────────────────────────────

const VIEWS={
  all:{sql:` AND status<>'snoozed'`, vals:()=>[]},
  unread:{sql:` AND unread_count>0 AND status<>'snoozed'`, vals:()=>[]},
  needs:{sql:` AND handover='Yes' AND status NOT IN ('resolved','snoozed')`, vals:()=>[]},
  mine:{sql:` AND ${MINE_SQL} AND status<>'snoozed'`, vals:acc=>mineVals(acc)},
  unassigned:{sql:` AND assignee_email='' AND status NOT IN ('resolved','snoozed')`, vals:()=>[]},
  pending:{sql:` AND status='pending'`, vals:()=>[]},
  snoozed:{sql:` AND status='snoozed'`, vals:()=>[]},
  resolved:{sql:` AND status='resolved'`, vals:()=>[]},
};
export const CHATS_V2_VIEWS=Object.keys(VIEWS);

function filterSql(q, acc){
  let sql='', vals=[];
  const v=VIEWS[q.view]||VIEWS.all;
  sql+=v.sql; vals.push(...v.vals(acc));
  if(q.channel==='whatsapp'||q.channel==='instagram'){ sql+=' AND channel=?'; vals.push(q.channel); }
  // Travel inbox category chips: one ServiceCategory, or "__none" for chats with none set.
  if(q.category){ sql+=' AND service_category=?'; vals.push(q.category==='__none'?'':String(q.category).slice(0,80)); }
  // Stage strip: one lead stage, or "__none" for chats not given a stage yet.
  if(q.stage){ const b=boardSql(acc?.board); sql+=` AND ${b.sql}=?`; vals.push(...b.vals, q.stage==='__none'?'':String(q.stage).trim().slice(0,60)); }
  if(q.source){ sql+=' AND created_via=?'; vals.push(String(q.source).toLowerCase().slice(0,20)); }
  // Inbox tabs: one connected channel (WhatsApp number) by its Chatwoot inbox id.
  if(q.inbox){ sql+=' AND inbox_id=?'; vals.push(String(q.inbox).slice(0,40)); }
  // Assigned-user tabs: one teammate's chats, or "__none" for unassigned.
  if(q.assignee){ sql+=' AND assignee_email=?'; vals.push(q.assignee==='__none'?'':lc(q.assignee).slice(0,200)); }
  if(q.handler==='human'){ sql+=` AND handover='Yes'`; }
  else if(q.handler==='bot'){ sql+=` AND handover<>'Yes'`; }
  const labels=String(q.labels||'').split(',').map(lc).filter(Boolean).slice(0,10);
  if(labels.length){ sql+=` AND (${labels.map(()=>`labels_key LIKE ?`).join(' OR ')})`; vals.push(...labels.map(l=>`%,${l.replace(/[%_]/g,'')},%`)); }
  if(q.filter){
    let parsed=q.filter;
    if(typeof parsed==='string'){ try{ parsed=JSON.parse(parsed); }catch(e){ throw Object.assign(new Error('Bad filter'), {status:400}); } }
    const f=chatsV2CompileFilter(parsed, acc); sql+=f.sql; vals.push(...f.vals);
  }
  const s=scopeSql(acc); sql+=s.sql; vals.push(...s.vals);
  return {sql, vals};
}

// Advanced filter / saved views: a small JSON condition list ANDed together, compiled to SQL from
// a whitelist — field names and operators never reach the query as text, only bound values do.
//   {all:[{f:'label',op:'has',v:'Hot'}, {f:'assignee',op:'eq',v:'shafna@x.com'}, {f:'last_message_age',op:'gt',v:2}]}
export const CHATS_V2_FILTER_FIELDS={
  label:['has','not_has'], assignee:['eq','neq'], status:['eq','neq'], handler:['eq'], channel:['eq'],
  priority:['gte','eq'], unread:['eq'], last_message_age:['gt','lt'], waiting_age:['gt'],
};
export function chatsV2CompileFilter(filter, acc, nowMs=Date.now()){
  const conds=Array.isArray(filter?.all)?filter.all.slice(0,10):[];
  let sql='', vals=[];
  for(const c of conds){
    const f=String(c?.f||''), op=String(c?.op||'');
    if(!CHATS_V2_FILTER_FIELDS[f]?.includes(op)) throw Object.assign(new Error(`Unsupported filter: ${f} ${op}`), {status:400});
    const v=c.v;
    if(f==='label'){ sql+=op==='has'?' AND labels_key LIKE ?':' AND labels_key NOT LIKE ?'; vals.push(`%,${lc(v).replace(/[%_]/g,'')},%`); }
    else if(f==='assignee'){ const e=v==='me'?acc.me:lc(v); sql+=op==='eq'?' AND assignee_email=?':' AND assignee_email<>?'; vals.push(e); }
    else if(f==='status'){ sql+=op==='eq'?' AND status=?':' AND status<>?'; vals.push(String(v||'')); }
    else if(f==='handler'){ sql+=v==='human'?` AND handover='Yes'`:` AND handover<>'Yes'`; }
    else if(f==='channel'){ sql+=' AND channel=?'; vals.push(v==='instagram'?'instagram':'whatsapp'); }
    else if(f==='priority'){ sql+=op==='gte'?' AND priority>=?':' AND priority=?'; vals.push(Math.max(0, Math.min(4, Number(v)||0))); }
    else if(f==='unread'){ sql+=v===true||v==='true'?' AND unread_count>0':' AND unread_count=0'; }
    else if(f==='last_message_age'){ const t=new Date(nowMs-Math.max(0, Number(v)||0)*3600e3).toISOString(); sql+=op==='gt'?' AND last_message_at<?':' AND last_message_at>?'; vals.push(t); }
    else if(f==='waiting_age'){ const t=new Date(nowMs-Math.max(0, Number(v)||0)*60e3).toISOString(); sql+=` AND waiting_since IS NOT NULL AND waiting_since<=? AND status NOT IN ('resolved','snoozed')`; vals.push(t); }
  }
  return {sql, vals};
}

function encCursor(a, b){ return btoa(JSON.stringify([a, b])); }
function decCursor(s){ try{ const v=JSON.parse(atob(String(s||''))); return Array.isArray(v)?v:null; }catch(e){ return null; } }

// Chats whose number ends in one of these (last 10 digits, as orders and chats are matched). At most
// 300 numbers a call; sent as one JSON value because D1 allows only 100 bound values.
export async function chatsV2ByPhones(env, cid, acc, phones){
  const keys=[...new Set((Array.isArray(phones)?phones:[]).map(p=>String(p??'').replace(/\D/g,'').slice(-10)).filter(k=>k.length>=7))].slice(0,300);
  if(!keys.length) return [];
  const s=scopeSql(acc);
  const {results}=await env.DB.prepare(`SELECT * FROM conversations WHERE client_id=? AND substr(replace(replace(replace(phone,' ',''),'-',''),'+',''),-10) IN (SELECT value FROM json_each(?))${s.sql} ORDER BY last_message_at DESC LIMIT 900`)
    .bind(Number(cid), JSON.stringify(keys), ...s.vals).all();
  return results||[];
}

export async function chatsV2List(env, cid, acc, q){
  const limit=Math.min(Math.max(Number(q.limit)||30, 1), 100);
  const {sql:fs, vals:fv}=filterSql(q, acc);
  const sort=['oldest','waiting'].includes(q.sort)?q.sort:'newest';
  const cur=decCursor(q.cursor);
  let rows=[];
  if(sort==='newest'){
    // Pinned chats ride on top of the first page only; paging runs over the unpinned ones.
    // Both are read at the same time, so a filter change waits for one round trip, not two.
    const pinnedQ=cur?null:env.DB.prepare(`SELECT * FROM conversations WHERE client_id=? AND pinned=1${fs} ORDER BY last_message_at DESC LIMIT 50`).bind(Number(cid), ...fv).all();
    const pageQ=env.DB.prepare(`SELECT * FROM conversations WHERE client_id=? AND pinned=0${fs}${cur?' AND (last_message_at<? OR (last_message_at=? AND lead_id<?))':''} ORDER BY last_message_at DESC, lead_id DESC LIMIT ?`)
      .bind(Number(cid), ...fv, ...(cur?[cur[0], cur[0], Number(cur[1])]:[]), limit+1).all();
    const [pinned, page]=await Promise.all([pinnedQ, pageQ]);
    rows.push(...(pinned?.results||[]), ...(page?.results||[]));
  }else if(sort==='oldest'){
    const {results}=await env.DB.prepare(`SELECT * FROM conversations WHERE client_id=?${fs}${cur?' AND (last_message_at>? OR (last_message_at=? AND lead_id>?))':''} ORDER BY last_message_at ASC, lead_id ASC LIMIT ?`)
      .bind(Number(cid), ...fv, ...(cur?[cur[0], cur[0], Number(cur[1])]:[]), limit+1).all();
    rows.push(...(results||[]));
  }else{
    const {results}=await env.DB.prepare(`SELECT * FROM conversations WHERE client_id=? AND waiting_since IS NOT NULL AND status NOT IN ('resolved','snoozed')${fs}${cur?' AND (waiting_since>? OR (waiting_since=? AND lead_id>?))':''} ORDER BY waiting_since ASC, lead_id ASC LIMIT ?`)
      .bind(Number(cid), ...fv, ...(cur?[cur[0], cur[0], Number(cur[1])]:[]), limit+1).all();
    rows.push(...(results||[]));
  }
  const pinnedCount=sort==='newest'&&!cur?rows.filter(r=>r.pinned).length:0;
  const paged=rows.slice(pinnedCount);
  const more=paged.length>limit;
  const page=[...rows.slice(0, pinnedCount), ...paged.slice(0, limit)];
  const last=paged[Math.min(limit, paged.length)-1];
  const key=sort==='waiting'?'waiting_since':'last_message_at';
  return {rows:page, cursor:more&&last?encCursor(last[key], last.lead_id):null};
}

// ── Inbox counters (Chats sidebar numbers) ──
// Fast (default): one pass over the open chats for every breakdown (category, source, stage, inbox,
// assignee) instead of one query each, and the result reused for this account + view until a chat's
// counted fields change (conv_counts_ver, bumped by triggers) — at most COUNTS_MAX_AGE_MS. Off
// (Admin → Tools → D1 load): the earlier one-query-per-breakdown, nothing reused.
const COUNTS_MAX_AGE_MS=60000, COUNTS_CACHE_MAX=500;
let _countsFast=true;
let _countsCache=new WeakMap();   // per D1 binding → Map(view key → {ver, at, data})
export function chatsV2CountsTune({fast}={}){ if(typeof fast==='boolean' && fast!==_countsFast){ _countsFast=fast; _countsCache=new WeakMap(); } return {fast:_countsFast}; }
export function _resetChatsCounts(){ _countsFast=true; _countsCache=new WeakMap(); }
export async function chatsV2Counts(env, cid, acc){
  if(!_countsFast) return countsEach(env, cid, acc);
  const s=scopeSql(acc), bs=boardSql(acc?.board);
  const key=JSON.stringify([Number(cid), s.sql, s.vals, mineVals(acc), bs.sql, bs.vals]);
  let ver=null;
  try{ ver=Number((await env.DB.prepare(`SELECT v FROM conv_counts_ver WHERE client_id=?`).bind(Number(cid)).first())?.v||0); }catch(e){}
  let mem=_countsCache.get(env.DB); if(!mem){ mem=new Map(); _countsCache.set(env.DB, mem); }
  const hit=mem.get(key);
  if(ver!==null && hit && hit.ver===ver && Date.now()-hit.at<COUNTS_MAX_AGE_MS) return hit.data;
  const data=await countsOnePass(env, cid, acc, s, bs);
  if(ver!==null){
    if(mem.size>=COUNTS_CACHE_MAX) mem.delete(mem.keys().next().value);
    mem.set(key, {ver, at:Date.now(), data});
  }
  return data;
}
async function countsSummary(env, cid, acc, s){
  return env.DB.prepare(`SELECT
      SUM(CASE WHEN status<>'snoozed' THEN 1 ELSE 0 END) AS all_n,
      SUM(CASE WHEN unread_count>0 AND status<>'snoozed' THEN 1 ELSE 0 END) AS unread,
      SUM(CASE WHEN handover='Yes' AND status NOT IN ('resolved','snoozed') THEN 1 ELSE 0 END) AS needs,
      SUM(CASE WHEN ${MINE_SQL} AND status<>'snoozed' THEN 1 ELSE 0 END) AS mine,
      SUM(CASE WHEN assignee_email='' AND status NOT IN ('resolved','snoozed') THEN 1 ELSE 0 END) AS unassigned,
      SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status='snoozed' THEN 1 ELSE 0 END) AS snoozed,
      SUM(CASE WHEN status='resolved' THEN 1 ELSE 0 END) AS resolved,
      SUM(CASE WHEN channel='whatsapp' AND unread_count>0 AND status<>'snoozed' THEN 1 ELSE 0 END) AS unread_whatsapp,
      SUM(CASE WHEN channel='instagram' AND unread_count>0 AND status<>'snoozed' THEN 1 ELSE 0 END) AS unread_instagram
    FROM conversations WHERE client_id=?${s.sql}`).bind(...mineVals(acc), Number(cid), ...s.vals).first();
}
function countsShape(row, groups){
  const n=k=>Number(row?.[k])||0;
  const add=(m, k, r)=>{ m[k]=m[k]||{whatsapp:0, instagram:0}; m[k][r.channel==='instagram'?'instagram':'whatsapp']+=Number(r.n)||0; };
  const by_category={}, by_source={}, by_stage={}, by_inbox={}, by_assignee={};
  for(const r of groups.cat) add(by_category, String(r.cat||''), r);
  for(const r of groups.src) add(by_source, String(r.src||''), r);
  for(const r of groups.st) add(by_stage, String(r.st||''), r);
  for(const r of groups.ib) add(by_inbox, String(r.ib||''), r);
  for(const r of groups.a) add(by_assignee, lc(r.a), r);
  // Businesses that never set a category / stage get no chips.
  if(Object.keys(by_category).every(k=>k==='')) for(const k of Object.keys(by_category)) delete by_category[k];
  if(Object.keys(by_stage).every(k=>k==='')) for(const k of Object.keys(by_stage)) delete by_stage[k];
  return {all:n('all_n'), unread:n('unread'), needs:n('needs'), mine:n('mine'), unassigned:n('unassigned'),
    pending:n('pending'), snoozed:n('snoozed'), resolved:n('resolved'),
    unread_by_channel:{whatsapp:n('unread_whatsapp'), instagram:n('unread_instagram')}, by_category, by_source, by_stage, by_inbox, by_assignee};
}
async function countsOnePass(env, cid, acc, s, bs){
  const row=await countsSummary(env, cid, acc, s);
  const {results}=await env.DB.prepare(`SELECT service_category AS cat, created_via AS src, ${bs.sql} AS st, inbox_id AS ib, assignee_email AS a, channel, COUNT(*) AS n
    FROM conversations WHERE client_id=? AND status NOT IN ('resolved','snoozed')${s.sql} GROUP BY cat, src, st, ib, a, channel`).bind(...bs.vals, Number(cid), ...s.vals).all();
  const g=results||[];
  return countsShape(row, {cat:g, src:g, st:g, ib:g, a:g});
}
// The earlier way (one query per breakdown) — used when the fast counters are switched off.
export async function countsEach(env, cid, acc){
  const s=scopeSql(acc);
  const row=await env.DB.prepare(`SELECT
      SUM(CASE WHEN status<>'snoozed' THEN 1 ELSE 0 END) AS all_n,
      SUM(CASE WHEN unread_count>0 AND status<>'snoozed' THEN 1 ELSE 0 END) AS unread,
      SUM(CASE WHEN handover='Yes' AND status NOT IN ('resolved','snoozed') THEN 1 ELSE 0 END) AS needs,
      SUM(CASE WHEN ${MINE_SQL} AND status<>'snoozed' THEN 1 ELSE 0 END) AS mine,
      SUM(CASE WHEN assignee_email='' AND status NOT IN ('resolved','snoozed') THEN 1 ELSE 0 END) AS unassigned,
      SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status='snoozed' THEN 1 ELSE 0 END) AS snoozed,
      SUM(CASE WHEN status='resolved' THEN 1 ELSE 0 END) AS resolved,
      SUM(CASE WHEN channel='whatsapp' AND unread_count>0 AND status<>'snoozed' THEN 1 ELSE 0 END) AS unread_whatsapp,
      SUM(CASE WHEN channel='instagram' AND unread_count>0 AND status<>'snoozed' THEN 1 ELSE 0 END) AS unread_instagram
    FROM conversations WHERE client_id=?${s.sql}`).bind(...mineVals(acc), Number(cid), ...s.vals).first();
  const n=k=>Number(row?.[k])||0;
  // Open chats per travel category, for the inbox category chips ('' = no category set). Empty for
  // businesses that never set one, so their inbox shows no chips.
  const {results:cats}=await env.DB.prepare(`SELECT service_category AS cat, channel, COUNT(*) AS n FROM conversations
    WHERE client_id=? AND status NOT IN ('resolved','snoozed')${s.sql} GROUP BY service_category, channel`).bind(Number(cid), ...s.vals).all();
  const by_category={};
  for(const r of cats||[]){
    const k=String(r.cat||'');
    by_category[k]=by_category[k]||{whatsapp:0, instagram:0};
    by_category[k][r.channel==='instagram'?'instagram':'whatsapp']+=Number(r.n)||0;
  }
  if(Object.keys(by_category).every(k=>k==='')) for(const k of Object.keys(by_category)) delete by_category[k];
  // Open chats per lead origin (created_via), for the inbox source chips.
  const {results:srcs}=await env.DB.prepare(`SELECT created_via AS src, channel, COUNT(*) AS n FROM conversations
    WHERE client_id=? AND status NOT IN ('resolved','snoozed')${s.sql} GROUP BY created_via, channel`).bind(Number(cid), ...s.vals).all();
  const by_source={};
  for(const r of srcs||[]){
    const k=String(r.src||'');
    by_source[k]=by_source[k]||{whatsapp:0, instagram:0};
    by_source[k][r.channel==='instagram'?'instagram':'whatsapp']+=Number(r.n)||0;
  }
  // Open chats per lead stage, for the inbox stage strip ('' = no stage set).
  const bs=boardSql(acc?.board);
  const {results:stg}=await env.DB.prepare(`SELECT ${bs.sql} AS st, channel, COUNT(*) AS n FROM conversations
    WHERE client_id=? AND status NOT IN ('resolved','snoozed')${s.sql} GROUP BY st, channel`).bind(...bs.vals, Number(cid), ...s.vals).all();
  const by_stage={};
  for(const r of stg||[]){
    const k=String(r.st||'');
    by_stage[k]=by_stage[k]||{whatsapp:0, instagram:0};
    by_stage[k][r.channel==='instagram'?'instagram':'whatsapp']+=Number(r.n)||0;
  }
  if(Object.keys(by_stage).every(k=>k==='')) for(const k of Object.keys(by_stage)) delete by_stage[k];
  // Open chats per connected inbox (WhatsApp number) and per assignee, for the inbox and
  // assigned-user tabs. assignee '' = unassigned.
  const {results:ibs}=await env.DB.prepare(`SELECT inbox_id AS ib, channel, COUNT(*) AS n FROM conversations
    WHERE client_id=? AND status NOT IN ('resolved','snoozed')${s.sql} GROUP BY inbox_id, channel`).bind(Number(cid), ...s.vals).all();
  const by_inbox={};
  for(const r of ibs||[]){
    const k=String(r.ib||'');
    by_inbox[k]=by_inbox[k]||{whatsapp:0, instagram:0};
    by_inbox[k][r.channel==='instagram'?'instagram':'whatsapp']+=Number(r.n)||0;
  }
  const {results:asg}=await env.DB.prepare(`SELECT assignee_email AS a, channel, COUNT(*) AS n FROM conversations
    WHERE client_id=? AND status NOT IN ('resolved','snoozed')${s.sql} GROUP BY assignee_email, channel`).bind(Number(cid), ...s.vals).all();
  const by_assignee={};
  for(const r of asg||[]){
    const k=lc(r.a);
    by_assignee[k]=by_assignee[k]||{whatsapp:0, instagram:0};
    by_assignee[k][r.channel==='instagram'?'instagram':'whatsapp']+=Number(r.n)||0;
  }
  return {all:n('all_n'), unread:n('unread'), needs:n('needs'), mine:n('mine'), unassigned:n('unassigned'),
    pending:n('pending'), snoozed:n('snoozed'), resolved:n('resolved'),
    unread_by_channel:{whatsapp:n('unread_whatsapp'), instagram:n('unread_instagram')}, by_category, by_source, by_stage, by_inbox, by_assignee};
}

// A ⚠ whose receipt carried no reason (older messages, or Chatwoot didn't pass one on).
const FAILED_NO_REASON={kind:'unknown', title:'WhatsApp did not say why', action:'retry', fallback:false, code:0, subcode:0, http_status:0, trace:'', source:'',
  fix:'WhatsApp accepted the message but then reported it as not delivered. Usual causes: the customer\'s 24-hour window had closed (send a template), the number is not on WhatsApp, or the file format was not accepted (voice notes must be OGG/Opus, MP3, AAC or M4A). Retry, or send a template.',
  raw:'WhatsApp reported this message as not delivered and gave no reason.'};
export function chatsV2MessageOut(r){
  const m={id:r.id, role:r.role, content:r.content, ts:r.ts};
  const a=safeJson(r.attachment); if(Object.keys(a).length) m.attachment=a;
  const rt=safeJson(r.reply_to); if(Object.keys(rt).length) m.reply_to=rt;
  if(r.sender_type) m.sender_type=r.sender_type;
  if(r.sender_name) m.sender_name=r.sender_name;
  if(r.sender_email) m.sender_email=r.sender_email;
  if(r.kind&&r.kind!=='text') m.kind=r.kind;
  if(r.status) m.status=r.status;
  // Not delivered: why, explained the same way as a send that failed straight away (wa-errors.js).
  if(r.status==='failed'){ m.error=String(r.error||''); m.error_detail=m.error?waExplain(m.error):FAILED_NO_REASON; }
  const meta=safeJson(r.meta); if(Object.keys(meta).length) m.meta=meta;
  return m;
}

// Newest `limit` messages (returned oldest → newest), or the page before a (ts, id) cursor, or —
// with `after` — everything newer than a timestamp (catch-up after a delta or reconnect).
export async function chatsV2Thread(env, leadId, q){
  const limit=Math.min(Math.max(Number(q.limit)||30, 1), 200);
  if(q.after){
    const {results}=await env.DB.prepare(`SELECT * FROM lead_messages WHERE lead_id=? AND ts>? ORDER BY ts ASC, id ASC LIMIT 200`).bind(Number(leadId), String(q.after)).all();
    return {messages:(results||[]).map(chatsV2MessageOut), has_more:false};
  }
  const cur=decCursor(q.before);
  const {results}=await env.DB.prepare(`SELECT * FROM lead_messages WHERE lead_id=?${cur?' AND (ts<? OR (ts=? AND id<?))':''} ORDER BY ts DESC, id DESC LIMIT ?`)
    .bind(Number(leadId), ...(cur?[cur[0], cur[0], Number(cur[1])]:[]), limit+1).all();
  const rows=results||[];
  const more=rows.length>limit;
  const page=rows.slice(0, limit).reverse();
  return {messages:page.map(chatsV2MessageOut), has_more:more, before:more&&page[0]?encCursor(page[0].ts, page[0].id):null};
}

// ── Actions ─────────────────────────────────────────────────────────────────────────────────────

export async function insertEvent(env, leadId, cid, text, meta, actor){
  const ts=new Date().toISOString();
  await env.DB.prepare(`INSERT OR IGNORE INTO lead_messages (lead_id, client_id, role, content, attachment, reply_to, ts, sender_type, sender_email, sender_name, kind, meta)
    VALUES (?,?,'system',?,'{}','{}',?,'system',?,?,'event',?)`)
    .bind(Number(leadId), Number(cid), String(text).slice(0,300), ts, actor.email||'', actor.name||'', JSON.stringify(meta||{})).run();
  return {role:'system', kind:'event', content:text, ts, meta, sender_type:'system', sender_name:actor.name||''};
}

function snoozeLabel(iso){
  try{ return new Date(iso).toISOString().slice(0,16).replace('T',' ')+' UTC'; }catch(e){ return String(iso); }
}

async function ncPatchLeads(env, deps, patches){
  if(!patches.length) return;
  const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records`, {method:'PATCH', body:patches});
  if(!r.ok) throw new Error('Could not update the lead ('+r.status+')');
}

const ACT_OPS=['mark_read','mark_unread','resolve','reopen','snooze','pending','assign','handler','pin','labels','label_add','label_remove','priority','share'];

// opts (internal callers only, never from a request): {actorName, automated} — Inbox Pro's
// auto-assign and automation rules act as the account owner but are named in the chat's timeline.
export async function chatsV2Act(env, deps, payload, c, acc, body, opts={}){
  const op=String(body.op||'');
  if(!ACT_OPS.includes(op)) throw Object.assign(new Error('Unknown action'), {status:400});
  const ids=[...new Set((Array.isArray(body.ids)?body.ids:[body.lead_id]).map(Number).filter(Boolean))].slice(0,100);
  if(!ids.length) throw Object.assign(new Error('ids required'), {status:400});
  const cid=Number(payload.cid);
  const rows=(await rowsByIds(env, ids)).filter(r=>Number(r.client_id)===cid&&canSee(acc, r));
  if(!rows.length) throw Object.assign(new Error('Conversation not found'), {status:404});
  // Read only on a channel: they can mark chats read / unread for themselves, nothing else.
  if(!['mark_read','mark_unread'].includes(op)&&rows.some(r=>acc.readInboxes?.includes(String(r.inbox_id||''))))
    throw Object.assign(new Error('You have read-only access to this channel.'), {status:403});
  const now=new Date().toISOString();
  const agents=chatsV2Agents(c);
  const nameOf=e=>agents.find(a=>a.email===lc(e))?.name||e;
  const actor={email:acc.me, name:opts.actorName||nameOf(acc.me)||'Team'};
  const a=body.args||{};
  const events=[];
  const d1=[]; // [sql, vals] per row
  const nc=[];
  const shareAdds=[], tagged=[];
  for(const row of rows){
    const id=Number(row.lead_id);
    const set={};
    let ev=null;
    switch(op){
      case 'mark_read': set.last_read_at=now; set.unread_count=0; break;
      case 'mark_unread': set.unread_count=Math.max(1, Number(row.unread_count)||0); break;
      case 'resolve': set.status='resolved'; set.snoozed_until=null; nc.push({Id:id, ConvResolved:'Yes'}); ev=[`Resolved by ${actor.name}`, {type:'resolved'}]; break;
      case 'reopen': set.status='open'; set.snoozed_until=null; nc.push({Id:id, ConvResolved:'No'}); ev=[`Reopened by ${actor.name}`, {type:'reopened'}]; break;
      case 'pending': set.status='pending'; set.snoozed_until=null; nc.push({Id:id, ConvResolved:'No'}); ev=[`Marked pending by ${actor.name}`, {type:'pending'}]; break;
      case 'snooze': {
        const until=new Date(a.until||'');
        if(isNaN(until)||until.getTime()<=Date.now()) throw Object.assign(new Error('Pick a time in the future'), {status:400});
        set.status='snoozed'; set.snoozed_until=until.toISOString(); nc.push({Id:id, ConvResolved:'No'});
        ev=[`Snoozed until ${snoozeLabel(until)} by ${actor.name}`, {type:'snoozed', until:until.toISOString()}]; break;
      }
      case 'assign': {
        const to=lc(a.email);
        if(to&&!agents.some(x=>x.email===to)) throw Object.assign(new Error('Not a teammate on this account'), {status:400});
        if(acc.staff&&to&&to!==acc.me) throw Object.assign(new Error('Only an admin can assign chats to someone else'), {status:403});
        set.assignee_email=to; nc.push({Id:id, Owner:to});
        ev=[to?`Assigned to ${nameOf(to)} by ${actor.name}`:`Unassigned by ${actor.name}`, {type:'assigned', to}]; break;
      }
      case 'share': {
        // Shared access: the full list of teammates who work this chat alongside its assignee.
        // Set by the account owner / admins / GMs, or by the chat's own assignee.
        if(acc.staff&&lc(row.assignee_email)!==acc.me) throw Object.assign(new Error('Only the chat\'s owner or an admin can change who it is shared with'), {status:403});
        const given=[...new Set((Array.isArray(a.emails)?a.emails:[]).map(lc).filter(Boolean))];
        const bad=given.find(e=>!agents.some(x=>x.email===e));
        if(bad) throw Object.assign(new Error('Not a teammate on this account'), {status:400});
        const next=given.filter(e=>e!==lc(row.assignee_email)).slice(0,20);
        const cur=chatsV2SharedList(row.shared_with);
        const added=next.filter(e=>!cur.includes(e)), removed=cur.filter(e=>!next.includes(e));
        if(!added.length&&!removed.length) break;
        set.shared_with=chatsV2SharedKey(next); nc.push({Id:id, SharedWith:set.shared_with});
        ev=[[added.length?`Shared with ${added.map(nameOf).join(', ')}`:'', removed.length?`Stopped sharing with ${removed.map(nameOf).join(', ')}`:''].filter(Boolean).join(' · ')+` by ${actor.name}`, {type:'shared', added, removed}];
        if(added.length) shareAdds.push(...added.map(to=>({lead_id:id, lead_name:row.name||'', to})));
        break;
      }
      case 'pin': set.pinned=a.pinned?1:0; nc.push({Id:id, Pinned:a.pinned?'Yes':'No'}); break;
      case 'priority': set.priority=Math.max(0, Math.min(4, Number(a.value)||0)); break;
      case 'labels': case 'label_add': case 'label_remove': {
        const cur=labelsOf(row.labels);
        const given=(Array.isArray(a.labels)?a.labels:[a.label]).map(x=>String(x||'').trim().slice(0,40)).filter(Boolean);
        const next=op==='labels'?given:op==='label_add'?[...cur, ...given.filter(g=>!cur.some(x=>lc(x)===lc(g)))]:cur.filter(x=>!given.some(g=>lc(g)===lc(x)));
        set.labels=next.join(', '); set.labels_key=chatsV2LabelsKey(set.labels); nc.push({Id:id, Tags:set.labels});
        const added=next.filter(x=>!cur.some(y=>lc(y)===lc(x))), removed=cur.filter(x=>!next.some(y=>lc(y)===lc(x)));
        if(added.length) tagged.push({id, added});
        if(added.length||removed.length) ev=[[added.length?`Label ${added.join(', ')} added`:'', removed.length?`Label ${removed.join(', ')} removed`:''].filter(Boolean).join(' · ')+` by ${actor.name}`, {type:'labels', added, removed}];
        break;
      }
      case 'handler': {
        const takeover=a.mode==='human';
        const fields=await deps.handover(env, payload, id, takeover);
        set.handover=fields?.Handover==='Yes'?'Yes':'No'; set.handover_by=String(fields?.HandoverBy||'');
        ev=[takeover?`${actor.name} took over from the bot`:`${actor.name} handed the chat back to the bot`, {type:'handler', mode:takeover?'human':'bot'}];
        break;
      }
    }
    if(Object.keys(set).length){ set.updated_at=now; d1.push([id, set]); }
    if(ev) events.push([id, ev]);
  }
  if(nc.length){
    // Pinned/ConvResolved are self-healing Leads columns (see worker.js handleChatPinLead).
    const used=[...new Set(nc.flatMap(p=>Object.keys(p)).filter(k=>k==='Pinned'||k==='ConvResolved'))];
    if(used.length&&deps.ensureLeadsColumns) await deps.ensureLeadsColumns(env, used);
    if(nc.some(p=>'SharedWith' in p)&&!(deps.sharedReady&&await deps.sharedReady(env).catch(()=>false)))
      throw Object.assign(new Error('Sharing isn\'t available yet — please try again in a minute'), {status:503});
    await ncPatchLeads(env, deps, nc);
    if(deps.afterLeadPatches) await deps.afterLeadPatches(env, cid, nc.filter(p=>'Tags' in p));
    // KMC: No Answer / Interested… move the stage (kmc-crm.js). The tag itself is already saved, so this never fails it.
    if(tagged.length&&deps.afterTagsAdded) try{ await deps.afterTagsAdded(env, c, tagged); }catch(e){ console.error('[chats-v2] tag stage', e.message); }
  }
  const stmts=d1.map(([id, set])=>{ const {sql, vals}=setClause(set); return env.DB.prepare(`UPDATE conversations SET ${sql} WHERE lead_id=?`).bind(...vals, id); });
  for(let i=0;i<stmts.length;i+=50) await env.DB.batch(stmts.slice(i, i+50));
  // One event per chat, independent of each other — written together so a bulk action on 100
  // chats doesn't wait on 100 round trips in a row.
  const evOut={};
  const written=await Promise.all(events.map(([id, [text, meta]])=>insertEvent(env, id, cid, text, {...meta, by:actor.email}, actor)));
  events.forEach(([id], i)=>{ evOut[id]=written[i]; });
  const fresh=await rowsByIds(env, rows.map(r=>Number(r.lead_id)));
  if(deps.broadcast) await deps.broadcast(env, cid, {type:'conv', lead_ids:fresh.map(r=>Number(r.lead_id)), by:acc.me});
  // The teammate a chat was just given to hears about it (live alert + email).
  if(op==='assign'&&lc(a.email)&&deps.onAssigned){
    const to=lc(a.email);
    const given=rows.filter(r=>lc(r.assignee_email)!==to).map(r=>({lead_id:Number(r.lead_id), lead_name:r.name||'', to, from:lc(r.assignee_email)}));
    if(given.length) try{ await deps.onAssigned(env, c, cid, given, acc.me); }catch(e){}
  }
  // Teammates just added to a chat hear about it (live alert + email).
  if(shareAdds.length&&deps.onShared) try{ await deps.onShared(env, c, cid, shareAdds, acc.me); }catch(e){}
  // Inbox Pro (inbox-pro.js ipAfterAct): audit log, CSAT on resolve, push for assignment. A no-op
  // for accounts without Inbox Pro; never fails the action.
  if(deps.afterAct) try{ await deps.afterAct(env, c, cid, op, a, rows, acc.me, {automated:!!opts.automated}); }catch(e){}
  return {rows:fresh, events:evOut};
}

// ── AI assist ───────────────────────────────────────────────────────────────────────────────────
// Rewrite a draft, suggest replies, translate a message, summarise a chat — on the client's own AI
// setup (deps.ai = the engine's provider chain), cached per message so reopening is free.

export const CHATS_V2_REWRITE={
  rephrase:'Rephrase it in different words with the same meaning and tone.',
  friendlier:'Make it warmer and friendlier, still professional.',
  shorter:'Make it shorter and more direct. Keep every fact, price, date and link.',
  grammar:'Fix spelling, grammar and punctuation only. Change nothing else.',
  malayalam:'Translate it into natural Malayalam (Malayalam script) as a Kerala business would write on WhatsApp.',
  english:'Translate it into clear, simple English.',
};
const AI_RULES='Keep any {{variables}}, URLs, phone numbers, prices and dates exactly as written. Use WhatsApp formatting (*bold*, _italic_) only, never Markdown. Reply with the message text only — no quotes, no preface, no explanation.';

export function chatsV2Transcript(rows, max=4000){
  const lines=[];
  for(const r of rows){
    if(r.kind==='event'||r.kind==='note') continue;
    const who=r.role==='user'?'Customer':(r.sender_type==='bot'?'Business (bot)':'Business');
    const a=safeJson(r.attachment);
    const text=String(a.ai_text?(a.caption||r.content||''):(r.content||'')).replace(/\s+/g,' ').trim();
    const label=a.kind==='template'?'[template] ':a.kind&&a.kind!=='template'?`[${a.kind}] `:'';
    if(text||label) lines.push(`${who}: ${label}${text}`.slice(0,600));
  }
  let out=lines.join('\n');
  while(out.length>max&&lines.length>1){ lines.shift(); out=lines.join('\n'); }
  return out;
}
export function chatsV2ParseSuggestions(text){
  // The AI sometimes wraps the array in a ```json fence, or is cut off before the closing bracket:
  // take the quoted strings, never the fence or bracket lines themselves (they showed as "[json]").
  const t=String(text||'').replace(/```[a-z]*\s*/gi, '').trim();
  const clean=a=>a.map(x=>String(x||'').trim()).filter(x=>x&&!/^[\[\]{}(),"'`\s]*(json)?[\[\]{}(),"'`\s]*$/i.test(x)).slice(0,3).map(x=>x.slice(0,500));
  const m=t.match(/\[[\s\S]*\]/);
  if(m){ try{ const a=JSON.parse(m[0]); if(Array.isArray(a)) return clean(a); }catch(e){} }
  if(/^\s*\[/.test(t)){
    const q=[...t.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(x=>{ try{ return JSON.parse(`"${x[1]}"`); }catch(e){ return x[1]; } });
    if(q.length) return clean(q);
  }
  return clean(t.split('\n').map(x=>x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/,'').replace(/^"|",?$/g,'').trim()));
}
async function aiCached(env, key, make){
  const hit=await env.DB.prepare('SELECT value FROM chat_ai_cache WHERE key=?').bind(key).first().catch(()=>null);
  if(hit) return JSON.parse(hit.value);
  const value=await make();
  if(value!=null) await env.DB.prepare('INSERT OR REPLACE INTO chat_ai_cache (key, value, at) VALUES (?,?,?)').bind(key, JSON.stringify(value), new Date().toISOString()).run().catch(()=>{});
  return value;
}
export async function chatsV2Ai(env, deps, c, acc, body){
  if(!deps.ai) throw Object.assign(new Error('AI is not available on this account'), {status:501});
  const op=String(body.op||'');
  const business=String(c?.client_name||c?.business_name||'the business').slice(0,80);
  if(op==='rewrite'){
    const mode=CHATS_V2_REWRITE[body.mode]?body.mode:'rephrase';
    const text=String(body.text||'').trim().slice(0,3000);
    if(!text) throw Object.assign(new Error('Nothing to rewrite'), {status:400});
    const out=await deps.ai(env, c, `You edit WhatsApp replies that ${business}'s team sends to customers. ${CHATS_V2_REWRITE[mode]} ${AI_RULES}`, text, {temperature:0.4, maxOutputTokens:600});
    if(!out) throw Object.assign(new Error('The AI did not answer — try again'), {status:502});
    return {text:toWhatsApp(String(out).trim().replace(/^"([\s\S]*)"$/,'$1'))};
  }
  if(op==='translate'){
    const target=body.target==='ml'?'Malayalam (Malayalam script)':'English';
    const text=String(body.text||'').trim().slice(0,3000);
    if(!text) throw Object.assign(new Error('Nothing to translate'), {status:400});
    const key=body.message_id?`tr:${Number(body.message_id)}:${body.target==='ml'?'ml':'en'}`:null;
    const make=async()=>{
      const out=await deps.ai(env, c, `Translate the customer's WhatsApp message into ${target}. It may be Malayalam, Manglish (Malayalam typed in English letters), Hindi, Arabic or English. ${AI_RULES}`, text, {temperature:0.1, maxOutputTokens:600});
      return out?{text:String(out).trim()}:null;
    };
    const res=key?await aiCached(env, key, make):await make();
    if(!res) throw Object.assign(new Error('The AI did not answer — try again'), {status:502});
    return res;
  }
  if(op==='suggest'||op==='summary'){
    const leadId=Number(body.lead_id);
    const row=await convRow(env, leadId);
    if(!row||Number(row.client_id)!==Number(c.Id)||!canSee(acc, row)) throw Object.assign(new Error('Conversation not found'), {status:404});
    const {results}=await env.DB.prepare(`SELECT role, content, attachment, sender_type, kind, ts FROM lead_messages WHERE lead_id=? ORDER BY ts DESC, id DESC LIMIT ${op==='summary'?80:20}`).bind(leadId).all();
    const transcript=chatsV2Transcript((results||[]).reverse(), op==='summary'?8000:4000);
    if(!transcript) return op==='summary'?{summary:''}:{suggestions:[]};
    const key=`${op}:${leadId}:${row.last_message_id||row.last_message_at}`;
    return aiCached(env, key, async()=>{
      if(op==='summary'){
        const out=await deps.ai(env, c, `Summarise this WhatsApp chat between a customer and ${business} for a team member taking it over. 3–6 short bullet lines starting with "• ": who the customer is, what they want, what was already offered or promised (prices, dates), and what is still open. Plain text, no Markdown headings.`, transcript, {temperature:0.2, maxOutputTokens:500});
        return {summary:String(out||'').trim()};
      }
      const out=await deps.ai(env, c, `You suggest the next reply ${business}'s team could send in this WhatsApp chat. Give 3 different, short, ready-to-send replies (one or two sentences each) that answer the customer's latest message. Never invent prices, stock, dates or policies that are not in the chat — ask or offer to check instead. Write in the customer's language. Return a JSON array of 3 strings and nothing else.`, transcript, {temperature:0.5, maxOutputTokens:500});
      return {suggestions:chatsV2ParseSuggestions(out).map(toWhatsApp)};
    });
  }
  throw Object.assign(new Error('Unknown AI action'), {status:400});
}

// ── Scheduled messages ──────────────────────────────────────────────────────────────────────────
// Sent by the */15 cron (so "9:00" goes out between 9:00 and 9:15). Outside WhatsApp's 24-hour
// window a free-text message can't be delivered, so it's marked failed with that reason instead of
// being sent into the void; the agent sees it in the chat and can send a template.
export async function chatsV2RunScheduled(env, deps, nowMs=Date.now()){
  if(!await chatsV2Ready(env)) return 0;
  const now=new Date(nowMs).toISOString();
  const {results}=await env.DB.prepare(`SELECT * FROM chat_scheduled WHERE status='scheduled' AND send_at<=? ORDER BY send_at LIMIT 50`).bind(now).all();
  let sent=0;
  for(const job of results||[]){
    const claim=await env.DB.prepare(`UPDATE chat_scheduled SET status='sending' WHERE id=? AND status='scheduled'`).bind(job.id).run();
    if(!claim?.meta?.changes) continue;
    let status='sent', error='';
    try{
      const row=await convRow(env, job.lead_id);
      const c=await deps.getClientById(env, job.client_id);
      if(!row||!c) throw new Error('Conversation not found');
      if(row.channel==='whatsapp'&&(!row.last_customer_at||nowMs-Date.parse(row.last_customer_at)>24*3600e3)) throw new Error('The 24-hour window had closed — send a template instead');
      if(!row.conv_id) throw new Error('No linked WhatsApp conversation');
      await deps.sendText(env, c, {cid:String(job.client_id), email:job.created_by}, {conv_id:row.conv_id, lead_id:job.lead_id, text:job.text});
      sent++;
    }catch(e){ status='failed'; error=String(e?.message||e).slice(0,300); }
    await env.DB.prepare('UPDATE chat_scheduled SET status=?, error=? WHERE id=?').bind(status, error, job.id).run();
    if(status==='failed'){
      await env.DB.prepare(`INSERT OR IGNORE INTO lead_messages (lead_id, client_id, role, content, attachment, reply_to, ts, sender_type, kind, meta) VALUES (?,?,'system',?,'{}','{}',?,'system','event',?)`)
        .bind(job.lead_id, job.client_id, `⚠️ Scheduled message not sent: ${error}`, new Date().toISOString(), JSON.stringify({type:'schedule_failed', id:job.id})).run().catch(()=>{});
    }
    if(deps.broadcast) await deps.broadcast(env, job.client_id, {type:'conv', lead_ids:[Number(job.lead_id)]});
  }
  return sent;
}

function htmlEsc(s){ return String(s??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
export function chatsV2TranscriptHtml(row, msgs, business){
  const lines=msgs.map(r=>{
    const t=new Date(r.ts).toISOString().slice(0,16).replace('T',' ');
    if(r.kind==='event') return `<p style="color:#667781;text-align:center;font-size:12px">${htmlEsc(t)} · ${htmlEsc(r.content)}</p>`;
    const who=r.role==='user'?(row.name||row.phone||'Customer'):(r.sender_type==='bot'?'AI Bot':(r.sender_name||business));
    const a=safeJson(r.attachment);
    const body=htmlEsc(a.ai_text?(a.caption||''):r.content).replace(/\n/g,'<br>');
    const att=a.kind?` <i>[${htmlEsc(a.kind)}${a.url?`: <a href="${htmlEsc(a.url)}">${htmlEsc(a.name||'open')}</a>`:''}]</i>`:'';
    return `<p><b>${htmlEsc(who)}</b> <span style="color:#667781;font-size:12px">${htmlEsc(t)} UTC</span><br>${body}${att}</p>`;
  });
  return `<h2 style="font-family:sans-serif">Chat with ${htmlEsc(row.name||row.phone)}</h2><p style="color:#667781">${htmlEsc(row.phone)} · ${row.channel==='instagram'?'Instagram':'WhatsApp'}</p><div style="font-family:sans-serif;font-size:14px">${lines.join('')}</div>`;
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────

// How long the bootstrap waits for the live inbox list (Chatwoot) before using the stored numbers.
export const INBOXES_WAIT_MS=1500;

async function ensureSynced(env, deps, cid, ctx, {travel=false}={}){
  const st=await env.DB.prepare('SELECT * FROM chat_sync_state WHERE client_id=?').bind(Number(cid)).first().catch(()=>null);
  if(!st?.backfilled_at){ await chatsV2Backfill(env, deps, cid); return; }
  if(st.stage_ver!==STAGE_SYNC_VER||st.stage_offset!=null){ const p=chatsV2StageSync(env, deps, cid, {travel}).catch(()=>{}); if(ctx?.waitUntil) ctx.waitUntil(p); else await p; }
  if(!st.reconciled_at||Date.now()-Date.parse(st.reconciled_at)>RECONCILE_MS){
    const p=chatsV2Reconcile(env, deps, cid, {travel}).catch(()=>{});
    if(ctx?.waitUntil) ctx.waitUntil(p); else await p;
  }
}

async function wakeSnoozed(env, deps, cid){
  const now=new Date().toISOString();
  const {results}=await env.DB.prepare(`SELECT lead_id FROM conversations WHERE client_id=? AND status='snoozed' AND snoozed_until<=?`).bind(Number(cid), now).all();
  if(!results?.length) return;
  await env.DB.prepare(`UPDATE conversations SET status='open', snoozed_until=NULL, updated_at=? WHERE client_id=? AND status='snoozed' AND snoozed_until<=?`).bind(now, Number(cid), now).run();
  if(deps.broadcast) await deps.broadcast(env, cid, {type:'conv', lead_ids:results.map(r=>Number(r.lead_id))});
}

async function hashOf(obj){
  const buf=await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(obj)));
  return [...new Uint8Array(buf)].slice(0,8).map(b=>b.toString(16).padStart(2,'0')).join('');
}


// ── 📝 Internal notes ─────────────────────────────────────────────────────────────────────────
// Stored on the lead as NotesList: JSON [{text, ts, author, author_name, date}], newest first (the
// CRM's own order). Either side may have written either order, so readers sort by ts.
// A stored NotesList as an array — a value that isn't JSON (old free text, a bad merge) is kept as
// one note instead of being treated as empty and written over.
export function chatsV2NotesParse(raw){
  if(Array.isArray(raw)) return raw;
  const str=String(raw??'').trim(); if(!str) return [];
  try{ const v=JSON.parse(str); return Array.isArray(v)?v:[]; }catch(e){ return [{text:str, ts:''}]; }
}
export function chatsV2NotesSorted(raw){
  let list=[]; try{ list=typeof raw==='string'?JSON.parse(raw||'[]'):(raw||[]); }catch(e){ list=[]; }
  if(!Array.isArray(list)) return [];
  return list.map((n,i)=>typeof n==='object'&&n?n:{text:String(n)}).map((n,i)=>({...n, _i:i}))
    .sort((a,b)=>String(a.ts||'').localeCompare(String(b.ts||''))||b._i-a._i).map(({_i,...n})=>n);
}
// The lead behind a note request, if this person may see it: its Chats row when it has one,
// otherwise the lead itself (a manual lead with no chat yet), checked with the same rules.
async function notesLeadFor(env, deps, cid, acc, leadIdRaw){
  const leadId=Number(leadIdRaw); if(!leadId) return null;
  const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${leadId}`);
  if(!r.ok) return null;
  const lead=await r.json().catch(()=>null);
  if(!lead||String(lead.ClientId)!==String(cid)) return null;
  const row=await convRow(env, leadId).catch(()=>null);
  // The lead's own Owner may always note on it — the Chats row can lag a just-made claim (the CRM
  // claims an unowned lead the moment a note is typed), which used to refuse that very note.
  if(acc.me&&lc(lead.Owner)===acc.me) return lead;
  const view=row&&Number(row.client_id)===Number(cid)?row:{assignee_email:lc(lead.Owner), shared_with:chatsV2SharedKey(lead.SharedWith), service_category:String(lead.ServiceCategory||''), inbox_id:String(lead.InboxId||'')};
  return canSee(acc, view)?lead:null;
}
export async function chatsV2NoteAdd(env, deps, cid, lead, {text, email, name}){
  const leadId=Number(lead.Id), now=new Date();
  const note={text, ts:now.toISOString(), date:now.toLocaleString('en-GB'), author:email||'', author_name:name||''};
  if(deps.ensureNotesColumn) await deps.ensureNotesColumn(env).catch(()=>{});
  const readNotes=async()=>{
    const r=await deps.ncFetch(env, `api/v2/tables/${deps.leadsTable}/records/${leadId}?fields=Id,NotesList`);
    return r.ok?((await r.json().catch(()=>({})))?.NotesList??null):null;
  };
  // Start from the stored list (re-read just now), so a teammate's note is never overwritten. If
  // another save landed between our read and our write (two notes at once), ours is gone on the
  // read-back — merge again on top of what is there now and retry, rather than lose it.
  let saved='', base=null;
  for(let attempt=0; attempt<3; attempt++){
    const stored=await readNotes();
    base=stored??(attempt?base:lead.NotesList);
    let list=chatsV2NotesParse(base);
    if(list.some(n=>n&&n.ts===note.ts&&n.text===note.text)){ saved=String(base); break; }
    const next=JSON.stringify([note, ...list]);
    await ncPatchLeads(env, deps, [{Id:leadId, NotesList:next}]);
    // Read back: a note that didn't stick is an error the page shows, not a silent loss.
    const check=await readNotes();
    saved=check??next;
    if(String(saved).includes(note.ts)) break;
    base=check; saved='';
  }
  if(!String(saved).includes(note.ts)) throw Object.assign(new Error('The note could not be saved — please try again.'), {status:502});
  if(deps.broadcast) await deps.broadcast(env, cid, {type:'note', lead_id:leadId, note, by:email||''}).catch(()=>{});
  return {note, notes:chatsV2NotesSorted(saved)};
}

export async function chatsV2HandleRoute(request, env, deps, url, ctx=null){
  const {json}=deps;
  const path=url.pathname, method=request.method;
  const payload=await deps.requireSession(request, env);
  if(!payload) return json({error:'Invalid or expired session'}, 401);
  if(!await chatsV2Ready(env)) return json({error:'Chats v2 is unavailable'}, 503);
  const cid=Number(payload.cid);
  const c=await deps.getClientById(env, cid);
  if(!c) return json({error:'Client not found'}, 404);
  let acc=chatsV2Access(c, payload.email);
  if(acc.me&&acc.me!==lc(c.authentik_email)) acc=chatsV2Access(c, payload.email, await chatsV2HiddenInboxes(env, cid, payload.email, {fullAccess:!acc.staff}));
  const board=chatsV2Board(c); acc.board=board;
  const qp=Object.fromEntries(url.searchParams);
  const t0=Date.now();
  try{
    if(path==='/chats/v2/bootstrap'&&method==='GET'){
      // Older Chatwoot webhooks were registered without message_updated, so delivery/read ticks
      // never arrived until someone re-saved Settings. Re-check the registration once per isolate.
      if(deps.syncWebhook&&!webhookChecked.has(cid)){
        webhookChecked.add(cid);
        const p=deps.syncWebhook(env, c).catch(()=>{});
        if(ctx?.waitUntil) ctx.waitUntil(p);
      }
      const {results:canned}=await env.DB.prepare('SELECT id, shortcut, body FROM canned_responses WHERE client_id=? ORDER BY shortcut LIMIT 500').bind(cid).all();
      const {results:lab}=await env.DB.prepare(`SELECT labels FROM conversations WHERE client_id=? AND labels<>'' GROUP BY labels LIMIT 500`).bind(cid).all();
      const used=[...new Set((lab||[]).flatMap(r=>labelsOf(r.labels)))];
      // KMC: the tags that move the stage (kmc-crm.js KMC_CALL_TAGS) are always there to pick.
      const labels=[...used, ...(chatsV2IsKmc(c)?['No Answer','Interested','Not Interested','Answered'].filter(t=>!used.some(u=>lc(u)===lc(t))):[])].sort((x,y)=>x.localeCompare(y));
      const settings={sla_warn_min:Number(c.chats_sla_warn_min)||15, sla_breach_min:Number(c.chats_sla_breach_min)||60};
      const {results:views}=await env.DB.prepare(`SELECT id, name, filter, owner_email, shared FROM chat_views WHERE client_id=? AND (shared=1 OR owner_email=?) ORDER BY name LIMIT 50`).bind(cid, acc.me).all();
      const {results:macros}=await env.DB.prepare(`SELECT id, name, ops FROM chat_macros WHERE client_id=? ORDER BY name LIMIT 50`).bind(cid).all();
      // travel: the inbox header shows a Service Category picker; me.categories limits it to the
      // categories a restricted teammate can see (null = all).
      // Connected inboxes (name + WhatsApp number) for the inbox tabs; channels hidden from this
      // user (Strict) are left out. Best-effort: a Chatwoot hiccup just hides the tabs.
      let inboxes=[];
      // Never hold Chats' first paint on a slow Chatwoot: after INBOXES_WAIT_MS answer with the numbers
      // stored for the account and let the live call finish (and warm its cache) in the background.
      try{
        let list=[];
        if(deps.inboxes){
          const live=Promise.resolve(deps.inboxes(env, c)).catch(()=>null);
          let timer; const late=new Promise(r=>{ timer=setTimeout(()=>r(undefined), INBOXES_WAIT_MS); });
          list=await Promise.race([live, late]); clearTimeout(timer);
          if(list===undefined){ if(ctx?.waitUntil) ctx.waitUntil(live); list=deps.inboxesQuick?await Promise.resolve(deps.inboxesQuick(c, env)).catch(()=>[]):[]; }
        }
        inboxes=(list||[]).filter(ib=>!acc.hidden?.includes(String(ib.id)));
      }catch(e){ inboxes=[]; }
      const data={me:{email:acc.me, staff:acc.staff, locked:acc.locked, categories:acc.categories||null, read_inboxes:acc.readInboxes||[]}, travel:c.industry==='travel', board_stages:board?board.list.filter(x=>!x.hidden).map(({key,label,icon,grp,outcome,color})=>({key,label,icon,grp,outcome, ...(color?{color}:{})})):null, categories_custom:c.industry==='travel'?customCategories(c):[], agents:chatsV2Agents(c), labels, inboxes, canned:canned||[], settings,
        views:(views||[]).map(v=>({...v, filter:parse(v.filter, {all:[]})})), macros:(macros||[]).map(m=>({...m, ops:parse(m.ops, [])}))};
      const version=await hashOf(data);
      if(qp.v&&qp.v===version) return json({version, unchanged:true});
      return json({version, ...data});
    }
    if(path==='/chats/v2/list'&&method==='GET'){
      await Promise.all([ensureSynced(env, deps, cid, ctx, {travel:!!board}), wakeSnoozed(env, deps, cid)]);
      if(qp.updated_since){
        const s=scopeSql(acc);
        const {results}=await env.DB.prepare(`SELECT * FROM conversations WHERE client_id=? AND updated_at>?${s.sql} ORDER BY updated_at ASC LIMIT 500`).bind(cid, String(qp.updated_since), ...s.vals).all();
        return json({rows:chatsV2WithBoard(await fillStages(env, deps, cid, await fillUnsynced(env, deps, cid, results||[]), {travel:!!board}), board), server_time:new Date().toISOString()});
      }
      const out=await chatsV2List(env, cid, acc, qp);
      out.rows=chatsV2WithBoard(await fillStages(env, deps, cid, await fillUnsynced(env, deps, cid, out.rows), {travel:!!board}), board);
      return json({...out, server_time:new Date().toISOString(), ms:Date.now()-t0});
    }
    if(path==='/chats/v2/counts'&&method==='GET'){
      return json(await chatsV2Counts(env, cid, acc));
    }
    // The chats of a set of phone numbers (Commerce Inbox: "orders taken by Reshma", Shipped…), with
    // the same access rules as the list. A POST only because the numbers don't fit in a URL.
    if(path==='/chats/v2/by-phones'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      return json({rows:chatsV2WithBoard(await fillStages(env, deps, cid, await chatsV2ByPhones(env, cid, acc, body?.phones), {travel:!!board}), board)});
    }
    if(path==='/chats/v2/search'&&method==='GET'){
      const q=String(qp.q||'').trim().slice(0,80);
      if(q.length<2) return json({rows:[]});
      const like=`%${q.replace(/[%_]/g,'')}%`;
      const s=scopeSql(acc);
      const {results:byName}=await env.DB.prepare(`SELECT * FROM conversations WHERE client_id=? AND (name LIKE ? OR phone LIKE ?)${s.sql} ORDER BY last_message_at DESC LIMIT 30`).bind(cid, like, like, ...s.vals).all();
      const {results:hits}=await env.DB.prepare(`SELECT lead_id, MAX(ts) AS ts FROM lead_messages WHERE client_id=? AND kind NOT IN ('event') AND content LIKE ? GROUP BY lead_id ORDER BY ts DESC LIMIT 30`).bind(cid, like).all();
      const extra=(hits||[]).map(h=>Number(h.lead_id)).filter(id=>!(byName||[]).some(r=>Number(r.lead_id)===id));
      const more=(await rowsByIds(env, extra)).filter(r=>Number(r.client_id)===cid&&canSee(acc, r));
      return json({rows:chatsV2WithBoard(await fillStages(env, deps, cid, [...(byName||[]), ...more], {travel:!!board}), board)});
    }
    if(path==='/chats/v2/thread'&&method==='GET'){
      const leadId=Number(qp.lead_id);
      if(!leadId) return json({error:'lead_id required'}, 400);
      let row=await convRow(env, leadId);
      if(!row){
        // A chat this table hasn't seen yet (never had a D1 message): copy its history in first.
        const lead=await deps.seedLead(env, cid, leadId);
        if(!lead) return json({error:'Conversation not found'}, 404);
        row=await convRow(env, leadId);
      }
      if(!row||Number(row.client_id)!==cid||!canSee(acc, row)) return json({error:'Conversation not found'}, 404);
      // First page: answer with what D1 already has straight away (old messages show at once), and
      // bring in the customer's older Chatwoot history (once, all their conversations, photos and
      // files too) behind it. When that adds anything, open pages are told to re-read the thread.
      // Only a thread with nothing to show yet waits a few seconds for it, as before.
      let historyP=null;
      if(!qp.before&&!qp.after&&deps.importHistory){
        historyP=Promise.resolve().then(()=>deps.importHistory(env, c, cid, {Id:leadId, ConversationID:row.conv_id, Phone:row.phone}, ctx, {wait:0}))
          .then(out=>out?.added>0&&deps.broadcast?deps.broadcast(env, cid, {type:'conv', lead_ids:[leadId]}).then(()=>out):out).catch(()=>null);
        if(ctx?.waitUntil) ctx.waitUntil(historyP); else await historyP;
        if(!row.media_backfilled) await env.DB.prepare('UPDATE conversations SET media_backfilled=1 WHERE lead_id=?').bind(leadId).run();
      }
      else if(!row.media_backfilled&&!qp.before&&!qp.after&&deps.backfillMedia){
        await env.DB.prepare('UPDATE conversations SET media_backfilled=1 WHERE lead_id=?').bind(leadId).run();
        const p=deps.backfillMedia(env, c, cid, {Id:leadId, ConversationID:row.conv_id}).catch(()=>{});
        if(ctx?.waitUntil) ctx.waitUntil(p);
      }
      if(!qp.before){
        // Delivery ticks Chatwoot's webhook may have missed: read behind the response, never ahead
        // of it; a tick that changed tells open pages to re-read the thread.
        const ticksP=chatsV2PollStatuses(env, deps, c, cid, row).then(n=>n>0&&deps.broadcast?deps.broadcast(env, cid, {type:'conv', lead_ids:[leadId]}):null).catch(()=>null);
        if(ctx?.waitUntil) ctx.waitUntil(ticksP); else await ticksP;
      }
      let out=await chatsV2Thread(env, leadId, qp);
      if(historyP&&ctx?.waitUntil&&!qp.before&&!(out.messages||[]).length){
        await Promise.race([historyP, new Promise(r=>setTimeout(r, deps.historyWaitMs??4000))]);
        out=await chatsV2Thread(env, leadId, qp);
      }
      return json({...out, conversation:chatsV2WithBoard([row], board)[0], ms:Date.now()-t0});
    }
    if(path==='/chats/v2/act'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const r=await chatsV2Act(env, deps, payload, c, acc, body);
      return json({ok:true, ...r, rows:chatsV2WithBoard(r.rows, board)}); // with the stage, so the page shows it at once
    }
    if(path==='/chats/v2/ai'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      return json(await chatsV2Ai(env, deps, c, acc, body));
    }
    // 📝 Internal notes (LEADS.NotesList, shared with the CRM's lead notes): read fresh from the
    // server every time a chat opens, and added here — appended to the stored list, never a whole
    // list from a browser's possibly-old copy — then every open page is told (type:'note').
    if(path==='/chats/v2/notes'&&method==='GET'){
      const lead=await notesLeadFor(env, deps, cid, acc, qp.lead_id);
      if(!lead) return json({error:'Conversation not found'}, 404);
      return json({notes:chatsV2NotesSorted(lead.NotesList)});
    }
    if(path==='/chats/v2/note'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const text=String(body.text||'').trim().slice(0,4000);
      if(!text) return json({error:'Write a note first'}, 400);
      const lead=await notesLeadFor(env, deps, cid, acc, body.lead_id);
      if(!lead) return json({error:'Conversation not found'}, 404);
      const name=chatsV2Agents(c).find(a=>a.email===acc.me)?.name||acc.me||'Team';
      try{
        const out=await chatsV2NoteAdd(env, deps, cid, lead, {text, email:acc.me, name});
        return json({ok:true, ...out});
      }catch(e){ return json({error:e.message||'Could not save the note'}, e.status||502); }
    }
    if(path==='/chats/v2/block'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const row=await convRow(env, body.lead_id);
      if(!row||Number(row.client_id)!==cid||!canSee(acc, row)) return json({error:'Conversation not found'}, 404);
      if(row.channel!=='whatsapp') return json({error:'Blocking is only available for WhatsApp chats'}, 400);
      const block=body.block!==false;
      const res=deps.waBlock?await deps.waBlock(env, c, row.phone, row.inbox_id, block):{ok:false, error:'Not available'};
      if(!res.ok) return json({error:res.error}, 502);
      if(deps.ensureLeadsColumns) await deps.ensureLeadsColumns(env, ['Blocked']);
      await ncPatchLeads(env, deps, [{Id:Number(row.lead_id), Blocked:block?'Yes':'No', OptOut:block?'Yes':'No'}]);
      await insertEvent(env, row.lead_id, cid, block?`Contact blocked by ${chatsV2Agents(c).find(a=>a.email===acc.me)?.name||acc.me}`:`Contact unblocked by ${acc.me}`, {type:block?'blocked':'unblocked', by:acc.me}, {email:acc.me});
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'conv', lead_ids:[Number(row.lead_id)]});
      return json({ok:true, blocked:block});
    }
    if(path==='/chats/v2/email-transcript'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const to=String(body.to||'').trim();
      if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json({error:'Enter a valid email address'}, 400);
      const row=await convRow(env, body.lead_id);
      if(!row||Number(row.client_id)!==cid||!canSee(acc, row)) return json({error:'Conversation not found'}, 404);
      const {results}=await env.DB.prepare(`SELECT * FROM lead_messages WHERE lead_id=? AND kind<>'note' ORDER BY ts ASC, id ASC LIMIT 2000`).bind(Number(row.lead_id)).all();
      const business=String(c.client_name||c.business_name||'Team');
      const res=deps.sendEmail?await deps.sendEmail(env, to, `Chat transcript — ${row.name||row.phone}`, chatsV2TranscriptHtml(row, results||[], business)):{ok:false, error:'Not available'};
      return res.ok?json({ok:true}):json({error:res.error}, 502);
    }
    if(path==='/chats/v2/schedule'){
      if(method==='GET'){
        const row=await convRow(env, qp.lead_id);
        if(!row||Number(row.client_id)!==cid||!canSee(acc, row)) return json({error:'Conversation not found'}, 404);
        const {results}=await env.DB.prepare(`SELECT id, text, send_at, status, error, created_by FROM chat_scheduled WHERE lead_id=? AND status IN ('scheduled','failed') ORDER BY send_at LIMIT 20`).bind(Number(row.lead_id)).all();
        return json({items:results||[]});
      }
      if(method==='POST'){
        const body=await request.json().catch(()=>({}));
        const row=await convRow(env, body.lead_id);
        if(!row||Number(row.client_id)!==cid||!canSee(acc, row)) return json({error:'Conversation not found'}, 404);
        const at=new Date(body.send_at||'');
        if(isNaN(at)||at.getTime()<Date.now()+60e3) return json({error:'Pick a time at least a minute from now'}, 400);
        if(at.getTime()>Date.now()+30*86400e3) return json({error:'Schedule within the next 30 days'}, 400);
        const text=String(body.text||'').trim().slice(0,4000);
        if(!text) return json({error:'Nothing to send'}, 400);
        await env.DB.prepare(`INSERT INTO chat_scheduled (client_id, lead_id, text, send_at, created_by, created_at) VALUES (?,?,?,?,?,?)`).bind(cid, Number(row.lead_id), text, at.toISOString(), acc.me, new Date().toISOString()).run();
        return json({ok:true});
      }
      if(method==='DELETE'){
        await env.DB.prepare(`UPDATE chat_scheduled SET status='cancelled' WHERE id=? AND client_id=? AND status IN ('scheduled','failed')`).bind(Number(qp.id), cid).run();
        return json({ok:true});
      }
    }
    if(path==='/chats/v2/views'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const name=String(body.name||'').trim().slice(0,60);
      if(!name) return json({error:'Name the view'}, 400);
      chatsV2CompileFilter(body.filter, acc); // validates
      await env.DB.prepare(`INSERT INTO chat_views (client_id, owner_email, name, filter, shared, created_at) VALUES (?,?,?,?,?,?)`).bind(cid, acc.me, name, JSON.stringify(body.filter), body.shared?1:0, new Date().toISOString()).run();
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'});
      return json({ok:true});
    }
    if(path==='/chats/v2/views'&&method==='DELETE'){
      await env.DB.prepare(`DELETE FROM chat_views WHERE id=? AND client_id=? AND (owner_email=? OR ?=0)`).bind(Number(qp.id), cid, acc.me, acc.staff?1:0).run();
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'});
      return json({ok:true});
    }
    if(path==='/chats/v2/macros'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const name=String(body.name||'').trim().slice(0,60);
      const ops=(Array.isArray(body.ops)?body.ops:[]).filter(o=>ACT_OPS.includes(o?.op)&&!['mark_read','mark_unread'].includes(o.op)).slice(0,8).map(o=>({op:o.op, args:o.args&&typeof o.args==='object'?o.args:{}}));
      if(!name||!ops.length) return json({error:'Name the macro and add at least one step'}, 400);
      await env.DB.prepare(`INSERT INTO chat_macros (client_id, name, ops, created_by, created_at) VALUES (?,?,?,?,?)`).bind(cid, name, JSON.stringify(ops), acc.me, new Date().toISOString()).run();
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'});
      return json({ok:true});
    }
    if(path==='/chats/v2/macros'&&method==='DELETE'){
      await env.DB.prepare(`DELETE FROM chat_macros WHERE id=? AND client_id=?`).bind(Number(qp.id), cid).run();
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'});
      return json({ok:true});
    }
    if(path==='/chats/v2/canned'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const shortcut=String(body.shortcut||'').trim().replace(/^\//,'').replace(/\s+/g,'-').toLowerCase().slice(0,40);
      const text=String(body.body||'').trim().slice(0,4000);
      if(!shortcut||!text) return json({error:'Shortcut and message are both required'}, 400);
      await env.DB.prepare(`INSERT INTO canned_responses (client_id, shortcut, body, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(client_id, shortcut) DO UPDATE SET body=excluded.body, updated_at=excluded.updated_at`).bind(cid, shortcut, text, new Date().toISOString()).run();
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'});
      return json({ok:true});
    }
    if(path==='/chats/v2/canned'&&method==='DELETE'){
      await env.DB.prepare('DELETE FROM canned_responses WHERE client_id=? AND id=?').bind(cid, Number(qp.id)).run();
      if(deps.broadcast) await deps.broadcast(env, cid, {type:'cfg'});
      return json({ok:true});
    }
    if(path==='/chats/v2/rum'&&method==='POST'){
      const body=await request.json().catch(()=>({}));
      const marks=Object.fromEntries(Object.entries(body.marks||{}).filter(([k,v])=>/^[a-z-]{1,40}$/.test(k)&&Number.isFinite(Number(v))).slice(0,20).map(([k,v])=>[k, Math.round(Number(v))]));
      console.log(JSON.stringify({chats_rum:true, cid, mode:String(body.mode||'').slice(0,8), marks}));
      return json({ok:true});
    }
    return json({error:'Not found'}, 404);
  }catch(e){
    return json({error:e?.message||'Chats error'}, e?.status||500);
  }
}
