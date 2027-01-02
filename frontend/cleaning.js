/* ── CLEANING (cleaning.html) ─────────────────────────────────────────────────────────────────────
   One page, two shapes: the 'cleaning' skin (whole app, existing pages framed inside), and the
   "Cleaning" tab of the Classic dashboard (?embed=1). Everything on it comes from GET /cleaning/data;
   amounts, states and who may see what are worked out by the Worker (cloudflare-worker/cleaning.js).
   D.role: owner | accounts | supervisor | '' — the Worker leaves out what a role may not see. ── */
const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev', NC=WORKER+'/nocodb', CLIENTS='mxl33bg4wi70fqj', SKIN='cleaning';
const qs=new URLSearchParams(location.search), EMBED=qs.get('embed')==='1';
if(EMBED) document.body.classList.add('embed');
let token=(EMBED&&qs.get('token'))||localStorage.getItem('lv_session')||'', me='', client={}, D=null, page='today', q='';
let by={}, week='', who='', month='', busyLoad=false, wired=false, updReady=false, ed=null;

/* ── Helpers ── */
const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const low=v=>String(v??'').trim().toLowerCase(), parse=(v,d)=>{ try{ return (typeof v==='string'?JSON.parse(v||'null'):v)??d; }catch(e){ return d; } };
const num=v=>Number(v)||0, r2=n=>Math.round(num(n)*100)/100, plural=(n,w)=>`${n} ${w}${n===1?'':'s'}`;
const money=n=>{ const c=D?.currency||'INR'; try{ return new Intl.NumberFormat(c==='INR'?'en-IN':'en-US',{style:'currency',currency:c,minimumFractionDigits:Number.isInteger(r2(n))?0:2,maximumFractionDigits:Number.isInteger(r2(n))?0:2}).format(r2(n)); }catch(e){ return c+' '+r2(n); } };
const addDays=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
const fd=(d,o={day:'numeric',month:'short'})=>d?new Date(d+'T00:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',...o}):'';
const mname=m=>fd(m+'-01',{month:'long',year:'numeric'}), prevM=m=>addDays(m+'-01',-1).slice(0,7), nextM=m=>addDays(m+'-28',5).slice(0,7);
const hm24=t=>new Date(t).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:D.tz}), clock=t=>t?tm(hm24(t)):'—';
const tm=t=>{ if(!t) return ''; const [h,m]=t.split(':').map(Number); return `${h%12||12}:${String(m).padStart(2,'0')} ${h<12?'AM':'PM'}`; };   // 09:00 → 9:00 AM
const hrs=m=>`${Math.floor(m/60)}h${m%60?' '+m%60+'m':''}`, nowMin=()=>{ const [h,m]=hm24(new Date()).split(':').map(Number); return h*60+m; }, mins=t=>num(t.slice(0,2))*60+num(t.slice(3,5));
function toast(t,err){ const e=document.createElement('div'); e.className='toast'+(err?' err':''); e.textContent=t; $('toasts').replaceChildren(e); setTimeout(()=>e.remove(),err?7000:3500); }
async function api(url,o={}){ const r=await fetch(url,{...o,headers:{Authorization:'Bearer '+token,...(o.body?{'Content-Type':'application/json'}:{})}}), d=await r.json().catch(()=>({})); if(!r.ok) throw Object.assign(new Error(d.error||d.message||d.msg||'HTTP '+r.status),{status:r.status,code:d.code}); return d; }
const post=(p,b)=>api(WORKER+'/cleaning/'+p,{method:'POST',body:JSON.stringify(b||{})});
// Save, read everything again, then say what happened. Returns the answer, or null when it failed.
async function save(btn,p,b,msg){
  if(btn) btn.disabled=true;
  try{ const d=await post(p,b); await load(); if(msg) toast(typeof msg==='function'?msg(d):d.pending?'Sent to the owner to say yes':msg); if(d.send&&!d.send.ok) manual(d.send); return d; }
  catch(e){ toast(e.message,1); return null; } finally{ if(btn) btn.disabled=false; }
}
const wa=(phone,text)=>`https://wa.me/${String(phone||'').replace(/\D/g,'')}?text=${encodeURIComponent(text)}`;
// WhatsApp could not deliver it by itself: the ready text, to send from one's own phone.
function manual(s){ modal('Send this message yourself',`<p class="note">${esc(s.note)}</p><div class="fd"><label for="mtxt">Message</label><textarea id="mtxt" rows="6" readonly>${esc(s.text)}</textarea></div>`,`<button class="btn" data-act="copy" data-v="${esc(s.text)}">Copy</button>${s.phone?`<a class="btn pri" target="_blank" rel="noopener" href="${esc(wa(s.phone,s.text))}">Open WhatsApp</a>`:''}`); }
const F=(id,label,o={})=>`<div class="fd"${o.style?` style="${o.style}"`:''}><label for="${id}">${label}</label>${o.opts?`<select id="${id}">${o.opts.map(([v,l])=>`<option value="${esc(v)}" ${String(v)===String(o.v??'')?'selected':''}>${esc(l)}</option>`).join('')}</select>`:o.area?`<textarea id="${id}" placeholder="${esc(o.ph||'')}">${esc(o.v)}</textarea>`:`<input id="${id}" type="${o.type||'text'}" value="${esc(o.v)}" placeholder="${esc(o.ph||'')}" ${o.attr||''}>`}${o.help?`<small>${o.help}</small>`:''}</div>`;
const V=id=>$(id)?.type==='checkbox'?$(id).checked:$(id)?.value.trim();
const CK=(id,label,on)=>`<label class="ck"><input type="checkbox" id="${id}" ${on?'checked':''}><span>${label}</span></label>`;
const B=(act,label,v='',cls='')=>`<button class="btn ${cls}" data-act="${act}" data-v="${esc(v)}">${label}</button>`;
function modal(title,body,foot='',wide){ $('modal').innerHTML=`<div class="mbg"><div class="modal ${wide?'wide':''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="mh"><h2>${esc(title)}</h2><button class="x" data-act="close" aria-label="Close">✕</button></div><div class="mb">${body}</div><div class="mf">${foot}</div></div></div>`; $('modal').querySelector('.mb input:not([type=checkbox]),.mb select,.mb textarea,.x')?.focus(); }
const close=()=>{ $('modal').innerHTML=''; ed=null; };
const card=(t,body,right='')=>`<section class="card"><div class="card-h"><h2>${t}</h2>${right}</div>${body}</section>`;
const table=(head,rows,empty)=>rows.length?`<div class="tw"><table class="cards"><thead><tr>${head.map(h=>`<th class="${h[0]==='#'?'n':''}">${h.replace('#','')}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`:`<p class="empty">${empty}</p>`;
const tag=(t,c='')=>`<span class="tag ${c}">${esc(t)}</span>`;
const hit=(...a)=>!q||low(a.join(' ')).includes(q);

/* ── Names ── */
const cust=id=>by.customers.get(id)||{name:'?'}, site=id=>by.sites.get(id)||{name:'?'}, person=id=>by.staff.get(id)||{name:'?'}, con=id=>by.contracts.get(id)||{name:'?',lines:[]};
const lineOf=v=>con(v.contract_id).lines.find(l=>l.id===v.line_id)||{}, crew=v=>v.staff.map(s=>person(s.staff_id).name).join(', ')||'No cleaner';
const boss=()=>D.role==='owner', moneyRole=()=>['owner','accounts'].includes(D.role);
const isLate=v=>v.date===D.today&&v.status==='scheduled'&&nowMin()>mins(v.start_time)+num(D.config.grace_minutes);
const openProblem=v=>v.confirm_state==='problem'&&!v.problem_fixed_at;
const VS={scheduled:['Not started yet',''],in_progress:['Cleaning now','amber'],done:['Done, please check','blue'],approved:['Checked, OK','green'],missed:['Missed','red'],cancelled:['Cancelled','']};
const vtag=v=>isLate(v)?tag('Late, not started','red'):tag(...VS[v.status])+(v.invoice_id?' '+tag('Billed','green'):'')+(openProblem(v)?' '+tag('Problem','red'):v.confirm_state==='confirmed'?' '+tag('Customer is happy','green'):'');
const kinds={repeat:'Done again',addon:'Added job'};
// What a supervisor should look at before approving.
function flags(v){
  const f=[]; for(const s of v.staff){ const n=person(s.staff_id).name; if(!s.in_at) f.push(`${n} did not press Start work`); if(s.in_note) f.push(`${n}: ${s.in_note}`); if(s.late) f.push(`${n} was late`); }
  if(!v.photos.length) f.push('No photos'); for(const p of v.photos) if(p.ai_ok===0) f.push(`Photo check: ${p.ai_note}`);
  if(openProblem(v)) f.push(`Customer: ${v.problem}`); if(v.minutes&&v.worked&&v.worked<v.minutes*v.staff.filter(s=>s.in_at).length*.6) f.push(`Short job: ${hrs(v.worked)} of ${hrs(v.minutes*v.staff.filter(s=>s.in_at).length)} planned`);
  return f;
}

/* ── Boot ── */
async function boot(){
  if(!token){ if(!EMBED) location.replace('dashboard.html'); else $('splash').textContent='Sign in again.'; return; }
  try{ const m=await api(WORKER+'/session/me'); client=m.client||{}; me=low(m.email); client.Id=client.Id||m.client_id;
    if(!EMBED&&m.session_token&&!window.LV_IMPERSONATING){ token=m.session_token; localStorage.setItem('lv_session',token); } if(!EMBED){ localStorage.setItem('lv_cid',String(m.client_id)); if(me) localStorage.setItem('lv_me_email',me); } }
  catch(e){ if(e.status===401||e.status===403){ if(!EMBED) location.replace('dashboard.html'); else $('splash').textContent='Sign in again.'; return; } $('splash').innerHTML=`<div style="text-align:center"><p>Could not connect: ${esc(e.message)}</p><p style="margin-top:12px">${B('reload','Try again')}</p></div>`; wire(); return; }
  if(!EMBED&&qs.get('skin')!=='preview'&&String(client.custom_dashboard||'').trim()!==SKIN){ location.replace('dashboard.html'); return; }
  await load(); applyBrand(); $('splash').classList.add('hidden'); $('app').classList.remove('hidden'); wire();
  const h=location.hash.slice(1); go(h&&pageOn(h)?h:D?.role||D?.off?'today':'inbox');
  setInterval(()=>{ if(!document.hidden&&!$('modal').innerHTML&&!typing()) load().then(render); },90000);
}
const typing=()=>page==='settings'||/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&!!document.activeElement.closest('#page');
async function load(){
  if(busyLoad) return; busyLoad=true;
  try{ D=await api(WORKER+'/cleaning/data'); index(); }
  catch(e){ if(e.code==='MODULE_OFF') D={off:true,role:''}; else if(!D) D={err:e.message,role:''}; else toast('Could not refresh: '+e.message,1); }
  finally{ busyLoad=false; }
  buildNav(); if(wired&&!$('modal').innerHTML) render();
}
function index(){ if(!D.role) return; for(const k of ['customers','sites','staff','contracts','visits']) by[k]=new Map(D[k].map(x=>[x.id,x])); week=week||monday(D.today); month=month||prevM(D.today.slice(0,7)); }
const monday=d=>addDays(d,-((new Date(d+'T00:00:00Z').getUTCDay()+6)%7));
function applyBrand(){
  const name=client.business_name||client.client_name||'Cleaning', c=client.brand_color, logo=client.brand_logo_url||client.logo_url||'';
  if(/^#[0-9a-f]{6}$/i.test(c||'')){ const n=parseInt(c.slice(1),16), mix=(t,p)=>'#'+[n>>16&255,n>>8&255,n&255].map(v=>Math.round(v+(t-v)*p).toString(16).padStart(2,'0')).join(''), s=document.documentElement.style; s.setProperty('--accent',c); s.setProperty('--accent-ink',mix(0,.25)); s.setProperty('--accent-soft',mix(255,.86)); }
  $('brand').innerHTML=(/^https:\/\//.test(logo)?`<img src="${esc(logo)}" alt="">`:`<div class="mark">${esc(name[0]||'C')}</div>`)+`<span>${esc(name)}</span>`; document.title=name+' · Cleaning';
  $('foot').innerHTML=`<b>${esc(me)}</b>${fullAccess()?'<a href="dashboard.html?classic=1">Full dashboard</a>':''}<button data-act="logout">Sign out</button>`;
}
const perms=()=>parse(client.team_permissions,{})||{}, isOwner=()=>!!me&&me===low(client.authentik_email), myPerm=()=>perms()[Object.keys(perms()).find(k=>low(k)===me)]||{};
const fullAccess=()=>isOwner()||['admin','general_manager'].includes(myPerm().role);

/* ── Pages and navigation ── */
const auth=()=>`client=${encodeURIComponent(client.Id)}&token=${encodeURIComponent(token)}&embed=1&fcframe=1`;
const MOD={inbox:{l:'WhatsApp',src:()=>`chats.html?${auth()}`,perm:'chats'}, campaigns:{l:'Send offers',src:()=>'broadcast.html?embed=1&fcframe=1&view=campaigns',perm:'broadcast'}, followups:{l:'Follow-ups',src:()=>'broadcast.html?embed=1&fcframe=1&view=followups',perm:'broadcast'},
  accounting:{l:'Accounting',src:()=>`accounting.html?${auth()}`,perm:'accounting',full:1,on:()=>low(client.accounting_enabled)==='yes'}, general:{l:'Account settings',src:()=>'dashboard.html?classic=1&setonly=1&page=settings',full:1}};
const PG={today:['Home',rToday],schedule:['Jobs',rSchedule],approvals:['Check work',rApprovals],extras:['Extra work',rExtras],staff:['Staff',rStaff],customers:['Customers',rCustomers],contracts:['Cleaning plans',rContracts],invoices:['Bills',rInvoices,1],payments:['Money received',rPayments,1],reports:['Am I losing money?',rReports,1],settings:['Settings',rSettings,2]};
const ICON={today:'🏠',schedule:'📅',approvals:'✅',customers:'👥',staff:'🧹',invoices:'🧾',inbox:'💬',reports:'🔎',campaigns:'📣',followups:'⏰',accounting:'📒',settings:'⚙️',general:'🔧'};
const NAV=['today','schedule','approvals','customers','staff','invoices','inbox'], MORE=['reports','campaigns','followups','accounting','settings','general'];
// Two pages that belong together share one menu item, with a switch between them on top.
const PAIR=[['approvals','extras','Finished jobs','Extra work'],['customers','contracts','Customers','Cleaning plans'],['invoices','payments','Bills','Money received']];
const pairOf=p=>PAIR.find(x=>x[0]===p||x[1]===p), homeOf=p=>pairOf(p)?.[0]||p;
let more=false;
function pageOn(p){
  if(MOD[p]){ const m=MOD[p], mods=myPerm().modules; return !EMBED&&(!m.full||fullAccess())&&(!m.on||m.on())&&(fullAccess()||!Array.isArray(mods)||mods.includes(m.perm)); }
  if(!PG[p]) return false; if(p==='today') return true; if(!D?.role) return false;
  if(p==='contracts'&&!D.contracts.length&&!moneyRole()) return false; return PG[p][2]===2?boss():PG[p][2]===1?moneyRole():true;
}
const counts=()=>!D?.role?{}:{approvals:D.visits.filter(v=>v.status==='done').length+(D.approvals||[]).filter(a=>a.status==='pending').length*boss()+D.extras.filter(x=>x.status==='reported').length,staff:D.leave.filter(l=>l.status==='pending').length};
function buildNav(){
  const n=counts(), at=homeOf(page), b=p=>`<button data-page="${p}" class="${p===at?'active':''}"><span class="ic" aria-hidden="true">${ICON[p]}</span>${esc(MOD[p]?.l||PG[p][0])}${n[p]?`<span class="cnt">${n[p]}</span>`:''}</button>`, rest=MORE.filter(pageOn), open=more||rest.includes(page);
  $('nav').innerHTML=NAV.filter(pageOn).map(b).join('')+(rest.length?`<button data-act="more" aria-expanded="${open}"><span class="ic" aria-hidden="true">${open?'▾':'▸'}</span>More</button>${open?rest.map(b).join(''):''}`:''); $('tabs').innerHTML=[...NAV,...MORE].filter(p=>PG[p]&&pageOn(p)).map(b).join('');
  document.querySelectorAll('#bottom [data-page]').forEach(x=>{ x.classList.toggle('hidden',!pageOn(x.dataset.page)); x.classList.toggle('active',x.dataset.page===at); });
}
const frames={};
function go(p){
  if(!pageOn(p)) p='today'; page=p; q=''; $('q').value=''; $('side').classList.remove('open'); buildNav(); const m=MOD[p];
  $('title').textContent=m?.l||PG[homeOf(p)][0]; $('content').classList.toggle('framed',!!m); $('page').classList.toggle('hidden',!!m); $('frames').classList.toggle('hidden',!m); $('q').classList.toggle('hidden',!!m); $('content').scrollTop=0;
  if(m){ if(!frames[p]){ const f=frames[p]=document.createElement('iframe'); f.title=m.l; f.allow='clipboard-write; microphone'; f.src=m.src(); $('frames').append(f); } Object.values(frames).forEach(f=>f.classList.toggle('on',f===frames[p])); }
  if(!EMBED) try{ history.replaceState(null,'',location.pathname+location.search+'#'+p); }catch(e){}
  render();
}
function render(){
  if(!D||MOD[page]) return;
  $('page').innerHTML=D.off?card('Cleaning is switched off',fullAccess()?`<p>Switch it on to plan jobs, follow your staff and send bills.</p><p style="margin-top:12px">${B('enable','Switch on','','pri')}</p>`:'<p>Ask the account owner to switch it on.</p>')
    :D.err?card('Could not load',`<p>${esc(D.err)}</p><p style="margin-top:12px">${B('reload','Try again')}</p>`)
    :!D.role?card('No cleaning access yet','<p>Ask the owner to give you access: More → Settings.</p>'):pairTabs()+PG[page][1]();
}
const pairTabs=()=>{ const x=pairOf(page); return x&&pageOn(x[1])?`<div class="seg big"><button data-page="${x[0]}" class="${page===x[0]?'active':''}">${x[2]}</button><button data-page="${x[1]}" class="${page===x[1]?'active':''}">${x[3]}</button></div>`:''; };

/* ── Today ── */
function rToday(){
  const T=D.visits.filter(v=>v.date===D.today&&v.status!=='cancelled'), late=T.filter(isLate), done=T.filter(v=>['done','approved'].includes(v.status)), wait=D.visits.filter(v=>v.status==='done');
  const step=(ok,n,t,s,b)=>`<div class="step ${ok?'ok':''}"><span class="no">${ok?'✓':n}</span><div><b>${t}</b><br><span class="m">${s}</span></div>${ok?'':b}</div>`;
  if(!D.contracts.length) return card('Let’s start. Only 3 steps.',step(D.staff.length,1,'Add your cleaners','Just name and phone number.',B('person','Add a cleaner','','pri'))+step(false,2,'Add your first customer','We ask a few easy questions: who, where, which days, what price.',B('newcust','Add a customer','',D.staff.length?'pri':''))+step(false,3,'That’s all','Jobs are planned for you. Cleaners see them on their phone. Bills are made from the work they do.',''));
  const un=(D.unbilled||[]).reduce((t,x)=>t+x.amount,0), od=(D.invoices||[]).filter(i=>i.state==='overdue').reduce((t,i)=>t+i.balance,0);
  const item=(t,s,b)=>`<div class="item"><div><b>${t}</b><br><span class="m">${s}</span></div>${b}</div>`, L=[], place=v=>`${esc(cust(v.customer_id).name)}, ${esc(site(v.site_id).name)}`;
  for(const v of late) L.push(item(`${esc(crew(v))} has not started`,`${place(v)}, at ${tm(v.start_time)}`,B('replace','Send someone else',v.id,'pri')+B('visit','Open',v.id)));
  for(const v of D.visits.filter(v=>v.status==='scheduled'&&!v.staff.length&&v.date>=D.today&&v.date<=addDays(D.today,2)&&!late.includes(v))) L.push(item('No cleaner for this job',`${place(v)}, ${v.date===D.today?'today':fd(v.date)} at ${tm(v.start_time)}`,B('replace','Choose a cleaner',v.id,'pri')));
  for(const v of D.visits.filter(openProblem)) L.push(item('A customer is not happy',`${place(v)}, ${fd(v.date)}: ${esc(v.problem)}`,B('visit','Fix it',v.id,'pri')));
  if(wait.length) L.push(item(`${plural(wait.length,'finished job')} to check`,'Look at the photos and press OK. Then it goes on the bill.',B('page','Check now','approvals','pri')));
  for(const v of D.visits.filter(v=>v.status==='in_progress'&&v.date<D.today)) L.push(item(`${esc(crew(v))} forgot to press Finish work`,`${place(v)}, ${fd(v.date)}`,B('visit','Enter the time',v.id)));
  for(const v of D.visits.filter(v=>v.status==='missed'&&!v.invoice_id&&v.missed_by!=='customer'&&!D.visits.some(x=>x.repeat_of===v.id&&x.status!=='cancelled'))) L.push(item('A job was missed',`${place(v)}, ${fd(v.date)}. ${{credit:'Money will be taken off the bill, unless you do it again.',repeat:'You promised to do it again.'}[con(v.contract_id).missed_policy]||''}`,B('visit','Open',v.id)));
  for(const x of D.extras.filter(x=>x.status==='reported')) L.push(item(`Extra work needs a price: ${esc(x.description)}`,esc(cust(x.customer_id).name),B('extra','Set the price',x.id,'pri')));
  for(const l of D.leave.filter(l=>l.status==='pending')) L.push(item(`${esc(person(l.staff_id).name)} wants a holiday`,`${fd(l.from_date)}${l.to_date!==l.from_date?' to '+fd(l.to_date):''}${l.reason?', '+esc(l.reason):''}`,B('leaveok','Yes',l.id)+B('leaveno','No',l.id)));
  if(boss()) for(const a of D.approvals.filter(a=>a.status==='pending')) L.push(approvalItem(a));
  if(moneyRole()){ const m=prevM(D.today.slice(0,7)), n=D.invoices.filter(i=>i.status==='draft'&&i.period===m).length; if(n) L.push(item(`${plural(n,'bill')} for ${mname(m)} not sent yet`,boss()?'Look at each one and send it.':'The owner must OK them.',B('bills','Open bills',m,'pri'))); }
  const big=(a,v,i,l)=>`<button class="big" data-act="${a}" data-v="${v}"><span aria-hidden="true">${i}</span>${l}</button>`, k=(v,l,p,c='')=>`<button data-page="${p}" class="${c}"><b>${v}</b><span>${l}</span></button>`;
  return `<div class="bigs">${big('newcust','','➕','New customer')}${big('addvisit','','📅','Add a job')}${big('absent','','🤒','Cleaner is absent')}${moneyRole()?big('pay','','💵','Got a payment'):big('page','approvals','✅','Check work')}</div>
    ${card(L.length?'Do this now':'All good',L.length?L.slice(0,40).join('')+(L.length>40?`<p class="m">and ${L.length-40} more</p>`:''):'<p class="empty">Nothing needs you right now. 👍</p>')}
    <div class="kpis">${k(`${done.length} of ${T.length}`,'jobs done today','schedule')}${moneyRole()?k(money(un),'work done, not billed yet','reports',un?'warn':'')+k(money(od),'customers are late to pay','payments',od?'bad':''):k(wait.length,'jobs to check','approvals',wait.length?'warn':'')}</div>
    ${card('Today’s jobs',visitTable(T))}`;
}
const approvalItem=a=>`<div class="item"><div><b>${{rate:'New price?',discount:'Change a bill?',cancel:'Cancel a bill?'}[a.kind]||''}</b><br><span class="m">${esc(a.summary)}. Asked by ${esc(a.requested_by)}</span></div>${B('decide','Yes',a.id,'pri')}${B('refuse','No',a.id)}</div>`;
const visitTable=l=>table(['Time','Customer','Cleaner','Worked','Status'],l.filter(v=>hit(cust(v.customer_id).name,site(v.site_id).name,crew(v))).map(v=>`<tr data-act="visit" data-v="${v.id}" tabindex="0"><td>${tm(v.start_time)}</td><td><b>${esc(cust(v.customer_id).name)}</b><br><span class="m">${esc(site(v.site_id).name)} · ${esc(lineOf(v).service||'')}${kinds[v.kind]?' · '+kinds[v.kind]:''}</span></td><td>${esc(crew(v))}</td><td>${v.staff.filter(s=>s.in_at).map(s=>`${clock(s.in_at)} – ${clock(s.out_at)}`).join('<br>')||'—'}</td><td>${vtag(v)}</td></tr>`),'No jobs today.');

/* ── Schedule ── */
function rSchedule(){
  const days=[...Array(7)].map((_,i)=>addDays(week,i));
  return `<div class="bar"><div class="seg"><button data-act="week" data-v="-7" aria-label="Week before">‹</button><button data-act="week" data-v="0">This week</button><button data-act="week" data-v="7" aria-label="Next week">›</button></div><b>${fd(days[0])} – ${fd(days[6])}</b><select class="f" id="who" aria-label="Cleaner"><option value="">All cleaners</option>${D.staff.filter(s=>s.active).map(s=>`<option value="${s.id}" ${String(s.id)===who?'selected':''}>${esc(s.name)}</option>`).join('')}</select><span class="grow"></span>${B('absent','Cleaner is absent')}${B('addvisit','Add a job')}</div>
  <div class="week">${days.map(d=>`<div class="wd ${d===D.today?'now':''}"><h3>${fd(d,{weekday:'short',day:'numeric',month:'short'})}</h3>${D.visits.filter(v=>v.date===d&&(!who||v.staff.some(s=>String(s.staff_id)===who))&&hit(cust(v.customer_id).name,site(v.site_id).name,crew(v))).map(v=>`<button class="job ${v.status}" data-act="visit" data-v="${v.id}"><b>${tm(v.start_time)}</b> ${esc(cust(v.customer_id).name)}<br>${esc(site(v.site_id).name)}<br><span class="${v.staff.length?'m':'neg'}">${esc(crew(v))}</span>${isLate(v)?'<br><b class="neg">Not started</b>':v.status==='missed'?'<br>Missed':openProblem(v)?'<br><b class="neg">Problem</b>':''}</button>`).join('')}</div>`).join('')}</div><p class="m s">Jobs are planned for you until the end of next month. Press a job to change the time or the cleaner.</p>`;
}
const staffChecks=(sel,id='st')=>`<fieldset class="fd" style="border:0;padding:0"><legend class="s" style="font-weight:600;margin-bottom:4px">Who cleans?</legend><div class="days" id="${id}">${D.staff.filter(s=>s.active||sel.includes(s.id)).map(s=>`<label><input type="checkbox" value="${s.id}" ${sel.includes(s.id)?'checked':''}>${esc(s.name)}</label>`).join('')||'<span class="m">Add your cleaners first, on the Staff page.</span>'}</div></fieldset>`;
const checked=(id='st')=>[...document.querySelectorAll(`#${id} input:checked`)].map(x=>Number(x.value));
const photos=v=>v.photos.length?`<div class="ph">${v.photos.map(p=>`<a class="${p.ai_ok===0?'flag':''}" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.ai_note||'Open photo')}"><img src="${esc(p.url)}" alt="${esc(p.ai_note||'Work photo')}" loading="lazy"></a>`).join('')}</div>`:'';
const logOf=v=>v.staff.map(s=>`<div class="s">${esc(person(s.staff_id).name)}: ${s.in_at?`in ${clock(s.in_at)}, out ${clock(s.out_at)}${s.in_dist!=null?`, ${s.in_dist<1000?s.in_dist+' m':(s.in_dist/1000).toFixed(1)+' km'} from the site`:''}${s.checklist?.length?`, ${plural(s.checklist.length,'checklist item')} ticked`:''}`:'<span class="m">did not start</span>'}</div>`).join('');
function openVisit(id){
  const v=by.visits.get(Number(id)); if(!v) return; const c=con(v.contract_id), f=flags(v), open=['scheduled','in_progress','missed'].includes(v.status), b=[], loc=v.staff.some(s=>s.in_lat!=null)&&site(v.site_id).lat==null;
  if(v.status==='done') b.push(B('approve','Work is OK',v.id,'pri')); if(v.status==='approved'&&!v.invoice_id) b.push(B('unapprove','Not OK after all',v.id));
  if(open&&!v.invoice_id) b.push(B('byhand','Enter the time myself',v.id)); if(v.status==='scheduled') b.push(B('missed','Job was missed',v.id),B('vcancel','Cancel job',v.id,'red'));
  if((v.status==='missed'||v.confirm_state==='problem')&&!v.invoice_id) b.push(B('repeat','Do it again, free',v.id)); if(['done','approved'].includes(v.status)&&!v.confirm_state) b.push(B('vsend',v.sent_at?'Ask customer again':'Ask customer if OK',v.id));
  if(['scheduled','in_progress'].includes(v.status)&&!v.invoice_id) b.push(B('vsave','Save changes',v.id,'pri'));
  modal(`${site(v.site_id).name}, ${fd(v.date,{weekday:'long',day:'numeric',month:'long'})}`,`<div>${vtag(v)} ${kinds[v.kind]?tag(kinds[v.kind]):''} <span class="m">${esc(cust(v.customer_id).name)} · ${esc(lineOf(v).service||'')} · at ${tm(v.start_time)}, ${hrs(v.minutes)}</span></div>
    ${openProblem(v)?`<div class="note red"><b>The customer says:</b> ${esc(v.problem)}<div class="bar" style="margin-top:8px"><input class="f grow" id="pfix" placeholder="How did you fix it?" aria-label="How did you fix it?">${B('fixproblem','Problem is fixed',v.id)}</div></div>`:v.problem?`<div class="note ok">Problem fixed: ${esc(v.problem_note)}</div>`:''}
    ${v.status==='missed'?`<div class="note">Missed by ${v.missed_by==='customer'?'the customer':'us'}${v.reason?': '+esc(v.reason):''}. ${v.invoice_id?'':B('missed','Change',v.id,'sm')}</div>`:''}
    ${v.status==='done'&&f.length?`<div class="note"><b>Look at this first</b><br>${f.map(esc).join('<br>')}</div>`:''}
    ${v.staff.length&&v.status!=='scheduled'?`<div>${logOf(v)}${v.worked?`<div><b>${hrs(v.worked)}</b> staff time</div>`:''}</div>`:''}${v.report?`<div><b>Report</b><br>${esc(v.report).replace(/\n/g,'<br>')}</div>`:''}${photos(v)}
    ${loc?`<div>${B('siteloc','The cleaner is at the right place: save it on the map',v.id,'sm')}</div>`:''}
    ${v.status==='done'&&c.billing_mode==='per_hour'?F('bh','Hours to bill',{type:'number',attr:'step="0.25" min="0"',ph:String(r2(v.worked/60)),help:`Leave empty to use the time the cleaner worked.`}):''}
    ${['scheduled','in_progress'].includes(v.status)&&!v.invoice_id?`<div class="g2">${F('vd','Date',{type:'date',v:v.date})}${F('vt','Start',{type:'time',v:v.start_time})}</div>${staffChecks(v.staff.map(s=>s.staff_id))}<div id="sug">${B('suggest','Who is free?',v.id,'sm')}</div>${F('vn','Message for the cleaner',{v:v.note})}`:''}`,b.join(''),true);
}
async function suggestIn(id,box){
  box.innerHTML='<p class="m">Checking who is free…</p>';
  try{ const {list}=await post('suggest',{id:Number(id)}); box.innerHTML=list.length?list.map(s=>`<div class="item"><div><b>${esc(s.name)}</b><br><span class="m">${[s.distance!=null?`${(s.distance/1000).toFixed(1)} km away`:'',s.load?`${hrs(s.load)} planned that day`:'free all day',s.knows?'has cleaned here before':''].filter(Boolean).join(' · ')}</span></div>${B('give','Send',id+':'+s.staff_id)}</div>`).join(''):'<p class="note">Nobody else is free at that time.</p>'; }catch(e){ box.innerHTML=`<p class="note red">${esc(e.message)}</p>`; }
}

