/* ✈️ Travel layer for Chats (chats.html?skin=travel) — travel agency accounts in the dashboard's travel
   workspace (travel-view.js). Does nothing on any other skin. The same 4-column inbox as the store's
   Commerce Inbox (chats-commerce.js), built around the trip instead of the order:
   - PC (≥1100px): folders · chats · conversation · customer/trip column;
     folders = the inbox's own folders + Sales pipeline (New request → Quoted → Advance paid →
     Confirmed, No trip yet) + Operations (Visa / docs pending, Balance due, Departing in 7 days,
     Travelling now, Travelled);
   - a trip chip on every chat row ("Dubai · 12 Jan · 3 pax" + status), matched by lead id or phone;
   - a trip strip at the top of the open chat: trip, dates, travellers, price and paid, the trip's
     stage, the WhatsApp reply-window countdown, Open trip / + New trip, and travel quick replies
     (quote follow-up, payment reminder, documents, pre-departure, review) that only fill the reply
     box — nothing is sent until the agent presses Send;
   - the customer column: trip details, every trip with price and payment progress, visa / document
     cases, tags — above Chats' own details and the 🧳 Travellers panel (travellers-chat.js).
   Data — the same rows the Trips and Visa screens use (travel-agency.html ta_bookings / ta_cases,
   through the Worker's /nocodb passthrough), so every module shows one truth:
     1. painted at once from the copy kept on this PC (localStorage, per client), or from the
        dashboard's own Trips copy (sessionStorage lv_tv_ta_<client>) when that one is newer;
     2. the dashboard pushes fresh trips into this frame whenever it reloads them (travel-view.js
        tvAfterTaLoad → {source:'lv-dashboard', travel:{bookings}}), so no second fetch;
     3. otherwise fetched at most once per 2 minutes, only while Chats is on screen, and again right
        after the agent comes back from opening or creating a trip.
   Links out (embedded): toParent('openTrip'|'newTrip'|'openTravel') → chats.js → travel-view.js
   tvOpenTrip / navigate(). Hooks it uses in chats.html: window.lvRowChip, lvListFilter, lvOnThread. */
