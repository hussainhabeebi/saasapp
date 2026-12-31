/* Fazil Desk: Quotations. One quotation opens as a page of its own.
   Costs, suppliers and margins come from the server only for a login that may see them (FDME.sees_money); a sales login
   never receives them. Accepting a part makes the trip on the server (cloudflare-worker/fazil-quotes.js).
   Uses the helpers of fazil-desk.js, fazil-library.js, fazil-packages.js and fazil-contracts.js. */

/* ═════════ One record open as a page (quotations here, Umrah packages in fazil-umrah.js) ═════════
   What is typed is in E.x and is kept as a draft on this device until it is saved. */
function fdEditor({name,what,form,draw}){
  const E={x:null,tok:'',
    key:()=>`fdesk_draft_${name}${E.x.id||'new'}_${clientId}_${myEmail}`,
    leave(){ if(!E.x) return true; if(E.x.busy){ toast(`Please wait, the ${what} is being saved`,'warn'); return false; } if(E.x.dirty&&!confirm('Leave without saving? Your changes stay as a draft on this device.')) return false; E.x=null; E.tok=''; return true; },
    touch(){ E.x.dirty=true; E.x.old=null; try{ localStorage.setItem(E.key(),JSON.stringify(form(E.x))); }catch(e){} E.state(); },
    state(){ const s=$(name+'State'), x=E.x; if(!s||!x) return; s.className='pill '+(x.busy?'blue':x.dirty?'amber':'green'); s.textContent=x.busy||(x.dirty?'Not saved yet':x.id?'Saved':'New'); const b=$(name+'Save'); if(b) b.disabled=!!x.busy; },
    draft(){ const old=parseJSON(localStorage.getItem(E.key()),null); if(old?.b) E.x.old=old; },
    useOld(){ const o=E.x.old; Object.assign(E.x,o); E.touch(); draw(); }, dropOld(){ localStorage.removeItem(E.key()); E.x.old=null; draw(); },
    // A mistake is shown beside its field.
    bad(p,t){ const f=document.querySelector(`#page-${name} [data-f="${p}"]`); if(!f) return toast(t,'err'); f.closest('details')?.setAttribute('open',''); f.classList.add('bad'); f.querySelector('.er').textContent=t; f.querySelector('[data-e]').focus(); f.scrollIntoView({block:'center'}); },
    clash(e,open){ const m=modal({title:`Someone else saved this ${what}`,body:`<p>${esc(e.data?.by?staffName(e.data.by):'A teammate')} saved it while you were working. Your changes are kept as a draft on this device.</p>`,foot:'<button class="btn" data-close>Stay here</button><button class="btn primary" data-yes>Open the saved one</button>'}); m.querySelector('[data-yes]').onclick=()=>{ shut(m,true); const id=E.x.id; E.x.dirty=false; open(id); }; },
    notice:()=>E.x.old?`<div class="notice">You have changes here that were never saved.<button class="btn sm" data-act="${name}Old">Use them</button><button class="btn sm" data-act="${name}OldNo">Delete them</button></div>`:''};
  // One listener for the page: data-e says where a value goes, for example b.name or l.<key>.title.
  document.getElementById('page-'+name).addEventListener('input',e=>{ const p=e.target.dataset.e, x=E.x; if(!x||!p) return; const [g,k,f]=p.split('.'), v=e.target.type==='checkbox'?e.target.checked:e.target.value; if(g==='b') x.b[k]=v; else x[{l:'lines',d:'days',t:'dates'}[g]].find(z=>z.k===k)[f]=v;
    const box=e.target.closest('.field'); if(box){ box.classList.remove('bad'); const er=box.querySelector('.er'); if(er) er.textContent=''; } E.touch(); E.typed?.(p,g,k,f); });
  return E;
}
const fdF=(p,l,v,x={})=>`<div class="field ${x.span?'span':''}" data-f="${p}"><label for="e_${p}">${l}${x.req?' <span class="req" aria-hidden="true">*</span>':''}</label>${x.o?`<select id="e_${p}" data-e="${p}" ${x.dis?'disabled':''}>${opts(x.o,v)}</select>`:x.area?`<textarea id="e_${p}" data-e="${p}" rows="${x.area}" placeholder="${esc(x.ph||'')}">${esc(v)}</textarea>`:`<input id="e_${p}" data-e="${p}" value="${esc(v)}" placeholder="${esc(x.ph||'')}" autocomplete="off" type="${x.t||'text'}" ${x.t==='number'?'min="0" step="any" inputmode="decimal"':''} ${x.l?`list="${x.l}"`:''}>`}${x.hint?`<div class="hint">${x.hint}</div>`:''}<div class="er"></div></div>`;
const curList=c=>(PK_CUR.includes(c)?PK_CUR:[c,...PK_CUR]).map(x=>[x,x]), icBtn=(a,k,i,t,off)=>`<button class="icon-btn" data-act="${a}" data-id="${k}" aria-label="${t}" title="${t}" ${off?'disabled':''}>${ic(i)}</button>`;
const dayRow=(d,i)=>`<div class="pkpol"><div class="pkday-h"><b class="dn" style="flex:none">Day ${i+1}</b><input class="inp" data-e="d.${d.k}.title" value="${esc(d.title)}" placeholder="Title" aria-label="Title of day ${i+1}">${icBtn('edDayDel',d.k,'x',`Remove day ${i+1}`)}</div><textarea class="inp area" data-e="d.${d.k}.text" rows="2" aria-label="What happens on day ${i+1}">${esc(d.text)}</textarea></div>`;
const daysCard=days=>`<details class="card" ${days.length?'open':''}><summary>Day by day</summary><div style="margin-top:8px">${days.map(dayRow).join('')||'<p class="muted">Not needed for a short offer. It is printed after the prices.</p>'}</div><button class="btn sm" data-act="edDayAdd" style="margin-top:12px">${ic('plus')}Add a day</button></details>`;
const kDays=l=>(l||[]).map(d=>({k:uid()+uid(),title:d.title||'',text:d.text||''})), eD=()=>page==='quote'?QT:UM, eDraw=f=>page==='quote'?qtDraw(f):umDraw(f);
// Takes one out of a list, with Undo.
function edCut(E,list,k,msg,redraw){ const x=E.x, l=x[list], i=l.findIndex(z=>z.k===k), [z]=l.splice(i,1); E.touch(); redraw(); toast(msg,'',()=>{ if(E.x!==x) return; l.splice(i,0,z); E.touch(); redraw(); }); }

