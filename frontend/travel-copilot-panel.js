/* ✨ Travel Copilot — the chat box (part of Travel Intelligence; its own switch, off by default).
   XC.mount(el,{api,toast,open,leadId}) draws it on the Travel Intelligence page (travel-intel-ui.js) and inside
   a trip brief (travel-intel-panel.js; dashboard and Inbox). It looks things up and prepares cards. A card does
   something only when a person presses its button. Backend: cloudflare-worker/travel-copilot.js. */
(function(){
  'use strict';
  const {e,money,day,ago}=XI;
  const css=`.xc{display:flex;flex-direction:column;gap:8px}.xc-log{display:flex;flex-direction:column;gap:8px;max-height:62vh;overflow:auto;padding:2px}
.xc-you{align-self:flex-end;max-width:85%;background:rgba(15,118,110,.14);border-radius:12px 12px 3px 12px;padding:8px 11px;white-space:pre-wrap;overflow-wrap:anywhere}
.xc-ai{align-self:flex-start;max-width:96%;width:100%;overflow-wrap:anywhere}.xc-ai .t{white-space:pre-wrap}
.xc-steps{font-size:11.5px;color:var(--muted);margin-bottom:3px}.xc-in{display:flex;gap:6px;align-items:flex-end}.xc-in textarea{flex:1;min-height:44px;max-height:160px}
.xc table{width:100%;border-collapse:collapse;font-size:12px}.xc td{padding:4px 6px 4px 0;border-top:1px solid var(--line);vertical-align:top}`;
  const ICON={send_message:'💬 WhatsApp message',create_quote:'🧾 Quote',option_page:'🔗 Option page',reminder:'⏰ Reminder',price_watch:'🔔 Price watch',open_record:'📂 Open'};
  const IDEAS=k=>k?['What should I do next with this customer?','Find something cheaper on nearby dates and prepare a message.','Is anything pending or missing for this customer?','Prepare an option page with our 3 best options.']
    :['Who should I call first today, and why?','Which booked customers need something now?','Cheapest flights Kochi to Dubai next week for 2 adults?','What do we have for Kashmir in January under 25,000?'];
  function styles(){ XI.styles(); if(document.getElementById('xcStyles')) return; const s=document.createElement('style'); s.id='xcStyles'; s.textContent=css; document.head.appendChild(s); }
  const linkUrl=t=>new URL('trip-options.html?t='+t,location.href.split(/[?#]/)[0]).href;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));

  function mount(el,o){
    styles(); let T=null, list=null, err='', busy=false, typed={}; const token={}; el._xc=token;
    const live=()=>el.isConnected&&el._xc===token, q=s=>el.querySelector(s), post=(p,b)=>o.api('copilot/'+p,{method:'POST',body:JSON.stringify(b)});
    const keep=()=>{ el.querySelectorAll('[data-text]').forEach(x=>typed[x.dataset.text]=x.value); return q('[data-c-in]')?.value||''; };
    const cardText=a=>typed[a.id]??(a.token&&!a.text.includes(a.token)?a.text+'\n'+linkUrl(a.token):a.text);
    function card(a){
      const wait_=a.status==='waiting', B=(c,t,x='')=>`<button type="button" class="xi-btn ${c==='go'?'pri':''}" data-c="${c}" data-id="${a.id}" ${x}>${t}</button>`;
      if(a.type==='open_record') return o.open?`<div class="xi-row">${B('open','📂 Open '+e(a.label||'booking'))}</div>`:'';
      let body='', go='Approve', off='';
      if(a.type==='send_message'){ const closed=!a.window_open; go=closed&&a.template?'Send template':'Send on WhatsApp'; off=closed&&!a.template?'disabled':'';
        body=wait_?`<textarea data-text="${a.id}" aria-label="Message">${e(cardText(a))}</textarea>${closed?`<div class="xi-warn">WhatsApp’s 24-hour window is closed. ${a.template?`Send will use your approved template “${e(a.template)}”, not this text.`:'Add an approved template in Travel Settings → Travel Intelligence, or copy this text and send it from your phone.'}</div>`:''}`:`<div style="white-space:pre-wrap">${e(a.text)}</div>`; }
      if(a.type==='create_quote'){ go='Save quote'; body=`<div><b>${e(a.offer.title)}</b> · ${e(a.offer.route)} · ${day(a.offer.date)}${a.offer.ret?' – '+day(a.offer.ret):''} · ${a.offer.pax} traveller${a.offer.pax===1?'':'s'}</div><div>Fare ${money(a.offer.total,a.currency)}${a.service_fee?` + service fee ${money(a.service_fee,a.currency)}`:''}${a.discount?` − discount ${money(a.discount,a.currency)}`:''} = <b>${money(a.total,a.currency)}</b></div>${a.notes?`<div class="xi-m">${e(a.notes)}</div>`:''}${wait_?`<div class="xi-m">${a.offer.bookable?'The fare is checked with the supplier again before the quote is saved.':'This price is indicative. Confirm it before you sell.'} Nothing is booked.</div>`:''}`; }
      if(a.type==='option_page'){ go='Create page'; body=`<table>${a.options.map(x=>`<tr><td><b>${e(x.title)}</b>${x.best?' ⭐':''}${x.date?`<div class="xi-m">${day(x.date)}${x.ret?' – '+day(x.ret):''}</div>`:''}${x.note?`<div class="xi-m">${e(x.note)}</div>`:''}</td><td style="text-align:right;white-space:nowrap">${money(x.price,x.currency)}<div class="xi-m">${x.per==='total'?'total':'per person'}</div></td></tr>`).join('')}</table><div class="xi-m">For ${a.pax} traveller${a.pax===1?'':'s'}.${a.documents?' Documents: '+e(a.documents):''}</div>`; }
      if(a.type==='reminder'){ go='Save reminder'; body=`<div>${e(new Date(a.due_at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}))}${a.note?': '+e(a.note):''}</div>`; }
      if(a.type==='price_watch'){ go='Watch'; body=`<div>Tell me when one of our own ${a.kind==='any'?'fares or packages':a.kind+'s'} reaches ${money(a.target,a.currency)} per person.</div>`; }
      const r=a.result||{}, foot=wait_?`${r.error?`<div class="xi-err">${e(r.error)}</div>`:''}<div class="xi-row">${B('go',go,off)}${a.type==='send_message'?B('copy','Copy'):''}${B('no','Dismiss')}</div>`
        :a.status==='done'?`<div class="xi-ok">✓ ${e(r.note||'Done')}</div>${r.open&&o.open?`<div class="xi-row">${B('page','Open')}</div>`:''}`:a.status==='dismissed'?'<div class="xi-m">Dismissed</div>':'<div class="xi-warn">Started. Check the chat or module before trying again.</div>';
      return `<div class="xi-b" data-act="${a.id}"><div class="xi-t">${ICON[a.type]||''}${a.name?' · '+e(a.name):''}</div>${body}${foot}</div>`;
    }
    const uniq=a=>[...new Set(a||[])];
    function draw(){
      if(!live()) return; const text=keep(), focus=document.activeElement===q('[data-c-in]'), ms=T?.msgs||[], box=q('.xc-log'), y=box?.scrollTop, n=+el.dataset.n||0;
      el.innerHTML=`<div class="xi xc"><div class="xi-h">✨ Travel Copilot <span style="flex:1"></span>${T?'<button type="button" class="xi-btn" data-c="new">+ New</button>':''}${o.leadId?'':'<button type="button" class="xi-btn" data-c="past">Past</button>'}</div>
        ${list?`<div class="xi-b">${list.length?list.map(t=>`<div class="xi-row" style="margin-top:3px"><button type="button" class="xi-btn" data-c="load" data-id="${t.id}" style="flex:1;text-align:left">${e(t.title)}</button><span class="xi-m">${ago(t.updated_at)}</span><button type="button" class="xi-btn" data-c="del" data-id="${t.id}" aria-label="Delete">✕</button></div>`).join(''):'<div class="xi-m">No past conversations.</div>'}</div>`:''}
        ${ms.length?`<div class="xc-log" aria-live="polite">${ms.map(m=>m.role==='you'?`<div class="xc-you">${e(m.text)}</div>`:`<div class="xc-ai">${m.steps?.length?`<div class="xc-steps">✓ ${uniq(m.steps).map(e).join(' · ')}</div>`:''}<div class="t ${m.failed?'xi-warn':''}">${e(m.text)}</div>${m.note?`<div class="xi-m">${e(m.note)}</div>`:''}${m.acts.map(card).join('')}</div>`).join('')}${T.working&&!err?`<div class="xc-ai xi-m">⏳ ${e(uniq(T.steps).at(-1)||'Thinking')}…</div>`:''}</div>`
          :`<div class="xi-m">Ask in your own words, in any language. It looks up live fares, your packages, visas, bookings and chats, then prepares quotes, option pages and messages. Nothing is sent or saved until you press the button on a card.</div><div class="xi-row">${IDEAS(o.leadId).map(t=>`<button type="button" class="xi-btn" data-c="idea" style="text-align:left">${e(t)}</button>`).join('')}</div>`}
        ${err?`<div class="xi-err">${e(err)} ${T?.working?'<button type="button" class="xi-btn" data-c="more">Continue</button>':''}</div>`:''}
        <div class="xc-in"><textarea data-c-in rows="2" maxlength="1500" aria-label="Ask Travel Copilot" placeholder="${o.leadId?'Ask about this customer…':'Example: Asha wants something cheaper to Dubai, 2 adults, around 10 January'}"></textarea><button type="button" class="xi-btn pri" data-c="ask" ${busy||T?.working?'disabled':''}>Ask</button></div></div>`;
      const i=q('[data-c-in]'); i.value=text; if(focus) i.focus();
      const b=q('.xc-log'); if(b) b.scrollTop=ms.length!==n||T?.working?b.scrollHeight:y||0; el.dataset.n=ms.length;
    }
    // Steps run one request at a time, so a long question never hits a time limit.
    async function run(){
      if(busy) return; busy=true; err='';
      try{ for(let i=0;i<40&&T?.working&&live();i++){ draw(); const id=T.id, r=await post('step',{thread_id:id}); if(T?.id!==id) return; T=r.thread; if(r.waited) await wait(2500); } }
      catch(x){ err=x.message; } finally{ busy=false; draw(); if(T?.working&&!err&&live()) run(); }
    }
    async function ask(text){
      text=text.trim(); if(!text||busy||T?.working) return; busy=true; err=''; list=null; const old=T;
      const i=q('[data-c-in]'); if(i) i.value=''; T={...(T||{}),working:true,steps:[],msgs:[...(T?.msgs||[]),{role:'you',text}]}; draw();
      try{ T=(await post('ask',{text,thread_id:old?.id,lead_id:o.leadId})).thread; }catch(x){ T=old; err=x.message; busy=false; draw(); const n=q('[data-c-in]'); if(n) n.value=text; return; }
      busy=false; run();
    }
    const act=id=>{ for(const m of T?.msgs||[]) for(const a of m.acts||[]) if(a.id===id) return [m,a]; return []; };
    const put=(id,x,next)=>{ const [m]=act(id); if(!m) return; const i=m.acts.findIndex(a=>a.id===id); m.acts.splice(i,1,x,...(next?[next]:[])); };
    const acts={
      ask:()=>ask(q('[data-c-in]').value), idea:b=>ask(b.textContent), more:()=>run(), new(){ T=null; list=null; err=''; draw(); q('[data-c-in]').focus(); },
      async past(){ list=list?null:(await o.api('copilot/threads',{})).threads; draw(); },
      async load(b){ T=(await o.api('copilot/thread?id='+b.dataset.id,{})).thread; list=null; err=''; draw(); if(T.working) run(); },
      async del(b){ if(!confirm('Delete this conversation?')) return; const id=+b.dataset.id; await post('delete',{thread_id:id}); list=list.filter(t=>t.id!==id); if(T?.id===id) T=null; draw(); },
      open(b){ o.open(act(+b.dataset.id)[1].open); }, page(b){ o.open(act(+b.dataset.id)[1].result.open); },
      copy:async b=>{ try{ await navigator.clipboard.writeText(q(`[data-text="${b.dataset.id}"]`).value); o.toast('✓ Copied'); }catch(_){ o.toast('Could not copy'); } },
      async no(b){ const id=+b.dataset.id; put(id,(await post('dismiss',{act_id:id})).act); draw(); },
      async go(b){ const id=+b.dataset.id, [,a]=act(id); keep(); const text=a.type==='send_message'?q(`[data-text="${id}"]`).value.trim():undefined; if(text==='') return o.toast('Write a message first');
        try{ const r=await post('approve',{act_id:id,text}); put(id,r.act,r.next); if(a.type==='send_message') o.onSent?.(); }catch(x){ const f=act(id)[1]; if(f) f.result={...f.result,error:x.message}; } draw(); },
    };
    el.addEventListener('click',async ev=>{ const b=ev.target.closest('[data-c]'); if(!b||el._xc!==token||b.disabled||!acts[b.dataset.c]) return; ev.stopPropagation();
      b.disabled=true; try{ await acts[b.dataset.c](b); }catch(x){ o.toast(x.message); } finally{ if(b.isConnected&&b.dataset.c!=='ask') b.disabled=false; } });
    el.addEventListener('keydown',ev=>{ if(el._xc===token&&ev.key==='Enter'&&!ev.shiftKey&&!ev.isComposing&&ev.target.matches('[data-c-in]')){ ev.preventDefault(); ask(ev.target.value); } });
    draw(); return {ask, redraw(){ draw(); if(T?.working&&!err) run(); }}; // also picks up a question left half-way
  }
  window.XC={mount};
})();