(function(){
  'use strict';
  if(!document.documentElement.classList.contains('skin-t')) return;
  if(typeof WORKER==='undefined'||typeof clientId==='undefined'||!clientId) return;
  const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const pk=p=>{ const d=String(p||'').replace(/\D/g,''); return d.length>10?d.slice(-10):d; };
  const num=v=>{ const n=parseFloat(v); return isNaN(n)?0:n; };
  const day=v=>String(v||'').slice(0,10);
  const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(v);
  const today=()=>{ const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
  const addDays=(iso,n)=>{ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
  const short=iso=>{ if(!isDay(iso)) return ''; try{ return new Date(iso+'T00:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short'}); }catch(_){ return iso; } };

  /* Trip statuses — the same list and order as Trips (travel-agency.html TA_TRIP_STATUSES). */
  const ST={requested:['New request','new'],contacted:['Contacted','new'],quoted:['Quoted','warn'],advance_paid:['Advance paid','pay'],
    confirmed:['Confirmed','ok'],completed:['Travelled','done'],cancelled:['Lost / Cancelled','bad']};
  const OPEN=['requested','contacted','quoted','advance_paid','confirmed'];
  const STEPS=[['requested','Request'],['quoted','Quoted'],['advance_paid','Advance'],['confirmed','Confirmed'],['completed','Travelled']];
  const st=b=>String(b?.status||'quoted').toLowerCase();
  const stepAt=s=>s==='contacted'?0:STEPS.findIndex(x=>x[0]===s);
  const dest=b=>String(b?.destination||b?.package_name||b?.service||'Trip').trim();
  const dep=b=>day(b?.departure_date);
  const ret=b=>day(b?.return_date);
  const pax=b=>{ const n=num(b?.adults)+num(b?.children); return n||num(b?.pax)||0; };
  const price=b=>num(b?.sell_price), paid=b=>num(b?.deposit);
  const balance=b=>Math.max(0,price(b)-paid(b));
  function money(v,cur){
    const c=String(cur||'INR').trim().toUpperCase()||'INR';
    try{ return new Intl.NumberFormat('en-IN',{style:'currency',currency:c,maximumFractionDigits:0}).format(Math.round(num(v))); }
    catch(_){ return c+' '+Math.round(num(v)).toLocaleString('en-IN'); }
  }
  // Travelling now: a going-ahead trip whose dates include today (no return date → the departure day).
  function travelling(b,t){ const d=dep(b); if(!isDay(d)||!['advance_paid','confirmed','completed'].includes(st(b))) return false;
    const r=isDay(ret(b))?ret(b):d; return d<=t&&t<=r; }
  const caseDone=c=>/complete|approved|issued|done|closed|cancel|reject|deliver/i.test(String(c?.status||'')+' '+String(c?.stage||''));

  /* ── data: kept on this PC, pushed by the dashboard, fetched as a last resort ── */
  const KEY='lv_tv_inbox1_'+clientId, FRESH=2*60*1000, MAX=4e5;
  let trips=[], cases=[], at=0, loading=null, dirty=false;
  let byLead={}, byPhone={}, casesByPhone={};
  const memo=new Map(), primaryMemo=new Map();
  function index(){
    byLead={}; byPhone={}; casesByPhone={}; primaryMemo.clear();
    for(const b of trips){
      const lid=String(b.lead_id||'').trim(); if(lid) (byLead[lid]=byLead[lid]||[]).push(b);
      const k=pk(b.client_phone); if(k) (byPhone[k]=byPhone[k]||[]).push(b);
    }
    for(const c of cases){ const k=pk(c.client_phone); if(k) (casesByPhone[k]=casesByPhone[k]||[]).push(c); }
  }
  function apply(b,c,when){
    if(Array.isArray(b)) trips=b.filter(Boolean);
    if(Array.isArray(c)) cases=c.filter(Boolean);
    if(when) at=when;
    index();
  }
  // Only what the inbox shows is kept (no notes, no long text), so the copy stays small and never
  // crowds out Chats' own instant-open copies in this device's storage.
  const TRIP_F=['Id','lead_id','client_name','client_phone','package_name','destination','service','departure_date','return_date',
    'travel_month','pax','adults','children','departure_city','currency','sell_price','deposit','status','lost_reason','CreatedAt'];
  const CASE_F=['Id','client_phone','type','stage','status','ref_no','due_date'];
  const pick=(r,f)=>{ const o={}; for(const k of f) if(r[k]!==undefined&&r[k]!==null&&r[k]!=='') o[k]=typeof r[k]==='string'?r[k].slice(0,120):r[k]; return o; };
  function save(){
    try{
      const s=JSON.stringify({at,trips:trips.map(r=>pick(r,TRIP_F)),cases:cases.map(r=>pick(r,CASE_F))});
      if(s.length>MAX){ localStorage.removeItem(KEY); return; }
      localStorage.setItem(KEY,s);
    }catch(_){ try{ localStorage.removeItem(KEY); }catch(__){} }
  }
  (function fromCache(){
    try{ const c=JSON.parse(localStorage.getItem(KEY)||'null'); if(c) apply(c.trips,c.cases,c.at||0); }catch(_){}
    // The dashboard's Trips copy for this browser tab (travel-view.js tvCacheTa) — use it if newer.
    try{ const d=JSON.parse(sessionStorage.getItem('lv_tv_ta_'+clientId)||'null');
      if(d&&Array.isArray(d.bookings)&&(d.ts||0)>at) apply(d.bookings,null,d.ts); }catch(_){}
  })();
  const tableIds=()=>{ try{ return JSON.parse((typeof clientRecord!=='undefined'&&clientRecord?.ta_table_ids)||'{}')||{}; }catch(_){ return {}; } };
  const getRows=id=>{
    const url=`${WORKER}/nocodb/api/v2/tables/${encodeURIComponent(id)}/records?where=(client_id,eq,${encodeURIComponent(clientId)})&limit=500&sort=-CreatedAt`;
    const go=typeof apiJson==='function'?apiJson(url):fetch(url).then(r=>r.ok?r.json():null);
    return go.then(d=>Array.isArray(d?.list)?d.list:null).catch(()=>null);
  };
  function load(force){
    if(loading) return loading;
    if(!force&&Date.now()-at<FRESH) return Promise.resolve();
    const ids=tableIds();
    if(!ids.bookings) return Promise.resolve();           // Trips not set up (or the session isn't in yet)
    loading=Promise.all([getRows(ids.bookings), ids.cases?getRows(ids.cases):null]).then(([b,c])=>{
      if(!b&&!c) return;
      apply(b,c,Date.now()); save(); repaint();
    }).finally(()=>{ loading=null; });
    return loading;
  }
  // The dashboard just (re)loaded Trips — take its copy instead of fetching our own.
  window.addEventListener('message',ev=>{
    const d=ev.data;
    if(ev.source!==window.parent||d?.source!=='lv-dashboard'||!d.travel) return;
    if(Array.isArray(d.travel.bookings)){ apply(d.travel.bookings,d.travel.cases||null,Date.now()); save(); repaint(); }
  });

  // Per-chat lookups (memoised: the list's counts run these over every chat on each render).
  const keyOf=l=>{ const p=String(l?.Phone??''); let k=memo.get(p); if(k===undefined){ k=pk(p); memo.set(p,k); } return k; };
  function leadTrips(l){
    const seen=new Set(), out=[];
    for(const b of [...(byLead[String(l?.Id)]||[]),...(byPhone[keyOf(l)]||[])]){ const id=String(b.Id); if(!seen.has(id)){ seen.add(id); out.push(b); } }
    return out.sort((a,b)=>(dep(b)||day(b.CreatedAt)).localeCompare(dep(a)||day(a.CreatedAt)));
  }
  const leadCases=l=>casesByPhone[keyOf(l)]||[];
  // The trip a chat is about: the soonest open trip from today, else any open one, else the newest.
  function primary(l){
    const k=String(l?.Id)+'|'+keyOf(l); if(primaryMemo.has(k)) return primaryMemo.get(k);
    const list=leadTrips(l), t=today();
    const open=list.filter(b=>OPEN.includes(st(b)));
    const up=open.filter(b=>!isDay(dep(b))||dep(b)>=t||travelling(b,t)).sort((a,b)=>(dep(a)||'9').localeCompare(dep(b)||'9'));
    const p=up[0]||open[0]||list.find(b=>st(b)!=='cancelled')||list[0]||null;
    primaryMemo.set(k,p); return p;
  }

  /* ── styles: the travel accent on the 4-column layout ── */
  const css=document.createElement('style');
  css.textContent=`
.tv-row{display:flex;gap:6px;overflow-x:auto;padding:7px 12px;border-bottom:1px solid var(--line);scrollbar-width:none;flex:none;background:#fff}
.tv-row::-webkit-scrollbar{display:none}
.tv-row button{border:1px solid var(--line);background:#fff;border-radius:18px;padding:4px 10px;font-size:12px;color:var(--muted);white-space:nowrap;display:flex;gap:5px;align-items:center}
.tv-row button.on{background:var(--wa-soft);border-color:var(--wa);color:var(--wa-dark);font-weight:600}
.tv-row button b{font-weight:600;font-size:11px;font-variant-numeric:tabular-nums}
.contact .row3 .lbl.tv{flex:0 0 auto;width:auto;max-width:none;display:inline-block;align-self:center;padding:1px 6px;font-size:10.5px;line-height:1.5;border-radius:5px;font-weight:600}
.lbl.tv.trip{background:#F0F9FF;color:#075985;font-weight:500}
.lbl.tv.new{background:#E0E7FF;color:#3730A3}.lbl.tv.warn{background:#FEF3C7;color:#92400E}.lbl.tv.pay{background:#FCE7F3;color:#9D174D}
.lbl.tv.ok{background:#DCFCE7;color:#166534}.lbl.tv.done{background:#CCFBF1;color:#115E59}.lbl.tv.bad{background:#FEE2E2;color:#991B1B}
.lbl.tv.alert{background:#FFF1F2;color:#BE123C}
#tvStrip{background:#fff;border-bottom:1px solid var(--line);padding:9px 14px 10px;flex:none;font-size:12.5px}
#tvStrip .top{display:flex;align-items:center;gap:8px 18px;flex-wrap:wrap}
#tvStrip .k{font-size:10.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
#tvStrip .v{font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
#tvStrip .v.win-ok{color:#0F766E}#tvStrip .v.win-low{color:#B45309}#tvStrip .v.win-closed{color:#BE123C}
#tvStrip .acts{margin-left:auto;display:flex;gap:6px}
#tvStrip .b{border:1px solid var(--line);background:#fff;border-radius:8px;padding:5px 10px;font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap}
#tvStrip .b.p{background:var(--wa);border-color:var(--wa);color:#fff}
#tvStrip .b:hover{border-color:var(--wa)}
#tvStrip .steps{display:flex;margin-top:9px}
#tvStrip .stp{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;position:relative;font-size:10px;color:#94A3B8}
#tvStrip .stp::before{content:"";position:absolute;top:4px;left:-50%;width:100%;height:2px;background:var(--line)}
#tvStrip .stp:first-child::before{display:none}
#tvStrip .stp i{width:10px;height:10px;border-radius:50%;background:#fff;border:2px solid #CBD5E1;position:relative;z-index:1}
#tvStrip .stp.d{color:var(--muted)}#tvStrip .stp.d i{background:var(--wa);border-color:var(--wa)}#tvStrip .stp.d::before{background:var(--wa)}
#tvStrip .stp.cur{color:var(--wa-dark);font-weight:600}
#tvStrip .qa{display:flex;gap:6px;margin-top:9px;overflow-x:auto;scrollbar-width:none}
#tvStrip .qa::-webkit-scrollbar{display:none}
#tvStrip .qa button{border:1px solid var(--line);background:#fff;border-radius:18px;padding:4px 10px;font-size:12px;white-space:nowrap;color:#1E293B}
#tvStrip .qa button:hover{border-color:var(--wa);color:var(--wa-dark);background:var(--wa-soft)}
#tvStrip .muted{color:var(--muted)}
@media(max-width:700px){#tvStrip .steps{display:none}#tvStrip .hide-s{display:none}}`;
  document.head.appendChild(css);

  /* ── inside the Flight CRM (fcwa=1, html.fc-wa): WhatsApp's look, and the CRM's own enquiry on every
     chat. flight-crm.js posts {fcLeads:{leadId:{cat,from,to,dep,ret,st,sec,fare,ex…}}, fcMeta}; the
     Enquiry box on the right posts 'fcSave' back, and the CRM saves it like its own form does. ── */
  const FC=document.documentElement.classList.contains('fc-wa');
  let fcMap={}, fcMeta=null, fcBusy='', fcErr='';
  const fcSel={st:'',cat:'',sec:''};
  const fcOf=l=>fcMap[String(l?.Id)]||null;
  const fcEx=l=>!!fcOf(l)?.ex||String(l?.Tags||'').split(',').some(t=>/^(personal|staff)$/i.test(t.trim()));
  // Enquiry → Booking → Booking closed, over the CRM's finer statuses.
  const FC_GRP={new:'enq',contacted:'enq',details:'enq',quoted:'enq',followup:'enq',interested:'enq',payment:'bk',booked:'done',lost:'lost'};
  const FC_IC={'fc-enq':'request','fc-bk':'advance','fc-done':'confirmed','fc-lost':'none','fc-ex':'unassigned'};
  const FC_GL={enq:'Enquiry',bk:'Booking',done:'Booking closed',lost:'Not interested'};
  const fcGrp=l=>{ const o=fcOf(l); return o?FC_GRP[o.st]||'enq':''; };
  const fcStatus=k=>fcMeta?.statuses?.find(s=>s.k===k)||{k,l:k,i:'',g:'gray'};
  const fcCity=v=>String(v||'').replace(/\s*\([A-Z]{3}\)$/,'').trim();
  const fcRoute=o=>{ const a=fcCity(o?.from), b=fcCity(o?.to); return a&&b?`${a} → ${b}`:b?`to ${b}`:a?`from ${a}`:''; };
  // Documents in a word or two: the visa / document cases of this customer.
  function fcDocs(l){ const cs=leadCases(l); if(!cs.length) return null; const open=cs.filter(c=>!caseDone(c)); return open.length?['Docs pending','warn']:['Docs OK','ok']; }
  function fcLabels(l){
    const o=fcOf(l), chip=(c,t,tip)=>t?`<span class="fc-l ${c}"${tip?` title="${e(tip)}"`:''}>${t}</span>`:'';
    if(fcEx(l)) return `<div class="fc-ls">${chip('red','🚫 Personal / staff')}</div>`;
    const wn=(()=>{ try{ return wnChip(l); }catch(_){ return ''; } })();
    const a=[], b=[];
    if(o){
      const ic=(fcMeta?.categories||[]).find(c=>c[0]===o.cat)?.[1]||'🗂️';
      a.push(chip('cat',o.cat?`${ic} ${e(o.cat)}`:'','Category'), chip('rt',e(fcRoute(o)),'Route'), chip('dt',o.dep?`📅 ${e(short(o.dep))}`:'','Travel date'));
      const s=fcStatus(o.st), g=FC_GRP[o.st];
      const name=g==='bk'?'Booking · '+s.l:g==='done'?'Booking closed':g==='lost'?'Not interested':s.l;
      b.push(chip('st '+s.g,e(name),`${FC_GL[g]||''} — ${s.l}`));
    }
    const d=fcDocs(l); if(d) b.push(chip('doc '+d[1],e(d[0]),'Visa & documents'));
    b.push(wn);
    return [a,b].map(x=>x.filter(Boolean).join('')).filter(Boolean).map(x=>`<div class="fc-ls">${x}</div>`).join('');
  }
  const fcMatch=l=>{ const o=fcOf(l)||{};
    return (!fcSel.st||(fcSel.st.startsWith('g:')?fcGrp(l)===fcSel.st.slice(2):o.st===fcSel.st))
      &&(!fcSel.cat||(fcSel.cat==='__none'?!o.cat:o.cat===fcSel.cat))&&(!fcSel.sec||(fcSel.sec==='__none'?!o.sec:o.sec===fcSel.sec)); };
  function paintFcFilters(){
    if(!FC) return;
    let box=document.getElementById('fcFlt');
    if(!box){
      const after=document.getElementById('tvRow'); if(!after) return;
      box=document.createElement('div'); box.id='fcFlt'; (after.closest('.lv-hs')||after).insertAdjacentElement('afterend',box);
      box.addEventListener('change',ev=>{ const k=ev.target.dataset.k; if(!k) return; fcSel[k]=ev.target.value; setFilterFn(); try{ $('list').scrollTop=0; }catch(_){} try{ renderContacts(); }catch(_){} paintFcFilters(); });
      box.addEventListener('click',ev=>{ if(!ev.target.closest('[data-clear]')) return; fcSel.st=fcSel.cat=fcSel.sec=''; setFilterFn(); try{ renderContacts(); }catch(_){} paintFcFilters(); });
    }
    const op=(v,t,k)=>`<option value="${e(v)}"${fcSel[k]===v?' selected':''}>${e(t)}</option>`, M=fcMeta||{};
    const html=`<select data-k="st" aria-label="Status" class="${fcSel.st?'on':''}">${op('','All statuses','st')}<optgroup label="Status">${Object.entries(FC_GL).map(([k,t])=>op('g:'+k,t,'st')).join('')}</optgroup><optgroup label="Exact stage">${(M.statuses||[]).map(s=>op(s.k,`${s.i} ${s.l}`,'st')).join('')}</optgroup></select>`
      +`<select data-k="cat" aria-label="Category" class="${fcSel.cat?'on':''}">${op('','All categories','cat')}${(M.categories||[]).map(c=>op(c[0],`${c[1]} ${c[0]}`,'cat')).join('')}${op('__none','Not set','cat')}</select>`
      +`<select data-k="sec" aria-label="Country / sector" class="${fcSel.sec?'on':''}">${op('','All countries','sec')}${(M.sectors||[]).map(c=>op(c.k,`${c.f} ${c.l}`,'sec')).join('')}${op('__none','Not set','sec')}</select>`
      +(fcSel.st||fcSel.cat||fcSel.sec?'<button type="button" data-clear title="Clear these filters" aria-label="Clear these filters">✕</button>':'');
    if(box._h!==html&&!(document.activeElement?.tagName==='SELECT'&&box.contains(document.activeElement)&&box._n===(M.statuses||[]).length&&box._s===JSON.stringify(fcSel))){ box.innerHTML=html; box._h=html; box._n=(M.statuses||[]).length; box._s=JSON.stringify(fcSel); }
  }
  // Right column → Enquiry: Travel From and Travel To on their own, date, category, fare and status.
  function fcBox(l){
    const o=fcOf(l), M=fcMeta;
    if(!M) return '<div class="tv-sec"><h4>Enquiry</h4></div><div class="tv-none">Loading the enquiry…</div>';
    const v=o||{st:'new'}, ro=M.write?'':' disabled', au=k=>v.a?.includes(k)?' <em title="Read from the chat — type to change it">✨ auto</em>':'';
    const f=(k,label,val,attr='',cls='')=>`<label class="${cls}"><span>${label}</span><input data-f="${k}" data-was="${e(val||'')}" value="${e(val||'')}" ${attr}${ro}></label>`;
    return `<div class="tv-sec"><h4>Enquiry${v.n>1?' #'+v.n:''}</h4><a data-c="fc-open">Open lead</a></div>
      <div class="tv-q fc-q" role="group" aria-label="Enquiry details">
        <label class="w"><span>Category${au('category')}</span><select data-f="category" data-was="${e(v.cat||'')}"${ro}><option value="">Not set</option>${M.categories.map(c=>`<option value="${e(c[0])}"${v.cat===c[0]?' selected':''}>${c[1]} ${e(c[0])}</option>`).join('')}</select></label>
        ${f('from','Travel From'+au('from'),v.from,'list="fcAir" placeholder="City"')}${f('to','Travel To'+au('to'),v.to,'list="fcAir" placeholder="City"')}
        ${f('depart','Travel Date'+au('depart'),v.dep,'type="date"')}${f('ret','Return Date',v.ret,'type="date"')}
        ${f('fare',`Quoted Amount (${e(M.currency)})`+au('fare'),v.fare||'','type="number" min="0" step="1" placeholder="Not quoted yet"','w')}
        <label class="w"><span>Status${v.sa&&o?' <em title="Moves by itself as the chat goes on">✨ auto</em>':''}</span><select data-f="status" data-was="${e(v.st)}"${ro}>${M.statuses.map(s=>`<option value="${e(s.k)}"${v.st===s.k?' selected':''}>${s.i} ${e(s.l)}</option>`).join('')}</select></label>
        <label class="w fc-lost"${v.st==='lost'?'':' hidden'}>Lost reason<select data-f="lostReason" data-was=""${ro}><option value="">Choose a reason…</option>${M.lost.map(r=>`<option>${e(r)}</option>`).join('')}</select></label>
        <div class="err" aria-live="polite">${e(fcErr)}</div>
        ${M.write?`<div class="acts"><button type="button" class="ghost" data-c="fc-ex">${fcEx(l)?'👥 Back to customers':'🚫 Personal / staff'}</button><button type="button" data-c="fc-save"${fcBusy===String(l.Id)?' disabled':''}>${fcBusy===String(l.Id)?'Saving…':'Save'}</button></div>`:''}
      </div>`;
  }
  function fcClick(l,c){
    const a=c.dataset.c;
    if(a==='fc-open') toParent('openLead',{leadId:l.Id});
    else if(a==='fc-ex') toParent('fcExclude',{leadId:l.Id});
    else if(a==='fc-save'){
      const f=c.closest('.fc-q'), values={};
      f.querySelectorAll('[data-f]').forEach(i=>{ if(!i.closest('[hidden]')&&i.value!==i.dataset.was) values[i.dataset.f]=i.value; });
      if(!Object.keys(values).length){ try{ toast('Nothing changed'); }catch(_){} return; }
      fcBusy=String(l.Id); fcErr=''; f.querySelector('.err').textContent=''; c.disabled=true; c.textContent='Saving…';
      toParent('fcSave',{leadId:l.Id,enqId:fcOf(l)?.id||'',values});
    }
  }
  if(FC){
    window.addEventListener('message',ev=>{
      const d=ev.data; if(ev.source!==window.parent||d?.source!=='lv-dashboard') return;
      if(d.fcLeads){
        fcMap=d.fcLeads; if(d.fcMeta) fcMeta=d.fcMeta;
        let dl=document.getElementById('fcAir'); if(!dl){ dl=document.createElement('datalist'); dl.id='fcAir'; document.body.appendChild(dl); }
        dl.innerHTML=(fcMeta?.airports||[]).map(a=>`<option value="${e(a)}">`).join('');
        repaint();
      }
      if(d.fcSaved){
        fcBusy=''; fcErr=d.fcSaved.error||'';
        const f=document.querySelector('#infoPanel .fc-q');
        if(d.fcSaved.ok){ if(f) delete f.dataset.dirty; document.activeElement?.blur?.(); try{ toast('Enquiry saved'); }catch(_){} }
        paintInfoExtras();
        const g=document.querySelector('#infoPanel .fc-q'); if(g&&fcErr) g.querySelector('.err').textContent=fcErr;
        const b=g?.querySelector('[data-c="fc-save"]'); if(b){ b.disabled=false; b.textContent='Save'; }
      }
    });
  }
  // A new message may carry a route, a date or a fare: the CRM is asked to look again once the
  // Worker has had time to read it.
  let fcLast='', fcT=[];
  function fcFresh(){
    if(!FC) return; const m=allLeads().reduce((a,l)=>String(l.LastMsgAt||'')>a?String(l.LastMsgAt):a,'');
    if(!m||m===fcLast) return; const first=!fcLast; fcLast=m; if(first) return;
    fcT.forEach(clearTimeout); fcT=[4000,16000].map(ms=>setTimeout(()=>toParent('fcPoll'),ms));
  }

  /* ── list: trip chip + filters ── */
  // The lead's trip in a row: what (destination · date · pax) and where it stands (status or an alert).
  const rowTrip=l=>{
    const b=primary(l); if(!b) return null;
    const [lbl,cls]=ST[st(b)]||[st(b),'warn'], t=today();
    const bits=[dest(b), short(dep(b)), pax(b)?pax(b)+' pax':''].filter(Boolean).join(' · ');
    const alert=travelling(b,t)?['Travelling now','ok']
      :(OPEN.includes(st(b))&&isDay(dep(b))&&dep(b)>=t&&dep(b)<=addDays(t,7)&&leadCases(l).some(c=>!caseDone(c)))?['Docs pending','alert']:null;
    return {b,bits,lbl:alert?alert[0]:lbl,cls:alert?alert[1]:cls};
  };
  window.lvRowChip=l=>{
    const r=rowTrip(l); if(!r) return '';
    return `<span class="lbl tv trip" title="${e(dest(r.b))}${dep(r.b)?' · departs '+e(dep(r.b)):''}">✈ ${e(r.bits)}</span>`
      +`<span class="lbl tv ${r.cls}">${e(r.lbl)}</span>`;
  };
  const has=(l,s)=>{ const b=primary(l); return !!b&&s.includes(st(b)); };
  const FILTERS=[
    ['','All chats',()=>true,''],
    // Sales pipeline
    ['request','New request',l=>has(l,['requested','contacted']),'sales'],
    ['quoted','Quoted',l=>has(l,['quoted']),'sales'],
    ['advance','Advance paid',l=>has(l,['advance_paid']),'sales'],
    ['confirmed','Confirmed',l=>has(l,['confirmed']),'sales'],
    ['none','No trip yet',l=>!primary(l),'sales'],
    // Operations
    ['docs','Visa / docs pending',l=>leadCases(l).some(c=>!caseDone(c)),'ops'],
    ['balance','Balance due',l=>{ const b=primary(l); return !!b&&['advance_paid','confirmed'].includes(st(b))&&balance(b)>0; },'ops'],
    ['soon','Departing in 7 days',l=>{ const b=primary(l), t=today(); return !!b&&OPEN.includes(st(b))&&isDay(dep(b))&&dep(b)>=t&&dep(b)<=addDays(t,7); },'ops'],
    ['now','Travelling now',l=>{ const b=primary(l); return !!b&&travelling(b,today()); },'ops'],
    ['done','Travelled',l=>has(l,['completed']),'ops'],
  ];
  // In the Flight CRM the pipeline is the CRM's own: Enquiry · Booking · Booking closed.
  if(FC) FILTERS.splice(1,5,...Object.entries(FC_GL).map(([k,t])=>['fc-'+k,t,l=>!fcEx(l)&&fcGrp(l)===k,'sales']));
  if(FC) FILTERS.push(['fc-ex','Personal / staff',fcEx,'ops']);
  let tvFilter='';
  function setFilterFn(){ const f=FILTERS.find(x=>x[0]===tvFilter); const own=tvFilter&&f?f[2]:null;
    // Personal and staff numbers stay out of the list (their own tab and a search still find them).
    window.lvListFilter=FC?l=>(tvFilter==='fc-ex'||!fcEx(l)||!!String(document.getElementById('search')?.value||'').trim())&&(!own||own(l))&&fcMatch(l):own; }
  const allLeads=()=>(typeof leads!=='undefined'?leads:[]);
  function paintRow(){
    let row=document.getElementById('tvRow');
    if(!row){
      const after=document.querySelector('.search-wrap'); if(!after) return;
      row=document.createElement('div'); row.id='tvRow'; row.className='tv-row'; row.setAttribute('aria-label','Trip filters');
      after.insertAdjacentElement('afterend',row);
      row.addEventListener('click',ev=>{
        const b=ev.target.closest('button'); if(!b) return;
        tvFilter=tvFilter===b.dataset.f?'':b.dataset.f; setFilterFn(); paintRow(); paintFolders();
        try{ renderContacts(); }catch(_){}
      });
    }
    const all=allLeads();
    row.innerHTML=FILTERS.map(([k,lbl,fn])=>`<button type="button" data-f="${k}" class="${tvFilter===k?'on':''}">${e(lbl)}${k?` <b>${all.filter(fn).length}</b>`:''}</button>`).join('');
    if(window.LVHScroll) LVHScroll(row);
    paintFcFilters();
  }

  /* ── open chat: trip strip ── */
  function windowLeft(lead){
    let t=''; try{ t=lastCustomerAt(lead); }catch(_){ t=lead?.LastCustomerMsgAt||''; }
    const ms=t?Date.parse(t):NaN; if(isNaN(ms)) return null;
    return 24*3600000-(Date.now()-ms);
  }
  function windowHtml(lead){
    let ig=false; try{ ig=isIg(lead); }catch(_){}
    if(ig) return '';
    const left=windowLeft(lead); if(left===null) return '';
    const h=Math.floor(left/3600000), m=Math.floor(left%3600000/60000);
    const [txt,cls]=left<=0?['Closed — template only','win-closed']:left<3*3600000?[`${h}h ${m}m left`,'win-low']:[`${h}h left`,'win-ok'];
    return `<div class="hide-s" title="WhatsApp lets you send normal messages for 24 hours after the customer's last message"><div class="k">Reply window</div><div class="v ${cls}">${e(txt)}</div></div>`;
  }
  function strip(lead){
    const top=document.querySelector('#main .chat-top'); if(!top) return;
    let s=document.getElementById('tvStrip');
    if(!s){ s=document.createElement('div'); s.id='tvStrip'; }
    const anchor=document.getElementById('tvBotBar')||top;
    if(s.previousElementSibling!==anchor) anchor.insertAdjacentElement('afterend',s);
    const list=leadTrips(lead), b=primary(lead), t=today();
    const travelled=list.filter(x=>st(x)==='completed').length;
    const summary=list.length?`${list.length} trip${list.length===1?'':'s'}${travelled?` · ${travelled} travelled`:''}`:'No trips yet';
    if(!b){
      s.innerHTML=`<div class="top"><div><div class="k">Customer</div><div class="v">${e(summary)}</div></div>${windowHtml(lead)}
        <div class="acts"><button class="b" data-a="itin">${IC.spark}Itinerary</button><button class="b p" data-a="new">＋ New trip</button></div></div>
        <div class="qa"><button type="button" data-a="ask">Ask trip details</button><button type="button" data-a="itin">Send itinerary</button></div>`;
    }else{
      const cur=st(b), i=stepAt(cur), [lbl]=ST[cur]||[cur];
      const dates=[short(dep(b)),short(ret(b))].filter(Boolean).join(' – ')||(b.travel_month?String(b.travel_month):'Dates not set');
      const money1=price(b)?`${money(paid(b),b.currency)} / ${money(price(b),b.currency)}`:'Not quoted';
      const steps=cur==='cancelled'?`<div class="muted" style="margin-top:6px">This trip was marked lost / cancelled${b.lost_reason?' — '+e(b.lost_reason):''}.</div>`
        :`<div class="steps">${STEPS.map(([k,l],j)=>`<div class="stp${j<=i?' d':''}${j===i?' cur':''}"><i></i>${l}</div>`).join('')}</div>`;
      const qa=[];
      if(['requested','contacted'].includes(cur)) qa.push(['ask','Ask trip details'],['itin','Send itinerary']);
      if(cur==='quoted') qa.push(['follow','Quote follow-up'],['itin','Send itinerary']);
      if(['advance_paid','confirmed'].includes(cur)&&balance(b)>0) qa.push(['pay','Payment reminder']);
      if(OPEN.includes(cur)&&cur!=='requested') qa.push(['docs','Request documents']);
      if(OPEN.includes(cur)&&isDay(dep(b))&&dep(b)>=t&&dep(b)<=addDays(t,7)) qa.push(['pre','Pre-departure checklist']);
      if(cur==='completed') qa.push(['review','Ask for review']);
      if(leadCases(lead).some(c=>!caseDone(c))) qa.push(['visa','Visa update']);
      s.innerHTML=`<div class="top">
        <div><div class="k">Trip</div><div class="v">${e(dest(b))}</div></div>
        <div><div class="k">Dates</div><div class="v">${e(dates)}</div></div>
        <div class="hide-s"><div class="k">Travellers</div><div class="v">${pax(b)?e(pax(b)+' pax'):'—'}</div></div>
        <div><div class="k">Paid / price</div><div class="v">${e(money1)}</div></div>
        <div><div class="k">Status</div><div class="v">${e(lbl)}</div></div>
        ${windowHtml(lead)}
        <div class="acts"><button class="b" data-a="open">Open trip</button><button class="b p" data-a="new">＋ New trip</button></div></div>
        ${steps}${qa.length?`<div class="qa">${qa.map(([k,l])=>`<button type="button" data-a="${k}">${e(l)}</button>`).join('')}</div>`:''}`;
    }
    s.onclick=ev=>{ const x=ev.target.closest('[data-a]'); if(x) act(x.dataset.a,lead,b); };
    if(window.LVHScroll) LVHScroll(s.querySelector('.qa'));
  }
  function fill(text){
    const m=document.getElementById('msg'); if(!m){ try{ toast('Open a chat first'); }catch(_){} return; }
    m.value=(m.value.trim()?m.value.replace(/\s+$/,'')+'\n':'')+text;
    try{ grow(m); }catch(_){} try{ onType(); }catch(_){} try{ updateAction(); }catch(_){}
    m.focus(); m.setSelectionRange(m.value.length,m.value.length);
  }
  // A ready-made message opens in its own box: seen whole, changed for this send only, sent from there.
  function review(text,title){ if(typeof openReview==='function'&&typeof current!=='undefined'&&current) openReview(text,title); else fill(text); }
  const first=l=>String((typeof who==='function'?who(l):l?.Name)||'').trim().split(/\s+/)[0]||'there';
  const reviewLink=()=>{ try{ return clientRecord?.review_link||''; }catch(_){ return ''; } };
  function act(a,lead,b){
    const d=b?dest(b):'', when=b&&isDay(dep(b))?short(dep(b)):'';
    if(a==='open'){ goParent('openTrip',{tripId:b?.Id,leadId:lead?.Id}); return; }
    if(a==='new'){ goParent('newTrip',{leadId:lead?.Id,name:lead?.Name||'',phone:lead?.Phone||''}); return; }
    if(a==='itin'){ try{ openAiItin(); }catch(_){ try{ toast('AI Itinerary is not available on this account'); }catch(__){} } return; }
    if(a==='visa'){ goParent('openTravel',{page:'tvvisa'}); return; }
    if(a==='ask') review(`Hi ${first(lead)} 😊 To plan your trip, could you share:\n• Destination\n• Travel dates\n• Number of adults and children (with ages)\n• Departing from\n• Budget and hotel category`,'Ask trip details');
    else if(a==='follow') review(`Hi ${first(lead)}, just checking on the quote for your ${d} trip${price(b)?` (${money(price(b),b.currency)})`:''}. Shall I go ahead and hold it for you? Happy to adjust anything 😊`,'Quote follow-up');
    else if(a==='pay') review(`Hi ${first(lead)}, a balance of ${money(balance(b),b.currency)} is due for your ${d} trip${when?' on '+when:''}. Please let us know once it's paid so we can issue your tickets and vouchers ✅`,'Payment reminder');
    else if(a==='docs') review(`Hi ${first(lead)}, to complete your ${d} booking please share clear copies of:\n• Passport (front and back) for every traveller\n• A passport-size photo (white background)\nYou can send them right here 📎`,'Request documents');
    else if(a==='pre') review(`Hi ${first(lead)}, your ${d} trip starts${when?' on '+when:' soon'} ✈️ Quick checklist:\n• Passport and visa copies\n• Tickets and hotel vouchers (we'll send them here)\n• Reach the airport 3 hours early\nHave a wonderful trip! 😊`,'Pre-departure checklist');
    else if(a==='review') review(`Welcome back ${first(lead)}! 😊 We hope you loved ${d}. Could you leave us a quick review?${reviewLink()?' '+reviewLink():''}`,'Ask for review');
  }
  function goParent(type,data){
    if(typeof embedded!=='undefined'&&embedded&&typeof toParent==='function'){ dirty=true; toParent(type,data); return; }
    if(type==='openAccounts'){ window.open(`travel-accounts.html?client=${encodeURIComponent(clientId)}${data.tripId?'&trip='+encodeURIComponent(data.tripId):''}`,'_blank'); return; }
    const tab=type==='openTravel'&&data.page==='tvvisa'?'visas':'bookings';
    window.open(`travel-agency.html?client=${encodeURIComponent(clientId)}&tab=${tab}`,'_blank');
    dirty=true;
  }
  // Back from Trips (the agent clicks into Chats again): pick up what was just saved there.
  window.addEventListener('focus',()=>{ if(dirty){ dirty=false; load(true); } });

  /* ── PC: full-width 4-column inbox (folders · chats · conversation · customer & trip) ── */
  const WIDE=matchMedia('(min-width:1100px)');
  const H=document.documentElement;
  const isWide=()=>H.classList.contains('tv4');
  const svg=d=>`<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const IC={
    all:svg('<circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.2c2.6.2 4.3 1.8 4.9 4.8"/>'),
    mine:svg('<circle cx="10" cy="8" r="3.4"/><path d="M3.5 19.5c.7-3.4 3.2-5.3 6.5-5.3"/><path d="M15 17.5l2 2 4-4"/>'),
    unassigned:svg('<circle cx="10" cy="8" r="3.4"/><path d="M3.5 19.5c.7-3.4 3.2-5.3 6.5-5.3"/><path d="M16 15l5 5M21 15l-5 5"/>'),
    unread:svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6l8.5 7 8.5-7"/>'),
    needs:svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 016 6v4"/>'),
    pending:svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
    snoozed:svg('<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>'),
    resolved:svg('<circle cx="12" cy="12" r="8.5"/><path d="M8 12.3l2.7 2.7L16 9.7"/>'),
    view:svg('<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>'),
    request:svg('<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/>'),
    quoted:svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h4"/>'),
    advance:svg('<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9v.01M18 15v.01"/>'),
    confirmed:svg('<circle cx="12" cy="12" r="8.5"/><path d="M8 12.3l2.7 2.7L16 9.7"/>'),
    none:svg('<path d="M4 6h16v10H8l-4 4z"/>'),
    docs:svg('<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="10" r="2.6"/><path d="M8.5 17c.6-1.8 1.9-2.7 3.5-2.7s2.9.9 3.5 2.7"/>'),
    balance:svg('<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.5-.9-1.5-1.4-2.8-1.4-1.6 0-2.8.8-2.8 2s1.1 1.7 2.8 2.1 2.8.9 2.8 2.1-1.2 2-2.8 2c-1.4 0-2.5-.6-2.9-1.6M12 6v1.8M12 16.2V18"/>'),
    soon:svg('<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M12 13v3l2 1"/>'),
    now:svg('<path d="M2.5 16.5l19-7.5-3-2-6 2.3-6-3.3-2 1 4.5 4L5 13.5 3 12.5l-.5 1z"/><path d="M3 20h18"/>'),
    done:svg('<path d="M3 12l4 4L17 6"/><path d="M11 16l2 2 8-8"/>'),
    search:svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
    filter:svg('<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>'),
    plane:svg('<path d="M2.5 13.5l19-7-2.5-2-6.5 2.5-6-3-2 1 4.5 4-4.5 1.8-2-1z"/><path d="M12 15v5M9.5 20h5"/>'),
    refresh:svg('<path d="M20 11a8 8 0 10-2.3 6.2"/><path d="M20 4v7h-7"/>'),
    menu:svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
    collapse:svg('<path d="M11 6l-6 6 6 6M19 6l-6 6 6 6"/>'),
    expand:svg('<path d="M13 6l6 6-6 6M5 6l6 6-6 6"/>'),
    panel:svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M14.5 4.5v15"/>'),
    focus:svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
    unfocus:svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
    bot:svg('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 4.5V8"/><circle cx="9.3" cy="13.3" r="1.1"/><circle cx="14.7" cy="13.3" r="1.1"/>'),
    person:svg('<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.8 3.6-6 7-6s6.2 2.2 7 6"/>'),
    mute:svg('<path d="M6 9v6h3l5 4V5L9 9z"/><path d="M17 9.5l4 5M21 9.5l-4 5"/>'),
    tag:svg('<path d="M4 5.5A1.5 1.5 0 015.500 4h6.200a2 2 0 011.400.600l6.500 6.500a1.800 1.800 0 010 2.500l-6 6a1.800 1.800 0 01-2.500 0L4.600 13.100A2 2 0 014 11.700z"/><circle cx="8.300" cy="8.300" r="1.200"/>'),
    folder:svg('<path d="M3.5 6.5a1.5 1.5 0 011.5-1.5h4l2 2.2h8a1.5 1.5 0 011.5 1.5V18a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 18z"/>'),
    spark:svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
    smile:svg('<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2"/><path d="M9.2 9.8v.01M14.8 9.8v.01"/>'),
    reply:svg('<path d="M4 6h16v10H9l-5 4z"/><path d="M8 10h8M8 13h5"/>'),
    note:svg('<path d="M5 4h10l4 4v12H5z"/><path d="M15 4v4h4"/><path d="M8.5 12.5h7M8.5 16h4"/>'),
    auto:svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path d="M9 12h6"/>'),
  };
  const FOLDER_NAME={all:'All',mine:'My inbox',unassigned:'Unassigned',unread:'Unread',needs:'Needs you',pending:'Pending',snoozed:'Snoozed',resolved:'Resolved'};
  css.textContent+=`
html.tv4 #app{grid-template-columns:224px minmax(300px,360px) minmax(0,1fr)!important;max-width:none!important;box-shadow:none}
html.tv4 #filters,html.tv4 #tvRow,html.tv4 .side-top{display:none!important}
html.tv4 .sidebar .search-wrap{display:none}html.tv4.tv-search .sidebar .search-wrap{display:flex}
#tvFolders{display:none}
html.tv4 #tvFolders{display:flex;flex-direction:column;min-height:0;overflow:auto;background:#fff;border-right:1px solid var(--line);padding:8px 8px 16px;font-size:13.5px}
#tvFolders .fh{display:flex;align-items:center;gap:8px;padding:4px 6px 10px;border-bottom:1px solid var(--line);margin-bottom:8px}
#tvFolders .fh b{font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tvFolders .ib{width:32px;height:32px;display:grid;place-items:center;border:0;background:none;border-radius:8px;color:var(--muted);flex:none}
#tvFolders .ib:hover{background:var(--wa-soft);color:var(--wa-dark)}
#tvFolders .fd{display:flex;align-items:center;gap:10px;width:100%;border:0;background:none;border-radius:8px;padding:7px 10px;color:#1E293B;text-align:left}
#tvFolders .fd:hover{background:#F0FDFA}
#tvFolders .fd.on{background:var(--wa-soft);color:var(--wa-dark);font-weight:600}
#tvFolders .fd .ic{width:18px;display:grid;place-items:center;color:var(--muted);flex:none}
#tvFolders .fd.on .ic{color:var(--wa-dark)}
#tvFolders .fd .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tvFolders .fd .n{font-size:11.5px;color:var(--muted);font-variant-numeric:tabular-nums}
#tvFolders .fd .n.hot{background:var(--wa);color:#fff;border-radius:10px;padding:0 6px;font-weight:600}
#tvFolders .fd .n.red{background:#E11D48;color:#fff;border-radius:10px;padding:0 6px;font-weight:600}
#tvFolders .sec{margin:14px 10px 4px;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#94A3B8;font-weight:600}
/* Folder column as an icon bar (« in its header; remembered on this PC) */
html.tv4.tv-rail #app{grid-template-columns:60px minmax(300px,360px) minmax(0,1fr)!important}
html.tv-rail #tvFolders{padding:8px 6px 16px;overflow-x:hidden}
html.tv-rail #tvFolders .fh{flex-direction:column;gap:4px;padding:0 0 8px}
html.tv-rail #tvFolders .fh b,html.tv-rail #tvFolders .fd .t{display:none}
html.tv-rail #tvFolders .fd{justify-content:center;padding:9px 0;position:relative}
html.tv-rail #tvFolders .fd .ic{width:auto}
html.tv-rail #tvFolders .fd .n{position:absolute;top:1px;right:3px;font-size:9.5px;line-height:15px;min-width:15px;text-align:center;padding:0 4px}
html.tv-rail #tvFolders .fd .n:not(.hot):not(.red){display:none}
html.tv-rail #tvFolders .sec{font-size:0;height:1px;background:var(--line);margin:8px 6px;padding:0}
#tvFolders .fh .rail{margin-left:auto}
html.tv-rail #tvFolders .fh .rail{margin-left:0}
/* Focus mode: only the conversation (header button or the \ key) */
html.tv4.tv-focus #app{grid-template-columns:minmax(0,1fr)!important}
html.tv4.tv-focus #tvFolders,html.tv4.tv-focus #sidebar,html.tv4.tv-focus .info-panel{display:none!important}
html.tv4.tv-focus .main{padding-right:0!important}
html.tv4.tv-focus .main .to-bottom{right:20px!important}
.tv-hb{width:36px;height:36px;display:grid;place-items:center;border:0;background:none;border-radius:8px;color:#475569;flex:none;padding:0}
.tv-hb:hover,.tv-hb.on{background:var(--wa-soft);color:var(--wa-dark)}
html:not(.tv4) .tv-hb{display:none}
#tvListHead{display:none}
html.tv4 #tvListHead{display:flex;align-items:center;gap:6px;height:52px;padding:0 10px 0 12px;border-bottom:1px solid var(--line);background:#fff;flex:none}
#tvListHead .seg{display:flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
#tvListHead .seg button{border:0;background:#fff;padding:5px 13px;font-size:12.5px;color:var(--muted)}
#tvListHead .seg button+button{border-left:1px solid var(--line)}
#tvListHead .seg button.on{background:var(--wa-soft);color:var(--wa-dark);font-weight:600}
#tvListHead .sp{flex:1}
#tvListHead .ib{width:34px;height:34px;display:grid;place-items:center;border:0;background:none;border-radius:8px;color:#475569;position:relative}
#tvListHead .ib:hover,#tvListHead .ib.on{background:var(--wa-soft);color:var(--wa-dark)}
#tvListHead .ib .dot{position:absolute;top:6px;right:6px;width:7px;height:7px;border-radius:50%;background:var(--wa)}
#tvBotBar{display:flex;align-items:center;justify-content:center;gap:10px;background:var(--wa-soft);color:var(--wa-dark);font-size:12px;font-weight:600;padding:4px 12px;flex:none;border-bottom:1px solid var(--line)}
#tvBotBar button{border:1px solid var(--wa);background:#fff;color:var(--wa-dark);border-radius:14px;padding:2px 10px;font-size:11.5px;font-weight:600}
#tvBotBar button:hover{background:var(--wa);color:#fff}
html.tv4 .main:has(#infoPanel:not(.hidden)){padding-right:320px}
html.tv4 .info-panel{top:0!important;width:320px;box-shadow:none;z-index:30}
html.tv4 .main:has(#infoPanel:not(.hidden)) .to-bottom{right:340px}
.tv-prof{display:flex;gap:12px;align-items:center;padding:16px;border-bottom:1px solid var(--line)}
.tv-prof .av{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:var(--wa);color:#fff;font-size:17px;font-weight:700;flex:none}
.tv-prof b{display:block;font-size:15px}.tv-prof small{display:block;color:var(--muted);font-size:12.5px;margin-top:1px}
.info-panel .tv-sec{display:flex;align-items:center;justify-content:space-between;margin:16px 16px 6px}
.info-panel .tv-sec h4{margin:0}
.info-panel .tv-sec a{font-size:12px;color:var(--wa-dark);cursor:pointer;font-weight:600}
.tv-kv{display:grid;grid-template-columns:96px 1fr;gap:5px 10px;margin:0 16px;font-size:12.5px}
.tv-kv span{color:var(--muted)}.tv-kv b{font-weight:500;overflow:hidden;text-overflow:ellipsis}
.tv-trip{display:block;width:calc(100% - 32px);margin:5px 16px;text-align:left;border:1px solid var(--line);border-radius:10px;background:#fff;padding:9px 11px;font-size:12.5px}
.tv-trip:hover{border-color:var(--wa)}
.tv-trip .r{display:flex;justify-content:space-between;align-items:center;gap:8px}
.tv-trip .r+.r{margin-top:4px;color:var(--muted);font-size:11.5px}
.tv-trip .num{font-variant-numeric:tabular-nums}
.tv-bar{height:6px;border-radius:4px;background:#E2E8F0;margin-top:6px;overflow:hidden}.tv-bar i{display:block;height:100%;background:var(--wa)}
.tv-case{display:flex;justify-content:space-between;gap:8px;margin:4px 16px;font-size:12.5px;padding:7px 10px;border-radius:8px;background:#F8FAFC}
.tv-tags{display:flex;flex-wrap:wrap;gap:6px;margin:0 16px}
.tv-tags span{border:1px solid var(--line);border-radius:6px;padding:3px 8px;font-size:12px;background:#F8FAFC}
.tv-none{margin:0 16px;color:var(--muted);font-size:12.5px}
.tv-lst{display:flex;flex-wrap:wrap;gap:6px;margin:0 16px;align-items:center}
.tv-lst select,.tv-lst input,.tv-q input,.tv-q textarea,.tv-q select{font:inherit;font-size:12.5px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:#fff;color:inherit;min-width:0}
.tv-lst select{flex:1 1 100%}.tv-lst input{flex:1}.tv-lst small{color:var(--muted);font-size:11.5px;flex:1 1 100%}
.tv-lst button,.tv-q button{border:1px solid var(--wa);background:var(--wa);color:#fff;border-radius:8px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer}
.tv-lst button.ghost,.tv-q button.ghost{background:#fff;color:var(--wa-dark)}
.tv-q{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:4px 16px 8px;padding:10px;border:1px solid var(--line);border-radius:10px;background:#F8FAFC}
.tv-q .w{grid-column:1/-1}.tv-q label{display:grid;gap:2px;font-size:11px;color:var(--muted)}.tv-q .acts{grid-column:1/-1;display:flex;gap:6px;justify-content:flex-end}
.tv-q .err{grid-column:1/-1;color:#B91C1C;font-size:12px}
.tv-acc-tot{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:0 16px 6px}.tv-acc-tot div{background:#F8FAFC;border:1px solid var(--line);border-radius:8px;padding:6px 8px}
.tv-acc-tot span{display:block;font-size:10.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}.tv-acc-tot b{font-size:13px;font-variant-numeric:tabular-nums}
.tv-acc-t{margin:5px 16px;border:1px solid var(--line);border-radius:10px;background:#fff;padding:9px 11px;font-size:12.5px}
.tv-acc-t .r{display:flex;justify-content:space-between;align-items:center;gap:8px}.tv-acc-t .r+.r{margin-top:4px;color:var(--muted);font-size:11.5px}.tv-acc-t .num{font-variant-numeric:tabular-nums}
.tv-acc-t .acts{display:flex;gap:10px;margin-top:6px;font-size:12px}.tv-acc-t .acts a{color:var(--wa-dark);font-weight:600;cursor:pointer}
.tv-rc{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px;font-size:11.5px;color:var(--muted)}.tv-rc.x{text-decoration:line-through;opacity:.6}
.tv-acc-n{margin-top:4px;color:var(--muted);font-size:11px}.tv-rc a{cursor:pointer;text-decoration:none}.tv-acc-t .tv-q{margin:8px 0 0}
#tvMenuBtn{flex:none}
#tvMenu{position:absolute;bottom:calc(100% + 6px);left:8px;z-index:40;min-width:230px;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 34px rgba(15,23,42,.16);padding:6px}
#tvMenu button{display:flex;gap:10px;align-items:center;width:100%;border:0;background:none;text-align:left;border-radius:8px;padding:8px 10px;font-size:13.5px;color:#1E293B}
#tvMenu button:hover{background:var(--wa-soft);color:var(--wa-dark)}
#tvMenu button span{width:20px;display:grid;place-items:center;color:var(--muted)}
#tvMenu button:hover span{color:var(--wa-dark)}
#tvMenu .sep{height:1px;background:var(--line);margin:5px 6px}
#tvMenu .sw{margin-left:auto;width:28px;height:16px;border-radius:9px;background:#CBD5E1;position:relative;flex:none;transition:background .15s}
#tvMenu .sw::after{content:'';position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;transition:left .15s}
#tvMenu .sw.on{background:var(--wa)}#tvMenu .sw.on::after{left:14px}
/* ── Typography: one font, tabular numbers, semibold only for unread ── */
html.skin-t .contact .name{font-size:14.5px;font-weight:500;color:#0F172A;letter-spacing:-.005em}
html.skin-t .contact.unread .name{font-weight:600}
html.skin-t .contact .preview{font-size:13px;color:#64748B}
html.skin-t .contact.unread .preview{color:#334155}
html.skin-t .time,html.skin-t .badge,html.skin-t .tv-st,html.skin-t .chat-sub{font-variant-numeric:tabular-nums}
html.skin-t .time{font-size:11.5px}
html.skin-t .badge{font-size:10.5px;font-weight:600;min-width:18px;height:18px}
html.skin-t .contact .avatar{font-weight:600;font-size:15px}
html.skin-t .contact .row1{gap:6px;margin-bottom:5px}
html.skin-t .contact .row2{gap:6px}
html.skin-t .contact{height:76px;box-sizing:border-box}
html.skin-t .contact .info{padding:0;border-bottom:0}
html.skin-t .contact::after{content:'';position:absolute;left:74px;right:12px;bottom:0;height:1px;background:#F1F5F9}
html.tv4.tv-typing .contact::after{display:none}
html.skin-t .tv-i{flex:none;vertical-align:-2px;display:inline-block;width:14px;height:14px}
html.skin-t .hnd.tv-bot .tv-i,html.skin-t .pin .tv-i{width:13px;height:13px}
html.skin-t .preview .tv-i{color:#94A3B8;margin-right:3px}
html.skin-t .hnd.tv-bot{color:#94A3B8;opacity:1;display:grid;place-items:center}
html.skin-t .pin{color:#94A3B8;display:grid;place-items:center}
html.skin-t .checks{display:inline;color:#94A3B8;margin-right:2px}
html.skin-t .row1 .asg{width:18px;height:18px;font-size:9px;font-weight:600;background:#E2E8F0;color:#334155}
#tvStrip .b svg{display:inline-block;width:14px;height:14px;vertical-align:-2px;margin-right:5px}
html.skin-t .tv-st{display:inline-flex;align-items:center;gap:5px;flex:none;max-width:118px;font-size:11px;font-weight:500;color:#475569;background:#F1F5F9;border-radius:6px;padding:1px 7px 1px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:17px}
html.skin-t .tv-st i{width:6px;height:6px;border-radius:50%;flex:none;background:#94A3B8}
html.skin-t .tv-st.new i{background:#6366F1}html.skin-t .tv-st.warn i{background:#F59E0B}html.skin-t .tv-st.pay i{background:#DB2777}
html.skin-t .tv-st.ok i{background:#16A34A}html.skin-t .tv-st.done i{background:#0F766E}html.skin-t .tv-st.bad i,html.skin-t .tv-st.alert i{background:#E11D48}
html.skin-t .tv-st.tv-stage{color:var(--st);background:rgba(var(--st-rgb),.13);font-weight:600;max-width:150px}html.skin-t .tv-st.tv-stage i{background:var(--st)}
html.skin-t .tv-agent{flex:none;max-width:84px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#475569;margin-left:auto;padding:0 6px}
html.skin-t .tv-st.alert{color:#BE123C;background:#FFF1F2}
html.skin-t .tv-more{font-size:11px;color:#94A3B8;flex:none;font-variant-numeric:tabular-nums}
/* ── Chat header: name + number; call · WhatsApp | focus · panel · ⋮ ── */
html.tv4 .chat-top{height:60px;gap:12px}
html.tv4 .chat-top .chat-name{font-size:15.5px;font-weight:600;letter-spacing:-.01em}
html.tv4 .chat-top .chat-sub{font-size:12.5px}
html.tv4 .main:has(#infoPanel:not(.hidden)) :is(#wnHdr,#fuChip,#catBtn){display:none!important}
html.tv4 .main:has(#infoPanel:not(.hidden)) #lblBtn .t{display:none}
html.tv4 .chat-actions{display:flex;align-items:center;gap:2px}
html.tv4 .chat-actions #callBtn{order:1}html.tv4 .chat-actions #waBtn{order:2}
html.tv4 .chat-actions #tvHeadBtns{order:4;border-left:1px solid var(--line);margin-left:6px;padding-left:6px}
html.tv4 .chat-actions #menuBtn{order:5}html.tv4 .chat-actions #chatMenu{order:6}
html.skin-t .hdr-pill svg,html.skin-t .hdr-btn svg{width:15px;height:15px;flex:none}
html.skin-t .hdr-pill,html.skin-t .hdr-btn{display:inline-flex;align-items:center;gap:6px}
.tv-conv{display:flex;flex-direction:column;gap:7px;margin:0 16px;font-size:12.5px}
.tv-conv .r{display:flex;align-items:center;gap:8px;min-width:0}
.tv-conv .r>span:first-child{width:88px;flex:none;color:var(--muted)}
.tv-conv .wn{max-width:190px}
.tv-conv .hdr-btn{max-width:190px}
/* ── Typing: folders and the contact panel step aside; chats shrink to an avatar bar ── */
html.tv4.tv-typing #app{grid-template-columns:72px minmax(0,1fr)!important}
html.tv4.tv-typing #tvFolders,html.tv4.tv-typing .info-panel{display:none!important}
html.tv4.tv-typing .main{padding-right:0!important}
html.tv4.tv-typing .main .to-bottom{right:20px!important}
html.tv4.tv-typing #sidebar>:not(.list){display:none!important}
html.tv4.tv-typing #sidebar{cursor:e-resize}
html.tv4.tv-typing .contact{padding:0;justify-content:center}
html.tv4.tv-typing .contact .info,html.tv4.tv-typing .contact .ck,html.tv4.tv-typing .contact .ch-badge{display:none!important}
html.tv4.tv-typing .contact.unread .avatar-wrap::after{content:'';position:absolute;top:0;right:0;width:10px;height:10px;border-radius:50%;background:var(--wa);box-shadow:0 0 0 2px #fff}
html.tv4.tv-typing .contact.active{box-shadow:inset 3px 0 0 var(--wa)}
html.tv4.tv-typing .list{scrollbar-width:none}
@keyframes tvIn{from{opacity:0;transform:translateX(-6px)}to{opacity:1;transform:none}}
html.tv4.tv-back #tvFolders,html.tv4.tv-back #sidebar,html.tv4.tv-back .info-panel{animation:tvIn .2s ease}
@media (prefers-reduced-motion:reduce){html.tv4.tv-back *{animation:none!important}}`;

  // WhatsApp's own look (Flight CRM): its green, header grey, wallpaper, bubble tails and list width.
  if(FC) css.textContent+=`
html.skin-t.fc-wa{--wa:#00a884;--wa-dark:#008069;--wa-soft:#d9fdd3;--paper:#efeae2;--ink:#111b21;--muted:#667781;--line:#e9edef;--header:#f0f2f5;--incoming:#fff}
html.skin-t.fc-wa body{background:#f0f2f5;font-family:"Segoe UI","Helvetica Neue",Helvetica,"Lucida Grande",Arial,Ubuntu,Cantarell,"Fira Sans",sans-serif}
html.fc-wa.tv4 #app{grid-template-columns:224px minmax(340px,30%) minmax(0,1fr)!important}
html.fc-wa.tv4.tv-rail #app{grid-template-columns:60px minmax(340px,30%) minmax(0,1fr)!important}
html.fc-wa.tv4 #sidebar{max-width:none;border-right:1px solid #d1d7db}
html.fc-wa.tv4 #tvFolders{background:#f0f2f5;border-right:1px solid #e0e3e5}
html.fc-wa #tvFolders .fd:hover,html.fc-wa #tvFolders .ib:hover{background:#e2e5e7}html.fc-wa #tvFolders .fd.on{background:#d9dbdf;color:#111b21}html.fc-wa #tvFolders .fd.on .ic{color:#008069}
html.fc-wa.tv4 .sidebar .search-wrap{display:flex}html.fc-wa.tv4 #tvRow{display:flex!important}
html.fc-wa #tvListHead{border-bottom:0;height:58px;padding:0 10px 0 16px}html.fc-wa #tvListHead .ttl{font-size:21px;font-weight:700;color:#111b21;margin-right:10px}
html.fc-wa #tvListHead [data-a="search"],html.fc-wa #tvListHead [data-a="filter"]{display:none}
html.fc-wa .search-wrap{border-bottom:0;padding:4px 12px 6px}html.fc-wa .searchbox{background:#f0f2f5;border:0;border-radius:20px;height:38px}
html.fc-wa .tv-row{border-bottom:0;padding:4px 12px 6px;gap:7px}
html.fc-wa .tv-row button{border:0;background:#f0f2f5;color:#54656f;font-size:13px;padding:6px 12px}html.fc-wa .tv-row button.on{background:#d9fdd3;color:#008069}
#fcFlt{display:flex;gap:6px;padding:2px 12px 9px;border-bottom:1px solid #e9edef;background:#fff;flex:none}
#fcFlt select{flex:1 1 0;min-width:0;height:32px;border:1px solid #d1d7db;border-radius:8px;background:#fff;color:#54656f;font:inherit;font-size:12.5px;padding:0 4px 0 8px;text-overflow:ellipsis}
#fcFlt select.on{border-color:#00a884;background:#e7fce3;color:#008069;font-weight:600}
#fcFlt button{width:32px;height:32px;border:0;border-radius:8px;background:#f0f2f5;color:#54656f;flex:none}
html.fc-wa.tv4.tv-typing #sidebar .lv-hs,html.fc-wa.tv4.tv-typing #fcFlt{display:none!important}
html.fc-wa.skin-t .contact{height:108px;align-items:flex-start;padding:11px 14px 0 13px;gap:13px;background:#fff;box-shadow:none}
html.fc-wa.skin-t .contact:hover{background:#f5f6f6}html.fc-wa.skin-t .contact.active{background:#f0f2f5;box-shadow:none}
html.fc-wa.skin-t .contact::after{left:75px;right:0;background:#e9edef}
html.fc-wa.skin-t .contact .avatar{width:49px;height:49px;box-shadow:none;font-size:18px;font-weight:500}
html.fc-wa.skin-t .contact .name{font-size:16.5px;font-weight:400;color:#111b21;letter-spacing:0}html.fc-wa.skin-t .contact.unread .name{font-weight:600}
html.fc-wa.skin-t .contact .preview{font-size:13.8px;color:#667781}html.fc-wa.skin-t .contact.unread .preview{color:#111b21}
html.fc-wa.skin-t .contact .row1{margin-bottom:2px}html.fc-wa.skin-t .contact .time{font-size:12px}
html.fc-wa.skin-t .unread .time{color:#1fa855}html.fc-wa.skin-t .badge{background:#25d366}
.fc-ls{display:flex;gap:5px;margin-top:4px;min-width:0;overflow:hidden}
.fc-l,html.fc-wa .fc-ls .wn{flex:0 1 auto;min-width:0;height:19px;line-height:19px;font-size:11px;font-weight:500;border-radius:5px;padding:0 6px;border:0;background:#f0f2f5;color:#54656f;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
html.fc-wa .fc-ls .wn{background:var(--wn-bg);color:var(--wn-fg)}
.fc-l.cat,.fc-l.dt,.fc-l.st,.fc-l.doc{flex:none}.fc-l.rt{color:#0b5c78;background:#e6f4fa}.fc-l.dt{color:#5b4300;background:#fff6db}
.fc-l.st{font-weight:600;background:#e9edef;color:#3b4a54}.fc-l.st.blue,.fc-l.st.sky{background:#dbeafe;color:#1e40af}.fc-l.st.violet{background:#ede9fe;color:#5b21b6}
.fc-l.st.amber,.fc-l.doc.warn{background:#fef3c7;color:#92400e}.fc-l.st.green,.fc-l.doc.ok{background:#d9fdd3;color:#166534}.fc-l.st.red,.fc-l.red{background:#fee2e2;color:#991b1b}
html.fc-wa.skin-t .chat-top{background:#f0f2f5;border-bottom:1px solid #d1d7db}
html.fc-wa.skin-t .thread{background-color:#efeae2;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140' viewBox='0 0 140 140'%3E%3Cg fill='none' stroke='%23888' stroke-opacity='.11' stroke-width='1'%3E%3Ccircle cx='22' cy='28' r='8'/%3E%3Cpath d='M65 16l15 16-21 5zM22 92q13-18 29 0q9 14-5 20q-17 6-24-20zM95 80h25v17H95z'/%3E%3C/g%3E%3C/svg%3E")}
html.fc-wa.skin-t .bubble{border:0;box-shadow:0 1px .5px rgba(11,20,26,.13)}html.fc-wa.skin-t .bubble.out{background:#d9fdd3}
html.fc-wa.skin-t .bubble.tail::before{display:block}html.fc-wa.skin-t .bubble.tail.in{border-top-left-radius:0}html.fc-wa.skin-t .bubble.tail.out{border-top-right-radius:0}
html.fc-wa.skin-t .bubble a{color:#027eb5}html.fc-wa.skin-t .quote{border-left-color:#06cf9c}html.fc-wa.skin-t .quote b{color:#008069}
html.fc-wa.skin-t .day span{border:0;border-radius:7.5px;font-weight:400;box-shadow:0 1px .5px rgba(11,20,26,.13)}
html.fc-wa.skin-t .composer{background:#f0f2f5;border-top:0}html.fc-wa.skin-t .input-wrap{border:0;border-radius:8px}html.fc-wa.skin-t .input-wrap:focus-within{box-shadow:none}
html.fc-wa.skin-t .composer-mode,html.fc-wa.skin-t .reply-preview{background:#f0f2f5}
html.fc-wa.skin-t .send{background:#00a884;border-radius:50%}html.fc-wa.skin-t .window-bar button{background:#00a884}
html.fc-wa.skin-t .empty-main{background:#f0f2f5;border-bottom-color:#25d366}
html.fc-wa #tvStrip{padding:7px 14px 8px}html.fc-wa #tvStrip .steps{display:none}
html.fc-wa #tvStrip .qa{margin-top:0}html.fc-wa #tvStrip .lv-hs{margin-top:7px}
.fc-q em{font-style:normal;font-size:10px;font-weight:600;color:#008069;background:#d9fdd3;border-radius:5px;padding:0 4px;white-space:nowrap}
.fc-q label{align-content:start}.fc-q input,.fc-q select{width:100%;box-sizing:border-box;color:#111b21}.fc-q input::placeholder{color:#a0aab0}.fc-q label>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}@media(max-width:1700px){html.fc-wa.tv4 .chat-top .hdr-pill .t,html.fc-wa.tv4 .chat-top .hdr-btn .t{display:none}}.fc-q [hidden]{display:none}.fc-q .acts{justify-content:space-between!important}`;

  // Folders mirror the list's own filter pills (same counts, same staff rules), so nothing is counted twice.
  function inboxPills(){
    return [...document.querySelectorAll('#filters .pill')].map(b=>{
      const m=/setFilter\('([^']+)'\)|applyView\((\d+)\)/.exec(b.getAttribute('onclick')||'');
      if(!m) return null;
      const n=b.querySelector('.n')?.textContent||'';
      return m[1]?{k:m[1],name:FOLDER_NAME[m[1]]||b.firstChild?.textContent||m[1],n,on:b.classList.contains('active')&&!tvFilter}
        :{view:+m[2],name:b.textContent,n:'',on:b.classList.contains('active')};
    }).filter(Boolean);
  }
  function paintFolders(){
    if(!isWide()) return;
    const app=document.getElementById('app'); if(!app) return;
    let f=document.getElementById('tvFolders');
    if(!f){
      f=document.createElement('nav'); f.id='tvFolders'; f.setAttribute('aria-label','Inbox folders');
      app.insertBefore(f,app.firstChild);
      f.addEventListener('click',ev=>{
        const b=ev.target.closest('button'); if(!b) return;
        if(b.dataset.menu!==undefined){ if(typeof toParent==='function') toParent('menu'); return; }
        if(b.dataset.rail!==undefined){ setRail(!railOn()); return; }
        if(b.dataset.k){ tvFilter=''; setFilterFn(); try{ if(customView) customView=null; }catch(_){} try{ setFilter(b.dataset.k); }catch(_){} }
        else if(b.dataset.view){ tvFilter=''; setFilterFn(); try{ applyView(+b.dataset.view); }catch(_){} }
        else if(b.dataset.s!==undefined){ tvFilter=tvFilter===b.dataset.s?'':b.dataset.s; setFilterFn(); try{ setFilter('all'); }catch(_){ try{ renderContacts(); }catch(__){} } }
        paintFolders(); paintRow();
      });
    }
    const ORDER=['all','mine','unassigned','unread','needs','pending','snoozed','resolved'], rank=k=>{ const i=ORDER.indexOf(k); return i<0?99:i; };
    const pills=inboxPills().sort((a,b)=>(a.k&&b.k)?rank(a.k)-rank(b.k):0), all=allLeads();
    let name='Travel chats'; try{ name=String(clientRecord?.business_name||'').trim()||clientRecord?.client_name||name; }catch(_){}
    // Counts that need someone get a filled badge; the rest stay quiet.
    const HOT={needs:'hot',unread:'hot',request:'hot',docs:'red',balance:'red',soon:'hot'};
    const fd=(attr,ic,t,n,on,hot)=>`<button type="button" class="fd${on?' on':''}" ${attr} title="${e(t)}${n!==''&&n!==undefined?' · '+e(n):''}"><span class="ic">${ic}</span><span class="t">${e(t)}</span><span class="n${hot&&+n>0?' '+hot:''}">${e(n)}</span></button>`;
    const group=g=>FILTERS.filter(x=>x[3]===g).map(([k,l,fn])=>fd(`data-s="${k}"`,IC[k]||IC[FC_IC[k]]||IC.view,l,all.filter(fn).length,tvFilter===k,HOT[k])).join('');
    f.innerHTML=`<div class="fh">${typeof embedded!=='undefined'&&embedded?`<button type="button" class="ib" data-menu title="Menu" aria-label="Menu">${IC.menu}</button>`:''}<b title="${e(name)}">${e(name)}</b><button type="button" class="ib rail" data-rail title="${railOn()?'Show folder names':'Collapse folders to icons'}" aria-label="${railOn()?'Show folder names':'Collapse folders to icons'}">${railOn()?IC.expand:IC.collapse}</button></div>`
      +pills.filter(p=>p.k).map(p=>fd(`data-k="${e(p.k)}"`,IC[p.k]||IC.all,p.name,p.n,p.on,HOT[p.k])).join('')
      +`<div class="sec">Sales pipeline</div>`+group('sales')
      +`<div class="sec">Operations</div>`+group('ops')
      +(pills.some(p=>p.view)?`<div class="sec">Saved filters</div>`+pills.filter(p=>p.view).map(p=>fd(`data-view="${p.view}"`,IC.view,p.name,'',p.on)).join(''):'');
  }
  function paintListHead(){
    if(!isWide()) return;
    const side=document.getElementById('sidebar'); if(!side) return;
    let h=document.getElementById('tvListHead');
    if(!h){
      h=document.createElement('div'); h.id='tvListHead';
      side.insertBefore(h,side.firstChild);
      h.addEventListener('click',ev=>{
        const b=ev.target.closest('button'); if(!b) return;
        const a=b.dataset.a;
        if(a==='human'||a==='bot'){ try{ setHandler(a); }catch(_){} }
        else if(a==='search'){ const on=!H.classList.contains('tv-search'); H.classList.toggle('tv-search',on); const q=document.getElementById('search'); if(on) q?.focus(); else if(q&&q.value){ q.value=''; try{ renderContacts(); }catch(_){} } }
        else if(a==='filter'){ try{ toggleFilterPanel(); }catch(_){} }
        else if(a==='trip'){ goParent('newTrip',{}); }
        else if(a==='refresh'){ try{ refreshAll(); }catch(_){} load(true); }
        paintListHead();
      });
    }
    let hf=''; try{ hf=handlerFilter; }catch(_){}
    const fl=!!document.querySelector('#fltCount:not(.hidden)');
    h.innerHTML=`${FC?'<b class="ttl">Chats</b>':''}<div class="seg" role="group" aria-label="Handled by"><button type="button" data-a="human" class="${hf==='human'?'on':''}">Human</button><button type="button" data-a="bot" class="${hf==='bot'?'on':''}">Bot</button></div><span class="sp"></span>
      <button type="button" class="ib${H.classList.contains('tv-search')?' on':''}" data-a="search" title="Search" aria-label="Search chats">${IC.search}</button>
      <button type="button" class="ib" data-a="trip" title="New trip" aria-label="New trip">${IC.plane}</button>
      <button type="button" class="ib" data-a="filter" title="Filters" aria-label="Filters">${IC.filter}${fl?'<i class="dot"></i>':''}</button>
      <button type="button" class="ib" data-a="refresh" title="Refresh" aria-label="Refresh">${IC.refresh}</button>`;
  }
  // A slim "bot is replying" line with Take over; gone once a person takes over (Chats' own bar shows then).
  function paintBotBar(){
    const l=typeof current!=='undefined'?current:null, top=document.querySelector('#main .chat-top');
    let b=document.getElementById('tvBotBar');
    let human=true; try{ human=!l||takenOver(l)||(typeof isPersonal==='function'&&isPersonal(l)); }catch(_){}
    if(!top||human){ b?.remove(); return; }
    if(!b){ b=document.createElement('div'); b.id='tvBotBar'; }
    if(b.previousElementSibling!==top) top.insertAdjacentElement('afterend',b);
    b.innerHTML=`${IC.bot}<span>The bot is replying</span><button type="button" title="Take over from the bot">Take over</button>`;
    b.querySelector('button').onclick=()=>{ try{ toggleHandover(); }catch(_){} };
    const s=document.getElementById('tvStrip'); if(s&&s.previousElementSibling!==b) b.insertAdjacentElement('afterend',s);
  }
  // ☰ in the reply box: the travel actions in one place.
  function paintComposerMenu(lead){
    const wrap=document.getElementById('inputWrap'); if(!wrap||document.getElementById('tvMenuBtn')) return;
    const btn=document.createElement('button');
    btn.type='button'; btn.id='tvMenuBtn'; btn.className='icon-btn'; btn.title='Travel actions'; btn.setAttribute('aria-label','Travel actions'); btn.innerHTML=IC.menu;
    wrap.insertBefore(btn,wrap.firstChild);
    btn.onclick=ev=>{
      ev.stopPropagation();
      const old=document.getElementById('tvMenu'); if(old){ old.remove(); return; }
      const m=document.createElement('div'); m.id='tvMenu'; m.setAttribute('role','menu');
      const items=[['tpl',IC.quoted,'Template message'],['itin',IC.spark,'AI itinerary / packages'],['trip',IC.plane,'New trip / quote'],['docs',IC.docs,'Request documents'],
        ['emoji',IC.smile,'Insert emoji'],['saved',IC.reply,'Insert saved reply'],['note',IC.note,'Internal note']];
      m.innerHTML=items.map(([k,i,t])=>`<button type="button" role="menuitem" data-m="${k}"><span>${i}</span>${t}</button>`).join('')
        +(isWide()?`<div class="sep"></div><button type="button" role="menuitemcheckbox" aria-checked="${autoOn()}" data-m="auto"><span>${IC.auto}</span>Auto-focus while typing<i class="sw${autoOn()?' on':''}"></i></button>`:'');
      (document.getElementById('composer')||wrap).appendChild(m);
      m.onclick=e2=>{
        const b=e2.target.closest('[data-m]'); if(!b) return; e2.stopPropagation(); m.remove();
        const k=b.dataset.m, cur=typeof current!=='undefined'&&current?current:lead;
        if(k==='tpl'){ try{ openTemplates(); }catch(_){} }
        else if(k==='itin') act('itin',cur,primary(cur));
        else if(k==='trip') act('new',cur,primary(cur));
        else if(k==='docs') act('docs',cur,primary(cur)||{destination:'trip'});
        else if(k==='emoji'){ try{ togglePanel('emojiPanel'); }catch(_){} }
        else if(k==='saved'){ const x=document.getElementById('msg'); if(x){ if(!x.value.startsWith('/')) x.value='/'+x.value; x.focus(); try{ onType(); }catch(_){} } }
        else if(k==='note'){ try{ setComposeMode('note'); }catch(_){} }
        else if(k==='auto'){ const on=!autoOn(); setPref('lv_tv_autofocus',on); if(!on) setTyping(false); try{ toast(on?'Auto-focus on — the side panels step aside while you type':'Auto-focus off'); }catch(_){} }
      };
      setTimeout(()=>document.addEventListener('click',function off(e3){ if(!m.contains(e3.target)){ m.remove(); document.removeEventListener('click',off); } }),0);
    };
  }
  // Customer column: a compact profile, the trip, every trip with payment progress, visa cases and
  // tags — above Chats' own details and the 🧳 Travellers panel.
  /* ── 📌 Enquiry status + follow-up, in the customer column. The same lead fields the dashboard's
     📌 Status Board uses (travel-status.js): TravelStatus, TravelFollowUpAt ("YYYY-MM-DD" or with
     "THH:MM"), TravelStatusAt / By, TravelStatusLog, TravelLostReason, and Stage for won / lost.
     A change here goes to the dashboard (toParent 'lead_patch' → chats.js) so the board updates at
     once; a change there comes back here ({source:'lv-dashboard', leadPatch}). ── */
  const BASE=[['new','New inquiry','🆕'],['first_call','First call done','📞'],['not_reachable','Not reachable','📵'],['quote_sent','Quote sent','📤'],
    ['follow_up_pending','Follow up pending','⏰'],['follow_up_done','Follow up done','✅'],['negotiating','Negotiating','🤝'],['docs_pending','Documents pending','📄'],
    ['payment_pending','Payment pending','💳'],['booking_closed','Booking closed','🎉'],['ticket_issued','Ticket / voucher issued','🎫'],['travelled','Travelled','🧳'],
    ['booking_not_done','Booking not done','❌'],['cancelled','Cancelled','🚫'],['lost','Lost','🥀']];
  const BASE_WON=['booking_closed','ticket_issued','travelled'], BASE_LOST=['booking_not_done','cancelled','lost'];
  const LOCKED=['new','first_call','not_reachable','follow_up_pending','booking_closed','booking_not_done','lost'];
  // The account's stages (flow_json.travelStages: renamed / reordered / hidden / added), as the board shows them.
  const isKmc=()=>{ try{ return clientRecord?.custom_dashboard==='kmc'; }catch(_){ return false; } };
  function stages(){
    const kmc=isKmc(), named=l=>kmc&&/^booking closed$/i.test(l)?'Confirmed':l;
    // KMC's automation stages are always there (server: chatsV2Board).
    const extra=xs=>{ if(kmc) for(const x of [{key:'c_qualified',label:'Qualified',icon:'✅'},{key:'c_no_response',label:'No Response',icon:'🔕'}]) if(!xs.some(s=>s.key===x.key)){ const at=xs.findIndex(s=>s.outcome!=='open'); xs.splice(at<0?xs.length:at,0,{...x,outcome:'open',hidden:false}); } return xs; };
    const base=BASE.map(([key,label,icon])=>({key,label:named(label),icon,outcome:BASE_WON.includes(key)?'won':BASE_LOST.includes(key)?'lost':'open',hidden:false}));
    let cfg=null; try{ const f=JSON.parse((typeof clientRecord!=='undefined'&&clientRecord?.flow_json)||'{}'); cfg=Array.isArray(f?.travelStages)?f.travelStages:null; }catch(_){}
    if(!cfg) return extra(base);
    const by=Object.fromEntries(base.map(b=>[b.key,b])), seen=new Set(), out=[];
    for(const c of cfg){ const key=String(c?.key||''); if(!key||seen.has(key)) continue;
      const label=String(c.label||'').trim().slice(0,40), icon=String(c.icon||'').trim().slice(0,4);
      if(by[key]) out.push({...by[key], label:named(label||by[key].label), icon:icon||by[key].icon, hidden:!LOCKED.includes(key)&&!!c.hidden});
      else if(/^c_[a-z0-9_]{1,40}$/.test(key)&&label) out.push({key,label,icon:icon||'📌',outcome:['won','lost'].includes(c.outcome)?c.outcome:'open',hidden:!!c.hidden});
      else continue;
      seen.add(key); }
    base.forEach(b=>{ if(!seen.has(b.key)) out.push(b); });
    return extra(out);
  }
  const stageWon=l=>l?.Stage==='won'||l?.Stage==='converted';
  function statusOf(l){
    const all=stages(), k=all.some(s=>s.key===l?.TravelStatus)?l.TravelStatus:'';
    const o=k?all.find(s=>s.key===k).outcome:'';
    if(stageWon(l)&&o!=='won') return 'booking_closed';
    if(l?.Stage==='lost'&&o!=='lost') return isKmc()?'lost':'booking_not_done';
    if(k) return k;
    try{ if(parseCallLog(l.CallLog).length) return 'first_call'; }catch(_){}
    return 'new';
  }
  const LOST_REASONS=['Price too high','Dates didn\'t work','Booked with a competitor','No response','Changed plans','Visa issue'];
  const fuParts=v=>{ const s=String(v||''); return {d:s.slice(0,10), t:(/T(\d{2}:\d{2})/.exec(s)||[])[1]||''}; };
  function statusBox(l){
    const all=stages(), cur=statusOf(l), vis=all.filter(s=>!s.hidden||s.key===cur), fu=fuParts(l.TravelFollowUpAt);
    const grp=(t,o)=>{ const xs=vis.filter(s=>s.outcome===o); return xs.length?`<optgroup label="${t}">${xs.map(s=>`<option value="${e(s.key)}"${s.key===cur?' selected':''}>${e(s.icon+' '+s.label)}</option>`).join('')}</optgroup>`:''; };
    const curS=all.find(s=>s.key===cur);
    const fuDue=cur==='follow_up_pending'&&fu.d?(fu.d<today()?' · overdue':fu.d===today()?' · today':''):'';
    return `<div class="tv-sec"><h4>Status</h4>${l.TravelStatusAt?`<small style="color:var(--muted);font-size:11px">${e(short(day(l.TravelStatusAt)))}</small>`:''}</div>
      <div class="tv-lst" data-cur="${e(cur)}"><select aria-label="Enquiry status">${grp('In progress','open')}${grp('Won','won')}${grp('Lost','lost')}</select>
        <span class="tv-st-x" style="display:contents">${cur==='follow_up_pending'?fuInputs(fu):''}${curS?.outcome==='lost'&&l.TravelLostReason?`<small>Reason: ${e(l.TravelLostReason)}</small>`:''}</span>
        ${cur==='follow_up_pending'&&fu.d?`<small>⏰ Follow up ${e(short(fu.d))}${fu.t?' '+e(fu.t):''}${fuDue}</small>`:''}</div>`;
  }
  const fuInputs=fu=>`<input type="date" class="tv-fu-d" aria-label="Follow-up date" value="${e(fu.d||addDays(today(),1))}"><input type="time" class="tv-fu-t" aria-label="Follow-up time" value="${e(fu.t)}"><button type="button" data-c="st-save">Save</button>`;
  // Picking Follow up pending asks for the date (and time); a lost stage asks why; others save at once.
  function statusPicked(l,sel){
    const key=sel.value, s=stages().find(x=>x.key===key), x=sel.closest('.tv-lst')?.querySelector('.tv-st-x');
    if(!s||!x) return;
    if(key==='follow_up_pending'){ x.innerHTML=fuInputs(fuParts(l.TravelFollowUpAt)); x.querySelector('input')?.focus(); return; }
    if(s.outcome==='lost'){ x.innerHTML=`<select class="tv-why" aria-label="Why was it lost?"><option value="">Why was it lost? (optional)</option>${LOST_REASONS.map(r=>`<option>${e(r)}</option>`).join('')}</select><button type="button" data-c="st-save">Save</button>`; return; }
    x.innerHTML=''; saveStatus(l,sel);
  }
  let colsReady=null;
  function ensureCols(){
    if(colsReady) return colsReady;
    const meta=`${WORKER}/nocodb/api/v2/meta/tables/${LEADS_TABLE}`;
    colsReady=apiJson(meta).then(info=>{
      const have=new Set((info?.columns||[]).map(c=>c.title));
      const need=[['TravelStatus'],['TravelFollowUpAt'],['TravelStatusAt'],['TravelStatusBy'],['TravelStatusLog','LongText'],['TravelLostReason']].filter(([n])=>!have.has(n));
      return Promise.all(need.map(([n,u])=>apiJson(meta+'/columns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({column_name:n,title:n,uidt:u||'SingleLineText'})}).catch(()=>{})));
    }).catch(()=>{ colsReady=null; });
    return colsReady;
  }
  async function saveStatus(l,el){
    const box=el.closest('.tv-lst'), key=box?.querySelector('select')?.value;
    const s=stages().find(x=>x.key===key); if(!s) return;
    const now=new Date().toISOString(), from=statusOf(l);
    const patch={TravelStatus:key, TravelStatusAt:now, TravelStatusBy:(typeof meEmail!=='undefined'&&meEmail)||''};
    if(key==='follow_up_pending'){
      const d=box.querySelector('.tv-fu-d')?.value||addDays(today(),1), t=box.querySelector('.tv-fu-t')?.value||'';
      patch.TravelFollowUpAt=d+(/^\d{2}:\d{2}$/.test(t)?'T'+t:'');
    }
    if(s.outcome==='lost') patch.TravelLostReason=String(box.querySelector('.tv-why')?.value||'').slice(0,120);
    // Won / lost moves the pipeline Stage too, and an open status reopens a won / lost lead.
    if(s.outcome==='won'&&!stageWon(l)) patch.Stage='won';
    else if(s.outcome==='lost'&&l.Stage!=='lost') patch.Stage='lost';
    else if(s.outcome==='open'&&(stageWon(l)||l.Stage==='lost')) patch.Stage='new';
    if(key!==l.TravelStatus){
      let log=[]; try{ const v=typeof l.TravelStatusLog==='string'?JSON.parse(l.TravelStatusLog||'[]'):l.TravelStatusLog; log=Array.isArray(v)?v:[]; }catch(_){}
      const entry={at:now, by:patch.TravelStatusBy, from, to:key};
      if(patch.TravelFollowUpAt) entry.fu=patch.TravelFollowUpAt;
      if(patch.TravelLostReason) entry.reason=patch.TravelLostReason;
      patch.TravelStatusLog=JSON.stringify([entry,...log].slice(0,200));
    }
    const before={}; Object.keys(patch).forEach(k=>{ before[k]=l[k]; });
    el.disabled=true;
    try{
      await ensureCols();
      await patchLead(l,patch);
      if(typeof embedded!=='undefined'&&embedded&&typeof toParent==='function') toParent('lead_patch',{leadId:l.Id, patch});
      try{ toast(`${s.icon} ${s.label}${patch.TravelFollowUpAt?' · '+short(patch.TravelFollowUpAt.slice(0,10))+(patch.TravelFollowUpAt.slice(11)?' '+patch.TravelFollowUpAt.slice(11):''):''}`); }catch(_){}
    }catch(err){
      Object.assign(l,before);
      try{ toast('Could not save status — '+(err?.message||err)); }catch(_){}
    }
    paintInfoExtras();
  }
  // The dashboard saved a status / follow-up for a lead (📌 Status Board, Pipeline…): show it here too.
  window.addEventListener('message',ev=>{
    const d=ev.data;
    if(ev.source!==window.parent||d?.source!=='lv-dashboard'||!d.leadPatch) return;
    const {leadId,patch}=d.leadPatch||{}; if(!leadId||!patch||typeof patch!=='object') return;
    try{ const L=leads.find(x=>String(x.Id)===String(leadId)); if(L) Object.assign(L,patch);
      if(typeof current!=='undefined'&&current&&String(current.Id)===String(leadId)){ if(current!==L) Object.assign(current,patch); paintInfoExtras(); } }catch(_){}
  });

  /* ── 📤 Quote from the Inbox: a short form under Trip. Save files it as a Quoted trip (the same
     ta_bookings row the Trips screen shows), marks the enquiry Quote sent, and puts the quote in the
     reply box — nothing goes to the customer until the agent presses Send, like every quick reply. ── */
  let quoteOpen='';
  const curOf=b=>String(b?.currency||(typeof clientRecord!=='undefined'&&clientRecord?.currency)||'INR').toUpperCase().slice(0,3)||'INR';
  function quoteForm(l,b){
    const d=b?dest(b):'', dp=b?dep(b):'', n=b?pax(b)||'':'';
    return `<div class="tv-q" role="group" aria-label="New quote">
      <label class="w">Package / destination<input class="q-dest" value="${e(d)}" placeholder="e.g. Kashmir 5N/6D" maxlength="120"></label>
      <label>Travel date<input class="q-dep" type="date" value="${e(isDay(dp)?dp:'')}"></label>
      <label>Travellers<input class="q-pax" type="number" min="1" max="99" value="${e(n)}"></label>
      <label>Price (total)<input class="q-price" type="number" min="0" step="1" value="${b&&price(b)?e(price(b)):''}"></label>
      <label>Currency<input class="q-cur" value="${e(curOf(b))}" maxlength="3"></label>
      <label class="w">Includes<textarea class="q-inc" rows="2" maxlength="600" placeholder="Hotels, transfers, sightseeing, meals…"></textarea></label>
      <label>Valid till<input class="q-valid" type="date" value="${e(addDays(today(),3))}"></label>
      <label>Advance to book<input class="q-adv" type="number" min="0" step="1" placeholder="optional"></label>
      <div class="err" aria-live="polite"></div>
      <div class="acts"><button type="button" class="ghost" data-c="q-cancel">Cancel</button><button type="button" data-c="q-save">Save &amp; put in reply</button></div></div>`;
  }
  // Files the quote as a Quoted trip → false when the account has no Trips table.
  async function fileQuote(l,q){
    const nm=(typeof who==='function'?who(l):l.Name)||l.Name||'';
    const note=[`Quote sent from the Inbox${q.valid?' · valid till '+q.valid:''}`, q.inc?'Includes: '+q.inc:'', q.adv?`Advance to book: ${q.cur} ${q.adv}`:''].filter(Boolean).join('\n');
    const row={client_name:nm||String(l.Phone||''), client_phone:String(l.Phone||''), package_name:q.dest, destination:q.dest, departure_date:q.dep||null, pax:q.pax||1,
      adults:q.pax||'', currency:q.cur, sell_price:q.price, deposit:0, status:'quoted', status_changed_at:new Date().toISOString(), created_at:today(), lead_id:String(l.Id), source:'whatsapp_chat', notes:note, client_id:String(clientId)};
    const ids=tableIds();
    let saved=false;
    if(ids.bookings){
      const url=`${WORKER}/nocodb/api/v2/tables/${encodeURIComponent(ids.bookings)}/records`, post=body=>apiJson(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      try{ await post(row); saved=true; }
      catch(_){ // an account whose Trips table predates the newer columns: the core fields only
        const core={}; for(const k of ['client_name','client_phone','package_name','departure_date','pax','currency','sell_price','deposit','status','notes','client_id']) core[k]=row[k];
        try{ await post(core); saved=true; }catch(e2){ throw new Error('Could not save the quote to Trips — '+(e2?.message||e2)); }
      }
    }
    return saved;
  }
  function quoteText(l,q){
    const when=isDay(q.dep)?short(q.dep):'';
    const money2=n=>money(n,q.cur);
    return [`Hi ${first(l)} 😊 Here is your quote:`, `✈️ *${q.dest}*${when?' · '+when:''}${q.pax?` · ${q.pax} traveller${q.pax===1?'':'s'}`:''}`,
      `💰 Total: *${money2(q.price)}*${q.pax>1?` (${money2(Math.round(q.price/q.pax))} per person)`:''}`, q.inc?`✅ Includes: ${q.inc}`:'',
      q.adv?`To confirm, an advance of ${money2(q.adv)} is needed.`:'', q.valid?`This price is valid till ${short(q.valid)||q.valid}.`:'', 'Shall I go ahead and book it for you?'].filter(Boolean).join('\n');
  }
  async function quoteStage(l){
    // The enquiry moves to Quote sent (unless it is already further along: won / lost stay).
    const curKey=statusOf(l), st=stages().find(x=>x.key===curKey);
    if(st?.outcome==='open'&&['new','first_call','not_reachable','follow_up_pending','follow_up_done'].includes(curKey)&&stages().some(x=>x.key==='quote_sent')){
      const fake=document.createElement('div'); fake.className='tv-lst'; fake.innerHTML='<select><option value="quote_sent" selected></option></select><button></button>';
      await saveStatus(l,fake.querySelector('button'));
    }
  }
  const authHdr=()=>{ const h={...headers({})}; delete h['Content-Type']; return h; };
  // 🏔️ KMC's quotation sheet (kmc-quote.js) starts from the customer's trip here, and refreshes Trips after.
  window.lvKmcQuoteStart=l=>{ const b=primary(l); return b?{dest:dest(b),dep:isDay(dep(b))?dep(b):'',pax:pax(b)||1,price:price(b)||'',cur:curOf(b)}:{cur:curOf(null)}; };
  window.lvTripsReload=()=>load(true);
  async function saveQuote(l,b,btn){
    const f=btn.closest('.tv-q'), v=c=>String(f.querySelector(c)?.value||'').trim(), err=f.querySelector('.err');
    const q={dest:v('.q-dest'), dep:v('.q-dep'), pax:parseInt(v('.q-pax'))||0, price:Math.round(num(v('.q-price'))), cur:(v('.q-cur')||'INR').toUpperCase(), inc:v('.q-inc'), valid:v('.q-valid'), adv:Math.round(num(v('.q-adv')))};
    if(!q.dest){ err.textContent='Add the package or destination.'; return; }
    if(!(q.price>0)){ err.textContent='Add the price.'; return; }
    btn.disabled=true; err.textContent='';
    let saved; try{ saved=await fileQuote(l,q); }catch(x){ err.textContent=x.message; btn.disabled=false; return; }
    fill(quoteText(l,q)); quoteOpen='';
    await quoteStage(l);
    if(saved){ load(true); try{ toast('📤 Quote saved to Trips — check it and press Send'); }catch(_){} }
    else { paintInfoExtras(); try{ toast('Quote is in the reply box (Trips is not set up, so it was not filed)'); }catch(_){} }
  }
  /* ── 💰 Accounts: this customer's money as the finance module (Trip Accounts) has it — package value,
     paid and balance per trip, each receipt, and + Payment, which records a receipt in the books (a
     departure booking's payment goes through Packages Pro, which posts it to the books itself) and
     puts the receipt in the reply box. Nothing goes to the customer until the agent presses Send. ── */
  const acc={}; let accForm='';
  const accBusy=new Set();
  const accUrl=p=>`${WORKER}${p}`;
  const accPost=(p,body)=>apiJson(accUrl(p),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  function accLoad(l,force){
    const id=String(l.Id), a=acc[id];
    if(!force&&a&&(a.off||Date.now()-a.at<60000)) return;
    if(accBusy.has(id)) return; accBusy.add(id);
    accFetch(l)
      .catch(err=>{ acc[id]=err?.status===403&&/Travel Agency/.test(err.message)?{at:Date.now(), off:true}:{at:Date.now()-50000, err:err?.message||'Could not load accounts'}; })
      .finally(()=>{ accBusy.delete(id); accPaint(l); });
  }
  function accFetch(l){
    const ids=leadTrips(l).map(b=>b.Id).filter(Boolean).slice(0,50).join(',');
    return apiJson(accUrl(`/travel-acc/lead?phone=${encodeURIComponent(String(l.Phone||''))}&trips=${encodeURIComponent(ids)}`))
      .then(d=>{ acc[String(l.Id)]={at:Date.now(), d}; return d; });
  }
  function accPaint(l){
    if(typeof current==='undefined'||!current||String(current.Id)!==String(l.Id)) return;
    const el=document.querySelector('#infoPanel .tv-acc'); if(el&&!el.contains(document.activeElement)){ const keep=openForms(el); el.innerHTML=accHtml(l); keep(el); }
  }
  function accHtml(l){
    const a=acc[String(l.Id)];
    if(a?.off) return '';
    const head=`<div class="tv-sec"><h4>💰 Accounts</h4><a data-c="acc-open">Open accounts</a></div>`;
    if(!a) return head+'<div class="tv-none">Loading…</div>';
    if(a.err) return head+`<div class="tv-none">${e(a.err)} · <a data-c="acc-retry" style="cursor:pointer;color:var(--wa-dark)">Retry</a></div>`;
    const d=a.d, cur=d.currency, T=d.totals;
    if(!d.trips?.length) return head+'<div class="tv-none">No trips with money yet.</div>';
    const fmtD=x=>isDay(x)?short(x):'';
    const trips=d.trips.slice(0,5).map(t=>{
      const c=t.currency||cur, open=accForm===String(t.trip_id), canPay=d.can.receipts&&!t.cancelled&&!t.closed&&(t.balance>0||!(t.value>0));
      const canInv=d.can.sale_lines&&!t.cancelled&&!t.packages_pro&&t.value>0;
      const rc=t.receipts.slice(0,4).map(r=>`<div class="tv-rc${r.status==='posted'?'':' x'}"><span>${e(r.no)} · ${e(fmtD(r.date)||r.date)} · ${e(r.method)}${r.status==='pending'?' · waiting for approval':''}</span>
          <span class="num"><b style="color:var(--ink)">${r.kind==='refund'?'−':''}${e(money(r.amount,c))}</b>${r.status==='posted'&&r.kind==='receipt'?` <a data-c="acc-rc" data-trip="${t.trip_id}" data-rc="${r.id}" title="Put this receipt in the reply">🧾</a>`:''}</span></div>`).join('');
      return `<div class="tv-acc-t" data-trip="${t.trip_id}"><div class="r"><b>${e(t.package||'Trip')}</b><span>${e(fmtD(t.depart_date))}</span></div>
        <div class="r"><span>Value <b class="num" style="color:var(--ink)">${e(money(t.value,c))}</b></span><span>Paid <b class="num" style="color:var(--ink)">${e(money(t.paid,c))}</b></span>
          <span>${t.cancelled?'Cancelled':t.balance>0?`Due <b class="num" style="color:#B45309">${e(money(t.balance,c))}</b>`:'Fully paid ✓'}</span></div>
        ${t.value>0?`<div class="tv-bar"><i style="width:${Math.min(100,Math.round(t.paid/t.value*100))}%"></i></div>`:''}
        ${t.from_quote?`<div class="tv-acc-n" title="${t.paid>0?'The paid amount is the one typed on the trip':''}">From the quote · not in the books yet</div>`:''}
        ${rc}
        <div class="acts">${canPay&&!open?`<a data-c="acc-pay" data-trip="${t.trip_id}">＋ Payment</a>`:''}${canInv?`<a data-c="acc-inv" data-trip="${t.trip_id}" title="Send the invoice link to the customer on WhatsApp">🧾 ${t.invoice_no?'Invoice '+e(t.invoice_no):'Invoice'}</a>`:''}<a data-c="acc-open" data-trip="${t.trip_id}">Open in accounts</a>${t.packages_pro?`<span style="color:var(--muted)">${e(t.packages_pro.ref)}</span>`:''}</div>
        ${open?accForm2(t,d):''}</div>`;
    }).join('');
    return head+`<div class="tv-acc-tot"><div><span>Package value</span><b>${e(money(T.value,cur))}</b></div><div><span>Paid</span><b>${e(money(T.paid,cur))}</b></div><div><span>Balance</span><b style="color:${T.balance>0?'#B45309':'#166534'}">${e(money(T.balance,cur))}</b></div></div>`+trips;
  }
  function accForm2(t,d){
    return `<div class="tv-q" role="group" aria-label="Record a payment">
      <label>Amount<input class="a-amt" type="number" min="0" step="0.01" value="${t.balance>0?e(t.balance):''}"></label>
      <label>Date<input class="a-date" type="date" value="${e(d.today||today())}" max="${e(d.today||today())}"></label>
      <label>Method<select class="a-mtd">${(d.methods||['Cash']).map(m=>`<option>${e(m)}</option>`).join('')}</select></label>
      <label>Reference<input class="a-ref" maxlength="60" placeholder="UTR / cheque no."></label>
      ${t.from_quote&&t.paid>0?`<div class="w" style="font-size:11px;color:var(--muted)">The trip shows ${e(money(t.paid,t.currency||d.currency))} paid, but that isn't in the books — record it here too if it was received.</div>`:''}
      <div class="err" aria-live="polite"></div>
      <div class="acts"><button type="button" class="ghost" data-c="acc-cancel">Cancel</button><button type="button" data-c="acc-save" data-trip="${t.trip_id}">Save &amp; put receipt in reply</button></div></div>`;
  }
  function accReceiptText(l,t,r,d){
    const c=t.currency||d.currency, agency=(()=>{ try{ return clientRecord?.client_name||clientRecord?.business_name||''; }catch(_){ return ''; } })();
    return [`🧾 *Payment receipt ${r.no}*`, `Hi ${first(l)}, we have received *${money(r.amount,c)}* with thanks (${r.method}${r.ref?' · ref '+r.ref:''}) on ${short(r.date)||r.date}.`,
      `For: ${t.package||'your trip'}${isDay(t.depart_date)?' · '+short(t.depart_date):''}`,
      `Paid so far ${money(t.paid,c)} of ${money(t.value,c)} · ${t.balance>0?`*Balance ${money(t.balance,c)}*`:'*Fully paid* ✅'}`, agency?`— ${agency}`:''].filter(Boolean).join('\n');
  }
  async function accClick(l,c){
    const id=String(l.Id), d=acc[id]?.d, tid=Number(c.dataset.trip)||0, t=d?.trips.find(x=>x.trip_id===tid);
    const k=c.dataset.c;
    if(k==='acc-retry'){ accLoad(l,true); return; }
    if(k==='acc-open'){ goParent('openAccounts',{tripId:tid||''}); return; }
    if(k==='acc-pay'){ accForm=String(tid); accPaintForce(l); document.querySelector('#infoPanel .tv-acc .a-amt')?.focus(); return; }
    if(k==='acc-cancel'){ accForm=''; accPaintForce(l); return; }
    if(k==='acc-rc'&&t){ const r=t.receipts.find(x=>String(x.id)===c.dataset.rc); if(r) fill(accReceiptText(l,t,r,d)); return; }
    if(k==='acc-save'&&t) accSave(l,t,d,c);
    if(k==='acc-inv'&&t) accInvoice(l,t,c);
  }
  /* 🧾 Invoice from the Inbox: the same route as Trip Accounts' "📲 Invoice on WhatsApp" — it numbers the
     invoice (once) and sends the customer the private invoice link (approved template, or a normal
     message inside the 24-hour window). When it can't send, the message goes into the reply box. */
  async function accInvoice(l,t,btn){
    if(btn.dataset.busy) return; btn.dataset.busy='1'; const was=btn.textContent; btn.textContent='🧾 Sending…';
    try{
      if(!t.recorded) await accPost('/travel-acc/trip/from-quote',{id:t.trip_id}).catch(x=>{ if(x?.status!==409) throw x; });
      // KMC: the message and the invoice PDF go together, after a look at both.
      if(isKmc()){
        const inv=await accPost('/travel-acc/trip/invoice',{id:t.trip_id}), d=acc[String(l.Id)]?.d||{}, cur=t.currency||d.currency, url=WORKER+'/travel-acc/trip/document', doc={id:t.trip_id,kind:'invoice'};
        btn.textContent=was; delete btn.dataset.busy;
        KmcDocs.sheet({title:`Send invoice ${inv.invoice_no}`,name:(typeof who==='function'?who(l):l.Name)||'',phone:l.Phone,file:`Invoice-${inv.invoice_no}.pdf`,
          message:`Hi ${first(l)}, here is invoice ${inv.invoice_no} for ${t.package||'your trip'}. Total ${money(t.value,cur)}, paid ${money(t.paid,cur)}, balance ${money(t.balance,cur)}. Thank you!`,
          preview:()=>KmcDocs.send(url,authHdr(),{...doc,preview:true},true), send:({message})=>KmcDocs.send(url,authHdr(),{...doc,message}),
          done:r=>{ toast(`Invoice ${inv.invoice_no} ${KmcDocs.sentNote(r)}`); accFetch(l).then(()=>accPaintForce(l)).catch(()=>{}); }});
        return;
      }
      const r=await accPost('/travel-acc/trip/invoice/whatsapp',{id:t.trip_id});
      if(r.ok){ try{ toast(`🧾 Invoice ${r.invoice_no} sent on WhatsApp${r.via==='template'?' (template)':''}`); }catch(_){} }
      else{ if(r.text) fill(r.text); try{ toast('🧾 Invoice '+(r.invoice_no||'')+' is in the reply box'+(r.note?' — '+r.note:'')); }catch(_){} }
      await accFetch(l).catch(()=>{}); accPaintForce(l);
    }catch(x){ btn.textContent=was; delete btn.dataset.busy; try{ toast('Could not send the invoice — '+(x?.message||x)); }catch(_){} }
  }
  function accPaintForce(l){ const el=document.querySelector('#infoPanel .tv-acc'); if(el) el.innerHTML=accHtml(l); }
  async function accSave(l,t,d,btn){
    const f=btn.closest('.tv-q'), v=s=>String(f.querySelector(s)?.value||'').trim(), err=f.querySelector('.err');
    const amount=Math.round(num(v('.a-amt'))*100)/100, date=v('.a-date')||today(), method=v('.a-mtd')||'Cash', ref=v('.a-ref');
    if(!(amount>0)){ err.textContent='Enter the amount received.'; return; }
    if(!t.recorded&&!(t.value>0)&&!t.packages_pro){ err.textContent='Add the price on the trip first (Open trip).'; return; }
    btn.disabled=true; err.textContent='';
    try{
      let text='', pending='';
      if(t.packages_pro){
        // A departure booking: Packages Pro keeps its own ledger and receipt, and posts it to the books.
        const r=await accPost('/packages-pro/payments',{booking_id:t.packages_pro.booking_id, amount, method, paid_on:date, ref});
        const rc=await accPost('/packages-pro/receipt/send',{payment_id:r.payment.id}).catch(()=>null);
        text=rc?.text||''; load(true);
      }else{
        if(!t.recorded) await accPost('/travel-acc/trip/from-quote',{id:t.trip_id}).catch(x=>{ if(x?.status!==409) throw x; });
        const r=await accPost('/travel-acc/money',{kind:'receipt', trip_id:t.trip_id, amount, method, date, ref});
        if(r.status==='pending') pending=r.message||'Sent to a manager for approval.';
        text=`__tf:${r.no}`;
      }
      accForm='';
      const nd=await accFetch(l).catch(()=>d), nt=nd.trips.find(x=>x.trip_id===t.trip_id)||t;
      if(text.startsWith('__tf:')){ const r=nt.receipts.find(x=>x.no===text.slice(5)); text=r&&r.status==='posted'?accReceiptText(l,nt,r,nd):''; accTripDeposit(nt); }
      accPaintForce(l);
      if(text) fill(text);
      try{ toast(pending?'💰 '+pending:'💰 Payment saved to accounts — check the receipt and press Send'); }catch(_){}
    }catch(x){ err.textContent=x?.message||'Could not save the payment.'; btn.disabled=false; }
  }
  // The trip row (Trips) shows the same paid amount as the books, so Trips & payments above agrees.
  function accTripDeposit(t){
    const ids=tableIds(); if(!ids.bookings||!(t.trip_id>0)) return;
    apiJson(`${WORKER}/nocodb/api/v2/tables/${encodeURIComponent(ids.bookings)}/records`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({Id:t.trip_id, deposit:t.paid})})
      .then(()=>load(true)).catch(()=>{});
  }
  /* ── ↪ Transfer the chat to another WhatsApp number (worker /chat/transfer, chat-transfer.js): that
     number gets an alert with the customer's details and a wa.me link; the customer's message (the
     new contact) goes into the reply box for the agent to send; optionally the lead is assigned to
     that teammate and the bot stops for this customer. ── */
  let trOpen='';
  function teamPhones(){
    let raw={}; try{ raw=JSON.parse((typeof clientRecord!=='undefined'&&clientRecord?.team_whatsapp)||'{}')||{}; }catch(_){}
    let list=[]; try{ list=agentsList(); }catch(_){}
    const names=Object.fromEntries(list.map(a=>[String(a.email||'').toLowerCase(),a.name]));
    return Object.entries(raw).map(([em,ph])=>({email:String(em).trim().toLowerCase(), phone:String(ph||'').replace(/\D/g,''), name:names[String(em).trim().toLowerCase()]||String(em).split('@')[0]}))
      .filter(x=>x.email&&x.phone.length>=8);
  }
  function transferForm(l){
    const team=teamPhones();
    return `<div class="tv-q tv-tr" role="group" aria-label="Transfer this chat">
      ${team.length?`<label class="w">Transfer to<select class="t-who"><option value="">Another number…</option>${team.map(t=>`<option value="${e(t.email)}" data-ph="${e(t.phone)}" data-nm="${e(t.name)}">${e(t.name)} · +${e(t.phone)}</option>`).join('')}</select></label>`:''}
      <label>Name<input class="t-name" maxlength="60" placeholder="e.g. Rahul"></label>
      <label>WhatsApp number<input class="t-ph" inputmode="tel" maxlength="20" placeholder="+91 98xxx xxxxx"></label>
      <label class="w">Note for them<textarea class="t-note" rows="2" maxlength="600" placeholder="What the customer needs, what was promised…"></textarea></label>
      ${team.length?`<label class="w" style="display:flex;gap:6px;align-items:center"><input type="checkbox" class="t-assign" checked style="width:auto"> Assign the lead to them</label>`:''}
      <label class="w" style="display:flex;gap:6px;align-items:center"><input type="checkbox" class="t-stop" checked style="width:auto"> Stop the bot for this customer</label>
      <div class="err" aria-live="polite"></div>
      <div class="acts"><button type="button" class="ghost" data-c="tr-cancel">Cancel</button><button type="button" data-c="tr-save">Transfer &amp; put message in reply</button></div></div>`;
  }
  function transferPicked(sel){
    const f=sel.closest('.tv-tr'), o=sel.selectedOptions[0];
    if(!f||!o) return;
    f.querySelector('.t-name').value=o.dataset.nm||''; f.querySelector('.t-ph').value=o.dataset.ph?'+'+o.dataset.ph:'';
  }
  async function saveTransfer(l,btn){
    const f=btn.closest('.tv-tr'), v=c=>String(f.querySelector(c)?.value||'').trim(), err=f.querySelector('.err');
    const ph=v('.t-ph').replace(/[^\d+]/g,''), email=v('.t-who');
    if(ph.replace(/\D/g,'').length<8){ err.textContent='Enter the WhatsApp number with its country code.'; return; }
    const curS=stages().find(x=>x.key===statusOf(l));
    btn.disabled=true; err.textContent='';
    try{
      const r=await apiJson(`${WORKER}/chat/transfer`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lead_id:l.Id, to_phone:ph, to_name:v('.t-name'), note:v('.t-note'),
        takeover:!!f.querySelector('.t-stop')?.checked, status_label:curS?curS.label:''})});
      Object.assign(l,r.lead||{});
      trOpen='';
      if(r.customer_text) fill(r.customer_text);
      if(email&&f.querySelector('.t-assign')?.checked){ try{ await assignTo(email); }catch(_){} }
      try{ updateHandoverBar(); }catch(_){}
      try{ renderContacts(); }catch(_){}
      paintInfoExtras();
      try{ toast(r.alert_sent?`↪ ${r.to} has been alerted — check the customer's message and press Send`:`↪ Transferred, but ${r.to} was not alerted: ${r.alert_detail}`); }catch(_){}
    }catch(x){ err.textContent=x?.message||'Could not transfer.'; btn.disabled=false; }
  }
  // The panel repaints whenever trips, accounts or the chat list refresh. A form someone has started
  // typing in (quote, transfer, payment) is carried over as it is, with the cursor, never blanked.
  const formKey=f=>f.classList.contains('fc-q')?'enquiry':f.classList.contains('tv-tr')?'transfer':'pay'+(f.querySelector('[data-c="acc-save"]')?.dataset.trip||'')+(f.querySelector('[data-c="q-save"]')?'quote':'');
  function openForms(root){
    const at=document.activeElement, was=new Map([...(root?.querySelectorAll('.tv-q')||[])].map(f=>[formKey(f),{f, dirty:!!f.dataset.dirty, at:f.contains(at)?at:null}]));
    return now=>now.querySelectorAll('.tv-q').forEach(n=>{
      const o=was.get(formKey(n)); if(!o) return;
      if(o.dirty) n.replaceWith(o.f);
      if(o.at) (o.dirty?o.at:o.at.dataset.f?n.querySelector(`[data-f="${o.at.dataset.f}"]`):n.querySelector('.'+(o.at.classList[0]||'none')))?.focus({preventScroll:true});
    });
  }
  let extraBox=null;
  function paintInfoExtras(){
    const p=document.getElementById('infoPanel'), l=typeof current!=='undefined'?current:null;
    if(!p||!l||p.classList.contains('hidden')) return;
    const keep=openForms(extraBox?.dataset.lead===String(l.Id)?extraBox:null);
    p.querySelector('.tv-extra')?.remove();
    const list=leadTrips(l), b=primary(l), cs=leadCases(l), nm=(typeof who==='function'?who(l):l.Name)||'Customer';
    let ig=false; try{ ig=isIg(l); }catch(_){}
    const ini=(typeof initials==='function'?initials(l):nm.charAt(0))||'?';
    let tags=[]; try{ tags=labelsOf(l); }catch(_){}
    const kv=(k,v)=>v?`<span>${e(k)}</span><b title="${e(v)}">${e(v)}</b>`:'';
    const tripBox=b?`<div class="tv-kv">${kv('Destination',dest(b))}${kv('Dates',[short(dep(b)),short(ret(b))].filter(Boolean).join(' – ')||String(b.travel_month||''))}
        ${kv('Travellers',num(b.adults)?`${num(b.adults)} adult${num(b.adults)===1?'':'s'}${num(b.children)?` + ${num(b.children)} child${num(b.children)===1?'':'ren'}`:''}`:pax(b)?pax(b)+' pax':'')}
        ${kv('From',b.departure_city)}${kv('Service',b.service)}${kv('Status',(ST[st(b)]||[st(b)])[0])}</div>`
      :'<div class="tv-none">No trip yet — ask for destination, dates and travellers.</div>';
    const [avb,avf]=avColor(l);
    const html=`<div class="tv-prof"><div class="av" style="background:${avb};color:${avf}">${e(iniOf(l)||ini)}</div><div><b title="${e(nm)}">${e(nameOf(l))}</b><small>${e(ig?'Instagram':(l.Phone?'+'+String(l.Phone).replace(/^\+/,''):'WhatsApp'))}</small></div></div>
      ${FC?fcBox(l):''}
      <div class="tv-sec tv-conv-h"><h4>Conversation</h4><a data-c="transfer" title="Move this chat to another WhatsApp number">↪ Transfer</a></div>${trOpen===String(l.Id)?transferForm(l):''}${l.TransferredTo?`<div class="tv-none" style="padding-top:0">↪ Transferred to ${e(l.TransferredTo)}${l.TransferredAt?' · '+e(short(day(l.TransferredAt))):''}</div>`:''}<div class="tv-conv"></div>
      ${FC?'':statusBox(l)}
      <div class="tv-sec"><h4>Trip</h4><span><a data-c="quote">＋ Quote</a> · <a data-c="new">＋ New trip</a></span></div>${quoteOpen===String(l.Id)?quoteForm(l,b):''}${tripBox}
      <div class="tv-sec"><h4>Trips &amp; payments (${list.length})</h4></div>
      ${list.length?list.slice(0,5).map(x=>{ const [lbl,cls]=ST[st(x)]||[st(x),'warn'], pr=price(x), pd=paid(x);
        return `<button type="button" class="tv-trip" data-t="${e(x.Id)}"><div class="r"><b>${e(dest(x))}</b><span class="lbl tv ${cls}">${e(lbl)}</span></div>
          <div class="r"><span>${e(short(dep(x))||String(x.travel_month||'No date'))}${pax(x)?' · '+pax(x)+' pax':''}</span><b class="num" style="color:var(--ink)">${pr?e(money(pr,x.currency)):'Not quoted'}</b></div>
          ${pr?`<div class="tv-bar" title="Paid ${e(money(pd,x.currency))} of ${e(money(pr,x.currency))}"><i style="width:${Math.min(100,Math.round(pd/pr*100))}%"></i></div><div class="r"><span>Paid ${e(money(pd,x.currency))}</span><span class="num">${balance(x)>0?'Due '+e(money(balance(x),x.currency)):'Fully paid ✓'}</span></div>`:''}</button>`; }).join('')
        :'<div class="tv-none">No trips yet</div>'}
      <div class="tv-acc">${accHtml(l)}</div>
      <div class="tv-sec"><h4>Visa &amp; documents (${cs.length})</h4><a data-c="visa">Open Visa</a></div>
      ${cs.length?cs.slice(0,4).map(c=>`<div class="tv-case"><span>${e(c.type||'Case')}${c.ref_no?' · '+e(c.ref_no):''}</span><b style="color:${caseDone(c)?'#166534':'#B45309'};font-weight:600">${e(c.status||c.stage||'Open')}</b></div>`).join('')
        :'<div class="tv-none">No visa cases</div>'}
      <div class="tv-sec"><h4>Tags (${tags.length})</h4><a data-c="tag">Add new</a></div>
      ${tags.length?`<div class="tv-tags">${tags.map(t=>`<span>${e(t)}</span>`).join('')}</div>`:'<div class="tv-none">No tags</div>'}`;
    const head=p.querySelector('.info-head');
    const box=document.createElement('div'); box.className='tv-extra'; box.dataset.lead=String(l.Id); box.innerHTML=html; extraBox=box;
    if(head) head.insertAdjacentElement('afterend',box); else p.insertBefore(box,p.firstChild);
    keep(box);
    paintConv();
    accLoad(l);
    box.oninput=ev=>{ const f=ev.target.closest('.tv-q'); if(f) f.dataset.dirty='1'; };
    box.onchange=ev=>{ if(ev.target.dataset.f==='status'){ const x=box.querySelector('.fc-lost'); if(x) x.hidden=ev.target.value!=='lost'; }
      if(ev.target.matches('.tv-lst select')) statusPicked(l,ev.target); else if(ev.target.matches('.t-who')) transferPicked(ev.target); };
    box.onclick=ev=>{
      const t=ev.target.closest('[data-t]'); if(t){ goParent('openTrip',{tripId:t.dataset.t,leadId:l.Id}); return; }
      const c=ev.target.closest('[data-c]'); if(!c) return;
      if(c.dataset.c.startsWith('fc-')){ fcClick(l,c); return; }
      if(c.dataset.c==='quote'&&isKmc()){ window.lvKmcQuote(); return; }
      if(c.dataset.c==='quote'){ quoteOpen=quoteOpen===String(l.Id)?'':String(l.Id); paintInfoExtras(); p.querySelector('.tv-q input')?.focus(); return; }
      if(c.dataset.c==='q-cancel'){ quoteOpen=''; paintInfoExtras(); return; }
      if(c.dataset.c==='q-save'){ saveQuote(l,b,c); return; }
      if(c.dataset.c==='st-save'){ saveStatus(l,c); return; }
      if(c.dataset.c==='transfer'){ trOpen=trOpen===String(l.Id)?'':String(l.Id); paintInfoExtras(); p.querySelector('.tv-tr select, .tv-tr .t-name')?.focus(); return; }
      if(c.dataset.c==='tr-cancel'){ trOpen=''; paintInfoExtras(); return; }
      if(c.dataset.c==='tr-save'){ saveTransfer(l,c); return; }
      if(c.dataset.c.startsWith('acc-')){ accClick(l,c); return; }
      if(c.dataset.c==='new') act('new',l,b);
      else if(c.dataset.c==='visa') act('visa',l,b);
      else if(c.dataset.c==='tag'){ try{ openLabelPicker(c); }catch(_){} }
    };
  }
  function wrapGlobal(name,after){
    const fn=window[name]; if(typeof fn!=='function'||fn.__tv) return;
    const w=function(){ const r=fn.apply(this,arguments); try{ after(); }catch(_){} return r; };
    w.__tv=true; window[name]=w;
  }
  /* ── Layout on a PC: folder icon bar, contact panel, focus mode (kept per browser) ── */
  const pref=(k,def)=>{ try{ const v=localStorage.getItem(k); return v===null?def:v==='1'; }catch(_){ return def; } };
  const setPref=(k,on)=>{ try{ localStorage.setItem(k,on?'1':'0'); }catch(_){} };
  // Folders as icons: remembered; first time, on by itself below 1400px wide.
  const railOn=()=>pref('lv_tv_rail',FC||innerWidth<1400);
  function setRail(on){ setPref('lv_tv_rail',on); H.classList.toggle('tv-rail',on); paintFolders(); }
  // Contact panel: Chats' own lv_chats_info choice (toggleInfo saves it); first time, open from 1600px.
  const infoPref=()=>pref('lv_chats_info',innerWidth>=(FC?1200:1600));
  const focusOn=()=>H.classList.contains('tv-focus');
  function setFocus(on){
    let cur=null; try{ cur=current; }catch(_){}
    if(on&&!cur){ try{ toast('Open a chat first'); }catch(_){} return; }
    H.classList.toggle('tv-focus',!!on);
    try{ sessionStorage.setItem('lv_tv_focus',on?'1':'0'); }catch(_){}
    paintHeadBtns();
  }
  function paintHeadBtns(){
    const acts=document.querySelector('#main .chat-top .chat-actions'); if(!acts) return;
    let box=document.getElementById('tvHeadBtns');
    if(!box){
      box=document.createElement('span'); box.id='tvHeadBtns'; box.style.cssText='display:flex;align-items:center;gap:2px';
      acts.insertBefore(box,acts.firstChild);
      box.addEventListener('click',ev=>{
        const b=ev.target.closest('button'); if(!b) return;
        if(b.dataset.h==='focus') setFocus(!focusOn());
        else if(b.dataset.h==='info'){ if(focusOn()) setFocus(false); try{ toggleInfo(); }catch(_){} paintHeadBtns(); }
      });
    }
    const open=!document.getElementById('infoPanel')?.classList.contains('hidden')&&!focusOn(), f=focusOn();
    box.innerHTML=`<button type="button" class="tv-hb${f?' on':''}" data-h="focus" title="${f?'Exit focus mode':'Focus mode — only this conversation'} (\\)" aria-label="${f?'Exit focus mode':'Focus mode'}" aria-pressed="${f}">${f?IC.unfocus:IC.focus}</button>`
      +`<button type="button" class="tv-hb${open?' on':''}" data-h="info" title="${open?'Hide':'Show'} contact & trip panel" aria-label="${open?'Hide':'Show'} contact and trip panel" aria-pressed="${open}">${IC.panel}</button>`;
  }
  // \ toggles focus mode (not while typing).
  document.addEventListener('keydown',ev=>{
    if(ev.key!=='\\'||ev.ctrlKey||ev.metaKey||ev.altKey||!isWide()) return;
    const t=ev.target; if(t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    ev.preventDefault(); setFocus(!focusOn());
  });
  function setWide(){
    const on=WIDE.matches;
    H.classList.toggle('tv4',on);
    H.classList.toggle('tv-rail',on&&railOn());
    if(!on){ H.classList.remove('tv-focus'); setTyping(false); }
    if(on){ paintFolders(); paintListHead(); try{ if(typeof current!=='undefined'&&current) toggleInfo(infoPref()); }catch(_){} paintHeadBtns(); }
  }

  /* ── Tidier chat rows: two lines, line icons, soft avatar colours, plain names ── */
  const si=d=>`<svg class="tv-i" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  // What the list's previews start with (📷 Photo, 🎤 Voice note …) → one line-icon set.
  const MI={
    '📋':si('<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/>'),
    '📷':si('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
    '📸':si('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
    '🎥':si('<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>'),
    '🎤':si('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21"/>'),
    '🎧':si('<path d="M4 15v-3a8 8 0 0116 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>'),
    '📍':si('<path d="M12 21s-7-6.2-7-11.5A7 7 0 0119 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>'),
    '👤':si('<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.8 3.6-6 7-6s6.2 2.2 7 6"/>'),
    '📄':si('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>'),
    '📎':si('<path d="M20 11.5l-8 8a5 5 0 01-7-7l8.5-8.5a3.5 3.5 0 015 5L10 17.5a2 2 0 01-3-3l7.5-7.5"/>'),
    '🤖':si('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 4.5V8"/><circle cx="9.3" cy="13.3" r="1.1"/><circle cx="14.7" cy="13.3" r="1.1"/>'),
    '📌':si('<path d="M9 3h6l-1 6 3 3H7l3-3z"/><path d="M12 12v9"/>'),
    '⏱':si('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9.5 2.5h5"/>'),
  };
  const MI_RE=new RegExp('('+Object.keys(MI).join('|')+')\\uFE0F?','gu');
  const icons=h=>h.replace(MI_RE,(m,k)=>MI[k]);
  // Names as plain text: no emoji or symbols ("◆ Ali 🌴" → "Ali"); nothing left → the phone number.
  const plain=s=>String(s||'').replace(/[\p{Extended_Pictographic}\p{So}\p{Sk}\p{Co}\u200d\ufe0f\u20e3]/gu,'').replace(/^[^\p{L}\p{N}+(]+/u,'').replace(/\s{2,}/g,' ').trim();
  const phoneOf=l=>{ const d=String(l?.Phone||'').replace(/\D/g,''); return d?'+'+d:''; };
  const nameOf=l=>{ let n=''; try{ n=who(l); }catch(_){ n=l?.Name; } return plain(n)||phoneOf(l)||'Unknown'; };
  const iniOf=l=>{ const m=/[\p{L}\p{N}]/u.exec(plain((()=>{ try{ return who(l); }catch(_){ return l?.Name; } })()||'')); return m?m[0].toUpperCase():'#'; };
  // Soft colours, the same one for a name every time.
  const AV=[['#E0F2FE','#075985'],['#DCFCE7','#166534'],['#FEF3C7','#92400E'],['#FCE7F3','#9D174D'],['#EDE9FE','#5B21B6'],['#CCFBF1','#115E59'],['#FFE4E6','#9F1239'],['#E0E7FF','#3730A3'],['#F1F5F9','#334155'],['#FFEDD5','#9A3412']];
  const avColor=l=>{ const k=String(l?.Phone||l?.Id||nameOf(l)); let h=0; for(let i=0;i<k.length;i++) h=(h*31+k.charCodeAt(i))|0; return AV[Math.abs(h)%AV.length]; };
  function tidyRow(html,l){
    try{
      // Avatar: soft colour + a real letter (only when there is no WhatsApp photo).
      html=html.replace(/<div class="avatar">([^<]*)<\/div>/,()=>{ const [bg,fg]=avColor(l); return `<div class="avatar" style="background:${bg};color:${fg}">${e(iniOf(l))}</div>`; });
      // Name: plain text, the full name kept as a tooltip.
      html=html.replace(/<div class="name">[\s\S]*?<\/div>/,()=>{ let full=''; try{ full=who(l)||''; }catch(_){} return `<div class="name" title="${e(full||nameOf(l))}">${e(nameOf(l))}</div>`; });
      // Bot/person mark: only a quiet bot icon when the bot is handling it.
      html=html.replace(/<span class="hnd"([^>]*)>(🤖|👤)<\/span>/,(m,a,k)=>k==='🤖'?`<span class="hnd tv-bot"${a}>${MI['🤖']}</span>`:'');
      // Assignee: a small avatar beside the time.
      const asg=/<span class="asg"[^>]*>[^<]*<\/span>/.exec(html);
      if(asg&&isKmc()){ const nm=agentName(l.Owner); html=html.replace(asg[0],'').replace('<div class="time">',`<span class="tv-agent" title="Assigned to ${e(nm)}">${e(nm)}</span><div class="time">`); }
      else if(asg){ html=html.replace(asg[0],'').replace('<div class="time">',asg[0]+'<div class="time">'); }
      // Preview, pin, waiting clock: line icons.
      html=html.replace(/(<span class="checks">)🤖(<\/span>)/,'$1'+MI['🤖']+'$2').replace(/<span class="pin">📌<\/span>/,`<span class="pin">${MI['📌']}</span>`);
      html=html.replace(/(<div class="preview">)([\s\S]*?)(<\/div>)/,(m,a,b,c)=>a+icons(b)+c);
      html=html.replace(/⏱\uFE0F?/g,MI['⏱']);
      // Third line → one status chip at the end of line two (the rest in its tooltip).
      const r3=/<div class="row3">([\s\S]*)<\/div><\/div><\/div>$/.exec(html);
      if(FC){ // labels under the name and the last message
        const pr=/<i class="prio[^>]*><\/i>/.exec(r3?r3[1]:'');
        if(r3) html=html.replace(r3[0],()=>'</div></div>');
        if(pr) html=html.replace('<div class="name"',pr[0]+'<div class="name"');
        return html.replace(/<\/div><\/div>$/,()=>`${fcLabels(l)}</div></div>`);
      }
      const t=rowTrip(l);
      if(r3||t||isKmc()){
        const body=r3?r3[1]:'';
        const prio=/<i class="prio[^>]*><\/i>/.exec(body);
        const chips=(body.match(/class="(lbl|wn)[ "]/g)||[]).length-(t?2:0)-(/class="lbl more"/.test(body)?1:0);
        const rest=body.replace(/<i class="prio[^>]*><\/i>/,'').replace(/<[^>]+>/g,' ').replace(/[✈]/g,'').replace(/\s+/g,' ').trim();
        let chip='';
        if(t) chip=`<span class="tv-st ${t.cls}" title="${e(t.bits?t.bits+' · ':'')}${e(t.lbl)}"><i></i>${e(t.lbl)}</span>`;
        else{ const first=/<span class="lbl"[^>]*>([^<]*)<\/span>/.exec(body)||/<span class="wn"[^>]*><i><\/i>([^<]*)<\/span>/.exec(body); if(first) chip=`<span class="tv-st">${e(first[1])}</span>`; }
        // KMC: the pipeline stage in its own colour, first on the line under the name.
        const sg=isKmc()&&typeof stageInfo==='function'?stageInfo(rowStage(l),l._v2):null;
        if(sg) chip=`<span class="tv-st tv-stage" style="--st:${sg.color};--st-rgb:${sg.rgb}" title="Enquiry pipeline · ${e(sg.label)}${t?' · '+e(t.lbl):''}"><i></i>${e(sg.label)}</span>`;
        const more=sg?'':(t?chips:chips-1)>0?`<span class="tv-more" title="${e(rest)}">+${t?chips:chips-1}</span>`:'';
        if(r3) html=html.replace(r3[0],'</div></div>');
        const slot=html.lastIndexOf('<span class="badge">');
        const ins=chip+more;
        html=sg?html.replace('<div class="row2">','<div class="row2">'+chip):slot>0?html.slice(0,slot)+ins+html.slice(slot):html.replace(/<\/div><\/div><\/div>$/,ins+'</div></div></div>');
        if(prio) html=html.replace('<div class="name"',prio[0]+'<div class="name"');
      }
    }catch(_){}
    return html;
  }
  function wrapRows(){
    const fn=window.rowHtml; if(typeof fn!=='function'||fn.__tv) return;
    const w=function(l){ return tidyRow(fn.apply(this,arguments),l); };
    w.__tv=true; window.rowHtml=w;
  }

  /* ── Chat header: line icons for Bot / Assign / Category; the chips move to the panel ── */
  function tidyHeader(){
    const sw=(id,ic)=>{ const b=document.getElementById(id), n=b?.firstChild; if(n&&n.nodeType===3&&/\S/.test(n.nodeValue)){ const s=document.createElement('span'); s.style.display='contents'; s.innerHTML=ic; b.replaceChild(s,n); } };
    const pill=document.getElementById('botPill');
    if(pill){ const t=pill.firstChild?.nodeValue||''; sw('botPill',t.includes('👤')?IC.person:t.includes('🔕')?IC.mute:IC.bot); }
    sw('assignBtn',IC.person); sw('catBtn',IC.folder); sw('lblBtn',IC.tag);
    document.querySelectorAll('#subMeta, #tvStrip').forEach(el=>{ if(/[⏳⌛]/u.test(el.innerHTML)) el.innerHTML=el.innerHTML.replace(/[⏳⌛]\uFE0F?/gu,MI['⏱']); });
    let l=null; try{ l=current; }catch(_){}
    const av=document.querySelector('#main .chat-top>.avatar');
    if(l&&av&&!av.querySelector('img')){ const [bg,fg]=avColor(l); av.style.background=bg; av.style.color=fg; av.textContent=iniOf(l); }
    const nm=document.querySelector('#main .chat-top .chat-name');
    if(l&&nm&&!nm.dataset.tv){ nm.dataset.tv='1'; nm.title=nm.textContent; nm.textContent=nameOf(l); }
    paintConv();
  }
  // Contact panel → "Conversation": the WhatsApp number it came in on, follow-up and category.
  function paintConv(){
    const box=document.querySelector('#infoPanel .tv-conv'); if(!box) return;
    const wn=document.getElementById('wnHdr')?.innerHTML||'', fu=(document.getElementById('fuChip')?.textContent||'').replace(/^\s*·\s*/,'').trim();
    const cat=document.getElementById('catBtn');
    const row=(k,v)=>v?`<div class="r"><span>${e(k)}</span>${v}</div>`:'';
    box.innerHTML=row('Number',wn)+row('Follow-up',fu?`<b style="font-weight:500">${e(fu)}</b>`:'')+(cat?row('Category','<span data-cat></span>'):'');
    if(cat){ const c=cat.cloneNode(true); c.removeAttribute('id'); c.style.display=''; box.querySelector('[data-cat]').replaceWith(c); }
    // The header stays: it holds ↪ Transfer.
  }
  const convObs=new MutationObserver(()=>{ clearTimeout(convObs.t); convObs.t=setTimeout(paintConv,50); });
  function watchConv(){ convObs.disconnect(); for(const id of ['wnHdr','fuChip','hdrCtl']){ const el=document.getElementById(id); if(el) convObs.observe(el,{childList:true,subtree:true,characterData:true}); } }

  /* ── Auto-focus while typing: folders and the contact panel step aside, chats become an avatar bar.
     They come back on send, on an empty box, on Esc, when the mouse rests on the left, or on another chat. ── */
  // Inside the Flight CRM (fcframe=1): on by default at any width, and the side panels step aside
  // from the first letter typed; opening or clicking in a chat folds the folder column to icons.
  const IN_CRM=new URLSearchParams(location.search).get('fcframe')==='1';
  const autoOn=()=>pref('lv_tv_autofocus',!FC&&(IN_CRM||innerWidth<1600));
  const typing=()=>H.classList.contains('tv-typing');
  let typT=null, held=false, backT=null, hoverT=null;
  function setTyping(on){
    clearTimeout(typT); typT=null;
    if(typing()===!!on) return;
    H.classList.toggle('tv-typing',!!on);
    if(!on){ H.classList.add('tv-back'); clearTimeout(backT); backT=setTimeout(()=>H.classList.remove('tv-back'),260); }
    else{ const m=document.getElementById('tvMenu'); m?.remove(); }
  }
  function canHide(){
    if(!isWide()||focusOn()||held||!autoOn()) return false;
    try{ if(composeMode==='note') return false; }catch(_){}
    try{ if(!current) return false; }catch(_){ return false; }
    return true;
  }
  function onMsgInput(){
    const v=document.getElementById('msg')?.value||'';
    if(!v.trim()){ held=false; setTyping(false); return; }
    if(typing()||!canHide()) return;
    if(v.length>=15||IN_CRM){ setTyping(true); return; }
    if(!typT) typT=setTimeout(()=>{ typT=null; if((document.getElementById('msg')?.value||'').trim()&&canHide()) setTyping(true); },2000);
  }
  // Brought back by hand: stay back until this message is sent or the box is cleared.
  function comeBack(){ if(!typing()) return; held=true; setTyping(false); }
  document.addEventListener('input',ev=>{ if(ev.target&&ev.target.id==='msg') onMsgInput(); },true);
  document.addEventListener('keydown',ev=>{ if(ev.key==='Escape'&&typing()){ ev.preventDefault(); ev.stopPropagation(); comeBack(); } },true);
  // Mouse to the left edge (the avatar bar): back after a short rest, so passing by doesn't flicker.
  document.addEventListener('mousemove',ev=>{
    if(!typing()){ clearTimeout(hoverT); hoverT=null; return; }
    const side=document.getElementById('sidebar'), edge=side?side.getBoundingClientRect().right:72;
    if(ev.clientX<=edge){ if(!hoverT) hoverT=setTimeout(()=>{ hoverT=null; comeBack(); },200); }
    else{ clearTimeout(hoverT); hoverT=null; }
  });
  document.addEventListener('mouseleave',()=>{ clearTimeout(hoverT); hoverT=null; });

  /* ── wiring ── */
  // Folders → icon bar for this visit only (the « choice saved on the PC is left as it is).
  function squeezeFolders(){ if(!IN_CRM||!isWide()||H.classList.contains('tv-rail')) return; H.classList.add('tv-rail'); paintFolders(); }
  if(IN_CRM) document.addEventListener('pointerdown',ev=>{ if(ev.target.closest&&ev.target.closest('#main, #sidebar .contact')) squeezeFolders(); },true);
  window.lvOnThread=lead=>{
    held=false; setTyping(false); squeezeFolders();
    strip(lead); paintBotBar(); paintComposerMenu(lead);
    if(isWide()){ try{ toggleInfo(infoPref()); }catch(_){} }
    try{ if(isWide()&&!focusOn()&&sessionStorage.getItem('lv_tv_focus')==='1') H.classList.add('tv-focus'); }catch(_){}
    paintHeadBtns();
  };
  function repaint(){
    paintRow(); paintFolders();
    try{ renderContacts(); }catch(_){}
    try{ if(typeof current!=='undefined'&&current){ strip(current); paintInfoExtras(); } }catch(_){}
  }
  const ready=()=>{
    wrapGlobal('renderFilters',()=>{ paintFolders(); paintListHead(); });
    wrapGlobal('renderHeaderCtl',()=>{ paintBotBar(); paintHeadBtns(); tidyHeader(); watchConv(); });
    // Sent: the side panels come back.
    for(const f of ['sendMessage','sendTemplate','sendAndResolve']) wrapGlobal(f,()=>{ held=false; setTyping(false); });
    wrapGlobal('setComposeMode',()=>{ try{ if(composeMode==='note') setTyping(false); }catch(_){} });
    wrapRows();
    wrapGlobal('toggleInfo',paintHeadBtns);
    // Closing the chat leaves focus mode, so the list is back.
    wrapGlobal('closeConversation',()=>{ H.classList.remove('tv-focus'); held=false; setTyping(false); });
    wrapGlobal('renderInfo',paintInfoExtras);
    if(FC){ wrapGlobal('renderContacts',fcFresh); setFilterFn(); try{ renderContacts(); }catch(_){} }
    if(window.LVHScroll) ['filters','stageRow'].forEach(id=>LVHScroll(document.getElementById(id)));
    setWide(); WIDE.addEventListener?.('change',setWide);
    paintRow(); load();
  };
  if(document.querySelector('.search-wrap')) ready(); else window.addEventListener('load',ready);
  // The session (and so the Trips table ids) may arrive after this script: try again until it has.
  let tries=0; const waitIds=setInterval(()=>{ if(at&&Date.now()-at<FRESH||++tries>30){ clearInterval(waitIds); return; } if(tableIds().bookings){ clearInterval(waitIds); load(); } },1000);
  // The list re-renders often; keep the filter counts current without re-fetching.
  let t=null; const obs=new MutationObserver(()=>{ clearTimeout(t); t=setTimeout(()=>{ paintRow(); paintFolders(); },400); });
  const watch=()=>{ const el=document.getElementById('list'); if(el) obs.observe(el,{childList:true,subtree:true}); };
  watch(); window.addEventListener('load',watch);
  setInterval(()=>{ if(document.visibilityState==='visible') load(); },FRESH);
  // Keep the reply-window countdown honest while a chat stays open.
  setInterval(()=>{ try{ if(document.visibilityState==='visible'&&typeof current!=='undefined'&&current) strip(current); }catch(_){} },60000);
  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible') load(); });
})();