/* ── Approvals ── */
function rApprovals(){
  const l=D.visits.filter(v=>v.status==='done'&&hit(cust(v.customer_id).name,site(v.site_id).name,crew(v))), clean=l.filter(v=>!flags(v).length), pend=boss()?D.approvals.filter(a=>a.status==='pending'):[];
  return `${pend.length?card('Needs your yes or no',pend.map(approvalItem).join('')):''}${card(l.length?plural(l.length,'finished job')+' to check':'Finished jobs',l.length?l.map(v=>{ const f=flags(v); return `<div class="item"><div><b>${esc(site(v.site_id).name)}</b> <span class="m">${esc(cust(v.customer_id).name)} · ${fd(v.date)}</span><br>${logOf(v)}${f.length?`<div class="neg s">${f.map(esc).join('<br>')}</div>`:''}<div style="margin-top:6px">${photos(v)}</div></div>${openProblem(v)?'':B('approve','Work is OK',v.id,'pri')}${B('visit','Open',v.id)}</div>`; }).join(''):'<p class="empty">Nothing to check. 👍</p>',clean.length>1?B('approveall',`All ${clean.length} without problems are OK`):'')}`;
}

/* ── Contracts ── */
const MODES={monthly:['Same price every month','month'],per_visit:['Price for each job','job'],per_hour:['Price for each hour','hour of one cleaner']}, DAYS=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const rateNow=(l,d=D.today)=>{ let r=l.rates?.[0]; for(const x of [...(l.rates||[])].sort((a,b)=>a.from<b.from?-1:1)) if(x.from<=d) r=x; return r?.rate; };
const live=l=>!l.to||l.to>=D.today;
function rContracts(){
  return card('Cleaning plans',table(['Customer','Days','Cleaner',...(moneyRole()?['Price']:[]),''],D.contracts.filter(c=>hit(c.name,cust(c.customer_id).name)).map(c=>{ const ended=c.end_date&&c.end_date<D.today, L=c.lines.filter(live); return `<tr ${moneyRole()?`data-act="contract" data-v="${c.id}" tabindex="0"`:''}><td><b>${esc(c.name)}</b><br><span class="m">${esc(cust(c.customer_id).name)}</span></td><td>${L.map(l=>`${esc(l.service)}, ${esc(site(l.site_id).name)}: ${l.weekdays.length===7?'every day':l.weekdays.map(d=>DAYS[d]).join(', ')||'when you add a job'} at ${tm(l.time)}`).join('<br>')}</td><td>${esc([...new Set(L.flatMap(l=>l.staff_ids))].map(i=>person(i).name).join(', ')||'—')}</td>${moneyRole()?`<td>${L.map(l=>`${money(rateNow(l))} a ${MODES[c.billing_mode][1]}`).join('<br>')}</td>`:''}<td>${ended?tag('Ended'):c.end_date?tag('Ends '+fd(c.end_date),'amber'):''}</td></tr>`; }),'No plans yet. Add a customer and we ask for the days and the price.'),moneyRole()?B('contract','Add a plan','','pri'):'');
}
function openContract(id){
  if(!D.customers.length) return toast('Add a customer first',1);
  const c=by.contracts.get(Number(id)); ed=c?{...c,lines:c.lines.filter(live).map(l=>({...l,rate:rateNow(l,'9999-12-31')}))}:{customer_id:D.customers[0].id,billing_mode:'monthly',missed_policy:'credit',tax_pct:0,billing_day:1,due_days:7,start_date:D.today,checklist:[],lines:[{weekdays:[1,3,5],time:'09:00',minutes:120,staff_ids:[],rate:'',service:D.config.services[0]||''}]}; drawContract();
}
function drawContract(){
  const c=ed, sites=D.sites.filter(s=>s.customer_id===Number(c.customer_id)&&s.active), open=$('adv')?.open;
  modal(c.id?c.name:'New cleaning plan',`<div class="g2">${F('kc','Customer',{v:c.customer_id,opts:D.customers.filter(x=>x.active||x.id===c.customer_id).map(x=>[x.id,x.name])})}${F('km','How do they pay?',{v:c.billing_mode,opts:Object.entries(MODES).map(([k,[l]])=>[k,l])})}</div>
    ${sites.length?'':`<p class="note">This customer has no place to clean yet. ${B('site','Add a place','c'+c.customer_id,'sm')}</p>`}
    ${c.lines.map((l,i)=>`<div class="line" data-line="${i}"><div class="g3">${F('ls'+i,'Place',{v:l.site_id,opts:sites.map(s=>[s.id,s.name])})}${F('lv'+i,'Work',{v:l.service,attr:'list="svc"'})}${F('lr'+i,`Price for each ${MODES[c.billing_mode][1]} (${D.currency})`,{type:'number',v:l.rate,attr:'min="0" step="any"'})}</div>
      ${dayPick('ld'+i,l.weekdays)}<div class="g2">${F('lt'+i,'Start time',{type:'time',v:l.time})}${F('lm'+i,'How long?',{v:l.minutes,opts:lengths(l.minutes)})}</div>${staffChecks(l.staff_ids||[],'lp'+i)}${c.lines.length>1?`<div>${B('delline','Remove',i,'sm red')}</div>`:''}</div>`).join('')}<datalist id="svc">${D.config.services.map(s=>`<option>${esc(s)}</option>`).join('')}</datalist><div>${B('addline','Add another place or other days')}</div>
    ${c.id?F('kf','A new price starts on',{type:'date',v:c.rate_from||nextM(D.today.slice(0,7))+'-01',help:`Only if you changed the price. Work before this day keeps the old price.${boss()?'':' The owner must say yes.'}`}):''}
    <details class="adv" id="adv" ${open?'open':''}><summary>More options (you can skip these)</summary><div class="g2">${F('ks','Starts',{type:'date',v:c.start_date})}${F('ke','Ends',{type:'date',v:c.end_date,help:'Leave empty if it goes on.'})}${F('kp','If we miss a job',{v:c.missed_policy,opts:[['credit','Take money off the bill'],['repeat','Do the job again'],['none','Nothing']],help:'Only when they pay the same price every month.'})}${F('kt',esc(D.config.tax_label||'Tax')+' %',{type:'number',v:c.tax_pct,attr:'min="0" step="any"'})}${F('kb','Make the bill on day',{type:'number',v:c.billing_day,attr:'min="1" max="28"',help:'Of the next month'})}${F('kd','Days to pay',{type:'number',v:c.due_days,attr:'min="0"'})}</div>${F('kn','Name of this plan',{v:c.name,ph:'Same as the customer'})}${F('ki','What is included',{area:1,v:c.inclusions,ph:'Cleaners see this on the job'})}${F('kl','Things to tick off, one on each line',{area:1,v:(c.checklist||[]).join('\n'),help:'Leave empty to use the list in Settings.'})}</details>`,B('close','Cancel')+B('ksave','Save','','pri'),true);
}
const dayPick=(id,sel)=>`<fieldset class="fd" style="border:0;padding:0"><legend class="s" style="font-weight:600;margin-bottom:4px">Which days?</legend><div class="days" id="${id}">${[1,2,3,4,5,6,0].map(d=>`<label><input type="checkbox" value="${d}" ${sel.includes(d)?'checked':''}>${DAYS[d]}</label>`).join('')}</div></fieldset>`;
const lengths=m=>[...new Set([30,60,90,120,180,240,300,360,480,600,720,num(m)||120])].sort((a,b)=>a-b).map(x=>[x,x<60?x+' minutes':x%60?`${Math.floor(x/60)} hours ${x%60} min`:plural(x/60,'hour')]);

