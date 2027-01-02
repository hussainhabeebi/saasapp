/* ☑️ KMC: several passengers in one go (kmc.html, loaded before kmc.js, which uses it). Tick passengers in any passenger
   list, then record one payment shared between them, change them together, or make them a group. Every passenger gets a
   payment and receipt of their own; the Worker (cloudflare-worker/kmc-many.js) checks the amounts and saves all or nothing. */
const LSEL=new Set();   // ticks in the Passenger Ledger stay while searching and filtering
const canTick=list=>can('money')&&(can('record')||can('passengers'))&&list.filter(p=>p.status==='active').length>1;
const tickBox=p=>p.status==='active'?`<label class="selb"><input type="checkbox" data-tick="${p.id}" aria-label="Select ${esc(p.name)}"></label>`:'';
const tickHead='<div class="flt selhead"><label class="ckl"><input type="checkbox" data-tickall> Select all</label><span class="small muted">Tick two or more to record one payment for them or change them together</span></div>';
const tickBar='<div class="selbar" hidden role="region" aria-label="Selected passengers"></div>';
const namesOf=(ids,max=4)=>{ const n=ids.map(i=>paxOf(i)?.name||''); return esc(n.slice(0,max).join(', '))+(n.length>max?` and ${n.length-max} more`:''); };
function wireTicks(el){
  el.querySelectorAll('.paxsel').forEach(w=>{
    const keep=w.dataset.ctx==='ledger', S=keep?LSEL:new Set(), bar=w.querySelector('.selbar'), all=w.querySelector('[data-tickall]'), boxes=[...w.querySelectorAll('[data-tick]')];
    if(!bar) return;
    [...S].forEach(id=>{ if(paxOf(id)?.status!=='active') S.delete(id); });
    const draw=()=>{
      const ids=[...S], on=boxes.filter(b=>S.has(Number(b.dataset.tick))).length;
      boxes.forEach(b=>{ b.checked=S.has(Number(b.dataset.tick)); b.closest('tr').classList.toggle('sel',b.checked); }); all.checked=on>0&&on===boxes.length; all.indeterminate=on>0&&on<boxes.length;
      bar.hidden=!ids.length; if(!ids.length) return;
      const due=ids.reduce((n,i)=>n+(paxOf(i).money?.balance||0),0), two=ids.length>1?'':'disabled';
      bar.innerHTML=`<div class="grow"><b>${ids.length} selected</b> · balance ${money(due)}<div class="small">${ids.length>1?namesOf(ids):`${namesOf(ids)}. Tick one more passenger.`}</div></div>
        ${can('record')?`<button class="btn sm sun" data-do="pay" ${two}>💳 One payment</button>`:''}${can('passengers')?`<button class="btn sm" data-do="edit" ${two}>✏️ Edit together</button>${ids.some(i=>paxOf(i).group_id)?'':`<button class="btn sm" data-do="group" ${two}>👥 Make a group</button>`}`:''}<button class="btn sm" data-do="clear">✕ Clear</button>`;
      bar.querySelectorAll('[data-do]').forEach(b=>b.onclick=()=>({pay:()=>payMany([...S],w.dataset.ctx),edit:()=>editMany([...S],w.dataset.ctx),group:()=>groupMany([...S]),clear:()=>{ S.clear(); draw(); }})[b.dataset.do]());
    };
    // The box sits in a row that opens the passenger: a tap on or beside it only ticks.
    w.querySelectorAll('.selb').forEach(l=>l.onclick=e=>e.stopPropagation());
    boxes.forEach(b=>b.onchange=()=>{ S[b.checked?'add':'delete'](Number(b.dataset.tick)); draw(); });
    all.onchange=()=>{ boxes.forEach(b=>S[all.checked?'add':'delete'](Number(b.dataset.tick))); draw(); };
    draw();
  });
}
// Back to the list the passengers were ticked in, with fresh figures.
async function manyDone(ctx,first){
  LSEL.clear(); await loadKmc(); render(); buildNav(); const [k,id]=String(ctx||'').split(':');
  if(!document.querySelector('.overlay')) return;
  k==='dep'?openDeparture(id):k==='grp'?openGroup(id):first&&openPassenger(first);
}

