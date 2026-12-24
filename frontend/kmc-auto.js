/* ── KMC (kmc.html) part 2 — automation, sent documents, enquiry work ─────────────────────────────────
   Loaded before kmc.js, whose helpers it uses when called. Server: cloudflare-worker/kmc-crm.js.
     • 🤖 Automation page: rules (when … and … → do …), what they did, failures + retry, paused customers
     • lead panel: next follow-up, assignee, documents sent, traveller ID, calls, pause, remove from pipeline
     • pipeline: attention marks, filters (saved per device), moving many enquiries at once
     • reports: enquiries by stage, source, agent and campaign for a date range
     • receipts on WhatsApp                                                                          ── */

const AU={tab:'rules', data:null, act:null, err:''};
const COND_DEFS={
  stage_in:{label:'Stage is one of',type:'stages'}, no_reply_hours:{label:'No customer reply for (hours)',type:'number',max:8760}, in_stage_hours:{label:'In the same stage for (hours)',type:'number',max:8760},
  followups_done:{label:'All campaign follow-ups were sent, no reply',type:'yes'}, message_has:{label:'Message contains (comma-separated)',type:'text',on:'reply'},
  call_outcome_in:{label:'Last call outcome is',type:'outcomes'}, calls_at_least:{label:'Calls made, at least',type:'number',max:50},
  owner:{label:'Assigned agent',type:'select',options:[['none','Nobody'],['set','Someone']]}, no_followup:{label:'No next follow-up set',type:'yes'}, source_has:{label:'Source contains',type:'text'},
};
const ACT_DEFS={
  move:{label:'Move to stage',type:'stage'}, assign:{label:'Assign to',type:'agent'}, followup:{label:'Set a follow-up in (hours)',type:'number',max:2160},
  notify:{label:'Notify',type:'select',options:[['agent','The assigned agent'],['admin','The admin']]}, pause:{label:'Pause automation for (days)',type:'number',max:365},
};
const CALL_OUTCOMES=['Attempted','Answered','No Answer','Busy','Switched Off','Callback Requested','Interested','Not Interested','Wrong Number'];

/* ═════════ Stages: colours, the account's own stages ═════════ */
const CUSTOM_STAGES={};
function applyStageColors(){
  const saved=parseJSON(clientRecord?.flow_json,{})?.travelStages;
  Object.keys(CUSTOM_STAGES).forEach(k=>delete CUSTOM_STAGES[k]);
  KMC_STAGES.forEach(s=>{ s.c=KMC_DEFAULT_COLORS[s.key]; });
  (Array.isArray(saved)?saved:[]).forEach(s=>{
    const c=/^#[0-9a-f]{6}$/i.test(s?.color||'')?s.color:'';
    const mine=KMC_STAGES.find(x=>x.key===s?.key);
    if(mine){ if(c) mine.c=c; }
    else if(s?.key&&!OTHER_STAGES[s.key]&&!s.hidden) CUSTOM_STAGES[s.key]={label:s.label||s.key,icon:s.icon||'📌',c:c||'#94A3B8',outcome:s.outcome||'open'};
  });
  KMC_STAGES.forEach(s=>{ KST[s.key].c=s.c; });
}
const outcomeOf=k=>(KST[k]||CUSTOM_STAGES[k])?.outcome||(['ticket_issued','travelled'].includes(k)?'won':['booking_not_done','cancelled'].includes(k)?'lost':'open');
const stageChip=k=>`<span class="stg" style="--c:${KST[k]?.c||CUSTOM_STAGES[k]?.c||'#94A3B8'}">${esc(stageLabel(k))}</span>`;
async function saveStageColors(colors){
  let flow={}; try{ flow=JSON.parse(clientRecord?.flow_json||'{}')||{}; }catch(e){}
  const val=JSON.stringify({...flow, travelStages:(flow.travelStages||[]).map(s=>colors[s.key]?{...s,color:colors[s.key]}:s)});
  await ncPatch(`${NC}/api/v2/tables/${CLIENTS_TABLE}/records`,{Id:Number(clientId),flow_json:val});
  clientRecord.flow_json=val; applyStageColors(); render(); toast('Stage colours saved');
}