/* ── New customer, one easy question at a time ──
   Nothing is saved before the last step. If saving stops half way, the ids already made are kept in wz,
   so pressing Save again goes on from there and makes nothing twice. */
let wz=null;
function openWizard(){ const last=D.contracts.at(-1); wz={step:1,name:'',phone:'',place:'Home',address:'',access:'',days:[],time:'09:00',minutes:120,staff:[],start:D.today,mode:last?.billing_mode||'monthly',price:'',tax:last?.tax_pct||0,service:D.config.services[0]||'Cleaning'}; drawWizard(); }
const wizSteps=()=>moneyRole()?4:2;
const wizSays=()=>`${esc(wz.name)}: ${wz.days.length===7?'every day':[1,2,3,4,5,6,0].filter(d=>wz.days.includes(d)).map(d=>DAYS[d]).join(', ')} at ${tm(wz.time)}. ${wz.staff.length?esc(wz.staff.map(i=>person(i).name).join(' and '))+' will clean.':'No cleaner chosen yet.'}`;
function drawWizard(){
  $('toasts').innerHTML='';
  const w=wz, n=wizSteps(), last=w.step===n, body=[,
    ()=>F('w1','Customer’s name',{v:w.name})+F('w2','WhatsApp number',{v:w.phone,type:'tel',help:'Bills and messages go here. Outside your country, start with + and the country code.'}),
    ()=>F('w3','What do you call this place?',{v:w.place,ph:'Home, Office, Shop'})+F('w4','Address',{v:w.address,ph:'Building, flat, street'})+F('w5','How does the cleaner get in?',{v:w.access,ph:'Key with the guard (not needed)'}),
    ()=>dayPick('w6',w.days)+`<div class="g2">${F('w7','Start time',{type:'time',v:w.time})}${F('w8','How long?',{v:w.minutes,opts:lengths(w.minutes)})}</div>`+staffChecks(w.staff,'w9')+F('w10','First day',{type:'date',v:w.start}),
    ()=>`<p class="note ok">${wizSays()}</p><fieldset class="fd" style="border:0;padding:0"><legend class="s" style="font-weight:600;margin-bottom:4px">How do they pay?</legend><div class="pick" id="w11">${[['monthly','Same price every month','Like 800 a month'],['per_visit','Price for each job','Like 100 each time you clean'],['per_hour','Price for each hour','Like 35 for one cleaner, one hour']].map(([v,l,e])=>`<label><input type="radio" name="wm" value="${v}" ${w.mode===v?'checked':''}><b>${l}</b><span class="m">${e}</span></label>`).join('')}</div></fieldset><div class="g2">${F('w12',`Price (${D.currency})`,{type:'number',v:w.price,attr:'min="0" step="any" inputmode="decimal"'})}${F('w13',esc(D.config.tax_label||'Tax')+' % to add',{type:'number',v:w.tax,attr:'min="0" step="any"',help:'Write 0 if you don’t charge it.'})}</div>`][w.step]();
  modal(['','Who is the customer?','Where do you clean?','When, and who cleans?','What is the price?'][w.step],`<div class="m s">Step ${w.step} of ${n}</div><div class="prog"><i style="width:${w.step/n*100}%"></i></div>${body}${last&&n===2?'<p class="note">The owner adds the days and the price.</p>':''}`,(w.step>1?B('wback','Back'):'')+(last?B('wsave','Save','','pri'):B('wnext','Next','','pri')));
}
function readWizard(){
  const w=wz; if(w.step===1) Object.assign(w,{name:V('w1'),phone:V('w2')}); else if(w.step===2) Object.assign(w,{place:V('w3'),address:V('w4'),access:V('w5')});
  else if(w.step===3) Object.assign(w,{days:checked('w6'),time:V('w7'),minutes:Number(V('w8')),staff:checked('w9'),start:V('w10')}); else Object.assign(w,{mode:document.querySelector('#w11 input:checked')?.value||'monthly',price:V('w12'),tax:V('w13')});
}
function wizWrong(){ const w=wz; return w.step===1?(!w.name?'Write the customer’s name':w.phone.replace(/\D/g,'').length<7&&'Write the full WhatsApp number'):w.step===2?!w.place&&'Write a name for the place, like Home':w.step===3?(!w.days.length?'Choose the days':!w.time?'Choose the start time':!w.start&&'Choose the first day'):!(num(w.price)>0)&&'Write the price'; }
function wizNext(){ readWizard(); const e=wizWrong(); if(e) return toast(e,1); wz.step++; drawWizard(); }
async function wizSave(b){
  readWizard(); const e=wizWrong(), w=wz; if(e) return toast(e,1); b.disabled=true;
  try{
    w.cid=(await post('customer',{id:w.cid,name:w.name,phone:w.phone,active:true})).id;
    w.sid=(await post('site',{id:w.sid,customer_id:w.cid,name:w.place,address:w.address,access_notes:w.access,radius:150,active:true})).id;
    let d=null; if(moneyRole()) d=await post('contract',{customer_id:w.cid,name:w.name,billing_mode:w.mode,start_date:w.start,missed_policy:'credit',tax_pct:w.tax||0,billing_day:1,due_days:7,checklist:[],lines:[{site_id:w.sid,service:w.service,weekdays:w.days,time:w.time,minutes:w.minutes,rate:w.price,staff_ids:w.staff}]});
    await load(); close(); render(); toast(d?`Saved. ${plural(d.visits,'job')} planned.`:'Customer saved');
  }catch(x){ toast(x.message,1); b.disabled=false; }
}
function readContract(){
  Object.assign(ed,{customer_id:Number(V('kc')),name:V('kn'),start_date:V('ks'),end_date:V('ke'),billing_mode:V('km'),missed_policy:V('kp'),billing_day:V('kb'),due_days:V('kd'),tax_pct:V('kt'),inclusions:V('ki'),checklist:V('kl').split('\n')}); if($('kf')) ed.rate_from=V('kf');
  ed.lines=ed.lines.map((l,i)=>({...l,site_id:Number(V('ls'+i)),service:V('lv'+i),rate:V('lr'+i),weekdays:checked('ld'+i),time:V('lt'+i),minutes:V('lm'+i),staff_ids:checked('lp'+i)}));
}

