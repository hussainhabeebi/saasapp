/* Fazil Desk: Umrah packages with several departures and a price for each kind of room.
   Only a manager or accounts may change them; others see the selling prices (the server never sends them the costs).
   The bot sends the next departure, the lowest price and the PDF: the server copies them to the package it reads.
   Uses fdEditor and the field helpers of fazil-quotes.js. */
const UM_ROOM=[['quad','4 in a room'],['triple','3 in a room'],['double','2 in a room']], UM_MODE=[['flight','With flight'],['land','Without flight']], UM_ROOMS=Object.fromEntries(UM_ROOM), UM_MODES=Object.fromEntries(UM_MODE);
const UM_B=['name','currency','makkah_hotel','makkah_nights','madinah_hotel','madinah_nights','transport','flight','visa','meals','group_size','ziyarat','terms','notes'];
let UMS=null, umErr='', umCode='', umEdit=false, umQ='';

async function loadUmrah(){ try{ const r=await api(FD_API+'umrah'); UMS=r.list; umEdit=r.can_edit; umErr=umCode=''; }catch(e){ umErr=e.message; umCode=e.code||''; } if(page==='umrah') renderUmrah(); return UMS; }
const umSeats=s=>!s||s.left==null?'':pill(s.left<1?'red':s.left<6?'amber':'green',s.left<1?'Full':plural(s.left,'seat')+' free');
function renderUmrah(){
  if(!UMS&&!umErr&&!renderUmrah.on){ renderUmrah.on=true; loadUmrah().finally(()=>{ renderUmrah.on=false; }); }
  const q=lc(umQ), L=(UMS||[]).filter(u=>!q||lc([u.name,u.makkah_hotel,u.madinah_hotel].join(' ')).includes(q)), old=pageOn('umrahold')?'<button class="btn" data-page="umrahold">Pilgrims and photos</button>':'', plus=umEdit?`<button class="btn primary" data-act="umNew">${ic('plus')}New Umrah package</button>`:'';
  const row=u=>`<div class="li wrap"><button class="t" style="text-align:left" data-act="umOpen" data-id="${u.id}"><b>${esc(u.name||'Umrah package')}</b><span>${esc([u.next?`Next departure ${fmtDate(u.next)}`:'No departure ahead',u.dates>1?`${u.dates} departures`:'',u.from?`from ${money(u.from,u.currency)}`:'No price yet'].filter(Boolean).join(' · '))}</span></button>${umSeats(u.seats)}${u.file||u.pdf?pill('green','PDF ready'):pill('gray','No PDF')}${u.waiting?pill('amber','Reaches the bot soon'):''}<div class="acts-row"><button class="btn sm" data-act="umOpen" data-id="${u.id}">Open</button></div></div>`;
  const el=draw('umrah',`${head('Umrah Packages',UMS&&!umErr?plural(UMS.length,'package'):'',old+plus)}${umCode==='no_table'?`<div class="card">${emptyBox('Umrah packages are not set up yet','Open Pilgrims and photos once. It prepares the list for this account.',old)}</div>`
    :`<div class="filters keep"><input class="inp" type="search" id="umQ" placeholder="Name or hotel" aria-label="Find an Umrah package" value="${esc(umQ)}"></div><div class="card">${umErr?`<div class="empty"><b>Umrah packages could not be loaded</b>${esc(umErr)}<div><button class="btn" data-act="umReload">Try again</button></div></div>`:!UMS?lines(4):L.map(row).join('')||(UMS.length?emptyBox('Nothing found','Try another name.'):emptyBox('No Umrah packages yet','Add the hotels, the departures and a price for each kind of room.',plus))}</div>`}`);
  if(el) searchBox('umQ','umrah',v=>umQ=v,renderUmrah);
}

/* ═════════ One package ═════════
   A departure keeps its prices as p_<mode>_<room>_<adult|child> and p_<mode>__infant, its costs the same with c_. */
