// The light app (m.html) offline (sw.js + lv-outbox.js): it opens with no connection and shows the
// saved leads, an edit made offline waits on the phone and is sent when the connection is back, and
// a call logged offline is merged into the lead's call log instead of overwriting it.
// Service workers need http(s), not file://, so this file serves frontend/ from a local server.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
let server, base;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, p === '/' ? 'm.html' : p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server?.close());

const LEADS = [
  { Id: 7, ClientId: '48', Name: 'Asha', Phone: '919800000000', Stage: 'new', LastMsgAt: new Date().toISOString(), CallLog: JSON.stringify([{ outcome: 'Answered', at: '2026-12-01T10:00:00.000Z', by: 'other@x.test' }]) },
  { Id: 8, ClientId: '48', Name: 'Binu', Phone: '919800000001', Stage: 'new', LastMsgAt: new Date().toISOString() },
];

// net.off: the API answers nothing, as with no connection (Playwright's stubs would still answer
// requests while the browser is offline).
const net = { off: false };
async function goOffline(context, off) { net.off = off; await context.setOffline(off); }
async function setup(context) {
  const patches = [];
  net.off = false;
  await context.route('https://leadvyne-api-proxy.leadvyne.workers.dev/**', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (net.off) return route.abort('internetdisconnected');
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'me@x.test', client: { authentik_email: 'me@x.test', client_name: 'Couplo' } } });
    if (url.pathname.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 0, unread: 0, needs: 0, unread_by_channel: {} } });
    if (url.pathname.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: [] } });
    const one = url.pathname.match(/\/records\/(\d+)$/);
    if (one && req.method() === 'GET') return route.fulfill({ json: LEADS.find((l) => l.Id === Number(one[1])) || {} });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) {
      if (req.method() === 'PATCH') { const b = JSON.parse(req.postData()); patches.push(b); Object.assign(LEADS.find((l) => l.Id === b.Id), b); return route.fulfill({ json: [{ Id: b.Id }] }); }
      return route.fulfill({ json: { list: LEADS, pageInfo: { isLastPage: true } } });
    }
    return route.fulfill({ json: {} });
  });
  await context.addInitScript(() => { localStorage.setItem('lv_cid', '48'); localStorage.setItem('lv_session', 'tok'); });
  return patches;
}

test.describe('light app offline', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'allow' });

  test('opens with no connection, edits wait on the phone and are sent when it is back', async ({ context, page }) => {
    const patches = await setup(context);
    await page.goto(base + '/m.html#leads');
    // First visit installs the service worker; the second load is served by it.
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await expect(page.locator('#leadList')).toContainText('Asha');

    // No connection: the app still opens, with the saved leads and an offline bar.
    await goOffline(context, true);
    await page.reload();
    await expect(page.locator('#leadList')).toContainText('Asha');
    await expect(page.locator('#netBar')).toContainText('Offline');
    // The Worker's answers come from this user's saved copy, marked as such.
    const me = await page.evaluate(async () => { const r = await fetch('https://leadvyne-api-proxy.leadvyne.workers.dev/session/me', { headers: { Authorization: 'Bearer tok' } }); return { email: (await r.json()).email, offline: r.headers.get('x-lv-offline') }; });
    expect(me).toEqual({ email: 'me@x.test', offline: '1' });
    // Another user's session gets nothing from it.
    const other = await page.evaluate(async () => { try { const r = await fetch('https://leadvyne-api-proxy.leadvyne.workers.dev/session/me', { headers: { Authorization: 'Bearer someone-else' } }); return r.status; } catch (e) { return 'network error'; } });
    expect(other).toBe('network error');

    // A follow-up set offline waits on the phone.
    // @ts-ignore
    await page.evaluate(() => setReminder(8, '2026-12-20T10:00'));
    await expect(page.locator('#netBar')).toContainText('1 change waiting');
    expect(patches).toHaveLength(0);
    // @ts-ignore
    expect(await page.evaluate(() => LVOutbox.count())).toBe(1);

    // Back online: sent once, nothing left waiting.
    await goOffline(context, false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => patches.filter((p) => p.Id === 8).length).toBe(1);
    expect(patches.find((p) => p.Id === 8).ReminderDate).toBe('2026-12-20T10:00');
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => LVOutbox.count())).toBe(0);
    await expect(page.locator('#netBar')).toBeHidden();
  });

  test('a call logged offline is added to the lead\'s call log when sent, not written over it', async ({ context, page }) => {
    const patches = await setup(context);
    await page.goto(base + '/m.html#leads');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await expect(page.locator('#leadList')).toContainText('Asha');
    // @ts-ignore
    await page.evaluate(() => LVOutbox.add({ worker: 'https://leadvyne-api-proxy.leadvyne.workers.dev', path: '/nocodb/api/v2/tables/x/records', method: 'PATCH', auth: 'Bearer tok',
      body: { Id: 7, CallLog: JSON.stringify([{ outcome: 'No Answer', at: '2026-12-09T09:00:00.000Z', by: 'me@x.test' }]) },
      appendCall: { outcome: 'No Answer', at: '2026-12-09T09:00:00.000Z', by: 'me@x.test' }, label: 'Call log' }));
    // @ts-ignore
    await page.evaluate(() => flushOutbox());
    await expect.poll(() => patches.filter((p) => p.Id === 7).length).toBe(1);
    const log = JSON.parse(patches.find((p) => p.Id === 7).CallLog);
    expect(log.map((c) => c.by)).toEqual(['me@x.test', 'other@x.test']);
    // Sending the same call again (a retry) doesn't add it twice.
    // @ts-ignore
    expect(JSON.parse(await page.evaluate(() => LVOutbox.mergeCall(JSON.stringify([{ at: '2026-12-09T09:00:00.000Z', by: 'me@x.test' }]), { at: '2026-12-09T09:00:00.000Z', by: 'me@x.test' })))).toHaveLength(1);
  });

  test('only lead edits are queued; a refused edit is dropped and reported, not retried forever', async ({ context, page }) => {
    await setup(context);
    await page.goto(base + '/m.html#leads');
    // @ts-ignore
    expect(await page.evaluate(() => [LVOutbox.queueable('/nocodb/api/v2/tables/x/records', 'PATCH'), LVOutbox.queueable('/wa/send', 'POST'), LVOutbox.queueable('/nocodb/api/v2/tables/x/records', 'DELETE')])).toEqual([true, false, false]);
    await context.route('https://leadvyne-api-proxy.leadvyne.workers.dev/nocodb/**', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 403, json: { error: 'no' } }) : route.fallback()));
    // @ts-ignore
    await page.evaluate(() => LVOutbox.add({ worker: 'https://leadvyne-api-proxy.leadvyne.workers.dev', path: '/nocodb/api/v2/tables/x/records', method: 'PATCH', auth: 'Bearer tok', body: { Id: 8, Stage: 'won' }, label: 'Stage' }));
    // @ts-ignore
    const r = await page.evaluate(() => LVOutbox.flush());
    expect(r.failed).toEqual([{ label: 'Stage', status: 403 }]);
    // @ts-ignore
    expect(await page.evaluate(() => LVOutbox.count())).toBe(0);
  });
});