/* ── Customers and sites ── */
function rCustomers(){
  return card('Customers',table(['Customer','WhatsApp','Places we clean',''],D.customers.filter(c=>hit(c.name,c.phone,...D.sites.filter(s=>s.customer_id===c.id).map(s=>s.name))).map(c=>`<tr><td><b>${esc(c.name)}</b>${c.active?'':' '+tag('Inactive')}<br><span class="m">${esc(c.address)}</span></td><td>${c.phone?'+'+esc(c.phone):'<span class="neg">No number</span>'}</td><td>${D.sites.filter(s=>s.customer_id===c.id).map(s=>`<button class="btn sm" data-act="site" data-v="${s.id}">${esc(s.name)}</button>${s.lat==null?' <span class="m s">not on the map yet</span>':''}`).join('<br>')}</td><td class="n">${B('site','Add a place','c'+c.id,'sm')} ${B('customer','Edit',c.id,'sm')}</td></tr>`),'No customers yet.'),B('newcust','New customer','','pri'));
}
function openCustomer(id){ const c=by.customers.get(Number(id))||{active:1}; modal(c.id?c.name:'New customer',`<div class="g2">${F('cn','Name',{v:c.name})}${F('cp','WhatsApp number',{v:c.phone?'+'+c.phone:'',type:'tel',ph:'With country code'})}${F('ce','Email',{v:c.email,type:'email'})}${F('cx','Tax number',{v:c.tax_no})}</div>${F('ca','Billing address',{v:c.address})}${F('co','Notes',{area:1,v:c.notes})}${c.id?CK('cv','Active',c.active):''}`,B('close','Cancel')+B('csave','Save',c.id||'','pri')); }
function openSite(v){ const s=v[0]==='c'?{customer_id:Number(v.slice(1)),radius:150,active:1}:by.sites.get(Number(v)); modal(s.id?s.name:'New place for '+cust(s.customer_id).name,`${F('sn','Name of the place',{v:s.name,ph:'Home, Office, Marina flat 1204'})}${F('sa','Address',{v:s.address})}<div class="g2">${F('sl','Place on the map',{v:s.lat!=null?`${s.lat}, ${s.lng}`:'',ph:'25.0805, 55.1403',help:'You can leave this empty. After the first job, press one button to save it. Or copy the two numbers from Google Maps.'})}${F('sr','How near must the cleaner be? (metres)',{type:'number',v:s.radius,attr:'min="30" max="2000"'})}</div>${F('sk','How does the cleaner get in?',{area:1,v:s.access_notes,ph:'Reception on the ground floor, ask for the key'})}${s.id?CK('sv','Active',s.active):''}`,B('close','Cancel')+B('ssave','Save',v,'pri')); }

