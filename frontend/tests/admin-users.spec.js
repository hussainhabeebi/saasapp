// Admin → Clients → 👥 Users: list a client's users with sign-up / login details, create one with a
// role and a generated password shown once, reset a password, and the Cards ⇄ Table view.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminUrl = 'file://' + path.resolve(__dirname, '../admin.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const IMP = Buffer.from(JSON.stringify({ cid: '1', email: 'moulavi@aiingo.com', exp: Math.floor(Date.now() / 1000) + 3600, imp: 1 })).toString('base64') + '.sig';
const CLIENTS = [
  { Id: 1, client_name: 'Moulavi Travels', authentik_email: 'moulavi@aiingo.com', active: 'Yes', team_emails: 'sara@x.com', CreatedAt: '2026-03-01T10:00:00Z', industry: 'travel' },
  { Id: 2, client_name: 'Vintage', authentik_email: 'vintage@aiingo.com', active: 'No' },
];

async function login(page) {
  const calls = [];
  const notes = { 1: { notes: '', tags: ['VIP'] } };
  let members = [{ email: 'sara@x.com', name: 'Sara', role: 'telecaller', status: 'active', invited_at: '2026-04-01T00:00:00Z', last_login_at: null }];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname, body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ path: p, body });
    if (p === '/admin/login') return route.fulfill({ json: { session_token: 'adm' } });
    if (p.includes('/tables/mxl33bg4wi70fqj/records')) return route.fulfill({ json: { list: CLIENTS, pageInfo: { isLastPage: true } } });
    if (p.includes('/tables/')) return route.fulfill({ json: { list: [] } });
    if (p === '/admin/clients/users/members') return route.fulfill({ json: { owner: { email: 'moulavi@aiingo.com', whatsapp: '+91 98' }, account: { name: 'Moulavi Travels' }, members, seats: { used: 1 + members.length, max: 5, plan: 'AI Pro' } } });
    if (p === '/admin/clients/users/logins') return route.fulfill({ json: { logins: { 'moulavi@aiingo.com': { exists: true, username: 'moulavi', active: true, date_joined: '2026-03-01T10:00:00Z', last_login: '2026-12-01T09:00:00Z' }, 'sara@x.com': { exists: true, username: 'sara', active: true } } } });
    if (p === '/admin/clients/users/audit') return route.fulfill({ json: { entries: [{ actor: 'leadvyne-admin', text: 'Created a login for sara@x.com', created_at: '2026-04-01T00:00:00Z' }] } });
    if (p === '/admin/clients/users/create') { members = [...members, { email: body.email, name: body.name, status: 'pending' }]; return route.fulfill({ json: { ok: true, email: body.email } }); }
    if (p === '/admin/clients/users/set-password') return route.fulfill({ json: { ok: true, email: body.email, password: 'GENERATED-PW-123' } });
    if (p === '/admin/clients/notes' && req.method() === 'GET') return route.fulfill({ json: { notes } });
    if (p === '/admin/clients/notes') {
      if (body.client_ids) body.client_ids.forEach(id => { const n = notes[id] = notes[id] || { notes: '', tags: [] }; n.tags = body.add_tag ? [...n.tags, body.add_tag] : n.tags.filter(t => t !== body.remove_tag); });
      else notes[body.client_id] = { notes: body.notes, tags: body.tags.map(t => t.trim()).filter(Boolean), updated_at: '2026-12-07T10:00:00Z' };
      return route.fulfill({ json: { ok: true, ...(notes[body.client_id] || {}) } });
    }
    if (p === '/admin/clients/lead-counts') return route.fulfill({ json: { counts: { 1: 12, 2: 0 } } });
    if (p === '/admin/clients/insights') return route.fulfill({ json: { leads: { total: 12, this_month: 4 }, messages: { this_month: 230, errors_this_month: 3 }, users: { total: 2, active_7d: 1, inactive: [{ email: 'sara@x.com', name: 'Sara', last_login_at: null }] }, onboarding: { done: 2, total: 4, steps: [{ key: 'whatsapp', label: 'WhatsApp connected', done: true }, { key: 'first_lead', label: 'First lead', done: true }, { key: 'team', label: 'Team invited', done: false }, { key: 'paid', label: 'Plan paid', done: false }] } } });
    if (p === '/admin/clients/impersonate') return route.fulfill({ json: { ok: true, session_token: IMP, client_name: 'Moulavi Travels', email: 'moulavi@aiingo.com' } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('admin_clients_view', 'cards')); // these tests start from the cards
  await page.locator('#f-token').fill('pass');
  await page.locator('#btn-connect').click();
  await page.locator('#nav-clients').click();
  await expect(page.locator('.client-card')).toHaveCount(2);
  return calls;
}

