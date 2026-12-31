/* Fazil Desk: Fares. One screen for Group and Special fares: PDF, price, seats, exact expiry time, bookings.
   Seats are counted by the server (cloudflare-worker/fazil-fares.js), which also keeps the bot's fare record right.
   Uses the helpers of fazil-desk.js and fazil-library.js. */
const FA_STATE={open:['green','Available'],limited:['amber','Few seats left'],full:['red','Full'],expired:['gray','Expired'],closed:['gray','Closed']}, FA_TYPE={group:'Group',special:'Special'};
let FARES=null, faErr='', faCode='', faQ='', faT='', faS='on';
const faKey=f=>f.source+':'+f.id, fareOf=k=>(FARES||[]).find(f=>faKey(f)===k), faLive=f=>f.state==='open'||f.state==='limited', faRoute=f=>[f.from,f.to].filter(Boolean).join(' to ')||'Fare';
const faEnds=f=>f.expires_at?fmtDT(f.expires_at):f.deadline?fmtDate(f.deadline):'';
const faName=f=>`${faRoute(f)}${f.departure_date?`, ${fmtDate(f.departure_date)}`:''}`;
async function loadFares(){
  try{ FARES=(await api(FD_API+'fares')).list; faErr=faCode=''; }catch(e){ faErr=e.message; faCode=e.code||''; if(faCode==='no_table') FARES=[]; }
  if(page==='fares') renderFares(); else if(page==='dashboard') renderDashboard(); return FARES;
}
const faWait=()=>{ if(!FARES&&!faErr&&!faWait.on){ faWait.on=true; loadFares().finally(()=>{ faWait.on=false; }); } };
function renderFares(){
  faWait();
  const q=lc(faQ), L=(FARES||[]).filter(f=>(!faT||f.source===faT)&&(faS==='all'||(faS==='on'?faLive(f)||f.state==='full':['expired','closed'].includes(f.state)))&&(!q||lc([f.from,f.to,f.airline,f.flight_number].join(' ')).includes(q)))
    .sort((a,b)=>(a.departure_date||'9').localeCompare(b.departure_date||'9'));
  const row=f=>{ const k=faKey(f), [c,t]=FA_STATE[f.state]; return `<div class="li wrap fare"><button class="t" style="text-align:left" data-act="faSeats" data-id="${k}"><b>${esc(faRoute(f))}</b><span>${esc([FA_TYPE[f.source],f.departure_date?`leaves ${fmtDate(f.departure_date)}`:'',f.airline,`${money(f.price,f.currency)} per person`].filter(Boolean).join(' · '))}</span>${faEnds(f)?`<span>${f.state==='expired'?'Ended':'Offered until'} ${esc(faEnds(f))}</span>`:''}</button>
    <div class="seatbox">${f.left==null?'<span class="muted">Seats not set</span>':`<b>${f.left}</b><span class="muted"> of ${f.total} left</span><div class="bar" aria-hidden="true"><i style="width:${f.total?Math.min(100,(f.booked+f.held)/f.total*100):0}%"></i></div>`}</div>${pill(c,t)}${f.pdf?'':pill('gray','No PDF')}
    <div class="acts-row">${faLive(f)&&f.file?`<button class="btn sm" data-act="faSend" data-id="${k}">Send</button>`:''}<button class="btn sm" data-act="faSeats" data-id="${k}">Seats</button><button class="btn sm" data-act="faEdit" data-id="${k}">Change</button><button class="btn sm" data-act="faMore" data-id="${k}" aria-label="More for ${esc(faRoute(f))}">More</button></div></div>`; };
  const opt=(o,v)=>o.map(([a,t])=>`<option value="${a}" ${a===v?'selected':''}>${t}</option>`).join('');
  const el=draw('fares',`${head('Fares','Group and special fares. The bot offers a fare until it expires or is full.','<button class="btn primary" data-act="faNew">'+ic('plus')+'New fare</button>')}
    ${faCode==='no_table'?`<div class="card">${emptyBox('Fares are not set up yet','Open the older package tools once. They prepare the lists for this account.','<button class="btn primary" data-page="pkgtools">Set up fares</button>')}</div>`:`
    <div class="drop" id="faDrop"><b>Drop a fare PDF here to publish it</b><span class="muted">or use the New fare button</span></div>
    <div class="filters keep"><input class="inp" type="search" id="faQ" placeholder="City or airline" aria-label="Find a fare" value="${esc(faQ)}"><select class="inp" id="faT" aria-label="Type">${opt([['','Group and special'],['group','Group'],['special','Special']],faT)}</select><select class="inp" id="faS" aria-label="Show">${opt([['on','On sale and full'],['off','Expired and closed'],['all','All fares']],faS)}</select></div>
    <div class="card">${faErr?`<div class="empty"><b>Fares could not be loaded</b>${esc(faErr)}<div><button class="btn" data-act="faReload">Try again</button></div></div>`:!FARES?lines(5):L.map(row).join('')||(FARES.length?emptyBox('Nothing found','Change the search or what is shown.'):emptyBox('No fares yet','Add a PDF, the route, price, seats and when it ends.','<button class="btn primary" data-act="faNew">New fare</button>'))}</div>`}`);
  if(!el||!$('faDrop')) return;
  dropZone($('faDrop'),fs=>{ const f=fs.find(faPdf); f?fareForm(null,f):toast('Only a PDF file can be added here','err'); });
  $('faT').onchange=e=>{ faT=e.target.value; renderFares(); }; $('faS').onchange=e=>{ faS=e.target.value; renderFares(); };
  $('faQ').oninput=e=>{ faQ=e.target.value; clearTimeout(renderFares.t); renderFares.t=setTimeout(()=>{ if(page!=='fares') return; renderFares(); const x=$('faQ'); x.focus(); x.setSelectionRange(x.value.length,x.value.length); },250); };
}
const faPdf=f=>/pdf$/i.test(f.type)||/\.pdf$/i.test(f.name);
const faLate=r=>r.synced===false&&toast('Saved. The bot will know within a few minutes.','warn');

