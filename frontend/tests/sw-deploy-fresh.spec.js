// Chats opens instantly from the copy on the device; after a deploy the new version downloads in the
// background and an idle Chats reloads itself into it (lv-update) — no second refresh by hand — while
// a reply being typed is never thrown away. The kept copy still opens it offline.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
let server, base, deploy = 1, ray = 0;
// What Cloudflare adds to every HTML answer: a bot-check script with that request's own id and time.
const cf = () => { ray++; return `<script>(function(){window.__CF$cv$params={r:'${ray.toString(16)}a1',t:'${Date.now()}'};var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';})();</script>`; };

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'dashboard.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    if (p === '/chats.html') return res.end(fs.readFileSync(file, 'utf8').replace('</body>', `<meta name="lv-deploy" content="${deploy}">${cf()}</body>`));
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server?.close());

test.use({ serviceWorkers: 'allow' });

test('after a deploy an idle Chats moves to the new version by itself; the kept copy still opens it offline', async ({ context, page }) => {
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
  await expect.poll(ver, { timeout: 8000 }).toBe('2');

  await context.setOffline(true);
  await page.reload();
  expect(await ver()).toBe('2');
});

test('the same deploy served again (with Cloudflare\'s per-request script) is not a new version: no reload, no loop', async ({ context, page }) => {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  deploy = 7;
  const url = base + '/chats.html?client=48&token=t&embed=1';
  await page.goto(url);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.reload();
  await page.waitForTimeout(1500);
  let loads = 0;
  page.on('load', () => loads++);
  await page.evaluate(() => { window.__same = 1; sessionStorage.removeItem('lv_upd_at'); });
  await page.reload();
  await page.evaluate(() => { window.__same = 1; });
  await page.waitForTimeout(3000);
  expect(loads).toBe(1); // the reload we asked for, nothing after it
  expect(await page.evaluate(() => window.__same)).toBe(1);
});
