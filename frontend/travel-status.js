/* ── TRAVEL STATUS BOARD (travel workspace → 📌 Status Board) ─────────────────────────────────────
   Staff mark where each inquiry stands — First call done, Follow up pending (with a due date),
   Booking closed, Booking not done… The board shows a count per status, filters, and a row per
   inquiry with an inline status picker.
   Stored on the lead (NocoDB Leads, created on first use like every other optional lead column):
     TravelStatus        status key (TS_STATUSES below)
     TravelFollowUpAt    YYYY-MM-DD, or YYYY-MM-DDTHH:MM with a time, for follow_up_pending
     TravelStatusAt/By   when / who last changed it
     TravelStatusLog     JSON history, newest first: [{at, by, from, to, fu}] — Reports → 📌 Status Changes
   An inquiry with no status yet shows "New inquiry", or "First call done (auto)" once a call is in
   its CallLog — so the board is useful before anyone has marked anything.
   Linked to the lead's pipeline Stage both ways (tsStageFor / tsStatusOf): Booking closed, Ticket
   issued and Travelled mark the lead Won; Booking not done and Cancelled mark it Lost; picking an
   open status on a won/lost lead reopens it (to the pipeline stage of the same name when there is
   one). A lead marked Won / Lost anywhere else shows Booking closed / Booking not done (auto).
   Uses dashboard.html's globals: $id, esc, allLeads, ncPatch, CONFIG, ensureLeadsField, myEmail,
   getTeamMembers, sameEmail, seesAllLeads, parseCallLog, openDetail, showToast, TODAY,
   LEAD_CATEGORIES, serviceCategoryIcon, clientId.
   Bump the ?v= on its <script> tag in dashboard.html when changing this file — sw.js serves
   scripts cache-first. ── */

// Lead origin badge/colour (dashboard.html leadOriginBadge/leadOriginClass) and a phone that
// never shows an Instagram lead's internal "ig:<id>" key.
const tsOriginBadge=l=>typeof leadOriginBadge==='function'?leadOriginBadge(l):'';
const tsOriginClass=l=>typeof leadOriginClass==='function'?leadOriginClass(l):'';
const tsLeadName=l=>(typeof leadDisplayName==='function'?leadDisplayName(l):(l.Name||l.Phone))||'Inquiry';
const tsPhone=l=>String(l?.Phone||'').startsWith('ig:')?'Instagram':(l?.Phone||'');
// The inquiry's destination (dashboard.html leadDestination: the Destination field, else what
// Destination Staff Routing or the bot recorded) and its grouping key ("Goa, India" → "goa").
const tsDestination=l=>typeof leadDestination==='function'?leadDestination(l):String(l?.Destination||'').trim();
const tsDestKey=l=>typeof leadDestKey==='function'?leadDestKey(tsDestination(l)):tsDestination(l).toLowerCase();
const tsDestOn=()=>typeof travelLeadFieldsOn==='function'?travelLeadFieldsOn():true;

// [key, label, icon, colour group]. Order = the inquiry's usual journey. These are the defaults:
// each account can rename, re-icon, recolour, reorder and hide them, and add its own stages
// (⚙️ Customise stages — tsOpenStageEditor), saved in flow_json.travelStages. TS_STATUSES /
// TS_BY_KEY / TS_WON / TS_LOST below are filled from that by tsSyncStages(), in place, so every
// existing reader keeps working.
const TS_BASE_STATUSES=[
  ['new','New inquiry','🆕','gray'],
  ['first_call','First call done','📞','blue'],
  ['not_reachable','Not reachable','📵','amber'],
  ['quote_sent','Quote sent','📤','blue'],
  ['follow_up_pending','Follow up pending','⏰','amber'],
  ['follow_up_done','Follow up done','✅','blue'],
  ['negotiating','Negotiating','🤝','blue'],
  ['docs_pending','Documents pending','📄','amber'],
  ['payment_pending','Payment pending','💳','amber'],
  ['booking_closed','Booking closed','🎉','green'],
  ['ticket_issued','Ticket / voucher issued','🎫','green'],
  ['travelled','Travelled','🧳','green'],
  ['booking_not_done','Booking not done','❌','red'],
  ['cancelled','Cancelled','🚫','red'],
  ['lost','Lost','🥀','red'],
];
const TS_BASE_WON=new Set(['booking_closed','ticket_issued','travelled']);
const TS_BASE_LOST=new Set(['booking_not_done','cancelled','lost']);
// Stages the board relies on (the auto status of a new / called / won / lost inquiry, and the
// follow-up date step): they can be renamed and moved, never hidden.
// First call done / Not reachable / Lost are the Inbox's quick statuses too (chats-travel.js), and Lost is
// where 📨 Auto follow-up messages put an inquiry that never replied (travel-followup-auto.js).
const TS_LOCKED=new Set(['new','first_call','not_reachable','follow_up_pending','booking_closed','booking_not_done','lost']);
const TS_COLOURS=[['gray','Grey'],['blue','Blue'],['amber','Amber'],['green','Green'],['red','Red']];
// Visible stages, in the account's order. Each row also carries .outcome ('open'|'won'|'lost').
const TS_STATUSES=[];
// Every known stage, hidden ones included (a lead can still sit in a hidden stage).
const TS_BY_KEY={};
const TS_WON=new Set();
const TS_LOST=new Set();
let _tsStagesRaw=null;
function tsStageConfig(){
  try{ const f=JSON.parse(clientRecord?.flow_json||'{}'); return Array.isArray(f?.travelStages)?f.travelStages:null; }catch(e){ return null; }
}
// The account's full stage list as editable objects: [{key,label,icon,grp,outcome,hidden,base}].
const tsColor=c=>/^#[0-9a-f]{6}$/i.test(String(c?.color||''))?{color:c.color}:{};
function tsStageList(cfg){
  // KMC (custom_dashboard 'kmc') calls Booking closed "Confirmed"; the key stays booking_closed.
  const kmc=typeof clientRecord!=='undefined'&&clientRecord?.custom_dashboard==='kmc';
  const base=TS_BASE_STATUSES.map(([key,label,icon,grp])=>({key,label:kmc&&key==='booking_closed'?'Confirmed':label,icon,grp,outcome:TS_BASE_WON.has(key)?'won':TS_BASE_LOST.has(key)?'lost':'open',hidden:false,base:true}));
  if(!Array.isArray(cfg)) return base;
  const byBase=Object.fromEntries(base.map(b=>[b.key,b])), seen=new Set(), out=[];
  const grpOk=g=>TS_COLOURS.some(c=>c[0]===g);
  cfg.forEach(c=>{
    const key=String(c?.key||'');
    if(!key||seen.has(key)) return;
    const label=String(c.label||'').trim().slice(0,40), icon=String(c.icon||'').trim().slice(0,4);
    if(byBase[key]){
      const b=byBase[key];
      const own=label&&!(kmc&&key==='booking_closed'&&/^booking closed$/i.test(label))?label:'';
      out.push({...b, ...tsColor(c), label:own||b.label, icon:icon||b.icon, grp:grpOk(c.grp)?c.grp:b.grp, hidden:!TS_LOCKED.has(key)&&!!c.hidden});
    } else if(/^c_[a-z0-9_]{1,40}$/.test(key)&&label){
      out.push({key, label, ...tsColor(c), icon:icon||'📌', grp:grpOk(c.grp)?c.grp:'blue', outcome:['won','lost'].includes(c.outcome)?c.outcome:'open', hidden:!!c.hidden, base:false});
    } else return;
    seen.add(key);
  });
  // A default stage missing from a saved list (added in a later release) joins next to its neighbours.
  base.forEach((b,i)=>{ if(seen.has(b.key)) return;
    const prev=base.slice(0,i).reverse().find(p=>seen.has(p.key)); const at=prev?out.findIndex(o=>o.key===prev.key)+1:0;
    out.splice(at,0,b); seen.add(b.key); });
  return out;
}
// Refill TS_STATUSES / TS_BY_KEY / TS_WON / TS_LOST when the account's flow_json changed. Cheap:
// a string compare unless it did.
function tsSyncStages(force){
  const raw=(typeof clientRecord!=='undefined'&&clientRecord?.flow_json)||'';
  if(!force&&raw===_tsStagesRaw) return;
  _tsStagesRaw=raw;
  const list=tsStageList(tsStageConfig());
  TS_STATUSES.length=0; Object.keys(TS_BY_KEY).forEach(k=>delete TS_BY_KEY[k]); TS_WON.clear(); TS_LOST.clear();
  list.forEach(s=>{
    const row=[s.key,s.label,s.icon,s.grp]; row.outcome=s.outcome; row.hidden=s.hidden;
    TS_BY_KEY[s.key]=row;
    if(s.outcome==='won') TS_WON.add(s.key); else if(s.outcome==='lost') TS_LOST.add(s.key);
    if(!s.hidden) TS_STATUSES.push(row);
  });
}
tsSyncStages(true);
const tsStageWon=l=>l?.Stage==='won'||l?.Stage==='converted';
const tsStageLost=l=>l?.Stage==='lost';
// The pipeline Stage a travel status puts the lead in, or null to leave Stage as it is.
function tsStageFor(key, lead){
  if(TS_WON.has(key)) return tsStageWon(lead)?null:'won';
  if(TS_LOST.has(key)) return tsStageLost(lead)?null:'lost';
  let stages=[]; try{ stages=Object.keys((typeof getFlow==='function'?getFlow():{}).stages||{}); }catch(e){}
  if(stages.includes(key)) return lead?.Stage===key?null:key;
  return (tsStageWon(lead)||tsStageLost(lead))?'new':null;
}
const TS_FIELDS=['TravelStatus','TravelFollowUpAt','TravelStatusAt','TravelStatusBy',['TravelStatusLog','LongText'],'TravelLostReason'];
// Why a booking was lost — asked when an inquiry moves to Booking not done / Cancelled, stored on the
// lead (TravelLostReason) and in its status history; Reports → 📌 Status Changes counts them.
const TS_LOST_REASONS=['Price too high','Dates didn\'t work','Booked with a competitor','No response','Changed plans','Visa issue'];
// The usual next step from each open status — a swipe right on a phone card moves it there.
const TS_NEXT={new:'first_call', first_call:'quote_sent', not_reachable:'first_call', quote_sent:'negotiating', follow_up_pending:'follow_up_done',
  follow_up_done:'negotiating', negotiating:'payment_pending', docs_pending:'payment_pending', payment_pending:'booking_closed', booking_closed:'ticket_issued', ticket_issued:'travelled'};
// The next step for a stage: its usual one (TS_NEXT) while that is shown, else the next shown open
// stage after it in the account's order.
function tsNextOf(key){
  tsSyncStages();
  const n=TS_NEXT[key];
  if(n&&TS_BY_KEY[n]&&!TS_BY_KEY[n].hidden) return n;
  if(!TS_BY_KEY[key]||TS_BY_KEY[key].outcome!=='open') return n&&TS_BY_KEY[n]?n:undefined;
  const i=TS_STATUSES.findIndex(s=>s[0]===key);
  const after=TS_STATUSES.slice(i+1).find(s=>s.outcome==='open'&&s[0]!=='follow_up_pending');
  return after?after[0]:undefined;
}
const TS_LOG_MAX=200;
const TS_PAGE_SIZE=100;

let _tsFilter={status:'',owner:'',cat:'',dest:'',q:''};
let _tsShown=TS_PAGE_SIZE;
let _tsFieldsReady=false;

// The status an inquiry is shown with: what staff set, else derived from its calls.
function tsStatusOf(l){
  tsSyncStages();
  // The pipeline outcome wins: a lead marked Won / Lost elsewhere (Mark Won, kanban, the bot) never
  // keeps showing an open travel status.
  const k=TS_BY_KEY[l.TravelStatus]?l.TravelStatus:'';
  if(tsStageWon(l)&&!TS_WON.has(k)) return {key:'booking_closed', auto:true};
  if(tsStageLost(l)&&!TS_LOST.has(k)) return {key:'booking_not_done', auto:true};
  if(k) return {key:k, auto:false};
  let calls=[]; try{ calls=parseCallLog(l.CallLog); }catch(e){}
  return calls.length?{key:'first_call', auto:true}:{key:'new', auto:true};
}
function tsFollowUpState(l){
  if(l.TravelStatus!=='follow_up_pending'||!l.TravelFollowUpAt) return '';
  const d=String(l.TravelFollowUpAt).slice(0,10);
  if(d===TODAY){ const t=tsFuTime(l.TravelFollowUpAt); if(t&&t<tsNowHM()) return 'overdue'; }
  return d<TODAY?'overdue':d===TODAY?'today':'later';
}
// Follow-up time (HH:MM) when one was set — TravelFollowUpAt is "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM".
function tsFuTime(v){ const m=/T(\d{2}:\d{2})/.exec(String(v||'')); return m?m[1]:''; }
function tsNowHM(){ const d=new Date(); return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); }
function tsFmtTime(t){ if(!t) return ''; const [h,m]=t.split(':').map(Number); return `${(h%12)||12}:${String(m).padStart(2,'0')} ${h<12?'AM':'PM'}`; }
function tsFmtFu(v){ const t=tsFuTime(v); return tsFmtDate(v)+(t?' · '+tsFmtTime(t):''); }

