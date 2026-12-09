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
const now = new Date().toISOString();
const CHAT_ROWS = [
  { lead_id: 7, name: 'Asha', phone: '919800000000', channel: 'whatsapp', status: 'open', unread_count: 1, last_message_at: now, last_message_preview: 'Message from chat 7', last_message_dir: 'in', conv_id: '70' },
  { lead_id: 8, name: 'Binu', phone: '919800000001', channel: 'whatsapp', status: 'open', unread_count: 0, last_message_at: now, last_message_preview: 'Message from chat 8', last_message_dir: 'in', conv_id: '80' },
];
let threads = [];
// mode 'silent': the browser never reports going offline (navigator.onLine stays true, no
// online/offline events) — as on a weak phone signal, and in some test browsers (CI). The app must
// notice from the answers it gets.
async function setup(context, mode = 'reported') {
  if (mode === 'silent') await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'onLine', { get: () => true, configurable: true });
    for (const t of ['online', 'offline']) window.addEventListener(t, (e) => e.stopImmediatePropagation(), true);
  });
  const patches = [];
  threads = [];
  net.off = false;
  await context.route('https://leadvyne-api-proxy.leadvyne.workers.dev/**', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (net.off) return route.abort('internetdisconnected');
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'me@x.test', client: { authentik_email: 'me@x.test', client_name: 'Couplo' } } });
    if (url.pathname.endsWith('/chats/v2/counts')) return route.fulfill({ json: { all: 2, unread: 1, needs: 1, mine: 0, unassigned: 2, pending: 0, snoozed: 0, resolved: 0, unread_by_channel: { whatsapp: 1, instagram: 0 }, by_category: {}, by_source: {} } });
    if (url.pathname.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'b1', team: [], labels: [], inboxes: [] } });
    if (url.pathname.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: CHAT_ROWS, cursor: null } });
    if (url.pathname.endsWith('/chats/v2/thread')) {
      const id = Number(url.searchParams.get('lead_id'));
      threads.push(id);
      return route.fulfill({ json: { messages: [{ id: 'm' + id, role: 'user', content: 'Message from chat ' + id, ts: CHAT_ROWS.find((r) => r.lead_id === id)?.last_message_at }], has_more: false } });
    }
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

for (const mode of ['reported', 'silent']) test.describe(`light app offline (browser ${mode === 'silent' ? 'never reports' : 'reports'} offline)`, () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'allow' });

  test('opens with no connection, edits wait on the phone and are sent when it is back', async ({ context, page }) => {
    const patches = await setup(context, mode);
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
    // A browser that never says "online": the next fresh answer (here a pull to refresh) does.
    // @ts-ignore
    await page.evaluate(() => loadLeads(true));
    await expect.poll(() => patches.filter((p) => p.Id === 8).length).toBe(1);
    expect(patches.find((p) => p.Id === 8).ReminderDate).toBe('2026-12-20T10:00');
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => LVOutbox.count())).toBe(0);
    await expect(page.locator('#netBar')).toBeHidden();
  });

  test('a call logged offline is added to the lead\'s call log when sent, not written over it', async ({ context, page }) => {
    const patches = await setup(context, mode);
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
    await setup(context, mode);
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

  test('Chats: the top chats are saved while online, so a chat never opened still opens offline', async ({ context, page }) => {
    await setup(context, mode);
    await page.goto(base + '/m.html');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.goto(base + '/m.html#chats');
    const chats = page.frameLocator('#chatsFrame');
    await expect(chats.locator('#list')).toContainText('Binu');
    // Both chats' newest messages were fetched in the background (nobody opened them).
    await expect.poll(() => [...new Set(threads)].sort()).toEqual([7, 8]);

    await goOffline(context, true);
    await page.goto(base + '/m.html#chats');
    await expect(chats.locator('#list')).toContainText('Binu');
    await chats.locator('#list').evaluate(() => window.openConversation(8));
    await expect(chats.locator('#thread')).toContainText('Message from chat 8');
  });

  test('Chats offline with nothing saved yet says so, instead of loading forever', async ({ context, page }) => {
    await setup(context, mode);
    await page.goto(base + '/chats.html?client=48&token=tok');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('lv_chats_')) localStorage.removeItem(k); });
    await goOffline(context, true);
    await page.evaluate(async () => { for (const k of await caches.keys()) if (k.startsWith('lv-data')) await caches.delete(k); });
    await page.reload();
    // Not "Session expired" (that's for a refused sign-in): it says it's offline…
    await expect(page.locator('body')).toContainText("You're offline");
    await expect(page.locator('body')).not.toContainText('Session expired');
    // …and opens by itself once the connection is back.
    await goOffline(context, false);   // 'online', or the next 5 s check, reloads Chats
    await expect(page.locator('#list')).toContainText('Binu', { timeout: 15000 });
  });

  test('Chats offline keeps the saved list on screen even when the server copies are gone', async ({ context, page }) => {
    await setup(context, mode);
    await page.goto(base + '/chats.html?client=48&token=tok');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await expect(page.locator('#list')).toContainText('Binu');
    await goOffline(context, true);
    await page.evaluate(async () => { for (const k of await caches.keys()) if (k.startsWith('lv-data')) await caches.delete(k); });
    await page.reload();
    await expect(page.locator('#list')).toContainText('Binu');
    await expect(page.locator('body')).not.toContainText('Session expired');
  });

  test('a refused sign-in (401) still says the session expired', async ({ context, page }) => {
    await setup(context, mode);
    await context.route('https://leadvyne-api-proxy.leadvyne.workers.dev/session/me', (route) => route.fulfill({ status: 401, json: { error: 'Invalid or expired session' } }));
    await page.goto(base + '/chats.html?client=48&token=bad');
    await expect(page.locator('body')).toContainText('Session expired');
  });
});
