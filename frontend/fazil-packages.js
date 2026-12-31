/* Fazil Desk: Packages. One page for a whole package: details, day plan with photos, prices, policies, PDF.
   Name, price and PDF link stay in the account's own Packages table, which the WhatsApp bot reads.
   The day plan and policies are kept by the server (cloudflare-worker/fazil-library.js).
   Uses the helpers of fazil-desk.js and fazil-library.js; dragging is fazil-board.js. */
const PK_TYPES=[['tour','Tour'],['umrah','Umrah'],['hajj','Hajj'],['hotel','Hotel'],['farm stay','Farm stay'],['desert safari','Desert safari'],['dhow cruise','Dhow cruise'],['visa','Visa'],['custom','Other']];
const PK_CUR=['AED','INR','USD','SAR','QAR','OMR','KWD','BHD','EUR','GBP'], PK_COVER=['image_url','image_url_2','image_url_3'];
const PK_NUM=['nights','sell_price','child_price','child_nobed_price','infant_price'], PK_TEXT=['name','type','region','destination','currency','keywords','notes','booking_url'];
let PKGS=null, PKX={}, pkErr='', pkQ='';
let PK=null;                                   // the package being edited
const pkTable=()=>parseJSON(clientRecord?.ta_table_ids,{})?.packages, pkUrl=()=>`${NC}/api/v2/tables/${encodeURIComponent(pkTable())}/records`;
const pkPrice=p=>Number(p.sell_price)||Number(p.base_price)||0;
const uid=()=>Math.random().toString(36).slice(2,10);

/* ── List ── */
async function loadPackages(){
  if(!pkTable()){ PKGS=[]; pkErr='none'; }
  else try{ const [a,b]=await Promise.all([ncGet(`${pkUrl()}?where=(client_id,eq,${clientId})&limit=500&sort=-CreatedAt&offset=0`),api(FD_API+'packages')]); PKGS=a.list||[]; PKX=b.by||{}; pkErr=''; }catch(e){ pkErr=e.message; }
  if(page==='packages') renderPackages(); return PKGS;
}
const pkgOf=id=>(PKGS||[]).find(p=>Number(p.Id)===Number(id));
function renderPackages(){
  if(!PKGS&&!pkErr&&!renderPackages.on){ renderPackages.on=true; loadPackages().finally(()=>{ renderPackages.on=false; }); }
  const q=lc(pkQ), L=(PKGS||[]).filter(p=>!q||lc([p.name,p.destination,p.type].join(' ')).includes(q));
  const row=p=>{ const x=PKX[p.Id]||{}, pdf=x.pdf||p.pdf_url; return `<div class="li wrap"><button class="t" style="text-align:left" data-act="pkOpen" data-id="${p.Id}"><b>${esc(p.name||'Package')}</b><span>${esc([p.destination,Number(p.nights)?plural(Number(p.nights),'night'):'',pkPrice(p)?`${money(pkPrice(p),p.currency)} per person`:'No price yet'].filter(Boolean).join(' · '))}</span></button>${x.days?pill('blue',plural(x.days,'day')+' planned'):pill('gray','No day plan')}${pdf?pill('green','PDF ready'):pill('amber','No PDF')}<div class="acts-row">${x.pdf?`<button class="btn sm" data-act="pkSend" data-id="${p.Id}">Send</button>`:''}<button class="btn sm" data-act="pkOpen" data-id="${p.Id}">Change</button><button class="btn sm" data-act="pkMore" data-id="${p.Id}" aria-label="More for ${esc(p.name)}">More</button></div></div>`; };
  const el=draw('packages',`${head('Packages',PKGS&&!pkErr?plural(PKGS.length,'package'):'','<button class="btn" data-page="pkgtools">Import and older tools</button><button class="btn" data-act="pkRead">Read an old PDF</button><button class="btn primary" data-act="pkNew">'+ic('plus')+'New package</button>')}
    ${pkErr==='none'?`<div class="card">${emptyBox('Packages are not set up yet','Open the older tools once. They prepare the packages list for this account.','<button class="btn primary" data-page="pkgtools">Set up packages</button>')}</div>`
    :`<div class="filters keep"><input class="inp" type="search" id="pkQ" placeholder="Name or destination" aria-label="Find a package" value="${esc(pkQ)}"></div><div class="card">${pkErr?`<div class="empty"><b>Packages could not be loaded</b>${esc(pkErr)}<div><button class="btn" data-act="pkReload">Try again</button></div></div>`:!PKGS?lines(5):L.map(row).join('')||(q?emptyBox('Nothing found','Try another name or place.'):emptyBox('No packages yet','Make your first package with its day plan, photos and PDF.','<button class="btn primary" data-act="pkNew">New package</button>'))}</div>`}`);
  const s=el&&$('pkQ'); if(s) s.oninput=()=>{ pkQ=s.value; clearTimeout(renderPackages.t); renderPackages.t=setTimeout(()=>{ if(page!=='packages') return; renderPackages(); const x=$('pkQ'); x.focus(); x.setSelectionRange(x.value.length,x.value.length); },250); };
}