/* ═════════ The list ═════════ */
const Q_TYPE={tour:'Tour only',hotel:'Hotel only',both:'Tour + Hotel'}, Q_STATE={draft:['gray','Draft'],sent:['violet','Sent'],part:['blue','Part accepted'],accepted:['green','Accepted'],rejected:['red','Rejected'],expired:['amber','Expired']};
const Q_LINE={hotel:'Hotel',houseboat:'Houseboat',transfer:'Transport',excursion:'Sightseeing',package:'Package',flight:'Flight',visa:'Visa',insurance:'Insurance',car:'Car',other:'Other'}, Q_PART={hotel:['hotel','houseboat','other'],tour:['transfer','excursion','package','flight','visa','insurance','car','other']};
let QUOTES=null, qtErr='', qtQ='', qtS='';
const qtPill=q=>q.state==='sent'&&q.type==='both'&&(q.hotel_answer||q.tour_answer)?pill('violet',`Sent, ${q.hotel_answer?'hotel':'tour'} rejected`):pill(...Q_STATE[q.state]);
async function loadQuotes(){ try{ QUOTES=(await api(FD_API+'quotes')).list; qtErr=''; }catch(e){ qtErr=e.message; } if(page==='quotes') renderQuotes(); return QUOTES; }
const qtWait=()=>{ if(!QUOTES&&!qtErr&&!qtWait.on){ qtWait.on=true; loadQuotes().finally(()=>{ qtWait.on=false; }); } };
const qtLate=q=>q.waits&&q.valid_until&&q.valid_until<=addDays(todayStr(),2);
const qtRow=q=>`<div class="li wrap quote"><button class="t" style="text-align:left" data-act="qtOpen" data-id="${q.id}"><b>${esc(q.name)}</b><span>${esc([q.ref+(q.quote_version>1?`, version ${q.quote_version}`:''),q.title||q.destination,Q_TYPE[q.type],q.start_date?fmtDate(q.start_date):''].filter(Boolean).join(' · '))}</span></button>${qtLate(q)?pill('red',`Valid until ${fmtDate(q.valid_until)}`):''}${qtPill(q)}<b class="big">${money(q.totals.all.sell,q.currency)}</b><div class="acts-row">${q.trip_id&&pageOn('trips')?`<button class="btn sm" data-act="trip" data-id="${q.trip_id}">Trip</button>`:''}<button class="btn sm" data-act="qtOpen" data-id="${q.id}">Open</button></div></div>`;
function renderQuotes(){
  qtWait(); const q=lc(qtQ), L=(QUOTES||[]).filter(x=>(!qtS||(qtS==='wait'?x.waits:qtS==='late'?qtLate(x):x.state===qtS))&&(!q||lc([x.ref,x.name,x.phone,x.title,x.destination].join(' ')).includes(q)));
  const el=draw('quotes',`${head('Quotations',QUOTES&&!qtErr?plural(QUOTES.length,'quotation'):'',`${pageOn('quotesold')?'<button class="btn" data-page="quotesold">Older quotations</button>':''}<button class="btn primary" data-act="qtNew">${ic('plus')}New quotation</button>`)}
    <div class="filters keep"><input class="inp" type="search" id="qtQ" placeholder="Number, customer or place" aria-label="Find a quotation" value="${esc(qtQ)}"><select class="inp" id="qtS" aria-label="Show">${opts([['','All quotations'],['wait','Awaiting reply'],['late','Ending in 2 days'],...Object.entries(Q_STATE).map(([k,v])=>[k,v[1]])],qtS)}</select></div>
    <div class="card">${qtErr?`<div class="empty"><b>Quotations could not be loaded</b>${esc(qtErr)}<div><button class="btn" data-act="qtReload">Try again</button></div></div>`:!QUOTES?lines(5):L.map(qtRow).join('')||(QUOTES.length?emptyBox('Nothing found','Change the search or what is shown.'):emptyBox('No quotations yet','Quote a tour, a hotel, or both. The customer can accept each part on its own.','<button class="btn primary" data-act="qtNew">New quotation</button>'))}</div>`);
  if(!el) return; $('qtS').onchange=e=>{ qtS=e.target.value; renderQuotes(); }; searchBox('qtQ','quotes',v=>qtQ=v,renderQuotes);
}
// In the customer's side panel.
function quoteCard(l){ if(!pageOn('quotes')) return ''; qtWait(); const L=(QUOTES||[]).filter(q=>q.lead_id===Number(l.Id)); return `<div class="card"><div class="card-h"><h2>Quotations</h2><button class="btn sm" data-act="newQuote" data-id="${l.Id}">New quotation</button></div>${L.slice(0,5).map(q=>`<button class="li" data-act="qtOpen" data-id="${q.id}"><div class="t"><b>${q.ref}</b><span>${esc([Q_TYPE[q.type],money(q.totals.all.sell,q.currency)].join(' · '))}</span></div>${qtPill(q)}</button>`).join('')||'<p class="muted">No quotation yet.</p>'}</div>`; }

/* ═════════ One quotation ═════════ */
const QT_B=['type','lead_id','name','phone','title','destination','start_date','end_date','adults','children','infants','currency','valid_until','intro','terms','notes'], QT_L=['part','type','title','details','start_date','end_date','qty','sell','cost','cost_currency','rate','supplier'];
const qtForm=x=>({b:x.b,lines:x.lines,days:x.days}), QT=fdEditor({name:'quote',what:'quotation',form:qtForm,draw:()=>qtDraw()});
const qtParts=()=>QT.x.b.type==='both'?['hotel','tour']:[QT.x.b.type], qtFresh=()=>uid()+uid();
const qtLine=(l={})=>({k:l.key||qtFresh(),...Object.fromEntries(QT_L.map(k=>[k,l[k]==null?'':String(l[k])])),qty:String(l.qty??1),source:l.source||'manual',copy:l.copy||null,locked:!!l.locked,has_cost:!!l.has_cost,fresh:!!l.fresh,pick:l.pick||null});
const qtFill=r=>({b:{...Object.fromEntries(QT_B.map(k=>[k,String(r[k]??r.data[k]??'')])),show_prices:!!r.data.show_prices,included:(r.data.included||[]).join('\n'),excluded:(r.data.excluded||[]).join('\n')},lines:r.lines.map(qtLine),days:kDays(r.data.days)});
const qtMeta=r=>({id:r.id,version:r.version,ref:r.ref,no:r.quote_version,state:r.state,waits:r.waits,to_send:r.to_send,hotel_answer:r.hotel_answer,tour_answer:r.tour_answer,reason:r.reason,trip_id:r.trip_id,sent_at:r.sent_at,valid:r.valid_until,versions:r.versions||[]});
async function openQuote(id,{lead,copy,fill}={}){
  if(QT.x&&!QT.leave()) return; QT.x=null; const tok=QT.tok=uid(); go('quote'); draw('quote',`${head('Quotation','Loading…')}<div class="card">${lines(5)}</div>`);
  try{
    const from=id||copy, one=from?await api(`${FD_API}quotes/one?id=${Number(from)}`):null; if(tok!==QT.tok||page!=='quote') return;
    const l=lead&&findLead(lead), t=l?tripOf(l):{}, iso=v=>/^\d{4}-\d{2}-\d{2}/.test(v||'')?v.slice(0,10):'';
    const fresh={type:'both',lead_id:l?l.Id:'',name:l?leadName(l):'',phone:l&&!isIg(l)?l.Phone:'',destination:t.to||'',start_date:iso(t.date),end_date:iso(t.back),currency:cur(),valid_until:addDays(todayStr(),7),lines:[],data:{adults:Number(t.pax)||2}};
    QT.x={id:0,version:0,req:qtFresh()+uid(),versions:[],state:'draft',to_send:true,dirty:false,...qtFill(one||fresh),...(id?qtMeta(one):{})};
    if(copy){ QT.x.dirty=true; Object.assign(QT.x.b,{valid_until:addDays(todayStr(),7)}); QT.x.lines.forEach(z=>{ z.k=qtFresh(); z.locked=false; z.copy=null; if(z.source==='contract') z.source='manual'; }); }
    if(fill){ fill(QT.x); QT.x.dirty=true; } if(!copy&&!fill) QT.draft(); qtDraw();
  }catch(e){ if(page==='quote') draw('quote',`${head('Quotation')}<div class="card"><div class="empty"><b>This quotation could not be opened</b>${esc(e.message)}<div><button class="btn" data-page="quotes">Back to quotations</button></div></div></div>`); }
}
function renderQuote(){ if(!QT.x&&!QT.tok) go('quotes'); }

