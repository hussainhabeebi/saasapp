/* 🎒 KMC bookings, shared by the forms (kmc.html, loaded before kmc-groups.js and kmc.js, which use it):
   adults, children and infants with a rate each; choosing a WhatsApp contact instead of typing the name and
   number; and a booking started from a chat in the Inbox. The Worker (kmc-groups.js) checks and adds up. */
const PAX=[['adult','Adult','adults','rate','names'],['child','Child','children','child_rate','names_child'],['infant','Infant','infants','infant_rate','names_infant']];
const paxPill=p=>p.pax_type==='child'?' <span class="pill blue">Child</span>':p.pax_type==='infant'?' <span class="pill violet">Infant</span>':'';
const paxMix=m=>{ const c=m?.children||0, i=m?.infants||0, a=(m?.pax||0)-c-i; return c||i?[[a,'adult','adults'],[c,'child','children'],[i,'infant','infants']].filter(x=>x[0]).map(([n,one,many])=>`${n} ${n===1?one:many}`).join(', '):''; };
const paxTypeField={k:'pax_type',label:'Passenger type',type:'select',blank:false,options:PAX.map(x=>[x[0],x[1]])};

/* ── 🛏️ Room sharing ── kept with the passenger and printed on every receipt (cloudflare-worker/kmc-rooms.js). */
const ROOMS=[['double','Double Sharing'],['triple','Triple Sharing'],['quad','Quad Sharing (4 persons)']];
const roomName=k=>ROOMS.find(x=>x[0]===k)?.[1]||'';
const roomField={k:'room',label:'Room sharing',type:'select',blank:'— Not chosen —',options:ROOMS};
// Keeps the box in step with who the form is for: what they have, else what their last quotation said.
// → {draw(again) when they change, value() to send: undefined when nothing was changed}.
function roomSync(m,who){
  const s=m.querySelector('[data-k="room"]'); let own=false, was='', turn=0; s.addEventListener('change',()=>{ own=true; });
  const draw=async again=>{
    const L=who().filter(Boolean), has=[...new Set(L.map(p=>p.room||''))], n=++turn, mixed=has.length>1; if(again) own=false; was=mixed?'':has[0]||'';
    s.options[0].textContent=mixed?'— Not the same for everyone: keep as it is —':roomField.blank; if(own) return; s.value=was;
    const ids=[...new Set(L.map(p=>p.lead_id).filter(Boolean))]; if(mixed||has[0]||ids.length!==1) return;
    let q; try{ q=(await kmc('/quote/list?lead_id='+ids[0])).mine?.[0]?.q; }catch(e){}
    if(q?.room&&n===turn&&!own&&m.isConnected) s.value=q.room;
  };
  draw(); return {draw,value:()=>s.value===was?undefined:s.value};
}

/* ── How many of each, and what each pays ── */
const paxFields=({min=1}={})=>[
  {k:'adults',label:'Adults',type:'number',req:min>0},{k:'children',label:'Children',type:'number'},{k:'infants',label:'Infants',type:'number'},
  {k:'rate',label:'Rate per adult',type:'number'},{k:'child_rate',label:'Rate per child',type:'number',ph:'0 if free'},{k:'infant_rate',label:'Rate per infant',type:'number',ph:'0 if free'}];
const nameFields=label=>[{k:'names',label,type:'textarea',span:true,hint:NAMES_HINT},{k:'names_child',label:'Names of the children (can be added later)',type:'textarea',span:true,hint:NAMES_HINT},{k:'names_infant',label:'Names of the infants (can be added later)',type:'textarea',span:true,hint:NAMES_HINT}];
const whole=v=>Math.max(0,Math.round(Number(v))||0);
const fieldOf=(m,k)=>m.querySelector(`[data-k="${k}"]`)?.closest('.field');
// The counts side by side, the rates under them, and only what the counts call for.
function paxRows(m,{leader=1}={}){
  for(const keys of [['adults','children','infants'],['rate','child_rate','infant_rate']]){ const f=keys.map(k=>fieldOf(m,k)), row=document.createElement('div'); row.className='trio'; f[0].before(row); row.append(...f); }
  m.querySelectorAll('.trio')[0].querySelectorAll('input').forEach(i=>{ i.step='1'; i.inputMode='numeric'; });
  m.querySelectorAll('.trio')[1].querySelectorAll('label').forEach(x=>x.insertAdjacentHTML('beforeend',' <span class="req">*</span>'));   // a rate on the screen is always needed
  const draw=()=>PAX.forEach(([,,n,rate,names],i)=>{ const c=whole(m.querySelector(`[data-k="${n}"]`).value); fieldOf(m,rate).classList.toggle('hidden',!c&&i>0); fieldOf(m,names)?.classList.toggle('hidden',i?!c:c<=leader); });
  m.addEventListener('input',draw); draw();
}
// "2 adults × ₹27,500 + 1 child × ₹15,000 = ₹70,000", from the boxes as they stand.
function paxSum(k){
  const L=PAX.map(([t,,n,rate])=>({t,many:n,n:whole(k(n)),rate:k(rate)})).filter(x=>x.n), total=L.reduce((s,x)=>s+x.n*(Number(x.rate)||0),0), ready=L.length>0&&L.every(x=>x.rate!=='');
  return {n:L.reduce((s,x)=>s+x.n,0), total, ready, html:L.length===1&&L[0].t==='adult'?`${L[0].n} × ${money(L[0].rate)} = <b>${money(total)}</b>`:`${L.map(x=>`${x.n} ${x.n===1?x.t:x.many} × ${money(x.rate)}`).join(' + ')} = <b>${money(total)}</b>`};
}
function paxHint(m,fn){ liveHint(m,'rate',fn); const h=m.querySelector('[data-live="rate"]'); m.querySelectorAll('.trio')[1].after(h); h.classList.add('paxsum'); }
// The form's values as the Worker takes them. A box that is not on the screen is not sent.
function paxValues(v){
  const out={...v, adults:whole(v.adults), children:whole(v.children), infants:whole(v.infants), names:[]};
  for(const [type,,n,rate,names] of PAX){ if(!out[n]||v[rate]==='') delete out[rate]; if(out[n]) out.names.push(...nameLines(v[names]).map(x=>({...x,type}))); if(names!=='names') delete out[names]; }
  return out;
}

