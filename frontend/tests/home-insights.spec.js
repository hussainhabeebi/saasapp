// Analytical Home (home-insights.js): Home draws one small summary (/home/summary) kept on the
// device — tiles, 6 months (bar + month-by-month source pies), outcome / pipeline pies, short lists,
// team — and, once an overview is saved on the device, Home doesn't download the lead list at all.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const SNAP = { ready: true, v: 1, built_at: new Date().toISOString(), scope: 'all', months,
  tiles: { total: 4210, open: 1200, hot: 14, today: 31, yesterday: 25, same_day_last_week: 22, month: 640, last_month: 580, won_month: 52, won_last_month: 61,
    conversion_6m: 8.4, followups_due: 9, followups_overdue: 6, chats_waiting: 5, oldest_wait: new Date(Date.now() - 3 * 3600e3).toISOString() },
  monthly: { leads: [400, 450, 520, 560, 580, 640], won: [30, 35, 41, 44, 61, 52], lost: [80, 90, 99, 101, 110, 70] },
  sources: { chatwoot: [300, 320, 350, 360, 380, 400], lead_ad: [60, 80, 100, 120, 130, 160], manual: [40, 50, 70, 80, 70, 80] },
  outcomes_6m: { won: 263, lost: 550, open: 2337 }, stages: { new: 900, contacted: 200, won: 263, lost: 550 },
  team: [{ owner: 'sara@x.com', leads: 900, won: 90, lost: 120, open: 690, month: 150, rate: 10 }],
  lists: { hot: [{ id: 3, name: 'Rafi', stage: 'contacted', text: 'wants a quote' }], followups: [{ id: 4, name: 'Due lead', due: '2026-12-20', overdue: true }], recent: [{ id: 5, name: 'Newest', origin: 'lead_ad', at: '2026-12-25T09:00' }] } };
const LEADS = [3, 4, 5].map((Id) => ({ Id, ClientId: '7', Name: 'Lead ' + Id, Phone: '97150000000' + Id, Stage: 'new' }));

async function setup(page, { summary = SNAP, summaryFails = false } = {}) {
  const hits = { summary: 0, leads: 0 };
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname === '/home/summary') { hits.summary++; return summaryFails ? route.abort() : route.fulfill({ json: summary }); }
    if (/\/records(\/\d+)?$/.test(url.pathname)) { hits.leads++; const one = url.pathname.match(/records\/(\d+)$/); return route.fulfill({ json: one ? LEADS.find((l) => l.Id === Number(one[1])) : { list: LEADS, pageInfo: { isLastPage: true } } }); }
    return route.fulfill({ json: {} });
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { sessionStorage.clear(); // @ts-ignore
    clientId = '7'; clientRecord = { client_name: 'Test' }; });
  return hits;
}

test('Home draws the summary: tiles, 6-month bar, outcome / pipeline pies, a pie per month, lists, team — and saves it', async ({ page }) => {
  await setup(page);
  // @ts-ignore
  await page.evaluate(() => homeInsightsShow());
  const box = page.locator('#homeInsights');
  await expect(box).toContainText('Business overview');
  await expect(box).toContainText('New today');
  await expect(box).toContainText('▲ 41% vs same day last week');
  await expect(box).toContainText('6 overdue · 9 today');
  await expect(box).toContainText('Rafi');
  await expect(box).toContainText('Due lead');
  await expect(page.locator('#homeInsights canvas')).toHaveCount(9);   // monthly + outcome + pipeline + 6 month pies
  expect(await page.evaluate(() => document.body.classList.contains('lv-home-snap'))).toBe(true);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('lv_home_snap_7_') || 'null')?.tiles?.total)).toBe(4210);
});

test('with an overview saved on the device, Home never downloads the lead list; another page does', async ({ page }) => {
  const hits = await setup(page);
  // @ts-ignore
  await page.evaluate((s) => { localStorage.setItem('lv_home_snap_7_', JSON.stringify(s)); _curPage = 'home'; }, SNAP);
  // @ts-ignore
  await page.evaluate(() => loadAll(false, true));
  await page.waitForTimeout(300);
  expect(hits.leads).toBe(0);
  // @ts-ignore
  await page.evaluate(() => navigate('leads'));
  await expect.poll(() => hits.leads).toBeGreaterThan(0);
  // @ts-ignore
  await expect.poll(() => page.evaluate(() => allLeads.length)).toBe(3);
});

test('a lead in Home\'s lists opens after the lead list loads on demand', async ({ page }) => {
  await setup(page);
  // @ts-ignore
  await page.evaluate((s) => { localStorage.setItem('lv_home_snap_7_', JSON.stringify(s)); _curPage = 'home'; homeInsightsShow(); }, SNAP);
  await expect(page.locator('#homeInsights')).toContainText('Rafi');
  // The app itself stays hidden here (no sign-in), so the row is clicked from inside the page.
  await page.evaluate(() => [...document.querySelectorAll('#homeInsights .hi-row')].find((b) => b.textContent.includes('Rafi')).click());
  await expect(page.locator('#detailName')).toContainText('Lead 3');
});

test('offline: the saved copy stays; with none, and for an account not ready, the old Home loads leads', async ({ page }) => {
  let hits = await setup(page, { summaryFails: true });
  // @ts-ignore
  await page.evaluate((s) => { localStorage.setItem('lv_home_snap_7_', JSON.stringify(s)); homeInsightsShow(); }, SNAP);
  await expect(page.locator('#hiStatus')).toContainText("couldn't update");
  await expect(page.locator('#homeInsights')).toContainText('Rafi');
  await page.unroute('**/*');
  hits = await setup(page, { summary: { ready: false, reason: 'copying' } });
  // @ts-ignore
  await page.evaluate(() => { localStorage.removeItem('lv_home_snap_7_'); homeInsightsShow(); });
  await expect.poll(() => page.evaluate(() => window.homeInsightsOff === true)).toBe(true);
  await expect.poll(() => hits.leads).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.body.classList.contains('lv-home-snap'))).toBe(false);
});
