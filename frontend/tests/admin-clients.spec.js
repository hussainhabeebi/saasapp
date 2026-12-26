// Admin → Clients: summary + filters, health checks (view / run / run all), guarded delete.
// Hermetic file:// setup like billing-razorpay.spec.js; the clients list comes from the stubbed
// admin NocoDB passthrough.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminUrl = 'file://' + path.resolve(__dirname, '../admin.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const now = new Date().toISOString();
const LOG = JSON.stringify([{ ts: now, results: [
  { key: 'whatsapp', label: 'WhatsApp (Meta)', category: 'integration', status: 'fail', detail: 'Token expired' },
  { key: 'resend', label: 'Resend (Email)', category: 'integration', status: 'ok', detail: 'leadvyne.com' },
] }]);
const CLIENTS = [
  { Id: 1, client_name: 'Moulavi Travels', authentik_email: 'moulavi@aiingo.com', active: 'Yes', last_seen: now, integration_health_status: 'fail', integration_health_checked_at: now, integration_health_log: LOG },
  { Id: 2, client_name: 'Aiingo Technologies LLP', authentik_email: 'sales@aiingo.com', active: 'Yes', stripe_subscription_id: 'sub_s', plan_status: 'unpaid', plan_name: 'price_1Tq', integration_health_status: 'ok' },
  { Id: 3, client_name: 'Vintage', authentik_email: 'vintage@aiingo.com', active: 'No' },
];

async function login(page, extra = () => null) {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname, body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ path: p, body });
    if (p === '/admin/login') return route.fulfill({ json: { session_token: 'adm' } });
    if (p.includes(`/tables/mxl33bg4wi70fqj/records`)) return route.fulfill({ json: { list: CLIENTS, pageInfo: { isLastPage: true } } });
    if (p.includes('/tables/')) return route.fulfill({ json: { list: [{ ClientId: 1 }, { ClientId: 1, error: 'x' }] } });
    const r = extra(p, body);
    return r ? route.fulfill(r) : route.fulfill({ json: { ok: true } });
  });
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('admin_clients_view', 'cards')); // these tests start from the cards
  await page.locator('#f-token').fill('pass');
  await page.locator('#btn-connect').click();
  await page.locator('#nav-clients').click();
  await expect(page.locator('.client-card')).toHaveCount(3);
  return calls;
}

test('clients render with billing + health chips, summary tiles filter, search and sort', async ({ page }) => {
  await login(page);
  await expect(page.locator('#card-2')).toContainText('unpaid');
  await expect(page.locator('#card-1 .health-chip')).toContainText('Failing');
  await expect(page.locator('#card-3 .health-chip')).toContainText('Not checked');
  await expect(page.locator('#msgs-1')).toHaveText('2');
  await page.locator('#cl-summary [data-quick="suspended"]').click();
  await expect(page.locator('.client-card')).toHaveCount(1);
  await expect(page.locator('#card-3')).toBeVisible();
  await page.locator('#cl-summary [data-quick="suspended"]').click();
  await page.locator('#search-input').fill('sales@aiingo');
  await expect(page.locator('.client-card')).toHaveCount(1);
  await page.locator('#search-input').fill('');
  await page.locator('#cl-sort').selectOption('health');
  await expect(page.locator('.client-card').first()).toHaveAttribute('id', 'card-1');
});

test('health modal shows each check and can re-run them', async ({ page }) => {
  const calls = await login(page, (p) => p === '/admin/clients/health-run'
    ? { json: { ok: true, status: 'ok', checked_at: new Date().toISOString(), results: [{ key: 'whatsapp', label: 'WhatsApp (Meta)', category: 'integration', status: 'ok', detail: '+91 98' }] } }
    : null);
  await page.locator('#card-1').getByRole('button', { name: 'Health', exact: true }).click();
  await expect(page.locator('#health-modal-body')).toContainText('Token expired');
  await page.locator('#health-run-one').click();
  await expect(page.locator('#health-modal-body')).toContainText('+91 98');
  expect(calls.find((c) => c.path === '/admin/clients/health-run').body).toEqual({ client_id: 1 });
  await page.locator('#health-modal-close').click();
  await expect(page.locator('#card-1 .health-chip')).toContainText('Healthy');

  await page.locator('#cl-run-all').click();
  await page.locator('#ui-dlg-ok').click();
  await expect.poll(() => calls.filter((c) => c.path === '/admin/clients/health-run').length).toBe(4);
});

