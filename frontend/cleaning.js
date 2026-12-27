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
const clock=t=>t?new Date(t).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:D.tz}):'—';
const hrs=m=>`${Math.floor(m/60)}h${m%60?' '+m%60+'m':''}`, nowMin=()=>{ const [h,m]=clock(new Date()).split(':').map(Number); return h*60+m; }, mins=t=>num(t.slice(0,2))*60+num(t.slice(3,5));
function toast(t,err){ const e=document.createElement('div'); e.className='toast'+(err?' err':''); e.textContent=t; $('toasts').replaceChildren(e); setTimeout(()=>e.remove(),err?7000:3500); }
async function api(url,o={}){ const r=await fetch(url,{...o,headers:{Authorization:'Bearer '+token,...(o.body?{'Content-Type':'application/json'}:{})}}), d=await r.json().catch(()=>({})); if(!r.ok) throw Object.assign(new Error(d.error||d.message||d.msg||'HTTP '+r.status),{status:r.status,code:d.code}); return d; }
const post=(p,b)=>api(WORKER+'/cleaning/'+p,{method:'POST',body:JSON.stringify(b||{})});
// Save, read everything again, then say what happened. Returns the answer, or null when it failed.
async function save(btn,p,b,msg){
  if(btn) btn.disabled=true;
  try{ const d=await post(p,b); await load(); if(msg) toast(typeof msg==='function'?msg(d):d.pending?'Sent to the owner for approval':msg); if(d.send&&!d.send.ok) manual(d.send); return d; }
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
const lineOf=v=>con(v.contract_id).lines.find(l=>l.id===v.line_id)||{}, crew=v=>v.staff.map(s=>person(s.staff_id).name).join(', ')||'Nobody assigned';
const boss=()=>D.role==='owner', moneyRole=()=>['owner','accounts'].includes(D.role);
const isLate=v=>v.date===D.today&&v.status==='scheduled'&&nowMin()>mins(v.start_time)+num(D.config.grace_minutes);
const openProblem=v=>v.confirm_state==='problem'&&!v.problem_fixed_at;
const VS={scheduled:['Planned',''],in_progress:['Working','amber'],done:['To approve','blue'],approved:['Approved','green'],missed:['Missed','red'],cancelled:['Cancelled','']};
const vtag=v=>isLate(v)?tag('Not started','red'):tag(...VS[v.status])+(v.invoice_id?' '+tag('Billed','green'):'')+(openProblem(v)?' '+tag('Problem','red'):v.confirm_state==='confirmed'?' '+tag('Customer confirmed','green'):'');
const kinds={repeat:'Repeat',addon:'Additional'};
// What a supervisor should look at before approving.
function flags(v){
  const f=[]; for(const s of v.staff){ const n=person(s.staff_id).name; if(!s.in_at) f.push(`${n} did not check in`); if(s.in_note) f.push(`${n}: ${s.in_note}`); if(s.late) f.push(`${n} was late`); }
  if(!v.photos.length) f.push('No photos'); for(const p of v.photos) if(p.ai_ok===0) f.push(`Photo check: ${p.ai_note}`);
  if(openProblem(v)) f.push(`Customer: ${v.problem}`); if(v.minutes&&v.worked&&v.worked<v.minutes*v.staff.filter(s=>s.in_at).length*.6) f.push(`Short visit: ${hrs(v.worked)} of ${hrs(v.minutes*v.staff.filter(s=>s.in_at).length)} planned`);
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
const MOD={inbox:{l:'Inbox',src:()=>`chats.html?${auth()}`,perm:'chats'}, campaigns:{l:'Campaigns',src:()=>'broadcast.html?embed=1&fcframe=1&view=campaigns',perm:'broadcast'}, followups:{l:'Follow-ups',src:()=>'broadcast.html?embed=1&fcframe=1&view=followups',perm:'broadcast'},
  accounting:{l:'Accounting',src:()=>`accounting.html?${auth()}`,perm:'accounting',full:1,on:()=>low(client.accounting_enabled)==='yes'}, general:{l:'General settings',src:()=>'dashboard.html?classic=1&setonly=1&page=settings',full:1}};
const PG={today:['Today',rToday],schedule:['Schedule',rSchedule],approvals:['Approvals',rApprovals],extras:['Extra work',rExtras],staff:['Staff',rStaff],customers:['Customers and sites',rCustomers],contracts:['Contracts',rContracts],invoices:['Invoices',rInvoices,1],payments:['Payments',rPayments,1],reports:['Reports',rReports,1],settings:['Cleaning settings',rSettings,2]};
const NAV=[['Work',['today','schedule','approvals','extras']],['People',['staff','customers','contracts']],['Money',['invoices','payments','reports','accounting']],['Messages',['inbox','campaigns','followups']],['Setup',['settings','general']]];
function pageOn(p){
  if(MOD[p]){ const m=MOD[p], mods=myPerm().modules; return !EMBED&&(!m.full||fullAccess())&&(!m.on||m.on())&&(fullAccess()||!Array.isArray(mods)||mods.includes(m.perm)); }
  if(!PG[p]) return false; if(p==='today') return true; if(!D?.role) return false;
  return PG[p][2]===2?boss():PG[p][2]===1?moneyRole():true;
}
const counts=()=>!D?.role?{}:{approvals:D.visits.filter(v=>v.status==='done').length+(D.approvals||[]).filter(a=>a.status==='pending').length*boss(),extras:D.extras.filter(x=>x.status==='reported').length,staff:D.leave.filter(l=>l.status==='pending').length};
function buildNav(){
  const n=counts(), b=p=>`<button data-page="${p}" class="${p===page?'active':''}">${esc(MOD[p]?.l||PG[p][0])}${n[p]?`<span class="cnt">${n[p]}</span>`:''}</button>`;
  $('nav').innerHTML=NAV.map(([g,l])=>{ l=l.filter(pageOn); return l.length?`<h6>${g}</h6>${l.map(b).join('')}`:''; }).join(''); $('tabs').innerHTML=Object.keys(PG).filter(pageOn).map(b).join('');
  document.querySelectorAll('#bottom [data-page]').forEach(x=>{ x.classList.toggle('hidden',!pageOn(x.dataset.page)); x.classList.toggle('active',x.dataset.page===page); });
}
const frames={};
function go(p){
  if(!pageOn(p)) p='today'; page=p; q=''; $('q').value=''; $('side').classList.remove('open'); buildNav(); const m=MOD[p];
  $('title').textContent=m?.l||PG[p][0]; $('content').classList.toggle('framed',!!m); $('page').classList.toggle('hidden',!!m); $('frames').classList.toggle('hidden',!m); $('q').classList.toggle('hidden',!!m); $('content').scrollTop=0;
  if(m){ if(!frames[p]){ const f=frames[p]=document.createElement('iframe'); f.title=m.l; f.allow='clipboard-write; microphone'; f.src=m.src(); $('frames').append(f); } Object.values(frames).forEach(f=>f.classList.toggle('on',f===frames[p])); }
  if(!EMBED) try{ history.replaceState(null,'',location.pathname+location.search+'#'+p); }catch(e){}
  render();
}
function render(){
  if(!D||MOD[page]) return;
  $('page').innerHTML=D.off?card('Cleaning management is off',fullAccess()?`<p>Switch it on to add contracts, plan visits and bill the work your staff log.</p><p style="margin-top:12px">${B('enable','Switch on','','pri')}</p>`:'<p>Ask the account owner to switch it on.</p>')
    :D.err?card('Could not load',`<p>${esc(D.err)}</p><p style="margin-top:12px">${B('reload','Try again')}</p>`)
    :!D.role?card('No cleaning access yet','<p>Ask the account owner to give you the supervisor or accounts role in Cleaning settings.</p>'):PG[page][1]();
}

/* ── Today ── */
function rToday(){
  const T=D.visits.filter(v=>v.date===D.today&&v.status!=='cancelled'), late=T.filter(isLate), done=T.filter(v=>['done','approved'].includes(v.status)), wait=D.visits.filter(v=>v.status==='done');
  if(!D.contracts.length) return card('Set up in four steps',`<div class="item"><div><b>1. Add your staff</b><br><span class="m">Name and phone number. They sign in on their phone with a code.</span></div>${B('page','Add staff','staff')}</div><div class="item"><div><b>2. Add a customer and their site</b><br><span class="m">The site’s map location is used to check that staff are there.</span></div>${B('page','Add customer','customers')}</div>${moneyRole()?`<div class="item"><div><b>3. Add the contract</b><br><span class="m">Visit days, rate and how it is charged. The visits are planned from it.</span></div>${B('page','Add contract','contracts')}</div>`:''}<div class="item"><div><b>4. Run one month beside your current billing</b><br><span class="m">Reports → Old bill and new bill shows the difference.</span></div></div>`);
  const k=(v,l,p,c='')=>`<button data-page="${p}" class="${c}"><b>${v}</b><span>${l}</span></button>`, un=(D.unbilled||[]).reduce((t,x)=>t+x.amount,0), od=(D.invoices||[]).filter(i=>i.state==='overdue').reduce((t,i)=>t+i.balance,0);
  const item=(t,s,b)=>`<div class="item"><div><b>${t}</b><br><span class="m">${s}</span></div>${b}</div>`, L=[];
  for(const v of late) L.push(item(`Not started: ${esc(site(v.site_id).name)}, ${v.start_time}`,esc(crew(v)),B('replace','Find replacement',v.id,'pri')+B('visit','Open',v.id)));
  for(const v of D.visits.filter(v=>v.status==='scheduled'&&!v.staff.length&&v.date>=D.today&&v.date<=addDays(D.today,2)&&!late.includes(v))) L.push(item(`Nobody assigned: ${esc(site(v.site_id).name)}`,`${fd(v.date)}, ${v.start_time}`,B('replace','Assign',v.id)));
  for(const v of D.visits.filter(openProblem)) L.push(item(`Problem at ${esc(site(v.site_id).name)}, ${fd(v.date)}`,esc(v.problem),B('visit','Open',v.id)));
  for(const v of D.visits.filter(v=>v.status==='in_progress'&&v.date<D.today)) L.push(item(`Never checked out: ${esc(site(v.site_id).name)}, ${fd(v.date)}`,esc(crew(v)),B('visit','Enter the times',v.id)));
  for(const v of D.visits.filter(v=>v.status==='missed'&&!v.invoice_id&&v.missed_by!=='customer'&&!D.visits.some(x=>x.repeat_of===v.id&&x.status!=='cancelled'))) L.push(item(`Missed: ${esc(site(v.site_id).name)}, ${fd(v.date)}`,{credit:'The contract gives a credit unless it is repeated or done.',repeat:'The contract says it must be repeated.',none:'No credit in the contract.'}[con(v.contract_id).missed_policy]||'',B('visit','Open',v.id)));
  for(const x of D.extras.filter(x=>x.status==='reported')) L.push(item(`Extra work to price: ${esc(x.description)}`,esc(site(x.site_id).name),B('extra','Set price',x.id)));
  for(const l of D.leave.filter(l=>l.status==='pending')) L.push(item(`${esc(person(l.staff_id).name)} asks for leave`,`${fd(l.from_date)}${l.to_date!==l.from_date?' to '+fd(l.to_date):''}${l.reason?', '+esc(l.reason):''}`,B('leaveok','Approve',l.id)+B('leaveno','Refuse',l.id)));
  if(boss()) for(const a of D.approvals.filter(a=>a.status==='pending')) L.push(approvalItem(a));
  if(moneyRole()) for(const m of [prevM(D.today.slice(0,7))]){ const n=D.invoices.filter(i=>i.status==='draft'&&i.period===m).length; if(n) L.push(item(`${plural(n,'draft invoice')} for ${mname(m)}`,boss()?'Check and approve them.':'Waiting for the owner.',B('page','Open','invoices'))); }
  return `<div class="kpis">${k(`${done.length} of ${T.length}`,'visits done today','schedule')}${k(late.length,'not started on time','schedule',late.length?'bad':'')}${k(wait.length,'waiting for approval','approvals',wait.length?'warn':'')}${moneyRole()?k(money(un),'done but not billed','reports',un?'warn':'')+k(money(od),'overdue','invoices',od?'bad':''):''}</div>
    ${card('Needs attention',L.length?L.slice(0,40).join('')+(L.length>40?`<p class="m">and ${L.length-40} more</p>`:''):'<p class="empty">Nothing right now.</p>',B('absent','Someone is absent'))}
    ${card('Today’s visits',visitTable(T),B('addvisit','Add a visit'))}`;
}
const approvalItem=a=>`<div class="item"><div><b>${{rate:'Rate change',discount:'Change to a bill',cancel:'Cancel a bill'}[a.kind]||''}</b><br><span class="m">${esc(a.summary)}. Asked by ${esc(a.requested_by)}</span></div>${B('decide','Approve',a.id,'pri')}${B('refuse','Refuse',a.id)}</div>`;
const visitTable=l=>table(['Time','Customer and site','Staff','In and out','Status'],l.filter(v=>hit(cust(v.customer_id).name,site(v.site_id).name,crew(v))).map(v=>`<tr data-act="visit" data-v="${v.id}" tabindex="0"><td>${v.start_time}</td><td><b>${esc(cust(v.customer_id).name)}</b><br><span class="m">${esc(site(v.site_id).name)} · ${esc(lineOf(v).service||'')}${kinds[v.kind]?' · '+kinds[v.kind]:''}</span></td><td>${esc(crew(v))}</td><td>${v.staff.filter(s=>s.in_at).map(s=>`${clock(s.in_at)} – ${clock(s.out_at)}`).join('<br>')||'—'}</td><td>${vtag(v)}</td></tr>`),'No visits today.');

/* ── Schedule ── */
function rSchedule(){
  const days=[...Array(7)].map((_,i)=>addDays(week,i));
  return `<div class="bar"><div class="seg"><button data-act="week" data-v="-7" aria-label="Week before">‹</button><button data-act="week" data-v="0">This week</button><button data-act="week" data-v="7" aria-label="Next week">›</button></div><b>${fd(days[0])} – ${fd(days[6])}</b><select class="f" id="who" aria-label="Staff"><option value="">All staff</option>${D.staff.filter(s=>s.active).map(s=>`<option value="${s.id}" ${String(s.id)===who?'selected':''}>${esc(s.name)}</option>`).join('')}</select><span class="grow"></span>${B('absent','Someone is absent')}${B('addvisit','Add a visit')}</div>
  <div class="week">${days.map(d=>`<div class="wd ${d===D.today?'now':''}"><h3>${fd(d,{weekday:'short',day:'numeric',month:'short'})}</h3>${D.visits.filter(v=>v.date===d&&(!who||v.staff.some(s=>String(s.staff_id)===who))&&hit(cust(v.customer_id).name,site(v.site_id).name,crew(v))).map(v=>`<button class="job ${v.status}" data-act="visit" data-v="${v.id}"><b>${v.start_time}</b> ${esc(site(v.site_id).name)}<br><span class="${v.staff.length?'m':'neg'}">${esc(crew(v))}</span>${isLate(v)?'<br><b class="neg">Not started</b>':v.status==='missed'?'<br>Missed':openProblem(v)?'<br><b class="neg">Problem</b>':''}</button>`).join('')}</div>`).join('')}</div><p class="m s">Visits are planned to the end of next month from the contracts.</p>`;
}
const staffChecks=(sel,id='st')=>`<fieldset class="fd" style="border:0;padding:0"><legend class="s" style="font-weight:600;margin-bottom:4px">Staff</legend><div class="days" id="${id}">${D.staff.filter(s=>s.active||sel.includes(s.id)).map(s=>`<label><input type="checkbox" value="${s.id}" ${sel.includes(s.id)?'checked':''}>${esc(s.name)}</label>`).join('')||'<span class="m">Add staff first.</span>'}</div></fieldset>`;
const checked=(id='st')=>[...document.querySelectorAll(`#${id} input:checked`)].map(x=>Number(x.value));
const photos=v=>v.photos.length?`<div class="ph">${v.photos.map(p=>`<a class="${p.ai_ok===0?'flag':''}" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.ai_note||'Open photo')}"><img src="${esc(p.url)}" alt="${esc(p.ai_note||'Work photo')}" loading="lazy"></a>`).join('')}</div>`:'';
const logOf=v=>v.staff.map(s=>`<div class="s">${esc(person(s.staff_id).name)}: ${s.in_at?`in ${clock(s.in_at)}, out ${clock(s.out_at)}${s.in_dist!=null?`, ${s.in_dist<1000?s.in_dist+' m':(s.in_dist/1000).toFixed(1)+' km'} from the site`:''}${s.checklist?.length?`, ${plural(s.checklist.length,'checklist item')} ticked`:''}`:'<span class="m">not checked in</span>'}</div>`).join('');
function openVisit(id){
  const v=by.visits.get(Number(id)); if(!v) return; const c=con(v.contract_id), f=flags(v), open=['scheduled','in_progress','missed'].includes(v.status), b=[], loc=v.staff.some(s=>s.in_lat!=null)&&site(v.site_id).lat==null;
  if(v.status==='done') b.push(B('approve','Approve',v.id,'pri')); if(v.status==='approved'&&!v.invoice_id) b.push(B('unapprove','Take approval back',v.id));
  if(open&&!v.invoice_id) b.push(B('byhand','Enter times by hand',v.id)); if(v.status==='scheduled') b.push(B('missed','Mark missed',v.id),B('vcancel','Cancel visit',v.id,'red'));
  if((v.status==='missed'||v.confirm_state==='problem')&&!v.invoice_id) b.push(B('repeat','Plan a repeat',v.id)); if(['done','approved'].includes(v.status)&&!v.confirm_state) b.push(B('vsend',v.sent_at?'Ask customer again':'Ask customer to confirm',v.id));
  if(['scheduled','in_progress'].includes(v.status)&&!v.invoice_id) b.push(B('vsave','Save changes',v.id,'pri'));
  modal(`${site(v.site_id).name}, ${fd(v.date,{weekday:'long',day:'numeric',month:'long'})}`,`<div>${vtag(v)} ${kinds[v.kind]?tag(kinds[v.kind]):''} <span class="m">${esc(cust(v.customer_id).name)} · ${esc(lineOf(v).service||'')} · planned ${v.start_time}, ${hrs(v.minutes)}</span></div>
    ${openProblem(v)?`<div class="note red"><b>The customer reported:</b> ${esc(v.problem)}<div class="bar" style="margin-top:8px"><input class="f grow" id="pfix" placeholder="How was it solved?" aria-label="How was it solved?">${B('fixproblem','Close problem',v.id)}</div></div>`:v.problem?`<div class="note ok">Problem solved: ${esc(v.problem_note)}</div>`:''}
    ${v.status==='missed'?`<div class="note">Missed by ${v.missed_by==='customer'?'the customer':'us'}${v.reason?': '+esc(v.reason):''}. ${v.invoice_id?'':B('missed','Change',v.id,'sm')}</div>`:''}
    ${v.status==='done'&&f.length?`<div class="note"><b>Check before approving</b><br>${f.map(esc).join('<br>')}</div>`:''}
    ${v.staff.length&&v.status!=='scheduled'?`<div>${logOf(v)}${v.worked?`<div><b>${hrs(v.worked)}</b> staff time</div>`:''}</div>`:''}${v.report?`<div><b>Report</b><br>${esc(v.report).replace(/\n/g,'<br>')}</div>`:''}${photos(v)}
    ${loc?`<div>${B('siteloc','Use this check-in as the site’s location',v.id,'sm')}</div>`:''}
    ${v.status==='done'&&c.billing_mode==='per_hour'?F('bh','Hours to bill',{type:'number',attr:'step="0.25" min="0"',ph:String(r2(v.worked/60)),help:`Empty uses the recorded time, rounded to ${D.config.round_minutes} minutes.`}):''}
    ${['scheduled','in_progress'].includes(v.status)&&!v.invoice_id?`<div class="g2">${F('vd','Date',{type:'date',v:v.date})}${F('vt','Start',{type:'time',v:v.start_time})}</div>${staffChecks(v.staff.map(s=>s.staff_id))}<div id="sug">${B('suggest','Suggest who is free',v.id,'sm')}</div>${F('vn','Note for staff',{v:v.note})}`:''}`,b.join(''),true);
}
async function suggestIn(id,box){
  box.innerHTML='<p class="m">Checking who is free…</p>';
  try{ const {list}=await post('suggest',{id:Number(id)}); box.innerHTML=list.length?list.map(s=>`<div class="item"><div><b>${esc(s.name)}</b><br><span class="m">${[s.distance!=null?`${(s.distance/1000).toFixed(1)} km away`:'',s.load?`${hrs(s.load)} planned that day`:'free all day',s.knows?'knows this site':''].filter(Boolean).join(' · ')}</span></div>${B('give','Assign',id+':'+s.staff_id)}</div>`).join(''):'<p class="note">Nobody else is free at that time.</p>'; }catch(e){ box.innerHTML=`<p class="note red">${esc(e.message)}</p>`; }
}