/* ── One package ── */
const pkKey=()=>`fdesk_draft_pkg_${PK.id||'new'}_${clientId}_${myEmail}`;
const pkForm=()=>({b:PK.b,days:PK.days,policies:PK.policies,show:PK.show,...(PK.check?{check:PK.check}:{})});
const pkFill=(b,d)=>({b,days:d.days.map(x=>({...x,k:uid(),price:x.price??''})),policies:d.policies.map(x=>({...x,k:uid()})),show:d.show_day_price});
async function openPackage(id,read){
  if(PK&&!pkLeave()) return; PK=null; const tok=openPackage.tok=uid(); go('package'); draw('package',`${head('Package','Loading…')}<div class="card">${lines(5)}</div>`);
  try{
    if(!PKGS||id&&!pkgOf(id)) await loadPackages(); if(pkErr==='none') return go('packages'); if(pkErr) throw new Error(pkErr);
    const p=id?pkgOf(id):{type:'tour',currency:cur()}, one=id?await api(`${FD_API}packages/one?id=${Number(id)}`):{version:0,data:{days:[],policies:[]}};
    if(tok!==openPackage.tok||page!=='package') return; if(!p) throw new Error('This package was not found. It may have been deleted.');
    const b=Object.fromEntries([...PK_TEXT.map(k=>[k,String(p[k]??'')]),...PK_NUM.map(k=>[k,Number(p[k])?String(Number(p[k])):'']),...PK_COVER.map(k=>[k,String(p[k]||'')])]);
    if(!b.sell_price&&pkPrice(p)) b.sell_price=String(pkPrice(p)); b.type=b.type||'tour'; b.currency=b.currency||cur(); b.inclusions=FDPdf.list(p.inclusions).join('\n'); b.exclusions=FDPdf.list(p.exclusions).join('\n');
    PK={id:Number(id)||0,version:one.version,pdf:one.pdf||null,link:String(p.pdf_url||''),dirty:false,...pkFill(b,one.data)};
    if(read) pkFromPdf(read); else{ const old=parseJSON(localStorage.getItem(pkKey()),null); if(old?.b) PK.old=old; }
    pkDraw();
  }catch(e){ if(page==='package') draw('package',`${head('Package')}<div class="card"><div class="empty"><b>This package could not be opened</b>${esc(e.message)}<div><button class="btn" data-page="packages">Back to packages</button></div></div></div>`); }
}
// The page is redrawn only when its parts change, never by a background refresh.
function renderPackage(){ if(!PK&&!openPackage.tok) go('packages'); }
function pkLeave(){ if(!PK) return true; if(PK.busy){ toast('Please wait, the package is being saved','warn'); return false; } if(PK.dirty&&!confirm('Leave without saving? Your changes stay as a draft on this device.')) return false; PK=null; openPackage.tok=''; return true; }
function pkTouch(){ PK.dirty=true; PK.old=null; try{ localStorage.setItem(pkKey(),JSON.stringify(pkForm())); }catch(e){} pkState(); }
function pkState(){ const s=$('pkState'); if(!s) return; s.className='pill '+(PK.busy?'blue':PK.dirty?'amber':'green'); s.textContent=PK.busy||(PK.dirty?'Not saved yet':PK.id?'Saved':'New'); $('pkSave').disabled=!!PK.busy; const t=PK.days.filter(d=>d.price!==''), el=$('pkTotal'); if(el) el.textContent=t.length?`Total of ${plural(t.length,'day price')}: ${money(t.reduce((a,d)=>a+(Number(d.price)||0),0),PK.b.currency)}. This is separate from the selling price.`:'No day prices yet. You can leave any day empty.'; }