test('users modal shows sign-up details, creates a user with a role and a one-time password', async ({ page }) => {
  const calls = await login(page);
  await expect(page.locator('#card-1 [data-users]')).toContainText('2');
  await page.locator('#card-1 [data-users]').click();
  const body = page.locator('#users-modal-body');
  await expect(body).toContainText('moulavi@aiingo.com');
  await expect(body).toContainText('moulavi');
  await expect(body).toContainText('2 / 5 seats');
  await expect(body.locator('tr[data-row="sara@x.com"]')).toContainText('Telecaller');
  await expect(body).toContainText('Leadvyne admin');

  await page.locator('#au-new-toggle').click();
  await page.locator('#au-new-name').fill('Ravi');
  await page.locator('#au-new-email').fill('ravi@x.com');
  await page.locator('#au-new-role').selectOption('sales_manager');
  await expect(page.locator('#au-new-welcome')).toBeChecked();
  await page.locator('#au-new-save').click();
  await expect(page.locator('#au-secret')).toContainText('ravi@x.com');
  const pw = await page.locator('#au-secret-val').textContent();
  const create = calls.find(c => c.path === '/admin/clients/users/create');
  expect(create.body).toMatchObject({ client_id: 1, name: 'Ravi', email: 'ravi@x.com', password: pw, send_welcome: true });
  expect(calls.find(c => c.path === '/admin/clients/users/update').body).toEqual({ client_id: 1, email: 'ravi@x.com', role: 'sales_manager' });
  await expect(body.locator('tr[data-row="ravi@x.com"]')).toContainText('Invite pending');

  await body.locator('tr[data-row="sara@x.com"] [data-au="password"]').click();
  await page.locator('#ui-dlg-ok').click();
  await expect(page.locator('#au-secret-val')).toHaveText('GENERATED-PW-123');
  expect(calls.find(c => c.path === '/admin/clients/users/set-password').body).toEqual({ client_id: 1, email: 'sara@x.com', generate: true });
});

test('table view lists owner email, sign-up date and user count; remembered', async ({ page }) => {
  await login(page);
  await page.locator('#cl-view [data-view="table"]').click();
  await expect(page.locator('.au-clients-table tbody tr')).toHaveCount(2);
  await expect(page.locator('#row-1')).toContainText('moulavi@aiingo.com');
  await page.locator('#ct-cols-btn').click(); // Signed up is an optional column
  await page.locator('#ct-cols [data-col="signup"]').check();
  await expect(page.locator('#row-1')).toContainText('1 Mar 2026');
  await expect(page.locator('#row-1 [data-users]')).toContainText('2');
  await page.locator('#row-1 [data-users]').click();
  await expect(page.locator('#users-modal-body')).toContainText('Sara');
  expect(await page.evaluate(() => localStorage.getItem('admin_clients_view'))).toBe('table');
});

test('client window: setup checklist, activity, notes & tags; tags filter the list', async ({ page }) => {
  const calls = await login(page);
  await expect(page.locator('#card-1')).toContainText('#VIP');
  await expect(page.locator('#card-1 .au-setup')).toContainText('Setup 2/4');
  await page.locator('#card-1 [data-users]').click();
  const body = page.locator('#users-modal-body');
  await expect(body).toContainText('Setup checklist — 2/4 done');
  await expect(body).toContainText('230');
  await expect(body).toContainText('never signed in');
  await page.locator('#au-tags').fill('VIP, Renewal due');
  await page.locator('#au-notes').fill('Call Mr. Ali before renewal');
  await page.locator('#au-notes-save').click();
  await expect(page.locator('#card-1')).toContainText('#Renewal due');
  expect(calls.find(c => c.path === '/admin/clients/notes' && c.body).body).toMatchObject({ client_id: 1, notes: 'Call Mr. Ali before renewal' });
  await page.locator('#users-modal-close').click();
  await page.locator('#cl-tag').selectOption('Renewal due');
  await expect(page.locator('.client-card')).toHaveCount(1);
  await page.locator('#cl-tag').selectOption('');
  await page.locator('#cl-status').selectOption('onboarding');
  await expect(page.locator('.client-card')).toHaveCount(2);
});

test('table bulk actions: tag several clients and export the selection as CSV', async ({ page }) => {
  const calls = await login(page);
  await page.locator('#cl-view [data-view="table"]').click();
  await page.locator('#au-sel-all').check();
  await expect(page.locator('#au-bulk')).toContainText('2 selected');
  await page.locator('#au-bulk [data-bulk="tag"]').click();
  await page.locator('#ui-dlg-input').fill('Hot');
  await page.locator('#ui-dlg-ok').click();
  await expect(page.locator('#row-2')).toContainText('#Hot');
  expect(calls.find(c => c.path === '/admin/clients/notes' && c.body?.client_ids).body).toEqual({ client_ids: [1, 2], add_tag: 'Hot' });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#au-bulk [data-bulk="csv"]').click()]);
  const csv = await (await import('node:fs')).promises.readFile(await dl.path(), 'utf8');
  expect(csv).toContain('Owner email');
  expect(csv).toContain('moulavi@aiingo.com');
  expect(csv).toContain('VIP; Hot');
});

test('log in as client opens the dashboard in support view', async ({ page, context }) => {
  await login(page);
  const [popup] = await Promise.all([context.waitForEvent('page'), page.locator('#card-1 [data-users]').click().then(() => page.locator('[data-au="impersonate"]').click()).then(() => page.locator('#ui-dlg-ok').click())]);
  await popup.waitForURL(/dashboard\.html/);
  await expect.poll(() => popup.evaluate(() => JSON.parse(localStorage.getItem('lv_imp') || '{}').email)).toBe('moulavi@aiingo.com');
  await expect(popup.locator('#lv-imp-bar')).toContainText('Moulavi Travels');
});