/* ── Approvals ── */
function rApprovals(){
  const l=D.visits.filter(v=>v.status==='done'&&hit(cust(v.customer_id).name,site(v.site_id).name,crew(v))), clean=l.filter(v=>!flags(v).length), pend=boss()?D.approvals.filter(a=>a.status==='pending'):[];
  return `${pend.length?card('Waiting for the owner',pend.map(approvalItem).join('')):''}${card(plural(l.length,'visit')+' to approve',l.length?l.map(v=>{ const f=flags(v); return `<div class="item"><div><b>${esc(site(v.site_id).name)}</b> <span class="m">${esc(cust(v.customer_id).name)} · ${fd(v.date)}</span><br>${logOf(v)}${f.length?`<div class="neg s">${f.map(esc).join('<br>')}</div>`:''}<div style="margin-top:6px">${photos(v)}</div></div>${openProblem(v)?'':B('approve','Approve',v.id,'pri')}${B('visit','Open',v.id)}</div>`; }).join(''):'<p class="empty">Everything finished is approved.</p>',clean.length>1?B('approveall',`Approve the ${clean.length} with nothing to check`):'')}`;
}

/* ── Contracts ── */
const MODES={monthly:['Fixed monthly fee','month'],per_visit:['Per visit','visit'],per_hour:['Per staff hour','hour']}, DAYS=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const rateNow=(l,d=D.today)=>{ let r=l.rates?.[0]; for(const x of [...(l.rates||[])].sort((a,b)=>a.from<b.from?-1:1)) if(x.from<=d) r=x; return r?.rate; };
const live=l=>!l.to||l.to>=D.today;
function rContracts(){
  return card('Contracts',table(['Contract','Visits','Staff',...(moneyRole()?['Charged']:[]),''],D.contracts.filter(c=>hit(c.name,cust(c.customer_id).name)).map(c=>{ const ended=c.end_date&&c.end_date<D.today, L=c.lines.filter(live); return `<tr ${moneyRole()?`data-act="contract" data-v="${c.id}" tabindex="0"`:''}><td><b>${esc(c.name)}</b><br><span class="m">${esc(cust(c.customer_id).name)}</span></td><td>${L.map(l=>`${esc(l.service)}, ${esc(site(l.site_id).name)}: ${l.weekdays.length===7?'every day':l.weekdays.map(d=>DAYS[d]).join(', ')||'on request'} ${l.time}`).join('<br>')}</td><td>${esc([...new Set(L.flatMap(l=>l.staff_ids))].map(i=>person(i).name).join(', ')||'—')}</td>${moneyRole()?`<td>${L.map(l=>`${money(rateNow(l))} a ${MODES[c.billing_mode][1]}`).join('<br>')}</td>`:''}<td>${ended?tag('Ended'):c.end_date?tag('Ends '+fd(c.end_date),'amber'):''}</td></tr>`; }),'No contracts yet.'),moneyRole()?B('contract','Add a contract','','pri'):'');
}
function openContract(id){
  if(!D.customers.length) return toast('Add a customer and a site first',1);
  const c=by.contracts.get(Number(id)); ed=c?{...c,lines:c.lines.filter(live).map(l=>({...l,rate:rateNow(l,'9999-12-31')}))}:{customer_id:D.customers[0].id,billing_mode:'monthly',missed_policy:'credit',tax_pct:0,billing_day:1,due_days:7,start_date:D.today,checklist:[],lines:[{weekdays:[1,3,5],time:'09:00',minutes:120,staff_ids:[],rate:'',service:D.config.services[0]||''}]}; drawContract();
}
function drawContract(){
  const c=ed, sites=D.sites.filter(s=>s.customer_id===Number(c.customer_id)&&s.active);
  modal(c.id?c.name:'New contract',`<div class="g2">${F('kc','Customer',{v:c.customer_id,opts:D.customers.filter(x=>x.active||x.id===c.customer_id).map(x=>[x.id,x.name])})}${F('kn','Contract name',{v:c.name,ph:'Same as the customer'})}${F('ks','Starts',{type:'date',v:c.start_date})}${F('ke','Ends',{type:'date',v:c.end_date,help:'Leave empty if it has no end.'})}${F('km','How it is charged',{v:c.billing_mode,opts:Object.entries(MODES).map(([k,[l]])=>[k,l])})}${F('kp','When we miss a visit',{v:c.missed_policy,opts:[['credit','Give a credit on the bill'],['repeat','Repeat the visit'],['none','No credit']],help:'Only for a fixed monthly fee. Otherwise a missed visit is never charged.'})}</div>
    ${sites.length?'':`<p class="note">This customer has no site yet. ${B('site','Add a site','c'+c.customer_id,'sm')}</p>`}
    <b>Services and visit days</b>${c.lines.map((l,i)=>`<div class="line" data-line="${i}"><div class="g3">${F('ls'+i,'Site',{v:l.site_id,opts:sites.map(s=>[s.id,s.name])})}${F('lv'+i,'Service',{v:l.service,attr:'list="svc"'})}${F('lr'+i,`Rate for each ${MODES[c.billing_mode][1]} (${D.currency})`,{type:'number',v:l.rate,attr:'min="0" step="any"'})}</div>
      <fieldset class="fd" style="border:0;padding:0"><legend class="s" style="font-weight:600;margin-bottom:4px">Visit days</legend><div class="days" id="ld${i}">${[1,2,3,4,5,6,0].map(d=>`<label><input type="checkbox" value="${d}" ${l.weekdays.includes(d)?'checked':''}>${DAYS[d]}</label>`).join('')}</div></fieldset>
      <div class="g2">${F('lt'+i,'Start',{type:'time',v:l.time})}${F('lm'+i,'Length in minutes',{type:'number',v:l.minutes,attr:'min="15" step="15"'})}</div>${staffChecks(l.staff_ids||[],'lp'+i)}${c.lines.length>1?`<div>${B('delline','Remove this service',i,'sm red')}</div>`:''}</div>`).join('')}<datalist id="svc">${D.config.services.map(s=>`<option>${esc(s)}</option>`).join('')}</datalist><div>${B('addline','Add another service')}</div>
    ${c.id?F('kf','A changed rate starts on',{type:'date',v:c.rate_from||nextM(D.today.slice(0,7))+'-01',help:boss()?'Work before this day keeps the old rate.':'The owner approves a changed rate. Work before this day keeps the old one.'}):''}
    <div class="g3">${F('kb','Make the bill on day',{type:'number',v:c.billing_day,attr:'min="1" max="28"',help:'For the month before'})}${F('kd','Days to pay',{type:'number',v:c.due_days,attr:'min="0"'})}${F('kt',esc(D.config.tax_label||'Tax')+' %',{type:'number',v:c.tax_pct,attr:'min="0" step="any"'})}</div>
    ${F('ki','What is included',{area:1,v:c.inclusions,ph:'Staff see this on the job'})}${F('kl','Checklist, one item per line',{area:1,v:(c.checklist||[]).join('\n'),help:'Empty uses the checklist in Settings.'})}`,B('close','Cancel')+B('ksave','Save contract','','pri'),true);
}
function readContract(){
  Object.assign(ed,{customer_id:Number(V('kc')),name:V('kn'),start_date:V('ks'),end_date:V('ke'),billing_mode:V('km'),missed_policy:V('kp'),billing_day:V('kb'),due_days:V('kd'),tax_pct:V('kt'),inclusions:V('ki'),checklist:V('kl').split('\n')}); if($('kf')) ed.rate_from=V('kf');
  ed.lines=ed.lines.map((l,i)=>({...l,site_id:Number(V('ls'+i)),service:V('lv'+i),rate:V('lr'+i),weekdays:checked('ld'+i),time:V('lt'+i),minutes:V('lm'+i),staff_ids:checked('lp'+i)}));
}