function pkDraw(focus){
  const b=PK.b, top=$('content').scrollTop, f=(k,l,x={})=>`<div class="field ${x.span?'span':''}" data-f="${k}"><label for="pk_${k}">${l}${x.req?' <span class="req" aria-hidden="true">*</span>':''}</label>${x.opts?`<select id="pk_${k}" data-p="b.${k}">${x.opts.map(([v,t])=>`<option value="${esc(v)}" ${v===b[k]?'selected':''}>${esc(t)}</option>`).join('')}</select>`:x.area?`<textarea id="pk_${k}" data-p="b.${k}" rows="${x.area}" placeholder="${esc(x.ph||'')}">${esc(b[k])}</textarea>`:`<input id="pk_${k}" data-p="b.${k}" value="${esc(b[k])}" placeholder="${esc(x.ph||'')}" ${x.num?'type="number" min="0" step="any" inputmode="decimal"':''}>`}${x.hint?`<div class="hint">${x.hint}</div>`:''}<div class="er"></div></div>`;
  const keep=(opts,v)=>v&&!opts.some(o=>o[0]===v)?[...opts,[v,v]]:opts, ta=(k,l,rows,v,x='')=>`<div class="field"><label for="${k}">${l}</label><textarea id="${k}" data-p="${k}" rows="${rows}" ${x}>${esc(v)}</textarea></div>`;
  const day=(d,i)=>`<section class="pkday" data-col="${d.k}" data-id="${d.k}" aria-label="Day ${i+1}"><div class="pkday-h"><button class="grip" data-grip aria-label="Hold and drag day ${i+1} to another place" title="Drag to another place">${ic('drag')}</button><b class="dn">Day ${i+1}</b><input class="inp" data-p="d.${d.k}.title" value="${esc(d.title)}" placeholder="Title, for example Arrival in Kochi" aria-label="Title of day ${i+1}"><button class="icon-btn" data-act="pkUp" data-id="${d.k}" ${i?'':'disabled'} aria-label="Move day ${i+1} up" title="Move up">${ic('up')}</button><button class="icon-btn" data-act="pkDown" data-id="${d.k}" ${i<PK.days.length-1?'':'disabled'} aria-label="Move day ${i+1} down" title="Move down">${ic('down')}</button><button class="icon-btn" data-act="pkDayDel" data-id="${d.k}" aria-label="Remove day ${i+1}" title="Remove">${ic('x')}</button></div>
    ${ta(`d.${d.k}.text`,'What happens on this day',3,d.text)}
    <div class="pkday-r"><div class="field"><span class="lab">Meals</span><div class="chips">${['breakfast','lunch','dinner'].map(m=>`<label><input type="checkbox" data-meal="${d.k}" value="${m}" ${d.meals.includes(m)?'checked':''}>${m[0].toUpperCase()+m.slice(1)}</label>`).join('')}</div></div><div class="field"><label for="st_${d.k}">Stay</label><input id="st_${d.k}" data-p="d.${d.k}.stay" value="${esc(d.stay)}" placeholder="Hotel or houseboat"></div><div class="field"><label for="pr_${d.k}">Price for this day (${esc(b.currency)})</label><input id="pr_${d.k}" data-p="d.${d.k}.price" type="number" min="0" step="any" inputmode="decimal" value="${esc(d.price)}" placeholder="Leave empty"></div></div>
    <div class="photos" data-cards>${d.photos.map(p=>`<figure class="ph" data-id="${d.k}:${p}"><img data-photo="${p}" alt="Photo of day ${i+1}" draggable="false"><div><button data-act="pkPhMove" data-id="${d.k}:${p}">Move</button><button data-act="pkPhDel" data-id="${d.k}:${p}" aria-label="Remove this photo">Remove</button></div></figure>`).join('')}<button class="addph" data-act="pkPhAdd" data-id="${d.k}">${ic('plus')}<span>${d.up?`Uploading ${d.up}…`:'Add photos'}</span></button></div></section>`;
  const own=PK.pdf, pdfText=own?`${own.made==='desk'?'Made here':'Your own PDF'}, version ${own.version}, ${esc(fmtDT(own.at))}`:PK.link?'The bot now sends a PDF from a link that was added earlier.':'No PDF yet. The bot cannot send one for this package.';
  const el=$('page-package'); el._html=null; el.innerHTML=`<div class="phead pkbar"><button class="icon-btn" data-page="packages" aria-label="Back to packages" title="Back to packages">${ic('fold')}</button><h1>${esc(PK.id?b.name||'Package':'New package')}</h1><span id="pkState"></span><div class="grow"></div><button class="btn" data-act="pkPreview">Preview PDF</button><button class="btn" data-act="pkDownload">Download</button><button class="btn primary" id="pkSave" data-act="pkSave">Save</button></div>
    ${PK.old?`<div class="notice">You have changes here that were never saved.<button class="btn sm" data-act="pkOld">Use them</button><button class="btn sm" data-act="pkOldNo">Delete them</button></div>`:''}
    ${PK.check?pkCheckCard():''}<div class="card"><div class="card-h"><h2>Details</h2></div><div class="g3">${f('name','Package name',{req:1,ph:'Kerala family tour'})}${f('destination','Destination',{ph:'Kochi, Munnar, Alleppey'})}${f('nights','Nights',{num:1})}${f('type','Type',{opts:keep(PK_TYPES,b.type)})}${f('region','Region',{opts:keep([['','Not set'],['international','International'],['domestic','Domestic']],b.region)})}${f('currency','Currency',{opts:keep(PK_CUR.map(c=>[c,c]),b.currency)})}</div></div>
    <div class="card"><div class="card-h"><h2>Selling price per person</h2></div><div class="g4">${f('sell_price','Adult',{num:1})}${f('child_price','Child with bed',{num:1})}${f('child_nobed_price','Child without bed',{num:1})}${f('infant_price','Infant',{num:1})}</div></div>
    <div class="card"><div class="card-h"><h2>Day by day</h2><div class="acts-row"><button class="btn sm" data-act="pkArrange">Arrange my places</button><button class="btn sm" data-act="pkDayAdd">${ic('plus')}Add a day</button></div></div>
      <div id="pkDays">${PK.days.map(day).join('')||emptyBox('No days yet','Add a day, or enter your places and let Fazil Desk put them in days.','<button class="btn" data-act="pkDayAdd">Add day 1</button>')}</div>
      ${PK.days.length?`<div class="next"><div><b id="pkTotal"></b></div><label class="sw"><input type="checkbox" id="pkShow" ${PK.show?'checked':''}>Show day prices in the customer PDF</label></div>`:''}</div>
    <div class="row"><div class="card">${f('inclusions','Included',{area:6,ph:'One line for each'})}</div><div class="card">${f('exclusions','Not included',{area:6,ph:'One line for each'})}</div></div>
    <div class="card"><div class="card-h"><h2>Policies</h2><button class="btn sm" data-act="pkPol">${ic('plus')}Add a policy</button></div>${PK.policies.map(p=>`<div class="pkpol"><div class="pkday-h"><input class="inp" data-p="p.${p.k}.title" value="${esc(p.title)}" aria-label="Title"><button class="icon-btn" data-act="pkPolDel" data-id="${p.k}" aria-label="Remove ${esc(p.title)}" title="Remove">${ic('x')}</button></div><textarea class="inp area" data-p="p.${p.k}.text" rows="4" aria-label="Text of ${esc(p.title)}">${esc(p.text)}</textarea></div>`).join('')||'<p class="muted">Choose from your saved policies. You can then change the text for this package only.</p>'}</div>
    <div class="card"><div class="card-h"><h2>What customers get on WhatsApp</h2></div><p class="muted">The bot sends these photos and this PDF when a customer asks about the package.</p>
      <div class="photos cover">${PK_COVER.filter(k=>b[k]).map((k,i)=>`<figure class="ph"><img src="${esc(pkSrc(b[k]))}" alt="Photo ${i+1}" onerror="this.alt='Photo from a link'"><div><button data-act="pkCovDel" data-id="${k}" aria-label="Remove photo ${i+1}">Remove</button></div></figure>`).join('')}${PK_COVER.some(k=>!b[k])?`<button class="addph" data-act="pkCov">${ic('plus')}<span>${PK.covUp?'Uploading…':'Add photos (3 at most)'}</span></button>`:''}</div>
      <div class="li wrap" style="margin-top:12px"><div class="t"><b>Customer PDF</b><span style="white-space:normal">${pdfText}</span></div><div class="acts-row">${own?`<button class="btn sm" data-act="docOpen" data-id="${own.id}">Open</button><button class="btn sm" data-act="pkSendThis">Send</button>`:''}<button class="btn sm" data-act="pkUpload">Upload my own PDF</button><button class="btn sm primary" data-act="pkPublish">${own?'Make it again':'Make the PDF'}</button></div></div>${own?.made==='desk'?'<p class="muted small">It is made again each time you save, and the link always opens the newest one.</p>':''}</div>
    <details class="card"><summary>More settings</summary><div class="g2" style="margin-top:12px">${f('keywords','Words customers use',{ph:'kerala tour, houseboat',hint:'With commas. A message with one of them gets this package.'})}${f('booking_url','Booking link',{ph:'https://'})}${f('notes','Notes for your team',{area:3,span:1,hint:'Never printed in the PDF.'})}</div></details>`;
  $('content').scrollTop=top; pkState(); pkPhotos(el); el.classList.toggle('beside',!!PK.check); if(PK.check) pkOrig(el);
  const days=$('pkDays');
  if(PK.days.length){
    FDBoard.attach(days,{card:'.ph',column:'.pkday',grip:'button',onDrop:pkPhTo,scroller:$('content')});
    FDBoard.attach(days,{card:'.pkday',column:'.pkday',handle:'[data-grip]',here:false,scroller:$('content'),onDrop:(a,z)=>pkDayTo(a,PK.days.findIndex(d=>d.k===z))});
    days.querySelectorAll('.pkday').forEach(s=>dropZone(s,files=>pkPhAdd(s.dataset.id,files)));
  }
  dropZone(el.querySelector('.cover'),pkCover);
  if(focus) el.querySelector(focus)?.focus({preventScroll:true});
}
// One listener for the whole page: what is typed goes straight into PK.
function pkInput(e){
  const t=e.target; if(!PK) return;
  if(t.dataset.meal){ const d=pkDay(t.dataset.meal); d.meals=['breakfast','lunch','dinner'].filter(m=>m===t.value?t.checked:d.meals.includes(m)); }
  else if(t.id==='pkShow') PK.show=t.checked;
  else if(t.dataset.p){ const [g,k,f]=t.dataset.p.split('.'); if(g==='b'){ PK.b[k]=t.value; t.closest('.field')?.classList.remove('bad'); } else (g==='d'?PK.days:PK.policies).find(x=>x.k===k)[f]=t.value; }
  else return;
  pkTouch();
}
const pkDay=k=>PK.days.find(d=>d.k===k);
// A link of our own opens by itself; an older Google Drive link shows its preview.
const pkSrc=u=>{ const m=/drive\.google\.com.*(?:\/d\/|[?&]id=)([\w-]{20,})/.exec(u); return m?`https://drive.google.com/thumbnail?id=${m[1]}&sz=w400`:u; };
const _ph=new Map();                                               // photo id → {url, img, w, h}, for the page and the PDF
function pkPhoto(id){ if(!_ph.has(id)){ const p=fdBlob(id).then(b=>FDPdf.image(URL.createObjectURL(b))); _ph.set(id,p); p.catch(()=>_ph.delete(id)); } return _ph.get(id); }
function pkPhotos(el){ el.querySelectorAll('[data-photo]').forEach(i=>pkPhoto(Number(i.dataset.photo)).then(p=>{ i.src=p.url; },()=>{ i.alt='This photo could not be loaded'; i.closest('.ph').classList.add('gone'); })); }