test('delete needs the exact name and removes the card', async ({ page }) => {
  const calls = await login(page);
  await page.locator('#card-3 [data-delete]').click();
  const btn = page.locator('#delete-confirm');
  await expect(btn).toBeDisabled();
  await page.locator('#delete-confirm-input').fill('vintage');
  await expect(btn).toBeDisabled();
  await page.locator('#delete-confirm-input').fill('Vintage');
  await btn.click();
  await expect(page.locator('.client-card')).toHaveCount(2);
  expect(calls.find((c) => c.path === '/admin/clients/delete').body).toEqual({ client_id: 3, confirm_name: 'Vintage' });

  // A client with a live subscription gets the warning up front.
  await page.locator('#card-2 [data-delete]').click();
  await expect(page.locator('#delete-modal-info')).toContainText('live Stripe subscription');
});

test('AI agents per client: card chip, quick Off/On, filter tile, dashboard banner setting', async ({ page }) => {
  let overview = { 2: { status: 'expired', policy: 'new', admin_enabled: true } };
  const calls = await login(page, (p, body) => {
    if (p === '/admin/ai-reply/overview') return { json: { ok: true, clients: overview } };
    if (p === '/admin/ai-reply' && body) return { json: { ok: true, status: body.action === 'disable' ? 'off' : 'legacy', policy: 'legacy', admin_enabled: body.action !== 'disable', channels_used: 0, log: [] } };
    return null;
  });
  await expect(page.locator('#card-2')).toContainText('Trial expired');
  await page.locator('#card-1 [data-ai-card]').click();
  await page.locator('#ui-dlg-ok').click();
  await expect(page.locator('#card-1')).toContainText('AI agents off');
  expect(calls.find((c) => c.path === '/admin/ai-reply')?.body).toMatchObject({ client_id: 1, action: 'disable' });
  await page.locator('#cl-summary [data-quick="ai_off"]').click();
  await expect(page.locator('.client-card')).toHaveCount(1);
  await page.locator('#cl-summary [data-quick="ai_off"]').click();
  await page.locator('#card-1 [data-ai-card]').click();
  await expect(page.locator('#card-1')).not.toContainText('AI agents off');

  await page.locator('#card-3 .btn-edit[data-id]').click();
  await page.locator('#e-dashboard-notice').selectOption('custom');
  await page.locator('#btn-save-modal').click();
  await expect(page.locator('#save-status')).toContainText('Type the custom message');
  await page.locator('#e-dashboard-notice-text').fill('Payment pending — AI paused');
  await page.locator('#btn-save-modal').click();
  await expect(page.locator('#save-status')).toContainText('Saved');
  const patch = calls.filter((c) => c.path.includes('/records') && c.body && String(c.body.Id) === "3").pop();
  expect(patch.body).toMatchObject({ dashboard_notice: 'custom', dashboard_notice_text: 'Payment pending — AI paused' });
});

test('Alerts: shows the WhatsApp number, saves the sender, sends a test, lists platform errors', async ({ page }) => {
  let sender = null;
  const calls = await login(page, (p, body) => {
    if (p !== '/admin/ops-alerts') return null;
    if (body?.action === 'sender') sender = body.client_id;
    if (body?.action === 'test') return { json: { ok: true, detail: 'wamid.1', via: 'text' } };
    if (body?.action === 'report') return { json: { ok: true, clients: 3, sent: 3, note: 'Report sent: summary + 3 of 3 client report(s)' } };
    return { json: { ok: true, to: '+919744250000', sender_client_id: sender, sender_from_env: false, template: sender ? 'leadvyne_ops_alert' : '', client_template: sender ? 'leadvyne_client_health' : '', report_time: '08:00 UAE',
      recent: [{ client_id: 1, context: 'Chat send failed', message: 'HTTP 500', created_at: new Date().toISOString() }] } };
  });
  await page.locator('#nav-tools').click();
  await page.locator('#cl-alerts').click();
  await expect(page.locator('#health-modal-body')).toContainText('+919744250000');
  await expect(page.locator('#health-modal-body')).toContainText('Chat send failed');
  await expect(page.locator('#health-modal-body')).toContainText('Moulavi Travels (#1)');
  await page.locator('#ops-sender').selectOption('2');
  await page.locator('#ops-sender-save').click();
  await expect.poll(() => sender).toBe(2);
  await expect(page.locator('#ops-templates')).toContainText('leadvyne_client_health');
  await expect(page.locator('#health-modal-body')).toContainText('08:00 UAE');
  await page.locator('#ops-report').click();
  await page.locator('#ui-dlg-ok').click();
  await expect.poll(() => calls.some((c) => c.body?.action === 'report')).toBe(true);
  await page.locator('#ops-test').click();
  await expect.poll(() => calls.some((c) => c.path === '/admin/ops-alerts' && c.body?.action === 'test')).toBe(true);
});

