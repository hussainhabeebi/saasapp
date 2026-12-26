// Admin console shell and pages: email sign-in, Overview, Needs attention, Client 360, Reports,
// Activity log, Admin team (owner only), saved views, the Ctrl+K palette and dark mode.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminUrl = 'file://' + path.resolve(__dirname, '../admin.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const now = Date.now();
const ago = d => new Date(now - d * 864e5).toISOString();
const HEALTH_LOG = JSON.stringify([{ ts: ago(0), results: [{ key: 'wa', label: 'WhatsApp (Meta)', category: 'integration', status: 'fail', detail: 'Token expired' }] }]);
const CLIENTS = [
  { Id: 1, client_name: 'Moulavi Travels', authentik_email: 'moulavi@x.com', active: 'Yes', last_seen: ago(0), CreatedAt: ago(200), integration_health_status: 'fail', integration_health_log: HEALTH_LOG, wa_phone_id: '1' },
  { Id: 2, client_name: 'Aiingo Technologies', authentik_email: 'sales@x.com', active: 'Yes', last_seen: ago(1), CreatedAt: ago(40), integration_health_status: 'ok', wa_phone_id: '2' },
  { Id: 3, client_name: 'Sky Safari', authentik_email: 's@x.com', active: 'No', CreatedAt: ago(90) },
];
const BILLING = {
  summary: { mrr: { INR: 999900 }, paying: 1, trialing: 0, total: 3, at_risk: 1 }, gateways: { razorpay: true }, razorpay_plans: [],
  clients: [
    { Id: 1, client_name: 'Moulavi Travels', provider: 'razorpay', plan_name: 'AI Starter', plan_status: 'active', mrr: 999900, currency: 'INR' },
    { Id: 2, client_name: 'Aiingo Technologies', provider: 'stripe', plan_name: 'AI Pro', plan_status: 'past_due', currency: 'INR' },
  ],
};
const MONTHS = Array.from({ length: 12 }, (_, i) => {
  const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - (11 - i));
  return { month: d.toISOString().slice(0, 7), new: i % 3, churn: i === 11 ? 1 : 0, failed_payment: 0, payments: 1, revenue: { INR: 999900 }, cancel_reasons: i === 11 ? [{ client_id: 3, note: 'Too expensive' }] : [] };
});
const USAGE = { days: 30, totals: { ai_calls: 120, ai_tokens: 300000, ai_cost_usd: 2.5, bot_replies: 80, template_sends: 5 }, clients: { 1: { ai_calls: 120, ai_tokens: 300000, ai_cost_usd: 2.5, unpriced_calls: 0, bot_replies: 80, bot_failed: 2, template_sends: 5, models: { 'gemini-2.5-flash': 300000 } } } };
const ACTIVITY = [
  { id: 2, at: ago(0.01), actor: 'sara@x.com', actor_name: 'Sara', role: 'support', method: 'POST', path: '/admin/clients/delete', client_id: 3, status: 403, summary: 'Deleted the client' },
  { id: 1, at: ago(1), actor: 'passcode', actor_name: 'Master passcode', role: 'owner', method: 'POST', path: '/admin/login', status: 200, summary: 'Signed in with the master passcode' },
];

const MIXUPS = { ok: true, checked: 2, names: { 1: 'Moulavi <b>Travels</b>', 2: 'Aiingo Technologies' }, failed: [], channels_read: true,
  shared: [{ kind: 'number', level: 'fail', title: 'Same WhatsApp number', label: '+91 98470 00001', fix: 'Remove it from the other.', client_ids: [1, 2] }, { kind: 'account', level: 'info', title: 'Same Chatwoot account', label: 'account 3', fix: 'Kept apart.', client_ids: [1, 2] }],
  chats: [{ client_id: 1, from_client_id: 2, inbox_id: '135', messages: 4, chats: 1, last_at: ago(0) }] };