/* ── New or change: the PDF and a few fields are enough; the rest is under "More details" ── */
function fareForm(k,file){
  const f=k?fareOf(k):null, e=f?.expires_at?new Date(f.expires_at):null, two=n=>String(n).padStart(2,'0'); let up=null;      // up: this file is already uploaded, for a second try
  const v=f?{...f,total:f.total??'',expires_day:e?localDay(e):f.deadline,expires_time:e?`${two(e.getHours())}:${two(e.getMinutes())}`:'',price:f.price||'',currency:f.currency||cur()}:{source:faT||'group',currency:cur(),expires_time:'',cabin_class:'economy'};
  const more=(k,label,x={})=>({k,label,more:true,...x}), keep=(o,x)=>x&&!o.some(a=>a[0]===x)?[...o,[x,x]]:o;
  const m=formModal({title:f?'Change fare':'New fare',values:v,saveLabel:f?'Save':'Publish',draft:f?'':'fare',again:()=>fareForm(k,file),
    top:`<div class="drop slim" id="fpDrop"><b id="fpName"></b><button class="btn sm" type="button" id="fpPick"></button></div>`,
    fields:[...(f?[]:[{k:'source',label:'Type',type:'select',blank:false,span:true,options:[['group','Group fare: a block of seats you hold'],['special','Special fare: an offer for a limited time']]}]),{k:'from',label:'From',req:true,ph:'Dubai'},{k:'to',label:'To',req:true,ph:'Kochi'},{k:'price',label:'Price per person',type:'number',step:'any',req:true},{k:'currency',label:'Currency',type:'select',blank:false,options:keep(PK_CUR.map(c=>[c,c]),v.currency)},
      {k:'total',label:'Total seats',type:'number',req:!f,hint:f&&(f.booked+f.held)?`${f.booked} booked, ${f.held} on hold`:''},{k:'departure_date',label:'Departure date',type:'date'},{k:'expires_day',label:'Offer ends on',type:'date',hint:'Leave empty to offer it until departure'},{k:'expires_time',label:'At this time',type:'time',hint:'Your local time. Empty means end of the day'},
      more('airline','Airline'),more('flight_number','Flight number'),more('departure_time','Departure time',{type:'time'}),more('arrival_time','Arrival time',{type:'time'}),more('return_date','Return date',{type:'date'}),more('baggage_allowance','Baggage',{ph:'30 kg'}),more('cabin_class','Class',{type:'select',blank:'Not set',options:keep([['economy','Economy'],['premium_economy','Premium economy'],['business','Business'],['first','First']],v.cabin_class)}),more('fare_type','Refund',{type:'select',blank:'Not set',options:keep([['refundable','Refundable'],['non_refundable','Not refundable']],v.fare_type)}),more('remarks','Notes for customers',{type:'textarea',span:true})],
    onSave:async x=>{
      const at=x.expires_day?new Date(`${x.expires_day}T${x.expires_time||'23:59'}`):null, body={...x,source:f?.source||x.source,id:f?.id,version:f?.version,expires_at:at?at.toISOString():''}; delete body.expires_time;
      if(!at&&x.expires_time) throw {field:'expires_day',message:'Choose the day too'};
      if(at&&at<=new Date()&&(!f||f.expires_at!==body.expires_at)&&!(f&&f.deadline===x.expires_day&&!f.expires_at)) throw {field:'expires_day',message:'This time has already passed'};
      const old=f?.file, name=`Fare ${x.from} to ${x.to}${x.departure_date?' '+x.departure_date:''}`;
      if(file&&!old){ up=up||await fdUpload(file,{kind:'fare',name}); body.doc_id=up.doc_id; }
      const r=await fdPost('fares/save',body); let late='';
      // A new version keeps the same link, so it goes up after the details are safe.
      if(file&&old) try{ await fdUpload(file,{doc_id:old.doc_id,name}); }catch(e){ late=e.message; }
      return ()=>{ late?toast(`The details are saved, but the PDF is still the old one: ${late}`,'warn'):toast(f?'Fare saved':'Fare published. The bot can offer it now.'); faLate(r); loadFares(); if(DOCS) loadDocs(); };
    }});
  const show=()=>{ m.querySelector('#fpName').textContent=file?file.name:f?.file?`PDF version ${f.file.version}`:f?.pdf?'A PDF link was added earlier':'Fare PDF (you can also add it later)'; m.querySelector('#fpPick').textContent=file||f?.pdf?'Choose another PDF':'Choose the PDF'; }, set=x=>{ if(!x||!faPdf(x)) return toast('Only a PDF file can be added here','err'); file=x; up=null; m._more=true; show(); };
  show(); m.querySelector('#fpPick').onclick=()=>pickFiles('application/pdf,.pdf',false,([x])=>set(x)); dropZone(m.querySelector('#fpDrop'),fs=>set(fs.find(faPdf)));
}

