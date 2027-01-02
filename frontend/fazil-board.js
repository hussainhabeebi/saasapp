/* Fazil Desk: moving cards by drag and drop, with a mouse, a pen or a finger.
   Pointer events, because the browser's own drag events do not work reliably on touch screens.

   FDBoard.attach(board, {card, column, grip, onDrop})
     card / column  selectors; a column carries data-col, a card data-id
     grip           selector for controls inside a card that must keep working as normal
     onDrop(id, col)
     handle         optional: a card is held only by this part of it
     here:false     no "Drop here" box        scroller  what scrolls up and down (default: the column's list)
   FDBoard.dragging()  true while a card is held, so the page is not redrawn under it.

   Mouse: press and move. Touch: press and hold, then move, so a normal swipe still scrolls. Esc cancels. */
window.FDBoard=(()=>{
  const HOLD=350, SLOP=9, EDGE=70;
  let d=null;                                    // the drag in progress
  const colAt=(x,y)=>document.elementFromPoint(x,y)?.closest?.(d.o.column);

  function lift(){
    const r=d.card.getBoundingClientRect(), g=d.ghost=d.card.cloneNode(true);
    d.on=true; d.dx=d.x-r.left; d.dy=d.y-r.top;
    g.classList.add('fd-ghost'); g.setAttribute('aria-hidden','true'); g.style.width=r.width+'px';
    document.body.append(g); document.body.classList.add('fd-drag'); d.card.classList.add('lifted');
    d.here=document.createElement('div'); d.here.className='fd-here'; d.here.textContent='Drop here';
    if(d.touch) navigator.vibrate?.(12);
    move(); d.raf=requestAnimationFrame(scroll);
  }
  function move(){
    d.ghost.style.left=d.x-d.dx+'px'; d.ghost.style.top=d.y-d.dy+'px';
    const c=colAt(d.x,d.y), col=c&&d.board.contains(c)?c:null;
    if(col===d.col) return;
    d.col?.classList.remove('drop'); d.here.remove(); d.col=col;
    if(!col) return;
    col.classList.add('drop');
    if(d.o.here!==false&&col!==d.card.closest(d.o.column)) col.querySelector('[data-cards]')?.prepend(d.here);
  }
  // Near an edge the board moves sideways and the column up or down, faster the closer the card is.
  function scroll(){
    if(!d?.on) return;
    const push=(p,a,b)=>p<a+EDGE?-Math.min(1,(a+EDGE-p)/EDGE):p>b-EDGE?Math.min(1,(p-b+EDGE)/EDGE):0;
    const r=d.board.getBoundingClientRect(); d.board.scrollLeft+=14*push(d.x,Math.max(0,r.left),Math.min(innerWidth,r.right));
    const list=d.o.scroller||d.col?.querySelector('[data-cards]'); if(list){ const l=list.getBoundingClientRect(); list.scrollTop+=10*push(d.y,l.top,l.bottom); }
    move(); d.raf=requestAnimationFrame(scroll);
  }
  function end(drop){
    if(!d) return; const e=d; d=null;
    clearTimeout(e.hold); cancelAnimationFrame(e.raf);
    for(const [t,f,o] of LISTEN) document.removeEventListener(t,f,o);
    if(!e.on) return;
    e.ghost.remove(); e.here.remove(); e.col?.classList.remove('drop'); e.card.classList.remove('lifted'); document.body.classList.remove('fd-drag');
    // The click that follows a drop must not open the card.
    const eat=x=>{ x.preventDefault(); x.stopPropagation(); }; addEventListener('click',eat,{capture:true,once:true}); setTimeout(()=>removeEventListener('click',eat,true),60);
    if(drop&&e.col&&e.col!==e.card.closest(e.o.column)) e.o.onDrop(e.card.dataset.id, e.col.dataset.col);
    else e.o.onEnd?.();
  }
  const LISTEN=[
    ['pointermove',e=>{ if(!d||e.pointerId!==d.id) return; const far=Math.hypot(e.clientX-d.x0,e.clientY-d.y0)>SLOP; d.x=e.clientX; d.y=e.clientY;
      if(d.on) move(); else if(far) d.touch?end(false):lift(); }],
    ['pointerup',e=>{ if(d&&e.pointerId===d.id) end(true); }],
    ['pointercancel',e=>{ if(d&&e.pointerId===d.id) end(false); }],
    ['keydown',e=>{ if(e.key==='Escape'&&d?.on){ e.stopPropagation(); end(false); } },true],
    ['contextmenu',e=>{ if(d?.touch) e.preventDefault(); }],
  ];
  function attach(board,o){
    // A held card moves; the page does not. Always there, not added at the press: the browser decides when
    // the finger lands whether it must wait for this, and would otherwise scroll and cancel the drag.
    board.addEventListener('touchmove',e=>{ if(d?.on&&e.cancelable) e.preventDefault(); },{passive:false});
    // A touch that only stops a board still gliding from a swipe belongs to that scroll: no card is lifted.
    board.addEventListener('touchstart',e=>{ if(d&&!d.on&&!e.cancelable) end(false); },{passive:false});
    board.addEventListener('pointerdown',e=>{
      const card=e.target.closest(o.card); if(d||!card||e.button||!e.isPrimary||(o.grip&&e.target.closest(o.grip))||(o.handle&&!e.target.closest(o.handle))) return;
      const touch=e.pointerType==='touch';
      d={o,board,card,id:e.pointerId,touch,x:e.clientX,y:e.clientY,x0:e.clientX,y0:e.clientY};
      if(touch) d.hold=setTimeout(lift,HOLD);
      for(const [t,f,x] of LISTEN) document.addEventListener(t,f,x);
    });
  }
  return {attach, dragging:()=>!!d};
})();