/* ── Staff ── */
const staffLink=()=>new URL('cleaning-staff.html?c='+D.client_id,location.href).href;
function rStaff(){
  const m=[D.today.slice(0,7),prevM(D.today.slice(0,7))].includes(month)?month:D.today.slice(0,7), S=D.sheets[m]||{}, P=D.leave.filter(l=>l.status==='pending');
  return `${P.length?card('Holiday requests',P.map(l=>`<div class="item"><div><b>${esc(person(l.staff_id).name)}</b><br><span class="m">${fd(l.from_date)} to ${fd(l.to_date)}${l.reason?', '+esc(l.reason):''}</span></div>${B('leaveok','Yes',l.id,'pri')}${B('leaveno','No',l.id)}</div>`).join('')):''}
  ${card('Your cleaners',table(['Name','Phone','This month','',''],D.staff.filter(s=>hit(s.name,s.phone)).map(s=>{ const t=D.sheets[D.today.slice(0,7)]?.[s.id]||{}; return `<tr><td><b>${esc(s.name)}</b>${s.active?'':' '+tag('Inactive')}<br><span class="m">${esc(s.skills)}</span></td><td>+${esc(s.phone)}</td><td>${plural(t.jobs||0,'job')}, ${hrs(t.minutes||0)}</td><td>${s.consent_at?'':tag('Not using the app yet','amber')}</td><td class="n">${s.active?B('code','Send login',s.id,'sm'):''} ${B('person','Edit',s.id,'sm')}</td></tr>`; }),'No cleaners yet.'),B('person','Add a cleaner','','pri'))}
  ${card('Hours for salary',`<div class="bar" style="margin-bottom:8px"><div class="seg">${[prevM(D.today.slice(0,7)),D.today.slice(0,7)].map(x=>`<button data-act="month" data-v="${x}" class="${x===m?'active':''}">${mname(x)}</button>`).join('')}</div><span class="grow"></span>${B('csv','Download (Excel)',m)}</div>${table(['Name','#Days','#Hours','#Overtime','#Holidays','#Late','#Absent','#Complaints'],D.staff.filter(s=>S[s.id]&&(s.active||S[s.id].days)).map(s=>{ const t=S[s.id]; return `<tr><td><b>${esc(s.name)}</b></td>${[['Days',t.days],['Hours',hrs(t.minutes)],['Overtime',hrs(t.overtime)],['Holidays',t.leave],['Late',t.late],['Absent',t.absent],['Complaints',t.problems]].map(([l,x])=>`<td class="n" data-l="${l}">${x}</td>`).join('')}</tr>`; }),'No hours yet.')}<p class="m s" style="margin-top:8px">Overtime = more than ${D.config.day_hours} hours in one day.</p>`)}`;
}
const LANG=[['en','English'],['hi','Hindi'],['ml','Malayalam'],['ta','Tamil'],['bn','Bengali'],['ar','Arabic']];
function openPerson(id){ const s=by.staff.get(Number(id))||{active:1,language:'en'}; modal(s.id?s.name:'New cleaner',`<div class="g2">${F('pn','Name',{v:s.name})}${F('pp','Phone number',{v:s.phone?'+'+s.phone:'',type:'tel',help:'They use this number to open the app.'})}${F('pl','Language',{v:s.language,opts:LANG})}${F('ph','Where they live, on the map',{v:s.lat!=null?`${s.lat}, ${s.lng}`:'',ph:'25.08, 55.14',help:'Optional. Used to suggest someone nearby.'})}</div>${F('pk','Skills or notes',{v:s.skills})}${s.id?CK('pv','Active',s.active)+'<p class="m s">Untick this when someone leaves. They can’t open the app, and are taken off coming jobs.</p>':''}`,B('close','Cancel')+B('psave','Save',s.id||'','pri')); }
const latlng=t=>{ const m=String(t||'').match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/); return m?{lat:m[1],lng:m[2]}:{lat:'',lng:''}; };

/* ── Extra work ── */
const XS={reported:['Needs a price','amber'],sent:['Asked the customer','blue'],approved:['Customer said yes','green'],declined:['Customer said no','red'],cancelled:['Stopped','']};
function rExtras(){ return card('Extra work',table(['Work','Customer','#Price','Status',''],D.extras.filter(x=>hit(x.description,cust(x.customer_id).name)).map(x=>`<tr><td><b>${esc(x.description)}</b><br><span class="m">${x.staff_id?`Reported by ${esc(person(x.staff_id).name)}`:''}${x.done_on?` Done ${fd(x.done_on)}`:''}</span></td><td>${esc(cust(x.customer_id).name)}<br><span class="m">${esc(site(x.site_id).name)}</span></td><td class="n">${x.unit_price?`${money(x.unit_price*x.qty)}${x.qty!==1?`<br><span class="m">${x.qty} × ${money(x.unit_price)}</span>`:''}`:'—'}</td><td>${tag(...XS[x.status])}${x.invoice_id?' '+tag('Billed','green'):x.done_on?' '+tag('Done','green'):''}</td><td class="n">${x.invoice_id?'':x.status==='approved'&&!x.done_on?B('xdone','It is done',x.id,'sm'):['reported','sent'].includes(x.status)?B('extra',x.status==='sent'?'Change or ask again':'Set the price',x.id,'sm')+' '+B('xcancel','Stop',x.id,'sm'):''}</td></tr>`),'No extra work yet. Cleaners send it from their phone.')+'<p class="m s" style="margin-top:8px">The customer gets a WhatsApp with the price and says yes or no. After yes, and when it is done, it goes on the bill.</p>',B('extra','Add extra work','','pri')); }
function openExtra(id){
  const x=D.extras.find(x=>x.id===Number(id)), P=D.config.price_list, opts=[['','Choose…'],...P.map(p=>[p.name,`${p.name}, ${money(p.price)}`]),...(moneyRole()?[['*','Another price']]:[])];
  if(!x&&!D.contracts.length) return toast('Add a customer with a cleaning plan first',1);
  modal(x?'Price for extra work':'New extra work',`${x?`<p class="m">${esc(cust(x.customer_id).name)}, ${esc(site(x.site_id).name)}</p>`:F('xk','For which customer?',{opts:D.contracts.flatMap(c=>D.sites.filter(s=>s.customer_id===c.customer_id&&s.active).map(s=>[c.id+':'+s.id,`${c.name}, ${s.name}`]))})}${F('xd','What is it?',{v:x?.description})}<div class="g3">${F('xp','Price from your list',{opts,v:P.find(p=>p.price===x?.unit_price)?.name||(x?.unit_price?'*':'')})}${moneyRole()?F('xu',`Price each (${D.currency})`,{type:'number',v:x?.unit_price||'',attr:'min="0" step="any"'}):''}${F('xq','Quantity',{type:'number',v:x?.qty||1,attr:'min="0" step="any"'})}</div>${!P.length&&!moneyRole()?'<p class="note">There is no price list yet. Ask the owner to add one in Settings.</p>':''}`,B('close','Cancel')+B('xsave','Ask the customer',x?.id||'','pri'));
}