async function signIn(page, { role = 'owner', email = 'boss@x.com', password = 'pw-12345678' } = {}) {
  const calls = [];
  const me = { email, name: role === 'owner' ? 'Hussain' : 'Sara', role, via: 'account' };
  let admins = [{ email: 'boss@x.com', name: 'Hussain', role: 'owner', active: true, last_login_at: ago(0) }];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url), p = u.pathname, body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ path: p, method: req.method(), body, query: Object.fromEntries(u.searchParams) });
    const json = o => route.fulfill({ json: o });
    if (p === '/admin/login') return json({ session_token: 'adm', admin: me });
    if (p === '/admin/me') return json({ admin: me });
    if (p.includes('/tables/mxl33bg4wi70fqj/records')) return json({ list: CLIENTS, pageInfo: { isLastPage: true } });
    if (p.includes('/tables/')) return json({ list: [] });
    if (p === '/admin/client-mixups') return json(MIXUPS);
    if (p === '/admin/billing/overview') return json(BILLING);
    if (p === '/admin/reports/usage') return json(USAGE);
    if (p === '/admin/reports/growth') return json({ months: MONTHS });
    if (p === '/admin/activity') return json({ items: ACTIVITY, actors: [{ actor: 'sara@x.com', name: 'Sara', n: 1 }], more: false });
    if (p === '/admin/clients/insights') return json({ leads: { total: 40, this_month: 7 }, messages: { this_month: 300, errors_this_month: 1 }, users: { total: 1, active_7d: 1, inactive: [] }, onboarding: { steps: [{ label: 'WhatsApp connected', done: true }] } });
    if (p === '/admin/billing/events') return json({ events: [] });
    if (p === '/admin/clients/notes' && req.method() === 'GET') return json({ notes: {} });
    if (p === '/admin/team' && req.method() === 'GET') return json({ admins, roles: { owner: { label: 'Owner', note: 'Everything.' }, support: { label: 'Support', note: 'No billing.' }, finance: { label: 'Finance', note: 'Billing only.' } } });
    if (p === '/admin/team') {
      if (body.action === 'create') { const a = { email: body.email, name: body.name, role: body.role, active: true }; admins = [...admins, a]; return json({ ok: true, admin: a, password: 'Generated-Pass-42' }); }
      return json({ ok: true });
    }
    return json({ ok: true });
  });
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.fill('#f-email', email);
  await page.fill('#f-token', password);
  await page.click('#btn-connect');
  await expect(page.locator('body')).toHaveClass(/signed-in/);
  return calls;
}

test('signing in with an email sends email and password and opens the Overview', async ({ page }) => {
  const calls = await signIn(page);
  expect(calls.find(c => c.path === '/admin/login').body).toEqual({ email: 'boss@x.com', password: 'pw-12345678' });
  await expect(page.locator('#page-title')).toHaveText('Overview');
  await expect(page.locator('#overview-panel')).toContainText('₹9,999');
  await expect(page.locator('#overview-panel')).toContainText('Recent admin activity');
  await expect(page.locator('#overview-panel svg .ch-bar').first()).toBeVisible();
  await expect(page.locator('#sb-me-name')).toHaveText('Hussain');
});

test('Needs attention lists the failing and past-due clients, and snooze hides one', async ({ page }) => {
  await signIn(page);
  await page.click('#nav-attention');
  const list = page.locator('#att-list');
  await expect(list.locator('[data-att="1"]')).toContainText('Failing: WhatsApp (Meta)');
  await expect(list.locator('[data-att="2"]')).toContainText('Payment past due');
  await expect(list.locator('[data-att="3"]')).toHaveCount(0); // suspended clients are not flagged
  await expect(page.locator('#nav-attention-count')).toHaveText('2');
  await list.locator('[data-att-snooze="2"]').click();
  await expect(list.locator('[data-att="2"]')).toHaveCount(0);
});

