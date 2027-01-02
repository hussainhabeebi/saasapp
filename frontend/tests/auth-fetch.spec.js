// 🔒 The Worker refuses /ecom, /edu, /bs, /attest and /ta calls without the login
// (cloudflare-worker/tenant-guard.js), so each page must send it — and only to the Worker.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const GATED = /^\/(edu|bs|attest)\/|^\/ta\/properties|^\/ecom\/(client|products|categories|promotions|testimonials|wa-templates)/;

async function open(page, file, query = 'client=7&token=tok') {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.startsWith(WORKER)) { calls.push({ path: new URL(url).pathname, method: req.method(), auth: req.headers()['authorization'], type: req.headers()['content-type'] }); return route.fulfill({ json: { list: [] } }); }
    calls.push({ path: url, auth: req.headers()['authorization'] });
    return route.fulfill({ body: '' });
  });
  await page.goto('file://' + path.resolve(dir, '..', file) + '?' + query, { waitUntil: 'domcontentloaded' });
  return calls;
}

for (const file of ['ecom.html', 'education.html', 'business-services.html', 'travel-agency.html']) {
  test(`${file}: every locked call carries the login`, async ({ page }) => {
    const calls = await open(page, file);
    // Agency asks for its resorts only once the account has loaded: ask the same way it does.
    if (file === 'travel-agency.html') await page.evaluate(() => TA_SOURCES.properties.get().then(() => TA_SOURCES.attest.get()));
    await expect.poll(() => calls.filter(c => GATED.test(c.path)).length).toBeGreaterThan(0);
    expect(calls.filter(c => GATED.test(c.path) && c.auth !== 'Bearer tok')).toEqual([]);
  });
}

test('saves keep their own headers; public routes and other sites never get the login', async ({ page }) => {
  const calls = await open(page, 'education.html');
  calls.length = 0;
  await page.evaluate(async (W) => {
    await fetch(W + '/edu/save-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await fetch(W + '/edu/own-header', { headers: { Authorization: 'Bearer own' } });
    await fetch(W + '/ecom/public/catalog');
    await fetch('https://elsewhere.test/edu/client').catch(() => {});
    await fetch(W + '.evil.test/edu/client').catch(() => {});
  }, WORKER);
  const by = p => calls.find(c => c.path.endsWith(p));
  expect(by('/edu/save-test')).toMatchObject({ auth: 'Bearer tok', type: 'application/json' });
  expect(calls.find(c => c.path === '/edu/own-header').auth).toBe('Bearer own');
  expect(by('/ecom/public/catalog').auth).toBeUndefined();
  expect(calls.filter(c => /elsewhere|evil/.test(c.path)).every(c => !c.auth)).toBe(true);
});

test('inside the dashboard (no token in the address) the saved login is used', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('lv_session', 'saved'));
  const calls = await open(page, 'business-services.html', 'client=7&embed=1');
  await expect.poll(() => calls.find(c => c.path === '/bs/client')?.auth).toBe('Bearer saved');
});