/* Days and photos: dragging and the buttons do the same thing */
function pkDayTo(k,to){ const i=PK.days.findIndex(d=>d.k===k); if(i<0||to<0||to>=PK.days.length||i===to) return; const [d]=PK.days.splice(i,1); PK.days.splice(to,0,d); pkTouch(); pkDraw(); toast(`Moved to day ${to+1}`); }
const pkSplit=id=>{ const [k,p]=id.split(':'); return [pkDay(k),Number(p)]; };
function pkPhTo(id,k){ const [a,p]=pkSplit(id), z=pkDay(k); if(!a||!z||a===z) return; a.photos=a.photos.filter(x=>x!==p); if(!z.photos.includes(p)) z.photos.push(p); pkTouch(); pkDraw(); toast(`Photo moved to day ${PK.days.indexOf(z)+1}`); }
const isPhoto=f=>/^image\//.test(f.type);
async function pkPhAdd(k,files){
  const pk=PK, d=pkDay(k); files=files.filter(isPhoto); if(!d||!files.length) return toast('Choose photos, for example JPG or PNG','err');
  const room=12-d.photos.length-(d.up||0); if(files.length>room) toast(room>0?`Only ${room} more fit on this day`:'A day can have 12 photos at most','warn'); files=files.slice(0,Math.max(0,room)); if(!files.length) return;
  d.up=(d.up||0)+files.length; pkDraw();
  for(const f of files){ let id=0; try{ id=(await fdUpload(await fdSmallPhoto(f),{kind:'photo'})).id; }catch(e){ toast(`${f.name} was not added: ${e.message}`,'err'); } d.up--; if(PK!==pk) return; if(id&&PK.days.includes(d)){ d.photos.push(id); pkTouch(); } pkDrawSoon(); }
}
// Not while someone is typing: the new photos then show when they leave the field.
function pkDrawSoon(){ clearTimeout(pkDrawSoon.t); const a=document.activeElement; if(FDBoard.dragging()||a?.closest?.('#page-package')&&/^(INPUT|TEXTAREA)$/.test(a.tagName)){ pkDrawSoon.t=setTimeout(pkDrawSoon,700); return; } if(PK&&page==='package') pkDraw(); }
async function pkCover(files){
  const pk=PK, free=PK_COVER.filter(k=>!PK.b[k]); files=files.filter(isPhoto).slice(0,free.length); if(!files.length) return toast('Choose photos. Three fit at most.','err'); PK.covUp=true; pkDraw();
  for(const f of files){ try{ const x=await fdUpload(await fdSmallPhoto(f),{kind:'cover',name:PK.b.name||'Photo'}); if(PK!==pk) return; const k=PK_COVER.find(k=>!PK.b[k]); if(k){ PK.b[k]=x.link; pkTouch(); } }catch(e){ toast(`${f.name} was not added: ${e.message}`,'err'); } }
  if(PK===pk){ PK.covUp=false; pkDrawSoon(); }
}
function pkArrange(){
  formModal({title:'Arrange my places',note:'Enter the places you want to visit. They are only put in a sensible order and into days. No place is added.',values:{n:String(PK.days.length||Number(PK.b.nights)+1||3)},fields:[{k:'p',label:'Places, one on each line',type:'textarea',req:true,span:true,ph:'Fort Kochi\nMunnar tea gardens'},{k:'n',label:'Days',type:'number',req:true}],saveLabel:'Arrange',
    onSave:async v=>{ const r=await fdPost('packages/arrange',{places:v.p.split('\n'),days:v.n}), was=JSON.stringify(PK.days);
      return ()=>{ while(PK.days.length<r.days.length) PK.days.push(pkBlank()); r.days.forEach((l,i)=>{ if(!l.length) return; const d=PK.days[i]; d.title=d.title||l.slice(0,3).join(', '); d.text=[d.text,...l.map(x=>'• '+x)].filter(Boolean).join('\n'); }); pkTouch(); pkDraw(); toast('Your places are in the day plan. Please check them.','',()=>{ if(!PK) return; PK.days=JSON.parse(was); pkTouch(); pkDraw(); }); }; }});
}
const pkBlank=()=>({k:uid(),title:'',text:'',stay:'',meals:[],photos:[],price:''});

