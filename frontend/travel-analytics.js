/* ── 📈 INQUIRY ANALYTICS (travel "Today" page) ─────────────────────────────────────────────────
   One card on the travel Today home (travel-view.js renderTravelHomeScoped) answering "how many
   inquiries came in, when, from where, and how many turned into business?":
     • filters in one row — period (Today / This week / Last 7 days / This month / … / Custom),
       source, service category, agent and outcome; the choice is kept per browser.
     • headline tiles with the change against the period just before (same length).
     • a funnel Inquiries → Quoted → Won, inquiries per day (per hour for a single day, per week
       for long ranges) split open / won / lost, a weekday × hour heatmap of when they arrive,
       breakdowns by source / category / agent / destination, and plain-language suggestions.
     • CSV export of the inquiries behind the numbers.
   "Quoted" = the inquiry has a Trip (Agency booking with lead_id) or is Won. "Won" = isWonLead()
   or a linked Trip at advance paid / confirmed / completed. A teammate without full access sees
   their own leads only: withHomeScope() narrows allLeads before this runs.
   Uses dashboard.html globals: $id, esc, TODAY, openDetail, navigate, isWonLead, isLostLead,
   leadOrigin, LEAD_ORIGINS, teamMemberName, seesAllLeads, serviceCategoryIcon; travel-view.js
   tvDay, tvAddDays, tvShort, tvBookings, tvBookingLive. Bump ?v= on its <script> tag when changing. */

const TVA_KEY='lv_tva_filters';
const TVA_PERIODS=[
  ['today','Today'],['yesterday','Yesterday'],['week','This week'],['lastweek','Last week'],['7','Last 7 days'],
  ['month','This month'],['lastmonth','Last month'],['30','Last 30 days'],['90','Last 90 days'],['custom','Custom range…'],
];
const TVA_QUICK=['today','week','7','month','30'];
const TVA_DOW=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
let _tva=(()=>{ try{ return {period:'week',from:'',to:'',source:'',cat:'',agent:'',outcome:'',...JSON.parse(localStorage.getItem(TVA_KEY)||'{}')}; }catch(e){ return {period:'week',from:'',to:'',source:'',cat:'',agent:'',outcome:''}; } })();
function tvaSave(){ try{ localStorage.setItem(TVA_KEY,JSON.stringify(_tva)); }catch(e){} }

// Days are the same UTC calendar days TODAY and the other Today-page numbers use.
function tvaDowIdx(iso){ return (new Date(iso+'T00:00:00Z').getUTCDay()+6)%7; } // Mon=0
function tvaDiff(a,b){ return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/864e5); }
function tvaRange(){
  const t=TODAY, p=_tva.period, mStart=t.slice(0,7)+'-01';
  let from=t, to=t;
  if(p==='yesterday'){ from=to=tvAddDays(t,-1); }
  else if(p==='week'){ from=tvAddDays(t,-tvaDowIdx(t)); }
  else if(p==='lastweek'){ to=tvAddDays(t,-tvaDowIdx(t)-1); from=tvAddDays(to,-6); }
  else if(p==='7'){ from=tvAddDays(t,-6); }
  else if(p==='month'){ from=mStart; }
  else if(p==='lastmonth'){ to=tvAddDays(mStart,-1); from=to.slice(0,7)+'-01'; }
  else if(p==='30'){ from=tvAddDays(t,-29); }
  else if(p==='90'){ from=tvAddDays(t,-89); }
  else if(p==='custom'){
    const ok=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'');
    from=ok(_tva.from)?_tva.from:tvAddDays(t,-6); to=ok(_tva.to)?_tva.to:t;
    if(from>to) [from,to]=[to,from];
  }
  const days=tvaDiff(from,to)+1;
  return {from,to,days,prevTo:tvAddDays(from,-1),prevFrom:tvAddDays(from,-days)};
}
function tvaRangeLabel(r){
  if(r.from===r.to) return r.from===TODAY?'Today':tvShort(r.from);
  return `${tvShort(r.from)} – ${tvShort(r.to)}`;
}

// Per-build caches (reset at the start of each build): every lead's source and agent are worked out
// once, and each agent e-mail is looked up in the team list once, however many charts use them.
let _tvaSrcC=new Map(), _tvaAgentC=new Map();
function tvaResetCaches(){ _tvaSrcC=new Map(); _tvaAgentC=new Map(); }
function tvaAgent(l){
  const o=String(l.Owner||'').trim(); if(!o) return 'Unassigned';
  let n=_tvaAgentC.get(o); if(n===undefined){ n=typeof teamMemberName==='function'?teamMemberName(o):o; _tvaAgentC.set(o,n); }
  return n;
}
function tvaSource(l){
  let k=_tvaSrcC.get(l); if(k===undefined){ k=(typeof leadOrigin==='function'&&leadOrigin(l))||''; _tvaSrcC.set(l,k); }
  return k;
}
function tvaSourceLabel(k){ const o=typeof LEAD_ORIGINS!=='undefined'&&LEAD_ORIGINS[k]; return o?`${o.icon} ${o.label}`:'❔ Not recorded'; }
function tvaCat(l){ return String(l.ServiceCategory||'').trim()||'Uncategorised'; }
function tvaDest(l){ return String(l.Destination||'').trim(); }

