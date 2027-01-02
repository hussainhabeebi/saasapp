// Leadvyne Admin — pages: Overview, Needs attention, Client 360, Reports, Activity log, Admin team,
// and saved views for the Clients list. Loaded last; uses admin-ui.js (icons, dialogs, router) and
// the globals of admin-core.js / admin-users.js (allClients, billingData, adminApi, escHtml, …).
// Worker: admin-console.js (/admin/me, /admin/team, /admin/activity, /admin/reports/*).
'use strict';

// ── Shared data, loaded once per sign-in and refreshed on demand ────────────────────────────────
const AP = { usage: null, growth: null, activity: null, loading: {} };
async function apOnce(key, fn) {
  if (AP[key]) return AP[key];
  if (!AP.loading[key]) AP.loading[key] = fn().then(v => (AP[key] = v)).catch(e => { console.warn('[admin]', key, e.message); return null; }).finally(() => { delete AP.loading[key]; });
  return AP.loading[key];
}
const apBilling = () => billingData ? Promise.resolve(billingData) : apOnce('billingTmp', async () => (billingData = await adminApi('/admin/billing/overview')));
const apUsage = () => apOnce('usage', () => adminApi('/admin/reports/usage?days=30'));
const apGrowth = () => apOnce('growth', () => adminApi('/admin/reports/growth?months=12'));
const apClient = id => allClients.find(c => String(c.Id) === String(id));
const apBillRow = id => (billingData?.clients || []).find(c => String(c.Id) === String(id));
const apName = c => c ? (c.client_name || 'Client #' + c.Id) : 'Unknown client';
const DAY = 86400000;
const apDaysAgo = ts => ts ? Math.floor((Date.now() - new Date(ts).getTime()) / DAY) : null;
const apMoney = (v, cur) => fmtMoney(v, cur);
const apUsd = v => '$' + (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const apNum = v => (Number(v) || 0).toLocaleString('en-GB');
function apMonthKeys(n = 12) {
  const now = new Date(), out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
}
const apMonthLabel = k => new Date(k + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }) + (k.endsWith('-01') ? ' ' + k.slice(2, 4) : '');

// ── Needs attention ─────────────────────────────────────────────────────────────────────────────
// One rule per kind of problem. Severity: high = losing money or broken now; medium = will become
// a problem soon; low = worth a nudge.
const ATT_KINDS = {
  health: 'Integrations', payment: 'Payments', cancelling: 'Cancelling', trial: 'Trial ending', ai_trial: 'AI free period',
  inactive: 'No logins', setup: 'Setup stuck',
};
const SEV_RANK = { high: 0, medium: 1, low: 2 };
function apAttentionFor(c) {
  if (!c || c.active !== 'Yes') return null;
  const out = [];
  const h = clientHealth(c);
  if (h === 'fail' || h === 'warn') {
    const latest = healthLog(c).slice(-1)[0];
    const bad = (latest?.results || []).filter(r => r.status === (h === 'fail' ? 'fail' : 'warn')).map(r => r.label).slice(0, 3);
    out.push({ kind: 'health', sev: h === 'fail' ? 'high' : 'medium', text: (h === 'fail' ? 'Failing: ' : 'Warnings: ') + (bad.join(', ') || 'integration checks') });
  }
  const b = apBillRow(c.Id) || c;
  const st = String(b.plan_status || '').toLowerCase();
  if (['past_due', 'unpaid'].includes(st)) out.push({ kind: 'payment', sev: 'high', text: st === 'unpaid' ? 'Payment failed, subscription halted' : 'Payment past due' });
  else if (st === 'incomplete') out.push({ kind: 'payment', sev: 'medium', text: 'Subscription checkout not completed' });
  if (b.plan_cancel_at_period_end === 'Yes' && st !== 'canceled') out.push({ kind: 'cancelling', sev: 'medium', text: 'Cancels on ' + formatRenewDate(b.plan_renews_at) });
  if (st === 'trialing' && b.plan_renews_at) {
    const left = Math.ceil((new Date(b.plan_renews_at).getTime() - Date.now()) / DAY);
    if (left <= 7) out.push({ kind: 'trial', sev: left <= 2 ? 'high' : 'medium', text: left < 0 ? 'Trial ended' : `Trial ends in ${left} day${left === 1 ? '' : 's'}` });
  }
  if (isTrialExpired(c)) out.push({ kind: 'ai_trial', sev: 'medium', text: 'AI free period ended, no paid plan' });
  const signupAge = apDaysAgo(auSignupDate(c));
  const seen = apDaysAgo(c.last_seen);
  if (seen == null ? (signupAge == null || signupAge >= 7) : seen >= 14) out.push({ kind: 'inactive', sev: 'low', text: seen == null ? 'Never signed in' : `No logins for ${seen} days` });
  const o = auOnboarding(c);
  if (o.done < o.total && (signupAge == null || signupAge >= 7)) {
    const missing = o.steps.filter(s => s.done === false).map(s => s.label);
    if (missing.length) out.push({ kind: 'setup', sev: 'low', text: 'Not done: ' + missing.join(', ') });
  }
  if (!out.length) return null;
  out.sort((a, b) => SEV_RANK[a.sev] - SEV_RANK[b.sev]);
  return { c, reasons: out, sev: out[0].sev };
}
function apSnoozed() { try { return JSON.parse(localStorage.getItem('lv_admin_snooze') || '{}'); } catch (e) { return {}; } }
function apSnooze(id, days) {
  const s = apSnoozed();
  if (days) s[id] = Date.now() + days * DAY; else delete s[id];
  localStorage.setItem('lv_admin_snooze', JSON.stringify(s));
}
function apAttentionList({ withSnoozed = false } = {}) {
  const sn = apSnoozed();
  return allClients.map(apAttentionFor).filter(Boolean)
    .filter(x => withSnoozed || !(sn[x.c.Id] > Date.now()))
    .sort((a, b) => SEV_RANK[a.sev] - SEV_RANK[b.sev] || b.reasons.length - a.reasons.length || apName(a.c).localeCompare(apName(b.c)));
}
function apUpdateAttentionBadge() {
  const n = apAttentionList().filter(x => x.sev === 'high').length;
  document.getElementById('nav-attention-count').textContent = n ? String(n) : '';
}
let attKind = '';
function apAttentionRow(x, { compact = false } = {}) {
  const c = x.c;
  const reasons = x.reasons.map(r => `<span class="reason ${r.sev}">${escHtml(r.text)}</span>`).join('');
  const kinds = new Set(x.reasons.map(r => r.kind));
  const acts = compact ? '' : `<div class="att-acts">
      ${kinds.has('health') ? `<button class="btn-mini" data-att-health="${c.Id}">${icon('pulse')}Health</button>` : ''}
      ${kinds.has('payment') || kinds.has('cancelling') || kinds.has('trial') ? `<button class="btn-mini" data-att-bill="${c.Id}">${icon('card')}Billing</button>` : ''}
      ${kinds.has('inactive') || kinds.has('setup') ? `<button class="btn-mini" data-att-users="${c.Id}">${icon('users')}Users</button>` : ''}
      <button class="btn-mini" data-att-snooze="${c.Id}" title="Hide for 7 days">${icon('clock')}Snooze</button>
    </div>`;
  return `<div class="list-row att-row" data-att="${c.Id}">
    <span class="sev ${x.sev}">${x.sev}</span>
    <div class="grow"><a href="#/client/${c.Id}" class="att-name">${escHtml(apName(c))}</a> <span class="muted small mono">#${c.Id}</span><div>${reasons}</div></div>
    ${acts}</div>`;
}
function apWireAttention(root) {
  root.querySelectorAll('[data-att-health]').forEach(b => b.addEventListener('click', () => openHealthModal(b.dataset.attHealth)));
  root.querySelectorAll('[data-att-users]').forEach(b => b.addEventListener('click', () => openUsersModal(b.dataset.attUsers)));
  root.querySelectorAll('[data-att-bill]').forEach(b => b.addEventListener('click', async () => { await apBilling(); openBillModal(b.dataset.attBill); }));
  root.querySelectorAll('[data-att-snooze]').forEach(b => b.addEventListener('click', () => { apSnooze(b.dataset.attSnooze, 7); showToast('Snoozed for 7 days'); renderAttention(); apUpdateAttentionBadge(); }));
}
function renderAttention() {
  const all = apAttentionList();
  const snoozedN = apAttentionList({ withSnoozed: true }).length - all.length;
  const count = k => all.filter(x => x.reasons.some(r => r.kind === k)).length;
  document.getElementById('att-filters').innerHTML = `<div class="seg" id="att-seg">
      <button data-k="" class="${attKind ? '' : 'on'}">All ${all.length}</button>
      ${Object.entries(ATT_KINDS).filter(([k]) => count(k)).map(([k, l]) => `<button data-k="${k}" class="${attKind === k ? 'on' : ''}">${escHtml(l)} ${count(k)}</button>`).join('')}
    </div>${snoozedN ? `<button class="btn-mini" id="att-unsnooze">${icon('clock')}Show ${snoozedN} snoozed</button>` : ''}`;
  document.querySelectorAll('#att-seg button').forEach(b => b.addEventListener('click', () => { attKind = b.dataset.k; renderAttention(); }));
  document.getElementById('att-unsnooze')?.addEventListener('click', () => { localStorage.removeItem('lv_admin_snooze'); renderAttention(); apUpdateAttentionBadge(); });
  const list = attKind ? all.filter(x => x.reasons.some(r => r.kind === attKind)) : all;
  const box = document.getElementById('att-list');
  box.innerHTML = !allClients.length ? `<div class="card-box">${uiSkeletonRows(5)}</div>`
    : list.length ? `<div class="card-box flush">${list.map(x => apAttentionRow(x)).join('')}</div>`
    : uiEmpty('Nothing needs attention right now.', 'check');
  apWireAttention(box);
}
uiRegisterPage('attention', { title: 'Needs attention', el: 'attention-panel', icon: 'alert', onShow: () => { renderAttention(); if (!billingData) apBilling().then(() => uiCurrentPage === 'attention' && renderAttention()); } });

