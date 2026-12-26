/* Inbox Pro on the Chats page (chats.html). Does nothing unless the account has Inbox Pro on
   (/inbox-pro/me → enabled). Adds:
   - an availability pill (Online / Busy / Offline) that auto-assignment reads,
   - a heartbeat every 60 s while the page is open, so "online" means really here,
   - push alerts on this device (closed-app notifications for assignments, mentions, new messages),
   - @mention alerts: mentions already go live over the socket; this also sends a push to the
     teammate's phone when they don't have Chats open. */
(function(){
  'use strict';
  if(typeof WORKER==='undefined'||typeof sessionToken==='undefined'||!sessionToken) return;
  const LABEL={online:'🟢 Online', busy:'🟠 Busy', offline:'⚪ Offline'};
  let me=null, beat=null, manual='online';
  const call=(path, body)=>fetch(WORKER+path, {method:body?'POST':'GET', headers:{'Authorization':'Bearer '+sessionToken, 'Content-Type':'application/json'}, ...(body?{body:JSON.stringify(body)}:{})})
    .then(r=>r.json().catch(()=>({})).then(d=>{ if(!r.ok) throw new Error(d.error||'HTTP '+r.status); return d; }));
  const say=m=>{ try{ (typeof toast==='function'?toast:alert)(m); }catch(_){ } };

  function pill(){
    let b=document.getElementById('ipStatusBtn');
    if(!b){
      const top=document.querySelector('.side-top'); if(!top) return;
      b=document.createElement('button'); b.id='ipStatusBtn'; b.className='icon-btn'; b.type='button';
      b.style.cssText='width:auto;padding:0 10px;font-size:12px;font-weight:600;white-space:nowrap';
      b.title='Your availability — auto-assignment only gives new chats to teammates who are Online';
      b.onclick=menu;
      top.insertBefore(b, document.getElementById('notifyBtn')||top.querySelector('#refreshBtn'));
    }
    b.textContent=LABEL[manual]||LABEL.online;
  }
  function menu(ev){
    ev.stopPropagation();
    document.getElementById('ipStatusMenu')?.remove();
    const r=ev.currentTarget.getBoundingClientRect();
    const m=document.createElement('div'); m.id='ipStatusMenu';
    m.style.cssText=`position:fixed;top:${r.bottom+6}px;left:${Math.max(8, Math.min(r.left, innerWidth-240))}px;z-index:9999;background:var(--card,#fff);color:var(--ink,#111);border:1px solid var(--line,#ddd);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18);padding:6px;min-width:220px;font-size:13px`;
    const item=(html, fn)=>{ const x=document.createElement('button'); x.type='button'; x.innerHTML=html; x.style.cssText='display:block;width:100%;text-align:left;border:0;background:none;color:inherit;padding:9px 10px;border-radius:8px;cursor:pointer;font:inherit'; x.onmouseenter=()=>x.style.background='rgba(127,127,127,.12)'; x.onmouseleave=()=>x.style.background='none'; x.onclick=()=>{ m.remove(); fn(); }; m.appendChild(x); };
    for(const s of ['online','busy','offline']) item(`${LABEL[s]}${s===manual?' ✓':''}<div style="font-size:11px;opacity:.65">${s==='online'?'Get new chats':s==='busy'?'Here, but no new chats':'Away — no new chats'}</div>`, ()=>setStatus(s));
    const hr=document.createElement('hr'); hr.style.cssText='border:0;border-top:1px solid var(--line,#ddd);margin:4px 0'; m.appendChild(hr);
    item('📲 Alerts on this device<div style="font-size:11px;opacity:.65">Even when Leadvyne is closed</div>', ()=>window.InboxProPush?.enable(WORKER, sessionToken).then(ok=>say(ok?'Alerts are on for this device':'Alerts were not allowed in this browser')).catch(e=>say(e.message)));
    document.body.appendChild(m);
    setTimeout(()=>document.addEventListener('click', function off(){ m.remove(); document.removeEventListener('click', off); }), 0);
  }
  async function setStatus(s){
    try{ await call('/inbox-pro/me/status', {status:s}); manual=s; pill(); try{ localStorage.setItem('lv_ip_status', s); }catch(_){ } say(s==='online'?'You are online':s==='busy'?'Busy — no new chats for now':'Offline — no new chats'); }
    catch(e){ say(e.message); }
  }
  function heartbeat(){ if(!document.hidden&&manual!=='offline') call('/inbox-pro/me/status', {heartbeat:true}).catch(()=>{}); }

  // @mentions → also a push to the mentioned teammate's devices.
  function wrapMentions(){
    const orig=window.wsSend;
    if(typeof orig!=='function'||orig.__ip) return;
    const wrapped=function(o){
      try{ if(o&&o.type==='mention'&&o.to) call('/inbox-pro/mention', {lead_id:o.lead_id, to:o.to}).catch(()=>{}); }catch(_){ }
      return orig.apply(this, arguments);
    };
    wrapped.__ip=true;
    window.wsSend=wrapped;
  }

  // A tapped alert focuses this tab and asks it to open the chat.
  if('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e=>{
    if(e.data?.type==='ip-open-lead'&&typeof openConversation==='function') openConversation(e.data.lead_id);
  });

  async function boot(){
    try{ me=await call('/inbox-pro/me'); }catch(_){ return; }
    if(!me?.enabled) return;
    let saved=''; try{ saved=localStorage.getItem('lv_ip_status')||''; }catch(_){ }
    manual=me.status==='busy'?'busy':(saved==='offline'?'offline':'online');
    pill();
    wrapMentions();
    if(manual==='online') call('/inbox-pro/me/status', {status:'online'}).catch(()=>{});
    beat=setInterval(heartbeat, 60000);
    document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) heartbeat(); });
    window.InboxProPush?.refresh(WORKER, sessionToken);
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