// One pass over the bookings: which inquiries have a Trip, and which of those are booked.
function tvaTripIndex(){
  const quoted=new Set(), booked=new Set();
  for(const b of tvBookings()){
    const id=Number(b.lead_id); if(!id) continue;
    if(b.status==='cancelled'||b.status==='requested'||b.status==='contacted') { if(b.status==='cancelled'&&Number(b.sell_price)>0) quoted.add(id); continue; }
    quoted.add(id);
    if(['advance_paid','confirmed','completed'].includes(b.status)) booked.add(id);
  }
  return {quoted,booked,memo:new Map()};
}
function tvaOutcome(l,idx){
  const c=idx.memo&&idx.memo.get(l); if(c) return c;
  const o=tvaOutcomeCalc(l,idx); if(idx.memo) idx.memo.set(l,o); return o;
}
function tvaOutcomeCalc(l,idx){
  const id=Number(l.Id);
  const won=idx.booked.has(id)||(typeof isWonLead==='function'?isWonLead(l):['won','converted'].includes(l.Stage));
  const lost=!won&&(typeof isLostLead==='function'?isLostLead(l):l.Stage==='lost');
  return {won,lost,open:!won&&!lost,quoted:won||idx.quoted.has(id)};
}
// Leads passing every filter except the period.
function tvaMatch(l,idx){
  if(_tva.source&&tvaSource(l)!==(_tva.source==='-'?'':_tva.source)) return false;
  if(_tva.cat&&tvaCat(l)!==_tva.cat) return false;
  if(_tva.agent&&tvaAgent(l)!==_tva.agent) return false;
  if(_tva.outcome){ const o=tvaOutcome(l,idx); if(!o[_tva.outcome]) return false; }
  return true;
}

function tvaStats(leads,idx){
  const s={n:leads.length,won:0,lost:0,open:0,quoted:0};
  for(const l of leads){ const o=tvaOutcome(l,idx); if(o.won) s.won++; else if(o.lost) s.lost++; else s.open++; if(o.quoted) s.quoted++; }
  s.conv=s.n?s.won/s.n:0;
  return s;
}
function tvaGroup(leads,idx,keyFn){
  const m={};
  for(const l of leads){
    const k=keyFn(l); if(!k&&k!=='') continue;
    const r=m[k]||(m[k]={key:k,n:0,won:0,lost:0,open:0});
    const o=tvaOutcome(l,idx); r.n++; if(o.won) r.won++; else if(o.lost) r.lost++; else r.open++;
  }
  return Object.values(m).sort((a,b)=>b.n-a.n||b.won-a.won);
}
const tvaPct=(a,b)=>b?Math.round(a/b*100):0;

// Buckets for the volume chart: hours for one day, days up to ~2 months, else weeks (Mon start).
function tvaBuckets(r,leads,idx){
  const out=[];
  if(r.days===1){
    for(let h=0;h<24;h++) out.push({key:h,label:String(h).padStart(2,'0'),tip:`${String(h).padStart(2,'0')}:00–${String(h).padStart(2,'0')}:59`,n:0,won:0,lost:0,open:0});
    for(const l of leads){ const d=new Date(l.Date); const h=isNaN(d)||String(l.Date||'').length<=10?null:d.getHours(); if(h===null) continue; tvaAdd(out[h],l,idx); }
    return {unit:'hour',rows:out};
  }
  const weekly=r.days>62;
  const startOf=iso=>weekly?tvAddDays(iso,-tvaDowIdx(iso)):iso;
  for(let d=startOf(r.from), guard=0; d<=r.to&&guard<400; d=tvAddDays(d,weekly?7:1), guard++){ // guard: never hang the page
    out.push({key:d,label:weekly?tvShort(d):(r.days<=14?`${TVA_DOW[tvaDowIdx(d)]} ${Number(d.slice(8))}`:String(Number(d.slice(8)))),
      tip:weekly?`Week of ${tvShort(d)}`:`${TVA_DOW[tvaDowIdx(d)]}, ${tvShort(d)}`,n:0,won:0,lost:0,open:0,day:weekly?'':d});
  }
  const pos={}; out.forEach((b,i)=>pos[b.key]=i);
  for(const l of leads){ const i=pos[startOf(tvDay(l.Date))]; if(i!==undefined) tvaAdd(out[i],l,idx); }
  return {unit:weekly?'week':'day',rows:out};
}
function tvaAdd(b,l,idx){ const o=tvaOutcome(l,idx); b.n++; if(o.won) b.won++; else if(o.lost) b.lost++; else b.open++; }

function tvaDelta(cur,prev,{pts=false}={}){
  if(pts){ const d=Math.round((cur-prev)*100); if(!d) return `<span class="tva-d flat">± 0 pts</span>`; return `<span class="tva-d ${d>0?'up':'down'}">${d>0?'▲':'▼'} ${Math.abs(d)} pts</span>`; }
  if(!prev) return cur?`<span class="tva-d up">▲ new</span>`:`<span class="tva-d flat">—</span>`;
  const d=Math.round((cur-prev)/prev*100);
  if(!d) return `<span class="tva-d flat">± 0%</span>`;
  return `<span class="tva-d ${d>0?'up':'down'}">${d>0?'▲':'▼'} ${Math.abs(d)}%</span>`;
}