/* ── One payment, several passengers ── */
const paise=n=>Math.round((Number(n)||0)*100);
const roomOf=p=>Math.max(0,paise(p.money?.balance)-paise(p.money?.pending));
// Equal shares, nobody past what they still owe; what is left over goes to the first, where the form asks about it.
function shareOut(total,rooms){
  const out=rooms.map(()=>0); let left=total;
  for(;;){ const open=rooms.map((_,i)=>i).filter(i=>rooms[i]>out[i]); if(left<=0||!open.length) break; const each=Math.floor(left/open.length); let extra=left-each*open.length;
    for(const i of open){ const g=Math.min(each+(extra>0?1:0),rooms[i]-out[i]); if(extra>0) extra--; out[i]+=g; left-=g; } }
  if(left>0&&out.length) out[0]+=left; return out;
}
function payMany(ids,ctx){
  let rows=[...new Set(ids.map(Number))].map(id=>({id,amt:0})).filter(r=>paxOf(r.id)?.status==='active'), own=false;   // own = amounts typed by hand
  const first=rows[0]&&paxOf(rows[0].id), nextIns=first&&K.instalments.find(i=>!(first.money?.by_instalment?.[i.key]>0));
  const m=formModal({title:'💳 One payment for several passengers', wide:true, saveLabel:'Save payment', values:{instalment:(nextIns||K.instalments[K.instalments.length-1])?.key, paid_on:todayStr(), method:K.settings?.methods?.[0]||'UPI', received_by:myEmail},
    note:'Enter what was received once and share it between the passengers. Each one gets a payment, a balance and a receipt of their own.',
    fields:[{k:'total',label:'Total amount received',type:'number',req:true},{k:'paid_by',label:'Paid by',ph:'Who sent the money (optional)',list:rows.map(r=>paxOf(r.id).name)},
      {k:'instalment',label:'Instalment',type:'select',req:true,blank:false,options:K.instalments.map(i=>[i.key,i.label])},{k:'paid_on',label:'Payment date',type:'date',req:true},
      {k:'method',label:'Payment method',type:'select',req:true,blank:false,options:K.settings?.methods||['UPI','Cash']},{k:'reference',label:'Transaction / reference no.',hint:'Entered once for everyone. Required unless cash.'},
      {k:'received_by',label:'Received by',type:'select',blank:false,options:team().map(t=>[t.email,t.name])},{...roomField,hint:'Printed on each receipt'},{k:'notes',label:'Notes',type:'textarea',span:true},
      ...(can('verify')?[{k:'verify',label:'I have checked this payment in the bank / cash — mark verified and issue the receipts',type:'check',span:true}]:[])],
    onSave:async v=>{
      const sum=rows.reduce((n,r)=>n+r.amt,0), total=paise(v.total);
      if(rows.length<2) throw new Error('Add at least 2 passengers. For one passenger use Record payment.');
      const none=rows.find(r=>r.amt<=0); if(none) throw new Error(`Give ${paxOf(none.id).name} an amount, or take them out with ✕.`);
      if(sum!==total) throw new Error(`The passengers' amounts add up to ${money(sum/100)}, but ${money(total/100)} was received. They must be the same.`);
      const r=await kmc('/payments/split',{...v,room:R.value(),total:total/100,parts:rows.map(x=>({passenger_id:x.id,amount:x.amt/100}))});
      const px=rows.map(x=>x.id); await manyDone(ctx,px[0]); jointSaved(r,px); }});
  const R=roomSync(m,()=>rows.map(r=>paxOf(r.id)));
  const box=document.createElement('div'); box.className='sharebox'; box.style.gridColumn='1/-1'; m.querySelector('[data-k="paid_by"]').closest('.field').after(box);
  const T=m.querySelector('[data-k="total"]'), total=()=>paise(T.value);
  const equal=()=>shareOut(total(),rows.map(r=>roomOf(paxOf(r.id)))).forEach((a,i)=>rows[i].amt=a);
  const state=()=>{ const s=rows.reduce((n,r)=>n+r.amt,0), left=total()-s, el=box.querySelector('[data-left]'); el.className=`small b ${left?'bad':'ok'}`; el.textContent=!total()&&!s?'Enter the total amount received.':left>0?`${money(left/100)} still to share out`:left<0?`${money(-left/100)} more than was received`:`✓ ${money(s/100)} shared between ${rows.length} passengers`; };
  const after=r=>{ const p=paxOf(r.id), b=roomOf(p)-r.amt; return b<0?`<span style="color:var(--violet)">${money(-b/100)} over their balance</span>`:`Balance ${money(roomOf(p)/100)} → <b>${money(b/100)}</b>`; };
  const draw=()=>{
    const on=new Set(rows.map(r=>r.id)), dep=paxOf(rows[0]?.id)?.departure_id, rest=K.passengers.filter(p=>p.status==='active'&&!on.has(p.id)).sort((a,b)=>(b.departure_id===dep)-(a.departure_id===dep)||a.id-b.id);
    box.innerHTML=`<div class="card-h" style="margin-bottom:6px"><b>Share between ${rows.length} passenger${rows.length===1?'':'s'}</b><span class="flt"><button type="button" class="btn sm" data-eq>Split equally</button><button type="button" class="btn sm" data-full>Everyone's full balance</button></span></div>
      ${rows.map((r,i)=>{ const p=paxOf(r.id); return `<div class="sharerow"><div class="grow"><b>${esc(p.name)}</b><div class="small muted">${esc(p.booking_no)} · ${esc(depOf(p.departure_id)?.code||'')}</div><div class="small" data-after="${i}">${after(r)}</div></div><input type="number" inputmode="decimal" min="0" step="0.01" data-amt="${i}" aria-label="Amount for ${esc(p.name)}" value="${r.amt?r.amt/100:''}" placeholder="0"><button type="button" class="x" data-out="${i}" aria-label="Take out ${esc(p.name)}">✕</button></div>`; }).join('')}
      ${rest.length?`<select data-joinpax aria-label="Add a passenger"><option value="">➕ Add a passenger…</option>${rest.map(p=>`<option value="${p.id}">${esc(p.name)} — ${esc(p.booking_no)} · ${esc(depOf(p.departure_id)?.code||'')} · balance ${esc(money(p.money?.balance))}</option>`).join('')}</select>`:''}
      <div data-left aria-live="polite"></div>`;
    box.querySelectorAll('[data-amt]').forEach(a=>a.oninput=()=>{ const r=rows[a.dataset.amt]; own=true; r.amt=paise(a.value); box.querySelector(`[data-after="${a.dataset.amt}"]`).innerHTML=after(r); state(); });
    box.querySelectorAll('[data-out]').forEach(b=>b.onclick=()=>{ rows.splice(b.dataset.out,1); if(!own) equal(); draw(); R.draw(); });
    box.querySelector('[data-eq]').onclick=()=>{ own=false; equal(); draw(); };
    box.querySelector('[data-full]').onclick=()=>{ own=true; rows.forEach(r=>r.amt=roomOf(paxOf(r.id))); T.value=rows.reduce((n,r)=>n+r.amt,0)/100||''; draw(); };
    const more=box.querySelector('[data-joinpax]'); if(more) more.onchange=()=>{ if(!more.value) return; rows.push({id:Number(more.value),amt:0}); if(!own) equal(); draw(); R.draw(); };
    state();
  };
  T.addEventListener('input',()=>{ if(own) state(); else{ equal(); draw(); } });
  draw();
}
function jointSaved(r,px){
  if(r.status==='pending') toast('Saved — waiting for verification. It counts once verified.');
  [...new Set((r.accounts||[]).filter(a=>a.message).map(a=>a.message))].forEach(t=>toast(t,'warn'));
  const ok=(r.accounts||[]).filter(a=>a.ok&&a.no).length; if(ok) toast(`Trip Accounts updated · ${ok} receipt${ok===1?'':'s'}`);
  if(r.status!=='pending'){ const seen=new Set(); px.map(paxOf).forEach(p=>{ if(p?.lead_id&&!seen.has(p.lead_id)){ seen.add(p.lead_id); afterVerified(p); } }); }
  openJoint(r.split_no);
}
// Everything that came in with one payment: who got how much, and each receipt to print or send.
function openJoint(no){
  const L=K.payments.filter(x=>x.split_no===no); if(!L.length) return; const live=L.filter(x=>x.status!=='reversed'), x=L[0];
  const m=modal({title:`💳 ${esc(no)} · ${money(live.reduce((n,y)=>n+Number(y.amount),0))}`, wide:true, body:`<div class="notice ok" style="margin-bottom:10px">One payment for ${x.split_pax} passengers${x.paid_by?`, paid by <b>${esc(x.paid_by)}</b>`:''} · ${esc(x.method)}${x.reference?' · '+esc(x.reference):''} · ${esc(fmtDate(x.paid_on))}</div>${payTable(L,{compact:true})}`});
  wirePage(m); m.querySelectorAll('[data-act]:not([data-act=receipt]):not([data-act=sendReceipt])').forEach(b=>{ const f=b.onclick; b.onclick=e=>{ m.remove(); f(e); }; });
}
async function verifyJoint(x,L){
  if(!confirm(`Verify ${money(L.reduce((n,y)=>n+Number(y.amount),0))} paid together for ${L.map(y=>paxOf(y.passenger_id)?.name||'').join(', ')} (${x.method}${x.reference?' · '+x.reference:''})?\n\nOnly verify after checking the money is in the bank / cash.`)) return;
  try{ const r=await kmc('/payments/verify',{split_no:x.split_no}); await loadKmc(); render(); buildNav(); reopen(paxOf(x.passenger_id)); toast(`Verified · ${r.payments.length} receipts`); jointSaved({...r,status:'verified',split_no:x.split_no},L.map(y=>y.passenger_id)); }
  catch(e){ toast(e.message,'err'); }
}

