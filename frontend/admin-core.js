// Leadvyne Admin — core: sign-in, clients, billing, plans, integrations. Loaded by admin.html.
'use strict';

// Plans that include Accounting (sent by /admin/accounting-module; this default matches worker.js).
let ACC_PLAN_TIERS = ['business_intelligence', 'marketing_pro'];
const accInPlan = c => ACC_PLAN_TIERS.includes(String(c?.plan_tier || '').trim());

// ── CONFIG — no secrets here anymore. The Worker holds the master NocoDB token, the admin
// passcode, and the Stripe/Razorpay keys server-side; this page only ever sends/receives a short-lived
// signed session token, the same way dashboard.html does for per-client logins. ──
const CONFIG = {
  WORKER_BASE:        'https://leadvyne-api-proxy.leadvyne.workers.dev',
  CLIENTS_TABLE_ID:   'mxl33bg4wi70fqj',
  ANALYTICS_TABLE_ID: 'm2in19v8n7phitr',
};
// ─────────────────────────────────────────────────────────────

// Mirrors PLAN_TIERS in cloudflare-worker/worker.js — labels only, the actual limits (max_users/
// max_channels/modules) are enforced server-side and never duplicated here. Keep the keys in sync
// if a tier is renamed there; a blank/unrecognized plan_tier always means "legacy" (unlimited,
// grandfathered) both here and in getPlanLimits.
const PLAN_TIER_LABELS = {
  basic: 'Broadcast', standard: 'AI Starter',
  business_intelligence: 'AI Pro (Travel CRM)', marketing_pro: 'Enterprise',
};

let adminSessionToken = sessionStorage.getItem('lv_admin_session') || '';

// base points at the Worker's admin-authenticated NocoDB passthrough, not NocoDB directly —
// every existing call site below (loadClients, fetchClientAnalytics, toggleStatus, the edit
// modal save) is unchanged, since `${cfg.base}/api/v2/tables/...` still resolves correctly,
// just through the Worker instead of straight to NocoDB.
function getConfig() {
  return {
    base:      CONFIG.WORKER_BASE + '/admin/nocodb',
    clients:   CONFIG.CLIENTS_TABLE_ID,
    analytics: CONFIG.ANALYTICS_TABLE_ID,
    token:     adminSessionToken,
  };
}

// ── Toast ─────────────────────────────────────────────────────
let toastTimeout;
function showToast(msg, type = '') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (type ? ' ' + type : '');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { el.className = 'toast'; }, 3000);
}

// ── NocoDB API (via the Worker's admin-authenticated passthrough) ──────────────
async function apiGet(url, token) {
  const res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token } });
  if (!res.ok) {
    // Keep "HTTP <status>" first (callers match on it) and add the server's own reason after it.
    let reason = '';
    try { const e = await res.json(); reason = String(e?.msg || e?.message || e?.error || '').slice(0, 200); } catch (_) {}
    throw new Error(`HTTP ${res.status}${reason ? ' — ' + reason : ''}`);
  }
  return res.json();
}

