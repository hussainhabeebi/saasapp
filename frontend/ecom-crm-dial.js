/* ── ECOM CRM: Power Dial ─────────────────────────────────────────────────────────────────────────
   The classic dashboard's Power Dial for the store skin (ecom-crm.html): pick who to call, call them
   one after another, log how each call went. Loaded before ecom-crm.js, whose helpers it uses.

   A call is saved on the chat's lead (CallLog), in the same form the classic dashboard writes, so
   both show the same call history and Team reports count it. A customer with orders but no chat has
   no lead: the call goes into their customer note instead. ── */
(function(){
const SS='ecrm_dial';
const LISTS=[['callback','📞 Call back'],['draft','📝 Unfinished order'],['accept','🆕 New order'],['unpaid','💳 Not paid'],['nobuy','💬 Chatted, not bought'],['reorder','🔁 Contact again']];
const OUTCOMES=[['Answered','Answered'],['No Answer','No answer'],['Voicemail','Voicemail'],['Callback Requested','Call back in 2 hours']];
let list='callback', picked=new Set(), limit=60;
let d=null;      // the open dialer: {items:[{key,why}], i, state:'idle'|'live'|'outcome', start, end, note}
let tick=null, saving=false;

const LEADS=()=>`${NC}/api/v2/tables/${LEADS_TABLE}/records`;
const callsOf=l=>{ const a=parseJSON(l?.CallLog,[]); return Array.isArray(a)?a:[]; };   // newest first
const tagText=l=>{ const t=l?.Tags; return Array.isArray(t)?t.join(','):String(t||''); };
const digits=p=>String(p||'').replace(/\D/g,'');
const telOf=p=>{ const n=digits(p); return 'tel:'+(n.length>10?'+':'')+n; };
const clock=s=>`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
const secs=()=>d?.start?Math.max(0,Math.floor(((d.end||Date.now())-d.start)/1000)):0;
const when=c=>{ const t=new Date(c.at||c.date||''); return isNaN(t)?String(c.date||''):t.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}); };
const first=c=>nameOf(c).trim().split(/\s+/)[0];

// Same rule as the classic dashboard: last call not answered or "call back", or a tag saying so.
function needsCall(c){
  const last=callsOf(c.lead)[0];
  if(last) return /no answer|callback/i.test(last.outcome||'');
  return /callback|no answer/i.test(tagText(c.lead));
}
function queue(k){
  const has=c=>digits(c.phone).length>=8, orderRow=(test,why)=>{ const out=[], seen=new Set();
    for(const o of store.orders){ if(!test(o)) continue; const c=custBy.get(phoneKey(o.customer_phone)); if(!c||seen.has(c.key)||!has(c)) continue; seen.add(c.key); out.push({c,why:why(o)}); } return out; };
  const of=o=>`${o.order_id||'#'+o.Id} · ${money(o.total,curOf(o))} · ${fmtDate(orderDay(o))}`;
  if(k==='callback') return custs.filter(c=>c.lead&&has(c)&&needsCall(c)).map(c=>{ const l=callsOf(c.lead)[0]; return {c,why:l?`${l.outcome} · ${when(l)}`:'Tagged for a call back'}; });
  if(k==='draft') return custs.filter(c=>c.segs.has('draft')&&has(c)).map(c=>({c,why:'Draft '+of(c.draft)}));
  if(k==='accept') return orderRow(o=>['pending','received'].includes(low(o.status)),o=>'Order '+of(o));
  if(k==='unpaid') return orderRow(o=>o.money.state==='unpaid',o=>'Not paid: '+of(o));
  if(k==='nobuy'){ const since=addDays(today(),-30); return custs.filter(c=>c.lead&&!c.orders.length&&has(c)&&(c.lastMsg||dayOf(c.lead.Date))>=since&&low(c.lead.Stage)!=='lost').map(c=>({c,why:`Last message ${fmtDate(c.lastMsg||c.lead.Date)}`})); }
  const seen=new Set(); return reminders().filter(r=>r.due&&has(r.c)&&!seen.has(r.c.key)&&seen.add(r.c.key)).map(r=>({c:r.c,why:r.why}));
}
const shownQueue=()=>queue(list).filter(x=>matchQ(x.c));

/* ── The page ── */
function render(){
  const rows=shownQueue();
  for(const k of [...picked]) if(!rows.some(x=>x.c.key===k)) picked.delete(k);
  const last=c=>{ const l=callsOf(c.lead)[0]; return l?`${esc(l.outcome||'Called')}<br><span class="muted small">${esc(when(l))}</span>`:'<span class="muted">Never called</span>'; };
  $('page-dial').innerHTML=`<div class="chips">${LISTS.map(([k,l])=>`<button class="chip ${list===k?'active':''}" data-act="dlist" data-v="${k}">${l} <span class="c">${queue(k).length}</span></button>`).join('')}</div>
    <div class="toolbar"><span class="muted small">${d?'A call list is open.':'Calls go through this phone’s dialler (on a PC, the calling app you use). Each result is saved on the customer.'}</span><div class="grow"></div>
      ${rows.length?`<button class="btn primary" data-act="dstart" id="dStart">📞 ${picked.size?`Call ${plural(picked.size,'customer')}`:`Start with all ${rows.length}`}</button>`:''}</div>
    ${rows.length?`<div class="tbl-wrap keep card" style="padding:0"><table><thead><tr><th></th><th>Customer</th><th>Why</th><th>Last call</th><th></th></tr></thead><tbody>${rows.slice(0,limit).map(({c,why})=>`<tr><td><input type="checkbox" class="dpick" value="${esc(c.key)}" ${picked.has(c.key)?'checked':''} aria-label="Select ${esc(nameOf(c))}"></td><td><div class="cust"><div class="av">${esc(initials(nameOf(c)))}</div><div><b>${esc(nameOf(c))}</b><span class="muted small">${esc(c.phone)}</span></div></div></td><td class="small">${esc(why)}</td><td class="small">${last(c)}</td><td class="nowrap"><button class="btn sm" data-act="dcall" data-v="${esc(c.key)}">📞 Call</button> <button class="btn sm" data-act="cust" data-v="${esc(c.key)}">Open</button></td></tr>`).join('')}</tbody></table></div>${rows.length>limit?'<div style="text-align:center"><button class="btn" data-act="dmore">Show more</button></div>':''}`
      :'<div class="empty"><div class="e">📞</div>Nobody to call in this list.</div>'}`;
}

/* ── The dialer ── */
const keep=()=>{ try{ d?sessionStorage.setItem(SS,JSON.stringify(d)):sessionStorage.removeItem(SS); }catch(e){} };
const cur=()=>d&&custBy.get(d.items[d.i]?.key);
function open(items){
  items=items.filter(x=>custBy.has(x.key)); if(!items.length) return toast('Nobody to call in this list');
  d={items,i:0,state:'idle',start:0,end:0,note:''}; keep(); draw();
}
function close(){ d=null; clearInterval(tick); keep(); $('dialRoot').innerHTML=''; if(page==='dial') render(); }
function move(n){
  if(!d) return; const i=d.i+n; if(i<0) return;
  if(i>=d.items.length){ const all=d.items.length>1; close(); return toast(all?'Call list finished':'Call saved','ok'); }
  Object.assign(d,{i,state:'idle',start:0,end:0,note:''}); keep(); draw();
}
// Android may close this tab while the phone is on the call: pick up at "How did it go?".
function restore(){
  if(d||!store) return; const s=parseJSON(sessionStorage.getItem(SS),null);
  if(!s?.items?.length||!custBy.has(s.items[s.i]?.key)) return;
  d=s; if(d.state==='live'){ d.state='outcome'; d.end=d.end||Date.now(); } draw();
}
function draw(){
  clearInterval(tick); const c=cur(); if(!c) return move(1);
  const it=d.items[d.i], calls=callsOf(c.lead), o=c.orders[0], n=d.items.length;
  const info=[['Why',it.why],['Last call',calls[0]?`${calls[0].outcome||'Called'} · ${when(calls[0])}${calls[0].notes?` · “${String(calls[0].notes).slice(0,80)}”`:''}`:'First call'],
    c.count&&['Bought',`${plural(c.count,'order')} · ${money(c.spend)} · last ${fmtDate(c.last)}`], o&&['Latest order',`${o.order_id||'#'+o.Id} · ${cap(low(o.status))||'New'} · ${String(o.items||'').slice(0,90)}`],
    c.refused&&['Careful','Refused a cash-on-delivery parcel before'], c.rec?.note&&['Note',String(c.rec.note).slice(0,140)]].filter(x=>x&&x[1]);
  $('dialRoot').innerHTML=`<div class="modal-bg dial-bg"><div class="modal dial" role="dialog" aria-modal="true" aria-label="Power Dial" data-state="${d.state}">
    <div class="modal-h"><h3>📞 Power Dial</h3>${n>1?`<span class="muted small">${d.i+1} of ${n}</span>`:''}<button class="dr-close" data-act="dclose" aria-label="Stop calling">✕</button></div>
    <div class="modal-b"><div class="dial-who"><div class="av">${esc(initials(nameOf(c)))}</div><b>${esc(nameOf(c))}</b><a href="${esc(telOf(c.phone))}" data-act="dgo">${esc(c.phone)}</a>${d.state==='idle'?'':`<span class="dial-time" id="dialTime">${clock(secs())}</span>`}</div>
      ${d.state==='idle'?`<dl class="dial-info">${info.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl><button class="btn primary dial-go" data-act="dgo">📞 Call ${esc(first(c))}</button>`
      :`<div class="field"><label for="dialNote">Notes</label><textarea id="dialNote" maxlength="1000" placeholder="What did they say?">${esc(d.note)}</textarea></div>
        ${d.state==='live'?'<button class="btn primary dial-go" data-act="dend">End &amp; log call</button>'
        :`<b>How did it go?</b><div class="dial-out">${OUTCOMES.map(([v,l],i)=>`<button class="btn" data-act="dlog" data-v="${v}">${l}<kbd>${i+1}</kbd></button>`).join('')}<button class="btn" data-act="dwa">💬 Continue on WhatsApp<kbd>W</kbd></button></div>`}`}</div>
    <div class="modal-f">${d.i?'<button class="btn" data-act="dprev">Previous</button>':''}${d.state==='idle'?'<button class="btn" data-act="doutcome">Log without calling</button>':''}<button class="btn" data-act="dskip">${d.i<n-1?'Skip':'Finish'}</button></div></div></div>`;
  const t=$('dialNote'); if(t) t.oninput=()=>{ d.note=t.value; keep(); };
  if(d.state==='live') tick=setInterval(()=>{ const x=$('dialTime'); if(x) x.textContent=clock(secs()); },1000);
  else $('dialRoot').querySelector(d.state==='idle'?'.dial-go':'.dial-out .btn')?.focus({preventScroll:true});
}
// Re-reads the lead first, so a teammate's call or owner is never overwritten.
const fresh=l=>api(`${LEADS()}/${l.Id}?fields=Id,Owner,CallLog`);
const patchLead=b=>api(LEADS(),{method:'PATCH',body:JSON.stringify(b)});
async function go(){
  const c=cur(); if(!c||saving) return;
  d.state='live'; d.start=Date.now(); d.end=0; keep(); draw();
  const a=document.createElement('a'); a.href=telOf(c.phone); a.hidden=true; document.body.appendChild(a); a.click(); a.remove();
}
function ended(){ if(d?.state!=='live') return; d.state='outcome'; d.end=Date.now(); keep(); draw(); }
async function log(outcome){
  const c=cur(); if(!c||saving) return false; saving=true;
  const box=$('dialRoot'); box.querySelectorAll('button').forEach(b=>b.disabled=true);
  const notes=d.note.trim(), s=secs(), mins=Math.round(s/60), now=new Date();
  try{
    if(c.lead){
      const l=c.lead, f=await fresh(l), calls=callsOf(f);
      calls.unshift({outcome,duration:mins,notes,date:now.toLocaleString(),at:now.toISOString(),by:myEmail,...(d.start?{src:'dial',secs:s}:{src:'manual'})});
      const b={Id:l.Id,CallLog:JSON.stringify(calls)};
      if(!f.Owner) b.Owner=myEmail;                                                     // first to call an unassigned chat takes it, as in Classic
      if(outcome==='Callback Requested') b.ReminderDate=new Date(now.getTime()+72e5).toISOString();
      await patchLead(b); Object.assign(l,b,f.Owner?{Owner:f.Owner}:{});
      if(notes) post2('/chats/v2/note',{lead_id:Number(l.Id),text:`📞 ${outcome}${mins?` · ${mins} min`:''} — ${notes}`}).catch(()=>toast('Call saved, but its note was not added to the chat','err'));
    }else{
      const line=`📞 ${now.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})} ${outcome}${notes?' — '+notes:''}`;
      const note=[line,c.rec?.note].filter(Boolean).join('\n').slice(0,2000);
      await post('customer',{phone:c.phone,note}); c.rec={...(c.rec||{}),note};
    }
  }catch(e){ box.querySelectorAll('button').forEach(b=>b.disabled=false); toast('Call not saved: '+e.message+'. Your notes are still here.','err'); return false; }
  finally{ saving=false; }
  saveSnap(); return true;
}
const post2=(p,b)=>api(WORKER+p,{method:'POST',body:JSON.stringify(b)});
async function logNext(outcome){ const c=cur(); if(await log(outcome)){ toast(`${outcome} · ${nameOf(c)}`,'ok'); move(1); } }
async function toChat(){
  const c=cur(); if(!c) return;
  if(!c.lead){ const w=digits(c.phone); window.open('https://wa.me/'+w,'_blank','noopener'); return logNext('Moved to WhatsApp'); }
  if(!await log('Moved to WhatsApp')) return;
  // The rest of the list waits: it is offered again on the Power Dial page.
  const rest=d.items.slice(d.i+1); close(); paused=rest; openChat(c.phone);
  if(rest.length) toast(`${rest.length} more to call — open Power Dial to continue`);
}
let paused=[];
function entered(){ if(paused.length&&!d){ const p=paused; paused=[]; if(confirm(`Continue your call list? ${plural(p.length,'customer')} left.`)) open(p); } }

const acts={
  dlist:v=>{ list=v; picked.clear(); limit=60; render(); }, dmore:()=>{ limit+=100; render(); },
  dstart:()=>open(shownQueue().filter(x=>!picked.size||picked.has(x.c.key)).map(x=>({key:x.c.key,why:x.why}))),
  dcall:v=>{ const x=queue(list).find(y=>y.c.key===v); if(typeof closeDrawer==='function'&&!closeDrawer()) return; open([{key:v,why:page==='dial'&&x?x.why:''}]); },
  dgo:()=>d.state==='idle'&&go(), dend:ended, doutcome:()=>{ d.state='outcome'; keep(); draw(); }, dlog:logNext, dwa:toChat,
  dprev:()=>move(-1), dskip:()=>move(1), dclose:()=>{ if(d.note.trim()&&!confirm('Stop without saving this call?')) return; close(); },
};
document.addEventListener('change',e=>{ if(!e.target.classList?.contains('dpick')) return; e.target.checked?picked.add(e.target.value):picked.delete(e.target.value); const b=$('dStart'); if(b) b.textContent='📞 '+(picked.size?`Call ${plural(picked.size,'customer')}`:`Start with all ${shownQueue().length}`); });
document.addEventListener('keydown',e=>{
  if(!d||saving||e.altKey||e.ctrlKey||e.metaKey||/^(TEXTAREA|INPUT|SELECT)$/.test(e.target.tagName)) return;
  if(d.state==='outcome'){ const o=OUTCOMES[Number(e.key)-1]; if(o){ e.preventDefault(); logNext(o[0]); } else if(low(e.key)==='w'){ e.preventDefault(); toChat(); } }
});
// Back from the phone app: the call is over.
document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&d?.state==='live'&&Date.now()-d.start>3000) ended(); });

window.EcrmDial={render,acts,restore,entered,isOpen:()=>!!d,count:()=>queue('callback').length,
  // The customer record: every logged call, newest first.
  history:c=>callsOf(c.lead).slice(0,8).map(x=>`<div class="sum-row"><span><b>${esc(x.outcome||'Call')}</b>${x.notes?`<br><span class="small">${esc(x.notes)}</span>`:''}</span><span class="muted small nowrap">${esc(when(x))}${x.by?'<br>'+esc(staffName(x.by)):''}</span></div>`).join('')};
})();
