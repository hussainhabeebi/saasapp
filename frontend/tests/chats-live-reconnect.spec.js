// Chats live connection (chats.html wsCheck): a socket that died silently is replaced and the list
// synced; a healthy one is kept, also when a background tab's timers run late.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatsUrl = 'file://' + path.resolve(__dirname, '../chats.html') + '?client=48&token=t';

test('silent death reconnects; healthy, late or never-answering sockets are kept', async ({ page }) => {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'a@b.test', client: { authentik_email: 'a@b.test' } } });
    if (/\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [] } });
    return route.abort();
  });
  await page.goto(chatsUrl, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app')).toBeVisible();
  const out = await page.evaluate(() => {
    const r = {};
    let made = 0, syncs = 0;
    const fake = () => ({ readyState: 1, sent: [], send(x) { this.sent.push(x); }, close() { this.closed = true; } });
    // @ts-ignore
    connectWs = () => { made++; ws = fake(); wsSeen = Date.now(); };
    // @ts-ignore
    queueSync = () => { syncs++; };
    V2 = true;
    const t = Date.now();
    // Server that never answered a ping (older Worker): never reset.
    ws = fake(); wsSeen = t; wsPingAt = 0; wsPongs = false;
    wsCheck(t + 10000); r.pinged = ws.sent.length; wsCheck(t + 90000); r.oldServer = made;
    // Answered, next timer a minute late: pinged again, kept.
    wsPongs = true; wsSeen = t + 10050; wsCheck(t + 70000); r.late = made; r.pings = ws.sent.length;
    // That ping stays unanswered: replaced.
    const dead = ws; wsCheck(t + 80000); r.dead = made; r.closed = dead.closed === true;
    // No connection: the list refreshes.
    ws = null; syncs = 0; wsPollAt = 0; wsCheck(t + 90000); wsCheck(t + 95000); wsCheck(t + 100000); r.syncs = syncs;
    rowsUpdatedAt = '2026-12-23T10:00:30.000Z'; r.since = syncSince();
    return r;
  });
  expect(out).toEqual({ pinged: 1, oldServer: 0, late: 0, pings: 2, dead: 1, closed: true, syncs: 2, since: '2026-12-23T10:00:20.000Z' });
});