function tvaSuggestions(cur,prev,r,inRange,idx,bySource,byCat,byAgent){
  const tips=[];
  if(!cur.n) return ['No inquiries in this period — widen the range or clear a filter.'];
  if(prev.n){
    const d=Math.round((cur.n-prev.n)/prev.n*100);
    if(d<=-20) tips.push(`📉 Inquiries are down <b>${Math.abs(d)}%</b> on the previous ${r.days} day${r.days===1?'':'s'} — consider a Campaign or boosting your best ad.`);
    else if(d>=20) tips.push(`📈 Inquiries are up <b>${d}%</b> on the previous ${r.days} day${r.days===1?'':'s'} — make sure agents can keep up with replies.`);
  }
  const bestSrc=bySource.filter(s=>s.n>=3).sort((a,b)=>b.won/b.n-a.won/a.n)[0];
  if(bestSrc&&bestSrc.won) tips.push(`🏆 <b>${esc(tvaSourceLabel(bestSrc.key))}</b> converts best (${tvaPct(bestSrc.won,bestSrc.n)}%) — put more budget or effort there.`);
  const bigCat=byCat[0];
  if(bigCat&&bigCat.n>=3&&bigCat.key!=='Uncategorised'&&tvaPct(bigCat.won,bigCat.n)<tvaPct(cur.won,cur.n)) tips.push(`🗂️ <b>${esc(bigCat.key)}</b> is your biggest category but converts below average — review its quotes and follow-ups.`);
  const uncat=byCat.find(c=>c.key==='Uncategorised');
  if(uncat&&uncat.n/cur.n>=0.3) tips.push(`🏷️ ${tvaPct(uncat.n,cur.n)}% of inquiries have no service category — tag them so these reports stay useful.`);
  const unassigned=byAgent.find(a=>a.key==='Unassigned');
  if(unassigned&&unassigned.open) tips.push(`👤 <b>${unassigned.open}</b> open inquir${unassigned.open===1?'y has':'ies have'} no agent — assign ${unassigned.open===1?'it':'them'} so nobody waits.`);
  const stale=inRange.filter(l=>tvaOutcome(l,idx).open&&tvDay(l.Date)<=tvAddDays(TODAY,-3)&&!idx.quoted.has(Number(l.Id))).length;
  if(stale) tips.push(`⏳ <b>${stale}</b> open inquir${stale===1?'y is':'ies are'} 3+ days old without a quote — send a follow-up or close ${stale===1?'it':'them'} as lost.`);
  if(cur.quoted&&cur.won/cur.quoted<0.25&&cur.quoted>=4) tips.push(`💬 Only ${tvaPct(cur.won,cur.quoted)}% of quoted inquiries book — try faster quote follow-ups or a limited-time offer.`);
  // Peak arrival window (local time) — useful for shift planning.
  const hrs=new Array(24).fill(0);
  inRange.forEach(l=>{ const d=new Date(l.Date); if(!isNaN(d)&&String(l.Date||'').length>10) hrs[d.getHours()]++; });
  let best=-1,bestN=0; for(let h=0;h<24;h++){ const n=hrs[h]+hrs[(h+1)%24]; if(n>bestN){bestN=n;best=h;} }
  if(best>=0&&bestN>=3) tips.push(`🕘 Most inquiries arrive between <b>${String(best).padStart(2,'0')}:00 and ${String((best+2)%24).padStart(2,'0')}:00</b> — keep an agent online then.`);
  return tips.length?tips:['👍 Nothing needs attention — keep it up.'];
}

function tvaTable(title,rows,total,labelFn,emptyText){
  const max=Math.max(1,...rows.map(r=>r.n));
  const body=rows.slice(0,8).map(r=>`<tr><td class="tva-lbl">${labelFn(r.key)}</td>
      <td class="tva-share"><span class="tva-sbar"><i style="width:${r.n/max*100}%"></i></span></td>
      <td class="n">${r.n}</td><td class="n tva-won">${r.won}</td><td class="n"><b>${tvaPct(r.won,r.n)}%</b></td></tr>`).join('');
  const more=rows.length>8?`<div class="tv-meta" style="margin-top:6px">+ ${rows.length-8} more</div>`:'';
  return `<div class="tva-panel"><div class="tva-ptitle">${title}</div>
    ${rows.length?`<table class="tva-tbl"><thead><tr><th>Name</th><th></th><th class="n">Leads</th><th class="n">Won</th><th class="n">Conv.</th></tr></thead><tbody>${body}</tbody></table>${more}`:`<div class="tv-empty">${emptyText}</div>`}</div>`;
}

