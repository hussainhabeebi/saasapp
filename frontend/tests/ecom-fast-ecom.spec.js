// Ecom → Settings → ⚡ Fast Ecom card: shows Off / copying / On, and the owner can switch it on.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ecomUrl = 'file://' + path.resolve(__dirname, '../ecom.html') + '?client=7&token=tok';
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';

async function boot(page, initial) {
  const calls = [];
  let status = initial;
  await page.route('**/*', async (route) => {
    const req = route.request(); const url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.startsWith(WORKER)) {
      const p = new URL(url).pathname;
      if (p === '/ecom/fast-ecom') {
        calls.push({ method: req.method(), auth: req.headers()['authorization'], body: req.postData() });
        if (req.method() === 'POST') { status = { orders: { state: 'backfilling', rows: 3, backup_pending: 0, backup_failed: 0 } }; return route.fulfill({ json: { ok: true, state: 'backfilling', status } }); }
        return route.fulfill({ json: { ok: true, status } });
      }
      return route.fulfill({ json: { list: [] } });
    }
    return route.fulfill({ body: '' });
  });
  page.on('dialog', d => d.accept());
  await page.goto(ecomUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => showTab('settings'));
  return calls;
}

test('off: explains it and offers the switch; switching on sends the login and shows copying', async ({ page }) => {
  const calls = await boot(page, {});
  await expect(page.locator('#fastEcomStatus')).toContainText('Off');
  await page.locator('#fastEcomBtn').click();
  await expect(page.locator('#fastEcomStatus')).toContainText('Copying your orders');
  const post = calls.find(c => c.method === 'POST');
  expect(post.auth).toBe('Bearer tok');
  expect(JSON.parse(post.body)).toEqual({ client_id: '7' });
  await expect(page.locator('#fastEcomBtn')).toBeHidden();
});

test('on: shows the order count and backup state, no switch button', async ({ page }) => {
  await boot(page, { orders: { state: 'on', rows: 42, backup_pending: 2, backup_failed: 0 } });
  await expect(page.locator('#fastEcomStatus')).toContainText('42 orders');
  await expect(page.locator('#fastEcomStatus')).toContainText('2 change(s) waiting');
  await expect(page.locator('#fastEcomBtn')).toBeHidden();
});