/* ═════════ Enquiry state ═════════ */
const inPipe=l=>visibleLead(l)&&l.OffPipeline!=='Yes';
// The next follow-up, "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" as entered (local time). Same rule as kmc-crm.js.
function nextFu(l){ const f=v=>{ const s=String(v||'').replace(' ','T').slice(0,16); return /^\d{4}-\d{2}-\d{2}/.test(s)?s:''; }; return (l.TravelStatus==='follow_up_pending'&&f(l.TravelFollowUpAt))||f(l.ReminderDate); }
const fuText=v=>v?fmtShort(v.slice(0,10))+(v.length>10?' '+v.slice(11):''):'';
const nowLocal=()=>{ const d=new Date(); return `${todayStr()}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; };
function fuState(l){ if(outcomeOf(stageOf(l))==='lost') return ''; const v=nextFu(l); if(!v) return ''; const t=todayStr(); if(v.slice(0,10)<t||(v.length>10&&v<nowLocal())) return 'over'; return v.slice(0,10)===t?'today':'later'; }
const callsOf=l=>{ const a=parseJSON(l.CallLog,[]); return Array.isArray(a)?a:[]; };
const lastActivity=l=>[l.LastMsgAt,l.LastCustomerMsgAt,l.TravelStatusAt,callsOf(l)[0]?.at||callsOf(l)[0]?.ts,l.Date||l.CreatedAt].map(v=>parseDate(v)).filter(Boolean).sort((a,b)=>b-a)[0]||null;
const waitingReply=l=>{ const i=parseDate(l.LastCustomerMsgAt), m=parseDate(l.LastMsgAt); return !!i&&(!m||m-i<1000); };
// What someone should do next with this enquiry ('' = nothing outstanding).
function pendingAction(l){
  const k=stageOf(l), o=outcomeOf(k); if(o==='lost') return '';
  if(fuState(l)==='over') return 'Follow-up overdue';
  if(waitingReply(l)) return 'Reply to the customer';
  if(o==='won') return k==='c_pax_details'?'Collect passenger details':k==='c_balance_pending'?'Collect the balance':'';
  if(!l.Owner) return 'Assign an agent';
  if(fuState(l)==='today') return 'Follow up today';
  if(k==='payment_pending') return 'Collect the advance';
  if(!nextFu(l)) return 'Set a follow-up';
  return '';
}
function sourceOf(l){
  const s=String(l.LeadSource||l.Source||'').trim(), v=lc(l.CreatedVia), t=lc(s);
  if(l.AdCampaign||/meta|ctwa|\bads?\b/.test(t)) return 'Meta Ads';
  if(/insta/.test(t)||String(l.Phone||'').startsWith('ig:')) return 'Instagram';
  if(/facebook|messenger/.test(t)) return 'Facebook';
  if(/web|site|form/.test(t+' '+v)) return 'Website';
  if(/manual|crm|dashboard|import/.test(t+' '+v)) return 'Manual';
  return s||'WhatsApp (direct)';
}

/* ═════════ Saving a lead ═════════ */
async function saveLead(l,patch,msg){
  const before={...l}; Object.assign(l,patch); render(); buildNav();
  try{
    for(const k of Object.keys(patch)) if(k!=='Id') await ensureLeadCol(k,k==='TravelStatusLog'?'LongText':'SingleLineText');
    await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:Number(l.Id),...patch});
    if(msg) toast(msg); return true;
  }catch(e){ Object.keys(l).forEach(k=>delete l[k]); Object.assign(l,before); render(); buildNav(); toast('Could not save: '+e.message,'err'); return false; }
}
function setFollowUp(id,then){
  const l=findLead(id); if(!l) return; const cur=nextFu(l);
  formModal({title:`⏰ Next follow-up — ${esc(leadName(l))}`, values:{d:cur.slice(0,10)||addDays(todayStr(),1), t:cur.length>10?cur.slice(11):'10:00'},
    fields:[{k:'d',label:'Date',type:'date',req:true},{k:'t',label:'Time',type:'time'}], saveLabel:'Save follow-up',
    note:`${l.Owner?esc(staffName(l.Owner)):'The admin (nobody is assigned)'} is reminded when it is due. It stays on the list until it is done or rescheduled.`,
    onSave:async v=>{ const at=v.t?`${v.d}T${v.t}`:v.d; if((v.t?at:v.d+'T23:59')<nowLocal()) throw new Error('Pick a time in the future.'); await saveLead(l,{ReminderDate:at,TravelFollowUpAt:at},'Follow-up saved'); then&&then(); }});
}
async function doneFollowUp(id,then){ const l=findLead(id); if(l&&await saveLead(l,{ReminderDate:'',TravelFollowUpAt:''},'Follow-up done')) then&&then(); }
function offPipeline(id,off){
  const l=findLead(id); if(!l) return;
  if(!off) return saveLead(l,{OffPipeline:''},'Back in the pipeline').then(async ok=>{ if(ok) await holdLead(id,{off:true},null,true); openLead(id); });
  modal({title:'Remove from the pipeline?', body:`<p><b>${esc(leadName(l))}</b> leaves the pipeline, the follow-up lists and call lists, and automation rules stop for them. The customer record, chat, bookings and history are kept, and you can put them back at any time.</p>`,
    foot:`<button class="btn" data-close>Cancel</button><button class="btn primary" data-yes>Remove from pipeline</button>`,
    onOpen:bg=>bg.querySelector('[data-yes]').onclick=async()=>{ closeOverlays(); if(await saveLead(l,{OffPipeline:'Yes'},'Removed from the pipeline — the record is kept')) await holdLead(id,{},null,true); }});
}

/* ═════════ Lead panel: added sections ═════════ */
function leadKv(l){
  const fu=nextFu(l), s=fuState(l), act=pendingAction(l), last=lastActivity(l);
  return `<div><span>Next follow-up</span><b ${s==='over'?'style="color:var(--red)"':''}>${fu?esc(fuText(fu)):'Not set'}</b></div><div><span>Last activity</span><b>${last?esc(fmtDT(last.toISOString())):'—'}</b></div>
    <div><span>To do next</span><b>${esc(act||'Nothing outstanding')}</b></div><div><span>Source</span><b>${esc(sourceOf(l))}</b>${l.AdCampaign?`<div class="small muted">${esc(l.AdCampaign)}</div>`:''}</div><div><span>Traveller ID</span><b data-tno>…</b></div>`;
}
function leadExtras(l){
  const calls=callsOf(l), fu=nextFu(l);
  return `<div class="card"><div class="card-h"><h3>Work on this enquiry</h3></div><div class="flt">
      <button class="btn sm" data-fu>⏰ ${fu?'Reschedule follow-up':'Set follow-up'}</button>${fu?'<button class="btn sm green" data-fudone>✓ Follow-up done</button>':''}
      <label class="small muted">Assigned to</label><select class="inp" data-assign><option value="">Nobody</option>${team().map(t=>`<option value="${esc(t.email)}" ${t.email===lc(l.Owner)?'selected':''}>${esc(t.name)}</option>`).join('')}</select>
      <button class="btn sm" data-hold hidden></button><button class="btn sm" data-off>${l.OffPipeline==='Yes'?'↩ Put back in the pipeline':'Remove from pipeline'}</button></div></div>
    <div class="card"><div class="card-h"><h3>📎 Documents sent</h3></div><div data-docs class="small muted">Loading…</div></div>
    ${calls.length?`<div class="card"><div class="card-h"><h3>📞 Calls</h3><span class="small muted">${calls.length}</span></div><div class="tbl-wrap"><table><tbody>${calls.slice(0,15).map(c=>`<tr><td class="small nowrap">${esc(fmtDT(c.at||c.ts||c.date))}</td><td class="small b">${esc(c.outcome||'')}</td><td class="small">${esc(c.note||c.notes||'')}</td><td class="small muted">${esc(staffName(c.by||c.agent))}</td></tr>`).join('')}</tbody></table></div></div>`:''}`;
}
const docStatus=d=>`<span class="pill ${d.status==='sent'?'green':d.status==='failed'?'red':'amber'}" ${d.error?`title="${esc(d.error)}"`:''}>${esc(d.status==='sent'?'Sent':d.status==='failed'?'Failed':'Sending')}</span>`;
function docRows(list,{lead=false}={}){
  return `<div class="tbl-wrap"><table><tbody>${list.map(d=>`<tr ${lead&&d.lead_id?`class="click" data-lead="${d.lead_id}"`:''}><td class="small nowrap">${esc(fmtDT(d.at))}</td><td class="small"><b>${esc(d.title||d.doc_key)}</b><div class="muted">${esc(d.kind)}${d.attempt>1?` · resent (${d.attempt})`:''} · to ${esc(d.recipient||'')}</div></td><td>${docStatus(d)}${d.error?`<div class="small muted">${esc(d.error)}</div>`:''}</td><td class="small muted">${esc(staffName(d.sent_by))}</td></tr>`).join('')}</tbody></table></div>`;
}
function wireLead(o,id){
  const l=findLead(id), again=()=>{ if(document.body.contains(o)) openLead(id); };
  o.querySelector('[data-fu]').onclick=()=>setFollowUp(id,again);
  o.querySelector('[data-fudone]')?.addEventListener('click',()=>doneFollowUp(id,again));
  o.querySelector('[data-assign]').onchange=e=>saveLead(l,{Owner:e.target.value},e.target.value?`Assigned to ${staffName(e.target.value)}`:'Unassigned').then(again);
  o.querySelector('[data-off]').onclick=()=>offPipeline(id,l.OffPipeline!=='Yes');
  const put=(sel,html)=>{ const x=o.querySelector(sel); if(x) x.innerHTML=html; return x; };
  kmc('/traveller?lead_id='+Number(id)).then(d=>put('[data-tno]',esc(d.traveller_no||'—'))).catch(()=>put('[data-tno]','—'));
  kmc('/docs?lead_id='+Number(id)).then(d=>put('[data-docs]',d.docs?.length?docRows(d.docs):'No itinerary, quotation or receipt sent yet.')).catch(()=>put('[data-docs]','Could not load.'));
  kmc('/automation').then(d=>{
    const h=(d.holds||[]).find(x=>Number(x.lead_id)===Number(id)), b=o.querySelector('[data-hold]'); if(!b) return; b.hidden=false;
    b.textContent=h?'▶ Resume automation':'⏸ Pause automation'; b.title=h?`Paused by ${staffName(h.by)}${h.until?' until '+fmtDT(h.until):''}`:'Stops rules and campaign messages for this customer only';
    b.onclick=()=>h?holdLead(id,{off:true},again):formModal({title:`⏸ Pause automation — ${esc(leadName(l))}`, values:{days:''}, fields:[{k:'days',label:'For how long',type:'select',blank:'Until someone resumes it',options:[[1,'1 day'],[3,'3 days'],[7,'1 week'],[30,'30 days']]}], saveLabel:'Pause',
      note:'Rules and campaign messages stop for this customer. History is kept, and follow-up reminders still come.', onSave:v=>holdLead(id,{days:Number(v.days)||0},again)});
  }).catch(()=>{});
}
async function holdLead(id,body,then,quiet){ try{ await kmc('/automation/hold',{lead_id:Number(id),...body}); if(!quiet) toast(body.off?'Automation resumed':'Automation paused for this customer'); then&&then(); }catch(e){ if(body.off||quiet) toast('Automation could not be '+(body.off?'resumed':'paused')+': '+e.message,'err'); else throw e; } }

/* ═════════ Receipt on WhatsApp ═════════ */
const sentText=x=>`${x.title||'This document'} was already sent${x.recipient?' to '+x.recipient:''} on ${fmtDT(x.at)}${x.sent_by?' by '+staffName(x.sent_by):''}.`;
async function sendReceipt(id){
  let d; try{ d=await kmc('/receipt?id='+Number(id)); }catch(e){ return toast(e.message,'err'); }
  const r=d.receipt, first=String(r.passenger.name).split(' ')[0];
  const m=modal({title:`🧾 Receipt ${esc(r.receipt_no)}`, body:`<div class="kv"><div><span>Traveller</span><b>${esc(r.passenger.name)}</b><div class="small muted">${esc(r.traveller_no)}</div></div><div><span>Total package</span><b>${money(r.package_cost)}</b></div>
      <div><span>Previous payments</span><b>${money(r.previous_total)}</b></div><div><span>This payment</span><b>${money(r.amount)}</b></div><div><span>Remaining balance</span><b>${money(r.balance)}</b></div></div>
      <div class="field" style="margin-top:12px"><label>Message sent with the receipt</label><textarea data-msg rows="5" maxlength="900">${esc(`Hello ${first}, thank you! We have received ${money(r.amount)} for ${r.trip?.name||'your trip'}${r.departure?.depart_date?` (departing ${fmtDate(r.departure.depart_date)})`:''}. ${r.balance>0?`Remaining balance: ${money(r.balance)}.`:'Your package is fully paid.'} Your receipt ${r.receipt_no} is attached.`)}</textarea><div class="hint">More than 24 hours after the customer's last message, WhatsApp allows only the approved receipt template with a link, so this text is not used then.</div></div><div class="err-box hidden" data-err></div>`,
    foot:`<button class="btn" data-close>Close</button><button class="btn" data-print>🖨️ Print / PDF</button>${r.passenger.phone?'<button class="btn primary" data-send>💬 Send on WhatsApp</button>':'<span class="small muted">Add a phone number to send it</span>'}`});
  m.querySelector('[data-print]').onclick=()=>printReceipt(id);
  const b=m.querySelector('[data-send]'), errB=m.querySelector('[data-err]'); if(!b) return;
  const send=async resend=>{
    b.disabled=true; errB.classList.add('hidden');
    try{ await kmc('/receipt/send',{id:Number(id),message:m.querySelector('[data-msg]').value,resend}); m.remove(); toast('Receipt sent on WhatsApp'); }
    catch(e){
      b.disabled=false; const last=e.data?.last;
      if(e.code==='already_sent'&&last&&last.status!=='sending'&&!resend){ if(confirm(sentText(last)+'\n\nSend it again?')) return send(last.attempt); return; }
      errB.textContent=e.message; errB.classList.remove('hidden');
    }
  };
  b.onclick=()=>send(0);
}