/* ── Seats ── */
async function seatPanel(k){
  let f=fareOf(k); if(!f) return; const tok=seatPanel.tok=uid(), tile=(l,v,c)=>`<div class="kpi" style="--k:var(--${c})"><span class="l"><i></i>${l}</span><span class="v">${v}</span></div>`;
  const put=list=>drawer(esc(faRoute(f)),esc([FA_TYPE[f.source]+' fare',f.departure_date?`leaves ${fmtDate(f.departure_date)}`:'',faEnds(f)?`offered until ${faEnds(f)}`:''].filter(Boolean).join(' · ')),`<div data-fare="${k}"></div>
    ${f.total==null?`<div class="notice">Enter the total seats first. Then bookings can be counted.<button class="btn sm" data-act="faEdit" data-id="${k}">Enter seats</button></div>`:`<div class="kpis three">${tile('Left',f.left,'green')}${tile('Booked',f.booked,'accent')}${tile('On hold',f.held,'amber')}</div>`}
    <div class="acts-row" style="margin:14px 0"><button class="btn primary" data-act="faBook" data-id="${k}" ${faLive(f)&&f.left?'':'disabled'}>${ic('plus')}Book or hold seats</button>${faLive(f)&&f.file?`<button class="btn" data-act="faSend" data-id="${k}">Send PDF</button>`:''}</div>${faLive(f)?'':`<p class="muted">${{full:'All seats are taken. Release seats to book again.',expired:'This fare has ended.',closed:'This fare is closed. You can open it again under More.'}[f.state]}</p>`}
    <h3>Customers</h3>${list===null?lines(3):typeof list==='string'?`<div class="empty">${esc(list)}</div>`:list.map(s=>`<div class="li wrap"><div class="t"><b>${esc(s.name)}</b><span>${esc([plural(s.seats,'seat'),s.status==='held'?`on hold until ${fmtDT(s.hold_until)}`:`booked ${fmtDate(s.created_at)}`,`by ${staffName(s.created_by)}`].join(' · '))}</span></div>${s.status==='held'?pill('amber','On hold'):pill('green','Booked')}<div class="acts-row">${s.status==='held'?`<button class="btn sm" data-act="faConfirm" data-id="${s.id}" data-k="${k}">Book now</button>`:s.lead_id&&findLead(s.lead_id)&&pageOn('trips')?`<button class="btn sm" data-act="newTrip" data-id="${s.lead_id}">Create trip</button>`:''}<button class="btn sm" data-act="faRelease" data-id="${s.id}" data-k="${k}" data-name="${esc(s.name)}" data-n="${s.seats}">Release</button></div></div>`).join('')||emptyBox('No bookings yet','Seats you book or hold show here.')}`);
  if(!document.querySelector(`.overlay [data-fare="${k}"]`)) put(null);
  let list; try{ list=(await api(`${FD_API}fares/seats?source=${f.source}&id=${f.id}`)).list; }catch(e){ list=e.message; }
  if(seatPanel.tok===tok&&document.querySelector(`.overlay [data-fare="${k}"]`)&&!document.querySelector('.modal-bg')){ f=fareOf(k)||f; put(list); }
}
const faAfter=async k=>{ await loadFares(); if(document.querySelector(`.overlay [data-fare="${k}"]`)) seatPanel(k); };
function bookForm(k){
  const f=fareOf(k), req=uid()+uid(), who=new Map(leads.filter(isOpen).slice(0,400).map(l=>[`${leadName(l)} (${leadPhone(l)})`,l])), hours={h2:2,h24:24,h48:48};
  formModal({title:`Seats on ${esc(faRoute(f))}`,note:`${plural(f.left,'seat')} left`,values:{seats:'1',how:'book'},saveLabel:'Save seats',fields:[{k:'name',label:'Customer',req:true,span:true,list:[...who.keys()],ph:'Type a name or choose from the list'},{k:'seats',label:'Seats',type:'number',req:true},{k:'how',label:'What to do',type:'select',blank:false,options:[['book','Book now'],['h2','Hold for 2 hours'],['h24','Hold for 1 day'],['h48','Hold for 2 days']]}],
    onSave:async v=>{ const l=who.get(v.name); let r; try{ r=await fdPost('fares/book',{source:f.source,id:f.id,name:l?leadName(l):v.name,lead_id:l?.Id,seats:Number(v.seats),hold_until:hours[v.how]?new Date(Date.now()+hours[v.how]*36e5).toISOString():'',req}); }catch(e){ if(e.code==='seats') loadFares(); e.field=e.data?.field; throw e; }
      return ()=>{ toast(`${plural(Number(v.seats),'seat')} ${v.how==='book'?'booked':'on hold'} for ${l?leadName(l):v.name}`); faLate(r); faAfter(k); }; }});
}
async function seatDo(d,action){
  if(action==='release'&&!await sure('Release these seats?',`${plural(Number(d.n),'seat')} of <b>${esc(d.name)}</b> can then be sold to someone else.`,'Release')) return;
  try{ const r=await fdPost('fares/seat',{id:Number(d.id),action}); toast(action==='book'?'Seats booked':'Seats released'); faLate(r); }catch(e){ toast(e.message,'err'); } faAfter(d.k);
}
async function fareClose(f,closed){ try{ const r=await fdPost('fares/close',{source:f.source,id:f.id,closed}); toast(closed?'Fare closed. The bot no longer offers it.':'Fare is open again'); faLate(r); }catch(e){ toast(e.message,'err'); } loadFares(); }
async function fareRemove(f){
  if(!await sure('Delete this fare?',`<b>${esc(faName(f))}</b>${f.file?' and its PDF':''} will be deleted.${f.file?' Links you already sent will stop working.':''}`,'Delete')) return;
  try{ await fdPost('fares/remove',{source:f.source,id:f.id}); toast('Fare deleted'); }catch(e){ toast(e.message,'err'); } loadFares(); if(DOCS) loadDocs();
}
const faSend=k=>{ const f=fareOf(k); sendDoc({name:`Fare ${faRoute(f)}`,caption:[`${faRoute(f)}${f.departure_date?`, ${fmtDate(f.departure_date)}`:''}`,`${money(f.price,f.currency)} per person`,faEnds(f)?`Offer until ${faEnds(f)}`:''].filter(Boolean).join('\n'),
  blob:async()=>{ await loadFares(); if(faErr) throw new Error(faErr); const g=fareOf(k); if(!g||!faLive(g)||!g.file) throw new Error('This fare is no longer on sale, so it was not sent.'); return fdBlob(g.file.id); }}); };        // checked again: it may have ended meanwhile
