// The store, services, education and travel pages send the login with every module request
// (lv-auth-fetch.js). The Worker refuses those without one (cloudflare-worker/tenant-guard.js).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const login = (cid, tag = 'sig') => Buffer.from(JSON.stringify({ cid: String(cid), email: 'a@x.com', exp: 4e9 })).toString('base64') + '.' + tag;
const GUARDED = /^\/(ecom\/(client|products|categories|promotions|testimonials|wa-templates|shopify)|bs|attest|ta|edu)(\/|$)/;

async function open(page, file, query, saved) {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(), url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (req.method() !== 'OPTIONS') calls.push({ url, method: req.method(), path: new URL(url).pathname, auth: req.headers()['authorization'] || '' });
    if (url.startsWith(WORKER)) return route.fulfill({ json: { list: [], Id: 7 }, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } });
    return route.fulfill({ body: '' });
  });
  page.on('dialog', d => d.accept());
  if (saved) await page.addInitScript(s => { try { localStorage.setItem('lv_session', s); } catch (e) {} }, saved);
  await page.goto('file://' + path.join(dir, file) + query, { waitUntil: 'domcontentloaded' });
  return calls;
}
const guarded = calls => calls.filter(c => c.url.startsWith(WORKER) && GUARDED.test(c.path));

for (const [file, query] of [['ecom.html', '?client=7&embed=1'], ['education.html', '?client=7&embed=1'], ['business-services.html', '?client=7&embed=1']]) {
  test(`${file}: every module request carries the login`, async ({ page }) => {
    const calls = await open(page, file, query, login(7));
    await expect.poll(() => guarded(calls).length).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    expect(guarded(calls).filter(c => c.auth !== 'Bearer ' + login(7))).toEqual([]);
  });
}

for (const file of ['dashboard.html', 'chats.html', 'travel-agency.html']) {
  test(`${file}: loads the helper before its own scripts use it`, async ({ page }) => {
    const calls = await open(page, file, '?client=7&token=' + encodeURIComponent(login(7)), login(7));
    await page.waitForFunction(() => !!window.LVAuthFetch);
    await page.evaluate(w => fetch(w + '/ta/properties?client_id=7'), WORKER);
    expect(calls.find(c => c.path === '/ta/properties').auth).toBe('Bearer ' + login(7));
  });
}

test('saves keep their body and headers; a header already there is left alone', async ({ page }) => {
  const calls = await open(page, 'business-services.html', '?client=7', login(7));
  const seen = page.waitForRequest(r => r.method() === 'PATCH');
  await page.evaluate(w => { fetch(w + '/ecom/products', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"Id":1}' }); }, WORKER);
  const r = await seen;
  expect([r.postData(), r.headers()['content-type'], r.headers().authorization]).toEqual(['{"Id":1}', 'application/json', 'Bearer ' + login(7)]);
  await page.evaluate(w => fetch(w + '/ecom/products?own=1', { headers: { Authorization: 'Bearer mine' } }), WORKER);
  expect(calls.find(c => c.url.includes('own=1')).auth).toBe('Bearer mine');
});

test('the login never goes to another site or to the public store addresses', async ({ page }) => {
  const calls = await open(page, 'business-services.html', '?client=7', login(7));
  await page.evaluate(async w => { for (const u of ['https://evil.test/ecom/products', 'https://leadvyne-api-proxy.leadvyne.workers.dev.evil.test/ecom/products', w + '/ecom/public/products?client_id=7']) await fetch(u).catch(() => {}); }, WORKER);
  expect(calls.filter(c => c.url.includes('evil.test') || c.path.startsWith('/ecom/public/')).map(c => c.auth)).toEqual(['', '', '']);
});

test('a login saved for another account is not used when the page has its own', async ({ page }) => {
  const calls = await open(page, 'ecom.html', '?client=7&token=' + encodeURIComponent(login(7, 'own')), login(8));
  await expect.poll(() => guarded(calls).length).toBeGreaterThan(0);
  expect(guarded(calls).filter(c => c.auth !== 'Bearer ' + login(7, 'own'))).toEqual([]);
});

for (const file of ['store.html', 'order.html']) {
  test(`${file}: customers still open it without a login`, async ({ page }) => {
    const calls = await open(page, file, '?client=7&client_id=7&sku=B1');
    await expect.poll(() => calls.filter(c => c.path.startsWith('/ecom/public/')).length).toBeGreaterThan(0);
    expect(guarded(calls)).toEqual([]);
    expect(calls.filter(c => c.auth)).toEqual([]);
  });
}
