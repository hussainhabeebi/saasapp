// Leads → ⏰ Follow-ups: a view tab and an "All follow-ups" filter on the dashboard, and a
// 🔁 Follow-ups chip in the phone app (m.html). Both read the lead's ReminderDate.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const mUrl = 'file://' + path.resolve(__dirname, '../m.html');

const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const LEADS = [
  { Id: 1, Name: 'Asha', Phone: '919800000001', ReminderDate: day(-2) },
  { Id: 2, Name: 'Binu', Phone: '919800000002', ReminderDate: day(0) + 'T15:00' },
  { Id: 3, Name: 'Chitra', Phone: '919800000003', ReminderDate: day(5) },
  { Id: 4, Name: 'Devi', Phone: '919800000004' },
  { Id: 5, Name: 'Esha', Phone: '919800000005', ReminderDate: day(1), Stage: 'won' },
];

async function renderDashboard(page, view) {
  await page.route('**/*', (route) => (route.request().url().startsWith('file://') ? route.continue() : route.abort()));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(([leads, view]) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
    document.getElementById('pageLeads').classList.remove('hidden');
    const now = new Date().toISOString();
    // @ts-ignore
    allLeads = leads.map((l) => ({ Stage: 'new', Score: 'Cold', ...l, Date: now }));
    // @ts-ignore
    _leadsActiveView = view;
    // @ts-ignore
    renderLeadsCurrentView();
  }, [LEADS, view]);
}
const names = (page) => page.locator('#leadsList .li-name').allInnerTexts().then((t) => t.map((s) => s.trim().split(/\s/)[0]));

test('dashboard: follow-up filter options', async ({ page }) => {
  await renderDashboard(page, 'all');
  const pick = async (v) => { await page.selectOption('#leadFollowupFilter', v); return (await names(page)).sort(); };
  expect(await pick('due')).toEqual(['Asha', 'Binu']);
  expect(await pick('overdue')).toEqual(['Asha']);
  expect(await pick('today')).toEqual(['Binu']);
  expect(await pick('upcoming')).toEqual(['Chitra', 'Esha']);
  expect(await pick('any')).toEqual(['Asha', 'Binu', 'Chitra', 'Esha']);
  expect(await pick('none')).toEqual(['Devi']);
  await page.selectOption('#leadFollowupFilter', 'due');
  await expect(page.locator('#leadsActiveFilters')).toContainText('Follow-up due');
});

test('dashboard: ⏰ Follow-ups tab lists open follow-ups, soonest first, with when', async ({ page }) => {
  await renderDashboard(page, 'followups');
  await expect(page.locator('#leadsViewTabs')).toContainText('⏰ Follow-ups (3)');
  expect(await names(page)).toEqual(['Asha', 'Binu', 'Chitra']);
  await expect(page.locator('#leadsList')).toContainText('⏰ Overdue');
  await expect(page.locator('#leadsList')).toContainText('⏰ Today');
});

test('phone app: 🔁 Follow-ups chip, soonest first with the date', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@x.test', client: { authentik_email: 'owner@x.test', client_name: 'Couplo' }, session_token: 'fresh' } });
    if (url.pathname.endsWith('/chats/v2/counts')) return route.fulfill({ json: { unread: 0, needs: 0, mine: 0, unassigned: 0 } });
    if (url.pathname.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: [] } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(url.pathname)) return route.fulfill({ json: { list: LEADS.map((l) => ({ ClientId: '48', Stage: 'new', Date: new Date().toISOString(), ...l })) } });
    return route.abort();
  });
  await page.goto(mUrl);
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('lv_cid', '48'); localStorage.setItem('lv_session', 't'); });
  await page.goto(mUrl);
  // @ts-ignore
  await page.evaluate(() => go('leads'));
  const chip = page.locator('#leadChips .chip', { hasText: 'Follow-ups' }).last();
  await expect(chip).toContainText('3');
  await chip.click();
  const rows = page.locator('#leadList .lead .nm');
  await expect(rows).toHaveText(['Asha', 'Binu', 'Chitra']);
  await expect(page.locator('#leadList .lead').first()).toContainText('Overdue');
  await expect(page.locator('#leadList .lead').nth(1)).toContainText('Today');
});