/* ── Save ── */
async function pkCols(names){
  if(!pkCols.has){ const d=await ncGet(`${NC}/api/v2/meta/tables/${encodeURIComponent(pkTable())}`); pkCols.has=new Set((d.columns||[]).map(c=>c.title)); }
  for(const n of names) if(!pkCols.has.has(n)){ await ncPost(`${NC}/api/v2/meta/tables/${encodeURIComponent(pkTable())}/columns`,{column_name:n,title:n,uidt:/price$/.test(n)?'Decimal':n==='region'?'SingleLineText':'LongText'}); pkCols.has.add(n); }
}
const pkRow=b=>({...Object.fromEntries(PK_TEXT.map(k=>[k,b[k].trim()])),...Object.fromEntries(PK_NUM.map(k=>[k,Number(b[k])||0])),...Object.fromEntries(PK_COVER.map(k=>[k,b[k]])),nights:Math.round(Number(b.nights)||0),keywords:b.keywords.split(',').map(x=>x.trim()).filter(Boolean).join(', '),inclusions:JSON.stringify(FDPdf.list(b.inclusions.split('\n'))),exclusions:JSON.stringify(FDPdf.list(b.exclusions.split('\n')))});
/* An old PDF is read into a new package. It is only a draft on this page: nothing is saved, and the bot gets nothing,
   until someone has compared it with the original and said so. The original stays under Documents. */
async function pkRead(file){
  if(!/\.pdf$/i.test(file.name)&&file.type!=='application/pdf') return toast('Choose a PDF file','err'); if(file.size>10*1048576) return toast('The PDF is larger than 10 MB. Make it smaller first.','err');
  const m=modal({title:'Reading the PDF',foot:'',body:`<p>${esc(file.name)}</p><p class="muted">This can take a minute. Please keep this window open.</p>${lines(2)}`});
  try{ const f=await fdUpload(file,{kind:'other',name:file.name.replace(/\.pdf$/i,'')}); if(DOCS) loadDocs(); const r=await fdPost('packages/read',{doc_id:f.doc_id}); if(!m.isConnected) return toast('The PDF was not used. It is saved under Documents.'); shut(m,true); openPackage(0,r); }
  catch(e){ const open=m.isConnected; shut(m,true); if(open) toast(`The PDF could not be read: ${e.message}`,'err'); }
}
function pkFromPdf({draft:d,file}){
  for(const k of ['name','destination','nights','currency','sell_price','child_price','child_nobed_price','infant_price']) if(d[k]!=null&&d[k]!=='') PK.b[k]=String(d[k]); PK.b.inclusions=d.inclusions.join('\n'); PK.b.exclusions=d.exclusions.join('\n');
  PK.days=d.days.map(x=>({...pkBlank(),...x,k:uid()})); PK.check={id:file.id,name:file.name,unclear:d.unclear,ok:false}; PK.dirty=true; localStorage.setItem(pkKey(),JSON.stringify(pkForm()));
}
const pkCheckCard=()=>`<div class="card checkpdf"><div class="card-h"><h2>Compare with the original</h2><button class="btn sm" data-act="docOpen" data-id="${PK.check.id}">Open the original</button></div><p>This was read from <b>${esc(PK.check.name)}</b>. Check the prices, days and dates. Nothing is saved yet.</p>${PK.check.unclear.length?`<div class="notice" style="margin-top:10px"><div><b>Please check:</b><ul style="padding-left:18px">${PK.check.unclear.map(t=>`<li>${esc(t)}</li>`).join('')}</ul></div></div>`:''}<iframe class="orig" title="The original PDF"></iframe><label class="sw" style="margin-top:12px"><input type="checkbox" id="pkOk" ${PK.check.ok?'checked':''}>I checked this with the original</label></div>`;
// The original is shown beside the draft where the screen is wide enough; a phone opens it on its own.
async function pkOrig(el){ const pk=PK, c=pk.check, box=el.querySelector('.orig'); el.querySelector('#pkOk').onchange=e=>{ c.ok=e.target.checked; pkTouch(); }; if(innerWidth<1250) return; try{ pk.orig=pk.orig||URL.createObjectURL(new Blob([await fdBlob(c.id)],{type:'application/pdf'})); if(box.isConnected) box.src=pk.orig; }catch(e){} }

