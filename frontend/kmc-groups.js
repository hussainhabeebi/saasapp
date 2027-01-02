/* 👥 KMC group bookings, on the screens (kmc.html, loaded before kmc.js, which uses it): one leader, many passengers, one payment
   shared between them; and the settlement of a cancelled passenger's money. The Worker
   (cloudflare-worker/kmc-groups.js) does every calculation; nothing is divided or added up here. */
const grpOf=id=>(K.groups||[]).find(g=>g.id===Number(id));
const grpPax=g=>K.passengers.filter(p=>p.group_id===g.id);
const grpLeader=g=>paxOf(g.leader_id)||grpPax(g)[0]||{};
const grpName=g=>`${grpLeader(g).name||'Group'} · group of ${g.money?.pax??grpPax(g).length}`;
const MOVE={share:'Share of group payment',charge:'Cancellation charge',refund:'Refund',transfer:'Transfer',group:'Adjusted to group balance'};
// "Name, phone" per line.
const nameLines=v=>String(v||'').split('\n').map(l=>{ const m=l.trim().match(/^(.*?)[\s,;:\t-]*(\+?\d[\d\s-]{6,})?$/); return {name:(m?.[1]||l).trim(),phone:(m?.[2]||'').trim()}; }).filter(x=>x.name);
const NAMES_HINT='One per line. A phone number after the name is optional.';
const depOptions=cur=>K.departures.filter(d=>d.status!=='Cancelled'||d.id===Number(cur)).map(d=>[d.id,`${tripOf(d.trip_id)?.name||''} — ${d.code} · ${fmtDate(d.depart_date)}${d.capacity?` · ${Math.max(0,d.capacity-(K.totals.departures?.[d.id]?.passengers||0))} seats left`:''}`]);
async function grpDone(id,msg){ await loadKmc(); render(); buildNav(); if(msg) toast(msg); if(id) openGroup(id); }
// Back to what was open: the group for its payments, else the passenger.
function reopen(p,group_id){ if(!document.querySelector('.overlay')) return; const g=group_id&&grpOf(group_id); if(g) openGroup(g.id); else if(p) openPassenger(p.id); }
function liveHint(m,key,fn){ const el=m.querySelector(`[data-k="${key}"]`), h=document.createElement('div'); h.className='hint'; h.dataset.live=key; h.setAttribute('aria-live','polite'); el.after(h); const draw=()=>{ h.innerHTML=fn(k=>m.querySelector(`[data-k="${k}"]`)?.value.trim()||''); }; m.addEventListener('input',draw); m.addEventListener('change',draw); draw(); }

/* ── Lists ── */
function groupTable(list){
  const M=can('money');
  return `<div class="tbl-wrap"><table><thead><tr><th>Group leader</th><th>Departure</th><th class="num">Passengers</th>${M?'<th class="num">Group total</th><th class="num">Received</th><th class="num">Balance</th>':''}<th>Status</th>${M?'<th></th>':''}</tr></thead><tbody>${list.map(g=>{ const m=g.money||{}, l=grpLeader(g), d=depOf(g.departure_id);
    return `<tr class="${M?'click':''}" data-grp="${g.id}"><td><b>👥 ${esc(l.name||'')}</b><div class="small muted">${esc(g.group_no)}${l.phone?' · '+esc(l.phone):''}</div></td><td class="small nowrap">${esc(depLabel(d))}</td><td class="num">${m.pax||0}${paxMix(m)?`<div class="small muted">${paxMix(m)}</div>`:''}${m.unnamed?`<div class="small" style="color:var(--amber)">${m.unnamed} to name</div>`:''}</td>
      ${M?`<td class="num">${money(m.package_total)}</td><td class="num">${money(m.received)}${m.pending?`<div class="small" style="color:var(--amber)">+${money(m.pending)} to verify</div>`:''}</td><td class="num b">${money(m.balance)}</td>`:''}<td>${statusPill(m.payment_status)}</td>
      ${M?`<td class="nowrap acts">${can('record')&&m.pax?`<button class="btn sm sun" data-act="newPay" data-group="${g.id}">💳 Payment</button>`:''}</td>`:''}</tr>`; }).join('')}</tbody></table></div>`;
}
function groupCard(pax){
  const ids=new Set(pax.map(p=>p.group_id)), list=(K.groups||[]).filter(g=>ids.has(g.id));
  return list.length?`<div class="card" id="grpCard"><div class="card-h"><h3>👥 Group bookings</h3><span class="small muted">One leader, one payment, an account for each passenger</span></div>${groupTable(list)}</div>`:'';
}
const wireGroups=el=>el.querySelectorAll('[data-grp]').forEach(r=>r.onclick=e=>{ if(!e.target.closest('button,a,select,input')&&can('money')) openGroup(r.dataset.grp); });

