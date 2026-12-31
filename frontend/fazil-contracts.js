/* Fazil Desk: Hotels & Houseboats, and Contracts & Rates (one contract opens as a page of its own).
   The rules for a night's rate are on the server (cloudflare-worker/fazil.js). Costs come only from
   /fazil/contracts, which the server refuses to a sales login; the page is then not in the menu either.
   Uses the helpers of fazil-desk.js, fazil-library.js and fazil-packages.js. */
const SY_TYPE={hotel:'Hotel',resort:'Resort',villa:'Villa',homestay:'Homestay',apartment:'Apartment',camp:'Camp',houseboat:'Houseboat',other:'Other'}, MEALS={room_only:'Room only',breakfast:'Breakfast',half_board:'Half board',full_board:'Full board',all_inclusive:'All inclusive'};
const DAY_TYPE={all:'All days',weekday:'Weekdays only',weekend:'Weekends only'}, WEEK=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const opts=(o,v)=>(Array.isArray(o)?o:Object.entries(o)).map(([a,t])=>`<option value="${esc(a)}" ${String(a)===String(v)?'selected':''}>${esc(t)}</option>`).join('');
const isBoat=s=>s?.property_type==='houseboat', span2=(a,b)=>a===b||!b?fmtDate(a):`${fmtDate(a)} to ${fmtDate(b)}`, dayCount=n=>n===0?'today':`in ${plural(n,'day')}`;
// A search box redraws the page while someone types, and keeps the cursor.
function searchBox(id,pageId,set,render){ const x=$(id); if(x) x.oninput=e=>{ set(e.target.value); clearTimeout(searchBox.t); searchBox.t=setTimeout(()=>{ if(page!==pageId) return; render(); const y=$(id); y.focus(); y.setSelectionRange(y.value.length,y.value.length); },250); }; }

