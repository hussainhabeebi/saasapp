// The desktop CRM (dashboard.html) offline (sw.js + lv-outbox.js): after one visit it opens with no
// connection, a lead edit made offline waits on the PC, shows on the lead, and is sent once when the
// connection is back; phones (m.html) never download the 2 MB dashboard.
// Service workers need http(s), so frontend/ is served from a local server, as offline-app.spec.js.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
let server, base;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'dashboard.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server?.close());

const net = { off: false };
async function goOffline(context, off) { net.off = off; await context.setOffline(off); }
async function setup(context, mode) {
  net.off = false;
  if (mode === 'silent') await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'onLine', { get: () => true, configurable: true });
    for (const t of ['online', 'offline']) window.addEventListener(t, (e) => e.stopImmediatePropagation(), true);
  });
  const patches = [];
  // Nothing leaves the machine: sign-in (Authentik), fonts and any other host are refused.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1|leadvyne-api-proxy\.leadvyne\.workers\.dev)/, (route) => route.abort());
  await context.route(WORKER + '/**', async (route) => {
    const req = route.request();
    if (net.off) return route.abort('internetdisconnected');
    if (req.method() === 'PATCH') { patches.push(JSON.parse(req.postData())); return route.fulfill({ json: [{ Id: 7 }] }); }
    return route.fulfill({ json: { list: [] } });
  });
  return patches;
}
const leadsUrl = () => `${WORKER}/nocodb/api/v2/tables/mvg6rcw0ia5qqrx/records`;

for (const mode of ['reported', 'silent']) test.describe(`desktop CRM offline (browser ${mode === 'silent' ? 'never reports' : 'reports'} offline)`, () => {
  test.use({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });

  test('opens with no connection after one visit, with the offline bar', async ({ context, page }) => {
    await setup(context, mode);
    await page.goto(base + '/dashboard.html');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload();   // now served through the service worker, which keeps the page and its files
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

    await goOffline(context, true);
    await page.reload();
    await expect(page.locator('#app')).toHaveCount(1);
    // @ts-ignore — any call to the Worker going unanswered shows the bar, even if the browser says "online"
    await page.evaluate(() => fetch(CONFIG.WORKER_BASE + '/session/me').catch(() => {}));
    await expect(page.locator('#_lvNetBar')).toContainText('Offline');
  });

  test('a lead edit made offline waits on the PC, shows on the lead, and is sent once back online', async ({ context, page }) => {
    const patches = await setup(context, mode);
    await page.goto(base + '/dashboard.html');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    // @ts-ignore
    await page.evaluate(() => { clientId = '48'; sessionToken = 'tok'; myEmail = 'me@x.test'; });

    await goOffline(context, true);
    // @ts-ignore
    const r = await page.evaluate((u) => ncPatch(u, { Id: 7, Stage: 'won' }), leadsUrl());
    expect(r).toEqual([{ Id: 7 }]);
    expect(patches).toHaveLength(0);
    // @ts-ignore
    expect(await page.evaluate(() => LVOutbox.count())).toBe(1);
    await expect(page.locator('#_lvNetBar')).toContainText('1 change waiting');
    await expect(page.locator('#_toast')).toContainText('Saved offline');
    // A list loaded meanwhile (offline: the saved copy, from before the edit) shows the edit.
    // @ts-ignore
    expect(await page.evaluate(() => _lvApplyPending([{ Id: 7, Stage: 'new' }])[0].Stage)).toBe('won');

    await goOffline(context, false);
    // @ts-ignore
    await page.evaluate(() => _lvFlush());
    await expect.poll(() => patches.length).toBe(1);
    expect(patches[0]).toEqual({ Id: 7, Stage: 'won' });
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => LVOutbox.count())).toBe(0);
    await expect(page.locator('#_lvNetBar')).toHaveCount(0);
  });
});

test('a phone (m.html) never downloads the desktop dashboard; a PC that opens it keeps it', async ({ context, page }) => {
  await setup(context, 'reported');
  await context.addInitScript(() => { localStorage.setItem('lv_cid', '48'); localStorage.setItem('lv_session', 'tok'); });
  await page.goto(base + '/m.html');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const shell = () => page.evaluate(async () => (await (await caches.open('lv-shell-v1')).keys()).map((r) => new URL(r.url).pathname));
  await expect.poll(shell).toContain('/m.html');
  expect(await shell()).not.toContain('/dashboard.html');
  await page.goto(base + '/dashboard.html?full=1');
  await expect.poll(shell).toContain('/dashboard.html');
});