/* ── The group ── */
function moveTable(list,{pax=true}={}){
  return `<div class="tbl-wrap"><table><thead><tr><th>Date</th><th>No.</th>${pax?'<th>Passenger</th>':''}<th>What</th><th class="num">Amount</th><th>Details</th><th></th></tr></thead><tbody>${list.map(x=>{ const from=paxOf(x.from_passenger), to=paxOf(x.to_passenger), off=x.status==='reversed';
    return `<tr class="${off?'off':''}"><td class="small nowrap">${esc(fmtDate(x.moved_on))}</td><td class="small nowrap">${esc(x.move_no||'')}</td>${pax?`<td class="small">${esc((from||to)?.name||'')}</td>`:''}<td class="small">${esc(MOVE[x.kind]||x.kind)}${x.kind==='transfer'&&to?` to <b>${esc(to.name)}</b>${from?` from ${esc(from.name)}`:''}`:''}</td><td class="num b">${money(x.amount)}</td>
      <td class="small">${esc([x.method,x.reference,x.note].filter(Boolean).join(' · '))}${off?`<div class="muted">Reversed: ${esc(x.reverse_reason||'')}</div>`:''}</td><td>${!off&&x.kind!=='share'&&can('cancel_passenger')?`<button class="btn sm danger" data-act="undoMove" data-id="${x.id}" title="Reverse" aria-label="Reverse ${esc(x.move_no||'')}">↩</button>`:''}</td></tr>`; }).join('')}</tbody></table></div>`;
}
function openGroup(id){
  const g=grpOf(id); if(!g) return; const m=g.money||{}, d=depOf(g.departure_id), l=grpLeader(g), all=grpPax(g), ids=new Set(all.map(p=>p.id));
  const pays=K.payments.filter(x=>x.group_id===g.id||(!x.group_id&&ids.has(x.passenger_id))).sort((a,b)=>b.id-a.id), moves=(K.moves||[]).filter(x=>x.kind!=='share'&&(ids.has(x.from_passenger)||ids.has(x.to_passenger))).sort((a,b)=>b.id-a.id);
  const cell=(a,b,c='')=>`<div><span>${a}</span><b ${c}>${b}</b></div>`;
  const o=drawer(`👥 ${esc(l.name||'Group')}`,`${esc(g.group_no)} · ${esc(tripOf(d?.trip_id)?.name||'')} · ${esc(depLabel(d))}${l.phone?' · '+esc(l.phone):''}`,`
    <div class="kv">${cell('Passengers',`${m.pax}${paxMix(m)?` <span class="small muted">${paxMix(m)}</span>`:''}${m.cancelled?` <span class="small muted">+${m.cancelled} cancelled</span>`:''}`)}${cell('Group total',money(m.package_total))}${cell('Received',money(m.received))}${cell('Balance',money(m.balance))}${cell('Status',statusPill(m.payment_status))}
      ${m.pending?cell('Awaiting verification',money(m.pending),'style="color:var(--amber)"'):''}${m.overpaid?cell('Overpaid',money(m.overpaid),'style="color:var(--violet)"'):''}${m.charges?cell('Cancellation charges',money(m.charges)):''}${m.refunded?cell('Refunded',money(m.refunded)):''}${m.refundable?cell('Still to settle',money(m.refundable),'style="color:var(--red)"'):''}</div>
    <div class="flt">${can('record')&&m.pax?`<button class="btn sun" data-act="newPay" data-group="${g.id}">💳 Record payment</button>`:''}${can('passengers')?`<button class="btn primary" data-act="grpAdd" data-id="${g.id}">➕ Add passengers</button>${m.unnamed?`<button class="btn" data-act="grpNames" data-id="${g.id}">🪪 Add ${m.unnamed} name${m.unnamed===1?'':'s'}</button>`:''}`:''}</div>
    ${g.notes?`<div class="notice">${esc(g.notes)}</div>`:''}
    <div class="card"><div class="card-h"><h3>🧑‍🤝‍🧑 Each passenger's account</h3></div>${paxTable(all,{dep:false,ctx:'grp:'+g.id})}</div>
    <div class="card"><div class="card-h"><h3>💳 Payments</h3><span class="small muted">A group payment is shared equally between the passengers who are going</span></div>${pays.length?payTable(pays):'<div class="muted small">No payments yet.</div>'}</div>
    ${moves.length?`<div class="card"><div class="card-h"><h3>↔️ Refunds and adjustments</h3></div>${moveTable(moves)}</div>`:''}`,
    `${can('passengers')?`<button class="btn sm" data-act="grpEdit" data-id="${g.id}">✏️ Edit</button>`:''}${can('audit')?`<button class="btn sm" data-act="audit" data-ent="group" data-id="${g.id}">🕘</button>`:''}`);
  wirePage(o);
}
// New group, or an existing passenger who turns out to be booking for others (pre.from). pre.any: from a chat,
// where it may be one traveller, who is then booked as an ordinary passenger.
function newGroup(pre={}){
  const from=pre.from?paxOf(pre.from):null; if(!K.departures.length) return toast('Create a trip and a departure batch first (Trips & Batches).','err');
  const paid=from?.money?.total_paid||0, {lead,any,...given}=pre, v={adults:any?1:'',rate:'',departure_id:F.dep||'',plan:K.settings?.plans?.[0]||'',share:true,room:from?.room||'',...Object.fromEntries(Object.entries(given).filter(([,x])=>x))}; let pick=null;
  const m=formModal({title:from?`👥 Make ${esc(from.name)} a group leader`:any?'🎒 New booking':'👥 New group booking', values:v, saveLabel:from?'Make it a group':any?'Save booking':'Create group', wide:true, fields:[
    ...(from?[]:[{k:'departure_id',label:'Departure batch',type:'select',req:true,span:true,options:depOptions()},{k:'name',label:any?'Name (main contact)':'Group leader (main contact)',req:true},{k:'phone',label:any?'Phone':'Leader’s phone',type:'tel'}]),
    ...paxFields(),
    ...(from?[]:[{k:'plan',label:'Package / plan',list:K.settings?.plans||[]},{k:'email',label:any?'Email':'Leader’s email',type:'email'}]),
    roomField,
    ...nameFields(from?'Names of the other adults (can be added later)':'Names of the other adults, without the leader (can be added later)'),
    ...(paid||from?.money?.pending?[{k:'share',label:`Share what ${from.name} already paid (${money(paid+(from.money.pending||0))}) between everyone in the group`,type:'check',span:true}]:[]),
    {k:'notes',label:'Notes',type:'textarea',span:true}],
    onSave:async x=>{ const w=paxValues(x), one=any&&w.adults+w.children+w.infants===1, lead_id=pick?pick.id():pre.lead_id;
      if(one){ const t=PAX.find(p=>w[p[2]]); const r=await kmc('/passengers',{departure_id:w.departure_id,name:w.name,phone:w.phone,email:w.email,plan:w.plan,notes:w.notes,package_cost:w[t[3]]??'',pax_type:t[0],room:w.room,lead_id,confirm_full:w.confirm_full}); await loadKmc(); render(); buildNav(); openPassenger(r.id); toast(`Booked: ${r.booking_no}`); return; }
      const r=await kmc('/groups',{...w,from_passenger_id:from?.id,lead_id,share_payments:!!x.share}); await grpDone(r.id,`Group ${r.group_no} created`); }});
  if(!from) pick=contactPicker(m,lead);
  paxRows(m); const own=from&&PAX.find(p=>p[0]===(from.pax_type||'adult'))[3];
  paxHint(m,k=>{ const s=paxSum(k); return `The ${any?'main contact':'leader'} is counted too.${s.n&&s.ready?` ${s.html}${s.n>1?' for the group':''}${from&&k(own)!==''&&Number(from.package_cost)!==Number(k(own))?` · ${esc(from.name)}’s own cost changes from ${money(from.package_cost)} to ${money(k(own))}`:''}`:''}`; });
}
// From an enquiry: the last quotation already says how many and at what rate.
async function groupFromLead(l,x={}){
  let q={}; try{ q=(await kmc('/quote/list?lead_id='+l.Id)).mine?.[0]?.q||{}; }catch(e){}
  const phone=leadPhone(l)==='Instagram'?'':leadPhone(l); newGroup({...x,lead:l,name:x.any?String(l.Name||'').trim():leadName(l),phone,lead_id:l.Id,email:l.Email||'',adults:q.pax>1?q.pax:'',rate:q.rate||'',room:q.room});
}
function addToGroup(id){
  const g=grpOf(id); if(!g) return; const free=K.passengers.filter(p=>p.status==='active'&&!p.group_id&&p.departure_id===g.departure_id);
  const m=formModal({title:`➕ Add passengers · ${esc(grpLeader(g).name||'')}`, values:{adults:1,rate:g.rate,child_rate:g.child_rate??'',infant_rate:g.infant_rate??''}, saveLabel:'Add to group', fields:[
    ...paxFields({min:0}),...nameFields('Names of the adults (can be added later)'),
    ...(free.length?[{k:'join',label:'Or bring in a passenger already booked on this departure',type:'select',span:true,blank:'— None —',options:free.map(p=>[p.id,`${p.name} — ${p.booking_no}`])}]:[])],
    note:'Earlier payments stay as they are. They are shared again between everyone in the group.',
    onSave:async x=>{ const v=paxValues(x), r=await kmc('/groups/add',x.join?{id:g.id,passenger_ids:[Number(x.join)],confirm_full:x.confirm_full}:{...v,join:undefined,id:g.id}); await grpDone(g.id,`${r.added} passenger${r.added===1?'':'s'} added`); }});
  paxRows(m,{leader:0});
  paxHint(m,k=>{ const s=paxSum(k), n=k('join')?1:s.n, was=g.money?.pax||0, more=k('join')?Number(paxOf(k('join'))?.package_cost)||0:s.total; return n?`${was} → <b>${was+n} passengers</b> · group total ${money(g.money?.package_total)} → <b>${money((g.money?.package_total||0)+more)}</b>`:''; });
}
function nameSeats(id){
  const g=grpOf(id); if(!g) return; const n=g.money?.unnamed||0, open=t=>grpPax(g).filter(p=>p.status==='active'&&p.named===0&&(p.pax_type||'adult')===t).length, T=PAX.filter(p=>open(p[0]));
  formModal({title:`🪪 Names · ${n} still to add`, fields:T.map(([t,,many,,k])=>({k,label:T.length===1&&t==='adult'?'Passenger names':`Names of the ${many} (${open(t)} to add)`,type:'textarea',req:T.length===1,span:true,hint:NAMES_HINT})), saveLabel:'Save names',
    onSave:async v=>{ const r=await kmc('/groups/names',{id:g.id,names:T.flatMap(([type,,,,k])=>nameLines(v[k]).map(x=>({...x,type})))}); await grpDone(g.id,`${r.named} name${r.named===1?'':'s'} saved`); }});
}
function editGroup(id){
  const g=grpOf(id); if(!g) return;
  const m=formModal({title:`✏️ Edit group ${esc(g.group_no)}`, values:g, fields:[
    {k:'leader_id',label:'Group leader',type:'select',blank:false,span:true,options:grpPax(g).filter(p=>p.status==='active'||p.id===g.leader_id).map(p=>[p.id,`${p.name}${p.status==='active'?'':' (cancelled)'}`])},
    {k:'departure_id',label:'Departure batch (moves the whole group)',type:'select',blank:false,span:true,options:depOptions(g.departure_id)},
    {k:'rate',label:'Rate per adult',type:'number',req:true,hint:'Changes every adult who is still on the old rate'},...PAX.slice(1).filter(p=>g.money?.[p[2]]||g[p[3]]!=null).map(p=>({k:p[3],label:`Rate per ${p[0]}`,type:'number'})),{...roomField,label:'Room sharing (everyone in the group)'},{k:'notes',label:'Notes',type:'textarea',span:true}],
    onSave:async v=>{ await kmc('/groups/update',{id:g.id,...v,room:R.value()}); await grpDone(g.id,'Group saved'); }}), R=roomSync(m,()=>grpPax(g).filter(p=>p.status==='active'));
}