/* ═════════ Pipeline: filters and moving many ═════════ */
const PX={agent:'', source:'', from:'', to:'', need:'', sel:null};   // sel: a Set while choosing
const savedFilters=()=>{ const a=parseJSON(localStorage.getItem('kmc_filters_'+clientId),[]); return Array.isArray(a)?a:[]; };
const NEEDS=[['noagent','No agent assigned'],['nofu','No next follow-up'],['over','Follow-up overdue'],['reply','Waiting for our reply']];
function pipeMatch(l){
  if(PX.agent&&(PX.agent==='none'?!!l.Owner:lc(l.Owner)!==PX.agent)) return false;
  if(PX.source&&sourceOf(l)!==PX.source) return false;
  const day=localDay(l.Date||l.CreatedAt); if(PX.from&&day<PX.from) return false; if(PX.to&&day>PX.to) return false;
  if(PX.need){ const open=outcomeOf(stageOf(l))==='open'; if(PX.need==='noagent') return open&&!l.Owner; if(PX.need==='nofu') return open&&!nextFu(l); if(PX.need==='over') return fuState(l)==='over'; if(PX.need==='reply') return open&&waitingReply(l); }
  return true;
}
function pipeBar(L){
  const srcs=[...new Set(L.map(sourceOf))].sort(), sv=savedFilters(), on=PX.agent||PX.source||PX.from||PX.to||PX.need||PF.q||PF.stage||PF.mine;
  const nOn=['need','agent','source','from','to'].filter(k=>PX[k]).length;
  return `<div class="flt fold ${filtersOpen?'open':''}" id="pxBar"><button type="button" class="btn fold-b" data-fold aria-expanded="${filtersOpen}">☰ Filters${nOn?` · ${nOn} on`:''}</button><select class="inp" data-px="need"><option value="">All enquiries</option>${NEEDS.map(([k,t])=>`<option value="${k}" ${PX.need===k?'selected':''}>${t}</option>`).join('')}</select>
    <select class="inp" data-px="agent"><option value="">Any agent</option><option value="none" ${PX.agent==='none'?'selected':''}>Nobody</option>${team().map(t=>`<option value="${esc(t.email)}" ${PX.agent===t.email?'selected':''}>${esc(t.name)}</option>`).join('')}</select>
    <select class="inp" data-px="source"><option value="">Any source</option>${srcs.map(s=>`<option ${PX.source===s?'selected':''}>${esc(s)}</option>`).join('')}</select>
    <label class="small muted">Enquired</label><input class="inp" type="date" data-px="from" value="${PX.from}" aria-label="Enquired from"><span class="muted dash">–</span><input class="inp" type="date" data-px="to" value="${PX.to}" aria-label="Enquired to">
    ${sv.length?`<select class="inp" id="pxSaved"><option value="">Saved filters</option>${sv.map((s,i)=>`<option value="${i}">${esc(s.name)}</option>`).join('')}</select>`:''}
    ${on?'<button class="btn sm" id="pxSave">Save filter</button><button class="btn sm" id="pxClear">Clear</button>':''}
    <button class="btn sm ${PX.sel?'primary':''}" id="pxSel">${PX.sel?'Done selecting':'☑ Select many'}</button></div>
    ${PX.sel?`<div class="notice flt" id="pxBulk"><b>${PX.sel.size} selected</b><button class="btn sm" data-bulk="all">Select all shown</button><button class="btn sm" data-bulk="move">Move to stage…</button><button class="btn sm" data-bulk="assign">Assign to…</button><button class="btn sm" data-bulk="off">Remove from pipeline…</button></div>`:''}`;
}
function wirePipeBar(el,shownIds){
  wireFold(el);
  el.querySelectorAll('[data-px]').forEach(i=>i.onchange=()=>{ PX[i.dataset.px]=i.value; renderPipeline(); });
  const on=(id,fn)=>{ const b=$(id); if(b) b.onclick=fn; };
  on('pxClear',()=>{ Object.assign(PX,{agent:'',source:'',from:'',to:'',need:''}); Object.assign(PF,{q:'',mine:false,stage:''}); renderPipeline(); });
  on('pxSave',()=>formModal({title:'Save this filter', fields:[{k:'name',label:'Name',req:true,span:true}], onSave:async v=>{ const {sel,...f}=PX; localStorage.setItem('kmc_filters_'+clientId,JSON.stringify([...savedFilters().filter(s=>s.name!==v.name),{name:v.name,px:f,pf:{...PF}}].slice(-20))); renderPipeline(); toast('Filter saved on this device'); }}));
  const sv=$('pxSaved'); if(sv) sv.onchange=()=>{ const s=savedFilters()[sv.value]; if(s){ Object.assign(PX,s.px); Object.assign(PF,s.pf); renderPipeline(); } };
  on('pxSel',()=>{ PX.sel=PX.sel?null:new Set(); renderPipeline(); });
  el.querySelectorAll('[data-pick]').forEach(c=>{ c.onclick=e=>e.stopPropagation(); c.onchange=()=>{ const id=Number(c.dataset.pick); c.checked?PX.sel.add(id):PX.sel.delete(id); $('pxBulk').querySelector('b').textContent=PX.sel.size+' selected'; }; });
  el.querySelectorAll('[data-bulk]').forEach(b=>b.onclick=()=>{ if(b.dataset.bulk==='all'){ shownIds.forEach(i=>PX.sel.add(Number(i))); return renderPipeline(); } bulk(b.dataset.bulk); });
}
function bulk(kind){
  const list=[...PX.sel].map(findLead).filter(Boolean), n=list.length; if(!n) return toast('Tick some enquiries first','err');
  const many=`${n} enquir${n===1?'y':'ies'}`;
  const run=async(make,word,after)=>{
    let ok=0, bad=0;
    for(let i=0;i<list.length;i+=5) await Promise.all(list.slice(i,i+5).map(async l=>{ const p=make(l); if(!p){ return; } try{ await ncPatch(`${NC}/api/v2/tables/${LEADS_TABLE}/records`,{Id:Number(l.Id),...p}); Object.assign(l,p); ok++; if(after) await after(l); }catch(e){ bad++; } }));
    PX.sel=new Set(); render(); buildNav(); toast(`${ok} ${word}${bad?` · ${bad} could not be saved`:''}${n-ok-bad?` · ${n-ok-bad} already there`:''}`,bad?'err':'');
  };
  if(kind==='assign') return formModal({title:`Assign ${many}`, fields:[{k:'o',label:'Assign to',type:'select',options:team().map(t=>[t.email,t.name]),req:true,span:true}], saveLabel:`Assign ${n}`, onSave:v=>run(l=>lc(l.Owner)===v.o?null:{Owner:v.o},'assigned')});
  if(kind==='off') return formModal({title:`Remove ${many} from the pipeline`, fields:[], note:'The customer records, chats and history are kept.', saveLabel:`Remove ${n}`, onSave:async()=>{ await ensureLeadCol('OffPipeline'); await run(()=>({OffPipeline:'Yes'}),'removed from the pipeline',l=>holdLead(l.Id,{},null,true)); }});
  formModal({title:`Move ${many}`, fields:[{k:'s',label:'New stage',type:'select',options:KMC_STAGES.filter(s=>s.key!=='booking_closed').map(s=>[s.key,s.label]),req:true},{k:'r',label:'Reason (only for Lost)',type:'select',options:LOST_REASONS},{k:'d',label:'Callback date (only for Follow-up Pending)',type:'date'}],
    note:'Confirmed is not in this list: each booking is confirmed on its own, once its advance is recorded.', saveLabel:`Move ${n}`,
    onSave:async v=>{ if(v.s==='lost'&&!v.r) throw new Error('Choose the reason.'); if(v.s==='follow_up_pending'&&!v.d) throw new Error('Choose the callback date.');
      await ensureStageCols(); await run(l=>stageOf(l)===v.s?null:stagePatch(l,v.s,{...(v.s==='lost'?{TravelLostReason:v.r}:{}),...(v.s==='follow_up_pending'?{TravelFollowUpAt:v.d}:{})}),'moved'); }});
}