const qtNum=v=>v===''||v==null?null:Number(v), r2=n=>Math.round((n+Number.EPSILON)*100)/100;
// The same rule as on the server (fdLineMoney): a cost that is not known is not zero.
function qtMoney(l){ const c=QT.x.b.currency, q=Number(l.qty)||0, sell=r2(q*(Number(l.sell)||0)), own=!l.cost_currency||l.cost_currency===c, r=own?1:Number(l.rate); return {sell,cost:qtNum(l.cost)==null||!(r>0)?null:r2(q*Number(l.cost)*r)}; }
const qtSum=L=>L.reduce((a,l)=>{ const m=qtMoney(l); a.sell=r2(a.sell+m.sell); if(m.cost==null) a.no++; else{ a.cost=r2(a.cost+m.cost); a.margin=r2(a.margin+m.sell-m.cost); a.on=r2(a.on+m.sell); } return a; },{sell:0,cost:0,margin:0,no:0,on:0});
function qtTotals(){
  const c=QT.x.b.currency, P=qtParts(), S=FDME.sees_money, t=(n,L)=>{ const s=qtSum(L); return `<tr><th scope="row">${n}</th><td>${money(s.sell,c)}</td>${S?`<td>${money(s.cost,c)}</td><td class="${s.margin<0?'neg':''}">${money(s.margin,c)}${s.on>0?` <span class="muted">${Math.round(s.margin/s.on*100)}%</span>`:''}</td>`:''}</tr>`; };
  const mine=QT.x.lines.filter(l=>P.includes(l.part)), no=qtSum(mine).no;
  return `<table class="sum"><thead><tr><td></td><th scope="col">Selling price</th>${S?'<th scope="col">Cost</th><th scope="col">Margin</th>':''}</tr></thead><tbody>${P.length>1?P.map(p=>t(p==='hotel'?'Hotel':'Tour',mine.filter(l=>l.part===p))).join(''):''}${t('Total',mine)}</tbody></table>${S&&no?`<p class="muted small" style="margin-top:8px">${plural(no,'line has','lines have')} no cost yet and ${no===1?'is':'are'} not in the margin.</p>`:''}`;
}
QT.typed=(p,g,k,f)=>{
  const x=QT.x; if(g==='l'){ const l=x.lines.find(z=>z.k===k), n=document.querySelector(`[data-m="${k}"]`); if(n) n.innerHTML=qtLineSum(l); if(f==='cost_currency') return qtFx([l]); if(f==='type') return; }
  if(p==='b.currency'){ if(FDME.sees_money) x.lines.forEach(l=>{ if(!l.cost_currency) l.cost_currency=l.cost===''?x.b.currency:l.cost_currency; }); qtDraw(p); return qtFx(x.lines); }
  const t=$('qtTot'); if(t) t.innerHTML=qtTotals();
};
// Today's rate is filled in; it can be changed, and it is kept on the line.
async function qtFx(L){
  const x=QT.x, c=x.b.currency; for(const l of L){ if(l.locked) continue; const f=l.cost_currency||c; if(f===c){ l.rate=''; continue; } l.rate=''; try{ const r=(await api(`${FD_API}quotes/rate?from=${f}&to=${c}`)).rate; if(QT.x!==x) return; if(r&&l.cost_currency===f&&x.b.currency===c) l.rate=String(r); else if(!r) toast(`There is no rate from ${f} to ${c}. Enter it on the line.`,'warn'); }catch(e){} }
  if(QT.x===x&&page==='quote'){ QT.touch(); qtDraw(); }
}
const qtLineSum=l=>{ const c=QT.x.b.currency, m=qtMoney(l); return `<b>${money(m.sell,c)}</b>${FDME.sees_money?m.cost==null?`<span>no cost yet</span>`:`<span>cost ${money(m.cost,c)}</span><span class="${m.sell<m.cost?'neg':''}">margin ${money(r2(m.sell-m.cost),c)}</span>`:''}`; };
const qtSource=l=>l.source==='contract'?pill('green',l.copy?.umrah?'Package cost':'Contract rate'):l.source==='check'?pill('red','Dates changed, check the cost'):FDME.sees_money?pill('amber',l.pick||l.copy?'Cost entered by hand':'Manual cost'):l.has_cost?'':pill('amber','Cost not known yet');
function qtLineHtml(l,i,n){
  const p=`l.${l.k}.`, S=FDME.sees_money, c=esc(QT.x.b.currency), other=l.cost_currency&&l.cost_currency!==QT.x.b.currency;
  if(l.locked) return `<section class="pkday locked" data-id="${l.k}"><div class="pkday-h"><b class="dn">${esc(l.title)}</b>${pill('green','In the trip')}</div><div class="linesum">${qtLineSum(l)}</div><p class="muted small">${esc([Q_LINE[l.type],l.start_date?span2(l.start_date,l.end_date):''].filter(Boolean).join(' · '))}. Change it in the trip.</p></section>`;
  return `<section class="pkday" data-col="${l.k}" data-id="${l.k}" aria-label="${l.part==='hotel'?'Hotel':'Tour'} line ${i+1}"><div class="pkday-h"><button class="grip" data-grip aria-label="Hold and drag line ${i+1} to another place" title="Drag to another place">${ic('drag')}</button><b class="dn">${Q_LINE[l.type]||'Line'}</b>${qtSource(l)}${icBtn('qtUp',l.k,'up',`Move line ${i+1} up`,!i)}${icBtn('qtDown',l.k,'down',`Move line ${i+1} down`,i===n-1)}${icBtn('qtDel',l.k,'x',`Remove line ${i+1}`)}</div>
    <div class="qtl">${fdF(p+'type','Kind',l.type,{o:Q_PART[l.part].map(k=>[k,Q_LINE[k]])})}<div class="w2">${fdF(p+'title','What it is',l.title,{req:1,ph:l.part==='hotel'?'Lake Hotel, Deluxe room':'Airport to hotel, private car'})}</div>${fdF(p+'start_date',l.part==='hotel'?'Check-in':'First day',l.start_date,{t:'date'})}${fdF(p+'end_date',l.part==='hotel'?'Check-out':'Last day',l.end_date,{t:'date'})}
      ${fdF(p+'qty','Quantity',l.qty,{t:'number'})}${fdF(p+'sell',`Selling price each (${c})`,l.sell,{t:'number'})}${S?`${fdF(p+'cost','Cost each',l.cost,{t:'number'})}${fdF(p+'cost_currency','Cost currency',l.cost_currency||QT.x.b.currency,{o:curList(l.cost_currency||QT.x.b.currency)})}${other?fdF(p+'rate',`1 ${esc(l.cost_currency)} in ${c}`,l.rate,{t:'number'}):''}${fdF(p+'supplier','Supplier',l.supplier,{l:'qtSups'})}`:''}</div>
    ${fdF(p+'details','Details for the customer',l.details,{area:2})}
    <div class="linesum"><span data-m="${l.k}">${qtLineSum(l)}</span>${S&&l.source==='check'?`<button class="btn sm" data-act="qtCostOk" data-id="${l.k}">The cost is right</button>`:''}${l.copy?.nights?`<button class="btn sm" data-act="qtNights" data-id="${l.k}">Nights</button>`:''}</div></section>`;
}
function qtAnswerCard(){
  const x=QT.x; if(!x.id||(x.state==='draft'&&!x.lines.length)) return ''; const P=qtParts(), over=x.state==='expired', b=(p,a,t,c='')=>`<button class="btn sm ${c}" data-act="qtAns" data-id="${p}" data-a="${a}">${t}</button>`;
  const row=p=>{ const a=x[p+'_answer'], n=p==='hotel'?'Hotel':'Tour'; return `<div class="li wrap ans" data-part="${p}"><div class="t"><b>${n}</b><span>${money(qtSum(x.lines.filter(l=>l.part===p)).sell,x.b.currency)}${a==='rejected'&&x.reason?` · ${esc(x.reason)}`:''}</span></div>${a==='accepted'?pill('green','Accepted'):a==='rejected'?pill('red','Rejected'):x.to_send?pill('gray','Not sent yet'):pill('violet','Waiting')}<div class="acts-row">${a==='accepted'?'':a==='rejected'?b(p,'','Wait again'):b(p,'accepted',`Accept ${n.toLowerCase()}`,'primary')+b(p,'rejected','Reject')}</div></div>`; };
  const open=P.filter(p=>!x[p+'_answer']);
  return `<div class="card"><div class="card-h"><h2>Customer's answer</h2>${open.length>1?b('all','accepted','Accept both','primary'):''}</div>${over?`<div class="notice">This quotation ended on ${esc(fmtDate(x.valid))}. Check the prices before you accept it.</div>`:''}${P.map(row).join('')}${x.trip_id&&pageOn('trips')?`<div class="acts-row" style="margin-top:12px"><button class="btn" data-act="trip" data-id="${x.trip_id}">${ic('ticket')}Open the trip</button></div>`:''}</div>`;
}
function qtDraw(focus){
  const x=QT.x, {b}=x, top=$('content').scrollTop, P=qtParts(), done=x.state==='accepted', el=$('page-quote'), f=(k,l,o)=>fdF('b.'+k,l,b[k],o), n=k=>f(k,{adults:'Adults',children:'Children',infants:'Infants'}[k],{t:'number'}); el._html=null; if(!SUPS.length&&!STAYS&&!syErr) loadStays();
  const part=p=>{ const L=x.lines.filter(l=>l.part===p), hot=p==='hotel', acc=x[p+'_answer']==='accepted'; return `<div class="card"><div class="card-h"><h2>${hot?'Hotel':'Tour'}</h2>${acc?pill('green','Accepted'):`<div class="acts-row">${hot?'<button class="btn sm" data-act="qtFind">Find a rate</button>':'<button class="btn sm" data-act="qtPkg">Use a package</button>'}<button class="btn sm" data-act="qtAdd" data-id="${p}">${ic('plus')}Add a line</button></div>`}</div><div class="ctlist" data-lines="${p}">${L.map((l,i)=>qtLineHtml(l,i,L.length)).join('')||`<p class="muted">${hot?'Find a contract rate for the dates, or add the hotel yourself.':'Add transport, sightseeing or anything else, or start from a package.'}</p>`}</div></div>`; };
  el.innerHTML=`<div class="phead pkbar"><button class="icon-btn" data-page="quotes" aria-label="Back to quotations" title="Back to quotations">${ic('fold')}</button><h1>${esc(x.id?x.ref:'New quotation')}</h1>${x.id?`${x.no>1?`<span class="muted">Version ${x.no}</span>`:''}${pill(...Q_STATE[x.state])}`:''}<span id="quoteState"></span><div class="grow"></div>${x.id?'<button class="btn" data-act="qtMore">More</button>':''}<button class="btn" data-act="qtPdf">PDF</button><button class="btn" data-act="qtSend">Send</button>${done?'':'<button class="btn primary" id="quoteSave" data-act="qtSave">Save</button>'}</div>
    ${QT.notice()}${done?'<div class="notice">The customer accepted everything. For a new offer, make a copy (More).</div>':!x.to_send?`<div class="notice">The customer has this version. When you save a change, it becomes version ${x.no+1}. The old one is kept.</div>`:x.state==='part'?'<div class="notice">You changed the part that is still open. Send the new version to the customer.</div>':''}
    <datalist id="qtSups">${SUPS.map(s=>`<option value="${esc(s)}">`).join('')}</datalist>${qtAnswerCard()}
    <fieldset ${done?'disabled':''}><div class="card"><div class="card-h"><h2>What do you quote?</h2></div><div class="chips types" data-f="b.type">${Object.entries(Q_TYPE).map(([k,t])=>`<label><input type="radio" name="qtType" value="${k}" ${b.type===k?'checked':''} ${x.lines.some(l=>l.locked&&k!=='both'&&l.part!==k)?'disabled':''}>${t}</label>`).join('')}</div></div>
    <div class="card"><div class="card-h"><h2>Customer</h2><button class="btn sm" data-act="qtWho">Choose from enquiries</button></div><div class="g3">${f('name','Name',{req:1})}${f('phone','WhatsApp number',{t:'tel'})}${f('destination','Going to')}${f('start_date','First day',{t:'date'})}${f('end_date','Last day',{t:'date'})}${f('valid_until','Price is valid until',{t:'date'})}${n('adults')}${n('children')}${n('infants')}${f('currency','Currency',{o:curList(b.currency),dis:x.lines.some(l=>l.locked)})}${f('title','Title on the PDF',{ph:'Kerala family holiday'})}</div></div>
    ${P.map(part).join('')}</fieldset>
    <div class="card"><div class="card-h"><h2>Total</h2></div><div id="qtTot">${qtTotals()}</div><label class="sw" style="margin-top:12px"><input type="checkbox" data-e="b.show_prices" ${b.show_prices?'checked':''} ${done?'disabled':''}>Show the price of each line in the PDF</label></div>
    <fieldset ${done?'disabled':''}>${P.includes('tour')?daysCard(x.days):''}
    <div class="row"><div class="card">${f('included','Included',{area:5,ph:'One line for each'})}</div><div class="card">${f('excluded','Not included',{area:5,ph:'One line for each'})}</div></div>
    <div class="card"><div class="card-h"><h2>Text for the customer</h2><button class="btn sm" data-act="qtPol">${ic('plus')}Add a policy</button></div>${f('intro','Message at the top',{area:2})}<div style="height:12px"></div>${f('terms','Terms and conditions',{area:5})}</div>
    <div class="card">${f('notes','Notes for your team',{area:2,hint:'Never printed in the PDF.'})}</div></fieldset>
    ${x.versions.length?`<div class="card"><div class="card-h"><h2>Older versions</h2></div>${x.versions.map(v=>`<div class="li wrap"><div class="t"><b>Version ${v.no}</b><span>${esc([v.sent_at?`sent ${fmtDT(v.sent_at)}`:'not sent',staffName(v.by)].join(' · '))}</span></div><button class="btn sm" data-act="qtOldPdf" data-id="${v.no}">PDF</button></div>`).join('')}</div>`:''}`;
  $('content').scrollTop=top; QT.state();
  el.querySelectorAll('[data-lines]').forEach(box=>{ if(box.querySelector('.pkday:not(.locked)')) FDBoard.attach(box,{card:'.pkday:not(.locked)',column:'.pkday:not(.locked)',handle:'[data-grip]',here:false,scroller:$('content'),onDrop:(a,z)=>qtMove(a,z)}); });
  el.querySelectorAll('[name=qtType]').forEach(r=>r.onchange=()=>qtType(r.value)); if(focus) document.getElementById('e_'+focus)?.focus({preventScroll:true});
}
async function qtType(t){
  const x=QT.x, gone=t==='both'?[]:x.lines.filter(l=>l.part!==t); if(gone.length&&!await sure(`Quote the ${t} only?`,`${plural(gone.length,'line')} of the ${t==='hotel'?'tour':'hotel'} will be removed: <b>${esc(gone.map(l=>l.title||'no name').join(', '))}</b>.`,'Remove')) return qtDraw();
  if(QT.x!==x) return; x.b.type=t; x.lines=x.lines.filter(l=>!gone.includes(l)); QT.touch(); qtDraw(); $('page-quote').querySelector(`[name=qtType][value=${t}]`)?.focus({preventScroll:true});
}
function qtMove(k,to){ const L=QT.x.lines, a=L.find(l=>l.k===k), z=L.find(l=>l.k===to); if(!a||!z||a===z||a.part!==z.part) return; const i=L.indexOf(a), j=L.indexOf(z); L.splice(i,1); L.splice(j,0,a); QT.touch(); qtDraw(); }
function qtStep(k,d){ const L=QT.x.lines, a=L.find(l=>l.k===k), S=L.filter(l=>l.part===a.part&&!l.locked), z=S[S.indexOf(a)+d]; if(z) qtMove(k,z.k); [d<0?'qtUp':'qtDown',d<0?'qtDown':'qtUp'].map(n=>document.querySelector(`.pkday[data-id="${k}"] [data-act=${n}]:not(:disabled)`)).find(Boolean)?.focus(); }
function qtAdd(l,focus='title'){ const z=qtLine({cost_currency:FDME.sees_money?QT.x.b.currency:'',...l}); QT.x.lines.push(z); QT.touch(); qtDraw(`l.${z.k}.${focus}`); document.querySelector(`.pkday[data-id="${z.k}"]`)?.scrollIntoView({block:'center'}); return z; }