let _tvaMemo={key:'',html:''};
function tvaKey(leads){
  const b=tvBookings(); let last='';
  for(const l of leads){ const d=String(l.Date||''); if(d>last) last=d; }
  const sig=leads.reduce((h,l)=>(h*31+(Number(l.Id)||0)+String(l.Stage||'').length+String(l.Owner||'').length)|0,7);
  const bsig=b.reduce((h,x)=>(h*31+(Number(x.lead_id)||0)+String(x.status||'').length)|0,7);
  return [TODAY,JSON.stringify(_tva),leads.length,last,sig,b.length,bsig,typeof myEmail!=='undefined'?myEmail:''].join('|');
}
function tvAnalyticsHtml(allLeadsIn){
  const k=tvaKey(allLeadsIn||[]);
  if(_tvaMemo.key===k) return _tvaMemo.html;
  const html=tvaBuild(allLeadsIn);
  _tvaMemo={key:k,html};
  return html;
}
function tvaBuild(allLeadsIn){
  tvaResetCaches();
  const leads=allLeadsIn||[];
  const idx=tvaTripIndex();
  const r=tvaRange();
  // One pass: the cheap date check first, the filters only for leads inside either window.
  const inRange=[], inPrev=[];
  for(const l of leads){
    const d=tvDay(l.Date);
    if(d>=r.from&&d<=r.to){ if(tvaMatch(l,idx)) inRange.push(l); }
    else if(d>=r.prevFrom&&d<=r.prevTo){ if(tvaMatch(l,idx)) inPrev.push(l); }
  }
  const cur=tvaStats(inRange,idx), prev=tvaStats(inPrev,idx);
  const elapsed=Math.max(1,Math.min(r.days,tvaDiff(r.from,TODAY)+1)); // don't average over days that haven't happened yet

  // Filter options come from all leads (not just this period), so a choice never vanishes.
  const uniq=fn=>{ const set=new Set(); for(const l of leads) set.add(fn(l)); return [...set]; };
  const sources=uniq(tvaSource).sort((a,b)=>tvaSourceLabel(a).localeCompare(tvaSourceLabel(b)));
  const cats=uniq(tvaCat).sort();
  const agents=uniq(tvaAgent).sort();
  const showAgent=(typeof seesAllLeads!=='function'||seesAllLeads())&&agents.length>1;
  const sel=(key,label,opts)=>`<label class="tva-sel"><span>${label}</span><select onchange="tvaSet('${key}',this.value)" aria-label="${label}">
      <option value="">All</option>${opts.map(([v,l])=>`<option value="${esc(v)}"${_tva[key]===v?' selected':''}>${esc(l)}</option>`).join('')}</select></label>`;
  const anyFilter=_tva.source||_tva.cat||_tva.agent||_tva.outcome;

  const filters=`<div class="tva-filters">
      <div class="tva-seg" role="group" aria-label="Period">${TVA_QUICK.map(k=>`<button type="button" class="${_tva.period===k?'on':''}" onclick="tvaSet('period','${k}')">${TVA_PERIODS.find(p=>p[0]===k)[1]}</button>`).join('')}
        <select class="${TVA_QUICK.includes(_tva.period)?'':'on'}" aria-label="More periods" onchange="tvaSet('period',this.value)">
          <option value="" disabled${TVA_QUICK.includes(_tva.period)?' selected':''}>More ▾</option>
          ${TVA_PERIODS.filter(p=>!TVA_QUICK.includes(p[0])).map(([k,l])=>`<option value="${k}"${_tva.period===k?' selected':''}>${l}</option>`).join('')}</select></div>
      ${_tva.period==='custom'?`<div class="tva-custom"><input type="date" value="${r.from}" max="${TODAY}" aria-label="From" onchange="tvaSet('from',this.value)"><span>→</span><input type="date" value="${r.to}" max="${TODAY}" aria-label="To" onchange="tvaSet('to',this.value)"></div>`:''}
      ${sel('source','Source',sources.map(k=>[k||'-',tvaSourceLabel(k)]))}
      ${sel('cat','Category',cats.map(c=>[c,c]))}
      ${showAgent?sel('agent','Agent',agents.map(a=>[a,a])):''}
      ${sel('outcome','Outcome',[['open','Open'],['quoted','Quoted'],['won','Won'],['lost','Lost']])}
      ${anyFilter?`<button type="button" class="tva-clear" onclick="tvaClear()">✕ Clear filters</button>`:''}
    </div>`;

  const busiest=(()=>{ if(r.days===1) return null; const m={}; inRange.forEach(l=>{ const d=tvDay(l.Date); m[d]=(m[d]||0)+1; }); const e=Object.entries(m).sort((a,b)=>b[1]-a[1])[0]; return e?{d:e[0],n:e[1]}:null; })();
  const tile=(lbl,val,sub,extra='')=>`<div class="tva-tile${extra}"><div class="tva-tlbl">${lbl}</div><div class="tva-tval">${val}</div><div class="tva-tsub">${sub}</div></div>`;
  const prevLbl=`vs prev. ${r.days} day${r.days===1?'':'s'}`;
  const tiles=`<div class="tva-tiles">
      ${tile('Inquiries',cur.n,`${tvaDelta(cur.n,prev.n)} ${prevLbl}`)}
      ${tile('Conversion',cur.n?tvaPct(cur.won,cur.n)+'%':'—',`${tvaDelta(cur.conv,prev.conv,{pts:true})} · ${cur.won} won`)}
      ${tile('Quoted',cur.quoted,`${tvaPct(cur.quoted,cur.n)}% of inquiries`)}
      ${tile('Open',cur.open,'still in progress',cur.open?' warnish':'')}
      ${tile('Lost',cur.lost,`${tvaPct(cur.lost,cur.n)}% of inquiries`)}
      ${tile('Avg / day',r.days===1?cur.n:(cur.n/elapsed).toFixed(1),busiest?`busiest ${TVA_DOW[tvaDowIdx(busiest.d)]} ${tvShort(busiest.d)} (${busiest.n})`:'today so far')}
    </div>`;

  const fmax=Math.max(1,cur.n);
  const funnel=`<div class="tva-panel"><div class="tva-ptitle">Conversion funnel</div><div class="tva-funnel">
      ${[['Inquiries',cur.n,''],['Quoted',cur.quoted,cur.n?`${tvaPct(cur.quoted,cur.n)}% of inquiries`:''],['Won',cur.won,cur.quoted?`${tvaPct(cur.won,cur.quoted)}% of quoted`:'']]
        .map(([l,n,s])=>`<div class="tva-frow"><span class="lbl">${l}</span><div class="bar"><span style="width:${Math.max(n?3:0,n/fmax*100)}%"></span></div><span class="n">${n}</span><span class="s">${s}</span></div>`).join('')}
      </div><div class="tv-meta" style="margin-top:8px">Quoted = has a Trip or is won · Won = Won/Converted stage or a Trip paid / confirmed.</div></div>`;

  const B=tvaBuckets(r,inRange,idx);
  const bmax=Math.max(1,...B.rows.map(b=>b.n));
  const step=B.rows.length>16?Math.ceil(B.rows.length/12):1;
  const chart=`<div class="tva-panel tva-wide"><div class="tva-ptitle">Inquiries per ${B.unit}
        <span class="tva-legend"><span><i class="tva-k won"></i>Won</span><span><i class="tva-k open"></i>Open</span><span><i class="tva-k lost"></i>Lost</span></span></div>
      ${cur.n?`<div class="tva-chart" style="--cols:${B.rows.length}">
        <div class="tva-ymax">${bmax}</div>
        ${B.rows.map((b,i)=>`<div class="tva-col${b.day?' click':''}" style="--i:${i}" ${b.day?`onclick="tvaDrill('${b.day}')"`:''} data-tip="<b>${esc(b.tip)}</b><br>${b.n} inquir${b.n===1?'y':'ies'}${b.n?` · ${b.won} won · ${b.open} open · ${b.lost} lost`:''}${b.day?'<br><small>Click to see this day</small>':''}">
          <div class="tva-stack" style="height:${b.n/bmax*100}%">${b.lost?`<i class="lost" style="flex:${b.lost}"></i>`:''}${b.open?`<i class="open" style="flex:${b.open}"></i>`:''}${b.won?`<i class="won" style="flex:${b.won}"></i>`:''}</div>
          <span class="tva-x">${i%step===0?esc(b.label):''}</span></div>`).join('')}
      </div>`:'<div class="tv-empty">No inquiries in this period.</div>'}</div>`;

  // Weekday × hour heatmap (local time): when inquiries arrive.
  const heat=Array.from({length:7},()=>new Array(24).fill(0));
  let timed=0;
  inRange.forEach(l=>{ const s=String(l.Date||''); if(s.length<=10) return; const d=new Date(s); if(isNaN(d)) return; heat[(d.getDay()+6)%7][d.getHours()]++; timed++; });
  const hmax=Math.max(1,...heat.flat());
  const heatmap=`<div class="tva-panel tva-wide"><div class="tva-ptitle">When inquiries arrive <span class="tv-meta" style="font-weight:500">your local time</span></div>
      ${timed?`<div class="tva-heat"><span></span>${Array.from({length:24},(_,h)=>`<span class="hx">${h%3===0?String(h).padStart(2,'0'):''}</span>`).join('')}
        ${heat.map((row,di)=>`<span class="hy">${TVA_DOW[di]}</span>${row.map((n,h)=>`<i style="--a:${n?0.15+0.85*n/hmax:0};--h:${h+di}" data-tip="<b>${TVA_DOW[di]} ${String(h).padStart(2,'0')}:00</b><br>${n} inquir${n===1?'y':'ies'}"></i>`).join('')}`).join('')}
      </div>
      <div class="tva-scale"><span>Fewer</span><i style="--a:.15"></i><i style="--a:.4"></i><i style="--a:.7"></i><i style="--a:1"></i><span>More</span></div>`
      :'<div class="tv-empty">No timed inquiries in this period.</div>'}</div>`;

  const bySource=tvaGroup(inRange,idx,tvaSource);
  const byCat=tvaGroup(inRange,idx,tvaCat);
  const byAgent=tvaGroup(inRange,idx,tvaAgent);
  const byDest=tvaGroup(inRange.filter(tvaDest),idx,tvaDest);
  const catIcon=c=>c==='Uncategorised'?'🗂️':(typeof serviceCategoryIcon==='function'?serviceCategoryIcon(c):'🗂️');
  const tables=`<div class="tva-grid4">
      ${tvaTable('By source',bySource,cur.n,k=>esc(tvaSourceLabel(k)),'No inquiries.')}
      ${tvaTable('By category',byCat,cur.n,k=>`${catIcon(k)} ${esc(k)}`,'No inquiries.')}
      ${showAgent||byAgent.length>1?tvaTable('By agent',byAgent,cur.n,k=>esc(k),'No inquiries.'):''}
      ${tvaTable('Top destinations',byDest,cur.n,k=>`📍 ${esc(k)}`,'Add a Destination to inquiries to see this.')}
    </div>`;

  const tips=tvaSuggestions(cur,prev,r,inRange,idx,bySource,byCat,byAgent);
  const insights=`<div class="tva-panel tva-insights"><div class="tva-ptitle">💡 Suggestions</div><ul>${tips.map(t=>`<li>${t}</li>`).join('')}</ul></div>`;

  return `<div class="tva-head">
      <div><div class="card-title" style="margin:0">📈 Inquiry analytics</div>
        <div class="tv-meta">${esc(tvaRangeLabel(r))} · ${cur.n} inquir${cur.n===1?'y':'ies'}${anyFilter?' · filtered':''}</div></div>
      <div class="tva-hbtns"><button type="button" class="btn btn-secondary btn-sm" onclick="tvaExport()" ${cur.n?'':'disabled'}>⬇ Export CSV</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="navigate('leads')">Open inquiries →</button></div>
    </div>
    ${filters}${tiles}
    <div class="tva-row2">${chart}${funnel}</div>
    <div class="tva-row2">${heatmap}${insights}</div>
    ${tables}`;
}

