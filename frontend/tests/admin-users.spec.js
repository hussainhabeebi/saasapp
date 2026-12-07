// Admin → Clients → 👥 Users: list a client's users with sign-up / login details, create one with a
// role and a generated password shown once, reset a password, and the Cards ⇄ Table view.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminUrl = 'file://' + path.resolve(__dirname, '../admin.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const CLIENTS = [
  { Id: 1, client_name: 'Moulavi Travels', authentik_email: 'moulavi@aiingo.com', active: 'Yes', team_emails: 'sara@x.com', CreatedAt: '2026-03-01T10:00:00Z', industry: 'travel' },
  { Id: 2, client_name: 'Vintage', authentik_email: 'vintage@aiingo.com', active: 'No' },
];

async function login(page) {
  const calls = [];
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
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.removeItem('admin_clients_view'));
  await page.locator('#f-token').fill('pass');
  await page.locator('#btn-connect').click();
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
  await page.locator('#au-new-save').click();
  await expect(page.locator('#au-secret')).toContainText('ravi@x.com');
  const pw = await page.locator('#au-secret-val').textContent();
  const create = calls.find(c => c.path === '/admin/clients/users/create');
  expect(create.body).toMatchObject({ client_id: 1, name: 'Ravi', email: 'ravi@x.com', password: pw });
  expect(calls.find(c => c.path === '/admin/clients/users/update').body).toEqual({ client_id: 1, email: 'ravi@x.com', role: 'sales_manager' });
  await expect(body.locator('tr[data-row="ravi@x.com"]')).toContainText('Invite pending');

  page.once('dialog', d => d.accept(''));
  await body.locator('tr[data-row="sara@x.com"] [data-au="password"]').click();
  await expect(page.locator('#au-secret-val')).toHaveText('GENERATED-PW-123');
  expect(calls.find(c => c.path === '/admin/clients/users/set-password').body).toEqual({ client_id: 1, email: 'sara@x.com', generate: true });
});

test('table view lists owner email, sign-up date and user count; remembered', async ({ page }) => {
  await login(page);
  await page.locator('#cl-view [data-view="table"]').click();
  await expect(page.locator('.au-clients-table tbody tr')).toHaveCount(2);
  await expect(page.locator('#row-1')).toContainText('moulavi@aiingo.com');
  await expect(page.locator('#row-1')).toContainText('1 Mar 2026');
  await expect(page.locator('#row-1 [data-users]')).toContainText('2');
  await page.locator('#row-1 [data-users]').click();
  await expect(page.locator('#users-modal-body')).toContainText('Sara');
  expect(await page.evaluate(() => localStorage.getItem('admin_clients_view'))).toBe('table');
});