function tsInjectStyle(){
  tsSyncStages();
  if($id('tsStyle')) return;
  const st=document.createElement('style'); st.id='tsStyle';
  st.textContent=`
.ts-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-bottom:14px}
.ts-tile{background:var(--card);border:1.5px solid var(--line);border-radius:12px;padding:10px 12px;cursor:pointer;text-align:left;font-family:inherit;color:inherit}
.ts-tile:hover{border-color:var(--accent)}
.ts-tile.on{border-color:var(--accent);background:var(--accent-soft)}
.ts-tile .n{font-family:var(--disp);font-size:24px;font-weight:700;line-height:1.1}
.ts-tile .l{font-size:11.5px;color:var(--muted);font-weight:600;margin-top:2px}
.ts-tile.amber .n{color:#B45309}.ts-tile.green .n{color:#047857}.ts-tile.red .n{color:#B91C1C}.ts-tile.blue .n{color:var(--accent-ink)}
.ts-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.ts-bar .form-input{max-width:220px;padding:8px 10px;font-size:13px}
.ts-tbl{width:100%;border-collapse:collapse;font-size:13px;min-width:820px}
.ts-tbl th{text-align:left;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);padding:8px 10px;border-bottom:1px solid var(--line)}
.ts-tbl td{padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
.ts-tbl tr:hover td{background:var(--accent-soft)}
.ts-tbl a{color:var(--ink);text-decoration:none}.ts-tbl a:hover{color:var(--accent-ink);text-decoration:underline}
.ts-sel{font:inherit;font-size:12.5px;padding:6px 8px;border-radius:8px;border:1.5px solid var(--line);background:var(--card);color:var(--ink);max-width:210px}
.ts-sel.gray{border-color:#CBD5E1}.ts-sel.blue{border-color:#7DD3FC}.ts-sel.amber{border-color:#FBBF24;background:#FFFBEB}.ts-sel.green{border-color:#34D399;background:#ECFDF5}.ts-sel.red{border-color:#F87171;background:#FEF2F2}
.ts-auto{font-size:10.5px;color:var(--muted);margin-left:4px}
.ts-date{font:inherit;font-size:12px;padding:5px 6px;border-radius:8px;border:1.5px solid var(--line);background:var(--card);color:var(--ink)}
.ts-due{font-size:10.5px;font-weight:700;border-radius:6px;padding:2px 6px;margin-left:4px}
.ts-due.overdue{background:#FEE2E2;color:#991B1B}.ts-due.today{background:#FEF3C7;color:#92400E}
.ts-meta{font-size:11px;color:var(--muted)}
.ts-empty{color:var(--muted);text-align:center;padding:24px;font-size:13px}
.ts-inline{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px}
.ts-sel-inline{min-height:34px}
.ts-cat{font:inherit;font-size:12.5px;padding:6px 8px;border-radius:8px;border:1.5px solid #CBD5E1;background:var(--card);color:var(--ink);max-width:210px;min-height:34px}
.ts-cat.set{border-color:var(--cat-bd,#7DD3FC);background:var(--cat-bg,var(--card));color:var(--cat-fg,var(--ink));font-weight:600}
.ts-catpill{-webkit-appearance:none;appearance:none;font:inherit;font-size:11.5px;font-weight:600;line-height:1.4;padding:2px 20px 2px 9px;border-radius:999px;border:1px dashed #CBD5E1;background:transparent;color:var(--muted);max-width:100%;cursor:pointer;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 10px) 55%,calc(100% - 6px) 55%;background-size:4px 4px;background-repeat:no-repeat;text-overflow:ellipsis}
.ts-catpill.set{border-style:solid;border-color:var(--cat-bd);background-color:var(--cat-bg);color:var(--cat-fg)}
.tsk-cat{margin-top:6px}
.tsk-kbbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 8px}
.tsk-kbbar select{font:inherit;font-size:12.5px;padding:6px 9px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:inherit}
@media (prefers-color-scheme:dark){.ts-cat.set,.ts-catpill.set{background-color:transparent;color:inherit}}
.ts-chip{display:inline-block;font-size:11.5px;font-weight:600;border-radius:999px;padding:3px 9px;white-space:nowrap;border:1px solid var(--line)}
.ts-chip.gray{background:#F1F5F9;color:#475569}.ts-chip.blue{background:#E0F2FE;color:#075985}.ts-chip.amber{background:#FEF3C7;color:#92400E}.ts-chip.green{background:#DCFCE7;color:#166534}.ts-chip.red{background:#FEE2E2;color:#991B1B}
.ts-rpt-tbl{width:100%;min-width:720px}
/* ── Status Board v2: group cards, one status-chip row, rows that become cards on a phone,
   and a status picker (popover on PC, bottom sheet on a phone). Colour tokens follow dark mode. */
#pageTvstatus,.tsb-sheet,#kanbanWrap.tsk-host,#modalTsStages{--tsg-bg:#F1F5F9;--tsg-fg:#475569;--tsg-bd:#CBD5E1;--tsb-bg:#E0F2FE;--tsb-fg:#075985;--tsb-bd:#7DD3FC;
  --tsa-bg:#FEF3C7;--tsa-fg:#92400E;--tsa-bd:#FBBF24;--tsn-bg:#DCFCE7;--tsn-fg:#166534;--tsn-bd:#34D399;--tsr-bg:#FEE2E2;--tsr-fg:#991B1B;--tsr-bd:#F87171}
html.dark #pageTvstatus,html.dark .tsb-sheet,html.dark #kanbanWrap.tsk-host,html.dark #modalTsStages{--tsg-bg:#1E293B;--tsg-fg:#CBD5E1;--tsg-bd:#334155;--tsb-bg:#0C2A3F;--tsb-fg:#7DD3FC;--tsb-bd:#0369A1;
  --tsa-bg:#3A2A12;--tsa-fg:#FCD34D;--tsa-bd:#B45309;--tsn-bg:#0F2E22;--tsn-fg:#6EE7B7;--tsn-bd:#047857;--tsr-bg:#3B1416;--tsr-fg:#FCA5A5;--tsr-bd:#B91C1C}
@media(prefers-color-scheme:dark){html:not(.light):not(.dark) #pageTvstatus,html:not(.light):not(.dark) .tsb-sheet,html:not(.light):not(.dark) #kanbanWrap.tsk-host,html:not(.light):not(.dark) #modalTsStages{--tsg-bg:#1E293B;--tsg-fg:#CBD5E1;--tsg-bd:#334155;--tsb-bg:#0C2A3F;--tsb-fg:#7DD3FC;--tsb-bd:#0369A1;
  --tsa-bg:#3A2A12;--tsa-fg:#FCD34D;--tsa-bd:#B45309;--tsn-bg:#0F2E22;--tsn-fg:#6EE7B7;--tsn-bd:#047857;--tsr-bg:#3B1416;--tsr-fg:#FCA5A5;--tsr-bd:#B91C1C}}
.tsb-c-gray{--c-bg:var(--tsg-bg);--c-fg:var(--tsg-fg);--c-bd:var(--tsg-bd)}.tsb-c-blue{--c-bg:var(--tsb-bg);--c-fg:var(--tsb-fg);--c-bd:var(--tsb-bd)}
.tsb-c-amber{--c-bg:var(--tsa-bg);--c-fg:var(--tsa-fg);--c-bd:var(--tsa-bd)}.tsb-c-green{--c-bg:var(--tsn-bg);--c-fg:var(--tsn-fg);--c-bd:var(--tsn-bd)}.tsb-c-red{--c-bg:var(--tsr-bg);--c-fg:var(--tsr-fg);--c-bd:var(--tsr-bd)}
.tsb-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.tsb-head h2{font-family:var(--disp);font-size:20px;margin:0;line-height:1.2}
.tsb-sub{font-size:12.5px;color:var(--muted);margin-top:3px}
.tsb-search{position:relative;flex:1;max-width:340px;min-width:200px}
.tsb-search input{width:100%;box-sizing:border-box;font:inherit;font-size:14px;padding:10px 12px 10px 34px;border-radius:10px;border:1.5px solid var(--line);background:var(--card);color:var(--ink)}
.tsb-search input:focus{outline:none;border-color:var(--accent)}
.tsb-search span{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--muted);pointer-events:none}
.tsb-groups{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:12px}
.tsb-group{display:flex;flex-direction:column;align-items:flex-start;gap:2px;text-align:left;font:inherit;color:inherit;cursor:pointer;background:var(--card);border:1.5px solid var(--line);border-radius:12px;padding:11px 13px;transition:border-color .15s,box-shadow .15s}
.tsb-group:hover{border-color:var(--c-bd,var(--accent))}
.tsb-group.on{border-color:var(--c-bd,var(--accent));background:var(--c-bg,var(--accent-soft));box-shadow:0 0 0 2px var(--c-bd,var(--accent)) inset}
.tsb-group .n{font-family:var(--disp);font-size:24px;font-weight:700;line-height:1.1;color:var(--c-fg,var(--ink))}
.tsb-group .l{font-size:12px;font-weight:600;color:var(--muted)}
.tsb-group.alert .n{color:var(--tsr-fg)}
.tsb-chips{display:flex;gap:6px;overflow-x:auto;padding:2px 2px 8px;margin-bottom:6px;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
.tsb-chip{flex:none;display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:12.5px;font-weight:600;white-space:nowrap;cursor:pointer;border-radius:999px;padding:6px 11px;border:1.5px solid var(--line);background:var(--card);color:var(--ink)}
.tsb-chip .c{font-size:11px;font-weight:700;border-radius:999px;padding:1px 7px;background:var(--c-bg,var(--tsg-bg));color:var(--c-fg,var(--tsg-fg))}
.tsb-chip.on{background:var(--c-bg,var(--accent-soft));border-color:var(--c-bd,var(--accent));color:var(--c-fg,var(--ink))}
.tsb-chip.on .c{background:var(--card)}
.tsb-chip.zero{opacity:.55}
.tsb-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.tsb-bar select{font:inherit;font-size:13px;padding:8px 10px;border-radius:10px;border:1.5px solid var(--line);background:var(--card);color:var(--ink);min-height:38px}
.tsb-bar .ts-meta{margin-left:auto}
.tsb-clear{font:inherit;font-size:12.5px;background:none;border:none;color:var(--accent-ink);cursor:pointer;text-decoration:underline;padding:6px}
.tsb-list{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.tsb-cols,.tsb-row{display:grid;grid-template-columns:minmax(190px,2.2fr) minmax(130px,1.1fr) var(--tsb-staff,minmax(100px,.9fr)) minmax(170px,1.3fr) minmax(120px,1fr) minmax(90px,.8fr) 76px;gap:12px;align-items:center;padding:10px 14px}
.tsb-list.nostaff .tsb-cols,.tsb-list.nostaff .tsb-row{grid-template-columns:minmax(190px,2.2fr) minmax(130px,1.1fr) minmax(170px,1.3fr) minmax(120px,1fr) minmax(90px,.8fr) 76px}
.tsb-cols{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);border-bottom:1px solid var(--line);padding-top:9px;padding-bottom:9px}
.tsb-row{border-bottom:1px solid var(--line);font-size:13px;border-left:3px solid var(--c-bd,transparent)}
.tsb-row:last-child{border-bottom:none}
.tsb-row:hover{background:var(--accent-soft)}
.tsb-who{display:flex;gap:10px;align-items:center;min-width:0;cursor:pointer}
.tsb-av{flex:none;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:700;background:var(--c-bg);color:var(--c-fg)}
.tsb-who b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tsb-who .ts-meta{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tsb-who>div{min-width:0}
.tsb-pill{display:inline-flex;align-items:center;gap:6px;max-width:100%;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;border-radius:999px;padding:6px 10px 6px 11px;border:1.5px solid var(--c-bd);background:var(--c-bg);color:var(--c-fg);min-height:34px}
.tsb-pill .t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tsb-pill .car{opacity:.7;font-size:10px}
.tsb-pill:focus-visible,.tsb-chip:focus-visible,.tsb-group:focus-visible,.tsb-opt:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.tsb-fu{font:inherit;font-size:12px;font-weight:600;cursor:pointer;border-radius:8px;padding:5px 9px;border:1.5px dashed var(--line);background:none;color:var(--ink);white-space:nowrap}
.tsb-fu.overdue{border:1.5px solid var(--tsr-bd);background:var(--tsr-bg);color:var(--tsr-fg)}
.tsb-fu.today{border:1.5px solid var(--tsa-bd);background:var(--tsa-bg);color:var(--tsa-fg)}
.tsb-acts{display:flex;gap:6px;justify-content:flex-end}
.tsb-row .ts-cat{width:100%;max-width:100%;min-height:34px;box-sizing:border-box}
.tsb-row>div{min-width:0}
.tsb-row .staff{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tsb-pill .t{flex:1;text-align:left}
.tsb-ic{width:32px;height:32px;display:grid;place-items:center;border-radius:9px;border:1px solid var(--line);background:var(--card);color:var(--ink);text-decoration:none;font-size:15px;cursor:pointer}
.tsb-ic:hover{border-color:var(--accent)}
.tsb-lbl{display:none}
.tsb-more{text-align:center;padding:12px}
.tsb-empty{color:var(--muted);text-align:center;padding:36px 16px;font-size:13.5px}
.tsb-empty b{display:block;font-size:28px;margin-bottom:6px}
/* Picker */
.tsb-back{position:fixed;inset:0;z-index:1200;background:transparent}
.tsb-sheet{position:fixed;z-index:1201;background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow-md,0 8px 30px rgba(0,0,0,.18));width:300px;max-height:min(70vh,520px);overflow:auto;padding:8px}
.tsb-sheet.list{width:480px}
.tsb-cols2{display:grid;grid-template-columns:1fr 1fr;gap:4px}
.tsb-sheet h4{font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:8px 8px 4px}
.tsb-sheet .grab,.tsb-sheet .ttl{display:none}
.tsb-opt{display:flex;align-items:center;gap:10px;width:100%;text-align:left;font:inherit;font-size:13.5px;cursor:pointer;border:none;background:none;color:var(--ink);border-radius:9px;padding:8px 9px}
.tsb-opt:hover{background:var(--accent-soft)}
.tsb-opt .dot{width:10px;height:10px;border-radius:50%;background:var(--c-bd);flex:none}
.tsb-opt .ck{margin-left:auto;color:var(--accent);font-weight:700}
.tsb-opt.cur{background:var(--c-bg);color:var(--c-fg);font-weight:600}
.tsb-dates{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:6px}
.tsb-dates button{font:inherit;font-size:13px;font-weight:600;cursor:pointer;border-radius:10px;padding:10px;border:1.5px solid var(--line);background:var(--card);color:var(--ink)}
.tsb-dates button:hover{border-color:var(--accent)}
.tsb-dates small{display:block;font-weight:500;color:var(--muted);font-size:11px;margin-top:2px}
.tsb-custom{display:flex;gap:8px;padding:6px}
.tsb-custom input{flex:1;font:inherit;font-size:14px;padding:9px;border-radius:10px;border:1.5px solid var(--line);background:var(--card);color:var(--ink)}
.tsb-custom button{font:inherit;font-weight:600;border:none;border-radius:10px;padding:0 14px;background:var(--accent);color:#fff;cursor:pointer}
.tsb-backlink{font:inherit;font-size:12.5px;background:none;border:none;color:var(--accent-ink);cursor:pointer;padding:6px 8px}
.tsb-tools{display:flex;gap:10px;align-items:center;flex:1;justify-content:flex-end;flex-wrap:wrap}
.tsb-seg{display:inline-flex;border:1.5px solid var(--line);border-radius:10px;overflow:hidden;background:var(--card);flex:none}
.tsb-seg button{font:inherit;font-size:13px;font-weight:600;border:none;background:none;color:var(--muted);padding:9px 14px;cursor:pointer;min-height:40px}
.tsb-seg button.on{background:var(--accent);color:#fff}
.tsb-preset{font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;border-radius:999px;padding:8px 12px;border:1.5px solid var(--line);background:var(--card);color:var(--ink);min-height:38px}
.tsb-short{display:none}
.tsb-preset:hover{border-color:var(--accent)}.tsb-preset.on{border-color:var(--accent);color:var(--accent-ink);background:var(--accent-soft)}
.tsb-ck{width:17px;height:17px;flex:none;accent-color:var(--accent);cursor:pointer;margin:0}
.tsb-ckh{display:flex;align-items:center;gap:10px}
.tsb-row.picked{background:var(--accent-soft)}
.tsb-why{display:block;margin-top:3px;font-size:11px}
.tsb-hint{font-size:12px;color:var(--muted);text-align:center;padding:10px 4px}
.tsb-bulk{position:fixed;left:50%;transform:translateX(-50%);bottom:20px;z-index:900;display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:var(--ink);color:var(--card);padding:8px 8px 8px 16px;border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.25);max-width:calc(100vw - 24px);box-sizing:border-box}
.tsb-bulk b{font-size:13.5px;margin-right:4px}
.tsb-bbtn,.tsb-bsel{font:inherit;font-size:13px;font-weight:600;border-radius:10px;padding:8px 12px;border:none;background:var(--card);color:var(--ink);cursor:pointer;min-height:38px}
.tsb-bx{font:inherit;border:none;background:none;color:var(--card);font-size:16px;cursor:pointer;padding:6px 10px}
.tsb-badge{display:inline-block;min-width:18px;box-sizing:border-box;margin-left:6px;padding:1px 6px;border-radius:999px;background:#DC2626;color:#fff;font-size:10.5px;font-weight:700;line-height:16px;text-align:center;vertical-align:middle}
.more-item .tsb-badge{position:absolute;top:6px;right:10px;margin:0}
.tsb-dot{position:absolute;top:6px;right:22px;width:8px;height:8px;border-radius:50%;background:#DC2626}
.tsb-reasons .tsb-opt{font-size:13.5px}
.tsb-bulkttl{margin-top:2px}
/* Swipe hint behind a phone card */
.tsb-row{position:relative}
.tsb-row.sw-right,.tsb-row.sw-left{box-shadow:0 0 0 2px var(--c-bd)}
.tsb-row[data-swipe]:not([data-swipe=""])::after{content:attr(data-swipe);position:absolute;top:-11px;padding:2px 10px;border-radius:999px;font-size:11.5px;font-weight:700;background:var(--ink);color:var(--card);pointer-events:none}
.tsb-row.sw-right::after{left:12px}.tsb-row.sw-left::after{right:12px}
/* ▦ Board (kanban) */
.tsk-wrap{display:flex;gap:14px;overflow-x:auto;padding:4px 2px 16px;align-items:flex-start;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch;scrollbar-width:thin}
.tsk-col{flex:0 0 280px;background:color-mix(in srgb,var(--c-bg) 28%,var(--bg,#F8FAFC));border:1px solid color-mix(in srgb,var(--c-bd) 35%,var(--line));border-radius:16px;display:flex;flex-direction:column;max-height:calc(100vh - 290px);min-height:180px;scroll-snap-align:start;transition:box-shadow .18s,background .18s,flex-basis .2s;position:relative;overflow:hidden}
.tsk-col::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:var(--c-bd)}
.tsk-col.over{box-shadow:0 0 0 2px var(--c-bd),0 10px 28px rgba(15,23,42,.12);background:color-mix(in srgb,var(--c-bg) 70%,var(--card))}
.tsk-col.hiddenstage{opacity:.8;border-style:dashed}
.tsk-hd{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:14px 14px 8px;font-size:13px;font-weight:700;color:var(--ink);position:sticky;top:0;z-index:1;background:inherit}
.tsk-ttl{display:flex;align-items:center;gap:8px;min-width:0}
.tsk-ico{flex:none;width:28px;height:28px;border-radius:9px;display:grid;place-items:center;font-size:14px;background:var(--c-bg);box-shadow:inset 0 0 0 1px var(--c-bd)}
.tsk-lbl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.005em}
.tsk-tag{flex:none;font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;border-radius:6px;padding:2px 6px;background:var(--c-bg);color:var(--c-fg)}
.tsk-ct{flex:none;min-width:24px;text-align:center;font-size:11.5px;font-weight:700;border-radius:999px;padding:3px 9px;background:var(--card);color:var(--c-fg);border:1px solid color-mix(in srgb,var(--c-bd) 60%,var(--line))}
.tsk-prog{height:4px;margin:0 14px 10px;border-radius:4px;background:color-mix(in srgb,var(--c-bd) 22%,transparent);overflow:hidden}
.tsk-prog i{display:block;height:100%;background:var(--c-bd);border-radius:4px;min-width:0;transition:width .3s}
.tsk-cards{display:flex;flex-direction:column;gap:10px;padding:2px 10px 12px;overflow-y:auto;min-height:70px;scrollbar-width:thin}
.tsk-empty{display:flex;flex-direction:column;align-items:center;gap:4px;font-size:12px;color:var(--muted);text-align:center;padding:22px 8px;border:1.5px dashed color-mix(in srgb,var(--c-bd) 55%,var(--line));border-radius:12px;background:color-mix(in srgb,var(--card) 55%,transparent)}
.tsk-empty span{font-size:17px;opacity:.6}
.tsk-card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:11px 12px;font-size:12.5px;cursor:grab;box-shadow:0 1px 2px rgba(15,23,42,.05),0 1px 1px rgba(15,23,42,.03);transition:box-shadow .16s,transform .16s,border-color .16s;position:relative}
.tsk-card:hover{border-color:color-mix(in srgb,var(--c-bd) 70%,var(--line));box-shadow:0 8px 22px rgba(15,23,42,.10);transform:translateY(-2px)}
.tsk-card:active{cursor:grabbing}
.tsk-card.dragging{opacity:.5;transform:rotate(1.5deg) scale(.98)}
.tsk-top{display:flex;gap:10px;align-items:center;cursor:pointer;min-width:0}
.tsk-top>div{min-width:0}.tsk-top b{display:block;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.005em}
.tsk-ph{font-variant-numeric:tabular-nums}
.tsk-card .tsb-av{width:34px;height:34px;font-size:12px;border-radius:11px;box-shadow:inset 0 0 0 1px var(--c-bd)}
.tsk-cat{margin-top:9px}
.tsk-meta{margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tsk-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px;padding-top:9px;border-top:1px solid var(--line)}
.tsk-foot .tsb-fu{padding:3px 7px;font-size:11px}
.tsk-owner{margin-left:auto;max-width:130px;display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tsk-oav{flex:none;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font-size:8.5px;font-weight:700;background:var(--accent-soft);color:var(--accent-ink)}
.tsk-move{font:inherit;font-size:13px;line-height:1;width:28px;height:28px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--muted);cursor:pointer;flex:none;transition:background .15s,border-color .15s,color .15s}
.tsk-move:hover{border-color:var(--line);background:var(--accent-soft);color:var(--accent-ink)}
.tsk-more{font:inherit;font-size:12px;font-weight:600;border:1px dashed var(--line);border-radius:10px;background:var(--card);color:var(--accent-ink);cursor:pointer;padding:8px}
.tsk-note{margin:0 2px 10px}
/* Folded (empty) stage: a slim vertical strip that still takes drops. */
.tsk-col.folded{flex:0 0 52px;min-height:260px;cursor:default}
.tsk-col.folded .tsk-hd{flex-direction:column;justify-content:flex-start;padding:14px 0;gap:10px;height:100%}
.tsk-col.folded .tsk-ttl{flex-direction:column;gap:10px}
.tsk-col.folded .tsk-lbl{writing-mode:vertical-rl;transform:rotate(180deg);font-size:12px;color:var(--muted);max-height:190px}
.tsk-col.folded .tsk-tag{display:none}
.tsk-col.folded .tsk-ct{order:-1;background:transparent;border-color:transparent;color:var(--muted)}
/* Compact cards */
.tsk-wrap.compact .tsk-col:not(.folded){flex-basis:240px}
.tsk-wrap.compact .tsk-card{padding:8px 10px}
.tsk-wrap.compact .tsk-card .tsb-av{width:26px;height:26px;font-size:10px;border-radius:8px}
.tsk-wrap.compact .tsk-top b{font-size:12.5px}
.tsk-wrap.compact .tsk-cat,.tsk-wrap.compact .tsk-meta{margin-top:5px}
.tsk-wrap.compact .tsk-foot{margin-top:6px;padding-top:6px}
.tsk-wrap.compact .tsk-cards{gap:7px}
/* Toolbar */
.tsk-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:4px 0 10px;padding:10px 12px;background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.tsk-stats{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.tsk-stat{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted);padding:5px 10px;border-radius:999px;background:var(--bg,#F8FAFC);border:1px solid var(--line)}
.tsk-stat b{color:var(--ink);font-size:13px;font-variant-numeric:tabular-nums}
.tsk-stat i{width:8px;height:8px;border-radius:50%;background:var(--tsb-bd)}
.tsk-stat.won i{background:var(--tsn-bd)}.tsk-stat.lost i{background:var(--tsr-bd)}
.tsk-acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tsk-btn,.tsk-sel{font:inherit;font-size:12.5px;font-weight:600;display:inline-flex;align-items:center;gap:6px;border-radius:10px;padding:7px 12px;min-height:36px;box-sizing:border-box;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer;text-decoration:none;white-space:nowrap}
.tsk-sel{font-weight:500;max-width:240px}
.tsk-btn:hover,.tsk-sel:hover{border-color:var(--accent)}
.tsk-btn.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent-ink)}
.tsk-btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.tsk-btn.primary:hover{filter:brightness(1.07)}
/* ⚙️ Stage editor */
.tse-list{display:flex;flex-direction:column;gap:6px;max-height:52vh;overflow:auto;padding:2px}
.tse-row{display:grid;grid-template-columns:22px 30px 46px minmax(0,1fr) 112px 92px;gap:6px;align-items:center;padding:6px 8px;border:1px solid var(--line);border-left:4px solid var(--c-bd);border-radius:10px;background:var(--card)}
.tse-row.off{opacity:.55}
.tse-row.drag{opacity:.4}
.tse-row.dropbefore{box-shadow:0 -2px 0 var(--accent)}
.tse-grip{cursor:grab;color:var(--muted);text-align:center;user-select:none;font-size:14px}
.tse-arrows{display:flex;flex-direction:column}
.tse-arrows button,.tse-ic{font:inherit;font-size:11px;line-height:1;border:none;background:none;color:var(--muted);cursor:pointer;padding:2px 4px;border-radius:6px}
.tse-arrows button:disabled{opacity:.3;cursor:default}
.tse-ic{font-size:15px;padding:6px}
.tse-ic:hover,.tse-arrows button:not(:disabled):hover{background:var(--accent-soft);color:var(--ink)}
.tse-row input,.tse-row select,.tse-add input,.tse-add select{font:inherit;font-size:13px;padding:7px 8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);min-width:0;box-sizing:border-box;width:100%}
.tse-row input.emo{text-align:center;padding:7px 2px}
.tse-sw{display:flex;gap:4px}
.tse-sw button{width:18px;height:18px;border-radius:50%;border:2px solid transparent;cursor:pointer;padding:0;background:var(--c-bd)}
.tse-sw button.on{border-color:var(--ink)}
.tse-end{display:flex;align-items:center;gap:2px;justify-content:flex-end}
.tse-out{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;border-radius:6px;padding:2px 6px;background:var(--c-bg);color:var(--c-fg);white-space:nowrap}
.tse-add{display:grid;grid-template-columns:52px minmax(0,1fr) 110px auto;gap:6px;margin-top:12px}
.tse-help{font-size:12px;color:var(--muted);margin:0 0 12px;line-height:1.5}
.tse-err{color:#B23A2E;font-size:12px;margin-top:8px;min-height:14px}
@media(max-width:767px){.tse-row{grid-template-columns:30px 40px minmax(0,1fr) auto}.tse-grip,.tse-sw{display:none}.tse-add{grid-template-columns:48px minmax(0,1fr)}.tse-add select,.tse-add button{grid-column:span 1}}
#kanbanWrap.tsk-host{display:block;min-height:0}
@media(max-width:1023px){.tsb-groups{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:767px){
  .tsb-head h2{font-size:18px}.tsb-search{max-width:none;min-width:100%}
  .tsb-search input{font-size:16px}
  .tsb-groups{display:flex;overflow-x:auto;gap:8px;padding-bottom:4px;-webkit-overflow-scrolling:touch;scrollbar-width:none}
  .tsb-groups::-webkit-scrollbar,.tsb-chips::-webkit-scrollbar{display:none}
  .tsb-group{flex:none;min-width:92px;padding:9px 12px}.tsb-group .n{font-size:20px}.tsb-group .l{font-size:11px;white-space:nowrap}
  .tsb-chip{padding:8px 12px;font-size:13px}
  .tsb-bar select{flex:1;min-width:0;font-size:15px;min-height:42px}.tsb-bar .ts-meta{width:100%;margin-left:0}
  .tsb-list{background:none;border:none;border-radius:0;overflow:visible;display:flex;flex-direction:column;gap:10px}
  .tsb-cols{display:none}
  .tsb-row,.tsb-list.nostaff .tsb-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:12px;border:1px solid var(--line);border-left:4px solid var(--c-bd);border-radius:12px;background:var(--card)}
  .tsb-row:hover{background:var(--card)}
  .tsb-row>.who{order:1;flex:1 1 0;min-width:0}.tsb-row>.acts{order:2}
  .tsb-row>.st{order:3;flex:1 1 100%}
  .tsb-row>.svc{order:4;flex:1 1 150px}.tsb-row>.fu{order:5;flex:0 1 auto}
  .tsb-row>.staff{order:6;flex:1 1 auto}.tsb-row>.upd{order:7;margin-left:auto;text-align:right}
  .tsb-row .ts-cat{font-size:15px;min-height:40px}
  .tsb-row>.fu:has(>.ts-meta){display:none}
  .tsb-pill{width:100%;font-size:15px;min-height:46px;padding:8px 14px;border-radius:12px;gap:10px}
  .tsb-fu{min-height:40px}
  .tsb-ic{width:40px;height:40px;font-size:17px;border-radius:11px}
  .tsb-fu{font-size:13px;padding:8px 10px}
  .tsb-lbl{display:inline;color:var(--muted);font-size:11px;font-weight:600;margin-right:4px}
  .tsb-back{background:rgba(0,0,0,.4)}
  .tsb-sheet{left:0!important;right:0;top:auto!important;bottom:0;width:auto;max-height:82vh;border-radius:18px 18px 0 0;padding:6px 12px calc(14px + env(safe-area-inset-bottom));border-bottom:none}
  .tsb-sheet.list{width:auto}.tsb-cols2{display:block}
  .tsb-sheet .grab{display:block;width:40px;height:4px;border-radius:4px;background:var(--line);margin:6px auto 4px}
  .tsb-sheet .ttl{display:block;font-weight:700;font-size:15px;padding:6px 8px 2px}
  .tsb-opt{font-size:15.5px;padding:12px 10px;min-height:46px}
  .tsb-dates button{padding:13px 10px;font-size:14.5px}
  .tsb-head{flex-direction:column;align-items:stretch}
  .tsb-tools{width:100%;flex-direction:column;align-items:stretch;gap:10px}.tsb-seg{width:100%}.tsb-seg button{flex:1;min-height:42px}
  .tsb-bar select{flex:1 1 calc(50% - 4px)}
  .tsb-preset{flex:1 1 0;min-width:0;min-height:40px;font-size:12.5px;padding:8px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tsb-full{display:none}.tsb-short{display:inline}
  .tsb-row .tsb-ck{width:22px;height:22px}
  .tsb-bulk{bottom:calc(var(--nav,60px) + 12px);left:12px;right:12px;transform:none;justify-content:space-between}
  .tsb-bulk .tsb-bbtn,.tsb-bulk .tsb-bsel{flex:1;min-height:42px;font-size:14px}
  .tsk-col,.tsk-col.folded,.tsk-wrap.compact .tsk-col:not(.folded){flex:0 0 82vw;max-height:none;min-height:140px}
  .tsk-col.folded .tsk-hd{flex-direction:row;justify-content:space-between;padding:14px;height:auto}.tsk-col.folded .tsk-ttl{flex-direction:row}
  .tsk-col.folded .tsk-lbl{writing-mode:horizontal-tb;transform:none;font-size:13px;color:var(--ink)}
  .tsk-card{font-size:14px;padding:11px 12px}.tsk-move{width:38px;height:38px;font-size:17px;border-color:var(--line)}
  .tsk-toolbar{padding:10px}.tsk-acts{width:100%}.tsk-acts>*{flex:1 1 auto;justify-content:center}.tsk-sel{max-width:none;width:100%}
  .tsk-cards{overflow:visible}
}
@media(max-width:767px){.ts-cat{width:100%;max-width:none;font-size:16px;min-height:42px}.ts-sel-inline{width:100%;max-width:none;font-size:16px;min-height:42px;padding:6px 2px 6px 6px;letter-spacing:-.2px}.ts-inline .ts-due{margin-left:0}}
`;
  document.head.appendChild(st);
}