test('Storage: shows NocoDB size per table, D1 today and the verdict', async ({ page }) => {
  await login(page, (p) => p === '/admin/storage-report' ? { json: { ok: true, at: new Date().toISOString(), totalBytes: 1.2e9, totalRows: 250000, growthBytes30: 90e6, d1Bytes: 300e6, monthsTo10GB: 94, verdict: 'Fits comfortably in one D1 database.', note: 'Sizes are estimates', errors: ['Old table: HTTP 500'],
    tables: [{ id: 'm1', title: 'Leads', rows: 200000, avgRowBytes: 5500, estBytes: 1.1e9, added30: 15000, biggestFields: [{ field: 'ConvHistory', avgBytes: 4200 }] }, { id: 'm2', title: 'Clients', rows: 120, avgRowBytes: 9000, estBytes: 1.08e6, added30: 4, biggestFields: [] }] } } : null);
  await page.locator('#nav-tools').click();
  await page.locator('#cl-storage').click();
  await expect(page.locator('#st-summary')).toContainText('1.20 GB');
  await expect(page.locator('#st-summary')).toContainText('94 months');
  await expect(page.locator('#st-verdict')).toContainText('Fits comfortably');
  await expect(page.locator('#st-table tbody tr').first()).toContainText('Leads');
  await expect(page.locator('#st-table tbody tr').first()).toContainText('ConvHistory 4 KB');
  await expect(page.locator('#health-modal-body')).toContainText('Old table: HTTP 500');
});

test('Fast Leads: shows each account\'s copy state, copies one account now, retries failed copies', async ({ page }) => {
  const calls = await login(page, (p) => p === '/admin/leads-d1-overview' ? { json: { copied: 1, copying: 1, not_started: 1,
    accounts: [{ client_id: 1, state: 'copied', leads: 5200, last_error: '' }, { client_id: 2, state: 'copying', leads: 800, last_error: 'backfill: NocoDB 503' }, { client_id: 3, state: 'not started', leads: 0, last_error: '' }],
    outbox: [{ status: 'pending', op: 'create', n: 4 }, { status: 'failed', op: 'create', n: 2 }],
    failed: [{ lead_id: 10000616, client_id: 1, op: 'create', last_error: 'NocoDB 400: ERR_DATABASE_OP_FAILED' }],
    misses: [{ reason: 'DELETE records: not handled in D1 yet', n: 3, last_at: new Date().toISOString(), sample: 'api/v2/tables/mvg6rcw0ia5qqrx/records' }], d1_only: false,
    why: [{ status: 'failed', op: 'create', why: 'NocoDB already has lead # for this phone — merge D1 lead # into it', n: 2900, oldest: new Date().toISOString() }, { status: 'pending', op: 'patch', why: 'waiting for the lead to reach NocoDB', n: 6100, oldest: new Date().toISOString() }] } }
    : p === '/admin/leads-d1-action' ? { json: { ok: true, note: 'Copied — 900 leads on Fast Leads' } } : null);
  await page.locator('#nav-tools').click();
  await page.locator('#cl-fastleads').click();
  await expect(page.locator('#fl-summary')).toContainText('1 copied');
  await expect(page.locator('#fl-summary')).toContainText('4 waiting to reach NocoDB');
  await expect(page.locator('#fl-summary')).toContainText('2 failed');
  await expect(page.locator('#fl-table tbody tr').first()).toContainText('Aiingo Technologies LLP');
  await expect(page.locator('#fl-table tbody tr').first()).toContainText('backfill: NocoDB 503');
  await expect(page.locator('#fl-table .fl-copy')).toHaveCount(2);
  await expect(page.locator('#health-modal-body')).toContainText('Lead 10000616');
  await expect(page.locator('#fl-why tbody tr').first()).toContainText('2,900');
  await expect(page.locator('#fl-why tbody tr').first()).toContainText('NocoDB already has lead');
  await expect(page.locator('#fl-why tbody tr').nth(1)).toContainText('Edit');
  await page.locator('#fl-table tr[data-cid="3"] .fl-copy').click();
  await expect.poll(() => calls.some((c) => c.path === '/admin/leads-d1-action' && c.body?.action === 'copy' && c.body?.client_id === 3)).toBe(true);
  await page.locator('#fl-retry').click();
  await expect.poll(() => calls.some((c) => c.path === '/admin/leads-d1-action' && c.body?.action === 'retry')).toBe(true);
  // Requests still going to NocoDB, and clearing that list.
  await expect(page.locator('#fl-misses tbody tr').first()).toContainText('DELETE records: not handled in D1 yet');
  await expect(page.locator('#fl-misses tbody tr').first()).toContainText('3');
  await expect(page.locator('#fl-d1only')).toContainText('D1 first');
  await expect(page.locator('#fl-mode')).toContainText('NocoDB decides some saves');
  await page.locator('#fl-mode-btn').click();
  await page.locator('#ui-dlg-ok').click();
  await expect.poll(() => calls.some((c) => c.path === '/admin/leads-d1-action' && c.body?.action === 'mode' && c.body?.on === true)).toBe(true);
  page.on('dialog', (dlg) => dlg.accept());
  await page.locator('#fl-misses-clear').click();
  await expect.poll(() => calls.some((c) => c.path === '/admin/leads-d1-action' && c.body?.action === 'clear-misses')).toBe(true);
});