/* ═════════ Hotels & Houseboats ═════════ */
let STAYS=null, SUPS=[], syErr='', syQ='', syT='';
const stayOf=id=>(STAYS||[]).find(s=>s.id===Number(id));
async function loadStays(){ try{ const r=await api(FD_API+'stays'); STAYS=r.list; SUPS=r.suppliers; syErr=''; }catch(e){ syErr=e.message; } if(page==='stays') renderStays(); return STAYS; }
const roomsOf=s=>String(s?.room_types||'').split(/[\n,]/).map(x=>x.trim()).filter(Boolean);
function contractPill(s){ if(!('contract' in s)) return ''; const c=s.contract; return !c?pill('gray','No contract'):c.days<=30?pill('red',`Contract ends ${dayCount(c.days)}`):c.days<=60?pill('amber',`Contract ends ${dayCount(c.days)}`):pill('green',`Contract to ${fmtDate(c.end)}`); }
function renderStays(){
  if(!STAYS&&!syErr&&!renderStays.on){ renderStays.on=true; loadStays().finally(()=>{ renderStays.on=false; }); }
  const q=lc(syQ), L=(STAYS||[]).filter(s=>(!syT||(syT==='boat')===isBoat(s))&&(!q||lc([s.name,s.location,s.supplier].join(' ')).includes(q)));
  const row=s=>`<div class="li wrap stay"><img class="thumb" src="${esc(pkSrc(s.image_url)||'data:,')}" alt="" loading="lazy" onerror="this.classList.add('none')"><button class="t" style="text-align:left" data-act="syOpen" data-id="${s.id}"><b>${esc(s.name)}</b><span>${esc([SY_TYPE[s.property_type]||'Hotel',s.star_rating?`${s.star_rating} star`:'',s.location].filter(Boolean).join(' · '))}</span>${s.supplier?`<span>Supplier: ${esc(s.supplier)}</span>`:''}</button>${s.status==='inactive'?pill('gray','Hidden from customers'):''}${contractPill(s)}<div class="acts-row"><button class="btn sm" data-act="syOpen" data-id="${s.id}">Open</button><button class="btn sm" data-act="syEdit" data-id="${s.id}">Change</button></div></div>`;
  const el=draw('stays',`${head('Hotels &amp; Houseboats','The bot shows customers the name, place, photos and customer price. Supplier details and costs stay with your team.',`<button class="btn" data-act="syNew" data-id="houseboat">${ic('plus')}Houseboat</button><button class="btn primary" data-act="syNew" data-id="hotel">${ic('plus')}Hotel</button>`)}
    <div class="filters keep"><input class="inp" type="search" id="syQ" placeholder="Name, place or supplier" aria-label="Find a hotel or houseboat" value="${esc(syQ)}"><select class="inp" id="syT" aria-label="Show">${opts([['','Hotels and houseboats'],['hotel','Hotels'],['boat','Houseboats']],syT)}</select></div>
    <div class="card">${syErr?`<div class="empty"><b>Hotels could not be loaded</b>${esc(syErr)}<div><button class="btn" data-act="syReload">Try again</button></div></div>`:!STAYS?lines(5):L.map(row).join('')||(STAYS.length?emptyBox('Nothing found','Change the search or what is shown.'):emptyBox('No hotels yet','Add your first hotel or houseboat. Then you can add its contract and rates.','<button class="btn primary" data-act="syNew" data-id="hotel">Add a hotel</button>'))}</div>
    ${pageOn('properties')?'<p class="muted small">Videos, brochures and season prices for customers are on the <button class="link" data-page="properties">older hotels page</button>.</p>':''}`);
  if(!el) return; $('syT').onchange=e=>{ syT=e.target.value; renderStays(); }; searchBox('syQ','stays',v=>syQ=v,renderStays);
}
function stayForm(id,kind='hotel'){
  const s=id?stayOf(id):null, boat=s?isBoat(s):kind==='houseboat'; let photos=(s?.photos||[]).map(p=>({doc_id:p.doc_id,id:p.id})), up=0; const older=!photos.length&&s?.image_url;
  const v=s?{...s,price_from:Number(s.price_from)||'',star_rating:Number(s.star_rating)||'',currency:s.currency||cur()}:{property_type:boat?'houseboat':'hotel',currency:cur(),status:'active',trips:boat?'overnight':''};
  const more=(k,label,x={})=>({k,label,more:true,...x}), money2=PK_CUR.includes(v.currency)?PK_CUR:[...PK_CUR,v.currency], had=new Set(s?.meals||[]);
  const m=formModal({title:s?`Change ${esc(s.name)}`:boat?'New houseboat':'New hotel',values:v,saveLabel:'Save',draft:'',
    top:`<div class="field"><span class="lab">Photos</span><div class="photos cover" id="syPh"></div><div class="hint">Customers get the first three on WhatsApp.${older?' The photos added on the older page stay until you add new ones here.':''}</div></div><div class="field"><span class="lab">Meal plans</span><div class="chips">${Object.entries(MEALS).map(([k,t])=>`<label><input type="checkbox" data-meals value="${k}" ${had.has(k)?'checked':''}>${t}</label>`).join('')}</div></div>`,
    fields:[{k:'name',label:'Name',req:true},{k:'location',label:'Place',ph:boat?'Alleppey':'Munnar'},...(boat?[]:[{k:'property_type',label:'Type',type:'select',blank:false,options:Object.entries(SY_TYPE).filter(([k])=>k!=='houseboat')},{k:'star_rating',label:'Category',type:'select',blank:'Not set',options:[1,2,3,4,5,6,7].map(n=>[n,`${n} star`])}]),
      {k:'supplier',label:'Supplier',list:SUPS,ph:'Choose or type a new name',hint:'The same supplier as in Trip Accounts'},...(boat?[{k:'bedrooms',label:'Bedrooms',ph:'1, 2 or 3'},{k:'trips',label:'Cruise',type:'select',blank:'Not set',options:[['overnight','Overnight'],['day','Day cruise'],['both','Overnight and day cruise']]},{k:'ac',label:'AC timings',ph:'9 pm to 6 am'},{k:'route',label:'Route',ph:'Alleppey, Kumarakom'}]:[]),
      {k:'price_from',label:'Price customers see, from',type:'number',step:'any'},{k:'currency',label:'Currency',type:'select',blank:false,options:money2.map(c=>[c,c])},{k:'room_types',label:boat?'Cabin or boat types':'Room types',type:'textarea',span:true,ph:'One on each line',hint:'Use the same names in the contract'},
      more('contact','Contact person'),more('phone','Phone',{type:'tel'}),more('email','Email',{type:'email'}),more('check_in','Check-in',{ph:'2 pm'}),more('check_out','Check-out',{ph:'11 am'}),more('status','Show to customers',{type:'select',blank:false,options:[['active','Yes, the bot can offer it'],['inactive','No, only my team sees it']]}),more('amenities','Facilities',{type:'textarea',span:true,ph:'Pool, parking, WiFi'}),more('description','Description for customers',{type:'textarea',span:true}),more('notes','Notes for your team',{type:'textarea',span:true})],
    onSave:async x=>{
      if(up) throw new Error('Please wait until the photos are uploaded.');
      const r=await fdPost('stays/save',{...x,id:s?.id,version:s?.version,property_type:boat?'houseboat':x.property_type,meals:[...m.querySelectorAll('[data-meals]:checked')].map(i=>i.value),photos:photos.map(p=>p.doc_id)});
      return async()=>{ toast(`${x.name} was saved`); await loadStays(); if(_frames.ta) liveRefresh(_frames.ta); if(!s&&page==='stays') stayPanel(r.id); }; }});
  m.querySelector('.modal-b>.g2').after(...m.querySelectorAll('.modal-b>.field'));                  // name first, then photos and meals
  const box=m.querySelector('#syPh'), show=()=>{ box.innerHTML=photos.map((p,i)=>`<figure class="ph"><img data-photo="${p.id}" alt="Photo ${i+1}"><div>${i?`<button type="button" data-first="${i}">Put first</button>`:''}<button type="button" data-del="${i}" aria-label="Remove photo ${i+1}">Remove</button></div></figure>`).join('')+(photos.length<12?`<button type="button" class="addph" data-addph>${ic('plus')}<span>${up?`Uploading ${up}…`:'Add photos'}</span></button>`:''); pkPhotos(box); };
  const add=async fs=>{ fs=fs.filter(isPhoto).slice(0,12-photos.length-up); if(!fs.length) return toast('Choose photos, for example JPG or PNG. 12 fit at most.','err'); m._more=true; up+=fs.length; show(); for(const f of fs){ try{ const x=await fdUpload(await fdSmallPhoto(f),{kind:'cover',name:m.querySelector('#f_name').value||'Photo'}); photos.push({doc_id:x.doc_id,id:x.id}); }catch(e){ toast(`${f.name} was not added: ${e.message}`,'err'); } up--; if(m.isConnected) show(); } };
  box.onclick=e=>{ const b=e.target.closest('button'); if(!b) return; if('addph' in b.dataset) return pickFiles('image/*',true,add); m._more=true; const [p]=photos.splice(Number(b.dataset.first??b.dataset.del),1); if(b.dataset.first) photos.unshift(p); show(); };
  m.addEventListener('change',e=>{ if('meals' in e.target.dataset) m._more=true; }); dropZone(box,add); show();
}
/* One hotel: details, dates and contracts */
function stayPanel(id){
  const s=stayOf(id); if(!s) return; const boat=isBoat(s), kv=(l,v)=>v?`<div><span>${l}</span><b>${esc(v)}</b></div>`:'', C=pageOn('contracts');
  const o=drawer(esc(s.name),esc([SY_TYPE[s.property_type]||'Hotel',s.location].filter(Boolean).join(' · ')),`<div data-stay="${s.id}"></div>
    ${s.photos.length?`<div class="photos">${s.photos.map((p,i)=>`<figure class="ph" style="cursor:default"><img data-photo="${p.id}" alt="Photo ${i+1}"></figure>`).join('')}</div>`:''}
    <div class="card"><div class="kv">${kv('Supplier',s.supplier)}${kv('Contact',s.contact)}${kv('Phone',s.phone)}${kv('Email',s.email)}${kv('Meal plans',s.meals.map(m=>MEALS[m]).join(', '))}${kv(boat?'Cabin or boat types':'Room types',roomsOf(s).join(', '))}${kv('Bedrooms',boat&&s.bedrooms)}${kv('Cruise',boat&&{overnight:'Overnight',day:'Day cruise',both:'Overnight and day cruise'}[s.trips])}${kv('AC timings',boat&&s.ac)}${kv('Route',boat&&s.route)}${kv('Check-in',s.check_in)}${kv('Check-out',s.check_out)}${kv('Facilities',s.amenities)}${kv('Price customers see',Number(s.price_from)?`from ${money(s.price_from,s.currency)}`:'')}${kv('Notes for your team',s.notes)}</div>
      <div class="acts-row" style="margin-top:14px"><button class="btn sm" data-act="syEdit" data-id="${s.id}">Change</button><button class="btn sm" data-act="syDel" data-id="${s.id}">Delete</button></div></div>
    ${C?`<div class="card"><div class="card-h"><h2>Contract</h2>${contractPill(s)}</div><div class="acts-row">${s.contract?`<button class="btn sm" data-act="ctOpen" data-id="${s.contract.id}">Open the contract</button>`:''}${canContract()?`<button class="btn sm" data-act="ctNew" data-id="${s.id}">${ic('plus')}New contract</button>`:''}</div></div>`:''}
    <div class="card"><div class="card-h"><h2>Dates</h2><button class="btn sm" data-act="syDate" data-id="${s.id}">${ic('plus')}Add dates</button></div>${s.dates.map(d=>`<div class="li wrap"><div class="t"><b>${esc(span2(d.from_date,d.to_date))}</b><span>${esc(d.reason||'')}</span></div>${d.blackout?pill('red','Not available'):pill('green',`${d.units} available`)}<button class="btn sm" data-act="syDateDel" data-id="${s.id}" data-d="${d.id}">Remove</button></div>`).join('')||'<p class="muted">Add days when it is closed or full, or how many the supplier has for you.</p>'}</div>`);
  pkPhotos(o);
}
function stayDate(id){
  const s=stayOf(id);
  formModal({title:`Dates for ${esc(s.name)}`,values:{how:'1'},saveLabel:'Add',fields:[{k:'how',label:'What is it?',type:'select',blank:false,span:true,options:[['1','Not available'],['0','Available from the supplier']]},{k:'from_date',label:'First date',type:'date',req:true},{k:'to_date',label:'Last date',type:'date',hint:'Leave empty for one day'},{k:'units',label:isBoat(s)?'How many boats':'How many rooms',type:'number',hint:'Only when it is available'},{k:'reason',label:'Reason or note',ph:'Festival, repairs'}],
    onSave:async v=>{ try{ await fdPost('stays/date',{...v,id:s.id,blackout:v.how==='1'}); }catch(e){ e.field=e.data?.field; throw e; } await loadStays(); return ()=>{ toast('Dates added'); stayPanel(id); }; }});
}
const SY_ACTIONS={
  syNew:d=>stayForm(0,d.id||'hotel'), syOpen:d=>stayPanel(d.id), syEdit:d=>{ closeOverlays(); stayForm(d.id); }, syReload:()=>{ syErr=''; STAYS=null; renderStays(); }, syDate:d=>stayDate(d.id),
  syDateDel:async d=>{ const s=stayOf(d.id), x=s.dates.find(q=>q.id===Number(d.d)); if(!await sure('Remove these dates?',`<b>${esc(span2(x.from_date,x.to_date))}</b> will be removed from ${esc(s.name)}.`,'Remove')) return; try{ await fdPost('stays/date',{id:s.id,remove:x.id}); }catch(e){ toast(e.message,'err'); } await loadStays(); stayPanel(d.id); },
  syDel:async d=>{ const s=stayOf(d.id); if(!await sure('Delete it?',`<b>${esc(s.name)}</b> will be deleted. The bot will not offer it to customers any more.`,'Delete')) return; try{ await fdPost('stays/remove',{id:s.id}); closeOverlays(); toast(`${s.name} was deleted`); }catch(e){ toast(e.message,'err'); } loadStays(); if(_frames.ta) liveRefresh(_frames.ta); },
};