function tsEnsurePage(){
  if($id('pageTvstatus')) return;
  const d=document.createElement('div'); d.className='page hidden'; d.id='pageTvstatus';
  d.innerHTML='<div class="page-pad" id="tsBody"></div>';
  $id('pages')?.appendChild(d);
}

function tsOwnerName(email){
  if(!email) return 'Unassigned';
  if(email==='auto') return '🤖 Auto';
  const m=getTeamMembers().find(x=>sameEmail(x.email,email));
  return m?.name||email;
}
function tsAgo(iso){
  if(!iso) return '';
  const m=Math.floor((Date.now()-new Date(iso).getTime())/60000);
  if(m<1) return 'just now'; if(m<60) return m+'m ago';
  const h=Math.floor(m/60); if(h<24) return h+'h ago';
  return Math.floor(h/24)+'d ago';
}

function tsFiltered(){
  const q=_tsFilter.q.trim().toLowerCase();
  return (typeof allLeads!=='undefined'?allLeads:[]).filter(l=>{
    if(_tsFilter.status){
      if(_tsFilter.status==='__overdue'){ if(tsFollowUpState(l)!=='overdue'&&tsFollowUpState(l)!=='today') return false; }
      else if(['__open','__won','__lost'].includes(_tsFilter.status)){ if(tsGroupOf(tsStatusOf(l).key)!==_tsFilter.status.slice(2)) return false; }
      else if(tsStatusOf(l).key!==_tsFilter.status) return false;
    }
    if(_tsFilter.owner==='__none'){ if(String(l.Owner||'').trim()) return false; }
    else if(_tsFilter.owner && !sameEmail(l.Owner,_tsFilter.owner)) return false;
    if(_tsFilter.cat && l.ServiceCategory!==_tsFilter.cat) return false;
    if(_tsFilter.dest){ const k=tsDestKey(l); if(_tsFilter.dest==='__none'?k:k!==_tsFilter.dest) return false; }
    if(typeof tcMatch==='function' && !tcMatch(l)) return false; // 📲 Travel CRM filters (travel-crm.js)
    if(q && ![l.Name,l.Phone,tsDestination(l),l.LeadRef].some(v=>String(v||'').toLowerCase().includes(q))) return false;
    return true;
  });
}
// Follow-ups that are due come first, then most recently changed / arrived.
function tsSort(list){
  const rank={overdue:0,today:1,later:2,'':3};
  return list.sort((a,b)=>(rank[tsFollowUpState(a)]-rank[tsFollowUpState(b)])
    ||String(b.TravelStatusAt||b.Date||'').localeCompare(String(a.TravelStatusAt||a.Date||'')));
}

// Group of a status for the summary cards: open / won / lost.
const tsGroupOf=key=>TS_WON.has(key)?'won':TS_LOST.has(key)?'lost':'open';
const TS_GROUPS=[['','All','📋','blue'],['__overdue','Follow-ups due','🔔','red'],['__open','In progress','⏳','blue'],['__won','Won','🎉','green'],['__lost','Lost','❌','red']];
function tsInitials(l){ const n=String(tsLeadName(l)||'?').trim().split(/\s+/); return ((n[0]||'?')[0]+(n[1]?.[0]||'')).toUpperCase(); }
function tsFmtDate(d){ try{ return new Date(String(d).slice(0,10)+'T00:00:00').toLocaleDateString([], {day:'numeric', month:'short'}); }catch(e){ return String(d||''); } }
const tsIsPhone=()=>window.matchMedia('(max-width:767px)').matches;
let _tsPickerOpen=false, _tsRenderPending=false;
let _tsView='list';           // 'list' | 'board' (kanban) | 'cal' (📅 follow-up calendar)
let _tsPicked=new Set();      // bulk selection (lead Ids)
let _tsPrefsLoaded=false;

/* ── Saved default view: each person keeps their own filters + List/Board choice on this device ── */
const tsPrefKey=()=>`lv_tsb_${typeof clientId!=='undefined'?clientId:''}_${String(typeof myEmail!=='undefined'?myEmail:'').toLowerCase()}`;
function tsReadPref(){ try{ return JSON.parse(localStorage.getItem(tsPrefKey())||'null'); }catch(e){ return null; } }
function tsLoadPrefs(){
  if(_tsPrefsLoaded) return; _tsPrefsLoaded=true;
  const p=tsReadPref(); if(!p) return;
  if(p.view==='board'||p.view==='list'||p.view==='cal') _tsView=p.view;
  if(p.filter&&typeof p.filter==='object') _tsFilter={status:'',owner:'',cat:'',dest:'',q:'',...p.filter,q:''};
}
function tsSaveDefault(){
  try{ localStorage.setItem(tsPrefKey(), JSON.stringify({view:_tsView, filter:{status:_tsFilter.status, owner:_tsFilter.owner, cat:_tsFilter.cat, dest:_tsFilter.dest}})); }catch(e){}
  if(typeof showToast==='function') showToast('⭐ Saved as your default view');
  renderTravelStatus();
}
function tsIsDefault(){ const p=tsReadPref(); return !!p&&p.view===_tsView&&(p.filter?.status||'')===_tsFilter.status&&(p.filter?.owner||'')===_tsFilter.owner&&(p.filter?.cat||'')===_tsFilter.cat&&(p.filter?.dest||'')===(_tsFilter.dest||''); }
function tsMyFollowups(){ _tsFilter={status:'__overdue', owner:typeof myEmail!=='undefined'?myEmail:'', cat:'', dest:'', q:''}; _tsShown=TS_PAGE_SIZE; renderTravelStatus(); }
function tsSetView(v){ _tsView=v==='board'||v==='cal'?v:'list'; renderTravelStatus(); }

