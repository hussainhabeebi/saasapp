/* ── ECOM CRM: WhatsApp-style message menu in the Inbox ───────────────────────────────────────────
   ecom-crm.js adds this script to the Inbox frame (chats.html) it opens. The Inbox of every other
   dashboard never loads it, and chats.html itself is unchanged. It uses that page's own functions.

   - Right-click, the ⌄ on a bubble, or press and hold on a phone: Reply, Copy, Select, Forward…
   - Copy says "copied" only when it was. Select copies several messages the way WhatsApp does.
   - A reply carries the id of the message it answers, so the customer sees a real WhatsApp quote
     (worker.js chatQuoteTarget). Clicking a quote goes to the original message. ── */
(function(){
if(window.LVEcrmInbox||typeof drawMessages!=='function') return;
const TOUCH=matchMedia('(pointer:coarse)').matches;
const css=document.createElement('style');
css.textContent=`
.bubble{position:relative}
.ecx-caret{position:absolute;top:2px;right:2px;width:26px;height:22px;border:0;border-radius:8px;background:rgba(255,255,255,.92);color:#54656f;font-size:15px;line-height:1;padding:0;opacity:0;cursor:pointer;z-index:2}
.ecx-caret::after{content:"⌄";position:relative;top:-3px}
.bubble-row:hover .ecx-caret,.ecx-caret:focus-visible{opacity:1}
.ecx-sel .ecx-caret,.ecx-sel .msg-actions{display:none}
.quote.ecx-jump{cursor:pointer}
.ecx-flash .bubble{animation:ecxFlash 1.4s}
@keyframes ecxFlash{0%,60%{box-shadow:0 0 0 3px #7C3AED}100%{box-shadow:none}}
#ecxMenu{position:fixed;z-index:9000;min-width:200px;background:#fff;border-radius:12px;box-shadow:0 8px 30px rgba(11,20,26,.28);padding:6px;max-width:calc(100vw - 16px)}
#ecxMenu button{display:flex;gap:12px;align-items:center;width:100%;border:0;background:none;text-align:left;padding:10px 12px;border-radius:8px;font:inherit;font-size:14px;color:#111b21;cursor:pointer}
#ecxMenu button:hover,#ecxMenu button:focus-visible{background:#f0ebfe;outline:none}
#ecxMenu button span{width:20px;text-align:center}
.ecx-sel .bubble-row{cursor:pointer;position:relative;padding-left:34px}
.ecx-sel .bubble-row::before{content:"";position:absolute;left:6px;top:50%;width:18px;height:18px;margin-top:-9px;border:2px solid #8696a0;border-radius:5px;background:#fff;box-sizing:border-box}
.ecx-sel .bubble-row.ecx-on::before{content:"✓";background:#7C3AED;border-color:#7C3AED;color:#fff;font:700 12px/14px system-ui;text-align:center}
.ecx-sel .bubble-row.ecx-on{background:rgba(124,58,237,.12)}
.ecx-sel .bubble-row *{pointer-events:none}
#ecxBar{position:fixed;left:50%;bottom:88px;transform:translateX(-50%);z-index:8999;background:#1E1637;color:#fff;border-radius:14px;padding:8px 10px 8px 16px;display:flex;gap:10px;align-items:center;box-shadow:0 8px 30px rgba(11,20,26,.35);font-size:14px;white-space:nowrap}
#ecxBar button{border:0;border-radius:9px;padding:8px 14px;font:inherit;font-weight:600;cursor:pointer;background:rgba(255,255,255,.14);color:#fff}
#ecxBar button.go{background:#7C3AED}#ecxBar button:disabled{opacity:.5}
@media(pointer:coarse){.ecx-caret{display:none}#thread .bubble{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}#ecxMenu button{padding:13px 14px;font-size:15px}}
`;
document.head.appendChild(css);

const idOf=m=>m?.id?'i'+m.id:`t${m?.ts||''}|${m?.role||''}|${String(m?.content||'').slice(0,40)}`;
const textOf=m=>{ const a=attachmentsOf(m); return String(bodyOf(m,a)||transcriptOf(m,a)||'').trim(); };
const msgAt=row=>{ const m=row&&current?hist(current)[Number(row.dataset.i)]:null; return m&&m.kind!=='event'?m:null; };
const rowOf=e=>e.target.closest?.('#thread .bubble-row');
const nameFor=m=>isOut(m)?(senderOf(m)?.label||'You').replace(/^[^\p{L}\p{N}]+/u,''):(who(current)||current?.Phone||'Customer');

/* ── Copy ── */
async function copyText(t){
  try{ await navigator.clipboard.writeText(t); return true; }catch(e){}
  const x=document.createElement('textarea'), was=document.activeElement; x.value=t; x.style.cssText='position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(x); x.select(); x.setSelectionRange(0,t.length);
  let ok=false; try{ ok=document.execCommand('copy'); }catch(e){} x.remove(); was?.focus?.({preventScroll:true}); return ok;
}
async function copyOut(t,done){ toast(!t?'This message has no text to copy':await copyText(t)?done:'Could not copy. Select the text and copy it yourself.'); }
// Part of the message marked with the mouse: only that part.
function marked(row){ const s=getSelection(); const t=s&&!s.isCollapsed?String(s).trim():''; return t&&row.contains(s.anchorNode)&&row.contains(s.focusNode)?t:''; }

/* ── Menu ── */
function closeMenu(){ $('ecxMenu')?.remove(); }
function openMenu(row,x,y){
  const m=msgAt(row); if(!m) return; closeMenu(); closeDd();
  const part=marked(row), t=textOf(m), key=idOf(m), plain=!!bodyOf(m);
  // The thread may have been redrawn while the menu was open: find the same message again.
  const again=()=>hist(current).findIndex(z=>idOf(z)===key);
  const bubble=()=>$('thread')?.querySelector(`.bubble-row[data-i="${again()}"] .bubble`)||$('thread');
  const items=[['↩','Reply',()=>{ const n=again(); if(n>=0) setReply(n); }],
    t&&['⧉',part?'Copy selected text':'Copy',()=>copyOut(part||t,part?'Text copied':'Message copied')],
    ['☑','Select messages',()=>startSelect(key)],
    V2&&plain&&['↪','Forward',()=>forwardMsg(m,bubble())], V2&&plain&&['🌐','Translate',()=>translateMsg(m)], V2&&plain&&['⏰','Create task',()=>taskFromMsg(m,bubble())]].filter(Boolean);
  const d=document.createElement('div'); d.id='ecxMenu'; d.setAttribute('role','menu');
  items.forEach(([ic,l,fn])=>{ const b=document.createElement('button'); b.type='button'; b.setAttribute('role','menuitem'); b.innerHTML=`<span aria-hidden="true">${ic}</span>${l}`; b.onclick=e=>{ e.stopPropagation(); closeMenu(); fn(); }; d.appendChild(b); });
  document.body.appendChild(d);
  d.style.left=Math.max(8,Math.min(x,innerWidth-d.offsetWidth-8))+'px'; d.style.top=Math.max(8,Math.min(y,innerHeight-d.offsetHeight-8))+'px';
  if(!TOUCH&&!part) d.querySelector('button').focus({preventScroll:true});
}

/* ── Select several ── */
let sel=null, selLead='';
function startSelect(key){ sel=new Set(key?[key]:[]); selLead=String(current.Id); paintSel(); }
function stopSelect(){ sel=null; $('ecxBar')?.remove(); paintSel(); }
function paintSel(){
  const t=$('thread'); if(sel&&(!current||String(current.Id)!==selLead)){ sel=null; }
  t?.classList.toggle('ecx-sel',!!sel);
  if(!sel){ $('ecxBar')?.remove(); return; }
  t?.querySelectorAll('.bubble-row').forEach(r=>r.classList.toggle('ecx-on',sel.has(idOf(msgAt(r)))));
  let b=$('ecxBar'); if(!b){ b=document.createElement('div'); b.id='ecxBar'; b.innerHTML='<span></span><button type="button" class="go">Copy</button><button type="button" class="x">Cancel</button>'; document.body.appendChild(b); b.querySelector('.x').onclick=stopSelect; b.querySelector('.go').onclick=copySel; }
  b.querySelector('span').textContent=`${sel.size} selected`; b.querySelector('.go').disabled=!sel.size;
}
function copySel(){
  const l=hist(current).filter(m=>sel.has(idOf(m))&&m.kind!=='event');
  const line=m=>{ const a=attachmentsOf(m)[0], d=new Date(m.ts||''), at=isNaN(d)?'':`[${d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}, ${d.toLocaleDateString()}] `; return `${at}${nameFor(m)}: ${textOf(m)||`<${a?kindLabel(a):'Message'}>`}`; };
  copyOut(l.length===1?textOf(l[0]):l.map(line).join('\n'),l.length===1?'Message copied':`${l.length} messages copied`); stopSelect();
}

/* ── Reply: which message it answers ── */
const answered=new Map(), replyKey=(lead,r)=>`${lead}|${r.who}|${r.snippet}`;
const _setReply=setReply;
setReply=function(i){
  _setReply(i); if(!replyTarget||!current) return;
  const k=replyKey(current.Id,replyTarget), id=Number(hist(current)[i]?.id)||0; id?answered.set(k,id):answered.delete(k);
};
const _apiJson=apiJson;
apiJson=function(url,opts={}){
  if(String(url).endsWith('/chat/send')&&typeof opts.body==='string') try{
    const b=JSON.parse(opts.body), id=b.reply_to&&answered.get(replyKey(b.lead_id,b.reply_to));
    if(id) opts={...opts,body:JSON.stringify({...b,reply_to:{...b.reply_to,msg_id:id}})};
  }catch(e){}
  return _apiJson(url,opts);
};
function jump(row){
  const h=hist(current), i=Number(row.dataset.i), r=h[i]?.reply_to; if(!r) return;
  const id=Number(r.msg_id)||answered.get(replyKey(current.Id,r)); let n=id?h.findIndex(m=>Number(m.id)===id):-1;
  for(let k=i-1;n<0&&k>=0;k--) if(h[k].kind!=='event'&&snippetOf(h[k])===r.snippet&&isOut(h[k])===(r.who==='You')) n=k;
  const to=n>=0&&$('thread').querySelector(`.bubble-row[data-i="${n}"]`);
  if(!to) return toast('That message is further up. Scroll up to load it.');
  to.scrollIntoView({block:'center',behavior:'smooth'}); to.classList.remove('ecx-flash'); void to.offsetWidth; to.classList.add('ecx-flash');
}

/* ── After every redraw ── */
const _draw=drawMessages;
drawMessages=function(...a){
  _draw(...a); const t=$('thread'); if(!t||!current) return paintSel();
  t.querySelectorAll('.bubble').forEach(b=>{ if(b.querySelector('.ecx-caret')) return; const c=document.createElement('button'); c.type='button'; c.className='ecx-caret'; c.title='Message options'; c.setAttribute('aria-label','Message options'); b.appendChild(c); });
  t.querySelectorAll('.quote').forEach(q=>{ q.classList.add('ecx-jump'); q.title='Go to this message'; });
  paintSel();
};

/* ── Mouse, touch, keys (capture: ahead of the page's own handlers) ── */
let held=false, press=null;
document.addEventListener('click',e=>{
  if(held){ held=false; e.preventDefault(); e.stopPropagation(); return; }
  if(e.target.closest('#ecxMenu,#ecxBar')) return;
  closeMenu();
  const row=rowOf(e); if(!row) return;
  const stop=()=>{ e.preventDefault(); e.stopPropagation(); };
  if(sel){ stop(); const m=msgAt(row); if(m){ const k=idOf(m); sel.has(k)?sel.delete(k):sel.add(k); paintSel(); } return; }
  const caret=e.target.closest('.ecx-caret'); if(caret){ stop(); const r=caret.getBoundingClientRect(); return openMenu(row,r.left,r.bottom+4); }
  const copy=e.target.closest('[data-act="copy"]'); if(copy){ stop(); const m=msgAt(row); return copyOut(marked(row)||(m?textOf(m):''),'Message copied'); }
  if(e.target.closest('.quote')){ stop(); jump(row); }
},true);
document.addEventListener('contextmenu',e=>{
  const row=rowOf(e); if(!row) return;
  if(TOUCH){ e.preventDefault(); return; }                                            // press and hold opens our menu below
  if(sel||e.target.closest('a,img,video')) return;                                     // the browser's own menu: open link, save image
  e.preventDefault(); openMenu(row,e.clientX,e.clientY);
});
document.addEventListener('touchstart',e=>{
  held=false; clearTimeout(press?.t); press=null; const row=rowOf(e); if(!row||sel||e.touches.length>1||e.target.closest('.vp,video,button')) return;
  const p=e.touches[0]; press={x:p.clientX,y:p.clientY,t:setTimeout(()=>{ press=null; held=true; navigator.vibrate?.(15); openMenu(row,p.clientX,p.clientY); },450)};
},{passive:true});
document.addEventListener('touchmove',e=>{ const p=e.touches[0]; if(press&&(Math.abs(p.clientX-press.x)>8||Math.abs(p.clientY-press.y)>8)){ clearTimeout(press.t); press=null; } },{passive:true});
document.addEventListener('touchend',e=>{ clearTimeout(press?.t); press=null; if(held){ e.preventDefault(); held=false; } },{passive:false});
document.addEventListener('touchcancel',()=>{ clearTimeout(press?.t); press=null; held=false; });
document.addEventListener('scroll',closeMenu,true); window.addEventListener('blur',closeMenu);
document.addEventListener('keydown',e=>{
  const menu=$('ecxMenu');
  if(e.key==='Escape'&&(menu||sel)){ e.preventDefault(); e.stopPropagation(); menu?closeMenu():stopSelect(); return; }
  if(menu&&/^Arrow(Up|Down)$/.test(e.key)){ e.preventDefault(); const b=[...menu.querySelectorAll('button')], i=b.indexOf(document.activeElement); b[(i+(e.key==='ArrowDown'?1:-1)+b.length)%b.length].focus(); }
},true);

window.LVEcrmInbox={copyText};
if(typeof current!=='undefined'&&current) drawMessages(false);
})();