/* ── Invoices ── */
const IS={draft:['Not sent yet','amber'],unpaid:['Sent, waiting for money','blue'],part:['Part paid','blue'],overdue:['Late to pay','red'],paid:['Paid','green'],cancelled:['Cancelled','']}, itag=i=>tag(i.state==='unpaid'&&!i.sent_at?'Ready, not sent':IS[i.state][0],IS[i.state][1]);
function rInvoices(){
  const l=D.invoices.filter(i=>(q||i.period===month)&&hit(i.number,cust(i.customer_id).name)), sum=f=>l.filter(f).reduce((t,i)=>t+i.total,0);
  return `<div class="bar"><div class="seg"><button data-act="mstep" data-v="-1" aria-label="Month before">‹</button><button data-act="month" data-v="${month}" class="active">${mname(month)}</button><button data-act="mstep" data-v="1" aria-label="Next month">›</button></div><span class="grow"></span>${B('drafts',`Make bills for ${fd(month+'-01',{month:'long'})}`,month,'pri')}</div>
    ${card(`Sent: ${money(sum(i=>i.status==='issued'))}. Not sent yet: ${money(sum(i=>i.status==='draft'))}`,table(['Bill','Customer','#Total','#Left to pay','Status'],l.map(i=>`<tr data-act="invoice" data-v="${i.id}" tabindex="0"><td><b>${esc(i.number||'New bill')}</b><br><span class="m">${mname(i.period)}</span></td><td>${esc(cust(i.customer_id).name)}<br><span class="m">${esc(con(i.contract_id).name)}</span></td><td class="n">${money(i.total)}</td><td class="n" data-l="Left to pay">${i.status==='issued'?money(i.balance):'—'}</td><td>${itag(i)}${i.status==='draft'&&i.warnings.length?`<br><span class="neg s">${i.warnings.reduce((t,w)=>t+w.count,0)} to check</span>`:''}${i.due_date&&i.status==='issued'?`<br><span class="m s">pay by ${fd(i.due_date)}</span>`:''}</td></tr>`),'No bills for this month yet. They are made for you when the month ends. You only look and press Send.'))}`;
}
function openInvoice(id){
  const i=D.invoices.find(x=>x.id===Number(id)); if(!i) return; const cu=cust(i.customer_id), draft=i.status==='draft', pend=D.approvals.filter(a=>a.status==='pending'&&a.ref_id===i.id&&['discount','cancel'].includes(a.kind)), foot=[];
  if(draft){ foot.push(B('icancel','Delete',i.id,'red'),B('adjust','Discount or extra charge',i.id)); if(boss()) foot.push(B('issue',cu.phone?'Send this bill':'Bill is OK',i.id,'pri')); }
  if(i.status==='issued'){ foot.push(B('icancel','Cancel bill',i.id,'red'),`<a class="btn" href="${esc(i.link)}" target="_blank" rel="noopener">See what the customer sees</a>`,B('isend',i.sent_at?'Send again':'Send',i.id)); if(i.balance>0) foot.push(...(i.sent_at?[B('iremind','Remind',i.id)]:[]),B('pay','Got the money',i.id,'pri')); }
  modal(`${i.number||'New bill'}, ${cu.name}, ${mname(i.period)}`,`<div>${itag(i)} ${i.cancel_reason?esc(i.cancel_reason):''}</div>${pend.map(a=>`<p class="note">Waiting for the owner: ${esc(a.summary)}</p>`).join('')}${draft&&i.warnings.length?`<div class="note"><b>Look at this first</b>${i.warnings.map(w=>`<div>${w.count} ${esc(w.text)} ${w.kind.startsWith('extra')?'':(w.ids||[]).slice(0,6).filter(x=>by.visits.has(x)).map(x=>B('visit',fd(by.visits.get(x).date),x,'sm')).join(' ')}</div>`).join('')}</div>`:''}
    <table>${[...i.lines,...i.adjustments].map(l=>`<tr><td>${esc(l.label)}${l.qty&&l.kind!=='fee'?`<br><span class="m">${l.qty} × ${money(l.price)}${l.visit_ids?` · ${l.visit_ids.filter(x=>by.visits.has(x)).map(x=>fd(by.visits.get(x).date)).join(', ')}`:''}</span>`:''}${draft&&l.kind==='adjust'?` ${B('unadjust','Take off',i.id+':'+l.id,'sm')}`:''}</td><td class="n ${l.amount<0?'neg':''}">${money(l.amount)}</td></tr>`).join('')}${i.tax?`<tr><td>${esc(D.config.tax_label)} ${i.tax_pct}%</td><td class="n">${money(i.tax)}</td></tr>`:''}<tr><td><b>Total</b></td><td class="n"><b>${money(i.total)}</b></td></tr>${i.paid?`<tr><td>Paid</td><td class="n">${money(i.paid)}</td></tr><tr><td><b>Left to pay</b></td><td class="n"><b>${money(i.balance)}</b></td></tr>`:''}</table>
    ${draft?`<p class="m s">${boss()?'After you send it, these jobs can’t be changed.':'Only the owner can send this bill.'} ${cu.phone?'':'This customer has no WhatsApp number.'}</p>`:''}`,foot.join(''),true);
}

/* ── Payments ── */
const PM={cash:'Cash',bank:'Bank transfer',upi:'UPI',card:'Card',cheque:'Cheque',online:'Online link'};
function rPayments(){
  const held=D.payments.filter(p=>p.staff_id&&!p.handed_over_at&&!p.reversed_at), owed=new Map(); for(const i of D.invoices) if(i.balance>0) owed.set(i.customer_id,(owed.get(i.customer_id)||0)+i.balance);
  return `${held.length?card('Cash your cleaners are holding',held.map(p=>`<div class="item"><div><b>${esc(person(p.staff_id).name)}: ${money(p.amount)}</b><br><span class="m">${esc(cust(p.customer_id).name)}, ${fd(p.paid_on)}</span></div>${B('handover','They gave it to me',p.id)}</div>`).join(''),`<b>${money(held.reduce((t,p)=>t+p.amount,0))}</b>`):''}
  <div class="g2" style="align-items:start">${card('Who has to pay you',table(['Customer','#Amount',''],[...owed].sort((a,b)=>b[1]-a[1]).filter(([c])=>hit(cust(c).name)).map(([c,n])=>`<tr><td><b>${esc(cust(c).name)}</b></td><td class="n">${money(n)}</td><td class="n">${B('pay','Got the money','c'+c,'sm')}</td></tr>`),'Nobody owes you money. 👍'))}${card('Paid too much',table(['Customer','#Amount'],Object.entries(D.credit).filter(([,n])=>n>0).map(([c,n])=>`<tr><td>${esc(cust(Number(c)).name)}</td><td class="n">${money(n)}</td></tr>`),'Nobody. If a customer pays too much, it comes off the next bill.'))}</div>
  ${card('Money received',table(['Date','Customer','How','#Amount',''],D.payments.filter(p=>hit(cust(p.customer_id).name,p.ref)).slice(0,200).map(p=>`<tr><td>${fd(p.paid_on)}</td><td><b>${esc(cust(p.customer_id).name)}</b><br><span class="m">${esc(D.invoices.find(i=>i.id===p.invoice_id)?.number||'')}</span></td><td>${PM[p.method]||''}${p.staff_id?`, ${esc(person(p.staff_id).name)}`:''}<br><span class="m">${esc(p.ref)}</span></td><td class="n">${p.reversed_at?`<s>${money(p.amount)}</s><br>${tag('Undone','red')}`:money(p.amount)}</td><td class="n"><a class="btn sm" href="${esc(p.link)}" target="_blank" rel="noopener">Receipt</a> ${p.reversed_at?'':B('reverse','Undo',p.id,'sm')}</td></tr>`),'No money received yet.'),B('pay','Got a payment','','pri'))}`;
}
function openPay(v){
  const inv=D.invoices.find(i=>i.id===Number(v)), c=inv?.customer_id||(v[0]==='c'?Number(v.slice(1)):D.customers[0]?.id); if(!c) return toast('Add a customer first',1); const open=D.invoices.filter(i=>i.customer_id===c&&i.balance>0);
  modal('Got a payment',`${F('yc','Customer',{v:c,opts:D.customers.map(x=>[x.id,x.name])})}<div class="g2">${F('yi','For which bill?',{v:inv?.id||open[0]?.id||'',opts:[...open.map(i=>[i.id,`${i.number}, ${money(i.balance)} left`]),['','Their oldest bill']]})}${F('ya',`Amount (${D.currency})`,{type:'number',v:(inv||open[0])?.balance||'',attr:'min="0" step="any"'})}${F('ym','How did they pay?',{opts:Object.entries(PM).filter(([k])=>k!=='online')})}${F('yd','Date',{type:'date',v:D.today})}</div>${F('yr','Note',{ph:'Not needed'})}${CK('ys','Send the customer a receipt on WhatsApp',true)}`,B('close','Cancel')+B('ysave','Save','','pri'));
}

/* ── Reports ── */
function rReports(){
  const ms=[prevM(D.today.slice(0,7)),D.today.slice(0,7)], m=ms.includes(month)?month:ms[0], R=D.reconcile[m]||[], inv=k=>D.invoices.find(i=>i.contract_id===k&&i.period===m&&i.status!=='cancelled'), old=k=>D.compare.find(x=>x.contract_id===k&&x.period===m)?.amount;
  const both=D.contracts.filter(c=>old(c.id)!=null&&inv(c.id)), diff=both.reduce((t,c)=>t+inv(c.id).total-old(c.id),0), seg=`<div class="seg">${ms.map(x=>`<button data-act="month" data-v="${x}" class="${x===m?'active':''}">${mname(x)}</button>`).join('')}</div>`;
  return `${card(`Work done but not billed: ${money(D.unbilled.reduce((t,x)=>t+x.amount,0))}`,table(['Date','Customer','Work','Why not?','#Amount'],D.unbilled.filter(x=>hit(cust(x.customer_id).name)).map(x=>`<tr ${x.type==='visit'?`data-act="visit" data-v="${x.id}" tabindex="0"`:''}><td>${fd(x.date)||'—'}</td><td>${esc(cust(x.customer_id).name)}</td><td>${x.type==='visit'?'Cleaning':x.type==='extra'?`Extra work: ${esc(x.text)}`:`Monthly price, ${mname(x.text)}`}</td><td>${x.problem?tag('Customer has a problem','red'):!x.approved?tag(x.type==='extra'?'Not done yet':'You did not check it','amber'):tag(x.type==='month'?'Bill not sent':'Waiting for the bill','blue')}</td><td class="n">${money(x.amount)}</td></tr>`),'All your work is billed. 👍'))}
  ${card('Jobs planned, done and billed',table(['Customer','#Planned','#Done','#Billed','#Missed',''],R.filter(r=>r.planned||r.done).map(r=>`<tr><td><b>${esc(con(r.contract_id).name)}</b></td>${[['Planned',r.planned],['Done',r.done],['Billed',r.billed],['Missed',r.missed]].map(([l,x])=>`<td class="n" data-l="${l}">${x}</td>`).join('')}<td>${r.done>r.billed?`<span class="neg">${plural(r.done,'job')} done but ${r.billed} billed</span>`:''}</td></tr>`),'No jobs in this month.'),seg)}
  ${card('Compare with your old way',`<p class="m" style="margin-bottom:8px">For one month, type what you billed the old way. You see at once if you were losing money.</p>${table(['Customer','#Old way','#This app','#Difference'],D.contracts.filter(c=>inv(c.id)||old(c.id)!=null).map(c=>{ const i=inv(c.id), o=old(c.id), d=i&&o!=null?r2(i.total-o):null; return `<tr><td><b>${esc(c.name)}</b></td><td class="n"><input class="f" style="width:120px;text-align:right" type="number" min="0" step="any" value="${o??''}" data-old="${c.id}" data-m="${m}" aria-label="Old way, ${esc(c.name)}"></td><td class="n" data-l="This app">${i?money(i.total):'No bill yet'}</td><td class="n" data-l="Difference">${d==null?'—':`<b>${d>0?'+':''}${money(d)}</b>`}</td></tr>`; }),'Make the bills for this month first.')}${both.length?`<p style="margin-top:8px"><b>${diff>0?`${money(diff)} was missing from the old bills`:diff<0?`The old bills were ${money(-diff)} higher`:'Both give the same total'}</b> across ${plural(both.length,'plan')}.</p>`:''}`,seg)}
  ${card('Who changed what',table(['When','Who','What'],D.audit.slice(0,60).map(a=>`<tr><td class="s">${fd(a.at.slice(0,10))} ${clock(a.at)}</td><td class="s">${esc(a.who)}</td><td><b>${esc(a.action)}</b> <span class="m">${esc(a.detail)}</span></td></tr>`),'Nothing yet.'))}`;
}