function tvaScopedLeads(){
  const all=typeof allLeads!=='undefined'?allLeads:[];
  return typeof withHomeScope==='function'?withHomeScope(()=>allLeads):all;
}
function tvaRerender(){
  tvaSave();
  const card=$id('tvAnalytics');
  if(!card){ if(typeof renderTravelHome==='function') renderTravelHome(); return; }
  const focusSel=document.activeElement&&card.contains(document.activeElement)?(document.activeElement.getAttribute('aria-label')||''):'';
  card.style.minHeight=card.offsetHeight+'px'; // no jump while the new content goes in
  card.innerHTML=tvAnalyticsHtml(tvaScopedLeads());
  tvaAnimateIn(card);
  requestAnimationFrame(()=>{ card.style.minHeight=''; });
  if(focusSel){ const el=card.querySelector(`[aria-label="${CSS.escape(focusSel)}"]`); el?.focus({preventScroll:true}); }
}
function tvaSet(key,val){
  _tva[key]=val;
  if(key==='period'&&val==='custom'&&!_tva.from){ const r=tvaRange(); _tva.from=r.from; _tva.to=r.to; }
  tvaRerender();
}
function tvaClear(){ Object.assign(_tva,{source:'',cat:'',agent:'',outcome:''}); tvaRerender(); }
function tvaDrill(day){ Object.assign(_tva,{period:'custom',from:day,to:day}); tvaRerender(); }

