// Phones: every page opened from the light app (m.html) is a page of that app — same bars, back to
// where you were, and one Leads list.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mUrl = 'file://' + path.resolve(__dirname, '../m.html');
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const LEADS = [
  { Id: 11, ClientId: '48', Name: '', Phone: '919800000001', Owner: '', Stage: 'new', Score: 'Cold', Date: null, CreatedAt: iso(400 * 86400e3), CallLog: '' },
  { Id: 12, ClientId: '48', Name: 'Asha', Phone: '919800000002', Owner: 'riya@x.test', Stage: 'new', Score: 'Cold', Date: iso(3600e3), CallLog: '' },
  { Id: 13, ClientId: '48', Name: 'Binu', Phone: '919800000003', Owner: '', Stage: 'new', Score: 'Cold', Date: iso(3 * 3600e3), CallLog: '' },
  { Id: 14, ClientId: '48', Name: 'Called', Phone: '919800000004', Owner: '', Stage: 'new', Score: 'Hot', Date: iso(60e3), CallLog: JSON.stringify([{ by: 'riya@x.test', outcome: 'Answered', at: iso(30e3) }]) },
];
const client = { client_id: '48', authentik_email: 'owner@x.test', client_name: 'Couplo', industry: 'general', team_emails: 'riya@x.test,arun@x.test', lead_routing: '{}' };

async function open(page, email = 'riya@x.test') {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email, client_id: '48', client, session_token: 't' } });
    if (url.pathname.endsWith('/chats/v2/counts')) return route.fulfill({ json: { unread: 0, needs: 0, mine: 0, unassigned: 0 } });
    if (url.pathname.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: [] } });
    if (/\/tables\/mvg6rcw0ia5qqrx\/records$/.test(url.pathname) && route.request().method() === 'GET') return route.fulfill({ json: { list: LEADS, pageInfo: { isLastPage: true, totalRows: LEADS.length } } });
    return route.abort();
  });
  // file:// pages send no referrer; the site does. That is what tells a page it was opened from the app.
  await page.addInitScript(() => { if (/dashboard\.html$/.test(location.pathname)) Object.defineProperty(document, 'referrer', { get: () => 'https://app.x.test/m.html' }); });
  await page.goto(mUrl);
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('lv_cid', '48'); localStorage.setItem('lv_session', 't'); });
  await page.goto(mUrl);
}
const shot = async (page, n) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); };

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('the app list and the full leads page show the same leads in the same order', async ({ page }) => {
  await open(page);
  await page.locator('#nav [data-tab="leads"]').click();
  const want = ['Asha', 'Binu', '919800000001', 'Called'];
  await expect(page.locator('#leadList .lead')).toHaveCount(4);
  expect((await page.locator('#leadList .lead .nm').allInnerTexts()).map((t) => t.replace('🔥', '').trim())).toEqual(want);
  await shot(page, '1-leads');
  await page.evaluate(() => openCrm('leads'));
  await page.waitForURL(/dashboard\.html/);
  await expect(page.locator('#leadsList .li-name')).toHaveCount(4);
  const got = await page.locator('#leadsList .li-name').allInnerTexts();
  want.forEach((w, i) => expect(got[i]).toContain(w));
  await shot(page, '2-leads-tools');
});

test('a page opened from More has the app bars; back returns to More; bottom Leads opens the app list', async ({ page }) => {
  await open(page, 'owner@x.test');
  await page.locator('#nav [data-tab="more"]').click();
  await shot(page, '3-more');
  await page.locator('#moreList .item', { hasText: 'Team' }).click();
  await page.waitForURL(/dashboard\.html/);
  await expect(page.locator('#appTitle')).toHaveText('Team');
  await expect(page.locator('#hChip')).toBeHidden();
  await expect(page.locator('#bottomNav .bnItem:visible')).toHaveText(['Home', 'Chats', 'Leads', 'More']);
  // Closed pop-ups must not cast their shadows over the bottom bar.
  expect(await page.evaluate(() => [...document.querySelectorAll('.modal:not(.open)')].filter((m) => getComputedStyle(m).boxShadow !== 'none').length)).toBe(0);
  await page.waitForTimeout(400);
  await shot(page, '4-team');
  await page.locator('#appBack').click();
  await page.waitForURL(/m\.html#more$/);
  await expect(page.locator('#tabMore')).toBeVisible();
  await page.locator('#moreList .item', { hasText: 'Settings' }).click();
  await page.waitForURL(/dashboard\.html/);
  await expect(page.locator('#appTitle')).toHaveText('Settings');
  await shot(page, '5-settings');
  await page.locator('#bottomNav [data-page="leads"]').click();
  await page.waitForURL(/m\.html#leads$/);
  await expect(page.locator('#leadList .lead')).toHaveCount(4);
});

test('＋ on Leads opens Add Lead; closing it, or a lead opened for editing, returns to the app', async ({ page }) => {
  await open(page, 'owner@x.test');
  await page.locator('#nav [data-tab="leads"]').click();
  await page.locator('#tabLeads [title="Add a lead"]').click();
  await page.waitForURL(/dashboard\.html/);
  await expect(page.locator('#modalLead')).toHaveClass(/open/);
  await page.waitForTimeout(400);
  await shot(page, '6-add');
  await page.locator('#modalLead .icon-btn', { hasText: '✕' }).click();
  await page.waitForURL(/m\.html#leads$/);
  await page.locator('#leadList .lead', { hasText: 'Binu' }).locator('.info').click();
  await page.locator('.ls-full').click();
  await page.waitForURL(/dashboard\.html/);
  await expect(page.locator('#modalDetail')).toHaveClass(/open/);
  await page.waitForTimeout(400);
  await shot(page, '7-detail');
  await page.locator('#modalDetail .modal-hd .icon-btn', { hasText: '✕' }).click();
  await page.waitForURL(/m\.html/);
});
