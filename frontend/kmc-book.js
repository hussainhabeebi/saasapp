/* 🎒 KMC bookings, the parts both booking forms share (kmc.html, before kmc-groups.js and kmc.js): pick a WhatsApp
   contact and the form fills itself, "Book" from a chat in the Inbox, and adults / children / infants. */
const PAX_TYPES=[['adult','Adult'],['child','Child'],['infant','Infant']];
const TYPE_KEYS={adult:['adults','rate','names'],child:['children','child_rate','names_child'],infant:['infants','infant_rate','names_infant']};
const typeTag=p=>p.pax_type==='child'?' <span class="pill blue">Child</span>':p.pax_type==='infant'?' <span class="pill violet">Infant</span>':'';
const nOf=(n,one,more)=>`${n} ${n===1?one:more}`;
// "2 adults, 1 child"; nothing when everyone is an adult.
const mixText=m=>m?.children||m?.infants?[[m.adults,'adult','adults'],[m.children,'child','children'],[m.infants,'infant','infants']].filter(x=>x[0]).map(x=>nOf(...x)).join(', '):'';
// Passengers against the seats of a batch: infants take none.
const seatsText=(t,cap)=>cap?`${t.seats??t.passengers??0}<span class="muted"> / ${Number(cap)}</span>${t.infants?`<span class="small muted" style="display:block">+${nOf(t.infants,'infant','infants')}</span>`:''}`:String(t.passengers||0);

/* One line per kind of traveller: how many, and the rate for each. */
const paxLines=v=>({type:'html',html:`<div class="paxl"><div class="paxl-h"><span>Travellers</span><span>How many</span><span>Rate per person</span></div>${[['adult','Adults',v.adultHint||'The leader is counted too'],['child','Children',''],['infant','Infants','No seat needed']].map(([t,label,hint])=>{ const [n,r]=TYPE_KEYS[t];
  return `<div class="paxl-r"><span><b>${label}</b>${hint?`<small>${hint}</small>`:''}</span><input data-k="${n}" type="number" min="0" step="1" inputmode="numeric" aria-label="Number of ${label.toLowerCase()}" placeholder="0" value="${esc(v[n]??'')}"><input data-k="${r}" type="number" min="0" step="0.01" inputmode="decimal" aria-label="Rate per ${t}" placeholder="${t==='adult'?'':t==='child'?'0 if free':'Free'}" value="${esc(v[r]??'')}"></div>`; }).join('')}<div class="hint" data-live="rate" aria-live="polite"></div></div>`});
const nameBoxes=(label,hint)=>[{k:'names',label,type:'textarea',span:true,hint},{k:'names_child',label:'Names of the children',type:'textarea',span:true,hint},{k:'names_infant',label:'Names of the infants',type:'textarea',span:true,hint}];
// Children's and infants' names are asked for only when there are any.
function wireNames(m,has){ const draw=()=>['child','infant'].forEach(t=>{ const b=m.querySelector(`[data-k="${TYPE_KEYS[t][2]}"]`); b.closest('.field').style.display=has(t)||b.value.trim()?'':'none'; }); m.addEventListener('input',draw); draw(); }
const typedNames=v=>PAX_TYPES.flatMap(([t])=>nameLines(v[TYPE_KEYS[t][2]]).map(x=>({...x,type:t})));
// What the lines on screen add up to. → {n, total, text}
function paxSum(k){
  const L=PAX_TYPES.map(([t,l])=>{ const [a,b]=TYPE_KEYS[t]; return {t,l:l.toLowerCase(),n:Math.max(0,Math.round(Number(k(a)))||0),r:Number(k(b))||0,blank:k(b)===''}; }).filter(x=>x.n), n=L.reduce((s,x)=>s+x.n,0), total=L.reduce((s,x)=>s+x.n*x.r,0);
  const mixed=L.some(x=>x.t!=='adult'), many={adult:'adults',child:'children',infant:'infants'};
  return {n,total,ready:L.length&&L.every(x=>x.r||(x.t!=='adult'&&!(x.t==='child'&&x.blank))),text:L.map(x=>`${mixed?nOf(x.n,x.l,many[x.t]):x.n}${x.r?` × ${money(x.r)}`:' free'}`).join(' + ')};
}

