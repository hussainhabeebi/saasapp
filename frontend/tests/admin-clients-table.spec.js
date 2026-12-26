// Admin → Clients, table view (the default): sortable columns, column chooser, density, paging,
// shift-click range selection, keyboard moves, the row menu and opening a client from its row.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminUrl = 'file://' + path.resolve(__dirname, '../admin.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const ago = d => new Date(Date.now() - d * 864e5).toISOString();
const CLIENTS = Array.from({ length: 30 }, (_, i) => ({
  Id: i + 1, client_name: `Client ${String(i + 1).padStart(2, '0')}`, authentik_email: `c${i + 1}@x.com`,
  active: i === 4 ? 'No' : 'Yes', last_seen: ago(i), CreatedAt: ago(100 + i),
  integration_health_status: i === 2 ? 'fail' : 'ok', wa_phone_id: String(i + 1),
}));
const BILLING = { summary: { mrr: { INR: 300000 } }, gateways: {}, razorpay_plans: [], clients: [
  { Id: 7, client_name: 'Client 07', plan_name: 'AI Pro', plan_status: 'active', mrr: 200000, currency: 'INR', provider: 'razorpay' },
  { Id: 3, client_name: 'Client 03', plan_name: 'AI Starter', plan_status: 'past_due', mrr: 100000, currency: 'INR', provider: 'stripe' },
] };

async function open(page) {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname;
    calls.push({ path: p, method: req.method(), body: req.postData() ? JSON.parse(req.postData()) : null });
    if (p === '/admin/login') return route.fulfill({ json: { session_token: 'adm', admin: { email: 'o@x.com', name: 'O', role: 'owner' } } });
    if (p === '/admin/me') return route.fulfill({ json: { admin: { email: 'o@x.com', name: 'O', role: 'owner' } } });
    if (p.includes('/tables/mxl33bg4wi70fqj/records')) return route.fulfill({ json: { list: CLIENTS, pageInfo: { isLastPage: true } } });
    if (p.includes('/tables/')) return route.fulfill({ json: { list: [] } });
    if (p === '/admin/billing/overview') return route.fulfill({ json: BILLING });
    if (p === '/admin/clients/lead-counts') return route.fulfill({ json: { counts: Object.fromEntries(CLIENTS.map(c => [c.Id, c.Id * 10])) } });
    if (p === '/admin/clients/notes' && req.method() === 'GET') return route.fulfill({ json: { notes: {} } });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(adminUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('lv_admin_tsize', '25'));
  await page.fill('#f-token', 'pass');
  await page.click('#btn-connect');
  await page.click('#nav-clients');
  await expect(page.locator('.ct-table tbody tr')).toHaveCount(25);
  return calls;
}
const firstRowName = page => page.locator('.ct-table tbody tr').first().locator('.ct-link');

test('the table is the default view, pages 25 rows and shows plan, MRR and health', async ({ page }) => {
  await open(page);
  await expect(page.locator('.ct-foot')).toContainText('1–25 of 30');
  await expect(page.locator('#row-3')).toContainText('AI Starter');
  await expect(page.locator('#row-3')).toContainText('past due');
  await expect(page.locator('#row-3')).toContainText('Failing');
  await expect(page.locator('#row-3')).toHaveClass(/flag-bad/);
  await expect(page.locator('#row-7')).toContainText('₹2,000');
  await page.click('#ct-next');
  await expect(page.locator('.ct-table tbody tr')).toHaveCount(5);
  await expect(page.locator('.ct-foot')).toContainText('26–30 of 30');
});

test('column headers sort (high first for money), flip, clear, and the choice is remembered', async ({ page }) => {
  await open(page);
  await page.click('[data-sort="mrr"]');
  await expect(firstRowName(page)).toHaveText('Client 07');
  await expect(page.locator('th[aria-sort="descending"]')).toContainText('MRR');
  await page.click('[data-sort="mrr"]');
  await expect(page.locator('th[aria-sort="ascending"]')).toContainText('MRR');
  await page.click('[data-sort="client"]');
  await page.click('[data-sort="client"]');
  await expect(firstRowName(page)).toHaveText('Client 30');
  expect(await page.evaluate(() => localStorage.getItem('lv_admin_tsort'))).toBe('{"key":"client","dir":"desc"}');
  await page.click('#ct-unsort');
  await expect(firstRowName(page)).toHaveText('Client 01');
});

test('columns can be hidden and shown; density switches to compact', async ({ page }) => {
  await open(page);
  await expect(page.locator('.ct-table thead')).toContainText('Leads');
  await page.click('#ct-cols-btn');
  await page.evaluate(() => renderClientsView()); // late data re-renders the table; the chooser stays open
  await page.locator('#ct-cols [data-col="leads"]').uncheck();
  await expect(page.locator('.ct-table thead')).not.toContainText('Leads');
  await page.locator('#ct-cols [data-col="signup"]').check();
  await expect(page.locator('.ct-table thead')).toContainText('Signed up');
  await page.click('[data-density="compact"]');
  await expect(page.locator('.ct-card')).toHaveClass(/compact/);
});

test('shift-click selects a range and the bulk bar appears', async ({ page }) => {
  await open(page);
  await page.locator('#row-2 [data-sel]').click();
  await page.locator('#row-6 [data-sel]').click({ modifiers: ['Shift'] });
  await expect(page.locator('#au-bulk')).toContainText('5 selected');
  await expect(page.locator('.ct-table tbody tr.sel')).toHaveCount(5);
  await page.locator('#au-bulk [data-bulk="clear"]').click();
  await expect(page.locator('#au-bulk')).toHaveCount(0);
});

test('clicking a row opens the client; arrow keys move and Enter opens', async ({ page }) => {
  await open(page);
  await page.locator('#row-4 td').nth(3).click();
  await expect(page).toHaveURL(/#\/client\/4$/);
  await page.click('#nav-clients');
  await expect(page.locator('#row-1')).toBeVisible();
  await page.locator('#row-1').focus();
  await expect(page.locator('#row-1')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#row-2')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#row-3')).toBeFocused();
  await page.keyboard.press('x');
  await expect(page.locator('#au-bulk')).toContainText('1 selected');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/client\/3$/);
});

test('the row menu suspends a client after confirming', async ({ page }) => {
  const calls = await open(page);
  await page.locator('#row-2').hover();
  await page.locator('#row-2 [data-menu]').click();
  await expect(page.locator('#ct-menu')).toContainText('Delete client');
  await page.locator('#ct-menu [data-mi="status"]').click();
  if (await page.locator('#ui-dlg-ok').isVisible()) await page.locator('#ui-dlg-ok').click();
  await expect.poll(() => calls.some(c => c.method === 'PATCH' && c.body?.Id == 2 && c.body?.active === 'No')).toBe(true);
  await expect(page.locator('#row-2')).toContainText('Suspended');
});
