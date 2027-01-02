/* 🌿 Hospitality Inbox — chats.html?skin=hospitality, opened by the Hospitality Skin
   (hospitality-skin.js). The 4-column Commerce / Travel Inbox, built around the guest's stay:
   - folders: the enquiry stages (counted by the server) and the stays (arriving, staying, dues…)
   - the booking on each chat row; a stay strip over the open chat with ready replies
   - a guest column: stay details from the chat flow, free stays to send, bookings and money
   Ready replies open in the review box (openReview): nothing is sent until staff press Send.
   Bookings and money come from GET /hospitality/skin/accounts. A teammate without the Hospitality
   module gets 403 there and simply sees the inbox without bookings. Does nothing on another skin. */
(function(){
  'use strict';
  const H=document.documentElement;
  if(!H.classList.contains('skin-h')||typeof WORKER==='undefined') return;
  const $i=id=>document.getElementById(id);
  const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const lcs=s=>String(s||'').trim().toLowerCase();
  const pk=p=>{ const s=String(p||''); return s.startsWith('ig:')?'':s.replace(/\D/g,'').slice(-10); };
  const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'');
  const addDays=(d,n)=>{ const x=new Date(d+'T00:00:00Z'); x.setUTCDate(x.getUTCDate()+n); return x.toISOString().slice(0,10); };
  const short=d=>isDay(d)?new Date(d+'T12:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short'}):'';
  const money=(n,c)=>{ c=String(c||'INR').toUpperCase(); return (c==='INR'?'₹':c+' ')+(Number(n)||0).toLocaleString(c==='INR'?'en-IN':'en-US',{maximumFractionDigits:2}); };
  const cur=()=>{ try{ return current; }catch(_){ return null; } };
  const all=()=>{ try{ return leads; }catch(_){ return []; } };
  const say=t=>{ try{ toast(t); }catch(_){} };
  const name1=l=>{ const w=String((typeof who==='function'?who(l):l?.Name)||'').trim().split(/\s+/)[0]||''; return /^\p{L}/u.test(w)?w:'there'; };
  const parent$=(type,data)=>{ if(embedded) toParent(type,data); else say('Open this from the dashboard'); };

  /* ── Stage names as the Hospitality Skin shows them (the account's own pipeline still wins) ── */
  try{ Object.assign(STAGE_NAMES,{new:'New enquiry',human_handover:'Details received',contacted:'In conversation',quote_sent:'Options sent',dates_confirmed:'Stay chosen',advance_pending:'Advance pending',won:'Booked',lost:'Lost'}); stageCache={}; }catch(_){}
  const stage=l=>{ const s=lcs(l?._v2?.stage||l?.Stage); return s==='converted'?'won':s||'new'; };

  // A client whose flow_json is null (never set) has no pipeline of its own: read it as blank, or
  // stagePipeline() throws and neither the chat rows nor the folders can be drawn.
  const pipeline=window.stagePipeline;
  window.stagePipeline=function(){ if(clientRecord&&clientRecord.flow_json===null) clientRecord.flow_json=''; return pipeline(); };

  /* ── Bookings ── */
  let A=null, noAccess=false, at=0, loading=null, byLead={}, byPhone={};
  const today=()=>A?.today||(d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`)(new Date());
  const unit=id=>A?.units?.find(u=>Number(u.id)===Number(id))?.name||'Stay';
  const due=b=>b.status==='cancelled'||b.status==='inquiry'?0:Number(b.money?.balance)||0;
  const LIVE=['confirmed','checked_in','checked_out'];
  function bookingsOf(l){
    if(!A||!l) return [];
    const p=pk(l.Phone), out=new Set([...(byLead[l.Id]||[]),...(p.length>=8?byPhone[p]||[]:[])]);
    return [...out].sort((a,b)=>String(b.check_in).localeCompare(String(a.check_in)));
  }
  // The booking that matters now: staying, else the next one, else the latest that happened.
  function primary(l){
    const L=bookingsOf(l), t=today(), next=L.filter(b=>['confirmed','inquiry'].includes(b.status)&&b.check_out>=t).sort((a,b)=>a.check_in.localeCompare(b.check_in));
    return L.find(b=>b.status==='checked_in')||next.find(b=>b.status==='confirmed')||next[0]||L.find(b=>b.status!=='cancelled')||null;
  }
  const soon=b=>b.status==='confirmed'&&b.check_in>=today()&&b.check_in<=addDays(today(),7);
  function tag(b){
    const t=today();
    if(b.status==='checked_in') return b.check_out<=t?['Checking out today','warn']:['Staying now','ok'];
    if(b.status==='confirmed') return b.check_in===t?['Arriving today','ok']:b.check_in>t?(due(b)?['Balance due','warn']:['Confirmed','ok']):['Check-in overdue','bad'];
    return {inquiry:['On hold','warn'],checked_out:due(b)?['Balance due','bad']:['Checked out','done'],cancelled:['Cancelled','bad']}[b.status]||[b.status,'done'];
  }
  function load(force){
    if(noAccess||loading||(!force&&Date.now()-at<60000)) return loading||Promise.resolve();
    return loading=apiJson(WORKER+'/hospitality/skin/accounts').then(d=>{
      A=d; at=Date.now(); byLead={}; byPhone={};
      for(const b of d.bookings||[]){ if(b.lead_id) (byLead[b.lead_id]=byLead[b.lead_id]||[]).push(b); const p=pk(b.guest_phone); if(p.length>=8) (byPhone[p]=byPhone[p]||[]).push(b); }
      repaint(); findGuests(10);
    }).catch(x=>{ at=Date.now(); if(x?.status===403||/access|not enabled/i.test(x?.message||'')){ noAccess=true; A=null; repaint(); } }).finally(()=>{ loading=null; });
  }
  // The list comes 40 chats at a time. Guests with a current booking may be further down, and the
  // stay folders can only show chats that are here: fetch on until they are all in (or pages run out).
  let finding=false;
  async function findGuests(max){
    if(finding||!V2||!A) return; finding=true;
    try{
      for(let i=0;i<max;i++){
        const want=A.bookings.filter(b=>b.lead_id&&STAYS.some(f=>f[2](b))), have=new Set(all().map(l=>String(l.Id)));
        const st=views2[viewKey()];
        if(!want.some(b=>!have.has(String(b.lead_id)))||!st||st.done||filter!=='all'||stageFilter||customView) break;
        if(st.loading){ await new Promise(r=>setTimeout(r,250)); continue; }
        if(!st.cursor) break;
        await loadView(true);
      }
    }catch(_){}finally{ finding=false; }
  }

  /* ── Folders ── */
  const svg=(d,w=17)=>`<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const IC={
    all:svg('<path d="M4 5h16v11H9l-5 4z"/>'), mine:svg('<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.8 3.6-6 7-6s6.2 2.2 7 6"/>'),
    unassigned:svg('<circle cx="10" cy="8" r="3.4"/><path d="M3.5 19.5c.7-3.4 3.2-5.3 6.5-5.3M16 15l5 5M21 15l-5 5"/>'), unread:svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6l8.5 7 8.5-7"/>'),
    needs:svg('<path d="M6 10a6 6 0 0112 0v4l2 3H4l2-3zM10 20h4"/>'), pending:svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'), snoozed:svg('<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>'),
    resolved:svg('<circle cx="12" cy="12" r="8.5"/><path d="M8 12.3l2.7 2.7L16 9.7"/>'), view:svg('<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>'),
    soon:svg('<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4M9 15l2 2 4-4"/>'), now:svg('<path d="M3 11l9-7 9 7M5.5 9.5V20h13V9.5M10 20v-6h4v6"/>'),
    due:svg('<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>'), hold:svg('<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>'), out:svg('<path d="M14 4h5v16h-5M4 12h10M10 8l4 4-4 4"/>'),
    search:svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'), refresh:svg('<path d="M20 11a8 8 0 10-2.3 6.2"/><path d="M20 4v7h-7"/>'), bell:svg('<path d="M6 10a6 6 0 0112 0v4l2 3H4l2-3zM10 20h4"/>'),
    collapse:svg('<path d="M11 6l-6 6 6 6M19 6l-6 6 6 6"/>'), expand:svg('<path d="M13 6l6 6-6 6M5 6l6 6-6 6"/>'), panel:svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M14.5 4.5v15"/>'),
    focus:svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'), bot:svg('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 4.5V8M9.3 13.3v.01M14.7 13.3v.01"/>'),
    menu:svg('<path d="M4 7h16M4 12h16M4 17h16"/>'), tpl:svg('<path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4"/>'), smile:svg('<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2M9.2 9.8v.01M14.8 9.8v.01"/>'),
    note:svg('<path d="M5 4h10l4 4v12H5zM15 4v4h4M8.5 12.5h7M8.5 16h4"/>'), spark:svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>'),
  };
  // Stay folders: [key, name, does this booking belong]. A chat is in one when any of its bookings is.
  const STAYS=[
    ['soon','Arriving in 7 days',soon], ['now','Staying now',b=>b.status==='checked_in'],
    ['due','Balance due',b=>due(b)>0], ['hold','On hold',b=>b.status==='inquiry'&&b.check_out>=today()],
    ['out','Left this week',b=>b.status==='checked_out'&&b.check_out>=addDays(today(),-7)]];
  let stay='';
  const inStay=(l,k)=>{ const f=STAYS.find(x=>x[0]===k); return !!f&&bookingsOf(l).some(f[2]); };
  const setStay=k=>{ stay=k; window.lvListFilter=k?l=>inStay(l,k):null; };
  function openFolder(o){
    try{
      const s=o.stage||'';
      setStay(o.stay||''); customView=null; filter=o.k||'all'; stageFilter=s;
      renderStageRow(); renderFilterPanel(); onViewChange();
    }catch(_){}
    paintNav(); if(o.stay) findGuests(40);
  }
  const wide=matchMedia('(min-width:1100px)');
  const isWide=()=>H.classList.contains('hs4');
  const pref=(k,d)=>{ try{ const v=localStorage.getItem(k); return v===null?d:v==='1'; }catch(_){ return d; } };
  const setPref=(k,on)=>{ try{ localStorage.setItem(k,on?'1':'0'); }catch(_){} };
  const railOn=()=>pref('lv_hs_rail',innerWidth<1400);
  function pills(){
    return [...document.querySelectorAll('#filters .pill')].map(b=>{
      const m=/setFilter\('([^']+)'\)|applyView\((\d+)\)/.exec(b.getAttribute('onclick')||''); if(!m) return null;
      return m[1]?{k:m[1],name:b.firstChild?.textContent||m[1],n:b.querySelector('.n')?.textContent||''}:{view:+m[2],name:b.textContent};
    }).filter(Boolean);
  }
  function stages(){
    const by={}; for(const [k,v] of Object.entries((V2&&counts2?.by_stage)||{})){ const n=channel==='all'?(v.whatsapp||0)+(v.instagram||0):v[channel]||0; if(n) by[k]=n; }
    const list=stageChoices().map(s=>s.key).filter(k=>k!=='human_handover'); list.splice(1,0,'human_handover');   // the bot's handover comes right after a new enquiry
    for(const k of Object.keys(by)) if(k&&!list.includes(k)) list.push(k);
    return list.map(k=>({k,n:by[k]||0,i:stageInfo(k)})).concat(by['']?[{k:'__none',n:by[''],i:{label:'No stage',color:'#94A3B8'}}]:[]);
  }
  function paintNav(){ paintRow(); paintFolders(); paintHead(); }
  // Phones: the stay folders as a row of chips (the stages have their own row in Chats).
  function paintRow(){
    let r=$i('hsRow');
    if(!A||!A.bookings.length){ r?.remove(); return; }
    if(!r){ r=document.createElement('div'); r.id='hsRow'; r.setAttribute('aria-label','Stay filters'); document.querySelector('.search-wrap')?.insertAdjacentElement('afterend',r);
      r.onclick=ev=>{ const b=ev.target.closest('button'); if(b) openFolder({stay:stay===b.dataset.s?'':b.dataset.s}); }; }
    r.innerHTML=STAYS.map(([k,t])=>`<button type="button" data-s="${k}" class="${stay===k?'on':''}">${e(t)} <b>${all().filter(l=>inStay(l,k)).length}</b></button>`).join('');
  }
  function paintFolders(){
    if(!isWide()) return;
    let f=$i('hsFolders');
    if(!f){
      f=document.createElement('nav'); f.id='hsFolders'; f.setAttribute('aria-label','Inbox folders'); $i('app').insertBefore(f,$i('app').firstChild);
      f.onclick=ev=>{ const b=ev.target.closest('button'), d=b?.dataset; if(!d) return;
        if(d.rail!==undefined){ setPref('lv_hs_rail',!H.classList.contains('hs-rail')); H.classList.toggle('hs-rail'); paintFolders(); }
        else if(d.view){ setStay(''); try{ stageFilter=''; applyView(+d.view); }catch(_){} paintNav(); }
        else openFolder({k:d.k,stage:d.g&&stageFilter===d.g?'':d.g,stay:d.s&&stay===d.s?'':d.s}); };
    }
    const top=f.scrollTop, P=pills(), rail=H.classList.contains('hs-rail'), plain=!stay&&!stageFilter&&!customView;
    const row=(attr,ic,t,n,on,hot)=>`<button type="button" class="fd${on?' on':''}" ${attr} title="${e(t)}${n?' · '+n:''}"${on?' aria-current="true"':''}><span class="ic">${ic}</span><span class="t">${e(t)}</span><span class="n${hot&&+n?' '+hot:''}">${e(n)}</span></button>`;
    const S=stages(), ORDER=['all','mine','unassigned','unread','needs','pending','snoozed','resolved'];
    f.innerHTML=`<div class="fh"><b title="${e(clientRecord?.client_name)}">${e(clientRecord?.client_name||'Guest chats')}</b><button type="button" class="ib" data-rail title="${rail?'Show folder names':'Folders as icons'}" aria-label="${rail?'Show folder names':'Folders as icons'}">${rail?IC.expand:IC.collapse}</button></div>`
      +ORDER.map(k=>P.find(p=>p.k===k)).filter(Boolean).map(p=>row(`data-k="${p.k}"`,IC[p.k]||IC.all,p.name,p.n,plain&&filter===p.k,p.k==='unread'||p.k==='needs'?'hot':'')).join('')
      +`<div class="sec">Enquiries</div>`+S.map(s=>row(`data-g="${e(s.k)}"`,`<i style="background:${e(s.i.color)}"></i>`,s.i.label,s.n||'',stageFilter===s.k,s.k==='human_handover'?'hot':'')).join('')
      +(A?`<div class="sec">Stays</div>`+STAYS.map(([k,t])=>row(`data-s="${k}"`,IC[k],t,all().filter(l=>inStay(l,k)).length||'',stay===k,k==='due'?'red':k==='soon'?'hot':'')).join(''):'')
      +(P.some(p=>p.view)?`<div class="sec">Saved filters</div>`+P.filter(p=>p.view).map(p=>row(`data-view="${p.view}"`,IC.view,p.name,'',customView?.id===p.view)).join(''):'');
    f.scrollTop=top;
  }
  function paintHead(){
    if(!isWide()) return;
    let h=$i('hsHead');
    if(!h){
      h=document.createElement('div'); h.id='hsHead'; h.innerHTML='<div class="seg" role="group" aria-label="Handled by"></div><span class="sp"></span><span class="own"></span><span class="tools"></span>';
      $i('sidebar').insertBefore(h,$i('sidebar').firstChild);
      h.onclick=ev=>{ const b=ev.target.closest('[data-a]'); if(!b) return; const a=b.dataset.a;
        if(a==='human'||a==='bot') setHandler(a);
        else if(a==='search'){ const q=$i('search'); if(H.classList.toggle('hs-search')) q.focus(); else if(q.value){ q.value=''; renderContacts(); } }
        else if(a==='filter') $i('fltBtn')?.click(); else if(a==='bell') $i('notifyBtn')?.click();
        else if(a==='refresh'){ refreshAll(); load(true); }
        paintHead(); };
    }
    // Inbox Pro's Online / Busy button lives in the title bar, which this layout replaces.
    const st=$i('ipStatusBtn'), own=h.querySelector('.own'); if(st&&st.parentNode!==own) own.appendChild(st);
    const b=(a,ic,t,on)=>`<button type="button" class="ib${on?' on':''}" data-a="${a}" title="${t}" aria-label="${t}">${ic}</button>`, nb=$i('notifyBtn');
    h.querySelector('.seg').innerHTML=[['human','Human'],['bot','Bot']].map(([k,t])=>`<button type="button" data-a="${k}" class="${handlerFilter===k?'on':''}" aria-pressed="${handlerFilter===k}">${t}</button>`).join('');
    h.querySelector('.tools').innerHTML=b('search',IC.search,'Search chats',H.classList.contains('hs-search'))+b('filter',IC.view,'Filters',!!document.querySelector('#fltCount:not(.hidden)'))+(nb&&!nb.classList.contains('hidden')?b('bell',IC.bell,'Desktop notifications',!!notifyOn):'')+b('refresh',IC.refresh,'Refresh');
  }
  // On each row, next to the stage: the stay and where it stands.
  window.lvRowChip=l=>{ const b=primary(l); if(!b) return ''; const [t,c]=tag(b);
    return `<span class="lbl hs ${c}" title="${e(`${unit(b.unit_id)} · ${short(b.check_in)} – ${short(b.check_out)} · ${b.ref||''}`)}">${e(short(b.check_in))} · ${e(t)}</span>`; };

  /* ── Open chat: the stay strip ── */
  // What the guest told the chat flow (LEADS.QualAnswers), as in the skin's stayOf().
  function details(l){
    let q={}; try{ const v=l?._rec?.QualAnswers??l?.QualAnswers; q=(typeof v==='string'?JSON.parse(v||'{}'):v)||{}; }catch(_){}
    const g=k=>String(q['hillora_'+k]??'').trim(), d=v=>isDay(v)?v:'';
    return {checkin:d(g('checkin'))||d(String(q.travel_date||'')),checkout:d(g('checkout')),guests:g('guests')||g('adults'),rooms:g('rooms'),group:g('group'),type:g('requirement'),pool:g('pool'),unit:g('unit')};
  }
  const STEPS=['Enquiry','Options sent','Advance','Booked','Staying','Stay over'];
  function step(l,b){
    if(b&&LIVE.includes(b.status)) return {confirmed:3,checked_in:4,checked_out:5}[b.status];
    return {quote_sent:1,dates_confirmed:1,advance_pending:2,won:3,lost:-1}[stage(l)]??0;
  }
  const btn=(a,t,c='')=>`<button type="button" data-h="${a}" class="${c}">${t}</button>`;
  function strip(){
    const l=cur(), top=document.querySelector('#main .chat-top'); if(!l||!top) return;
    let s=$i('hsStrip'); if(!s){ s=document.createElement('div'); s.id='hsStrip'; }
    const anchor=$i('hsBot')||top; if(s.previousElementSibling!==anchor) anchor.insertAdjacentElement('afterend',s);
    const b=primary(l), d=details(l), i=step(l,b), k=(t,v,c='')=>v?`<div class="${c}"><span>${t}</span><b>${e(v)}</b></div>`:'';
    const live=b&&b.status!=='checked_out'?b:null;       // a past stay: the strip is about the next enquiry
    const info=live?k('Stay',unit(b.unit_id))+k('Dates',`${short(b.check_in)} – ${short(b.check_out)}`)+k('Guests',(Number(b.adults)||1)+(Number(b.children)||0),'hide-s')+k('Paid / total',`${money(b.money.received-b.money.refunded,b.currency)} / ${money(b.money.total,b.currency)}`)+k('Status',tag(b)[0])
      :(d.checkin||d.guests||d.type?k('Wants',[d.checkin&&short(d.checkin)+(d.checkout?' – '+short(d.checkout):''),d.guests&&`${d.guests} guests`].filter(Boolean).join(' · ')||d.type)+k('Type',[d.type,d.group].filter(Boolean).join(' · '),'hide-s'):k('Stay details','Not shared yet'))+(b?k('Last stay',`${unit(b.unit_id)}, ${short(b.check_out)}`,'hide-s'):'');
    s.innerHTML=`<div class="top">${info}<div class="acts">${A?(live?btn('open','Open booking')+(due(b)?btn('pay','＋ Payment','p'):''):btn('find','Find a stay')+btn('book','＋ Booking','p')):''}</div></div>
      ${i<0?'':`<div class="steps">${STEPS.map((t,j)=>`<div class="${j<=i?'d':''}${j===i?' cur':''}"><i></i>${t}</div>`).join('')}</div>`}
      <div class="qa">${replies(l,live,b).map(r=>btn('r-'+r,e(REPLY[r][0]))).join('')}</div>`;
    s.onclick=ev=>{ const x=ev.target.closest('[data-h]'); if(x) act(x.dataset.h,l,b); };
  }
  // Ready replies: [button, text(lead, booking)].
  const at$=b=>`${unit(b.unit_id)}`;
  const REPLY={
    ask:['Ask stay details',l=>`Hello ${name1(l)} 😊 To check what is available, please share:\n• Check-in date\n• Check-out date\n• Number of guests\n• Type of stay: Resort, Homestay or Pool Villa`],
    options:['Follow up on options',l=>`Hello ${name1(l)}, did you get a chance to look at the stay options we shared? 😊 Happy to hold one for you or suggest something different.`],
    advance:['Ask for the advance',l=>`Great choice, ${name1(l)}! 🏡 To confirm your booking, please pay the advance and send the screenshot here. We will share your booking details right after.`],
    full:['Dates not available',l=>`Sorry ${name1(l)}, that stay is full on your dates. 🙏 Can you move by a day or two, or shall we suggest a similar stay nearby?`],
    confirm:['Booking confirmed',(l,b)=>`Hello ${name1(l)}, your stay is confirmed! 🎉\n\n🏡 ${at$(b)}\n📅 ${short(b.check_in)} to ${short(b.check_out)}\n🧾 Booking no. ${b.ref}\n💰 Total ${money(b.money.total,b.currency)}, balance ${money(due(b),b.currency)}\n\nThank you! 🌿`],
    balance:['Balance reminder',(l,b)=>`Hello ${name1(l)}, a gentle reminder that ${money(due(b),b.currency)} is pending for your stay at ${at$(b)} from ${short(b.check_in)}. Please share the payment screenshot here once done. Thank you! 🙏`],
    arrival:['Before arrival',(l,b)=>`Hello ${name1(l)}, we look forward to welcoming you to ${at$(b)} on ${short(b.check_in)}. 🌄\n\nPlease carry a valid photo ID for every adult. What time do you expect to arrive? We can help with directions too.`],
    during:['Is everything fine?',(l,b)=>`Hello ${name1(l)}, how is your stay at ${at$(b)}? 😊 If you need anything at all, just message us here.`],
    thanks:['Thank you & review',(l,b)=>{ let r=''; try{ r=clientRecord.review_link||''; }catch(_){} return `Hello ${name1(l)}, thank you for staying at ${at$(b)}. 🌿 We hope the hills treated you well! A short review would mean a lot to us.${r?'\n'+r:''}`; }],
  };
  function replies(l,live,b){
    if(live) return live.status==='inquiry'?['advance','full']:live.status==='checked_in'?['during',...(due(live)?['balance']:[])]:['confirm',...(due(live)?['balance']:[]),'arrival'];
    if(b?.status==='checked_out'&&b.check_out>=addDays(today(),-30)) return ['thanks',...(due(b)?['balance']:[]),'ask'];
    return {quote_sent:['options','advance','full'],dates_confirmed:['advance','full'],advance_pending:['advance']}[stage(l)]||['ask','full'];
  }
  function act(a,l,b){
    if(!l||l!==cur()) return;
    if(a.startsWith('r-')){ const r=REPLY[a.slice(2)]; if(r) openReview(r[1](l,b),r[0]); return; }
    if(a==='open') parent$('openBooking',{id:b.id}); else if(a==='pay') parent$('payBooking',{id:b.id});
    else if(a==='book') parent$('newBooking',{leadId:l.Id}); else if(a==='edit') parent$('stayDetails',{leadId:l.Id});
    else if(a==='find'){ finderFor(l); if($i('infoPanel')?.classList.contains('hidden')) toggleInfo(true); else paintGuest(); F.el?.scrollIntoView({block:'nearest'}); }
    else if(a==='stage'){ const x=document.querySelector('#hsGuest [data-h="stage"]'); if(x) openStagePicker(x); }
    else if(a==='tag'){ const x=document.querySelector('#hsGuest [data-h="tag"]'); if(x) openLabelPicker(x); }
  }

  /* ── Free stays, right in the chat: the chat flow's own availability, prices and wording ── */
  let F={lead:null,el:null};
  function finderFor(l){
    if(F.lead===String(l.Id)&&F.el) return;
    const d=details(l), el=document.createElement('div'); el.className='hs-find'; F={lead:String(l.Id),el};
    el.innerHTML=`<form><label>Check-in<input type="date" name="checkin" required value="${e(d.checkin)}"></label><label>Check-out<input type="date" name="checkout" required value="${e(d.checkout)}"></label><label>Guests<input type="number" name="guests" min="1" value="${e(d.guests||2)}"></label><label>Rooms<input type="number" name="rooms" min="1" value="${e(d.rooms||1)}"></label><button class="p">Check availability</button><button type="button" data-x>Close</button></form><div class="res" aria-live="polite"></div>`;
    const res=el.querySelector('.res'); let run=0;
    el.querySelector('[data-x]').onclick=()=>{ F={lead:null,el:null}; paintGuest(); };
    el.querySelector('form').onsubmit=async ev=>{
      ev.preventDefault(); const v=Object.fromEntries(new FormData(ev.target)), n=++run;
      if(!(v.checkout>v.checkin)){ res.innerHTML='<p class="err">Check-out must be after check-in.</p>'; return; }
      res.innerHTML='<p>Checking…</p>'; let r;
      try{ r=await apiJson(`${WORKER}/hospitality/skin/options?${new URLSearchParams({...v,type:d.type,pool:d.pool,lead_id:l.Id})}`); }catch(x){ if(n===run) res.innerHTML=`<p class="err">${e(x.message)}</p>`; return; }
      if(n!==run) return;
      if(!r.options.length){ res.innerHTML='<p>Nothing is free for these dates.</p><button type="button" class="p">Tell the guest</button>'; res.querySelector('button').onclick=()=>{ if(cur()===l) openReview(r.none,'Dates not available'); }; return; }
      res.innerHTML=r.options.map((o,i)=>`<div class="opt"><label><input type="checkbox" value="${i}"${i<3?' checked':''}><span><b>${e(o.name)}</b><small>${e([o.property,o.type].filter(Boolean).join(' · '))}</small></span><b class="num">${o.quote.priced?e(money(o.quote.total,o.quote.currency)):'No rate set'}</b></label><button type="button" data-b="${i}">Book</button></div>`).join('')+'<button type="button" class="p" data-send>Review message</button>';
      res.onclick=c=>{ const x=c.target.closest('button'); if(!x||cur()!==l) return;
        if(x.dataset.b) return parent$('newBooking',{leadId:l.Id,stay:v,option:r.options[+x.dataset.b]});
        const pick=[...res.querySelectorAll('input:checked')].map(c=>r.options[+c.value]); if(!pick.length) return say('Tick at least one stay');
        openReview([r.header,...pick.map((o,i)=>o.text.replace('{n}',i+1)),'Please tell us which one you like, and we will hold it for you. 😊'].join('\n\n'),'Stay options'); };
    };
  }

  /* ── Guest column (above Chats' own contact details) ── */
  function paintGuest(){
    const p=$i('infoPanel'), l=cur(); if(!p||!l||p.classList.contains('hidden')) return;
    const d=details(l), L=bookingsOf(l), S=stageInfo(stage(l)), kv=(k,v)=>v?`<span>${k}</span><b>${e(v)}</b>`:'', cur$=L.filter(b=>LIVE.includes(b.status));
    let tags=[]; try{ tags=labelsOf(l); }catch(_){}
    const kvs=kv('Check-in',short(d.checkin))+kv('Check-out',short(d.checkout))+kv('Guests',d.guests)+kv('Rooms',d.rooms)+kv('Group',d.group)+kv('Stay type',d.type)+kv('Pool',d.pool)+kv('Asked about',d.unit);
    const box=document.createElement('div'); box.id='hsGuest';
    box.innerHTML=`<div class="sec"><h4>Stage</h4></div><button type="button" class="stg" data-h="stage"><i style="background:${e(S.color)}"></i>${e(S.label)}<span>Change</span></button>
      <div class="sec"><h4>Stay details</h4>${embedded?'<a role="button" tabindex="0" data-h="edit">Edit</a>':''}</div>${kvs?`<div class="hkv">${kvs}</div>`:'<div class="none">The guest has not shared dates yet.</div>'}
      ${A?`<div class="sec"><h4>Find a stay</h4>${F.lead===String(l.Id)?'':'<a role="button" tabindex="0" data-h="find">Check dates</a>'}</div><div class="slot"></div>
      <div class="sec"><h4>Bookings (${L.length})</h4><a role="button" tabindex="0" data-h="book">＋ Booking</a></div>
      ${L.slice(0,6).map(b=>{ const [t,c]=tag(b), m=b.money, got=m.received-m.refunded, w=m.total?Math.max(0,Math.min(100,Math.round(got/m.total*100))):0; return `<button type="button" class="bk" data-bk="${b.id}"><div><b>${e(unit(b.unit_id))}</b><span class="lbl hs ${c}">${e(t)}</span></div><div><span>${e(short(b.check_in))} – ${e(short(b.check_out))} · ${e(b.ref)}</span><b>${e(money(m.total,b.currency))}</b></div>${b.status==='cancelled'?'':`<div class="bar"><i style="width:${w}%"></i></div><div><span>Received ${e(money(got,b.currency))}</span><span>${due(b)?'Due '+e(money(due(b),b.currency)):b.status==='inquiry'?'Not confirmed':'Paid in full'}</span></div>`}</button>`; }).join('')||'<div class="none">No bookings yet.</div>'}
      ${cur$.length>1?`<div class="none">Stayed or booked ${cur$.length} times 🌿</div>`:''}`:''}
      <div class="sec"><h4>Tags</h4><a role="button" tabindex="0" data-h="tag">Add</a></div>${tags.length?`<div class="tags">${tags.map(t=>`<span>${e(t)}</span>`).join('')}</div>`:'<div class="none">No tags</div>'}`;
    if(F.lead===String(l.Id)&&F.el) box.querySelector('.slot')?.appendChild(F.el);   // the same form: what was typed stays
    $i('hsGuest')?.remove();
    const head=p.querySelector('.info-head'); head?head.insertAdjacentElement('afterend',box):p.prepend(box);
    const click=ev=>{ const x=ev.target.closest('[data-h],[data-bk]'); if(!x) return; ev.preventDefault(); x.dataset.bk?parent$('openBooking',{id:Number(x.dataset.bk)}):act(x.dataset.h,l,primary(l)); };
    box.onclick=click; box.onkeydown=ev=>{ if(ev.target.matches('a[data-h]')&&(ev.key==='Enter'||ev.key===' ')) click(ev); };
  }

  /* ── Bot line, header buttons, ☰ in the reply box ── */
  function paintBot(){
    const l=cur(), top=document.querySelector('#main .chat-top'); let b=$i('hsBot');
    let human=true; try{ human=!l||takenOver(l)||isPersonal(l); }catch(_){}
    if(!top||human){ b?.remove(); return; }
    if(!b){ b=document.createElement('div'); b.id='hsBot'; b.innerHTML=`${IC.bot}<span>The bot is replying</span><button type="button">Take over</button>`; b.querySelector('button').onclick=()=>toggleHandover(); }
    if(b.previousElementSibling!==top) top.insertAdjacentElement('afterend',b);
  }
  const focusOn=()=>H.classList.contains('hs-focus');
  function setFocus(on){ if(on&&!cur()) return; H.classList.toggle('hs-focus',on); paintBtns(); }
  function paintBtns(){
    const acts=document.querySelector('#main .chat-actions'); if(!acts||!isWide()) return;
    let b=$i('hsBtns'); if(!b){ b=document.createElement('span'); b.id='hsBtns'; acts.insertBefore(b,acts.firstChild); b.onclick=ev=>{ const x=ev.target.closest('button'); if(!x) return; if(x.dataset.b==='focus') setFocus(!focusOn()); else{ setFocus(false); toggleInfo(); } }; }
    const open=!focusOn()&&!$i('infoPanel')?.classList.contains('hidden');
    b.innerHTML=`<button type="button" data-b="focus" class="${focusOn()?'on':''}" aria-pressed="${focusOn()}" title="Only this conversation (\\)" aria-label="Only this conversation">${IC.focus}</button><button type="button" data-b="info" class="${open?'on':''}" aria-pressed="${open}" title="Guest and stay" aria-label="Guest and stay">${IC.panel}</button>`;
  }
  function paintMenu(){
    const w=$i('inputWrap'); if(!w||$i('hsMenuBtn')) return;
    const b=document.createElement('button'); b.type='button'; b.id='hsMenuBtn'; b.className='icon-btn'; b.title='Stay actions'; b.setAttribute('aria-label','Stay actions'); b.innerHTML=IC.menu; w.insertBefore(b,w.firstChild);
    b.onclick=ev=>{
      ev.stopPropagation(); if($i('hsMenu')){ $i('hsMenu').remove(); return; }
      const m=document.createElement('div'); m.id='hsMenu'; m.setAttribute('role','menu');
      m.innerHTML=[['tpl',IC.tpl,'Template message'],...(A?[['find',IC.now,'Find a stay'],['book',IC.soon,'New booking']]:[]),['r-ask',IC.all,'Ask stay details'],...(typeof hItinOn==='function'&&hItinOn()&&!isIg(cur())?[['itin',IC.spark,'AI itinerary']]:[]),['emoji',IC.smile,'Emoji'],['note',IC.note,'Internal note']].map(([k,i,t])=>`<button type="button" role="menuitem" data-m="${k}">${i}${t}</button>`).join('');
      ($i('composer')||w).appendChild(m);
      m.onclick=x=>{ const k=x.target.closest('[data-m]')?.dataset.m; if(!k) return; x.stopPropagation(); m.remove();
        if(k==='tpl') openTemplates(); else if(k==='itin') openHospItin(); else if(k==='emoji') togglePanel('emojiPanel'); else if(k==='note') setComposeMode('note'); else act(k,cur(),primary(cur())); };
      setTimeout(()=>document.addEventListener('click',()=>m.remove(),{once:true}));
    };
  }

  /* ── Styles ── */
  const css=document.createElement('style');
  css.textContent=`
#hsRow{display:flex;gap:6px;overflow-x:auto;padding:7px 12px;border-bottom:1px solid var(--line);scrollbar-width:none;flex:none;background:#fff}#hsRow::-webkit-scrollbar{display:none}
#hsRow button{border:1px solid var(--line);background:#fff;border-radius:18px;padding:5px 11px;font-size:12px;color:var(--muted);white-space:nowrap}#hsRow button.on{background:var(--wa-soft);border-color:var(--wa);color:var(--wa-dark);font-weight:600}
.lbl.hs{max-width:none;flex:none;background:#EFEBE2;color:#3F4A45;font-weight:600}.lbl.hs.ok{background:#DDF5E5;color:#166534}.lbl.hs.warn{background:#FAF0E0;color:#8A5A1E}.lbl.hs.bad{background:#FBE3E6;color:#9F1D34}
#hsStrip{background:#fff;border-bottom:1px solid var(--line);padding:9px 14px 10px;flex:none;font-size:12.5px}
#hsStrip .top{display:flex;align-items:center;gap:8px 20px;flex-wrap:wrap}#hsStrip .top>div>span{display:block;font-size:11px;color:var(--muted)}#hsStrip .top>div>b{font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums}
#hsStrip .acts{margin-left:auto;display:flex;gap:6px}#hsStrip button{border:1px solid var(--line);background:#fff;border-radius:9px;padding:6px 11px;font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap}#hsStrip button:hover{border-color:var(--wa)}#hsStrip button.p{background:var(--wa);border-color:var(--wa);color:#fff}
#hsStrip .steps{display:flex;margin-top:9px}#hsStrip .steps div{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;position:relative;font-size:10.5px;color:#8B8F86}#hsStrip .steps div::before{content:"";position:absolute;top:4px;left:-50%;width:100%;height:2px;background:var(--line)}#hsStrip .steps div:first-child::before{display:none}
#hsStrip .steps i{width:10px;height:10px;border-radius:50%;background:#fff;border:2px solid #D8CDB9;position:relative;z-index:1}#hsStrip .steps .d{color:var(--muted)}#hsStrip .steps .d i{background:var(--wa);border-color:var(--wa)}#hsStrip .steps .d::before{background:var(--wa)}#hsStrip .steps .cur{color:var(--wa-dark);font-weight:600}#hsStrip .steps .cur i{background:#B9803A;border-color:#B9803A}
#hsStrip .qa{display:flex;gap:6px;margin-top:9px;overflow-x:auto;scrollbar-width:none}#hsStrip .qa::-webkit-scrollbar{display:none}#hsStrip .qa button{border-radius:18px;font-weight:500;padding:5px 11px}
#hsBot{display:flex;align-items:center;justify-content:center;gap:10px;background:var(--wa-soft);color:var(--wa-dark);font-size:12px;font-weight:600;padding:4px 12px;flex:none;border-bottom:1px solid var(--line)}#hsBot button{border:1px solid var(--wa);background:#fff;color:var(--wa-dark);border-radius:14px;padding:3px 11px;font-size:11.5px;font-weight:600}
#hsGuest{padding-bottom:12px;border-bottom:1px solid var(--line)}#hsGuest .sec{display:flex;align-items:center;justify-content:space-between;margin:16px 16px 6px}#hsGuest .sec h4{margin:0}#hsGuest .sec a{font-size:12.5px;color:var(--wa-dark);font-weight:600;cursor:pointer;padding:3px 0}
#hsGuest .none{margin:0 16px;color:var(--muted);font-size:12.5px}#hsGuest .hkv{display:grid;grid-template-columns:92px 1fr;gap:5px 10px;margin:0 16px;font-size:13px}#hsGuest .hkv span{color:var(--muted)}#hsGuest .hkv b{font-weight:500}
#hsGuest .stg{display:flex;align-items:center;gap:8px;width:calc(100% - 32px);margin:0 16px;border:1px solid var(--line);border-radius:10px;background:#fff;padding:9px 11px;font-size:13px;font-weight:600;color:var(--ink)}#hsGuest .stg i{width:9px;height:9px;border-radius:50%}#hsGuest .stg span{margin-left:auto;font-weight:500;color:var(--muted);font-size:12px}
#hsGuest .bk{display:block;width:calc(100% - 32px);margin:6px 16px;text-align:left;border:1px solid var(--line);border-radius:12px;background:#fff;padding:10px 12px;font-size:12.5px;color:var(--ink)}#hsGuest .bk:hover,#hsGuest .stg:hover{border-color:var(--wa)}#hsGuest .bk div{display:flex;justify-content:space-between;align-items:center;gap:8px;font-variant-numeric:tabular-nums}#hsGuest .bk div+div{margin-top:5px}#hsGuest .bk div>span:not(.lbl){color:var(--muted);font-size:11.5px}#hsGuest .bk .bar{height:5px;border-radius:4px;background:#EFEBE2;overflow:hidden;justify-content:flex-start}#hsGuest .bar i{height:100%;background:var(--wa)}
#hsGuest .tags{display:flex;flex-wrap:wrap;gap:6px;margin:0 16px}#hsGuest .tags span{border:1px solid var(--line);border-radius:7px;padding:3px 8px;font-size:12px;background:var(--paper)}
.hs-find{margin:0 16px;border:1px solid var(--line);border-radius:12px;background:var(--paper);padding:10px;font-size:12.5px}.hs-find form{display:grid;grid-template-columns:1fr 1fr;gap:8px}.hs-find form label{display:grid;gap:3px;font-size:11.5px;color:var(--muted);min-width:0}.hs-find input:not([type=checkbox]){font:inherit;font-size:13px;color:var(--ink);padding:7px 8px;border:1px solid var(--line);border-radius:8px;background:#fff;min-width:0;width:100%}
.hs-find button{border:1px solid var(--line);background:#fff;border-radius:8px;padding:7px 10px;font-size:12px;font-weight:600;color:var(--ink)}.hs-find button.p{background:var(--wa);border-color:var(--wa);color:#fff}.hs-find .res>button{width:100%;margin-top:8px}.hs-find p{margin:10px 0 0}.hs-find .err{color:#9F1D34}
.hs-find .opt{display:flex;align-items:center;gap:8px;margin-top:8px;background:#fff;border:1px solid var(--line);border-radius:10px;padding:8px}.hs-find .opt label{display:flex;align-items:center;gap:8px;flex:1;min-width:0;cursor:pointer}.hs-find .opt span{flex:1;min-width:0}.hs-find .opt small{display:block;color:var(--muted)}.hs-find .num{font-variant-numeric:tabular-nums;white-space:nowrap}
#hsMenu{position:absolute;bottom:calc(100% + 6px);left:8px;z-index:40;min-width:220px;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 34px rgba(50,38,18,.18);padding:6px}#hsMenu button{display:flex;gap:10px;align-items:center;width:100%;border:0;background:none;text-align:left;border-radius:8px;padding:9px 10px;font-size:13.5px;color:var(--ink)}#hsMenu button:hover{background:var(--wa-soft);color:var(--wa-dark)}#hsMenuBtn{flex:none}
#hsFolders,#hsHead,#hsBtns{display:none}
html.skin-h .ai-itin-btn:not(.sec){background:var(--wa);border-color:var(--wa)}html.skin-h .ai-itin-btn.sec{color:var(--wa-dark);border-color:var(--wa)}
html.hs4 #app{grid-template-columns:226px minmax(300px,360px) minmax(0,1fr);max-width:none;box-shadow:none}html.hs4.hs-rail #app{grid-template-columns:60px minmax(300px,360px) minmax(0,1fr)}
html.hs4 :is(#filters,#hsRow,#stageRow,.side-top){display:none!important}html.hs4 .sidebar .search-wrap{position:absolute;visibility:hidden;pointer-events:none}html.hs4.hs-search .sidebar .search-wrap{position:relative;visibility:visible;pointer-events:auto}html.hs4 .sidebar .flt-btn{display:none}
html.hs4 #hsFolders{display:flex;flex-direction:column;min-height:0;overflow:auto;background:#FBF8F1;border-right:1px solid var(--line);padding:8px 8px 16px;font-size:13.5px}
#hsFolders .fh{display:flex;align-items:center;gap:8px;padding:4px 4px 10px 10px}#hsFolders .fh b{flex:1;font:600 16px Lora,Georgia,serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
:is(#hsFolders,#hsHead) .ib,#hsBtns button{position:relative;width:34px;height:34px;display:grid;place-items:center;border:0;background:none;border-radius:8px;color:var(--muted);flex:none;padding:0}:is(#hsFolders,#hsHead) .ib:is(:hover,.on),#hsBtns button:is(:hover,.on){background:var(--wa-soft);color:var(--wa-dark)}
#hsFolders .fd{display:flex;align-items:center;gap:10px;width:100%;border:0;background:none;border-radius:9px;padding:7px 10px;color:var(--ink);text-align:left;flex:none}#hsFolders .fd:hover{background:#F3EDE0}#hsFolders .fd.on{background:var(--wa-soft);color:var(--wa-dark);font-weight:600}
#hsFolders .ic{width:18px;display:grid;place-items:center;color:var(--muted);flex:none}#hsFolders .ic i{width:9px;height:9px;border-radius:50%}#hsFolders .on .ic{color:var(--wa-dark)}#hsFolders .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hsFolders .n{font-size:11.5px;color:var(--muted);font-variant-numeric:tabular-nums}#hsFolders .n:is(.hot,.red){background:var(--wa);color:#fff;border-radius:10px;padding:0 7px;font-weight:600}#hsFolders .n.red{background:#B4233C}#hsFolders .sec{margin:14px 10px 4px;font-size:12px;color:var(--muted);font-weight:600}
html.hs-rail #hsFolders{padding:8px 6px 16px}html.hs-rail #hsFolders .fh{justify-content:center;padding:0 0 8px}html.hs-rail #hsFolders :is(.fh b,.t){display:none}html.hs-rail #hsFolders .fd{justify-content:center;padding:10px 0;position:relative}html.hs-rail #hsFolders .n{position:absolute;top:0;right:1px;font-size:10px;line-height:15px;padding:0 4px}html.hs-rail #hsFolders .n:not(.hot,.red){display:none}html.hs-rail #hsFolders .sec{font-size:0;height:1px;background:var(--line);margin:8px 6px;flex:none}
html.hs4 #hsHead{display:flex;align-items:center;gap:4px;height:52px;padding:0 8px 0 12px;border-bottom:1px solid var(--line);background:#fff;flex:none}#hsHead .sp{flex:1}#hsHead .tools{display:flex}#hsHead .own button{height:30px;border:1px solid var(--line);border-radius:15px}
#hsHead .seg{display:flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;flex:none}#hsHead .seg button{border:0;background:#fff;padding:6px 10px;font-size:12px;color:var(--muted)}#hsHead .seg button.on{background:var(--wa-soft);color:var(--wa-dark);font-weight:600}
html.hs4 #hsBtns{display:flex;gap:2px}html.hs4 .main:has(#infoPanel:not(.hidden)){padding-right:320px}html.hs4 .info-panel{top:0!important;width:320px;box-shadow:none}html.hs4 .main:has(#infoPanel:not(.hidden)) .to-bottom{right:340px}
html.hs4.hs-focus #app{grid-template-columns:minmax(0,1fr)!important}html.hs4.hs-focus :is(#hsFolders,#sidebar,.info-panel){display:none!important}html.hs4.hs-focus .main{padding-right:0!important}
#hsFolders button:focus-visible,#hsHead button:focus-visible,#hsStrip button:focus-visible,#hsGuest :focus-visible,#hsRow button:focus-visible{outline:2px solid #B9803A;outline-offset:1px}
/* Laptop with the guest column open: the conversation is narrow, so the name keeps its place and the strip gets shorter */
@media(max-width:1300px){html.hs4 .main:has(#infoPanel:not(.hidden)) :is(#callBtn,#waBtn,#hsStrip .steps){display:none!important}html.hs4 .main:has(#infoPanel:not(.hidden)) .hdr-ctl .t{display:none}}
@media(max-width:700px){#hsStrip .steps,#hsStrip .hide-s{display:none}#hsStrip .acts{margin-left:0}#hsStrip button,#hsRow button{min-height:36px}}`;
  document.head.appendChild(css);

  /* ── Wiring ── */
  function after(name,fn){ const f=window[name]; if(typeof f!=='function') return; window[name]=function(){ const r=f.apply(this,arguments); try{ fn(); }catch(x){ console.error(x); } return r; }; }
  const openChat=()=>{ try{ paintBot(); strip(); paintBtns(); }catch(x){ console.error(x); } };
  function repaint(){ try{ paintNav(); renderContacts(); openChat(); paintGuest(); }catch(x){ console.error(x); } }
  function setWide(){ H.classList.toggle('hs4',wide.matches); H.classList.toggle('hs-rail',wide.matches&&railOn()); if(!wide.matches) H.classList.remove('hs-focus','hs-search'); if(clientRecordReady()) paintNav(); openChat(); }
  const clientRecordReady=()=>{ try{ return !!clientRecord; }catch(_){ return false; } };
  // renderFilters runs on every list refresh: the folders follow it, at most once per frame.
  let navT=0; after('renderFilters',()=>{ cancelAnimationFrame(navT); navT=requestAnimationFrame(paintNav); });
  after('renderHeaderCtl',openChat); after('renderInfo',()=>{ paintGuest(); strip(); }); after('toggleInfo',paintBtns); after('closeConversation',()=>H.classList.remove('hs-focus'));
  window.lvOnThread=()=>{ $i('hsMenu')?.remove(); paintMenu(); openChat(); if(isWide()) toggleInfo(innerWidth>=1300&&pref('lv_chats_info',innerWidth>=1500)); };
  document.addEventListener('keydown',ev=>{ if(ev.key!=='\\'||ev.ctrlKey||ev.metaKey||ev.altKey||!isWide()||ev.target.closest?.('input,textarea,select,[contenteditable]')) return; ev.preventDefault(); setFocus(!focusOn()); });
  // The skin saved something: a booking or payment (stays), or this guest's details (lead).
  window.addEventListener('message',ev=>{ if(ev.source!==window.parent||ev.data?.source!=='lv-dashboard') return; if(ev.data.stays) load(true); if(ev.data.sync&&cur()&&String(cur().Id)===String(ev.data.sync)) fetchNotes(cur()); });
  wide.addEventListener('change',setWide); setWide();
  // The bookings are asked for once the page has its session and its first list.
  const wait=setInterval(()=>{ if(!clientRecordReady()||$i('app').classList.contains('hidden')) return; clearInterval(wait); stageCache={}; repaint(); load(true); },150);
  setInterval(()=>{ if(!document.hidden&&A) load(); if(!document.hidden) try{ strip(); }catch(_){} },120000);
})();