/* ── Cancelling one passenger, and their money ── */
const settleBtns=p=>{ const g=p.group_id&&grpOf(p.group_id); return `<div class="flt" style="margin-top:10px"><button class="btn sm sun" data-act="settle" data-kind="refund" data-id="${p.id}">💸 Refund</button><button class="btn sm" data-act="settle" data-kind="transfer" data-id="${p.id}">➡️ Transfer to a passenger</button>${g?.money?.balance>0?`<button class="btn sm" data-act="settle" data-kind="group" data-id="${p.id}">👥 Adjust to group balance</button>`:''}<button class="btn sm" data-act="settle" data-kind="charge" data-id="${p.id}">Cancellation charge</button></div>`; };
function settleCard(p){
  const m=p.money||{}, list=(K.moves||[]).filter(x=>x.from_passenger===p.id||x.to_passenger===p.id).sort((a,b)=>b.id-a.id); if(p.status!=='cancelled'&&!list.length) return '';
  return `<div class="card" id="settleCard"><div class="card-h"><h3>↔️ ${p.status==='cancelled'?'Settlement':'Transfers received'}</h3></div>${p.status==='cancelled'?`<div class="kv"><div><span>Amount paid</span><b>${money(m.total_paid)}</b></div><div><span>Cancellation charges</span><b>${money(m.charges)}</b></div><div><span>Refunded</span><b>${money(m.refunded)}</b></div><div><span>Transferred / adjusted</span><b>${money(m.adjusted)}</b></div><div><span>Still refundable</span><b style="color:var(--${m.refundable>0?'red':'green'})">${money(m.refundable)}</b></div></div>${m.refundable>0&&can('cancel_passenger')?settleBtns(p):''}`:''}${list.length?`<div style="margin-top:10px">${moveTable(list,{pax:false})}</div>`:''}</div>`;
}
function sharesCard(p){
  const L=(p.money?.shares||[]).filter(x=>x.payment_id).map(s=>({s,x:K.payments.find(y=>y.id===s.payment_id)})).filter(z=>z.x), g=grpOf(p.group_id); if(!g) return '';
  return `<div class="card"><div class="card-h"><h3>👥 Group booking</h3><button class="btn sm" data-act="openGrp" data-id="${g.id}">${esc(grpName(g))} →</button></div>${L.length?`<div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Receipt</th><th class="num">Group paid</th><th class="num">${esc(p.name)}'s share</th></tr></thead><tbody>${L.map(({s,x})=>`<tr><td class="small nowrap">${esc(fmtDate(x.paid_on))}</td><td class="small">${esc(x.receipt_no||'')}</td><td class="num">${money(x.amount)}</td><td class="num b">${money(s.amount)}</td></tr>`).join('')}</tbody></table></div>`:'<div class="muted small">No group payment yet.</div>'}</div>`;
}
function cancelPassenger(p){
  const paid=p.money?.total_paid||0, g=p.group_id&&grpOf(p.group_id);
  const m=formModal({title:`Cancel ${esc(p.name)} · ${esc(p.booking_no)}`, saveLabel:'Cancel this passenger', values:{charge:paid?0:''},
    note:`${g?`Only ${esc(p.name)} is cancelled. The other ${Math.max(0,(g.money?.pax||1)-1)} passengers stay booked with the same share.<br>`:''}The seat becomes free. The payment history is kept.`,
    fields:[...(paid?[{k:'charge',label:'Cancellation charges',type:'number'}]:[]),{k:'reason',label:'Reason for cancelling',req:true,span:true,type:'textarea'}],
    onSave:async v=>{ const r=await kmc('/passengers/cancel',{id:p.id,reason:v.reason,charge:v.charge||0}); await loadKmc(); render(); openPassenger(p.id); toast(r.refundable>0?`Cancelled · ${money(r.refundable)} to refund or move`:'Booking cancelled — its payments stay in the history'); }});
  if(paid) liveHint(m,'charge',k=>`Paid ${money(paid)} − charges ${money(k('charge'))} = <b>refundable ${money(Math.max(0,paid-(Number(k('charge'))||0)))}</b>`);
}
function settle(id,kind){
  const p=paxOf(id); if(!p) return; const left=p.money?.refundable||0, g=p.group_id&&grpOf(p.group_id), to=K.passengers.filter(x=>x.status==='active'&&(x.money?.balance||0)>0).sort((a,b)=>(b.group_id===p.group_id)-(a.group_id===p.group_id)||a.id-b.id);
  if(kind==='transfer'&&!to.length) return toast('No other passenger has a balance to pay.','err');
  formModal({title:({refund:'💸 Refund to ',transfer:'➡️ Transfer from ',group:'👥 Adjust to group balance: ',charge:'Cancellation charge: '})[kind]+esc(p.name), values:{amount:kind==='group'?Math.min(left,g?.money?.balance||0):kind==='charge'?'':left,moved_on:todayStr(),method:K.settings?.methods?.[0]||'UPI'}, saveLabel:'Save',
    note:`${money(left)} is still refundable.${kind==='refund'?' Record it after the money has been sent. If you also keep Trip Accounts, enter the refund there too.':kind==='group'?` The group still has to pay ${money(g?.money?.balance)}.`:''}`,
    fields:[...(kind==='transfer'?[{k:'to_passenger_id',label:'Passenger who gets it',type:'select',req:true,span:true,options:to.map(x=>[x.id,`${x.name} — ${x.booking_no} · balance ${money(x.money.balance)}`])}]:[]),
      {k:'amount',label:'Amount',type:'number',req:true},{k:'moved_on',label:'Date',type:'date',req:true},...(kind==='refund'?[{k:'method',label:'Paid by',type:'select',req:true,blank:false,options:K.settings?.methods||['UPI','Cash']},{k:'reference',label:'Transaction / reference no.',hint:'Required unless cash'}]:[]),{k:'note',label:'Note',span:true}],
    onSave:async v=>{ const r=await kmc('/settle',{...v,passenger_id:p.id,kind}); await loadKmc(); render(); openPassenger(p.id); toast(`${r.move_no} saved${r.left>0?` · ${money(r.left)} still refundable`:' · fully settled'}`); }});
}
function undoMove(id){
  const x=(K.moves||[]).find(y=>y.id===Number(id)); if(!x) return;
  askReason(`↩ Reverse ${esc(x.move_no)} · ${money(x.amount)}`,'Reason (kept in the history)',async r=>{ await kmc('/settle/reverse',{id:x.id,reason:r}); await loadKmc(); render(); openPassenger(x.from_passenger); toast('Reversed — it stays in the history'); });
}
const GROUP_ACTIONS={newGrp:d=>newGroup({departure_id:d.dep}),openGrp:d=>openGroup(d.id),grpAdd:d=>addToGroup(d.id),grpNames:d=>nameSeats(d.id),grpEdit:d=>editGroup(d.id),toGrp:d=>newGroup({from:d.id}),settle:d=>settle(d.id,d.kind),undoMove:d=>undoMove(d.id)};