test('Fast Leads → Copy all: copies every account not yet copied, one request at a time, until each is done', async ({ page }) => {
  const rounds = { 2: 0, 3: 0 };
  const calls = await login(page, (p, b) => {
    if (p === '/admin/leads-d1-overview') return { json: { copied: 1, copying: 1, not_started: 1,
      accounts: [{ client_id: 1, state: 'copied', leads: 10 }, { client_id: 2, state: 'copying', leads: 100 }, { client_id: 3, state: 'not started', leads: 0 }], outbox: [], failed: [] } };
    if (p === '/admin/leads-d1-action' && b?.action === 'copy') {
      rounds[b.client_id]++;
      return { json: { ok: true, done: b.client_id === 3 || rounds[2] >= 2, leads: 2000 * rounds[b.client_id] } };
    }
    return null;
  });
  await page.locator('#nav-tools').click();
  await page.locator('#cl-fastleads').click();
  page.on('dialog', (d) => d.accept());
  await page.locator('#fl-copy-all').click();
  const copies = () => calls.filter((c) => c.path === '/admin/leads-d1-action').map((c) => c.body.client_id);
  await expect.poll(copies).toEqual([2, 2, 3]);
  await expect(page.locator('#fl-copy-all')).toBeVisible();
  await page.waitForTimeout(300);
  expect(copies()).toEqual([2, 2, 3]);
});