/* ═════════ Contracts & Rates ═════════ */
let CONS=null, ctErr='', ctWeek=[5,6], ctQ='', ctS='on';
const canContract=()=>FDME.role==='manager', conOf=id=>(CONS||[]).find(c=>c.id===Number(id));
async function loadCons(){ try{ const r=await api(FD_API+'contracts'); CONS=r.list; ctWeek=r.weekend; ctErr=''; }catch(e){ ctErr=e.message; } if(page==='contracts') renderCons(); else if(page==='dashboard') redraw(); return CONS; }
const ctWait=()=>{ if(!CONS&&!ctErr&&!ctWait.on){ ctWait.on=true; loadCons().finally(()=>{ ctWait.on=false; }); } };
const ctPill=c=>c.state==='ended'?pill('gray','Ended'):c.state==='later'?pill('blue',`Starts ${fmtDate(c.start_date)}`):c.renewed?pill('green','Renewed'):c.days<=30?pill('red',`Ends ${dayCount(c.days)}`):c.days<=60?pill('amber',`Ends ${dayCount(c.days)}`):pill('green','Active');
// What was asked in "Find a rate", and the answer. Kept while the page is redrawn.
const RF={where:'',trip:'night',from:'',to:'',rooms:'1',extra_bed:'',child_bed:'',child_nobed:'',res:null,err:'',busy:false};
function renderCons(){
  ctWait(); if(!STAYS&&!syErr&&!renderCons.on){ renderCons.on=true; loadStays().finally(()=>{ renderCons.on=false; if(page==='contracts') renderCons(); }); }
  const q=lc(ctQ), L=(CONS||[]).filter(c=>(ctS==='all'||(ctS==='on'?c.state!=='ended':ctS==='soon'?ctSoon(c):c.state==='ended'))&&(!q||lc([c.stay,c.location,c.ref].join(' ')).includes(q))).sort((a,b)=>ctS==='off'?b.end_date.localeCompare(a.end_date):a.end_date.localeCompare(b.end_date));
  const num=(k,l)=>`<div class="field"><label for="rf_${k}">${l}</label><input id="rf_${k}" data-rf="${k}" type="number" min="0" inputmode="numeric" value="${esc(RF[k])}"></div>`, date=(k,l)=>`<div class="field"><label for="rf_${k}">${l}</label><input id="rf_${k}" data-rf="${k}" type="date" value="${esc(RF[k])}"></div>`;
  const row=c=>`<div class="li wrap con"><button class="t" style="text-align:left" data-act="ctOpen" data-id="${c.id}"><b>${esc(c.stay)}</b><span>${esc([span2(c.start_date,c.end_date),c.ref,c.location].filter(Boolean).join(' · '))}</span></button>${pill('gray',c.rates?plural(c.rates,'rate'):'No rates yet')}${ctPill(c)}<div class="acts-row">${c.file?`<button class="btn sm" data-act="docOpen" data-id="${c.file.id}">PDF</button>`:''}<button class="btn sm" data-act="ctOpen" data-id="${c.id}">Open</button></div></div>`;
  const el=draw('contracts',`${head('Contracts &amp; Rates','What you pay hotels and houseboats. Only managers and accounts see this page.',canContract()?`<button class="btn primary" data-act="ctNew">${ic('plus')}New contract</button>`:'')}
    <div class="card"><div class="card-h"><h2>Find a rate</h2>${canContract()?'<button class="btn sm" data-act="ctWeek">Weekend days</button>':''}</div>
      <div class="g4"><div class="field"><label for="rf_where">Hotel or place</label><input id="rf_where" data-rf="where" list="rf_l" value="${esc(RF.where)}" placeholder="All" autocomplete="off"><datalist id="rf_l">${[...new Set((STAYS||[]).flatMap(s=>[s.name,s.location]).filter(Boolean))].map(x=>`<option value="${esc(x)}">`).join('')}</datalist></div><div class="field"><label for="rf_trip">For</label><select id="rf_trip" data-rf="trip">${opts([['night','Overnight stay'],['day','Houseboat day cruise']],RF.trip)}</select></div>${date('from',RF.trip==='day'?'Date':'Check-in')}${RF.trip==='day'?'':date('to','Check-out')}${num('rooms','Rooms or boats')}${num('extra_bed','Extra beds')}${num('child_bed','Children with bed')}${num('child_nobed','Children without bed')}</div>
      <div class="acts-row" style="margin-top:14px"><button class="btn primary" data-act="rfGo" ${RF.busy?'disabled':''}>${RF.busy?'Looking…':'Find rates'}</button></div><div class="er" role="alert" style="color:var(--red);margin-top:8px">${esc(RF.err)}</div>${rfHtml()}</div>
    <div class="filters keep"><input class="inp" type="search" id="ctQ" placeholder="Hotel, place or contract number" aria-label="Find a contract" value="${esc(ctQ)}"><select class="inp" id="ctS" aria-label="Show">${opts([['on','Active and coming'],['soon','Ending in 60 days'],['off','Ended'],['all','All contracts']],ctS)}</select></div>
    <div class="card">${ctErr?`<div class="empty"><b>Contracts could not be loaded</b>${esc(ctErr)}<div><button class="btn" data-act="ctReload">Try again</button></div></div>`:!CONS?lines(4):L.map(row).join('')||(CONS.length?emptyBox('Nothing found','Change the search or what is shown.'):emptyBox('No contracts yet','Add a contract with its dates and rates. You get an email 60 and 30 days before it ends.',canContract()?'<button class="btn primary" data-act="ctNew">New contract</button>':''))}</div>`);
  if(!el) return; $('ctS').onchange=e=>{ ctS=e.target.value; renderCons(); }; searchBox('ctQ','contracts',v=>ctQ=v,renderCons);
  el.querySelectorAll('[data-rf]').forEach(x=>{ x.oninput=()=>{ RF[x.dataset.rf]=x.value; if(x.id==='rf_trip') renderCons(); }; x.onkeydown=e=>{ if(e.key==='Enter') rfGo(); }; });
}
async function rfGo(){
  if(RF.busy) return; const s=(STAYS||[]).find(x=>lc(x.name)===lc(RF.where)); RF.busy=true; RF.err=''; renderCons();
  try{ RF.res={...await fdPost('contracts/find',{...RF,res:undefined,stay_id:s?.id,q:RF.where}),extra:Object.keys(RF_EXTRA).filter(k=>Number(RF[k])>0)}; }catch(e){ RF.res=null; RF.err=e.message; }
  RF.busy=false; if(page==='contracts') renderCons();
}
const RF_EXTRA={extra_bed:'an extra bed',child_bed:'a child with bed',child_nobed:'a child without bed'};
function rfHtml(){
  if(!RF.res) return ''; const L=RF.res.list; if(!L.length) return `<div class="notice" style="margin-top:12px">No contract has a rate for these dates. Ask the supplier, and enter the cost yourself in the quotation.</div>`;
  // Nights in a row with the same answer are one line.
  const runs=n=>n.reduce((a,x)=>{ const k=[x.status,x.rate_id,x.reason].join('|'), z=a.at(-1); z?.k===k?z.to=x.date:a.push({k,x,from:x.date,to:x.date}); return a; },[]);
  const line=({x,from,to})=>`<div class="li"><div class="t"><b>${esc(span2(from,to))}</b><span style="white-space:normal">${esc(x.status==='rate'?[x.season,DAY_TYPE[x.day_type],...RF.res.extra.filter(k=>x[k]!=null).map(k=>`${RF_EXTRA[k]} ${x[k]?money(x[k],x.currency):'free'}`)].filter(Boolean).join(' · '):x.reason+(x.status==='manual'?'. Enter the cost yourself.':''))}</span></div>${x.status==='rate'?`<b>${money(x.cost,x.currency)}</b>`:x.status==='blackout'?pill('red','Not available'):pill('amber','Manual')}</div>`;
  const st=r=>r.status==='blackout'?pill('red','Not available'):r.status==='full'?pill('red',`Only ${r.units} available`):r.status==='part'?pill('amber','Part of it is manual'):pill('green','Rate found');
  return `<div class="rates">${L.map(r=>`<details class="rate"><summary><span class="t"><b>${esc(r.stay)}</b><span>${esc([r.room,MEALS[r.meal],r.location].filter(Boolean).join(' · '))}</span></span>${st(r)}<b class="big">${r.status==='blackout'?'':Object.entries(r.total).map(([c,v])=>money(v,c)).join(' + ')}</b></summary>${runs(r.nights).map(line).join('')}${r.missing.length?`<p class="muted">The contract has no price for ${esc(r.missing.map(k=>RF_EXTRA[k]).join(' and '))}. It is not in the total.</p>`:''}${r.units!=null&&r.status!=='full'?`<p class="muted">The supplier has ${r.units} available.</p>`:''}</details>`).join('')}</div>${RF.res.more?'<p class="muted">Only the first 100 are shown. Enter a hotel or a place.</p>':''}`;
}
function weekendForm(){
  const m=modal({title:'Weekend days',body:`<p>Which nights use the weekend rate? For most hotels this is Friday and Saturday.</p><div class="chips">${WEEK.map((t,i)=>`<label><input type="checkbox" value="${i}" ${ctWeek.includes(i)?'checked':''}>${t}</label>`).join('')}</div><div class="er" role="alert" style="color:var(--red)"></div>`,foot:'<button class="btn" data-close>Cancel</button><button class="btn primary" data-save>Save</button>'});
  m.querySelector('[data-save]').onclick=async e=>{ e.target.disabled=true; try{ ctWeek=(await fdPost('contracts/settings',{weekend:[...m.querySelectorAll(':checked')].map(x=>Number(x.value))})).weekend; shut(m,true); toast('Weekend days saved'); if(RF.res) rfGo(); }catch(x){ e.target.disabled=false; m.querySelector('.er').textContent=x.message; } };
}