/* ═════════ 🤖 Automation page ═════════ */
async function loadAuto(){ AU.err=''; try{ AU.data=await kmc('/automation'); if(AU.tab!=='rules'&&AU.tab!=='paused') AU.act=await kmc('/activity'+(AU.tab==='failed'?'?status=failed':'')); }catch(e){ AU.err=e.message; } if(page==='automation') paintAuto(); }
function renderAutomation(){ paintAuto(); loadAuto(); }
function condText(c){ const d=COND_DEFS[c.k]; if(!d) return c.k; if(d.type==='stages') return `stage is ${c.v.map(stageLabel).join(' / ')}`; if(d.type==='yes') return d.label.toLowerCase(); if(d.type==='outcomes') return `last call: ${c.v.join(' / ')}`; if(d.type==='select') return `${d.label.toLowerCase()}: ${d.options.find(o=>o[0]===c.v)?.[1].toLowerCase()}`; return d.label.replace(/ \((hours|days|comma-separated)\)/,'').toLowerCase()+' '+c.v+(/hours/.test(d.label)?' h':''); }
function actText(a){ return a.k==='move'?`move to ${stageLabel(a.v)}`:a.k==='assign'?`assign to ${a.v==='round_robin'?'the next agent in turn':staffName(a.v)}`:a.k==='followup'?`follow-up in ${a.v} h`:a.k==='notify'?`notify ${a.v==='agent'?'the agent':'the admin'}`:`pause automation ${a.v} day${a.v===1?'':'s'}`; }
function paintAuto(){
  const el=$('page-automation'), d=AU.data, admin=K.role==='admin', s=d?.settings||{};
  const tabs=[['rules','Rules'],...(admin?[['activity','Activity'],['failed',`Failed${d?.failed?` (${d.failed})`:''}`]]:[]),['paused',`Paused customers${d?.holds?.length?` (${d.holds.length})`:''}`]];
  let body='<div class="card empty">Loading…</div>';
  if(AU.err) body=`<div class="notice bad">Could not load: ${esc(AU.err)} <button class="btn sm" id="auRetry">Try again</button></div>`;
  else if(d&&AU.tab==='rules') body=`
    <div class="card"><div class="flt"><b>${s.rules_paused?'⏸ All rules are paused':'▶ Rules are running'}</b>${admin?`<button class="btn sm" id="auPause">${s.rules_paused?'Resume all rules':'Pause all rules'}</button>`:''}<span class="grow"></span>
      <label class="small muted" for="auCool">Leave a stage a teammate set alone for</label><input class="inp" id="auCool" type="number" min="0" max="2160" value="${s.cooldown_hours??72}" style="width:80px" ${admin?'':'disabled'}><span class="small muted">hours, or until the customer writes</span></div></div>
    ${d.rules.length?`<div class="tbl-wrap"><table><thead><tr><th>Priority</th><th>Rule</th><th>When</th><th>Do</th><th>On</th><th></th></tr></thead><tbody>${d.rules.map(r=>`<tr class="${r.enabled?'':'off'}"><td class="b">${r.priority}</td><td><b>${esc(r.name)}</b></td>
      <td class="small">${r.trigger_on==='reply'?'A customer message comes in':'Checked every 15 minutes'}${r.conditions.map(c=>`<div>and ${esc(condText(c))}</div>`).join('')}</td><td class="small">${r.actions.map(a=>`<div>${esc(actText(a))}</div>`).join('')}</td>
      <td><input type="checkbox" data-ron="${r.id}" ${r.enabled?'checked':''} ${admin?'':'disabled'} aria-label="${esc(r.name)} on"></td><td class="nowrap">${admin?`<button class="btn sm" data-redit="${r.id}">✏️ Edit</button> <button class="btn sm danger" data-rdel="${r.id}" aria-label="Delete rule">🗑️</button>`:''}</td></tr>`).join('')}</tbody></table></div>`:'<div class="card empty">No rules yet.</div>'}
    <div class="notice">The lowest priority number goes first. When two rules want different things for the same enquiry, only the first one acts. Messages per stage are set up in 💧 Drip Builder; they stop when the customer replies or the stage changes.</div>`;
  else if(d&&AU.tab==='paused') body=d.holds.length?`<div class="tbl-wrap"><table><thead><tr><th>Customer</th><th>Until</th><th>Paused by</th><th></th></tr></thead><tbody>${d.holds.map(h=>{ const l=findLead(h.lead_id); return `<tr class="click" data-lead="${h.lead_id}"><td class="b">${esc(l?leadName(l):'Enquiry #'+h.lead_id)}</td><td class="small">${h.until?esc(fmtDT(h.until)):'Someone resumes it'}</td><td class="small">${esc(h.by==='auto'?'A rule':staffName(h.by))}</td><td><button class="btn sm" data-resume="${h.lead_id}">▶ Resume</button></td></tr>`; }).join('')}</tbody></table></div>`:'<div class="card empty">Automation is not paused for any customer. Pause it from a customer\'s panel.</div>';
  else if(d&&AU.act) body=activityHtml();
  el.innerHTML=`<div class="phead"><div class="tile">🤖</div><div><h1>Automation</h1><div class="sub">Rules that move, assign and follow up enquiries — and a record of what they did</div></div><div class="grow"></div>${admin?'<button class="btn primary" id="auNew">➕ New rule</button>':''}</div>
    <div class="tabs">${tabs.map(([k,t])=>`<button class="${AU.tab===k?'on':''}" data-at="${k}">${esc(t)}</button>`).join('')}</div>${body}`;
  el.querySelectorAll('[data-at]').forEach(b=>b.onclick=()=>{ AU.tab=b.dataset.at; AU.act=null; paintAuto(); loadAuto(); });
  const on=(id,ev,fn)=>{ const x=$(id); if(x) x[ev]=fn; };
  const act=async(fn,msg)=>{ try{ await fn(); if(msg) toast(msg); }catch(e){ toast(e.message,'err'); } loadAuto(); };
  on('auRetry','onclick',loadAuto); on('auNew','onclick',()=>editRule());
  on('auPause','onclick',()=>act(()=>kmc('/settings',{settings:{rules_paused:!s.rules_paused}}),s.rules_paused?'Rules are running again':'All rules are paused'));
  on('auCool','onchange',e=>act(()=>kmc('/settings',{settings:{cooldown_hours:Number(e.target.value)}}),'Saved'));
  el.querySelectorAll('[data-ron]').forEach(c=>c.onchange=()=>act(()=>kmc('/automation/rule',{id:Number(c.dataset.ron),enabled:c.checked}),c.checked?'Rule is on':'Rule is off'));
  el.querySelectorAll('[data-redit]').forEach(b=>b.onclick=()=>editRule(d.rules.find(r=>r.id===Number(b.dataset.redit))));
  el.querySelectorAll('[data-rdel]').forEach(b=>b.onclick=()=>{ const r=d.rules.find(x=>x.id===Number(b.dataset.rdel)); if(confirm(`Delete the rule "${r.name}"? What it already did stays in Activity.`)) act(()=>kmc('/automation/rule',{id:r.id,delete:true}),'Rule deleted'); });
  el.querySelectorAll('[data-resume]').forEach(b=>b.onclick=()=>holdLead(b.dataset.resume,{off:true},loadAuto));
  el.querySelectorAll('[data-rtry]').forEach(b=>b.onclick=()=>{ b.disabled=true; act(()=>kmc('/automation/retry',{id:Number(b.dataset.rtry)}),'Done'); });
  wirePage(el);
}
// One list, newest first: rule runs, stage moves people made, WhatsApp messages, documents, reminders.
function activityHtml(){
  const a=AU.act, failed=AU.tab==='failed', nm=id=>{ const l=findLead(id); return l?leadName(l):id?'Enquiry #'+id:'—'; };
  const pill=(s,t)=>`<span class="pill ${s==='failed'?'red':['sent','delivered','read','done'].includes(s)?'green':'amber'}">${esc(t||s)}</span>`;
  const word={sent:'Sent',delivered:'Delivered',read:'Read',failed:'Failed',pending:'Pending',sending:'Pending',queued:'Pending',done:'Done'};
  const rows=[
    ...a.runs.map(r=>({at:r.at,id:r.lead_id,who:r.rule_name,what:r.to_stage||parseJSON(r.actions,[]).some(x=>x.k==='move')?`${stageLabel(r.from_stage)} → ${r.to_stage?stageLabel(r.to_stage):'not moved'}`:parseJSON(r.actions,[]).map(actText).join(', '),st:pill(r.status,word[r.status]),err:r.error,btn:r.status==='failed'?`<button class="btn sm" data-rtry="${r.id}">Retry</button>`:''})),
    ...a.docs.map(r=>({at:r.at,id:r.lead_id,who:staffName(r.sent_by),what:`${r.title||r.kind} to ${r.recipient||''}`,st:docStatus(r),err:r.error})),
    ...a.messages.map(r=>({at:r.at,id:r.lead_id,who:r.sender_name||(r.sender_type==='human'?'Team':'Bot / campaign'),what:'WhatsApp: '+(r.content||'message'),st:pill(lc(r.status),word[lc(r.status)]||'Sent'),err:r.error})),
    ...(a.reminders||[]).map(r=>({at:r.at,id:r.lead_id,who:'Reminder',what:`Follow-up due ${fuText(r.due)} → ${staffName(r.sent_to)}`,st:pill('done','Sent')})),
    ...(failed?[]:leads.flatMap(l=>{ const g=parseJSON(l.TravelStatusLog,[]); return (Array.isArray(g)?g:[]).filter(x=>!x.rule).slice(0,10).map(x=>({at:x.at,id:l.Id,who:x.by==='auto'?'Automation':staffName(x.by),what:`${stageLabel(x.from||'new')} → ${stageLabel(x.to)}`,st:pill('done','Moved')})); })),
  ].sort((x,y)=>String(y.at||'').localeCompare(String(x.at||''))).slice(0,300);
  return rows.length?`<div class="tbl-wrap"><table><thead><tr><th>When</th><th>Customer</th><th>What</th><th>Who / which rule</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(r=>`<tr class="click" ${r.id?`data-lead="${r.id}"`:''}><td class="small nowrap">${esc(fmtDT(r.at))}</td><td class="b small">${esc(nm(r.id))}</td><td class="small">${esc(r.what)}</td><td class="small">${esc(r.who)}</td><td>${r.st}${r.err?`<div class="small muted">${esc(r.err)}</div>`:''}</td><td>${r.btn||''}</td></tr>`).join('')}</tbody></table></div>
    ${failed?'<div class="notice">Retry repeats a failed rule. For a message WhatsApp refused, open the customer and send it again from the chat.</div>':''}`:`<div class="card empty">${failed?'Nothing has failed. 🎉':'Nothing recorded yet.'}</div>`;
}
function editRule(r){
  const allStages=[...KMC_STAGES,...Object.entries(CUSTOM_STAGES).map(([key,s])=>({key,...s}))];
  const st={trigger_on:r?.trigger_on||'timer', conditions:(r?.conditions||[{k:'stage_in',v:[]}]).map(x=>({...x})), actions:(r?.actions||[{k:'move',v:''}]).map(x=>({...x}))};
  const opts=(list,v)=>list.map(([k,t])=>`<option value="${esc(k)}" ${String(v)===String(k)?'selected':''}>${esc(t)}</option>`).join('');
  const val=(def,v)=>def.type==='stages'?`<div class="chips">${allStages.map(s=>`<label class="chip"><input type="checkbox" value="${s.key}" ${(v||[]).includes(s.key)?'checked':''}> ${esc(s.label)}</label>`).join('')}</div>`
    :def.type==='outcomes'?`<div class="chips">${CALL_OUTCOMES.filter(o=>o!=='Attempted').map(o=>`<label class="chip"><input type="checkbox" value="${o}" ${(v||[]).includes(o)?'checked':''}> ${o}</label>`).join('')}</div>`
    :def.type==='stage'?`<select class="inp" data-v><option value="">Choose a stage</option>${opts(allStages.map(s=>[s.key,s.label]),v)}</select>`
    :def.type==='agent'?`<select class="inp" data-v><option value="">Choose who</option>${opts([['round_robin','Next agent in turn'],...team().map(t=>[t.email,t.name])],v)}</select>`
    :def.type==='select'?`<select class="inp" data-v><option value="">Choose</option>${opts(def.options,v)}</select>`:def.type==='yes'?'':`<input class="inp" data-v type="${def.type}" ${def.type==='number'?`min="1" max="${def.max}"`:''} value="${esc(v??'')}">`;
  const row=(kind,defs,x,i)=>`<div class="rl" data-row="${kind}" data-i="${i}"><select class="inp" data-kind>${Object.entries(defs).filter(([k,d])=>!d.on||d.on===st.trigger_on||k===x.k).map(([k,d])=>`<option value="${k}" ${k===x.k?'selected':''}>${esc(d.label)}</option>`).join('')}</select>${val(defs[x.k],x.v)}<button class="btn sm" data-rm aria-label="Remove">✕</button></div>`;
  const m=modal({title:r?'Edit rule':'New rule', wide:true, body:`<div class="g2"><div class="field"><label>Name</label><input data-n value="${esc(r?.name||'')}" maxlength="80"></div><div class="field"><label>Priority (1 goes first)</label><input data-p type="number" min="1" max="999" value="${r?.priority||50}"></div></div>
    <div class="field" style="margin-top:10px"><label>When</label><select data-t>${opts([['timer','Checked every 15 minutes'],['reply','A customer message comes in']],st.trigger_on)}</select></div>
    <h4 style="margin:14px 0 6px">And all of these are true</h4><div data-c></div><button class="btn sm" data-addc>➕ Condition</button><h4 style="margin:14px 0 6px">Then</h4><div data-a></div><button class="btn sm" data-adda>➕ Action</button><div class="err-box hidden" data-err></div>`,
    foot:'<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save rule</button>'});
  const read=()=>['conditions','actions'].forEach(kind=>{ const defs=kind==='conditions'?COND_DEFS:ACT_DEFS; st[kind]=[...m.querySelectorAll(`[data-row="${kind}"]`)].map(x=>{ const k=x.querySelector('[data-kind]').value, d=defs[k]; return {k,v:['stages','outcomes'].includes(d.type)?[...x.querySelectorAll('input:checked')].map(c=>c.value):d.type==='yes'?true:x.querySelector('[data-v]')?.value||''}; }); });
  const paint=()=>{
    m.querySelector('[data-c]').innerHTML=st.conditions.map((x,i)=>row('conditions',COND_DEFS,x,i)).join(''); m.querySelector('[data-a]').innerHTML=st.actions.map((x,i)=>row('actions',ACT_DEFS,x,i)).join('');
    m.querySelectorAll('[data-row]').forEach(x=>{ const list=st[x.dataset.row], i=Number(x.dataset.i);
      x.querySelector('[data-kind]').onchange=e=>{ const k=e.target.value; read(); st[x.dataset.row][i]={k,v:''}; paint(); }; x.querySelector('[data-rm]').onclick=()=>{ read(); st[x.dataset.row].splice(i,1); paint(); }; });
  };
  m.querySelector('[data-addc]').onclick=()=>{ read(); st.conditions.push({k:'no_reply_hours',v:24}); paint(); };
  m.querySelector('[data-adda]').onclick=()=>{ read(); st.actions.push({k:'notify',v:'agent'}); paint(); };
  m.querySelector('[data-t]').onchange=e=>{ read(); st.trigger_on=e.target.value; paint(); };
  m.querySelector('[data-save]').onclick=async e=>{ read(); const b=e.currentTarget, er=m.querySelector('[data-err]'); b.disabled=true;
    try{ await kmc('/automation/rule',{id:r?.id||undefined,name:m.querySelector('[data-n]').value.trim(),priority:Number(m.querySelector('[data-p]').value)||50,enabled:r?r.enabled:true,...st}); m.remove(); toast('Rule saved'); loadAuto(); }
    catch(x){ er.textContent=x.message; er.classList.remove('hidden'); b.disabled=false; } };
  paint();
}

