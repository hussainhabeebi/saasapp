/* Leadvyne Chats dashboard bridge.
   The full conversation UI/data/send logic lives in frontend/chats.html, embedded in the
   dashboard's #pageChats as an iframe (no separate tab). This bridge keeps the dashboard-level
   concerns: unread badges, the navigation entry point, and a small postMessage channel —
   dashboard → Chats: {channel, leadId} to jump to a conversation;
   Chats → dashboard: ready / thread (open lead id) / read / openLead / home. */
let _chatLeadId=null;
let CHAT_CHANNEL='whatsapp';

function _chatReadKey(){ return `lv_chat_read_${clientId}`; }
function chatGetReadMap(){
  try{ return JSON.parse(localStorage.getItem(_chatReadKey())||'{}'); }catch(e){ return {}; }
}
function chatMarkRead(leadId){
  const map=chatGetReadMap();
  map[leadId]=new Date().toISOString();
  try{ localStorage.setItem(_chatReadKey(), JSON.stringify(map)); }catch(e){}
}
function chatIsUnread(lead){
  if(!lead?.LastMsgAt) return false;
  const readAt=chatGetReadMap()[lead.Id];
  return !readAt || new Date(lead.LastMsgAt)>new Date(readAt);
}
function chatAllConvoLeads(){
  return (allLeads||[]).filter(l=>l.ConvHistory&&l.ConvHistory!=='[]');
}
function updateChatBadge(){
  const count=chatAllConvoLeads().filter(chatIsUnread).length;
  const dnBadge=$id('dnChatBadge'), bnBadge=$id('bnChatBadge');
  if(dnBadge){ dnBadge.style.display=count?'inline-block':'none'; dnBadge.textContent=count>99?'99+':count; }
  if(bnBadge){ bnBadge.style.display=count?'block':'none'; }
  const tvBadge=$id('tvChatBadge'); // travel workspace nav (travel-view.js)
  if(tvBadge){ tvBadge.style.display=count?'inline-block':'none'; tvBadge.textContent=count>99?'99+':count; }
}