const FA_ACTIONS={
  faNew:()=>fareForm(), faEdit:d=>{ closeOverlays(); fareForm(d.id); }, faReload:()=>{ faErr=''; FARES=null; renderFares(); }, faSeats:d=>seatPanel(d.id), faBook:d=>bookForm(d.id), faSend:d=>faSend(d.id), faConfirm:d=>seatDo(d,'book'), faRelease:d=>seatDo(d,'release'),
  faMore:d=>{ const f=fareOf(d.id), b=(a,i,t)=>`<button data-act="${a}" data-id="${d.id}">${ic(i)}${t}</button>`, m=modal({title:esc(faName(f)),foot:'',body:`<div class="pick one">${f.pdf?b('faPdf','doc','Open the PDF')+b('faLink','doc','Copy the PDF link'):''}${f.closed?b('faOpen','check','Open for sale again'):b('faClose','x','Close: stop offering it')}${b('faDel','x','Delete')}</div>`}); m.addEventListener('click',e=>{ if(e.target.closest('[data-act]')) setTimeout(()=>shut(m,true)); }); },
  faPdf:d=>{ const f=fareOf(d.id); f.file?fdOpen(f.file.id):/^https?:/i.test(f.pdf)&&window.open(f.pdf,'_blank','noopener'); }, faLink:d=>copyLink(fareOf(d.id).pdf), faOpen:d=>fareClose(fareOf(d.id),false), faClose:d=>fareClose(fareOf(d.id),true), faDel:d=>fareRemove(fareOf(d.id)),
};