test('Client 360 opens from a client row and shows usage and subscription', async ({ page }) => {
  await signIn(page);
  await page.click('#nav-clients');
  await page.locator('#row-1 .ct-link').click();
  await expect(page).toHaveURL(/#\/client\/1$/);
  const c = page.locator('#c360');
  await expect(c).toContainText('Moulavi Travels');
  await expect(c).toContainText('AI Starter');
  await expect(c).toContainText('$2.50');
  await expect(c).toContainText('Token expired');
});

test('Reports show the month table and the usage table, which exports CSV', async ({ page }) => {
  const calls = await signIn(page);
  await page.click('#nav-reports');
  await expect(page.locator('#reports-panel')).toContainText('Too expensive');
  await expect(page.locator('#rp-usage')).toContainText('Moulavi Travels');
  expect(calls.some(c => c.path === '/admin/reports/growth')).toBe(true);
  const download = page.waitForEvent('download');
  await page.click('#rp-export');
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
});

test('Activity log shows who did what and filters to refused calls', async ({ page }) => {
  const calls = await signIn(page);
  await page.click('#nav-activity');
  await expect(page.locator('#act-tbody')).toContainText('Deleted the client');
  await expect(page.locator('#act-tbody')).toContainText('Refused (403)');
  await page.check('#act-failed');
  await page.click('#act-load');
  await expect.poll(() => calls.filter(c => c.path === '/admin/activity').some(c => c.query.failed === '1')).toBe(true);
});

test('owners can add an admin and see the password once', async ({ page }) => {
  const calls = await signIn(page);
  await page.click('#nav-team');
  await page.fill('#tm-name', 'Sara');
  await page.fill('#tm-email', 'sara@x.com');
  await page.selectOption('#tm-role', 'finance');
  await page.click('#tm-create');
  await expect(page.locator('#ui-dlg-msg')).toContainText('Generated-Pass-42');
  await page.click('#ui-dlg-ok');
  expect(calls.find(c => c.path === '/admin/team' && c.method === 'POST').body).toEqual({ action: 'create', email: 'sara@x.com', name: 'Sara', role: 'finance' });
  await expect(page.locator('tr[data-admin="sara@x.com"]')).toBeVisible();
});

test('support admins do not see Admin team or delete', async ({ page }) => {
  await signIn(page, { role: 'support', email: 'sara@x.com' });
  await expect(page.locator('#nav-team')).toBeHidden();
  await expect(page.locator('#sb-me-role')).toHaveText('Support');
  await page.goto(adminUrl + '#/client/1');
  await expect(page.locator('#c360')).toContainText('Moulavi Travels');
  await expect(page.locator('#c360 [data-c="delete"]')).toBeHidden();
});

test('a saved view restores the Clients filters', async ({ page }) => {
  await signIn(page);
  await page.click('#nav-clients');
  await page.selectOption('#cl-status', 'suspended');
  await expect(page.locator('#row-3')).toBeVisible();
  await expect(page.locator('#row-1')).toHaveCount(0);
  await page.click('#sv-save');
  await page.fill('#ui-dlg-input', 'Suspended');
  await page.click('#ui-dlg-ok');
  await page.selectOption('#cl-status', '');
  await expect(page.locator('#row-1')).toBeVisible();
  await page.selectOption('#sv-select', { label: 'Suspended' });
  await expect(page.locator('#cl-status')).toHaveValue('suspended');
  await expect(page.locator('#row-1')).toHaveCount(0);
});

test('Ctrl+K finds a client and opens it; the theme toggle switches to dark', async ({ page }) => {
  await signIn(page);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('moul');
  await expect(page.locator('.cmdk-item.sel')).toContainText('Moulavi Travels');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/client\/1$/);
  await page.click('#theme-toggle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('a name without @ in the email box signs in with the master passcode', async ({ page }) => {
  const calls = await signIn(page, { email: 'admin', password: 'master-pass' });
  expect(calls.find(c => c.path === '/admin/login').body).toEqual({ passcode: 'master-pass' });
});

test('if an admin script is missing, Sign in says which one instead of doing nothing', async ({ page }) => {
  await page.route('**/admin-core.js*', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>dashboard</title>' }));
  await page.route(/^https:/, r => r.abort());
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.fill('#f-token', 'pass');
  await page.click('#btn-connect');
  await expect(page.locator('#login-error')).toBeVisible();
  await expect(page.locator('#login-error')).toContainText('missing: admin-core.js');
});

test('a sign-in the server never answers ends with an error after the timeout', async ({ page }) => {
  await page.clock.install();
  await page.route(/^https:/, r => { if (!r.request().url().endsWith('/admin/login')) return r.abort(); }); // the sign-in is never answered
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.fill('#f-token', 'pass');
  await page.click('#btn-connect');
  await expect(page.locator('#btn-connect')).toHaveText('Signing in…');
  await page.clock.runFor(21000);
  await expect(page.locator('#login-error')).toContainText('did not answer');
  await expect(page.locator('#btn-connect')).toHaveText('Sign in');
});

test('Tools → Client mix-ups: shared settings and mixed chats of every client, run only when asked', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const calls = await signIn(page);
  await page.evaluate(() => uiGo('tools')); await expect(page.locator('#cl-mixups')).toBeVisible();
  expect(calls.filter(c => c.path === '/admin/client-mixups')).toHaveLength(0);
  await page.click('#cl-mixups'); const m = page.locator('#health-modal-body');
  await expect(m).toContainText('2 thing(s) to look at'); await expect(m).toContainText('Moulavi <b>Travels</b> (#1) · Aiingo Technologies (#2)');
  await expect(m.locator('[data-mix="fail"]')).toContainText('+91 98470 00001'); await expect(m).toContainText('4 message(s) in 1 chat(s)');
  expect(await m.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await expect(page.locator('[data-tool-stat="mixups"]')).toContainText('2 thing(s)');
});