/* ── Settings ── */
function rSettings(){
  const c=D.config, team=[...new Set(String(client.team_emails||'').split(/[,\s;]+/).concat(Object.keys(perms())).map(low).filter(e=>e.includes('@')&&e!==low(client.authentik_email)))], full=e=>['admin','general_manager'].includes(perms()[Object.keys(perms()).find(k=>low(k)===e)]?.role);
  return `${card('Who can do what',`<p class="m" style="margin-bottom:8px"><b>Supervisor</b>: sends cleaners and checks work. Can’t see prices or bills.<br><b>Office</b>: makes plans and bills. You say yes to new prices, discounts and cancelled bills.<br>Cleaners are added on the Staff page, not here.</p>${team.map(e=>`<div class="item"><div>${esc(e)}</div>${full(e)?tag('Full access'):`<select class="f" data-role="${esc(e)}" aria-label="Role of ${esc(e)}">${[['','No access'],['supervisor','Supervisor'],['accounts','Office']].map(([v,l])=>`<option value="${v}" ${(c.roles[e]||'')===v?'selected':''}>${l}</option>`).join('')}</select>`}</div>`).join('')||'<p class="empty">No teammates yet. Add them in More → Account settings → Team.</p>'}`)}
  ${card('Extra work prices',F('gp','One on each line, like: Sofa cleaning = 150',{area:1,v:c.price_list.map(p=>`${p.name} = ${p.price}`).join('\n'),ph:'Sofa cleaning = 150'}))}
  ${card('How customers pay you',`${F('gn','Bank details (shown on every bill)',{area:1,v:c.pay_note,ph:'Bank name, account number'})}<div class="g2" style="margin-top:12px">${F('gu','UPI ID',{v:c.upi_id,help:'Only in India.'})}${F('gt','Name of the tax',{v:c.tax_label,ph:'VAT, GST'})}</div><div style="margin-top:12px">${F('gb','Your address and tax number (end of the bill)',{area:1,v:c.business_text})}</div>`)}
  ${card('What the app does for you',`<div style="display:grid;gap:10px">${CK('g3','After each job, ask the customer on WhatsApp if it was good',c.auto_confirm)}${CK('g4','Remind customers who are late to pay',c.auto_remind)}${CK('g1','Cleaners must take a photo before they finish',c.require_photo)}${CK('g2','Look at the photos and tell me about bad ones',c.ai_photos)}${CK('g5','Send me a short report every evening on WhatsApp',c.summary_on)}</div><div style="margin-top:10px;max-width:320px">${F('gw','My WhatsApp number for the report',{type:'tel',v:c.summary_phone})}</div>`)}
  <details class="adv card"><summary>More settings (you can skip these)</summary><div class="g2">${F('gs','Kinds of work, one on each line',{area:1,v:c.services.join('\n')})}${F('gc','Things cleaners tick off, one on each line',{area:1,v:c.checklist.join('\n')})}${F('gg','Tell me when a cleaner is late by (minutes)',{type:'number',v:c.grace_minutes})}${F('gh','Hours in a normal day',{type:'number',v:c.day_hours,help:'More than this is overtime.'})}${F('gr','Round work time to (minutes)',{type:'number',v:c.round_minutes,help:'When customers pay by the hour.'})}${F('gx','Evening report at (hour, 0 to 23)',{type:'number',v:c.summary_hour,attr:'min="0" max="23"'})}${F('gd','Remind this many days after the last day to pay',{v:c.remind_days.join(', ')})}${F('gi','Bill numbers start with',{v:c.invoice_prefix})}</div><p class="m s">The online payment link uses the Razorpay keys in Financial Planning, Settings.</p></details>
  <div class="bar">${B('gsave','Save settings','','pri')}<span class="grow"></span>${EMBED?'':B('skin','Change the look')}</div>`;
}
function saveSettings(btn){
  const lines=id=>V(id).split('\n').map(x=>x.trim()).filter(Boolean);
  const price_list=lines('gp').map(l=>{ const m=l.match(/^(.*?)\s*[=:]\s*([\d.,]+)\s*$/); return m?{name:m[1],price:num(m[2].replace(/,/g,''))}:null; }); if(price_list.includes(null)) return toast('Write each price as: name = price',1);
  save(btn,'config',{roles:{...D.config.roles,...Object.fromEntries([...document.querySelectorAll('[data-role]')].map(s=>[s.dataset.role,s.value]))},services:lines('gs'),checklist:lines('gc'),price_list,grace_minutes:V('gg'),day_hours:V('gh'),round_minutes:V('gr'),require_photo:V('g1'),ai_photos:V('g2'),auto_confirm:V('g3'),auto_remind:V('g4'),summary_on:V('g5'),invoice_prefix:V('gi'),tax_label:V('gt'),upi_id:V('gu'),remind_days:V('gd').split(/[,\s]+/).filter(Boolean).map(Number),business_text:V('gb'),pay_note:V('gn'),summary_phone:V('gw'),summary_hour:V('gx')},'Settings saved').then(d=>{ if(d) render(); });
}
// The module's switch lives on the account (NocoDB CLIENTS), like every other module.
async function enable(btn){
  btn.disabled=true;
  try{ const cols=(await api(`${NC}/api/v2/meta/tables/${CLIENTS}`)).columns||[]; if(!cols.some(c=>c.title==='cleaning_enabled')) await api(`${NC}/api/v2/meta/tables/${CLIENTS}/columns`,{method:'POST',body:JSON.stringify({column_name:'cleaning_enabled',title:'cleaning_enabled',uidt:'SingleLineText'})}).catch(()=>{});
    await api(`${NC}/api/v2/tables/${CLIENTS}/records`,{method:'PATCH',body:JSON.stringify({Id:Number(client.Id),cleaning_enabled:'Yes'})}); D=null; await load(); if(D?.off) toast('Saved. It can take a minute to switch on; reload then.'); render(); }
  catch(e){ toast(e.message,1); btn.disabled=false; }
}
function csv(m){
  const cell=v=>{ v=String(v??''); if(/^[=+\-@\t]/.test(v)) v="'"+v; return /[",\n]/.test(v)?`"${v.replace(/"/g,'""')}"`:v; };
  const rows=[['Name','Phone','Month','Days worked','Hours','Overtime hours','Leave days','Late','Absent','Visits'],...D.staff.filter(s=>D.sheets[m]?.[s.id]).map(s=>{ const t=D.sheets[m][s.id]; return [s.name,s.phone,m,t.days,r2(t.minutes/60),r2(t.overtime/60),t.leave,t.late,t.absent,t.jobs]; })];
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv'})); a.download=`staff-hours-${m}.csv`; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
const reason=(title,label,act,v,extra='')=>modal(title,`${extra}${F('why',label,{})}`,B('close','Back')+B(act,title,v,'pri'));
const done=d=>{ if(!d) return; if(!d.send||d.send.ok) close(); render(); };        // a message to send by hand stays open
const visitDo=(b,body,msg)=>save(b,'visit',body,msg).then(d=>{ done(d); return d; });

/* ── Actions ── */
const ACT={
  close, reload:()=>location.reload(), more:()=>{ more=!more; buildNav(); }, bills:v=>{ month=v; go('invoices'); }, newcust:()=>openWizard(), wnext:()=>wizNext(), wback:()=>{ readWizard(); wz.step--; drawWizard(); }, wsave:(v,b)=>wizSave(b), menu:()=>$('side').classList.toggle('open'), page:v=>go(v), enable:(v,b)=>enable(b),
  logout:()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; },
  copy:async v=>{ try{ await navigator.clipboard.writeText(v); toast('Copied'); }catch(e){ modal('Copy this',`<textarea rows="4" style="width:100%" readonly aria-label="Text to copy">${esc(v)}</textarea>`); } },
  week:v=>{ week=v==='0'?monday(D.today):addDays(week,Number(v)); render(); }, month:v=>{ month=v; render(); }, mstep:v=>{ month=v==='1'?nextM(month):prevM(month); render(); }, csv,
  visit:openVisit, suggest:v=>suggestIn(v,$('sug')), replace:v=>{ const x=by.visits.get(Number(v)); modal(`Who can go to ${site(x.site_id).name}?`,`<p class="m">${fd(x.date)}, ${x.start_time}. Now: ${esc(crew(x))}</p><div id="sug"></div>`); suggestIn(v,$('sug')); },
  give:(v,b)=>{ const [id,s]=v.split(':').map(Number), x=by.visits.get(id); visitDo(b,{id,do:'edit',staff_ids:isLate(x)?[...x.staff.filter(p=>p.in_at).map(p=>p.staff_id),s]:[...x.staff.map(p=>p.staff_id),s]},'Done. The job is on their phone now.'); },
  vsave:(v,b)=>visitDo(b,{id:Number(v),do:'edit',date:V('vd'),start_time:V('vt'),note:V('vn'),staff_ids:checked()},'Saved'),
  approve:(v,b)=>visitDo(b,{id:Number(v),do:'approve',billed_minutes:V('bh')?Math.round(num(V('bh'))*60):null},'OK. It goes on the bill.'), unapprove:(v,b)=>visitDo(b,{id:Number(v),do:'unapprove'},'Changed back'),
  approveall:async(v,b)=>{ b.disabled=true; let n=0; for(const x of D.visits.filter(x=>x.status==='done'&&!flags(x).length)) try{ await post('visit',{id:x.id,do:'approve'}); n++; }catch(e){ toast(e.message,1); } await load(); render(); toast(plural(n,'job')+' OK'); },
  byhand:v=>{ const x=by.visits.get(Number(v)); modal('Enter the time myself',`<div class="g2">${F('hf','Started',{type:'time',v:x.start_time})}${F('ht','Finished',{type:'time'})}</div>${staffChecks(x.staff.map(s=>s.staff_id))}${F('why','Why?',{ph:'Phone was not working'})}`,B('close','Cancel')+B('byhand2','Save',v,'pri')); },
  byhand2:(v,b)=>visitDo(b,{id:Number(v),do:'done',from:V('hf'),to:V('ht'),staff_ids:checked(),reason:V('why')},'Saved. You can check the job now.'),
  missed:v=>reason('Job was missed','Why?','missed2',v,F('mby','Who missed it?',{opts:[['company','We did'],['customer','The customer (door closed, or they said no)']]})), missed2:(v,b)=>visitDo(b,{id:Number(v),do:'missed',by:V('mby'),reason:V('why')},'Saved'),
  vcancel:v=>reason('Cancel job','Why?','vcancel2',v), vcancel2:(v,b)=>visitDo(b,{id:Number(v),do:'cancel',reason:V('why')},'Job cancelled'),
  repeat:v=>{ const x=by.visits.get(Number(v)); modal('Do it again',`<div class="g2">${F('rd','Date',{type:'date',v:addDays(D.today,1)})}${F('rt','Start',{type:'time',v:x.start_time})}</div>${staffChecks(x.staff.map(s=>s.staff_id))}<p class="m">${x.status==='missed'?'This replaces the missed job.':'The customer does not pay for this one.'}</p>`,B('close','Cancel')+B('repeat2','Plan it',v,'pri')); }, repeat2:(v,b)=>visitDo(b,{id:Number(v),do:'repeat',date:V('rd'),start_time:V('rt'),staff_ids:checked()},'Planned'),
  vsend:async(v,b)=>done(await save(b,'visit/send',{id:Number(v)},d=>d.send.ok?'Sent on WhatsApp':'Not sent by itself')), fixproblem:async(v,b)=>done(await save(b,'problem',{id:Number(v),note:V('pfix')},'Problem closed')), siteloc:async(v,b)=>done(await save(b,'site-location',{id:Number(v)},'Saved on the map')),
  addvisit:()=>{ const o=D.contracts.filter(c=>!c.end_date||c.end_date>=D.today).flatMap(c=>c.lines.filter(live).map(l=>[c.id+':'+l.id,`${c.name}: ${l.service}, ${site(l.site_id).name}`])); if(!o.length) return toast('Add a customer with a cleaning plan first',1); modal('Add a job',`${F('ak','For which customer?',{opts:o})}<div class="g2">${F('ad','Date',{type:'date',v:D.today})}${F('at','Start',{type:'time',v:'09:00'})}</div>${staffChecks([])}${F('an','Note for staff',{})}<p class="m">If the customer pays the same price every month, this job is not in that price. Add it as Extra work too, so they say yes to the cost.</p>`,B('close','Cancel')+B('addvisit2','Add job','','pri')); },
  addvisit2:(v,b)=>{ const [c,l]=V('ak').split(':'); visitDo(b,{contract_id:Number(c),line_id:l,date:V('ad'),start_time:V('at'),note:V('an'),staff_ids:checked()},'Job added'); },
  absent:()=>modal('Cleaner is absent',`<p class="m">We give their jobs that day to someone who is free and near.</p><div class="g2">${F('bs','Who?',{opts:D.staff.filter(s=>s.active).map(s=>[s.id,s.name])})}${F('bd','Day',{type:'date',v:D.today})}</div>`,B('close','Cancel')+B('absent2','Give jobs to others','','pri')),
  absent2:async(v,b)=>{ const d=await save(b,'absent',{staff_id:Number(V('bs')),date:V('bd')}); if(d){ const s=x=>esc(site(by.visits.get(x)?.site_id).name); modal('Done. Who goes now:',`${d.moved.map(m=>`<div class="item"><div><b>${s(m.visit_id)}</b></div>${esc(m.name)}</div>`).join('')}${d.left.map(x=>`<div class="item"><div><b>${s(x)}</b><br><span class="neg">Nobody is free</span></div>${B('visit','Open',x)}</div>`).join('')}${!d.moved.length&&!d.left.length?'<p>They have no jobs that day.</p>':''}`,B('close','Done','','pri')); render(); } },
  leaveok:async(v,b)=>{ await save(b,'leave',{id:Number(v),approve:true},'Holiday given. Use “Cleaner is absent” to give their jobs to others.'); render(); }, leaveno:async(v,b)=>{ await save(b,'leave',{id:Number(v)},'Said no'); render(); },
  decide:async(v,b)=>{ await save(b,'decide',{id:Number(v),approve:true},'Done'); render(); }, refuse:async(v,b)=>{ await save(b,'decide',{id:Number(v)},'Said no'); render(); },
  contract:openContract, addline:()=>{ readContract(); const l=ed.lines.at(-1); ed.lines.push({...l,id:undefined,rates:undefined,rate:''}); drawContract(); }, delline:v=>{ readContract(); ed.lines.splice(Number(v),1); drawContract(); },
  ksave:async(v,b)=>{ readContract(); done(await save(b,'contract',ed,d=>d.pending?'Saved. The owner must OK the new price.':`Saved. ${plural(d.visits,'job')} planned.`)); },
  customer:openCustomer, csave:async(v,b)=>{ const d=await save(b,'customer',{id:Number(v)||undefined,name:V('cn'),phone:V('cp'),email:V('ce'),tax_no:V('cx'),address:V('ca'),notes:V('co'),active:$('cv')?V('cv'):true},'Customer saved'); if(d){ v?close():openSite('c'+d.id); render(); } },
  site:openSite, ssave:async(v,b)=>{ const s=v[0]==='c'?{customer_id:Number(v.slice(1))}:by.sites.get(Number(v)); if(V('sl')&&!latlng(V('sl')).lat) return toast('Write the location as two numbers: 25.08, 55.14',1); done(await save(b,'site',{id:s.id,customer_id:s.customer_id,name:V('sn'),address:V('sa'),...latlng(V('sl')),radius:V('sr'),access_notes:V('sk'),active:$('sv')?V('sv'):true},'Place saved')); },
  person:openPerson, psave:async(v,b)=>{ if(V('ph')&&!latlng(V('ph')).lat) return toast('Write the area as two numbers: 25.08, 55.14',1); done(await save(b,'staff',{id:Number(v)||undefined,name:V('pn'),phone:V('pp'),language:V('pl'),skills:V('pk'),...latlng(V('ph')),active:$('pv')?V('pv'):true},'Saved')); },
  code:async(v,b)=>{ const s=person(Number(v)), d=await save(b,'staff-code',{id:Number(v)}); if(d) modal(`Login for ${s.name}`,`<p class="code">${esc(d.code)}</p><p>Press the green button to send ${esc(s.name)} the link and this code. The code works for ${d.minutes} minutes.</p><p class="m s">${esc(staffLink())}</p>`,`<a class="btn pri" target="_blank" rel="noopener" href="${esc(wa(s.phone,`Open ${staffLink()} and sign in with your phone number. Your code: ${d.code}`))}">Send on WhatsApp</a>${B('close','Done')}`); },
  extra:openExtra, xsave:async(v,b)=>{ const p=V('xp'), [c,s]=(V('xk')||':').split(':').map(Number); if(!p) return toast('Choose the price',1); done(await save(b,'extra',{id:Number(v)||undefined,contract_id:c,site_id:s,description:V('xd'),qty:V('xq'),...(p==='*'?{unit_price:V('xu')}:{price_item:p})},d=>d.send?.ok?'Sent to the customer':'Saved')); },
  xdone:async(v,b)=>{ await save(b,'extra',{id:Number(v),do:'finish'},'Done. It goes on the next bill.'); render(); }, xcancel:async(v,b)=>{ await save(b,'extra',{id:Number(v),do:'cancel'},'Stopped'); render(); },
  drafts:async(v,b)=>{ await save(b,'drafts',{period:v},d=>`${plural(d.made,'bill')} ready to look at${d.issued?`, ${d.issued} already sent`:''}${d.empty?`, ${d.empty} with nothing to charge`:''}`); render(); },
  invoice:openInvoice, issue:async(v,b,early)=>{ const i=D.invoices.find(x=>x.id===Number(v)); b.disabled=true; try{ const d=await post('issue',{id:i.id,total:i.total,early:early===true}); await load(); close(); render(); toast(d.send?.ok?'Bill sent':'Bill is ready'); if(d.send&&!d.send.ok) manual(d.send); }catch(e){ if(e.code==='EARLY') modal('This month is not over',`<p>${mname(i.period)} is still running. Work done after today will not be on this bill.</p>`,B('close','Wait')+B('issueearly','Send anyway',v,'pri')); else{ toast(e.message,1); if(e.code==='CHANGED'){ await load(); openInvoice(v); } b.disabled=false; } } }, issueearly:(v,b)=>ACT.issue(v,b,true),
  isend:async(v,b)=>done(await save(b,'invoice/send',{id:Number(v)},d=>d.send.ok?'Sent on WhatsApp':'Not sent by itself')), iremind:async(v,b)=>done(await save(b,'invoice/send',{id:Number(v),reminder:true},d=>d.send.ok?'Reminder sent':'Not sent by itself')),
  icancel:v=>{ const i=D.invoices.find(x=>x.id===Number(v)); reason(i.status==='draft'?'Delete bill':'Cancel bill','Why?','icancel2',v,i.status==='issued'?`<p>You can bill the jobs again.${i.paid?` The ${money(i.paid)} already paid comes off the next bill.`:''}</p>`:''); }, icancel2:async(v,b)=>done(await save(b,'cancel',{id:Number(v),reason:V('why')},'Cancelled')),
  adjust:v=>modal('Discount or extra charge',`${F('jk','Which?',{opts:[['-','Discount'],['+','Extra charge']]})}<div class="g2">${F('jl','What for? The customer sees this.',{})}${F('ja',`Amount (${D.currency})`,{type:'number',attr:'min="0" step="any"'})}</div>${boss()?'':'<p class="m">The owner must say yes first.</p>'}`,B('close','Cancel')+B('adjust2',boss()?'Add to the bill':'Ask the owner',v,'pri')),
  adjust2:async(v,b)=>{ const d=await save(b,'adjust',{id:Number(v),label:V('jl'),amount:Math.abs(num(V('ja')))*(V('jk')==='-'?-1:1)},'Bill changed'); if(d){ openInvoice(v); render(); } }, unadjust:async(v,b)=>{ const [id,x]=v.split(':'), d=await save(b,'adjust',{id:Number(id),remove:x},'Taken off'); if(d){ openInvoice(id); render(); } },
  pay:v=>openPay(String(v)), ysave:async(v,b)=>done(await save(b,'payment',{customer_id:Number(V('yc')),invoice_id:Number(V('yi'))||null,amount:V('ya'),method:V('ym'),paid_on:V('yd'),ref:V('yr'),send:V('ys')},'Saved')),
  handover:async(v,b)=>{ await save(b,'payment',{id:Number(v),do:'handover'},'Saved'); render(); }, reverse:v=>reason('Undo payment','Why?','reverse2',v), reverse2:async(v,b)=>done(await save(b,'payment',{id:Number(v),do:'reverse',reason:V('why')},'Payment undone')),
  gsave:(v,b)=>saveSettings(b), skin:()=>window.LVSkins&&LVSkins.open({current:String(client.custom_dashboard||SKIN),canChange:fullAccess(),token,onSaved:(s,pg)=>{ if(pg&&!/cleaning\.html$/.test(pg)) setTimeout(()=>location.replace(pg),400); }}),
};
function wire(){
  if(wired) return; wired=true;
  const act=(e)=>{ const a=e.target.closest('[data-act]'), p=e.target.closest('[data-page]'); if(a){ if(a.tagName==='A') return; ACT[a.dataset.act]?.(a.dataset.v||'',a); }else if(p) go(p.dataset.page); };
  document.addEventListener('click',act);
  document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&$('modal').innerHTML) close(); else if(e.key==='Enter'&&e.target.matches?.('tr[data-act]')) act(e); });
  $('q').oninput=()=>{ q=low($('q').value); render(); };
  document.addEventListener('change',e=>{ const t=e.target;
    if(t.id==='who'){ who=t.value; render(); } else if(['kc','km'].includes(t.id)&&ed){ readContract(); drawContract(); } else if(t.id==='yc') openPay('c'+t.value);
    else if(t.dataset.old) save(t,'compare',{contract_id:Number(t.dataset.old),period:t.dataset.m,amount:t.value},'Saved').then(render); });
  window.addEventListener('message',e=>{ if(location.protocol!=='file:'&&e.origin!==location.origin) return; if(!Object.values(frames).some(f=>f.contentWindow===e.source)) return; const d=e.data||{};
    if(d.source==='lv-chats'&&d.type==='menu') $('side').classList.add('open'); else if(d.source==='lv-chats'&&d.type==='home') go('today'); else if(d.type==='set:navigate'){ const to={home:'today',chats:'inbox',broadcast:'campaigns',accounting:'accounting',cleaning:'today'}[d.page]; if(to) go(to); else location.href='dashboard.html?classic=1&page='+encodeURIComponent(d.page||'home'); } });
  document.addEventListener('visibilitychange',()=>{ if(document.hidden){ if(updReady&&!$('modal').innerHTML&&!typing()&&!MOD[page]) location.reload(); } else if(!$('modal').innerHTML&&!typing()) load(); });
  if(!EMBED&&'serviceWorker' in navigator&&location.protocol!=='file:'){ navigator.serviceWorker.register('sw.js').catch(()=>{}); navigator.serviceWorker.addEventListener('message',e=>{ if(e.data?.type==='lv-update'&&(!e.data.page||e.data.page==='/cleaning.html')) updReady=true; }); }
}
boot();