/* ── Due-count badge on the Status Board tab (desktop nav, phone More sheet + More button) ── */
function tsDueCount(){
  const leads=typeof allLeads!=='undefined'?allLeads:[];
  const mine=typeof seesAllLeads==='function'&&!seesAllLeads();
  return leads.filter(l=>{ const f=tsFollowUpState(l); return (f==='overdue'||f==='today')&&(!mine||sameEmail(l.Owner,myEmail)); }).length;
}
function tsUpdateBadge(){
  if(!tsIsTravel()) return;
  const n=tsDueCount();
  document.querySelectorAll('[data-page="tvstatus"]').forEach(b=>{
    let s=b.querySelector('.tsb-badge');
    if(!n){ s?.remove(); return; }
    if(!s){ s=document.createElement('span'); s.className='tsb-badge'; b.appendChild(s); }
    s.textContent=n>99?'99+':String(n); s.title=`${n} follow-up${n===1?'':'s'} due`;
  });
  const more=$id('bnMore');
  if(more){ let d=more.querySelector('.tsb-dot'); if(!n) d?.remove(); else if(!d){ d=document.createElement('span'); d.className='tsb-dot'; more.style.position='relative'; more.appendChild(d); } }
}

function renderTravelStatus(){
  tsInjectStyle(); tsEnsurePage(); tsLoadPrefs();
  const el=$id('tsBody'); if(!el) return;
  // A live update while the picker is open would pull the row out from under it: draw after it closes.
  if(_tsPickerOpen){ _tsRenderPending=true; return; }
  const leads=typeof allLeads!=='undefined'?allLeads:[];
  const counts={}, groups={open:0, won:0, lost:0}; let due=0;
  leads.forEach(l=>{ const k=tsStatusOf(l).key; counts[k]=(counts[k]||0)+1; groups[tsGroupOf(k)]++; const f=tsFollowUpState(l); if(f==='overdue'||f==='today') due++; });
  const list=tsSort(tsFiltered());
  // A picked inquiry that no longer shows (filtered out, reassigned away) drops out of the selection.
  const shownIds=new Set(list.map(l=>Number(l.Id))); _tsPicked=new Set([..._tsPicked].filter(id=>shownIds.has(id)));
  const all=seesAllLeads();
  const f=_tsFilter.status;
  const groupN={'':leads.length, __overdue:due, __open:groups.open, __won:groups.won, __lost:groups.lost};
  const activeGroup=f.startsWith('__')&&f!=='__overdue'?f.slice(2):(TS_BY_KEY[f]?tsGroupOf(f):'');
  const groupOn=k=>k===f||(k==='__'+activeGroup&&TS_BY_KEY[f]);
  const chipStatuses=TS_STATUSES.filter(s=>!activeGroup||tsGroupOf(s[0])===activeGroup);
  const filtered=!!(f||_tsFilter.owner||_tsFilter.cat||_tsFilter.dest||_tsFilter.q);
  const board=_tsView==='board', cal=_tsView==='cal';
  const staffSel=all?`<select aria-label="Staff" onchange="tsSetFilter('owner',this.value)">
        <option value="">👤 All staff</option>
        ${getTeamMembers().map(m=>`<option value="${esc(m.email)}"${sameEmail(_tsFilter.owner,m.email)?' selected':''}>${esc(m.name||m.email)}</option>`).join('')}
        <option value="__none"${_tsFilter.owner==='__none'?' selected':''}>Unassigned</option>
      </select>`:'';
  const visible=list.slice(0,_tsShown);
  const allPicked=visible.length>0&&visible.every(l=>_tsPicked.has(Number(l.Id)));
  el.innerHTML=`
    <div class="tsb-head">
      <div><h2>📌 Status Board</h2><div class="tsb-sub">${leads.length} inquir${leads.length===1?'y':'ies'}${due?` · <b style="color:var(--tsr-fg)">${due} follow-up${due===1?'':'s'} due</b>`:''}</div></div>
      <div class="tsb-tools">
        <div class="tsb-seg" role="group" aria-label="View">
          <button class="${board?'':'on'}" data-view="list" onclick="tsSetView('list')" aria-pressed="${!board}">☰ List</button>
          <button class="${board?'on':''}" data-view="board" onclick="tsSetView('board')" aria-pressed="${board}">▦ Board</button>
          <button class="${cal?'on':''}" data-view="cal" onclick="tsSetView('cal')" aria-pressed="${cal}" title="Follow-ups by day">📅 <span class="tsb-full">Calendar</span></button>
        </div>
        <button class="tsb-preset" onclick="tsOpenStageEditor()" title="Rename, reorder, recolour, hide or add stages">⚙️ <span class="tsb-full">Customise stages</span><span class="tsb-short">Stages</span></button>
        <div class="tsb-search"><span>⌕</span><input id="tsSearch" type="search" placeholder="Search name, phone, destination…" value="${esc(_tsFilter.q)}" oninput="tsSetFilter('q',this.value)" aria-label="Search inquiries"></div>
      </div>
    </div>
    <div class="tsb-groups" role="group" aria-label="Status groups">
      ${TS_GROUPS.map(([k,l,i,g])=>`<button class="tsb-group ts-tile tsb-c-${g}${groupOn(k)?' on':''}${k==='__overdue'&&due?' alert':''}" data-group="${k}" onclick="tsSetFilter('status','${k}')" aria-pressed="${groupOn(k)?'true':'false'}"><span class="n">${groupN[k]}</span><span class="l">${i} ${esc(l)}</span></button>`).join('')}
    </div>
    ${board?'':`<div class="tsb-chips" role="group" aria-label="Statuses">
      ${chipStatuses.map(([k,l,i,g])=>`<button class="tsb-chip ts-tile tsb-c-${g}${f===k?' on':''}${counts[k]?'':' zero'}" data-status="${k}" onclick="tsSetFilter('status',${f===k?`'${activeGroup?'__'+activeGroup:''}'`:`'${k}'`})" aria-pressed="${f===k?'true':'false'}">${i} <span class="l">${esc(l)}</span> <span class="c n">${counts[k]||0}</span></button>`).join('')}
    </div>`}
    ${tsDestChipsHTML(leads)}
    ${typeof tcBarHTML==='function'?tcBarHTML():''}
    <div class="tsb-bar">
      ${staffSel}
      <select aria-label="Service" onchange="tsSetFilter('cat',this.value)">
        <option value="">🗂️ All services</option>
        ${(typeof LEAD_CATEGORIES!=='undefined'?LEAD_CATEGORIES:[]).map(c=>`<option value="${esc(c)}"${_tsFilter.cat===c?' selected':''}>${serviceCategoryIcon(c)} ${esc(c)}</option>`).join('')}
      </select>
      <button class="tsb-preset" onclick="tsMyFollowups()" title="Follow-ups due on inquiries you own">🔔 My <span class="tsb-full">follow-ups</span><span class="tsb-short">due</span></button>
      <button class="tsb-preset${tsIsDefault()?' on':''}" onclick="tsSaveDefault()" title="Open the board with these filters and view next time">${tsIsDefault()?'★ My default':'☆ <span class="tsb-full">Save as default</span><span class="tsb-short">Default</span>'}</button>
      ${all?`<button class="tsb-preset${tsFuaCfg().enabled?' on':''}" data-fua="1" onclick="tsOpenFuaSettings()" title="Send the customer a follow-up message after a set number of days; a reply moves the inquiry on, no reply after the last one marks it Lost">📨 <span class="tsb-full">Auto messages</span><span class="tsb-short">Msgs</span>: ${tsFuaCfg().enabled?'On':'Off'}</button>`:''}
      ${all?`<button class="tsb-preset${tsAutoOn()?' on':''}" data-auto="1" onclick="tsToggleAuto()" title="Inquiries left 2+ days at Quote sent / Negotiating / Documents / Payment pending become a follow-up due today, and the owner gets an email (checked every morning)">🤖 <span class="tsb-full">Auto follow-up</span><span class="tsb-short">Auto</span>: ${tsAutoOn()?'On':'Off'}</button>`:''}
      ${filtered?'<button class="tsb-clear" onclick="tsClearFilters()">Clear filters</button>':''}
      <span class="ts-meta">${board?`${list.length} on the board`:`Showing ${Math.min(list.length,_tsShown)} of ${list.length}`}</span>
    </div>
    ${board?tsKbToolbarHTML(list)+tsKanbanHTML(list):cal?tsCalHTML(list):`
    <div class="tsb-list${all?'':' nostaff'}">
      <div class="tsb-cols"><span class="tsb-ckh"><input type="checkbox" class="tsb-ck" aria-label="Select all shown" ${allPicked?'checked':''} onchange="tsPickAll(this.checked)">Inquiry</span><span>Service</span>${all?'<span>Staff</span>':''}<span>Status</span><span>Follow-up</span><span>Updated</span><span></span></div>
      ${list.length?visible.map(l=>tsRowHTML(l,all)).join(''):`<div class="tsb-empty"><b>🔍</b>No inquiries match these filters.${filtered?'<br><button class="tsb-clear" onclick="tsClearFilters()">Clear filters</button>':''}</div>`}
    </div>
    ${list.length>_tsShown?`<div class="tsb-more"><button class="btn-ghost" onclick="tsMore()">Show more (${list.length-_tsShown} left)</button></div>`:''}
    ${tsIsPhone()&&list.length?'<div class="tsb-hint">Tip: swipe a card right to move it to the next step, left to set a follow-up.</div>':''}`}
    ${_tsPicked.size?tsBulkBarHTML(all):''}`;
  tsUpdateBadge();
  if(!board&&!cal) tsBindSwipe(el);
}
// 📍 Destination chips (travel agencies): one per destination with its count, most inquiries first,
// the same as the status chips — tap Goa to see only Goa inquiries, tap it again to see all.
function tsDestChipsHTML(leads){
  if(!tsDestOn()) return '';
  const idx=typeof leadDestinationIndex==='function'?leadDestinationIndex(leads):[];
  const cur=_tsFilter.dest||'';
  if(cur && cur!=='__none' && !idx.some(d=>d.key===cur)) idx.push({key:cur, label:typeof leadDestLabel==='function'?leadDestLabel(cur):cur, n:0});
  if(!idx.length) return '';
  const none=leads.filter(l=>!tsDestKey(l)).length;
  const chip=(k,label,n)=>`<button class="tsb-chip ts-tile tsb-c-blue${cur===k?' on':''}${n?'':' zero'}" data-dest="${esc(k)}" onclick="tsSetFilter('dest',${esc(JSON.stringify(cur===k?'':k))})" aria-pressed="${cur===k?'true':'false'}">📍 <span class="l">${esc(label)}</span> <span class="c n">${n}</span></button>`;
  return `<div class="tsb-chips tsb-dests" role="group" aria-label="Destinations">
      <button class="tsb-chip ts-tile tsb-c-blue${cur?'':' on'}" data-dest="" onclick="tsSetFilter('dest','')" aria-pressed="${cur?'false':'true'}">🌍 <span class="l">All destinations</span> <span class="c n">${leads.length}</span></button>
      ${idx.map(d=>chip(d.key, d.label, d.n)).join('')}
      ${none?chip('__none','No destination',none):''}
    </div>`;
}
function tsRowHTML(l, all){
  const st=tsStatusOf(l), s=TS_BY_KEY[st.key], grp=s[3], fu=tsFollowUpState(l), id=Number(l.Id);
  const tel=String(l.Phone||'').startsWith('ig:')?'':String(l.Phone||'').replace(/[^0-9+]/g,'');
  const fuCell=st.key==='follow_up_pending'
    ?`<button class="tsb-fu ${fu==='overdue'?'overdue':fu==='today'?'today':''}" onclick="tsPick(${id},this,'date')" aria-label="Follow-up date">⏰ ${l.TravelFollowUpAt?esc(tsFmtFu(l.TravelFollowUpAt)):'Set date'}${fu==='overdue'?' · Overdue':fu==='today'?' · Today':''}</button>`
    :'<span class="ts-meta">—</span>';
  const reason=TS_LOST.has(st.key)&&l.TravelLostReason?`<span class="ts-meta tsb-why" title="Why it was lost">· ${esc(l.TravelLostReason)}</span>`:'';
  const picked=_tsPicked.has(id);
  return `<div class="tsb-row tsb-c-${grp} ${tsOriginClass(l)}${picked?' picked':''}" data-lead="${id}" data-status="${st.key}">
    <div class="who tsb-who"><input type="checkbox" class="tsb-ck" aria-label="Select ${esc(tsLeadName(l))}" ${picked?'checked':''} onclick="event.stopPropagation()" onchange="tsTogglePick(${id},this.checked)">
      <span class="tsb-av" onclick="openDetail(${id})">${esc(tsInitials(l))}</span>
      <div onclick="openDetail(${id})" title="Open inquiry"><b>${esc(tsLeadName(l))}${tsOriginBadge(l)}</b><div class="ts-meta">${[tsPhone(l),tsDestination(l),l.TravelDates].filter(Boolean).map(esc).join(' · ')||'&nbsp;'}</div>${typeof tcChipsHTML==='function'?tcChipsHTML(l):''}</div></div>
    <div class="svc">${tsInlineCategoryHTML(l)}</div>
    ${all?`<div class="staff ts-meta"><span class="tsb-lbl">Staff</span>${esc(tsOwnerName(l.Owner))}</div>`:''}
    <div class="st"><button class="tsb-pill" onclick="tsPick(${id},this)" aria-haspopup="dialog" aria-label="Status: ${esc(s[1])}${st.auto?' (auto)':''}. Change status"><span>${s[2]}</span><span class="t">${esc(s[1])}${st.auto?' <span class="ts-auto">auto</span>':''}</span><span class="car">▼</span></button>${reason}</div>
    <div class="fu">${fuCell}</div>
    <div class="upd ts-meta">${l.TravelStatusAt?`${esc(tsAgo(l.TravelStatusAt))}${l.TravelStatusBy?' · '+esc(tsOwnerName(l.TravelStatusBy)):''}`:'—'}</div>
    <div class="acts tsb-acts">${tel?`<a class="tsb-ic" href="tel:${esc(tel)}" title="Call" aria-label="Call ${esc(tsLeadName(l))}" onclick="event.stopPropagation()">📞</a>`:''}${typeof openLeadChat==='function'?`<button class="tsb-ic" title="Open chat" aria-label="Open chat" onclick="openLeadChat(${id})">💬</button>`:''}</div>
  </div>`;
}
// 🤖 Auto follow-up (worker travel-status-auto.js): on unless the account switched it off.
const tsAutoOn=()=>String(clientRecord?.travel_auto_followup||'').trim().toLowerCase()!=='no';
async function tsToggleAuto(){
  const next=tsAutoOn()?'No':'Yes', prev=clientRecord.travel_auto_followup;
  clientRecord.travel_auto_followup=next; renderTravelStatus();
  try{
    if(typeof ensureClientField==='function') await ensureClientField('travel_auto_followup');
    await ncPatch(`${CONFIG.NOCODB_BASE}/api/v2/tables/${CONFIG.CLIENTS_TABLE_ID}/records`,{Id:Number(clientId), travel_auto_followup:next});
    if(typeof showToast==='function') showToast(next==='Yes'?'🤖 Auto follow-up is on — stalled inquiries become a follow-up after 2 days':'Auto follow-up is off');
  }catch(e){
    clientRecord.travel_auto_followup=prev; renderTravelStatus();
    if(typeof showToast==='function') showToast('Could not save — '+e.message,'err');
  }
}
function tsClearFilters(){ _tsFilter={status:'',owner:'',cat:'',dest:'',q:''}; _tsShown=TS_PAGE_SIZE; renderTravelStatus(); }

/* ── Bulk: tick inquiries, then set one status (with its date / lost reason) or one owner for all ── */
function tsTogglePick(id,on){ id=Number(id); if(on) _tsPicked.add(id); else _tsPicked.delete(id); renderTravelStatus(); }
function tsPickAll(on){ const vis=tsSort(tsFiltered()).slice(0,_tsShown).map(l=>Number(l.Id)); if(on) vis.forEach(i=>_tsPicked.add(i)); else _tsPicked.clear(); renderTravelStatus(); }
function tsBulkBarHTML(all){
  const n=_tsPicked.size;
  return `<div class="tsb-bulk" role="region" aria-label="Bulk actions"><b>${n} selected</b>
    <button class="tsb-bbtn" onclick="tsPick(null,this,'',[..._tsPicked])">🏷️ Set status</button>
    ${all?`<select class="tsb-bsel" aria-label="Assign to" onchange="tsBulkAssign(this.value);this.value=''"><option value="">👤 Assign to…</option>${getTeamMembers().map(m=>`<option value="${esc(m.email)}">${esc(m.name||m.email)}</option>`).join('')}<option value="__none">Unassigned</option></select>`:''}
    <button class="tsb-bx" onclick="_tsPicked.clear();renderTravelStatus()" aria-label="Clear selection">✕</button></div>`;
}
async function tsBulkAssign(email){
  if(!email) return;
  const owner=email==='__none'?'':email, ids=[..._tsPicked];
  const leads=ids.map(id=>allLeads.find(l=>Number(l.Id)===id)).filter(Boolean);
  if(!leads.length) return;
  const before=leads.map(l=>({l, Owner:l.Owner}));
  leads.forEach(l=>{ l.Owner=owner; });
  _tsPicked.clear(); renderTravelStatus();
  try{
    await ncPatch(`${CONFIG.NOCODB_BASE}/api/v2/tables/${CONFIG.LEADS_TABLE_ID}/records`, leads.map(l=>({Id:l.Id, Owner:owner})));
    if(typeof showToast==='function') showToast(`👤 ${leads.length} inquir${leads.length===1?'y':'ies'} assigned to ${owner?tsOwnerName(owner):'nobody'}`);
  }catch(e){
    before.forEach(b=>{ b.l.Owner=b.Owner; }); renderTravelStatus();
    if(typeof showToast==='function') showToast('Could not assign — '+e.message,'err');
  }
}
// One status change for one or many inquiries; one toast for a bulk change.
async function tsApply(ids, patch){
  ids=[].concat(ids).map(Number).filter(Boolean);
  if(ids.length===1){ const ok=await tsSave(ids[0], patch); return ok; }
  _tsPicked.clear();
  const res=[]; const queue=[...ids];
  const worker=async()=>{ while(queue.length){ const id=queue.shift(); res.push(await tsSave(id, {...patch}, {quiet:true})); } };
  await Promise.all([worker(),worker(),worker(),worker()]);
  const ok=res.filter(Boolean).length, s=TS_BY_KEY[patch.TravelStatus];
  if(typeof showToast==='function') showToast(ok===ids.length?`${s?s[2]+' ':''}${ok} inquiries updated`:`${ok} of ${ids.length} updated — ${ids.length-ok} could not be saved`, ok===ids.length?undefined:'err');
  renderTravelStatus();
  return ok===ids.length;
}