let _chatsReady=false, _chatsPending=null;
function _chatsFrame(){ return $id('chatsFrame'); }
function _chatsTargetOrigin(){ return location.protocol==='file:'?'*':location.origin; } // file:// = local tests only
function openChatsTab(){
  const f=_chatsFrame();
  if(!f) return;
  // Loaded once on first visit, then kept alive while you move around the CRM — an open
  // conversation, a half-typed reply or a running recording are all still there when you return.
  if(!f.getAttribute('src')){
    const qs=new URLSearchParams({client:String(clientId||''), token:String(sessionToken||''), embed:'1'});
    // Store accounts in the store workspace get the Commerce Inbox (chats-commerce.js inside Chats).
    if(typeof isCommerceView==='function'&&isCommerceView()) qs.set('skin','commerce');
    // Travel agencies in the travel workspace get the Travel Inbox (chats-travel.js inside Chats).
    else if(typeof isTravelView==='function'&&isTravelView()) qs.set('skin','travel');
    f.src='chats.html?'+qs.toString();
  }
  _flushChatsPending();
}
// The service worker opens chats.html from the device first and updates it in the background, so
// right after a deploy the new dashboard can sit on top of the old Chats page, which ignores
// skin=commerce. The page asked for the Commerce Inbox but came up without it, so it is that old copy:
// give the background update a moment, then reload the frame once (the cache is new by then).
let _chatsSkinRetried=false;
function _chatsCheckSkin(f){
  try{
    const m=/[?&]skin=(commerce|travel)\b/.exec(f.getAttribute('src')||'');
    if(_chatsSkinRetried||!m) return;
    if(f.contentDocument?.documentElement?.classList.contains(m[1]==='travel'?'skin-t':'skin-c')) return;
    _chatsSkinRetried=true;
    setTimeout(()=>{ const src=f.getAttribute('src'); _chatsReady=false; f.removeAttribute('src'); f.setAttribute('src',src); }, 1500);
  }catch(e){}
}
function _flushChatsPending(){
  const f=_chatsFrame();
  if(!_chatsReady||!_chatsPending||!f?.contentWindow) return;
  try{ f.contentWindow.postMessage({source:'lv-dashboard', ..._chatsPending}, _chatsTargetOrigin()); _chatsPending=null; }catch(e){}
}
window.addEventListener('message', e=>{
  const f=_chatsFrame();
  if(!f||e.source!==f.contentWindow||e.data?.source!=='lv-chats') return;
  const d=e.data;
  if(d.type==='ready'){ _chatsReady=true; _flushChatsPending(); _chatsCheckSkin(f); }
  else if(d.type==='thread'){ _chatLeadId=d.leadId||null; }
  else if(d.type==='read'){ updateChatBadge(); }
  else if(d.type==='home'){ if(typeof navigate==='function') navigate('home'); }
  else if(d.type==='menu'){ if(typeof cvToggleSide==='function') cvToggleSide(); }
  // A failed WhatsApp send / the connection banner → Settings → Channels (reconnect, re-detect credentials).
  else if(d.type==='channels'){ if(typeof navigate==='function') navigate('channels'); }
  else if(d.type==='meeting'){
    // Chats ⋮ → 📅 Meeting… — the lead's meeting actions (dashboard.html openMeetingForLead).
    const lead=(allLeads||[]).find(l=>String(l.Id)===String(d.leadId));
    if(lead&&typeof openMeetingForLead==='function') openMeetingForLead(lead.Id);
    else if(typeof showToast==='function') showToast('This lead isn\'t loaded in the CRM yet — try again after it refreshes.');
  }
  // Commerce Inbox (skin=commerce) → the store's Orders screen (commerce-view.js).
  else if(d.type==='openOrder'){ if(typeof cvOpenStore==='function') cvOpenStore('orders','',{order:d.orderId}); }
  else if(d.type==='newOrder'){ if(typeof cvOpenStore==='function') cvOpenStore('orders','new',{name:d.name||'',phone:d.phone||''}); }
  // Travel Inbox (skin=travel) → Trips / Visa in the travel workspace (travel-view.js).
  else if(d.type==='openTrip'||d.type==='newTrip'){
    if(typeof tvOpenTrip==='function') tvOpenTrip(d.type==='openTrip'?d.tripId:'', {name:d.name||'', phone:d.phone||'', leadId:d.leadId||''});
  }
  // Travellers panel → the traveller's 👤 Profile (travel-view.js tvSearchGo opens it inside the Profiles frame).
  else if(d.type==='openProfile'&&d.profileId){ if(typeof tvSearchGo==='function') tvSearchGo({open:{page:'profiles',kind:'profile',id:d.profileId}}); }
  // Inbox 💰 Accounts → Trip Accounts (on the trip when one is given).
  else if(d.type==='openAccounts'){ if(typeof tvSearchGo==='function'&&Number(d.tripId)>0) tvSearchGo({open:{page:'tvaccounts',kind:'trip',id:Number(d.tripId)}}); else if(typeof navigate==='function') navigate('tvaccounts'); }
  else if(d.type==='openTravel'){ if(typeof navigate==='function'&&/^tv[a-z]+$/.test(String(d.page||''))) navigate(d.page); }
  // 💬 Inbox status / follow-up change (chats-travel.js, already saved) → the same lead here, so the
  // 📌 Status Board, Pipeline and Today page show it straight away.
  else if(d.type==='lead_patch'&&d.leadId&&d.patch&&typeof d.patch==='object'){
    const lead=(allLeads||[]).find(l=>String(l.Id)===String(d.leadId));
    const ok=['TravelStatus','TravelFollowUpAt','TravelStatusAt','TravelStatusBy','TravelStatusLog','TravelLostReason','Stage'];
    const patch=Object.fromEntries(Object.entries(d.patch).filter(([k])=>ok.includes(k)));
    if(lead&&Object.keys(patch).length){
      Object.assign(lead, patch);
      if(typeof _noteLeadEdits==='function') _noteLeadEdits({Id:lead.Id, ...patch});
      if(typeof tsRefreshViews==='function') tsRefreshViews();
      if(patch.Stage&&!$id('pageLeads')?.classList.contains('hidden')&&typeof renderLeadsCurrentView==='function') renderLeadsCurrentView();
    }
  }
  else if(d.type==='openLead'){
    const lead=(allLeads||[]).find(l=>String(l.Id)===String(d.leadId));
    if(lead&&typeof openDetail==='function') openDetail(lead.Id);
    else if(typeof showToast==='function') showToast('This lead isn\'t loaded in the CRM yet — try again after it refreshes.');
  }
});