test('Module tables & client settings: shows each table\'s state, copies client settings, Copy all steps until nothing is left', async ({ page }) => {
  let steps = 0;
  const calls = await login(page, (p, b) => {
    if (p === '/admin/modules-d1-overview') return { json: { on: 1, copying: 1, not_started: 2,
      tables: [{ client_id: 1, kind: 'orders', state: 'on', last_error: '' }, { client_id: 2, kind: 'email_campaigns', state: 'copying', last_error: 'NocoDB 503' }],
      waiting: [{ client_id: 3, kind: 'products' }, { client_id: 3, kind: 'orders' }],
      outbox: [{ status: 'pending', n: 3 }], failed: [],
      clients: { copied: 3, total: 3, last_sync: new Date().toISOString(), pending_saves: 1 } } };
    if (p === '/admin/modules-d1-action' && b?.action === 'step') { steps++; return { json: { ok: true, more: steps < 3, note: `step ${steps}`, not_started: 0, copying: 0 } }; }
    if (p === '/admin/modules-d1-action' && b?.action === 'sync-clients') return { json: { ok: true, note: 'Client settings copied — 3 accounts' } };
    return null;
  });
  await page.locator('#nav-tools').click();
  await page.locator('#cl-modulesd1').click();
  await expect(page.locator('#md-clients')).toContainText('3 / 3');
  await expect(page.locator('#md-summary')).toContainText('2 not started');
  await expect(page.locator('#md-table tbody tr').first()).toContainText('Aiingo Technologies LLP');
  await expect(page.locator('#md-table tbody tr').first()).toContainText('Email campaigns');
  await expect(page.locator('#md-waiting')).toContainText('Vintage — Ecom products');
  await expect(page.locator('#md-mode')).toContainText('can fall back to NocoDB');
  await page.locator('#md-mode-btn').click();
  await page.locator('#ui-dlg-ok').click();
  await expect.poll(() => calls.some((c) => c.path === '/admin/modules-d1-action' && c.body?.action === 'mode' && c.body?.on === true)).toBe(true);
  await page.locator('#md-sync-clients').click();
  await expect.poll(() => calls.some((c) => c.path === '/admin/modules-d1-action' && c.body?.action === 'sync-clients')).toBe(true);
  page.on('dialog', (d) => d.accept());
  await page.locator('#md-copy-all').click();
  await expect.poll(() => steps).toBe(3);
  await page.waitForTimeout(300);
  expect(steps).toBe(3);
});


test('Duplicates: lists accounts with the same customer twice and merges one account on request', async ({ page }) => {
  let merged = null;
  await login(page, (p, body) => {
    if (p !== '/admin/leads/duplicates') return null;
    if (body) { merged = body; return { json: { ok: true, merged: 2, errors: [] } }; }
    return { json: { ok: true, total: merged ? 0 : 2, clients: merged ? [] : [{ client_id: 1, client_name: 'Moulavi Travels', groups: 2, leads: 2, sample: [{ key: '9744250000', primary: 42, dups: [10000618] }] }] } };
  });
  await page.locator('#nav-tools').click();
  await page.locator('#cl-dups').click();
  await expect(page.locator('#dup-sum')).toContainText('2 duplicate lead(s) in 1 account(s)');
  await expect(page.locator('#health-modal-body')).toContainText('keep #42, merge #10000618');
  await page.locator('[data-merge="1"]').click();
  await expect.poll(() => merged).toEqual({ client_id: 1 });
  await expect(page.locator('#dup-sum')).toContainText('No duplicate leads');
});

test('Backups: settings, back up now, progress and one account\'s download', async ({ page }) => {
  const posts = []; let started = false, downloads = 0;
  await login(page, (p, body) => {
    if (p === '/admin/backups/download') { downloads++; return { status: 200, contentType: 'application/gzip', body: 'gz' }; }
    if (p !== '/admin/backups') return null;
    if (body) { posts.push(body); if (body.action === 'run') started = true; }
    const runs = [{ id: 3, day: '2026-12-09', trigger: 'auto', status: 'done', clients_total: 158, clients_done: 158, leads: 42000, bytes: 9.4e6, files: 120, errors: [] }];
    if (started) runs.unshift({ id: 4, day: '2026-12-10', trigger: 'manual', status: 'running', clients_total: 158, clients_done: 12, leads: 3100, bytes: 0, files: 9, errors: [] });
    return { json: { ok: true, configured: true, settings: { auto: posts.some((x) => x.auto) , time: '03:30' }, runs, health: { status: 'ok', detail: 'Last backup 2026-12-09: 42000 leads of 158 accounts' } } };
  });
  await page.locator('#nav-tools').click();
  await page.locator('#cl-backups').click();
  await expect(page.locator('#bk-sum')).toContainText('42000 leads of 158 accounts');
  await expect(page.locator('#bk-runs tbody tr').first()).toContainText('42,000');
  await page.locator('#bk-auto').check();
  await page.locator('#bk-time').fill('02:15');
  await page.locator('#bk-save').click();
  await expect.poll(() => posts.find((x) => x.action === 'settings')).toEqual({ action: 'settings', auto: true, time: '02:15' });
  await page.locator('#bk-run').click();
  await expect(page.locator('#bk-run')).toContainText('Backing up… 12/158 accounts');
  await expect(page.locator('#bk-run')).toBeDisabled();
  await page.locator('#bk-client').selectOption('1');
  await page.locator('[data-bk-dl="3"]').click();
  await expect.poll(() => downloads).toBe(1);
});