/* ── Swipe on a phone card: right = next usual step (with Undo), left = set a follow-up ── */
function tsBindSwipe(el){
  if(el._tsSwipe) return; el._tsSwipe=true;
  let row=null, x0=0, y0=0, dx=0, locked=null;
  el.addEventListener('touchstart', e=>{
    if(!tsIsPhone()||_tsView!=='list') return;
    const r=e.target.closest('.tsb-row'); if(!r||e.target.closest('select,input,a')) { row=null; return; }
    row=r; x0=e.touches[0].clientX; y0=e.touches[0].clientY; dx=0; locked=null;
  }, {passive:true});
  el.addEventListener('touchmove', e=>{
    if(!row) return;
    const mx=e.touches[0].clientX-x0, my=e.touches[0].clientY-y0;
    if(locked===null&&(Math.abs(mx)>10||Math.abs(my)>10)) locked=Math.abs(mx)>Math.abs(my)*1.3?'x':'y';
    if(locked!=='x') return;
    dx=Math.max(-140, Math.min(140, mx));
    row.style.transform=`translateX(${dx}px)`; row.style.transition='none';
    row.classList.toggle('sw-right', dx>40); row.classList.toggle('sw-left', dx<-40);
    const next=tsNextOf(row.dataset.status);
    row.dataset.swipe=dx>40?(next?`${TS_BY_KEY[next][2]} ${TS_BY_KEY[next][1]}`:'No next step'):dx<-40?'⏰ Follow up':'';
  }, {passive:true});
  const end=()=>{
    if(!row) return;
    const r=row, d=dx; row=null;
    r.style.transition='transform .18s'; r.style.transform=''; r.classList.remove('sw-right','sw-left'); r.dataset.swipe='';
    if(locked!=='x') return;
    const id=Number(r.dataset.lead);
    if(d>90) tsSwipeNext(id);
    else if(d<-90) tsPick(id, null, 'date');
  };
  el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
}
async function tsSwipeNext(id){
  const lead=allLeads.find(l=>Number(l.Id)===Number(id)); if(!lead) return;
  const cur=tsStatusOf(lead).key, next=tsNextOf(cur);
  if(!next){ if(typeof showToast==='function') showToast('This inquiry has no next step — tap its status to change it'); return; }
  if(next==='follow_up_pending'||TS_LOST.has(next)) return tsChoose([id], next, null);
  const prev={TravelStatus:lead.TravelStatus||'', TravelFollowUpAt:lead.TravelFollowUpAt||''};
  const ok=await tsSave(id, {TravelStatus:next}, {quiet:true});
  if(ok && typeof showUndoToast==='function') showUndoToast(`${TS_BY_KEY[next][2]} ${tsLeadName(lead)} → ${TS_BY_KEY[next][1]}`, ()=>tsSave(id, {TravelStatus:prev.TravelStatus||cur, TravelFollowUpAt:prev.TravelFollowUpAt}));
}

/* ── Status picker: a popover under the pill on PC, a bottom sheet on a phone. "Follow up pending"
   goes to a date step (Today / Tomorrow / In 3 days / Next week / any date) and a lost status to a
   reason step, so status + date / reason are saved in one change. Works for one inquiry or a bulk
   selection. Esc or a tap outside closes it; arrow keys move; focus goes back to the pill. ── */
function tsIsoIn(days){ const d=new Date(); d.setDate(d.getDate()+days); return d.toISOString().slice(0,10); }
let _tsPickReturn=null;
function tsPickClose(){
  $id('tsbBack')?.remove(); $id('tsbSheet')?.remove();
  document.removeEventListener('keydown', tsPickKey, true);
  const ret=_tsPickReturn; _tsPickReturn=null;
  _tsPickerOpen=false;
  if(_tsRenderPending){ _tsRenderPending=false; renderTravelStatus(); }
  if(ret){ const b=document.querySelector(`#tsBody .tsb-row[data-lead="${ret}"] .tsb-pill`); b?.focus({preventScroll:true}); }
}
function tsPickKey(e){
  if(e.key==='Escape'){ e.preventDefault(); tsPickClose(); return; }
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    const opts=[...document.querySelectorAll('#tsbSheet .tsb-opt, #tsbSheet .tsb-dates button')]; if(!opts.length) return;
    e.preventDefault(); const i=opts.indexOf(document.activeElement);
    opts[(i+(e.key==='ArrowDown'?1:-1)+opts.length)%opts.length].focus();
  }
}
// ids: one inquiry ([id]) or a bulk selection. step: '' (statuses) | 'date' | 'reason'.
function tsPick(id, anchor, step, ids, presetKey){
  ids=ids&&ids.length?ids.map(Number):[Number(id)];
  const leads=ids.map(i=>(typeof allLeads!=='undefined'?allLeads:[]).find(l=>Number(l.Id)===i)).filter(Boolean);
  if(!leads.length) return;
  const lead=leads[0], bulk=leads.length>1;
  tsPickClose();
  _tsPickerOpen=true; _tsPickReturn=bulk?null:Number(lead.Id);
  const back=document.createElement('div'); back.className='tsb-back'; back.id='tsbBack'; back.onclick=tsPickClose;
  const sh=document.createElement('div'); sh.className='tsb-sheet'; sh.id='tsbSheet'; sh.setAttribute('role','dialog'); sh.setAttribute('aria-modal','true'); sh.setAttribute('aria-label','Change status');
  sh._ids=leads.map(l=>Number(l.Id));
  document.body.append(back, sh);
  const who=bulk?`${leads.length} inquiries`:esc(tsLeadName(lead));
  const draw=(mode, key)=>{
    const cur=bulk?'':tsStatusOf(lead).key;
    sh.classList.toggle('list', mode==='list'); sh.style.left=''; sh.style.top='';
    if(mode==='date'){
      const quick=[['Today',0],['Tomorrow',1],['In 3 days',3],['Next week',7]];
      sh.innerHTML=`<div class="grab"></div><h4>⏰ Follow up when? · ${who}</h4>
        <div class="tsb-dates">${quick.map(([l,d])=>`<button data-days="${d}" onclick="tsPickDate('${tsIsoIn(d)}')">${l}<small>${esc(tsFmtDate(tsIsoIn(d)))}</small></button>`).join('')}</div>
        <div class="tsb-custom"><input type="date" id="tsbDate" aria-label="Pick a date" min="${tsIsoIn(0)}" value="${esc((!bulk&&String(lead.TravelFollowUpAt||'').slice(0,10))||tsIsoIn(1))}"><input type="time" id="tsbTime" aria-label="Time (optional)" title="Time (optional)" value="${esc(bulk?'':tsFuTime(lead.TravelFollowUpAt))}" style="max-width:118px"><button onclick="tsPickDate($id('tsbDate').value)">Save</button></div>
        ${cur==='follow_up_pending'?'':'<button class="tsb-backlink" onclick="tsPickBack()">← Back to statuses</button>'}`;
    } else if(mode==='reason'){
      const s=TS_BY_KEY[key];
      sh.innerHTML=`<div class="grab"></div><h4>${s[2]} Why was it lost? · ${who}</h4>
        <div class="tsb-reasons">${TS_LOST_REASONS.map(r=>`<button class="tsb-opt tsb-c-red" data-reason="${esc(r)}" onclick="tsPickReason('${key}',this.dataset.reason)"><span class="dot"></span>${esc(r)}</button>`).join('')}</div>
        <div class="tsb-custom"><input id="tsbReason" placeholder="Other reason…" maxlength="120" aria-label="Other reason" onkeydown="if(event.key==='Enter'){event.preventDefault();tsPickReason('${key}',this.value)}"><button onclick="tsPickReason('${key}',$id('tsbReason').value)">Save</button></div>
        <div style="display:flex;justify-content:space-between"><button class="tsb-backlink" onclick="tsPickBack()">← Back to statuses</button><button class="tsb-backlink" data-skip="1" onclick="tsPickReason('${key}','')">Skip</button></div>`;
    } else {
      const sec=(title, keys)=>`<h4>${title}</h4>${TS_STATUSES.filter(s=>keys(s[0])).map(([k,l,i,g])=>`<button class="tsb-opt tsb-c-${g}${k===cur?' cur':''}" data-status="${k}" onclick="tsPickStatus('${k}')"><span class="dot"></span>${i} ${esc(l)}${k===cur?'<span class="ck">✓</span>':''}</button>`).join('')}`;
      sh.innerHTML=`<div class="grab"></div><div class="ttl">${who}</div>${bulk?`<h4 class="tsb-bulkttl">Set status for ${leads.length} inquiries</h4>`:''}
        <div class="tsb-cols2"><div>${sec('In progress', k=>tsGroupOf(k)==='open')}</div><div>${sec('Won', k=>TS_WON.has(k))}${sec('Lost', k=>TS_LOST.has(k))}</div></div>`;
    }
    if(!tsIsPhone() && anchor && document.body.contains(anchor)){
      const r=anchor.getBoundingClientRect(), w=sh.offsetWidth, h=sh.offsetHeight;
      const left=Math.min(Math.max(8, r.left), window.innerWidth-w-8);
      let top=r.bottom+6; if(top+h>window.innerHeight-8) top=Math.max(8, r.top-h-6);
      sh.style.left=left+'px'; sh.style.top=top+'px';
    } else if(!tsIsPhone()){ sh.style.left=Math.max(8,(window.innerWidth-sh.offsetWidth)/2)+'px'; sh.style.top=Math.max(8,(window.innerHeight-sh.offsetHeight)/2)+'px'; }
    (sh.querySelector('.tsb-opt.cur')||sh.querySelector('.tsb-opt, .tsb-dates button'))?.focus({preventScroll:true});
  };
  window.tsPickBack=()=>draw('list');
  sh._draw=draw;
  draw(step==='date'?'date':step==='reason'?'reason':'list', presetKey);
  document.addEventListener('keydown', tsPickKey, true);
}
const tsPickIds=()=>$id('tsbSheet')?._ids||[];
// The one entry point for "move these inquiries to this status" (picker, kanban drop, swipe):
// follow-up asks for a date, lost asks for a reason, everything else saves straight away.
function tsChoose(ids, key, anchor){
  if(key==='follow_up_pending') return tsPick(ids[0], anchor, 'date', ids);
  if(TS_LOST.has(key)) return tsPick(ids[0], anchor, 'reason', ids, key);
  return tsApply(ids, {TravelStatus:key});
}
function tsPickStatus(key){
  const ids=tsPickIds();
  if(key==='follow_up_pending'){ $id('tsbSheet')?._draw('date'); return; }
  if(TS_LOST.has(key)){ $id('tsbSheet')?._draw('reason', key); return; }
  tsPickClose();
  return tsApply(ids, {TravelStatus:key});
}
function tsPickDate(date){
  if(!date) return;
  // The optional time box applies to whichever day was picked (a quick button or the date box).
  const t=String($id('tsbTime')?.value||'');
  if(/^\d{2}:\d{2}$/.test(t)) date=String(date).slice(0,10)+'T'+t;
  const ids=tsPickIds();
  tsPickClose();
  const one=ids.length===1&&allLeads.find(l=>Number(l.Id)===ids[0]);
  if(one&&one.TravelStatus==='follow_up_pending') return tsSetFollowUp(ids[0], date);
  return tsApply(ids, {TravelStatus:'follow_up_pending', TravelFollowUpAt:date});
}
function tsPickReason(key, reason){
  const ids=tsPickIds();
  tsPickClose();
  return tsApply(ids, {TravelStatus:key, TravelLostReason:String(reason||'').trim().slice(0,120)});
}

/* ── ▦ Board (kanban): one column per Status Board status, in journey order. Drag a card to another
   column on PC; on a phone the columns scroll sideways and each card's status button moves it. The
   same filters apply. Also used as Leads → 🗂 Pipeline for a travel account (tsRenderLeadsKanban). ── */