/* ── Where the lines come from ── */
function qtFind(){
  const b=QT.x.b, v={where:'',trip:'night',from:b.start_date,to:b.end_date,rooms:'1',extra_bed:'',child_bed:'',child_nobed:''}, num=(k,l)=>`<div class="field"><label for="qf_${k}">${l}</label><input id="qf_${k}" data-q="${k}" type="number" min="0" inputmode="numeric" value="${esc(v[k])}"></div>`, date=(k,l)=>`<div class="field"><label for="qf_${k}">${l}</label><input id="qf_${k}" data-q="${k}" type="date" value="${esc(v[k])}"></div>`;
  const m=modal({title:'Find a rate',body:`<div class="g2"><div class="field span"><label for="qf_where">Hotel or place</label><input id="qf_where" data-q="where" placeholder="All" autocomplete="off" list="qf_l"><datalist id="qf_l">${[...new Set((STAYS||[]).flatMap(s=>[s.name,s.location]).filter(Boolean))].map(x=>`<option value="${esc(x)}">`).join('')}</datalist></div>${date('from','Check-in')}${date('to','Check-out')}<div class="field span"><label for="qf_trip">For</label><select id="qf_trip" data-q="trip">${opts([['night','Overnight stay'],['day','Houseboat day cruise (check-in day only)']],'night')}</select></div>${num('rooms','Rooms or boats')}${num('extra_bed','Extra beds')}${num('child_bed','Children with bed')}${num('child_nobed','Children without bed')}</div><div class="acts-row" style="margin-top:12px"><button class="btn primary" data-go>Find rates</button></div><div class="er" role="alert" style="color:var(--red);margin-top:8px"></div><div id="qfR"></div>`,foot:'<button class="btn" data-hand>Add the hotel by hand</button><button class="btn" data-close>Close</button>'});
  let L=[]; const er=m.querySelector('.er'), go=m.querySelector('[data-go]'), st={ok:['green','Rate found'],part:['amber','Part of it is manual'],full:['red','Not enough rooms'],blackout:['red','Not available']};
  const find=async()=>{ if(go.disabled) return; m.querySelectorAll('[data-q]').forEach(i=>v[i.dataset.q]=i.value); go.disabled=true; er.textContent=''; const s=(STAYS||[]).find(z=>lc(z.name)===lc(v.where));
    try{ const r=await fdPost('quotes/find',{...v,stay_id:s?.id,q:v.where}); L=r.list; m.querySelector('#qfR').innerHTML=L.map((r,i)=>`<div class="li wrap"><div class="t"><b>${esc(r.stay)}</b><span style="white-space:normal">${esc([r.room,MEALS[r.meal],r.location].filter(Boolean).join(' · '))}</span></div>${pill(...st[r.status])}${r.total&&r.status!=='blackout'?`<b>${Object.entries(r.total).map(([c,n])=>money(n,c)).join(' + ')}</b>`:''}<button class="btn sm" data-i="${i}">Use</button></div>`).join('')||'<div class="notice" style="margin-top:12px">No contract has a rate for these dates. Ask the supplier, and add the hotel by hand.</div>'; m.querySelector('#qfR').scrollIntoView({block:'nearest'}); }
    catch(e){ er.textContent=e.message; } go.disabled=false; };
  go.onclick=find; m.addEventListener('keydown',e=>{ if(e.key==='Enter'&&e.target.matches('[data-q]')){ e.preventDefault(); find(); } });
  m.querySelector('[data-hand]').onclick=()=>{ shut(m,true); qtAdd({part:'hotel',type:'hotel',start_date:b.start_date,end_date:b.end_date}); };
  m.addEventListener('click',async e=>{
    const i=e.target.closest('[data-i]'); if(!i) return; const r=L[i.dataset.i]; if(['full','blackout'].includes(r.status)&&!await sure('Use it anyway?',`<b>${esc(r.stay)}</b> ${r.status==='full'?`has only ${r.units} available`:'is not available on some of these dates'}. Ask the supplier first.`,'Use it')) return;
    const n=k=>Number(v[k])||0, boat=r.kind==='houseboat', T=Object.entries(r.total||{}), one=r.status!=='part'&&r.status!=='blackout'&&T.length===1, N=r.trip==='day'?0:r.nights.length;
    shut(m,true); qtAdd({part:'hotel',type:boat?'houseboat':'hotel',title:[r.stay,r.room].filter(Boolean).join(', '),start_date:v.from,end_date:r.trip==='day'?v.from:v.to,qty:1,cost:one?T[0][1]:'',cost_currency:one?T[0][0]:QT.x.b.currency,source:one?'contract':'manual',has_cost:one||(!FDME.sees_money&&r.status==='ok'),fresh:true,pick:{stay_id:r.stay_id,room:r.room,meal:r.meal,trip:r.trip,from:v.from,to:v.to,rooms:n('rooms')||1,extra_bed:n('extra_bed'),child_bed:n('child_bed'),child_nobed:n('child_nobed')},
      details:[N?plural(N,'night'):'Day cruise',plural(n('rooms')||1,boat?'boat':'room'),MEALS[r.meal],n('extra_bed')?plural(n('extra_bed'),'extra bed'):'',n('child_bed')?`${plural(n('child_bed'),'child','children')} with bed`:'',n('child_nobed')?`${plural(n('child_nobed'),'child','children')} without bed`:''].filter(Boolean).join(', ')},'sell');
    const l=QT.x.lines.at(-1); if(FDME.sees_money&&l.cost_currency!==QT.x.b.currency) qtFx([l]);
  });
}
async function qtPkg(){
  if(!PKGS) await loadPackages(); if(pkErr) return toast(pkErr==='none'?'Packages are not set up yet':pkErr,'err'); const x=QT.x;
  const m=modal({title:'Use a package',foot:'',body:PKGS.length?`<p class="muted">Its prices, days and texts are copied. You can then change them for this customer.</p><div class="pick one">${PKGS.map(p=>`<button data-i="${p.Id}"><span><b>${esc(p.name)}</b><br><span class="muted small">${esc([p.destination,pkPrice(p)?`${money(pkPrice(p),p.currency)} per person`:''].filter(Boolean).join(' · '))}</span></span></button>`).join('')}</div>`:'<p class="muted">There are no packages yet.</p>'});
  m.addEventListener('click',async e=>{
    const i=e.target.closest('[data-i]'); if(!i) return; const p=pkgOf(i.dataset.i); shut(m,true); let d={days:[],policies:[]}; try{ d=(await api(`${FD_API}packages/one?id=${p.Id}`)).data; }catch(z){ toast(`The day plan could not be copied: ${z.message}`,'warn'); } if(QT.x!==x) return;
    const b=x.b, C=String(p.currency||b.currency).toUpperCase(); let k=1; if(C!==b.currency){ if(!x.lines.length) b.currency=C; else{ k=(await api(`${FD_API}quotes/rate?from=${C}&to=${b.currency}`).catch(()=>({}))).rate||0; if(QT.x!==x) return; toast(k?`The prices were changed from ${C} to ${b.currency}. Please check them.`:`This package is in ${C}. Enter its prices in ${b.currency}.`,'warn'); } }
    const L=[['Adult',b.adults,pkPrice(p)],['Child with bed',b.children,p.child_price],['Infant',b.infants,p.infant_price]].filter(([,n],j)=>Number(n)>0||!j);
    L.forEach(([t,n,v])=>x.lines.push(qtLine({part:'tour',type:'package',title:`${p.name}, ${t.toLowerCase()}`,qty:Number(n)||1,sell:Number(v)?r2(Number(v)*k)||'':'',start_date:b.start_date,end_date:b.end_date,cost_currency:FDME.sees_money?b.currency:''})));
    b.title=b.title||p.name; b.destination=b.destination||p.destination||''; const join=(a,l)=>[a,...l.filter(t=>!a.split('\n').includes(t))].filter(Boolean).join('\n'); b.included=join(b.included,FDPdf.list(p.inclusions)); b.excluded=join(b.excluded,FDPdf.list(p.exclusions)); if(!x.days.length) x.days=kDays(d.days); if(!b.terms) b.terms=d.policies.map(q=>`${q.title}\n${q.text}`).join('\n\n');
    QT.touch(); qtDraw();
  });
}
async function qtPol(){ if(!POL) await loadPolicies(); if(!POL) return toast(polErr||'Policies could not be loaded','err'); const m=modal({title:'Add a policy',foot:'',body:POL.length?`<div class="pick one">${POL.map(p=>`<button data-i="${p.id}"><span><b>${esc(p.title)}</b><br><span class="muted small">${FDPdf.POLICY[p.type]}</span></span></button>`).join('')}</div>`:'<p class="muted">You have no saved policies yet. Add them on the Policies page, or write the text here in the quotation.</p>'}); m.addEventListener('click',e=>{ const i=e.target.closest('[data-i]'); if(!i) return; const p=POL.find(z=>z.id===Number(i.dataset.i)), b=QT.x.b; b.terms=[b.terms.trim(),`${p.title}\n${p.text}`].filter(Boolean).join('\n\n'); shut(m,true); QT.touch(); qtDraw('b.terms'); }); }
function qtWho(){
  const m=modal({title:'Choose the customer',foot:'',body:'<div class="field"><label for="qwQ">Name or phone number</label><input id="qwQ" type="search" autocomplete="off"></div><div class="pick one" id="qwL"></div>',focus:'#qwQ'}), list=()=>{ const q=lc(m.querySelector('#qwQ').value); m.querySelector('#qwL').innerHTML=leads.filter(l=>q?matches(l,q):isOpen(l)).slice(0,8).map(l=>`<button data-i="${l.Id}"><span><b>${esc(leadName(l))}</b><br><span class="muted small">${esc([leadPhone(l),tripLine(tripOf(l))].filter(Boolean).join(' · '))}</span></span></button>`).join('')||'<p class="muted">No customer found. Type the name in the quotation.</p>'; };
  list(); m.querySelector('#qwQ').oninput=list; m.addEventListener('click',e=>{ const i=e.target.closest('[data-i]'); if(!i) return; const l=findLead(i.dataset.i), t=tripOf(l), b=QT.x.b; Object.assign(b,{lead_id:String(l.Id),name:leadName(l),phone:isIg(l)?'':String(l.Phone||''),destination:b.destination||t.to||''}); if(!b.start_date&&/^\d{4}-\d\d-\d\d/.test(t.date||'')) b.start_date=t.date.slice(0,10); shut(m,true); QT.touch(); qtDraw(); });
}

