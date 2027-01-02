// 🧩 Campaign builder UI (cloudflare-worker/followup-v3-builder.js, /followups/v3/builder/*).
// Hand-built drip campaigns tied to pipeline stages, inside Follow-up V3. One editor, two layouts over
// the same JSON: a vertical list on phones (tap "+" between steps, tap a step to edit it in a bottom
// sheet) and a canvas on desktop (branches side by side, zoom, editor panel on the right). Plus a stage
// map (every pipeline stage with its campaign), enrolments (who is where, pause / resume / remove /
// move to a step / add leads) and stats per step.
//   CampaignBuilderUI.renderPane(el, workerBase, token)
//   CampaignBuilderUI.renderPane(el, workerBase, token, {seqId})  opens straight into one campaign
//   CampaignBuilderUI.leadPanel(el, workerBase, token, leadId, {onOpen(seqId)})   a lead's campaigns + "add to campaign"
//   CampaignBuilderUI.back()   phone Back: closes an open sheet, or leaves the editor; false when there's nothing to close
(function(){
  'use strict';
  const esc=s=>String(s??'').replace(/[&<>"']/g, c=>({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const lsGet=k=>{ try { return localStorage.getItem(k)||''; } catch { return ''; } };
  const lsSet=(k,v)=>{ try { localStorage.setItem(k,v); } catch {} };
  const S={base:'', token:'', el:null, list:null, templates:null, seq:null, saved:null, dirty:false, view:'list', tab:'build', layout:'auto', zoom:1,
    selected:null, stats:null, check:null, versions:[], timeline:{}, enr:null, enrFilter:'active', enrSel:new Set(), busy:false, msg:null};
  const TYPES={
    wait:{icon:'⏱', name:'Wait', help:'Pause before the next step'},
    template:{icon:'💬', name:'WhatsApp template', help:'Approved template — reaches anyone, any time'},
    session:{icon:'✍️', name:'Chat message', help:'Free text — only within 24h of their last message'},
    branch:{icon:'🔀', name:'If / else', help:'Replied? Read it? A lead field?'},
    split:{icon:'🅰️', name:'A/B split', help:'Send half the leads down another path'},
    move_stage:{icon:'➡️', name:'Move to stage', help:'Ends this campaign — the next stage\'s campaign takes over'},
    assign:{icon:'👤', name:'Assign to', help:'Give the lead to a team member'},
    notify:{icon:'🔔', name:'Notify team', help:'E-mail a note to you or a team member'},
    end:{icon:'⏹', name:'End', help:'Stop the campaign here'},
  };
  const STATUS={draft:['Draft', '#F3F4F6', '#374151'], published:['Live', '#DCFCE7', '#166534'], paused:['Paused', '#FEF3C7', '#92400E'], archived:['Archived', '#F3F4F6', '#6B7280']};
  const ENR_STATUS={active:'Running', paused:'Paused', completed:'Finished', exited:'Left'};
  const COND={replied:'They replied (any message or button tap)', read:'They read the last campaign message', field:'A lead field…'};
  const OPS={contains:'contains', not_contains:'doesn\'t contain', equals:'is', not_equals:'is not', is_empty:'is empty', not_empty:'is not empty'};

  // ── API ──────────────────────────────────────────────────────────────────────────────────────────
  async function api(path, body){
    const r=await fetch(`${S.base}/followups/v3/builder${path}`, body?{method:'POST', headers:{Authorization:'Bearer '+S.token, 'Content-Type':'application/json'}, body:JSON.stringify(body)}
      :{headers:{Authorization:'Bearer '+S.token}});
    const d=await r.json().catch(()=>({}));
    if(!r.ok){ const e=new Error(d.error||('HTTP '+r.status)); e.data=d; throw e; }
    return d;
  }
  // Follow-up V3's own routes (My templates: write, submit, check status).
  async function apiV3(path, body){
    const r=await fetch(`${S.base}/followups/v3${path}`, body?{method:'POST', headers:{Authorization:'Bearer '+S.token, 'Content-Type':'application/json'}, body:JSON.stringify(body)}
      :{headers:{Authorization:'Bearer '+S.token}});
    const d=await r.json().catch(()=>({}));
    if(!r.ok){ const e=new Error(d.error||('HTTP '+r.status)); e.data=d; throw e; }
    return d;
  }
  const reloadTemplates=async()=>{ S.templates=(await api('/templates').catch(()=>({templates:S.templates||[]}))).templates||[]; };
  // A new WhatsApp template written inside a step: the variables a {{n}} can stand for, and sample values for the preview.
  const TPL_VARS=[['name', 'Customer name', 'Asha'], ['business', 'Business name', 'your business'], ['interest', 'What they asked about', 'the Kashmir trip']];
  const tplPreview=d=>String(d.body||'').replace(/\{\{\s*(\d+)\s*\}\}/g, (m, i)=>{ const k=d.params[Number(i)-1]; return (TPL_VARS.find(v=>v[0]===k)||[,, m])[2]; });
  function tplFormHtml(id){
    const d=S.tplDraft;
    return `<div class="cb-tplnew">
      <div class="cb-row" style="justify-content:space-between"><b>✍️ New WhatsApp template</b><button class="btn btn-ghost" data-act="tplcancel" data-id="${id}">Cancel</button></div>
      <label class="cb-l">Template name</label><input type="text" data-td="label" value="${esc(d.label)}" placeholder="e.g. Kashmir follow-up day 4" maxlength="60">
      <label class="cb-l">Message</label><textarea rows="5" maxlength="1024" data-td="body" placeholder="Hi {{1}}, …">${esc(d.body)}</textarea>
      <div class="cb-row" style="flex-wrap:wrap">${TPL_VARS.map(([k, l])=>`<button class="btn btn-ghost" data-act="tplvar" data-id="${id}" data-v="${k}">+ ${esc(l)}</button>`).join('')}</div>
      <div class="cb-help">Each button adds a {{1}}, {{2}}… that is filled in for every lead. WhatsApp rejects a message that starts or ends with one.</div>
      <div class="cb-prev" data-cb-tplprev>${esc(tplPreview(d)||'Your message preview')}</div>
      <div class="cb-row"><div style="flex:1"><label class="cb-l">Type</label><select data-td="category"><option value="MARKETING" ${d.category==='MARKETING'?'selected':''}>Marketing (offers, follow-ups)</option><option value="UTILITY" ${d.category==='UTILITY'?'selected':''}>Utility (updates about their enquiry)</option></select></div>
        <div style="width:110px"><label class="cb-l">Language</label><input type="text" data-td="language" value="${esc(d.language)}" placeholder="en"></div></div>
      <div class="cb-row"><button class="btn btn-primary" data-act="tplsubmit" data-id="${id}">Send to WhatsApp for approval</button><span class="cb-help" data-cb-tplmsg></span></div>
      <div class="cb-help">WhatsApp usually reviews a template within minutes to a few hours. You can publish now: leads wait at this step until it is approved.</div>
    </div>`;
  }
  function tplStatusHtml(t, id){
    if(!t || t.status==='APPROVED' || !t.status) return '';
    if(t.status==='PENDING') return `<div class="cb-tplst wait">⏳ Waiting for WhatsApp approval — leads wait at this step until it is approved. <button class="btn btn-ghost" data-act="tplcheck" data-id="${id}">↻ Check status</button></div>`;
    return `<div class="cb-tplst bad">❌ WhatsApp ${t.status==='REJECTED'?'rejected':esc(String(t.status).toLowerCase())} this template${t.error?`: ${esc(t.error)}`:''}. Write a new one or pick another. <button class="btn btn-ghost" data-act="tplcheck" data-id="${id}">↻ Check status</button></div>`;
  }
  const isWide=()=>S.el && S.el.clientWidth>=900;
  const layout=()=>S.layout==='auto'?(isWide()?'canvas':'list'):S.layout;
  const when=iso=>{ const t=Date.parse(iso||''); if(!t) return ''; return new Date(t).toLocaleString([], {weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}); };
  const rel=iso=>{
    const t=Date.parse(iso||''); if(!t) return '';
    const diff=t-Date.now(), a=Math.abs(diff), m=Math.round(a/60000), h=Math.round(a/3600000), d=Math.round(a/86400000);
    const txt=m<1?'now':m<60?m+' min':h<48?h+'h':d+' days';
    return txt==='now'?'now':diff>0?'in '+txt:txt+' ago';
  };
  function toast(text, kind='success'){ S.msg={text, kind}; const box=S.el?.querySelector('[data-cb-msg]'); if(box){ box.innerHTML=msgHtml(); } }
  const msgHtml=()=>S.msg?`<div class="msg ${S.msg.kind==='error'?'error':S.msg.kind==='warn'?'warn':'success'}" style="margin:0 0 10px">${esc(S.msg.text)}</div>`:'';

  // ── Sequence helpers (mirror followup-v3-builder.js) ─────────────────────────────────────────────
  const kids=n=>n.type==='branch'?[['yes', n.yes||(n.yes=[])], ['no', n.no||(n.no=[])]]:n.type==='split'?[['a', n.a||(n.a=[])], ['b', n.b||(n.b=[])]]:[];
  function walk(list, fn){ (list||[]).forEach(n=>{ fn(n); kids(n).forEach(([, l])=>walk(l, fn)); }); }
  function locate(list, id, parent=null){
    for(let i=0; i<(list||[]).length; i++){
      const n=list[i]; if(n.id===id) return {node:n, list, index:i, parent};
      for(const [, l] of kids(n)){ const hit=locate(l, id, n); if(hit) return hit; }
    }
    return null;
  }
  function listAt(key){
    if(key==='root') return S.seq.nodes;
    const [id, side]=key.split('.');
    const n=locate(S.seq.nodes, id)?.node; if(!n) return null;
    return kids(n).find(([k])=>k===side)?.[1]||null;
  }
  function nextId(){ let m=0; walk(S.seq.nodes, n=>{ const x=/^n(\d+)$/.exec(n.id||''); if(x) m=Math.max(m, Number(x[1])); }); return 'n'+(m+1); }
  function count(){ let c=0; walk(S.seq.nodes, ()=>c++); return c; }
  function timeline(list){
    const out={};
    const run=(l, h)=>{ for(const n of l||[]){ if(n.type==='wait') h+=(Number(n.days)||0)*24+(Number(n.hours)||0); out[n.id]={hours:h, day:Math.floor(h/24)+1}; kids(n).forEach(([, k])=>run(k, h)); } return h; };
    run(list, 0); return out;
  }
  function nodeLabel(n){
    if(!n) return '';
    if(n.label) return n.label;
    if(n.type==='wait'){ const d=Number(n.days)||0, h=Number(n.hours)||0; return `Wait ${d?`${d} day${d===1?'':'s'}`:''}${d&&h?' ':''}${h?`${h}h`:''}`.trim(); }
    if(n.type==='template') return n.template_name||'Pick a template';
    if(n.type==='session') return n.ai?'AI writes the message':(String(n.message||'').slice(0, 60)||'Write the message');
    if(n.type==='move_stage') return `Move to ${stageLabel(n.stage)||'…'}`;
    if(n.type==='assign') return `Assign to ${n.email||'…'}`;
    if(n.type==='notify') return `Notify ${n.email||'the owner'}`;
    if(n.type==='branch') return n.condition?.type==='read'?'Did they read it?':n.condition?.type==='field'?`${n.condition.field||'Field'} ${OPS[n.condition.op]||''} ${n.condition.value||''}`.trim():'Did they reply?';
    if(n.type==='split') return `A/B split · ${n.percent_a??50}% / ${100-(n.percent_a??50)}%`;
    return 'End of campaign';
  }
  const stageLabel=id=>(S.list?.stages||[]).find(s=>s.id===id)?.label||id||'';
  const approved=name=>(S.templates||[]).find(t=>t.name===name);
  function defaults(type){
    const n={id:nextId(), type};
    if(type==='wait'){ n.days=1; n.hours=0; }
    if(type==='template'){ n.template_name=''; n.template_language='en'; }
    if(type==='session'){ n.message='Hi {name}, just checking in — any questions about {product}?'; n.ai=false; }
    if(type==='branch'){ n.condition={type:'replied'}; n.yes=[]; n.no=[]; }
    if(type==='split'){ n.percent_a=50; n.a=[]; n.b=[]; }
    if(type==='move_stage') n.stage='';
    if(type==='assign') n.email='';
    if(type==='notify'){ n.email=''; n.message='{name} is in the campaign and may need a call.'; }
    return n;
  }
  function markDirty(){ S.dirty=true; S.timeline=timeline(S.seq.nodes); const b=S.el?.querySelector('[data-cb-dirty]'); if(b) b.textContent='Unsaved changes'; }

  // ── Styles (once) ────────────────────────────────────────────────────────────────────────────────
  function css(){
    if(document.getElementById('cb-css')) return;
    const st=document.createElement('style'); st.id='cb-css';
    st.textContent=`
.cb{--cbg:var(--accent,#0E7C5A)}
.cb .cb-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.cb .cb-top h3{margin:0;font-size:16px;flex:1;min-width:160px}
.cb .cb-chip{display:inline-flex;align-items:center;gap:4px;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:700;white-space:nowrap}
.cb .cb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:12px}
.cb .cb-card{background:var(--card,#fff);border:1px solid var(--line,#E5E7EB);border-radius:12px;padding:14px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.cb .cb-card h4{margin:0 0 4px;font-size:14px;display:flex;gap:6px;align-items:center;justify-content:space-between}
.cb .cb-sub{font-size:12px;color:var(--muted,#6B7280)}
.cb .cb-kpis{display:flex;gap:14px;margin:10px 0;flex-wrap:wrap}
.cb .cb-kpis b{display:block;font-size:16px}
.cb .cb-kpis span{font-size:11px;color:var(--muted,#6B7280)}
.cb .cb-acts{display:flex;gap:6px;flex-wrap:wrap}
.cb .cb-flow{display:flex;gap:4px;flex-wrap:wrap;margin:6px 0}
.cb .cb-flow span{font-size:11px;background:var(--accent-soft,#E2F5EC);color:var(--accent-ink,#0A5C43);border-radius:6px;padding:2px 6px}
.cb .cb-tabs{display:flex;gap:4px;border-bottom:1px solid var(--line,#E5E7EB);margin:8px 0 12px;overflow-x:auto}
.cb .cb-tabs button{background:none;border:none;border-bottom:2px solid transparent;padding:8px 12px;font-weight:600;font-size:13px;color:var(--muted,#6B7280);cursor:pointer;white-space:nowrap}
.cb .cb-tabs button.on{color:var(--cbg);border-bottom-color:var(--cbg)}
.cb .cb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0}
.cb .cb-row select,.cb .cb-row input{width:auto;flex:1;min-width:110px}
.cb label.cb-l{display:block;font-size:12px;font-weight:600;margin:10px 0 4px}
.cb .cb-help{font-size:11.5px;color:var(--muted,#6B7280);margin-top:3px}
/* steps */
.cb .cb-steps{display:flex;flex-direction:column;align-items:center;padding:6px 0 30px}
.cb .cb-node{position:relative;width:100%;max-width:440px;background:var(--card,#fff);border:1px solid var(--line,#E5E7EB);border-radius:12px;box-shadow:0 2px 6px rgba(0,0,0,.06);cursor:pointer;overflow:hidden;text-align:left}
.cb .cb-node.sel{outline:2px solid var(--cbg)}
.cb .cb-node .cb-nh{display:flex;align-items:center;gap:8px;padding:8px 12px;color:#fff;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
.cb .cb-node .cb-nb{padding:10px 12px;font-size:13.5px;font-weight:600;word-break:break-word}
.cb .cb-node .cb-nb small{display:block;font-size:10.5px;font-weight:700;color:var(--muted,#6B7280);letter-spacing:.05em;text-transform:uppercase;margin-bottom:2px}
.cb .cb-node .cb-day{margin-left:auto;background:rgba(255,255,255,.22);border-radius:6px;padding:1px 6px;letter-spacing:0;text-transform:none;font-weight:700}
.cb .cb-node .cb-ns{display:flex;gap:8px;flex-wrap:wrap;padding:0 12px 9px;font-size:11px;color:var(--muted,#6B7280)}
.cb .cb-node .cb-warn{color:#B45309;font-weight:600}
.cb .cb-h-template,.cb .cb-h-session{background:#0B6B4C}
.cb .cb-h-branch,.cb .cb-h-split{background:#4F46E5}
.cb .cb-h-move_stage{background:#B45309}
.cb .cb-h-assign,.cb .cb-h-notify{background:#0369A1}
.cb .cb-h-end{background:#6B7280}
.cb .cb-h-start{background:#F59E0B}
.cb .cb-link{position:relative;width:2px;min-height:44px;background:var(--line,#D1D5DB);display:flex;align-items:center;justify-content:center}
.cb .cb-link .cb-plus{position:absolute;width:26px;height:26px;border-radius:50%;border:1.5px solid var(--cbg);background:var(--card,#fff);color:var(--cbg);font-weight:800;font-size:16px;line-height:22px;cursor:pointer;padding:0}
.cb .cb-wait{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line,#D1D5DB);background:var(--card,#fff);border-radius:999px;padding:6px 14px;font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#4B5563);cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.cb .cb-wait.sel{outline:2px solid var(--cbg)}
.cb .cb-fork{display:flex;gap:14px;width:100%;justify-content:center;align-items:flex-start}
.cb .cb-col{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;border:1px dashed var(--line,#D1D5DB);border-radius:12px;padding:8px 6px 4px;background:rgba(0,0,0,.015)}
.cb .cb-col>b{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#6B7280);margin-bottom:4px}
.cb .cb-list .cb-fork{flex-direction:column;align-items:stretch}
.cb .cb-list .cb-col{width:100%;box-sizing:border-box}
.cb .cb-empty{font-size:12px;color:var(--muted,#6B7280);padding:6px}
.cb .cb-canvas{position:relative;overflow:auto;border:1px solid var(--line,#E5E7EB);border-radius:12px;background:radial-gradient(circle,rgba(0,0,0,.08) 1px,transparent 1px) 0 0/18px 18px;min-height:420px;max-height:76vh}
.cb .cb-canvas .cb-zoom{transform-origin:top center;padding:20px}
.cb .cb-canvas .cb-node{max-width:300px;min-width:240px}
.cb .cb-canvas .cb-col{min-width:250px}
.cb .cb-zoombar{position:sticky;top:8px;float:right;margin:8px;display:flex;flex-direction:column;gap:4px;z-index:2}
.cb .cb-zoombar button{width:32px;height:32px;border-radius:8px;border:1px solid var(--line,#D1D5DB);background:var(--card,#fff);font-weight:800;cursor:pointer}
.cb .cb-split{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:12px;align-items:start}
.cb .cb-side{position:sticky;top:10px;max-height:80vh;overflow:auto}
.cb .cb-checks li{font-size:12.5px;margin:3px 0}
/* sheet (phone) */
.cb-sheet-bg{position:fixed;inset:0;background:rgba(0,0,0,.38);z-index:9998;display:flex;align-items:flex-end;justify-content:center}
.cb-sheet{background:var(--card,#fff);color:var(--ink,#111);width:100%;max-width:560px;max-height:88vh;overflow:auto;border-radius:16px 16px 0 0;padding:16px 16px 22px;box-shadow:0 -6px 30px rgba(0,0,0,.2)}
@media(min-width:900px){.cb-sheet-bg{align-items:center}.cb-sheet{border-radius:16px}}
.cb-sheet h4{margin:0 0 10px;font-size:15px;display:flex;justify-content:space-between;align-items:center}
.cb-sheet .cb-types{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.cb-sheet .cb-types button{text-align:left;border:1px solid var(--line,#E5E7EB);background:var(--card,#fff);border-radius:10px;padding:10px;cursor:pointer;font-size:13px;font-weight:700;color:inherit}
.cb-sheet .cb-types button small{display:block;font-weight:500;font-size:11px;color:var(--muted,#6B7280);margin-top:3px}
.cb-sheet label.cb-l{display:block;font-size:12px;font-weight:600;margin:10px 0 4px}
.cb-sheet input,.cb-sheet select,.cb-sheet textarea{width:100%;box-sizing:border-box}
.cb-sheet .cb-help{font-size:11.5px;color:var(--muted,#6B7280);margin-top:3px}
.cb .cb-tplnew{border:1px dashed #9CA3AF;border-radius:10px;padding:10px;margin-top:8px;background:#FAFAFA}
.cb .cb-tplst{font-size:12.5px;border-radius:8px;padding:8px 10px;margin-top:6px}.cb .cb-tplst.wait{background:#FEF3C7;color:#92400E}.cb .cb-tplst.bad{background:#FEE2E2;color:#991B1B}
.cb .cb-tplst .btn{padding:3px 8px;font-size:12px;margin-left:4px}
.cb-sheet .cb-prev{background:#E7F8E9;color:#111;border-radius:8px;padding:9px 11px;font-size:13px;white-space:pre-wrap;margin-top:6px}
.cb-sheet .cb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px}
/* enrolments */
.cb .cb-enr{width:100%;border-collapse:collapse;font-size:13px}
.cb .cb-enr td,.cb .cb-enr th{padding:8px;border-bottom:1px solid var(--line,#E5E7EB);text-align:left;vertical-align:top}
.cb .cb-enr th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted,#6B7280)}
.cb .cb-hist{font-size:11.5px;color:var(--muted,#6B7280);margin:4px 0 0;padding-left:16px}
@media(max-width:700px){.cb .cb-enr thead{display:none}.cb .cb-enr tr{display:block;border-bottom:1px solid var(--line,#E5E7EB);padding:6px 0}.cb .cb-enr td{display:block;border:none;padding:3px 4px}.cb .cb-split{grid-template-columns:1fr}.cb .cb-side{position:static;max-height:none}}
.cb .cb-foot{position:sticky;bottom:0;background:var(--card,#fff);border-top:1px solid var(--line,#E5E7EB);padding:10px;display:flex;gap:8px;justify-content:flex-end;z-index:3;margin:0 -2px}
@media(min-width:900px){.cb .cb-foot{display:none}}
@media(max-width:899px){.cb .cb-desk-acts{display:none!important}}
/* stage map */
.cb .cb-map{display:flex;gap:12px;overflow-x:auto;padding-bottom:8px}
.cb .cb-stage{flex:0 0 230px;background:rgba(0,0,0,.025);border:1px solid var(--line,#E5E7EB);border-radius:12px;padding:10px}
.cb .cb-stage>b{display:block;font-size:13px;margin-bottom:8px}
.cb .cb-mini{background:var(--card,#fff);border:1px solid var(--line,#E5E7EB);border-radius:10px;padding:8px;margin-bottom:8px;cursor:pointer;font-size:12.5px}
`;
    document.head.appendChild(st);
  }

  // ── Pane ─────────────────────────────────────────────────────────────────────────────────────────
  async function renderPane(el, base, token, opts={}){
    if(!el) return;
    css();
    S.el=el; S.base=base; S.token=token;
    el.classList.add('cb');
    if(!el.dataset.cbBound){ el.dataset.cbBound='1'; el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('input', onInput);
      window.addEventListener('resize', ()=>{ if(S.view==='editor' && S.tab==='build' && S.layout==='auto') renderEditor(); }); }
    if(opts.seqId) return openSeq(Number(opts.seqId));
    if(S.view==='editor' && S.seq) return renderEditor();
    await loadList();
  }
  // Phone Back button: an open sheet closes first, then the editor goes back to the list.
  function back(){
    if(document.getElementById('cbSheet')){ closeSheet(); return true; }
    if(S.view==='editor'){
      if(S.dirty && !confirm('Leave without saving your changes?')) return true;
      S.dirty=false; S.seq=null; S.msg=null; S.view='list'; loadList(); return true;
    }
    if(S.view==='map'){ S.view='list'; S.list?renderList():loadList(); return true; }
    return false;
  }
  async function loadList(){
    S.view=S.view==='map'?'map':'list';
    S.el.innerHTML='<div class="card"><div class="cb-sub">Loading campaigns…</div></div>';
    try{ S.list=await api(''); }
    catch(e){ S.el.innerHTML=`<div class="card"><div class="msg error">Couldn't load campaigns: ${esc(e.message)}</div></div>`; return; }
    if(!S.templates) api('/templates').then(r=>{ S.templates=r.templates||[]; }).catch(()=>{ S.templates=[]; });
    S.view==='map'?renderMap():renderList();
  }
  function topBar(title, extra=''){
    return `<div class="cb-top"><h3>${title}</h3>${extra}</div>`;
  }
  function v3Note(){
    return S.list?.v3_enabled?'':`<div class="msg warn" style="margin-bottom:12px">Campaigns run inside Follow-up V3, which is off. You can build and publish now — nothing is sent until you turn V3 on (Follow-ups → Settings).</div>`;
  }
  function flowChips(s){
    const tl=s.timeline||timeline(s.nodes||[]);
    const msgs=[]; walk(s.nodes||[], n=>{ if(n.type==='template'||n.type==='session') msgs.push(`Day ${tl[n.id]?.day||1}`); });
    return msgs.length?`<div class="cb-flow">${msgs.slice(0, 8).map(x=>`<span>${esc(x)}</span>`).join('')}${msgs.length>8?`<span>+${msgs.length-8}</span>`:''}</div>`:'';
  }
  const chip=st=>{ const [t, bg, fg]=STATUS[st]||STATUS.draft; return `<span class="cb-chip" style="background:${bg};color:${fg}">${t}</span>`; };
  function renderList(){
    const L=S.list, seqs=(L.sequences||[]).filter(s=>s.status!=='archived'), archived=(L.sequences||[]).filter(s=>s.status==='archived');
    S.el.innerHTML=`<div class="card">
      ${topBar('🧩 Campaigns', `<button class="btn btn-ghost" data-act="view" data-v="map">🗺 Stage map</button><button class="btn btn-ghost" data-act="import">⬆ Import</button><button class="btn btn-primary" data-act="new">+ New campaign</button>`)}
      <div class="cb-sub" style="margin:-4px 0 12px">Build your own drip for a pipeline stage: when a lead enters the stage, it gets your steps — waits, WhatsApp templates, chat messages, branches — until they reply, move on or finish. A lead in a campaign gets no other automatic follow-up at the same time.</div>
      ${v3Note()}
      <div data-cb-msg>${msgHtml()}</div>
      ${(L.overlaps||[]).map(o=>`<div class="msg warn" style="margin-bottom:8px">⚠️ ${esc(o.text)}</div>`).join('')}
      ${seqs.length?`<div class="cb-grid">${seqs.map((s, i)=>seqCard(s, i, seqs.length)).join('')}</div>`
        :`<div class="msg info">No campaigns yet. Start with <b>+ New campaign</b>, or pick a starter below.</div>`}
      <div style="margin-top:14px"><div class="cb-sub" style="font-weight:700;margin-bottom:6px">Starters</div><div class="cb-acts">
        <button class="btn btn-ghost" data-act="starter" data-k="after_contact">📞 After contacted (day 1 / 3 / 7 / 14)</button>
        <button class="btn btn-ghost" data-act="starter" data-k="no_reply">🤐 No reply → re-engage → move on</button>
        <button class="btn btn-ghost" data-act="starter" data-k="ab">🅰️ A/B test two templates</button>
      </div></div>
      ${archived.length?`<details style="margin-top:14px"><summary class="cb-sub" style="cursor:pointer">Archived (${archived.length})</summary><div class="cb-grid" style="margin-top:8px">${archived.map(s=>seqCard(s, -1, 0)).join('')}</div></details>`:''}
    </div>`;
  }
  function seqCard(s, i, n){
    const c=s.counts||{}, rr=s.sent?Math.round(s.replied*1000/s.sent)/10:0;
    return `<div class="cb-card">
      <h4><span>${esc(s.name)}</span>${chip(s.status)}</h4>
      <div class="cb-sub">Starts at <b>${esc(stageLabel(s.trigger?.stage)||'—')}</b>${(s.trigger?.filters||[]).length?` · ${s.trigger.filters.map(f=>`${esc(f.field)} ${esc(OPS[f.op]||f.op)} ${esc(f.value)}`).join(', ')}`:''}${s.version?` · v${s.version}`:''}</div>
      ${flowChips(s)}
      <div class="cb-kpis"><div><b>${c.active||0}</b><span>running</span></div><div><b>${c.completed||0}</b><span>finished</span></div><div><b>${s.sent||0}</b><span>sent</span></div><div><b>${rr}%</b><span>replied</span></div></div>
      <div class="cb-acts">
        <button class="btn btn-sec btn-sm" data-act="open" data-id="${s.id}">Open</button>
        ${s.status==='published'?`<button class="btn btn-ghost" data-act="status" data-id="${s.id}" data-st="paused">⏸ Pause</button>`:''}
        ${s.status==='paused'?`<button class="btn btn-ghost" data-act="status" data-id="${s.id}" data-st="published">▶ Resume</button>`:''}
        <button class="btn btn-ghost" data-act="dup" data-id="${s.id}">Duplicate</button>
        <button class="btn btn-ghost" data-act="export" data-id="${s.id}">Export</button>
        ${i>0?`<button class="btn btn-ghost" title="Higher in the list wins when two campaigns start at the same stage" data-act="up" data-id="${s.id}">↑</button>`:''}
        ${i>=0&&i<n-1?`<button class="btn btn-ghost" data-act="down" data-id="${s.id}">↓</button>`:''}
        ${s.status==='archived'||s.status==='draft'?`<button class="btn btn-ghost" data-act="delete" data-id="${s.id}">Delete</button>`:`<button class="btn btn-ghost" data-act="status" data-id="${s.id}" data-st="archived">Archive</button>`}
      </div></div>`;
  }
  function renderMap(){
    const L=S.list, live=(L.sequences||[]).filter(s=>s.status!=='archived');
    const stages=[...(L.stages||[])];
    live.forEach(s=>{ if(s.trigger?.stage && !stages.some(x=>x.id===s.trigger.stage)) stages.push({id:s.trigger.stage, label:s.trigger.stage}); });
    S.el.innerHTML=`<div class="card">
      ${topBar('🗺 Stage map', `<button class="btn btn-ghost" data-act="view" data-v="list">☰ List</button><button class="btn btn-primary" data-act="new">+ New campaign</button>`)}
      <div class="cb-sub" style="margin:-4px 0 12px">Every pipeline stage and the campaign that runs there. A stage with no live campaign uses Follow-up V3's automatic nudges. "Move to stage" steps hand leads from one column to the next.</div>
      ${v3Note()}
      <div class="cb-map">${stages.map(st=>{
        const here=live.filter(s=>String(s.trigger?.stage||'').toLowerCase()===st.id.toLowerCase());
        const moves=[]; here.forEach(s=>walk(s.nodes, n=>{ if(n.type==='move_stage'&&n.stage) moves.push(stageLabel(n.stage)); }));
        return `<div class="cb-stage"><b>${esc(st.label)}</b>
          ${here.map(s=>`<div class="cb-mini" data-act="open" data-id="${s.id}"><div style="display:flex;justify-content:space-between;gap:6px"><b>${esc(s.name)}</b>${chip(s.status)}</div>${flowChips(s)}<div class="cb-sub">${s.counts?.active||0} running · ${s.sent||0} sent</div></div>`).join('')
            ||`<div class="cb-sub" style="margin-bottom:8px">V3 automatic follow-ups</div>`}
          ${moves.length?`<div class="cb-sub">➡️ then ${[...new Set(moves)].map(esc).join(', ')}</div>`:''}
          <button class="btn btn-ghost" style="margin-top:6px" data-act="new" data-stage="${esc(st.id)}">+ Campaign here</button></div>`;
      }).join('')}</div></div>`;
  }

  // ── Editor ───────────────────────────────────────────────────────────────────────────────────────
  const STARTERS={
    after_contact:{name:'After contacted', nodes:[{type:'wait', days:1}, {type:'template'}, {type:'wait', days:2}, {type:'template'}, {type:'wait', days:4}, {type:'template'}, {type:'wait', days:7}, {type:'template'}]},
    no_reply:{name:'No reply — re-engage', nodes:[{type:'wait', days:3}, {type:'template'}, {type:'wait', days:4}, {type:'branch', condition:{type:'read'}, yes:[{type:'template'}], no:[{type:'template'}]}, {type:'wait', days:7}, {type:'move_stage', stage:''}]},
    ab:{name:'A/B test', nodes:[{type:'wait', days:1}, {type:'split', percent_a:50, a:[{type:'template'}], b:[{type:'template'}]}, {type:'wait', days:3}, {type:'template'}]},
  };
  function withIds(nodes){
    let i=0;
    const fix=list=>(list||[]).map(n=>{ const x={...defaults(n.type), ...n, id:'n'+(++i)}; for(const k of ['yes', 'no', 'a', 'b']) if(x[k]) x[k]=fix(n[k]); return x; });
    return fix(nodes);
  }
  function openNew(stage='', starter=null){
    const st=starter?STARTERS[starter]:null;
    S.seq={id:null, name:st?.name||'New campaign', status:'draft', version:0, trigger:{stage:stage||(S.list?.stages||[]).find(s=>s.id===(S.list?.stage_source==='status_board'?'first_call':'contacted'))?.id||'', filters:[]},
      settings:{on_reply:'exit', reentry:'never', after_finish:'stop', include_existing:false}, nodes:[]};
    S.seq.nodes=st?withIds(st.nodes):withIds([{type:'wait', days:1}, {type:'template'}]);
    Object.assign(S, {view:'editor', tab:'build', selected:null, stats:null, check:null, versions:[], enr:null, dirty:true, msg:null, timeline:timeline(S.seq.nodes)});
    renderEditor();
  }
  async function openSeq(id){
    S.el.innerHTML='<div class="card"><div class="cb-sub">Opening…</div></div>';
    try{
      const r=await api(`/seq?id=${encodeURIComponent(id)}`);
      if(!S.list) S.list=await api('');
      if(!S.templates) S.templates=(await api('/templates').catch(()=>({templates:[]}))).templates||[];
      Object.assign(S, {seq:r.sequence, saved:JSON.stringify(r.sequence), stats:r.stats, check:r.check, versions:r.versions||[], timeline:r.timeline||timeline(r.sequence.nodes), view:'editor', tab:S.view==='editor'?S.tab:'build', selected:null, enr:null, dirty:false, msg:null});
      renderEditor();
    }catch(e){ S.el.innerHTML=`<div class="card"><div class="msg error">${esc(e.message)}</div><button class="btn btn-ghost" data-act="back">← Back</button></div>`; }
  }
  function renderEditor(){
    const s=S.seq;
    const scroll=S.el.querySelector('.cb-canvas')?.scrollTop||0;
    const tabs=[['build', '🧱 Build'], ['settings', '⚙️ Trigger & rules'], ...(s.id?[['enrollments', '👥 Enrolments'], ['stats', '📊 Stats']]:[])];
    S.el.innerHTML=`<div class="card" style="padding-bottom:0">
      <div class="cb-top">
        <button class="btn btn-ghost" data-act="back">← Back</button>
        <input type="text" data-f="name" value="${esc(s.name)}" maxlength="80" aria-label="Campaign name" style="flex:1;min-width:160px;width:auto;font-weight:700;font-size:15px">
        ${chip(s.status)}${s.version?`<span class="cb-sub">v${s.version}</span>`:''}
        <span class="cb-sub" data-cb-dirty>${S.dirty?'Unsaved changes':''}</span>
        <span style="display:flex;gap:6px;flex-wrap:wrap" class="cb-desk-acts">${editorButtons()}</span>
      </div>
      <div class="cb-sub">Starts when a lead enters <b>${esc(stageLabel(s.trigger.stage)||'— choose a stage —')}</b>${s.trigger.filters.length?` and ${s.trigger.filters.map(f=>`${esc(f.field)} ${esc(OPS[f.op])} ${esc(f.value)}`).join(' and ')}`:''} · ${s.settings.on_reply==='exit'?'stops when they reply':'keeps going when they reply'}</div>
      <div data-cb-msg style="margin-top:8px">${msgHtml()}</div>
      ${checksHtml()}
      <div class="cb-tabs">${tabs.map(([k, t])=>`<button class="${S.tab===k?'on':''}" data-act="tab" data-t="${k}">${t}</button>`).join('')}</div>
      <div data-cb-body>${S.tab==='build'?buildTab():S.tab==='settings'?settingsTab():S.tab==='enrollments'?'<div class="cb-sub">Loading…</div>':statsTab()}</div>
      <div class="cb-foot">${editorButtons(true)}</div>
    </div>`;
    const cv=S.el.querySelector('.cb-canvas'); if(cv) cv.scrollTop=scroll;
    if(S.tab==='enrollments') loadEnrollments();
  }
  function editorButtons(foot){
    const s=S.seq;
    return `<button class="btn btn-sec btn-sm" data-act="save">💾 Save</button>
      <button class="btn btn-primary btn-sm" data-act="publish">${s.version?'🚀 Publish changes':'🚀 Publish'}</button>
      ${!foot&&s.status==='published'?`<button class="btn btn-ghost" data-act="status" data-id="${s.id}" data-st="paused">⏸ Pause</button>`:''}
      ${!foot&&s.status==='paused'?`<button class="btn btn-ghost" data-act="status" data-id="${s.id}" data-st="published">▶ Resume</button>`:''}`;
  }
  function checksHtml(){
    const c=S.check; if(!c || (!c.errors?.length && !c.warnings?.length)) return '';
    return `<details ${c.errors?.length?'open':''} style="margin:6px 0"><summary class="cb-sub" style="cursor:pointer">${c.errors?.length?`<b style="color:#991B1B">${c.errors.length} to fix before publishing</b>`:''}${c.errors?.length&&c.warnings?.length?' · ':''}${c.warnings?.length?`${c.warnings.length} note${c.warnings.length===1?'':'s'}`:''}</summary>
      <ul class="cb-checks">${(c.errors||[]).map(e=>`<li style="color:#991B1B">⛔ ${esc(e)}</li>`).join('')}${(c.warnings||[]).map(w=>`<li>⚠️ ${esc(w)}</li>`).join('')}</ul></details>`;
  }

  // Build tab: list (phone) or canvas (desktop).
  function buildTab(){
    const lay=layout();
    const toggle=`<div class="cb-row" style="justify-content:space-between"><span class="cb-sub">${count()} step${count()===1?'':'s'} · ${S.timeline&&Object.values(S.timeline).length?`last step on day ${Math.max(...Object.values(S.timeline).map(x=>x.day))}`:''}</span>
      <span class="cb-acts"><button class="btn btn-ghost ${lay==='list'?'':'cb-off'}" data-act="layout" data-l="list" ${lay==='list'?'style="border-color:var(--cbg);color:var(--cbg)"':''}>☰ List</button><button class="btn btn-ghost" data-act="layout" data-l="canvas" ${lay==='canvas'?'style="border-color:var(--cbg);color:var(--cbg)"':''}>🗺 Canvas</button></span></div>`;
    const start=`<div class="cb-node" data-act="tab" data-t="settings"><div class="cb-nh cb-h-start">⚙️ Campaign start</div><div class="cb-nb"><small>Trigger event</small>Lead enters ${esc(stageLabel(S.seq.trigger.stage)||'— choose a stage —')}${S.seq.trigger.filters.length?`<div class="cb-sub" style="font-weight:500">${S.seq.trigger.filters.map(f=>`${esc(f.field)} ${esc(OPS[f.op])} ${esc(f.value)}`).join(' · ')}</div>`:''}</div></div>`;
    const steps=`<div class="cb-steps">${start}${listHtml(S.seq.nodes, 'root')}<div class="cb-link" style="min-height:24px"></div><div class="cb-sub">🏁 ${S.seq.settings.after_finish==='v3'?'Then V3\'s automatic follow-ups take over':'Then no more automatic messages at this stage'}</div></div>`;
    if(lay==='canvas'){
      const side=S.selected?editorHtml(S.selected, true):`<div class="cb-card"><b style="font-size:13px">Tip</b><div class="cb-sub" style="margin-top:4px">Click a step to edit it here. Use <b>+</b> on a line to add a step there. Waits show as chips between messages.</div></div>`;
      return `${toggle}<div class="cb-split"><div class="cb-canvas"><div class="cb-zoombar"><button data-act="zoom" data-z="1.1" title="Zoom in">+</button><button data-act="zoom" data-z="0.9" title="Zoom out">−</button><button data-act="zoom" data-z="0" title="Fit">⤢</button></div>
        <div class="cb-zoom" style="transform:scale(${S.zoom})">${steps}</div></div><div class="cb-side">${side}</div></div>`;
    }
    return `${toggle}<div class="cb-list">${steps}</div>`;
  }
  function plus(key, index){ return `<div class="cb-link"><button class="cb-plus" title="Add a step here" data-act="add" data-k="${esc(key)}" data-i="${index}">+</button></div>`; }
  function listHtml(list, key){
    let h='';
    list.forEach((n, i)=>{ h+=plus(key, i)+nodeHtml(n); });
    h+=plus(key, list.length);
    return h;
  }
  function nodeStats(n){
    const st=S.stats?.nodes?.[n.id], here=S.stats?.enrollments?.at_node?.[n.id];
    const bits=[];
    if(st) bits.push(`📤 ${st.sent}`, `👁 ${st.read_rate}%`, `💬 ${st.reply_rate}%`);
    if(here) bits.push(`👤 ${here} here`);
    return bits;
  }
  function nodeHtml(n){
    const sel=S.selected===n.id?' sel':'';
    const day=S.timeline?.[n.id]?.day;
    if(n.type==='wait'){
      const here=S.stats?.enrollments?.at_node?.[n.id];
      return `<button class="cb-wait${sel}" data-act="select" data-id="${n.id}">⏱ ${esc(nodeLabel(n))}${here?` · 👤 ${here}`:''}</button>`;
    }
    const T=TYPES[n.type]||TYPES.end;
    const warn=[];
    if(n.type==='template'){ if(!n.template_name) warn.push('No template chosen'); else if(S.templates && !approved(n.template_name)) warn.push('Not in your approved templates'); else if(approved(n.template_name)?.status==='PENDING') warn.push('⏳ Waiting for WhatsApp approval'); else if(approved(n.template_name)?.status && approved(n.template_name).status!=='APPROVED') warn.push('❌ Rejected by WhatsApp'); }
    if(n.type==='session' && !n.fallback_template) warn.push('Skipped if they\'ve been quiet >24h');
    if(n.type==='move_stage' && !n.stage) warn.push('Choose a stage');
    const sub={template:'Content / template', session:n.ai?'AI message (24h window)':'Chat message (24h window)', branch:'Condition', split:'A/B split', move_stage:'Action', assign:'Action', notify:'Action', end:'End'}[n.type]||'';
    const stats=nodeStats(n);
    let h=`<div class="cb-node${sel}" data-act="select" data-id="${n.id}"><div class="cb-nh cb-h-${n.type}">${T.icon} ${esc(T.name)}${day&&n.type!=='branch'&&n.type!=='split'?`<span class="cb-day">Day ${day}</span>`:''}</div>
      <div class="cb-nb"><small>${esc(sub)}</small>${esc(nodeLabel(n))}</div>
      ${stats.length||warn.length?`<div class="cb-ns">${stats.map(esc).join(' · ')}${warn.map(w=>` <span class="cb-warn">⚠ ${esc(w)}</span>`).join('')}</div>`:''}</div>`;
    if(n.type==='branch'||n.type==='split'){
      const names=n.type==='branch'?{yes:'✅ Yes', no:'❌ No'}:{a:`🅰️ A · ${n.percent_a??50}%`, b:`🅱️ B · ${100-(n.percent_a??50)}%`};
      h+=`<div class="cb-link" style="min-height:16px"></div><div class="cb-fork">${kids(n).map(([k, l])=>`<div class="cb-col"><b>${names[k]}</b>${l.length?'':'<div class="cb-empty">Empty — continues below</div>'}${listHtml(l, `${n.id}.${k}`)}</div>`).join('')}</div>`;
    }
    return h;
  }

  // Step editor (bottom sheet on phones, side panel on the canvas).
  function editorHtml(id, inline){
    const at=locate(S.seq.nodes, id); if(!at) return '';
    const n=at.node, T=TYPES[n.type];
    const tplOpts=(S.templates||[]).map(t=>`<option value="${esc(t.name)}">${esc(t.label||t.name)}${t.language?` (${esc(t.language)})`:''}${t.status==='PENDING'?' — ⏳ waiting for approval':t.status&&t.status!=='APPROVED'?' — ❌ '+esc(String(t.status).toLowerCase()):''}</option>`).join('');
    const stageOpts=sel=>`<option value="">— choose —</option>${(S.list?.stages||[]).map(st=>`<option value="${esc(st.id)}" ${st.id===sel?'selected':''}>${esc(st.label)}</option>`).join('')}`;
    const f=(k, v)=>`data-nf="${k}" data-id="${n.id}"`;
    let body='';
    if(n.type==='wait') body=`<div class="cb-row"><div style="flex:1"><label class="cb-l">Days</label><input type="number" min="0" max="365" value="${Number(n.days)||0}" ${f('days')}></div><div style="flex:1"><label class="cb-l">Hours</label><input type="number" min="0" max="23" value="${Number(n.hours)||0}" ${f('hours')}></div></div>
      <div class="cb-help">Counted from the previous step. Messages still respect your quiet hours and the minimum gap between follow-ups (Follow-up V3 settings).</div>`;
    if(n.type==='template'){
      const t=approved(n.template_name);
      const writing=S.tplDraft && S.tplDraft.id===n.id;
      body=`<label class="cb-l">WhatsApp template</label><input type="text" list="cbTpl" value="${esc(n.template_name||'')}" placeholder="Search your templates" ${f('template_name')}><datalist id="cbTpl">${tplOpts}</datalist>
        ${S.templates&&!S.templates.length&&!writing?'<div class="cb-help">No templates yet — write one below.</div>':''}
        ${writing?tplFormHtml(n.id):`<button class="btn btn-ghost" style="margin-top:6px" data-act="tplnew" data-id="${n.id}">✍️ Write a new template</button>`}
        ${tplStatusHtml(t, n.id)}
        ${t?`<div class="cb-prev">${esc(t.body||'(no preview)')}</div><div class="cb-help">{{1}}, {{2}}… are filled with the customer's first name, your business name and what they asked about.</div>`:n.template_name?'<div class="cb-help" style="color:#B45309">⚠ Not in your approved list — it is checked with WhatsApp before every send and skipped if not approved.</div>':''}
        <label class="cb-l">Language code</label><input type="text" value="${esc(n.template_language||'en')}" ${f('template_language')} placeholder="en, en_US, hi, ml">`;
    }
    if(n.type==='session') body=`<label class="cb-l"><input type="checkbox" style="width:auto" ${n.ai?'checked':''} ${f('ai')}> Let AI write a personal message for each lead</label>
      <label class="cb-l">Message ${n.ai?'(used if AI is unavailable)':''}</label><textarea rows="4" maxlength="2000" ${f('message')}>${esc(n.message||'')}</textarea>
      <div class="cb-help">{name}, {product} and {business} are filled in. WhatsApp only allows a free-text message within 24 hours of the customer's last message.</div>
      <label class="cb-l">Fallback template (for leads quiet longer than 24h)</label><input type="text" list="cbTpl" value="${esc(n.fallback_template||'')}" placeholder="Optional — blank skips this step for them" ${f('fallback_template')}><datalist id="cbTpl">${tplOpts}</datalist>`;
    if(n.type==='branch'){
      const c=n.condition||{type:'replied'};
      body=`<label class="cb-l">Check</label><select ${f('cond_type')}>${Object.entries(COND).map(([k, t])=>`<option value="${k}" ${c.type===k?'selected':''}>${esc(t)}</option>`).join('')}</select>
        ${c.type==='field'?`<div class="cb-row"><select ${f('cond_field')}>${(S.list?.fields||[]).map(x=>`<option ${x===c.field?'selected':''}>${esc(x)}</option>`).join('')}</select>
          <select ${f('cond_op')}>${Object.entries(OPS).map(([k, t])=>`<option value="${k}" ${c.op===k?'selected':''}>${esc(t)}</option>`).join('')}</select>
          ${['is_empty', 'not_empty'].includes(c.op)?'':`<input type="text" value="${esc(c.value||'')}" placeholder="value" ${f('cond_value')}>`}</div>`:''}
        <div class="cb-help">Checked when the lead reaches this step — put a wait before it to give them time. Each path continues with the steps below the branch.${c.type==='replied'&&S.seq.settings.on_reply==='exit'?' <b>Set "When the customer replies" to "Keep going" in Trigger & rules, or the Yes path never runs.</b>':''}</div>`;
    }
    if(n.type==='split') body=`<label class="cb-l">Share of leads on path A: <b data-cb-pct>${n.percent_a??50}%</b></label><input type="range" min="1" max="99" value="${n.percent_a??50}" ${f('percent_a')}>
      <div class="cb-help">The same lead always gets the same path. Compare the paths in Stats.</div>`;
    if(n.type==='move_stage') body=`<label class="cb-l">Move the lead to</label><select ${f('stage')}>${stageOpts(n.stage)}</select><div class="cb-help">This ends the campaign. If that stage has its own campaign, it starts there.</div>`;
    if(n.type==='assign') body=`<label class="cb-l">Team member</label><input type="text" list="cbTeam" value="${esc(n.email||'')}" placeholder="name@company.com" ${f('email')}><datalist id="cbTeam">${(S.list?.team||[]).map(e=>`<option value="${esc(e)}">`).join('')}</datalist>`;
    if(n.type==='notify') body=`<label class="cb-l">E-mail</label><input type="text" list="cbTeam" value="${esc(n.email||'')}" placeholder="blank = the account owner" ${f('email')}><datalist id="cbTeam">${(S.list?.team||[]).map(e=>`<option value="${esc(e)}">`).join('')}</datalist>
      <label class="cb-l">Note</label><textarea rows="3" maxlength="1000" ${f('message')}>${esc(n.message||'')}</textarea><div class="cb-help">{name}, {phone} and {stage} are filled in.</div>`;
    if(n.type==='end') body='<div class="cb-help">Leads stop here. Steps after an End never run.</div>';
    const st=S.stats?.nodes?.[n.id];
    const canTest=S.seq.id && (n.type==='template' || n.type==='session');
    return `${inline?'<div class="cb-card">':''}<h4 style="margin:0 0 8px;font-size:14px;display:flex;justify-content:space-between;align-items:center"><span>${T.icon} ${esc(T.name)}${S.timeline?.[n.id]?` · Day ${S.timeline[n.id].day}`:''}</span>${inline?'':'<button class="btn btn-ghost" data-act="close">✕</button>'}</h4>
      ${body}
      <label class="cb-l">Label (optional)</label><input type="text" value="${esc(n.label||'')}" maxlength="60" placeholder="${esc(nodeLabel({...n, label:''}))}" ${f('label')}>
      ${st?`<div class="cb-help" style="margin-top:8px">📤 ${st.sent} sent · 👁 ${st.read_rate}% read · 💬 ${st.reply_rate}% replied${st.converted?` · 🏆 ${st.converted} won`:''}</div>`:''}
      ${canTest?`<div class="cb-row"><input type="text" data-cb-testphone placeholder="Your WhatsApp number, e.g. 9198…" value="${esc(lsGet('cb_test_phone'))}" style="flex:1"><button class="btn btn-ghost" data-act="test" data-id="${n.id}">📲 Test send</button></div><div class="cb-help">Sends this step to your own number (save first).</div>`:''}
      <div class="cb-row" style="justify-content:space-between">
        <span class="cb-acts"><button class="btn btn-ghost" data-act="move" data-id="${n.id}" data-d="-1">↑</button><button class="btn btn-ghost" data-act="move" data-id="${n.id}" data-d="1">↓</button><button class="btn btn-ghost" data-act="dupnode" data-id="${n.id}">Duplicate</button></span>
        <button class="btn btn-ghost" style="color:#B91C1C" data-act="delnode" data-id="${n.id}">Delete</button>
      </div>${inline?'</div>':''}`;
  }
  function sheet(html){
    closeSheet();
    const bg=document.createElement('div'); bg.className='cb-sheet-bg cb'; bg.id='cbSheet';
    bg.innerHTML=`<div class="cb-sheet">${html}</div>`;
    bg.addEventListener('click', e=>{ if(e.target===bg) closeSheet(); else onClick(e); });
    bg.addEventListener('change', onChange); bg.addEventListener('input', onInput);
    document.body.appendChild(bg);
  }
  function closeSheet(){
    const el=document.getElementById('cbSheet'); if(!el) return;
    // Blurring the focused field first lets its "change" land while the sheet still exists.
    S.closingSheet=true;
    try{ if(el.contains(document.activeElement)) document.activeElement.blur(); }finally{ S.closingSheet=false; }
    if(el.isConnected) el.remove();
  }
  function reSheet(id){ if(S.closingSheet || !document.getElementById('cbSheet')) return S.closingSheet?refreshCard(id):renderEditor(); sheet(editorHtml(id, false)); }

  function settingsTab(){
    const s=S.seq, t=s.trigger, st=s.settings;
    const stageOpts=`<option value="">— choose —</option>${(S.list?.stages||[]).map(x=>`<option value="${esc(x.id)}" ${x.id===t.stage?'selected':''}>${esc(x.label)}</option>`).join('')}`;
    const radio=(k, v, label, help)=>`<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;margin:6px 0;cursor:pointer"><input type="radio" style="width:auto;margin-top:3px" name="cb_${k}" value="${v}" ${st[k]===v?'checked':''} data-sf="${k}"><span>${label}${help?`<br><span class="cb-help">${help}</span>`:''}</span></label>`;
    return `<div style="max-width:760px;padding-bottom:20px">
      <label class="cb-l">Starts when a lead enters this ${S.list?.stage_source==='status_board'?'📌 Status Board stage':'stage'}</label><select data-f="stage">${stageOpts}</select>
      ${S.list?.stage_source==='status_board'?'<div class="cb-help">Your Status Board stages (⚙️ Customise stages there). A "Move to stage" step sets the inquiry\'s Status Board status.</div>':''}
      <label class="cb-l">…and only if (optional)</label>
      ${t.filters.map((x, i)=>`<div class="cb-row"><select data-flt="field" data-i="${i}">${(S.list?.fields||[]).map(fl=>`<option ${fl===x.field?'selected':''}>${esc(fl)}</option>`).join('')}</select>
        <select data-flt="op" data-i="${i}">${Object.entries(OPS).map(([k, tx])=>`<option value="${k}" ${x.op===k?'selected':''}>${esc(tx)}</option>`).join('')}</select>
        ${['is_empty', 'not_empty'].includes(x.op)?'':`<input type="text" data-flt="value" data-i="${i}" value="${esc(x.value)}" placeholder="e.g. kashmir">`}<button class="btn btn-ghost" data-act="delflt" data-i="${i}">✕</button></div>`).join('')}
      <button class="btn btn-ghost" data-act="addflt">+ Add a condition</button>
      <div class="cb-help">E.g. Destination contains "kashmir", or Source is "Facebook". Lead fields are matched without caring about capitals.</div>
      ${s.id?`<div class="cb-row"><button class="btn btn-ghost" data-act="preview">👀 How many leads are at this stage now?</button><span class="cb-sub" data-cb-preview></span></div>`:''}
      <label class="cb-l" style="margin-top:16px">When the customer replies</label>
      ${radio('on_reply', 'exit', 'Stop the campaign for them', 'Your team (and V3\'s reply handling) takes it from there. Recommended.')}
      ${radio('on_reply', 'continue', 'Keep going', 'Use an If / else "They replied" step to send them somewhere else.')}
      <label class="cb-l">If a lead leaves the stage and comes back</label>
      ${radio('reentry', 'never', 'Never run this campaign for them again')}
      ${radio('reentry', 'restart', 'Start again from the first step')}
      <label class="cb-l">When the campaign finishes (lead still at the stage)</label>
      ${radio('after_finish', 'stop', 'No more automatic messages at this stage')}
      ${radio('after_finish', 'v3', 'Hand back to Follow-up V3\'s automatic nudges')}
      <label class="cb-l">Leads already at the stage when you publish</label>
      ${radio('include_existing', 'false', 'Leave them alone — only leads who enter from now on')}
      ${radio('include_existing', 'true', 'Start them too')}
      <div class="cb-help" style="margin-top:12px">Always on, from Follow-up V3: quiet hours, the minimum gap between two messages, the daily cap, the 30-day cap per lead, opt-outs, and stopping for won / booked / lost / handed-over leads.</div>
      ${S.versions?.length?`<label class="cb-l" style="margin-top:16px">Published versions</label><div class="cb-sub">${S.versions.map(v=>`v${v.version} · ${esc(when(v.published_at))}${v.published_by?` · ${esc(v.published_by)}`:''}`).join('<br>')}</div>`:''}
    </div>`;
  }
  function statsTab(){
    const st=S.stats||{nodes:{}, enrollments:{}, totals:{}};
    const msgs=[]; walk(S.seq.nodes, n=>{ if(n.type==='template'||n.type==='session') msgs.push(n); });
    const e=st.enrollments||{};
    const exitRows=Object.entries(e.by_exit||{}).sort((a, b)=>b[1]-a[1]);
    const EXIT={finished:'Finished every step', replied:'Replied', stage_changed:'Changed stage', moved_stage:'Moved on by the campaign', opted_out:'Opted out', won:'Won', ordered:'Ordered', booked:'Booked', closed:'Closed / lost', removed:'Removed by your team', campaign_archived:'Campaign archived', manual_stop:'Stopped by your team', not_interested:'Not interested', exit_stage:'Exit stage', step_removed:'Step removed'};
    return `<div style="padding-bottom:20px">
      <div class="cb-kpis"><div><b>${e.total||0}</b><span>leads started</span></div><div><b>${e.active||0}</b><span>running</span></div><div><b>${st.totals?.sent||0}</b><span>messages sent</span></div><div><b>${st.totals?.reply_rate||0}%</b><span>reply rate</span></div><div><b>${e.moved_stage||0}</b><span>moved on</span></div><div><b>${st.totals?.converted||0}</b><span>won</span></div></div>
      <table class="cb-enr"><thead><tr><th>Step</th><th>Day</th><th>Sent</th><th>Read</th><th>Replied</th><th>Won</th><th>Here now</th></tr></thead><tbody>
      ${msgs.map(n=>{ const x=st.nodes?.[n.id]||{}; return `<tr><td>${TYPES[n.type].icon} ${esc(nodeLabel(n))}</td><td>Day ${S.timeline?.[n.id]?.day||'—'}</td><td>${x.sent||0}</td><td>${x.read_rate||0}%</td><td>${x.reply_rate||0}%</td><td>${x.converted||0}</td><td>${e.at_node?.[n.id]||0}</td></tr>`; }).join('')||'<tr><td colspan="7" class="cb-sub">No message steps yet.</td></tr>'}
      </tbody></table>
      ${exitRows.length?`<label class="cb-l" style="margin-top:14px">Why leads left</label>${exitRows.map(([k, v])=>`<div class="cb-sub">${esc(EXIT[k]||k)}: <b>${v}</b></div>`).join('')}`:''}
    </div>`;
  }

  // Enrolments.
  async function loadEnrollments(){
    const box=S.el.querySelector('[data-cb-body]'); if(!box) return;
    try{ S.enr=(await api(`/enrollments?id=${S.seq.id}&status=${S.enrFilter}`)).list||[]; }
    catch(e){ box.innerHTML=`<div class="msg error">${esc(e.message)}</div>`; return; }
    S.enrSel=new Set([...S.enrSel].filter(id=>S.enr.some(x=>x.id===id)));
    renderEnrollments();
  }
  function renderEnrollments(){
    const box=S.el.querySelector('[data-cb-body]'); if(!box) return;
    const all=[]; walk(S.seq.nodes, n=>all.push(n));
    const label=id=>{ const n=locate(S.seq.nodes, id)?.node; return n?`${TYPES[n.type]?.icon||''} ${nodeLabel(n)}`:id?'—':'Done'; };
    const sel=S.enrSel.size;
    box.innerHTML=`<div style="padding-bottom:20px">
      <div class="cb-row" style="justify-content:space-between">
        <span class="cb-acts">${['active', 'paused', 'completed', 'exited', 'all'].map(k=>`<button class="btn btn-ghost" data-act="enrf" data-f="${k}" ${S.enrFilter===k?'style="border-color:var(--cbg);color:var(--cbg)"':''}>${esc(ENR_STATUS[k]||'All')}</button>`).join('')}</span>
        ${S.seq.status==='published'?`<span class="cb-acts"><button class="btn btn-sec btn-sm" data-act="enrolladd">+ Add leads</button></span>`:''}
      </div>
      ${S.seq.status!=='published'?'<div class="msg info" style="margin:8px 0">Publish the campaign to start or add leads.</div>':''}
      ${sel?`<div class="cb-row" style="background:var(--accent-soft,#E2F5EC);border-radius:8px;padding:8px"><b style="font-size:13px">${sel} selected</b>
        <button class="btn btn-ghost" data-act="bulk" data-a="pause">⏸ Pause</button><button class="btn btn-ghost" data-act="bulk" data-a="resume">▶ Resume</button>
        <select data-cb-skipto style="width:auto"><option value="">Move to step…</option>${all.filter(n=>n.type!=='wait').map(n=>`<option value="${n.id}">${esc(nodeLabel(n))}</option>`).join('')}</select>
        <button class="btn btn-ghost" data-act="bulk" data-a="restart">↺ Restart</button><button class="btn btn-ghost" style="color:#B91C1C" data-act="bulk" data-a="remove">Remove</button></div>`:''}
      ${S.enr.length?`<table class="cb-enr"><thead><tr><th><input type="checkbox" style="width:auto" data-cb-all ${sel&&sel===S.enr.length?'checked':''}></th><th>Lead</th><th>Step</th><th>Next</th><th>Status</th></tr></thead><tbody>
        ${S.enr.map(e=>`<tr><td><input type="checkbox" style="width:auto" data-cb-e="${e.id}" ${S.enrSel.has(e.id)?'checked':''}></td>
          <td><b>${esc(e.lead_name||'Lead '+e.lead_id)}</b><div class="cb-sub">#${e.lead_id} · at ${esc(stageLabel(e.stage))} · ${e.source==='manual'?`added by ${esc(e.by||'team')}`:'entered the stage'} ${esc(rel(e.entered_at))}${e.version!==S.seq.version?` · v${e.version}`:''}</div></td>
          <td>${esc(label(e.node))}<div class="cb-sub">${e.sends} sent</div></td>
          <td>${e.next_due_at?`${esc(e.next_label)}<div class="cb-sub">${esc(when(e.next_due_at))} (${esc(rel(e.next_due_at))})</div>`:'<span class="cb-sub">—</span>'}</td>
          <td>${esc(ENR_STATUS[e.status]||e.status)}${e.exit_text?`<div class="cb-sub">${esc(e.exit_text)}</div>`:''}${e.reason&&['active','paused'].includes(e.status)&&!['enrolled','sent','custom_wait','custom_scheduled','due','resumed'].includes(e.reason)?`<div class="cb-sub">${esc(e.reason.replace(/_/g, ' '))}</div>`:''}
            <details><summary class="cb-sub" style="cursor:pointer">History</summary><ul class="cb-hist">${(e.history||[]).slice().reverse().map(h=>`<li>${esc(when(h.at))} — ${esc(h.what)}</li>`).join('')}</ul></details></td></tr>`).join('')}
      </tbody></table>`:'<div class="cb-sub" style="margin-top:10px">No leads here.</div>'}
    </div>`;
  }
  function enrollSheet(){
    sheet(`<h4><span>Add leads to "${esc(S.seq.name)}"</span><button class="btn btn-ghost" data-act="close">✕</button></h4>
      <div class="cb-help">They start at the first step now, at whatever stage they are. A lead already in a campaign is skipped.</div>
      <label class="cb-l">Phone numbers (one per line)</label><textarea rows="4" data-cb-phones placeholder="9198XXXXXXXX"></textarea>
      <div class="cb-row"><button class="btn btn-primary" data-act="enrollphones">Add these leads</button></div>
      <label class="cb-l" style="margin-top:16px">Everyone at the trigger stage</label>
      <div class="cb-row"><button class="btn btn-sec" data-act="enrollstage">Add all leads at "${esc(stageLabel(S.seq.trigger.stage))}"${S.seq.trigger.filters.length?' (matching your conditions)':''}</button></div>
      <div class="cb-help">Tip: on the Leads page, select leads and use "Add to campaign".</div>
      <div data-cb-enrmsg style="margin-top:10px"></div>`);
  }

  // ── Actions ──────────────────────────────────────────────────────────────────────────────────────
  function payload(){ const s=S.seq; return {id:s.id||undefined, name:s.name, trigger:s.trigger, settings:s.settings, nodes:s.nodes}; }
  async function save(quiet){
    try{
      const r=await api('/save', payload());
      const wasNew=!S.seq.id;
      Object.assign(S, {seq:{...r.sequence}, check:r.check, timeline:r.timeline||timeline(r.sequence.nodes), dirty:false});
      if(wasNew) S.stats={nodes:{}, enrollments:{}, totals:{}};
      if(!quiet) toast(r.check?.errors?.length?`Saved as a draft — ${r.check.errors.length} thing${r.check.errors.length===1?'':'s'} to fix before publishing.`:'Saved ✓', r.check?.errors?.length?'warn':'success');
      S.list=null;
      renderEditor();
      return r;
    }catch(e){ toast(e.message, 'error'); throw e; }
  }
  async function publish(){
    try{
      await save(true);
      const hasLeads=S.seq.version && S.stats?.enrollments && ((S.stats.enrollments.active||0)+(S.stats.enrollments.paused||0))>0;
      let migrate=false;
      if(hasLeads) migrate=confirm(`Leads already in this campaign keep running version ${S.seq.version}.\n\nOK = move them to the new version (they stay at their current step if it still exists)\nCancel = leave them on version ${S.seq.version}`);
      else if(!confirm(S.seq.version?'Publish your changes?':`Publish "${S.seq.name}"? Leads who enter "${stageLabel(S.seq.trigger.stage)}" from now on start getting it${S.list?.v3_enabled===false?' (once Follow-up V3 is on)':''}.`)) return;
      const r=await api('/publish', {id:S.seq.id, migrate});
      toast(`Published v${r.version} ✓${r.moved?` — ${r.moved} lead${r.moved===1?'':'s'} moved to it`:''}`);
      await openSeq(S.seq.id);
      toast(`Published v${r.version} ✓${r.moved?` — ${r.moved} lead${r.moved===1?'':'s'} moved to it`:''}`);
    }catch(e){ if(e.data?.check){ S.check=e.data.check; renderEditor(); } toast(e.message, 'error'); }
  }
  function insertNode(key, index, type){
    const list=listAt(key); if(!list) return;
    if(count()>=(S.list?.limits?.nodes||60)){ toast('A campaign holds at most '+(S.list?.limits?.nodes||60)+' steps.', 'warn'); return; }
    const n=defaults(type);
    list.splice(Math.max(0, Math.min(list.length, index)), 0, n);
    // A message right after another message gets a wait in between, like the phone screens show.
    if((type==='template'||type==='session') && list[index-1] && ['template', 'session'].includes(list[index-1].type)) list.splice(index, 0, {...defaults('wait'), id:'n'+(Number(n.id.slice(1))+1)});
    S.selected=n.id; markDirty(); closeSheet();
    renderEditor();
    if(layout()==='list' && type!=='end') sheet(editorHtml(n.id, false));
  }
  async function onClick(e){
    const b=e.target.closest('[data-act]'); if(!b) return;
    const a=b.dataset.act, id=b.dataset.id;
    if(a!=='select' && b.tagName!=='BUTTON' && !b.classList.contains('cb-mini') && !b.classList.contains('cb-node')) return;
    e.preventDefault();
    try{
      if(a==='new') return openNew(b.dataset.stage||'');
      if(a==='starter') return openNew('', b.dataset.k);
      if(a==='open') return openSeq(id);
      if(a==='view'){ S.view=b.dataset.v; return S.list?(S.view==='map'?renderMap():renderList()):loadList(); }
      if(a==='back'){
        if(S.dirty && !confirm('Leave without saving your changes?')) return;
        closeSheet(); S.view='list'; S.seq=null; S.msg=null; return loadList();
      }
      if(a==='tab'){ S.tab=b.dataset.t; S.selected=null; return renderEditor(); }
      if(a==='layout'){ S.layout=b.dataset.l; S.selected=null; return renderEditor(); }
      if(a==='zoom'){ const z=Number(b.dataset.z); S.zoom=z?Math.max(0.4, Math.min(1.6, S.zoom*z)):fitZoom(); const zz=S.el.querySelector('.cb-zoom'); if(zz) zz.style.transform=`scale(${S.zoom})`; return; }
      if(a==='select'){
        S.selected=id;
        if(layout()==='canvas') return renderEditor();
        S.el.querySelectorAll('.sel').forEach(x=>x.classList.remove('sel')); b.classList.add('sel');
        return sheet(editorHtml(id, false));
      }
      if(a==='close'){ closeSheet(); if(S.view==='editor' && S.tab==='build') renderEditor(); return; }
      if(a==='add'){
        const key=b.dataset.k, index=Number(b.dataset.i);
        return sheet(`<h4><span>Add a step</span><button class="btn btn-ghost" data-act="close">✕</button></h4><div class="cb-types">${Object.entries(TYPES).map(([t, x])=>`<button data-act="addtype" data-t="${t}" data-k="${esc(key)}" data-i="${index}">${x.icon} ${esc(x.name)}<small>${esc(x.help)}</small></button>`).join('')}</div>`);
      }
      if(a==='addtype') return insertNode(b.dataset.k, Number(b.dataset.i), b.dataset.t);
      if(a==='move'){ const at=locate(S.seq.nodes, id); const j=at.index+Number(b.dataset.d); if(j<0||j>=at.list.length) return; at.list.splice(j, 0, at.list.splice(at.index, 1)[0]); markDirty(); closeSheet(); return renderEditor(); }
      if(a==='dupnode'){
        const at=locate(S.seq.nodes, id);
        const copy=JSON.parse(JSON.stringify(at.node));
        let next=Number(nextId().slice(1));
        const reid=n=>{ n.id='n'+(next++); kids(n).forEach(([, l])=>l.forEach(reid)); };
        reid(copy); at.list.splice(at.index+1, 0, copy); S.selected=copy.id; markDirty(); closeSheet(); return renderEditor();
      }
      if(a==='delnode'){
        const at=locate(S.seq.nodes, id);
        const inner=kids(at.node).reduce((c, [, l])=>c+l.length, 0);
        if(inner && !confirm('Delete this step and the steps inside its paths?')) return;
        at.list.splice(at.index, 1); S.selected=null; markDirty(); closeSheet(); return renderEditor();
      }
      if(a==='save') return save();
      if(a==='publish') return publish();
      if(a==='status'){
        const st=b.dataset.st;
        if(st==='archived' && !confirm('Archive this campaign? Leads in it stop getting its messages.')) return;
        await api('/status', {id:Number(id), status:st});
        toast({paused:'Paused — no campaign messages go out until you resume.', published:'Resumed ✓', archived:'Archived.'}[st]||'Done');
        if(S.view==='editor' && S.seq?.id===Number(id)){ S.seq.status=st; return renderEditor(); }
        return loadList();
      }
      if(a==='dup'){
        const name=prompt('Name for the copy:', ((S.list?.sequences||[]).find(s=>s.id===Number(id))?.name||'Campaign')+' (copy)'); if(name===null) return;
        const r=await api('/duplicate', {id:Number(id), name});
        toast('Copied — change its stage or filters, then publish.'); return openSeq(r.sequence.id);
      }
      if(a==='delete'){ if(!confirm('Delete this campaign for good?')) return; await api('/delete', {id:Number(id)}); toast('Deleted.'); return loadList(); }
      if(a==='up'||a==='down'){
        const ids=(S.list.sequences||[]).filter(s=>s.status!=='archived').map(s=>s.id);
        const i=ids.indexOf(Number(id)), j=i+(a==='up'?-1:1); if(i<0||j<0||j>=ids.length) return;
        [ids[i], ids[j]]=[ids[j], ids[i]]; await api('/order', {ids}); return loadList();
      }
      if(a==='export'){
        const r=await api(`/export?id=${encodeURIComponent(id)}`);
        const blob=new Blob([JSON.stringify(r, null, 2)], {type:'application/json'});
        const link=document.createElement('a'); link.href=URL.createObjectURL(blob); link.download=`${String(r.campaign?.name||'campaign').replace(/[^\w-]+/g, '_')}.json`;
        document.body.appendChild(link); link.click(); setTimeout(()=>{ URL.revokeObjectURL(link.href); link.remove(); }, 500); return;
      }
      if(a==='import'){
        const inp=document.createElement('input'); inp.type='file'; inp.accept='application/json,.json';
        inp.onchange=async()=>{ try{ const txt=await inp.files[0].text(); const r=await api('/import', {json:JSON.parse(txt)}); toast('Imported as a draft — check the templates and stage, then publish.'); openSeq(r.sequence.id); }catch(err){ toast('Import failed: '+err.message, 'error'); } };
        inp.click(); return;
      }
      if(a==='addflt'){ S.seq.trigger.filters.push({field:(S.list?.fields||['Source'])[0], op:'contains', value:''}); markDirty(); return renderEditor(); }
      if(a==='delflt'){ S.seq.trigger.filters.splice(Number(b.dataset.i), 1); markDirty(); return renderEditor(); }
      if(a==='preview'){
        if(S.dirty) await save(true);
        const out=S.el.querySelector('[data-cb-preview]'); if(out) out.textContent='Counting…';
        const r=await api(`/preview?id=${S.seq.id}`);
        const o2=S.el.querySelector('[data-cb-preview]');
        if(o2) o2.textContent=`${r.matching} lead${r.matching===1?'':'s'} match right now${r.sample?.length?` (e.g. ${r.sample.slice(0, 3).map(x=>x.name||x.phone).join(', ')})`:''} — ${S.seq.settings.include_existing?'they start when you publish':'they are left alone; only new arrivals start'}.`;
        return;
      }
      if(a==='tplnew'){ S.tplDraft={id, label:'', body:'Hi {{1}}, just checking in about your enquiry. Shall I share more details? 😊', params:['name'], category:'MARKETING', language:'en'}; return reSheet(id); }
      if(a==='tplcancel'){ S.tplDraft=null; return reSheet(id); }
      if(a==='tplvar'){
        const d=S.tplDraft, ta=document.querySelector('[data-td="body"]'); if(!d || !ta) return;
        const k=b.dataset.v, have=d.params.indexOf(k), num=have>=0?have+1:d.params.length+1;
        if(have<0){ if(d.params.length>=5) return alert('Use at most 5 variables.'); d.params.push(k); }
        const at=ta.selectionStart??ta.value.length, tag=`{{${num}}}`;
        ta.value=ta.value.slice(0, at)+tag+ta.value.slice(ta.selectionEnd??at); d.body=ta.value;
        ta.focus(); ta.selectionStart=ta.selectionEnd=at+tag.length;
        const pv=document.querySelector('[data-cb-tplprev]'); if(pv) pv.textContent=tplPreview(d);
        return;
      }
      if(a==='tplsubmit'){
        const d=S.tplDraft, out=document.querySelector('[data-cb-tplmsg]'); if(!d) return;
        // Variables in the order they're numbered; one no longer in the message is dropped.
        const nums=[...String(d.body).matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(m=>Number(m[1]));
        const params=Array.from({length:nums.length?Math.max(...nums):0}, (_, i)=>d.params[i]||'interest');
        if(out) out.textContent='Sending…';
        b.disabled=true;
        try{
          const r=await apiV3('/templates', {label:d.label, body:d.body, params, category:d.category, language:d.language});
          const tpl=r.template||{};
          await reloadTemplates();
          const at=locate(S.seq.nodes, id);
          if(at && tpl.name){ at.node.template_name=tpl.name; at.node.template_language=tpl.language||d.language||'en'; if(tpl.params?.length) at.node.params=tpl.params; else delete at.node.params; markDirty(); }
          S.tplDraft=null; toast(`"${tpl.label||d.label}" sent to WhatsApp for approval.`);
          refreshCard(id); return reSheet(id);
        }catch(err){ b.disabled=false; if(out) out.textContent=err.message; return; }
      }
      if(a==='tplcheck'){
        b.disabled=true; b.textContent='Checking…';
        await apiV3('/templates/check', {}).catch(err=>alert(err.message));
        await reloadTemplates();
        refreshCard(id); return reSheet(id);
      }
      if(a==='test'){
        if(S.dirty) await save(true);
        const phone=(document.querySelector('[data-cb-testphone]')?.value||'').trim();
        lsSet('cb_test_phone', phone);
        await api('/test', {id:S.seq.id, node_id:id, phone});
        alert('Sent ✓ — check WhatsApp on '+phone); return;
      }
      if(a==='enrf'){ S.enrFilter=b.dataset.f; S.enrSel.clear(); return loadEnrollments(); }
      if(a==='enrolladd') return enrollSheet();
      if(a==='enrollphones'||a==='enrollstage'){
        const box=document.querySelector('[data-cb-enrmsg]');
        const body=a==='enrollphones'?{id:S.seq.id, phones:(document.querySelector('[data-cb-phones]')?.value||'').split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean)}:{id:S.seq.id, all_at_stage:true};
        if(a==='enrollstage'){ const dry=await api('/enroll', {...body, dry_run:true}); if(!confirm(`Add ${dry.done} lead${dry.done===1?'':'s'}?${dry.skipped.length?` (${dry.skipped.length} already in a campaign are skipped)`:''}`)) return; }
        const r=await api('/enroll', body);
        if(box) box.innerHTML=`<div class="msg success">Added ${r.done}.${r.skipped?.length?` Skipped ${r.skipped.length}: ${r.skipped.slice(0, 5).map(x=>esc((x.name||('#'+x.lead_id))+' — '+x.why)).join('; ')}`:''}</div>`;
        S.enrFilter='active'; return loadEnrollments();
      }
      if(a==='bulk'){
        const act=b.dataset.a; const ids=[...S.enrSel];
        if(act==='remove' && !confirm(`Remove ${ids.length} lead${ids.length===1?'':'s'} from this campaign?`)) return;
        const r=await api('/enrollment', {action:act, ids});
        toast(`${r.done} updated.`); S.enrSel.clear(); return loadEnrollments();
      }
    }catch(err){ toast(err.message, 'error'); }
  }
  function fitZoom(){
    const cv=S.el.querySelector('.cb-canvas'), z=S.el.querySelector('.cb-zoom'); if(!cv||!z) return 1;
    const w=z.scrollWidth/S.zoom; return Math.max(0.4, Math.min(1, (cv.clientWidth-20)/w));
  }
  function setNodeField(input){
    const at=locate(S.seq.nodes, input.dataset.id); if(!at) return false;
    const n=at.node, k=input.dataset.nf, v=input.type==='checkbox'?input.checked:input.value;
    if(k==='days'||k==='hours'||k==='percent_a') n[k]=Number(v)||0;
    else if(k==='cond_type'){ n.condition={type:v, ...(v==='field'?{field:(S.list?.fields||['Source'])[0], op:'contains', value:''}:{})}; return 'rerender'; }
    else if(k==='cond_field') n.condition.field=v;
    else if(k==='cond_op'){ n.condition.op=v; return 'rerender'; }
    else if(k==='cond_value') n.condition.value=v;
    else if(k==='ai'){ n.ai=!!v; return 'rerender'; }
    else if(k==='template_name'||k==='fallback_template'){
      n[k]=String(v).trim();
      const t=approved(n[k]);
      if(t){ if(k==='template_name'){ n.template_language=t.language||n.template_language; if(Array.isArray(t.params)&&t.params.length) n.params=t.params; else delete n.params; } else n.fallback_language=t.language||'en'; }
    }
    else n[k]=v;
    if(k==='percent_a'){ const p=document.querySelector('[data-cb-pct]'); if(p) p.textContent=n.percent_a+'%'; }
    return true;
  }
  function refreshCard(id){
    const at=locate(S.seq.nodes, id); if(!at) return;
    S.el.querySelectorAll(`[data-act="select"][data-id="${id}"]`).forEach(card=>{ const tmp=document.createElement('div'); tmp.innerHTML=nodeHtml(at.node); const fresh=tmp.firstElementChild; if(fresh && fresh.className.split(' ')[0]===card.className.split(' ')[0]) card.replaceWith(fresh); });
  }
  function onInput(e){
    const t=e.target;
    if(t.dataset.td && S.tplDraft){ S.tplDraft[t.dataset.td]=t.value; const pv=document.querySelector('[data-cb-tplprev]'); if(pv) pv.textContent=tplPreview(S.tplDraft)||'Your message preview'; return; }
    if(t.dataset.nf && t.tagName!=='SELECT' && t.type!=='checkbox'){ if(setNodeField(t)){ markDirty(); refreshCard(t.dataset.id); } return; }
    if(t.dataset.f==='name'){ S.seq.name=t.value; markDirty(); return; }
    if(t.dataset.flt==='value'){ S.seq.trigger.filters[Number(t.dataset.i)].value=t.value; markDirty(); }
  }
  function onChange(e){
    const t=e.target;
    if(t.dataset.td){ if(S.tplDraft) S.tplDraft[t.dataset.td]=t.value; return; }
    if(t.dataset.nf){
      const r=setNodeField(t); if(!r) return; markDirty();
      if(r==='rerender'){
        const id=t.dataset.id;
        return reSheet(id);
      }
      if(t.dataset.nf==='template_name'||t.dataset.nf==='fallback_template'||t.tagName==='SELECT') reSheet(t.dataset.id);
      else refreshCard(t.dataset.id);
      return;
    }
    if(t.dataset.f==='stage'){ S.seq.trigger.stage=t.value; markDirty(); return renderEditor(); }
    if(t.dataset.flt){ const f=S.seq.trigger.filters[Number(t.dataset.i)]; f[t.dataset.flt]=t.value; markDirty(); if(t.dataset.flt==='op') renderEditor(); return; }
    if(t.dataset.sf){ const k=t.dataset.sf; S.seq.settings[k]=k==='include_existing'?t.value==='true':t.value; markDirty(); return; }
    if(t.dataset.cbE){ const id=Number(t.dataset.cbE); t.checked?S.enrSel.add(id):S.enrSel.delete(id); return renderEnrollments(); }
    if(t.hasAttribute('data-cb-all')){ S.enrSel=t.checked?new Set(S.enr.map(x=>x.id)):new Set(); return renderEnrollments(); }
    if(t.hasAttribute('data-cb-skipto') && t.value){
      const node=t.value;
      api('/enrollment', {action:'skip_to', ids:[...S.enrSel], node_id:node}).then(r=>{ toast(`${r.done} moved.`); S.enrSel.clear(); loadEnrollments(); }).catch(err=>toast(err.message, 'error'));
    }
  }

  // ── A lead's campaigns (lead panel) + "Add to campaign" for selected leads ─────────────────────────
  async function leadPanel(el, base, token, leadId, opts={}){
    if(!el) return; css(); S.base=base; S.token=token;
    el.classList.add('cb');
    el.innerHTML='<div class="cb-sub">Loading campaigns…</div>';
    let r; try{ r=await api(`/lead?lead_id=${encodeURIComponent(leadId)}`); }catch(e){ el.innerHTML=''; return; }
    const cur=(r.list||[]).find(e=>['active', 'paused'].includes(e.status));
    const open=id=>opts.onOpen&&id?` <button class="btn btn-ghost" style="padding:2px 8px" data-cb-lopen="${Number(id)}">Open ›</button>`:'';
    el.innerHTML=`<div style="font-size:12.5px">
      ${cur?`<div>🧩 <b>${esc(cur.sequence_name||'Campaign')}</b> — ${esc(ENR_STATUS[cur.status])}${cur.next_due_at?` · next: ${esc(cur.next_label)} ${esc(rel(cur.next_due_at))}`:''}${open(cur.sequence_id)}</div>`
        :(r.list||[]).length?`<div class="cb-sub">🧩 Last campaign: ${esc(r.list[0].sequence_name||'')} — ${esc(r.list[0].exit_text||ENR_STATUS[r.list[0].status]||'')}${open(r.list[0].sequence_id)}</div>`
        :`<div class="cb-sub">Not in a campaign.</div>`}
      ${!cur&&(r.campaigns||[]).length?`<div class="cb-row"><select data-cb-lc style="width:auto;flex:1">${r.campaigns.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select><button class="btn btn-ghost" data-cb-ladd>Add to campaign</button></div>`:''}
    </div>`;
    el.querySelector('[data-cb-ladd]')?.addEventListener('click', async()=>{
      try{ const x=await api('/enroll', {id:Number(el.querySelector('[data-cb-lc]').value), lead_ids:[Number(leadId)]}); if(x.skipped?.length) alert(x.skipped[0].why); leadPanel(el, base, token, leadId, opts); }catch(e){ alert(e.message); }
    });
    el.querySelectorAll('[data-cb-lopen]').forEach(b=>b.addEventListener('click', ()=>opts.onOpen(Number(b.dataset.cbLopen))));
  }
  async function enrollLeads(base, token, ids){
    css(); S.base=base; S.token=token;
    let L; try{ L=await api(''); }catch(e){ alert(e.message); return; }
    const live=(L.sequences||[]).filter(s=>s.status==='published');
    if(!live.length){ alert('No live campaign yet — build one in Follow-ups → Campaigns.'); return; }
    sheet(`<h4><span>Add ${ids.length} lead${ids.length===1?'':'s'} to a campaign</span><button class="btn btn-ghost" data-cb-x>✕</button></h4>
      <select data-cb-pick>${live.map(s=>`<option value="${s.id}">${esc(s.name)} — starts at ${esc((L.stages||[]).find(x=>x.id===s.trigger?.stage)?.label||s.trigger?.stage||'')}</option>`).join('')}</select>
      <div class="cb-help">They start at the first step now. Leads already in a campaign are skipped.</div>
      <div class="cb-row"><button class="btn btn-primary" data-cb-go>Add</button><span data-cb-out class="cb-help"></span></div>`);
    const root=document.getElementById('cbSheet');
    root.querySelector('[data-cb-x]').onclick=closeSheet;
    root.querySelector('[data-cb-go]').onclick=async()=>{
      try{ const r=await api('/enroll', {id:Number(root.querySelector('[data-cb-pick]').value), lead_ids:ids}); root.querySelector('[data-cb-out]').textContent=`Added ${r.done}${r.skipped?.length?`, skipped ${r.skipped.length}`:''}.`; setTimeout(closeSheet, 1400); }
      catch(e){ root.querySelector('[data-cb-out]').textContent=e.message; }
    };
  }

  window.CampaignBuilderUI={renderPane, leadPanel, enrollLeads, back, isDirty:()=>S.view==='editor'&&S.dirty,
    // for tests
    _timeline:timeline, _nodeLabel:nodeLabel};
})();