const UM=fdEditor({name:'umrahpkg',what:'package',form:x=>({b:x.b,dates:x.dates,days:x.days}),draw:()=>umDraw()});
const umCell=(mode,room,pax)=>`${mode}_${pax==='infant'?'':room}_${pax}`;
const umDate=(d,P=[])=>({k:uid()+uid(),date:d.date||'',return_date:d.return_date||'',seats:d.seats==null?'':String(d.seats),departure_id:String(d.departure_id||0),free:d.free||null,...Object.fromEntries(P.filter(p=>p.date===d.date).flatMap(p=>[['p_'+umCell(p.mode,p.sharing,p.pax),String(p.price)],...(p.cost==null?[]:[['c_'+umCell(p.mode,p.sharing,p.pax),String(p.cost)]])]))});
const umPrices=d=>UM_MODE.flatMap(([mode])=>[...UM_ROOM.flatMap(([sharing])=>[['adult',sharing],['child',sharing]]),['infant','']].map(([pax,sharing])=>({mode,sharing,pax,price:d['p_'+umCell(mode,sharing,pax)]??'',cost:d['c_'+umCell(mode,sharing,pax)]??''})).filter(p=>p.price!==''||p.cost!==''));
const umFill=r=>({b:{...Object.fromEntries(UM_B.map(k=>[k,String(r.data[k]??'')])),included:(r.data.included||[]).join('\n'),excluded:(r.data.excluded||[]).join('\n')},dates:(r.data.dates||[]).map(d=>umDate(d,r.prices)),days:kDays(r.data.days)});
async function openUmrah(id){
  if(UM.x&&!UM.leave()) return; UM.x=null; const tok=UM.tok=uid(); go('umrahpkg'); draw('umrahpkg',`${head('Umrah package','Loading…')}<div class="card">${lines(5)}</div>`);
  try{
    const r=await api(`${FD_API}umrah/one?id=${Number(id)||0}`); if(tok!==UM.tok||page!=='umrahpkg') return; if(!r.can_edit&&!r.id) throw new Error('Only a manager or accounts can add an Umrah package.');
    UM.x={id:r.id,version:r.version,edit:r.can_edit,ops:r.ops||[],file:r.file||null,pdf:r.pdf||'',pilgrims:r.pilgrims||0,dirty:false,calc:null,fam:{date:'',adults:'2',children:'0',infants:'0'},...umFill(r)}; if(!r.id){ UM.x.b.currency=cur(); UM.x.dates=[umDate({})]; }
    if(r.can_edit) UM.draft(); umDraw();
  }catch(e){ if(page==='umrahpkg') draw('umrahpkg',`${head('Umrah package')}<div class="card"><div class="empty"><b>This package could not be opened</b>${esc(e.message)}<div><button class="btn" data-page="umrah">Back to Umrah packages</button></div></div></div>`); }
}
function renderUmrahOne(){ if(!UM.x&&!UM.tok) go('umrah'); }
const umFrom=d=>{ const v=['flight','land'].map(m=>umPrices(d).filter(p=>p.mode===m&&p.pax==='adult'&&p.price!=='').map(p=>Number(p.price))).find(l=>l.length); return v?Math.min(...v):0; };
function umTable(d,mode,edit){
  const cell=(kind,room,pax,l)=>{ const k=kind+umCell(mode,room,pax), v=d[k]??''; return edit?`<input class="inp" type="number" min="0" step="any" inputmode="decimal" data-e="t.${d.k}.${k}" value="${esc(v)}" aria-label="${l}">`:v===''?'<span class="muted">Ask</span>':money(v,UM.x.b.currency); };
  const row=(t,kind,pax)=>`<tr class="${kind==='c_'?'cost':''}"><th scope="row">${t}</th>${pax==='infant'?`<td colspan="3">${cell(kind,'',pax,`${t}, ${UM_MODES[mode]}`)}</td>`:UM_ROOM.map(([r,n])=>`<td>${cell(kind,r,pax,`${t}, ${n}, ${UM_MODES[mode]}`)}</td>`).join('')}</tr>`, S=edit&&FDME.sees_money;
  return `<table class="sum rooms"><caption>${UM_MODES[mode]}</caption><thead><tr><td></td>${UM_ROOM.map(([,n])=>`<th scope="col">${n}</th>`).join('')}</tr></thead><tbody>${['adult','child','infant'].map(p=>{ const n=p[0].toUpperCase()+p.slice(1); return row(n,'p_',p)+(S?row(n+' cost','c_',p):''); }).join('')}</tbody></table>`;
}
function umDraw(focus){
  const x=UM.x, {b}=x, E=x.edit, top=$('content').scrollTop, el=$('page-umrahpkg'), f=(k,l,o)=>fdF('b.'+k,l,b[k],o), today=todayStr(); el._html=null;
  const dep=(d,i)=>{ const past=d.date&&d.date<today, op=x.ops.find(o=>String(o.id)===d.departure_id), used=m=>!E?umPrices(d).some(p=>p.mode===m):true, land=umPrices(d).some(p=>p.mode==='land');
    return `<section class="pkday" data-id="${d.k}" aria-label="Departure ${i+1}"><div class="pkday-h"><b class="dn">${d.date?esc(fmtDate(d.date)):'New departure'}</b>${past?pill('gray','Departed'):umSeats(op?{left:op.left}:d.free)}${E?icBtn('umDateDel',d.k,'x',`Remove departure ${i+1}`):''}</div>
      <div class="g4">${fdF(`t.${d.k}.date`,'Departure',d.date,{t:'date',req:1})}${fdF(`t.${d.k}.return_date`,'Return',d.return_date,{t:'date'})}${op?`<div class="field"><span class="lab">Seats</span><p style="padding-top:10px">${op.left} of ${op.total} free, counted in Umrah &amp; Visa Ops</p></div>`:fdF(`t.${d.k}.seats`,'Seats in total',d.seats,{t:'number'})}${x.ops.length||d.departure_id!=='0'?fdF(`t.${d.k}.departure_id`,'Departure in Umrah & Visa Ops',d.departure_id,{o:[['0','Not linked'],...x.ops.map(o=>[String(o.id),[fmtDate(o.date),o.name].filter(Boolean).join(' · ')]),...(d.departure_id!=='0'&&!op?[[d.departure_id,'An earlier departure']]:[])]}):''}</div>
      ${used('flight')?umTable(d,'flight',E):''}${E?`<details ${land?'open':''}><summary class="sub">Price without flight</summary>${umTable(d,'land',E)}</details>`:used('land')?umTable(d,'land',E):''}
      <div class="acts-row">${E?`<button class="btn sm" data-act="umDateCopy" data-id="${d.k}">Copy to another date</button>`:''}${x.id&&d.date&&!past?`<button class="btn sm" data-act="umCalc" data-id="${d.k}">Price for a family</button>`:''}</div></section>`; };
  el.innerHTML=`<div class="phead pkbar"><button class="icon-btn" data-page="umrah" aria-label="Back to Umrah packages" title="Back to Umrah packages">${ic('fold')}</button><h1>${esc(x.id?b.name||'Umrah package':'New Umrah package')}</h1>${E?'<span id="umrahpkgState"></span>':''}<div class="grow"></div>${x.id&&E?'<button class="btn" data-act="umMore">More</button>':''}<button class="btn" data-act="umPdf">Preview PDF</button>${E?'<button class="btn primary" id="umrahpkgSave" data-act="umSave">Save</button>':''}</div>${UM.notice()}
    <fieldset ${E?'':'disabled'}><div class="card"><div class="card-h"><h2>Details</h2></div><div class="g3">${f('name','Package name',{req:1,ph:'Ramadan Umrah, 10 days'})}${f('currency','Currency',{o:curList(b.currency||cur())})}${f('group_size','Group size',{ph:'25 to 40 people'})}${f('makkah_hotel','Hotel in Makkah')}${f('makkah_nights','Nights in Makkah',{t:'number'})}${f('transport','Transfers',{ph:'Air-conditioned bus'})}${f('madinah_hotel','Hotel in Madinah')}${f('madinah_nights','Nights in Madinah',{t:'number'})}${f('meals','Meals')}${f('flight','Flight',{ph:'Saudia, Kochi to Jeddah'})}${f('visa','Visa')}${f('ziyarat','Ziyarat')}</div></div></fieldset>
    <div class="card"><div class="card-h"><h2>Departures and prices per person</h2>${E?`<button class="btn sm" data-act="umDateAdd">${ic('plus')}Add a departure</button>`:''}</div><div class="ctlist" data-f="b.dates">${x.dates.map(dep).join('')||'<p class="muted">No departure yet.</p>'}<div class="er" style="color:var(--red)"></div></div></div>
    <fieldset ${E?'':'disabled'}>${daysCard(x.days)}<div class="row"><div class="card">${f('included','Included',{area:5,ph:'One line for each'})}</div><div class="card">${f('excluded','Not included',{area:5,ph:'One line for each'})}</div></div>
    <div class="card">${f('terms','Terms and conditions',{area:4})}<div style="height:12px"></div>${f('notes','Notes for your team',{area:2,hint:'Never printed in the PDF.'})}</div></fieldset>
    <div class="card"><div class="card-h"><h2>What customers get on WhatsApp</h2></div><p class="muted">The bot tells them the next departure, the lowest adult price and the free seats, and sends this PDF.</p><div class="li wrap" style="margin-top:8px"><div class="t"><b>Customer PDF</b><span>${x.file?`Version ${x.file.version}, ${esc(fmtDT(x.file.at))}`:x.pdf?'The bot now sends a PDF from a link that was added earlier.':'No PDF yet'}</span></div><div class="acts-row">${x.file?`<button class="btn sm" data-act="docOpen" data-id="${x.file.id}">Open</button><button class="btn sm" data-act="umSend">Send</button>`:''}${E?`<button class="btn sm primary" data-act="umPublish">${x.file?'Make it again':'Make the PDF'}</button>`:''}</div></div></div>`;
  $('content').scrollTop=top; UM.state(); if(focus) document.getElementById('e_'+focus)?.focus();
}
UM.typed=(p,g,k,f)=>{ if(g!=='t'||f!=='departure_id') return; const d=UM.x.dates.find(z=>z.k===k), o=UM.x.ops.find(z=>String(z.id)===d.departure_id); if(o){ d.date=o.date; d.return_date=o.return_date||d.return_date; } umDraw(p); };

