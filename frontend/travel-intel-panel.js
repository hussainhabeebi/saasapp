/* 🧠 Travel Intelligence — the trip brief for one enquiry (optional; off by default).
   XI.mount(el, leadId, {…}) draws it in three places: the enquiry's profile and the 🧠 board
   (dashboard.html, travel-intel-ui.js) and the Inbox contact panel (chats.html, end of this file).
   Shows the score and why, why it stopped, options from the agency's own packages and fares, the
   usual price, passport problems, and a message to review. Nothing goes out until Send is pressed.
   Backend: cloudflare-worker/travel-intel-routes.js. */
(function(){
  'use strict';
  const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const money=(n,c)=>`${c||''} ${Number(n||0).toLocaleString('en-US',{maximumFractionDigits:Number(n)%1?2:0})}`.trim();
  const day=d=>{ try{ return d?new Date(String(d).slice(0,10)+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}):''; }catch(_){ return d||''; } };
  const ago=t=>{ const m=Math.round((Date.now()-Date.parse(t||''))/6e4); return !Number.isFinite(m)?'':m<1?'just now':m<60?m+' min ago':m<2880?Math.round(m/60)+' h ago':Math.round(m/1440)+' days ago'; };
  const css=`.xi{font-size:12.5px;line-height:1.45;color:var(--ink)}.xi *{box-sizing:border-box}
.xi-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-weight:700;margin-bottom:6px}
.xi-b{border:1px solid var(--line);border-radius:10px;padding:9px 11px;margin-top:8px}
.xi-t{font-weight:700;font-size:12px;margin-bottom:4px}.xi-m{color:var(--muted);font-size:12px}
.xi-lv{font-size:11.5px;font-weight:700;padding:2px 9px;border-radius:99px;background:rgba(127,127,127,.15)}
.xi-lv.hot{background:rgba(220,60,60,.15);color:#c0392b}.xi-lv.warm{background:rgba(230,150,20,.18);color:#a85b08}
.xi ul{margin:0;padding-left:16px}.xi li{margin:2px 0}
.xi-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:7px}
.xi-btn{font:inherit;font-size:12px;font-weight:600;padding:6px 11px;border:1px solid var(--line);border-radius:8px;background:var(--card,var(--panel,#fff));color:inherit;cursor:pointer}
.xi-btn:disabled{opacity:.55;cursor:default}.xi-btn.pri{background:var(--accent,var(--wa-dark,#0f766e));border-color:transparent;color:#fff}
.xi input,.xi select,.xi textarea{font:inherit;font-size:12.5px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--card,var(--panel,#fff));color:inherit;min-width:0;width:auto;margin:0}
.xi textarea{width:100%;min-height:92px;resize:vertical;display:block}
.xi-err{color:#c0392b}.xi-warn{color:#a85b08}.xi-ok{color:#0a7d4f}
.xi-o{display:grid;grid-template-columns:minmax(0,1fr) 84px 58px 26px;gap:5px;margin-top:5px}.xi-o .w{grid-column:1/-1}.xi-o input{width:100%}
@media(prefers-color-scheme:dark){.xi-lv.hot,.xi-err{color:#ff8a80}.xi-lv.warm,.xi-warn{color:#f5b041}.xi-ok{color:#4cd3a0}}
@media(max-width:640px){.xi input,.xi select,.xi textarea{font-size:16px}}`;
  function styles(){ if(document.getElementById('xiStyles')) return; const s=document.createElement('style'); s.id='xiStyles'; s.textContent=css; document.head.appendChild(s); }
  const REASONS={price:'Price',competitor:'Comparing with others',family:'Deciding with family',documents:'Visa or documents',dates:'Dates not fixed',payment:'Payment pending',details:'Trip details missing',silent:'No reply after the quote',we_owe:'Customer is waiting for us'};

  // o = {api(path,opts), toast(msg), currency, onSent(), compact}
  function mount(el, leadId, o){
    styles(); let D=null, S={}, dead=false; const token={}; el._xi=token;
    const live=()=>!dead&&el.isConnected&&el._xi===token;
    const q=s=>el.querySelector(s), call=(p,b,m)=>o.api(p,b?{method:m||'POST',body:JSON.stringify({lead_id:leadId,...b})}:{});
    const cur=()=>D?.last_price?.currency||D?.alternatives?.[0]?.currency||o.currency||'';
    async function load(){
      if(!D) el.innerHTML='<div class="xi"><div class="xi-m">🧠 Loading the trip brief…</div></div>';
      try{ const d=await call('lead?lead_id='+encodeURIComponent(leadId)); if(!live()) return; D=d; draw(); learn(); }
      catch(err){ if(live()) el.innerHTML=`<div class="xi"><div class="xi-h">🧠 Trip brief</div><div class="xi-m">${e(err.message)}</div></div>`; }
    }
    function draw(){
      const d=D, f=d.features, open=d.lead.out==='open', s=d.score, st=d.stall, lp=d.last_price, l=d.link, w=d.watch;
      const sig=d.signals||{}, know=[sig.budget&&`Budget ${money(sig.budget,sig.budget_cur)}${sig.budget_pp?' per person':''}`,sig.pax&&`${sig.pax} traveller${sig.pax>1?'s':''}`,sig.flex&&'Flexible dates',...(sig.prefs||[])].filter(Boolean);
      const H=[];
      H.push(`<div class="xi-h">🧠 Trip brief ${s?`<span class="xi-lv ${s.level}">${s.score} · ${s.level==='hot'?'Hot':s.level==='warm'?'Warm':'Cool'}</span>`:!open?`<span class="xi-lv">${d.lead.out==='won'?'Booked':'Closed'}</span>`:''}</div>`);
      if(f.copilot&&window.XC) H.push('<div class="xi-row" style="margin:0 0 6px"><button type="button" class="xi-btn" data-a="copilot">✨ Ask Copilot</button></div><div data-x="copilot"></div>');
      if(s?.why?.length) H.push(`<ul>${s.why.slice(0,5).map(x=>`<li class="${x.p<0?'xi-m':''}">${e(x.t)}</li>`).join('')}</ul>`);
      if(d.checks?.length) H.push(`<div class="xi-b"><div class="xi-t">🛂 Check before travel</div>${d.checks.map(c=>`<div class="${c.level==='error'?'xi-err':'xi-warn'}">${e(c.message)}</div>`).join('')}</div>`);
      if(l?.choice||l?.question) H.push(`<div class="xi-b"><div class="xi-t">🔗 From the option link</div>${l.choice?`<div class="xi-ok">Chose “${e(l.choice_title)}”${l.choice_by?` · ${e(l.choice_by)}`:''} · ${ago(l.chosen_at)}</div>`:''}${l.question?`<div>Asked: “${e(l.question)}”</div>`:''}</div>`);
      if(d.connected) H.push(connHtml(d.connected,open&&!d.lead.opt,d.lead.opt));
      const x=d.context;
      if(f.learn&&open) H.push(`<div class="xi-b" data-x="ctx">${ctxHtml(x)}</div>`);
      const bits=[];
      if(know.length) bits.push(`<div>From the chat: ${know.map(e).join(' · ')}</div>`);
      if(open&&d.missing?.length) bits.push(`<div class="xi-m">Still to ask: ${d.missing.map(e).join(', ')}</div>`);
      if(d.past?.length) bits.push(`<div>Travelled with us: ${d.past.map(p=>e((p.label||'Trip')+' ('+day(p.depart)+')')).join(', ')}</div>`);
      if(d.visa_note) bits.push(`<div>🛂 ${e(d.visa_note)}</div>`);
      if(d.best_agent) bits.push(`<div class="xi-m">${e(d.best_agent.email.split('@')[0])} has closed ${d.best_agent.rate}% of these enquiries (${d.best_agent.closed}).</div>`);
      if(bits.length) H.push(`<div class="xi-b">${bits.join('')}</div>`);
      if(f.fares){
        H.push(`<div class="xi-b"><div class="xi-t">💰 Price</div>
          ${lp?`<div>Last quote: <b>${money(lp.amount,lp.currency)}</b>${lp.per_person&&lp.pax>1?` (${money(lp.per_person,lp.currency)} per person)`:''} · ${ago(lp.at)}</div>`:'<div class="xi-m">No quote recorded yet.</div>'}
          ${d.verdict?`<div class="${d.verdict.level==='high'?'xi-warn':d.verdict.level==='low'?'xi-ok':''}">${e(d.verdict.text)}</div>`:d.band?`<div class="xi-m">${d.band.n} past price${d.band.n===1?'':'s'} for this destination. A usual range shows from 8.</div>`:''}
          ${w?`<div>${w.status==='hit'?`<span class="xi-ok">Target ${money(w.target,w.currency)} reached: ${e(w.hit?.title||'')} at ${money(w.hit?.price,w.currency)}</span>`:`Watching for ${money(w.target,w.currency)} per person in your fares and packages`} <button type="button" class="xi-btn" data-a="unwatch">Stop</button></div>`:''}
          ${open?`<div class="xi-row"><button type="button" class="xi-btn" data-a="price">+ Record a quote</button>${w?'':'<button type="button" class="xi-btn" data-a="watch">🔔 Watch the price</button>'}</div><div data-x="price"></div>`:''}</div>`);
      }
      if(open&&d.alternatives?.length) H.push(`<div class="xi-b"><div class="xi-t">✨ What you can offer</div><ul>${d.alternatives.map(a=>`<li><b>${e(a.title)}</b>${a.date?' · '+day(a.date):''} · ${money(a.price,a.currency)} per person${a.why?`<div class="xi-m">${e(a.why)}</div>`:''}</li>`).join('')}</ul></div>`);
      if(open&&f.links) H.push(`<div class="xi-b"><div class="xi-t">🔗 Option page for the customer</div>${l?`<div class="xi-m">Sent ${ago(l.created_at)} · opened ${l.opens} time${l.opens===1?'':'s'} · valid until ${day(l.valid_until)}</div><div class="xi-row"><button type="button" class="xi-btn" data-a="copylink">Copy link</button><button type="button" class="xi-btn" data-a="revoke">Switch off</button><button type="button" class="xi-btn" data-a="build">New options</button></div>`:`<div class="xi-m">One page to compare options, share with family and choose.</div><div class="xi-row"><button type="button" class="xi-btn" data-a="build">Make option page</button></div>`}<div data-x="link"></div></div>`);
      if(open&&!d.lead.opt) H.push(`<div class="xi-b"><div class="xi-t">${st?`🛟 Why it stopped: ${e(st.label)} · quiet for ${st.days} day${st.days===1?'':'s'}`:'✍️ Message'}</div>${st?.quote?`<div class="xi-m">“${e(st.quote)}”</div>`:''}
        <div class="xi-row"><select data-x="reason" aria-label="Reason">${Object.entries(REASONS).map(([k,v])=>`<option value="${k}" ${k===(S.reason||st?.reason||'silent')?'selected':''}>${v}</option>`).join('')}</select><button type="button" class="xi-btn" data-a="draft">Write message</button></div><div data-x="draft"></div></div>`);
      else if(d.lead.opt) H.push('<div class="xi-b xi-m">This customer opted out of WhatsApp messages.</div>');
      if(d.actions?.length) H.push(`<div class="xi-b"><div class="xi-t">Sent from here</div>${d.actions.map(a=>`<div class="xi-m">${ago(a.at)}${a.by?' by '+e(a.by.split('@')[0]):''}: ${e((a.via==='template'?'Template sent. ':'')+a.text).slice(0,120)}${a.won_at?' · <span class="xi-ok">booked</span>':a.replied_at?' · <span class="xi-ok">replied</span>':''}</div>`).join('')}</div>`);
      el.innerHTML=`<div class="xi">${H.join('')}</div>`;
      if(S.draft) drawDraft();
      if(S.cop) q('[data-x=copilot]')?.replaceWith(S.cop); // a conversation survives a redraw of the brief
    }
    // The same customer in Trips, Umrah, Packages Pro, flights, Travellers and Follow-ups.
    function connHtml(c,hasSlot,opt){
      const link=(x,t)=>o.open&&x?`<button type="button" class="xi-btn" data-a="open" data-open="${e(JSON.stringify(x))}">${t}</button>`:'';
      const L=[], p=c.profiles||[];
      for(const r of c.records) L.push(`<div style="padding:6px 0;border-top:1px solid var(--line)"><div class="xi-row" style="margin:0"><div style="flex:1;min-width:150px"><b>${e(r.title)}</b> <span class="xi-m">${e(r.module)} ${e(r.ref)} · ${e(String(r.status).replace(/_/g,' '))}</span></div>${link(r.open,'Open')}</div>
        <div class="xi-m">${[r.now&&'<span class="xi-ok">Travelling now</span>',r.depart&&day(r.depart)+(r.ret?' – '+day(r.ret):''),r.services&&e(r.services),r.due>0?`${money(r.due,r.currency)} to pay`:''].filter(Boolean).join(' · ')}</div>
        ${r.issues.map(i=>`<div class="xi-row" style="margin-top:3px"><span class="${i.level==='error'?'xi-err':i.level==='warn'?'xi-warn':''}">${e(i.text)}</span>${i.auto?'<span class="xi-m">The module sends this reminder itself</span>':i.sent?'<span class="xi-m">Message sent</span>':i.say&&!opt?`<button type="button" class="xi-btn" data-a="care" data-m="${e(r.m)}" data-id="${e(r.id)}" data-key="${e(i.key)}">Write message</button>`:''}</div>`).join('')}</div>`);
      if(p.length) L.push(`<div style="padding:6px 0;border-top:1px solid var(--line)">👤 ${p.map(x=>`${e(x.name)}${x.likes.length?` <span class="xi-m">(${x.likes.map(e).join(', ')})</span>`:''} ${link(x.open,'Open')}`).join('<br>')}</div>`);
      if(c.extras?.length) L.push(`<div style="padding:6px 0;border-top:1px solid var(--line)"><b>Can add to this trip:</b> ${c.extras.map(x=>`${{visa:'🛂',attest:'📄',car:'🚗'}[x.kind]||''} ${e(x.title)}${x.price?` ${money(x.price,x.currency)}`:''}${x.note?` <span class="xi-m">${e(x.note)}</span>`:''}`).join(' · ')}</div>`);
      for(const f of c.followups||[]) L.push(`<div class="xi-m">⏰ ${e(new Date(f.due_at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'}))}${f.note?': '+e(f.note):''}</div>`);
      return `<div class="xi-b" data-x="conn"><div class="xi-t">🔗 With us in other modules</div>${c.failed?'<div class="xi-warn">Could not read the other modules just now.</div>':''}${L.join('')||(c.failed?'':'<div class="xi-m">No bookings, visas or traveller profile yet.</div>')}<div class="xi-row"><button type="button" class="xi-btn" data-a="remind">⏰ Remind me tomorrow</button></div>${hasSlot?'':'<div data-x="draft"></div>'}</div>`;
    }
    function ctxHtml(x){
      const li=(t,a)=>a?.length?`<div><b>${t}:</b> ${a.map(e).join(' · ')}</div>`:'';
      return `<div class="xi-t">💬 From the chat</div>${x?`<div>${e(x.summary)}</div>${li('Cares about',x.needs)}${x.worries?.length?`<div><b>Worried about:</b> ${x.worries.map(w=>`${e(REASONS[w.type]||w.type)} (“${e(w.quote)}”)`).join(' · ')}</div>`:''}${li('Not answered yet',x.questions)}${li('We promised',x.promised)}${x.next_step?`<div class="xi-ok"><b>Next:</b> ${e(x.next_step)}</div>`:''}<div class="xi-m">AI notes from this chat${x.language?` · writes in ${e(x.language)}`:''}. Check before you rely on them.</div>`:`<div class="xi-m">${S.reading?'Reading the chat…':'Nothing read from this chat yet.'}</div>`}`;
    }
    // Read once per opening, only when there is a message the notes do not cover.
    async function learn(){
      if(S.read||!D.features.learn||!D.context_stale) return; S.read=S.reading=true;
      const show=()=>{ const b=q('[data-x=ctx]'); if(b) b.innerHTML=ctxHtml(D.context); }; show();
      try{ const r=await call('context',{}); if(!live()) return; S.reading=false; D.context=r.context||D.context;
        // New notes can change the reason; a message or form being written is left alone.
        if(r.context?.fresh&&!S.draft&&!q('[data-x=opts]')&&!q('[data-x=price] input')) return load(); show(); }
      catch(_){ S.reading=false; if(live()) show(); }
    }
    function drawDraft(){
      const x=q('[data-x=draft]'), r=S.draft; if(!x) return;
      const closed=!r.window_open;
      x.innerHTML=`<textarea data-x="text" aria-label="Message" style="margin-top:8px">${e(r.text)}</textarea>
        ${r.ai&&r.learned?`<div class="xi-m">Written from this chat and ${r.learned} past ${r.learned===1?'reply':'replies'} of your team that worked.</div>`:r.ai&&r.used_context?'<div class="xi-m">Written from this chat.</div>':''}${r.ai_note?`<div class="xi-warn">${e(r.ai_note)}</div>`:''}
        ${closed?`<div class="xi-warn">WhatsApp’s 24-hour window is closed. ${r.template?`Send will use your approved template “${e(r.template)}”, not this text. Send this text once the customer replies.`:'Add an approved template in Travel Settings → Travel Intelligence, or copy this text and send it from your phone.'}</div>`:''}
        <div class="xi-row"><button type="button" class="xi-btn pri" data-a="send" ${closed&&!r.template?'disabled':''}>${closed&&r.template?'Send template':'Send on WhatsApp'}</button><button type="button" class="xi-btn" data-a="copy">Copy</button>${D.features.ai&&r.kind!=='link'?'<button type="button" class="xi-btn" data-a="ai">✨ Write again</button><button type="button" class="xi-btn" data-a="plain">Standard message</button>':''}</div>`;
    }
    const linkUrl=t=>new URL('trip-options.html?t='+t,location.href.split(/[?#]/)[0]).href;
    const optRow=(a={})=>`<div class="xi-o" data-x="opt"><input data-k="title" placeholder="Option name" value="${e(a.title||'')}"><input data-k="price" inputmode="decimal" placeholder="Price" value="${a.price||''}"><input data-k="currency" maxlength="3" placeholder="AED" value="${e(a.currency||cur())}"><button type="button" class="xi-btn" data-a="delopt" aria-label="Remove" style="padding:4px">✕</button>
      <input class="w" data-k="note" placeholder="Good and bad points, baggage, hotel…" value="${e(a.note||'')}" data-date="${e(a.date||'')}" data-ret="${e(a.ret||'')}"></div>`;
    const copy=async t=>{ try{ await navigator.clipboard.writeText(t); o.toast('✓ Copied'); }catch(_){ const x=document.createElement('textarea'); x.value=t; document.body.appendChild(x); x.select(); try{ document.execCommand('copy'); o.toast('✓ Copied'); }catch(__){ o.toast('Could not copy'); } x.remove(); } };
    const acts={
      copilot(){ if(S.cop){ S.cop.hidden=!S.cop.hidden; return; } const x=q('[data-x=copilot]'); x.className='xi-b'; S.cop=x; XC.mount(x,{api:o.api,toast:o.toast,open:o.open,leadId,onSent:o.onSent}); x.querySelector('textarea').focus(); },
      open(b){ o.open(JSON.parse(b.dataset.open)); },
      async care(b){ S.care={module:b.dataset.m,record:b.dataset.id,issue:b.dataset.key}; S.kind='care'; await acts.draft(); q('[data-x=draft]')?.scrollIntoView({block:'nearest'}); },
      async remind(){ const t=new Date(); t.setDate(t.getDate()+1); t.setHours(10,0,0,0); await call('remind',{due_at:t.toISOString(),note:(D.context?.next_step||(D.stall?'Follow up: '+(REASONS[D.stall.reason]||''):'Follow up')).slice(0,300)}); o.toast('✓ Reminder set for tomorrow 10:00'); if(!S.draft) await load(); },
      async draft(ai){ S.reason=q('[data-x=reason]')?.value; const kind=S.kind||'rescue'; S.kind='';
        S.draft=await call('draft',{kind,...(kind==='care'?S.care:{}),reason:kind==='rescue'?S.reason:'',ai:ai!=='plain'&&!!D.features.ai}); if(live()) drawDraft(); },
      async plain(){ S.kind=S.draft?.kind||''; await acts.draft('plain'); },
      async ai(){ S.kind=S.draft?.kind||''; await acts.draft(true); },
      async send(){ const text=q('[data-x=text]').value.trim(); if(!text) return o.toast('Write a message first');
        const r=await call('send',{kind:S.draft.kind,reason:S.draft.reason,text}); S.draft=null; o.toast(r.note||'✓ Sent'); o.onSent?.(); await load(); },
      copy:()=>copy(q('[data-x=text]').value), copylink:()=>copy(linkUrl(D.link.token)),
      async revoke(){ if(!confirm('Switch off this link? The customer will no longer be able to open it.')) return; await call('link/revoke',{token:D.link.token}); await load(); },
      build(){ const x=q('[data-x=link]'); if(x.innerHTML){ x.innerHTML=''; return; }
        const lp=D.last_price, base=lp?.per_person?[{title:D.lead.label?`${D.lead.label}: your quote`:'Your quote',price:Math.round(lp.per_person*100)/100,currency:lp.currency,date:D.lead.depart,ret:D.lead.ret}]:[];
        const list=[...base,...(D.alternatives||[]).filter(a=>a.currency===(base[0]?.currency||D.alternatives[0].currency))].slice(0,3);
        x.innerHTML=`<div data-x="opts">${(list.length?list:[{},{}]).map(optRow).join('')}</div><div class="xi-row"><button type="button" class="xi-btn" data-a="addopt">+ Option</button><label class="xi-m">Travellers <input data-x="pax" type="number" min="1" max="99" value="${D.signals?.pax||1}" style="width:62px"></label></div>
          <input data-x="docs" placeholder="Documents the customer needs (optional)" style="width:100%;margin-top:6px" value="${e(D.visa_note||'')}"><div class="xi-m" style="margin-top:5px">Prices are per person. The first option is marked “Recommended”.</div><div class="xi-row"><button type="button" class="xi-btn pri" data-a="makelink">Create page</button></div>`; },
      addopt(){ const b=q('[data-x=opts]'); if(b.children.length<5) b.insertAdjacentHTML('beforeend',optRow()); else o.toast('Up to 5 options fit on one page'); },
      delopt(btn){ btn.closest('[data-x=opt]').remove(); },
      async makelink(){ const options=[...el.querySelectorAll('[data-x=opt]')].map((r,i)=>{ const v=k=>r.querySelector(`[data-k=${k}]`).value.trim(), n=r.querySelector('[data-k=note]').dataset; return {title:v('title'),price:v('price'),currency:v('currency'),note:v('note'),date:n.date,ret:n.ret,best:i===0}; });
        const r=await call('link',{options,pax:q('[data-x=pax]').value,documents:q('[data-x=docs]').value}), d=await call('draft',{kind:'link'});
        S.draft={...d,text:r.text+'\n'+linkUrl(r.token)}; await load(); q('[data-x=draft]')?.scrollIntoView({block:'nearest'}); },
      price(){ const x=q('[data-x=price]'); x.innerHTML=x.dataset.m==='p'&&x.innerHTML?'':`<div class="xi-row"><input data-x="amt" inputmode="decimal" placeholder="Total price" style="width:100px"><input data-x="cur" maxlength="3" placeholder="AED" value="${e(cur())}" style="width:58px"><input data-x="n" type="number" min="1" value="${D.signals?.pax||1}" title="Travellers" aria-label="Travellers" style="width:58px"><select data-x="k"><option value="fare">Ticket</option><option value="package">Package</option></select><button type="button" class="xi-btn pri" data-a="saveprice">Save</button></div>`; x.dataset.m='p'; },
      async saveprice(){ const r=await call('fares',{amount:q('[data-x=amt]').value,currency:q('[data-x=cur]').value,pax:q('[data-x=n]').value,kind:q('[data-x=k]').value}); o.toast(r.verdict?r.verdict.text:'✓ Quote saved'); await load(); },
      watch(){ const x=q('[data-x=price]'); x.innerHTML=x.dataset.m==='w'&&x.innerHTML?'':`<div class="xi-row"><input data-x="amt" inputmode="decimal" placeholder="Target per person" style="width:130px"><input data-x="cur" maxlength="3" placeholder="AED" value="${e(cur())}" style="width:58px"><button type="button" class="xi-btn pri" data-a="savewatch">Watch</button></div><div class="xi-m">You get an alert when one of your own fares or packages reaches it.</div>`; x.dataset.m='w'; },
      async savewatch(){ const r=await call('watch',{target:q('[data-x=amt]').value,currency:q('[data-x=cur]').value}); o.toast(r.hit?`${r.hit.title} is already ${money(r.hit.price,r.hit.currency)}`:'✓ Watching'); await load(); },
      async unwatch(){ await call('watch/'+D.watch.id,{status:'closed'},'PATCH'); await load(); },
    };
    el.onclick=async ev=>{ const b=ev.target.closest('[data-a]'); if(!b||!el.contains(b)||b.disabled||!D) return; const fn=acts[b.dataset.a]; if(!fn) return;
      b.disabled=true; try{ await fn(b); }catch(err){ o.toast(err.message); } finally{ b.disabled=false; } };
    load(); if(o.kind) S.kind=o.kind;
    return {reload:load};
  }
  window.XI={mount,styles,e,money,day,ago};

  /* ── Inbox (chats.html): the box is only on the page when the account has it on ── */
  if(typeof renderInfo!=='function'||typeof WORKER==='undefined') return;
  const draw=renderInfo, api=async(p,o={})=>{
    const r=await fetch(WORKER+'/travel-intel/'+p,{...o,headers:{'Authorization':'Bearer '+(sessionToken||localStorage.getItem('lv_session')||''),'Content-Type':'application/json'}});
    const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||'HTTP '+r.status); return d; };
  let shown='', held=null;
  // The info panel redraws often (every new message); the brief is kept and moved into the new box.
  window.renderInfo=renderInfo=function(){
    const r=draw.apply(this,arguments), box=document.getElementById('xiInfo'), id=typeof current!=='undefined'&&current?String(current.Id):'';
    if(box&&id){ if(held&&shown===id) box.replaceWith(held); else{ shown=id; held=box; box.style.cssText='margin:6px 16px'; mount(box,Number(id),{api,toast:m=>toast(m),currency:clientRecord?.deal_currency,open:typeof embedded!=='undefined'&&embedded?x=>window.parent.postMessage({type:'xi:open',open:x},location.protocol==='file:'?'*':location.origin):null}); } }
    return r;
  };
})();