/* ── Save ── */
async function qtSave(quiet){
  const x=QT.x; if(!x||x.busy) return false; if(!x.b.name.trim()){ QT.bad('b.name','Enter the customer'); return false; }
  const sent=JSON.stringify(qtForm(x)), key=QT.key(), P=qtParts(), L=x.lines.filter(l=>P.includes(l.part)); x.busy='Saving…'; QT.state();
  try{
    const r=await fdPost('quotes/save',{...x.b,id:x.id,version:x.version,req:x.req,days:x.days,lines:L.map(({k,copy,source,has_cost,locked,...l})=>({key:k,...l}))}); localStorage.removeItem(key); const same=JSON.stringify(qtForm(x))===sent, was=x.no; x.busy='';
    Object.assign(x,qtMeta(r)); if(same){ Object.assign(x,qtFill(r)); x.dirty=false; } else x.lines.forEach(l=>{ l.fresh=false; });
    if(QT.x===x) qtDraw(); loadQuotes(); if(!quiet) toast(x.no>1&&x.no!==was?`Saved as version ${x.no}`:'Quotation saved'); return true;
  }catch(e){
    x.busy=''; if(QT.x!==x) return false; QT.state(); const d=e.data||{}, l=L[d.row-1]; if(e.code==='changed') QT.clash(e,openQuote); else if(d.field) QT.bad(d.row&&l?`l.${l.k}.${d.field}`:'b.'+d.field,e.message); else toast(`Not saved: ${e.message}. Your changes are still here.`,'err'); return false;
  }
}
const qtSaved=async()=>QT.x.id&&!QT.x.dirty?true:qtSave(true);

