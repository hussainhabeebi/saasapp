/* ── OPS EVENTS — Phase 1 monitoring: every platform error (reportOpsError in worker.js) is
   stored per client in D1 (ops_events), shown in that client's Health Check as "Platform errors",
   and sent to the operator's WhatsApp (OPS_ALERT_WHATSAPP) — throttled, so one broken thing
   firing on every message becomes one WhatsApp, not hundreds.

   Everything here is pure (no I/O) so it is easy to test; worker.js does the storing and sending. ── */

export const OPS_KEEP_DAYS=30;
// One WhatsApp per distinct error per hour, and never more than this many per hour in total.
export const OPS_WA_REPEAT_MS=60*60*1000;
export const OPS_WA_MAX_PER_HOUR=20;
// Health Check thresholds for errors in the last 24 h.
export const OPS_HEALTH_WARN=1, OPS_HEALTH_FAIL=20;

// Meta-approved UTILITY template for alerts outside WhatsApp's 24-hour reply window. A body may not
// start or end on a variable, and a variable may not hold new lines.
export const OPS_WA_TEMPLATE={
  name:'leadvyne_ops_alert', category:'UTILITY', language:'en',
  body:'Leadvyne monitoring alert: {{1}} - please check the admin panel.',
  example:['NocoDB is not answering (circuit open) for all accounts'],
};

// reportOpsError's `extra` names the client as clientId, cid or client_id depending on the caller.
export function opsClientIdOf(extra){
  if(!extra||typeof extra!=='object') return 0;
  const v=extra.clientId??extra.cid??extra.client_id??extra.clientID;
  const n=Number(v);
  return Number.isFinite(n)&&n>0?Math.trunc(n):0;
}