test('Tools open at once: cards show a status, a window shows the last answer then refreshes, Esc closes', async ({ page }) => {
  let n = 0, gate = null;
  const calls = await login(page, (p) => {
    if (p === '/admin/leads/duplicates') { n++; return { json: { ok: true, total: n, clients: [{ client_id: 1, client_name: 'Moulavi Travels', groups: n, leads: n, sample: [{ key: '9744250000', primary: 42, dups: [10000618] }] }] } }; }
    if (p === '/admin/backups') return { json: { ok: true, configured: true, settings: { auto: true, time: '03:30' }, runs: [{ id: 3, day: '2026-12-09', trigger: 'auto', status: 'done', clients_total: 2, clients_done: 2, leads: 10, bytes: 1e4, errors: [] }], health: { status: 'ok', detail: 'Last backup fine' } } };
    return null;
  });
  await page.locator('#nav-tools').click();
  // Prefetched when the Tools page opened — never the slow Storage report.
  await expect(page.locator('[data-tool-stat="dups"]')).toHaveText('1 duplicate(s) in 1 account(s)');
  await expect(page.locator('[data-tool-stat="backups"]')).toContainText('Auto 03:30 UAE · last 2026-12-09');
  expect(calls.some((c) => c.path === '/admin/storage-report')).toBe(false);
  // Hold the next answer back: the window must still show the last one straight away.
  await page.route('**/admin/leads/duplicates', async (route) => { await new Promise((r) => { gate = r; }); route.fallback(); });
  await page.locator('#cl-dups').click();
  await expect(page.locator('#dup-sum')).toContainText('1 duplicate lead(s)');
  await expect(page.locator('#tool-status')).toContainText('updating');
  await expect.poll(() => !!gate).toBe(true);
  gate();
  await expect(page.locator('#dup-sum')).toContainText('2 duplicate lead(s)');
  await expect(page.locator('#tool-status')).toHaveText('Updated just now');
  await page.keyboard.press('Escape');
  await expect(page.locator('#health-overlay')).toBeHidden();
});

test('Clients load while NocoDB is down: one quiet retry, then the saved copy with a warning', async ({ page }) => {
  let tries = 0;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname;
    if (p === '/admin/login') return route.fulfill({ json: { session_token: 'adm' } });
    if (p.includes('/tables/mxl33bg4wi70fqj/records')) {
      tries++;
      if (tries === 1) return route.fulfill({ status: 503, json: { error: 'busy' } });
      return route.fulfill({ json: { list: CLIENTS, pageInfo: { isLastPage: true }, from_copy: true, nocodb_status: 503 } });
    }
    return route.fulfill({ json: { ok: true, list: [] } });
  });
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('admin_clients_view', 'cards'));
  await page.locator('#f-token').fill('pass');
  await page.locator('#btn-connect').click();
  await page.locator('#nav-clients').click();
  await expect(page.locator('.client-card')).toHaveCount(3);
  await expect(page.locator('#cl-copy-note')).toContainText('NocoDB is not answering');
  expect(tries).toBe(2);
});