function tvaExport(){
  tvaResetCaches();
  const leads=typeof allLeads!=='undefined'?(typeof homeScopedLeads==='function'?homeScopedLeads():allLeads):[];
  const idx=tvaTripIndex(), r=tvaRange();
  const rows=leads.filter(l=>{ const d=tvDay(l.Date); return d>=r.from&&d<=r.to&&tvaMatch(l,idx); });
  const q=v=>{ const s=String(v??''); return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s; };
  const head=['Date','Name','Phone','Source','Category','Destination','Agent','Stage','Quoted','Outcome'];
  const lines=[head.join(',')].concat(rows.map(l=>{ const o=tvaOutcome(l,idx);
    return [l.Date,l.Name,l.Phone,tvaSourceLabel(tvaSource(l)).replace(/^\S+\s/,''),tvaCat(l),tvaDest(l),tvaAgent(l),l.Stage,o.quoted?'Yes':'No',o.won?'Won':o.lost?'Lost':'Open'].map(q).join(','); }));
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['﻿'+lines.join('\n')],{type:'text/csv'}));
  a.download=`inquiries_${r.from}_to_${r.to}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

// One shared tooltip for every [data-tip] mark inside the card (bars, heatmap cells).
function tvaBindTips(root){
  if(!root||root.dataset.tvaTips) return;
  root.dataset.tvaTips='1';
  let tip=$id('tvaTip');
  if(!tip){ tip=document.createElement('div'); tip.id='tvaTip'; tip.className='tva-tip'; tip.setAttribute('role','tooltip'); document.body.appendChild(tip); }
  let pending=null;
  root.addEventListener('mousemove',e=>{
    if(pending){ pending=e; return; }
    pending=e;
    requestAnimationFrame(()=>{ const ev=pending; pending=null; tvaMoveTip(ev,root,tip); });
  },{passive:true});
  root.addEventListener('mouseleave',()=>{ tip.style.display='none'; });
}
function tvaMoveTip(e,root,tip){
  {
    const t=e.target.closest?.('[data-tip]');
    if(!t||!root.contains(t)){ tip.style.display='none'; return; }
    tip.innerHTML=t.dataset.tip; tip.style.display='block';
    const w=tip.offsetWidth, x=Math.min(window.innerWidth-w-8,e.clientX+14);
    tip.style.left=Math.max(8,x)+'px'; tip.style.top=(e.clientY+16)+'px';
  }
}

(function tvaInjectStyle(){
  if(document.getElementById('tvaStyle')) return;
  const st=document.createElement('style'); st.id='tvaStyle';
  st.textContent=`
#tvAnalytics{--won:#059669;--lost:#DC2626;--open:var(--ls,#C8D6D0);contain:layout paint}
/* Entrance (lazy reveal and filter changes): tiles rise in turn, bars grow from the baseline left to
   right, the funnel slides out, heatmap cells ripple in, panels fade up. Short (< .8s) and skipped
   entirely when the system asks for reduced motion. */