/* ── PDF and sending ── */
// Only what the customer may see: written out one by one, so a cost can never slip into the PDF.
const qtCustomer=r=>({ref:r.ref,version:r.quote_version,name:r.name,currency:r.currency,start_date:r.start_date,end_date:r.end_date,valid_until:r.valid_until,...Object.fromEntries(['title','destination','adults','children','infants','show_prices','intro','terms'].map(k=>[k,r.data[k]])),included:r.data.included||[],excluded:r.data.excluded||[],days:r.data.days||[],lines:r.lines.map(l=>({part:l.part,title:l.title,details:l.details,start_date:l.start_date,end_date:l.end_date,qty:l.qty,sell:l.sell}))});
const qtName=(r,part)=>`${r.ref} ${r.name}${part?` ${part}`:''}`;
async function qtBlob(id,no,part){ const r=await api(`${FD_API}quotes/one?id=${id}${no?`&no=${no}`:''}`); if(!r.lines.length) throw new Error('This quotation has no lines yet'); return (await FDPdf.quote({q:qtCustomer(r),part,date:fmtDate,...await fdAgency()})).output('blob'); }
const qtChoices=()=>qtParts().filter(p=>QT.x.lines.some(l=>l.part===p)).length>1?[['','Hotel and tour in one PDF'],['hotel','Only the hotel'],['tour','Only the tour']]:[['','The quotation']];
async function qtPdf(no){
  if(!no&&!await qtSaved()) return; const x=QT.x, C=no?[['','The quotation']]:qtChoices(); if(!x.lines.length&&!no) return toast('Add at least one line first','err');
  const m=modal({title:no?`PDF of version ${no}`:'PDF for the customer',body:`${C.map(([p,t])=>`<div class="li wrap"><div class="t"><b>${t}</b></div><div class="acts-row"><button class="btn sm" data-p="${p}">Open</button><button class="btn sm" data-p="${p}" data-dl="1">Download</button></div></div>`).join('')}<p class="muted small" style="margin-top:10px">Costs and margins are never in the PDF.</p>`});
  m.addEventListener('click',async e=>{
    const b=e.target.closest('[data-p]'); if(!b||b.disabled) return; const w=b.dataset.dl?null:window.open('','_blank'), name=qtName({ref:x.ref,name:x.b.name},b.dataset.p); b.disabled=true;
    try{ const f=await qtBlob(x.id,no,b.dataset.p); if(w){ const u=URL.createObjectURL(f); w.location=u; setTimeout(()=>URL.revokeObjectURL(u),6e4); } else fdSave(f,name); }catch(z){ w?.close(); toast(`The PDF could not be made: ${z.message}`,'err'); } b.disabled=false;
  });
}
async function qtSend(){
  if(!await qtSaved()) return; const x=QT.x; if(!x.lines.length) return toast('Add at least one line first','err'); if(x.state==='expired') return toast('The date "Price is valid until" has passed. Choose a new date first.','warn'); const C=qtChoices(), two=C.length>1;
  const m=modal({title:'Send the quotation',foot:'<button class="btn" data-mark>I sent it another way</button><button class="btn primary" data-next>Choose the customer</button>',body:`<div class="pick one">${[...C,...(two?[['two','Two PDFs, one for each']]:[])].map(([p,t],i)=>`<label><input type="radio" name="qs" value="${p}" ${i?'':'checked'}><span><b>${t}</b></span></label>`).join('')}</div><p class="muted" style="margin-top:10px">Nothing is sent until you press Send in the next step.</p>`});
  m.querySelector('[data-mark]').onclick=()=>{ shut(m,true); qtSent(x,Number(x.b.lead_id)); };
  m.querySelector('[data-next]').onclick=()=>{ const v=m.querySelector(':checked').value, L=v==='two'?['hotel','tour']:[v]; shut(m,true);
    sendDoc({name:`Quotation ${x.ref}`,to:Number(x.b.lead_id)||null,caption:`Hello ${x.b.name}, here is your quotation${x.b.title?` for ${x.b.title}`:''}.${x.b.valid_until?` The price is valid until ${fmtDate(x.b.valid_until)}.`:''}`,files:L.map(p=>({name:qtName({ref:x.ref,name:x.b.name},p),blob:()=>qtBlob(x.id,0,p)})),done:id=>qtSent(x,id)}); };
}
// The quotation, the enquiry and the follow-up are updated together, so nobody has to remember it.
async function qtSent(x,lead){
  let r; try{ r=await fdPost('quotes/sent',{id:x.id,version:x.version}); }catch(e){ if(e.code==='changed') return QT.clash(e,openQuote); return toast(`It is not marked as sent: ${e.message}`,'err'); }
  Object.assign(x,qtMeta(r)); if(QT.x===x){ qtDraw(); $('content').scrollTop=0; } loadQuotes(); loadHome().catch(()=>{}); const l=findLead(lead); if(!l) return toast('Marked as sent');
  if(statusInfo(statusOf(l)).outcome==='open'&&(STEP_OF[statusOf(l)]??1)<4) await setStatus(l.Id,'quote_sent');
  formModal({title:`Follow up with ${esc(leadName(l))}`,note:'When do you want to ask for the answer?',values:{d:addDays(todayStr(),2)},fields:[{k:'d',label:'Date',type:'date',req:true,span:true}],saveLabel:'Save follow-up',onSave:async v=>{ if(!await saveLead(findLead(lead)||l,{TravelFollowUpAt:v.d},{msg:`Follow-up saved for ${fuText(v.d)}`})) throw new Error('Not saved. Try again.'); }});
}