async function umSave(quiet){
  const x=UM.x; if(!x||x.busy||!x.edit) return false; const D=[...x.dates], sent=JSON.stringify([x.b,x.dates,x.days]), key=UM.key(); x.busy='Saving…'; UM.state();
  try{
    const r=await fdPost('umrah/save',{...x.b,id:x.id,version:x.version,days:x.days,dates:D.map(d=>({date:d.date,return_date:d.return_date,seats:d.seats,departure_id:Number(d.departure_id)||0,prices:umPrices(d)}))}); localStorage.removeItem(key); Object.assign(x,{id:r.id,version:r.version}); if(JSON.stringify([x.b,x.dates,x.days])===sent) x.dirty=false;
    if(x.file){ x.busy='Updating the PDF…'; UM.state(); try{ await umMake(x); }catch(e){ toast(`Saved, but the PDF is still the old one: ${e.message}. Press "Make it again".`,'warn'); quiet=true; } }
    x.busy=''; loadUmrah(); if(UM.x===x) umDraw(); if(!quiet) toast(r.synced?'Umrah package saved':'Saved. The bot gets the change in a few minutes.'); return true;
  }catch(e){ x.busy=''; if(UM.x!==x) return false; UM.state(); const d=e.data||{}, z=D[d.row-1]; if(e.code==='changed') UM.clash(e,openUmrah); else if(z&&['date','return_date','seats'].includes(d.field)) UM.bad(`t.${z.k}.${d.field}`,e.message); else if(d.field&&!d.row) UM.bad('b.'+d.field,e.message); else toast(`Not saved: ${e.message}`,'err'); return false; }
}
const umSaved=async()=>UM.x.id&&!UM.x.dirty?true:umSave(true);
// Always from what is saved, written out one by one: no costs, no team notes.
async function umBlob(id){
  const r=await api(`${FD_API}umrah/one?id=${id}`), d=r.data, today=todayStr(), dates=d.dates.filter(q=>q.date>=today).map(q=>({date:q.date,return_date:q.return_date,prices:r.prices.filter(p=>p.date===q.date).map(({mode,sharing,pax,price})=>({mode,sharing,pax,price}))})).filter(q=>q.prices.length);
  if(!dates.length) throw new Error('Add a departure with its prices first'); const u=Object.fromEntries([...UM_B.filter(k=>k!=='notes'),'included','excluded','days'].map(k=>[k,d[k]||(['included','excluded','days'].includes(k)?[]:'')]));
  return (await FDPdf.umrah({u:{...u,dates},date:fmtDate,...await fdAgency()})).output('blob');
}
async function umMake(x){ const f=await fdUpload(new File([await umBlob(x.id)],'umrah.pdf',{type:'application/pdf'}),{kind:'umrah',owner_id:x.id,name:x.b.name.trim(),doc_id:x.file?.doc_id,made:'desk'}), r=await fdPost('umrah/pdf',{id:x.id,doc_id:f.doc_id}); x.file={...f,...r.file}; x.pdf=f.link; if(DOCS) loadDocs(); return r; }
async function umPublish(){
  const x=UM.x; if(x.busy) return; if(x.pdf&&!x.file&&!await sure('Use this PDF from now on?','The bot now sends a PDF from another link. It will send this new PDF instead.','Use this PDF')) return; const auto=x.file&&x.dirty; if(!await umSaved()||auto) return;
  x.busy='Making the PDF…'; UM.state(); try{ const r=await umMake(x); toast(r.synced?'The customer PDF is ready. The bot will send it.':'The PDF is ready. The bot gets it in a few minutes.'); }catch(e){ toast(`The PDF was not changed: ${e.message}`,'err'); } x.busy=''; loadUmrah(); if(UM.x===x) umDraw();
}
async function umPdf(){ const x=UM.x, w=window.open('','_blank'); if(x.edit&&!await umSaved()) return w?.close(); try{ const f=await umBlob(x.id); if(w){ const u=URL.createObjectURL(f); w.location=u; setTimeout(()=>URL.revokeObjectURL(u),6e4); } else fdSave(f,x.b.name); }catch(e){ w?.close(); toast(`The PDF could not be made: ${e.message}`,'err'); } }

