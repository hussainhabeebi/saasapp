/* ── ✈️ Travel workspace kit (travel-kit.css) — shared behaviour for every Travel Agency tab and window ──
   window.TK:
     TK.theme()                         switch the page to the shared look (html.tk)
     TK.skeleton(kind)                  placeholder while data loads ('page' | 'list' | 'cards')
     TK.state({kind,icon,title,text,action:{label,fn}})   empty / error screen with one clear action
     TK.toast(msg)                      short message
     TK.undoWait(msg,{ms,doneMsg})      → Promise<boolean>: true = go ahead, false = the user pressed Undo
     TK.bulk(opts)                      tick rows, act on them together (bar at the bottom)
     TK.message(contacts,text,{onOpen}) WhatsApp several people, one tap each ({name} and each contact's own vars:{…})
     TK.exportCsv(name,cols,rows) / TK.print(title,cols,rows)
     TK.responsiveTables()              tables turn into cards on phones (labels from the header)
     TK.searchKey(open)                 Ctrl / ⌘ + K: open the search (in a frame: ask the dashboard)
     TK.palette({search,open,recentKey})   the search window itself
   No dependencies; safe to load twice. Bump ?v= on the <script> tags when changing this file. */
(function(){
if(window.TK) return;
const TK=window.TK={};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
TK.esc=esc;
TK.inFrame=(()=>{ try{ return window.parent!==window; }catch(e){ return true; } })();
const fns=new Map(); let fnN=0;
TK._run=id=>{ const f=fns.get(id); if(f) f(); };
const reg=fn=>{ const id='f'+(++fnN); fns.set(id,fn); if(fns.size>300) fns.delete(fns.keys().next().value); return id; };

TK.theme=()=>{ document.documentElement.classList.add('tk'); TK.responsiveTables(); };

TK.skeleton=(kind='page')=>{
  if(kind==='list') return `<div class="tk-skel" aria-label="Loading" role="status">${'<i class="r"></i>'.repeat(6)}</div>`;
  if(kind==='cards') return `<div class="tk-skel" aria-label="Loading" role="status"><div class="g">${'<i></i>'.repeat(6)}</div></div>`;
  return `<div class="tk-skel" aria-label="Loading" role="status"><i class="t"></i><div class="g"><i></i><i></i><i></i><i></i></div><i class="b"></i></div>`;
};
TK.state=({kind='empty',icon,title,text='',action}={})=>{
  const ic=icon||(kind==='error'?'⚠️':kind==='offline'?'📡':'🗂️');
  const btn=action?`<button type="button" onclick="TK._run('${reg(action.fn)}')">${esc(action.label)}</button>`:'';
  return `<div class="tk-state${kind==='error'||kind==='offline'?' err':''}" role="${kind==='error'?'alert':'status'}"><div class="ic">${ic}</div><b>${esc(title||(kind==='error'?'Something went wrong':'Nothing here yet'))}</b>${text?`<p>${esc(text)}</p>`:''}${btn}</div>`;
};
// Friendly wording for the usual failures.
TK.errorText=e=>{
  const m=String(e?.message||e||''), s=Number(e?.status)||0;
  if(!navigator.onLine||s===0&&/fetch|network|connect/i.test(m)) return {kind:'offline',title:'You are offline',text:'Check the internet connection, then try again.'};
  if(s===401) return {kind:'error',title:'Your session has ended',text:'Sign in again from the dashboard.'};
  if(s===403) return {kind:'error',title:'Not available for your role',text:m};
  if([502,503,504].includes(s)) return {kind:'error',title:'The server is busy',text:m||'It usually answers again within a minute.'};
  return {kind:'error',title:'Could not load this',text:m};
};

/* toasts and Undo */
let toastEl=null;
function showToast(html,ms){
  toastEl?.remove(); const t=document.createElement('div'); t.className='tk-toast'; t.setAttribute('role','status'); t.innerHTML=html; document.body.appendChild(t); toastEl=t;
  if(ms) setTimeout(()=>{ if(toastEl===t){ t.remove(); toastEl=null; } },ms);
  return t;
}
TK.toast=(msg,ms=3200)=>{ showToast(`<span>${esc(msg)}</span>`,ms); };
const pending=new Set();
// Waits a few seconds so a mistake can be undone; the change is made only after that.
TK.undoWait=(msg,{ms=window.TK_UNDO_MS||6000,doneMsg}={})=>new Promise(res=>{
  const t=showToast(`<span>${esc(msg)}</span><button type="button">Undo</button><span class="bar" style="animation-duration:${ms}ms"></span>`,0);
  let done=false; const finish=ok=>{ if(done) return; done=true; pending.delete(finish); clearTimeout(timer); if(toastEl===t){ t.remove(); toastEl=null; } if(!ok) TK.toast('Undone — nothing was changed'); else if(doneMsg) TK.toast(doneMsg); res(ok); };
  const timer=setTimeout(()=>finish(true),ms);
  t.querySelector('button').onclick=()=>finish(false);
  pending.add(finish);
});
// Leaving the page inside the Undo window still makes the change.
window.addEventListener('pagehide',()=>{ for(const f of [...pending]) f(true); });

/* export / print */
const csvCell=v=>{ let s=String(v??''); if(/^[=+\-@]/.test(s)) s="'"+s; return /[",\n\r]/.test(s)?`"${s.replace(/"/g,'""')}"`:s; };
TK.exportCsv=(name,cols,rows)=>{
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(['﻿'+[cols,...rows].map(r=>r.map(csvCell).join(',')).join('\r\n')],{type:'text/csv'}));
  a.download=(name||'export')+'.csv'; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },1000);
};
TK.print=(title,cols,rows)=>{
  const w=window.open('','_blank'); if(!w){ TK.toast('Allow pop-ups to print.'); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:12px/1.4 Arial,sans-serif;margin:24px;color:#111}h1{font-size:17px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:5px 7px;text-align:left}th{background:#F1F5F9}@media print{button{display:none}}</style></head><body>
    <h1>${esc(title)}</h1><table><thead><tr>${cols.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table><p><button onclick="print()">Print / Save as PDF</button></p></body></html>`);
  w.document.close();
};

/* WhatsApp several people */
const waNum=(raw,cc)=>{ let d=String(raw||'').replace(/\D/g,''); if(d.startsWith('00')) d=d.slice(2); else if(d.startsWith('0')&&cc) d=cc+d.slice(1); else if(d.length&&d.length<=8&&cc) d=cc+d; return d.length>=8?d:''; };
TK.message=(contacts,text='',{cc='974',title='Message on WhatsApp',onOpen}={})=>{
  const list=contacts.map(c=>({...c,wa:waNum(c.phone,cc)}));
  const ov=document.createElement('div'); ov.className='tk-ov';
  ov.innerHTML=`<div class="tk-msg" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>💬 ${esc(title)}</h3>
    <div style="font-size:12.5px;color:#5B7C93;margin-bottom:6px">Write once, then tap <b>Open</b> for each person — WhatsApp opens with the message ready. <code>{name}</code> becomes each person's name.</div>
    <textarea>${esc(text)}</textarea><div class="ls" style="margin-top:8px">${list.map((c,i)=>`<div class="row"><div class="n"><b>${esc(c.name||'—')}</b><small>${esc(c.phone||'no mobile')}</small></div>${c.wa?`<a class="go" data-i="${i}" target="_blank" rel="noopener">Open</a>`:'<span style="font-size:12px;color:#B45309">No valid mobile</span>'}</div>`).join('')}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px"><span style="font-size:12px;color:#5B7C93">${list.filter(c=>c.wa).length} of ${list.length} can be messaged</span><button type="button" data-close>Close</button></div></div>`;
  const ta=()=>ov.querySelector('textarea').value;
  ov.addEventListener('click',e=>{ const a=e.target.closest('a[data-i]');
    if(a){ const c=list[+a.dataset.i]; a.href=`https://wa.me/${c.wa}?text=${encodeURIComponent((c.text||ta()).replace(/\{(\w+)\}/g,(m,k)=>k==='name'?(c.name||''):c.vars&&c.vars[k]!=null?String(c.vars[k]):m))}`; a.classList.remove('go'); a.classList.add('sent'); a.textContent='Opened ✓'; try{ onOpen&&onOpen(c); }catch(err){} return; }
    if(e.target===ov||e.target.closest('[data-close]')) ov.remove(); });
  document.addEventListener('keydown',function k(e){ if(e.key==='Escape'){ ov.remove(); document.removeEventListener('keydown',k); } });
  document.body.appendChild(ov); ov.querySelector('textarea').focus();
};

/* bulk actions: tick rows / cards, then act on them together */
const sels=new Map();   // opts.key → Set of ids, kept across re-renders
TK.bulk=(opts)=>{
  const root=typeof opts.root==='string'?document.querySelector(opts.root):opts.root; if(!root) return;
  const key=opts.key||'bulk', sel=sels.get(key)||new Set(); sels.set(key,sel);
  const items=[...root.querySelectorAll(opts.items)];
  const present=new Set(items.map(el=>String(opts.id(el))));
  for(const id of [...sel]) if(!present.has(id)) sel.delete(id);
  items.forEach(el=>{
    const id=String(opts.id(el));
    let box=opts.checkbox?el.querySelector(opts.checkbox):el.querySelector(':scope [data-tk-bulk]');
    if(!box){ const lab=document.createElement('label'); lab.className='tk-chk'; lab.title='Select'; lab.innerHTML='<input type="checkbox" data-tk-bulk aria-label="Select">';
      lab.addEventListener('click',e=>e.stopPropagation());
      const host=opts.place?opts.place(el):el; host.insertBefore(lab,host.firstChild); box=lab.querySelector('input'); }
    box.checked=sel.has(id); el.classList.toggle('tk-sel',sel.has(id));
    box.onchange=()=>{ box.checked?sel.add(id):sel.delete(id); el.classList.toggle('tk-sel',box.checked); bar(); };
  });
  const barId='tkBulk_'+key;
  function bar(){
    let b=document.getElementById(barId);
    if(!sel.size){ b?.remove(); return; }
    if(!b){ b=document.createElement('div'); b.id=barId; b.className='tk-bulk'; b.setAttribute('role','toolbar'); (typeof opts.barHost==='string'?document.querySelector(opts.barHost):opts.barHost||root.parentNode||document.body).appendChild(b); }
    const acts=opts.actions.filter(a=>!a.min||sel.size>=a.min);
    b.innerHTML=`<b>${sel.size} selected</b><button type="button" data-all>Select all ${items.length}</button>${acts.map((a,i)=>a.options?`<select data-a="${i}" aria-label="${esc(a.label)}"><option value="">${esc(a.label)}…</option>${a.options.map(([v,l])=>`<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`:`<button type="button" data-a="${i}">${esc(a.label)}</button>`).join('')}<span class="sp"></span><button type="button" data-clear>Clear</button>`;
    const rows=()=>items.filter(el=>sel.has(String(opts.id(el))));
    b.onclick=async e=>{
      if(e.target.closest('[data-all]')){ items.forEach(el=>sel.add(String(opts.id(el)))); TK.bulk(opts); return; }
      if(e.target.closest('[data-clear]')){ sel.clear(); TK.bulk(opts); return; }
      const bt=e.target.closest('button[data-a]'); if(bt){ const a=acts[+bt.dataset.a]; await a.run([...sel],rows()); if(a.clear!==false){ sel.clear(); } TK.bulk(opts); }
    };
    b.onchange=async e=>{ const s=e.target.closest('select[data-a]'); if(!s||!s.value) return; const a=acts[+s.dataset.a]; await a.run([...sel],rows(),s.value); sel.clear(); TK.bulk(opts); };
  }
  bar();
};
TK.bulkClear=key=>{ sels.get(key)?.clear(); document.getElementById('tkBulk_'+key)?.remove(); };

/* tables → cards on phones: each cell gets its column's name */
let rtObs=null;
function label(table){
  if(table.dataset.tkRt==='off') return;
  const head=table.tHead?.rows?.[0]; if(!head) return;
  const names=[]; for(const th of head.cells){ const n=th.textContent.trim(); for(let i=0;i<(th.colSpan||1);i++) names.push(n); }
  if(names.length<3) return;
  table.classList.add('tk-rt');
  for(const tb of table.tBodies) for(const tr of tb.rows){ let c=0; for(const td of tr.cells){ if(!td.hasAttribute('data-label')) td.setAttribute('data-label',names[c]||''); c+=td.colSpan||1; } }
}
TK.responsiveTables=()=>{
  document.querySelectorAll('table').forEach(label);
  if(rtObs||!window.MutationObserver) return;
  let q=false;
  rtObs=new MutationObserver(()=>{ if(q) return; q=true; requestAnimationFrame(()=>{ q=false; document.querySelectorAll('table:not(.tk-rt)').forEach(label); document.querySelectorAll('table.tk-rt').forEach(label); }); });
  rtObs.observe(document.body,{childList:true,subtree:true});
};

/* 🔎 Ctrl / ⌘ + K */
TK.searchKey=(open)=>{
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&String(e.key).toLowerCase()==='k'){
      e.preventDefault();
      if(open) open(); else if(TK.inFrame) window.parent.postMessage({type:'tk:search'},TK.target());
    }
  });
};
TK.palette=({search,open,recentKey='tk_recent',placeholder='Search travellers, booking / visa refs, passports, phone numbers…'})=>{
  if(document.querySelector('.tk-ov[data-pal]')) return;
  const ov=document.createElement('div'); ov.className='tk-ov'; ov.dataset.pal='1';
  ov.innerHTML=`<div class="tk-pal" role="dialog" aria-modal="true" aria-label="Search"><div class="in"><span aria-hidden="true">🔎</span><input type="search" placeholder="${esc(placeholder)}" aria-label="Search" autocomplete="off"><kbd>Esc</kbd></div><div class="res" role="listbox"></div>
    <div class="foot"><span><span class="tk-kbd">↑</span> <span class="tk-kbd">↓</span> move</span><span><span class="tk-kbd">Enter</span> open</span><span>Trips · Umrah · Visas · Travellers</span></div></div>`;
  document.body.appendChild(ov);
  const inp=ov.querySelector('input'), res=ov.querySelector('.res');
  let items=[], on=0, timer=null, seq=0;
  const recent=()=>{ try{ return JSON.parse(localStorage.getItem(recentKey)||'[]'); }catch(e){ return []; } };
  const remember=it=>{ try{ localStorage.setItem(recentKey,JSON.stringify([it,...recent().filter(x=>JSON.stringify(x.open)!==JSON.stringify(it.open))].slice(0,6))); }catch(e){} };
  const draw=(groups,hint)=>{
    items=[]; on=0;
    const html=groups.map(g=>`<div class="gh">${esc(g.label)}</div>${g.items.map(it=>{ items.push(it); const i=items.length-1; return `<div class="it" role="option" data-i="${i}"><div><div class="t">${esc(it.title)}</div>${it.sub?`<div class="s">${esc(it.sub)}</div>`:''}</div>${it.badge?`<span class="bd">${esc(it.badge)}</span>`:''}</div>`; }).join('')}`).join('');
    res.innerHTML=html||`<div class="hint">${esc(hint||'')}</div>`; mark();
  };
  const mark=()=>res.querySelectorAll('.it').forEach((el,i)=>{ el.classList.toggle('on',i===on); el.setAttribute('aria-selected',i===on); if(i===on) el.scrollIntoView({block:'nearest'}); });
  const close=()=>ov.remove();
  const go=i=>{ const it=items[i]; if(!it) return; remember(it); close(); open(it); };
  const run=async()=>{
    const q=inp.value.trim(), my=++seq;
    if(q.length<2){ const r=recent(); draw(r.length?[{label:'Recent',items:r}]:[],'Type at least 2 letters or digits — a name, booking / visa ref, passport or phone number.'); return; }
    res.innerHTML=`<div class="hint">Searching…</div>`;
    try{ const r=await search(q); if(my!==seq) return; draw(r.groups||[],`Nothing found for “${q}”.`); }
    catch(e){ if(my===seq) res.innerHTML=`<div class="hint">⚠️ ${esc(e.message||'Search failed')}</div>`; }
  };
  inp.addEventListener('input',()=>{ clearTimeout(timer); timer=setTimeout(run,180); });
  inp.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'){ e.preventDefault(); if(items.length){ on=(on+1)%items.length; mark(); } }
    else if(e.key==='ArrowUp'){ e.preventDefault(); if(items.length){ on=(on-1+items.length)%items.length; mark(); } }
    else if(e.key==='Enter'){ e.preventDefault(); go(on); }
    else if(e.key==='Escape'){ close(); }
  });
  res.addEventListener('click',e=>{ const it=e.target.closest('.it'); if(it) go(+it.dataset.i); });
  ov.addEventListener('click',e=>{ if(e.target===ov) close(); });
  run(); inp.focus();
};

/* "Open this record" requests from the dashboard's search; each page registers what it can open. */
// Same-origin checks (file:// pages, used by local tests, have the origin "null").
TK.target=()=>location.origin==='null'?'*':location.origin;
TK.sameOrigin=e=>e.origin===location.origin||(location.protocol==='file:'&&/^(null|file:\/\/)$/.test(e.origin));
TK.onOpen=(handler)=>{
  const seen=new Set();
  window.addEventListener('message',async e=>{
    if(!TK.sameOrigin(e)||e.data?.type!=='tk:open'||seen.has(e.data.nonce)) return;
    seen.add(e.data.nonce);
    try{ await handler(e.data); }catch(err){ console.warn('[tk] open failed',err); }
    try{ e.source?.postMessage({type:'tk:opened',nonce:e.data.nonce},TK.target()); }catch(err){}
  });
  window.__tkReady=true;
};
})();