// The same error from different leads/rows/clients should count as one: ids, numbers, phone
// numbers and quoted values are taken out before comparing.
export function opsFingerprint(context, message=''){
  const firstLine=String(message||'').split('\n')[0];
  const norm=s=>String(s||'').toLowerCase()
    .replace(/https?:\/\/\S+/g, 'url')
    .replace(/["'`“”][^"'`“”]{0,80}["'`“”]/g, 'q')
    .replace(/\+?\d[\d\s-]*\d/g, 'n')
    .replace(/\b[0-9a-fn]{8,}\b/g, 'id')
    .replace(/\d+/g, 'n')
    .replace(/\s+/g, ' ').trim();
  return `${norm(context).slice(0, 120)}|${norm(firstLine).slice(0, 120)}`;
}

export function opsFirstLine(error){
  const msg=error?.message||String(error??'');
  return String(msg).split('\n')[0].slice(0, 500);
}

// Template variables can't hold new lines, tabs or 4+ spaces in a row, and are capped by Meta.
export function opsTemplateParam(text, max=900){
  return String(text||'').replace(/[\r\n\t]+/g, ' · ').replace(/ {2,}/g, ' ').trim().slice(0, max)||'-';
}

export function opsIst(ts){
  const d=new Date(ts||Date.now());
  if(isNaN(d)) return '';
  return d.toLocaleString('en-IN', {timeZone:'Asia/Kolkata', day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit', hour12:true})+' IST';
}

// One alert as a WhatsApp text: what broke, for whom, and the first line of the error.
export function opsAlertText({context, message, clientId, clientName, ts, repeats=0}){
  const who=clientId?`${clientName||'Client'} (#${clientId})`:'All accounts / platform';
  const lines=[
    '🚨 Leadvyne platform error',
    `Area: ${String(context||'unknown').slice(0, 200)}`,
    `Client: ${who}`,
    `Error: ${String(message||'').slice(0, 300)||'(no message)'}`,
    `Time: ${opsIst(ts)}`,
  ];
  if(repeats>0) lines.push(`Happened ${repeats} more time(s) in the last hour.`);
  return lines.join('\n');
}

// Summarise one client's ops_events rows ({context, message, fingerprint, created_at}, newest
// first) as a Health Check result.
export function opsHealthResult(rows=[], {hours=24}={}){
  const list=Array.isArray(rows)?rows:[];
  if(!list.length) return {status:'ok', detail:`No platform errors in the last ${hours} hours`};
  const groups=new Map();
  for(const r of list){
    const k=r.fingerprint||opsFingerprint(r.context, r.message);
    const g=groups.get(k)||{context:r.context, message:r.message, n:0, last:r.created_at};
    g.n++;
    if(String(r.created_at||'')>String(g.last||'')) g.last=r.created_at;
    groups.set(k, g);
  }
  const top=[...groups.values()].sort((a,b)=>b.n-a.n||String(b.last).localeCompare(String(a.last)));
  const n=list.length;
  const status=n>=OPS_HEALTH_FAIL?'fail':n>=OPS_HEALTH_WARN?'warn':'ok';
  return {
    status,
    detail:`${n} platform error(s) in the last ${hours} hours, ${top.length} different kind(s)`,
    hint:'These are errors inside Leadvyne itself while serving this account. The Leadvyne team is alerted automatically; if one keeps repeating, contact support with the error shown.',
    items:top.slice(0, 10).map(g=>({label:`${String(g.context||'').slice(0, 120)} · ${g.n}×`, detail:`${String(g.message||'').slice(0, 240)} — last ${opsIst(g.last)}`})),
  };
}

// The 02:00 UTC daily WhatsApp digest: each account's health status plus its platform errors.
// clients: [{id, name, status:'ok'|'warn'|'fail'|'', failed, warnings, errors}]
export function opsDigestText({clients=[], platformErrors=0, extraLines=[], now=new Date()}={}){
  const list=clients.filter(Boolean);
  const bad=list.filter(c=>c.status==='fail'||c.status==='warn'||c.errors>0)
    .sort((a,b)=>({fail:0, warn:1}[a.status]??2)-({fail:0, warn:1}[b.status]??2)||(b.errors||0)-(a.errors||0));
  const count=s=>list.filter(c=>c.status===s).length;
  const lines=[
    `📋 Leadvyne daily health report — ${opsIst(now)}`,
    `Accounts checked: ${list.length} · ✅ ${count('ok')} healthy · ⚠️ ${count('warn')} need attention · ❌ ${count('fail')} critical`,
  ];
  if(platformErrors) lines.push(`Platform errors (not tied to one account), last 24 h: ${platformErrors}`);
  for(const l of extraLines) if(l) lines.push(String(l));
  if(!bad.length) lines.push('', 'All accounts healthy, no platform errors in the last 24 h.');
  else{
    lines.push('');
    const icon={fail:'❌', warn:'⚠️'};
    for(const c of bad.slice(0, 25)){
      const bits=[];
      if(c.failed) bits.push(`${c.failed} failing`);
      if(c.warnings) bits.push(`${c.warnings} warning(s)`);
      if(c.errors) bits.push(`${c.errors} error(s) 24h`);
      lines.push(`${icon[c.status]||'•'} ${String(c.name||'Client').slice(0, 40)} (#${c.id}) — ${bits.join(', ')||'check'}`);
    }
    if(bad.length>25) lines.push(`…and ${bad.length-25} more. Open Admin → Clients, sort by health.`);
  }
  return lines.join('\n').slice(0, 4000);
}

/* ── Morning reports (08:00 UAE time) ──
   After the 02:00 UTC (06:00 UAE) health run, at 08:00 UAE the operator (OPS_ALERT_WHATSAPP)
   gets the all-accounts summary, then one health report per client with its platform errors.
   Client owners get nothing. Both templates are created automatically on the sending account. */
export const OPS_REPORT_TZ_OFFSET_H=4;     // UAE (Gulf Standard Time), no daylight saving
export const OPS_REPORT_HOUR=8;            // 08:00 UAE
export const OPS_REPORT_LATEST_HOUR=11;    // still sent if the minute cron missed 08:00, until 11:00

export const CLIENT_HEALTH_WA_TEMPLATE={
  name:'leadvyne_client_health', category:'UTILITY', language:'en',
  body:'Daily health report for client {{1}}: {{2}}. Checks: {{3}}. Platform errors in the last 24 hours: {{4}}. Problems: {{5}} - sent by Leadvyne monitoring.',
  example:['Acme Travels (#12)', 'Needs Attention', '12 passed, 1 failed, 2 warnings', '3', 'WhatsApp (Meta): access token expired'],
};

// The UAE date (YYYY-MM-DD) when the morning report is due at `now`, else ''.
export function opsReportDueDay(now=new Date()){
  const uae=new Date((now instanceof Date?now:new Date(now)).getTime()+OPS_REPORT_TZ_OFFSET_H*3600000);
  const h=uae.getUTCHours();
  return h>=OPS_REPORT_HOUR&&h<OPS_REPORT_LATEST_HOUR ? uae.toISOString().slice(0, 10) : '';
}

const STATUS_WORD={ok:'Healthy ✅', warn:'Needs Attention ⚠️', fail:'Critical ❌'};
export function clientHealthParts({clientName, report, errors=0, errorKinds=[]}){
  const t=report?.totals||{};
  const checks=report ? [`${t.passed||0} passed`, t.failed?`${t.failed} failed`:'', t.warnings?`${t.warnings} warning(s)`:''].filter(Boolean).join(', ') : 'not checked yet';
  return {
    name:String(clientName||'your account').slice(0, 60),
    status:report ? (STATUS_WORD[report.status]||report.status) : 'Not checked',
    checks,
    errors:String(Number(errors)||0)+(errorKinds.length?` (${errorKinds.slice(0, 3).join('; ')})`:''),
    problems:(report?.results||[]).filter(r=>r.status==='fail'||r.status==='warn')
      .sort((a, b)=>(a.status==='fail'?0:1)-(b.status==='fail'?0:1)).slice(0, 5)
      .map(r=>`${r.status==='fail'?'❌':'⚠️'} ${r.label}: ${String(r.detail||'').slice(0, 120)}`),
  };
}
// Template parameters, in the template's {{1}}…{{5}} order.
export function clientHealthParams(args){
  const p=clientHealthParts(args);
  const problems=p.problems.map(x=>x.replace(/^\S+ /, '')).join('; ')||'none';
  return [p.name, p.status, p.checks, p.errors, problems].map(x=>opsTemplateParam(x, 300));
}
// Plain-text version (used until Meta approves the template), with the problems listed.
export function clientHealthText(args){
  const p=clientHealthParts(args);
  const lines=[`🩺 Daily health report — ${p.name}`, `Status: ${p.status}`, `Checks: ${p.checks}`, `Platform errors (24 h): ${p.errors}`];
  if(p.problems.length) lines.push('', ...p.problems);
  return lines.join('\n');
}