/* ── Customers and sites ── */
function rCustomers(){
  return card('Customers and sites',table(['Customer','WhatsApp','Sites',''],D.customers.filter(c=>hit(c.name,c.phone,...D.sites.filter(s=>s.customer_id===c.id).map(s=>s.name))).map(c=>`<tr><td><b>${esc(c.name)}</b>${c.active?'':' '+tag('Inactive')}<br><span class="m">${esc(c.address)}</span></td><td>${c.phone?'+'+esc(c.phone):'<span class="neg">No number</span>'}</td><td>${D.sites.filter(s=>s.customer_id===c.id).map(s=>`<button class="btn sm" data-act="site" data-v="${s.id}">${esc(s.name)}</button>${s.lat==null?' <span class="neg s">no location</span>':''}`).join('<br>')}</td><td class="n">${B('site','Add a site','c'+c.id,'sm')} ${B('customer','Edit',c.id,'sm')}</td></tr>`),'No customers yet.'),B('customer','Add a customer','','pri'));
}
function openCustomer(id){ const c=by.customers.get(Number(id))||{active:1}; modal(c.id?c.name:'New customer',`<div class="g2">${F('cn','Name',{v:c.name})}${F('cp','WhatsApp number',{v:c.phone?'+'+c.phone:'',type:'tel',ph:'With country code'})}${F('ce','Email',{v:c.email,type:'email'})}${F('cx','Tax number',{v:c.tax_no})}</div>${F('ca','Billing address',{v:c.address})}${F('co','Notes',{area:1,v:c.notes})}${c.id?CK('cv','Active',c.active):''}`,B('close','Cancel')+B('csave','Save',c.id||'','pri')); }
function openSite(v){ const s=v[0]==='c'?{customer_id:Number(v.slice(1)),radius:150,active:1}:by.sites.get(Number(v)); modal(s.id?s.name:'New site for '+cust(s.customer_id).name,`${F('sn','Site name',{v:s.name,ph:'Marina Tower, flat 1204'})}${F('sa','Address',{v:s.address})}<div class="g2">${F('sl','Map location',{v:s.lat!=null?`${s.lat}, ${s.lng}`:'',ph:'25.0805, 55.1403',help:'In Google Maps, press and hold on the building and copy the two numbers. Or set it later from a check-in.'})}${F('sr','Check-in distance in metres',{type:'number',v:s.radius,attr:'min="30" max="2000"'})}</div>${F('sk','Entry notes for staff',{area:1,v:s.access_notes,ph:'Reception on the ground floor, ask for the key'})}${s.id?CK('sv','Active',s.active):''}`,B('close','Cancel')+B('ssave','Save',v,'pri')); }