// 📌 Status Board → the open Inbox: a status / follow-up saved here shows on the Inbox's customer
// panel too (chats-travel.js). Nothing to do before the Inbox has loaded — it reads fresh leads then.
function chatsPushLeadPatch(leadId, patch){
  const f=_chatsFrame();
  if(!_chatsReady||!f?.contentWindow||!leadId||!patch) return;
  try{ f.contentWindow.postMessage({source:'lv-dashboard', leadPatch:{leadId:Number(leadId), patch}}, _chatsTargetOrigin()); }catch(e){}
}
// Kept as lightweight compatibility hooks for the dashboard's existing live-notification handler.
// Both are forwarded to the embedded Chats page (queued until it has loaded).
function setChatChannel(ch){ CHAT_CHANNEL=ch||'whatsapp'; _chatsPending={..._chatsPending, channel:CHAT_CHANNEL}; _flushChatsPending(); }
function chatSelectLead(leadId){ _chatLeadId=leadId||null; if(leadId){ _chatsPending={..._chatsPending, leadId}; _flushChatsPending(); } }
function renderSeenBy(){ /* presence is rendered by the standalone Chats workspace */ }
function renderChatContacts(){ updateChatBadge(); }
function renderChatEmpty(){ /* legacy embedded view is no longer opened */ }
function chatBackToList(){ /* legacy embedded view is no longer opened */ }

// Fast open: start loading Chats as soon as the pointer, a finger or keyboard focus reaches a Chats
// entry (sidebar tab, bottom bar, home shortcuts), so most of the load happens before the click lands.
// Only once signed in — a src set without a session would stay on "Open Chats from the dashboard".
(function(){
  const SEL='[data-page="chats"],[data-act="chats"],[data-qact="chats"]';
  const warm=e=>{
    if(!e.target?.closest?.(SEL)) return;
    let ok=false; try{ ok=!!(clientId&&sessionToken); }catch(err){}
    if(ok&&!_chatsFrame()?.getAttribute('src')) openChatsTab();
  };
  for(const ev of ['pointerover','touchstart','focusin']) document.addEventListener(ev, warm, {passive:true, capture:true});
})();

// Idle preload: a few seconds after the CRM is up (signed in, leads on screen), Chats starts loading
// in its hidden frame while the browser has nothing else to do — so the first tap on Chats is
// instant even without a hover first. Skipped on Data Saver / 2G, where it would cost the user data.
(function(){
  const conn=navigator.connection||{};
  if(conn.saveData||/(^|-)2g$/.test(conn.effectiveType||'')) return;
  const idle=window.requestIdleCallback||(f=>setTimeout(f, 1500));
  let tries=0;
  const t=setInterval(()=>{
    tries++;
    let ok=false;
    try{ ok=!!(clientId&&sessionToken) && !!$id('app')?.classList.contains('show') && (typeof _leadsEverLoaded==='undefined'||_leadsEverLoaded); }catch(e){}
    if(ok){
      clearInterval(t);
      setTimeout(()=>idle(()=>{ if(!_chatsFrame()?.getAttribute('src')) openChatsTab(); }, {timeout:5000}), 3000);
    }else if(tries>120) clearInterval(t);
  }, 1000);
})();
