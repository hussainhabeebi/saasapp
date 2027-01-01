/* ‹ › buttons for a row that is wider than its box (filter chips, enquiry tabs, status steps), like
   WhatsApp's. On a PC such a row has no scrollbar and a mouse wheel only turns up and down, so
   anything past the first items could not be reached. The arrows show only where there is more to see;
   the wheel moves the row sideways too. Phones keep swiping.
     LVHScroll(el) — call it again after the row was redrawn; it never adds a second pair. */
(function(){
  'use strict';
  const css=document.createElement('style');
  css.textContent=`.lv-hs{position:relative;min-width:0;flex:none}
.lv-hs>.lv-hs-b{position:absolute;top:50%;transform:translateY(-50%);z-index:4;width:28px;height:28px;border-radius:50%;border:1px solid #d1d7db;background:#fff;box-shadow:0 1px 6px rgba(11,20,26,.22);display:grid;place-items:center;color:#3b4a54;padding:0;cursor:pointer}
.lv-hs>.lv-hs-b:hover{background:#f0f2f5}.lv-hs>.lv-hs-b[hidden]{display:none}
.lv-hs>.lv-hs-l{left:4px}.lv-hs>.lv-hs-r{right:4px}
@media (hover:none){.lv-hs>.lv-hs-b{display:none}}`;
  document.head.appendChild(css);
  const arrow=d=>`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  window.LVHScroll=function(el){
    if(!el||!el.parentNode) return;
    if(el._lvHs){ el._lvHs(); return; }
    const box=document.createElement('div'); box.className='lv-hs';
    const mk=(cls,label,d,dir)=>{ const b=document.createElement('button'); b.type='button'; b.className='lv-hs-b '+cls; b.setAttribute('aria-label',label); b.title=label; b.innerHTML=arrow(d); b.hidden=true;
      b.onclick=ev=>{ ev.stopPropagation(); el.scrollBy({left:dir*Math.max(120,el.clientWidth*.7),behavior:'smooth'}); }; return b; };
    el.parentNode.insertBefore(box,el);
    const l=mk('lv-hs-l','Scroll left','M15 6l-6 6 6 6',-1), r=mk('lv-hs-r','Scroll right','M9 6l6 6-6 6',1);
    box.append(el,l,r);
    const upd=()=>{ const max=el.scrollWidth-el.clientWidth; l.hidden=!(max>4&&el.scrollLeft>4); r.hidden=!(max>4&&el.scrollLeft<max-4); };
    el._lvHs=()=>requestAnimationFrame(upd);
    el.addEventListener('scroll',upd,{passive:true});
    el.addEventListener('wheel',ev=>{ if(ev.shiftKey||Math.abs(ev.deltaX)>Math.abs(ev.deltaY)) return; const max=el.scrollWidth-el.clientWidth; if(max<=4) return;
      if((ev.deltaY<0&&el.scrollLeft<=0)||(ev.deltaY>0&&el.scrollLeft>=max-1)) return; ev.preventDefault(); el.scrollLeft+=ev.deltaY; },{passive:false});
    if(window.ResizeObserver) new ResizeObserver(upd).observe(el);
    new MutationObserver(upd).observe(el,{childList:true,subtree:true,characterData:true});
    upd();
  };
})();