/* ── Home: fares that end today, and seats left ── */
const faToday=()=>{ const t=todayStr(); return (FARES||[]).filter(f=>faLive(f)&&(f.expires_at?localDay(f.expires_at):f.deadline)===t).length; };
function fareCard(){
  if(!pageOn('fares')) return ''; faWait(); if(faCode==='no_table') return '';
  const L=(FARES||[]).filter(f=>faLive(f)&&f.left!=null).sort((a,b)=>a.left/(a.total||1)-b.left/(b.total||1)).slice(0,5);
  return `<div class="card"><div class="card-h"><h2>Fares and seats left</h2><button class="btn sm" data-page="fares">All fares</button></div>${faErr?`<div class="empty">Fares could not be loaded: ${esc(faErr)}</div>`:!FARES?lines(2):L.map(f=>`<button class="li" data-act="faSeats" data-id="${faKey(f)}"><div class="t"><b>${esc(faRoute(f))}</b><span>${esc([f.departure_date?`leaves ${fmtDate(f.departure_date)}`:'',faEnds(f)?`until ${faEnds(f)}`:''].filter(Boolean).join(' · '))}</span></div>${pill(FA_STATE[f.state][0],`${f.left} of ${f.total} left`)}</button>`).join('')||emptyBox('No fares on sale','Publish a fare and its seats show here.')}</div>`;
}
