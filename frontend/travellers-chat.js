/* 🧳 Travellers panel in the Chats contact sidebar (chats.html → renderInfo → <div id="tvInfo">).
   Travel agency accounts only — the Worker answers 403 for anyone else and the box stays empty.
   The chat contact is the booker; the people travelling are 👤 Profiles linked to this chat.
   Shows each traveller's documents against what the trip needs, documents the customer sent
   (read automatically; pick the traveller when the system was unsure), suggested profile updates
   from the chat, and actions: add / link / remove a traveller, read documents already in the chat,
   ask the customer for what is missing. Backend: cloudflare-worker/traveller-vault-routes.js. */
(function(){
  'use strict';
  if(typeof WORKER==='undefined') return;
  const cache={};            // lead id → {at, data} | {off:true}
  let off=false;             // this account isn't a travel agency
  const e=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const tok=()=>{ try{ return (typeof sessionToken!=='undefined'&&sessionToken)||localStorage.getItem('lv_session')||''; }catch(_){ return ''; } };
  async function call(path,body){
    const r=await fetch(WORKER+path,{method:body?'POST':'GET',headers:{'Authorization':'Bearer '+tok(),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const d=await r.json().catch(()=>({}));
    if(r.status===403){ off=true; throw Object.assign(new Error(d.error||'Not available'),{off:true}); }
    if(!r.ok) throw new Error(d.error||'HTTP '+r.status);
    return d;
  }
  const say=m=>{ try{ (typeof toast==='function'?toast:alert)(m); }catch(_){ } };
  const box=()=>document.getElementById('tvInfo');
  const curId=()=>{ try{ return current?String(current.Id):''; }catch(_){ return ''; } };

  const css=`#tvInfo .tv-card{margin:6px 16px;padding:8px 10px;border:1px solid var(--line,#e3e6ea);border-radius:10px;font-size:12.5px}
#tvInfo .tv-name{font-weight:600;display:flex;justify-content:space-between;gap:6px;align-items:center}
#tvInfo .tv-name small{font-weight:400;color:var(--muted,#6b7780)}
#tvInfo .tv-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
#tvInfo .tv-chip{font-size:11px;padding:2px 7px;border-radius:20px;background:rgba(127,127,127,.12);white-space:nowrap}
#tvInfo .tv-chip.ok{background:rgba(34,160,90,.14)} #tvInfo .tv-chip.missing,#tvInfo .tv-chip.expired{background:rgba(220,60,60,.14)} #tvInfo .tv-chip.expiring{background:rgba(230,150,20,.18)}
#tvInfo .tv-issue{font-size:11.5px;margin-top:4px;color:#b45309} #tvInfo .tv-issue.error{color:#c0392b}
#tvInfo .tv-sub{margin:2px 16px 6px;font-size:12px;color:var(--muted,#6b7780)}
#tvInfo .tv-row{display:flex;gap:6px;align-items:center;margin-top:6px;flex-wrap:wrap}
#tvInfo .tv-row select,#tvInfo .tv-row input{font:inherit;font-size:12px;padding:4px 6px;border:1px solid var(--line,#ddd);border-radius:6px;background:var(--card,#fff);color:inherit;min-width:0;flex:1}
#tvInfo .tv-btn{font:inherit;font-size:12px;padding:4px 9px;border:1px solid var(--line,#ddd);border-radius:6px;background:var(--card,#fff);color:inherit;cursor:pointer}
#tvInfo .tv-btn.pri{background:var(--accent,#0f766e);border-color:transparent;color:#fff}
#tvInfo .tv-thumb{width:44px;height:44px;object-fit:cover;border-radius:6px;flex:none;background:rgba(127,127,127,.1)}
#tvInfo .tv-x{border:0;background:none;color:var(--muted,#888);cursor:pointer;font-size:12px}`;
  function styles(){ if(document.getElementById('tvStyles')) return; const s=document.createElement('style'); s.id='tvStyles'; s.textContent=css; document.head.appendChild(s); }

  const REL={'':'—',self:'Self (booker)',spouse:'Spouse',child:'Child',parent:'Parent',sibling:'Sibling',relative:'Relative',friend:'Friend',colleague:'Colleague',other:'Other'};
  const ICON={ok:'✅',missing:'❌',expired:'⛔',expiring:'⚠️'};
  const STATE={ok:'',missing:'missing',expired:'expired',expiring:'expires soon'};
  const CAP={pending:'Needs a traveller',asked:'Asked the customer whose it is',resend:'Asked for a clearer photo',failed:'Could not read',reading:'Reading…',applied:'Saved'};
  const fmt=d=>{ try{ return new Date(d+'T00:00:00').toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}); }catch(_){ return d; } };
  const relOpts=sel=>Object.entries(REL).map(([k,v])=>`<option value="${k}"${k===sel?' selected':''}>${e(v)}</option>`).join('');

  function html(d){
    const rd=d.readiness||{travellers:[],required:[]}, trip=d.trip||{};
    const byId=new Map((rd.travellers||[]).map(t=>[t.profile_id,t]));
    const req=(rd.required||[]).map(t=>({passport:'passport',photo:'photo',vaccination:'vaccination',visa:'visa'}[t]||t.replace(/_/g,' '))).join(', ');
    const tripLine=trip.depart?`🗓️ ${fmt(trip.depart)}${trip.ret?' → '+fmt(trip.ret):''}${trip.destination?' · '+e(trip.destination):''}`:(trip.destination?`📍 ${e(trip.destination)} · no dates yet`:'No travel dates yet');
    const travellerOpts=sel=>(d.travellers||[]).map(t=>`<option value="${t.id}"${String(t.id)===String(sel)?' selected':''}>${e(t.name||'Traveller')}</option>`).join('')+`<option value="new">＋ New traveller</option>`;
    let h=`<h4>🧳 Travellers${rd.total?` <small style="font-weight:400;color:var(--muted)">· ${rd.ready}/${rd.total} ready</small>`:''}</h4>
      <div class="tv-sub">${tripLine}${req?` · needs ${e(req)}`:''}</div>`;
    if(!(d.travellers||[]).length) h+=`<div class="tv-sub">No travellers on this chat yet. Passports the customer sends are added on their own, or add them here.</div>`;
    for(const t of d.travellers||[]){
      const r=byId.get(t.id)||{items:[],issues:[]};
      const age=r.age!=null?` · ${r.age}y`:'';
      h+=`<div class="tv-card"><div class="tv-name"><span><a href="#" title="Open the profile in 👤 Profiles" onclick="event.preventDefault();TravellersChat.profile(${t.id})">${e(t.name||'Traveller')}</a> <small>${e(REL[t.relation]||t.relation||'')}${age}</small></span>
        <button class="tv-x" title="Remove from this chat (the profile stays in 👤 Profiles)" onclick="TravellersChat.unlink(${t.id})">✕</button></div>
        <div class="tv-chips">${(r.items||[]).map(i=>`<span class="tv-chip ${i.state}" title="${e(i.expiry_date?'Expires '+i.expiry_date:'')}">${ICON[i.state]||''} ${e(i.label)}${STATE[i.state]?' '+STATE[i.state]:''}</span>`).join('')}</div>
        ${(r.issues||[]).map(i=>`<div class="tv-issue ${i.level==='error'?'error':''}">${i.level==='error'?'⛔':'⚠️'} ${e(i.message)}</div>`).join('')}
        ${[t.meal&&'🍽 '+t.meal,t.seat&&'💺 '+t.seat,t.room&&'🛏 '+t.room].filter(Boolean).length?`<div class="tv-sub" style="margin:4px 0 0">${e([t.meal&&'🍽 '+t.meal,t.seat&&'💺 '+t.seat,t.room&&'🛏 '+t.room].filter(Boolean).join(' · '))}</div>`:''}
        ${t.notes?`<div class="tv-sub" style="margin:4px 0 0;white-space:pre-line">${e(t.notes)}</div>`:''}
      </div>`;
    }
    const open=(d.captures||[]).filter(c=>c.status!=='applied');
    const done=(d.captures||[]).filter(c=>c.status==='applied').slice(0,3);
    if(open.length||done.length){
      h+=`<h4>📄 Documents from this chat</h4>`;
      for(const c of open){
        const isImg=c.media_url&&!/\.pdf(\?|$)/i.test(c.media_url);
        const facts=[c.name,c.number_masked,c.date_of_birth&&'DOB '+c.date_of_birth,c.expiry_date&&'exp '+c.expiry_date].filter(Boolean).join(' · ');
        h+=`<div class="tv-card"><div class="tv-row" style="margin:0">${isImg?`<a href="${e(c.media_url)}" target="_blank" rel="noopener"><img class="tv-thumb" src="${e(c.media_url)}" alt=""></a>`:`<a class="tv-btn" href="${e(c.media_url)}" target="_blank" rel="noopener">📄 Open</a>`}
          <div style="flex:1;min-width:0"><b>${e(c.label.replace(/^./,x=>x.toUpperCase()))}</b>${c.mrz_valid?' <span title="Machine-readable zone checked">✓ MRZ</span>':''}<div class="tv-sub" style="margin:0">${e(facts||'')}</div>
          <div class="tv-sub" style="margin:0">${e(CAP[c.status]||c.status)}${c.note&&c.status!=='asked'?' — '+e(c.note):''}</div></div></div>
          ${(c.warnings||[]).slice(0,2).map(w=>`<div class="tv-issue">⚠️ ${e(w)}</div>`).join('')}
          ${c.kind&&c.status!=='failed'?`<div class="tv-row"><select id="tvCap${c.id}">${travellerOpts(c.profile_id)}</select><button class="tv-btn pri" onclick="TravellersChat.saveCapture(${c.id})">Save</button><button class="tv-btn" onclick="TravellersChat.dismissCapture(${c.id})">Ignore</button></div>`
            :`<div class="tv-row"><button class="tv-btn" onclick="TravellersChat.dismissCapture(${c.id})">Ignore</button></div>`}
        </div>`;
      }
      for(const c of done){
        const who=(d.travellers||[]).find(t=>t.id===c.profile_id);
        h+=`<div class="tv-sub">✅ ${e(c.label)}${c.name?' of '+e(c.name):''} saved${who?' to '+e(who.name):''}</div>`;
      }
    }
    const sugs=d.suggestions||[];
    if(sugs.length){
      h+=`<h4>💡 From the chat</h4>`;
      for(const s of sugs){
        const who=(d.travellers||[]).find(t=>t.id===s.profile_id);
        const isNew=s.field==='new_traveller';
        h+=`<div class="tv-card"><div><b>${isNew?'New traveller':e(who?.name||s.hint||'Traveller?')}</b> — ${isNew?e(s.value)+(s.relation?` (${e(REL[s.relation]||s.relation)})`:''):`${e(s.field_label)}: <b>${e(s.value)}</b>`}</div>
          ${s.quote?`<div class="tv-sub" style="margin:2px 0 0">“${e(s.quote)}”</div>`:''}
          ${s.status==='auto'?`<div class="tv-sub" style="margin:2px 0 0">✓ Saved automatically</div>`:`<div class="tv-row">${!isNew&&!s.profile_id?`<select id="tvSug${s.id}">${(d.travellers||[]).map(t=>`<option value="${t.id}">${e(t.name)}</option>`).join('')}</select>`:''}
            <button class="tv-btn pri" onclick="TravellersChat.decide(${s.id},'accept')">${isNew?'Add':'Save'}</button><button class="tv-btn" onclick="TravellersChat.decide(${s.id},'dismiss')">Dismiss</button></div>`}
        </div>`;
      }
    }
    h+=`<div id="tvForm"></div>
      <button class="row-btn" onclick="TravellersChat.addForm()">＋ Add traveller</button>
      <button class="row-btn" onclick="TravellersChat.linkForm()">🔗 Link an existing profile</button>
      <button class="row-btn" onclick="TravellersChat.scan(this)">🔎 Read documents already in this chat</button>
      ${rd.missing_count?`<button class="row-btn" onclick="TravellersChat.chase(this)">📨 Ask for missing documents (${rd.missing_count})</button>`:''}`;
    return h;
  }

  async function load(leadId,force){
    const c=cache[leadId];
    if(!force&&c&&Date.now()-c.at<15000) return c.data;
    const data=await call('/travellers/lead?lead_id='+encodeURIComponent(leadId));
    cache[leadId]={at:Date.now(), data};
    return data;
  }
  async function paint(l,force){
    const b=box(); if(!b||!l||off) return;
    styles();
    const id=String(l.Id);
    if(cache[id]?.data) b.innerHTML=html(cache[id].data);
    try{
      const d=await load(id,force);
      if(curId()!==id) return;
      const bb=box(); if(bb&&!bb.querySelector('#tvForm form')) bb.innerHTML=html(d);
    }catch(err){ if(err.off){ const bb=box(); if(bb) bb.innerHTML=''; } }
  }
  const refresh=()=>{ try{ if(current) paint(current,true); }catch(_){ } };
  const act=async(path,body,ok)=>{ try{ const d=await call(path,body); if(ok) say(typeof ok==='function'?ok(d):ok); refresh(); return d; }catch(err){ say(err.message); return null; } };

  window.TravellersChat={
    paint,
    // 👤 The traveller's profile: in the dashboard, its Profiles tab; on its own, profiles.html.
    profile:id=>{
      try{ if(typeof embedded!=='undefined'&&embedded&&typeof toParent==='function'){ toParent('openProfile',{profileId:id}); return; } }catch(_){ }
      let cid=''; try{ cid=(typeof clientId!=='undefined'&&clientId)||''; }catch(_){ }
      window.open(`profiles.html?client=${encodeURIComponent(cid)}&profile=${encodeURIComponent(id)}`,'_blank');
    },
    unlink:id=>{ if(confirm('Remove this traveller from this chat? Their profile stays in 👤 Profiles.')) act('/travellers/unlink',{lead_id:curId(),profile_id:id},'Removed from this chat'); },
    saveCapture:id=>{ const v=document.getElementById('tvCap'+id)?.value; act('/travellers/capture',{id,profile_id:v==='new'?'new':Number(v)},'✓ Saved to the traveller'); },
    dismissCapture:id=>act('/travellers/capture',{id,dismiss:true},'Ignored'),
    decide:(id,action)=>{ const sel=document.getElementById('tvSug'+id); act('/travellers/suggestion',{id,action,...(sel?{profile_id:Number(sel.value)}:{})},action==='accept'?'✓ Saved':'Dismissed'); },
    scan:async btn=>{ btn.disabled=true; btn.textContent='🔎 Reading…'; await act('/travellers/scan',{lead_id:curId()},d=>d.read?`Read ${d.read} document${d.read===1?'':'s'}`:'No new documents in this chat'); },
    chase:async btn=>{
      btn.disabled=true;
      const d=await act('/travellers/chase',{lead_ids:[Number(curId())]});
      const r=d?.results?.[0];
      if(!r) return;
      if(r.status==='sent') say('📨 Sent — the customer was asked for the missing documents');
      else if(r.status==='window_closed'){ if(confirm('The 24-hour WhatsApp window is closed, so only a template can be sent from here. Open the message in WhatsApp instead?')&&r.wa_link) window.open(r.wa_link,'_blank'); }
      else if(r.status==='nothing_missing') say('Nothing is missing');
      else say('Could not send — try again');
    },
    addForm:()=>{
      const f=document.getElementById('tvForm'); if(!f) return;
      f.innerHTML=`<form class="tv-card" onsubmit="event.preventDefault();TravellersChat.add(this)"><b>New traveller</b>
        <div class="tv-row"><input name="first_name" placeholder="First name" required><input name="last_name" placeholder="Last name"></div>
        <div class="tv-row"><select name="relation">${relOpts('')}</select><input name="date_of_birth" type="date" title="Date of birth"></div>
        <div class="tv-row"><button class="tv-btn pri">Add</button><button type="button" class="tv-btn" onclick="this.closest('form').remove()">Cancel</button></div></form>`;
      f.querySelector('input').focus();
    },
    add:async form=>{ const v=Object.fromEntries(new FormData(form)); form.remove(); await act('/travellers/add',{lead_id:Number(curId()),...v},'✓ Traveller added'); },
    linkForm:()=>{
      const f=document.getElementById('tvForm'); if(!f) return;
      f.innerHTML=`<form class="tv-card" onsubmit="event.preventDefault()"><b>Link a profile</b><div class="tv-row"><input id="tvQ" placeholder="Name or phone" oninput="TravellersChat.search(this.value)"><select id="tvLinkRel">${relOpts('')}</select></div>
        <div id="tvHits" class="tv-sub" style="margin:6px 0 0">Type at least 2 letters</div><div class="tv-row"><button type="button" class="tv-btn" onclick="this.closest('form').remove()">Cancel</button></div></form>`;
      document.getElementById('tvQ').focus();
    },
    search:async q=>{
      clearTimeout(window.TravellersChat._t);
      window.TravellersChat._t=setTimeout(async()=>{
        const out=document.getElementById('tvHits'); if(!out) return;
        if(String(q).trim().length<2){ out.textContent='Type at least 2 letters'; return; }
        try{ const d=await call('/travellers/search?q='+encodeURIComponent(q)); out.innerHTML=(d.profiles||[]).map(p=>`<div class="tv-row" style="margin:3px 0"><span style="flex:1">${e(p.name)}${p.date_of_birth?' · '+e(p.date_of_birth):''}${p.phone?' · '+e(p.phone):''}</span><button type="button" class="tv-btn" onclick="TravellersChat.link(${p.id})">Link</button></div>`).join('')||'No profiles found'; }
        catch(err){ out.textContent=err.message; }
      },250);
    },
    link:async id=>{ const rel=document.getElementById('tvLinkRel')?.value||''; document.getElementById('tvForm').innerHTML=''; await act('/travellers/link',{lead_id:Number(curId()),profile_id:id,relation:rel},'✓ Linked to this chat'); },
  };
})();