const TS_KB_MAX=60;
// Board preferences (this browser): fold empty stages into slim strips; compact cards.
const _tsKbPrefs=(()=>{ try{ return JSON.parse(localStorage.getItem('tsKbPrefs')||'{}')||{}; }catch(e){ return {}; } })();
function tsKbPref(k,v){ _tsKbPrefs[k]=v; try{ localStorage.setItem('tsKbPrefs', JSON.stringify(_tsKbPrefs)); }catch(e){} }
function tsKbToggle(k){
  tsKbPref(k, !_tsKbPrefs[k]);
  if($id('tsBody')) renderTravelStatus();
  if(typeof renderKanban==='function'&&$id('kanbanWrap')?.classList.contains('tsk-host')) renderKanban();
}
function tsKanbanHTML(list, opts={}){
  tsSyncStages();
  const by={}; TS_STATUSES.forEach(s=>{ by[s[0]]=[]; });
  list.forEach(l=>{ const k=tsStatusOf(l).key; (by[k]=by[k]||[]).push(l); });
  // A hidden stage that still holds leads keeps a column, so those leads never vanish from the board.
  const cols=[...TS_STATUSES, ...Object.keys(by).filter(k=>!TS_STATUSES.some(s=>s[0]===k)&&by[k].length&&TS_BY_KEY[k]).map(k=>TS_BY_KEY[k])];
  const fold=!!_tsKbPrefs.fold, total=list.length||1;
  const col=(row)=>{
    const [k,label,icon,grp]=row, cards=by[k]||[], n=cards.length;
    const folded=fold&&!n;
    const pct=Math.round(n*100/total);
    const tag=row.outcome==='won'?'<span class="tsk-tag won">Won</span>':row.outcome==='lost'?'<span class="tsk-tag lost">Lost</span>':'';
    return `<section class="tsk-col tsb-c-${grp}${folded?' folded':''}${row.hidden?' hiddenstage':''}" data-col="${k}" ondragover="tsKbOver(event)" ondragleave="tsKbLeave(event)" ondrop="tsKbDrop(event,'${k}')" aria-label="${esc(label)}"${folded?` title="${esc(label)} — empty. Drop a card here."`:''}>
      <header class="tsk-hd">
        <span class="tsk-ttl"><span class="tsk-ico">${icon}</span><span class="tsk-lbl">${esc(label)}</span>${tag}</span>
        <span class="tsk-ct">${n}</span>
      </header>
      ${folded?'':`<div class="tsk-prog" aria-hidden="true"><i style="width:${pct}%"></i></div>
      <div class="tsk-cards">${cards.slice(0,TS_KB_MAX).map(tsKbCard).join('')||'<div class="tsk-empty"><span>⤓</span>Drop a card here</div>'}
      ${n>TS_KB_MAX?`<button class="tsk-more" onclick="_tsView='list';_tsFilter.status='${k}';renderTravelStatus()${opts.fromLeads?";navigate('tvstatus')":''}">+${n-TS_KB_MAX} more in List</button>`:''}</div>`}
    </section>`;
  };
  return `<div class="tsk-wrap${_tsKbPrefs.compact?' compact':''}">${cols.map(col).join('')}</div>`;
}
// The board's toolbar: totals, view options and ⚙️ Customise stages.
function tsKbToolbarHTML(list, extra=''){
  let open=0, won=0, lost=0;
  list.forEach(l=>{ const g=tsGroupOf(tsStatusOf(l).key); if(g==='won') won++; else if(g==='lost') lost++; else open++; });
  const rate=won+lost?Math.round(won*100/(won+lost)):0;
  return `<div class="tsk-toolbar">
    <div class="tsk-stats">
      <span class="tsk-stat"><b>${list.length}</b> leads</span>
      <span class="tsk-stat open"><i></i><b>${open}</b> open</span>
      <span class="tsk-stat won"><i></i><b>${won}</b> won</span>
      <span class="tsk-stat lost"><i></i><b>${lost}</b> lost</span>
      ${won+lost?`<span class="tsk-stat"><b>${rate}%</b> win rate</span>`:''}
    </div>
    <div class="tsk-acts">
      ${extra}
      <button class="tsk-btn${_tsKbPrefs.fold?' on':''}" onclick="tsKbToggle('fold')" aria-pressed="${!!_tsKbPrefs.fold}" title="Fold empty stages into slim columns">⇔ Fold empty</button>
      <button class="tsk-btn${_tsKbPrefs.compact?' on':''}" onclick="tsKbToggle('compact')" aria-pressed="${!!_tsKbPrefs.compact}" title="Smaller cards">☷ Compact</button>
      <button class="tsk-btn primary" onclick="tsOpenStageEditor()" title="Rename, reorder, recolour, hide or add stages">⚙️ Customise stages</button>
    </div>
  </div>`;
}
function tsKbCard(l){
  const st=tsStatusOf(l), id=Number(l.Id), fu=tsFollowUpState(l);
  const meta=[tsDestination(l)].filter(Boolean).map(esc).join(' · ');
  const owner=l.Owner?tsOwnerName(l.Owner):'';
  const ownerIni=owner?String(owner).trim().split(/\s+/).map(w=>w[0]||'').join('').slice(0,2).toUpperCase():'';
  const grp=(TS_BY_KEY[st.key]||[])[3]||'gray';
  return `<article class="tsk-card tsb-c-${grp} ${tsOriginClass(l)}" draggable="true" data-lead="${id}" ondragstart="tsKbStart(event,${id})" ondragend="tsKbEnd(event)">
    <div class="tsk-top" onclick="openDetail(${id})"><span class="tsb-av">${esc(tsInitials(l))}</span><div><b>${esc(tsLeadName(l))}</b>${tsOriginBadge(l)}<div class="ts-meta tsk-ph">${esc(tsPhone(l))}</div></div></div>
    <div class="tsk-cat">${tsCatPillHTML(l)}</div>
    ${meta?`<div class="ts-meta tsk-meta">📍 ${meta}</div>`:''}
    ${typeof tcChipsHTML==='function'?tcChipsHTML(l):''}
    <div class="tsk-foot">
      ${st.key==='follow_up_pending'&&l.TravelFollowUpAt?`<button class="tsb-fu ${fu==='overdue'?'overdue':fu==='today'?'today':''}" onclick="tsPick(${id},this,'date')">⏰ ${esc(tsFmtFu(l.TravelFollowUpAt))}</button>`:''}
      ${TS_LOST.has(st.key)&&l.TravelLostReason?`<span class="ts-meta">${esc(l.TravelLostReason)}</span>`:''}
      ${st.auto?'<span class="ts-auto">auto</span>':''}
      <span class="tsk-owner" title="${owner?esc(owner):'Unassigned'}">${owner?`<span class="tsk-oav">${esc(ownerIni)}</span>${esc(owner)}`:'<span class="ts-meta">Unassigned</span>'}</span>
      <button class="tsk-move" onclick="tsPick(${id},this)" aria-label="Move ${esc(tsLeadName(l))} to another status" title="Move to…">⇄</button>
    </div>
  </article>`;
}
let _tsDragId=null;
function tsKbStart(e,id){ _tsDragId=Number(id); try{ e.dataTransfer.setData('text/plain', String(id)); e.dataTransfer.effectAllowed='move'; }catch(x){} setTimeout(()=>e.target?.classList?.add('dragging'),0); }
function tsKbEnd(e){ e.target?.classList?.remove('dragging'); document.querySelectorAll('.tsk-col.over').forEach(c=>c.classList.remove('over')); }
function tsKbOver(e){ e.preventDefault(); e.currentTarget.classList.add('over'); }
function tsKbLeave(e){ if(!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.classList.remove('over'); }
function tsKbDrop(e,key){
  e.preventDefault(); e.currentTarget.classList.remove('over');
  const id=_tsDragId||Number(e.dataTransfer?.getData('text/plain')); _tsDragId=null;
  const lead=allLeads.find(l=>Number(l.Id)===id); if(!lead) return;
  if(tsStatusOf(lead).key===key) return;
  tsChoose([id], key, e.currentTarget.querySelector('.tsk-hd'));
}
// Leads → 🗂 Pipeline for a travel account: the same status board, so the stages match everywhere.
let _tsKbCat='';
function tsSetKbCat(v){ _tsKbCat=String(v||''); if(typeof renderKanban==='function') renderKanban(); }
function tsKbCatBarHTML(list){
  const cats=typeof LEAD_CATEGORIES!=='undefined'?LEAD_CATEGORIES:[], n={};
  list.forEach(l=>{ const c=String(l.ServiceCategory||'').trim()||'__none'; n[c]=(n[c]||0)+1; });
  const all=[...new Set([...cats, ...Object.keys(n).filter(k=>k!=='__none')])];
  const o=(v,label,c)=>`<option value="${esc(v)}"${_tsKbCat===v?' selected':''}>${esc(label)}${c!==undefined?` (${c||0})`:''}</option>`;
  return `<select class="tsk-sel" aria-label="Service category" title="Show one service category" onchange="tsSetKbCat(this.value)">${o('','🗂️ All service categories')}${all.map(c=>o(c,`${serviceCategoryIcon(c)} ${c}`,n[c])).join('')}${o('__none','No category',n.__none)}</select>`;
}
function tsRenderLeadsKanban(wrap){
  if(!wrap) return; tsInjectStyle();
  wrap.classList.add('tsk-host');
  let list=(typeof allLeads!=='undefined'?allLeads:[]).slice();
  // Leads → Pipeline shows only the leads this user may see (dashboard.html leadsInScope), like the List.
  if(typeof leadsInScope==='function') list=leadsInScope(list);
  if(typeof tcFilterLeads==='function') list=tcFilterLeads(list); // 📲 Travel CRM filters (travel-crm.js)
  const catBar=tsKbCatBarHTML(list);
  if(_tsKbCat) list=list.filter(l=>(String(l.ServiceCategory||'').trim()||'__none')===_tsKbCat);
  const sorted=tsSort(list);
  wrap.innerHTML=`${typeof tcBarHTML==='function'?tcBarHTML():''}${tsKbToolbarHTML(sorted, catBar+`<a class="tsk-btn" href="#" onclick="navigate('tvstatus');return false" title="Same stages, as a list">📌 Status Board</a>`)}<div class="tsk-note ts-meta">Drag a card to another stage, or tap ⇄ on a card to move it.</div>${tsKanbanHTML(sorted,{fromLeads:true})}`;
}

function tsSetFilter(k,v){
  _tsFilter[k]=v; _tsShown=TS_PAGE_SIZE;
  if(k==='q'){
    // Keep typing focus: re-render, then put the caret back in the search box.
    renderTravelStatus();
    const s=$id('tsSearch'); if(s){ s.focus(); s.setSelectionRange(s.value.length,s.value.length); }
    return;
  }
  renderTravelStatus();
}
function tsMore(){ _tsShown+=TS_PAGE_SIZE; renderTravelStatus(); }

async function tsEnsureFields(){
  if(_tsFieldsReady) return;
  await Promise.all(TS_FIELDS.map(f=>Array.isArray(f)?ensureLeadsField(f[0],f[1]):ensureLeadsField(f)));
  _tsFieldsReady=true;
}
function tsParseLog(raw){
  try{ const v=typeof raw==='string'?JSON.parse(raw||'[]'):raw; return Array.isArray(v)?v:[]; }catch(e){ return []; }
}
async function tsSave(id,patch,opts={}){
  const lead=(typeof allLeads!=='undefined'?allLeads:[]).find(l=>l.Id===id);
  if(!lead) return;
  const now=new Date().toISOString();
  const full={...patch, TravelStatusAt:now, TravelStatusBy:myEmail||''};
  const statusChanged=!!patch.TravelStatus && patch.TravelStatus!==lead.TravelStatus;
  const stage=statusChanged?tsStageFor(patch.TravelStatus, lead):null;
  if(stage) full.Stage=stage;
  const before={}; Object.keys(full).concat('TravelStatusLog').forEach(k=>{ before[k]=lead[k]; });
  const from=tsStatusOf(lead).key;
  Object.assign(lead,full);
  // Held over any leads reload that lands before the save does (dashboard.html _applyLeadEdits),
  // so the board never flicks back to the old status.
  if(typeof _noteLeadEdits==='function') _noteLeadEdits({Id:id,...full});
  tsRefreshViews();
  try{
    // Column check and the stored history are read side by side, not one after the other.
    const [,freshLog]=await Promise.all([
      tsEnsureFields(),
      statusChanged?ncGet(`${CONFIG.NOCODB_BASE}/api/v2/tables/${CONFIG.LEADS_TABLE_ID}/records/${id}?fields=TravelStatusLog`).catch(()=>null):null,
    ]);
    if(statusChanged){
      // Append to the history; start from the stored copy so a teammate's change made since this
      // page loaded isn't lost (same approach as appendCallLog).
      let log=tsParseLog(before.TravelStatusLog);
      if(freshLog) log=tsParseLog(freshLog.TravelStatusLog);
      const entry={at:now, by:myEmail||'', from, to:patch.TravelStatus};
      if(patch.TravelLostReason) entry.reason=patch.TravelLostReason;
      if(full.TravelFollowUpAt) entry.fu=full.TravelFollowUpAt;
      full.TravelStatusLog=JSON.stringify([entry,...log].slice(0,TS_LOG_MAX));
      lead.TravelStatusLog=full.TravelStatusLog;
    }
    await ncPatch(`${CONFIG.NOCODB_BASE}/api/v2/tables/${CONFIG.LEADS_TABLE_ID}/records`,{Id:id,...full});
    // The open 💬 Inbox (chats.html in its frame) shows the same status — keep it in step.
    if(typeof chatsPushLeadPatch==='function') chatsPushLeadPatch(id, full);
    if(stage && typeof reportLeadQualityChange==='function') reportLeadQualityChange(id, {Stage:before.Stage, DealValue:lead.DealValue, DealCurrency:lead.DealCurrency}, {Stage:stage, DealValue:lead.DealValue, DealCurrency:lead.DealCurrency});
    if(stage && !$id('pageLeads')?.classList.contains('hidden') && typeof renderLeadsCurrentView==='function') renderLeadsCurrentView();
    if(!opts.quiet && typeof showToast==='function') showToast(stage?`Status saved — lead moved to ${typeof stageLabel==='function'?stageLabel(stage):stage}`:'Status saved');
    return true;
  }catch(e){
    if(typeof _dropLeadEdits==='function') _dropLeadEdits({Id:id});
    Object.assign(lead,before);
    tsRefreshViews(true);
    if(!opts.quiet && typeof showToast==='function') showToast('Could not save status — '+e.message,'err');
    return false;
  }
}
// Re-render whichever views show travel status. The Inquiries list only needs a redraw when a save
// failed (to put the old value back) — the dropdown the user just changed already shows the new one.
function tsRefreshViews(failed){
  if(!$id('pageTvstatus')?.classList.contains('hidden')) renderTravelStatus();
  else tsUpdateBadge();
  // Leads → 🗂 Pipeline is the status kanban for a travel account (tsRenderLeadsKanban).
  if(tsIsTravel() && !$id('pageLeads')?.classList.contains('hidden') && typeof _leadsViewMode!=='undefined' && _leadsViewMode==='pipeline' && typeof renderKanban==='function') renderKanban();
  if(failed && !$id('pageLeads')?.classList.contains('hidden') && typeof renderLeadsCurrentView==='function') renderLeadsCurrentView();
}
function tsSetStatus(id,key){
  if(!TS_BY_KEY[key]) return;
  const patch={TravelStatus:key};
  // A new follow-up defaults to tomorrow so it lands in "Follow-ups due" instead of nowhere.
  if(key==='follow_up_pending'){
    const lead=allLeads.find(l=>l.Id===id);
    if(!lead?.TravelFollowUpAt||String(lead.TravelFollowUpAt).slice(0,10)<TODAY){
      const d=new Date(); d.setDate(d.getDate()+1); patch.TravelFollowUpAt=d.toISOString().slice(0,10);
    }
  }
  return tsSave(id,patch);
}
function tsSetFollowUp(id,date){ return tsSave(id,{TravelFollowUpAt:date||''}); }

// Today page summary: how many inquiries sit in each open status, and follow-ups due.
function tsSummaryHtml(){
  const leads=typeof allLeads!=='undefined'?allLeads:[];
  if(!leads.length) return '';
  const counts={}; let due=0;
  leads.forEach(l=>{ const k=tsStatusOf(l).key; counts[k]=(counts[k]||0)+1; const f=tsFollowUpState(l); if(f==='overdue'||f==='today') due++; });
  const chips=TS_STATUSES.filter(([k])=>counts[k]).map(([k,l,i])=>`<span class="tv-chip" onclick="tsOpen('${k}')">${i} ${esc(l)}<b>${counts[k]}</b></span>`).join('');
  return `<div class="card" style="margin-bottom:14px"><div class="card-title">📌 Inquiry status
      <button class="btn-ghost" onclick="tsOpen('')" style="font-size:12px;font-weight:500;margin-left:auto">Status board →</button></div>
    ${due?`<div class="tv-banner" style="margin-bottom:10px;cursor:pointer" onclick="tsOpen('__overdue')">🔔 <b>${due}</b> follow-up${due===1?'':'s'} due today or overdue</div>`:''}
    <div class="tv-chips">${chips}</div></div>`;
}
function tsOpen(status){
  _tsFilter={status:status||'',owner:'',cat:'',dest:'',q:''}; _tsShown=TS_PAGE_SIZE;
  navigate('tvstatus');
}

/* ── Inquiries tab: one compact status dropdown per inquiry (list cards and table) ── */
function tsIsTravel(){ return clientRecord?.industry==='travel'; }
function tsInlineStatusHTML(l){
  if(!tsIsTravel()||!l) return '';
  tsInjectStyle();
  const st=tsStatusOf(l); const grp=TS_BY_KEY[st.key][3]; const f=tsFollowUpState(l);
  return `<div class="ts-inline" onclick="event.stopPropagation()">
    <select class="ts-sel ts-sel-inline ${grp}" aria-label="Travel status" onchange="tsInlineChange(${Number(l.Id)},this)">
      ${TS_STATUSES.map(s=>`<option value="${s[0]}"${st.key===s[0]?' selected':''}>${s[2]} ${esc(s[1])}</option>`).join('')}
    </select>${l.TravelStatus==='follow_up_pending'&&l.TravelFollowUpAt?`<span class="ts-due ${f==='overdue'?'overdue':f==='today'?'today':''}">⏰ ${esc(String(l.TravelFollowUpAt).slice(0,10))}</span>`:''}
  </div>`;
}
function tsInlineChange(id,sel){
  const s=TS_BY_KEY[sel.value]; if(!s) return;
  sel.className=`ts-sel ts-sel-inline ${s[3]}`;
  tsSetStatus(id,sel.value);
}

/* ── Service Category picker (Leads table and list, Status Board) ──
   Saves straight to the lead's ServiceCategory — the field the Leads category filter/chips, Home
   "Leads by category", Reports → 🗂️ Service Category, the inbox category chips and the per-user
   category access all read. A category saved before LEAD_CATEGORIES changed stays selectable. */
let _tsCatFieldReady=false;
// One colour per Service Category (its place in LEAD_CATEGORIES; a category not in the list gets one
// from its name), the same on the Pipeline cards, the Status Board and the Leads list.
const TS_CAT_COLORS=[['#DBEAFE','#1E40AF','#93C5FD'],['#DCFCE7','#166534','#86EFAC'],['#FEF3C7','#92400E','#FCD34D'],['#FCE7F3','#9D174D','#F9A8D4'],
  ['#EDE9FE','#5B21B6','#C4B5FD'],['#CCFBF1','#115E59','#5EEAD4'],['#FFEDD5','#9A3412','#FDBA74'],['#FFE4E6','#9F1239','#FDA4AF'],['#E0E7FF','#3730A3','#A5B4FC'],['#ECFCCB','#3F6212','#BEF264'],
  ['#F3E8FF','#6B21A8','#D8B4FE'],['#CFFAFE','#155E75','#67E8F9']];
function tsCatColor(cat){
  const cats=typeof LEAD_CATEGORIES!=='undefined'?LEAD_CATEGORIES:[];
  let i=cats.indexOf(cat);
  if(i<0){ i=0; for(const ch of String(cat)) i=(i*31+ch.charCodeAt(0))>>>0; }
  return TS_CAT_COLORS[i%TS_CAT_COLORS.length];
}
const tsCatStyle=cat=>{ if(!cat) return ''; const [bg,fg,bd]=tsCatColor(cat); return `--cat-bg:${bg};--cat-fg:${fg};--cat-bd:${bd}`; };
function tsCatOptions(cur){
  const cats=typeof LEAD_CATEGORIES!=='undefined'?LEAD_CATEGORIES:[];
  const opts=!cur||cats.includes(cur)?cats:[cur,...cats];
  return `<option value="">🗂️ No category</option>${opts.map(c=>`<option value="${esc(c)}"${c===cur?' selected':''}>${serviceCategoryIcon(c)} ${esc(c)}</option>`).join('')}`;
}
// 🗂 Pipeline card: the enquiry's Service Category as a coloured label, changed right on the card.
function tsCatPillHTML(l){
  if(!tsIsTravel()||!l) return '';
  const cur=String(l.ServiceCategory||'').trim();
  return `<select class="ts-catpill ${cur?'set':''}" style="${tsCatStyle(cur)}" draggable="false" data-lead="${Number(l.Id)}" aria-label="Service category" title="Service category — tap to change" onclick="event.stopPropagation()" onmousedown="event.stopPropagation()" ondragstart="event.preventDefault();event.stopPropagation()" onchange="tsSetCategory(${Number(l.Id)},this.value)">${tsCatOptions(cur)}</select>`;
}
function tsInlineCategoryHTML(l){
  if(!tsIsTravel()||!l) return '';
  tsInjectStyle();
  const cur=String(l.ServiceCategory||'').trim();
  return `<select class="ts-cat ${cur?'set':''}" style="${tsCatStyle(cur)}" data-lead="${Number(l.Id)}" aria-label="Service category" title="Service category" onclick="event.stopPropagation()" onchange="tsSetCategory(${Number(l.Id)},this.value)">
      ${tsCatOptions(cur)}
    </select>`;
}
async function tsSetCategory(id,cat){
  const lead=(typeof allLeads!=='undefined'?allLeads:[]).find(l=>l.Id===id);
  if(!lead) return;
  cat=String(cat||'').trim();
  const before=lead.ServiceCategory||'';
  if(before===cat) return;
  lead.ServiceCategory=cat;
  tsRefreshCategoryViews();
  try{
    if(!_tsCatFieldReady){ await ensureLeadsField('ServiceCategory'); _tsCatFieldReady=true; }
    await ncPatch(`${CONFIG.NOCODB_BASE}/api/v2/tables/${CONFIG.LEADS_TABLE_ID}/records`,{Id:id, ServiceCategory:cat});
    if(typeof _cacheLeads==='function') _cacheLeads(allLeads);
    if(typeof showToast==='function') showToast(cat?`Category set to ${cat}`:'Category cleared');
  }catch(e){
    lead.ServiceCategory=before;
    tsRefreshCategoryViews(true);
    if(typeof showToast==='function') showToast('Could not save category — '+e.message,'err');
  }
}
// Category counts (Leads chips, Home report, Status Board) follow the change. The Leads list is
// only redrawn when a category filter is on (the row may no longer belong) or a save failed.
function tsRefreshCategoryViews(failed){
  // Every category picker showing this lead takes the new colour at once.
  document.querySelectorAll('select.ts-cat[data-lead],select.ts-catpill[data-lead]').forEach(sel=>{
    const l=(typeof allLeads!=='undefined'?allLeads:[]).find(x=>Number(x.Id)===Number(sel.dataset.lead)); if(!l) return;
    const cur=String(l.ServiceCategory||'').trim();
    if(sel.value!==cur) sel.value=cur;
    sel.classList.toggle('set', !!cur); sel.setAttribute('style', tsCatStyle(cur));
  });
  if(_tsKbCat && typeof _leadsViewMode!=='undefined' && _leadsViewMode==='pipeline' && !$id('pageLeads')?.classList.contains('hidden') && typeof renderKanban==='function') renderKanban();
  if(!$id('pageLeads')?.classList.contains('hidden')){
    if(failed||$id('leadCategoryFilter')?.value){ if(typeof renderLeadsCurrentView==='function') renderLeadsCurrentView(); }
    else if(typeof renderLeadsCategoryChips==='function') renderLeadsCategoryChips();
  }
  if(!$id('pageTvstatus')?.classList.contains('hidden')&&(failed||_tsFilter.cat)) renderTravelStatus();
  if(typeof renderHome==='function') try{ renderHome(); }catch(e){}
}

/* ── Reports → 📌 Status Changes: every status change, date and time wise ── */
let _tsRpt={q:'', status:'', group:false, shown:300};
function tsRptRange(){
  const f=typeof _rptFilters!=='undefined'?_rptFilters:{period:'all'};
  const now=new Date(); let from=null, to=null;
  if(f.period==='today'){ from=new Date(now); from.setHours(0,0,0,0); }
  else if(f.period==='week'){ from=new Date(now); from.setDate(now.getDate()-now.getDay()); from.setHours(0,0,0,0); }
  else if(f.period==='month'){ from=new Date(now.getFullYear(),now.getMonth(),1); }
  else if(f.period==='year'){ from=new Date(now.getFullYear(),0,1); }
  else if(f.period==='custom'){ if(f.from) from=new Date(f.from+'T00:00:00'); if(f.to) to=new Date(f.to+'T23:59:59'); }
  return {from, to};
}
// Every change across all inquiries, newest first. Inquiries marked before the history was kept
// contribute their last change (TravelStatusAt/By) so they still show up.
function tsAllChanges(){
  const out=[];
  for(const l of (typeof allLeads!=='undefined'?allLeads:[])){
    const log=tsParseLog(l.TravelStatusLog);
    if(log.length) log.forEach(e=>{ if(e?.at&&TS_BY_KEY[e.to]) out.push({...e, lead:l}); });
    else if(l.TravelStatusAt&&TS_BY_KEY[l.TravelStatus]) out.push({at:l.TravelStatusAt, by:l.TravelStatusBy||'', from:'', to:l.TravelStatus, fu:l.TravelFollowUpAt||'', lead:l, legacy:true});
  }
  return out.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
}
function tsFmtDateTime(iso){
  try{ const d=new Date(iso); return {date:d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}), time:d.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}; }
  catch(e){ return {date:String(iso).slice(0,10), time:''}; }
}
function tsStatusChip(key){
  const s=TS_BY_KEY[key]; if(!s) return '<span class="ts-meta">—</span>';
  return `<span class="ts-chip ${s[3]}">${s[2]} ${esc(s[1])}</span>`;
}
function renderReportsTravelStatus(){
  tsInjectStyle();
  const el=$id('reportsContent'); if(!el) return;
  const {from,to}=tsRptRange();
  const member=$id('rptMember')?.value||'';
  const q=_tsRpt.q.trim().toLowerCase();
  const all=tsAllChanges().filter(c=>{
    const t=new Date(c.at);
    if(from&&t<from) return false;
    if(to&&t>to) return false;
    if(member&&!sameEmail(c.by,member)) return false;
    if(_tsRpt.status&&c.to!==_tsRpt.status) return false;
    if(q&&![c.lead.Name,c.lead.Phone,c.lead.Destination].some(v=>String(v||'').toLowerCase().includes(q))) return false;
    return true;
  });
  const leadsTouched=new Set(all.map(c=>c.lead.Id)).size;
  const count=k=>all.filter(c=>c.to===k).length;
  const row=c=>{ const dt=tsFmtDateTime(c.at); return `<tr>
      <td style="white-space:nowrap">${esc(dt.date)}</td><td style="white-space:nowrap">${esc(dt.time)}</td>
      <td><a href="#" onclick="openDetail(${Number(c.lead.Id)});return false"><b>${esc(tsLeadName(c.lead))}</b></a>${tsOriginBadge(c.lead)}<div class="ts-meta">${esc(tsPhone(c.lead))}</div></td>
      <td>${c.from?tsStatusChip(c.from):'<span class="ts-meta">—</span>'}</td>
      <td>${tsStatusChip(c.to)}${c.legacy?' <span class="ts-auto" title="Changed before status history was kept">last change</span>':''}</td>
      <td>${c.fu?esc(String(c.fu).slice(0,10)):'<span class="ts-meta">—</span>'}</td>
      <td>${esc(tsOwnerName(c.by))}</td></tr>`; };
  const head='<thead><tr><th>Date</th><th>Time</th><th>Inquiry</th><th>From</th><th>To</th><th>Follow-up</th><th>Changed by</th></tr></thead>';
  let body;
  if(_tsRpt.group){
    const byLead=new Map();
    all.forEach(c=>{ if(!byLead.has(c.lead.Id)) byLead.set(c.lead.Id,[]); byLead.get(c.lead.Id).push(c); });
    body=[...byLead.values()].slice(0,_tsRpt.shown).map(list=>{
      const l=list[0].lead;
      return `<div class="card" style="margin-bottom:10px;padding:12px 14px">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px">
          <span><a href="#" onclick="openDetail(${Number(l.Id)});return false"><b>${esc(tsLeadName(l))}</b></a>${tsOriginBadge(l)}</span>
          <span>Now: ${tsStatusChip(tsStatusOf(l).key)}</span></div>
        <div style="overflow-x:auto"><table class="leads-tbl ts-rpt-tbl">${head}<tbody>${list.map(row).join('')}</tbody></table></div></div>`;
    }).join('');
  } else {
    body=`<div class="card" style="padding:6px 8px"><div style="overflow-x:auto"><table class="leads-tbl ts-rpt-tbl">${head}<tbody>${all.slice(0,_tsRpt.shown).map(row).join('')}</tbody></table></div></div>`;
  }
  const more=(_tsRpt.group?leadsTouched:all.length)>_tsRpt.shown;
  el.innerHTML=`
    <div style="margin-bottom:12px"><div class="card-title" style="margin-bottom:0">📌 Status Changes</div>
      <div class="s-note">Every travel status change on an inquiry, by date and time. The period and member filters above apply (member = who changed it).</div></div>
    <div style="display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-bottom:14px">
      <div class="stat accent"><div class="stat-lbl">Status changes</div><div class="stat-val">${all.length}</div></div>
      <div class="stat"><div class="stat-lbl">Inquiries updated</div><div class="stat-val">${leadsTouched}</div></div>
      <div class="stat"><div class="stat-lbl">🎉 ${esc(TS_BY_KEY.booking_closed?.[1]||'Booking closed')}</div><div class="stat-val">${count('booking_closed')}</div></div>
      <div class="stat"><div class="stat-lbl">❌ Booking not done</div><div class="stat-val">${count('booking_not_done')}</div></div>
      <div class="stat"><div class="stat-lbl">⏰ Follow ups set</div><div class="stat-val">${count('follow_up_pending')}</div></div>
    </div>
    ${tsLostReasonsHTML(all)}
    <div class="ts-bar">
      <input class="form-input" id="tsRptSearch" placeholder="Search inquiry name or phone…" value="${esc(_tsRpt.q)}" oninput="tsRptSet('q',this.value)">
      <select class="form-input" onchange="tsRptSet('status',this.value)"><option value="">Any new status</option>
        ${TS_STATUSES.map(s=>`<option value="${s[0]}"${_tsRpt.status===s[0]?' selected':''}>${s[2]} ${esc(s[1])}</option>`).join('')}</select>
      <label class="ts-meta" style="display:flex;align-items:center;gap:6px;font-size:12.5px"><input type="checkbox" ${_tsRpt.group?'checked':''} onchange="tsRptSet('group',this.checked)"> Group by inquiry</label>
    </div>
    ${all.length?body:'<div class="card"><div class="ts-empty">No status changes in this period.</div></div>'}
    ${more?`<div style="text-align:center;padding:10px"><button class="btn-ghost" onclick="tsRptSet('shown',${_tsRpt.shown+300})">Show more</button></div>`:''}`;
  if(document.activeElement?.id!=='tsRptSearch' && _tsRpt._focus){ const s=$id('tsRptSearch'); if(s){ s.focus(); s.setSelectionRange(s.value.length,s.value.length); } }
  _tsRpt._focus=false;
}
// ❌ Why bookings were lost in the period: one bar per reason (changes to a lost status only).
function tsLostReasonsHTML(changes){
  const lost=changes.filter(c=>TS_LOST.has(c.to)); if(!lost.length) return '';
  const by={}; lost.forEach(c=>{ const r=String(c.reason||'').trim()||'No reason given'; by[r]=(by[r]||0)+1; });
  const rows=Object.entries(by).sort((a,b)=>b[1]-a[1]), max=rows[0][1];
  return `<div class="card" style="margin-bottom:14px;padding:14px 16px"><div class="card-title" style="font-size:14px;margin-bottom:10px">❌ Why bookings were lost <span class="ts-meta">(${lost.length})</span></div>
    ${rows.map(([r,n])=>`<div class="ts-lr" style="display:grid;grid-template-columns:minmax(120px,190px) 1fr 36px;gap:10px;align-items:center;margin:6px 0;font-size:13px"><span>${esc(r)}</span>
      <span style="height:10px;border-radius:6px;background:var(--line);overflow:hidden"><span style="display:block;height:100%;width:${Math.round(n/max*100)}%;background:#DC2626;border-radius:6px"></span></span><b style="text-align:right">${n}</b></div>`).join('')}</div>`;
}
function tsRptSet(k,v){
  _tsRpt[k]=v; if(k!=='shown') _tsRpt.shown=300;
  if(k==='q') _tsRpt._focus=true;
  renderReportsTravelStatus();
}

