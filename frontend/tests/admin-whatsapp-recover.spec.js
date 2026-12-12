// Admin → client card → 💬 Recover WhatsApp: lists numbers customers shared with Onshope, filters to
// the orphaned ones, and connects one to the client (POST /admin/whatsapp/recover).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminUrl = 'file://' + path.resolve(__dirname, '../admin.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const CLIENTS = [
  { Id: 1, client_name: 'Sky Safari', authentik_email: 'sky@x.com', active: 'Yes' },
  { Id: 2, client_name: 'Other Co', authentik_email: 'o@x.com', active: 'Yes' },
];
const ACCOUNTS = [
  { waba_id: 'W1', name: 'SKY SAFARI TRAVEL SOLUTIONS KSA', owner_business: 'SKY SAFARI TRAVEL SOLUTIONS', connected_to: null, error: '',
    numbers: [{ phone_number_id: 'P1', display_phone: '+966 50 000 0001', verified_name: 'Sky Safari', status: 'PENDING', connected_to: null }] },
  { waba_id: 'W2', name: 'Other', owner_business: 'Other Co', connected_to: { client_id: 2, client_name: 'Other Co' }, error: '',
    numbers: [{ phone_number_id: 'P2', display_phone: '+971 50 000 0002', connected_to: { client_id: 2, client_name: 'Other Co' } }] },
];

async function login(page, { listError = false } = {}) {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const p = new URL(url).pathname, body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ path: p, body });
    if (p === '/admin/login') return route.fulfill({ json: { session_token: 'adm' } });
    if (p.includes('/tables/mxl33bg4wi70fqj/records')) return route.fulfill({ json: { list: CLIENTS, pageInfo: { isLastPage: true } } });
    if (p.includes('/tables/')) return route.fulfill({ json: { list: [] } });
    if (p === '/admin/whatsapp/shared-accounts') {
      const id = new URL(url).searchParams.get('waba_id');
      if (id) return route.fulfill({ json: { ok: true, accounts: ACCOUNTS.filter(a => a.waba_id === id) } });
      if (listError) return route.fulfill({ status: 502, json: { error: 'Meta: could not list shared WhatsApp accounts — (#200) Requires business_management permission to manage the object', needs_business_management: true } });
      return route.fulfill({ json: { ok: true, accounts: ACCOUNTS } });
    }
    if (p === '/admin/whatsapp/fix-delivery') return route.fulfill({ json: { ok: true, results: [{ inbox_id: '77', name: 'WhatsApp - +966 53 765 8988', ok: true, phone: '+966537658988', phone_fixed: true, webhook: 'https://app.aiingo.com/webhooks/whatsapp/+966537658988' }] } });
    if (p === '/admin/whatsapp/recover') return route.fulfill({ json: { ok: true, chatwoot_inbox_id: '501', display_phone: '+966 50 000 0001', system_user_assigned: true } });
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

test('shows orphaned numbers and recovers one into the client', async ({ page }) => {
  const calls = await login(page);
  await page.locator('#card-1 [data-warec]').click();
  await expect(page.locator('#warec-modal-title')).toContainText('Sky Safari');
  const body = page.locator('#warec-body');
  await expect(body).toContainText('+966 50 000 0001');
  await expect(body).toContainText('Not connected');
  await expect(body).not.toContainText('+971 50 000 0002');
  await page.locator('#warec-orphans').uncheck();
  await expect(body).toContainText('Connected to Other Co');
  await page.locator('[data-warec-go="W1|P1"]').click();
  await expect(page.locator('#ui-dlg-msg')).toContainText('to Sky Safari?');
  await page.locator('#ui-dlg-ok').click();
  await expect.poll(() => calls.find(c => c.path === '/admin/whatsapp/recover')?.body).toEqual({ client_id: 1, waba_id: 'W1', phone_number_id: 'P1' });
  await expect(page.locator('#ui-dlg-msg')).toContainText('inbox #501');
  await page.locator('#ui-dlg-ok').click();
  await expect(body).toContainText('This client');
});

test('filter narrows by phone digits or business name', async ({ page }) => {
  await login(page);
  await page.locator('#card-1 [data-warec]').click();
  await page.locator('#warec-orphans').uncheck();
  await page.locator('#warec-search').fill('971500');
  await expect(page.locator('#warec-body')).toContainText('+971 50 000 0002');
  await expect(page.locator('#warec-body')).not.toContainText('+966');
  await page.locator('#warec-search').fill('sky safari');
  await expect(page.locator('#warec-body')).toContainText('+966 50 000 0001');
  await expect(page.locator('#warec-body')).not.toContainText('+971');
});

test('without business_management the list fails but one account can be looked up by WABA ID', async ({ page }) => {
  await login(page, { listError: true });
  await page.locator('#card-1 [data-warec]').click();
  const body = page.locator('#warec-body');
  await expect(body).toContainText('business_management');
  await page.locator('#warec-waba').fill('W1');
  await page.locator('#warec-waba-go').click();
  await expect(body).toContainText('+966 50 000 0001');
  await expect(page.locator('[data-warec-go="W1|P1"]')).toBeVisible();
});

test('Fix incoming messages runs for this client and shows what changed', async ({ page }) => {
  const calls = await login(page);
  await page.locator('#card-1 [data-warec]').click();
  await page.locator('#warec-fix').click();
  await expect(page.locator('#warec-fix-result')).toContainText('number set to +966537658988');
  await expect(page.locator('#warec-fix-result')).toContainText('webhooks/whatsapp/+966537658988');
  expect(calls.find(c => c.path === '/admin/whatsapp/fix-delivery').body).toEqual({ client_id: 1 });
});