/* ── Staff ── */
const staffLink=()=>new URL('cleaning-staff.html?c='+D.client_id,location.href).href;
function rStaff(){
  const m=[D.today.slice(0,7),prevM(D.today.slice(0,7))].includes(month)?month:D.today.slice(0,7), S=D.sheets[m]||{}, P=D.leave.filter(l=>l.status==='pending');
  return `${P.length?card('Leave requests',P.map(l=>`<div class="item"><div><b>${esc(person(l.staff_id).name)}</b><br><span class="m">${fd(l.from_date)} to ${fd(l.to_date)}${l.reason?', '+esc(l.reason):''}</span></div>${B('leaveok','Approve',l.id,'pri')}${B('leaveno','Refuse',l.id)}</div>`).join('')):''}
  ${card('Staff',table(['Name','Phone','This month','',''],D.staff.filter(s=>hit(s.name,s.phone)).map(s=>{ const t=D.sheets[D.today.slice(0,7)]?.[s.id]||{}; return `<tr><td><b>${esc(s.name)}</b>${s.active?'':' '+tag('Inactive')}<br><span class="m">${esc(s.skills)}</span></td><td>+${esc(s.phone)}</td><td>${plural(t.jobs||0,'visit')}, ${hrs(t.minutes||0)}</td><td>${s.consent_at?'':tag('Not signed in yet','amber')}</td><td class="n">${s.active?B('code','Sign-in code',s.id,'sm'):''} ${B('person','Edit',s.id,'sm')}</td></tr>`; }),'No staff yet.'),`${B('copy','Copy staff app link',staffLink())}${B('person','Add staff','','pri')}`)}
  ${card('Hours, overtime and leave',`<div class="bar" style="margin-bottom:8px"><div class="seg">${[prevM(D.today.slice(0,7)),D.today.slice(0,7)].map(x=>`<button data-act="month" data-v="${x}" class="${x===m?'active':''}">${mname(x)}</button>`).join('')}</div><span class="grow"></span>${B('csv','Download for salary',m)}</div>${table(['Name','#Days','#Hours','#Overtime','#Leave days','#Late','#Absent','#Problems reported'],D.staff.filter(s=>S[s.id]&&(s.active||S[s.id].days)).map(s=>{ const t=S[s.id]; return `<tr><td><b>${esc(s.name)}</b></td>${[['Days',t.days],['Hours',hrs(t.minutes)],['Overtime',hrs(t.overtime)],['Leave days',t.leave],['Late',t.late],['Absent',t.absent],['Problems',t.problems]].map(([l,x])=>`<td class="n" data-l="${l}">${x}</td>`).join('')}</tr>`; }),'No hours yet.')}<p class="m s" style="margin-top:8px">Overtime is time over ${D.config.day_hours} hours in a day.</p>`)}`;
}
const LANG=[['en','English'],['hi','Hindi'],['ml','Malayalam'],['ta','Tamil'],['bn','Bengali'],['ar','Arabic']];
function openPerson(id){ const s=by.staff.get(Number(id))||{active:1,language:'en'}; modal(s.id?s.name:'New staff member',`<div class="g2">${F('pn','Name',{v:s.name})}${F('pp','Phone number',{v:s.phone?'+'+s.phone:'',type:'tel',help:'They sign in with this number.'})}${F('pl','Language',{v:s.language,opts:LANG})}${F('ph','Home area on the map',{v:s.lat!=null?`${s.lat}, ${s.lng}`:'',ph:'25.08, 55.14',help:'Optional. Used to suggest someone nearby.'})}</div>${F('pk','Skills or notes',{v:s.skills})}${s.id?CK('pv','Active',s.active)+'<p class="m s">Someone who is not active is signed out and taken off future visits.</p>':''}`,B('close','Cancel')+B('psave','Save',s.id||'','pri')); }
const latlng=t=>{ const m=String(t||'').match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/); return m?{lat:m[1],lng:m[2]}:{lat:'',lng:''}; };