/* ── One change, several passengers ── */
function editMany(ids,ctx){
  const pax=ids.map(paxOf).filter(Boolean), grouped=pax.some(p=>p.group_id);
  formModal({title:`✏️ Edit ${pax.length} passengers`, saveLabel:`Save for ${pax.length} passengers`, note:`${namesOf(ids,8)}.<br>Only what you fill in changes. The rest stays as it is for each passenger.`, fields:[
    ...(grouped?[]:[{k:'departure_id',label:'Move to departure batch',type:'select',span:true,blank:'— Keep as it is —',options:depOptions()}]),
    {k:'plan',label:'Package / plan',list:K.settings?.plans||[],ph:'Keep as it is'},{k:'package_cost',label:'Package cost for each passenger',type:'number',ph:'Keep as it is',hint:'The same price is set for every selected passenger'}],
    onSave:async v=>{ const r=await kmc('/passengers/bulk',{...v,ids}); await manyDone(ctx); toast(r.changed?`${r.changed} passenger${r.changed===1?'':'s'} changed`:'Nothing was different'); }});
}
function groupMany(ids){
  const pax=ids.map(paxOf).filter(Boolean);
  if(pax.some(p=>p.departure_id!==pax[0].departure_id)) return toast('A group travels on one departure batch. Choose passengers of the same batch.','err');
  formModal({title:`👥 Make ${pax.length} passengers a group`, saveLabel:'Create group', values:{leader_id:pax[0].id}, note:'Each passenger keeps their own package cost and the payments already recorded. Later payments can be for the whole group or for chosen passengers.', fields:[
    {k:'leader_id',label:'Group leader (main contact)',type:'select',blank:false,span:true,options:pax.map(p=>[p.id,`${p.name} — ${p.booking_no}`])},{k:'notes',label:'Notes',type:'textarea',span:true}],
    onSave:async v=>{ const r=await kmc('/groups',{passenger_ids:ids,leader_id:v.leader_id,notes:v.notes}); LSEL.clear(); await grpDone(r.id,`Group ${r.group_no} created`); }});
}