/* ── ⚙️ Customise stages (travel): rename, re-icon, recolour, reorder (drag or ▲▼), hide, add and
   remove the stages used by the Leads → Pipeline board and the 📌 Status Board. Saved in
   flow_json.travelStages as the full ordered list [{key,label,icon,grp,outcome,hidden}].
   Default stages keep their key, so leads in them are never touched; "won"/"lost" outcome of a
   default stage is fixed (it drives the lead's Won/Lost pipeline Stage). Added stages get a
   c_<slug> key and an outcome the admin picks. ── */
let _tseList=[], _tseDrag=-1;
function tsOpenStageEditor(){
  tsInjectStyle();
  _tseList=tsStageList(tsStageConfig()).map(s=>({...s}));
  let m=$id('modalTsStages');
  if(!m){
    m=document.createElement('div');
    m.className='modal'; m.id='modalTsStages'; m.style.width='640px'; m.style.maxWidth='calc(100vw - 24px)';
    m.innerHTML=`<span class="modal-drag"></span>
      <div class="modal-hd"><div class="modal-title">⚙️ Customise pipeline stages</div><button class="icon-btn" onclick="closeModal('modalTsStages')" aria-label="Close">✕</button></div>
      <div class="modal-body">
        <p class="tse-help">Used by the Pipeline board, the 📌 Status Board and every status picker. Drag <b>⠿</b> (or use ▲▼) to reorder, click the emoji or name to edit, pick a colour, and 👁 to hide a stage you don't use. Leads keep their stage when you rename it.</p>
        <p class="tse-help" style="margin-top:-4px">🧩 These stages also start <b>drip campaigns</b>: WhatsApp messages sent on a schedule when an inquiry enters a stage. <a href="#" onclick="closeModal('modalTsStages');if(typeof openCampaignBuilder==='function')openCampaignBuilder();return false" style="color:var(--accent);font-weight:600">Open the campaign builder →</a></p>
        <div class="tse-list" id="tseList"></div>
        <div class="tse-add">
          <input id="tseNewIcon" class="emo" placeholder="📌" maxlength="4" aria-label="New stage emoji" style="text-align:center">
          <input id="tseNewLabel" placeholder="New stage name, e.g. Visa applied" maxlength="40" onkeydown="if(event.key==='Enter')tsStageAdd()" aria-label="New stage name">
          <select id="tseNewOut" aria-label="New stage outcome"><option value="open">In progress</option><option value="won">Counts as won</option><option value="lost">Counts as lost</option></select>
          <button class="btn btn-secondary btn-sm" style="white-space:nowrap" onclick="tsStageAdd()">+ Add stage</button>
        </div>
        <div class="tse-err" id="tseErr"></div>
      </div>
      <div style="display:flex;gap:8px;padding:14px 22px 18px;flex-wrap:wrap">
        <button class="btn btn-primary" id="tseSave" onclick="tsStageSave()">Save stages</button>
        <button class="btn btn-secondary" onclick="tsStageReset()">Reset to defaults</button>
        <button class="btn btn-secondary" onclick="closeModal('modalTsStages')">Cancel</button>
      </div>`;
    document.body.appendChild(m);
  }
  $id('tseErr').textContent='';
  tsStageRows();
  if(typeof openModal==='function') openModal('modalTsStages'); else m.style.display='block';
}
function tsStageCount(key){ return (typeof allLeads!=='undefined'?allLeads:[]).filter(l=>tsStatusOf(l).key===key).length; }
function tsStageRows(){
  const el=$id('tseList'); if(!el) return;
  const last=_tseList.length-1;
  el.innerHTML=_tseList.map((s,i)=>{
    const locked=TS_LOCKED.has(s.key), n=tsStageCount(s.key);
    const out=s.outcome==='won'?'Won':s.outcome==='lost'?'Lost':'';
    return `<div class="tse-row tsb-c-${s.grp}${s.hidden?' off':''}" draggable="true" data-i="${i}" ondragstart="tsStageDragStart(event,${i})" ondragover="tsStageDragOver(event,${i})" ondragleave="this.classList.remove('dropbefore')" ondrop="tsStageDrop(event,${i})" ondragend="tsStageDragEnd()">
      <span class="tse-grip" title="Drag to reorder">⠿</span>
      <span class="tse-arrows"><button title="Move up" ${i===0?'disabled':''} onclick="tsStageMove(${i},-1)">▲</button><button title="Move down" ${i===last?'disabled':''} onclick="tsStageMove(${i},1)">▼</button></span>
      <input class="emo" value="${esc(s.icon)}" maxlength="4" aria-label="Emoji" oninput="_tseList[${i}].icon=this.value">
      <input value="${esc(s.label)}" maxlength="40" aria-label="Stage name" oninput="_tseList[${i}].label=this.value">
      <span class="tse-sw" role="group" aria-label="Colour">${TS_COLOURS.map(([g,gl])=>`<button type="button" class="tsb-c-${g}${s.grp===g?' on':''}" title="${gl}" aria-label="${gl}" aria-pressed="${s.grp===g}" onclick="tsStageSet(${i},'grp','${g}')"></button>`).join('')}</span>
      <span class="tse-end">
        ${out?`<span class="tse-out" title="Moving a lead here marks it ${out}">${out}</span>`:''}
        ${n?`<span class="ts-meta" title="Leads in this stage now" style="margin:0 4px">${n}</span>`:''}
        ${locked?'<span class="tse-ic" title="Always shown — the board uses this stage" style="cursor:default">🔒</span>':`<button class="tse-ic" title="${s.hidden?'Show this stage':'Hide this stage'}" onclick="tsStageSet(${i},'hidden',${!s.hidden})">${s.hidden?'🙈':'👁'}</button>`}
        ${s.base?'':`<button class="tse-ic" title="Delete stage" onclick="tsStageRemove(${i})">🗑️</button>`}
      </span>
    </div>`;
  }).join('');
}
function tsStageSet(i,k,v){ if(!_tseList[i]) return; _tseList[i][k]=v; tsStageRows(); }
function tsStageMove(i,d){ const j=i+d; if(j<0||j>=_tseList.length) return; [_tseList[i],_tseList[j]]=[_tseList[j],_tseList[i]]; tsStageRows(); }
function tsStageDragStart(e,i){ _tseDrag=i; try{ e.dataTransfer.effectAllowed='move'; e.dataTransfer.setData('text/plain',String(i)); }catch(x){} e.currentTarget.classList.add('drag'); }
function tsStageDragOver(e,i){ if(_tseDrag<0) return; e.preventDefault(); e.currentTarget.classList.add('dropbefore'); }
function tsStageDragEnd(){ _tseDrag=-1; document.querySelectorAll('.tse-row').forEach(r=>r.classList.remove('drag','dropbefore')); }
function tsStageDrop(e,i){
  e.preventDefault(); const from=_tseDrag; tsStageDragEnd();
  if(from<0||from===i) return;
  const [row]=_tseList.splice(from,1); _tseList.splice(from<i?i-1:i,0,row); tsStageRows();
}
function tsStageRemove(i){
  const s=_tseList[i]; if(!s||s.base) return;
  const n=tsStageCount(s.key);
  if(n&&!confirm(`${n} lead(s) are in "${s.label}". Delete the stage anyway? Those leads go back to New inquiry / First call done until you move them.`)) return;
  _tseList.splice(i,1); tsStageRows();
}
function tsStageAdd(){
  const err=$id('tseErr'), inp=$id('tseNewLabel'), label=inp.value.trim().slice(0,40);
  const slug=label.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,36);
  if(!label){ err.textContent='Type a stage name.'; return; }
  let key='c_'+(slug||'stage'), k=2; while(_tseList.some(s=>s.key===key)) key=`c_${(slug||'stage').slice(0,33)}_${k++}`;
  if(_tseList.some(s=>s.label.trim().toLowerCase()===label.toLowerCase())){ err.textContent='A stage with that name already exists.'; return; }
  const outcome=$id('tseNewOut').value||'open';
  const row={key,label,icon:$id('tseNewIcon').value.trim().slice(0,4)||'📌',grp:outcome==='won'?'green':outcome==='lost'?'red':'blue',outcome,hidden:false,base:false};
  // A new in-progress stage goes before the first won/lost stage; a won/lost one at the end of its group.
  const at=outcome==='open'?_tseList.findIndex(s=>s.outcome!=='open'):(()=>{ let j=-1; _tseList.forEach((s,x)=>{ if(s.outcome===outcome) j=x; }); return j>=0?j+1:-1; })();
  if(at>=0) _tseList.splice(at,0,row); else _tseList.push(row);
  inp.value=''; $id('tseNewIcon').value=''; err.textContent=''; tsStageRows();
  setTimeout(()=>{ const rows=document.querySelectorAll('.tse-row'); rows[at>=0?at:rows.length-1]?.scrollIntoView({block:'nearest'}); },0);
}
function tsStageReset(){
  if(!confirm('Reset to the default travel stages? Stages you added are removed (their leads go back to New inquiry / First call done).')) return;
  _tseList=tsStageList(null).map(s=>({...s})); tsStageRows();
}
async function tsStageSave(){
  const err=$id('tseErr'), btn=$id('tseSave');
  if(_tseList.some(s=>!String(s.label||'').trim())){ err.textContent='Every stage needs a name.'; return; }
  const clean=_tseList.map(s=>({key:s.key,label:String(s.label).trim().slice(0,40),icon:String(s.icon||'').trim().slice(0,4)||'📌',grp:s.grp,outcome:s.outcome,hidden:!!s.hidden,...tsColor(s)}));
  btn.disabled=true; err.textContent='';
  try{
    let flow={}; try{ flow=JSON.parse(clientRecord?.flow_json||'{}')||{}; }catch(e){}
    await patchClient({flow_json:JSON.stringify({...flow, travelStages:clean})});
    tsSyncStages(true);
    if(typeof closeModal==='function') closeModal('modalTsStages');
    if(typeof showToast==='function') showToast('✓ Pipeline stages saved');
    if($id('kanbanWrap')?.classList.contains('tsk-host')&&typeof renderKanban==='function') renderKanban();
    if($id('tsBody')) renderTravelStatus();
    if(typeof renderPipelineStagesSettings==='function') renderPipelineStagesSettings();
  }catch(e){ err.textContent='Could not save: '+(e?.message||e); }
  finally{ btn.disabled=false; }
}