test('Backups: drop warning, restore check, and Restore — preview first, then only the missing leads come back', async ({ page }) => {
  const posts = []; let left = 230, verified = false;
  await login(page, (p, body) => {
    if (p === '/admin/backups/restore') {
      posts.push(body);
      if (!body.apply) return { json: { ok: true, run: 3, day: '2026-12-12', client: 1, backup: 1200, current: 970, missing: 230, no_phone: 0, sample: [{ id: 5, name: 'Rafi', phone: '•••••••0011', stage: 'new' }] } };
      const n = Math.min(200, left); left -= n;
      return { json: { ok: true, restored: n, left, errors: [] } };
    }
    if (p !== '/admin/backups') return null;
    if (body?.action === 'verify') verified = true;
    const compare = { alert: true, prev_day: '2026-12-12', prev_leads: 42398, leads: 38837, prev_accounts: 159, accounts: 151, gone: [{ id: 1, name: 'Moulavi Travels', was: 1200 }], emptied: [], shrunk: [] };
    return { json: { ok: true, configured: true, settings: { auto: true, time: '03:30', verify: verified ? { ok: true, at: '2026-12-13T05:00:00Z', detail: '1,200 leads of Moulavi Travels read back from 2026-12-12 — all files complete' } : null },
      runs: [{ id: 4, day: '2026-12-13', trigger: 'auto', status: 'done', clients_total: 151, clients_done: 151, leads: 38837, bytes: 1.1e7, errors: [], compare, d1: [{ table: 'conversations', rows: 9000 }] },
             { id: 3, day: '2026-12-12', trigger: 'auto', status: 'done', clients_total: 159, clients_done: 159, leads: 42398, bytes: 1.2e7, errors: [], d1: [] }],
      health: { status: 'warn', detail: 'Last backup 2026-12-13 — 3,561 fewer leads' } } };
  });
  await page.locator('#nav-tools').click();
  await page.locator('#cl-backups').click();
  await expect(page.locator('#bk-compare')).toContainText('3,561 fewer leads, 8 fewer accounts');
  await expect(page.locator('#bk-compare')).toContainText('No longer backed up: Moulavi Travels #1');
  await expect(page.locator('#bk-runs tbody tr').first()).toContainText('+1 tables');
  await expect(page.locator('#bk-verify')).toContainText('No restore check yet');
  await page.locator('#bk-verify-now').click();
  await expect(page.locator('#bk-verify')).toContainText('all files complete');
  await page.locator('#bk-client').selectOption('1');
  await page.locator('[data-bk-restore="3"]').click();
  await expect(page.locator('#ui-dlg-msg')).toContainText('230 lead(s)');
  await expect(page.locator('#ui-dlg-msg')).toContainText('Rafi');
  expect(posts).toEqual([{ run: 3, client: 1 }]);
  await page.locator('#ui-dlg-ok').click();
  await expect.poll(() => posts.filter((x) => x.apply).length).toBe(2);
  await expect(page.locator('[data-bk-restore="3"]')).toHaveText('↺ Restore');
  expect(left).toBe(0);
});

test('Clients load when NocoDB refuses the list (HTTP 400): saved copy with NocoDB\'s reason', async ({ page }) => {
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname;
    if (p === '/admin/login') return route.fulfill({ json: { session_token: 'adm' } });
    if (p.includes('/tables/mxl33bg4wi70fqj/records'))
      return route.fulfill({ json: { list: CLIENTS, pageInfo: { isLastPage: true }, from_copy: true, nocodb_status: 400, nocodb_error: "Field 'xyz' not found" } });
    return route.fulfill({ json: { ok: true, list: [] } });
  });
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('admin_clients_view', 'cards'));
  await page.locator('#f-token').fill('pass');
  await page.locator('#btn-connect').click();
  await page.locator('#nav-clients').click();
  await expect(page.locator('.client-card')).toHaveCount(3);
  await expect(page.locator('#cl-copy-note')).toContainText('HTTP 400');
  await expect(page.locator('#cl-copy-note')).toContainText("Field 'xyz' not found");
});

test('Custom dashboard saves to D1 through its own route (even when the NocoDB save fails) and shows on reopen', async ({ page }) => {
  let saved = [];
  const calls = await login(page, (p, body) => {
    if (p === '/admin/custom-dashboard' && body) { saved = [{ client_id: body.client_id, custom_dashboard: body.custom_dashboard }]; return { json: { ok: true, ...body } }; }
    if (p === '/admin/custom-dashboard') return { json: { dashboards: saved } };
    return null;
  });
  await page.route(/\/tables\/mxl33bg4wi70fqj\/records$/, (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 400, json: { msg: 'NocoDB refused' } }) : route.fallback());
  await page.locator('#card-1 .btn-edit[data-id]').click();
  await page.locator('#e-custom-dashboard').selectOption('flight-crm');
  await page.locator('#btn-save-modal').click();
  await expect(page.locator('#save-status')).toContainText('HTTP 400');
  expect(calls.find((c) => c.path === '/admin/custom-dashboard' && c.body)?.body).toMatchObject({ custom_dashboard: 'flight-crm' });
  expect(calls.some((c) => c.body && 'custom_dashboard' in c.body && c.path.includes('/records'))).toBe(false);
  await page.locator('#btn-cancel-modal').click();
  await page.locator('#card-1 .btn-edit[data-id]').click();
  await expect(page.locator('#e-custom-dashboard')).toHaveValue('flight-crm');
});