/* ── Reports ── */
function groupReport(kind){
  if(kind==='groups'){
    const ids=new Set(filteredPax({withCancelled:true,anyStatus:true}).map(p=>p.group_id)), rows=(K.groups||[]).filter(g=>ids.has(g.id)).map(g=>{ const m=g.money||{}, l=grpLeader(g), d=depOf(g.departure_id); return [g.group_no,l.name||'',l.phone||'',d?.code||'',d?.depart_date||'',m.pax||0,m.package_total||0,m.received||0,m.balance||0,m.charges||0,m.refunded||0,m.refundable||0,m.payment_status||'',(m.pax||0)-(m.children||0)-(m.infants||0),m.children||0,m.infants||0]; });
    return ['Group-wise report',['Group no.','Leader','Phone','Batch','Departure date','Passengers','Group total','Received','Balance','Cancellation charges','Refunded','Still to settle','Payment status','Adults','Children','Infants'],rows];
  }
  const ids=new Set(filteredPax({withCancelled:true,anyStatus:true}).map(p=>p.id));
  return ['Refunds and adjustments',['Date','No.','Type','From','To','Amount','Method','Reference','Note','Status','Entered by'],(K.moves||[]).filter(x=>x.kind!=='share'&&(ids.has(x.from_passenger)||ids.has(x.to_passenger))).map(x=>[x.moved_on,x.move_no||'',MOVE[x.kind],paxOf(x.from_passenger)?.name||'',x.kind==='group'?grpOf(x.group_id)?.group_no||'':paxOf(x.to_passenger)?.name||'',Number(x.amount),x.method||'',x.reference||'',x.note||'',x.status==='reversed'?`Reversed: ${x.reverse_reason||''}`:'Active',staffName(x.by)])];
}