/* ── What a family pays ── */
async function umCalc(k){
  if(UM.x.edit&&!await umSaved()) return; const x=UM.x, d=x.dates.find(z=>z.k===k), C=x.b.currency, n=(id,l,v)=>`<div class="field"><label for="uc_${id}">${l}</label><input id="uc_${id}" type="number" min="0" inputmode="numeric" value="${v}"></div>`, w={adult:['adult','adults'],child:['child','children'],infant:['infant','infants']};
  const m=modal({title:`Price for a family, ${esc(fmtDate(d.date))}`,body:`<div class="g3">${n('a','Adults',x.fam.adults)}${n('c','Children',x.fam.children)}${n('i','Infants',x.fam.infants)}</div><div id="ucR" aria-live="polite" style="margin-top:12px">${lines(2)}</div>`}); let L=[], run=0;
  const calc=async()=>{ const my=++run; x.fam={adults:m.querySelector('#uc_a').value,children:m.querySelector('#uc_c').value,infants:m.querySelector('#uc_i').value}; try{ const r=await fdPost('umrah/total',{id:x.id,date:d.date,...x.fam}); if(my!==run) return; L=r.list;
    m.querySelector('#ucR').innerHTML=L.map((o,i)=>`<div class="li wrap"><div class="t"><b>${UM_ROOMS[o.sharing]}, ${lc(UM_MODES[o.mode])}</b><span style="white-space:normal">${esc(o.rows.map(y=>`${plural(y.n,...w[y.pax])} × ${money(y.price,C)}`).join(' + '))}${FDME.sees_money&&o.margin!=null?` · margin ${money(o.margin,C)}`:''}</span></div>${o.missing.length?pill('amber',`No ${o.missing.join(' or ')} price`):`<b class="big">${money(o.total,C)}</b>${pageOn('quotes')&&o.rows.length?`<button class="btn sm" data-i="${i}">Make a quotation</button>`:''}`}</div>`).join('')||'<p class="muted">This departure has no prices yet.</p>'; }catch(e){ if(my===run) m.querySelector('#ucR').innerHTML=`<p style="color:var(--red)">${esc(e.message)}</p>`; } };
  m.addEventListener('input',()=>{ clearTimeout(calc.t); calc.t=setTimeout(calc,250); }); calc();
  m.addEventListener('click',async e=>{ const i=e.target.closest('[data-i]'); if(!i) return; const o=L[i.dataset.i], b=x.b, fam=x.fam; shut(m,true); if(UM.x?.dirty) return;
    openQuote(0,{fill:q=>{ Object.assign(q.b,{type:'tour',currency:C,title:b.name,destination:'Makkah and Madinah',start_date:d.date,end_date:d.return_date,adults:fam.adults||'0',children:fam.children||'0',infants:fam.infants||'0',included:b.included,excluded:b.excluded,terms:b.terms}); q.days=kDays(x.days);
      q.lines=o.rows.map(y=>qtLine({part:'tour',type:'package',title:`${b.name}, ${y.pax}`,details:[y.pax==='infant'?'':UM_ROOMS[o.sharing],lc(UM_MODES[o.mode]),[b.makkah_hotel,b.madinah_hotel].filter(Boolean).join(' and ')].filter(Boolean).join(', '),qty:y.n,sell:y.price,cost:y.cost??'',cost_currency:FDME.sees_money?C:'',source:y.cost!=null?'contract':'manual',has_cost:!FDME.sees_money,start_date:d.date,end_date:d.return_date,fresh:true,pick:{umrah:x.id,date:d.date,mode:o.mode,sharing:o.sharing,pax:y.pax}})); }}); });
}

