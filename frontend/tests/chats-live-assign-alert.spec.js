// Chats (chats.html onLiveEvent): a chat assigned to me or shared with me is alerted the moment the
// live event arrives — toast, plus a desktop notification when 🔔 is on — not after the row sync,
// and never twice. Events for someone else, or made by me, stay silent.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatsUrl = 'file://' + path.resolve(__dirname, '../chats.html') + '?client=48&token=t';
const ME = 'vinaya@couplo.test';

async function open(page) {
  await page.addInitScript(() => {
    localStorage.setItem('lv_chats_notify', '1');
    // @ts-ignore
    window.__notes = [];
    // @ts-ignore
    window.Notification = class { constructor(t, o) { window.__notes.push({ title: t, body: o?.body }); } static permission = 'granted'; static requestPermission() { return Promise.resolve('granted'); } };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: ME, client: { authentik_email: 'owner@couplo.test' } } });
    if (/\/records$/.test(url.pathname)) return route.fulfill({ json: { list: [] } });
    return route.abort();
  });
  await page.goto(chatsUrl, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#app')).toBeVisible();
}

test('assigned / shared to me: instant toast + desktop notification; others stay silent', async ({ page }) => {
  await open(page);
  // @ts-ignore
  await page.evaluate(() => onLiveEvent({ type: 'lead_shared', lead_id: 5, lead_name: 'Asha', to: 'Vinaya@couplo.test', by: 'reshma@couplo.test', by_name: 'Reshma' }));
  await expect(page.locator('#toast')).toHaveText('👥 Asha was shared with you by Reshma');
  // @ts-ignore
  expect(await page.evaluate(() => window.__notes)).toEqual([{ title: 'Shared with you', body: 'Asha · from Reshma' }]);

  // @ts-ignore
  await page.evaluate(() => onLiveEvent({ type: 'lead_reassigned', reason: 'manual', lead_id: 6, lead_name: 'Binu', to: 'vinaya@couplo.test', by: 'reshma@couplo.test', by_name: 'Reshma' }));
  await expect(page.locator('#toast')).toHaveText('👤 Binu was assigned to you by Reshma');
  // @ts-ignore
  expect((await page.evaluate(() => window.__notes)).at(-1)).toEqual({ title: 'Assigned to you', body: 'Binu · from Reshma' });

  // Someone else's, or my own change: nothing new.
  // @ts-ignore
  await page.evaluate(() => { onLiveEvent({ type: 'lead_shared', lead_id: 7, lead_name: 'X', to: 'other@couplo.test', by: 'vinaya@couplo.test' }); onLiveEvent({ type: 'lead_reassigned', lead_id: 8, lead_name: 'Y', to: 'vinaya@couplo.test', by: 'vinaya@couplo.test' }); });
  // @ts-ignore
  expect(await page.evaluate(() => window.__notes.length)).toBe(2);
  // @ts-ignore — the later row sync must not alert the same chat again
  expect(await page.evaluate(() => alertedMine.has('6'))).toBe(true);
});

test('the 🔔 toggle off (new messages) does not silence a chat assigned / shared to me', async ({ page }) => {
  await open(page);
  // @ts-ignore
  await page.evaluate(() => { notifyOn = false; window.__beeps = 0; const b = beep; beep = () => { window.__beeps++; }; });
  // @ts-ignore
  await page.evaluate(() => onLiveEvent({ type: 'lead_shared', lead_id: 9, lead_name: 'Chitra', to: 'vinaya@couplo.test', by: 'reshma@couplo.test', by_name: 'Reshma' }));
  // @ts-ignore
  expect(await page.evaluate(() => [window.__beeps, window.__notes.length])).toEqual([1, 1]);
  // @ts-ignore — a new message still follows the toggle
  await page.evaluate(() => notify('New message', 'hi', 9));
  // @ts-ignore
  expect(await page.evaluate(() => [window.__beeps, window.__notes.length])).toEqual([1, 1]);
});