/* ── The customer's answer ── */
async function qtAnswer(part,answer){
  if(!await qtSaved()) return; const x=QT.x, what=part==='all'?'hotel and tour':part, l=findLead(x.b.lead_id);
  const put=async b=>{ const r=await fdPost('quotes/answer',{id:x.id,part,answer,...b}); Object.assign(x,qtMeta(r),qtFill(r)); x.dirty=false; if(QT.x===x) qtDraw(); loadQuotes(); return r; };
  if(answer==='') return put({}).then(()=>toast('Waiting for the answer again'),e=>toast(e.message,'err'));
  if(answer==='rejected') return formModal({title:`The customer does not want the ${what}`,fields:[{k:'reason',label:'Why?',type:'select',options:LOST_REASONS,blank:'I do not know',span:true}],saveLabel:'Save',onSave:async v=>{ await put(v); return ()=>toast('Answer saved'); }});
  const key=phoneKey(x.b.phone), T=x.trip_id?[]:(l?tripsOf(l):trips.filter(t=>key.length>=8&&phoneKey(t.client_phone)===key)).filter(t=>!['cancelled','completed'].includes(tripSt(t))), form=rate=>formModal({title:`The customer accepts the ${what}`,again:null,note:x.trip_id?'The lines are added to the same trip. Nothing is sent to the customer.':'The lines go into a trip, so nothing has to be typed again. Nothing is sent to the customer.',values:{trip_status:'confirmed',trip_id:'0'},saveLabel:'Accept',
    fields:[...(T.length?[{k:'trip_id',label:'Trip',type:'select',blank:false,span:true,options:[['0','Create a new trip'],...T.map(t=>[Number(t.Id),[t.package_name||t.destination||'Trip',fmtDate(depart(t)),TRIP[tripSt(t)][0]].filter(Boolean).join(' · ')])]}]:[]),{k:'trip_status',label:'Payment',type:'select',blank:false,span:true,options:[['confirmed','Confirmed'],['advance_paid','Confirmed, advance paid'],['quoted','Not paid yet, keep the trip as quoted']],hint:'A confirmed trip counts in this month\'s sales.'},...(rate?[{k:'home_rate',label:`1 ${x.b.currency} in your account's currency`,type:'number',step:'any',req:true,span:true}]:[])],
    onSave:async v=>{ let r; try{ r=await put(v); }catch(e){ if(e.code==='rate'&&!rate){ return ()=>{ toast(e.message,'warn'); form(true); }; } throw e; } return ()=>qtBooked(x,r,l); }}); form(false);
}
async function qtBooked(x,r,l){
  toast(`Accepted. The ${r.again?'trip was already there':'trip is ready'}.`); if(r.notes?.length) modal({title:'Please check',body:`<ul style="padding-left:18px;display:grid;gap:6px">${r.notes.map(n=>`<li>${esc(n)}</li>`).join('')}</ul>`,foot:`<button class="btn" data-close>Close</button>${pageOn('trips')?`<button class="btn primary" data-act="trip" data-id="${r.trip_id}">Open the trip</button>`:''}`});
  if(r.trip_live) await api(WORKER+'/trip-file/confirmed',{method:'POST',body:JSON.stringify({trip_id:r.trip_id})}).catch(()=>{});      // the invoice number, as when a trip is confirmed in Trips
  if(l&&r.trip_live&&statusInfo(statusOf(l)).outcome!=='won') await setStatus(l.Id,statuses().some(s=>s.key==='booking_closed')?'booking_closed':statuses().find(s=>s.outcome==='won').key,{asked:true,trip:r.trip_id});
  if(_frames.ta) liveRefresh(_frames.ta); refresh(true);
}