function pkCheck(){
  const b=PK.b, bad=(k,t)=>{ const f=document.querySelector(`#page-package [data-f="${k}"]`); f.closest('details')?.setAttribute('open',''); f.classList.add('bad'); f.querySelector('.er').textContent=t; f.querySelector('[data-p]').focus(); return false; };
  document.querySelectorAll('#page-package .field .er').forEach(x=>x.textContent='');
  if(!b.name.trim()) return bad('name','Please fill in the package name');
  for(const k of PK_NUM) if(Number(b[k])<0) return bad(k,'This cannot be less than 0');
  if(b.booking_url.trim()&&!/^https?:\/\/\S+\.\S+/i.test(b.booking_url.trim())) return bad('booking_url','Enter a full link that starts with https://');
  if(PK.check&&!PK.check.ok){ toast('First compare the package with the original PDF, then tick "I checked this"','warn'); document.getElementById('pkOk')?.focus(); return false; }
  if(PK.days.some(d=>d.up)||PK.covUp){ toast('Please wait until the photos are uploaded','warn'); return false; }
  return true;
}
/* → true when everything is saved. The day plan goes first: the server refuses it when a teammate saved
   meanwhile, and then nothing of theirs is overwritten. */
async function pkSave(quiet){
  if(!PK||PK.busy||!pkCheck()) return false;
  const pk=PK, sent=JSON.stringify(pkForm()), row=pkRow(PK.b), data={days:PK.days,policies:PK.policies,show_day_price:PK.show}; PK.busy='Saving…'; pkState();
  const plan=async()=>{ const r=await fdPost('packages/save',{id:pk.id,version:pk.version,data}); pk.version=r.version; };
  try{
    await pkCols([...PK_TEXT,...PK_NUM,...PK_COVER,'inclusions','exclusions','pdf_url']);
    if(pk.id){ await plan(); await ncPatch(pkUrl(),{Id:pk.id,...row}); }
    else{
      const old=pkKey(), d=[].concat(await ncPost(pkUrl(),{...row,pax_min:1,pax_max:99,client_id:String(clientId)}))[0]; if(!Number(d?.Id)) throw new Error('The server did not confirm the new package. Look at the list before you try again.');
      pk.id=Number(d.Id); localStorage.removeItem(old); await plan();                             // from here a second try changes this package; it never makes another
    }
    if(PK===pk&&JSON.stringify(pkForm())===sent){ PK.dirty=false; localStorage.removeItem(pkKey()); }
    pk.check=null;
    if(pk.pdf?.made==='desk'){ PK.busy='Updating the PDF…'; pkState(); try{ await pkMakePdf(pk); }catch(e){ toast(`The package is saved, but its PDF is still the old one: ${e.message}. Press "Make it again".`,'warn'); quiet=true; } }
    pk.busy=''; pkChanged(); if(PK===pk) pkDraw(); if(!quiet) toast('Package saved'); return true;
  }catch(e){
    pk.busy=''; pkState();
    if(e.code==='changed') pkClash(e); else toast(`Not saved: ${e.message}. Your changes are still here.`,'err');
    return false;
  }
}
function pkClash(e){
  const m=modal({title:'Someone else saved this package',body:`<p>${esc(e.data?.by?staffName(e.data.by):'A teammate')} saved it while you were working. Your changes are kept as a draft on this device.</p>`,foot:'<button class="btn" data-close>Stay here</button><button class="btn primary" data-yes>Open the saved one</button>'});
  m.querySelector('[data-yes]').onclick=()=>{ const id=PK.id; shut(m,true); PK.dirty=false; PKGS=null; openPackage(id); };
}
function pkChanged(){ loadPackages(); if(DOCS) loadDocs(); if(_frames.ta) liveRefresh(_frames.ta); }