// ── Charts (inline SVG; palette validated with the dataviz checks, light and dark) ──────────────
// Columns grow from one baseline, ≤24 px wide, 4 px rounded top, 2 px gap between grouped bars,
// hairline grid, a tooltip on hover/focus, a legend for two or more series, and a table view.
function apBarChart(el, { keys, series, fmt = apNum }) {
  const W = Math.max(el.clientWidth || 600, 320), H = 220, pad = { l: 40, r: 8, t: 12, b: 26 };
  const max = Math.max(1, ...series.flatMap(s => s.values));
  const step = max <= 4 ? 1 : Math.pow(10, Math.floor(Math.log10(max / 4)));
  const nice = Math.ceil(max / (step * 4)) * step * 4;
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b, band = iw / keys.length;
  const bw = Math.min(24, (band * 0.7 - (series.length - 1) * 2) / series.length);
  const y = v => pad.t + ih - (v / nice) * ih;
  const grid = [0, .25, .5, .75, 1].map(f => { const v = nice * f, yy = y(v); return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}" class="ch-grid"/><text x="${pad.l - 6}" y="${yy + 4}" class="ch-ax" text-anchor="end">${escHtml(fmt(v))}</text>`; }).join('');
  const bars = keys.map((k, i) => {
    const gx = pad.l + band * i + (band - (bw * series.length + 2 * (series.length - 1))) / 2;
    const tip = `${apMonthLabel(k)}: ` + series.map(s => `${s.name} ${fmt(s.values[i])}`).join(' · ');
    const marks = series.map((s, j) => {
      const v = s.values[i], x = gx + j * (bw + 2), top = y(v), h = pad.t + ih - top;
      if (!v) return '';
      const r = Math.min(4, h, bw / 2);
      return `<path class="ch-bar s${j + 1}" d="M${x},${pad.t + ih}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${pad.t + ih}Z"/>`;
    }).join('');
    return `<g class="ch-col" tabindex="0" data-tip="${escHtml(tip)}"><rect x="${pad.l + band * i}" y="${pad.t}" width="${band}" height="${ih}" class="ch-hit"/>${marks}<text x="${pad.l + band * i + band / 2}" y="${H - 8}" class="ch-ax" text-anchor="middle">${escHtml(apMonthLabel(k))}</text></g>`;
  }).join('');
  const legend = series.length > 1 ? `<div class="ch-legend">${series.map((s, j) => `<span><i class="s${j + 1}"></i>${escHtml(s.name)}</span>`).join('')}</div>` : '';
  el.innerHTML = `${legend}<div class="ch-wrap"><svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${escHtml(series.map(s => s.name).join(' and '))} per month">${grid}<line x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}" class="ch-base"/>${bars}</svg><div class="ch-tip hidden"></div></div>`;
  const tipEl = el.querySelector('.ch-tip');
  el.querySelectorAll('.ch-col').forEach(g => {
    const show = () => { tipEl.textContent = g.dataset.tip; tipEl.classList.remove('hidden'); const r = g.getBoundingClientRect(), wr = el.querySelector('.ch-wrap').getBoundingClientRect(); tipEl.style.left = Math.min(Math.max(r.left - wr.left + r.width / 2, 80), wr.width - 80) + 'px'; g.classList.add('hover'); };
    const hide = () => { tipEl.classList.add('hidden'); g.classList.remove('hover'); };
    g.addEventListener('mouseenter', show); g.addEventListener('focus', show);
    g.addEventListener('mouseleave', hide); g.addEventListener('blur', hide);
  });
}
function apSignupsByMonth(keys) {
  const counts = Object.fromEntries(keys.map(k => [k, 0]));
  for (const c of allClients) { const d = auSignupDate(c); const k = d ? new Date(d).toISOString().slice(0, 7) : null; if (k in counts) counts[k]++; }
  return keys.map(k => counts[k]);
}

// ── Overview ────────────────────────────────────────────────────────────────────────────────────
function apKpi(label, value, note = '', cls = '', link = '') {
  return `<${link ? `a href="${link}"` : 'div'} class="kpi ${cls} ${link ? 'kpi-link' : ''}"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div>${note ? `<div class="kpi-note">${note}</div>` : ''}</${link ? 'a' : 'div'}>`;
}
async function renderOverview() {
  const body = document.getElementById('ov-body');
  const keys = apMonthKeys(12), thisM = keys[11], lastM = keys[10];
  const signups = apSignupsByMonth(keys);
  const active = allClients.filter(c => c.active === 'Yes').length;
  const att = apAttentionList();
  const high = att.filter(x => x.sev === 'high').length;
  const s = billingData?.summary, mrr = Object.entries(s?.mrr || {});
  const usage = AP.usage;
  const delta = signups[11] - signups[10];
  const kpis = [
    ...(s ? (mrr.length ? mrr.map(([cur, v]) => apKpi(`MRR · ${escHtml(cur)}`, apMoney(v, cur), `ARR ${apMoney(v * 12, cur)}`, '', '#/billing')) : [apKpi('MRR', '—', 'no paid plans yet', '', '#/billing')]) : [apKpi('MRR', '<span class="skel skel-line" style="width:80px;display:inline-block"></span>')]),
    apKpi('Paying', s ? s.paying : '—', s ? `${s.trialing} trialing` : '', '', '#/billing'),
    apKpi('Active clients', allClients.length ? active : '—', allClients.length ? `of ${allClients.length} accounts` : '', '', '#/clients'),
    apKpi('New this month', allClients.length ? signups[11] : '—', allClients.length ? `<span class="delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}">${delta > 0 ? '+' : ''}${delta}</span> vs ${apMonthLabel(lastM)}` : ''),
    apKpi('Needs attention', allClients.length ? att.length : '—', high ? `${high} urgent` : 'none urgent', high ? 'warn' : '', '#/attention'),
    apKpi('At risk revenue', s ? s.at_risk : '—', 'past due or halted', s?.at_risk ? 'warn' : '', '#/billing'),
    apKpi('AI cost · 30 days', usage ? apUsd(usage.totals.ai_cost_usd) : '—', usage ? `${apNum(usage.totals.ai_calls)} AI calls` : 'estimate, USD', '', '#/reports'),
  ];
  const trials = (billingData?.clients || []).filter(c => c.plan_status === 'trialing' && c.plan_renews_at && new Date(c.plan_renews_at).getTime() - Date.now() < 14 * DAY)
    .sort((a, b) => new Date(a.plan_renews_at) - new Date(b.plan_renews_at)).slice(0, 6);
  const topAi = usage ? Object.entries(usage.clients).sort((a, b) => b[1].ai_cost_usd - a[1].ai_cost_usd).filter(([, v]) => v.ai_cost_usd > 0).slice(0, 6) : null;
  const acts = AP.activity;
  body.innerHTML = `
    <div class="kpi-grid kpi-grid-lg">${kpis.join('')}</div>
    <div class="grid-2">
      <div class="card-box"><h3>New accounts per month <span class="muted small">last 12 months</span></h3><div id="ov-ch-signups" class="chart"></div></div>
      <div class="card-box"><h3>Subscriptions started and cancelled <span class="muted small">from gateway events</span></h3><div id="ov-ch-subs" class="chart">${AP.growth ? '' : uiSkeletonRows(6)}</div></div>
    </div>
    <div class="grid-2" style="margin-top:1rem">
      <div class="card-box flush"><div class="box-head"><h3>Needs attention</h3><a href="#/attention" class="small">See all ${att.length}</a></div>
        ${!allClients.length ? `<div style="padding:1rem">${uiSkeletonRows(4)}</div>` : att.length ? att.slice(0, 6).map(x => apAttentionRow(x, { compact: true })).join('') : `<div class="list-row muted">${CHECK_ICON.ok} Nothing needs attention.</div>`}</div>
      <div class="card-box flush"><div class="box-head"><h3>Trials ending in the next 14 days</h3><a href="#/billing" class="small">Subscriptions</a></div>
        ${!billingData ? `<div style="padding:1rem">${uiSkeletonRows(3)}</div>` : trials.length ? trials.map(t => `<a class="list-row link" href="#/client/${t.Id}"><div class="grow"><b>${escHtml(t.client_name || '#' + t.Id)}</b><div class="sub">${escHtml(t.plan_name || '')}</div></div><span class="small">${formatRenewDate(t.plan_renews_at)}</span></a>`).join('') : '<div class="list-row muted">No trials ending soon.</div>'}</div>
      <div class="card-box flush"><div class="box-head"><h3>Highest AI cost · 30 days</h3><a href="#/reports" class="small">Usage report</a></div>
        ${!topAi ? `<div style="padding:1rem">${uiSkeletonRows(3)}</div>` : topAi.length ? topAi.map(([id, v]) => `<a class="list-row link" href="#/client/${id}"><div class="grow"><b>${escHtml(apName(apClient(id)))}</b><div class="sub">${apNum(v.ai_calls)} calls · ${apNum(v.ai_tokens)} tokens</div></div><span class="num">${apUsd(v.ai_cost_usd)}</span></a>`).join('') : '<div class="list-row muted">No AI usage recorded.</div>'}</div>
      <div class="card-box flush"><div class="box-head"><h3>Recent admin activity</h3><a href="#/activity" class="small">Activity log</a></div>
        ${!acts ? `<div style="padding:1rem">${uiSkeletonRows(3)}</div>` : acts.length ? acts.slice(0, 6).map(apActivityRow).join('') : '<div class="list-row muted">Nothing yet.</div>'}</div>
    </div>`;
  const ch1 = document.getElementById('ov-ch-signups');
  if (allClients.length) apBarChart(ch1, { keys, series: [{ name: 'New accounts', values: signups }] }); else ch1.innerHTML = uiSkeletonRows(6);
  if (AP.growth) apBarChart(document.getElementById('ov-ch-subs'), { keys: AP.growth.months.map(m => m.month), series: [{ name: 'Started', values: AP.growth.months.map(m => m.new) }, { name: 'Cancelled', values: AP.growth.months.map(m => m.churn) }] });
  apWireAttention(body);
}
function apActivityRow(a) {
  const c = a.client_id ? apClient(a.client_id) : null;
  const bad = Number(a.status) >= 400;
  return `<div class="list-row"><span class="sdot ${bad ? 'fail' : 'ok'}"></span><div class="grow"><b>${escHtml(a.actor_name || a.actor || 'Admin')}</b> ${escHtml(a.summary || '')}${a.client_id ? ` · <a href="#/client/${a.client_id}">${escHtml(c ? apName(c) : '#' + a.client_id)}</a>` : ''}<div class="sub">${escHtml(uiTimeAgo(a.at))}${bad ? ` · refused or failed (${a.status})` : ''}</div></div></div>`;
}
uiRegisterPage('overview', { title: 'Overview', el: 'overview-panel', icon: 'home', onShow: () => {
  renderOverview();
  const again = () => uiCurrentPage === 'overview' && renderOverview();
  apBilling().then(again); apUsage().then(again); apGrowth().then(again);
  adminApi('/admin/activity?limit=8').then(d => { AP.activity = d.items || []; again(); }).catch(() => { AP.activity = []; again(); });
} });

// ── Client 360 ──────────────────────────────────────────────────────────────────────────────────
let c360Id = null;
const c360Cache = {};
function c360Header(c) {
  const b = apBillRow(c.Id);
  const plan = c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? PLAN_TIER_LABELS[c.plan_tier] : 'Legacy — unlimited';
  const aiOff = isAiOff(c);
  return `<div class="c360-head">
    <a href="#/clients" class="back small">${icon('chevronLeft', 14)}All clients</a>
    <div class="page-head">
      <div class="grow">
        <h2>${escHtml(apName(c))} <span class="muted small mono">#${c.Id}</span></h2>
        <div class="muted small">${escHtml(c.authentik_email || '')}${c.industry ? ' · ' + escHtml(c.industry) : ''}</div>
        <div class="status-row" style="margin-top:.5rem">
          ${c.active === 'Yes' ? '<span class="badge badge-active">Active</span>' : '<span class="badge badge-suspended">Suspended</span>'}
          <span class="chip plan-chip ${c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? '' : 'legacy'}">${escHtml(plan)}</span>
          ${b ? providerBadge(b.provider) + ' ' + statusBadge(b.plan_status) : ''}
          ${healthChip(c)}${auSetupChip(c)}${auTagChips(c)}
          ${aiOff ? '<span class="chip ai-chip-off">AI agents off</span>' : isTrialExpired(c) ? '<span class="chip ai-chip-expired">AI free period ended</span>' : ''}
        </div>
      </div>
      <div class="c360-acts">
        <button class="btn-mini primary" data-c="impersonate">${icon('login')}Log in as client</button>
        <button class="btn-mini" data-c="edit">${icon('edit')}Edit</button>
        <button class="btn-mini" data-c="users">${icon('users')}Users</button>
        <button class="btn-mini" data-c="health">${icon('pulse')}Health</button>
        <button class="btn-mini" data-c="warec">${icon('chat')}Recover WhatsApp</button>
        <button class="btn-mini" data-c="ai">${icon('bot')}${aiOff ? 'AI on' : 'AI off'}</button>
        <button class="btn-mini" data-c="status">${icon(c.active === 'Yes' ? 'pause' : 'play')}${c.active === 'Yes' ? 'Suspend' : 'Activate'}</button>
        <button class="btn-mini danger owner-only" data-c="delete">${icon('trash')}Delete</button>
      </div>
    </div></div>`;
}
function c360WireHeader(c) {
  const id = c.Id;
  const map = {
    impersonate: () => auImpersonate(id), edit: () => openEditModal(id), users: () => openUsersModal(id), health: () => openHealthModal(id),
    warec: () => openWaRecoverModal(id), ai: () => toggleAiAgents(id, isAiOff(c)), status: () => toggleStatus(id, c.active === 'Yes' ? 'suspend' : 'activate'), delete: () => openDeleteModal(id),
  };
  document.querySelectorAll('#c360 [data-c]').forEach(b => b.addEventListener('click', () => map[b.dataset.c]?.()));
  document.querySelectorAll('#c360 [data-health]').forEach(b => b.addEventListener('click', () => openHealthModal(b.dataset.health)));
}
const kv = rows => `<dl class="kv">${rows.filter(Boolean).map(([k, v]) => `<dt>${escHtml(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
function c360Body(c) {
  const cache = c360Cache[c.Id] || {};
  const ins = cache.insights, b = apBillRow(c.Id), u = AP.usage?.clients?.[c.Id];
  const latest = healthLog(c).slice(-1)[0];
  const counts = { fail: 0, warn: 0, ok: 0, off: 0 };
  (latest?.results || []).forEach(r => { if (r.status in counts) counts[r.status]++; });
  const note = adminNotes[c.Id] || {};
  const canBill = ['owner', 'finance'].includes(document.body.dataset.role || 'owner');
  const loading = `<div>${uiSkeletonRows(3)}</div>`;
  return `<div class="grid-3">
    <div class="card-box"><h3>${icon('briefcase')}Account</h3>${kv([
      ['Signed up', escHtml(auFmtDate(auSignupDate(c)) || '—')],
      ['Last seen', escHtml(formatLastSeen(c.last_seen))],
      ['WhatsApp', c.wa_phone_id ? `${CHECK_ICON.ok}${escHtml(c.wa_display_phone || c.phone || 'connected')}` : `${CHECK_ICON.warn}not connected`],
      ['Chatwoot', c.chatwoot_account_id ? `account ${escHtml(c.chatwoot_account_id)}${c.chatwoot_inbox_id ? ', inbox ' + escHtml(c.chatwoot_inbox_id) : ''}` : 'not connected'],
      ['Language', escHtml(c.language || '—')],
      ['Team', `${auUserCount(c)} login${auUserCount(c) === 1 ? '' : 's'}`],
      ['Modules', [c.accounting_enabled === 'Yes' && 'Accounting', c.ceo_bot_enabled === 'Yes' && 'CEO Bot', c.ai_assistant_enabled === 'Yes' && 'AI Assistant'].filter(Boolean).join(', ') || 'none'],
    ])}</div>
    <div class="card-box"><h3>${icon('chart')}This month</h3>${!ins ? loading : ins.error ? `<p class="muted small">${escHtml(ins.error)}</p>` : `
      <div class="mini-stats">
        <div><b>${ins.leads?.this_month ?? '—'}</b><span>new leads</span></div>
        <div><b>${ins.leads?.total ?? '—'}</b><span>leads in total</span></div>
        <div><b>${ins.messages?.this_month ?? '—'}</b><span>messages</span></div>
        <div><b class="${ins.messages?.errors_this_month ? 'bad' : ''}">${ins.messages?.errors_this_month ?? '—'}</b><span>errors</span></div>
        <div><b>${ins.users?.active_7d ?? 0}/${ins.users?.total ?? 0}</b><span>users active 7d</span></div>
      </div>
      ${(ins.users?.inactive || []).length ? `<div class="muted small" style="margin-top:.6rem">Not signing in: ${ins.users.inactive.slice(0, 5).map(p => escHtml(p.name || p.email)).join(', ')}${ins.users.inactive.length > 5 ? '…' : ''}</div>` : ''}
      <div class="steps">${(ins.onboarding?.steps || []).map(s => `<span class="step">${s.done ? CHECK_ICON.ok : s.done === null ? CHECK_ICON.off : CHECK_ICON.warn}${escHtml(s.label)}</span>`).join('')}</div>`}</div>
    <div class="card-box"><h3>${icon('card')}Subscription</h3>${!billingData ? loading : b ? kv([
      ['Gateway', providerBadge(b.provider)], ['Plan', escHtml(b.plan_name || '—')], ['Status', statusBadge(b.plan_status) + (b.plan_cancel_at_period_end === 'Yes' && b.plan_status !== 'canceled' ? ' <span class="small" style="color:var(--warn)">won\'t renew</span>' : '')],
      [b.plan_cancel_at_period_end === 'Yes' ? 'Ends' : 'Renews', escHtml(formatRenewDate(b.plan_renews_at))],
      ['MRR', b.mrr && b.plan_status === 'active' ? apMoney(b.mrr, b.currency) : '—'], ['WA credits', apNum(b.wa_credits_balance)],
    ]) + (canBill ? `<button class="btn-mini primary" data-c360-bill style="margin-top:.75rem">${icon('card')}Manage subscription</button>` : '') : '<p class="muted small">No billing record.</p>'}</div>
    <div class="card-box"><h3>${icon('bot')}Usage · 30 days</h3>${!AP.usage ? loading : u ? kv([
      ['AI calls', apNum(u.ai_calls)], ['Tokens', apNum(u.ai_tokens)], ['AI cost (est.)', apUsd(u.ai_cost_usd) + (u.unpriced_calls ? ` <span class="muted small">+${apNum(u.unpriced_calls)} unpriced calls</span>` : '')],
      ['Bot replies', apNum(u.bot_replies) + (u.bot_failed ? ` <span class="small" style="color:var(--bad)">${apNum(u.bot_failed)} failed</span>` : '')], ['Templates sent', apNum(u.template_sends)],
      ['Top model', escHtml(Object.entries(u.models || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || '—')],
    ]) : '<p class="muted small">No AI, bot or template usage in the last 30 days.</p>'}</div>
    <div class="card-box"><h3>${icon('pulse')}Health</h3>
      ${latest ? `<div class="health-sum">${['fail', 'warn', 'ok', 'off'].filter(k => counts[k]).map(k => `<span class="${k}">${counts[k]} ${CHECK_WORD[k]}</span>`).join('')}</div>
        ${(latest.results || []).filter(r => r.status === 'fail' || r.status === 'warn').slice(0, 4).map(r => `<div class="check-row ${r.status}">${CHECK_ICON[r.status]}<div class="check-main"><b>${escHtml(r.label || r.key)}</b><div class="muted small">${escHtml(r.detail || '')}</div></div></div>`).join('')}
        <div class="muted small">Checked ${escHtml(uiTimeAgo(latest.ts))}</div>` : '<p class="muted small">No health check has run yet.</p>'}
      <button class="btn-mini" data-c="health" style="margin-top:.6rem">${icon('pulse')}Open health checks</button></div>
    <div class="card-box"><h3>${icon('edit')}Notes and tags <span class="muted small">only admins see these</span></h3>
      <textarea id="c360-notes" class="c360-notes" placeholder="Context for the team: who to call, what was promised…">${escHtml(note.notes || '')}</textarea>
      <input id="c360-tags" class="c360-tags" placeholder="Tags, separated by commas" value="${escHtml((note.tags || []).join(', '))}">
      <div class="filter-bar" style="margin:.5rem 0 0"><button class="btn-mini primary" id="c360-notes-save">Save notes</button><span class="muted small">${note.updated_at ? 'Saved ' + escHtml(uiTimeAgo(note.updated_at)) : ''}</span></div></div>
  </div>
  <div class="grid-2" style="margin-top:1rem">
    <div class="card-box flush"><div class="box-head"><h3>Billing events</h3><a href="#/api" class="small">All events</a></div>${!cache.events ? `<div style="padding:1rem">${uiSkeletonRows(3)}</div>` : cache.events.length ? cache.events.slice(0, 12).map(e => `<div class="list-row"><div class="grow"><span class="mono small">${escHtml(e.event_type)}</span> ${providerBadge(e.provider)}<div class="sub">${escHtml(uiTimeAgo(e.created_at))}${e.note ? ' · ' + escHtml(e.note) : ''}</div></div>${e.amount != null ? `<span class="num">${fmtMoney(e.amount, e.currency)}</span>` : ''}</div>`).join('') : '<div class="list-row muted">No billing events.</div>'}</div>
    <div class="card-box flush"><div class="box-head"><h3>Admin activity on this account</h3><a href="#/activity" class="small">Activity log</a></div>${!cache.activity ? `<div style="padding:1rem">${uiSkeletonRows(3)}</div>` : cache.activity.length ? cache.activity.slice(0, 12).map(apActivityRow).join('') : '<div class="list-row muted">No admin changes recorded yet.</div>'}</div>
  </div>`;
}
function renderClient360() {
  const box = document.getElementById('c360');
  const c = apClient(c360Id);
  if (!c) { box.innerHTML = allClients.length ? uiEmpty('This client no longer exists. <a href="#/clients">Back to clients</a>', 'alert') : `<div class="card-box">${uiSkeletonRows(6)}</div>`; return; }
  document.getElementById('page-title').textContent = apName(c);
  box.innerHTML = c360Header(c) + c360Body(c);
  c360WireHeader(c);
  box.querySelector('[data-c360-bill]')?.addEventListener('click', () => openBillModal(c.Id));
  document.getElementById('c360-notes-save').addEventListener('click', async e => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const tags = document.getElementById('c360-tags').value.split(',').map(s => s.trim()).filter(Boolean);
      const d = await adminApi('/admin/clients/notes', { method: 'POST', body: { client_id: Number(c.Id), notes: document.getElementById('c360-notes').value, tags } });
      adminNotes[c.Id] = { notes: d.notes, tags: d.tags, updated_at: d.updated_at };
      showToast('Notes saved', 'success');
      if (typeof auFillTagFilter === 'function') auFillTagFilter();
      renderClient360();
    } catch (err) { showToast(err.message, 'error'); btn.disabled = false; }
  });
}
async function loadClient360(id) {
  c360Id = id;
  const cache = c360Cache[id] = {};
  renderClient360();
  const again = () => { if (uiCurrentPage === 'client' && String(c360Id) === String(id)) renderClient360(); };
  adminApi('/admin/clients/insights?client_id=' + encodeURIComponent(id)).then(d => { cache.insights = d; }).catch(e => { cache.insights = { error: e.message }; }).finally(again);
  adminApi('/admin/billing/events?limit=30&client_id=' + encodeURIComponent(id)).then(d => { cache.events = d.events || []; }).catch(() => { cache.events = []; }).finally(again);
  adminApi('/admin/activity?limit=30&client_id=' + encodeURIComponent(id)).then(d => { cache.activity = d.items || []; }).catch(() => { cache.activity = []; }).finally(again);
  apBilling().then(again); apUsage().then(again);
}
uiRegisterPage('client', { title: () => apName(apClient(c360Id)), el: 'client-panel', nav: 'clients', inPalette: false, onShow: id => loadClient360(id) });

// Called whenever the client list changes (load, suspend, AI switch, delete…).
function apOnClientsChanged() {
  apUpdateAttentionBadge();
  if (uiCurrentPage === 'client') renderClient360();
  else if (uiCurrentPage === 'attention') renderAttention();
  else if (uiCurrentPage === 'overview') renderOverview();
}
const _apRenderClientsView = renderClientsView;
renderClientsView = function () { _apRenderClientsView(); apOnClientsChanged(); apRenderSavedViews(); };
function apAfterClientsLoad() {
  apOnClientsChanged(); apBilling().then(apOnClientsChanged);
  // A palette opened while the list was still loading picks the clients up now.
  if (!document.getElementById('cmdk')?.classList.contains('hidden') && typeof _cmdkRender === 'function' && document.getElementById('cmdk')) _cmdkRender();
}

// ── Reports ─────────────────────────────────────────────────────────────────────────────────────
let rpSort = { key: 'ai_cost_usd', asc: false }, rpQuery = '';
function rpRows() {
  const u = AP.usage?.clients || {};
  return allClients.map(c => {
    const b = apBillRow(c.Id) || {}, x = u[c.Id] || {};
    const paying = ['active', 'trialing'].includes(b.plan_status) || b.provider === 'manual';
    return { id: c.Id, name: apName(c), plan: c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? PLAN_TIER_LABELS[c.plan_tier] : 'Legacy', status: b.plan_status || '',
      mrr: b.mrr && b.plan_status === 'active' ? b.mrr : 0, currency: b.currency || '', paying,
      ai_calls: x.ai_calls || 0, ai_tokens: x.ai_tokens || 0, ai_cost_usd: x.ai_cost_usd || 0, bot_replies: x.bot_replies || 0, bot_failed: x.bot_failed || 0, template_sends: x.template_sends || 0 };
  });
}
function renderReports() {
  const body = document.getElementById('rp-body');
  const g = AP.growth?.months, keys = apMonthKeys(12), signups = apSignupsByMonth(keys);
  const s = billingData?.summary;
  const byTier = {}, byGw = {};
  for (const c of billingData?.clients || []) {
    if (c.plan_status !== 'active' || !c.mrr) continue;
    const t = c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? PLAN_TIER_LABELS[c.plan_tier] : 'Legacy';
    const k = `${t}|${c.currency}`; byTier[k] = (byTier[k] || 0) + c.mrr;
    const gk = `${PROVIDER_LABELS[c.provider] || c.provider}|${c.currency}`; byGw[gk] = (byGw[gk] || 0) + c.mrr;
  }
  const split = obj => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => { const [n, cur] = k.split('|'); return `<div class="list-row"><div class="grow">${escHtml(n)}</div><span class="num">${apMoney(v, cur)}</span></div>`; }).join('') || '<div class="list-row muted">No active paid plans.</div>';
  let rows = rpRows().filter(r => !rpQuery || r.name.toLowerCase().includes(rpQuery) || ('#' + r.id).includes(rpQuery));
  rows.sort((a, b) => { const x = a[rpSort.key], y = b[rpSort.key]; const d = typeof x === 'string' ? x.localeCompare(y) : x - y; return rpSort.asc ? d : -d; });
  const unpaidAi = rpRows().filter(r => !r.paying && r.ai_cost_usd >= 1);
  const th = (key, label, num) => `<th class="sortable ${num ? 'num' : ''} ${rpSort.key === key ? 'sorted' + (rpSort.asc ? ' asc' : '') : ''}" data-sort="${key}">${label}</th>`;
  body.innerHTML = `
    <div class="kpi-grid">
      ${apKpi('Accounts', allClients.length || '—', `${signups[11]} new this month`)}
      ${s ? apKpi('Paying', s.paying, `${s.trialing} trialing`) : ''}
      ${s ? apKpi('Cancelling', s.cancel_scheduled, 'at period end', s.cancel_scheduled ? 'warn' : '') : ''}
      ${g ? apKpi('Started · 12 months', g.reduce((n, m) => n + m.new, 0)) + apKpi('Cancelled · 12 months', g.reduce((n, m) => n + m.churn, 0)) + apKpi('Failed payments · 12 months', g.reduce((n, m) => n + m.failed_payment, 0), '', g.some(m => m.failed_payment) ? 'warn' : '') : ''}
      ${AP.usage ? apKpi('AI cost · 30 days', apUsd(AP.usage.totals.ai_cost_usd), `${apNum(AP.usage.totals.ai_tokens)} tokens`) : ''}
    </div>
    <div class="grid-2">
      <div class="card-box"><h3>New accounts per month</h3><div id="rp-ch-signups" class="chart"></div></div>
      <div class="card-box"><h3>Subscriptions started and cancelled</h3><div id="rp-ch-subs" class="chart">${g ? '' : uiSkeletonRows(6)}</div></div>
    </div>
    <div class="section-title">Month by month <span class="muted">from Stripe and Razorpay events; revenue is what was charged that month</span></div>
    <div class="table-wrap"><table class="billing-table" style="min-width:720px"><thead><tr><th>Month</th><th class="num">New accounts</th><th class="num">Started</th><th class="num">Cancelled</th><th class="num">Failed payments</th><th class="num">Payments</th><th>Revenue charged</th><th>Cancel reasons</th></tr></thead>
      <tbody>${g ? g.slice().reverse().map(m => `<tr><td>${escHtml(new Date(m.month + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }))}</td><td class="num">${signups[keys.indexOf(m.month)] ?? '—'}</td><td class="num">${m.new}</td><td class="num">${m.churn}</td><td class="num">${m.failed_payment}</td><td class="num">${m.payments}</td><td class="small">${Object.entries(m.revenue).map(([cur, v]) => apMoney(v, cur)).join(' · ') || '—'}</td><td class="small muted">${m.cancel_reasons.map(r => escHtml(r.note)).join(' · ')}</td></tr>`).join('') : `<tr><td colspan="8">${uiSkeletonRows(3)}</td></tr>`}</tbody></table></div>
    <div class="grid-2" style="margin-top:1rem">
      <div class="card-box flush"><div class="box-head"><h3>MRR by plan</h3></div>${billingData ? split(byTier) : `<div style="padding:1rem">${uiSkeletonRows(3)}</div>`}</div>
      <div class="card-box flush"><div class="box-head"><h3>MRR by gateway</h3></div>${billingData ? split(byGw) : `<div style="padding:1rem">${uiSkeletonRows(3)}</div>`}</div>
    </div>
    <div class="section-title">Usage and cost per account <span class="muted">last 30 days · AI cost is an estimate at list prices (USD)</span></div>
    ${unpaidAi.length ? `<div class="warn-box">${unpaidAi.length} account${unpaidAi.length === 1 ? '' : 's'} without a paid plan used ${apUsd(unpaidAi.reduce((n, r) => n + r.ai_cost_usd, 0))} of AI: ${unpaidAi.slice(0, 5).map(r => `<a href="#/client/${r.id}">${escHtml(r.name)}</a>`).join(', ')}${unpaidAi.length > 5 ? '…' : ''}</div>` : ''}
    <div class="filter-bar"><input type="search" id="rp-q" placeholder="Filter accounts…" value="${escHtml(rpQuery)}" style="min-width:220px"><button class="btn-mini" id="rp-export">${icon('download')}Export CSV</button><span class="muted small">${rows.length} accounts</span></div>
    <div class="table-wrap"><table class="billing-table" style="min-width:900px" id="rp-usage"><thead><tr>
      ${th('name', 'Account')}${th('plan', 'Plan')}${th('mrr', 'MRR', 1)}${th('ai_calls', 'AI calls', 1)}${th('ai_tokens', 'Tokens', 1)}${th('ai_cost_usd', 'AI cost', 1)}${th('bot_replies', 'Bot replies', 1)}${th('template_sends', 'Templates', 1)}
    </tr></thead><tbody>${!AP.usage ? `<tr><td colspan="8">${uiSkeletonRows(4)}</td></tr>` : rows.slice(0, 300).map(r => `<tr>
      <td><a href="#/client/${r.id}"><b>${escHtml(r.name)}</b></a> <span class="muted small">#${r.id}</span></td><td class="small">${escHtml(r.plan)}${r.status ? ' ' + statusBadge(r.status) : ''}</td>
      <td class="num">${r.mrr ? apMoney(r.mrr, r.currency) : '—'}</td><td class="num">${apNum(r.ai_calls)}</td><td class="num">${apNum(r.ai_tokens)}</td>
      <td class="num ${!r.paying && r.ai_cost_usd >= 1 ? 'warn-text' : ''}">${apUsd(r.ai_cost_usd)}</td><td class="num">${apNum(r.bot_replies)}${r.bot_failed ? ` <span class="small" style="color:var(--bad)">(${r.bot_failed} failed)</span>` : ''}</td><td class="num">${apNum(r.template_sends)}</td></tr>`).join('')}</tbody></table></div>`;
  if (allClients.length) apBarChart(document.getElementById('rp-ch-signups'), { keys, series: [{ name: 'New accounts', values: signups }] });
  if (g) apBarChart(document.getElementById('rp-ch-subs'), { keys: g.map(m => m.month), series: [{ name: 'Started', values: g.map(m => m.new) }, { name: 'Cancelled', values: g.map(m => m.churn) }] });
  body.querySelectorAll('th[data-sort]').forEach(t => t.addEventListener('click', () => { const k = t.dataset.sort; rpSort = { key: k, asc: rpSort.key === k ? !rpSort.asc : k === 'name' || k === 'plan' }; renderReports(); }));
  const q = document.getElementById('rp-q');
  q.addEventListener('input', () => { rpQuery = q.value.toLowerCase().trim(); renderReports(); const n = document.getElementById('rp-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); });
  document.getElementById('rp-export').addEventListener('click', () => uiCsvDownload(`leadvyne-usage-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: 'Client id', key: 'id' }, { label: 'Client', key: 'name' }, { label: 'Plan', key: 'plan' }, { label: 'Status', key: 'status' },
    { label: 'MRR', get: r => r.mrr ? (r.mrr / 100).toFixed(2) : '' }, { label: 'Currency', key: 'currency' }, { label: 'AI calls', key: 'ai_calls' }, { label: 'Tokens', key: 'ai_tokens' },
    { label: 'AI cost USD (est.)', key: 'ai_cost_usd' }, { label: 'Bot replies', key: 'bot_replies' }, { label: 'Bot replies failed', key: 'bot_failed' }, { label: 'Templates sent', key: 'template_sends' },
  ], rows));
}
uiRegisterPage('reports', { title: 'Reports', el: 'reports-panel', icon: 'chart', onShow: () => {
  renderReports();
  const again = () => uiCurrentPage === 'reports' && renderReports();
  apBilling().then(again); apUsage().then(again); apGrowth().then(again);
} });

// ── Activity log ────────────────────────────────────────────────────────────────────────────────
let actItems = [];
async function loadActivity(more = false) {
  const tbody = document.getElementById('act-tbody');
  if (!more) { actItems = []; tbody.innerHTML = `<tr><td colspan="5">${uiSkeletonRows(4)}</td></tr>`; }
  const qs = new URLSearchParams({ limit: '100' });
  const actor = document.getElementById('act-actor').value, q = document.getElementById('act-q').value.trim(), cid = document.getElementById('act-client').value.replace(/\D/g, '');
  if (actor) qs.set('actor', actor);
  if (q) qs.set('q', q);
  if (cid) qs.set('client_id', cid);
  if (document.getElementById('act-failed').checked) qs.set('failed', '1');
  if (more && actItems.length) qs.set('before', actItems[actItems.length - 1].id);
  try {
    const d = await adminApi('/admin/activity?' + qs);
    actItems = actItems.concat(d.items || []);
    const sel = document.getElementById('act-actor');
    if (sel.options.length <= 1) (d.actors || []).forEach(a => sel.insertAdjacentHTML('beforeend', `<option value="${escHtml(a.actor)}">${escHtml(a.name || a.actor)} (${a.n})</option>`));
    tbody.innerHTML = actItems.length ? actItems.map(a => {
      const c = a.client_id ? apClient(a.client_id) : null, bad = Number(a.status) >= 400;
      return `<tr><td class="small" title="${escHtml(new Date(a.at).toLocaleString('en-GB'))}">${escHtml(new Date(a.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</td>
        <td><b>${escHtml(a.actor_name || a.actor || '—')}</b>${a.role ? `<div class="muted small">${escHtml(ADMIN_ROLE_LABELS[a.role] || a.role)}</div>` : ''}</td>
        <td>${escHtml(a.summary || '')}<div class="muted small mono">${escHtml(a.method || '')} ${escHtml(a.path || '')}</div></td>
        <td class="small">${a.client_id ? `<a href="#/client/${a.client_id}">${escHtml(c ? apName(c) : '')} #${a.client_id}</a>` : '—'}</td>
        <td class="small">${bad ? `${CHECK_ICON.fail}${Number(a.status) === 403 ? 'Refused' : 'Failed'} (${a.status})` : `${CHECK_ICON.ok}Done`}</td></tr>`;
    }).join('') : `<tr><td colspan="5">${uiEmpty('No admin activity matches.', 'list')}</td></tr>`;
    document.getElementById('act-more').classList.toggle('hidden', !d.more);
  } catch (e) { tbody.innerHTML = `<tr><td colspan="5" style="color:var(--bad)">Could not load: ${escHtml(e.message)}</td></tr>`; }
}
document.getElementById('act-load').addEventListener('click', () => loadActivity());
document.getElementById('act-q').addEventListener('keydown', e => { if (e.key === 'Enter') loadActivity(); });
['act-actor', 'act-failed'].forEach(id => document.getElementById(id).addEventListener('change', () => loadActivity()));
document.getElementById('act-more').addEventListener('click', () => loadActivity(true));
document.getElementById('act-export').addEventListener('click', () => uiCsvDownload(`leadvyne-admin-activity-${new Date().toISOString().slice(0, 10)}.csv`, [
  { label: 'When', key: 'at' }, { label: 'Admin', key: 'actor' }, { label: 'Name', key: 'actor_name' }, { label: 'Role', key: 'role' }, { label: 'What', key: 'summary' },
  { label: 'Client id', key: 'client_id' }, { label: 'Result', key: 'status' }, { label: 'Request', get: a => `${a.method} ${a.path}` }, { label: 'IP', key: 'ip' },
], actItems));
uiRegisterPage('activity', { title: 'Activity log', el: 'activity-panel', icon: 'list', onShow: () => loadActivity() });

// ── Admin team (owners only) ────────────────────────────────────────────────────────────────────
async function renderTeam() {
  const box = document.getElementById('team-body');
  box.innerHTML = `<div class="card-box">${uiSkeletonRows(4)}</div>`;
  let d;
  try { d = await adminApi('/admin/team'); } catch (e) { box.innerHTML = uiEmpty(escHtml(e.message), 'shield'); return; }
  const roleOpts = sel => Object.entries(d.roles).map(([k, r]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${escHtml(r.label)}</option>`).join('');
  box.innerHTML = `
    <div class="panel-sub">Give each person their own admin login, so the activity log shows who did what. The master passcode still works as an emergency owner login; once every admin has an account, consider changing it.</div>
    <div class="grid-3" style="margin-bottom:1rem">${Object.values(d.roles).map(r => `<div class="card-box" style="margin:0"><h3>${icon('shield')}${escHtml(r.label)}</h3><p class="muted small">${escHtml(r.note)}</p></div>`).join('')}</div>
    <div class="card-box"><h3>${icon('plus')}Add an admin</h3>
      <div class="card-form">
        <input id="tm-name" placeholder="Name" style="width:160px">
        <input id="tm-email" type="email" placeholder="Email" style="width:220px">
        <select id="tm-role">${roleOpts('support')}</select>
        <button class="btn-mini primary" id="tm-create">Create account</button>
      </div>
      <div class="muted small" style="margin-top:.4rem">A strong password is generated and shown once, for you to pass on. They can change it after signing in.</div></div>
    <div class="table-wrap"><table class="billing-table" style="min-width:760px"><thead><tr><th>Admin</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Actions</th></tr></thead><tbody>
      ${d.admins.length ? d.admins.map(a => `<tr data-admin="${escHtml(a.email)}"><td><b>${escHtml(a.name || a.email)}</b><div class="muted small">${escHtml(a.email)}</div></td>
        <td><select class="tm-role-sel" data-tm-role>${roleOpts(a.role)}</select></td>
        <td>${a.active ? '<span class="badge badge-active">Active</span>' : '<span class="badge badge-suspended">Deactivated</span>'}</td>
        <td class="small">${escHtml(uiTimeAgo(a.last_login_at))}</td>
        <td><button class="btn-mini" data-tm="reset">${icon('key')}Reset password</button><button class="btn-mini" data-tm="${a.active ? 'deactivate' : 'activate'}">${icon(a.active ? 'pause' : 'play')}${a.active ? 'Deactivate' : 'Reactivate'}</button><button class="btn-mini danger" data-tm="delete">${icon('trash')}Remove</button></td></tr>`).join('')
        : `<tr><td colspan="5">${uiEmpty('No admin accounts yet. Everyone signs in with the master passcode.', 'shield')}</td></tr>`}
    </tbody></table></div>`;
  const act = async (body, ok) => { const r = await adminApi('/admin/team', { method: 'POST', body }); showToast(ok, 'success'); return r; };
  const showPw = (email, pw) => uiAlert(`Password for ${email}:\n\n${pw}\n\nShown once. Pass it on securely; they can change it from the sidebar after signing in.`, { title: 'Password created' });
  document.getElementById('tm-create').addEventListener('click', async () => {
    try {
      const r = await act({ action: 'create', email: document.getElementById('tm-email').value, name: document.getElementById('tm-name').value, role: document.getElementById('tm-role').value }, 'Admin account created');
      await renderTeam(); if (r.password) showPw(r.admin.email, r.password);
    } catch (e) { showToast(e.message, 'error'); }
  });
  box.querySelectorAll('tr[data-admin]').forEach(tr => {
    const email = tr.dataset.admin;
    tr.querySelector('[data-tm-role]').addEventListener('change', async e => {
      try { await act({ action: 'update', email, role: e.target.value }, 'Role changed'); } catch (err) { showToast(err.message, 'error'); }
      renderTeam();
    });
    tr.querySelectorAll('[data-tm]').forEach(b => b.addEventListener('click', async () => {
      const k = b.dataset.tm;
      try {
        if (k === 'reset') { if (!await uiConfirm(`Create a new password for ${email}? Their old one stops working.`, { title: 'Reset password', okLabel: 'Reset' })) return; const r = await act({ action: 'reset-password', email }, 'Password reset'); showPw(email, r.password); }
        if (k === 'deactivate') { if (!await uiConfirm(`Deactivate ${email}? They are signed out at once and cannot sign in until reactivated.`, { title: 'Deactivate admin', okLabel: 'Deactivate', danger: true })) return; await act({ action: 'update', email, active: false }, 'Admin deactivated'); }
        if (k === 'activate') await act({ action: 'update', email, active: true }, 'Admin reactivated');
        if (k === 'delete') { if (!await uiConfirm(`Remove ${email}'s admin account? Their past activity stays in the log.`, { title: 'Remove admin', okLabel: 'Remove', danger: true })) return; await act({ action: 'delete', email }, 'Admin removed'); }
        renderTeam();
      } catch (e) { showToast(e.message, 'error'); }
    }));
  });
}
uiRegisterPage('team', { title: 'Admin team', el: 'team-panel', icon: 'shield', allowed: () => (document.body.dataset.role || 'owner') === 'owner', onShow: renderTeam });

// ── Saved views (Clients) ───────────────────────────────────────────────────────────────────────
// A named set of the Clients filters (search, status, health, plan, tag, sort, cards/table), kept
// in this browser.
const SV_FIELDS = ['search-input', 'cl-status', 'cl-health', 'cl-tier', 'cl-tag', 'cl-sort'];
function svAll() { try { return JSON.parse(localStorage.getItem('lv_admin_views') || '[]'); } catch (e) { return []; } }
function svSave(list) { localStorage.setItem('lv_admin_views', JSON.stringify(list.slice(0, 20))); }
function svCurrent() { const v = {}; SV_FIELDS.forEach(id => { const el = document.getElementById(id); if (el) v[id] = el.value; }); v.mode = typeof clientsViewMode === 'function' ? clientsViewMode() : 'cards'; return v; }
let svRendering = false;
function apRenderSavedViews() {
  const box = document.getElementById('cl-saved-views');
  if (!box || svRendering) return;
  const list = svAll(), cur = JSON.stringify(svCurrent());
  const match = list.findIndex(v => JSON.stringify(v.state) === cur);
  box.innerHTML = `<select id="sv-select" title="Saved views"><option value="">Saved views…</option>${list.map((v, i) => `<option value="${i}" ${i === match ? 'selected' : ''}>${escHtml(v.name)}</option>`).join('')}</select>
    <button class="btn-mini" id="sv-save" title="Save the current filters as a view">${icon('bookmark')}Save view</button>${match >= 0 ? `<button class="btn-mini" id="sv-del" title="Delete this view" aria-label="Delete view">${icon('trash')}</button>` : ''}`;
  document.getElementById('sv-select').addEventListener('change', e => {
    const v = list[Number(e.target.value)];
    if (!v) return;
    svRendering = true;
    SV_FIELDS.forEach(id => { const el = document.getElementById(id); if (el && id in v.state) el.value = v.state[id]; });
    if (v.state.mode && typeof setClientsViewMode === 'function' && clientsViewMode() !== v.state.mode) setClientsViewMode(v.state.mode);
    svRendering = false;
    renderClientsView();
  });
  document.getElementById('sv-save').addEventListener('click', async () => {
    const name = await uiPrompt('Name this view (for example “Indian trials, setup not finished”):', { title: 'Save view', okLabel: 'Save' });
    if (!name || !name.trim()) return;
    const all = svAll().filter(v => v.name !== name.trim());
    all.push({ name: name.trim().slice(0, 40), state: svCurrent() });
    svSave(all); apRenderSavedViews(); showToast('View saved', 'success');
  });
  document.getElementById('sv-del')?.addEventListener('click', async () => {
    if (!await uiConfirm(`Delete the view “${list[match].name}”?`, { title: 'Delete view', okLabel: 'Delete', danger: true })) return;
    svSave(list.filter((_, i) => i !== match)); apRenderSavedViews();
  });
}

apRenderSavedViews();