/* ── Extra work ── */
const XS={reported:['Needs a price','amber'],sent:['Waiting for customer','blue'],approved:['Customer approved','green'],declined:['Declined','red'],cancelled:['Withdrawn','']};
function rExtras(){ return card('Extra work',table(['Work','Customer','#Price','Status',''],D.extras.filter(x=>hit(x.description,cust(x.customer_id).name)).map(x=>`<tr><td><b>${esc(x.description)}</b><br><span class="m">${x.staff_id?`Reported by ${esc(person(x.staff_id).name)}`:''}${x.done_on?` Done ${fd(x.done_on)}`:''}</span></td><td>${esc(cust(x.customer_id).name)}<br><span class="m">${esc(site(x.site_id).name)}</span></td><td class="n">${x.unit_price?`${money(x.unit_price*x.qty)}${x.qty!==1?`<br><span class="m">${x.qty} × ${money(x.unit_price)}</span>`:''}`:'—'}</td><td>${tag(...XS[x.status])}${x.invoice_id?' '+tag('Billed','green'):x.done_on?' '+tag('Done','green'):''}</td><td class="n">${x.invoice_id?'':x.status==='approved'&&!x.done_on?B('xdone','Mark done',x.id,'sm'):['reported','sent'].includes(x.status)?B('extra',x.status==='sent'?'Change or resend':'Set price',x.id,'sm')+' '+B('xcancel','Withdraw',x.id,'sm'):''}</td></tr>`),'No extra work yet. Staff report it from the job.')+'<p class="m s" style="margin-top:8px">Extra work is billed only after the customer approves it on WhatsApp and it is done.</p>',B('extra','Add extra work','','pri')); }
function openExtra(id){
  const x=D.extras.find(x=>x.id===Number(id)), P=D.config.price_list, opts=[['','Choose…'],...P.map(p=>[p.name,`${p.name}, ${money(p.price)}`]),...(moneyRole()?[['*','Another price']]:[])];
  if(!x&&!D.contracts.length) return toast('Add a contract first',1);
  modal(x?'Price for extra work':'New extra work',`${x?`<p class="m">${esc(cust(x.customer_id).name)}, ${esc(site(x.site_id).name)}</p>`:F('xk','Contract and site',{opts:D.contracts.flatMap(c=>D.sites.filter(s=>s.customer_id===c.customer_id&&s.active).map(s=>[c.id+':'+s.id,`${c.name}, ${s.name}`]))})}${F('xd','What is it?',{v:x?.description})}<div class="g3">${F('xp','Price',{opts,v:P.find(p=>p.price===x?.unit_price)?.name||(x?.unit_price?'*':'')})}${moneyRole()?F('xu',`Price each (${D.currency})`,{type:'number',v:x?.unit_price||'',attr:'min="0" step="any"'}):''}${F('xq','Quantity',{type:'number',v:x?.qty||1,attr:'min="0" step="any"'})}</div>${!P.length&&!moneyRole()?'<p class="note">There is no price list yet. Ask the owner to add one in Settings.</p>':''}`,B('close','Cancel')+B('xsave','Send to the customer',x?.id||'','pri'));
}

/* ── Invoices ── */
const IS={draft:['Draft','amber'],unpaid:['Sent','blue'],part:['Part paid','blue'],overdue:['Overdue','red'],paid:['Paid','green'],cancelled:['Cancelled','']}, itag=i=>tag(i.state==='unpaid'&&!i.sent_at?'Approved, not sent':IS[i.state][0],IS[i.state][1]);
function rInvoices(){
  const l=D.invoices.filter(i=>(q||i.period===month)&&hit(i.number,cust(i.customer_id).name)), sum=f=>l.filter(f).reduce((t,i)=>t+i.total,0);
  return `<div class="bar"><div class="seg"><button data-act="mstep" data-v="-1" aria-label="Month before">‹</button><button data-act="month" data-v="${month}" class="active">${mname(month)}</button><button data-act="mstep" data-v="1" aria-label="Next month">›</button></div><span class="grow"></span>${B('drafts','Make or refresh the drafts',month,'pri')}</div>
    ${card(`${money(sum(i=>i.status==='issued'))} approved, ${money(sum(i=>i.status==='draft'))} in drafts`,table(['Invoice','Customer','#Total','#Balance','Status'],l.map(i=>`<tr data-act="invoice" data-v="${i.id}" tabindex="0"><td><b>${esc(i.number||'Draft')}</b><br><span class="m">${mname(i.period)}</span></td><td>${esc(cust(i.customer_id).name)}<br><span class="m">${esc(con(i.contract_id).name)}</span></td><td class="n">${money(i.total)}</td><td class="n" data-l="Balance">${i.status==='issued'?money(i.balance):'—'}</td><td>${itag(i)}${i.status==='draft'&&i.warnings.length?`<br><span class="neg s">${i.warnings.reduce((t,w)=>t+w.count,0)} to check</span>`:''}${i.due_date&&i.status==='issued'?`<br><span class="m s">due ${fd(i.due_date)}</span>`:''}</td></tr>`),'No invoices for this month. Drafts are made by themselves on each contract’s billing day.'))}`;
}
function openInvoice(id){
  const i=D.invoices.find(x=>x.id===Number(id)); if(!i) return; const cu=cust(i.customer_id), draft=i.status==='draft', pend=D.approvals.filter(a=>a.status==='pending'&&a.ref_id===i.id&&['discount','cancel'].includes(a.kind)), foot=[];
  if(draft){ foot.push(B('icancel','Delete draft',i.id,'red'),B('adjust','Add a discount or charge',i.id)); if(boss()) foot.push(B('issue',cu.phone?'Approve and send':'Approve',i.id,'pri')); }
  if(i.status==='issued'){ foot.push(B('icancel','Cancel invoice',i.id,'red'),`<a class="btn" href="${esc(i.link)}" target="_blank" rel="noopener">Open customer’s page</a>`,B('isend',i.sent_at?'Send again':'Send',i.id)); if(i.balance>0) foot.push(...(i.sent_at?[B('iremind','Remind',i.id)]:[]),B('pay','Record payment',i.id,'pri')); }
  modal(`${i.number||'Draft'}, ${cu.name}, ${mname(i.period)}`,`<div>${itag(i)} ${i.cancel_reason?esc(i.cancel_reason):''}</div>${pend.map(a=>`<p class="note">Waiting for the owner: ${esc(a.summary)}</p>`).join('')}${draft&&i.warnings.length?`<div class="note"><b>Before you approve</b>${i.warnings.map(w=>`<div>${w.count} ${esc(w.text)} ${w.kind.startsWith('extra')?'':(w.ids||[]).slice(0,6).filter(x=>by.visits.has(x)).map(x=>B('visit',fd(by.visits.get(x).date),x,'sm')).join(' ')}</div>`).join('')}</div>`:''}
    <table>${[...i.lines,...i.adjustments].map(l=>`<tr><td>${esc(l.label)}${l.qty&&l.kind!=='fee'?`<br><span class="m">${l.qty} × ${money(l.price)}${l.visit_ids?` · ${l.visit_ids.filter(x=>by.visits.has(x)).map(x=>fd(by.visits.get(x).date)).join(', ')}`:''}</span>`:''}${draft&&l.kind==='adjust'?` ${B('unadjust','Take off',i.id+':'+l.id,'sm')}`:''}</td><td class="n ${l.amount<0?'neg':''}">${money(l.amount)}</td></tr>`).join('')}${i.tax?`<tr><td>${esc(D.config.tax_label)} ${i.tax_pct}%</td><td class="n">${money(i.tax)}</td></tr>`:''}<tr><td><b>Total</b></td><td class="n"><b>${money(i.total)}</b></td></tr>${i.paid?`<tr><td>Paid</td><td class="n">${money(i.paid)}</td></tr><tr><td><b>Balance</b></td><td class="n"><b>${money(i.balance)}</b></td></tr>`:''}</table>
    ${draft?`<p class="m s">${boss()?'Approving gives the invoice its number and locks these visits.':'Only the owner can approve this invoice.'} ${cu.phone?'':'This customer has no WhatsApp number.'}</p>`:''}`,foot.join(''),true);
}