/* ── PDF: always from what is saved ── */
// The name, contact and logo on top of every customer PDF.
async function fdAgency(){
  const c=clientRecord||{}, src=String(c.quote_logo_url||c.brand_logo_url||c.logo_url||'').trim(); let logo=null;
  if(src) try{ const b=/^data:/.test(src)?src:URL.createObjectURL(await (await fetch(src)).blob()), i=await FDPdf.image(b), cv=document.createElement('canvas'), k=Math.min(1,400/i.w); cv.width=i.w*k; cv.height=i.h*k; cv.getContext('2d').drawImage(i.img,0,0,cv.width,cv.height); logo={url:cv.toDataURL('image/png'),w:i.w,h:i.h}; }catch(e){}   // a logo that cannot be read is left out
  return {logo,agency:{name:c.quote_header_title||c.client_name||'',phone:c.support_phone||c.phone||'',email:c.support_email||''}};
}
async function pkDoc(pk){
  const plan={days:pk.days.map(d=>({...d,price:d.price===''||d.price==null?null:Number(d.price)})),policies:pk.policies,show_day_price:pk.show}, photos=new Map();
  await Promise.all(plan.days.flatMap(d=>d.photos).map(async id=>{ try{ photos.set(id,await pkPhoto(id)); }catch(e){ throw new Error('One of the photos could not be loaded. Remove it, or try again'); } }));
  return FDPdf.build({pkg:pkRow(pk.b),plan,photos,...await fdAgency()});
}
async function pkMakePdf(pk){
  const f=(await pkDoc(pk)).output('blob'), x=await fdUpload(new File([f],'package.pdf',{type:'application/pdf'}),{kind:'package',owner_id:pk.id,name:pk.b.name.trim(),doc_id:pk.pdf?.doc_id,made:'desk'});
  await pkLink(pk,x);
}
async function pkLink(pk,x){ pk.pdf=x; if(pk.link!==x.link){ await ncPatch(pkUrl(),{Id:pk.id,pdf_url:x.link}); pk.link=x.link; } }
const pkSaved=async()=>!PK.dirty&&PK.id?true:pkSave(true);
async function pkPreview(download){
  if(!PK||PK.busy) return; const pk=PK, w=download?null:window.open('','_blank'); if(w) try{ w.document.write('<p style="font:16px sans-serif;padding:30px">Making the PDF…</p>'); }catch(e){}
  if(!await pkSaved()){ w?.close(); return; }
  pk.busy='Making the PDF…'; pkState();
  try{ const b=(await pkDoc(pk)).output('blob'); if(download) fdSave(b,pk.b.name); else{ const u=URL.createObjectURL(b); if(w) w.location=u; else fdSave(b,pk.b.name); setTimeout(()=>URL.revokeObjectURL(u),6e4); } }
  catch(e){ w?.close(); toast(`The PDF could not be made: ${e.message}`,'err'); }
  pk.busy=''; if(PK===pk) pkState();
}
const pkReplaceOk=()=>PK.link&&(!PK.pdf||PK.link!==PK.pdf.link)?sure('Use this PDF from now on?','The bot now sends a PDF from another link. It will send this new PDF instead.','Use this PDF'):true;
async function pkPublish(file){
  if(!PK||PK.busy) return; const pk=PK; if(!await pkReplaceOk()) return;
  if(pk.pdf?.made==='upload'&&!file&&!await sure('Replace your own PDF?','The PDF made here becomes the current one. Your own file stays under Documents as an older version.','Replace')) return;
  const made=pk.pdf?.made==='desk'&&pk.dirty; if(!await pkSaved()) return; if(made&&!file) return;          // saving already made it again
  pk.busy=file?'Uploading…':'Making the PDF…'; pkState();
  try{ if(file) await pkLink(pk,await fdUpload(file,{kind:'package',owner_id:pk.id,name:pk.b.name.trim(),doc_id:pk.pdf?.doc_id})); else await pkMakePdf(pk); toast('The customer PDF is ready. The bot will send it.'); }
  catch(e){ toast(`The PDF was not changed: ${e.message}`,'err'); }
  pk.busy=''; pkChanged(); if(PK===pk) pkDraw();
}
// Before a package's PDF is removed in Documents: the bot must not keep a link that no longer opens.
async function pkUnlink(f){ if(!pkTable()) return; const p=pkgOf(f.owner_id)||(await loadPackages(),pkgOf(f.owner_id)); if(pkErr&&pkErr!=='none') throw new Error(pkErr); if(p&&p.pdf_url===f.link){ await ncPatch(pkUrl(),{Id:p.Id,pdf_url:''}); PKGS=null; } }

