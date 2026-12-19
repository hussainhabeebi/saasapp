/* Store data kept on this device, so the store screens open instantly on a PC.
   Orders, products and the client record are saved per client in localStorage the moment they
   arrive from the Worker; every store screen (dashboard Store Home in commerce-view.js, ecom.html,
   Chats with skin=commerce via chats-commerce.js) paints from that copy first, then refreshes it in
   the background. Same origin, so all three share one copy.
     LVEcomCache.get(clientId, kind)      → {at, data} | null
     LVEcomCache.set(clientId, kind, data)  (quietly skipped when the browser refuses — quota, private mode)
     LVEcomCache.clear(clientId)            on sign-out
   kinds used: 'orders' (latest 1000, newest first), 'orders-page' (ecom.html's 200), 'products', 'client'.
   Plain data only — no session token is ever stored here. */
(function(){
  'use strict';
  if(window.LVEcomCache) return;
  const PFX='lv_ecom_c1_';
  const MAX=2.5e6; // chars; a store with very large order notes just skips the copy
  const key=(cid,kind)=>PFX+String(cid||'')+'_'+kind;
  function get(cid,kind){
    if(!cid) return null;
    try{ const v=JSON.parse(localStorage.getItem(key(cid,kind))||'null'); return v&&v.data!==undefined?v:null; }catch(e){ return null; }
  }
  function set(cid,kind,data){
    if(!cid||data==null) return;
    try{
      const s=JSON.stringify({at:Date.now(),data});
      if(s.length>MAX){ localStorage.removeItem(key(cid,kind)); return; }
      localStorage.setItem(key(cid,kind),s);
    }catch(e){ try{ localStorage.removeItem(key(cid,kind)); }catch(_){} }
  }
  function clear(cid){
    try{ Object.keys(localStorage).filter(k=>k.startsWith(PFX)&&(!cid||k.startsWith(PFX+cid+'_'))).forEach(k=>localStorage.removeItem(k)); }catch(e){}
  }
  // Last 10 digits — the same key ecom.html's phoneKey() and the Worker use to tie orders to chats.
  const phoneKey=p=>{ const d=String(p||'').replace(/\D/g,''); return d.length>10?d.slice(-10):d; };
  window.LVEcomCache={get,set,clear,phoneKey};
})();
