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

  /* ── data ── */
  const num=v=>{ const n=parseFloat(v); return isNaN(n)?0:n; };
  const st=o=>String(o?.status||'pending').toLowerCase();
  const ts=o=>Date.parse(o?.CreatedAt||'')||Date.parse((o?.order_date||'')+'T12:00:00')||0;
  function money(v,cur){
    try{ return new Intl.NumberFormat('en-IN',{style:'currency',currency:cur||'INR',maximumFractionDigits:0}).format(Math.round(num(v))); }
    catch(_){ return (cur||'₹')+' '+Math.round(num(v)).toLocaleString('en-IN'); }
  }
  function index(){
    byPhone={};
    for(const o of orders){ const k=pk(o.customer_phone); if(k) (byPhone[k]=byPhone[k]||[]).push(o); }
    for(const k in byPhone) byPhone[k].sort((a,b)=>ts(b)-ts(a));
  }
  function apply(list,prods,rec){
    if(Array.isArray(list)){ orders=list; index(); }
    if(Array.isArray(prods)) products=prods.filter(p=>String(p.status||'active').toLowerCase()!=='inactive');
    if(rec&&!rec.error) storeRec=rec;
  }
  // Cached copy first (shared with the dashboard and ecom.html), then the network.
  (function fromCache(){
    apply(C.get(clientId,'orders')?.data, C.get(clientId,'products')?.data, C.get(clientId,'client')?.data);
  })();
  function load(force){
    if(loading) return loading;
    if(!force&&Date.now()-loadedAt<60000) return Promise.resolve();
    const cid=encodeURIComponent(clientId), get=u=>fetch(u).then(r=>r.ok?r.json():null).catch(()=>null);
    loading=Promise.all([
      get(`${WORKER}/ecom/orders?client_id=${cid}&sort=-order_date&limit=1000`),
      get(`${WORKER}/ecom/products?client_id=${cid}&limit=1000&include_inactive=true`),
      storeRec?null:get(`${WORKER}/ecom/client?client_id=${cid}`),
    ]).then(([o,p,c])=>{
      if(o?.list){ C.set(clientId,'orders',o.list); }
      if(p?.list){ C.set(clientId,'products',p.list); }
      apply(o?.list,p?.list,c);
      loadedAt=Date.now();
      repaint();
    }).finally(()=>{ loading=null; });
    return loading;
  }

  const leadOrders=l=>byPhone[pk(l?.Phone)]||[];
  const latest=l=>{ const list=leadOrders(l); return list.find(o=>st(o)!=='cancelled')||list[0]||null; };

  /* ── styles ── */
  const css=document.createElement('style');
  css.textContent=`
.cm-row{display:flex;gap:6px;overflow-x:auto;padding:7px 12px;border-bottom:1px solid var(--line);scrollbar-width:none;flex:none;background:#fff}
.cm-row::-webkit-scrollbar{display:none}
.cm-row button{border:1px solid var(--line);background:#fff;border-radius:18px;padding:4px 10px;font-size:12px;color:var(--muted);white-space:nowrap;display:flex;gap:5px;align-items:center}
.cm-row button.on{background:#EDE9FE;border-color:#7C3AED;color:#6D28D9;font-weight:600}
.cm-row button b{font-family:"JetBrains Mono",ui-monospace,monospace;font-weight:500;font-size:11px}
.contact .row3 .lbl.cm{flex:0 0 auto;width:auto;max-width:none;display:inline-block;align-self:center;padding:1px 6px;font-size:10.5px;line-height:1.5;border-radius:5px;font-weight:600}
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
    return `<span class="lbl cm ${cls}" title="Order #${e(o.order_id||o.Id)} · ${e(lbl)}">${e(money(o.total,o.currency))} · ${e(lbl)}</span>`;
  };
  const FILTERS=[
    ['','All chats',()=>true],
    ['ordered','Ordered',l=>!!latest(l)],
    ['confirm','To confirm',l=>!!latest(l)&&st(latest(l))==='pending'],
    ['packing','Confirmed / packing',l=>!!latest(l)&&['received','processing'].includes(st(latest(l)))],
    ['shipped','Shipped',l=>!!latest(l)&&st(latest(l))==='shipped'],
    ['draft','Draft in chat',l=>!!latest(l)&&st(latest(l))==='draft'],
    ['none','Not ordered yet',l=>!latest(l)],
  ];
  function setFilterFn(){
    const f=FILTERS.find(x=>x[0]===cmFilter);
    window.lvListFilter=cmFilter&&f?f[2]:null;
  }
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
    const all=(typeof leads!=='undefined'?leads:[]);
    row.innerHTML=FILTERS.map(([k,lbl,fn])=>`<button type="button" data-f="${k}" class="${cmFilter===k?'on':''}">${e(lbl)}${k?` <b>${all.filter(fn).length}</b>`:''}</button>`).join('');
  }

  /* ── open chat: order strip ── */
  function strip(lead){
    const top=document.querySelector('#main .chat-top'); if(!top) return;
    let s=document.getElementById('cmStrip');
    if(!s){ s=document.createElement('div'); s.id='cmStrip'; top.insertAdjacentElement('afterend',s); }
    const list=leadOrders(lead), o=latest(lead);
    const real=list.filter(x=>!['cancelled','draft'].includes(st(x)));
    const ltv=real.reduce((a,x)=>a+num(x.total),0);
    const summary=list.length?`${real.length} order${real.length===1?'':'s'} · ${money(ltv,o?.currency)} lifetime`:'No orders yet';
    if(!o){
      s.innerHTML=`<div class="top"><div><div class="k">Customer</div><div class="v">${e(summary)}</div></div>
        <div class="acts"><button class="b" data-a="product">🛍️ Send product</button><button class="b p" data-a="new">＋ New order</button></div></div>`;
    }else{
      const cur=st(o), at=STEPS.indexOf(cur), [lbl]=ST[cur]||[cur];
      const steps=at>=0?`<div class="steps">${STEPS.map((k,i)=>`<div class="stp${i<=at?' d':''}${i===at?' cur':''}"><i></i>${STEP_LBL[k]}</div>`).join('')}</div>`
        :`<div class="muted" style="margin-top:6px">${cur==='draft'?'Order is still a draft in this chat — confirm it to send it to Orders.':'This order was cancelled.'}</div>`;
      const qa=[['update','Order update']];
      if(o.tracking_url||o.tracking_number) qa.push(['track','Tracking']);
      if(cur==='delivered') qa.push(['review','Ask for review']);
      if(cur==='pending'&&/cod|cash/i.test(o.payment_method||'')) qa.push(['cod','Confirm COD']);
      qa.push(['product','Send product']);
      s.innerHTML=`<div class="top">
        <div><div class="k">Order</div><div class="v">#${e(o.order_id||o.Id)}</div></div>
        <div><div class="k">${e(o.payment_method||'Total')}</div><div class="v">${e(money(o.total,o.currency))}</div></div>
        <div><div class="k">Status</div><div class="v" style="font-family:inherit;font-weight:600">${e(lbl)}</div></div>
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
    if(a==='update') fill(`Hi ${first(lead)}, here's an update on your order ${ref} (${money(o.total,o.currency)}): it is ${String((ST[st(o)]||[st(o)])[0]).toLowerCase()}.${st(o)==='shipped'&&o.tracking_url?' Track it here: '+o.tracking_url:''} 😊`);
    else if(a==='track') fill(`Your order ${ref} is on the way 🚚 ${o.tracking_url?'Track it here: '+o.tracking_url:'Tracking number: '+o.tracking_number}`);
    else if(a==='review') fill(`Hi ${first(lead)}, hope you're loving your order ${ref} 😊 Could you leave us a quick review?${storeRec?.review_link?' '+storeRec.review_link:''}`);
    else if(a==='cod') fill(`Hi ${first(lead)}, your Cash on Delivery order ${ref} for ${money(o.total,o.currency)} is ready. Please reply YES to confirm so we can ship it today ✅`);
  }
  function goParent(type,data){
    if(typeof embedded!=='undefined'&&embedded&&typeof toParent==='function'){ toParent(type,data); return; }
    window.open(`ecom.html?client=${encodeURIComponent(clientId)}&tab=orders`,'_blank');
  }
  function picker(anchor){
    document.getElementById('cmPick')?.remove();
    if(!products.length){ toast?.('No products yet — add them in Products'); load(true); return; }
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

  /* ── wiring ── */
  window.lvOnThread=lead=>{ strip(lead); };
  function repaint(){
    paintRow();
    try{ renderContacts(); }catch(_){}
    try{ if(typeof current!=='undefined'&&current) strip(current); }catch(_){}
  }
  const ready=()=>{ paintRow(); load(); };
  if(document.querySelector('.search-wrap')) ready(); else window.addEventListener('load',ready);
  // The list re-renders often; keep the filter counts current without re-fetching.
  let t=null; const obs=new MutationObserver(()=>{ clearTimeout(t); t=setTimeout(paintRow,400); });
  const watch=()=>{ const el=document.getElementById('list'); if(el) obs.observe(el,{childList:true,subtree:true}); };
  watch(); window.addEventListener('load',watch);
  setInterval(()=>{ if(document.visibilityState==='visible') load(); },60000);
  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible') load(); });
})();
