// "A new version of Leadvyne is available" shows only on the page that actually changed: a Chats
// deploy reloads Chats but never pops the dashboard's banner (it used to, on every page, again and
// again); a dashboard deploy shows it on the dashboard; "Later" keeps it away for that visit.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
let server, base;
const deploy = { chats: 1, dash: 1 };

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'dashboard.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    const v = p === '/chats.html' ? deploy.chats : p === '/dashboard.html' ? deploy.dash : null;
    if (v !== null) return res.end(fs.readFileSync(file, 'utf8').replace('</body>', `<meta name="lv-deploy" content="${v}"></body>`));
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server?.close());

test.use({ serviceWorkers: 'allow' });

test('the update banner shows only on the page that changed, and "Later" holds for the visit', async ({ context, page }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const banner = page.locator('#_updateBanner');
  await page.goto(base + '/dashboard.html');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  // Chats is deployed and opened in another tab: Chats moves to it, the dashboard stays quiet.
  const chats = await context.newPage();
  const chatsVer = () => chats.locator('meta[name="lv-deploy"]').getAttribute('content');
  await chats.goto(base + '/chats.html?client=48&token=t&embed=1');
  await expect.poll(() => chats.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  deploy.chats = 2;
  await chats.reload();
  await expect.poll(chatsVer, { timeout: 8000 }).toBe('2');
  await page.waitForTimeout(1000);
  await expect(banner).toHaveCount(0);

  // The dashboard itself is deployed: its banner shows; "Later" keeps it away for this visit.
  deploy.dash = 2;
  await page.reload();
  await expect(banner).toBeVisible({ timeout: 8000 });
  await page.locator('#_updateDismiss').click();
  await expect(banner).toHaveCount(0);
  await page.evaluate(() => showUpdateBanner());
  await expect(banner).toHaveCount(0);
});
