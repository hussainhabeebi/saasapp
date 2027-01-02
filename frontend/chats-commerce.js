/* 🛒 Commerce layer for Chats (chats.html?skin=commerce) — store accounts in the dashboard's store
   workspace (commerce-view.js). Does nothing on any other skin. Adds, from the store's own orders and
   products (the same /ecom/* routes ecom.html reads, painted from LVEcomCache first so it's instant):
   - an order chip on every chat row (latest order value + status), matched by phone (last 10 digits);
   - store filters above the list: Ordered · To confirm · Processing · Shipped · Draft in chat · Not ordered;
   - an order strip at the top of the open chat: latest order, its stage, the customer's order count
     and lifetime value, "Open order" / "New order" (handled by the dashboard → Orders screen), and
     store quick replies (order update, tracking, review request, send a product) that fill the reply
     box for the agent to check and send — nothing is sent without the agent pressing Send.
   Hooks it uses in chats.html: window.lvRowChip, window.lvListFilter, window.lvOnThread. */
(function(){
  'use strict';
  if(!document.documentElement.classList.contains('skin-c')) return;
  if(typeof WORKER==='undefined'||typeof clientId==='undefined'||!clientId||!window.LVEcomCache) return;
  const C=window.LVEcomCache, pk=C.phoneKey;
  const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const STEPS=['pending','received','processing','shipped','delivered'];
  const STEP_LBL={pending:'New',received:'Confirmed',processing:'Packing',shipped:'Shipped',delivered:'Delivered'};
  const ST={draft:['Draft in chat','warn'],pending:['New','info'],received:['Confirmed','info'],processing:['Packing','info'],
    shipped:['Shipped','ship'],delivered:['Delivered','ok'],cancelled:['Cancelled','bad']};
  let orders=[], products=[], byPhone={}, storeRec=null, cmFilter='', loadedAt=0, loading=null;
  let takenFilter='', indexRows=[], indexAt=0, byKey=null, wantSeq=0;
  const asked=new Set(), noChat=new Set();       // phones already looked up on the server / that have no chat
  const memo=new Map(), latestMemo=new Map();   // phone → key, key → latest order (see latest())

  /* ── data ── */
  const num=v=>{ const n=parseFloat(v); return isNaN(n)?0:n; };
  const st=o=>String(o?.status||'pending').toLowerCase();
  const ts=o=>Date.parse(o?.CreatedAt||'')||Date.parse((o?.order_date||'')+'T12:00:00')||0;
  function money(v,cur){
    try{ return new Intl.NumberFormat('en-IN',{style:'currency',currency:cur||'INR',maximumFractionDigits:0}).format(Math.round(num(v))); }
    catch(_){ return (cur||'₹')+' '+Math.round(num(v)).toLocaleString('en-IN'); }
  }
  function index(){
    byPhone={}; latestMemo.clear(); byKey=null;
    const have=new Set(orders.map(o=>String(o.Id)));
    for(const o of indexRows.length?orders.concat(indexRows.filter(o=>!have.has(String(o.Id)))):orders){ const k=pk(o.customer_phone); if(k) (byPhone[k]=byPhone[k]||[]).push(o); }
    for(const k in byPhone) byPhone[k].sort((a,b)=>ts(b)-ts(a)||num(b.Id)-num(a.Id));
  }
  function apply(list,prods,rec){
    if(Array.isArray(list)){ orders=list; index(); }
    if(Array.isArray(prods)) products=prods.filter(p=>String(p.status||'active').toLowerCase()!=='inactive');
    if(rec&&!rec.error) storeRec=rec;
  }
  // Cached copy first (shared with the dashboard and ecom.html), then the network.
  (function fromCache(){
    const ix=C.get(clientId,'orders-index'); if(Array.isArray(ix?.data)){ indexRows=ix.data; indexAt=ix.at; }
    apply(C.get(clientId,'orders')?.data, C.get(clientId,'products')?.data, C.get(clientId,'client')?.data);
  })();
  // Light on the server: the store data is shared with the dashboard and the Orders screen through
  // LVEcomCache, so a copy any of them fetched in the last 5 minutes is used as it is. Otherwise only
  // recent orders (enough for the chips, strips and counts) are fetched; products only when the
  // product picker is opened. Never more than once per 5 minutes, and only while Chats is on screen.
  const FRESH=5*60*1000;
  const fresh=kind=>{ const c=C.get(clientId,kind); return c&&Date.now()-c.at<FRESH; };
  const getJ=(u,auth)=>fetch(u,auth?{headers:{Authorization:'Bearer '+sessionToken}}:undefined).then(r=>r.ok?r.json():null).catch(()=>null);
  // Every order, compact, for stores with more than the recent page: older orders keep their chip and
  // the store folders and "Order taken by" cover all of them. Every 15 minutes at most.
  let indexing=false;
  function loadIndex(force){
    if(indexing||(!force&&Date.now()-indexAt<15*60*1000)) return;
    indexing=true;
    getJ(`${WORKER}/ecom/orders/index?client_id=${encodeURIComponent(clientId)}`,true).then(d=>{
      indexAt=Date.now(); if(!Array.isArray(d?.list)) return;
      indexRows=d.list; C.set(clientId,'orders-index',indexRows); index(); repaint(); want();
    }).finally(()=>{ indexing=false; });
  }
  function load(force){
    if(loading) return loading;
    if(!force&&Date.now()-loadedAt<FRESH) return Promise.resolve();
    loadedAt=Date.now(); asked.clear(); noChat.clear(); byKey=null;
    if(!force&&fresh('orders')){ apply(C.get(clientId,'orders').data); repaint(); want(); if(orders.length>=100) loadIndex(); return Promise.resolve(); }
    const cid=encodeURIComponent(clientId);
    loading=Promise.all([
      getJ(`${WORKER}/ecom/orders?client_id=${cid}&sort=-order_date&limit=300`,true),
      storeRec?null:getJ(`${WORKER}/ecom/client?client_id=${cid}`),
    ]).then(([o,c])=>{
      // Keep a bigger copy another screen saved rather than overwrite it with the shorter list.
      const kept=C.get(clientId,'orders')?.data;
      if(o?.list&&!(Array.isArray(kept)&&kept.length>o.list.length&&fresh('orders'))) C.set(clientId,'orders',o.list);
      if(c&&!c.error) C.set(clientId,'client',c);
      apply(o?.list,null,c);
      repaint(); want();
      if(o?.list&&(o.list.length>=300||o.pageInfo?.isLastPage===false)) loadIndex(force);
    }).finally(()=>{ loading=null; });
    return loading;
  }
  function loadProducts(){
    if(products.length&&fresh('products')) return Promise.resolve();
    const c=C.get(clientId,'products'); if(c&&Array.isArray(c.data)&&c.data.length&&Date.now()-c.at<FRESH){ apply(null,c.data); return Promise.resolve(); }
    return getJ(`${WORKER}/ecom/products?client_id=${encodeURIComponent(clientId)}&limit=1000&include_inactive=true`).then(p=>{ if(p?.list){ C.set(clientId,'products',p.list); apply(null,p.list); } });
  }

  // Per-phone memo: the list's counts run these over every chat on each render.
  const keyOf=l=>{ const p=String(l?.Phone??''); let k=memo.get(p); if(k===undefined){ k=pk(p); memo.set(p,k); } return k; };
  const leadOrders=l=>byPhone[keyOf(l)]||[];
  const latest=l=>{ const k=keyOf(l); if(latestMemo.has(k)) return latestMemo.get(k);
    const o=pick(byPhone[k]); latestMemo.set(k,o); return o; };
  // The order a chat shows: its newest that isn't cancelled — of the person picked in "Order taken by".
  const takenKey=o=>String(o?.taken_by||'').trim().toLowerCase();
  function pick(all){
    const list=takenFilter?(all||[]).filter(o=>takenKey(o)===takenFilter):(all||[]);
    return list.find(x=>st(x)!=='cancelled')||list[0]||null;
  }
  const SOURCE_NAME={ai_bot:'AI bot',store_page:'Store page',whatsapp_cart:'WhatsApp shop'};
  function takenName(o){
    const k=takenKey(o); if(!k) return '';
    if(!k.includes('@')) return SOURCE_NAME[k]||o.taken_by_name||k;
    let n=''; try{ n=agentName(k); }catch(_){}
    return n&&n!==k.split('@')[0]?n:(o.taken_by_name||n||k.split('@')[0]);
  }

  /* ── styles ── */
  const css=document.createElement('style');
  css.textContent=`
.cm-row{display:flex;gap:6px;overflow-x:auto;padding:7px 12px;border-bottom:1px solid var(--line);scrollbar-width:none;flex:none;background:#fff}
.cm-row::-webkit-scrollbar{display:none}
.cm-row button{border:1px solid var(--line);background:#fff;border-radius:18px;padding:4px 10px;font-size:12px;color:var(--muted);white-space:nowrap;display:flex;gap:5px;align-items:center}
.cm-row button.on{background:#EDE9FE;border-color:#7C3AED;color:#6D28D9;font-weight:600}
.cm-row button b{font-family:"JetBrains Mono",ui-monospace,monospace;font-weight:500;font-size:11px}
.contact .row3 .lbl.cm{flex:0 0 auto;width:auto;max-width:none;display:inline-block;align-self:center;padding:1px 6px;font-size:10.5px;line-height:1.5;border-radius:5px;font-weight:600}
.contact .row3 .lbl.cmby{flex:0 0 auto;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 6px;font-size:10.5px;line-height:1.5;border-radius:5px;background:#F3E8FF;color:#6D28D9;font-weight:600}
.lbl.cm.info{background:#DBEAFE;color:#1D4ED8}.lbl.cm.ok{background:#D1FAE5;color:#047857}.lbl.cm.warn{background:#FEF3C7;color:#B45309}
.lbl.cm.ship{background:#E0F2FE;color:#0369A1}.lbl.cm.bad{background:#FEE2E2;color:#B91C1C}
#cmStrip{background:#fff;border-bottom:1px solid var(--line);padding:9px 14px 10px;flex:none;font-size:12.5px}
#cmStrip .top{display:flex;align-items:center;gap:8px 18px;flex-wrap:wrap}
#cmStrip .k{font-size:10.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
#cmStrip .v{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:13.5px;font-weight:500}
#cmStrip .acts{margin-left:auto;display:flex;gap:6px}
#cmStrip .b{border:1px solid var(--line);background:#fff;border-radius:8px;padding:5px 10px;font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap}
#cmStrip .b.p{background:#7C3AED;border-color:#7C3AED;color:#fff}
#cmStrip .b:hover{border-color:#7C3AED}
#cmStrip .steps{display:flex;margin-top:9px}
#cmStrip .stp{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;position:relative;font-size:10px;color:#8F88AD}
#cmStrip .stp::before{content:"";position:absolute;top:4px;left:-50%;width:100%;height:2px;background:var(--line)}
#cmStrip .stp:first-child::before{display:none}
#cmStrip .stp i{width:10px;height:10px;border-radius:50%;background:#fff;border:2px solid #C8C0E8;position:relative;z-index:1}
#cmStrip .stp.d{color:var(--muted)}#cmStrip .stp.d i{background:#7C3AED;border-color:#7C3AED}#cmStrip .stp.d::before{background:#7C3AED}
#cmStrip .stp.cur{color:#6D28D9;font-weight:600}
#cmStrip .qa{display:flex;gap:6px;margin-top:9px;overflow-x:auto;scrollbar-width:none}
#cmStrip .qa::-webkit-scrollbar{display:none}
#cmStrip .qa button{border:1px solid var(--line);background:#fff;border-radius:18px;padding:4px 10px;font-size:12px;white-space:nowrap;color:#2E2850}
#cmStrip .qa button:hover{border-color:#7C3AED;color:#6D28D9;background:#F7F5FF}
#cmStrip .muted{color:var(--muted)}
#cmPick{position:fixed;z-index:9999;width:320px;max-height:380px;display:flex;flex-direction:column;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 40px rgba(12,10,30,.18)}
#cmPick input{margin:8px;border:1px solid var(--line);border-radius:8px;padding:7px 10px;outline:0}
#cmPick input:focus{border-color:#7C3AED}
#cmPick .l{overflow:auto;padding:0 6px 6px}
#cmPick button{display:flex;width:100%;gap:10px;align-items:center;text-align:left;border:0;background:none;border-radius:8px;padding:6px}
#cmPick button:hover{background:#F7F5FF}
#cmPick img,#cmPick .ph{width:36px;height:36px;border-radius:8px;object-fit:cover;background:#EDE9FE;flex:none}
#cmPick small{display:block;color:var(--muted);font-size:11px}
@media(max-width:700px){#cmStrip .steps{display:none}}`;
  document.head.appendChild(css);

  /* ── list: chip + filters ── */
  window.lvRowChip=l=>{
    const o=latest(l); if(!o) return '';
    const [lbl,cls]=ST[st(o)]||[st(o),'info'];
    return `<span class="lbl cm ${cls}" title="Order #${e(o.order_id||o.Id)} · ${e(lbl)}${takenKey(o)?' · taken by '+e(takenName(o)):''}">${e(money(o.total,o.currency))} · ${e(lbl)}</span>`
      +(takenKey(o).includes('@')?`<span class="lbl cmby" title="Order taken by ${e(takenName(o))}">🛍 ${e(takenName(o).split(/\s+/)[0])}</span>`:'');
  };
  // Each folder is a test on the chat's latest order (null = none).
  const FILTERS=[
    ['','All chats',()=>true],
    ['ordered','Ordered',o=>!!o],
    ['confirm','To confirm',o=>!!o&&st(o)==='pending'],
    ['packing','Confirmed / packing',o=>!!o&&['received','processing'].includes(st(o))],
    ['shipped','Shipped',o=>!!o&&st(o)==='shipped'],
    ['draft','Draft in chat',o=>!!o&&st(o)==='draft'],
    ['none','Not ordered yet',o=>!o],
  ];
  const testOf=()=>(FILTERS.find(x=>x[0]===cmFilter)||FILTERS[0])[2];
  // Customers per folder, counted once from the orders themselves — not from the chats that happen to
  // be loaded, so the numbers are complete and don't cost a pass over every chat on each repaint.
  function counts(){
    if(byKey) return byKey;
    const n={}; let ordered=0;
    for(const k in byPhone){
      if(noChat.has(k)) continue;
      const o=pick(byPhone[k]); if(!o) continue; ordered++;
      for(const [f,,fn] of FILTERS) if(f&&f!=='none'&&fn(o)) n[f]=(n[f]||0)+1;
    }
    return byKey={n,ordered};
  }
  function countOf(k){
    if(k!=='none') return counts().n[k]||0;
    let all=null; try{ all=counts2&&counts2.all; }catch(_){}
    return Number.isFinite(all)?Math.max(0,all-counts().ordered):leads.filter(l=>!latest(l)).length;
  }
  function setFilterFn(){
    const f=testOf(), on=!!(cmFilter||takenFilter);
    window.lvListFilter=on?l=>{ const o=latest(l); return (!takenFilter||!!o)&&f(o); }:null;
    // Folders of customers with orders: the server is asked for exactly those chats, so nothing is paged.
    window.lvListAll=on&&(cmFilter!=='none'||!!takenFilter);
    want();
  }
  // Fetch the chats the filter needs that aren't on this page yet (300 numbers a call).
  function want(){
    const seq=++wantSeq; window.lvListBusy=false;
    if(!window.lvListAll) return;
    try{ if(!V2){ window.lvListAll=false; return; } }catch(_){ return; }
    const f=testOf(), here=new Set(leads.map(keyOf)), miss=[];
    for(const k in byPhone){ if(k.length<7||here.has(k)||asked.has(k)) continue; const o=pick(byPhone[k]); if(o&&f(o)) miss.push([ts(o),k]); }
    if(!miss.length) return;
    miss.sort((a,b)=>b[0]-a[0]);
    const parts=[]; for(let i=0;i<miss.length;i+=300) parts.push(miss.slice(i,i+300).map(x=>x[1]));
    window.lvListBusy=true;
    let left=parts.length;
    const run=async()=>{ while(parts.length&&seq===wantSeq){
      const phones=parts.shift(); phones.forEach(k=>asked.add(k));
      try{
        const d=await apiJson(WORKER+'/chats/v2/by-phones',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phones})});
        // These rows don't move the live-update marker: only the list's own rows do.
        const mark=rowsUpdatedAt; mergeRows(d.rows); rowsUpdatedAt=mark;
        const got=new Set((d.rows||[]).map(r=>pk(r.phone))); phones.forEach(k=>{ if(!got.has(k)) noChat.add(k); });
        byKey=null;
      }catch(_){ phones.forEach(k=>asked.delete(k)); }
      if(seq!==wantSeq) return;
      if(--left<=0) window.lvListBusy=false;
      paintRow(); paintFolders(); try{ renderContacts(); }catch(_){}
    } };
    run(); run();
  }
  // ⚙ Filters → "Order taken by": who took the order, which is not always who owns the chat.
  window.setOrderTaken=v=>{ takenFilter=v; latestMemo.clear(); byKey=null; setFilterFn(); try{ renderContacts(); }catch(_){} paintRow(); paintFolders(); };
  window.lvFlt={
    active:()=>takenFilter?[['taken','🛍 Order by '+takerName(takenFilter)]]:[],
    clear(k){
      if(k!=='taken'&&k!=='*') return false;
      if(takenFilter||(k==='*'&&cmFilter)){ takenFilter=''; if(k==='*') cmFilter=''; latestMemo.clear(); byKey=null; setFilterFn(); paintRow(); }
      return true;
    },
    section(sec,sel){
      const by={}; for(const k in byPhone) for(const t of new Set(byPhone[k].map(takenKey))) if(t) by[t]=(by[t]||0)+1;
      const list=Object.keys(by).sort((a,b)=>b.includes('@')-a.includes('@')||by[b]-by[a]);
      if(!list.length) return '';
      const opt=(v,t)=>`<option value="${e(v)}"${v===takenFilter?' selected':''}>${e(t)}</option>`;
      return sec('taken','Order taken by',sel('taken','setOrderTaken',opt('','Anyone')+list.map(t=>opt(t,`${takerName(t)} (${by[t]})`)).join('')));
    },
  };
  function takerName(t){ for(const k in byPhone){ const o=byPhone[k].find(x=>takenKey(x)===t); if(o) return takenName(o); } return t.split('@')[0]; }
  function paintRow(){
    let row=document.getElementById('cmRow');
    if(!row){
      const after=document.querySelector('.search-wrap'); if(!after) return;
      row=document.createElement('div'); row.id='cmRow'; row.className='cm-row'; row.setAttribute('aria-label','Store filters');
      after.insertAdjacentElement('afterend',row);
      row.addEventListener('click',ev=>{
        const b=ev.target.closest('button'); if(!b) return;
        cmFilter=cmFilter===b.dataset.f?'':b.dataset.f; setFilterFn(); paintRow();
        try{ renderContacts(); }catch(_){}
      });
    }
    const h=FILTERS.map(([k,lbl])=>`<button type="button" data-f="${k}" class="${cmFilter===k?'on':''}">${e(lbl)}${k?` <b>${countOf(k)}</b>`:''}</button>`).join('');
    if(row.lvHtml!==h){ row.innerHTML=h; row.lvHtml=h; }
  }

  /* ── open chat: order strip ── */
  function strip(lead){
    const top=document.querySelector('#main .chat-top'); if(!top) return;
    let s=document.getElementById('cmStrip');
    if(!s){ s=document.createElement('div'); s.id='cmStrip'; (document.getElementById('cmBotBar')||top).insertAdjacentElement('afterend',s); }
    const list=leadOrders(lead), o=latest(lead);
    const real=list.filter(x=>!['cancelled','draft'].includes(st(x)));
    const ltv=real.reduce((a,x)=>a+num(x.total),0);
    const summary=list.length?`${real.length} order${real.length===1?'':'s'} · ${money(ltv,o?.currency)} lifetime`:'No orders yet';
    if(!o){
      s.innerHTML=`<div class="top"><div><div class="k">Customer</div><div class="v">${e(summary)}</div></div>
        <div class="acts"><button class="b" data-a="product">🛍️ Send product</button><button class="b" data-a="form">📋 Send form</button><button class="b p" data-a="new">＋ New order</button></div></div>`;
    }else{
      const cur=st(o), at=STEPS.indexOf(cur), [lbl]=ST[cur]||[cur];
      const steps=at>=0?`<div class="steps">${STEPS.map((k,i)=>`<div class="stp${i<=at?' d':''}${i===at?' cur':''}"><i></i>${STEP_LBL[k]}</div>`).join('')}</div>`
        :`<div class="muted" style="margin-top:6px">${cur==='draft'?'Order is still a draft in this chat — confirm it to send it to Orders.':'This order was cancelled.'}</div>`;
      const qa=[['update','Order update']];
      if(o.tracking_url||o.tracking_number) qa.push(['track','Tracking']);
      if(cur==='delivered') qa.push(['review','Ask for review']);
      if(cur==='pending'&&/cod|cash/i.test(o.payment_method||'')) qa.push(['cod','Confirm COD']);
      qa.push(['product','Send product'],['form','Send form']);
      s.innerHTML=`<div class="top">
        <div><div class="k">Order</div><div class="v">#${e(o.order_id||o.Id)}</div></div>
        <div><div class="k">${e(o.payment_method||'Total')}</div><div class="v">${e(money(o.total,o.currency))}</div></div>
        <div><div class="k">Status</div><div class="v" style="font-family:inherit;font-weight:600">${e(lbl)}</div></div>
        ${takenKey(o)?`<div><div class="k">Order taken by</div><div class="v" style="font-family:inherit;font-weight:600">${e(takenName(o))}</div></div>`:''}
        <div><div class="k">Customer</div><div class="v" style="font-family:inherit;font-size:12.5px">${e(summary)}</div></div>
        <div class="acts"><button class="b" data-a="open">Open order</button><button class="b p" data-a="new">＋ New order</button></div></div>
        ${steps}<div class="qa">${qa.map(([k,l])=>`<button type="button" data-a="${k}">${e(l)}</button>`).join('')}</div>`;
    }
    s.onclick=ev=>{ const b=ev.target.closest('[data-a]'); if(b) act(b.dataset.a,lead,o,b); };
  }
  function fill(text){
    const m=document.getElementById('msg'); if(!m){ toast?.('Open a chat first'); return; }
    m.value=(m.value.trim()?m.value.replace(/\s+$/,'')+'\n':'')+text;
    try{ grow(m); }catch(_){} try{ onType(); }catch(_){} try{ updateAction(); }catch(_){}
    m.focus(); m.setSelectionRange(m.value.length,m.value.length);
  }
  const first=l=>String((typeof who==='function'?who(l):l?.Name)||'').split(/\s+/)[0]||'there';
  function act(a,lead,o,btn){
    const ref=o?`#${o.order_id||o.Id}`:'';
    if(a==='open'){ goParent('openOrder',{orderId:o.Id}); return; }
    if(a==='new'){ goParent('newOrder',{name:lead.Name||'',phone:lead.Phone||''}); return; }
    if(a==='product'){ picker(btn); return; }
    if(a==='form'){ sendForm(lead,btn); return; }
    if(a==='update') fill(`Hi ${first(lead)}, here's an update on your order ${ref} (${money(o.total,o.currency)}): it is ${String((ST[st(o)]||[st(o)])[0]).toLowerCase()}.${st(o)==='shipped'&&o.tracking_url?' Track it here: '+o.tracking_url:''} 😊`);
    else if(a==='track') fill(`Your order ${ref} is on the way 🚚 ${o.tracking_url?'Track it here: '+o.tracking_url:'Tracking number: '+o.tracking_number}`);
    else if(a==='review') fill(`Hi ${first(lead)}, hope you're loving your order ${ref} 😊 Could you leave us a quick review?${storeRec?.review_link?' '+storeRec.review_link:''}`);
    else if(a==='cod') fill(`Hi ${first(lead)}, your Cash on Delivery order ${ref} for ${money(o.total,o.currency)} is ready. Please reply YES to confirm so we can ship it today ✅`);
  }
  function goParent(type,data){
    if(typeof embedded!=='undefined'&&embedded&&typeof toParent==='function'){ toParent(type,data); return; }
    window.open(`ecom.html?client=${encodeURIComponent(clientId)}&tab=orders`,'_blank');
  }
  // 📋 The store's forms (Ecommerce → Forms): the link goes into the reply box, staff press Send.
  function sendForm(lead,anchor){
    getJ(`${WORKER}/ecom/forms?client_id=${encodeURIComponent(clientId)}`,true).then(d=>{
      const list=(d?.forms||[]).filter(f=>f.active);
      if(!d){ toast?.('Could not load your forms — try again'); return; }
      if(!list.length){ toast?.('No forms yet — make one in Ecommerce → Forms'); return; }
      const put=f=>fill(`Hi ${first(lead)}, please fill in this short form so we can take care of your request 😊\n${f.title}: ${f.url}`);
      if(list.length===1){ put(list[0]); return; }
      document.getElementById('cmPick')?.remove();
      const r=anchor.getBoundingClientRect(), p=document.createElement('div'); p.id='cmPick';
      p.style.top=Math.min(r.bottom+6,innerHeight-390)+'px'; p.style.left=Math.max(8,Math.min(r.left,innerWidth-330))+'px';
      p.innerHTML=`<div class="l">${list.map((f,i)=>`<button type="button" data-i="${i}"><span class="ph" style="display:grid;place-items:center">📋</span><span><b>${e(f.title)}</b><small>${f.fields.length} question${f.fields.length===1?'':'s'}</small></span></button>`).join('')}</div>`;
      document.body.appendChild(p);
      p.onclick=ev=>{ const b=ev.target.closest('button'); if(b){ put(list[+b.dataset.i]); p.remove(); } };
      setTimeout(()=>document.addEventListener('click',function off(ev){ if(!p.contains(ev.target)){ p.remove(); document.removeEventListener('click',off); } }),0);
    });
  }
  function picker(anchor){
    document.getElementById('cmPick')?.remove();
    if(!products.length||!fresh('products')){
      loadProducts().then(()=>{ if(products.length) picker(anchor); else { try{ toast('No products yet — add them in Products'); }catch(_){} } });
      if(!products.length) return;
    }
    const r=anchor.getBoundingClientRect(), p=document.createElement('div'); p.id='cmPick';
    p.style.top=Math.min(r.bottom+6,innerHeight-390)+'px'; p.style.left=Math.max(8,Math.min(r.left,innerWidth-330))+'px';
    p.innerHTML='<input placeholder="Search products" aria-label="Search products"><div class="l"></div>';
    document.body.appendChild(p);
    const inp=p.querySelector('input'), l=p.querySelector('.l');
    const paint=()=>{
      const q=inp.value.trim().toLowerCase();
      const list=products.filter(x=>!q||[x.name,x.sku,x.category].some(v=>String(v||'').toLowerCase().includes(q))).slice(0,60);
      l.innerHTML=list.length?list.map(x=>{ const out=x.stock!==undefined&&x.stock!==null&&x.stock!==''&&num(x.stock)<=0;
        return `<button type="button" data-id="${e(x.Id)}">${x.image_url?`<img src="${e(x.image_url)}" alt="" loading="lazy">`:'<span class="ph"></span>'}<span><b>${e(x.name)}</b><small>${e(money(x.price,x.currency))}${out?' · out of stock':''}</small></span></button>`; }).join('')
        :'<div class="muted" style="padding:10px">No match</div>';
    };
    paint(); inp.focus(); inp.oninput=paint;
    l.onclick=ev=>{ const b=ev.target.closest('button'); if(!b) return; const x=products.find(y=>String(y.Id)===b.dataset.id); if(!x) return;
      const link=x.product_link||x.shopify_product_url||'';
      fill(`*${x.name}* — ${money(x.price,x.currency)}${link?'\n'+link:''}`); p.remove(); };
    setTimeout(()=>document.addEventListener('click',function off(ev){ if(!p.contains(ev.target)){ p.remove(); document.removeEventListener('click',off); } }),0);
  }

  /* ── PC: full-width 4-column inbox (folders · chats · conversation · customer) ── */
  // ?fold=1 (the FMCG dashboard): the folders hide while a chat is open and come back over the list
  // when the mouse reaches the left edge or ☰; ☰ also works by tap. On a smaller screen or a zoomed
  // browser they always do, so the same inbox fits instead of the old one with two rows of filters.
  const FOLD=new URLSearchParams(location.search).get('fold')==='1';
  const ROOMY=matchMedia('(min-width:1100px)'), WIDE=FOLD?matchMedia('(min-width:701px)'):ROOMY;
  const H=document.documentElement;
  const isWide=()=>H.classList.contains('cm4');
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
    store:svg('<path d="M4 9l1.5-4.5h13L20 9"/><path d="M4 9h16v2a3 3 0 01-5.3 1.9A3 3 0 0112 14a3 3 0 01-2.7-1.1A3 3 0 014 11z"/><path d="M5.5 13.5V20h13v-6.5"/>'),
    search:svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
    filter:svg('<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>'),
    cart:svg('<path d="M3 4h2.2l2.2 11h10.4L20 7.5H6.6"/><circle cx="9.5" cy="19" r="1.3"/><circle cx="16.5" cy="19" r="1.3"/><path d="M13 9.5v4M11 11.5h4"/>'),
    refresh:svg('<path d="M20 11a8 8 0 10-2.3 6.2"/><path d="M20 4v7h-7"/>'),
    menu:svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
    bot:svg('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 4.5V8"/><circle cx="9.3" cy="13.3" r="1.1"/><circle cx="14.7" cy="13.3" r="1.1"/>'),
  };
  const FOLDER_NAME={all:'All',mine:'My inbox',unassigned:'Unassigned',unread:'Unread',needs:'Needs you',pending:'Pending',snoozed:'Snoozed',resolved:'Resolved'};
  const STORE_IC={ordered:'🛍️',confirm:'🆕',packing:'📦',shipped:'🚚',draft:'📝',none:'💬'};
  css.textContent+=`
html.cm4 #app{grid-template-columns:220px minmax(300px,360px) minmax(0,1fr)!important;max-width:none!important;box-shadow:none}
html.cm4 #filters,html.cm4 #cmRow,html.cm4 .side-top{display:none!important}
html.cm4 .sidebar .search-wrap{display:none}html.cm4.cm-search .sidebar .search-wrap{display:flex}
#cmFolders{display:none}
html.cm4.cm-fold #app{grid-template-columns:minmax(330px,380px) minmax(0,1fr)!important}
@media(max-width:1099px){html.cm4.cm-fold #app{grid-template-columns:minmax(260px,34%) minmax(0,1fr)!important}html.cm4.cm-fold #cmListHead{gap:0;padding:0 4px}html.cm4 #cmListHead .seg{flex:none}html.cm4 #cmListHead .seg button{padding-left:9px;padding-right:9px}}
html.cm4.cm-fold #cmFolders{position:fixed;left:0;top:0;bottom:0;width:232px;z-index:40;transform:translateX(-102%);visibility:hidden;transition:transform .18s ease,visibility .18s}
html.cm4.cm-fold.cm-peek #cmFolders{transform:none;visibility:visible;box-shadow:12px 0 32px rgba(12,10,30,.18)}
#cmEdge{display:none}html.cm4.cm-fold #cmEdge{display:block;position:fixed;left:0;top:0;bottom:0;width:12px;z-index:39}
#cmListHead .fold{display:none}html.cm4.cm-fold #cmListHead .fold{display:grid}
@media(prefers-reduced-motion:reduce){html.cm4.cm-fold #cmFolders{transition:none}}
html.cm4 #cmFolders{display:flex;flex-direction:column;min-height:0;overflow:auto;background:#fff;border-right:1px solid var(--line);padding:8px 8px 16px;font-size:13.5px}
#cmFolders .fh{display:flex;align-items:center;gap:8px;padding:4px 6px 10px;border-bottom:1px solid var(--line);margin-bottom:8px}
#cmFolders .fh b{font-family:"Space Grotesk",Inter,sans-serif;font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cmFolders .ib{width:32px;height:32px;display:grid;place-items:center;border:0;background:none;border-radius:8px;color:var(--muted);flex:none}
#cmFolders .ib:hover{background:#F5F3FF;color:#6D28D9}
#cmFolders .fd{display:flex;align-items:center;gap:10px;width:100%;border:0;background:none;border-radius:8px;padding:8px 10px;color:#2E2850;text-align:left}
#cmFolders .fd:hover{background:#F7F5FF}
#cmFolders .fd.on{background:#EDE9FE;color:#5B21B6;font-weight:600}
#cmFolders .fd .ic{width:18px;display:grid;place-items:center;color:var(--muted);flex:none;font-size:14px}
#cmFolders .fd.on .ic{color:#6D28D9}
#cmFolders .fd .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cmFolders .fd .n{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11.5px;color:var(--muted)}
#cmFolders .sec{margin:14px 10px 4px;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#8F88AD;font-weight:600}
#cmListHead{display:none}
html.cm4 #cmListHead{display:flex;align-items:center;gap:6px;height:52px;padding:0 10px 0 12px;border-bottom:1px solid var(--line);background:#fff;flex:none}
#cmListHead .seg{display:flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
#cmListHead .seg button{border:0;background:#fff;padding:5px 13px;font-size:12.5px;color:var(--muted)}
#cmListHead .seg button+button{border-left:1px solid var(--line)}
#cmListHead .seg button.on{background:#EDE9FE;color:#5B21B6;font-weight:600}
#cmListHead .sp{flex:1}
#cmListHead .ib{width:34px;height:34px;display:grid;place-items:center;border:0;background:none;border-radius:8px;color:#4B4470;position:relative}
#cmListHead .ib:hover,#cmListHead .ib.on{background:#F5F3FF;color:#6D28D9}
#cmListHead .ib .dot{position:absolute;top:6px;right:6px;width:7px;height:7px;border-radius:50%;background:#7C3AED}
#cmBotBar{display:flex;align-items:center;justify-content:center;gap:10px;background:#7C3AED;color:#fff;font-size:12.5px;font-weight:600;padding:5px 12px;flex:none}
#cmBotBar button{border:1px solid rgba(255,255,255,.55);background:transparent;color:#fff;border-radius:14px;padding:2px 10px;font-size:11.5px;font-weight:600}
#cmBotBar button:hover{background:rgba(255,255,255,.15)}
html.cm4 .main:has(#infoPanel:not(.hidden)){padding-right:320px}
html.cm4 .info-panel{top:0!important;width:320px;box-shadow:none;z-index:30}
html.cm4 #infoClose{display:none}
html.cm4 .main:has(#infoPanel:not(.hidden)) .to-bottom{right:340px}
.cm-prof{text-align:center;padding:22px 16px 12px;border-bottom:1px solid var(--line)}
.cm-prof .av{width:76px;height:76px;margin:0 auto 10px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#8B5CF6,#6D28D9);color:#fff;font-size:28px;font-weight:700}
.cm-prof b{display:block;font-size:15.5px}.cm-prof small{display:block;color:var(--muted);font-size:12.5px;margin-top:2px}
.info-panel .cm-sec{display:flex;align-items:center;justify-content:space-between;margin:16px 16px 6px}
.info-panel .cm-sec h4{margin:0}
.info-panel .cm-sec a{font-size:12px;color:#6D28D9;cursor:pointer;font-weight:600}
.cm-ord{display:block;width:calc(100% - 32px);margin:5px 16px;text-align:left;border:1px solid var(--line);border-radius:10px;background:#fff;padding:9px 11px;font-size:12.5px}
.cm-ord:hover{border-color:#7C3AED}
.cm-ord .r{display:flex;justify-content:space-between;align-items:center;gap:8px}
.cm-ord .r+.r{margin-top:4px;color:var(--muted);font-size:11.5px}
.cm-ord .mono{font-family:"JetBrains Mono",ui-monospace,monospace}
.cm-tags{display:flex;flex-wrap:wrap;gap:6px;margin:0 16px}
.cm-tags span{border:1px solid var(--line);border-radius:6px;padding:3px 8px;font-size:12px;background:#FBFAFF}
.cm-none{margin:0 16px;color:var(--muted);font-size:12.5px}
#cmMenuBtn{flex:none}
#cmMenu{position:absolute;bottom:calc(100% + 6px);left:8px;z-index:40;min-width:220px;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 34px rgba(12,10,30,.16);padding:6px}
#cmMenu button{display:flex;gap:10px;align-items:center;width:100%;border:0;background:none;text-align:left;border-radius:8px;padding:8px 10px;font-size:13.5px;color:#2E2850}
#cmMenu button:hover{background:#F5F3FF;color:#5B21B6}
#cmMenu button span{width:20px;text-align:center}`;

  // Folders mirror the list's own filter pills (same counts, same staff rules), so nothing is counted twice.
  function inboxPills(){
    return [...document.querySelectorAll('#filters .pill')].map(b=>{
      const m=/setFilter\('([^']+)'\)|applyView\((\d+)\)/.exec(b.getAttribute('onclick')||'');
      if(!m) return null;
      const n=b.querySelector('.n')?.textContent||'';
      return m[1]?{k:m[1],name:FOLDER_NAME[m[1]]||b.firstChild?.textContent||m[1],n,on:b.classList.contains('active')&&!cmFilter}
        :{view:+m[2],name:b.textContent,n:'',on:b.classList.contains('active')};
    }).filter(Boolean);
  }
  let peekT=0;
  const peek=(on,ms)=>{ clearTimeout(peekT); peekT=setTimeout(()=>H.classList.toggle('cm-peek',on&&H.classList.contains('cm-fold')),ms); };
  function paintFold(){
    if(!FOLD) return;
    const on=isWide()&&(!ROOMY.matches||typeof current!=='undefined'&&!!current); if(on===H.classList.contains('cm-fold')) return;
    H.classList.toggle('cm-fold',on); H.classList.remove('cm-peek');
  }
  function wireFold(f){
    if(!FOLD) return;
    const edge=document.createElement('div'); edge.id='cmEdge'; document.body.append(edge);
    edge.addEventListener('mouseenter',()=>peek(true,120)); edge.addEventListener('mouseleave',ev=>{ if(!f.contains(ev.relatedTarget)) peek(false,250); });
    f.addEventListener('mouseenter',()=>clearTimeout(peekT)); f.addEventListener('mouseleave',()=>peek(false,250));
    const btn=ev=>ev.target.closest?.('#cmListHead .fold');
    document.addEventListener('mouseover',ev=>{ if(btn(ev)&&matchMedia('(hover:hover)').matches) peek(true,120); });
    document.addEventListener('mouseout',ev=>{ if(btn(ev)&&!f.contains(ev.relatedTarget)) peek(false,350); });
    document.addEventListener('click',ev=>{ if(btn(ev)) peek(true,0); else if(!f.contains(ev.target)) peek(false,0); });
    document.addEventListener('keydown',ev=>{ if(ev.key==='Escape'&&H.classList.contains('cm-peek')){ ev.stopPropagation(); peek(false,0); } },true);
  }
  function paintFolders(){
    paintFold();
    if(!isWide()) return;
    const app=document.getElementById('app'); if(!app) return;
    let f=document.getElementById('cmFolders');
    if(!f){
      f=document.createElement('nav'); f.id='cmFolders'; f.setAttribute('aria-label','Inbox folders');
      app.insertBefore(f,app.firstChild); wireFold(f);
      f.addEventListener('click',ev=>{
        const b=ev.target.closest('button'); if(!b) return;
        if(b.dataset.menu!==undefined){ if(typeof toParent==='function') toParent('menu'); return; }
        if(b.dataset.k){ cmFilter=''; setFilterFn(); try{ if(customView) customView=null; }catch(_){} try{ setFilter(b.dataset.k); }catch(_){} }
        else if(b.dataset.view){ cmFilter=''; setFilterFn(); try{ applyView(+b.dataset.view); }catch(_){} }
        else if(b.dataset.s!==undefined){ cmFilter=cmFilter===b.dataset.s?'':b.dataset.s; setFilterFn(); try{ setFilter('all'); }catch(_){ try{ renderContacts(); }catch(__){} } }
        paintFolders(); paintRow();
      });
    }
    const ORDER=['all','mine','unassigned','unread','needs','pending','snoozed','resolved'], rank=k=>{ const i=ORDER.indexOf(k); return i<0?99:i; };
    const pills=inboxPills().sort((a,b)=>(a.k&&b.k)?rank(a.k)-rank(b.k):0);
    const name=storeRec?.client_name||storeRec?.store_name||'Store chats';
    const fd=(attr,ic,t,n,on)=>`<button type="button" class="fd${on?' on':''}" ${attr}><span class="ic">${ic}</span><span class="t">${e(t)}</span><span class="n">${e(n)}</span></button>`;
    const h=`<div class="fh">${typeof embedded!=='undefined'&&embedded?`<button type="button" class="ib" data-menu title="Store menu" aria-label="Store menu">${IC.menu}</button>`:''}<b title="${e(name)}">${e(name)}</b></div>`
      +pills.filter(p=>p.k).map(p=>fd(`data-k="${e(p.k)}"`,IC[p.k]||IC.all,p.name,p.n,p.on)).join('')
      +`<div class="sec">Store</div>`
      +FILTERS.filter(x=>x[0]).map(([k,l])=>fd(`data-s="${k}"`,STORE_IC[k]||IC.store,l,countOf(k),cmFilter===k)).join('')
      +(pills.some(p=>p.view)?`<div class="sec">Saved filters</div>`+pills.filter(p=>p.view).map(p=>fd(`data-view="${p.view}"`,IC.view,p.name,'',p.on)).join(''):'');
    if(f.lvHtml!==h){ f.innerHTML=h; f.lvHtml=h; }
  }
  function paintListHead(){
    if(!isWide()) return;
    const side=document.getElementById('sidebar'); if(!side) return;
    let h=document.getElementById('cmListHead');
    if(!h){
      h=document.createElement('div'); h.id='cmListHead';
      side.insertBefore(h,side.firstChild);
      h.addEventListener('click',ev=>{
        const b=ev.target.closest('button'); if(!b) return;
        const a=b.dataset.a;
        if(a==='human'||a==='bot'){ try{ setHandler(a); }catch(_){} }
        else if(a==='search'){ const on=!H.classList.contains('cm-search'); H.classList.toggle('cm-search',on); const q=document.getElementById('search'); if(on) q?.focus(); else if(q&&q.value){ q.value=''; try{ renderContacts(); }catch(_){} } }
        else if(a==='filter'){ try{ toggleFilterPanel(); }catch(_){} }
        else if(a==='order'){ goParent('newOrder',{}); }
        else if(a==='refresh'){ try{ refreshAll(); }catch(_){} load(true); }
        paintListHead();
      });
    }
    let hf=''; try{ hf=handlerFilter; }catch(_){}
    const fl=!!document.querySelector('#fltCount:not(.hidden)');
    const html=`${FOLD?`<button type="button" class="ib fold" data-a="folders" title="Folders" aria-label="Folders">${IC.menu}</button>`:''}<div class="seg" role="group" aria-label="Handled by"><button type="button" data-a="human" class="${hf==='human'?'on':''}">Human</button><button type="button" data-a="bot" class="${hf==='bot'?'on':''}">Bot</button></div><span class="sp"></span>
      <button type="button" class="ib${H.classList.contains('cm-search')?' on':''}" data-a="search" title="Search" aria-label="Search chats">${IC.search}</button>
      <button type="button" class="ib" data-a="order" title="New order" aria-label="New order">${IC.cart}</button>
      <button type="button" class="ib" data-a="filter" title="Filters" aria-label="Filters">${IC.filter}${fl?'<i class="dot"></i>':''}</button>
      <button type="button" class="ib" data-a="refresh" title="Refresh" aria-label="Refresh">${IC.refresh}</button>`;
    if(h.lvHtml!==html){ h.innerHTML=html; h.lvHtml=html; }   // not on every repaint: a click must find its button
  }
  // "The bot is active" under the chat header; hidden once a person takes over (Chats' own bar shows then).
  function paintBotBar(){
    const l=typeof current!=='undefined'?current:null, top=document.querySelector('#main .chat-top');
    let b=document.getElementById('cmBotBar');
    let human=true; try{ human=!l||takenOver(l)||(typeof isPersonal==='function'&&isPersonal(l)); }catch(_){}
    if(!top||human){ b?.remove(); return; }
    if(!b){ b=document.createElement('div'); b.id='cmBotBar'; }
    if(b.previousElementSibling!==top) top.insertAdjacentElement('afterend',b);
    b.innerHTML=`${IC.bot}<span>The bot is active</span><button type="button" title="Take over from the bot">Take over</button>`;
    b.querySelector('button').onclick=()=>{ try{ toggleHandover(); }catch(_){} };
  }
  // ☰ in the reply box: the store's actions in one place.
  function paintComposerMenu(lead){
    const wrap=document.getElementById('inputWrap'); if(!wrap||document.getElementById('cmMenuBtn')) return;
    const btn=document.createElement('button');
    btn.type='button'; btn.id='cmMenuBtn'; btn.className='icon-btn'; btn.title='Store actions'; btn.setAttribute('aria-label','Store actions'); btn.innerHTML=IC.menu;
    wrap.insertBefore(btn,wrap.firstChild);
    btn.onclick=ev=>{
      ev.stopPropagation();
      const old=document.getElementById('cmMenu'); if(old){ old.remove(); return; }
      const m=document.createElement('div'); m.id='cmMenu'; m.setAttribute('role','menu');
      const items=[['tpl','📋','Template message'],['product','🛍️','Send products'],['order','🛒','New order'],['emoji','🙂','Insert emoji'],['saved','💬','Insert saved reply'],['note','📝','Internal note']];
      m.innerHTML=items.map(([k,i,t])=>`<button type="button" role="menuitem" data-m="${k}"><span>${i}</span>${t}</button>`).join('');
      (document.getElementById('composer')||wrap).appendChild(m);
      m.onclick=e2=>{
        const b=e2.target.closest('[data-m]'); if(!b) return; e2.stopPropagation(); m.remove();
        const k=b.dataset.m, cur=typeof current!=='undefined'?current:lead;
        if(k==='tpl'){ try{ openTemplates(); }catch(_){} }
        else if(k==='product'){ picker(btn); }
        else if(k==='order'){ goParent('newOrder',{name:cur?.Name||'',phone:cur?.Phone||''}); }
        else if(k==='emoji'){ try{ togglePanel('emojiPanel'); }catch(_){} }
        else if(k==='saved'){ const x=document.getElementById('msg'); if(x){ if(!x.value.startsWith('/')) x.value='/'+x.value; x.focus(); try{ onType(); }catch(_){} } }
        else if(k==='note'){ try{ setComposeMode('note'); }catch(_){} }
      };
      setTimeout(()=>document.addEventListener('click',function off(e3){ if(!m.contains(e3.target)){ m.remove(); document.removeEventListener('click',off); } }),0);
    };
  }
  // Customer column: a profile head, their orders and tags above Chats' own contact details.
  function paintInfoExtras(){
    const p=document.getElementById('infoPanel'), l=typeof current!=='undefined'?current:null;
    if(!p||!l||p.classList.contains('hidden')) return;
    p.querySelector('.cm-extra')?.remove();
    const list=leadOrders(l), nm=(typeof who==='function'?who(l):l.Name)||'Customer';
    let ig=false; try{ ig=isIg(l); }catch(_){}
    const ini=(typeof initials==='function'?initials(l):nm.charAt(0))||'?';
    let tags=[]; try{ tags=labelsOf(l); }catch(_){}
    const html=`<div class="cm-prof"><div class="av">${e(ini)}</div><b>${e(nm)}</b><small>${e(ig?'Instagram':(l.Phone?'+'+String(l.Phone).replace(/^\+/,''):'WhatsApp'))}</small></div>
      <div class="cm-sec"><h4>Orders (${list.length})</h4><a data-c="new">＋ New order</a></div>
      ${list.length?list.slice(0,5).map(o=>{ const [lbl,cls]=ST[st(o)]||[st(o),'info'];
        return `<button type="button" class="cm-ord" data-o="${e(o.Id)}"><div class="r"><b class="mono">#${e(o.order_id||o.Id)}</b><span class="lbl cm ${cls}" style="padding:1px 6px;border-radius:5px;font-size:10.5px;font-weight:600">${e(lbl)}</span></div><div class="r"><span>${e(o.order_date||'')}${o.payment_method?' · '+e(o.payment_method):''}</span><b class="mono" style="color:var(--ink)">${e(money(o.total,o.currency))}</b></div></button>`; }).join('')
        :'<div class="cm-none">No orders yet</div>'}
      <div class="cm-sec"><h4>Tags (${tags.length})</h4><a data-c="tag">Add new</a></div>
      ${tags.length?`<div class="cm-tags">${tags.map(t=>`<span>${e(t)}</span>`).join('')}</div>`:'<div class="cm-none">No tags</div>'}`;
    const head=p.querySelector('.info-head');
    const box=document.createElement('div'); box.className='cm-extra'; box.innerHTML=html;
    if(head) head.insertAdjacentElement('afterend',box); else p.insertBefore(box,p.firstChild);
    box.onclick=ev=>{
      const o=ev.target.closest('[data-o]'); if(o){ goParent('openOrder',{orderId:o.dataset.o}); return; }
      const c=ev.target.closest('[data-c]'); if(!c) return;
      if(c.dataset.c==='new') goParent('newOrder',{name:l.Name||'',phone:l.Phone||''});
      else if(c.dataset.c==='tag'){ try{ openLabelPicker(c); }catch(_){} }
    };
  }
  function wrapGlobal(name,after){
    const fn=window[name]; if(typeof fn!=='function'||fn.__cm) return;
    const w=function(){ const r=fn.apply(this,arguments); try{ after(); }catch(_){} return r; };
    w.__cm=true; window[name]=w;
  }
  function setWide(){
    const on=WIDE.matches;
    H.classList.toggle('cm4',on);
    if(on){ paintFolders(); paintListHead(); if(ROOMY.matches) try{ if(typeof current!=='undefined'&&current) toggleInfo(true); }catch(_){} }
  }

  /* ── wiring ── */
  window.lvOnThread=lead=>{
    strip(lead); paintBotBar(); paintComposerMenu(lead);
    if(isWide()&&ROOMY.matches){ try{ toggleInfo(true); }catch(_){} }
  };
  function repaint(){
    paintRow(); paintFolders();
    try{ renderContacts(); }catch(_){}
    try{ if(typeof current!=='undefined'&&current){ strip(current); paintInfoExtras(); } }catch(_){}
  }
  const ready=()=>{
    wrapGlobal('renderFilters',()=>{ paintFolders(); paintListHead(); });
    wrapGlobal('renderHeaderCtl',paintBotBar);
    wrapGlobal('renderInfo',paintInfoExtras);
    setWide(); WIDE.addEventListener?.('change',setWide); if(FOLD) ROOMY.addEventListener?.('change',setWide);
    paintRow(); load();
  };
  if(document.querySelector('.search-wrap')) ready(); else window.addEventListener('load',ready);
  // The list re-renders often; keep the filter counts current without re-fetching.
  let t=null; const obs=new MutationObserver(()=>{ clearTimeout(t); t=setTimeout(paintRow,400); });
  const watch=()=>{ const el=document.getElementById('list'); if(el) obs.observe(el,{childList:true,subtree:true}); };
  watch(); window.addEventListener('load',watch);
  setInterval(()=>{ if(document.visibilityState==='visible') load(); },FRESH);
  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible') load(); });
})();
