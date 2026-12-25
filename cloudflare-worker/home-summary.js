// ── Home summary (analytical Home, Phase 1) ──────────────────────────────────────────────────────
// The dashboard's Home used to download every lead of the account (up to 20,000, in pages, every
// minute) only to count and chart them — heavy for D1, slow to open. Home now shows one small
// summary (a few KB whatever the account's size): today's tiles, the last 6 months month by month
// (leads, won, lost, sources, stages), the pipeline, the team and short lists. It is built here from
// one compact read of the account's leads, stored in D1 (home_snapshots) and handed out again for
// SNAP_TTL_MS; the dashboard keeps it on the device and asks again only once per session.
//
// homeBuild(rows, {now, scopeEmail, waiting}) is pure (tested); rows come from leads_d1:
//   {id, stage, owner, phone, created_at, lead_date, via, channel, conv, score, hot, hot_text, name, reminder}

export const SNAP_TTL_MS=6*3600*1000;       // a stored summary is reused for 6 h
export const SNAP_MIN_REBUILD_MS=10*60*1000; // "refresh" rebuilds at most every 10 min
const TERMINAL=new Set(['consultation_booked', 'human_handover', 'visit_booked', 'appt_booked']);
export const isWon=s=>s==='won' || s==='converted' || (TERMINAL.has(s) && s!=='human_handover');
export const isLost=s=>s==='lost';
const ORIGINS=['instagram', 'chatwoot', 'manual', 'import', 'lead_ad', 'web', 'partner', 'calendar'];
// Same rule as the dashboard's leadOrigin().
export function homeOrigin(r){
  if(String(r.channel||'').toLowerCase()==='instagram' || String(r.phone||'').startsWith('ig:')) return 'instagram';
  const via=String(r.via||'').trim().toLowerCase();
  if(ORIGINS.includes(via)) return via;
  return String(r.conv||'').trim()?'chatwoot':'unknown';
}
const ymd=(ms)=>new Date(ms).toISOString().slice(0, 10);
const UAE=4*3600*1000;
// The months covered: this one and the 5 before (YYYY-MM), oldest first.
export function homeMonths(now){
  const d=new Date(now+UAE); const out=[];
  for(let i=5; i>=0; i--){ const m=new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()-i, 1)); out.push(m.toISOString().slice(0, 7)); }
  return out;
}

export function homeBuild(rows, {now=Date.now(), scopeEmail='', waiting=null}={}){
  const me=String(scopeEmail||'').trim().toLowerCase();
  const list=me?rows.filter(r=>String(r.owner||'').trim().toLowerCase()===me):rows;
  const months=homeMonths(now);
  const first=months[0];
  const today=ymd(now+UAE), yday=ymd(now+UAE-86400000), lastWeek=ymd(now+UAE-7*86400000);
  const mIdx=new Map(months.map((m, i)=>[m, i]));
  const blank=()=>months.map(()=>0);
  const monthly={leads:blank(), won:blank(), lost:blank()};
  const srcByMonth={};             // origin → [6]
  const stagesNow={}, team={};
  let total=0, open=0, hot=0, today_n=0, yday_n=0, lastweek_n=0, dueToday=0, overdue=0;
  const hotList=[], followList=[], recent=[];
  for(const r of list){
    total++;
    const stage=String(r.stage||'new');
    const day=String(r.lead_date||r.created_at||'').slice(0, 10);
    const won=isWon(stage), lost=isLost(stage);
    if(!won && !lost) open++;
    stagesNow[stage]=(stagesNow[stage]||0)+1;
    if(day===today) today_n++; else if(day===yday) yday_n++;
    if(day===lastWeek) lastweek_n++;
    const mi=mIdx.get(day.slice(0, 7));
    const origin=homeOrigin(r);
    if(mi!==undefined){
      monthly.leads[mi]++; if(won) monthly.won[mi]++; if(lost) monthly.lost[mi]++;
      (srcByMonth[origin]||(srcByMonth[origin]=blank()))[mi]++;
    }
    const owner=String(r.owner||'').trim().toLowerCase()||'(unassigned)';
    if(day>=first){
      const t=team[owner]||(team[owner]={leads:0, won:0, lost:0, open:0, month:0});
      t.leads++; if(won) t.won++; else if(lost) t.lost++; else t.open++;
      if(day.slice(0, 7)===months[5]) t.month++;
    }
    const isHot=(r.hot==='Yes' || r.score==='Hot') && !won && !lost;
    if(isHot){ hot++; hotList.push({id:r.id, name:r.name||'', stage, owner:r.owner||'', text:String(r.hot_text||'').slice(0, 60), at:day}); }
    const rem=String(r.reminder||'').slice(0, 10);
    if(rem && rem<=today && !TERMINAL.has(stage) && !won && !lost){
      if(rem<today) overdue++; else dueToday++;
      followList.push({id:r.id, name:r.name||'', stage, owner:r.owner||'', due:rem, overdue:rem<today});
    }
    recent.push({id:r.id, name:r.name||'', stage, origin, at:String(r.lead_date||r.created_at||'').slice(0, 16)});
  }
  hotList.sort((a, b)=>String(b.at).localeCompare(String(a.at)));
  followList.sort((a, b)=>a.due.localeCompare(b.due));
  recent.sort((a, b)=>String(b.at).localeCompare(String(a.at)) || b.id-a.id);
  const cur=5, prev=4;
  const sum=a=>a.reduce((x, y)=>x+y, 0);
  const won6=sum(monthly.won), lost6=sum(monthly.lost), leads6=sum(monthly.leads);
  return {
    v:1, built_at:new Date(now).toISOString(), scope:me?'mine':'all', months,
    tiles:{
      total, open, hot,
      today:today_n, yesterday:yday_n, same_day_last_week:lastweek_n,
      month:monthly.leads[cur], last_month:monthly.leads[prev],
      won_month:monthly.won[cur], won_last_month:monthly.won[prev],
      conversion_6m:leads6?Math.round(won6/leads6*1000)/10:0,
      followups_due:dueToday, followups_overdue:overdue,
      chats_waiting:waiting?.n??null, oldest_wait:waiting?.oldest??null,
    },
    monthly,
    sources:Object.fromEntries(Object.entries(srcByMonth).sort((a, b)=>sum(b[1])-sum(a[1]))),
    outcomes_6m:{won:won6, lost:lost6, open:leads6-won6-lost6},
    stages:Object.fromEntries(Object.entries(stagesNow).sort((a, b)=>b[1]-a[1]).slice(0, 12)),
    team:Object.entries(team).map(([owner, t])=>({owner, ...t, rate:t.leads?Math.round(t.won/t.leads*100):0}))
      .sort((a, b)=>b.leads-a.leads).slice(0, 15),
    lists:{hot:hotList.slice(0, 8), followups:followList.slice(0, 8), recent:recent.slice(0, 8)},
  };
}