/* ── Payments ── */
const PM={cash:'Cash',bank:'Bank transfer',upi:'UPI',card:'Card',cheque:'Cheque',online:'Online link'};
function rPayments(){
  const held=D.payments.filter(p=>p.staff_id&&!p.handed_over_at&&!p.reversed_at), owed=new Map(); for(const i of D.invoices) if(i.balance>0) owed.set(i.customer_id,(owed.get(i.customer_id)||0)+i.balance);
  return `${held.length?card('Cash with staff',held.map(p=>`<div class="item"><div><b>${esc(person(p.staff_id).name)}: ${money(p.amount)}</b><br><span class="m">${esc(cust(p.customer_id).name)}, ${fd(p.paid_on)}</span></div>${B('handover','Received from staff',p.id)}</div>`).join(''),`<b>${money(held.reduce((t,p)=>t+p.amount,0))}</b>`):''}
  <div class="g2" style="align-items:start">${card('Who owes',table(['Customer','#Balance',''],[...owed].sort((a,b)=>b[1]-a[1]).filter(([c])=>hit(cust(c).name)).map(([c,n])=>`<tr><td><b>${esc(cust(c).name)}</b></td><td class="n">${money(n)}</td><td class="n">${B('pay','Record payment','c'+c,'sm')}</td></tr>`),'Nobody owes anything.'))}${card('Paid ahead',table(['Customer','#Credit'],Object.entries(D.credit).filter(([,n])=>n>0).map(([c,n])=>`<tr><td>${esc(cust(Number(c)).name)}</td><td class="n">${money(n)}</td></tr>`),'No credit held. Extra money is used on the customer’s next invoice.'))}</div>
  ${card('Payments',table(['Date','Customer','How','#Amount',''],D.payments.filter(p=>hit(cust(p.customer_id).name,p.ref)).slice(0,200).map(p=>`<tr><td>${fd(p.paid_on)}</td><td><b>${esc(cust(p.customer_id).name)}</b><br><span class="m">${esc(D.invoices.find(i=>i.id===p.invoice_id)?.number||'')}</span></td><td>${PM[p.method]||''}${p.staff_id?`, ${esc(person(p.staff_id).name)}`:''}<br><span class="m">${esc(p.ref)}</span></td><td class="n">${p.reversed_at?`<s>${money(p.amount)}</s><br>${tag('Reversed','red')}`:money(p.amount)}</td><td class="n"><a class="btn sm" href="${esc(p.link)}" target="_blank" rel="noopener">Receipt</a> ${p.reversed_at?'':B('reverse','Reverse',p.id,'sm')}</td></tr>`),'No payments yet.'),B('pay','Record payment','','pri'))}`;
}
function openPay(v){
  const inv=D.invoices.find(i=>i.id===Number(v)), c=inv?.customer_id||(v[0]==='c'?Number(v.slice(1)):D.customers[0]?.id); if(!c) return toast('Add a customer first',1); const open=D.invoices.filter(i=>i.customer_id===c&&i.balance>0);
  modal('Record payment',`${F('yc','Customer',{v:c,opts:D.customers.map(x=>[x.id,x.name])})}<div class="g2">${F('yi','For',{v:inv?.id||open[0]?.id||'',opts:[...open.map(i=>[i.id,`${i.number}, ${money(i.balance)} left`]),['','Oldest open invoice, or keep as credit']]})}${F('ya',`Amount (${D.currency})`,{type:'number',v:(inv||open[0])?.balance||'',attr:'min="0" step="any"'})}${F('ym','How',{opts:Object.entries(PM).filter(([k])=>k!=='online')})}${F('yd','Date',{type:'date',v:D.today})}</div>${F('yr','Reference',{})}${CK('ys','Send the receipt on WhatsApp',true)}`,B('close','Cancel')+B('ysave','Save payment','','pri'));
}

/* ── Reports ── */
function rReports(){
  const ms=[prevM(D.today.slice(0,7)),D.today.slice(0,7)], m=ms.includes(month)?month:ms[0], R=D.reconcile[m]||[], inv=k=>D.invoices.find(i=>i.contract_id===k&&i.period===m&&i.status!=='cancelled'), old=k=>D.compare.find(x=>x.contract_id===k&&x.period===m)?.amount;
  const both=D.contracts.filter(c=>old(c.id)!=null&&inv(c.id)), diff=both.reduce((t,c)=>t+inv(c.id).total-old(c.id),0), seg=`<div class="seg">${ms.map(x=>`<button data-act="month" data-v="${x}" class="${x===m?'active':''}">${mname(x)}</button>`).join('')}</div>`;
  return `${card(`Done but not billed: ${money(D.unbilled.reduce((t,x)=>t+x.amount,0))}`,table(['Date','Customer','What','Why','#Amount'],D.unbilled.filter(x=>hit(cust(x.customer_id).name)).map(x=>`<tr ${x.type==='visit'?`data-act="visit" data-v="${x.id}" tabindex="0"`:''}><td>${fd(x.date)||'—'}</td><td>${esc(cust(x.customer_id).name)}</td><td>${x.type==='visit'?'Visit':x.type==='extra'?`Extra work: ${esc(x.text)}`:`Monthly fee, ${mname(x.text)}`}</td><td>${x.problem?tag('Customer problem open','red'):!x.approved?tag(x.type==='extra'?'Not marked done':'Not approved','amber'):tag(x.type==='month'?'No approved invoice':'Waiting for the invoice','blue')}</td><td class="n">${money(x.amount)}</td></tr>`),'Everything that was done is billed.'))}
  ${card('Planned, done and billed',table(['Contract','#Planned','#Done','#Billed','#Missed',''],R.filter(r=>r.planned||r.done).map(r=>`<tr><td><b>${esc(con(r.contract_id).name)}</b></td>${[['Planned',r.planned],['Done',r.done],['Billed',r.billed],['Missed',r.missed]].map(([l,x])=>`<td class="n" data-l="${l}">${x}</td>`).join('')}<td>${r.done>r.billed?`<span class="neg">${plural(r.done,'visit')} done but ${r.billed} billed</span>`:''}</td></tr>`),'No visits in this month.'),seg)}
  ${card('Old bill and new bill',`<p class="m" style="margin-bottom:8px">For one month, type what your current method billed. The difference shows money you were missing, or billing too much.</p>${table(['Contract','#Current method','#This system','#Difference'],D.contracts.filter(c=>inv(c.id)||old(c.id)!=null).map(c=>{ const i=inv(c.id), o=old(c.id), d=i&&o!=null?r2(i.total-o):null; return `<tr><td><b>${esc(c.name)}</b></td><td class="n"><input class="f" style="width:120px;text-align:right" type="number" min="0" step="any" value="${o??''}" data-old="${c.id}" data-m="${m}" aria-label="Current method, ${esc(c.name)}"></td><td class="n" data-l="This system">${i?money(i.total):'No invoice yet'}</td><td class="n" data-l="Difference">${d==null?'—':`<b>${d>0?'+':''}${money(d)}</b>`}</td></tr>`; }),'Make the drafts for this month first.')}${both.length?`<p style="margin-top:8px"><b>${diff>0?`${money(diff)} was missing from the old bills`:diff<0?`The old bills were ${money(-diff)} higher`:'Both give the same total'}</b> across ${plural(both.length,'contract')}.</p>`:''}`,seg)}
  ${card('Change log',table(['When','Who','What'],D.audit.slice(0,60).map(a=>`<tr><td class="s">${fd(a.at.slice(0,10))} ${clock(a.at)}</td><td class="s">${esc(a.who)}</td><td><b>${esc(a.action)}</b> <span class="m">${esc(a.detail)}</span></td></tr>`),'Nothing yet.'))}`;
}