/* ── A WhatsApp contact instead of typing ── */
// → {id()}: the enquiry the booking is linked to, or null.
function contactPicker(m,picked){
  const at=l=>String(l.LastCustomerMsgAt||l.LastMsgAt||l.Date||l.CreatedAt||''), list=leads.filter(l=>l.Phone&&!String(l.Phone).startsWith('ig:')&&visibleLead(l)).sort((a,b)=>at(b).localeCompare(at(a)));
  const box=document.createElement('div'); box.className='field cpick'; box.innerHTML='<label for="cpQ">WhatsApp contact</label><input id="cpQ" type="search" autocomplete="off" placeholder="Search a name or number, or type the details below"><div class="cpl hidden" role="listbox" aria-label="WhatsApp contacts"></div><div class="cpon hidden"></div>';
  m.querySelector('.g2').prepend(box); const q=box.querySelector('input'), L=box.querySelector('.cpl'), on=box.querySelector('.cpon'), set=(k,v)=>{ const el=m.querySelector(`[data-k="${k}"]`); if(el) el.value=v||''; };
  const draw=()=>{ const t=lc(q.value.trim()), d=t.replace(/\D/g,''), hit=list.filter(l=>!t||lc(l.Name).includes(t)||(d.length>2&&waNum(l.Phone).includes(d))).slice(0,t?8:5);
    L.innerHTML=(t?'':'<div class="small muted">Latest chats</div>')+(hit.map(l=>`<button type="button" role="option" data-cp="${l.Id}"><b>${esc(leadName(l))}</b><span>${esc(leadPhone(l))}</span></button>`).join('')||`<div class="small muted">${leads.length?'No contact found. Type the details below.':'Contacts are still loading. Type the details below.'}</div>`); L.classList.remove('hidden'); };
  const show=()=>{ q.classList.toggle('hidden',!!picked); L.classList.add('hidden'); on.classList.toggle('hidden',!picked); if(!picked) return;
    const had=K.passengers.filter(p=>Number(p.lead_id)===Number(picked.Id)&&p.status==='active');
    on.innerHTML=`<span>💬 <b>${esc(leadName(picked))}</b> ${esc(leadName(picked)===leadPhone(picked)?'':leadPhone(picked))}${had.length?`<div class="small" style="color:var(--amber)">Already booked: ${had.slice(0,3).map(p=>`${esc(p.booking_no)} · ${esc(depOf(p.departure_id)?.code||'')}`).join(', ')}${had.length>3?'…':''}</div>`:''}</span><button type="button" class="btn sm" data-cpx>Change</button>`; };
  q.onfocus=draw; q.oninput=e=>{ e.stopPropagation(); draw(); };
  box.addEventListener('click',e=>{
    const b=e.target.closest('[data-cp]'); if(b){ picked=list.find(l=>Number(l.Id)===Number(b.dataset.cp)); set('name',String(picked.Name||'').trim()); set('phone',leadPhone(picked)); set('email',picked.Email); show(); m.dispatchEvent(new Event('input')); }
    else if(e.target.closest('[data-cpx]')){ picked=null; show(); q.value=''; q.focus(); }
  });
  show(); return {id:()=>picked?Number(picked.Id):null};
}

/* ── From a chat in the Inbox ── kmc-quote.js puts the button in the chat's header: inside these pages it sends
   the chat here; in the phone app, and in the full-screen Inbox, it opens kmc.html#book-<enquiry>. */
let _bookBusy=false;
async function bookFromChat(d){
  const id=Number(d.leadId), l=findLead(id)||(d.phone?{Id:id,Name:d.name,Phone:d.phone}:null);
  if(!K.can) return; if(!can('passengers')) return toast('Your KMC role does not allow bookings. Ask the account admin.','err');
  if(!l) return toast('This enquiry is not in your list','err');
  if(_bookBusy||document.querySelector('.modal-bg')) return; _bookBusy=true;
  try{ await groupFromLead(l,{any:true}); }finally{ _bookBusy=false; }
}