const UM_ACTIONS={
  umNew:()=>openUmrah(0), umOpen:d=>openUmrah(d.id), umReload:()=>{ umErr=''; UMS=null; renderUmrah(); }, umSave:()=>umSave(), umPdf, umPublish, umCalc:d=>umCalc(d.id), umrahpkgOld:()=>UM.useOld(), umrahpkgOldNo:()=>UM.dropOld(),
  umDateAdd:()=>{ const d=umDate({}); UM.x.dates.push(d); UM.touch(); umDraw(`t.${d.k}.date`); }, umDateDel:d=>edCut(UM,'dates',d.id,'Departure removed',()=>umDraw()),
  umDateCopy:d=>{ const x=UM.x, a=x.dates.find(z=>z.k===d.id), z={...a,k:uid()+uid(),date:'',return_date:'',departure_id:'0',free:null}; x.dates.splice(x.dates.indexOf(a)+1,0,z); UM.touch(); umDraw(`t.${z.k}.date`); document.querySelector(`.pkday[data-id="${z.k}"]`).scrollIntoView({block:'start'}); toast('Copied with all prices. Enter the new date.'); },
  umSend:async()=>{ if(UM.x.edit&&!await umSaved()) return; const {b,file}=UM.x; sendDoc({name:b.name,caption:`Here is our Umrah package: ${b.name}`,blob:()=>fdBlob(file.id)}); },
  umMore:()=>{ const x=UM.x, m=modal({title:esc(x.b.name),foot:'',body:`<div class="pick one">${pageOn('umrahold')?`<button data-page="umrahold">${ic('people')}Pilgrims and photos</button>`:''}<button data-act="umDelete">${ic('x')}Delete</button></div>`}); m.addEventListener('click',e=>{ if(e.target.closest('[data-act]')) setTimeout(()=>shut(m,true)); }); },
  umDelete:async()=>{ const x=UM.x; if(!await sure('Delete this Umrah package?',`<b>${esc(x.b.name)}</b>, its departures and prices will be deleted. The bot will not offer it any more.`,'Delete')) return; try{ await fdPost('umrah/remove',{id:x.id}); }catch(e){ return toast(e.message,'err'); } localStorage.removeItem(UM.key()); x.dirty=false; go('umrah'); toast(`${x.b.name} was deleted`); loadUmrah(); },
};