/* ── 📅 Follow-up calendar: today's pending follow-ups (overdue first), then a month grid of every
   inquiry with a follow-up date. The board's filters (staff, service, destination, search) apply.
   A name opens the inquiry; its ⏰ moves the date. ── */
let _tsCalMonth='';            // 'YYYY-MM' shown in the grid
function tsCalShift(n){
  const [y,m]=(_tsCalMonth||TODAY.slice(0,7)).split('-').map(Number);
  const d=new Date(y, m-1+n, 1);
  _tsCalMonth=n===0?TODAY.slice(0,7):`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
  renderTravelStatus();
}
function tsCalHTML(list){
  const fus=list.filter(l=>tsStatusOf(l).key==='follow_up_pending'&&l.TravelFollowUpAt)
    .sort((a,b)=>String(a.TravelFollowUpAt).localeCompare(String(b.TravelFollowUpAt)));
  const byDay={}; fus.forEach(l=>{ const d=String(l.TravelFollowUpAt).slice(0,10); (byDay[d]=byDay[d]||[]).push(l); });
  const item=l=>{ const t=tsFuTime(l.TravelFollowUpAt), f=tsFollowUpState(l);
    return `<div class="tsc-it ${f}" data-lead="${Number(l.Id)}"><button class="tsc-nm" onclick="openDetail(${Number(l.Id)})" title="Open inquiry">${t?`<b>${esc(tsFmtTime(t))}</b> `:''}${esc(tsLeadName(l))}</button><button class="tsc-mv" onclick="tsPick(${Number(l.Id)},this,'date')" aria-label="Change follow-up date" title="Change date">⏰</button></div>`; };
  const due=fus.filter(l=>{ const f=tsFollowUpState(l); return f==='overdue'||f==='today'; });
  const month=_tsCalMonth||TODAY.slice(0,7);
  const [y,m]=month.split('-').map(Number);
  const first=new Date(y,m-1,1), days=new Date(y,m,0).getDate(), lead=(first.getDay()+6)%7; // weeks start Monday
  const cells=[];
  for(let i=0;i<lead;i++) cells.push('<div class="tsc-day off"></div>');
  for(let d=1; d<=days; d++){
    const iso=`${month}-${String(d).padStart(2,'0')}`, ls=byDay[iso]||[];
    cells.push(`<div class="tsc-day${iso===TODAY?' today':''}${iso<TODAY?' past':''}" data-day="${iso}"><div class="tsc-dn">${d}${ls.length?`<span class="tsc-n">${ls.length}</span>`:''}</div>${ls.slice(0,4).map(item).join('')}${ls.length>4?`<div class="ts-meta">+${ls.length-4} more</div>`:''}</div>`);
  }
  const title=first.toLocaleDateString([], {month:'long', year:'numeric'});
  const later=fus.filter(l=>String(l.TravelFollowUpAt).slice(0,10)>TODAY).length;
  return `<div class="tsc">
    <div class="tsc-today" aria-label="Today's follow-ups"><h3>🔔 Today's follow-ups <span class="ts-meta">${due.length} pending${later?` · ${later} upcoming`:''}</span></h3>
      ${due.length?due.map(item).join(''):'<div class="ts-meta">Nothing due today 🎉</div>'}</div>
    <div class="tsc-cal"><div class="tsc-nav"><button class="tsb-preset" onclick="tsCalShift(-1)" aria-label="Previous month">‹</button><b>${esc(title)}</b><button class="tsb-preset" onclick="tsCalShift(1)" aria-label="Next month">›</button><button class="tsb-preset" onclick="tsCalShift(0)">Today</button></div>
      <div class="tsc-grid">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=>`<div class="tsc-wd">${d}</div>`).join('')}${cells.join('')}</div></div>
  </div>`;
}
(function tsCalStyle(){
  if(typeof document==='undefined'||document.getElementById('tscStyle')) return;
  const st=document.createElement('style'); st.id='tscStyle';
  st.textContent=`.tsc{display:grid;grid-template-columns:260px 1fr;gap:14px;align-items:start}
.tsc-today,.tsc-cal{background:var(--card);border:1.5px solid var(--line);border-radius:12px;padding:12px}
.tsc-today h3{font-size:14px;margin:0 0 8px}
.tsc-nav{display:flex;gap:8px;align-items:center;margin-bottom:8px}.tsc-nav b{min-width:150px;text-align:center}
.tsc-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}
.tsc-wd{font-size:10.5px;font-weight:700;color:var(--muted);text-transform:uppercase;text-align:center}
.tsc-day{min-height:84px;border:1px solid var(--line);border-radius:8px;padding:4px;font-size:11.5px;overflow:hidden}
.tsc-day.off{border:none}.tsc-day.past{opacity:.75}.tsc-day.today{border-color:var(--accent);background:var(--accent-soft)}
.tsc-dn{font-weight:700;display:flex;justify-content:space-between}.tsc-n{background:var(--accent);color:#fff;border-radius:999px;padding:0 6px;font-size:10px}
.tsc-it{display:flex;align-items:center;gap:2px;margin-top:3px;border-radius:6px;background:var(--bg,rgba(0,0,0,.03))}
.tsc-it.overdue{background:#FEE2E2}.tsc-it.today{background:#FEF3C7}
.tsc-nm{flex:1;min-width:0;text-align:left;border:none;background:none;font:inherit;font-size:11.5px;color:inherit;cursor:pointer;padding:3px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tsc-mv{border:none;background:none;cursor:pointer;font-size:11px;padding:2px 4px}
.tsc-today .tsc-it{padding:2px}.tsc-today .tsc-nm{font-size:13px}
@media (max-width:767px){.tsc{grid-template-columns:1fr}.tsc-day{min-height:52px}.tsc-day .tsc-it{display:none}}`;
  document.head.appendChild(st);
})();

/* ── 📨 Auto follow-up messages (worker travel-followup-auto.js, run every morning). Saved on the
   account as clients.travel_followup_auto (JSON). Off until an admin turns it on. ── */
const TS_FUA_DEFAULT={enabled:false, after_days:2, max_followups:3, statuses:['quote_sent','follow_up_pending','not_reachable'],
  message:'Hi {name}, just checking in on your {destination} trip enquiry. Would you like us to go ahead, or change anything in the plan?',
  template:'', template_lang:'en', reply_stage:'auto', lost_after:true, move_on_reply:true};
function tsFuaCfg(){
  let v={}; try{ const raw=clientRecord?.travel_followup_auto; v=typeof raw==='string'?JSON.parse(raw||'{}'):(raw||{}); }catch(e){}
  return {...TS_FUA_DEFAULT, ...(v&&typeof v==='object'?v:{})};
}
function tsOpenFuaSettings(){
  tsInjectStyle();
  const c=tsFuaCfg();
  let m=$id('modalTsFua');
  if(!m){ m=document.createElement('div'); m.className='modal'; m.id='modalTsFua'; m.style.width='560px'; m.style.maxWidth='calc(100vw - 24px)'; document.body.appendChild(m); }
  const open=TS_STATUSES.filter(s=>s.outcome==='open');
  m.innerHTML=`<span class="modal-drag"></span>
    <div class="modal-hd"><div class="modal-title">📨 Auto follow-up messages</div><button class="icon-btn" onclick="closeModal('modalTsFua')" aria-label="Close">✕</button></div>
    <div class="modal-body" style="display:grid;gap:12px">
      <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" id="fuaOn" ${c.enabled?'checked':''}> Send follow-up messages automatically</label>
      <div class="ts-meta">Checked every morning. An inquiry that sits at one of the stages below with no reply from the customer gets a WhatsApp message every <b>N days</b>. When the customer replies it moves to the next active stage; after the last message with no reply it is marked <b>Lost</b> (reason "No response").</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap">
        <label>Every <input class="form-input" type="number" id="fuaDays" min="1" max="30" value="${Number(c.after_days)||2}" style="width:70px"> days</label>
        <label>Up to <input class="form-input" type="number" id="fuaMax" min="1" max="10" value="${Number(c.max_followups)||3}" style="width:70px"> messages</label>
      </div>
      <div><b style="font-size:12.5px">At these stages</b><div style="display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:4px">${open.map(([k,l,i])=>`<label style="font-size:13px"><input type="checkbox" class="fuaSt" value="${k}" ${c.statuses.includes(k)?'checked':''}> ${i} ${esc(l)}</label>`).join('')}</div></div>
      <label><b style="font-size:12.5px">Message</b> <span class="ts-meta">{name}, {destination} and {business} are filled in</span>
        <textarea class="form-input" id="fuaMsg" rows="3" maxlength="1000" style="width:100%">${esc(c.message)}</textarea></label>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><label style="flex:1;min-width:200px"><b style="font-size:12.5px">WhatsApp template</b> <span class="ts-meta">needed: follow-ups go out days after the last chat, when WhatsApp only allows an approved template ({{1}} = first name). The message above is used if the customer wrote in the last 24 hours.</span><input class="form-input" id="fuaTpl" value="${esc(c.template)}" placeholder="approved template name" style="width:100%"></label>
        <label><b style="font-size:12.5px">Language</b><input class="form-input" id="fuaLang" value="${esc(c.template_lang)}" style="width:80px"></label></div>
      <label><b style="font-size:12.5px">When the customer replies, move to</b>
        <select class="form-input" id="fuaReply"><option value="auto"${c.reply_stage==='auto'?' selected':''}>The usual next step (Quote sent → Negotiating, Not reachable → First call done…)</option>${open.map(([k,l,i])=>`<option value="${k}"${c.reply_stage===k?' selected':''}>${i} ${esc(l)}</option>`).join('')}</select></label>
      <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="fuaMove" ${c.move_on_reply!==false?'checked':''}> Move the enquiry on whenever the customer replies (Not reachable, Quote sent, Follow up pending), even before an auto message</label>
      <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="fuaLost" ${c.lost_after!==false?'checked':''}> Mark Lost when the last message gets no reply</label>
      <div class="tse-err" id="fuaErr"></div>
    </div>
    <div style="display:flex;gap:8px;padding:14px 22px 18px"><button class="btn btn-primary" id="fuaSave" onclick="tsSaveFua()">Save</button><button class="btn btn-secondary" onclick="closeModal('modalTsFua')">Cancel</button></div>`;
  if(typeof openModal==='function') openModal('modalTsFua'); else m.style.display='block';
}
async function tsSaveFua(){
  const v={enabled:!!$id('fuaOn')?.checked, after_days:Math.min(30,Math.max(1,Number($id('fuaDays').value)||2)), max_followups:Math.min(10,Math.max(1,Number($id('fuaMax').value)||3)),
    statuses:[...document.querySelectorAll('#modalTsFua .fuaSt:checked')].map(x=>x.value), message:String($id('fuaMsg').value||'').trim().slice(0,1000),
    template:String($id('fuaTpl').value||'').trim().slice(0,120), template_lang:String($id('fuaLang').value||'en').trim().slice(0,10)||'en', reply_stage:$id('fuaReply').value||'auto', lost_after:!!$id('fuaLost')?.checked, move_on_reply:!!$id('fuaMove')?.checked};
  const err=$id('fuaErr');
  if(v.enabled&&!v.statuses.length){ err.textContent='Pick at least one stage.'; return; }
  if(v.enabled&&!v.template){ err.textContent='Give the name of an approved WhatsApp template — without one, WhatsApp blocks messages sent more than 24 hours after the customer last wrote.'; return; }
  const prev=clientRecord.travel_followup_auto, raw=JSON.stringify(v);
  $id('fuaSave').disabled=true;
  try{
    if(typeof ensureClientField==='function') await ensureClientField('travel_followup_auto','LongText');
    await ncPatch(`${CONFIG.NOCODB_BASE}/api/v2/tables/${CONFIG.CLIENTS_TABLE_ID}/records`,{Id:Number(clientId), travel_followup_auto:raw});
    clientRecord.travel_followup_auto=raw;
    closeModal('modalTsFua'); renderTravelStatus();
    if(typeof showToast==='function') showToast(v.enabled?`📨 Auto follow-up messages on — every ${v.after_days} day${v.after_days===1?'':'s'}, up to ${v.max_followups}`:'Auto follow-up messages are off');
  }catch(e){ clientRecord.travel_followup_auto=prev; err.textContent='Could not save — '+e.message; }
  finally{ const b=$id('fuaSave'); if(b) b.disabled=false; }
}