/* ═════════ Enquiry reports ═════════ */
const ER={from:'',to:'',campaign:''};
const ENQ_TABS=[['enq_stage','🧭 Enquiries by stage'],['enq_source','📣 By source'],['enq_campaign','🎯 By campaign'],['enq_agent','👤 By agent']];
const reached=(l,k)=>{ const g=parseJSON(l.TravelStatusLog,[]); return stageOf(l)===k||k==='new'||(Array.isArray(g)&&g.some(x=>x.to===k||x.from===k)); };
const enqLeads=()=>leads.filter(visibleLead).filter(l=>{ const d=localDay(l.Date||l.CreatedAt); return (!ER.from||d>=ER.from)&&(!ER.to||d<=ER.to)&&(!ER.campaign||l.AdCampaign===ER.campaign); });
function enqReport(kind){
  const L=enqLeads(), pct=(a,b)=>b?Math.round(a*100/b)+'%':'—', wonL=x=>x.filter(l=>outcomeOf(stageOf(l))==='won').length;
  const cols=['Enquiries','Qualified','No response','Confirmed','Lost','Confirmed %'];
  const row=x=>[x.length,x.filter(l=>reached(l,'c_qualified')).length,x.filter(l=>stageOf(l)==='c_no_response').length,wonL(x),x.filter(l=>outcomeOf(stageOf(l))==='lost').length,pct(wonL(x),x.length)];
  const by=f=>{ const m=new Map(); L.forEach(l=>{ const k=f(l); if(!m.has(k)) m.set(k,[]); m.get(k).push(l); }); return [...m].sort((a,b)=>b[1].length-a[1].length); };
  if(kind==='enq_stage'){ const rows=[...KMC_STAGES.map(s=>[s.label,L.filter(l=>stageOf(l)===s.key).length,L.filter(l=>reached(l,s.key)).length,pct(L.filter(l=>reached(l,s.key)).length,L.length)])]; const other=L.filter(l=>!KST[stageOf(l)]).length; if(other) rows.push(['Other stages',other,other,pct(other,L.length)]); return ['Enquiries by stage',['Stage','In this stage now','Ever reached it','Share of all enquiries'],rows]; }
  if(kind==='enq_source') return ['Enquiries by source',['Source',...cols],by(sourceOf).map(([k,x])=>[k,...row(x)])];
  if(kind==='enq_campaign') return ['Enquiries by campaign',['Campaign',...cols],by(l=>l.AdCampaign||'No campaign recorded').map(([k,x])=>[k,...row(x)])];
  return ['Performance by agent',['Agent',...cols,'Calls logged','Follow-ups pending','Follow-ups overdue'],by(l=>lc(l.Owner)).map(([k,x])=>[k?staffName(k):'Nobody assigned',...row(x),x.reduce((s,l)=>s+callsOf(l).length,0),x.filter(l=>['today','later'].includes(fuState(l))).length,x.filter(l=>fuState(l)==='over').length])];
}
function enqFilterBar(){ const c=[...new Set(leads.map(l=>l.AdCampaign).filter(Boolean))].sort(); return `<div class="flt"><label class="small muted">Enquired</label><input class="inp" type="date" data-er="from" value="${ER.from}" aria-label="From"><span class="muted">–</span><input class="inp" type="date" data-er="to" value="${ER.to}" aria-label="To">${c.length?`<select class="inp" data-er="campaign"><option value="">All campaigns</option>${c.map(x=>`<option ${ER.campaign===x?'selected':''}>${esc(x)}</option>`).join('')}</select>`:''}<span class="small muted">${enqLeads().length} enquiries</span></div>`; }
const enqFilterText=()=>`Enquired ${ER.from||'…'} – ${ER.to||'…'}${ER.campaign?' · '+ER.campaign:''}`;