/* ── Settings ── */
function rSettings(){
  const c=D.config, team=[...new Set(String(client.team_emails||'').split(/[,\s;]+/).concat(Object.keys(perms())).map(low).filter(e=>e.includes('@')&&e!==low(client.authentik_email)))], full=e=>['admin','general_manager'].includes(perms()[Object.keys(perms()).find(k=>low(k)===e)]?.role);
  return `${card('Who can do what',`<p class="m" style="margin-bottom:8px">Supervisors assign staff and approve work, and never see rates or invoices. Accounts make contracts and bills; rate changes, discounts and cancelled bills come to you. Cleaners are added on the Staff page.</p>${team.map(e=>`<div class="item"><div>${esc(e)}</div>${full(e)?tag('Full access'):`<select class="f" data-role="${esc(e)}" aria-label="Role of ${esc(e)}">${[['','No access'],['supervisor','Supervisor'],['accounts','Accounts']].map(([v,l])=>`<option value="${v}" ${(c.roles[e]||'')===v?'selected':''}>${l}</option>`).join('')}</select>`}</div>`).join('')||'<p class="empty">No teammates yet. Add them in General settings, Team.</p>'}`)}
  ${card('Work',`<div class="g2">${F('gs','Services, one per line',{area:1,v:c.services.join('\n')})}${F('gc','Checklist, one item per line',{area:1,v:c.checklist.join('\n')})}${F('gp','Extra work price list',{area:1,v:c.price_list.map(p=>`${p.name} = ${p.price}`).join('\n'),ph:'Sofa cleaning = 150',help:'One per line: name = price. Supervisors can only use these prices.'})}<div class="bar" style="flex-direction:column;align-items:stretch">${F('gg','Minutes late before an alert',{type:'number',v:c.grace_minutes})}${F('gh','Hours in a normal day',{type:'number',v:c.day_hours,help:'More is overtime.'})}${F('gr','Round staff time to minutes',{type:'number',v:c.round_minutes,help:'For contracts charged per hour.'})}</div></div><div style="margin-top:12px;display:grid;gap:8px">${CK('g1','Staff must add a photo before they check out',c.require_photo)}${CK('g2','AI looks at photos and flags poor ones',c.ai_photos)}${CK('g3','Ask the customer to confirm each visit on WhatsApp',c.auto_confirm)}</div>`)}
  ${card('Bills',`<div class="g2">${F('gi','Invoice number starts with',{v:c.invoice_prefix})}${F('gt','Name of the tax',{v:c.tax_label,ph:'GST, VAT'})}${F('gu','UPI ID',{v:c.upi_id,help:'For customers paying in INR.'})}${F('gd','Remind this many days after the due date',{v:c.remind_days.join(', ')})}</div>${F('gb','Business details at the end of the invoice',{area:1,v:c.business_text,ph:'Address, tax number'})}${F('gn','How to pay',{area:1,v:c.pay_note,ph:'Bank name, account number'})}<div style="margin-top:12px;display:grid;gap:8px">${CK('g4','Remind customers about unpaid invoices on WhatsApp',c.auto_remind)}</div><p class="m s" style="margin-top:8px">The payment link uses the Razorpay keys in Financial Planning, Settings.</p>`)}
  ${card('Daily summary on WhatsApp',`${CK('g5','Send me a summary every evening',c.summary_on)}<div class="g2" style="margin-top:10px">${F('gw','WhatsApp number',{type:'tel',v:c.summary_phone})}${F('gx','Hour of the day',{type:'number',v:c.summary_hour,attr:'min="0" max="23"'})}</div>`)}
  <div class="bar">${B('gsave','Save settings','','pri')}<span class="grow"></span>${EMBED?'':B('skin','Change dashboard skin')}</div>`;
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
  close, reload:()=>location.reload(), menu:()=>$('side').classList.toggle('open'), page:v=>go(v), enable:(v,b)=>enable(b),
  logout:()=>{ if(window.LV_IMPERSONATING&&window.lvEndImpersonation) return window.lvEndImpersonation(); location.href='dashboard.html?logout=1'; },
  copy:async v=>{ try{ await navigator.clipboard.writeText(v); toast('Copied'); }catch(e){ modal('Copy this',`<textarea rows="4" style="width:100%" readonly aria-label="Text to copy">${esc(v)}</textarea>`); } },
  week:v=>{ week=v==='0'?monday(D.today):addDays(week,Number(v)); render(); }, month:v=>{ month=v; render(); }, mstep:v=>{ month=v==='1'?nextM(month):prevM(month); render(); }, csv,
  visit:openVisit, suggest:v=>suggestIn(v,$('sug')), replace:v=>{ const x=by.visits.get(Number(v)); modal(`Who can go to ${site(x.site_id).name}?`,`<p class="m">${fd(x.date)}, ${x.start_time}. Now: ${esc(crew(x))}</p><div id="sug"></div>`); suggestIn(v,$('sug')); },
  give:(v,b)=>{ const [id,s]=v.split(':').map(Number), x=by.visits.get(id); visitDo(b,{id,do:'edit',staff_ids:isLate(x)?[...x.staff.filter(p=>p.in_at).map(p=>p.staff_id),s]:[...x.staff.map(p=>p.staff_id),s]},'Assigned. Tell them: it shows in their app now.'); },
  vsave:(v,b)=>visitDo(b,{id:Number(v),do:'edit',date:V('vd'),start_time:V('vt'),note:V('vn'),staff_ids:checked()},'Visit saved'),
  approve:(v,b)=>visitDo(b,{id:Number(v),do:'approve',billed_minutes:V('bh')?Math.round(num(V('bh'))*60):null},'Approved'), unapprove:(v,b)=>visitDo(b,{id:Number(v),do:'unapprove'},'Approval taken back'),
  approveall:async(v,b)=>{ b.disabled=true; let n=0; for(const x of D.visits.filter(x=>x.status==='done'&&!flags(x).length)) try{ await post('visit',{id:x.id,do:'approve'}); n++; }catch(e){ toast(e.message,1); } await load(); render(); toast(plural(n,'visit')+' approved'); },
  byhand:v=>{ const x=by.visits.get(Number(v)); modal('Enter times by hand',`<div class="g2">${F('hf','Started',{type:'time',v:x.start_time})}${F('ht','Finished',{type:'time'})}</div>${staffChecks(x.staff.map(s=>s.staff_id))}${F('why','Reason',{ph:'Phone was not working'})}`,B('close','Cancel')+B('byhand2','Save times',v,'pri')); },
  byhand2:(v,b)=>visitDo(b,{id:Number(v),do:'done',from:V('hf'),to:V('ht'),staff_ids:checked(),reason:V('why')},'Times saved. The visit can be approved now.'),
  missed:v=>reason('Mark missed','Reason','missed2',v,F('mby','Who missed it?',{opts:[['company','We did'],['customer','The customer: no entry, or they asked']]})), missed2:(v,b)=>visitDo(b,{id:Number(v),do:'missed',by:V('mby'),reason:V('why')},'Saved'),
  vcancel:v=>reason('Cancel visit','Reason','vcancel2',v), vcancel2:(v,b)=>visitDo(b,{id:Number(v),do:'cancel',reason:V('why')},'Visit cancelled'),
  repeat:v=>{ const x=by.visits.get(Number(v)); modal('Plan a repeat',`<div class="g2">${F('rd','Date',{type:'date',v:addDays(D.today,1)})}${F('rt','Start',{type:'time',v:x.start_time})}</div>${staffChecks(x.staff.map(s=>s.staff_id))}<p class="m">${x.status==='missed'?'It counts in place of the missed visit.':'It is free: it puts right work that was already charged.'}</p>`,B('close','Cancel')+B('repeat2','Plan the repeat',v,'pri')); }, repeat2:(v,b)=>visitDo(b,{id:Number(v),do:'repeat',date:V('rd'),start_time:V('rt'),staff_ids:checked()},'Repeat visit planned'),
  vsend:async(v,b)=>done(await save(b,'visit/send',{id:Number(v)},d=>d.send.ok?'Sent on WhatsApp':'Not sent by itself')), fixproblem:async(v,b)=>done(await save(b,'problem',{id:Number(v),note:V('pfix')},'Problem closed')), siteloc:async(v,b)=>done(await save(b,'site-location',{id:Number(v)},'Site location saved')),
  addvisit:()=>{ const o=D.contracts.filter(c=>!c.end_date||c.end_date>=D.today).flatMap(c=>c.lines.filter(live).map(l=>[c.id+':'+l.id,`${c.name}: ${l.service}, ${site(l.site_id).name}`])); if(!o.length) return toast('Add a contract first',1); modal('Add a visit',`${F('ak','Contract and service',{opts:o})}<div class="g2">${F('ad','Date',{type:'date',v:D.today})}${F('at','Start',{type:'time',v:'09:00'})}</div>${staffChecks([])}${F('an','Note for staff',{})}<p class="m">On a fixed monthly contract the fee does not cover it: add it as extra work too, so the customer approves the price.</p>`,B('close','Cancel')+B('addvisit2','Add visit','','pri')); },
  addvisit2:(v,b)=>{ const [c,l]=V('ak').split(':'); visitDo(b,{contract_id:Number(c),line_id:l,date:V('ad'),start_time:V('at'),note:V('an'),staff_ids:checked()},'Visit added'); },
  absent:()=>modal('Someone is absent',`<p class="m">Each of their visits that day goes to the best free person nearby.</p><div class="g2">${F('bs','Who?',{opts:D.staff.filter(s=>s.active).map(s=>[s.id,s.name])})}${F('bd','Day',{type:'date',v:D.today})}</div>`,B('close','Cancel')+B('absent2','Rearrange the day','','pri')),
  absent2:async(v,b)=>{ const d=await save(b,'absent',{staff_id:Number(V('bs')),date:V('bd')}); if(d){ const s=x=>esc(site(by.visits.get(x)?.site_id).name); modal('Day rearranged',`${d.moved.map(m=>`<div class="item"><div><b>${s(m.visit_id)}</b></div>${esc(m.name)}</div>`).join('')}${d.left.map(x=>`<div class="item"><div><b>${s(x)}</b><br><span class="neg">Nobody is free</span></div>${B('visit','Open',x)}</div>`).join('')}${!d.moved.length&&!d.left.length?'<p>They have no open visits that day.</p>':''}`,B('close','Done','','pri')); render(); } },
  leaveok:async(v,b)=>{ await save(b,'leave',{id:Number(v),approve:true},'Leave approved. Use “Someone is absent” to move their visits.'); render(); }, leaveno:async(v,b)=>{ await save(b,'leave',{id:Number(v)},'Leave refused'); render(); },
  decide:async(v,b)=>{ await save(b,'decide',{id:Number(v),approve:true},'Approved'); render(); }, refuse:async(v,b)=>{ await save(b,'decide',{id:Number(v)},'Refused'); render(); },
  contract:openContract, addline:()=>{ readContract(); const l=ed.lines.at(-1); ed.lines.push({...l,id:undefined,rates:undefined,rate:''}); drawContract(); }, delline:v=>{ readContract(); ed.lines.splice(Number(v),1); drawContract(); },
  ksave:async(v,b)=>{ readContract(); done(await save(b,'contract',ed,d=>d.pending?'Saved. The new rate waits for the owner.':`Contract saved, ${plural(d.visits,'visit')} planned`)); },
  customer:openCustomer, csave:async(v,b)=>{ const d=await save(b,'customer',{id:Number(v)||undefined,name:V('cn'),phone:V('cp'),email:V('ce'),tax_no:V('cx'),address:V('ca'),notes:V('co'),active:$('cv')?V('cv'):true},'Customer saved'); if(d){ v?close():openSite('c'+d.id); render(); } },
  site:openSite, ssave:async(v,b)=>{ const s=v[0]==='c'?{customer_id:Number(v.slice(1))}:by.sites.get(Number(v)); if(V('sl')&&!latlng(V('sl')).lat) return toast('Write the location as two numbers: 25.08, 55.14',1); done(await save(b,'site',{id:s.id,customer_id:s.customer_id,name:V('sn'),address:V('sa'),...latlng(V('sl')),radius:V('sr'),access_notes:V('sk'),active:$('sv')?V('sv'):true},'Site saved')); },
  person:openPerson, psave:async(v,b)=>{ if(V('ph')&&!latlng(V('ph')).lat) return toast('Write the area as two numbers: 25.08, 55.14',1); done(await save(b,'staff',{id:Number(v)||undefined,name:V('pn'),phone:V('pp'),language:V('pl'),skills:V('pk'),...latlng(V('ph')),active:$('pv')?V('pv'):true},'Saved')); },
  code:async(v,b)=>{ const s=person(Number(v)), d=await save(b,'staff-code',{id:Number(v)}); if(d) modal(`Sign-in code for ${s.name}`,`<p class="code">${esc(d.code)}</p><p>Give it only to them. It works once, for ${d.minutes} minutes, with the number +${esc(s.phone)}.</p>`,`<a class="btn" target="_blank" rel="noopener" href="${esc(wa(s.phone,`Open ${staffLink()} and sign in with your phone number. Your code: ${d.code}`))}">Send with WhatsApp</a>${B('close','Done','','pri')}`); },
  extra:openExtra, xsave:async(v,b)=>{ const p=V('xp'), [c,s]=(V('xk')||':').split(':').map(Number); if(!p) return toast('Choose the price',1); done(await save(b,'extra',{id:Number(v)||undefined,contract_id:c,site_id:s,description:V('xd'),qty:V('xq'),...(p==='*'?{unit_price:V('xu')}:{price_item:p})},d=>d.send?.ok?'Sent to the customer':'Saved')); },
  xdone:async(v,b)=>{ await save(b,'extra',{id:Number(v),do:'finish'},'Marked done. It goes on the next invoice.'); render(); }, xcancel:async(v,b)=>{ await save(b,'extra',{id:Number(v),do:'cancel'},'Withdrawn'); render(); },
  drafts:async(v,b)=>{ await save(b,'drafts',{period:v},d=>`${plural(d.made,'draft')} ready${d.issued?`, ${d.issued} already approved`:''}${d.empty?`, ${d.empty} with nothing to bill`:''}`); render(); },
  invoice:openInvoice, issue:async(v,b,early)=>{ const i=D.invoices.find(x=>x.id===Number(v)); b.disabled=true; try{ const d=await post('issue',{id:i.id,total:i.total,early:early===true}); await load(); close(); render(); toast(d.send?.ok?'Approved and sent':'Approved'); if(d.send&&!d.send.ok) manual(d.send); }catch(e){ if(e.code==='EARLY') modal('This month is not over',`<p>${mname(i.period)} is still running. Work done after today will not be on this invoice.</p>`,B('close','Wait')+B('issueearly','Approve anyway',v,'pri')); else{ toast(e.message,1); if(e.code==='CHANGED'){ await load(); openInvoice(v); } b.disabled=false; } } }, issueearly:(v,b)=>ACT.issue(v,b,true),
  isend:async(v,b)=>done(await save(b,'invoice/send',{id:Number(v)},d=>d.send.ok?'Sent on WhatsApp':'Not sent by itself')), iremind:async(v,b)=>done(await save(b,'invoice/send',{id:Number(v),reminder:true},d=>d.send.ok?'Reminder sent':'Not sent by itself')),
  icancel:v=>{ const i=D.invoices.find(x=>x.id===Number(v)); reason(i.status==='draft'?'Delete draft':'Cancel invoice','Reason','icancel2',v,i.status==='issued'?`<p>The visits can be billed again.${i.paid?` The ${money(i.paid)} already paid stays as the customer’s credit.`:''}</p>`:''); }, icancel2:async(v,b)=>done(await save(b,'cancel',{id:Number(v),reason:V('why')},'Cancelled')),
  adjust:v=>modal('Discount or charge',`${F('jk','Kind',{opts:[['-','Discount'],['+','Extra charge']]})}<div class="g2">${F('jl','What for? The customer sees this.',{})}${F('ja',`Amount (${D.currency})`,{type:'number',attr:'min="0" step="any"'})}</div>${boss()?'':'<p class="m">The owner approves it before it changes the bill.</p>'}`,B('close','Cancel')+B('adjust2',boss()?'Add to the bill':'Ask the owner',v,'pri')),
  adjust2:async(v,b)=>{ const d=await save(b,'adjust',{id:Number(v),label:V('jl'),amount:Math.abs(num(V('ja')))*(V('jk')==='-'?-1:1)},'Bill changed'); if(d){ openInvoice(v); render(); } }, unadjust:async(v,b)=>{ const [id,x]=v.split(':'), d=await save(b,'adjust',{id:Number(id),remove:x},'Taken off'); if(d){ openInvoice(id); render(); } },
  pay:v=>openPay(String(v)), ysave:async(v,b)=>done(await save(b,'payment',{customer_id:Number(V('yc')),invoice_id:Number(V('yi'))||null,amount:V('ya'),method:V('ym'),paid_on:V('yd'),ref:V('yr'),send:V('ys')},'Payment saved')),
  handover:async(v,b)=>{ await save(b,'payment',{id:Number(v),do:'handover'},'Cash received from staff'); render(); }, reverse:v=>reason('Reverse payment','Reason','reverse2',v), reverse2:async(v,b)=>done(await save(b,'payment',{id:Number(v),do:'reverse',reason:V('why')},'Payment reversed')),
  gsave:(v,b)=>saveSettings(b), skin:()=>window.LVSkins&&LVSkins.open({current:String(client.custom_dashboard||SKIN),canChange:fullAccess(),token,onSaved:(s,pg)=>{ if(pg&&!/cleaning\.html$/.test(pg)) setTimeout(()=>location.replace(pg),400); }}),
};
function wire(){
  if(wired) return; wired=true;
  const act=(e)=>{ const a=e.target.closest('[data-act]'), p=e.target.closest('[data-page]'); if(a){ if(a.tagName==='A') return; ACT[a.dataset.act]?.(a.dataset.v||'',a); }else if(p) go(p.dataset.page); };
  document.addEventListener('click',act);
  document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&$('modal').innerHTML) close(); else if(e.key==='Enter'&&e.target.matches?.('tr[data-act]')) act(e); });
  $('q').oninput=()=>{ q=low($('q').value); render(); };
  document.addEventListener('change',e=>{ const t=e.target;
    if(t.id==='who'){ who=t.value; render(); } else if(['kc','km'].includes(t.id)){ readContract(); drawContract(); } else if(t.id==='yc') openPay('c'+t.value);
    else if(t.dataset.old) save(t,'compare',{contract_id:Number(t.dataset.old),period:t.dataset.m,amount:t.value},'Saved').then(render); });
  window.addEventListener('message',e=>{ if(location.protocol!=='file:'&&e.origin!==location.origin) return; if(!Object.values(frames).some(f=>f.contentWindow===e.source)) return; const d=e.data||{};
    if(d.source==='lv-chats'&&d.type==='menu') $('side').classList.add('open'); else if(d.source==='lv-chats'&&d.type==='home') go('today'); else if(d.type==='set:navigate'){ const to={home:'today',chats:'inbox',broadcast:'campaigns',accounting:'accounting',cleaning:'today'}[d.page]; if(to) go(to); else location.href='dashboard.html?classic=1&page='+encodeURIComponent(d.page||'home'); } });
  document.addEventListener('visibilitychange',()=>{ if(document.hidden){ if(updReady&&!$('modal').innerHTML&&!typing()&&!MOD[page]) location.reload(); } else if(!$('modal').innerHTML&&!typing()) load(); });
  if(!EMBED&&'serviceWorker' in navigator&&location.protocol!=='file:'){ navigator.serviceWorker.register('sw.js').catch(()=>{}); navigator.serviceWorker.addEventListener('message',e=>{ if(e.data?.type==='lv-update'&&(!e.data.page||e.data.page==='/cleaning.html')) updReady=true; }); }
}
boot();
