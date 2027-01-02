// Catalogue (travel-agency.html) when the database server has a bad moment: a brief 503 is retried,
// one list failing no longer blanks the whole page, Leads failing leaves the module usable, and a
// list the Worker answered from its saved D1 copy (x-nc-copy) is called out.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const TA = tab => 'file://' + path.resolve(__dirname, '../travel-agency.html') + `?client=7&token=boss@x.com&tab=${tab}`;
const ids = { packages: 'tp', bookings: 'tb', cases: 'tc', itineraries: 'ti', umrah_groups: 'tu', visas: 'tv' };
const PKGS = [{ Id: 11, name: 'Malaysia Delight', destination: 'Kuala Lumpur', nights: 4, sell_price: 42000, region: 'international', currency: 'INR' }];

// fail(url, n) → a status to answer with instead of the normal reply (n = how many times this URL was asked).
async function backend(page, { fail = () => null, copyAt = null, metaCopy = false } = {}) {
  const client = { Id: 7, client_name: 'Sky Travels', ta_enabled: 'Yes', ta_table_ids: JSON.stringify(ids), authentik_email: 'boss@x.com' };
  const seen = {};
  await page.route('**/*', async route => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (!url.startsWith(WORKER)) return route.abort();
    const u = new URL(url);
    const key = u.pathname;
    seen[key] = (seen[key] || 0) + 1;
    const status = fail(key, seen[key]);
    if (status) return route.fulfill({ status, contentType: 'text/html', body: '<html>Service Unavailable</html>' });
    if (u.pathname.startsWith('/umrah-ops/') || u.pathname.startsWith('/packages-pro/')) return route.fulfill({ json: { available: true, enabled: false } });
    if (u.pathname.endsWith('/records/7')) return route.fulfill({ json: client });
    if (u.pathname.includes('/meta/')) return metaCopy ? route.fulfill({ json: { columns: [] }, headers: { 'x-nc-copy': '2026-12-25T08:00:00Z', 'Access-Control-Expose-Headers': 'x-nc-copy', 'Access-Control-Allow-Origin': '*' } }) : route.fulfill({ status: 404, json: { msg: 'Not found' } });
    if (u.pathname.includes('/tables/tp/records')) {
      // copyAt: a saved_at string (every answer is a copy) or a function of n (null = live answer).
      const at = typeof copyAt === 'function' ? copyAt(seen[key]) : copyAt;
      return route.fulfill({ json: { list: PKGS }, headers: at ? { 'x-nc-copy': at, 'Access-Control-Expose-Headers': 'x-nc-copy', 'Access-Control-Allow-Origin': '*' } : {} });
    }
    return route.fulfill({ json: { list: [] } });
  });
  return { seen };
}

test('a brief 503 on a list is retried and the page loads normally', async ({ page }) => {
  const { seen } = await backend(page, { fail: (p, n) => p.includes('/tables/tp/records') && n === 1 ? 503 : null });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#agencyContent')).toContainText('Malaysia Delight');
  await expect(page.locator('#taLoadBanner')).toBeHidden();
  expect(seen['/nocodb/api/v2/tables/tp/records']).toBe(2);
});

test('one list that keeps failing is named in a notice; the rest of Catalogue still shows', async ({ page }) => {
  await backend(page, { fail: p => p.includes('/tables/tv/records') ? 503 : null });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#agencyContent')).toContainText('Malaysia Delight');
  await expect(page.locator('#taLoadBanner')).toContainText("Couldn't refresh Visas");
  await expect(page.locator('body')).not.toContainText('Failed to load');
});

test('Leads failing to load does not blank Catalogue', async ({ page }) => {
  await backend(page, { fail: p => p.includes('/tables/mvg6rcw0ia5qqrx/records') ? 503 : null });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#agencyContent')).toContainText('Malaysia Delight');
  await expect(page.locator('#taLoadBanner')).toContainText("Leads couldn't be loaded");
});

test('a list answered from the saved D1 copy says so', async ({ page }) => {
  await backend(page, { copyAt: '2026-12-01T10:00:00.000Z' });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#agencyContent')).toContainText('Malaysia Delight');
  await expect(page.locator('#taLoadBanner')).toContainText("database server isn't answering");
  // The outage time, not the copy's own (possibly day-old) saved_at.
  await expect(page.locator('#taLoadBanner')).not.toContainText('2026');
  await expect(page.locator('#taLoadBanner')).toContainText('clears by itself');
});

test('the saved-copy notice clears by itself once the database answers again', async ({ page }) => {
  await page.addInitScript(() => { window.__taNcRecheckMs = 500; });
  const { seen } = await backend(page, { copyAt: n => (n === 1 ? '2026-12-01T10:00:00.000Z' : null) });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taLoadBanner')).toContainText("database server isn't answering");
  await expect(page.locator('#taLoadBanner')).toBeHidden({ timeout: 10000 });
  await expect(page.locator('#agencyContent')).toContainText('Malaysia Delight');
  expect(seen['/nocodb/api/v2/tables/tp/records']).toBeGreaterThanOrEqual(2);
});

test('the notice stays while the database keeps answering from the saved copy', async ({ page }) => {
  await page.addInitScript(() => { window.__taNcRecheckMs = 300; });
  const { seen } = await backend(page, { copyAt: '2026-12-01T10:00:00.000Z' });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#taLoadBanner')).toContainText("database server isn't answering");
  await expect.poll(() => seen['/nocodb/api/v2/tables/tp/records'], { timeout: 10000 }).toBeGreaterThanOrEqual(3);
  await expect(page.locator('#taLoadBanner')).toContainText("database server isn't answering");
});

test('nothing at all loading shows a clear message with Try again', async ({ page }) => {
  await backend(page, { fail: p => p.startsWith('/nocodb/') ? 503 : null });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app')).toContainText("isn't answering right now (HTTP 503)", { timeout: 15000 });
  await expect(page.locator('#app button', { hasText: 'Try again' })).toBeVisible();
});

test('NocoDB down but every list live from D1: table layouts from a saved copy raise no "database isn\'t answering" notice', async ({ page }) => {
  await backend(page, { metaCopy: true });
  await page.goto(TA('packages'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#agencyContent')).toContainText('Malaysia Delight');
  await page.waitForTimeout(500);
  await expect(page.locator('#taLoadBanner')).toBeHidden();
});

test('group fares: a blank seats box is saved as "not set", never 0; a 0 is flagged', async ({ page }) => {
  await backend(page);
  await page.goto(TA('groupfares'));
  await expect(page.locator('#groupFareList')).toBeVisible();
  const saved = await page.evaluate(async () => {
    let sent; window.taCreate = async (k, v) => { sent = v; }; window.taEnsureColumns = async () => {};
    openGroupFareModal();
    document.getElementById('gfSector').value = 'CCJ-DXB';
    await saveGroupFare();
    return { sent: sent?.available_seats, labels: [null, 0, 9].map(n => taFareSeats({ available_seats: n, status: 'available' }).replace(/<[^>]+>/g, '')) };
  });
  expect(saved).toEqual({ sent: null, labels: ['seats not set', '⚠ 0 seats — hidden from customers', '9 seats'] });
});