const pkCaption=p=>`${p.name}${Number(p.nights)?`, ${plural(Number(p.nights),'night')}`:''}${pkPrice(p)?`\n${money(pkPrice(p),p.currency)} per person`:''}`;
const pkSendDoc=(p,f)=>sendDoc({name:p.name,caption:pkCaption(p),blob:async()=>fdBlob((await api(`${FD_API}packages/one?id=${Number(p.Id)}`)).pdf?.id||f.id)});   // the newest, also when a teammate changed it
async function pkCopy(id){
  const p=pkgOf(id), {Id,CreatedAt,UpdatedAt,CreatedAt1,UpdatedAt1,nc_order,...rest}=p;
  try{ const one=await api(`${FD_API}packages/one?id=${Number(id)}`), d=[].concat(await ncPost(pkUrl(),{...rest,name:`${p.name} (copy)`,pdf_url:'',client_id:String(clientId)}))[0]; if(!Number(d?.Id)) throw new Error('the server did not confirm it'); if(one.version) await fdPost('packages/save',{id:Number(d.Id),version:0,data:one.data}); PKGS=null; toast('Copy made'); openPackage(d.Id); }
  catch(e){ toast(`The copy was not finished: ${e.message}`,'err'); loadPackages(); }
}
async function pkDelete(id){
  const p=pkgOf(id); if(!await sure('Delete this package?',`<b>${esc(p.name)}</b>, its day plan and its PDF will be deleted. The bot will stop offering it. Links you already sent will stop working.`,'Delete')) return;
  try{ await api(pkUrl(),{method:'DELETE',body:JSON.stringify({Id:p.Id})}); await fdPost('packages/remove',{id:Number(p.Id)}).catch(()=>{}); toast(`${p.name} was deleted`); }catch(e){ toast(`Not deleted: ${e.message}`,'err'); } pkChanged();
}
async function pkPolicy(){
  if(!POL) await loadPolicies(); if(!POL) return toast(polErr||'Policies could not be loaded','err');
  const m=modal({title:'Add a policy',foot:'<button class="btn" data-blank>Write one here</button><button class="btn" data-close>Close</button>',body:POL.length?`<div class="pick one">${POL.map(p=>`<button data-i="${p.id}"><span><b>${esc(p.title)}</b><br><span class="muted small">${FDPdf.POLICY[p.type]}</span></span></button>`).join('')}</div>`:'<p class="muted">You have no saved policies yet. Write one here for this package, or save texts for all packages on the Policies page.</p>'});
  const add=p=>{ const x={k:uid(),type:p.type,title:p.title,text:p.text}; PK.policies.push(x); shut(m,true); pkTouch(); pkDraw(`[data-p="p.${x.k}.${p.text?'text':'title'}"]`); };
  m.addEventListener('click',e=>{ const b=e.target.closest('[data-i]'); if(b) add(POL.find(p=>p.id===Number(b.dataset.i))); else if(e.target.closest('[data-blank]')) add({type:'terms',title:'Terms and conditions',text:''}); });
}
// The same button again after a move, or the other one at the first or last place.
const pkFocus=(k,...acts)=>acts.map(a=>document.querySelector(`.pkday[data-id="${k}"] [data-act=${a}]:not(:disabled)`)).find(Boolean)?.focus();
const PK_ACTIONS={
  pkNew:()=>openPackage(0), pkRead:()=>pickFiles('application/pdf,.pdf',false,([f])=>pkRead(f)), pkOpen:d=>openPackage(d.id), pkReload:()=>{ pkErr=''; PKGS=null; renderPackages(); }, pkSave:()=>pkSave(), pkPreview:()=>pkPreview(), pkDownload:()=>pkPreview(true), pkPublish:()=>pkPublish(),
  pkUpload:()=>pickFiles('application/pdf,.pdf',false,([f])=>pkPublish(f)), pkSend:d=>pkSendDoc(pkgOf(d.id),PKX[d.id].pdf), pkSendThis:async()=>{ if(!await pkSaved()) return; pkSendDoc({...pkRow(PK.b),Id:PK.id},PK.pdf); },
  pkMore:d=>{ const p=pkgOf(d.id), m=modal({title:esc(p.name),foot:'',body:`<div class="pick one">${PKX[d.id]?.pdf?`<button data-act="pkCopyLink" data-id="${d.id}">${ic('doc')}Copy the PDF link</button>`:''}<button data-act="pkCopy" data-id="${d.id}">${ic('box')}Make a copy</button><button data-act="pkDelete" data-id="${d.id}">${ic('x')}Delete</button></div>`}); m.addEventListener('click',e=>{ if(e.target.closest('[data-act]')) setTimeout(()=>shut(m,true)); }); },
  pkCopyLink:d=>copyLink(PKX[d.id].pdf.link), pkCopy:d=>pkCopy(d.id), pkDelete:d=>pkDelete(d.id), pkArrange, pkPol:()=>pkPolicy(),
  pkOld:()=>{ const o=PK.old; PK.b={...PK.b,...o.b}; PK.days=o.days.map(({up,...d})=>d); PK.policies=o.policies; PK.show=!!o.show; PK.check=o.check||null; pkTouch(); pkDraw(); }, pkOldNo:()=>{ localStorage.removeItem(pkKey()); PK.old=null; pkDraw(); },
  pkDayAdd:()=>{ const d=pkBlank(); PK.days.push(d); pkTouch(); pkDraw(); const t=document.querySelector(`[data-p="d.${d.k}.title"]`); t.focus(); t.scrollIntoView({block:'center'}); },
  pkUp:d=>{ pkDayTo(d.id,PK.days.findIndex(x=>x.k===d.id)-1); pkFocus(d.id,'pkUp','pkDown'); }, pkDown:d=>{ pkDayTo(d.id,PK.days.findIndex(x=>x.k===d.id)+1); pkFocus(d.id,'pkDown','pkUp'); },
  pkDayDel:d=>{ const i=PK.days.findIndex(x=>x.k===d.id), pk=PK, [x]=PK.days.splice(i,1); pkTouch(); pkDraw(); toast(`Day ${i+1} was removed`,'',()=>{ if(PK!==pk) return; PK.days.splice(i,0,x); pkTouch(); pkDraw(); }); },
  pkPhAdd:d=>pickFiles('image/*',true,f=>pkPhAdd(d.id,f)), pkPhDel:d=>{ const [x,p]=pkSplit(d.id), i=x.photos.indexOf(p), pk=PK; x.photos.splice(i,1); pkTouch(); pkDraw(); toast('Photo removed','',()=>{ if(PK!==pk||!PK.days.includes(x)) return; x.photos.splice(i,0,p); pkTouch(); pkDraw(); }); },
  pkPhMove:d=>{ const [x]=pkSplit(d.id), m=modal({title:'Move this photo to',foot:'',body:`<div class="pick">${PK.days.map((y,i)=>`<button data-z="${y.k}" ${y===x?'disabled class="on"':''}>Day ${i+1}${y.title?`: ${esc(y.title)}`:''}</button>`).join('')}</div>`}); m.addEventListener('click',e=>{ const b=e.target.closest('[data-z]'); if(b){ shut(m,true); pkPhTo(d.id,b.dataset.z); } }); },
  pkPolDel:d=>{ const i=PK.policies.findIndex(x=>x.k===d.id), pk=PK, [x]=PK.policies.splice(i,1); pkTouch(); pkDraw(); toast('Policy removed from this package','',()=>{ if(PK!==pk) return; PK.policies.splice(i,0,x); pkTouch(); pkDraw(); }); },
  pkCov:()=>pickFiles('image/*',true,pkCover), pkCovDel:d=>{ PK.b[d.id]=''; const l=PK_COVER.map(k=>PK.b[k]).filter(Boolean); PK_COVER.forEach((k,i)=>PK.b[k]=l[i]||''); pkTouch(); pkDraw(); },
};
