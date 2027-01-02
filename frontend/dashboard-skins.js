/* Dashboard skins — the look a client's whole team works in, picked by the account owner or an
   admin from the app itself (dashboard.html → profile menu → "Dashboard skin", or the Flight CRM's
   Settings). Saved on the account (POST /dashboard-skin, the same D1 row as Leadvyne Admin's
   "Custom dashboard"), so every login of the account opens that skin on phone and PC.

   LVSkins.open({current, canChange, token, onSaved})  — shows the picker.
   LVSkins.list                                          — the skins, for pages that need the names.
   LVSkins.url(key)                                      — the page a skin opens ('' = this dashboard). */
(function(){
  const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
  const SKINS=[
    {key:'', name:'Classic dashboard', page:'dashboard.html', tag:'All features',
     desc:'The full dashboard: every module, settings, AI bot, integrations and reports in one place.',
     prev:'classic'},
    {key:'travel-agency', name:'Travel Agency', page:'travel-skin.html', tag:'Travel agencies · Airindia chat flow',
     desc:'The complete dashboard for a travel agency: enquiries, trips, quotes, live flights, packages, visas, Umrah, fares and accounts, with the Inbox, General Settings and Travel Chat Style inside it. If you have not chosen a chat style yet, choosing this starts the Airindia chat flow on WhatsApp.',
     prev:'travel'},
    {key:'flight-crm', name:'Flight Lead CRM', page:'flight-crm.html', tag:'Fast · WhatsApp sales',
     desc:'A focused, quick-loading CRM for WhatsApp enquiries: lead IDs, sectors, 9-stage pipeline, follow-up reminders, staff and number reports — with the Inbox and Travel Agency modules inside it. Works offline from the device.',
     prev:'crm'},
    {key:'scallops', name:'Scallops — Enquiries & Quotations', page:'scallops.html', tag:'Telecallers + Quotation team',
     desc:'For destination and tour operators: telecallers capture each call step by step (customer, B2B/B2C, what to share or a quotation) and quotation requests go straight to the Quotation Team, who update pending, in progress, sent and booked. Travel Agency modules and the Inbox are inside it.',
     prev:'scallops'},
    {key:'kmc', name:'KMC — Treks, Batches & Payments', page:'kmc.html', tag:'Adventure club · Trip accounts',
     desc:'Built for Kerala Mountaineering Club: the 11-stage enquiry pipeline with bilingual drips, trips with departure batches, passenger instalments (Advance → Final), expenses, A4 receipts and reports — with the Travel Inbox, Campaigns, Drip Builder and Travel Agency modules inside it.',
     prev:'kmc'},
    {key:'hospitality', name:'Hospitality Skin', page:'hospitality-skin.html', tag:'Resorts & homestays · Hillora chat flow',
     desc:'For hill stays, resorts and homestays: enquiries with the stay details the bot collected, free stays for the guest\'s dates, bookings with advance and balance, arrivals, reports, and the Inbox, General Settings and Hospitality Settings inside it. Choosing it switches a hospitality account to the Hillora chat flow.',
     prev:'hosp'},
    {key:'ecom-crm', name:'Ecom CRM — Orders, Customers & Profit', page:'ecom-crm.html', tag:'Online stores · WhatsApp shop',
     desc:'For stores selling on WhatsApp: today\'s orders and money, the commerce Inbox, customers with their orders and baby details, profit per order, cash on delivery to collect, returns, expenses and reorder reminders. Your chat flow and Ecom settings stay as they are.',
     prev:'ecomcrm'},
    {key:'fmcg', name:'FMCG / Food & Beverages — WhatsApp orders', page:'fmcg.html', tag:'Spices, snacks, groceries · Order flow',
     desc:'For packed food and grocery brands that sell on WhatsApp: product → size → packs → address → payment QR by itself, then payments to check, orders to ship, delivery check and Google review. Orders board, stock, customers and the Inbox inside it. The order flow starts only when you switch it on in its settings.',
     prev:'fmcg'},
    {key:'cleaning', name:'Cleaning — Visits, Staff & Bills', page:'cleaning.html', tag:'Cleaning companies · Field staff',
     desc:'For cleaning companies: contracts plan the visits, staff check in on their phone with photos, customers confirm on WhatsApp, and approved work becomes the month\'s invoice. Owner, accounts and supervisor each see their own part, with the Inbox and Campaigns inside it. Needs the Cleaning module.',
     prev:'cleaning'},
  ];
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const CSS=`
.lvsk-bg{position:fixed;inset:0;background:rgba(11,37,64,.45);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;font-family:inherit}
.lvsk{background:#fff;color:#0B2540;border-radius:18px;width:min(760px,100%);max-height:92vh;overflow:auto;box-shadow:0 24px 60px rgba(11,37,64,.3);padding:22px}
.lvsk h3{margin:0 0 4px;font-size:19px}
.lvsk .lvsk-sub{color:#5B7089;font-size:13px;margin:0 0 16px}
.lvsk-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}
.lvsk-card{border:2px solid #E3EAF2;border-radius:14px;padding:12px;cursor:pointer;background:#fff;text-align:left;font:inherit;color:inherit;display:flex;flex-direction:column;gap:8px;transition:border-color .15s,box-shadow .15s}
.lvsk-card:hover{border-color:#9DB7D1}
.lvsk-card.on{border-color:#0f766e;box-shadow:0 0 0 3px rgba(15,118,110,.15)}
.lvsk-card[disabled]{cursor:default;opacity:.85}
.lvsk-card b{font-size:15px}
.lvsk-card .lvsk-tag{font-size:11px;font-weight:600;color:#0f766e;background:#E6F4F1;border-radius:20px;padding:2px 8px;align-self:flex-start}
.lvsk-card .lvsk-cur{font-size:11px;font-weight:700;color:#fff;background:#0f766e;border-radius:20px;padding:2px 8px;margin-left:6px}
.lvsk-card p{margin:0;font-size:12.5px;color:#5B7089;line-height:1.45}
.lvsk-pv{height:118px;border-radius:10px;background:#F2F6FA;overflow:hidden;display:flex;border:1px solid #E3EAF2}
.lvsk-pv.classic{flex-direction:column}
.lvsk-pv.classic .t{height:16px;background:#fff;border-bottom:1px solid #E3EAF2;display:flex;gap:5px;align-items:center;padding:0 8px}
.lvsk-pv.classic .t i{width:22px;height:5px;border-radius:3px;background:#C9D6E3}
.lvsk-pv.classic .t i:first-child{background:#2563eb}
.lvsk-pv.classic .b{flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:8px}
.lvsk-pv.classic .b i{background:#fff;border-radius:6px;border:1px solid #E3EAF2}
.lvsk-pv.classic .b i:nth-child(4){grid-column:span 2}
.lvsk-pv.crm .s{width:26%;background:#0B2540;padding:8px 6px;display:flex;flex-direction:column;gap:5px}
.lvsk-pv.crm .s i{height:6px;border-radius:3px;background:rgba(255,255,255,.2)}
.lvsk-pv.crm .s i:nth-child(2){background:#0f766e}
.lvsk-pv.crm .m{flex:1;padding:8px;display:flex;flex-direction:column;gap:5px}
.lvsk-pv.crm .k{display:flex;gap:5px}.lvsk-pv.crm .k i{flex:1;height:22px;border-radius:5px;background:#fff;border:1px solid #E3EAF2}
.lvsk-pv.crm .k i:first-child{background:#0f766e;border:0}
.lvsk-pv.crm .r{height:9px;border-radius:3px;background:#fff;border:1px solid #E3EAF2}
.lvsk-pv.scallops{flex-direction:column}
.lvsk-pv.scallops .t{height:16px;background:linear-gradient(90deg,#0B3A6E,#0E6BA8)}
.lvsk-pv.scallops .w{flex:1;display:flex}
.lvsk-pv.scallops .s{width:24%;background:#0B3A6E;padding:6px 5px;display:flex;flex-direction:column;gap:4px}
.lvsk-pv.scallops .s i{height:6px;border-radius:3px;background:rgba(255,255,255,.2)}
.lvsk-pv.scallops .s i:nth-child(2){background:#2F80ED}
.lvsk-pv.scallops .m{flex:1;padding:6px;display:flex;flex-direction:column;gap:4px}
.lvsk-pv.scallops .k{display:flex;gap:4px}.lvsk-pv.scallops .k i{flex:1;height:16px;border-radius:4px}
.lvsk-pv.scallops .k i:nth-child(1){background:#DCE9FB}.lvsk-pv.scallops .k i:nth-child(2){background:#E3EEFF}.lvsk-pv.scallops .k i:nth-child(3){background:#DDF5E6}.lvsk-pv.scallops .k i:nth-child(4){background:#FDEBD8}
.lvsk-pv.scallops .r{height:7px;border-radius:3px;background:#fff;border:1px solid #E3EAF2}
.lvsk-pv.scallops .d{flex:1;border-radius:5px;background:#fff;border:1px solid #E3EAF2;border-top:5px solid #0B3A6E}
.lvsk-pv.kmc{flex-direction:column}
.lvsk-pv.kmc .t{height:16px;background:linear-gradient(90deg,#14352B,#1F5B47);border-bottom:3px solid #E8A33D}
.lvsk-pv.kmc .w{flex:1;display:flex}
.lvsk-pv.kmc .s{width:24%;background:#14352B;padding:6px 5px;display:flex;flex-direction:column;gap:4px}
.lvsk-pv.kmc .s i{height:6px;border-radius:3px;background:rgba(255,255,255,.18)}
.lvsk-pv.kmc .s i:nth-child(2){background:#E8A33D}
.lvsk-pv.kmc .m{flex:1;padding:6px;display:flex;flex-direction:column;gap:4px}
.lvsk-pv.kmc .k{display:flex;gap:4px}.lvsk-pv.kmc .k i{flex:1;height:16px;border-radius:4px;background:#fff;border:1px solid #E3EAF2}
.lvsk-pv.kmc .k i:first-child{background:#1F5B47;border:0}
.lvsk-pv.kmc .p{flex:1;display:flex;gap:3px}.lvsk-pv.kmc .p i{flex:1;border-radius:4px;background:#fff;border:1px solid #E3EAF2;border-top:4px solid #E8A33D}
.lvsk-pv.kmc .p i:nth-child(2){border-top-color:#1F5B47}.lvsk-pv.kmc .p i:nth-child(3){border-top-color:#6B8F71}
.lvsk-pv.kmc.hosp .t{background:#FFFDF8;border-bottom:1px solid #E9E1D3}.lvsk-pv.kmc.hosp .s{background:#FFFDF8}.lvsk-pv.kmc.hosp .s i{background:#E4DAC7}.lvsk-pv.kmc.hosp .s i:nth-child(2){background:#1F6F4A}
.lvsk-pv.kmc.hosp .m{background:#F8F4EC}.lvsk-pv.kmc.hosp .k i:first-child{background:#1F6F4A}.lvsk-pv.kmc.hosp .p i{border-top-color:#B9803A}
.lvsk-pv.crm.trav .s{background:#fff;border-right:1px solid #DFE7F0}.lvsk-pv.crm.trav .s i{background:#D3DFEC}.lvsk-pv.crm.trav .s i:nth-child(2),.lvsk-pv.crm.trav .k i:first-child{background:#0B63B6}
.lvsk-pv.crm.ecomcrm .s{background:#1E1637}.lvsk-pv.crm.ecomcrm .s i:nth-child(2),.lvsk-pv.crm.ecomcrm .k i:first-child{background:#7C3AED}
.lvsk-pv.crm.fmcg .s{background:#2B1A12}.lvsk-pv.crm.fmcg .s i:nth-child(2),.lvsk-pv.crm.fmcg .k i:first-child{background:#C2410C}
.lvsk-pv.crm.clean .s{background:#0F3843}.lvsk-pv.crm.clean .s i:nth-child(2){background:#fff}.lvsk-pv.crm.clean .k i:first-child{background:#0E7490}
.lvsk-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:16px;flex-wrap:wrap}
.lvsk-note{font-size:12px;color:#5B7089;flex:1;min-width:200px}
.lvsk-btn{border:1px solid #D5DFEA;background:#fff;border-radius:10px;padding:9px 16px;font:inherit;font-weight:600;cursor:pointer;color:#0B2540}
.lvsk-btn.pri{background:#0f766e;border-color:#0f766e;color:#fff}
.lvsk-btn[disabled]{opacity:.5;cursor:default}
.lvsk-err{color:#b91c1c;font-size:12.5px;margin-top:8px}
body.dark .lvsk,html.dark .lvsk{background:#16212e;color:#E6EDF5}
body.dark .lvsk-card,html.dark .lvsk-card{background:#1c2938;border-color:#2b3b4e}
body.dark .lvsk-btn,html.dark .lvsk-btn{background:#1c2938;color:#E6EDF5;border-color:#2b3b4e}`;
  function prev(kind){
    if(kind==='kmc') return '<div class="lvsk-pv kmc"><div class="t"></div><div class="w"><div class="s"><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="m"><div class="k"><i></i><i></i><i></i><i></i></div><div class="p"><i></i><i></i><i></i><i></i></div></div></div></div>';
    if(kind==='hosp') return prev('kmc').replace('lvsk-pv kmc','lvsk-pv kmc hosp');
    if(kind==='scallops') return '<div class="lvsk-pv scallops"><div class="t"></div><div class="w"><div class="s"><i></i><i></i><i></i><i></i><i></i></div><div class="m"><div class="k"><i></i><i></i><i></i><i></i></div><div class="r"></div><div class="r"></div><div class="d"></div></div></div></div>';
    if(kind==='cleaning') return prev('crm').replace('lvsk-pv crm','lvsk-pv crm clean');
    if(kind==='travel') return prev('crm').replace('lvsk-pv crm','lvsk-pv crm trav');
    if(kind==='ecomcrm') return prev('crm').replace('lvsk-pv crm','lvsk-pv crm ecomcrm');
    if(kind==='fmcg') return prev('crm').replace('lvsk-pv crm','lvsk-pv crm fmcg');
    return kind==='crm'
      ? '<div class="lvsk-pv crm"><div class="s"><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="m"><div class="k"><i></i><i></i><i></i></div><div class="r"></div><div class="r"></div><div class="r"></div><div class="r"></div></div></div>'
      : '<div class="lvsk-pv classic"><div class="t"><i></i><i></i><i></i><i></i><i></i></div><div class="b"><i></i><i></i><i></i><i></i><i></i></div></div>';
  }
  function open({current='', canChange=false, token='', onSaved}={}){
    if(!document.getElementById('lvskCss')){ const st=document.createElement('style'); st.id='lvskCss'; st.textContent=CSS; document.head.appendChild(st); }
    document.querySelector('.lvsk-bg')?.remove();
    current=SKINS.some(s=>s.key===current)?current:'';
    let pick=current;
    const bg=document.createElement('div'); bg.className='lvsk-bg';
    bg.innerHTML=`<div class="lvsk" role="dialog" aria-modal="true" aria-label="Dashboard skin">
      <h3>🎨 Dashboard skin</h3>
      <p class="lvsk-sub">Choose how your team's dashboard looks and works. The skin applies to every login on this account, on phone and PC.</p>
      <div class="lvsk-grid">${SKINS.map(s=>`<button class="lvsk-card ${s.key===pick?'on':''}" data-k="${esc(s.key)}" ${canChange?'':'disabled'}>
        ${prev(s.prev)}<div><b>${esc(s.name)}</b>${s.key===current?'<span class="lvsk-cur">Current</span>':''}</div>
        <span class="lvsk-tag">${esc(s.tag)}</span><p>${esc(s.desc)}</p></button>`).join('')}</div>
      <div class="lvsk-foot"><div class="lvsk-note">${canChange?'You can switch back at any time. The Classic dashboard stays one click away from every skin.':'Only the account owner or an admin can change the skin — ask them if you want a different one.'}</div>
        <button class="lvsk-btn" data-x>Close</button>${canChange?'<button class="lvsk-btn pri" data-save disabled>Use this skin</button>':''}</div>
      <div class="lvsk-err" hidden></div></div>`;
    document.body.appendChild(bg);
    const close=()=>bg.remove();
    bg.addEventListener('click',e=>{ if(e.target===bg||e.target.closest('[data-x]')) close(); });
    document.addEventListener('keydown',function k(e){ if(e.key==='Escape'){ close(); document.removeEventListener('keydown',k); } });
    const save=bg.querySelector('[data-save]'), err=bg.querySelector('.lvsk-err');
    bg.querySelectorAll('.lvsk-card').forEach(c=>c.onclick=()=>{ if(!canChange) return; pick=c.dataset.k;
      bg.querySelectorAll('.lvsk-card').forEach(x=>x.classList.toggle('on',x===c)); save.disabled=pick===current; });
    if(save) save.onclick=async()=>{
      save.disabled=true; save.textContent='Saving…'; err.hidden=true;
      try{
        const r=await fetch(WORKER+'/dashboard-skin',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({skin:pick})});
        const d=await r.json().catch(()=>({}));
        if(!r.ok) throw new Error(d.error||('HTTP '+r.status));
        close(); if(d.chat_flow_error) alert(d.chat_flow_error); onSaved&&onSaved(pick, url(pick));
      }catch(e){ err.textContent='Could not save: '+e.message; err.hidden=false; save.disabled=false; save.textContent='Use this skin'; }
    };
  }
  function url(key){ return (SKINS.find(s=>s.key===key)||SKINS[0]).page; }
  window.LVSkins={list:SKINS, open, url};
})();