/* ── Who is it for: a WhatsApp contact ── */
const realName=l=>{ const n=String(l?.Name||'').trim(); return /^[+\d\s().-]{6,}$/.test(n)?'':n; };
const bookedFor=l=>K.passengers.filter(p=>p.status==='active'&&Number(p.lead_id)===Number(l.Id));
/* Fills name, phone and email from the contact, and the numbers from the last quotation where they are still empty. */
async function fillContact(m,l){
  const set=(k,v)=>{ const el=m.querySelector(`[data-k="${k}"]`); if(el){ el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); } }, blank=k=>m.querySelector(`[data-k="${k}"]`)?.value==='';
  m.dataset.lead=l.Id; set('name',realName(l)); set('phone',String(l.Phone||'').startsWith('ig:')?'':l.Phone||''); set('email',l.Email||'');
  let q={}; try{ q=(await kmc('/quote/list?lead_id='+l.Id)).mine?.[0]?.q||{}; }catch(e){}
  if(m.dataset.lead!==String(l.Id)) return;
  if(q.pax>1&&blank('adults')) set('adults',q.pax); if(q.rate) for(const k of ['rate','package_cost']) if(blank(k)) set(k,q.rate);
}
function contactPicker(m,lead){
  const box=document.createElement('div'); box.className='cpick'; m.querySelector('.g2').before(box);
  const at=l=>String(l.LastMsgAt||l.LastCustomerMsgAt||l.Date||l.CreatedAt||''), who=l=>`<b>${esc(realName(l)||leadPhone(l)||'No name')}</b><small>${esc(leadPhone(l))}${l.Destination?' · '+esc(l.Destination):''}</small>`;
  const search=()=>{
    delete m.dataset.lead;
    box.innerHTML=`<label class="cpick-l">💬 Pick a WhatsApp contact<input type="search" data-cq placeholder="Name or phone number" autocomplete="off"></label><div class="cpick-r" hidden></div>`;
    const q=box.querySelector('[data-cq]'), r=box.querySelector('.cpick-r');
    const draw=()=>{ const s=lc(q.value), d=digits(s), all=leads.filter(visibleLead), hit=s?all.filter(l=>lc(l.Name).includes(s)||(d.length>2&&digits(l.Phone).includes(d))):all, top=hit.slice().sort((a,b)=>at(a)<at(b)?1:-1).slice(0,6);
      r.hidden=false; r.innerHTML=top.length?`${s?'':'<div class="small muted">Latest chats</div>'}${top.map(l=>`<button type="button" data-cid="${Number(l.Id)}">${who(l)}</button>`).join('')}`:`<div class="small muted">${leads.length?'No contact found. Type the details below.':'Contacts are still loading…'}</div>`; };
    q.oninput=draw; q.onfocus=draw;
    r.onclick=e=>{ const b=e.target.closest('[data-cid]'), l=b&&findLead(b.dataset.cid); if(l){ chosen(l); fillContact(m,l); } };
  };
  const chosen=l=>{ const had=bookedFor(l);
    box.innerHTML=`<div class="cpick-on"><span>💬</span><div>${who(l)}</div><button type="button" class="btn sm" data-cx>Change</button></div>${had.length?`<div class="notice">Already booked: ${had.slice(0,3).map(p=>`${esc(p.booking_no)} · ${esc(depLabel(depOf(p.departure_id)))}`).join(', ')}${had.length>3?` and ${had.length-3} more`:''}</div>`:''}`;
    box.querySelector('[data-cx]').onclick=()=>{ search(); box.querySelector('[data-cq]').focus(); }; };
  if(lead){ chosen(lead); fillContact(m,lead); } else search();
}

/* ── "Book" in a chat: one traveller or a group, with the customer already filled in ── */
function bookLead(l){
  if(!can('passengers')) return toast('Only an admin or accounts staff can add bookings. An admin can change this in Settings.','err');
  if(!l) return toast('This contact is not in your list yet. Refresh and try again.','err');
  closeOverlays(); const had=bookedFor(l);
  const m=modal({title:`🎒 Book ${esc(realName(l)||leadPhone(l)||'this customer')}`, body:`${had.length?`<div class="notice">Already booked: ${had.slice(0,3).map(p=>`${esc(p.booking_no)} · ${esc(depLabel(depOf(p.departure_id)))}`).join(', ')}${had.length>3?` and ${had.length-3} more`:''}</div>`:''}
    <div class="bookwho"><button type="button" class="btn" data-one><b>🧍 One traveller</b><small>A single booking</small></button><button type="button" class="btn" data-grp2><b>👥 Group or family</b><small>Adults, children and infants together</small></button></div>`, foot:'<button class="btn" data-close>Cancel</button>'});
  m.querySelector('[data-one]').onclick=()=>{ m.remove(); editPassenger(null,{lead:l}); };
  m.querySelector('[data-grp2]').onclick=()=>{ m.remove(); newGroup({lead:l}); };
}
// From the Inbox inside this page (the chat says who it is, in case the contact is newer than the list here).
const bookFromChat=d=>bookLead(findLead(d.leadId)||(d.lead&&Number(d.lead.Id)===Number(d.leadId)?{...d.lead}:null));
