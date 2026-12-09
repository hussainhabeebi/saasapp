// 🧾 Travel Insights (frontend/travel-insights-ui.js): the customer card in a travel lead's profile
// (code, phone country, Not Saved, route + destination country, travel date, lowest fare, WhatsApp
// times, follow-ups) and 🌍 Enquiries by country on the Today page — all from the Worker's D1 API.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardUrl = 'file://' + path.resolve(__dirname, '../dashboard.html');
const WORKER = 'https://leadvyne-api-proxy.leadvyne.workers.dev';
const OWNER = 'boss@example.com';

const PROFILE = {
  lead_id: 1, customer_code: 'LV-AE-00012', name: 'Asha', phone: '971501234567', phone_display: '+971 50 123 4567', phone_country: 'UAE', phone_flag: '🇦🇪',
  saved: 0, photo_url: '', origin: 'CCJ', destination: 'JED', dest_iso: 'SA', dest_country: 'Saudi Arabia', dest_flag: '🇸🇦', route: 'Calicut → Jeddah',
  travel_date: '2099-01-05', return_date: '2099-01-10', lowest_fare: 1100, fare_currency: 'AED', fare_note: 'Flydubai', fare_at: '2026-12-08T10:00:00Z',
  last_in_at: '2026-12-08T09:00:00Z', last_out_at: '2026-12-08T09:05:00Z', first_reply_secs: 300, msgs_in: 3, msgs_out: 2, awaiting_reply: false,
  last_agent_at: '2026-12-08T09:05:00Z', last_agent_name: 'Rashid', created_day: '2026-12-08',
};

async function boot(page, { industry = 'travel' } = {}) {
  const calls = [];
  await page.route('**/*', async (route) => {
    const req = route.request(); const url = req.url();
    if (url.startsWith('file://')) return route.continue();
    if (url.startsWith(WORKER + '/travel-insights/')) {
      const p = url.slice((WORKER + '/travel-insights/').length);
      calls.push({ method: req.method(), path: p, body: req.postData() });
      if (p.startsWith('profile') && req.method() === 'GET') return route.fulfill({ json: { ok: true, profile: PROFILE, followups: [] } });
      if (p.startsWith('profile') && req.method() === 'PATCH') return route.fulfill({ json: { ok: true, profile: { ...PROFILE, ...JSON.parse(req.postData()), saved: 1 } } });
      if (p.startsWith('followups') && req.method() === 'POST') return route.fulfill({ json: { ok: true, followup: { id: 9 } } });
      if (p.startsWith('followups')) return route.fulfill({ json: { ok: true, followups: [{ id: 9, lead_id: 1, due_at: '2099-01-01T10:00:00Z', note: 'Call back', status: 'scheduled' }] } });
      if (p.startsWith('countries')) return route.fulfill({ json: { ok: true, total: 3, from: '2026-11-10', to: '2026-12-09', by: 'phone',
        countries: [{ iso: 'AE', name: 'UAE', flag: '🇦🇪', enquiries: 2, quoted: 1, saved: 0, avg_reply_secs: 300 }, { iso: 'IN', name: 'India', flag: '🇮🇳', enquiries: 1, quoted: 0, saved: 1, avg_reply_secs: null }],
        daily: [{ day: '2026-12-08', enquiries: 2 }] } });
      if (p.startsWith('list')) return route.fulfill({ json: { ok: true, count: 1, rows: [PROFILE] } });
      return route.fulfill({ status: 404, json: { error: 'x' } });
    }
    return route.abort();
  });
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ OWNER, industry }) => {
    document.getElementById('app').classList.add('show');
    document.getElementById('gate')?.style.setProperty('display', 'none');
    // @ts-ignore
    clientId = 7; myEmail = OWNER; sessionToken = 't';
    // @ts-ignore
    clientRecord = { industry, ta_enabled: 'No', authentik_email: OWNER };
    // @ts-ignore
    allLeads = [{ Id: 1, Name: 'Asha', Phone: '971501234567', Owner: OWNER, Date: new Date().toISOString(), Stage: 'new' }];
  }, { OWNER, industry });
  return calls;
}

test('customer card: code, phone country, Not Saved, route & destination country, travel date, fare, WhatsApp times', async ({ page }) => {
  const calls = await boot(page);
  // @ts-ignore
  await page.evaluate(() => openDetail(1));
  const card = page.locator('#detailTravelInsights');
  await expect(card).toContainText('LV-AE-00012');
  await expect(card).toContainText('+971 50 123 4567');
  await expect(card).toContainText('UAE');
  await expect(card).toContainText('Not Saved');
  await expect(card).toContainText('CCJ ✈ JED');
  await expect(card).toContainText('Destination: Saudi Arabia');
  await expect(card).toContainText('5 Jan 2099');
  await expect(card).toContainText('AED 1,100');
  await expect(card).toContainText('Rashid');
  await expect(card).toContainText('First reply: 5 min');
  await card.getByRole('button', { name: 'Save contact' }).click();
  await expect(card).toContainText('✓ Saved');
  expect(calls.some(c => c.method === 'PATCH' && JSON.parse(c.body).saved === true)).toBe(true);
  // Follow-up with date & time.
  await card.locator('#tiFuNote').fill('Call back');
  await card.getByRole('button', { name: '+ Schedule' }).click();
  await expect(card).toContainText('Call back');
  const post = calls.find(c => c.method === 'POST' && c.path === 'followups');
  expect(JSON.parse(post.body).lead_id).toBe(1);
  expect(JSON.parse(post.body).due_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
});

test('not a travel account: no customer card, no calls', async ({ page }) => {
  const calls = await boot(page, { industry: 'real_estate' });
  // @ts-ignore
  await page.evaluate(() => openDetail(1));
  await expect(page.locator('#detailTravelInsights')).toBeHidden();
  expect(calls.length).toBe(0);
});

test('enquiries by country: totals, pick a country, list, day filter', async ({ page }) => {
  const calls = await boot(page);
  // @ts-ignore
  await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<div id="tvCountryInsights"></div>'); tiRenderCountries(); });
  const card = page.locator('#tvCountryInsights');
  await expect(card).toContainText('All countries');
  await expect(card.locator('.ti-bar', { hasText: 'UAE' })).toContainText('2');
  await expect(card.locator('#tiCList')).toContainText('LV-AE-00012');
  await card.locator('.ti-bar', { hasText: 'UAE' }).dispatchEvent('click');
  await expect.poll(() => calls.filter(c => c.path.startsWith('list') && c.path.includes('country=AE')).length).toBeGreaterThan(0);
  await card.locator('.ti-days span').last().dispatchEvent('click');
  await expect.poll(() => calls.some(c => c.path.startsWith('list') && /day=\d{4}-\d{2}-\d{2}/.test(c.path))).toBe(true);
});
