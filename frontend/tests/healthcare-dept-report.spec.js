// Reports → 🏥 Departments (healthcare-dept-report-ui.js): leads split by department from
// GET /reports/healthcare-departments (mocked). Hermetic file:// setup as leads-calls-report.spec.js.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'boss@clinic.com';
const STAFF = 'rita@clinic.com';

const REPORT = {
  ok: true,
  departments: [{ id: 1, name: 'Dental' }, { id: 2, name: 'Pediatrics' }, { id: 3, name: 'Dermatology' }],
  leads: { 1: { d: 1, via: 'appointment' }, 2: { d: 1, via: 'chat' }, 3: { d: 2, via: 'chat' }, 9: { d: 3, via: 'chat' } },
  appointments: { 1: { booked: 3, completed: 2, cancelled: 1, no_show: 0 }, 3: { booked: 1, completed: 0, cancelled: 0, no_show: 1 } },
};

async function boot(page, { industry = 'healthcare', report = REPORT } = {}) {
  const calls = [];
  // Mid-month "today": the leads are 1–4 days old and must all fall in "This Month", which the
  // real date breaks in the first days of every month.
  await page.clock.setFixedTime(new Date(2026, 5, 15, 12));
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('file://')) return route.continue();
    if (url.startsWith(WORKER + '/reports/healthcare-departments')) {
      calls.push(url);
      // Like the Worker: with a period (from=), only that period's appointments. Dermatology's one
      // appointment is old, so it isn't in "This Month" (the answer used to keep it, and the test then
      // passed or failed depending on whether the re-fetch landed before the check).
      if (/[?&]from=/.test(url)) return route.fulfill({ json: { ...report, appointments: Object.fromEntries(Object.entries(report.appointments).filter(([id]) => id !== '3')) } });
      return route.fulfill({ json: report });
    }
    return route.abort();
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ OWNER, STAFF, industry }) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    const d = (n) => new Date(Date.now() - n * 86400e3).toISOString();
    // @ts-ignore
    myEmail = OWNER; sessionToken = 't';
    // @ts-ignore
    clientRecord = { Id: 5, industry, authentik_email: OWNER, client_name: 'Sahara', team_emails: STAFF, team_names: JSON.stringify({ [STAFF]: 'Rita' }), deal_currency: 'AED' };
    // @ts-ignore
    allLeads = [
      { Id: 1, Name: 'Ali Imran', Phone: '+971555572130', Owner: STAFF, Stage: 'won', DealValue: 500, Source: 'WhatsApp', Date: d(1) },
      { Id: 2, Name: 'Fatima', Owner: STAFF, Stage: 'new', Source: 'Instagram', Date: d(2) },
      { Id: 3, Name: 'Baby Noor', Owner: OWNER, Stage: 'lost', Source: 'WhatsApp', Date: d(3) },
      { Id: 4, Name: 'Unknown ask', Owner: OWNER, Stage: 'new', Source: 'WhatsApp', Date: d(4) },
      { Id: 9, Name: 'Old skin', Owner: OWNER, Stage: 'new', Source: 'WhatsApp', Date: d(400) },
    ];
    // @ts-ignore — no older pages to fetch in this test
    _rptOlder.at = Date.now(); _rptOlder.complete = true;
    document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
    document.getElementById('pageReports').classList.remove('hidden');
    window.renderReports();
  }, { OWNER, STAFF, industry });
  return calls;
}

test('department split: leads, conversion, appointments, how it was found, drill-down and cross tables', async ({ page }) => {
  const calls = await boot(page);
  const tab = page.locator('#rptTabHcDept');
  await expect(tab).toBeVisible();
  await tab.click();
  const t = page.locator('#rptHcDeptTbl');
  await expect(t).toBeVisible();
  const row = (name) => t.locator('tbody tr', { hasText: name });
  await expect(row('Dental').locator('td')).toHaveText([/Dental/, '2', /40%/, '1', '1', '0', '50%', 'AED 500', '3', '2 · 1 · 0', '1 · 1']);
  await expect(row('Pediatrics').locator('td')).toHaveText([/Pediatrics/, '1', /20%/, '0', '0', '1', '0%', '—', '0', '0 · 0 · 0', '0 · 1']);
  await expect(row('Dermatology').locator('td')).toHaveText([/Dermatology/, '1', /20%/, '1', '0', '0', '0%', '—', '1', '0 · 0 · 1', '0 · 1']);
  await expect(row('Not identified').locator('td').nth(1)).toHaveText('1');
  await expect(t.locator('tbody tr').last()).toContainText('Not identified');
  await expect(page.locator('#reportsContent .stat', { hasText: 'Department identified' })).toContainText('4');
  await expect(page.locator('#reportsContent .stat', { hasText: 'Top department' })).toContainText('Dental');
  // Drill-down: the department's leads, with how the department was found.
  await row('Dental').click();
  const drill = page.locator('#rptHcDeptLeads');
  await expect(drill.locator('tbody tr')).toHaveCount(2);
  await expect(drill.locator('tbody tr', { hasText: 'Ali Imran' })).toContainText('📅 Booking');
  await expect(drill.locator('tbody tr', { hasText: 'Fatima' })).toContainText('💬 Chat');
  // Department × team member and × source.
  await expect(page.locator('#rptHcDeptOwnerTbl tbody tr', { hasText: 'Rita' }).locator('td')).toHaveText(['Rita', '2', '0', '0', '0', '2']);
  await expect(page.locator('#rptHcDeptSourceTbl tbody tr', { hasText: 'Instagram' }).locator('td')).toHaveText(['Instagram', '1', '0', '0', '0', '1']);
  if (process.env.HD_SHOT) { await page.setViewportSize({ width: 1280, height: 1500 }); await page.locator('#reportsContent').screenshot({ path: process.env.HD_SHOT }); }

  // This Month: older leads drop out and the appointment dates are sent to the Worker.
  await page.evaluate(() => window.setRptPeriod('month'));
  // Wait for the month's answer first, then check: no race with the re-fetch.
  await expect.poll(() => calls.some((u) => /from=\d{4}-\d{2}-01/.test(u))).toBe(true);
  await expect(row('Dermatology')).toHaveCount(0);
  // Member filter.
  await page.locator('#rptMember').selectOption(STAFF);
  await expect(row('Dental').locator('td').nth(1)).toHaveText('2');
  await expect(row('Pediatrics')).toHaveCount(0);
});

test('only healthcare accounts see the tab; no departments yet → how to add them', async ({ page }) => {
  await boot(page, { industry: 'travel' });
  await expect(page.locator('#rptTabHcDept')).toBeHidden();
  const p2 = await page.context().newPage();
  await boot(p2, { report: { ok: true, departments: [], leads: {}, appointments: {} } });
  await p2.locator('#rptTabHcDept').click();
  await expect(p2.locator('#reportsContent')).toContainText('No departments yet');
});