test('Custom dashboard shown from D1\'s copy of the client but never saved to D1 is sent on the next save', async ({ page }) => {
  const prev = CLIENTS[0].custom_dashboard;
  CLIENTS[0].custom_dashboard = 'flight-crm';
  try {
    const calls = await login(page, (p, body) => (p === '/admin/custom-dashboard' && !body ? { json: { dashboards: [] } } : null));
    await page.locator('#card-1 .btn-edit[data-id]').click();
    await expect(page.locator('#e-custom-dashboard')).toHaveValue('flight-crm');
    await page.locator('#btn-save-modal').click();
    await expect(page.locator('#save-status')).toContainText('Saved');
    expect(calls.find((c) => c.path === '/admin/custom-dashboard' && c.body)?.body).toMatchObject({ custom_dashboard: 'flight-crm' });
  } finally { CLIENTS[0].custom_dashboard = prev; }
});

test('Tools → D1 load: the heaviest queries, refusals and today\'s retries', async ({ page }) => {
  await login(page, (p) => p === '/admin/d1-load' ? { json: { ok: true, hours: 2, isolates: 3, total: { n: 12000, rr: 9800000, rw: 4000, ms: 90000, over: 14 }, busy_today: { retries: 40, gaveUp: 2 },
    by_rows_read: [{ sql: 'SELECT * FROM lead_messages WHERE client_id=?', n: 300, rr: 7000000, rw: 0, ms: 40000, over: 9, avg_ms: 133 }],
    by_time: [], by_count: [], by_overload: [{ sql: 'SELECT * FROM lead_messages WHERE client_id=?', n: 300, rr: 7000000, rw: 0, ms: 40000, over: 9, avg_ms: 133 }] } } : null);
  await page.locator('#nav-tools').click();
  await expect(page.locator('[data-tool-stat="d1load"]')).toContainText('14 refused as overloaded');
  await page.locator('#cl-d1load').click();
  await expect(page.locator('#d1-summary')).toContainText('9,800,000 rows read');
  await expect(page.locator('#d1-summary')).toContainText('2 still failed today');
  await expect(page.locator('#d1-rr tbody tr').first()).toContainText('lead_messages');
  await expect(page.locator('#d1-over tbody tr').first()).toContainText('9');
});

test('Tools → NocoDB copy: schedule, what is waiting, Copy now', async ({ page }) => {
  const posts = [];
  const state = (running) => ({ ok: true, running, nocodb_down: false, failed: { leads: 2, modules: 0 }, pending: { leads: 340, modules: 12, clients: 3, accounts: 1 },
    settings: { mode: 'scheduled', mode_from: 'wrangler', schedule: 'nightly', time: '01:30', window_until: running ? Date.now() + 3600e3 : 0, last_started: Date.now() - 86400e3, last_finished: Date.now() - 80000e3, last_stats: { by: 'schedule', minutes: 6, total_left: 0 } } });
  let running = false;
  await login(page, (p, body) => {
    if (p !== '/admin/nc-copy') return null;
    if (body) { posts.push(body); if (body.action === 'run') running = true; }
    return { json: state(running) };
  });
  await page.locator('#nav-tools').click();
  await expect(page.locator('[data-tool-stat="nccopy"]')).toContainText('Nightly 01:30 UAE · 356 waiting');
  await page.locator('#cl-nccopy').click();
  await expect(page.locator('#nc-pending')).toContainText('340 lead changes');
  await expect(page.locator('#nc-pending')).toContainText('2 refused by NocoDB');
  await page.locator('#nc-schedule').selectOption('weekly');
  await page.locator('#nc-time').fill('02:00');
  await page.locator('#nc-save').click();
  await expect.poll(() => posts.find((x) => x.action === 'settings')).toEqual({ action: 'settings', mode: 'scheduled', schedule: 'weekly', time: '02:00' });
  await page.locator('#nc-run').click();
  await expect(page.locator('#nc-sum')).toContainText('Copying to NocoDB now');
  await expect(page.locator('#nc-stop')).toBeVisible();
});