async function apiPatch(url, token, body) {
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ── State ─────────────────────────────────────────────────────
let allClients = [];
let editingId = null;

// ── DOM refs ──────────────────────────────────────────────────
const loginOverlay = document.getElementById('login-overlay');
const main = document.getElementById('main');
const grid = document.getElementById('client-grid');
const countBadge = document.getElementById('count-badge');
const searchInput = document.getElementById('search-input');
const editOverlay = document.getElementById('edit-overlay');
const billingPanel = document.getElementById('billing-panel');
const billingTbody = document.getElementById('billing-tbody');

// ── Sign-in ───────────────────────────────────────────────────
// A named admin account (email + password) or, with the email left empty, the master passcode.
// Both are checked by the Worker (admin-console.js); only the signed session token is kept here.
let adminMe = null;
async function adminSignIn() {
  // Admin accounts sign in with an email. Anything else in that box ("admin", a name) means the
  // master passcode, which has no username.
  const typed = document.getElementById('f-email').value.trim();
  const email = typed.includes('@') ? typed : '';
  const secret = document.getElementById('f-token').value;
  const errEl = document.getElementById('login-error');
  errEl.style.display = 'none';
  if (!secret) {
    errEl.textContent = email ? 'Enter your password.' : 'Enter your password, or the master passcode with the email left empty.';
    errEl.style.display = 'block';
    return;
  }
  const btn = document.getElementById('btn-connect');
  btn.disabled = true; btn.textContent = 'Signing in…';
  try {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20000);
    let res;
    try {
      res = await fetch(`${CONFIG.WORKER_BASE}/admin/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal,
        body: JSON.stringify(email ? { email, password: secret } : { passcode: secret }),
      });
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'The server did not answer in 20 seconds. Check your connection and try again.' : 'Could not reach the server. Check your connection and try again.');
    } finally { clearTimeout(timer); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.session_token) {
      const why = data.error || `HTTP ${res.status}`;
      throw new Error(res.status === 401 && !email ? `${why} (master passcode sign-in: the email box was left empty or had no @)` : why);
    }
    adminSessionToken = data.session_token;
    sessionStorage.setItem('lv_admin_session', adminSessionToken);
    if (email) localStorage.setItem('lv_admin_email', email); else localStorage.removeItem('lv_admin_email');
    document.getElementById('f-token').value = '';
    if (data.admin) setAdminMe(data.admin);
    showApp();
  } catch(e) {
    errEl.textContent = e.message || 'Sign-in failed.';
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false; btn.textContent = 'Sign in';
  }
}
document.getElementById('btn-connect').addEventListener('click', adminSignIn);
['f-email', 'f-token'].forEach(id => document.getElementById(id).addEventListener('keydown', e => { if (e.key === 'Enter') adminSignIn(); }));
document.getElementById('f-email').value = localStorage.getItem('lv_admin_email') || '';

// Who is signed in, and what their role lets them see (the Worker enforces it either way).
const ADMIN_ROLE_LABELS = { owner: 'Owner', support: 'Support', finance: 'Finance' };
function setAdminMe(me) {
  adminMe = me;
  document.body.dataset.role = me.role || 'owner';
  document.getElementById('sb-me-name').textContent = me.name || me.email || 'Admin';
  document.getElementById('sb-me-role').textContent = `${ADMIN_ROLE_LABELS[me.role] || me.role}${me.via === 'passcode' ? ' · master passcode' : ''}`;
  document.getElementById('sb-avatar').textContent = String(me.name || me.email || 'A').trim().charAt(0).toUpperCase();
  document.getElementById('me-password').classList.toggle('hidden', me.via !== 'account');
}
async function loadAdminMe() {
  try { const d = await adminApi('/admin/me'); setAdminMe(d.admin); } catch (e) { /* an older Worker: owner by default */ }
}
function signOutTo(message) {
  allClients = [];
  adminSessionToken = '';
  adminMe = null;
  sessionStorage.removeItem('lv_admin_session');
  if (typeof toolForget === 'function') toolForget();
  grid.innerHTML = '';
  document.body.classList.remove('signed-in');
  loginOverlay.classList.remove('hidden');
  document.getElementById('f-token').value = '';
  const errEl = document.getElementById('login-error');
  errEl.textContent = message || '';
  errEl.style.display = message ? 'block' : 'none';
  history.replaceState(null, '', location.pathname + location.search);
}
document.getElementById('btn-disconnect').addEventListener('click', () => signOutTo(''));
document.getElementById('me-password').addEventListener('click', async () => {
  const current = await uiPrompt('Your current password:', { title: 'Change password', okLabel: 'Next' });
  if (current == null) return;
  const next = await uiPrompt('New password (at least 10 characters, with a number):', { title: 'Change password', okLabel: 'Save' });
  if (!next) return;
  try { await adminApi('/admin/me/password', { method: 'POST', body: { current, next } }); showToast('Password changed', 'success'); }
  catch (e) { showToast(e.message, 'error'); }
});

document.getElementById('btn-backfill-webhooks').addEventListener('click', async () => {
  const btn = document.getElementById('btn-backfill-webhooks');
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Syncing…';
  try {
    const res = await fetch(`${CONFIG.WORKER_BASE}/admin/backfill-engine-webhooks`, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + adminSessionToken },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    let msg = `Synced ${data.synced} of ${data.processed} clients (${data.skipped} skipped — no Chatwoot connected).`;
    if (data.errors && data.errors.length) {
      msg += `\n\nErrors:\n` + data.errors.map(e => `${e.client_name || e.client_id}: ${e.error}`).join('\n');
    }
    uiAlert(msg);
  } catch (e) {
    uiAlert('Sync failed: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
});

// ── App init ──────────────────────────────────────────────────
function showApp() {
  loginOverlay.classList.add('hidden');
  document.body.classList.add('signed-in');
  uiHydrateIcons();
  loadAdminMe();
  uiShowRoute();
  loadClients();
}

// ── Skeleton ──────────────────────────────────────────────────
function renderSkeletons(n = 3) {
  grid.innerHTML = '';
  for (let i = 0; i < n; i++) {
    grid.innerHTML += `
      <div class="skeleton-card">
        <div class="skel skel-title"></div>
        <div class="skel skel-badge"></div>
        <div class="skel-row">
          <div class="skel skel-chip"></div>
          <div class="skel skel-chip"></div>
        </div>
        <div class="skel skel-stats"></div>
        <div class="skel-actions">
          <div class="skel skel-btn"></div>
          <div class="skel skel-btn"></div>
        </div>
      </div>`;
  }
}

// ── Load clients ──────────────────────────────────────────────
// Paged through the admin passthrough so accounts past the first page aren't silently dropped.
async function loadClients() {
  const cfg = getConfig();
  renderSkeletons(6);
  try {
    const list = [];
    // The Accounting switch lives in D1, not on the NocoDB record — fetched alongside the client pages.
    const modulesReq = fetch(`${CONFIG.WORKER_BASE}/admin/accounting-module`, { headers: { 'Authorization': 'Bearer ' + adminSessionToken } })
      .then(r => r.ok ? r.json() : { modules: [] }).catch(() => ({ modules: [] }));
    // "Custom dashboard" lives in D1 too (Worker /admin/custom-dashboard).
    const dashReq = fetch(`${CONFIG.WORKER_BASE}/admin/custom-dashboard`, { headers: { 'Authorization': 'Bearer ' + adminSessionToken } })
      .then(r => r.ok ? r.json() : { dashboards: [] }).catch(() => ({ dashboards: [] }));
    let fromCopy = false, copyStatus = 0, copyReason = '';
    for (let offset = 0; offset < 5000; offset += 200) {
      // NocoDB busy for a moment (503/502/504): one quiet retry before giving up.
      const page = () => apiGet(`${cfg.base}/api/v2/tables/${cfg.clients}/records?limit=200&offset=${offset}`, cfg.token);
      const data = await page().catch(async (e) => { if (!/HTTP 50[234]/.test(e.message)) throw e; await new Promise(r => setTimeout(r, 1500)); return page(); });
      if (data.from_copy) { fromCopy = true; copyStatus = data.nocodb_status || 0; copyReason = data.nocodb_error || ''; }
      list.push(...(data.list || []));
      if (data.pageInfo?.isLastPage !== false || !(data.list || []).length) break;
    }
    // A client with no D1 row yet keeps its old NocoDB value (the Worker copies it over on first use).
    const { modules, included_tiers } = await modulesReq;
    if (Array.isArray(included_tiers)) ACC_PLAN_TIERS = included_tiers;
    loadAiOverview();
    for (const m of modules || []) { const c = list.find(x => x.Id == m.client_id); if (c) c.accounting_enabled = m.accounting_enabled; }
    // AI Pro and up: Accounting comes with the plan (worker.js ACCOUNTING_PLAN_TIERS) — always on.
    for (const c of list) if (accInPlan(c)) c.accounting_enabled = 'Yes';
    const { dashboards } = await dashReq;
    // What the dashboard really uses: the D1 choice. A value only in D1's copy of the client (an older
    // save NocoDB dropped) shows in the form but isn't saved yet — _dash_saved tells the save to send it.
    for (const c of list) c._dash_saved = null;
    for (const d of dashboards || []) { const c = list.find(x => x.Id == d.client_id); if (c) { c.custom_dashboard = d.custom_dashboard; c._dash_saved = d.custom_dashboard; } }
    allClients = list;
    countBadge.textContent = `${allClients.length} client${allClients.length !== 1 ? 's' : ''}`;
    renderClientsView();
    // Served from D1's copy because NocoDB isn't answering: say so, and that edits wait for it.
    document.getElementById('cl-copy-note')?.remove();
    if (fromCopy && copyStatus === 400) grid.insertAdjacentHTML('beforebegin', `<div id="cl-copy-note" class="check-row warn" style="margin-bottom:.75rem"><span>⚠️</span><div class="check-main"><b>NocoDB refused the Clients list (HTTP 400) — showing the saved copy of every client</b><div class="muted small">NocoDB says: ${escHtml(copyReason || 'no reason given')}. This is usually a broken or renamed column on the Clients table in NocoDB. The bots and client sign-in keep working from this copy; saving a client may also fail until the table is fixed.</div></div></div>`);
    else if (fromCopy) grid.insertAdjacentHTML('beforebegin', `<div id="cl-copy-note" class="check-row warn" style="margin-bottom:.75rem"><span>⚠️</span><div class="check-main"><b>NocoDB is not answering — showing the saved copy of every client</b><div class="muted small">The bots and client sign-in keep working from this copy. Changes to a client can't be saved until NocoDB is back. Check NocoDB in Coolify, then press Reload.</div></div></div>`);
    fetchAllAnalytics();
    if (typeof auAfterClientsLoad === 'function') auAfterClientsLoad();
    if (typeof apAfterClientsLoad === 'function') apAfterClientsLoad();
  } catch(e) {
    if (/^HTTP 401\b/.test(e.message)) {
      // Session expired — send back to the login screen instead of an error the user can't act on.
      signOutTo('Your session has ended. Please sign in again.');
      return;
    }
    grid.innerHTML = `<div class="empty-state"><p>Failed to load clients: ${escHtml(e.message)}</p></div>`;
    showToast('Failed to load clients', 'error');
  }
}

// ── Health (integration_health_* — written by the daily cron, the client's own Settings → Health
// page and the "Run checks" buttons here) ──
const HEALTH_LABELS = { ok: 'Healthy', warn: 'Warning', fail: 'Failing', none: 'Not checked' };
function clientHealth(c) { return ['ok', 'warn', 'fail'].includes(c.integration_health_status) ? c.integration_health_status : 'none'; }
function healthLog(c) { try { const l = JSON.parse(c.integration_health_log || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
function healthChip(c) {
  const h = clientHealth(c);
  const when = c.integration_health_checked_at ? ' · ' + formatLastSeen(c.integration_health_checked_at) : '';
  return `<button class="health-chip ${h}" data-health="${c.Id}" title="Open health checks">${HEALTH_LABELS[h]}${escHtml(when)}</button>`;
}
function isActiveClient(c) { return c.active === 'Yes'; }
// ── AI agents per client (Worker: /admin/ai-reply/overview) — card chip, quick On/Off, filters ──
let aiOverview = {};
const NOTICE_LABELS = { payment_failed: 'Payment failed', payment_pending: 'Payment pending', trial_running: 'Trial running', trial_expired: 'Trial expired', ai_off: 'AI agents off', custom: 'Custom message', none: 'Banner hidden' };
async function loadAiOverview() {
  try {
    const d = await adminApi('/admin/ai-reply/overview');
    aiOverview = d.clients || {};
    renderClientsView();
  } catch (e) { /* cards just show no AI chip */ }
}
function aiStatusOf(c) { return (aiOverview[c.Id] || {}).status || 'legacy'; }
function isAiOff(c) { return aiStatusOf(c) === 'off'; }
function isTrialExpired(c) { return aiStatusOf(c) === 'expired'; }
async function toggleAiAgents(clientId, turnOn) {
  const c = allClients.find(x => x.Id == clientId);
  if (!turnOn && !await uiConfirm(`Turn AI agents OFF for ${c?.client_name || 'client #' + clientId}? Messages still reach their CRM; their dashboard shows "AI agents off".`, { title: 'Turn AI agents off', okLabel: 'Turn off', danger: true })) return;
  try {
    const d = await adminApi('/admin/ai-reply', { method: 'POST', body: { client_id: Number(clientId), action: turnOn ? 'enable' : 'disable', reason: 'Admin → Clients card' } });
    aiOverview[clientId] = { ...(aiOverview[clientId] || {}), status: d.status, policy: d.policy, free_until: d.free_until, admin_enabled: d.admin_enabled };
    renderClientsView();
    showToast(turnOn ? 'AI agents turned on' : 'AI agents turned off', 'success');
  } catch (e) { showToast('AI agents: ' + e.message, 'error'); }
}

// ── Toolbar: summary + filters + sort ──
function renderClientSummary() {
  const n = (f) => allClients.filter(f).length;
  const tiles = [
    ['All clients', allClients.length, 'all'],
    ['Active', n(isActiveClient), 'active'],
    ['Suspended', n(c => !isActiveClient(c)), 'suspended'],
    ['AI agents off', n(isAiOff), 'ai_off'],
    ['Trial expired', n(isTrialExpired), 'trial_expired'],
    ['Healthy', n(c => clientHealth(c) === 'ok'), 'h-ok'],
    ['Health warnings', n(c => clientHealth(c) === 'warn'), 'h-warn'],
    ['Failing', n(c => clientHealth(c) === 'fail'), 'h-fail'],
    ['Not checked', n(c => clientHealth(c) === 'none'), 'h-none'],
    ['Active today', n(c => c.last_seen && Date.now() - new Date(c.last_seen).getTime() < 86400000), ''],
    ...(typeof auOnboarding === 'function' ? [['Setup not finished', n(c => { const o = auOnboarding(c); return o.done < o.total; }), 'onboarding']] : []),
  ];
  document.getElementById('cl-summary').innerHTML = tiles.map(([label, v, key]) =>
    `<button class="kpi kpi-btn ${key && (clientFilterKey() || 'all') === key ? 'on' : ''} ${v ? '' : 'zero'} ${key.startsWith('h-') ? 'dot ' + key : ''}" ${key ? `data-quick="${key}"` : 'disabled'}><div class="kpi-label">${label}</div><div class="kpi-value">${v}</div></button>`).join('');
  document.querySelectorAll('#cl-summary [data-quick]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.quick;
    const st = document.getElementById('cl-status'), hf = document.getElementById('cl-health');
    if (k === 'all') { st.value = ''; hf.value = ''; }
    else if (['active', 'suspended', 'ai_off', 'trial_expired', 'onboarding'].includes(k)) { st.value = st.value === k ? '' : k; hf.value = ''; }
    else { const h = k.slice(2); hf.value = hf.value === h ? '' : h; st.value = ''; }
    renderClientsView();
  }));
}
function clientFilterKey() {
  const st = document.getElementById('cl-status').value, hf = document.getElementById('cl-health').value;
  return hf ? 'h-' + hf : st;
}
function filteredClients() {
  const q = searchInput.value.toLowerCase().trim();
  const st = document.getElementById('cl-status').value;
  const hf = document.getElementById('cl-health').value;
  const tier = document.getElementById('cl-tier').value;
  const sort = document.getElementById('cl-sort').value;
  const list = allClients.filter(c => {
    const tags = typeof auTags === 'function' ? auTags(c) : [];
    if (q && !`${c.client_name || ''} ${c.authentik_email || ''} ${c.billing_email || ''} ${c.industry || ''} ${c.phone || ''} ${tags.join(' ')} #${c.Id}`.toLowerCase().includes(q)) return false;
    const tagF = document.getElementById('cl-tag')?.value;
    if (tagF && !tags.some(t => t.toLowerCase() === tagF.toLowerCase())) return false;
    if (st === 'onboarding' && typeof auOnboarding === 'function') { const o = auOnboarding(c); if (o.done >= o.total) return false; }
    if (st === 'active' && !isActiveClient(c)) return false;
    if (st === 'suspended' && isActiveClient(c)) return false;
    if (st === 'ai_off' && !isAiOff(c)) return false;
    if (st === 'trial_expired' && !isTrialExpired(c)) return false;
    if (hf && clientHealth(c) !== hf) return false;
    if (tier === 'legacy' ? (c.plan_tier && PLAN_TIER_LABELS[c.plan_tier]) : (tier && c.plan_tier !== tier)) return false;
    return true;
  });
  const healthRank = { fail: 0, warn: 1, none: 2, ok: 3 };
  const t = v => (v ? new Date(v).getTime() : 0);
  const sorters = {
    name: (a, b) => (a.client_name || '').localeCompare(b.client_name || ''),
    last_seen: (a, b) => t(b.last_seen) - t(a.last_seen),
    health: (a, b) => healthRank[clientHealth(a)] - healthRank[clientHealth(b)] || (a.client_name || '').localeCompare(b.client_name || ''),
    newest: (a, b) => Number(b.Id) - Number(a.Id),
  };
  return list.sort(sorters[sort] || sorters.name);
}
function renderClientsView() {
  renderClientSummary();
  const list = filteredClients();
  document.getElementById('cl-count').textContent = `${list.length} of ${allClients.length}`;
  renderGrid(list);
}

// ── Render grid ───────────────────────────────────────────────
function renderGrid(clients) {
  if (!clients.length) {
    grid.innerHTML = '<div class="empty-state"><p>No clients match.</p></div>';
    return;
  }
  if (typeof clientsViewMode === 'function' && clientsViewMode() === 'table') { renderClientsTable(clients); return; }
  grid.innerHTML = clients.map(renderCard).join('');
  attachCardListeners();
}

function healthDotClass(client) {
  const active = client.active === 'Yes';
  if (!active) return 'red';
  if (!client.last_seen) return 'yellow';
  const ms = Date.now() - new Date(client.last_seen).getTime();
  return ms < 86400000 ? 'green' : 'yellow';
}

function formatLastSeen(ts) {
  if (!ts) return 'Never';
  const d = new Date(ts);
  const diff = Date.now() - d.getTime();
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff/60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff/3600000)}h ago`;
  return d.toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' });
}

const analyticsCache = {};
function renderCard(c) {
  const active = c.active === 'Yes';
  const hClass = healthDotClass(c);
  const activeBadge = active
    ? '<span class="badge badge-active">Active</span>'
    : '<span class="badge badge-suspended">Suspended</span>';
  const langChip = c.language ? `<span class="chip">${escHtml(c.language)}</span>` : '';
  const industryChip = c.industry ? `<span class="chip">${escHtml(c.industry)}</span>` : '';
  const planChip = c.plan_tier && PLAN_TIER_LABELS[c.plan_tier]
    ? `<span class="chip plan-chip">${escHtml(PLAN_TIER_LABELS[c.plan_tier])}</span>`
    : `<span class="chip plan-chip legacy">Legacy — unlimited</span>`;
  const ceoChip = c.ceo_bot_enabled === 'Yes' ? '<span class="chip">CEO Bot</span>' : '';
  const accChip = c.accounting_enabled === 'Yes' ? '<span class="chip">Accounting</span>' : '';
  const gateway = c.billing_provider || (c.razorpay_subscription_id ? 'razorpay' : (c.stripe_subscription_id ? 'stripe' : ''));
  const billChip = gateway ? `${providerBadge(gateway)} ${statusBadge(c.plan_status)}` : '';
  const toggleBtn = active
    ? `<button class="btn-toggle suspend" data-id="${c.Id}" data-action="suspend">Suspend</button>`
    : `<button class="btn-toggle activate" data-id="${c.Id}" data-action="activate">Activate</button>`;
  const a = analyticsCache[c.Id];
  const aiSt = aiStatusOf(c);
  const aiChip = aiSt === 'off' ? '<span class="chip ai-chip-off">AI agents off</span>'
    : aiSt === 'expired' ? '<span class="chip ai-chip-expired">Trial expired</span>'
    : aiSt === 'plan_no_ai' ? '<span class="chip ai-chip-expired">AI not in plan</span>' : '';
  const noticeChip = c.dashboard_notice && NOTICE_LABELS[c.dashboard_notice] ? `<span class="chip notice-chip" title="Banner on the client's dashboard">Banner: ${escHtml(NOTICE_LABELS[c.dashboard_notice])}</span>` : '';
  const aiBtn = aiSt === 'off'
    ? `<button class="btn-toggle ai-on" data-ai-card="${c.Id}" data-ai-on="1" title="Turn AI agents back on for this client">${icon('bot')}AI on</button>`
    : `<button class="btn-toggle ai-off" data-ai-card="${c.Id}" data-ai-on="0" title="Turn AI agents off for this client (CRM keeps working)">${icon('bot')}AI off</button>`;

  return `
    <div class="client-card" data-id="${c.Id}" id="card-${c.Id}">
      <div class="card-top">
        <div>
          <div class="client-name" data-open-name="${c.Id}" title="Open the client page">${escHtml(c.client_name || 'Unnamed Client')} <span class="muted small mono">#${c.Id}</span></div>
          <div class="muted small">${escHtml(c.authentik_email || '')}</div>
        </div>
        <div class="health-dot ${hClass}" title="Activity: ${hClass === 'green' ? 'active in the last 24h' : hClass === 'red' ? 'suspended' : 'quiet for 24h+'}"></div>
      </div>
      <div class="status-row">
        ${activeBadge}
        ${planChip}
        ${billChip}
        ${ceoChip}${accChip}${aiChip}${noticeChip}
        ${industryChip}
        ${langChip}
      </div>
      <div class="status-row">${healthChip(c)}${typeof auCardExtras === 'function' ? auCardExtras(c) : ''}</div>
      <div class="card-stats">
        <div class="stat-item">
          <span class="stat-value" id="msgs-${c.Id}">${a ? a.total.toLocaleString() : '—'}</span>
          <span class="stat-label">msgs</span>
        </div>
        <div class="stat-item">
          <span class="stat-value" id="errs-${c.Id}">${a ? a.errors.toLocaleString() : '—'}</span>
          <span class="stat-label">errors</span>
        </div>
        <div class="stat-item">
          <span class="stat-value">${formatLastSeen(c.last_seen)}</span>
          <span class="stat-label">last seen</span>
        </div>
      </div>
      <div class="card-actions">
        <button class="btn-edit" data-id="${c.Id}">Edit</button>
        <button class="btn-edit" data-users="${c.Id}" title="Create, edit and manage this client's logins">${icon('users')}Users<span class="muted small" style="margin-left:.3rem">${1 + String(c.team_emails || '').split(',').filter(s => s.trim()).length}</span></button>
        <button class="btn-edit" data-health="${c.Id}">${icon('pulse')}Health</button>
        <button class="btn-edit" data-warec="${c.Id}" title="Connect a WhatsApp number that was shared with Onshope but never reached this client">${icon('chat')}Recover WhatsApp</button>
        ${aiBtn}
        ${toggleBtn}
        <button class="btn-icon-danger" data-delete="${c.Id}" title="Delete client" aria-label="Delete client">${icon('trash')}</button>
        <button class="btn-view" data-open="${c.Id}">Open${icon('chevronRight')}</button>
      </div>
    </div>`;
}

function attachCardListeners() {
  grid.querySelectorAll('.btn-edit[data-id]').forEach(btn => {
    btn.addEventListener('click', () => openEditModal(btn.dataset.id));
  });
  grid.querySelectorAll('[data-health]').forEach(btn => {
    btn.addEventListener('click', () => openHealthModal(btn.dataset.health));
  });
  grid.querySelectorAll('[data-users]').forEach(btn => {
    btn.addEventListener('click', () => openUsersModal(btn.dataset.users));
  });
  grid.querySelectorAll('[data-warec]').forEach(btn => {
    btn.addEventListener('click', () => openWaRecoverModal(btn.dataset.warec));
  });
  grid.querySelectorAll('[data-open]').forEach(btn => {
    btn.addEventListener('click', () => uiGo('client', btn.dataset.open));
  });
  grid.querySelectorAll('.client-name[data-open-name]').forEach(el => {
    el.addEventListener('click', () => uiGo('client', el.dataset.openName));
  });
  grid.querySelectorAll('[data-delete]').forEach(btn => {
    btn.addEventListener('click', () => openDeleteModal(btn.dataset.delete));
  });
  grid.querySelectorAll('.btn-toggle[data-action]').forEach(btn => {
    btn.addEventListener('click', () => toggleStatus(btn.dataset.id, btn.dataset.action));
  });
  grid.querySelectorAll('[data-ai-card]').forEach(btn => {
    btn.addEventListener('click', () => toggleAiAgents(btn.dataset.aiCard, btn.dataset.aiOn === '1'));
  });
}

// ── Lazy analytics fetch ──────────────────────────────────────
// A few at a time (not one request per client all at once) and cached, so filtering or sorting
// re-renders instantly instead of re-fetching every card's numbers.
async function fetchAllAnalytics() {
  const cfg = getConfig();
  const queue = allClients.filter(c => !analyticsCache[c.Id]).map(c => c.Id);
  const worker = async () => { while (queue.length) await fetchClientAnalytics(queue.shift(), cfg); };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

async function fetchClientAnalytics(clientId, cfg) {
  try {
    const data = await apiGet(
      `${cfg.base}/api/v2/tables/${cfg.analytics}/records?where=(ClientId,eq,${clientId})&limit=1000`,
      cfg.token
    );
    const records = data.list || [];
    analyticsCache[clientId] = { total: records.length, errors: records.filter(r => r.error || r.Error || r.is_error).length };
    const msgsEl = document.getElementById(`msgs-${clientId}`);
    const errsEl = document.getElementById(`errs-${clientId}`);
    if (msgsEl) msgsEl.textContent = analyticsCache[clientId].total.toLocaleString();
    if (errsEl) errsEl.textContent = analyticsCache[clientId].errors.toLocaleString();
  } catch(_) { /* silent fail per card */ }
}

// ── Health modal ──
const healthOverlay = document.getElementById('health-overlay');
let _bkTimer = null;   // Backups: progress refresh while a backup runs
let healthModalId = null;
function closeHealthOverlay() { healthOverlay.classList.add('hidden'); healthModalId = null; _toolOpen = null; clearTimeout(_bkTimer); }
document.getElementById('health-modal-close').addEventListener('click', closeHealthOverlay);
healthOverlay.addEventListener('click', e => { if (e.target === healthOverlay) closeHealthOverlay(); });
const CHECK_ICON = { ok: '<span class="sdot ok"></span>', warn: '<span class="sdot warn"></span>', fail: '<span class="sdot fail"></span>', off: '<span class="sdot off"></span>' };
const CHECK_WORD = { ok: 'OK', warn: 'needs attention', fail: 'failing', off: 'not set up' };
// Older runs stored "Not configured" warnings for optional items; newer runs mark them "off".
const STATUS_ORDER = { fail: 0, warn: 1, ok: 2, off: 3 };
function openHealthModal(clientId) {
  const c = allClients.find(x => x.Id == clientId);
  if (!c) return;
  healthModalId = clientId; _toolOpen = null; _toolSeq++;
  document.getElementById('tool-head').classList.add('hidden');
  document.getElementById('health-modal-title').textContent = `Health — ${c.client_name || 'Client #' + c.Id}`;
  const log = healthLog(c);
  const latest = log[log.length - 1];
  const prev = log.length > 1 ? log[log.length - 2] : null;
  const prevBy = Object.fromEntries((prev?.results || []).map(r => [r.key, r]));
  const groups = {};
  (latest?.results || []).forEach(r => { (groups[r.category || 'other'] = groups[r.category || 'other'] || []).push(r); });
  Object.values(groups).forEach(rows => rows.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)));
  const catLabel = { integration: 'Integration Health', crm: 'CRM Functionality', chatbot: 'AI Chatbot Health', automation: 'Automation Health', database: 'Database Health', reliability: 'Reliability (Service Targets)', sheets: 'Google Sheets', core: 'Core automation', other: 'Other' };
  const counts = { fail: 0, warn: 0, ok: 0, off: 0 };
  (latest?.results || []).forEach(r => { if (r.status in counts) counts[r.status]++; });
  const sum = latest ? `<div class="health-sum">${['fail', 'warn', 'ok', 'off'].filter(k => counts[k]).map(k => `<span class="${k}">${counts[k]} ${CHECK_WORD[k]}</span>`).join('')}
      <span title="${escHtml(new Date(latest.ts).toLocaleString('en-GB'))}">Checked ${escHtml(new Date(latest.ts).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</span></div>` : '';
  const row = r => {
    const was = prevBy[r.key];
    const changed = was && was.status !== r.status ? `<span class="check-change" title="Previous run: ${escHtml(was.detail || '')}">was ${escHtml(CHECK_WORD[was.status] || was.status)}</span>` : '';
    const ms = Number.isFinite(r.ms) && r.status !== 'off' ? `<span class="check-meta">${r.ms < 1000 ? r.ms + ' ms' : (r.ms / 1000).toFixed(1) + ' s'}</span>` : '';
    return `<div class="check-row ${escHtml(r.status)}"><span title="${escHtml(CHECK_WORD[r.status] || r.status)}">${CHECK_ICON[r.status] || CHECK_ICON.off}</span><div class="check-main"><b>${escHtml(r.label || r.key)}</b>${changed}<div class="muted small">${escHtml(r.detail || '')}</div>${r.hint && r.status !== 'ok' ? `<div class="check-hint">${escHtml(r.hint)}</div>` : ''}${Array.isArray(r.items) && r.items.length && r.status !== 'ok' ? `<ul class="muted small" style="margin:.3rem 0 0 1rem;padding:0">${r.items.map(i => `<li><b>${escHtml(i.label || '')}</b> ${escHtml(i.detail || '')}</li>`).join('')}</ul>` : ''}</div>${ms}</div>`;
  };
  document.getElementById('health-modal-body').innerHTML = `
    <div class="filter-bar" style="justify-content:space-between">
      <div>${healthChip(c)}</div>
      <button class="btn-mini primary" id="health-run-one">▶ Run checks now</button>
    </div>
    ${sum}
    ${latest ? Object.entries(groups).map(([cat, rows]) => `
      <div class="modal-section-label">${escHtml(catLabel[cat] || cat)}</div>
      ${rows.map(row).join('')}`).join('')
      : '<div class="empty-state" style="padding:2rem 1rem"><p>No health check has run for this client yet — click <b>Run checks now</b>.</p></div>'}
    ${log.length > 1 ? `<div class="modal-section-label">History (last ${log.length} runs)</div>
      <div class="hist">${log.map(run => { const st = run.results?.some(r => r.status === 'fail') ? 'fail' : run.results?.some(r => r.status === 'warn') ? 'warn' : 'ok'; const bad = (run.results || []).filter(r => r.status === 'fail' || r.status === 'warn').map(r => r.label).join(', '); return `<span class="hist-dot ${st}" title="${escHtml(new Date(run.ts).toLocaleString('en-GB'))} — ${HEALTH_LABELS[st]}${bad ? ': ' + escHtml(bad) : ''}"></span>`; }).join('')}</div>` : ''}`;
  document.getElementById('health-run-one').addEventListener('click', () => runClientHealth(clientId, true));
  healthOverlay.classList.remove('hidden');
}
// ── Tools: every tool window opens at once ──
// Each tool's last answer is kept (this tab; Storage also across visits, it's slow to measure), so
// a window shows it immediately and refreshes in the background ("Updated 2 min ago" + Refresh in
// its header). Opening the Tools page fetches the quick ones ahead of time and puts a one-line
// status on each card. A background answer never replaces a view the admin has started typing in
// or while a long job (Copy all) runs: the header offers "New data — Refresh" instead.
const TOOLS = {};            // key → { title, path, render(body, d), stat(d), timeout, persist, prefetch }
const _toolMem = {}, _toolInflight = {};
let _toolOpen = null, _toolSeq = 0, _toolDirty = false;
function toolDefine(key, def) { TOOLS[key] = { timeout: 30000, prefetch: true, ...def }; }
function _toolStore(key) { return TOOLS[key]?.persist ? localStorage : sessionStorage; }
function toolCached(key) {
  if (_toolMem[key]) return _toolMem[key];
  try { const v = JSON.parse(_toolStore(key).getItem('lv_tool_' + key) || 'null'); if (v?.d) return (_toolMem[key] = v); } catch (_) {}
  return null;
}
function _toolPut(key, d) {
  const v = _toolMem[key] = { d, at: Date.now() };
  try { _toolStore(key).setItem('lv_tool_' + key, JSON.stringify(v)); } catch (_) { /* full — memory only */ }
  _toolCardStat(key);
}
function toolForget() { Object.keys(TOOLS).forEach(k => { delete _toolMem[k]; try { sessionStorage.removeItem('lv_tool_' + k); localStorage.removeItem('lv_tool_' + k); } catch (_) {} }); }
// One request per tool at a time: a prefetch still running is reused when the window opens.
function _toolFetch(key) {
  if (!_toolInflight[key]) {
    const t = TOOLS[key];
    _toolInflight[key] = adminApi(t.path, { timeout: t.timeout }).then(d => { _toolPut(key, d); return d; })
      .finally(() => { delete _toolInflight[key]; });
  }
  return _toolInflight[key];
}
function _toolAgo(at) {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return s < 10 ? 'just now' : s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
function _toolCardStat(key) {
  const el = document.querySelector(`[data-tool-stat="${key}"]`), c = toolCached(key);
  if (!el || !c) return;
  let st = null; try { st = TOOLS[key].stat?.(c.d); } catch (_) {}
  if (!st) return;
  el.className = 'tool-stat small ' + (st.level || '');
  el.textContent = st.text + (TOOLS[key].persist ? ` · ${_toolAgo(c.at)}` : '');
}
function _toolHead(text, busy) {
  const st = document.getElementById('tool-status');
  st.innerHTML = text; st.classList.toggle('busy', !!busy);
}
function _toolSkeleton(msg) {
  return `<div class="tool-skel" aria-busy="true"><p class="muted small">${escHtml(msg)}</p>${'<div class="skel"></div>'.repeat(2)}<div class="skel" style="width:70%"></div><div class="skel" style="width:85%"></div><div class="skel" style="width:55%"></div></div>`;
}
// Open (or refresh) tool `key`. force: show the fresh answer even if the view was touched (after
// an action the admin just took). A tool already on screen is refreshed in place.
async function toolOpen(key, { force = false } = {}) {
  const t = TOOLS[key], body = document.getElementById('health-modal-body');
  const already = _toolOpen === key && !healthOverlay.classList.contains('hidden');
  const seq = ++_toolSeq;
  healthModalId = null; _toolOpen = key;
  document.getElementById('health-modal-title').textContent = t.title;
  document.getElementById('tool-head').classList.remove('hidden');
  healthOverlay.classList.remove('hidden');
  const draw = (d) => { _toolDirty = false; t.render(body, d); };
  const cached = toolCached(key);
  if (!already) {
    if (cached) { try { draw(cached.d); } catch (e) { console.warn(key, e); body.innerHTML = _toolSkeleton(t.loading || 'Loading…'); } }
    else body.innerHTML = _toolSkeleton(t.loading || 'Loading…');
  }
  _toolHead(cached ? `Updated ${_toolAgo(cached.at)} · updating…` : 'Loading…', true);
  let d;
  try { d = await _toolFetch(key); }
  catch (e) {
    if (seq !== _toolSeq) return;
    if (cached || already) { _toolHead(`Could not update: ${escHtml(e.message)}${cached ? ' · showing ' + _toolAgo(cached.at) : ''}`); showToast(e.message, 'error'); }
    else { _toolHead(''); body.innerHTML = `<div class="check-row warn"><span>⚠️</span><div class="check-main"><b>Could not load</b><div class="muted small">${escHtml(e.message)}</div></div><button class="btn-mini primary" id="tool-retry">Try again</button></div>`; document.getElementById('tool-retry').onclick = () => toolOpen(key); }
    return;
  }
  if (seq !== _toolSeq || _toolOpen !== key || healthOverlay.classList.contains('hidden')) return;
  if (!force && (t.busy?.() || (_toolDirty && (cached || already)))) { _toolHead('New data ready · <a href="#" id="tool-apply">show it</a>'); document.getElementById('tool-apply').onclick = (e) => { e.preventDefault(); if (!t.busy?.()) toolOpen(key, { force: true }); }; return; }
  try { draw(d); } catch (e) { console.error(key, e); body.innerHTML = `<p class="muted">Could not show: ${escHtml(e.message)}</p>`; }
  _toolHead('Updated just now');
}
// Opening the Tools page: fetch the quick tools ahead (2 at a time, only what's over 60 s old),
// so clicking a card shows a fresh answer at once.
let _toolPrefetching = false;
async function toolPrefetch() {
  Object.keys(TOOLS).forEach(_toolCardStat);
  if (_toolPrefetching || !adminSessionToken) return;
  _toolPrefetching = true;
  const due = Object.keys(TOOLS).filter(k => TOOLS[k].prefetch && !(Date.now() - (toolCached(k)?.at || 0) < 60000));
  const next = async () => { while (due.length) { const k = due.shift(); try { await _toolFetch(k); } catch (_) {} } };
  try { await Promise.all([next(), next()]); } finally { _toolPrefetching = false; }
}
// Header: Refresh, and the keyboard — Esc closes the window, R refreshes it (outside text boxes).
document.getElementById('tool-refresh').addEventListener('click', () => _toolOpen && toolOpen(_toolOpen, { force: true }));
document.getElementById('health-modal-body').addEventListener('input', () => { _toolDirty = true; });
document.addEventListener('keydown', (e) => {
  if (healthOverlay.classList.contains('hidden') || document.querySelector('#ui-dlg:not(.hidden), #cmdk:not(.hidden)')) return;
  if (e.key === 'Escape') { closeHealthOverlay(); return; }
  if ((e.key === 'r' || e.key === 'R') && _toolOpen && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) { e.preventDefault(); toolOpen(_toolOpen, { force: true }); }
});
setInterval(() => { if (document.body.dataset.page === 'tools') Object.keys(TOOLS).forEach(_toolCardStat); }, 60000);

// ── 🔔 Alerts — platform errors (ops_events) go to WhatsApp, plus a daily health report at
// 08:00 UAE (summary + one per client). Backend: handleAdminOpsAlerts in worker.js.
toolDefine('alerts', { title: 'Alerts — WhatsApp monitoring', path: '/admin/ops-alerts', render: renderAlerts,
  stat: d => Array.isArray(d.recent) && { level: d.recent.length ? 'warn' : 'ok', text: `${d.recent.length ? d.recent.length + ' recent platform error(s)' : 'No platform errors'}${d.sender_client_id || d.sender_from_env ? '' : ' · choose a sender'}` } });
function openAlertsModal(opts) { return toolOpen('alerts', opts); }
function renderAlerts(body, d) {
  d.recent = d.recent || [];
  const name = id => { const c = allClients.find(x => x.Id == id); return c ? `${c.client_name || 'Client'} (#${id})` : (id ? `#${id}` : 'Platform'); };
  const opts = allClients.slice().sort((a, b) => String(a.client_name || '').localeCompare(String(b.client_name || '')))
    .map(c => `<option value="${c.Id}" ${c.Id == d.sender_client_id ? 'selected' : ''}>${escHtml(c.client_name || 'Client')} (#${c.Id})</option>`).join('');
  body.innerHTML = `
    <div class="modal-section-label">Where alerts go</div>
    <div class="check-row ${d.to ? 'ok' : 'warn'}">${d.to ? CHECK_ICON.ok : CHECK_ICON.warn}<div class="check-main"><b>WhatsApp ${escHtml(d.to || 'not set')}</b>
      <div class="muted small">Every platform error (once per hour per kind), and every day at ${escHtml(d.report_time || '08:00 UAE')} a summary of all accounts plus one health report per client with its platform errors. Set by OPS_ALERT_WHATSAPP in wrangler.toml.</div></div></div>
    <div class="modal-section-label">Sent from (an account with WhatsApp connected)</div>
    <div class="filter-bar"><select id="ops-sender" ${d.sender_from_env ? 'disabled' : ''}><option value="">Choose account…</option>${opts}</select>
      <button class="btn-mini primary" id="ops-sender-save" ${d.sender_from_env ? 'disabled' : ''}>Save</button></div>
    <div class="modal-section-label">WhatsApp templates (created automatically on the sending account)</div>
    <div class="muted small" style="margin-bottom:.4rem" id="ops-templates">Alerts: <b>${escHtml(d.template || 'not created yet')}</b> · Client reports: <b>${escHtml(d.client_template || 'not created yet')}</b>. Until Meta approves them, messages go as plain text (delivered only within 24 h of this number messaging the sender).</div>
    <div class="filter-bar">
      <button class="btn-mini primary" id="ops-test">Send test alert</button>
      <button class="btn-mini" id="ops-report">Send today's report now</button>
    </div>
    <div class="modal-section-label">Latest platform errors (${d.recent.length})</div>
    ${d.recent.length ? d.recent.map(r => `<div class="check-row fail">${CHECK_ICON.fail}<div class="check-main"><b>${escHtml(r.context)}</b> <span class="check-meta">${escHtml(name(r.client_id))}</span><div class="muted small">${escHtml(r.message || '')} — ${escHtml(new Date(r.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</div></div></div>`).join('') : '<p class="muted small">No platform errors recorded yet.</p>'}`;
  const act = async (payload, okMsg) => {
    try { const r = await adminApi('/admin/ops-alerts', { method: 'POST', body: payload }); showToast(r.note || okMsg); openAlertsModal({ force: true }); }
    catch (e) { showToast(e.message, 'error'); }
  };
  document.getElementById('ops-sender-save')?.addEventListener('click', () => { const v = document.getElementById('ops-sender').value; if (v) act({ action: 'sender', client_id: Number(v) }, 'Sender saved'); });
  document.getElementById('ops-report').addEventListener('click', async () => { if (await uiConfirm('Send the health report (summary + one message per client) to WhatsApp now?')) act({ action: 'report' }, 'Report sent'); });
  document.getElementById('ops-test').addEventListener('click', () => act({ action: 'test' }, 'Test alert sent'));
}
document.getElementById('cl-alerts').addEventListener('click', () => openAlertsModal());
// ── 🗄️ Storage — NocoDB size per table and the D1 fit (Phase 3 planning). handleAdminStorageReport.
function fmtBytes(n) { n = Number(n) || 0; return n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B'; }
toolDefine('storage', { title: 'Storage — NocoDB size and D1 fit', path: '/admin/storage-report', render: renderStorage, timeout: 180000, persist: true, prefetch: false,
  loading: 'Measuring every NocoDB table… this can take a minute. You can close this window — the result is kept.',
  stat: d => d.tables && { level: /comfortably/.test(d.verdict) ? 'ok' : 'warn', text: `${fmtBytes(d.totalBytes)} in NocoDB` } });
function openStorageModal(opts) {
  // A measurement under 6 hours old is shown as it is; Refresh measures again.
  const c = toolCached('storage');
  if (c && Date.now() - c.at < 6 * 3600e3 && !opts?.force && _toolOpen !== 'storage') {
    _toolOpen = 'storage'; healthModalId = null; _toolSeq++;
    document.getElementById('health-modal-title').textContent = TOOLS.storage.title;
    document.getElementById('tool-head').classList.remove('hidden');
    healthOverlay.classList.remove('hidden');
    renderStorage(document.getElementById('health-modal-body'), c.d);
    _toolHead(`Measured ${_toolAgo(c.at)}`);
    return;
  }
  return toolOpen('storage', opts);
}
function renderStorage(body, d) {
  const num = n => Number(n || 0).toLocaleString('en-GB');
  const tile = (label, value) => `<span><b>${escHtml(value)}</b> ${escHtml(label)}</span>`;
  body.innerHTML = `
    <div class="health-sum" id="st-summary">
      ${tile('in NocoDB (estimate)', fmtBytes(d.totalBytes))}
      ${tile('rows', num(d.totalRows))}
      ${tile('added in 30 days', d.growthBytes30 == null ? 'unknown' : fmtBytes(d.growthBytes30))}
      ${tile('in D1 today', d.d1Bytes == null ? 'unknown' : fmtBytes(d.d1Bytes))}
      ${tile('to reach 10 GB', d.monthsTo10GB == null ? '—' : d.monthsTo10GB + ' months')}
    </div>
    <div class="check-row ${/comfortably/.test(d.verdict) ? 'ok' : 'warn'}" id="st-verdict">${/comfortably/.test(d.verdict) ? CHECK_ICON.ok : CHECK_ICON.warn}<div class="check-main"><b>${escHtml(d.verdict)}</b><div class="muted small">${escHtml(d.note || '')}</div></div></div>
    <div class="modal-section-label">Tables (biggest first)</div>
    <div style="overflow:auto"><table class="small" style="width:100%;border-collapse:collapse" id="st-table">
      <thead><tr style="text-align:left"><th>Table</th><th style="text-align:right">Rows</th><th style="text-align:right">Avg row</th><th style="text-align:right">Size</th><th style="text-align:right">+30 days</th><th>Biggest fields</th></tr></thead>
      <tbody>${d.tables.map(t => `<tr style="border-top:1px solid var(--line,#e5e7eb)"><td>${escHtml(t.title)}</td><td style="text-align:right">${num(t.rows)}</td><td style="text-align:right">${fmtBytes(t.avgRowBytes)}</td><td style="text-align:right"><b>${fmtBytes(t.estBytes)}</b></td><td style="text-align:right">${t.added30 == null ? '—' : num(t.added30) + ' rows'}</td><td class="muted">${escHtml(t.biggestFields.slice(0, 3).map(f => `${f.field} ${fmtBytes(f.avgBytes)}`).join(', '))}</td></tr>`).join('')}</tbody>
    </table></div>
    ${d.errors?.length ? `<div class="modal-section-label">Not measured</div><div class="muted small">${d.errors.map(escHtml).join('<br>')}</div>` : ''}
    <div class="filter-bar" style="margin-top:.6rem"><button class="btn-mini" id="st-copy">${icon('copy')}Copy as text</button></div>`;
  document.getElementById('st-copy').addEventListener('click', () => {
    const txt = [`NocoDB storage report ${d.at}`, `Total ${fmtBytes(d.totalBytes)} in ${num(d.totalRows)} rows; +${d.growthBytes30 == null ? '?' : fmtBytes(d.growthBytes30)} in 30 days; D1 today ${d.d1Bytes == null ? '?' : fmtBytes(d.d1Bytes)}`, d.verdict, '',
      ...d.tables.map(t => `${t.title}: ${num(t.rows)} rows × ${fmtBytes(t.avgRowBytes)} = ${fmtBytes(t.estBytes)}; +${t.added30 ?? '?'} rows/30d; biggest: ${t.biggestFields.slice(0, 3).map(f => f.field + ' ' + fmtBytes(f.avgBytes)).join(', ')}`)].join('\n');
    navigator.clipboard?.writeText(txt).then(() => showToast('Copied'), () => showToast('Copy failed', 'error'));
  });
}
document.getElementById('cl-storage').addEventListener('click', () => openStorageModal());
// ── Client mix-ups — settings two clients share, and chats holding another client's messages
// (worker client-mixups.js). Only reads; not fetched ahead, it looks through every account's chats.
toolDefine('mixups', { title: 'Client mix-ups', path: '/admin/client-mixups', render: renderMixups, loading: 'Checking every client…', prefetch: false, timeout: 60000,
  stat: d => { const p = mixProblems(d), f = (d.shared || []).some(x => x.level === 'fail'); return { level: f ? 'fail' : p ? 'warn' : 'ok', text: p ? `${p} thing(s) to look at` : 'No mix-ups found' }; } });
function mixProblems(d) { return (d.shared || []).filter(x => x.level !== 'info').length + (d.chats || []).length + (d.failed || []).length + (d.channels_read === false ? 1 : 0); }
function renderMixups(body, d) {
  const who = id => `${escHtml(d.names?.[id] || 'Client')} (#${id})`, n = mixProblems(d);
  const row = (level, title, meta, text) => `<div class="check-row ${level}" data-mix="${level}">${CHECK_ICON[level]}<div class="check-main"><b>${title}</b> <span class="check-meta">${meta}</span><div class="muted small">${text}</div></div></div>`;
  const when = t => t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const missed = [...(d.failed || []).map(id => row('warn', who(id), 'chats not checked', 'The database did not answer. Press Refresh to try again.')), ...(d.channels_read === false ? [row('warn', 'Direct WhatsApp numbers', 'not checked', 'The database did not answer. Press Refresh to try again.')] : [])];
  body.innerHTML = row(n ? 'warn' : 'ok', n ? `${n} thing(s) to look at` : 'No mix-ups found', '', `${d.checked} active client(s) checked. This check changes nothing.`)
    + missed.join('')
    + `<div class="modal-section-label">Shared settings</div>` + ((d.shared || []).map(x => row(x.level === 'info' ? 'ok' : x.level, escHtml(x.title), escHtml(x.label), `${x.client_ids.map(who).join(' · ')}<br>${escHtml(x.fix)}`)).join('') || '<p class="muted small">No two clients share a number, inbox, link or lead-form page.</p>')
    + `<div class="modal-section-label">Chats holding another client's messages</div>` + ((d.chats || []).map(x => row('warn', who(x.client_id), `${x.messages} message(s) in ${x.chats} chat(s)`, `From ${who(x.from_client_id)}, inbox ${escHtml(x.inbox_id)} · latest ${escHtml(when(x.last_at))}`)).join('') || '<p class="muted small">None found in each client\'s newest 20,000 messages.</p>');
}
document.getElementById('cl-mixups').addEventListener('click', () => toolOpen('mixups'));
// ── Duplicate leads — leads of one account sharing a phone (worker lead-merge.js). Merged
// automatically every 15 minutes; here: how many there are now, and merge them at once.
let _dupBusy = false;
toolDefine('dups', { title: 'Duplicate leads — one customer, one chat', path: '/admin/leads/duplicates', render: renderDups, loading: 'Checking every account…', busy: () => _dupBusy,
  stat: d => Array.isArray(d.clients) && { level: d.total ? 'warn' : 'ok', text: d.total ? `${d.total} duplicate(s) in ${d.clients.length} account(s)` : 'No duplicates' } });
function openDupsModal(opts) { return toolOpen('dups', opts); }
function renderDups(body, d) {
  d.clients = d.clients || [];
  body.innerHTML = `
    <div class="check-row ${d.total ? 'warn' : 'ok'}" id="dup-sum"><span>${d.total ? '⚠️' : '✅'}</span><div class="check-main"><b>${d.total ? `${d.total} duplicate lead(s) in ${d.clients.length} account(s)` : 'No duplicate leads'}</b>
      <div class="muted small">Same WhatsApp number twice in one account. Merged automatically every 15 minutes: the older lead is kept, chats, notes, tags and call logs move onto it, and the other is saved in the merge log before it's removed.</div></div></div>
    ${d.clients.map((c) => `<div class="check-row warn"><span>🔗</span><div class="check-main"><b>${escHtml(c.client_name || 'Client')} (#${c.client_id})</b> <span class="check-meta">${c.leads} duplicate(s)</span>
      <div class="muted small">${c.sample.map((g) => `…${escHtml(g.key.slice(-4))}: keep #${g.primary}, merge #${g.dups.join(', #')}`).join(' · ')}</div></div>
      <button class="btn-mini" data-merge="${c.client_id}">Merge now</button></div>`).join('')}
    ${d.total ? '<div class="filter-bar" style="margin-top:.6rem"><button class="btn-mini primary" id="dup-all">Merge all now</button></div>' : ''}`;
  // Merging one account: its row goes at once (it's done on the server in the background of this
  // view), and the list is checked again afterwards.
  const run = async (payload, btn) => {
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Merging…'; _dupBusy = true;
    try {
      const r = await adminApi('/admin/leads/duplicates', { method: 'POST', body: payload, timeout: 120000 });
      showToast(`Merged ${r.merged} lead(s)${r.errors?.length ? ` · ${r.errors.length} left (see log)` : ''}`); if (r.errors?.length) console.warn('merge', r.errors);
      if (payload.client_id && !r.errors?.length) btn.closest('.check-row')?.remove();
      _dupBusy = false; openDupsModal({ force: true });
    } catch (e) { _dupBusy = false; showToast(e.message, 'error'); btn.disabled = false; btn.textContent = label; }
  };
  body.querySelectorAll('[data-merge]').forEach((b) => b.addEventListener('click', () => run({ client_id: Number(b.dataset.merge) }, b)));
  document.getElementById('dup-all')?.addEventListener('click', async (e) => { if (await uiConfirm(`Merge all ${d.total} duplicate lead(s) in ${d.clients.length} account(s) now? The older lead is kept; the other is saved in the merge log.`, { title: 'Merge duplicates', okLabel: 'Merge all' })) run({}, e.target); });
}
document.getElementById('cl-dups').addEventListener('click', () => openDupsModal());
// ── Backups — every account's leads to R2 (worker backups.js). Auto on/off and time (UAE), back up
// now, progress while a run is going, past runs, and one account's backup as a .ndjson.gz download.
// ── NocoDB copy (Phase 6A) — changes reach the NocoDB backup only in a copy window (worker nc-copy.js).
toolDefine('nccopy', { title: 'NocoDB copy — backup schedule', path: '/admin/nc-copy', render: renderNcCopy,
  stat: d => d.settings && (() => { const w = Object.values(d.pending || {}).reduce((a, n) => a + Number(n || 0), 0);
    const s = d.settings; return { level: d.running ? '' : s.last_stats?.expired ? 'warn' : 'ok',
      text: d.running ? 'Copying now…' : `${s.mode === 'live' ? 'Live' : s.mode === 'off' ? 'Manual only' : `${s.schedule[0].toUpperCase() + s.schedule.slice(1)} ${s.time} UAE`} · ${w.toLocaleString('en-GB')} waiting` }; })() });
function renderNcCopy(body, d) {
  const s = d.settings || {}, p = d.pending || {}, f = d.failed || {}, st = s.last_stats || null;
  const n = (v) => Number(v || 0).toLocaleString('en-GB');
  const when = (ms) => ms ? new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
  const total = Object.values(p).reduce((a, x) => a + Number(x || 0), 0);
  body.innerHTML = `
    <div class="check-row ${d.running ? 'warn' : st?.expired ? 'warn' : 'ok'}" id="nc-sum"><span>${d.running ? '⏳' : st?.expired ? '⚠️' : '✅'}</span><div class="check-main">
      <b>${d.running ? `Copying to NocoDB now (until ${escHtml(new Date(s.window_until).toLocaleTimeString('en-GB', { timeStyle: 'short' }))} at the latest)` : `Last copy finished: ${escHtml(when(s.last_finished))}${st?.expired ? ` — stopped with ${n(st.total_left)} left (NocoDB too slow)` : ''}`}</b>
      <div class="muted small">Everything lives in D1; NocoDB is only a backup copy. Changes wait in a queue and are copied ${s.mode === 'live' ? 'straight after every save (live)' : s.mode === 'off' ? 'only when you press Copy now' : `${escHtml(s.schedule)} at ${escHtml(s.time)} UAE`}. ${d.nocodb_down ? '<b>NocoDB is not answering right now</b> — a copy waits for it.' : ''}</div></div></div>
    <div class="health-sum" id="nc-pending">
      <span><b>${n(p.leads)}</b> lead changes</span><span><b>${n(p.modules)}</b> order / catalogue changes</span><span><b>${n(p.clients)}</b> account settings</span><span><b>${n(p.accounts)}</b> new accounts</span>
      <span><b>${n(Number(f.leads || 0) + Number(f.modules || 0))}</b> refused by NocoDB</span>
    </div>
    <div class="modal-section-label">When to copy</div>
    <div class="filter-bar">
      <select id="nc-mode"><option value="scheduled">On a schedule</option><option value="live">Live (every save)</option><option value="off">Only when I press Copy now</option></select>
      <select id="nc-schedule"><option value="nightly">Nightly</option><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option></select>
      <input type="time" id="nc-time" value="${escHtml(s.time || '01:30')}" style="width:110px"> <span class="muted small">UAE time</span>
      <button class="btn-mini" id="nc-save">Save</button>
    </div>
    <div class="muted small" style="margin:.2rem 0 .6rem">${s.mode_from === 'wrangler' ? 'Now set by NC_COPY_MODE in wrangler.toml — saving here takes over.' : ''} The 03:30 backup to R2 is separate and keeps running every day.</div>
    <div class="filter-bar">
      ${d.running ? '<button class="btn-mini" id="nc-stop">Stop copying</button>' : `<button class="btn-mini primary" id="nc-run" ${s.mode === 'live' || !total ? 'disabled' : ''}>Copy now${total ? ` (${n(total)})` : ''}</button>`}
    </div>
    ${st ? `<div class="modal-section-label">Last copy</div><p class="muted small" id="nc-last">Started ${escHtml(when(s.last_started))} (${st.by === 'admin' ? 'Copy now' : 'schedule'}), took ${n(st.minutes)} min${st.total_left ? `, ${n(st.total_left)} left for next time` : ', everything copied'}.${st.error ? ` Error: ${escHtml(st.error)}` : ''}</p>` : ''}`;
  document.getElementById('nc-mode').value = s.mode || 'scheduled';
  document.getElementById('nc-schedule').value = s.schedule || 'nightly';
  const post = async (payload, okMsg, btn) => {
    if (btn) btn.disabled = true;
    try { const r = await adminApi('/admin/nc-copy', { method: 'POST', body: payload }); showToast(okMsg); _toolPut('nccopy', r); if (_toolOpen === 'nccopy') { renderNcCopy(body, r); _toolHead('Updated just now'); } }
    catch (e) { showToast(e.message, 'error'); if (btn) btn.disabled = false; }
  };
  document.getElementById('nc-save').addEventListener('click', (e) => post({ action: 'settings', mode: document.getElementById('nc-mode').value, schedule: document.getElementById('nc-schedule').value, time: document.getElementById('nc-time').value }, 'NocoDB copy schedule saved', e.target));
  document.getElementById('nc-run')?.addEventListener('click', (e) => post({ action: 'run' }, 'Copy started — it runs in the background every minute until done', e.target));
  document.getElementById('nc-stop')?.addEventListener('click', (e) => post({ action: 'stop' }, 'Copy stopped — the rest waits for the next one', e.target));
}
document.getElementById('cl-nccopy').addEventListener('click', () => toolOpen('nccopy'));
// ── D1 load — the heaviest kinds of D1 query over the last hours (worker d1-guard.js counts them;
// /admin/d1-load adds every server's counts up). Used to find what makes D1 "overloaded".
toolDefine('d1load', { title: 'D1 load — heaviest queries', path: '/admin/d1-load?hours=2', render: renderD1Load,
  stat: d => d.total && { level: d.busy_today?.gaveUp ? 'fail' : d.total.over ? 'warn' : 'ok',
    text: `${Number(d.total.n).toLocaleString('en-GB')} queries in 2 h${d.total.over ? ` · ${d.total.over} refused as overloaded` : ' · none overloaded'}` } });
function renderD1Load(body, d) {
  const n = (v) => Number(v || 0).toLocaleString('en-GB');
  const t = d.total || {}, b = d.busy_today || {};
  const table = (rows, id) => rows?.length ? `<div style="overflow:auto"><table class="small" style="width:100%;border-collapse:collapse" id="${id}">
    <thead><tr style="text-align:left"><th>Query (numbers and text blanked)</th><th style="text-align:right">Runs</th><th style="text-align:right">Rows read</th><th style="text-align:right">Rows written</th><th style="text-align:right">Time (s)</th><th style="text-align:right">Avg ms</th><th style="text-align:right">Refused</th></tr></thead>
    <tbody>${rows.map((r) => `<tr style="border-top:1px solid var(--line,#e5e7eb)"><td class="muted" style="word-break:break-word;font-family:monospace;font-size:11px">${escHtml(r.sql)}</td><td style="text-align:right">${n(r.n)}</td><td style="text-align:right"><b>${n(r.rr)}</b></td><td style="text-align:right">${n(r.rw)}</td><td style="text-align:right">${(Number(r.ms || 0) / 1000).toFixed(1)}</td><td style="text-align:right">${n(r.avg_ms)}</td><td style="text-align:right">${r.over ? `<b>${n(r.over)}</b>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">Nothing recorded yet — counts appear within a minute of use.</p>';
  body.innerHTML = `
    <div class="health-sum" id="d1-summary">
      <span><b>${n(t.n)}</b> queries (2 h)</span><span><b>${n(t.rr)}</b> rows read</span><span><b>${n(t.rw)}</b> rows written</span>
      <span><b>${n(t.over)}</b> refused as overloaded</span><span><b>${n(b.retries)}</b> retried today</span><span><b>${n(b.gaveUp)}</b> still failed today</span>
    </div>
    <p class="muted small">D1 refuses work past a limit per 10 seconds. The queries reading the most rows are usually the cause — fixing the top few of the first list makes "overloaded" go away. Counts come from ${n(d.isolates)} server(s); a new server's counts appear within a minute.</p>
    ${d.tune ? `<div class="modal-section-label">Speed-ups (switch off if anything looks wrong)</div>
    <div id="d1-tune" class="small" style="display:grid;gap:.4rem;margin-bottom:.6rem">
      <label><input type="checkbox" data-k="chats_fast" ${d.tune.chats_fast ? 'checked' : ''}> <b>Chats counters</b> — one pass, reused until a chat changes</label>
      <label><input type="checkbox" data-k="leads_client_idx" ${d.tune.leads_client_idx ? 'checked' : ''}> <b>Leads account index</b> —
        <span class="muted">${d.tune.leads_client_idx_built ? `built${d.tune.leads_client_idx_built_at ? ' ' + escHtml(new Date(d.tune.leads_client_idx_built_at).toLocaleString('en-GB')) : ''}` : d.tune.leads_client_idx ? 'waiting for tonight (01:00–05:00 UAE)' : 'off'}</span></label>
    </div>` : ''}
    ${d.by_overload?.length ? `<div class="modal-section-label">Refused as overloaded</div>${table(d.by_overload, 'd1-over')}` : ''}
    <div class="modal-section-label">Most rows read</div>${table(d.by_rows_read, 'd1-rr')}
    <div class="modal-section-label">Most time</div>${table(d.by_time, 'd1-time')}
    <div class="modal-section-label">Run most often</div>${table(d.by_count, 'd1-count')}
    <div class="filter-bar" style="margin-top:.6rem"><button class="btn-mini" id="d1-copy">${icon('copy')}Copy as text</button></div>`;
  document.querySelectorAll('#d1-tune input[data-k]').forEach((el) => el.addEventListener('change', async () => {
    el.disabled = true;
    try { await adminApi('/admin/d1-tune', { method: 'POST', body: { [el.dataset.k]: el.checked } }); showToast(el.checked ? 'Switched on' : 'Switched off', 'success'); toolOpen('d1load', { force: true }); }
    catch (e) { el.checked = !el.checked; showToast('Could not change it: ' + e.message, 'error'); }
    finally { el.disabled = false; }
  }));
  document.getElementById('d1-copy').addEventListener('click', () => {
    const line = (r) => `${r.n} runs · ${r.rr} rows read · ${r.rw} written · ${(r.ms / 1000).toFixed(1)} s · avg ${r.avg_ms} ms · refused ${r.over} — ${r.sql}`;
    const txt = [`D1 load, last ${d.hours} h: ${t.n} queries, ${t.rr} rows read, ${t.over} refused; today retried ${b.retries || 0}, failed ${b.gaveUp || 0}`,
      '', 'Most rows read:', ...(d.by_rows_read || []).map(line), '', 'Most time:', ...(d.by_time || []).map(line), '', 'Refused:', ...(d.by_overload || []).map(line)].join('\n');
    navigator.clipboard?.writeText(txt).then(() => showToast('Copied'), () => showToast('Copy failed', 'error'));
  });
}
document.getElementById('cl-d1load').addEventListener('click', () => toolOpen('d1load'));
// ── Still using NocoDB (Phase 6B) — every kind of request that still reaches NocoDB (worker
// nc-usage.js), page or server, with how it ended. The aim is no page requests at all.
toolDefine('ncusage', { title: 'Still using NocoDB', path: '/admin/nc-usage?hours=24', render: renderNcUsage,
  stat: d => d.total && { level: d.total.page ? 'warn' : 'ok',
    text: d.total.n ? `${Number(d.total.n).toLocaleString('en-GB')} in 24 h · ${Number(d.total.page).toLocaleString('en-GB')} from pages · ${Number(d.total.failed).toLocaleString('en-GB')} failed` : 'None in 24 h' } });
function renderNcUsage(body, d) {
  const n = (v) => Number(v || 0).toLocaleString('en-GB');
  const t = d.total || {};
  const rows = d.rows || [];
  body.innerHTML = `
    <div class="health-sum" id="ncu-summary"><span><b>${n(t.n)}</b> requests (24 h)</span><span><b>${n(t.page)}</b> from pages</span><span><b>${n(t.failed)}</b> failed</span></div>
    <p class="muted small">"page:…" rows are what a client's screen still needs NocoDB for — those are the ones to move to D1. "server:…" rows are the Worker's own jobs (the nightly copy, backups, column copies).</p>
    ${rows.length ? `<div style="overflow:auto"><table class="small" id="ncu-table" style="width:100%;border-collapse:collapse">
      <thead><tr style="text-align:left"><th>From</th><th>Request</th><th style="text-align:right">Count</th><th style="text-align:right">Failed</th><th style="text-align:right">Avg ms</th><th>Last failure</th></tr></thead>
      <tbody>${rows.map((r) => `<tr style="border-top:1px solid var(--line,#e5e7eb)"><td>${escHtml(r.src)}</td><td style="font-family:monospace;font-size:11px;word-break:break-word">${escHtml(r.call)}</td><td style="text-align:right">${n(r.n)}</td><td style="text-align:right">${n(r.failed)}</td><td style="text-align:right">${n(r.avg_ms)}</td><td class="muted">${escHtml(r.last || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing reached NocoDB in the last 24 hours.</p>'}`;
}
document.getElementById('cl-ncusage').addEventListener('click', () => toolOpen('ncusage'));
toolDefine('backups', { title: 'Backups — leads to private storage (R2)', path: '/admin/backups', render: renderBackups,
  stat: d => d.settings && { level: !d.configured ? 'warn' : ({ ok: 'ok', warn: 'warn', fail: 'fail' })[d.health?.status] || '', text: !d.configured ? 'Storage not set up yet' : (d.runs || []).some(r => r.status === 'running') ? 'Backing up now…' : `${d.settings.auto ? 'Auto ' + d.settings.time + ' UAE' : 'Auto backup off'}${d.runs?.[0] ? ' · last ' + d.runs[0].day : ''}` } });
function openBackupsModal(opts) { clearTimeout(_bkTimer); return toolOpen('backups', opts); }
function renderBackups(body, d) {
  clearTimeout(_bkTimer);
  d.runs = d.runs || []; d.settings = d.settings || { auto: false, time: '03:30' };
  const h = d.health || {}, icon = { ok: '✅', warn: '⚠️', fail: '❌', off: '⚪' }[h.status] || '•';
  const size = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.round((n || 0) / 1e3) + ' KB');
  const word = { running: 'Running…', done: 'Done', done_with_errors: 'Done (some accounts missing)' };
  const running = d.runs.find((r) => r.status === 'running');
  const opts = allClients.slice().sort((a, b) => String(a.client_name || '').localeCompare(String(b.client_name || ''))).map((c) => `<option value="${c.Id}">${escHtml(c.client_name || 'Client')} (#${c.Id})</option>`).join('');
  body.innerHTML = `
    ${d.configured ? '' : '<div class="check-row warn"><span>⚠️</span><div class="check-main"><b>Backup storage (R2) is not set up yet</b><div class="muted small">The next Worker deploy creates the private bucket "leadvyne-backups". If it still shows this after a deploy, the Cloudflare API token needs R2 permission.</div></div></div>'}
    <div class="check-row ${escHtml(h.status || 'off')}" id="bk-sum"><span>${icon}</span><div class="check-main"><b>${escHtml(h.detail || '')}</b>${h.hint ? `<div class="muted small">${escHtml(h.hint)}</div>` : ''}</div></div>
    <div class="modal-section-label">Automatic backup</div>
    <div class="filter-bar">
      <label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="bk-auto" ${d.settings.auto ? 'checked' : ''}> Back up every account's leads every day at</label>
      <input type="time" id="bk-time" value="${escHtml(d.settings.time)}" style="width:110px"> <span class="muted small">UAE time</span>
      <button class="btn-mini" id="bk-save">Save</button>
    </div>
    <div class="muted small" style="margin:.2rem 0 .6rem">Kept: every backup of the last 30 days, then the first of each month for 12 months. Leads are read 500 at a time, so the CRM and the bot never pause.</div>
    <div class="filter-bar"><button class="btn-mini primary" id="bk-run" ${!d.configured || running ? 'disabled' : ''}>${running ? (running.stage === 'd1' ? `Backing up… leads done, now chats, settings and other tables` : `Backing up… ${running.clients_done}/${running.clients_total} accounts, ${running.leads} leads`) : '💾 Back up now'}</button></div>
    <div class="muted small" style="margin:.2rem 0 .6rem">Each full backup holds every account's leads, plus all D1 tables: client settings, chats and messages, orders, products, appointments, catalogue.</div>
    ${(() => { const c = d.runs.find((r) => r.compare && r.status !== 'running')?.compare; if (!c?.alert) return ''; const who = (l) => l.map((x) => `${escHtml(x.name || 'Client')} #${x.id}`).join(', ');
      return `<div class="check-row warn" id="bk-compare"><span>⚠️</span><div class="check-main"><b>${Number(c.prev_leads - c.leads).toLocaleString('en-GB')} fewer leads, ${c.prev_accounts - c.accounts} fewer accounts than the backup of ${escHtml(c.prev_day || 'before')}</b>
        <div class="muted small">${c.gone.length ? `No longer backed up: ${who(c.gone)}. ` : ''}${c.emptied.length ? `Now with no leads: ${who(c.emptied)}. ` : ''}${c.shrunk.length ? `Far fewer leads: ${who(c.shrunk)}. ` : ''}If they were deleted or archived on purpose, nothing to do — otherwise choose the account below and press <b>Restore</b> on the earlier backup.</div></div></div>`; })()}
    <div class="modal-section-label">Restore check</div>
    <div class="check-row ${d.settings.verify ? (d.settings.verify.ok ? 'ok' : 'warn') : 'off'}" id="bk-verify"><span>${d.settings.verify ? (d.settings.verify.ok ? '✅' : '⚠️') : '⚪'}</span><div class="check-main"><b>${d.settings.verify ? escHtml(d.settings.verify.detail) : 'No restore check yet'}</b>
      <div class="muted small">${d.settings.verify ? `Checked ${escHtml(String(d.settings.verify.at).slice(0, 10))}. ` : ''}Once a month one random account's backup is read back in full and checked against what was recorded.</div></div>
      <button class="btn-mini" id="bk-verify-now" ${!d.configured || !d.runs.some((r) => r.status !== 'running') ? 'disabled' : ''}>Check a backup now</button></div>
    <div class="modal-section-label">Past backups</div>
    <div class="filter-bar"><span class="muted small">Account to download or restore:</span><select id="bk-client"><option value="">Choose account…</option>${opts}</select></div>
    <div style="overflow:auto"><table class="small" style="width:100%;border-collapse:collapse" id="bk-runs">
      <thead><tr style="text-align:left"><th>Date</th><th>How</th><th>Status</th><th style="text-align:right">Accounts</th><th style="text-align:right">Leads</th><th style="text-align:right">Size</th><th></th></tr></thead>
      <tbody>${d.runs.map((r) => `<tr style="border-top:1px solid var(--line,#e5e7eb)"><td>${escHtml(r.day)}${r.partial ? ' <span class="muted">(one account)</span>' : ''}</td><td>${r.trigger === 'auto' ? 'Automatic' : 'Manual'}</td><td>${escHtml(word[r.status] || r.status)}${r.errors?.length ? ` <span class="muted" title="${escHtml(r.errors.map((e) => e.table ? `table ${e.table}: ${e.error}` : `#${e.client}: ${e.error}`).join('\n'))}">(${r.errors.length} ⚠)</span>` : ''}${r.compare?.alert ? ` <span class="tool-stat warn" title="Compared with ${escHtml(r.compare.prev_day || '')}">−${Number(r.compare.prev_leads - r.compare.leads).toLocaleString('en-GB')} leads</span>` : ''}</td>
        <td style="text-align:right">${r.clients_done}/${r.clients_total}</td><td style="text-align:right" title="${r.d1?.length ? escHtml(r.d1.length + ' D1 tables: ' + r.d1.map((t) => `${t.table} ${t.rows}`).join(', ')) : ''}">${Number(r.leads).toLocaleString('en-GB')}${r.d1?.length ? ` <span class="muted">+${r.d1.length} tables</span>` : ''}</td><td style="text-align:right">${size(r.bytes)}</td>
        <td style="white-space:nowrap">${r.status !== 'running' ? `<button class="btn-mini" data-bk-dl="${r.id}">⬇ Download</button> <button class="btn-mini" data-bk-restore="${r.id}" data-day="${escHtml(r.day)}">↺ Restore</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No backups yet.</td></tr>'}</tbody>
    </table></div>`;
  // The window shows the server's answer to each action straight away (it returns the new state).
  const post = async (payload, okMsg, btn) => {
    if (btn) btn.disabled = true;
    try { const r = await adminApi('/admin/backups', { method: 'POST', body: payload }); showToast(okMsg); if (r?.settings) { _toolPut('backups', r); if (_toolOpen === 'backups') { renderBackups(body, r); _toolHead('Updated just now'); } } else openBackupsModal({ force: true }); }
    catch (e) { showToast(e.message, 'error'); if (btn) btn.disabled = false; }
  };
  document.getElementById('bk-save').addEventListener('click', () => post({ action: 'settings', auto: document.getElementById('bk-auto').checked, time: document.getElementById('bk-time').value }, 'Backup settings saved', document.getElementById('bk-save')));
  document.getElementById('bk-run').addEventListener('click', () => post({ action: 'run' }, 'Backup started — it continues every minute until done', document.getElementById('bk-run')));
  document.getElementById('bk-verify-now').addEventListener('click', (e) => { e.target.textContent = 'Checking…'; post({ action: 'verify' }, 'Backup checked', e.target); });
  // Restore one account: first what would come back, then (after a yes) the missing leads only,
  // 200 per request until none are left. Existing leads are never changed.
  body.querySelectorAll('[data-bk-restore]').forEach((btn) => btn.addEventListener('click', async () => {
    const sel = document.getElementById('bk-client'), cid = sel.value;
    if (!cid) { showToast('Choose the account to restore first', 'error'); sel.focus(); return; }
    const who = sel.options[sel.selectedIndex].text, label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Checking…'; _bkTimer && clearTimeout(_bkTimer);
    try {
      const p = await adminApi('/admin/backups/restore', { method: 'POST', body: { run: Number(btn.dataset.bkRestore), client: Number(cid) }, timeout: 120000 });
      if (!p.missing) { await uiAlert(`${who}: nothing to restore. The backup of ${p.day} has ${p.backup.toLocaleString('en-GB')} lead(s); every one is still there (or merged into a lead with the same phone).${p.no_phone ? ` ${p.no_phone} lead(s) without a phone can't be matched and are not restored.` : ''}`, { title: 'Restore' }); return; }
      const list = p.sample.map((x) => `• ${escHtml(x.name || 'No name')} ${escHtml(x.phone)}${x.stage ? ' — ' + escHtml(x.stage) : ''}`).join('<br>');
      if (!await uiConfirm(`<b>${p.missing.toLocaleString('en-GB')} lead(s)</b> of ${escHtml(who)} are in the backup of ${escHtml(p.day)} but not in the account now (backup ${p.backup.toLocaleString('en-GB')}, now ${p.current.toLocaleString('en-GB')}).<br><br>${list}${p.missing > p.sample.length ? '<br>…' : ''}<br><br>Restore adds them back as leads of this account. Nothing that is there now is changed.`, { title: 'Restore leads', okLabel: `Restore ${p.missing.toLocaleString('en-GB')} lead(s)`, html: true })) return;
      let done = 0, left = p.missing, failed = 0;
      for (let i = 0; i < 100 && left > 0; i++) {
        btn.textContent = `Restoring… ${done.toLocaleString('en-GB')}/${p.missing.toLocaleString('en-GB')}`;
        const r = await adminApi('/admin/backups/restore', { method: 'POST', body: { run: Number(btn.dataset.bkRestore), client: Number(cid), apply: true }, timeout: 120000 });
        done += r.restored; failed = r.errors?.length || 0; left = r.left;
        if (!r.restored) break;
      }
      showToast(`Restored ${done.toLocaleString('en-GB')} lead(s) to ${who}${left ? ` · ${left} not restored${failed ? ' (see console)' : ''}` : ''}`, left ? 'error' : undefined);
    } catch (e) { showToast(e.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = label; }
  }));
  body.querySelectorAll('[data-bk-dl]').forEach((btn) => btn.addEventListener('click', async () => {
    const cid = document.getElementById('bk-client').value;
    if (!cid) { showToast('Choose the account to download first', 'error'); document.getElementById('bk-client').focus(); return; }
    const label = btn.textContent; btn.disabled = true; btn.textContent = 'Downloading…';
    try {
      const res = await fetch(`${CONFIG.WORKER_BASE}/admin/backups/download?run=${btn.dataset.bkDl}&client=${cid}`, { headers: { Authorization: 'Bearer ' + adminSessionToken } });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || 'HTTP ' + res.status); }
      const url = URL.createObjectURL(await res.blob()), a = document.createElement('a');
      a.href = url; a.download = `leads-${cid}-run${btn.dataset.bkDl}.ndjson.gz`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { showToast(e.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = label; }
  }));
  // While a backup runs, refresh the progress every 5 s (only while this view is open).
  if (running) _bkTimer = setTimeout(() => { if (_toolOpen === 'backups' && !healthOverlay.classList.contains('hidden')) openBackupsModal(); }, 5000);
}
document.getElementById('cl-backups').addEventListener('click', () => openBackupsModal());
// ── ⚡ Fast Leads — every account's leads copied to D1 (rolled out automatically, 20 accounts at a
// time, every 15 minutes) and the queue of copies to NocoDB. Backend: /admin/leads-d1-overview,
// /admin/leads-d1-action (handleAdminLeadsD1Action in worker.js).
let flCopyAllRunning = false;
toolDefine('fastleads', { title: 'Fast Leads — leads on D1', path: '/admin/leads-d1-overview', render: renderFastLeads, busy: () => flCopyAllRunning,
  stat: d => Array.isArray(d.accounts) && (() => { const f = (d.outbox || []).filter(r => r.status === 'failed').reduce((a, r) => a + Number(r.n || 0), 0); return { level: f ? 'warn' : d.not_started || d.copying ? '' : 'ok', text: `${d.copied} copied · ${d.copying} copying · ${d.not_started} not started${f ? ` · ${f} failed` : ''}` }; })() });
function openFastLeadsModal(opts) { if (flCopyAllRunning && _toolOpen === 'fastleads') return; return toolOpen('fastleads', { force: true, ...opts }); }
function renderFastLeads(body, d) {
  const num = n => Number(n || 0).toLocaleString('en-GB');
  const name = id => { const c = allClients.find(x => x.Id == id); return c ? (c.client_name || 'Client') : 'Client'; };
  const tile = (label, value) => `<span><b>${escHtml(String(value))}</b> ${escHtml(label)}</span>`;
  const ob = d.outbox || [];
  const obCount = st => ob.filter(r => r.status === st).reduce((a, r) => a + Number(r.n || 0), 0);
  const order = { 'copying': 0, 'not started': 1, 'copied': 2 };
  const accounts = (d.accounts || []).slice().sort((a, b) => (order[a.state] - order[b.state]) || (!!b.last_error - !!a.last_error) || name(a.client_id).localeCompare(name(b.client_id)));
  const badge = st => st === 'copied' ? '<span class="sdot ok"></span>Copied' : st === 'copying' ? '<span class="sdot warn"></span>Copying' : '<span class="sdot off"></span>Not started';
  body.innerHTML = `
    <div class="health-sum" id="fl-summary">
      ${tile('copied', d.copied)}${tile('copying', d.copying)}${tile('not started', d.not_started)}
      ${tile('waiting to reach NocoDB', num(obCount('pending')))}${tile('failed', num(obCount('failed')))}
    </div>
    <p class="muted small">Every account is switched on automatically: up to 20 accounts copy at a time, every 15 minutes, and the rollout pauses while NocoDB is struggling. <b>Copy now</b> copies the next 2,000 leads of one account straight away.</p>
    <div class="filter-bar"><button class="btn-mini primary" id="fl-copy-all" ${accounts.some(a => a.state !== 'copied') ? '' : 'disabled'}>Copy all accounts</button><button class="btn-mini" id="fl-stop" style="display:none">Stop</button><button class="btn-mini" id="fl-retry" ${obCount('failed') ? '' : 'disabled'}>Retry failed copies to NocoDB</button><button class="btn-mini" id="fl-reload">${icon('refresh')}Refresh</button></div>
    <div class="muted small" id="fl-progress" style="margin:.3rem 0"></div>
    ${(d.why || []).length ? `<div class="modal-section-label">Why copies to NocoDB are waiting or failed</div>
    <div style="overflow:auto"><table class="small" style="width:100%;border-collapse:collapse" id="fl-why">
      <thead><tr style="text-align:left"><th style="text-align:right;padding-right:1rem">Leads</th><th>State</th><th>Kind</th><th>Reason</th><th>Oldest</th></tr></thead>
      <tbody>${d.why.map(w => `<tr style="border-top:1px solid var(--line,#e5e7eb)"><td style="text-align:right;padding-right:1rem"><b>${num(w.n)}</b></td><td>${w.status === 'failed' ? '<span class="sdot fail"></span>Failed' : '<span class="sdot warn"></span>Waiting'}</td><td>${w.op === 'create' ? 'New lead' : w.op === 'patch' ? 'Edit' : escHtml(w.op)}</td><td class="muted" style="word-break:break-word">${escHtml(w.why)}</td><td class="muted">${w.oldest ? escHtml(new Date(w.oldest).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })) : ''}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="filter-bar" style="margin-top:.4rem"><button class="btn-mini" id="fl-why-copy">Copy reasons as text</button></div>` : ''}
    <div class="modal-section-label">Accounts (${accounts.length})</div>
    <div style="overflow:auto"><table class="small" style="width:100%;border-collapse:collapse" id="fl-table">
      <thead><tr style="text-align:left"><th>Account</th><th>State</th><th style="text-align:right;padding-right:1.2rem">Leads in D1</th><th>Last error</th><th></th></tr></thead>
      <tbody>${accounts.map(a => `<tr style="border-top:1px solid var(--line,#e5e7eb)" data-cid="${a.client_id}"><td>${escHtml(name(a.client_id))} <span class="muted">#${a.client_id}</span></td><td>${badge(a.state)}</td><td style="text-align:right;padding-right:1.2rem">${num(a.leads)}</td><td class="muted">${escHtml(a.last_error || '')}</td><td style="text-align:right">${a.state === 'copied' ? '' : `<button class="btn-mini primary fl-copy" data-cid="${a.client_id}">Copy now</button>`}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="modal-section-label">Still going to NocoDB (${(d.misses || []).length})</div>
    <p class="muted small">Lead requests D1 can't answer yet, counted since the list was last cleared. Leads can run on D1 only (no NocoDB at all) once this stays empty through a normal day of work. Now: <b id="fl-d1only">${d.d1_only ? 'D1 only is ON' : 'D1 first, NocoDB for these'}</b>.</p>
    <div class="check-row ${d.d1_only ? 'ok' : 'warn'}" id="fl-mode"><span>${d.d1_only ? '✅' : '⚠️'}</span><div class="check-main"><b>${d.d1_only ? 'Leads: D1 only' : 'Leads: D1 first, NocoDB decides some saves'}</b>
      <div class="muted small">${d.d1_only ? 'Every edit, delete and new lead of an account on Fast Leads is saved in D1; NocoDB gets a copy in the background and can no longer fail a save. A read D1 can\'t answer yet still asks NocoDB (listed above).' : 'Edits with a field NocoDB doesn\'t have, deletes and adds through the passthrough go to NocoDB first — a NocoDB refusal fails the save.'}${d.d1_mode_env ? ' Set in wrangler.toml (LEADS_D1_ONLY).' : ''}</div></div>
      ${d.d1_mode_env ? '' : `<button class="btn-mini ${d.d1_only ? '' : 'primary'}" id="fl-mode-btn">${d.d1_only ? 'Switch off' : 'Switch D1 only on'}</button>`}</div>
    ${(d.misses || []).length ? `<div style="overflow:auto"><table class="small" style="width:100%;border-collapse:collapse" id="fl-misses">
      <thead><tr style="text-align:left"><th>What</th><th style="text-align:right">Times</th><th>Last</th><th>Example</th></tr></thead>
      <tbody>${d.misses.map(x => `<tr style="border-top:1px solid var(--line,#e5e7eb)"><td>${escHtml(x.reason)}</td><td style="text-align:right">${num(x.n)}</td><td class="muted">${escHtml(new Date(x.last_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</td><td class="muted" style="word-break:break-all">${escHtml(x.sample || '')}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="filter-bar" style="margin-top:.4rem"><button class="btn-mini" id="fl-misses-copy">Copy as text</button><button class="btn-mini" id="fl-misses-clear">Clear the list</button></div>` : '<p class="muted small" id="fl-misses-none">Nothing — every lead request since the last clear was answered from D1.</p>'}
    ${(d.failed || []).length ? `<div class="modal-section-label">Latest failed copies to NocoDB</div>${d.failed.map(f => `<div class="check-row fail">${CHECK_ICON.fail}<div class="check-main"><b>Lead ${escHtml(String(f.lead_id))}</b> <span class="check-meta">${escHtml(name(f.client_id))} · ${escHtml(f.op)}</span><div class="muted small">${escHtml(f.last_error || '')}</div></div></div>`).join('')}` : ''}`;
  document.getElementById('fl-reload').addEventListener('click', () => openFastLeadsModal());
  document.getElementById('fl-mode-btn')?.addEventListener('click', async (ev) => {
    const on = !d.d1_only;
    if (!await uiConfirm(on ? 'Switch leads to D1 only? Every save stays in D1 and NocoDB gets a copy in the background.' : 'Switch D1 only off? Saves with a field NocoDB lacks, deletes and passthrough adds go to NocoDB first again — its refusals fail those saves.', { title: 'Leads: D1 only', okLabel: on ? 'Switch on' : 'Switch off', danger: !on })) return;
    ev.target.disabled = true;
    try { const r = await adminApi('/admin/leads-d1-action', { method: 'POST', body: { action: 'mode', on } }); showToast(r.note || 'Saved'); openFastLeadsModal(); }
    catch (e) { showToast(e.message, 'error'); ev.target.disabled = false; }
  });
  document.getElementById('fl-why-copy')?.addEventListener('click', () => {
    const txt = ['Copies to NocoDB waiting / failed', ...d.why.map(w => `${w.n} ${w.status} ${w.op}: ${w.why} (oldest ${w.oldest})`)].join('\n');
    navigator.clipboard?.writeText(txt).then(() => showToast('Copied'), () => showToast('Copy failed', 'error'));
  });
  document.getElementById('fl-misses-copy')?.addEventListener('click', () => {
    const txt = ['Lead requests still going to NocoDB', ...d.misses.map(x => `${x.n}× ${x.reason} (last ${x.last_at}) e.g. ${x.sample}`)].join('\n');
    navigator.clipboard?.writeText(txt).then(() => showToast('Copied'), () => showToast('Copy failed', 'error'));
  });
  document.getElementById('fl-misses-clear')?.addEventListener('click', async (ev) => {
    if (!confirm('Clear the list and start counting afresh?')) return;
    ev.target.disabled = true;
    try { const r = await adminApi('/admin/leads-d1-action', { method: 'POST', body: { action: 'clear-misses' } }); showToast(r.note || 'Cleared'); openFastLeadsModal(); }
    catch (e) { showToast(e.message, 'error'); ev.target.disabled = false; }
  });
  // Copy all: one account at a time, one request at a time (each copies up to 2,000 leads), until
  // every account is copied — never every account at once, so NocoDB isn't flooded. Waits and tries
  // again while NocoDB isn't answering; Stop ends it after the current request.
  document.getElementById('fl-copy-all').addEventListener('click', async (ev) => {
    const todo = accounts.filter(a => a.state !== 'copied').map(a => a.client_id);
    if (!todo.length || !confirm(`Copy the leads of ${todo.length} account(s) to Fast Leads now? It runs one account at a time — keep this window open until it finishes.`)) return;
    const prog = document.getElementById('fl-progress'), stop = document.getElementById('fl-stop');
    let stopped = false; flCopyAllRunning = true;
    stop.style.display = ''; stop.onclick = () => { stopped = true; prog.textContent = 'Stopping after the current request…'; };
    ev.target.disabled = true;
    const td = (cid, n) => body.querySelector(`#fl-table tr[data-cid="${cid}"] td:nth-child(${n})`);
    const state = (cid, html) => { const c = td(cid, 2); if (c) c.innerHTML = html; };
    let ok = 0, bad = 0;
    for (let i = 0; i < todo.length && !stopped; i++) {
      const cid = todo[i];
      state(cid, '<span class="sdot warn"></span>Copying…');
      let done = false, waits = 0;
      for (let round = 0; round < 500 && !done && !stopped; round++) {
        prog.textContent = `Account ${i + 1} of ${todo.length}: ${name(cid)} — copying…`;
        try {
          const r = await adminApi('/admin/leads-d1-action', { method: 'POST', body: { action: 'copy', client_id: cid } });
          const c = td(cid, 3); if (c) c.textContent = num(r.leads);
          if (r.done) done = true;
          else if (r.last_error) { state(cid, '<span class="sdot fail"></span>' + escHtml(r.last_error)); break; }
        } catch (e) {
          if (/not answering/i.test(e.message) && waits < 20) { waits++; prog.textContent = `NocoDB isn't answering — waiting 30 s, then trying ${name(cid)} again (${waits}/20)…`; await new Promise(r => setTimeout(r, 30000)); continue; }
          state(cid, '<span class="sdot fail"></span>' + escHtml(e.message)); break;
        }
      }
      if (done) { ok++; state(cid, '<span class="sdot ok"></span>Copied'); } else if (!stopped) bad++;
    }
    flCopyAllRunning = false; stop.style.display = 'none';
    showToast(stopped ? `Stopped — ${ok} account(s) copied` : `Done — ${ok} account(s) copied${bad ? `, ${bad} with errors` : ''}`, bad ? 'error' : undefined);
    if (document.getElementById('fl-progress')) openFastLeadsModal();
  });
  document.getElementById('fl-retry').addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try { const r = await adminApi('/admin/leads-d1-action', { method: 'POST', body: { action: 'retry' } }); showToast(r.note || 'Done'); openFastLeadsModal(); }
    catch (e) { showToast(e.message, 'error'); ev.target.disabled = false; }
  });
  body.querySelectorAll('.fl-copy').forEach(btn => btn.addEventListener('click', async () => {
    btn.disabled = true; btn.textContent = 'Copying…';
    try { const r = await adminApi('/admin/leads-d1-action', { method: 'POST', body: { action: 'copy', client_id: Number(btn.dataset.cid) } }); showToast(r.note || 'Copied'); openFastLeadsModal(); }
    catch (e) { showToast(e.message, 'error'); btn.disabled = false; btn.textContent = 'Copy now'; }
  }));
}
document.getElementById('cl-fastleads').addEventListener('click', () => { if (!flCopyAllRunning) toolOpen('fastleads'); });
// ── Module tables & client settings — every account's module tables (Ecom orders/products,
// Appointments, Email campaigns/sends, Catalogue) moved to D1 (rolled out automatically, 5 first
// copies at a time, every 15 minutes) and the 20-minute copy of every client's settings.
// Backend: /admin/modules-d1-overview, /admin/modules-d1-action (worker.js).
let mdCopyAllRunning = false;
toolDefine('modulesd1', { title: 'Module tables & client settings on D1', path: '/admin/modules-d1-overview', render: renderModulesD1, busy: () => mdCopyAllRunning,
  stat: d => d.clients && { level: d.not_started || d.copying ? '' : 'ok', text: `${d.on} on D1 · ${d.copying} copying · ${d.not_started} not started` } });
function openModulesD1Modal(opts) { if (mdCopyAllRunning && _toolOpen === 'modulesd1') return; return toolOpen('modulesd1', { force: true, ...opts }); }
function renderModulesD1(body, d) {
  const num = n => Number(n || 0).toLocaleString('en-GB');
  const name = id => { const c = allClients.find(x => x.Id == id); return c ? (c.client_name || 'Client') : 'Client'; };
  const tile = (label, value) => `<span><b>${escHtml(String(value))}</b> ${escHtml(label)}</span>`;
  const obCount = st => (d.outbox || []).filter(r => r.status === st).reduce((a, r) => a + Number(r.n || 0), 0);
  const kindLabel = k => ({ orders: 'Ecom orders', products: 'Ecom products', email_campaigns: 'Email campaigns', email_sends: 'Email sends' })[k] || (String(k).startsWith('ta_') ? 'Catalogue ' + k.slice(3) : String(k).startsWith('dt:') ? 'Own table ' + k.slice(3) : k);
  const badge = st => st === 'on' ? '<span class="sdot ok"></span>On D1' : st === 'checking' ? '<span class="sdot warn"></span>Final check' : '<span class="sdot warn"></span>Copying';
  const order = { copying: 0, checking: 1, on: 2 };
  const tables = (d.tables || []).slice().sort((a, b) => (order[a.state] - order[b.state]) || (!!b.last_error - !!a.last_error) || name(a.client_id).localeCompare(name(b.client_id)));
  const cl = d.clients || {};
  body.innerHTML = `
    <div class="modal-section-label">Client settings</div>
    <div class="health-sum" id="md-clients">
      ${tile('accounts copied', `${num(cl.copied)} / ${num(cl.total)}`)}
      ${tile('last copy', cl.last_sync ? new Date(cl.last_sync).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'never')}
      ${tile('saves waiting for NocoDB', num(cl.pending_saves))}
    </div>
    <p class="muted small">Every client's settings are copied to D1 every 20 minutes and on every save; logins and the bot use the copy whenever NocoDB doesn't answer.</p>
    <div class="filter-bar"><button class="btn-mini primary" id="md-sync-clients">Copy client settings now</button></div>
    <div class="modal-section-label">Module tables</div>
    <div class="check-row ${d.d1_only ? 'ok' : 'warn'}" id="md-mode"><span>${d.d1_only ? '✅' : '⚠️'}</span><div class="check-main"><b>${d.d1_only ? 'Module tables: D1 only' : 'Module tables: orders, products and email can fall back to NocoDB'}</b>
      <div class="muted small">${d.d1_only ? 'For every table on D1, saves stay in D1 and NocoDB gets a copy in the background; a request D1 can\'t answer is refused rather than saved only in NocoDB.' : 'A request D1 can\'t answer for orders, products or email goes to NocoDB — a save there would not show in D1.'}${d.d1_mode_env ? ' Set in wrangler.toml (MODULES_D1_ONLY).' : ''}</div></div>
      ${d.d1_mode_env ? '' : `<button class="btn-mini ${d.d1_only ? '' : 'primary'}" id="md-mode-btn">${d.d1_only ? 'Switch off' : 'Switch D1 only on'}</button>`}</div>
    <div class="health-sum" id="md-summary">
      ${tile('on D1', d.on)}${tile('copying', d.copying)}${tile('not started', d.not_started)}
      ${tile('waiting to reach NocoDB', num(obCount('pending')))}${tile('failed', num(obCount('failed')))}
    </div>
    <p class="muted small">Switched on automatically for every account: up to 5 first copies at a time, every 15 minutes, paused while NocoDB is struggling. After the copy each table gets a final check before it moves to D1. <b>Copy all</b> runs those steps now, one after another.</p>
    <div class="filter-bar"><button class="btn-mini primary" id="md-copy-all" ${d.not_started || d.copying ? '' : 'disabled'}>Copy all module tables</button><button class="btn-mini" id="md-stop" style="display:none">Stop</button><button class="btn-mini" id="md-reload">${icon('refresh')}Refresh</button></div>
    <div class="muted small" id="md-progress" style="margin:.3rem 0"></div>
    ${tables.length ? `<div style="overflow:auto"><table class="small" style="width:100%;border-collapse:collapse" id="md-table">
      <thead><tr style="text-align:left"><th>Account</th><th>Table</th><th>State</th><th>Last error</th></tr></thead>
      <tbody>${tables.map(t => `<tr style="border-top:1px solid var(--line,#e5e7eb)"><td>${escHtml(name(t.client_id))} <span class="muted">#${t.client_id}</span></td><td>${escHtml(kindLabel(t.kind))}</td><td>${badge(t.state)}</td><td class="muted">${escHtml(t.last_error || '')}</td></tr>`).join('')}</tbody>
    </table></div>` : '<p class="muted small">No module table is on D1 yet.</p>'}
    ${(d.waiting || []).length ? `<div class="modal-section-label">Not started yet (${num(d.not_started)})</div><div class="muted small" id="md-waiting">${d.waiting.map(w => `${escHtml(name(w.client_id))} — ${escHtml(kindLabel(w.kind))}`).join(' · ')}</div>` : ''}
    ${(d.failed || []).length ? `<div class="modal-section-label">Latest failed copies to NocoDB</div>${d.failed.map(f => `<div class="check-row fail">${CHECK_ICON.fail}<div class="check-main"><b>${escHtml(kindLabel(f.kind))}</b> <span class="check-meta">${escHtml(name(f.client_id))} · ${escHtml(f.op)}</span><div class="muted small">${escHtml(f.last_error || '')}</div></div></div>`).join('')}` : ''}`;
  document.getElementById('md-reload').addEventListener('click', () => openModulesD1Modal());
  document.getElementById('md-mode-btn')?.addEventListener('click', async (ev) => {
    const on = !d.d1_only;
    if (!await uiConfirm(on ? 'Switch module tables to D1 only?' : 'Switch D1 only off for module tables? Requests D1 can\'t answer for orders, products and email go to NocoDB again.', { title: 'Module tables: D1 only', okLabel: on ? 'Switch on' : 'Switch off', danger: !on })) return;
    ev.target.disabled = true;
    try { const r = await adminApi('/admin/modules-d1-action', { method: 'POST', body: { action: 'mode', on } }); showToast(r.note || 'Saved'); openModulesD1Modal(); }
    catch (e) { showToast(e.message, 'error'); ev.target.disabled = false; }
  });
  document.getElementById('md-sync-clients').addEventListener('click', async (ev) => {
    ev.target.disabled = true; ev.target.textContent = 'Copying…';
    try { const r = await adminApi('/admin/modules-d1-action', { method: 'POST', body: { action: 'sync-clients' } }); showToast(r.note || 'Copied'); openModulesD1Modal(); }
    catch (e) { showToast(e.message, 'error'); ev.target.disabled = false; ev.target.textContent = 'Copy client settings now'; }
  });
  document.getElementById('md-copy-all').addEventListener('click', async (ev) => {
    if (!confirm('Copy every account\'s module tables to D1 now? It runs a few tables at a time — keep this window open until it finishes.')) return;
    const prog = document.getElementById('md-progress'), stop = document.getElementById('md-stop');
    let stopped = false, waits = 0, last = null; mdCopyAllRunning = true;
    stop.style.display = ''; stop.onclick = () => { stopped = true; prog.textContent = 'Stopping after the current step…'; };
    ev.target.disabled = true;
    for (let round = 0; round < 1000 && !stopped; round++) {
      try {
        last = await adminApi('/admin/modules-d1-action', { method: 'POST', body: { action: 'step' } });
        prog.textContent = last.note || '';
        if (!last.more) break;
      } catch (e) {
        if (/not answering/i.test(e.message) && waits < 20) { waits++; prog.textContent = `NocoDB isn't answering — waiting 30 s, then trying again (${waits}/20)…`; await new Promise(r => setTimeout(r, 30000)); continue; }
        showToast(e.message, 'error'); break;
      }
    }
    mdCopyAllRunning = false; stop.style.display = 'none';
    if (last) showToast(stopped ? 'Stopped — ' + last.note : (last.not_started || last.copying) ? `${last.note}. The rest finish on their own every 15 minutes.` : 'All module tables are on D1');
    if (document.getElementById('md-progress')) openModulesD1Modal();
  });
}
document.getElementById('cl-modulesd1').addEventListener('click', () => { if (!mdCopyAllRunning) toolOpen('modulesd1'); });
async function runClientHealth(clientId, reopen) {
  const btn = reopen && document.getElementById('health-run-one');
  if (btn) { btn.disabled = true; btn.textContent = 'Running…'; }
  try {
    const d = await adminApi('/admin/clients/health-run', { method: 'POST', body: { client_id: Number(clientId) } });
    const c = allClients.find(x => x.Id == clientId);
    if (c) {
      const log = healthLog(c); log.push({ ts: d.checked_at, results: d.results });
      Object.assign(c, { integration_health_status: d.status, integration_health_checked_at: d.checked_at, integration_health_log: JSON.stringify(log.slice(-14)) });
    }
    if (reopen && healthModalId == clientId) openHealthModal(clientId);
    return d;
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '▶ Run checks now'; }
    if (reopen) showToast('Health check failed: ' + e.message, 'error');
    throw e;
  } finally { if (reopen) renderClientsView(); }
}
document.getElementById('cl-run-all').addEventListener('click', async () => {
  const targets = filteredClients();
  if (!targets.length) return;
  if (!await uiConfirm(`Run health checks now for ${targets.length} client(s)? This calls WhatsApp, Chatwoot, Resend and Google Sheets for each one.`, { title: 'Run health checks', okLabel: 'Run checks' })) return;
  const btn = document.getElementById('cl-run-all');
  btn.disabled = true;
  let done = 0, failed = 0;
  const queue = targets.map(c => c.Id);
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      try { await runClientHealth(id, false); } catch (e) { failed++; }
      btn.textContent = `Running… ${++done}/${targets.length}`;
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  btn.disabled = false; btn.innerHTML = icon('pulse') + 'Run health checks';
  renderClientsView();
  showToast(`Checked ${done - failed} client(s)${failed ? `, ${failed} failed to run` : ''}`, failed ? 'error' : 'success');
});

// ── Delete client ──
const deleteOverlay = document.getElementById('delete-overlay');
let deleteId = null;
function closeDeleteModal() { deleteOverlay.classList.add('hidden'); deleteId = null; }
document.getElementById('delete-modal-close').addEventListener('click', closeDeleteModal);
document.getElementById('delete-cancel').addEventListener('click', closeDeleteModal);
deleteOverlay.addEventListener('click', e => { if (e.target === deleteOverlay) closeDeleteModal(); });
function deleteConfirmText(c) { return String(c.client_name || '').trim() || `#${c.Id}`; }
function openDeleteModal(clientId) {
  const c = allClients.find(x => x.Id == clientId);
  if (!c) return;
  deleteId = clientId;
  const want = deleteConfirmText(c);
  const rzpLive = c.razorpay_subscription_id && !['created', 'cancelled', 'completed', 'expired'].includes(c.razorpay_status);
  const stripeLive = c.stripe_subscription_id && (c.billing_provider || 'stripe') === 'stripe' && !['canceled', 'incomplete_expired'].includes(c.plan_status);
  document.getElementById('delete-modal-title').textContent = `Delete ${want}?`;
  document.getElementById('delete-modal-info').innerHTML = `
    <p>This permanently removes the client account <b>${escHtml(want)}</b> (${escHtml(c.authentik_email || 'no login email')}):</p>
    <ul class="small" style="margin:.5rem 0 .75rem 1.1rem;line-height:1.7">
      <li>Nobody on this account can sign in any more.</li>
      <li>The WhatsApp / website bot stops replying for this account.</li>
      <li>Leads, chats and module data are not deleted, but can no longer be opened from any dashboard.</li>
      <li>Their Chatwoot inbox and Authentik login are not removed automatically.</li>
    </ul>
    ${rzpLive || stripeLive ? `<div class="warn-box">This client has a live ${rzpLive ? 'Razorpay' : 'Stripe'} subscription. Cancel it first in <b>Billing → Manage</b> — deletion is blocked until then.</div>` : ''}
    <p class="small">To keep the data and just stop access, use <b>Suspend</b> instead (reversible).</p>
    <label class="small" style="display:block;margin-top:.75rem">Type <b class="mono">${escHtml(want)}</b> to confirm:</label>`;
  const input = document.getElementById('delete-confirm-input');
  input.value = '';
  const btn = document.getElementById('delete-confirm');
  btn.disabled = true;
  input.oninput = () => { btn.disabled = input.value.trim() !== want; };
  deleteOverlay.classList.remove('hidden');
  input.focus();
}
document.getElementById('delete-confirm').addEventListener('click', async () => {
  const c = allClients.find(x => x.Id == deleteId);
  if (!c) return;
  const btn = document.getElementById('delete-confirm');
  btn.disabled = true; btn.textContent = 'Deleting…';
  try {
    await adminApi('/admin/clients/delete', { method: 'POST', body: { client_id: Number(c.Id), confirm_name: document.getElementById('delete-confirm-input').value.trim() } });
    allClients = allClients.filter(x => x.Id != c.Id);
    countBadge.textContent = `${allClients.length} client${allClients.length !== 1 ? 's' : ''}`;
    closeDeleteModal();
    renderClientsView();
    showToast(`${deleteConfirmText(c)} deleted`, 'success');
  } catch (e) {
    showToast('Delete failed: ' + e.message, 'error');
    btn.disabled = false;
  } finally { btn.textContent = 'Delete permanently'; }
});

// ── Toggle status ─────────────────────────────────────────────
async function toggleStatus(clientId, action) {
  const cfg = getConfig();
  const newVal = action === 'suspend' ? 'No' : 'Yes';
  const card = document.getElementById(`card-${clientId}`);

  // Optimistic update
  const idx = allClients.findIndex(c => c.Id == clientId);
  if (idx !== -1) allClients[idx].active = newVal;

  try {
    await apiPatch(
      `${cfg.base}/api/v2/tables/${cfg.clients}/records`,
      cfg.token,
      { Id: clientId, active: newVal }
    );
    // Re-render this card
    if (card && idx !== -1) {
      card.outerHTML = renderCard(allClients[idx]);
      attachCardListeners();
      document.getElementById(`msgs-${clientId}`) && null; // keep stats if in DOM
    }
    else renderClientsView(); // table view (or the card is not on screen)
    showToast(action === 'suspend' ? 'Client suspended' : 'Client activated', 'success');
    if (typeof apOnClientsChanged === 'function') apOnClientsChanged();
  } catch(e) {
    // Revert
    if (idx !== -1) allClients[idx].active = newVal === 'Yes' ? 'No' : 'Yes';
    showToast('Failed to update status: ' + e.message, 'error');
  }
}

// ── Edit modal ────────────────────────────────────────────────
function openEditModal(clientId) {
  const c = allClients.find(cl => cl.Id == clientId);
  if (!c) return;
  editingId = clientId;

  document.getElementById('edit-modal-title').textContent = `Edit — ${c.client_name || 'Client'}`;
  document.getElementById('e-client-name').value = c.client_name || '';
  document.getElementById('e-plan-tier').value = PLAN_TIER_LABELS[c.plan_tier] ? c.plan_tier : '';
  document.getElementById('e-language').value = c.language || '';
  document.getElementById('e-model').value = c.model || '';
  document.getElementById('e-chatwoot-base').value = c.chatwoot_base || '';
  document.getElementById('e-chatwoot-account').value = c.chatwoot_account_id || '';
  document.getElementById('e-chatwoot-inbox').value = c.chatwoot_inbox_id || '';
  document.getElementById('e-main-prompt').value = c.main_prompt || '';
  document.getElementById('e-followup-count').value = c.followup_count || '';
  document.getElementById('e-followup-hours').value = c.followup_hours || '';
  document.getElementById('e-followup-messages').value = c.followup_messages || '';
  document.getElementById('e-ai-assistant-enabled').value = c.ai_assistant_enabled === 'Yes' ? 'Yes' : 'No';
  document.getElementById('e-ceo-bot-enabled').value = c.ceo_bot_enabled === 'Yes' ? 'Yes' : 'No';
  document.getElementById('e-image-read-enabled').value = c.image_read_enabled === 'Yes' ? 'Yes' : 'No';
  const accSel = document.getElementById('e-accounting-enabled'), accPlan = accInPlan(c);
  accSel.value = accPlan || c.accounting_enabled === 'Yes' ? 'Yes' : 'No';
  accSel.disabled = accPlan;
  const accNote = document.getElementById('e-accounting-plan-note');
  if (accNote) accNote.style.display = accPlan ? 'block' : 'none';
  document.getElementById('e-dashboard-notice').value = NOTICE_LABELS[c.dashboard_notice] ? c.dashboard_notice : '';
  document.getElementById('e-dashboard-notice-text').value = c.dashboard_notice_text || '';
  document.getElementById('e-custom-dashboard').value = ['flight-crm', 'scallops', 'kmc', 'hospitality', 'travel-agency', 'ecom-crm', 'fmcg', 'cleaning', 'fazil-desk'].includes(c.custom_dashboard) ? c.custom_dashboard : '';

  const status = document.getElementById('save-status');
  status.style.display = 'none';
  document.getElementById('btn-save-modal').disabled = false;

  editOverlay.classList.remove('hidden');
  loadAiReply(clientId);
}

// ── 🤖 AI Reply (Worker: /admin/ai-reply, ai-reply-access.js) ──
const AI_STATUS_LABELS = {
  legacy: 'On — existing client, old rules (no plan limits)',
  active: 'On — plan active',
  admin_allowed: 'On — allowed manually by admin',
  trial: 'On — free trial',
  grace: 'On — plan inactive, grace period',
  expired: 'Off — free period ended (CRM still works)',
  plan_no_ai: 'Off — plan has no AI Reply (Broadcast)',
  off: 'Off — switched off by admin',
};
function renderAiReply(d) {
  const lines = [`<b>${escHtml(AI_STATUS_LABELS[d.status] || d.status)}</b>`];
  if (d.policy === 'new' && d.free_until) lines.push(`Free AI Reply until <b>${escHtml(d.free_until.slice(0, 10))}</b>${d.days_left ? ` (${d.days_left} day${d.days_left === 1 ? '' : 's'} left)` : ''}${d.in_grace ? ' · grace' : ''}`);
  if (d.admin_allow) lines.push(`Manual allow: ${d.admin_allow_until ? 'until ' + escHtml(d.admin_allow_until.slice(0, 10)) : 'no end date'}`);
  lines.push(`AI channels: ${d.channels_used}${d.channel_limit == null ? ' (no limit)' : ' / ' + d.channel_limit} · Plan: ${escHtml(d.plan_tier || 'none')} ${d.plan_active ? '(active)' : '(not active)'}`);
  document.getElementById('ai-reply-status').innerHTML = lines.join('<br>');
  const isNew = d.policy === 'new';
  document.getElementById('ai-reply-new-controls').style.display = isNew ? 'flex' : 'none';
  document.getElementById('ai-reply-allow-controls').style.display = isNew ? 'flex' : 'none';
  document.getElementById('ai-reply-enroll-controls').style.display = isNew ? 'none' : 'block';
  document.getElementById('ai-reply-log').innerHTML = (d.log || []).length
    ? 'History:<br>' + d.log.map(l => `${escHtml(String(l.at).slice(0, 16).replace('T', ' '))} — ${escHtml(l.action)}${l.detail ? ' ' + escHtml(l.detail) : ''}${l.reason ? ' · ' + escHtml(l.reason) : ''}`).join('<br>')
    : '';
}
async function loadAiReply(clientId) {
  const box = document.getElementById('ai-reply-status');
  box.textContent = 'Loading…';
  try {
    const res = await fetch(`${CONFIG.WORKER_BASE}/admin/ai-reply?client_id=${encodeURIComponent(clientId)}`, { headers: { 'Authorization': 'Bearer ' + adminSessionToken } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (editingId == clientId) renderAiReply(data);
  } catch (e) { box.textContent = 'Could not load AI Reply status: ' + e.message; }
}
document.getElementById('ai-reply-box').addEventListener('click', async e => {
  const btn = e.target.closest('[data-ai-action]');
  if (!btn || !editingId) return;
  const action = btn.dataset.aiAction;
  const body = { client_id: editingId, action, reason: document.getElementById('ai-reply-reason').value };
  if (action === 'extend') body.days = Number(btn.dataset.days);
  if (action === 'allow') { const v = document.getElementById('ai-allow-until').value; if (v) body.until = v + 'T23:59:59Z'; }
  if (action === 'enroll' && !await uiConfirm('Move this existing client to the new AI Reply plan rules? They get 15 free days from today, then AI Reply follows their plan.')) return;
  if (action === 'disable' && !await uiConfirm('Switch AI Reply OFF for this client? Messages still reach the CRM.', { title: 'AI Reply off', okLabel: 'Switch off', danger: true })) return;
  btn.disabled = true;
  try {
    const res = await fetch(`${CONFIG.WORKER_BASE}/admin/ai-reply`, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + adminSessionToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderAiReply(data);
    aiOverview[editingId] = { ...(aiOverview[editingId] || {}), status: data.status, policy: data.policy, free_until: data.free_until, admin_enabled: data.admin_enabled };
    renderClientsView();
    document.getElementById('ai-reply-reason').value = '';
    showToast('AI Reply updated', 'success');
  } catch (err) { showToast('AI Reply: ' + err.message, 'error'); }
  finally { btn.disabled = false; }
});

document.getElementById('btn-close-modal').addEventListener('click', closeModal);
document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
editOverlay.addEventListener('click', e => { if (e.target === editOverlay) closeModal(); });

function closeModal() { editOverlay.classList.add('hidden'); editingId = null; }

document.getElementById('btn-save-modal').addEventListener('click', async () => {
  if (!editingId) return;
  const cfg = getConfig();
  const btn = document.getElementById('btn-save-modal');
  const status = document.getElementById('save-status');
  btn.disabled = true; btn.textContent = 'Saving…';
  status.style.display = 'none';

  const patch = {
    Id: editingId,
    client_name: document.getElementById('e-client-name').value,
    plan_tier: document.getElementById('e-plan-tier').value,
    language: document.getElementById('e-language').value,
    model: document.getElementById('e-model').value,
    chatwoot_base: document.getElementById('e-chatwoot-base').value,
    chatwoot_account_id: document.getElementById('e-chatwoot-account').value,
    main_prompt: document.getElementById('e-main-prompt').value,
    followup_count: parseInt(document.getElementById('e-followup-count').value) || 0,
    followup_hours: parseInt(document.getElementById('e-followup-hours').value) || 0,
    followup_messages: document.getElementById('e-followup-messages').value,
    ai_assistant_enabled: document.getElementById('e-ai-assistant-enabled').value,
  };
  // Only sent when changed (or already set), so saving an untouched client never creates the columns.
  const noticeVal = document.getElementById('e-dashboard-notice').value;
  const noticeText = document.getElementById('e-dashboard-notice-text').value.trim();
  const cur = allClients.find(c => c.Id == editingId) || {};
  if (noticeVal !== (cur.dashboard_notice || '') || noticeText !== (cur.dashboard_notice_text || '')) {
    if (noticeVal === 'custom' && !noticeText) { status.textContent = 'Type the custom message, or pick another banner option.'; status.className = 'error'; status.style.display = 'block'; btn.disabled = false; btn.textContent = 'Save Changes'; return; }
    patch.dashboard_notice = noticeVal;
    patch.dashboard_notice_text = noticeText;
  }

  // Custom dashboard (flight-crm.html) is saved in D1 through its own route, after the NocoDB save.
  const customDash = document.getElementById('e-custom-dashboard').value;
  const customDashChanged = customDash !== (cur._dash_saved == null ? '' : cur._dash_saved);

  // The primary WhatsApp inbox is changed in the client's Settings → Channels ("Make primary"); a
  // list loaded before that change must not write the old one back when another field is saved.
  const inboxVal = document.getElementById('e-chatwoot-inbox').value;
  if (inboxVal !== String((allClients.find(c => c.Id == editingId) || {}).chatwoot_inbox_id || '')) patch.chatwoot_inbox_id = inboxVal;
  try {
    // Saved first: it doesn't need NocoDB, so it sticks even when the NocoDB save below fails.
    if (customDashChanged) {
      const res = await fetch(`${CONFIG.WORKER_BASE}/admin/custom-dashboard`, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + adminSessionToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: editingId, custom_dashboard: customDash }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error('Custom dashboard: ' + (data.error || `HTTP ${res.status}`));
      const c = allClients.find(x => x.Id == editingId);
      if (c) { c.custom_dashboard = customDash; c._dash_saved = customDash; }
      if (data.chat_flow_error) alert(data.chat_flow_error);
    }
    await apiPatch(`${cfg.base}/api/v2/tables/${cfg.clients}/records`, cfg.token, patch);
    // Reading customer photos with AI (off by default): its own admin route, only when changed.
    const imgVal = document.getElementById('e-image-read-enabled').value;
    const imgPrev = (allClients.find(c => c.Id == editingId) || {}).image_read_enabled === 'Yes' ? 'Yes' : 'No';
    if (imgVal !== imgPrev) {
      const res = await fetch(`${CONFIG.WORKER_BASE}/admin/image-read`, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + adminSessionToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: editingId, enabled: imgVal }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error('Photo reading: ' + (data.error || `HTTP ${res.status}`));
      patch.image_read_enabled = imgVal;
    }
    // CEO Bot flag goes through its own admin route (creates the column on first use) and only
    // when it actually changed, so saving any other field never touches it.
    const ceoVal = document.getElementById('e-ceo-bot-enabled').value;
    const ceoPrev = (allClients.find(c => c.Id == editingId) || {}).ceo_bot_enabled === 'Yes' ? 'Yes' : 'No';
    if (ceoVal !== ceoPrev) {
      const res = await fetch(`${CONFIG.WORKER_BASE}/admin/ceo-bot`, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + adminSessionToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: editingId, enabled: ceoVal }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error('CEO Bot: ' + (data.error || `HTTP ${res.status}`));
      patch.ceo_bot_enabled = ceoVal;
    }
    // Accounting module flag — same pattern as CEO Bot: its own admin route, only when changed.
    const accVal = document.getElementById('e-accounting-enabled').value;
    const accPrev = (allClients.find(c => c.Id == editingId) || {}).accounting_enabled === 'Yes' ? 'Yes' : 'No';
    if (accVal !== accPrev && !document.getElementById('e-accounting-enabled').disabled) {
      const res = await fetch(`${CONFIG.WORKER_BASE}/admin/accounting-module`, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + adminSessionToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: editingId, enabled: accVal }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error('Accounting: ' + (data.error || `HTTP ${res.status}`));
      patch.accounting_enabled = accVal;
    }
    // Update local state
    const idx = allClients.findIndex(c => c.Id == editingId);
    if (idx !== -1) Object.assign(allClients[idx], patch);

    status.textContent = 'Saved successfully!';
    status.className = 'success'; status.style.display = 'block';
    btn.textContent = 'Save Changes'; btn.disabled = false;

    // Re-render the card
    const card = document.getElementById(`card-${editingId}`);
    if (card && idx !== -1) {
      const newHtml = renderCard(allClients[idx]);
      card.outerHTML = newHtml;
      attachCardListeners();
    }
    showToast('Client updated', 'success');
    setTimeout(closeModal, 800);
  } catch(e) {
    status.textContent = 'Save failed: ' + e.message;
    status.className = 'error'; status.style.display = 'block';
    btn.textContent = 'Save Changes'; btn.disabled = false;
  }
});

// ── Billing console ─────────────────────────────────────────────
// One overview call (/admin/billing/overview) returns every client's subscription across Stripe
// and Razorpay plus server-computed KPIs; per-client actions go through the gateway-specific admin
// routes. No gateway key or NocoDB token ever reaches this page.
// Pages behind the sidebar (router in admin-ui.js). New pages register in admin-pages.js.
function switchTab(tab) { uiGo(tab); }
uiRegisterPage('clients', { title: 'Clients', el: 'main', icon: 'briefcase', onShow: () => { if (allClients.length) renderClientsView(); } });
uiRegisterPage('billing', { title: 'Subscriptions', el: 'billing-panel', icon: 'card', onShow: () => loadBillingOverview() });
uiRegisterPage('plans', { title: 'Plans', el: 'plans-panel', icon: 'layers', onShow: () => loadPlansPanel() });
uiRegisterPage('api', { title: 'Integrations', el: 'api-panel', icon: 'plug', onShow: () => { loadApiStatus(); loadEvents(); } });
uiRegisterPage('tools', { title: 'Tools', el: 'tools-panel', icon: 'tool', onShow: () => toolPrefetch() });
document.querySelectorAll('.nav-item[data-page]').forEach(b => b.addEventListener('click', () => uiGo(b.dataset.page)));
document.getElementById('cmdk-open').addEventListener('click', uiOpenCmdk);
document.getElementById('theme-toggle').addEventListener('click', uiToggleTheme);
document.getElementById('sb-toggle').addEventListener('click', () => document.getElementById('app').classList.toggle('nav-open'));
uiApplyTheme();

// ── Recover WhatsApp ─────────────────────────────────────────
const waRecOverlay = document.getElementById('warec-overlay');
let waRecClientId = null, waRecAccounts = null;
document.getElementById('warec-modal-close').addEventListener('click', () => { waRecOverlay.classList.add('hidden'); waRecClientId = null; });
waRecOverlay.addEventListener('click', e => { if (e.target === waRecOverlay) { waRecOverlay.classList.add('hidden'); waRecClientId = null; } });
document.getElementById('warec-search').addEventListener('input', renderWaRecover);
document.getElementById('warec-orphans').addEventListener('change', renderWaRecover);
document.getElementById('warec-reload').addEventListener('click', () => loadWaRecover());
document.getElementById('warec-fix').addEventListener('click', fixWaDelivery);

// Numbers connected (or recovered) before incoming messages were pointed at Chatwoot: sets each
// WhatsApp inbox's number to plain E.164 and the account's webhook to that inbox.
async function fixWaDelivery() {
  const btn = document.getElementById('warec-fix'), out = document.getElementById('warec-fix-result');
  btn.disabled = true; out.textContent = 'Fixing…';
  try {
    const d = await adminApi('/admin/whatsapp/fix-delivery', { method: 'POST', body: { client_id: Number(waRecClientId) } });
    out.innerHTML = (d.results || []).map(r => {
      const bits = [];
      if (r.phone_fixed) bits.push('number set to ' + escHtml(r.phone));
      if (r.phone_error) bits.push(escHtml(r.phone_error));
      bits.push(r.webhook ? 'incoming messages → ' + escHtml(r.webhook) : escHtml(r.webhook_note || r.error || 'not changed'));
      return `<div>${r.ok ? '<span class="sdot ok"></span>' : '<span class="sdot warn"></span>'} <b>${escHtml(r.name || 'Inbox ' + r.inbox_id)}</b> — ${bits.join(' · ')}</div>`;
    }).join('') + (d.ok ? '<div class="muted">Send a WhatsApp message to the number now — it should appear in the Chatwoot inbox.</div>' : '');
  } catch (e) {
    out.innerHTML = `<span style="color:#991b1b">${escHtml(e.message)}</span>`;
  } finally { btn.disabled = false; }
}
document.getElementById('warec-waba-go').addEventListener('click', lookupWaba);
document.getElementById('warec-waba').addEventListener('keydown', e => { if (e.key === 'Enter') lookupWaba(); });
function waRecWarn(text) {
  document.getElementById('warec-warn').innerHTML = text ? `<div class="check-row warn">${CHECK_ICON.warn}<div class="check-main small">${escHtml(text)}</div></div>` : '';
}
// One WhatsApp account by its id — works even when the full list can't be read.
async function lookupWaba() {
  const id = document.getElementById('warec-waba').value.trim();
  if (!id) return;
  const btn = document.getElementById('warec-waba-go');
  btn.disabled = true; btn.textContent = 'Looking up…';
  try {
    const found = (await adminApi('/admin/whatsapp/shared-accounts?waba_id=' + encodeURIComponent(id))).accounts || [];
    waRecAccounts = [...found, ...(waRecAccounts || []).filter(a => !found.some(f => f.waba_id === a.waba_id))];
    document.getElementById('warec-orphans').checked = false;
    document.getElementById('warec-search').value = '';
    renderWaRecover();
  } catch (e) { uiAlert(e.message); }
  finally { btn.disabled = false; btn.innerHTML = icon('search') + 'Look up'; }
}

function openWaRecoverModal(clientId) {
  const c = allClients.find(x => x.Id == clientId);
  waRecClientId = clientId;
  document.getElementById('warec-modal-title').textContent = `Recover WhatsApp → ${c?.client_name || 'Client #' + clientId}`;
  document.getElementById('warec-search').value = '';
  document.getElementById('warec-fix-result').textContent = '';
  waRecOverlay.classList.remove('hidden');
  if (waRecAccounts) renderWaRecover(); else loadWaRecover();
}
async function loadWaRecover() {
  const body = document.getElementById('warec-body');
  body.innerHTML = '<div class="muted small" style="padding:1rem 0">Loading shared WhatsApp accounts from Meta…</div>';
  try {
    const d = await adminApi('/admin/whatsapp/shared-accounts');
    waRecAccounts = d.accounts || [];
    waRecWarn(d.warning || '');
    renderWaRecover();
  } catch (e) {
    waRecAccounts = null;
    waRecWarn('');
    body.innerHTML = `<div class="check-row fail">${CHECK_ICON.fail}<div class="check-main">${escHtml(e.message)}</div></div>`;
  }
}
function renderWaRecover() {
  if (!waRecAccounts) return;
  const q = document.getElementById('warec-search').value.trim().toLowerCase();
  const orphansOnly = document.getElementById('warec-orphans').checked;
  const digits = s => String(s || '').replace(/\D/g, '');
  const rows = [];
  for (const a of waRecAccounts) {
    const nums = (a.numbers || []).filter(n => !orphansOnly || !n.connected_to);
    const hay = [a.name, a.owner_business, a.waba_id].join(' ').toLowerCase();
    const shown = q ? nums.filter(n => hay.includes(q) || (n.verified_name || '').toLowerCase().includes(q) || (digits(q) && digits(n.display_phone).includes(digits(q)))) : nums;
    const accountMatches = !q || hay.includes(q);
    if (!shown.length && !(a.error && accountMatches) && !(!(a.numbers || []).length && accountMatches && !orphansOnly)) continue;
    const numRows = shown.map(n => {
      const owner = n.connected_to;
      const tag = owner
        ? `<span class="muted small">Connected to <b>${escHtml(owner.client_name)}</b> (#${escHtml(owner.client_id)})</span>`
        : '<span class="small" style="color:#b45309;font-weight:600">Not connected</span>';
      const sameClient = owner && String(owner.client_id) === String(waRecClientId);
      const btn = owner ? (sameClient ? '<span class="muted small">This client</span>' : '')
        : `<button class="btn-mini primary" data-warec-go="${escHtml(a.waba_id)}|${escHtml(n.phone_number_id)}">Recover into this client</button>`;
      const extra = [n.verified_name, n.status, n.on_business_app ? 'WhatsApp Business app' : ''].filter(Boolean).map(escHtml).join(' · ');
      return `<div class="check-row ${owner ? 'ok' : 'warn'}" style="align-items:center">${CHECK_ICON[owner ? 'ok' : 'warn']}<div class="check-main"><b>${escHtml(n.display_phone || n.phone_number_id)}</b> ${tag}<div class="muted small">${extra}</div><div class="muted small" data-warec-msg="${escHtml(n.phone_number_id)}"></div></div>${btn}</div>`;
    }).join('');
    rows.push(`<div class="modal-section-label">${escHtml(a.name || 'WhatsApp account')} <span class="muted small" style="text-transform:none;letter-spacing:0">${escHtml(a.owner_business || '')} · WABA ${escHtml(a.waba_id)}</span></div>
      ${a.error ? `<div class="check-row fail">${CHECK_ICON.fail}<div class="check-main">Could not read numbers: ${escHtml(a.error)}</div></div>` : ''}
      ${numRows || (!(a.numbers || []).length && !a.error ? '<div class="muted small" style="margin-bottom:.5rem">No phone number on this account yet — the customer must add and verify one in Meta first.</div>' : '')}`);
  }
  const body = document.getElementById('warec-body');
  body.innerHTML = rows.join('') || `<div class="empty-state" style="padding:1.5rem 1rem"><p>${waRecAccounts.length ? (orphansOnly ? 'No unconnected numbers' + (q ? ' match this filter' : '') + ' — untick <b>Not connected only</b> to see all.' : 'Nothing matches this filter.') : 'No WhatsApp accounts have been shared with Onshope yet.'}</p></div>`;
  body.querySelectorAll('[data-warec-go]').forEach(b => b.addEventListener('click', () => {
    const [waba, phone] = b.dataset.warecGo.split('|');
    recoverWaNumber(waba, phone, b);
  }));
}
async function recoverWaNumber(wabaId, phoneId, btn) {
  const c = allClients.find(x => x.Id == waRecClientId);
  const acct = waRecAccounts.find(a => a.waba_id === wabaId), num = acct?.numbers.find(n => n.phone_number_id === phoneId);
  if (!await uiConfirm(`Connect ${num?.display_phone || phoneId} (${acct?.name || wabaId}) to ${c?.client_name || 'client #' + waRecClientId}?\n\nThis creates its WhatsApp inbox in that client's Chatwoot account.`)) return;
  const msg = document.querySelector(`[data-warec-msg="${CSS.escape(phoneId)}"]`);
  btn.disabled = true; btn.textContent = 'Connecting…';
  try {
    const d = await adminApi('/admin/whatsapp/recover', { method: 'POST', body: { client_id: Number(waRecClientId), waba_id: wabaId, phone_number_id: phoneId } });
    if (num) num.connected_to = { client_id: Number(waRecClientId), client_name: c?.client_name || ('Client ' + waRecClientId) };
    renderWaRecover();
    uiAlert(`Connected ${d.display_phone || phoneId} — Chatwoot inbox #${d.chatwoot_inbox_id}.` + (d.system_user_assigned ? '' : `\n\nCouldn't assign Onshope's System User to this WhatsApp account automatically. If messages don't send, add it in Meta Business Settings → WhatsApp accounts → ${acct?.name || wabaId} → People/System users (Full control).`));
  } catch (e) {
    btn.disabled = false; btn.textContent = 'Recover into this client';
    if (msg) { msg.textContent = e.message; msg.style.color = '#991b1b'; } else uiAlert(e.message);
  }
}

async function adminApi(path, { method = 'GET', body, timeout } = {}) {
  const ctl = timeout ? new AbortController() : null, tm = ctl && setTimeout(() => ctl.abort(), timeout);
  let res;
  try {
    res = await fetch(`${CONFIG.WORKER_BASE}${path}`, {
      method,
      headers: { 'Authorization': 'Bearer ' + adminSessionToken, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl?.signal,
    });
  } catch (e) {
    throw new Error(e?.name === 'AbortError' ? `No answer after ${Math.round(timeout / 1000)} s — try Refresh` : navigator.onLine === false ? 'You are offline' : 'Network error — try Refresh');
  } finally { clearTimeout(tm); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function formatRenewDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtMoney(minor, currency) {
  if (minor == null || !currency) return '—';
  const cur = String(currency).toUpperCase();
  return (cur === 'INR' ? '₹' : cur + ' ') + (Number(minor) / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 });
}
function periodLabel(period, n) {
  const unit = { daily: 'day', day: 'day', weekly: 'week', week: 'week', monthly: 'month', month: 'month', yearly: 'year', year: 'year' }[period] || period || '';
  return unit ? `/${n > 1 ? n + ' ' : ''}${unit}${n > 1 ? 's' : ''}` : '';
}
const PROVIDER_LABELS = { stripe: 'Stripe', razorpay: 'Razorpay', manual: 'Manual', admin: 'Admin', none: 'No plan' };
function jsq(s) { return escHtml(String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")); }
function providerBadge(p) { const k = p || 'none'; return `<span class="prov ${escHtml(k)}">${escHtml(PROVIDER_LABELS[k] || k)}</span>`; }
function statusBadge(s) { const k = s || 'none'; return `<span class="plan-status-badge ${escHtml(k)}">${escHtml(k.replace(/_/g, ' '))}</span>`; }

let billingData = null;

async function loadBillingOverview() {
  billingTbody.innerHTML = `<tr><td colspan="8" class="muted">Loading…</td></tr>`;
  try {
    billingData = await adminApi('/admin/billing/overview');
    renderBillingKpis();
    renderBillingTable();
  } catch (e) {
    billingTbody.innerHTML = `<tr><td colspan="8" style="color:#c0392b">Failed to load: ${escHtml(e.message)}</td></tr>`;
  }
}

function renderBillingKpis() {
  const s = billingData.summary, g = billingData.gateways;
  const mrr = Object.entries(s.mrr || {});
  const kpi = (label, value, note = '', cls = '', vcls = '') => `<div class="kpi ${cls}"><div class="kpi-label">${label}</div><div class="kpi-value ${vcls}">${value}</div>${note ? `<div class="kpi-note">${note}</div>` : ''}</div>`;
  document.getElementById('bill-kpis').innerHTML = [
    ...(mrr.length ? mrr.map(([cur, v]) => kpi(`MRR (${escHtml(cur)})`, fmtMoney(v, cur), `ARR ${fmtMoney(v * 12, cur)}`)) : [kpi('MRR', '—', 'no active paid plans yet')]),
    kpi('Paying', s.paying, `${s.total} clients total`),
    kpi('Trialing', s.trialing),
    kpi('At risk', s.at_risk, 'past due / halted', s.at_risk ? 'warn' : ''),
    kpi('Cancelling', s.cancel_scheduled, 'at period end', s.cancel_scheduled ? 'warn' : ''),
    kpi('Renewing ≤ 7 days', s.renewing_7d),
    kpi('Gateways', `<span class="sdot ${g.stripe ? 'ok' : 'fail'}"></span>Stripe<br><span class="sdot ${g.razorpay ? 'ok' : 'fail'}"></span>Razorpay`, g.razorpay ? `Razorpay ${escHtml(g.razorpay_mode || '')} mode` : 'Razorpay keys not set', '', 'sm'),
  ].join('');
}

function filteredBillingClients() {
  const q = document.getElementById('bill-search').value.toLowerCase().trim();
  const prov = document.getElementById('bill-provider').value;
  const st = document.getElementById('bill-status').value;
  return (billingData?.clients || []).filter(c => {
    if (q && !`${c.client_name} ${c.authentik_email} ${c.billing_email}`.toLowerCase().includes(q)) return false;
    if (prov && (c.provider || 'none') !== prov) return false;
    if (st === 'cancelling') return c.plan_cancel_at_period_end === 'Yes' && c.plan_status !== 'canceled';
    if (st === 'unpaid' && c.plan_status === 'unpaid') return true;
    if (st === 'canceled') return ['canceled', 'incomplete_expired'].includes(c.plan_status);
    if (st && (c.plan_status || 'none') !== st) return false;
    return true;
  });
}

function renderBillingTable() {
  const clients = filteredBillingClients();
  document.getElementById('bill-count').textContent = `${clients.length} of ${billingData.clients.length}`;
  if (!clients.length) {
    billingTbody.innerHTML = `<tr><td colspan="8" class="muted">No clients match.</td></tr>`;
    return;
  }
  billingTbody.innerHTML = clients.map(c => {
    const renewLabel = c.plan_cancel_at_period_end === 'Yes' ? 'Ends' : 'Renews';
    const tier = c.plan_tier && PLAN_TIER_LABELS[c.plan_tier] ? `<span class="chip plan-chip">${escHtml(PLAN_TIER_LABELS[c.plan_tier])}</span>` : '<span class="chip plan-chip legacy">Legacy</span>';
    return `
    <tr id="billing-row-${c.Id}">
      <td><strong>${escHtml(c.client_name || 'Unnamed')}</strong> <span class="muted small">#${c.Id}</span><br><span class="muted small">${escHtml(c.billing_email || c.authentik_email || '')}</span></td>
      <td>${providerBadge(c.provider)}${c.provider === 'stripe' && c.razorpay_subscription_id && c.razorpay_status === 'created' ? '<br><span class="small" style="color:var(--warn)">switching to Razorpay…</span>' : ''}</td>
      <td>${escHtml(c.plan_name || '—')}<br>${tier}</td>
      <td>${statusBadge(c.plan_status)}${c.plan_cancel_at_period_end === 'Yes' && c.plan_status !== 'canceled' ? '<br><span class="small" style="color:var(--warn)">won\'t renew</span>' : ''}</td>
      <td>${c.plan_renews_at ? renewLabel + ': ' + formatRenewDate(c.plan_renews_at) : '—'}</td>
      <td class="mono small">${c.mrr && c.plan_status === 'active' ? fmtMoney(c.mrr, c.currency) : '—'}</td>
      <td>${Number(c.wa_credits_balance || 0).toLocaleString()}${c.voice_addon_active === 'Yes' ? ' <span class="chip" title="Voice add-on">Voice</span>' : ''}</td>
      <td id="billing-actions-${c.Id}"><button class="btn-mini primary" onclick="openBillModal(${c.Id})">Manage</button></td>
    </tr>`;
  }).join('');
}

['bill-search', 'bill-provider', 'bill-status'].forEach(id => document.getElementById(id).addEventListener('input', () => billingData && renderBillingTable()));
document.getElementById('bill-refresh').addEventListener('click', loadBillingOverview);
document.getElementById('bill-export').addEventListener('click', () => {
  if (!billingData) return;
  const cols = ['Id', 'client_name', 'billing_email', 'authentik_email', 'provider', 'plan_tier', 'plan_name', 'plan_status', 'plan_renews_at', 'plan_cancel_at_period_end', 'currency', 'amount', 'period', 'mrr', 'stripe_customer_id', 'stripe_subscription_id', 'razorpay_subscription_id', 'razorpay_plan_id', 'razorpay_status', 'wa_credits_balance', 'voice_addon_active', 'billing_admin_note'];
  const cell = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [cols.join(','), ...filteredBillingClients().map(c => cols.map(k => cell(k === 'amount' || k === 'mrr' ? (c[k] != null ? (c[k] / 100).toFixed(2) : '') : c[k])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `leadvyne-subscriptions-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ── Manage modal ──
const billOverlay = document.getElementById('bill-overlay');
let billModalId = null;
document.getElementById('bill-modal-close').addEventListener('click', closeBillModal);
billOverlay.addEventListener('click', e => { if (e.target === billOverlay) closeBillModal(); });
function closeBillModal() { billOverlay.classList.add('hidden'); billModalId = null; }

function tierOptions(selected) {
  return `<option value="">Legacy — unlimited</option>` + Object.entries(PLAN_TIER_LABELS).map(([k, l]) => `<option value="${k}" ${k === selected ? 'selected' : ''}>${escHtml(l)}</option>`).join('');
}

function openBillModal(clientId) {
  const c = (billingData?.clients || []).find(x => x.Id == clientId);
  if (!c) return;
  billModalId = clientId;
  document.getElementById('bill-modal-title').textContent = `Subscription — ${c.client_name || 'Client #' + c.Id}`;
  const rzpPlans = (billingData.razorpay_plans || []).filter(p => p.active && p.plan_id !== c.razorpay_plan_id);
  const rzpLive = c.razorpay_subscription_id && !['cancelled', 'completed', 'expired'].includes(c.razorpay_status);
  const kv = (k, v, copy) => `<dt>${k}</dt><dd>${v ? escHtml(v) : '<span class="muted">—</span>'}${v && copy ? ` <button class="btn-mini" onclick="copyText('${jsq(v)}')">Copy</button>` : ''}</dd>`;
  let actions = '';
  if (c.provider === 'stripe' || c.stripe_customer_id) {
    actions += `<div class="card-box"><h3>${providerBadge('stripe')} Stripe actions</h3>
      <div class="card-form">
        <button class="btn-mini" onclick="refreshClientBilling(${c.Id})">Refresh from Stripe</button>
        <button class="btn-mini" onclick="openClientPortal(${c.Id})" ${c.stripe_customer_id ? '' : 'disabled title="No Stripe customer yet"'}>Open Stripe portal</button>
        <button class="btn-mini" onclick="resetBillingCycle(${c.Id})" ${c.stripe_subscription_id ? '' : 'disabled title="No active subscription"'}>${icon('clock')}Reset cycle</button>
      </div><div class="muted small" style="margin-top:.4rem">Plan changes, refunds and cancellations for Stripe customers happen in their Stripe Portal.</div></div>`;
  }
  if (c.provider === 'razorpay' || c.razorpay_subscription_id) {
    actions += `<div class="card-box"><h3>${providerBadge('razorpay')} Razorpay actions <span class="muted small">${escHtml(c.razorpay_status || '')}</span></h3>
      <div class="card-form">
        <button class="btn-mini" onclick="rzpAdminAction(${c.Id}, 'sync')">Sync from Razorpay</button>
        ${c.razorpay_status === 'paused' ? `<button class="btn-mini" onclick="rzpAdminAction(${c.Id}, 'resume')" ${rzpLive ? '' : 'disabled'}>${icon('play')}Resume</button>`
          : `<button class="btn-mini" onclick="rzpAdminAction(${c.Id}, 'pause')" ${rzpLive && c.razorpay_status === 'active' ? '' : 'disabled title="Only an active subscription can be paused"'}>${icon('pause')}Pause</button>`}
        <button class="btn-mini danger" onclick="rzpAdminAction(${c.Id}, 'cancel_cycle_end')" ${rzpLive ? '' : 'disabled'}>Cancel at cycle end</button>
        <button class="btn-mini danger" onclick="rzpAdminAction(${c.Id}, 'cancel_now')" ${rzpLive ? '' : 'disabled'}>Cancel now</button>
        ${c.razorpay_short_url && c.razorpay_status === 'created' ? `<button class="btn-mini" onclick="copyText('${jsq(c.razorpay_short_url)}')">Copy mandate link</button>` : ''}
      </div>
      ${rzpPlans.length && rzpLive ? `<div class="card-form">
        <strong class="small">Change plan:</strong>
        <select id="bm-rzp-plan">${rzpPlans.map(p => `<option value="${escHtml(p.plan_id)}">${escHtml(p.name)} — ${fmtMoney(p.amount, p.currency)}${periodLabel(p.period, p.interval_count)}</option>`).join('')}</select>
        <select id="bm-rzp-when"><option value="cycle_end">At next cycle</option><option value="now">Now</option></select>
        <button class="btn-mini" onclick="rzpAdminAction(${c.Id}, 'change_plan')">Change</button>
      </div>` : ''}
      <div id="bm-rzp-invoices" style="margin-top:.6rem"><button class="btn-mini" onclick="loadRzpInvoices(${c.Id})">Show invoices</button></div>
    </div>`;
  }
  const today = new Date().toISOString().slice(0, 10);
  document.getElementById('bill-modal-body').innerHTML = `
    <dl class="kv" style="margin-bottom:1rem">
      <dt>Gateway</dt><dd>${providerBadge(c.provider)}</dd>
      <dt>Status</dt><dd>${statusBadge(c.plan_status)} ${c.plan_cancel_at_period_end === 'Yes' ? '<span class="small" style="color:var(--warn)">won\'t renew</span>' : ''}</dd>
      ${kv('Plan', c.plan_name)}
      ${kv('Plan tier', PLAN_TIER_LABELS[c.plan_tier] || 'Legacy — unlimited')}
      ${kv('Price', c.amount != null ? fmtMoney(c.amount, c.currency) + periodLabel(c.period, c.interval_count) : '')}
      ${kv(c.plan_cancel_at_period_end === 'Yes' ? 'Ends' : 'Renews', c.plan_renews_at ? formatRenewDate(c.plan_renews_at) : '')}
      ${kv('Billing email', c.billing_email || c.authentik_email, true)}
      ${c.stripe_customer_id ? kv('Stripe customer', c.stripe_customer_id, true) : ''}
      ${c.stripe_subscription_id ? kv('Stripe subscription', c.stripe_subscription_id, true) : ''}
      ${c.razorpay_subscription_id ? kv('Razorpay subscription', c.razorpay_subscription_id, true) : ''}
      ${c.razorpay_customer_id ? kv('Razorpay customer', c.razorpay_customer_id, true) : ''}
      ${c.billing_admin_note ? kv('Admin note', c.billing_admin_note) : ''}
    </dl>
    ${actions}
    <div class="card-box">
      <h3>Link subscription by ID</h3>
      <div class="muted small">Customer subscribed through a Razorpay subscription link or Stripe payment link, so the webhooks never matched this client? Paste its <code>sub_…</code> ID to link and sync it. Admin linking skips the customer email check.</div>
      <div class="card-form">
        <input id="bm-link-sub" placeholder="sub_…" autocomplete="off" spellcheck="false" style="flex:1;min-width:200px;font-family:monospace">
        <select id="bm-link-gw"><option value="">Detect gateway</option><option value="razorpay">Razorpay</option><option value="stripe">Stripe</option></select>
        <button class="btn-mini primary" onclick="adminLinkSubscription(${c.Id})">Link &amp; sync</button>
      </div>
    </div>
    <div class="card-box">
      <h3>Manual plan / override</h3>
      <div class="muted small">For bank transfer / offline customers, comps and corrections. ${c.provider === 'stripe' || (c.provider === 'razorpay' && rzpLive) ? '<b>This client has a live gateway subscription — its next webhook will overwrite status and renewal.</b> Use it to change the plan tier (limits) only.' : ''}</div>
      <div class="card-form">
        <select id="bm-tier">${tierOptions(c.plan_tier)}</select>
        <select id="bm-status">${['active', 'trialing', 'past_due', 'paused', 'canceled'].map(s => `<option value="${s}" ${s === (c.plan_status || 'active') ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select>
        <input id="bm-renews" type="date" min="${today}" value="${c.plan_renews_at ? c.plan_renews_at.slice(0, 10) : ''}" title="Renews / valid until">
      </div>
      <div class="card-form">
        <input id="bm-name" placeholder="Plan name (optional)" value="${escHtml(c.plan_name || '')}" style="flex:1;min-width:160px">
        <input id="bm-note" placeholder="Note — e.g. NEFT UTR, invoice no." value="${escHtml(c.billing_admin_note || '')}" style="flex:2;min-width:200px">
        <button class="btn-mini primary" onclick="saveManualPlan(${c.Id})">Save</button>
      </div>
    </div>
    <div class="card-box">
      <h3>Recent billing events</h3>
      <div id="bm-events" class="small muted">Loading…</div>
    </div>`;
  billOverlay.classList.remove('hidden');
  adminApi(`/admin/billing/events?client_id=${c.Id}&limit=15`).then(d => {
    const box = document.getElementById('bm-events');
    if (!box || billModalId != c.Id) return;
    box.innerHTML = (d.events || []).length ? d.events.map(e => `<div>${escHtml(new Date(e.created_at).toLocaleString('en-GB'))} · <b>${escHtml(e.provider)}</b> · ${escHtml(e.event_type)}${e.amount != null ? ' · ' + fmtMoney(e.amount, e.currency) : ''}${e.status ? ' · ' + escHtml(e.status) : ''}${e.note ? ' — ' + escHtml(e.note) : ''}</div>`).join('') : 'No events recorded yet.';
  }).catch(e => { const box = document.getElementById('bm-events'); if (box) box.textContent = 'Could not load events: ' + e.message; });
}

function copyText(t) {
  navigator.clipboard?.writeText(t).then(() => showToast('Copied', 'success')).catch(() => uiPrompt('Copy this text:', { value: t, title: 'Copy' }));
}

const RZP_ACTION_CONFIRM = {
  pause: 'Pause this Razorpay subscription now? No charges until it is resumed.',
  resume: 'Resume this subscription now?',
  cancel_cycle_end: 'Cancel at the end of the current billing cycle? The customer keeps access until then.',
  cancel_now: 'Cancel this subscription IMMEDIATELY? No refund is issued automatically — refund from the Razorpay Dashboard if needed.',
  change_plan: 'Change this customer\'s plan?',
};
async function rzpAdminAction(clientId, action) {
  if (RZP_ACTION_CONFIRM[action] && !await uiConfirm(RZP_ACTION_CONFIRM[action])) return;
  const body = { client_id: clientId, action };
  if (action === 'change_plan') { body.plan_id = document.getElementById('bm-rzp-plan').value; body.when = document.getElementById('bm-rzp-when').value; }
  try {
    const d = await adminApi('/admin/razorpay/subscription', { method: 'POST', body });
    showToast(action === 'sync' ? `Synced — ${d.subscription?.status || 'ok'}` : d.scheduled ? 'Plan change scheduled for next cycle' : 'Done', 'success');
    await loadBillingOverview();
    if (billModalId == clientId) openBillModal(clientId);
  } catch (e) { showToast(e.message, 'error'); }
}

async function adminLinkSubscription(clientId) {
  const subscription_id = document.getElementById('bm-link-sub').value.trim();
  if (!subscription_id) return showToast('Paste the subscription ID (sub_…)', 'error');
  if (!await uiConfirm(`Link ${subscription_id} to this client? Its plan and status replace what's on the account now.`)) return;
  try {
    const d = await adminApi('/admin/billing/link-subscription', { method: 'POST', body: { client_id: clientId, subscription_id, gateway: document.getElementById('bm-link-gw').value } });
    showToast(d.unpaid ? `Linked, but it isn't paid yet (${d.status}) — the plan activates once the customer completes the payment` : `Linked ${d.gateway} subscription — ${d.status}`, d.unpaid ? 'error' : 'success');
    await loadBillingOverview();
    if (billModalId == clientId) openBillModal(clientId);
  } catch (e) { showToast(e.message, 'error'); }
}

async function loadRzpInvoices(clientId) {
  const box = document.getElementById('bm-rzp-invoices');
  box.textContent = 'Loading invoices…';
  try {
    const d = await adminApi(`/admin/razorpay/invoices?client_id=${clientId}`);
    box.innerHTML = (d.invoices || []).length ? `<table class="billing-table" style="box-shadow:none"><tr><th>Date</th><th>Amount</th><th>Status</th><th></th></tr>${d.invoices.map(i => `<tr><td>${i.date ? new Date(i.date * 1000).toLocaleDateString('en-GB') : '—'}</td><td>${fmtMoney(i.amount, i.currency)}</td><td>${escHtml(i.status || '')}</td><td>${i.short_url ? `<a href="${escHtml(i.short_url)}" target="_blank" rel="noopener">View ${icon('external', 13)}</a>` : ''}</td></tr>`).join('')}</table>` : '<span class="muted small">No invoices yet.</span>';
  } catch (e) { box.textContent = 'Could not load invoices: ' + e.message; }
}

async function saveManualPlan(clientId) {
  const body = {
    client_id: clientId,
    plan_tier: document.getElementById('bm-tier').value,
    plan_status: document.getElementById('bm-status').value,
    renews_at: document.getElementById('bm-renews').value,
    plan_name: document.getElementById('bm-name').value.trim(),
    note: document.getElementById('bm-note').value.trim(),
  };
  if (!await uiConfirm(`Set this client to ${PLAN_TIER_LABELS[body.plan_tier] || 'Legacy (unlimited)'} · ${body.plan_status}${body.renews_at ? ' until ' + body.renews_at : ''}? Limits apply immediately.`)) return;
  try {
    const d = await adminApi('/admin/billing/manual-plan', { method: 'POST', body });
    showToast(d.gateway_live ? 'Saved — note: a live gateway subscription will keep syncing' : 'Manual plan saved', 'success');
    const local = allClients.find(c => c.Id == clientId);
    if (local) Object.assign(local, d.patch);
    await loadBillingOverview();
    openBillModal(clientId);
  } catch (e) { showToast(e.message, 'error'); }
}

async function refreshClientBilling(clientId) {
  try {
    const data = await adminApi('/admin/billing-refresh', { method: 'POST', body: { client_id: clientId } });
    showToast('Synced — plan status: ' + (data.plan_status || '—'), 'success');
    await loadBillingOverview();
    if (billModalId == clientId) openBillModal(clientId);
  } catch (e) { showToast('Sync failed: ' + e.message, 'error'); }
}

// Resets a customer's billing cycle to start now instead of waiting for the current period to
// end (Stripe's Subscription Update only supports 'now', not an arbitrary date). Two separate
// confirms — this immediately changes the customer's next charge date and, if prorated, their
// invoice — so it shouldn't be one accidental click.
async function resetBillingCycle(clientId) {
  if (!await uiConfirm('Reset this customer\'s billing cycle to start now? Their renewal date changes immediately.', { title: 'Reset billing cycle', okLabel: 'Reset cycle', danger: true })) return;
  const prorate = await uiConfirm('Also prorate the shortened or lengthened period (charge or credit the difference)?', { title: 'Proration', okLabel: 'Prorate', cancelLabel: 'No proration' });
  try {
    await adminApi('/admin/billing-reset-anchor', { method: 'POST', body: { client_id: clientId, prorate } });
    showToast('Billing cycle reset' + (prorate ? ' (prorated)' : ''), 'success');
    await loadBillingOverview();
    if (billModalId == clientId) openBillModal(clientId);
  } catch (e) { showToast('Reset failed: ' + e.message, 'error'); }
}

async function openClientPortal(clientId) {
  try {
    const data = await adminApi('/admin/billing-portal-link', { method: 'POST', body: { client_id: clientId } });
    if (!data.url) throw new Error('No portal URL returned');
    window.open(data.url, '_blank', 'noopener');
  } catch (e) {
    showToast('Could not open portal: ' + e.message, 'error');
  }
}

// ── Plans panel ──
let plansData = null;
async function loadPlansPanel() {
  const tbody = document.getElementById('rzp-plans-tbody');
  tbody.innerHTML = `<tr><td colspan="6" class="muted">Loading…</td></tr>`;
  try {
    const [plans, overview] = await Promise.all([adminApi('/admin/razorpay/plans'), billingData ? Promise.resolve(billingData) : adminApi('/admin/billing/overview')]);
    billingData = overview;
    plansData = plans;
    renderPlansPanel();
  } catch (e) { tbody.innerHTML = `<tr><td colspan="6" style="color:#c0392b">Failed to load: ${escHtml(e.message)}</td></tr>`; }
}
function renderPlansPanel() {
  const { configured, mode, plans } = plansData;
  document.getElementById('rzp-mode-chip').innerHTML = configured ? `<span class="svc-state ${mode === 'live' ? 'ok' : 'off'}">${escHtml(mode || '')} mode</span>` : '<span class="svc-state bad">keys not set</span>';
  document.getElementById('rzp-plans-note').innerHTML = configured
    ? (plans.length ? 'Tier decides the limits a customer gets when the subscription activates. Hidden plans stay valid for existing subscribers but are no longer offered.' : 'No Razorpay plans yet — click <b>Import from Stripe</b> to copy your current plans.')
    : 'Set <code class="mono">RAZORPAY_KEY_ID</code>, <code class="mono">RAZORPAY_KEY_SECRET</code> and <code class="mono">RAZORPAY_WEBHOOK_SECRET</code> on the Worker first (see API &amp; Webhooks).';
  ['rzp-import', 'rzp-link', 'rzp-create'].forEach(id => document.getElementById(id).disabled = !configured);
  ['rzp-link-tier', 'rzp-new-tier'].forEach(id => document.getElementById(id).innerHTML = tierOptions(''));
  document.getElementById('rzp-plans-tbody').innerHTML = plans.length ? plans.map(p => `
    <tr>
      <td><strong>${escHtml(p.name)}</strong><br><span class="mono small muted">${escHtml(p.plan_id)}</span></td>
      <td>${fmtMoney(p.amount, p.currency)}${periodLabel(p.period, p.interval_count)}</td>
      <td><select onchange="updateRzpPlan('${jsq(p.plan_id)}', {plan_tier:this.value})">${tierOptions(p.plan_tier)}</select>${p.plan_tier ? '' : '<br><span class="small" style="color:var(--warn)">no tier — limits not applied</span>'}</td>
      <td class="mono small">${escHtml(p.stripe_price_id || '—')}</td>
      <td><input type="number" value="${p.sort_order}" style="width:60px" onchange="updateRzpPlan('${jsq(p.plan_id)}', {sort_order:Number(this.value)})"></td>
      <td><input type="checkbox" ${p.active ? 'checked' : ''} onchange="updateRzpPlan('${jsq(p.plan_id)}', {active:this.checked})"></td>
    </tr>`).join('') : `<tr><td colspan="6" class="muted">No Razorpay plans yet.</td></tr>`;
  const stripePlans = billingData?.stripe_plans || [];
  document.getElementById('stripe-plans-tbody').innerHTML = stripePlans.length ? stripePlans.map(p => {
    const imported = plans.find(r => r.stripe_price_id === p.price_id);
    return `<tr><td>${escHtml(p.name)}</td><td>${fmtMoney(p.unit_amount, p.currency)}${periodLabel(p.interval, p.interval_count)}</td><td>${escHtml(String(p.currency).toUpperCase())}</td>
      <td class="mono small">${escHtml(p.price_id)}</td><td>${String(p.currency).toLowerCase() !== 'inr' ? '<span class="muted small">n/a (not INR)</span>' : imported ? '<span class="sdot ok"></span>' + escHtml(imported.plan_id) : '<span style="color:var(--warn)">not yet</span>'}</td></tr>`;
  }).join('') : `<tr><td colspan="5" class="muted">${billingData?.gateways?.stripe ? 'No Stripe plan prices found.' : 'Stripe is not configured.'}</td></tr>`;
}
async function updateRzpPlan(planId, patch) {
  try {
    await adminApi('/admin/razorpay/plans', { method: 'PATCH', body: { plan_id: planId, ...patch } });
    showToast('Plan updated', 'success');
    plansData = await adminApi('/admin/razorpay/plans');
    renderPlansPanel();
  } catch (e) { showToast(e.message, 'error'); loadPlansPanel(); }
}
document.getElementById('rzp-import').addEventListener('click', async () => {
  if (!await uiConfirm('Create a Razorpay plan for every Stripe INR plan price that isn\'t imported yet (same name, amount and interval)?')) return;
  const btn = document.getElementById('rzp-import'); btn.disabled = true;
  try {
    const d = await adminApi('/admin/razorpay/plans/import-stripe', { method: 'POST' });
    const failed = d.skipped.filter(s => s.reason !== 'already imported');
    uiAlert(`Imported ${d.created.length} plan(s) from ${d.stripe_inr_prices} Stripe INR price(s).` + (failed.length ? `\n\nFailed:\n${failed.map(s => `${s.price_id}: ${s.reason}`).join('\n')}` : '') + (d.created.some(p => !p.plan_tier) ? '\n\nSome plans have no tier — set it in the table.' : ''));
    billingData = null;
    loadPlansPanel();
  } catch (e) { showToast(e.message, 'error'); }
  finally { btn.disabled = false; }
});
document.getElementById('rzp-link').addEventListener('click', async () => {
  const plan_id = document.getElementById('rzp-link-id').value.trim();
  if (!plan_id) return showToast('Enter a Razorpay plan id', 'error');
  try {
    await adminApi('/admin/razorpay/plans', { method: 'POST', body: { plan_id, plan_tier: document.getElementById('rzp-link-tier').value } });
    document.getElementById('rzp-link-id').value = '';
    showToast('Plan linked', 'success'); loadPlansPanel();
  } catch (e) { showToast(e.message, 'error'); }
});
document.getElementById('rzp-create').addEventListener('click', async () => {
  const body = {
    name: document.getElementById('rzp-new-name').value.trim(),
    amount_inr: Number(document.getElementById('rzp-new-amount').value),
    period: document.getElementById('rzp-new-period').value,
    interval_count: Number(document.getElementById('rzp-new-interval').value) || 1,
    plan_tier: document.getElementById('rzp-new-tier').value,
  };
  if (!await uiConfirm(`Create "${body.name}" at ₹${body.amount_inr}${periodLabel(body.period, body.interval_count)} on Razorpay? Razorpay plans can't be edited or deleted afterwards (only hidden here).`, { title: 'Create Razorpay plan', okLabel: 'Create plan' })) return;
  try {
    await adminApi('/admin/razorpay/plans', { method: 'POST', body });
    ['rzp-new-name', 'rzp-new-amount'].forEach(id => document.getElementById(id).value = '');
    showToast('Plan created', 'success'); loadPlansPanel();
  } catch (e) { showToast(e.message, 'error'); }
});

// ── API & Webhooks panel ──
async function loadApiStatus() {
  const grid = document.getElementById('api-services');
  grid.innerHTML = '<div class="muted">Running checks…</div>';
  try {
    const d = await adminApi('/admin/api-status');
    document.getElementById('api-checked').textContent = 'Checked ' + new Date(d.checked_at).toLocaleTimeString('en-GB');
    grid.innerHTML = d.services.map(s => {
      const chk = s.check;
      const state = !s.configured ? '<span class="svc-state off">not configured</span>'
        : !chk ? '<span class="svc-state ok">configured</span>'
        : chk.skipped ? '<span class="svc-state off">skipped</span>'
        : chk.ok ? `<span class="svc-state ok">Reachable · ${chk.ms} ms</span>` : `<span class="svc-state bad">${escHtml(chk.error || 'failed')}</span>`;
      return `<div class="card-box" style="margin:0">
        <h3>${escHtml(s.name)} ${state} ${s.mode ? `<span class="svc-state ${s.mode === 'live' ? 'ok' : 'off'}">${escHtml(s.mode)}</span>` : ''}</h3>
        <div class="secret-list">${Object.entries(s.secrets || {}).map(([k, v]) => `<span class="secret ${v ? 'set' : 'missing'}">${escHtml(k)}</span>`).join('')}</div>
        ${s.webhook ? `<div class="small"><b>Webhook URL</b></div>
          <div class="copy-row"><code>${escHtml(s.webhook.url)}</code><button class="btn-mini" onclick="copyText('${jsq(s.webhook.url)}')">Copy</button></div>
          <div class="ev-list">Events: ${s.webhook.events.map(escHtml).join(', ')}</div>
          <div class="small muted" style="margin-top:.35rem">${s.last_event ? `Last event ${escHtml(new Date(s.last_event.last_at).toLocaleString('en-GB'))} · ${s.last_event.count_30d} in 30 days` : 'No webhook received in the last 30 days.'}</div>` : ''}
      </div>`;
    }).join('');
  } catch (e) { grid.innerHTML = `<div style="color:#c0392b">Failed: ${escHtml(e.message)}</div>`; }
}
async function loadEvents() {
  const tbody = document.getElementById('ev-tbody');
  tbody.innerHTML = `<tr><td colspan="8" class="muted">Loading…</td></tr>`;
  const qs = new URLSearchParams({ limit: '200' });
  const prov = document.getElementById('ev-provider').value, type = document.getElementById('ev-type').value.trim(), cid = document.getElementById('ev-client').value.trim();
  if (prov) qs.set('provider', prov);
  if (type) qs.set('type', type);
  if (cid) qs.set('client_id', cid);
  try {
    const d = await adminApi('/admin/billing/events?' + qs);
    const names = Object.fromEntries((billingData?.clients || allClients).map(c => [c.Id, c.client_name]));
    tbody.innerHTML = (d.events || []).length ? d.events.map(e => `<tr>
      <td class="small">${escHtml(new Date(e.created_at).toLocaleString('en-GB'))}</td>
      <td>${providerBadge(e.provider)}</td>
      <td class="mono small">${escHtml(e.event_type)}</td>
      <td class="small">${e.client_id ? `${escHtml(names[e.client_id] || '')} #${e.client_id}` : '—'}</td>
      <td class="mono small">${escHtml(e.object_id || '')}</td>
      <td class="small">${e.amount != null ? fmtMoney(e.amount, e.currency) : ''}</td>
      <td class="small">${escHtml(e.status || '')}</td>
      <td class="small muted">${escHtml(e.note || '')}</td></tr>`).join('') : `<tr><td colspan="8" class="muted">No events.</td></tr>`;
  } catch (e) { tbody.innerHTML = `<tr><td colspan="8" style="color:#c0392b">Failed: ${escHtml(e.message)}</td></tr>`; }
}
document.getElementById('api-recheck').addEventListener('click', loadApiStatus);
document.getElementById('ev-load').addEventListener('click', loadEvents);

// ── Search / filters ──────────────────────────────────────────
searchInput.addEventListener('input', renderClientsView);
['cl-status', 'cl-health', 'cl-tier', 'cl-sort'].forEach(id => document.getElementById(id).addEventListener('input', renderClientsView));
document.getElementById('cl-reload').addEventListener('click', loadClients);

// ── Util ──────────────────────────────────────────────────────
function escHtml(s) {
  return String(s)
    .replace(/&/g,'&amp;')
    .replace(/</g,'&lt;')
    .replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;');
}

// ── Boot ──────────────────────────────────────────────────────
// Runs once every admin script has loaded (they are all at the end of <body>), so every page is
// registered before the first one is shown.
document.addEventListener('DOMContentLoaded', function boot() {
  uiHydrateIcons();
  // Resume an existing admin session (survives a page refresh) — if the stored token has since
  // expired, the first API call below fails with 401 and falls back to the login screen.
  if (adminSessionToken) showApp();
});
