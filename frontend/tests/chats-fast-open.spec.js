// Chats opens from this device even when (1) the store / Trips screens' own copies have filled the
// browser's storage and (2) the server's bootstrap is slow (it asks Chatwoot for the inboxes).
// Before: the instant-open copies silently failed to save, so every open sat on "Opening Chats…".
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = p => 'file://' + path.resolve(__dirname, '..', p);
const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();
const conv = (id, name) => ({ lead_id: id, client_id: 48, channel: 'whatsapp', name, phone: '91980000000' + id, conv_id: String(500 + id), inbox_id: '9', status: 'open', handover: 'No', assignee_email: '',
  priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_read_at: minsAgo(9999), last_message_id: id, last_message_at: minsAgo(id),
  last_message_preview: `hello ${id}`, last_message_dir: 'in', last_sender: 'customer', last_customer_at: minsAgo(id), synced: 1, updated_at: minsAgo(60) });
const ROWS = [conv(1, 'Murshid'), conv(2, 'Asha')];
const BOOT = { version: 'b1', me: { email: 'o@x.test', staff: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] };

async function route(page, { slowBoot = false, slowList = false } = {}) {
  await page.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.protocol === 'file:') return r.continue();
    const p = url.pathname;
    if (p.endsWith('/session/me')) return r.fulfill({ json: { email: 'o@x.test', client: { authentik_email: 'o@x.test' } } });
    if (p.endsWith('/chats/v2/bootstrap')) return slowBoot ? undefined : r.fulfill({ json: BOOT });
    if (p.endsWith('/chats/v2/counts')) return r.fulfill({ json: { all: 2, unread: 0, unread_by_channel: { whatsapp: 0, instagram: 0 } } });
    if (p.endsWith('/chats/v2/list')) return slowList ? undefined : r.fulfill({ json: { rows: url.searchParams.get('updated_since') !== null ? [] : ROWS, cursor: null } });
    return r.fulfill({ json: {} });
  });
}
const open = page => page.goto(file('chats.html') + '?client=48&token=t&embed=1&skin=m', { waitUntil: 'domcontentloaded' });

test('a full browser storage no longer stops Chats keeping its instant-open copy', async ({ page }) => {
  await route(page);
  await open(page);
  await expect(page.locator('#list .contact')).toHaveCount(2);
  // The Trips screen's big copy fills the storage (as on a travel agency's phone).
  const full = await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('lv_chats_')) localStorage.removeItem(k);
    let i = 0;
    for (const size of [250000, 10000, 200, 10]) {
      const chunk = 'x'.repeat(size);
      try { for (let n = 0; n < 1000; n++) localStorage.setItem('ta_snapshot_v3_48_' + (i++), chunk); } catch (e) {}
    }
    try { localStorage.setItem('probe', 'x'.repeat(300)); localStorage.removeItem('probe'); return false; } catch (e) { return true; }
  });
  expect(full).toBe(true);
  await page.unroute('**/*');
  await route(page);
  await open(page);
  await expect(page.locator('#list .contact')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem('lv_chats_snap_48'))).toBe(true);
  // Next open: the list answers slowly — the kept copy is on screen at once.
  await page.unroute('**/*');
  await route(page, { slowList: true });
  await open(page);
  await expect(page.locator('#loading')).toBeHidden({ timeout: 3000 });
  await expect(page.locator('#list .contact')).toHaveCount(2);
});

test('with a kept bootstrap, Chats does not wait for the server bootstrap', async ({ page }) => {
  await route(page);
  await open(page);
  await expect(page.locator('#list .contact')).toHaveCount(2);
  await page.evaluate(() => localStorage.removeItem('lv_chats_snap_48'));   // no list copy: the network list is needed
  await page.unroute('**/*');
  await route(page, { slowBoot: true });
  await open(page);
  await expect(page.locator('#loading')).toBeHidden({ timeout: 3000 });
  await expect(page.locator('#list .contact .name')).toHaveText(['Murshid', 'Asha']);
});
