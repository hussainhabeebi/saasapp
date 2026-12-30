/* ✉️ Email inside the Chats page (chats.html). Adds a "Chats | Email" switch above the chat list; Email
   opens mail.html over the chats in its own frame, so the two never mix and an open chat stays as it was.
   Shown when Email is on for the account, and to its owner / admins so they can turn it on
   (GET /mail/me — mail-inbox.js). When that call fails, Chats looks exactly as before. */
(function(){
  'use strict';
  if(typeof WORKER==='undefined'||typeof sessionToken==='undefined'||!sessionToken) return;
  const app=document.getElementById('app'), phone=document.documentElement.classList.contains('skin-m');
  const target=location.protocol==='file:'?'*':location.origin;
  let frame=null, shown=false, me=null;
  const css=document.createElement('style');
  css.textContent=`.lv-seg{display:flex;gap:3px;margin:8px 12px 0;padding:3px;background:var(--header,#f0f2f5);border:1px solid var(--line,#e9edef);border-radius:10px;flex:none}
.lv-seg button{flex:1;border:0;background:none;border-radius:7px;padding:7px 10px;font-weight:600;font-size:13.5px;color:var(--muted,#667781)}.lv-seg .on{background:var(--wa,#00a884);color:#fff}
.lv-seg .n{display:inline-block;margin-left:6px;min-width:18px;padding:0 5px;border-radius:9px;background:var(--wa,#00a884);color:#fff;font-size:11.5px}
#mailFrame{position:absolute;inset:0;width:100%;height:100%;border:0;z-index:40;background:#fff}#mailFrame[hidden]{display:none}`;
  document.head.append(css);
  function draw(n){
    let s=document.getElementById('lvSeg');
    if(!s){
      const top=document.querySelector('#sidebar .side-top'); if(!top) return;
      s=document.createElement('div'); s.id='lvSeg'; s.className='lv-seg';
      s.innerHTML='<button type="button" class="on" aria-current="page">💬 Chats</button><button type="button" id="lvToMail">✉️ Email<span class="n" hidden></span></button>';
      top.after(s); s.querySelector('#lvToMail').onclick=show;
    }
    const b=s.querySelector('.n'); b.hidden=!n; b.textContent=n>99?'99+':n;
  }
  const say=type=>{ try{ frame?.contentWindow?.postMessage({source:'lv-chats-mail',type},target); }catch(e){} };
  function show(){
    if(!frame){
      const q=new URLSearchParams({client:clientId, token:sessionToken, embed:'1'}), skin=new URLSearchParams(location.search).get('skin'); if(skin) q.set('skin',skin);
      frame=document.createElement('iframe'); frame.id='mailFrame'; frame.title='Email'; frame.allow='clipboard-write'; frame.src='mail.html?'+q; app.append(frame);
    }else say('show');
    frame.hidden=false; shown=true;
  }
  function hide(){ if(frame) frame.hidden=true; shown=false; }
  window.lvMailShow=show;
  addEventListener('message', e=>{
    const d=e.data||{};
    if(frame&&e.source===frame.contentWindow&&d.source==='lv-mail'){
      if(d.type==='chats') hide();
      else if(d.type==='unread') draw(Number(d.n)||0);
      // Phone app: an open email uses the whole screen and the Back button, like an open chat.
      else if(d.type==='thread'&&phone) toParent('thread',{leadId:d.open?-1:null});
      else if(d.type==='lead'&&Number(d.leadId)){
        if(embedded) toParent('openLead',{leadId:Number(d.leadId)});
        else window.open('dashboard.html?full=1&lead='+encodeURIComponent(d.leadId),'_blank');
      }
    }
    // The CRM asks Chats for a chat or a list: show it. Back on the phone closes the open email.
    else if(e.source===window.parent&&d.source==='lv-dashboard'&&shown){ if(d.close) say('close'); else if(d.leadId||d.filter||d.channel) hide(); }
  });
  const load=async()=>{
    if(document.hidden||shown) return;
    try{ const r=await fetch(WORKER+'/mail/me',{headers:{Authorization:'Bearer '+sessionToken}}); if(!r.ok) return; me=await r.json(); if(me.enabled||me.can_manage) draw(Number(me.unread)||0); }catch(e){}
  };
  load(); setInterval(()=>{ if(me?.enabled) load(); },60000);
})();