#tvAnalytics.tva-in .tva-tile,#tvAnalytics.tva-in .tva-panel{animation:tvaUp .45s cubic-bezier(.2,.7,.2,1) both}
#tvAnalytics.tva-in .tva-tile:nth-child(2){animation-delay:.04s}#tvAnalytics.tva-in .tva-tile:nth-child(3){animation-delay:.08s}
#tvAnalytics.tva-in .tva-tile:nth-child(4){animation-delay:.12s}#tvAnalytics.tva-in .tva-tile:nth-child(5){animation-delay:.16s}
#tvAnalytics.tva-in .tva-tile:nth-child(6){animation-delay:.2s}
#tvAnalytics.tva-in .tva-row2 .tva-panel{animation-delay:.12s}#tvAnalytics.tva-in .tva-grid4 .tva-panel{animation-delay:.22s}
#tvAnalytics.tva-in .tva-stack{animation:tvaGrow .5s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(.15s + min(var(--i,0),40) * 12ms);transform-origin:bottom}
#tvAnalytics.tva-in .tva-frow .bar span,#tvAnalytics.tva-in .tva-sbar i{animation:tvaSlide .6s cubic-bezier(.2,.8,.2,1) .2s both;transform-origin:left}
#tvAnalytics.tva-in .tva-heat i{animation:tvaPop .35s ease-out both;animation-delay:calc(.2s + var(--h,0) * 14ms)}
#tvAnalytics.tva-in .tva-insights li{animation:tvaUp .4s ease-out both}
#tvAnalytics.tva-in .tva-insights li:nth-child(2){animation-delay:.08s}#tvAnalytics.tva-in .tva-insights li:nth-child(3){animation-delay:.16s}
#tvAnalytics.tva-in .tva-insights li:nth-child(n+4){animation-delay:.24s}
@keyframes tvaUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes tvaGrow{from{transform:scaleY(0)}to{transform:none}}
@keyframes tvaSlide{from{transform:scaleX(0)}to{transform:none}}
@keyframes tvaPop{from{opacity:0;transform:scale(.4)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){#tvAnalytics.tva-in *{animation:none!important}}
/* Skeleton shaped like the card, so nothing jumps when it fills in */
.tva-sk{display:flex;flex-direction:column;gap:12px}
.tva-sk i{display:block;border-radius:10px;background:linear-gradient(90deg,var(--bg) 25%,var(--line) 50%,var(--bg) 75%) 0 0/200% 100%;animation:tvaShim 1.3s linear infinite}
.tva-sk .r{display:grid;gap:10px}
.tva-sk .t{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}.tva-sk .t i{height:84px}
.tva-sk .c{grid-template-columns:1.6fr 1fr}.tva-sk .c i{height:230px}
@media(max-width:1000px){.tva-sk .c{grid-template-columns:1fr}}
@keyframes tvaShim{to{background-position:-200% 0}}
@media(prefers-reduced-motion:reduce){.tva-sk i{animation:none}}
.tva-head{display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.tva-head>div:first-child{flex:1;min-width:200px}
.tva-hbtns{display:flex;gap:8px;flex-wrap:wrap}
.tva-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px;background:var(--bg);border:1px solid var(--line);border-radius:12px;margin-bottom:14px}
.tva-seg{display:inline-flex;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:3px;gap:2px;flex-wrap:wrap}
.tva-seg button,.tva-seg select{border:0;background:none;font:600 12.5px var(--body,Inter,sans-serif);color:var(--muted);padding:6px 11px;border-radius:7px;cursor:pointer}
.tva-seg select{appearance:none;-webkit-appearance:none;padding-right:11px}
.tva-seg button:hover,.tva-seg select:hover{color:var(--ink);background:var(--bg)}
.tva-seg .on{background:var(--accent);color:#fff}
.tva-seg select.on{background:var(--accent);color:#fff}
.tva-seg select option{color:var(--ink);background:var(--card)}
.tva-custom{display:inline-flex;align-items:center;gap:6px}
.tva-custom input{font:inherit;font-size:12.5px;padding:5px 8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink)}
.tva-sel{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);background:var(--card);border:1px solid var(--line);border-radius:9px;padding:0 4px 0 10px}
.tva-sel select{border:0;background:transparent;font:600 12.5px var(--body,Inter,sans-serif);color:var(--ink);padding:6px 4px;max-width:160px;cursor:pointer}
.tva-clear{border:0;background:none;color:var(--accent-ink);font:600 12.5px var(--body,Inter,sans-serif);cursor:pointer;padding:6px 8px}
.tva-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px}
.tva-tile{border:1px solid var(--line);border-radius:12px;padding:12px 14px;background:var(--card)}
.tva-tlbl{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.tva-tval{font:700 26px var(--disp);color:var(--ink);margin:4px 0 2px;line-height:1.1}
.tva-tile.warnish .tva-tval{color:#B45309}
.tva-tsub{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tva-d{font-weight:700}.tva-d.up{color:#047857}.tva-d.down{color:#B91C1C}.tva-d.flat{color:var(--muted)}
.tva-row2{display:grid;grid-template-columns:1.6fr 1fr;gap:12px;margin-bottom:12px}
@media(max-width:1000px){.tva-row2{grid-template-columns:1fr}}
.tva-panel{border:1px solid var(--line);border-radius:12px;padding:12px 14px;min-width:0;background:var(--card)}
.tva-ptitle{font:700 13px var(--disp);color:var(--ink);margin-bottom:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tva-legend{margin-left:auto;display:flex;gap:10px;font:500 11.5px var(--body,Inter,sans-serif);color:var(--muted)}
.tva-legend span{display:inline-flex;align-items:center;gap:5px}
.tva-k{width:10px;height:10px;border-radius:3px;display:inline-block}
.tva-k.won{background:var(--won)}.tva-k.open{background:var(--open)}.tva-k.lost{background:var(--lost)}
.tva-chart{position:relative;display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));align-items:end;gap:2px;height:180px;padding:14px 0 18px;border-bottom:1px solid var(--line);background:repeating-linear-gradient(to top,transparent 0,transparent calc(25% - 1px),var(--line) calc(25% - 1px),var(--line) 25%) 0 14px/100% calc(100% - 32px) no-repeat}
.tva-ymax{position:absolute;top:0;left:0;font:600 10px var(--mono);color:var(--muted)}
.tva-col{position:relative;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;border-radius:4px}
.tva-col:hover{background:var(--accent-soft)}
.tva-col.click{cursor:pointer}
.tva-stack{width:min(70%,26px);display:flex;flex-direction:column;gap:2px;border-radius:4px 4px 0 0;overflow:hidden;min-height:0}
.tva-stack i{display:block;min-height:2px}
.tva-stack i.won{background:var(--won)}.tva-stack i.open{background:var(--open)}.tva-stack i.lost{background:var(--lost)}
.tva-x{position:absolute;bottom:-17px;font:600 10px var(--mono);color:var(--muted);white-space:nowrap}
.tva-funnel{display:flex;flex-direction:column;gap:10px}
.tva-frow{display:grid;grid-template-columns:72px 1fr 40px;grid-template-rows:auto auto;column-gap:10px;align-items:center;font-size:12.5px}
.tva-frow .lbl{color:var(--muted);font-weight:600}
.tva-frow .bar{height:22px;background:var(--bg);border-radius:6px;overflow:hidden}
.tva-frow .bar span{display:block;height:100%;background:var(--accent);border-radius:0 4px 4px 0}
.tva-frow .n{text-align:right;font:700 13px var(--mono);color:var(--ink)}
.tva-frow .s{grid-column:2/4;font-size:11px;color:var(--muted)}
.tva-heat{display:grid;grid-template-columns:32px repeat(24,minmax(0,1fr));gap:2px;align-items:center}
.tva-heat .hx{font:600 9.5px var(--mono);color:var(--muted);text-align:left}
.tva-heat .hy{font:600 10.5px var(--body,Inter,sans-serif);color:var(--muted)}
.tva-heat i,.tva-scale i{display:block;aspect-ratio:1;max-height:18px;border-radius:3px;background:color-mix(in srgb,var(--accent) calc(var(--a)*100%),var(--bg))}
.tva-heat i:hover{outline:2px solid var(--accent-ink);outline-offset:-1px}
.tva-scale{display:flex;align-items:center;gap:4px;justify-content:flex-end;margin-top:8px;font-size:11px;color:var(--muted)}
.tva-scale i{width:14px;height:14px}
.tva-insights ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px}
.tva-insights li{font-size:12.8px;line-height:1.45;padding:8px 10px;background:var(--bg);border-radius:8px;color:var(--ink)}
.tva-grid4{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}
.tva-tbl{width:100%;border-collapse:collapse;font-size:12.5px}
.tva-tbl th{font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);text-align:left;font-weight:700;padding:0 4px 6px}
.tva-tbl td{padding:6px 4px;border-top:1px solid var(--line);color:var(--ink)}
.tva-tbl .n{text-align:right;font-family:var(--mono);white-space:nowrap}
.tva-tbl .tva-won{color:#047857}
.tva-lbl{max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tva-share{width:30%}
.tva-sbar{display:block;height:6px;background:var(--bg);border-radius:4px;overflow:hidden}
.tva-sbar i{display:block;height:100%;background:var(--accent);border-radius:4px}
.tva-tip{position:fixed;z-index:10000;display:none;pointer-events:none;background:#0B2540;color:#fff;font:12px/1.45 var(--body,Inter,sans-serif);padding:7px 10px;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.2);max-width:260px}
.tva-tip small{opacity:.75}
html.dark .tva-tip{background:#F1F5F9;color:#0B2540}
@media(max-width:640px){.tva-tval{font-size:22px}.tva-heat .hx{font-size:8px}.tva-lbl{max-width:110px}}
`;
  document.head.appendChild(st);
})();

// Today page: the top of the page paints first; the analytics card fills in on the next idle
// moment. A result that is already up to date is drawn straight away (no skeleton flash).
function tvaCachedHtml(leads){ return _tvaMemo.key&&_tvaMemo.key===tvaKey(leads||[])?_tvaMemo.html:''; }
const TVA_SKELETON=`<div class="tva-sk" role="status" aria-label="Loading inquiry analytics">
    <i style="height:38px;width:45%"></i><i style="height:48px"></i>
    <div class="r t"><i></i><i></i><i></i><i></i><i></i><i></i></div>
    <div class="r c"><i></i><i></i></div></div>`;
// Lazy: the card is only built when it scrolls near the screen (IntersectionObserver), then animates in.
let _tvaObs=null;
function tvaFillLater(leads){
  _tvaObs?.disconnect(); _tvaObs=null;
  const card=$id('tvAnalytics'); if(!card||!card.querySelector('.tva-sk')) return;
  const fill=()=>{
    _tvaObs?.disconnect(); _tvaObs=null;
    const c=$id('tvAnalytics'); if(!c||!c.querySelector('.tva-sk')) return;
    c.innerHTML=tvAnalyticsHtml(leads);
    tvaAnimateIn(c);
  };
  if(!('IntersectionObserver' in window)){ setTimeout(fill,30); return; }
  _tvaObs=new IntersectionObserver(es=>{ if(es.some(e=>e.isIntersecting)) { if(window.requestIdleCallback) window.requestIdleCallback(fill,{timeout:200}); else setTimeout(fill,16); } },{rootMargin:'200px 0px'});
  _tvaObs.observe(card);
}
// Replay the entrance and count the headline numbers up from 0.
function tvaAnimateIn(card){
  card.classList.remove('tva-in'); void card.offsetWidth; card.classList.add('tva-in');
  if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  card.querySelectorAll('.tva-tval').forEach((el,i)=>{
    const m=/^(\d+(?:\.(\d+))?)(%?)$/.exec(el.textContent.trim()); if(!m) return;
    const end=parseFloat(m[1]), dp=(m[2]||'').length, suf=m[3]; if(!end) return;
    const t0=performance.now()+i*40, dur=650;
    const step=t=>{
      if(!el.isConnected) return;
      const p=Math.min(1,Math.max(0,(t-t0)/dur)), e=1-Math.pow(1-p,3);
      el.textContent=(end*e).toFixed(dp)+suf;
      if(p<1) requestAnimationFrame(step);
    };
    el.textContent=(0).toFixed(dp)+suf; requestAnimationFrame(step);
  });
}
