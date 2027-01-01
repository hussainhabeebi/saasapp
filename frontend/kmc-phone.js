/* ── KMC in the phone app (m.html): ⚡ Prime attention ───────────────────────────────────────────────
   Loaded by m.html only for KMC accounts; uses its helpers. Six lists of open enquiries:
     Not Called · First Call Done · No Answer · Call Back · Follow-up Pending  — an enquiry is in one of these
     Unanswered — our WhatsApp message has had no reply for a day (separate from calls, so it may overlap)
   A tap on Call is saved at once as an ATTEMPT, never as an answered call. What happened is asked when the
   person returns and is written onto that same call entry, so one call is never counted twice.
   Server side (reminders when a callback is due, rules): cloudflare-worker/kmc-crm.js.              ── */
const KmcPhone=(()=>{
 const TABS=[['new','Not Called','#2563EB'],['first','First Call Done','#0D9488'],['noans','No Answer','#D97706'],['cb','Call Back','#7C3AED'],['fu','Follow-up Pending','#CA8A04'],['unans','Unanswered','#BE185D']];
 const NOANS=new Set(['No Answer','Voicemail','Busy','Switched Off']);
 const OUT=[['Interested','👍 Interested'],['Not Interested','👎 Not interested'],['No Answer','📵 No answer'],['Callback Requested','🔁 Call back'],['Answered','✅ Spoke, decide later']];
 const F={status:'',stage:'',agent:'',from:'',to:''},stagesKey=`lv_m_kmc_stages_${clientId}`;
 const STAGE_FIELDS=['Stage','TravelStatus','TravelStatusAt','TravelStatusBy','TravelStatusLog','TravelFollowUpAt','ReminderDate'];
 let tab='new',open=false,shown=8,stages=[],pending=Promise.resolve(),outcome='';
 try{stages=JSON.parse(localStorage.getItem(stagesKey)||'[]')}catch{}
 const pad=n=>String(n).padStart(2,'0'),local=(d=new Date())=>`${localDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
 const calls=l=>parseCallLog(l.CallLog),last=l=>calls(l)[0]||null,stage=k=>stages.find(s=>s.key===k);
 function stageKey(l){const s=String(l.Stage||'').toLowerCase(),t=String(l.TravelStatus||''),o=stage(t)?.outcome;return(s==='won'||s==='converted')&&o!=='won'?'booking_closed':s==='lost'&&o!=='lost'?'lost':stage(t)?t:'new'}
 // The next follow-up in local time — same rule as kmc-crm.js kmcNextFollowUp.
 function fu(l){const f=v=>{const s=String(v||'').replace(' ','T').slice(0,16);return/^\d{4}-\d{2}-\d{2}/.test(s)?s:''};return(l.TravelStatus==='follow_up_pending'&&f(l.TravelFollowUpAt))||f(l.ReminderDate)}
 const overdue=l=>{const v=fu(l);return!!v&&(v.length>10?v<=local():v<localDay())};
 const fuText=v=>{const d=new Date(v.length>10?v:v+'T00:00');return isNaN(d)?v:d.toLocaleDateString('en-GB',{day:'numeric',month:'short'})+(v.length>10?', '+d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'')};
 const isOpen=l=>isOpenLead(l)&&l.OffPipeline!=='Yes'&&(stage(stageKey(l))?.outcome||'open')==='open';
 const T=v=>Date.parse(v||'')||0;
 const noReply=l=>stageKey(l)==='c_no_response'||(T(l.LastMsgAt)>T(l.LastCustomerMsgAt)+1000&&Date.now()-T(l.LastMsgAt)>864e5);
 function where(l){
  const o=last(l)?.outcome||'',f=fu(l);
  if(o==='Callback Requested'&&f)return'cb';
  if(NOANS.has(o)&&(!f||overdue(l)))return'noans';
  if(f)return'fu';
  if(!o&&!calls(l).length)return'new';
  if(NOANS.has(o))return'noans';
  return['new','first_call','not_reachable'].includes(stageKey(l))?'first':'';
 }
 // How long it has been waiting, for "oldest first".
 const since=(l,k)=>k==='cb'||k==='fu'?T(fu(l)):k==='unans'?T(l.LastMsgAt):k==='new'?T(leadArrived(l)):T(last(l)?.at);
 function matches(l){
  if(F.status&&(F.status==='none'?calls(l).length:last(l)?.outcome!==F.status))return false;
  if(F.stage&&stageKey(l)!==F.stage)return false;
  if(F.agent&&(F.agent==='none'?l.Owner:!sameEmail(l.Owner,F.agent)))return false;
  const d=leadArrived(l)?localDay(new Date(leadArrived(l))):'';
  return!(F.from&&d<F.from)&&!(F.to&&d>F.to);
 }
 function lists(){
  const out=Object.fromEntries(TABS.map(t=>[t[0],[]]));
  for(const l of allLeads.filter(leadVisibilityFilter()).filter(isOpen).filter(matches)){const w=where(l);if(w)out[w].push(l);if(noReply(l))out.unans.push(l)}
  const hot=l=>l.Score==='Hot'?1:0;
  for(const k in out)out[k].sort((a,b)=>overdue(b)-overdue(a)||hot(b)-hot(a)||since(a,k)-since(b,k));
  return out;
 }
 const agent=e=>e?(getTeamMembers().find(m=>sameEmail(m.email,e))?.name||String(e).split('@')[0]):'No agent';
 const chip=(t,c)=>`<span class="kp-chip" style="--c:${c}">${esc(t)}</span>`;
 function row(l,k){
  const f=fu(l),late=overdue(l),s=stage(stageKey(l)),c=last(l),t=TABS.find(x=>x[0]===k),contact=Math.max(T(c?.at),T(l.LastMsgAt));
  const label=k==='first'?(c?.outcome==='Attempted'?'Call Attempted':'First Call Done'):t[1];
  return leadRowHtml(l,undefined,{tag:'',below:`<span class="kp-x">${chip(label,t[2])}${chip(s?.label||'New Enquiry',s?.color||'#64748B')}<span>👤 ${esc(agent(l.Owner))}</span>${contact?`<span>Last contact ${esc(timeAgo(new Date(contact).toISOString()))}</span>`:''}${f?`<span class="${late?'late':''}">⏰ ${late?'Overdue · ':''}${esc(fuText(f))}</span>`:''}</span>`}).replace('class="lead"',`class="lead${late?' kp-late':''}"`);
 }
 function render(){
  if(!allLeads.length)return;
  const L=lists(),list=L[tab],card=$id('attn'),n=Object.values(F).filter(Boolean).length,opt=(v,t,cur)=>`<option value="${esc(v)}"${v===cur?' selected':''}>${esc(t)}</option>`;
  const sx=card.querySelector('.kp-tabs')?.scrollLeft||0;
  card.classList.remove('hidden');
  card.innerHTML=`<div class="attn-h"><b>⚡ Prime attention</b><span style="display:flex;gap:10px;align-items:center"><small>Call these first</small><button class="kp-f${n?' on':''}" aria-expanded="${open}" onclick="window.KmcPhone?.toggle()">Filter${n?` (${n})`:''}</button></span></div>
   ${open?`<div class="kp-flt"><label>Call status<select data-f="status">${opt('','Any',F.status)}${opt('none','Never called',F.status)}${['Attempted',...OUT.map(o=>o[0])].map(o=>opt(o,o,F.status)).join('')}</select></label><label>Stage<select data-f="stage">${opt('','Any',F.stage)}${stages.filter(s=>s.outcome==='open').map(s=>opt(s.key,s.label,F.stage)).join('')}</select></label>
    <label>Agent<select data-f="agent">${opt('','Any',F.agent)}${opt('none','No agent',F.agent)}${getTeamMembers().map(m=>opt(m.email,m.name,F.agent)).join('')}</select></label><label>Enquired from<input type="date" data-f="from" value="${F.from}"></label><label>Enquired to<input type="date" data-f="to" value="${F.to}"></label><button class="kp-f" onclick="window.KmcPhone?.clear()">Clear</button></div>`:''}
   <div class="kp-tabs" role="tablist">${TABS.map(([k,t,c])=>`<button role="tab" aria-selected="${k===tab}" class="${k===tab?'on':''}" style="--c:${c}" data-k="${k}" onclick="window.KmcPhone?.tab('${k}')"><b>${L[k].length}</b>${t}${L[k].some(overdue)?'<i title="Something is overdue"></i>':''}</button>`).join('')}</div>
   <div id="attnList">${list.length?list.slice(0,shown).map(l=>row(l,tab)).join('')+(list.length>shown?`<button class="more-btn" onclick="window.KmcPhone?.more()">Show more (${list.length-shown})</button>`:''):`<div class="empty">Nothing waiting here${n?' with this filter':''}.</div>`}</div>`;
  card.querySelector('.kp-tabs').scrollLeft=sx;
  card.querySelectorAll('[data-f]').forEach(e=>e.onchange=()=>{F[e.dataset.f]=e.value;render()});
  try{localStorage.setItem(attnKey,card.innerHTML)}catch{}
 }
 // ── Calls ──
 async function writeLog(l,change,entry,extra={}){
  let log;try{log=parseCallLog((await api(`${leadsUrl()}/${l.Id}?fields=CallLog`))?.CallLog)}catch{log=calls(l)}
  log=change(log);const CallLog=JSON.stringify(log);
  await apiSend(leadsUrl(),'PATCH',{Id:l.Id,CallLog,...extra},{appendCall:entry,label:'Call log'});
  Object.assign(l,extra,{CallLog});delete l._called;delete l._last;
  // The Worker moves the stage to match the outcome (kmc-crm.js kmcCallPatch): show it here and in Chats now.
  if(entry.outcome!=='Attempted'){
   try{const f=await api(`${leadsUrl()}/${l.Id}?fields=${STAGE_FIELDS.join(',')}`);for(const k of STAGE_FIELDS)if(f&&k in f)l[k]=f[k]}catch{}
   if(frame())post({sync:l.Id});
  }
 }
 const same=(a,b)=>a.at===b.at&&sameEmail(a.by,b.by);
 function attempt(l,start){
  const e={outcome:'Attempted',duration:'',notes:'',date:new Date(start).toLocaleString(),at:new Date(start).toISOString(),by:myEmail,src:'dial'};
  pending=writeLog(l,log=>log.some(x=>same(x,e))?log:[e,...log],e).then(()=>{render();renderLeads()}).catch(()=>{});// the outcome sheet writes it again if this failed
 }
 function stagePatch(l,to,extra={}){
  const at=new Date().toISOString(),from=stageKey(l),o=stage(to)?.outcome,s=String(l.Stage||'').toLowerCase();let log=[];try{log=JSON.parse(l.TravelStatusLog||'[]')}catch{}if(!Array.isArray(log))log=[];
  return{TravelStatus:to,TravelStatusAt:at,TravelStatusBy:myEmail,TravelStatusLog:JSON.stringify([{at,by:myEmail,from,to,...(extra.TravelLostReason?{reason:extra.TravelLostReason}:{})},...log].slice(0,200)),...extra,
   ...(o==='won'&&!['won','converted'].includes(s)?{Stage:'won'}:o==='lost'&&s!=='lost'?{Stage:'lost'}:o==='open'&&['won','converted','lost'].includes(s)?{Stage:'new'}:{})}; // an open stage reopens a closed enquiry
 }
 function sheet(id,start){
  const l=findLead(id);if(!l)return;callLeadId=String(id);callStart=start||0;outcome='';
  const o=(list,cur)=>list.map(s=>`<option value="${esc(s.key)}"${s.key===cur?' selected':''}>${esc(s.label)}</option>`).join(''),tm=new Date(Date.now()+864e5),now=stage(stageKey(l)),won=now?.outcome==='won'?now:null; // a booked customer stays booked unless another stage is picked
  $id('callSheet').innerHTML=`<div class="grab"></div><div class="ls-head"><span class="av" style="${avStyle(l.Name||l.Phone)}">${esc((String(l.Name||l.Phone||'?').trim()[0]||'?').toUpperCase())}</span><div style="min-width:0"><h2>What happened?</h2><small>${esc(l.Name||'')} · ${esc(l.Phone||'')}</small></div><button class="icon ls-x" title="Close" onclick="dismissCall()">✕</button></div>
   <div class="oc">${OUT.map(([k,t])=>`<button data-o="${k}">${t}</button>`).join('')}</div>
   <div class="kv kp-r hidden" data-r="when"><span id="kpWhenL">Call back on</span><input type="datetime-local" id="kpWhen" value="${local(tm).slice(0,14)}00"></div>
   <div class="kv kp-r hidden" data-r="stage"><span>Move to stage</span><select id="kpStage">${won?`<option value="${esc(won.key)}" selected>${esc(won.label)} (no change)</option>`:''}${o(stages.filter(s=>s.outcome==='open'&&s.key!=='c_no_response'),won?'':'c_qualified')}</select></div>
   <div class="kv kp-r hidden" data-r="no"><span>Move to stage</span><select id="kpNo">${stage('lost')?'':'<option value="">Choose</option>'}${o(stages.filter(s=>s.outcome!=='won'),'lost')}</select></div>
   <textarea class="cs-notes" id="csNotes" placeholder="Notes (optional)"></textarea><div class="kp-err" id="kpErr" role="alert"></div><button class="cs-save" id="csSave" disabled>Save</button>`;
  $id('callSheet').querySelectorAll('.oc button').forEach(b=>b.onclick=()=>{outcome=b.dataset.o;$id('callSheet').querySelectorAll('.oc button').forEach(x=>x.classList.toggle('on',x===b));
   const show={'Callback Requested':['when'],'Interested':['stage'],'Not Interested':['no']}[outcome]||[];$id('callSheet').querySelectorAll('.kp-r').forEach(r=>r.classList.toggle('hidden',!show.includes(r.dataset.r)));$id('csSave').disabled=false});
  $id('csSave').onclick=()=>save(l,start);
  showSheet('callSheet');
 }
 async function save(l,start){
  const err=t=>{$id('kpErr').textContent=t},b=$id('csSave'),extra={},had=fu(l);let when='';
  if(outcome==='Callback Requested'){when=$id('kpWhen').value.slice(0,16);if(!when||when<=local())return err('Choose a date and time in the future.');extra.ReminderDate=when;if(l.TravelStatus==='follow_up_pending')extra.TravelFollowUpAt=when}
  if(outcome==='Interested'){const to=$id('kpStage').value;Object.assign(extra,to!==stageKey(l)?stagePatch(l,to):{TravelStatus:to})} // the stage chosen here is always sent, so the Worker never picks one
  if(outcome==='Not Interested'){const to=$id('kpNo').value;if(!to)return err('Choose the new status.');Object.assign(extra,to!==stageKey(l)?stagePatch(l,to,stage(to)?.outcome==='lost'?{TravelLostReason:'Not interested'}:{}):{TravelStatus:to})}
  // They were reached: the callback or follow-up that was due is done. No answer leaves it waiting.
  if(['Interested','Not Interested','Answered'].includes(outcome)&&had&&(overdue(l)||had.slice(0,10)===localDay()||outcome==='Not Interested'))Object.assign(extra,{ReminderDate:'',TravelFollowUpAt:''});
  b.disabled=true;err('');await pending;
  const e={outcome,duration:'',notes:$id('csNotes').value.trim(),date:new Date(start||Date.now()).toLocaleString(),at:new Date(start||Date.now()).toISOString(),by:myEmail,outcomeAt:extra.TravelStatusAt||new Date().toISOString(),...(when?{callback:when}:{}),...(start?{src:'dial',secs:Math.max(0,Math.round((Date.now()-start)/1000))}:{src:'manual'})};
  try{
   if(!l.Owner)await claimIfUnowned(l,'Call log');
   await writeLog(l,log=>{const i=log.findIndex(x=>same(x,e));return i<0?[e,...log]:log.map((x,j)=>j===i?{...x,...e}:x)},e,extra);
   try{localStorage.removeItem(callKey())}catch{}
   closeSheets();toast(when?'Call back set — you will be reminded':'Call saved ✓');
   if(outcome==='No Answer')noAnswerFollowUp(l);
   renderTeam();render();renderLeads();
  }catch(x){b.disabled=false;err('Not saved. Check your connection and try again.')}
 }
 // ── Home: quick actions and upcoming trips. Each opens straight at the job in kmc.html. ──
 const dayText=d=>{const n=Math.round((new Date(d+'T12:00')-new Date(localDay()+'T12:00'))/864e5);return n===0?'Today':n===1?'Tomorrow':`in ${n} days`};
 const nice=d=>new Date(d+'T12:00').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'});
 let tripsAt=0;
 async function trips(force){
  if(!force&&Date.now()-tripsAt<60000)return;tripsAt=Date.now();
  let d;try{d=await api('/kmc/data')}catch{tripsAt=0;return}
  if(!Array.isArray(d?.departures))return;
  let box=$id('kmcTrips');if(!box){box=document.createElement('div');box.id='kmcTrips';$id('attn').before(box)}
  const c=d.can||{},cur=d.settings?.currency||'INR',m=n=>(cur==='INR'?'₹':cur+' ')+(Number(n)||0).toLocaleString('en-IN'),name=x=>d.trips.find(t=>t.id===x.trip_id)?.name||x.code;
  const all=d.departures.filter(x=>x.depart_date>=localDay()&&x.status!=='Cancelled').sort((a,b)=>a.depart_date<b.depart_date?-1:1),go=h=>`onclick="openStandalone('kmc:${h}')"`;
  const acts=[['record','do-pay','💳','Record payment'],['record','do-update','✏️','Update payment'],['money','do-dues','💰','Pending balances'],['passengers','do-pax','➕','Add passenger']].filter(a=>c[a[0]]);
  box.innerHTML=`${acts.length?`<div class="kh-a">${acts.map(a=>`<button ${go(a[1])}><i>${a[2]}</i>${a[3]}</button>`).join('')}</div>`:''}
   <div class="sec"><h3>Upcoming trips</h3><button ${go('trips')}>See all</button></div>
   <div class="kh-l">${all.length?all.slice(0,4).map(x=>{const t=d.totals?.departures?.[x.id]||{},pct=t.revenue?Math.min(100,Math.round((t.received||0)*100/t.revenue)):0;
    return`<div class="kh-t"><button class="kh-m" ${go('dep-'+Number(x.id))}><span class="kh-n"><b>${esc(name(x))}</b><em>${esc(dayText(x.depart_date))}</em></span><small>${esc(nice(x.depart_date))} · ${esc(x.code)} · ${x.capacity?`${t.seats??t.passengers??0}/${Number(x.capacity)}`:t.passengers||0} passenger${t.passengers===1&&!x.capacity?'':'s'}${x.capacity&&t.infants?` +${t.infants} infant${t.infants===1?'':'s'}`:''}</small>
     ${c.money?`<span class="kh-p"><i style="width:${pct}%"></i></span><span class="kh-v"><span>Collected <b>${m(t.received)}</b></span><span>Pending <b class="${t.balance?'due':''}">${m(t.balance)}</b></span></span>`:`<small>${t.paid||0} paid · ${t.part||0} part · ${t.unpaid||0} not paid</small>`}</button>${c.money?`<button class="kh-b" ${go('money-'+Number(x.id))}>💳 Payments</button>`:''}</div>`}).join(''):'<div class="empty">No upcoming departures.</div>'}</div>`;
 }
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)trips()});
 addEventListener('pageshow',e=>{if(e.persisted)trips(true)}); // back from kmc.html after a payment
 const css=document.createElement('style');css.textContent=`.kh-a{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:12px 16px 0}.kh-a button{display:flex;flex-direction:column;align-items:center;gap:4px;padding:11px 3px;border-radius:16px;border:1px solid var(--line);background:var(--bg);font-size:11.5px;font-weight:700;line-height:1.2;text-align:center;color:var(--ink)}.kh-a i{font-style:normal;font-size:20px}
.kh-l{padding:0 16px;display:grid;gap:10px}.kh-t{border:1px solid var(--line);border-radius:18px;background:var(--bg);overflow:hidden}.kh-m{display:block;width:100%;padding:12px 14px;text-align:left;color:var(--ink)}.kh-n{display:flex;justify-content:space-between;gap:10px;font-size:15px}.kh-n b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.kh-n em{font-style:normal;flex:none;font-size:12px;font-weight:700;color:#B45309}
.kh-m small{display:block;color:var(--muted);font-size:12.5px;margin-top:3px}.kh-p{display:block;height:6px;border-radius:4px;background:var(--surface);margin:9px 0 7px;overflow:hidden}.kh-p i{display:block;height:100%;background:#16A34A}.kh-v{display:flex;justify-content:space-between;font-size:13px;color:var(--muted)}.kh-v b{color:var(--ink)}.kh-v .due{color:#DC2626}.kh-b{display:block;width:100%;min-height:42px;border-top:1px solid var(--line);font-weight:700;font-size:13.5px;color:var(--blue)}
.kp-tabs{display:flex;gap:8px;overflow-x:auto;padding:0 12px 8px;scrollbar-width:none;overscroll-behavior-x:contain}.kp-tabs::-webkit-scrollbar{display:none}
.kp-tabs button{position:relative;flex:none;display:flex;align-items:center;gap:8px;min-height:44px;padding:8px 14px;border-radius:14px;background:var(--surface);font-weight:700;font-size:13.5px;white-space:nowrap}.kp-tabs b{font-size:18px;color:var(--c)}.kp-tabs .on{background:var(--c);color:#fff}.kp-tabs .on b{color:#fff}.kp-tabs i{position:absolute;top:6px;right:6px;width:8px;height:8px;border-radius:50%;background:#DC2626}
.kp-chip{flex:none;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:20px;padding:2px 8px;font-size:11.5px;font-weight:700;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
.kp-x{display:flex;flex-wrap:wrap;gap:4px 9px;align-items:center;margin-top:5px;font-size:12px;color:var(--muted)}.kp-x .late{color:#DC2626;font-weight:700}.lead.kp-late{box-shadow:inset 4px 0 0 #DC2626;background:color-mix(in srgb,#DC2626 5%,transparent)}
.kp-f{min-height:36px;border:1px solid var(--line);border-radius:18px;padding:4px 13px;font-size:13px;font-weight:700}.kp-f.on{border-color:var(--blue);color:var(--blue)}.kp-flt{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:0 12px 12px;align-items:end}.kp-flt label{font-size:12px;color:var(--muted);min-width:0}.kp-flt select,.kp-flt input{display:block;width:100%;min-width:0;height:42px;font-size:16px;border:1px solid var(--line);border-radius:10px;padding:0 8px;background:var(--bg);color:inherit}
#callSheet .oc button:last-child:nth-child(odd){grid-column:1/-1}.kp-r select,.kp-r input{font-size:16px;max-width:62%;min-width:0}.kp-err{color:#DC2626;font-size:13.5px;padding:0 4px 6px}`;document.head.appendChild(css);
 api('/kmc/stages').then(d=>{if(Array.isArray(d.stages)&&d.stages.length){stages=d.stages;try{localStorage.setItem(stagesKey,JSON.stringify(stages))}catch{}render()}}).catch(()=>{});
 trips(true);
 return{stageText:l=>stage(stageKey(l))?.label||'',render,trips,attempt,sheet,lists,tab:k=>{tab=k;shown=8;render()},toggle:()=>{open=!open;render()},clear:()=>{for(const k in F)F[k]='';render()},more:()=>{shown+=20;render()}};
})();
window.KmcPhone=KmcPhone;
