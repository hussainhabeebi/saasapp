// After a deploy the PC pages (Chats, dashboard, store screens) show the new version on the very next
// load — the service worker asks the network first and keeps its copy only for when the network is
// down. (Cache-first used to keep the old Chats inside the new dashboard until a second refresh.)
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
let server, base, deploy = 1;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'dashboard.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    if (p === '/chats.html') return res.end(fs.readFileSync(file, 'utf8').replace('</body>', `<meta name="lv-deploy" content="${deploy}"></body>`));
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server?.close());

test.use({ serviceWorkers: 'allow' });

test('a deploy shows on the next load of Chats; the kept copy still opens it offline', async ({ context, page }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  deploy = 1;
  const url = base + '/chats.html?client=48&token=t&embed=1';
  const ver = () => page.locator('meta[name="lv-deploy"]').getAttribute('content');
  await page.goto(url);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  expect(await ver()).toBe('1');

  deploy = 2;
  await page.reload();
  expect(await ver()).toBe('2');

  await context.setOffline(true);
  await page.reload();
  expect(await ver()).toBe('2');
});
