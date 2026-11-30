/* Healthcare → 🔁 Follow-ups, 📣 Campaigns and 🛍️ Shop tabs (healthcare.html).
   Uses healthcare.html's globals: api, $, esc, modal, departments, doctors, services, clientId, API.
   Backend: cloudflare-worker/healthcare-recall.js (/healthcare/recall*, /healthcare/campaigns*) and the
   existing Ecommerce routes (/ecom/products, /ecom/orders). */
(function(){
  'use strict';
  const EMBED=new URLSearchParams(location.search).get('embed')==='1';
  const ECOM=new URLSearchParams(location.search).get('ecom')==='1';
  let recallSettings=null, recalls=[], recallMeta={}, campaigns=[];
  const today=()=>new Date().toISOString().slice(0,10);
  const addDays=(ymd,n)=>{ const t=Date.parse(ymd+'T00:00:00Z'); return Number.isFinite(t)?new Date(t+n*864e5).toISOString().slice(0,10):''; };
  const fmt=d=>{ const t=Date.parse(String(d||'')+'T00:00:00Z'); return Number.isFinite(t)?new Date(t).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}):'—'; };
  const RC_BADGE={scheduled:'warn',sending:'warn',sent:'ok',skipped:'gray',failed:'danger',cancelled:'gray'};
  const CP_BADGE={draft:'gray',sending:'warn',sent:'ok',stopped:'danger'};
  function toast(msg){ let t=$('hgToast'); if(!t){ t=document.createElement('div'); t.id='hgToast'; t.style.cssText='position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:#0b2b30;color:#fff;padding:10px 16px;border-radius:10px;font-weight:600;z-index:99;max-width:90vw'; document.body.appendChild(t); } t.textContent=msg; t.style.display='block'; clearTimeout(t._h); t._h=setTimeout(()=>t.style.display='none',3200); }
  function goParent(page,sub){
    if(EMBED&&window.parent!==window){ window.parent.postMessage({source:'lv-healthcare',type:'navigate',page,sub:sub||''},location.origin); return; }
    location.href=`dashboard.html#${page}`;
  }
  window.hgGoParent=goParent;

  // ── Modals ────────────────────────────────────────────────────────────────────────────
  function buildModals(){
    const opts=(list,label,empty)=>`<option value="0">${empty}</option>`+list.map(x=>`<option value="${x.id}">${esc(x[label])}</option>`).join('');
    $('modals').insertAdjacentHTML('beforeend',
      `<div class="modal-bg" id="recallModal"><div class="modal"><h2>Edit follow-up</h2><input type="hidden" id="rcId">
        <p class="hint" id="rcInfo"></p>
        <div class="form-grid"><div class="field"><label>Send on</label><input class="input" type="date" id="rcDue"></div>
        <div class="field"><label>Quick pick (days after visit)</label><div class="actions">${[30,40,60,90].map(n=>`<button class="btn sm sec" type="button" onclick="hgRecallQuick(${n})">${n} days</button>`).join('')}</div></div>
        <div class="field full"><label>Message (blank = the default message from Settings)</label><textarea class="input" id="rcMessage" rows="3"></textarea></div></div>
        <p class="hint">Used only when no WhatsApp template is set. Placeholders: {name} {service} {doctor} {visit_date} {days} {clinic}</p>
        <div class="modal-actions"><button class="btn sec" onclick="modal('recallModal',false)">Cancel</button><button class="btn" onclick="hgSaveRecall()">Save</button></div></div></div>`+
      `<div class="modal-bg" id="campaignModal"><div class="modal"><h2 id="cpTitle">Patient campaign</h2><input type="hidden" id="cpId">
        <div class="form-grid"><div class="field full"><label>Campaign name *</label><input class="input" id="cpName" placeholder="e.g. Karkidaka Chikitsa 2027"></div>
        <div class="field"><label>Department</label><select class="input" id="cpDept"></select></div>
        <div class="field"><label>Service</label><select class="input" id="cpService"></select></div>
        <div class="field"><label>Doctor</label><select class="input" id="cpDoctor"></select></div>
        <div class="field"><label>Which visits count</label><select class="input" id="cpStatus"><option value="completed">Completed visits only</option><option value="any">Any booked visit (not cancelled)</option></select></div>
        <div class="field"><label>Visited from</label><input class="input" type="date" id="cpFrom"></div>
        <div class="field"><label>Visited to</label><input class="input" type="date" id="cpTo"></div>
        <div class="field"><label>No visit for at least (days)</label><input class="input" type="number" min="0" id="cpNoVisit" placeholder="e.g. 90"></div>
        <div class="field"><label>&nbsp;</label><label class="toggle"><input type="checkbox" id="cpExclude" checked> Skip patients who already have an upcoming appointment</label></div>
        <div class="field full"><label>Message</label><textarea class="input" id="cpMessage" rows="4" placeholder="Hi {name}, ..."></textarea><p class="hint">Placeholders: {name} {last_service} {last_visit} {doctor} {clinic}. Plain messages only reach patients who wrote to you in the last 24 hours (a WhatsApp rule). For everyone else, add an approved template below.</p></div>
        <div class="field"><label>Approved WhatsApp template (recommended)</label><input class="input" id="cpTemplate" placeholder="e.g. hc_patient_offer"></div>
        <div class="field"><label>Template language</label><input class="input" id="cpLang" placeholder="en"></div>
        <div class="field"><label>Template body variables</label><select class="input" id="cpVars"><option value="0">None</option><option value="1">{{1}} patient name</option><option value="2">{{1}} name, {{2}} last service</option><option value="3">{{1}} name, {{2}} last service, {{3}} last visit date</option></select></div></div>
        <div class="card" style="margin:12px 0 0;padding:12px;background:var(--bg)"><div class="title-row" style="margin:0"><b id="cpCount">Audience: not checked yet</b><button class="btn sm sec" type="button" onclick="hgPreviewAudience()">Preview patients</button></div><div id="cpSample" class="hint"></div></div>
        <div class="modal-actions"><button class="btn sec" onclick="modal('campaignModal',false)">Cancel</button><button class="btn ghost" onclick="hgSaveCampaign(false)">Save draft</button><button class="btn" onclick="hgSaveCampaign(true)">Save &amp; send</button></div></div></div>`+
      `<div class="modal-bg" id="recipientsModal"><div class="modal"><h2 id="rpTitle">Recipients</h2><div class="table-wrap" style="max-height:60vh"><table><thead><tr><th>Patient</th><th>Last visit</th><th>Status</th></tr></thead><tbody id="rpRows"></tbody></table></div><div class="modal-actions"><button class="btn" onclick="modal('recipientsModal',false)">Close</button></div></div></div>`);
    ['recallModal','campaignModal','recipientsModal'].forEach(id=>{ const m=$(id); m.onclick=e=>{ if(e.target===m) modal(id,false); }; });
    window.hgFillCampaignSelects=()=>{ $('cpDept').innerHTML=opts(departments,'name','Any department'); $('cpService').innerHTML=opts(services,'name','Any service'); $('cpDoctor').innerHTML=opts(doctors,'name','Any doctor'); };
  }

  // ── Follow-ups ────────────────────────────────────────────────────────────────────────
  async function loadRecalls(){
    try{
      const st=$('rcFilter')?.value||'';
      const [s,r]=await Promise.all([recallSettings?Promise.resolve(recallSettings):api('/healthcare/recall-settings'), api('/healthcare/recalls'+(st?'?status='+st:''))]);
      recallSettings=s; recalls=r.list||[]; recallMeta=r;
      renderRecalls();
    }catch(e){ $('recallPage').innerHTML=`<div class="card"><div class="empty">${esc(e.message)}</div></div>`; }
  }
  window.hgLoadRecalls=loadRecalls;
  function renderRecalls(){
    const s=recallSettings||{}, c=recallMeta.counts||{}, st=$('rcFilter')?.value||'';
    $('recallPage').innerHTML=`
      <div class="stats">${[['Scheduled',c.scheduled||0],['Due in 7 days',recallMeta.due_this_week||0],['Sent',c.sent||0],['Skipped',c.skipped||0],['Failed',c.failed||0]].map(x=>`<div class="stat"><b>${x[1]}</b><span>${x[0]}</span></div>`).join('')}</div>
      <div class="card"><div class="title-row"><div class="title">Follow-up settings</div><span class="badge ${s.enabled?'ok':'gray'}">${s.enabled?'On':'Off'}</span></div>
        <p class="hint">When an appointment is marked <b>Completed</b>, one follow-up is scheduled for N days after the visit and sent on that day (never earlier), inside the send hours below. It is skipped if the patient has already booked another visit. Each service can set its own interval (Services → Edit → "Follow-up after").</p>
        <div class="form-grid">
          <div class="field"><label>Follow-ups</label><label class="toggle"><input type="checkbox" id="rsEnabled" ${s.enabled?'checked':''}> Send post-visit follow-ups</label></div>
          <div class="field"><label>Default: days after the visit</label><div class="actions"><input class="input" type="number" min="1" max="365" id="rsDays" value="${s.default_days||30}" style="max-width:100px">${[30,40,60].map(n=>`<button class="btn sm sec" type="button" onclick="$('rsDays').value=${n}">${n}</button>`).join('')}</div></div>
          <div class="field"><label>Send between (clinic time)</label><div class="actions"><input class="input" type="number" min="0" max="23" id="rsStart" value="${s.send_start??9}" style="max-width:80px"> to <input class="input" type="number" min="1" max="24" id="rsEnd" value="${s.send_end??20}" style="max-width:80px"> h</div></div>
          <div class="field"><label>Approved WhatsApp template (recommended)</label><input class="input" id="rsTemplate" value="${esc(s.template_name||'')}" placeholder="e.g. hc_followup_review"></div>
          <div class="field"><label>Template language</label><input class="input" id="rsLang" value="${esc(s.template_language||'en')}"></div>
          <div class="field"><label>Template body variables</label><select class="input" id="rsVars">${['None','{{1}} patient name','{{1}} name, {{2}} service','{{1}} name, {{2}} service, {{3}} doctor','{{1}} name, {{2}} service, {{3}} doctor, {{4}} visit date'].map((l,i)=>`<option value="${i}" ${+s.template_vars===i?'selected':''}>${l}</option>`).join('')}</select></div>
          <div class="field full"><label>Message when no template is set</label><textarea class="input" id="rsMessage" rows="3">${esc(s.message||'')}</textarea><p class="hint">Placeholders: {name} {service} {doctor} {visit_date} {days} {clinic}. WhatsApp only delivers plain messages within 24 hours of the patient's last message, so a follow-up after 30–40 days needs an approved template to reach the patient.</p></div>
        </div>
        <div class="modal-actions" style="justify-content:space-between;flex-wrap:wrap"><div class="actions"><button class="btn ghost" onclick="hgBackfill()">Schedule for visits completed in the last 60 days</button></div><button class="btn" onclick="hgSaveRecallSettings()">Save follow-up settings</button></div>
        ${s.enabled&&!s.template_name?'<div class="notice" style="margin-top:10px">⚠️ No approved template set. Follow-ups will only reach patients who messaged in the last 24 hours.</div>':''}
      </div>
      <div class="card"><div class="title-row"><div class="title">Follow-up list</div><div class="actions"><select class="input" id="rcFilter" onchange="hgLoadRecalls()">${['','scheduled','sent','skipped','failed','cancelled'].map(v=>`<option value="${v}" ${v===st?'selected':''}>${v?v[0].toUpperCase()+v.slice(1):'All'}</option>`).join('')}</select><button class="btn sm sec" onclick="hgLoadRecalls()">Refresh</button></div></div>
        <div class="table-wrap"><table><thead><tr><th>Send on</th><th>Patient</th><th>Visit</th><th>Service · Doctor</th><th>Status</th><th>Actions</th></tr></thead><tbody>${recalls.length?recalls.map(r=>`<tr class="${r.status==='scheduled'&&r.due_date<=today()?'today':''}">
          <td><b>${fmt(r.due_date)}</b><div class="hint">${r.days} days after visit</div></td>
          <td><b>${esc(r.patient_name||'—')}</b><div class="hint">${esc(r.patient_phone)}</div></td>
          <td>${fmt(r.visit_date)}</td>
          <td>${esc(r.service_name||'—')}<div class="hint">${esc(r.doctor_name||'')}</div></td>
          <td><span class="badge ${RC_BADGE[r.status]||'gray'}">${esc(r.status)}</span>${r.last_error?`<div class="hint" style="color:var(--bad)">${esc(r.last_error)}</div>`:''}${r.sent_at?`<div class="hint">${esc(new Date(r.sent_at).toLocaleString())}</div>`:''}</td>
          <td><div class="row-actions">${['scheduled','skipped','failed'].includes(r.status)?`<button class="btn sm sec" onclick="hgEditRecall(${r.id})">Edit</button><button class="btn sm" onclick="hgSendRecall(${r.id})">Send now</button>`:''}${r.status==='scheduled'?`<button class="btn sm ghost" onclick="hgRecallStatus(${r.id},'skipped')">Skip</button>`:''}${r.status==='skipped'?`<button class="btn sm ghost" onclick="hgRecallStatus(${r.id},'scheduled')">Restore</button>`:''}</div></td></tr>`).join('')
          :`<tr><td colspan="6" class="empty">${s.enabled?'No follow-ups yet. Mark an appointment Completed and its follow-up appears here.':'Switch follow-ups on above, then mark appointments Completed.'}</td></tr>`}</tbody></table></div></div>`;
  }
  window.hgSaveRecallSettings=async()=>{
    try{
      recallSettings=await api('/healthcare/recall-settings',{method:'PATCH',body:JSON.stringify({enabled:$('rsEnabled').checked,default_days:+$('rsDays').value||30,send_start:+$('rsStart').value,send_end:+$('rsEnd').value,
        template_name:$('rsTemplate').value.trim(),template_language:$('rsLang').value.trim()||'en',template_vars:+$('rsVars').value,message:$('rsMessage').value.trim()})});
      toast('✓ Follow-up settings saved'); await loadRecalls();
    }catch(e){ alert(e.message); }
  };
  window.hgBackfill=async()=>{
    if(!confirm('Schedule follow-ups for appointments completed in the last 60 days? Follow-ups whose date has already passed are moved to today.')) return;
    try{ const r=await api('/healthcare/recalls/backfill',{method:'POST',body:JSON.stringify({days_back:60})}); toast(`✓ ${r.created} scheduled${r.moved_to_today?`, ${r.moved_to_today} due today`:''}`); await loadRecalls(); }catch(e){ alert(e.message); }
  };
  window.hgEditRecall=id=>{
    const r=recalls.find(x=>+x.id===+id); if(!r) return;
    $('rcId').value=r.id; $('rcDue').value=r.due_date; $('rcMessage').value=r.message||'';
    $('rcInfo').textContent=`${r.patient_name||r.patient_phone} · visit ${fmt(r.visit_date)}${r.service_name?' · '+r.service_name:''}`;
    $('rcDue').dataset.visit=r.visit_date; modal('recallModal');
  };
  window.hgRecallQuick=n=>{ $('rcDue').value=addDays($('rcDue').dataset.visit,n); };
  window.hgSaveRecall=async()=>{
    try{ await api('/healthcare/recalls',{method:'PATCH',body:JSON.stringify({id:+$('rcId').value,due_date:$('rcDue').value,message:$('rcMessage').value})}); modal('recallModal',false); toast('✓ Follow-up updated'); await loadRecalls(); }catch(e){ alert(e.message); }
  };
  window.hgRecallStatus=async(id,status)=>{ try{ await api('/healthcare/recalls',{method:'PATCH',body:JSON.stringify({id,status})}); await loadRecalls(); }catch(e){ alert(e.message); } };
  window.hgSendRecall=async id=>{
    if(!confirm('Send this follow-up now?')) return;
    try{ await api('/healthcare/recalls/send',{method:'POST',body:JSON.stringify({id})}); toast('✓ Follow-up sent'); }catch(e){ alert('Not sent: '+e.message); }
    await loadRecalls();
  };

  // ── Campaigns ─────────────────────────────────────────────────────────────────────────
  async function loadCampaigns(){
    try{ campaigns=(await api('/healthcare/campaigns')).list||[]; renderCampaigns(); }
    catch(e){ $('campaignPage').innerHTML=`<div class="card"><div class="empty">${esc(e.message)}</div></div>`; }
  }
  window.hgLoadCampaigns=loadCampaigns;
  function filterSummary(f={}){
    const n=(list,id)=>list.find(x=>+x.id===+id)?.name;
    const parts=[f.department_id&&n(departments,f.department_id),f.service_id&&n(services,f.service_id),f.doctor_id&&n(doctors,f.doctor_id),
      f.visited_from&&'from '+fmt(f.visited_from),f.visited_to&&'to '+fmt(f.visited_to),f.no_visit_days&&`no visit for ${f.no_visit_days}+ days`].filter(Boolean);
    return parts.length?parts.join(' · '):'All patients';
  }
  function renderCampaigns(){
    $('campaignPage').innerHTML=`<div class="card"><div class="title-row"><div class="title">Patient campaigns</div><div class="actions">${EMBED?'<button class="btn ghost sm" onclick="hgGoParent(\'broadcast\')">Open lead Campaigns →</button>':''}<button class="btn" onclick="hgOpenCampaign()">+ New campaign</button></div></div>
      <p class="hint">Send a WhatsApp message to patients picked from your appointment history: by department, service or doctor, by visit dates, or patients who have not visited for a while. Each phone gets the message once per campaign.</p>
      <div class="table-wrap"><table><thead><tr><th>Campaign</th><th>Patients</th><th>Sent</th><th>Status</th><th>Actions</th></tr></thead><tbody>${campaigns.length?campaigns.map(c=>`<tr>
        <td><b>${esc(c.name)}</b><div class="hint">${esc(filterSummary(c.filters))}${c.template_name?' · template '+esc(c.template_name):''}</div></td>
        <td>${c.status==='draft'?'—':c.audience_count}</td>
        <td>${c.status==='draft'?'—':`${c.sent_count}${c.failed_count?` <span class="hint" style="color:var(--bad)">· ${c.failed_count} failed</span>`:''}`}</td>
        <td><span class="badge ${CP_BADGE[c.status]||'gray'}">${esc(c.status)}</span>${c.sent_at?`<div class="hint">${esc(new Date(c.sent_at).toLocaleString())}</div>`:''}</td>
        <td><div class="row-actions">${c.status==='draft'?`<button class="btn sm sec" onclick="hgOpenCampaign(${c.id})">Edit</button><button class="btn sm" onclick="hgSendCampaign(${c.id})">Send</button>`:`<button class="btn sm sec" onclick="hgRecipients(${c.id})">Recipients</button><button class="btn sm ghost" onclick="hgOpenCampaign(${c.id},true)">Duplicate</button>`}${c.status==='sending'?`<button class="btn sm danger" onclick="hgStopCampaign(${c.id})">Stop</button>`:`<button class="btn sm danger" onclick="hgDeleteCampaign(${c.id})">Delete</button>`}</div></td></tr>`).join('')
        :'<tr><td colspan="5" class="empty">No campaigns yet.</td></tr>'}</tbody></table></div></div>`;
  }
  function campaignForm(){
    const v=id=>$(id).value;
    return {name:v('cpName').trim(),message:v('cpMessage').trim(),template_name:v('cpTemplate').trim(),template_language:v('cpLang').trim()||'en',template_vars:+v('cpVars'),
      filters:{department_id:+v('cpDept'),service_id:+v('cpService'),doctor_id:+v('cpDoctor'),status:v('cpStatus'),visited_from:v('cpFrom'),visited_to:v('cpTo'),no_visit_days:+v('cpNoVisit')||0,exclude_upcoming:$('cpExclude').checked}};
  }
  window.hgOpenCampaign=(id,duplicate=false)=>{
    window.hgFillCampaignSelects();
    const c=campaigns.find(x=>+x.id===+id)||{}, f=c.filters||{};
    $('cpId').value=duplicate?'':(c.id||''); $('cpTitle').textContent=duplicate?'Duplicate campaign':c.id?'Edit campaign':'New patient campaign';
    $('cpName').value=c.name?(duplicate?c.name+' (copy)':c.name):''; $('cpMessage').value=c.message||''; $('cpTemplate').value=c.template_name||''; $('cpLang').value=c.template_language||'en'; $('cpVars').value=String(c.template_vars??1);
    $('cpDept').value=String(f.department_id||0); $('cpService').value=String(f.service_id||0); $('cpDoctor').value=String(f.doctor_id||0); $('cpStatus').value=f.status||'completed';
    $('cpFrom').value=f.visited_from||''; $('cpTo').value=f.visited_to||''; $('cpNoVisit').value=f.no_visit_days||''; $('cpExclude').checked=f.exclude_upcoming!==false;
    $('cpCount').textContent='Audience: not checked yet'; $('cpSample').innerHTML='';
    modal('campaignModal');
  };
  window.hgPreviewAudience=async()=>{
    try{
      const r=await api('/healthcare/campaigns/preview',{method:'POST',body:JSON.stringify({filters:campaignForm().filters})});
      $('cpCount').textContent=`Audience: ${r.count} patient${r.count===1?'':'s'}`;
      $('cpSample').innerHTML=r.sample.length?r.sample.slice(0,8).map(x=>`${esc(x.name||'+'+x.phone)} · last visit ${fmt(x.last_visit)}${x.last_service?' · '+esc(x.last_service):''}`).join('<br>')+(r.count>8?`<br>…and ${r.count-8} more`:''):'No patients match these filters.';
    }catch(e){ alert(e.message); }
  };
  window.hgSaveCampaign=async send=>{
    const b=campaignForm(), id=+$('cpId').value;
    if(!b.name) return alert('Campaign name is required');
    if(!b.message&&!b.template_name) return alert('Add a message or an approved template name');
    try{
      const saved=await api('/healthcare/campaigns',{method:id?'PATCH':'POST',body:JSON.stringify(id?{...b,id}:b)});
      modal('campaignModal',false);
      if(send) await window.hgSendCampaign(saved.id||id); else { toast('✓ Draft saved'); await loadCampaigns(); }
    }catch(e){ alert(e.message); }
  };
  window.hgSendCampaign=async id=>{
    try{
      const pv=await api('/healthcare/campaigns/preview',{method:'POST',body:JSON.stringify({filters:(campaigns.find(x=>+x.id===+id)||{}).filters||campaignForm().filters})});
      if(!confirm(`Send this campaign to ${pv.count} patient${pv.count===1?'':'s'} now?`)) { await loadCampaigns(); return; }
      const r=await api('/healthcare/campaigns/send',{method:'POST',body:JSON.stringify({id})});
      toast(`✓ Sending to ${r.audience} patients${r.left?` (${r.left} more go out over the next few minutes)`:''}`);
    }catch(e){ alert(e.message); }
    await loadCampaigns();
  };
  window.hgStopCampaign=async id=>{ if(!confirm('Stop sending? Patients not reached yet will not get it.')) return; try{ await api('/healthcare/campaigns',{method:'PATCH',body:JSON.stringify({id,action:'stop'})}); }catch(e){ alert(e.message); } await loadCampaigns(); };
  window.hgDeleteCampaign=async id=>{ if(!confirm('Delete this campaign?')) return; try{ await api('/healthcare/campaigns',{method:'DELETE',body:JSON.stringify({id})}); }catch(e){ alert(e.message); } await loadCampaigns(); };
  window.hgRecipients=async id=>{
    const c=campaigns.find(x=>+x.id===+id); $('rpTitle').textContent='Recipients · '+(c?.name||'');
    $('rpRows').innerHTML='<tr><td colspan="3" class="empty">Loading…</td></tr>'; modal('recipientsModal');
    try{ const r=await api('/healthcare/campaigns/recipients?id='+id); $('rpRows').innerHTML=(r.list||[]).map(x=>`<tr><td><b>${esc(x.name||'—')}</b><div class="hint">+${esc(x.phone)}</div></td><td>${fmt(x.last_visit)}<div class="hint">${esc(x.last_service||'')}</div></td><td><span class="badge ${x.status==='sent'?'ok':x.status==='failed'?'danger':'gray'}">${esc(x.status)}</span>${x.error?`<div class="hint" style="color:var(--bad)">${esc(x.error)}</div>`:''}</td></tr>`).join('')||'<tr><td colspan="3" class="empty">No recipients.</td></tr>'; }
    catch(e){ $('rpRows').innerHTML=`<tr><td colspan="3" class="empty">${esc(e.message)}</td></tr>`; }
  };

  // ── Shop (shown only when the E-commerce module is switched on for this account) ──────
  async function loadShop(){
    const el=$('shopPage'); el.innerHTML='<div class="card"><div class="empty">Loading…</div></div>';
    try{
      const get=k=>fetch(`${API}/ecom/${k}?client_id=${encodeURIComponent(clientId)}&limit=200${k==='orders'?'&sort=-order_date':''}`).then(r=>r.json()).then(d=>d.list||[]).catch(()=>[]);
      const [products,orders]=await Promise.all([get('products'),get('orders')]);
      const active=products.filter(p=>!p.status||/active|published|in.?stock/i.test(p.status)).length;
      const since=addDays(today(),-30), recent=orders.filter(o=>String(o.order_date||o.CreatedAt||'').slice(0,10)>=since);
      const open=orders.filter(o=>!/deliver|complete|cancel|refund/i.test(String(o.status||o.order_status||''))).length;
      const btn=(label,sub,cls='btn')=>`<button class="${cls}" onclick="hgGoParent('ecommerce','${sub}')">${label}</button>`;
      el.innerHTML=`<div class="stats">${[['Products',products.length],['Active products',active],['Orders (30 days)',recent.length],['Open orders',open]].map(x=>`<div class="stat"><b>${x[1]}</b><span>${x[0]}</span></div>`).join('')}</div>
        <div class="card"><div class="title-row"><div class="title">Pharmacy &amp; products</div><div class="actions">${btn('+ Add product','products','btn sec')}${btn('Manage products','products')}</div></div>
          <p class="hint">Ayurveda medicines, oils and wellness products from the E-commerce module. Patients can order on WhatsApp; orders show here and in E-commerce → Orders.</p>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px">${products.slice(0,12).map(p=>`<div class="list-card" style="cursor:default;margin:0">${p.image_url?`<img src="${esc(p.image_url)}" alt="" loading="lazy" style="width:100%;height:110px;object-fit:cover;border-radius:8px;margin-bottom:8px">`:''}<b>${esc(p.name||p.title||'Product')}</b><div class="hint">${p.price?esc(p.price):''}${p.category?' · '+esc(p.category):''}${p.stock!==undefined&&p.stock!==null&&p.stock!==''?' · stock '+esc(p.stock):''}</div></div>`).join('')||'<div class="empty">No products yet.</div>'}</div></div>
        <div class="card"><div class="title-row"><div class="title">Latest orders</div>${btn('Manage orders','orders')}</div>
          <div class="table-wrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th></tr></thead><tbody>${orders.slice(0,15).map(o=>`<tr><td>${fmt(String(o.order_date||o.CreatedAt||'').slice(0,10))}</td><td><b>${esc(o.customer_name||'—')}</b><div class="hint">${esc(o.customer_phone||'')}</div></td><td class="hint">${esc(String(o.items||'').slice(0,80))}</td><td>${esc(o.total||'—')}</td><td><span class="badge">${esc(o.status||o.order_status||'new')}</span></td></tr>`).join('')||'<tr><td colspan="5" class="empty">No orders yet.</td></tr>'}</tbody></table></div></div>`;
    }catch(e){ el.innerHTML=`<div class="card"><div class="empty">${esc(e.message)}</div></div>`; }
  }

  // ── Wiring ────────────────────────────────────────────────────────────────────────────
  buildModals();
  if(ECOM&&$('tabShop')) $('tabShop').style.display='';
  const loaders={followups:loadRecalls, campaigns:loadCampaigns, shop:loadShop};
  document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click',()=>loaders[b.dataset.page]?.()));
  // Campaigns being sent update every 30 s while their tab is open.
  setInterval(()=>{ const p=document.querySelector('.tab.active')?.dataset.page; if(p==='campaigns'&&campaigns.some(c=>c.status==='sending')) loadCampaigns(); },30000);
})();
