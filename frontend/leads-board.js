/* 🗂 Deal stage board beside the Leads list — desktop only (≥1200px wide).
   The List view gets a second pane: the same leads, grouped by stage, in compact columns.
   Both panes stay in step:
   • The board shows the leads the list's filters match (search, owner scope, saved views, tags,
     origin…). The board ignores only the stage filter, so every column stays visible.
   • Click a column header to filter the list to that stage (click again to clear). Columns the list
     is filtered to are highlighted.
   • Drag a card between columns, or drag a list row onto a column, to change the lead's stage.
     The change is saved through ncPatch like every other lead edit, and both panes redraw.
   • Clicking a card opens the lead (openDetail); opening a lead anywhere highlights its card and row.
   • Any lead edit saved elsewhere (detail pane, Chats, bulk bar, full Pipeline view) redraws the
     board, and so does the background leads refresh.
   Travel accounts are left out: their pipeline is the 📌 Status Board (pipelineUsesStatusBoard).
   The full-width board is still the 🗂 Pipeline view; "⛶ Full board" switches to it. */
(function(){
  const MQ=window.matchMedia('(min-width:1200px)');
  const PREF_KEY='lv_leads_side_board';
  const CARDS_PER_COL=40;
  const IDLE_DAYS=7;
  let _activeId=null, _dragId=null, _raf=0;

  function prefOn(){ try{ return localStorage.getItem(PREF_KEY)!=='off'; }catch(e){ return true; } }
  function setPref(on){ try{ localStorage.setItem(PREF_KEY, on?'on':'off'); }catch(e){} }
  function boardAllowed(){
    return MQ.matches && !(typeof pipelineUsesStatusBoard==='function' && pipelineUsesStatusBoard());
  }
  function listVisible(){
    const pg=$id('pageLeads');
    return pg && !pg.classList.contains('hidden') && typeof _leadsViewMode!=='undefined' && _leadsViewMode==='list';
  }

  // The list's leads with every filter but the stage one, so all columns keep their cards.
  function boardLeads(){
    const saved=_leadsFilter.stages;
    try{ _leadsFilter.stages=[]; return sortLeadsForView(applyLeadsViewFilter(allLeads)); }
    catch(e){ return allLeads.slice(); }
    finally{ _leadsFilter.stages=saved; }
  }

  function lastTouch(l){
    const t=Date.parse(l.LastMsgAt||l.UpdatedAt||l.Date||'');
    return isNaN(t)?0:t;
  }
  function idleBadge(l, stage){
    if(PIPELINE_CLOSED_IDS.has(stage)) return '';
    const t=lastTouch(l); if(!t) return '';
    const days=Math.floor((Date.now()-t)/86400000);
    return days>=IDLE_DAYS?`<span class="lb-idle" title="No activity for ${days} days">💤 ${days}d</span>`:'';
  }
  function sumValue(cards){
    const cur=new Set(); let sum=0;
    for(const l of cards){ const v=Number(l.DealValue); if(v>0){ sum+=v; cur.add(String(l.DealCurrency||'').trim()); } }
    if(!sum||cur.size>1) return '';
    return `${[...cur][0]||''} ${Math.round(sum).toLocaleString()}`.trim();
  }

  function cardHtml(l, stage){
    return `<div class="lb-card ${scoreCardClass(l.Score)} ${leadOriginClass(l)}${l.Id===_activeId?' lb-active':''}" draggable="true" data-id="${l.Id}"
      ondragstart="lbDragStart(event,${l.Id})" ondragend="lbDragEnd(event)" onclick="openDetail(${l.Id})">
      <div class="lb-name">${esc(leadDisplayName(l)||'Unknown')}</div>
      <div class="lb-meta">${scoreBadge(l.Score)}${l.DealValue?`<span class="lb-val">${esc(l.DealCurrency||'')} ${Number(l.DealValue).toLocaleString()}</span>`:''}${idleBadge(l, stage)}</div>
      ${l.Owner?`<div class="lb-owner">${esc(l.Owner)}</div>`:''}
    </div>`;
  }

  function render(){
    _raf=0;
    const view=$id('leadsListView'), aside=$id('leadsSideBoard');
    if(!view||!aside) return;
    const allowed=boardAllowed();
    const on=allowed&&prefOn();
    view.classList.toggle('lb-split', on);
    const showBtn=$id('leadsSideBoardShow');
    if(showBtn) showBtn.style.display=allowed&&!on?'':'none';
    if(!on){ aside.innerHTML=''; return; }
    if(!listVisible()) return;

    // Keep the rep's place: horizontal scroll of the board and vertical scroll of each column.
    const scroller=aside.querySelector('.lb-cols');
    const keepX=scroller?scroller.scrollLeft:0, keepY={};
    aside.querySelectorAll('.lb-col-body').forEach(b=>{ keepY[b.dataset.stage]=b.scrollTop; });

    const leads=boardLeads();
    const stages=pipelineBoardStages();
    const byStage=new Map(stages.map(s=>[s,[]]));
    for(const l of leads){ const s=l.Stage||'new'; if(byStage.has(s)) byStage.get(s).push(l); }
    const filtered=_leadsFilter.stages;
    const open=leads.filter(l=>byStage.has(l.Stage||'new')&&!PIPELINE_CLOSED_IDS.has(l.Stage||'new'));
    const openVal=sumValue(open);

    aside.innerHTML=`<div class="lb-hd">
        <div class="lb-title">🗂 Deal stages <span class="lb-sub">${open.length.toLocaleString()} open${openVal?' · '+esc(openVal):''}</span></div>
        <div class="lb-tools">
          ${filtered.length?`<button class="btn btn-secondary btn-sm" onclick="lbClearStage()" title="Show every stage in the list">✕ Stage filter</button>`:''}
          <button class="btn btn-secondary btn-sm" onclick="setLeadsViewMode('pipeline')" title="Open the full-width Pipeline">⛶ Full board</button>
          <button class="btn btn-secondary btn-sm" onclick="lbToggle(false)" title="Hide the board">✕</button>
        </div>
      </div>
      <div class="lb-hint">Click a stage to filter the list · drag a card or a list row onto a stage to move it</div>
      <div class="lb-cols">${stages.map(s=>{
        const cards=byStage.get(s);
        const val=sumValue(cards);
        const more=cards.length-CARDS_PER_COL;
        return `<div class="lb-col${filtered.includes(s)?' lb-on':''}${filtered.length&&!filtered.includes(s)?' lb-dim':''}" data-stage="${esc(s)}"
            ondragover="lbOver(event,this)" ondragleave="lbLeave(event,this)" ondrop="lbDrop(event,this)">
          <button class="lb-col-hd" onclick="lbFilterStage(this.parentNode.dataset.stage)" title="Show only this stage in the list">
            <span class="lb-col-name">${esc(stageLabel(s))}</span><span class="kb-hd-ct">${cards.length}</span>
          </button>
          ${val?`<div class="lb-col-val">${esc(val)}</div>`:''}
          <div class="lb-col-body" data-stage="${esc(s)}">${cards.slice(0,CARDS_PER_COL).map(l=>cardHtml(l,s)).join('')}
            ${more>0?`<button class="lb-more" onclick="lbFilterStage(this.closest('.lb-col').dataset.stage,true)">+${more} more — show in list</button>`:''}
          </div>
        </div>`;
      }).join('')}</div>`;

    const sc=aside.querySelector('.lb-cols'); if(sc) sc.scrollLeft=keepX;
    aside.querySelectorAll('.lb-col-body').forEach(b=>{ if(keepY[b.dataset.stage]) b.scrollTop=keepY[b.dataset.stage]; });
  }

  // Batched: several triggers in one tick (a save + a list redraw) draw the board once.
  function lbRefresh(){ if(!_raf) _raf=requestAnimationFrame(render); }
  function lbRefreshNow(){ if(_raf){ cancelAnimationFrame(_raf); _raf=0; } render(); }

  function redrawList(){ if(typeof renderLeadsCurrentView==='function') renderLeadsCurrentView(); }

  function lbFilterStage(stage, only){
    const f=_leadsFilter.stages, i=f.indexOf(stage);
    if(only){ _leadsFilter.stages=[stage]; }
    else if(i>=0) f.splice(i,1); else f.push(stage);
    // Keep the Filters panel's stage chips in step if it's open.
    if(typeof renderLeadsStageChips==='function' && $id('leadsAdvFilters')?.style.display!=='none') renderLeadsStageChips();
    if(typeof onLeadsFilterChange==='function') onLeadsFilterChange(); else redrawList();
    lbRefresh();
  }
  function lbClearStage(){
    _leadsFilter.stages=[];
    if(typeof renderLeadsStageChips==='function' && $id('leadsAdvFilters')?.style.display!=='none') renderLeadsStageChips();
    if(typeof onLeadsFilterChange==='function') onLeadsFilterChange(); else redrawList();
    lbRefresh();
  }

  function lbToggle(on){ setPref(on); lbRefreshNow(); }

  // Drag: board cards and list rows both start a drag carrying the lead id.
  function lbDragStart(e,id){
    _dragId=Number(id);
    try{ e.dataTransfer.setData('text/plain', String(id)); e.dataTransfer.effectAllowed='move'; }catch(_){}
    const el=e.currentTarget; setTimeout(()=>el&&el.classList.add('dragging'),0);
  }
  function lbDragEnd(e){ e.currentTarget?.classList.remove('dragging'); _dragId=null; document.querySelectorAll('.lb-col.over').forEach(c=>c.classList.remove('over')); }
  function lbOver(e,col){ if(_dragId==null) return; e.preventDefault(); col.classList.add('over'); }
  function lbLeave(e,col){ if(!col.contains(e.relatedTarget)) col.classList.remove('over'); }
  async function lbDrop(e,col){
    e.preventDefault(); col.classList.remove('over');
    const id=_dragId; _dragId=null;
    if(id==null) return;
    await lbMoveStage(id, col.dataset.stage);
  }

  async function lbMoveStage(id, stage){
    const lead=allLeads.find(l=>l.Id===id);
    if(!lead||(lead.Stage||'new')===stage) return;
    const prev=lead.Stage;
    lead.Stage=stage;
    redrawList(); lbRefreshNow();
    try{
      await ncPatch(`${CONFIG.NOCODB_BASE}/api/v2/tables/${CONFIG.LEADS_TABLE_ID}/records`,{Id:id,Stage:stage});
      if(typeof reportLeadQualityChange==='function') reportLeadQualityChange(id,{Stage:prev, DealValue:lead.DealValue, DealCurrency:lead.DealCurrency},{Stage:stage});
      if(typeof renderHome==='function') try{ renderHome(); }catch(_){}
      if(typeof showToast==='function') showToast(`✓ ${leadDisplayName(lead)||'Lead'} → ${stageLabel(stage)}`);
    }catch(err){
      lead.Stage=prev;
      redrawList(); lbRefreshNow();
      if(typeof showToast==='function') showToast('Could not move the lead: '+(err?.message||err),'err'); else alert('Could not move the lead: '+(err?.message||err));
    }
  }

  // The lead that's open anywhere is marked on the board and in the list.
  function lbFocus(id){
    _activeId=Number(id); window._lbActiveId=_activeId;
    document.querySelectorAll('#leadsSideBoard .lb-card.lb-active, #leadsList .lead-item.lb-active').forEach(el=>el.classList.remove('lb-active'));
    const card=document.querySelector(`#leadsSideBoard .lb-card[data-id="${_activeId}"]`);
    if(card){ card.classList.add('lb-active'); card.scrollIntoView({block:'nearest',inline:'nearest'}); }
    const chk=document.querySelector(`#leadsList .bulk-chk[data-id="${_activeId}"]`);
    chk?.closest('.lead-item')?.classList.add('lb-active');
  }

  // Hooks into the dashboard's own functions, so every path that opens or saves a lead reaches the board.
  if(typeof window.openDetail==='function'){
    const orig=window.openDetail;
    window.openDetail=function(id){ const r=orig.apply(this, arguments); try{ lbFocus(id); }catch(e){} return r; };
  }
  if(typeof window.ncPatch==='function'){
    const orig=window.ncPatch;
    window.ncPatch=async function(url, body){
      const r=await orig.apply(this, arguments);
      try{
        if(String(url).includes(`/tables/${CONFIG.LEADS_TABLE_ID}/records`)
           && [].concat(body||[]).some(x=>x&&('Stage' in x||'DealValue' in x||'DealCurrency' in x||'Owner' in x||'Score' in x||'Name' in x)))
          lbRefresh();
      }catch(e){}
      return r;
    };
  }
  MQ.addEventListener?.('change', lbRefresh);

  Object.assign(window,{lbRefresh, lbRefreshNow, lbToggle, lbFilterStage, lbClearStage, lbDragStart, lbDragEnd, lbOver, lbLeave, lbDrop, lbMoveStage, lbFocus});
})();