const QT_ACTIONS={
  qtNew:()=>openQuote(0), qtOpen:d=>{ closeOverlays(); openQuote(d.id); }, qtReload:()=>{ qtErr=''; QUOTES=null; renderQuotes(); }, qtShow:d=>{ qtQ=''; qtS=d.s; go('quotes'); renderQuotes(); }, qtSave:()=>qtSave(), qtFind, qtPkg, qtPol, qtWho, qtSend, qtPdf:()=>qtPdf(), qtOldPdf:d=>qtPdf(Number(d.id)),
  quoteOld:()=>QT.useOld(), quoteOldNo:()=>QT.dropOld(), qtAdd:d=>qtAdd({part:d.id,type:d.id==='hotel'?'hotel':'transfer',start_date:QT.x.b.start_date,end_date:d.id==='hotel'?QT.x.b.end_date:''}), qtUp:d=>qtStep(d.id,-1), qtDown:d=>qtStep(d.id,1), qtDel:d=>edCut(QT,'lines',d.id,'Line removed',()=>qtDraw()), qtAns:d=>qtAnswer(d.id,d.a),
  qtCostOk:d=>{ const l=QT.x.lines.find(z=>z.k===d.id); l.source='manual'; l.cost_ok=true; QT.touch(); qtDraw(); },
  qtNights:d=>{ const c=QT.x.lines.find(z=>z.k===d.id).copy; modal({title:`${esc(c.stay)}, ${esc(c.room)}`,body:`<p class="muted">The rate as it was in the contract when this line was made. ${c.missing?.length?`The contract had no price for ${esc(c.missing.map(k=>RF_EXTRA[k]).join(' and '))}.`:''}</p>${c.nights.map(n=>`<div class="li"><div class="t"><b>${esc(fmtDate(n.date))}</b><span>${esc(n.season||n.reason||'')}</span></div>${n.status==='rate'?`<b>${money(n.cost,n.currency)}</b>`:pill('amber','No rate')}</div>`).join('')}`}); },
  qtMore:()=>{ const x=QT.x, m=modal({title:esc(x.ref),foot:'',body:`<div class="pick one"><button data-act="qtCopy">${ic('box')}Make a copy</button>${x.trip_id?'':`<button data-act="qtRemove">${ic('x')}Delete</button>`}</div>`}); m.addEventListener('click',e=>{ if(e.target.closest('[data-act]')) setTimeout(()=>shut(m,true)); }); },
  qtCopy:()=>openQuote(0,{copy:QT.x.id}), qtRemove:async()=>{ const x=QT.x; if(!await sure('Delete this quotation?',`<b>${esc(x.ref)}</b> for ${esc(x.b.name)} will be deleted.`,'Delete')) return; try{ await fdPost('quotes/remove',{id:x.id}); }catch(e){ return toast(e.message,'err'); } localStorage.removeItem(QT.key()); x.dirty=false; go('quotes'); toast(`${x.ref} was deleted`); loadQuotes(); },
  edDayAdd:()=>{ const E=eD(), d={k:qtFresh(),title:'',text:''}; E.x.days.push(d); E.touch(); eDraw(); document.querySelector(`.page.active [data-e="d.${d.k}.title"]`)?.focus(); }, edDayDel:d=>edCut(eD(),'days',d.id,'Day removed',()=>eDraw()),
};