/* ── One contract. CT is what is on the page; it is saved only with the button. ── */
let CT=null;
const ctKey=()=>`fdesk_draft_contract${CT.id||'new'}_${clientId}_${myEmail}`, ctForm=()=>({b:CT.b,rates:CT.rates,dates:CT.dates}), CT_B=['stay_id','ref','start_date','end_date','currency','terms','child_terms'], CT_R=['room','meal','trip','season','from_date','to_date','day_type','cost','extra_bed','child_bed','child_nobed'];
const ctRate=(r={})=>({k:uid(),...Object.fromEntries(CT_R.map(k=>[k,r[k]==null?{trip:'night',day_type:'all'}[k]||'':String(r[k])]))}), ctDate=(d={})=>({k:uid(),from_date:d.from_date||'',to_date:d.to_date||'',reason:d.reason||''});
// The next contract starts the day after this one. A whole year moves by a year, so season dates stay on the same day.
function ctShift(start,end){ const next=addDays(end,1), y=Number(next.slice(0,4))-Number(start.slice(0,4)), days=Math.round((Date.parse(next)-Date.parse(start))/864e5); return next.slice(4)===start.slice(4)&&y>0?d=>{ const x=`${Number(d.slice(0,4))+y}${d.slice(4)}`; return x.endsWith('-02-29')&&new Date(x+'T00:00:00Z').getUTCDate()!==29?x.slice(0,8)+'28':x; }:d=>addDays(d,days); }
async function openContract(id,{stay,copy}={}){
  if(CT&&!ctLeave()) return; CT=null; const tok=openContract.tok=uid(); go('contract'); draw('contract',`${head('Contract','Loading…')}<div class="card">${lines(5)}</div>`);
  try{
    if(!STAYS) await loadStays(); if(syErr) throw new Error(syErr); const from=id||copy, one=from?await api(`${FD_API}contracts/one?id=${Number(from)}`):null; if(tok!==openContract.tok||page!=='contract') return;
    const d=one?.data||{stay_id:stay||'',currency:cur(),rates:[{}],dates:[]}; CT={id:Number(id)||0,version:id?one.version:0,req:uid()+uid()+uid(),file:id?one.file:null,up:null,pdf:null,dirty:!!copy,b:Object.fromEntries(CT_B.map(k=>[k,String(d[k]??'')])),rates:d.rates.map(ctRate),dates:d.dates.map(ctDate)};
    if(copy){ const s=ctShift(d.start_date,d.end_date); CT.b.ref=''; CT.b.start_date=s(d.start_date); CT.b.end_date=s(d.end_date); if(CT.b.end_date.slice(5)==='02-28'&&addDays(CT.b.end_date,1).endsWith('02-29')) CT.b.end_date=addDays(CT.b.end_date,1); CT.rates.forEach(r=>{ r.from_date=s(r.from_date); r.to_date=r.to_date===d.end_date?CT.b.end_date:s(r.to_date); }); CT.dates=[]; }
    const old=canContract()&&!copy&&parseJSON(localStorage.getItem(ctKey()),null); if(old?.b) CT.old=old; ctDraw();
  }catch(e){ if(page==='contract') draw('contract',`${head('Contract')}<div class="card"><div class="empty"><b>This contract could not be opened</b>${esc(e.message)}<div><button class="btn" data-page="contracts">Back to contracts</button></div></div></div>`); }
}
function renderContract(){ if(!CT&&!openContract.tok) go('contracts'); }
function ctLeave(){ if(!CT) return true; if(CT.busy){ toast('Please wait, the contract is being saved','warn'); return false; } if(CT.dirty&&!confirm('Leave without saving? Your changes stay as a draft on this device.')) return false; CT=null; openContract.tok=''; return true; }
function ctTouch(){ CT.dirty=true; CT.old=null; try{ localStorage.setItem(ctKey(),JSON.stringify(ctForm())); }catch(e){} ctState(); }
function ctState(){ const s=$('ctState'); if(!s) return; s.className='pill '+(CT.busy?'blue':CT.dirty?'amber':'green'); s.textContent=CT.busy||(CT.dirty?'Not saved yet':CT.id?'Saved':'New'); if($('ctSave')) $('ctSave').disabled=!!CT.busy; }
function ctDraw(focus){
  const {b}=CT, edit=canContract(), s=stayOf(b.stay_id), boat=isBoat(s), top=$('content').scrollTop, c=esc(b.currency);
  const f=(p,l,v,x={})=>`<div class="field ${x.span?'span':''}" data-f="${p}"><label for="ct_${p}">${l}${x.req?' <span class="req" aria-hidden="true">*</span>':''}</label>${x.o?`<select id="ct_${p}" data-c="${p}">${opts(x.o,v)}</select>`:x.area?`<textarea id="ct_${p}" data-c="${p}" rows="4" placeholder="${esc(x.ph||'')}">${esc(v)}</textarea>`:`<input id="ct_${p}" data-c="${p}" value="${esc(v)}" placeholder="${esc(x.ph||'')}" autocomplete="off" type="${x.t||'text'}" ${x.t==='number'?'min="0" step="any" inputmode="decimal"':''} ${x.l?`list="${x.l}"`:''}>`}<div class="er"></div></div>`;
  const list=[['','Choose'],...(STAYS||[]).map(x=>[x.id,x.name]),...(b.stay_id&&!s?[[b.stay_id,'Deleted hotel']]:[])], act=(a,k,i,t)=>`<button class="icon-btn" data-act="${a}" data-id="${k}" aria-label="${t}" title="${t}">${ic(i)}</button>`;
  const rate=(r,i)=>{ const p='r.'+r.k+'.'; return `<section class="pkday" data-id="${r.k}" aria-label="Rate ${i+1}"><div class="pkday-h"><b class="dn">Rate ${i+1}</b>${edit?`<button class="btn sm" data-act="ctCopy" data-id="${r.k}">Copy</button>${act('ctRateDel',r.k,'x',`Remove rate ${i+1}`)}`:''}</div>
    <div class="g4">${f(p+'room',boat?'Cabin or boat type':'Room type',r.room,{req:1,l:'ctRooms'})}${f(p+'meal','Meal plan',r.meal,{o:{'':'Not set',...MEALS}})}${boat?f(p+'trip','For',r.trip,{o:{night:'Overnight',day:'Day cruise'}}):''}${f(p+'day_type','Days',r.day_type,{o:DAY_TYPE})}${f(p+'season','Season name',r.season,{ph:'Peak'})}${f(p+'from_date','From',r.from_date,{t:'date'})}${f(p+'to_date','To',r.to_date,{t:'date'})}${f(p+'cost',`Cost ${boat?'of the boat':'per night'} (${c})`,r.cost,{t:'number',req:1})}${f(p+'extra_bed',`Extra bed (${c})`,r.extra_bed,{t:'number'})}${f(p+'child_bed',`Child with bed (${c})`,r.child_bed,{t:'number'})}${f(p+'child_nobed',`Child without bed (${c})`,r.child_nobed,{t:'number'})}</div></section>`; };
  const off=(d,i)=>{ const p='x.'+d.k+'.'; return `<div class="pkpol offrow"><div class="g3">${f(p+'from_date','First date',d.from_date,{t:'date',req:1})}${f(p+'to_date','Last date',d.to_date,{t:'date'})}${f(p+'reason','Reason',d.reason,{ph:'New Year'})}</div>${edit?act('ctOffDel',d.k,'x',`Remove date ${i+1}`):''}</div>`; };
  const pdf=CT.pdf?`${esc(CT.pdf.name)}: it is uploaded when you save`:CT.file?`${esc(CT.file.name)}, version ${CT.file.version}`:'No PDF yet', dis=edit?'':'disabled';
  const el=$('page-contract'); el._html=null; el.innerHTML=`<div class="phead pkbar"><button class="icon-btn" data-page="contracts" aria-label="Back to contracts" title="Back to contracts">${ic('fold')}</button><h1>${esc(CT.id?s?.name||'Contract':'New contract')}</h1><span id="ctState"></span><div class="grow"></div>${CT.id&&edit?'<button class="btn" data-act="ctDel">Delete</button><button class="btn" data-act="ctNext">Make the next one</button>':''}${edit?'<button class="btn primary" id="ctSave" data-act="ctSave">Save</button>':''}</div>
    ${CT.old?'<div class="notice">You have changes here that were never saved.<button class="btn sm" data-act="ctOld">Use them</button><button class="btn sm" data-act="ctOldNo">Delete them</button></div>':''}
    <datalist id="ctRooms">${roomsOf(s).map(x=>`<option value="${esc(x)}">`).join('')}</datalist>
    <div class="card"><div class="drop slim" id="ctDrop" style="margin:0"><div><b>Contract PDF</b><div class="muted">${pdf}</div></div><div class="acts-row">${CT.file?`<button class="btn sm" data-act="docOpen" data-id="${CT.file.id}">Open</button>`:''}${edit?`<button class="btn sm" data-act="ctPdf">${CT.file||CT.pdf?'Choose another':'Choose the PDF'}</button>`:''}</div></div><p class="muted small" style="margin-top:8px">It never gets a link for customers, and a sales login cannot open it.</p></div>
    <fieldset ${dis}><div class="card"><div class="card-h"><h2>Details</h2></div><div class="g3">${f('b.stay_id','Hotel or houseboat',b.stay_id,{o:list,req:1})}${f('b.start_date','First day',b.start_date,{t:'date',req:1})}${f('b.end_date','Last day',b.end_date,{t:'date',req:1})}${f('b.currency','Currency',b.currency,{o:(PK_CUR.includes(b.currency)?PK_CUR:[b.currency,...PK_CUR]).map(x=>[x,x])})}${f('b.ref','Contract number',b.ref)}</div></div></fieldset>
    <fieldset ${dis}><div class="card"><div class="card-h"><div><h2>Rates</h2><p class="muted small">No dates means the whole contract. The shortest season is used first, and a weekend rate before an all days rate.</p></div>${edit?`<button class="btn sm" data-act="ctRateAdd">${ic('plus')}Add a rate</button>`:''}</div><div class="ctlist">${CT.rates.map(rate).join('')||'<p class="muted">No rates yet.</p>'}</div></div></fieldset>
    <fieldset ${dis}><div class="card"><div class="card-h"><div><h2>Blackout dates</h2><p class="muted small">Days when these rates cannot be used.</p></div>${edit?`<button class="btn sm" data-act="ctOffAdd">${ic('plus')}Add dates</button>`:''}</div>${CT.dates.map(off).join('')||'<p class="muted">No blackout dates.</p>'}</div></fieldset>
    <fieldset ${dis}><div class="row"><div class="card">${f('b.terms','Cancellation terms',b.terms,{area:1})}</div><div class="card">${f('b.child_terms','Child policy and meal supplements',b.child_terms,{area:1,ph:'Children under 5 stay free. Gala dinner 1,500 per person.'})}</div></div></fieldset>`;
  $('content').scrollTop=top; ctState(); if(edit) dropZone($('ctDrop'),fs=>ctPdf(fs.find(faPdf))); if(focus) document.getElementById('ct_'+focus)?.focus();
}
document.getElementById('page-contract').addEventListener('input',e=>{
  const p=e.target.dataset.c; if(!CT||!p) return; const [g,k,x]=p.split('.');
  if(g==='b') CT.b[k]=e.target.value; else (g==='r'?CT.rates:CT.dates).find(z=>z.k===k)[x]=e.target.value;
  e.target.closest('.field').classList.remove('bad'); e.target.closest('.field').querySelector('.er').textContent=''; ctTouch(); if(p==='b.stay_id'||p==='b.currency') ctDraw(p);
});
function ctPdf(file){ if(!file) return toast('Only a PDF file can be added here','err'); CT.pdf=file; CT.up=null; ctTouch(); ctDraw(); }
function ctBad(p,t){ const f=document.querySelector(`#page-contract [data-f="${p}"]`); if(!f) return toast(t,'err'); f.classList.add('bad'); f.querySelector('.er').textContent=t; f.querySelector('[data-c]').focus(); f.scrollIntoView({block:'center'}); }
async function ctSave(){
  if(!CT||CT.busy) return; if(!CT.b.stay_id) return ctBad('b.stay_id','Choose the hotel or houseboat'); const ct=CT, sent=JSON.stringify(ctForm()), old=ctKey(), pdf=ct.pdf; let late=''; ct.busy='Saving…'; ctState();
  try{
    const name=`Contract ${stayOf(ct.b.stay_id)?.name||''} ${ct.b.start_date.slice(0,4)}`.replace(/\s+/g,' ').trim();
    if(pdf&&!ct.file&&!ct.up) ct.up=await fdUpload(pdf,{kind:'contract',name});                    // kept for a second try
    const boat=isBoat(stayOf(ct.b.stay_id)), r=await fdPost('contracts/save',{...ct.b,id:ct.id,version:ct.version,req:ct.req,doc_id:ct.up?.doc_id,rates:ct.rates.map(x=>boat?x:{...x,trip:'night'}),dates:ct.dates}); ct.id=r.id; ct.version=r.version; localStorage.removeItem(old);
    if(ct.up) ct.file=ct.up; else if(pdf&&ct.file) try{ ct.file=await fdUpload(pdf,{doc_id:ct.file.doc_id,name}); }catch(e){ late=e.message; }     // a new version, after the rates are safe
    if(!late&&ct.pdf===pdf){ ct.pdf=null; } ct.up=null; ct.busy='';
    if(CT===ct){ ct.dirty=JSON.stringify(ctForm())!==sent||!!ct.pdf; ctDraw(); } late?toast(`The contract is saved, but its PDF is still the old one: ${late}. Press Save to try again.`,'warn'):toast('Contract saved'); loadCons(); loadStays(); if(DOCS) loadDocs();
  }catch(e){
    ct.busy=''; ctState(); const d=e.data||{}, z=(d.part==='rates'?ct.rates:ct.dates)[d.row-1];
    if(e.code==='changed'){ const m=modal({title:'Someone else saved this contract',body:`<p>${esc(d.by?staffName(d.by):'A teammate')} saved it while you were working. Your changes are kept as a draft on this device.</p>`,foot:'<button class="btn" data-close>Stay here</button><button class="btn primary" data-yes>Open the saved one</button>'}); m.querySelector('[data-yes]').onclick=()=>{ shut(m,true); const id=ct.id; ct.dirty=false; openContract(id); }; }
    else if(d.field) ctBad(d.row&&z?`${d.part==='rates'?'r':'x'}.${z.k}.${d.field}`:'b.'+d.field,e.message); else toast(`Not saved: ${e.message}. Your changes are still here.`,'err');
  }
}
const ctAdd=(l,x,at,f)=>{ l.splice(at,0,x); ctTouch(); ctDraw(f); }, ctCut=(l,k,t)=>{ const i=CT[l].findIndex(x=>x.k===k), [x]=CT[l].splice(i,1), ct=CT; ctTouch(); ctDraw(); toast(t,'',()=>{ if(CT!==ct) return; CT[l].splice(i,0,x); ctTouch(); ctDraw(); }); };
const CT_ACTIONS={
  ctNew:d=>openContract(0,{stay:d.id}), ctOpen:d=>openContract(d.id), ctReload:()=>{ ctErr=''; CONS=null; renderCons(); }, ctWeek:()=>weekendForm(), rfGo:()=>rfGo(), ctSave:()=>ctSave(), ctPdf:()=>pickFiles('application/pdf,.pdf',false,fs=>ctPdf(fs.find(faPdf))),
  ctRateAdd:()=>{ const r=ctRate(); ctAdd(CT.rates,r,CT.rates.length,`r.${r.k}.room`); }, ctCopy:d=>{ const i=CT.rates.findIndex(r=>r.k===d.id), r={...CT.rates[i],k:uid()}; ctAdd(CT.rates,r,i+1,`r.${r.k}.day_type`); }, ctRateDel:d=>ctCut('rates',d.id,'Rate removed'),
  ctOffAdd:()=>{ const x=ctDate(); ctAdd(CT.dates,x,CT.dates.length,`x.${x.k}.from_date`); }, ctOffDel:d=>ctCut('dates',d.id,'Dates removed'),
  ctOld:()=>{ const o=CT.old; CT.b=o.b; CT.rates=o.rates; CT.dates=o.dates; ctTouch(); ctDraw(); }, ctOldNo:()=>{ localStorage.removeItem(ctKey()); CT.old=null; ctDraw(); }, ctNext:()=>openContract(0,{copy:CT.id}),
  ctDel:async()=>{ const c=CT; if(!await sure('Delete this contract?',`The contract with <b>${esc(stayOf(c.b.stay_id)?.name||'this hotel')}</b>, ${esc(span2(c.b.start_date,c.b.end_date))}, its rates${c.file?' and its PDF':''} will be deleted.`,'Delete')) return; try{ await fdPost('contracts/remove',{id:c.id}); }catch(e){ return toast(e.message,'err'); } localStorage.removeItem(ctKey()); c.dirty=false; go('contracts'); toast('Contract deleted'); loadCons(); loadStays(); if(DOCS) loadDocs(); },
};

/* ── Home: contracts that end soon and are not renewed ── */
const ctSoon=c=>c.state==='active'&&!c.renewed&&c.days<=60;
function contractCard(){
  if(!pageOn('contracts')) return ''; ctWait(); const L=(CONS||[]).filter(ctSoon).sort((a,b)=>a.days-b.days), n=L.filter(c=>c.days<=30).length;
  return `<div class="card"><div class="card-h"><h2>Contracts ending soon</h2>${CONS?`<span class="muted small">In 30 days: ${n} · In 60 days: ${L.length}</span>`:''}<button class="btn sm" data-page="contracts">All contracts</button></div>${ctErr?`<div class="empty">Contracts could not be loaded: ${esc(ctErr)}</div>`:!CONS?lines(2):L.slice(0,5).map(c=>`<button class="li" data-act="ctOpen" data-id="${c.id}"><div class="t"><b>${esc(c.stay)}</b><span>${esc(`last day ${fmtDate(c.end_date)}`)}</span></div>${ctPill(c)}</button>`).join('')||emptyBox('Nothing ends in the next 60 days','Contracts to renew show here.')}</div>`;
}
