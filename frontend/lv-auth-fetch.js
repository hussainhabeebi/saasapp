/* 🔒 Sends the signed-in session with every call to the Worker's account routes (/ecom, /edu, /bs,
   /attest, /ta): the Worker refuses them without it (cloudflare-worker/tenant-guard.js).
   Load before the page's own scripts. A call that already carries an Authorization header is left
   alone, and the session is only ever sent to the Worker itself. */
(function(){
  'use strict';
  if(window.LVAuthFetch) return; window.LVAuthFetch=true;
  const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
  const ROUTES=/^\/(ecom|edu|bs|attest|ta)\//, PUBLIC=/^\/ecom\/public\//;
  const token=()=>{ let t=new URLSearchParams(location.search).get('token')||''; if(!t) try{ t=localStorage.getItem('lv_session')||''; }catch(e){} return t; };
  const send=window.fetch.bind(window);
  window.fetch=function(input, init){
    try{
      if(typeof input==='string' && input.startsWith(WORKER+'/')){
        const p=new URL(input).pathname, t=token();
        if(t && ROUTES.test(p) && !PUBLIC.test(p)){
          const h=new Headers(init&&init.headers||{});
          if(!h.has('Authorization')){ h.set('Authorization','Bearer '+t); init={...init, headers:h}; }
        }
      }
    }catch(e){}
    return send(input, init);
  };
})();
